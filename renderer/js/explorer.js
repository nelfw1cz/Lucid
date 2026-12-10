/* explorer.js — дерево файлов (как проводник): создание, переименование, удаление в корзину, шаблоны. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { h, $, $$, icon, clear, toast, unwrap, confirmDialog, openModal, contextMenu, store, plural } = GN.util;
  const S = GN.state;
  const bus = GN.bus;

  let treeEl, expanded = new Set(), selectedRel = null;

  const keyForRoot = () => 'expanded:' + S.root;

  function loadExpanded() { expanded = new Set(store.get(keyForRoot(), [])); }
  function saveExpanded() { store.set(keyForRoot(), Array.from(expanded)); }

  /* ---------------- Дерево ---------------- */

  function buildTree() {
    const root = { name: '', rel: '', dirs: new Map(), files: [] };
    const ensure = function (rel) {
      let node = root, acc = '';
      if (!rel) return node;
      rel.split('/').forEach(function (part) {
        acc = acc ? acc + '/' + part : part;
        if (!node.dirs.has(part)) node.dirs.set(part, { name: part, rel: acc, dirs: new Map(), files: [] });
        node = node.dirs.get(part);
      });
      return node;
    };
    S.dirs.forEach(ensure);
    S.notes.forEach(function (n, rel) {
      const i = rel.lastIndexOf('/');
      ensure(i === -1 ? '' : rel.slice(0, i)).files.push({ name: rel.slice(i + 1), rel: rel, note: n });
    });
    return root;
  }

  const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });

  function renderLevel(node, depth) {
    const ul = h('ul', { class: 'tree-group', role: depth ? 'group' : 'tree', 'aria-label': depth ? null : 'Файлы заметок' });
    Array.from(node.dirs.values()).sort(function (a, b) { return collator.compare(a.name, b.name); }).forEach(function (d) {
      const open = expanded.has(d.rel);
      const count = countFiles(d);
      const li = h('li', { role: 'treeitem', 'aria-expanded': open ? 'true' : 'false', dataset: { rel: d.rel, kind: 'dir' } });
      const row = h('button', {
        class: 'tree-row dir' + (selectedRel === d.rel ? ' selected' : ''), type: 'button', style: { paddingLeft: (8 + depth * 14) + 'px' },
        title: d.rel, onclick: function () { selectedRel = d.rel; toggleDir(d.rel); },
        oncontextmenu: function (e) { e.preventDefault(); selectedRel = d.rel; dirMenu(e, d.rel); }
      }, h('span', { class: 'chev' }, icon(open ? 'chevron-down' : 'chevron-right', 13)), icon('folder', 15),
      h('span', { class: 'tree-name', text: d.name }), h('span', { class: 'tree-count', text: String(count), title: count + ' ' + plural(count, 'заметка', 'заметки', 'заметок') }));
      li.append(row);
      if (open) li.append(renderLevel(d, depth + 1));
      ul.append(li);
    });
    node.files.sort(function (a, b) { return collator.compare(a.name, b.name); }).forEach(function (f) {
      const active = S.activeRel === f.rel;
      const bad = f.note.tooLarge || f.note.binary;
      const tab = S.tabFor(f.rel);
      ul.append(h('li', { role: 'treeitem', dataset: { rel: f.rel, kind: 'file' } },
        h('button', {
          class: 'tree-row file' + (active ? ' active' : '') + (selectedRel === f.rel ? ' selected' : '') + (bad ? ' disabled' : ''), type: 'button',
          style: { paddingLeft: (8 + depth * 14 + 17) + 'px' }, title: f.rel + (f.note.tooLarge ? ' — больше 5 МБ, не открывается' : f.note.binary ? ' — бинарный файл' : ''),
          'aria-current': active ? 'true' : null,
          onclick: function () { selectedRel = f.rel; GN.editor.openNote(f.rel, { preview: false }); },
          oncontextmenu: function (e) { e.preventDefault(); selectedRel = f.rel; fileMenu(e, f.rel); }
        }, icon('file', 15), h('span', { class: 'tree-name', text: f.name.replace(/\.md$/i, '') }),
        tab && GN.editor.isDirty(tab) ? h('span', { class: 'tree-dot', 'aria-label': 'не сохранено', text: '●' }) : null)));
    });
    return ul;
  }

  function countFiles(d) {
    let n = d.files.length;
    d.dirs.forEach(function (c) { n += countFiles(c); });
    return n;
  }

  function render() {
    if (!treeEl) return;
    const scroll = treeEl.scrollTop;
    const focusRel = document.activeElement && document.activeElement.closest && document.activeElement.closest('li[data-rel]');
    const keep = focusRel ? focusRel.dataset.rel : null;
    clear(treeEl);
    if (!S.root) return;
    const tree = buildTree();
    if (!S.notes.size && !S.dirs.length) {
      treeEl.append(h('div', { class: 'empty-note' },
        h('p', { text: 'В этой папке пока нет заметок.' }),
        h('button', { class: 'btn primary', type: 'button', text: 'Создать первую заметку', onclick: function () { newNote(''); } })));
      return;
    }
    treeEl.append(renderLevel(tree, 0));
    treeEl.scrollTop = scroll;
    if (keep) { const r = $('li[data-rel="' + CSS.escape(keep) + '"] > .tree-row, li[data-rel="' + CSS.escape(keep) + '"] > button', treeEl); if (r) r.focus({ preventScroll: true }); }
  }

  function toggleDir(rel) {
    if (expanded.has(rel)) expanded.delete(rel); else expanded.add(rel);
    saveExpanded();
    render();
  }

  /** Раскрывает папки до заметки и подсвечивает её. */
  function reveal(rel) {
    const parts = rel.split('/');
    parts.pop();
    let acc = '', changed = false;
    parts.forEach(function (p) { acc = acc ? acc + '/' + p : p; if (!expanded.has(acc)) { expanded.add(acc); changed = true; } });
    if (changed) saveExpanded();
    render();
    const row = $('li[data-rel="' + CSS.escape(rel) + '"] > button', treeEl);
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }

  /* ---------------- Меню ---------------- */

  function dirOf(rel, isDir) { return isDir ? rel : Core.dirnameRel(rel); }

  function fileMenu(e, rel) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Открыть', icon: 'file', onClick: function () { GN.editor.openNote(rel, { preview: false }); } },
      { label: 'Новая заметка рядом', icon: 'file-plus', onClick: function () { newNote(dirOf(rel, false)); } },
      { separator: true },
      { label: 'Переименовать', icon: 'edit', onClick: function () { renameEntry(rel, false); } },
      { label: 'Показать в папке', icon: 'external', onClick: function () { S.bridge().reveal(S.relToAbs(rel)); } },
      { separator: true },
      { label: 'Удалить в корзину', icon: 'trash', danger: true, onClick: function () { trashEntry(rel, false); } }
    ]);
  }

  function dirMenu(e, rel) {
    contextMenu(e.clientX, e.clientY, [
      { label: 'Новая заметка здесь', icon: 'file-plus', onClick: function () { newNote(rel); } },
      { label: 'Новая папка', icon: 'folder-plus', onClick: function () { newFolder(rel); } },
      { separator: true },
      { label: 'Переименовать', icon: 'edit', onClick: function () { renameEntry(rel, true); } },
      { label: 'Показать в папке', icon: 'external', onClick: function () { S.bridge().reveal(S.relToAbs(rel)); } },
      { separator: true },
      { label: 'Удалить в корзину', icon: 'trash', danger: true, onClick: function () { trashEntry(rel, true); } }
    ]);
  }

  function rootMenu(e) {
    if (e.target.closest && e.target.closest('.tree-row')) return;
    e.preventDefault();
    contextMenu(e.clientX, e.clientY, [
      { label: 'Новая заметка', icon: 'file-plus', onClick: function () { newNote(''); } },
      { label: 'Новая папка', icon: 'folder-plus', onClick: function () { newFolder(''); } }
    ]);
  }

  /* ---------------- Создание ---------------- */

  function templatesList() {
    const out = [];
    S.notes.forEach(function (n, rel) {
      if (Core.isTemplatePath(rel) && !n.binary && !n.tooLarge) out.push({ rel: rel, name: Core.noteTitle(rel) });
    });
    return out.sort(function (a, b) { return collator.compare(a.name, b.name); });
  }

  /** Диалог «Новая заметка»: имя и (если есть папка templates) шаблон. */
  async function newNote(dirRel) {
    if (!S.root) return null;
    if (dirRel === undefined || dirRel === null) {
      const sel = selectedRel;
      dirRel = sel ? (S.notes.has(sel) ? Core.dirnameRel(sel) : sel) : '';
    }
    const siblings = [];
    S.notes.forEach(function (_n, rel) { if (Core.dirnameRel(rel) === dirRel) siblings.push(Core.noteTitle(rel)); });
    const tpls = templatesList();
    const input = h('input', { class: 'input', type: 'text', value: Core.uniqueName(siblings, 'Без названия'), 'aria-label': 'Название заметки', spellcheck: 'false' });
    const err = h('div', { class: 'field-error', role: 'alert' });
    const select = tpls.length ? h('select', { class: 'input', 'aria-label': 'Шаблон' },
      h('option', { value: '', text: 'Без шаблона' }), tpls.map(function (t) { return h('option', { value: t.rel, text: t.name }); })) : null;
    const where = dirRel ? 'Папка: ' + dirRel : 'Папка: корень заметок';
    const content = [h('label', { class: 'field-label' }, 'Название'), input, err];
    if (select) content.push(h('label', { class: 'field-label' }, 'Шаблон (папка templates)'), select,
      h('p', { class: 'dim small', text: 'В шаблоне работают {{title}}, {{date}} и {{time}}.' }));
    content.push(h('p', { class: 'dim small', text: where }));
    const check = function () {
      const v = Core.validateNoteName(input.value);
      let msg = v.ok ? '' : v.reason;
      if (v.ok && S.notes.has((dirRel ? dirRel + '/' : '') + v.name + '.md')) msg = 'Заметка с таким именем уже есть';
      if (v.ok && Array.from(S.notes.keys()).some(function (r) { return r.toLowerCase() === ((dirRel ? dirRel + '/' : '') + v.name + '.md').toLowerCase(); })) msg = 'Заметка с таким именем уже есть';
      err.textContent = msg;
      return msg ? null : v.name;
    };
    let modal;
    const submit = function () { const name = check(); if (name) modal.close({ name: name, template: select ? select.value : '' }); };
    modal = openModal({
      title: 'Новая заметка', content: content, className: 'modal-small',
      buttons: [{ label: 'Отмена', value: null }, { label: 'Создать', kind: 'primary', onClick: function () { submit(); return false; } }]
    });
    input.addEventListener('input', check);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.focus(); input.select();
    const result = await modal.promise;
    if (!result) return null;

    let body = '';
    if (result.template) body = Core.applyTemplate(S.contentOf(result.template), { title: result.name, now: new Date() });
    try {
      const res = unwrap(await S.bridge().create({ dir: dirAbs(dirRel), name: result.name, kind: 'file', content: body }));
      if (dirRel) { expanded.add(dirRel); saveExpanded(); }
      await S.refresh();
      await GN.editor.openNote(res.rel, { preview: false, focus: true });
      return res.rel;
    } catch (e) { toast('Не удалось создать заметку: ' + e.message, 'error'); return null; }
  }

  function dirAbs(dirRel) {
    if (!dirRel) return S.root;
    const sep = S.root.indexOf('\\') !== -1 && S.root.indexOf('/') === -1 ? '\\' : '/';
    return S.root + sep + dirRel.split('/').join(sep);
  }

  async function newFolder(dirRel) {
    if (dirRel === undefined || dirRel === null) dirRel = selectedRel && !S.notes.has(selectedRel) ? selectedRel : '';
    const name = await GN.util.promptDialog({
      title: 'Новая папка', label: 'Название папки', value: '', okLabel: 'Создать',
      validate: function (v) { const r = Core.validateEntryName(v); return r.ok ? null : r.reason; }
    });
    if (!name) return;
    try {
      const res = unwrap(await S.bridge().create({ dir: dirAbs(dirRel), name: name, kind: 'dir' }));
      if (dirRel) expanded.add(dirRel);
      expanded.add(res.rel);
      saveExpanded();
      await S.refresh();
      render();
    } catch (e) { toast('Не удалось создать папку: ' + e.message, 'error'); }
  }

  /* ---------------- Переименование и удаление ---------------- */

  async function renameEntry(rel, isDir) {
    const oldName = isDir ? rel.slice(rel.lastIndexOf('/') + 1) : Core.noteTitle(rel);
    const name = await GN.util.promptDialog({
      title: isDir ? 'Переименовать папку' : 'Переименовать заметку', label: 'Новое имя', value: oldName, okLabel: 'Переименовать',
      validate: function (v) { const r = isDir ? Core.validateEntryName(v) : Core.validateNoteName(v); return r.ok ? null : r.reason; }
    });
    if (!name || name.trim() === oldName) return;
    const oldAbs = S.relToAbs(rel);
    try {
      const res = unwrap(await S.bridge().rename(oldAbs, name));
      GN.editor.remap(rel, res.rel, oldAbs, res.abs, isDir);
      if (isDir) {
        const moved = new Set();
        expanded.forEach(function (d) { moved.add(d === rel ? res.rel : d.indexOf(rel + '/') === 0 ? res.rel + d.slice(rel.length) : d); });
        expanded = moved; saveExpanded();
      }
      if (selectedRel === rel) selectedRel = res.rel;
      await S.refresh();
      render();
      toast('Переименовано. Ссылки [[…]] на старое имя нужно поправить вручную.', 'info', 4500);
    } catch (e) { toast('Не удалось переименовать: ' + e.message, 'error'); }
  }

  /** Удаление — только в системную корзину (её делает главный процесс через shell.trashItem). */
  async function trashEntry(rel, isDir) {
    const affected = S.tabs.filter(function (t) { return isDir ? t.rel.indexOf(rel + '/') === 0 : t.rel === rel; });
    const dirty = affected.filter(GN.editor.isDirty);
    const name = isDir ? rel.slice(rel.lastIndexOf('/') + 1) : Core.noteTitle(rel);
    let detail = 'Её можно будет восстановить из корзины системы.';
    if (isDir) {
      const n = Array.from(S.notes.keys()).filter(function (r) { return r.indexOf(rel + '/') === 0; }).length;
      detail = 'Папка вместе с ' + n + ' ' + plural(n, 'заметкой', 'заметками', 'заметками') + ' будет перемещена в корзину системы.';
    }
    if (dirty.length) detail += '\n\nНесохранённые изменения во вкладках (' + dirty.length + ') будут потеряны.';
    const ok = await confirmDialog({
      title: 'Удалить в корзину', message: 'Переместить «' + name + '» в корзину?', detail: detail,
      buttons: [{ label: 'Отмена', value: null, autofocus: true }, { label: 'В корзину', value: true, kind: 'danger' }]
    });
    if (!ok) return;
    try {
      unwrap(await S.bridge().trash(S.relToAbs(rel)));
      GN.editor.dropTabs(function (t) { return isDir ? t.rel.indexOf(rel + '/') === 0 : t.rel === rel; });
      if (selectedRel === rel) selectedRel = null;
      await S.refresh();
      render();
      toast('«' + name + '» перемещено в корзину', 'ok');
    } catch (e) { toast('Не удалось удалить: ' + e.message, 'error'); }
  }

  /* ---------------- Клавиатура ---------------- */

  function onTreeKey(e) {
    const row = document.activeElement && document.activeElement.closest && document.activeElement.closest('li[data-rel]');
    if (!row) return;
    const rel = row.dataset.rel, isDir = row.dataset.kind === 'dir';
    const rows = $$('.tree-row', treeEl);
    const cur = rows.indexOf($('.tree-row', row));
    if (e.key === 'ArrowDown') { e.preventDefault(); if (rows[cur + 1]) rows[cur + 1].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (rows[cur - 1]) rows[cur - 1].focus(); }
    else if (e.key === 'ArrowRight' && isDir && !expanded.has(rel)) { e.preventDefault(); toggleDir(rel); }
    else if (e.key === 'ArrowLeft' && isDir && expanded.has(rel)) { e.preventDefault(); toggleDir(rel); }
    else if (e.key === 'F2') { e.preventDefault(); renameEntry(rel, isDir); }
    else if (e.key === 'Delete') { e.preventDefault(); trashEntry(rel, isDir); }
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const r = $('.tree-row', row).getBoundingClientRect();
      (isDir ? dirMenu : fileMenu)({ clientX: r.left + 30, clientY: r.bottom }, rel);
    }
  }

  function collapseAll() { expanded.clear(); saveExpanded(); render(); }

  function init() {
    const panel = $('#tab-files');
    clear(panel);
    const actions = h('div', { class: 'panel-actions' },
      h('span', { class: 'panel-heading', id: 'root-name', text: 'Файлы' }),
      h('span', { class: 'spacer' }),
      h('button', { class: 'icon-btn', type: 'button', title: 'Новая заметка (Ctrl+N)', 'aria-label': 'Новая заметка', onclick: function () { newNote(); } }, icon('file-plus', 16)),
      h('button', { class: 'icon-btn', type: 'button', title: 'Новая папка', 'aria-label': 'Новая папка', onclick: function () { newFolder(); } }, icon('folder-plus', 16)),
      h('button', { class: 'icon-btn', type: 'button', title: 'Свернуть все папки', 'aria-label': 'Свернуть все папки', onclick: collapseAll }, icon('collapse', 16)),
      h('button', { class: 'icon-btn', type: 'button', title: 'Обновить список', 'aria-label': 'Обновить список файлов', onclick: async function () { try { await S.refresh(); render(); } catch (e) { toast(e.message, 'error'); } } }, icon('refresh', 16)));
    treeEl = h('div', { class: 'tree-scroll', id: 'tree' });
    panel.append(actions, treeEl);
    treeEl.addEventListener('keydown', onTreeKey);
    treeEl.addEventListener('contextmenu', rootMenu);
    bus.on('notes:structure', render);
    bus.on('tab:activated', function (tab) { if (tab) { selectedRel = tab.rel; reveal(tab.rel); } else render(); });
    bus.on('root:changed', function () { loadExpanded(); selectedRel = null; const n = $('#root-name'); if (n) n.textContent = S.root ? S.root.split(/[\\/]/).filter(Boolean).pop() : 'Файлы'; render(); });
  }

  GN.explorer = { init: init, render: render, newNote: newNote, newFolder: newFolder, reveal: reveal, loadExpanded: loadExpanded };
})();
