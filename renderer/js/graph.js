/* graph.js — граф связей: заметки — узлы, [[ссылки]] — рёбра. SVG, раскладка силами (force.js).
 * Клик по узлу открывает заметку во вкладке-«превью», двойной клик закрепляет вкладку и переходит в редактор.
 * При наведении подсвечиваются соседи. Фильтр по тегу (общий со списком тегов) и поиск по имени. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const Force = window.GlassForce;
  const { h, $, icon, clear, debounce, motionOn, plural } = GN.util;
  const S = GN.state;
  const bus = GN.bus;
  const NS = 'http://www.w3.org/2000/svg';

  const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };

  let host, svg, viewport, edgesG, nodesG, tagSelect, queryInput, missingBox, countEl;
  let width = 400, height = 300;
  const pos = new Map();                       // id → {x, y} — координаты переживают перерисовку
  let layout = null, nodeObjs = [], nodeEls = new Map(), edgeEls = [], edgeData = [];
  let neighbors = new Map();
  let view = { x: 0, y: 0, k: 1 };
  let raf = 0, visible = false, needsRebuild = true, hovered = null, drag = null, panning = null, firstFit = true;
  let showMissing = false;

  function radius(n) { return Math.min(16, 4 + Math.sqrt(n.out + n.in) * 2.4); }

  /* ---------------- Данные ---------------- */

  function currentData() {
    const g = S.graph();
    return Core.filterGraph(g, { tag: S.tagFilter, query: queryInput ? queryInput.value : '', showMissing: showMissing });
  }

  function rebuild() {
    needsRebuild = false;
    const data = currentData();
    const prevAlpha = layout ? layout.alpha : 0;
    nodeObjs = data.nodes.map(function (n) {
      const p = pos.get(n.id);
      return { id: n.id, x: p ? p.x : undefined, y: p ? p.y : undefined, meta: n, r: radius(n) };
    });
    // новые узлы появляются рядом с соседом, чтобы граф не «взрывался»
    const byId = new Map(nodeObjs.map(function (n) { return [n.id, n]; }));
    data.edges.forEach(function (e) {
      const a = byId.get(e.source), b = byId.get(e.target);
      if (a && b) {
        if (a.x === undefined && b.x !== undefined) { a.x = b.x + (Math.random() - 0.5) * 30; a.y = b.y + (Math.random() - 0.5) * 30; }
        else if (b.x === undefined && a.x !== undefined) { b.x = a.x + (Math.random() - 0.5) * 30; b.y = a.y + (Math.random() - 0.5) * 30; }
      }
    });
    const hadPositions = nodeObjs.some(function (n) { return n.x !== undefined; });
    edgeData = data.edges.map(function (e) { return { source: e.source, target: e.target, count: e.count }; });
    layout = Force.createForceLayout(nodeObjs, edgeData, { width: width, height: height, linkDistance: 64 });
    layout.setSize(width, height);
    layout.restart(hadPositions ? Math.max(0.35, prevAlpha) : 1);

    neighbors = new Map();
    edgeData.forEach(function (e) {
      if (!neighbors.has(e.source)) neighbors.set(e.source, new Set());
      if (!neighbors.has(e.target)) neighbors.set(e.target, new Set());
      neighbors.get(e.source).add(e.target);
      neighbors.get(e.target).add(e.source);
    });

    draw(data);
    if (!motionOn()) { Force.settle(layout, 400); updatePositions(); if (firstFit) fit(); }
    else { updatePositions(); if (visible && !raf) raf = requestAnimationFrame(loop); }
    updateCount(data);
  }

  function updateCount(data) {
    if (!countEl) return;
    const q = queryInput.value.trim();
    countEl.textContent = data.nodes.length + ' ' + plural(data.nodes.length, 'заметка', 'заметки', 'заметок') + ', ' + data.edges.length + ' ' + plural(data.edges.length, 'связь', 'связи', 'связей') +
      (q ? ' · найдено: ' + data.matches.size : '');
  }

  /* ---------------- Отрисовка ---------------- */

  function draw(data) {
    clear(edgesG); clear(nodesG);
    edgeEls = data.edges.map(function (e) {
      const l = svgEl('line', { class: 'g-edge' });
      l.dataset.s = e.source; l.dataset.t = e.target;
      edgesG.append(l);
      return l;
    });
    nodeEls = new Map();
    const q = queryInput.value.trim();
    nodeObjs.forEach(function (n) {
      const m = n.meta;
      const g = svgEl('g', { class: 'g-node' + (m.missing ? ' missing' : '') + (q && !data.matches.has(n.id) ? ' faded' : '') + (q && data.matches.has(n.id) ? ' match' : '') + (n.id === S.activeRel ? ' active' : ''), tabindex: '0', role: 'button' });
      g.setAttribute('aria-label', m.title + (m.missing ? ' (заметки нет)' : '') + ', связей: ' + (m.in + m.out));
      g.dataset.id = n.id;
      const hit = svgEl('circle', { class: 'g-hit', r: n.r + 6 });
      const c = svgEl('circle', { class: 'g-dot', r: n.r });
      const t = svgEl('text', { class: 'g-label', y: n.r + 13, 'text-anchor': 'middle' });
      t.textContent = m.title;
      g.append(hit, c, t);
      nodesG.append(g);
      nodeEls.set(n.id, g);
    });
    svg.classList.toggle('labels-all', nodeObjs.length <= 60);
  }

  function updatePositions() {
    nodeObjs.forEach(function (n) {
      pos.set(n.id, { x: n.x, y: n.y });
      const g = nodeEls.get(n.id);
      if (g) g.setAttribute('transform', 'translate(' + n.x.toFixed(1) + ',' + n.y.toFixed(1) + ')');
    });
    const byId = layout ? new Map(nodeObjs.map(function (n) { return [n.id, n]; })) : new Map();
    edgeEls.forEach(function (l) {
      const a = byId.get(l.dataset.s), b = byId.get(l.dataset.t);
      if (!a || !b) return;
      l.setAttribute('x1', a.x.toFixed(1)); l.setAttribute('y1', a.y.toFixed(1));
      l.setAttribute('x2', b.x.toFixed(1)); l.setAttribute('y2', b.y.toFixed(1));
    });
  }

  function loop() {
    raf = 0;
    if (!visible || !layout) return;
    layout.tick();
    updatePositions();
    if (firstFit && layout.alpha < 0.5) { fit(); if (layout.alpha < 0.2) firstFit = false; }
    if (!layout.isSettled() || drag) raf = requestAnimationFrame(loop);
  }

  function kick(alpha) {
    if (!layout) return;
    layout.restart(alpha);
    if (!motionOn()) { Force.settle(layout, 300); updatePositions(); return; }
    if (!raf && visible) raf = requestAnimationFrame(loop);
  }

  function applyView() {
    viewport.setAttribute('transform', 'translate(' + view.x.toFixed(1) + ',' + view.y.toFixed(1) + ') scale(' + view.k.toFixed(3) + ')');
    svg.classList.toggle('labels-all', nodeObjs.length <= 60 || view.k >= 1.25);
  }

  function fit() {
    if (!nodeObjs.length) { view = { x: 0, y: 0, k: 1 }; applyView(); return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    nodeObjs.forEach(function (n) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y); });
    const pad = 40;
    const w = Math.max(1, x1 - x0), hh = Math.max(1, y1 - y0);
    const k = Math.max(0.15, Math.min(2.2, Math.min((width - pad * 2) / w, (height - pad * 2) / hh)));
    view = { k: k, x: width / 2 - ((x0 + x1) / 2) * k, y: height / 2 - ((y0 + y1) / 2) * k };
    applyView();
  }

  function centerOn(id) {
    const n = nodeObjs.find(function (o) { return o.id === id; });
    if (!n) return;
    view.k = Math.max(view.k, 1);
    view.x = width / 2 - n.x * view.k;
    view.y = height / 2 - n.y * view.k;
    applyView();
  }

  /* ---------------- Взаимодействие ---------------- */

  function setHover(id) {
    if (hovered === id) return;
    hovered = id;
    svg.classList.toggle('hovering', !!id);
    const near = id ? neighbors.get(id) || new Set() : null;
    nodeEls.forEach(function (g, nid) { g.classList.toggle('on', !!id && (nid === id || near.has(nid))); g.classList.toggle('self', nid === id); });
    edgeEls.forEach(function (l) { l.classList.toggle('on', !!id && (l.dataset.s === id || l.dataset.t === id)); });
  }

  function toLocal(e) {
    const r = svg.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k, sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  function nodeIdFrom(target) {
    const g = target.closest && target.closest('.g-node');
    return g ? g.dataset.id : null;
  }

  function onPointerDown(e) {
    if (e.button !== 0) return;
    const id = nodeIdFrom(e.target);
    svg.setPointerCapture(e.pointerId);
    if (id) {
      const n = nodeObjs.find(function (o) { return o.id === id; });
      drag = { id: id, node: n, moved: false, sx: e.clientX, sy: e.clientY };
      n.fixed = true;
    } else {
      panning = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
      svg.classList.add('panning');
    }
  }

  function onPointerMove(e) {
    if (drag) {
      if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3) drag.moved = true;
      if (drag.moved) {
        const p = toLocal(e);
        drag.node.x = p.x; drag.node.y = p.y;
        kick(0.3);
        updatePositions();
      }
    } else if (panning) {
      view.x = panning.vx + (e.clientX - panning.sx);
      view.y = panning.vy + (e.clientY - panning.sy);
      applyView();
    } else {
      setHover(nodeIdFrom(e.target));
    }
  }

  function onPointerUp(e) {
    if (drag) {
      drag.node.fixed = false;
      const id = drag.id, moved = drag.moved;
      drag = null;
      if (!moved) activateNode(id, e.detail >= 2 ? 'double' : 'single');
    }
    if (panning) { panning = null; svg.classList.remove('panning'); }
  }

  function activateNode(id, kind) {
    const n = nodeObjs.find(function (o) { return o.id === id; });
    if (!n) return;
    if (n.meta.missing) { if (kind === 'single') GN.links.follow(n.meta.title, null); return; }
    if (kind === 'double') GN.editor.openNote(id, { preview: false, focus: true });
    else GN.editor.openNote(id, { preview: true, focus: false });
  }

  function onWheel(e) {
    e.preventDefault();
    const p = toLocal(e);
    const k = Math.max(0.15, Math.min(4, view.k * Math.exp(-e.deltaY * 0.0015)));
    view.x = p.sx - p.x * k; view.y = p.sy - p.y * k; view.k = k;
    applyView();
  }

  function onKey(e) {
    const id = nodeIdFrom(e.target);
    if (!id) return;
    if (e.key === 'Enter') { e.preventDefault(); activateNode(id, e.shiftKey ? 'double' : 'single'); }
  }

  /* ---------------- Панель управления ---------------- */

  function fillTags() {
    const g = S.graph();
    const cur = S.tagFilter || '';
    clear(tagSelect);
    tagSelect.append(h('option', { value: '', text: 'Все теги' }));
    g.tags.forEach(function (t) { tagSelect.append(h('option', { value: t.tag, text: '#' + t.tag + ' (' + t.count + ')' })); });
    if (cur && !g.tags.some(function (t) { return t.tag === cur; })) tagSelect.append(h('option', { value: cur, text: '#' + cur + ' (0)' }));
    tagSelect.value = cur;
  }

  function onQueryChange() {
    const data = currentData();
    updateCount(data);
    nodeEls.forEach(function (g, id) {
      const q = queryInput.value.trim();
      g.classList.toggle('faded', !!q && !data.matches.has(id));
      g.classList.toggle('match', !!q && data.matches.has(id));
    });
    if (queryInput.value.trim() && data.matches.size) {
      const first = Array.from(data.matches)[0];
      if (data.matches.size === 1) centerOn(first);
    }
  }

  function refresh() {
    if (!host) return;
    fillTags();
    if (visible) rebuild(); else needsRebuild = true;
  }

  function setVisible(v) {
    visible = v;
    if (v) {
      measure();
      if (needsRebuild) rebuild();
      else if (layout && !layout.isSettled() && !raf) raf = requestAnimationFrame(loop);
    }
  }

  function measure() {
    const r = svg.getBoundingClientRect();
    if (r.width > 10 && r.height > 10) {
      width = r.width; height = r.height;
      if (layout) layout.setSize(width, height);
    }
  }

  function init() {
    const panel = $('#tab-graph');
    clear(panel);
    queryInput = h('input', { class: 'input', type: 'search', placeholder: 'Найти в графе…', 'aria-label': 'Поиск по графу', spellcheck: 'false' });
    tagSelect = h('select', { class: 'input', 'aria-label': 'Фильтр графа по тегу' });
    missingBox = h('input', { type: 'checkbox', id: 'g-missing' });
    countEl = h('div', { class: 'dim small graph-count', role: 'status' });
    const tools = h('div', { class: 'graph-tools' },
      h('div', { class: 'graph-row' }, queryInput,
        h('button', { class: 'icon-btn', type: 'button', title: 'Показать весь граф', 'aria-label': 'Показать весь граф', onclick: function () { fit(); } }, icon('expand', 16)),
        h('button', { class: 'icon-btn', type: 'button', id: 'graph-wide', title: 'Шире / уже', 'aria-label': 'Развернуть панель графа', 'aria-pressed': 'false', onclick: function () { GN.app.toggleRightWide(); } }, icon('sidebar-right', 16))),
      h('div', { class: 'graph-row' }, tagSelect,
        h('label', { class: 'check small', title: 'Показывать ссылки на заметки, которых ещё нет' }, missingBox, h('span', { text: 'Несуществующие' }))),
      countEl);
    host = h('div', { class: 'graph-host' });
    svg = svgEl('svg', { class: 'graph-svg', role: 'application', 'aria-label': 'Граф связей между заметками. Колесо — масштаб, перетаскивание — сдвиг.' });
    viewport = svgEl('g', { class: 'g-view' });
    edgesG = svgEl('g', { class: 'g-edges' });
    nodesG = svgEl('g', { class: 'g-nodes' });
    viewport.append(edgesG, nodesG);
    svg.append(viewport);
    host.append(svg);
    panel.append(tools, host);

    svg.addEventListener('pointerdown', onPointerDown);
    svg.addEventListener('pointermove', onPointerMove);
    svg.addEventListener('pointerup', onPointerUp);
    svg.addEventListener('pointercancel', onPointerUp);
    svg.addEventListener('pointerleave', function () { if (!drag && !panning) setHover(null); });
    svg.addEventListener('wheel', onWheel, { passive: false });
    svg.addEventListener('keydown', onKey);
    svg.addEventListener('focusin', function (e) { const id = nodeIdFrom(e.target); if (id) setHover(id); });
    svg.addEventListener('focusout', function () { if (!drag) setHover(null); });

    tagSelect.addEventListener('change', function () { S.setTagFilter(tagSelect.value || null); });
    queryInput.addEventListener('input', debounce(onQueryChange, 120));
    queryInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        const data = currentData();
        const first = Array.from(data.matches).find(function (id) { const n = data.nodes.find(function (x) { return x.id === id; }); return n && !n.missing; });
        if (first) { centerOn(first); GN.editor.openNote(first, { preview: true, focus: false }); }
      }
    });
    missingBox.addEventListener('change', function () { showMissing = missingBox.checked; firstFit = true; rebuild(); });

    if (window.ResizeObserver) {
      new ResizeObserver(debounce(function () { if (visible) { measure(); if (firstFit) fit(); } }, 80)).observe(host);
    }
    bus.on('graph:changed', refresh);
    bus.on('tagfilter:changed', function () { if (tagSelect) tagSelect.value = S.tagFilter || ''; firstFit = true; if (visible) rebuild(); else needsRebuild = true; });
    bus.on('tab:activated', function (tab) {
      nodeEls.forEach(function (g, id) { g.classList.toggle('active', !!tab && id === tab.rel); });
    });
    bus.on('root:changed', function () { pos.clear(); firstFit = true; refresh(); });
    fillTags();
  }

  GN.graph = { init: init, setVisible: setVisible, fit: fit, refresh: refresh, rebuild: function () { rebuild(); }, _view: function () { return view; }, _nodes: function () { return nodeObjs; } };
})();
