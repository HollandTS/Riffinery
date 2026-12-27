// Riffinery - synthesized drum voices (ported and extended from Tiberium Beats' C++ engine).
// Every voice renders a mono one-shot into a Float32Array. No sample files needed.
'use strict';

const Voices = (() => {
  const TWO_PI = Math.PI * 2;
  const lerp = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const semis = s => Math.pow(2, s / 12);
  const softClip = x => Math.tanh(x);

  // xorshift32 noise so a voice sounds the same every time it is rendered
  function makeRng(seed) {
    let s = seed >>> 0 || 0x9e3779b9;
    return () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5; s >>>= 0;
      return (s / 4294967296) * 2 - 1;
    };
  }

  // exponential decay envelope that reaches -60 dB after `t` seconds
  function env(sr, t) {
    const k = Math.exp(-6.9 / Math.max(1e-4, t * sr));
    let v = 1;
    return { next() { const o = v; v *= k; return o; }, get v() { return v; }, done() { return v < 0.0005; } };
  }

  // RBJ biquad
  function biquad() {
    let b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    function set(type, sr, f, q) {
      f = clamp(f, 10, sr * 0.49);
      const w = TWO_PI * f / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
      let n0, n1, n2;
      if (type === 'lp') { n0 = (1 - c) / 2; n1 = 1 - c; n2 = (1 - c) / 2; }
      else if (type === 'hp') { n0 = (1 + c) / 2; n1 = -(1 + c); n2 = (1 + c) / 2; }
      else { n0 = al; n1 = 0; n2 = -al; } // bandpass, 0 dB peak
      const d0 = 1 + al;
      b0 = n0 / d0; b1 = n1 / d0; b2 = n2 / d0; a1 = (-2 * c) / d0; a2 = (1 - al) / d0;
    }
    function p(x) {
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      return y;
    }
    return { set, p };
  }

  const HAT_FREQS = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];

  // Each type: render(p, sr, rng) -> generator function returning the next sample or null when done
  const TYPES = {
    kick: { label: 'Kick', make(p, sr, rng) {
      const tm = semis(p.tune), d = p.decay, tone = p.tone;
      const base = 46 * tm, amp = env(sr, lerp(0.18, 1.6, d * d)), pe = env(sr, lerp(0.03, 0.12, tone)), click = env(sr, 0.006);
      const lp = biquad(); lp.set('lp', sr, lerp(2500, 9000, tone), 0.7);
      let ph = 0;
      return () => {
        if (amp.done()) return null;
        const e = pe.next();
        ph += base * (1 + 7 * e * e) / sr; ph -= Math.floor(ph);
        return (Math.sin(TWO_PI * ph) + lp.p(click.next() * rng() * (0.25 + p.snap * 0.9))) * amp.next();
      };
    } },
    boom: { label: '808 Boom', make(p, sr) {
      const tm = semis(p.tune), amp = env(sr, lerp(0.5, 3.0, p.decay)), pe = env(sr, lerp(0.02, 0.09, p.tone));
      let ph = 0;
      return () => {
        if (amp.done()) return null;
        const e = pe.next();
        ph += 42 * tm * (1 + 2.2 * e * e + 0.04 * (1 - amp.v)) / sr; ph -= Math.floor(ph);
        const a = amp.next();
        return Math.sin(TWO_PI * ph) * Math.min(1, a * 1.2);
      };
    } },
    snare: { label: 'Snare', make(p, sr, rng) {
      const tm = semis(p.tune), d = p.decay, tone = p.tone, base = 185 * tm;
      const amp = env(sr, lerp(0.08, 0.35, d)), nz = env(sr, lerp(0.12, 0.6, d)), pe = env(sr, 0.02);
      const hp = biquad(), lp = biquad(); hp.set('hp', sr, lerp(900, 2200, tone), 0.7); lp.set('lp', sr, lerp(5000, 14000, tone), 0.7);
      let a = 0, b = 0;
      const body = 0.4 + p.snap * 0.6;
      return () => {
        if (amp.done() && nz.done()) return null;
        const e = pe.next();
        a += base * (1 + 0.5 * e) / sr; a -= Math.floor(a);
        b += base * 1.62 * (1 + 0.5 * e) / sr; b -= Math.floor(b);
        const s = (Math.sin(TWO_PI * a) + 0.6 * Math.sin(TWO_PI * b)) * 0.55 * amp.next() * body;
        return s + lp.p(hp.p(rng())) * nz.next() * 0.8;
      };
    } },
    clap: { label: 'Clap', make(p, sr, rng) {
      const tm = semis(p.tune), d = p.decay, tone = p.tone;
      let burst = 0, timer = 0, nz = env(sr, 0.03);
      const amp = env(sr, lerp(0.2, 0.9, d)), bp = biquad(), hp = biquad();
      bp.set('bp', sr, lerp(800, 1800, tone) * tm, 1.4); hp.set('hp', sr, 350, 0.7);
      const gap = lerp(0.008, 0.016, p.snap);
      return () => {
        timer += 1 / sr;
        let e;
        if (burst < 3) {
          e = nz.next() * 0.9;
          if (timer >= gap) { burst++; timer = 0; nz = env(sr, burst < 3 ? 0.03 : 0.001); }
        } else { if (amp.done()) return null; e = amp.next() * 0.7; }
        return hp.p(bp.p(rng())) * e * 4;
      };
    } },
    chat: { label: 'Closed Hat', make(p, sr, rng) { return hat(p, sr, rng, false); } },
    ohat: { label: 'Open Hat', make(p, sr, rng) { return hat(p, sr, rng, true); } },
    ride: { label: 'Ride', make(p, sr, rng) {
      const tm = semis(p.tune), amp = env(sr, lerp(0.8, 3.5, p.decay)), ping = env(sr, lerp(0.3, 1.2, p.decay));
      const ph = HAT_FREQS.map(() => (rng() + 1) / 2), bp = biquad(), hp = biquad();
      bp.set('bp', sr, lerp(4000, 7000, p.tone), 0.9); hp.set('hp', sr, 3000, 0.7);
      let b1 = 0, b2 = 0;
      return () => {
        if (amp.done()) return null;
        let sum = 0;
        for (let i = 0; i < 6; i++) { ph[i] += HAT_FREQS[i] * 1.1 * tm / sr; ph[i] -= Math.floor(ph[i]); sum += ph[i] < 0.5 ? 1 : -1; }
        b1 += 2350 * tm / sr; b1 -= Math.floor(b1); b2 += 3170 * tm / sr; b2 -= Math.floor(b2);
        const bell = (Math.sin(TWO_PI * b1) + 0.7 * Math.sin(TWO_PI * b2)) * ping.next() * (0.15 + p.snap * 0.4);
        return (hp.p(bp.p(sum / 6)) * 4 + bell) * amp.next();
      };
    } },
    crash: { label: 'Crash', make(p, sr, rng) {
      const tm = semis(p.tune), amp = env(sr, lerp(1.0, 4.0, p.decay)), att = env(sr, 0.05);
      const ph = HAT_FREQS.map(() => (rng() + 1) / 2), hp = biquad(), lp = biquad();
      hp.set('hp', sr, lerp(2500, 5000, p.tone), 0.7); lp.set('lp', sr, lerp(9000, 16000, p.tone), 0.7);
      return () => {
        if (amp.done()) return null;
        let sum = 0;
        for (let i = 0; i < 6; i++) { ph[i] += HAT_FREQS[i] * 1.9 * tm / sr; ph[i] -= Math.floor(ph[i]); sum += ph[i] < 0.5 ? 1 : -1; }
        const s = sum / 6 * 0.6 + rng() * (0.5 + p.snap * 0.5);
        return lp.p(hp.p(s)) * amp.next() * (1 + att.next() * 0.8) * 1.4;
      };
    } },
    ltom: { label: 'Low Tom', make(p, sr, rng) { return tom(p, sr, rng, 95); } },
    htom: { label: 'High Tom', make(p, sr, rng) { return tom(p, sr, rng, 165); } },
    rim: { label: 'Rimshot', make(p, sr, rng) {
      const tm = semis(p.tune), amp = env(sr, lerp(0.02, 0.09, p.decay)), bp = biquad();
      bp.set('bp', sr, lerp(1200, 3000, p.tone), 2.5);
      let a = 0, b = 0;
      return () => {
        if (amp.done()) return null;
        a += 1720 * tm / sr; a -= Math.floor(a); b += 480 * tm / sr; b -= Math.floor(b);
        const s = (a < 0.5 ? 1 : -1) * 0.5 + Math.sin(TWO_PI * b) + rng() * 0.3 * p.snap;
        return bp.p(s) * amp.next() * 3;
      };
    } },
    cowbell: { label: 'Cowbell', make(p, sr) {
      const tm = semis(p.tune), a1 = env(sr, 0.04), a2 = env(sr, lerp(0.15, 0.7, p.decay)), bp = biquad();
      bp.set('bp', sr, lerp(1800, 3200, p.tone), 1.2);
      let x = 0, y = 0;
      return () => {
        if (a2.done()) return null;
        x += 540 * tm / sr; x -= Math.floor(x); y += 800 * tm / sr; y -= Math.floor(y);
        const s = ((x < 0.5 ? 1 : -1) + (y < 0.5 ? 1 : -1)) * 0.5;
        return bp.p(s) * (a1.next() * 0.6 + a2.next() * 0.5) * 2.2;
      };
    } },
    perc: { label: 'FM Metal', make(p, sr) {
      const tm = semis(p.tune), base = 540 * tm, amp = env(sr, lerp(0.05, 0.7, p.decay)), pe = env(sr, lerp(0.02, 0.2, p.tone)), hp = biquad();
      hp.set('hp', sr, 300, 0.7);
      let a = 0, b = 0;
      const ratio = lerp(1.414, 3.17, p.snap);
      return () => {
        if (amp.done()) return null;
        const e = pe.next();
        b += base * ratio / sr; b -= Math.floor(b);
        const mod = Math.sin(TWO_PI * b) * (0.5 + 3 * e);
        a += base / sr; a -= Math.floor(a);
        return hp.p(Math.sin(TWO_PI * a + mod)) * amp.next() * 0.8;
      };
    } },
    anvil: { label: 'Anvil', make(p, sr) {
      // modal synthesis: inharmonic partials of a struck steel bar
      const tm = semis(p.tune), base = 330 * tm, ratios = [1, 2.756, 5.404, 8.933, 13.34];
      const parts = ratios.map((r, i) => ({ f: base * r, ph: 0, e: env(sr, lerp(0.3, 2.2, p.decay) / (1 + i * (1.2 - p.tone))), a: 1 / (1 + i * (1.6 - p.tone * 1.3)) }));
      const hit = env(sr, 0.004);
      return () => {
        let s = 0, alive = false;
        for (const q of parts) { if (!q.e.done()) alive = true; q.ph += q.f / sr; q.ph -= Math.floor(q.ph); s += Math.sin(TWO_PI * q.ph) * q.e.next() * q.a; }
        if (!alive) return null;
        return s * 0.45 + hit.next() * p.snap * 0.6;
      };
    } },
    zap: { label: 'Laser Zap', make(p, sr) {
      const tm = semis(p.tune), amp = env(sr, lerp(0.05, 0.5, p.decay)), pe = env(sr, lerp(0.01, 0.15, p.tone));
      let ph = 0;
      return () => {
        if (amp.done()) return null;
        const e = pe.next();
        ph += (60 + 4500 * e * e) * tm / sr; ph -= Math.floor(ph);
        const sq = Math.sin(TWO_PI * ph) + p.snap * (ph < 0.5 ? 0.4 : -0.4);
        return sq * amp.next() * 0.8;
      };
    } },
    slam: { label: 'Industrial Slam', make(p, sr, rng) {
      // noise burst through a resonant band, ring-modulated by a low sine
      const tm = semis(p.tune), amp = env(sr, lerp(0.1, 0.9, p.decay)), bp = biquad(), lp = biquad();
      bp.set('bp', sr, lerp(300, 2200, p.tone), 3); lp.set('lp', sr, 6000, 0.7);
      let ph = 0;
      return () => {
        if (amp.done()) return null;
        ph += 90 * tm / sr; ph -= Math.floor(ph);
        const ring = Math.sin(TWO_PI * ph);
        const n = bp.p(rng()) * 3;
        return lp.p(n * (1 - p.snap + p.snap * ring) + ring * 0.4) * amp.next();
      };
    } },
    shaker: { label: 'Shaker', make(p, sr, rng) {
      const amp = env(sr, lerp(0.05, 0.3, p.decay)), hp = biquad(), tm = semis(p.tune);
      hp.set('hp', sr, lerp(4000, 9000, p.tone) * tm, 0.9);
      const attack = Math.max(1, Math.floor(sr * lerp(0.001, 0.02, p.snap)));
      let i = 0;
      return () => {
        if (amp.done()) return null;
        const a = i < attack ? i / attack : 1; i++;
        return hp.p(rng()) * (i < attack ? a : amp.next()) * 1.3;
      };
    } },
  };

  function hat(p, sr, rng, open) {
    const tm = semis(p.tune), d = p.decay, tone = p.tone;
    const ph = HAT_FREQS.map(() => (rng() + 1) / 2);
    const amp = env(sr, open ? lerp(0.25, 1.4, d) : lerp(0.03, 0.16, d));
    const bp = biquad(), hp = biquad();
    bp.set('bp', sr, lerp(7000, 11000, tone), 1.0); hp.set('hp', sr, lerp(5500, 8500, tone), 0.7);
    return () => {
      if (amp.done()) return null;
      let sum = 0;
      for (let i = 0; i < 6; i++) { ph[i] += HAT_FREQS[i] * 1.6 * tm / sr; ph[i] -= Math.floor(ph[i]); sum += ph[i] < 0.5 ? 1 : -1; }
      const s = sum / 6 * (1 - p.snap * 0.5) + rng() * p.snap * 0.5;
      return hp.p(bp.p(s)) * amp.next() * 7;
    };
  }

  function tom(p, sr, rng, f) {
    const tm = semis(p.tune), base = f * tm, amp = env(sr, lerp(0.15, 0.9, p.decay)), pe = env(sr, 0.08), nz = env(sr, 0.02), lp = biquad();
    lp.set('lp', sr, lerp(1500, 6000, p.tone), 0.7);
    let ph = 0;
    return () => {
      if (amp.done()) return null;
      const e = pe.next();
      ph += base * (1 + (0.3 + p.snap * 0.8) * e) / sr; ph -= Math.floor(ph);
      return lp.p(Math.sin(TWO_PI * ph) + rng() * nz.next() * 0.25) * amp.next();
    };
  }

  // Sample playback: user-dropped audio (e.g. a hit bounced from a VST)
  function renderSample(src, srcRate, p, sr) {
    const inc = (srcRate / sr) * semis(p.tune);
    const n = Math.floor(src.length / inc);
    const out = new Float32Array(n);
    const lp = biquad(); lp.set('lp', sr, p.tone >= 0.99 ? 20000 : lerp(400, 20000, p.tone * p.tone), 0.7);
    const amp = p.decay >= 0.99 ? null : env(sr, lerp(0.05, 3, p.decay * p.decay));
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const k = Math.floor(pos), f = pos - k;
      const s = (src[k] || 0) * (1 - f) + (src[k + 1] || 0) * f;
      out[i] = lp.p(s) * (amp ? amp.next() : 1);
      pos += inc;
    }
    return out;
  }

  const cache = new Map();
  const MAX_SECONDS = 5;

  function render(type, params, sr, sample) {
    const p = Object.assign({ tune: 0, decay: 0.5, tone: 0.5, drive: 0, snap: 0.5 }, params);
    const key = type + '|' + sr + '|' + p.tune + '|' + p.decay + '|' + p.tone + '|' + p.drive + '|' + p.snap + (sample ? '|' + sample.id : '');
    if (cache.has(key)) return cache.get(key);
    let out;
    if (type === 'sample') {
      out = sample ? renderSample(sample.data, sample.rate, p, sr) : new Float32Array(1);
    } else {
      const t = TYPES[type] || TYPES.kick;
      const gen = t.make(p, sr, makeRng(12345));
      const max = sr * MAX_SECONDS, tmp = new Float32Array(max);
      let i = 0;
      for (; i < max; i++) { const s = gen(); if (s === null) break; tmp[i] = s; }
      out = tmp.slice(0, i);
    }
    const drive = clamp(p.drive, 0, 1);
    if (drive > 0) {
      const pre = 1 + drive * 6, post = 1 / softClip(pre);
      for (let i = 0; i < out.length; i++) out[i] = softClip(out[i] * pre) * post;
    }
    // short fade out on the tail so truncated voices never click
    const fo = Math.min(out.length, Math.floor(sr * 0.003));
    for (let i = 0; i < fo; i++) out[out.length - 1 - i] *= i / fo;
    if (cache.size > 400) cache.clear();
    cache.set(key, out);
    return out;
  }

  return { TYPES, render, clamp, lerp };
})();
