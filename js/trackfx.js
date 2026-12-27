// Riffinery - whole-track effects ("inserts"): an effect chain on every playlist track.
// Every effect is plain Web Audio nodes, so it runs live (also on the input you monitor while
// recording, e.g. a guitar through the amp) and in the WAV export. Sliders can be automated.
// A node: { input, output, set(params, project, time), restart(time)?, dispose() }
'use strict';

const TFX = (() => {
  const R = (key, label, min, max, step, def, unit, extra) => Object.assign({ key, label, type: 'range', min, max, step, def, unit: unit || (min === 0 && max === 1 && step === 0.01 ? '%' : '') }, extra || {});
  const S = (key, label, options, def) => ({ key, label, type: 'select', options, def });
  const dB = x => Math.pow(10, x / 20);
  // note lengths in steps (1 step = a 16th note)
  const SYNC = [[0.5, '1/32'], [2 / 3, '1/16 triplet'], [1, '1/16'], [4 / 3, '1/8 triplet'], [1.5, '1/16 dotted'], [2, '1/8'], [8 / 3, '1/4 triplet'], [3, '1/8 dotted'], [4, '1/4'], [6, '1/4 dotted'], [8, '1/2'], [16, '1 bar'], [32, '2 bars']];
  const stepSec = P => 60 / P.bpm / 4;
  const tgt = (p, v, t, tc) => { if (!isFinite(v)) return; try { p.setTargetAtTime(v, t, tc || 0.012); } catch (e) { p.value = v; } };
  const biq = (c, type, f, q, g) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q !== undefined) b.Q.value = q; if (g !== undefined) b.gain.value = g; return b; };
  // effect inputs are always stereo, so mono audio (a recording) feeds both sides
  const stereoIn = c => { const g = c.createGain(); g.channelCount = 2; g.channelCountMode = 'explicit'; g.channelInterpretation = 'speakers'; return g; };
  // input → dry → output and input → (effect) → wet → output, equal-power mix
  function wetDry(c) {
    const input = stereoIn(c), output = c.createGain(), dry = c.createGain(), wet = c.createGain();
    input.connect(dry); dry.connect(output); wet.connect(output);
    return { input, output, dry, wet, mix(m, t) { tgt(dry.gain, Math.cos(m * Math.PI / 2), t); tgt(wet.gain, Math.sin(m * Math.PI / 2), t); } };
  }
  // a free-running LFO that can be restarted in time with the song (phase 0 on the downbeat)
  function lfo(c, targets, type) {
    let osc = null, hz = 1, shape = type || 'sine';
    const cosWave = c.createPeriodicWave(new Float32Array([0, 1]), new Float32Array([0, 0]));
    const restart = t => {
      const old = osc;
      osc = c.createOscillator();
      if (shape === 'sine') osc.setPeriodicWave(cosWave); else osc.type = shape;
      osc.frequency.value = hz;
      for (const g of targets) osc.connect(g);
      osc.start(Math.max(t || 0, 0));
      if (old) { try { old.stop(Math.max(t || 0, c.currentTime)); } catch (e) { /* never started */ } }
    };
    restart(0);
    return {
      restart,
      rate(v, t) { hz = v; tgt(osc.frequency, v, t, 0.02); },
      shape(s, t) { if (s !== shape) { shape = s; restart(t); } },
      stop() { try { osc.stop(); } catch (e) { /* done */ } },
    };
  }
  // waveshaper curves, normalized to a peak of 1
  function curve(fn) {
    const n = 4096, cv = new Float32Array(n);
    let pk = 0;
    for (let i = 0; i < n; i++) { cv[i] = fn((i / (n - 1)) * 2 - 1); pk = Math.max(pk, Math.abs(cv[i])); }
    if (pk > 0) for (let i = 0; i < n; i++) cv[i] /= pk;
    return cv;
  }
  const SHAPES = {
    soft: G => curve(x => Math.tanh(G * x)),
    warm: G => curve(x => Math.tanh(G * (x + 0.08)) - Math.tanh(G * 0.08)), // asymmetric: even harmonics, like a valve
    hard: G => curve(x => { const y = G * x; return Math.sign(y) * (1 - Math.exp(-Math.abs(y))); }),
    fuzz: G => curve(x => (x > 0 ? 1 - Math.exp(-G * x) : -0.75 * (1 - Math.exp(G * 1.6 * x)))),
    tape: G => curve(x => Math.tanh(G * x) * (1 - 0.06 * x * x)),
  };
  function bitsCurve(bits) { const q = Math.pow(2, bits - 1); return curve(x => Math.round(x * q) / q); }

  // ---------- the effects ----------
  function eq(c) {
    const input = stereoIn(c), output = c.createGain();
    const lc = biq(c, 'highpass', 10, 0.71), lo = biq(c, 'lowshelf', 100, 0, 0), mid = biq(c, 'peaking', 1000, 1, 0), hi = biq(c, 'highshelf', 8000, 0, 0), hc = biq(c, 'lowpass', 20000, 0.71);
    input.connect(lc); lc.connect(lo); lo.connect(mid); mid.connect(hi); hi.connect(hc); hc.connect(output);
    const ny = c.sampleRate / 2 - 200;
    return { input, output, set(p, P, t) {
      tgt(lc.frequency, p.lowcut <= 20 ? 10 : p.lowcut, t); tgt(lo.gain, p.low, t);
      tgt(mid.frequency, p.midf, t); tgt(mid.gain, p.mid, t); tgt(mid.Q, p.midq, t);
      tgt(hi.gain, p.high, t); tgt(hc.frequency, Math.min(ny, p.highcut >= 20000 ? ny : p.highcut), t);
    } };
  }
  function comp(c) {
    const w = wetDry(c), k = c.createDynamicsCompressor(), mk = c.createGain();
    w.input.connect(k); k.connect(mk); mk.connect(w.wet);
    return { input: w.input, output: w.output, reduction: () => k.reduction, set(p, P, t) {
      tgt(k.threshold, p.threshold, t); tgt(k.ratio, p.ratio, t); tgt(k.attack, p.attack / 1000, t); tgt(k.release, p.release / 1000, t); tgt(k.knee, p.knee, t);
      tgt(mk.gain, dB(p.makeup), t); w.mix(p.mix, t);
    } };
  }
  // speaker cabinet: a band-limited, resonant speaker response
  function cabinet(c) {
    const input = c.createGain(), output = c.createGain();
    const hp = biq(c, 'highpass', 80, 0.7), thump = biq(c, 'peaking', 110, 1.2, 0), pres = biq(c, 'peaking', 2400, 1.4, 0), lp1 = biq(c, 'lowpass', 5200, 0.7), lp2 = biq(c, 'lowpass', 5200, 0.7);
    hp.connect(thump); thump.connect(pres); pres.connect(lp1); lp1.connect(lp2);
    let on = null;
    return { input, output, set(type) {
      if (type === on) return;
      on = type;
      input.disconnect(); lp2.disconnect();
      if (type === 'off') { input.connect(output); return; }
      const T = { combo: [85, 2, 2500, 3, 5600], stack: [70, 4, 1700, 2.5, 4300], radio: [380, 0, 1500, 5, 3400] }[type] || [85, 2, 2500, 3, 5600];
      hp.frequency.value = T[0]; thump.gain.value = T[1]; pres.frequency.value = T[2]; pres.gain.value = T[3]; lp1.frequency.value = lp2.frequency.value = T[4];
      input.connect(hp); lp2.connect(output);
    } };
  }
  function amp(c) {
    const input = stereoIn(c), output = c.createGain();
    const hp = biq(c, 'highpass', 90, 0.7), ws1 = c.createWaveShaper(), mid = biq(c, 'highpass', 20, 0.6), ws2 = c.createWaveShaper(), smooth = biq(c, 'lowpass', 9000, 0.5);
    ws1.oversample = '4x'; ws2.oversample = '4x';
    const bass = biq(c, 'lowshelf', 120, 0, 0), mids = biq(c, 'peaking', 700, 0.8, 0), treb = biq(c, 'highshelf', 2800, 0, 0);
    const cab = cabinet(c), lvl = c.createGain();
    input.connect(hp); hp.connect(ws1); ws1.connect(mid); mid.connect(ws2); ws2.connect(smooth); smooth.connect(bass); bass.connect(mids); mids.connect(treb); treb.connect(cab.input); cab.output.connect(lvl); lvl.connect(output);
    let key = '', post = 0;
    return { input, output, set(p, P, t) {
      const k = p.char + '|' + p.gain;
      if (k !== key) {
        key = k;
        const g = p.gain;
        if (p.char === 'clean') { hp.frequency.value = 80; ws1.curve = SHAPES.warm(1 + 3 * g); mid.frequency.value = 20; ws2.curve = null; smooth.frequency.value = 11000; post = -1; }
        else if (p.char === 'lead') { hp.frequency.value = 100; ws1.curve = SHAPES.warm(3 + 10 * g); mid.frequency.value = 250; ws2.curve = SHAPES.soft(2 + 10 * g); smooth.frequency.value = 8000; post = -8 - 4 * g; }
        else if (p.char === 'metal') { hp.frequency.value = 140; ws1.curve = SHAPES.hard(4 + 20 * g); mid.frequency.value = 420; ws2.curve = SHAPES.soft(3 + 14 * g); smooth.frequency.value = 7000; post = -10 - 4 * g; }
        else { hp.frequency.value = 90; ws1.curve = SHAPES.warm(2 + 14 * g); mid.frequency.value = 20; ws2.curve = null; smooth.frequency.value = 9000; post = -4 - 4 * g; }
      }
      tgt(bass.gain, p.bass, t); tgt(mids.gain, p.mid, t); tgt(treb.gain, p.treble, t);
      cab.set(p.cab); tgt(lvl.gain, dB(post + p.level), t);
    } };
  }
  function drive(c) {
    const w = wetDry(c), hp = biq(c, 'highpass', 60, 0.7), ws = c.createWaveShaper(), tone = biq(c, 'lowpass', 6000, 0.7), lvl = c.createGain();
    ws.oversample = '4x';
    w.input.connect(hp); hp.connect(ws); ws.connect(tone); tone.connect(lvl); lvl.connect(w.wet);
    let key = '';
    return { input: w.input, output: w.output, set(p, P, t) {
      const k = p.mode + '|' + p.drive, d = p.drive;
      if (k !== key) { key = k; ws.curve = p.mode === 'dist' ? SHAPES.hard(1 + 60 * d) : p.mode === 'fuzz' ? SHAPES.fuzz(4 + 80 * d) : p.mode === 'tape' ? SHAPES.tape(0.6 + 3 * d) : SHAPES.warm(1 + 24 * d); }
      tgt(tone.frequency, p.tone, t); tgt(lvl.gain, dB(p.level - (p.mode === 'tape' ? 1 : 3 + 6 * d)), t); w.mix(p.mix, t);
    } };
  }
  function chorus(c) {
    const w = wetDry(c), sp = c.createChannelSplitter(2), mg = c.createChannelMerger(2);
    const dl = c.createDelay(0.1), dr = c.createDelay(0.1), fl = c.createGain(), fr = c.createGain(), gl = c.createGain(), gr = c.createGain();
    w.input.connect(sp); sp.connect(dl, 0); sp.connect(dr, 1); dl.connect(mg, 0, 0); dr.connect(mg, 0, 1); mg.connect(w.wet);
    dl.connect(fl); fl.connect(dl); dr.connect(fr); fr.connect(dr);
    gl.connect(dl.delayTime); gr.connect(dr.delayTime);
    const o = lfo(c, [gl, gr]);
    return { input: w.input, output: w.output, restart: o.restart, dispose: o.stop, set(p, P, t) {
      const M = { chorus: [0.018, 0.006], flanger: [0.0035, 0.0025], vibrato: [0.006, 0.004] }[p.mode] || [0.018, 0.006];
      o.rate(p.rate, t);
      tgt(dl.delayTime, M[0], t); tgt(dr.delayTime, M[0], t);
      tgt(gl.gain, p.depth * M[1], t); tgt(gr.gain, -p.depth * M[1], t);
      const fb = p.mode === 'flanger' ? p.feedback : p.feedback * 0.5;
      tgt(fl.gain, fb, t); tgt(fr.gain, fb, t);
      w.mix(p.mode === 'vibrato' ? 1 : p.mix, t);
    } };
  }
  function phaser(c) {
    const w = wetDry(c), inG = c.createGain(), fb = c.createGain(), fbd = c.createDelay(0.01), lg = c.createGain();
    w.input.connect(inG); fb.connect(fbd); fbd.connect(inG);
    let stages = [], n = 0, last = null;
    const build = count => {
      lg.disconnect(); inG.disconnect(); if (last) last.disconnect();
      for (const s of stages) s.disconnect();
      stages = Array.from({ length: count }, () => biq(c, 'allpass', 800, 0.6));
      let node = inG;
      for (const s of stages) { node.connect(s); lg.connect(s.frequency); node = s; }
      node.connect(w.wet); node.connect(fb); last = node;
      n = count;
    };
    build(4);
    const o = lfo(c, [lg]);
    return { input: w.input, output: w.output, restart: o.restart, dispose: o.stop, set(p, P, t) {
      if (+p.stages !== n) build(+p.stages);
      for (const s of stages) tgt(s.frequency, p.center, t);
      tgt(lg.gain, p.center * 0.85 * p.depth, t);
      o.rate(p.rate, t); tgt(fb.gain, p.feedback, t); w.mix(p.mix, t);
    } };
  }
  function tremolo(c) {
    const input = stereoIn(c), output = c.createGain(), vca = c.createGain(), pan = c.createStereoPanner(), lg = c.createGain();
    input.connect(vca); vca.connect(pan); pan.connect(output);
    const o = lfo(c, [lg]);
    let mode = null;
    return { input, output, restart: o.restart, dispose: o.stop, set(p, P, t) {
      o.shape(p.shape, t);
      o.rate(1 / (p.rate * stepSec(P)), t);
      if (p.mode !== mode) { mode = p.mode; lg.disconnect(); if (mode === 'pan') { vca.gain.value = 1; lg.connect(pan.pan); } else { pan.pan.value = 0; lg.connect(vca.gain); } }
      if (mode === 'pan') tgt(lg.gain, p.depth, t);
      else { tgt(vca.gain, 1 - p.depth / 2, t); tgt(lg.gain, p.depth / 2, t); }
    } };
  }
  function delay(c) {
    const w = wetDry(c), sp = c.createChannelSplitter(2), mg = c.createChannelMerger(2), mono = c.createGain();
    const dL = c.createDelay(4), dR = c.createDelay(4), fL = c.createGain(), fR = c.createGain();
    const hpL = biq(c, 'highpass', 150, 0.5), hpR = biq(c, 'highpass', 150, 0.5), lpL = biq(c, 'lowpass', 5000, 0.5), lpR = biq(c, 'lowpass', 5000, 0.5);
    w.input.connect(sp); hpL.connect(lpL); lpL.connect(fL); hpR.connect(lpR); lpR.connect(fR); mg.connect(w.wet);
    mono.gain.value = 0.5;
    let mode = null;
    const rewire = m => {
      mode = m;
      for (const n of [sp, mono, dL, dR, fL, fR]) n.disconnect();
      if (m === 'stereo') { sp.connect(dL, 0); sp.connect(dR, 1); dL.connect(hpL); fL.connect(dL); dR.connect(hpR); fR.connect(dR); dL.connect(mg, 0, 0); dR.connect(mg, 0, 1); }
      else if (m === 'mono') { sp.connect(mono, 0); sp.connect(mono, 1); mono.connect(dL); dL.connect(hpL); fL.connect(dL); dL.connect(mg, 0, 0); dL.connect(mg, 0, 1); }
      else { sp.connect(mono, 0); sp.connect(mono, 1); mono.connect(dL); dL.connect(hpL); fL.connect(dR); dR.connect(hpR); fR.connect(dL); dL.connect(mg, 0, 0); dR.connect(mg, 0, 1); }
    };
    return { input: w.input, output: w.output, set(p, P, t) {
      if (p.mode !== mode) rewire(p.mode);
      const dt = Math.min(3.9, p.time * stepSec(P));
      tgt(dL.delayTime, dt, t, 0.03); tgt(dR.delayTime, dt, t, 0.03);
      tgt(fL.gain, p.feedback, t); tgt(fR.gain, p.feedback, t);
      for (const f of [lpL, lpR]) tgt(f.frequency, p.tone, t);
      for (const f of [hpL, hpR]) tgt(f.frequency, p.lowcut, t);
      w.mix(p.mix, t);
    } };
  }
  function reverb(c) {
    const w = wetDry(c), pre = c.createDelay(0.5), hp = biq(c, 'highpass', 150, 0.6), conv = c.createConvolver();
    w.input.connect(pre); pre.connect(hp); hp.connect(conv); conv.connect(w.wet);
    let key = '';
    return { input: w.input, output: w.output, set(p, P, t) {
      const k = p.size + '|' + p.bright;
      if (k !== key) { key = k; conv.buffer = makeIR(c, p.size, p.bright); }
      tgt(pre.delayTime, p.predelay / 1000, t); tgt(hp.frequency, p.lowcut, t); w.mix(p.mix, t);
    } };
  }
  function filter(c) {
    const input = stereoIn(c), output = c.createGain(), f1 = biq(c, 'lowpass', 2000, 1), f2 = biq(c, 'lowpass', 2000, 1), lg = c.createGain();
    lg.connect(f1.detune); lg.connect(f2.detune);
    const o = lfo(c, [lg]);
    let slope = null;
    return { input, output, restart: o.restart, dispose: o.stop, set(p, P, t) {
      if (+p.slope !== slope) { slope = +p.slope; input.disconnect(); f1.disconnect(); f2.disconnect(); input.connect(f1); if (slope === 24) { f1.connect(f2); f2.connect(output); } else f1.connect(output); }
      const ny = c.sampleRate / 2 - 200;
      for (const f of [f1, f2]) { f.type = p.ftype; tgt(f.frequency, Math.min(ny, p.freq), t); tgt(f.Q, p.res, t); }
      o.rate(1 / (p.rate * stepSec(P)), t);
      tgt(lg.gain, p.lfo * 2400, t); // up to ±2 octaves
    } };
  }
  function lofi(c) {
    const w = wetDry(c), hp = biq(c, 'highpass', 150, 0.7), ws = c.createWaveShaper(), lp = biq(c, 'lowpass', 4000, 0.7);
    w.input.connect(hp); hp.connect(ws); ws.connect(lp); lp.connect(w.wet);
    let bits = 0;
    return { input: w.input, output: w.output, set(p, P, t) {
      if (p.bits !== bits) { bits = p.bits; ws.curve = bitsCurve(p.bits); }
      tgt(lp.frequency, Math.min(c.sampleRate / 2 - 200, p.tone), t); tgt(hp.frequency, p.lowcut, t); w.mix(p.mix, t);
    } };
  }
  function util(c) {
    const input = stereoIn(c), output = c.createGain(), sp = c.createChannelSplitter(2), mg = c.createChannelMerger(2);
    const ll = c.createGain(), lr = c.createGain(), rl = c.createGain(), rr = c.createGain(), g = c.createGain();
    input.connect(sp); sp.connect(ll, 0); sp.connect(lr, 0); sp.connect(rl, 1); sp.connect(rr, 1);
    ll.connect(mg, 0, 0); rl.connect(mg, 0, 0); lr.connect(mg, 0, 1); rr.connect(mg, 0, 1); mg.connect(g); g.connect(output);
    return { input, output, set(p, P, t) {
      const wd = +p.mono ? 0 : p.width, a = (1 + wd) / 2, b = (1 - wd) / 2;
      tgt(ll.gain, a, t); tgt(rr.gain, a, t); tgt(rl.gain, b, t); tgt(lr.gain, b, t);
      tgt(g.gain, dB(p.gain) * (+p.phase ? -1 : 1), t);
    } };
  }

  const HZ = { log: true };
  const TYPES = {
    eq: { label: 'EQ', color: '#4cc9f0', icon: '≋', make: eq, params: [
      R('lowcut', 'Low cut', 20, 1000, 1, 20, ' Hz', HZ), R('low', 'Low (100 Hz)', -15, 15, 0.5, 0, ' dB'),
      R('midf', 'Mid frequency', 150, 8000, 1, 1000, ' Hz', HZ), R('mid', 'Mid', -15, 15, 0.5, 0, ' dB'), R('midq', 'Mid width (Q)', 0.3, 6, 0.1, 1),
      R('high', 'High (8 kHz)', -15, 15, 0.5, 0, ' dB'), R('highcut', 'High cut', 1000, 20000, 10, 20000, ' Hz', HZ)] },
    comp: { label: 'Compressor', color: '#ffd24a', icon: '⊐', make: comp, params: [
      R('threshold', 'Threshold', -60, 0, 0.5, -18, ' dB'), R('ratio', 'Ratio', 1, 20, 0.1, 4, ':1'), R('attack', 'Attack', 0.1, 100, 0.1, 10, ' ms', HZ),
      R('release', 'Release', 10, 1000, 1, 150, ' ms', HZ), R('knee', 'Knee', 0, 30, 1, 6, ' dB'), R('makeup', 'Makeup gain', 0, 24, 0.5, 4, ' dB'), R('mix', 'Mix (parallel)', 0, 1, 0.01, 1)] },
    amp: { label: 'Guitar Amp', color: '#ff7b54', icon: '▣', make: amp, params: [
      S('char', 'Character', [['clean', 'Clean'], ['crunch', 'Crunch'], ['lead', 'Lead'], ['metal', 'High gain']], 'crunch'),
      R('gain', 'Gain', 0, 1, 0.01, 0.5), R('bass', 'Bass', -12, 12, 0.5, 0, ' dB'), R('mid', 'Middle', -12, 12, 0.5, 0, ' dB'), R('treble', 'Treble', -12, 12, 0.5, 0, ' dB'),
      S('cab', 'Speaker', [['combo', '1×12 combo'], ['stack', '4×12 stack'], ['radio', 'Small radio'], ['off', 'None (direct)']], 'combo'),
      R('level', 'Output', -24, 12, 0.5, 0, ' dB')] },
    drive: { label: 'Drive', color: '#ef476f', icon: '⚡', make: drive, params: [
      S('mode', 'Type', [['over', 'Overdrive'], ['dist', 'Distortion'], ['fuzz', 'Fuzz'], ['tape', 'Tape saturation']], 'over'),
      R('drive', 'Drive', 0, 1, 0.01, 0.4), R('tone', 'Tone', 500, 16000, 10, 6000, ' Hz', HZ), R('level', 'Output', -24, 12, 0.5, 0, ' dB'), R('mix', 'Mix', 0, 1, 0.01, 1)] },
    chorus: { label: 'Chorus / Flanger', color: '#7bdff2', icon: '≈', make: chorus, params: [
      S('mode', 'Type', [['chorus', 'Chorus'], ['flanger', 'Flanger'], ['vibrato', 'Vibrato']], 'chorus'),
      R('rate', 'Speed', 0.05, 8, 0.01, 0.8, ' Hz', HZ), R('depth', 'Depth', 0, 1, 0.01, 0.5), R('feedback', 'Feedback', 0, 0.9, 0.01, 0), R('mix', 'Mix', 0, 1, 0.01, 0.5)] },
    phaser: { label: 'Phaser', color: '#c77dff', icon: '◐', make: phaser, params: [
      R('rate', 'Speed', 0.05, 6, 0.01, 0.4, ' Hz', HZ), R('depth', 'Depth', 0, 1, 0.01, 0.7), S('stages', 'Stages', [[2, '2'], [4, '4'], [6, '6'], [8, '8'], [12, '12']], 4),
      R('feedback', 'Feedback', 0, 0.85, 0.01, 0.4), R('center', 'Center', 200, 3000, 1, 800, ' Hz', HZ), R('mix', 'Mix', 0, 1, 0.01, 0.5)] },
    trem: { label: 'Tremolo / Auto-pan', color: '#8ac926', icon: '∿', make: tremolo, params: [
      S('mode', 'Type', [['trem', 'Tremolo (volume)'], ['pan', 'Auto-pan']], 'trem'), S('rate', 'Speed', SYNC, 2),
      S('shape', 'Shape', [['sine', 'Smooth'], ['triangle', 'Triangle'], ['square', 'Chop']], 'sine'), R('depth', 'Depth', 0, 1, 0.01, 0.6)] },
    delay: { label: 'Delay', color: '#3a86ff', icon: '◎', make: delay, params: [
      S('time', 'Time', SYNC.filter(s => s[0] >= 1), 3), S('mode', 'Type', [['pingpong', 'Ping-pong'], ['stereo', 'Stereo'], ['mono', 'Mono']], 'pingpong'),
      R('feedback', 'Feedback', 0, 0.95, 0.01, 0.4), R('tone', 'Tone (high cut)', 500, 16000, 10, 5000, ' Hz', HZ), R('lowcut', 'Low cut', 20, 1000, 1, 150, ' Hz', HZ), R('mix', 'Mix', 0, 1, 0.01, 0.3)] },
    reverb: { label: 'Reverb', color: '#9b5de5', icon: '☁', make: reverb, params: [
      R('size', 'Size', 0.3, 8, 0.1, 2, ' s'), R('bright', 'Brightness', 0, 1, 0.01, 0.5), R('predelay', 'Pre-delay', 0, 200, 1, 20, ' ms'),
      R('lowcut', 'Low cut', 20, 1000, 1, 180, ' Hz', HZ), R('mix', 'Mix', 0, 1, 0.01, 0.25)] },
    filter: { label: 'Filter / Wobble', color: '#00f5d4', icon: '◢', make: filter, params: [
      S('ftype', 'Type', [['lowpass', 'Low pass'], ['highpass', 'High pass'], ['bandpass', 'Band pass'], ['notch', 'Notch']], 'lowpass'), S('slope', 'Slope', [[12, '12 dB/oct'], [24, '24 dB/oct']], 12),
      R('freq', 'Cutoff', 20, 20000, 1, 2000, ' Hz', HZ), R('res', 'Resonance', 0.3, 20, 0.1, 1), R('lfo', 'Wobble depth', 0, 1, 0.01, 0), S('rate', 'Wobble speed', SYNC, 4)] },
    lofi: { label: 'Lo-Fi', color: '#e9ff70', icon: '▚', make: lofi, params: [
      R('bits', 'Bits', 2, 12, 1, 6), R('tone', 'Tone (high cut)', 500, 16000, 10, 4000, ' Hz', HZ), R('lowcut', 'Low cut', 20, 1000, 1, 150, ' Hz', HZ), R('mix', 'Mix', 0, 1, 0.01, 1)] },
    util: { label: 'Gain / Width', color: '#adb5bd', icon: '◖', make: util, params: [
      R('gain', 'Gain', -24, 24, 0.5, 0, ' dB'), R('width', 'Stereo width', 0, 2, 0.01, 1), S('mono', 'Mono', [[0, 'Off'], [1, 'On']], 0), S('phase', 'Polarity', [[0, 'Normal'], [1, 'Inverted']], 0)] },
  };
  const ORDER = ['amp', 'drive', 'eq', 'comp', 'filter', 'chorus', 'phaser', 'trem', 'delay', 'reverb', 'lofi', 'util'];

  // ready-made settings per effect
  const PRESETS = {
    eq: [['Low cut (clean up)', { lowcut: 100 }], ['Bass boost', { low: 6, lowcut: 30 }], ['Air', { high: 5, lowcut: 60 }], ['Scooped', { low: 4, mid: -6, midf: 700, high: 4 }], ['Telephone', { lowcut: 450, highcut: 3200, mid: 6, midf: 1500 }], ['Voice presence', { lowcut: 90, mid: 3, midf: 3000, midq: 0.8, high: 2 }]],
    comp: [['Gentle', { threshold: -16, ratio: 2, attack: 20, release: 200, makeup: 2 }], ['Punchy drums', { threshold: -14, ratio: 4, attack: 25, release: 120, makeup: 4 }], ['Vocal', { threshold: -22, ratio: 3, attack: 6, release: 160, makeup: 5 }], ['Squash (parallel)', { threshold: -35, ratio: 12, attack: 1, release: 80, makeup: 12, mix: 0.45 }], ['Limiter', { threshold: -6, ratio: 20, attack: 0.5, release: 60, knee: 0, makeup: 4 }]],
    amp: [['Clean', { char: 'clean', gain: 0.35, bass: 2, treble: 2, cab: 'combo' }], ['Crunch', { char: 'crunch', gain: 0.55, mid: 2, cab: 'combo' }], ['Lead', { char: 'lead', gain: 0.65, mid: 3, treble: 1, cab: 'stack' }], ['Metal', { char: 'metal', gain: 0.8, bass: 3, mid: -6, treble: 3, cab: 'stack' }], ['Industrial', { char: 'metal', gain: 0.95, mid: 5, treble: -2, cab: 'radio' }], ['Bass amp', { char: 'clean', gain: 0.45, bass: 5, mid: 1, treble: -3, cab: 'stack' }]],
    drive: [['Warm overdrive', { mode: 'over', drive: 0.35 }], ['Crunchy', { mode: 'dist', drive: 0.5, tone: 5000 }], ['Fuzz box', { mode: 'fuzz', drive: 0.7, tone: 4000 }], ['Tape warmth', { mode: 'tape', drive: 0.4, tone: 12000 }], ['Parallel grit', { mode: 'dist', drive: 0.8, mix: 0.35 }]],
    chorus: [['Wide chorus', { mode: 'chorus', rate: 0.6, depth: 0.6, mix: 0.5 }], ['Jet flanger', { mode: 'flanger', rate: 0.15, depth: 0.9, feedback: 0.7, mix: 0.5 }], ['Wobbly vibrato', { mode: 'vibrato', rate: 5, depth: 0.4 }]],
    phaser: [['Slow swirl', { rate: 0.2, depth: 0.8, stages: 6, feedback: 0.5 }], ['Fast phase', { rate: 2.5, depth: 0.6, stages: 4, feedback: 0.3 }], ['Deep 12', { rate: 0.35, depth: 0.9, stages: 12, feedback: 0.6, mix: 0.6 }]],
    trem: [['Tremolo 1/8', { mode: 'trem', rate: 2, depth: 0.6 }], ['Chop 1/16', { mode: 'trem', rate: 1, shape: 'square', depth: 0.9 }], ['Auto-pan 1/4', { mode: 'pan', rate: 4, depth: 0.8 }], ['Slow pan 1 bar', { mode: 'pan', rate: 16, depth: 0.7 }]],
    delay: [['Slapback', { time: 1, mode: 'mono', feedback: 0.15, mix: 0.25, tone: 7000 }], ['Dotted 1/8', { time: 3, mode: 'pingpong', feedback: 0.45, mix: 0.3 }], ['Quarter echo', { time: 4, mode: 'stereo', feedback: 0.35, mix: 0.25 }], ['Dub space', { time: 3, mode: 'pingpong', feedback: 0.7, tone: 2500, mix: 0.4 }]],
    reverb: [['Small room', { size: 0.8, bright: 0.5, predelay: 5, mix: 0.2 }], ['Plate', { size: 1.8, bright: 0.75, predelay: 15, mix: 0.25 }], ['Hall', { size: 3.2, bright: 0.45, predelay: 30, mix: 0.3 }], ['Cathedral', { size: 6.5, bright: 0.35, predelay: 50, mix: 0.35 }], ['Dark industrial', { size: 4, bright: 0.15, predelay: 20, lowcut: 250, mix: 0.3 }]],
    filter: [['Low pass', { ftype: 'lowpass', freq: 1500, res: 2 }], ['High pass', { ftype: 'highpass', freq: 300, res: 1 }], ['Wobble 1/8', { ftype: 'lowpass', slope: 24, freq: 600, res: 6, lfo: 0.8, rate: 2 }], ['Slow sweep 1 bar', { ftype: 'lowpass', freq: 900, res: 4, lfo: 0.7, rate: 16 }], ['Radio band', { ftype: 'bandpass', freq: 1200, res: 2 }]],
    lofi: [['8-bit', { bits: 8, tone: 6000, mix: 1 }], ['Crushed 4-bit', { bits: 4, tone: 3000, mix: 1 }], ['Old radio', { bits: 10, tone: 3000, lowcut: 400, mix: 0.8 }]],
    util: [['Mono', { mono: 1 }], ['Extra wide', { width: 1.6 }], ['+6 dB', { gain: 6 }], ['−6 dB', { gain: -6 }]],
  };
  // whole chains, a starting point for a track
  const CHAINS = [
    ['Guitar · clean', [['eq', { lowcut: 80 }], ['comp', { threshold: -18, ratio: 3, attack: 15, makeup: 4 }], ['chorus', { rate: 0.6, depth: 0.5, mix: 0.35 }], ['reverb', { size: 1.4, mix: 0.2 }]]],
    ['Guitar · crunch', [['amp', PRESETS.amp[1][1]], ['delay', { time: 3, feedback: 0.3, mix: 0.18 }], ['reverb', { size: 1.2, mix: 0.15 }]]],
    ['Guitar · metal', [['amp', PRESETS.amp[3][1]], ['eq', { lowcut: 90, mid: 2, midf: 1800 }], ['reverb', { size: 0.9, mix: 0.12 }]]],
    ['Bass guitar', [['amp', PRESETS.amp[5][1]], ['comp', PRESETS.comp[1][1]]]],
    ['Vocal', [['eq', PRESETS.eq[5][1]], ['comp', PRESETS.comp[2][1]], ['delay', { time: 2, mode: 'pingpong', feedback: 0.25, mix: 0.12 }], ['reverb', PRESETS.reverb[1][1]]]],
    ['Drum bus punch', [['comp', PRESETS.comp[1][1]], ['eq', { low: 2, high: 2, lowcut: 30 }]]],
    ['Industrial (Tiberian Sun)', [['drive', { mode: 'dist', drive: 0.45, tone: 5000 }], ['lofi', { bits: 9, tone: 7000, mix: 0.5 }], ['comp', PRESETS.comp[1][1]], ['reverb', PRESETS.reverb[4][1]]]],
    ['Radio / telephone', [['eq', PRESETS.eq[4][1]], ['drive', { mode: 'over', drive: 0.3 }], ['lofi', PRESETS.lofi[2][1]]]],
    ['Dub space', [['filter', { ftype: 'highpass', freq: 150 }], ['delay', PRESETS.delay[3][1]], ['reverb', { size: 4, bright: 0.4, mix: 0.3 }]]],
    ['Wobble bass', [['filter', PRESETS.filter[2][1]], ['drive', PRESETS.drive[3][1]]]],
  ];

  function defaults(type) { const o = {}; for (const p of TYPES[type].params) o[p.key] = p.def; return o; }
  let uid = 1;
  function newFx(type, preset) {
    const pr = preset ? (PRESETS[type] || []).find(x => x[0] === preset) : null;
    return { id: 'F' + Date.now().toString(36) + (uid++).toString(36), type, on: true, open: true, preset: pr ? pr[0] : '', params: Object.assign(defaults(type), pr ? pr[1] : {}) };
  }
  function chain(name) {
    const ch = CHAINS.find(x => x[0] === name);
    return ch ? ch[1].map(([type, p]) => { const f = newFx(type); Object.assign(f.params, p); f.open = false; return f; }) : [];
  }
  // build the Web Audio nodes of one effect for a context
  function make(c, f, P) {
    const T = TYPES[f.type];
    const n = T ? T.make(c) : (() => { const g = c.createGain(); return { input: g, output: g, set() {} }; })();
    n.type = f.type;
    n.lastKey = '';
    const dispose = n.dispose;
    n.dispose = () => { try { n.output.disconnect(); } catch (e) { /* gone */ } if (dispose) dispose(); };
    n.set(Object.assign(defaults(f.type), f.params), P, c.currentTime);
    return n;
  }
  return { TYPES, ORDER, PRESETS, CHAINS, SYNC, defaults, newFx, chain, make };
})();
