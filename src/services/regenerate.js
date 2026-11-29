// Rebuilds the static SEO pages (web-app prerender) after data changes, so search engines and AI
// crawlers see new products right away. Debounced; does nothing if the prerender isn't installed.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SCRIPT = process.env.PRERENDER_SCRIPT || path.resolve(process.cwd(), '../web-app/prerender/scripts/prerender.mjs');
const DIST = process.env.WEB_DIST_DIR || path.resolve(process.cwd(), '../web-app/dist');
const DELAY = Number(process.env.PRERENDER_DELAY_MS || 15000);

let timer = null;
let running = false;
let again = false;

function run() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  const child = spawn(process.execPath, [SCRIPT], {
    cwd: path.dirname(SCRIPT),
    env: { ...process.env, API_URL: `http://127.0.0.1:${process.env.PORT || 5000}`, DIST },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('close', (code) => {
    console.log(`[prerender] exit=${code} ${out.trim().slice(-300)}`);
    running = false;
    if (again) {
      again = false;
      schedule();
    }
  });
}

function schedule() {
  if (process.env.NODE_ENV === 'test' || !fs.existsSync(SCRIPT)) return;
  clearTimeout(timer);
  timer = setTimeout(run, DELAY);
  if (timer.unref) timer.unref();
}

module.exports = { scheduleRegenerate: schedule };
