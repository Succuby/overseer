// npm run smoke        → end-to-end test against test/ticker.html and live APIs
// npm run repro:signin → local sign-in → password → redirect hand-off (the old crash path)
const { spawn } = require('child_process');
const electron = require('electron');
const path = require('path');

const repro = process.argv.includes('--repro');
const prescan = process.argv.includes('--prescan');
const radio = process.argv.includes('--radio');
const child = spawn(electron, [path.join(__dirname, '..')], {
  stdio: 'inherit',
  env: {
    ...process.env,
    SMOKE_TEST: prescan ? 'scanall' : repro ? 'repro' : radio ? 'radio' : '1',
    SMOKE_SHOW: process.env.SMOKE_SHOW || (repro ? '0' : '1'),
    ...(repro ? { SMOKE_AUTH_HOST: '127.0.0.1' } : {}),
  },
});
child.on('exit', (code) => {
  if (repro) console.log(code === 0 ? 'sign-in hand-off: app survived' : `sign-in hand-off: app CRASHED (exit ${code})`);
  process.exit(code ?? 0);
});
