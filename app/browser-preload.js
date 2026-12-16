// Runs in browser cards (webview), before the page's own scripts.
// On Google's sign-in page only, make the page's scripts see Firefox, matching the
// Firefox user agent that main.js puts on every request to that host.
// (The card's real user agent is never changed mid-navigation; that crashed the app.)
const { ipcRenderer, webFrame } = require('electron');

if (/^https?:$/.test(location.protocol)) {
  const id = ipcRenderer.sendSync('browser:identity');
  if (id && location.hostname === id.authHost) {
    const ua = JSON.stringify(id.ua);
    webFrame.executeJavaScript(`(() => {
      const def = (name, value) => {
        try { Object.defineProperty(Navigator.prototype, name, { get: () => value, configurable: true }); } catch (e) {}
      };
      const ua = ${ua};
      def('userAgent', ua);
      def('appVersion', '5.0 (Windows)');
      def('platform', 'Win32');
      def('vendor', '');
      def('productSub', '20100101');
      def('oscpu', 'Windows NT 10.0; Win64; x64');
      def('userAgentData', undefined);
      try { delete window.chrome; } catch (e) {}
    })();`);
  }
}

// YouTube: prefer VP9 (hardware-decoded on almost every PC) over AV1, which many PCs decode in
// software; with the dashboard busy that makes the player stall and re-buffer even at 360p.
if (/(^|\.)youtube\.com$/.test(location.hostname) || /(^|\.)youtube-nocookie\.com$/.test(location.hostname)) {
  webFrame.executeJavaScript(`(() => {
    const noAv1 = (t) => /av01/i.test(String(t || ''));
    try {
      const MS = window.MediaSource;
      if (MS && MS.isTypeSupported && MS.isTypeSupported('video/webm; codecs="vp9"')) {
        const orig = MS.isTypeSupported.bind(MS);
        MS.isTypeSupported = (t) => (noAv1(t) ? false : orig(t));
        if (window.ManagedMediaSource && window.ManagedMediaSource.isTypeSupported) {
          const o2 = window.ManagedMediaSource.isTypeSupported.bind(window.ManagedMediaSource);
          window.ManagedMediaSource.isTypeSupported = (t) => (noAv1(t) ? false : o2(t));
        }
        const cpt = HTMLMediaElement.prototype.canPlayType;
        HTMLMediaElement.prototype.canPlayType = function (t) { return noAv1(t) ? '' : cpt.call(this, t); };
        if (navigator.mediaCapabilities && navigator.mediaCapabilities.decodingInfo) {
          const di = navigator.mediaCapabilities.decodingInfo.bind(navigator.mediaCapabilities);
          navigator.mediaCapabilities.decodingInfo = (cfg) => (cfg && cfg.video && noAv1(cfg.video.contentType)
            ? Promise.resolve({ supported: false, smooth: false, powerEfficient: false }) : di(cfg));
        }
      }
    } catch (e) {}
  })();`);
}
