// Riffinery - multi-sampled instruments (samples/instruments.js: piano, orchestra, synths, pads...).
// A channel with ch.inst plays the nearest recorded note, re-pitched, for each piano-roll note.
// It also keeps ch.type 'sample' with the zone nearest C4 as its one-shot, so step rows, previews and
// everything else that understands samples keeps working.
'use strict';

const INST_CATS = {
  keys: 'Keys & Piano', strings: 'Strings', brass: 'Brass', woodwinds: 'Woodwinds', choir: 'Choir & Voice',
  mallets: 'Mallets & Bells', guitar: 'Guitars', bass: 'Bass', synth: 'Synth Leads & Basses', pads: 'Pads',
  fx: 'Cinematic FX', perc: 'Pitched Percussion', world: 'World',
};
const instList = () => (typeof INSTRUMENTS !== 'undefined' ? INSTRUMENTS : []);
const instById = id => instList().find(i => i.id === id);

const InstBank = (() => {
  const banks = new Map(), loading = new Map();
  async function load(id) {
    if (banks.has(id)) return banks.get(id);
    if (loading.has(id)) return loading.get(id);
    const def = instById(id);
    if (!def) throw new Error('unknown instrument ' + id);
    const p = (async () => {
      ensureAudio();
      const all = await Promise.all(def.z.map(async ([k, f]) => {
        const r = await fetch('samples/' + f);
        if (!r.ok) throw new Error('missing ' + f);
        const b = await App.ctx.decodeAudioData(await r.arrayBuffer()).catch(() => null);
        if (!b) { console.warn('Skipped an unreadable note file: ' + f); return null; } // the notes next to it fill in
        const L = b.getChannelData(0), R = b.numberOfChannels > 1 ? b.getChannelData(1) : L;
        return { k, L, R, sr: b.sampleRate };
      }));
      const zones = all.filter(Boolean);
      if (!zones.length) throw new Error('no readable notes in ' + id);
      const bank = { id, def, zones, rel: def.rel || 0.25, g: def.g || 1 };
      // one-shot at C4 for step rows, previews and the waveform
      const z = nearest(bank, 60), ratio = Math.pow(2, (60 - z.k) / 12);
      const n = Math.floor((z.L.length - 1) / ratio), mono = new Float32Array(n);
      for (let i = 0; i < n; i++) { const x = i * ratio, i0 = x | 0, f = x - i0; mono[i] = ((z.L[i0] + (z.L[i0 + 1] - z.L[i0]) * f) + (z.R[i0] + (z.R[i0 + 1] - z.R[i0]) * f)) * 0.5 * bank.g; }
      App.samples.set('inst:' + id, { id: 'inst:' + id, data: mono, rate: z.sr, name: def.n });
      banks.set(id, bank);
      loading.delete(id);
      return bank;
    })();
    loading.set(id, p);
    p.catch(() => loading.delete(id));
    return p;
  }
  function nearest(bank, key) {
    let best = bank.zones[0];
    for (const z of bank.zones) if (Math.abs(z.k - key) < Math.abs(best.k - key) || (Math.abs(z.k - key) === Math.abs(best.k - key) && z.k > best.k)) best = z;
    return best;
  }
  // mix one note into L/R (wrapping at N). gate/start in samples at rate sr.
  function mixNote(bank, key, vel, start, gate, rel, sr, L, R, N, wrap) {
    const z = nearest(bank, key);
    const ratio = Math.pow(2, (key - z.k) / 12) * z.sr / sr;
    const relN = Math.max(1, Math.round(rel * sr));
    const len = Math.min(gate + relN, Math.floor((z.L.length - 2) / ratio));
    const g = vel * (0.5 + 0.5 * vel) * bank.g;
    const atk = Math.round(sr * 0.002);
    for (let i = 0; i < len; i++) {
      let f = i > gate ? 1 - (i - gate) / relN : 1;
      if (i < atk) f *= i / atk;
      const x = i * ratio, i0 = x | 0, fr = x - i0;
      let k = start + i;
      if (wrap) k %= N; else if (k >= N) break;
      L[k] += (z.L[i0] + (z.L[i0 + 1] - z.L[i0]) * fr) * f * g;
      R[k] += (z.R[i0] + (z.R[i0 + 1] - z.R[i0]) * fr) * f * g;
    }
  }
  return { load, get: id => banks.get(id), loaded: id => banks.has(id), mixNote, nearest };
})();

// ---------- choosing an instrument ----------
async function applyInst(ch, it, opts) {
  opts = opts || {};
  try {
    await InstBank.load(it.id);
    pushUndo();
    ch.type = 'sample'; ch.sampleId = 'inst:' + it.id;
    ch.inst = { id: it.id, n: it.n, p: it.p };
    delete ch.lib; delete ch.vst;
    ch.params = { tune: 0, decay: 0.5, tone: 1, drive: 0, snap: 0.5 };
    if (opts.rename !== false && (/^(Sample|Channel|Instrument)/.test(ch.name) || ch.autoName)) { ch.name = it.n.slice(0, 24); ch.autoName = true; }
    changed('all');
    if (!opts.quiet) hear(ch);
  } catch (e) { alert('Could not load instrument: ' + e.message); }
}

// submenus "Instruments ▸ <category> ▸ <instrument>"
function instMenu(m, ch, onPick) {
  const byCat = {};
  for (const it of instList()) (byCat[it.cat] = byCat[it.cat] || []).push(it);
  for (const [cat, label] of Object.entries(INST_CATS)) {
    const items = byCat[cat];
    if (!items) continue;
    Menu.sub(m, `${label} <span class="note">${items.length}</span>`, sm => {
      let pack = '';
      for (const it of items) {
        if (it.p !== pack) { pack = it.p; Menu.head(sm, pack); }
        const d = Menu.item(sm, it.n, () => {
          (onPick || (x => applyInst(ch, x)))(it);
          sm.querySelectorAll('.mi.on').forEach(x => x.classList.remove('on')); d.classList.add('on');
        }, { keep: !!ch, on: ch && ch.inst && ch.inst.id === it.id });
      }
    }, { on: ch && ch.inst && instById(ch.inst.id) && instById(ch.inst.id).cat === cat });
  }
}

// a new channel already in piano-roll mode
async function newInstChannel(it) {
  pushUndo();
  const ch = makeChannel({ type: 'sample', name: it.n.slice(0, 24), params: { tune: 0, decay: 0.5, tone: 1, drive: 0, snap: 0.5 } }, P().channels.length);
  ch.vol = 0.75;
  P().channels.push(ch); ensureRows();
  App.sel = { kind: 'chan', id: ch.id };
  await applyInst(ch, it, { rename: false, quiet: true });
  toPiano(ch);
  changed('all');
  openPianoRoll(ch);
  return ch;
}

async function restoreInstruments() {
  const need = P().channels.filter(c => c.inst && !InstBank.loaded(c.inst.id));
  if (!need.length) return;
  await Promise.all(need.map(c => InstBank.load(c.inst.id).catch(() => null)));
  changed('all');
}
