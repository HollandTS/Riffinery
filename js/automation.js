// Riffinery - automation, Cubase style.
//   R (read): automation lanes move their controls while the song plays (also in the WAV export).
//   W (write): move a control while the song plays and the move is recorded into its lane ("touch":
//   only while you hold the control; let go and the lane plays what was there before).
// Global R/W in the top bar, and R/W per lane. Lanes live at the bottom of the playlist, where the
// curves can be drawn and edited. Right-click any automatable control → "Automate".
'use strict';

// what can be automated. v is normalized 0..1 in lanes
const AUTO_TARGETS = {
  'chan.vol': { label: 'Volume', min: 0, max: 1, get: (P, id) => { const c = P.channels.find(x => x.id === id); return c && c.vol; }, set: (P, id, x) => { const c = P.channels.find(y => y.id === id); if (c) c.vol = x; }, owner: (P, id) => { const c = P.channels.find(x => x.id === id); return c && { name: c.name, color: c.color }; } },
  'chan.pan': { label: 'Pan', min: -1, max: 1, get: (P, id) => { const c = P.channels.find(x => x.id === id); return c && c.pan; }, set: (P, id, x) => { const c = P.channels.find(y => y.id === id); if (c) c.pan = x; }, owner: (P, id) => { const c = P.channels.find(x => x.id === id); return c && { name: c.name, color: c.color }; } },
  'master.vol': { label: 'Master volume', min: 0, max: 1.2, get: P => P.master.vol, set: (P, id, x) => { P.master.vol = x; }, owner: () => ({ name: 'Master', color: '#39ff78' }) },
  'track.vol': { label: 'Volume', min: 0, max: 1.5, get: (P, id) => { const t = P.playlist.tracks.find(x => x.id === id); return t && (t.vol === undefined ? 1 : t.vol); }, set: (P, id, x) => { const t = P.playlist.tracks.find(y => y.id === id); if (t) t.vol = x; }, owner: (P, id) => { const t = P.playlist.tracks.find(x => x.id === id); return t && { name: t.name, color: t.color || '#5f8ea8' }; } },
  'track.pan': { label: 'Pan', min: -1, max: 1, get: (P, id) => { const t = P.playlist.tracks.find(x => x.id === id); return t && (t.pan || 0); }, set: (P, id, x) => { const t = P.playlist.tracks.find(y => y.id === id); if (t) t.pan = x; }, owner: (P, id) => { const t = P.playlist.tracks.find(x => x.id === id); return t && { name: t.name, color: t.color || '#5f8ea8' }; } },
};
// a playlist track's insert effect: id = trackId|fxId|paramKey
function autoFindTfx(P, id) {
  const [tid, fid, key] = id.split('|'), t = P.playlist.tracks.find(x => x.id === tid), f = t && (t.fx || []).find(x => x.id === fid);
  const sp = f && TFX.TYPES[f.type] && TFX.TYPES[f.type].params.find(x => x.key === key);
  return sp ? { t, f, key, sp } : null;
}
AUTO_TARGETS.tfx = {
  label: 'Effect', min: 0, max: 1,
  meta: (P, id) => { const r = autoFindTfx(P, id); return r && { label: TFX.TYPES[r.f.type].label + ' · ' + r.sp.label, min: r.sp.min, max: r.sp.max, step: r.sp.step, log: !!r.sp.log, unit: r.sp.unit }; },
  get: (P, id) => { const r = autoFindTfx(P, id); return r && (r.f.params[r.key] === undefined ? r.sp.def : r.f.params[r.key]); },
  set: (P, id, x) => { const r = autoFindTfx(P, id); if (r) r.f.params[r.key] = r.sp.step >= 1 ? Math.round(x) : x; },
  owner: (P, id) => { const r = autoFindTfx(P, id); return r && { name: r.t.name, color: TFX.TYPES[r.f.type].color }; },
};
// FX-lane settings: id = laneId|paramKey (the lane lives in one pattern, on a channel or the master)
function autoFindFx(P, laneId) {
  for (const p of P.patterns) {
    for (const ch of P.channels) { const row = p.rows[ch.id]; const l = row && row.lanes.find(x => x.id === laneId); if (l) return { lane: l, ch, p }; }
    const l = p.master.lanes.find(x => x.id === laneId);
    if (l) return { lane: l, ch: null, p };
  }
  // FX lanes on playlist tracks
  for (const t of P.playlist.tracks) { const l = (t.lanes || []).find(x => x.id === laneId); if (l) return { lane: l, ch: null, p: null, track: t }; }
  return null;
}
const fxSpec = (f, key) => f && FX.TYPES[f.lane.type].params.find(x => x.key === key);
AUTO_TARGETS.fx = {
  label: 'FX', min: 0, max: 1,
  meta: (P, id) => { const [lid, key] = id.split('|'), f = autoFindFx(P, lid), sp = fxSpec(f, key); return sp && { label: f.lane.preset + ' · ' + sp.label, min: sp.min, max: sp.max, step: sp.step }; },
  get: (P, id) => { const [lid, key] = id.split('|'), f = autoFindFx(P, lid); return f && f.lane.params[key]; },
  set: (P, id, x) => { const [lid, key] = id.split('|'), f = autoFindFx(P, lid), sp = fxSpec(f, key); if (sp) f.lane.params[key] = sp.step >= 1 ? Math.round(x) : x; },
  owner: (P, id) => { const f = autoFindFx(P, id.split('|')[0]); return f && { name: f.track ? f.track.name + ' (FX lane)' : (f.ch ? f.ch.name : 'Master') + ' (' + f.p.name + ')', color: FX.TYPES[f.lane.type].color }; },
};
// tempo: whole BPM; rows re-render at each new tempo (a few renders are kept, so going back is instant)
AUTO_TARGETS.tempo = {
  label: 'Tempo', min: 40, max: 240, step: 1,
  get: P => P.bpm, set: (P, id, x) => { P.bpm = Math.round(x); },
  owner: () => ({ name: 'Song', color: '#ffd24a' }),
};
// VST plugin knobs: id = chanId|paramName, values 0..1 as the plugin sees them.
// The bridge renders each automated part with the knob moving (see VstSeq.clipKey)
AUTO_TARGETS.vst = {
  label: 'Knob', min: 0, max: 1,
  meta: (P, id) => { const i = id.indexOf('|'); return { label: id.slice(i + 1), min: 0, max: 1, step: 0.001 }; },
  get: (P, id) => { const i = id.indexOf('|'), c = P.channels.find(x => x.id === id.slice(0, i)); return c && c.vst && c.vst.knobs ? c.vst.knobs[id.slice(i + 1)] : undefined; },
  set: (P, id, x) => { const i = id.indexOf('|'), c = P.channels.find(y => y.id === id.slice(0, i)); if (c && c.vst) (c.vst.knobs || (c.vst.knobs = {}))[id.slice(i + 1)] = x; },
  owner: (P, id) => { const c = P.channels.find(x => x.id === id.slice(0, id.indexOf('|'))); return c && c.vst && { name: c.name, color: c.color }; },
};
// label/range of one lane's target (some targets depend on what they point at)
function autoInfo(P, type, id) {
  const T = AUTO_TARGETS[type];
  if (!T) return null;
  const m = T.meta ? T.meta(P, id) : null;
  if (T.meta && !m) return null;
  return Object.assign({ label: T.label, min: T.min, max: T.max, step: T.step }, m || {});
}
const autoKey = (type, id) => type + ':' + (id || '');
const autoLanes = P => P.automation || (P.automation = []);
function autoEval(l, s) {
  const pts = l.points;
  if (!pts.length) return null;
  if (s <= pts[0].s) return pts[0].v;
  const last = pts[pts.length - 1];
  if (s >= last.s) return last.v;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m].s <= s) lo = m; else hi = m; }
  const a = pts[lo], b = pts[hi];
  return b.s === a.s ? b.v : a.v + (b.v - a.v) * (s - a.s) / (b.s - a.s);
}
const autoToReal = (T, v) => (T.log ? T.min * Math.pow(T.max / T.min, v) : T.min + (T.max - T.min) * v); // T: anything with min/max (autoInfo)
const autoToNorm = (T, x) => Math.max(0, Math.min(1, T.log ? Math.log(Math.max(T.min, x) / T.min) / Math.log(T.max / T.min) : (x - T.min) / (T.max - T.min)));

// engine side: apply all reading lanes at song step s. Returns {key: [value at s, value at s+1]} (real units)
function autoApply(P, s, touched) {
  const out = {};
  if (P.autoRead === false || !P.automation) return out;
  for (const l of P.automation) {
    if (l.read === false || !l.points.length || (touched && touched.has(l.key))) continue;
    const T = AUTO_TARGETS[l.type], I = autoInfo(P, l.type, l.id);
    if (!T || !I) continue;
    const v0 = autoEval(l, s), v1 = autoEval(l, s + 1);
    const x0 = autoToReal(I, v0), x1 = autoToReal(I, v1);
    T.set(P, l.id, x0);
    out[l.key] = [x0, x1];
  }
  return out;
}

const Auto = (() => {
  const touched = new Map(); // lane key -> {el, last}
  let raf = 0;

  function lane(type, id, create) {
    const key = autoKey(type, id);
    let l = autoLanes(P()).find(x => x.key === key);
    if (!l && create) { l = { key, type, id, points: [], read: true, write: false }; autoLanes(P()).push(l); }
    return l;
  }
  // the song position (fractional step) that is being heard right now
  function songNow() {
    const eng = App.engine;
    if (!eng || !eng.playing || P().mode !== 'song') return null;
    const now = App.ctx.currentTime - (App.ctx.outputLatency || 0);
    let best = null;
    for (const r of eng.recent) if (r.t <= now && (!best || r.t > best.t)) best = r;
    if (!best || best.song === null || best.song === undefined) return null;
    return best.song + (now - best.t) / (best.d || eng.stepDur(P()));
  }
  const writing = l => App.engine && App.engine.playing && P().mode === 'song' && (P().autoWrite || l.write);

  // write the control's value at the current song position, replacing what the lane had there
  function writePoint(key) {
    const t = touched.get(key);
    if (!t) return;
    const l = autoLanes(P()).find(x => x.key === key), T = l && AUTO_TARGETS[l.type], I = l && autoInfo(P(), l.type, l.id);
    if (!l || !I || !writing(l)) return;
    const s = songNow();
    if (s === null) return;
    const v = Math.round(autoToNorm(I, T.get(P(), l.id)) * 1000) / 1000;
    if (t.last === null || s < t.last - 0.5) { // first point, or the song looped
      if (!t.started) { pushUndo(); t.started = true; }
      t.last = s;
      l.points = l.points.filter(p => Math.abs(p.s - s) > 0.05);
      // keep the value the curve had just before, so the write starts with a clean step
      const before = autoEval(l, s - 0.05);
      if (before !== null) l.points.push({ s: Math.max(0, s - 0.05), v: before });
    }
    l.points = l.points.filter(p => !(p.s > t.last && p.s <= s));
    const prev = l.points.filter(p => p.s <= s).pop();
    if (!prev || Math.abs(prev.v - v) > 0.003 || s - prev.s > 1) l.points.push({ s: Math.round(s * 100) / 100, v });
    l.points.sort((a, b) => a.s - b.s);
    t.last = s;
    t.dirty = true;
  }
  function touchStart(type, id, el) {
    const l = lane(type, id, !!(P().autoWrite));
    if (!l) return;
    touched.set(l.key, { el, last: null, started: false, dirty: false });
    loop();
  }
  function touchEnd(type, id) {
    const key = autoKey(type, id), t = touched.get(key);
    if (!t) return;
    writePoint(key);
    const l = autoLanes(P()).find(x => x.key === key);
    if (l && t.last !== null) {
      // hand back to what was there before: a point right after the release with the old curve value
      const after = l.points.find(p => p.s > t.last + 0.05);
      if (after) l.points.push({ s: t.last + 0.05, v: after.v });
      l.points.sort((a, b) => a.s - b.s);
      thin(l);
    }
    touched.delete(key);
    if (t.dirty) { autosave(); App.screen.renderAll('playlist'); if (key.startsWith('vst:') && typeof VstSeq !== 'undefined') VstSeq.sync(); }
  }
  // drop points that sit on a straight line between their neighbours
  function thin(l) {
    const p = l.points;
    if (p.length < 3) return;
    const out = [p[0]];
    for (let i = 1; i < p.length - 1; i++) {
      const a = out[out.length - 1], b = p[i], c = p[i + 1];
      const lin = c.s === a.s ? a.v : a.v + (c.v - a.v) * (b.s - a.s) / (c.s - a.s);
      if (Math.abs(lin - b.v) > 0.004) out.push(b);
    }
    out.push(p[p.length - 1]);
    l.points = out;
  }
  // every frame: record touched controls, and move the controls that automation is playing
  function loop() {
    if (raf) return;
    const tick = () => {
      raf = 0;
      for (const key of touched.keys()) writePoint(key);
      paint();
      if (touched.size || (App.engine && App.engine.playing)) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  function paint() {
    document.querySelectorAll('[data-auto]').forEach(inp => {
      if (touched.has(inp.dataset.auto)) return;
      const k = inp.dataset.auto, c = k.indexOf(':'), type = k.slice(0, c), id = k.slice(c + 1), T = AUTO_TARGETS[type];
      const x = T && T.get(P(), id);
      if (x === undefined || x === null) return;
      const pos = inp._toPos ? inp._toPos(x) : x;
      if (Math.abs(+inp.value - pos) > 1e-4 && document.activeElement !== inp) { inp.value = pos; if (inp._shown) inp._shown(x); }
    });
    document.querySelectorAll('.playhead-auto').forEach(n => n.remove());
  }

  // make an <input type=range> automatable: data-auto, touch/write, right-click menu
  function bind(inp, type, id) {
    const key = autoKey(type, id);
    inp.dataset.auto = key;
    const has = () => { const l = autoLanes(P()).find(x => x.key === key); return l && l.points.length; };
    inp.classList.toggle('automated', !!has());
    inp.addEventListener('pointerdown', () => touchStart(type, id, inp));
    const end = () => touchEnd(type, id);
    inp.addEventListener('pointerup', end);
    inp.addEventListener('lostpointercapture', end);
    inp.addEventListener('contextmenu', e => {
      e.preventDefault(); e.stopPropagation();
      const T = AUTO_TARGETS[type], I = autoInfo(P(), type, id) || T, o = T.owner(P(), id) || { name: '' };
      Menu.open({ x: e.clientX, y: e.clientY }, m => {
        Menu.head(m, o.name + ' · ' + I.label);
        if (inp.type === 'range') { Sliders.menuItems(m, inp); Menu.sep(m); }
        const l = autoLanes(P()).find(x => x.key === key);
        Menu.item(m, l ? 'Show its automation lane' : 'Automate (add a lane in the playlist)', () => { pushUndo(); const ln = lane(type, id, true); ln.open = true; showLane(ln); });
        if (l) {
          Menu.item(m, (l.read !== false ? '✓ ' : '') + 'Read (R)', () => { l.read = l.read === false; changed('all'); });
          Menu.item(m, (l.write ? '✓ ' : '') + 'Write (W)', () => { l.write = !l.write; changed('all'); });
          Menu.item(m, 'Clear the curve', () => { pushUndo(); l.points = []; changed('all'); }, { icon: ICONS.trash });
          Menu.item(m, 'Remove the lane', () => { pushUndo(); P().automation = autoLanes(P()).filter(x => x !== l); changed('all'); }, { icon: ICONS.trash });
        }
      });
    });
  }
  function showLane(l) {
    if (P().mode !== 'song') P().mode = 'song';
    changed('all');
    setTimeout(() => { const n = document.querySelector('.au-row[data-key="' + l.key + '"]'); if (n) { n.scrollIntoView({ block: 'nearest' }); n.classList.add('flash'); setTimeout(() => n.classList.remove('flash'), 900); } }, 50);
  }
  return { lane, bind, touchStart, touchEnd, touched, loop, paint, songNow, thin, showLane };
})();
