// Riffinery - Library panel: drum library, VST plugins, your own sound folders and favourites.
// Click = preview, double-click / Enter = load into the selected channel, drag onto a channel = replace its
// sound, drag onto empty rack space = new channel. ★ adds to Favorites; right-click for folders and more.
'use strict';

// ---------- item references ----------
// { kind: 'lib', cat, f, n, p } | { kind: 'inst', id, n, p } | { kind: 'vst', path, name } | { kind: 'user', dir, path, name }
const refKey = r => r.kind + ':' + (r.kind === 'lib' ? r.f : r.kind === 'inst' ? r.id : r.kind === 'vst' ? r.path : r.dir + '/' + r.path);
const refName = r => r.n || r.name;
const AUDIO_EXT = /\.(wav|mp3|ogg|flac|aiff?|m4a|opus|webm)$/i;

const Favs = (() => {
  let data;
  try { data = JSON.parse(localStorage.getItem('tibdaw.favs')); } catch (e) { data = null; }
  if (!data || !data.folders) data = { folders: [{ id: 'fav', name: 'Favorites', items: [] }] };
  const save = () => { localStorage.setItem('tibdaw.favs', JSON.stringify(data)); listeners.forEach(f => f()); };
  const listeners = new Set();
  const folder = id => data.folders.find(f => f.id === id);
  return {
    listeners,
    folders: () => data.folders,
    has: (r, fid) => (fid ? [folder(fid)] : data.folders).some(f => f && f.items.some(i => refKey(i) === refKey(r))),
    add(r, fid) { const f = folder(fid || 'fav'); if (f && !f.items.some(i => refKey(i) === refKey(r))) { f.items.push(r); save(); } },
    remove(r, fid) { for (const f of data.folders) if (!fid || f.id === fid) f.items = f.items.filter(i => refKey(i) !== refKey(r)); save(); },
    toggle(r) { if (this.has(r, 'fav')) this.remove(r, 'fav'); else this.add(r, 'fav'); },
    newFolder(name) { const f = { id: 'F' + Date.now().toString(36), name, items: [] }; data.folders.push(f); save(); return f; },
    rename(fid, name) { const f = folder(fid); if (f) { f.name = name; save(); } },
    delFolder(fid) { if (fid === 'fav') return; data.folders = data.folders.filter(f => f.id !== fid); save(); },
  };
})();

// ---------- your own folders ----------
// Chrome/Edge: a linked folder (File System Access API) that stays linked. Elsewhere: a folder picked for this session.
const UserDirs = (() => {
  const dirs = new Map(); // id -> { id, name, handle?, files: Map(path -> File|handle), tree, state: 'ok'|'needs-permission'|'session' }
  const listeners = new Set();
  const emit = () => listeners.forEach(f => f());
  const canLink = 'showDirectoryPicker' in window;
  const savedList = () => { try { return JSON.parse(localStorage.getItem('tibdaw.dirs')) || []; } catch (e) { return []; } };
  const saveList = () => localStorage.setItem('tibdaw.dirs', JSON.stringify([...dirs.values()].filter(d => d.handle).map(d => ({ id: d.id, name: d.name }))));
  const tree = () => ({ dirs: new Map(), files: [] });
  function addPath(d, path, file) {
    const parts = path.split('/'); let node = d.tree;
    for (let i = 0; i < parts.length - 1; i++) { if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], tree()); node = node.dirs.get(parts[i]); }
    node.files.push({ name: parts[parts.length - 1], path });
    d.files.set(path, file);
  }
  async function walk(d) {
    d.tree = tree(); d.files = new Map(); let n = 0;
    const go = async (h, prefix) => {
      for await (const [name, child] of h.entries()) {
        if (n > 20000) return;
        if (child.kind === 'directory') await go(child, prefix + name + '/');
        else if (AUDIO_EXT.test(name)) { addPath(d, prefix + name, child); n++; }
      }
    };
    await go(d.handle, '');
    d.state = 'ok'; emit();
  }
  async function restore() {
    for (const s of savedList()) {
      const rec = await Store.get('dir:' + s.id).catch(() => null);
      if (!rec || !rec.data) continue;
      const d = { id: s.id, name: s.name, handle: rec.data, files: new Map(), tree: tree(), state: 'needs-permission' };
      dirs.set(d.id, d);
      try { if (await d.handle.queryPermission({ mode: 'read' }) === 'granted') await walk(d); } catch (e) { /* stays needs-permission */ }
    }
    emit();
  }
  async function reconnect(d) {
    try { if (await d.handle.requestPermission({ mode: 'read' }) === 'granted') await walk(d); } catch (e) { alert('Could not open the folder: ' + e.message); }
  }
  async function add() {
    if (canLink) {
      try {
        const handle = await window.showDirectoryPicker({ id: 'tibdaw-sounds', mode: 'read' });
        const d = { id: 'D' + Date.now().toString(36), name: handle.name, handle, files: new Map(), tree: tree(), state: 'loading' };
        dirs.set(d.id, d); emit();
        await Store.put({ id: 'dir:' + d.id, data: handle });
        saveList();
        await walk(d);
      } catch (e) { if (e.name !== 'AbortError') alert('Could not add the folder: ' + e.message); }
      return;
    }
    // fallback: folder upload input (this session only)
    const inp = el('input'); inp.type = 'file'; inp.webkitdirectory = true; inp.multiple = true;
    inp.onchange = () => {
      const files = [...inp.files].filter(f => AUDIO_EXT.test(f.name));
      if (!files.length) { alert('No audio files found in that folder.'); return; }
      const root = (files[0].webkitRelativePath || files[0].name).split('/')[0];
      const d = { id: 'S' + Date.now().toString(36), name: root, files: new Map(), tree: tree(), state: 'session' };
      for (const f of files) addPath(d, (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name, f);
      dirs.set(d.id, d); emit();
    };
    inp.click();
  }
  function remove(id) { dirs.delete(id); saveList(); emit(); }
  async function file(r) {
    const d = dirs.get(r.dir);
    if (!d) throw new Error('That folder is not in the library any more');
    if (d.state === 'needs-permission') await reconnect(d);
    const f = d.files.get(r.path);
    if (!f) throw new Error('File not found: ' + r.path);
    return f.getFile ? f.getFile() : f;
  }
  return { dirs, listeners, add, remove, restore, reconnect, file, canLink };
})();

// ---------- loading things into channels ----------
async function assignRef(ch, r) {
  if (r.kind === 'lib') await applyLib(ch, r.cat, r);
  else if (r.kind === 'inst') { await applyInst(ch, r); if (!rowOf(ch).piano) toPiano(ch); changed('all'); openPianoRoll(ch); }
  else if (r.kind === 'vst') await applyVst(ch, { path: r.path, name: r.name });
  else await loadSampleInto(ch, await UserDirs.file(r));
}
async function newChannelFromRef(r, piano) {
  if (r.kind === 'inst') return newInstChannel(r);
  pushUndo();
  const ch = makeChannel({ type: r.kind === 'lib' ? r.cat : 'sample', name: refName(r).replace(/\.[^.]+$/, '').slice(0, 24), params: { tune: 0, decay: 0.5, tone: 0.5, drive: 0, snap: 0.5 } }, P().channels.length);
  ch.vol = 0.75;
  P().channels.push(ch); ensureRows();
  App.sel = { kind: 'chan', id: ch.id };
  changed('all');
  try { await assignRef(ch, r); } catch (e) { alert(e.message); }
  if (r.kind === 'lib') { ch.name = r.n.slice(0, 24); changed('all'); }
  if (piano) { toPiano(ch); openPianoRoll(ch); }
  return ch;
}
// an instrument track in the playlist: a new channel playing r, its track (inserted at spot.index, or
// bound to the empty track spot.bind) and a first empty 4-bar part at spot.start
async function newTrackFromRef(r, spot) {
  pushUndo();
  const ch = makeChannel({ type: 'sample', name: refName(r).replace(/\.[^.]+$/, '').slice(0, 24), params: { tune: 0, decay: 0.5, tone: 1, drive: 0, snap: 0.5 } }, P().channels.length);
  ch.vol = 0.75;
  P().channels.push(ch); ensureRows();
  const tracks = P().playlist.tracks;
  let t = spot.bind && tracks.find(x => x.id === spot.bind);
  if (t) { t.ch = ch.id; t.name = ch.name; }
  else { t = { id: newId('K'), name: ch.name, mute: false, ch: ch.id }; tracks.splice(Math.min(spot.index, tracks.length), 0, t); }
  const c = newPart(t, spot.start || 0);
  App.plSel = new Set([c.id]);
  if (P().mode !== 'song') { P().mode = 'song'; }
  selectTrack(t, true);
  changed('all');
  try {
    if (r.kind === 'inst') await applyInst(ch, r, { rename: false, quiet: true });
    else if (r.kind === 'vst') await applyVst(ch, { path: r.path, name: r.name });
    else if (r.kind === 'lib') await applyLib(ch, r.cat, r);
    else await loadSampleInto(ch, await UserDirs.file(r));
  } catch (e) { alert(e.message); }
  ch.name = t.name; changed('all');
  return t;
}
// drop from the library: onto a channel replaces its sound, elsewhere makes a new channel
function libDrop(e, ch) {
  const t = e.dataTransfer.getData('application/x-riff');
  if (!t) return false;
  const r = JSON.parse(t);
  if (ch) { select({ kind: 'chan', id: ch.id }); assignRef(ch, r).catch(err => alert(err.message)); }
  else newChannelFromRef(r);
  return true;
}

// ---------- preview ----------
const Preview = (() => {
  let src = null;
  const cache = new Map();
  async function bufferFor(r) {
    const k = refKey(r);
    if (cache.has(k)) return cache.get(k);
    ensureAudio();
    let b;
    if (r.kind === 'inst') {
      // a short arpeggio C4 E4 G4 C5 so you hear the instrument's character across a range
      const bank = await InstBank.load(r.id), sr = App.ctx.sampleRate, step = Math.round(sr * 0.17), N = step * 3 + Math.round(sr * 1.6);
      const L = new Float32Array(N), Rr = new Float32Array(N);
      [60, 64, 67, 72].forEach((k, i) => InstBank.mixNote(bank, k, 0.85, i * step, Math.round(sr * (i === 3 ? 1.0 : 0.45)), bank.rel, sr, L, Rr, N, false));
      b = App.ctx.createBuffer(2, N, sr); b.copyToChannel(L, 0); b.copyToChannel(Rr, 1);
    } else if (r.kind === 'lib') {
      const s = App.samples.get(await loadLib(r.f));
      b = App.ctx.createBuffer(1, s.data.length, s.rate); b.copyToChannel(s.data, 0);
    } else b = await App.ctx.decodeAudioData(await (await UserDirs.file(r)).arrayBuffer());
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    cache.set(k, b);
    return b;
  }
  async function play(r) {
    stop();
    if (r.kind === 'vst') return;
    try {
      const b = await bufferFor(r);
      src = App.ctx.createBufferSource(); src.buffer = b;
      const g = App.ctx.createGain(); g.gain.value = 0.9;
      src.connect(g); g.connect(App.engine.masterIn); src.start();
    } catch (e) { /* unreadable file */ }
  }
  function stop() { if (src) { try { src.stop(); } catch (e) { /* done */ } src = null; } }
  return { play, stop };
})();

// ======================================================================
// EDITOR: Library
// ======================================================================
function createLibrary(area) {
  const ast = area.state;
  ast.open = ast.open || ['fav', 'fav/fav', 'inst'];
  ast.q = ast.q || '';
  const open = new Set(ast.open);
  const body = area.body;
  body.classList.add('libbody');
  const inst = {};
  let rows = [], cur = -1; // visible item rows, for keyboard browsing

  const isOpen = k => open.has(k);
  const toggle = k => { if (open.has(k)) open.delete(k); else open.add(k); ast.open = [...open]; build(); };

  const buildHead = () => {
    const h = area.head; h.innerHTML = '';
    const q = el('input', 'txt libq'); q.placeholder = '🔍 Search sounds, plugins…'; q.value = ast.q;
    q.oninput = () => { ast.q = q.value; build(); };
    q.onkeydown = e => { e.stopPropagation(); if (e.key === 'Escape') { q.value = ''; ast.q = ''; build(); q.blur(); } if (e.key === 'ArrowDown') { q.blur(); App.focusEditor = 'lib'; move(1); } };
    h.appendChild(q);
    h.appendChild(btn(ICONS.plus + ' Folder', 'Add a folder with your own sounds', () => UserDirs.add()));
  };

  // one row in the tree
  const folderRow = (key, depth, label, count, opts) => {
    opts = opts || {};
    const d = el('div', 'lbf' + (opts.top ? ' top' : ''));
    d.style.paddingLeft = (6 + depth * 14) + 'px';
    d.innerHTML = `<span class="tw">${isOpen(key) ? '▾' : '▸'}</span>${opts.icon ? `<span class="lic">${opts.icon}</span>` : ''}<span class="lbn">${label}</span>${count !== undefined ? `<span class="lbc">${count}</span>` : ''}`;
    d.onclick = () => toggle(key);
    if (opts.menu) d.oncontextmenu = e => { e.preventDefault(); Menu.open({ x: e.clientX, y: e.clientY }, opts.menu); };
    if (opts.drop) {
      d.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('application/x-riff')) { e.preventDefault(); d.classList.add('over'); } });
      d.addEventListener('dragleave', () => d.classList.remove('over'));
      d.addEventListener('drop', e => { e.preventDefault(); d.classList.remove('over'); const t = e.dataTransfer.getData('application/x-riff'); if (t) opts.drop(JSON.parse(t)); });
    }
    return d;
  };
  const itemRow = (r, depth, opts) => {
    opts = opts || {};
    const fav = Favs.has(r);
    const d = el('div', 'lbi' + (r.kind === 'vst' ? ' vst' : ''));
    d.style.paddingLeft = (20 + depth * 14) + 'px';
    d.draggable = true;
    const icon = r.kind === 'vst' ? ICONS.plug : r.kind === 'user' ? '♫' : r.kind === 'inst' ? '🎹' : '♪';
    d.innerHTML = `<span class="lic">${icon}</span><span class="lbn">${refName(r)}</span>${opts.sub ? `<span class="lbs">${opts.sub}</span>` : ''}<button class="star ${fav ? 'on' : ''}" title="${fav ? 'Remove from' : 'Add to'} Favorites">${fav ? '★' : '☆'}</button>`;
    d._ref = r;
    d.querySelector('.star').onclick = e => { e.stopPropagation(); Favs.toggle(r); };
    d.onclick = () => { setCur(rows.indexOf(d)); Preview.play(r); };
    d.ondblclick = () => loadIntoSelected(r);
    d.ondragstart = e => { e.dataTransfer.setData('application/x-riff', JSON.stringify(r)); e.dataTransfer.effectAllowed = 'copy'; Preview.stop(); };
    d.oncontextmenu = e => { e.preventDefault(); setCur(rows.indexOf(d)); itemMenu({ x: e.clientX, y: e.clientY }, r, opts.inFolder); };
    rows.push(d);
    return d;
  };
  const itemMenu = (at, r, inFolder) => Menu.open(at, m => {
    Menu.head(m, refName(r));
    const ch = selectedChannel();
    Menu.item(m, ch ? `Load into <b>${ch.name}</b>` : 'Load into selected channel', () => assignRef(ch, r).catch(e => alert(e.message)), { disabled: !ch, key: 'Enter' });
    Menu.item(m, 'Add as new channel', () => newChannelFromRef(r), { icon: ICONS.plus });
    Menu.item(m, 'New channel in the piano roll', () => newChannelFromRef(r, true), { icon: ICONS.pianoroll });
    if (r.kind !== 'vst') Menu.item(m, 'Preview', () => Preview.play(r), { key: 'click' });
    Menu.sep(m);
    Menu.item(m, Favs.has(r, 'fav') ? '★ Remove from Favorites' : '☆ Add to Favorites', () => Favs.toggle(r));
    Menu.sub(m, 'Add to folder', sm => {
      for (const f of Favs.folders()) Menu.item(sm, f.name, () => Favs.add(r, f.id), { on: Favs.has(r, f.id) });
      Menu.sep(sm);
      Menu.item(sm, 'New folder…', () => askText('New folder', 'My kicks').then(n => { if (n) { const f = Favs.newFolder(n.slice(0, 40)); Favs.add(r, f.id); open.add('fav/' + f.id); ast.open = [...open]; } }), { icon: ICONS.plus });
    });
    if (inFolder) Menu.item(m, 'Remove from this folder', () => Favs.remove(r, inFolder), { icon: ICONS.trash });
  });
  const loadIntoSelected = r => {
    const ch = selectedChannel();
    if (ch) assignRef(ch, r).catch(e => alert(e.message)); else newChannelFromRef(r);
  };

  const build = () => {
    const sc = body.scrollTop;
    body.innerHTML = ''; rows = [];
    const q = ast.q.trim().toLowerCase();
    const list = el('div', 'liblist');
    if (q) buildSearch(list, q); else buildTree(list);
    body.appendChild(list);
    body.appendChild(el('div', 'libtip', 'Click to preview · double-click or <kbd>Enter</kbd> loads into the selected channel · drag onto a channel, or onto empty rack space for a new one · <kbd>↑</kbd><kbd>↓</kbd> browse'));
    body.scrollTop = sc;
    if (cur >= rows.length) cur = -1;
    if (cur >= 0) rows[cur].classList.add('cur');
  };

  const buildTree = list => {
    // favourites
    const favCount = Favs.folders().reduce((s, f) => s + f.items.length, 0);
    list.appendChild(folderRow('fav', 0, 'Favorites', favCount, { top: true, icon: '★', menu: m => Menu.item(m, 'New folder…', () => askText('New folder').then(n => { if (n) Favs.newFolder(n.slice(0, 40)); }), { icon: ICONS.plus }) }));
    if (isOpen('fav')) {
      for (const f of Favs.folders()) {
        const k = 'fav/' + f.id;
        list.appendChild(folderRow(k, 1, f.name, f.items.length, {
          icon: '📁', drop: r => Favs.add(r, f.id),
          menu: m => {
            Menu.head(m, f.name);
            Menu.item(m, 'Rename…', () => askText('Rename folder', f.name).then(n => { if (n) Favs.rename(f.id, n.slice(0, 40)); }), { icon: ICONS.rename });
            Menu.item(m, 'New folder…', () => askText('New folder').then(n => { if (n) Favs.newFolder(n.slice(0, 40)); }), { icon: ICONS.plus });
            Menu.item(m, 'Delete folder', () => askConfirm('Delete the folder "' + f.name + '"? (The sounds themselves stay.)', 'Delete').then(y => { if (y) Favs.delFolder(f.id); }), { icon: ICONS.trash, disabled: f.id === 'fav' });
          },
        }));
        if (isOpen(k)) {
          if (!f.items.length) list.appendChild(el('div', 'lbe', f.id === 'fav' ? 'Click ☆ on any sound or plugin to keep it here.' : 'Drag sounds onto this folder, or right-click a sound → Add to folder.'));
          for (const r of f.items) list.appendChild(itemRow(r, 2, { inFolder: f.id, sub: r.kind === 'lib' || r.kind === 'inst' ? r.p : r.kind === 'vst' ? 'VST' : '' }));
        }
      }
    }
    // instruments
    const insts = instList();
    if (insts.length) {
      list.appendChild(folderRow('inst', 0, 'Instruments', insts.length, { top: true, icon: '🎹' }));
      if (isOpen('inst')) {
        for (const [cat, label] of Object.entries(INST_CATS)) {
          const items = insts.filter(i => i.cat === cat);
          if (!items.length) continue;
          const k = 'inst/' + cat;
          list.appendChild(folderRow(k, 1, label, items.length, { icon: '📁' }));
          if (isOpen(k)) for (const it of items) list.appendChild(itemRow({ kind: 'inst', id: it.id, n: it.n, p: it.p }, 2, { sub: it.p }));
        }
      }
    }
    // drum library
    const total = Object.values(LIBRARY).reduce((s, a) => s + a.length, 0);
    list.appendChild(folderRow('lib', 0, 'Drum library', total, { top: true, icon: '🥁' }));
    if (isOpen('lib')) {
      for (const [cat, items] of Object.entries(LIBRARY)) {
        const k = 'lib/' + cat;
        list.appendChild(folderRow(k, 1, Voices.TYPES[cat] ? Voices.TYPES[cat].label : cat, items.length, { icon: '📁' }));
        if (isOpen(k)) for (const it of items) list.appendChild(itemRow({ kind: 'lib', cat, f: it.f, n: it.n, p: it.p }, 2, { sub: it.p }));
      }
    }
    // plugins
    const B = Bridge.st;
    list.appendChild(folderRow('vst', 0, 'VST plugins', B.online ? B.plugins.length : undefined, { top: true, icon: ICONS.plug }));
    if (isOpen('vst')) {
      if (!B.online) list.appendChild(el('div', 'lbe', 'Start the VST bridge (tools\\start_vst_bridge.bat) to see your plugins.'));
      else {
        const inst2 = B.plugins.filter(p => !/effects?$/i.test(p.name)), fx = B.plugins.filter(p => /effects?$/i.test(p.name));
        for (const p of inst2) list.appendChild(itemRow({ kind: 'vst', path: p.path, name: p.name }, 1, { sub: 'instrument' }));
        for (const p of fx) list.appendChild(itemRow({ kind: 'vst', path: p.path, name: p.name }, 1, { sub: 'effect' }));
      }
    }
    // own folders
    list.appendChild(folderRow('my', 0, 'My sounds', UserDirs.dirs.size || undefined, { top: true, icon: '🗂', menu: m => Menu.item(m, 'Add folder…', () => UserDirs.add(), { icon: ICONS.plus }) }));
    if (isOpen('my')) {
      for (const d of UserDirs.dirs.values()) {
        const k = 'my/' + d.id;
        list.appendChild(folderRow(k, 1, d.name + (d.state === 'session' ? ' <span class="note">(this session)</span>' : ''), d.files.size || undefined, {
          icon: '📁', menu: m => {
            Menu.head(m, d.name);
            if (d.handle) Menu.item(m, 'Rescan folder', () => UserDirs.reconnect(d));
            Menu.item(m, 'Remove from the library', () => UserDirs.remove(d.id), { icon: ICONS.trash });
          },
        }));
        if (!isOpen(k)) continue;
        if (d.state === 'needs-permission') {
          const b = btn('Reconnect folder', 'The browser needs your OK again to read this folder', () => UserDirs.reconnect(d), 'accent');
          const w = el('div', 'lbe'); w.appendChild(b); list.appendChild(w); continue;
        }
        if (d.state === 'loading') { list.appendChild(el('div', 'lbe', 'Reading folder…')); continue; }
        const walkTree = (node, prefix, depth) => {
          for (const [name, sub] of [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            const kk = k + '/' + prefix + name;
            list.appendChild(folderRow(kk, depth, name, undefined, { icon: '📁' }));
            if (isOpen(kk)) walkTree(sub, prefix + name + '/', depth + 1);
          }
          for (const f of node.files.slice().sort((a, b) => a.name.localeCompare(b.name))) list.appendChild(itemRow({ kind: 'user', dir: d.id, path: f.path, name: f.name }, depth));
        };
        walkTree(d.tree, '', 2);
      }
      const add = el('div', 'lbe');
      add.appendChild(btn(ICONS.plus + ' Add a folder with your sounds', UserDirs.canLink ? 'Pick a folder; it stays linked' : 'Pick a folder (this browser keeps it for this session; Chrome/Edge keep it linked)', () => UserDirs.add()));
      list.appendChild(add);
    }
  };

  const buildSearch = (list, q) => {
    const hit = s => s.toLowerCase().includes(q);
    let n = 0;
    const group = (label, items) => {
      if (!items.length) return;
      list.appendChild(el('div', 'lbg', `${label} <span class="lbc">${items.length}</span>`));
      for (const [r, sub] of items.slice(0, 300)) { list.appendChild(itemRow(r, 0, { sub })); n++; }
    };
    const favItems = [];
    for (const f of Favs.folders()) for (const r of f.items) if (hit(refName(r))) favItems.push([r, f.name]);
    group('★ Favorites', favItems);
    const libItems = [];
    for (const [cat, items] of Object.entries(LIBRARY)) {
      const catLabel = Voices.TYPES[cat] ? Voices.TYPES[cat].label : cat;
      for (const it of items) if (hit(it.n) || hit(catLabel) || hit(it.p)) libItems.push([{ kind: 'lib', cat, f: it.f, n: it.n, p: it.p }, catLabel + ' · ' + it.p]);
    }
    const instItems = [];
    for (const it of instList()) { const cl = INST_CATS[it.cat] || it.cat; if (hit(it.n) || hit(cl) || hit(it.p)) instItems.push([{ kind: 'inst', id: it.id, n: it.n, p: it.p }, cl + ' · ' + it.p]); }
    group('Instruments', instItems);
    group('Drum library', libItems);
    group('VST plugins', Bridge.st.plugins.filter(p => hit(p.name)).map(p => [{ kind: 'vst', path: p.path, name: p.name }, 'VST']));
    const mine = [];
    for (const d of UserDirs.dirs.values()) for (const path of d.files.keys()) if (hit(path)) mine.push([{ kind: 'user', dir: d.id, path, name: path.split('/').pop() }, d.name + '/' + path.split('/').slice(0, -1).join('/')]);
    group('My sounds', mine);
    if (!n) list.appendChild(el('div', 'lbe', 'Nothing matches “' + ast.q + '”.'));
  };

  // keyboard browsing
  const setCur = i => { rows.forEach(r => r.classList.remove('cur')); cur = i; if (rows[i]) { rows[i].classList.add('cur'); rows[i].scrollIntoView({ block: 'nearest' }); } App.focusEditor = 'lib'; };
  const move = d => { if (!rows.length) return; setCur(Math.max(0, Math.min(rows.length - 1, (cur < 0 ? (d > 0 ? -1 : rows.length) : cur) + d))); Preview.play(rows[cur]._ref); };
  inst.key = e => {
    if (e.key === 'ArrowDown') { move(1); return true; }
    if (e.key === 'ArrowUp') { move(-1); return true; }
    if (e.key === 'Enter' && rows[cur]) { loadIntoSelected(rows[cur]._ref); return true; }
    return false;
  };
  body.addEventListener('pointerdown', () => { App.focusEditor = 'lib'; });

  const refresh = () => build();
  Favs.listeners.add(refresh); UserDirs.listeners.add(refresh); Bridge.listeners.add(refresh);
  inst.destroy = () => { Favs.listeners.delete(refresh); UserDirs.listeners.delete(refresh); Bridge.listeners.delete(refresh); };
  inst.render = k => { if (k === 'all') { buildHead(); build(); } };
  return inst;
}
