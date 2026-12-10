'use strict';
/* main.js — главный процесс: окна, файловые обработчики, запуск Python, проверка обновлений.
 * Renderer не имеет доступа к диску напрямую: только через IPC-обработчики ниже.
 * Каждый путь из renderer проходит проверку (абсолютный, не корень, без «..», без NUL)
 * и обязан лежать внутри выбранной папки заметок.
 *
 * Файлы никогда не удаляются через fs.unlink/rm — только shell.trashItem (системная корзина). */

const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { spawn, execFile } = require('child_process');
const Core = require('./core.js');

const fsp = fs.promises;
const electron = require('electron');

const UPDATE_DELAY_MS = 4000;
const MAX_TOTAL_SCAN_BYTES = 256 * 1024 * 1024;
const MAX_FILES = 20000;
const MAX_DEPTH = 24;
const MAX_PY_OUTPUT = 1024 * 1024;
const MAX_PY_CODE = 1024 * 1024;
const MAX_PY_RUNS = 8;

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.userMessage = message;
  }
}

function ok(data) { return Object.assign({ ok: true }, data || {}); }
function fail(code, message) { return { ok: false, code: code, message: message }; }

function describeError(e) {
  if (e instanceof AppError) return fail(e.code, e.userMessage);
  switch (e && e.code) {
    case 'ENOENT': return fail('NOT_FOUND', 'Файл или папка не найдены');
    case 'EEXIST': return fail('EXISTS', 'Такой файл или папка уже существует');
    case 'EACCES': case 'EPERM': return fail('ACCESS', 'Нет доступа к файлу');
    case 'ENOSPC': return fail('NO_SPACE', 'Недостаточно места на диске');
    case 'ENOTDIR': return fail('NOT_DIR', 'Это не папка');
    case 'EISDIR': return fail('IS_DIR', 'Это папка, а не файл');
    case 'ENOTEMPTY': return fail('NOT_EMPTY', 'Папка не пуста');
    default: return fail('UNKNOWN', 'Ошибка: ' + (e && e.message ? e.message : String(e)));
  }
}

function createMain(deps) {
  deps = deps || {};
  const el = deps.electron || electron;
  const { app, BrowserWindow, ipcMain, dialog, shell, Menu, session } = el;
  const platform = deps.platform || process.platform;
  const baseDir = deps.baseDir || __dirname;
  const spawnFn = deps.spawn || spawn;
  const execFileFn = deps.execFile || execFile;
  const setTimeoutFn = deps.setTimeout || setTimeout;
  const pkg = deps.pkg || require('./package.json');

  const rendererIndex = path.join(baseDir, 'renderer', 'index.html');
  const rendererUrl = pathToFileURL(rendererIndex).href;

  let settings = Object.assign({}, Core.DEFAULT_SETTINGS);
  let notesRoot = null;
  let realRoot = null;
  let recents = [];
  let mainWindow = null;
  let transparentApplied = false;
  let closeApproved = false;
  let rendererReady = false;
  let pythonCache = null;
  const runs = new Map();

  /* ---------------- Настройки ---------------- */

  function settingsFile() { return path.join(app.getPath('userData'), 'settings.json'); }

  function loadSettings() {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
      settings = Object.assign({}, Core.DEFAULT_SETTINGS, Core.sanitizeSettings(raw));
      if (typeof raw.notesRoot === 'string' && Core.validateAbsolutePath(raw.notesRoot, platform).ok) notesRoot = raw.notesRoot;
      if (Array.isArray(raw.recents)) {
        recents = raw.recents.filter(function (p) { return typeof p === 'string' && Core.validateAbsolutePath(p, platform).ok; }).slice(0, 8);
      }
    } catch (e) { /* первый запуск или битый файл — остаются значения по умолчанию */ }
  }

  async function saveSettings() {
    const file = settingsFile();
    const data = JSON.stringify(Object.assign({}, settings, { notesRoot: notesRoot, recents: recents }), null, 2);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    await fsp.writeFile(tmp, data, 'utf8');
    await fsp.rename(tmp, file);
  }

  /* ---------------- Проверка путей ---------------- */

  function checkPath(p) {
    const v = Core.validateAbsolutePath(p, platform);
    if (!v.ok) throw new AppError('BAD_PATH', 'Недопустимый путь: ' + v.reason);
    return path.resolve(p);
  }

  function requireRoot() {
    if (!notesRoot) throw new AppError('NO_ROOT', 'Папка заметок не выбрана');
    return notesRoot;
  }

  /** Путь из renderer → абсолютный путь строго внутри папки заметок (с учётом симлинков). */
  async function resolveInRoot(p, opts) {
    opts = opts || {};
    const root = requireRoot();
    const resolved = checkPath(p);
    if (!Core.isPathInside(root, resolved, { platform: platform, allowSame: !!opts.allowRoot })) {
      throw new AppError('OUTSIDE_ROOT', opts.allowRoot ? 'Путь вне папки заметок' : 'Путь вне папки заметок или указывает на саму папку');
    }
    // защита от симлинков, выводящих за пределы папки
    if (!realRoot) { try { realRoot = await fsp.realpath(root); } catch (e) { realRoot = root; } }
    let cur = resolved;
    for (;;) {
      try {
        const real = await fsp.realpath(cur);
        if (!Core.isPathInside(realRoot, real, { platform: platform, allowSame: true })) {
          throw new AppError('OUTSIDE_ROOT', 'Путь ведёт за пределы папки заметок (символическая ссылка)');
        }
        break;
      } catch (e) {
        if (e instanceof AppError) throw e;
        if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
        const parent = path.dirname(cur);
        if (parent === cur || !Core.isPathInside(root, parent, { platform: platform, allowSame: true })) break;
        cur = parent;
      }
    }
    return resolved;
  }

  function toRel(abs) { return path.relative(requireRoot(), abs).split(path.sep).join('/'); }

  function requireMdPath(abs) {
    if (!/\.md$/i.test(abs)) throw new AppError('NOT_NOTE', 'Это не заметка (.md)');
  }

  /* ---------------- Папка заметок ---------------- */

  async function setRoot(dir) {
    const abs = checkPath(dir);
    const st = await fsp.stat(abs);
    if (!st.isDirectory()) throw new AppError('NOT_DIR', 'Это не папка');
    notesRoot = abs;
    try { realRoot = await fsp.realpath(abs); } catch (e) { realRoot = abs; }
    recents = [abs].concat(recents.filter(function (r) { return r !== abs; })).slice(0, 8);
    await saveSettings();
    return abs;
  }

  async function scanFolder(known) {
    const root = requireRoot();
    known = known && typeof known === 'object' ? known : {};
    const notes = [];
    const dirs = [];
    let files = 0, totalBytes = 0, truncated = false;

    async function walk(dir, depth) {
      if (depth > MAX_DEPTH || truncated) return;
      let entries;
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { return; }
      entries.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
      const pending = [];
      for (const ent of entries) {
        if (ent.name[0] === '.' || ent.name === 'node_modules') continue;
        if (ent.isSymbolicLink()) continue;
        const abs = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          dirs.push(toRel(abs));
          pending.push({ dir: abs });
        } else if (ent.isFile() && /\.md$/i.test(ent.name)) {
          if (files >= MAX_FILES) { truncated = true; break; }
          files++;
          notes.push(await readNoteEntry(abs));
        }
      }
      for (const p of pending) await walk(p.dir, depth + 1);
    }

    async function readNoteEntry(abs) {
      const rel = toRel(abs);
      const entry = { rel: rel, abs: abs, mtimeMs: 0, size: 0 };
      try {
        const st = await fsp.stat(abs);
        entry.mtimeMs = st.mtimeMs;
        entry.size = st.size;
        if (st.size > Core.MAX_NOTE_BYTES) { entry.tooLarge = true; return entry; }
        if (known[rel] === st.mtimeMs) { entry.unchanged = true; return entry; }
        if (totalBytes + st.size > MAX_TOTAL_SCAN_BYTES) { entry.skipped = true; truncated = true; return entry; }
        const buf = await fsp.readFile(abs);
        totalBytes += buf.length;
        if (isBinary(buf)) { entry.binary = true; return entry; }
        entry.content = decode(buf);
      } catch (e) { entry.error = true; }
      return entry;
    }

    await walk(root, 0);
    return { root: root, notes: notes, dirs: dirs, truncated: truncated };
  }

  function isBinary(buf) {
    const n = Math.min(buf.length, 8000);
    for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
    return false;
  }

  function decode(buf) {
    const s = buf.toString('utf8');
    return s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
  }

  /* ---------------- Обработчики IPC ---------------- */

  const handlers = Object.create(null);

  handlers['app:init'] = async function () {
    rendererReady = true;
    const repo = Core.parseGithubRepo(pkg.repository);
    return ok({
      settings: settings,
      root: notesRoot,
      recents: recents,
      platform: platform,
      version: pkg.version,
      name: pkg.productName || pkg.name,
      description: pkg.description || '',
      license: pkg.license || '',
      transparentApplied: transparentApplied,
      repoUrl: repo && repo.owner !== 'CHANGE-ME' ? 'https://github.com/' + repo.owner + '/' + repo.repo : null
    });
  };

  handlers['settings:set'] = async function (payload) {
    const patch = Core.sanitizeSettings(payload && payload.patch);
    if ('pythonPath' in patch) pythonCache = null;
    settings = Object.assign({}, settings, patch);
    await saveSettings();
    return ok({ settings: settings });
  };

  handlers['fs:chooseFolder'] = async function () {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Выберите папку заметок',
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths || !res.filePaths.length) return ok({ canceled: true, root: notesRoot });
    const picked = res.filePaths[0];
    const v = Core.validateAbsolutePath(picked, platform);
    if (!v.ok) throw new AppError('BAD_PATH', 'Эту папку выбрать нельзя: ' + v.reason);
    return ok({ canceled: false, root: await setRoot(picked) });
  };

  handlers['fs:openRecent'] = async function (payload) {
    const p = payload && payload.path;
    if (recents.indexOf(p) === -1) throw new AppError('NOT_RECENT', 'Этой папки нет в списке недавних');
    return ok({ root: await setRoot(p) });
  };

  handlers['fs:scan'] = async function (payload) {
    return ok(await scanFolder(payload && payload.known));
  };

  handlers['fs:read'] = async function (payload) {
    const abs = await resolveInRoot(payload && payload.path);
    requireMdPath(abs);
    const st = await fsp.stat(abs);
    if (!st.isFile()) throw new AppError('IS_DIR', 'Это не файл');
    if (st.size > Core.MAX_NOTE_BYTES) throw new AppError('TOO_LARGE', 'Файл больше 5 МБ — он не открывается в приложении');
    const buf = await fsp.readFile(abs);
    if (isBinary(buf)) throw new AppError('BINARY', 'Это бинарный файл, его нельзя открыть как заметку');
    return ok({ content: decode(buf), mtimeMs: st.mtimeMs, size: st.size });
  };

  handlers['fs:write'] = async function (payload) {
    payload = payload || {};
    if (typeof payload.content !== 'string') throw new AppError('BAD_ARGS', 'Нет содержимого для записи');
    if (Buffer.byteLength(payload.content, 'utf8') > Core.MAX_NOTE_BYTES) {
      throw new AppError('TOO_LARGE', 'Заметка больше 5 МБ — сохранить нельзя');
    }
    const abs = await resolveInRoot(payload.path);
    requireMdPath(abs);
    let existing = null;
    try { existing = await fsp.stat(abs); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (existing && existing.isDirectory()) throw new AppError('IS_DIR', 'Это папка, а не файл');
    if (existing && typeof payload.expectedMtime === 'number' && !payload.force &&
        Math.abs(existing.mtimeMs - payload.expectedMtime) > 1) {
      return fail('CONFLICT', 'Файл изменён на диске другой программой');
    }
    // запись через временный файл и переименование: при сбое старая версия остаётся целой.
    // Временный файл начинается с точки — приложение его не показывает.
    const tmp = path.join(path.dirname(abs), '.' + path.basename(abs) + '.' + process.pid + '.' + Date.now() + '.tmp');
    await fsp.writeFile(tmp, payload.content, 'utf8');
    if (existing) { try { await fsp.chmod(tmp, existing.mode & 0o777); } catch (e) { /* не критично */ } }
    await fsp.rename(tmp, abs);
    const st = await fsp.stat(abs);
    return ok({ mtimeMs: st.mtimeMs, size: st.size });
  };

  handlers['fs:create'] = async function (payload) {
    payload = payload || {};
    let dir = await resolveInRoot(payload.dir, { allowRoot: true });
    const dst = await fsp.stat(dir);
    if (!dst.isDirectory()) throw new AppError('NOT_DIR', 'Это не папка');
    const subdirs = Array.isArray(payload.subdirs) ? payload.subdirs : [];
    for (const sd of subdirs) {
      const v = Core.validateEntryName(sd);
      if (!v.ok) throw new AppError('BAD_NAME', 'Недопустимое имя папки: ' + v.reason);
      dir = path.join(dir, v.name);
      await resolveInRoot(dir);
      try { await fsp.mkdir(dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (payload.kind === 'dir') {
      const v = Core.validateEntryName(payload.name);
      if (!v.ok) throw new AppError('BAD_NAME', v.reason);
      const target = path.join(dir, v.name);
      await resolveInRoot(target);
      await fsp.mkdir(target);
      return ok({ abs: target, rel: toRel(target), kind: 'dir' });
    }
    const v = Core.validateNoteName(payload.name);
    if (!v.ok) throw new AppError('BAD_NAME', v.reason);
    const content = typeof payload.content === 'string' ? payload.content : '';
    if (Buffer.byteLength(content, 'utf8') > Core.MAX_NOTE_BYTES) throw new AppError('TOO_LARGE', 'Содержимое больше 5 МБ');
    const target = path.join(dir, v.name + '.md');
    await resolveInRoot(target);
    try {
      await fsp.writeFile(target, content, { encoding: 'utf8', flag: 'wx' });
    } catch (e) {
      if (e.code === 'EEXIST') throw new AppError('EXISTS', 'Заметка «' + v.name + '» уже существует');
      throw e;
    }
    const st = await fsp.stat(target);
    return ok({ abs: target, rel: toRel(target), mtimeMs: st.mtimeMs, kind: 'file' });
  };

  handlers['fs:rename'] = async function (payload) {
    payload = payload || {};
    const abs = await resolveInRoot(payload.path);
    const st = await fsp.lstat(abs);
    let newName;
    if (st.isDirectory()) {
      const v = Core.validateEntryName(payload.newName);
      if (!v.ok) throw new AppError('BAD_NAME', v.reason);
      newName = v.name;
    } else {
      requireMdPath(abs);
      const v = Core.validateNoteName(payload.newName);
      if (!v.ok) throw new AppError('BAD_NAME', v.reason);
      newName = v.name + '.md';
    }
    const target = path.join(path.dirname(abs), newName);
    await resolveInRoot(target);
    if (target.toLowerCase() !== abs.toLowerCase()) {
      let exists = true;
      try { await fsp.lstat(target); } catch (e) { if (e.code === 'ENOENT') exists = false; else throw e; }
      if (exists) throw new AppError('EXISTS', '«' + newName + '» уже существует');
    }
    await fsp.rename(abs, target);
    return ok({ abs: target, rel: toRel(target), kind: st.isDirectory() ? 'dir' : 'file' });
  };

  /** Удаление — только в системную корзину. Никакого fs.unlink / fs.rm. */
  handlers['fs:trash'] = async function (payload) {
    const abs = await resolveInRoot(payload && payload.path);
    await fsp.lstat(abs);
    try {
      await shell.trashItem(abs);
    } catch (e) {
      throw new AppError('TRASH_FAILED', 'Не удалось переместить в корзину: ' + (e && e.message ? e.message : e));
    }
    return ok({});
  };

  handlers['fs:reveal'] = async function (payload) {
    const abs = await resolveInRoot(payload && payload.path, { allowRoot: true });
    shell.showItemInFolder(abs);
    return ok({});
  };

  /* ---------------- Python ---------------- */

  function pythonCandidates() {
    const custom = settings.pythonPath;
    if (custom) {
      if (!(Core.validateAbsolutePath(custom, platform).ok || /^[\w.\-]+$/.test(custom))) {
        throw new AppError('BAD_PYTHON', 'Путь к Python указан неверно: нужен абсолютный путь или имя команды');
      }
      return [{ cmd: custom, args: [] }];
    }
    if (platform === 'win32') return [{ cmd: 'py', args: ['-3'] }, { cmd: 'python', args: [] }, { cmd: 'python3', args: [] }];
    return [{ cmd: 'python3', args: [] }, { cmd: 'python', args: [] }];
  }

  function probe(c) {
    return new Promise(function (resolve) {
      try {
        execFileFn(c.cmd, c.args.concat(['--version']), { timeout: 8000, windowsHide: true }, function (err, stdout, stderr) {
          if (err) return resolve(null);
          const text = String(stdout || stderr || '').trim();
          resolve(/^Python\s+3/i.test(text) ? text : null);
        });
      } catch (e) { resolve(null); }
    });
  }

  async function resolvePython() {
    if (pythonCache) return pythonCache;
    for (const c of pythonCandidates()) {
      const version = await probe(c);
      if (version) { pythonCache = { cmd: c.cmd, args: c.args, version: version }; return pythonCache; }
    }
    throw new AppError('NO_PYTHON', 'Python 3 не найден. Установите его или укажите путь в настройках.');
  }

  handlers['py:info'] = async function () {
    pythonCache = null;
    const py = await resolvePython();
    return ok({ version: py.version, command: py.cmd });
  };

  function send(wc, channel, payload) {
    try { if (wc && !(wc.isDestroyed && wc.isDestroyed())) wc.send(channel, payload); } catch (e) { /* окно закрыто */ }
  }

  function killRun(run) {
    const child = run.child;
    if (!child || child.exitCode !== null || child.killed && platform === 'win32') return;
    try {
      if (platform === 'win32') {
        execFileFn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, function () {});
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch (e) { child.kill('SIGTERM'); }
        const t = setTimeoutFn(function () {
          if (child.exitCode === null) { try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { try { child.kill('SIGKILL'); } catch (e2) { /* уже завершён */ } } }
        }, 2000);
        if (t && t.unref) t.unref();
      }
    } catch (e) { /* процесс уже завершён */ }
  }

  function killAllRuns() { runs.forEach(killRun); }

  /** Запуск кода из заметки. Вызывается только по явной команде из интерфейса. */
  handlers['py:run'] = async function (payload, event) {
    payload = payload || {};
    if (typeof payload.id !== 'string' || !/^[\w-]{1,80}$/.test(payload.id)) throw new AppError('BAD_ARGS', 'Неверный идентификатор запуска');
    if (typeof payload.code !== 'string') throw new AppError('BAD_ARGS', 'Нет кода для запуска');
    if (Buffer.byteLength(payload.code, 'utf8') > MAX_PY_CODE) throw new AppError('TOO_LARGE', 'Код слишком длинный');
    if (runs.has(payload.id)) throw new AppError('BUSY', 'Этот блок уже выполняется');
    if (runs.size >= MAX_PY_RUNS) throw new AppError('TOO_MANY', 'Слишком много одновременных запусков');
    const note = await resolveInRoot(payload.path);
    requireMdPath(note);
    const cwd = path.dirname(note);
    const py = await resolvePython();

    const wc = event && event.sender;
    const id = payload.id;
    const env = Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' });
    const child = spawnFn(py.cmd, py.args.concat(['-u', '-']), {
      cwd: cwd, env: env, windowsHide: true, detached: platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
    });
    const run = { child: child, stopped: false, bytes: 0, truncated: false, buf: [], timer: null };
    runs.set(id, run);

    function flush() {
      run.timer = null;
      if (!run.buf.length) return;
      const chunks = run.buf; run.buf = [];
      send(wc, 'py:data', { id: id, chunks: chunks });
    }
    function push(stream, text) {
      if (run.truncated) return;
      run.bytes += Buffer.byteLength(text, 'utf8');
      if (run.bytes > MAX_PY_OUTPUT) {
        run.truncated = true;
        run.buf.push({ stream: 'stderr', data: '\n[вывод превысил 1 МБ — процесс остановлен]\n' });
        flush();
        killRun(run);
        return;
      }
      const last = run.buf[run.buf.length - 1];
      if (last && last.stream === stream) last.data += text; else run.buf.push({ stream: stream, data: text });
      if (!run.timer) run.timer = setTimeoutFn(flush, 30);
    }

    if (child.stdout) { child.stdout.setEncoding('utf8'); child.stdout.on('data', function (d) { push('stdout', d); }); }
    if (child.stderr) { child.stderr.setEncoding('utf8'); child.stderr.on('data', function (d) { push('stderr', d); }); }
    let finished = false;
    function finish(info) {
      if (finished) return;
      finished = true;
      flush();
      runs.delete(id);
      send(wc, 'py:exit', Object.assign({ id: id, stopped: run.stopped, truncated: run.truncated }, info));
    }
    child.on('error', function (e) { finish({ code: null, signal: null, error: e && e.message ? e.message : String(e) }); });
    child.on('close', function (code, signal) { finish({ code: code, signal: signal || null }); });
    if (child.stdin) {
      child.stdin.on('error', function () { /* процесс мог завершиться раньше, чем прочитал код */ });
      child.stdin.end(payload.code, 'utf8');
    }
    return ok({ started: true, python: py.version, cwd: cwd });
  };

  handlers['py:stop'] = async function (payload) {
    const run = runs.get(payload && payload.id);
    if (!run) throw new AppError('NOT_RUNNING', 'Этот блок сейчас не выполняется');
    run.stopped = true;
    killRun(run);
    return ok({});
  };

  /* ---------------- Темы ---------------- */

  async function readThemeDir(dir, builtin, themes, errors, seen) {
    let names;
    try { names = await fsp.readdir(dir); } catch (e) { return; }
    names.sort();
    for (const name of names) {
      if (!/\.json$/i.test(name)) continue;
      const file = path.join(dir, name);
      try {
        const st = await fsp.stat(file);
        if (st.size > 64 * 1024) throw new Error('файл темы больше 64 КБ');
        const v = Core.validateTheme(JSON.parse(await fsp.readFile(file, 'utf8')));
        if (!v.ok) { errors.push({ file: name, errors: v.errors }); continue; }
        if (seen.has(v.theme.id)) { errors.push({ file: name, errors: ['Тема с id «' + v.theme.id + '» уже есть'] }); continue; }
        seen.add(v.theme.id);
        v.theme.builtin = builtin;
        themes.push(v.theme);
      } catch (e) {
        errors.push({ file: name, errors: [e && e.message ? e.message : String(e)] });
      }
    }
  }

  handlers['theme:list'] = async function () {
    const themes = [], errors = [], seen = new Set();
    await readThemeDir(path.join(baseDir, 'renderer', 'themes'), true, themes, errors, seen);
    const userDir = path.join(app.getPath('userData'), 'themes');
    await readThemeDir(userDir, false, themes, errors, seen);
    return ok({ themes: themes, errors: errors, userDir: userDir });
  };

  /* ---------------- Внешние ссылки, окно, перезапуск ---------------- */

  async function openExternalSafe(url) {
    if (!Core.isAllowedExternalUrl(url)) throw new AppError('BLOCKED', 'Открывать можно только ссылки на https://github.com/');
    await shell.openExternal(url);
  }

  handlers['app:openExternal'] = async function (payload) {
    await openExternalSafe(payload && payload.url);
    return ok({});
  };

  handlers['app:relaunch'] = async function () {
    killAllRuns();
    app.relaunch();
    app.quit();
    return ok({});
  };

  handlers['app:closeApproved'] = async function () {
    closeApproved = true;
    if (mainWindow) mainWindow.close();
    return ok({});
  };

  /* ---------------- Обновления ---------------- */

  function getFetch() {
    if (deps.fetch) return deps.fetch;
    if (el.net && typeof el.net.fetch === 'function') return el.net.fetch.bind(el.net);
    return globalThis.fetch;
  }

  /** Смотрит последний релиз на GitHub. Ничего не скачивает. */
  async function checkForUpdate() {
    const repo = Core.parseGithubRepo(pkg.repository);
    const current = pkg.version;
    if (!repo || repo.owner === 'CHANGE-ME') return { status: 'unconfigured', current: current };
    const doFetch = getFetch();
    if (typeof doFetch !== 'function') return { status: 'error', current: current };
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 10000) : null;
    try {
      const res = await doFetch('https://api.github.com/repos/' + repo.owner + '/' + repo.repo + '/releases/latest', {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'GlassNotes/' + current,
          'X-GitHub-Api-Version': '2022-11-28'
        },
        signal: ctrl ? ctrl.signal : undefined
      });
      if (!res.ok) return { status: 'error', current: current };
      const data = await res.json();
      if (!data || typeof data.tag_name !== 'string' || data.draft || data.prerelease) return { status: 'current', current: current };
      const releasesUrl = 'https://github.com/' + repo.owner + '/' + repo.repo + '/releases/latest';
      const url = typeof data.html_url === 'string' && Core.isAllowedExternalUrl(data.html_url) &&
        data.html_url.indexOf('https://github.com/' + repo.owner + '/' + repo.repo + '/') === 0 ? data.html_url : releasesUrl;
      if (Core.isNewerVersion(data.tag_name, current)) return { status: 'newer', tag: data.tag_name, url: url, current: current };
      return { status: 'current', tag: data.tag_name, current: current };
    } catch (e) {
      return { status: 'error', current: current };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function showUpdateDialog(info) {
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Доступна новая версия',
      message: 'Доступна новая версия ' + info.tag,
      detail: 'У вас установлена версия ' + info.current + '.\n\nПриложение ничего не скачивает и не устанавливает само: страница загрузки откроется в браузере.',
      buttons: ['Открыть страницу загрузки', 'Позже', 'Пропустить эту версию'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
    if (res.response === 0) {
      try { await openExternalSafe(info.url); } catch (e) { /* ссылка не прошла проверку — не открываем */ }
    } else if (res.response === 2) {
      settings = Object.assign({}, settings, { skippedVersion: info.tag.replace(/^v/i, '') });
      await saveSettings();
    }
    return res.response;
  }

  async function runUpdateCheck(manual) {
    if (!manual && !settings.checkUpdates) return { status: 'disabled' };
    const info = await checkForUpdate();
    if (info.status === 'newer') {
      const skipped = settings.skippedVersion && settings.skippedVersion === info.tag.replace(/^v/i, '');
      if (manual || !skipped) await showUpdateDialog(info);
      else info.skipped = true;
    }
    return info;
  }

  function scheduleUpdateCheck() {
    const t = setTimeoutFn(function () { runUpdateCheck(false).catch(function () { /* без сети — молча */ }); }, UPDATE_DELAY_MS);
    if (t && t.unref) t.unref();
    return t;
  }

  handlers['update:check'] = async function () {
    return ok(await runUpdateCheck(true));
  };

  /* ---------------- Окно ---------------- */

  function buildWindowOptions() {
    const transparent = !!settings.transparentWindow;
    transparentApplied = transparent;
    const opts = {
      width: 1360, height: 860, minWidth: 900, minHeight: 560,
      show: false,
      title: pkg.productName || pkg.name,
      autoHideMenuBar: true,
      backgroundColor: '#0e1220',
      webPreferences: {
        preload: path.join(baseDir, 'preload.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false
      }
    };
    if (platform === 'darwin') {
      opts.titleBarStyle = 'hiddenInset';
      opts.trafficLightPosition = { x: 14, y: 14 };
    }
    if (transparent) {
      opts.backgroundColor = '#00000000';
      if (platform === 'win32') opts.backgroundMaterial = 'acrylic';        // Windows 11
      else if (platform === 'darwin') { opts.vibrancy = 'under-window'; opts.visualEffectState = 'active'; }
      else opts.transparent = true;                                          // Linux: размытие рисует композитор
    }
    return opts;
  }

  function createWindow() {
    const win = new BrowserWindow(buildWindowOptions());
    mainWindow = win;
    closeApproved = false;
    rendererReady = false;
    win.once('ready-to-show', function () { win.show(); });
    win.on('close', function (e) {
      if (closeApproved || !rendererReady) return;
      if (win.webContents && win.webContents.isCrashed && win.webContents.isCrashed()) return;
      e.preventDefault();
      send(win.webContents, 'app:request-close', {});
    });
    win.on('closed', function () { mainWindow = null; killAllRuns(); });
    win.loadFile(rendererIndex);
    return win;
  }

  function isTrusted(event) {
    const frame = event && event.senderFrame;
    const url = frame && frame.url;
    if (typeof url !== 'string') return false;
    return url.split('#')[0].split('?')[0] === rendererUrl;
  }

  function registerIpc() {
    Object.keys(handlers).forEach(function (channel) {
      ipcMain.handle(channel, async function (event, payload) {
        if (!isTrusted(event)) return fail('UNTRUSTED', 'Запрос от неизвестного источника отклонён');
        try { return await handlers[channel](payload, event); } catch (e) { return describeError(e); }
      });
    });
  }

  function hardenWebContents() {
    app.on('web-contents-created', function (_e, contents) {
      contents.on('will-navigate', function (e) { e.preventDefault(); });
      contents.on('will-attach-webview', function (e) { e.preventDefault(); });
      contents.setWindowOpenHandler(function () { return { action: 'deny' }; });
    });
    if (session && session.defaultSession) {
      session.defaultSession.setPermissionRequestHandler(function (_wc, _perm, cb) { cb(false); });
      if (session.defaultSession.setPermissionCheckHandler) session.defaultSession.setPermissionCheckHandler(function () { return false; });
    }
  }

  function start() {
    if (!app.requestSingleInstanceLock()) { app.quit(); return; }
    app.on('second-instance', function () {
      if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
    });
    hardenWebContents();
    app.on('window-all-closed', function () { if (platform !== 'darwin') app.quit(); });
    app.on('before-quit', killAllRuns);
    app.on('activate', function () { if (!mainWindow && BrowserWindow.getAllWindows().length === 0) createWindow(); });
    app.whenReady().then(function () {
      loadSettings();
      if (platform === 'darwin') {
        Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
      } else {
        Menu.setApplicationMenu(null);
      }
      registerIpc();
      createWindow();
      scheduleUpdateCheck();
    });
  }

  return {
    handlers: handlers,
    start: start,
    registerIpc: registerIpc,
    createWindow: createWindow,
    buildWindowOptions: buildWindowOptions,
    checkForUpdate: checkForUpdate,
    runUpdateCheck: runUpdateCheck,
    scheduleUpdateCheck: scheduleUpdateCheck,
    isTrusted: isTrusted,
    loadSettings: loadSettings,
    killAllRuns: killAllRuns,
    rendererUrl: rendererUrl,
    UPDATE_DELAY_MS: UPDATE_DELAY_MS,
    _state: function () {
      return { settings: settings, notesRoot: notesRoot, recents: recents, runs: runs, transparentApplied: transparentApplied, mainWindow: mainWindow };
    },
    _setRoot: setRoot
  };
}

module.exports = { createMain: createMain, AppError: AppError, UPDATE_DELAY_MS: UPDATE_DELAY_MS };

// Запуск только внутри Electron. При require из тестов (с подменой electron) ничего не стартует.
if (process.versions && process.versions.electron) {
  createMain().start();
}
