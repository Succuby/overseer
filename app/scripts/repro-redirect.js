// Loaded by main.js when SMOKE_TEST=repro (with SMOKE_AUTH_HOST=127.0.0.1).
// Recreates the sign-in hand-off locally: a "sign-in" page on 127.0.0.1 posts a password form,
// the server answers with redirects that leave the sign-in host (like Google → YouTube after
// the password step). Reports whether the app survives and which identity each page saw.
const http = require('http');
const { webContents: all } = require('electron');

module.exports = async function repro({ app, mainWin }) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[repro]', ...a);
  const seen = [];
  const server = http.createServer((req, res) => {
    const host = req.headers.host.split(':')[0];
    seen.push(`${req.method} ${host}${req.url} ua=${/Firefox/.test(req.headers['user-agent']) ? 'firefox' : 'chrome'}`);
    const port = server.address().port;
    if (req.url.startsWith('/signin')) {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<form method="post" action="/password"><input name="p" value="x"><button id="go">Next</button></form>
        <script>document.title = navigator.userAgent.includes('Firefox') ? 'page-firefox' : 'page-chrome';</script>`);
    } else if (req.url.startsWith('/password')) {
      res.writeHead(302, { location: `http://127.0.0.1:${port}/checkcookie` }); res.end();
    } else if (req.url.startsWith('/checkcookie')) {
      res.writeHead(302, { location: `http://localhost:${port}/youtube-signin?auth=one-time-token` }); res.end(); // leaves sign-in host
    } else if (req.url.startsWith('/youtube-signin')) {
      res.writeHead(302, { location: `http://localhost:${port}/home` }); res.end();
    } else {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<h1>home</h1><script>document.title = navigator.userAgent.includes("Firefox") ? "home-firefox" : "home-chrome";</script>');
    }
  });
  if (process.env.SMOKE_GOOGLE_LOOP) {
    await new Promise((r) => (mainWin.webContents.isLoading() ? mainWin.webContents.once('did-finish-load', r) : r()));
    await wait(2500);
    const g = all.getAllWebContents().find((w) => w.getType() === 'webview');
    for (let i = 0; i < 6; i++) {
      g.loadURL('https://accounts.google.com/ServiceLogin?service=youtube').catch(() => {});
      await new Promise((r) => g.once('did-stop-loading', r));
      for (const delay of [0, 1500]) {
        await wait(delay);
        const s = await g.executeJavaScript(`navigator.userAgent.includes('Firefox') + '/' + typeof navigator.userAgentData + ' ' + location.pathname`).catch((e) => 'ERR ' + e.message);
        log(`load ${i + 1} +${delay}ms:`, s);
      }
    }
    app.exit(0);
    return;
  }
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // also answer on "localhost" (same socket family on Windows may differ, so listen on both)
  const port = server.address().port;

  await new Promise((r) => (mainWin.webContents.isLoading() ? mainWin.webContents.once('did-finish-load', r) : r()));
  await wait(2500);
  const wv = all.getAllWebContents().find((w) => w.getType() === 'webview');
  wv.on('did-navigate', (_e, url) => log('navigated', url));
  for (let i = 0; i < 3; i++) {
    log('round', i + 1);
    wv.loadURL(`http://127.0.0.1:${port}/signin`).catch(() => {});
    await wait(2000);
    log('  sign-in page title:', wv.getTitle());
    await wv.executeJavaScript(`document.getElementById('go').click()`).catch((e) => log('click failed', e.message));
    await wait(3000);
    log('  after password, title:', wv.getTitle(), 'url:', wv.getURL());
  }
  seen.forEach((s) => log('  server saw', s));
  log('SURVIVED');
  app.exit(0);
};
