// Runs in the "Sign in with …" window for the AI services.
// 1. On Google's sign-in page, presents the page as Firefox (same as browser cards), so
//    "Continue with Google" works inside the app.
// 2. Shows a small guide bar and watches the visible page (text and input boxes) for the API key
//    the service shows after "Create key". main.js checks the key and stores it encrypted.
//    Nothing else on the page is read or sent anywhere.
const { ipcRenderer, webFrame } = require('electron');

if (/^https?:$/.test(location.protocol)) {
  const id = ipcRenderer.sendSync('browser:identity');
  if (id && location.hostname === id.authHost) {
    webFrame.executeJavaScript(`(() => {
      const def = (n, v) => { try { Object.defineProperty(Navigator.prototype, n, { get: () => v, configurable: true }); } catch (e) {} };
      def('userAgent', ${JSON.stringify(id.ua)}); def('appVersion', '5.0 (Windows)'); def('platform', 'Win32'); def('vendor', '');
      def('productSub', '20100101'); def('oscpu', 'Windows NT 10.0; Win64; x64'); def('userAgentData', undefined);
      try { delete window.chrome; } catch (e) {}
    })();`);
  }
}

const info = ipcRenderer.sendSync('ai-login:info') || {};
const keyRe = info.keyRe ? new RegExp(info.keyRe, 'g') : null;
const sent = new Set();

function scan() {
  if (!keyRe || !document.body) return;
  const texts = [document.body.innerText || ''];
  for (const inp of document.querySelectorAll('input, textarea')) if (inp.value) texts.push(inp.value);
  for (const t of texts) {
    for (const m of t.match(keyRe) || []) {
      if (sent.has(m)) continue;
      sent.add(m);
      ipcRenderer.send('ai-login:found', m);
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  if (!info.label || window.top !== window) return;
  const bar = document.createElement('div');
  bar.id = '__ld_guide';
  bar.textContent = info.guide || '';
  bar.setAttribute('style', 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483647;max-width:min(680px,92vw);'
    + 'background:#04140a;color:#b9ffcb;border:1px solid #22c55e;border-radius:10px;padding:9px 14px;font:13px/1.4 Segoe UI,system-ui,sans-serif;'
    + 'box-shadow:0 8px 30px rgba(0,0,0,.45);pointer-events:none;');
  document.documentElement.appendChild(bar);
  ipcRenderer.on('ai-login:status', (_e, text) => { bar.textContent = text; });
  if (keyRe) {
    new MutationObserver(() => { clearTimeout(scan.t); scan.t = setTimeout(scan, 250); })
      .observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value'] });
    setInterval(scan, 1500);
  }
});
