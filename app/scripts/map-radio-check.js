// SMOKE_TEST=radio: checks the flat world map, 🌊 pin-to-sea, 📰 news reel (button, window drag,
// dock-chip drop), the compact drag image and the radio towers / player. Screenshots → smoke-out/.
const path = require('path');
const fs = require('fs');

module.exports = async function mapRadioCheck({ app, dash }) {
  const win = dash.win;
  const outDir = process.env.SMOKE_OUT || path.join(__dirname, '..', 'smoke-out');
  fs.mkdirSync(outDir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[radio-check]', ...a);
  const errors = [];
  win.webContents.on('console-message', (_e, level, message, line, src) => { if (level >= 2 && !/Security Warning/.test(message)) errors.push(`${message} (${path.basename(src || '')}:${line})`); });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { win.webContents.invalidate(); await wait(700); fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG()); };
  let failures = 0;
  const check = (label, ok, extra = '') => { if (!ok) failures++; log(ok ? 'PASS' : 'FAIL', label, extra); };
  try {
    await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
    await wait(800);
    const a = await js(`api.createCard('note', { title: 'Sea note' })`);
    const b = await js(`api.createCard('note', { title: 'Reel note' })`);
    const c = await js(`api.createCard('project', { title: 'Docked project' })`);
    await wait(500);
    const btns = await js(`[...document.querySelectorAll('.card[data-id="${a}"] .card-h .actions button')].map(b => b.textContent).join(' ')`);
    check('every card has 🌊 and 📰 buttons', /🌊/.test(btns) && /📰/.test(btns), btns);

    // 🌊 from the classic grid switches to the map and drops the card at sea.
    await js(`document.querySelector('.card[data-id="${a}"] .qp-sea').click()`);
    await wait(2500);
    const cfgA = dash.config.cards.find((x) => x.id === a);
    check('theme switched to the world map', dash.config.theme === 'map', dash.config.theme);
    check('sea pin saved as a lon/lat box', !!(cfgA.mapWin && cfgA.mapWin.geo && cfgA.mapWin.state === 'open'), JSON.stringify(cfgA.mapWin));
    const flat = await js(`(() => { const d = document.querySelector('.graticule').getAttribute('d'); return !/[CQA]/.test(d); })()`);
    check('map is flat (straight graticule lines)', flat);
    const land = await js(`(() => {
      const w = document.querySelector('.card[data-id="${a}"]'); const r = w.getBoundingClientRect(); let hits = 0, n = 0;
      for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) { const x = r.left + r.width * i / 6, y = r.top + r.height * j / 6; const ll = mapTheme.lonLatAt(x, y); n++;
        if (ll && window.WORLD_TOPO && d3.geoContains(topojson.feature(WORLD_TOPO, WORLD_TOPO.objects.countries), ll)) hits++; }
      return { hits, n, w: r.width, h: r.height }; })()`);
    check('sea-pinned card sits over open sea', land.hits === 0 && land.w > 140, JSON.stringify(land));
    await shot('radio-1-sea-pin.png');
    const before = await js(`(() => { const r = document.querySelector('.card[data-id="${a}"]').getBoundingClientRect(); return r.width; })()`);
    await js(`document.querySelector('.hud-tr button[title="Zoom in"]').click()`);
    await wait(700);
    const after = await js(`(() => { const r = document.querySelector('.card[data-id="${a}"]').getBoundingClientRect(); return r.width; })()`);
    check('sea-pinned card scales with the map zoom', after > before * 1.2, `${Math.round(before)} → ${Math.round(after)}`);
    await js(`mapTheme.unfocus()`);
    await wait(800);

    // 📰 button.
    await js(`document.querySelector('.card[data-id="${b}"] .qp-reel').click()`);
    await wait(600);
    check('📰 adds the card to the news reel and shows it', dash.config.ticker.on && dash.config.ticker.items.includes(b), JSON.stringify(dash.config.ticker));

    // Drag the sea window's header onto the news bar with the pointer.
    const drop = await js(`(async () => {
      const w = document.querySelector('.card[data-id="${a}"]'); const h = w.querySelector('.card-h'); const hr = h.getBoundingClientRect();
      const bar = document.querySelector('.news-bar .nb-view').getBoundingClientRect();
      const sx = hr.left + 30, sy = hr.top + hr.height / 2, ex = bar.left + bar.width / 2, ey = bar.top + bar.height / 2;
      const o = { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, isPrimary: true };
      const t = h.querySelector('.title') || h;
      t.dispatchEvent(new PointerEvent('pointerdown', { ...o, clientX: sx, clientY: sy }));
      for (let i = 1; i <= 8; i++) window.dispatchEvent(new PointerEvent('pointermove', { ...o, clientX: sx + (ex - sx) * i / 8, clientY: sy + (ey - sy) * i / 8 }));
      const dropping = document.querySelector('.news-bar').classList.contains('drop');
      window.dispatchEvent(new PointerEvent('pointerup', { ...o, buttons: 0, clientX: ex, clientY: ey }));
      return dropping; })()`);
    await wait(800);
    check('dragging a map window over the news bar highlights it', drop);
    check('dropping a map window on the news bar adds it', dash.config.ticker.items.includes(a), JSON.stringify(dash.config.ticker.items));
    check('the window stays where it was after the drop', !!(dash.config.cards.find((x) => x.id === a).mapWin || {}).geo);

    // Dock chip dropped on the news bar (HTML5 drag with the custom ghost).
    const chip = await js(`(() => {
      const ch = [...document.querySelectorAll('.dock-chip')].find(x => /Docked project/.test(x.textContent)); if (!ch) return 'no chip';
      const dt = new DataTransfer(); ch.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      const bar = document.querySelector('.news-bar'); const ov = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
      bar.dispatchEvent(ov); const accepted = ov.defaultPrevented;
      bar.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return accepted ? 'ok' : 'rejected'; })()`);
    await wait(600);
    check('dock chip drops onto the news bar', chip === 'ok' && dash.config.ticker.items.includes(c), chip);
    const ghost = await js(`(() => { const h = document.querySelector('.card[data-id="${b}"] .card-h'); return !!h; })()`);
    check('drag ghost helper present', ghost && (await js(`typeof dragGhost === 'function'`)));
    const nativeBlocked = await js(`(() => { const h = document.querySelector('.card.map-win .card-h'); const dt = new DataTransfer(); const e = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }); h.dispatchEvent(e); return e.defaultPrevented; })()`);
    check('map windows never start a native (long-image) drag', nativeBlocked);

    // Radio.
    let towers = 0;
    for (let i = 0; i < 30 && !towers; i++) { await wait(1000); towers = await js(`document.querySelectorAll('.radio-towers .tower').length`); }
    check('radio towers drawn from radio-browser.info', towers > 20, `${towers} towers`);
    const sub = await js(`document.querySelector('.rp-sub').textContent`);
    check('radio player shows the station count', /stations/.test(sub), sub);
    await js(`(() => { const t = document.querySelector('.radio-towers .tower'); t.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
    let state = '';
    for (let i = 0; i < 12; i++) { await wait(1000); state = await js(`document.querySelector('.rp-sub').textContent + ' | ' + document.querySelector('.rp-name').textContent + ' | ' + document.querySelector('.rp-play').textContent`); if (!/Tuning|Buffering/.test(state)) break; }
    check('clicking a tower tunes in (player shows ⏸ and the station)', /⏸/.test(state), state);
    const playingTower = await js(`document.querySelectorAll('.radio-towers .tower.playing').length`);
    check('the playing tower is highlighted', playingTower === 1);
    await shot('radio-2-playing.png');
    const n1 = await js(`document.querySelector('.rp-name').textContent`);
    await js(`document.querySelector('.rp-next').click()`);
    await wait(1500);
    const n2 = await js(`document.querySelector('.rp-name').textContent`);
    check('⏭ moves to another station', n1 !== n2, `${n1} → ${n2}`);
    await js(`document.querySelector('.rp-prev').click()`);
    await wait(1200);
    check('⏮ goes back', (await js(`document.querySelector('.rp-name').textContent`)) === n1);
    await js(`document.querySelector('.radio-towers .tower.playing').dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
    await wait(500);
    check('clicking the tower again stops', (await js(`document.querySelector('.rp-play').textContent`)) === '▶');
    await js(`document.querySelector('.rp-play').click()`);
    await wait(500);
    check('▶ resumes', (await js(`document.querySelector('.rp-play').textContent`)) === '⏸');
    await js(`document.querySelector('.rp-play').click()`);
    await shot('radio-3-final.png');
  } catch (err) {
    failures++;
    log('FAIL crashed:', err && err.stack);
  }
  if (errors.length) log('console errors:', errors.slice(0, 8).join(' || '));
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  app.exit(failures ? 1 : 0);
};
