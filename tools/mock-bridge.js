/* Только для проверки интерфейса: подставляет window.notes с заметками в памяти (без Electron).
 * Выполняется в странице через page.addInitScript(installMock, data). */
module.exports = function installMock(data) {
  const ROOT = '/vault';
  const files = new Map(Object.entries(data.vault).map(([rel, content]) => [rel, { content, mtimeMs: 1000 }]));
  let settings = Object.assign({}, data.settings);
  let rootSet = data.withRoot ? ROOT : null;
  const log = (window.__log = []);
  const dataCbs = [], exitCbs = [];
  let runId = 0;
  const ok = (o) => Object.assign({ ok: true }, o || {});
  const abs = (rel) => ROOT + '/' + rel;
  const rel = (a) => a.slice(ROOT.length + 1);
  const dirs = () => {
    const s = new Set();
    files.forEach((_v, k) => { const p = k.split('/'); for (let i = 1; i < p.length; i++) s.add(p.slice(0, i).join('/')); });
    return Array.from(s).sort();
  };
  window.__vault = files;
  window.notes = Object.freeze({
    init: async () => ok({ settings, root: rootSet, recents: ['/home/user/Заметки'], platform: 'linux', version: '0.1.0', name: 'glass-notes', description: 'Заметки в .md-файлах', license: 'MIT', transparentApplied: false, repoUrl: null }),
    setSettings: async (patch) => { settings = Object.assign({}, settings, patch); log.push(['settings', patch]); return ok({ settings }); },
    chooseFolder: async () => { rootSet = ROOT; return ok({ canceled: false, root: ROOT }); },
    openRecent: async () => { rootSet = ROOT; return ok({ root: ROOT }); },
    scan: async (known) => ok({ root: ROOT, dirs: dirs(), truncated: false, notes: Array.from(files).map(([k, v]) => known && known[k] === v.mtimeMs ? { rel: k, abs: abs(k), mtimeMs: v.mtimeMs, size: v.content.length, unchanged: true } : { rel: k, abs: abs(k), mtimeMs: v.mtimeMs, size: v.content.length, content: v.content }) }),
    read: async (p) => { const f = files.get(rel(p)); return f ? ok({ content: f.content, mtimeMs: f.mtimeMs, size: f.content.length }) : { ok: false, code: 'ENOENT', message: 'Нет файла' }; },
    write: async (p, text) => { const f = files.get(rel(p)); const m = (f ? f.mtimeMs : 1000) + 1; files.set(rel(p), { content: text, mtimeMs: m }); log.push(['write', rel(p)]); return ok({ mtimeMs: m, size: text.length }); },
    create: async (o) => {
      const dir = o.dir === ROOT ? '' : rel(o.dir);
      const name = o.kind === 'dir' ? o.name : (/\.md$/i.test(o.name) ? o.name : o.name + '.md');
      const r = dir ? dir + '/' + name : name;
      if (o.kind !== 'dir') files.set(r, { content: o.content || '', mtimeMs: 1000 });
      log.push(['create', r]);
      return ok({ abs: abs(r), rel: r, mtimeMs: 1000, kind: o.kind === 'dir' ? 'dir' : 'file' });
    },
    rename: async (from, to) => ok({}),
    trash: async (p) => { files.delete(rel(p)); log.push(['trash', rel(p)]); return ok({}); },
    reveal: async () => ok({}),
    runPython: async (id, cwd, code) => {
      log.push(['py', cwd, code]);
      setTimeout(() => dataCbs.forEach((f) => f({ id, chunks: [{ stream: 'stdout', data: 'привет из mock\n' }] })), 60);
      setTimeout(() => exitCbs.forEach((f) => f({ id, code: 0 })), 140);
      return ok({ started: true, python: 'Python 3.12 (mock)', cwd });
    },
    stopPython: async () => ok({}),
    pythonInfo: async () => ok({ version: 'Python 3.12 (mock)', command: 'python3' }),
    onPythonData: (f) => { dataCbs.push(f); }, onPythonExit: (f) => { exitCbs.push(f); },
    listThemes: async () => ok({ themes: data.themes, errors: [], userDir: '/home/user/.config/glass-notes/themes' }),
    openExternal: async (u) => { log.push(['ext', u]); return ok({}); },
    checkUpdates: async () => ok({ status: 'current', current: '0.1.0' }),
    relaunch: async () => ok({}), setZoom: (z) => { log.push(['zoom', z]); },
    onCloseRequest: (f) => { window.__closeCb = f; }, closeApproved: async () => { log.push(['closeApproved']); return ok({}); }
  });
};
