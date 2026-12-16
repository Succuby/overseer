/* global api, el, config, cleanErr */
'use strict';

// Choices for ready-made cards with {placeholders}: place (searched by name), pair, currency…
// Every set of choices becomes its own source, so one preset can be added for many regions.

const paramDlg = document.getElementById('param-dlg');
let presetCache = null;

async function presetById(id) {
  if (!presetCache) {
    const inv = await api.getInventory();
    presetCache = new Map([...inv.presets, ...(inv.auto.ready || [])].map((p) => [p.id, p]));
  }
  return presetCache.get(id);
}

function locationField(p, state) {
  const box = el('div', 'loc');
  const label = el('label', null, p.label || 'Place');
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Type a city or town…';
  input.spellcheck = false;
  const chosen = el('div', 'loc-chosen muted', 'No place chosen yet');
  const results = el('div', 'loc-results');
  const choose = (r) => {
    state.lat = r.lat; state.lon = r.lon; state.place = r.place; state.country = r.country; state.short = r.short || r.place.split(',')[0];
    chosen.textContent = `✓ ${r.place}  (${r.lat}, ${r.lon})`;
    chosen.classList.remove('muted');
    results.innerHTML = '';
  };
  const recent = (config.recentPlaces || []);
  if (recent.length) {
    const chips = el('div', 'chips');
    chips.appendChild(el('span', 'muted small', 'Recent:'));
    for (const r of recent) {
      const c = el('button', 'chip', r.short || r.place);
      c.type = 'button';
      c.title = r.place;
      c.addEventListener('click', () => choose(r));
      chips.appendChild(c);
    }
    box.appendChild(chips);
  }
  let timer = null;
  let seq = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { results.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      results.innerHTML = '<div class="muted small pad">Searching…</div>';
      try {
        const list = await api.geoSearch(q);
        if (my !== seq) return;
        results.innerHTML = '';
        if (!list.length) results.appendChild(el('div', 'muted small pad', 'No places found.'));
        for (const r of list) {
          const b = el('button', 'loc-item');
          b.type = 'button';
          b.append(el('span', null, r.place), el('small', null, `${r.lat}, ${r.lon}`));
          b.addEventListener('click', () => choose(r));
          results.appendChild(b);
        }
      } catch (err) {
        results.innerHTML = '';
        results.appendChild(el('div', 'error small', cleanErr(err)));
      }
    }, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); const first = results.querySelector('.loc-item'); if (first) first.click(); }
  });
  label.appendChild(input);
  box.append(label, results, chosen);
  if (recent[0]) choose(recent[0]);
  return { node: box, valid: () => state.lat != null || `Choose a ${String(p.label || 'place').toLowerCase()}` };
}

function textField(p, state) {
  const label = el('label', null, p.label || p.key);
  const input = el('input');
  input.type = 'text';
  input.value = p.default || '';
  input.spellcheck = false;
  if (p.suggest) {
    const listId = 'sug-' + p.key;
    const dl = el('datalist');
    dl.id = listId;
    for (const s of p.suggest) { const o = el('option'); o.value = s; dl.appendChild(o); }
    input.setAttribute('list', listId);
    label.appendChild(dl);
  }
  label.appendChild(input);
  return { node: label, valid: () => { state[p.key] = input.value.trim(); return state[p.key] ? true : `Enter a ${String(p.label || p.key).toLowerCase()}`; } };
}

function selectField(p, state) {
  const label = el('label', null, p.label || p.key);
  const sel = el('select');
  for (const o of p.options || []) sel.appendChild(new Option(String(o).toUpperCase() === String(o) ? o : o, o));
  sel.value = p.default || (p.options || [])[0];
  label.appendChild(sel);
  return { node: label, valid: () => { state[p.key] = sel.value; return true; } };
}

function askPresetParams(presetId) {
  return new Promise(async (resolve) => {
    const preset = await presetById(presetId);
    if (!preset || !preset.params) { resolve({}); return; }
    const state = {};
    const box = document.getElementById('param-fields');
    box.innerHTML = '';
    document.getElementById('param-title').textContent = preset.name.replace(/\s*\{[^}]+\}/g, '').replace(/ (in|from)$/, '') || 'Choose';
    document.getElementById('param-error').textContent = '';
    const fields = preset.params.map((p) => (p.type === 'location' ? locationField(p, state) : p.type === 'select' ? selectField(p, state) : textField(p, state)));
    fields.forEach((f) => box.appendChild(f.node));
    let done = false;
    document.getElementById('param-ok').onclick = () => {
      for (const f of fields) {
        const v = f.valid();
        if (v !== true) { document.getElementById('param-error').textContent = v; return; }
      }
      done = true;
      paramDlg.close();
      resolve({ ...state });
    };
    paramDlg.onclose = () => { if (!done) resolve(null); };
    paramDlg.showModal();
    const first = box.querySelector('input');
    if (first) first.focus();
  });
}

// 📍 for any card: resolves to { lat, lon, place } · null (unpin) · undefined (cancelled).
function askPlace(current) {
  return new Promise((resolve) => {
    const state = {};
    const box = document.getElementById('param-fields');
    box.innerHTML = '';
    document.getElementById('param-title').textContent = 'Pin to a place';
    document.getElementById('param-hint').textContent = current ? `Now: ${current.place || `${current.lat}, ${current.lon}`}` : 'Search a city, town or country. In the world-map theme the card shows as a pin there.';
    document.getElementById('param-error').textContent = '';
    const f = locationField({ label: 'Place' }, state);
    box.appendChild(f.node);
    let done = false;
    const ok = document.getElementById('param-ok');
    ok.textContent = 'Pin here';
    let unpin = null;
    if (current) {
      unpin = el('button', null, 'Unpin');
      unpin.type = 'button';
      unpin.onclick = () => { done = true; paramDlg.close(); resolve(null); };
      ok.parentElement.insertBefore(unpin, ok);
    }
    ok.onclick = () => {
      const v = f.valid();
      if (v !== true) { document.getElementById('param-error').textContent = v; return; }
      done = true;
      paramDlg.close();
      resolve({ lat: state.lat, lon: state.lon, place: state.place });
    };
    paramDlg.onclose = () => {
      ok.textContent = 'Add card';
      document.getElementById('param-hint').textContent = 'Each choice becomes its own card, so you can add one per region.';
      if (unpin) unpin.remove();
      if (!done) resolve(undefined);
    };
    paramDlg.showModal();
    const first = box.querySelector('input');
    if (first) first.focus();
  });
}

window.askPresetParams = askPresetParams;
window.askPlace = askPlace;
