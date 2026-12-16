// Runs (isolated) inside every source page. Dormant until the main process
// sends 'picker:enable'; then shows a floating panel that lets the user click
// any element on the page and turn it into a dashboard card.

const { ipcRenderer } = require('electron');

let host = null;      // shadow host element
let root = null;      // shadow root
let state = { name: '', reloadSec: 0, fields: [] };
let picking = false;
let hovered = null;
let selected = null;  // { el, selector }
let previewTimer = null;

// ---------------------------------------------------------------- helpers

function textOf(el) {
  return ((el && (el.innerText || el.textContent)) || '').trim().replace(/\s+/g, ' ');
}

function looksNumeric(t) {
  return t.length > 0 && t.length <= 40 && /\d/.test(t) && /^[^A-Za-z]*[\d\s.,%+\-−$€£¥₿kKmMbBtT()]*[^A-Za-z]*$/.test(t);
}

// Short, non-numeric text just before the element (e.g. the "BTC / USD" caption above a price).
function nearbyLabel(el) {
  let node = el;
  for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
    let sib = node.previousElementSibling;
    for (let i = 0; sib && i < 3; i++, sib = sib.previousElementSibling) {
      const t = textOf(sib);
      if (t && t.length <= 40 && !looksNumeric(t)) return t;
    }
  }
  return '';
}

function uniq(sel) {
  try { return document.querySelectorAll(sel).length === 1; } catch { return false; }
}

// Shortest selector, built upward from the element, that matches it uniquely.
function cssPath(el) {
  if (el.id && uniq('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
  const parts = [];
  let node = el;
  while (node && node.nodeType === 1 && node !== document.documentElement) {
    if (node !== el && node.id && uniq('#' + CSS.escape(node.id))) {
      parts.unshift('#' + CSS.escape(node.id));
      const s = parts.join(' > ');
      if (uniq(s)) return s;
      break;
    }
    let part = node.tagName.toLowerCase();
    const stable = [...node.classList]
      .filter((c) => /^[A-Za-z][\w-]{1,40}$/.test(c) && !/\d{3,}/.test(c) && !/^(hover|active|focus|selected)/i.test(c))
      .slice(0, 2);
    if (stable.length) part += stable.map((c) => '.' + CSS.escape(c)).join('');
    const parent = node.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === node.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
    }
    parts.unshift(part);
    const s = parts.join(' > ');
    if (uniq(s)) return s;
    node = parent;
  }
  return parts.join(' > ');
}

function isOurs(e) {
  return host && e.composedPath().includes(host);
}

// ---------------------------------------------------------------- UI

const CSS_TEXT = `
  :host { all: initial; }
  * { box-sizing: border-box; font-family: "Segoe UI Variable", "Segoe UI", system-ui, sans-serif; }
  .box { position: fixed; pointer-events: none; z-index: 2147483646; border: 2px solid #3b82f6;
         background: rgba(59,130,246,.12); border-radius: 3px; display: none; transition: all 60ms linear; }
  .box.sel { border-color: #22c55e; background: rgba(34,197,94,.14); }
  .panel { position: fixed; right: 16px; bottom: 16px; width: 340px; max-height: calc(100vh - 32px);
           overflow: auto; z-index: 2147483647; background: #11161d; color: #e6edf3; border: 1px solid #2d3743;
           border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.45); font-size: 13px; line-height: 1.4; }
  .panel.min .body { display: none; }
  .hd { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #222b36; cursor: default; }
  .hd b { flex: 1; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .body { padding: 12px; display: grid; gap: 10px; }
  .hint { color: #8b98a5; font-size: 12px; }
  button { font: inherit; color: #e6edf3; background: #1f2731; border: 1px solid #2d3743; border-radius: 8px;
           padding: 6px 10px; cursor: pointer; }
  button:hover { background: #283240; }
  button.primary { background: #2563eb; border-color: #2563eb; }
  button.primary:hover { background: #1d4ed8; }
  button.on { background: #16a34a; border-color: #16a34a; }
  button.ghost { background: transparent; border: none; padding: 2px 6px; color: #8b98a5; }
  .row { display: flex; gap: 8px; align-items: center; }
  .row > * { flex: 1; }
  label { display: grid; gap: 4px; font-size: 12px; color: #8b98a5; }
  input, select, textarea { font: inherit; color: #e6edf3; background: #0d1117; border: 1px solid #2d3743;
           border-radius: 8px; padding: 6px 8px; width: 100%; }
  textarea { font-family: Consolas, monospace; font-size: 11px; resize: vertical; min-height: 44px; }
  .preview { background: #0d1117; border: 1px dashed #2d3743; border-radius: 8px; padding: 8px; font-size: 18px;
             font-weight: 600; word-break: break-word; max-height: 90px; overflow: auto; }
  .preview.bad { color: #f87171; font-size: 12px; font-weight: 400; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
  li { display: flex; justify-content: space-between; background: #0d1117; border-radius: 6px; padding: 5px 8px; font-size: 12px; }
  li span:last-child { color: #8b98a5; }
  .sep { border-top: 1px solid #222b36; }
  .area { position: fixed; z-index: 2147483646; pointer-events: none; border: 2px dashed #f59e0b; background: rgba(245,158,11,.12); display: none; }
  .found { display: grid; gap: 4px; max-height: 260px; overflow-y: auto; overflow-x: hidden; }
  .found label { display: flex; grid-template-columns: none; align-items: center; gap: 8px; background: #0d1117; border-radius: 6px; padding: 5px 8px; color: #e6edf3; cursor: pointer; }
  .found input { width: auto; }
  .found .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .found .vl { color: #fcd34d; max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
  .found .snapopt { border: 1px dashed #2d3743; }
  .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
`;

function mount() {
  if (!document.documentElement) return;
  if (!host) {
    host = document.createElement('live-dashboard-picker');
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${CSS_TEXT}</style>
      <div class="box hover"></div><div class="box sel"></div><div class="area"></div>
      <div class="panel">
        <div class="hd"><b class="title"></b><button class="ghost min-btn" title="Minimise">—</button></div>
        <div class="body">
          <div class="hint">Log in first if the site needs it. Then <b>click one value</b>, or <b>drag a box</b> around an area to get everything in it (and optionally a live picture of it).</div>
          <div class="two"><button class="pick primary">Pick element</button><button class="areabtn primary">⬚ Select area</button></div>
          <div class="areaform" hidden>
            <div style="display:grid;gap:8px">
              <label>Found in the area<div class="found"></div></label>
              <div class="two"><button class="areaadd primary">Add selected</button><button class="areaagain">Select again</button></div>
            </div>
          </div>
          <div class="form" hidden>
            <div style="display:grid;gap:8px">
              <label>Live value<div class="preview"></div></label>
              <div class="row"><button class="parent" title="Select the surrounding element">↑ Parent</button><button class="repick">Pick again</button></div>
              <label>Card name<input class="name" maxlength="60"></label>
              <label>Card type
                <select class="type">
                  <option value="chart">Stock chart (number over time)</option>
                  <option value="number">Big number + sparkline</option>
                  <option value="text">Text / status</option>
                </select>
              </label>
              <label>CSS selector<textarea class="selector" spellcheck="false"></textarea></label>
              <button class="add primary">Add card to dashboard</button>
            </div>
          </div>
          <div class="sep"></div>
          <label>Cards from this site<ul class="fields"></ul></label>
          <label>Reload the page
            <select class="reload">
              <option value="0">Never: read the live page every 1 s (recommended)</option>
              <option value="1">Every 1 s</option>
              <option value="5">Every 5 s</option>
              <option value="30">Every 30 s</option>
              <option value="60">Every minute</option>
              <option value="300">Every 5 minutes</option>
            </select>
          </label>
          <button class="done">Done: keep running hidden</button>
        </div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    $('.min-btn').addEventListener('click', () => $('.panel').classList.toggle('min'));
    $('.pick').addEventListener('click', () => { setArea(false); setPicking(!picking); });
    $('.areabtn').addEventListener('click', () => { setPicking(false); setArea(!areaMode); });
    $('.areaagain').addEventListener('click', () => setArea(true));
    $('.areaadd').addEventListener('click', () => {
      const list = [...root.querySelectorAll('.found input:checked')].map((cb) => areaFound[+cb.dataset.i]).filter(Boolean);
      if (!list.length) return;
      ipcRenderer.send('picker:fields', list);
      $('.areaform').hidden = true;
      placeBox(root.querySelector('.area'), null);
    });
    $('.repick').addEventListener('click', () => setPicking(true));
    $('.parent').addEventListener('click', () => {
      if (selected && selected.el.parentElement && selected.el.parentElement !== document.body) select(selected.el.parentElement);
    });
    $('.selector').addEventListener('input', () => {
      try {
        const el = document.querySelector($('.selector').value);
        if (el) selected = { el, selector: $('.selector').value };
      } catch { /* invalid while typing */ }
      refreshPreview();
    });
    $('.add').addEventListener('click', () => {
      const selector = $('.selector').value.trim();
      if (!selector) return;
      ipcRenderer.send('picker:field', { selector, name: $('.name').value.trim() || 'Value', type: $('.type').value });
      clearSelection();
    });
    $('.reload').addEventListener('change', () => ipcRenderer.send('picker:reload', Number($('.reload').value)));
    $('.done').addEventListener('click', () => ipcRenderer.send('picker:done'));
  }
  if (!host.isConnected) document.documentElement.appendChild(host);
  render();
}

function unmount() {
  setPicking(false);
  setArea(false);
  clearSelection();
  if (host && host.isConnected) host.remove();
}

function render() {
  if (!root) return;
  const $ = (s) => root.querySelector(s);
  $('.title').textContent = `Pick data · ${state.name}`;
  $('.reload').value = String(state.reloadSec || 0);
  if (![...$('.reload').options].some((o) => o.selected)) $('.reload').value = '0';
  const ul = $('.fields');
  ul.innerHTML = '';
  if (!state.fields.length) {
    const li = document.createElement('li');
    li.innerHTML = '<span>None yet</span><span></span>';
    ul.appendChild(li);
  }
  for (const f of state.fields) {
    const li = document.createElement('li');
    const a = document.createElement('span'); a.textContent = f.name;
    const b = document.createElement('span'); b.textContent = f.type;
    li.append(a, b);
    ul.appendChild(li);
  }
}

function placeBox(box, el) {
  if (!el) { box.style.display = 'none'; return; }
  const r = el.getBoundingClientRect();
  Object.assign(box.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
}

function setPicking(on) {
  picking = on;
  if (!root) return;
  const btn = root.querySelector('.pick');
  btn.classList.toggle('on', on);
  btn.textContent = on ? 'Click an element on the page… (Esc to cancel)' : 'Pick element';
  if (!on) { hovered = null; placeBox(root.querySelector('.box.hover'), null); }
  document.documentElement.style.cursor = on ? 'crosshair' : '';
}

function select(el) {
  const selector = cssPath(el);
  selected = { el, selector };
  const $ = (s) => root.querySelector(s);
  $('.form').hidden = false;
  $('.selector').value = selector;
  const t = textOf(el);
  $('.type').value = looksNumeric(t) ? 'chart' : 'text';
  const label = el.getAttribute('aria-label') || el.getAttribute('title') || nearbyLabel(el);
  $('.name').value = (label || (looksNumeric(t) ? state.name : t)).slice(0, 40) || 'Value';
  refreshPreview();
  clearInterval(previewTimer);
  previewTimer = setInterval(refreshPreview, 1000);
}

function refreshPreview() {
  if (!root) return;
  const pv = root.querySelector('.preview');
  let el = null;
  try { el = document.querySelector(root.querySelector('.selector').value); } catch { /* invalid */ }
  placeBox(root.querySelector('.box.sel'), el);
  if (!el) { pv.textContent = 'Selector matches nothing right now'; pv.classList.add('bad'); return; }
  pv.classList.remove('bad');
  pv.textContent = textOf(el).slice(0, 300) || '(empty)';
}

function clearSelection() {
  selected = null;
  clearInterval(previewTimer);
  if (!root) return;
  root.querySelector('.form').hidden = true;
  placeBox(root.querySelector('.box.sel'), null);
}

// ---------------------------------------------------------------- area selection

let areaMode = false;
let areaStart = null;
let areaFound = [];

function setArea(on) {
  areaMode = on;
  areaStart = null;
  if (!root) return;
  const btn = root.querySelector('.areabtn');
  btn.classList.toggle('on', on);
  btn.textContent = on ? 'Drag a box on the page… (Esc)' : '⬚ Select area';
  document.documentElement.style.cursor = on ? 'crosshair' : '';
  if (on) { root.querySelector('.areaform').hidden = true; root.querySelector('.form').hidden = true; }
}

function drawRect(box, r) {
  if (!r) { box.style.display = 'none'; return; }
  Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
}

const rectFrom = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

// Everything readable inside the box: short texts and numbers, innermost elements, best first.
function findInArea(sel) {
  const inside = (r) => {
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    return cx >= sel.left && cx <= sel.left + sel.width && cy >= sel.top && cy <= sel.top + sel.height;
  };
  const cands = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (host && (el === host || host.contains(el))) continue;
    if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH|IMG|INPUT|TEXTAREA|SELECT|OPTION|IFRAME|CANVAS|VIDEO)$/.test(el.tagName)) continue;
    if (el.children.length > 3) continue;
    const text = textOf(el);
    if (!text || text.length > 80) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own && !(el.children.length <= 2 && text.length <= 30)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || !inside(r)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const numeric = looksNumeric(text);
    cands.push({ el, text, numeric, score: (parseFloat(cs.fontSize) || 12) + (numeric ? 25 : 0) });
  }
  const picked = [];
  for (const c of cands.sort((a, b) => b.score - a.score)) {
    if (picked.some((p) => p.el.contains(c.el) || c.el.contains(p.el))) continue;
    picked.push(c);
    if (picked.length >= 25) break;
  }
  // Order as on the page (top-to-bottom, left-to-right) so the list reads like the area.
  picked.sort((a, b) => { const ra = a.el.getBoundingClientRect(); const rb = b.el.getBoundingClientRect(); return Math.abs(ra.top - rb.top) > 6 ? ra.top - rb.top : ra.left - rb.left; });
  return picked;
}

// Smallest element that covers the box: the anchor for a live picture. The exact box is kept
// as an offset inside it, so the picture shows precisely the outlined area.
function areaAnchor(sel) {
  let el = document.elementFromPoint(sel.left + sel.width / 2, sel.top + sel.height / 2);
  while (el && el !== document.body && el !== document.documentElement) {
    if (host && host.contains(el)) break;
    const r = el.getBoundingClientRect();
    const covers = r.left <= sel.left + 2 && r.top <= sel.top + 2 && r.right >= sel.left + sel.width - 2 && r.bottom >= sel.top + sel.height - 2;
    if (covers) return el;
    el = el.parentElement;
  }
  return document.body;
}

function showAreaResults(sel) {
  const items = findInArea(sel);
  // Captions that only label a number in the box ("24h volume" above "1.2M") are not separate values.
  const labels = new Set(items.filter((c) => c.numeric).map((c) => nearbyLabel(c.el)).filter(Boolean));
  areaFound = items
    .filter((c) => c.numeric || !labels.has(c.text))
    .filter((c) => c.numeric || !items.some((o) => o !== c && o.numeric && c.el.contains(o.el)))
    .map((c) => ({
      selector: cssPath(c.el), name: (c.numeric ? nearbyLabel(c.el) || state.name : c.text).slice(0, 40), type: c.numeric ? 'chart' : 'text', text: c.text,
    }));
  const anchor = areaAnchor(sel);
  const ar = anchor.getBoundingClientRect();
  areaFound.push({
    selector: anchor === document.body ? 'body' : cssPath(anchor), name: `Live picture · ${state.name}`, type: 'snapshot', intervalSec: 5, text: 'refreshes every 5 s',
    clip: { x: Math.round(sel.left - ar.left), y: Math.round(sel.top - ar.top), width: Math.round(sel.width), height: Math.round(sel.height) },
  });
  const box = root.querySelector('.found');
  box.innerHTML = '';
  if (!areaFound.length) box.textContent = 'Nothing readable in that area. Try a bigger box.';
  areaFound.forEach((f, i) => {
    const lab = document.createElement('label');
    if (f.type === 'snapshot') lab.className = 'snapopt';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.dataset.i = i;
    cb.checked = f.type === 'chart' || (areaFound.length <= 4 && f.type === 'text');
    const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = (f.type === 'snapshot' ? '🖼 ' : f.type === 'chart' ? '📈 ' : '¶ ') + f.name;
    const vl = document.createElement('span'); vl.className = 'vl'; vl.textContent = f.text;
    lab.append(cb, nm, vl);
    box.appendChild(lab);
  });
  root.querySelector('.areaform').hidden = false;
}

// ---------------------------------------------------------------- page events (capture phase)

window.addEventListener('mousedown', (e) => {
  if (!areaMode || isOurs(e) || e.button !== 0) return;
  e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  areaStart = { x: e.clientX, y: e.clientY };
  drawRect(root.querySelector('.area'), rectFrom(areaStart, areaStart));
}, true);
window.addEventListener('mousemove', (e) => {
  if (!areaMode || !areaStart) return;
  e.preventDefault();
  drawRect(root.querySelector('.area'), rectFrom(areaStart, { x: e.clientX, y: e.clientY }));
}, true);
window.addEventListener('mouseup', (e) => {
  if (!areaMode || !areaStart) return;
  e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
  const sel = rectFrom(areaStart, { x: e.clientX, y: e.clientY });
  setArea(false);
  if (sel.width < 12 || sel.height < 12) { drawRect(root.querySelector('.area'), null); return; }
  drawRect(root.querySelector('.area'), sel);
  showAreaResults(sel);
}, true);
window.addEventListener('click', (e) => { if (areaMode && !isOurs(e)) { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); } }, true);

const block = (e) => {
  if (!picking || isOurs(e)) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
};

window.addEventListener('mouseover', (e) => {
  if (!picking || isOurs(e)) return;
  hovered = e.target;
  placeBox(root.querySelector('.box.hover'), hovered);
}, true);

window.addEventListener('click', (e) => {
  if (!picking || isOurs(e)) return;
  block(e);
  setPicking(false);
  select(e.target);
}, true);

['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'contextmenu', 'submit'].forEach((t) =>
  window.addEventListener(t, block, true));

window.addEventListener('keydown', (e) => {
  if (picking && e.key === 'Escape') { block(e); setPicking(false); }
  if (areaMode && e.key === 'Escape') { e.preventDefault(); setArea(false); drawRect(root.querySelector('.area'), null); }
}, true);

window.addEventListener('scroll', () => {
  if (!root) return;
  if (hovered) placeBox(root.querySelector('.box.hover'), hovered);
  if (selected) refreshPreview();
}, true);

// ---------------------------------------------------------------- IPC

ipcRenderer.on('picker:enable', (_e, s) => {
  state = s;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
});
ipcRenderer.on('picker:disable', () => unmount());
// Used by the automated test (it cannot click inside the closed shadow panel).
ipcRenderer.on('picker:test', (_e, what) => {
  if (what === 'area-mode') setArea(true);
  if (what === 'area-add') { root.querySelectorAll('.found input').forEach((cb) => { cb.checked = true; }); root.querySelector('.areaadd').click(); }
  if (what === 'area-count') ipcRenderer.send('picker:test-result', areaFound.map((f) => `${f.type}:${f.name}`));
});
