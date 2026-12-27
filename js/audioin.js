// Riffinery - audio input: a microphone, a guitar or anything else through a USB audio interface.
//  * recording onto armed audio tracks (REC + play in song mode; punch in/out by toggling REC).
//    Every audio track picks its input: In 1, In 2, both mixed, or stereo. Tracks on the same input share a take.
//  * monitoring per track: the input plays through that track's effects (a guitar through the amp), volume and pan
//  * "Record sample" straight into a channel
//  * a level meter per input channel, an input gain, a latency fix (automatic, or measured with test clicks)
// The browser's own input is used when it allows it. Browsers that block it (Claude's built-in browser always
// does) get the input through the VST bridge instead (tools/vst_bridge.py reads the device and the page pulls it).
// Capture keeps the sound raw: no echo cancelling, noise suppression or automatic gain.
'use strict';

const AudioIn = (() => {
  const st = { stream: null, via: '', label: '', chans: 0, rate: 0, src: null, node: null, nodes: null, levels: [0, 0], error: '', opening: null, song: null, sample: null, test: false, measuring: null, bridge: null };
  const listeners = new Set();
  const INPUT_LABEL = { 1: 'In 1', 2: 'In 2', mix: 'In 1+2', stereo: 'Stereo' };
  function emit() {
    listeners.forEach(f => f());
    const s = status();
    document.querySelectorAll('.ain-status').forEach(n => { n.textContent = s.error || s.text; n.classList.toggle('warnc', !!s.error); });
  }
  // capture: 2048-frame chunks, one array per input channel, with the audio-clock time of their first frame
  const CAPTURE = `class TibCapture extends AudioWorkletProcessor {
    constructor() { super(); this.n = 0; this.k = 0; this.b = null; this.t = 0; }
    process(inputs) {
      const ins = inputs[0];
      if (!ins || !ins.length) return true;
      const k = Math.min(2, ins.length), len = ins[0].length;
      if (k !== this.k) { this.k = k; this.b = []; for (let c = 0; c < k; c++) this.b.push(new Float32Array(2048)); this.n = 0; }
      for (let i = 0; i < len; i++) {
        if (this.n === 0) this.t = currentTime + i / sampleRate;
        for (let c = 0; c < k; c++) this.b[c][this.n] = ins[c][i];
        if (++this.n === 2048) {
          this.port.postMessage({ t: this.t, d: this.b }, this.b.map(x => x.buffer));
          this.b = []; for (let c = 0; c < k; c++) this.b.push(new Float32Array(2048)); this.n = 0;
        }
      }
      return true;
    }
  }
  registerProcessor('riff-capture', TibCapture);`;
  // plays audio pulled from the VST bridge into the graph (for monitoring and the meters), with a small buffer
  const PLAYER = `class TibPlayer extends AudioWorkletProcessor {
    constructor() {
      super(); this.q = []; this.off = 0; this.have = 0; this.run = false;
      this.port.onmessage = e => { if (e.data === 'reset') { this.q = []; this.off = 0; this.have = 0; this.run = false; return; } this.q.push(e.data); this.have += e.data[0].length; };
    }
    process(inputs, outputs) {
      const out = outputs[0], len = out[0].length;
      if (!this.run) { if (this.have < sampleRate * 0.06) return true; this.run = true; }
      while (this.have > sampleRate * 0.35 && this.q.length > 1) { this.have -= this.q[0][0].length - this.off; this.q.shift(); this.off = 0; }
      for (let i = 0; i < len; i++) {
        if (!this.q.length) { this.run = false; break; }
        const c = this.q[0];
        for (let ch = 0; ch < out.length; ch++) out[ch][i] = c[Math.min(ch, c.length - 1)][this.off];
        this.off++; this.have--;
        if (this.off >= c[0].length) { this.q.shift(); this.off = 0; }
      }
      return true;
    }
  }
  registerProcessor('riff-player', TibPlayer);`;
  let workletReady = null;
  // once the browser has refused the input (Claude's built-in browser always does), go straight to the bridge
  let browserBlocked = false;
  const loadWorklets = ctx => workletReady || (workletReady = Promise.all([CAPTURE, PLAYER].map(code => ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))))));

  const audioTracks = () => (typeof P === 'function' && P() ? P().playlist.tracks.filter(t => t.kind === 'audio') : []);
  const armed = () => audioTracks().filter(t => t.arm);
  const monitored = () => audioTracks().filter(t => t.mon);
  const needed = () => !!(st.sample || st.song || st.test || st.measuring || armed().length || monitored().length);
  const defaultInput = () => '1';
  const inputOf = t => (t && t.input) || defaultInput();
  const trimGain = () => Math.pow(10, (Settings.get('audio').inGain || 0) / 20);
  const inClaude = () => navigator.userAgent.includes('Claude');

  function errText(e) {
    if (!e) return 'Could not open the input';
    if (e.name === 'NotAllowedError') return 'The browser blocked the microphone / audio input.' + (inClaude() ? ' Claude’s built-in browser never allows it: start the VST bridge (it can read the input for you), or start Riffinery with Riffinery.exe or Start Riffinery.bat (they open Chrome or Edge).' : ' Click the icon left of the address bar → Site settings → Microphone → Allow.');
    if (e.name === 'NotFoundError') return 'No audio input found. Plug in a microphone or audio interface' + (inClaude() ? ', or start the VST bridge (it can read the input for you).' : '.');
    if (e.name === 'NotReadableError') return 'The input is busy or failed (another program may be using it exclusively): ' + e.message;
    return 'Could not open the input: ' + e.message;
  }

  async function open() {
    if (st.src) return;
    if (st.opening) return st.opening;
    st.opening = (async () => {
      ensureAudio();
      const A = Settings.get('audio'), ctx = App.ctx;
      let err = null;
      try {
        await loadWorklets(ctx);
        const viaBridge = (A.inputId || '').startsWith('bridge:');
        if (!viaBridge && !(browserBlocked && Bridge.st.online)) { try { await openBrowser(A); } catch (e) { err = e; if (e.name === 'NotAllowedError') browserBlocked = true; } }
        if (!st.src) {
          // the browser said no (or the bridge was picked): read the input through the VST bridge
          if (!Bridge.st.checked) await Bridge.check().catch(() => {});
          if (viaBridge || Bridge.st.online) {
            try { await openBridge(viaBridge ? A.inputId.slice(7) : ''); err = null; } catch (e) { if (viaBridge || !err) err = e; else err.bridge = e.message; }
          }
        }
      } catch (e) { err = e; }
      if (!st.src) {
        st.error = errText(err) + (err && err.bridge ? ' (VST bridge: ' + err.bridge + ')' : '');
        st.opening = null; emit();
        throw new Error(st.error);
      }
      st.error = '';
      buildGraph();
      st.opening = null;
      meter(); syncMon(); emit();
    })();
    return st.opening;
  }
  async function openBrowser(A) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw Object.assign(new Error('this browser cannot record audio'), { name: 'NoSupport' });
    const c = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
    if (A.inputId) c.deviceId = { exact: A.inputId };
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: c }); } catch (e) {
      if (e.name !== 'OverconstrainedError' || !A.inputId) throw e;
      delete c.deviceId; stream = await navigator.mediaDevices.getUserMedia({ audio: c });
      toast('The saved input device is not plugged in: using the default input');
    }
    const tr = stream.getAudioTracks()[0], s = tr.getSettings ? tr.getSettings() : {};
    Object.assign(st, { stream, via: 'browser', label: tr.label || 'Audio input', chans: s.channelCount || 1, rate: App.ctx.sampleRate });
    st.src = App.ctx.createMediaStreamSource(stream);
    tr.onended = () => { st.error = 'The input was unplugged or stopped (' + st.label + ')'; close(); emit(); };
    st.node = new AudioWorkletNode(App.ctx, 'riff-capture', { numberOfOutputs: 1 });
    st.node.port.onmessage = e => onChunk(e.data.t, e.data.d, App.ctx.sampleRate);
  }
  // ---------- the input through the VST bridge ----------
  // a streaming linear resampler (bridge rate -> this page's rate), only for monitoring; takes keep the bridge rate
  function resampler(ratio) {
    let frac = 0, last = null;
    return chans => {
      if (Math.abs(ratio - 1) < 1e-9) return chans.map(a => a.slice());
      const n = chans[0].length, k = chans.length;
      if (!last) last = chans.map(a => a[0]);
      const outs = chans.map(() => []);
      let p = frac;
      while (p < n) { const i = Math.floor(p), f = p - i; for (let c = 0; c < k; c++) { const a = i === 0 ? last[c] : chans[c][i - 1], b = chans[c][i]; outs[c].push(a + (b - a) * f); } p += ratio; }
      frac = p - n; last = chans.map(a => a[n - 1]);
      return outs.map(a => Float32Array.from(a));
    };
  }
  async function openBridge(dev) {
    const r = await Bridge.req('/audio/open', { device: dev, channels: 2 }, { timeout: 8000 });
    Object.assign(st, { via: 'bridge', label: r.device, chans: r.channels, rate: r.rate });
    st.src = new AudioWorkletNode(App.ctx, 'riff-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    st.bridge = { pos: r.now, best: null, cps: [], rs: resampler(r.rate / App.ctx.sampleRate), timer: 0, fails: 0, alive: true, lat: (r.latency || 0.02) };
    pollBridge();
  }
  async function pollBridge() {
    const b = st.bridge;
    if (!b || !b.alive) return;
    const ctx = App.ctx, p0 = performance.now();
    try {
      const r = await fetch(Bridge.url + '/audio/pull?from=' + b.pos, { signal: AbortSignal.timeout(2500) });
      const p1 = performance.now();
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      const buf = await r.arrayBuffer();
      if (st.bridge !== b) return;
      const start = +r.headers.get('X-Start'), now = +r.headers.get('X-Now'), rate = +r.headers.get('X-Rate'), k = +r.headers.get('X-Channels') || 1;
      // the audio clock against the millisecond clock: currentTime only moves in steps, so the highest
      // recent (currentTime - now) is the true offset
      b.cps.push(ctx.currentTime - p1 / 1000); if (b.cps.length > 120) b.cps.shift();
      const cp = Math.max(...b.cps);
      // when the bridge read its frame `now`: the middle of the request; the fastest round trips are the surest
      const rtt = p1 - p0, off = (p0 + p1) / 2000 + cp - now / rate;
      if (!b.best || rtt <= b.best.rtt + 1 || p1 - b.best.at > 4000 || Math.abs(off - b.best.off) > 0.25) b.best = { off, rtt, at: p1 };
      const n = Math.floor(buf.byteLength / 4 / k);
      if (n > 0) {
        const f = new Float32Array(buf), g = trimGain(), chans = [];
        for (let c = 0; c < k; c++) { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = f[i * k + c] * g; chans.push(a); }
        b.pos = start + n;
        const out = b.rs(chans);
        if (out[0].length && st.src) st.src.port.postMessage(out, out.map(a => a.buffer));
        onChunk(start / rate + b.best.off - b.lat, chans, rate);
      }
      b.fails = 0;
    } catch (e) {
      if (st.bridge !== b) return;
      if (++b.fails > 6) { st.error = 'The VST bridge stopped sending the input: ' + e.message; close(); emit(); return; }
    }
    b.timer = setTimeout(pollBridge, 20);
  }

  // input -> gain -> stereo -> In 1 / In 2 / In 1+2 / Stereo pick-offs (meters, monitoring), plus the capture
  function buildGraph() {
    const c = App.ctx, n = {};
    n.trim = c.createGain(); n.trim.gain.value = st.via === 'bridge' ? 1 : trimGain();
    n.st2 = c.createGain(); n.st2.channelCount = 2; n.st2.channelCountMode = 'explicit'; n.st2.channelInterpretation = 'speakers';
    n.split = c.createChannelSplitter(2);
    n.sel = { 1: c.createGain(), 2: c.createGain(), mix: c.createGain(), stereo: n.st2 };
    n.sel.mix.gain.value = 0.5; n.sel.mix.channelCount = 1; n.sel.mix.channelCountMode = 'explicit';
    st.src.connect(n.trim); n.trim.connect(n.st2); n.st2.connect(n.split);
    n.split.connect(n.sel[1], 0); n.split.connect(n.sel[2], 1); n.split.connect(n.sel.mix, 0); n.split.connect(n.sel.mix, 1);
    n.an = [c.createAnalyser(), c.createAnalyser()];
    n.an.forEach(a => { a.fftSize = 1024; });
    n.sel[1].connect(n.an[0]); n.sel[2].connect(n.an[1]);
    // "Monitoring" in Settings: the raw input straight to the speakers
    n.direct = c.createGain(); n.direct.gain.value = Settings.get('audio').monitor ? 1 : 0;
    n.st2.connect(n.direct); n.direct.connect(App.engine.masterIn);
    if (st.node) { n.trim.connect(st.node); n.sink = c.createGain(); n.sink.gain.value = 0; st.node.connect(n.sink); n.sink.connect(c.destination); }
    st.nodes = n;
  }
  function close() {
    if (!st.src && !st.stream && !st.bridge) return;
    if (st.stream) st.stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
    if (st.bridge) { st.bridge.alive = false; clearTimeout(st.bridge.timer); Bridge.req('/audio/close', {}, { timeout: 3000 }).catch(() => {}); }
    for (const m of mons.values()) { try { m.g.disconnect(); } catch (e) { /* gone */ } }
    mons.clear();
    const n = st.nodes || {};
    for (const x of [st.src, st.node, n.trim, n.st2, n.split, n.sel && n.sel[1], n.sel && n.sel[2], n.sel && n.sel.mix, n.direct, n.sink]) { try { if (x) x.disconnect(); } catch (e) { /* gone */ } }
    Object.assign(st, { stream: null, src: null, node: null, nodes: null, bridge: null, via: '', levels: [0, 0] });
    emit();
  }
  // open the input while something needs it, close it otherwise
  function sync() {
    if (needed()) open().catch(() => {}); else close();
    syncMon();
    songSync();
  }
  // ---------- monitoring through a track (its effects, volume and pan) ----------
  const mons = new Map();
  function syncMon() {
    const want = new Map(st.nodes && App.engine ? monitored().map(t => [t.id, t]) : []);
    const now = App.ctx ? App.ctx.currentTime : 0;
    for (const [id, m] of mons) {
      const t = want.get(id);
      if (t && inputOf(t) === m.input && App.engine.trackNode(t).in === m.dest) continue;
      m.g.gain.setTargetAtTime(0, now, 0.01);
      const g = m.g; setTimeout(() => { try { g.disconnect(); } catch (e) { /* gone */ } }, 100);
      mons.delete(id);
    }
    for (const [id, t] of want) {
      if (mons.has(id)) continue;
      const g = App.ctx.createGain(), dest = App.engine.trackNode(t).in, input = inputOf(t);
      g.gain.value = 0; st.nodes.sel[input].connect(g); g.connect(dest); g.gain.setTargetAtTime(1, now, 0.02);
      mons.set(id, { g, input, dest });
    }
  }
  function setMonitor(on) { Settings.set('audio', 'monitor', on); if (st.nodes) st.nodes.direct.gain.setTargetAtTime(on ? 1 : 0, App.ctx.currentTime, 0.02); }
  function setGain(db) { Settings.set('audio', 'inGain', db); if (st.nodes && st.via !== 'bridge') st.nodes.trim.gain.setTargetAtTime(trimGain(), App.ctx.currentTime, 0.02); }
  async function setDevice(id) { Settings.set('audio', 'inputId', id); st.error = ''; browserBlocked = false; const was = !!st.src; close(); if (was || needed()) await open().catch(() => {}); }
  // input latency compensation, in seconds
  function latency() {
    const A = Settings.get('audio'), c = App.ctx;
    if (A.latencyAuto === false) return (A.offsetMs || 0) / 1000;
    const tr = st.stream && st.stream.getAudioTracks()[0], inLat = st.via === 'bridge' ? 0 : ((tr && tr.getSettings && tr.getSettings().latency) || 0.01);
    return (c.baseLatency || 0) + (c.outputLatency || 0) + inLat + (A.offsetMs || 0) / 1000;
  }
  function status() {
    if (st.error) return { error: st.error };
    if (st.src) return { text: 'Input: ' + st.label + (st.via === 'bridge' ? ' (through the VST bridge)' : '') + ' · ' + (st.chans > 1 ? '2 channels' : 'mono') + ' · ' + (st.rate / 1000).toFixed(1) + ' kHz' };
    if (st.opening) return { text: 'Opening the input…' };
    return { text: 'The input opens when you arm (●) or monitor (🎧) an audio track.' };
  }

  // ---------- level meters ----------
  let meterOn = false;
  function meter() {
    if (meterOn) return;
    meterOn = true;
    const buf = new Float32Array(1024);
    const tick = () => {
      const n = st.nodes;
      if (!n) { meterOn = false; st.levels = [0, 0]; paintMeters(); return; }
      for (let c = 0; c < 2; c++) {
        n.an[c].getFloatTimeDomainData(buf);
        let pk = 0; for (let i = 0; i < buf.length; i++) { const x = Math.abs(buf[i]); if (x > pk) pk = x; }
        st.levels[c] = Math.max(pk, st.levels[c] * 0.85);
      }
      paintMeters();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const levelOf = ch => (ch === '2' ? st.levels[1] : ch === '1' || st.chans < 2 ? st.levels[0] : Math.max(st.levels[0], st.levels[1]));
  function paintMeters() {
    document.querySelectorAll('.inmeter').forEach(m => {
      const v = levelOf(m.dataset.ch || 'mix'), db = v > 1e-5 ? 20 * Math.log10(v) : -90;
      m.style.setProperty('--lvl', Math.max(0, Math.min(1, (db + 60) / 60)));
      m.classList.toggle('clip', v > 0.98);
    });
  }

  // ---------- capture ----------
  function onChunk(t, d, rate) {
    const c = { t, d, rate };
    if (st.song) st.song.chunks.push(c);
    if (st.measuring) st.measuring.chunks.push(c);
    if (st.sample) {
      st.sample.chunks.push(c); st.sample.secs += d[0].length / rate;
      if (st.sample.secs > 120) stopSample();
      else document.querySelectorAll('.recsmp.on').forEach(b => { b.textContent = '■ Stop (' + st.sample.secs.toFixed(1) + ' s)'; });
    }
  }
  const joinCh = (chunks, ch) => {
    const n = chunks.reduce((s, c) => s + c.d[0].length, 0), out = new Float32Array(n);
    let o = 0; for (const c of chunks) { out.set(c.d[Math.min(ch, c.d.length - 1)], o); o += c.d[0].length; }
    return out;
  };
  const peak = a => { let p = 0; for (let i = 0; i < a.length; i++) { const x = Math.abs(a[i]); if (x > p) p = x; } return p; };
  // the audio of one input: '1', '2', 'mix', 'stereo', or 'auto' (the louder side alone when the other is near silent)
  function pickInput(chunks, input) {
    const L = joinCh(chunks, 0);
    if (chunks[0].d.length < 2 || input === '1') return { data: L };
    const R = joinCh(chunks, 1);
    if (input === '2') return { data: R };
    if (input === 'stereo') return { data: L, data2: R };
    if (input === 'auto') { const pl = peak(L), pr = peak(R); if (pl > pr * 4) return { data: L }; if (pr > pl * 4) return { data: R }; }
    const m = new Float32Array(L.length); for (let i = 0; i < m.length; i++) m[i] = (L[i] + R[i]) * 0.5;
    return { data: m };
  }

  // song recording runs while: playing + REC armed + song mode + at least one armed audio track
  function songSync() {
    const eng = App.engine;
    const want = !!(eng && eng.playing && Midi.st.rec && P().mode === 'song' && armed().length);
    if (want && !st.song) {
      open().then(() => {
        if (!eng.playing || st.song) return;
        const groups = new Map();
        for (const t of armed()) { const k = inputOf(t); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t.id); }
        st.song = { chunks: [], groups, songStart: eng.songStart, startTime: eng.startTime, sd: eng.stepDur(P()), lat: latency() };
        emit();
      }).catch(err => alert(err.message));
    } else if (!want && st.song) finishSong();
  }
  function finishSong() {
    const r = st.song; st.song = null;
    if (!r || !r.chunks.length) { emit(); return; }
    const rate = r.chunks[0].rate;
    // the song step where the first recorded sample belongs (after latency compensation)
    const t0 = r.chunks[0].t - r.lat;
    const step0 = r.songStart + (t0 - r.startTime) / r.sd;
    const start = Math.max(0, r.songStart, Math.ceil(step0 - 1e-6)); // nothing from before play was pressed (or the count-in)
    const cut = Math.max(0, Math.round((start - step0) * r.sd * rate));
    const n0 = P().playlist.clips.filter(c => c.sampleId).length + 1;
    const made = [];
    for (const [input, tids] of r.groups) {
      let { data, data2 } = pickInput(r.chunks, input);
      if (cut) { data = data.subarray(cut); if (data2) data2 = data2.subarray(cut); }
      const len = Math.ceil(data.length / rate / r.sd);
      if (len < 1) continue;
      const name = 'Take ' + n0 + (r.groups.size > 1 ? ' · ' + INPUT_LABEL[input] : '');
      const s = { id: newId('S'), data: new Float32Array(data), rate, name };
      if (data2) s.data2 = new Float32Array(data2);
      made.push([s, tids, len]);
    }
    if (made.length) {
      pushUndo();
      for (const [s, tids, len] of made) {
        App.samples.set(s.id, s);
        Store.put(s).catch(() => {});
        for (const tid of tids) P().playlist.clips.push({ id: newId('X'), track: tid, sampleId: s.id, name: s.name, start, len, offset: 0 });
      }
      changed('all');
    }
    emit();
  }

  // ---------- recording a sample into a channel ----------
  async function startSample(ch) {
    if (st.sample) return;
    await open();
    st.sample = { ch: ch.id, chunks: [], secs: 0 };
    emit();
  }
  function stopSample() {
    const r = st.sample; st.sample = null;
    sync();
    emit();
    if (!r || !r.chunks.length) return;
    const ch = findChan(r.ch);
    if (!ch) return;
    const sr = r.chunks[0].rate;
    let d = pickInput(r.chunks, 'auto').data;
    // trim silence at both ends (-48 dB), keep 5 ms before the first sound
    const thr = 0.004;
    let a = 0; while (a < d.length && Math.abs(d[a]) < thr) a++;
    let b = d.length - 1; while (b > a && Math.abs(d[b]) < thr) b--;
    if (b <= a) { alert('Nothing was recorded (only silence). Check the input in Settings → Audio.'); return; }
    a = Math.max(0, a - Math.round(sr * 0.005));
    d = d.slice(a, Math.min(d.length, b + Math.round(sr * 0.05)));
    setChannelSample(ch, d, sr, 'Recording ' + new Date().toLocaleTimeString().slice(0, 5));
  }
  const toggleSample = ch => { if (st.sample) stopSample(); else startSample(ch).catch(e => alert(e.message)); };

  // ---------- measure the latency: test clicks out of the speakers, heard back by the input ----------
  async function measure() {
    await open();
    const ctx = App.ctx, T = ctx.currentTime + 0.35, times = [0, 0.45, 0.9, 1.35, 1.8].map(x => T + x);
    st.measuring = { chunks: [] };
    for (const t of times) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'square'; o.frequency.value = 1200;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.5, t + 0.0005); g.gain.setValueAtTime(0.5, t + 0.006); g.gain.linearRampToValueAtTime(0, t + 0.008);
      o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.02);
    }
    await new Promise(res => setTimeout(res, (T + 2.5 - ctx.currentTime) * 1000));
    const m = st.measuring; st.measuring = null; sync();
    if (!m.chunks.length) throw new Error('No audio came in from the input');
    const rate = m.chunks[0].rate, L = joinCh(m.chunks, 0), R = m.chunks[0].d.length > 1 ? joinCh(m.chunks, 1) : null;
    const x = new Float32Array(L.length); for (let i = 0; i < x.length; i++) x[i] = Math.max(Math.abs(L[i]), R ? Math.abs(R[i]) : 0);
    const tS = m.chunks[0].t;
    let floor = 0; for (let i = 0, e = Math.min(x.length, Math.floor((T - tS) * rate)); i < e; i++) floor = Math.max(floor, x[i]);
    const thr = Math.max(floor * 3, 0.015), found = [];
    for (const t of times) {
      const a = Math.max(0, Math.floor((t - tS) * rate)), b = Math.min(x.length, a + Math.floor(0.4 * rate));
      for (let i = a; i < b; i++) if (x[i] > thr) { found.push((i / rate + tS) - t); break; }
    }
    if (found.length < 3) throw new Error('The test clicks were not heard back (' + found.length + ' of 5). Hold the microphone near the speakers (or connect an output to an input), turn the volume up and try again.');
    found.sort((p, q) => p - q);
    return { ms: Math.round(found[found.length >> 1] * 1000), heard: found.length, spread: Math.round((found[found.length - 1] - found[0]) * 1000) };
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', () => emit());
  return { st, listeners, open, close, sync, setMonitor, setGain, setDevice, latency, status, defaultInput, inputOf, INPUT_LABEL, startSample, stopSample, toggleSample, armed, monitored, measure, paintMeters, pickInput };
})();
