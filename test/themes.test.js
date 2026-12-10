'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const core = require('../core.js');

const THEMES_DIR = path.join(__dirname, '..', 'renderer', 'themes');
const files = fs.readdirSync(THEMES_DIR).filter((f) => f.endsWith('.json'));
const load = (f) => JSON.parse(fs.readFileSync(path.join(THEMES_DIR, f), 'utf8'));

test('встроенные темы: тёмная, светлая и Liquid glass на месте', () => {
  const ids = files.map((f) => load(f).id).sort();
  assert.deepEqual(ids, ['dark', 'light', 'liquid-glass']);
});

for (const f of files) {
  test('тема ' + f + ' проходит валидацию', () => {
    const r = core.validateTheme(load(f));
    assert.deepEqual(r.errors, []);
    assert.equal(r.ok, true);
    assert.equal(path.basename(f, '.json'), r.theme.id, 'имя файла совпадает с id');
  });

  test('тема ' + f + ': цвета разбираются, панель задана тройкой R G B', () => {
    const t = load(f);
    const panel = core.parseColor(t.vars['--panel-rgb']);
    assert.ok(panel, '--panel-rgb');
    for (const k of ['--bg', '--blob-1', '--blob-2', '--blob-3', '--text', '--accent']) {
      assert.ok(core.parseColor(t.vars[k]), k + ' = ' + t.vars[k]);
    }
  });

  test('тема ' + f + ': текст читается на фоне (контраст не ниже 4.5)', () => {
    const t = load(f);
    const lum = (c) => {
      const a = c.slice(0, 3).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
      return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
    };
    const ratio = (x, y) => { const [a, b] = [lum(x), lum(y)].sort((m, n) => n - m); return (a + 0.05) / (b + 0.05); };
    const panel = core.parseColor(t.vars['--panel-rgb']);
    assert.ok(ratio(core.parseColor(t.vars['--text']), panel) >= 4.5, 'основной текст');
    assert.ok(ratio(core.parseColor(t.vars['--text-muted']), panel) >= 4.5, 'приглушённый текст');
    assert.ok(ratio(core.parseColor(t.vars['--accent-text']), core.parseColor(t.vars['--accent'])) >= 4.5, 'текст на акценте');
  });
}

test('Liquid glass: тип стекла liquid, тёмный режим; тёмная и светлая — frosted', () => {
  assert.equal(load('liquid-glass.json').glass, 'liquid');
  assert.equal(load('liquid-glass.json').mode, 'dark');
  assert.equal(load('dark.json').mode, 'dark');
  assert.equal(load('light.json').mode, 'light');
  assert.equal(load('dark.json').glass, 'frosted');
});

test('все встроенные темы задают одинаковый набор переменных', () => {
  const sets = files.map((f) => Object.keys(load(f).vars).sort().join());
  assert.equal(new Set(sets).size, 1);
});

const BASE = () => JSON.parse(JSON.stringify(load('dark.json')));

test('validateTheme: обязательные поля', () => {
  for (const key of ['id', 'name', 'mode', 'glass', 'vars']) {
    const t = BASE();
    delete t[key];
    assert.equal(core.validateTheme(t).ok, false, key);
  }
  for (const v of [null, undefined, 5, 'тема', [], true]) assert.equal(core.validateTheme(v).ok, false);
});

test('validateTheme: режим и тип стекла из фиксированного списка', () => {
  for (const [k, v] of [['mode', 'sepia'], ['mode', ''], ['glass', 'metal'], ['glass', 5], ['id', 'С Пробелом'], ['id', '../x'], ['id', ''], ['name', ' ']]) {
    const t = BASE(); t[k] = v;
    assert.equal(core.validateTheme(t).ok, false, k + '=' + v);
  }
  for (const g of ['none', 'frosted', 'liquid']) { const t = BASE(); t.glass = g; assert.equal(core.validateTheme(t).ok, true, g); }
});

test('validateTheme: отсутствие обязательной переменной', () => {
  for (const key of core.REQUIRED_THEME_VARS) {
    const t = BASE(); delete t.vars[key];
    const r = core.validateTheme(t);
    assert.equal(r.ok, false, key);
    assert.ok(r.errors.some((e) => e.includes(key)));
  }
});

test('validateTheme: опасные значения CSS отвергаются', () => {
  const evil = [
    'url(https://evil.example/x.png)', 'URL( "x" )', 'red; background: url(x)', 'red} body{display:none', 'expression(alert(1))',
    '@import "x"', 'javascript:alert(1)', 'var(--x)', '"quoted"', 'a\\b', 'red<script>', '', 'x'.repeat(500), 5, null, {}
  ];
  for (const v of evil) {
    const t = BASE(); t.vars['--accent'] = v;
    assert.equal(core.validateTheme(t).ok, false, JSON.stringify(v));
  }
});

test('validateTheme: имена переменных — только --латиница-и-цифры', () => {
  for (const name of ['bg', '--', '--Bg', '--a b', '--a;b', '--a:b', '--' + 'x'.repeat(50), 'width']) {
    const t = BASE(); t.vars[name] = '#fff';
    assert.equal(core.validateTheme(t).ok, false, name);
  }
  const t = BASE(); t.vars['--my-extra-1'] = '12px';
  assert.equal(core.validateTheme(t).ok, true);
});

test('validateTheme: допустимые значения — цвета, функции, градиенты', () => {
  for (const v of ['#fff', '#1234abcd', 'rgb(1, 2, 3)', 'rgba(0,0,0,.5)', 'hsl(210 50% 40%)', '10 20 30', 'transparent', '12px', '1.5',
    'linear-gradient(135deg, #123, rgba(0,0,0,0.5) 40%)']) {
    const t = BASE(); t.vars['--extra'] = v;
    assert.equal(core.validateTheme(t).ok, true, v);
  }
});

test('validateTheme: defaults — диапазоны', () => {
  for (const d of [{ panelOpacity: 0 }, { panelOpacity: 2 }, { panelOpacity: '0.5' }, { blur: -1 }, { blur: 100 }, 'x', []]) {
    const t = BASE(); t.defaults = d;
    assert.equal(core.validateTheme(t).ok, false, JSON.stringify(d));
  }
  const t = BASE(); t.defaults = { panelOpacity: 0.5, blur: 10 };
  assert.deepEqual(core.validateTheme(t).theme.defaults, { panelOpacity: 0.5, blur: 10 });
});

test('validateTheme: лишние поля не попадают в результат', () => {
  const t = BASE(); t.script = 'alert(1)'; t.__proto__ = { x: 1 };
  const r = core.validateTheme(t);
  assert.equal(r.ok, true);
  assert.equal(r.theme.script, undefined);
});

/* ---------- preload ---------- */

test('preload: наружу выставлен замороженный window.notes с ожидаемым набором вызовов', () => {
  const exposed = {};
  const invoked = [];
  const listeners = new Map();
  let zoom = null;
  const fakeElectron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: (ch, p) => { invoked.push([ch, p]); return Promise.resolve({ ok: true }); },
      on: (ch, h) => { listeners.set(ch, h); },
      removeListener: (ch) => { listeners.delete(ch); }
    },
    webFrame: { setZoomFactor: (z) => { zoom = z; }, setVisualZoomLevelLimits() {} }
  };
  const orig = Module._load;
  Module._load = function (req) { return req === 'electron' ? fakeElectron : orig.apply(this, arguments); };
  const p = path.join(__dirname, '..', 'preload.js');
  delete require.cache[require.resolve(p)];
  try { require(p); } finally { Module._load = orig; }

  const api = exposed.notes;
  assert.ok(api && Object.isFrozen(api));
  for (const k of ['init', 'chooseFolder', 'scan', 'read', 'write', 'create', 'rename', 'trash', 'runPython', 'stopPython', 'openExternal', 'listThemes', 'setSettings', 'checkUpdates', 'setZoom']) {
    assert.equal(typeof api[k], 'function', k);
  }
  // мост не даёт прямого доступа к ipcRenderer и Node
  for (const k of ['ipcRenderer', 'require', 'fs', 'process', 'shell', 'invoke', 'send']) assert.equal(api[k], undefined, k);

  api.trash('/x/y.md');
  api.write('/x/y.md', 'текст', 5, false);
  assert.deepEqual(invoked[0], ['fs:trash', { path: '/x/y.md' }]);
  assert.deepEqual(invoked[1], ['fs:write', { path: '/x/y.md', content: 'текст', expectedMtime: 5, force: false }]);

  api.setZoom(500); assert.equal(zoom, 1.6);
  api.setZoom(10); assert.equal(zoom, 0.7);
  api.setZoom('abc'); assert.equal(zoom, 1);
  api.setZoom(110); assert.equal(zoom, 1.1);

  let got = null;
  const off = api.onPythonData((p) => { got = p; });
  listeners.get('py:data')({}, { id: 'a' });
  assert.deepEqual(got, { id: 'a' });
  off();
  assert.equal(listeners.has('py:data'), false);
});
