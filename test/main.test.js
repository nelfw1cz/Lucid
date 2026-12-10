'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { PassThrough } = require('stream');
const { EventEmitter } = require('events');
const { createFakeElectron, loadMainWith } = require('./helpers/fake-electron.js');

const ROOT_DIR = path.join(__dirname, '..');
const PKG = { name: 'glass-notes', productName: 'Glass Notes', version: '1.0.0', description: 'd', license: 'MIT', repository: 'https://github.com/acme/glass-notes' };

function tmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/** Поднимает main.js с подменой electron и выбранной папкой заметок. */
async function setup(options) {
  options = options || {};
  const fake = createFakeElectron();
  const mod = loadMainWith(fake);
  const notes = tmp('gn-notes-');
  const main = mod.createMain(Object.assign({ electron: fake.electron, baseDir: ROOT_DIR, pkg: PKG }, options.deps || {}));
  main.loadSettings();
  main.registerIpc();
  if (options.root !== false) await main._setRoot(notes);
  const call = (ch, payload, sender) => fake.invoke(ch, payload, main.rendererUrl, sender);
  return { fake, mod, main, notes, call };
}

const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

/* ---------------- Загрузка и доверие к источнику ---------------- */

test('main.js при require с подменой electron ничего не запускает', () => {
  const fake = createFakeElectron();
  let readyCalled = false;
  fake.electron.app.whenReady = () => { readyCalled = true; return Promise.resolve(); };
  loadMainWith(fake);
  assert.equal(readyCalled, false);
  assert.equal(fake.calls.windows.length, 0);
});

test('IPC: запросы не из нашего renderer отклоняются', async () => {
  const { fake, main, notes } = await setup();
  w(path.join(notes, 'a.md'), 'x');
  for (const url of ['https://evil.example/', 'file:///tmp/evil.html', undefined, '']) {
    const r = await fake.invoke('fs:scan', {}, url);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'UNTRUSTED');
  }
  const good = await fake.invoke('fs:scan', {}, main.rendererUrl + '#x');
  assert.equal(good.ok, true);
});

test('IPC: обработчик без senderFrame отклоняется', async () => {
  const { fake } = await setup();
  const fn = fake.ipc.get('fs:scan');
  const r = await fn({}, {});
  assert.equal(r.code, 'UNTRUSTED');
});

/* ---------------- Окно и безопасность ---------------- */

test('окно: contextIsolation и sandbox включены, nodeIntegration выключен', async () => {
  const { main } = await setup();
  const o = main.buildWindowOptions();
  assert.equal(o.webPreferences.contextIsolation, true);
  assert.equal(o.webPreferences.sandbox, true);
  assert.equal(o.webPreferences.nodeIntegration, false);
  assert.equal(o.webPreferences.webSecurity, true);
  assert.equal(path.basename(o.webPreferences.preload), 'preload.js');
});

test('окно: прозрачность выключена по умолчанию', async () => {
  const { main } = await setup();
  const o = main.buildWindowOptions();
  assert.ok(!o.transparent && !o.vibrancy && !o.backgroundMaterial);
});

test('окно: прозрачное окно — Acrylic (Windows), vibrancy (macOS), transparent (Linux)', async () => {
  for (const [platform, check] of [
    ['win32', (o) => assert.equal(o.backgroundMaterial, 'acrylic')],
    ['darwin', (o) => { assert.equal(o.vibrancy, 'under-window'); assert.equal(o.visualEffectState, 'active'); assert.equal(o.titleBarStyle, 'hiddenInset'); }],
    ['linux', (o) => assert.equal(o.transparent, true)]
  ]) {
    const { main, call } = await setup({ deps: { platform }, root: false });
    await call('settings:set', { patch: { transparentWindow: true } });
    const o = main.buildWindowOptions();
    assert.equal(o.backgroundColor, '#00000000', platform);
    check(o);
    assert.equal(main._state().transparentApplied, true);
  }
});

test('окно: настройка прозрачности применяется только при создании окна', async () => {
  const { main, call } = await setup();
  main.createWindow();
  await call('settings:set', { patch: { transparentWindow: true } });
  const init = await call('app:init');
  assert.equal(init.settings.transparentWindow, true);
  assert.equal(init.transparentApplied, false); // до перезапуска
});

test('окно: закрытие с несохранёнными вкладками уходит в renderer, потом закрывается', async () => {
  const { fake, main, call } = await setup();
  const win = main.createWindow();
  assert.equal(win.loaded.endsWith(path.join('renderer', 'index.html')), true);
  assert.equal(win.close(), true, 'пока renderer не готов, окно закрывается сразу');

  const win2 = main.createWindow();
  await call('app:init');
  assert.equal(win2.close(), false);
  assert.deepEqual(win2.sent.map((s) => s.ch), ['app:request-close']);
  await call('app:closeApproved');
  assert.equal(win2.closed, true);
});

test('start(): блокирует навигацию, новые окна и разрешения', async () => {
  const fake = createFakeElectron();
  const mod = loadMainWith(fake);
  const main = mod.createMain({ electron: fake.electron, baseDir: ROOT_DIR, pkg: PKG, setTimeout: () => ({ unref() {} }) });
  main.start();
  await new Promise((r) => setImmediate(r));
  const contents = new EventEmitter();
  let opener = null;
  contents.setWindowOpenHandler = (fn) => { opener = fn; };
  fake.appEvents.emit('web-contents-created', {}, contents);
  let prevented = false;
  contents.emit('will-navigate', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(opener({ url: 'https://evil.example' }), { action: 'deny' });
  let granted = null;
  fake.electron.session.defaultSession.permissionRequestHandler({}, 'media', (v) => { granted = v; });
  assert.equal(granted, false);
  assert.equal(fake.electron.session.defaultSession.permissionCheckHandler(), false);
  assert.equal(fake.calls.windows.length, 1);
  assert.equal(fake.calls.menu[0], null, 'на Linux/Windows меню нет');
});

/* ---------------- Файловый слой ---------------- */

test('fs: пути проверяются — относительные, «..», NUL, корень, вне папки', async () => {
  const { call, notes } = await setup();
  const outside = tmp('gn-out-');
  w(path.join(outside, 'secret.md'), 'секрет');
  const bad = [
    ['notes/a.md', 'BAD_PATH'],
    ['a.md', 'BAD_PATH'],
    [notes + '/../' + path.basename(outside) + '/secret.md', 'BAD_PATH'],
    // path.join сам схлопывает «..»: такой чистый путь уже вне папки
    [path.join(notes, '..', path.basename(outside), 'secret.md'), 'OUTSIDE_ROOT'],
    [notes + '/sub/../../x.md', 'BAD_PATH'],
    [notes + '/a\0.md', 'BAD_PATH'],
    ['/', 'BAD_PATH'],
    ['', 'BAD_PATH'],
    [null, 'BAD_PATH'],
    [path.join(outside, 'secret.md'), 'OUTSIDE_ROOT'],
    [notes, 'OUTSIDE_ROOT'],
    [notes + '2/a.md', 'OUTSIDE_ROOT']
  ];
  for (const [p, code] of bad) {
    const r = await call('fs:read', { path: p });
    assert.equal(r.ok, false, String(p));
    assert.equal(r.code, code, String(p));
  }
  for (const ch of ['fs:write', 'fs:rename', 'fs:trash']) {
    const r = await call(ch, { path: path.join(outside, 'secret.md'), content: 'x', newName: 'y' });
    assert.equal(r.ok, false, ch);
  }
  assert.equal(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8'), 'секрет');
});

test('fs: без выбранной папки все файловые вызовы отказывают', async () => {
  const { call } = await setup({ root: false });
  const r = await call('fs:read', { path: '/tmp/a.md' });
  assert.equal(r.code, 'NO_ROOT');
  assert.equal((await call('fs:scan', {})).code, 'NO_ROOT');
});

test('fs: символическая ссылка наружу не даёт выйти из папки', { skip: process.platform === 'win32' }, async () => {
  const { call, notes } = await setup();
  const outside = tmp('gn-out-');
  w(path.join(outside, 'secret.md'), 'секрет');
  fs.symlinkSync(outside, path.join(notes, 'link'));
  const r = await call('fs:read', { path: path.join(notes, 'link', 'secret.md') });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'OUTSIDE_ROOT');
  const wr = await call('fs:write', { path: path.join(notes, 'link', 'new.md'), content: 'x' });
  assert.equal(wr.ok, false);
  assert.equal(fs.existsSync(path.join(outside, 'new.md')), false);
  const cr = await call('fs:create', { dir: path.join(notes, 'link'), name: 'new', kind: 'file' });
  assert.equal(cr.ok, false);
});

test('fs: создание, чтение, запись, переименование', async () => {
  const { call, notes } = await setup();
  const c = await call('fs:create', { dir: notes, name: 'Идея', kind: 'file', content: '# Идея\n' });
  assert.equal(c.ok, true);
  assert.equal(c.rel, 'Идея.md');
  assert.equal(fs.readFileSync(path.join(notes, 'Идея.md'), 'utf8'), '# Идея\n');

  const dup = await call('fs:create', { dir: notes, name: 'идея.md'.replace('и', 'И'), kind: 'file' });
  assert.equal(dup.code, 'EXISTS');

  const r = await call('fs:read', { path: c.abs });
  assert.equal(r.content, '# Идея\n');

  const wr = await call('fs:write', { path: c.abs, content: 'новое', expectedMtime: r.mtimeMs });
  assert.equal(wr.ok, true);
  assert.equal(fs.readFileSync(c.abs, 'utf8'), 'новое');
  assert.deepEqual(fs.readdirSync(notes), ['Идея.md'], 'временные файлы убраны');

  const rn = await call('fs:rename', { path: c.abs, newName: 'Мысль' });
  assert.equal(rn.rel, 'Мысль.md');
  assert.equal(fs.existsSync(path.join(notes, 'Мысль.md')), true);
  assert.equal(fs.existsSync(c.abs), false);
});

test('fs: подпапки создаются, имена проверяются', async () => {
  const { call, notes } = await setup();
  const c = await call('fs:create', { dir: notes, subdirs: ['проекты', '2026'], name: 'план', kind: 'file' });
  assert.equal(c.rel, 'проекты/2026/план.md');
  const d = await call('fs:create', { dir: notes, name: 'Папка', kind: 'dir' });
  assert.equal(d.kind, 'dir');
  for (const name of ['', '../x', 'a/b', 'a:b', '.hidden', 'CON', 'a[b']) {
    const r = await call('fs:create', { dir: notes, name: name, kind: 'file' });
    assert.equal(r.ok, false, JSON.stringify(name));
  }
  const bad = await call('fs:create', { dir: notes, subdirs: ['..'], name: 'x', kind: 'file' });
  assert.equal(bad.ok, false);
  assert.equal(fs.existsSync(path.join(notes, '..', 'x.md')), false);
});

test('fs: переименование не перезаписывает существующее, папки тоже переименовываются', async () => {
  const { call, notes } = await setup();
  w(path.join(notes, 'a.md'), 'A');
  w(path.join(notes, 'b.md'), 'B');
  const r = await call('fs:rename', { path: path.join(notes, 'a.md'), newName: 'b' });
  assert.equal(r.code, 'EXISTS');
  assert.equal(fs.readFileSync(path.join(notes, 'b.md'), 'utf8'), 'B');
  fs.mkdirSync(path.join(notes, 'dir'));
  const d = await call('fs:rename', { path: path.join(notes, 'dir'), newName: 'новая' });
  assert.equal(d.kind, 'dir');
  assert.equal(fs.existsSync(path.join(notes, 'новая')), true);
  const bad = await call('fs:rename', { path: path.join(notes, 'a.md'), newName: '../out' });
  assert.equal(bad.ok, false);
});

test('fs: запись только в .md, лимит 5 МБ, бинарные и большие файлы не открываются', async () => {
  const { call, notes } = await setup();
  const txt = path.join(notes, 'a.txt');
  w(txt, 'x');
  assert.equal((await call('fs:read', { path: txt })).code, 'NOT_NOTE');
  assert.equal((await call('fs:write', { path: txt, content: 'y' })).code, 'NOT_NOTE');

  const big = 'x'.repeat(5 * 1024 * 1024 + 1);
  assert.equal((await call('fs:write', { path: path.join(notes, 'big.md'), content: big })).code, 'TOO_LARGE');
  assert.equal(fs.existsSync(path.join(notes, 'big.md')), false);
  assert.equal((await call('fs:create', { dir: notes, name: 'big2', kind: 'file', content: big })).code, 'TOO_LARGE');
  // ровно 5 МБ допускается
  const edge = 'x'.repeat(5 * 1024 * 1024);
  assert.equal((await call('fs:write', { path: path.join(notes, 'edge.md'), content: edge })).ok, true);

  w(path.join(notes, 'huge.md'), big);
  assert.equal((await call('fs:read', { path: path.join(notes, 'huge.md') })).code, 'TOO_LARGE');

  fs.writeFileSync(path.join(notes, 'bin.md'), Buffer.from([0x89, 0x50, 0x00, 0x47, 0x0d, 0x0a]));
  assert.equal((await call('fs:read', { path: path.join(notes, 'bin.md') })).code, 'BINARY');

  assert.equal((await call('fs:write', { path: path.join(notes, 'a.md'), content: 5 })).code, 'BAD_ARGS');
});

test('fs: конфликт записи, если файл изменили снаружи', async () => {
  const { call, notes } = await setup();
  const p = path.join(notes, 'a.md');
  w(p, 'v1');
  const r = await call('fs:read', { path: p });
  fs.writeFileSync(p, 'v2 снаружи');
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(p, future, future);
  const wr = await call('fs:write', { path: p, content: 'моё', expectedMtime: r.mtimeMs });
  assert.equal(wr.code, 'CONFLICT');
  assert.equal(fs.readFileSync(p, 'utf8'), 'v2 снаружи');
  const forced = await call('fs:write', { path: p, content: 'моё', expectedMtime: r.mtimeMs, force: true });
  assert.equal(forced.ok, true);
  assert.equal(fs.readFileSync(p, 'utf8'), 'моё');
});

test('fs: BOM убирается при чтении', async () => {
  const { call, notes } = await setup();
  fs.writeFileSync(path.join(notes, 'bom.md'), '﻿текст');
  assert.equal((await call('fs:read', { path: path.join(notes, 'bom.md') })).content, 'текст');
});

test('fs:scan: только .md, без скрытых, node_modules и симлинков', async () => {
  const { call, notes } = await setup();
  w(path.join(notes, 'a.md'), '[[b]]');
  w(path.join(notes, 'sub', 'b.MD'), 'B');
  w(path.join(notes, 'sub', 'deep', 'c.md'), 'C');
  w(path.join(notes, 'img.png'), 'png');
  w(path.join(notes, 'notes.txt'), 'txt');
  w(path.join(notes, '.git', 'x.md'), 'git');
  w(path.join(notes, '.hidden.md'), 'h');
  w(path.join(notes, 'node_modules', 'p', 'r.md'), 'n');
  fs.mkdirSync(path.join(notes, 'пустая'));
  if (process.platform !== 'win32') {
    const outside = tmp('gn-out-');
    w(path.join(outside, 'o.md'), 'o');
    fs.symlinkSync(outside, path.join(notes, 'link'));
  }
  const r = await call('fs:scan', {});
  assert.equal(r.ok, true);
  assert.deepEqual(r.notes.map((n) => n.rel).sort(), ['a.md', 'sub/b.MD', 'sub/deep/c.md']);
  assert.deepEqual(r.dirs.sort(), ['sub', 'sub/deep', 'пустая'].sort());
  assert.equal(r.notes.find((n) => n.rel === 'a.md').content, '[[b]]');
  assert.equal(r.notes.find((n) => n.rel === 'a.md').abs, path.join(notes, 'a.md'));
});

test('fs:scan: известные файлы не читаются заново, большие и бинарные помечаются', async () => {
  const { call, notes } = await setup();
  w(path.join(notes, 'a.md'), 'A');
  w(path.join(notes, 'huge.md'), 'x'.repeat(5 * 1024 * 1024 + 10));
  fs.writeFileSync(path.join(notes, 'bin.md'), Buffer.from([1, 2, 0, 3]));
  const first = await call('fs:scan', {});
  const a = first.notes.find((n) => n.rel === 'a.md');
  assert.equal(first.notes.find((n) => n.rel === 'huge.md').tooLarge, true);
  assert.equal(first.notes.find((n) => n.rel === 'huge.md').content, undefined);
  assert.equal(first.notes.find((n) => n.rel === 'bin.md').binary, true);
  const second = await call('fs:scan', { known: { 'a.md': a.mtimeMs } });
  const a2 = second.notes.find((n) => n.rel === 'a.md');
  assert.equal(a2.unchanged, true);
  assert.equal(a2.content, undefined);
});

/* ---------------- Корзина ---------------- */

test('fs:trash: удаляет только через shell.trashItem', async () => {
  const { fake, call, notes } = await setup();
  const p = path.join(notes, 'del.md');
  w(p, 'x');
  const r = await call('fs:trash', { path: p });
  assert.equal(r.ok, true);
  assert.deepEqual(fake.calls.trash, [p]);
  assert.equal(fs.existsSync(p), false);
  assert.equal(fs.readdirSync(fake.trashDir).length, 1, 'файл оказался в «корзине»');
});

test('fs:trash: если корзина недоступна, файл остаётся на месте (никакого запасного удаления)', async () => {
  const { fake, call, notes } = await setup();
  const p = path.join(notes, 'keep.md');
  w(p, 'важное');
  fake.state.trashFails = true;
  const r = await call('fs:trash', { path: p });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'TRASH_FAILED');
  assert.equal(fs.readFileSync(p, 'utf8'), 'важное');
});

test('fs:trash: корень, внешние пути и «..» не уходят в корзину', async () => {
  const { fake, call, notes } = await setup();
  for (const p of [notes, '/', notes + '/..', notes + '/sub/../..', path.join(notes, '..'), tmp('gn-out-')]) {
    assert.equal((await call('fs:trash', { path: p })).ok, false, p);
  }
  assert.deepEqual(fake.calls.trash, []);
});

test('fs:trash: папка целиком уходит в корзину одним вызовом', async () => {
  const { fake, call, notes } = await setup();
  w(path.join(notes, 'dir', 'a.md'), 'a');
  w(path.join(notes, 'dir', 'b.md'), 'b');
  assert.equal((await call('fs:trash', { path: path.join(notes, 'dir') })).ok, true);
  assert.deepEqual(fake.calls.trash, [path.join(notes, 'dir')]);
  assert.equal(fs.existsSync(path.join(notes, 'dir')), false);
});

test('main.js не содержит прямого удаления файлов', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'main.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const bad of [/\.unlink\w*\s*\(/, /\.rmSync\s*\(/, /\.rm\s*\(/, /\.rmdir\w*\s*\(/, /\.truncate\w*\s*\(/, /rimraf/, /del\s*\(/]) {
    assert.ok(!bad.test(src), 'найдено ' + bad);
  }
  assert.match(src, /shell\.trashItem\(/);
});

/* ---------------- Выбор папки ---------------- */

test('fs:chooseFolder: выбор, отмена, запрет корня, список недавних', async () => {
  const { fake, call } = await setup({ root: false });
  assert.equal((await call('fs:chooseFolder')).canceled, true);

  const dir = tmp('gn-pick-');
  fake.state.openDialogResult = { canceled: false, filePaths: [dir] };
  const r = await call('fs:chooseFolder');
  assert.equal(r.root, dir);
  const init = await call('app:init');
  assert.equal(init.root, dir);
  assert.deepEqual(init.recents, [dir]);

  fake.state.openDialogResult = { canceled: false, filePaths: [path.parse(dir).root] };
  const root = await call('fs:chooseFolder');
  assert.equal(root.ok, false);
  assert.equal((await call('app:init')).root, dir, 'корень не подменился');

  assert.equal((await call('fs:openRecent', { path: '/tmp' })).code, 'NOT_RECENT');
  assert.equal((await call('fs:openRecent', { path: dir })).root, dir);
});

test('настройки сохраняются на диск и читаются при следующем запуске', async () => {
  const { fake, main, call, notes } = await setup();
  const r = await call('settings:set', { patch: { theme: 'dark', zoom: 120, evil: 1, panelOpacity: 99, pythonPath: ' python3 ' } });
  assert.equal(r.settings.theme, 'dark');
  assert.equal(r.settings.zoom, 120);
  assert.equal(r.settings.panelOpacity, 1);
  assert.equal(r.settings.pythonPath, 'python3');
  assert.equal(r.settings.evil, undefined);

  const mod = loadMainWith(fake);
  const again = mod.createMain({ electron: fake.electron, baseDir: ROOT_DIR, pkg: PKG });
  again.loadSettings();
  const st = again._state();
  assert.equal(st.settings.theme, 'dark');
  assert.equal(st.settings.zoom, 120);
  assert.equal(st.notesRoot, notes);
  assert.equal(main._state().settings.theme, 'dark');
});

test('настройки: битый файл не мешает запуску', async () => {
  const fake = createFakeElectron();
  fs.writeFileSync(path.join(fake.userData, 'settings.json'), '{не json');
  const mod = loadMainWith(fake);
  const main = mod.createMain({ electron: fake.electron, baseDir: ROOT_DIR, pkg: PKG });
  assert.doesNotThrow(() => main.loadSettings());
  assert.equal(main._state().settings.theme, 'liquid-glass');
});

/* ---------------- Внешние ссылки ---------------- */

test('внешние ссылки: открывается только https://github.com/', async () => {
  const { fake, call } = await setup({ root: false });
  const good = ['https://github.com/acme/glass-notes/releases', 'https://github.com/'];
  for (const url of good) assert.equal((await call('app:openExternal', { url })).ok, true, url);
  const bad = ['http://github.com/x', 'https://evil.example/', 'https://github.com.evil.example/', 'https://github.com@evil.example/',
    'file:///etc/passwd', 'javascript:alert(1)', 'ftp://github.com/', '', null, 5];
  for (const url of bad) {
    const r = await call('app:openExternal', { url });
    assert.equal(r.ok, false, String(url));
    assert.equal(r.code, 'BLOCKED');
  }
  assert.deepEqual(fake.calls.openExternal, good);
});

/* ---------------- Обновления ---------------- */

function fakeFetch(body, status) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    if (body instanceof Error) throw body;
    return { ok: (status || 200) < 400, status: status || 200, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

test('обновления: запрос идёт на api.github.com нужного репозитория', async () => {
  const f = fakeFetch({ tag_name: 'v1.0.0', html_url: 'https://github.com/acme/glass-notes/releases/tag/v1.0.0' });
  const { main } = await setup({ deps: { fetch: f }, root: false });
  await main.checkForUpdate();
  assert.equal(f.calls[0].url, 'https://api.github.com/repos/acme/glass-notes/releases/latest');
  assert.match(f.calls[0].opts.headers['User-Agent'], /GlassNotes/);
});

test('обновления: новее / то же самое / старее / мусорный тег', async () => {
  const cases = [
    ['v1.2.0', 'newer'], ['1.0.1', 'newer'], ['v1.0.0', 'current'], ['v0.9.0', 'current'], ['nightly', 'current']
  ];
  for (const [tag, status] of cases) {
    const { main } = await setup({ deps: { fetch: fakeFetch({ tag_name: tag, html_url: 'https://github.com/acme/glass-notes/releases/tag/' + tag }) }, root: false });
    assert.equal((await main.checkForUpdate()).status, status, tag);
  }
});

test('обновления: черновики и пререлизы игнорируются', async () => {
  for (const extra of [{ draft: true }, { prerelease: true }]) {
    const { main } = await setup({ deps: { fetch: fakeFetch(Object.assign({ tag_name: 'v9.0.0' }, extra)) }, root: false });
    assert.equal((await main.checkForUpdate()).status, 'current');
  }
});

test('обновления: ссылка не с того репозитория заменяется на страницу релизов', async () => {
  for (const html_url of ['https://evil.example/x', 'https://github.com/other/repo/releases', 'javascript:alert(1)', 5]) {
    const { main } = await setup({ deps: { fetch: fakeFetch({ tag_name: 'v2.0.0', html_url }) }, root: false });
    const r = await main.checkForUpdate();
    assert.equal(r.status, 'newer');
    assert.equal(r.url, 'https://github.com/acme/glass-notes/releases/latest');
  }
});

test('обновления: ошибки сети и HTTP не бросают исключений', async () => {
  for (const f of [fakeFetch(new Error('offline')), fakeFetch({}, 403), fakeFetch({}, 500), fakeFetch(null)]) {
    const { main } = await setup({ deps: { fetch: f }, root: false });
    const r = await main.checkForUpdate();
    assert.ok(['error', 'current'].includes(r.status), r.status);
  }
});

test('обновления: без настроенного репозитория проверка не выполняется', async () => {
  for (const repository of [undefined, 'https://github.com/CHANGE-ME/glass-notes.git', 'не ссылка']) {
    const f = fakeFetch({ tag_name: 'v9.9.9' });
    const { main } = await setup({ deps: { fetch: f, pkg: Object.assign({}, PKG, { repository }) }, root: false });
    assert.equal((await main.checkForUpdate()).status, 'unconfigured');
    assert.equal(f.calls.length, 0);
  }
});

test('обновления: окно с тремя кнопками, «Открыть страницу загрузки» открывает релиз', async () => {
  const f = fakeFetch({ tag_name: 'v1.5.0', html_url: 'https://github.com/acme/glass-notes/releases/tag/v1.5.0' });
  const { fake, main } = await setup({ deps: { fetch: f }, root: false });
  fake.state.messageBoxResponse = 0;
  const r = await main.runUpdateCheck(false);
  assert.equal(r.status, 'newer');
  const box = fake.calls.messageBox[0];
  assert.equal(box.title, 'Доступна новая версия');
  assert.deepEqual(box.buttons, ['Открыть страницу загрузки', 'Позже', 'Пропустить эту версию']);
  assert.match(box.message, /v1\.5\.0/);
  assert.match(box.detail, /не скачивает и не устанавливает/);
  assert.deepEqual(fake.calls.openExternal, ['https://github.com/acme/glass-notes/releases/tag/v1.5.0']);
});

test('обновления: «Позже» ничего не открывает и не запоминает', async () => {
  const f = fakeFetch({ tag_name: 'v1.5.0' });
  const { fake, main } = await setup({ deps: { fetch: f }, root: false });
  fake.state.messageBoxResponse = 1;
  await main.runUpdateCheck(false);
  assert.deepEqual(fake.calls.openExternal, []);
  assert.equal(main._state().settings.skippedVersion, '');
  await main.runUpdateCheck(false);
  assert.equal(fake.calls.messageBox.length, 2, 'при следующем запуске спросит снова');
});

test('обновления: «Пропустить эту версию» запоминается, но следующая версия снова показывается', async () => {
  let tag = 'v1.5.0';
  const f = async () => ({ ok: true, json: async () => ({ tag_name: tag }) });
  const { fake, main } = await setup({ deps: { fetch: f }, root: false });
  fake.state.messageBoxResponse = 2;
  await main.runUpdateCheck(false);
  assert.equal(main._state().settings.skippedVersion, '1.5.0');
  assert.deepEqual(fake.calls.openExternal, []);

  fake.state.messageBoxResponse = 1;
  const again = await main.runUpdateCheck(false);
  assert.equal(again.skipped, true);
  assert.equal(fake.calls.messageBox.length, 1, 'пропущенную версию не показываем при запуске');

  await main.runUpdateCheck(true); // ручная проверка из «О программе» показывает всегда
  assert.equal(fake.calls.messageBox.length, 2);

  tag = 'v1.6.0';
  await main.runUpdateCheck(false);
  assert.equal(fake.calls.messageBox.length, 3);
});

test('обновления: настройка «проверять при запуске» отключает проверку', async () => {
  const f = fakeFetch({ tag_name: 'v9.0.0' });
  const { fake, main, call } = await setup({ deps: { fetch: f }, root: false });
  await call('settings:set', { patch: { checkUpdates: false } });
  const r = await main.runUpdateCheck(false);
  assert.equal(r.status, 'disabled');
  assert.equal(f.calls.length, 0);
  assert.equal(fake.calls.messageBox.length, 0);
});

test('обновления: проверка запускается через 4 секунды после старта', async () => {
  const timers = [];
  const { main } = await setup({ deps: { setTimeout: (fn, ms) => { timers.push(ms); return { unref() {} }; } }, root: false });
  main.scheduleUpdateCheck();
  assert.deepEqual(timers, [4000]);
  assert.equal(main.UPDATE_DELAY_MS, 4000);
});

test('обновления: ничего не скачивается — в main.js нет загрузки файлов и установки', () => {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'main.js'), 'utf8');
  assert.ok(!/autoUpdater|download\(|createWriteStream|\.pipe\(/.test(src));
});

test('app:init: репозиторий-заглушка не превращается в ссылку', async () => {
  const { call } = await setup({ root: false, deps: { pkg: Object.assign({}, PKG, { repository: 'https://github.com/CHANGE-ME/x.git' }) } });
  assert.equal((await call('app:init')).repoUrl, null);
  const real = await setup({ root: false });
  const init = await real.call('app:init');
  assert.equal(init.repoUrl, 'https://github.com/acme/glass-notes');
  assert.equal(init.version, '1.0.0');
});

/* ---------------- Python ---------------- */

function fakeSpawnFactory() {
  const log = [];
  const fn = (cmd, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const stdin = new PassThrough();
    let received = '';
    stdin.on('data', (d) => { received += d; });
    child.stdin = stdin;
    child.exitCode = null;
    child.kill = () => {};
    log.push({ cmd, args, options, child, stdinText: () => received });
    return child;
  };
  fn.log = log;
  return fn;
}

const fakeExec = (cmd, args, opts, cb) => cb(null, 'Python 3.12.1\n', '');

test('py:run: код идёт через stdin, cwd — папка заметки, вывод и завершение приходят событиями', async () => {
  const spawn = fakeSpawnFactory();
  const { call, notes } = await setup({ deps: { spawn, execFile: fakeExec } });
  w(path.join(notes, 'sub', 'n.md'), 'x');
  const sent = [];
  const sender = { isDestroyed: () => false, send: (ch, p) => sent.push([ch, p]) };

  const r = await call('py:run', { id: 'run-1', path: path.join(notes, 'sub', 'n.md'), code: 'print(1)' }, sender);
  assert.equal(r.ok, true);
  assert.equal(r.cwd, path.join(notes, 'sub'));
  const s = spawn.log[0];
  assert.equal(s.options.cwd, path.join(notes, 'sub'));
  assert.deepEqual(s.args.slice(-2), ['-u', '-']);
  assert.equal(s.options.stdio.join(), 'pipe,pipe,pipe');
  assert.equal(s.stdinText(), 'print(1)');
  assert.ok(!s.args.includes('print(1)'), 'код не попадает в аргументы командной строки');

  s.child.stdout.write('привет\n');
  s.child.stderr.write('ошибка\n');
  await new Promise((res) => setTimeout(res, 80));
  s.child.emit('close', 0, null);
  const data = sent.filter(([ch]) => ch === 'py:data').flatMap(([, p]) => p.chunks);
  assert.deepEqual(data.map((c) => [c.stream, c.data]), [['stdout', 'привет\n'], ['stderr', 'ошибка\n']]);
  const exit = sent.find(([ch]) => ch === 'py:exit')[1];
  assert.equal(exit.id, 'run-1');
  assert.equal(exit.code, 0);
  assert.equal(exit.stopped, false);
});

test('py:run: отказы — чужой путь, не .md, плохой id, повторный запуск, слишком много, нет Python', async () => {
  const spawn = fakeSpawnFactory();
  const { call, notes } = await setup({ deps: { spawn, execFile: fakeExec } });
  w(path.join(notes, 'n.md'), 'x');
  const sender = { isDestroyed: () => false, send() {} };
  const run = (extra) => call('py:run', Object.assign({ id: 'a', path: path.join(notes, 'n.md'), code: 'pass' }, extra), sender);

  assert.equal((await run({ path: '/etc/passwd' })).ok, false);
  assert.equal((await run({ path: notes + '/../x.md' })).code, 'BAD_PATH');
  assert.equal((await run({ path: tmp('gn-out-') + '/n.md' })).code, 'OUTSIDE_ROOT');
  assert.equal((await run({ path: path.join(notes, 'n.txt') })).code, 'NOT_NOTE');
  assert.equal((await run({ id: '../x' })).code, 'BAD_ARGS');
  assert.equal((await run({ id: 5 })).code, 'BAD_ARGS');
  assert.equal((await run({ code: 5 })).code, 'BAD_ARGS');
  assert.equal((await run({ code: 'x'.repeat(1024 * 1024 + 1) })).code, 'TOO_LARGE');
  assert.equal(spawn.log.length, 0, 'ни один отказ не дошёл до запуска');

  assert.equal((await run({ id: 'dup' })).ok, true);
  assert.equal((await run({ id: 'dup' })).code, 'BUSY');
  for (let i = 0; i < 7; i++) assert.equal((await run({ id: 'r' + i })).ok, true);
  assert.equal((await run({ id: 'overflow' })).code, 'TOO_MANY');
});

test('py:run: если Python не найден — понятная ошибка и ничего не запускается', async () => {
  const spawn = fakeSpawnFactory();
  const noPython = (cmd, args, opts, cb) => cb(new Error('ENOENT'));
  const { call, notes } = await setup({ deps: { spawn, execFile: noPython } });
  w(path.join(notes, 'n.md'), 'x');
  const r = await call('py:run', { id: 'a', path: path.join(notes, 'n.md'), code: 'pass' }, { send() {} });
  assert.equal(r.code, 'NO_PYTHON');
  assert.match(r.message, /Python 3 не найден/);
  assert.equal(spawn.log.length, 0);
});

test('py:run: Python 2 не принимается', async () => {
  const py2 = (cmd, args, opts, cb) => cb(null, '', 'Python 2.7.18');
  const { call, notes } = await setup({ deps: { spawn: fakeSpawnFactory(), execFile: py2 } });
  w(path.join(notes, 'n.md'), 'x');
  const r = await call('py:run', { id: 'a', path: path.join(notes, 'n.md'), code: 'pass' }, { send() {} });
  assert.equal(r.code, 'NO_PYTHON');
});

test('py: путь к интерпретатору из настроек проверяется', async () => {
  const spawn = fakeSpawnFactory();
  const { call, notes } = await setup({ deps: { spawn, execFile: fakeExec } });
  w(path.join(notes, 'n.md'), 'x');
  const run = () => call('py:run', { id: 'a' + Math.random().toString(36).slice(2, 6), path: path.join(notes, 'n.md'), code: 'pass' }, { send() {} });
  await call('settings:set', { patch: { pythonPath: 'rm -rf /; python' } });
  assert.equal((await run()).code, 'BAD_PYTHON');
  await call('settings:set', { patch: { pythonPath: '../python' } });
  assert.equal((await run()).code, 'BAD_PYTHON');
  await call('settings:set', { patch: { pythonPath: '/usr/bin/python3' } });
  assert.equal((await run()).ok, true);
  assert.equal(spawn.log[0].cmd, '/usr/bin/python3');
});

test('py:stop для неизвестного запуска — понятная ошибка', async () => {
  const { call } = await setup();
  assert.equal((await call('py:stop', { id: 'нет' })).code, 'NOT_RUNNING');
});

const HAS_PYTHON = (() => {
  const r = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  return !r.error && /^Python 3/.test((r.stdout || r.stderr || '').trim());
})();

function collector() {
  const events = [];
  let done;
  const finished = new Promise((res) => { done = res; });
  const sender = {
    isDestroyed: () => false,
    send: (ch, p) => { events.push([ch, p]); if (ch === 'py:exit') done(p); }
  };
  const out = () => events.filter(([ch]) => ch === 'py:data').flatMap(([, p]) => p.chunks);
  return { sender, finished, out, text: (stream) => out().filter((c) => !stream || c.stream === stream).map((c) => c.data).join('') };
}

test('py (настоящий Python): cwd равен папке заметки, вывод и ошибки доходят', { skip: !HAS_PYTHON }, async () => {
  const { call, notes } = await setup();
  w(path.join(notes, 'sub', 'n.md'), 'x');
  w(path.join(notes, 'sub', 'helper.py'), 'VALUE = 42\n');
  const c = collector();
  const code = 'import os, sys\nfrom helper import VALUE\nprint(os.path.realpath(os.getcwd()))\nprint(VALUE, "юникод ✓")\nsys.stderr.write("err\\n")\nsys.exit(3)';
  const r = await call('py:run', { id: 'real-1', path: path.join(notes, 'sub', 'n.md'), code }, c.sender);
  assert.equal(r.ok, true, JSON.stringify(r));
  const exit = await c.finished;
  assert.equal(exit.code, 3);
  assert.equal(c.text('stdout').split('\n')[0], fs.realpathSync(path.join(notes, 'sub')));
  assert.match(c.text('stdout'), /42 юникод ✓/);
  assert.equal(c.text('stderr'), 'err\n');
});

test('py (настоящий Python): ошибка в коде даёт traceback в stderr и код 1', { skip: !HAS_PYTHON }, async () => {
  const { call, notes } = await setup();
  w(path.join(notes, 'n.md'), 'x');
  const c = collector();
  await call('py:run', { id: 'real-2', path: path.join(notes, 'n.md'), code: 'raise ValueError("бум")' }, c.sender);
  const exit = await c.finished;
  assert.equal(exit.code, 1);
  assert.match(c.text('stderr'), /ValueError: бум/);
});

test('py (настоящий Python): кнопка «Остановить» убивает процесс', { skip: !HAS_PYTHON || process.platform === 'win32' }, async () => {
  const { call, notes, main } = await setup();
  w(path.join(notes, 'n.md'), 'x');
  const c = collector();
  const t0 = Date.now();
  await call('py:run', { id: 'real-3', path: path.join(notes, 'n.md'), code: 'import time\nprint("старт", flush=True)\ntime.sleep(60)' }, c.sender);
  await new Promise((res) => setTimeout(res, 400));
  assert.match(c.text('stdout'), /старт/);
  assert.equal(main._state().runs.size, 1);
  assert.equal((await call('py:stop', { id: 'real-3' })).ok, true);
  const exit = await c.finished;
  assert.equal(exit.stopped, true);
  assert.ok(Date.now() - t0 < 10000, 'остановился быстро');
  assert.equal(main._state().runs.size, 0);
});

test('py (настоящий Python): бесконечный вывод обрезается на 1 МБ и процесс останавливается', { skip: !HAS_PYTHON || process.platform === 'win32' }, async () => {
  const { call, notes } = await setup();
  w(path.join(notes, 'n.md'), 'x');
  const c = collector();
  await call('py:run', { id: 'real-4', path: path.join(notes, 'n.md'), code: 'while True:\n    print("x" * 1000)' }, c.sender);
  const exit = await c.finished;
  assert.equal(exit.truncated, true);
  assert.ok(c.text().length < 1.2 * 1024 * 1024);
  assert.match(c.text('stderr'), /превысил 1 МБ/);
});

test('py: запуск происходит только по вызову py:run — при открытии и сохранении ничего не запускается', async () => {
  const spawn = fakeSpawnFactory();
  const { call, notes } = await setup({ deps: { spawn, execFile: fakeExec } });
  const created = await call('fs:create', { dir: notes, name: 'код', kind: 'file', content: '```python\nprint(1)\n```\n' });
  await call('fs:read', { path: created.abs });
  await call('fs:write', { path: created.abs, content: '```python\nprint(2)\n```\n' });
  await call('fs:scan', {});
  assert.equal(spawn.log.length, 0);
});

/* ---------------- Темы ---------------- */

test('theme:list: пользовательская тема с вредным значением отклоняется, остальные грузятся', async () => {
  const { fake, call } = await setup({ root: false });
  const dir = path.join(fake.userData, 'themes');
  fs.mkdirSync(dir);
  const base = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'renderer', 'themes', 'dark.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'ok.json'), JSON.stringify(Object.assign({}, base, { id: 'my-ok', name: 'Моя' })));
  fs.writeFileSync(path.join(dir, 'evil.json'), JSON.stringify(Object.assign({}, base, { id: 'my-evil', vars: Object.assign({}, base.vars, { '--bg': 'url(https://evil.example/x.png)' }) })));
  fs.writeFileSync(path.join(dir, 'dup.json'), JSON.stringify(Object.assign({}, base, { id: 'dark' })));
  fs.writeFileSync(path.join(dir, 'broken.json'), '{нет');
  const r = await call('theme:list');
  const ids = r.themes.map((t) => t.id);
  assert.ok(ids.includes('my-ok'));
  assert.ok(!ids.includes('my-evil'));
  assert.equal(ids.filter((i) => i === 'dark').length, 1);
  assert.deepEqual(r.errors.map((e) => e.file).sort(), ['broken.json', 'dup.json', 'evil.json']);
  assert.equal(r.themes.find((t) => t.id === 'my-ok').builtin, false);
  assert.equal(r.themes.find((t) => t.id === 'dark').builtin, true);
});
