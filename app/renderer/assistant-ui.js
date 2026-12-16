/* global api, el, toast, cleanErr, queueLayout */
'use strict';

// ✦ Assistant panel: chat with the model that builds cards (Claude Haiku 5.5 by default).

const aiPanel = document.getElementById('assistant');
const aiLog = document.getElementById('ai-log');
const aiText = document.getElementById('ai-text');
const aiSend = document.getElementById('ai-send');
let aiBusy = false;
let aiTotal = 0;
let aiPending = null; // the "working…" line of the current request

const TOOL_LABEL = {
  list_dashboard: 'Looking at your dashboard', search_ready_cards: 'Searching ready-made cards', add_ready_card: 'Adding a card',
  probe_api: 'Checking the API', add_api_card: 'Adding API cards', scan_website: 'Scanning the website (~12 s)', add_website_value: 'Adding a website value',
  create_card: 'Creating a card', set_card_location: 'Pinning to the map', move_card: 'Moving a card', link_cards: 'Linking cards',
  resize_card: 'Resizing', remove_card: 'Removing a card', set_theme: 'Switching theme',
};

function aiLine(cls, text) {
  const hint = aiLog.querySelector('.ai-hint');
  if (hint) hint.remove();
  const d = el('div', 'ai-msg ' + cls, text);
  aiLog.appendChild(d);
  aiLog.scrollTop = aiLog.scrollHeight;
  return d;
}

function setAiOpen(open) {
  aiPanel.hidden = !open;
  document.getElementById('btn-assistant').classList.toggle('active', open);
  if (open) { refreshModelLabel(); aiText.focus(); }
  queueLayout();
}

async function refreshModelLabel() {
  const s = await api.aiSettings();
  const m = s.models[s.provider] || '(choose a model)';
  const label = ((s.providers || []).find((x) => x.id === s.provider) || {}).label || s.provider;
  document.getElementById('ai-model').textContent = `${label} · ${m}${s.hasKey[s.provider] || s.provider === 'compatible' ? '' : ' · not signed in'}`;
  return s;
}

async function sendAi(text) {
  if (aiBusy || !text.trim()) return;
  const s = await api.aiSettings();
  if (!s.hasKey[s.provider] && s.provider !== 'compatible') { openAiSettings(); toast('Sign in with an AI service first. Claude is recommended.'); return; }
  aiBusy = true;
  aiSend.disabled = true;
  aiLine('user', text);
  aiText.value = '';
  aiPending = aiLine('work', 'Thinking…');
  try {
    await api.aiSend(text);
  } catch (err) {
    aiLine('error', cleanErr(err));
  } finally {
    if (aiPending) { aiPending.remove(); aiPending = null; }
    aiBusy = false;
    aiSend.disabled = false;
    aiText.focus();
  }
}

api.onAiEvent((ev) => {
  if (ev.type === 'text') aiLine('bot', ev.text);
  else if (ev.type === 'tool') {
    const extra = ev.input && (ev.input.place || ev.input.query || ev.input.url || ev.input.title || '');
    const l = aiLine('tool', `▸ ${TOOL_LABEL[ev.name] || ev.name}${extra ? `: ${String(extra).slice(0, 60)}` : ''}`);
    l.dataset.name = ev.name;
  } else if (ev.type === 'tool-done' && !ev.ok) aiLine('tool err', `  ✗ ${ev.error}`);
  else if (ev.type === 'done') {
    if (ev.cost != null) aiTotal += ev.cost;
    document.getElementById('ai-foot').textContent = `${ev.model} · this request ${ev.usage.input + ev.usage.output} tokens${ev.cost != null ? ` ≈ $${ev.cost.toFixed(4)} · session ≈ $${aiTotal.toFixed(4)}` : ''}`;
  }
  if (aiPending) aiLog.appendChild(aiPending); // keep "working…" last
  aiLog.scrollTop = aiLog.scrollHeight;
});

document.getElementById('btn-assistant').addEventListener('click', () => setAiOpen(aiPanel.hidden));
document.getElementById('ai-close').addEventListener('click', () => setAiOpen(false));
document.getElementById('ai-new').addEventListener('click', async () => { await api.aiReset(); aiLog.innerHTML = ''; aiLine('bot', 'New conversation. What should I add?'); });
document.getElementById('ai-form').addEventListener('submit', (e) => { e.preventDefault(); sendAi(aiText.value); });
aiText.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAi(aiText.value); } });
aiLog.addEventListener('click', (e) => { if (e.target.classList.contains('ai-ex')) sendAi(e.target.textContent); });

// ------------------------------------------------------------------ settings dialog
// "Sign in with …" list (Claude first), the model for the chosen service, and an Advanced
// section for pasting a key or pointing at a local server.

const aiDlg = document.getElementById('ai-dlg');
const MODEL_HINT = { 'claude-haiku-5-5': ' (cheapest)' };
let aiState = null;   // last settings from main
let aiChosen = null;  // service whose model list is shown

function fillModels(p) {
  aiChosen = p;
  const sel = document.getElementById('ai-model-sel');
  sel.innerHTML = '';
  const opts = p === 'anthropic' ? ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'] : [];
  const cur = aiState.models[p];
  for (const m of new Set([cur, ...opts].filter(Boolean))) sel.appendChild(new Option(m + (MODEL_HINT[m] || ''), m));
  if (cur) sel.value = cur;
  const label = (aiState.providers.find((x) => x.id === p) || {}).label || p;
  document.getElementById('ai-model-for').textContent = `for ${label}`;
}

function renderLogins() {
  const box = document.getElementById('ai-logins');
  box.innerHTML = '';
  aiState.providers.filter((x) => x.login).forEach((pv, i) => {
    const signed = aiState.hasKey[pv.id];
    const inUse = aiState.provider === pv.id && signed;
    const row = el('div', `ai-login${inUse ? ' in-use' : ''}`);
    row.dataset.id = pv.id;
    const t = el('div', 'ai-login-t');
    const name = el('b', null, pv.label);
    if (i === 0) name.appendChild(el('span', 'badge ok', 'recommended'));
    t.append(name, el('div', 'muted small', pv.note));
    if (signed) t.appendChild(el('div', 'ai-login-state', inUse ? '✓ signed in · in use' : '✓ signed in'));
    const acts = el('div', 'ai-login-a');
    const btn = (label, cls, fn) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', () => fn(b)); acts.appendChild(b); return b; };
    if (!signed) {
      const start = async (b, external) => {
        document.getElementById('ai-error').textContent = '';
        for (const x of acts.querySelectorAll('button')) x.disabled = true;
        b.textContent = 'Waiting for sign-in…';
        const cancel = el('button', null, 'Cancel');
        cancel.type = 'button';
        cancel.addEventListener('click', () => api.aiLoginCancel());
        acts.appendChild(cancel);
        const r = await api.aiLogin(pv.id, { external });
        if (r && r.ok) toast(`Signed in with ${pv.label}${r.model ? ` · ${r.model}` : ''}.`);
        else if (r && r.error) document.getElementById('ai-error').textContent = r.error;
        await reloadAiState(r && r.ok ? pv.id : aiChosen);
      };
      btn('Sign in', i === 0 ? 'primary' : '', (b) => start(b, false));
      if (pv.id !== 'openrouter') {
        const ext = btn('Use my browser', 'link-btn', (b) => start(b, true));
        ext.title = 'Sign in in your normal browser (where you may already be signed in); press Copy on the new key and the app picks it up.';
      }
    } else {
      if (!inUse) btn('Use this', 'primary', async () => { await api.aiSaveSettings({ provider: pv.id }); await reloadAiState(pv.id); });
      btn('Sign out', '', async () => { await api.aiLogout(pv.id); toast(`Signed out of ${pv.label}.`); await reloadAiState(aiChosen); });
    }
    row.append(t, acts);
    row.addEventListener('click', (e) => { if (!e.target.closest('button')) fillModels(pv.id); });
    box.appendChild(row);
  });
}

api.onAiLoginStatus((d) => {
  const row = document.querySelector(`#ai-logins .ai-login[data-id="${d.provider}"]`);
  if (!row) { toast(d.text); return; }
  let st = row.querySelector('.ai-login-wait');
  if (!st) { st = el('div', 'ai-login-wait'); row.querySelector('.ai-login-t').appendChild(st); }
  st.textContent = d.text;
});

async function reloadAiState(show) {
  aiState = await api.aiSettings();
  renderLogins();
  fillModels(show || aiState.provider);
  const prov = document.getElementById('ai-provider');
  prov.innerHTML = '';
  for (const pv of aiState.providers) prov.appendChild(new Option(pv.label, pv.id));
  prov.value = aiState.provider;
  fillAdvanced(prov.value);
  refreshModelLabel();
}

function fillAdvanced(p) {
  document.getElementById('ai-url-row').hidden = p !== 'compatible';
  document.getElementById('ai-url').value = aiState.baseUrl || '';
  document.getElementById('ai-key').value = '';
  document.getElementById('ai-key-state').textContent = aiState.hasKey[p] ? '(saved, encrypted)' : '(none saved)';
}

async function openAiSettings() {
  document.getElementById('ai-error').textContent = '';
  await reloadAiState();
  const prov = document.getElementById('ai-provider');
  prov.onchange = () => { fillAdvanced(prov.value); fillModels(prov.value); };
  document.getElementById('ai-model-load').onclick = async () => {
    const p = aiChosen;
    try {
      await saveFromDialog(false); // so a just-typed key / URL is used for listing
      const list = await api.aiModels(p);
      const sel = document.getElementById('ai-model-sel');
      const keep = sel.value;
      sel.innerHTML = '';
      for (const m of list) sel.appendChild(new Option(m + (MODEL_HINT[m] || ''), m));
      sel.value = list.includes(keep) ? keep : (list.find((m) => /nano|mini|haiku|flash|small|8b/i.test(m)) || list[0]);
      toast(`${list.length} models found.`);
    } catch (err) { document.getElementById('ai-error').textContent = cleanErr(err); }
  };
  document.getElementById('ai-save').onclick = async () => { await saveFromDialog(true); };
  aiDlg.showModal();
}

async function saveFromDialog(close) {
  const adv = document.getElementById('ai-provider').value;
  const key = document.getElementById('ai-key').value.trim();
  const advOpen = document.querySelector('.ai-adv').open;
  const patch = { models: { [aiChosen]: document.getElementById('ai-model-sel').value }, baseUrl: document.getElementById('ai-url').value };
  if (key) { patch.keys = { [adv]: key }; patch.provider = adv; }
  else if (advOpen && adv === 'compatible') patch.provider = 'compatible';
  else if (aiState.hasKey[aiChosen]) patch.provider = aiChosen;
  try {
    await api.aiSaveSettings(patch);
    document.getElementById('ai-key').value = '';
    if (close) { aiDlg.close(); refreshModelLabel(); toast('AI settings saved.'); }
  } catch (err) { document.getElementById('ai-error').textContent = cleanErr(err); }
}

document.getElementById('ai-gear').addEventListener('click', openAiSettings);
window.setAiOpen = setAiOpen;
