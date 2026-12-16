// Parses the public-apis/public-apis README into a flat catalog.
// Used at build time (scripts/build-catalog.js) and by "Update catalog" in the app.

const README_URL = 'https://raw.githubusercontent.com/public-apis/public-apis/master/README.md';

function clean(s) {
  return String(s || '').replace(/`/g, '').replace(/\\\|/g, '|').trim();
}

function parseCatalog(markdown) {
  const out = [];
  let category = null;
  let inTable = false;
  for (const raw of String(markdown).split(/\r?\n/)) {
    const line = raw.trim();
    const h = line.match(/^###\s+(.+)$/);
    if (h) { category = h[1].trim(); inTable = false; continue; }
    if (!category) continue;
    if (/^\|?\s*API\s*\|\s*Description\s*\|\s*Auth\s*\|/i.test(line)) { inTable = true; continue; }
    if (!inTable || /^\|?\s*:?-{2,}/.test(line)) continue;
    const m = line.match(/^\|\s*\[(.+?)\]\((\S+?)\)\s*\|(.*)\|\s*$/);
    if (!m) { if (line && !line.startsWith('|')) inTable = false; continue; }
    const cols = m[3].split(/(?<!\\)\|/).map(clean);
    if (cols.length < 4) continue;
    const [description, auth, https, cors] = cols;
    out.push({
      name: clean(m[1]),
      url: m[2],
      description,
      auth: /^no$/i.test(auth) || !auth ? '' : auth,
      https: /^yes$/i.test(https),
      cors: (cors || '').toLowerCase(),
      category,
    });
  }
  return out;
}

module.exports = { parseCatalog, README_URL };
