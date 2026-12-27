// Riffinery - Blender-style screen areas.
// Modelled on Blender's editors/screen (screen_ops.cc, screen_edit.cc, screen_geometry.cc):
//  * the screen is a set of rectangular areas that tile the window (stored as 0..1 fractions)
//  * drag an edge to resize: every connected, collinear edge moves with it (like Blender's area_move)
//  * drag a corner "action zone" inward to split, outward into a neighbour to join, Ctrl+drag to swap
//  * joining aligns nearly-matching edges (AREAJOINTOLERANCE) or carves the neighbour when it is larger
//  * header: editor-type menu, right-click for Split / Maximize / Close, mouse wheel scrolls it sideways
//  * Ctrl+Space toggles maximize on the area under the mouse
'use strict';

class Screen {
  constructor(root, editors, layout, onLayoutChange) {
    this.root = root;
    this.editors = editors; // type -> {label, icon, create(area) -> {header, body, render(kind), frame(state), destroy()}}
    this.areas = layout.areas.map(a => Object.assign({}, a));
    this.maxId = null;
    this.onLayoutChange = onLayoutChange || (() => {});
    this.nodes = new Map(); // area id -> {el, head, ctx, body, inst, type}
    this.overlay = el('div', 'scr-ovl');
    this.root.appendChild(this.overlay);
    this.hover = null;
    this.gap = 2;
    this.bind();
    this.layout();
    window.addEventListener('resize', () => this.layout());
  }

  // ---------- geometry helpers ----------
  get W() { return this.root.clientWidth; }
  get H() { return this.root.clientHeight; }
  static eq(a, b) { return Math.abs(a - b) < 1e-4; }
  px(a) { return { l: a.x0 * this.W, t: a.y0 * this.H, r: a.x1 * this.W, b: a.y1 * this.H }; }
  areaAt(x, y) {
    const fx = x / this.W, fy = y / this.H;
    return this.areas.find(a => fx >= a.x0 && fx < a.x1 && fy >= a.y0 && fy < a.y1) || null;
  }
  local(e) { const r = this.root.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  minW() { return 90 / this.W; }
  minH() { return 30 / this.H; }
  tidy() { for (const a of this.areas) for (const k of ['x0', 'y0', 'x1', 'y1']) a[k] = Math.round(a[k] * 1e5) / 1e5; }
  newId() { return 'A' + Math.random().toString(36).slice(2, 8); }

  // ---------- DOM ----------
  layout() {
    const g = this.gap;
    const live = new Set();
    for (const a of this.areas) {
      live.add(a.id);
      let n = this.nodes.get(a.id);
      if (!n || n.type !== a.type) { if (n) this.destroyNode(a.id); n = this.makeNode(a); }
      const hidden = this.maxId && this.maxId !== a.id;
      n.el.style.display = hidden ? 'none' : '';
      const p = this.maxId === a.id ? { l: 0, t: 0, r: this.W, b: this.H } : this.px(a);
      Object.assign(n.el.style, { left: (p.l + g) + 'px', top: (p.t + g) + 'px', width: Math.max(0, p.r - p.l - 2 * g) + 'px', height: Math.max(0, p.b - p.t - 2 * g) + 'px' });
      n.el.classList.toggle('maxed', this.maxId === a.id);
    }
    for (const id of [...this.nodes.keys()]) if (!live.has(id)) this.destroyNode(id);
  }

  makeNode(a) {
    const E = this.editors[a.type] || this.editors[Object.keys(this.editors)[0]];
    const n = { type: a.type };
    n.el = el('div', 'area');
    n.el.dataset.area = a.id;
    n.head = el('div', 'ahead');
    const tb = el('button', 'atype', `${E.icon}<span class="caret">▾</span>`);
    tb.title = E.label + ' (click to change editor)';
    tb.onclick = () => this.typeMenu(tb, a.id);
    n.head.appendChild(tb);
    n.title = el('span', 'atitle', E.label);
    n.head.appendChild(n.title);
    n.ctx = el('div', 'actx');
    n.head.appendChild(n.ctx);
    n.body = el('div', 'abody');
    n.el.appendChild(n.head);
    n.el.appendChild(n.body);
    for (const c of ['tl', 'tr', 'bl', 'br']) {
      const z = el('div', 'az az-' + c);
      z.title = 'Drag inward to split, outward to join, Ctrl+drag to swap';
      z.onpointerdown = e => this.zoneDown(e, a.id);
      n.el.appendChild(z);
    }
    // wheel over the header scrolls its contents sideways, like Blender
    n.head.addEventListener('wheel', e => { if (n.ctx.scrollWidth > n.ctx.clientWidth) { e.preventDefault(); n.ctx.scrollLeft += e.deltaY || e.deltaX; } }, { passive: false });
    n.head.addEventListener('contextmenu', e => { if (e.target.closest('select,input')) return; e.preventDefault(); this.headerMenu(e, a.id); });
    n.el.addEventListener('pointerenter', () => { this.hover = a.id; });
    this.root.appendChild(n.el);
    n.inst = E.create({ id: a.id, head: n.ctx, body: n.body, state: a.state || (a.state = {}), title: t => { n.title.textContent = t; } });
    if (E.bodyless) n.el.classList.add('bodyless');
    this.nodes.set(a.id, n);
    if (n.inst.render) n.inst.render('all');
    return n;
  }

  destroyNode(id) {
    const n = this.nodes.get(id);
    if (!n) return;
    if (n.inst.destroy) n.inst.destroy();
    n.el.remove();
    this.nodes.delete(id);
  }

  renderAll(kind) { for (const n of this.nodes.values()) if (n.inst.render) n.inst.render(kind || 'all'); }
  frame(state) { for (const n of this.nodes.values()) if (n.inst.frame && n.el.style.display !== 'none') n.inst.frame(state); }
  instances(type) { return [...this.nodes.values()].filter(n => n.type === type).map(n => n.inst); }
  commit() { this.tidy(); this.layout(); this.onLayoutChange(this.serialize()); }
  serialize() { return { areas: this.areas.map(a => ({ id: a.id, type: a.type, x0: a.x0, y0: a.y0, x1: a.x1, y1: a.y1, state: a.state })) }; }

  // ---------- menus ----------
  typeMenu(anchor, id) {
    Menu.open(anchor, m => {
      Menu.head(m, 'Editor type');
      for (const [type, E] of Object.entries(this.editors)) {
        Menu.item(m, E.label, () => { const a = this.areas.find(x => x.id === id); a.type = type; a.state = {}; this.commit(); }, { icon: E.icon });
      }
    });
  }

  headerMenu(e, id) {
    Menu.open({ x: e.clientX, y: e.clientY }, m => {
      Menu.head(m, 'Area');
      Menu.item(m, 'Vertical Split', () => this.interactiveSplit(id, 'v'), { icon: ICONS.split });
      Menu.item(m, 'Horizontal Split', () => this.interactiveSplit(id, 'h'), { icon: ICONS.hsplit });
      Menu.sep(m);
      Menu.item(m, this.maxId ? 'Back to Previous' : 'Toggle Maximize Area', () => this.toggleMax(id), { icon: ICONS.max, key: 'Ctrl Space' });
      Menu.sep(m);
      Menu.item(m, 'Close Area', () => this.closeArea(id), { icon: ICONS.close, disabled: this.areas.length < 2 || !!this.maxId });
    });
  }

  toggleMax(id) { this.maxId = this.maxId ? null : id; this.layout(); this.renderAll('layout'); }

  // ---------- split ----------
  split(id, dir, at) {
    const a = this.areas.find(x => x.id === id);
    if (!a) return null;
    const b = { id: this.newId(), type: a.type, state: JSON.parse(JSON.stringify(a.state || {})) };
    if (dir === 'v') { // vertical line: left/right
      if (at - a.x0 < this.minW() || a.x1 - at < this.minW()) return null;
      Object.assign(b, { x0: at, y0: a.y0, x1: a.x1, y1: a.y1 }); a.x1 = at;
    } else {
      if (at - a.y0 < this.minH() || a.y1 - at < this.minH()) return null;
      Object.assign(b, { x0: a.x0, y0: at, x1: a.x1, y1: a.y1 }); a.y1 = at;
    }
    this.areas.push(b);
    this.commit();
    return b;
  }

  interactiveSplit(id, dir) {
    const a = this.areas.find(x => x.id === id);
    const line = el('div', 'scr-line ' + dir);
    this.overlay.appendChild(line);
    this.overlay.classList.add('active');
    const p = this.px(a);
    const place = (x, y) => {
      if (dir === 'v') { const cx = Math.max(p.l + 20, Math.min(p.r - 20, x)); Object.assign(line.style, { left: cx + 'px', top: p.t + 'px', height: (p.b - p.t) + 'px', width: '2px' }); return cx / this.W; }
      const cy = Math.max(p.t + 20, Math.min(p.b - 20, y)); Object.assign(line.style, { top: cy + 'px', left: p.l + 'px', width: (p.r - p.l) + 'px', height: '2px' }); return cy / this.H;
    };
    let at = place((p.l + p.r) / 2, (p.t + p.b) / 2);
    const move = e => { const q = this.local(e); at = place(q.x, q.y); };
    const end = ok => {
      this.overlay.removeEventListener('pointermove', move);
      this.overlay.removeEventListener('pointerdown', down);
      window.removeEventListener('keydown', key);
      line.remove(); this.overlay.classList.remove('active');
      if (ok) this.split(id, dir, at);
    };
    const down = e => { e.preventDefault(); end(e.button === 0); };
    const key = e => { if (e.key === 'Escape') end(false); };
    this.overlay.addEventListener('pointermove', move);
    this.overlay.addEventListener('pointerdown', down);
    window.addEventListener('keydown', key);
  }

  // ---------- join ----------
  // where is b relative to a? like Blender's area_getorientation
  orientation(a, b) {
    const E = Screen.eq;
    const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (E(a.y0, b.y1) && ox > 1e-4) return 'n';
    if (E(a.y1, b.y0) && ox > 1e-4) return 's';
    if (E(a.x0, b.x1) && oy > 1e-4) return 'w';
    if (E(a.x1, b.x0) && oy > 1e-4) return 'e';
    return null;
  }

  // plan for area `a` taking over neighbour `b`. Returns {absorb: rect, rest: [rects], align: [axis, from, to][]} or null
  joinPlan(a, b) {
    const dir = this.orientation(a, b);
    if (!dir) return null;
    const vertEdge = dir === 'e' || dir === 'w'; // shared edge is vertical -> spans in y
    const [a0, a1, b0, b1] = vertEdge ? [a.y0, a.y1, b.y0, b.y1] : [a.x0, a.x1, b.x0, b.x1];
    const tol = vertEdge ? 14 / this.H : 14 / this.W;
    const align = [];
    let s0 = b0, s1 = b1;
    if (Math.abs(a0 - b0) < tol) { if (!Screen.eq(a0, b0)) align.push([vertEdge ? 'y' : 'x', b0, a0]); s0 = a0; }
    if (Math.abs(a1 - b1) < tol) { if (!Screen.eq(a1, b1)) align.push([vertEdge ? 'y' : 'x', b1, a1]); s1 = a1; }
    // neighbour must cover our whole side (after alignment); leftovers of a bigger neighbour stay behind
    if (s0 > a0 + 1e-4 || s1 < a1 - 1e-4) return null;
    const rest = [];
    const mk = (lo, hi) => vertEdge ? { x0: b.x0, x1: b.x1, y0: lo, y1: hi } : { y0: b.y0, y1: b.y1, x0: lo, x1: hi };
    if (a0 - s0 > 1e-4) rest.push(mk(s0, a0));
    if (s1 - a1 > 1e-4) rest.push(mk(a1, s1));
    const absorb = mk(a0, a1);
    return { dir, absorb, rest, align };
  }

  join(aId, bId) {
    const a = this.areas.find(x => x.id === aId), b = this.areas.find(x => x.id === bId);
    const plan = a && b && this.joinPlan(a, b);
    if (!plan) return false;
    // snap nearly-aligned edges screen-wide, like screen_verts_halign/valign
    for (const [axis, from, to] of plan.align) for (const x of this.areas) {
      if (axis === 'x') { if (Screen.eq(x.x0, from)) x.x0 = to; if (Screen.eq(x.x1, from)) x.x1 = to; }
      else { if (Screen.eq(x.y0, from)) x.y0 = to; if (Screen.eq(x.y1, from)) x.y1 = to; }
    }
    const fresh = this.joinPlan(a, b) || plan;
    const r = fresh.absorb;
    a.x0 = Math.min(a.x0, r.x0); a.y0 = Math.min(a.y0, r.y0); a.x1 = Math.max(a.x1, r.x1); a.y1 = Math.max(a.y1, r.y1);
    this.areas.splice(this.areas.indexOf(b), 1);
    fresh.rest.forEach((rr, i) => this.areas.push(Object.assign({ id: i === 0 ? b.id : this.newId(), type: b.type, state: b.state }, rr)));
    this.commit();
    return true;
  }

  closeArea(id) {
    const a = this.areas.find(x => x.id === id);
    // a neighbour that exactly shares a full side takes the space (Blender: screen_area_close)
    for (const b of this.areas) {
      if (b === a) continue;
      const plan = this.joinPlan(b, a);
      if (plan && !plan.rest.length) { this.join(b.id, a.id); return; }
    }
    for (const b of this.areas) { if (b !== a && this.joinPlan(b, a)) { this.join(b.id, a.id); return; } }
    this.flash('No neighbour can take this area’s space');
  }

  swap(aId, bId) {
    const a = this.areas.find(x => x.id === aId), b = this.areas.find(x => x.id === bId);
    if (!a || !b || a === b) return;
    [a.type, b.type] = [b.type, a.type];
    [a.state, b.state] = [b.state, a.state];
    this.commit();
  }

  flash(msg) {
    const t = el('div', 'scr-toast', msg);
    this.root.appendChild(t);
    setTimeout(() => t.remove(), 1800);
  }

  // ---------- corner action zones ----------
  zoneDown(e, id) {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const start = this.local(e);
    const a = this.areas.find(x => x.id === id);
    const ov = this.overlay;
    ov.classList.add('active');
    const box = el('div', 'scr-box'), line = el('div', 'scr-line');
    ov.appendChild(box); ov.appendChild(line);
    let gesture = null, dir = null, target = null, at = 0;
    const show = (node, r, cls) => { node.className = node.className.split(' ')[0] + (cls ? ' ' + cls : ''); Object.assign(node.style, { display: 'block', left: r.l + 'px', top: r.t + 'px', width: (r.r - r.l) + 'px', height: (r.b - r.t) + 'px' }); };
    const hide = node => { node.style.display = 'none'; };
    hide(box); hide(line);
    const move = ev => {
      const q = this.local(ev);
      const dx = q.x - start.x, dy = q.y - start.y;
      if (!gesture && Math.hypot(dx, dy) < 8) return;
      const over = this.areaAt(q.x, q.y);
      hide(box); hide(line);
      target = null;
      if (ev.ctrlKey) {
        gesture = 'swap';
        if (over && over !== a) { target = over; show(box, this.px(over), 'swap'); }
        ov.style.cursor = 'move';
        return;
      }
      if (over === a) {
        gesture = 'split';
        if (!dir) dir = Math.abs(dx) > Math.abs(dy) ? 'v' : 'h';
        const p = this.px(a);
        if (dir === 'v') { const x = Math.max(p.l + 20, Math.min(p.r - 20, q.x)); at = x / this.W; show(line, { l: x - 1, r: x + 1, t: p.t, b: p.b }); ov.style.cursor = 'col-resize'; }
        else { const y = Math.max(p.t + 20, Math.min(p.b - 20, q.y)); at = y / this.H; show(line, { t: y - 1, b: y + 1, l: p.l, r: p.r }); ov.style.cursor = 'row-resize'; }
      } else if (over) {
        gesture = 'join';
        const plan = this.joinPlan(a, over);
        if (plan) {
          target = over;
          const r = plan.absorb;
          show(box, { l: r.x0 * this.W, t: r.y0 * this.H, r: r.x1 * this.W, b: r.y1 * this.H }, 'join join-' + plan.dir);
          box.innerHTML = `<span>${{ n: '▲', s: '▼', e: '▶', w: '◀' }[plan.dir]}</span>`;
          ov.style.cursor = 'pointer';
        } else { show(box, this.px(over), 'nojoin'); box.innerHTML = ''; ov.style.cursor = 'not-allowed'; }
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      box.remove(); line.remove();
      ov.classList.remove('active'); ov.style.cursor = '';
      if (gesture === 'split') this.split(id, dir, at);
      else if (gesture === 'join' && target) this.join(id, target.id);
      else if (gesture === 'swap' && target) this.swap(id, target.id);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ---------- edges ----------
  edgeAt(x, y) {
    const T = 5;
    for (const a of this.areas) {
      const p = this.px(a);
      if (a.x1 < 1 - 1e-4 && Math.abs(x - p.r) <= T && y >= p.t && y <= p.b) return { axis: 'x', c: a.x1, s0: a.y0, s1: a.y1 };
      if (a.y1 < 1 - 1e-4 && Math.abs(y - p.b) <= T && x >= p.l && x <= p.r) return { axis: 'y', c: a.y1, s0: a.x0, s1: a.x1 };
    }
    return null;
  }

  // every collinear edge connected to the grabbed one (Blender: select connected screen edges)
  chain(edge) {
    const E = Screen.eq, ax = edge.axis;
    const lo = [], hi = [];
    let s0 = edge.s0, s1 = edge.s1, grew = true;
    const span = a => ax === 'x' ? [a.y0, a.y1] : [a.x0, a.x1];
    while (grew) {
      grew = false;
      for (const a of this.areas) {
        const isLo = ax === 'x' ? E(a.x1, edge.c) : E(a.y1, edge.c);
        const isHi = ax === 'x' ? E(a.x0, edge.c) : E(a.y0, edge.c);
        if (!isLo && !isHi) continue;
        const [a0, a1] = span(a);
        if (a0 > s1 + 1e-4 || a1 < s0 - 1e-4) continue;
        if (a0 < s0 - 1e-4) { s0 = a0; grew = true; }
        if (a1 > s1 + 1e-4) { s1 = a1; grew = true; }
      }
    }
    for (const a of this.areas) {
      const [a0, a1] = span(a);
      if (a0 > s1 + 1e-4 || a1 < s0 - 1e-4) continue;
      if (ax === 'x' ? E(a.x1, edge.c) : E(a.y1, edge.c)) lo.push(a);
      if (ax === 'x' ? E(a.x0, edge.c) : E(a.y0, edge.c)) hi.push(a);
    }
    return { lo, hi };
  }

  // Move an edge chain to v. With push, areas that would get too small push their far edge
  // along (recursively), so one panel can grow and shove the others out of the way.
  // Returns false if that would push something past the window border.
  moveEdge(edge, v, push) {
    const ax = edge.axis, minS = ax === 'x' ? this.minW() : this.minH();
    const { lo, hi } = this.chain(edge);
    const near = a => ax === 'x' ? a.x0 : a.y0, far = a => ax === 'x' ? a.x1 : a.y1;
    const span = a => ax === 'x' ? [a.y0, a.y1] : [a.x0, a.x1];
    if (v > edge.c) {
      for (const a of hi) {
        if (far(a) - v >= minS - 1e-6) continue;
        if (!push || far(a) >= 1 - 1e-6) return false;
        const [s0, s1] = span(a);
        if (!this.moveEdge({ axis: ax, c: far(a), s0, s1 }, v + minS, push)) return false;
      }
    } else if (v < edge.c) {
      for (const a of lo) {
        if (v - near(a) >= minS - 1e-6) continue;
        if (!push || near(a) <= 1e-6) return false;
        const [s0, s1] = span(a);
        if (!this.moveEdge({ axis: ax, c: near(a), s0, s1 }, v - minS, push)) return false;
      }
    }
    for (const a of lo) { if (ax === 'x') a.x1 = v; else a.y1 = v; }
    for (const a of hi) { if (ax === 'x') a.x0 = v; else a.y0 = v; }
    return true;
  }

  bind() {
    // the cursor lives only on the gaps; panels never inherit it (that caused the sticky resize cursor)
    this.root.addEventListener('pointermove', e => {
      if (this.dragging) return;
      let cur = '';
      if (e.target === this.root) { const q = this.local(e), ed = this.edgeAt(q.x, q.y); if (ed) cur = ed.axis === 'x' ? 'col-resize' : 'row-resize'; }
      if (this.root.style.cursor !== cur) this.root.style.cursor = cur;
    });
    this.root.addEventListener('pointerleave', () => { if (!this.dragging) this.root.style.cursor = ''; });
    this.root.addEventListener('pointerdown', e => {
      if (e.target !== this.root || this.maxId) return;
      const q = this.local(e), ed = this.edgeAt(q.x, q.y);
      if (!ed) return;
      e.preventDefault();
      if (e.button === 2) return;
      const ax = ed.axis, size = ax === 'x' ? this.W : this.H;
      const orig = this.areas.map(a => Object.assign({}, a));
      const restore = () => { this.areas.forEach((a, i) => Object.assign(a, { x0: orig[i].x0, y0: orig[i].y0, x1: orig[i].x1, y1: orig[i].y1 })); };
      const { lo, hi } = this.chain(ed);
      const others = [];
      for (const a of this.areas) if (!lo.includes(a) && !hi.includes(a)) others.push(ax === 'x' ? a.x0 : a.y0, ax === 'x' ? a.x1 : a.y1);
      // one overlay with a fixed cursor for the whole drag, so it never flickers over panels
      this.dragging = true;
      this.overlay.classList.add('active');
      this.overlay.style.cursor = ax === 'x' ? 'col-resize' : 'row-resize';
      const hint = el('div', 'scr-hint', 'Hold <b>Shift</b> to push other panels');
      this.root.appendChild(hint);
      const move = ev => {
        const p = this.local(ev);
        let v = (ax === 'x' ? p.x : p.y) / size;
        const push = ev.shiftKey;
        hint.classList.toggle('on', push);
        if (!push) { const snap = others.find(o => Math.abs(o - v) * size < 8); if (snap !== undefined) v = snap; }
        restore();
        if (!this.moveEdge(ed, v, push)) {
          // went too far: find the furthest position that still fits
          let ok = ed.c, bad = v;
          for (let i = 0; i < 18; i++) { const mid = (ok + bad) / 2; restore(); if (this.moveEdge(ed, mid, push)) ok = mid; else bad = mid; }
          restore(); this.moveEdge(ed, ok, push);
        }
        this.layout();
      };
      const up = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
        this.dragging = false;
        this.overlay.classList.remove('active'); this.overlay.style.cursor = '';
        this.root.style.cursor = '';
        hint.remove();
        this.commit(); this.renderAll('layout');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    this.root.addEventListener('contextmenu', e => {
      if (e.target !== this.root) return;
      e.preventDefault();
      const q = this.local(e), ed = this.edgeAt(q.x, q.y);
      if (!ed) return;
      // Blender's "Area Edge Options": join the two areas on either side
      const { lo, hi } = this.chain(ed);
      Menu.open({ x: e.clientX, y: e.clientY }, m => {
        Menu.head(m, 'Area options');
        const pairs = [];
        for (const a of lo) for (const b of hi) if (this.joinPlan(a, b) && !this.joinPlan(a, b).rest.length) pairs.push([a, b]);
        if (!pairs.length) Menu.item(m, 'Join Areas', () => {}, { disabled: true, icon: ICONS.close });
        for (const [a, b] of pairs) {
          Menu.item(m, `Join: keep ${this.editors[a.type].label}`, () => this.join(a.id, b.id), { icon: this.editors[a.type].icon });
          Menu.item(m, `Join: keep ${this.editors[b.type].label}`, () => this.join(b.id, a.id), { icon: this.editors[b.type].icon });
        }
      });
    });
    window.addEventListener('keydown', e => {
      if (e.code === 'Space' && e.ctrlKey) { e.preventDefault(); e.stopImmediatePropagation(); if (this.hover || this.maxId) this.toggleMax(this.maxId || this.hover); }
    }, true);
  }
}
