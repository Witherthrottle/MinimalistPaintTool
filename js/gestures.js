/* Button-free pen gestures. Feed it pointer samples; it emits recognised gestures.
   Works with pen and mouse (a mouse with no button held counts as "hover"). Used by the gesture lab
   (lab/gestures.html) and, later, by version B of the app.

   Contact (pen touching):
     snap      draw, then hold still          -> straight line / ellipse / rectangle / polygon (while held)
     pick      hold still right after touchdown -> eyedropper                 (optional, cfg.pick.on)
     doubletap two quick taps in the same spot     -> colour suggestions
   Hover (pen above the tablet, nothing touching):
     scribble  zig-zag above ink      -> erase it, live, one back-and-forth at a time (scribbling ON the paper is just shading)
     zoom      circling, any size: clockwise = zoom in, counter-clockwise = zoom out, one step per lap,
               around the circle's centre
     lshape    quick L (down, then right or left) -> toggle the predicted-tools toolbar
     flick     (off by default) quick level burst: left = undo, right = redo; too easily set off by normal moves

   Every recogniser also reports *why* it did or did not fire (metrics), so the lab can show near misses.
   Units: px (screen) and ms. */
(function (root) {
  'use strict';

  const DEFAULTS = {
    // hover scribble = erase. windowMs: how far back to look for the zig-zag; idleMs: erasing stops after the pen is still this long
    scribble: { on: true, windowMs: 900, minLen: 90, minReversals: 4, minRatio: 2.4, minSpeed: 0.25, hysteresis: 7, eraseRadius: 14, idleMs: 200 },
    snap: { on: true, holdMs: 500, tol: 5, minLen: 30, lineStraightness: 0.88, closeFrac: 0.22 },
    pick: { on: true, holdMs: 650, tol: 4 },
    // zoom works in steps: the first lap gives one step, then one more step every stepDeg of circling (any circle size)
    zoom: { on: true, windowMs: 1600, enterDeg: 330, rMin: 25, rMax: 320, roundness: 0.4, stepDeg: 360, idleMs: 250 },
    lshape: { on: true, minLeg: 38, angleTol: 32, maxMs: 750, minSpeed: 0.22, cooldownMs: 800 },
    // flick (hover, left/right) = undo/redo: a sudden burst of speed (startSpeed px/ms), level and straight, that brakes
    // within maxDist. The pen may already be drifting before it, as long as that was clearly slower (preRatio x peak).
    // returnMs: after a flick, the opposite direction is ignored for this long (bringing the pen back isn't a redo).
    // off by default: in real use, ordinary pen moves look exactly like flicks (undo/redo are buttons instead)
    flick: { on: false, startSpeed: 0.5, minDist: 50, maxDist: 320, maxMs: 300, maxAngle: 25, minPeak: 0.9, restSpeed: 0.3, preRatio: 0.45, cooldownMs: 350, returnMs: 700 },
    tap: { on: true, maxMs: 220, tol: 6, gapMs: 350, dist: 24 },
  };

  const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const pathLen = (p) => { let s = 0; for (let i = 1; i < p.length; i++) s += d2(p[i - 1], p[i]); return s; };
  const bbox = (p) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of p) { if (q.x < x0) x0 = q.x; if (q.y < y0) y0 = q.y; if (q.x > x1) x1 = q.x; if (q.y > y1) y1 = q.y; }
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, diag: Math.hypot(x1 - x0, y1 - y0) };
  };
  const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };
  const deg = (r) => (r * 180) / Math.PI;
  const round = (v, k = 2) => Math.round(v * 10 ** k) / 10 ** k;

  // Resample to points `step` px apart (keeps t interpolated), so geometry doesn't depend on event rate.
  function resample(p, step) {
    if (p.length < 2) return p.slice();
    const out = [p[0]];
    let prev = p[0], acc = 0;
    for (let i = 1; i < p.length; i++) {
      let cur = p[i], seg = d2(prev, cur);
      while (acc + seg >= step && seg > 0) {
        const k = (step - acc) / seg;
        const q = { x: prev.x + (cur.x - prev.x) * k, y: prev.y + (cur.y - prev.y) * k, t: prev.t + (cur.t - prev.t) * k };
        out.push(q);
        prev = q; seg = d2(prev, cur); acc = 0;
      }
      acc += seg; prev = cur;
    }
    if (d2(out[out.length - 1], p[p.length - 1]) > step / 3) out.push(p[p.length - 1]);
    return out;
  }

  // Ramer–Douglas–Peucker simplification.
  function rdp(p, eps) {
    if (p.length < 3) return p.slice();
    const a = p[0], b = p[p.length - 1];
    const L = d2(a, b) || 1e-9;
    let idx = -1, max = 0;
    for (let i = 1; i < p.length - 1; i++) {
      const dist = Math.abs((b.x - a.x) * (a.y - p[i].y) - (a.x - p[i].x) * (b.y - a.y)) / L;
      if (dist > max) { max = dist; idx = i; }
    }
    if (max <= eps) return [a, b];
    const l = rdp(p.slice(0, idx + 1), eps), r = rdp(p.slice(idx), eps);
    return l.slice(0, -1).concat(r);
  }

  /* ---------------- contact recognisers ---------------- */

  // Zig-zag: count direction reversals along the stroke's main axis (with hysteresis so jitter doesn't count).
  function scribbleMetrics(pts, c) {
    const len = pathLen(pts), bb = bbox(pts);
    // speed over the moving part only: a pause at the end (or start) doesn't make a scribble "slow"
    let tA = pts[0].t, tB = pts[pts.length - 1].t;
    for (let i = 1; i < pts.length; i++) if (d2(pts[i], pts[0]) > 2) { tA = pts[i - 1].t; break; }
    for (let i = pts.length - 2; i >= 0; i--) if (d2(pts[i], pts[pts.length - 1]) > 2) { tB = pts[i + 1].t; break; }
    const dur = Math.max(1, tB - tA);
    let mx = 0, my = 0; for (const q of pts) { mx += q.x; my += q.y; } mx /= pts.length; my /= pts.length;
    let sxx = 0, syy = 0, sxy = 0; for (const q of pts) { const dx = q.x - mx, dy = q.y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
    let rev = 0, dir = 0, ext = (pts[0].x - mx) * ux + (pts[0].y - my) * uy;
    for (const q of pts) {
      const s = (q.x - mx) * ux + (q.y - my) * uy;
      if (dir >= 0 && s < ext - c.hysteresis) { if (dir > 0) rev++; dir = -1; ext = s; }
      else if (dir <= 0 && s > ext + c.hysteresis) { if (dir < 0) rev++; dir = 1; ext = s; }
      else if ((dir > 0 && s > ext) || (dir < 0 && s < ext)) ext = s;
    }
    const m = { len: round(len, 0), reversals: rev, ratio: round(len / Math.max(1, bb.diag)), speed: round(len / dur) };
    let lo = Infinity, hi = -Infinity; for (const q of pts) { const v = (q.x - mx) * ux + (q.y - my) * uy; if (v < lo) lo = v; if (v > hi) hi = v; }
    const axis = { mx, my, ux, uy, amp: hi - lo };
    const fails = [];
    if (len < c.minLen) fails.push('too short');
    if (rev < c.minReversals) fails.push(`only ${rev} reversals (need ${c.minReversals})`);
    if (m.ratio < c.minRatio) fails.push('not back-and-forth enough');
    if (m.speed < c.minSpeed) fails.push('too slow');
    return { ok: fails.length === 0, metrics: m, fails, axis };
  }

  // Shape for draw-and-hold. Returns {shape, points} in the same coordinates as the input.
  function snapShape(pts, c) {
    const len = pathLen(pts), bb = bbox(pts), a = pts[0], b = pts[pts.length - 1];
    const straight = d2(a, b) / Math.max(1, len);
    if (straight >= c.lineStraightness) return { shape: 'line', points: [a, b], metrics: { straightness: round(straight) } };
    const closed = d2(a, b) <= Math.max(25, c.closeFrac * len);
    if (closed && bb.w > 10 && bb.h > 10) {
      // Find real corners: walk round the closed shape and measure how sharply it turns at each point.
      // A circle turns evenly (no peaks); a square has 4 sharp peaks, a triangle 3.
      // ~72 samples round the shape, but never closer than 2.5 px, so hand jitter on a small shape isn't read as corners
      const stepPx = Math.max(len / 72, 2.5), ring = resample(pts, stepPx);
      if (d2(ring[0], ring[ring.length - 1]) < stepPx) ring.pop();
      const n = ring.length, k = Math.max(2, Math.round(n / 14)), at = (i) => ring[((i % n) + n) % n];
      const turn = [];
      for (let i = 0; i < n; i++) {
        const p0 = at(i - k), p1 = at(i), p2 = at(i + k);
        turn.push(Math.abs(deg(wrap(Math.atan2(p2.y - p1.y, p2.x - p1.x) - Math.atan2(p1.y - p0.y, p1.x - p0.x)))));
      }
      const corners = [];
      for (let i = 0; i < n; i++) {
        if (turn[i] < 45) continue;
        let peak = true;
        for (let j = 1; j <= k; j++) if (turn[(i + j) % n] > turn[i] || turn[(i - j + n) % n] >= turn[i]) { peak = false; break; }
        if (peak) corners.push(i);
      }
      const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2, rx = bb.w / 2, ry = bb.h / 2;
      // Fit each candidate shape and keep the one the stroke lies closest to (mean distance in px).
      const segD = (q, A, B) => {
        const dx = B.x - A.x, dy = B.y - A.y, L = dx * dx + dy * dy;
        let t = L ? ((q.x - A.x) * dx + (q.y - A.y) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
        return Math.hypot(q.x - (A.x + t * dx), q.y - (A.y + t * dy));
      };
      const polyErr = (P) => { let e = 0; for (const q of ring) { let m = Infinity; for (let i = 0; i < P.length; i++) m = Math.min(m, segD(q, P[i], P[(i + 1) % P.length])); e += m; } return e / n; };
      let eErr = 0; for (const q of ring) eErr += Math.abs(Math.hypot((q.x - cx) / rx, (q.y - cy) / ry) - 1); eErr = (eErr / n) * ((rx + ry) / 2);
      const ell = []; for (let i = 0; i <= 64; i++) { const th = (i / 64) * 2 * Math.PI; ell.push({ x: cx + rx * Math.cos(th), y: cy + ry * Math.sin(th) }); }
      const rectP = [{ x: bb.x0, y: bb.y0 }, { x: bb.x1, y: bb.y0 }, { x: bb.x1, y: bb.y1 }, { x: bb.x0, y: bb.y1 }];
      const cands = [{ shape: 'ellipse', err: eErr, points: ell }];
      // an upright rectangle (the bounding box) is always a candidate; rounded hand-drawn corners cost little
      // four corners found = a strong hint it's a box, so the box gets a head start against the ellipse
      const boxBias = corners.length === 4 ? 0.7 : 1;
      if (corners.length >= 2) cands.push({ shape: 'rectangle', err: polyErr(rectP) * boxBias, points: rectP.concat([rectP[0]]) });
      if (corners.length >= 3 && corners.length <= 8) {
        const poly = corners.map((i) => ({ x: ring[i].x, y: ring[i].y }));
        const name = { 3: 'triangle', 4: 'quadrilateral', 5: 'pentagon', 6: 'hexagon' }[poly.length] || 'polygon';
        // more corners always fit a bit better, so they must win clearly
        // a four-sided shape with level sides is just the upright rectangle (already a candidate)
        const level = poly.length === 4 && poly.every((A, i) => { const B = poly[(i + 1) % 4], a = ((deg(Math.atan2(B.y - A.y, B.x - A.x)) % 90) + 90) % 90; return a < 14 || a > 76; });
        if (!level) cands.push({ shape: name, err: polyErr(poly) * (poly.length === 4 ? boxBias : poly.length === 3 ? 1 : 1.25), points: poly.concat([poly[0]]) });
      }
      cands.sort((u, v) => u.err - v.err);
      const best = cands[0];
      const metrics = { straightness: round(straight), corners: corners.length, fit: cands.map((q) => `${q.shape} ${round(q.err, 1)}`).join(', ') };
      return { shape: best.shape, points: best.points, metrics };
    }
    const poly = rdp(pts, Math.max(6, bb.diag * 0.04));
    return { shape: 'polyline', points: poly, metrics: { straightness: round(straight), corners: poly.length - 2 } };
  }

  // the lap that started a zoom, with the angle swept around (cx, cy) up to each point (the newest point = 0)
  function seedRing(lap, cx, cy) {
    const out = []; let cum = 0, prev = Math.atan2(lap[0].y - cy, lap[0].x - cx);
    for (const q of lap) { const th = Math.atan2(q.y - cy, q.x - cx); cum += wrap(th - prev); prev = th; out.push({ x: q.x, y: q.y, t: q.t, cum }); }
    for (const q of out) q.cum -= cum;
    return out;
  }

  /* ---------------- engine ---------------- */

  class GestureEngine {
    constructor(cfg) {
      this.cfg = JSON.parse(JSON.stringify(DEFAULTS));
      if (cfg) for (const k of Object.keys(cfg)) Object.assign(this.cfg[k], cfg[k]);
      this.fns = [];
      this.hov = [];       // recent hover samples
      this.zoomState = null;
      this.cool = { lshape: 0, flick: 0 };
      this.stroke = null;
    }
    on(fn) { this.fns.push(fn); return this; }
    emit(g) {
      if (g.type === 'nearMiss') {                     // one near miss per gesture per 700 ms, so logs stay readable
        const now = Date.now(), k = 'miss_' + g.of;
        if (now - (this.cool[k] || 0) < 700) return;
        this.cool[k] = now;
      }
      for (const f of this.fns) f(g);
    }

    /* --- contact --- */
    down(p) {
      this.endZoom('touch');
      this.endErase('touch', true);
      this.hov = [];
      const s = this.stroke = { pts: [p], anchor: p, consumed: null, timer: null, pickTimer: null };
      if (this.cfg.pick.on) {
        s.pickTimer = setTimeout(() => {
          if (this.stroke !== s || s.consumed) return;
          if (pathLen(s.pts) <= this.cfg.pick.tol * 2) { s.consumed = 'pick'; this.emit({ type: 'pick', x: p.x, y: p.y, metrics: { heldMs: this.cfg.pick.holdMs } }); }
        }, this.cfg.pick.holdMs);
      }
      this.armHold(s, p);
    }
    move(p) {
      const s = this.stroke; if (!s) return;
      s.pts.push(p);
      if (s.consumed === 'snap' && s.snap) { this.adjustSnap(s, p); return; }
      if (s.consumed) return;
      if (d2(p, s.anchor) > this.cfg.snap.tol) {
        if (s.pickTimer && d2(p, s.pts[0]) > this.cfg.pick.tol) { clearTimeout(s.pickTimer); s.pickTimer = null; }
        this.armHold(s, p);
      }
    }
    armHold(s, p) {
      s.anchor = p;
      clearTimeout(s.timer);
      if (!this.cfg.snap.on) return;
      s.timer = setTimeout(() => {
        if (this.stroke !== s || s.consumed) return;
        const len = pathLen(s.pts);
        if (len < this.cfg.snap.minLen) return;
        const sm = scribbleMetrics(s.pts, this.cfg.scribble).metrics;   // a scribble that pauses is still a scribble
        if (sm.reversals >= 3 && sm.ratio >= 2) return;
        const r = snapShape(s.pts, this.cfg.snap);
        s.consumed = 'snap';
        const pts = r.points.map((q) => ({ x: q.x, y: q.y }));
        let cx = 0, cy = 0; const uniq = r.shape === 'line' ? pts : pts.slice(0, -1);
        for (const q of uniq) { cx += q.x; cy += q.y; } cx /= uniq.length; cy /= uniq.length;
        s.snap = { shape: r.shape, base: pts, points: pts, cx, cy, grab: s.pts[s.pts.length - 1] };
        this.emit({ type: 'snap', shape: r.shape, points: pts, metrics: { ...r.metrics, heldMs: this.cfg.snap.holdMs } });
      }, this.cfg.snap.holdMs);
    }
    // After a snap, keep holding and move: a line's end follows the pen; other shapes grow/shrink around their centre.
    adjustSnap(s, p) {
      const z = s.snap;
      if (z.shape === 'line') z.points = [z.base[0], { x: p.x, y: p.y }];
      else {
        const k = Math.max(0.05, d2(p, { x: z.cx, y: z.cy }) / Math.max(1, d2(z.grab, { x: z.cx, y: z.cy })));
        z.points = z.base.map((q) => ({ x: z.cx + (q.x - z.cx) * k, y: z.cy + (q.y - z.cy) * k }));
      }
      this.emit({ type: 'snapadjust', shape: z.shape, points: z.points });
    }
    // Returns {kind:'ink'|'scribble'|'snap'|'pick', ...}. The caller decides what to do with plain ink.
    up(p) {
      const s = this.stroke; if (!s) return { kind: 'none' };
      if (p) s.pts.push(p);
      clearTimeout(s.timer); clearTimeout(s.pickTimer);
      this.stroke = null;
      if (s.consumed) return { kind: s.consumed, pts: s.pts, shape: s.snap && s.snap.shape, points: s.snap && s.snap.points };
      const tc = this.cfg.tap, end = s.pts[s.pts.length - 1];
      if (tc.on && end.t - s.pts[0].t <= tc.maxMs && pathLen(s.pts) <= tc.tol) {
        const L = this.lastTap;
        if (L && end.t - L.t <= tc.gapMs && d2(L, end) <= tc.dist) {
          this.lastTap = null;
          this.emit({ type: 'doubletap', x: end.x, y: end.y, metrics: { gapMs: round(end.t - L.t, 0), apart: round(d2(L, end), 0) } });
          return { kind: 'doubletap', pts: s.pts };
        }
        this.lastTap = { x: end.x, y: end.y, t: end.t };
        return { kind: 'ink', pts: s.pts, tap: true };
      }
      return { kind: 'ink', pts: s.pts };   // scribbling on the paper is shading, so it stays ink
    }

    /* --- hover --- */
    hover(p) {
      const H = this.hov;
      if (H.length && p.t - H[H.length - 1].t > 300) H.length = 0;   // pen left and came back
      H.push(p);
      const keep = Math.max(this.cfg.zoom.windowMs, this.cfg.lshape.maxMs, 400) + 100;
      while (H.length && p.t - H[0].t > keep) H.shift();
      if (this.eraseState) { this.eraseStep(p); return; }        // while erasing, nothing else fires
      if (this.cfg.zoom.on && this.zoomStep(p)) { this.cancelFlick(); return; }   // while zooming, nothing else fires
      if (this.cfg.scribble.on && this.scribbleCheck(p)) { this.cancelFlick(); return; }
      if (this.cfg.lshape.on && p.t > this.cool.lshape && this.lCheck(p)) { this.cancelFlick(); return; }
      if (this.cfg.flick.on && (this.flickPending || p.t > this.cool.flick)) this.flickCheck(p);
    }
    leave() { this.endZoom('leave'); this.endErase('leave', true); if (this.flickPending) this.fireFlick(); this.hov = []; }

    // Hover scribble: a fast zig-zag in the air starts erasing. From then on the path is handed over
    // one leg at a time, only once the pen turns back, so the pen moving away afterwards erases nothing.
    scribbleCheck(p) {
      const c = this.cfg.scribble;
      const win = this.hov.filter((q) => p.t - q.t <= c.windowMs);
      if (win.length < 8) return false;
      const r = scribbleMetrics(win, c);
      if (r.ok) {                                                  // going round and round is circling, not scribbling
        const rs = resample(win, Math.max(3, Math.min(8, bbox(win).diag / 30)));
        let net = 0, abs = 0;
        for (let i = 2; i < rs.length; i++) {
          const d = wrap(Math.atan2(rs[i].y - rs[i - 1].y, rs[i].x - rs[i - 1].x) - Math.atan2(rs[i - 1].y - rs[i - 2].y, rs[i - 1].x - rs[i - 2].x));
          net += d; abs += Math.abs(d);
        }
        if (Math.abs(deg(net)) >= 270) return false;             // a zig-zag nets ~0 turning; circles keep adding up
      }
      if (!r.ok) {
        if (r.metrics.reversals >= 3 && r.metrics.ratio >= 2 && r.metrics.len >= c.minLen * 0.7) this.emit({ type: 'nearMiss', of: 'scribble', metrics: r.metrics, fails: r.fails });
        return false;
      }
      const a = r.axis, s0 = (p.x - a.mx) * a.ux + (p.y - a.my) * a.uy;
      this.eraseState = { ...a, last: p, lastMoveT: p.t, leg: [p], dir: 0, ext: s0 };
      this.emit({ type: 'erase', phase: 'start', points: win.map((q) => ({ x: q.x, y: q.y })), metrics: { ...r.metrics, amp: round(a.amp, 0) } });
      return true;
    }
    eraseStep(p) {
      const z = this.eraseState, c = this.cfg.scribble;
      if (d2(p, z.last) < 2) {
        if (p.t - z.lastMoveT > c.idleMs) this.endErase('stopped', true);
        return;
      }
      z.last = p; z.lastMoveT = p.t; z.leg.push(p);
      const s = (p.x - z.mx) * z.ux + (p.y - z.my) * z.uy;
      let turned = false;
      if (z.dir >= 0 && s < z.ext - c.hysteresis) { turned = z.dir > 0; z.dir = -1; z.ext = s; }
      else if (z.dir <= 0 && s > z.ext + c.hysteresis) { turned = z.dir < 0; z.dir = 1; z.ext = s; }
      else if ((z.dir > 0 && s > z.ext) || (z.dir < 0 && s < z.ext)) z.ext = s;
      if (turned) {
        this.emit({ type: 'erase', phase: 'move', points: z.leg.map((q) => ({ x: q.x, y: q.y })) });
        z.leg = [p];
        return;
      }
      // one leg much longer than the scribble's width: the pen is leaving, not scribbling
      if (pathLen(z.leg) > Math.max(60, 1.5 * z.amp)) this.endErase('moved away', false);
    }
    endErase(why, flushLeg) {
      const z = this.eraseState; if (!z) return;
      this.eraseState = null;
      if (flushLeg && z.leg.length > 1 && pathLen(z.leg) <= Math.max(60, 1.5 * z.amp)) this.emit({ type: 'erase', phase: 'move', points: z.leg.map((q) => ({ x: q.x, y: q.y })) });
      const t = z.last.t;
      this.hov = []; this.cool.flick = Math.max(this.cool.flick, t + 400); this.cool.lshape = Math.max(this.cool.lshape, t + 400);
      this.emit({ type: 'erase', phase: 'end', why });
    }

    zoomStep(p) {
      const c = this.cfg.zoom, z = this.zoomState;
      if (z) {
        // Radial-scroll style tracking: angle swept around the circle's centre, added up. The centre and radius are
        // refitted to the last lap, so a circle that wanders slowly or is a bit oval keeps working.
        if (d2(p, z.last) < 2) {
          if (p.t - z.lastMoveT > c.idleMs) this.endZoom('stopped');
          return true;
        }
        z.last = p; z.lastMoveT = p.t;
        const th = Math.atan2(p.y - z.cy, p.x - z.cx);
        const dth = wrap(th - z.th); z.th = th;
        if (Math.abs(dth) > (100 * Math.PI) / 180) return true;   // jumped across the centre: ignore this sample
        z.cum += dth;
        z.ring.push({ x: p.x, y: p.y, t: p.t, cum: z.cum });
        while (z.ring.length > 8 && Math.abs(z.cum - z.ring[0].cum) > 2 * Math.PI) z.ring.shift();
        if (Math.abs(z.cum - z.ring[0].cum) > 1.5 * Math.PI) {
          let cx = 0, cy = 0; for (const q of z.ring) { cx += q.x; cy += q.y; } cx /= z.ring.length; cy /= z.ring.length;
          let mr = 0; for (const q of z.ring) mr += Math.hypot(q.x - cx, q.y - cy); mr /= z.ring.length;
          z.cx = cx; z.cy = cy; z.r = mr; z.th = Math.atan2(p.y - cy, p.x - cx);
        }
        // finished? the pen left the circle, or it is still moving but no longer going round
        const out = d2(p, { x: z.cx, y: z.cy }) > 2.2 * z.r + 12;
        let k = z.ring.length - 1; while (k > 0 && p.t - z.ring[k - 1].t <= 250) k--;
        const moved = pathLen(z.ring.slice(k)), swept = Math.abs(z.cum - z.ring[k].cum);
        if (out || (moved >= Math.max(30, 0.8 * z.r) && swept < (25 * Math.PI) / 180)) {
          const keep = this.hov.filter((q) => q.t >= p.t - 250);
          this.endZoom(out ? 'left the circle' : 'stopped going round');
          this.hov = keep;
          return false;
        }
        // reversing (clockwise <-> anticlockwise) starts counting afresh, so the first step back comes after one lap
        if (Math.sign(dth) === -z.sign) { z.rev += dth; if (Math.abs(z.rev) > Math.PI / 2) { z.sign = -z.sign; z.acc = z.rev; z.rev = 0; } }
        else z.rev = 0;
        z.total += dth; z.acc += dth;
        const step = (c.stepDeg * Math.PI) / 180;
        while (Math.abs(z.acc) >= step) {
          const sgn = Math.sign(z.acc); z.acc -= sgn * step;
          this.emit({ type: 'zoom', phase: 'step', cx: z.cx, cy: z.cy, dir: sgn > 0 ? 'in' : 'out', metrics: { turnedDeg: round(deg(z.total), 0), radius: round(z.r, 0) } });
        }
        return true;
      }
      // Starting: Curve-Dial style, no centre needed — the path must have turned one full lap (summed curvature),
      // then that lap is checked for being a round, steady circle that stays in place.
      const win = this.hov.filter((q) => p.t - q.t <= c.windowMs);
      if (win.length < 6) return false;
      // resample coarser for bigger motions, so hand jitter on a big circle doesn't read as wobble
      const r = resample(win, Math.max(3, Math.min(8, bbox(win).diag / 30)));
      if (r.length < 12) return false;
      // walk back from the newest sample until the path has turned one lap; judge only that lap
      const hd = (i) => Math.atan2(r[i].y - r[i - 1].y, r[i].x - r[i - 1].x);
      let net = 0, abs = 0, start = -1;
      for (let i = r.length - 1; i >= 2; i--) {
        const d = wrap(hd(i) - hd(i - 1)); net += d; abs += Math.abs(d);
        if (Math.abs(deg(net)) >= c.enterDeg) { start = i - 2; break; }
      }
      if (start < 0) return false;
      const lap = r.slice(start);
      let cx = 0, cy = 0; for (const q of lap) { cx += q.x; cy += q.y; } cx /= lap.length; cy /= lap.length;
      const rs = lap.map((q) => Math.hypot(q.x - cx, q.y - cy));
      let mr = 0; for (const v of rs) mr += v; mr /= rs.length;
      let sd = 0; for (const v of rs) sd += (v - mr) ** 2; sd = Math.sqrt(sd / rs.length);
      // steady: share of steps that go round the centre the same way (hand jitter barely affects this; a zig-zag fails it)
      let same = 0, tot = 0;
      for (let i = 1; i < lap.length; i++) {
        const dth = wrap(Math.atan2(lap[i].y - cy, lap[i].x - cx) - Math.atan2(lap[i - 1].y - cy, lap[i - 1].x - cx));
        if (Math.abs(dth) > 1e-3) { tot++; if (Math.sign(dth) === Math.sign(net)) same++; }
      }
      const m = { turnedDeg: round(deg(net), 0), radius: round(mr, 0), roundness: round(sd / Math.max(1, mr)), steady: round(same / Math.max(1, tot)) };
      const fails = [];
      if (mr < c.rMin) fails.push('circle too small');
      if (mr > c.rMax) fails.push('circle too big');
      if (m.roundness > c.roundness) fails.push('not round enough');
      if (m.steady < 0.85) fails.push('not going round steadily');
      m.drift = round(d2(lap[0], lap[lap.length - 1]) / Math.max(1, mr));
      if (m.drift > 1.8 && d2(lap[0], lap[lap.length - 1]) > 15) fails.push('drifting loops, not circling in place');
      if (fails.length) {
        if (mr >= c.rMin * 0.6) { this.emit({ type: 'nearMiss', of: 'zoom', metrics: m, fails }); }
        return false;
      }
      this.zoomState = { cx, cy, r: mr, last: p, lastMoveT: p.t, total: 0, acc: 0, cum: 0, ring: seedRing(lap, cx, cy), th: Math.atan2(p.y - cy, p.x - cx), sign: Math.sign(net), rev: 0 };
      const dir = net > 0 ? 'in' : 'out';
      this.emit({ type: 'zoom', phase: 'start', cx, cy, dir, metrics: m });
      this.emit({ type: 'zoom', phase: 'step', cx, cy, dir, metrics: m });   // the first lap is the first step
      return true;
    }
    endZoom(why) {
      if (!this.zoomState) return;
      const z = this.zoomState; this.zoomState = null; this.hov = [];
      this.emit({ type: 'zoom', phase: 'end', factor: 1, cx: z.cx, cy: z.cy, why, metrics: { turnedDeg: round(deg(z.total), 0) } });
    }

    // L: two straight legs, the first going down, the second going right (or left, mirrored for left hands).
    lCheck(p) {
      const c = this.cfg.lshape;
      const win = this.hov.filter((q) => p.t - q.t <= c.maxMs);
      if (win.length < 6) return false;
      const rs = resample(win, 4);
      const poly = rdp(rs, 7);
      if (poly.length < 3) return false;
      const v0 = poly[poly.length - 3], v1 = poly[poly.length - 2], v2 = poly[poly.length - 1];
      if (d2(v2, p) > 12) return false;                              // the L must end where the pen is now
      // both legs must be really straight, so arcs of a circle never count as an L
      const i0 = rs.indexOf(v0), i1 = rs.indexOf(v1), i2 = rs.indexOf(v2);
      const legStraight = (a, b) => d2(rs[a], rs[b]) / Math.max(1, pathLen(rs.slice(a, b + 1)));
      // an arc bends: compare the heading of a leg's first half with its second half (robust to hand jitter).
      // Points within 16px of the corner are left out, so a rounded corner still counts.
      const legBend = (a, b) => {
        const seg = rs.slice(a, b + 1).filter((q) => d2(q, v1) >= 16);
        if (seg.length < 5) return 0;
        const m = seg[Math.floor(seg.length / 2)], s0 = seg[0], s1 = seg[seg.length - 1];
        return Math.abs(deg(wrap(Math.atan2(s1.y - m.y, s1.x - m.x) - Math.atan2(m.y - s0.y, m.x - s0.x))));
      };
      if (i0 < 0 || i1 < 0 || i2 < 0 || legStraight(i0, i1) < 0.93 || legStraight(i1, i2) < 0.93) return false;
      if (legBend(i0, i1) > 14 || legBend(i1, i2) > 14) return false;
      const a1 = deg(Math.atan2(v1.y - v0.y, v1.x - v0.x)), a2 = deg(Math.atan2(v2.y - v1.y, v2.x - v1.x));
      const l1 = d2(v0, v1), l2 = d2(v1, v2);
      const down = Math.abs(a1 - 90) <= c.angleTol;
      const side = Math.abs(a2) <= c.angleTol ? 'right' : Math.abs(Math.abs(a2) - 180) <= c.angleTol ? 'left' : null;
      const corner = Math.abs(deg(wrap((a2 - a1) * Math.PI / 180)));   // a real L turns ~90 deg; circle chords turn ~50
      if (!down || !side || l1 < c.minLeg || l2 < c.minLeg || corner < 60 || corner > 120) return false;
      const t0 = win.findLast((q) => d2(q, v0) < 8) || win[0];   // time the L from when the pen left its start corner
      const dur = Math.max(1, p.t - t0.t), speed = (l1 + l2) / dur;
      const m = { leg1: round(l1, 0), leg2: round(l2, 0), angle1: round(a1, 0), angle2: round(a2, 0), ms: round(dur, 0), speed: round(speed) };
      if (speed < c.minSpeed) { this.emit({ type: 'nearMiss', of: 'lshape', metrics: m, fails: ['too slow'] }); return false; }
      this.cool.lshape = p.t + c.cooldownMs; this.cool.flick = p.t + 300; this.hov = [];
      this.emit({ type: 'lshape', side, metrics: m });
      return true;
    }

    // Flick = a burst: the pen suddenly speeds up, goes straight and level, then brakes. Judged as soon as it brakes.
    flickCheck(p) {
      const c = this.cfg.flick, H = this.hov, n = H.length;
      if (n < 3) return false;
      const sp = (i) => d2(H[i], H[i - 1]) / Math.max(1, H[i].t - H[i - 1].t);
      const v = sp(n - 1);
      let f = this.flickPending;
      if (!f) {
        if (v < c.startSpeed) return false;
        let i = n - 2; while (i > 1 && sp(i) >= c.startSpeed * 0.6) i--;      // back up to where the burst began
        const a = H[i - 1] || H[0];
        const pre = H.filter((q) => q.t <= a.t && a.t - q.t <= 100);
        const preSpeed = pre.length > 1 ? pathLen(pre) / Math.max(1, pre[pre.length - 1].t - pre[0].t) : 0;
        this.flickPending = { a, pts: H.slice(H.indexOf(a)), peak: v, preSpeed, last: p, slowSince: null, timer: setTimeout(() => this.fireFlick(), 45) };
        return false;
      }
      f.pts.push(p); f.peak = Math.max(f.peak, v);
      const dist = d2(p, f.a);
      if (dist > c.maxDist) {
        this.cancelFlick(); this.cool.flick = p.t + 250;
        if (Math.abs(p.x - f.a.x) > 2 * Math.abs(p.y - f.a.y)) this.emit({ type: 'nearMiss', of: 'flick', metrics: { dist: round(dist, 0), peak: round(f.peak) }, fails: ['went too far (looks like moving the pen)'] });
        return false;
      }
      if (p.t - f.a.t > c.maxMs) { this.cancelFlick(); return false; }      // a slow sweep, not a flick
      const ux = (p.x - f.a.x) / Math.max(1, dist), uy = (p.y - f.a.y) / Math.max(1, dist);
      const back = (p.x - f.last.x) * ux + (p.y - f.last.y) * uy < -1;
      f.last = p;
      if (back && v >= c.restSpeed) { this.cancelFlick(); return false; }   // turned back at speed: a scribble
      // braked: well below its peak for a moment (a scribble only dips at its turns for a sample or two)
      if (v < Math.max(c.restSpeed, 0.35 * f.peak)) {
        if (f.slowSince == null) f.slowSince = p.t;
        else if (p.t - f.slowSince >= 24) { this.fireFlick(p.t); return true; }
      } else f.slowSince = null;
      clearTimeout(f.timer); f.timer = setTimeout(() => this.fireFlick(), 45);
      return false;
    }
    fireFlick(t) {
      const f = this.flickPending; if (!f) return;
      this.cancelFlick();
      const c = this.cfg.flick;
      // the burst = from its start to where the pen braked (ignore the slow tail)
      let end = f.pts.length - 1; while (end > 1 && d2(f.pts[end], f.pts[end - 1]) / Math.max(1, f.pts[end].t - f.pts[end - 1].t) < c.restSpeed) end--;
      const P = f.pts.slice(0, end + 1), B = P[P.length - 1];
      const dx = B.x - f.a.x, dy = B.y - f.a.y, dist = Math.hypot(dx, dy);
      const ang = deg(Math.atan2(Math.abs(dy), Math.abs(dx))), straight = dist / Math.max(1, pathLen(P));
      const dir = dx < 0 ? 'left' : 'right';
      const m = { dist: round(dist, 0), angle: round(ang, 0), straightness: round(straight), peak: round(f.peak), before: round(f.preSpeed), ms: round(B.t - f.a.t, 0) };
      const fails = [];
      if (dist < c.minDist) fails.push('too short');
      if (ang > c.maxAngle) fails.push('not level');
      if (straight < 0.85) fails.push('not straight');
      if (f.peak < c.minPeak) fails.push('not fast enough');
      if (f.preSpeed > c.preRatio * f.peak) fails.push('no clear burst (pen was already moving fast)');
      if (this.cool.flickBlock && this.cool.flickBlock.dir === dir && B.t < this.cool.flickBlock.until) return;   // bringing the pen back
      if (fails.length) {
        if (dist >= c.minDist * 0.6 && ang <= c.maxAngle + 10 && f.peak >= c.minPeak * 0.6) this.emit({ type: 'nearMiss', of: 'flick', metrics: m, fails });
        return;
      }
      const now = t != null ? t : f.last.t;
      this.cool.flick = now + c.cooldownMs; this.cool.lshape = now + 300; this.hov = [];
      this.cool.flickBlock = { dir: dir === 'left' ? 'right' : 'left', until: now + c.returnMs };
      this.emit({ type: 'flick', dir, metrics: m });
    }
    cancelFlick() { const f = this.flickPending; if (f) { clearTimeout(f.timer); this.flickPending = null; } }
  }

  const api = { GestureEngine, DEFAULTS, scribbleMetrics, snapShape, resample, rdp, pathLen, bbox };
  root.MP = root.MP || {};
  root.MP.Gestures = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
