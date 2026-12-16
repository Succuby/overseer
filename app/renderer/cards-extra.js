/* global api, el, iconButton, ContainerCard, BaseCard, CARD_CLASSES, pinButton, cards, config, toast, cleanErr, persistCards */
'use strict';

// Office, client, project and note cards, plus their editor dialog.
//  • Office / client: logo (becomes the map pin), details, location, links to offices/clients/projects.
//    An office holds project cards, notes and API cards for its projects.
//  • Project: status + notes, holds notes and API cards.
//  • Note: editable text.

const cardDlg = document.getElementById('card-dlg');
const $c = (id) => document.getElementById(id);

// Shrinks an uploaded picture to a small square logo (kept inside the dashboard file).
function imageToLogo(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const size = 128;
      const cv = document.createElement('canvas');
      cv.width = size; cv.height = size;
      const ctx = cv.getContext('2d');
      const s = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL('image/png'));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file is not an image')); };
    img.src = url;
  });
}

function openCardEditor(cfg) {
  const kind = cfg.kind;
  const state = { logo: cfg.logo || null, location: cfg.location || null };
  $c('card-dlg-title').textContent = `Edit ${kind}`;
  $c('cd-title').value = cfg.title || '';
  $c('cd-details-label').firstChild.textContent = kind === 'project' ? 'Notes' : 'Details (address, contacts, description)';
  $c('cd-details').value = (kind === 'project' ? cfg.notes : cfg.details) || '';
  $c('cd-status-row').hidden = kind !== 'project';
  $c('cd-status').value = cfg.status || 'Active';
  $c('cd-logo-row').hidden = kind === 'project';
  const prev = $c('cd-logo-prev');
  const showLogo = () => { prev.src = state.logo || ''; prev.hidden = !state.logo; $c('cd-logo-clear').hidden = !state.logo; };
  showLogo();
  $c('cd-logo').value = '';
  $c('cd-logo').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { state.logo = await imageToLogo(f); showLogo(); } catch (err) { toast(cleanErr(err), 'error'); }
  };
  $c('cd-logo-clear').onclick = () => { state.logo = null; showLogo(); };
  const locText = () => { $c('cd-loc').textContent = state.location ? `📍 ${state.location.place || `${state.location.lat}, ${state.location.lon}`}` : 'Not pinned'; };
  locText();
  $c('cd-loc-btn').onclick = async () => {
    const r = await window.askPlace(state.location);
    if (r !== undefined) { state.location = r; locText(); }
  };
  // Links: offices link to offices, clients and projects; clients link to offices/projects.
  const linkBox = $c('cd-links');
  linkBox.innerHTML = '';
  $c('cd-links-row').hidden = !(kind === 'office' || kind === 'client');
  const others = config.cards.filter((c) => c.id !== cfg.id && ['office', 'client', 'project'].includes(c.kind));
  if (!others.length) linkBox.appendChild(el('div', 'muted small', 'Add other offices, clients or projects to link them.'));
  for (const o of others) {
    const lab = el('label', 'chk');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.value = o.id;
    cb.checked = (cfg.links || []).includes(o.id);
    lab.append(cb, el('span', null, `${{ office: '🏢', client: '🤝', project: '📁' }[o.kind]} ${o.title || o.kind}`));
    linkBox.appendChild(lab);
  }
  $c('cd-error').textContent = '';
  $c('cd-save').onclick = async () => {
    const patch = {
      title: $c('cd-title').value.trim() || cfg.title || kind,
      location: state.location,
    };
    if (kind === 'project') { patch.notes = $c('cd-details').value; patch.status = $c('cd-status').value; } else patch.details = $c('cd-details').value;
    if (kind !== 'project') patch.logo = state.logo || '';
    if (kind === 'office' || kind === 'client') patch.links = [...linkBox.querySelectorAll('input:checked')].map((x) => x.value);
    try { await api.editCard(cfg.id, patch); cardDlg.close(); } catch (err) { $c('cd-error').textContent = cleanErr(err); }
  };
  cardDlg.showModal();
  $c('cd-title').focus();
}

class PlaceCard extends ContainerCard {
  constructor(cfg, icon, emptyText) {
    super(cfg, icon, emptyText);
    this.actions.append(
      iconButton('✎', 'Edit: name, logo, details, place, links', () => this.edit()),
      pinButton(cfg),
      iconButton('✕', 'Remove (its cards move back to the dashboard)', () => api.removeCard(cfg.id)),
    );
    this.logoEl = el('img', 'plogo');
    this.detailsEl = el('div', 'pdetails');
    this.metaEl = el('div', 'pmeta');
    this.body.append(this.logoEl, el('div', 'ptext'));
    this.body.lastChild.append(this.detailsEl, this.metaEl);
    this.render();
  }

  edit() { openCardEditor(this.cfg); }

  refresh(cfg) {
    super.refresh(cfg);
    this.render();
  }

  render() {
    const c = this.cfg;
    this.logoEl.hidden = !c.logo;
    if (c.logo) this.logoEl.src = c.logo;
    this.detailsEl.textContent = c.details || (c.kind === 'office' ? 'No details yet. ✎ to add address, contacts, logo and place.' : 'No details yet.');
    const links = (c.links || []).map((id) => config.cards.find((x) => x.id === id)).filter(Boolean);
    this.metaEl.textContent = [c.location ? `📍 ${c.location.place || ''}` : '', links.length ? `↔ ${links.map((l) => l.title).join(', ')}` : ''].filter(Boolean).join('   ');
  }
}

class OfficeCard extends PlaceCard { constructor(cfg) { super(cfg, '🏢', 'Drag projects, notes and API cards here'); } }
class ClientCard extends PlaceCard { constructor(cfg) { super(cfg, '🤝', 'Drag projects and cards for this client here'); } }

class ProjectCard extends ContainerCard {
  constructor(cfg) {
    super(cfg, '📁', 'Drag notes and API cards for this project here');
    this.actions.append(
      iconButton('✎', 'Edit: name, status, notes, place', () => this.edit()),
      pinButton(cfg),
      iconButton('✕', 'Remove (its cards move out)', () => api.removeCard(cfg.id)),
    );
    this.statusEl = el('span', 'pstatus');
    this.notesEl = el('div', 'pdetails');
    this.body.append(this.statusEl, this.notesEl);
    this.render();
  }

  edit() { openCardEditor(this.cfg); }
  refresh(cfg) { super.refresh(cfg); this.render(); }

  render() {
    this.statusEl.textContent = this.cfg.status || 'Active';
    this.statusEl.dataset.s = (this.cfg.status || 'Active').toLowerCase();
    this.notesEl.textContent = this.cfg.notes || '';
    this.notesEl.hidden = !this.cfg.notes;
  }
}

class NoteCard extends BaseCard {
  constructor(cfg) {
    super(cfg);
    this.el.classList.add('note');
    this.titleEl = el('span', 'title', cfg.title || 'Note');
    this.titleEl.title = 'Double-click to rename';
    this.titleEl.addEventListener('dblclick', () => window.ask({
      title: 'Rename note', value: this.cfg.title || 'Note', ok: 'Rename',
      onOk: (v) => api.editCard(cfg.id, { title: v.trim() || 'Note' }),
    }));
    const actions = el('div', 'actions');
    actions.append(pinButton(cfg), iconButton('✕', 'Remove note', () => api.removeCard(cfg.id)));
    this.header.append(el('span', 'grp-ic', '📝'), this.titleEl, el('span', 'sub'), actions);
    this.area = el('textarea', 'note-text');
    this.area.placeholder = 'Write a note…';
    this.area.value = cfg.text || '';
    let timer = null;
    this.area.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => api.editCard(cfg.id, { text: this.area.value }), 600); });
    this.el.insertBefore(this.area, this.el.querySelector('.rs'));
  }

  refresh(cfg) {
    this.cfg = cfg;
    this.titleEl.textContent = cfg.title || 'Note';
    if (document.activeElement !== this.area && this.area.value !== (cfg.text || '')) this.area.value = cfg.text || '';
  }
}

Object.assign(CARD_CLASSES, { office: OfficeCard, client: ClientCard, project: ProjectCard, note: NoteCard });
window.openCardEditor = openCardEditor;
