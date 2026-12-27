// Riffinery - VST support through the local bridge (tools/vst_bridge.py).
// Browsers cannot load VST plugins, so a small helper hosts them (each in its own sandbox process).
// Instruments render notes into one-shots for channels; effects bake into a channel's sound.
// Each VST channel remembers plugin + note + the plugin's full state, so it can be re-rendered.
'use strict';

const Bridge = (() => {
  const url = 'http://127.0.0.1:5178';
  const st = { online: false, checked: false, plugins: [], folders: [], slots: [], busy: '', error: '', search: '' };
  const listeners = new Set();
  const emit = () => listeners.forEach(f => f());

  async function req(path, body, opts) {
    opts = opts || {};
    const init = body === undefined ? {} : { method: 'POST', body: body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? body : JSON.stringify(body) };
    init.signal = AbortSignal.timeout(opts.timeout || 120000);
    const r = await fetch(url + path, init);
    if (opts.binary && r.ok) return r.arrayBuffer();
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
  }
  let lastSig = '';
  async function check() {
    const before = lastSig;
    await probe();
    lastSig = JSON.stringify([st.online, st.slots, st.plugins.length]);
    if (lastSig !== before) emit(); // only redraw when something changed
  }
  async function probe() {
    try {
      await req('/status', undefined, { timeout: 1500 });
      const was = st.online;
      st.online = true;
      if (!was) { const p = await req('/plugins'); st.plugins = p.plugins; st.folders = p.folders; }
      const s = await req('/slots');
      st.slots = s.slots.filter(x => x.alive);
    } catch (e) { st.online = false; st.slots = []; }
    st.checked = true;
  }
  async function rescan() { const p = await req('/plugins'); st.plugins = p.plugins; st.folders = p.folders; emit(); }
  async function removeFolder(path) { const r = await req('/folders', { remove: path }); st.folders = r.folders; await rescan(); }
  async function addFolder(path) { const r = await req('/folders', { add: path }); st.folders = r.folders; await rescan(); }
  async function load(path) {
    const r = await req('/load', { path });
    await check();
    return r.slot;
  }
  const loading = new Map(); // path -> promise, so two callers never load the same plugin twice
  function slotFor(path, state) {
    const s = st.slots.find(x => x.path === path);
    if (s) return Promise.resolve(s.id);
    if (loading.has(path)) return loading.get(path);
    const p = (async () => {
      const id = await load(path);
      if (state) await req('/state', { slot: id, state });
      return id;
    })().finally(() => loading.delete(path));
    loading.set(path, p);
    return p;
  }
  const render = (slot, o) => req('/render', Object.assign({ slot }, o), { binary: true });
  const getState = async slot => (await req('/state', { slot })).state;
  const editor = (slot, open) => req('/editor', { slot, open });
  const unload = async slot => { await req('/unload', { slot }); await check(); };
  const processAudio = (slot, f32, sr) => req(`/process?slot=${slot}&channels=1&sr=${sr}&tail=1.5`, f32, { binary: true });

  setInterval(check, 3000);
  check();
  const params = async slot => (await req('/params', { slot })).params;
  const setParam = (slot, name, value) => req('/param', { slot, name, value });
  return { st, url, req, listeners, emit, check, rescan, addFolder, removeFolder, load, slotFor, render, getState, editor, unload, processAudio, params, setParam };
})();

// decode a WAV from the bridge into a stored mono sample; returns the sample id
async function storeSample(arrayBuf, name) {
  ensureAudio();
  const buf = await App.ctx.decodeAudioData(arrayBuf);
  const n = buf.length, mono = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels; }
  const id = newId('S');
  const s = { id, data: mono, rate: buf.sampleRate, name };
  App.samples.set(id, s);
  Store.put(s).catch(() => {});
  return id;
}

const GM_DRUMS = [[36, 'Kick'], [38, 'Snare'], [39, 'Clap'], [42, 'Closed Hat'], [46, 'Open Hat'], [45, 'Low Tom'], [48, 'High Tom'], [49, 'Crash'], [51, 'Ride'], [37, 'Rimshot']];

// render a VST note into a channel (new or existing)
async function vstRenderToChannel(path, pluginName, slot, o, ch) {
  const wav = await Bridge.render(slot, { note: o.note, velocity: o.velocity, length: o.length, tail: o.tail, sr: 44100 });
  const state = await Bridge.getState(slot).catch(() => null);
  const sid = await storeSample(wav, pluginName + ' ' + Midi.noteName(o.note));
  pushUndo();
  if (!ch) {
    ch = makeChannel({ type: 'sample', name: o.name || (pluginName + ' ' + Midi.noteName(o.note)), params: {} }, P().channels.length);
    P().channels.push(ch); ensureRows();
  } else if (ch.name.startsWith(pluginName + ' ') && /^[A-G]#?-?\d+$/.test(ch.name.slice(pluginName.length + 1))) {
    ch.name = pluginName + ' ' + Midi.noteName(o.note); // auto-named channel follows the note
  }
  ch.type = 'sample'; ch.sampleId = sid;
  ch.params = { tune: 0, decay: 1, tone: 1, drive: 0, snap: 0.5 };
  ch.vst = { path, name: pluginName, note: o.note, velocity: o.velocity, length: o.length, tail: o.tail, state };
  if (o.choke) ch.choke = o.choke;
  return ch;
}

async function vstRerender(ch) {
  const v = ch.vst;
  const slot = await Bridge.slotFor(v.path, v.state);
  await vstRenderToChannel(v.path, v.name, slot, v, ch);
  changed('all'); hear(ch);
}
async function vstOpenEditor(ch) {
  const slot = await Bridge.slotFor(ch.vst.path, ch.vst.state);
  await Bridge.editor(slot, true);
}

// ======================================================================
// EDITOR: VST Plugins
// ======================================================================
function createPlugins(area) {
  const body = area.body;
  body.classList.add('vstbody');
  const st = area.state;
  st.opts = st.opts || {};
  const inst = {};
  const busy = (msg) => { Bridge.st.busy = msg; Bridge.st.error = ''; Bridge.emit(); };
  const fail = (e) => { Bridge.st.busy = ''; Bridge.st.error = e.message || String(e); Bridge.emit(); };
  const done = () => { Bridge.st.busy = ''; Bridge.emit(); };
  const optsFor = s => st.opts[s.path] || (st.opts[s.path] = { note: 60, velocity: 110, length: 0.5, tail: 1.5 });

  const buildHead = () => {
    const h = area.head, B = Bridge.st;
    h.innerHTML = '';
    h.appendChild(el('span', 'pill ' + (B.online ? 'ok' : 'off'), B.online ? '● Bridge online' : (B.checked ? '○ Bridge offline' : '… checking')));
    if (!B.online) return;
    h.appendChild(btn('Rescan', 'Scan the VST3 folders again', () => Bridge.rescan().catch(fail)));
    const q = el('input', 'txt'); q.placeholder = 'Search plugins…'; q.value = B.search; q.style.width = '130px';
    q.oninput = () => { B.search = q.value; buildBody(); };
    h.appendChild(q);
    h.appendChild(btn('Folders…', 'VST3 folders the bridge scans', e => Menu.open(e.currentTarget, m => {
      Menu.head(m, 'Scanned folders');
      for (const f of B.folders) Menu.item(m, f, () => {}, { disabled: true });
      Menu.sep(m);
      Menu.item(m, 'Add folder…', () => askText('Full path of a folder with .vst3 plugins', 'C:\\Program Files\\Common Files\\VST3').then(p => { if (p) Bridge.addFolder(p).catch(fail); }), { icon: ICONS.plus });
    })));
  };

  const slotCard = s => {
    const card = el('div', 'vcard' + (s.instrument ? ' inst' : ' fx'));
    const top = el('div', 'vtop');
    top.innerHTML = `<b>${s.name}</b><span class="badge">${s.instrument ? 'INSTRUMENT' : 'EFFECT'}</span>`;
    top.appendChild(btn('Open editor', 'Show the plugin’s own window', () => Bridge.editor(s.id, true).catch(fail)));
    top.appendChild(btn('✕', 'Unload', () => Bridge.unload(s.id).catch(fail), 'ib'));
    card.appendChild(top);
    if (s.instrument) {
      const o = optsFor(s);
      const grid = el('div', 'vgrid');
      const notes = [];
      for (let n = 24; n <= 96; n++) notes.push([n, Midi.noteName(n) + (Midi.GM[n] ? ' · ' + Midi.GM[n] : '')]);
      const ns = sel(notes, o.note, v => { o.note = +v; }, 'Note to render'); grid.appendChild(el('label', '', 'Note')); grid.appendChild(ns);
      const mk = (label, key, min, max, step) => {
        const i = el('input'); i.type = 'range'; i.min = min; i.max = max; i.step = step; i.value = o[key];
        const v = el('span', 'val', o[key]);
        i.oninput = () => { o[key] = +i.value; v.textContent = o[key]; };
        grid.appendChild(el('label', '', label)); const w = el('div', 'vr'); w.appendChild(i); w.appendChild(v); grid.appendChild(w);
      };
      mk('Velocity', 'velocity', 1, 127, 1);
      mk('Hold (s)', 'length', 0.05, 4, 0.05);
      mk('Tail (s)', 'tail', 0.1, 6, 0.1);
      card.appendChild(grid);
      const row = el('div', 'btnrow');
      row.appendChild(btn('▶ Audition', 'Render and play', async () => {
        try { busy('Rendering…'); const wav = await Bridge.render(s.id, Object.assign({ sr: 44100 }, o)); ensureAudio(); const b = await App.ctx.decodeAudioData(wav); const src = App.ctx.createBufferSource(); src.buffer = b; src.connect(App.engine.masterIn); src.start(); done(); } catch (e) { fail(e); }
      }));
      row.appendChild(btn('→ New channel', 'Render this note into a new channel', async () => {
        try { busy('Rendering…'); const ch = await vstRenderToChannel(s.path, s.name, s.id, o, null); App.sel = { kind: 'chan', id: ch.id }; done(); changed('all'); hear(ch); } catch (e) { fail(e); }
      }, 'accent'));
      const selCh = selectedChannel();
      const toSel = btn('→ Selected channel', selCh ? 'Replace the sound of ' + selCh.name : 'Select a channel first', async () => {
        const c = selectedChannel(); if (!c) return;
        try { busy('Rendering…'); await vstRenderToChannel(s.path, s.name, s.id, o, c); done(); changed('all'); hear(c); } catch (e) { fail(e); }
      });
      toSel.disabled = !selCh;
      row.appendChild(toSel);
      row.appendChild(btn('Drum kit ▾', 'Render the General MIDI drum notes into channels (for drum plugins)', e => Menu.open(e.currentTarget, m => {
        Menu.head(m, 'Render GM drum map');
        Menu.item(m, 'Add as new channels', () => renderKit(s, false));
        Menu.item(m, 'Replace matching channels', () => renderKit(s, true));
      })));
      card.appendChild(row);
    } else {
      const row = el('div', 'btnrow');
      const c = selectedChannel();
      const ap = btn('Apply to selected channel', c ? 'Bake this effect into ' + c.name + '’s sound (undo with Ctrl+Z)' : 'Select a channel first', async () => {
        const ch = selectedChannel(); if (!ch) return;
        try {
          busy('Processing…');
          ensureAudio();
          const sample = ch.type === 'sample' ? App.samples.get(ch.sampleId) : null;
          const os = Voices.render(ch.type, ch.params, 44100, sample);
          const wav = await Bridge.processAudio(s.id, os, 44100);
          const sid = await storeSample(wav, ch.name + ' + ' + s.name);
          pushUndo();
          ch.type = 'sample'; ch.sampleId = sid; ch.params = { tune: 0, decay: 1, tone: 1, drive: 0, snap: 0.5 };
          ch.name = (ch.name + ' +' + s.name).slice(0, 28);
          done(); changed('all'); hear(ch);
        } catch (e) { fail(e); }
      }, 'accent');
      ap.disabled = !c;
      row.appendChild(ap);
      card.appendChild(row);
    }
    return card;
  };

  async function renderKit(s, replace) {
    const o = optsFor(s);
    try {
      for (const [note, name] of GM_DRUMS) {
        busy(`Rendering ${name}…`);
        let ch = replace ? P().channels.find(c => c.name.toLowerCase() === name.toLowerCase() || (c.vst && c.vst.note === note)) : null;
        ch = await vstRenderToChannel(s.path, s.name, s.id, Object.assign({}, o, { note, name, choke: /Hat/.test(name) ? 1 : 0 }), ch);
        if (!replace || !ch.vst) ch.name = name;
      }
      done(); changed('all');
    } catch (e) { fail(e); }
  }

  const buildBody = () => {
    const B = Bridge.st;
    body.innerHTML = '';
    if (B.busy) body.appendChild(el('div', 'vbusy', B.busy));
    if (B.error) { const e = el('div', 'verr', B.error); e.onclick = () => { B.error = ''; buildBody(); }; body.appendChild(e); }
    if (!B.online) {
      body.appendChild(el('div', 'voff', `<h3>VST plugins need the bridge</h3>
        <p>Browsers can't load VST plugins, so a small helper hosts them for this app. Each plugin runs in its own sandbox, so a crashing plugin can't take anything down.</p>
        <ol><li>It starts together with the app (Riffinery.exe or Start Riffinery.bat). To start it by hand, double-click <b>tools\\start_vst_bridge.bat</b> in the Riffinery folder.</li>
        <li>Leave its window open. This panel connects by itself.</li></ol>
        <p class="note">VST3 plugins are scanned from <code>C:\\Program Files\\Common Files\\VST3</code>; you can add more folders later.</p>`));
      return;
    }
    if (B.slots.length) {
      body.appendChild(el('h3', 'vh', 'Loaded'));
      for (const s of B.slots) body.appendChild(slotCard(s));
    }
    body.appendChild(el('h3', 'vh', `Plugins (${B.plugins.length})`));
    const q = B.search.toLowerCase();
    for (const p of B.plugins.filter(x => !q || x.name.toLowerCase().includes(q))) {
      const loaded = B.slots.some(s => s.path === p.path);
      const r = el('div', 'vrow');
      r.innerHTML = `<span class="vname">${p.name}</span><span class="note vfolder">${p.folder.replace(/^.*\\VST3\\?/, '')}</span>`;
      const b = btn(loaded ? 'Loaded' : 'Load', 'Load into a sandbox', async () => {
        try { busy('Loading ' + p.name + '…'); await Bridge.load(p.path); done(); } catch (e) { fail(e); }
      }, loaded ? '' : 'accent');
      b.disabled = loaded;
      r.appendChild(b);
      body.appendChild(r);
    }
  };

  const onBridge = () => { buildHead(); buildBody(); };
  Bridge.listeners.add(onBridge);
  inst.destroy = () => Bridge.listeners.delete(onBridge);
  inst.render = kind => { if (kind === 'all' || kind === 'select') { buildHead(); buildBody(); } };
  return inst;
}

// ======================================================================
// EDITOR: MIDI
// ======================================================================
function createMidiPanel(area) {
  area.body.classList.add('insbody');
  const box = el('div', 'ins');
  area.body.appendChild(box);
  area.head.appendChild(el('span', 'midiled'));
  area.head.appendChild(el('span', 'hlabel', 'Keyboards & pad controllers'));
  const upd = () => Midi.settings(box);
  Midi.listeners.add(upd);
  upd();
  return { destroy: () => Midi.listeners.delete(upd), render: k => { if (k === 'all') upd(); } };
}

// ======================================================================
// VST piano-roll sequences: the bridge renders each piano-roll row of a VST channel through the plugin.
// Until a render arrives the row plays the channel's one-shot, pitched. Renders are kept in IndexedDB.
// ======================================================================
const VstSeq = (() => {
  const cache = new Map(), pending = new Set();
  const st = { busy: 0, error: '', last: '' };
  const listeners = new Set();
  const emit = () => listeners.forEach(f => f());
  const key = (ch, row, P) => JSON.stringify([ch.vst.path, ch.sampleId, row.notes, row.len, P.bpm, P.swing]);
  const hash = s => { let h = 5381, h2 = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h = (h * 33) ^ c; h2 = (h2 * 31) ^ c; } return (h >>> 0).toString(36) + (h2 >>> 0).toString(36); };
  // a playlist clip of a VST part whose knobs are automated is rendered whole, knobs moving.
  // Returns null when nothing about this channel is automated. The curves are sampled every 1/4 step.
  function clipPlan(ch, row, P, clip) {
    if (P.autoRead === false || !P.automation) return null;
    const lanes = P.automation.filter(l => l.type === 'vst' && l.read !== false && l.points.length && l.id.startsWith(ch.id + '|'));
    if (!lanes.length) return null;
    const sd = 60 / P.bpm / 4, len = row.len, off = clip.offset || 0, events = [];
    for (let L = Math.floor(off / len) * len; L < off + clip.len; L += len) {
      for (const n of row.notes || []) {
        if (n.s >= len) continue;
        const at = L + n.s - off;
        if (at < 0 || at >= clip.len) continue;
        events.push({ note: n.k, vel: Math.round(n.v * 127), t: Engine.noteTime(n.s, sd, P.swing) + (L - off) * sd, len: n.l * sd });
      }
    }
    const auto = lanes.map(l => {
      const pts = [];
      for (let q = 0; q <= clip.len * 4; q++) pts.push([+(q / 4 * sd).toFixed(4), Math.round(autoEval(l, clip.start + q / 4) * 1000) / 1000]);
      return { name: l.id.slice(ch.id.length + 1), pts };
    });
    const k = JSON.stringify(['clip', ch.vst.path, ch.sampleId, P.bpm, P.swing, clip.len, events, auto]);
    return { k, events, auto, duration: clip.len * sd };
  }
  const plans = new Map(); // memo: same inputs give the same key without rebuilding
  function clipKey(ch, row, P, clip) {
    const sig = JSON.stringify([ch.id, row.notes, row.len, P.bpm, P.swing, clip.start, clip.len, clip.offset, P.autoRead, (P.automation || []).filter(l => l.type === 'vst' && l.id.startsWith(ch.id + '|')).map(l => [l.read, l.points])]);
    if (plans.has(sig)) return plans.get(sig);
    const pl = clipPlan(ch, row, P, clip), k = pl ? pl.k : null;
    plans.set(sig, k);
    if (plans.size > 400) plans.delete(plans.keys().next().value);
    return k;
  }
  let t = 0;
  function sync() { clearTimeout(t); t = setTimeout(run, 300); }
  function run() {
    const proj = P(); if (!proj) return;
    const live = new Set();
    for (const p of proj.patterns) for (const ch of proj.channels) {
      const row = p.rows[ch.id];
      if (!ch.vst || !row || !row.piano || !(row.notes || []).length) continue;
      const k = key(ch, row, proj);
      live.add(k);
      if (!cache.has(k) && !pending.has(k)) job(k, ch, row.notes.slice(), row.len, proj.bpm, proj.swing);
    }
    // automated VST parts in the playlist
    for (const c of proj.playlist.clips) {
      const p = c.pattern && proj.patterns.find(x => x.id === c.pattern);
      if (!p) continue;
      for (const ch of proj.channels) {
        const row = p.rows[ch.id];
        if (!ch.vst || !row || !row.piano || !(row.notes || []).length) continue;
        const pl = clipPlan(ch, row, proj, c);
        if (!pl) continue;
        live.add(pl.k);
        if (!cache.has(pl.k) && !pending.has(pl.k)) job(pl.k, ch, null, 0, 0, 0, pl);
      }
    }
    // renders for other tempos stay a while (tempo automation flips between them)
    for (const k of [...cache.keys()]) if (cache.size > 48 && !live.has(k)) cache.delete(k);
  }
  async function job(k, ch, notes, len, bpm, swing, plan) {
    pending.add(k);
    const id = 'seq:' + hash(k);
    try {
      const rec = await Store.get(id).catch(() => null);
      if (rec && rec.data) { cache.set(k, rec.data); return; }
      if (!Bridge.st.online) return;
      st.busy++; st.last = ch.vst.name; st.error = ''; emit();
      try {
        const slot = await Bridge.slotFor(ch.vst.path, ch.vst.state);
        let wav;
        if (plan) wav = await Bridge.renderSeq(slot, { events: plan.events, duration: plan.duration, tail: 2, sr: 44100, auto: plan.auto });
        else {
          const sd = 60 / bpm / 4;
          const events = notes.filter(n => n.s < len).map(n => ({ note: n.k, vel: Math.round(n.v * 127), t: Engine.noteTime(n.s, sd, swing), len: n.l * sd }));
          wav = await Bridge.renderSeq(slot, { events, duration: len * sd, tail: 2, sr: 44100 });
        }
        ensureAudio();
        const buf = await App.ctx.decodeAudioData(wav);
        const L = buf.getChannelData(0).slice(), R = (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice();
        const data = { L, R, sr: buf.sampleRate };
        cache.set(k, data);
        Store.put({ id, data }).catch(() => {});
      } finally { st.busy--; }
    } catch (e) { st.error = e.message; }
    finally { pending.delete(k); emit(); }
  }
  return { key, clipKey, has: k => cache.has(k), get: k => cache.get(k), sync, st, listeners, pending };
})();
Bridge.renderSeq = (slot, o) => fetch('http://127.0.0.1:5178/render_seq', { method: 'POST', body: JSON.stringify(Object.assign({ slot }, o)), signal: AbortSignal.timeout(300000) })
  .then(async r => { if (!r.ok) throw new Error((await r.json()).error || r.statusText); return r.arrayBuffer(); });
Bridge.listeners.add(() => { if (Bridge.st.online) VstSeq.sync(); });
