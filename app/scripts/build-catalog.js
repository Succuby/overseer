// node scripts/build-catalog.js [README.md]  → data/public-apis.json
// Without an argument the README is downloaded from GitHub.
const fs = require('fs');
const path = require('path');
const { parseCatalog, README_URL } = require('../catalog');

(async () => {
  const md = process.argv[2]
    ? fs.readFileSync(process.argv[2], 'utf8')
    : await (await fetch(README_URL)).text();
  const apis = parseCatalog(md);
  const out = { source: 'https://github.com/public-apis/public-apis (MIT)', fetched: new Date().toISOString().slice(0, 10), apis };
  fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'public-apis.json'), JSON.stringify(out));
  const cats = new Set(apis.map((a) => a.category));
  console.log(`${apis.length} APIs in ${cats.size} categories, ${apis.filter((a) => !a.auth).length} need no key`);
})();
