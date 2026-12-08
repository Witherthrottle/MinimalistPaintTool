/* Adaptive "Suggested" zone. Takes the engine's ranked list and shows top-k tools near the pen, either as a
   floating bar or a radial menu. Stability rules, so spatial memory survives:
   - the displayed set changes at most once per dwell period (never mid-stroke);
   - a tool that is still in the top-k keeps its slot; an incumbent is only replaced when a newcomer beats
     its probability by more than `hysteresis`. */
(function (MP) {
  'use strict';
  const U = MP.U;

  class Suggestions {
    constructor(app) {
      this.app = app;
      this.el = document.getElementById('suggest');
      this.radialEl = document.getElementById('radial');
      this.cfg = {
        k: 3, dwellMs: 4000, hysteresis: 0.05,
        placement: 'pen', style: 'bar', moveThreshold: 280,
      };
      this.reset();
      this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
      document.addEventListener('pointerdown', (e) => {
        if (this.radialOpen && !this.radialEl.contains(e.target)) this.closeRadial(null);
      }, true);
    }

    reset() {
      this.dyn = [];
      this.updates = 0;
      this.lastUpdate = -Infinity;
      this.lastRank = null;
      this.pos = null;
      this.lastMove = 0;
      clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
      this.pendingReason = null;
      this.prevSlots = null;
      this.render();
    }

    get adaptive() { return this.app.engine.mode !== 'static'; }
    /* Logging phase: a fixed, non-predictive quick-tools bar (MP.CONFIG.staticBar), if configured. */
    get staticTools() { return MP.LOGGING_ONLY ? ((MP.CONFIG && MP.CONFIG.staticBar) || []).filter((t) => MP.TOOLS[t]) : []; }
    get visible() { return this.adaptive || this.staticTools.length > 0; }
    get displayed() { return this.dyn.filter(Boolean).slice(0, MP.LOGGING_ONLY ? this.staticTools.length : this.cfg.k); }

    /* Recompute the ranking; apply it to the display if the dwell time allows. */
    refresh(reason, { force = false } = {}) {
      if (MP.LOGGING_ONLY) { this.dyn = this.staticTools; this.render(); return; }
      const app = this.app;
      const ctx = app.contextSnapshot();
      const rank = app.engine.rank(ctx);
      this.lastRank = rank;
      this.updates++;
      if (!this.adaptive) { this.render(); return; }
      const now = performance.now();
      const wait = this.lastUpdate + this.cfg.dwellMs - now;
      if (!force && (wait > 0 || app.stroking)) {
        this.pendingReason = reason;
        clearTimeout(this.pendingTimer);
        this.pendingTimer = setTimeout(() => this.firePending(), Math.max(50, wait));
        return;
      }
      this.apply(rank, reason);
    }

    firePending() {
      this.pendingTimer = null;
      if (!this.pendingReason) return;
      if (this.app.stroking) return; // retried at stroke end
      const r = this.pendingReason;
      this.pendingReason = null;
      this.refresh(r + '+deferred', { force: true });
    }
    onStrokeEnd() {
      if (this.pendingReason && !this.pendingTimer) this.firePending();
    }

    apply(rank, reason) {
      const cfg = this.cfg, cur = this.app.toolId, now = performance.now();
      const p = Object.fromEntries(rank.list.map((x) => [x.tool, x.p]));
      const before = this.displayed.join(',');

      // dynamic slots with slot preservation + hysteresis
      const nDyn = cfg.k;
      const desired = rank.list.map((x) => x.tool).slice(0, nDyn);
      const prev = this.dyn.slice(0, nDyn);
      const next = new Array(nDyn).fill(null);
      prev.forEach((t, i) => { if (t && desired.includes(t)) next[i] = t; });
      const newcomers = desired.filter((t) => !next.includes(t));
      for (let i = 0; i < nDyn; i++) {
        if (next[i]) continue;
        const inc = prev[i];
        const nc = newcomers[0];
        const incValid = inc && inc !== cur && !next.includes(inc);
        if (incValid && (!nc || (p[inc] || 0) + cfg.hysteresis >= (p[nc] || 0))) next[i] = inc;
        else if (nc) next[i] = newcomers.shift();
      }
      this.dyn = next;
      this.lastUpdate = now;
      const after = this.displayed.join(',');
      this.app.logEvent('suggestion_update', {
        reason, shown: this.displayed, pinned: [], changed: before !== after,
        ranking: rank.list.slice(0, 8).map((x) => [x.tool, U.round(x.p, 4)]), predictor: rank.predictor, fallback: rank.fallback,
      });
      this.render();
    }

    /* ---------- placement ---------- */
    followPen(sx, sy) {
      if (!this.adaptive || this.cfg.style !== 'bar' || this.cfg.placement !== 'pen') return;
      const stage = this.el.parentElement.getBoundingClientRect();
      const w = this.el.offsetWidth || 160, h = this.el.offsetHeight || 48;
      if (this.pos) {
        const cx = this.pos.x + w / 2, cy = this.pos.y + h / 2;
        if (Math.hypot(cx - sx, cy - sy) < this.cfg.moveThreshold) return;
        if (performance.now() - this.lastMove < this.cfg.dwellMs) return;
      }
      let x = sx + 36, y = sy - h - 36;
      if (x + w > stage.width - 8) x = sx - w - 36;
      if (y < 8) y = sy + 36;
      x = U.clamp(x, 8, Math.max(8, stage.width - w - 8));
      y = U.clamp(y, 8, Math.max(8, stage.height - h - 8));
      this.pos = { x, y };
      this.lastMove = performance.now();
      this.place();
      this.app.logEvent('suggestion_move', { x: Math.round(x), y: Math.round(y), placement: 'pen' });
    }
    place() {
      if (!this.pos) {
        const stage = this.el.parentElement.getBoundingClientRect();
        this.pos = { x: Math.max(8, stage.width / 2 - (this.el.offsetWidth || 160) / 2), y: 12 };
      }
      this.el.style.transform = `translate(${Math.round(this.pos.x)}px, ${Math.round(this.pos.y)}px)`;
    }

    /* ---------- rendering ---------- */
    render() {
      // Version B hides the bar until the pen draws an L in the air (see gestures-app.js).
      const show = (MP.LOGGING_ONLY ? this.staticTools.length > 0 : this.adaptive && this.cfg.style === 'bar') && !this.hiddenByGesture;
      this.el.classList.toggle('hidden', !show);
      if (!show) return;
      this.el.innerHTML = '';
      const grip = U.el('div', { class: 'grip', title: 'Drag to move the bar', 'aria-hidden': 'true' });
      this.bindDrag(grip);
      const k = MP.LOGGING_ONLY ? this.staticTools.length : this.cfg.k;
      const slots = this.dyn.slice(0, k);
      while (slots.length < k) slots.push(null);
      // Likelihood per tool, shown as a meter so the prediction is visible, not a black box.
      const prob = !MP.LOGGING_ONLY && this.lastRank ? Object.fromEntries(this.lastRank.list.map((x) => [x.tool, x.p])) : null;
      const prev = this.prevSlots || [];
      const row = U.el('div', { class: 'sg-slots', role: 'toolbar', 'aria-label': MP.LOGGING_ONLY ? 'Quick tools' : 'Suggested tools' });
      slots.forEach((t, i) => {
        if (!t) { row.append(U.el('div', { class: 'sg-slot empty', title: 'Waiting for a suggestion' })); return; }
        const meta = MP.TOOLS[t];
        const p = prob ? prob[t] || 0 : null;
        const changed = !MP.LOGGING_ONLY && prev.length && prev[i] !== t;
        const b = U.el('button', {
          class: 'sg-slot' + (t === this.app.toolId ? ' active' : '') + (changed ? ' fresh' : ''),
          title: `${meta.name} (${meta.key.toUpperCase()})` + (p != null ? ` · ${Math.round(p * 100)}% likely next` : ''),
          'aria-label': meta.name,
          dataset: { tool: t },
          onclick: (e) => this.choose(t, i, e, 'suggestion'),
        },
        U.svgIcon(meta.icon, 22),
        U.el('span', { class: 'sg-key', 'aria-hidden': 'true' }, meta.key.toUpperCase()),
        p != null ? U.el('span', { class: 'sg-meter', 'aria-hidden': 'true' }, U.el('i', { style: { width: Math.max(8, Math.min(100, p * 100)) + '%' } })) : null);
        row.append(b);
      });
      this.prevSlots = slots.slice();
      const head = U.el('div', { class: 'sg-head' },
        MP.LOGGING_ONLY ? null : U.svgIcon('M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z', 11),
        U.el('span', {}, MP.LOGGING_ONLY ? 'Quick tools' : 'Suggested'));
      this.el.append(grip, U.el('div', { class: 'sg-body' }, head, row));
      this.place();
    }
    markActive() {
      this.el.querySelectorAll('.sg-slot[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === this.app.toolId));
    }

    choose(tool, slot, e, method) {
      if (tool === this.app.toolId) { this.app.logEvent('suggestion_click_active', { tool, slot }); return; }
      this.app.selectTool(tool, method, { suggestionSlot: slot, suggestionPinned: false, clientX: e && e.clientX, clientY: e && e.clientY });
    }

    bindDrag(grip) {
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        const start = { x: e.clientX, y: e.clientY, px: this.pos.x, py: this.pos.y };
        const mv = (ev) => {
          const stage = this.el.parentElement.getBoundingClientRect();
          this.pos = {
            x: U.clamp(start.px + ev.clientX - start.x, 0, stage.width - this.el.offsetWidth),
            y: U.clamp(start.py + ev.clientY - start.y, 0, stage.height - this.el.offsetHeight),
          };
          this.place();
        };
        const up = () => {
          grip.removeEventListener('pointermove', mv);
          grip.removeEventListener('pointerup', up);
          this.cfg.placement = 'fixed';
          this.app.logEvent('suggestion_move', { x: Math.round(this.pos.x), y: Math.round(this.pos.y), placement: 'manual' });
        };
        grip.addEventListener('pointermove', mv);
        grip.addEventListener('pointerup', up);
      });
    }

    /* ---------- radial (marking) menu ---------- */
    openRadial(sx, sy, trigger) {
      if (!this.adaptive) return false;
      const items = this.dyn.slice(0, this.cfg.k).filter(Boolean);
      if (!items.length) return false;
      const el = this.radialEl;
      el.innerHTML = '';
      const R = items.length > 3 ? 64 : 56;
      el.style.left = sx + 'px';
      el.style.top = sy + 'px';
      el.append(U.el('div', { class: 'rd-center' }));
      items.forEach((t, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / items.length;
        const meta = MP.TOOLS[t];
        const b = U.el('button', {
          class: 'rd-item' + (t === this.app.toolId ? ' active' : ''),
          title: meta.name, dataset: { tool: t, slot: i },
          style: { left: Math.cos(a) * R + 'px', top: Math.sin(a) * R + 'px' },
          onclick: (e) => this.closeRadial({ tool: t, slot: i, e }),
        }, U.svgIcon(meta.icon, 20));
        el.append(b);
      });
      el.classList.remove('hidden');
      this.radialOpen = { at: performance.now(), trigger, sx, sy };
      this.app.logEvent('menu_open', { menu: 'radial', trigger, items });
      return true;
    }
    /* For press-drag-release selection: called with stage coordinates on pointer up. */
    releaseRadial(sx, sy, e) {
      if (!this.radialOpen) return;
      const o = this.radialOpen;
      if (Math.hypot(sx - o.sx, sy - o.sy) < 20) return; // released in the middle: stay open for a click
      const btn = document.elementFromPoint(e.clientX, e.clientY);
      const item = btn && btn.closest && btn.closest('.rd-item');
      this.closeRadial(item ? { tool: item.dataset.tool, slot: +item.dataset.slot, e, drag: true } : null);
    }
    closeRadial(choice) {
      if (!this.radialOpen) return;
      const o = this.radialOpen;
      this.radialOpen = null;
      this.radialEl.classList.add('hidden');
      this.app.logEvent('menu_close', { menu: 'radial', durationMs: Math.round(performance.now() - o.at), selected: choice ? choice.tool : null });
      if (choice) this.choose(choice.tool, choice.slot, choice.e, choice.drag ? 'radial_drag' : 'radial');
    }
  }

  MP.Suggestions = Suggestions;
})(window.MP);
