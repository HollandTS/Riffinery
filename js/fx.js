// Riffinery - effect lane types, their presets, and whole "FX pattern" presets.
// slice = rearranges the audio itself (stutter, loop, reverse, tape, shuffle, pitch)
// mod   = processes the audio while a step is on (filter, gate, crush, volume, pan)
// send  = throws the audio into a tail effect while a step is on (echo, reverb)
'use strict';

const FX = (() => {
  const R = (key, label, min, max, step, def, unit) => ({ key, label, type: 'range', min, max, step, def, unit: unit || '' });
  const S = (key, label, options, def) => ({ key, label, type: 'select', options, def });

  const TYPES = {
    stutter: { label: 'Stutter', kind: 'slice', color: '#ff4d6d', icon: '≡',
      params: [
        S('rate', 'Repeats per step', [[1, '1 (1/16)'], [2, '2 (1/32)'], [3, '3 (triplet)'], [4, '4 (1/64)'], [6, '6'], [8, '8 (1/128)']], 2),
        S('capture', 'Capture', [['run', 'Hold first step of run'], ['step', 'Each step']], 'run'),
        R('pitch', 'Pitch drift over run', -24, 24, 1, 0, ' st'),
        R('decay', 'Fade over run', 0, 1, 0.01, 0),
        R('gate', 'Repeat length', 0.1, 1, 0.01, 1),
      ] },
    loop: { label: 'Loop Roll', kind: 'slice', color: '#ff9f1c', icon: '↻',
      params: [
        S('length', 'Loop length', [[0.25, '1/64'], [0.5, '1/32'], [1, '1/16'], [2, '1/8'], [3, '3/16'], [4, '1/4'], [8, '1/2']], 2),
        R('gate', 'Gate', 0.1, 1, 0.01, 1),
        R('decay', 'Fade over run', 0, 1, 0.01, 0),
      ] },
    reverse: { label: 'Reverse', kind: 'slice', color: '#c77dff', icon: '⇄',
      params: [S('mode', 'Mode', [['run', 'Reverse whole run'], ['step', 'Each step']], 'run')] },
    tape: { label: 'Tape Stop', kind: 'slice', color: '#4cc9f0', icon: '⏏',
      params: [
        S('dir', 'Direction', [['stop', 'Stop (slow down)'], ['start', 'Start (speed up)']], 'stop'),
        R('curve', 'Curve', 0.3, 4, 0.05, 1.5),
        R('end', 'End speed', 0.02, 0.8, 0.01, 0.05),
      ] },
    shuffle: { label: 'Shuffle', kind: 'slice', color: '#f15bb5', icon: '⁂',
      params: [R('range', 'Jump range (steps)', 1, 16, 1, 8), R('seed', 'Seed', 1, 99, 1, 7), S('everyLoop', 'Variation', [[0, 'Same every loop'], [1, 'New every loop']], 0)] },
    pitch: { label: 'Pitch', kind: 'slice', color: '#90be6d', icon: '♯',
      params: [R('semis', 'Semitones', -24, 24, 1, -12, ' st'), S('glide', 'Glide in step', [['off', 'Off'], ['up', 'Up'], ['down', 'Down']], 'off')] },
    filter: { label: 'Filter', kind: 'mod', color: '#00f5d4', icon: '◢',
      params: [
        S('ftype', 'Type', [['lowpass', 'Low pass'], ['highpass', 'High pass'], ['bandpass', 'Band pass']], 'lowpass'),
        R('res', 'Resonance', 0.5, 20, 0.1, 6),
        S('sweep', 'Motion in step', [['static', 'Static'], ['up', 'Sweep up'], ['down', 'Sweep down']], 'static'),
        R('min', 'Low freq', 40, 2000, 1, 150, ' Hz'),
        R('max', 'High freq', 1000, 18000, 10, 9000, ' Hz'),
      ] },
    gate: { label: 'Trance Gate', kind: 'mod', color: '#fee440', icon: '▮▯',
      params: [S('div', 'Chops per step', [[1, '1'], [2, '2'], [3, '3'], [4, '4'], [6, '6'], [8, '8']], 2), R('duty', 'Open time', 0.05, 0.95, 0.01, 0.5), R('depth', 'Depth', 0, 1, 0.01, 1)] },
    crush: { label: 'Crush', kind: 'mod', color: '#ef476f', icon: '▚',
      params: [S('mode', 'Mode', [['bits', 'Bit crush'], ['drive', 'Overdrive'], ['fold', 'Wave fold']], 'bits'), R('amount', 'Amount', 0, 1, 0.01, 0.7)] },
    volume: { label: 'Volume', kind: 'mod', color: '#adb5bd', icon: '◖',
      params: [S('curve', 'Shape', [['set', 'Set level'], ['in', 'Fade in'], ['out', 'Fade out'], ['duck', 'Duck (sidechain)']], 'set')] },
    pan: { label: 'Auto Pan', kind: 'mod', color: '#8ac926', icon: '↔',
      params: [S('mode', 'Mode', [['alt', 'Alternate L/R'], ['value', 'Intensity = position'], ['sweep', 'Sweep in step']], 'alt')] },
    echo: { label: 'Echo Throw', kind: 'send', color: '#3a86ff', icon: '◎',
      params: [
        S('time', 'Delay time', [[0.5, '1/32'], [1, '1/16'], [2, '1/8'], [3, '3/16 (dotted)'], [4, '1/4'], [6, '3/8']], 3),
        R('feedback', 'Feedback', 0, 0.92, 0.01, 0.55),
        R('tone', 'Tone (LP)', 500, 16000, 10, 4000, ' Hz'),
        R('spread', 'Stereo spread', 0, 1, 0.01, 0.6),
      ] },
    verb: { label: 'Reverb Throw', kind: 'send', color: '#9b5de5', icon: '☁',
      params: [R('size', 'Size (seconds)', 0.3, 6, 0.1, 2.2, ' s'), R('damp', 'Brightness', 0, 1, 0.01, 0.5), R('level', 'Return level', 0, 1.5, 0.01, 0.8)] },
  };

  // lane presets: type + params. Shown in the "+ FX" menu grouped by type.
  const PRESETS = [
    ['Stutter 1/32', 'stutter', { rate: 2 }],
    ['Stutter 1/64 Rise', 'stutter', { rate: 4, pitch: 12 }],
    ['Stutter Dive', 'stutter', { rate: 4, pitch: -24, decay: 0.6 }],
    ['Triplet Glitch', 'stutter', { rate: 3, capture: 'step', gate: 0.6 }],
    ['Machine Gun', 'stutter', { rate: 8, capture: 'step', gate: 0.5 }],
    ['Roll 1/8', 'loop', { length: 2 }],
    ['Roll 1/16 Fade', 'loop', { length: 1, decay: 0.7 }],
    ['Roll 1/4 Half-bar', 'loop', { length: 4 }],
    ['Reverse Run', 'reverse', { mode: 'run' }],
    ['Reverse Steps', 'reverse', { mode: 'step' }],
    ['Tape Stop', 'tape', { dir: 'stop', curve: 1.5 }],
    ['Tape Brake Fast', 'tape', { dir: 'stop', curve: 0.5 }],
    ['Tape Start', 'tape', { dir: 'start', curve: 1.2 }],
    ['Beat Shuffle', 'shuffle', { range: 8, seed: 7 }],
    ['Chaos Shuffle', 'shuffle', { range: 16, seed: 3, everyLoop: 1 }],
    ['Octave Down', 'pitch', { semis: -12 }],
    ['Octave Up', 'pitch', { semis: 12 }],
    ['Pitch Dive', 'pitch', { semis: -12, glide: 'down' }],
    ['Low Pass Sweep', 'filter', { ftype: 'lowpass', sweep: 'down', res: 8 }],
    ['High Pass Riser', 'filter', { ftype: 'highpass', sweep: 'up', res: 6, min: 80, max: 6000 }],
    ['Telephone Band', 'filter', { ftype: 'bandpass', res: 3, min: 800, max: 2500 }],
    ['Gate 1/32', 'gate', { div: 2, duty: 0.5 }],
    ['Gate Triplet', 'gate', { div: 3, duty: 0.4 }],
    ['Gate Choppy', 'gate', { div: 4, duty: 0.25 }],
    ['Bitcrush', 'crush', { mode: 'bits', amount: 0.7 }],
    ['Overdrive', 'crush', { mode: 'drive', amount: 0.6 }],
    ['Wave Fold', 'crush', { mode: 'fold', amount: 0.6 }],
    ['Volume Duck', 'volume', { curve: 'duck' }],
    ['Fade Out', 'volume', { curve: 'out' }],
    ['Ping Pan', 'pan', { mode: 'alt' }],
    ['Dub Echo 3/16', 'echo', { time: 3, feedback: 0.6 }],
    ['Slap Echo 1/16', 'echo', { time: 1, feedback: 0.3, tone: 8000 }],
    ['Endless Echo', 'echo', { time: 4, feedback: 0.88, tone: 2500 }],
    ['Reverb Throw', 'verb', { size: 2.2 }],
    ['Cathedral', 'verb', { size: 5, damp: 0.3, level: 1 }],
  ];

  function defaults(type) {
    const o = {};
    for (const p of TYPES[type].params) o[p.key] = p.def;
    return o;
  }

  let uid = 1;
  function newLane(presetName, len) {
    const pr = PRESETS.find(p => p[0] === presetName) || PRESETS[0];
    return {
      id: 'L' + Date.now().toString(36) + (uid++),
      type: pr[1], preset: pr[0],
      params: Object.assign(defaults(pr[1]), pr[2]),
      enabled: true,
      steps: Array.from({ length: len }, () => ({ on: false, v: 1 })),
    };
  }

  function laneFrom(presetName, len, pattern) {
    const l = newLane(presetName, len);
    for (let i = 0; i < len; i++) {
      const c = pattern[i % pattern.length];
      if (c && c !== '.') { l.steps[i].on = true; l.steps[i].v = c === 'o' ? 0.5 : c === 'x' ? 0.8 : 1; }
    }
    return l;
  }

  // Whole-loop "FX pattern" presets for the master lanes (Looperator style).
  const PATTERNS = {
    'Glitch Cascade': [['Stutter 1/32', '........XX......'], ['Stutter 1/64 Rise', '............XXXX'], ['Gate Choppy', '....XX..........']],
    'Build-Up Riser': [['High Pass Riser', 'oooooooxxxxxXXXX'], ['Stutter 1/64 Rise', '............XXXX'], ['Reverb Throw', '...............X']],
    'Tape Drop': [['Tape Stop', '............XXXX'], ['Low Pass Sweep', '............XXXX']],
    'Reverse Swells': [['Reverse Run', '....XXXX....XXXX'], ['Reverb Throw', '.......X.......X']],
    'Half-Time Roll': [['Roll 1/8', '........XXXXXXXX'], ['Volume Duck', 'X...X...X...X...']],
    'Trance Gate': [['Gate 1/32', 'XXXXXXXXXXXXXXXX']],
    'Dub Throws': [['Dub Echo 3/16', '...X.......X...X'], ['Telephone Band', '..............XX']],
    'Stutter Edit': [['Machine Gun', '............XX..'], ['Stutter Dive', '..............XX'], ['Bitcrush', '............XXXX'], ['Ping Pan', '............XXXX']],
    'Beat Shuffle': [['Beat Shuffle', '..XX..X...XX.XX.'], ['Reverse Steps', '.....X.......X..']],
    'Octave Chops': [['Octave Down', '..XX......XX....'], ['Triplet Glitch', '.......X.......X']],
  };

  // 'xxxx...' strings above are 16 long; stretch to longer loops by repeating
  function buildPattern(name, len) {
    const p = PATTERNS[name];
    if (!p) return [];
    return p.map(([preset, pat]) => laneFrom(preset, len, pat.length >= len ? pat : pat.repeat(Math.ceil(len / pat.length))));
  }

  return { TYPES, PRESETS, PATTERNS, defaults, newLane, laneFrom, buildPattern };
})();
