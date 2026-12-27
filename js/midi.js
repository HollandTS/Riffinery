// Riffinery - MIDI input. Three sources:
//  * Web MIDI (Chrome/Edge, after the browser asks permission)
//  * the VST bridge, which reads devices through Windows (works in browsers that block Web MIDI)
//  * the computer keyboard, played like a piano (toggle with the ⌨ button)
// Where the notes go (st.target):
//   'selected' the selected channel, pitched (FL style)    'mouse' the channel under the mouse (Blender style)
//   'pads'     every key its own channel (GM drum map)       'lock'  always one channel (st.lockId)
// With REC armed, notes are written into the current pattern of that channel (held length included).
'use strict';

const Midi = (() => {
  const GM = { 35: 'kick', 36: 'kick', 37: 'rim', 38: 'snare', 39: 'clap', 40: 'snare', 41: 'ltom', 42: 'chat', 43: 'ltom', 44: 'chat', 45: 'ltom', 46: 'ohat', 47: 'htom', 48: 'htom',
    49: 'crash', 50: 'htom', 51: 'ride', 52: 'crash', 53: 'ride', 54: 'shaker', 55: 'crash', 56: 'cowbell', 57: 'crash', 59: 'ride', 69: 'shaker', 70: 'shaker', 75: 'perc', 76: 'perc' };
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = n => NAMES[n % 12] + (Math.floor(n / 12) - 1);
  const ls = (k, d) => { try { const v = localStorage.getItem('tibdaw.midi.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const save = (k, v) => localStorage.setItem('tibdaw.midi.' + k, JSON.stringify(v));
  const st = {
    supported: !!navigator.requestMIDIAccess, access: null, error: '', inputs: [], active: '', // active: 'web' | 'bridge' | ''
    source: ls('source', 'auto'), disabled: new Set(ls('off', [])),
    target: ls('target', localStorage.getItem('tibdaw.midi.mode') === 'pads' ? 'pads' : 'selected'), lockId: ls('lock', ''),
    mode: 'chromatic', rec: false, log: [], held: new Map(),
    keys: { on: ls('keys', false), octave: ls('octave', 3), vel: ls('vel', 100) },
  };
  const listeners = new Set();
  const emit = () => listeners.forEach(f => f());
  let es = null;

  // ---------- sources ----------
  async function enable() {
    stop();
    st.error = '';
    if (st.source !== 'bridge') {
      if (st.supported) {
        try {
          st.access = await navigator.requestMIDIAccess({ sysex: false });
          st.access.onstatechange = refreshWeb;
          st.active = 'web';
          save('on', true);
          refreshWeb();
          return;
        } catch (e) { st.error = 'The browser blocked Web MIDI (' + e.message.replace(/\.$/, '') + ').'; }
      } else st.error = 'This browser has no Web MIDI.';
      if (st.source === 'web') { emit(); return; }
    }
    if (!Bridge.st.online) {
      st.error += (st.error ? ' ' : '') + 'Start the VST bridge (tools\\start_vst_bridge.bat) to use MIDI through Windows instead.';
      st.wantBridge = true; emit(); return;
    }
    startBridge();
  }
  function stop() {
    if (st.access) { for (const i of st.access.inputs.values()) i.onmidimessage = null; st.access = null; }
    if (es) { es.close(); es = null; }
    st.active = ''; st.inputs = [];
  }
  function refreshWeb() {
    if (!st.access) return;
    st.inputs = [...st.access.inputs.values()].map(i => ({ id: i.id, name: i.name, manufacturer: i.manufacturer, state: i.state }));
    for (const i of st.access.inputs.values()) i.onmidimessage = st.disabled.has(i.id) ? null : e => onData(e.data);
    emit();
  }
  function startBridge() {
    st.active = 'bridge'; st.wantBridge = false; st.error = '';
    save('on', true);
    es = new EventSource('http://127.0.0.1:5178/midi/events');
    es.onmessage = ev => {
      const d = JSON.parse(ev.data);
      if (d.devices) { st.inputs = d.devices.map((n, i) => ({ id: 'bridge:' + n, name: n, manufacturer: 'via Windows', state: 'connected', idx: i })); emit(); }
      if (d.m) { const inp = st.inputs[d.d]; if (!inp || !st.disabled.has(inp.id)) onData(d.m); }
    };
    es.onerror = () => { if (es && es.readyState === 2) { es = null; st.active = ''; st.inputs = []; st.error = 'Lost the VST bridge.'; st.wantBridge = true; emit(); } };
    emit();
  }
  function setSource(s) { st.source = s; save('source', s); enable(); }
  function setEnabled(id, on) {
    if (on) st.disabled.delete(id); else st.disabled.add(id);
    save('off', [...st.disabled]);
    if (st.active === 'web') refreshWeb(); else emit();
  }
  function setMode(m) { setTarget(m === 'pads' ? 'pads' : 'selected'); }
  function setTarget(t, lockId) {
    st.target = t; save('target', t);
    if (lockId) { st.lockId = lockId; save('lock', lockId); }
    st.mode = t === 'pads' ? 'pads' : 'chromatic';
    emit(); paintTarget();
  }
  st.mode = st.target === 'pads' ? 'pads' : 'chromatic';

  // ---------- which channel gets the notes ----------
  let mx = -1, my = -1;
  window.addEventListener('pointermove', e => { mx = e.clientX; my = e.clientY; if (st.target === 'mouse') schedulePaint(); }, { passive: true });
  function hoverChannel() {
    if (mx < 0) return null;
    const t = document.elementFromPoint(mx, my);
    const c = t && t.closest && t.closest('[data-chan]');
    if (c) return findChan(c.dataset.chan);
    const n = App.screen && App.screen.nodes.get(App.screen.hover);
    if (!n) return null;
    if (n.type === 'pianoroll' && n.inst.chanId) return findChan(n.inst.chanId());
    if (n.type === 'playlist' && n.inst.chanAt) { const id = n.inst.chanAt(mx, my); if (id) return findChan(id); }
    if (n.type === 'inspector' || n.type === 'rack') return selectedChannel();
    return null;
  }
  function targetChannel(note) {
    if (st.target === 'pads') return padChannel(note);
    if (st.target === 'lock') { const c = findChan(st.lockId); if (c) return c; }
    if (st.target === 'mouse') { const c = hoverChannel(); if (c) return c; }
    return selectedChannel() || findChan(App.prChan) || P().channels[0] || null;
  }
  function targetLabel() {
    if (st.target === 'pads') return 'Drum pads';
    const c = targetChannel(60);
    return (st.target === 'mouse' ? '🖱 ' : st.target === 'lock' ? '🔒 ' : '') + (c ? c.name : '—');
  }
  // mark the channel that will get the notes (rack rows) and update the top-bar chip
  let paintQ = 0;
  function schedulePaint() { if (!paintQ) paintQ = requestAnimationFrame(() => { paintQ = 0; paintTarget(); }); }
  function paintTarget() {
    const c = st.target === 'pads' ? null : targetChannel(60);
    document.querySelectorAll('.miditgt').forEach(t => { if (!c || t.dataset.chan !== c.id) t.classList.remove('miditgt'); });
    if (c) document.querySelectorAll('.track[data-chan="' + c.id + '"], .pl-th[data-chan="' + c.id + '"]').forEach(t => t.classList.add('miditgt'));
    document.querySelectorAll('.mtgt .lbl').forEach(l => { l.textContent = targetLabel(); });
    document.querySelectorAll('.mtgt').forEach(b => { b.style.setProperty('--c', c ? c.color : 'var(--dim)'); b.classList.toggle('mouse', st.target === 'mouse'); });
  }
  function targetMenu(anchor) {
    Menu.open(anchor, m => {
      Menu.head(m, 'MIDI keyboard plays…');
      Menu.item(m, 'The selected channel <span class="note">click a channel to switch</span>', () => setTarget('selected'), { on: st.target === 'selected' });
      Menu.item(m, 'The channel under the mouse <span class="note">Blender style</span>', () => setTarget('mouse'), { on: st.target === 'mouse' });
      Menu.item(m, 'Drum pads <span class="note">every key its own channel</span>', () => setTarget('pads'), { on: st.target === 'pads' });
      Menu.sub(m, 'Always this channel', sm => {
        for (const c of P().channels) Menu.item(sm, '<span class="csw2" style="background:' + c.color + '"></span>' + c.name + (rowOf(c).piano ? ' <span class="note">♪</span>' : ''), () => setTarget('lock', c.id), { on: st.target === 'lock' && st.lockId === c.id });
      }, { on: st.target === 'lock' });
      Menu.sep(m);
      Menu.item(m, (st.rec ? '● Recording armed' : '○ Arm recording') + ' <span class="note">writes into the target’s pattern</span>', () => { st.rec = !st.rec; emit(); App.screen.renderAll('values'); });
      Menu.item(m, (st.keys.on ? '✓ ' : '') + 'Computer keyboard plays notes too <span class="note">Z–M, Q–U</span>', () => setKeys(!st.keys.on));
    });
  }

  function padChannel(note) {
    const chans = P().channels;
    const role = GM[note];
    if (role) {
      const c = chans.find(ch => ch.type === role || (ch.lib && ch.lib.cat === role)) || chans.find(ch => ch.name.toLowerCase().includes(role === 'chat' ? 'closed' : role === 'ohat' ? 'open' : role));
      if (c) return c;
    }
    return chans.length ? chans[((note - 36) % chans.length + chans.length) % chans.length] : null;
  }

  function onData(data) {
    const [s, d1, d2] = data;
    flash();
    if ((s & 0xf0) === 0x90 && d2 > 0) noteOn(d1, d2);
    else if ((s & 0xf0) === 0x80 || ((s & 0xf0) === 0x90 && d2 === 0)) noteOff(d1);
  }

  function noteOn(note, vel) {
    if (st.held.has(note)) noteOff(note);
    const ch = targetChannel(note);
    st.log.unshift(`${noteName(note)} (${note}) vel ${vel}${ch ? ' → ' + ch.name : ''}`);
    st.log.length = Math.min(st.log.length, 8);
    if (st.mode !== 'pads') document.querySelectorAll(`.pk[data-k="${note}"]`).forEach(k => { k.classList.add('down'); setTimeout(() => k.classList.remove('down'), 150); });
    if (!ch) return;
    ensureAudio();
    const voice = App.engine.audition(ch, { vel: vel / 127, tune: st.mode === 'pads' ? 0 : note - 60, hold: st.mode !== 'pads' });
    const rec = st.rec && App.engine.playing ? record(ch, vel, st.mode === 'pads' ? 60 : note) : null;
    st.held.set(note, { voice, rec, t: App.ctx.currentTime });
    clearTimeout(st.emitT); st.emitT = setTimeout(emit, 40);
  }

  function noteOff(note) {
    const h = st.held.get(note);
    if (!h) return;
    st.held.delete(note);
    if (h.voice && h.voice.stop) h.voice.stop();
    if (h.rec && h.rec.note) {
      const steps = (App.ctx.currentTime - h.t) / App.engine.stepDur(P());
      h.rec.note.l = Math.max(0.25, Math.round(steps * 4) / 4);
      clearTimeout(st.recT); st.recT = setTimeout(() => changed('steps'), 30);
    }
  }
  // where a recorded note goes. Pattern mode: the current pattern. Song mode: the part under the playhead
  // on this channel's instrument track (a new part is made when there is none), else the pattern playing there.
  function recordSpot(ch, best) {
    if (best.song === null || best.song === undefined) {
      const it = best.list.find(x => x.pid === P().curPattern);
      return it ? { pat: curPat(), local: it.local } : null;
    }
    const song = best.song, PL = P().playlist;
    const mine = PL.tracks.filter(t => t.ch === ch.id).sort((a, b) => (b.id === App.plTrack) - (a.id === App.plTrack));
    for (const t of mine) {
      const c = PL.clips.find(x => x.track === t.id && song >= x.start && song < x.start + x.len);
      if (c) { const pat = P().patterns.find(p => p.id === c.pattern); if (pat) return { pat, local: song - c.start + (c.offset || 0) }; }
    }
    if (mine.length) {
      const c = newPart(mine[0], Math.floor(song / 16) * 16);
      changed('all');
      return { pat: P().patterns.find(p => p.id === c.pattern), local: song - c.start };
    }
    const it = best.list[0];
    if (it) return { pat: P().patterns.find(p => p.id === it.pid), local: it.local };
    return null;
  }
  // write the hit into the current pattern (piano rows get a note at 1/4-step precision)
  function record(ch, vel, key) {
    const eng = App.engine, now = App.ctx.currentTime + 0.01;
    let best = null;
    for (const r of eng.recent) if (!best || Math.abs(r.t - now) < Math.abs(best.t - now)) best = r;
    if (!best) return;
    const where = recordSpot(ch, best);
    if (!where) return;
    const pat = where.pat;
    let row = rowOf(ch, pat);
    const v = Math.max(0.1, Math.round(vel / 127 * 100) / 100);
    // instruments and plugins played as melodies get a piano roll
    if (!row.piano && st.mode !== 'pads' && (ch.inst || ch.vst || key !== 60)) { toPiano(ch, pat); changed('all'); row = rowOf(ch, pat); }
    const frac = (now - best.t) / App.engine.stepDur(P());
    let pos = (where.local + frac) % row.len;
    let out = null;
    if (row.piano) { pos = Math.round(pos * 4) / 4 % row.len; const n = { s: pos, l: 1, k: key, v }; row.notes.push(n); out = { note: n }; }
    else { const s = row.steps[Math.round(pos) % row.len]; s.on = true; s.v = v; }
    clearTimeout(st.recT);
    st.recT = setTimeout(() => changed('steps'), 30);
    return out;
  }

  let flashT = 0;
  function flash() {
    document.querySelectorAll('.midiled').forEach(l => l.classList.add('hit'));
    clearTimeout(flashT);
    flashT = setTimeout(() => document.querySelectorAll('.midiled').forEach(l => l.classList.remove('hit')), 80);
  }

  // ---------- computer keyboard as a MIDI keyboard (layout-independent key codes, FL-style) ----------
  const KEYMAP = {};
  ['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma', 'KeyL', 'Period', 'Semicolon', 'Slash'].forEach((c, i) => { KEYMAP[c] = i; });
  ['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI', 'Digit9', 'KeyO', 'Digit0', 'KeyP'].forEach((c, i) => { KEYMAP[c] = 12 + i; });
  function setKeys(on) { st.keys.on = on; save('keys', on); emit(); document.querySelectorAll('.keysbtn').forEach(b => b.classList.toggle('on', on)); }
  function setOctave(o) { st.keys.octave = Math.max(0, Math.min(7, o)); save('octave', st.keys.octave); emit(); }
  function setVel(v) { st.keys.vel = v; save('vel', v); }
  // returns true when the key was used
  function keyUp(e) {
    const off = KEYMAP[e.code];
    if (!st.keys.on || off === undefined) return false;
    for (const [n, h] of st.held) if (h.code === e.code) noteOff(n);
    return true;
  }
  function key(e) {
    if (!st.keys.on || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') { setOctave(st.keys.octave - 1); return true; }
    if (e.code === 'Equal' || e.code === 'NumpadAdd') { setOctave(st.keys.octave + 1); return true; }
    const off = KEYMAP[e.code];
    if (off === undefined) return false;
    if (!e.repeat) {
      const base = st.mode === 'pads' ? 36 : 12 * (st.keys.octave + 1);
      flash();
      const n = Math.min(127, base + off);
      noteOn(n, st.keys.vel);
      const h = st.held.get(n); if (h) h.code = e.code;
    }
    return true;
  }

  // ---------- settings UI (Settings panel, MIDI panel, top-bar menu) ----------
  function settings(box) {
    box.innerHTML = '';
    const srcRow = el('div', 'btnrow');
    srcRow.appendChild(seg([['auto', 'Auto', 'Browser MIDI if allowed, otherwise through the VST bridge'], ['web', 'Browser', 'Web MIDI (Chrome / Edge ask permission)'], ['bridge', 'VST bridge', 'Read MIDI devices through Windows via the bridge']], st.source, setSource));
    box.appendChild(el('h3', '', 'MIDI source'));
    box.appendChild(srcRow);
    const status = st.active === 'web' ? '● Using browser MIDI' : st.active === 'bridge' ? '● Using MIDI through the VST bridge' : '○ Off';
    box.appendChild(el('div', 'note ' + (st.active ? 'okc' : ''), status));
    if (st.error) box.appendChild(el('div', 'note warnc', st.error));
    if (!st.active) {
      const b = btn('Enable MIDI', 'Connect to MIDI devices', enable, 'accent');
      box.appendChild(el('div', 'btnrow')).appendChild(b);
      box.appendChild(el('div', 'note', 'Claude’s built-in browser never allows Web MIDI, so there the bridge is used. In Chrome or Edge you get an “Allow MIDI devices” prompt; if you blocked it, click the icon left of the address bar → Site settings → MIDI devices → Allow.'));
    } else {
      box.appendChild(el('h3', '', 'Devices'));
      if (!st.inputs.length) box.appendChild(el('div', 'note', 'No MIDI inputs found. Plug one in; it shows up here automatically.'));
      for (const inp of st.inputs) {
        const r = el('label', 'mdev');
        const cb = el('input'); cb.type = 'checkbox'; cb.checked = !st.disabled.has(inp.id);
        cb.onchange = () => setEnabled(inp.id, cb.checked);
        r.appendChild(cb);
        r.appendChild(el('span', 'midiled'));
        r.appendChild(el('span', '', `${inp.name}${inp.manufacturer ? ' <span class="note">(' + inp.manufacturer + ')</span>' : ''}${inp.state !== 'connected' ? ' — disconnected' : ''}`));
        box.appendChild(r);
      }
    }
    box.appendChild(el('h3', '', 'Notes go to'));
    const m = el('div', 'btnrow');
    m.appendChild(seg([['selected', 'Selected channel', 'Plays the channel you clicked last, pitched (C4 = original)'], ['mouse', 'Under the mouse', 'Blender style: the channel or piano roll under the mouse cursor'], ['pads', 'Drum pads', 'Every key its own channel: 36 = kick, 38 = snare, 42 = closed hat…'], ['lock', 'One channel', 'Always the same channel (pick it in the top-bar 🎹 menu)']], st.target, v => setTarget(v, v === 'lock' && !st.lockId && selectedChannel() ? selectedChannel().id : undefined)));
    box.appendChild(m);
    box.appendChild(el('div', 'note', 'Now: <b>' + targetLabel() + '</b>. The channel that gets the notes glows green in the Channel Rack.'));
    const r = el('div', 'btnrow');
    r.appendChild(btn(st.rec ? '● REC armed' : '○ Record into the pattern', 'While playing, hits are written into the current pattern', () => { st.rec = !st.rec; emit(); App.screen.renderAll('values'); }, st.rec ? 'recbtn on' : 'recbtn'));
    box.appendChild(r);
    if (st.mode === 'pads') {
      box.appendChild(el('h3', '', 'Pad map'));
      const rows = [36, 38, 39, 42, 46, 45, 48, 49, 51, 37].map(n => { const c = padChannel(n); return `${noteName(n).padEnd(4)} ${String(n).padStart(3)} → ${c ? c.name : '—'}`; });
      box.appendChild(el('pre', 'note mono', rows.join('\n')));
    }
    box.appendChild(el('h3', '', 'Last notes'));
    box.appendChild(el('pre', 'note mono', st.log.join('\n') || '—'));
  }

  // auto-connect at start, and to the bridge once it comes up
  function boot() {
    if (ls('on', false) || st.source === 'bridge') enable();
    else st.wantBridge = st.source !== 'web'; // quietly use the bridge's MIDI once it is running
    Bridge.listeners.add(() => { if (Bridge.st.online && st.wantBridge && st.source !== 'web') startBridge(); });
  }

  return { st, enable, settings, listeners, noteOn, noteOff, noteName, GM, key, keyUp, setKeys, setTarget, targetMenu, targetLabel, paintTarget, setOctave, setVel, setSource, boot, KEYMAP };
})();
