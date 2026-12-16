/* global LightweightCharts, parseNum, api */
'use strict';

const grid = document.getElementById('grid');
const summaryEl = document.getElementById('summary');

const MAX_SPAN = 6;
const MIN_W = 200;       // smallest cell before the grid compacts / scrolls
const MIN_H = 116;
const TARGET_ASPECT = 1.6;
const MAX_POINTS = 7200; // 2 h of 1 s samples per card
const CANDLE_SEC = 10;
const RANGES = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600], ['All', 0]];
const INV_MIME = 'application/x-live-dashboard-item';
const CARD_MIME = 'application/x-live-dashboard-card';

let config = { sources: [], cards: [] };
const cards = new Map(); // cardId -> controller
let hintEl = null;
let resizing = null;     // freezes auto-fit while a card is being resized

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// Read live so cards follow the theme (classic / green map / true-black map).
const COLORS = {
  get up() { return css('--up'); }, get down() { return css('--down'); }, get text() { return css('--muted'); },
  get grid() { return css('--chart-grid') || css('--border'); }, get accent() { return css('--accent'); },
};
function refreshChartColors() {
  for (const ctl of cards.values()) {
    if (!ctl.chart) continue;
    ctl.chart.applyOptions({ layout: { textColor: COLORS.text }, grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } } });
  }
}

// ------------------------------------------------------------------ utils

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function iconButton(label, title, onClick) {
  const b = el('button', null, label);
  b.title = title;
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(e); });
  return b;
}

const cleanErr = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

function fmt(v, compact) {
  const a = Math.abs(v);
  if (compact && a >= 10000) return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 }).format(v);
  const digits = a === 0 ? 2 : a < 1 ? 6 : a < 100 ? 4 : 2;
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(v);
}

function ago(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

function tierFor(w, h) {
  if (w >= 480 && h >= 280) return 'large';
  if (w >= 300 && h >= 180) return 'medium';
  if (w >= 190 && h >= 110) return 'small';
  return 'tiny';
}

function spanOf(cfg) {
  const m = /^(\d)x(\d)$/.exec(cfg.span || '');
  return m ? [Math.min(MAX_SPAN, +m[1]), Math.min(MAX_SPAN, +m[2])] : [1, 1];
}

function persistCards() {
  const ordered = [...cards.values()].sort((a, b) => a.order - b.order);
  api.updateCards(ordered.map((c) => ({ id: c.cfg.id, span: c.cfg.span, mode: c.cfg.mode, url: c.cfg.url, title: c.cfg.title, parent: c.cfg.parent || null })));
}

// ------------------------------------------------------------------ base card

class BaseCard {
  constructor(cfg) {
    this.cfg = cfg;
    this.order = 0;
    this.el = el('div', 'card');
    this.el.dataset.id = cfg.id;
    this.header = el('header', 'card-h');
    this.header.draggable = true;
    this.el.appendChild(this.header);
    this.resizeObs = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      const tier = tierFor(width, height);
      this.el.dataset.size = `${Math.round(width)}×${Math.round(height)}`;
      if (tier !== this.el.dataset.tier) {
        this.el.dataset.tier = tier;
        this.onTier(tier);
      }
    });
    this.resizeObs.observe(this.el);
    this.addResizeHandle();
    setupDrag(this);
  }

  // Drag the corner: the card snaps to whole grid cells, with a live size badge.
  addResizeHandle() {
    const h = el('div', 'rs');
    h.title = 'Drag to resize · double-click to reset';
    this.el.appendChild(h);
    h.addEventListener('dblclick', (e) => { e.stopPropagation(); this.cfg.span = this.cfg.kind === 'field' ? '1x1' : '2x2'; layoutAll(); persistCards(); });
    h.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { h.setPointerCapture(e.pointerId); } catch { /* window listeners below still track the drag */ }
      const container = this.el.parentElement;
      const cs = getComputedStyle(container);
      const cols = cs.gridTemplateColumns.split(' ').length;
      const colW = parseFloat(cs.gridTemplateColumns.split(' ')[0]);
      const rowH = parseFloat(cs.gridAutoRows);
      const gap = parseFloat(cs.columnGap) || 12;
      const start = { x: e.clientX, y: e.clientY, w: this.el.offsetWidth, h: this.el.offsetHeight };
      resizing = this;
      document.body.classList.add('resizing', 'dragging');
      this.el.classList.add('is-resizing');
      const badge = el('div', 'rs-badge');
      this.el.appendChild(badge);
      const move = (ev) => {
        const w = Math.max(1, Math.min(cols, MAX_SPAN, Math.round((start.w + ev.clientX - start.x + gap) / (colW + gap))));
        const hh = Math.max(1, Math.min(MAX_SPAN, Math.round((start.h + ev.clientY - start.y + gap) / (rowH + gap))));
        badge.textContent = `${w} × ${hh}`;
        if (this.cfg.span !== `${w}x${hh}`) { this.cfg.span = `${w}x${hh}`; this.el.style.gridColumn = `span ${w}`; this.el.style.gridRow = `span ${hh}`; }
      };
      const up = () => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('mousemove', move, true);
        window.removeEventListener('mouseup', up, true);
        if (!resizing) return;
        badge.remove();
        resizing = null;
        document.body.classList.remove('resizing', 'dragging');
        this.el.classList.remove('is-resizing');
        layoutAll();
        persistCards();
      };
      // Track on the whole window (mouse + pointer events) so fast drags never lose the handle.
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    });
  }

  onTier() {}
  destroy() { this.resizeObs.disconnect(); }
}

// ------------------------------------------------------------------ field card (chart / number / text / snapshot)

class FieldCard extends BaseCard {
  constructor(cfg, source, field) {
    super(cfg);
    this.source = source;
    this.field = field;
    this.type = field.type;
    this.el.dataset.type = this.type;
    this.points = [];
    this.history = [];
    this.first = null;
    this.lastText = null;
    this.range = 0;
    this.candle = null;

    this.dot = el('span', 'dot loading');
    this.titleEl = el('span', 'title', field.name);
    this.subEl = el('span', 'sub', source.name);
    const actions = el('div', 'actions');
    if (this.type === 'chart') {
      this.modeBtn = iconButton(cfg.mode === 'candle' ? '▥' : '∿', 'Switch line / candlestick', () => this.toggleMode());
      actions.appendChild(this.modeBtn);
    }
    const isApi = source.kind === 'api';
    actions.append(
      pinButton(cfg),
      iconButton('⚙', isApi ? 'Edit this API (URL, refresh rate, more values)' : 'Open this site (log in, add more values)',
        () => (isApi ? openApiDialog({ sourceId: source.id }) : api.openSource(source.id))),
      iconButton('✕', 'Remove from dashboard (stays in Saved APIs)', () => api.removeCard(cfg.id)),
    );
    this.header.append(this.dot, this.titleEl, this.subEl, actions);

    if (this.type === 'snapshot') {
      this.img = el('img', 'snap');
      this.img.alt = field.name;
      this.snapInfo = el('div', 'snap-info', 'Waiting for the first snapshot…');
      this.el.append(this.img, this.snapInfo);
      return;
    }

    this.kpi = el('div', 'kpi');
    this.valEl = el('span', 'val', '—');
    this.chgEl = el('span', 'chg');
    this.kpi.append(this.valEl, this.chgEl);
    this.rawEl = el('div', 'raw');
    this.rawEl.hidden = true;
    this.el.append(this.kpi, this.rawEl);

    if (this.type === 'text') {
      this.histEl = el('div', 'hist');
      this.el.appendChild(this.histEl);
    } else {
      this.chartEl = el('div', 'chart');
      this.el.appendChild(this.chartEl);
      if (this.type === 'chart') {
        this.rangesEl = el('div', 'ranges');
        for (const [label, sec] of RANGES) {
          const b = el('button', sec === this.range ? 'on' : '', label);
          b.addEventListener('click', () => {
            this.range = sec;
            [...this.rangesEl.children].forEach((c) => c.classList.toggle('on', c === b));
            this.applyRange();
          });
          this.rangesEl.appendChild(b);
        }
        this.el.appendChild(this.rangesEl);
      }
      this.initChart();
    }
  }

  initChart() {
    this.chart = LightweightCharts.createChart(this.chartEl, {
      autoSize: true,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: COLORS.text, fontFamily: 'Segoe UI, system-ui, sans-serif', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: COLORS.grid }, horzLines: { color: COLORS.grid } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.08 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: true, rightOffset: 2 },
      crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
      localization: { priceFormatter: (p) => fmt(p, true) },
    });
    this.makeSeries();
  }

  makeSeries() {
    if (this.series) this.chart.removeSeries(this.series);
    this.candle = null;
    this.color = null;
    if (this.type === 'chart' && this.cfg.mode === 'candle') {
      this.series = this.chart.addCandlestickSeries({ upColor: COLORS.up, downColor: COLORS.down, wickUpColor: COLORS.up, wickDownColor: COLORS.down, borderVisible: false });
      const bars = [];
      for (const p of this.points) this.pushCandle(p.t, p.v, bars);
      this.series.setData(bars);
    } else {
      this.series = this.chart.addAreaSeries({ lineWidth: 2, priceLineVisible: this.type === 'chart', lastValueVisible: this.type === 'chart' });
      this.series.setData(this.points.map((p) => ({ time: p.t, value: p.v })));
      this.recolor();
    }
    this.applyTierToChart(this.el.dataset.tier);
    this.applyRange();
  }

  pushCandle(t, v, bars) {
    const bt = Math.floor(t / CANDLE_SEC) * CANDLE_SEC;
    let c = this.candle;
    if (!c || c.time !== bt) {
      c = this.candle = { time: bt, open: c ? c.close : v, high: v, low: v, close: v };
      if (bars) bars.push(c);
    } else {
      c.high = Math.max(c.high, v);
      c.low = Math.min(c.low, v);
      c.close = v;
    }
    return c;
  }

  recolor() {
    if (!this.series || this.cfg.mode === 'candle') return;
    const last = this.points.at(-1);
    const color = last && this.first != null && last.v < this.first ? COLORS.down : COLORS.up;
    if (color === this.color) return;
    this.color = color;
    this.series.applyOptions({ lineColor: color, topColor: color + '55', bottomColor: color + '05' });
  }

  toggleMode() {
    this.cfg.mode = this.cfg.mode === 'candle' ? 'line' : 'candle';
    this.modeBtn.textContent = this.cfg.mode === 'candle' ? '▥' : '∿';
    this.makeSeries();
    persistCards();
  }

  applyRange() {
    if (!this.chart) return;
    const ts = this.chart.timeScale();
    if (!this.range || this.type !== 'chart') { ts.fitContent(); return; }
    const per = this.cfg.mode === 'candle' ? CANDLE_SEC : 1;
    const bars = this.cfg.mode === 'candle' ? Math.ceil(this.points.length / CANDLE_SEC) : this.points.length;
    ts.setVisibleLogicalRange({ from: Math.max(0, bars - Math.ceil(this.range / per)), to: bars + 1 });
  }

  onTier(tier) { this.applyTierToChart(tier); }

  applyTierToChart(tier) {
    if (!this.chart) return;
    const spark = this.type === 'number' || tier === 'small';
    this.chart.applyOptions({
      rightPriceScale: { visible: !spark }, timeScale: { visible: !spark },
      grid: { vertLines: { visible: !spark }, horzLines: { visible: !spark } },
      crosshair: { vertLine: { visible: !spark }, horzLine: { visible: !spark } },
      handleScroll: !spark, handleScale: !spark,
    });
    if (this.series && this.type === 'chart') this.series.applyOptions({ lastValueVisible: !spark, priceLineVisible: !spark });
    this.renderValue();
  }

  setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.dot.className = 'dot ' + status;
    this.dot.title = {
      live: 'Live', loading: 'Loading…', delayed: 'Slow to respond / rate limited', partial: 'Some values missing',
      stale: 'Value not found (layout changed or login needed?)', error: 'Connection error, retrying', parse: 'Not a number', off: 'Not connected',
    }[status] || status;
  }

  update(tMs, text, status) {
    if (this.type === 'snapshot') {
      if (!text) { this.setStatus(['loading', 'error', 'delayed', 'off'].includes(status) ? status : 'stale'); return; }
      this.setStatus('live');
      this.img.src = text;
      this.snapInfo.textContent = `updated ${new Date(tMs).toLocaleTimeString()}`;
      return;
    }
    if (text == null) { this.setStatus(['loading', 'error', 'delayed', 'off'].includes(status) ? status : 'stale'); return; }

    if (this.type === 'text') {
      this.setStatus(status === 'partial' ? 'live' : status);
      if (text !== this.lastText) {
        this.lastText = text;
        this.history.unshift({ t: tMs, text });
        if (this.history.length > 50) this.history.pop();
        this.valEl.textContent = text;
        this.valEl.title = text;
        this.renderHistory();
      }
      this.chgEl.textContent = this.history.length ? `changed ${ago(this.history[0].t)}` : '';
      return;
    }

    const v = parseNum(text);
    if (v == null) {
      this.setStatus('parse');
      this.rawEl.hidden = false;
      this.rawEl.textContent = `Not a number: “${text.slice(0, 80)}”`;
      return;
    }
    this.rawEl.hidden = true;
    this.setStatus(status === 'partial' ? 'live' : status);

    const t = Math.floor(tMs / 1000);
    const last = this.points.at(-1);
    if (last && last.t >= t) last.v = v;
    else {
      this.points.push({ t, v });
      if (this.points.length > MAX_POINTS) this.points.shift();
    }
    if (this.first == null) this.first = v;
    const time = this.points.at(-1).t;
    if (this.type === 'chart' && this.cfg.mode === 'candle') this.series.update({ ...this.pushCandle(time, v) });
    else { this.series.update({ time, value: v }); this.recolor(); }
    this.renderValue();
  }

  renderValue() {
    if (this.type === 'text' || this.type === 'snapshot') return;
    const last = this.points.at(-1);
    if (!last) return;
    const compact = this.el.dataset.tier === 'tiny' || this.el.dataset.tier === 'small';
    this.valEl.textContent = fmt(last.v, compact);
    this.valEl.title = String(last.v);
    const diff = last.v - this.first;
    const pct = this.first ? (diff / Math.abs(this.first)) * 100 : 0;
    const arrow = diff > 0 ? '▲' : diff < 0 ? '▼' : '•';
    this.chgEl.className = 'chg ' + (diff > 0 ? 'up' : diff < 0 ? 'down' : '');
    this.chgEl.textContent = compact ? `${arrow} ${pct.toFixed(2)}%` : `${arrow} ${fmt(Math.abs(diff), true)} (${pct.toFixed(2)}%) since start`;
  }

  renderHistory() {
    this.histEl.innerHTML = '';
    for (const h of this.history.slice(0, 20)) {
      const row = el('div');
      row.append(el('span', null, new Date(h.t).toLocaleTimeString()), el('span', null, h.text));
      this.histEl.appendChild(row);
    }
  }

  destroy() {
    super.destroy();
    if (this.chart) this.chart.remove();
  }
}

// ------------------------------------------------------------------ containers (cards inside a card)
// Group, office, client and project cards hold other cards in their own auto-fit grid.

const CONTAINER_KINDS = new Set(['group', 'office', 'client', 'project', 'server']);

// Same rules as main.canNest: offices/clients stay top-level (they link), no group in group, no cycles.
function canNest(cfg, parentId) {
  if (!parentId) return true;
  const parent = cards.get(parentId);
  if (!parent || !CONTAINER_KINDS.has(parent.cfg.kind) || parentId === cfg.id) return false;
  if (cfg.kind === 'office' || cfg.kind === 'client') return false;
  if (cfg.kind === 'group' && parent.cfg.kind === 'group') return false;
  if (cfg.kind === 'server' && parent.cfg.kind === 'server') return false;
  for (let p = parent; p; p = p.cfg.parent && cards.get(p.cfg.parent)) if (p.cfg.id === cfg.id) return false;
  return true;
}

function pinButton(cfg) {
  return iconButton('📍', cfg.location ? `Pinned to ${cfg.location.place || 'a place'} (click to change)` : 'Pin to a place on the map', () => pinCard(cfg));
}

async function pinCard(cfg) {
  const r = await window.askPlace(cfg.location);
  if (r === undefined) return;
  await api.editCard(cfg.id, { location: r });
  toast(r ? `Pinned to ${r.place}` : 'Unpinned');
}

class ContainerCard extends BaseCard {
  constructor(cfg, icon, emptyText) {
    super(cfg);
    this.el.classList.add('container', cfg.kind);
    this.icon = el('span', 'grp-ic', icon);
    this.titleEl = el('span', 'title', cfg.title || cfg.kind);
    this.titleEl.title = 'Double-click to rename';
    this.titleEl.addEventListener('dblclick', () => this.edit());
    this.countEl = el('span', 'sub');
    this.actions = el('div', 'actions');
    this.header.append(this.icon, this.titleEl, this.countEl, this.actions);
    this.body = el('div', 'cbody');
    this.el.appendChild(this.body);
    this.inner = el('div', 'grid inner');
    this.inner.dataset.group = cfg.id;
    this.emptyEl = el('div', 'inner-empty', emptyText || 'Drag cards here');
    this.inner.appendChild(this.emptyEl);
    this.el.appendChild(this.inner);
    setupContainerDrop(this.inner, cfg.id);
    new ResizeObserver(queueLayout).observe(this.inner);
  }

  edit() {
    ask({
      title: 'Rename', hint: '', value: this.cfg.title || '', ok: 'Rename',
      onOk: (v) => { this.cfg.title = v.trim().slice(0, 80) || this.cfg.title; this.titleEl.textContent = this.cfg.title; persistCards(); },
    });
  }

  refresh(cfg) {
    this.cfg = cfg;
    this.titleEl.textContent = cfg.title || cfg.kind;
  }
}

class GroupCard extends ContainerCard {
  constructor(cfg) {
    super(cfg, '▦');
    this.body.hidden = true;
    this.actions.append(
      iconButton('✎', 'Rename group', () => this.edit()),
      pinButton(cfg),
      iconButton('✕', 'Remove group (its cards move back to the dashboard)', () => api.removeCard(cfg.id)),
    );
  }
}
const CARD_CLASSES = { group: GroupCard }; // more kinds register themselves (cards-extra.js)

// ------------------------------------------------------------------ browser card (YouTube etc.)

class BrowserCard extends BaseCard {
  constructor(cfg) {
    super(cfg);
    this.el.classList.add('browser');
    if (cfg.service) this.el.classList.add('svc-' + cfg.service);
    this.el.classList.toggle('skin-terminal', cfg.skin === 'terminal'); // frame look before the page loads
    this.dot = el('span', 'dot live');
    this.titleEl = el('span', 'title', cfg.title || 'Browser');
    this.subEl = el('span', 'sub', new URL(cfg.url).hostname);

    const view = document.createElement('webview');
    // WhatsApp / Messenger / Teams each keep their own login; other browser cards share one.
    view.setAttribute('partition', cfg.service ? `persist:svc-${cfg.service}` : 'persist:browser-card');
    view.setAttribute('src', cfg.url);
    view.setAttribute('allowpopups', '');
    this.view = view;
    this.zoom = 1;
    view.addEventListener('dom-ready', () => { this.fitZoom(true); this.applySkin(this.cfg.skin); });
    // Desktop-only web apps (WhatsApp, Messenger, Teams) lay out at desktop width and are scaled
    // down to the card, so they stay readable instead of collapsing.
    new ResizeObserver(() => this.fitZoom(false)).observe(view);

    const nav = el('div', 'nav');
    nav.append(
      iconButton('‹', 'Back', () => view.canGoBack() && view.goBack()),
      iconButton('›', 'Forward', () => view.canGoForward() && view.goForward()),
      iconButton('⟳', 'Reload', () => view.reload()),
      iconButton('⌂', 'Home', () => this.go(cfg.url)),
    );
    const actions = el('div', 'actions');
    this.accountBtn = iconButton('👤', 'Account: sign in, import cookies, sign out', () => this.toggleMenu());
    actions.append(
      iconButton('▣', 'Black & green look on / off', () => api.editCard(cfg.id, { skin: this.cfg.skin === 'terminal' ? '' : 'terminal' })),
      pinButton(cfg),
    );
    if (!cfg.service) actions.append(this.accountBtn);
    actions.append(iconButton('✕', 'Remove card', () => api.removeCard(cfg.id)));
    this.header.append(this.dot, this.titleEl, this.subEl, nav, actions);
    if (cfg.general) {
      // General browser: type an address or search words.
      this.el.classList.add('general');
      const bar = el('form', 'addr');
      this.addr = el('input');
      this.addr.type = 'text';
      this.addr.spellcheck = false;
      this.addr.placeholder = 'Search or type an address';
      this.addr.value = cfg.url;
      this.addr.addEventListener('focus', () => this.addr.select());
      bar.appendChild(this.addr);
      bar.addEventListener('submit', (e) => {
        e.preventDefault();
        const v = this.addr.value.trim();
        if (!v) return;
        const looksUrl = /^[a-z]+:\/\//i.test(v) || (/^[^\s]+\.[a-z]{2,}(\/|:|$)/i.test(v) && !/\s/.test(v)) || /^localhost(:\d+)?/.test(v);
        this.go(looksUrl ? (/^[a-z]+:\/\//i.test(v) ? v : `https://${v}`) : `https://www.google.com/search?q=${encodeURIComponent(v)}`);
        view.focus();
      });
      this.el.appendChild(bar);
      view.addEventListener('did-navigate', (e) => { if (document.activeElement !== this.addr) this.addr.value = e.url; });
      view.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame && document.activeElement !== this.addr) this.addr.value = e.url; });
    }

    this.menu = el('div', 'menu');
    this.menu.hidden = true;
    const item = (label, hint, fn) => {
      const b = el('button', null);
      b.append(el('span', null, label), el('small', null, hint));
      b.addEventListener('click', (e) => { e.stopPropagation(); this.menu.hidden = true; fn(); });
      this.menu.appendChild(b);
    };
    item('Sign in with Google', 'Signs in right here in the card', () => this.go(GOOGLE_SIGNIN_URL));
    item('Import cookies…', 'Use your login from Edge / Chrome (cookies.txt or JSON)', () => importCookies());
    item('How to export cookies', 'Step-by-step', () => showCookieHelp());
    item('Sign out / clear login', 'Removes saved logins for all browser cards', () => clearBrowserLogin());
    this.el.appendChild(this.menu);
    this.el.insertBefore(view, this.el.querySelector('.rs'));

    view.addEventListener('page-title-updated', (e) => { this.titleEl.textContent = e.title; });
    view.addEventListener('did-navigate', (e) => { try { this.subEl.textContent = new URL(e.url).hostname; } catch { /* ignore */ } });
    view.addEventListener('did-start-loading', () => { this.dot.className = 'dot loading'; });
    view.addEventListener('did-stop-loading', () => { this.dot.className = 'dot live'; });
    view.addEventListener('did-fail-load', (e) => { if (e.isMainFrame && e.errorCode !== -3) this.dot.className = 'dot error'; });
  }

  go(url) {
    this.view.loadURL(url).catch((err) => { if (!/ERR_ABORTED/.test(err.message)) toast(err.message, 'error'); });
  }

  fitZoom(force) {
    const design = DESIGN_WIDTH[this.cfg.service];
    if (!design) return;
    const w = this.view.clientWidth;
    if (!w) return;
    const f = Math.max(0.4, Math.min(1, w / design));
    if (!force && Math.abs(f - this.zoom) < 0.02) return;
    try { this.view.setZoomFactor(f); this.zoom = f; } catch { /* not attached yet: dom-ready retries */ }
  }

  // Black & green look without recolouring media: the site's own dark mode where it has one
  // (WhatsApp), otherwise a dark mode that re-inverts pictures and videos; plus green accents.
  async applySkin(skin) {
    const on = skin === 'terminal';
    this.el.classList.toggle('skin-terminal', on);
    const v = this.view;
    try {
      for (const k of this.skinKeys || []) await v.removeInsertedCSS(k);
      this.skinKeys = [];
      if (!on) { if (this.cfg.service === 'whatsapp') await v.executeJavaScript(WA_DARK_OFF_JS); return; }
      this.skinKeys.push(await v.insertCSS(ACCENT_CSS));
      if (this.cfg.service === 'whatsapp') {
        await v.executeJavaScript(WA_DARK_ON_JS);
        this.skinKeys.push(await v.insertCSS(WA_BLACK_CSS));
      }
      // Still a light page (site without a usable dark mode)? Use the media-safe dark mode.
      await new Promise((r) => setTimeout(r, 700));
      if (this.cfg.skin !== 'terminal') return;
      const lum = await v.executeJavaScript(PAGE_LUMINANCE_JS);
      if (lum > 0.45) this.skinKeys.push(await v.insertCSS(DARK_INVERT_CSS));
    } catch { /* page not ready yet: dom-ready applies it */ }
  }

  refresh(cfg) {
    const skinChanged = cfg.skin !== this.cfg.skin;
    this.cfg = cfg;
    if (skinChanged) this.applySkin(cfg.skin);
  }

  toggleMenu() {
    this.menu.hidden = !this.menu.hidden;
    if (!this.menu.hidden) {
      const close = (e) => { if (!this.menu.contains(e.target) && e.target !== this.accountBtn) { this.menu.hidden = true; document.removeEventListener('mousedown', close, true); } };
      document.addEventListener('mousedown', close, true);
    }
  }
}

// Web apps that only work at desktop width: laid out at this width, scaled to the card.
const DESIGN_WIDTH = { whatsapp: 1000, messenger: 920, teams: 1150 };

// Green accents that never touch text contrast or media.
const ACCENT_CSS = `
  ::selection { background: #14532d !important; color: #eaffef !important; }
  * { scrollbar-color: #1f7a42 #000 !important; }
  a:not([role]) { color: #4ade80; }
`;

// WhatsApp's own dark mode (body.dark), kept on even when WhatsApp re-renders.
const WA_DARK_ON_JS = `(() => {
  const on = () => { if (document.body && !document.body.classList.contains('dark')) document.body.classList.add('dark'); };
  window.__ldDark = true;
  on();
  if (!window.__ldDarkObs) {
    window.__ldDarkObs = new MutationObserver(() => { if (window.__ldDark) on(); });
    window.__ldDarkObs.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['class'] });
  }
  return true;
})()`;
const WA_DARK_OFF_JS = `(() => { window.__ldDark = false; if (document.body) document.body.classList.remove('dark'); return true; })()`;

// WhatsApp dark, pushed to true black with green: backgrounds and bubbles only; text stays light, media untouched.
const WA_BLACK_CSS = `
  body.dark {
    --app-background: #000 !important; --app-background-stripe: #000 !important;
    --panel-background: #000 !important; --panel-background-colored: #020a05 !important; --panel-background-deeper: #000 !important;
    --panel-header-background: #04130a !important; --conversation-panel-background: #000 !important;
    --conversation-header-background: #04130a !important; --compose-input-background: #06180c !important;
    --compose-panel-background: #020a05 !important; --search-container-background: #000 !important;
    --search-input-background: #06180c !important; --background-default: #000 !important; --background-default-hover: #06180c !important;
    --background-default-active: #0a2614 !important; --intro-background: #000 !important; --rich-text-panel-background: #000 !important;
    --incoming-background: #0b140e !important; --incoming-background-deeper: #0b140e !important;
    --outgoing-background: #0d4223 !important; --outgoing-background-deeper: #0d4223 !important;
    --primary: #e3ffe9 !important; --primary-strong: #f2fff5 !important; --secondary: #86c79b !important; --secondary-lighter: #6faf86 !important;
    --teal: #22c55e !important; --teal-lighter: #4ade80 !important; --unread-marker-background: #16a34a !important;
    --border-list: #0f2d18 !important; --border-panel: #0f2d18 !important; --border-stronger: #164f29 !important;
  }
  body.dark, body.dark #app { background: #000 !important; }
`;

// For sites without a dark mode: invert the page, then re-invert pictures and videos so they look normal.
const DARK_INVERT_CSS = `
  html { filter: invert(1) hue-rotate(180deg) !important; background: #fff !important; }
  img, video, canvas, picture, iframe, embed, object, svg image, [style*="background-image"], [role="img"] { filter: hue-rotate(-180deg) invert(1) !important; }
`;

const PAGE_LUMINANCE_JS = `(() => {
  const lum = (e) => { const m = getComputedStyle(e).backgroundColor.match(/[\\d.]+/g); if (!m) return null; const [r, g, b, a = 1] = m.map(Number); return a < 0.1 ? null : (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
  for (const start of [document.elementFromPoint(innerWidth / 2, innerHeight / 2), document.body, document.documentElement]) {
    for (let e = start; e; e = e.parentElement) { const l = lum(e); if (l != null) return l; }
  }
  return 1;
})()`;

// ------------------------------------------------------------------ browser-card login helpers

const GOOGLE_SIGNIN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&uilel=3&passive=true&continue='
  + encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=https%3A%2F%2Fwww.youtube.com%2F');

function reloadBrowserCards() {
  for (const c of cards.values()) if (c instanceof BrowserCard) c.view.reload();
}

async function importCookies() {
  try {
    const r = await api.importCookies();
    if (!r) return;
    if (!r.imported) {
      showMessage('No cookies imported', r.skipped
        ? `The file had ${r.skipped} cookies, but none for YouTube or Google. Export them while youtube.com is open in your browser.`
        : `Nothing usable was found in that file.${r.firstError ? ' First error: ' + r.firstError : ''}`);
      return;
    }
    reloadBrowserCards();
    toast(`Imported ${r.imported} YouTube/Google cookies${r.failed ? `, ${r.failed} rejected` : ''}${r.skipped ? `, ${r.skipped} other sites ignored` : ''}. Reloaded.`);
  } catch (err) {
    showMessage('Import failed', cleanErr(err));
  }
}

async function clearBrowserLogin() {
  if (!(await confirmBox('Sign out of browser cards?', 'This removes the saved logins and cookies of all browser cards (YouTube included). Your dashboard and data cards are not affected.', 'Sign out'))) return;
  await api.clearLogin();
  reloadBrowserCards();
  toast('Signed out of browser cards.');
}

function showCookieHelp() {
  showMessage('Use your browser login in the card', [
    '1. In Edge or Chrome, sign in to youtube.com as usual.',
    '2. Install a cookie export extension, e.g. “Get cookies.txt LOCALLY” or “Cookie-Editor”.',
    '3. With youtube.com open, export its cookies (Netscape cookies.txt or JSON).',
    '4. Optional: also export from google.com for a longer-lasting login.',
    '5. In the card, choose 👤 → Import cookies… and select the file.',
    '',
    'Only YouTube/Google cookies are imported; everything else in the file is ignored. Treat the exported file like a password and delete it afterwards.',
  ].join('\n'));
}

// ------------------------------------------------------------------ drag & drop (reorder, into/out of groups, from the drawer)

let dragId = null;

function moveCard(id, beforeId, parentId) {
  const ctl = cards.get(id);
  if (!ctl) return;
  if (parentId && !canNest(ctl.cfg, parentId)) { toast(ctl.cfg.kind === 'office' || ctl.cfg.kind === 'client' ? 'Offices and clients stay on the dashboard; link them instead (✎).' : 'That card can’t go in there.'); parentId = ctl.cfg.parent || null; }
  const ids = [...cards.values()].sort((a, b) => a.order - b.order).map((c) => c.cfg.id).filter((x) => x !== id);
  const i = beforeId ? ids.indexOf(beforeId) : -1;
  if (i < 0) ids.push(id); else ids.splice(i, 0, id);
  ids.forEach((x, n) => { const c = cards.get(x); c.order = n; c.el.style.order = n; });
  const newParent = parentId || null;
  if ((ctl.cfg.parent || null) !== newParent) {
    ctl.cfg.parent = newParent || undefined;
    mountCard(ctl);
  }
  layoutAll();
  persistCards();
}

// A small chip as the drag image, instead of the browser's picture of the whole (wide) header.
function dragGhost(e, icon, label) {
  if (!e.dataTransfer || !e.dataTransfer.setDragImage) return;
  const g = el('div', 'drag-ghost');
  g.append(el('span', 'dg-ic', icon || '▣'), el('span', 'dg-t', String(label || '').slice(0, 40)));
  document.body.appendChild(g);
  e.dataTransfer.setDragImage(g, 14, 14);
  setTimeout(() => g.remove(), 0);
}

const cardLabel = (ctl) => (ctl.titleEl && ctl.titleEl.textContent) || ctl.cfg.title || ctl.cfg.kind;

function setupDrag(card) {
  card.header.addEventListener('dragstart', (e) => {
    // Map windows are moved with the pointer (map.js), never with a native drag.
    if (resizing || card.el.classList.contains('map-win') || e.target.closest && e.target.closest('button, input, select, textarea')) { e.preventDefault(); return; }
    dragId = card.cfg.id;
    e.dataTransfer.effectAllowed = 'copyMove';
    e.dataTransfer.setData(CARD_MIME, dragId);
    dragGhost(e, card.icon ? card.icon.textContent : '▣', cardLabel(card));
    document.body.classList.add('dragging');
    if (card.cfg.kind !== 'group') document.body.classList.add('card-dragging');
  });
  card.header.addEventListener('dragend', () => {
    dragId = null;
    document.body.classList.remove('dragging', 'card-dragging', 'inv-dragging');
    document.querySelectorAll('.drop-target').forEach((n) => n.classList.remove('drop-target'));
  });
  card.el.addEventListener('dragover', (e) => {
    const fromInv = e.dataTransfer.types.includes(INV_MIME);
    if (!fromInv && (!dragId || dragId === card.cfg.id)) return;
    if (card.cfg.kind === 'group' && e.target.closest('.inner')) return; // let the group's inner area take it
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = fromInv ? 'copy' : 'move';
    card.el.classList.add('drop-target');
  });
  card.el.addEventListener('dragleave', () => card.el.classList.remove('drop-target'));
  card.el.addEventListener('drop', (e) => {
    if (card.cfg.kind === 'group' && e.target.closest('.inner')) return;
    e.preventDefault();
    e.stopPropagation();
    card.el.classList.remove('drop-target');
    const parent = card.cfg.parent || null;
    const inv = e.dataTransfer.getData(INV_MIME);
    if (inv) { dropInventoryItem(inv, card.cfg.id, parent); return; }
    if (!dragId || dragId === card.cfg.id) return;
    moveCard(dragId, card.cfg.id, parent);
  });
}

// A grid area (the dashboard or a group's inside) that accepts cards dropped on empty space.
function setupContainerDrop(container, parentId) {
  container.addEventListener('dragover', (e) => {
    const fromInv = e.dataTransfer.types.includes(INV_MIME);
    if (!fromInv && !dragId) return;
    if (parentId && dragId && cards.get(dragId) && !canNest(cards.get(dragId).cfg, parentId)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = fromInv ? 'copy' : 'move';
    container.classList.add('drop-zone');
  });
  container.addEventListener('dragleave', (e) => { if (!container.contains(e.relatedTarget)) container.classList.remove('drop-zone'); });
  container.addEventListener('drop', (e) => {
    container.classList.remove('drop-zone');
    const inv = e.dataTransfer.getData(INV_MIME);
    if (!inv && !dragId) return;
    e.preventDefault();
    e.stopPropagation();
    if (inv) dropInventoryItem(inv, null, parentId);
    else moveCard(dragId, null, parentId);
  });
}
setupContainerDrop(grid, null);

async function dropInventoryItem(json, beforeCardId, parentId) {
  document.body.classList.remove('dragging', 'inv-dragging');
  let item;
  try { item = JSON.parse(json); } catch { return; }
  if (item.type === 'browser' && !item.url) {
    ask({ title: 'Add a browser card', hint: 'Any website, e.g. YouTube.', value: 'https://www.youtube.com', ok: 'Add card', onOk: (v) => api.place({ type: 'browser', url: v }, beforeCardId, parentId) });
    return;
  }
  if (item.type === 'preset' && item.needsParams) {
    const params = await askPresetParams(item.presetId);
    if (!params) return;
    item.params = params;
  }
  try { await api.place(item, beforeCardId, parentId); } catch (err) { toast(cleanErr(err), 'error'); }
}

// ------------------------------------------------------------------ auto-fit layout

function packRows(items, cols) {
  const occ = [];
  let rows = 0;
  const free = (r, c, w, h) => {
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (occ[y] && occ[y][x]) return false;
    return true;
  };
  for (const [w0, h] of items) {
    const w = Math.min(w0, cols);
    let placed = false;
    for (let r = 0; !placed; r++) {
      for (let c = 0; c + w <= cols && !placed; c++) {
        if (free(r, c, w, h)) {
          for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) (occ[y] ||= [])[x] = 1;
          rows = Math.max(rows, r + h);
          placed = true;
        }
      }
    }
  }
  return rows;
}

const compactSpan = ([w, h]) => [Math.max(1, Math.ceil(w / 2)), Math.max(1, Math.ceil(h / 2))];

function bestFit(items, W, H, gap, minW, minH) {
  let best = null;
  for (let cols = 1; cols <= 16; cols++) {
    const rows = packRows(items, cols);
    const cw = (W - gap * (cols - 1)) / cols;
    const ch = (H - gap * (rows - 1)) / rows;
    if (cw < minW || ch < minH) continue;
    const aspect = cw / ch;
    const score = cw * ch * Math.min(aspect / TARGET_ASPECT, TARGET_ASPECT / aspect);
    if (!best || score > best.score) best = { cols, ch, score };
  }
  return best;
}

// Lays out one grid (the dashboard, or the inside of a group).
function layoutContainer(container, list, extra) {
  let spans = list.map((c) => spanOf(c.cfg));
  if (!spans.length && !extra) return;
  const nested = container !== grid;
  const minW = nested ? MIN_W * 0.75 : MIN_W;
  const minH = nested ? MIN_H * 0.8 : MIN_H;
  const cs = getComputedStyle(container);
  const gap = parseFloat(cs.columnGap) || 12;
  const W = container.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const H = container.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (W <= 0 || H <= 0) return;
  const withExtra = (s) => (extra ? s.concat([extra]) : s);

  let best = bestFit(withExtra(spans), W, H, gap, minW, minH);
  if (!best && spans.some(([w, h]) => w > 1 || h > 1)) {
    const compacted = spans.map(compactSpan);
    best = bestFit(withExtra(compacted), W, H, gap, minW, minH);
    spans = compacted;
  }
  let cols;
  let rowH;
  let scroll = false;
  if (best) { cols = best.cols; rowH = best.ch; } else {
    scroll = true;
    cols = Math.max(1, Math.floor((W + gap) / (minW * 1.3 + gap)));
    const cw = (W - gap * (cols - 1)) / cols;
    rowH = Math.max(minH * 1.3, cw / TARGET_ASPECT);
  }
  container.classList.toggle('scroll', scroll);
  container.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  container.style.gridAutoRows = `${Math.floor(rowH)}px`;
  list.forEach((c, i) => {
    const [w, h] = spans[i];
    c.el.style.gridColumn = `span ${Math.min(w, cols)}`;
    c.el.style.gridRow = `span ${h}`;
  });
  return cols;
}

function layoutAll() {
  if (resizing) return; // keep the grid still while a card is being resized
  const sorted = [...cards.values()].sort((a, b) => a.order - b.order);
  const top = sorted.filter((c) => !c.cfg.parent || !cards.has(c.cfg.parent));
  if (!String(document.body.dataset.theme).startsWith('map')) {
    const cols = layoutContainer(grid, top, hintEl ? [2, 1] : null);
    if (hintEl && cols) hintEl.style.gridColumn = `span ${Math.min(2, cols)}`;
  }
  for (const g of sorted.filter((c) => c instanceof ContainerCard)) {
    const kids = sorted.filter((c) => c.cfg.parent === g.cfg.id);
    g.emptyEl.hidden = kids.length > 0;
    g.countEl.textContent = `${kids.length} card${kids.length === 1 ? '' : 's'}`;
    layoutContainer(g.inner, kids, kids.length ? null : [1, 1]);
  }
}
const layout = layoutAll;

let layoutQueued = false;
function queueLayout() {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => { layoutQueued = false; layoutAll(); });
}
new ResizeObserver(queueLayout).observe(grid);

// ------------------------------------------------------------------ config → DOM

// 🌊 (pin to the world map, in an empty spot at sea) and 📰 (news reel) on every card.
function addQuickPins(ctl) {
  if (ctl.quickPins) return;
  let acts = ctl.header.querySelector('.actions');
  if (!acts) { acts = el('div', 'actions'); ctl.header.appendChild(acts); }
  const sea = iconButton('🌊', 'Pin to the world map: fits it into a random empty spot at sea, and it moves and scales with the map', () => pinToMapSea(ctl.cfg.id));
  const reel = iconButton('📰', 'Add to the news reel on the world map', () => toggleReel(ctl.cfg.id));
  sea.classList.add('qp-sea');
  reel.classList.add('qp-reel');
  // Just before ✕ (remove), so each card's own first button (✎, ⚙…) stays first.
  const close = [...acts.children].reverse().find((b) => b.tagName === 'BUTTON' && b.textContent.trim() === '✕');
  if (close) close.before(sea, reel); else acts.append(sea, reel);
  ctl.quickPins = { sea, reel };
}

async function pinToMapSea(id) {
  const ctl = cards.get(id);
  if (!ctl || !window.mapTheme) return;
  if (ctl.cfg.parent) moveCard(id, null, null); // windows on the map are top-level cards
  if (!mapTheme.active) {
    await api.setTheme(config.theme === 'map-black' ? 'map-black' : 'map');
    for (let i = 0; i < 60 && !mapTheme.active; i++) await new Promise((r) => setTimeout(r, 50));
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  if (mapTheme.pinToSea(id)) toast('Pinned to the world map. Drag its header to move it; it stays anchored to the sea.');
}

async function toggleReel(id) {
  const t = config.ticker || { items: [] };
  if (t.on && (t.items || []).includes(id)) { await api.setTicker({ remove: id }); toast('Taken off the news reel.'); return; }
  await api.setTicker({ add: id, on: true });
  toast(window.mapTheme && mapTheme.active ? 'Added to the news reel.' : 'Added to the news reel (it runs along the bottom of the World map theme).');
}

function syncReelButtons(cfg) {
  const t = cfg.ticker || { items: [] };
  const on = new Set(t.on ? t.items || [] : []);
  for (const ctl of cards.values()) {
    if (!ctl.quickPins) continue;
    ctl.quickPins.reel.classList.toggle('on', on.has(ctl.cfg.id));
    ctl.quickPins.reel.title = on.has(ctl.cfg.id) ? 'On the news reel (click to take it off)' : 'Add to the news reel on the world map';
  }
}

function mountCard(ctl) {
  addQuickPins(ctl);
  const parent = ctl.cfg.parent && cards.get(ctl.cfg.parent);
  // In the map theme, top-level cards live in the map (as pins / floating windows).
  const target = parent instanceof ContainerCard ? parent.inner : (window.mapTheme && mapTheme.active ? mapTheme.home(ctl) : grid);
  if (ctl.el.parentElement !== target) target.appendChild(ctl.el);
}

function reconcile() {
  const prevTheme = document.body.dataset.theme;
  document.body.dataset.theme = ['map', 'map-black'].includes(config.theme) ? config.theme : 'classic';
  document.getElementById('theme-select').value = document.body.dataset.theme;
  if (window.mapTheme) mapTheme.setActive(document.body.dataset.theme);
  if (prevTheme && prevTheme !== document.body.dataset.theme) setTimeout(refreshChartColors, 50);
  const ids = new Set(config.cards.map((c) => c.id));
  for (const [id, ctl] of cards) if (!ids.has(id)) { ctl.destroy(); ctl.el.remove(); cards.delete(id); }
  // Containers first (outer before inner) so children always have somewhere to mount.
  const depth = (c) => { let n = 0; for (let p = c; p && p.parent && n < 6; p = config.cards.find((x) => x.id === p.parent)) n++; return n; };
  const ordered = [...config.cards].sort((a, b) => (CONTAINER_KINDS.has(b.kind) - CONTAINER_KINDS.has(a.kind)) || depth(a) - depth(b));
  for (const cfg of ordered) {
    let ctl = cards.get(cfg.id);
    if (!ctl) {
      if (cfg.kind === 'browser') ctl = new BrowserCard(cfg);
      else if (CARD_CLASSES[cfg.kind]) ctl = new CARD_CLASSES[cfg.kind](cfg);
      else if (cfg.kind !== 'field') continue;
      else {
        const src = config.sources.find((s) => s.id === cfg.sourceId);
        const field = src && src.fields.find((f) => f.id === cfg.fieldId);
        if (!src || !field) continue;
        ctl = new FieldCard(cfg, src, field);
      }
      cards.set(cfg.id, ctl);
    } else if (ctl.refresh) {
      ctl.refresh(cfg);
    } else {
      ctl.cfg = cfg;
    }
    mountCard(ctl);
  }
  config.cards.forEach((cfg, i) => { const c = cards.get(cfg.id); if (c) { c.order = i; c.el.style.order = i; } });

  const hasData = config.cards.some((c) => c.kind === 'field');
  if (!hasData && !hintEl) {
    hintEl = el('div', 'empty-hint', 'Open “▦ Saved APIs” and drag a ready-made card here, or use “+ Website” / “+ API” to track your own data.');
    hintEl.style.order = 9999;
    grid.appendChild(hintEl);
  } else if (hasData && hintEl) {
    hintEl.remove();
    hintEl = null;
  }

  const fieldCount = config.cards.filter((c) => c.kind === 'field').length;
  const live = new Set(config.cards.filter((c) => c.kind === 'field').map((c) => c.sourceId)).size;
  summaryEl.textContent = `${live} live source${live === 1 ? '' : 's'} · ${fieldCount} data card${fieldCount === 1 ? '' : 's'}`;
  document.getElementById('dash-name').textContent = config.name || 'My dashboard';
  document.title = `${config.name || 'Overseer'} — Overseer`;
  layoutAll();
  if (window.mapTheme) mapTheme.sync(config);
  for (const fn of configListeners) fn(config);
}
const configListeners = [syncReelButtons];

function onSamples({ t, sources }) {
  for (const ctl of cards.values()) {
    if (!(ctl instanceof FieldCard)) continue;
    const s = sources[ctl.cfg.sourceId];
    if (!s) { ctl.setStatus('off'); continue; }
    if (s.error) ctl.dot.title = `Error: ${s.error}`;
    if (!(ctl.cfg.fieldId in s.values)) { if (ctl.type !== 'snapshot') ctl.setStatus(s.status === 'partial' ? 'live' : s.status); continue; }
    ctl.update(t, s.values[ctl.cfg.fieldId], s.status);
  }
}

// ------------------------------------------------------------------ dialogs

const dlg = document.getElementById('dlg');
function ask({ title, hint, value, placeholder, ok, onOk }) {
  document.getElementById('dlg-title').textContent = title;
  document.getElementById('dlg-hint').textContent = hint || '';
  document.getElementById('dlg-ok').textContent = ok;
  const input = document.getElementById('dlg-input');
  const err = document.getElementById('dlg-error');
  input.value = value || '';
  input.placeholder = placeholder || '';
  err.textContent = '';
  dlg.querySelector('form').onsubmit = async (e) => {
    if (e.submitter && e.submitter.value === 'cancel') return;
    e.preventDefault();
    try { await onOk(input.value); dlg.close(); } catch (ex) { err.textContent = cleanErr(ex); }
  };
  dlg.showModal();
  input.select();
}

const msg = document.getElementById('msg');
function messageBox(title, text, okLabel, withCancel) {
  document.getElementById('msg-title').textContent = title;
  document.getElementById('msg-text').textContent = text;
  document.getElementById('msg-ok').textContent = okLabel || 'OK';
  document.getElementById('msg-cancel').hidden = !withCancel;
  msg.returnValue = '';
  return new Promise((resolve) => {
    msg.onclose = () => resolve(msg.returnValue === 'ok');
    msg.showModal();
  });
}
const showMessage = (title, text) => messageBox(title, text, 'OK', false);
const confirmBox = (title, text, okLabel) => messageBox(title, text, okLabel, true);

function toast(text, kind) {
  const t = el('div', 'toast' + (kind ? ' ' + kind : ''), text);
  document.getElementById('toasts').appendChild(t);
  setTimeout(() => t.classList.add('out'), 4800);
  setTimeout(() => t.remove(), 5400);
}

// ------------------------------------------------------------------ toolbar: save / export menu

function dropdown(anchor, items) {
  document.querySelectorAll('.dropdown').forEach((d) => d.remove());
  const m = el('div', 'menu dropdown');
  for (const [label, hint, fn] of items) {
    if (!label) { m.appendChild(el('div', 'sep')); continue; }
    const b = el('button', null);
    b.append(el('span', null, label), el('small', null, hint));
    b.addEventListener('click', () => { m.remove(); fn(); });
    m.appendChild(b);
  }
  const r = anchor.getBoundingClientRect();
  Object.assign(m.style, { position: 'fixed', top: `${r.bottom + 6}px`, right: `${window.innerWidth - r.right}px`, left: 'auto' });
  document.body.appendChild(m);
  // Keep the menu on screen: open upwards near the bottom, rightwards near the left edge.
  const mr = m.getBoundingClientRect();
  if (mr.bottom > window.innerHeight - 4) m.style.top = `${Math.max(4, r.top - mr.height - 6)}px`;
  if (mr.left < 4) Object.assign(m.style, { left: `${Math.max(4, r.left)}px`, right: 'auto' });
  if (mr.height > window.innerHeight - 8) Object.assign(m.style, { top: '4px', maxHeight: `${window.innerHeight - 8}px`, overflowY: 'auto' });
  const close = (e) => { if (!m.contains(e.target) && e.target !== anchor) { m.remove(); document.removeEventListener('mousedown', close, true); } };
  setTimeout(() => document.addEventListener('mousedown', close, true));
}

document.getElementById('btn-save').addEventListener('click', (e) => dropdown(e.currentTarget, [
  ['Save as launcher…', 'A desktop shortcut that opens this dashboard, exactly as it is now, in its own window', () => ask({
    title: 'Save as launcher', hint: 'Creates a shortcut (e.g. on your Desktop). Double-clicking it opens this dashboard in its own window, with the same cards, layout and window size.',
    value: config.name || 'My dashboard', ok: 'Choose where…',
    onOk: async (name) => {
      const r = await api.saveLauncher(name);
      if (r) toast(`Launcher saved: ${r.shortcut}`);
    },
  })],
  ['Export to file…', 'A .rdash file to share. API keys and logins are left out', async () => {
    try {
      const r = await api.exportDashboard();
      if (r) toast(`Exported to ${r.file}${r.keysRemoved ? `. ${r.keysRemoved} API key(s) left out; the other person adds their own` : ''}`);
    } catch (err) { toast(cleanErr(err), 'error'); }
  }],
  ['Import from file…', 'Opens a .rdash dashboard in a new window', async () => {
    try {
      const r = await api.importDashboard();
      if (r && r.needsKey.length) showMessage('Dashboard imported', `These sources need your own API key (⚙ on their cards): ${r.needsKey.join(', ')}`);
    } catch (err) { toast(cleanErr(err), 'error'); }
  }],
  [null],
  ['Rename dashboard…', 'Shown in the title bar and used for launchers', () => ask({ title: 'Rename dashboard', hint: '', value: config.name, ok: 'Rename', onOk: (v) => api.rename(v) })],
  ['Show dashboard file', 'Opens the folder that holds this dashboard’s file', () => api.showDashboardFile()],
]));

document.getElementById('btn-add-api').addEventListener('click', () => openApiDialog({}));
document.getElementById('btn-add-source').addEventListener('click', () => ask({
  title: 'Track a value on a website',
  hint: 'The site opens in its own window. Log in if needed, then click values, or drag a box around an area. Afterwards it keeps running hidden and is read every second.',
  placeholder: 'https://example.com/page-with-live-data',
  ok: 'Open & pick',
  onOk: (v) => api.addSource(v),
}));
document.getElementById('btn-add-browser')?.addEventListener('click', () => ask({
  title: 'Add a browser card', hint: 'A small browser inside the dashboard, e.g. for watching YouTube while your data runs.',
  value: 'https://www.youtube.com', ok: 'Add card', onOk: (v) => api.addBrowserCard(v),
}));
document.getElementById('theme-select').addEventListener('change', (e) => api.setTheme(e.target.value));
document.getElementById('btn-add-card').addEventListener('click', (e) => dropdown(e.currentTarget, [
  ['🏢 Office', 'A location with your logo, details, projects and links to other offices', () => newCardWithEditor('office')],
  ['🤝 Client', 'A client pinned to their country; link it from an office', () => newCardWithEditor('client')],
  ['📁 Project', 'Holds notes and the API cards for a project', () => newCardWithEditor('project')],
  ['📝 Note', 'A text note', () => api.createCard('note', {})],
  ['▦ Group', 'A card that holds other cards', () => api.createCard('group', {})],
  [null],
  ['💬 WhatsApp Web', 'With the green terminal look (toggle with ▣)', () => api.createCard('whatsapp', {})],
  ['💬 Messenger', 'Facebook Messenger', () => api.createCard('messenger', {})],
  ['💬 Teams', 'Microsoft Teams (web)', () => api.createCard('teams', {})],
  ['🌐 Web browser', 'A general browser: address bar, search, back / forward', () => api.createCard('web', {})],
  ['▣ Browser for one site…', 'A fixed website, e.g. YouTube', () => ask({ title: 'Add a browser card', hint: '', value: 'https://www.youtube.com', ok: 'Add card', onOk: (v) => api.addBrowserCard(v) })],
  [null],
  ['🖥 Server', 'Holds device cards, terminals and notes', () => newCardWithEditor('server')],
  ['📟 Device (SSH)…', 'A machine you can reach over SSH; shows if it is online', () => window.openDeviceEditor(null)],
  ['⌨ PowerShell terminal', 'Windows PowerShell on this PC', () => api.createCard('terminal', { shell: 'powershell' })],
  ['⌨ Command Prompt', 'cmd.exe on this PC', () => api.createCard('terminal', { shell: 'cmd' })],
  ['⌨ PowerShell 7 / WSL…', 'Other shells, if installed', () => dropdown(document.getElementById('btn-add-card'), [
    ['PowerShell 7 (pwsh)', 'Needs PowerShell 7 installed', () => api.createCard('terminal', { shell: 'pwsh' })],
    ['WSL (Linux)', 'Needs WSL installed', () => api.createCard('terminal', { shell: 'wsl' })],
  ])],
]));

async function newCardWithEditor(kind) {
  const id = await api.createCard(kind, {});
  setTimeout(() => { const c = cards.get(id); if (c && c.edit) c.edit(); }, 150);
}

document.getElementById('btn-add-group')?.addEventListener('click', () => api.place({ type: 'group', title: 'Group' }).catch((err) => toast(cleanErr(err), 'error')));

// ------------------------------------------------------------------ boot

(async () => {
  config = await api.getConfig();
  reconcile();
  api.onConfig((c) => { config = c; reconcile(); });
  api.onSamples(onSamples);
  setInterval(() => {
    for (const ctl of cards.values()) {
      if (ctl instanceof FieldCard && ctl.type === 'text' && ctl.history.length) ctl.chgEl.textContent = `changed ${ago(ctl.history[0].t)}`;
    }
  }, 5000);
})();
