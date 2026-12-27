// Riffinery - audio engine.
// Project model: global channels (sounds), patterns (steps + FX lanes per channel, plus pattern
// master lanes), and a playlist of pattern clips. Each (pattern, channel) row is rendered to a
// stereo loop buffer (plain JS). Playback schedules that buffer slice by slice, one step at a time,
// so slice FX (stutter, roll, reverse, tape stop, shuffle, pitch) work on real audio like Looperator.
// Mod and send FX are Web Audio nodes automated per step. The same engine runs live and offline.
'use strict';

class Engine {
  constructor(ctx, getProject, samples) {
    this.ctx = ctx;
    this.getProject = getProject;
    this.samples = samples; // Map id -> {id, data: Float32Array, rate, name}
    this.rowCache = new Map(); // "pid/cid" -> {key, buf, rev}
    this.patNodes = new Map(); // pid -> {bus, lanes: Map, chans: Map cid -> {in, pan, gain, lanes}}
    this.structKey = '';
    this.uiQueue = [];
    this.playing = false;
    this.songStart = 0;
    this.recent = []; // last scheduled steps, for MIDI recording
    this.build();
  }

  get offline() { return typeof OfflineAudioContext !== 'undefined' && this.ctx instanceof OfflineAudioContext; }

  build() {
    const c = this.ctx;
    this.masterIn = c.createGain();
    this.masterGain = c.createGain();
    this.glue = c.createDynamicsCompressor();
    this.glue.threshold.value = -14; this.glue.ratio.value = 2.5; this.glue.attack.value = 0.01; this.glue.release.value = 0.15; this.glue.knee.value = 6;
    this.limiter = c.createDynamicsCompressor();
    this.limiter.threshold.value = -2; this.limiter.ratio.value = 20; this.limiter.attack.value = 0.001; this.limiter.release.value = 0.08; this.limiter.knee.value = 0;
    this.clip = c.createWaveShaper();
    const n = 2048, cv = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1, ax = Math.abs(x); cv[i] = ax < 0.85 ? x : Math.sign(x) * (0.85 + 0.15 * Math.tanh((ax - 0.85) / 0.15)); }
    this.clip.curve = cv;
    this.analyser = c.createAnalyser();
    this.analyser.fftSize = 1024;
    // metronome: straight to the speakers (not in the mix, the meters or the export)
    this.metroOut = c.createGain(); this.metroOut.connect(c.destination);
    this.metroOn = false; this.metroVol = 0.6; this.clicks = new Set();
    // playlist tracks: a bus each (insert effects -> FX lanes -> pan -> volume -> master)
    this.tracks = new Map();
    this.clipSrcs = new Map();
    // level meters: analysers fed from channels, patterns and audio tracks, pulled by a silent sink
    this.meters = new Map();
    if (!this.offline) {
      this.meterSink = c.createGain(); this.meterSink.gain.value = 0; this.meterSink.connect(c.destination);
      // before the limiter: shows when the mix is pushed too hard (the clip light)
      this.preMeter = c.createAnalyser(); this.preMeter.fftSize = 512; this.masterGain.connect(this.preMeter); this.preMeter.connect(this.meterSink);
    }
    this.masterIn.connect(this.masterGain);
    this.masterGain.connect(this.glue); this.glue.connect(this.limiter); this.limiter.connect(this.clip); this.clip.connect(this.analyser); this.analyser.connect(c.destination);
    this.syncGraph(true);
  }

  stepDur(p) { return 60 / p.bpm / 4; }

  // ---------- meters ----------
  meter(key) {
    if (this.offline) return null;
    let a = this.meters.get(key);
    if (!a) { a = this.ctx.createAnalyser(); a.fftSize = 256; a.smoothingTimeConstant = 0; a.connect(this.meterSink); this.meters.set(key, a); }
    return a;
  }
  // peak level (0..1+) of 'ch:<id>', 'pat:<id>' or 'trk:<id>'
  level(key) {
    const a = this.meters.get(key);
    if (!a) return 0;
    const b = this._mb || (this._mb = new Float32Array(256));
    a.getFloatTimeDomainData(b);
    let pk = 0; for (let i = 0; i < b.length; i++) { const v = b[i] < 0 ? -b[i] : b[i]; if (v > pk) pk = v; }
    return pk;
  }
  // peak before the limiter (above 1 = the limiter/clipper is squashing the mix)
  preLevel() {
    if (!this.preMeter) return 0;
    const b = this._pm || (this._pm = new Float32Array(512));
    this.preMeter.getFloatTimeDomainData(b);
    let pk = 0; for (let i = 0; i < b.length; i++) { const v = b[i] < 0 ? -b[i] : b[i]; if (v > pk) pk = v; }
    return pk;
  }
  masterLevel() {
    const b = this._mm || (this._mm = new Float32Array(this.analyser.fftSize));
    this.analyser.getFloatTimeDomainData(b);
    let pk = 0, sq = 0; for (let i = 0; i < b.length; i++) { const v = Math.abs(b[i]); if (v > pk) pk = v; sq += b[i] * b[i]; }
    return { peak: pk, rms: Math.sqrt(sq / b.length) };
  }

  // ---------- metronome ----------
  click(t, accent) {
    if (this.offline || this.metroVol <= 0) return;
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle'; o.frequency.value = accent ? 1760 : 1180;
    const v = this.metroVol * (accent ? 1 : 0.7);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0005, t + 0.06);
    o.connect(g); g.connect(this.metroOut);
    o.start(t); o.stop(t + 0.07);
    this.clicks.add(o); o.onended = () => { this.clicks.delete(o); g.disconnect(); };
  }

  // ---------- graph structure ----------
  // one bus per playlist track; rebuilt only where its effects or lanes changed
  syncTracks() {
    const P = this.getProject();
    if (!P || !P.playlist) return;
    for (const t of P.playlist.tracks) this.trackNode(t);
    for (const [id, tn] of this.tracks) if (!P.playlist.tracks.some(t => t.id === id)) this.dropTrack(id);
  }
  trackNode(t) {
    let tn = this.tracks.get(t.id);
    if (!tn) {
      const c = this.ctx;
      tn = { in: c.createGain(), pan: c.createStereoPanner(), vol: c.createGain(), fx: new Map(), lanes: new Map(), key: null };
      tn.in.channelCount = 2; tn.in.channelCountMode = 'explicit'; tn.in.channelInterpretation = 'speakers';
      tn.vol.gain.value = t.vol === undefined ? 1 : t.vol; tn.pan.pan.value = t.pan || 0;
      tn.pan.connect(tn.vol); tn.vol.connect(this.masterIn);
      if (!this.offline) tn.vol.connect(this.meter('trk:' + t.id));
      this.tracks.set(t.id, tn);
    }
    this.wireTrack(t, tn);
    return tn;
  }
  wireTrack(t, tn) {
    const fx = t.fx || [], lanes = t.lanes || [];
    const key = fx.map(f => f.id + ':' + f.type + (f.on === false ? '-' : '')).join(',') + '|' + lanes.map(l => l.id + ':' + l.type).join(',');
    if (key === tn.key) return;
    tn.key = key;
    const c = this.ctx, P = this.getProject();
    const oldF = tn.fx; tn.fx = new Map();
    for (const f of fx) { let n = oldF.get(f.id); if (!n || n.type !== f.type) n = TFX.make(c, f, P); else oldF.delete(f.id); tn.fx.set(f.id, n); }
    for (const n of oldF.values()) n.dispose();
    const oldL = tn.lanes; tn.lanes = new Map();
    for (const l of lanes) if (FX.TYPES[l.type] && FX.TYPES[l.type].kind !== 'slice') { const old = oldL.get(l.id); tn.lanes.set(l.id, old && old.ltype === l.type ? old : Object.assign(makeLaneNode(c, l, this), { ltype: l.type })); }
    for (const [id, ln] of oldL) if (tn.lanes.get(id) !== ln) { try { ln.output.disconnect(); } catch (e) { /* gone */ } }
    // in -> effects that are on -> lanes -> pan
    tn.in.disconnect();
    let node = tn.in;
    for (const f of fx) { const n = tn.fx.get(f.id); n.output.disconnect(); if (f.on === false) continue; node.connect(n.input); node = n.output; }
    for (const l of lanes) { const ln = tn.lanes.get(l.id); if (!ln) continue; ln.output.disconnect(); node.connect(ln.input); node = ln.output; }
    node.connect(tn.pan);
  }
  dropTrack(id) {
    const tn = this.tracks.get(id);
    if (!tn) return;
    try { tn.vol.disconnect(); } catch (e) { /* gone */ }
    for (const n of tn.fx.values()) n.dispose();
    this.tracks.delete(id);
  }
  // apply a track's volume, pan and effect settings right away (also while stopped: monitoring)
  liveTrack(t) {
    const tn = this.trackNode(t), now = this.ctx.currentTime, P = this.getProject();
    tn.vol.gain.setTargetAtTime(t.vol === undefined ? 1 : t.vol, now, 0.01);
    tn.pan.pan.setTargetAtTime(t.pan || 0, now, 0.01);
    for (const f of t.fx || []) { const n = tn.fx.get(f.id); if (n) this.fxSet(n, f, P, now); }
  }
  fxSet(n, f, P, t) {
    const k = JSON.stringify(f.params) + '|' + P.bpm;
    if (k === n.lastKey) return;
    n.lastKey = k;
    n.set(Object.assign(TFX.defaults(f.type), f.params), P, t);
  }

  syncGraph(force) {
    const P = this.getProject();
    this.syncTracks();
    // a pattern plays through the bus of each track it sits on (and straight to the master in pattern mode)
    const inst = new Set(P.patterns.map(p => p.id));
    const pids = new Set(inst), tids = new Set(P.playlist.tracks.map(t => t.id));
    for (const cl of P.playlist.clips) if (cl.pattern && pids.has(cl.pattern) && tids.has(cl.track)) inst.add(cl.pattern + '@' + cl.track);
    const ikeys = [...inst].sort();
    const key = P.patterns.map(p => p.id + '[' + P.channels.map(ch => ch.id + ':' + ((p.rows[ch.id] || {}).lanes || []).map(l => l.id).join(',')).join('|') + '#' + p.master.lanes.map(l => l.id).join(',') + ']').join('') + '/' + ikeys.join(',');
    if (!force && key === this.structKey) return;
    this.structKey = key;
    const c = this.ctx;
    const oldP = this.patNodes;
    this.patNodes = new Map();
    for (const ik of ikeys) {
      const at = ik.indexOf('@'), pid = at < 0 ? ik : ik.slice(0, at), tid = at < 0 ? null : ik.slice(at + 1);
      const p = P.patterns.find(x => x.id === pid), tr = tid && P.playlist.tracks.find(x => x.id === tid);
      if (!p || (tid && !tr)) continue;
      let pn = oldP.get(ik);
      if (!pn) {
        pn = { bus: c.createGain(), out: c.createGain(), lanes: new Map(), chans: new Map() };
        pn.out.connect(tr ? this.trackNode(tr).in : this.masterIn);
        if (!this.offline) pn.out.connect(this.meter('pat:' + p.id));
      }
      oldP.delete(ik);
      // pattern master lanes: bus -> lanes -> out
      const oldL = pn.lanes;
      pn.lanes = new Map();
      for (const l of p.master.lanes) pn.lanes.set(l.id, oldL.get(l.id) || makeLaneNode(c, l, this));
      pn.bus.disconnect();
      let node = pn.bus;
      for (const l of p.master.lanes) { const ln = pn.lanes.get(l.id); ln.output.disconnect(); node.connect(ln.input); node = ln.output; }
      node.connect(pn.out);
      // channel rows
      const oldC = pn.chans;
      pn.chans = new Map();
      for (const ch of P.channels) {
        const row = p.rows[ch.id];
        if (!row) continue;
        let cn = oldC.get(ch.id);
        if (!cn) { cn = { in: c.createGain(), pan: c.createStereoPanner(), gain: c.createGain(), lanes: new Map() }; cn.pan.connect(cn.gain); cn.gain.connect(pn.bus); if (!this.offline) cn.gain.connect(this.meter('ch:' + ch.id)); }
        oldC.delete(ch.id);
        const oL = cn.lanes;
        cn.lanes = new Map();
        for (const l of row.lanes) cn.lanes.set(l.id, oL.get(l.id) || makeLaneNode(c, l, this));
        cn.in.disconnect();
        let n = cn.in;
        for (const l of row.lanes) { const ln = cn.lanes.get(l.id); ln.output.disconnect(); n.connect(ln.input); n = ln.output; }
        n.connect(cn.pan);
        pn.chans.set(ch.id, cn);
      }
      for (const cn of oldC.values()) { try { cn.gain.disconnect(); } catch (e) { /* gone */ } }
      this.patNodes.set(ik, pn);
    }
    for (const pn of oldP.values()) { try { pn.out.disconnect(); } catch (e) { /* gone */ } }
  }

  // ---------- row loop rendering ----------
  rowKey(ch, row, p, P, loopIdx) {
    if (row.piano) {
      const vk = ch.vst && typeof VstSeq !== 'undefined' ? VstSeq.key(ch, row, P) : '';
      const ik = ch.inst ? ch.inst.id + (typeof InstBank !== 'undefined' && InstBank.loaded(ch.inst.id) ? '+' : '') : '';
      return JSON.stringify(['piano', ch.type, ch.params, ch.sampleId, row.notes, row.len, P.bpm, P.swing, vk, vk && VstSeq.has(vk), ik]);
    }
    const hasChance = row.steps.some(s => s.on && s.chance < 1);
    return JSON.stringify([ch.type, ch.params, ch.sampleId, ch.choke, row.steps, row.len, P.bpm, P.swing, hasChance ? loopIdx : 0, this.chokeSig(ch, row, p, P)]);
  }

  chokeSig(ch, row, p, P) {
    if (!ch.choke) return '';
    return P.channels.filter(o => o !== ch && o.choke === ch.choke && p.rows[o.id] && p.rows[o.id].len === row.len).map(o => p.rows[o.id].steps.map(s => s.on ? 1 : 0).join('')).join('/');
  }

  hits(ch, row, P, loopIdx) {
    const sd = this.stepDur(P), out = [];
    let seed = (loopIdx + 1) * 7919 + ch.id.length * 131 + ch.id.charCodeAt(ch.id.length - 1);
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let s = 0; s < row.len; s++) {
      const st = row.steps[s];
      if (!st || !st.on) continue;
      if (st.chance < 1 && rnd() > st.chance) continue;
      const base = s * sd + (s % 2 === 1 ? P.swing * sd * 0.5 : 0) + (st.nudge || 0) * sd * 0.5;
      const r = st.ratchet || 1;
      for (let j = 0; j < r; j++) out.push({ t: base + j * sd / r, v: st.v * (1 - j * 0.1), pan: st.pan || 0 });
    }
    return out;
  }

  getRowBuffer(ch, row, p, P, loopIdx) {
    const id = p.id + '/' + ch.id;
    const key = this.rowKey(ch, row, p, P, loopIdx);
    const slot = this.rowCache.get(id);
    const cached = slot && slot.get(key);
    if (cached) return cached;
    const sr = this.ctx.sampleRate, sd = this.stepDur(P);
    const N = Math.max(1, Math.round(row.len * sd * sr));
    const L = new Float32Array(N), R = new Float32Array(N);
    if (row.piano) { this.renderNotes(ch, row, P, L, R, N); return this.finishRow(id, key, L, R, N); }
    const sample = ch.type === 'sample' ? this.samples.get(ch.sampleId) : null;
    const os = Voices.render(ch.type, ch.params, sr, sample);
    const myHits = this.hits(ch, row, P, loopIdx);
    let cuts = myHits.map(h => h.t);
    if (ch.choke) {
      for (const o of P.channels) {
        const orow = p.rows[o.id];
        if (o !== ch && o.choke === ch.choke && orow && orow.len === row.len) cuts = cuts.concat(this.hits(o, orow, P, loopIdx).map(h => h.t));
      }
      cuts.sort((a, b) => a - b);
    }
    const loopSec = N / sr;
    for (const h of myHits) {
      const start = Math.round(h.t * sr);
      let limit = os.length;
      if (ch.choke) {
        let next = cuts.find(c => c > h.t + 1e-4);
        if (next === undefined) next = cuts[0] + loopSec;
        limit = Math.min(limit, Math.max(1, Math.round((next - h.t) * sr)));
      } else limit = Math.min(limit, N);
      const g = h.v * (0.5 + 0.5 * h.v);
      const th = (h.pan + 1) * Math.PI / 4;
      const gl = g * Math.min(1, Math.SQRT2 * Math.cos(th)), gr = g * Math.min(1, Math.SQRT2 * Math.sin(th));
      const fade = Math.min(limit, Math.round(sr * 0.004));
      for (let i = 0; i < limit; i++) {
        const f = i > limit - fade ? (limit - i) / fade : 1;
        let k = (start + i) % N; if (k < 0) k += N;
        const s = os[i] * f;
        L[k] += s * gl; R[k] += s * gr;
      }
    }
    return this.finishRow(id, key, L, R, N);
  }

  // piano-roll rows: every note is the channel's sound pitched to its key (C4 = MIDI 60 = original pitch).
  // A VST channel uses the sequence the bridge rendered through the plugin, once it has arrived.
  renderNotes(ch, row, P, L, R, N) {
    const sr = this.ctx.sampleRate, sd = this.stepDur(P);
    const seq = ch.vst && typeof VstSeq !== 'undefined' ? VstSeq.get(VstSeq.key(ch, row, P)) : null;
    if (seq) {
      const ratio = seq.sr / sr, M = Math.floor((seq.L.length - 1) / ratio);
      for (let i = 0; i < M; i++) {
        const x = i * ratio, i0 = x | 0, f = x - i0, k = i % N;
        L[k] += seq.L[i0] + (seq.L[i0 + 1] - seq.L[i0]) * f;
        R[k] += seq.R[i0] + (seq.R[i0 + 1] - seq.R[i0]) * f;
      }
      return;
    }
    // multi-sampled instrument: nearest recorded note per key
    const bank = ch.inst && typeof InstBank !== 'undefined' ? InstBank.get(ch.inst.id) : null;
    if (bank) {
      const rel = bank.rel * 2 * (ch.params.decay === undefined ? 0.5 : ch.params.decay);
      for (const n of row.notes || []) {
        if (n.s >= row.len) continue;
        const start = Math.round(Engine.noteTime(n.s, sd, P.swing) * sr), gate = Math.max(1, Math.round(n.l * sd * sr));
        InstBank.mixNote(bank, n.k + (ch.params.tune || 0), n.v, start, gate, rel, sr, L, R, N, true);
      }
      return;
    }
    const sample = ch.type === 'sample' ? this.samples.get(ch.sampleId) : null;
    if (ch.type === 'sample' && !sample) return;
    const rel = Math.round(sr * 0.04);
    for (const n of row.notes || []) {
      if (n.s >= row.len) continue;
      const os = Voices.render(ch.type, Object.assign({}, ch.params, { tune: (ch.params.tune || 0) + n.k - 60 }), sr, sample);
      const t = Engine.noteTime(n.s, sd, P.swing);
      const start = Math.round(t * sr), gate = Math.max(1, Math.round(n.l * sd * sr));
      const limit = Math.min(os.length, gate + rel, N);
      const g = n.v * (0.5 + 0.5 * n.v);
      const fade = Math.min(limit, Math.round(sr * 0.003));
      for (let i = 0; i < limit; i++) {
        let f = i > gate ? 1 - (i - gate) / rel : 1;
        if (i > limit - fade) f *= (limit - i) / fade;
        const k = (start + i) % N, v = os[i] * f * g;
        L[k] += v; R[k] += v;
      }
    }
  }
  static noteTime(s, sd, swing) { return s * sd + (Number.isInteger(s) && s % 2 === 1 ? swing * sd * 0.5 : 0); }

  finishRow(id, key, L, R, N) {
    const sr = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(2, N, sr);
    buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
    const rev = this.ctx.createBuffer(2, N, sr);
    const rl = new Float32Array(N), rr = new Float32Array(N);
    for (let i = 0; i < N; i++) { rl[i] = L[N - 1 - i]; rr[i] = R[N - 1 - i]; }
    rev.copyToChannel(rl, 0); rev.copyToChannel(rr, 1);
    const entry = { key, buf, rev };
    let slot = this.rowCache.get(id);
    if (!slot) { slot = new Map(); this.rowCache.set(id, slot); }
    slot.set(key, entry);
    if (slot.size > 8) slot.delete(slot.keys().next().value);
    return entry;
  }

  // ---------- playback ----------
  playSeg(dest, buffer, offset, when, dur, rate, gain, rateCurve) {
    if (dur <= 0.0005 || gain <= 0) return;
    const c = this.ctx;
    const xf = Math.min(0.004, dur / 4), half = xf / 2;
    const bd = buffer.duration;
    let off = (offset - half * rate) % bd; if (off < 0) off += bd;
    const src = c.createBufferSource();
    src.buffer = buffer; src.loop = true; src.loopStart = 0; src.loopEnd = bd;
    src.playbackRate.value = rate;
    if (rateCurve) src.playbackRate.setValueCurveAtTime(rateCurve, Math.max(0, when), dur);
    const g = c.createGain();
    const ws = Math.max(0, when - half);
    g.gain.setValueAtTime(0, ws);
    g.gain.linearRampToValueAtTime(gain, when + half);
    g.gain.setValueAtTime(gain, when + dur - half);
    g.gain.linearRampToValueAtTime(0, when + dur + half);
    src.connect(g); g.connect(dest);
    src.start(ws, off);
    src.stop(when + dur + half + 0.01);
    src.onended = () => g.disconnect();
  }

  static runInfo(lane, step, len) {
    const st = lane.steps[step];
    if (!st || !st.on) return null;
    const on = i => lane.steps[((i % len) + len) % len].on;
    let k = 0;
    while (k < len - 1 && on(step - k - 1)) k++;
    if (k === len - 1) return { k: step, n: len, start: 0, v: st.v };
    let n = k + 1;
    while (n < len && on(step + (n - k))) n++;
    return { k, n, start: ((step - k) % len + len) % len, v: st.v };
  }

  static masterLanesOn(p) { return p.master.fxMute ? [] : p.master.lanes.filter(l => l.enabled); }

  vstClipBuf(ch, row, P, clip) {
    if (typeof VstSeq === 'undefined') return null;
    const k = VstSeq.clipKey(ch, row, P, clip);
    if (!k) return null;
    this.vstBufs = this.vstBufs || new Map();
    if (this.vstBufs.has(k)) return this.vstBufs.get(k);
    const data = VstSeq.get(k);
    if (!data) { if (!this.offline) VstSeq.sync(); return null; }
    const b = this.ctx.createBuffer(2, data.L.length, data.sr);
    b.copyToChannel(data.L, 0); b.copyToChannel(data.R, 1);
    this.vstBufs.set(k, b);
    if (this.vstBufs.size > 64) this.vstBufs.delete(this.vstBufs.keys().next().value);
    return b;
  }

  // a playlist track's FX lane on the song timeline: steps = {song step: intensity}; a run of painted steps is one gesture
  static linRun(l, s) {
    const st = l.steps || {}, v = st[s];
    if (v === undefined) return null;
    let k = 0; while (k < 4096 && st[s - k - 1] !== undefined) k++;
    let n = k + 1; while (n < 4096 && st[s + (n - k)] !== undefined) n++;
    return { k, n, start: s - k, v };
  }

  scheduleRow(ch, row, cn, p, P, step, t0, d, local, fresh, extra) {
    const loopIdx = Math.floor(local / row.len);
    const entry = this.getRowBuffer(ch, row, p, P, loopIdx);
    const len = row.len, mstep = local % p.len;
    const runs = [];
    for (const l of row.lanes) if (l.enabled && FX.TYPES[l.type].kind === 'slice') { const ri = Engine.runInfo(l, step, len); if (ri) runs.push([l, ri]); }
    for (const l of Engine.masterLanesOn(p)) if (FX.TYPES[l.type].kind === 'slice') { const ri = Engine.runInfo(l, mstep, p.len); if (ri) runs.push([l, ri]); }
    if (extra) for (const r of extra) runs.push(r);
    this.playSlices(cn.in, entry, len, step, runs, t0, d, fresh, loopIdx, 1);
  }

  // one step of a loop buffer ({buf, rev}), rearranged by the slice effects that are on (runs: [lane, run info])
  playSlices(dest, entry, len, step, runs, t0, d, fresh, loopIdx, gain) {
    let rate = 1, glide = null, primary = null, ri = null;
    for (const [l, r] of runs) {
      if (l.type === 'pitch') { rate *= Math.pow(2, l.params.semis * r.v / 12); if (l.params.glide !== 'off') glide = l.params.glide; }
      else if (!primary) { primary = l; ri = r; }
    }
    const buf = entry.buf, bd = buf.duration;
    let rc = null;
    if (glide) {
      rc = new Float32Array(16);
      for (let i = 0; i < 16; i++) { const x = i / 15; rc[i] = glide === 'up' ? rate * (0.5 + 0.5 * x) : rate * (1 - 0.5 * x); }
    }
    if (!primary) { this.playSeg(dest, buf, step * d, t0, d, rate, gain, rc); return; }
    const pp = primary.params;
    const capStep = (((step - ri.k) % len) + len) % len;
    const lvl = (0.55 + 0.45 * ri.v) * gain;
    switch (primary.type) {
      case 'stutter': {
        const nr = +pp.rate, sub = d / nr, total = ri.n * nr;
        const cap = (pp.capture === 'step' ? step : capStep) * d;
        for (let j = 0; j < nr; j++) {
          const gk = ri.k * nr + j;
          const r = rate * Math.pow(2, (pp.pitch * gk / Math.max(1, total - 1)) / 12);
          this.playSeg(dest, buf, cap, t0 + j * sub, sub * pp.gate, r, (1 - pp.decay * gk / total) * lvl);
        }
        break;
      }
      case 'loop': {
        const Lk = pp.length * d;
        let pos = (ri.k * d) % Lk, tt = t0, rem = d;
        const g = (1 - pp.decay * ri.k / ri.n) * lvl;
        while (rem > 1e-5) {
          const seg = Math.min(Lk - pos, rem);
          this.playSeg(dest, buf, capStep * d + pos, tt, seg * (pos === 0 ? pp.gate : 1), rate, g);
          tt += seg; rem -= seg; pos = 0;
        }
        break;
      }
      case 'reverse': {
        const src = pp.mode === 'step' ? step : (capStep + ri.n - 1 - ri.k) % len;
        this.playSeg(dest, entry.rev, bd - (src + 1) * d, t0, d, rate, lvl);
        break;
      }
      case 'tape': {
        if (ri.k !== 0 && !fresh) break; // the run's first step plays the whole ramp
        const k0 = ri.k, steps = ri.n - k0, dur = steps * d;
        const curve = new Float32Array(64), e = pp.end;
        for (let i = 0; i < 64; i++) {
          const x = (k0 + (i / 63) * steps) / ri.n;
          const y = pp.dir === 'stop' ? 1 - (1 - e) * Math.pow(x, pp.curve) : e + (1 - e) * Math.pow(x, pp.curve);
          curve[i] = Math.max(0.01, y * rate);
        }
        this.playSeg(dest, buf, step * d, t0, dur, curve[0], lvl, curve);
        break;
      }
      case 'shuffle': {
        let h = (pp.seed * 2654435761 + step * 40503 + (pp.everyLoop ? loopIdx * 9973 : 0)) >>> 0;
        h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13;
        const jump = 1 + (h % Math.max(1, pp.range));
        this.playSeg(dest, buf, ((step + jump) % len) * d, t0, d, rate, lvl);
        break;
      }
      default:
        this.playSeg(dest, buf, step * d, t0, d, rate, gain, rc);
    }
  }

  // older code paths: the volume stage of a track's bus
  trackGain(t) { return this.trackNode(t).vol; }
  // a sample as an AudioBuffer (stereo when it has a right channel), and reversed (for the Reverse effect)
  sampleBuf(smp) {
    this.audioBufs = this.audioBufs || new Map();
    let buf = this.audioBufs.get(smp.id);
    if (!buf || buf.length !== smp.data.length || buf.sampleRate !== smp.rate) {
      buf = this.ctx.createBuffer(smp.data2 ? 2 : 1, smp.data.length, smp.rate);
      buf.copyToChannel(smp.data, 0); if (smp.data2) buf.copyToChannel(smp.data2, 1);
      this.audioBufs.set(smp.id, buf);
    }
    return buf;
  }
  sampleRev(smp) {
    this.revBufs = this.revBufs || new Map();
    const buf = this.sampleBuf(smp);
    let r = this.revBufs.get(smp.id);
    if (!r || r.length !== buf.length) {
      r = this.ctx.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
      for (let ch = 0; ch < buf.numberOfChannels; ch++) { const a = buf.getChannelData(ch), b = new Float32Array(a.length); for (let i = 0, n = a.length; i < n; i++) b[i] = a[n - 1 - i]; r.copyToChannel(b, ch); }
      this.revBufs.set(smp.id, r);
    }
    return r;
  }
  // audio clips (recordings, dropped files): started at their first step, or mid-clip when playback starts inside one.
  // A slice effect painted on the track replaces those steps with the rearranged audio
  scheduleAudioClips(P, st, tick, t0, d, sliceRuns) {
    const tracks = new Map(P.playlist.tracks.map(t => [t.id, t]));
    const anySolo = P.playlist.tracks.some(t => t.solo);
    for (const c of P.playlist.clips) {
      if (!c.sampleId || st < c.start || st >= c.start + c.len) continue;
      const t = tracks.get(c.track);
      if (!t || t.mute || (anySolo && !t.solo)) continue;
      const smp = this.samples.get(c.sampleId);
      if (!smp) continue;
      const buf = this.sampleBuf(smp), tn = this.trackNode(t);
      const into = st - c.start, fresh = st === c.start || tick === this.startTick;
      const runs = sliceRuns && sliceRuns.get(t.id);
      const vol = c.gain === undefined ? 1 : c.gain;
      if (fresh) {
        const off = ((c.offset || 0) + into) * d, dur = (c.len - into) * d;
        if (off < buf.duration) {
          const s = this.ctx.createBufferSource(), g = this.ctx.createGain(), gate = this.ctx.createGain();
          s.buffer = buf;
          if (c.fadeIn || c.fadeOut) {
            g.gain.setValueAtTime(vol * Engine.clipFade(c, into), t0);
            for (let k = 1; k <= c.len - into; k++) g.gain.linearRampToValueAtTime(vol * Engine.clipFade(c, into + k), t0 + k * d);
          } else g.gain.value = vol;
          s.connect(g); g.connect(gate); gate.connect(tn.in);
          const end = t0 + Math.min(dur, buf.duration - off);
          s.start(t0, off); s.stop(end + 0.01);
          g.gain.setTargetAtTime(0, end - 0.004, 0.001);
          const old = this.clipSrcs.get(c.id);
          if (old) { try { old.s.stop(t0); } catch (e) { /* done */ } }
          const a = { s, g, gate, ducked: false };
          if (runs && runs.length) { gate.gain.value = 0; a.ducked = true; }
          this.clipSrcs.set(c.id, a);
          s.onended = () => { if (this.clipSrcs.get(c.id) === a) this.clipSrcs.delete(c.id); g.disconnect(); gate.disconnect(); };
        }
      }
      const cs = this.clipSrcs.get(c.id);
      if (runs && runs.length) {
        if (cs && !cs.ducked) { cs.gate.gain.setValueAtTime(1, Math.max(0, t0 - 0.002)); cs.gate.gain.linearRampToValueAtTime(0, t0 + 0.002); cs.ducked = true; }
        const lenSteps = Math.max(1, Math.ceil(buf.duration / d));
        this.playSlices(tn.in, { buf, rev: this.sampleRev(smp) }, lenSteps, (c.offset || 0) + into, runs, t0, d, fresh, 0, vol * Engine.clipFade(c, into + 0.5));
      } else if (cs && cs.ducked) { cs.gate.gain.setValueAtTime(0, Math.max(0, t0 - 0.002)); cs.gate.gain.linearRampToValueAtTime(1, t0 + 0.002); cs.ducked = false; }
    }
  }
  // per step: track volume, pan, insert-effect settings (automatable) and the FX lanes that are not slices
  scheduleTracks(P, song, t0, d, auto) {
    const ramp = (param, a, b) => { param.cancelScheduledValues(t0); param.setValueAtTime(a, t0); param.linearRampToValueAtTime(b, t0 + d); };
    const inSong = song !== null && song !== undefined;
    for (const t of P.playlist.tracks) {
      const tn = this.trackNode(t);
      const av = auto['track.vol:' + t.id], ap = auto['track.pan:' + t.id];
      if (av) ramp(tn.vol.gain, av[0], av[1]); else tn.vol.gain.setTargetAtTime(t.vol === undefined ? 1 : t.vol, t0, 0.01);
      if (ap) ramp(tn.pan.pan, ap[0], ap[1]); else tn.pan.pan.setTargetAtTime(t.pan || 0, t0, 0.01);
      for (const f of t.fx || []) { const n = tn.fx.get(f.id); if (n) this.fxSet(n, f, P, t0); }
      for (const l of t.lanes || []) {
        const ln = tn.lanes.get(l.id);
        if (!ln) continue;
        ln.update(l.params, P);
        const v = inSong && l.enabled !== false && l.steps ? l.steps[song] : undefined;
        if (v !== undefined) ln.on(t0, d, v, song); else ln.off(t0);
      }
    }
  }

  // gain of a playlist clip at a position (steps from its start); fades use an equal-power curve
  static clipFade(c, pos) {
    if (!c || (!c.fadeIn && !c.fadeOut)) return 1;
    let x = 1;
    if (c.fadeIn) x = Math.min(x, pos / c.fadeIn);
    if (c.fadeOut) x = Math.min(x, (c.len - pos) / c.fadeOut);
    x = Math.max(0, Math.min(1, x));
    return Math.sin(x * Math.PI / 2);
  }

  songLen(P) {
    let end = 0;
    for (const c of P.playlist.clips) end = Math.max(end, c.start + c.len);
    return Math.max(16, Math.ceil(end / 16) * 16);
  }

  // which patterns sound at this tick, and where inside them
  instancesAt(tick, P) {
    if (P.mode !== 'song') {
      const p = P.patterns.find(x => x.id === P.curPattern) || P.patterns[0];
      return { song: null, list: [{ p, local: tick, fresh: tick === this.startTick }] };
    }
    const len = this.songLen(P), st = (this.songStart + tick) % len;
    const list = [];
    const anySolo = P.playlist.tracks.some(t => t.solo);
    const muted = new Set(P.playlist.tracks.filter(t => t.mute || (anySolo && !t.solo)).map(t => t.id));
    for (const c of P.playlist.clips) {
      if (st < c.start || st >= c.start + c.len || muted.has(c.track)) continue;
      const p = P.patterns.find(x => x.id === c.pattern);
      if (p) list.push({ p, clip: c, pos: st - c.start, local: st - c.start + (c.offset || 0), fresh: st === c.start || tick === this.startTick });
    }
    return { song: st, list };
  }

  applyLanes(lanes, nodes, step, t0, d, P, enabledAll) {
    for (const l of lanes) {
      const ln = nodes.get(l.id);
      if (!ln) continue;
      ln.update(l.params, P);
      if (FX.TYPES[l.type].kind === 'slice') continue;
      const st = l.steps[step];
      if (enabledAll && l.enabled && st && st.on) ln.on(t0, d, st.v, step); else ln.off(t0);
    }
  }

  scheduleTick(tick, t0) {
    const P = this.getProject();
    this.syncGraph(false);
    const inst = this.instancesAt(tick, P);
    // automation (song mode): lanes set their controls for this step and ramp to the next one; tempo too
    const auto = inst.song !== null && inst.song !== undefined && typeof autoApply === 'function' ? autoApply(P, inst.song, typeof Auto !== 'undefined' && !this.offline ? Auto.touched : null) : {};
    const d = this.stepDur(P);
    this.lastD = d;
    const anySolo = P.channels.some(c => c.solo);
    // clip fades: each pattern's output gain follows the loudest clip playing it, ramped across the step
    const fades = new Map(), ikOf = it => (it.clip ? it.p.id + '@' + it.clip.track : it.p.id);
    for (const it of inst.list) {
      const g0 = Engine.clipFade(it.clip, it.pos), g1 = Engine.clipFade(it.clip, it.pos + 1);
      const k = ikOf(it), f = fades.get(k);
      fades.set(k, f ? [Math.max(f[0], g0), Math.max(f[1], g1)] : [g0, g1]);
    }
    // slice effects painted on playlist tracks, at this song step
    const song = inst.song, sliceRuns = new Map();
    if (song !== null && song !== undefined) for (const t of P.playlist.tracks) {
      let rs = null;
      for (const l of t.lanes || []) if (l.enabled !== false && FX.TYPES[l.type] && FX.TYPES[l.type].kind === 'slice') { const ri = Engine.linRun(l, song); if (ri) (rs || (rs = [])).push([l, ri]); }
      if (rs) sliceRuns.set(t.id, rs);
    }
    for (const [pid, [g0, g1]] of fades) {
      const pn = this.patNodes.get(pid);
      if (!pn) continue;
      const g = pn.out.gain;
      g.cancelScheduledValues(t0); g.setValueAtTime(g0, t0); g.linearRampToValueAtTime(g1, t0 + d);
    }
    const ramp = (param, a, b) => { param.cancelScheduledValues(t0); param.setValueAtTime(a, t0); param.linearRampToValueAtTime(b, t0 + d); };
    for (const it of inst.list) {
      const { p, local, fresh, clip, pos } = it;
      const pn = this.patNodes.get(ikOf(it));
      if (!pn) continue;
      const extra = clip ? sliceRuns.get(clip.track) : null;
      for (const ch of P.channels) {
        const row = p.rows[ch.id], cn = pn.chans.get(ch.id);
        if (!row || !cn) continue;
        const step = local % row.len;
        const av = auto['chan.vol:' + ch.id], ap = auto['chan.pan:' + ch.id];
        if (av) ramp(cn.gain.gain, av[0] * av[0], av[1] * av[1]); else cn.gain.gain.setTargetAtTime(ch.vol * ch.vol, t0, 0.01);
        if (ap) ramp(cn.pan.pan, ap[0], ap[1]); else cn.pan.pan.setTargetAtTime(ch.pan, t0, 0.01);
        this.applyLanes(row.lanes, cn.lanes, step, t0, d, P, true);
        if (ch.mute || (anySolo && !ch.solo)) continue;
        // a VST part with automated knobs: the bridge rendered this whole clip with the knobs moving
        if (clip && ch.vst && row.piano) { const vb = this.vstClipBuf(ch, row, P, clip); if (vb) { this.playSeg(cn.in, vb, pos * d, t0, d, 1, 1); continue; } }
        this.scheduleRow(ch, row, cn, p, P, step, t0, d, local, fresh, extra);
      }
      this.applyLanes(p.master.lanes, pn.lanes, local % p.len, t0, d, P, !p.master.fxMute);
    }
    if (song !== null && song !== undefined) this.scheduleAudioClips(P, song, tick, t0, d, sliceRuns);
    this.scheduleTracks(P, song, t0, d, auto);
    const am = auto['master.vol:'];
    if (am) ramp(this.masterGain.gain, am[0], am[1]); else this.masterGain.gain.setTargetAtTime(P.master.vol, t0, 0.01);
    if (!this.offline && this.metroOn) {
      const s = inst.song !== null && inst.song !== undefined ? inst.song : (inst.list[0] ? inst.list[0].local : tick);
      if (s % 4 === 0) this.click(t0, s % 16 === 0);
    }
    if (!this.offline) {
      const info = { tick, t: t0, d, song: inst.song, list: inst.list.map(i => ({ pid: i.p.id, local: i.local })) };
      this.uiQueue.push(info);
      this.recent.push(info); if (this.recent.length > 24) this.recent.shift();
    }
  }

  // countIn: bars of clicks before the song starts (used when recording)
  start(songPos, countIn) {
    if (this.playing) return;
    this.playing = true;
    this.tick = 0;
    this.startTick = 0;
    this.songStart = songPos || 0;
    this.nextTime = this.ctx.currentTime + 0.08;
    this.countIn = null;
    if (countIn > 0) {
      const beat = 4 * this.stepDur(this.getProject()), beats = countIn * 4;
      for (let b = 0; b < beats; b++) this.click(this.nextTime + b * beat, b % 4 === 0);
      this.countIn = { t0: this.nextTime, beats, beat };
      this.nextTime += beats * beat;
    }
    this.startTime = this.nextTime; // when song step songStart plays (audio recording lines up to this)
    this.restartLfos(this.startTime);
    const loop = () => {
      const P = this.getProject();
      while (this.nextTime < this.ctx.currentTime + 0.12) {
        this.scheduleTick(this.tick, this.nextTime);
        this.nextTime += this.stepDur(P);
        this.tick++;
      }
    };
    loop();
    this.timer = setInterval(loop, 20);
  }

  // tremolo, wobble, chorus…: phase 0 when the song starts
  restartLfos(t) { for (const tn of this.tracks.values()) for (const n of tn.fx.values()) if (n.restart) n.restart(t); }

  stop() {
    this.playing = false;
    clearInterval(this.timer);
    for (const o of this.clicks) { try { o.stop(); } catch (err) { /* done */ } }
    this.clicks.clear();
    this.countIn = null;
    for (const a of this.clipSrcs.values()) { try { a.g.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01); a.s.stop(this.ctx.currentTime + 0.06); } catch (err) { /* done */ } }
    this.clipSrcs = new Map();
    for (const tn of this.tracks.values()) for (const ln of tn.lanes.values()) ln.off(this.ctx.currentTime);
    this.uiQueue = [];
    this.recent = [];
    for (const pn of this.patNodes.values()) { try { pn.out.disconnect(); } catch (e) { /* ignore */ } }
    this.patNodes = new Map();
    this.structKey = '';
    this.syncGraph(true);
  }

  // where a channel's live notes go: through the bus of its instrument track (its effects), else the master
  auditionDest(ch) {
    const P = this.getProject(), t = P && P.playlist && P.playlist.tracks.find(x => x.ch === ch.id);
    return t ? this.trackNode(t).in : this.masterIn;
  }
  // opts: {vel 0..1, tune semitone offset}
  audition(ch, opts) {
    if (!ch) return;
    opts = opts || {};
    const dest = this.auditionDest(ch);
    const bank = ch.inst && typeof InstBank !== 'undefined' ? InstBank.get(ch.inst.id) : null;
    if (bank) {
      const sr = this.ctx.sampleRate, v = opts.vel === undefined ? 1 : opts.vel, len = Math.round(sr * (opts.len || (opts.hold ? 8 : 1.2)));
      const rel = bank.rel * 2 * (ch.params.decay === undefined ? 0.5 : ch.params.decay), N = len + Math.round(rel * sr);
      const L = new Float32Array(N), Rr = new Float32Array(N);
      InstBank.mixNote(bank, 60 + (ch.params.tune || 0) + (opts.tune || 0), v, 0, len, rel, sr, L, Rr, N, false);
      const b = this.ctx.createBuffer(2, N, sr); b.copyToChannel(L, 0); b.copyToChannel(Rr, 1);
      const s = this.ctx.createBufferSource(), g = this.ctx.createGain(), pn = this.ctx.createStereoPanner();
      s.buffer = b; g.gain.value = ch.vol * ch.vol; pn.pan.value = ch.pan;
      s.connect(g); g.connect(pn); pn.connect(dest); s.start();
      const ctx = this.ctx;
      return { stop() { const t = ctx.currentTime; g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.setTargetAtTime(0, t, Math.max(0.02, rel / 4)); try { s.stop(t + rel * 1.5 + 0.05); } catch (err) { /* done */ } } };
    }
    const sample = ch.type === 'sample' ? this.samples.get(ch.sampleId) : null;
    const params = opts.tune ? Object.assign({}, ch.params, { tune: ch.params.tune + opts.tune }) : ch.params;
    const os = Voices.render(ch.type, params, this.ctx.sampleRate, sample);
    if (os.length < 2) return;
    const b = this.ctx.createBuffer(1, os.length, this.ctx.sampleRate);
    b.copyToChannel(os, 0);
    const s = this.ctx.createBufferSource(), g = this.ctx.createGain(), pn = this.ctx.createStereoPanner();
    s.buffer = b; const v = opts.vel === undefined ? 1 : opts.vel; g.gain.value = ch.vol * ch.vol * v * (0.5 + 0.5 * v); pn.pan.value = ch.pan;
    s.connect(g); g.connect(pn); pn.connect(dest);
    s.start();
    // plugin sounds stop when the key is let go; drums ring out
    const ctx = this.ctx, held = opts.hold && ch.vst;
    return { stop() { if (!held) return; const t = ctx.currentTime; g.gain.setTargetAtTime(0, t, 0.05); try { s.stop(t + 0.4); } catch (err) { /* done */ } } };
  }
}

// ---------- lane nodes ----------
function makeLaneNode(c, lane, engine) {
  const T = FX.TYPES[lane.type];
  const input = c.createGain(), output = c.createGain();
  const node = { input, output, lastKey: '', update() {}, on() {}, off() {} };
  const tgt = (param, v, t, tc) => param.setTargetAtTime(v, t, tc || 0.003);

  if (T.kind === 'slice') {
    input.connect(output);
    return node;
  }

  if (T.kind === 'send') {
    input.connect(output);
    const send = c.createGain(); send.gain.value = 0;
    input.connect(send);
    if (lane.type === 'echo') {
      const lp = c.createBiquadFilter(); lp.type = 'lowpass';
      const dA = c.createDelay(4), dB = c.createDelay(4), fb = c.createGain();
      const pA = c.createStereoPanner(), pB = c.createStereoPanner();
      send.connect(lp); lp.connect(dA); dA.connect(pA); pA.connect(output);
      dA.connect(dB); dB.connect(pB); pB.connect(output);
      dB.connect(fb); fb.connect(lp);
      node.update = (pr, p) => {
        const key = JSON.stringify(pr) + p.bpm;
        if (key === node.lastKey) return;
        node.lastKey = key;
        const sd = 60 / p.bpm / 4, time = Math.min(1.9, pr.time * sd);
        dA.delayTime.value = time; dB.delayTime.value = time;
        fb.gain.value = Math.min(0.95, Math.sqrt(pr.feedback)) * 0.98;
        lp.frequency.value = pr.tone;
        pA.pan.value = -pr.spread; pB.pan.value = pr.spread;
      };
    } else {
      const conv = c.createConvolver(), ret = c.createGain();
      send.connect(conv); conv.connect(ret); ret.connect(output);
      node.update = (pr) => {
        ret.gain.value = pr.level;
        const key = pr.size + '|' + pr.damp;
        if (key === node.lastKey) return;
        node.lastKey = key;
        conv.buffer = makeIR(c, pr.size, pr.damp);
      };
    }
    node.on = (t, d, v) => tgt(send.gain, v, t);
    node.off = t => tgt(send.gain, 0, t, 0.006);
    node.update(lane.params, engine.getProject());
    return node;
  }

  // mod: dry/wet around an effect
  let cur = lane.params;
  const dry = c.createGain(), wet = c.createGain();
  dry.gain.value = 1; wet.gain.value = 0;
  input.connect(dry); dry.connect(output);
  let fxIn, fxOut;
  const setMix = (dv, wv, t) => { tgt(dry.gain, dv, t); tgt(wet.gain, wv, t); };
  node.off = t => setMix(1, 0, t);

  if (lane.type === 'filter') {
    const f = c.createBiquadFilter();
    fxIn = fxOut = f;
    node.update = pr => { f.type = pr.ftype; f.Q.value = pr.res; };
    node.on = (t, d, v) => {
      const pr = cur;
      const fr = pr.min * Math.pow(pr.max / pr.min, v);
      setMix(0, 1, t);
      if (pr.sweep === 'up') { f.frequency.setValueAtTime(pr.min, t); f.frequency.exponentialRampToValueAtTime(Math.max(pr.min + 1, fr), t + d); }
      else if (pr.sweep === 'down') { f.frequency.setValueAtTime(fr, t); f.frequency.exponentialRampToValueAtTime(pr.min, t + d); }
      else tgt(f.frequency, fr, t, 0.01);
    };
  } else if (lane.type === 'gate') {
    const g = c.createGain();
    fxIn = fxOut = g;
    node.on = (t, d, v) => {
      const pr = cur;
      setMix(0, 1, t);
      const n = +pr.div, sub = d / n;
      for (let i = 0; i < n; i++) {
        tgt(g.gain, 1, t + i * sub, 0.0015);
        tgt(g.gain, 1 - pr.depth * v, t + i * sub + pr.duty * sub, 0.002);
      }
    };
    const baseOff = node.off;
    node.off = t => { baseOff(t); tgt(g.gain, 1, t); };
  } else if (lane.type === 'crush') {
    const ws = c.createWaveShaper(); ws.oversample = '2x';
    const comp = c.createGain();
    ws.connect(comp);
    fxIn = ws; fxOut = comp;
    node.update = pr => {
      const key = pr.mode + pr.amount;
      if (key === node.lastKey) return;
      node.lastKey = key;
      ws.curve = crushCurve(pr.mode, pr.amount);
      comp.gain.value = pr.mode === 'drive' ? 0.7 : 1;
    };
    node.on = (t, d, v) => setMix(1 - v, v, t);
  } else if (lane.type === 'volume') {
    fxIn = fxOut = c.createGain();
    node.on = (t, d, v) => {
      const pr = cur;
      tgt(wet.gain, 0, t);
      if (pr.curve === 'in') { dry.gain.setValueAtTime(0.0001, t); dry.gain.linearRampToValueAtTime(v, t + d); }
      else if (pr.curve === 'out') { dry.gain.setValueAtTime(1, t); dry.gain.linearRampToValueAtTime(1 - v, t + d); }
      else if (pr.curve === 'duck') { dry.gain.setValueAtTime(Math.max(0.02, 1 - v * 0.95), t); dry.gain.setTargetAtTime(1, t + 0.01, d * 0.35); }
      else tgt(dry.gain, v, t);
    };
  } else if (lane.type === 'pan') {
    const pn = c.createStereoPanner();
    fxIn = fxOut = pn;
    node.on = (t, d, v, step) => {
      const pr = cur;
      setMix(0, 1, t);
      if (pr.mode === 'alt') tgt(pn.pan, (step % 2 ? 1 : -1) * v, t);
      else if (pr.mode === 'sweep') { pn.pan.setValueAtTime(-v, t); pn.pan.linearRampToValueAtTime(v, t + d); }
      else tgt(pn.pan, v * 2 - 1, t);
    };
  }
  input.connect(fxIn); fxOut.connect(wet); wet.connect(output);
  const upd = node.update;
  node.update = (pr, p) => { cur = pr; upd(pr, p); };
  node.update(lane.params, engine.getProject());
  return node;
}

function crushCurve(mode, amt) {
  const n = 4096, curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    let y;
    if (mode === 'bits') { const steps = Math.pow(2, 8 - amt * 6.5); y = Math.round(x * steps) / steps; }
    else if (mode === 'drive') { const k = 1 + amt * 25; y = Math.tanh(x * k) / Math.tanh(k); }
    else { y = Math.sin(x * (1 + amt * 7) * Math.PI / 2); }
    curve[i] = y;
  }
  return curve;
}

const irCache = new Map();
function makeIR(c, size, damp) {
  const key = c.sampleRate + '|' + size + '|' + damp;
  if (irCache.has(key) && irCache.get(key).ctx === c) return irCache.get(key).buf;
  const len = Math.floor(c.sampleRate * size), b = c.createBuffer(2, len, c.sampleRate);
  let seed = 1;
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let lp = 0;
    const a = 0.15 + damp * 0.8;
    for (let i = 0; i < len; i++) {
      seed = (seed * 16807 + ch * 31) % 2147483647;
      const n = (seed / 2147483647) * 2 - 1;
      lp += a * (n - lp);
      d[i] = lp * Math.pow(1 - i / len, 2.2) * (i < 200 ? i / 200 : 1);
    }
  }
  irCache.set(key, { ctx: c, buf: b });
  return b;
}

// ---------- export ----------
// opts: {mode: 'pattern'|'song', loops}
async function renderToBuffer(project, samples, opts, sr) {
  const P = JSON.parse(JSON.stringify(project));
  P.mode = opts.mode;
  const sd = 60 / P.bpm / 4;
  const probe = { songLen: Engine.prototype.songLen };
  const cur = P.patterns.find(x => x.id === P.curPattern) || P.patterns[0];
  const ticks = opts.mode === 'song' ? probe.songLen(P) : cur.len * (opts.loops || 1);
  // song length in seconds, following any tempo automation
  let songSec = ticks * sd;
  if (opts.mode === 'song' && P.autoRead !== false && (P.automation || []).some(l => l.type === 'tempo' && l.read !== false && l.points.length)) {
    const tl = P.automation.find(l => l.type === 'tempo' && l.read !== false && l.points.length), T = AUTO_TARGETS.tempo;
    songSec = 0; for (let i = 0; i < ticks; i++) songSec += 60 / Math.round(autoToReal(T, autoEval(tl, i))) / 4;
  }
  const tail = opts.tail === undefined ? 2.5 : opts.tail, total = 0.05 + songSec + tail;
  const ctx = new OfflineAudioContext(2, Math.ceil(total * sr), sr);
  const eng = new Engine(ctx, () => P, samples);
  eng.startTick = 0; eng.songStart = 0;
  eng.restartLfos(0.05);
  let t = 0.05;
  for (let i = 0; i < ticks; i++) { eng.scheduleTick(i, t); t += eng.lastD; }
  const end = t;
  for (const pn of eng.patNodes.values()) {
    for (const cn of pn.chans.values()) for (const ln of cn.lanes.values()) ln.off(end);
    for (const ln of pn.lanes.values()) ln.off(end);
  }
  for (const tn of eng.tracks.values()) for (const ln of tn.lanes.values()) ln.off(end);
  return ctx.startRendering();
}

// bits: 8 / 16 / 24; opts.mono downmixes, opts.normalize scales the peak to -0.3 dB
function encodeWav(buffer, bits, opts) {
  opts = opts || {};
  let chans = []; for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c));
  if (opts.mono && chans.length > 1) { const m = new Float32Array(buffer.length); for (const d of chans) for (let i = 0; i < m.length; i++) m[i] += d[i] / chans.length; chans = [m]; }
  if (opts.normalize) { let pk = 0; for (const d of chans) for (let i = 0; i < d.length; i++) pk = Math.max(pk, Math.abs(d[i])); if (pk > 1e-6) { const g = 0.966 / pk; chans = chans.map(d => d.map(x => x * g)); } }
  const ch = chans.length, sr = buffer.sampleRate, n = buffer.length, bps = bits / 8;
  const ab = new ArrayBuffer(44 + n * ch * bps), dv = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + n * ch * bps, true); ws(8, 'WAVE'); ws(12, 'fmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, ch, true); dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * ch * bps, true); dv.setUint16(32, ch * bps, true); dv.setUint16(34, bits, true);
  ws(36, 'data'); dv.setUint32(40, n * ch * bps, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, chans[c][i]));
    if (bits === 16) { dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
    else if (bits === 24) { const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff); dv.setUint8(o, v & 255); dv.setUint8(o + 1, (v >> 8) & 255); dv.setUint8(o + 2, (v >> 16) & 255); o += 3; }
    else { dv.setUint8(o, Math.round((s + 1) * 127.5)); o += 1; }
  }
  return new Blob([ab], { type: 'audio/wav' });
}
