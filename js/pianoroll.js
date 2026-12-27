// Riffinery - piano roll. Any channel row of a pattern can be switched from steps to notes
// (like FL's "send to piano roll"): the sound is pitched per note, C4 (MIDI 60) = original pitch.
// A row = { piano: true, notes: [{ s: start step, l: length in steps, k: MIDI key, v: velocity 0..1 }] }
'use strict';

const PR = { KEYW: 54, RULER: 20, ROWH: 14, KMAX: 108, KMIN: 24, VELH: 54 };
const isBlack = k => [1, 3, 6, 8, 10].includes(k % 12);
const keyName = k => Midi.noteName(k);

function stepsToNotes(row) {
  const out = [];
  row.steps.forEach((st, i) => {
    if (!st.on) return;
    const r = st.ratchet || 1;
    for (let j = 0; j < r; j++) out.push({ s: Math.max(0, i + j / r + (r === 1 ? 0 : 0)), l: 1 / r, k: 60, v: st.v });
  });
  return out;
}
function toPiano(ch, p) {
  const row = rowOf(ch, p);
  if (row.piano) return;
  pushUndo();
  row.notes = stepsToNotes(row);
  row.piano = true;
}
function toSteps(ch, p) {
  const row = rowOf(ch, p);
  if (!row.piano) return;
  pushUndo();
  row.steps = row.steps.map(newStep);
  for (const n of row.notes || []) { const i = Math.floor(n.s); if (i < row.len) { row.steps[i].on = true; row.steps[i].v = n.v; } }
  row.piano = false;
}

// show this channel in a piano roll, creating one under the rack if the layout has none
function openPianoRoll(ch) {
  App.prChan = ch.id;
  App.sel = { kind: 'chan', id: ch.id };
  const scr = App.screen;
  if (!scr.areas.some(a => a.type === 'pianoroll')) {
    const host = scr.areas.find(a => a.type === 'rack') || scr.areas.slice().sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0];
    const b = scr.split(host.id, 'h', host.y0 + (host.y1 - host.y0) * 0.45);
    if (b) { b.type = 'pianoroll'; b.state = {}; scr.commit(); }
  }
  changed('all');
}

// rack strip for a piano row: a mini view of the notes; click opens the piano roll
function pianoStrip(ch, row) {
  const st = el('div', 'steps pstrip');
  const w = row.len * 24 - 2;
  st.style.width = w + 'px';
  st.title = 'Piano roll: click to edit the notes';
  const cv = el('canvas'); cv.width = w; cv.height = 26;
  st.appendChild(cv);
  st.appendChild(el('div', 'pph'));
  st.dataset.chan = ch.id;
  drawStrip(st, ch, row);
  st.onclick = () => openPianoRoll(ch);
  return st;
}
function drawStrip(st, ch, row) {
  const cv = st.querySelector('canvas'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,255,255,.04)';
  for (let b = 0; b < row.len; b += 4) if ((b / 4) % 2 === 0) g.fillRect(b * 24, 0, 4 * 24 - 2, H);
  const notes = row.notes || [];
  if (!notes.length) { g.fillStyle = '#4c5a62'; g.font = '10px sans-serif'; g.fillText('empty piano roll — click to draw notes', 6, 16); return; }
  let lo = Infinity, hi = -Infinity;
  for (const n of notes) { lo = Math.min(lo, n.k); hi = Math.max(hi, n.k); }
  lo -= 1; hi += 1;
  const span = Math.max(4, hi - lo), nh = Math.max(2, Math.min(5, (H - 4) / span));
  g.fillStyle = ch.color;
  for (const n of notes) {
    if (n.s >= row.len) continue;
    const y = 2 + (hi - n.k) / span * (H - 4 - nh);
    g.globalAlpha = 0.45 + 0.55 * n.v;
    g.fillRect(n.s * 24, y, Math.max(2, n.l * 24 - 1), nh);
  }
  g.globalAlpha = 1;
}
function refreshStrips() {
  document.querySelectorAll('.pstrip').forEach(st => { const ch = findChan(st.dataset.chan); if (ch) drawStrip(st, ch, rowOf(ch)); });
}
function stripPlayhead(body, s) {
  if (s === undefined) return;
  const it = s && s.list.find(x => x.pid === curPat().id);
  body.querySelectorAll('.pstrip').forEach(st => {
    const ph = st.querySelector('.pph'), ch = findChan(st.dataset.chan);
    if (!it || !ch) { ph.style.display = 'none'; return; }
    ph.style.display = ''; ph.style.left = (it.local % rowOf(ch).len) * 24 + 'px';
  });
}

const PR_KEYS = [
  ['Click / drag', 'draw a note, move it, drag its right edge to resize'],
  ['Right-click / drag', 'delete notes'],
  ['Ctrl+drag', 'box select (add Shift to add to the selection)'],
  ['Shift+click', 'add or remove a note from the selection'],
  ['Shift+drag', 'copy the selected notes'],
  ['Alt+click', 'cut a note at the mouse (snaps to the grid)'],
  ['Alt+drag up/down', 'cut every note the line crosses'],
  ['↑ ↓', 'move the selection a semitone'],
  ['Ctrl+↑ ↓', 'move the selection an octave'],
  ['Shift+↑ ↓', 'duplicate the selection an octave up / down'],
  ['Alt+↑ ↓', 'velocity up / down'],
  ['← →', 'move by the snap'],
  ['Ctrl+← →', 'move by a bar'],
  ['Shift+← →', 'shorter / longer'],
  ['Ctrl+D · Ctrl+B', 'duplicate the selection after itself'],
  ['Ctrl+C / X / V', 'copy / cut / paste (pastes at the mouse)'],
  ['Ctrl+A / Ctrl+I', 'select all / invert the selection'],
  ['Esc', 'select nothing'],
  ['Q', 'quantize the starts to the snap'],
  ['Ctrl+L', 'legato: stretch notes to the next one'],
  ['Delete', 'delete the selection'],
  ['Home', 'fit every note in view'],
  ['Numpad .', 'zoom to the selection'],
  ['Ctrl+wheel · Alt+wheel', 'zoom at the mouse · note height'],
  ['Middle-drag', 'pan'],
  ['Faint notes', 'ghost notes: the other channels of this pattern (⋯ menu turns them off)'],
];

// ======================================================================
// EDITOR: Piano Roll
// ======================================================================
function createPianoRoll(area) {
  const ast = area.state;
  ast.zx = ast.zx || 22; ast.snap = ast.snap || 1; ast.rh = ast.rh || PR.ROWH;
  let RH = ast.rh; // key row height (Alt+wheel)
  const body = area.body;
  body.classList.add('prbody');
  const inst = {};
  const nKeys = PR.KMAX - PR.KMIN + 1;
  let scroll, inner, grid, velScroll, velInner, ph, band, knife, lastLen = 1, lastVel = 0.8, drawnFor = null, hoverStep = null, clip = null;
  let ghosts = null, emptyEl = null, expectLeft = 0, followPause = 0;
  const chosen = new Set(); // selected notes (object refs)

  const chan = () => {
    let ch = findChan(App.prChan);
    if (!ch) ch = selectedChannel() || P().channels.find(c => curPat().rows[c.id] && curPat().rows[c.id].piano) || P().channels[0];
    return ch;
  };
  inst.chanId = () => { const c = chan(); return c && c.id; };
  const zx = () => ast.zx;
  const yOf = k => (PR.KMAX - k) * RH;
  const kOf = y => PR.KMAX - Math.floor(y / RH);
  const snapF = s => Math.floor(s / ast.snap + 1e-6) * ast.snap;
  const snapR = s => Math.round(s / ast.snap) * ast.snap;
  const hearKey = (ch, k, v) => { ensureAudio(); App.engine.audition(ch, { tune: k - 60, vel: v === undefined ? 0.8 : v }); };

  const buildHead = () => {
    const h = area.head, ch = chan();
    h.innerHTML = '';
    if (!ch) return;
    const row = rowOf(ch);
    const cs = sel(P().channels.map(c => [c.id, (rowOf(c).piano ? '♪ ' : '') + c.name]), ch.id, v => { App.prChan = v; App.sel = { kind: 'chan', id: v }; changed('all'); }, 'Channel shown in the piano roll (♪ = has a piano roll in this pattern)');
    cs.classList.add('prchan');
    cs.style.borderLeft = '4px solid ' + ch.color;
    h.appendChild(cs);
    const sb = soundButton(ch); sb.classList.add('prsound'); h.appendChild(sb);
    if (ch.vst) {
      h.appendChild(btn('Plugin window', 'Open the VST’s own window', () => vstOpenEditor(ch).catch(e => alert('VST: ' + e.message))));
      h.appendChild(btn('Update sound', 'After tweaking the plugin: re-render with its current sound', () => vstRerender(ch).catch(e => alert('VST: ' + e.message))));
      const vs = el('span', 'prvst'); vs.dataset.role = 'vststate'; h.appendChild(vs); paintVstState();
    }
    h.appendChild(sepEl());
    if (row.piano) {
      h.appendChild(el('span', 'hlabel', 'Snap'));
      h.appendChild(sel([[0.25, '1/4 step'], [0.5, '1/2 step'], [1, 'Step'], [2, '2 steps'], [4, 'Beat']], ast.snap, v => { ast.snap = +v; }, 'Grid snap'));
      h.appendChild(el('span', 'hlabel', 'Length'));
      h.appendChild(sel([16, 32, 48, 64, 96, 128].map(n => [n, (n / 16) + (n === 16 ? ' bar' : ' bars')]), row.len, v => { pushUndo(); setRowLen(row, +v); changed('all'); }, 'Length of this piano roll (it loops)'));
      h.appendChild(btn('−', 'Zoom out', () => { ast.zx = Math.max(6, ast.zx / 1.3); buildBody(); }, 'ib'));
      h.appendChild(btn('+', 'Zoom in (Ctrl+wheel)', () => { ast.zx = Math.min(80, ast.zx * 1.3); buildBody(); }, 'ib'));
      h.appendChild(btn('⋯', 'Note tools', e => Menu.open(e.currentTarget, m => {
        const tgt = () => chosen.size ? [...chosen] : row.notes;
        Menu.head(m, chosen.size ? chosen.size + ' selected notes' : 'All notes');
        Menu.item(m, 'Select all', () => { row.notes.forEach(n => chosen.add(n)); drawNotes(); }, { key: 'Ctrl+A' });
        Menu.item(m, 'Quantize starts', () => { pushUndo(); tgt().forEach(n => { n.s = snapR(n.s); }); changed('steps'); }, { key: 'Q' });
        Menu.item(m, 'Transpose +1 octave', () => { pushUndo(); tgt().forEach(n => { n.k = Math.min(PR.KMAX, n.k + 12); }); changed('steps'); }, { key: 'Ctrl+↑' });
        Menu.item(m, 'Transpose −1 octave', () => { pushUndo(); tgt().forEach(n => { n.k = Math.max(PR.KMIN, n.k - 12); }); changed('steps'); }, { key: 'Ctrl+↓' });
        Menu.item(m, 'Double an octave up', () => { pushUndo(); for (const n of tgt().slice()) if (n.k + 12 <= PR.KMAX) row.notes.push(Object.assign({}, n, { k: n.k + 12 })); changed('steps'); }, { key: 'Shift+↑' });
        Menu.item(m, 'Double an octave down', () => { pushUndo(); for (const n of tgt().slice()) if (n.k - 12 >= PR.KMIN) row.notes.push(Object.assign({}, n, { k: n.k - 12 })); changed('steps'); }, { key: 'Shift+↓' });
        Menu.item(m, 'Legato (stretch to next note)', () => { pushUndo(); const a = tgt().slice().sort((x, y) => x.s - y.s); a.forEach((n, i) => { const nx = a.find((o, j) => j > i && o.s > n.s); n.l = Math.max(0.25, (nx ? nx.s : row.len) - n.s); }); changed('steps'); }, { key: 'Ctrl+L' });
        Menu.item(m, 'Randomize velocity', () => { pushUndo(); tgt().forEach(n => { n.v = Math.max(0.2, Math.min(1, n.v + (Math.random() - 0.5) * 0.4)); }); changed('steps'); });
        Menu.item(m, 'Delete notes', () => { pushUndo(); const t = new Set(tgt()); row.notes = row.notes.filter(n => !t.has(n)); chosen.clear(); changed('steps'); }, { icon: ICONS.trash });
        Menu.sep(m);
        Menu.item(m, 'Ghost notes (other channels)', () => { ast.ghost = ast.ghost === false; drawGhosts(); }, { on: ast.ghost !== false });
        Menu.item(m, 'Fit every note in view', () => fit(row.notes), { key: 'Home' });
        Menu.sub(m, 'Follow the playhead', sm => { const f = Settings.get('transport').follow; for (const [v, l] of [['off', 'Off'], ['page', 'Page by page'], ['smooth', 'Continuous']]) Menu.item(sm, l, () => { Settings.set('transport', 'follow', v); document.querySelectorAll('.followbtn').forEach(b => b.classList.toggle('on', v !== 'off')); }, { on: f === v }); });
        Menu.sub(m, 'Mouse & keyboard shortcuts', sm => { sm.classList.add('wide'); for (const [a, b] of inst.KEYS) Menu.item(sm, b, () => {}, { key: a }); });
        Menu.item(m, 'Back to step sequencer', () => { toSteps(ch); changed('all'); });
      }), 'ib'));
    }
  };

  const paintVstState = () => {
    const vs = area.head.querySelector('[data-role=vststate]');
    if (!vs) return;
    const ch = chan();
    if (!ch || !ch.vst) return;
    const row = rowOf(ch);
    const k = row.piano && row.notes.length ? VstSeq.key(ch, row, P()) : null;
    if (!k) vs.textContent = '';
    else if (VstSeq.has(k)) { vs.textContent = '● plugin render ready'; vs.className = 'prvst ok'; }
    else if (VstSeq.pending.has(k)) { vs.textContent = '◌ rendering through ' + ch.vst.name + '…'; vs.className = 'prvst busy'; }
    else if (!Bridge.st.online) { vs.textContent = '○ bridge offline: playing the pitched one-shot'; vs.className = 'prvst off'; }
    else { vs.textContent = VstSeq.st.error ? '⚠ ' + VstSeq.st.error : '◌ waiting…'; vs.className = 'prvst busy'; }
  };
  VstSeq.listeners.add(paintVstState);
  inst.destroy = () => VstSeq.listeners.delete(paintVstState);

  const buildBody = () => {
    const ch = chan();
    body.innerHTML = '';
    if (!ch) return;
    const row = rowOf(ch);
    if (!row.piano) {
      const msg = el('div', 'pr-msg', `${ch.name}<br><span>This channel uses the step sequencer in <b>${curPat().name}</b>.</span>`);
      const b = btn('♪ Convert to piano roll', 'Turn its steps into notes you can pitch', () => { toPiano(ch); App.prChan = ch.id; changed('all'); }, 'accent');
      msg.appendChild(b);
      msg.appendChild(el('span', '', 'Its steps become notes on C4 (the original pitch).<br>Great for bells, basses, stabs and pitched samples.'));
      body.appendChild(msg);
      return;
    }
    const sl = scroll ? scroll.scrollLeft : 0, stp = scroll ? scroll.scrollTop : null;
    RH = ast.rh;
    const W = PR.KEYW + row.len * zx() + 40, H = PR.RULER + nKeys * RH;
    const main = el('div', 'pr-main');
    scroll = el('div', 'pr-scroll');
    inner = el('div', 'pr-inner'); inner.style.width = W + 'px'; inner.style.height = H + 'px';
    // ruler
    const ruler = el('div', 'pr-ruler'); ruler.style.width = W + 'px';
    ruler.appendChild(el('div', 'pr-corner', keyName(60) + ' = orig.'));
    for (let b = 0; b < row.len; b += 4) { const t = el('span', 'pr-bar' + (b % 16 === 0 ? ' bar' : ''), b % 16 === 0 ? String(b / 16 + 1) : '·'); t.style.left = (PR.KEYW + b * zx()) + 'px'; ruler.appendChild(t); }
    inner.appendChild(ruler);
    // keyboard (sticky) + grid
    const kc = el('div', 'pr-keycol'); kc.style.top = PR.RULER + 'px'; kc.style.width = W + 'px'; kc.style.height = nKeys * RH + 'px';
    const keys = el('div', 'pr-keys2');
    for (let k = PR.KMAX; k >= PR.KMIN; k--) {
      const kd = el('div', 'pk' + (isBlack(k) ? ' blk' : '') + (k === 60 ? ' root' : ''), k % 12 === 0 || k === 60 ? keyName(k) : '');
      kd.style.height = RH + 'px'; kd.dataset.k = k;
      kd.onpointerdown = e => { e.preventDefault(); hearKey(ch, k); kd.classList.add('down'); setTimeout(() => kd.classList.remove('down'), 160); };
      keys.appendChild(kd);
    }
    kc.appendChild(keys);
    inner.appendChild(kc);
    grid = el('div', 'pr-grid');
    Object.assign(grid.style, { left: PR.KEYW + 'px', top: PR.RULER + 'px', width: row.len * zx() + 'px', height: nKeys * RH + 'px' });
    const octave = 12 * RH;
    // rows: black-key shading, an octave line at every C; columns: step / beat / bar lines
    const blackRows = [];
    for (let k = PR.KMAX; k > PR.KMAX - 12; k--) if (isBlack(k)) { const y = (PR.KMAX - k) * RH; blackRows.push(`transparent ${y}px, rgba(0,0,0,.22) ${y}px, rgba(0,0,0,.22) ${y + RH}px, transparent ${y + RH}px`); }
    const cOff = ((PR.KMAX - 60) % 12 + 1) * RH; // bottom edge of C rows
    grid.style.backgroundImage = [
      `linear-gradient(90deg, rgba(255,255,255,.16) 1px, transparent 1px)`,
      `linear-gradient(90deg, rgba(255,255,255,.08) 1px, transparent 1px)`,
      `linear-gradient(90deg, rgba(255,255,255,.035) 1px, transparent 1px)`,
      `linear-gradient(180deg, transparent ${octave - 1}px, rgba(255,255,255,.12) ${octave - 1}px)`,
      `linear-gradient(180deg, ${blackRows.join(', ')})`,
    ].join(',');
    grid.style.backgroundSize = `${16 * zx()}px 100%, ${4 * zx()}px 100%, ${zx()}px 100%, 100% ${octave}px, 100% ${octave}px`;
    grid.style.backgroundPosition = `0 0, 0 0, 0 0, 0 ${cOff}px, 0 0`;
    ghosts = el('div', 'pr-ghosts'); grid.appendChild(ghosts);
    ph = el('div', 'pr-ph'); ph.style.display = 'none'; grid.appendChild(ph);
    inner.appendChild(grid);
    scroll.appendChild(inner);
    main.appendChild(scroll);
    // velocity lane
    const vel = el('div', 'pr-vel');
    vel.appendChild(el('div', 'pr-vlabel', 'VEL'));
    velScroll = el('div', 'pr-vscroll');
    velInner = el('div', 'pr-vinner'); velInner.style.width = (row.len * zx() + 40) + 'px';
    velScroll.appendChild(velInner); vel.appendChild(velScroll);
    main.appendChild(vel);
    emptyEl = el('div', 'pr-empty', 'No notes yet. <b>Click</b> in the grid to draw one · <b>right-click</b> deletes · <b>Ctrl+drag</b> selects · play your MIDI keyboard with <b>REC</b> on to record · <kbd>F1</kbd> every key');
    main.appendChild(emptyEl);
    body.appendChild(main);
    scroll.onscroll = () => { velScroll.scrollLeft = scroll.scrollLeft; };
    scroll.addEventListener('scroll', () => { if (Math.abs(scroll.scrollLeft - expectLeft) > 2) { followPause = performance.now(); expectLeft = scroll.scrollLeft; } });
    scroll.scrollLeft = sl; expectLeft = scroll.scrollLeft;
    if (stp === null || drawnFor !== ch.id) {
      const ks = row.notes.map(n => n.k), mid = ks.length ? (Math.min(...ks) + Math.max(...ks)) / 2 : 60;
      scroll.scrollTop = Math.max(0, PR.RULER + yOf(mid) - scroll.clientHeight / 2);
    } else scroll.scrollTop = stp;
    drawnFor = ch.id;
    drawNotes();
    drawGhosts();
    bindGrid();
  };
  // faint notes of the other channels in this pattern (FL's ghost notes)
  const drawGhosts = () => {
    if (!ghosts) return;
    ghosts.innerHTML = '';
    const ch = chan(), row = rowOf(ch);
    if (ast.ghost === false || !row.piano) return;
    const pat = curPat();
    for (const oc of P().channels) {
      if (oc.id === ch.id) continue;
      const orow = pat.rows[oc.id];
      if (!orow || !orow.piano || !orow.notes || !orow.notes.length) continue;
      for (let rep = 0; rep * orow.len < row.len; rep++) {
        for (const n of orow.notes) {
          const s0 = n.s + rep * orow.len;
          if (s0 >= row.len || n.k > PR.KMAX || n.k < PR.KMIN) continue;
          const g = el('div', 'pg');
          Object.assign(g.style, { left: s0 * zx() + 'px', top: yOf(n.k) + 'px', width: Math.max(3, n.l * zx() - 1) + 'px', height: RH - 1 + 'px' });
          g.style.setProperty('--c', oc.color);
          ghosts.appendChild(g);
        }
      }
    }
  };
  // Home: every note · Numpad .: the selection
  const fit = list => {
    const ch = chan(), row = rowOf(ch);
    if (!scroll || !row.piano) return;
    const vw = scroll.clientWidth - PR.KEYW - 16, vh = scroll.clientHeight - PR.RULER - 8;
    let s0 = 0, s1 = row.len, k0 = 54, k1 = 66;
    if (list.length) {
      k0 = Math.min(...list.map(n => n.k)); k1 = Math.max(...list.map(n => n.k));
      if (list !== row.notes) { s0 = Math.min(...list.map(n => n.s)); s1 = Math.max(...list.map(n => n.s + n.l)); }
    }
    ast.zx = Math.max(6, Math.min(80, vw / Math.max(1, s1 - s0)));
    ast.rh = Math.max(7, Math.min(30, Math.floor(vh / (k1 - k0 + 3))));
    buildBody();
    scroll.scrollLeft = Math.max(0, s0 * zx() - 8); expectLeft = scroll.scrollLeft;
    scroll.scrollTop = Math.max(0, yOf(Math.min(PR.KMAX, k1 + 1)));
    followPause = performance.now();
  };
  const follow = x => {
    const mode = Settings.get('transport').follow;
    if (mode === 'off' || !scroll || App.panning || performance.now() - followPause < 2500) return;
    const vw = scroll.clientWidth - PR.KEYW, left = scroll.scrollLeft;
    let want = null;
    if (mode === 'page') { if (x < left || x > left + vw - 30) want = x - 30; }
    else want = x - vw * 0.3;
    if (want === null) return;
    want = Math.max(0, Math.round(want));
    if (Math.abs(want - left) < 1) return;
    scroll.scrollLeft = want; expectLeft = scroll.scrollLeft;
  };

  const drawNotes = () => {
    if (!grid) return;
    const ch = chan(), row = rowOf(ch);
    if (!row.piano) return;
    for (const n of [...chosen]) if (!row.notes.includes(n)) chosen.delete(n);
    grid.querySelectorAll('.pn').forEach(n => n.remove());
    velInner.innerHTML = '';
    if (emptyEl) emptyEl.style.display = row.notes.length ? 'none' : '';
    row.notes.forEach((n, i) => {
      const d = el('div', 'pn' + (chosen.has(n) ? ' chosen' : '') + (n.s >= row.len ? ' out' : ''));
      d.dataset.i = i;
      Object.assign(d.style, { left: n.s * zx() + 'px', top: yOf(n.k) + 'px', width: Math.max(3, n.l * zx() - 1) + 'px', height: RH - 1 + 'px' });
      d.style.setProperty('--c', ch.color);
      d.style.setProperty('--v', 0.4 + 0.6 * n.v);
      if (n.l * zx() > 26) d.textContent = keyName(n.k);
      grid.appendChild(d);
      const vb = el('div', 'pv' + (chosen.has(n) ? ' chosen' : ''));
      Object.assign(vb.style, { left: n.s * zx() + 'px', height: Math.round(n.v * (PR.VELH - 8)) + 'px' });
      vb.style.setProperty('--c', ch.color);
      velInner.appendChild(vb);
    });
  };

  const bindGrid = () => {
    const ch = chan(), row = rowOf(ch);
    const at = e => { const r = grid.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    const noteAt = el2 => { const d = el2 && el2.closest && el2.closest('.pn'); return d ? row.notes[+d.dataset.i] : null; };
    grid.oncontextmenu = e => e.preventDefault();
    grid.onpointerleave = () => { hoverStep = null; };
    // Ctrl+wheel: zoom at the mouse · Alt+wheel: note height
    scroll.onwheel = e => {
      if (!e.ctrlKey && !e.altKey) return;
      e.preventDefault();
      const r = scroll.getBoundingClientRect(), d = e.deltaY || e.deltaX;
      if (e.ctrlKey) {
        const mx = Math.max(PR.KEYW, e.clientX - r.left), at = (scroll.scrollLeft + mx - PR.KEYW) / zx();
        ast.zx = Math.max(6, Math.min(80, ast.zx * (d < 0 ? 1.15 : 1 / 1.15)));
        buildBody();
        scroll.scrollLeft = Math.max(0, at * zx() + PR.KEYW - mx); expectLeft = scroll.scrollLeft;
      } else {
        const my = Math.max(PR.RULER, e.clientY - r.top), k = kOf(scroll.scrollTop + my - PR.RULER);
        ast.rh = Math.max(7, Math.min(30, Math.round(RH * (d < 0 ? 1.15 : 1 / 1.15))));
        buildBody();
        scroll.scrollTop = Math.max(0, PR.RULER + yOf(k) - my);
      }
    };
    grid.onpointermove = e => {
      hoverStep = at(e).x / zx();
      if (e.buttons) return;
      const d = e.target.closest('.pn');
      if (!d) { grid.style.cursor = 'crosshair'; return; }
      const n = row.notes[+d.dataset.i], rx = at(e).x - n.s * zx();
      grid.style.cursor = rx > n.l * zx() - 6 ? 'ew-resize' : 'move';
    };
    grid.onpointerdown = e => {
      e.preventDefault();
      App.focusEditor = 'pr';
      followPause = performance.now();
      const q = at(e), step = q.x / zx(), k = Math.max(PR.KMIN, Math.min(PR.KMAX, kOf(q.y)));
      let note = noteAt(e.target), dr = null;
      if (e.button === 2) {
        pushUndo();
        const kill = n => { row.notes.splice(row.notes.indexOf(n), 1); chosen.delete(n); drawNotes(); };
        if (note) kill(note);
        dr = { type: 'erase', kill };
      } else if (e.altKey) {
        // Alt: knife. Click a note to cut it at the (snapped) mouse position; drag up/down to cut every note the line crosses
        pushUndo();
        const x = snapR(step);
        knife = el('div', 'pr-knife'); knife.style.left = x * zx() + 'px'; grid.appendChild(knife);
        dr = { type: 'knife', x, y0: q.y };
        Object.assign(knife.style, { top: (yOf(k)) + 'px', height: RH + 'px' });
        if (note) { cutNotes([note], x); dr.done = true; }
      } else if (e.ctrlKey) {
        if (!e.shiftKey) chosen.clear();
        band = el('div', 'pr-band'); grid.appendChild(band);
        dr = { type: 'band', x0: q.x, y0: q.y, base: new Set(chosen) };
        drawNotes(); grid.appendChild(band);
      } else if (note) {
        pushUndo();
        const rx = q.x - note.s * zx();
        const type = rx > note.l * zx() - 6 ? 'resize' : 'move';
        const was = chosen.has(note);
        if (e.shiftKey) chosen.add(note);
        else if (!was) { chosen.clear(); chosen.add(note); }
        // Shift+drag: leave a copy behind (FL style); Shift+click without moving toggles the note in the selection
        dr = { type, s0: step, k0: k, lead: note, copy: e.shiftKey && type === 'move', toggleOff: e.shiftKey && was, orig: new Map([...chosen].map(n => [n, { s: n.s, l: n.l, k: n.k }])) };
        lastLen = note.l; lastVel = note.v;
        if (type === 'move') hearKey(ch, note.k, note.v);
        drawNotes();
      } else {
        pushUndo();
        const n = { s: snapF(step), l: lastLen, k, v: lastVel };
        row.notes.push(n);
        chosen.clear(); chosen.add(n);
        hearKey(ch, k, n.v);
        dr = { type: 'move', s0: step, k0: k, lead: n, orig: new Map([[n, { s: n.s, l: n.l, k: n.k }]]) };
        drawNotes();
      }
      let lastK = k;
      const move = ev => {
        const p = at(ev), s = p.x / zx(), kk = Math.max(PR.KMIN, Math.min(PR.KMAX, kOf(p.y)));
        if (dr.type === 'erase') { const t = document.elementFromPoint(ev.clientX, ev.clientY), n = noteAt(t); if (n) dr.kill(n); return; }
        if (dr.type === 'knife') {
          const ya = Math.min(dr.y0, p.y), yb = Math.max(dr.y0, p.y);
          const ka = kOf(yb), kb = kOf(ya);
          Object.assign(knife.style, { top: yOf(kb) + 'px', height: (kb - ka + 1) * RH + 'px' });
          dr.ka = ka; dr.kb = kb; dr.moved = true;
          return;
        }
        if (dr.type === 'band') {
          const x0 = Math.min(dr.x0, p.x), x1 = Math.max(dr.x0, p.x), y0 = Math.min(dr.y0, p.y), y1 = Math.max(dr.y0, p.y);
          Object.assign(band.style, { left: x0 + 'px', top: y0 + 'px', width: (x1 - x0) + 'px', height: (y1 - y0) + 'px' });
          chosen.clear(); dr.base.forEach(n => chosen.add(n));
          for (const n of row.notes) { const nx0 = n.s * zx(), nx1 = (n.s + n.l) * zx(), ny0 = yOf(n.k), ny1 = ny0 + RH; if (nx1 > x0 && nx0 < x1 && ny1 > y0 && ny0 < y1) chosen.add(n); }
          grid.querySelectorAll('.pn').forEach(d => d.classList.toggle('chosen', chosen.has(row.notes[+d.dataset.i])));
          return;
        }
        const ds = snapR(s - dr.s0), dk = kk - dr.k0;
        if (dr.copy && (ds || dk)) { dr.copy = false; dr.toggleOff = false; for (const [n, o] of dr.orig) row.notes.push(Object.assign({}, n, o)); }
        if (ds || dk) dr.toggleOff = false;
        for (const [n, o] of dr.orig) {
          if (dr.type === 'move') {
            n.s = Math.max(0, Math.min(row.len - ast.snap, o.s + ds));
            n.k = Math.max(PR.KMIN, Math.min(PR.KMAX, o.k + dk));
          } else {
            n.l = Math.max(ast.snap / 2, o.l + ds);
            if (ds !== 0 && o.l + ds < ast.snap) n.l = Math.max(0.125, snapR(o.l + (s - dr.s0)) || ast.snap / 2);
          }
        }
        if (dr.type === 'move' && dr.lead.k !== lastK) { lastK = dr.lead.k; hearKey(ch, dr.lead.k, dr.lead.v); }
        if (dr.type === 'resize') lastLen = dr.lead.l;
        drawNotes();
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        if (band) { band.remove(); band = null; }
        if (knife) {
          if (dr.moved && !dr.done) cutNotes(row.notes.filter(n => n.k >= dr.ka && n.k <= dr.kb), dr.x);
          knife.remove(); knife = null;
        }
        if (dr.toggleOff) { chosen.delete(dr.lead); drawNotes(); }
        changed('steps');
      };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    };
    // velocity lane: drag up/down over notes
    velScroll.onpointerdown = e => {
      e.preventDefault();
      App.focusEditor = 'pr';
      pushUndo();
      const set = ev => {
        const r = velInner.getBoundingClientRect(), x = ev.clientX - r.left, v = Math.max(0.05, Math.min(1, 1 - (ev.clientY - r.top - 4) / (PR.VELH - 8)));
        let hits = row.notes.filter(n => Math.abs(n.s * zx() - x) < 5);
        if (!hits.length) hits = row.notes.filter(n => x >= n.s * zx() && x < (n.s + n.l) * zx());
        if (chosen.size) hits = hits.filter(n => chosen.has(n)).concat(hits.some(n => chosen.has(n)) ? [] : hits.filter(n => !chosen.has(n)));
        hits.forEach(n => { n.v = Math.round(v * 100) / 100; });
        if (hits.length) lastVel = hits[0].v;
        drawNotes();
      };
      set(e);
      const up = () => { window.removeEventListener('pointermove', set); window.removeEventListener('pointerup', up); changed('steps'); };
      window.addEventListener('pointermove', set); window.addEventListener('pointerup', up);
    };
  };

  // cut notes at step x (each piece keeps pitch and velocity)
  const cutNotes = (list, x) => {
    const row = rowOf(chan());
    for (const n of list) {
      if (x <= n.s + 1e-6 || x >= n.s + n.l - 1e-6) continue;
      const b = Object.assign({}, n, { s: x, l: n.s + n.l - x });
      n.l = x - n.s;
      row.notes.push(b);
      if (chosen.has(n)) chosen.add(b);
    }
    drawNotes();
  };
  const clampK = k => Math.max(PR.KMIN, Math.min(PR.KMAX, k));
  const sel2 = () => [...chosen];
  // the keyboard shortcuts (shown in the ⋯ menu too)
  const KEYS = PR_KEYS;
  inst.KEYS = KEYS;
  inst.key = e => {
    const ch = chan(), row = ch && rowOf(ch);
    if (!row || !row.piano) return false;
    const k = e.key, K = k.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
    const done = (kind) => { changed(kind || 'steps'); return true; };
    const has = chosen.size > 0;
    if ((k === 'Delete' || k === 'Backspace') && has) { pushUndo(); row.notes = row.notes.filter(n => !chosen.has(n)); chosen.clear(); return done(); }
    if (ctrl && K === 'a') { row.notes.forEach(n => chosen.add(n)); drawNotes(); return true; }
    if (ctrl && K === 'i') { const inv = row.notes.filter(n => !chosen.has(n)); chosen.clear(); inv.forEach(n => chosen.add(n)); drawNotes(); return true; }
    if (k === 'Escape' && has) { chosen.clear(); drawNotes(); return true; }
    if ((ctrl && (K === 'c' || K === 'x')) && has) {
      const a = sel2(), s0 = Math.min(...a.map(n => n.s));
      clip = { notes: a.map(n => ({ s: n.s - s0, l: n.l, k: n.k, v: n.v })), s0, w: Math.max(...a.map(n => n.s + n.l)) - s0 };
      if (K === 'x') { pushUndo(); row.notes = row.notes.filter(n => !chosen.has(n)); chosen.clear(); return done(); }
      return true;
    }
    if (ctrl && K === 'v' && clip) {
      pushUndo();
      const at0 = hoverStep !== null ? snapF(hoverStep) : clip.s0 + Math.ceil(clip.w / 4) * 4;
      chosen.clear();
      for (const n of clip.notes) { const c = Object.assign({}, n, { s: at0 + n.s }); if (c.s < row.len) { row.notes.push(c); chosen.add(c); } }
      return done();
    }
    if (k === 'Home' && !ctrl) { fit(row.notes); return true; }
    if (e.code === 'NumpadDecimal') { fit(has ? sel2() : row.notes); return true; }
    if (!has) return false;
    if (ctrl && (K === 'b' || K === 'd')) {
      pushUndo();
      const a = sel2(), s0 = Math.min(...a.map(n => n.s)), w = Math.max(...a.map(n => n.s + n.l)) - s0;
      const off = Math.max(ast.snap, Math.ceil(w / ast.snap - 1e-6) * ast.snap);
      chosen.clear();
      for (const n of a) { const c = Object.assign({}, n, { s: n.s + off }); if (c.s < row.len) { row.notes.push(c); chosen.add(c); } }
      return done();
    }
    if (ctrl && K === 'l') { pushUndo(); const a = sel2().sort((x, y) => x.s - y.s); a.forEach(n => { const nx = a.find(o => o.s > n.s + 1e-6); n.l = Math.max(0.25, (nx ? nx.s : row.len) - n.s); }); return done(); }
    if (K === 'q' && !ctrl && !e.altKey) { pushUndo(); chosen.forEach(n => { n.s = Math.min(row.len - ast.snap, snapR(n.s)); }); return done(); }
    if (k === 'ArrowUp' || k === 'ArrowDown') {
      const up = k === 'ArrowUp' ? 1 : -1;
      pushUndo();
      if (e.altKey) { chosen.forEach(n => { n.v = Math.max(0.05, Math.min(1, Math.round((n.v + 0.1 * up) * 100) / 100)); }); lastVel = sel2()[0].v; return done(); }
      if (e.shiftKey) {
        // duplicate an octave up/down; the copies become the selection, so pressing again stacks another octave
        const a = sel2(); chosen.clear();
        for (const n of a) { const c = Object.assign({}, n, { k: clampK(n.k + 12 * up) }); if (c.k !== n.k) { row.notes.push(c); chosen.add(c); } }
      } else chosen.forEach(n => { n.k = clampK(n.k + up * (ctrl ? 12 : 1)); });
      const f = sel2()[0]; if (f) hearKey(ch, f.k, f.v);
      return done();
    }
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const d = k === 'ArrowRight' ? 1 : -1;
      pushUndo();
      if (e.shiftKey) chosen.forEach(n => { n.l = Math.max(ast.snap / 2, n.l + d * ast.snap); });
      else { const by = ctrl ? 16 : ast.snap; chosen.forEach(n => { n.s = Math.max(0, Math.min(row.len - ast.snap, n.s + d * by)); }); }
      return done();
    }
    return false;
  };

  inst.render = kind => {
    if (kind === 'layout' || kind === 'transport' || kind === 'mode' || kind === 'tool' || kind === 'playlist') return;
    if (kind === 'values') { paintVstState(); return; }
    if (kind === 'steps') { if (grid && grid.isConnected) { drawNotes(); drawGhosts(); paintVstState(); return; } }
    buildHead(); buildBody();
  };
  inst.frame = s => {
    if (!ph || s === undefined) return;
    const ch = chan(), it = s && s.list.find(x => x.pid === curPat().id);
    if (!it || !ch) { ph.style.display = 'none'; return; }
    const x = (it.local % rowOf(ch).len) * zx();
    ph.style.display = ''; ph.style.left = x + 'px';
    follow(x);
  };
  return inst;
}
