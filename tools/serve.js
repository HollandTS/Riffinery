// Riffinery's little web server: node tools/serve.js [port]
// Serves the app, and keeps projects on disk in Riffinery/projects/, so every browser that opens the app
// (Claude's built-in one, Chrome through "Start Riffinery.bat"…) sees the same projects:
//   projects/<name>/project.json   the project (VST plugin states are kept apart, in vst/)
//   projects/<name>/meta.json      name, tempo, length, revision, sample names
//   projects/<name>/audio/<id>.wav recordings and samples (32-bit float WAV: any audio program opens them)
//   projects/<name>/vst/<key>.txt  VST plugin states
//   projects/.trash/               deleted projects (restore them in the app, or move them back by hand)
//   exports/                       .riffproj bundles made in the app
// It only listens on 127.0.0.1, and changes need the X-Riff header (other web sites cannot send it).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');
const projRoot = path.join(root, 'projects');
const trashRoot = path.join(projRoot, '.trash');
const exportRoot = path.join(root, 'exports');
const port = +process.argv[2] || 5177;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wav': 'audio/wav', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain' };
const HOSTS = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
const ORIGINS = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
const META_KEYS = ['name', 'uid', 'bpm', 'bars', 'seconds', 'mode', 'tracks', 'channels', 'patterns', 'clips'];

fs.mkdirSync(trashRoot, { recursive: true });

// ---------- helpers ----------
const send = (res, code, body, type) => {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store', 'Content-Length': data.length });
  res.end(data);
};
const fail = (res, code, msg) => send(res, code, { error: msg });
const readBody = (req, limit) => new Promise((ok, no) => {
  const parts = []; let n = 0;
  req.on('data', c => { n += c.length; if (n > limit) { no(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); } else parts.push(c); });
  req.on('end', () => ok(Buffer.concat(parts)));
  req.on('error', no);
});
const jsonBody = async req => JSON.parse((await readBody(req, 256 * 1024 * 1024)).toString('utf8') || '{}');
// folder names: Windows-safe, no paths
const okId = id => typeof id === 'string' && /^[^\\/:*?"<>|.\x00-\x1f][^\\/:*?"<>|\x00-\x1f]{0,119}$/.test(id) && !/[. ]$/.test(id) && !id.includes('..');
const okKey = k => typeof k === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(k);
const dirOf = id => path.join(projRoot, id);
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return dflt; } };
const writeAtomic = (f, data) => { const tmp = f + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, f); };
const now = () => new Date().toISOString();
// a free folder name for a project name
function freeId(name, except) {
  let base = String(name || 'Untitled').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60) || 'Untitled';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(base)) base += '_';
  let id = base, n = 2;
  while (fs.existsSync(dirOf(id)) && id !== except) id = `${base} (${n++})`;
  return id;
}
function dirSize(d) {
  let s = 0;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); s += e.isDirectory() ? dirSize(p) : fs.statSync(p).size; }
  return s;
}
function info(id) {
  const d = dirOf(id);
  let st; try { st = fs.statSync(path.join(d, 'project.json')); } catch (e) { return null; }
  const meta = readJson(path.join(d, 'meta.json'), {}), o = { id };
  for (const k of META_KEYS) if (meta[k] !== undefined) o[k] = meta[k];
  o.name = o.name || id; o.rev = meta.rev || 0; o.modified = meta.modified || st.mtime.toISOString(); o.size = dirSize(d);
  return o;
}
function opener(p) {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  spawn(cmd, [p], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

// ---------- the projects API ----------
async function api(req, res, parts) {
  const m = req.method;
  if (m !== 'GET' && req.headers['x-riff'] !== '1') return fail(res, 403, 'missing X-Riff header');
  const [a, id, b, key] = parts; // /api/<a>/<id>/<b>/<key>
  if (a === 'ping') return send(res, 200, { ok: true, version: 1, projects: projRoot, exports: exportRoot });
  // which project was open last (a browser opening the app for the first time starts there)
  if (a === 'state') {
    const f = path.join(projRoot, '.state.json');
    if (m === 'GET') return send(res, 200, readJson(f, {}));
    if (m === 'PUT') { const body = await jsonBody(req); writeAtomic(f, JSON.stringify(Object.assign(readJson(f, {}), body, { at: now() }))); return send(res, 200, { ok: true }); }
  }
  // show a folder in Explorer
  if (a === 'reveal' && m === 'POST') {
    const body = await jsonBody(req);
    let p = projRoot;
    if (body.what === 'trash') p = trashRoot;
    else if (body.what === 'exports') { fs.mkdirSync(exportRoot, { recursive: true }); p = exportRoot; }
    else if (okId(body.id) && fs.existsSync(dirOf(body.id))) p = dirOf(body.id);
    opener(p);
    return send(res, 200, { ok: true, path: p });
  }
  // bundles and other files made in the app go to exports/
  if (a === 'exports' && m === 'PUT') {
    if (!okId(id) || !/\.(riffproj|tibproj|wav|mid|json)$/i.test(id)) return fail(res, 400, 'bad file name');
    fs.mkdirSync(exportRoot, { recursive: true });
    const f = path.join(exportRoot, id);
    writeAtomic(f, await readBody(req, 1024 * 1024 * 1024));
    return send(res, 200, { ok: true, file: f });
  }
  if (a === 'trash') {
    if (m === 'GET' && !id) {
      const list = [];
      for (const e of fs.readdirSync(trashRoot, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const meta = readJson(path.join(trashRoot, e.name, 'meta.json'), {});
        list.push({ tid: e.name, name: meta.name || e.name, deleted: meta.deleted || null, bpm: meta.bpm || null, bars: meta.bars || null, seconds: meta.seconds || null, tracks: meta.tracks || null, size: dirSize(path.join(trashRoot, e.name)) });
      }
      list.sort((x, y) => String(y.deleted).localeCompare(String(x.deleted)));
      return send(res, 200, { trash: list, folder: trashRoot });
    }
    if (m === 'POST' && okId(id) && b === 'restore') {
      const src = path.join(trashRoot, id);
      if (!fs.existsSync(src)) return fail(res, 404, 'not in the trash');
      const meta = readJson(path.join(src, 'meta.json'), {});
      const nid = freeId(meta.name || id.replace(/ \(deleted [^)]*\)$/, ''));
      fs.renameSync(src, dirOf(nid));
      delete meta.deleted; meta.rev = (meta.rev || 0) + 1; meta.modified = now();
      writeAtomic(path.join(dirOf(nid), 'meta.json'), JSON.stringify(meta, null, 1));
      return send(res, 200, { id: nid });
    }
    return fail(res, 404, 'unknown');
  }
  if (a !== 'projects') return fail(res, 404, 'unknown');
  if (!id) {
    if (m === 'GET') {
      const list = [];
      for (const e of fs.readdirSync(projRoot, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) { const i = info(e.name); if (i) list.push(i); }
      list.sort((x, y) => String(y.modified).localeCompare(String(x.modified)));
      return send(res, 200, { projects: list, folder: projRoot });
    }
    if (m === 'POST') { // a new, empty project folder
      const body = await jsonBody(req);
      const nid = freeId(body.name);
      fs.mkdirSync(path.join(dirOf(nid), 'audio'), { recursive: true });
      return send(res, 200, { id: nid });
    }
    return fail(res, 405, 'no');
  }
  if (!okId(id)) return fail(res, 400, 'bad project name');
  const d = dirOf(id);
  if (!fs.existsSync(d)) return fail(res, 404, 'no such project');
  const metaFile = path.join(d, 'meta.json');
  if (!b) {
    if (m === 'GET') {
      const project = readJson(path.join(d, 'project.json'), null);
      if (!project) return fail(res, 404, 'the project file is missing');
      return send(res, 200, { project, meta: readJson(metaFile, {}) });
    }
    if (m === 'PUT') { // save; refused (409) when another window saved in between
      const body = await jsonBody(req);
      // from here on everything is synchronous, so two saves cannot interleave
      const meta = readJson(metaFile, {}), rev = meta.rev || 0;
      if (body.base !== undefined && body.base !== null && body.base !== rev) return send(res, 409, { error: 'changed elsewhere', rev, modified: meta.modified || null });
      if (!body.project || !Array.isArray(body.project.channels)) return fail(res, 400, 'that is not a project');
      const nm = Object.assign(meta, body.meta || {}, { rev: rev + 1, modified: now() });
      writeAtomic(path.join(d, 'project.json'), JSON.stringify(body.project));
      writeAtomic(metaFile, JSON.stringify(nm, null, 1));
      return send(res, 200, { rev: nm.rev, modified: nm.modified });
    }
    if (m === 'DELETE') { // to the trash
      const meta = readJson(metaFile, {});
      const stamp = now().replace(/[:T]/g, '-').slice(0, 19);
      let tid = `${id} (deleted ${stamp})`, n = 2;
      while (fs.existsSync(path.join(trashRoot, tid))) tid = `${id} (deleted ${stamp} ${n++})`;
      fs.renameSync(d, path.join(trashRoot, tid));
      meta.deleted = now(); meta.name = meta.name || id;
      writeAtomic(path.join(trashRoot, tid, 'meta.json'), JSON.stringify(meta, null, 1));
      return send(res, 200, { tid });
    }
    return fail(res, 405, 'no');
  }
  if (b === 'meta' && m === 'GET') return send(res, 200, Object.assign({ name: id, rev: 0 }, readJson(metaFile, {}), { id }));
  if (m === 'POST' && (b === 'rename' || b === 'duplicate')) {
    const body = await jsonBody(req);
    const name = String(body.name || '').trim().slice(0, 60);
    if (!name) return fail(res, 400, 'no name');
    const nid = freeId(name, b === 'rename' ? id : undefined);
    if (b === 'rename') { if (nid !== id) fs.renameSync(d, dirOf(nid)); } else fs.cpSync(d, dirOf(nid), { recursive: true });
    const nd = dirOf(nid), mf = path.join(nd, 'meta.json'), pf = path.join(nd, 'project.json');
    const meta = readJson(mf, {}), project = readJson(pf, null);
    meta.name = name; meta.modified = now();
    // a rename counts as a change (another window then sees it); a copy starts its own history
    if (b === 'rename') meta.rev = (meta.rev || 0) + 1; else { meta.rev = 1; meta.uid = typeof body.uid === 'string' ? body.uid.slice(0, 40) : undefined; }
    if (project) { project.name = name; writeAtomic(pf, JSON.stringify(project)); }
    writeAtomic(mf, JSON.stringify(meta, null, 1));
    return send(res, 200, { id: nid, rev: meta.rev, uid: meta.uid || null });
  }
  if (b === 'audio' || b === 'vst') {
    const sub = path.join(d, b), ext = b === 'audio' ? '.wav' : '.txt';
    if (!key) { // what is there
      if (m !== 'GET') return fail(res, 405, 'no');
      const names = fs.existsSync(sub) ? fs.readdirSync(sub).filter(n => n.endsWith(ext)).map(n => n.slice(0, -ext.length)) : [];
      return send(res, 200, { [b]: names });
    }
    const k = key.endsWith(ext) ? key.slice(0, -ext.length) : key;
    if (!okKey(k)) return fail(res, 400, 'bad file name');
    const f = path.join(sub, k + ext);
    if (m === 'GET') { if (!fs.existsSync(f)) return fail(res, 404, 'not found'); return send(res, 200, fs.readFileSync(f), types[ext]); }
    if (m === 'PUT') { fs.mkdirSync(sub, { recursive: true }); writeAtomic(f, await readBody(req, 1024 * 1024 * 1024)); return send(res, 200, { ok: true }); }
    if (m === 'DELETE') { if (fs.existsSync(f)) fs.unlinkSync(f); return send(res, 200, { ok: true }); }
  }
  return fail(res, 404, 'unknown');
}

http.createServer(async (req, res) => {
  try {
    // only this machine, only this app: stops other web sites and DNS-rebinding tricks
    if (!HOSTS.has(req.headers.host)) return fail(res, 403, 'bad host');
    if (req.headers.origin && !ORIGINS.has(req.headers.origin)) return fail(res, 403, 'bad origin');
    const url = req.url.split('?')[0];
    if (url.startsWith('/api/')) return await api(req, res, url.slice(5).split('/').filter(Boolean).map(x => decodeURIComponent(x)));
    if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'no');
    const rel = decodeURIComponent(url);
    const file = path.join(root, rel === '/' ? 'index.html' : rel);
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    });
  } catch (e) {
    if (!res.headersSent) fail(res, e.code === 413 ? 413 : 500, e.message);
  }
}).listen(port, '127.0.0.1', () => console.log(`Riffinery on http://127.0.0.1:${port}  ·  projects in ${projRoot}`));
