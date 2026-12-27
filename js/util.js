// Riffinery - small shared helpers: DOM, menus, icons.
'use strict';

const $ = s => document.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };

// ---------- popup menus ----------
const Menu = (() => {
  let node = null, subs = [];
  function closeSubs(level) { while (subs.length > level) { const m = subs.pop(); if (m._owner) m._owner.classList.remove('open'); m.remove(); } }
  function close() { closeSubs(0); if (node) { node.remove(); node = null; document.removeEventListener('pointerdown', outside, true); } }
  function outside(e) { if (node && !node.contains(e.target) && !subs.some(m => m.contains(e.target))) close(); }
  // anchor: element or {x, y}
  function open(anchor, build) {
    close();
    node = el('div', 'menu');
    document.body.appendChild(node);
    build(node);
    let x, y, below;
    if (anchor instanceof Element) { const r = anchor.getBoundingClientRect(); x = r.left; y = r.bottom + 3; below = r.top - 3; }
    else { x = anchor.x; y = anchor.y; below = anchor.y; }
    const w = node.offsetWidth, h = node.offsetHeight;
    node.style.left = Math.max(4, Math.min(window.innerWidth - w - 6, x)) + 'px';
    node.style.top = (y + h + 6 > window.innerHeight ? Math.max(4, below - h) : y) + 'px';
    setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
    return node;
  }
  function item(parent, html, fn, opts) {
    opts = opts || {};
    const d = el('div', 'mi' + (opts.disabled ? ' dis' : ''), (opts.icon ? `<span class="mic">${opts.icon}</span>` : (opts.color ? '<span class="dot"></span>' : '')) + `<span class="mtx">${html}</span>` + (opts.key ? `<span class="mk">${opts.key}</span>` : ''));
    if (opts.color) d.style.setProperty('--c', opts.color);
    if (!opts.disabled) d.onclick = () => { if (!opts.keep) close(); fn(d); };
    d.onmouseenter = () => closeSubs(parent._level || 0);
    if (opts.on) d.classList.add('on');
    parent.appendChild(d);
    return d;
  }
  // an item that opens a submenu on hover; build(menuNode) fills it
  function sub(parent, html, build, opts) {
    opts = opts || {};
    const level = parent._level || 0;
    const d = el('div', 'mi sub' + (opts.on ? ' on' : ''), (opts.icon ? `<span class="mic">${opts.icon}</span>` : (opts.color ? '<span class="dot"></span>' : '')) + `<span class="mtx">${html}</span><span class="mk">▸</span>`);
    if (opts.color) d.style.setProperty('--c', opts.color);
    const show = () => {
      if (d.classList.contains('open')) return;
      closeSubs(level);
      const m = el('div', 'menu submenu');
      m._level = level + 1; m._owner = d;
      document.body.appendChild(m);
      build(m);
      const r = d.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
      m.style.left = (r.right + w + 4 > window.innerWidth ? Math.max(4, r.left - w + 2) : r.right - 2) + 'px';
      m.style.top = Math.max(4, Math.min(window.innerHeight - h - 6, r.top - 5)) + 'px';
      d.classList.add('open');
      subs.push(m);
    };
    d.onmouseenter = show;
    d.onclick = show;
    parent.appendChild(d);
    return d;
  }
  function head(parent, text, color) { const d = el('div', 'mh', text); if (color) d.style.setProperty('--c', color); parent.appendChild(d); }
  function sep(parent) { parent.appendChild(el('div', 'msep')); }
  return { open, close, item, sub, head, sep };
})();

// ---------- icons (16px line icons) ----------
const ICONS = (() => {
  const s = p => `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${p}</svg>`;
  return {
    topbar: s('<path d="M8 1.5l4.5 6.5L8 14.5 3.5 8z" fill="currentColor" stroke="none"/>'),
    rack: s('<rect x="1.5" y="2" width="3" height="3"/><rect x="6.5" y="2" width="3" height="3"/><rect x="11.5" y="2" width="3" height="3"/><rect x="1.5" y="7" width="3" height="3"/><rect x="6.5" y="7" width="3" height="3"/><rect x="11.5" y="7" width="3" height="3" fill="currentColor"/><rect x="1.5" y="12" width="3" height="2"/><rect x="6.5" y="12" width="3" height="2" fill="currentColor"/>'),
    master: s('<path d="M3 13V8M3 5V3M8 13v-2M8 8V3M13 13V9M13 6V3"/><path d="M1.5 6.5h3M6.5 9.5h3M11.5 7.5h3"/>'),
    inspector: s('<path d="M10.5 2.5a3 3 0 00-3.9 3.9L2.2 10.8a1.3 1.3 0 001.9 1.9l4.4-4.4a3 3 0 003.9-3.9l-1.8 1.8-1.6-.3-.3-1.6z"/>'),
    playlist: s('<rect x="1.5" y="2.5" width="6" height="3" rx=".5" fill="currentColor"/><rect x="5.5" y="6.5" width="9" height="3" rx=".5"/><rect x="2.5" y="10.5" width="5" height="3" rx=".5"/><rect x="9" y="10.5" width="5" height="3" rx=".5" fill="currentColor"/>'),
    pianoroll: s('<rect x="1.5" y="1.5" width="13" height="13" rx="1"/><path d="M1.5 5h4M1.5 8.5h4M1.5 12h4M5.5 1.5v13"/><path d="M8 4h4M10 7.5h3.5M8.5 11h3" stroke-width="2"/>'),
    help: s('<circle cx="8" cy="8" r="6.5"/><path d="M6.2 6a1.9 1.9 0 113 1.5c-.7.4-1.2.9-1.2 1.7M8 11.5v.2"/>'),
    split: s('<rect x="1.5" y="2.5" width="13" height="11" rx="1"/><path d="M8 2.5v11"/>'),
    hsplit: s('<rect x="1.5" y="2.5" width="13" height="11" rx="1"/><path d="M1.5 8h13"/>'),
    max: s('<path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"/>'),
    close: s('<path d="M4 4l8 8M12 4l-8 8"/>'),
    draw: s('<path d="M2.5 13.5l1-3.5 7.5-7.5 2.5 2.5L6 12.5z"/><path d="M9.5 4l2.5 2.5"/>'),
    select: s('<path d="M2 2h3M7 2h2M11 2h3v3M14 7v2M14 11v3h-3M9 14H7M5 14H2v-3M2 9V7M2 5V2"/>'),
    plus: s('<path d="M8 3v10M3 8h10"/>'),
    clone: s('<rect x="5" y="5" width="9" height="9" rx="1"/><path d="M11 5V3a1 1 0 00-1-1H3a1 1 0 00-1 1v7a1 1 0 001 1h2"/>'),
    rename: s('<path d="M2 13h12M4 10.5l6.5-6.5 2 2L6 12.5H4z"/>'),
    plug: s('<path d="M5.5 1.5v3M10.5 1.5v3M3.5 4.5h9v3a4.5 4.5 0 01-9 0z"/><path d="M8 12v2.5"/>'),
    midi: s('<circle cx="8" cy="8" r="6.5"/><circle cx="5" cy="8" r=".8" fill="currentColor"/><circle cx="11" cy="8" r=".8" fill="currentColor"/><circle cx="6" cy="5.2" r=".8" fill="currentColor"/><circle cx="10" cy="5.2" r=".8" fill="currentColor"/><circle cx="8" cy="4.3" r=".8" fill="currentColor"/><path d="M6.5 12.5h3"/>'),
    gear: s('<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>'),
    library: s('<path d="M2 2.5h2.5v11H2zM5.5 2.5H8v11H5.5z"/><path d="M9.3 3.2l2.4-.7 2.6 10.6-2.4.7z"/>'),
    trash: s('<path d="M3 4.5h10M6.5 4.5V2.5h3v2M4.5 4.5l.7 9h5.6l.7-9"/>'),
  };
})();

// ---------- in-page dialogs (some browsers, like Claude's built-in one, block prompt/confirm/alert) ----------
// act: optional {label, fn, cls} adds a button (e.g. Undo)
function toast(msg, ms, act) {
  let box = document.querySelector('.toasts');
  if (!box) { box = el('div', 'toasts'); document.body.appendChild(box); }
  const t = el('div', 'toast' + (act && act.cls ? ' ' + act.cls : ''));
  const tx = el('span', 'ttx'); tx.textContent = msg; t.appendChild(tx);
  if (act) { const b = el('button', 'tact', act.label); b.onclick = e => { e.stopPropagation(); t.remove(); act.fn(); }; t.appendChild(b); }
  t.onclick = () => t.remove();
  box.appendChild(t);
  setTimeout(() => t.classList.add('out'), ms || 5000);
  setTimeout(() => t.remove(), (ms || 5000) + 400);
}
window.alert = m => toast(String(m), 7000);
function dialogBox(title, body, okLabel) {
  return new Promise(res => {
    const md = el('div', 'modal'), b = el('div', 'box ask');
    b.appendChild(el('h3', '', title));
    if (body) b.appendChild(body);
    const row = el('div', 'btnrow');
    const done = v => { md.remove(); window.removeEventListener('keydown', key, true); res(v); };
    const ok = btn(okLabel || 'OK', '', () => done(true), 'accent'), cancel = btn('Cancel', '', () => done(false));
    row.appendChild(cancel); row.appendChild(ok); b.appendChild(row);
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } else if (e.key === 'Enter') { e.stopPropagation(); e.preventDefault(); done(true); } };
    window.addEventListener('keydown', key, true);
    md.onpointerdown = e => { if (e.target === md) done(false); };
    md.appendChild(b); document.body.appendChild(md);
    setTimeout(() => { const i = b.querySelector('input'); if (i) { i.focus(); i.select(); } else ok.focus(); }, 0);
  });
}
// resolves to the text, or null when cancelled
async function askText(title, value) {
  const inp = el('input', 'txt'); inp.value = value || ''; inp.style.width = '100%';
  return (await dialogBox(title, inp)) ? inp.value.trim() || null : null;
}
const askConfirm = (msg, okLabel) => dialogBox(msg, null, okLabel);
