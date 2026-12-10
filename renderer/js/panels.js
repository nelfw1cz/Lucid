/* panels.js — правая панель «Связи» (обратные и исходящие ссылки) и список тегов слева. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { h, $, icon, clear, markRanges, plural } = GN.util;
  const S = GN.state;
  const bus = GN.bus;

  /* ---------------- Связи ---------------- */

  function section(title, count, body) {
    return h('section', { class: 'rp-section' },
      h('h3', { class: 'rp-title' }, h('span', { text: title }), h('span', { class: 'badge', text: String(count) })), body);
  }

  function renderLinks() {
    const root = $('#tab-links');
    if (!root) return;
    const scroll = root.scrollTop;
    clear(root);
    const tab = S.activeTab();
    if (!tab) {
      root.append(h('div', { class: 'empty-note' }, h('p', { text: 'Откройте заметку, и здесь появятся ссылки на неё и из неё.' })));
      return;
    }
    const g = S.graph();
    const back = g.backlinks[tab.rel] || [];
    const out = g.outgoing[tab.rel] || [];
    const isTpl = Core.isTemplatePath(tab.rel);

    // Обратные ссылки сгруппированы по заметке-источнику
    const groups = new Map();
    back.forEach(function (b) { if (!groups.has(b.from)) groups.set(b.from, []); groups.get(b.from).push(b); });
    const body = h('div', { class: 'bl-list' });
    if (!back.length) {
      body.append(h('p', { class: 'dim small pad', text: isTpl ? 'Шаблоны не участвуют в связях.' : 'На эту заметку пока никто не ссылается.' }));
    }
    Array.from(groups.keys()).sort(function (a, b) { return a.localeCompare(b, 'ru'); }).forEach(function (from) {
      const items = groups.get(from);
      const grp = h('div', { class: 'bl-group' },
        h('button', { class: 'bl-title', type: 'button', title: from, onclick: function () { GN.editor.openNote(from, { preview: false }); } },
          icon('file', 14), h('span', { class: 'bl-name', text: Core.noteTitle(from) }), h('span', { class: 'badge', text: String(items.length) })));
      items.forEach(function (b) {
        const sn = b.snippet;
        const text = h('span', { class: 'bl-text' });
        text.append(markRanges(sn.text, [[sn.start, sn.end]]));
        grp.append(h('button', {
          class: 'bl-snippet', type: 'button', title: 'Перейти к строке ' + b.line,
          onclick: function () { GN.editor.openNote(from, { preview: false, line: b.line }); }
        }, h('span', { class: 'bl-line', text: 'стр. ' + b.line }), text));
      });
      body.append(grp);
    });
    root.append(section('Обратные ссылки', back.length, body));

    // Исходящие
    const seen = new Set();
    const uniq = out.filter(function (o) { const k = (o.resolved || '?' + o.target.toLowerCase()); if (seen.has(k)) return false; seen.add(k); return true; });
    const ob = h('div', { class: 'ol-list' });
    if (!uniq.length) ob.append(h('p', { class: 'dim small pad', text: 'В этой заметке нет ссылок [[…]].' }));
    uniq.forEach(function (o) {
      const missing = !o.resolved;
      ob.append(h('button', {
        class: 'ol-item' + (missing ? ' missing' : ''), type: 'button',
        title: missing ? 'Заметки нет — нажмите, чтобы создать' : o.resolved,
        onclick: function () { GN.links.follow(o.target, null); }
      }, icon(missing ? 'file-plus' : 'link', 14), h('span', { text: missing ? o.target : Core.noteTitle(o.resolved) }),
      missing ? h('span', { class: 'ol-flag', text: 'нет заметки' }) : null));
    });
    root.append(section('Исходящие ссылки', uniq.length, ob));

    // Теги заметки
    const node = g.nodes.find(function (n) { return n.id === tab.rel; });
    if (node && node.tags.length) {
      const chips = h('div', { class: 'chips' });
      node.tags.forEach(function (t) {
        chips.append(h('button', { class: 'chip', type: 'button', title: 'Показать в списке тегов и в графе', onclick: function () { GN.app.showTag(t); } }, '#' + t));
      });
      root.append(section('Теги', node.tags.length, chips));
    }
    root.scrollTop = scroll;
  }

  /* ---------------- Теги ---------------- */

  function renderTags() {
    const root = $('#tab-tags');
    if (!root) return;
    const scroll = root.scrollTop;
    clear(root);
    const g = S.graph();
    const head = h('div', { class: 'panel-actions' },
      h('span', { class: 'panel-heading', text: 'Теги' }), h('span', { class: 'badge', text: String(g.tags.length) }), h('span', { class: 'spacer' }),
      S.tagFilter ? h('button', { class: 'btn ghost small', type: 'button', text: 'Сбросить фильтр', onclick: function () { S.setTagFilter(null); } }) : null);
    root.append(head);
    const list = h('div', { class: 'tag-list tree-scroll' });
    if (!g.tags.length) list.append(h('div', { class: 'empty-note' }, h('p', { text: 'Тегов пока нет. Напишите #тег в тексте заметки.' })));
    g.tags.forEach(function (t) {
      const active = S.tagFilter === t.tag;
      list.append(h('button', {
        class: 'tag-row' + (active ? ' active' : ''), type: 'button', 'aria-pressed': active ? 'true' : 'false',
        title: 'Фильтр графа по тегу #' + t.tag, onclick: function () { S.setTagFilter(active ? null : t.tag); }
      }, h('span', { class: 'tag-name', text: '#' + t.tag }), h('span', { class: 'badge', text: String(t.count), title: t.count + ' ' + plural(t.count, 'заметка', 'заметки', 'заметок') })));
      if (active) {
        const notes = h('div', { class: 'tag-notes' });
        t.notes.slice().sort(function (a, b) { return a.localeCompare(b, 'ru'); }).forEach(function (rel) {
          notes.append(h('button', { class: 'tag-note', type: 'button', title: rel, onclick: function () { GN.editor.openNote(rel, { preview: false }); } }, icon('file', 13), h('span', { text: Core.noteTitle(rel) })));
        });
        list.append(notes);
      }
    });
    root.append(list);
    root.scrollTop = scroll;
  }

  function init() {
    const refresh = function () { renderLinks(); renderTags(); };
    bus.on('graph:changed', refresh);
    bus.on('tab:activated', renderLinks);
    bus.on('tagfilter:changed', renderTags);
    bus.on('notes:structure', refresh);
    refresh();
  }

  GN.panels = { init: init, renderLinks: renderLinks, renderTags: renderTags };
})();
