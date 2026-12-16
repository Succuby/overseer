// Diagnostic (SMOKE_TEST=yt): loads a dashboard layout (YT_DASH, a copy) and measures YouTube
// playback in its browser card: buffer ahead, stalls, dropped frames, plus app CPU / memory.
const fs = require('fs');
const { webContents: allWc, session } = require('electron');

module.exports = async function ytCheck({ app, dash }) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (...a) => console.log('[yt]', ...a);
  const secs = +(process.env.YT_SECS || 70);
  if (process.env.YT_DASH) {
    const cfg = JSON.parse(fs.readFileSync(process.env.YT_DASH, 'utf8'));
    Object.assign(dash.config, { cards: cfg.cards, sources: cfg.sources, theme: cfg.theme, mapView: cfg.mapView });
    dash.syncRunning();
    dash.changed();
  }
  await wait(8000);
  const yt = () => allWc.getAllWebContents().find((w) => w.getType() === 'webview' && /youtube\.com/.test(w.getURL()));
  let wc = yt();
  if (!wc) { log('no YouTube card'); app.exit(1); return; }
  await session.fromPartition('persist:browser-card').cookies.set({ url: 'https://www.youtube.com', name: 'SOCS', value: 'CAI', domain: '.youtube.com', secure: true, expirationDate: Date.now() / 1000 + 86400 * 30 });
  await wc.loadURL(process.env.YT_URL || 'https://www.youtube.com/watch?v=aqz-KE-bpKQ').catch(() => {});
  const t0 = Date.now();
  let lastCpu = null;
  while (Date.now() - t0 < secs * 1000) {
    await wait(3000);
    wc = yt() || wc;
    const s = await wc.executeJavaScript(`(() => {
      const v = document.querySelector('video'); if (!v) return null;
      if (!window.__hook) { window.__hook = 1; window.__pauses = []; const op = HTMLMediaElement.prototype.pause; HTMLMediaElement.prototype.pause = function () { window.__pauses.push((new Error().stack || '').split(String.fromCharCode(10)).slice(5, 24).map((x) => { x = x.trim(); const k = x.indexOf(' ('); return x.slice(3, k > 0 ? k : 60) + ':' + x.split(':').slice(-2, -1)[0]; }).join(' | ')); return op.call(this); }; v.addEventListener('pause', () => window.__pauses.push('pause-event vis=' + document.visibilityState + ' focus=' + document.hasFocus())); }
      const P = document.getElementById('movie_player'); try { if (P.getPlayerState() !== 1 && P.getPlayerState() !== 3) { P.mute(); P.playVideo(); } } catch (e) {}
      if (window.__w == null) { window.__w = 0; v.addEventListener('waiting', () => window.__w++); }
      let ahead = 0; for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) >= v.currentTime) ahead = v.buffered.end(i) - v.currentTime;
      const q = v.getVideoPlaybackQuality(); let codec = '';
      try { const st = document.getElementById('movie_player').getStatsForNerds(); codec = (st.codecs || '').split(' ')[0] + ' ' + (st.resolution || '').split(' / ')[0]; } catch (e) {}
      let ps = ''; try { ps = document.getElementById('movie_player').getPlayerState(); } catch (e) {} const dlg = [...document.querySelectorAll('ytd-popup-container *[role=dialog], tp-yt-paper-dialog, ytd-enforcement-message-view-model, .ytp-pause-overlay, yt-mealbar-promo-renderer, ytd-mealbar-promo-renderer, #consent-bump, ytd-consent-bump-v2-lightbox')].filter((d) => d.offsetParent).map((d) => d.tagName + ':' + (d.innerText || '').slice(0, 160).replace(/\s+/g, ' ')); return { vw: innerWidth + 'x' + innerHeight, dlg, pauses: (window.__pauses || []).splice(0, 1), ad: !!document.querySelector('.ad-showing'), ps, rate: v.playbackRate, rs: v.readyState, t: +v.currentTime.toFixed(1), ahead: +ahead.toFixed(1), waits: window.__w, drop: q.droppedVideoFrames + '/' + q.totalVideoFrames, vis: document.visibilityState, w: v.clientWidth, codec };
    })()`, true).catch((e) => ({ err: e.message }));
    const m = app.getAppMetrics();
    const mem = Math.round(m.reduce((a, x) => a + x.memory.workingSetSize, 0) / 1024);
    const cpu = Math.round(m.reduce((a, x) => a + x.cpu.percentCPUUsage, 0));
    const ytProc = m.find((x) => x.pid === wc.getOSProcessId());
    log(`${Math.round((Date.now() - t0) / 1000)}s`, JSON.stringify(s), `app: ${m.length} procs ${mem} MB cpu ${cpu}% | yt proc cpu ${ytProc ? Math.round(ytProc.cpu.percentCPUUsage) : '?'}%`);
    lastCpu = cpu;
  }
  const m = app.getAppMetrics().sort((a, b) => b.memory.workingSetSize - a.memory.workingSetSize).slice(0, 8);
  for (const x of m) {
    const w = allWc.getAllWebContents().find((c) => { try { return c.getOSProcessId() === x.pid; } catch { return false; } });
    log('proc', x.type, Math.round(x.memory.workingSetSize / 1024), 'MB', Math.round(x.cpu.percentCPUUsage) + '%', w ? w.getURL().slice(0, 60) : '');
  }
  app.exit(0);
};
