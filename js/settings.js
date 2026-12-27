// Riffinery - app settings (saved in the browser) and the Settings panel.
'use strict';

const Settings = (() => {
  const DEF = {
    audio: { sinkId: '', latency: 'interactive', inputId: '', monitor: false, latencyAuto: true, offsetMs: 0, inGain: 0 },
    export: { rate: 44100, bits: 16, channels: 2, tail: 2.5, loops: 4, normalize: false },
    transport: { metro: false, metroVol: 0.6, metroRec: false, countIn: 1, follow: 'page' },
    ui: { hints: true, wheel: true, warnClose: true, backupMin: 5 },
  };
  let data;
  try { data = JSON.parse(localStorage.getItem('tibdaw.settings')) || {}; } catch (e) { data = {}; }
  for (const k of Object.keys(DEF)) data[k] = Object.assign({}, DEF[k], data[k]);
  const save = () => localStorage.setItem('tibdaw.settings', JSON.stringify(data));
  return {
    get: sec => data[sec],
    set(sec, key, v) { data[sec][key] = v; save(); },
  };
})();

// open a panel of this type, or show the one that is already there
function openPanel(type) {
  const scr = App.screen;
  const have = scr.areas.find(a => a.type === type);
  if (have) { const n = scr.nodes.get(have.id); if (n) { n.el.classList.add('pulse'); setTimeout(() => n.el.classList.remove('pulse'), 700); } return; }
  const host = scr.areas.filter(a => a.type !== 'topbar').sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0];
  const b = scr.split(host.id, 'v', host.x0 + (host.x1 - host.x0) * 0.55);
  if (b) { b.type = type; b.state = {}; scr.commit(); changed('all'); }
}

// ======================================================================
// EDITOR: Settings
// ======================================================================
const SETTINGS_SECTIONS = [['audio', 'Audio'], ['transport', 'Metronome & playback'], ['midi', 'MIDI'], ['keys', 'Computer keyboard'], ['vst', 'VST plugins'], ['export', 'Export'], ['ui', 'Interface']];
function createSettings(area) {
  const body = area.body;
  body.classList.add('setbody');
  const nav = el('div', 'setnav');
  const page = el('div', 'setpage');
  body.appendChild(nav); body.appendChild(page);
  const secs = {};
  for (const [id, label] of SETTINGS_SECTIONS) {
    const b = btn(label, '', () => { secs[id].scrollIntoView({ behavior: 'smooth', block: 'start' }); });
    nav.appendChild(b);
    const s = el('section', 'setsec'); s.appendChild(el('h2', '', label));
    const inner = el('div'); s.appendChild(inner); s.inner = inner;
    secs[id] = s; page.appendChild(s);
  }
  area.head.appendChild(el('span', 'hlabel', 'Saved in this browser'));
  const row = (parent, label, ctrl, hint) => {
    const r = el('div', 'srow'); r.appendChild(el('label', '', label));
    const c = el('div', 'sctl'); c.appendChild(ctrl); if (hint) c.appendChild(el('div', 'note', hint));
    r.appendChild(c); parent.appendChild(r); return r;
  };
  const chk = (val, fn) => { const i = el('input'); i.type = 'checkbox'; i.checked = val; i.onchange = () => fn(i.checked); return i; };

  // ---------- audio ----------
  const audio = () => {
    const box = secs.audio.inner; box.innerHTML = '';
    const A = Settings.get('audio');
    const devSel = el('select');
    devSel.appendChild(Object.assign(el('option', '', 'System default'), { value: '' }));
    row(box, 'Output device', devSel, 'Where the sound plays. Changes right away.');
    (async () => {
      try {
        const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default');
        devs.forEach((d, i) => { const o = el('option', '', d.label || 'Output device ' + (i + 1)); o.value = d.deviceId; devSel.appendChild(o); });
        if (devs.length && !devs[0].label) devSel.title = 'The browser hides device names until it is allowed to use audio devices';
      } catch (e) { /* no device list */ }
      devSel.value = A.sinkId;
    })();
    devSel.onchange = async () => {
      Settings.set('audio', 'sinkId', devSel.value);
      try { ensureAudio(); if (App.ctx.setSinkId) await App.ctx.setSinkId(devSel.value); hear(selectedChannel() || P().channels[0]); } catch (e) { alert('Could not switch output: ' + e.message); }
    };
    const lat = sel([['interactive', 'Low latency (best for playing live)'], ['balanced', 'Balanced'], ['playback', 'Safe (fewer crackles on slow PCs)']], A.latency, v => { Settings.set('audio', 'latency', v); audio(); });
    const latRow = row(box, 'Latency', lat, 'Applies after a reload.');
    if (App.ctx && App.ctxLatency && App.ctxLatency !== A.latency) latRow.querySelector('.sctl').appendChild(btn('Reload now', '', () => location.reload(), 'accent'));
    const info = el('div', 'note mono');
    const c = App.ctx;
    info.textContent = c ? `${c.sampleRate} Hz · base latency ${Math.round((c.baseLatency || 0) * 1000)} ms · output latency ${Math.round((c.outputLatency || 0) * 1000)} ms · ${c.state}` : 'Audio starts with the first sound you play.';
    row(box, 'Engine', info);
    const tb = el('div', 'btnrow'); tb.appendChild(btn('▶ Test sound', '', () => hear(selectedChannel() || P().channels[0])));
    row(box, '', tb);

    // ---- input (recording) ----
    box.appendChild(el('h2', '', 'Recording input'));
    const inSel = el('select');
    inSel.appendChild(Object.assign(el('option', '', 'System default'), { value: '' }));
    row(box, 'Input device', inSel, 'A microphone, or a USB audio interface with a guitar, bass or keyboard plugged in. Each audio track picks <b>Input 1</b>, <b>Input 2</b>, both, or stereo (in its Properties).' + (navigator.userAgent.includes('Claude') ? ' Claude’s built-in browser cannot open inputs itself: the inputs “through the VST bridge” work here.' : ''));
    (async () => {
      try {
        const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
        devs.forEach((d, i) => { const o = el('option', '', d.label || 'Input ' + (i + 1)); o.value = d.deviceId; inSel.appendChild(o); });
      } catch (e) { /* no list */ }
      // inputs the VST bridge can read (works in every browser, also when the browser blocks the microphone)
      if (Bridge.st.online) {
        try {
          const r = await Bridge.req('/audio/devices', undefined, { timeout: 4000 });
          if (r.devices && r.devices.length) {
            const g = el('optgroup'); g.label = 'Through the VST bridge';
            for (const d of r.devices) { const o = el('option', '', d + (d === r.default ? ' (default)' : '')); o.value = 'bridge:' + d; g.appendChild(o); }
            inSel.appendChild(g);
          }
        } catch (e) { /* older bridge: no audio input */ }
      }
      inSel.value = A.inputId;
      if (inSel.value !== A.inputId && A.inputId.startsWith('bridge:')) { const o = el('option', '', A.inputId.slice(7) + ' (bridge offline)'); o.value = A.inputId; inSel.appendChild(o); inSel.value = A.inputId; }
    })();
    inSel.onchange = () => AudioIn.setDevice(inSel.value).then(audio);
    const lv = el('div', 'inmeters');
    for (const [ch, lbl] of [['1', 'In 1'], ['2', 'In 2']]) { const r2 = el('div', 'btnrow'); r2.appendChild(el('span', 'note mono', lbl)); const m = el('span', 'inmeter big', ''); m.dataset.ch = ch; r2.appendChild(m); lv.appendChild(r2); }
    lv.appendChild(btn(AudioIn.st.test ? '■ Stop the test' : '🎙 Test input', 'Open the input and show its level', () => { AudioIn.st.test = !AudioIn.st.test; AudioIn.sync(); setTimeout(audio, 400); }));
    const stx = AudioIn.status();
    row(box, 'Level', lv, '<span class="ain-status' + (stx.error ? ' warnc' : '') + '">' + escHtml(stx.error || stx.text) + '</span>');
    const ig = el('input'); ig.type = 'range'; ig.min = -12; ig.max = 24; ig.step = 0.5; ig.value = A.inGain || 0; ig.dataset.def = 0;
    const igv = el('span', 'val', ''), igShow = () => { igv.textContent = (+ig.value > 0 ? '+' : '') + (+ig.value).toFixed(1) + ' dB'; };
    ig._fmt = x => (x > 0 ? '+' : '') + (+x).toFixed(1) + ' dB'; igShow();
    ig.oninput = () => { igShow(); AudioIn.setGain(+ig.value); };
    const igr = el('div', 'btnrow'); igr.appendChild(ig); igr.appendChild(igv);
    row(box, 'Input gain', igr, 'Boost a quiet input (or turn a hot one down). Best set on the interface itself; this is extra digital gain. The meter turns red at clipping.');
    row(box, 'Monitoring', chk(A.monitor, v => AudioIn.setMonitor(v)), 'Hear the raw input straight out of the speakers. To hear it <b>through a track’s effects</b> (a guitar through the amp), use the 🎧 button on the audio track instead. Use headphones, or it feeds back.');
    const off = el('input'); off.type = 'number'; off.min = -500; off.max = 500; off.step = 1; off.value = A.offsetMs || 0; off.className = 'txt'; off.style.width = '70px';
    off.onchange = () => Settings.set('audio', 'offsetMs', +off.value || 0);
    const lr = el('div', 'btnrow'); lr.appendChild(chk(A.latencyAuto !== false, v => Settings.set('audio', 'latencyAuto', v))); lr.appendChild(el('span', 'note', 'auto')); lr.appendChild(off); lr.appendChild(el('span', 'note', 'ms extra'));
    const ms = btn('Measure…', 'Plays 5 clicks out of the speakers and listens for them with the input: the time it takes is the latency to remove from takes', async () => {
      ms.textContent = 'Listening…'; ms.disabled = true;
      try {
        const r = await AudioIn.measure();
        if (await askConfirm('Measured ' + r.ms + ' ms (' + r.heard + ' of 5 clicks heard, spread ' + r.spread + ' ms). Use it as the latency fix?', 'Use ' + r.ms + ' ms')) { Settings.set('audio', 'latencyAuto', false); Settings.set('audio', 'offsetMs', r.ms); toast('Latency fix: ' + r.ms + ' ms (measured)'); }
      } catch (e) { alert(e.message); }
      audio();
    });
    lr.appendChild(ms);
    row(box, 'Latency fix', lr, 'Takes are moved earlier by the latency (speakers out + input in), so they line up with the beat' + (App.ctx ? ' (now ' + Math.round(AudioIn.latency() * 1000) + ' ms)' : '') + '. <b>auto</b> uses what the browser reports, plus the extra ms. <b>Measure…</b> finds it exactly: hold the microphone near the speakers, or connect an output to an input. Takes late? Add ms; early? Use a negative number.');
  };

  // ---------- midi ----------
  const midiBox = el('div', 'ins');
  secs.midi.inner.appendChild(midiBox);
  const midi = () => Midi.settings(midiBox);

  // ---------- computer keyboard ----------
  const keys = () => {
    const box = secs.keys.inner; box.innerHTML = '';
    const K = Midi.st.keys;
    row(box, 'Play with the keyboard', chk(K.on, v => Midi.setKeys(v)), 'Turns your computer keyboard into a piano, like FL Studio’s typing keyboard. Also the ⌨ button in the top bar. While it is on, letter hotkeys (H, T, B, P, 2-6) play notes instead.');
    const oc = el('div', 'btnrow');
    oc.appendChild(btn('−', 'Octave down (− key)', () => Midi.setOctave(K.octave - 1), 'ib'));
    oc.appendChild(el('span', 'val', 'Z = C' + K.octave + ', Q = C' + (K.octave + 1)));
    oc.appendChild(btn('+', 'Octave up (= key)', () => Midi.setOctave(K.octave + 1), 'ib'));
    row(box, 'Octave', oc, 'In drum-pad mode, Z plays note 36 (kick), X 38 (snare)…');
    const v = el('input'); v.type = 'range'; v.min = 1; v.max = 127; v.value = K.vel; v.oninput = () => Midi.setVel(+v.value);
    row(box, 'Velocity', v);
    const map = el('div', 'kmap');
    const mk = (codes, labels, top) => { const r = el('div', 'kmrow' + (top ? ' top' : '')); codes.forEach((c, i) => { const k = el('span', 'kk' + ([1, 3, 6, 8, 10].includes(Midi.KEYMAP[c] % 12) ? ' b' : ''), labels[i]); r.appendChild(k); }); map.appendChild(r); };
    mk(['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI'], ['Q', '2', 'W', '3', 'E', 'R', '5', 'T', '6', 'Y', '7', 'U', 'I'], true);
    mk(['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma'], ['Z', 'S', 'X', 'D', 'C', 'V', 'G', 'B', 'H', 'N', 'J', 'M', ',']);
    row(box, 'Key map', map, 'Dark keys are the black piano keys. − and = shift the octave.');
  };

  // ---------- vst ----------
  const vst = () => {
    const box = secs.vst.inner; box.innerHTML = '';
    const B = Bridge.st;
    row(box, 'VST bridge', el('span', 'pill ' + (B.online ? 'ok' : 'off'), B.online ? '● Running' : '○ Not running'),
      B.online ? 'Hosts your VST3 plugins, each in its own sandbox. It also passes MIDI devices to the app.' : 'Double-click tools\\start_vst_bridge.bat in the Riffinery folder and leave its window open.');
    if (!B.online) return;
    const fl = el('div');
    for (const f of B.folders) {
      const r = el('div', 'sfolder'); r.appendChild(el('span', '', f));
      r.appendChild(btn('✕', 'Stop scanning this folder', () => Bridge.removeFolder(f).then(vst), 'ib'));
      fl.appendChild(r);
    }
    const add = el('div', 'btnrow');
    const inp = el('input', 'txt'); inp.placeholder = 'C:\\path\\to\\more\\VST3'; inp.style.flex = '1';
    add.appendChild(inp);
    add.appendChild(btn('Add folder', '', () => { if (inp.value.trim()) Bridge.addFolder(inp.value.trim()).then(vst); }));
    fl.appendChild(add);
    row(box, 'Plugin folders', fl, 'VST3 plugins in these folders (and their subfolders) show up in the Library and VST panels.');
    const rs = el('div', 'btnrow'); rs.appendChild(btn('Rescan plugins', '', () => Bridge.rescan().then(vst))); rs.appendChild(el('span', 'note', B.plugins.length + ' plugins found'));
    row(box, '', rs);
    const ld = el('div');
    if (!B.slots.length) ld.appendChild(el('div', 'note', 'None loaded.'));
    for (const s of B.slots) {
      const r = el('div', 'sfolder'); r.appendChild(el('span', '', s.name));
      r.appendChild(btn('Window', 'Open the plugin window', () => Bridge.editor(s.id, true)));
      r.appendChild(btn('Unload', 'Free its memory', () => Bridge.unload(s.id).then(vst)));
      ld.appendChild(r);
    }
    row(box, 'Loaded plugins', ld, 'Plugin windows open centred on your screen.');
  };

  // ---------- export ----------
  const exp = () => {
    const box = secs.export.inner; box.innerHTML = '';
    const E = Settings.get('export');
    row(box, 'Sample rate', sel([[22050, '22.05 kHz (TS / RA2 music)'], [44100, '44.1 kHz (CD)'], [48000, '48 kHz']], E.rate, v => Settings.set('export', 'rate', +v)));
    row(box, 'Bit depth', sel([[16, '16-bit (standard)'], [24, '24-bit (for mixing elsewhere)'], [8, '8-bit (tiny, lo-fi)']], E.bits, v => Settings.set('export', 'bits', +v)));
    row(box, 'Channels', sel([[2, 'Stereo'], [1, 'Mono']], E.channels, v => Settings.set('export', 'channels', +v)));
    row(box, 'Pattern loops', sel([1, 2, 4, 8, 16], E.loops, v => Settings.set('export', 'loops', +v)), 'How many times the pattern repeats when you export a pattern.');
    const t = el('input'); t.type = 'range'; t.min = 0; t.max = 8; t.step = 0.5; t.value = E.tail;
    const tv = el('span', 'val', E.tail + ' s'); t.oninput = () => { Settings.set('export', 'tail', +t.value); tv.textContent = t.value + ' s'; };
    const tw = el('div', 'btnrow'); tw.appendChild(t); tw.appendChild(tv);
    row(box, 'Tail', tw, 'Extra time after the end so echoes and reverb ring out.');
    row(box, 'Normalize', chk(E.normalize, v => Settings.set('export', 'normalize', v)), 'Raise the volume so the loudest peak is just under 0 dB.');
  };

  // ---------- metronome & playback ----------
  const transport = () => {
    const box = secs.transport.inner; box.innerHTML = '';
    const T = Settings.get('transport');
    row(box, 'Metronome', chk(T.metro, v => { Settings.set('transport', 'metro', v); syncMetro(); changed('values'); }), 'Clicks on every beat, a higher click on each bar. Also the bell button in the top bar.');
    const mv = el('input'); mv.type = 'range'; mv.min = 0; mv.max = 1; mv.step = 0.01; mv.value = T.metroVol; mv.dataset.def = 0.6;
    mv._fmt = x => Math.round(x * 100) + '%';
    mv.oninput = () => { Settings.set('transport', 'metroVol', +mv.value); syncMetro(); };
    row(box, 'Click volume', mv, 'The click goes straight to your speakers: never into the export.');
    row(box, 'Only while recording', chk(T.metroRec, v => { Settings.set('transport', 'metroRec', v); syncMetro(); }), 'Click only when REC is on.');
    row(box, 'Count-in', sel([[0, 'Off'], [1, '1 bar'], [2, '2 bars']], T.countIn, v => Settings.set('transport', 'countIn', +v)), 'Clicks before recording starts (when REC is on and you press play).');
    row(box, 'Follow the playhead', sel([['off', 'Off'], ['page', 'Page by page'], ['smooth', 'Continuous']], T.follow, v => { Settings.set('transport', 'follow', v); changed('values'); }), 'The playlist and piano roll scroll along while playing. Scrolling by hand pauses it for a moment.');
  };

  // ---------- interface ----------
  const ui = () => {
    const box = secs.ui.inner; box.innerHTML = '';
    const U = Settings.get('ui');
    const r = el('div', 'btnrow');
    r.appendChild(btn('Reset panel layout', 'Back to the default panels', () => askConfirm('Reset all panels to the default layout?', 'Reset').then(y => { if (y) { localStorage.removeItem('tibdaw.layout'); localStorage.setItem('tibdaw.layoutv', '3'); location.reload(); } })));
    row(box, 'Panels', r, 'Your own layout is saved automatically.');
    row(box, 'Status bar hints', chk(U.hints, v => { Settings.set('ui', 'hints', v); Hints.apply(); }), 'The line at the bottom says what the mouse and keys do where you point. F1 shows every key.');
    row(box, 'Mouse wheel changes sliders', chk(U.wheel, v => Settings.set('ui', 'wheel', v)), 'Rest the mouse on a slider and roll the wheel (Shift = fine). Scrolling a panel past sliders does not change them.');
    row(box, 'Warn before closing', chk(U.warnClose, v => Settings.set('ui', 'warnClose', v)), 'Asks before you close the tab when changes since opening are not saved to a file.');
    row(box, 'Automatic backups', sel([[0, 'Off'], [2, 'Every 2 minutes'], [5, 'Every 5 minutes'], [10, 'Every 10 minutes']], U.backupMin, v => { Settings.set('ui', 'backupMin', +v); Backups.start(); }), 'Keeps the last 30 versions in this browser (only when something changed).');
    const br = el('div', 'btnrow'); br.appendChild(btn('Restore a backup…', 'Pick an earlier version of your project', () => Backups.dialog()));
    row(box, '', br);
  };

  const renderAll = () => { audio(); transport(); midi(); keys(); vst(); exp(); ui(); };
  const onMidi = () => { midi(); keys(); };
  Midi.listeners.add(onMidi);
  Bridge.listeners.add(vst);
  renderAll();
  return {
    render: k => { if (k === 'all') renderAll(); },
    destroy: () => { Midi.listeners.delete(onMidi); Bridge.listeners.delete(vst); },
  };
}
