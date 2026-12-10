/* app.js — запуск: настройки, панели, горячие клавиши, выбор папки, закрытие окна. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { h, $, $$, icon, clear, toast, unwrap, confirmDialog, hasModal, debounce, plural } = GN.util;
  const S = GN.state;
  const bus = GN.bus;

  let appEl;

  /* ---------------- Панели ---------------- */

  function applyLayout() {
    const s = S.settings;
    const root = document.documentElement;
    root.style.setProperty('--left-open-w', s.leftWidth + 'px');
    root.style.setProperty('--right-open-w', (rightWide ? Math.min(Math.round(window.innerWidth * 0.62), 900) : s.rightWidth) + 'px');
    root.classList.toggle('left-closed', !s.leftOpen);
    root.classList.toggle('right-closed', !s.rightOpen);
    $('#toggle-left').setAttribute('aria-pressed', String(!!s.leftOpen));
    $('#toggle-right').setAttribute('aria-pressed', String(!!s.rightOpen));
    GN.graph.setVisible(!!s.rightOpen && s.rightTab === 'graph');
    if (GN.lens) GN.lens.invalidate(700);
  }

  let rightWide = false;

  function setLeftOpen(open) { S.saveSettingsSoon({ leftOpen: open }); applyLayout(); }
  function setRightOpen(open) { S.saveSettingsSoon({ rightOpen: open }); applyLayout(); }

  function setLeftTab(tab) {
    S.saveSettingsSoon({ leftTab: tab, leftOpen: true });
    $$('[data-ltab]').forEach(function (b) { const on = b.dataset.ltab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    ['files', 'search', 'tags'].forEach(function (t) { $('#tab-' + t).hidden = t !== tab; });
    applyLayout();
  }

  function setRightTab(tab) {
    S.saveSettingsSoon({ rightTab: tab, rightOpen: true });
    $$('[data-rtab]').forEach(function (b) { const on = b.dataset.rtab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    ['links', 'graph'].forEach(function (t) { $('#tab-' + t).hidden = t !== tab; });
    applyLayout();
  }

  function toggleRightWide() {
    rightWide = !rightWide;
    const b = $('#graph-wide');
    if (b) b.setAttribute('aria-pressed', String(rightWide));
    if (rightWide) { S.saveSettingsSoon({ rightOpen: true }); }
    applyLayout();
  }

  function showTag(tag) {
    S.setTagFilter(tag);
    setLeftTab('tags');
  }

  function bindTabList(selector, attr, setter) {
    const buttons = $$(selector);
    buttons.forEach(function (b) {
      b.addEventListener('click', function () { setter(b.dataset[attr]); });
      b.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const i = buttons.indexOf(b) + (e.key === 'ArrowRight' ? 1 : -1);
        const n = buttons[(i + buttons.length) % buttons.length];
        setter(n.dataset[attr]); n.focus();
      });
    });
  }

  function bindResizer(el, side) {
    let startX = 0, startW = 0;
    const move = function (e) {
      const dx = e.clientX - startX;
      const w = side === 'left' ? startW + dx : startW - dx;
      const max = Math.min(side === 'left' ? 600 : 900, window.innerWidth - 420);
      const v = Math.round(Math.max(side === 'left' ? 180 : 220, Math.min(max, w)));
      if (side === 'right') rightWide = false;
      document.documentElement.style.setProperty(side === 'left' ? '--left-open-w' : '--right-open-w', v + 'px');
      document.documentElement.style.setProperty(side === 'left' ? '--left-w' : '--right-w', v + 'px');
      S.settings[side === 'left' ? 'leftWidth' : 'rightWidth'] = v;
      if (GN.lens) GN.lens.invalidate(100);
    };
    const up = function () {
      appEl.classList.remove('resizing');
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up);
      S.saveSettingsSoon(side === 'left' ? { leftWidth: S.settings.leftWidth } : { rightWidth: S.settings.rightWidth });
      applyLayout();
    };
    el.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      startX = e.clientX;
      startW = side === 'left' ? S.settings.leftWidth : (rightWide ? Math.min(Math.round(window.innerWidth * 0.62), 900) : S.settings.rightWidth);
      appEl.classList.add('resizing');
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    });
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const d = (e.key === 'ArrowRight' ? 1 : -1) * (side === 'left' ? 1 : -1) * 16;
      const key = side === 'left' ? 'leftWidth' : 'rightWidth';
      const v = Math.max(side === 'left' ? 180 : 220, Math.min(side === 'left' ? 600 : 900, S.settings[key] + d));
      S.saveSettingsSoon({ [key]: v });
      applyLayout();
    });
  }

  /* ---------------- Масштаб ---------------- */

  function setZoom(percent) {
    const z = Core.clampZoom(percent);
    S.saveSettingsSoon({ zoom: z });
    try { S.bridge().setZoom(z); } catch (e) { /* окно без моста */ }
    const b = $('#status-zoom');
    if (b) b.textContent = z + ' %';
    if (GN.lens) GN.lens.invalidate(300);
    if (GN.graph) setTimeout(function () { GN.graph.setVisible(!!S.settings.rightOpen && S.settings.rightTab === 'graph'); }, 50);
  }

  /* ---------------- Папка заметок ---------------- */

  async function openRoot(root) {
    S.root = root;
    S.notes = new Map(); S.dirs = []; S.tabs = []; S.activeRel = null;
    S.setTagFilter(null);
    S.touch(true);
    bus.emit('root:changed');
    try { await S.refresh(); } catch (e) { toast('Не удалось прочитать папку: ' + e.message, 'error'); }
    updateWelcome();
    GN.editor.renderTabs();
    bus.emit('tab:activated', null);
    updateStatusRoot();
  }

  async function changeFolder() {
    if (!(await GN.editor.closeTabsWhere(function () { return true; }))) return;
    try {
      const r = unwrap(await S.bridge().chooseFolder());
      if (r.canceled || !r.root) return;
      const info = unwrap(await S.bridge().init());
      S.recents = info.recents;
      await openRoot(r.root);
    } catch (e) { toast(e.message, 'error'); }
  }

  async function openRecent(path) {
    if (!(await GN.editor.closeTabsWhere(function () { return true; }))) return;
    try { const r = unwrap(await S.bridge().openRecent(path)); await openRoot(r.root); }
    catch (e) { toast(e.message, 'error'); }
  }

  function updateStatusRoot() {
    const el = $('#status-root');
    if (!el) return;
    const n = Array.from(S.notes.values()).filter(function (x) { return !x.binary && !x.tooLarge; }).length;
    el.textContent = S.root ? S.root + ' · ' + n + ' ' + plural(n, 'заметка', 'заметки', 'заметок') : 'Папка не выбрана';
    el.title = S.root || '';
  }

  function updateWelcome() {
    const box = $('#editor-empty');
    clear(box);
    if (!S.root) {
      box.append(h('div', { class: 'welcome' },
        h('div', { class: 'welcome-logo' }, icon('notes', 40)),
        h('h1', { text: 'Glass Notes' }),
        h('p', { text: 'Заметки — обычные .md-файлы в папке на вашем компьютере. Выберите папку, чтобы начать.' }),
        h('button', { class: 'btn primary big', type: 'button', onclick: changeFolder }, icon('folder', 16), h('span', { text: 'Выбрать папку заметок' })),
        S.recents.length ? h('div', { class: 'recents' }, h('h3', { class: 'set-group', text: 'Недавние папки' }),
          S.recents.map(function (p) { return h('button', { class: 'recent', type: 'button', title: p, onclick: function () { openRecent(p); } }, icon('folder', 14), h('span', { text: p })); })) : null));
    } else {
      box.append(h('div', { class: 'welcome small-welcome' },
        h('p', { class: 'dim', text: 'Откройте заметку в списке слева или создайте новую.' }),
        h('div', { class: 'hint-keys' },
          h('div', {}, h('kbd', { text: 'Ctrl+N' }), ' новая заметка'),
          h('div', {}, h('kbd', { text: 'Ctrl+P' }), ' быстрое открытие'),
          h('div', {}, h('kbd', { text: 'Ctrl+Shift+F' }), ' поиск по всем заметкам'),
          h('div', {}, h('kbd', { text: 'Ctrl+G' }), ' граф связей'))));
    }
    $('#editor-empty').hidden = !!S.tabs.length;
  }

  /* ---------------- Горячие клавиши ---------------- */

  function onKeyDown(e) {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.isComposing) return;
    const code = e.code;
    // масштаб работает всегда
    if (code === 'Equal' || code === 'NumpadAdd') { e.preventDefault(); setZoom(Core.nextZoom(S.settings.zoom, 1)); return; }
    if (code === 'Minus' || code === 'NumpadSubtract') { e.preventDefault(); setZoom(Core.nextZoom(S.settings.zoom, -1)); return; }
    if (code === 'Digit0' || code === 'Numpad0') { e.preventDefault(); setZoom(100); return; }
    if (hasModal()) return;
    const shift = e.shiftKey, alt = e.altKey;
    const run = function (fn) { e.preventDefault(); fn(); };
    if (code === 'KeyP' && !shift) return run(GN.search.openQuickSwitcher);
    if (code === 'KeyF' && shift) return run(GN.search.focus);
    if (code === 'KeyN' && !shift) return run(function () { GN.explorer.newNote(); });
    if (code === 'KeyS') return run(function () { shift ? GN.editor.saveAll() : GN.editor.saveActive(); });
    if (code === 'KeyW' && !shift) return run(function () { const t = S.activeTab(); if (t) GN.editor.requestClose(t); });
    if (code === 'Tab') return run(function () { GN.editor.switchTab(shift ? -1 : 1); });
    if (code === 'PageDown') return run(function () { GN.editor.switchTab(1); });
    if (code === 'PageUp') return run(function () { GN.editor.switchTab(-1); });
    if (code === 'KeyE' && !shift) return run(GN.editor.cycleMode);
    if (code === 'KeyG' && !shift) return run(function () { setRightTab('graph'); });
    if (code === 'Backslash') return run(function () { alt ? setRightOpen(!S.settings.rightOpen) : setLeftOpen(!S.settings.leftOpen); });
    if (code === 'Comma') return run(GN.settings.open);
  }

  /* ---------------- Закрытие окна ---------------- */

  async function onCloseRequest() {
    const dirty = GN.editor.dirtyTabs();
    if (!dirty.length) { await S.bridge().closeApproved(); return; }
    const choice = await confirmDialog({
      title: 'Несохранённые изменения',
      message: dirty.length === 1 ? 'В «' + Core.noteTitle(dirty[0].rel) + '» есть несохранённые изменения.' : 'Несохранённые изменения есть в ' + dirty.length + ' ' + plural(dirty.length, 'заметке', 'заметках', 'заметках') + '.',
      detail: dirty.length > 1 ? dirty.map(function (t) { return '• ' + Core.noteTitle(t.rel); }).join('\n') : null,
      buttons: [
        { label: 'Отмена', value: null },
        { label: 'Выйти без сохранения', value: 'discard', kind: 'danger' },
        { label: 'Сохранить и выйти', value: 'save', kind: 'primary', autofocus: true }
      ]
    });
    if (!choice) return;
    if (choice === 'save' && !(await GN.editor.saveAll())) return;
    await S.bridge().closeApproved();
  }

  /* ---------------- Запуск ---------------- */

  function fatal(text) {
    document.body.append(h('div', { class: 'fatal', role: 'alert' }, h('h1', { text: 'Не удалось запустить' }), h('p', { text: text })));
  }

  async function relaunch() {
    try { unwrap(await S.bridge().relaunch()); } catch (e) { toast(e.message, 'error'); }
  }

  async function boot() {
    appEl = $('#app');
    $$('[data-icon]').forEach(function (el) { el.prepend(icon(el.dataset.icon, 16)); });
    if (!window.notes) { fatal('Нет моста window.notes. Запустите приложение через Electron: npm start.'); return; }
    let init;
    try { init = unwrap(await window.notes.init()); } catch (e) { fatal(e.message); return; }

    Object.assign(S.settings, init.settings);
    S.env = { platform: init.platform, version: init.version, name: init.name, description: init.description, license: init.license, transparentApplied: init.transparentApplied, repoUrl: init.repoUrl };
    S.root = init.root;
    S.recents = init.recents || [];
    document.body.classList.add('platform-' + init.platform);

    try { await GN.themes.load(); } catch (e) { toast('Темы не загрузились: ' + e.message, 'error'); }
    GN.themes.applySettings();
    setZoom(S.settings.zoom);

    GN.editor.init(); GN.explorer.init(); GN.panels.init(); GN.search.init(); GN.graph.init();

    bindTabList('[data-ltab]', 'ltab', setLeftTab);
    bindTabList('[data-rtab]', 'rtab', setRightTab);
    bindResizer($('#resize-left'), 'left');
    bindResizer($('#resize-right'), 'right');
    $('#toggle-left').addEventListener('click', function () { setLeftOpen(!S.settings.leftOpen); });
    $('#toggle-right').addEventListener('click', function () { setRightOpen(!S.settings.rightOpen); });
    $('#btn-quick').addEventListener('click', GN.search.openQuickSwitcher);
    $('#btn-new').addEventListener('click', function () { GN.explorer.newNote(); });
    $('#btn-graph').addEventListener('click', function () { setRightTab('graph'); });
    $('#btn-settings').addEventListener('click', GN.settings.open);
    $('#btn-about').addEventListener('click', GN.settings.openAbout);
    $('#btn-folder').addEventListener('click', changeFolder);
    $('#status-zoom').addEventListener('click', function () { setZoom(100); });

    document.addEventListener('keydown', onKeyDown);
    window.notes.onCloseRequest(onCloseRequest);
    window.addEventListener('resize', debounce(applyLayout, 100));
    window.addEventListener('focus', debounce(async function () {
      if (!S.root) return;
      try { await S.refresh(); GN.editor.syncWithDisk(); updateStatusRoot(); } catch (e) { /* нет доступа — молча */ }
    }, 200));
    bus.on('tab:activated', function (tab) { $('#top-title').textContent = tab ? Core.noteTitle(tab.rel) : ''; updateWelcome(); });
    bus.on('notes:refreshed', updateStatusRoot);
    bus.on('notes:structure', updateStatusRoot);

    setLeftTab(S.settings.leftTab);
    setRightTab(S.settings.rightTab);
    applyLayout();

    if (S.root) await openRoot(S.root);
    else { updateWelcome(); updateStatusRoot(); }
    document.documentElement.classList.add('ready');
  }

  GN.app = {
    boot: boot, showTag: showTag, setLeftTab: setLeftTab, setRightTab: setRightTab, toggleRightWide: toggleRightWide,
    setZoom: setZoom, relaunch: relaunch, changeFolder: changeFolder, openRoot: openRoot
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
