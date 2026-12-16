// Overseer — main process (no AI).
// Each dashboard is a file with its own window. A dashboard keeps its data flowing:
//   • "page" sources: hidden browser window per website, picked elements read every second,
//     optional live snapshots of page areas
//   • "api" sources: JSON/text endpoints fetched on their own interval (optionally from inside
//     a hidden page window, for sites behind bot protection)
// Also: saved-card inventory, presets with region/parameter templates, the public-apis catalog
// + auto-checked APIs, the popular-sites scanner, export/import, launchers, browser-card sign-in.

const { app, BrowserWindow, ipcMain, session, dialog, shell, net, safeStorage, crashReporter, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { parseCatalog, README_URL } = require('./catalog');
const { parseCookieFile } = require('./cookies-import');
const { checkApi } = require('./autocheck');
const { scanSite } = require('./scanner');
const { Assistant, DEFAULT_MODELS, PROVIDERS, PROVIDER_IDS, pickDefaultModel } = require('./assistant');

const SMOKE = ['1', 'repro', 'scanall', 'yt', 'radio'].includes(process.env.SMOKE_TEST);
if (SMOKE) app.setPath('userData', path.join(app.getPath('temp'), 'live-dashboard-smoke-' + Date.now()));

const CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';
app.userAgentFallback = CHROME_UA;
// Smooth video in browser cards (YouTube): never treat the dashboard or its cards as background
// or hidden. Windows' occlusion tracking (another window overlapping), efficiency mode (EcoQoS) and
// timer throttling otherwise starve the player, which then plays a few seconds and buffers again.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,UseEcoQoSForBackgroundProcess');
const AUTH_HOST = (SMOKE && process.env.SMOKE_AUTH_HOST) || 'accounts.google.com';

const BROWSER_PARTITION = 'persist:browser-card';
const SAMPLE_MS = 1000;
const READ_TIMEOUT_MS = 800;
const API_TIMEOUT_MS = 15000;
const FORMAT = 'live-dashboard';

const uid = () => crypto.randomBytes(5).toString('hex');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r(undefined), ms))]);
const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } };
const errMsg = (e) => (e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || String(e));
// Runs script in a page's main frame right away. (webContents.executeJavaScript waits until the
// page has fully finished loading, which busy sites never do.)
const runNow = (wc, code) => (wc.isDestroyed() ? Promise.reject(new Error('page closed')) : (wc.mainFrame || wc).executeJavaScript(code, true));

const DATA = path.join(__dirname, 'data');
const PRESETS = readJson(path.join(DATA, 'presets.json'), { presets: [] }).presets;
const AUTO = readJson(path.join(DATA, 'auto-presets.json'), { ready: [] });
const SITES = readJson(path.join(DATA, 'sites.json'), { sites: [] }).sites;
const CONTAINERS = new Set(['group', 'office', 'client', 'project', 'server']);
const SERVICES = {
  whatsapp: { url: 'https://web.whatsapp.com/', title: 'WhatsApp', skin: 'terminal' },
  messenger: { url: 'https://www.messenger.com/', title: 'Messenger' },
  teams: { url: 'https://teams.microsoft.com/v2/', title: 'Teams' },
};
const findPreset = (id) => PRESETS.find((p) => p.id === id) || AUTO.ready.find((p) => p.id === id);

const dashDir = () => path.join(app.getPath('documents'), 'Overseer');
const mainDashPath = () => path.join(app.getPath('userData'), 'dashboard.json');
const scansPath = () => path.join(app.getPath('userData'), 'scans.json');
// Shipped pre-scans (data/site-scans.json) + the user's own scans (newer wins).
const allScans = () => ({ ...readJson(path.join(DATA, 'site-scans.json'), {}), ...readJson(scansPath(), {}) });

// ---------------------------------------------------------------- helpers

function normalizeUrl(raw) {
  let url = String(raw || '').trim();
  if (!url) throw new Error('Empty URL');
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
  const u = new URL(url);
  if (!['http:', 'https:', 'file:'].includes(u.protocol)) throw new Error('Only http(s) URLs are supported');
  return u.toString();
}

const fillText = (s, p) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (p[k] != null ? String(p[k]) : m));
const fillUrl = (s, p) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (p[k] != null ? encodeURIComponent(String(p[k])) : m));

function extract(body, pathKeys) {
  let v = body;
  for (const k of pathKeys || []) {
    if (v == null || typeof v !== 'object') return null;
    v = v[k];
  }
  if (v === undefined || v === null) return null;
  if (typeof v === 'object') return JSON.stringify(v).slice(0, 1000);
  return String(v);
}

function prune(v, depth = 0) {
  if (depth > 10) return '…';
  if (Array.isArray(v)) return v.slice(0, 30).map((x) => prune(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).slice(0, 200)) out[k] = prune(v[k], depth + 1);
    return out;
  }
  if (typeof v === 'string' && v.length > 300) return v.slice(0, 300) + '…';
  return v;
}

async function fetchBody(url, headers) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const res = await net.fetch(url, { headers: { Accept: 'application/json, text/plain;q=0.9, */*;q=0.5', ...headers }, signal: ctrl.signal });
    const text = await res.text();
    return parseBody(res.ok, res.status, text, Date.now() - t0);
  } finally {
    clearTimeout(timer);
  }
}

function parseBody(ok, status, text, ms) {
  let body;
  let kind = 'text';
  try { body = JSON.parse(text); kind = 'json'; } catch { body = String(text).trim(); }
  return { ok, status, kind, body, ms };
}

// API keys / headers: encrypted with Windows DPAPI via safeStorage.
function encryptHeaders(src, text) {
  delete src.headersEnc;
  delete src.headersPlain;
  const t = String(text || '').trim();
  if (!t) return;
  if (safeStorage.isEncryptionAvailable()) src.headersEnc = safeStorage.encryptString(t).toString('base64');
  else src.headersPlain = t;
}
function headersText(src) {
  try { if (src.headersEnc) return safeStorage.decryptString(Buffer.from(src.headersEnc, 'base64')); } catch { return ''; }
  return src.headersPlain || '';
}
function headersObject(src) {
  const out = {};
  for (const line of headersText(src).split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function readScript(fields) {
  return `(() => {
    const sels = ${JSON.stringify(fields.map((f) => f.selector))};
    return sels.map((q) => {
      try {
        const el = document.querySelector(q);
        if (!el) return null;
        return (el.innerText || el.textContent || '').trim().slice(0, 1000);
      } catch (e) { return null; }
    });
  })()`;
}

// Where on screen a live-picture area is now: its anchor element plus the saved box offset.
// Scrolls the hidden page if the area is out of view.
function rectScript(selector, clip) {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const clip = ${JSON.stringify(clip || null)};
    const box = () => { const r = el.getBoundingClientRect(); return clip ? { l: r.left + clip.x, t: r.top + clip.y, w: clip.width, h: clip.height } : { l: r.left, t: r.top, w: r.width, h: r.height }; };
    let b = box();
    if (b.t < 0 || b.t + b.h > innerHeight || b.l < 0 || b.l + b.w > innerWidth) {
      window.scrollBy(b.l < 0 || b.l + b.w > innerWidth ? b.l - 20 : 0, b.t - 40);
      b = box();
    }
    const x = Math.max(0, Math.floor(b.l)), y = Math.max(0, Math.floor(b.t));
    return { x, y, width: Math.max(1, Math.ceil(Math.min(b.w, innerWidth - x))), height: Math.max(1, Math.ceil(Math.min(b.h, innerHeight - y))) };
  })()`;
}

// ---------------------------------------------------------------- dashboards

const dashboards = new Set();
const byWc = new Map();     // dashboard window webContents id -> Dashboard
const pageOwners = new Map(); // source window webContents id -> { dash, sourceId }

class Dashboard {
  constructor(file, { isMain = false } = {}) {
    this.file = file;
    this.isMain = isMain;
    this.runtimes = new Map(); // sourceId -> { win, status, failures, lastReload, picking, retryTimer }
    this.apiState = new Map(); // sourceId -> { status, values, fresh, inflight, nextAt, failures, error }
    this.snapAt = new Map();   // fieldId -> next capture time
    this.saveTimer = null;
    this.tickBusy = false;
    this.load();
  }

  load() {
    const c = readJson(this.file, null);
    if (c && Array.isArray(c.sources) && Array.isArray(c.cards)) {
      this.config = c;
      for (const s of c.sources) { s.kind = s.kind || 'page'; s.fields = s.fields || []; }
      for (const card of c.cards) if (card.parent && !c.cards.some((x) => x.id === card.parent && x.kind === 'group')) delete card.parent;
    } else {
      this.config = {
        format: FORMAT, version: 3, name: this.isMain ? 'My dashboard' : path.basename(this.file, path.extname(this.file)),
        sources: [], cards: [{ id: uid(), kind: 'browser', url: 'https://www.youtube.com', span: '2x2' }], recentPlaces: [],
      };
      this.save();
    }
    this.config.format = FORMAT;
    this.config.version = 3;
    this.config.recentPlaces = this.config.recentPlaces || [];
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 150);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    try {
      if (this.win && !this.win.isDestroyed()) {
        this.config.window = { ...this.win.getNormalBounds(), maximized: this.win.isMaximized() };
      }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.config, null, 2));
    } catch (err) {
      console.error('save failed', err);
    }
  }

  publicConfig() {
    return {
      ...this.config,
      file: this.file,
      isMain: this.isMain,
      sources: this.config.sources.map(({ headersEnc, headersPlain, ...s }) => ({ ...s, hasHeaders: !!(headersEnc || headersPlain) })),
    };
  }

  send(ch, payload) {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(ch, payload);
  }

  changed() {
    this.syncRunning();
    this.save();
    this.send('config', this.publicConfig());
  }

  // ------------------------------------------------ window

  open() {
    const w = this.config.window || {};
    const visible = w.width && screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return w.x < a.x + a.width - 100 && w.x + w.width > a.x + 100 && w.y < a.y + a.height - 100 && w.y + 40 > a.y;
    });
    this.win = new BrowserWindow({
      width: w.width || 1500, height: w.height || 940, ...(visible ? { x: w.x, y: w.y } : {}),
      minWidth: 640, minHeight: 420, title: `${this.config.name} — Overseer`, backgroundColor: '#0d1117', autoHideMenuBar: true,
      show: !SMOKE || process.env.SMOKE_SHOW === '1',
      webPreferences: { preload: path.join(__dirname, 'dashboard-preload.js'), contextIsolation: true, sandbox: true, webviewTag: true },
    });
    if (w.maximized && !SMOKE) this.win.maximize();
    const wcId = this.win.webContents.id;
    byWc.set(wcId, this);
    this.win.webContents.on('will-attach-webview', (_e, webPreferences, params) => {
      webPreferences.preload = path.join(__dirname, 'browser-preload.js');
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.backgroundThrottling = false; // video keeps full speed
      // Messaging cards (WhatsApp, Messenger, Teams) keep their own logins; everything else shares one.
      params.partition = /^persist:svc-(whatsapp|messenger|teams)$/.test(params.partition || '') ? params.partition : BROWSER_PARTITION;
      if (!/^https?:/i.test(params.src || '')) params.src = 'about:blank';
    });
    this.win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    this.win.on('resize', () => this.save());
    this.win.on('move', () => this.save());
    this.win.on('close', () => this.saveNow());
    this.win.on('closed', () => {
      byWc.delete(wcId);
      for (const id of [...this.runtimes.keys()]) this.stopSource(id);
      killTerminals(this);
      dashboards.delete(this);
      this.win = null;
    });
    this.syncRunning();
    return this;
  }

  focus() {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
  }

  // ------------------------------------------------ config helpers

  findSource(id) { return this.config.sources.find((s) => s.id === id); }
  isPlaced(src) { return this.config.cards.some((c) => c.kind === 'field' && c.sourceId === src.id); }

  // Containers: group, office, client, project. Offices and clients are top-level pins (they link
  // instead of nesting); groups don't go inside groups; no cycles.
  canNest(card, parentId) {
    if (!parentId || parentId === card.id) return false;
    const parent = this.config.cards.find((c) => c.id === parentId);
    if (!parent || !CONTAINERS.has(parent.kind)) return false;
    if (card.kind === 'office' || card.kind === 'client') return false;
    if (card.kind === 'group' && parent.kind === 'group') return false;
    if (card.kind === 'server' && parent.kind === 'server') return false;
    for (let p = parent; p; p = p.parent && this.config.cards.find((c) => c.id === p.parent)) if (p.id === card.id) return false;
    return true;
  }

  placeCard(card, beforeCardId, parentId) {
    if (this.canNest(card, parentId)) card.parent = parentId;
    else delete card.parent;
    const i = beforeCardId ? this.config.cards.findIndex((c) => c.id === beforeCardId) : -1;
    if (i < 0) this.config.cards.push(card);
    else this.config.cards.splice(i, 0, card);
    return card;
  }

  placeField(sourceId, fieldId, beforeCardId, parentId) {
    const existing = this.config.cards.find((c) => c.kind === 'field' && c.fieldId === fieldId);
    if (existing) {
      this.config.cards = this.config.cards.filter((c) => c !== existing);
      return this.placeCard(existing, beforeCardId, parentId);
    }
    const src = this.findSource(sourceId);
    const field = src && src.fields.find((f) => f.id === fieldId);
    const span = field && field.type === 'snapshot' ? '2x2' : '1x1';
    return this.placeCard({ id: uid(), kind: 'field', sourceId, fieldId, span, mode: 'line' }, beforeCardId, parentId);
  }

  // Only sources with a card on the dashboard use network / browser resources.
  syncRunning() {
    for (const src of this.config.sources) {
      const needsWindow = src.kind === 'page' || (src.kind === 'api' && src.viaPage);
      const rt = this.runtimes.get(src.id);
      if (needsWindow && this.isPlaced(src) && this.win) this.startSource(src);
      else if (rt && !rt.picking) this.stopSource(src.id);
    }
    for (const id of [...this.runtimes.keys()]) if (!this.findSource(id)) this.stopSource(id);
    for (const id of [...this.apiState.keys()]) if (!this.findSource(id)) this.apiState.delete(id);
  }

  // ------------------------------------------------ hidden page windows

  startSource(src) {
    if (this.runtimes.has(src.id)) return this.runtimes.get(src.id);
    const pageUrl = src.kind === 'api' ? src.viaPage : src.url;
    const win = new BrowserWindow({
      show: false, width: 1280, height: 860, title: `${src.name} — source`, autoHideMenuBar: true, backgroundColor: '#ffffff',
      webPreferences: {
        partition: 'persist:src-' + src.id,
        preload: path.join(__dirname, 'picker-preload.js'),
        backgroundThrottling: false, contextIsolation: true, sandbox: true,
      },
    });
    const wc = win.webContents;
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(({ url }) => { wc.loadURL(url); return { action: 'deny' }; });
    const rt = { win, status: 'loading', failures: 0, lastReload: Date.now(), picking: false, retryTimer: null, pageUrl };
    this.runtimes.set(src.id, rt);
    const wcId = wc.id;
    pageOwners.set(wcId, { dash: this, sourceId: src.id });

    wc.on('did-start-loading', () => { if (rt.status !== 'live') rt.status = 'loading'; });
    wc.on('did-finish-load', () => { rt.status = 'live'; rt.failures = 0; if (rt.picking) this.sendPickerEnable(src.id); });
    wc.on('did-fail-load', (_e, code, _d, _u, isMainFrame) => { if (!isMainFrame || code === -3) return; rt.status = 'error'; this.scheduleRetry(src.id); });
    wc.on('render-process-gone', () => { rt.status = 'error'; this.scheduleRetry(src.id); });
    win.on('close', (e) => { if (quitting || !this.runtimes.has(src.id)) return; e.preventDefault(); this.stopPicking(src.id); });
    win.on('closed', () => pageOwners.delete(wcId));
    win.loadURL(pageUrl).catch(() => {});
    return rt;
  }

  scheduleRetry(sourceId) {
    const rt = this.runtimes.get(sourceId);
    if (!rt || rt.retryTimer) return;
    rt.failures += 1;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(rt.failures, 5));
    rt.retryTimer = setTimeout(() => {
      rt.retryTimer = null;
      if (!rt.win.isDestroyed()) rt.win.loadURL(rt.pageUrl).catch(() => {});
    }, delay);
  }

  stopSource(sourceId) {
    const rt = this.runtimes.get(sourceId);
    if (!rt) return;
    this.runtimes.delete(sourceId);
    clearTimeout(rt.retryTimer);
    if (!rt.win.isDestroyed()) rt.win.destroy();
  }

  // ------------------------------------------------ picker

  sendPickerEnable(sourceId) {
    const rt = this.runtimes.get(sourceId);
    const src = this.findSource(sourceId);
    if (!rt || !src || rt.win.isDestroyed()) return;
    rt.win.webContents.send('picker:enable', { name: src.name, reloadSec: src.reloadSec, fields: src.fields.map((f) => ({ id: f.id, name: f.name, type: f.type })) });
  }

  openPicker(sourceId) {
    const src = this.findSource(sourceId);
    if (!src || src.kind !== 'page') return;
    const rt = this.startSource(src);
    rt.picking = true;
    rt.win.setTitle(`${src.name} — pick data (log in here if the site needs it)`);
    rt.win.show();
    rt.win.focus();
    rt.win.webContents.setAudioMuted(false);
    if (!rt.win.webContents.isLoading()) this.sendPickerEnable(sourceId);
  }

  stopPicking(sourceId) {
    const rt = this.runtimes.get(sourceId);
    if (!rt || rt.win.isDestroyed()) return;
    rt.picking = false;
    rt.win.webContents.send('picker:disable');
    rt.win.webContents.setAudioMuted(true);
    rt.win.hide();
    const src = this.findSource(sourceId);
    if (src && !src.fields.length) this.config.sources = this.config.sources.filter((s) => s !== src);
    this.changed();
  }

  addPickedField(src, f) {
    const type = ['chart', 'number', 'text', 'snapshot'].includes(f.type) ? f.type : 'chart';
    if (typeof f.selector !== 'string' || !f.selector.trim()) return null;
    const field = { id: uid(), name: String(f.name || 'Value').slice(0, 60), selector: f.selector.trim(), type };
    if (type === 'snapshot') {
      field.intervalSec = Math.max(2, Number(f.intervalSec) || 5);
      const c = f.clip;
      if (c && [c.x, c.y, c.width, c.height].every((n) => Number.isFinite(n)) && c.width > 4 && c.height > 4) field.clip = { x: Math.round(c.x), y: Math.round(c.y), width: Math.round(c.width), height: Math.round(c.height) };
    }
    src.fields.push(field);
    this.placeField(src.id, field.id);
    return field;
  }

  // ------------------------------------------------ API sources

  apiStateFor(id) {
    let st = this.apiState.get(id);
    if (!st) { st = { status: 'loading', values: {}, fresh: false, inflight: false, nextAt: 0, failures: 0, error: '' }; this.apiState.set(id, st); }
    return st;
  }

  async fetchViaPage(src) {
    const rt = this.startSource(src);
    for (let i = 0; i < 40 && rt.win.webContents.isLoading(); i++) await wait(250);
    const r = await withTimeout(runNow(rt.win.webContents, 
      `fetch(${JSON.stringify(src.url)}, { credentials: 'include', headers: { Accept: 'application/json, text/plain, */*' } })
        .then(async (r) => ({ ok: r.ok, status: r.status, text: await r.text() }))`, true), API_TIMEOUT_MS);
    if (!r) throw new Error('timeout');
    return parseBody(r.ok, r.status, r.text, 0);
  }

  async fetchApi(src) {
    const st = this.apiStateFor(src.id);
    st.inflight = true;
    const interval = Math.max(1, Number(src.intervalSec) || 10);
    try {
      const r = src.viaPage ? await this.fetchViaPage(src) : await fetchBody(src.url, headersObject(src));
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { http: r.status });
      st.values = Object.fromEntries(src.fields.map((f) => [f.id, extract(r.body, f.path)]));
      st.fresh = true;
      st.status = 'live';
      st.failures = 0;
      st.error = '';
      st.nextAt = Date.now() + interval * 1000;
    } catch (err) {
      st.failures += 1;
      st.status = err.http === 429 ? 'delayed' : 'error';
      st.error = errMsg(err);
      st.nextAt = Date.now() + Math.max(interval, Math.min(300, 2 ** st.failures)) * 1000;
    } finally {
      st.inflight = false;
    }
  }

  // ------------------------------------------------ the 1 s loop

  async tick() {
    if (this.tickBusy || !this.win || this.win.isDestroyed()) return;
    this.tickBusy = true;
    const now = Date.now();
    const out = {};
    try {
      await Promise.all(this.config.sources.map(async (src) => {
        if (!this.isPlaced(src) || !src.fields.length) return;
        if (src.kind === 'api') {
          const st = this.apiStateFor(src.id);
          if (!st.inflight && now >= st.nextAt) this.fetchApi(src);
          const entry = { status: st.status, error: st.error, values: {} };
          if (st.fresh) { entry.values = st.values; st.fresh = false; }
          out[src.id] = entry;
          return;
        }
        const rt = this.runtimes.get(src.id);
        if (!rt || rt.win.isDestroyed()) return;
        const wc = rt.win.webContents;
        if (src.reloadSec > 0 && !rt.picking && now - rt.lastReload >= src.reloadSec * 1000 && !wc.isLoading()) { rt.lastReload = now; wc.reload(); }
        const entry = { status: rt.status, values: {} };
        out[src.id] = entry;
        if (rt.status === 'error') return;
        const textFields = src.fields.filter((f) => f.type !== 'snapshot');
        let found = 0;
        if (textFields.length) {
          const res = await withTimeout(runNow(wc, readScript(textFields)).catch(() => undefined), READ_TIMEOUT_MS);
          if (!Array.isArray(res)) { entry.status = 'delayed'; return; }
          textFields.forEach((f, i) => { entry.values[f.id] = res[i]; if (res[i] != null) found += 1; });
          if (found === 0) entry.status = wc.isLoading() ? 'loading' : 'stale';
          else entry.status = found < textFields.length ? 'partial' : 'live';
        }
        for (const f of src.fields.filter((x) => x.type === 'snapshot')) {
          if (now < (this.snapAt.get(f.id) || 0) || rt.picking) continue;
          this.snapAt.set(f.id, now + (f.intervalSec || 5) * 1000);
          const rect = await withTimeout(runNow(wc, rectScript(f.selector, f.clip)).catch(() => null), READ_TIMEOUT_MS);
          if (!rect || rect.width < 4 || rect.height < 4) { entry.values[f.id] = null; continue; }
          const img = await withTimeout(wc.capturePage(rect).catch(() => null), 3000);
          entry.values[f.id] = img && !img.isEmpty() ? img.toDataURL() : null;
        }
      }));
    } finally {
      this.tickBusy = false;
    }
    this.send('samples', { t: now, sources: out });
  }

  // ------------------------------------------------ presets & inventory

  placePreset(item, beforeCardId, parentId) {
    const preset = findPreset(item.presetId);
    if (!preset) throw new Error('Unknown ready-made card');
    const params = { ...(item.params || {}) };
    for (const p of preset.params || []) {
      if (p.type === 'location') {
        if (params.lat == null || params.lon == null) throw new Error('Pick a place first');
        if (/\{country\}/.test(preset.url + JSON.stringify(preset.fields)) && !params.country) throw new Error('Pick a country or a town in it');
      } else if (params[p.key] == null || params[p.key] === '') params[p.key] = p.default;
    }
    const presetKey = preset.id + (preset.params ? ':' + JSON.stringify(params) : '');
    let src = this.config.sources.find((s) => s.presetKey === presetKey || (!preset.params && s.presetId === preset.id));
    if (!src) {
      src = {
        id: uid(), kind: 'api', presetId: preset.id, presetKey, params: preset.params ? params : undefined,
        name: fillText(preset.name + (preset.nameSuffix || ''), params), url: fillUrl(preset.url, params), intervalSec: preset.intervalSec || 60, fields: [],
      };
      this.config.sources.push(src);
    }
    if (params.place && params.lat != null) {
      const rp = this.config.recentPlaces.filter((r) => !(r.lat === params.lat && r.lon === params.lon));
      rp.unshift({ place: params.place, short: params.short || params.place, lat: params.lat, lon: params.lon, country: params.country });
      this.config.recentPlaces = rp.slice(0, 8);
    }
    const picks = item.fieldIndex == null ? preset.fields : [preset.fields[item.fieldIndex]].filter(Boolean);
    const placed = [];
    for (const pf of picks) {
      const name = fillText(pf.name + (preset.fieldSuffix || ''), params).slice(0, 60);
      const fpath = pf.path.map((k) => fillText(k, params));
      let field = src.fields.find((f) => JSON.stringify(f.path) === JSON.stringify(fpath));
      if (!field) { field = { id: uid(), name, path: fpath, type: pf.type }; src.fields.push(field); }
      const card = this.placeField(src.id, field.id, beforeCardId, parentId);
      // Region cards pin themselves to their place on the map.
      if (params.lat != null && !card.location) card.location = { lat: params.lat, lon: params.lon, place: params.place || params.short };
      placed.push(card);
    }
    this.apiStateFor(src.id).nextAt = 0;
    return placed;
  }

  placeScan(item, beforeCardId, parentId) {
    const scan = allScans()[item.siteUrl];
    if (!scan) throw new Error('Scan this site first');
    const host = new URL(item.siteUrl).hostname.replace(/^www\./, '');
    if (item.kind === 'api') {
      const feed = scan.api[item.index];
      const f = feed && feed.fields[item.fieldIndex || 0];
      if (!f) throw new Error('That suggestion is gone; scan again');
      let src = this.config.sources.find((s) => s.kind === 'api' && s.url === feed.endpoint);
      if (!src) {
        src = { id: uid(), kind: 'api', url: feed.endpoint, viaPage: item.siteUrl, name: `${host} feed`, intervalSec: 30, fields: [] };
        this.config.sources.push(src);
      }
      let field = src.fields.find((x) => JSON.stringify(x.path) === JSON.stringify(f.path));
      if (!field) { field = { id: uid(), name: `${f.name} · ${host}`.slice(0, 60), path: f.path, type: f.type }; src.fields.push(field); }
      this.apiStateFor(src.id).nextAt = 0;
      return [this.placeField(src.id, field.id, beforeCardId, parentId)];
    }
    const s = scan.dom[item.index];
    if (!s) throw new Error('That suggestion is gone; scan again');
    let src = this.config.sources.find((x) => x.kind === 'page' && (x.siteUrl === item.siteUrl || x.url === item.siteUrl));
    if (!src) {
      src = { id: uid(), kind: 'page', url: item.siteUrl, siteUrl: item.siteUrl, name: host, reloadSec: 0, fields: [] };
      this.config.sources.push(src);
    }
    let field = src.fields.find((x) => x.selector === s.selector);
    if (!field) {
      field = { id: uid(), name: (s.label || s.text || 'Value').slice(0, 40) + ` · ${host}`, selector: s.selector, type: s.type === 'chart' ? 'chart' : 'text' };
      src.fields.push(field);
    }
    return [this.placeField(src.id, field.id, beforeCardId, parentId)];
  }

  // Office / client / project / note / group / browser / messaging cards.
  createCard(kind, opts = {}, beforeCardId) {
    const card = { id: uid(), kind, span: '2x2' };
    if (SERVICES[kind]) {
      Object.assign(card, { kind: 'browser', service: kind, url: SERVICES[kind].url, skin: SERVICES[kind].skin, title: SERVICES[kind].title });
    } else if (kind === 'browser') {
      card.url = normalizeUrl(opts.url || 'https://www.youtube.com');
    } else if (kind === 'web') {
      // General browser: address bar, search, back/forward; starts on a search page.
      Object.assign(card, { kind: 'browser', general: true, url: normalizeUrl(opts.url || 'https://www.google.com'), title: 'Browser', span: '3x2' });
    } else if (kind === 'server') {
      Object.assign(card, { title: String(opts.title || 'Server').slice(0, 80), details: String(opts.details || '').slice(0, 5000), span: '3x2' });
    } else if (kind === 'device') {
      Object.assign(card, deviceFields({ title: 'Device', port: 22, os: 'linux', ...opts }), { span: '2x1' });
    } else if (kind === 'terminal') {
      Object.assign(card, { title: String(opts.title || '').slice(0, 80) || undefined, shell: TERM_SHELLS[opts.shell] ? opts.shell : 'powershell', span: '3x2' });
    } else if (['office', 'client', 'project', 'note', 'group'].includes(kind)) {
      card.title = String(opts.title || { office: 'Office', client: 'Client', project: 'Project', note: 'Note', group: 'Group' }[kind]).slice(0, 80);
      if (kind === 'note') { card.text = String(opts.details || '').slice(0, 20000); card.span = '1x1'; }
      if (kind === 'project') { card.notes = String(opts.details || '').slice(0, 20000); card.status = opts.status || 'Active'; }
      if (kind === 'office' || kind === 'client') { card.details = String(opts.details || '').slice(0, 5000); card.links = []; }
      if (opts.logo && /^data:image\/(png|jpeg|webp|gif);base64,/.test(opts.logo) && opts.logo.length < 400000) card.logo = opts.logo;
    } else {
      throw new Error(`Unknown card kind: ${kind}`);
    }
    if (opts.location) card.location = opts.location;
    return this.placeCard(card, beforeCardId, opts.parentId);
  }

  // ------------------------------------------------ export / launchers

  exportConfig(name) {
    const c = JSON.parse(JSON.stringify(this.config));
    c.name = name || c.name;
    c.exportedAt = new Date().toISOString();
    for (const card of c.cards) delete card.keyFile; // local SSH key paths stay on this PC
    for (const s of c.sources) {
      if (s.headersEnc || s.headersPlain) s.needsKey = true; // keys never leave this PC
      delete s.headersEnc;
      delete s.headersPlain;
    }
    return c;
  }
}

function openDashboard(file, opts = {}) {
  const abs = path.resolve(file);
  for (const d of dashboards) {
    if (path.resolve(d.file).toLowerCase() === abs.toLowerCase()) { d.focus(); return d; }
  }
  const d = new Dashboard(abs, opts);
  dashboards.add(d);
  d.open();
  return d;
}

function validDashboardFile(file) {
  const c = readJson(file, null);
  if (!c || !Array.isArray(c.sources) || !Array.isArray(c.cards)) throw new Error('That file is not a Overseer file');
  return c;
}

function safeName(s) {
  return String(s || 'Dashboard').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 60) || 'Dashboard';
}

function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function launchArgs(file) {
  return app.isPackaged ? `--dashboard "${file}"` : `"${app.getAppPath()}" --dashboard "${file}"`;
}

function dashboardArg(argv) {
  const i = argv.findIndex((a) => a === '--dashboard' || a.startsWith('--dashboard='));
  if (i < 0) return null;
  return argv[i].includes('=') ? argv[i].split('=').slice(1).join('=') : argv[i + 1] || null;
}

// ---------------------------------------------------------------- IPC plumbing

function handle(ch, fn) {
  ipcMain.handle(ch, (e, ...args) => {
    const d = byWc.get(e.sender.id);
    if (!d) throw new Error('No dashboard for this window');
    return fn(d, ...args);
  });
}
function on(ch, fn) {
  ipcMain.on(ch, (e, ...args) => {
    const d = byWc.get(e.sender.id);
    if (d) fn(d, ...args);
  });
}
function onPage(ch, fn) {
  ipcMain.on(ch, (e, ...args) => {
    const o = pageOwners.get(e.sender.id);
    if (o) fn(o.dash, o.dash.findSource(o.sourceId), ...args);
  });
}

// config & website sources
handle('config:get', (d) => d.publicConfig());
handle('dashboard:rename', (d, name) => { d.config.name = safeName(name); d.win.setTitle(`${d.config.name} — Overseer`); d.changed(); });

handle('source:add', (d, rawUrl) => {
  const url = normalizeUrl(rawUrl);
  const src = { id: uid(), kind: 'page', url, name: new URL(url).hostname.replace(/^www\./, '') || url, reloadSec: 0, fields: [] };
  d.config.sources.push(src);
  d.save();
  d.startSource(src);
  d.openPicker(src.id);
  return src.id;
});
on('source:open', (d, sourceId) => d.openPicker(sourceId));

onPage('picker:field', (d, src, f) => { if (!src) return; d.addPickedField(src, f || {}); d.changed(); d.sendPickerEnable(src.id); });
onPage('picker:fields', (d, src, list) => {
  if (!src || !Array.isArray(list)) return;
  for (const f of list.slice(0, 30)) d.addPickedField(src, f || {});
  d.changed();
  d.sendPickerEnable(src.id);
});
onPage('picker:reload', (d, src, sec) => { if (!src) return; src.reloadSec = Math.max(0, Math.min(3600, Number(sec) || 0)); d.save(); });
onPage('picker:done', (d, src) => { if (src) d.stopPicking(src.id); });

// API sources
handle('api:probe', async (_d, { url, headers }) => {
  const u = normalizeUrl(url);
  const tmp = {};
  encryptHeaders(tmp, headers);
  try {
    const r = await fetchBody(u, headersObject(tmp));
    return { ok: r.ok, status: r.status, kind: r.kind, ms: r.ms, body: r.kind === 'json' ? prune(r.body) : String(r.body).slice(0, 4000) };
  } catch (err) {
    return { ok: false, status: 0, error: err.name === 'AbortError' ? 'Timed out after 15 s' : err.message };
  }
});
handle('api:get', (d, sourceId) => {
  const src = d.findSource(sourceId);
  if (!src || src.kind !== 'api') return null;
  return { id: src.id, name: src.name, url: src.url, intervalSec: src.intervalSec, headers: headersText(src), fields: src.fields, viaPage: src.viaPage || '' };
});
handle('api:save', (d, p) => {
  let src = p.sourceId && d.findSource(p.sourceId);
  const url = normalizeUrl(p.url);
  if (!src) { src = { id: uid(), kind: 'api', fields: [] }; d.config.sources.push(src); }
  src.url = url;
  src.name = String(p.name || new URL(url).hostname.replace(/^www\./, '')).slice(0, 60);
  src.intervalSec = Math.max(1, Math.min(86400, Number(p.intervalSec) || 10));
  if (typeof p.headers === 'string') encryptHeaders(src, p.headers);
  for (const f of p.fields || []) {
    if (!Array.isArray(f.path)) continue;
    const field = { id: uid(), name: String(f.name || 'Value').slice(0, 60), path: f.path.map(String), type: ['chart', 'number', 'text'].includes(f.type) ? f.type : 'chart' };
    src.fields.push(field);
    d.placeField(src.id, field.id, p.beforeCardId, p.parentId);
  }
  if (!src.fields.length) d.config.sources = d.config.sources.filter((s) => s !== src);
  d.apiStateFor(src.id).nextAt = 0;
  d.stopSource(src.id);
  d.changed();
  return src.id;
});

// inventory
handle('inventory:get', () => ({ presets: PRESETS, auto: AUTO, sites: SITES, scans: allScans() }));

handle('inventory:place', (d, { item, beforeCardId, parentId }) => {
  if (!item) return null;
  const before = new Set(d.config.cards.map((c) => c.id));
  if (item.type === 'field') {
    const src = d.config.sources.find((s) => s.fields.some((f) => f.id === item.fieldId));
    if (!src) return null;
    d.placeField(src.id, item.fieldId, beforeCardId, parentId);
    if (src.kind === 'api') d.apiStateFor(src.id).nextAt = 0;
  } else if (item.type === 'preset') {
    d.placePreset(item, beforeCardId, parentId);
  } else if (item.type === 'scan') {
    d.placeScan(item, beforeCardId, parentId);
  } else if (item.type === 'browser') {
    d.createCard('browser', { url: item.url, parentId }, beforeCardId);
  } else if (item.type === 'card') {
    d.createCard(item.kind, { ...(item.opts || {}), parentId }, beforeCardId);
  } else if (item.type === 'group') {
    d.createCard('group', { title: item.title, parentId }, beforeCardId);
  } else {
    return null;
  }
  // Dropped on the news bar: the new cards stream across it.
  if (item.toTicker) {
    const t = tickerOf(d);
    for (const c of d.config.cards) if (!before.has(c.id) && !c.parent) t.items.push(c.id);
    t.on = true;
    tickerOf(d);
  }
  // Dropped on the world map: new cards without a place of their own are pinned where dropped.
  const at = item.dropAt;
  if (at && Number.isFinite(at.lat) && Number.isFinite(at.lon)) {
    for (const c of d.config.cards) if (!before.has(c.id) && !c.location && !c.parent) c.location = { lat: at.lat, lon: at.lon, place: String(at.place || '').slice(0, 120) };
  }
  d.changed();
  return true;
});

on('field:delete', (d, fieldId) => {
  const src = d.config.sources.find((s) => s.fields.some((f) => f.id === fieldId));
  if (!src) return;
  src.fields = src.fields.filter((f) => f.id !== fieldId);
  d.config.cards = d.config.cards.filter((c) => !(c.kind === 'field' && c.fieldId === fieldId));
  if (!src.fields.length) d.config.sources = d.config.sources.filter((s) => s !== src);
  d.changed();
});

handle('geo:search', async (_d, q) => {
  const query = String(q || '').trim();
  if (query.length < 2) return [];
  const r = await fetchBody(`https://geocoding-api.open-meteo.com/v1/search?count=8&language=en&format=json&name=${encodeURIComponent(query)}`, {});
  return ((r.body && r.body.results) || []).map((x) => ({
    place: [x.name, x.admin1, x.country].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', '),
    short: x.name, lat: Math.round(x.latitude * 100) / 100, lon: Math.round(x.longitude * 100) / 100, country: x.country_code,
  }));
});

handle('catalog:get', () => readJson(path.join(app.getPath('userData'), 'public-apis.json'), null) || readJson(path.join(DATA, 'public-apis.json'), { apis: [] }));
handle('catalog:refresh', async () => {
  const r = await fetchBody(README_URL, {});
  if (!r.ok) throw new Error(`GitHub returned HTTP ${r.status}`);
  const apis = parseCatalog(r.body);
  if (apis.length < 100) throw new Error('The list format changed; kept the current catalog');
  const data = { source: 'https://github.com/public-apis/public-apis (MIT)', fetched: new Date().toISOString().slice(0, 10), apis };
  fs.writeFileSync(path.join(app.getPath('userData'), 'public-apis.json'), JSON.stringify(data));
  return data;
});
handle('catalog:check', async (_d, entry) => {
  const r = await checkApi(entry, (url, opts) => net.fetch(url, opts));
  return r;
});

// popular sites scanner (one scan at a time)
let scanQueue = Promise.resolve();
handle('sites:scan', (d, url) => {
  const siteUrl = normalizeUrl(url);
  const job = scanQueue.then(async () => {
    const res = await scanSite(siteUrl, { onProgress: (msg) => d.send('scan:progress', { url: siteUrl, msg }) });
    const all = readJson(scansPath(), {});
    all[siteUrl] = res;
    fs.mkdirSync(path.dirname(scansPath()), { recursive: true });
    fs.writeFileSync(scansPath(), JSON.stringify(all));
    return res;
  });
  scanQueue = job.catch(() => {});
  return job;
});

on('open-external', (_d, url) => { if (/^https?:\/\//i.test(String(url))) shell.openExternal(url); });

// cards
handle('card:add-browser', (d, rawUrl) => { d.placeCard({ id: uid(), kind: 'browser', url: normalizeUrl(rawUrl || 'https://www.youtube.com'), span: '2x2' }); d.changed(); });

on('cards:update', (d, list) => {
  if (!Array.isArray(list)) return;
  const byId = new Map(d.config.cards.map((c) => [c.id, c]));
  const next = [];
  for (const item of list) {
    const card = byId.get(item && item.id);
    if (!card) continue;
    if (typeof item.span === 'string' && /^[1-6]x[1-6]$/.test(item.span)) card.span = item.span;
    if (typeof item.mode === 'string') card.mode = item.mode;
    if (typeof item.title === 'string' && card.kind !== 'field') card.title = item.title.slice(0, 80);
    if (typeof item.url === 'string' && card.kind === 'browser') card.url = item.url;
    if ('parent' in item) {
      if (item.parent && d.canNest(card, item.parent)) card.parent = item.parent;
      else delete card.parent;
    }
    next.push(card);
    byId.delete(card.id);
  }
  d.config.cards = next.concat([...byId.values()]);
  d.save();
});

// Edits from card dialogs / the map: text, logo, location, links, skin.
function applyCardEdit(d, card, patch) {
  if (typeof patch.title === 'string') card.title = patch.title.slice(0, 80);
  if (typeof patch.details === 'string') card.details = patch.details.slice(0, 5000);
  if (typeof patch.text === 'string') card.text = patch.text.slice(0, 20000);
  if (typeof patch.notes === 'string') card.notes = patch.notes.slice(0, 20000);
  if (typeof patch.status === 'string') card.status = patch.status.slice(0, 40);
  if (typeof patch.skin === 'string') card.skin = patch.skin === 'terminal' ? 'terminal' : undefined;
  if ('logo' in patch) {
    if (patch.logo && /^data:image\/(png|jpeg|webp|gif);base64,/.test(patch.logo) && patch.logo.length < 400000) card.logo = patch.logo;
    else delete card.logo;
  }
  if ('location' in patch) {
    const l = patch.location;
    if (l && Number.isFinite(+l.lat) && Number.isFinite(+l.lon)) card.location = { lat: Math.round(+l.lat * 1000) / 1000, lon: Math.round(+l.lon * 1000) / 1000, place: String(l.place || '').slice(0, 120) };
    else delete card.location;
  }
  if ('mapWin' in patch) {
    // Map-theme window: open / minimised / closed, position, size, corner snap.
    const w = patch.mapWin;
    if (w && ['open', 'min', 'closed'].includes(w.state)) {
      const n = (v) => (Number.isFinite(+v) ? Math.round(+v) : undefined);
      card.mapWin = { state: w.state, x: n(w.x), y: n(w.y), w: n(w.w), h: n(w.h), snap: ['tl', 'tr', 'bl', 'br'].includes(w.snap) ? w.snap : '' };
      // "Pinned to the map": the window is anchored to a lon/lat box (open sea), so it scales with the map.
      const g = w.geo;
      const ok = (v, m) => Number.isFinite(+v) && Math.abs(+v) <= m;
      if (g && ok(g.lon0, 180) && ok(g.lon1, 180) && ok(g.lat0, 90) && ok(g.lat1, 90)) {
        const r3 = (v) => Math.round(+v * 1000) / 1000;
        card.mapWin.geo = { lon0: r3(g.lon0), lat0: r3(g.lat0), lon1: r3(g.lon1), lat1: r3(g.lat1) };
      }
    } else delete card.mapWin;
  }
  if (card.kind === 'device') Object.assign(card, deviceFields({ ...card, ...patch }));
  if (card.kind === 'terminal' && TERM_SHELLS[patch.shell]) card.shell = patch.shell;
  if (Array.isArray(patch.links) && (card.kind === 'office' || card.kind === 'client')) {
    const ok = new Set(d.config.cards.filter((c) => c.id !== card.id && ['office', 'client', 'project'].includes(c.kind)).map((c) => c.id));
    card.links = [...new Set(patch.links.filter((x) => ok.has(x)))];
  }
}

handle('card:edit', (d, cardId, patch) => {
  const card = d.config.cards.find((c) => c.id === cardId);
  if (!card || !patch) return false;
  applyCardEdit(d, card, patch);
  d.changed();
  return true;
});

handle('card:create', (d, kind, opts) => { const c = d.createCard(kind, opts || {}); d.changed(); return c.id; });
handle('dashboard:set-theme', (d, theme) => { d.config.theme = ['map', 'map-black'].includes(theme) ? theme : 'classic'; d.changed(); return d.config.theme; });
// World-map news bar: which cards stream across it, how fast, and whether it is shown.
function tickerOf(d) {
  const t = d.config.ticker && typeof d.config.ticker === 'object' ? d.config.ticker : {};
  const ids = new Set(d.config.cards.map((c) => c.id));
  d.config.ticker = {
    on: !!t.on,
    speed: Math.max(10, Math.min(400, Math.round(+t.speed) || 70)),
    items: (Array.isArray(t.items) ? t.items : []).filter((x, i, a) => ids.has(x) && a.indexOf(x) === i).slice(0, 60),
  };
  return d.config.ticker;
}
handle('ticker:set', (d, patch) => {
  const t = tickerOf(d);
  if (!patch || typeof patch !== 'object') return t;
  if ('on' in patch) t.on = !!patch.on;
  if ('speed' in patch) t.speed = Math.max(10, Math.min(400, Math.round(+patch.speed) || t.speed));
  if (Array.isArray(patch.items)) t.items = patch.items.map(String);
  if (patch.add) { const add = [].concat(patch.add).map(String); t.items = [...t.items, ...add]; t.on = true; }
  if (patch.remove) { const rm = new Set([].concat(patch.remove).map(String)); t.items = t.items.filter((x) => !rm.has(x)); }
  tickerOf(d);
  if ('speed' in patch && Object.keys(patch).length === 1) d.save(); else d.changed(); // speed drags don't re-render
  return d.config.ticker;
});
// Free internet radio (radio-browser.info, public domain data): stations with a location, for the
// radio towers on the world map. Tries several mirrors; cached for 6 hours.
const RADIO_UA = 'LiveDashboard/0.1';
let radioCache = null;
let radioServers = null;
// Server list from DNS (_api._tcp.radio-browser.info), as radio-browser recommends; known hosts as a fallback.
async function radioMirrors() {
  if (radioServers) return radioServers;
  let names = [];
  try { names = (await require('dns').promises.resolveSrv('_api._tcp.radio-browser.info')).map((r) => r.name); } catch { /* fall back */ }
  for (const h of ['de1', 'de2', 'all']) { const n = `${h}.api.radio-browser.info`; if (!names.includes(n)) names.push(n); }
  radioServers = names.map((n) => `https://${n}`);
  return radioServers;
}
async function radioFetch(pathAndQuery, timeoutMs = 20000) {
  const errs = [];
  for (const base of await radioMirrors()) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await net.fetch(base + pathAndQuery, { headers: { 'User-Agent': RADIO_UA, Accept: 'application/json' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) { errs.push(`${base}: ${err.message}`); } finally { clearTimeout(t); }
  }
  logCrash(`radio-browser unavailable: ${errs.join(' | ')}`);
  throw new Error('No radio server answered');
}
let radioLoading = null;
handle('radio:stations', () => {
  if (radioCache && Date.now() - radioCache.t < 6 * 3600e3) return radioCache.list;
  if (!radioLoading) radioLoading = loadRadioStations().finally(() => { radioLoading = null; }); // one download for every window
  return radioLoading;
});
async function loadRadioStations() {
  const raw = await radioFetch('/json/stations/search?has_geo_info=true&hidebroken=true&is_https=true&order=clickcount&reverse=true&limit=2500');
  const seen = new Set();
  const list = [];
  for (const s of Array.isArray(raw) ? raw : []) {
    const lat = +s.geo_lat;
    const lon = +s.geo_long;
    const url = String(s.url_resolved || s.url || '');
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (!lat && !lon)) continue;
    if (!/^https:\/\//i.test(url) || s.hls === 1 || /\.m3u8(\?|$)/i.test(url)) continue; // HLS doesn't play in a plain <audio>
    const key = String(s.name || '').trim().toLowerCase() + '|' + url;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({
      id: String(s.stationuuid || ''), name: String(s.name || 'Radio').trim().slice(0, 80), url,
      lat: Math.round(lat * 1000) / 1000, lon: Math.round(lon * 1000) / 1000,
      country: String(s.country || ''), cc: String(s.countrycode || ''), state: String(s.state || ''),
      tags: String(s.tags || '').split(',').slice(0, 3).join(', '), codec: String(s.codec || ''), bitrate: +s.bitrate || 0,
      home: String(s.homepage || ''), favicon: /^https:\/\//i.test(s.favicon || '') ? String(s.favicon) : '',
    });
  }
  radioCache = { t: Date.now(), list };
  return list;
}
// Tells radio-browser a station was played (their click counter, as their API guidelines ask).
handle('radio:click', (_d, uuid) => { if (/^[0-9a-f-]{36}$/i.test(String(uuid))) radioFetch(`/json/url/${uuid}`, 8000).catch(() => {}); return true; });
handle('map:save-view', (d, view) => { if (view && Number.isFinite(view.k)) { d.config.mapView = { k: view.k, x: view.x, y: view.y }; d.save(); } });

on('card:remove', (d, cardId) => {
  const card = d.config.cards.find((c) => c.id === cardId);
  d.config.cards = d.config.cards.filter((c) => c.id !== cardId);
  if (card && CONTAINERS.has(card.kind)) for (const c of d.config.cards) if (c.parent === cardId) delete c.parent; // children stay, loose
  for (const c of d.config.cards) if (Array.isArray(c.links)) c.links = c.links.filter((x) => x !== cardId);
  if (d.config.ticker && Array.isArray(d.config.ticker.items)) d.config.ticker.items = d.config.ticker.items.filter((x) => x !== cardId);
  const t = d.terms && d.terms.get(cardId);
  if (t) { try { t.proc.kill(); } catch { /* gone */ } d.terms.delete(cardId); }
  d.changed();
});

// ---------------------------------------------------------------- terminals & SSH
// Terminal cards run PowerShell / Command Prompt / WSL on this PC in a real console (node-pty,
// ConPTY); device cards open an SSH session with Windows' own OpenSSH client. Passwords are typed
// into the terminal and never stored; SSH keys come from the user's ~/.ssh or a chosen key file.
// Sessions keep running while the card is open and end when it is removed or the window closes.

let ptyLib = null;
try { ptyLib = require('node-pty'); } catch (err) { logCrash(`node-pty unavailable: ${err.message}`); }

const sysExe = (rel) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', rel);
const TERM_SHELLS = {
  powershell: { label: 'Windows PowerShell', file: () => sysExe('WindowsPowerShell\\v1.0\\powershell.exe'), args: ['-NoLogo'] },
  pwsh: { label: 'PowerShell 7', file: () => 'pwsh.exe', args: ['-NoLogo'] },
  cmd: { label: 'Command Prompt', file: () => sysExe('cmd.exe'), args: [] },
  wsl: { label: 'WSL (Linux)', file: () => sysExe('wsl.exe'), args: [] },
};
const HOST_RE = /^(?!-)[A-Za-z0-9._:%\-\[\]]{1,253}$/;
const USER_RE = /^(?!-)[A-Za-z0-9._\\@\-]{1,64}$/;
const DEVICE_OS = ['linux', 'windows', 'macos', 'network', 'other'];

function deviceFields(o) {
  const port = Math.round(+o.port);
  return {
    title: String(o.title || 'Device').slice(0, 80),
    host: HOST_RE.test(String(o.host || '').trim()) ? String(o.host).trim() : '',
    port: port >= 1 && port <= 65535 ? port : 22,
    user: USER_RE.test(String(o.user || '').trim()) ? String(o.user).trim() : '',
    keyFile: typeof o.keyFile === 'string' && o.keyFile && !o.keyFile.startsWith('-') ? o.keyFile.slice(0, 400) : undefined,
    os: DEVICE_OS.includes(o.os) ? o.os : 'other',
    notes: String(o.notes || '').slice(0, 5000),
  };
}

function sshCommand(card) {
  if (!card.host) throw new Error('Set the device address first (✎).');
  const exe = fs.existsSync(sysExe('OpenSSH\\ssh.exe')) ? sysExe('OpenSSH\\ssh.exe') : 'ssh.exe';
  const args = ['-p', String(card.port || 22)];
  if (card.keyFile) args.push('-i', card.keyFile);
  args.push(card.user ? `${card.user}@${card.host}` : card.host);
  return { file: exe, args };
}

function termsOf(d) {
  if (!d.terms) d.terms = new Map(); // card id -> { proc, buffer }
  return d.terms;
}
function killTerminals(d) {
  for (const t of (d.terms || new Map()).values()) { try { t.proc.kill(); } catch { /* gone */ } }
  if (d.terms) d.terms.clear();
}

handle('term:shells', () => Object.entries(TERM_SHELLS).map(([id, x]) => ({ id, label: x.label })));
handle('term:start', (d, { id, cols, rows, restart }) => {
  if (!ptyLib) throw new Error('The terminal component could not load on this PC.');
  const card = d.config.cards.find((c) => c.id === id);
  if (!card || !['terminal', 'device'].includes(card.kind)) throw new Error('No such terminal card');
  const terms = termsOf(d);
  const running = terms.get(id);
  if (running && !restart) return { reattached: true, buffer: running.buffer };
  if (running) { try { running.proc.kill(); } catch { /* gone */ } terms.delete(id); }
  let file;
  let args;
  if (card.kind === 'device') ({ file, args } = sshCommand(card));
  else { const sh = TERM_SHELLS[card.shell] || TERM_SHELLS.powershell; file = sh.file(); args = sh.args; }
  const proc = ptyLib.spawn(file, args, {
    name: 'xterm-256color', cols: Math.max(20, cols | 0 || 80), rows: Math.max(5, rows | 0 || 24),
    cwd: os.homedir(), env: { ...process.env, TERM: 'xterm-256color' }, useConpty: true,
  });
  const t = { proc, buffer: '' };
  terms.set(id, t);
  proc.onData((data) => {
    t.buffer = (t.buffer + data).slice(-200000); // replay when the card is rebuilt
    d.send('term:data', { id, data });
  });
  proc.onExit(({ exitCode }) => {
    if (terms.get(id) === t) terms.delete(id);
    d.send('term:exit', { id, code: exitCode });
  });
  return { started: true, command: [path.basename(file), ...args].join(' ') };
});
on('term:write', (d, id, data) => { const t = termsOf(d).get(id); if (t && typeof data === 'string') t.proc.write(data); });
on('term:resize', (d, id, cols, rows) => { const t = termsOf(d).get(id); if (t && cols > 0 && rows > 0) { try { t.proc.resize(Math.max(20, cols | 0), Math.max(5, rows | 0)); } catch { /* exited */ } } });
on('term:kill', (d, id) => { const t = termsOf(d).get(id); if (t) { try { t.proc.kill(); } catch { /* gone */ } termsOf(d).delete(id); } });
handle('clip:read', () => clipboard.readText());
on('clip:write', (_d, text) => clipboard.writeText(String(text || '')));
handle('device:ping', (_d, host, port) => new Promise((resolve) => {
  if (!HOST_RE.test(String(host || ''))) { resolve({ up: false, error: 'no address' }); return; }
  const t0 = Date.now();
  const sock = require('net').connect({ host: String(host).replace(/^\[|\]$/g, ''), port: +port || 22 });
  const end = (r) => { sock.destroy(); resolve(r); };
  sock.setTimeout(3000, () => end({ up: false, error: 'timeout' }));
  sock.once('connect', () => end({ up: true, ms: Date.now() - t0 }));
  sock.once('error', (err) => end({ up: false, error: err.code || err.message }));
}));
handle('device:pick-key', async (d) => {
  const r = await dialog.showOpenDialog(d.win, { title: 'Choose an SSH private key', defaultPath: path.join(os.homedir(), '.ssh'), properties: ['openFile', 'showHiddenFiles'] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------------------------------------------------------------- AI assistant

const aiSettingsPath = () => path.join(app.getPath('userData'), 'ai-settings.json');
function loadAiSettings() {
  const raw = readJson(aiSettingsPath(), {});
  const keys = {};
  for (const p of PROVIDER_IDS) {
    try { keys[p] = raw.keysEnc && raw.keysEnc[p] ? safeStorage.decryptString(Buffer.from(raw.keysEnc[p], 'base64')) : ''; } catch { keys[p] = ''; }
  }
  if (SMOKE && process.env.SMOKE_FAKE_AI) keys.anthropic = 'test';
  return { provider: raw.provider || 'anthropic', models: { ...DEFAULT_MODELS, ...(raw.models || {}) }, baseUrl: raw.baseUrl || 'http://localhost:11434/v1', keys };
}
function saveAiSettings(s) {
  const keysEnc = {};
  for (const [p, k] of Object.entries(s.keys || {})) if (k) keysEnc[p] = safeStorage.encryptString(k).toString('base64');
  fs.writeFileSync(aiSettingsPath(), JSON.stringify({ provider: s.provider, models: s.models, baseUrl: s.baseUrl, keysEnc }, null, 2));
}

async function geocode(place) {
  const q = String(place || '').trim();
  if (!q) return null;
  const r = await fetchBody(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(q.split(',')[0])}`, {});
  const x = r.body && r.body.results && r.body.results[0];
  if (!x) throw new Error(`Could not find the place "${q}"`);
  const label = [x.name, x.admin1, x.country].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ');
  return { lat: Math.round(x.latitude * 100) / 100, lon: Math.round(x.longitude * 100) / 100, place: label, short: x.name, country: x.country_code };
}

function describeCard(d, c) {
  const src = c.kind === 'field' && d.findSource(c.sourceId);
  const field = src && src.fields.find((f) => f.id === c.fieldId);
  return {
    id: c.id, kind: c.kind === 'field' ? `data:${field ? field.type : '?'}` : c.service || c.kind,
    name: field ? field.name : c.title || c.url || c.kind, source: src ? src.name : undefined,
    location: c.location ? c.location.place || `${c.location.lat},${c.location.lon}` : undefined, parent: c.parent, links: c.links && c.links.length ? c.links : undefined, size: c.span,
  };
}

// Searches the same inventory the drawer shows; handles are stable strings for add_ready_card.
function searchReady(query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...t) => { const s = t.join(' ').toLowerCase(); return words.filter((w) => s.includes(w)).length; };
  const out = [];
  for (const p of PRESETS) p.fields.forEach((f, i) => {
    const score = hit(f.name, p.name, p.category);
    if (score) out.push({ score: score + 1, handle: `preset:${p.id}#${i}`, name: f.name, from: p.name, needs: (p.params || []).map((x) => x.type === 'location' ? 'place' : `${x.key} (e.g. ${x.default})`) });
  });
  for (const p of AUTO.ready) p.fields.forEach((f, i) => {
    const score = hit(f.name, p.name, p.category, p.description);
    if (score) out.push({ score, handle: `preset:${p.id}#${i}`, name: f.name, from: `${p.name} (free API)`, sample: f.sample });
  });
  const scans = allScans();
  for (const s of SITES) {
    const sc = scans[s.url];
    if (!sc) continue;
    const base = hit(s.name, s.category, s.url);
    sc.dom.slice(0, 6).forEach((x, i) => { const score = base + hit(x.label, x.text); if (score) out.push({ score, handle: `scan:${s.url}#dom${i}`, name: x.label || x.text, from: s.name, now: x.text, live: x.live }); });
    sc.api.forEach((a, i) => a.fields.forEach((f, j) => { const score = base + hit(f.name); if (score) out.push({ score, handle: `scan:${s.url}#api${i}.${j}`, name: f.name, from: `${s.name} feed`, sample: f.sample }); }));
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 15).map(({ score, ...r }) => r);
}

function parseHandle(handle) {
  let m = /^preset:([^#]+)#(\d+)$/.exec(handle || '');
  if (m) return { type: 'preset', presetId: m[1], fieldIndex: +m[2] };
  m = /^scan:(.+)#dom(\d+)$/.exec(handle || '');
  if (m) return { type: 'scan', siteUrl: m[1], kind: 'dom', index: +m[2] };
  m = /^scan:(.+)#api(\d+)\.(\d+)$/.exec(handle || '');
  if (m) return { type: 'scan', siteUrl: m[1], kind: 'api', index: +m[2], fieldIndex: +m[3] };
  throw new Error('Unknown handle; use one returned by search_ready_cards or scan_website');
}

const findCard = (d, id) => { const c = d.config.cards.find((x) => x.id === id); if (!c) throw new Error(`No card with id ${id}`); return c; };

async function execAiTool(d, name, input) {
  const { scoreLeaves } = require('./autocheck');
  switch (name) {
    case 'list_dashboard':
      return { theme: d.config.theme || 'classic', cards: d.config.cards.map((c) => describeCard(d, c)) };
    case 'search_ready_cards': {
      const r = searchReady(input.query);
      return r.length ? r : 'Nothing ready matches. Try probe_api with a known free endpoint, or scan_website.';
    }
    case 'add_ready_card': {
      const item = parseHandle(input.handle);
      if (item.type === 'preset') {
        const preset = findPreset(item.presetId);
        if (!preset) throw new Error('Unknown preset');
        item.params = { ...(input.params || {}) };
        if ((preset.params || []).some((p) => p.type === 'location')) {
          if (!input.place) throw new Error('This card needs a place: call again with "place"');
          Object.assign(item.params, await geocode(input.place));
        }
      }
      const cards = item.type === 'preset' ? d.placePreset(item, null, input.parent_id) : d.placeScan(item, null, input.parent_id);
      if (input.place && item.type !== 'preset') { const loc = await geocode(input.place); for (const c of cards) c.location = loc; }
      d.changed();
      return { added: cards.map((c) => describeCard(d, c)) };
    }
    case 'probe_api': {
      const r = await fetchBody(normalizeUrl(input.url), {});
      return { http: r.status, ok: r.ok, kind: r.kind, best_values: r.kind === 'json' ? scoreLeaves(r.body, 8).map((l) => ({ path: l.path, value: String(l.value).slice(0, 60), type: l.type })) : undefined, response: r.kind === 'json' ? prune(r.body) : String(r.body).slice(0, 2000) };
    }
    case 'add_api_card': {
      const url = normalizeUrl(input.url);
      const src = { id: uid(), kind: 'api', url, name: String(input.name || new URL(url).hostname).slice(0, 60), intervalSec: Math.max(1, Math.min(86400, input.interval_sec || 60)), fields: [] };
      d.config.sources.push(src);
      const loc = input.place ? await geocode(input.place) : null;
      const cards = [];
      for (const f of input.fields || []) {
        const field = { id: uid(), name: String(f.name).slice(0, 60), path: (f.path || []).map(String), type: ['chart', 'number', 'text'].includes(f.type) ? f.type : 'chart' };
        src.fields.push(field);
        const c = d.placeField(src.id, field.id, null, input.parent_id);
        if (loc) c.location = loc;
        cards.push(c);
      }
      d.apiStateFor(src.id).nextAt = 0;
      d.changed();
      return { added: cards.map((c) => describeCard(d, c)) };
    }
    case 'scan_website': {
      const url = normalizeUrl(input.url);
      const res = await scanSite(url, {});
      const all = readJson(scansPath(), {});
      all[url] = res;
      fs.writeFileSync(scansPath(), JSON.stringify(all));
      if (res.blocked) return 'The site showed a bot check / consent wall / error page to the hidden browser. Ask the user to use "+ Website" and pick the value visibly.';
      return {
        page_values: res.dom.slice(0, 10).map((x, i) => ({ handle: `scan:${url}#dom${i}`, label: x.label, now: x.text, live: x.live, selector: x.selector })),
        data_feeds: res.api.flatMap((a, i) => a.fields.map((f, j) => ({ handle: `scan:${url}#api${i}.${j}`, name: f.name, sample: f.sample, polled: a.count }))),
      };
    }
    case 'add_website_value': {
      const url = normalizeUrl(input.url);
      let src = d.config.sources.find((s) => s.kind === 'page' && s.url === url);
      if (!src) { src = { id: uid(), kind: 'page', url, name: new URL(url).hostname.replace(/^www\./, ''), reloadSec: 0, fields: [] }; d.config.sources.push(src); }
      const field = d.addPickedField(src, { selector: input.selector, name: input.name, type: input.type });
      if (!field) throw new Error('Invalid selector');
      d.changed();
      return { added: [describeCard(d, d.config.cards.find((c) => c.fieldId === field.id))] };
    }
    case 'create_card': {
      const loc = input.place ? await geocode(input.place) : null;
      const c = d.createCard(input.kind, { title: input.title, details: input.details, notes: input.details, url: input.url, host: input.host, user: input.user, port: input.port, shell: input.shell, parentId: input.parent_id, location: loc || undefined });
      d.changed();
      return { added: describeCard(d, c) };
    }
    case 'set_card_location': {
      const c = findCard(d, input.card_id);
      applyCardEdit(d, c, { location: input.place ? await geocode(input.place) : null });
      d.changed();
      return describeCard(d, c);
    }
    case 'move_card': {
      const c = findCard(d, input.card_id);
      if (input.parent_id && !d.canNest(c, input.parent_id)) throw new Error('That card cannot go inside that one (offices/clients stay top-level; no group in group)');
      if (input.parent_id) c.parent = input.parent_id; else delete c.parent;
      d.changed();
      return describeCard(d, c);
    }
    case 'link_cards': {
      const a = findCard(d, input.from_id);
      findCard(d, input.to_id);
      if (a.kind !== 'office' && a.kind !== 'client') throw new Error('Links start from an office or client card');
      const links = new Set(a.links || []);
      if (input.unlink) links.delete(input.to_id); else links.add(input.to_id);
      applyCardEdit(d, a, { links: [...links] });
      d.changed();
      return describeCard(d, a);
    }
    case 'resize_card': {
      const c = findCard(d, input.card_id);
      c.span = `${Math.min(6, Math.max(1, input.width))}x${Math.min(6, Math.max(1, input.height))}`;
      d.changed();
      return describeCard(d, c);
    }
    case 'remove_card':
      findCard(d, input.card_id);
      d.config.cards = d.config.cards.filter((c) => c.id !== input.card_id);
      d.changed();
      return 'removed (still in Saved)';
    case 'embed_on_map': {
      const c = findCard(d, input.card_id);
      if (c.parent) throw new Error('Only top-level cards can be embedded; move it out of its container first');
      const prev = c.mapWin || {};
      applyCardEdit(d, c, { mapWin: { ...prev, state: input.state || 'open', snap: input.corner && input.corner !== 'free' ? input.corner : '', w: prev.w || 420, h: prev.h || 280, x: prev.x || 40, y: prev.y || 60 } });
      d.changed();
      return { ...describeCard(d, c), map: c.mapWin, note: (d.config.theme || '').startsWith('map') ? undefined : 'Shows in the world-map theme (set_theme map or map-black).' };
    }
    case 'set_theme':
      d.config.theme = ['map', 'map-black'].includes(input.theme) ? input.theme : 'classic';
      d.changed();
      return `theme: ${d.config.theme}`;
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

const assistant = new Assistant({ getSettings: loadAiSettings, execTool: execAiTool });

handle('ai:settings-get', () => {
  const s = loadAiSettings();
  return {
    provider: s.provider, models: s.models, baseUrl: s.baseUrl, hasKey: Object.fromEntries(Object.entries(s.keys).map(([k, v]) => [k, !!v])),
    providers: PROVIDER_IDS.map((id) => ({ id, label: PROVIDERS[id].label, note: PROVIDERS[id].note || '', login: !!(PROVIDERS[id].loginUrl || PROVIDERS[id].oauth) })),
  };
});
handle('ai:settings-set', (_d, patch) => {
  const s = loadAiSettings();
  if (PROVIDER_IDS.includes(patch.provider)) s.provider = patch.provider;
  if (patch.models) s.models = { ...s.models, ...patch.models };
  if (typeof patch.baseUrl === 'string') s.baseUrl = patch.baseUrl.trim();
  for (const [p, k] of Object.entries(patch.keys || {})) if (typeof k === 'string') s.keys[p] = k.trim(); // '' clears
  saveAiSettings(s);
  return true;
});
handle('ai:models', async (_d, provider) => assistant.listModels(provider, loadAiSettings()));

// "Sign in with …": the user signs in to the service in an app window and creates a key there;
// the key is picked up from the page (or the clipboard when they press Copy), checked with the
// service, stored encrypted, and the window closes. OpenRouter uses its real OAuth (PKCE) login.
// General users never have to find or paste an API key.
const AI_LOGIN_PARTITION = 'persist:ai-login';
const OPENROUTER_CALLBACK = 'http://localhost:3000/live-dashboard-callback';
let aiLogin = null; // { provider, win, done(result), keyRe, ... }

ipcMain.on('ai-login:info', (e) => {
  const L = aiLogin && aiLogin.win && !aiLogin.win.isDestroyed() && aiLogin.win.webContents;
  const mine = L && (e.sender === L || BrowserWindow.fromWebContents(e.sender) && BrowserWindow.fromWebContents(e.sender).getParentWindow() === aiLogin.win);
  if (!mine) { e.returnValue = {}; return; }
  const P = PROVIDERS[aiLogin.provider];
  e.returnValue = {
    label: P.label, keyRe: P.keyRe ? P.keyRe.source : '',
    guide: P.oauth ? `Sign in to ${P.label} and press Authorize. Overseer connects automatically.`
      : `Sign in to ${P.label}, then press “Create key” (any name). Overseer picks the key up automatically and keeps it encrypted on this PC.`,
  };
});
ipcMain.on('ai-login:found', (e, key) => { if (aiLogin && typeof key === 'string') aiLogin.candidate(key); });

function setupAiLoginSession() {
  const ses = session.fromPartition(AI_LOGIN_PARTITION);
  ses.webRequest.onBeforeSendHeaders({ urls: [`*://${AUTH_HOST}/*`] }, (details, cb) => {
    const h = details.requestHeaders;
    for (const k of Object.keys(h)) if (/^sec-ch-ua/i.test(k)) delete h[k];
    h['User-Agent'] = FIREFOX_UA;
    cb({ requestHeaders: h });
  });
  ses.webRequest.onBeforeRequest({ urls: [`${OPENROUTER_CALLBACK}*`] }, (details, cb) => {
    cb({ cancel: true });
    if (aiLogin && aiLogin.oauthCallback) aiLogin.oauthCallback(details.url);
  });
}

async function finishAiLogin(provider, key) {
  const s = loadAiSettings();
  s.keys[provider] = key;
  s.provider = provider;
  let model = s.models[provider];
  if (!model) {
    try { model = pickDefaultModel(provider, await assistant.listModels(provider, s)); } catch { model = ''; }
    s.models[provider] = model || DEFAULT_MODELS[provider] || '';
  }
  saveAiSettings(s);
  return { ok: true, provider, model: s.models[provider] };
}

// Google refuses "Continue with Google" inside embedded windows on some sites ("This browser or
// app may not be secure"). Then, or when the user picks "Use my browser", the key page opens in
// the default browser where they are already signed in, and the app catches the key from the
// clipboard when they press Copy (only text shaped like that service's key, for 15 minutes).
function aiLoginExternal(d, provider, resolve, note) {
  const P = PROVIDERS[provider];
  const before = clipboard.readText();
  const started = Date.now();
  let finished = false;
  const tried = new Set();
  const done = (r) => {
    if (finished) return;
    finished = true;
    clearInterval(timer);
    if (aiLogin && aiLogin.external === timer) aiLogin = null;
    if (r.ok) assistant.reset(d);
    resolve(r);
  };
  const timer = setInterval(async () => {
    if (Date.now() - started > 15 * 60 * 1000) { done({ ok: false, error: 'No key was copied in 15 minutes. Press Sign in to try again.' }); return; }
    const t = clipboard.readText();
    if (t === before) return;
    const m = String(t).match(P.keyRe);
    if (!m || tried.has(m[0])) return;
    tried.add(m[0]);
    if (await Assistant.checkKey(provider, m[0])) done(await finishAiLogin(provider, m[0]));
    else d.send('ai:login-status', { provider, text: 'That key was refused by the service. Create a new one and press Copy.' });
  }, 800);
  aiLogin = { provider, external: timer, cancel: () => done({ ok: false, cancelled: true }) };
  d.send('ai:login-status', { provider, text: `${note ? note + ' ' : ''}Sign in to ${P.label} in your browser, press “Create key”, then press Copy. The app picks it up automatically.` });
  shell.openExternal(P.loginUrl);
}
handle('ai:login-cancel', () => { if (aiLogin && aiLogin.cancel) aiLogin.cancel(); else if (aiLogin && aiLogin.win && !aiLogin.win.isDestroyed()) aiLogin.win.close(); return true; });

handle('ai:login', (d, provider, opts = {}) => new Promise((resolve) => {
  const P = PROVIDERS[provider];
  if (!P || !(P.loginUrl || P.oauth)) { resolve({ ok: false, error: 'This service has no sign-in page.' }); return; }
  if (aiLogin && aiLogin.cancel) aiLogin.cancel();
  if (aiLogin && aiLogin.win && !aiLogin.win.isDestroyed()) aiLogin.win.close();
  if (opts.external && P.keyRe) { aiLoginExternal(d, provider, resolve); return; }
  const win = new BrowserWindow({
    width: 1100, height: 820, parent: d.win, title: `Sign in with ${P.label}`, autoHideMenuBar: true, backgroundColor: '#ffffff',
    webPreferences: { partition: AI_LOGIN_PARTITION, preload: path.join(__dirname, 'ai-login-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  let finished = false;
  let clipTimer = null;
  const tried = new Set();
  const status = (t) => { try { win.webContents.send('ai-login:status', t); } catch { /* closed */ } };
  const done = (r) => {
    if (finished) return;
    finished = true;
    clearInterval(clipTimer);
    aiLogin = null;
    if (!win.isDestroyed()) win.close();
    if (r.ok) assistant.reset(d);
    resolve(r);
  };
  aiLogin = {
    provider, win,
    candidate: async (key) => {
      if (finished || tried.has(key)) return;
      tried.add(key);
      status(`Key found, checking it with ${P.label}…`);
      if (await Assistant.checkKey(provider, key)) done(await finishAiLogin(provider, key));
      else status('That key was refused by the service. Create a new key and it will be picked up.');
    },
  };
  if (P.oauth) {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    aiLogin.oauthCallback = async (url) => {
      const code = new URL(url).searchParams.get('code');
      if (!code) { done({ ok: false, error: 'Sign-in was cancelled.' }); return; }
      try {
        const res = await net.fetch('https://openrouter.ai/api/v1/auth/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }) });
        const body = await res.json().catch(() => ({}));
        const key = body && body.key;
        if (!key) throw new Error((body && body.error && (body.error.message || body.error)) || `HTTP ${res.status}`);
        done(await finishAiLogin(provider, key));
      } catch (err) { done({ ok: false, error: `OpenRouter sign-in failed: ${err.message}` }); }
    };
    win.loadURL(`https://openrouter.ai/auth?callback_url=${encodeURIComponent(OPENROUTER_CALLBACK)}&code_challenge=${challenge}&code_challenge_method=S256`).catch(() => {});
  } else {
    // Many key pages only show the full key behind a Copy button: watch the clipboard too,
    // only while this window is open and only for text shaped like this service's key.
    const before = clipboard.readText();
    clipTimer = setInterval(() => {
      const t = clipboard.readText();
      if (t === before) return;
      const m = String(t).match(P.keyRe);
      if (m) aiLogin && aiLogin.candidate(m[0]);
    }, 800);
    win.loadURL(P.loginUrl).catch(() => {});
  }
  // "Continue with Google" and similar open pop-ups: keep them in the same signed-in session.
  win.webContents.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      parent: win, autoHideMenuBar: true, width: 520, height: 700,
      webPreferences: { partition: AI_LOGIN_PARTITION, preload: path.join(__dirname, 'ai-login-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    },
  }));
  // Google said no to the embedded window: carry on in the user's own browser instead.
  const watchRejected = (wc) => {
    const check = (_e, url) => {
      if (finished || !P.keyRe || !/accounts\.google\.com\/.*(rejected|disallowed_useragent|deniedsigninrejected)/i.test(String(url))) return;
      finished = true;
      clearInterval(clipTimer);
      aiLogin = null;
      if (!win.isDestroyed()) win.close();
      aiLoginExternal(d, provider, resolve, 'Google blocks sign-in inside apps, so this continues in your browser.');
    };
    wc.on('did-navigate', check);
    wc.on('did-redirect-navigation', check);
    wc.on('did-navigate-in-page', check);
  };
  watchRejected(win.webContents);
  win.webContents.on('did-create-window', (child) => watchRejected(child.webContents));
  win.on('closed', () => done({ ok: false, cancelled: true }));
}));
handle('ai:logout', async (_d, provider) => {
  const s = loadAiSettings();
  if (s.keys[provider] !== undefined) s.keys[provider] = '';
  saveAiSettings(s);
  return true;
});
handle('ai:reset', (d) => { assistant.reset(d); return true; });
handle('ai:send', async (d, text) => {
  const q = String(text || '').trim().slice(0, 4000);
  if (!q) return null;
  await assistant.send(d, q, (ev) => d.send('ai:event', ev));
  return true;
});


// export / import / launchers
handle('dashboard:export', async (d) => {
  const r = SMOKE && process.env.SMOKE_EXPORT_FILE ? { filePath: process.env.SMOKE_EXPORT_FILE } : await dialog.showSaveDialog(d.win, {
    title: 'Export dashboard',
    defaultPath: path.join(app.getPath('documents'), safeName(d.config.name) + '.rdash'),
    filters: [{ name: 'Overseer', extensions: ['rdash'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, JSON.stringify(d.exportConfig(), null, 2));
  return { file: r.filePath, keysRemoved: d.config.sources.filter((s) => s.headersEnc || s.headersPlain).length };
});

handle('dashboard:import', async (d) => {
  const r = SMOKE && process.env.SMOKE_IMPORT_FILE ? { filePaths: [process.env.SMOKE_IMPORT_FILE] } : await dialog.showOpenDialog(d.win, { title: 'Import dashboard', filters: [{ name: 'Overseer', extensions: ['rdash', 'json'] }], properties: ['openFile'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const c = validDashboardFile(r.filePaths[0]);
  fs.mkdirSync(dashDir(), { recursive: true });
  const copy = uniquePath(dashDir(), safeName(c.name || path.basename(r.filePaths[0], path.extname(r.filePaths[0]))), '.rdash');
  delete c.window;
  fs.writeFileSync(copy, JSON.stringify(c, null, 2));
  openDashboard(copy);
  return { file: copy, needsKey: c.sources.filter((s) => s.needsKey).map((s) => s.name) };
});

handle('dashboard:launcher', async (d, name) => {
  const base = safeName(name || d.config.name);
  const r = SMOKE && process.env.SMOKE_LAUNCHER_DIR
    ? { filePath: path.join(process.env.SMOKE_LAUNCHER_DIR, base + '.lnk') }
    : await dialog.showSaveDialog(d.win, {
      title: 'Save launcher (opens this dashboard in its own window)',
      defaultPath: path.join(app.getPath('desktop'), base + '.lnk'),
      filters: [{ name: 'Windows shortcut', extensions: ['lnk'] }],
    });
  if (r.canceled || !r.filePath) return null;
  fs.mkdirSync(dashDir(), { recursive: true });
  const file = uniquePath(SMOKE && process.env.SMOKE_LAUNCHER_DIR ? process.env.SMOKE_LAUNCHER_DIR : dashDir(), base, '.rdash');
  const c = JSON.parse(JSON.stringify(d.config)); // keeps encrypted keys: same PC, same user
  c.name = base;
  if (d.win && !d.win.isDestroyed()) c.window = { ...d.win.getNormalBounds(), maximized: d.win.isMaximized() };
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
  const ok = shell.writeShortcutLink(r.filePath, 'create', {
    target: process.execPath, args: launchArgs(file), cwd: path.dirname(process.execPath),
    description: `Overseer: ${base}`, icon: process.execPath, iconIndex: 0,
  });
  if (!ok) throw new Error('Windows refused to create the shortcut there');
  return { shortcut: r.filePath, file };
});

handle('dashboard:open-file', (_d, file) => { validDashboardFile(file); openDashboard(file); return true; });
handle('dashboard:show-file', (d) => { shell.showItemInFolder(d.file); return true; });

// browser-card sign-in
handle('browser:import-cookies', async (d) => {
  let file = SMOKE ? process.env.SMOKE_COOKIE_FILE : null;
  if (!file) {
    const pick = await dialog.showOpenDialog(d.win, {
      title: 'Import YouTube / Google cookies',
      filters: [{ name: 'Exported cookies', extensions: ['txt', 'json'] }, { name: 'All files', extensions: ['*'] }],
      properties: ['openFile'],
    });
    if (pick.canceled || !pick.filePaths[0]) return null;
    file = pick.filePaths[0];
  }
  const parsed = parseCookieFile(fs.readFileSync(file, 'utf8'));
  const ses = session.fromPartition(BROWSER_PARTITION);
  let imported = 0;
  const failed = [];
  for (const c of parsed.cookies) {
    try { await ses.cookies.set(c); imported += 1; } catch (err) { failed.push(`${c.name}: ${err.message}`); }
  }
  await ses.cookies.flushStore();
  return { imported, failed: failed.length, skipped: parsed.skipped, firstError: failed[0] || '' };
});
handle('browser:clear-login', async () => { await session.fromPartition(BROWSER_PARTITION).clearStorageData(); return true; });

// Browser cards never change their user agent while navigating (that crashed the app after the
// password step). The Firefox identity on the sign-in host comes from the header rewrite below
// plus browser-preload.js, which asks for it here before the page's scripts run.
ipcMain.on('browser:identity', (e) => { e.returnValue = { authHost: AUTH_HOST, ua: FIREFOX_UA }; });

function setupBrowserSession() {
  const ses = session.fromPartition(BROWSER_PARTITION);
  ses.webRequest.onBeforeSendHeaders({ urls: [`*://${AUTH_HOST}/*`] }, (details, cb) => {
    const h = details.requestHeaders;
    for (const k of Object.keys(h)) if (/^sec-ch-ua/i.test(k)) delete h[k];
    h['User-Agent'] = FIREFOX_UA;
    cb({ requestHeaders: h });
  });
}

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => { contents.loadURL(url); return { action: 'deny' }; });
});

// ---------------------------------------------------------------- crash log

function logCrash(what) {
  try { fs.appendFileSync(path.join(app.getPath('userData'), 'crash.log'), `${new Date().toISOString()} ${what}\n`); } catch { /* ignore */ }
}
crashReporter.start({ uploadToServer: false });
process.on('uncaughtException', (err) => logCrash(`main uncaughtException: ${err && err.stack}`));
app.on('render-process-gone', (_e, wc, dd) => logCrash(`renderer gone (${wc.getType()} ${wc.getURL().slice(0, 120)}): ${dd.reason} ${dd.exitCode}`));
app.on('child-process-gone', (_e, dd) => logCrash(`child gone: ${dd.type} ${dd.reason} ${dd.exitCode}`));

// ---------------------------------------------------------------- start

let quitting = false;
app.on('before-quit', () => { quitting = true; for (const d of dashboards) d.saveNow(); });
app.on('window-all-closed', () => app.quit());

const gotLock = SMOKE ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const file = dashboardArg(argv);
    if (file && fs.existsSync(file)) openDashboard(file);
    else {
      const main = [...dashboards].find((d) => d.isMain);
      if (main) main.focus(); else openDashboard(mainDashPath(), { isMain: true });
    }
  });

  app.whenReady().then(() => {
    setupBrowserSession();
    setupAiLoginSession();
    const file = dashboardArg(process.argv);
    let first;
    if (file && fs.existsSync(file)) first = openDashboard(file);
    else first = openDashboard(mainDashPath(), { isMain: true });
    setInterval(() => { for (const d of dashboards) d.tick(); }, SAMPLE_MS);
    if (process.env.SMOKE_TEST === 'repro') require('./scripts/repro-redirect')({ app, mainWin: first.win });
    else if (process.env.SMOKE_TEST === 'scanall') require('./scripts/prescan-sites')({ app, scanSite, SITES, out: path.join(DATA, 'site-scans.json') });
    else if (process.env.SMOKE_TEST === 'yt') require('./scripts/yt-check')({ app, dash: first });
    else if (process.env.SMOKE_TEST === 'radio') require('./scripts/map-radio-check')({ app, dash: first });
    else if (SMOKE) require('./scripts/smoke-run')({ app, dash: first, dashboards, openDashboard, uid, execAiTool });
  });
}
