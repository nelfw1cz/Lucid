/* search.js — поиск по всем заметкам и быстрое открытие по имени (Ctrl+P). */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { h, $, icon, clear, markRanges, debounce, openModal, plural } = GN.util;
  const S = GN.state;
  const bus = GN.bus;

  let input, results, summary, caseBtn;
  let caseSensitive = false;
  const expandedNotes = new Set();

  function notesForSearch() {
    const list = [];
    S.notes.forEach(function (n, rel) {
      if (n.binary || n.tooLarge) return;
      list.push({ path: rel, content: S.contentOf(rel) });
    });
    return list;
  }

  function run() {
    const q = input.value;
    clear(results);
    if (!q.trim()) { summary.textContent = ''; results.append(h('div', { class: 'empty-note' }, h('p', { text: 'Введите слово или фразу. Слова ищутся все сразу, фраза — в кавычках.' }))); return; }
    const found = Core.searchNotes(notesForSearch(), q, { caseSensitive: caseSensitive, maxResults: 200, maxMatchesPerNote: 200 });
    const total = found.reduce(function (a, r) { return a + r.count; }, 0);
    summary.textContent = found.length
      ? 'Найдено: ' + total + ' ' + plural(total, 'совпадение', 'совпадения', 'совпадений') + ' в ' + found.length + ' ' + plural(found.length, 'заметке', 'заметках', 'заметках')
      : 'Ничего не найдено';
    found.forEach(function (r) {
      const open = expandedNotes.has(r.path);
      const shown = open ? r.matches : r.matches.slice(0, 5);
      const box = h('div', { class: 'sr-note' },
        h('button', { class: 'sr-title', type: 'button', title: r.path, onclick: function () { GN.editor.openNote(r.path, { preview: false, line: r.matches[0] ? r.matches[0].line : 0, range: r.matches[0] ? r.matches[0].ranges[0] : null }); } },
          icon('file', 14), h('span', { class: 'sr-name' }, r.nameMatch ? markRanges(r.title, nameRanges(r.title, q)) : r.title),
          Core.dirnameRel(r.path) ? h('span', { class: 'sr-dir', text: Core.dirnameRel(r.path) }) : null,
          h('span', { class: 'badge', text: String(r.count) })));
      shown.forEach(function (m) {
        const start = Math.max(0, m.ranges[0][0] - 40);
        const text = m.text.slice(start, start + 200);
        const ranges = m.ranges.map(function (x) { return [x[0] - start, x[1] - start]; }).filter(function (x) { return x[0] >= 0 && x[1] <= text.length + 1 && x[0] < text.length; });
        const line = h('span', { class: 'sr-text' });
        if (start > 0) line.append('…');
        line.append(markRanges(text, ranges));
        box.append(h('button', {
          class: 'sr-line', type: 'button', title: 'Перейти к строке ' + m.line,
          onclick: function () { GN.editor.openNote(r.path, { preview: false, line: m.line, range: m.ranges[0] }); }
        }, h('span', { class: 'sr-ln', text: String(m.line) }), line));
      });
      if (r.matches.length > 5 && !open) {
        box.append(h('button', { class: 'sr-more', type: 'button', text: 'Показать ещё ' + (r.matches.length - 5), onclick: function () { expandedNotes.add(r.path); run(); } }));
      }
      results.append(box);
    });
  }

  function nameRanges(title, q) {
    const out = [];
    Core.parseQuery(q).forEach(function (t) {
      const i = title.toLowerCase().indexOf(t.toLowerCase());
      if (i !== -1 && title.toLowerCase().length === title.length) out.push([i, i + t.length]);
    });
    return out;
  }

  const runSoon = debounce(run, 160);

  /* ---------------- Быстрое открытие ---------------- */

  function openQuickSwitcher() {
    if (!S.root) return;
    const field = h('input', { class: 'input qs-input', type: 'text', placeholder: 'Имя заметки…', 'aria-label': 'Быстрое открытие заметки', spellcheck: 'false', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'qs-list' });
    const list = h('div', { class: 'qs-list', id: 'qs-list', role: 'listbox' });
    let items = [], index = 0, modal;

    function candidates(q) {
      const all = S.allPaths({ templates: true });
      if (!q.trim()) {
        const recent = GN.editor.recent().filter(function (r) { return S.notes.has(r); });
        const rest = all.filter(function (p) { return recent.indexOf(p) === -1; });
        return recent.concat(rest).slice(0, 50).map(function (p) { return { path: p, display: Core.stripMd(p), ranges: [] }; });
      }
      const found = Core.filterNames(all, q, 50);
      const t = q.trim().toLowerCase();
      if (!found.some(function (f) { return f.display.toLowerCase() === t || Core.noteTitle(f.path).toLowerCase() === t; })) {
        const v = Core.validateNoteName(q.trim().split('/').pop());
        if (v.ok) found.push({ create: true, label: q.trim() });
      }
      return found;
    }

    function draw() {
      clear(list);
      if (!items.length) list.append(h('div', { class: 'empty-note small' }, h('p', { text: 'Ничего не найдено' })));
      items.forEach(function (it, i) {
        const row = h('div', {
          class: 'qs-item' + (i === index ? ' sel' : ''), role: 'option', 'aria-selected': i === index ? 'true' : 'false', id: 'qs-' + i,
          onmousemove: function () { if (index !== i) { index = i; draw(); } },
          onmousedown: function (e) { e.preventDefault(); choose(i); }
        });
        if (it.create) row.append(icon('file-plus', 15), h('span', { class: 'qs-main', text: 'Создать «' + it.label + '»' }));
        else {
          const title = Core.noteTitle(it.path);
          const off = it.display.length - title.length;
          const main = h('span', { class: 'qs-main' });
          main.append(markRanges(title, it.ranges.map(function (r) { return [Math.max(0, r[0] - off), Math.max(0, r[1] - off)]; }).filter(function (r) { return r[1] > 0; })));
          row.append(icon('file', 15), main, Core.dirnameRel(it.path) ? h('span', { class: 'qs-dir', text: Core.dirnameRel(it.path) }) : null);
        }
        list.append(row);
      });
      field.setAttribute('aria-activedescendant', items.length ? 'qs-' + index : '');
      const sel = $('.qs-item.sel', list);
      if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
    }

    async function choose(i) {
      const it = items[i];
      if (!it) return;
      modal.close(null);
      if (it.create) {
        const rel = await GN.links.createFromTarget(it.label, '');
        if (rel) GN.editor.openNote(rel, { preview: false, focus: true });
      } else GN.editor.openNote(it.path, { preview: false, focus: true });
    }

    function update() { items = candidates(field.value); index = 0; draw(); }
    field.addEventListener('input', update);
    field.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (items.length) { index = (index + 1) % items.length; draw(); } }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (items.length) { index = (index - 1 + items.length) % items.length; draw(); } }
      else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); choose(index); }
    });
    modal = openModal({ content: [field, list], className: 'modal-palette', cancelValue: null });
    update();
    field.focus();
  }

  /* ---------------- Инициализация ---------------- */

  function focus() {
    GN.app.setLeftTab('search');
    input.focus(); input.select();
  }

  function init() {
    const panel = $('#tab-search');
    clear(panel);
    input = h('input', { class: 'input', type: 'search', id: 'search-q', placeholder: 'Поиск по всем заметкам…', 'aria-label': 'Поиск по заметкам', spellcheck: 'false' });
    caseBtn = h('button', { class: 'icon-btn text-btn', type: 'button', title: 'Учитывать регистр', 'aria-label': 'Учитывать регистр', 'aria-pressed': 'false', text: 'Aa',
      onclick: function () { caseSensitive = !caseSensitive; caseBtn.setAttribute('aria-pressed', String(caseSensitive)); run(); } });
    summary = h('div', { class: 'search-summary dim small', role: 'status' });
    results = h('div', { class: 'tree-scroll search-results' });
    panel.append(h('div', { class: 'search-bar' }, input, caseBtn), summary, results);
    input.addEventListener('input', runSoon);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { runSoon.cancel(); run(); } });
    bus.on('graph:changed', function () { if (input.value.trim() && !panel.hidden) runSoon(); });
    run();
  }

  GN.search = { init: init, focus: focus, openQuickSwitcher: openQuickSwitcher, run: run };
})();
