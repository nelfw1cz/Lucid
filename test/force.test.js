'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../renderer/js/force.js');

function ring(n) {
  const nodes = Array.from({ length: n }, (_, i) => ({ id: 'n' + i }));
  const links = nodes.map((_, i) => ({ source: 'n' + i, target: 'n' + ((i + 1) % n) }));
  return { nodes, links };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

test('раскладка: координаты конечные, остывание наступает', () => {
  const { nodes, links } = ring(30);
  const layout = F.createForceLayout(nodes, links, { width: 800, height: 600 });
  F.settle(layout, 1000);
  assert.ok(layout.isSettled());
  nodes.forEach((n) => { assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y)); });
});

test('раскладка: детерминирована для одинаковых id', () => {
  const a = ring(12), b = ring(12);
  F.settle(F.createForceLayout(a.nodes, a.links, {}), 300);
  F.settle(F.createForceLayout(b.nodes, b.links, {}), 300);
  a.nodes.forEach((n, i) => {
    assert.ok(Math.abs(n.x - b.nodes[i].x) < 1e-6);
    assert.ok(Math.abs(n.y - b.nodes[i].y) < 1e-6);
  });
});

test('раскладка: связанные узлы ближе несвязанных', () => {
  // две «звезды», не связанные между собой
  const nodes = [], links = [];
  for (const hub of ['A', 'B']) {
    nodes.push({ id: hub });
    for (let i = 0; i < 6; i++) { nodes.push({ id: hub + i }); links.push({ source: hub, target: hub + i }); }
  }
  const layout = F.settle(F.createForceLayout(nodes, links, { width: 900, height: 600 }), 800);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let linked = 0, unlinked = 0, nl = 0, nu = 0;
  for (let i = 0; i < 6; i++) {
    linked += dist(byId.get('A'), byId.get('A' + i)); nl++;
    unlinked += dist(byId.get('A'), byId.get('B' + i)); nu++;
  }
  assert.ok(linked / nl < unlinked / nu, 'в среднем связанные ближе');
  assert.ok(layout.alpha <= 0.05);
});

test('раскладка: узлы не слипаются в одну точку', () => {
  const { nodes, links } = ring(20);
  F.settle(F.createForceLayout(nodes, links, {}), 600);
  let min = Infinity;
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) min = Math.min(min, dist(nodes[i], nodes[j]));
  assert.ok(min > 8, 'минимальное расстояние ' + min);
});

test('раскладка: совпадающие стартовые позиции разводятся', () => {
  const nodes = [{ id: 'a', x: 100, y: 100 }, { id: 'b', x: 100, y: 100 }];
  F.settle(F.createForceLayout(nodes, [], {}), 300);
  assert.ok(dist(nodes[0], nodes[1]) > 1);
});

test('раскладка: закреплённые узлы не двигаются', () => {
  const nodes = [{ id: 'a', x: 10, y: 20, fixed: true }, { id: 'b' }];
  F.settle(F.createForceLayout(nodes, [{ source: 'a', target: 'b' }], {}), 200);
  assert.equal(nodes[0].x, 10);
  assert.equal(nodes[0].y, 20);
});

test('раскладка: битые рёбра и пустой граф не ломают расчёт', () => {
  const nodes = [{ id: 'a' }, { id: 'b' }];
  const layout = F.createForceLayout(nodes, [{ source: 'a', target: 'нет' }, { source: 'a', target: 'a' }], {});
  assert.doesNotThrow(() => F.settle(layout, 50));
  const empty = F.createForceLayout([], [], {});
  assert.doesNotThrow(() => empty.tick());
  assert.ok(empty.isSettled());
});

test('раскладка: restart снова запускает расчёт', () => {
  const { nodes, links } = ring(5);
  const layout = F.settle(F.createForceLayout(nodes, links, {}), 1000);
  assert.ok(layout.isSettled());
  layout.restart(0.5);
  assert.ok(!layout.isSettled());
});

test('раскладка: 2000 узлов считается за разумное время', () => {
  const nodes = Array.from({ length: 2000 }, (_, i) => ({ id: 'n' + i }));
  const links = [];
  for (let i = 1; i < nodes.length; i++) links.push({ source: 'n' + i, target: 'n' + Math.floor(i / 3) });
  const layout = F.createForceLayout(nodes, links, { width: 1600, height: 1200 });
  const t = Date.now();
  for (let i = 0; i < 20; i++) layout.tick();
  const per = (Date.now() - t) / 20;
  assert.ok(per < 150, 'тик ' + per.toFixed(1) + ' мс');
  nodes.forEach((n) => assert.ok(Number.isFinite(n.x)));
});
