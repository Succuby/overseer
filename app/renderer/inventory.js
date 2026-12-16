/* global api, el, toast, config, configListeners, INV_MIME, openApiDialog, confirmBox, queueLayout, dropInventoryItem, cleanErr */
'use strict';

// "Saved APIs" drawer: Saved · Ready-made · APIs (public-apis catalog, auto-checked) · Sites (scanner).
// Every card tile can be dragged onto the dashboard or into a group (or added with its + button).

const invEl = document.getElementById('inventory');
const invBody = document.getElementById('inv-body');
const invFoot = document.getElementById('inv-foot');
const invQ = document.getElementById('inv-q');
const invCat = document.getElementById('inv-cat');
const invNoKey = document.getElementById('inv-nokey');
const invReady = document.getElementById('inv-ready');
const CATALOG_LIMIT = 200;

const inv = { tab: 'saved', presets: [], auto: { ready: [] }, sites: [], scans: {}, catalog: null, catalogLoading: false, scanning: new Set() };

const placedFieldIds = () => new Set(config.cards.filter((c) => c.kind === 'field').map((c) => c.fieldId));
const every = (s) => (s >= 3600 ? `every ${s / 3600} h` : s >= 60 ? `every ${Math.round(s / 60)} min` : `every ${s} s`);
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };

function matches(q, ...texts) {
  if (!q) return true;
  const hay = texts.join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

function tile(item, name, sub, { placed = false, onDelete = null, typ = '' } = {}) {
  const t = el('div', 'tile' + (placed ? ' placed' : ''));
  t.draggable = true;
  t.title = placed ? 'Already on the dashboard (drag to move it)' : item.needsParams ? 'Drag onto the dashboard; you choose the place / pair next' : 'Drag onto the dashboard or into a group';
  const icon = el('span', 'tile-ic ' + (typ || item.type), { chart: '📈', number: '#', text: '¶', browser: '▣', group: '▦', snapshot: '🖼' }[typ || item.type] || '•');
  const body = el('div', 'tile-b');
  body.append(el('div', 'tile-n', name), el('div', 'tile-s', sub));
  const acts = el('div', 'tile-a');
  if (placed) acts.appendChild(el('span', 'on-dash', '✓'));
  if (item.needsParams) acts.appendChild(el('span', 'pin', '📍'));
  const add = el('button', 'icon', '+');
  add.title = 'Add to dashboard';
  add.addEventListener('click', (e) => { e.stopPropagation(); dropInventoryItem(JSON.stringify(item), null, null); });
  acts.appendChild(add);
  if (onDelete) {
    const del = el('button', 'icon', '🗑');
    del.title = 'Delete permanently';
    del.addEventListener('click', (e) => { e.stopPropagation(); onDelete(); });
    acts.appendChild(del);
  }
  t.append(icon, body, acts);
  t.addEventListener('dblclick', () => dropInventoryItem(JSON.stringify(item), null, null));
  t.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(INV_MIME, JSON.stringify(item));
    e.dataTransfer.effectAllowed = 'copyMove';
    if (window.dragGhost) dragGhost(e, icon.textContent, name);
    document.body.classList.add('dragging', 'inv-dragging');
  });
  t.addEventListener('dragend', () => document.body.classList.remove('dragging', 'inv-dragging'));
  return t;
}

function group(title, sub, actions) {
  const g = el('div', 'grp');
  const h = el('div', 'grp-h');
  const tt = el('div', 'grp-t');
  tt.append(el('b', null, title));
  if (sub) tt.append(el('span', 'muted small', sub));
  h.appendChild(tt);
  for (const a of actions || []) h.appendChild(a);
  g.appendChild(h);
  return g;
}

function smallButton(label, title, fn) {
  const b = el('button', 'mini', label);
  b.title = title;
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
  return b;
}

// ------------------------------------------------------------------ tabs

function renderSaved(q) {
  const placed = placedFieldIds();
  let shown = 0;
  // Suggested ready-made cards (fuel prices, holidays) that live in Saved from the start.
  const sug = inv.presets.filter((p) => p.saved);
  const sugTiles = sug.flatMap((p) => presetTiles(p, q, placed));
  if (sugTiles.length) {
    const g = group('Suggested', 'fuel prices & public holidays · pick any country, add as many as you like');
    sugTiles.forEach((t) => g.appendChild(t));
    invBody.appendChild(g);
    shown += sugTiles.length;
  }
  for (const src of config.sources) {
    const fields = src.fields.filter((f) => matches(q, f.name, src.name));
    if (!fields.length) continue;
    const isApi = src.kind === 'api';
    const g = group(src.name, isApi ? `API · ${every(src.intervalSec)}` : 'website · read every 1 s', [
      smallButton('⚙', isApi ? 'Edit API / add values' : 'Open site / add values', () => (isApi ? openApiDialog({ sourceId: src.id }) : api.openSource(src.id))),
    ]);
    for (const f of fields) {
      shown += 1;
      g.appendChild(tile({ type: 'field', fieldId: f.id }, f.name, f.type, {
        placed: placed.has(f.id), typ: f.type,
        onDelete: async () => { if (await confirmBox('Delete saved card?', `“${f.name}” will be removed from the dashboard and from Saved APIs.`, 'Delete')) api.deleteField(f.id); },
      }));
    }
    invBody.appendChild(g);
  }
  if (!shown) invBody.appendChild(el('div', 'inv-empty', q ? 'Nothing matches.' : 'No saved cards yet. Add some from Ready-made, APIs or Sites, or use “+ Website” / “+ API”. Cards you remove from the dashboard come back here.'));
  invFoot.textContent = '✕ on a dashboard card puts it back here. 🗑 deletes it for good.';
}

function presetTiles(p, q, placed) {
  const out = [];
  const needsParams = !!(p.params && p.params.length);
  const placedSrcs = config.sources.filter((s) => s.presetId === p.id);
  p.fields.forEach((f, i) => {
    const label = f.name.replace(/\{(\w+)\}/g, (m, k) => (k === 'place' || k === 'short' ? '' : ((p.params || []).find((x) => x.key === k) || {}).default || k)).replace(/\s+·\s*$/, '').trim();
    if (!matches(q, label, p.name, p.category)) return;
    const saved = !needsParams && placedSrcs[0] && placedSrcs[0].fields.find((sf) => JSON.stringify(sf.path) === JSON.stringify(f.path));
    const sub = `${p.name.replace(/\s*\{[^}]+\}/g, '').replace(/ (in|from)$/, '')} · ${every(p.intervalSec)}${needsParams ? ' · choose ' + p.params.map((x) => x.label || x.key).join(', ').toLowerCase() : ''}`;
    out.push(tile({ type: 'preset', presetId: p.id, fieldIndex: i, needsParams }, label, sub, { placed: !!(saved && placed.has(saved.id)), typ: f.type }));
  });
  return out;
}

function renderReady(q) {
  const placed = placedFieldIds();
  const g = group('Layout & browser', 'containers and browser cards');
  if (matches(q, 'group container cards')) g.appendChild(tile({ type: 'group', title: 'Group' }, 'Group card', 'a card that holds other cards', { typ: 'group' }));
  if (matches(q, 'youtube browser video')) g.appendChild(tile({ type: 'browser', url: 'https://www.youtube.com' }, 'YouTube', 'browser card · sign-in supported', { typ: 'browser' }));
  if (matches(q, 'browser website any')) g.appendChild(tile({ type: 'browser' }, 'Any website…', 'browser card', { typ: 'browser' }));
  if (g.children.length > 1) invBody.appendChild(g);

  const byCat = new Map();
  for (const p of inv.presets) { if (!byCat.has(p.category)) byCat.set(p.category, []); byCat.get(p.category).push(p); }
  for (const [cat, presets] of byCat) {
    const items = presets.flatMap((p) => presetTiles(p, q, placed));
    if (!items.length) continue;
    const cg = group(cat, `${items.length} card${items.length === 1 ? '' : 's'}${cat === 'Weather' ? ' · any place, add as many as you like' : ''}`);
    items.forEach((t) => cg.appendChild(t));
    invBody.appendChild(cg);
  }
  invFoot.textContent = 'Free APIs, no key needed. 📍 cards ask for a place, pair or currency, and each choice becomes its own card.';
}

async function loadCatalog() {
  if (inv.catalog || inv.catalogLoading) return;
  inv.catalogLoading = true;
  inv.catalog = await api.getCatalog();
  inv.catalogLoading = false;
  const keep = invCat.value;
  invCat.length = 1;
  for (const c of [...new Set(inv.catalog.apis.map((a) => a.category))].sort()) invCat.appendChild(new Option(c, c));
  invCat.value = keep;
  document.getElementById('cnt-catalog').textContent = inv.catalog.apis.length;
  render();
}

function renderCatalog(q) {
  if (!inv.catalog) { invBody.appendChild(el('div', 'inv-empty', 'Loading the public-apis catalog…')); loadCatalog(); return; }
  const placed = placedFieldIds();
  const readyByName = new Map(inv.auto.ready.map((r) => [r.name + '|' + r.category, r]));
  const cat = invCat.value;
  const list = inv.catalog.apis.filter((a) => (!cat || a.category === cat) && (!invNoKey.checked || !a.auth) && matches(q, a.name, a.description, a.category))
    .map((a) => ({ a, ready: readyByName.get(a.name + '|' + a.category) }))
    .filter((x) => !invReady.checked || x.ready);
  for (const { a, ready } of list.slice(0, CATALOG_LIMIT)) {
    const row = el('div', 'cat-item');
    const top = el('div', 'cat-top');
    top.append(el('b', null, a.name));
    const badges = el('span', 'badges');
    badges.append(el('span', 'badge', a.category));
    if (ready) badges.append(el('span', 'badge ok', '✓ ready'));
    badges.append(el('span', 'badge ' + (a.auth ? 'warn' : 'ok'), a.auth ? (a.auth === 'apiKey' ? 'API key' : a.auth) : 'no key'));
    if (!a.https) badges.append(el('span', 'badge warn', 'http only'));
    top.appendChild(badges);
    row.append(top, el('div', 'cat-d', a.description));
    if (ready) {
      ready.fields.forEach((f, i) => row.appendChild(tile({ type: 'preset', presetId: ready.id, fieldIndex: i }, f.name, `${hostOf(ready.url)} · e.g. ${f.sample}`, { typ: f.type, placed: config.sources.some((s) => s.presetId === ready.id && s.fields.some((sf) => placed.has(sf.id) && JSON.stringify(sf.path) === JSON.stringify(f.path))) })));
    }
    const acts = el('div', 'cat-a');
    acts.append(smallButton('Docs ↗', a.url, () => api.openExternal(a.url)));
    if (!ready && !a.auth) {
      acts.append(smallButton('Check', 'Look for a working data URL automatically', async (b) => {
        b.disabled = true;
        b.textContent = 'Checking…';
        try {
          const r = await api.checkCatalogApi(a);
          if (!r) { b.textContent = 'Nothing found'; toast(`No working data URL found automatically for ${a.name}. Try “Set up card” with the docs.`); return; }
          openApiDialog({ name: a.name, docs: a.url, url: r.url, intervalSec: 300, fields: r.fields });
          b.textContent = 'Found ✓';
        } catch (err) { b.textContent = 'Check'; b.disabled = false; toast(cleanErr(err), 'error'); }
      }));
    }
    acts.append(smallButton(ready ? 'Customize' : 'Set up card', 'Open in the API dialog', () => openApiDialog({ name: a.name, docs: a.url, auth: a.auth, intervalSec: ready ? ready.intervalSec : 60, url: ready ? ready.url : '' })));
    row.appendChild(acts);
    invBody.appendChild(row);
  }
  if (!list.length) invBody.appendChild(el('div', 'inv-empty', invReady.checked ? 'Nothing ready matches. Untick “Ready to use” to see every API (you can “Check” or set those up).' : 'Nothing matches.'));
  else if (list.length > CATALOG_LIMIT) invBody.appendChild(el('div', 'inv-empty', `Showing ${CATALOG_LIMIT} of ${list.length}. Type to narrow down.`));
  invFoot.innerHTML = '';
  invFoot.append(
    el('span', null, `${inv.catalog.apis.length} APIs · ${inv.auto.ready.length} free ones verified ready${inv.auto.checked ? ` (${inv.auto.checked})` : ''}. `),
    smallButton('Update list', 'Download the latest list from GitHub', async () => {
      try { inv.catalog = null; await api.refreshCatalog(); await loadCatalog(); toast('Catalog updated.'); } catch (err) { toast(cleanErr(err), 'error'); }
    }),
  );
}

function renderSites(q) {
  const byCat = new Map();
  for (const s of inv.sites) {
    if (!matches(q, s.name, s.url, s.category)) continue;
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }
  for (const [cat, sites] of byCat) {
    const g = group(cat, `${sites.length} site${sites.length === 1 ? '' : 's'}`, [
      smallButton('Scan all', 'Scan every site in this group, one after another', async () => { for (const s of sites) if (!inv.scans[s.url]) await scan(s, false); }),
    ]);
    for (const s of sites) {
      const res = inv.scans[s.url];
      const row = el('div', 'site');
      const head = el('div', 'site-h');
      const nm = el('div', 'tile-b');
      nm.append(el('div', 'tile-n', s.name), el('div', 'tile-s', inv.scanning.has(s.url) ? 'scanning…' : res ? `${res.dom.length + res.api.length} suggestions · scanned ${new Date(res.scannedAt).toLocaleDateString()}` : hostOf(s.url)));
      head.append(nm,
        smallButton('↗', 'Open the site in your browser', () => api.openExternal(s.url)),
        smallButton(res ? 'Results' : 'Scan', res ? 'See all suggestions' : 'Find the most relevant data on this site', () => openScan(s)));
      row.appendChild(head);
      if (res) {
        for (const it of suggestions(res).slice(0, 4)) row.appendChild(tile(it.item, it.name, it.sub, { typ: it.type }));
      }
      g.appendChild(row);
    }
    invBody.appendChild(g);
  }
  if (!byCat.size) invBody.appendChild(el('div', 'inv-empty', 'Nothing matches.'));
  invFoot.textContent = 'Scan opens a site hidden for ~12 s, watches which values change and which data feeds it polls, and suggests the most relevant ones.';
}

// Turns a scan result into ranked, draggable suggestions.
function suggestions(res) {
  const out = [];
  res.dom.forEach((d, i) => out.push({
    item: { type: 'scan', siteUrl: res.url, kind: 'dom', index: i }, type: d.type, score: d.score + (d.live ? 40 : 0),
    name: (d.label && d.label !== d.text ? `${d.label}` : d.text).slice(0, 50), sub: `${d.live ? '● live · ' : ''}now: ${d.text.slice(0, 40)}`, live: d.live,
  }));
  res.api.forEach((a, i) => a.fields.forEach((f, j) => out.push({
    item: { type: 'scan', siteUrl: res.url, kind: 'api', index: i, fieldIndex: j }, type: f.type, score: 60 + Math.min(a.count, 10) * 8 - j * 5,
    name: f.name, sub: `data feed · polled ${a.count}× · e.g. ${f.sample}`, live: a.count > 1,
  })));
  return out.sort((a, b) => b.score - a.score);
}

// ------------------------------------------------------------------ scanning

const scanDlg = document.getElementById('scan-dlg');
let scanSite_ = null;
api.onScanProgress(({ url, msg }) => { if (scanSite_ && scanSite_.url === url) document.getElementById('scan-status').textContent = msg; });

async function scan(site, showDialog) {
  inv.scanning.add(site.url);
  render();
  try {
    const res = await api.scanSite(site.url);
    inv.scans[site.url] = res;
    if (showDialog) fillScan(site, res);
    return res;
  } catch (err) {
    if (showDialog) document.getElementById('scan-status').textContent = `Scan failed: ${cleanErr(err)}`;
    else toast(`${site.name}: ${cleanErr(err)}`, 'error');
    return null;
  } finally {
    inv.scanning.delete(site.url);
    render();
  }
}

function fillScan(site, res) {
  const list = document.getElementById('scan-list');
  list.innerHTML = '';
  const sugg = suggestions(res);
  document.getElementById('scan-status').textContent = res.blocked
    ? 'The site showed a bot check, consent wall or error page to the hidden browser. Use “+ Website”: it opens the site visibly so you can accept or log in, then pick values.'
    : sugg.length
      ? `${res.title || site.name}: ${sugg.length} suggestions, best first. ● marks values that changed while watching. Ticked ones are recommended.`
      : 'Nothing usable found. The site may need a login. Try “+ Website” and pick values yourself.';
  sugg.forEach((s, i) => {
    const row = el('label', 'scan-row');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = i < 4 && (s.score > 45 || s.live);
    cb.dataset.idx = i;
    row.append(cb, el('span', 'tile-ic ' + s.type, { chart: '📈', number: '#', text: '¶' }[s.type] || '•'));
    const b = el('div', 'tile-b');
    b.append(el('div', 'tile-n', s.name), el('div', 'tile-s', s.sub));
    row.appendChild(b);
    list.appendChild(row);
  });
  document.getElementById('scan-add').onclick = async () => {
    const picks = [...list.querySelectorAll('input:checked')].map((c) => sugg[+c.dataset.idx]);
    if (!picks.length) return;
    for (const p of picks) {
      try { await api.place(p.item); } catch (err) { toast(cleanErr(err), 'error'); }
    }
    scanDlg.close();
    toast(`Added ${picks.length} card${picks.length === 1 ? '' : 's'} from ${site.name}.`);
  };
}

function openScan(site) {
  scanSite_ = site;
  document.getElementById('scan-title').textContent = site.name;
  document.getElementById('scan-list').innerHTML = '';
  document.getElementById('scan-again').onclick = () => { document.getElementById('scan-list').innerHTML = ''; document.getElementById('scan-status').textContent = 'Starting…'; scan(site, true); };
  scanDlg.showModal();
  const res = inv.scans[site.url];
  if (res) fillScan(site, res);
  else { document.getElementById('scan-status').textContent = 'Starting…'; scan(site, true); }
}

// ------------------------------------------------------------------ render & wiring

function render() {
  if (invEl.hidden) return;
  const scroll = invBody.scrollTop;
  invBody.innerHTML = '';
  invFoot.innerHTML = '';
  const q = invQ.value.trim();
  document.getElementById('inv-filters').hidden = inv.tab !== 'catalog';
  document.querySelectorAll('.inv-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === inv.tab));
  document.getElementById('cnt-saved').textContent = config.sources.reduce((n, s) => n + s.fields.length, 0) || '';
  document.getElementById('cnt-sites').textContent = inv.sites.length || '';
  if (inv.tab === 'saved') renderSaved(q);
  else if (inv.tab === 'ready') renderReady(q);
  else if (inv.tab === 'catalog') renderCatalog(q);
  else renderSites(q);
  invBody.scrollTop = scroll;
}

function setInventoryOpen(open, tab) {
  if (tab) inv.tab = tab;
  invEl.hidden = !open;
  document.getElementById('btn-inventory').classList.toggle('active', open);
  if (open) render();
  queueLayout();
}

document.getElementById('btn-inventory').addEventListener('click', () => setInventoryOpen(invEl.hidden));
document.getElementById('inv-close').addEventListener('click', () => setInventoryOpen(false));
document.querySelectorAll('.inv-tabs button').forEach((b) => b.addEventListener('click', () => { inv.tab = b.dataset.tab; invBody.scrollTop = 0; render(); }));
let qTimer = null;
invQ.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { invBody.scrollTop = 0; render(); }, 120); });
invCat.addEventListener('change', render);
invNoKey.addEventListener('change', render);
invReady.addEventListener('change', render);
configListeners.push(() => render());

Promise.all([api.getInventory(), api.getConfig()]).then(([d, cfg]) => {
  inv.presets = d.presets || [];
  inv.auto = d.auto || { ready: [] };
  inv.sites = d.sites || [];
  inv.scans = d.scans || {};
  if (!cfg.cards.some((c) => c.kind === 'field') && !cfg.sources.length) setInventoryOpen(true, 'ready');
  else render();
});

window.setInventoryOpen = setInventoryOpen;
