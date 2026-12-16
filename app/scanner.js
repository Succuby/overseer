// Automatic site scanner (the default template for any website, no AI).
// Opens the site in a hidden window, watches it for a few seconds and ranks:
//   • page elements: prominent numbers/text, and above all values that change live
//   • network feeds: JSON endpoints the page fetches, ranked by how often it polls them
//     ("most traffic"), with their best fields picked by autocheck.scoreLeaves
const { BrowserWindow } = require('electron');
const { scoreLeaves, fieldName } = require('./autocheck');

const OBSERVE_JS = `(() => {
  if (window.__ldChanges) return true;
  window.__ldChanges = new Map();
  new MutationObserver((ms) => {
    for (const m of ms) {
      let el = m.type === 'characterData' ? m.target.parentElement : m.target;
      for (let d = 0; el && el.nodeType === 1 && d < 3; el = el.parentElement, d++) {
        window.__ldChanges.set(el, (window.__ldChanges.get(el) || 0) + 1);
      }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  return true;
})()`;

const COLLECT_JS = `(() => {
  const uniq = (s) => { try { return document.querySelectorAll(s).length === 1; } catch (e) { return false; } };
  const textOf = (el) => ((el && (el.innerText || el.textContent)) || '').trim().replace(/\\s+/g, ' ');
  const cssPath = (el) => {
    if (el.id && uniq('#' + CSS.escape(el.id))) return '#' + CSS.escape(el.id);
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node !== el && node.id && uniq('#' + CSS.escape(node.id))) { parts.unshift('#' + CSS.escape(node.id)); const s = parts.join(' > '); if (uniq(s)) return s; break; }
      let part = node.tagName.toLowerCase();
      const stable = [...node.classList].filter((c) => /^[A-Za-z][\\w-]{1,40}$/.test(c) && !/\\d{3,}/.test(c)).slice(0, 2);
      if (stable.length) part += stable.map((c) => '.' + CSS.escape(c)).join('');
      const parent = node.parentElement;
      if (parent) { const same = [...parent.children].filter((c) => c.tagName === node.tagName); if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')'; }
      parts.unshift(part);
      const s = parts.join(' > ');
      if (uniq(s)) return s;
      node = parent;
    }
    return parts.join(' > ');
  };
  const numericText = (t) => /\\d/.test(t) && t.replace(/[\\d\\s.,%$€£¥₿+\\-−:()\\/kKmMbB]/g, '').length <= 5;
  const label = (el) => {
    const a = el.getAttribute('aria-label') || el.getAttribute('title');
    if (a && a.length <= 40) return a;
    let node = el;
    for (let depth = 0; node && depth < 3; depth++, node = node.parentElement) {
      let sib = node.previousElementSibling;
      for (let i = 0; sib && i < 3; i++, sib = sib.previousElementSibling) {
        const t = textOf(sib);
        if (t && t.length <= 40 && !numericText(t)) return t;
      }
    }
    return '';
  };
  const changes = window.__ldChanges || new Map();
  const vh = innerHeight;
  // Error pages, bot checks and consent walls are not the site's data.
  const blocked = /^(404|403|401|500|502|503)\\b|not found|just a moment|security verification|attention required|access denied|before you continue|are you a robot|verify you are human/i;
  if (blocked.test(document.title) || blocked.test(textOf(document.querySelector('h1')))) return { title: document.title, blocked: true, dom: [] };
  const cands = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (el.children.length > 3) continue;
    if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|PATH|IMG|INPUT|TEXTAREA|SELECT|OPTION|BUTTON|IFRAME|CANVAS|VIDEO)$/.test(el.tagName)) continue;
    const text = textOf(el);
    if (!text || text.length > 140) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own && !(el.children.length <= 2 && text.length <= 30)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.bottom < 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    const bad = el.closest('nav, footer, aside, [role=navigation], [role=menu], [role=dialog], [role=alertdialog], [aria-modal=true], [aria-hidden=true], [class*=cookie], [id*=cookie], [class*=consent], [id*=consent], [class*=gdpr], [id*=onetrust], [class*=onetrust], [id*=didomi], [id^=sp_message], [class*=advert], [class*=-ad-], [id^=ad-], [class*=sponsor]');
    if (bad && bad !== document.body && bad !== document.documentElement) continue;
    // Consent popups and overlays are fixed-position boxes; data is not (sticky headers are short).
    let overlay = false;
    for (let a = el, d = 0; a && a !== document.body && d < 10; a = a.parentElement, d++) {
      const p = getComputedStyle(a).position;
      if ((p === 'fixed' || p === 'sticky') && a.getBoundingClientRect().height > 140) { overlay = true; break; }
    }
    if (overlay) continue;
    const numeric = numericText(text);
    const fs = parseFloat(cs.fontSize) || 12;
    const fw = parseInt(cs.fontWeight, 10) || 400;
    const ch = changes.get(el) || 0;
    // Live-changing numbers are the strongest signal; changing text (tickers, buttons) much less.
    let score = fs * (fw >= 600 ? 1.3 : 1) + (numeric ? 25 : 0) + Math.min(ch, 20) * (numeric ? 10 : 2) + (r.top < vh ? 15 : 0) - (r.top > vh * 3 ? 25 : 0);
    if (el.children.length) score -= 8; // prefer the innermost element
    if (/\\b(buy|sell|trade|view|more|see all|read|watch|play|open|get|join|learn)\\b/i.test(text)) score -= 35;
    if (/^\\d{1,2}$/.test(text)) score -= 18;
    if (/^(#?\\d{1,3}\\.?|\\d{1,3}\\.)$/.test(text)) score -= 40; // list positions: "1." "#2"
    if (!numeric && text.length > 80) score -= 12; // long texts only when they stand out (headlines)
    if (/partners|we value|we care|your choices|manage (options|settings)|keyboard shortcuts|skip to|^register$|^live ?\\d|\\d\\d:\\d\\d \\/ \\d\\d:\\d\\d/i.test(text)) score -= 60;
    if (/^(19|20)\\d{2}$/.test(text)) score -= 25;
    if (/^\\d{1,2}:\\d{2}/.test(text)) score -= 10;
    if (/©|cookie|privacy|terms|sign ?in|log ?in|sign ?up|subscribe|menu|search|download|accept/i.test(text)) score -= 40;
    if (!numeric && text.length < 3) score -= 20;
    cands.push({ el, text, score, numeric, ch });
  }
  cands.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of cands) {
    if (picked.some((p) => p.el.contains(c.el) || c.el.contains(p.el))) continue;
    picked.push(c);
    if (picked.length >= 14) break;
  }
  return {
    title: document.title,
    dom: picked.map((c) => ({
      selector: cssPath(c.el), text: c.text, label: label(c.el), score: Math.round(c.score), live: c.ch > 0,
      type: c.numeric ? 'chart' : 'text',
    })),
  };
})()`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Runs script in a page's main frame right away. (webContents.executeJavaScript waits until the
// page has fully finished loading, which busy sites never do.)
const runNow = (wc, code) => (wc.isDestroyed() ? Promise.reject(new Error('page closed')) : (wc.mainFrame || wc).executeJavaScript(code, true));

const withT = (p, ms) => Promise.race([p, wait(ms)]);

async function scanSite(url,{ onProgress = () => {}, observeMs = 9000 } = {}) {
  const win = new BrowserWindow({
    show: false, width: 1366, height: 900,
    webPreferences: { partition: 'persist:scanner', backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const feeds = new Map(); // origin+path -> { url, count, body, reqIds }
  const reqToKey = new Map();
  const dbg = (m) => { if (process.env.SCAN_DEBUG) console.log(`[scan] ${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`); };
  const t0 = Date.now();
  try {
    wc.debugger.attach('1.3');
    // Never block on the protocol: on a blank page it may not answer until something loads.
    withT(wc.debugger.sendCommand('Network.enable'), 5000).then(() => dbg('network capture on'));
    wc.debugger.on('message', async (_e, method, params) => {
      try {
        if (method === 'Network.responseReceived') {
          const r = params.response;
          if (!/json/i.test(r.mimeType || '') || !['XHR', 'Fetch'].includes(params.type)) return;
          const u = new URL(r.url);
          const key = u.origin + u.pathname;
          const f = feeds.get(key) || { url: r.url, count: 0, body: null };
          f.count += 1;
          f.url = r.url;
          feeds.set(key, f);
          reqToKey.set(params.requestId, key);
        } else if (method === 'Network.loadingFinished' && reqToKey.has(params.requestId)) {
          const key = reqToKey.get(params.requestId);
          const res = await wc.debugger.sendCommand('Network.getResponseBody', { requestId: params.requestId });
          const text = res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body;
          if (text.length < 2_000_000) { try { feeds.get(key).body = JSON.parse(text); } catch { /* not JSON */ } }
        }
      } catch { /* request gone */ }
    });
  } catch { /* debugger unavailable: DOM-only scan */ }

  try {
    onProgress('Loading the site…');
    await withT(wc.loadURL(url).catch(() => {}), 20000);
    dbg('loaded (or 20 s passed)');
    await wait(2500);
    await withT(runNow(wc, OBSERVE_JS).catch(() => {}), 5000);
    dbg('watching');
    onProgress('Watching for live values and data feeds…');
    await wait(observeMs);
    const dom = (await withT(runNow(wc, COLLECT_JS).catch(() => null), 10000)) || { title: '', dom: [] };
    dbg(`collected ${dom.dom.length} page values, ${feeds.size} feeds`);

    const host = new URL(url).hostname.split('.').slice(-2).join('.');
    const api = [...feeds.entries()]
      .filter(([, f]) => f.body && typeof f.body === 'object')
      .filter(([k]) => { try { return new URL(k).hostname.endsWith(host); } catch { return false; } }) // first-party feeds only
      .map(([key, f]) => {
        const leaves = scoreLeaves(f.body, 4);
        const best = leaves.reduce((a, l) => a + l.score, 0);
        return { endpoint: f.url, key, count: f.count, score: best + Math.min(f.count, 10) * 15, fields: leaves.map((l) => ({ name: fieldName(l.path, 'Value'), path: l.path, type: l.type, sample: String(l.value).slice(0, 60) })) };
      })
      .filter((a) => a.fields.length)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4);

    return { url, title: dom.title || url, scannedAt: new Date().toISOString(), blocked: !!dom.blocked, dom: dom.dom || [], api: dom.blocked ? [] : api };
  } finally {
    try { wc.debugger.detach(); } catch { /* ignore */ }
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { scanSite };
