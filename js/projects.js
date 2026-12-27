// Riffinery - projects on disk (A1), the project browser (A2) and one-file .riffproj bundles (A3).
// The app's own server (tools/serve.js) keeps every project in Riffinery/projects/<name>/, so Claude's
// built-in browser, Chrome and the start .bat all see the same projects. The page still keeps its own copy
// (browser storage, for a quick start) and writes the project to its folder a moment after every change.
'use strict';

// ---------- WAV: 32-bit float out (exact); 8/16/24/32-bit PCM or float in ----------
const Wav = (() => {
  function encode(chans, rate) {
    const k = chans.length, n = chans[0].length, bytes = n * k * 4;
    const ab = new ArrayBuffer(44 + bytes), v = new DataView(ab);
    const tag = (o, s) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    tag(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); tag(8, 'WAVE');
    tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 3, true); v.setUint16(22, k, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * k * 4, true); v.setUint16(32, k * 4, true); v.setUint16(34, 32, true);
    tag(36, 'data'); v.setUint32(40, bytes, true);
    const out = new Float32Array(ab, 44, n * k);
    if (k === 1) out.set(chans[0]);
    else for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < k; c++) out[j++] = chans[c][i];
    return ab;
  }
  function decode(ab) {
    const v = new DataView(ab), tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
    if (ab.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
    let o = 12, fmt = null, data = null;
    while (o + 8 <= ab.byteLength) {
      const id = tag(o), size = v.getUint32(o + 4, true);
      if (id === 'fmt ') {
        fmt = { format: v.getUint16(o + 8, true), k: v.getUint16(o + 10, true), rate: v.getUint32(o + 12, true), bits: v.getUint16(o + 22, true) };
        if (fmt.format === 0xFFFE && size >= 26) fmt.format = v.getUint16(o + 32, true); // extensible: the sub-format
      } else if (id === 'data') data = { at: o + 8, size: Math.min(size, ab.byteLength - o - 8) };
      o += 8 + size + (size & 1);
    }
    if (!fmt || !data) throw new Error('damaged WAV file');
    const { k, bits } = fmt, bps = bits >> 3, n = Math.floor(data.size / (bps * k));
    const chans = Array.from({ length: k }, () => new Float32Array(n));
    if (fmt.format === 3 && bits === 32) {
      const f = new Float32Array(ab.slice(data.at, data.at + n * k * 4));
      if (k === 1) chans[0].set(f); else for (let i = 0, j = 0; i < n; i++) for (let c = 0; c < k; c++) chans[c][i] = f[j++];
    } else {
      for (let i = 0, p = data.at; i < n; i++) for (let c = 0; c < k; c++, p += bps) {
        let x;
        if (fmt.format === 3) x = v.getFloat64(p, true);
        else if (bits === 8) x = (v.getUint8(p) - 128) / 128;
        else if (bits === 16) x = v.getInt16(p, true) / 32768;
        else if (bits === 24) x = (v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16)) / 8388608;
        else x = v.getInt32(p, true) / 2147483648;
        chans[c][i] = x;
      }
    }
    return { chans, rate: fmt.rate };
  }
  return { encode, decode };
})();

// ---------- a small zip writer and reader: a .riffproj is a zip, so any unzip tool can look inside ----------
const Zip = (() => {
  const T = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let i = 0; i < 8; i++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; }
  const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const pipe = async (u8, stream) => new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(stream)).arrayBuffer());
  const te = new TextEncoder();
  // entries: [{ name, data: Uint8Array | ArrayBuffer | string, pack: deflate it }] -> Blob
  async function build(entries) {
    const parts = [], central = [], d = new Date();
    const dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosD = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let off = 0;
    for (const e of entries) {
      const raw = typeof e.data === 'string' ? te.encode(e.data) : e.data instanceof Uint8Array ? e.data : new Uint8Array(e.data);
      const name = te.encode(e.name), crc = crc32(raw);
      let body = raw, method = 0;
      if (e.pack && typeof CompressionStream !== 'undefined' && raw.length > 64) {
        try { const z = await pipe(raw, new CompressionStream('deflate-raw')); if (z.length < raw.length) { body = z; method = 8; } } catch (err) { /* stored */ }
      }
      const h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, method, true);
      h.setUint16(10, dosT, true); h.setUint16(12, dosD, true); h.setUint32(14, crc, true);
      h.setUint32(18, body.length, true); h.setUint32(22, raw.length, true); h.setUint16(26, name.length, true);
      parts.push(h.buffer, name, body);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
      c.setUint16(12, dosT, true); c.setUint16(14, dosD, true); c.setUint32(16, crc, true); c.setUint32(20, body.length, true); c.setUint32(24, raw.length, true);
      c.setUint16(28, name.length, true); c.setUint32(42, off, true);
      central.push(c.buffer, name);
      off += 30 + name.length + body.length;
    }
    const csize = central.reduce((s, x) => s + x.byteLength, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, csize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
  }
  // ArrayBuffer -> Map(name -> Uint8Array)
  async function read(ab) {
    const v = new DataView(ab), u8 = new Uint8Array(ab), td = new TextDecoder();
    let e = -1;
    for (let i = ab.byteLength - 22; i >= Math.max(0, ab.byteLength - 22 - 65535); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('this is not a .riffproj file');
    const count = v.getUint16(e + 10, true), out = new Map();
    let p = v.getUint32(e + 16, true);
    for (let i = 0; i < count; i++) {
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error('the file is damaged');
      const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
      const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lo = v.getUint32(p + 42, true);
      const name = td.decode(u8.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + xl + cl;
      if (name.endsWith('/')) continue;
      const at = lo + 30 + v.getUint16(lo + 26, true) + v.getUint16(lo + 28, true), body = u8.subarray(at, at + csize);
      if (method === 0) out.set(name, body);
      else if (method === 8) out.set(name, await pipe(body, new DecompressionStream('deflate-raw')));
      else throw new Error('unknown packing in ' + name);
    }
    return out;
  }
  return { build, read, crc32 };
})();

const u8ab = u8 => (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer : u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
const utf8 = new TextDecoder();
// the audio a project needs from storage: samples on channels and audio clips (library sounds and instruments come with the app)
function projectSampleIds(p) {
  const ids = new Set();
  for (const c of p.channels || []) if (c.sampleId && !c.lib && !c.inst) ids.add(c.sampleId);
  for (const c of (p.playlist && p.playlist.clips) || []) if (c.sampleId) ids.add(c.sampleId);
  return ids;
}
const okSampleKey = k => /^[A-Za-z0-9_-]{1,80}$/.test(k);
const sampleWav = s => Wav.encode(s.data2 ? [s.data, s.data2] : [s.data], s.rate);
function wavSample(id, ab, name) { const w = Wav.decode(ab), s = { id, data: w.chans[0], rate: w.rate, name: name || id }; if (w.chans[1]) s.data2 = w.chans[1]; return s; }
async function getSample(id) { return App.samples.get(id) || await Store.get(id).catch(() => null); }
// the project as kept on disk or in a bundle: VST plugin states go into files of their own
async function packProject(known) {
  const proj = JSON.parse(snapshot()), vst = {};
  for (const ch of proj.channels) {
    if (!ch.vst || !(ch.vst.state || ch.vst.stateRef)) continue;
    const key = String(ch.sampleId || ch.id).replace(/[^A-Za-z0-9_-]/g, '_');
    let data = ch.vst.state;
    if (!data && !(known && known[key]) && ch.vst.stateRef) { const r = await Store.get(ch.vst.stateRef).catch(() => null); data = r && r.data; }
    if (data) vst[key] = data;
    ch.vst.stateRef = 'vst:' + key; ch.vst.state = null;
  }
  return { proj, json: JSON.stringify(proj), vst };
}
function projectMeta(p, samples, extra) {
  let end = 0;
  for (const c of p.playlist.clips) end = Math.max(end, (c.start || 0) + (c.len || 0));
  if (!end || p.mode !== 'song') { const pat = p.patterns.find(x => x.id === p.curPattern) || p.patterns[0]; if (!end) end = (pat && pat.len) || 16; }
  return Object.assign({ name: p.name || 'Untitled', bpm: p.bpm, bars: Math.max(1, Math.ceil(end / 16)), seconds: Math.round(end * 15 / (p.bpm || 120)), mode: p.mode, tracks: p.playlist.tracks.length, channels: p.channels.length, patterns: p.patterns.length, clips: p.playlist.clips.length, samples, app: 'Riffinery' }, extra || {});
}
// a dialog with a few choices: resolves to the index, or -1 when closed
function choose(title, text, labels) {
  return new Promise(res => {
    const md = el('div', 'modal'), b = el('div', 'box ask');
    const h = el('h3'); h.textContent = title; b.appendChild(h);
    if (text) { const n = el('div', 'note'); n.textContent = text; b.appendChild(n); }
    const row = el('div', 'btnrow');
    const done = v => { md.remove(); window.removeEventListener('keydown', key, true); res(v); };
    labels.forEach((l, i) => { const x = btn('', '', () => done(i), i === 0 ? 'accent' : ''); x.textContent = l; row.appendChild(x); });
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); done(-1); } };
    window.addEventListener('keydown', key, true);
    b.appendChild(row); md.appendChild(b); document.body.appendChild(md);
    setTimeout(() => row.firstChild && row.firstChild.focus(), 0);
  });
}

// ======================================================================
// A1: the open project lives in a folder of Riffinery/projects/ and is written there after each change
// ======================================================================
const Disk = (() => {
  const st = { online: false, checked: false, folder: '', exports: '', cur: null, pending: false, busy: null, again: false, conflict: null, error: '', freshHash: null, savedAt: 0, timer: 0, maxT: 0, checking: false, lastCheck: 0 };
  const KEY = 'tibdaw.disk', enc = encodeURIComponent, P_ = id => 'projects/' + enc(id);
  const listeners = new Set();
  const emit = () => { for (const f of listeners) f(); ProjectFile.title(); };
  // kind: undefined = JSON body, 'json' = a JSON string, 'raw' = bytes or text as they are
  async function api(method, path, body, kind) {
    const opt = { method, headers: { 'X-Riff': '1' } };
    if (body !== undefined) {
      if (kind === 'raw') opt.body = body;
      else { opt.body = kind === 'json' ? body : JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
    }
    const r = await fetch('/api/' + path, opt);
    const json = (r.headers.get('Content-Type') || '').includes('json');
    const data = json ? await r.json().catch(() => ({})) : await r.arrayBuffer();
    if (!r.ok) { const e = new Error((data && data.error) || r.statusText || 'error ' + r.status); e.status = r.status; e.data = data; throw e; }
    return data;
  }
  const blank = (id, rev, uid) => ({ id, uid: uid || newId('D'), rev: rev || 0, hash: '', audio: new Set(), audioKnown: false, vst: {} });
  function loadCur() {
    try { const c = JSON.parse(localStorage.getItem(KEY)); if (c && c.id) return Object.assign(blank(c.id, c.rev, c.uid), { hash: c.hash || '', vst: c.vst || {} }); } catch (e) { /* none */ }
    return null;
  }
  function saveCur() {
    try { if (st.cur) localStorage.setItem(KEY, JSON.stringify({ id: st.cur.id, uid: st.cur.uid, rev: st.cur.rev, hash: st.cur.hash, vst: st.cur.vst })); else localStorage.removeItem(KEY); } catch (e) { /* full */ }
  }
  const unnamed = n => /^Untitled( \(\d+\))?$/.test(n || 'Untitled');
  const tellCurrent = () => { if (st.cur) api('PUT', 'state', { current: st.cur.id }).catch(() => {}); };

  // ---------- saving ----------
  async function bindNew(name) {
    const r = await api('POST', 'projects', { name: name || 'Untitled' });
    st.cur = blank(r.id); st.cur.audioKnown = true;
    if (unnamed(P().name)) P().name = r.id;
    saveCur(); tellCurrent();
    return st.cur;
  }
  // the folder is gone: renamed by another window (found again by its uid), or deleted (made again: nothing is lost)
  async function relocate(cur) {
    const r = await api('GET', 'projects');
    const hit = cur.uid && (r.projects || []).find(x => x.uid === cur.uid);
    if (hit) { cur.id = hit.id; if (cur === st.cur) saveCur(); return 'moved'; }
    const n = await api('POST', 'projects', { name: cur === st.cur ? P().name : 'Untitled' });
    Object.assign(cur, { id: n.id, rev: 0, hash: '', audio: new Set(), audioKnown: true, vst: {} });
    if (cur === st.cur) { saveCur(); tellCurrent(); }
    return 'recreated';
  }
  async function uploadAudio(cur, proj) {
    if (!cur.audioKnown) { const r = await api('GET', P_(cur.id) + '/audio'); cur.audio = new Set(r.audio || []); cur.audioKnown = true; }
    const names = {};
    for (const id of projectSampleIds(proj)) {
      if (!okSampleKey(id)) continue;
      const s = await getSample(id);
      if (!s || !s.data) continue;
      names[id] = s.name || id;
      if (cur.audio.has(id)) continue;
      await api('PUT', P_(cur.id) + '/audio/' + id + '.wav', sampleWav(s), 'raw');
      cur.audio.add(id);
    }
    return names;
  }
  async function uploadVst(cur, vst) {
    for (const [k, data] of Object.entries(vst)) {
      const h = ProjectFile.hash(data);
      if (cur.vst[k] === h) continue;
      await api('PUT', P_(cur.id) + '/vst/' + k + '.txt', data, 'raw');
      cur.vst[k] = h;
    }
  }
  async function write(opts, retry) {
    if (!st.cur) {
      if (!opts.force && st.freshHash && ProjectFile.hash(snapshot()) === st.freshHash) return true; // an untouched new project: no folder yet
      await bindNew(P().name);
    }
    const cur = st.cur, force = !!(opts.force || st.forceNext);
    const { proj, json, vst } = await packProject(cur.vst);
    const h = ProjectFile.hash(json);
    let samples;
    try { samples = await uploadAudio(cur, proj); await uploadVst(cur, vst); }
    catch (e) { if (e.status === 404 && !retry) { await relocate(cur); return write(opts, true); } throw e; }
    if (h === cur.hash && !force) { st.error = ''; return true; }
    const meta = projectMeta(proj, samples, { uid: cur.uid });
    const body = '{"base":' + (force ? 'null' : cur.rev) + ',"meta":' + JSON.stringify(meta) + ',"project":' + json + '}';
    let r;
    try { r = await api('PUT', P_(cur.id), body, 'json'); }
    catch (e) {
      if (e.status === 409) { if (cur === st.cur) setTimeout(() => conflict(e.data), 0); return false; }
      if (e.status === 404 && !retry) {
        const how = await relocate(cur);
        if (how === 'recreated' && cur === st.cur) toast('This project’s folder was gone (deleted in another window?), so it was saved again as “' + cur.id + '”.', 8000);
        return write(opts, true);
      }
      throw e;
    }
    cur.rev = r.rev; cur.hash = h; st.error = ''; st.savedAt = Date.now(); if (force) st.forceNext = false;
    if (cur === st.cur) { saveCur(); ProjectFile.markSaved(); }
    return true;
  }
  function save(opts) {
    opts = opts || {};
    if (!st.online) return Promise.resolve(false);
    if (st.conflict && !opts.force) return Promise.resolve(false);
    if (st.busy) { st.again = true; return st.busy; }
    st.busy = (async () => {
      let ok = false;
      try {
        do { st.again = false; ok = await write(opts); opts = {}; } while (st.again && st.online && !st.conflict);
      } catch (e) { ok = false; st.error = e.message || String(e); console.warn('Saving to the projects folder failed:', e); }
      finally { st.busy = null; emit(); }
      return ok;
    })();
    return st.busy;
  }
  // called by autosave() after every change: written ~1 s after the last change (at least every 8 s while busy)
  function touched() {
    if (!st.online || st.conflict) return;
    if (!st.cur && st.freshHash && ProjectFile.hash(snapshot()) === st.freshHash) return;
    st.pending = true;
    clearTimeout(st.timer); st.timer = setTimeout(run, 1000);
    if (!st.maxT) st.maxT = setTimeout(run, 8000);
  }
  function run() {
    clearTimeout(st.timer); clearTimeout(st.maxT); st.timer = st.maxT = 0;
    if (!st.pending) return;
    st.pending = false; save();
  }
  async function flush() { run(); if (st.busy) await st.busy; }

  // ---------- switching projects ----------
  function switchTo(p, cur) {
    if (App.engine && App.engine.playing) togglePlay();
    // undo must not carry one project's steps into another's folder
    undoStack.length = 0; redoStack.length = 0;
    App.project = p; ensureRows(); App.sel = { kind: 'none' }; App.plSel.clear(); App.songPos = 0;
    clearTimeout(st.timer); clearTimeout(st.maxT); st.timer = st.maxT = 0;
    st.cur = cur; st.pending = false; st.error = ''; st.conflict = null; st.forceNext = false; saveCur();
    st.freshHash = cur ? null : ProjectFile.hash(snapshot());
    ProjectFile.markSaved();
    changed('all'); restoreSamples(); AudioIn.sync();
    tellCurrent(); emit();
  }
  async function open(id, opts) {
    opts = opts || {};
    if (!opts.noFlush) await flush();
    const r = await api('GET', P_(id)), p = r.project, meta = r.meta || {};
    if (!p || !Array.isArray(p.channels)) throw new Error('that folder holds no project');
    const cur = blank(id, meta.rev, meta.uid);
    cur.hash = ProjectFile.hash(JSON.stringify(p));
    for (const ch of p.channels) {
      if (!ch.vst || ch.vst.state || !ch.vst.stateRef) continue;
      const key = ch.vst.stateRef.replace(/^vst:/, '');
      try { ch.vst.state = utf8.decode(await api('GET', P_(id) + '/vst/' + key + '.txt')); cur.vst[key] = ProjectFile.hash(ch.vst.state); } catch (e) { /* missing: the plugin starts fresh */ }
    }
    const names = meta.samples || {}, missing = [];
    for (const sid of projectSampleIds(p)) {
      if (App.samples.has(sid)) continue;
      let s = await Store.get(sid).catch(() => null);
      if (!s || !s.data) {
        try { s = wavSample(sid, await api('GET', P_(id) + '/audio/' + sid + '.wav'), names[sid]); Store.put(s).catch(() => {}); }
        catch (e) { missing.push(names[sid] || sid); continue; }
      }
      App.samples.set(sid, s);
    }
    await Backups.snap().catch(() => {});
    switchTo(p, cur);
    if (!opts.quiet) toast('Opened “' + (p.name || id) + '”' + (missing.length ? ' · audio not found: ' + missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : '') : ''), 5000);
    return true;
  }
  // a project from a file or a bundle: it gets a folder of its own at once
  async function adopt(p) { switchTo(p, null); st.freshHash = null; return save({ force: true }); }
  // New project: no folder until something changes
  function unbind() { st.cur = null; st.pending = false; st.conflict = null; st.error = ''; saveCur(); st.freshHash = ProjectFile.hash(snapshot()); emit(); }

  // ---------- names ----------
  async function rename(name) {
    name = String(name || '').trim().slice(0, 60);
    if (!name) return;
    if (!st.online || !st.cur) { P().name = name; autosave(); ProjectFile.title(); return; }
    await flush();
    const cur = st.cur, r = await api('POST', P_(cur.id) + '/rename', { name });
    cur.id = r.id; cur.rev = r.rev; cur.hash = '';
    P().name = name; saveCur(); autosave(); tellCurrent();
    await save();
  }
  // Save as: the copy becomes the open project, the original stays as it is
  async function saveAs(name) {
    name = String(name || '').trim().slice(0, 60);
    if (!name) return false;
    await flush();
    if (!st.cur) { P().name = name; return save({ force: true }); }
    const r = await api('POST', P_(st.cur.id) + '/duplicate', { name, uid: newId('D') });
    st.cur = blank(r.id, r.rev, r.uid); st.cur.hash = '';
    P().name = name; saveCur(); autosave(); tellCurrent();
    return save({ force: true });
  }
  // audio and plugin files the project no longer uses (deleted takes…): removed on Ctrl+S only.
  // Undo can still bring a take back: it is in this browser's storage and goes up again.
  async function prune() {
    const cur = st.cur;
    if (!cur) return 0;
    const keep = projectSampleIds(P()), keys = new Set();
    for (const ch of P().channels) if (ch.vst && (ch.vst.state || ch.vst.stateRef)) keys.add(String(ch.sampleId || ch.id).replace(/[^A-Za-z0-9_-]/g, '_'));
    const [a, v] = await Promise.all([api('GET', P_(cur.id) + '/audio'), api('GET', P_(cur.id) + '/vst')]);
    let n = 0;
    for (const k of a.audio || []) if (!keep.has(k)) { await api('DELETE', P_(cur.id) + '/audio/' + k + '.wav'); cur.audio.delete(k); n++; }
    for (const k of v.vst || []) if (!keys.has(k)) { await api('DELETE', P_(cur.id) + '/vst/' + k + '.txt'); delete cur.vst[k]; n++; }
    if (n) saveCur();
    return n;
  }
  // Ctrl+S
  async function saveCmd(as) {
    if (!st.online) return false;
    const wasConflict = !!st.conflict;
    if (wasConflict) { st.conflict = null; st.forceNext = true; if (st.cur) { st.cur.audioKnown = false; st.cur.vst = {}; } }
    const nm = P().name || 'Untitled';
    try {
      if (as) { const n = await askText('Save a copy as (the copy stays open)', unnamed(nm) ? '' : nm + ' copy'); if (!n) return false; await saveAs(n); }
      else if (unnamed(nm)) { const n = await askText('Name this project', ''); if (n) await rename(n); }
      await flush();
      const ok = await save({ force: wasConflict });
      if (ok) await prune().catch(e => console.warn('Tidying the project folder failed:', e));
      if (ok && st.cur) toast('Saved in the projects folder: ' + st.cur.id, 3500, { label: 'Show folder', fn: () => reveal(st.cur && st.cur.id) });
      else if (!ok) toast('Could not save to the projects folder' + (st.error ? ': ' + st.error : ''), 7000);
      return ok;
    } catch (e) { toast('Could not save: ' + e.message, 7000); return false; }
  }
  const reveal = what => api('POST', 'reveal', what === 'exports' || what === 'trash' ? { what } : { id: what || '' }).catch(e => toast('Could not open the folder: ' + e.message));

  // ---------- another window changed the project ----------
  async function conflict(meta) {
    if (st.conflict || !st.cur) return;
    st.conflict = { rev: meta && meta.rev }; emit();
    const t = meta && meta.modified ? new Date(meta.modified).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const i = await choose('Changed in two places', `“${P().name}” was saved by another window${t ? ' at ' + t : ''}, and this window has changes of its own. Which version should the projects folder keep?`, ['Keep this window’s version', 'Load the other version']);
    const cur = st.cur;
    if (!cur) return;
    if (i === 1) { st.conflict = null; try { await open(cur.id, { quiet: true, noFlush: true }); toast('Loaded the other version. This window’s version is in Restore a backup.', 7000); } catch (e) { toast('Could not load it: ' + e.message, 7000); } }
    else if (i === 0) { st.conflict = null; st.forceNext = true; cur.audioKnown = false; cur.vst = {}; await save({ force: true }); toast('Kept this window’s version.'); }
    else toast('Saving to the projects folder is paused: press Ctrl+S to keep this window’s version.', 8000);
    emit();
  }
  // compare this browser's copy with the folder: who changed what since they last agreed
  async function reconcile() {
    const cur = st.cur;
    let meta;
    try { meta = await api('GET', P_(cur.id) + '/meta'); }
    catch (e) {
      if (e.status !== 404) throw e;
      if ((await relocate(cur)) === 'recreated') { await save({ force: true }); toast('This project’s folder was gone, so it was saved again as “' + cur.id + '”.', 8000); return; }
      meta = await api('GET', P_(cur.id) + '/meta');
    }
    if (cur !== st.cur) return;
    const { json } = await packProject(cur.vst);
    const mine = ProjectFile.hash(json) !== cur.hash, theirs = (meta.rev || 0) !== cur.rev;
    if (!theirs) { if (mine) await save(); return; }
    if (!mine && !st.pending) { await open(cur.id, { quiet: true, noFlush: true }); toast('Loaded the newer “' + P().name + '” from the projects folder: another window changed it.', 6000); return; }
    await conflict(meta);
  }
  // back in this window: did another one save meanwhile?
  async function check() {
    if (!st.online || !st.cur || st.busy || st.conflict || st.checking || document.querySelector('.modal') || Date.now() - st.lastCheck < 1500) return;
    st.lastCheck = Date.now(); st.checking = true;
    try {
      const meta = await api('GET', P_(st.cur.id) + '/meta').catch(e => { if (e.status === 404) return null; throw e; });
      if (!meta || (meta.rev || 0) !== st.cur.rev) await reconcile();
    } catch (e) { console.warn('Checking the projects folder failed:', e); }
    finally { st.checking = false; }
  }

  async function boot() {
    try { const r = await api('GET', 'ping'); st.online = !!(r && r.ok); st.folder = r.projects || ''; st.exports = r.exports || ''; }
    catch (e) {
      st.online = false;
      // an older copy of the server (started before this update) has no projects folder yet
      if (e.status === 404) toast('The app’s server is an older version: close its window and start Riffinery again to keep your projects in the projects folder.', 12000);
    }
    st.checked = true;
    if (!st.online) { emit(); return; }
    try {
      st.cur = loadCur();
      if (st.cur) await reconcile();
      else if (App.hadSaved) await save({ force: true }); // this browser's project from before: into the folder
      else {
        // a browser opening the app for the first time starts with the project used last
        const s = await api('GET', 'state').catch(() => ({}));
        let opened = false;
        if (s.current) { try { opened = await open(s.current, { quiet: true, noFlush: true }); } catch (e) { /* gone */ } }
        if (!opened) st.freshHash = ProjectFile.hash(snapshot());
      }
    } catch (e) { st.error = e.message; console.warn('Projects folder:', e); }
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', () => { if (document.hidden) run(); else check(); });
    emit();
  }
  const bound = () => st.online && !!st.cur;
  return { st, listeners, api, boot, save, saveCmd, prune, flush, changed: touched, open, adopt, unbind, rename, saveAs, reveal, check, bound, unnamed, P_ };
})();

// ======================================================================
// A3: everything in one file. A .riffproj is a zip with project.json, meta.json, audio/*.wav and vst/*.txt
// ======================================================================
const Bundle = (() => {
  const README = 'A Riffinery project bundle: the project (project.json), its audio (audio/*.wav, 32-bit float WAV) and VST plugin settings (vst/*.txt).\r\n' +
    'Open it in Riffinery with Projects (Ctrl+O) > Open a file..., or drop it onto the app.\r\n' +
    'The built-in library sounds and instruments are not inside: they come with the app.\r\n';
  const safe = s => String(s || 'Untitled').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60) || 'Untitled';
  async function ofCurrent() {
    const { proj, json, vst } = await packProject(null);
    const files = [], samples = {};
    for (const id of projectSampleIds(proj)) {
      if (!okSampleKey(id)) continue;
      const s = await getSample(id);
      if (!s || !s.data) continue;
      samples[id] = s.name || id;
      files.push({ name: 'audio/' + id + '.wav', data: new Uint8Array(sampleWav(s)) });
    }
    for (const [k, d] of Object.entries(vst)) files.push({ name: 'vst/' + k + '.txt', data: d, pack: true });
    return Zip.build([{ name: 'project.json', data: json, pack: true }, { name: 'meta.json', data: JSON.stringify(projectMeta(proj, samples), null, 1), pack: true }, ...files, { name: 'README.txt', data: README, pack: true }]);
  }
  async function ofDisk(id) {
    const base = Disk.P_(id);
    const r = await Disk.api('GET', base), a = await Disk.api('GET', base + '/audio'), v = await Disk.api('GET', base + '/vst');
    const need = projectSampleIds(r.project), files = [];
    for (const k of a.audio || []) if (need.has(k)) files.push({ name: 'audio/' + k + '.wav', data: new Uint8Array(await Disk.api('GET', base + '/audio/' + k + '.wav')) });
    for (const k of v.vst || []) files.push({ name: 'vst/' + k + '.txt', data: new Uint8Array(await Disk.api('GET', base + '/vst/' + k + '.txt')), pack: true });
    const blob = await Zip.build([{ name: 'project.json', data: JSON.stringify(r.project), pack: true }, { name: 'meta.json', data: JSON.stringify(r.meta || {}, null, 1), pack: true }, ...files, { name: 'README.txt', data: README, pack: true }]);
    return { blob, name: (r.meta && r.meta.name) || id };
  }
  // with the server: into Riffinery/exports/ (works in every browser); without it: a normal download
  async function deliver(blob, name) {
    const file = safe(name) + '.riffproj';
    if (Disk.st.online) {
      try { const r = await Disk.api('PUT', 'exports/' + encodeURIComponent(file), blob, 'raw'); toast('Saved ' + r.file, 9000, { label: 'Show folder', fn: () => Disk.reveal('exports') }); return r.file; }
      catch (e) { console.warn('Could not write to the exports folder, downloading instead:', e); }
    }
    download(blob, file); toast('Downloaded ' + file);
    return file;
  }
  async function exportCurrent() {
    toast('Packing “' + (P().name || 'Untitled') + '” with all its audio…', 2500);
    try { await deliver(await ofCurrent(), P().name); } catch (e) { alert('Export failed: ' + e.message); }
  }
  async function exportDisk(id) {
    if (Disk.st.cur && Disk.st.cur.id === id) return exportCurrent();
    try { const { blob, name } = await ofDisk(id); await deliver(blob, name); } catch (e) { alert('Export failed: ' + e.message); }
  }
  // a .riffproj back into a project: its audio goes into this browser's storage
  async function read(file) {
    const files = await Zip.read(await file.arrayBuffer());
    const pj = files.get('project.json');
    if (!pj) throw new Error('there is no project inside ' + file.name);
    const p = JSON.parse(utf8.decode(pj));
    const meta = files.has('meta.json') ? JSON.parse(utf8.decode(files.get('meta.json'))) : {};
    for (const ch of p.channels || []) {
      if (!ch.vst || ch.vst.state || !ch.vst.stateRef) continue;
      const f = files.get('vst/' + ch.vst.stateRef.replace(/^vst:/, '') + '.txt');
      if (f) ch.vst.state = utf8.decode(f);
    }
    for (const [name, u8] of files) {
      const m = /^audio\/([A-Za-z0-9_-]+)\.wav$/.exec(name);
      if (!m) continue;
      const s = wavSample(m[1], u8ab(u8), meta.samples && meta.samples[m[1]]);
      App.samples.set(s.id, s);
      await Store.put(s).catch(() => {});
    }
    if (!p.name) p.name = String(meta.name || file.name.replace(/\.(riffproj|tibproj|zip)$/i, '')).slice(0, 40);
    return p;
  }
  return { exportCurrent, exportDisk, read, deliver, ofCurrent, safe };
})();

// ======================================================================
// A2: the project browser (Ctrl+O)
// ======================================================================
const ProjectBrowser = (() => {
  let md = null, box = null, view = 'projects', list = [], trash = [], sel = null, q = '', qInp = null;
  const fmtSize = n => !n ? '' : n >= 1048576 ? (n / 1048576).toFixed(n >= 104857600 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  const when = iso => {
    const t = Date.parse(iso || '');
    if (!t) return '';
    const d = new Date(t), now = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime(), ago = Math.round((Date.now() - t) / 60000);
    if (ago < 1) return 'just now';
    if (ago < 60) return ago + ' min ago';
    if (t >= day) return 'today ' + hm;
    if (t >= day - 86400000) return 'yesterday ' + hm;
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) + ' ' + hm;
  };
  const lenOf = x => (x.bars ? x.bars + (x.bars === 1 ? ' bar' : ' bars') : '') + (x.seconds ? ' · ' + timeLabel(x.seconds) : '');
  const keyOf = x => (view === 'trash' ? x.tid : x.id);
  const rows = () => (view === 'trash' ? trash : list).filter(x => !q || (x.name + ' ' + (x.id || '')).toLowerCase().includes(q.toLowerCase()));
  const selected = () => rows().find(x => keyOf(x) === sel) || null;
  const isOpen = x => view !== 'trash' && Disk.st.cur && Disk.st.cur.id === x.id;

  async function refresh(keep) {
    try {
      const [a, b] = await Promise.all([Disk.api('GET', 'projects'), Disk.api('GET', 'trash')]);
      list = a.projects || []; trash = b.trash || [];
    } catch (e) { toast('Could not read the projects folder: ' + e.message, 7000); }
    if (keep !== undefined) sel = keep;
    if (!selected()) { const cur = view !== 'trash' && rows().find(isOpen); sel = cur ? cur.id : rows()[0] ? keyOf(rows()[0]) : null; }
    draw();
  }
  function draw() {
    if (!box) return;
    box.querySelector('.pb-title').textContent = view === 'trash' ? 'Trash' : 'Projects';
    box.querySelector('.pb-where').textContent = view === 'trash' ? 'Deleted projects wait here until you empty the trash folder yourself.' : (Disk.st.folder ? 'In ' + Disk.st.folder : '');
    box.querySelector('.pb-trash').textContent = view === 'trash' ? '← Back to the projects' : 'Trash' + (trash.length ? ' (' + trash.length + ')' : '');
    for (const n of box.querySelectorAll('.pb-onlyp')) n.style.display = view === 'trash' ? 'none' : '';
    box.querySelector('.pb-tip').textContent = view === 'trash' ? 'Double-click or Enter restores' : 'Double-click or Enter opens · F2 renames · Del moves to the trash · type to search';
    const L = box.querySelector('.pb-list');
    L.innerHTML = '';
    const rs = rows();
    if (!rs.length) L.appendChild(el('div', 'pb-empty', view === 'trash' ? 'The trash is empty.' : q ? 'No project matches “' + escHtml(q) + '”.' : 'No projects yet: they appear here as soon as you change something.'));
    for (const x of rs) {
      const k = keyOf(x), row = el('div', 'pb-row' + (isOpen(x) ? ' cur' : '') + (k === sel ? ' sel' : ''));
      row.dataset.k = k;
      const nm = el('div', 'pb-nm'), b = el('b'); b.textContent = x.name; nm.appendChild(b);
      if (view !== 'trash' && x.id !== x.name) { const s = el('span', 'pb-dir'); s.textContent = x.id; s.title = 'Folder name'; nm.appendChild(s); }
      if (isOpen(x)) nm.appendChild(el('span', 'pb-badge', 'open'));
      const info = el('div', 'pb-info');
      info.textContent = [x.bpm && Math.round(x.bpm) + ' BPM', lenOf(x), x.tracks && x.tracks + (x.tracks === 1 ? ' track' : ' tracks'), fmtSize(x.size)].filter(Boolean).join(' · ');
      const wh = el('div', 'pb-when'); wh.textContent = view === 'trash' ? 'deleted ' + when(x.deleted) : when(x.modified);
      row.append(nm, info, wh);
      row.onclick = () => { sel = k; mark(); };
      row.ondblclick = () => act(view === 'trash' ? 'restore' : 'open');
      row.oncontextmenu = e => { e.preventDefault(); sel = k; mark(); menu({ x: e.clientX, y: e.clientY }); };
      L.appendChild(row);
    }
    mark();
  }
  function mark() {
    if (!box) return;
    for (const r of box.querySelectorAll('.pb-row')) r.classList.toggle('sel', r.dataset.k === sel);
    const s = box.querySelector('.pb-row.sel');
    if (s) s.scrollIntoView({ block: 'nearest' });
    const x = selected(), acts = box.querySelector('.pb-acts');
    acts.innerHTML = '';
    const add = (label, what, title, cls) => { const b = btn('', title, () => act(what), cls); b.textContent = label; b.disabled = !x; acts.appendChild(b); };
    if (view === 'trash') { add('Restore', 'restore', 'Put it back with your projects', 'accent'); return; }
    add(x && isOpen(x) ? 'Open (it is open)' : 'Open', 'open', 'Open this project (Enter, or double-click)', 'accent');
    add('Rename…', 'rename', 'F2');
    add('Duplicate…', 'duplicate', 'A copy with a new name');
    add('Export .riffproj', 'export', 'One file with the project and all its audio, to keep or to move to another PC');
    add('Show in folder', 'reveal', 'Open its folder in Explorer');
    add('Move to trash', 'delete', 'Del · it can be restored from the trash');
  }
  function menu(at) {
    const x = selected();
    if (!x) return;
    Menu.open(at, m => {
      Menu.head(m, escHtml(x.name));
      if (view === 'trash') { Menu.item(m, 'Restore', () => act('restore')); return; }
      Menu.item(m, 'Open', () => act('open'), { key: 'Enter' });
      Menu.item(m, 'Rename…', () => act('rename'), { key: 'F2' });
      Menu.item(m, 'Duplicate…', () => act('duplicate'));
      Menu.item(m, 'Export as one file (.riffproj)', () => act('export'));
      Menu.item(m, 'Show in folder', () => act('reveal'));
      Menu.sep(m);
      Menu.item(m, 'Move to trash', () => act('delete'), { key: 'Del' });
    });
  }
  function move(d) {
    const rs = rows();
    if (!rs.length) return;
    const i = rs.findIndex(x => keyOf(x) === sel);
    sel = keyOf(rs[Math.max(0, Math.min(rs.length - 1, (i < 0 ? 0 : i + d)))]);
    mark();
  }
  async function act(what) {
    const x = selected();
    try {
      if (what === 'new') { close(); await ProjectFile.fresh(); return; }
      if (what === 'file') { close(); ProjectFile.openFile(); return; }
      if (what === 'folder') { Disk.reveal(view === 'trash' ? 'trash' : ''); return; }
      if (!x) return;
      if (what === 'open') {
        close();
        if (isOpen(x)) return;
        toast('Opening “' + x.name + '”…', 1500);
        await Disk.open(x.id);
      } else if (what === 'rename') {
        const n = await askText('Rename “' + x.name + '”', x.name);
        if (!n || n === x.name) return;
        if (isOpen(x)) { await Disk.rename(n); await refresh(Disk.st.cur.id); }
        else { const r = await Disk.api('POST', Disk.P_(x.id) + '/rename', { name: n }); await refresh(r.id); }
      } else if (what === 'duplicate') {
        const n = await askText('Name of the copy', x.name + ' copy');
        if (!n) return;
        if (isOpen(x)) await Disk.flush();
        const r = await Disk.api('POST', Disk.P_(x.id) + '/duplicate', { name: n, uid: newId('D') });
        await refresh(r.id);
        toast('Made “' + n + '”: open it with Enter.', 4000);
      } else if (what === 'export') {
        await Bundle.exportDisk(x.id);
      } else if (what === 'reveal') {
        Disk.reveal(x.id);
      } else if (what === 'delete') {
        const open = isOpen(x);
        if (!(await askConfirm(`Move “${escHtml(x.name)}” to the trash?` + (open ? ' It is the open project: a new one starts.' : ''), 'Move to trash'))) return;
        if (open) await Disk.flush();
        const r = await Disk.api('DELETE', Disk.P_(x.id));
        if (open) { Disk.st.cur = null; await ProjectFile.fresh(true); }
        await refresh();
        toast('Moved “' + x.name + '” to the trash.', 7000, { label: 'Undo', fn: async () => { try { await Disk.api('POST', 'trash/' + encodeURIComponent(r.tid) + '/restore'); if (md) refresh(); } catch (e) { alert(e.message); } } });
      } else if (what === 'restore') {
        const r = await Disk.api('POST', 'trash/' + encodeURIComponent(x.tid) + '/restore');
        view = 'projects'; await refresh(r.id);
        toast('Restored “' + x.name + '”.');
      }
    } catch (e) { alert(e.message); }
  }
  function onKey(e) {
    const top = [...document.querySelectorAll('.modal')].pop();
    if (!md || top !== md) return;
    const inQ = e.target === qInp, stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); if (inQ && q) { q = ''; qInp.value = ''; draw(); } else close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { stop(); move(e.key === 'ArrowDown' ? 1 : -1); return; }
    if (e.key === 'Enter') { stop(); act(view === 'trash' ? 'restore' : 'open'); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { stop(); qInp.focus(); return; }
    if (inQ) return;
    if (e.key === 'F2') { stop(); act('rename'); }
    else if (e.key === 'Delete') { stop(); act('delete'); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) qInp.focus(); // typing searches
  }
  function close() {
    if (!md) return;
    md.remove(); md = box = qInp = null;
    window.removeEventListener('keydown', onKey, true);
  }
  async function open() {
    if (md) return;
    if (!Disk.st.online) {
      const go = await dialogBox('Projects folder', el('div', 'note', 'The projects folder needs the app’s own server (tools\\serve.js, which <b>Riffinery.exe</b> or <b>Start Riffinery.bat</b> starts). It is not answering, so this page keeps the project in this browser only. You can still open a project file.'), 'Open a file…');
      if (go) ProjectFile.openFile();
      return;
    }
    await Disk.flush().catch(() => {});
    view = 'projects'; q = ''; sel = null;
    md = el('div', 'modal'); box = el('div', 'box projbox');
    box.innerHTML = `<div class="pb-head"><h3 class="pb-title">Projects</h3><span class="note pb-where"></span><button class="pb-x" title="Close (Esc)">✕</button></div>
      <div class="pb-bar"><input class="txt pb-q pb-onlyp" placeholder="Search…" spellcheck="false"><button class="pb-new accent pb-onlyp" title="Start a new project (the open one stays in its folder)">+ New project</button><button class="pb-file pb-onlyp" title="A .riffproj bundle or a .json project file">Open a file…</button><button class="pb-folder" title="Open the folder in Explorer">Show folder</button></div>
      <div class="pb-list"></div>
      <div class="pb-acts"></div>
      <div class="pb-foot"><button class="pb-trash"></button><span class="note pb-tip"></span></div>`;
    md.appendChild(box); document.body.appendChild(md);
    md.onpointerdown = e => { if (e.target === md) close(); };
    qInp = box.querySelector('.pb-q');
    qInp.oninput = () => { q = qInp.value.trim(); if (!selected()) sel = rows()[0] ? keyOf(rows()[0]) : null; draw(); };
    box.querySelector('.pb-x').onclick = close;
    box.querySelector('.pb-new').onclick = () => act('new');
    box.querySelector('.pb-file').onclick = () => act('file');
    box.querySelector('.pb-folder').onclick = () => act('folder');
    box.querySelector('.pb-trash').onclick = async () => { view = view === 'trash' ? 'projects' : 'trash'; q = ''; qInp.value = ''; sel = null; await refresh(); };
    window.addEventListener('keydown', onKey, true);
    draw();
    await refresh();
  }
  return { open, close, refresh, get isOpen() { return !!md; } };
})();

// a .riffproj or project .json dropped anywhere on the app opens it (other files go to the panel under them)
window.addEventListener('dragover', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  const f = [...e.dataTransfer.files].find(x => /\.(riffproj|tibproj|json)$/i.test(x.name));
  e.preventDefault();
  if (!f) return;
  e.stopPropagation();
  ProjectFile.load(f, null);
}, true);
