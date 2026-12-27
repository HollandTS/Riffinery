// Riffinery - sound picker: built-in synth drums, the sample library (samples/library.js), files, and VST instruments.
'use strict';

const LIB_LOADING = new Map();
// load a library sample into App.samples under id "lib:<file>"
function loadLib(f) {
  const id = 'lib:' + f;
  if (App.samples.has(id)) return Promise.resolve(id);
  if (LIB_LOADING.has(id)) return LIB_LOADING.get(id);
  const p = (async () => {
    ensureAudio();
    const r = await fetch('samples/' + f);
    if (!r.ok) throw new Error('missing sample ' + f);
    const buf = await App.ctx.decodeAudioData(await r.arrayBuffer());
    const n = buf.length, mono = new Float32Array(n);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / buf.numberOfChannels; }
    App.samples.set(id, { id, data: mono, rate: buf.sampleRate, name: f });
    return id;
  })();
  LIB_LOADING.set(id, p);
  p.catch(() => LIB_LOADING.delete(id));
  return p;
}

function soundLabel(ch) {
  if (ch.vst) return 'VST · ' + ch.vst.name;
  if (ch.inst) return ch.inst.n + ' <span class="note">(' + ch.inst.p + ')</span>';
  if (ch.lib) return ch.lib.n + ' <span class="note">(' + ch.lib.p + ')</span>';
  if (ch.type === 'sample') { const s = App.samples.get(ch.sampleId); return 'File · ' + (s ? s.name : 'missing'); }
  return (Voices.TYPES[ch.type] ? Voices.TYPES[ch.type].label : ch.type) + ' <span class="note">(synth)</span>';
}

function applySynth(ch, type) {
  pushUndo();
  ch.type = type; delete ch.lib; delete ch.vst; delete ch.inst; ch.sampleId = null;
  if (ch.params.decay === 1 && ch.params.tone === 1) ch.params = { tune: 0, decay: 0.5, tone: 0.5, drive: 0, snap: 0.5 };
  changed('all'); hear(ch);
}
async function applyLib(ch, cat, it) {
  try {
    const id = await loadLib(it.f);
    pushUndo();
    ch.type = 'sample'; ch.sampleId = id; ch.lib = { cat, f: it.f, n: it.n, p: it.p }; delete ch.vst; delete ch.inst;
    ch.params = { tune: 0, decay: 1, tone: 1, drive: 0, snap: 0.5 };
    changed('all'); hear(ch);
  } catch (e) { alert('Could not load sample: ' + e.message); }
}
async function applyVst(ch, p) {
  try {
    const slot = await Bridge.slotFor(p.path);
    await vstRenderToChannel(p.path, p.name, slot, { note: 60, velocity: 110, length: 0.5, tail: 1.5 }, ch);
    delete ch.lib; delete ch.inst;
    changed('all'); hear(ch);
  } catch (e) { alert('VST: ' + e.message + (Bridge.st.online ? '' : ' (start tools\\start_vst_bridge.bat first)')); }
}

// the menu: one submenu per sound type, each with the synth version + every library sample
function soundMenu(anchor, ch) {
  Menu.open(anchor, m => {
    if (instList().length) {
      Menu.head(m, 'Instruments (for the piano roll)');
      instMenu(m, ch);
      Menu.sep(m);
    }
    Menu.head(m, 'Drum sounds');
    for (const [type, T] of Object.entries(Voices.TYPES)) {
      const libs = (typeof LIBRARY !== 'undefined' && LIBRARY[type]) || [];
      const current = (ch.type === type && !ch.vst) || (ch.lib && ch.lib.cat === type);
      Menu.sub(m, T.label + (libs.length ? ` <span class="note">${libs.length + 1}</span>` : ''), sm => {
        Menu.head(sm, 'Built-in synth');
        Menu.item(sm, T.label + ' (synth, tweakable)', () => applySynth(ch, type), { keep: true, on: ch.type === type && !ch.lib && !ch.vst });
        let pack = '';
        for (const it of libs) {
          if (it.p !== pack) { pack = it.p; Menu.head(sm, pack); }
          const d = Menu.item(sm, it.n, () => { applyLib(ch, type, it); sm.querySelectorAll('.mi.on').forEach(x => x.classList.remove('on')); d.classList.add('on'); }, { keep: true, on: ch.lib && ch.lib.f === it.f });
        }
        Menu.sep(sm);
        Menu.head(sm, 'Click to try; the menu stays open');
      }, { on: current });
    }
    Menu.sep(m);
    Menu.sub(m, 'VST instrument', sm => {
      if (!Bridge.st.online) { Menu.item(sm, 'VST bridge is offline. Start tools\\start_vst_bridge.bat', () => {}, { disabled: true }); return; }
      Menu.head(sm, 'Renders through the plugin');
      for (const p of Bridge.st.plugins) if (!/effects?$/i.test(p.name)) Menu.item(sm, p.name, () => applyVst(ch, p), { on: ch.vst && ch.vst.path === p.path });
    }, { icon: ICONS.plug, on: !!ch.vst });
    Menu.item(m, 'Sample from file…', () => pickSample(ch), { icon: ICONS.plus });
    Menu.item(m, AudioIn.st.sample ? '■ Stop recording' : '● Record from audio input…', () => AudioIn.toggleSample(ch));
  });
}

// button that shows the current sound and opens the menu
function soundButton(ch) {
  const b = btn(`<span class="sbl">${soundLabel(ch)}</span><span class="caret">▾</span>`, 'Pick a sound: synth drums, library samples, VST', e => soundMenu(e.currentTarget, ch), 'soundbtn');
  return b;
}

async function restoreLibSamples() {
  const need = P().channels.filter(c => c.lib && !App.samples.has(c.sampleId));
  if (!need.length) return;
  await Promise.all(need.map(c => loadLib(c.lib.f).catch(() => null)));
  changed('all');
}
