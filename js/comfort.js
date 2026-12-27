// Riffinery - comfort: the status bar, the key sheet (F1), slider comfort, middle-mouse panning,
// the project name with its unsaved dot, Ctrl+S, automatic backups, undo toasts and the metronome switch.
'use strict';

// ---------- small shared helpers ----------
const escHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// a toast with an Undo button; it only undoes when nothing else changed after it
function undoToast(msg) {
  const depth = undoStack.length;
  toast(msg, 7000, { label: 'Undo', cls: 'undo', fn: () => { if (undoStack.length === depth) undo(); else toast('Other changes came after that: press Ctrl+Z to step back.'); } });
}
// the metronome follows the settings (and the REC button when "only while recording" is on)
function syncMetro() {
  const e = App.engine;
  const T = Settings.get('transport');
  if (e) { e.metroVol = +T.metroVol; e.metroOn = !!T.metro && (!T.metroRec || !!Midi.st.rec); }
  for (const b of document.querySelectorAll('.metrobtn')) b.classList.toggle('on', !!T.metro);
}
// song step -> "bar.beat.step" (all counted from 1)
function barLabel(s, short) {
  s = Math.max(0, Math.floor(s));
  const bar = Math.floor(s / 16) + 1, beat = Math.floor((s % 16) / 4) + 1, st = s % 4 + 1;
  return short ? bar + '.' + beat : bar + '.' + beat + '.' + st;
}
function timeLabel(sec, tenth) {
  sec = Math.max(0, sec);
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return m + ':' + (tenth ? s.toFixed(1).padStart(4, '0') : String(Math.floor(s)).padStart(2, '0'));
}

// ======================================================================
// status bar: what the mouse and keys do where you point (Blender style)
// ======================================================================
const Hints = (() => {
  const P2 = s => s; // readability: hints use [Key] for keys and mouse actions
  const RULES = [
    ['.cheat', ''],
    ['input[type=range]', el => '[Drag] change · [Shift]+drag fine · [Wheel] nudge (Shift: fine) · [Double-click] reset · [Right-click] type a value' + (el.dataset.auto ? ' / automate' : '')],
    ['.pl-pick .pk-item', '[Click] draw with this pattern · [Drag] onto a track · [Double-click] rename · [Ctrl+D] clone · [Right-click] colour, delete…'],
    ['.pl-pick', '[Click] a pattern to draw with it · [Drag] one onto a track · [Right-click] a pattern for more'],
    ['.pl-mark', '[Click] jump here · [Double-click] rename · [Right-click] rename / delete'],
    ['.pl-ruler', '[Click] set the song position · [Right-click] add a marker or jump to one · [1]-[9] jump to markers (mouse over the playlist)'],
    ['.pl-clips .clip .fh', '[Drag] fade in / fade out'],
    ['.pl-clips .clip', '[Drag] move · [Ctrl]+drag clone · [edges] stretch · [Alt]+click cut · [Right-click] delete · [Double-click] edit · [S] split at the playhead · [G] glue · [Ctrl+D] duplicate',
      { ctrl: '[Ctrl]+drag: leave a copy behind', alt: '[Alt]+click: cut here · [Alt]+right-click: rename / colour the pattern', shift: '[Shift]+click: add to the selection' }],
    ['.pl-clips', () => (App.plTool === 'draw' ? '[Click] draw the picked pattern' : '[Drag] box select') + ' · [Right-drag] erase · [Middle-drag] pan · [Ctrl]+wheel zoom · [Alt]+wheel track height · [Home] whole song · [F1] all keys',
      { ctrl: '[Ctrl]+wheel: zoom at the mouse', alt: '[Alt]+wheel: taller / lower tracks' }],
    ['.au-row svg', '[Click] / [drag] draw · [drag a point] move it · [Right-drag] erase · [Shift]+drag fine'],
    ['.au-th', 'Automation lane: [R] read it · [W] write while playing · [✕] remove'],
    ['.pl-th', '[Click] select · [Double-click] / [F2] rename · [Right-click] track menu'],
    ['.pr-grid .pn', '[Drag] move · [right edge] resize · [Shift]+drag copy · [Shift]+click select · [Right-click] delete · [Alt]+click cut · [Ctrl+D] duplicate'],
    ['.pr-grid', '[Click] draw a note · [Right-drag] delete · [Ctrl]+drag select · [Alt]+click cut · [Ctrl]+wheel zoom · [Alt]+wheel note height · [Home] fit · [F1] all keys',
      { ctrl: '[Ctrl]+drag: box select · [Ctrl]+wheel: zoom', alt: '[Alt]+click: cut a note · [Alt]+drag up/down: cut every note it crosses · [Alt]+wheel: note height', shift: '[Shift]+drag: copy notes · [Shift]+click: add to the selection' }],
    ['.pr-keys2', '[Click] hear that key'],
    ['.pr-vel', '[Drag] up / down over notes to set their velocity'],
    ['.lanerow .cell', '[Click] / [drag] paint the effect · [Right-click] erase · [2] intensity mode'],
    ['.cell', '[Click] / [drag] paint · [Right-click] erase · [1]-[6] edit mode (steps, velocity, pan, chance, ratchet, nudge) · [H] hear'],
    ['.track .head .name', '[Click] select + hear · [Right-click] change the sound · [F2] rename · [Ctrl+D] duplicate · drop an audio file here'],
    ['.track', '[Ctrl+C] / [Ctrl+V] copy the selected channel\u2019s row into another pattern (nothing selected: the whole pattern) · [Ctrl+D] duplicate the channel'],
    ['.lbi', '[Click] preview · [Double-click] / [Enter] load into the selected channel · [Drag] onto a channel or the playlist'],
    ['.ahead', '[Wheel] scroll this header · [Ctrl+Space] maximize the panel'],
  ];
  const GENERIC = '[Space] play · [F1] every key · [Ctrl+S] save · [Ctrl+Z] undo · [Middle-drag] pan · [F2] rename';
  let bar, hintEl, msgEl, target = null, raf = 0, msgT = 0;
  const mods = { ctrl: false, alt: false, shift: false };
  const fmt = s => s.replace(/\[([^\]]+)\]/g, '<kbd>$1</kbd>');
  function compute() {
    raf = 0;
    if (!hintEl) return;
    let text = '';
    const t = target;
    if (t && t.closest) {
      for (const [sel, base, alt] of RULES) {
        const hit = t.closest(sel);
        if (!hit) continue;
        text = typeof base === 'function' ? base(hit) : base;
        if (alt) { if (mods.ctrl && alt.ctrl) text = alt.ctrl; else if (mods.alt && alt.alt) text = alt.alt; else if (mods.shift && alt.shift) text = alt.shift; }
        if (!text && sel === '.cheat') text = '[Esc] / [F1] close · [Print] for a paper copy';
        break;
      }
      if (!text) { const ti = t.closest('[title]'); if (ti && ti.title) text = escHtml(ti.title.split('\n')[0]); }
    }
    if (!text) text = GENERIC;
    if (text !== hintEl._t) { hintEl._t = text; hintEl.innerHTML = fmt(text); }
  }
  const later = () => { if (!raf) raf = requestAnimationFrame(compute); };
  function boot() {
    bar = document.getElementById('statusbar');
    hintEl = bar.querySelector('.sb-hint'); msgEl = bar.querySelector('.sb-msg');
    window.addEventListener('pointermove', e => { target = e.target; mods.ctrl = e.ctrlKey; mods.alt = e.altKey; mods.shift = e.shiftKey; later(); }, { passive: true });
    window.addEventListener('pointerdown', e => { target = e.target; }, true);
    const kmod = e => { const c = mods.ctrl, a = mods.alt, s = mods.shift; mods.ctrl = e.ctrlKey; mods.alt = e.altKey; mods.shift = e.shiftKey; if (c !== mods.ctrl || a !== mods.alt || s !== mods.shift) later(); };
    window.addEventListener('keydown', kmod, true); window.addEventListener('keyup', kmod, true);
    window.addEventListener('blur', () => { mods.ctrl = mods.alt = mods.shift = false; later(); });
    apply();
    idle();
    later();
  }
  function idle() { if (msgEl) { msgEl.classList.remove('flash'); msgEl.innerHTML = fmt('[F1] keys'); } }
  // a short message on the right side of the status bar
  function say(msg, ms) {
    if (!msgEl) return;
    msgEl.textContent = msg; msgEl.classList.remove('flash'); void msgEl.offsetWidth; msgEl.classList.add('flash');
    clearTimeout(msgT); msgT = setTimeout(idle, ms || 4000);
    if (!document.body.classList.contains('sbar')) toast(msg, ms || 3000);
  }
  function apply() {
    document.body.classList.toggle('sbar', !!Settings.get('ui').hints);
    if (App.screen) App.screen.layout();
  }
  return { boot, say, apply, target: () => target, refresh: later };
})();

// ======================================================================
// key sheet: F1 (or hold ?) shows every key for the panel under the mouse
// ======================================================================
const KEYMAP = {
  global: ['Everywhere', [
    ['Space', 'play / stop'], ['Ctrl+Z · Ctrl+Y', 'undo · redo'], ['Ctrl+S', 'save (Ctrl+Shift+S: save as…)'], ['Ctrl+O', 'projects: open, rename, copy, delete'],
    ['F1 · hold ?', 'this key sheet'], ['F2', 'rename what is under the mouse (or the selected channel)'], ['Ctrl+D', 'duplicate: notes, clips, the channel, the effect lane'],
    ['Ctrl+Space', 'maximize the panel under the mouse'], ['Middle-drag', 'pan any panel'], ['Shift+wheel', 'scroll sideways'],
    ['T', 'tap tempo'], ['H', 'hear the selected channel'], ['Esc', 'close menus · select nothing'],
    ['Wheel on a slider', 'nudge it (rest the mouse first; Shift: fine)'], ['Shift+drag a slider', 'fine control'], ['Double-click a slider', 'reset it'], ['Right-click a slider', 'type a value · automate'],
    ['Keys go to the panel under the mouse', 'like Blender: point, then press'],
  ]],
  rack: ['Channel Rack', [
    ['1 – 6', 'edit mode: steps, velocity, pan, chance, ratchet, nudge'], ['Click / drag', 'paint steps (velocity etc. in the other modes)'], ['Right-click / drag', 'erase steps'],
    ['Click a name', 'select + hear the channel'], ['Right-click a name', 'change the sound'], ['F2', 'rename the channel under the mouse'],
    ['Ctrl+D', 'duplicate the channel (or the selected effect lane)'], ['Ctrl+C · Ctrl+V', 'copy the selected channel\u2019s row into another pattern; nothing selected: the whole pattern'],
    ['H', 'hear the selected channel'], ['Drop an audio file', 'on a channel: new sound · on empty space: new channel'],
  ]],
  master: ['Master FX', [['Click / drag', 'paint effect steps'], ['Right-click / drag', 'erase'], ['Ctrl+D', 'duplicate the selected lane'], ['⚙ on a lane', 'its settings in Properties']]],
  playlist: ['Playlist', [
    ['P · B', 'draw tool · select tool'], ['Click', 'draw the picked pattern (instrument track: repeat its part)'], ['Drag a clip', 'move · edges stretch · top corners fade'],
    ['Ctrl+drag', 'clone clips'], ['Alt+click', 'cut a clip at the mouse'], ['Right-click / drag', 'delete clips'], ['Double-click', 'edit the pattern (on the name strip: rename)'],
    ['S', 'split at the playhead (selected clips, else the selected track, else every track)'], ['G', 'glue touching clips of the same pattern'],
    ['Ctrl+D', 'duplicate the selected clips after themselves'], ['Ctrl+A', 'select every clip'], ['Delete', 'delete the selected clips'],
    ['Home', 'show the whole song'], ['Numpad .', 'zoom to the selected clips'], ['Ctrl+wheel · Alt+wheel', 'zoom at the mouse · track height'],
    ['1 – 9', 'jump to marker 1–9'], ['M', 'add a marker at the playhead'], ['Right-click the ruler', 'add markers, jump to them'],
    ['Pattern list (left)', 'click: draw with it · drag onto a track · right-click: more'], ['F2', 'rename the track, clip or pattern under the mouse'],
  ]],
  pianoroll: ['Piano Roll', null], // filled from PR_KEYS
  library: ['Library', [['Click', 'preview'], ['Double-click · Enter', 'load into the selected channel'], ['↑ ↓', 'move through the list'], ['Drag', 'onto a channel, empty rack space or the playlist'], ['☆', 'keep it in Favourites']]],
};
const KeySheet = (() => {
  let ov = null, mode = null, shown = 'global';
  const typeUnder = () => { const n = App.screen && App.screen.nodes.get(App.screen.hover); return n && KEYMAP[n.type] ? n.type : 'global'; };
  const list = t => t === 'pianoroll' ? (typeof PR_KEYS !== 'undefined' ? PR_KEYS : []) : KEYMAP[t][1];
  function table(t) {
    const box = el('div', 'cheat-col');
    box.appendChild(el('h4', '', KEYMAP[t][0]));
    const tb = el('table');
    for (const [k, d] of list(t)) { const tr = el('tr'); const a = el('td', 'ck'); a.textContent = k; const b = el('td'); b.textContent = d; tr.appendChild(a); tr.appendChild(b); tb.appendChild(tr); }
    box.appendChild(tb);
    return box;
  }
  function paint() {
    const cols = ov.querySelector('.cheat-cols'); cols.innerHTML = '';
    if (shown !== 'global') cols.appendChild(table(shown));
    cols.appendChild(table('global'));
    ov.querySelectorAll('.cheat-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === shown));
  }
  function open(how) {
    if (ov) { if (how === 'toggle') close(); return; }
    mode = how; shown = typeUnder();
    ov = el('div', 'cheat');
    const box = el('div', 'cheat-box');
    const top = el('div', 'cheat-top');
    top.appendChild(el('b', '', 'Keys & mouse'));
    const tabs = el('div', 'cheat-tabs seg');
    for (const t of ['rack', 'playlist', 'pianoroll', 'master', 'library', 'global']) { const b = el('button', '', KEYMAP[t][0]); b.dataset.t = t; b.onclick = () => { shown = t; mode = 'toggle'; paint(); }; tabs.appendChild(b); }
    top.appendChild(tabs);
    top.appendChild(btn('Print', 'Print this sheet', () => { mode = 'toggle'; document.body.classList.add('printing'); window.print(); setTimeout(() => document.body.classList.remove('printing'), 500); }));
    top.appendChild(btn('✕', 'Close (Esc or F1)', close, 'ib'));
    box.appendChild(top);
    box.appendChild(el('div', 'cheat-cols'));
    box.appendChild(el('div', 'note', 'Keys go to the panel under the mouse. Hold <kbd>?</kbd> for a quick look, or press <kbd>F1</kbd> to keep this open.'));
    ov.appendChild(box);
    ov.onpointerdown = e => { if (e.target === ov) close(); };
    box.onpointerdown = () => { mode = 'toggle'; };
    document.body.appendChild(ov);
    paint();
  }
  function close() { if (ov) { ov.remove(); ov = null; } mode = null; }
  // keys while the sheet is open (returns true when used)
  function key(e) {
    if (!ov) return false;
    if (e.key === 'Escape' || e.key === 'F1') { e.preventDefault(); close(); return true; }
    return false;
  }
  function keyUp(e) { if (ov && mode === 'hold' && (e.key === '?' || e.key === '/' || e.key === 'Shift')) close(); }
  return { open, close, key, keyUp, isOpen: () => !!ov };
})();

// ======================================================================
// sliders: wheel, Shift+drag fine, double-click reset, right-click "Type a value…", a value bubble
// ======================================================================
const Sliders = (() => {
  let bubble = null, bubT = 0, enterEl = null, enterT = 0, scrollT = 0, wheelEl = null, wheelT = 0, acc = 0, fineDrag = null;
  const isR = t => t && t.matches && t.matches('input[type=range]') && !t.disabled;
  const lim = inp => { const min = inp.min === '' ? 0 : +inp.min, max = inp.max === '' ? 100 : +inp.max; return { min, max, range: (max - min) || 1, step: inp.step === 'any' ? 0 : (+inp.step || 1) }; };
  function show(inp, v) {
    if (inp._fmt) return inp._fmt(v);
    const st = lim(inp).step;
    return (+v).toFixed(st >= 1 || !st ? (st ? 0 : 2) : st >= 0.1 ? 1 : st >= 0.01 ? 2 : 3);
  }
  function defOf(inp) {
    if (inp.dataset.def !== undefined && inp.dataset.def !== '') return +inp.dataset.def;
    const L = lim(inp);
    return L.min === -L.max ? 0 : null;
  }
  function bub(inp) {
    if (!bubble) { bubble = el('div', 'valbub'); document.body.appendChild(bubble); }
    const r = inp.getBoundingClientRect(), L = lim(inp), f = (+inp.value - L.min) / L.range;
    bubble.textContent = show(inp, +inp.value);
    bubble.style.left = (r.left + 7 + f * Math.max(0, r.width - 14)) + 'px';
    bubble.style.top = r.top + 'px';
    bubble.style.display = '';
    clearTimeout(bubT); bubT = setTimeout(() => { bubble.style.display = 'none'; }, 900);
  }
  // the start of a change: the slider's own pointerdown handler saves the undo step
  const begin = inp => { if (typeof inp.onpointerdown === 'function') { try { inp.onpointerdown.call(inp, new PointerEvent('pointerdown')); } catch (e) { /* ignore */ } } };
  function set(inp, v) {
    const L = lim(inp);
    v = Math.max(L.min, Math.min(L.max, v));
    if (L.step) v = Math.round((v - L.min) / L.step) * L.step + L.min;
    const before = inp.value;
    inp.value = v;
    if (inp.value !== before) { inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); }
    bub(inp);
  }
  async function typeValue(inp) {
    const L = lim(inp);
    const raw = await askText('Type a value (' + show(inp, L.min) + ' to ' + show(inp, L.max) + ')', show(inp, +inp.value));
    if (raw === null) return;
    let v = inp._parse ? inp._parse(raw) : parseFloat(String(raw).replace(',', '.'));
    if (!inp._parse && /%\s*$/.test(show(inp, L.max)) && L.max <= 2) v = parseFloat(raw) / 100;
    if (!isFinite(v)) { toast('Not a number: ' + raw); return; }
    begin(inp); set(inp, v);
  }
  function menuItems(m, inp) {
    Menu.item(m, 'Type a value… <span class="note">now ' + escHtml(show(inp, +inp.value)) + '</span>', () => typeValue(inp));
    const d = defOf(inp);
    if (d !== null) Menu.item(m, 'Reset to ' + escHtml(show(inp, d)) + ' <span class="note">(double-click)</span>', () => { begin(inp); set(inp, d); });
  }
  function boot() {
    document.addEventListener('pointerover', e => { if (isR(e.target) && e.target !== enterEl) { enterEl = e.target; enterT = performance.now(); } }, true);
    window.addEventListener('wheel', e => {
      const inp = e.target;
      const now = performance.now();
      if (!isR(inp)) { scrollT = now; return; }
      const cont = wheelEl === inp && now - wheelT < 700;
      const rested = enterEl === inp && now - enterT > 250 && now - scrollT > 450;
      if (!Settings.get('ui').wheel || !(cont || rested)) { scrollT = now; return; }
      e.preventDefault();
      if (!cont) { begin(inp); acc = 0; }
      wheelEl = inp; wheelT = now;
      const d = e.deltaY || e.deltaX;
      acc += e.deltaMode === 1 ? d * 33 : d;
      if (Math.abs(acc) < 50) return;
      const n = Math.trunc(acc / 100) || Math.sign(acc);
      acc = 0;
      const L = lim(inp), fine = e.shiftKey;
      const by = Math.max(L.step || 0, L.range / (fine ? 500 : 50));
      set(inp, +inp.value - n * by);
    }, { passive: false, capture: true });
    // Shift+drag: a tenth of the speed
    window.addEventListener('pointerdown', e => {
      const inp = e.target;
      if (!isR(inp) || e.button !== 0 || !e.shiftKey) return;
      e.preventDefault();
      const r = inp.getBoundingClientRect(), L = lim(inp), x0 = e.clientX, v0 = +inp.value;
      fineDrag = inp;
      try { inp.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      const mv = ev => set(inp, v0 + (ev.clientX - x0) / Math.max(40, r.width) * L.range * 0.1);
      const up = () => { inp.removeEventListener('pointermove', mv); inp.removeEventListener('pointerup', up); inp.removeEventListener('lostpointercapture', up); fineDrag = null; };
      inp.addEventListener('pointermove', mv); inp.addEventListener('pointerup', up); inp.addEventListener('lostpointercapture', up);
    }, true);
    window.addEventListener('mousedown', e => { if (fineDrag && e.target === fineDrag) e.preventDefault(); }, true);
    window.addEventListener('input', e => { if (e.isTrusted && isR(e.target)) bub(e.target); }, true);
    window.addEventListener('dblclick', e => {
      const inp = e.target;
      if (!isR(inp) || typeof inp.ondblclick === 'function') return;
      const d = defOf(inp);
      if (d === null) return;
      begin(inp); set(inp, d);
    }, true);
    // automatable sliders get these items in their own Automate menu (see Auto.bind)
    window.addEventListener('contextmenu', e => {
      const inp = e.target;
      if (!isR(inp) || inp.dataset.auto) return;
      e.preventDefault(); e.stopPropagation();
      Menu.open({ x: e.clientX, y: e.clientY }, m => menuItems(m, inp));
    }, true);
  }
  // ready-made formats for the common slider kinds
  const pct = inp => { inp._fmt = x => Math.round(x * 100) + '%'; inp._parse = s => parseFloat(String(s).replace(',', '.')) / 100; return inp; };
  const pan = inp => {
    inp._fmt = x => Math.abs(x) < 0.005 ? 'C' : (x < 0 ? 'L ' : 'R ') + Math.round(Math.abs(x) * 100);
    inp._parse = s => { s = String(s).trim().toLowerCase(); if (s === 'c' || s === 'center' || s === 'centre') return 0; const n = parseFloat(s.replace(/^[lr]\s*/, '').replace(',', '.')); if (!isFinite(n)) return NaN; const v = Math.abs(n) > 1 ? n / 100 : n; return s[0] === 'l' ? -Math.abs(v) : s[0] === 'r' ? Math.abs(v) : v; };
    return inp;
  };
  return { boot, menuItems, typeValue, pct, pan, show };
})();

// ======================================================================
// middle mouse button: drag to pan any panel that scrolls
// ======================================================================
const Pan = (() => {
  const scrollable = n => {
    for (; n && n !== document.body; n = n.parentElement) {
      if (n.id === 'screen') return null;
      const cs = getComputedStyle(n);
      const x = /(auto|scroll)/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1;
      const y = /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1;
      if (x || y) return n;
    }
    return null;
  };
  function boot() {
    window.addEventListener('pointerdown', e => {
      if (e.button !== 1) return;
      if (!e.target.closest || !e.target.closest('#screen')) return;
      e.preventDefault(); e.stopPropagation();
      const sc = scrollable(e.target);
      if (!sc) return;
      const x0 = e.clientX, y0 = e.clientY, l0 = sc.scrollLeft, t0 = sc.scrollTop;
      document.body.classList.add('panning');
      App.panning = true;
      const mv = ev => { sc.scrollLeft = l0 - (ev.clientX - x0); sc.scrollTop = t0 - (ev.clientY - y0); App.userScrollT = performance.now(); };
      const up = () => { window.removeEventListener('pointermove', mv, true); window.removeEventListener('pointerup', up, true); document.body.classList.remove('panning'); App.panning = false; };
      window.addEventListener('pointermove', mv, true); window.addEventListener('pointerup', up, true);
    }, true);
    // no browser autoscroll circle / paste on middle click inside the app
    window.addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest && e.target.closest('#screen')) e.preventDefault(); }, true);
    window.addEventListener('auxclick', e => { if (e.button === 1 && e.target.closest && e.target.closest('#screen')) e.preventDefault(); }, true);
  }
  return { boot };
})();

// ======================================================================
// the project: name, unsaved dot, Ctrl+S, open, a warning before closing. With the app's server running,
// projects live in Riffinery/projects/ (js/projects.js); without it they are saved as files.
// ======================================================================
const ProjectFile = (() => {
  let handle = null, bootHash = null;
  let meta = {};
  try { meta = JSON.parse(localStorage.getItem('tibdaw.meta')) || {}; } catch (e) { meta = {}; }
  const saveMeta = () => { try { localStorage.setItem('tibdaw.meta', JSON.stringify(meta)); } catch (e) { /* full */ } };
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36) + '.' + s.length.toString(36); };
  // plugin states are big and stored apart: they do not count as changes here
  const norm = () => JSON.stringify(P(), (k, v) => (k === 'state' || k === 'stateRef') ? undefined : v);
  const name = () => (P() && P().name) || 'Untitled';
  const fileName = () => name().replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_') + '.riffinery.json';
  const disk = () => (typeof Disk !== 'undefined' && Disk.bound() ? Disk.st : null);
  // in the projects folder: only a failed save or a clash with another window counts as unsaved
  const dirty = () => { if (!P()) return false; const D = disk(); return D ? !!(D.error || D.conflict) : hash(norm()) !== meta.saved; };
  function title() {
    if (!P()) return;
    const d = dirty(), D = disk();
    document.title = (d ? '● ' : '') + name() + ' — Riffinery';
    const tip = D ? (D.conflict ? ' — another window changed it too: Ctrl+S keeps this version' : D.error ? ' — not saved to the projects folder: ' + D.error : ' — saved in the projects folder (' + D.cur.id + ')')
      : d ? ' — changed since it was last saved to a file (Ctrl+S saves)' : ' — saved';
    for (const n of document.querySelectorAll('.projname')) { n.querySelector('.pn-name').textContent = name(); n.classList.toggle('dirty', d); n.title = name() + tip + '. Click: project menu'; }
  }
  function markSaved() { meta.saved = hash(norm()); saveMeta(); title(); }
  function boot() {
    bootHash = hash(norm());
    title();
    window.addEventListener('beforeunload', e => {
      if (!Settings.get('ui').warnClose || !P()) return;
      const D = disk();
      if (D) { if (D.pending || D.busy || D.error || D.conflict) { e.preventDefault(); e.returnValue = ''; } return; }
      const h = hash(norm());
      if (h !== meta.saved && h !== bootHash) { e.preventDefault(); e.returnValue = ''; }
    });
  }
  const types = [{ description: 'Riffinery project', accept: { 'application/json': ['.json'] } }];
  const openTypes = [{ description: 'Riffinery project', accept: { 'application/json': ['.json'], 'application/zip': ['.riffproj', '.tibproj'] } }];
  // Ctrl+S: into the projects folder when the server runs, else to a file
  async function save(as) {
    if (typeof Disk !== 'undefined' && Disk.st.online) return Disk.saveCmd(as);
    return saveFile(as);
  }
  async function saveFile(as) {
    if (window.showSaveFilePicker) {
      try {
        if (!handle || as) {
          handle = await window.showSaveFilePicker({ suggestedName: fileName(), types });
          const n = handle.name.replace(/(\.(riffinery|tibbeat))?\.json$/i, '');
          if (n && !(typeof Disk !== 'undefined' && Disk.bound())) P().name = n.slice(0, 40);
        }
        const w = await handle.createWritable();
        await w.write(JSON.stringify(P(), null, 1)); await w.close();
        done(handle.name);
        return true;
      } catch (err) {
        if (err && err.name === 'AbortError') return false;
        console.warn('Saving to the file failed, downloading instead:', err);
        handle = null;
      }
    }
    if (as || !P().name) { const n = await askText('Save as: file name', name()); if (!n) return false; if (!(typeof Disk !== 'undefined' && Disk.bound())) P().name = n.slice(0, 40); }
    download(new Blob([JSON.stringify(P(), null, 1)], { type: 'application/json' }), fileName());
    done(fileName());
    return true;
  }
  function done(f) { if (!disk()) markSaved(); autosave(); Hints.say('Saved ' + f); }
  // Ctrl+O: the project browser when the server runs, else a file
  async function open() {
    if (typeof Disk !== 'undefined' && Disk.st.online) return ProjectBrowser.open();
    return openFile();
  }
  async function openFile() {
    if (window.showOpenFilePicker) {
      try { const [h] = await window.showOpenFilePicker({ types: openTypes }); const f = await h.getFile(); await load(f, /\.json$/i.test(f.name) ? h : null); return; } catch (err) { if (err && err.name === 'AbortError') return; console.warn(err); }
    }
    const inp = $('#projin');
    inp.onchange = async () => { const f = inp.files[0]; inp.value = ''; if (f) await load(f, null); };
    inp.click();
  }
  // a .json project file or a .riffproj bundle
  async function load(f, h) {
    try {
      const head = new Uint8Array(await f.slice(0, 2).arrayBuffer());
      let p;
      if (head[0] === 0x50 && head[1] === 0x4b) p = await Bundle.read(f);
      else { p = JSON.parse(await f.text()); if (p.tracks && !p.channels) p = migrate(p); }
      if (!p || !p.channels) throw new Error('this is not a Riffinery project');
      if (!p.name) p.name = f.name.replace(/(\.(riffinery|tibbeat))?\.json$/i, '').replace(/\.(riffproj|tibproj|zip)$/i, '').slice(0, 40);
      const online = typeof Disk !== 'undefined' && Disk.st.online;
      if (online) await Disk.flush().catch(() => {});
      await Backups.snap().catch(() => {});
      if (online) {
        handle = null;
        await Disk.adopt(p);
        toast('Opened “' + p.name + '”: it is now in your projects folder' + (Disk.st.cur ? ' as “' + Disk.st.cur.id + '”' : '') + '.', 6000);
        return;
      }
      pushUndo(); App.project = p; ensureRows(); App.sel = { kind: 'none' }; App.plSel.clear();
      handle = h; markSaved(); changed('all'); restoreSamples();
      undoToast('Opened ' + p.name);
    } catch (err) { alert('Could not open ' + f.name + ': ' + err.message); }
  }
  async function fresh(skipAsk) {
    const online = typeof Disk !== 'undefined' && Disk.st.online;
    if (!online && skipAsk !== true && dirty() && !(await askConfirm('Start a new project? The one you have now stays in Undo and in the backups.', 'New project'))) return;
    const prev = online && Disk.st.cur ? Disk.st.cur.id : null;
    if (online) await Disk.flush().catch(() => {});
    await Backups.snap().catch(() => {});
    if (online) { undoStack.length = 0; redoStack.length = 0; if (App.engine && App.engine.playing) togglePlay(); } else pushUndo();
    projectFromKit(Kits.names[0]);
    P().name = 'Untitled';
    ensureRows(); App.sel = { kind: 'none' }; App.plSel.clear(); App.songPos = 0;
    handle = null; meta.saved = null; saveMeta();
    if (online) Disk.unbind();
    changed('all');
    if (prev) toast('New project. “' + prev + '” stays in your projects (Ctrl+O).', 7000, { label: 'Go back', fn: () => Disk.open(prev).catch(e => alert(e.message)) });
    else undoToast('New project');
  }
  async function rename() {
    const n = await askText('Project name', name());
    if (!n) return;
    if (typeof Disk !== 'undefined' && Disk.bound()) { try { await Disk.rename(n); } catch (e) { alert('Could not rename: ' + e.message); } return; }
    P().name = n.slice(0, 40); autosave(); title();
  }
  function menu(anchor) {
    const on = typeof Disk !== 'undefined' && Disk.st.online;
    Menu.open(anchor, m => {
      Menu.head(m, escHtml(name()));
      Menu.item(m, on ? 'Save' : 'Save to a file', () => save(false), { key: 'Ctrl+S' });
      Menu.item(m, on ? 'Save a copy as…' : 'Save as…', () => save(true), { key: 'Ctrl+Shift+S' });
      if (on) Menu.item(m, 'Projects…', () => ProjectBrowser.open(), { key: 'Ctrl+O' });
      Menu.item(m, 'Open a file…', () => openFile(), on ? {} : { key: 'Ctrl+O' });
      Menu.item(m, 'Rename project…', () => rename(), { icon: ICONS.rename });
      Menu.sep(m);
      Menu.item(m, 'Export as one file (.riffproj)…', () => Bundle.exportCurrent());
      if (on) Menu.item(m, 'Save a .json copy (no audio)…', () => saveFile(true));
      Menu.item(m, 'Restore a backup…', () => Backups.dialog());
      Menu.item(m, 'New project…', () => fresh());
      Menu.item(m, 'Export WAV…', exportDialog);
      if (on && Disk.st.cur) { Menu.sep(m); Menu.item(m, 'Show its folder', () => Disk.reveal(Disk.st.cur.id)); }
    });
  }
  return { boot, save, saveFile, open, openFile, load, fresh, rename, menu, title, dirty, markSaved, hash, name };
})();

// ======================================================================
// automatic backups: every few minutes while something changed, the last 30 kept (in this browser)
// ======================================================================
const Backups = (() => {
  const MAX = 30;
  let timer = 0, last = null;
  const stamp = () => {
    for (const ch of P().channels) if (ch.vst && ch.vst.state && !ch.vst.stateRef && ch.sampleId) ch.vst.stateRef = 'vst:' + ch.sampleId;
    return JSON.stringify(P(), (k, v) => (k === 'state' && typeof v === 'string' && v.length > 256) ? undefined : v);
  };
  async function snap() {
    if (!P()) return false;
    const s = stamp(), h = ProjectFile.hash(s);
    if (h === last) return false;
    last = h;
    const t = Date.now(), p = P();
    await Store.putRaw({ id: 'bak:' + t, t, data: s, name: p.name || 'Untitled', info: `${p.patterns.length} patterns · ${p.channels.length} channels · ${p.playlist.clips.length} clips` });
    const ks = (await Store.keys('bak:')).sort();
    for (let i = 0; i < ks.length - MAX; i++) await Store.del(ks[i]);
    return true;
  }
  function start() {
    clearInterval(timer);
    const m = +Settings.get('ui').backupMin;
    if (m > 0) timer = setInterval(() => snap().catch(err => console.warn('Backup failed:', err)), m * 60000);
  }
  async function boot() {
    try { const ks = (await Store.keys('bak:')).sort(); if (ks.length) { const r = await Store.get(ks[ks.length - 1]); if (r && r.data) last = ProjectFile.hash(r.data); } } catch (e) { /* none yet */ }
    start();
    setTimeout(() => snap().catch(() => {}), 30000);
  }
  const when = t => {
    const d = new Date(t), now = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const ago = Math.round((Date.now() - t) / 60000);
    const rel = ago < 1 ? 'just now' : ago < 60 ? ago + ' min ago' : '';
    if (t >= day) return 'Today ' + hm + (rel ? ' · ' + rel : '');
    if (t >= day - 86400000) return 'Yesterday ' + hm;
    return d.toLocaleDateString() + ' ' + hm;
  };
  async function dialog() {
    const box = el('div', 'baklist');
    box.appendChild(el('div', 'note', 'Saved automatically in this browser every few minutes while you work (Settings → Interface). Restoring can be undone with Ctrl+Z.'));
    const ks = (await Store.keys('bak:').catch(() => [])).sort().reverse();
    if (!ks.length) box.appendChild(el('div', 'bakrow empty', 'No backups yet.'));
    const p0 = dialogBox('Restore a backup', box, 'Close');
    for (const k of ks) {
      const r = await Store.get(k).catch(() => null);
      if (!r || !r.data) continue;
      const row = el('div', 'bakrow');
      const tx = el('div', 'bk-tx'); const b1 = el('b'); b1.textContent = when(r.t); const b2 = el('span', 'note'); b2.textContent = r.name + ' · ' + (r.info || '');
      tx.appendChild(b1); tx.appendChild(b2); row.appendChild(tx);
      row.appendChild(btn('Restore', 'Go back to this version', async () => {
        const cancel = box.closest('.box') && box.closest('.box').querySelector('.btnrow button');
        if (cancel) cancel.click();
        await restore(r);
      }));
      box.appendChild(row);
    }
    return p0;
  }
  async function restore(r) {
    let p;
    try { p = JSON.parse(r.data); } catch (e) { alert('That backup is damaged.'); return; }
    await snap().catch(() => {});
    pushUndo();
    App.project = p; ensureRows(); App.sel = { kind: 'none' }; App.plSel.clear(); fixSel();
    changed('all'); restoreSamples();
    undoToast('Restored the backup from ' + when(r.t));
  }
  return { boot, snap, start, dialog };
})();

// ======================================================================
// keys that work everywhere (called first by the main key handler; true = used)
// ======================================================================
function comfortKey(e) {
  const k = e.key, K = k.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (k === 'F1') { e.preventDefault(); KeySheet.open('toggle'); return true; }
  if (k === '?' && !ctrl && !e.altKey) { e.preventDefault(); if (!e.repeat) KeySheet.open('hold'); return true; }
  if (ctrl && K === 's') { e.preventDefault(); ProjectFile.save(e.shiftKey); return true; }
  if (ctrl && K === 'o') { e.preventDefault(); ProjectFile.open(); return true; }
  if (k === 'F2') { e.preventDefault(); renameUnderMouse(); return true; }
  return false;
}
function renameChannel(ch, node) { inlineRename(node, ch.name, v => { pushUndo(); ch.name = v.slice(0, 24); changed('all'); }); }
// F2: rename what is under the mouse (Blender style), else the selected channel, else the pattern
function renameUnderMouse() {
  const t = Hints.target(), q = s => t && t.closest && t.closest(s);
  let n;
  if ((n = q('.pl-pick .pk-item'))) { const p = P().patterns.find(x => x.id === n.dataset.id); if (p) { renamePattern(p, n.querySelector('.pk-name') || n); return; } }
  if ((n = q('.pl-mark'))) { n.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); return; }
  if ((n = q('.pl-th'))) { const tn = n.querySelector('.pl-tn'); if (tn && tn.ondblclick) { tn.ondblclick(); return; } }
  if ((n = q('.pl-clips .clip'))) {
    const c = P().playlist.clips.find(x => x.id === n.dataset.id);
    if (c && c.sampleId) { inlineRename(n.querySelector('.clip-name'), c.name || 'Audio', v => { pushUndo(); c.name = v.slice(0, 32); changed('playlist'); }); return; }
    const p = c && P().patterns.find(x => x.id === c.pattern);
    if (p) { renamePattern(p, n.querySelector('.clip-name')); return; }
  }
  if ((n = q('.track[data-chan]'))) { const ch = findChan(n.dataset.chan); if (ch) { renameChannel(ch, n.querySelector('.head .name')); return; } }
  const sc = selectedChannel();
  if (sc) { const nb = document.querySelector(`.track[data-chan="${sc.id}"] .head .name`); if (nb) { renameChannel(sc, nb); return; } }
  const pb = document.querySelector('.patbtn');
  if (pb) renamePattern(curPat(), pb);
}
// Ctrl+D outside the piano roll and playlist: a pattern in the list, the selected effect lane, or a channel
function duplicateThing() {
  const t = Hints.target(), q = s => t && t.closest && t.closest(s);
  const pk = q('.pl-pick .pk-item');
  if (pk) { const p = P().patterns.find(x => x.id === pk.dataset.id); if (p) { P().curPattern = p.id; patClone(); Hints.say('Cloned ' + p.name); } return; }
  if (App.sel.kind === 'lane' && findLane(App.sel.id)) { dupLane(App.sel.id); return; }
  const tr = q('.track[data-chan]');
  const ch = (tr && findChan(tr.dataset.chan)) || selectedChannel();
  if (ch) { dupChannel(ch); Hints.say('Duplicated ' + ch.name); return; }
  Hints.say('Ctrl+D: point at a channel, select notes or clips, or pick an effect lane');
}
// Ctrl+C / Ctrl+V over the rack: the selected channel's row, or the whole pattern
function rackCopy() {
  const ch = selectedChannel(), pat = curPat();
  if (ch) { App.rackClip = { kind: 'row', row: JSON.parse(JSON.stringify(rowOf(ch))), name: ch.name, from: pat.name }; Hints.say('Copied ' + ch.name + ' (' + pat.name + '). Pick a pattern and press Ctrl+V'); }
  else { App.rackClip = { kind: 'pat', rows: JSON.parse(JSON.stringify(pat.rows)), master: JSON.parse(JSON.stringify(pat.master)), len: pat.len, name: pat.name }; Hints.say('Copied all of ' + pat.name + '. Pick another pattern and press Ctrl+V'); }
}
function rackPaste() {
  const c = App.rackClip, pat = curPat();
  if (!c) { Hints.say('Nothing copied yet: Ctrl+C over the rack copies the selected channel (or the whole pattern)'); return; }
  const fresh = r => { r = JSON.parse(JSON.stringify(r)); (r.lanes || []).forEach(l => { l.id = newId('L'); }); return r; };
  if (c.kind === 'row') {
    const ch = selectedChannel();
    if (!ch) { Hints.say('Select a channel to paste ' + c.name + '\u2019s row into'); return; }
    pushUndo(); pat.rows[ch.id] = fresh(c.row);
    fixSel(); changed('all'); undoToast('Pasted ' + c.name + ' into ' + ch.name + ' (' + pat.name + ')');
    return;
  }
  pushUndo();
  for (const [id, r] of Object.entries(c.rows)) if (findChan(id)) pat.rows[id] = fresh(r);
  pat.len = c.len; pat.master = fresh(c.master);
  ensureRows(); fixSel(); changed('all');
  undoToast('Pasted ' + c.name + ' into ' + pat.name);
}

function comfortBoot() {
  Hints.boot(); Sliders.boot(); Pan.boot(); ProjectFile.boot(); Backups.boot();
  window.addEventListener('keyup', e => KeySheet.keyUp(e));
  syncMetro();
}
