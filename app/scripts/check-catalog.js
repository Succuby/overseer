// node scripts/check-catalog.js [--limit N] [--procs N]
// Checks every no-key API in data/public-apis.json and writes the ones that actually return
// usable data (with auto-picked fields) to data/auto-presets.json.
//
// Each check runs one at a time inside its own process: many parallel requests inside a single
// Node process made checks hang (5/22 found vs 8/22 one at a time), so the work is split across
// N child processes ("shards") instead.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { checkApi } = require('../autocheck');

const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : def; };
const LIMIT = arg('--limit', Infinity);
const OFFSET = arg('--offset', 0);
const MERGE = process.argv.includes('--merge');
const PROCS = arg('--procs', 10);
const SHARD = arg('--shard', -1);
const DATA = path.join(__dirname, '..', 'data');

const catalog = JSON.parse(fs.readFileSync(path.join(DATA, 'public-apis.json'), 'utf8'));
const todo = catalog.apis.filter((a) => !a.auth).slice(OFFSET, OFFSET + LIMIT);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function runShard(k, n) {
  const mine = todo.filter((_, i) => i % n === k);
  const outFile = path.join(__dirname, '..', 'data', 'auto-presets.json');
  const ready = MERGE ? (JSON.parse(fs.readFileSync(outFile, 'utf8')).ready || []) : [];
  const before = ready.length;
  for (const entry of mine) {
    let r = null;
    try { r = await Promise.race([checkApi(entry, fetch), new Promise((res) => setTimeout(() => res(null), 40000))]); } catch { r = null; }
    if (r) {
      ready.push({
        id: 'auto-' + slug(entry.name) + '-' + slug(entry.category).slice(0, 12),
        name: entry.name, category: entry.category, description: entry.description, docs: entry.url,
        url: r.url, intervalSec: 300, fields: r.fields,
      });
    }
    process.stdout.write('.');
  }
  process.stdout.write(`\nshard ${k}: ${ready.length}/${mine.length}\n`);
  process.send({ ready });
  setTimeout(() => process.exit(0), 200);
}

async function main() {
  const t0 = Date.now();
  const ready = [];
  await Promise.all(Array.from({ length: PROCS }, (_, k) => new Promise((resolve) => {
    const child = spawn(process.execPath, [__filename, '--shard', String(k), '--procs', String(PROCS), '--limit', String(LIMIT)], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    child.on('message', (m) => ready.push(...(m.ready || [])));
    child.on('exit', resolve);
  })));
  ready.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  fs.writeFileSync(path.join(DATA, 'auto-presets.json'), JSON.stringify({ checked: new Date().toISOString().slice(0, 10), total: todo.length, ready }, null, 1));
  console.log(`DONE: ${ready.length} of ${todo.length} free APIs return usable data (${Math.round((Date.now() - t0) / 1000)} s) → data/auto-presets.json`);
}

if (SHARD >= 0) runShard(SHARD, PROCS);
else main();
