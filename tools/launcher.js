// Riffinery.exe: Node.js with this small script inside (built by tools/build_release.py).
// Starts the app's server (tools/serve.js) and the VST/MIDI bridge, then opens the app in its own window.
// Closing the console window stops everything.
'use strict';
const fs = require('fs'), net = require('net'), path = require('path');
const { spawn } = require('child_process');
const { createRequire } = require('module');

const home = path.dirname(process.execPath);
const PORT = +(process.argv.find(x => /^--port=\d+$/.test(x)) || '').slice(7) || 5177, BRIDGE_PORT = 5178; // --port is for testing: VST plugins need 5177
const url = `http://localhost:${PORT}`;
const noOpen = process.argv.includes('--no-window');

const inUse = port => new Promise(ok => {
  const s = net.connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); ok(true); });
  s.once('error', () => ok(false));
});
function openApp() {
  if (noOpen) return;
  const env = process.env;
  const browser = [
    [env.ProgramFiles, 'Google\\Chrome\\Application\\chrome.exe'], [env['ProgramFiles(x86)'], 'Google\\Chrome\\Application\\chrome.exe'],
    [env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe'], [env['ProgramFiles(x86)'], 'Microsoft\\Edge\\Application\\msedge.exe'],
    [env.ProgramFiles, 'Microsoft\\Edge\\Application\\msedge.exe'],
  ].filter(x => x[0]).map(x => path.join(...x)).find(f => fs.existsSync(f));
  const [cmd, args] = browser ? [browser, ['--app=' + url]] : ['explorer.exe', [url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => console.log('Open ' + url + ' in your browser.')).unref();
}

(async () => {
  process.title = 'Riffinery (close this window to quit)';
  if (await inUse(PORT)) { console.log('Riffinery is already running.'); return openApp(); }
  const server = path.join(home, 'tools', 'serve.js');
  if (!fs.existsSync(server)) {
    console.log('Riffinery.exe has to stay in its own folder, next to index.html. Unzip the whole download and start it from there.');
    return setTimeout(() => {}, 20000);
  }
  // the bridge shares this console window, so it ends together with it
  const bridge = path.join(home, 'bridge', 'RiffineryBridge.exe');
  if (fs.existsSync(bridge) && !(await inUse(BRIDGE_PORT))) {
    const b = spawn(bridge, [], { stdio: 'ignore' });
    b.on('error', e => console.log('The VST/MIDI bridge did not start: ' + e.message));
    process.on('exit', () => b.kill());
    for (const s of ['SIGINT', 'SIGBREAK', 'SIGHUP']) process.on(s, () => process.exit(0));
  }
  process.argv[2] = String(PORT);
  createRequire(server)(server);
  console.log('Keep this window open while you make music. Close it to quit.');
  setTimeout(openApp, 400);
})();
