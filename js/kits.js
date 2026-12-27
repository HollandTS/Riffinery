// Riffinery - built-in kits. All synthesized, tuned for C&C-style soundtracks.
// Pattern strings: X = accent, x = normal, o = ghost, 2/3/4 = ratchet roll, . = rest
'use strict';

const Kits = (() => {
  const v = (type, name, tune, decay, tone, drive, snap, extra) =>
    Object.assign({ type, name, params: { tune, decay, tone, drive, snap } }, extra || {});

  const KITS = {
    'Tiberian Industrial': {
      bpm: 112, swing: 0,
      rows: [
        [v('kick', 'Kick', -3, 0.6, 0.3, 0.6, 0.7), 'X..x..x.X..x....', 0.9],
        [v('snare', 'Snare', -2, 0.55, 0.3, 0.45, 0.8), '....X.......X..o', 0.8],
        [v('slam', 'Slam', -2, 0.45, 0.35, 0.5, 0.6), '.......x......x.', 0.55, -0.3],
        [v('anvil', 'Anvil', -5, 0.5, 0.4, 0.2, 0.6), '..x.......x.....', 0.4, 0.35],
        [v('chat', 'Closed Hat', -3, 0.3, 0.3, 0.2, 0.3, { choke: 1 }), 'x.x.x.x.x.x.x.x.', 0.35, 0.2],
        [v('ohat', 'Open Hat', -3, 0.6, 0.3, 0.2, 0.3, { choke: 1 }), '...............x', 0.35, 0.2],
        [v('ltom', 'Low Tom', -2, 0.5, 0.4, 0.35, 0.5), '.............x.x', 0.5, -0.3],
        [v('perc', 'FM Metal', -5, 0.5, 0.7, 0.3, 0.5), '......o.......o.', 0.35, -0.4],
      ],
    },
    'Soviet March': {
      bpm: 128, swing: 0,
      rows: [
        [v('kick', 'Kick', -1, 0.5, 0.4, 0.4, 0.8), 'X...x...X...x...', 0.95],
        [v('snare', 'Snare', 0, 0.5, 0.55, 0.3, 0.9), '....X..o....X.3.', 0.8],
        [v('snare', 'Roll Snare', 2, 0.25, 0.7, 0.1, 0.3), 'o.o.o.o.o.o.2.o.', 0.35, 0.3],
        [v('anvil', 'Anvil', 0, 0.6, 0.6, 0.1, 0.8), 'X...............', 0.5, -0.2],
        [v('chat', 'Closed Hat', 0, 0.35, 0.5, 0, 0.2, { choke: 1 }), 'x.x.x.x.x.x.x.x.', 0.35, 0.25],
        [v('ohat', 'Open Hat', 0, 0.5, 0.5, 0, 0.2, { choke: 1 }), '..x...x...x...x.', 0.3, 0.25],
        [v('crash', 'Crash', 0, 0.6, 0.5, 0, 0.5), 'X...............', 0.35, -0.3],
        [v('htom', 'High Tom', 0, 0.45, 0.5, 0.2, 0.5), '............x.x.', 0.5, 0.3],
      ],
    },
    'Nod Cyber': {
      bpm: 138, swing: 0.05,
      rows: [
        [v('kick', 'Kick', -2, 0.45, 0.55, 0.35, 0.6), 'X...X...X...X...', 0.95],
        [v('boom', '808 Boom', -5, 0.6, 0.4, 0.3, 0.5), 'x.......x..x....', 0.7],
        [v('clap', 'Clap', 0, 0.5, 0.5, 0.15, 0.5), '....X.......X...', 0.7],
        [v('chat', 'Closed Hat', 1, 0.3, 0.65, 0, 0.4, { choke: 1 }), '..x...x...x...x.', 0.4, 0.2],
        [v('ohat', 'Open Hat', 1, 0.45, 0.6, 0, 0.3, { choke: 1 }), '..o...o...o...o.', 0.0, -0.2],
        [v('zap', 'Laser Zap', 0, 0.3, 0.5, 0.2, 0.3), '.......x.....x..', 0.4, 0.4],
        [v('perc', 'FM Metal', 0, 0.35, 0.5, 0, 0.6), '...o......o...o.', 0.35, -0.4],
        [v('shaker', 'Shaker', 0, 0.3, 0.5, 0, 0.5), 'oxoxoxoxoxoxoxox', 0.25, 0.1],
      ],
    },
    'GDI Ops': {
      bpm: 120, swing: 0.1,
      rows: [
        [v('kick', 'Kick', -1, 0.45, 0.6, 0.15, 0.5), 'X.....x...X.....', 0.9],
        [v('snare', 'Snare', 1, 0.45, 0.65, 0.05, 0.6), '....X.......X..o', 0.8],
        [v('rim', 'Rimshot', 0, 0.5, 0.5, 0, 0.5), '..o.....o..o....', 0.4, -0.3],
        [v('chat', 'Closed Hat', 1, 0.35, 0.7, 0, 0.3, { choke: 1 }), 'xoxoxoxoxoxoxoxo', 0.4, 0.25],
        [v('ohat', 'Open Hat', 1, 0.45, 0.7, 0, 0.3, { choke: 1 }), '..........x.....', 0.35, 0.25],
        [v('ride', 'Ride', 0, 0.5, 0.5, 0, 0.5), 'x...x...x...x...', 0.2, -0.3],
        [v('ltom', 'Low Tom', 1, 0.45, 0.6, 0, 0.5), '..............x.', 0.5, -0.3],
        [v('htom', 'High Tom', 1, 0.45, 0.6, 0, 0.5), '.............x..', 0.5, 0.3],
      ],
    },
    'Allied Breaks': {
      bpm: 140, swing: 0.15,
      rows: [
        [v('kick', 'Kick', -1, 0.4, 0.65, 0.1, 0.4), 'X.........X..x..', 0.9],
        [v('snare', 'Snare', 1, 0.45, 0.7, 0.05, 0.6), '....X..o.o..X..o', 0.8],
        [v('chat', 'Closed Hat', 1, 0.35, 0.7, 0, 0.2, { choke: 1 }), 'x.x.x.x.x.x.x.x.', 0.4, 0.25],
        [v('ohat', 'Open Hat', 1, 0.45, 0.7, 0, 0.2, { choke: 1 }), '.......x........', 0.35, 0.25],
        [v('perc', 'FM Metal', 0, 0.3, 0.6, 0, 0.4), '...x.......o....', 0.35, -0.4],
        [v('cowbell', 'Cowbell', 0, 0.3, 0.5, 0, 0.5), '..........o.....', 0.25, 0.4],
        [v('shaker', 'Shaker', 0, 0.25, 0.6, 0, 0.3), 'oooooooooooooooo', 0.2, -0.1],
        [v('crash', 'Crash', 0, 0.5, 0.6, 0, 0.5), 'x...............', 0.3, -0.3],
      ],
    },
    'Yuri Psychic': {
      bpm: 100, swing: 0,
      rows: [
        [v('boom', '808 Boom', -7, 0.8, 0.5, 0.45, 0.5), 'X.......X.x.....', 0.85],
        [v('clap', 'Clap', -3, 0.8, 0.35, 0.2, 0.7), '....X.......X...', 0.65],
        [v('slam', 'Slam', -5, 0.7, 0.2, 0.3, 0.9), '.........x......', 0.4, 0.3],
        [v('chat', 'Closed Hat', -2, 0.25, 0.4, 0.1, 0.6, { choke: 1 }), 'x.xxx.x.x.xxx.x.', 0.3, 0.2],
        [v('ohat', 'Open Hat', -2, 0.7, 0.4, 0.1, 0.5, { choke: 1 }), '......x.........', 0.3, 0.2],
        [v('zap', 'Laser Zap', -12, 0.6, 0.9, 0.3, 0.6), '..............x.', 0.35, -0.3],
        [v('anvil', 'Anvil', -10, 0.8, 0.3, 0.1, 0.3), '...x............', 0.3, -0.4],
        [v('perc', 'FM Metal', -8, 0.6, 0.8, 0.2, 0.9), '.o.....o.....o..', 0.3, 0.45],
      ],
    },
    '808 Dark': {
      bpm: 128, swing: 0,
      rows: [
        [v('kick', 'Kick', 0, 0.45, 0.5, 0.15, 0.5), 'X...X...X...X...', 0.9],
        [v('snare', 'Snare', 0, 0.5, 0.45, 0.1, 0.5), '....X.......X...', 0.8],
        [v('clap', 'Clap', 0, 0.5, 0.5, 0, 0.5), '....X.......X...', 0.6],
        [v('chat', 'Closed Hat', 0, 0.4, 0.45, 0, 0.2, { choke: 1 }), 'x...x...x...x...', 0.45, 0.2],
        [v('ohat', 'Open Hat', 0, 0.5, 0.45, 0, 0.2, { choke: 1 }), '..x...x...x...x.', 0.4, -0.2],
        [v('ltom', 'Low Tom', 0, 0.5, 0.4, 0.1, 0.5), '................', 0.5, -0.3],
        [v('htom', 'High Tom', 0, 0.5, 0.4, 0.1, 0.5), '................', 0.5, 0.3],
        [v('perc', 'FM Metal', 0, 0.35, 0.5, 0, 0.3), '................', 0.4],
      ],
    },
  };

  function parsePattern(str, len) {
    const steps = [];
    for (let i = 0; i < len; i++) {
      const c = str[i % str.length] || '.';
      const s = { on: false, v: 0.8, chance: 1, ratchet: 1, nudge: 0 };
      if (c === 'X') { s.on = true; s.v = 1; }
      else if (c === 'x') { s.on = true; s.v = 0.8; }
      else if (c === 'o') { s.on = true; s.v = 0.45; }
      else if (c >= '2' && c <= '4') { s.on = true; s.v = 0.7; s.ratchet = +c; }
      steps.push(s);
    }
    return steps;
  }

  return { KITS, parsePattern, names: Object.keys(KITS) };
})();
