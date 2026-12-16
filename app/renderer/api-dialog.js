/* global api, el, toast */
'use strict';

// "+ API" dialog: fetch an endpoint, click values in the JSON response, create cards.

const apiDlg = document.getElementById('api-dlg');
const $a = (id) => document.getElementById(id);

const apiState = { sourceId: null, beforeCardId: null, pending: [], selected: null, headersTouched: false, lastKind: 'json' };

function humanPath(p) {
  return p.length ? p.map((k) => (/^\d+$/.test(k) ? `[${k}]` : k)).join('.').replace(/\.\[/g, '[') : '(whole response)';
}

function guessName(p, fallback) {
  const keys = p.filter((k) => !/^\d+$/.test(k)).slice(-2);
  return (keys.join(' ').replace(/[_-]+/g, ' ').trim() || fallback || 'Value').slice(0, 60);
}

function setInterval_(sec) {
  const sel = $a('api-interval');
  const v = String(sec || 10);
  if (![...sel.options].some((o) => o.value === v)) sel.appendChild(new Option(`${v} s`, v));
  sel.value = v;
}

async function openApiDialog(opts) {
  Object.assign(apiState, {
    sourceId: opts.sourceId || null, beforeCardId: opts.beforeCardId || null, parentId: opts.parentId || null,
    pending: (opts.fields || []).map((f) => ({ name: f.name, path: f.path, type: f.type === 'chart' || f.type === 'number' || f.type === 'text' ? f.type : 'chart' })),
    selected: null, headersTouched: false,
  });
  $a('api-title').textContent = opts.sourceId ? 'Edit API' : opts.name ? `Set up: ${opts.name}` : 'Add an API';
  $a('api-url').value = opts.url || '';
  $a('api-name').value = opts.name || '';
  $a('api-headers').value = '';
  $a('api-headers-box').open = !!(opts.auth && opts.auth !== '');
  setInterval_(opts.intervalSec || 10);
  $a('api-error').textContent = '';
  $a('api-status').textContent = '';
  $a('api-status').className = 'api-status';
  $a('api-tree').innerHTML = '<div class="muted pad">Press <b>Fetch</b>, then click a value in the response.</div>';
  $a('api-pick').hidden = true;
  $a('api-existing').innerHTML = '';
  const docs = $a('api-docs');
  docs.hidden = !opts.docs;
  docs.onclick = () => api.openExternal(opts.docs);
  $a('api-hint').textContent = opts.docs
    ? `Open the docs, find an endpoint that returns JSON${opts.auth ? ` (this API needs ${opts.auth === 'apiKey' ? 'an API key' : opts.auth}; put it in the URL or under “API key / headers”)` : ''}, paste it below and press Fetch.`
    : 'Paste any URL that returns JSON (or plain text). It is fetched on the schedule you pick. No browser needed.';
  renderPending();

  if (opts.sourceId) {
    const src = await api.getApi(opts.sourceId);
    if (src) {
      $a('api-url').value = src.url;
      $a('api-name').value = src.name;
      $a('api-headers').value = src.headers || '';
      $a('api-headers-box').open = !!src.headers;
      setInterval_(src.intervalSec);
      const ex = $a('api-existing');
      ex.appendChild(el('div', 'muted small', 'Already saved from this API'));
      const ul = el('ul', 'pending');
      for (const f of src.fields) {
        const li = el('li');
        li.append(el('span', null, f.name), el('code', null, humanPath(f.path)));
        ul.appendChild(li);
      }
      ex.appendChild(ul);
    }
  }
  apiDlg.showModal();
  if ($a('api-url').value) probe();
  else $a('api-url').focus();
}

async function probe() {
  const url = $a('api-url').value.trim();
  if (!url) { $a('api-error').textContent = 'Enter an endpoint URL first.'; return; }
  $a('api-error').textContent = '';
  const st = $a('api-status');
  st.className = 'api-status';
  st.textContent = 'Fetching…';
  $a('api-fetch').disabled = true;
  try {
    const r = await api.probeApi(url, $a('api-headers').value);
    if (r.error) { st.className = 'api-status bad'; st.textContent = `Could not reach it: ${r.error}`; return; }
    st.className = 'api-status ' + (r.ok ? 'good' : 'bad');
    st.textContent = `HTTP ${r.status} · ${r.kind === 'json' ? 'JSON' : 'text'} · ${r.ms} ms${r.ok ? '' : r.status === 401 || r.status === 403 ? ' · needs an API key?' : ''}`;
    apiState.lastKind = r.kind;
    if (!$a('api-name').value) { try { $a('api-name').value = new URL(url.includes('://') ? url : 'https://' + url).hostname.replace(/^www\.|^api\./g, ''); } catch { /* ignore */ } }
    renderTree(r.body, r.kind);
  } catch (err) {
    st.className = 'api-status bad';
    st.textContent = err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  } finally {
    $a('api-fetch').disabled = false;
  }
}

function renderTree(body, kind) {
  const tree = $a('api-tree');
  tree.innerHTML = '';
  if (kind !== 'json' || body === null || typeof body !== 'object') {
    tree.appendChild(leaf('(whole response)', body, []));
    return;
  }
  const entries = Object.entries(body);
  if (!entries.length) { tree.appendChild(el('div', 'muted pad', 'Empty response.')); return; }
  for (const [k, v] of entries) tree.appendChild(treeNode(k, v, [String(k)], 0));
}

function treeNode(key, value, p, depth) {
  if (value && typeof value === 'object') {
    const d = document.createElement('details');
    d.open = depth < 2;
    const s = el('summary');
    s.append(el('span', 'k', key), el('span', 't', Array.isArray(value) ? `[${value.length}]` : `{${Object.keys(value).length}}`));
    d.appendChild(s);
    const kids = el('div', 'kids');
    for (const [k, v] of Object.entries(value)) kids.appendChild(treeNode(k, v, p.concat(String(k)), depth + 1));
    d.appendChild(kids);
    return d;
  }
  return leaf(key, value, p);
}

function leaf(key, value, p) {
  const row = el('div', 'leaf');
  const shown = typeof value === 'string' ? value : JSON.stringify(value);
  row.append(el('span', 'k', key), el('span', 'v ' + (value === null ? 'null' : typeof value), shown ?? 'null'));
  row.title = humanPath(p);
  row.addEventListener('click', () => {
    document.querySelectorAll('#api-tree .leaf.sel').forEach((n) => n.classList.remove('sel'));
    row.classList.add('sel');
    apiState.selected = { path: p, value };
    $a('api-pick').hidden = false;
    $a('api-preview').textContent = shown ?? 'null';
    $a('api-path').textContent = humanPath(p);
    $a('api-field-name').value = guessName(p, $a('api-name').value);
    const numeric = typeof value === 'number' || (typeof value === 'string' && value.length < 40 && window.parseNum(value) != null && !/[a-z]{3,}/i.test(value));
    $a('api-field-type').value = numeric ? 'chart' : 'text';
  });
  return row;
}

function renderPending() {
  const ul = $a('api-pending');
  ul.innerHTML = '';
  if (!apiState.pending.length) ul.appendChild(el('li', 'muted', 'None yet. Click a value, then “Add this card”.'));
  apiState.pending.forEach((f, i) => {
    const li = el('li');
    const rm = el('button', 'icon', '✕');
    rm.type = 'button';
    rm.title = 'Remove';
    rm.onclick = () => { apiState.pending.splice(i, 1); renderPending(); };
    li.append(el('span', null, `${f.name} · ${f.type}`), el('code', null, humanPath(f.path)), rm);
    ul.appendChild(li);
  });
  $a('api-save').textContent = apiState.pending.length
    ? `Save & add ${apiState.pending.length} card${apiState.pending.length === 1 ? '' : 's'}`
    : apiState.sourceId ? 'Save settings' : 'Save';
}

$a('api-fetch').addEventListener('click', probe);
$a('api-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); probe(); } });
$a('api-headers').addEventListener('input', () => { apiState.headersTouched = true; });

$a('api-add-field').addEventListener('click', () => {
  if (!apiState.selected) return;
  const key = JSON.stringify(apiState.selected.path);
  if (apiState.pending.some((f) => JSON.stringify(f.path) === key)) { toast('That value is already in the list.'); return; }
  apiState.pending.push({ name: $a('api-field-name').value.trim() || 'Value', path: apiState.selected.path, type: $a('api-field-type').value });
  renderPending();
});

$a('api-save').addEventListener('click', async () => {
  const err = $a('api-error');
  err.textContent = '';
  if (!apiState.sourceId && !apiState.pending.length) { err.textContent = 'Pick at least one value from the response first.'; return; }
  try {
    await api.saveApi({
      sourceId: apiState.sourceId,
      url: $a('api-url').value,
      name: $a('api-name').value.trim(),
      intervalSec: Number($a('api-interval').value),
      headers: apiState.sourceId && !apiState.headersTouched ? undefined : $a('api-headers').value,
      fields: apiState.pending,
      beforeCardId: apiState.beforeCardId,
      parentId: apiState.parentId,
    });
    apiDlg.close();
    toast(apiState.pending.length ? `Added ${apiState.pending.length} card${apiState.pending.length === 1 ? '' : 's'}. Also saved in “Saved APIs”.` : 'API settings saved.');
  } catch (ex) {
    err.textContent = ex.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }
});

window.openApiDialog = openApiDialog;
