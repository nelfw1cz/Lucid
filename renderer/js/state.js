/* state.js — общее состояние: индекс заметок, граф, вкладки, настройки.
 * Индекс живёт в памяти renderer и пересобирается из файлов; в «базу» ничего не пишется. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { debounce, unwrap } = GN.util;
  const bus = GN.bus;

  const S = {
    settings: Object.assign({}, Core.DEFAULT_SETTINGS),
    env: { platform: 'linux', version: '', transparentApplied: false },
    root: null,
    recents: [],
    notes: new Map(),   // rel → {rel, abs, content, mtimeMs, size, tooLarge, binary}
    dirs: [],
    tabs: [],
    activeRel: null,
    tagFilter: null,
    version: 0,         // растёт при любом изменении структуры или текста
    structVersion: 0,   // только при добавлении/удалении/переименовании
    _graph: null, _graphVersion: -1,
    _resolver: null, _resolverVersion: -1
  };

  const bridge = () => window.notes;

  function tabFor(rel) { return S.tabs.find(function (t) { return t.rel === rel; }) || null; }
  function activeTab() { return tabFor(S.activeRel); }

  /** Текущий текст заметки: несохранённая правка во вкладке важнее файла. */
  function contentOf(rel) {
    const t = tabFor(rel);
    if (t) return t.content;
    const n = S.notes.get(rel);
    return n && typeof n.content === 'string' ? n.content : '';
  }

  function allPaths(opts) {
    const out = [];
    S.notes.forEach(function (n, rel) {
      if (n.binary || n.tooLarge) return;
      if (!(opts && opts.templates) && Core.isTemplatePath(rel)) return;
      out.push(rel);
    });
    return out.sort();
  }

  function resolver() {
    if (S._resolver && S._resolverVersion === S.structVersion) return S._resolver;
    S._resolver = Core.createResolver(allPaths());
    S._resolverVersion = S.structVersion;
    return S._resolver;
  }

  /** Граф с «пустыми» узлами для ссылок на несуществующие заметки; шаблоны не учитываются. */
  function graph() {
    if (S._graph && S._graphVersion === S.version) return S._graph;
    const list = [];
    S.notes.forEach(function (n, rel) {
      if (n.binary || n.tooLarge) return;
      list.push({ path: rel, content: contentOf(rel) });
    });
    S._graph = Core.buildGraph(list, { exclude: Core.isTemplatePath, includeMissing: true });
    S._graphVersion = S.version;
    return S._graph;
  }

  const emitGraphChanged = debounce(function () { bus.emit('graph:changed'); }, 250);

  function touch(structural) {
    S.version++;
    if (structural) { S.structVersion++; bus.emit('notes:structure'); }
    emitGraphChanged();
  }

  /** Подтягивает список файлов с диска. Содержимое читается только у изменившихся. */
  async function refresh() {
    if (!S.root) return;
    const known = {};
    S.notes.forEach(function (n, rel) { if (typeof n.content === 'string') known[rel] = n.mtimeMs; });
    const res = unwrap(await bridge().scan(known));
    const next = new Map();
    let changed = false;
    res.notes.forEach(function (e) {
      const old = S.notes.get(e.rel);
      if (e.unchanged && old) { next.set(e.rel, Object.assign({}, old, { abs: e.abs })); return; }
      next.set(e.rel, e);
      if (!old || old.content !== e.content) changed = true;
    });
    if (next.size !== S.notes.size) changed = true;
    S.notes.forEach(function (_n, rel) { if (!next.has(rel)) changed = true; });
    const structural = next.size !== S.notes.size || Array.from(next.keys()).some(function (k) { return !S.notes.has(k); });
    const dirsChanged = res.dirs.join('\n') !== S.dirs.join('\n');
    S.notes = next;
    S.dirs = res.dirs;
    if (changed || dirsChanged) touch(structural || dirsChanged);
    bus.emit('notes:refreshed', { truncated: res.truncated });
    return res;
  }

  async function saveSettings(patch) {
    Object.assign(S.settings, patch);
    try {
      const res = unwrap(await bridge().setSettings(patch));
      return res.settings;
    } catch (e) {
      GN.util.toast('Не удалось сохранить настройки: ' + e.message, 'error');
    }
  }
  const saveSettingsSoon = (function () {
    let pending = {};
    const flush = debounce(function () { const p = pending; pending = {}; saveSettings(p); }, 400);
    return function (patch) { Object.assign(S.settings, patch); Object.assign(pending, patch); flush(); };
  })();

  function relToAbs(rel) {
    const n = S.notes.get(rel);
    if (n && n.abs) return n.abs;
    const sep = S.root && S.root.indexOf('\\') !== -1 && S.root.indexOf('/') === -1 ? '\\' : '/';
    return S.root + sep + rel.split('/').join(sep);
  }

  function setTagFilter(tag) {
    S.tagFilter = tag ? String(tag).toLowerCase() : null;
    bus.emit('tagfilter:changed', S.tagFilter);
  }

  GN.state = Object.assign(S, {
    bridge: bridge, tabFor: tabFor, activeTab: activeTab, contentOf: contentOf, allPaths: allPaths,
    resolver: resolver, graph: graph, touch: touch, refresh: refresh, saveSettings: saveSettings,
    saveSettingsSoon: saveSettingsSoon, relToAbs: relToAbs, setTagFilter: setTagFilter
  });
})();
