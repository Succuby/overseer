// Copies browser libraries next to the renderer (short paths, no node_modules lookups at runtime).
const fs = require('fs');
const path = require('path');

const files = [
  ['lightweight-charts/dist/lightweight-charts.standalone.production.js', 'lightweight-charts.js'],
  ['d3/dist/d3.min.js', 'd3.min.js'],
  ['topojson-client/dist/topojson-client.min.js', 'topojson-client.min.js'],
  ['@xterm/xterm/lib/xterm.js', 'xterm.js'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.js', 'xterm-fit.js'],
];
const outDir = path.join(__dirname, '..', 'renderer', 'vendor');
fs.mkdirSync(outDir, { recursive: true });
for (const [from, to] of files) {
  fs.copyFileSync(path.join(__dirname, '..', 'node_modules', from),path.join(outDir, to));
  console.log('vendored', to);
}

// World map shapes (Natural Earth via world-atlas, public domain) as a script: page fetch() of file:// is blocked.
fs.writeFileSync(path.join(outDir, 'world-50m.js'), 'window.WORLD_TOPO = ' + fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'world-atlas', 'countries-50m.json'), 'utf8') + ';');
console.log('vendored world-50m.js');
