// Loaded by main.js when SMOKE_TEST=1. Exercises the app end to end through the same renderer
// API the UI uses, takes screenshots, prints a PASS/FAIL report and quits.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { webContents: allWebContents, session, ipcMain, shell } = require('electron');

module.exports = async function smokeRun({ app, dash, dashboards, uid, execAiTool }) {
  const C = () => dash.config;
  const win = dash.win;
  const outDir = process.env.SMOKE_OUT || path.join(__dirname, '..', 'smoke-out');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ld-smoke-'));
  fs.mkdirSync(outDir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[smoke]', ...a);
  const errors = [];
  const js = (code) => Promise.race([
    win.webContents.executeJavaScript(code, true).catch((e) => { throw new Error(`${e.message} | in: ${code.slice(0, 120)} | console: ${errors.slice(-3).join(' / ')}`); }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout running: ' + code.slice(0, 80))), 45000)),
  ]);
  process.on('unhandledRejection', (err) => { log('FAIL crashed:', err && err.message); app.exit(2); });
  const shot = async (name, wc = win.webContents) => {
    wc.invalidate(); // capturePage can return the last painted frame; force a fresh one
    await wait(600);
    fs.writeFileSync(path.join(outDir, name), (await wc.capturePage()).toPNG());
  };
  let failures = 0;
  const check = (label, ok, extra = '') => { if (!ok) failures += 1; log(ok ? 'PASS' : 'FAIL', label, extra); };
  const cardVal = (title) => js(`(() => { const c = [...document.querySelectorAll('.card')].find(c => (c.querySelector('.title')||{}).textContent === ${JSON.stringify(title)}); return c ? (c.querySelector('.val')||{}).textContent || (c.querySelector('img.snap') && c.querySelector('img.snap').src.slice(0, 30)) || '' : null; })()`);

  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2 && !/Security Warning/.test(message)) errors.push(`${message} (${path.basename(sourceId || '')}:${line})`);
  });
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
  await wait(800);

  // 1) website source in a hidden window ---------------------------------------------------
  const pageUrl = pathToFileURL(path.join(__dirname, '..', 'test', 'ticker.html')).toString();
  const src = { id: uid(), kind: 'page', url: pageUrl, name: 'demo-exchange', reloadSec: 0, fields: [{ id: uid(), name: 'DEMO / USD', selector: '#price', type: 'chart' }] };
  C().sources.push(src);
  C().cards.push({ id: uid(), kind: 'field', sourceId: src.id, fieldId: src.fields[0].id, span: '2x1', mode: 'line' });
  dash.changed();

  // 2) ready-made cards with choices: same preset, two regions ----------------------------
  await js(`api.place({ type: 'preset', presetId: 'wx-now', fieldIndex: 0, params: { lat: 51.51, lon: -0.13, place: 'London, England, United Kingdom', short: 'London' } })`);
  await js(`api.place({ type: 'preset', presetId: 'wx-now', fieldIndex: 0, params: { lat: 35.69, lon: 139.69, place: 'Tokyo, Japan', short: 'Tokyo' } })`);
  await js(`api.place({ type: 'preset', presetId: 'coinbase-spot', fieldIndex: 0, params: { pair: 'ETH-USD' } })`);
  const wx = C().sources.filter((s) => s.presetId === 'wx-now');
  check('weather preset added for 2 regions as 2 sources', wx.length === 2 && wx.some((s) => /Tokyo/.test(s.name)) && wx.some((s) => /London/.test(s.name)), wx.map((s) => s.name).join(' / '));
  check('recent places remembered', (C().recentPlaces || []).length === 2);
  await wait(7000);
  const lon = await cardVal('Temperature °C · London');
  const tok = await cardVal('Temperature °C · Tokyo');
  const eth = await cardVal('ETH-USD · Coinbase');
  check('London & Tokyo temperature cards show numbers', /^-?[\d.,]+$/.test(lon || '') && /^-?[\d.,]+$/.test(tok || ''), `(${lon} / ${tok})`);
  check('Coinbase ETH-USD (pair choice) shows a number', /^[\d.,KM]+$/.test(eth || ''), `(${eth})`);
  check('website card shows a number', /^[\d.,]+$/.test((await cardVal('DEMO / USD')) || ''));

  // 3) groups: cards inside a card ------------------------------------------------------------
  await js(`api.place({ type: 'group', title: 'Weather' })`);
  await wait(400);
  const grp = C().cards.find((c) => c.kind === 'group');
  const wxCards = C().cards.filter((c) => wx.some((s) => s.id === c.sourceId));
  for (const c of wxCards) await js(`moveCard(${JSON.stringify(c.id)}, null, ${JSON.stringify(grp.id)})`);
  await wait(800);
  const inGroup = await js(`document.querySelectorAll('.card.group .grid.inner .card').length`);
  check('2 cards moved into the group (saved + shown inside)', inGroup === 2 && C().cards.filter((c) => c.parent === grp.id).length === 2, `(${inGroup} in DOM)`);

  // 4) drag-resize with the corner handle -----------------------------------------------------
  const demoCard = C().cards.find((c) => c.sourceId === src.id);
  const h = await js(`(() => { const r = document.querySelector('.card[data-id="${demoCard.id}"] .rs').getBoundingClientRect(); const g = document.getElementById('grid'); const cs = getComputedStyle(g); return { x: r.left + 9, y: r.top + 9, col: parseFloat(cs.gridTemplateColumns), row: parseFloat(cs.gridAutoRows) }; })()`);
  const send = (type, x, y) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...(type === 'mouseMove' ? { modifiers: ['leftButtonDown'] } : {}) });
  await js(`document.querySelector('.card[data-id="${demoCard.id}"]').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`);
  await js(`window.__pm = 0; document.addEventListener('pointermove', () => { window.__pm++; }, true); 1`);
  send('mouseMove', h.x, h.y); await wait(100);
  send('mouseDown', h.x, h.y); await wait(100);
  log('  resize diag:', JSON.stringify(await js(`({ body: document.body.className, hit: (document.elementFromPoint(${h.x}, ${h.y}) || {}).className })`)));
  for (let i = 1; i <= 6; i++) { send('mouseMove', h.x + (h.col + 12) * i / 6, h.y + (h.row + 12) * i / 6); await wait(60); }
  log('  resize diag 2:', JSON.stringify(await js(`({ moves: window.__pm || 0, span: document.querySelector('.card[data-id="${demoCard.id}"]').style.gridColumn, badge: (document.querySelector('.rs-badge') || {}).textContent })`)));
  send('mouseUp', h.x + h.col + 12, h.y + h.row + 12);
  await wait(600);
  check('corner drag resized the card 2×1 → 3×2', demoCard.span === '3x2', `(now ${demoCard.span})`);
  await shot('1-dashboard-groups-resize.png');

  // 5) picker: drag a box around an area → several cards + a live picture ----------------------
  dash.openPicker(src.id);
  const pw = dash.runtimes.get(src.id).win;
  await wait(1500);
  pw.webContents.send('picker:test', 'area-mode');
  await wait(200);
  const psend = (type, x, y) => pw.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  psend('mouseMove', 50, 170); psend('mouseDown', 50, 170);
  for (let i = 1; i <= 8; i++) { psend('mouseMove', 50 + 990 * i / 8, 170 + 110 * i / 8); await wait(40); }
  psend('mouseUp', 1040, 280);
  await wait(500);
  const found = await new Promise((res) => { ipcMain.once('picker:test-result', (_e, list) => res(list)); pw.webContents.send('picker:test', 'area-count'); });
  log('  area found:', found.join(' | '));
  check('area box found price, volume, status + a live picture', found.length >= 4 && found.some((f) => f.startsWith('snapshot:')) && found.some((f) => f.startsWith('chart:')), `(${found.length})`);
  check('area list has no caption-only duplicates', !found.some((f) => /^text:(DEMO \/ USD|24h volume|Visitors online)$/.test(f)));
  await shot('2-picker-area.png', pw.webContents);
  pw.webContents.send('picker:test', 'area-add');
  await wait(600);
  dash.stopPicking(src.id);
  check('area cards added', src.fields.length >= 5 && src.fields.some((f) => f.type === 'snapshot'), `(${src.fields.length} fields)`);
  await wait(8000);
  const snapOk = await js(`(() => { const i = document.querySelector('img.snap'); return !!(i && i.src.startsWith('data:image/png') && i.naturalWidth > 50); })()`);
  check('live picture card shows a snapshot of the area', snapOk);

  // 6) automatic scan (default template) on the demo page ---------------------------------
  const scan = await js(`api.scanSite(${JSON.stringify(pageUrl)})`);
  const top = scan.dom.slice(0, 4).map((d) => `${d.live ? '●' : ''}${d.selector}=${d.text}`);
  log('  scan top:', top.join(' | '));
  check('scanner ranks the live price first', scan.dom[0] && scan.dom[0].selector === '#price' && scan.dom[0].live);

  // 7) inventory tabs ------------------------------------------------------------------------
  await js(`setInventoryOpen(true, 'ready')`);
  await wait(500);
  await shot('3-inventory-ready.png');
  await js(`setInventoryOpen(true, 'catalog')`);
  await wait(2000);
  const readyCount = await js(`document.querySelectorAll('#inv-body .cat-item').length`);
  check('APIs tab lists ready-to-use APIs with card tiles', readyCount > 0, `(${readyCount})`);
  await shot('4-inventory-apis.png');
  await js(`setInventoryOpen(true, 'sites')`);
  await wait(500);
  const siteRows = await js(`document.querySelectorAll('#inv-body .site').length`);
  check('Sites tab lists the popular sites', siteRows >= 40, `(${siteRows})`);
  await shot('5-inventory-sites.png');
  await js(`setInventoryOpen(false)`);

  // 8) export / import / launcher ----------------------------------------------------------
  const exportFile = path.join(tmp, 'exported.rdash');
  process.env.SMOKE_EXPORT_FILE = exportFile;
  C().sources.find((s) => s.presetId === 'coinbase-spot').headersEnc = 'ZmFrZQ=='; // pretend it has a key
  await js(`api.exportDashboard()`);
  const ex = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
  check('export has cards & groups, no keys, flags needsKey', ex.cards.length === C().cards.length && ex.cards.some((c) => c.kind === 'group') && !JSON.stringify(ex).includes('headersEnc') && ex.sources.some((s) => s.needsKey));
  delete C().sources.find((s) => s.presetId === 'coinbase-spot').headersEnc;

  process.env.SMOKE_IMPORT_FILE = exportFile;
  await js(`api.importDashboard()`);
  await wait(2500);
  check('import opens the dashboard in a second window', dashboards.size === 2);
  for (const d2 of dashboards) if (d2 !== dash && d2.win) d2.win.close(); // it would cover this window (covered windows stop painting)
  await wait(800);
  win.focus();

  process.env.SMOKE_LAUNCHER_DIR = tmp;
  const l = await js(`api.saveLauncher('Smoke Launcher')`);
  const lnk = l && shell.readShortcutLink(l.shortcut);
  log('  launcher:', lnk && lnk.target, lnk && lnk.args);
  check('launcher .lnk opens this exe with --dashboard <file>', lnk && lnk.target === process.execPath && lnk.args.includes('--dashboard') && fs.existsSync(l.file));
  const saved = l && JSON.parse(fs.readFileSync(l.file, 'utf8'));
  check('launcher file keeps layout + window size', saved && saved.cards.length === C().cards.length && saved.window && saved.window.width > 0);

  // 9) browser card: Google sign-in identity + cookie import --------------------------------
  await js(`(() => { const b = document.querySelector('.card.browser webview'); b.loadURL('https://accounts.google.com/ServiceLogin?service=youtube').catch(() => {}); })()`);
  const wv = allWebContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.hostWebContents === win.webContents);
  for (let i = 0; i < 40 && !(/accounts\.google\.com/.test(wv.getURL()) && !wv.isLoading()); i++) await wait(500);
  const pageUa = await wv.executeJavaScript(`({ ua: navigator.userAgent, uad: typeof navigator.userAgentData })`).catch(() => ({}));
  check('Google sign-in page sees Firefox, card UA unchanged', /Firefox/.test(pageUa.ua || '') && pageUa.uad === 'undefined' && !/Firefox/.test(wv.getUserAgent()));
  const cookieFile = path.join(tmp, 'cookies.txt');
  fs.writeFileSync(cookieFile, '# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1893456000\tLD_SMOKE\tok\n.example.com\tTRUE\t/\tFALSE\t0\tx\ty\n');
  process.env.SMOKE_COOKIE_FILE = cookieFile;
  const imp = await js(`api.importCookies()`);
  const got = await session.fromPartition('persist:browser-card').cookies.get({ name: 'LD_SMOKE' });
  check('cookie import sets YouTube cookie, skips others', imp.imported === 1 && imp.skipped === 1 && got.length === 1);

  // 10) assistant tools (what the model calls), offices/clients/projects, messaging, map ---
  const tool = (n, i) => execAiTool(dash, n, i);
  const found2 = await tool('search_ready_cards', { query: 'temperature weather' });
  check('assistant: search finds the weather preset', Array.isArray(found2) && found2.some((r) => r.handle.startsWith('preset:wx-now')));
  const paris = await tool('add_ready_card', { handle: 'preset:wx-now#0', place: 'Paris' });
  const parisCard = C().cards.find((c) => c.id === paris.added[0].id);
  check('assistant: region card auto-pinned to its place', parisCard.location && /Paris/.test(parisCard.location.place), JSON.stringify(parisCard.location));
  const probe = await tool('probe_api', { url: 'https://api.coinbase.com/v2/prices/SOL-USD/spot' });
  check('assistant: probe_api shows real paths', probe.best_values.some((v) => JSON.stringify(v.path) === '["data","amount"]'));
  await tool('add_api_card', { url: 'https://api.coinbase.com/v2/prices/SOL-USD/spot', name: 'Coinbase SOL', interval_sec: 5, fields: [{ name: 'SOL/USD', path: ['data', 'amount'], type: 'chart' }] });
  const office = (await tool('create_card', { kind: 'office', title: 'Berlin HQ', details: 'Unter den Linden 1', place: 'Berlin' })).added;
  const office2 = (await tool('create_card', { kind: 'office', title: 'Lisbon office', place: 'Lisbon' })).added;
  const client = (await tool('create_card', { kind: 'client', title: 'Acme Japan', place: 'Tokyo' })).added;
  const project = (await tool('create_card', { kind: 'project', title: 'Launch', details: 'Q1 rollout', parent_id: office.id })).added;
  const note = (await tool('create_card', { kind: 'note', title: 'Todo', details: 'call Acme', parent_id: project.id })).added;
  await tool('link_cards', { from_id: office.id, to_id: office2.id });
  await tool('link_cards', { from_id: office.id, to_id: client.id });
  let refused = '';
  try { await tool('move_card', { card_id: office2.id, parent_id: office.id }); } catch (e) { refused = e.message; }
  const officeCfg = C().cards.find((c) => c.id === office.id);
  check('offices/clients created & pinned, project in office, note in project', officeCfg.location && /Berlin/.test(officeCfg.location.place) && C().cards.find((c) => c.id === project.id).parent === office.id && C().cards.find((c) => c.id === note.id).parent === project.id);
  check('office links to office + client; office can’t nest in office', officeCfg.links.length === 2 && /cannot/.test(refused));
  await tool('create_card', { kind: 'whatsapp', place: 'Madrid' });
  await tool('create_card', { kind: 'messenger' });
  await tool('create_card', { kind: 'teams' });
  await wait(1500);
  const wa = await js(`(() => { const c = document.querySelector('.card.svc-whatsapp'); const v = c && c.querySelector('webview'); return c ? { skin: c.classList.contains('skin-terminal'), part: v.getAttribute('partition') } : null; })()`);
  check('WhatsApp card: own login + green terminal skin', wa && wa.skin && wa.part === 'persist:svc-whatsapp', JSON.stringify(wa));
  check('Messenger + Teams cards added', !!(await js(`!!document.querySelector('.card.svc-messenger webview') && !!document.querySelector('.card.svc-teams webview')`)));

  // WhatsApp scales to the card (desktop layout, zoomed out) and turns black & green via its own dark mode.
  await wait(4000);
  const waWv = allWebContents.getAllWebContents().find((w) => w.getType() === 'webview' && /whatsapp\.com/.test(w.getURL()));
  const waZoom = waWv ? waWv.getZoomFactor() : 0;
  const waCardW = await js(`document.querySelector('.card.svc-whatsapp webview').clientWidth`);
  check('WhatsApp laid out at desktop width, scaled to the card', waWv && waZoom < 1 && Math.abs(waZoom - Math.max(0.4, waCardW / 1000)) < 0.05, `(zoom ${waZoom.toFixed(2)}, card ${waCardW}px)`);
  const waDark = waWv && await waWv.executeJavaScript(`({ dark: document.body.classList.contains('dark'), inv: /invert/.test(getComputedStyle(document.documentElement).filter) })`).catch(() => ({}));
  check('WhatsApp black & green via dark mode, no colour filter on media', waDark && (waDark.dark || waDark.inv), JSON.stringify(waDark));

  // Light site in a black & green card: page goes dark, pictures keep their real colours.
  const http = require('http');
  const lightSrv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<body style="background:#fff;color:#111;font:16px sans-serif"><h1>Light page</h1><p>Readable text</p><img id="red" width="80" height="80" src="data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2280%22 height=%2280%22><rect width=%2280%22 height=%2280%22 fill=%22red%22/></svg>"></body>'); });
  await new Promise((r) => lightSrv.listen(0, '127.0.0.1', r));
  const lightUrl = `http://127.0.0.1:${lightSrv.address().port}/`;
  const light = (await tool('create_card', { kind: 'browser', url: lightUrl })).added;
  await wait(1500);
  await js(`api.editCard(${JSON.stringify(light.id)}, { skin: 'terminal' })`);
  await wait(2500);
  const lightWv = allWebContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.getURL().startsWith(lightUrl));
  const lt = lightWv && await lightWv.executeJavaScript(`({ html: getComputedStyle(document.documentElement).filter, img: getComputedStyle(document.getElementById('red')).filter })`).catch(() => ({}));
  check('light site: page darkened, picture re-inverted to its real colours', lt && /invert\(1\)/.test(lt.html) && /invert\(1\)/.test(lt.img), JSON.stringify(lt));
  lightWv && lightWv.invalidate();
  await wait(500);
  const px = lightWv && await Promise.race([lightWv.capturePage().then((img) => img.toBitmap()).catch(() => null), wait(5000).then(() => null)]);
  let redSeen = false;
  const colours = new Map();
  if (px) for (let i = 0; i < px.length; i += 4) {
    const b = px[i], g = px[i + 1], r = px[i + 2];
    if (r > 170 && g < 90 && b < 90) redSeen = true;
    const k = `${r >> 5},${g >> 5},${b >> 5}`;
    colours.set(k, (colours.get(k) || 0) + 1);
  }
  const topColours = [...colours.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k.split(',').map((x) => x * 32).join('/')}:${n}`).join(' ');
  check('light site: the red picture still shows red on screen', redSeen, `(px ${px ? px.length / 4 : 0}; top colours ${topColours})`);
  await shot('11-light-site-dark.png');
  lightSrv.close();
  await js(`setInventoryOpen(false)`);
  await shot('7-classic-offices.png');

  await tool('set_theme', { theme: 'map' });
  await wait(2500);
  const pins = await js(`document.querySelectorAll('#map .pin').length`);
  const pinned = C().cards.filter((c) => c.location).length;
  check('map theme: one pin per located card', pins === pinned && pins >= 6, `(${pins} pins / ${pinned} located)`);
  const linkCount = await js(`document.querySelectorAll('#map .link').length`);
  check('map theme: office links drawn as arcs', linkCount >= 2, `(${linkCount})`);
  await js(`mapTheme.open(${JSON.stringify(office.id)}); mapTheme.open(${JSON.stringify(parisCard.id)})`);
  await wait(1200);
  const wins = await js(`[...document.querySelectorAll('#map .map-win:not(.closed)')].map(w => w.querySelector('.title').textContent)`);
  check('pins open into windows (office shows its project inside)', wins.length === 2 && (await js(`!!document.querySelector('#map .map-win.office .card.project')`)), wins.join(' | '));
  const dockChips = await js(`document.querySelectorAll('#map .dock-chip').length`);
  check('unpinned cards wait in the dock', dockChips >= 1, `(${dockChips})`);
  await shot('8-map-theme.png');
  await js(`mapTheme.close(${JSON.stringify(parisCard.id)})`);
  await wait(300);
  check('minimise back into the pin', (await js(`document.querySelectorAll('#map .map-win:not(.closed)').length`)) === 1);

  // Real mouse clicks on the office window's buttons (they used to be dead).
  const clickEl = async (sel) => {
    const r = await js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    if (!r) return false;
    win.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(r.x), y: Math.round(r.y) });
    win.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(r.x), y: Math.round(r.y), button: 'left', clickCount: 1 });
    await wait(500);
    return true;
  };
  await clickEl('#map .map-win.office > .card-h .actions button');
  check('office window: ✎ opens the editor with a real click', await js(`document.getElementById('card-dlg').open`));
  await js(`document.getElementById('card-dlg').close()`);
  await clickEl('#map .map-win.office .win-ctl button:last-child');
  check('office window: ▁ minimises with a real click', await js(`document.querySelector('#map .map-win.office').classList.contains('closed')`));

  // Quick view on hover over the office pin.
  await js(`document.querySelector('#map .pin.kind-office').dispatchEvent(new MouseEvent('mouseenter'))`);
  await wait(600);
  const qvText = await js(`(() => { const q = document.querySelector('#map .qv'); return q && !q.hidden ? q.textContent : ''; })()`);
  check('hover quick view shows the office, its project and actions', /Berlin HQ/.test(qvText) && /Launch/.test(qvText) && /Edit/.test(qvText), qvText.slice(0, 80));
  await js(`document.querySelector('#map .pin.kind-office').dispatchEvent(new MouseEvent('mouseleave'))`);

  // Embed YouTube in the bottom-right corner; it must keep running (no reload) when other things change.
  const yt = C().cards.find((c) => c.kind === 'browser' && /youtube/.test(c.url));
  await js(`mapTheme.embed(${JSON.stringify(yt.id)}, 'br')`);
  await wait(1500);
  const ytWv = () => allWebContents.getAllWebContents().find((w) => w.getType() === 'webview' && w.hostWebContents === win.webContents && /youtube|google/.test(w.getURL()));
  const before = ytWv() && ytWv().id;
  const box = await js(`(() => { const e = document.querySelector('#map .map-win[data-id="${yt.id}"]'); const m = document.getElementById('map').getBoundingClientRect(); const b = e.getBoundingClientRect(); return { right: m.right - b.right, bottom: m.bottom - b.bottom, open: !e.classList.contains('closed') }; })()`);
  check('YouTube embedded in the bottom-right corner', box.open && box.right < 20 && box.bottom < 60, JSON.stringify(box));
  await tool('set_card_location', { card_id: client.id, place: 'Osaka' }); // an unrelated change re-renders the map
  await wait(1200);
  check('embedded YouTube keeps running (not reloaded)', ytWv() && ytWv().id === before);
  await shot('9-map-embedded.png');

  // Minimise the embedded card to an icon; the icon has a quick view; state is saved.
  await js(`mapTheme.minimize(${JSON.stringify(yt.id)})`);
  await wait(800);
  check('minimised embedded card becomes a logo icon', (await js(`!!document.querySelector('#map .mini[data-id="${yt.id}"]')`)) && C().cards.find((c) => c.id === yt.id).mapWin.state === 'min');
  await js(`document.querySelector('#map .mini[data-id="${yt.id}"]').dispatchEvent(new MouseEvent('mouseenter'))`);
  await wait(600);
  check('icon quick view shows the card', /⬈ Open/.test(await js(`document.querySelector('#map .qv').textContent`)));

  // Cards follow the theme colours; true black variant.
  const projBorder = await js(`getComputedStyle(document.querySelector('.card.project')).borderTopColor`);
  check('cards use the map colours (no blue project border)', projBorder === 'rgb(22, 79, 41)', projBorder);
  await tool('set_theme', { theme: 'map-black' });
  await wait(1200);
  const blk = await js(`({ black: document.getElementById('map').classList.contains('black'), bg: getComputedStyle(document.querySelector('.card.office')).backgroundColor })`);
  check('true-black map theme', blk.black && /rgba?\(0, 0, 0/.test(blk.bg), JSON.stringify(blk));
  await js(`mapTheme.open(${JSON.stringify(office.id)})`);
  await wait(800);
  await shot('10-map-black.png');
  // Click-to-focus a country: zooms in, highlights it, lists every card pinned there.
  await js(`mapTheme.focus('France')`);
  await wait(1200);
  const foc = await js(`({ name: mapTheme.focused, panel: !document.querySelector('.focus-panel').hidden, rows: [...document.querySelectorAll('.focus-panel .fp-row .fp-name')].map((n) => n.textContent), k: d3.zoomTransform(document.querySelector('.map-svg')).k, hl: document.querySelectorAll('.country.focus').length })`);
  check('map: clicking a country zooms in and lists its pinned cards', foc.name === 'France' && foc.panel && foc.k > 2 && foc.hl === 1 && foc.rows.some((r) => /Paris/.test(r)), JSON.stringify(foc));
  await shot('11-map-focus.png');
  await js(`mapTheme.unfocus()`);
  await wait(700);
  check('map: back to the world view', (await js(`mapTheme.focused === null && document.querySelector('.focus-panel').hidden`)));
  await tool('set_theme', { theme: 'classic' });
  await wait(800);
  check('back to classic grid', (await js(`!document.getElementById('grid').hidden && document.getElementById('map').hidden`)));

  // the assistant without a key explains what to do (no paid call in tests)
  let noKey = '';
  try { await js(`api.aiSend('add bitcoin')`); } catch (e) { noKey = e.message; }
  check('assistant without a login asks to sign in', /Sign in/.test(noKey), noKey.slice(0, 80));

  // AI settings: "Sign in with …" list, Claude first, five services.
  await js(`document.getElementById('ai-gear').click()`);
  await wait(800);
  const logins = await js(`[...document.querySelectorAll('#ai-logins .ai-login b')].map((b) => b.firstChild.textContent)`);
  check('AI settings list five sign-in services, Claude first', logins.length === 5 && /Claude/.test(logins[0]), JSON.stringify(logins));
  await shot('12-ai-signin.png');
  // "Sign in" opens the service's own page in an app window with the guide bar; closing it cancels.
  const { BrowserWindow: BW } = require('electron');
  const loginP = js(`api.aiLogin('openrouter')`);
  await wait(7000);
  const lw = BW.getAllWindows().find((w) => /^Sign in with/.test(w.getTitle()) || /openrouter\.ai/.test(w.webContents.getURL()));
  const lInfo = lw ? { url: lw.webContents.getURL(), guide: await lw.webContents.executeJavaScript(`(document.getElementById('__ld_guide') || {}).textContent || ''`).catch(() => '') } : null;
  if (lw) { try { lw.webContents.capturePage().then((im) => fs.writeFileSync(path.join(outDir, '13-ai-login-window.png'), im.toPNG())).catch(() => {}); } catch {} await wait(800); lw.close(); }
  const lRes = await loginP.catch((e) => ({ err: e.message }));
  check('AI sign-in window opens the service page with the guide; closing cancels', lInfo && /openrouter\.ai/.test(lInfo.url) && /Authorize/.test(lInfo.guide) && lRes && lRes.cancelled, JSON.stringify({ lInfo, lRes }));
  await js(`document.getElementById('ai-dlg').close()`);

  // Fuel prices + public holidays (suggested in Saved) for a country.
  const ro = { lat: 46, lon: 25, place: 'Romania', short: 'Romania', country: 'RO' };
  const sugg = await js(`(document.getElementById('btn-inventory') || document.querySelector('[data-open="inventory"]')) ? 1 : 0`);
  await js(`api.place({ type: 'preset', presetId: 'fuel-prices', fieldIndex: 0, params: ${JSON.stringify(ro)} })`);
  await js(`api.place({ type: 'preset', presetId: 'holidays-next', fieldIndex: 0, params: ${JSON.stringify(ro)} })`);
  await wait(9000);
  const fuelSrc = C().sources.find((x) => x.presetId === 'fuel-prices');
  const holSrc = C().sources.find((x) => x.presetId === 'holidays-next');
  const vals = await js(`[...document.querySelectorAll('.card')].filter((c) => /Petrol per litre|Next holiday/.test(c.textContent)).map((c) => (c.querySelector('.val') || {}).textContent)`);
  check('fuel price + holiday cards load for Romania', fuelSrc && holSrc && /RO/.test(fuelSrc.name) && vals.length >= 2 && vals.every((v) => v && v !== '—'), JSON.stringify({ vals, sugg }));

  // 12) admin cards: terminal, server + device (SSH), general browser ------------------------
  const termId = await js(`api.createCard('terminal', { shell: 'powershell' })`);
  await wait(6000);
  await js(`api.termWrite(${JSON.stringify(termId)}, 'Write-Output ("term-" + (40+2))' + String.fromCharCode(13))`);
  await wait(3000);
  const termText = await js(`(() => { const v = termViews.get(${JSON.stringify(termId)}); if (!v) return ''; const b = v.term.buffer.active; let t = ''; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + String.fromCharCode(10); return t; })()`);
  check('PowerShell terminal card runs commands', /PS [A-Z]:/.test(termText) && /term-42/.test(termText), JSON.stringify(termText.slice(-200)));
  const srvId = await js(`api.createCard('server', { title: 'Rack A' })`);
  const devId = await js(`api.createCard('device', { title: 'Local test', host: '127.0.0.1', port: 1, user: 'admin', parentId: ${JSON.stringify(srvId)} })`);
  await wait(4500);
  const dev = C().cards.find((c) => c.id === devId);
  const devState = await js(`(() => { const c = cards.get(${JSON.stringify(devId)}); return { up: c.up, inServer: !!c.el.closest('.card.server') }; })()`);
  check('device card sits in the server and checks reachability', dev.parent === srvId && devState.inServer && devState.up === false, JSON.stringify(devState));
  await js(`cards.get(${JSON.stringify(devId)}).toggleSsh(true)`);
  await wait(6000);
  const sshText = await js(`(() => { const v = termViews.get(${JSON.stringify(devId)}); if (!v) return 'no view'; const b = v.term.buffer.active; let t = ''; for (let i = 0; i < b.length; i++) t += b.getLine(i).translateToString(true) + String.fromCharCode(10); return t; })()`);
  check('device SSH opens a session with OpenSSH', /ssh|refused|port 1/i.test(sshText), JSON.stringify(sshText.trim().slice(-160)));
  await shot('14-admin-cards.png');
  const webId = await js(`api.createCard('web', {})`);
  await wait(2500);
  const web = await js(`(() => { const c = cards.get(${JSON.stringify(webId)}); return { addr: !!c.el.querySelector('.addr input'), url: c.addr && c.addr.value }; })()`);
  check('general browser card has an address bar', web.addr && /google/.test(web.url), JSON.stringify(web));
  for (const id of [termId, devId, srvId, webId]) await js(`api.removeCard(${JSON.stringify(id)})`);

  // 11) small window --------------------------------------------------------------------------
  win.setContentSize(900, 600);
  await wait(1500);
  await shot('6-dashboard-small.png');

  check('no renderer errors', errors.length === 0, JSON.stringify(errors.slice(0, 5)));
  log(failures ? `${failures} FAILED` : 'ALL PASSED', '→', outDir);
  app.exit(failures ? 1 : 0);
};
