// npm run prescan → scans every site in data/sites.json with the automatic scanner and
// writes data/site-scans.json, shipped so the Sites tab has ready-made cards from the start.
// (Users can rescan any site; their own results are kept separately and win.)
//   PRESCAN_ONLY=N      scan only the first N sites
//   PRESCAN_MATCH=re    scan only sites whose name matches, merging into the existing file
module.exports = async function prescan({ app, scanSite, SITES, out }) {
  const fs = require('fs');
  const match = process.env.PRESCAN_MATCH ? new RegExp(process.env.PRESCAN_MATCH, 'i') : null;
  const results = match ? (() => { try { return JSON.parse(fs.readFileSync(out, 'utf8')); } catch { return {}; } })() : {};
  const list = SITES.filter((s) => !match || match.test(s.name)).slice(0, process.env.PRESCAN_ONLY ? Number(process.env.PRESCAN_ONLY) : undefined);
  let ok = 0;
  for (const [i, s] of list.entries()) {
    const t0 = Date.now();
    try {
      const r = await Promise.race([scanSite(s.url, { observeMs: 8000 }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 60000))]);
      const n = r.dom.length + r.api.length;
      if (n) { results[s.url] = r; ok += 1; } else if (match) delete results[s.url];
      const best = r.dom.slice(0, 3).map((d) => `${d.live ? '●' : ''}${(d.label || d.text).slice(0, 24)}=${d.text.slice(0, 20)}`).join(' | ');
      console.log(`[prescan] ${i + 1}/${list.length} ${s.name}: ${r.dom.length} page, ${r.api.length} feeds${r.blocked ? ' (blocked)' : ''} (${Math.round((Date.now() - t0) / 1000)} s) ${best}`);
    } catch (err) {
      console.log(`[prescan] ${i + 1}/${list.length} ${s.name}: FAILED ${err.message}`);
    }
  }
  fs.writeFileSync(out, JSON.stringify(results));
  console.log(`[prescan] DONE ${ok}/${list.length} sites gave suggestions → ${out}`);
  app.exit(0);
};
