/* force.js — раскладка графа силами. Чистая математика без DOM.
 * Отталкивание считается по сетке (только соседние ячейки), поэтому подходит и для тысяч узлов. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GlassForce = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /** Детерминированный генератор, чтобы раскладка не «прыгала» от запуска к запуску. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  /**
   * nodes: [{id, x?, y?, fixed?}], links: [{source, target}] (по id).
   * Возвращает объект с tick(), alpha, nodes (с x,y,vx,vy), restart(), isSettled().
   */
  function createForceLayout(nodes, links, options) {
    options = options || {};
    const width = options.width || 800;
    const height = options.height || 600;
    const cx = width / 2, cy = height / 2;
    const linkDistance = options.linkDistance || 70;
    const repulsion = options.repulsion || 1800;
    const cutoff = options.cutoff || 260;
    const gravity = options.gravity === undefined ? 0.035 : options.gravity;
    const damping = options.damping === undefined ? 0.82 : options.damping;
    const alphaDecay = options.alphaDecay || 0.015;
    const alphaMin = options.alphaMin || 0.02;

    const byId = new Map();
    const list = nodes;
    list.forEach(function (n) {
      byId.set(n.id, n);
      const rnd = mulberry32(hashString(String(n.id)));
      if (typeof n.x !== 'number' || !isFinite(n.x)) {
        const a = rnd() * Math.PI * 2;
        const r = Math.sqrt(rnd()) * Math.min(width, height) * 0.35;
        n.x = cx + Math.cos(a) * r;
        n.y = cy + Math.sin(a) * r;
      }
      n.vx = 0; n.vy = 0;
    });

    const edges = [];
    const degree = new Map();
    links.forEach(function (l) {
      const s = byId.get(l.source), t = byId.get(l.target);
      if (!s || !t || s === t) return;
      edges.push({ s: s, t: t });
      degree.set(s.id, (degree.get(s.id) || 0) + 1);
      degree.set(t.id, (degree.get(t.id) || 0) + 1);
    });

    const layout = {
      nodes: list,
      alpha: 1,
      tick: tick,
      restart: function (a) { layout.alpha = a === undefined ? 1 : a; },
      isSettled: function () { return layout.alpha <= alphaMin; },
      setSize: function (w, h) { /* центр притяжения */ layout._cx = w / 2; layout._cy = h / 2; },
      _cx: cx,
      _cy: cy
    };

    function tick() {
      const alpha = layout.alpha;
      const n = list.length;
      if (!n) { layout.alpha = 0; return; }

      // отталкивание: сетка с ячейкой = радиусу действия
      const grid = new Map();
      for (let i = 0; i < n; i++) {
        const p = list[i];
        const key = Math.floor(p.x / cutoff) + ',' + Math.floor(p.y / cutoff);
        let cell = grid.get(key);
        if (!cell) { cell = []; grid.set(key, cell); }
        cell.push(p);
      }
      const cut2 = cutoff * cutoff;
      for (let i = 0; i < n; i++) {
        const p = list[i];
        const gx = Math.floor(p.x / cutoff), gy = Math.floor(p.y / cutoff);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const cell = grid.get((gx + dx) + ',' + (gy + dy));
            if (!cell) continue;
            for (let k = 0; k < cell.length; k++) {
              const q = cell[k];
              if (q === p) continue;
              let ddx = p.x - q.x, ddy = p.y - q.y;
              let d2 = ddx * ddx + ddy * ddy;
              if (d2 >= cut2) continue;
              if (d2 < 0.01) { ddx = (Math.random() - 0.5); ddy = (Math.random() - 0.5); d2 = ddx * ddx + ddy * ddy + 0.01; }
              const f = repulsion * alpha / d2;
              const d = Math.sqrt(d2);
              p.vx += ddx / d * f;
              p.vy += ddy / d * f;
            }
          }
        }
      }

      // пружины
      for (let i = 0; i < edges.length; i++) {
        const e = edges[i];
        let dx = e.t.x - e.s.x, dy = e.t.y - e.s.y;
        let d = Math.sqrt(dx * dx + dy * dy) || 0.01;
        const k = 0.06 * alpha * (d - linkDistance) / d;
        const ds = degree.get(e.s.id) || 1, dt = degree.get(e.t.id) || 1;
        const ws = dt / (ds + dt), wt = ds / (ds + dt);
        e.s.vx += dx * k * ws * 2; e.s.vy += dy * k * ws * 2;
        e.t.vx -= dx * k * wt * 2; e.t.vy -= dy * k * wt * 2;
      }

      // притяжение к центру и интегрирование
      const gcx = layout._cx, gcy = layout._cy;
      for (let i = 0; i < n; i++) {
        const p = list[i];
        p.vx += (gcx - p.x) * gravity * alpha;
        p.vy += (gcy - p.y) * gravity * alpha;
        if (p.fixed) { p.vx = 0; p.vy = 0; continue; }
        p.vx *= damping; p.vy *= damping;
        // защита от «взрыва»
        const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy);
        if (sp > 40) { p.vx = p.vx / sp * 40; p.vy = p.vy / sp * 40; }
        p.x += p.vx; p.y += p.vy;
      }
      layout.alpha = Math.max(0, alpha - alphaDecay * alpha - 0.0005);
    }

    return layout;
  }

  /** Прогоняет раскладку до остывания (для prefers-reduced-motion и для тестов). */
  function settle(layout, maxTicks) {
    const limit = maxTicks || 400;
    for (let i = 0; i < limit && !layout.isSettled(); i++) layout.tick();
    return layout;
  }

  return { createForceLayout: createForceLayout, settle: settle };
});
