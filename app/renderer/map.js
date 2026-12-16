/* global d3, topojson, api, el, cards, config, toast, ContainerCard, FieldCard, BrowserCard, queueLayout, dropdown */
'use strict';

// World-map theme: a green (or true black), layered "battle center" map that can hold every card.
//  • Cards with a place are pins; click opens the card as a window, ▁ minimises it back into the pin.
//  • Any card can be embedded on the map as a window: free, or snapped to a corner (e.g. YouTube
//    bottom-right, playing). Embedded cards minimise to a logo icon that stays where they were.
//  • Hovering a pin, icon or dock chip shows a quick view with live values and quick actions.
//  • Window state is saved per card (cfg.mapWin), so the map comes back exactly as left.

const mapTheme = (() => {
  const root = document.getElementById('map');
  const svg = d3.select(root).append('svg').attr('class', 'map-svg');
  svg.append('defs').html(`
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <filter id="glow2" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    <pattern id="mgrid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#0b3d1c" stroke-width="0.6"/></pattern>
    <radialGradient id="ocean" cx="50%" cy="45%" r="75%"><stop offset="0%" stop-color="#05200f"/><stop offset="100%" stop-color="#010704"/></radialGradient>`);
  const zoomG = svg.append('g').attr('class', 'zoom');
  const oceanR = zoomG.append('rect').attr('class', 'ocean');
  const gridR = zoomG.append('rect').attr('class', 'layer-grid mgrid');
  const gratP = zoomG.append('path').attr('class', 'layer-grid graticule');
  const landG = zoomG.append('g').attr('class', 'land');
  const linkG = zoomG.append('g').attr('class', 'layer-links links');
  const radioG = zoomG.append('g').attr('class', 'layer-radio radio-towers');
  svg.select('defs').append('g').attr('id', 'tower-sym').html(
    '<path class="tw-mast" d="M0 0 L-4.5 -2 L-1.2 -15 L1.2 -15 L4.5 -2 Z M-3.2 -6 H3.2 M-2.2 -10 H2.2"/>'
    + '<circle class="tw-top" cx="0" cy="-16.5" r="1.8"/>'
    + '<path class="tw-wave" d="M-4.5 -20.5 A6 6 0 0 1 4.5 -20.5 M-7.5 -23 A10 10 0 0 1 7.5 -23"/>');

  const pinsEl = el('div', 'pins');
  const winEl = el('div', 'map-windows');
  const minisEl = el('div', 'map-minis');
  const hud = el('div', 'map-hud');
  const dock = el('div', 'map-dock');
  const qv = el('div', 'qv');
  qv.hidden = true;
  const focusEl = el('div', 'focus-panel');
  focusEl.hidden = true;
  const tickerEl = el('div', 'news-bar');
  tickerEl.hidden = true;
  const radioEl = el('div', 'radio-player');
  root.append(el('div', 'radar layer-radar'), el('div', 'scanlines'), pinsEl, winEl, minisEl, hud, focusEl, radioEl, tickerEl, dock, qv);
  const TICKER_H = 30;
  const tickerCfg = () => (config && config.ticker) || { on: false, speed: 70, items: [] };
  const tk = () => (tickerCfg().on ? TICKER_H : 0); // room the news bar takes above the dock

  const world = topojson.feature(window.WORLD_TOPO, window.WORLD_TOPO.objects.countries);
  // Flat (equirectangular) map: straight meridians and parallels, a plain rectangle.
  const projection = d3.geoEquirectangular();
  const FRAME = { type: 'MultiPoint', coordinates: [[-180, -58], [180, 84]] }; // fit without most of Antarctica
  const geoPath = d3.geoPath(projection);
  let transform = d3.zoomIdentity;
  let width = 0;
  let height = 0;
  let active = false;
  let viewTimer = null;
  let zTop = 10;
  const wins = new Map(); // card id -> { state: 'open'|'min'|'closed', x, y, w, h, snap }
  const layers = { grid: true, links: true, labels: true, radar: true, radio: true };

  landG.selectAll('path').data(world.features).join('path').attr('class', 'country')
    .on('click', (e, f) => { e.stopPropagation(); focusCountry(f); })
    .append('title').text((f) => f.properties.name);
  let focused = null; // the country feature in focus

  const zoom = d3.zoom().scaleExtent([1, 24])
    .filter((e) => !e.target.closest('.pin, .map-win, .map-dock, .map-hud, .mini, .qv, .radio-player, .news-bar') && (!e.button || e.type === 'wheel'))
    .on('zoom', (e) => {
      transform = e.transform;
      if (focused && !programmatic && e.sourceEvent && transform.k < focusK * 0.6) unfocus(true);
      zoomG.attr('transform', transform);
      landG.selectAll('path').attr('stroke-width', 0.7 / transform.k);
      linkG.selectAll('path').attr('stroke-width', 1.6 / transform.k);
      gratP.attr('stroke-width', 0.5 / transform.k);
      scaleRadio();
      placePins();
      layoutGeoWins();
      clearTimeout(viewTimer);
      viewTimer = setTimeout(() => api.saveMapView({ k: transform.k, x: transform.x, y: transform.y }), 600);
    });
  svg.call(zoom).on('dblclick.zoom', null);

  // ------------------------------------------------------------ HUD
  hud.innerHTML = `
    <div class="hud-tl"><b>◉ GLOBAL OPERATIONS</b><span class="hud-clock"></span><span class="hud-pos">LAT —  LON —</span></div>
    <div class="hud-tr"></div>
    <div class="hud-bl"><span class="hud-count"></span></div>`;
  const tr = hud.querySelector('.hud-tr');
  for (const [k, label] of [['grid', 'GRID'], ['links', 'LINKS'], ['labels', 'LABELS'], ['radar', 'RADAR'], ['radio', 'RADIO']]) {
    const b = el('button', 'on', label);
    b.addEventListener('click', () => { layers[k] = !layers[k]; b.classList.toggle('on', layers[k]); root.classList.toggle(`hide-${k}`, !layers[k]); });
    tr.appendChild(b);
  }
  const newsBtn = el('button', null, 'NEWS');
  newsBtn.title = 'News bar: cards stream across the bottom of the map';
  newsBtn.addEventListener('click', () => api.setTicker({ on: !tickerCfg().on }));
  tr.appendChild(newsBtn);
  const zin = el('button', null, '＋');
  zin.title = 'Zoom in';
  zin.addEventListener('click', () => svg.transition().duration(300).call(zoom.scaleBy, 1.6));
  const zout = el('button', null, '－');
  zout.title = 'Zoom out';
  zout.addEventListener('click', () => svg.transition().duration(300).call(zoom.scaleBy, 1 / 1.6));
  const fit = el('button', null, '⌂ WORLD');
  fit.title = 'Back to the whole world (Esc)';
  fit.addEventListener('click', () => unfocus());
  tr.append(zin, zout, fit);
  window.addEventListener('keydown', (e) => { if (active && e.key === 'Escape' && focused && !document.querySelector('dialog[open]') && !(e.target.closest && e.target.closest('.xterm, input, textarea'))) unfocus(); });
  setInterval(() => { if (active) hud.querySelector('.hud-clock').textContent = new Date().toISOString().slice(11, 19) + ' UTC'; }, 1000);
  root.addEventListener('mousemove', (e) => {
    const ll = lonLatAt(e.clientX, e.clientY);
    if (ll) hud.querySelector('.hud-pos').textContent = `LAT ${ll[1].toFixed(2)}  LON ${ll[0].toFixed(2)}`;
  });

  function lonLatAt(clientX, clientY) {
    const r = root.getBoundingClientRect();
    const ll = projection.invert(transform.invert([clientX - r.left, clientY - r.top]));
    return ll && Number.isFinite(ll[0]) && Math.abs(ll[1]) <= 90 ? ll : null;
  }
  const countryAt = (ll) => { const f = world.features.find((x) => d3.geoContains(x, ll)); return f ? f.properties.name : ''; };
  const screen = (loc) => { const p = projection([loc.lon, loc.lat]); return p ? transform.apply(p) : null; };

  function resize() {
    const r = root.getBoundingClientRect();
    if (!r.width || !r.height) return;
    width = r.width;
    height = r.height;
    svg.attr('viewBox', `0 0 ${width} ${height}`);
    projection.fitExtent([[10, 34], [width - 10, height - 44 - tk()]], FRAME);
    for (const rect of [oceanR, gridR]) rect.attr('x', -width).attr('y', -height).attr('width', width * 3).attr('height', height * 3);
    oceanR.attr('fill', 'url(#ocean)');
    gridR.attr('fill', 'url(#mgrid)');
    gratP.attr('d', geoPath(d3.geoGraticule10()));
    landG.selectAll('path').attr('d', geoPath);
    drawLinks();
    drawRadio(true);
    placePins();
    for (const c of cards.values()) if (isTop(c)) layoutWindow(c);
  }
  new ResizeObserver(() => { if (active) resize(); }).observe(root);

  // ------------------------------------------------------------ country focus
  // Click a country: zoom so it fills the middle of the map, highlight it and list every card
  // pinned there (with live values) in a side panel. ⌂ WORLD / Esc goes back.
  function focusCountry(f) {
    if (!f || !width) return;
    if (focused && focused !== f) closeSpread();
    focused = f;
    const tops = focusTops();
    // Frame the main territory: the biggest part plus nearby islands (France without French
    // Guiana, USA without Hawaii, Russia without the date-line wrap…).
    let shape = f;
    if (f.geometry.type === 'MultiPolygon') {
      const parts = f.geometry.coordinates.map((c) => ({ type: 'Polygon', coordinates: c }));
      const big = parts.reduce((a, b) => (d3.geoArea(b) > d3.geoArea(a) ? b : a));
      const c0 = d3.geoCentroid(big);
      const reach = Math.max(0.12, Math.sqrt(d3.geoArea(big)) * 1.6); // radians
      shape = { type: 'MultiPolygon', coordinates: parts.filter((p) => p === big || d3.geoDistance(d3.geoCentroid(p), c0) < reach).map((p) => p.coordinates) };
    }
    let [[x0, y0], [x1, y1]] = geoPath.bounds(shape);
    if (x1 - x0 > width * 0.6) [[x0, y0], [x1, y1]] = geoPath.bounds({ type: 'Polygon', coordinates: shape.coordinates ? shape.coordinates[0] : f.geometry.coordinates });
    const panelW = 300;
    const availW = Math.max(200, width - panelW - 40);
    const availH = Math.max(150, height - 110);
    // With cards to show, the country takes the middle and the cards open around it.
    const fill = tops.length ? (tops.length > 6 ? 0.42 : 0.52) : 0.85;
    const k = Math.max(1, Math.min(24, fill / Math.max((x1 - x0) / availW, (y1 - y0) / availH)));
    const t = d3.zoomIdentity.translate(20 + availW / 2, 40 + availH / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    focusK = k;
    programmatic = true;
    svg.interrupt().transition().duration(650).call(zoom.transform, t).on('end interrupt', () => { programmatic = false; });
    landG.selectAll('path').classed('focus', (d) => d === f).classed('dim', (d) => d !== f);
    root.classList.add('focused');
    renderFocus();
    placePins();
    const [cx0, cy0] = t.apply([x0, y0]);
    const [cx1, cy1] = t.apply([x1, y1]);
    spreadAround(tops, { x0: cx0, y0: cy0, x1: cx1, y1: cy1 }, t, availW + 20);
  }

  // Leaving a country minimises every card that was opened for it (back into its pin).
  function unfocus(keepView) {
    if (!focused) { if (!keepView) svg.interrupt().transition().duration(500).call(zoom.transform, d3.zoomIdentity); return; }
    closeSpread();
    focused = null;
    landG.selectAll('path').classed('focus', false).classed('dim', false);
    root.classList.remove('focused');
    focusEl.hidden = true;
    if (!keepView) { programmatic = true; svg.interrupt().transition().duration(500).call(zoom.transform, d3.zoomIdentity).on('end interrupt', () => { programmatic = false; }); }
    placePins();
  }

  let focusK = 1;
  let programmatic = false;
  let spread = []; // card ids opened by the current focus

  // Top-level cards for everything pinned in the focused country (a pinned project inside an
  // office opens its office window).
  function focusTops() {
    const out = [];
    for (const c of config.cards.filter(inFocus)) {
      const top = topOf(c);
      if (top && cards.has(top.id) && !out.includes(top)) out.push(top);
    }
    return out.sort((a, b) => (RANK[a.kind] ?? 3) - (RANK[b.kind] ?? 3));
  }

  // Opens the cards as windows in free slots around the country, each as close to its pin as
  // possible, outside the country box and the side panel. Shrinks the windows until all fit.
  function spreadAround(tops, box, t, usableW) {
    spread = [];
    if (!tops.length) return;
    const pad = 10;
    const area = { x0: 8, y0: 40, x1: Math.max(260, usableW), y1: height - 52 - tk() };
    const avoid = { x0: box.x0 - 6, y0: box.y0 - 6, x1: box.x1 + 6, y1: box.y1 + 6 };
    const hits = (r, b) => r.x < b.x1 && r.x + r.w > b.x0 && r.y < b.y1 && r.y + r.h > b.y0;
    const pinAt = (c) => { const p = c.location && projection([c.location.lon, c.location.lat]); return p ? t.apply(p) : [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2]; };
    let w = 320;
    let h = 210;
    let slots = [];
    for (let tries = 0; tries < 8; tries++) {
      slots = [];
      for (let y = area.y0; y + h <= area.y1; y += h + pad) {
        for (let x = area.x0; x + w <= area.x1; x += w + pad) {
          const r = { x, y, w, h };
          if (!hits(r, avoid)) slots.push(r);
        }
      }
      if (slots.length >= tops.length) break;
      w = Math.max(190, Math.round(w * 0.85));
      h = Math.max(130, Math.round(h * 0.85));
    }
    // Not enough room even when small: allow slots over the country too.
    if (slots.length < tops.length) {
      for (let y = area.y0; y + h <= area.y1; y += h + pad) for (let x = area.x0; x + w <= area.x1; x += w + pad) { const r = { x, y, w, h }; if (hits(r, avoid)) slots.push(r); }
    }
    const free = new Set(slots);
    for (const c of tops) {
      const [px, py] = pinAt(c);
      let best = null;
      let bd = Infinity;
      for (const r of free) { const d = Math.hypot(r.x + r.w / 2 - px, r.y + r.h / 2 - py); if (d < bd) { bd = d; best = r; } }
      const ctl = cards.get(c.id);
      if (!ctl) continue;
      const st = winState(c);
      if (!st.beforeFocus) st.beforeFocus = { x: st.x, y: st.y, w: st.w, h: st.h, snap: st.snap || '', state: st.state };
      if (best) { free.delete(best); Object.assign(st, { x: best.x, y: best.y, w: best.w, h: best.h }); } else Object.assign(st, defaultBox(c, [px, py]));
      Object.assign(st, { state: 'open', snap: '' });
      ctl.el.style.zIndex = ++zTop;
      layoutWindow(ctl);
      spread.push(c.id);
    }
    hideQv();
    renderMinis();
    renderDock();
  }

  function closeSpread() {
    for (const id of spread) {
      const ctl = cards.get(id);
      if (!ctl) continue;
      const st = winState(ctl.cfg);
      const b = st.beforeFocus;
      delete st.beforeFocus;
      // Back to where the user had it, minimised (pinned cards go into their pin).
      if (b && b.w != null) Object.assign(st, { x: b.x, y: b.y, w: b.w, h: b.h, snap: b.snap });
      st.state = ctl.cfg.location ? 'closed' : 'min';
      layoutWindow(ctl);
      saveWin(id);
    }
    spread = [];
    renderMinis();
    renderDock();
  }

  const inFocus = (cfg) => {
    if (!focused || !cfg || !cfg.location) return false;
    const name = focused.properties.name;
    return d3.geoContains(focused, [cfg.location.lon, cfg.location.lat]) || String(cfg.location.place || '').split(',').pop().trim() === name;
  };

  function renderFocus() {
    if (!focused) return;
    const pinned = config.cards.filter(inFocus).sort((a, b) => (RANK[a.kind] ?? 3) - (RANK[b.kind] ?? 3));
    focusEl.innerHTML = '';
    const head = el('div', 'fp-h');
    const back = el('button', null, '◀ World');
    back.addEventListener('click', () => unfocus());
    head.append(el('b', null, focused.properties.name.toUpperCase()), back);
    focusEl.append(head, el('div', 'fp-sub', pinned.length ? `${pinned.length} pinned card${pinned.length === 1 ? '' : 's'} · click one to open it` : 'No cards pinned here yet. Drag a dock chip onto the country to pin it.'));
    const list = el('div', 'fp-list');
    const row = (c, depth) => {
      const ctl = cards.get(c.id);
      const r = el('div', `fp-row${depth ? ' child' : ''}`);
      r.dataset.id = c.id;
      const face = el('div', 'fp-face');
      faceHtml(c, face);
      const t = el('div', 'fp-t');
      t.append(el('div', 'fp-name', cardName(c)), el('div', 'fp-place', depth ? '' : (c.location && c.location.place) || ''));
      const val = el('div', 'fp-val', ctl instanceof FieldCard && ctl.valEl ? ctl.valEl.textContent : '');
      r.append(face, t, val);
      r.addEventListener('click', () => openCard(c.id, screen(topOf(c).location || c.location || {})));
      hoverQv(r, () => byId(c.id));
      list.appendChild(r);
      if (depth < 2) for (const k of config.cards.filter((x) => x.parent === c.id && !x.location)) row(k, depth + 1);
    };
    for (const c of pinned) row(c, 0);
    focusEl.appendChild(list);
    focusEl.hidden = false;
  }
  setInterval(() => {
    if (!active || !focused || focusEl.hidden) return;
    for (const r of focusEl.querySelectorAll('.fp-row')) {
      const ctl = cards.get(r.dataset.id);
      const v = ctl instanceof FieldCard && ctl.valEl ? ctl.valEl.textContent : '';
      const ve = r.querySelector('.fp-val');
      if (ve.textContent !== v) ve.textContent = v;
    }
  }, 1000);

  // ------------------------------------------------------------ helpers
  const byId = (id) => config.cards.find((c) => c.id === id);
  const isTop = (ctl) => !ctl.cfg.parent || !cards.has(ctl.cfg.parent);
  const topOf = (cfg) => { let c = cfg; for (let i = 0; c && c.parent && i < 6; i++) c = byId(c.parent) || c; return c; };
  const cardIcon = (cfg) => {
    if (cfg.kind === 'field') { const ctl = cards.get(cfg.id); return { chart: '📈', number: '#', text: '¶', snapshot: '🖼' }[ctl && ctl.type] || '•'; }
    if (cfg.service) return { whatsapp: '💬', messenger: '💭', teams: '👥' }[cfg.service] || '💬';
    if (cfg.kind === 'browser' && /youtube\./.test(cfg.url || '')) return '▶';
    if (cfg.kind === 'browser' && cfg.general) return '🌐';
    return { office: '🏢', client: '🤝', project: '📁', note: '📝', group: '▦', server: '🖥', device: '📟', terminal: '⌨' }[cfg.kind] || '▣';
  };
  const cardName = (cfg) => { const ctl = cards.get(cfg.id); return (ctl && ctl.titleEl && ctl.titleEl.textContent) || cfg.title || cfg.kind; };
  const faceHtml = (cfg, holder) => {
    holder.innerHTML = '';
    if (cfg.logo) { const im = el('img'); im.src = cfg.logo; holder.appendChild(im); } else holder.textContent = cardIcon(cfg);
  };

  // ------------------------------------------------------------ windows (embedded cards)
  function winState(cfg) {
    if (!wins.has(cfg.id)) {
      const s = cfg.mapWin && typeof cfg.mapWin === 'object' ? { ...cfg.mapWin } : { state: 'closed' };
      wins.set(cfg.id, s);
    }
    return wins.get(cfg.id);
  }

  let saveTimers = {};
  function saveWin(id) {
    clearTimeout(saveTimers[id]);
    saveTimers[id] = setTimeout(() => {
      const s = wins.get(id);
      if (s) { const { beforeFocus, ...keep } = s; api.editCard(id, { mapWin: beforeFocus && spread.includes(id) ? { ...keep, ...beforeFocus } : keep }).catch(() => {}); }
    }, 300);
  }

  function defaultBox(cfg, anchor) {
    const m = /^(\d)x(\d)$/.exec(cfg.span || '') || [0, 2, 2];
    const w = Math.min(width - 40, Math.max(280, 230 * +m[1]));
    const h = Math.min(height - 120, Math.max(180, 160 * +m[2]));
    const x = anchor ? anchor[0] + 24 : (width - w) / 2;
    const y = anchor ? anchor[1] - h / 2 : (height - h) / 2;
    return { x, y, w, h };
  }

  // Corner snapping keeps a card glued to that corner when the window size changes.
  function boxOf(s) {
    if (s.geo && !s.snap) {
      // Anchored to a lon/lat box at sea: moves and scales with the map (pan, zoom, window size).
      const a = screen({ lon: s.geo.lon0, lat: s.geo.lat0 });
      const b = screen({ lon: s.geo.lon1, lat: s.geo.lat1 });
      if (a && b) {
        const w = Math.max(96, Math.min(width - 24, Math.abs(b[0] - a[0])));
        const h = Math.max(64, Math.min(height - 96 - tk(), Math.abs(b[1] - a[1])));
        return { x: Math.round(Math.min(a[0], b[0])), y: Math.round(Math.min(a[1], b[1])), w: Math.round(w), h: Math.round(h) };
      }
    }
    const w = Math.min(s.w || 320, width - 24);
    const h = Math.min(s.h || 220, height - 96 - tk());
    let { x, y } = s;
    if (s.snap === 'tl') { x = 12; y = 40; } else if (s.snap === 'tr') { x = width - w - 12; y = 40; } else if (s.snap === 'bl') { x = 12; y = height - h - 50 - tk(); } else if (s.snap === 'br') { x = width - w - 12; y = height - h - 50 - tk(); }
    x = Math.max(6, Math.min(width - w - 6, x || 0));
    y = Math.max(34, Math.min(height - h - 44 - tk(), y || 0));
    return { x, y, w, h };
  }

  function geoOf(b) {
    const ll = (x, y) => projection.invert(transform.invert([x, y]));
    const p = ll(b.x, b.y);
    const q = ll(b.x + b.w, b.y + b.h);
    if (!p || !q || ![...p, ...q].every(Number.isFinite)) return null;
    const c = (v, m) => Math.max(-m, Math.min(m, v));
    return { lon0: c(p[0], 180), lat0: c(p[1], 90), lon1: c(q[0], 180), lat1: c(q[1], 90) };
  }

  // Re-places the windows pinned to the sea whenever the map moves.
  function layoutGeoWins() {
    for (const ctl of cards.values()) {
      if (!isTop(ctl)) continue;
      const s = wins.get(ctl.cfg.id);
      if (!s || !s.geo || s.snap || s.state !== 'open') continue;
      const b = boxOf(s);
      Object.assign(ctl.el.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
    }
  }

  // Finds a random empty patch of sea (no land, no pins, no other windows) and returns the biggest
  // box of the card's shape that fits there, so the card scales with the room between countries.
  function findSeaSpot(cfg) {
    const CELL = 6;
    const W = Math.ceil(width / CELL);
    const H = Math.ceil(height / CELL);
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(transform.k / CELL, 0, 0, transform.k / CELL, transform.x / CELL, transform.y / CELL);
    ctx.beginPath();
    d3.geoPath(projection, ctx)(world);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.lineWidth = 6 / transform.k; // keep a little water around the coasts
    ctx.strokeStyle = '#000';
    ctx.stroke();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const block = (x, y, w, h) => ctx.fillRect(Math.floor(x / CELL), Math.floor(y / CELL), Math.ceil(w / CELL) + 1, Math.ceil(h / CELL) + 1);
    // Off the map itself, the HUD, the dock / news bar / radio player.
    const [mx0, my0] = transform.apply(projection([-180, 84]));
    const [mx1, my1] = transform.apply(projection([180, -58]));
    block(0, 0, width, Math.max(40, my0));
    block(0, Math.min(height - 50 - tk(), my1), width, height);
    block(0, 0, Math.max(6, mx0), height);
    block(Math.min(width - 6, mx1), 0, width, height);
    const o = root.getBoundingClientRect();
    for (const n of [radioEl, focusEl]) if (!n.hidden && n.offsetWidth) { const r = n.getBoundingClientRect(); block(r.left - o.left - 6, r.top - o.top - 6, r.width + 12, r.height + 12); }
    for (const p of pinsEl.children) { if (p.style.display === 'none') continue; const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(p.style.transform); if (m) block(+m[1] - 22, +m[2] - 22, 44, 56); }
    for (const c of cards.values()) {
      if (c.cfg.id === cfg.id || !isTop(c)) continue;
      const s = wins.get(c.cfg.id);
      if (s && s.state === 'open') { const b = boxOf(s); block(b.x - 8, b.y - 8, b.w + 16, b.h + 16); }
    }
    const data = ctx.getImageData(0, 0, W, H).data;
    // Summed-area table of blocked cells: any rectangle is checked in O(1).
    const S = new Int32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += data[(y * W + x) * 4 + 3] > 20 ? 1 : 0;
        S[(y + 1) * (W + 1) + x + 1] = S[y * (W + 1) + x + 1] + row;
      }
    }
    const blocked = (x, y, w, h) => S[(y + h) * (W + 1) + x + w] - S[y * (W + 1) + x + w] - S[(y + h) * (W + 1) + x] + S[y * (W + 1) + x];
    const want = defaultBox(cfg);
    const aspect = Math.max(0.6, Math.min(2.4, want.w / want.h));
    let wPx = Math.min(want.w * 1.15, width * 0.42);
    while (wPx >= 96) {
      const hPx = wPx / aspect;
      const cw = Math.ceil(wPx / CELL);
      const ch = Math.ceil(hPx / CELL);
      const fits = [];
      for (let y = 0; y + ch <= H; y++) for (let x = 0; x + cw <= W; x++) if (!blocked(x, y, cw, ch)) fits.push([x, y]);
      if (fits.length) {
        const [x, y] = fits[Math.floor(Math.random() * fits.length)];
        return { x: x * CELL, y: y * CELL, w: Math.round(wPx), h: Math.round(hPx) };
      }
      wPx *= 0.9;
    }
    return null;
  }

  // 🌊 on a card: embed it on the map in a random empty piece of sea, anchored there.
  function pinToSea(id) {
    const ctl = cards.get(id);
    if (!ctl || !width) return false;
    const s = winState(ctl.cfg);
    const b = findSeaSpot(ctl.cfg);
    if (!b) { toast('No free sea left here: zoom in on an ocean (the card then fits the gap) or close a window.', 'error'); return false; }
    Object.assign(s, b, { state: 'open', snap: '', geo: geoOf(b) });
    ctl.el.style.zIndex = ++zTop;
    layoutWindow(ctl);
    ctl.el.classList.add('flash');
    setTimeout(() => ctl.el.classList.remove('flash'), 700);
    hideQv();
    renderMinis();
    renderDock();
    saveWin(id);
    return true;
  }

  function layoutWindow(ctl) {
    const s = winState(ctl.cfg);
    ctl.el.classList.add('map-win');
    ctl.el.classList.toggle('closed', s.state !== 'open');
    ctl.el.classList.toggle('snapped', !!s.snap);
    if (!ctl.el.querySelector('.win-ctl')) addControls(ctl);
    if (s.state === 'open') {
      const b = boxOf(s);
      Object.assign(ctl.el.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px`, gridColumn: '', gridRow: '' });
      if (!ctl.el.style.zIndex) ctl.el.style.zIndex = ++zTop;
      if (ctl instanceof ContainerCard) queueLayout();
    }
  }

  function addControls(ctl) {
    const box = el('div', 'win-ctl');
    const corner = el('button', null, '◰');
    corner.title = 'Embed in a corner of the map';
    corner.addEventListener('click', (e) => {
      e.stopPropagation();
      const set = (snap) => { const s = winState(ctl.cfg); Object.assign(s, boxOf(s), { snap }); delete s.geo; layoutWindow(ctl); saveWin(ctl.cfg.id); };
      dropdown(corner, [
        ['◤ Top-left', 'Stays glued to this corner', () => set('tl')],
        ['◥ Top-right', 'Stays glued to this corner', () => set('tr')],
        ['◣ Bottom-left', 'Stays glued to this corner', () => set('bl')],
        ['◢ Bottom-right', 'Stays glued to this corner', () => set('br')],
        ['✥ Free', 'Drag it anywhere', () => set('')],
        ['🌊 Pin to the sea', 'A random empty spot between countries; moves and scales with the map', () => pinToSea(ctl.cfg.id)],
      ]);
    });
    const mini = el('button', null, '▁');
    mini.title = 'Minimise (into its pin, or to an icon here)';
    mini.addEventListener('click', (e) => { e.stopPropagation(); minimize(ctl.cfg.id); });
    box.append(corner, mini);
    ctl.el.appendChild(box);
  }

  function openCard(id, anchor) {
    const top = topOf(byId(id) || { id });
    const ctl = cards.get(top.id);
    if (!ctl) return;
    const s = winState(top);
    if (s.w == null) Object.assign(s, defaultBox(top, anchor));
    s.state = 'open';
    ctl.el.style.zIndex = ++zTop;
    layoutWindow(ctl);
    ctl.el.classList.add('flash');
    setTimeout(() => ctl.el.classList.remove('flash'), 700);
    hideQv();
    renderMinis();
    renderDock();
    saveWin(top.id);
  }

  // Pinned cards go back into their pin; others become an icon where they were.
  function minimize(id) {
    const ctl = cards.get(id);
    if (!ctl) return;
    const s = winState(ctl.cfg);
    Object.assign(s, boxOf(s));
    s.state = ctl.cfg.location ? 'closed' : 'min';
    layoutWindow(ctl);
    renderMinis();
    renderDock();
    saveWin(id);
  }

  function toDock(id) {
    const ctl = cards.get(id);
    if (!ctl) return;
    winState(ctl.cfg).state = 'closed';
    layoutWindow(ctl);
    renderMinis();
    renderDock();
    saveWin(id);
  }

  // Window move (header) and resize (corner); brought to front with z-index, never re-attached.
  root.addEventListener('pointerdown', (e) => {
    const win = e.target.closest('.map-win');
    if (!win || !active || win.parentElement !== winEl) return;
    win.style.zIndex = ++zTop;
    const onRs = e.target.classList.contains('rs');
    const onHead = e.target.closest('.card-h') && !e.target.closest('button, input, select, textarea, .actions, .nav');
    if (!onRs && !onHead) return;
    e.preventDefault();
    e.stopPropagation();
    const id = win.dataset.id;
    const s = winState(byId(id) || { id });
    const b = boxOf(s);
    const sx = e.clientX;
    const sy = e.clientY;
    document.body.classList.add('dragging');
    const geo0 = s.geo;
    delete s.geo; // while dragging the box is in screen pixels; re-anchored on release
    Object.assign(s, b);
    let overBar = false;
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (onRs) Object.assign(s, { w: Math.max(220, b.w + dx), h: Math.max(140, b.h + dy) });
      else Object.assign(s, { x: b.x + dx, y: b.y + dy, snap: '' }); // dragging un-snaps
      overBar = !onRs && overTicker(ev);
      tickerEl.classList.toggle('drop', overBar);
      win.classList.toggle('to-bar', overBar);
      const nb = boxOf(s);
      Object.assign(win.style, { left: `${nb.x}px`, top: `${nb.y}px`, width: `${nb.w}px`, height: `${nb.h}px` });
      win.classList.toggle('snapped', !!s.snap);
    };
    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      document.body.classList.remove('dragging');
      tickerEl.classList.remove('drop');
      win.classList.remove('to-bar');
      if (overBar) {
        // Dropped on the news bar: add it there and put the window back where it was.
        Object.assign(s, b);
        if (geo0) s.geo = geo0;
        Object.assign(win.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });
        addToTicker(id);
        return;
      }
      Object.assign(s, boxOf(s));
      if (geo0 && !s.snap) s.geo = geoOf(s); // a sea-pinned card stays anchored where it was dropped
      queueLayout();
      saveWin(id);
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }, true);

  // ------------------------------------------------------------ minimised icons
  function renderMinis() {
    const want = [...cards.values()].filter((c) => isTop(c) && winState(c.cfg).state === 'min');
    const ids = new Set(want.map((c) => c.cfg.id));
    for (const m of [...minisEl.children]) if (!ids.has(m.dataset.id)) m.remove();
    for (const ctl of want) {
      let m = minisEl.querySelector(`.mini[data-id="${ctl.cfg.id}"]`);
      if (!m) {
        m = el('div', 'mini');
        m.dataset.id = ctl.cfg.id;
        m.innerHTML = '<div class="mini-face"></div><div class="mini-label"></div>';
        m.addEventListener('pointerdown', (e) => startMiniDrag(e, m));
        hoverQv(m, () => byId(m.dataset.id));
        minisEl.appendChild(m);
      }
      faceHtml(ctl.cfg, m.querySelector('.mini-face'));
      m.querySelector('.mini-label').textContent = cardName(ctl.cfg);
      const s = winState(ctl.cfg);
      const b = boxOf(s);
      // The icon sits at the corner the card was embedded in (or where it was).
      const x = s.snap === 'tr' || s.snap === 'br' ? b.x + b.w - 60 : b.x;
      const y = s.snap === 'bl' || s.snap === 'br' ? b.y + b.h - 70 : b.y;
      // Keep the icon and its label fully inside the map (above the dock).
      m.style.transform = `translate(${Math.max(8, Math.min(width - 120, x))}px, ${Math.max(40, Math.min(height - 112 - tk(), y))}px)`;
    }
  }

  function startMiniDrag(e, m) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const id = m.dataset.id;
    const s = winState(byId(id) || { id });
    const sx = e.clientX;
    const sy = e.clientY;
    const b = boxOf(s);
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      moved = true;
      hideQv();
      Object.assign(s, { x: b.x + ev.clientX - sx, y: b.y + ev.clientY - sy, snap: '' });
      renderMinis();
    };
    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      if (moved) saveWin(id); else openCard(id);
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }

  // ------------------------------------------------------------ quick view (hover)
  let qvFor = null;
  let qvTimer = null;
  let qvHide = null;

  function hoverQv(node, getCfg) {
    node.addEventListener('mouseenter', () => {
      clearTimeout(qvHide);
      clearTimeout(qvTimer);
      qvTimer = setTimeout(() => { const cfg = getCfg(); if (cfg) showQv(cfg, node); }, 220);
    });
    node.addEventListener('mouseleave', () => { clearTimeout(qvTimer); qvHide = setTimeout(hideQv, 260); });
  }
  qv.addEventListener('mouseenter', () => clearTimeout(qvHide));
  qv.addEventListener('mouseleave', () => { qvHide = setTimeout(hideQv, 260); });

  function hideQv() { qv.hidden = true; qvFor = null; }

  function showQv(cfg, node) {
    qvFor = { id: cfg.id, node };
    fillQv();
    qv.hidden = false;
    const r = root.getBoundingClientRect();
    const n = node.getBoundingClientRect();
    const qw = qv.offsetWidth;
    const qh = qv.offsetHeight;
    let x = n.right - r.left + 10;
    if (x + qw > width - 8) x = n.left - r.left - qw - 10;
    let y = n.top - r.top - 8;
    y = Math.max(36, Math.min(height - qh - 44, y));
    qv.style.transform = `translate(${Math.max(6, x)}px, ${y}px)`;
  }

  function line(cls, text) { return el('div', cls, text); }

  function fillQv() {
    if (!qvFor) return;
    const cfg = byId(qvFor.id);
    if (!cfg) { hideQv(); return; }
    const ctl = cards.get(cfg.id);
    qv.innerHTML = '';
    const head = el('div', 'qv-h');
    const face = el('div', 'qv-face');
    faceHtml(cfg, face);
    const t = el('div', 'qv-t');
    t.append(line('qv-name', cardName(cfg)), line('qv-sub', [cfg.service || cfg.kind, cfg.location && cfg.location.place].filter(Boolean).join(' · ')));
    head.append(face, t);
    qv.appendChild(head);

    if (ctl instanceof FieldCard) {
      if (ctl.type === 'snapshot') { if (ctl.img && ctl.img.src) { const im = el('img', 'qv-img'); im.src = ctl.img.src; qv.appendChild(im); } } else {
        qv.append(line('qv-val', ctl.valEl.textContent), line('qv-chg ' + (ctl.chgEl.className || ''), ctl.chgEl.textContent));
        qv.appendChild(line('qv-src', `${ctl.source.name} · ${ctl.status || 'loading'}`));
      }
    } else if (ctl instanceof BrowserCard) {
      qv.append(line('qv-val small', ctl.titleEl.textContent), line('qv-src', ctl.subEl.textContent));
    } else if (cfg.kind === 'note') {
      qv.appendChild(line('qv-text', (cfg.text || '').slice(0, 280) || '(empty note)'));
    } else if (cfg.kind === 'device') {
      qv.append(line('qv-val small', `${cfg.user ? cfg.user + '@' : ''}${cfg.host || 'no address'}${cfg.port && cfg.port !== 22 ? ':' + cfg.port : ''}`), line('qv-src', ctl && ctl.up != null ? (ctl.up ? `online · ${ctl.ms} ms` : 'offline') : 'checking…'));
    } else if (['office', 'client', 'project', 'group', 'server'].includes(cfg.kind)) {
      if (cfg.kind === 'project') qv.appendChild(line('qv-src', `Status: ${cfg.status || 'Active'}`));
      const txt = cfg.kind === 'project' ? cfg.notes : cfg.details;
      if (txt) qv.appendChild(line('qv-text', txt.slice(0, 260)));
      const kids = config.cards.filter((c) => c.parent === cfg.id);
      if (kids.length) {
        const ul = el('div', 'qv-list');
        for (const k of kids.slice(0, 8)) {
          const kc = cards.get(k.id);
          const val = kc instanceof FieldCard && kc.valEl ? `  ${kc.valEl.textContent}` : '';
          ul.appendChild(line('qv-item', `${cardIcon(k)} ${cardName(k)}${val}`));
        }
        if (kids.length > 8) ul.appendChild(line('qv-item muted', `+${kids.length - 8} more`));
        qv.appendChild(ul);
      }
      const links = (cfg.links || []).map(byId).filter(Boolean);
      if (links.length) qv.appendChild(line('qv-src', `↔ ${links.map((l) => l.title || l.kind).join(', ')}`));
    }

    const acts = el('div', 'qv-a');
    const btn = (label, fn) => { const b = el('button', null, label); b.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); acts.appendChild(b); };
    const top = topOf(cfg);
    const s = winState(top);
    if (s.state === 'open') btn('▁ Minimise', () => { minimize(top.id); hideQv(); }); else btn('⬈ Open', () => openCard(cfg.id, screen(cfg.location || {})));
    if (ctl && ctl.edit && ['office', 'client', 'project', 'server', 'device'].includes(cfg.kind)) btn('✎ Edit', () => { hideQv(); ctl.edit(); });
    if (ctl && cfg.kind === 'device' && cfg.host) btn('⌨ SSH', () => { hideQv(); openCard(cfg.id, screen(topOf(cfg).location || cfg.location || {})); ctl.toggleSsh(true); });
    if (s.state === 'min') btn('⇩ To dock', () => { toDock(top.id); hideQv(); });
    if (cfg.location) btn('📍 Unpin', async () => { hideQv(); await api.editCard(cfg.id, { location: null }); });
    if (!cfg.parent) btn('🌊 To the sea', () => pinToSea(cfg.id));
    const inBar = tickerCfg().items.includes(cfg.id);
    btn(inBar ? '📰 Off news bar' : '📰 To news bar', () => { hideQv(); api.setTicker(inBar ? { remove: cfg.id } : { add: cfg.id }); });
    qv.appendChild(acts);
  }
  setInterval(() => { if (active && qvFor && !qv.hidden) { const keep = qv.style.transform; fillQv(); qv.style.transform = keep; } }, 1000);

  // ------------------------------------------------------------ pins
  function pinFor(cfg) {
    let p = pinsEl.querySelector(`.pin[data-id="${cfg.id}"]`);
    if (!p) {
      p = el('div', 'pin');
      p.dataset.id = cfg.id;
      p.innerHTML = '<div class="pin-ring"></div><div class="pin-face"></div><div class="pin-label"></div><div class="pin-val"></div>';
      p.addEventListener('click', (e) => {
        e.stopPropagation();
        if (p.dataset.dragged) { delete p.dataset.dragged; return; }
        const c = byId(p.dataset.id);
        if (c) openCard(c.id, screen(c.location || {}));
      });
      p.addEventListener('pointerdown', (e) => startPinDrag(e, p));
      hoverQv(p, () => byId(p.dataset.id));
      pinsEl.appendChild(p);
    }
    faceHtml(cfg, p.querySelector('.pin-face'));
    p.className = `pin kind-${cfg.service ? 'msg' : cfg.kind}${cfg.logo ? ' has-logo' : ''}${cfg.parent ? ' child' : ''}`;
    p.querySelector('.pin-label').textContent = cardName(cfg);
    return p;
  }

  function startPinDrag(e, p) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      moved = true;
      hideQv();
      const r = root.getBoundingClientRect();
      p.style.transform = `translate(${ev.clientX - r.left}px, ${ev.clientY - r.top}px)`;
    };
    const up = async (ev) => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      if (!moved) return;
      p.dataset.dragged = '1';
      if (overTicker(ev)) { placePins(); addToTicker(p.dataset.id); return; }
      const ll = lonLatAt(ev.clientX, ev.clientY);
      if (!ll) { placePins(); return; }
      const place = countryAt(ll) || `${ll[1].toFixed(2)}, ${ll[0].toFixed(2)}`;
      await api.editCard(p.dataset.id, { location: { lat: ll[1], lon: ll[0], place } });
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }

  const RANK = { office: 0, client: 1, project: 2 };
  function placePins() {
    if (!active) return;
    const shown = [];
    const list = [...pinsEl.children].map((p) => ({ p, cfg: byId(p.dataset.id) }))
      .sort((a, b) => (RANK[a.cfg && a.cfg.kind] ?? 3) - (RANK[b.cfg && b.cfg.kind] ?? 3));
    for (const { p, cfg } of list) {
      const s = cfg && cfg.location && screen(cfg.location);
      if (!s) { p.style.display = 'none'; continue; }
      p.style.display = '';
      p.style.transform = `translate(${s[0]}px, ${s[1]}px)`;
      const here = !!(focused && inFocus(cfg));
      const crowded = !here && shown.some(([x, y]) => Math.abs(x - s[0]) < 120 && Math.abs(y - s[1]) < 40);
      p.classList.toggle('quiet', crowded);
      p.classList.toggle('in-focus', here);
      if (!crowded) shown.push(s);
    }
  }

  function drawLinks() {
    const arcs = [];
    const all = new Map(config.cards.map((c) => [c.id, c]));
    for (const c of config.cards) {
      if (!c.location) continue;
      for (const l of c.links || []) { const t = all.get(l); if (t && t.location) arcs.push({ a: c, b: t, type: t.kind === 'client' || c.kind === 'client' ? 'client' : t.kind === 'project' ? 'project' : 'office' }); }
      const parent = c.parent && all.get(c.parent);
      const pTop = parent && (parent.location ? parent : topOf(parent));
      if (pTop && pTop.location && (pTop.location.lat !== c.location.lat || pTop.location.lon !== c.location.lon)) arcs.push({ a: pTop, b: c, type: 'child' });
    }
    linkG.selectAll('path').data(arcs).join('path')
      .attr('class', (d) => `link ${d.type}`)
      .attr('d', (d) => geoPath({ type: 'LineString', coordinates: [[d.a.location.lon, d.a.location.lat], [d.b.location.lon, d.b.location.lat]] }))
      .attr('stroke-width', 1.6 / transform.k);
  }

  setInterval(() => {
    if (!active) return;
    for (const p of pinsEl.children) {
      const ctl = cards.get(p.dataset.id);
      const v = ctl instanceof FieldCard && ctl.valEl ? ctl.valEl.textContent : '';
      const pv = p.querySelector('.pin-val');
      if (pv.textContent !== v) pv.textContent = v && v !== '—' ? v.slice(0, 24) : '';
      const st = ctl && ctl.status;
      p.classList.toggle('alert', st === 'error' || st === 'stale');
    }
  }, 1000);

  // ------------------------------------------------------------ dock (unpinned, not embedded)
  function renderDock() {
    dock.innerHTML = '';
    const loose = config.cards.filter((c) => !c.parent && !c.location && winState(c).state === 'closed');
    const head = el('span', 'dock-h', loose.length ? `DOCK ${loose.length}` : 'DOCK EMPTY');
    head.title = 'Click a card to embed it on the map, or drag it onto a country to pin it there.';
    dock.appendChild(head);
    for (const c of loose) {
      const chip = el('button', 'dock-chip', `${cardIcon(c)} ${cardName(c).slice(0, 28)}`);
      chip.draggable = true;
      chip.addEventListener('click', () => openCard(c.id));
      chip.addEventListener('dragstart', (e) => { hideQv(); e.dataTransfer.setData('application/x-pin', c.id); e.dataTransfer.effectAllowed = 'copyMove'; dragGhost(e, cardIcon(c), cardName(c)); });
      hoverQv(chip, () => byId(c.id));
      dock.appendChild(chip);
    }
    const embedded = config.cards.filter((c) => !c.parent && !c.location && winState(c).state !== 'closed').length;
    hud.querySelector('.hud-count').textContent = `${config.cards.filter((c) => c.location).length} PINS · ${embedded} EMBEDDED · ${config.cards.filter((c) => !c.parent).length} CARDS`;
  }

  const INV = 'application/x-live-dashboard-item';
  const CARD = 'application/x-live-dashboard-card';
  root.addEventListener('dragover', (e) => {
    const t = e.dataTransfer.types;
    if (t.includes('application/x-pin') || t.includes(CARD)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }
    else if (t.includes(INV) && !e.target.closest('.map-win')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
  });
  root.addEventListener('drop', async (e) => {
    const inv = e.dataTransfer.getData(INV);
    if (inv && !e.target.closest('.map-win')) {
      // From Saved APIs: place-based cards pin to their own place, others where they were dropped.
      e.preventDefault();
      let item;
      try { item = JSON.parse(inv); } catch { return; }
      const ll = lonLatAt(e.clientX, e.clientY);
      if (ll) item.dropAt = { lat: Math.round(ll[1] * 100) / 100, lon: Math.round(ll[0] * 100) / 100, place: countryAt(ll) || `${ll[1].toFixed(2)}, ${ll[0].toFixed(2)}` };
      dropInventoryItem(JSON.stringify(item), null, null);
      return;
    }
    const id = e.dataTransfer.getData('application/x-pin') || e.dataTransfer.getData(CARD);
    if (!id) return;
    e.preventDefault();
    const ll = lonLatAt(e.clientX, e.clientY);
    if (!ll) return;
    const place = countryAt(ll) || `${ll[1].toFixed(2)}, ${ll[0].toFixed(2)}`;
    await api.editCard(id, { location: { lat: Math.round(ll[1] * 100) / 100, lon: Math.round(ll[0] * 100) / 100, place } });
    toast(`Pinned to ${place}`);
  });

  // ------------------------------------------------------------ news bar
  // A strip above the dock where cards' live info streams from right to left. Cards are added by
  // dragging a dock chip, a pin or a Saved APIs tile onto it, from a card's quick view, or with ＋.
  // Hover pauses it; click an item to open its card. Only transform moves (its own GPU layer), so
  // it never slows video cards down.
  tickerEl.innerHTML = `
    <div class="nb-cap"><b>◉ NEWS</b>
      <button class="nb-add" title="Add cards to the news bar">＋</button>
      <button class="nb-set" title="Cards on the bar, speed, hide">⚙</button>
      <span class="nb-spd" title="Speed (drag)">🐢<input type="range" min="10" max="400" step="5">🐇</span>
    </div>
    <div class="nb-view"><div class="nb-track"></div></div>`;
  const nbTrack = tickerEl.querySelector('.nb-track');
  const nbView = tickerEl.querySelector('.nb-view');
  const nbSpeed = tickerEl.querySelector('input[type=range]');
  let nbX = 0;
  let nbLoop = 0;
  let nbLast = 0;
  let nbHover = false;
  let nbKey = '';
  let nbSpeedLocal = null;
  let nbSpeedTimer = null;
  async function addToTicker(id) {
    const t = tickerCfg();
    if (t.on && t.items.includes(id)) { toast('Already on the news bar.'); return; }
    await api.setTicker({ add: id, on: true });
    toast(`“${cardName(byId(id) || { kind: 'card' })}” added to the news bar.`);
  }
  const overTicker = (ev) => { if (tickerEl.hidden) return false; const r = tickerEl.getBoundingClientRect(); return ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom; };

  function tickerValue(cfg) {
    const ctl = cards.get(cfg.id);
    if (ctl instanceof FieldCard) return { v: ctl.valEl ? ctl.valEl.textContent : '', c: ctl.chgEl ? ctl.chgEl.textContent : '', cls: ctl.chgEl ? ctl.chgEl.className : '' };
    if (cfg.kind === 'device') return { v: ctl && ctl.up != null ? (ctl.up ? `online · ${ctl.ms} ms` : 'OFFLINE') : 'checking', cls: ctl && ctl.up === false ? 'down' : '' };
    if (ctl instanceof BrowserCard) return { v: ctl.titleEl ? ctl.titleEl.textContent : '' };
    if (cfg.kind === 'note') return { v: String(cfg.text || '').split('\n').find((x) => x.trim()) || '' };
    if (cfg.kind === 'project') return { v: [cfg.status || 'Active', String(cfg.notes || '').split('\n')[0]].filter(Boolean).join(' · ') };
    if (['office', 'client', 'server', 'group'].includes(cfg.kind)) {
      const kids = config.cards.filter((c) => c.parent === cfg.id);
      return { v: [cfg.location && cfg.location.place, kids.length ? `${kids.length} card${kids.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ') || String(cfg.details || '').slice(0, 80) };
    }
    return { v: '' };
  }

  function nbItem(cfg) {
    const it = el('span', 'nb-item');
    it.dataset.id = cfg.id;
    const face = el('span', 'nb-face');
    faceHtml(cfg, face);
    it.append(face, el('b', 'nb-name', cardName(cfg)), el('span', 'nb-v'), el('span', 'nb-c'), el('span', 'nb-sep', '◆'));
    return it;
  }

  function fillTickerValues() {
    for (const it of nbTrack.children) {
      const cfg = byId(it.dataset.id);
      if (!cfg) continue;
      const { v, c, cls } = tickerValue(cfg);
      const ve = it.querySelector('.nb-v');
      const ce = it.querySelector('.nb-c');
      const vt = String(v || '').slice(0, 90);
      if (ve.textContent !== vt) ve.textContent = vt;
      if (ce.textContent !== (c || '')) ce.textContent = c || '';
      ce.className = 'nb-c ' + (/\bup\b/.test(cls || '') ? 'up' : /\bdown\b/.test(cls || '') ? 'down' : '');
      const n = it.querySelector('.nb-name');
      const nm = cardName(cfg);
      if (n.textContent !== nm) n.textContent = nm;
    }
    measureTicker();
  }

  // The item list is repeated until it is wider than the bar, then doubled, so it loops seamlessly.
  function buildTicker() {
    const t = tickerCfg();
    const list = t.items.map(byId).filter(Boolean);
    const key = list.map((c) => c.id).join(',') + '|' + Math.round(nbView.clientWidth / 200);
    if (key === nbKey && nbTrack.children.length) return;
    nbKey = key;
    nbTrack.innerHTML = '';
    if (!list.length) {
      const empty = el('span', 'nb-empty', 'Drag cards here (dock chips, pins or Saved APIs tiles), or press ＋ to choose which cards stream across this bar.');
      nbTrack.appendChild(empty);
      nbX = 0;
      nbTrack.style.transform = 'translateX(0)';
      nbLoop = 0;
      return;
    }
    const once = () => list.forEach((c) => nbTrack.appendChild(nbItem(c)));
    once();
    fillTickerValues();
    const one = nbTrack.scrollWidth || 1;
    const reps = Math.max(1, Math.ceil((nbView.clientWidth + 40) / one));
    for (let i = 1; i < reps * 2; i++) once();
    fillTickerValues();
  }

  function measureTicker() {
    const n = nbTrack.children.length;
    if (!n || nbTrack.querySelector('.nb-empty')) { nbLoop = 0; return; }
    // Width of the first half (the track is two identical halves).
    const half = nbTrack.children[n / 2 | 0];
    nbLoop = half ? half.offsetLeft : nbTrack.scrollWidth / 2;
  }

  function tickerFrame(ts) {
    requestAnimationFrame(tickerFrame);
    const dt = nbLast ? Math.min(0.1, (ts - nbLast) / 1000) : 0;
    nbLast = ts;
    if (!active || tickerEl.hidden || nbHover || !nbLoop) return;
    const speed = nbSpeedLocal != null ? nbSpeedLocal : tickerCfg().speed;
    nbX -= speed * dt;
    if (-nbX >= nbLoop) nbX += nbLoop;
    nbTrack.style.transform = `translate3d(${nbX.toFixed(1)}px,0,0)`;
  }
  requestAnimationFrame(tickerFrame);
  setInterval(() => { if (active && !tickerEl.hidden) fillTickerValues(); }, 1000);

  function renderTicker() {
    const t = tickerCfg();
    const show = !!t.on;
    const changed = tickerEl.hidden === show;
    tickerEl.hidden = !show;
    root.classList.toggle('ticker-on', show);
    newsBtn.classList.toggle('on', show);
    if (document.activeElement !== nbSpeed) nbSpeed.value = t.speed;
    if (show) buildTicker();
    if (changed) { resize(); renderMinis(); }
  }

  nbView.addEventListener('mouseenter', () => { nbHover = true; });
  nbView.addEventListener('mouseleave', () => { nbHover = false; });
  nbTrack.addEventListener('click', (e) => {
    const it = e.target.closest('.nb-item');
    if (!it) return;
    const cfg = byId(it.dataset.id);
    if (cfg) openCard(cfg.id, cfg.location ? screen(cfg.location) : null);
  });
  nbSpeed.addEventListener('input', () => {
    nbSpeedLocal = +nbSpeed.value;
    clearTimeout(nbSpeedTimer);
    nbSpeedTimer = setTimeout(async () => { await api.setTicker({ speed: nbSpeedLocal }); config.ticker = { ...tickerCfg(), speed: nbSpeedLocal }; nbSpeedLocal = null; }, 400);
  });
  const pickCards = (anchor) => {
    const t = tickerCfg();
    const all = config.cards.filter((c) => !t.items.includes(c.id));
    if (!all.length) { toast('Every card is already on the news bar.'); return; }
    dropdown(anchor, all.slice(0, 40).map((c) => [`${cardIcon(c)} ${cardName(c)}`, c.parent ? `inside ${cardName(byId(c.parent) || { kind: '' })}` : c.location ? c.location.place || '' : c.kind, () => api.setTicker({ add: c.id })]));
  };
  tickerEl.querySelector('.nb-add').addEventListener('click', (e) => { e.stopPropagation(); pickCards(e.currentTarget); });
  tickerEl.querySelector('.nb-set').addEventListener('click', (e) => {
    e.stopPropagation();
    const t = tickerCfg();
    const items = t.items.map(byId).filter(Boolean).map((c) => [`✕ ${cardIcon(c)} ${cardName(c)}`, 'Take off the news bar', () => api.setTicker({ remove: c.id })]);
    dropdown(e.currentTarget, [
      ...items,
      ...(items.length ? [[null]] : []),
      ['🐢 Slow', '30 px / s', () => api.setTicker({ speed: 30 })],
      ['▶ Normal', '70 px / s', () => api.setTicker({ speed: 70 })],
      ['🐇 Fast', '150 px / s', () => api.setTicker({ speed: 150 })],
      [null],
      ...(items.length ? [['Clear the bar', 'Remove all cards from it', () => api.setTicker({ items: [] })]] : []),
      ['Hide news bar', 'NEWS (top right) shows it again', () => api.setTicker({ on: false })],
    ]);
  });
  // Drops: dock chips, Saved APIs tiles.
  tickerEl.addEventListener('dragover', (e) => {
    const ty = e.dataTransfer.types;
    if (ty.includes('application/x-pin') || ty.includes(INV) || ty.includes(CARD)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; tickerEl.classList.add('drop'); }
  });
  tickerEl.addEventListener('dragleave', (e) => { if (!tickerEl.contains(e.relatedTarget)) tickerEl.classList.remove('drop'); });
  tickerEl.addEventListener('drop', (e) => {
    tickerEl.classList.remove('drop');
    const id = e.dataTransfer.getData('application/x-pin') || e.dataTransfer.getData(CARD);
    const inv = e.dataTransfer.getData(INV);
    if (!id && !inv) return;
    e.preventDefault();
    e.stopPropagation();
    if (id) { addToTicker(id); return; }
    let item;
    try { item = JSON.parse(inv); } catch { return; }
    item.toTicker = true;
    dropInventoryItem(JSON.stringify(item), null, null);
  });

  // ------------------------------------------------------------ free radio (radio-browser.info)
  // A tower stands wherever free internet radio is broadcast from. Click a tower to tune in, click
  // it again to stop. The player (bottom-left) plays / pauses and steps through every station,
  // tower by tower from west to east. Nearby towers merge when zoomed out.
  const radio = { list: [], order: [], idx: -1, loading: false, failed: false, playing: false, bucket: null, fails: 0, dir: 1 };
  const audio = new Audio();
  audio.preload = 'none';
  try { audio.volume = Math.max(0, Math.min(1, +localStorage.getItem('radioVol') || 0.7)); } catch { audio.volume = 0.7; }
  radioEl.innerHTML = `
    <div class="rp-ic" title="Free radio from radio-browser.info">📡</div>
    <button class="rp-prev" title="Previous station">⏮</button>
    <button class="rp-play" title="Play / pause">▶</button>
    <button class="rp-next" title="Next station">⏭</button>
    <div class="rp-info"><div class="rp-name">RADIO</div><div class="rp-sub">Loading stations…</div></div>
    <input class="rp-vol" type="range" min="0" max="1" step="0.05" title="Volume">`;
  const rp = (c) => radioEl.querySelector(c);
  rp('.rp-vol').value = audio.volume;
  rp('.rp-vol').addEventListener('input', (e) => { audio.volume = +e.target.value; try { localStorage.setItem('radioVol', String(audio.volume)); } catch { /* not saved */ } });
  rp('.rp-play').addEventListener('click', () => { if (radio.failed) { loadRadio(); return; } if (radio.playing) stopRadio(); else tune(radio.idx >= 0 ? radio.idx : 0); });
  rp('.rp-next').addEventListener('click', () => step(1));
  rp('.rp-prev').addEventListener('click', () => step(-1));
  const current = () => radio.order[radio.idx];

  function step(d) {
    if (!radio.order.length) return;
    radio.dir = d;
    radio.fails = 0;
    tune((radio.idx + d + radio.order.length) % radio.order.length);
  }

  function tune(i) {
    const st = radio.order[i];
    if (!st) return;
    radio.idx = i;
    radio.playing = true;
    audio.src = st.url;
    const p = audio.play();
    if (p && p.catch) p.catch((err) => { if (err && err.name !== 'AbortError') onRadioError(); });
    api.radioClick(st.id).catch(() => {});
    renderPlayer('Tuning…');
    markTowers();
  }

  function stopRadio() {
    radio.playing = false;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    renderPlayer();
    markTowers();
  }

  function onRadioError() {
    if (!radio.playing) return;
    radio.fails++;
    renderPlayer('Can’t play this station');
    if (radio.fails <= 5) setTimeout(() => { if (radio.playing && audio.error) tune((radio.idx + radio.dir + radio.order.length) % radio.order.length); }, 1200);
    else { radio.playing = false; renderPlayer('Stations are not answering'); markTowers(); }
  }
  audio.addEventListener('error', onRadioError);
  audio.addEventListener('playing', () => { radio.fails = 0; renderPlayer(); });
  audio.addEventListener('waiting', () => { if (radio.playing) renderPlayer('Buffering…'); });

  function renderPlayer(status) {
    const st = current();
    rp('.rp-play').textContent = radio.playing ? '⏸' : '▶';
    radioEl.classList.toggle('on', radio.playing);
    if (radio.loading) { rp('.rp-sub').textContent = 'Loading stations…'; return; }
    if (radio.failed) { rp('.rp-name').textContent = 'RADIO'; rp('.rp-sub').textContent = 'Station list unavailable, retrying… (▶ to retry now)'; return; }
    rp('.rp-name').textContent = st ? st.name : 'RADIO';
    rp('.rp-name').title = st ? [st.name, st.tags, st.codec && `${st.codec}${st.bitrate ? ' ' + st.bitrate + ' kbps' : ''}`].filter(Boolean).join(' · ') : '';
    rp('.rp-sub').textContent = status || (st ? [st.state, st.country].filter(Boolean).join(', ') + (radio.order.length ? `  ·  ${radio.idx + 1}/${radio.order.length}` : '') : `${radio.order.length} stations · click a tower`);
  }

  async function loadRadio() {
    if (radio.list.length || radio.loading) return;
    radio.loading = true;
    radio.failed = false;
    renderPlayer();
    try {
      radio.list = await api.radioStations();
      radio.list.forEach((s, i) => { s.rank = i; });
      // Player order: tower by tower (1° cells) from west to east, most popular first in each.
      radio.order = [...radio.list].sort((a, b) => Math.round(a.lon) - Math.round(b.lon) || Math.round(b.lat) - Math.round(a.lat) || a.rank - b.rank);
    } catch {
      radio.failed = true;
      clearTimeout(radio.retry);
      radio.retry = setTimeout(() => { if (active) loadRadio(); }, 20000); // try again later
    }
    radio.loading = false;
    renderPlayer();
    drawRadio(true);
  }

  // Groups stations into towers; the cell size follows the zoom so towers never pile up.
  function drawRadio(force) {
    if (!active || !width || !radio.list.length) return;
    const bucket = Math.round(Math.log2(transform.k) * 2);
    if (!force && bucket === radio.bucket) return;
    radio.bucket = bucket;
    const cell = 5 / Math.pow(2, bucket / 2); // degrees
    const groups = new Map();
    for (const s of radio.list) {
      const key = `${Math.floor(s.lon / cell)}:${Math.floor(s.lat / cell)}`;
      let g = groups.get(key);
      if (!g) { g = { key, stations: [], lon: 0, lat: 0 }; groups.set(key, g); }
      g.stations.push(s);
    }
    for (const g of groups.values()) {
      const top = g.stations[0]; // the most popular one stands where it is
      g.lon = top.lon;
      g.lat = top.lat;
      g.ids = new Set(g.stations.map((s) => s.id));
    }
    radioG.selectAll('g.tower').data([...groups.values()], (g) => g.key).join(
      (enter) => {
        const t = enter.append('g').attr('class', 'tower');
        t.append('circle').attr('class', 'tw-hit').attr('cx', 0).attr('cy', -11).attr('r', 11);
        t.append('use').attr('href', '#tower-sym');
        t.append('title');
        t.on('click', (e, g) => { e.stopPropagation(); clickTower(g); });
        t.on('mousedown', (e) => e.stopPropagation());
        return t;
      },
    )
      .attr('data-n', (g) => g.stations.length)
      .each(function (g) {
        const p = projection([g.lon, g.lat]);
        this.dataset.x = p[0];
        this.dataset.y = p[1];
        const places = [...new Set(g.stations.map((s) => s.state || s.country).filter(Boolean))].slice(0, 3).join(', ');
        d3.select(this).select('title').text(`📡 ${places || 'Radio'} · ${g.stations.length} station${g.stations.length === 1 ? '' : 's'}\n${g.stations.slice(0, 5).map((s) => '• ' + s.name).join('\n')}${g.stations.length > 5 ? '\n…' : ''}\nClick to tune in, again to stop`);
      });
    scaleRadio();
    markTowers();
  }

  function scaleRadio() {
    const k = transform.k;
    radioG.selectAll('g.tower').attr('transform', function () {
      const n = +this.dataset.n || 1;
      const sz = (n > 20 ? 1.25 : n > 5 ? 1.1 : 0.95) / k;
      return `translate(${this.dataset.x},${this.dataset.y}) scale(${sz})`;
    });
    clearTimeout(radio.zt);
    radio.zt = setTimeout(() => drawRadio(false), 150);
  }

  function markTowers() {
    const st = radio.playing && current();
    radioG.selectAll('g.tower').classed('playing', (g) => !!st && g.ids.has(st.id));
  }

  function clickTower(g) {
    const st = current();
    if (radio.playing && st && g.ids.has(st.id)) { stopRadio(); return; }
    radio.fails = 0;
    radio.dir = 1;
    tune(radio.order.indexOf(g.stations[0]));
  }

  // ------------------------------------------------------------ public
  return {
    pinToSea,
    addToTicker,
    radioStop: () => { if (radio.playing) stopRadio(); },
    get active() { return active; },
    home: () => winEl,
    open: openCard,
    minimize,
    embed(id, snap) { const ctl = cards.get(id); if (!ctl) return; const s = winState(ctl.cfg); if (s.w == null) Object.assign(s, defaultBox(ctl.cfg)); Object.assign(s, { state: 'open', snap: snap || '' }); layoutWindow(ctl); renderMinis(); renderDock(); saveWin(id); },
    close: minimize,
    lonLatAt,
    focus(name) { const f = world.features.find((x) => x.properties.name.toLowerCase() === String(name).toLowerCase()); if (f) focusCountry(f); return !!f; },
    unfocus,
    get focused() { return focused ? focused.properties.name : null; },
    setActive(theme) {
      const on = theme === 'map' || theme === 'map-black';
      root.classList.toggle('black', theme === 'map-black');
      if (on === active) return;
      active = on;
      root.hidden = !on;
      document.getElementById('grid').hidden = on;
      if (on) {
        resize();
        const v = config.mapView;
        if (v) svg.call(zoom.transform, d3.zoomIdentity.translate(v.x, v.y).scale(v.k));
        loadRadio();
      } else {
        if (radio.playing) stopRadio();
        if (focused) unfocus(true);
        hideQv();
        for (const c of cards.values()) {
          c.el.classList.remove('map-win', 'closed', 'snapped');
          for (const k of ['left', 'top', 'width', 'height', 'zIndex']) c.el.style[k] = '';
          const b = c.el.querySelector('.win-ctl');
          if (b) b.remove();
        }
      }
    },
    sync(cfg) {
      if (!active) return;
      // Pick up saved window states for cards we have not seen yet.
      for (const c of cfg.cards) if (!wins.has(c.id) && c.mapWin) wins.set(c.id, { ...c.mapWin });
      for (const id of [...wins.keys()]) if (!cards.has(id)) wins.delete(id);
      const pinned = cfg.cards.filter((c) => c.location);
      const ids = new Set(pinned.map((c) => c.id));
      for (const p of [...pinsEl.children]) if (!ids.has(p.dataset.id)) p.remove();
      for (const c of pinned) pinFor(c);
      if (focused) renderFocus();
      renderTicker();
      for (const c of cards.values()) if (isTop(c)) layoutWindow(c);
      drawLinks();
      placePins();
      renderMinis();
      renderDock();
    },
  };
})();

window.mapTheme = mapTheme;
