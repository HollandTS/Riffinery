// Riffinery - playlist tracks: effects on the whole track (inserts), FX lanes painted on the song
// timeline under a track, volume / pan / mute / solo, and the recording input of audio tracks.
'use strict';

const trackById = id => P().playlist.tracks.find(t => t.id === id);
function findTrackLane(id) {
  for (const t of P().playlist.tracks) { const l = (t.lanes || []).find(x => x.id === id); if (l) return { lane: l, track: t }; }
  return null;
}
const trackKind = t => (t.kind === 'audio' ? 'audio' : t.ch && findChan(t.ch) ? 'inst' : 'pattern');
const trackColor = t => t.color || (t.kind === 'audio' ? '#5f8ea8' : t.ch && findChan(t.ch) ? findChan(t.ch).color : '#7d8b93');
// push a track's settings into the running audio right away (also while stopped, for monitoring)
function liveTrack(t) { if (App.engine) { App.engine.syncTracks(); App.engine.liveTrack(t); } }

// ======================================================================
// effects on the whole track
// ======================================================================
function addTrackFx(t, type, preset) {
  pushUndo();
  const f = TFX.newFx(type, preset);
  (t.fx || (t.fx = [])).push(f);
  for (const o of t.fx) if (o !== f) o.open = false;
  App.sel = { kind: 'track', id: t.id };
  changed('all'); liveTrack(t);
  Hints.say('Added ' + TFX.TYPES[type].label + (preset ? ' (' + preset + ')' : '') + ' to ' + t.name);
  return f;
}
function addTrackFxMenu(anchor, t) {
  Menu.open(anchor, m => {
    Menu.head(m, 'Add an effect to ' + escHtml(t.name));
    for (const type of TFX.ORDER) {
      const T = TFX.TYPES[type];
      Menu.sub(m, T.icon + ' ' + T.label, sm => {
        Menu.item(sm, 'Default settings', () => addTrackFx(t, type), { color: T.color });
        Menu.sep(sm);
        for (const [name] of TFX.PRESETS[type] || []) Menu.item(sm, name, () => addTrackFx(t, type, name), { color: T.color });
      }, { color: T.color });
    }
    Menu.sep(m);
    Menu.sub(m, 'Whole chains (replace)', sm => {
      for (const [name] of TFX.CHAINS) Menu.item(sm, name, () => { pushUndo(); t.fx = TFX.chain(name); if (t.fx[0]) t.fx[0].open = true; App.sel = { kind: 'track', id: t.id }; changed('all'); liveTrack(t); undoToast('Loaded the chain ' + name + ' on ' + t.name); });
    });
    if ((t.fx || []).length) Menu.item(m, 'Remove every effect', () => { pushUndo(); t.fx = []; changed('all'); liveTrack(t); undoToast('Removed the effects of ' + t.name); }, { icon: ICONS.trash });
  });
}
// the chain as cards: power, name, presets, move, remove; the settings below
function trackFxEditor(box, t) {
  const list = t.fx || (t.fx = []);
  if (!list.length) box.appendChild(el('div', 'note pad', 'No effects yet. <b>+ Add effect</b> puts an amp, EQ, compressor, delay, reverb… on everything this track plays (also on the input you monitor while recording).'));
  list.forEach((f, i) => {
    const T = TFX.TYPES[f.type];
    if (!T) return;
    const card = el('div', 'tfx' + (f.on === false ? ' off' : '') + (f.open ? ' open' : ''));
    card.style.setProperty('--c', T.color);
    const h = el('div', 'tfx-h');
    const pw = btn('⏻', f.on === false ? 'Turned off (bypassed). Click to turn on' : 'On. Click to bypass', () => { pushUndo(); f.on = f.on === false; changed('all'); liveTrack(t); }, 'tfx-pw' + (f.on === false ? '' : ' on'));
    h.appendChild(pw);
    const nm = el('span', 'tfx-n', `<i>${T.icon}</i>${T.label}` + (f.preset ? ` <span class="note">${escHtml(f.preset)}</span>` : ''));
    nm.title = T.label + (f.preset ? ' (' + f.preset + ')' : '') + '. Click: show / hide its settings';
    nm.onclick = () => { f.open = !f.open; changed('select'); };
    h.appendChild(nm);
    h.appendChild(btn('↑', 'Move up (effects run top to bottom)', () => { if (!i) return; pushUndo(); list.splice(i - 1, 0, list.splice(i, 1)[0]); changed('all'); liveTrack(t); }, 'ib'));
    h.appendChild(btn('↓', 'Move down', () => { if (i >= list.length - 1) return; pushUndo(); list.splice(i + 1, 0, list.splice(i, 1)[0]); changed('all'); liveTrack(t); }, 'ib'));
    h.appendChild(btn('✕', 'Remove this effect', () => { pushUndo(); list.splice(i, 1); changed('all'); liveTrack(t); undoToast('Removed ' + T.label + ' from ' + t.name); }, 'ib'));
    if (f.type === 'comp') { const gr = el('span', 'grmeter', '<i></i>'); gr.dataset.track = t.id; gr.dataset.fx = f.id; gr.title = 'Gain reduction (how much it is squashing)'; h.insertBefore(gr, nm.nextSibling); }
    card.appendChild(h);
    if (f.open) {
      const b = el('div', 'tfx-b');
      const pr = el('div', 'prm'); pr.appendChild(el('label', '', 'Preset'));
      const pre = el('select');
      pre.appendChild(Object.assign(el('option', '', f.preset ? f.preset : 'Custom'), { value: '' }));
      for (const [name] of TFX.PRESETS[f.type] || []) if (name !== f.preset) pre.appendChild(Object.assign(el('option', '', name), { value: name }));
      pre.title = 'Load ready-made settings for this effect';
      pre.onchange = () => { const p2 = (TFX.PRESETS[f.type] || []).find(x => x[0] === pre.value); if (!p2) return; pushUndo(); f.params = Object.assign(TFX.defaults(f.type), p2[1]); f.preset = p2[0]; changed('all'); liveTrack(t); };
      pr.appendChild(pre); b.appendChild(pr);
      for (const sp of T.params) {
        const cur = f.params[sp.key] === undefined ? sp.def : f.params[sp.key];
        const inp = paramRow(b, sp, cur, v => { f.params[sp.key] = v; f.preset = ''; autosave(); liveTrack(t); });
        if (inp) Auto.bind(inp, 'tfx', t.id + '|' + f.id + '|' + sp.key);
      }
      card.appendChild(b);
    }
    box.appendChild(card);
  });
  const br = el('div', 'btnrow');
  br.appendChild(btn('+ Add effect', 'An amp, EQ, compressor, delay, reverb… on the whole track', e => addTrackFxMenu(e.currentTarget, t), 'accent'));
  box.appendChild(br);
}

// ======================================================================
// FX lanes painted under a track on the song timeline
// ======================================================================
function addTrackLane(t, name) {
  pushUndo();
  const l = FX.newLane(name, 0);
  l.steps = {};
  (t.lanes || (t.lanes = [])).push(l);
  t.fxOpen = true;
  App.sel = { kind: 'tlane', id: l.id };
  changed('all');
  Hints.say('Paint where ' + l.preset + ' happens in the lane under ' + t.name);
  return l;
}
function addTrackLaneMenu(anchor, t) { Menu.open(anchor, m => { Menu.head(m, 'Paint an effect on ' + escHtml(t.name)); presetsByType(m, name => addTrackLane(t, name)); }); }
const TL_FILLS = {
  'Last beat of every bar': s => s % 16 >= 12,
  'Last step of every bar': s => s % 16 === 15,
  'Every other beat': s => s % 8 >= 4,
  'Last bar of every 4': s => s % 64 >= 48,
  'Last 2 beats of every 4 bars': s => s % 64 >= 56,
  'Everything': () => true,
};
// the range a fill works on: the selected clips of this track, else the whole song
function laneRange(t) {
  const sel = P().playlist.clips.filter(c => App.plSel.has(c.id) && c.track === t.id);
  if (sel.length) return [Math.min(...sel.map(c => c.start)), Math.max(...sel.map(c => c.start + c.len)), 'the selected clips'];
  return [0, Engine.prototype.songLen(P()), 'the whole song'];
}
function trackLaneTools(anchor, t, l) {
  const [a, b, where] = laneRange(t);
  Menu.open(anchor, m => {
    Menu.head(m, escHtml(l.preset) + ' on ' + escHtml(t.name), FX.TYPES[l.type].color);
    Menu.item(m, 'Settings…', () => { select({ kind: 'tlane', id: l.id }); openPanel('inspector'); });
    Menu.item(m, l.enabled === false ? 'Turn on' : 'Turn off (mute)', () => { pushUndo(); l.enabled = l.enabled === false; changed('all'); });
    Menu.item(m, 'Change the effect…', () => presetMenu(anchor, l, t.lanes));
    Menu.head(m, 'Fill ' + where);
    for (const [k, f] of Object.entries(TL_FILLS)) Menu.item(m, k, () => { pushUndo(); for (let s = a; s < b; s++) if (f(s)) l.steps[s] = 1; changed('playlist'); });
    Menu.item(m, 'Clear ' + where, () => { pushUndo(); for (const k of Object.keys(l.steps)) if (+k >= a && +k < b) delete l.steps[k]; changed('playlist'); });
    Menu.sep(m);
    const i = t.lanes.indexOf(l);
    Menu.item(m, 'Move up', () => { pushUndo(); t.lanes.splice(i - 1, 0, t.lanes.splice(i, 1)[0]); changed('all'); }, { disabled: i < 1 });
    Menu.item(m, 'Move down', () => { pushUndo(); t.lanes.splice(i + 1, 0, t.lanes.splice(i, 1)[0]); changed('all'); }, { disabled: i >= t.lanes.length - 1 });
    Menu.item(m, 'Duplicate', () => { pushUndo(); const c = JSON.parse(JSON.stringify(l)); c.id = newId('L'); t.lanes.splice(i + 1, 0, c); changed('all'); });
    Menu.item(m, 'Remove lane', () => removeTrackLane(t, l), { icon: ICONS.trash });
  });
}
function removeTrackLane(t, l) {
  pushUndo();
  t.lanes = t.lanes.filter(x => x !== l);
  if (App.sel.kind === 'tlane' && App.sel.id === l.id) App.sel = { kind: 'track', id: t.id };
  changed('all');
  undoToast('Removed the ' + l.preset + ' lane from ' + t.name);
}

// ======================================================================
// Properties panel: a track, or one of its FX lanes
// ======================================================================
const TRACK_INPUTS = [['1', 'Input 1 (left)'], ['2', 'Input 2 (right)'], ['mix', 'Inputs 1 + 2 (mono)'], ['stereo', 'Stereo (1 / 2)']];
function trackInspector(area, box, t) {
  const kind = trackKind(t), ch = kind === 'inst' ? findChan(t.ch) : null;
  area.head.appendChild(el('span', 'hlabel', 'Track: ' + t.name));
  box.style.setProperty('--c', trackColor(t));
  box.appendChild(el('h2', '', `<span class="sw"></span>${escHtml(t.name)}`));
  box.appendChild(el('div', 'sub', kind === 'audio' ? 'Audio track: recordings and audio files. Arm it (●) and press REC + play to record.' : kind === 'inst' ? 'Instrument track: plays <b>' + escHtml(ch.name) + '</b> (your MIDI keyboard plays it while the track is selected).' : 'Pattern track: the pattern clips you place on it.'));
  const nm = el('div', 'prm'); nm.innerHTML = '<label>Name</label>';
  const ni = el('input', 'txt'); ni.value = t.name; ni.onchange = () => { pushUndo(); t.name = (ni.value || t.name).slice(0, 24); changed('all'); };
  nm.appendChild(ni); box.appendChild(nm);
  const vol = paramRow(box, { label: 'Volume', type: 'range', min: 0, max: 1.5, step: 0.01, def: 1 }, t.vol === undefined ? 1 : t.vol, v => { t.vol = v; autosave(); liveTrack(t); });
  Sliders.pct(vol); vol._shown(+vol.value); Auto.bind(vol, 'track.vol', t.id);
  const pan = paramRow(box, { label: 'Pan', type: 'range', min: -1, max: 1, step: 0.01, def: 0 }, t.pan || 0, v => { t.pan = v; autosave(); liveTrack(t); });
  Sliders.pan(pan); pan._shown(+pan.value); Auto.bind(pan, 'track.pan', t.id);
  const br = el('div', 'btnrow');
  br.appendChild(btn(t.mute ? 'Muted' : 'Mute', 'Mute this track', () => { pushUndo(); t.mute = !t.mute; changed('all'); }, t.mute ? 'on' : ''));
  br.appendChild(btn(t.solo ? 'Solo on' : 'Solo', 'Hear only the solo tracks', () => { t.solo = !t.solo; changed('all'); }, t.solo ? 'on solo' : ''));
  if (ch) { br.appendChild(btn('Edit sound', 'The instrument channel (sound, VST…)', () => select({ kind: 'chan', id: ch.id }))); br.appendChild(btn('Piano roll', '', () => { selectTrack(t); openPianoRoll(ch); })); }
  box.appendChild(br);
  if (kind === 'audio') {
    box.appendChild(el('h3', '', 'Recording'));
    paramRow(box, { label: 'Input', type: 'select', options: TRACK_INPUTS }, t.input || AudioIn.defaultInput(), v => { t.input = String(v); autosave(); AudioIn.sync(); changed('select'); });
    const rb = el('div', 'btnrow');
    rb.appendChild(btn(t.arm ? '● Armed' : '● Arm', t.arm ? 'Armed: REC + play records here' : 'Arm: REC + play (song mode) records your input onto this track', () => { t.arm = !t.arm; if (t.arm && P().mode !== 'song') P().mode = 'song'; changed('all'); AudioIn.sync(); }, 'armtxt' + (t.arm ? ' on' : '')));
    rb.appendChild(btn(t.mon ? '🎧 Monitoring' : '🎧 Monitor', 'Hear the input through this track (its effects, volume and pan). Use headphones, or it feeds back', () => { t.mon = !t.mon; changed('all'); AudioIn.sync(); }, t.mon ? 'on' : ''));
    const im = el('span', 'inmeter', ''); im.dataset.ch = AudioIn.inputOf(t); rb.appendChild(im);
    box.appendChild(rb);
    const st = AudioIn.status();
    box.appendChild(el('div', 'note ain-status' + (st.error ? ' warnc' : ''), escHtml(st.error || st.text)));
    if (!AudioIn.st.src && !t.arm && !t.mon) box.appendChild(el('div', 'note', 'Plug a guitar into input 1 of your USB interface and pick <b>Input 1</b>; a USB microphone works on Input 1 too. <b>Stereo</b> records both inputs as one stereo take.'));
    const ib = el('div', 'btnrow');
    ib.appendChild(btn('Import audio file…', 'Put an audio file on this track at the song position', () => { const inp = el('input'); inp.type = 'file'; inp.accept = 'audio/*'; inp.onchange = () => { if (inp.files[0]) addAudioClip(inp.files[0], t, App.songPos).catch(err => alert(err.message)); }; inp.click(); }));
    ib.appendChild(btn('Input settings…', 'Device, latency fix, a test of the level', () => openPanel('settings')));
    box.appendChild(ib);
  }
  box.appendChild(el('h3', '', 'Effects on the whole track'));
  trackFxEditor(box, t);
  if ((t.fx || []).some(f => f.open)) box.appendChild(el('div', 'note', 'Effects run top to bottom. Right-click a slider → <b>Automate</b> to change it over the song.'));
  box.appendChild(el('h3', '', 'FX lanes (painted on the song)'));
  for (const l of t.lanes || []) {
    const T = FX.TYPES[l.type];
    const r = el('div', 'tl-item' + (l.enabled === false ? ' off' : ''));
    r.style.setProperty('--c', T.color);
    r.appendChild(btn('●', 'On / off', () => { pushUndo(); l.enabled = l.enabled === false; changed('all'); }, 'tl-on' + (l.enabled === false ? '' : ' on')));
    const n = el('span', 'tl-n', `${escHtml(l.preset)} <span class="note">${T.label} · ${Object.keys(l.steps || {}).length} steps</span>`);
    n.onclick = () => select({ kind: 'tlane', id: l.id });
    r.appendChild(n);
    r.appendChild(btn('✕', 'Remove this lane', () => removeTrackLane(t, l), 'ib'));
    box.appendChild(r);
  }
  const lb = el('div', 'btnrow');
  lb.appendChild(btn('+ FX lane', 'Paint a stutter, filter sweep, tape stop… on this track along the song', e => addTrackLaneMenu(e.currentTarget, t)));
  lb.appendChild(btn(t.fxOpen ? 'Hide lanes in the playlist' : 'Show lanes in the playlist', '', () => { t.fxOpen = !t.fxOpen; changed('all'); }));
  box.appendChild(lb);
  box.appendChild(el('div', 'note', 'An FX lane is painted under the track in the playlist (▾ on the track opens it). Runs of painted steps act as one gesture: a stutter holds the first step, a tape stop slows over the whole run.'));
}
function trackLaneInspector(area, box, l, t) {
  const T = FX.TYPES[l.type];
  area.head.appendChild(el('span', 'hlabel', 'FX lane: ' + l.preset));
  box.style.setProperty('--c', T.color);
  box.appendChild(el('h2', '', `<span class="sw"></span>${escHtml(l.preset)}`));
  box.appendChild(el('div', 'sub', `${T.label} lane on the track <b>${escHtml(t.name)}</b>, painted along the song. ` + { slice: 'Rearranges the audio on painted steps.', mod: 'Shapes the sound on painted steps.', send: 'Throws painted steps into a tail that rings on.' }[T.kind]));
  const br = el('div', 'btnrow');
  br.appendChild(btn(l.enabled === false ? 'Turn on' : 'Turn off', '', () => { pushUndo(); l.enabled = l.enabled === false; changed('all'); }, l.enabled === false ? 'on' : ''));
  br.appendChild(btn('Change effect…', '', e => presetMenu(e.currentTarget, l, t.lanes)));
  br.appendChild(btn('Back to the track', '', () => select({ kind: 'track', id: t.id })));
  box.appendChild(br);
  box.appendChild(el('h3', '', 'Settings'));
  for (const sp of T.params) { const inp = paramRow(box, sp, l.params[sp.key], v => { l.params[sp.key] = v; autosave(); }); if (inp) Auto.bind(inp, 'fx', l.id + '|' + sp.key); }
  box.appendChild(el('h3', '', 'Painting'));
  box.appendChild(el('div', 'note', '<b>Click / drag</b> in the lane paints (as long as the playlist snap: step, beat or bar) · <b>right-drag</b> erases · <b>Ctrl+drag</b> sets the intensity by height · <b>Shift+drag</b> paints with the intensity of the height.'));
  const [a, b, where] = laneRange(t);
  const fb = el('div', 'btnrow');
  for (const k of ['Last beat of every bar', 'Last bar of every 4', 'Everything']) fb.appendChild(btn(k, 'Fill ' + where, () => { pushUndo(); for (let s = a; s < b; s++) if (TL_FILLS[k](s)) l.steps[s] = 1; changed('all'); }));
  fb.appendChild(btn('Clear', 'Clear ' + where, () => { pushUndo(); for (const k of Object.keys(l.steps)) if (+k >= a && +k < b) delete l.steps[k]; changed('all'); }));
  box.appendChild(fb);
  box.appendChild(el('div', 'note', 'Fills work on ' + where + '.'));
}
