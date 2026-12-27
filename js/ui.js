// Riffinery - application: project model, undo, audio, and the editors that live in screen areas.
'use strict';

const COLORS = ['#39ff6a', '#ffb703', '#ff5d8f', '#4cc9f0', '#c77dff', '#f77f00', '#90e0ef', '#e9ff70', '#ff7b54', '#7bdff2', '#b8f2e6', '#ffd6a5'];
const PAT_COLORS = ['#3fbf6a', '#d9822b', '#b05fd6', '#3b8fd9', '#d94f6b', '#c9b82e', '#2fb5a8', '#8f7ad9'];

const App = {
  project: null, ctx: null, engine: null, samples: new Map(), screen: null,
  sel: { kind: 'none' }, drawMode: 'steps', plTool: 'draw', plSel: new Set(), songPos: 0,
};
let uid = 1;
const newId = p => p + Date.now().toString(36) + (uid++).toString(36);

// ======================================================================
// model
// ======================================================================
const newStep = () => ({ on: false, v: 0.8, chance: 1, ratchet: 1, nudge: 0, pan: 0 });
const emptyRow = len => ({ len, steps: Array.from({ length: len }, newStep), lanes: [] });
const P = () => App.project;
const curPat = () => P().patterns.find(p => p.id === P().curPattern) || P().patterns[0];
const findChan = id => P().channels.find(c => c.id === id);
function rowOf(ch, p) { p = p || curPat(); if (!p.rows[ch.id]) p.rows[ch.id] = emptyRow(p.len); return p.rows[ch.id]; }
function ensureRows() { for (const p of P().patterns) for (const ch of P().channels) rowOf(ch, p); if (!P().automation) P().automation = []; }

function makeChannel(def, i) {
  return { id: newId('C'), name: def.name, type: def.type, params: Object.assign({}, def.params), vol: 0.8, pan: 0, mute: false, solo: false, choke: def.choke || 0, sampleId: null, color: COLORS[i % COLORS.length] };
}
function newPattern(name, len) {
  const p = P();
  const n = p ? p.patterns.length : 0;
  const pat = { id: newId('P'), name: name || 'Pattern ' + (n + 1), color: PAT_COLORS[n % PAT_COLORS.length], len: len || 16, rows: {}, master: { lanes: [], fxMute: false } };
  if (p) for (const ch of p.channels) pat.rows[ch.id] = emptyRow(pat.len);
  return pat;
}
function defaultPlaylist(pid) {
  const tracks = [1, 2, 3, 4].map(i => ({ id: newId('K'), name: 'Track ' + i, mute: false }));
  return { tracks, clips: pid ? [{ id: newId('X'), track: tracks[0].id, pattern: pid, start: 0, len: 64, offset: 0 }] : [] };
}
function projectFromKit(name) {
  const k = Kits.KITS[name];
  const proj = { version: 2, bpm: k.bpm, swing: k.swing, kit: name, mode: 'pattern', master: { vol: 0.85 }, channels: [], patterns: [], curPattern: null, playlist: null };
  App.project = proj;
  const pat = newPattern('Pattern 1', 16);
  k.rows.forEach((r, i) => {
    const ch = makeChannel(r[0], i); ch.vol = r[2]; ch.pan = r[3] || 0;
    proj.channels.push(ch);
    pat.rows[ch.id] = { len: 16, steps: Kits.parsePattern(r[1], 16).map(s => Object.assign(newStep(), s)), lanes: [] };
  });
  proj.patterns.push(pat);
  proj.curPattern = pat.id;
  proj.playlist = defaultPlaylist(pat.id);
  return proj;
}
// older single-pattern projects
function migrate(v1) {
  const pat = { id: newId('P'), name: 'Pattern 1', color: PAT_COLORS[0], len: v1.len || 16, rows: {}, master: { lanes: (v1.master && v1.master.lanes) || [], fxMute: false } };
  const channels = v1.tracks.map(t => {
    pat.rows[t.id] = { len: t.len, steps: t.steps.map(s => Object.assign(newStep(), s)), lanes: t.lanes || [] };
    return { id: t.id, name: t.name, type: t.type, params: t.params, vol: t.vol, pan: t.pan, mute: t.mute, solo: t.solo, choke: t.choke || 0, sampleId: t.sampleId, color: t.color };
  });
  return { version: 2, bpm: v1.bpm, swing: v1.swing, kit: v1.kit, mode: 'pattern', master: { vol: (v1.master && v1.master.vol) || 0.85 }, channels, patterns: [pat], curPattern: pat.id, playlist: defaultPlaylist(pat.id) };
}
// load a kit's sounds; channels keep their ids by position so other patterns keep their beats
function applyKit(name) {
  const k = Kits.KITS[name], proj = P(), pat = curPat();
  pushUndo();
  const old = proj.channels;
  proj.channels = k.rows.map((r, i) => {
    const ch = makeChannel(r[0], i);
    if (old[i]) ch.id = old[i].id;
    ch.vol = r[2]; ch.pan = r[3] || 0;
    return ch;
  });
  ensureRows();
  k.rows.forEach((r, i) => {
    const row = rowOf(proj.channels[i], pat);
    row.len = pat.len;
    row.steps = Kits.parsePattern(r[1], pat.len).map(s => Object.assign(newStep(), s));
  });
  proj.kit = name; proj.bpm = k.bpm; proj.swing = k.swing;
  App.sel = { kind: 'none' };
  changed('all');
  undoToast('Loaded the kit ' + name + ' into ' + pat.name);
}

// ======================================================================
// undo / save / refresh
// ======================================================================
const undoStack = [], redoStack = [];
const snapshot = () => JSON.stringify(App.project);
function pushUndo() { undoStack.push(snapshot()); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; }
function undo() { if (!undoStack.length) return; redoStack.push(snapshot()); App.project = JSON.parse(undoStack.pop()); fixSel(); changed('all'); }
function redo() { if (!redoStack.length) return; undoStack.push(snapshot()); App.project = JSON.parse(redoStack.pop()); fixSel(); changed('all'); }
let saveT = 0;
// big VST plugin states live in IndexedDB; the autosaved project only keeps a reference
function autosave() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    const proj = JSON.parse(snapshot());
    for (const ch of proj.channels) {
      if (!ch.vst || !ch.vst.state) continue;
      const key = 'vst:' + ch.sampleId;
      Store.put({ id: key, data: ch.vst.state }).catch(() => {});
      ch.vst.stateRef = key; ch.vst.state = null;
    }
    try { localStorage.setItem('tibdaw.project2', JSON.stringify(proj)); } catch (e) { console.warn('Autosave failed (browser storage full). Use Save to keep your work.'); }
    Disk.changed(); // and into the projects folder, a moment later
    ProjectFile.title();
  }, 400);
}
// kind: 'all' rebuilds every editor, 'steps' repaints cells and clip previews, 'values' refreshes controls
function changed(kind) {
  kind = kind || 'all';
  if (kind === 'steps') refreshCells();
  if (App.engine && (kind === 'all' || kind === 'playlist')) App.engine.syncTracks();
  App.screen.renderAll(kind);
  autosave();
  VstSeq.sync();
  Midi.paintTarget();
}
function findLane(id) {
  const pat = curPat();
  for (const ch of P().channels) { const row = pat.rows[ch.id]; const l = row && row.lanes.find(x => x.id === id); if (l) return { lane: l, owner: ch, row }; }
  const l = pat.master.lanes.find(x => x.id === id);
  return l ? { lane: l, owner: null } : null;
}
function fixSel() {
  if (App.sel.kind === 'chan' && !findChan(App.sel.id)) App.sel = { kind: 'none' };
  if (App.sel.kind === 'lane' && !findLane(App.sel.id)) App.sel = { kind: 'none' };
  if (App.sel.kind === 'track' && !trackById(App.sel.id)) App.sel = { kind: 'none' };
  if (App.sel.kind === 'tlane' && !findTrackLane(App.sel.id)) App.sel = { kind: 'none' };
  const ids = new Set(P().playlist.clips.map(c => c.id));
  for (const id of [...App.plSel]) if (!ids.has(id)) App.plSel.delete(id);
}
function select(sel) { App.sel = sel; changed('select'); }
function selectedChannel() {
  if (App.sel.kind === 'chan') return findChan(App.sel.id);
  if (App.sel.kind === 'lane') { const f = findLane(App.sel.id); return f && f.owner; }
  if (App.sel.kind === 'track' || App.sel.kind === 'tlane') {
    const t = App.sel.kind === 'track' ? trackById(App.sel.id) : (findTrackLane(App.sel.id) || {}).track;
    return t && t.ch ? findChan(t.ch) || null : null;
  }
  return null;
}

// ======================================================================
// audio
// ======================================================================
function ensureAudio() {
  if (!App.ctx) {
    const A = Settings.get('audio');
    App.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: A.latency });
    App.ctxLatency = A.latency;
    if (A.sinkId && App.ctx.setSinkId) App.ctx.setSinkId(A.sinkId).catch(() => {});
    App.engine = new Engine(App.ctx, () => App.project, App.samples);
  }
  if (App.ctx.state === 'suspended') App.ctx.resume();
}
function togglePlay() {
  ensureAudio();
  if (App.engine.playing) App.engine.stop();
  else { syncMetro(); const ci = +Settings.get('transport').countIn; App.engine.start(App.songPos, Midi.st.rec && ci > 0 ? ci : 0); }
  App.screen.renderAll('transport');
  AudioIn.sync();
  Auto.loop();
}
function restartIfPlaying() { if (App.engine && App.engine.playing) { App.engine.stop(); App.engine.start(App.songPos); } }
function hear(ch) { if (!ch) return; ensureAudio(); App.engine.audition(ch); }

let taps = [];
function tap() {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 2000) taps = [];
  taps.push(now);
  if (taps.length > 8) taps.shift();
  if (taps.length >= 2) {
    const d = (taps[taps.length - 1] - taps[0]) / (taps.length - 1);
    const bpm = Math.round(60000 / d);
    if (bpm >= 50 && bpm <= 220) { P().bpm = bpm; changed('values'); }
  }
  document.querySelectorAll('.tapbtn').forEach(b => { b.classList.add('flash'); setTimeout(() => b.classList.remove('flash'), 90); });
}

// ======================================================================
// shared widgets
// ======================================================================
function btn(html, title, fn, cls) { const b = el('button', cls || '', html); if (title) b.title = title; if (fn) b.onclick = fn; return b; }
function sel(options, value, fn, title) {
  const s = el('select');
  for (const o of options) { const [v, l] = Array.isArray(o) ? o : [o, o]; const op = el('option', '', l); op.value = v; if (String(v) === String(value)) op.selected = true; s.appendChild(op); }
  if (title) s.title = title;
  s.onchange = () => { fn(s.value); s.blur(); };
  return s;
}
function seg(items, value, fn) {
  const d = el('div', 'seg');
  for (const [v, label, title] of items) { const b = btn(label, title, () => fn(v), v === value ? 'on' : ''); b.dataset.v = v; d.appendChild(b); }
  d.set = v => d.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  return d;
}
const sepEl = () => el('span', 'hsep');
// pattern picker: click = list + options, double-click = rename in place
const PAT_PALETTE = ['#3fbf6a', '#2fb5a8', '#3b8fd9', '#5b6ee8', '#8f7ad9', '#b05fd6', '#d94fa8', '#d94f6b', '#e0503a', '#d9822b', '#c9b82e', '#8fbf3f', '#7d8b94', '#c8ccd0'];
function setPatColor(p, c) { pushUndo(); p.color = c; changed('all'); }
function colorGrid(m, cur, pick) {
  const g = el('div', 'cgrid');
  for (const c of PAT_PALETTE) { const b = el('button', 'csw' + (c === cur ? ' on' : '')); b.style.background = c; b.title = c; b.onclick = () => { Menu.close(); pick(c); }; g.appendChild(b); }
  const custom = el('input'); custom.type = 'color'; custom.value = cur; custom.title = 'Any colour';
  custom.onchange = () => { Menu.close(); pick(custom.value); };
  g.appendChild(custom);
  m.appendChild(g);
}
function inlineRename(node, value, done) {
  const inp = el('input', 'txt inlrn'); inp.value = value;
  const r = node.getBoundingClientRect();
  Object.assign(inp.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: Math.max(120, r.width) + 'px', height: r.height + 'px', zIndex: 60 });
  document.body.appendChild(inp); inp.focus(); inp.select();
  let fin = false;
  const end = ok => { if (fin) return; fin = true; const v = inp.value.trim(); inp.remove(); if (ok && v && v !== value) done(v.slice(0, 32)); };
  inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); };
  inp.onblur = () => end(true);
}
function renamePattern(p, node) { inlineRename(node, p.name, v => { pushUndo(); p.name = v; changed('all'); }); }
function patternSelect(onPick) {
  const p = curPat();
  const b = btn(`<span class="pchip"></span><span class="pname">${p.name}</span><span class="caret">▾</span>`, 'Pattern: click to pick, double-click to rename', null, 'patbtn');
  b.style.setProperty('--c', p.color);
  let t = 0;
  b.onclick = () => { clearTimeout(t); t = setTimeout(() => patternPickMenu(b, onPick), 230); };
  b.ondblclick = () => { clearTimeout(t); Menu.close(); renamePattern(p, b); };
  return b;
}
function patternPickMenu(anchor, onPick) {
  Menu.open(anchor, m => {
    Menu.head(m, 'Patterns');
    for (const p of P().patterns) {
      const d = Menu.item(m, p.name, () => { P().curPattern = p.id; fixSel(); if (onPick) onPick(p.id); changed('all'); }, { color: p.color, on: p.id === P().curPattern });
      d.ondblclick = () => { Menu.close(); P().curPattern = p.id; changed('all'); setTimeout(() => { const pb = document.querySelector('.patbtn'); if (pb) renamePattern(p, pb); }, 0); };
    }
    Menu.sep(m);
    Menu.item(m, 'New pattern', patNew, { icon: ICONS.plus });
    Menu.item(m, 'Clone pattern', patClone, { icon: ICONS.clone });
    Menu.item(m, 'Rename… <span class="note">(double-click)</span>', () => renamePattern(curPat(), anchor), { icon: ICONS.rename });
    Menu.sub(m, 'Colour', sm => colorGrid(sm, curPat().color, c => setPatColor(curPat(), c)), { color: curPat().color });
    Menu.item(m, 'Delete pattern', patDelete, { icon: ICONS.trash, disabled: P().patterns.length < 2 });
  });
}
function paramRow(parent, spec, value, onChange) {
  const r = el('div', 'prm');
  r.appendChild(el('label', '', spec.label));
  if (spec.type === 'select') {
    const s = el('select');
    for (const [v, l] of spec.options) { const o = el('option', '', l); o.value = v; if (String(v) === String(value)) o.selected = true; s.appendChild(o); }
    s.onchange = () => { pushUndo(); const raw = s.value; onChange(isNaN(+raw) ? raw : +raw); s.blur(); };
    r.appendChild(s);
  } else if (spec.log) {
    // frequencies and times: the slider moves along a log scale (position 0..1000), so 20 Hz-200 Hz gets as much room as 2-20 kHz
    const lo = spec.min, hi = spec.max, k = Math.log(hi / lo);
    const toPos = x => Math.round(Math.log(Math.max(lo, Math.min(hi, x)) / lo) / k * 1000);
    const fromPos = p => { const x = lo * Math.exp(k * p / 1000); return spec.step >= 1 ? Math.round(x) : Math.round(x * 100) / 100; };
    const i = el('input'); i.type = 'range'; i.min = 0; i.max = 1000; i.step = 1; i.value = toPos(value);
    const v = el('span', 'val', fmt(value, spec));
    i.onpointerdown = () => pushUndo();
    i.oninput = () => { const x = fromPos(+i.value); v.textContent = fmt(x, spec); onChange(x); };
    if (spec.def !== undefined) i.dataset.def = toPos(spec.def);
    i._fmt = p => fmt(fromPos(p), spec);
    i._shown = x => { v.textContent = fmt(x, spec); };
    i._toPos = toPos;
    i._parse = raw => { const t = String(raw).trim().toLowerCase().replace(',', '.'); const n = parseFloat(t); return isFinite(n) ? toPos(/k/.test(t) ? n * 1000 : n) : NaN; };
    r.appendChild(i); r.appendChild(v);
    parent.appendChild(r);
    return i;
  } else {
    const i = el('input'); i.type = 'range'; i.min = spec.min; i.max = spec.max; i.step = spec.step; i.value = value;
    const v = el('span', 'val', fmt(value, spec));
    i.onpointerdown = () => pushUndo();
    i.oninput = () => { v.textContent = i._fmt(+i.value); onChange(+i.value); };
    if (spec.def !== undefined) i.dataset.def = spec.def;
    i._fmt = x => fmt(x, spec);
    i._shown = x => { v.textContent = i._fmt(x); };
    if (spec.unit === ' dB' || spec.unit === ' st') i._parse = raw => parseFloat(String(raw).replace(',', '.'));
    r.appendChild(i); r.appendChild(v);
    parent.appendChild(r);
    if (spec.unit === '%') Sliders.pct(i);
    i._shown(+i.value);
    return i;
  }
  parent.appendChild(r);
}
// how an automation value reads in tooltips
function autoFmt(l, I, x) {
  if (l.type === 'tempo') return Math.round(x) + ' BPM';
  if (l.type.endsWith('pan')) return Math.abs(x) < 0.01 ? 'C' : (x < 0 ? 'L ' : 'R ') + Math.round(Math.abs(x) * 100);
  if (l.type === 'fx') return fmt(x, I);
  return Math.round(x * 100) + '%';
}
function fmt(v, spec) {
  if (spec.unit === ' Hz' && v >= 1000) return (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz';
  if (spec.unit === ' ms' && v >= 1000) return (v / 1000).toFixed(2) + ' s';
  if (spec.unit === '%') return Math.round(v * 100) + '%';
  if (spec.unit === ' dB') return (v > 0 ? '+' : '') + (+v).toFixed(Math.abs(v) < 10 && spec.step < 1 ? 1 : 0) + ' dB';
  return (spec.step >= 1 ? Math.round(v) : (+v).toFixed(2)) + (spec.unit || '');
}

// ======================================================================
// step cells (shared by rack + master editors)
// ======================================================================
function stepCells(container, n, kind, owner, laneId) {
  container.innerHTML = '';
  for (let i = 0; i < n; i++) {
    const c = el('div', 'cell' + (i % 4 === 0 && i ? ' b4' : '') + (Math.floor(i / 4) % 2 === 0 ? ' beat' : ''));
    c.dataset.i = i; c.dataset.kind = kind; c.dataset.owner = owner || ''; if (laneId) c.dataset.lane = laneId;
    c.innerHTML = '<div class="bar"></div><div class="pb"></div><div class="tag"></div>';
    container.appendChild(c);
  }
}
function paintTrackCell(c, s) {
  const m = App.drawMode;
  c.classList.toggle('on', s.on);
  c.classList.toggle('chance', s.on && s.chance < 1);
  const [bar, pb, tag] = c.children;
  let h = 0, txt = '';
  pb.style.height = '0';
  if (s.on) {
    if (m === 'chance') { h = 1 - s.chance; txt = Math.round(s.chance * 100); }
    else if (m === 'nudge') { txt = s.nudge ? (s.nudge > 0 ? '+' : '') + Math.round(s.nudge * 100) : ''; }
    else if (m === 'pan') {
      const pn = s.pan || 0;
      if (pn < 0) { pb.style.top = (50 + pn * 50) + '%'; pb.style.height = (-pn * 50) + '%'; }
      else { pb.style.top = '50%'; pb.style.height = (pn * 50) + '%'; }
      txt = Math.abs(pn) < 0.01 ? 'C' : (pn < 0 ? 'L' : 'R') + Math.round(Math.abs(pn) * 100);
    } else { h = 1 - s.v; if (m === 'vel') txt = Math.round(s.v * 100); }
    if (s.ratchet > 1 && (m === 'steps' || m === 'ratchet')) txt = '×' + s.ratchet;
  }
  bar.style.height = (h * 100) + '%';
  tag.textContent = txt;
}
function paintLaneCell(c, s) {
  c.classList.toggle('on', s.on);
  c.children[0].style.height = s.on ? ((1 - s.v) * 100) + '%' : '0';
  c.children[2].textContent = s.on && App.drawMode === 'vel' ? Math.round(s.v * 100) : '';
}
function cellStep(c) {
  const i = +c.dataset.i;
  if (c.dataset.kind === 'track') { const ch = findChan(c.dataset.owner); return ch && rowOf(ch).steps[i]; }
  if (c.dataset.kind === 'lane') { const f = findLane(c.dataset.lane); return f && f.lane.steps[i]; }
  return null;
}
function refreshCells() {
  document.querySelectorAll('.cell[data-kind="track"], .cell[data-kind="lane"]').forEach(c => {
    const s = cellStep(c);
    if (!s) return;
    if (c.dataset.kind === 'track') paintTrackCell(c, s); else paintLaneCell(c, s);
  });
  document.querySelectorAll('.rackbody').forEach(b => b.classList.toggle('panmode', App.drawMode === 'pan'));
}
function setDrawMode(m) { App.drawMode = m; refreshCells(); App.screen.renderAll('mode'); }

let drag = null;
function cellValueFromY(c, y) { const r = c.getBoundingClientRect(); return Math.max(0, Math.min(1, 1 - (y - r.top) / r.height)); }
const rowKey = c => c.dataset.kind + ':' + (c.dataset.lane || c.dataset.owner);
function applyEdit(c, y, first) {
  const s = cellStep(c);
  if (!s) return;
  const lane = c.dataset.kind === 'lane', m = App.drawMode;
  if (m === 'steps' || (lane && m !== 'vel')) {
    if (first) drag.paint = drag.erase ? false : !s.on;
    s.on = drag.paint;
  } else if (m === 'ratchet') {
    if (!first) return;
    if (drag.erase) s.on = false;
    else if (!s.on) { s.on = true; s.ratchet = 2; } else s.ratchet = s.ratchet >= 4 ? 1 : s.ratchet + 1;
  } else {
    if (drag.erase) { s.on = false; }
    else {
      s.on = true;
      const v = cellValueFromY(c, y);
      if (m === 'vel') s.v = Math.max(0.05, Math.round(v * 100) / 100);
      else if (m === 'chance') s.chance = Math.max(0.05, Math.round(v * 20) / 20);
      else if (m === 'nudge') s.nudge = Math.round((v * 2 - 1) * 20) / 20;
      else if (m === 'pan') { let pn = Math.round((1 - 2 * v) * 20) / 20; if (Math.abs(pn) < 0.08) pn = 0; s.pan = pn; } // up = left, down = right
    }
  }
  if (lane) paintLaneCell(c, s); else paintTrackCell(c, s);
}
function bindCellEditing() {
  document.addEventListener('contextmenu', e => { if (e.target.closest('.cell, .pl-clips')) e.preventDefault(); });
  document.addEventListener('pointerdown', e => {
    const c = e.target.closest('.cell');
    if (!c || !(c.dataset.kind === 'track' || c.dataset.kind === 'lane')) return;
    e.preventDefault();
    pushUndo();
    drag = { row: rowKey(c), erase: e.button === 2, paint: true, last: c };
    applyEdit(c, e.clientY, true);
    if (c.dataset.kind === 'track' && App.drawMode === 'steps' && cellStep(c).on && !(App.engine && App.engine.playing)) hear(findChan(c.dataset.owner));
  });
  window.addEventListener('pointermove', e => {
    if (!drag) return;
    const t = document.elementFromPoint(e.clientX, e.clientY);
    const cell = t && t.closest && t.closest('.cell');
    if (!cell || rowKey(cell) !== drag.row) return;
    const m = App.drawMode;
    if (cell === drag.last && (m === 'steps' || m === 'ratchet')) return;
    const a = +drag.last.dataset.i, b = +cell.dataset.i;
    if (Math.abs(b - a) > 1 && m !== 'ratchet' && cell.parentNode === drag.last.parentNode) {
      const cells = cell.parentNode.children, dir = Math.sign(b - a);
      for (let i = a + dir; i !== b; i += dir) applyEdit(cells[i], e.clientY, false);
    }
    drag.last = cell;
    applyEdit(cell, e.clientY, false);
  });
  window.addEventListener('pointerup', () => { if (drag) { drag = null; changed('steps'); } });
}

// ======================================================================
// menus shared by editors
// ======================================================================
function presetsByType(m, onPick) {
  const cols = el('div', 'cols');
  const groups = { slice: 'Chop & Glitch', mod: 'Shape', send: 'Throws' };
  for (const kind of Object.keys(groups)) {
    const col = el('div');
    Menu.head(col, groups[kind]);
    for (const [type, T] of Object.entries(FX.TYPES)) {
      if (T.kind !== kind) continue;
      for (const pr of FX.PRESETS.filter(p => p[1] === type)) Menu.item(col, pr[0], () => onPick(pr[0]), { color: T.color });
    }
    cols.appendChild(col);
  }
  m.appendChild(cols);
}
function addFxMenu(anchor, ch) {
  Menu.open(anchor, m => presetsByType(m, name => {
    pushUndo();
    const pat = curPat(), list = ch ? rowOf(ch).lanes : pat.master.lanes;
    const lane = FX.newLane(name, ch ? rowOf(ch).len : pat.len);
    list.push(lane);
    App.sel = { kind: 'lane', id: lane.id };
    changed('all');
  }));
}
function presetMenu(anchor, lane, list) {
  Menu.open(anchor, m => presetsByType(m, name => {
    pushUndo();
    const fresh = FX.newLane(name, lane.steps.length);
    if (fresh.type === lane.type) { lane.preset = name; lane.params = fresh.params; }
    else {
      fresh.steps = lane.steps; fresh.enabled = lane.enabled;
      list[list.indexOf(lane)] = fresh;
      if (App.sel.id === lane.id) App.sel.id = fresh.id;
    }
    changed('all');
  }));
}
const FILLS = {
  'Every step': () => true, 'Every 2nd': i => i % 2 === 0, 'Every 4th': i => i % 4 === 0, 'Every 8th': i => i % 8 === 0,
  'Off-beats': i => i % 4 === 2, 'Last beat': (i, n) => i >= n - 4, 'Last 2 steps': (i, n) => i >= n - 2, 'Second half': (i, n) => i >= n / 2,
};
function laneToolsMenu(anchor, lane) {
  Menu.open(anchor, m => {
    Menu.head(m, 'Fill');
    for (const [k, f] of Object.entries(FILLS)) Menu.item(m, k, () => { pushUndo(); lane.steps.forEach((s, i) => { s.on = f(i, lane.steps.length); s.v = 1; }); changed('steps'); });
    Menu.head(m, 'Edit');
    Menu.item(m, 'Invert', () => { pushUndo(); lane.steps.forEach(s => { s.on = !s.on; }); changed('steps'); });
    Menu.item(m, 'Random (25%)', () => { pushUndo(); lane.steps.forEach(s => { s.on = Math.random() < 0.25; }); changed('steps'); });
    Menu.item(m, 'Ramp intensity up', () => { pushUndo(); const n = lane.steps.length; lane.steps.forEach((s, i) => { s.v = 0.15 + 0.85 * i / (n - 1); }); changed('steps'); });
    Menu.item(m, 'Shift right', () => { pushUndo(); lane.steps.unshift(lane.steps.pop()); changed('steps'); });
    Menu.item(m, 'Shift left', () => { pushUndo(); lane.steps.push(lane.steps.shift()); changed('steps'); });
    Menu.item(m, 'Clear', () => { pushUndo(); lane.steps.forEach(s => { s.on = false; }); changed('steps'); });
  });
}
function resizeSteps(arr, n, make) { return Array.from({ length: n }, (_, i) => arr[i] || Object.assign(make ? make() : {}, arr[i % arr.length])); }
function setRowLen(row, n) {
  row.steps = resizeSteps(row.steps, n);
  for (const l of row.lanes) l.steps = resizeSteps(l.steps, n);
  row.len = n;
}
function euclid(k, n, rot) { const out = []; for (let i = 0; i < n; i++) out.push(((i + rot) * k) % n < k); return out; }

function chanToolsMenu(anchor, ch) {
  const row = rowOf(ch);
  Menu.open(anchor, m => {
    Menu.head(m, 'Piano roll');
    if (row.piano) { Menu.item(m, 'Open piano roll', () => openPianoRoll(ch), { icon: ICONS.pianoroll }); Menu.item(m, 'Back to step sequencer', () => { toSteps(ch); changed('all'); }); }
    else Menu.item(m, 'Send to piano roll (play it with keys)', () => { toPiano(ch); openPianoRoll(ch); }, { icon: ICONS.pianoroll });
    Menu.head(m, 'Fill');
    for (const [k, f] of Object.entries(FILLS)) Menu.item(m, k, () => { pushUndo(); row.steps.forEach((s, i) => { s.on = f(i, row.len); }); changed('steps'); });
    Menu.head(m, 'Edit');
    Menu.item(m, 'Euclidean…', () => select({ kind: 'chan', id: ch.id, focus: 'euclid' }));
    Menu.item(m, 'Invert', () => { pushUndo(); row.steps.forEach(s => { s.on = !s.on; }); changed('steps'); });
    Menu.item(m, 'Humanize velocity', () => { pushUndo(); row.steps.forEach(s => { s.v = Math.max(0.2, Math.min(1, s.v + (Math.random() - 0.5) * 0.3)); }); changed('steps'); });
    Menu.item(m, 'Spread pan L/R', () => { pushUndo(); let k = 0; row.steps.forEach(s => { if (s.on) s.pan = (k++ % 2 ? 0.6 : -0.6); }); changed('steps'); });
    Menu.item(m, 'Random (30%)', () => { pushUndo(); row.steps.forEach(s => { s.on = Math.random() < 0.3; s.v = 0.5 + Math.random() * 0.5; }); changed('steps'); });
    Menu.item(m, 'Shift right', () => { pushUndo(); row.steps.unshift(row.steps.pop()); changed('steps'); });
    Menu.item(m, 'Shift left', () => { pushUndo(); row.steps.push(row.steps.shift()); changed('steps'); });
    Menu.item(m, 'Clear steps', () => { pushUndo(); row.steps = row.steps.map(newStep); changed('all'); });
    Menu.head(m, 'Channel');
    Menu.item(m, 'Rename…', () => { const nb = document.querySelector(`.track[data-chan="${ch.id}"] .head .name`); if (nb) renameChannel(ch, nb); }, { icon: ICONS.rename, key: 'F2' });
    Menu.item(m, 'Duplicate channel', () => dupChannel(ch), { key: 'Ctrl+D' });
    Menu.item(m, 'Move up', () => { const a = P().channels, i = a.indexOf(ch); if (i > 0) { pushUndo(); a.splice(i, 1); a.splice(i - 1, 0, ch); changed('all'); } });
    Menu.item(m, 'Move down', () => { const a = P().channels, i = a.indexOf(ch); if (i < a.length - 1) { pushUndo(); a.splice(i, 1); a.splice(i + 1, 0, ch); changed('all'); } });
    Menu.item(m, 'Delete channel', () => { pushUndo(); P().channels.splice(P().channels.indexOf(ch), 1); for (const p of P().patterns) delete p.rows[ch.id]; fixSel(); changed('all'); undoToast('Deleted the channel ' + ch.name); }, { icon: ICONS.trash });
  });
}
// a copy of a channel right under it, with its rows in every pattern
function dupChannel(ch) {
  pushUndo();
  const c = JSON.parse(JSON.stringify(ch)); c.id = newId('C'); c.name = (ch.name + ' 2').slice(0, 24);
  P().channels.splice(P().channels.indexOf(ch) + 1, 0, c);
  for (const p of P().patterns) { const r = JSON.parse(JSON.stringify(rowOf(ch, p))); r.lanes.forEach(l => { l.id = newId('L'); }); p.rows[c.id] = r; }
  App.sel = { kind: 'chan', id: c.id };
  changed('all');
  return c;
}
// a copy of an effect lane right under it
function dupLane(id) {
  const f = findLane(id);
  if (!f) return;
  const list = f.owner ? f.row.lanes : curPat().master.lanes;
  pushUndo();
  const c = JSON.parse(JSON.stringify(f.lane)); c.id = newId('L');
  list.splice(list.indexOf(f.lane) + 1, 0, c);
  App.sel = { kind: 'lane', id: c.id };
  changed('all');
  Hints.say('Duplicated the effect lane');
}
function addChannelMenu(anchor) {
  Menu.open(anchor, m => {
    Menu.head(m, 'Synth drum');
    for (const [type, T] of Object.entries(Voices.TYPES)) Menu.item(m, T.label, () => {
      pushUndo();
      const ch = makeChannel({ type, name: T.label, params: { tune: 0, decay: 0.5, tone: 0.5, drive: 0, snap: 0.5 } }, P().channels.length);
      ch.vol = 0.7;
      P().channels.push(ch); ensureRows();
      App.sel = { kind: 'chan', id: ch.id };
      changed('all');
    });
    Menu.head(m, 'Audio');
    Menu.item(m, 'Sample from file… (e.g. a one-shot bounced from a VST)', () => {
      pushUndo();
      const ch = makeChannel({ type: 'sample', name: 'Sample', params: { tune: 0, decay: 1, tone: 1, drive: 0, snap: 0.5 } }, P().channels.length);
      P().channels.push(ch); ensureRows();
      App.sel = { kind: 'chan', id: ch.id };
      changed('all');
      pickSample(ch);
    });
  });
}
function patternMenu(anchor) {
  Menu.open(anchor, m => {
    Menu.head(m, 'Pattern');
    Menu.item(m, 'New pattern', patNew, { icon: ICONS.plus });
    Menu.item(m, 'Clone pattern', patClone, { icon: ICONS.clone });
    Menu.item(m, 'Rename…', () => { const pb = document.querySelector('.patbtn'); if (pb) renamePattern(curPat(), pb); else patRename(); }, { icon: ICONS.rename });
    Menu.sub(m, 'Colour', sm => colorGrid(sm, curPat().color, c => setPatColor(curPat(), c)), { color: curPat().color });
    Menu.item(m, 'Delete pattern', patDelete, { icon: ICONS.trash, disabled: P().patterns.length < 2 });
  });
}
function patNew() { pushUndo(); const p = newPattern(null, curPat().len); P().patterns.push(p); P().curPattern = p.id; fixSel(); changed('all'); }
function patClone() {
  pushUndo();
  const src = curPat(), p = JSON.parse(JSON.stringify(src));
  p.id = newId('P'); p.name = src.name + ' copy'; p.color = PAT_COLORS[P().patterns.length % PAT_COLORS.length];
  for (const r of Object.values(p.rows)) r.lanes.forEach(l => { l.id = newId('L'); });
  p.master.lanes.forEach(l => { l.id = newId('L'); });
  P().patterns.splice(P().patterns.indexOf(src) + 1, 0, p); P().curPattern = p.id; fixSel(); changed('all');
}
function patRename() { const p = curPat(); askText('Pattern name', p.name).then(n => { if (n) { pushUndo(); p.name = n.slice(0, 32); changed('all'); } }); }
function patDelete() {
  if (P().patterns.length < 2) return;
  pushUndo();
  const p = curPat(), i = P().patterns.indexOf(p);
  P().patterns.splice(i, 1);
  P().playlist.clips = P().playlist.clips.filter(c => c.pattern !== p.id);
  P().curPattern = P().patterns[Math.max(0, i - 1)].id;
  fixSel(); changed('all');
  undoToast('Deleted the pattern ' + p.name);
}
// patterns that are not in the song (the current one stays)
function deleteUnusedPatterns() {
  const used = new Set(P().playlist.clips.map(c => c.pattern).filter(Boolean));
  const gone = P().patterns.filter(p => !used.has(p.id) && p.id !== P().curPattern);
  if (!gone.length) { toast('Every pattern is used in the song.'); return; }
  pushUndo();
  P().patterns = P().patterns.filter(p => !gone.includes(p));
  fixSel(); changed('all');
  undoToast('Deleted ' + gone.length + ' unused pattern' + (gone.length > 1 ? 's' : ''));
}
function loadFxPattern(name, keep) {
  pushUndo();
  const pat = curPat(), lanes = FX.buildPattern(name, pat.len);
  pat.master.lanes = keep ? pat.master.lanes.concat(lanes) : lanes;
  fixSel(); changed('all');
}

// ======================================================================
// samples
// ======================================================================
// accepts audio files from the desktop and items dragged from the Library panel (ch: the channel it belongs to)
function dropTarget(node, onFile, ch) {
  node.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); node.classList.add('over'); });
  node.addEventListener('dragleave', () => node.classList.remove('over'));
  node.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); node.classList.remove('over'); if (libDrop(e, ch)) return; const f = e.dataTransfer.files[0]; if (f) onFile(f); });
}
function pickSample(ch) {
  const inp = $('#filein');
  inp.onchange = () => { if (inp.files[0]) loadSampleInto(ch, inp.files[0]); inp.value = ''; };
  inp.click();
}
async function loadSampleInto(ch, file) {
  ensureAudio();
  try {
    const buf = await App.ctx.decodeAudioData(await file.arrayBuffer());
    const n = buf.length, mono = new Float32Array(n);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels; }
    setChannelSample(ch, mono, buf.sampleRate, file.name);
  } catch (err) { alert('Could not read that audio file: ' + err.message); }
}
// give a channel a new sample (from a file or a recording); kept in IndexedDB with the project
function setChannelSample(ch, data, rate, name) {
  const id = newId('S');
  App.samples.set(id, { id, data, rate, name });
  Store.put(App.samples.get(id)).catch(() => {});
  pushUndo();
  delete ch.vst; delete ch.lib; delete ch.inst;
  ch.type = 'sample'; ch.sampleId = id; ch.name = name.replace(/\.[^.]+$/, '').slice(0, 24);
  ch.params = { tune: 0, decay: 1, tone: 1, drive: 0, snap: 0.5 };
  App.sel = { kind: 'chan', id: ch.id };
  changed('all');
  hear(ch);
}
async function decodeMono(file) {
  ensureAudio();
  const buf = await App.ctx.decodeAudioData(await file.arrayBuffer());
  const n = buf.length, mono = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels; }
  return { data: mono, rate: buf.sampleRate };
}

// ======================================================================
// lane row (rack + master)
// ======================================================================
function laneRow(lane, owner, n, list) {
  const T = FX.TYPES[lane.type];
  const row = el('div', 'row lanerow' + (lane.enabled ? '' : ' disabled'));
  row.style.setProperty('--c', T.color);
  const h = el('div', 'head lanehead');
  h.innerHTML = `<button class="ms mute ${lane.enabled ? '' : 'on'}" title="Mute this effect lane">M</button>
    <span class="ltag" title="${T.label}">${T.icon}</span>
    <button class="lname" title="Change preset">${lane.preset} ▾</button>
    <button class="sm cfg ${App.sel.id === lane.id ? 'on' : ''}" title="Advanced settings">⚙</button>
    <button class="sm fill" title="Quick fill">⋯</button>
    <button class="sm del" title="Remove lane">✕</button>`;
  h.querySelector('.mute').onclick = () => { pushUndo(); lane.enabled = !lane.enabled; changed('all'); };
  h.querySelector('.lname').onclick = e => presetMenu(e.currentTarget, lane, list);
  h.querySelector('.cfg').onclick = () => select({ kind: 'lane', id: lane.id });
  h.querySelector('.fill').onclick = e => laneToolsMenu(e.currentTarget, lane);
  h.querySelector('.del').onclick = () => { pushUndo(); list.splice(list.indexOf(lane), 1); fixSel(); changed('all'); undoToast('Removed the ' + T.label + ' lane'); };
  row.appendChild(h);
  const st = el('div', 'steps');
  stepCells(st, n, 'lane', owner ? owner.id : 'master', lane.id);
  row.appendChild(st);
  return row;
}

function lightPlayhead(inst, body, st, perRow) {
  if (st === undefined) return;
  (inst.lit || []).forEach(c => c.classList.remove('play'));
  inst.lit = [];
  if (!st) return;
  const pat = curPat(), it = st.list.find(x => x.pid === pat.id);
  if (!it) return;
  for (const [box, len] of perRow()) {
    const step = it.local % len;
    box.querySelectorAll(`.cell[data-i="${step}"]`).forEach(c => { c.classList.add('play'); inst.lit.push(c); });
  }
  void body;
}

const ICON_METRO = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M5.5 1.5h5l3 13h-11z"/><path d="M8 11.5l4-8"/><path d="M4 11.5h8"/></svg>';
function metroMenu(anchor) {
  Menu.open(anchor, m => {
    const T = Settings.get('transport');
    Menu.head(m, 'Metronome');
    Menu.item(m, 'Click on every beat', () => { Settings.set('transport', 'metro', !T.metro); syncMetro(); }, { on: T.metro });
    Menu.item(m, 'Only while recording', () => { Settings.set('transport', 'metroRec', !T.metroRec); syncMetro(); }, { on: T.metroRec });
    const vs = el('input'); vs.type = 'range'; vs.min = 0; vs.max = 1; vs.step = 0.01; vs.value = T.metroVol; vs.dataset.def = 0.6; Sliders.pct(vs);
    vs.oninput = () => { Settings.set('transport', 'metroVol', +vs.value); syncMetro(); };
    const vr = el('div', 'mi', 'Volume '); vr.appendChild(vs); m.appendChild(vr);
    Menu.head(m, 'Count-in when recording');
    for (const [v, l] of [[0, 'Off'], [1, '1 bar'], [2, '2 bars']]) Menu.item(m, l, () => Settings.set('transport', 'countIn', v), { on: +T.countIn === v });
  });
}
async function goToDialog() {
  const v = await askText('Go to bar (5, or 5.3 for bar 5 beat 3)', barLabel(App.songPos, true));
  if (!v) return;
  const m = String(v).trim().match(/^(\d+)(?:[.:,](\d+))?(?:[.:,](\d+))?$/);
  if (!m) { toast('Type a bar like 5 or 5.3'); return; }
  const cl = (x, a, b) => Math.max(a, Math.min(b, x));
  jumpTo((Math.max(1, +m[1]) - 1) * 16 + (m[2] ? (cl(+m[2], 1, 4) - 1) * 4 : 0) + (m[3] ? cl(+m[3], 1, 4) - 1 : 0));
}
// move the song position (the green triangle on the playlist ruler)
function jumpTo(s) {
  App.songPos = Math.max(0, Math.round(s));
  for (const pl of App.screen.instances('playlist')) if (pl.showPos) pl.showPos(true);
  if (P().mode === 'song') restartIfPlaying();
  Hints.say('Song position: bar ' + barLabel(App.songPos, true));
}
// where the playhead is now (the song position when stopped)
function playheadStep() {
  const e = App.engine, i = App.lastInfo;
  if (e && e.playing && i && i.song !== null && i.song !== undefined) return i.song;
  return App.songPos;
}
const markers = () => (P().markers || []).slice().sort((a, b) => a.s - b.s);
function addMarker(s) {
  pushUndo();
  if (!P().markers) P().markers = [];
  s = Math.max(0, Math.round(s));
  const mk = { id: newId('M'), s, name: 'Marker ' + (P().markers.length + 1) };
  P().markers.push(mk);
  changed('playlist');
  Hints.say('Added ' + mk.name + ' at bar ' + barLabel(s, true) + ' (double-click it to rename)');
  return mk;
}
function markerMenu(anchor, atStep) {
  Menu.open(anchor, m => {
    const ms = markers();
    Menu.head(m, 'Markers');
    if (!ms.length) Menu.item(m, 'No markers yet', () => {}, { disabled: true });
    ms.forEach((mk, i) => Menu.item(m, escHtml(mk.name) + ' <span class="note">bar ' + barLabel(mk.s, true) + '</span>', () => jumpTo(mk.s), { key: i < 9 ? String(i + 1) : '' }));
    Menu.sep(m);
    const s = atStep !== undefined ? atStep : playheadStep();
    Menu.item(m, 'Add a marker at bar ' + barLabel(s, true), () => addMarker(s), { icon: ICONS.plus, key: atStep !== undefined ? '' : 'M' });
    if (atStep !== undefined) Menu.item(m, 'Set the song position here', () => jumpTo(atStep));
    if (ms.length) Menu.item(m, 'Remove all markers', () => { pushUndo(); P().markers = []; changed('playlist'); undoToast('Removed all markers'); }, { icon: ICONS.trash });
  });
}
function followMenu(anchor) {
  Menu.open(anchor, m => {
    const f = Settings.get('transport').follow;
    Menu.head(m, 'Follow the playhead');
    for (const [v, l] of [['off', 'Off'], ['page', 'Page by page'], ['smooth', 'Continuous']]) Menu.item(m, l, () => { Settings.set('transport', 'follow', v); document.querySelectorAll('.followbtn').forEach(b => b.classList.toggle('on', v !== 'off')); Hints.say('Follow the playhead: ' + l.toLowerCase()); }, { on: f === v });
  });
}
// a small level meter: the <i> grows from the bottom (dB scale, -48..0)
function meterPaint(m, v) {
  if (!m) return;
  const prev = m._v || 0, nv = Math.max(v, prev * 0.88);
  if (nv < 0.002) { if (prev) { m._v = 0; m.style.height = '0%'; } return; }
  m._v = nv;
  const db = 20 * Math.log10(nv), f = Math.max(0, Math.min(1, (db + 48) / 48));
  m.style.height = (f * 100).toFixed(1) + '%';
  const cls = db > -1 ? 'hot' : db > -9 ? 'warm' : '';
  if (m._c !== cls) { m._c = cls; m.className = cls; }
}

// ======================================================================
// EDITOR: Top Bar
// ======================================================================
function createTopbar(area) {
  const h = area.head;
  h.classList.add('topbar');
  h.appendChild(el('div', 'logo', '<span class="crystal">◆</span> RIFF<b>INERY</b>'));
  h.appendChild(btn('<span class="pn-dot">●</span><span class="pn-name"></span>', 'Project menu', e => ProjectFile.menu(e.currentTarget), 'projname'));
  setTimeout(() => ProjectFile.title(), 0);
  const play = btn('▶', 'Play / Stop (Space)', togglePlay, 'playbtn');
  h.appendChild(play);
  const mode = seg([['pattern', 'PAT', 'Loop the current pattern'], ['song', 'SONG', 'Play the playlist']], P().mode, v => { P().mode = v; restartIfPlaying(); changed('values'); });
  h.appendChild(mode);
  // where the song is: bar.beat.step, time / length; click to go to a bar
  const pos = btn('<span class="pb-bbs">1.1.1</span><span class="pb-time">0:00.0</span><span class="pb-len"></span>', 'Song position (bar.beat.step) and time / song length. Click to go to a bar', goToDialog, 'posbox');
  h.appendChild(pos);
  const metro = btn(ICON_METRO, 'Metronome on / off. Right-click: volume, count-in, only while recording', () => { const T = Settings.get('transport'); Settings.set('transport', 'metro', !T.metro); syncMetro(); Hints.say('Metronome ' + (T.metro ? 'on' : 'off')); }, 'metrobtn ib' + (Settings.get('transport').metro ? ' on' : ''));
  metro.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); metroMenu(metro); };
  h.appendChild(metro);
  h.appendChild(sepEl());
  const bpmL = el('label', 'fld', 'BPM '), bpm = el('input'); bpm.type = 'number'; bpm.min = 50; bpm.max = 220; bpm.step = 1;
  bpm.onchange = () => { pushUndo(); P().bpm = Math.max(50, Math.min(220, +bpm.value || 120)); changed('values'); bpm.blur(); };
  bpmL.appendChild(bpm); h.appendChild(bpmL);
  Auto.bind(bpm, 'tempo', '');
  h.appendChild(btn('TAP', 'Tap tempo (T)', tap, 'tapbtn'));
  const swL = el('label', 'fld', 'Swing '), sw = el('input'); sw.type = 'range'; sw.min = 0; sw.max = 0.6; sw.step = 0.01;
  sw.onpointerdown = () => pushUndo(); sw.oninput = () => { P().swing = +sw.value; autosave(); };
  sw.dataset.def = 0; Sliders.pct(sw);
  swL.appendChild(sw); h.appendChild(swL);
  const mvL = el('label', 'fld', 'Master '), mv = el('input'); mv.type = 'range'; mv.min = 0; mv.max = 1.2; mv.step = 0.01;
  mv.onpointerdown = () => pushUndo(); mv.oninput = () => { P().master.vol = +mv.value; autosave(); };
  mv.dataset.def = 0.85; Sliders.pct(mv);
  mvL.appendChild(mv); h.appendChild(mvL);
  Auto.bind(mv, 'master.vol', '');
  const midiB = btn('<span class="midiled"></span>MIDI', 'MIDI devices and play mode', e => {
    const m = Menu.open(e.currentTarget, mm => { mm.classList.add('wide'); Midi.settings(mm); });
    const upd = () => { if (m.isConnected) Midi.settings(m); else Midi.listeners.delete(upd); };
    Midi.listeners.add(upd);
  }, 'midibtn');
  h.appendChild(midiB);
  const tg = btn('🎹 <span class="lbl"></span><span class="caret">▾</span>', 'Where your MIDI keyboard plays: the selected channel, the one under the mouse, drum pads, or one locked channel', e => Midi.targetMenu(e.currentTarget), 'mtgt');
  h.appendChild(tg);
  setTimeout(Midi.paintTarget, 0);
  h.appendChild(btn('⌨', 'Play notes with the computer keyboard (Z-M and Q-U rows)', () => Midi.setKeys(!Midi.st.keys.on), 'keysbtn' + (Midi.st.keys.on ? ' on' : '')));
  const rec = btn('● REC', 'Record MIDI hits into the current pattern while playing', () => { Midi.st.rec = !Midi.st.rec; Midi.listeners.forEach(f => f()); changed('values'); }, 'recbtn');
  h.appendChild(rec);
  const ar = btn('R', 'Read automation: lanes move their controls while the song plays (Cubase style). Off = ignore all lanes', () => { P().autoRead = P().autoRead === false; changed('all'); }, 'autobtn r' + (P().autoRead !== false ? ' on' : ''));
  const aw = btn('W', 'Write automation: while the song plays, every control you move (volume, pan, master…) is recorded into its lane. Hold the control to write; let go and the old curve continues', () => { P().autoWrite = !P().autoWrite; changed('all'); }, 'autobtn w' + (P().autoWrite ? ' on' : ''));
  h.appendChild(ar); h.appendChild(aw);
  h.appendChild(sepEl());
  h.appendChild(btn('↶', 'Undo (Ctrl+Z)', undo));
  h.appendChild(btn('↷', 'Redo (Ctrl+Y)', redo));
  h.appendChild(btn('Save', 'Save the project file (Ctrl+S; Ctrl+Shift+S: save as)', saveProject));
  h.appendChild(btn('Open', 'Open a project file (Ctrl+O)', openProject));
  h.appendChild(btn('Export WAV', 'Render to WAV', exportDialog, 'accent'));
  h.appendChild(btn(ICONS.library, 'Library panel: samples, plugins, your folders, favourites', () => openPanel('library'), 'ib'));
  h.appendChild(btn(ICONS.gear, 'Settings', () => openPanel('settings'), 'ib'));
  // master level with a clip light (red when the mix is pushed into the limiter)
  const mm = el('div', 'mmeter', '<i class="mm-fill"></i><b class="mm-clip"></b>');
  mm.title = 'Master level. The light on the right turns red when the mix is louder than the limiter can take cleanly (click it to reset)';
  const mFill = mm.querySelector('.mm-fill'), mClip = mm.querySelector('.mm-clip');
  let mPeak = 0, clipT = -1e9, posKey = '';
  mClip.onclick = () => { clipT = -1e9; };
  h.appendChild(mm);
  const scope = el('canvas', 'scope'); scope.width = 200; scope.height = 26;
  h.appendChild(scope);
  const data = new Uint8Array(1024);
  const paintPos = () => {
    const e = App.engine, playing = !!(e && e.playing), info = App.lastInfo, d = 60 / P().bpm / 4;
    let txt;
    if (playing && e.countIn && App.ctx.currentTime < e.startTime - 0.005) {
      txt = ['COUNT-IN', String(Math.ceil((e.startTime - App.ctx.currentTime) / e.countIn.beat)), ''];
    } else {
      const song = P().mode === 'song';
      let s = song ? App.songPos : 0;
      if (playing && info) s = info.song !== null && info.song !== undefined ? info.song : (info.list && info.list[0] ? info.list[0].local % curPat().len : 0);
      const len = song ? Engine.prototype.songLen(P()) : curPat().len;
      txt = [barLabel(s), timeLabel(s * d, true), '/ ' + timeLabel(len * d)];
    }
    const k = txt.join('|');
    if (k === posKey) return;
    posKey = k;
    pos.children[0].textContent = txt[0]; pos.children[1].textContent = txt[1]; pos.children[2].textContent = txt[2];
    pos.classList.toggle('count', txt[0] === 'COUNT-IN');
  };
  const paintMeter = () => {
    const e = App.engine;
    const lv = e.masterLevel();
    mPeak = Math.max(lv.peak, mPeak * 0.9);
    const db = mPeak > 0.00001 ? 20 * Math.log10(mPeak) : -99, f = Math.max(0, Math.min(1, (db + 48) / 48));
    mFill.style.width = (f * 100).toFixed(1) + '%';
    const cls = 'mm-fill' + (db > -1 ? ' hot' : db > -9 ? ' warm' : '');
    if (mFill.className !== cls) mFill.className = cls;
    if (e.preLevel() > 1) clipT = performance.now();
    mClip.classList.toggle('on', performance.now() - clipT < 1500);
  };
  return {
    render() {
      if (document.activeElement !== bpm) bpm.value = P().bpm;
      sw.value = P().swing; mv.value = P().master.vol;
      mode.set(P().mode);
      rec.classList.toggle('on', Midi.st.rec);
      const on = App.engine && App.engine.playing;
      play.textContent = on ? '■' : '▶'; play.classList.toggle('playing', !!on);
    },
    frame() {
      const g = scope.getContext('2d');
      g.fillStyle = '#070a0b'; g.fillRect(0, 0, scope.width, scope.height);
      paintPos();
      if (!App.engine) return;
      paintMeter();
      App.engine.analyser.getByteTimeDomainData(data);
      g.strokeStyle = '#39ff6a'; g.lineWidth = 1.2; g.beginPath();
      for (let i = 0; i < scope.width; i++) { const v = data[Math.floor(i / scope.width * data.length)] / 128 - 1, y = scope.height / 2 - v * scope.height / 2; if (i) g.lineTo(i, y); else g.moveTo(i, y); }
      g.stroke();
    },
  };
}

// ======================================================================
// EDITOR: Channel Rack
// ======================================================================
const MODES = [['steps', 'Steps', 'Click/drag to paint, right-click to erase (1)'], ['vel', 'Velocity', 'Drag up/down inside steps; lanes: intensity (2)'], ['pan', 'Pan', 'Drag up = left, down = right (3)'], ['chance', 'Chance', 'Drag up/down: chance the hit plays (4)'], ['ratchet', 'Ratchet', 'Click to roll 2-4 hits in one step (5)'], ['nudge', 'Nudge', 'Drag up = late, down = early (6)']];
function createRack(area) {
  const body = area.body;
  body.classList.add('rackbody');
  // dropping a file or library item on empty rack space makes a new channel
  dropTarget(body, f => { const ch = makeChannel({ type: 'sample', name: 'Sample', params: { tune: 0, decay: 1, tone: 1, drive: 0, snap: 0.5 } }, P().channels.length); P().channels.push(ch); ensureRows(); loadSampleInto(ch, f); }, null);
  const inst = { lit: [] };
  const buildHead = () => {
    const h = area.head;
    h.innerHTML = '';
    h.appendChild(patternSelect());
    h.appendChild(btn(ICONS.plus, 'New pattern', patNew, 'ib'));
    h.appendChild(btn(ICONS.clone, 'Clone pattern', patClone, 'ib'));
    h.appendChild(btn('⋯', 'Pattern menu', e => patternMenu(e.currentTarget), 'ib'));
    const ls = sel([16, 32, 64], curPat().len, v => {
      pushUndo();
      const pat = curPat(), n = +v, old = pat.len;
      for (const ch of P().channels) { const r = rowOf(ch, pat); if (r.len === old) setRowLen(r, n); }
      pat.master.lanes.forEach(l => { l.steps = resizeSteps(l.steps, n); });
      pat.len = n; changed('all');
    }, 'Pattern length in steps');
    ls.classList.add('narrow');
    h.appendChild(ls);
    h.appendChild(sepEl());
    inst.modes = seg(MODES.map(m => [m[0], m[1], m[2]]), App.drawMode, setDrawMode);
    h.appendChild(inst.modes);
    h.appendChild(sepEl());
    const ks = sel([['', 'Load kit…']].concat(Kits.names.map(n => [n, n])), '', v => { if (v) applyKit(v); }, 'Replace channel sounds with a kit (keeps other patterns)');
    h.appendChild(ks);
  };
  const buildBody = () => {
    body.innerHTML = '';
    const pat = curPat();
    for (const ch of P().channels) {
      const row = rowOf(ch, pat);
      const box = el('div', 'track' + (App.sel.kind === 'chan' && App.sel.id === ch.id ? ' sel' : ''));
      box.dataset.chan = ch.id;
      if (row.piano) box.classList.add('piano');
      box.style.setProperty('--c', ch.color);
      const r = el('div', 'row trackrow');
      const h = el('div', 'head');
      const missing = ch.type === 'sample' && !App.samples.has(ch.sampleId);
      h.innerHTML = `<span class="cmeter" data-ch="${ch.id}"><i></i></span><button class="ms mute ${ch.mute ? 'on' : ''}" title="Mute">M</button>
        <button class="ms solo ${ch.solo ? 'on' : ''}" title="Solo">S</button>
        <input class="mini vol" type="range" min="0" max="1" step="0.01" value="${ch.vol}" title="Volume">
        <input class="mini pan" type="range" min="-1" max="1" step="0.01" value="${ch.pan}" title="Pan (double-click: center)">
        <button class="name" title="${ch.name} — click: select + hear (H). Drop an audio file here.">${ch.name}${missing ? ' ⚠' : ''}</button>
        <span class="led ${App.sel.id === ch.id ? 'on' : ''}" title="Selected"></span>
        <select class="len" title="Steps in this row (polymeter)">${[3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 24, 32, 48, 64].map(n => `<option ${n === row.len ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <button class="tools" title="Channel tools">⋯</button>
        <button class="addfx" title="Add an effect lane under this channel">+FX</button>`;
      h.querySelector('.mute').onclick = () => { ch.mute = !ch.mute; changed('all'); };
      h.querySelector('.solo').onclick = () => { ch.solo = !ch.solo; changed('all'); };
      h.querySelector('.name').onclick = () => { hear(ch); select({ kind: 'chan', id: ch.id }); };
      h.querySelector('.name').oncontextmenu = e => { e.preventDefault(); select({ kind: 'chan', id: ch.id }); soundMenu({ x: e.clientX, y: e.clientY }, ch); };
      h.querySelector('.led').onclick = () => select({ kind: 'chan', id: ch.id });
      const vol = h.querySelector('.vol'), pan = h.querySelector('.pan');
      Auto.bind(vol, 'chan.vol', ch.id); Auto.bind(pan, 'chan.pan', ch.id);
      vol.oninput = () => { ch.vol = +vol.value; autosave(); };
      pan.oninput = () => { ch.pan = +pan.value; autosave(); };
      vol.onpointerdown = pan.onpointerdown = () => pushUndo();
      vol.dataset.def = 0.8; pan.dataset.def = 0; Sliders.pct(vol); Sliders.pan(pan);
      h.querySelector('.len').onchange = e => { pushUndo(); setRowLen(row, +e.target.value); changed('all'); };
      h.querySelector('.tools').onclick = e => chanToolsMenu(e.currentTarget, ch);
      h.querySelector('.addfx').onclick = e => addFxMenu(e.currentTarget, ch);
      dropTarget(h, f => loadSampleInto(ch, f), ch);
      dropTarget(r, f => loadSampleInto(ch, f), ch);
      r.appendChild(h);
      if (row.piano) r.appendChild(pianoStrip(ch, row));
      else { const st = el('div', 'steps'); stepCells(st, row.len, 'track', ch.id); r.appendChild(st); }
      box.appendChild(r);
      for (const l of row.lanes) box.appendChild(laneRow(l, ch, row.len, row.lanes));
      body.appendChild(box);
    }
    if (!P().channels.length) body.appendChild(el('div', 'note pad', 'No channels yet. Press <b>+ Add channel</b>, drop audio files here, or drag sounds from the Library.'));
    body.appendChild(btn('+ Add channel', 'Add a drum or sample channel', e => addChannelMenu(e.currentTarget), 'addtrack'));
    refreshCells();
  };
  inst.render = kind => {
    if (kind === 'steps') { refreshStrips(); return; }
    if (kind === 'layout' || kind === 'transport') return;
    if (kind === 'mode') { inst.modes.set(App.drawMode); return; }
    if (kind === 'values') return;
    buildHead(); buildBody();
  };
  inst.frame = st => {
    lightPlayhead(inst, body, st, () => [...body.querySelectorAll('.track:not(.piano)')].map(b => [b, rowOf(findChan(b.dataset.chan)).len])); stripPlayhead(body, st);
    if (App.engine) for (const m of body.querySelectorAll('.cmeter')) meterPaint(m.firstChild, App.engine.level('ch:' + m.dataset.ch));
  };
  return inst;
}

// ======================================================================
// EDITOR: Master FX
// ======================================================================
function createMaster(area) {
  const body = area.body;
  const inst = { lit: [] };
  inst.render = kind => {
    if (kind === 'steps' || kind === 'layout' || kind === 'transport' || kind === 'mode' || kind === 'values') return;
    const pat = curPat(), h = area.head;
    area.title('Master FX');
    h.innerHTML = '';
    const pl = el('span', 'patlabel', pat.name); pl.style.borderColor = pat.color; pl.title = 'These lanes belong to this pattern (double-click to rename)'; pl.ondblclick = () => renamePattern(pat, pl);
    h.appendChild(pl);
    const mute = btn(pat.master.fxMute ? 'FX MUTED' : 'FX ON', 'Mute / unmute every master effect', () => { pushUndo(); pat.master.fxMute = !pat.master.fxMute; changed('all'); }, 'fxall ' + (pat.master.fxMute ? 'muted' : 'live'));
    h.appendChild(mute);
    h.appendChild(sepEl());
    h.appendChild(sel([['', 'Load FX pattern…']].concat(Object.keys(FX.PATTERNS).map(n => [n, n])), '', v => { if (v) loadFxPattern(v, false); }, 'Replace master lanes with a ready-made chop pattern'));
    h.appendChild(btn('+FX', 'Add a master effect lane', e => addFxMenu(e.currentTarget, null), 'addfx'));
    h.appendChild(btn('⋯', 'More', e => Menu.open(e.currentTarget, m => {
      Menu.head(m, 'Add on top (keep current lanes)');
      for (const n of Object.keys(FX.PATTERNS)) Menu.item(m, '+ ' + n, () => loadFxPattern(n, true));
      Menu.sep(m);
      Menu.item(m, 'Clear master lanes', () => { pushUndo(); pat.master.lanes = []; fixSel(); changed('all'); }, { icon: ICONS.trash });
    }), 'ib'));
    body.innerHTML = '';
    const box = el('div', 'track master' + (pat.master.fxMute ? ' allmuted' : ''));
    box.style.setProperty('--c', '#39ff6a');
    const r = el('div', 'row trackrow');
    r.appendChild(el('div', 'head', '<span class="mtitle">◆ whole beat</span>'));
    const st = el('div', 'steps'); stepCells(st, pat.len, 'mruler', 'master'); r.appendChild(st);
    box.appendChild(r);
    for (const l of pat.master.lanes) box.appendChild(laneRow(l, null, pat.len, pat.master.lanes));
    if (!pat.master.lanes.length) box.appendChild(el('div', 'note pad', 'Master lanes chop the whole beat, like Looperator. Load an FX pattern above or press <b>+FX</b>.'));
    body.appendChild(box);
    refreshCells();
  };
  inst.frame = st => lightPlayhead(inst, body, st, () => [...body.querySelectorAll('.track')].map(b => [b, curPat().len]));
  return inst;
}

// ======================================================================
// EDITOR: Properties (inspector)
// ======================================================================
const SOUND_PARAMS = [
  { key: 'tune', label: 'Tune', type: 'range', min: -24, max: 24, step: 1, def: 0, unit: ' st' },
  { key: 'decay', label: 'Decay', type: 'range', min: 0, max: 1, step: 0.01, def: 0.5 },
  { key: 'tone', label: 'Tone', type: 'range', min: 0, max: 1, step: 0.01, def: 0.5 },
  { key: 'snap', label: 'Snap / Character', type: 'range', min: 0, max: 1, step: 0.01, def: 0.5 },
  { key: 'drive', label: 'Drive', type: 'range', min: 0, max: 1, step: 0.01, def: 0 },
];
function createInspector(area) {
  const body = area.body;
  body.classList.add('insbody');
  const inst = {};
  inst.render = kind => {
    if (kind === 'steps' || kind === 'layout' || kind === 'transport' || kind === 'mode' || kind === 'values') return;
    area.head.innerHTML = '';
    body.innerHTML = '';
    const box = el('div', 'ins');
    body.appendChild(box);
    const s = App.sel;
    if (s.kind === 'chan' && findChan(s.id)) {
      const ch = findChan(s.id), row = rowOf(ch);
      area.head.appendChild(el('span', 'hlabel', 'Channel: ' + ch.name));
      box.style.setProperty('--c', ch.color);
      box.appendChild(el('h2', '', `<span class="sw"></span>${ch.name}`));
      box.appendChild(el('div', 'sub', 'Sound of this channel (all patterns). Double-click a slider to reset. <kbd>H</kbd> to hear.'));
      const nm = el('div', 'prm'); nm.innerHTML = '<label>Name</label>';
      const ni = el('input', 'txt'); ni.value = ch.name; ni.onchange = () => { pushUndo(); ch.name = ni.value || ch.name; changed('all'); };
      nm.appendChild(ni); box.appendChild(nm);
      const sr = el('div', 'prm'); sr.innerHTML = '<label>Sound</label>';
      sr.appendChild(soundButton(ch)); box.appendChild(sr);
      for (const sp of SOUND_PARAMS) paramRow(box, sp, ch.params[sp.key], v => { ch.params[sp.key] = v; autosave(); });
      paramRow(box, { label: 'Choke group', type: 'select', options: [[0, 'None'], [1, 'Group 1 (hats)'], [2, 'Group 2'], [3, 'Group 3'], [4, 'Group 4']] }, ch.choke, v => { ch.choke = v; autosave(); });
      const br = el('div', 'btnrow');
      br.appendChild(btn('▶ Hear (H)', '', () => hear(ch)));
      br.appendChild(btn('Load sample…', '', () => pickSample(ch)));
      const recOn = AudioIn.st.sample && AudioIn.st.sample.ch === ch.id;
      br.appendChild(btn(recOn ? '■ Stop (' + AudioIn.st.sample.secs.toFixed(1) + ' s)' : '● Record sample', recOn ? 'Stop: the recording becomes this channel’s sample (silence trimmed)' : 'Record from your audio input (Settings → Audio) into this channel', () => AudioIn.toggleSample(ch), 'recsmp' + (recOn ? ' on' : '')));
      if (AudioIn.st.stream) br.appendChild(el('span', 'inmeter', ''));
      box.appendChild(br);
      const dz = el('div', 'drop', 'Drop an audio file here<br><span class="note">Tip: bounce one-shots from your VSTs to WAV and drop them in</span>');
      dropTarget(dz, f => loadSampleInto(ch, f), ch);
      box.appendChild(dz);
      if (ch.vst) {
        const v = ch.vst;
        box.appendChild(el('h3', '', 'VST source'));
        box.appendChild(el('div', 'note', `<b>${v.name}</b> · tweak the sound in the plugin window, then Re-render.`));
        const notes = []; for (let n = 24; n <= 96; n++) notes.push([n, Midi.noteName(n) + (Midi.GM[n] ? ' · ' + Midi.GM[n] : '')]);
        paramRow(box, { label: 'Note', type: 'select', options: notes }, v.note, x => { v.note = x; });
        paramRow(box, { label: 'Velocity', type: 'range', min: 1, max: 127, step: 1 }, v.velocity, x => { v.velocity = x; });
        paramRow(box, { label: 'Hold (s)', type: 'range', min: 0.05, max: 4, step: 0.05 }, v.length, x => { v.length = x; });
        const vb = el('div', 'btnrow');
        const vstErr = e => alert('VST: ' + e.message + (Bridge.st.online ? '' : ' (is the VST bridge running?)'));
        vb.appendChild(btn('Open plugin window', 'Show the plugin to tweak the sound', () => vstOpenEditor(ch).catch(vstErr)));
        vb.appendChild(btn('Re-render', 'Render the note again with the plugin’s current sound', () => vstRerender(ch).catch(vstErr), 'accent'));
        box.appendChild(vb);
        if (Bridge.st.online) vstKnobs(box, ch, vstErr);
        if (!Bridge.st.online) box.appendChild(el('div', 'note', 'The VST bridge is offline. The rendered sound still plays; start the bridge to change it.'));
      }
      box.appendChild(el('h3', '', 'Euclidean rhythm (' + curPat().name + ')'));
      const eu = { k: Math.max(1, row.steps.filter(x => x.on).length || 3), r: 0 };
      const preview = el('div', 'note mono');
      const upd = () => { preview.textContent = euclid(eu.k, row.len, eu.r).map(b => b ? '■' : '·').join(''); };
      paramRow(box, { label: 'Hits', type: 'range', min: 1, max: row.len, step: 1 }, eu.k, v => { eu.k = v; upd(); });
      paramRow(box, { label: 'Rotate', type: 'range', min: 0, max: row.len - 1, step: 1 }, 0, v => { eu.r = v; upd(); });
      box.appendChild(preview); upd();
      const br2 = el('div', 'btnrow');
      br2.appendChild(btn('Apply to row', '', () => { pushUndo(); euclid(eu.k, row.len, eu.r).forEach((b, i) => { row.steps[i].on = b; }); changed('steps'); }));
      box.appendChild(br2);
      if (s.focus === 'euclid') setTimeout(() => preview.scrollIntoView({ block: 'center' }), 0);
    } else if (s.kind === 'lane' && findLane(s.id)) {
      const { lane, owner } = findLane(s.id);
      const T = FX.TYPES[lane.type];
      area.head.appendChild(el('span', 'hlabel', 'Effect: ' + lane.preset));
      box.style.setProperty('--c', T.color);
      box.appendChild(el('h2', '', `<span class="sw"></span>${lane.preset}`));
      box.appendChild(el('div', 'sub', `${T.label} lane on <b>${owner ? owner.name : 'Master'}</b> in <b>${curPat().name}</b>. ` +
        { slice: 'Rearranges the audio on painted steps.', mod: 'Shapes the sound on painted steps.', send: 'Throws painted steps into a tail that rings on.' }[T.kind]));
      const br0 = el('div', 'btnrow');
      br0.appendChild(btn(lane.enabled ? 'Mute lane' : 'Unmute lane', '', () => { pushUndo(); lane.enabled = !lane.enabled; changed('all'); }, lane.enabled ? '' : 'on'));
      box.appendChild(br0);
      box.appendChild(el('h3', '', 'Advanced settings'));
      for (const sp of T.params) { const inp = paramRow(box, sp, lane.params[sp.key], v => { lane.params[sp.key] = v; autosave(); }); if (inp) Auto.bind(inp, 'fx', lane.id + '|' + sp.key); }
      if (T.params.some(sp => sp.type === 'range')) box.appendChild(el('div', 'note', 'Right-click a slider → <b>Automate</b> to change it over the song (playlist lanes).'));
      box.appendChild(el('h3', '', 'Steps'));
      box.appendChild(el('div', 'note', 'Paint steps where the effect happens. In <b>Velocity</b> mode, drag inside a step to set its intensity. Runs of painted steps act as one gesture: a stutter holds the first step of the run, a tape stop slows over the whole run.'));
      const br = el('div', 'btnrow');
      for (const k of ['Every step', 'Every 4th', 'Last beat', 'Second half']) br.appendChild(btn(k, '', () => { pushUndo(); lane.steps.forEach((x, i) => { x.on = FILLS[k](i, lane.steps.length); }); changed('steps'); }));
      br.appendChild(btn('Clear', '', () => { pushUndo(); lane.steps.forEach(x => { x.on = false; }); changed('steps'); }));
      box.appendChild(br);
    } else if (s.kind === 'track' && trackById(s.id)) {
      trackInspector(area, box, trackById(s.id));
    } else if (s.kind === 'tlane' && findTrackLane(s.id)) {
      const { lane, track } = findTrackLane(s.id);
      trackLaneInspector(area, box, lane, track);
    } else {
      area.head.appendChild(el('span', 'hlabel', 'Help'));
      box.innerHTML = `<h2>Riffinery</h2><div class="sub">Step sequencer with Looperator-style effect lanes.</div>
      <div class="help">
        <h3>Panels (Blender style)</h3>
        <p>Drag the <b>edge</b> between panels to resize. Drag a panel's <b>corner</b> inward to split it, outward over a neighbour to join. <kbd>Ctrl</kbd>+drag a corner swaps two panels.</p>
        <p>Click the icon at the left of a header to change what a panel shows. Right-click a header for Split / Maximize / Close. <kbd>Ctrl</kbd>+<kbd>Space</kbd> maximizes the panel under the mouse. Scroll the wheel over a header to see more of it.</p>
        <h3>Beats</h3>
        <p>Click/drag in the Channel Rack to draw, right-click erases. Click a channel's name to hear and edit it. <b>+FX</b> adds an effect lane; <b>M</b> mutes a lane.</p>
        <p>Patterns: <b>+</b> makes a new one, the clone button copies the current one. In the <b>Playlist</b>, draw clips of the selected pattern, drag their right edge to stretch (the pattern repeats). Switch the top bar to <b>SONG</b> to play the playlist.</p>
        <h3>Keys</h3>
        <p><kbd>Space</kbd> play/stop · <kbd>H</kbd> hear channel · <kbd>T</kbd> tap tempo · <kbd>1</kbd>-<kbd>6</kbd> draw modes · <kbd>Ctrl+Z</kbd>/<kbd>Ctrl+Y</kbd> undo/redo · <kbd>Del</kbd> delete selected clips · <kbd>B</kbd>/<kbd>P</kbd> playlist select/draw tool</p>
      </div>`;
    }
  };
  // compressor gain-reduction meters on a track's effect cards
  inst.frame = () => {
    const ms = body.querySelectorAll('.grmeter');
    if (!ms.length || !App.engine) return;
    for (const m of ms) {
      const tn = App.engine.tracks.get(m.dataset.track), n = tn && tn.fx.get(m.dataset.fx), r = n && n.reduction ? n.reduction() : 0;
      m.firstChild.style.width = Math.min(100, Math.max(0, -r) / 20 * 100) + '%';
      m.title = 'Gain reduction: ' + Math.max(0, -r).toFixed(1) + ' dB';
    }
  };
  return inst;
}

// ======================================================================
// EDITOR: Playlist
// ======================================================================
const TH = 36, HEADW = 150, RULER = 22, AH = 46, LH = 22;

// split a playlist clip at song step x: the right part continues where the left one stopped
function cutClip(c, x) {
  const plen = (P().patterns.find(p => p.id === c.pattern) || { len: 16 }).len;
  const left = x - c.start;
  const b = Object.assign({}, c, { id: newId('X'), start: x, len: c.len - left, offset: c.sampleId ? (c.offset || 0) + left : ((c.offset || 0) + left) % plen, fadeIn: 0 });
  c.len = left; c.fadeOut = 0;
  if ((c.fadeIn || 0) > c.len) c.fadeIn = c.len;
  if ((b.fadeOut || 0) > b.len) b.fadeOut = b.len;
  P().playlist.clips.push(b);
  if (App.plSel.has(c.id)) App.plSel.add(b.id);
  return b;
}
// the plugin's knobs as sliders: moving one changes the plugin; right-click → Automate
const knobCache = new Map(); // path -> [{name, value, text}]
function vstKnobs(box, ch, fail) {
  const v = ch.vst;
  box.appendChild(el('h3', '', 'Plugin knobs'));
  const wrap = el('div', 'knobs');
  const q = el('input', 'txt'); q.placeholder = 'Filter knobs (e.g. cutoff)…'; q.value = App.knobQ || '';
  box.appendChild(q); box.appendChild(wrap);
  box.appendChild(el('div', 'note', 'Moving a knob changes the plugin itself (Re-render for the one-shot). Right-click → <b>Automate</b> to move it over the song: automated parts are rendered by the bridge with the knob moving, a moment after each change.'));
  const show = list => {
    wrap.innerHTML = '';
    const f = q.value.trim().toLowerCase();
    const auto = new Set(autoLanes(P()).filter(l => l.type === 'vst' && l.id.startsWith(ch.id + '|')).map(l => l.id.slice(ch.id.length + 1)));
    const pick = list.filter(k => auto.has(k.name) || (f ? k.name.toLowerCase().includes(f) : true)).slice(0, f ? 80 : 24);
    for (const k of pick) {
      if (!(v.knobs && k.name in v.knobs)) (v.knobs || (v.knobs = {}))[k.name] = k.value;
      const inp = paramRow(wrap, { label: k.name.replace(/_/g, ' '), type: 'range', min: 0, max: 1, step: 0.001 }, v.knobs[k.name], x => {
        v.knobs[k.name] = x;
        clearTimeout(inp._t); inp._t = setTimeout(() => Bridge.slotFor(v.path, v.state).then(sl => Bridge.setParam(sl, k.name, x)).catch(fail), 40);
      });
      inp.addEventListener('change', () => Bridge.slotFor(v.path, v.state).then(sl => Bridge.getState(sl)).then(st => { v.state = st; autosave(); }).catch(() => {}));
      Auto.bind(inp, 'vst', ch.id + '|' + k.name);
    }
    if (list.length > pick.length && !f) wrap.appendChild(el('div', 'note', (list.length - pick.length) + ' more: type in the filter to find them.'));
  };
  q.oninput = () => { App.knobQ = q.value; if (knobCache.has(v.path)) show(knobCache.get(v.path)); };
  if (knobCache.has(v.path)) show(knobCache.get(v.path));
  else {
    wrap.appendChild(el('div', 'note', 'Reading the plugin’s knobs…'));
    Bridge.slotFor(v.path, v.state).then(sl => Bridge.params(sl)).then(list => { knobCache.set(v.path, list); show(list); }).catch(e => { wrap.innerHTML = ''; wrap.appendChild(el('div', 'note warnc', 'Could not read the knobs: ' + e.message + ' (restart the VST bridge if it is an old version)')); });
  }
}

// put an audio file on an audio track at step 'start'
async function addAudioClip(file, t, start) {
  const { data, rate } = await decodeMono(file);
  const id = newId('S'), name = file.name.replace(/\.[^.]+$/, '').slice(0, 32);
  App.samples.set(id, { id, data, rate, name });
  Store.put(App.samples.get(id)).catch(() => {});
  pushUndo();
  const len = Math.max(1, Math.ceil(data.length / rate / (60 / P().bpm / 4)));
  const c = { id: newId('X'), track: t.id, sampleId: id, name, start: start || 0, len, offset: 0 };
  P().playlist.clips.push(c);
  if (P().mode !== 'song') P().mode = 'song';
  changed('all');
  return c;
}
// select a playlist track; an instrument track also selects its channel, so the MIDI keyboard plays it
function selectTrack(t, quiet) {
  App.plTrack = t.id;
  App.sel = { kind: 'track', id: t.id };
  if (t.ch && findChan(t.ch)) {
    App.prChan = t.ch;
    // the piano roll shows this track's part under the song position (or its first one)
    const mine = P().playlist.clips.filter(c => c.track === t.id).sort((a, b) => a.start - b.start);
    const c = mine.find(x => App.songPos >= x.start && App.songPos < x.start + x.len) || mine[0];
    if (c) P().curPattern = c.pattern;
  }
  if (!quiet) changed('select');
  App.screen.renderAll('all');
}
// a new empty 4-bar part (its own pattern) for an instrument track
function newPart(t, start) {
  const ch = findChan(t.ch);
  const n = P().playlist.clips.filter(c => c.track === t.id).length + 1;
  const pat = newPattern(ch.name + (n > 1 ? ' ' + n : ''), 64);
  pat.color = ch.color;
  P().patterns.push(pat);
  const row = rowOf(ch, pat); row.piano = true; row.notes = [];
  // stop before the next clip on this track
  const next = P().playlist.clips.filter(c => c.track === t.id && c.start > start).sort((a, b) => a.start - b.start)[0];
  const c = { id: newId('X'), track: t.id, pattern: pat.id, start, len: next ? Math.min(64, next.start - start) : 64, offset: 0 };
  P().playlist.clips.push(c);
  return c;
}
function createPlaylist(area) {
  const st = area.state;
  st.zoom = st.zoom || 5; st.snap = st.snap || 4;
  let TH = st.th || 36; // track height (Alt+wheel)
  const body = area.body;
  body.classList.add('plbody');
  const pick = el('div', 'pl-pick');
  body.appendChild(pick);
  const scroll = el('div', 'pl-scroll');
  body.appendChild(scroll);
  const inst = {};
  let inner, layer, ph, band, posEl = null, meterEls = [], expectLeft = 0, followPause = 0, pickT = 0;
  // scrolling by hand (or clicking) pauses "follow the playhead" for a moment
  scroll.addEventListener('scroll', () => { if (Math.abs(scroll.scrollLeft - expectLeft) > 2) { followPause = performance.now(); expectLeft = scroll.scrollLeft; } });
  scroll.addEventListener('pointerdown', () => { followPause = performance.now(); });
  // Ctrl+wheel: zoom at the mouse · Alt+wheel: track height
  scroll.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.altKey) return;
    e.preventDefault();
    const r = scroll.getBoundingClientRect(), d = e.deltaY || e.deltaX;
    if (e.ctrlKey) {
      const mx = Math.max(HEADW, e.clientX - r.left), at = (scroll.scrollLeft + mx - HEADW) / z();
      st.zoom = Math.max(1.5, Math.min(40, st.zoom * (d < 0 ? 1.15 : 1 / 1.15)));
      buildBody();
      scroll.scrollLeft = Math.max(0, at * z() + HEADW - mx); expectLeft = scroll.scrollLeft;
    } else {
      const my = Math.max(RULER, e.clientY - r.top), at = (scroll.scrollTop + my - RULER) / TH;
      st.th = Math.max(22, Math.min(90, Math.round(TH * (d < 0 ? 1.12 : 1 / 1.12))));
      buildBody();
      scroll.scrollTop = Math.max(0, at * TH + RULER - my);
    }
  }, { passive: false });
  const z = () => st.zoom;
  const unit = () => st.snap;
  const tracks = () => P().playlist.tracks;
  // rows: every track has its clip row (TH high); an open track adds its FX lanes (LH each) and an "add" row below
  let L = [], totalH = 0;
  const layout = () => {
    L = []; let y = 0;
    for (const t of tracks()) { const subs = t.fxOpen ? (t.lanes || []).length + 1 : 0; L.push({ t, top: y, sub: y + TH, subs }); y += TH + subs * LH; }
    totalH = y;
  };
  const topOf = i => (i < L.length ? L[i].top : totalH);
  // the track whose rows hold y (y measured from the top of the first track)
  const trackAt = y => { let i = 0; while (i + 1 < L.length && y >= L[i + 1].top) i++; return i; };
  const totalSteps = () => Math.max(16 * 48, (Math.ceil((P().playlist.clips.reduce((m, c) => Math.max(m, c.start + c.len), 0)) / 16) + 24) * 16);

  const buildHead = () => {
    const h = area.head;
    h.innerHTML = '';
    inst.tool = seg([['draw', ICONS.draw + ' Draw', 'Draw clips; drag to move, edges to stretch (P)'], ['select', ICONS.select + ' Select', 'Box-select and move clips (B)']], App.plTool, v => { App.plTool = v; inst.tool.set(v); });
    h.appendChild(inst.tool);
    h.appendChild(sepEl());
    h.appendChild(btn('☰', 'Show / hide the pattern list on the left', () => { st.picker = st.picker === false; buildHead(); buildPick(); }, 'ib' + (st.picker !== false ? ' on' : '')));
    h.appendChild(el('span', 'hlabel', 'Pattern'));
    h.appendChild(patternSelect());
    h.appendChild(btn(ICONS.plus, 'New pattern', patNew, 'ib'));
    h.appendChild(sepEl());
    h.appendChild(el('span', 'hlabel', 'Snap'));
    const sn = sel([[1, 'Step'], [4, 'Beat'], [16, 'Bar']], st.snap, v => { st.snap = +v; }, 'Snap');
    h.appendChild(sn);
    h.appendChild(btn('−', 'Zoom out', () => { st.zoom = Math.max(1.5, st.zoom / 1.4); buildBody(); }, 'ib'));
    h.appendChild(btn('+', 'Zoom in (Ctrl+wheel)', () => { st.zoom = Math.min(40, st.zoom * 1.4); buildBody(); }, 'ib'));
    h.appendChild(btn('⤢', 'Show the whole song (Home)', frameAll, 'ib'));
    const fol = Settings.get('transport').follow;
    h.appendChild(btn('⇥', 'Follow the playhead (now: ' + ({ off: 'off', page: 'page by page', smooth: 'continuous' }[fol] || fol) + '). Click to change', e => followMenu(e.currentTarget), 'ib followbtn' + (fol !== 'off' ? ' on' : '')));
    h.appendChild(btn('⚑', 'Markers: jump to one, or add one at the playhead (M)', e => markerMenu(e.currentTarget), 'ib'));
    h.appendChild(sepEl());
    h.appendChild(btn('+ Track', 'Add a playlist track', () => { pushUndo(); tracks().push({ id: newId('K'), name: 'Track ' + (tracks().length + 1), mute: false }); changed('all'); }));
    h.appendChild(btn('+ Lane', 'Add an automation lane: tempo, master, a channel\u2019s volume/pan, or an effect setting', e => {
      Menu.open(e.currentTarget, m => {
        const add = (type, id) => () => { pushUndo(); const l = Auto.lane(type, id, true); Auto.showLane(l); };
        Menu.item(m, 'Tempo', add('tempo', ''));
        Menu.item(m, 'Master volume', add('master.vol', ''));
        Menu.sep && Menu.sep(m);
        Menu.sub(m, 'Channel volume', sm => P().channels.forEach(c => Menu.item(sm, c.name, add('chan.vol', c.id))));
        Menu.sub(m, 'Channel pan', sm => P().channels.forEach(c => Menu.item(sm, c.name, add('chan.pan', c.id))));
        Menu.sub(m, 'Effect setting (' + curPat().name + ')', sm => {
          const pat = curPat(), lanes = [];
          for (const c of P().channels) { const row = pat.rows[c.id]; if (row) for (const l of row.lanes) lanes.push([c.name, l]); }
          for (const l of pat.master.lanes) lanes.push(['Master', l]);
          if (!lanes.length) { Menu.item(sm, 'No effect lanes in this pattern', () => {}, { disabled: true }); return; }
          for (const [who, l] of lanes) for (const sp of FX.TYPES[l.type].params) if (sp.type === 'range') Menu.item(sm, who + ' · ' + l.preset + ' · ' + sp.label, add('fx', l.id + '|' + sp.key));
        });
        Menu.sep(m);
        Menu.sub(m, 'Track volume', sm => tracks().forEach(t => Menu.item(sm, escHtml(t.name), add('track.vol', t.id))));
        Menu.sub(m, 'Track pan', sm => tracks().forEach(t => Menu.item(sm, escHtml(t.name), add('track.pan', t.id))));
        Menu.sub(m, 'Track effect setting', sm => {
          let any = false;
          for (const t of tracks()) {
            for (const fx of t.fx || []) {
              const T = TFX.TYPES[fx.type]; if (!T) continue; any = true;
              Menu.sub(sm, escHtml(t.name) + ' · ' + T.label, s2 => { for (const sp of T.params) if (sp.type === 'range') Menu.item(s2, sp.label, add('tfx', t.id + '|' + fx.id + '|' + sp.key)); }, { color: T.color });
            }
            for (const l of t.lanes || []) {
              const T = FX.TYPES[l.type]; if (!T) continue; any = true;
              Menu.sub(sm, escHtml(t.name) + ' · ' + escHtml(l.preset) + ' (lane)', s2 => { for (const sp of T.params) if (sp.type === 'range') Menu.item(s2, sp.label, add('fx', l.id + '|' + sp.key)); }, { color: T.color });
            }
          }
          if (!any) Menu.item(sm, 'No track effects yet: press fx on a track', () => {}, { disabled: true });
        });
      });
    }));
    h.appendChild(btn('+ Audio', 'Add an audio track: arm it (●) and press REC + play to record your input onto it; or drop audio files on the playlist', () => { pushUndo(); const n = tracks().filter(t => t.kind === 'audio').length + 1; const t = { id: newId('K'), name: 'Audio ' + n, mute: false, kind: 'audio', arm: false, vol: 1 }; tracks().push(t); App.plTrack = t.id; changed('all'); }));
  };

  const buildBody = () => {
    const sl = scroll.scrollLeft, stp = scroll.scrollTop;
    TH = st.th || 36; meterEls = [];
    scroll.innerHTML = '';
    layout();
    const lanes = autoLanes(P()), laneTop = RULER + totalH + 10;
    const steps = totalSteps(), W = HEADW + steps * z(), Hh = laneTop + (lanes.length ? 18 + lanes.length * AH : 0) + 30;
    inner = el('div', 'pl-inner'); inner.style.width = W + 'px'; inner.style.height = Hh + 'px';
    // ruler
    const ruler = el('div', 'pl-ruler'); ruler.style.width = W + 'px';
    const corner = el('div', 'pl-corner', 'BAR'); ruler.appendChild(corner);
    const step = z() * 16 < 30 ? 4 : 1;
    for (let b = 0; b < steps / 16; b += step) { const t = el('span', 'pl-bar', b + 1); t.style.left = (HEADW + b * 16 * z()) + 'px'; ruler.appendChild(t); }
    const pos = el('div', 'pl-pos'); pos.style.left = (HEADW + App.songPos * z()) + 'px'; ruler.appendChild(pos);
    posEl = pos;
    for (const mk of markers()) {
      const me = el('div', 'pl-mark'); me.textContent = mk.name; me.dataset.id = mk.id;
      me.style.left = (HEADW + mk.s * z()) + 'px';
      me.title = mk.name + ' (bar ' + barLabel(mk.s, true) + '). Click: jump here · double-click: rename · right-click: more';
      me.onpointerdown = e => { e.stopPropagation(); if (e.button === 0) jumpTo(mk.s); };
      me.ondblclick = e => { if (e) e.stopPropagation(); inlineRename(me, mk.name, n => { pushUndo(); mk.name = n.slice(0, 24); changed('playlist'); }); };
      me.oncontextmenu = e => {
        e.preventDefault(); e.stopPropagation();
        Menu.open({ x: e.clientX, y: e.clientY }, m => {
          Menu.head(m, escHtml(mk.name));
          Menu.item(m, 'Jump here', () => jumpTo(mk.s));
          Menu.item(m, 'Rename…', () => me.ondblclick(), { icon: ICONS.rename, key: 'F2' });
          Menu.item(m, 'Move to the playhead', () => { pushUndo(); mk.s = Math.round(playheadStep()); changed('playlist'); });
          Menu.item(m, 'Delete marker', () => { pushUndo(); P().markers = P().markers.filter(x => x !== mk); changed('playlist'); undoToast('Deleted ' + mk.name); }, { icon: ICONS.trash });
        });
      };
      ruler.appendChild(me);
    }
    ruler.oncontextmenu = e => {
      e.preventDefault();
      const x = e.clientX - ruler.getBoundingClientRect().left - HEADW;
      markerMenu({ x: e.clientX, y: e.clientY }, Math.max(0, Math.round(Math.max(0, x) / z() / unit()) * unit()));
    };
    ruler.onpointerdown = e => {
      if (e.button !== 0) return;
      const x = e.clientX - ruler.getBoundingClientRect().left - HEADW;
      if (x < 0) return;
      App.songPos = Math.max(0, Math.floor(x / z() / 16) * 16);
      pos.style.left = (HEADW + App.songPos * z()) + 'px';
      if (P().mode === 'song') restartIfPlaying();
    };
    inner.appendChild(ruler);
    // track rows
    tracks().forEach((t, i) => {
      const tch = t.ch && findChan(t.ch);
      if (t.ch && !tch) delete t.ch;
      const aud = t.kind === 'audio';
      const anySolo = tracks().some(x => x.solo);
      const row = el('div', 'pl-row' + (t.mute || (anySolo && !t.solo) ? ' muted' : '') + (App.plTrack === t.id ? ' sel' : '') + (tch ? ' itrack' : '') + (aud ? ' atrack' : '')); row.style.top = (RULER + L[i].top) + 'px'; row.style.width = W + 'px'; row.style.height = TH + 'px';
      row.style.backgroundSize = `${16 * z()}px 100%, ${4 * z()}px 100%`; row.style.backgroundPosition = `${HEADW}px 0, ${HEADW}px 0`;
      // tall enough: the name on top, the buttons below; else one line
      const th = el('div', 'pl-th' + (TH >= 32 ? ' two' : '') + ((App.sel.kind === 'track' && App.sel.id === t.id) ? ' selt' : ''));
      th.dataset.track = t.id;
      th.innerHTML = `<span class="pl-tn" title="${tch ? 'Instrument track: plays ' + escHtml(tch.name) + '. Click to select (your MIDI keyboard plays it), double-click to rename' : 'Click: its settings and effects · double-click: rename'}">${tch ? '<i class="pl-ti">♪</i>' : aud ? '<i class="pl-ti">🎙</i>' : ''}${escHtml(t.name)}</span><span class="pl-tb"><button class="ms mute ${t.mute ? 'on' : ''}" title="Mute track">M</button><button class="ms solo ${t.solo ? 'on' : ''}" title="Solo: hear only the solo tracks (Ctrl+click: only this one)">S</button></span>`;
      const tb = th.querySelector('.pl-tb');
      const nfx = (t.fx || []).filter(x => x.on !== false).length, nl = (t.lanes || []).length;
      const fxb = el('button', 'tfxb' + (nfx ? ' on' : ''), 'fx' + (nfx ? '<sup>' + nfx + '</sup>' : ''));
      fxb.title = nfx ? nfx + ' effect' + (nfx > 1 ? 's' : '') + ' on this track: ' + t.fx.filter(x => x.on !== false).map(x => TFX.TYPES[x.type].label).join(' → ') + '. Click to edit' : 'Effects on the whole track: amp, EQ, compressor, delay, reverb…';
      fxb.onclick = e => { e.stopPropagation(); selectTrack(t, true); openPanel('inspector'); changed('select'); if (!nfx) setTimeout(() => { const b = [...document.querySelectorAll('.ins button')].find(x => x.textContent === '+ Add effect'); if (b) addTrackFxMenu(b, t); }, 30); };
      if (aud) {
        const arm = el('button', 'armbtn' + (t.arm ? ' on' : ''), '●');
        arm.title = t.arm ? 'Armed: REC + play records your input here. Click to disarm' : 'Arm for recording: then REC + play (song mode) records your audio input onto this track';
        arm.onclick = e => { e.stopPropagation(); t.arm = !t.arm; if (t.arm && P().mode !== 'song') P().mode = 'song'; changed('all'); AudioIn.sync(); };
        tb.appendChild(arm);
        const mon = el('button', 'monbtn' + (t.mon ? ' on' : ''), '🎧');
        mon.title = t.mon ? 'Monitoring: you hear the input through this track (its effects). Click to stop' : 'Monitor: hear the input through this track, with its effects (a guitar through the amp). Use headphones';
        mon.onclick = e => { e.stopPropagation(); t.mon = !t.mon; changed('all'); AudioIn.sync(); };
        tb.appendChild(mon);
      }
      tb.appendChild(fxb);
      const lb = el('button', 'tlb' + (t.fxOpen ? ' open' : '') + (nl ? ' has' : ''), (t.fxOpen ? '▾' : '▸') + (nl ? '<sup>' + nl + '</sup>' : ''));
      lb.title = (t.fxOpen ? 'Hide' : 'Show') + ' the FX lanes of this track (stutter, filter sweeps, tape stops… painted along the song)';
      lb.onclick = e => { e.stopPropagation(); t.fxOpen = !t.fxOpen; if (t.fxOpen && !nl) { changed('playlist'); return; } changed('playlist'); };
      tb.appendChild(lb);
      if (aud && (t.arm || t.mon)) { const im = el('span', 'inmeter', ''); im.dataset.ch = AudioIn.inputOf(t); im.title = 'Input level (' + AudioIn.INPUT_LABEL[AudioIn.inputOf(t)] + ')'; tb.appendChild(im); }
      th.appendChild(el('span', 'tmeter', '<i></i>'));
      meterEls.push([t, th.lastChild.firstChild]);
      if (tch) { th.dataset.chan = tch.id; th.style.setProperty('--c', tch.color); th.classList.add('inst'); }
      if (aud) th.classList.add('aud');
      th.querySelector('.mute').onclick = e => { e.stopPropagation(); t.mute = !t.mute; changed('all'); };
      th.querySelector('.solo').onclick = e => { e.stopPropagation(); if (e.ctrlKey) { const only = !t.solo || tracks().some(x => x !== t && x.solo); tracks().forEach(x => { x.solo = only && x === t; }); } else t.solo = !t.solo; changed('all'); };
      th.onclick = () => selectTrack(t);
      th.querySelector('.pl-tn').ondblclick = e => { if (e) e.stopPropagation(); inlineRename(th.querySelector('.pl-tn'), t.name, n => { if (n && n !== t.name) { pushUndo(); t.name = n.slice(0, 24); } changed('all'); }); };
      th.oncontextmenu = e => { e.preventDefault(); Menu.open({ x: e.clientX, y: e.clientY }, m => {
        Menu.head(m, t.name);
        Menu.item(m, 'Rename…', () => th.querySelector('.pl-tn').ondblclick());
        Menu.item(m, 'Track settings & effects…', () => { selectTrack(t, true); openPanel('inspector'); changed('select'); });
        Menu.sub(m, 'Add an effect', sm => { for (const type of TFX.ORDER) { const T = TFX.TYPES[type]; Menu.item(sm, T.icon + ' ' + T.label, () => addTrackFx(t, type), { color: T.color }); } sm.appendChild(el('div', 'msep')); for (const [name] of TFX.CHAINS) Menu.item(sm, 'Chain: ' + name, () => { pushUndo(); t.fx = TFX.chain(name); App.sel = { kind: 'track', id: t.id }; changed('all'); liveTrack(t); }); });
        Menu.item(m, 'Add an FX lane (painted)…', () => { t.fxOpen = true; addTrackLaneMenu({ x: e.clientX, y: e.clientY }, t); });
        Menu.item(m, t.solo ? 'Unsolo' : 'Solo', () => { t.solo = !t.solo; changed('all'); }, { key: 'S' });
        if (aud) {
          const vs = el('input'); vs.type = 'range'; vs.min = 0; vs.max = 1.5; vs.step = 0.01; vs.value = t.vol === undefined ? 1 : t.vol;
          vs.oninput = () => { t.vol = +vs.value; autosave(); };
          vs.dataset.def = 1; Sliders.pct(vs);
          Auto.bind(vs, 'track.vol', t.id);
          const vr = el('div', 'mi', 'Volume '); vr.appendChild(vs); m.appendChild(vr);
          Menu.item(m, t.arm ? 'Disarm recording' : 'Arm for recording', () => { t.arm = !t.arm; if (t.arm) P().mode = 'song'; changed('all'); AudioIn.sync(); });
          Menu.item(m, t.mon ? 'Stop monitoring' : 'Monitor the input (through the track’s effects)', () => { t.mon = !t.mon; changed('all'); AudioIn.sync(); });
          Menu.sub(m, 'Input: ' + AudioIn.INPUT_LABEL[AudioIn.inputOf(t)], sm => { for (const [v, lbl] of TRACK_INPUTS) Menu.item(sm, lbl, () => { t.input = v; changed('all'); AudioIn.sync(); }, { on: AudioIn.inputOf(t) === v }); });
          Menu.item(m, 'Import audio file…', () => { const inp = el('input'); inp.type = 'file'; inp.accept = 'audio/*'; inp.onchange = () => { if (inp.files[0]) addAudioClip(inp.files[0], t, App.songPos).catch(err => alert(err.message)); }; inp.click(); });
        }
        if (tch) {
          Menu.item(m, 'Open piano roll', () => { selectTrack(t); openPianoRoll(tch); });
          Menu.item(m, 'New empty part at the song position', () => { const c = newPart(t, App.songPos); App.plSel = new Set([c.id]); changed('all'); });
        }
        Menu.item(m, 'Insert track above', () => { pushUndo(); tracks().splice(tracks().indexOf(t), 0, { id: newId('K'), name: 'Track ' + (tracks().length + 1), mute: false }); changed('all'); });
        Menu.item(m, 'Delete track', () => { pushUndo(); P().playlist.clips = P().playlist.clips.filter(c => c.track !== t.id); tracks().splice(tracks().indexOf(t), 1); fixSel(); changed('all'); undoToast('Deleted ' + t.name); }, { disabled: tracks().length < 2, icon: ICONS.trash });
      }); };
      row.appendChild(th);
      inner.appendChild(row);
    });
    buildLanes(lanes, laneTop, W, steps);
    layer = el('div', 'pl-clips'); layer.style.left = HEADW + 'px'; layer.style.top = RULER + 'px'; layer.style.width = steps * z() + 'px'; layer.style.height = totalH + 'px';
    inner.appendChild(layer);
    buildTrackLanes(W, steps);
    ph = el('div', 'pl-ph'); layer.appendChild(ph); ph.style.display = 'none';
    scroll.appendChild(inner);
    scroll.scrollLeft = sl; scroll.scrollTop = stp; expectLeft = scroll.scrollLeft;
    renderClips();
    bindLayer();
    bindDrop();
  };

  // ---------- FX lanes under a track: paint where an effect happens along the song ----------
  const laneGrids = new Map();
  const paintLaneGrid = (g, l) => {
    g.innerHTML = '';
    const keys = Object.keys(l.steps || {}).map(Number).sort((a, b) => a - b);
    let i = 0;
    while (i < keys.length) {
      let j = i; while (j + 1 < keys.length && keys[j + 1] === keys[j] + 1) j++;
      const a = keys[i], n = keys[j] - a + 1;
      const run = el('div', 'tl-run'); run.style.left = a * z() + 'px'; run.style.width = Math.max(2, n * z()) + 'px';
      if (z() >= 3) for (let k = i; k <= j; k++) { const v = el('i', 'tl-v'); v.style.left = (keys[k] - a) * z() + 'px'; v.style.width = Math.max(1, z() - (z() > 5 ? 1 : 0)) + 'px'; v.style.height = Math.round(l.steps[keys[k]] * 100) + '%'; run.appendChild(v); }
      g.appendChild(run);
      i = j + 1;
    }
    if (!keys.length) g.appendChild(el('span', 'tl-hint', 'click or drag to paint ' + escHtml(l.preset) + ' · right-drag erases · Ctrl+drag sets intensity'));
  };
  const buildTrackLanes = (W, steps) => {
    laneGrids.clear();
    L.forEach(({ t, sub, subs }) => {
      if (!subs) return;
      const lanes = t.lanes || [];
      lanes.forEach((l, k) => {
        const T = FX.TYPES[l.type];
        if (!T) return;
        const y = sub + k * LH;
        const row = el('div', 'tl-row' + (l.enabled === false ? ' off' : '')); row.style.top = (RULER + y) + 'px'; row.style.width = W + 'px'; row.style.height = LH + 'px';
        row.style.backgroundSize = `${16 * z()}px 100%, ${4 * z()}px 100%`; row.style.backgroundPosition = `${HEADW}px 0, ${HEADW}px 0`;
        row.style.setProperty('--c', T.color);
        const th = el('div', 'tl-th' + (App.sel.kind === 'tlane' && App.sel.id === l.id ? ' selt' : ''));
        const on = btn('●', l.enabled === false ? 'Off: click to turn on' : 'On: click to turn off', ev => { ev.stopPropagation(); pushUndo(); l.enabled = l.enabled === false; changed('all'); }, 'tl-on' + (l.enabled === false ? '' : ' on'));
        th.appendChild(on);
        const nm = el('span', 'tl-nm', escHtml(l.preset)); nm.title = T.label + ' lane on ' + t.name + '. Click: settings · right-click: fill, clear, move, remove';
        th.appendChild(nm);
        th.appendChild(btn('✕', 'Remove this lane', ev => { ev.stopPropagation(); removeTrackLane(t, l); }, 'ib tl-x'));
        th.onclick = () => { select({ kind: 'tlane', id: l.id }); openPanel('inspector'); };
        th.oncontextmenu = ev => { ev.preventDefault(); ev.stopPropagation(); trackLaneTools({ x: ev.clientX, y: ev.clientY }, t, l); };
        row.appendChild(th);
        inner.appendChild(row);
        const g = el('div', 'tl-grid' + (l.enabled === false ? ' off' : ''));
        Object.assign(g.style, { top: y + 'px', height: LH + 'px', width: steps * z() + 'px' });
        g.style.setProperty('--c', T.color);
        g.dataset.lane = l.id;
        paintLaneGrid(g, l);
        bindLaneGrid(g, t, l);
        layer.appendChild(g);
        laneGrids.set(l.id, g);
      });
      // the row to add another lane
      const y = sub + lanes.length * LH;
      const row = el('div', 'tl-row add'); row.style.top = (RULER + y) + 'px'; row.style.width = W + 'px'; row.style.height = LH + 'px';
      const th = el('div', 'tl-th add');
      th.appendChild(btn('+ FX lane', 'Paint a stutter, filter sweep, tape stop… on ' + t.name + ' along the song', ev => { ev.stopPropagation(); addTrackLaneMenu(ev.currentTarget, t); }, 'tl-addb'));
      row.appendChild(th);
      inner.appendChild(row);
      const g = el('div', 'tl-grid add', lanes.length ? '' : '<span class="tl-hint">+ FX lane: effects painted on the song, like the channel rack lanes but over whole bars. Click here to pick one</span>');
      Object.assign(g.style, { top: y + 'px', height: LH + 'px', width: steps * z() + 'px' });
      g.onpointerdown = ev => { ev.stopPropagation(); ev.preventDefault(); if (ev.button === 0) addTrackLaneMenu({ x: ev.clientX, y: ev.clientY }, t); };
      layer.appendChild(g);
    });
  };
  // click / drag paints whole snap units; on a painted unit (no modifier) the drag erases; right-drag erases;
  // Ctrl+drag changes the intensity of painted steps by height; Shift+drag paints with the height as intensity
  const bindLaneGrid = (g, t, l) => {
    g.oncontextmenu = ev => ev.preventDefault();
    g.onpointerdown = ev => {
      if (ev.button !== 0 && ev.button !== 2) return;
      ev.stopPropagation(); ev.preventDefault();
      App.focusEditor = 'pl';
      const r = g.getBoundingClientRect(), u = unit();
      const posOf = e2 => Math.max(0, Math.floor((e2.clientX - r.left) / z() / u) * u);
      const vOf = e2 => Math.max(0.05, Math.min(1, Math.round((1 - (e2.clientY - r.top) / r.height) * 20) / 20));
      const s0 = posOf(ev);
      const mode = ev.button === 2 ? 'erase' : ev.ctrlKey ? 'level' : ev.shiftKey ? 'paintv' : (l.steps[s0] !== undefined ? 'erase' : 'paint');
      pushUndo();
      if (!l.steps) l.steps = {};
      let last = s0;
      const apply = (a, e2) => {
        for (let s2 = a; s2 < a + u; s2++) {
          if (mode === 'erase') delete l.steps[s2];
          else if (mode === 'level') { if (l.steps[s2] !== undefined) l.steps[s2] = vOf(e2); }
          else l.steps[s2] = mode === 'paintv' ? vOf(e2) : (l.steps[s2] !== undefined ? l.steps[s2] : 1);
        }
      };
      apply(s0, ev); paintLaneGrid(g, l);
      const mv = e2 => {
        const p = posOf(e2);
        const a = Math.min(p, last), b = Math.max(p, last);
        for (let x = a; x <= b; x += u) apply(x, e2);
        last = p; paintLaneGrid(g, l);
      };
      const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); changed('playlist'); };
      window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    };
  };

  // ---------- automation lanes (bottom of the playlist) ----------
  const buildLanes = (lanes, top, W, steps) => {
    if (!lanes.length) return;
    const cap = el('div', 'au-cap', '<span class="au-capt">AUTOMATION <span class="note">click/drag to draw · drag points · right-click erases · R reads, W writes</span></span>');
    cap.style.top = top + 'px'; cap.style.width = W + 'px';
    inner.appendChild(cap);
    lanes.forEach((l, i) => {
      const T = AUTO_TARGETS[l.type], o = T && T.owner(P(), l.id), I = T && autoInfo(P(), l.type, l.id);
      if (!T || !o || !I) return;
      const row = el('div', 'au-row'); row.dataset.key = l.key;
      Object.assign(row.style, { top: (top + 18 + i * AH) + 'px', width: W + 'px', height: AH + 'px' });
      row.style.backgroundSize = `${16 * z()}px 100%, ${4 * z()}px 100%`; row.style.backgroundPosition = `${HEADW}px 0, ${HEADW}px 0`;
      const th = el('div', 'au-th');
      th.innerHTML = `<span class="au-dot" style="background:${o.color}"></span><span class="au-n" title="${o.name} · ${I.label}">${o.name}<br><b>${I.label}</b></span>`;
      const rb = btn('R', 'Read this lane', () => { l.read = l.read === false; changed('all'); }, 'autobtn r' + (l.read !== false ? ' on' : ''));
      const wb = btn('W', 'Write this lane while playing (even when the global W is off)', () => { l.write = !l.write; changed('all'); }, 'autobtn w' + (l.write ? ' on' : ''));
      const xb = btn('✕', 'Remove this lane', () => { pushUndo(); P().automation = autoLanes(P()).filter(x => x !== l); changed('all'); undoToast('Removed the ' + o.name + ' · ' + I.label + ' lane'); }, 'ib');
      th.appendChild(rb); th.appendChild(wb); th.appendChild(xb);
      row.appendChild(th);
      const svgNS = 'http://www.w3.org/2000/svg', wpx = steps * z(), H = AH - 2;
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'au-svg' + (l.read === false ? ' off' : ''));
      svg.setAttribute('width', wpx); svg.setAttribute('height', H);
      Object.assign(svg.style, { left: HEADW + 'px' });
      const yOf = v => 3 + (1 - v) * (H - 6), vOf = y => Math.max(0, Math.min(1, 1 - (y - 3) / (H - 6)));
      const draw = () => {
        const pts = l.points;
        let html = '';
        if (!pts.length) {
          const cur = autoToNorm(I, T.get(P(), l.id) || 0);
          html = `<line x1="0" x2="${wpx}" y1="${yOf(cur)}" y2="${yOf(cur)}" class="au-empty"/><text x="8" y="${H / 2 + 4}" class="au-hint">click or drag to draw ${I.label.toLowerCase()} automation</text>`;
        } else {
          const xy = pts.map(p => `${(p.s * z()).toFixed(1)},${yOf(p.v).toFixed(1)}`);
          const first = `0,${yOf(pts[0].v).toFixed(1)}`, last = `${wpx},${yOf(pts[pts.length - 1].v).toFixed(1)}`;
          html = `<polygon class="au-fill" points="0,${H} ${first} ${xy.join(' ')} ${last} ${wpx},${H}"/><polyline class="au-line" points="${first} ${xy.join(' ')} ${last}"/>`;
          if (pts.length < 400 || z() > 4) html += pts.map((p, k) => `<circle class="au-pt" data-k="${k}" cx="${(p.s * z()).toFixed(1)}" cy="${yOf(p.v).toFixed(1)}" r="3"/>`).join('');
        }
        svg.innerHTML = html;
        svg.style.setProperty('--c', o.color);
      };
      draw();
      const tip = el('div', 'au-tip'); row.appendChild(tip);
      const showTip = (s2, v) => { tip.style.display = ''; tip.style.left = (HEADW + s2 * z() + 8) + 'px'; tip.textContent = autoFmt(l, I, autoToReal(I, v)); };
      svg.onpointerdown = e => {
        e.preventDefault(); e.stopPropagation();
        const r = svg.getBoundingClientRect(), at = ev => ({ s: Math.max(0, (ev.clientX - r.left) / z()), v: vOf(ev.clientY - r.top) });
        const q = at(e);
        const near = ev => { const p = at(ev); let best = -1, bd = 7; l.points.forEach((pt, k) => { const dd = Math.hypot((pt.s - p.s) * z(), (yOf(pt.v) - yOf(p.v))); if (dd < bd) { bd = dd; best = k; } }); return best; };
        pushUndo();
        let mv;
        if (e.button === 2) {
          // erase: points under the mouse, or every point in the dragged range
          const s0 = q.s;
          mv = ev => { const p = at(ev), a = Math.min(s0, p.s) - 0.15, b = Math.max(s0, p.s) + 0.15; const k = near(ev); l.points = l.points.filter((pt, i2) => i2 !== k && !(pt.s >= a && pt.s <= b && Math.abs(p.s - s0) > 0.3)); draw(); };
          mv(e);
        } else {
          const k = near(e);
          if (k >= 0) {
            const pt = l.points[k];
            mv = ev => { const p = at(ev), prev = l.points[k - 1], next = l.points[k + 1]; pt.s = Math.round(Math.max(prev ? prev.s + 0.05 : 0, Math.min(next ? next.s - 0.05 : 1e9, p.s)) * 4) / 4; pt.v = Math.round((ev.shiftKey ? pt.v + (p.v - pt.v) * 0.1 : p.v) * 1000) / 1000; draw(); showTip(pt.s, pt.v); };
          } else {
            // pencil: click adds a point, drag draws over the existing curve
            let last = Math.round(q.s * 4) / 4;
            l.points = l.points.filter(pt => Math.abs(pt.s - last) > 0.12);
            l.points.push({ s: last, v: Math.round(q.v * 1000) / 1000 }); l.points.sort((a, b) => a.s - b.s);
            draw(); showTip(last, q.v);
            mv = ev => {
              const p = at(ev), s2 = Math.round(p.s * 4) / 4;
              if (s2 === last) { const ex = l.points.find(pt => pt.s === s2); if (ex) ex.v = Math.round(p.v * 1000) / 1000; draw(); showTip(s2, p.v); return; }
              const a = Math.min(last, s2), b = Math.max(last, s2);
              l.points = l.points.filter(pt => !(pt.s > a && pt.s < b) && pt.s !== s2);
              l.points.push({ s: s2, v: Math.round(p.v * 1000) / 1000 }); l.points.sort((x, y) => x.s - y.s);
              last = s2; draw(); showTip(s2, p.v);
            };
          }
        }
        const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); tip.style.display = 'none'; Auto.thin(l); changed('playlist'); };
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
      };
      svg.oncontextmenu = e => e.preventDefault();
      row.appendChild(svg);
      inner.appendChild(row);
    });
  };

  // ---------- dropping instruments / plugins / samples from the Library ----------
  // onto an empty track: it becomes that instrument's track; between two tracks (or below the last): a new track there
  const dropSpot = e => {
    const r = inner.getBoundingClientRect(), y = e.clientY - r.top - RULER, x = e.clientX - r.left - HEADW;
    const n = tracks().length;
    const start = Math.max(0, Math.floor(Math.max(0, x) / z() / 16) * 16);
    if (y < 0) return { index: 0, start };
    if (y >= totalH) return { index: n, start };
    const i = trackAt(y), frac = Math.min(1, (y - L[i].top) / TH);
    const t = tracks()[i], empty = !t.ch && !P().playlist.clips.some(c => c.track === t.id);
    if (empty && frac > 0.2 && frac < 0.8) return { bind: t.id, index: i, start };
    return { index: frac < 0.5 ? i : i + 1, start };
  };
  let dropMark = null;
  const bindDrop = () => {
    scroll.ondragover = e => {
      if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); return; }
      if (e.dataTransfer.types.includes('application/x-riff-pattern')) {
        e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
        const sp = patSpot(e), p = P().patterns.find(x => x.id === App.dragPattern);
        if (!dropMark) { dropMark = el('div', 'pl-dropmark'); inner.appendChild(dropMark); }
        dropMark.className = 'pl-dropmark bind';
        Object.assign(dropMark.style, { top: (RULER + topOf(sp.index)) + 'px', height: TH + 'px', left: (HEADW + sp.start * z()) + 'px', width: ((p ? p.len : 16) * z()) + 'px', right: 'auto' });
        return;
      }
      if (!e.dataTransfer.types.includes('application/x-riff')) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
      const sp = dropSpot(e);
      if (!dropMark) { dropMark = el('div', 'pl-dropmark'); inner.appendChild(dropMark); }
      dropMark.className = 'pl-dropmark' + (sp.bind ? ' bind' : '');
      Object.assign(dropMark.style, { top: (RULER + topOf(sp.index) - (sp.bind ? 0 : 2)) + 'px', height: sp.bind ? TH + 'px' : '4px', left: (HEADW + sp.start * z()) + 'px', width: '', right: '' });
      dropMark.textContent = sp.bind ? '' : '';
    };
    scroll.ondragleave = e => { if (dropMark && !scroll.contains(e.relatedTarget)) { dropMark.remove(); dropMark = null; } };
    scroll.ondrop = e => {
      const pid = e.dataTransfer.getData('application/x-riff-pattern');
      if (pid) {
        e.preventDefault();
        if (dropMark) { dropMark.remove(); dropMark = null; }
        const p = P().patterns.find(x => x.id === pid);
        if (p) placePattern(p, patSpot(e));
        return;
      }
      const t = e.dataTransfer.getData('application/x-riff');
      if (dropMark) { dropMark.remove(); dropMark = null; }
      if (!t && e.dataTransfer.files.length) {
        // audio files from the desktop: onto an audio track, else onto a new audio track there
        e.preventDefault();
        const sp = dropSpot(e), on = tracks()[sp.bind ? sp.index : Math.min(sp.index, tracks().length - 1)];
        let tr = on && on.kind === 'audio' ? on : null;
        const r0 = inner.getBoundingClientRect(), y0 = e.clientY - r0.top - RULER, yi = y0 >= 0 && y0 < totalH ? trackAt(y0) : -1;
        if (tracks()[yi] && tracks()[yi].kind === 'audio') tr = tracks()[yi];
        (async () => {
          let at = sp.start;
          for (const f of [...e.dataTransfer.files].filter(f => /^audio\//.test(f.type) || /\.(wav|mp3|ogg|flac|aiff?|m4a)$/i.test(f.name))) {
            if (!tr) { pushUndo(); tr = { id: newId('K'), name: f.name.replace(/\.[^.]+$/, '').slice(0, 24), mute: false, kind: 'audio', arm: false, vol: 1 }; tracks().splice(Math.min(sp.index, tracks().length), 0, tr); }
            const c = await addAudioClip(f, tr, at);
            at = c.start + c.len;
          }
        })().catch(err => alert(err.message));
        return;
      }
      if (!t) return;
      e.preventDefault();
      newTrackFromRef(JSON.parse(t), dropSpot(e)).catch(err => alert(err.message));
    };
  };
  // a pattern dragged from the list: the track under the mouse (audio and instrument tracks get a new track below)
  const patSpot = e => {
    const r = inner.getBoundingClientRect(), y = e.clientY - r.top - RULER, x = e.clientX - r.left - HEADW;
    return { index: trackAt(Math.max(0, y)), start: Math.max(0, Math.floor(Math.max(0, x) / z() / unit()) * unit()) };
  };
  const placePattern = (p, sp) => {
    pushUndo();
    let tr = tracks()[sp.index];
    if (!tr || tr.kind === 'audio' || tr.ch) { tr = { id: newId('K'), name: 'Track ' + (tracks().length + 1), mute: false }; tracks().splice(sp.index + 1, 0, tr); }
    const c = { id: newId('X'), track: tr.id, pattern: p.id, start: sp.start, len: p.len, offset: 0 };
    P().playlist.clips.push(c);
    App.plSel = new Set([c.id]); P().curPattern = p.id; fixSel();
    changed('all');
  };
  // ---------- the pattern list on the left ----------
  const buildPick = () => {
    const on = st.picker !== false;
    body.classList.toggle('picker', on);
    pick.innerHTML = '';
    if (!on) return;
    const uses = new Map();
    for (const c of P().playlist.clips) if (c.pattern) uses.set(c.pattern, (uses.get(c.pattern) || 0) + 1);
    pick.appendChild(el('div', 'pk-head', 'PATTERNS'));
    for (const p of P().patterns) {
      const n = uses.get(p.id) || 0;
      const d = el('div', 'pk-item' + (p.id === P().curPattern ? ' cur' : '') + (n ? '' : ' unused'));
      d.dataset.id = p.id; d.style.setProperty('--c', p.color); d.draggable = true;
      d.innerHTML = '<span class="pk-chip"></span><span class="pk-name"></span><span class="pk-n">' + (n ? '×' + n : '') + '</span>';
      d.querySelector('.pk-name').textContent = p.name;
      d.title = p.name + (n ? ' — used ' + n + '× in the song' : ' — not in the song yet') + '. Click: draw with it · drag onto a track · double-click: rename · right-click: more';
      d.onclick = () => {
        if (P().curPattern === p.id) return;
        P().curPattern = p.id; fixSel();
        pick.querySelectorAll('.pk-item').forEach(x => x.classList.toggle('cur', x.dataset.id === p.id));
        clearTimeout(pickT); pickT = setTimeout(() => changed('all'), 260);
      };
      d.ondblclick = () => { clearTimeout(pickT); changed('all'); const n2 = pick.querySelector('.pk-item[data-id="' + p.id + '"] .pk-name'); if (n2) renamePattern(p, n2); };
      d.oncontextmenu = e => {
        e.preventDefault();
        const unused = P().patterns.filter(x => !uses.get(x.id) && x.id !== P().curPattern).length;
        Menu.open({ x: e.clientX, y: e.clientY }, m => {
          Menu.head(m, escHtml(p.name), p.color);
          Menu.item(m, 'Rename…', () => renamePattern(p, d.querySelector('.pk-name')), { icon: ICONS.rename, key: 'F2' });
          Menu.sub(m, 'Colour', sm => colorGrid(sm, p.color, c => setPatColor(p, c)), { color: p.color });
          Menu.item(m, 'Clone', () => { P().curPattern = p.id; patClone(); }, { icon: ICONS.clone, key: 'Ctrl+D' });
          Menu.item(m, 'Select its clips', () => { App.plSel = new Set(P().playlist.clips.filter(c => c.pattern === p.id).map(c => c.id)); renderClips(); }, { disabled: !n });
          Menu.item(m, 'Delete pattern', () => { P().curPattern = p.id; patDelete(); }, { icon: ICONS.trash, disabled: P().patterns.length < 2 });
          Menu.sep(m);
          Menu.item(m, 'Delete unused patterns' + (unused ? ' (' + unused + ')' : ''), deleteUnusedPatterns, { disabled: !unused });
        });
      };
      d.ondragstart = e => { App.dragPattern = p.id; e.dataTransfer.setData('application/x-riff-pattern', p.id); e.dataTransfer.effectAllowed = 'copy'; };
      d.ondragend = () => { App.dragPattern = null; if (dropMark) { dropMark.remove(); dropMark = null; } };
      pick.appendChild(d);
    }
    pick.appendChild(btn(ICONS.plus + ' New', 'New empty pattern', patNew, 'pk-add'));
  };

  // the channel of the instrument track at a screen point (for "MIDI follows the mouse")
  inst.chanAt = (x, y) => {
    if (!inner) return null;
    const r = inner.getBoundingClientRect(), yy = y - r.top - RULER;
    if (yy < 0 || yy >= totalH) return null;
    const t = tracks()[trackAt(yy)];
    return t && t.ch ? t.ch : null;
  };

  const clipPreview = (c, w, hgt) => {
    const cv = el('canvas', 'pl-prev'); cv.width = Math.min(4000, Math.max(1, Math.floor(w))); cv.height = hgt;
    const g = cv.getContext('2d'), pat = P().patterns.find(p => p.id === c.pattern);
    if (!pat) return cv;
    const rows = P().channels.map(ch => [ch, pat.rows[ch.id]]).filter(([, r]) => r && (r.piano ? (r.notes || []).length : r.steps.some(s => s.on)));
    const rh = Math.max(1, (hgt - 2) / Math.max(1, rows.length));
    rows.forEach(([ch, r], i) => {
      g.fillStyle = 'rgba(0,0,0,.55)';
      for (let s = 0; s < c.len; s++) {
        const local = s + (c.offset || 0);
        if (r.piano) { if (s === 0) for (let rep = 0; rep * r.len < c.len + r.len; rep++) for (const n of r.notes) { const x = (rep * r.len + n.s - ((c.offset || 0) % r.len)) * z(); if (x + n.l * z() > 0 && x < c.len * z()) g.fillRect(x, 1 + i * rh, Math.max(1, n.l * z() - 1), Math.max(1, rh - 1)); } }
        else if (r.steps[local % r.len].on) g.fillRect(s * z(), 1 + i * rh, Math.max(1, z() - 1), Math.max(1, rh - 1));
      }
      void ch;
    });
    g.fillStyle = 'rgba(255,255,255,.55)';
    for (let s = 0; s < c.len; s++) if ((s + (c.offset || 0)) % pat.len === 0 && s > 0) g.fillRect(s * z(), 0, 1, hgt);
    return cv;
  };

  // Alt held over a clip: a red line shows where a click cuts (snapped to the toolbar's snap)
  let knife = null;
  const showKnife = e => {
    const cd = e.altKey && e.target.closest('.clip');
    if (!cd) { if (knife) knife.style.display = 'none'; return; }
    const c = P().playlist.clips.find(x => x.id === cd.dataset.id);
    const r = layer.getBoundingClientRect(), x = Math.round((e.clientX - r.left) / z() / unit()) * unit();
    if (!knife) knife = el('div', 'pl-knife');
    if (knife.parentNode !== layer) layer.appendChild(knife);
    const ok = c && x > c.start && x < c.start + c.len;
    Object.assign(knife.style, { display: ok ? '' : 'none', left: x * z() + 'px', top: cd.offsetTop + 'px', height: cd.offsetHeight + 'px' });
  };
  window.addEventListener('keyup', e => { if (e.key === 'Alt' && knife) knife.style.display = 'none'; });

  // an audio clip: its waveform, fades and handles
  const audioClipEl = (c, ti) => {
    const d = el('div', 'clip audio' + (App.plSel.has(c.id) ? ' sel' : ''));
    d.dataset.id = c.id;
    const w = c.len * z(), H = TH - 2;
    Object.assign(d.style, { left: c.start * z() + 'px', top: L[ti].top + 1 + 'px', width: Math.max(4, w) + 'px', height: H + 'px' });
    d.style.setProperty('--c', '#5f8ea8');
    d.appendChild(el('div', 'clip-name', c.name || 'Audio'));
    const smp = App.samples.get(c.sampleId);
    const cv = el('canvas', 'pl-prev'); cv.width = Math.min(4000, Math.max(1, Math.floor(w))); cv.height = H - 14;
    if (smp) {
      const g = cv.getContext('2d'), sd = 60 / P().bpm / 4, per = sd / z() * smp.rate, o0 = (c.offset || 0) * sd * smp.rate, mid = cv.height / 2;
      g.fillStyle = 'rgba(0,20,30,.75)';
      for (let x = 0; x < cv.width; x++) {
        const a = Math.floor(o0 + x * per), b = Math.min(smp.data.length, Math.floor(o0 + (x + 1) * per));
        if (a >= smp.data.length) break;
        let pk = 0; for (let i = a; i < b; i += Math.max(1, ((b - a) / 64) | 0)) pk = Math.max(pk, Math.abs(smp.data[i]));
        const hh = Math.max(0.5, pk * mid); g.fillRect(x, mid - hh, 1, hh * 2);
      }
    } else d.classList.add('missing');
    d.appendChild(cv);
    addFades(d, c, w, H);
    d.title = (c.name || 'Audio') + ' — drag to move, Ctrl+drag to clone, drag edges to trim, top corners to fade. Alt+click cuts. Right-click deletes';
    return d;
  };
  const addFades = (d, c, w, H) => {
    const fi = (c.fadeIn || 0) * z(), fo = (c.fadeOut || 0) * z();
    if (fi || fo) {
      const curve = (x0, x1, up) => { let p = ''; for (let k = 0; k <= 12; k++) { const x = x0 + (x1 - x0) * k / 12, g = Math.sin((up ? k : 12 - k) / 12 * Math.PI / 2); p += ` ${x.toFixed(1)},${(H - g * H).toFixed(1)}`; } return p; };
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'clip-fade'); svg.setAttribute('width', w); svg.setAttribute('height', H);
      let html = '';
      if (fi) html += `<polygon points="0,0 ${fi},0${curve(fi, 0, true).split(' ').reverse().join(' ')}"/><polyline points="${curve(0, fi, true)}"/>`;
      if (fo) html += `<polygon points="${w - fo},0 ${w},0 ${w},${H}${curve(w, w - fo, true)}"/><polyline points="${curve(w - fo, w, false)}"/>`;
      svg.innerHTML = html;
      d.appendChild(svg);
    }
    const hi = el('div', 'fh in'); hi.style.left = Math.min(w - 8, fi) + 'px'; hi.title = 'Drag: fade in'; d.appendChild(hi);
    const ho = el('div', 'fh out'); ho.style.left = Math.max(0, w - fo - 8) + 'px'; ho.title = 'Drag: fade out'; d.appendChild(ho);
  };

  const renderClips = () => {
    layer.querySelectorAll('.clip, .pl-empty').forEach(n => n.remove());
    const tIndex = new Map(tracks().map((t, i) => [t.id, i]));
    for (const c of P().playlist.clips) {
      const ti = tIndex.get(c.track);
      if (c.sampleId && ti !== undefined) { layer.appendChild(audioClipEl(c, ti)); continue; }
      const pat = P().patterns.find(p => p.id === c.pattern);
      if (!pat || ti === undefined) continue;
      const d = el('div', 'clip' + (App.plSel.has(c.id) ? ' sel' : '') + (pat.id === P().curPattern ? ' cur' : ''));
      d.dataset.id = c.id;
      d.style.left = c.start * z() + 'px'; d.style.top = L[ti].top + 1 + 'px'; d.style.width = Math.max(4, c.len * z()) + 'px'; d.style.height = TH - 2 + 'px';
      d.style.setProperty('--c', pat.color);
      d.appendChild(el('div', 'clip-name', pat.name));
      d.appendChild(clipPreview(c, c.len * z(), TH - 16));
      const tr = tracks()[ti];
      if (tr && tr.ch) d.dataset.chan = tr.ch;
      // fades: shaded curve + a handle at each top corner
      const w = c.len * z(), H = TH - 2, fi = (c.fadeIn || 0) * z(), fo = (c.fadeOut || 0) * z();
      if (fi || fo) {
        const curve = (x0, x1, up) => { let p = ''; for (let k = 0; k <= 12; k++) { const x = x0 + (x1 - x0) * k / 12, g = Math.sin((up ? k : 12 - k) / 12 * Math.PI / 2); p += ` ${x.toFixed(1)},${(H - g * H).toFixed(1)}`; } return p; };
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'clip-fade'); svg.setAttribute('width', w); svg.setAttribute('height', H);
        let html = '';
        if (fi) html += `<polygon points="0,0 ${fi},0${curve(fi, 0, true).split(' ').reverse().join(' ')}"/><polyline points="${curve(0, fi, true)}"/>`;
        if (fo) html += `<polygon points="${w - fo},0 ${w},0 ${w},${H}${curve(w, w - fo, true)}"/><polyline points="${curve(w - fo, w, false)}"/>`;
        svg.innerHTML = html;
        d.appendChild(svg);
      }
      const hi = el('div', 'fh in'); hi.style.left = Math.min(w - 8, fi) + 'px'; hi.title = 'Drag: fade in'; d.appendChild(hi);
      const ho = el('div', 'fh out'); ho.style.left = Math.max(0, w - fo - 8) + 'px'; ho.title = 'Drag: fade out'; d.appendChild(ho);
      d.title = pat.name + ' — drag to move, Ctrl+drag to clone, drag edges to stretch, drag the top corners to fade. Alt+click cuts. Double-click: name strip = rename, body = edit. Alt+right-click: colour';
      layer.appendChild(d);
    }
    if (!P().playlist.clips.length) layer.appendChild(el('div', 'pl-empty', 'Your song is empty. <b>Click in a track</b> to place the picked pattern (<i>' + escHtml(curPat().name) + '</i>), or <b>drag a pattern</b> from the list on the left onto a track. Double-click a clip to edit it · <kbd>Space</kbd> plays · <kbd>F1</kbd> shows every key.'));
    layer.appendChild(ph);
  };

  const bindLayer = () => {
    const clips = () => P().playlist.clips;
    const at = e => { const r = layer.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const snapF = s => Math.floor(s / unit()) * unit();
    const snapR = s => Math.round(s / unit()) * unit();
    layer.ondblclick = e => {
      const cd = e.target.closest('.clip');
      if (!cd) return;
      const c = clips().find(x => x.id === cd.dataset.id);
      if (c.sampleId) { inlineRename(cd.querySelector('.clip-name'), c.name || 'Audio', n => { if (n && n !== c.name) { pushUndo(); c.name = n.slice(0, 32); } changed('playlist'); }); return; }
      const pat = P().patterns.find(p => p.id === c.pattern);
      if (pat && e.clientY - cd.getBoundingClientRect().top < 14) { renamePattern(pat, cd.querySelector('.clip-name')); return; }
      P().curPattern = c.pattern; fixSel();
      const tr = tracks().find(t => t.id === c.track);
      if (tr && tr.ch) { selectTrack(tr, true); changed('all'); openPianoRoll(findChan(tr.ch)); return; }
      changed('all');
    };
    layer.onpointerleave = () => { if (knife) knife.style.display = 'none'; };
    layer.onpointerdown = e => {
      e.preventDefault();
      App.focusEditor = 'pl';
      const q = at(e), step = q.x / z(), track = trackAt(q.y);
      const cd = e.target.closest('.clip');
      const clip = cd && clips().find(x => x.id === cd.dataset.id);
      let dr = null;
      if (e.button === 2 && e.altKey && clip && !clip.sampleId) {
        const pat = P().patterns.find(p => p.id === clip.pattern);
        Menu.open({ x: e.clientX, y: e.clientY }, m => { Menu.head(m, pat.name, pat.color); Menu.item(m, 'Rename…', () => renamePattern(pat, cd.querySelector('.clip-name')), { icon: ICONS.rename }); Menu.head(m, 'Colour'); colorGrid(m, pat.color, c => setPatColor(pat, c)); });
        return;
      }
      const fh = e.target.closest('.fh');
      if (e.button === 0 && fh && clip) {
        pushUndo();
        const which = fh.classList.contains('in') ? 'fadeIn' : 'fadeOut', o = clip[which] || 0;
        const mv = ev => {
          const d0 = (at(ev).x - q.x) / z() * (which === 'fadeIn' ? 1 : -1);
          const other = clip[which === 'fadeIn' ? 'fadeOut' : 'fadeIn'] || 0;
          let v = Math.round((o + d0) * 4) / 4;
          v = Math.max(0, Math.min(clip.len - other, v));
          clip[which] = v || 0;
          renderClips();
        };
        const upf = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', upf); changed('playlist'); };
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', upf);
        return;
      }
      if (e.button === 0 && e.altKey) {
        // Alt+click: cut at the snapped position (every selected clip under that line too)
        const x = snapR(step);
        const targets = clip ? (App.plSel.has(clip.id) ? clips().filter(c => App.plSel.has(c.id)) : [clip]) : [];
        const hits = targets.filter(c => x > c.start && x < c.start + c.len);
        if (hits.length) { pushUndo(); for (const c of hits) cutClip(c, x); changed('playlist'); }
        return;
      }
      if (e.button === 2) {
        pushUndo();
        const kill = c => { P().playlist.clips = clips().filter(x => x !== c); App.plSel.delete(c.id); };
        if (clip) kill(clip);
        dr = { type: 'erase', kill };
        renderClips();
      } else if (clip) {
        pushUndo();
        const rx = q.x - clip.start * z(), w = clip.len * z();
        const type = rx > w - 7 && w > 14 ? 'resizeR' : rx < 6 && w > 14 ? 'resizeL' : 'move';
        if (App.plTool === 'select') { if (!App.plSel.has(clip.id)) { if (!e.shiftKey) App.plSel.clear(); App.plSel.add(clip.id); } }
        else if (!App.plSel.has(clip.id) || App.plSel.size === 1) { App.plSel.clear(); App.plSel.add(clip.id); }
        if (type === 'move' && e.ctrlKey) {
          const copies = clips().filter(c => App.plSel.has(c.id)).map(c => Object.assign({}, c, { id: newId('X') }));
          P().playlist.clips.push(...copies);
          App.plSel = new Set(copies.map(c => c.id));
        }
        dr = { type, step0: step, track0: track, orig: new Map(clips().filter(c => App.plSel.has(c.id)).map(c => [c.id, Object.assign({}, c)])) };
        renderClips();
      } else if (App.plTool === 'draw') {
        pushUndo();
        const tr = tracks()[track];
        let c;
        if (tr.kind === 'audio') { App.plTrack = tr.id; renderClips(); buildBody(); return; }
        if (tr.ch) {
          // instrument track: repeat its last part, or start a new empty one
          selectTrack(tr, true);
          const last = clips().filter(x => x.track === tr.id).sort((a, b) => b.start - a.start)[0];
          const lp = last && P().patterns.find(p => p.id === last.pattern);
          if (lp) { c = { id: newId('X'), track: tr.id, pattern: lp.id, start: snapF(step), len: last.len, offset: 0 }; P().playlist.clips.push(c); }
          else c = newPart(tr, snapF(step));
        } else {
          const pat = curPat();
          c = { id: newId('X'), track: tr.id, pattern: pat.id, start: snapF(step), len: pat.len, offset: 0 };
          P().playlist.clips.push(c);
        }
        App.plSel = new Set([c.id]);
        dr = { type: 'move', step0: step, track0: track, orig: new Map([[c.id, Object.assign({}, c)]]) };
        renderClips();
      } else {
        if (!e.shiftKey) App.plSel.clear();
        band = el('div', 'pl-band'); layer.appendChild(band);
        dr = { type: 'band', x0: q.x, y0: q.y, base: new Set(App.plSel) };
        renderClips(); layer.appendChild(band);
      }
      if (!dr) return;
      const move = ev => {
        const p = at(ev), s = p.x / z(), tr = trackAt(p.y);
        if (dr.type === 'erase') {
          const t = document.elementFromPoint(ev.clientX, ev.clientY), cdd = t && t.closest && t.closest('.clip');
          if (cdd) { const c = clips().find(x => x.id === cdd.dataset.id); if (c) { dr.kill(c); renderClips(); } }
          return;
        }
        if (dr.type === 'band') {
          const x0 = Math.min(dr.x0, p.x), x1 = Math.max(dr.x0, p.x), y0 = Math.min(dr.y0, p.y), y1 = Math.max(dr.y0, p.y);
          Object.assign(band.style, { left: x0 + 'px', top: y0 + 'px', width: (x1 - x0) + 'px', height: (y1 - y0) + 'px' });
          const ti = new Map(tracks().map((t, i) => [t.id, i]));
          App.plSel = new Set(dr.base);
          for (const c of clips()) {
            const k2 = ti.get(c.track); if (k2 === undefined) continue;
            const cx0 = c.start * z(), cx1 = (c.start + c.len) * z(), cy0 = L[k2].top, cy1 = cy0 + TH;
            if (cx1 > x0 && cx0 < x1 && cy1 > y0 && cy0 < y1) App.plSel.add(c.id);
          }
          layer.querySelectorAll('.clip').forEach(n => n.classList.toggle('sel', App.plSel.has(n.dataset.id)));
          return;
        }
        const ds = snapR(s - dr.step0), dt = tr - dr.track0;
        const ti = tracks().map(t => t.id);
        for (const [id, o] of dr.orig) {
          const c = clips().find(x => x.id === id);
          if (!c) continue;
          const plen = (P().patterns.find(pp => pp.id === c.pattern) || { len: 16 }).len;
          if (dr.type === 'move') {
            c.start = Math.max(0, o.start + ds);
            c.track = ti[Math.max(0, Math.min(ti.length - 1, ti.indexOf(o.track) + dt))];
          } else if (dr.type === 'resizeR') {
            c.len = Math.max(unit(), o.len + ds);
            if (c.sampleId) { const sm = App.samples.get(c.sampleId); if (sm) c.len = Math.min(c.len, Math.max(1, Math.ceil(sm.data.length / sm.rate / (60 / P().bpm / 4) - (c.offset || 0)))); }
          } else if (dr.type === 'resizeL') {
            const d2 = Math.max(-o.start, Math.min(o.len - unit(), ds), c.sampleId ? -(o.offset || 0) : -Infinity);
            c.start = o.start + d2; c.len = o.len - d2; c.offset = c.sampleId ? (o.offset || 0) + d2 : (((o.offset || 0) + d2) % plen + plen) % plen;
          }
        }
        renderClips();
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        if (band) { band.remove(); band = null; }
        changed('playlist');
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    };
    layer.onpointermove = e => {
      if (e.buttons) return;
      showKnife(e);
      const cd = e.target.closest('.clip');
      if (cd && e.target.closest('.fh')) { layer.style.cursor = 'ew-resize'; return; }
      if (!cd) { layer.style.cursor = App.plTool === 'draw' ? 'copy' : 'crosshair'; return; }
      const c = clips().find(x => x.id === cd.dataset.id), rx = at(e).x - c.start * z(), w = c.len * z();
      layer.style.cursor = (rx > w - 7 || rx < 6) && w > 14 ? 'ew-resize' : 'grab';
    };
  };

  inst.deleteSelected = () => {
    if (!App.plSel.size) return false;
    pushUndo();
    const n = App.plSel.size;
    P().playlist.clips = P().playlist.clips.filter(c => !App.plSel.has(c.id));
    App.plSel.clear(); changed('all');
    undoToast('Deleted ' + n + ' clip' + (n > 1 ? 's' : ''));
    return true;
  };
  const clipsSel = () => P().playlist.clips.filter(c => App.plSel.has(c.id));
  // Home: the whole song · Numpad .: the selected clips
  const frameRange = (a, b, top) => {
    st.zoom = Math.max(1.5, Math.min(40, (scroll.clientWidth - HEADW - 24) / Math.max(4, b - a)));
    buildBody();
    scroll.scrollLeft = Math.max(0, a * z() - 8); expectLeft = scroll.scrollLeft;
    scroll.scrollTop = top;
    followPause = performance.now();
  };
  function frameAll() {
    const end = Math.max(16, P().playlist.clips.reduce((m, c) => Math.max(m, c.start + c.len), 0));
    frameRange(0, end, 0);
    Hints.say('The whole song: ' + Math.ceil(end / 16) + ' bars');
  }
  const frameSel = () => {
    const sel = clipsSel();
    if (!sel.length) { frameAll(); return; }
    const ti = Math.min(...sel.map(c => Math.max(0, tracks().findIndex(t => t.id === c.track))));
    frameRange(Math.min(...sel.map(c => c.start)), Math.max(...sel.map(c => c.start + c.len)), Math.max(0, topOf(ti) - 4));
  };
  // S: split at the playhead (selected clips, else the selected track, else every track)
  const splitAt = () => {
    const x = Math.round(playheadStep());
    const under = P().playlist.clips.filter(c => x > c.start && x < c.start + c.len);
    let list = App.plSel.size ? under.filter(c => App.plSel.has(c.id)) : under.filter(c => c.track === App.plTrack);
    if (!list.length && !App.plSel.size) list = under;
    if (!list.length) { Hints.say('No clip under the playhead (bar ' + barLabel(x, true) + ')' + (App.plSel.size ? ' among the selected clips' : '')); return; }
    pushUndo();
    for (const c of list) cutClip(c, x);
    changed('playlist');
    Hints.say('Split ' + list.length + ' clip' + (list.length > 1 ? 's' : '') + ' at bar ' + barLabel(x, true));
  };
  // G: glue touching clips that continue each other (same pattern or recording, same track)
  const glue = () => {
    let pool = App.plSel.size ? clipsSel() : P().playlist.clips.filter(c => c.track === App.plTrack);
    if (!App.plSel.size && pool.length < 2) pool = P().playlist.clips;
    const plen = c => (P().patterns.find(p => p.id === c.pattern) || { len: 16 }).len;
    const joins = (a, b) => a.track === b.track && b.start === a.start + a.len && (a.sampleId
      ? b.sampleId === a.sampleId && (a.offset || 0) + a.len === (b.offset || 0) && (a.gain || 1) === (b.gain || 1)
      : !b.sampleId && b.pattern === a.pattern && ((a.offset || 0) + a.len) % plen(a) === (b.offset || 0) % plen(a));
    const sorted = pool.slice().sort((a, b) => (a.track < b.track ? -1 : a.track > b.track ? 1 : a.start - b.start));
    const gone = new Set();
    let n = 0, undone = false;
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      if (gone.has(a.id)) continue;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (gone.has(b.id) || b.track !== a.track) continue;
        if (b.start > a.start + a.len) break;
        if (!joins(a, b)) continue;
        if (!undone) { pushUndo(); undone = true; }
        a.len += b.len; a.fadeOut = b.fadeOut || 0;
        gone.add(b.id); n++;
      }
    }
    if (!n) { Hints.say('Nothing to glue: clips must touch and continue the same pattern (or recording) on one track'); return; }
    P().playlist.clips = P().playlist.clips.filter(c => !gone.has(c.id));
    fixSel(); changed('playlist');
    Hints.say(n === 1 ? 'Glued two clips into one' : 'Glued ' + n + ' joins');
  };
  // Ctrl+D: copies of the selected clips right after them
  const dupClips = () => {
    const sel = clipsSel();
    if (!sel.length) return false;
    const a = Math.min(...sel.map(c => c.start)), b = Math.max(...sel.map(c => c.start + c.len));
    const shift = Math.max(unit(), Math.ceil((b - a) / unit()) * unit());
    pushUndo();
    const copies = sel.map(c => Object.assign({}, c, { id: newId('X'), start: c.start + shift }));
    P().playlist.clips.push(...copies);
    App.plSel = new Set(copies.map(c => c.id));
    changed('playlist');
    return true;
  };
  inst.key = (e, hovered) => {
    const k = e.key, K = k.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (k === 'Home' && !ctrl) { frameAll(); return true; }
    if (e.code === 'NumpadDecimal') { frameSel(); return true; }
    if (ctrl && K === 'd') return dupClips();
    if (ctrl && K === 'a' && !e.shiftKey) { App.plSel = new Set(P().playlist.clips.map(c => c.id)); renderClips(); return true; }
    if (ctrl || e.altKey) return false;
    if (K === 's') { splitAt(); return true; }
    if (K === 'g') { glue(); return true; }
    if (hovered && K === 'm') { addMarker(playheadStep()); return true; }
    if (hovered && k >= '1' && k <= '9') { const mk = markers()[+k - 1]; if (mk) { jumpTo(mk.s); return true; } }
    return false;
  };
  inst.showPos = scrollTo => {
    if (posEl) posEl.style.left = (HEADW + App.songPos * z()) + 'px';
    if (!scrollTo) return;
    const x = App.songPos * z(), vw = scroll.clientWidth - HEADW;
    if (x < scroll.scrollLeft || x > scroll.scrollLeft + vw - 30) { scroll.scrollLeft = Math.max(0, x - 40); expectLeft = scroll.scrollLeft; }
  };
  const follow = x => {
    const mode = Settings.get('transport').follow;
    if (mode === 'off' || App.panning || performance.now() - followPause < 2500) return;
    const vw = scroll.clientWidth - HEADW, left = scroll.scrollLeft;
    let want = null;
    if (mode === 'page') { if (x < left || x > left + vw - 30) want = x - 30; }
    else want = x - vw * 0.3;
    if (want === null) return;
    want = Math.max(0, Math.round(want));
    if (Math.abs(want - left) < 1) return;
    scroll.scrollLeft = want; expectLeft = scroll.scrollLeft;
  };
  const paintMeters = () => {
    const e = App.engine;
    if (!e || !meterEls.length) return;
    const info = App.lastInfo, song = e.playing && info && info.song !== null && info.song !== undefined ? info.song : null;
    void song;
    for (const [t, m] of meterEls) meterPaint(m, e.level('trk:' + t.id));
  };
  inst.render = kind => {
    if (kind === 'layout' || kind === 'transport' || kind === 'mode') return;
    if (kind === 'values') return;
    if (kind === 'steps') { if (layer) { renderClips(); return; } }
    if (kind === 'tool') { inst.tool.set(App.plTool); return; }
    buildHead(); buildPick(); buildBody();
  };
  inst.frame = s => {
    paintMeters();
    if (!ph || s === undefined) return;
    if (s && s.song !== null && s.song !== undefined) { ph.style.display = ''; ph.style.left = s.song * z() + 'px'; follow(s.song * z()); }
    else ph.style.display = 'none';
  };
  return inst;
}

// ======================================================================
// project files / export
// ======================================================================
function download(blob, name) {
  const a = el('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function saveProject() { return ProjectFile.save(false); }
function openProject() { return ProjectFile.open(); }
function exportDialog() {
  const E = Settings.get('export');
  const md = el('div', 'modal');
  const b = el('div', 'box');
  b.innerHTML = `<h2>Export WAV</h2>
    <div class="prm"><label>What</label><select id="xm"><option value="pattern">Current pattern (loops)</option><option value="song" ${P().mode === 'song' ? 'selected' : ''}>Whole song (playlist)</option></select></div>
    <div class="prm"><label>Loops</label><select id="xl">${[1, 2, 4, 8, 16].map(n => `<option ${n === E.loops ? 'selected' : ''}>${n}</option>`).join('')}</select></div>
    <div class="prm"><label>Rate</label><select id="xf">${[[22050, '22.05 kHz (TS/RA2 music)'], [44100, '44.1 kHz'], [48000, '48 kHz']].map(([v, l]) => `<option value="${v}" ${v === E.rate ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="prm"><label>Format</label><select id="xb">${[[16, '16-bit'], [24, '24-bit'], [8, '8-bit']].map(([v, l]) => `<option value="${v}" ${v === E.bits ? 'selected' : ''}>${l}</option>`).join('')}</select><select id="xc2"><option value="2" ${E.channels === 2 ? 'selected' : ''}>Stereo</option><option value="1" ${E.channels === 1 ? 'selected' : ''}>Mono</option></select></div>
    <div class="note">Renders with every FX lane, plus a ${E.tail} s tail${E.normalize ? ', normalized' : ''}. Defaults live in Settings → Export.</div>
    <div class="btnrow" style="justify-content:flex-end;margin-top:14px"><button id="xc">Cancel</button><button id="xg" class="accent">Render</button></div>`;
  md.appendChild(b); document.body.appendChild(md);
  b.querySelector('#xc').onclick = () => md.remove();
  b.querySelector('#xg').onclick = async () => {
    const mode = b.querySelector('#xm').value, loops = +b.querySelector('#xl').value, sr = +b.querySelector('#xf').value, bits = +b.querySelector('#xb').value, chans = +b.querySelector('#xc2').value;
    Settings.set('export', 'rate', sr); Settings.set('export', 'bits', bits); Settings.set('export', 'channels', chans); Settings.set('export', 'loops', loops);
    b.querySelector('#xg').textContent = 'Rendering…';
    try {
      const buf = await renderToBuffer(P(), App.samples, { mode, loops, tail: E.tail }, sr);
      download(encodeWav(buf, bits, { mono: chans === 1, normalize: E.normalize }), (mode === 'song' ? 'song' : curPat().name).replace(/\s+/g, '_') + '_' + P().bpm + 'bpm.wav');
    } catch (err) { alert('Export failed: ' + err.message); }
    md.remove();
  };
}

// ======================================================================
// boot
// ======================================================================
const EDITORS = {
  topbar: { label: 'Top Bar', icon: ICONS.topbar, bodyless: true, create: createTopbar },
  rack: { label: 'Channel Rack', icon: ICONS.rack, create: createRack },
  master: { label: 'Master FX', icon: ICONS.master, create: createMaster },
  playlist: { label: 'Playlist', icon: ICONS.playlist, create: createPlaylist },
  pianoroll: { label: 'Piano Roll', icon: ICONS.pianoroll, create: createPianoRoll },
  inspector: { label: 'Properties', icon: ICONS.inspector, create: createInspector },
  plugins: { label: 'VST Plugins', icon: ICONS.plug, create: createPlugins },
  midi: { label: 'MIDI', icon: ICONS.midi, create: createMidiPanel },
  library: { label: 'Library', icon: ICONS.library, create: createLibrary },
  settings: { label: 'Settings', icon: ICONS.gear, create: createSettings },
};
const DEFAULT_LAYOUT = { areas: [
  { id: 'top', type: 'topbar', x0: 0, y0: 0, x1: 1, y1: 0.05 },
  { id: 'lib', type: 'library', x0: 0, y0: 0.05, x1: 0.16, y1: 1 },
  { id: 'rack', type: 'rack', x0: 0.16, y0: 0.05, x1: 0.74, y1: 0.5 },
  { id: 'mfx', type: 'master', x0: 0.16, y0: 0.5, x1: 0.74, y1: 0.66 },
  { id: 'pl', type: 'playlist', x0: 0.16, y0: 0.66, x1: 0.74, y1: 0.9 },
  { id: 'pr', type: 'pianoroll', x0: 0.16, y0: 0.9, x1: 0.74, y1: 1 },
  { id: 'ins', type: 'inspector', x0: 0.74, y0: 0.05, x1: 1, y1: 0.58 },
  { id: 'vst', type: 'plugins', x0: 0.74, y0: 0.58, x1: 1, y1: 1 },
] };

function loadLayout() {
  try {
    const l = JSON.parse(localStorage.getItem('tibdaw.layout'));
    if (l && l.areas && l.areas.length && l.areas.every(a => EDITORS[a.type])) {
      const area = l.areas.reduce((s, a) => s + (a.x1 - a.x0) * (a.y1 - a.y0), 0);
      if (Math.abs(area - 1) < 0.01) return l;
    }
  } catch (e) { /* default */ }
  return DEFAULT_LAYOUT;
}

async function restoreSamples() {
  restoreLibSamples();
  restoreInstruments();
  const ids = new Set(P().channels.filter(c => c.type === 'sample' && c.sampleId && !c.lib && !c.inst && !App.samples.has(c.sampleId)).map(c => c.sampleId));
  for (const c of P().playlist.clips) if (c.sampleId && !App.samples.has(c.sampleId)) ids.add(c.sampleId);
  let got = 0;
  for (const id of ids) { try { const s = await Store.get(id); if (s) { App.samples.set(id, s); got++; } } catch (e) { /* none */ } }
  for (const ch of P().channels) {
    if (ch.vst && !ch.vst.state && ch.vst.stateRef) { try { const r = await Store.get(ch.vst.stateRef); if (r) ch.vst.state = r.data; } catch (e) { /* none */ } }
  }
  if (got) changed('all');
}
// older saved layouts get the VST Plugins panel under Properties
function upgradeLayout() {
  const v = localStorage.getItem('tibdaw.layoutv');
  if (v === '3') return;
  localStorage.setItem('tibdaw.layoutv', '3');
  const scr = App.screen;
  // v3: a Library panel on the left of the channel rack
  if (!scr.areas.some(a => a.type === 'library')) {
    const rack = scr.areas.filter(a => a.type === 'rack').sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0];
    if (rack) { const b = scr.split(rack.id, 'v', rack.x0 + (rack.x1 - rack.x0) * 0.24); if (b) { const t = b.type; b.type = rack.type; b.state = rack.state; rack.type = 'library'; rack.state = {}; void t; scr.commit(); } }
  }
  if (v === '2') return;
  if (scr.areas.some(a => a.type === 'plugins')) return;
  const ins = scr.areas.find(a => a.type === 'inspector');
  if (!ins) return;
  const b = scr.split(ins.id, 'h', ins.y0 + (ins.y1 - ins.y0) * 0.55);
  if (b) { b.type = 'plugins'; b.state = {}; scr.commit(); }
}

function boot() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('tibdaw.project2')); } catch (e) { /* none */ }
  if (!saved) { try { const v1 = JSON.parse(localStorage.getItem('tibdaw.project')); if (v1 && v1.tracks) saved = migrate(v1); } catch (e) { /* none */ } }
  App.project = saved && saved.channels ? saved : projectFromKit(Kits.names[0]);
  App.hadSaved = !!(saved && saved.channels);
  ensureRows();
  App.screen = new Screen($('#screen'), EDITORS, loadLayout(), l => { try { localStorage.setItem('tibdaw.layout', JSON.stringify(l)); } catch (e) { /* ignore */ } });
  bindCellEditing();
  restoreSamples();
  upgradeLayout();
  Midi.boot();
  Midi.listeners.add(() => AudioIn.sync());
  AudioIn.listeners.add(() => App.screen.renderAll('values'));
  UserDirs.restore();
  comfortBoot();
  Disk.boot();
  Midi.listeners.add(syncMetro);
  // buttons should never keep keyboard focus, otherwise Space would press them again
  document.addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.blur(); });
  window.addEventListener('keydown', e => {
    if (!e.target.matches) return;
    if (e.target.matches('input[type=number], input.txt, input:not([type]), input[type=text], textarea')) return;
    if (e.target.matches('select') && e.code !== 'Space') return;
    if (document.querySelector('.modal')) return;
    if (KeySheet.key(e) || comfortKey(e)) return;
    const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    if (Midi.key(e)) { e.preventDefault(); return; }
    // Blender style: keys go to the panel under the mouse (falls back to the one clicked last)
    const hov = App.screen.nodes.get(App.screen.hover);
    const hovType = hov && ['pianoroll', 'library', 'playlist', 'rack', 'master'].includes(hov.type) ? hov.type : null;
    if (hovType === 'pianoroll') App.focusEditor = 'pr'; else if (hovType === 'library') App.focusEditor = 'lib'; else if (hovType === 'playlist') App.focusEditor = 'pl'; else if (hovType === 'rack' || hovType === 'master') App.focusEditor = 'rack';
    if (hov && hov.inst.key && (hovType === 'pianoroll' || hovType === 'playlist' || (hovType === 'library' && !e.ctrlKey)) && hov.inst.key(e, true)) { e.preventDefault(); return; }
    if (!hovType && App.focusEditor === 'lib' && !e.ctrlKey && App.screen.instances('library').some(l => l.key && l.key(e))) { e.preventDefault(); return; }
    if (e.code === 'Space' && !e.ctrlKey) { e.preventDefault(); if (e.target.blur) e.target.blur(); togglePlay(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); }
    else if (!hovType && App.focusEditor === 'pr' && App.screen.instances('pianoroll').some(pr => pr.key && pr.key(e))) e.preventDefault();
    else if (!hovType && App.focusEditor === 'pl' && App.screen.instances('playlist').some(pl => pl.key && pl.key(e, false))) e.preventDefault();
    else if (ctrl && k === 'd') { e.preventDefault(); duplicateThing(); }
    else if (ctrl && (k === 'c' || k === 'v') && (hovType === 'rack' || hovType === 'master' || (!hovType && App.focusEditor === 'rack'))) { e.preventDefault(); if (k === 'c') rackCopy(); else rackPaste(); }
    else if (e.ctrlKey || e.metaKey || e.altKey) return;
    else if (k >= '1' && k <= '6') setDrawMode(MODES[+k - 1][0]);
    else if (k === 'h') hear(selectedChannel());
    else if (k === 't') tap();
    else if (k === 'b') { App.plTool = 'select'; App.screen.renderAll('tool'); }
    else if (k === 'p') { App.plTool = 'draw'; App.screen.renderAll('tool'); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { for (const pl of App.screen.instances('playlist')) if (pl.deleteSelected()) break; }
    else if (e.key === 'Escape') { Menu.close(); App.plSel.clear(); select({ kind: 'none' }); }
  });
  window.addEventListener('keyup', e => { if (Midi.keyUp(e)) e.preventDefault(); });
  window.addEventListener('blur', () => { for (const n of [...Midi.st.held.keys()]) Midi.noteOff(n); });
  const frame = () => {
    let cur = null;
    if (App.engine && App.engine.playing) while (App.engine.uiQueue.length && App.engine.uiQueue[0].t <= App.ctx.currentTime) cur = App.engine.uiQueue.shift();
    const playing = !!(App.engine && App.engine.playing);
    if (cur) App.lastInfo = cur; else if (!playing) App.lastInfo = null;
    // cur: a new step to show; null: just stopped, clear playheads; undefined: nothing new
    const st = cur || (!playing && App.wasPlaying ? null : undefined);
    App.wasPlaying = playing;
    App.screen.frame(st);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
boot();
