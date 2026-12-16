/* global api, el, iconButton, ContainerCard, BaseCard, PlaceCard, CARD_CLASSES, pinButton, cards, config, toast, cleanErr, persistCards, layoutAll, Terminal, FitAddon */
'use strict';

// Admin cards:
//  • Terminal: PowerShell / PowerShell 7 / Command Prompt / WSL on this PC, in a real console.
//  • Server: a container (like an office) that holds device cards, terminals and notes.
//  • Device: a machine with an address; shows if it is reachable and opens an SSH session in the
//    card with Windows' own OpenSSH. Passwords are typed into the terminal and never stored.
// Sessions live in the main process, so they keep running when a card moves or the page reloads.

const termViews = new Map(); // card id -> TermView

api.onTermData(({ id, data }) => { const v = termViews.get(id); if (v) v.term.write(data); });
api.onTermExit(({ id, code }) => { const v = termViews.get(id); if (v) v.exited(code); });

const TERM_THEMES = {
  classic: { background: '#0b0f17', foreground: '#e5e7eb', cursor: '#60a5fa', selectionBackground: '#1e3a5f' },
  map: { background: '#010a04', foreground: '#b9ffcb', cursor: '#39ff7a', selectionBackground: '#14532d', green: '#39ff7a', brightGreen: '#7dffab' },
};
const termTheme = () => (String(document.body.dataset.theme || '').startsWith('map') ? TERM_THEMES.map : TERM_THEMES.classic);
new MutationObserver(() => { for (const v of termViews.values()) v.term.options.theme = termTheme(); })
  .observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });

class TermView {
  constructor(id, host, { onState } = {}) {
    this.id = id;
    this.host = host;
    this.onState = onState || (() => {});
    this.state = 'idle';
    this.term = new Terminal({
      fontFamily: '"Cascadia Mono", Consolas, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000,
      theme: termTheme(), allowProposedApi: false, convertEol: false,
    });
    this.fit = new FitAddon.FitAddon();
    this.term.loadAddon(this.fit);
    this.term.open(host);
    this.term.onData((d) => {
      if (this.state === 'ended') { if (d === '\r') this.start(true); return; }
      api.termWrite(id, d);
    });
    // Ctrl+C copies when text is selected (otherwise it interrupts), Ctrl+V pastes; right-click
    // copies a selection or pastes, like Windows Terminal.
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === 'c' && (e.shiftKey || this.term.hasSelection())) { api.clipWrite(this.term.getSelection()); this.term.clearSelection(); return false; }
      if (e.ctrlKey && k === 'v') { api.clipRead().then((t) => t && this.term.paste(t)); return false; }
      return true;
    });
    host.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.term.hasSelection()) { api.clipWrite(this.term.getSelection()); this.term.clearSelection(); } else api.clipRead().then((t) => t && this.term.paste(t));
    });
    this.ro = new ResizeObserver(() => { cancelAnimationFrame(this.raf); this.raf = requestAnimationFrame(() => this.resize()); });
    this.ro.observe(host);
    termViews.set(id, this);
  }

  resize() {
    if (!this.host.offsetWidth || !this.host.offsetHeight) return;
    try { this.fit.fit(); } catch { return; }
    if (this.state === 'idle') this.start(false);
    else if (this.state === 'running') api.termResize(this.id, this.term.cols, this.term.rows);
  }

  async start(restart) {
    this.state = 'starting';
    if (restart) this.term.reset();
    try {
      const r = await api.termStart({ id: this.id, cols: this.term.cols, rows: this.term.rows, restart });
      this.state = 'running';
      if (r.reattached && r.buffer) this.term.write(r.buffer);
      if (r.reattached) api.termResize(this.id, this.term.cols, this.term.rows);
      this.onState('running');
    } catch (err) {
      this.state = 'ended';
      this.term.write(`\r\n\x1b[31m${cleanErr(err)}\x1b[0m\r\n\x1b[2m[press Enter to try again]\x1b[0m\r\n`);
      this.onState('ended');
    }
  }

  exited(code) {
    this.state = 'ended';
    this.term.write(`\r\n\x1b[2m[session ended${code ? ` (code ${code})` : ''}: press Enter to start again]\x1b[0m\r\n`);
    this.onState('ended');
  }

  focus() { this.term.focus(); }
  kill() { api.termKill(this.id); }

  dispose(killSession) {
    if (killSession) api.termKill(this.id);
    this.ro.disconnect();
    termViews.delete(this.id);
    try { this.term.dispose(); } catch { /* already gone */ }
  }
}

// ------------------------------------------------------------------ terminal card

const SHELL_LABEL = { powershell: 'PowerShell', pwsh: 'PowerShell 7', cmd: 'Command Prompt', wsl: 'WSL' };

class TerminalCard extends BaseCard {
  constructor(cfg) {
    super(cfg);
    this.el.classList.add('terminal-card');
    this.dot = el('span', 'dot loading');
    this.titleEl = el('span', 'title', cfg.title || SHELL_LABEL[cfg.shell] || 'Terminal');
    this.titleEl.title = 'Double-click to rename';
    this.titleEl.addEventListener('dblclick', () => window.ask({ title: 'Rename terminal', value: this.cfg.title || this.titleEl.textContent, ok: 'Rename', onOk: (v) => api.editCard(cfg.id, { title: v.trim() }) }));
    this.subEl = el('span', 'sub', SHELL_LABEL[cfg.shell] || '');
    const actions = el('div', 'actions');
    this.shellBtn = iconButton('⌄', 'Change shell: PowerShell, PowerShell 7, Command Prompt, WSL', () => this.pickShell());
    actions.append(
      this.shellBtn,
      iconButton('⟳', 'Restart the session', () => this.view.start(true)),
      pinButton(cfg),
      iconButton('✕', 'Close terminal (ends the session)', () => api.removeCard(cfg.id)),
    );
    this.header.append(el('span', 'grp-ic', '⌨'), this.dot, this.titleEl, this.subEl, actions);
    this.host = el('div', 'term-host');
    this.el.insertBefore(this.host, this.el.querySelector('.rs'));
    this.view = new TermView(cfg.id, this.host, { onState: (s) => { this.dot.className = `dot ${s === 'running' ? 'live' : 'error'}`; } });
    this.host.addEventListener('mousedown', () => setTimeout(() => this.view.focus(), 0));
  }

  pickShell() {
    window.dropdown(this.shellBtn, Object.entries(SHELL_LABEL).map(([id, label]) => [
      `${this.cfg.shell === id ? '✓ ' : ''}${label}`, id === 'wsl' ? 'Needs WSL installed' : id === 'pwsh' ? 'Needs PowerShell 7 installed' : 'Built into Windows',
      async () => { if (id === this.cfg.shell) return; await api.editCard(this.cfg.id, { shell: id }); },
    ]));
  }

  refresh(cfg) {
    const shellChanged = cfg.shell !== this.cfg.shell;
    this.cfg = cfg;
    this.titleEl.textContent = cfg.title || SHELL_LABEL[cfg.shell] || 'Terminal';
    this.subEl.textContent = SHELL_LABEL[cfg.shell] || '';
    if (shellChanged) this.view.start(true);
  }

  destroy() { this.view.dispose(true); if (super.destroy) super.destroy(); }
}

// ------------------------------------------------------------------ server card

class ServerCard extends PlaceCard {
  constructor(cfg) {
    super(cfg, '🖥', 'Drag device, terminal and note cards here');
    this.actions.prepend(
      iconButton('＋', 'Add a device to this server', () => openDeviceEditor(null, cfg.id)),
      iconButton('⌨', 'Open a PowerShell terminal in this server card', () => api.createCard('terminal', { parentId: cfg.id })),
    );
  }

  render() {
    super.render();
    const devs = (config.cards || []).filter((c) => c.parent === this.cfg.id && c.kind === 'device');
    if (!this.cfg.details) this.detailsEl.textContent = devs.length ? '' : 'Add devices with ＋ (or drag device cards in). ✎ for name, logo, details and place.';
    const up = devs.filter((c) => { const ctl = cards.get(c.id); return ctl && ctl.up === true; }).length;
    if (devs.length) this.countEl.textContent = `${devs.length} device${devs.length === 1 ? '' : 's'} · ${up} online`;
  }
}

// ------------------------------------------------------------------ device card

const OS_ICON = { linux: '🐧', windows: '🪟', macos: '🍎', network: '📡', other: '📟' };
const OS_LABEL = { linux: 'Linux', windows: 'Windows', macos: 'macOS', network: 'Network device', other: 'Other' };

class DeviceCard extends BaseCard {
  constructor(cfg) {
    super(cfg);
    this.el.classList.add('device-card');
    this.up = null;
    this.dot = el('span', 'dot');
    this.icon = el('span', 'grp-ic', OS_ICON[cfg.os] || '📟');
    this.titleEl = el('span', 'title', cfg.title || 'Device');
    this.titleEl.addEventListener('dblclick', () => this.edit());
    this.subEl = el('span', 'sub');
    const actions = el('div', 'actions');
    this.sshBtn = iconButton('⌨', 'SSH: open a terminal session to this device', () => this.toggleSsh());
    actions.append(
      this.sshBtn,
      iconButton('⧉', 'Copy the ssh command', () => { api.clipWrite(this.sshText()); toast('ssh command copied.'); }),
      iconButton('✎', 'Edit: address, user, port, key, notes', () => this.edit()),
      pinButton(cfg),
      iconButton('✕', 'Remove device', () => api.removeCard(cfg.id)),
    );
    this.header.append(this.dot, this.icon, this.titleEl, this.subEl, actions);
    this.info = el('div', 'dev-info');
    this.el.insertBefore(this.info, this.el.querySelector('.rs'));
    this.host = el('div', 'term-host');
    this.host.hidden = true;
    this.el.insertBefore(this.host, this.el.querySelector('.rs'));
    this.host.addEventListener('mousedown', () => setTimeout(() => this.view && this.view.focus(), 0));
    this.render();
    this.ping();
    this.pingTimer = setInterval(() => this.ping(), 30000);
  }

  sshText() { const c = this.cfg; return `ssh -p ${c.port || 22}${c.keyFile ? ` -i "${c.keyFile}"` : ''} ${c.user ? `${c.user}@` : ''}${c.host || '<address>'}`; }

  render() {
    const c = this.cfg;
    this.icon.textContent = OS_ICON[c.os] || '📟';
    this.titleEl.textContent = c.title || 'Device';
    this.subEl.textContent = c.host ? `${c.user ? c.user + '@' : ''}${c.host}${c.port && c.port !== 22 ? ':' + c.port : ''}` : 'no address';
    this.info.innerHTML = '';
    const st = this.up === null ? 'checking…' : this.up ? `online · ${this.ms} ms` : `offline${this.err ? ` (${this.err})` : ''}`;
    const row = (k, v) => { const r = el('div', 'dev-row'); r.append(el('span', 'dev-k', k), el('span', 'dev-v', v)); return r; };
    this.info.append(
      row('Status', c.host ? st : 'set an address with ✎'),
      row('System', OS_LABEL[c.os] || 'Other'),
      row('SSH', this.sshText()),
    );
    if (c.notes) this.info.appendChild(el('div', 'dev-notes', c.notes));
    const go = el('button', 'primary dev-connect', '⌨ Connect (SSH)');
    go.addEventListener('click', () => this.toggleSsh(true));
    this.info.appendChild(go);
    this.dot.className = `dot ${this.up === null ? 'loading' : this.up ? 'live' : 'error'}`;
  }

  async ping() {
    if (!this.cfg.host) { this.up = null; this.render(); return; }
    const r = await api.pingDevice(this.cfg.host, this.cfg.port || 22).catch(() => ({ up: false }));
    this.up = r.up;
    this.ms = r.ms;
    this.err = r.error;
    if (!this.host.hidden) this.dot.className = `dot ${this.up ? 'live' : 'error'}`; else this.render();
    const parent = this.cfg.parent && cards.get(this.cfg.parent);
    if (parent && parent instanceof ServerCard) parent.render();
  }

  toggleSsh(force) {
    const open = force === true ? true : this.host.hidden;
    if (open) {
      if (!this.cfg.host) { this.edit(); return; }
      this.info.hidden = true;
      this.host.hidden = false;
      this.el.classList.add('ssh-on');
      this.sshBtn.textContent = '⏻';
      this.sshBtn.title = 'Disconnect and show the device info';
      // Give the session room: at least 3×2 cells.
      const m = /^(\d)x(\d)$/.exec(this.cfg.span || '') || [0, 2, 1];
      if (+m[1] < 3 || +m[2] < 2) { this.cfg.span = `${Math.max(3, +m[1])}x${Math.max(2, +m[2])}`; layoutAll(); persistCards(); }
      if (!this.view) this.view = new TermView(this.cfg.id, this.host);
      else if (this.view.state === 'ended') this.view.start(true);
      setTimeout(() => this.view.focus(), 50);
    } else {
      if (this.view) { this.view.dispose(true); this.view = null; }
      this.host.innerHTML = '';
      this.host.hidden = true;
      this.info.hidden = false;
      this.el.classList.remove('ssh-on');
      this.sshBtn.textContent = '⌨';
      this.sshBtn.title = 'SSH: open a terminal session to this device';
      this.render();
    }
  }

  edit() { openDeviceEditor(this.cfg); }

  refresh(cfg) {
    const addrChanged = cfg.host !== this.cfg.host || cfg.port !== this.cfg.port;
    this.cfg = cfg;
    if (addrChanged) { this.up = null; this.ping(); }
    if (this.host.hidden) this.render(); else { this.titleEl.textContent = cfg.title || 'Device'; }
  }

  destroy() { clearInterval(this.pingTimer); if (this.view) this.view.dispose(true); if (super.destroy) super.destroy(); }
}

// ------------------------------------------------------------------ device editor

let devDlg = null;
function openDeviceEditor(cfg, parentId) {
  if (!devDlg) {
    devDlg = document.createElement('dialog');
    devDlg.innerHTML = `
      <form method="dialog" class="dlg-body">
        <h2 class="dv-h">Device</h2>
        <label class="fld">Name<input class="dv-title" type="text" maxlength="80" placeholder="e.g. Web server 1"></label>
        <div class="dv-grid">
          <label class="fld">Address (IP or host name)<input class="dv-host" type="text" spellcheck="false" placeholder="192.168.1.20 or srv.example.com"></label>
          <label class="fld">Port<input class="dv-port" type="number" min="1" max="65535" value="22"></label>
        </div>
        <div class="dv-grid">
          <label class="fld">User name<input class="dv-user" type="text" spellcheck="false" placeholder="root, admin, ubuntu…"></label>
          <label class="fld">System<select class="dv-os">${Object.entries(OS_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        </div>
        <div class="fld">SSH key <span class="muted small">(optional; keys in your .ssh folder are used automatically)</span>
          <div class="logo-row"><span class="dv-key muted small"></span><button type="button" class="dv-key-pick">Choose key…</button><button type="button" class="dv-key-clear">None</button></div>
        </div>
        <label class="fld">Notes<textarea class="dv-notes" rows="3" placeholder="Role, services, who to call…"></textarea></label>
        <p class="muted small">Passwords are typed in the SSH session and are never saved.</p>
        <p class="error dv-err"></p>
        <div class="dlg-actions"><button value="cancel" formnovalidate>Cancel</button><button type="button" class="primary dv-save">Save</button></div>
      </form>`;
    document.body.appendChild(devDlg);
  }
  const q = (c) => devDlg.querySelector(c);
  const state = { keyFile: (cfg && cfg.keyFile) || '' };
  q('.dv-h').textContent = cfg ? 'Edit device' : 'Add a device';
  q('.dv-title').value = cfg ? cfg.title || '' : '';
  q('.dv-host').value = cfg ? cfg.host || '' : '';
  q('.dv-port').value = cfg ? cfg.port || 22 : 22;
  q('.dv-user').value = cfg ? cfg.user || '' : '';
  q('.dv-os').value = cfg ? cfg.os || 'linux' : 'linux';
  q('.dv-notes').value = cfg ? cfg.notes || '' : '';
  q('.dv-err').textContent = '';
  const showKey = () => { q('.dv-key').textContent = state.keyFile || 'default (~/.ssh)'; };
  showKey();
  q('.dv-key-pick').onclick = async () => { const f = await api.pickKeyFile(); if (f) { state.keyFile = f; showKey(); } };
  q('.dv-key-clear').onclick = () => { state.keyFile = ''; showKey(); };
  q('.dv-save').onclick = async () => {
    const host = q('.dv-host').value.trim();
    const user = q('.dv-user').value.trim();
    if (host && !/^(?!-)[A-Za-z0-9._:%\-[\]]{1,253}$/.test(host)) { q('.dv-err').textContent = 'That address has characters an address can’t have.'; return; }
    if (user && !/^(?!-)[A-Za-z0-9._\\@-]{1,64}$/.test(user)) { q('.dv-err').textContent = 'That user name has characters a user name can’t have.'; return; }
    const patch = {
      title: q('.dv-title').value.trim() || host || 'Device', host, user, port: +q('.dv-port').value || 22,
      os: q('.dv-os').value, notes: q('.dv-notes').value, keyFile: state.keyFile || '',
    };
    try {
      if (cfg) await api.editCard(cfg.id, patch);
      else await api.createCard('device', { ...patch, parentId: parentId || undefined });
      devDlg.close();
    } catch (err) { q('.dv-err').textContent = cleanErr(err); }
  };
  devDlg.showModal();
  q(cfg ? '.dv-title' : '.dv-host').focus();
}

Object.assign(CARD_CLASSES, { terminal: TerminalCard, server: ServerCard, device: DeviceCard });
window.openDeviceEditor = openDeviceEditor;
