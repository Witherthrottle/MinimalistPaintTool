/* Version B (?ui=b): button-free pen gestures in the real app, the frequent toolbar fixed in a corner and the
   double-tap colour suggestions. js/gestures.js does the recognising; this file turns gestures into edits.
   Does nothing in the other versions.

   Pen touching (pencil, pen, brush, marker):
     draw, then hold still      -> snaps to a clean line / ellipse / rectangle / polygon; keep holding and move to resize
     hold still at touchdown    -> picks the colour under the pen
     double-tap                 -> colour suggestions next to the pen
   Pen hovering (any tool):
     scribble over ink          -> erases it on the active layer
     circle clockwise / anti    -> zoom in / out one step per lap, around the circle's centre
     quick L                    -> show / hide the suggested-tools bar */
(function (MP) {
  'use strict';
  if (MP.UI_VARIANT !== 'b') return;
  const U = MP.U, el = U.el, G = MP.Gestures;

  const GESTURE_TOOLS = new Set(['pencil', 'pen', 'brush', 'marker']);   // airbrush sprays while held, so no hold gestures there
  const COLOR_TOOLS = new Set(['pencil', 'pen', 'brush', 'airbrush', 'marker', 'bucket', 'gradient', 'line', 'rect', 'ellipse']);
  const LEVELS = [0.05, 0.1, 0.15, 0.25, 0.33, 0.5, 0.67, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
  const HUES = ['#e53935', '#f4511e', '#fb8c00', '#fdd835', '#c0ca33', '#43a047', '#00897b', '#00acc1', '#1e88e5', '#3949ab', '#8e24aa', '#d81b60',
    '#000000', '#424242', '#757575', '#bdbdbd', '#ffffff', '#795548'];
  const SEED_TOOLS = { brush: 6, pen: 5, eraser: 5, pencil: 4, bucket: 4, eyedropper: 3, lasso: 3, move: 3, line: 2, rect: 2, ellipse: 2, marker: 1 };
  const SHOWN_SETUPS = 6;
  const ICON = {
    undo: 'M9 14L4 9l5-5 M4 9h11a5 5 0 010 10h-3',
    redo: 'M15 14l5-5-5-5 M20 9H9a5 5 0 000 10h3',
    hand: 'M8 13V5.5a1.5 1.5 0 013 0V12 M11 11.5v-8a1.5 1.5 0 013 0V12 M14 11V5.5a1.5 1.5 0 013 0V12 M17 9.5a1.5 1.5 0 013 0V15a6 6 0 01-6 6h-2a6 6 0 01-5-2.7L4.3 14a1.5 1.5 0 012.4-1.8L8 14',
    fit: 'M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5',
    zoomIn: 'M11 4a7 7 0 100 14 7 7 0 000-14z M21 21l-5-5 M8 11h6 M11 8v6',
    zoomOut: 'M11 4a7 7 0 100 14 7 7 0 000-14z M21 21l-5-5 M8 11h6',
    help: 'M9.5 9a2.5 2.5 0 115 .5c0 1.5-2.5 2-2.5 3.5 M12 17h.01 M12 3a9 9 0 100 18 9 9 0 000-18z',
  };

  function nextLevel(cur, dir) {
    if (dir === 'in') { for (const l of LEVELS) if (l > cur * 1.02) return l; return LEVELS[LEVELS.length - 1]; }
    for (let i = LEVELS.length - 1; i >= 0; i--) if (LEVELS[i] < cur / 1.02) return LEVELS[i];
    return LEVELS[0];
  }
  const setupKey = (p) => [p.tool, p.color || '', p.size == null ? '' : p.size, p.opacity == null ? '' : p.opacity].join('|');
  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    const f = (v) => Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k));
    return '#' + [f(r), f(g), f(b)].map((v) => U.clamp(v, 0, 255).toString(16).padStart(2, '0')).join('');
  }
  const coalesced = (e) => { const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null; return evs && evs.length ? evs : [e]; };

  class PenGestures {
    constructor(app) {
      this.app = app;
      this.engine = new G.GestureEngine();
      this.live = { snap: null, erase: null, zoom: null, tapCmd: null };
      this.stroke = null;          // the pen-down stroke the engine is watching
      this.hand = false;           // corner toolbar's pan mode
      this.mouseHover = /[?&]mousegestures\b/.test(location.search);   // testing aid: a mouse with no button held counts as hovering
      this.toolCounts = U.store.get('mp.toolCounts', null) || { ...SEED_TOOLS };
      this.colorCounts = U.store.get('mp.colorCounts', null) || { [app.colors.fg]: 1 };
      // the frequent toolbar's order is fixed for the visit, so buttons don't move while you work
      // setups = a tool together with the colour, size and opacity it was used with: {key: {p, n, first, last}}
      this.setups = U.store.get('mp.setups', {});

      app.fxDoc = (c, v) => this.drawDoc(c, v);
      app.fxScreen = (c, v) => this.drawScreen(c, v);
      app.suggest.hiddenByGesture = true;
      app.suggest.render();
      this.engine.on((g) => this.onGesture(g));
      this.wrapApp();
      this.buildCorner();
      this.buildFrequent();
      this.popup = document.getElementById('colorsug');
      this.popup.addEventListener('pointerdown', (e) => e.stopPropagation());
      document.addEventListener('pointerdown', (e) => { if (!this.popup.contains(e.target)) this.closeColors(); }, true);
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closeColors(); });
    }

    /* ---------------- pointer plumbing ---------------- */
    pt(e) {
      const app = this.app, r = app._rect || (app._rect = app.canvas.getBoundingClientRect());
      return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp };
    }
    hoverOK(e) { return e.pointerType === 'pen' || (this.mouseHover && e.pointerType === 'mouse'); }

    wrapApp() {
      const app = this.app;
      const onDown = app.onDown.bind(app), onMove = app.onMove.bind(app), onUp = app.onUp.bind(app), finish = app.finishStroke.bind(app);
      app.onDown = (e) => {
        this.engine.leave();     // touching down ends any hover gesture (and commits a hover erase) before the stroke starts
        if (this.hand && e.button === 0 && e.pointerType !== 'touch' && !app.ui.modalOpen && !app.panning) { app.startPan(e, 'hand'); return; }
        onDown(e);
        const s = app.stroke;
        if (app.stroking && e.pointerId === app.activePointer && s && !s.via && GESTURE_TOOLS.has(s.tool) && e.pointerType !== 'touch') {
          this.stroke = { id: e.pointerId, tool: app.strokeTool };
          this.engine.down(this.pt(e));
        } else this.stroke = null;
      };
      app.onMove = (e) => {
        onMove(e);
        if (this.stroke && e.pointerId === this.stroke.id) { for (const ce of coalesced(e)) this.engine.move(this.pt(ce)); return; }
        if (e.buttons === 0 && !app.stroking && !app.panning && this.hoverOK(e) && !app.ui.modalOpen) {
          for (const ce of coalesced(e)) this.engine.hover(this.pt(ce));
          if (this.live.erase) this.live.erase.cursor = this.pt(e);
          if (this.live.erase || this.live.zoom) app.view.dirty();
        }
      };
      app.onUp = (e, cancelled) => {
        const s = this.stroke;
        if (!s || e.pointerId !== s.id) { onUp(e, cancelled); return; }
        const res = this.engine.up(cancelled ? null : this.pt(e));   // a double-tap fires from in here
        this.stroke = null;
        const snap = this.live.snap;
        this.live.snap = null;
        if (res.kind === 'snap' || res.kind === 'pick' || res.kind === 'doubletap') {
          s.tool.strokeInfo = { gesture: res.kind, shape: snap ? snap.shape : undefined };
          this.skipCount = res.kind !== 'snap';   // a snapped shape is still drawing with that setup
        }
        onUp(e, cancelled);
        this.skipCount = false;
        if (res.kind === 'snap' && snap && !cancelled) this.commitShape(snap);
        this.live.tapCmd = res.kind === 'ink' && res.tap ? app.doc.history.undoStack[app.doc.history.undoStack.length - 1] : null;
        app.view.dirty();
      };
      // usage counts feed the Frequently used panel and the colour suggestions
      app.finishStroke = (p, cancelled) => {
        const s = app.stroke, r = finish(p, cancelled);
        if (s && !s.via && !cancelled && !this.skipCount) this.countUse(s.tool);
        return r;
      };
      app.canvas.addEventListener('pointerleave', () => { this.engine.leave(); app.view.dirty(); });
      const refreshToolbar = app.ui.refreshToolbar.bind(app.ui);
      app.ui.refreshToolbar = () => { refreshToolbar(); this.renderFrequent(); };   // tool or colour changed
      const setOpt = app.setOpt.bind(app);
      app.setOpt = (id, key, val) => { setOpt(id, key, val); this.renderFrequent(); };    // e.g. the options bar slider
    }

    countUse(tool) {
      this.toolCounts[tool] = (this.toolCounts[tool] || 0) + 1;
      U.store.set('mp.toolCounts', this.toolCounts);
      if (COLOR_TOOLS.has(tool)) {
        const c = this.app.colors.fg;
        this.colorCounts[c] = (this.colorCounts[c] || 0) + 1;
        U.store.set('mp.colorCounts', this.colorCounts);
      }
      const p = this.currentSetup(tool);
      if (p) {
        const k = setupKey(p), t = Date.now(), S = this.setups;
        S[k] = S[k] ? { ...S[k], n: S[k].n + 1, last: t } : { p, n: 1, first: t, last: t };
        const keys = Object.keys(S);
        if (keys.length > 60) {   // forget the rarest, oldest ones
          keys.sort((a, b) => S[a].n - S[b].n || S[a].last - S[b].last).slice(0, keys.length - 60).forEach((x) => delete S[x]);
        }
        U.store.set('mp.setups', S);
      }
      this.renderFrequent();
    }
    /* The tool as it is set up right now; null for tools with nothing to set (lasso, move, ...). */
    currentSetup(tool) {
      const app = this.app, o = app.opt(tool), p = { tool };
      if (COLOR_TOOLS.has(tool)) p.color = app.colors.fg;
      if (o.size != null) p.size = Math.round(o.size);
      if (o.opacity != null) p.opacity = Math.round(o.opacity * 100) / 100;
      return p.color || p.size != null ? p : null;
    }
    topSetups(n) {
      return Object.values(this.setups).sort((a, b) => b.n - a.n || a.first - b.first).slice(0, n).map((x) => ({ ...x.p, n: x.n }));
    }
    applySetup(p) {
      const app = this.app;
      this.setHand(false);
      app.selectTool(p.tool, 'frequent_setup');
      if (p.color) app.setColor('fg', p.color, 'frequent_setup');
      if (p.size != null) app.setOpt(p.tool, 'size', p.size);
      if (p.opacity != null) app.setOpt(p.tool, 'opacity', p.opacity);
      app.ui.refreshOptions();
      app.logEvent('setup_pick', { tool: p.tool, color: p.color, size: p.size, opacity: p.opacity });
    }

    /* ---------------- gestures -> edits ---------------- */
    log(type, data) { this.app.logEvent('gesture', { gesture: type, ...data }); }

    onGesture(g) {
      const app = this.app;
      switch (g.type) {
        case 'nearMiss':
          app.logEvent('gesture_near_miss', { gesture: g.of, fails: g.fails });
          return;
        case 'snap': {
          const s = this.stroke;
          if (!s) return;
          const prs = app.stroke ? app.stroke.pressures : [1];
          const meanP = prs.reduce((a, b) => a + b, 0) / prs.length;
          s.tool.cancel();
          const o = app.opt(s.tool.id);
          const size = o.pressureSize && app.stroke && app.stroke.pointerType === 'pen' ? o.size * (0.12 + 0.88 * meanP) : o.size;
          this.live.snap = { shape: g.shape, points: g.points, width: Math.max(1, size), color: app.colors.fg, opacity: o.opacity == null ? 1 : o.opacity, tool: s.tool.id };
          app.toast(`Snapped to ${g.shape === 'quad' ? 'a four-sided shape' : 'a ' + g.shape} · keep holding and move to resize`, 1600);
          this.log('snap', { shape: g.shape, tool: s.tool.id });
          app.view.dirty();
          return;
        }
        case 'snapadjust':
          if (this.live.snap) { this.live.snap.points = g.points; app.view.dirty(); }
          return;
        case 'pick': {
          const s = this.stroke;
          if (!s) return;
          s.tool.cancel();
          const p = app.view.toDoc(g.x, g.y);
          const hex = app.sampleColor(p.x, p.y, 'merged');
          if (hex) { app.setColor('fg', hex, 'gesture_hold'); app.toast('Picked ' + hex, 1200); }
          else app.toast('Nothing to pick here', 1200);
          this.log('pick', { color: hex });
          return;
        }
        case 'doubletap': {
          if (this.stroke) this.stroke.tool.cancel();
          const h = app.doc.history, first = this.live.tapCmd;
          if (first && h.undoStack[h.undoStack.length - 1] === first) {   // the first tap left a dot: take it back
            h.undoStack.pop();
            first.undo();
            app.doc.emit('history');
            app.doc.emit('change');
          }
          this.live.tapCmd = null;
          this.openColors(g.x, g.y);
          this.log('doubletap', {});
          return;
        }
        case 'erase': return this.onErase(g);
        case 'zoom': {
          if (g.phase === 'step') {
            const v = app.view, to = nextLevel(v.scale, g.dir);
            v.setZoom(to, g.cx, g.cy);
            app.logEvent('zoom_command', { method: 'gesture_circle', dir: g.dir, zoom: U.round(to, 3) });
          }
          if (g.phase === 'start') this.log('zoom', { dir: g.dir, radius: g.metrics && g.metrics.radius });
          this.live.zoom = g.phase === 'end' ? null : { cx: g.cx, cy: g.cy, dir: g.dir, r: (g.metrics && g.metrics.radius) || (this.live.zoom && this.live.zoom.r) || 30, t: performance.now() };
          app.view.dirty();
          return;
        }
        case 'lshape': return this.toggleSuggest(g);
        default:
      }
    }

    onErase(g) {
      const app = this.app, d = app.doc;
      if (g.phase === 'start') {
        if (!d.active.visible) { app.toast('The active layer is hidden: show it to erase on it.'); this.live.erase = { skip: true }; return; }
        this.live.erase = { tok: d.beginPixelEdit(d.active), L: d.active, bbox: null, cursor: g.points[g.points.length - 1] };
        this.eraseAlong(g.points);
        this.log('erase', { phase: 'start' });
      } else if (g.phase === 'move') this.eraseAlong(g.points);
      else {
        const E = this.live.erase;
        this.live.erase = null;
        if (E && !E.skip && E.bbox) {
          d.commitPixelEdit(E.tok, E.bbox, 'Hover erase');
          this.log('erase', { phase: 'end', why: g.why });
        }
        app.view.dirty();
      }
    }
    // erase reach is in screen px, so it covers the same patch of your screen at any zoom
    eraseAlong(points) {
      const E = this.live.erase, app = this.app, d = app.doc;
      if (!E || E.skip || !points.length) return;
      const v = app.view, r = this.engine.cfg.scribble.eraseRadius / v.scale;
      const pts = (points.length > 1 ? G.resample(points, 3) : points).map((q) => v.toDoc(q.x, q.y));
      const c = E.L.ctx;
      c.save();
      if (d.selection) c.clip(d.selection.path);
      c.globalCompositeOperation = 'destination-out';
      c.lineWidth = 2 * r;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(pts[0].x, pts[0].y);
      for (const q of pts) { c.lineTo(q.x, q.y); E.bbox = U.bboxAddCircle(E.bbox, q.x, q.y, r + 2); }
      if (pts.length === 1) c.lineTo(pts[0].x + 0.01, pts[0].y);
      c.stroke();
      c.restore();
      E.cursor = points[points.length - 1];
      d.emit('change');
    }

    tracePath(c, pts) {
      c.beginPath();
      c.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
      const a = pts[0], b = pts[pts.length - 1];
      if (pts.length > 2 && Math.hypot(a.x - b.x, a.y - b.y) < 0.5) c.closePath();
    }
    strokeShape(c, z, pts) {
      c.globalAlpha *= z.opacity;
      c.strokeStyle = z.color;
      c.lineWidth = z.width;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      this.tracePath(c, pts);
      c.stroke();
    }
    commitShape(z) {
      const app = this.app, d = app.doc, L = d.active, v = app.view;
      const pts = z.points.map((q) => v.toDoc(q.x, q.y));
      if (!d.active.visible || pts.length < 2) return;
      const tok = d.beginPixelEdit(L);
      L.ctx.save();
      if (d.selection) L.ctx.clip(d.selection.path);
      this.strokeShape(L.ctx, z, pts);
      L.ctx.restore();
      let bb = null;
      for (const q of pts) bb = U.bboxAddCircle(bb, q.x, q.y, z.width / 2 + 2);
      d.commitPixelEdit(tok, bb, 'Shape');
      app.logEvent('gesture_shape', { shape: z.shape, tool: z.tool, w: Math.round(bb.x1 - bb.x0), h: Math.round(bb.y1 - bb.y0) });
    }

    toggleSuggest(g) {
      const app = this.app, sg = app.suggest;
      if (!sg.visible || sg.cfg.style !== 'bar') { app.toast('No suggested tools in this condition', 1500); this.log('lshape', { shown: false, unavailable: true }); return; }
      sg.hiddenByGesture = !sg.hiddenByGesture;
      sg.render();
      if (!sg.hiddenByGesture) {
        const p = this.engine.hov.length ? this.engine.hov[this.engine.hov.length - 1] : { x: 200, y: 200 };
        sg.pos = null;
        if (sg.cfg.placement === 'pen') sg.followPen(p.x, p.y); else sg.place();
      }
      this.log('lshape', { shown: !sg.hiddenByGesture, side: g.side });
      app.logEvent('suggest_toggle', { shown: !sg.hiddenByGesture, via: 'gesture_l' });
    }

    /* ---------------- feedback drawn on the canvas ---------------- */
    drawDoc(c, v) {
      const z = this.live.snap;
      if (!z) return;
      const pts = z.points.map((q) => v.toDoc(q.x, q.y));
      this.strokeShape(c, z, pts);
    }
    drawScreen(c) {
      const E = this.live.erase, Z = this.live.zoom;
      if (E && !E.skip && E.cursor) {
        const r = this.engine.cfg.scribble.eraseRadius;
        c.beginPath();
        c.arc(E.cursor.x, E.cursor.y, r, 0, Math.PI * 2);
        c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,.5)'; c.stroke();
        c.lineWidth = 1.5; c.strokeStyle = '#ff8a80'; c.setLineDash([4, 3]); c.stroke(); c.setLineDash([]);
      }
      if (Z) {
        const r = Math.max(18, Z.r);
        c.beginPath();
        c.arc(Z.cx, Z.cy, r, 0, Math.PI * 2);
        c.lineWidth = 3; c.strokeStyle = 'rgba(0,0,0,.45)'; c.stroke();
        c.lineWidth = 1.5; c.strokeStyle = 'rgba(61,139,255,.95)'; c.stroke();
        c.font = '600 16px system-ui, sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.fillStyle = 'rgba(0,0,0,.55)'; c.fillText(Z.dir === 'in' ? '+' : '−', Z.cx + 1, Z.cy + 1);
        c.fillStyle = '#fff'; c.fillText(Z.dir === 'in' ? '+' : '−', Z.cx, Z.cy);
      }
    }

    /* ---------------- colour suggestions (double-tap) ---------------- */
    colorSuggestions(n) {
      const sc = new Map(), fg = this.app.colors.fg;
      (this.app.ui.recent || []).forEach((c, i) => sc.set(c, (sc.get(c) || 0) + Math.pow(0.85, i)));
      for (const [c, k] of Object.entries(this.colorCounts)) sc.set(c, (sc.get(c) || 0) + 0.25 * Math.log1p(k));
      sc.delete(fg);
      const out = [...sc.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
      for (const c of HUES) if (out.length < n && c !== fg && !out.includes(c)) out.push(c);
      return out.slice(0, n);
    }
    openColors(x, y) {
      const app = this.app, box = this.popup, fg = app.colors.fg;
      box.innerHTML = '';
      const pick = (c, src) => { app.setColor('fg', c, src); this.closeColors(c); };
      box.append(el('span', { class: 'cs-lbl' }, 'Colours'));
      for (const c of this.colorSuggestions(6)) box.append(el('button', { class: 'cs-sw', style: { background: c }, title: c, onclick: () => pick(c, 'gesture_suggested') }));
      box.append(el('span', { class: 'cs-sep' }));
      for (const k of [0.45, -0.35]) {
        const c = shade(fg, k);
        box.append(el('button', { class: 'cs-sw', style: { background: c }, title: (k > 0 ? 'Lighter: ' : 'Darker: ') + c, onclick: () => pick(c, k > 0 ? 'gesture_lighter' : 'gesture_darker') }));
      }
      box.append(el('button', { class: 'ob-btn', onclick: () => { this.closeColors('more'); app.ui.openColorPicker({ which: 'fg', trigger: 'colorsug_more' }); } }, 'More'));
      box.classList.remove('hidden');
      const st = app.stage.getBoundingClientRect(), r = box.getBoundingClientRect();
      box.style.left = U.clamp(x - r.width / 2, 8, Math.max(8, st.width - r.width - 8)) + 'px';
      box.style.top = (y - r.height - 22 < 8 ? y + 22 : y - r.height - 22) + 'px';
      this.popupOpen = { at: performance.now() };
      app.logEvent('menu_open', { menu: 'color_suggestions', trigger: 'double_tap' });
    }
    closeColors(selected) {
      if (!this.popupOpen) return;
      this.app.logEvent('menu_close', { menu: 'color_suggestions', durationMs: Math.round(performance.now() - this.popupOpen.at), selected: selected || null });
      this.popupOpen = null;
      this.popup.classList.add('hidden');
    }

    /* ---------------- corner: undo / redo and zoom only ---------------- */
    buildCorner() {
      const app = this.app, box = this.cornerEl = document.getElementById('corner');
      box.classList.remove('hidden');
      box.addEventListener('pointerdown', (e) => e.stopPropagation());
      const btn = (icon, title, fn) => el('button', { class: 'cn-ib', title, 'aria-label': title, onclick: fn }, U.svgIcon(icon, 17));
      this.zoomLbl = el('button', { class: 'cn-zoom', title: 'Zoom level · click for 100%', onclick: () => app.zoomActual('corner') });
      this.handBtn = btn(ICON.hand, 'Pan: drag the board with the pen (click again to draw)', () => this.setHand(!this.hand));
      box.append(
        btn(ICON.undo, 'Undo (Ctrl+Z)', () => app.undo('corner')),
        btn(ICON.redo, 'Redo (Ctrl+Shift+Z)', () => app.redo('corner')),
        el('span', { class: 'cn-sep' }),
        btn(ICON.zoomOut, 'Zoom out (−)', () => this.zoomButton('out')),
        this.zoomLbl,
        btn(ICON.zoomIn, 'Zoom in (+)', () => this.zoomButton('in')),
        btn(ICON.fit, 'Fit to window (0)', () => app.zoomFit('corner')),
        this.handBtn);
      const onChange = app.view.onChange;
      app.view.onChange = () => { if (onChange) onChange(); this.updateZoom(); };
      this.updateZoom();
    }
    zoomButton(dir) {
      const v = this.app.view, to = nextLevel(v.scale, dir);
      v.setZoom(to);
      this.app.logEvent('zoom_command', { method: 'corner', dir, zoom: U.round(to, 3) });
    }
    updateZoom() { if (this.zoomLbl) this.zoomLbl.textContent = Math.round(this.app.view.scale * 100) + '%'; }
    setHand(on) {
      if (this.hand === on) return;
      this.hand = on;
      this.app.setCanvasCursor(on ? 'grab' : undefined);
      this.app.logEvent('pan_mode', { on });
      this.handBtn.classList.toggle('on', on);
      this.renderFrequent();
    }

    /* ---------------- "Frequently used" panel in the right sidebar ---------------- */
    buildFrequent() {
      this.freqBody = this.app.ui.panel('frequent', 'Frequently used');
      const sec = this.freqBody.parentElement, task = document.getElementById('panel-task');
      if (task) task.after(sec);
      this.renderFrequent();
    }
    renderFrequent() {           // batched: tool, colour and option changes can come in bursts
      if (this._fqRaf) return;
      this._fqRaf = requestAnimationFrame(() => { this._fqRaf = null; this.drawFrequent(); });
    }
    drawFrequent() {
      const app = this.app, b = this.freqBody, fg = app.colors.fg, id = app.toolId, o = app.opt(id);
      if (!b) return;
      b.innerHTML = '';
      const head = (label, action) => el('div', { class: 'fq-h' }, el('span', { class: 'sub-lbl' }, label), action || null);

      // the setups you use most: tool + colour + size + opacity, one tap brings the whole setup back
      const now = this.currentSetup(id), curKey = now && setupKey(now);
      const list = el('div', { class: 'fq-setups' });
      for (const p of this.topSetups(SHOWN_SETUPS)) {
        const m = MP.TOOLS[p.tool], d = p.size != null ? U.clamp(Math.round(Math.sqrt(p.size) * 2.4), 4, 20) : 14;
        const bits = [p.size != null ? p.size + ' px' : null, p.opacity != null && p.opacity < 1 ? Math.round(p.opacity * 100) + '%' : null].filter(Boolean).join(' · ');
        list.append(el('button', { class: 'fq-setup' + (setupKey(p) === curKey && !this.hand ? ' on' : ''), title: `${m.name}${p.color ? ' · ' + p.color : ''}${bits ? ' · ' + bits : ''} · used ${p.n}×`, onclick: () => this.applySetup(p) },
          el('span', { class: 'fq-prev' }, el('i', { style: { width: d + 'px', height: d + 'px', background: p.color || '#e6e7ea', opacity: p.opacity == null ? 1 : Math.max(0.2, p.opacity) } })),
          el('span', { class: 'fq-tic' }, U.svgIcon(m.icon, 16)),
          el('span', { class: 'fq-name' }, m.name), el('span', { class: 'fq-bits' }, bits)));
      }
      if (!list.children.length) list.append(el('p', { class: 'muted fq-empty' }, 'As you draw, the tool + colour + size + opacity combinations you use most collect here. One tap brings a whole setup back.'));
      b.append(head('Your usual setups'), list);

      // quick options for the current tool
      const set = (key, v) => { app.setOpt(id, key, v); app.ui.refreshOptions(); this.drawFrequent(); };
      const rows = [];
      if (o.size != null) {
        rows.push(el('div', { class: 'fq-row' }, el('span', { class: 'fq-k' }, `Size ${Math.round(o.size)}px`), el('div', { class: 'fq-chips' },
          [2, 4, 8, 16, 32, 64].map((v) => el('button', { class: 'fq-chip' + (Math.round(o.size) === v ? ' on' : ''), title: v + ' px', onclick: () => set('size', v) },
            el('i', { class: 'fq-dot', style: { width: U.clamp(Math.round(Math.sqrt(v) * 2), 3, 16) + 'px', height: U.clamp(Math.round(Math.sqrt(v) * 2), 3, 16) + 'px' } }))))));
      }
      if (o.opacity != null) {
        rows.push(el('div', { class: 'fq-row' }, el('span', { class: 'fq-k' }, `Opacity ${Math.round(o.opacity * 100)}%`), el('div', { class: 'fq-chips' },
          [0.25, 0.5, 0.75, 1].map((v) => el('button', { class: 'fq-chip' + (Math.abs(o.opacity - v) < 0.005 ? ' on' : ''), onclick: () => set('opacity', v) }, Math.round(v * 100) + '%')))));
      }
      if (rows.length) b.append(head(MP.TOOLS[id].name), ...rows);

      // colours
      const sw = (c, src, extra) => el('button', { class: 'pal' + (c === fg ? ' on' : ''), style: { background: c }, title: c + (extra || ''), onclick: () => app.setColor('fg', c, src) });
      const most = Object.entries(this.colorCounts).sort((a, c) => c[1] - a[1]).slice(0, 8);
      const cur = el('button', { class: 'fq-cur', style: { background: fg }, title: 'Edit the current colour', onclick: () => app.ui.openColorPicker({ which: 'fg', trigger: 'frequent' }) });
      b.append(head('Colours', el('button', { class: 'fq-link', onclick: () => app.ui.openColorPicker({ which: 'fg', trigger: 'frequent_more' }) }, 'More…')),
        el('div', { class: 'fq-colrow' }, cur, el('div', { class: 'palette' }, most.map(([c, n]) => sw(c, 'frequent', ` · used ${n}×`)))),
        el('div', { class: 'palette p9' }, HUES.map((c) => sw(c, 'frequent_hue'))),
        el('div', { class: 'palette' }, [0.7, 0.5, 0.3, 0.15, -0.15, -0.3, -0.5, -0.7].map((k) => sw(shade(fg, k), 'frequent_shade', k > 0 ? ' · lighter' : ' · darker'))));
    }

    showHelp() {
      const row = (g, what) => el('tr', {}, el('td', {}, g), el('td', {}, what));
      this.app.ui.modal({
        title: 'Pen gestures',
        body: el('div', {},
          el('p', { class: 'muted' }, 'No buttons needed. "Hover" means the pen is just above the tablet, not touching it.'),
          el('table', { class: 'gest-table' },
            el('tr', {}, el('th', {}, 'Do this'), el('th', {}, 'To')),
            row('Draw a shape, then hold the pen still', 'Snap it to a clean line, circle, rectangle, triangle or polygon. Keep holding and move to resize, then lift.'),
            row('Touch down and hold still', 'Pick the colour under the pen'),
            row('Double-tap', 'Colour suggestions next to the pen'),
            row('Hover and scribble over ink', 'Erase it (on the active layer)'),
            row('Hover and circle clockwise', 'Zoom in, one step per circle'),
            row('Hover and circle anticlockwise', 'Zoom out, one step per circle'),
            row('Hover and draw a quick L', 'Show or hide the suggested tools')),
          el('p', { class: 'muted' }, 'Hold gestures work with the Pencil, Ink Pen, Brush and Marker. Undo, Redo, zoom and Pan are in the small bar in the corner of the canvas.')),
        actions: [{ label: 'Close', primary: true }],
      });
    }
  }

  // main.js builds the app on DOMContentLoaded; attach right after it.
  window.addEventListener('DOMContentLoaded', () => setTimeout(() => {
    const app = MP.app;
    if (!app || !app.ui || !G) return;
    app.gestures = new PenGestures(app);
    // first visit: explain the gestures once (unless the sign-in screen is up; Help → Pen gestures shows it any time)
    if (!U.store.get('mp.gestureHelpSeen', false) && !app.ui.modalOpen) { U.store.set('mp.gestureHelpSeen', true); app.gestures.showHelp(); }
  }, 0));
})(window.MP);
