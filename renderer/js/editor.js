/* editor.js — вкладки и редактор Markdown.
 *
 * Редактор — обычный <textarea> с прозрачным текстом поверх слоя подсветки (.ed-hl). Оба элемента имеют одинаковый
 * шрифт, отступы и перенос, поэтому символы совпадают пиксель в пиксель. Слой подсветки лежит в обычном потоке
 * и задаёт высоту, textarea растянут на неё — отдельная синхронизация прокрутки не нужна. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const MD = window.GlassMarkdown;
  const { h, $, $$, icon, toast, motionOn, unwrap, clear, confirmDialog, markRanges } = GN.util;
  const S = GN.state;
  const bus = GN.bus;

  const panes = new Map(); // rel → pane
  const BIG_TEXT = 400000; // дольше этого подсветку не строим
  const mru = [];          // недавно открытые заметки
  let el = {};

  const titleOf = (tab) => Core.noteTitle(tab.rel);
  const isDirty = (tab) => tab.content !== tab.saved;

  /* ---------------- Вкладки ---------------- */

  function renderTabs() {
    const bar = el.tabs;
    clear(bar);
    S.tabs.forEach(function (tab) {
      const dirty = isDirty(tab);
      const t = h('div', {
        class: 'tab' + (tab.rel === S.activeRel ? ' active' : '') + (dirty ? ' dirty' : '') + (tab.preview ? ' preview' : '') + (tab.justAdded ? ' enter' : ''),
        role: 'tab', 'aria-selected': tab.rel === S.activeRel ? 'true' : 'false', tabindex: tab.rel === S.activeRel ? '0' : '-1',
        title: tab.rel + (dirty ? ' — есть несохранённые изменения' : ''), dataset: { rel: tab.rel },
        onmousedown: function (e) { if (e.button === 1) { e.preventDefault(); requestClose(tab); } },
        onclick: function () { activate(tab.rel, { focus: true }); },
        ondblclick: function () { if (tab.preview) { tab.preview = false; renderTabs(); } },
        onkeydown: function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(tab.rel, { focus: true }); }
          else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
            const i = S.tabs.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : -1);
            if (S.tabs[i]) { e.preventDefault(); activate(S.tabs[i].rel, { focus: false }); const n = $('.tab.active', bar); if (n) n.focus(); }
          }
        }
      },
      h('span', { class: 'tab-title', text: titleOf(tab) }),
      dirty ? h('span', { class: 'tab-dot', 'aria-label': 'есть несохранённые изменения', text: '●' }) : null,
      h('button', { class: 'tab-close', type: 'button', tabindex: '-1', title: 'Закрыть (Ctrl+W)', 'aria-label': 'Закрыть вкладку ' + titleOf(tab), onclick: function (e) { e.stopPropagation(); requestClose(tab); } }, icon('x', 12)));
      tab.justAdded = false;
      bar.append(t);
    });
    const active = $('.tab.active', bar);
    if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const dirtyCount = S.tabs.filter(isDirty).length;
    document.title = (dirtyCount ? '● ' : '') + 'Glass Notes';
    updateModeButtons();
    el.empty.hidden = S.tabs.length > 0;
    el.modes.hidden = S.tabs.length === 0;
  }

  function updateModeButtons() {
    const tab = S.activeTab();
    $$('[data-mode]', el.modes).forEach(function (b) {
      b.setAttribute('aria-pressed', tab && tab.mode === b.dataset.mode ? 'true' : 'false');
    });
  }

  function touchDirty(tab) {
    const t = $('.tab[data-rel="' + CSS.escape(tab.rel) + '"]', el.tabs);
    if (!t) { renderTabs(); return; }
    const dirty = isDirty(tab);
    t.classList.toggle('dirty', dirty);
    let dot = $('.tab-dot', t);
    if (dirty && !dot) t.insertBefore(h('span', { class: 'tab-dot', 'aria-label': 'есть несохранённые изменения', text: '●' }), $('.tab-close', t));
    else if (!dirty && dot) dot.remove();
    document.title = (S.tabs.some(isDirty) ? '● ' : '') + 'Glass Notes';
  }

  /* ---------------- Открытие, активация, закрытие ---------------- */

  async function openNote(rel, opts) {
    opts = opts || {};
    let tab = S.tabFor(rel);
    if (!tab) {
      const note = S.notes.get(rel);
      if (!note) { toast('Заметка «' + rel + '» не найдена', 'error'); return null; }
      if (note.tooLarge) { toast('«' + Core.noteTitle(rel) + '» больше 5 МБ — такие файлы не открываются', 'error'); return null; }
      if (note.binary) { toast('«' + Core.noteTitle(rel) + '» — бинарный файл, его нельзя открыть как заметку', 'error'); return null; }
      let r;
      try { r = unwrap(await S.bridge().read(note.abs)); } catch (e) { toast(e.message, 'error'); return null; }
      if (S.tabFor(rel)) tab = S.tabFor(rel); // пока читали, её успели открыть
      else {
        tab = { rel: rel, abs: note.abs, content: r.content, saved: r.content, mtimeMs: r.mtimeMs, mode: 'edit', preview: !!opts.preview, justAdded: true };
        if (note.content !== r.content) { note.content = r.content; S.touch(false); }
        note.mtimeMs = r.mtimeMs;
        if (opts.preview) {
          const old = S.tabs.find(function (t) { return t.preview && !isDirty(t); });
          if (old) closeNow(old, true);
        }
        S.tabs.push(tab);
      }
    } else if (opts.preview === false && tab.preview) {
      tab.preview = false;
    }
    activate(rel, opts);
    if (opts.anchor) goToAnchor(tab, opts.anchor);
    if (opts.line) goToLine(rel, opts.line, opts.range);
    return tab;
  }

  function activate(rel, opts) {
    opts = opts || {};
    const tab = S.tabFor(rel);
    if (!tab) return;
    const changed = S.activeRel !== rel;
    S.activeRel = rel;
    const pane = ensurePane(tab);
    panes.forEach(function (p) { p.root.hidden = p !== pane; });
    pane.root.dataset.mode = tab.mode;
    if (changed && motionOn()) {
      pane.root.classList.remove('enter'); void pane.root.offsetWidth; pane.root.classList.add('enter');
    }
    if (pane.stale) { pane.stale = false; renderHl(pane); }
    if (tab.mode !== 'edit') renderPreview(pane);
    const i = mru.indexOf(rel); if (i !== -1) mru.splice(i, 1); mru.unshift(rel);
    renderTabs();
    updateDock();
    updateStatus();
    bus.emit('tab:activated', tab);
    if (opts.focus !== false && tab.mode !== 'preview') focusEditor();
  }

  function focusEditor() {
    const pane = panes.get(S.activeRel);
    if (pane && !pane.root.hidden) pane.ta.focus({ preventScroll: true });
  }

  function closeNow(tab, silent) {
    const idx = S.tabs.indexOf(tab);
    if (idx === -1) return;
    GN.python.stopAllFor(tab.rel);
    const pane = panes.get(tab.rel);
    if (pane) { pane.root.remove(); panes.delete(tab.rel); }
    S.tabs.splice(idx, 1);
    const wasActive = S.activeRel === tab.rel;
    if (isDirty(tab)) S.touch(false); // правки отброшены — индекс вернётся к тексту с диска
    if (wasActive) {
      const next = S.tabs[Math.min(idx, S.tabs.length - 1)];
      S.activeRel = null;
      if (next && !silent) activate(next.rel, { focus: true });
      else if (next) S.activeRel = next.rel;
    }
    if (!S.tabs.length) { S.activeRel = null; updateDock(); updateStatus(); bus.emit('tab:activated', null); }
    renderTabs();
  }

  async function requestClose(tab) {
    if (isDirty(tab)) {
      const choice = await confirmDialog({
        title: 'Несохранённые изменения',
        message: 'Сохранить изменения в «' + titleOf(tab) + '» перед закрытием?',
        buttons: [
          { label: 'Отмена', value: null },
          { label: 'Не сохранять', value: 'discard', kind: 'danger' },
          { label: 'Сохранить', value: 'save', kind: 'primary', autofocus: true }
        ]
      });
      if (!choice) return false;
      if (choice === 'save' && !(await saveTab(tab))) return false;
    }
    closeNow(tab);
    return true;
  }

  async function closeTabsWhere(pred) {
    for (const t of S.tabs.filter(pred)) { if (!(await requestClose(t))) return false; }
    return true;
  }

  /** Закрывает вкладки без вопросов (после удаления файла в корзину). */
  function dropTabs(pred) { S.tabs.filter(pred).forEach(function (t) { t.saved = t.content; closeNow(t); }); }

  /** Переименование файла или папки: вкладки следуют за новым путём. */
  function remap(oldRel, newRel, oldAbs, newAbs, isDir) {
    S.tabs.forEach(function (t) {
      let nr = null;
      if (!isDir && t.rel === oldRel) nr = newRel;
      else if (isDir && t.rel.indexOf(oldRel + '/') === 0) nr = newRel + t.rel.slice(oldRel.length);
      if (nr === null) return;
      const pane = panes.get(t.rel);
      if (pane) { panes.delete(t.rel); panes.set(nr, pane); pane.tab = t; }
      if (S.activeRel === t.rel) S.activeRel = nr;
      t.abs = isDir ? newAbs + t.abs.slice(oldAbs.length) : newAbs;
      t.rel = nr;
    });
    renderTabs();
  }

  /* ---------------- Сохранение ---------------- */

  async function saveTab(tab, force) {
    const text = tab.content;
    try {
      const r = unwrap(await S.bridge().write(tab.abs, text, tab.mtimeMs, !!force));
      tab.saved = text;
      tab.mtimeMs = r.mtimeMs;
      const note = S.notes.get(tab.rel);
      if (note) { note.content = text; note.mtimeMs = r.mtimeMs; note.size = r.size; }
      touchDirty(tab);
      updateStatus();
      return true;
    } catch (e) {
      if (e.code === 'CONFLICT') {
        const choice = await confirmDialog({
          title: 'Файл изменён на диске',
          message: '«' + titleOf(tab) + '» изменили вне приложения после того, как вы его открыли.',
          detail: 'Можно перезаписать файл вашей версией или загрузить версию с диска (ваши правки в этой вкладке будут потеряны).',
          buttons: [
            { label: 'Отмена', value: null },
            { label: 'Загрузить с диска', value: 'reload', kind: 'danger' },
            { label: 'Перезаписать', value: 'overwrite', kind: 'primary', autofocus: true }
          ]
        });
        if (choice === 'overwrite') return saveTab(tab, true);
        if (choice === 'reload') await reloadFromDisk(tab);
        return false;
      }
      toast('Не удалось сохранить «' + titleOf(tab) + '»: ' + e.message, 'error');
      return false;
    }
  }

  async function saveActive() {
    const tab = S.activeTab();
    if (!tab) return false;
    const ok = await saveTab(tab);
    if (ok) toast('Сохранено', 'ok', 1200);
    return ok;
  }

  async function saveAll() {
    let ok = true;
    for (const t of S.tabs.filter(isDirty)) ok = (await saveTab(t)) && ok;
    return ok;
  }

  async function reloadFromDisk(tab) {
    try {
      const r = unwrap(await S.bridge().read(tab.abs));
      setTabContent(tab, r.content, true);
      tab.saved = r.content;
      tab.mtimeMs = r.mtimeMs;
      const note = S.notes.get(tab.rel);
      if (note) { note.content = r.content; note.mtimeMs = r.mtimeMs; }
      touchDirty(tab);
    } catch (e) { toast(e.message, 'error'); }
  }

  /** После возврата в окно: подхватываем изменения, сделанные другими программами. */
  function syncWithDisk() {
    S.tabs.forEach(function (tab) {
      const note = S.notes.get(tab.rel);
      if (!note) {
        if (!tab.missingWarned) { tab.missingWarned = true; toast('«' + titleOf(tab) + '» удалён или перемещён вне приложения', 'error'); }
        return;
      }
      if (note.mtimeMs === tab.mtimeMs || typeof note.content !== 'string') return;
      if (!isDirty(tab)) {
        setTabContent(tab, note.content, true);
        tab.saved = note.content;
        tab.mtimeMs = note.mtimeMs;
        touchDirty(tab);
      } else if (!tab.conflictWarned) {
        tab.conflictWarned = true;
        toast('«' + titleOf(tab) + '» изменён на диске. При сохранении приложение спросит, что делать.', 'error', 6000);
      }
    });
  }

  function dirtyTabs() { return S.tabs.filter(isDirty); }

  /* ---------------- Панель вкладки ---------------- */

  function ensurePane(tab) {
    let pane = panes.get(tab.rel);
    if (pane) return pane;
    const ta = h('textarea', {
      class: 'ed-ta', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', wrap: 'soft',
      'aria-label': 'Текст заметки «' + titleOf(tab) + '»'
    });
    ta.value = tab.content;
    const hl = h('div', { class: 'ed-hl', 'aria-hidden': 'true' });
    const blocks = h('div', { class: 'ed-blocks' });
    const pop = h('div', { class: 'ac-pop glass-modal', role: 'listbox', 'aria-label': 'Подходящие заметки', hidden: true });
    const wrap = h('div', { class: 'ed-wrap' }, hl, ta, blocks, pop);
    const scroller = h('div', { class: 'ed-scroll' }, wrap);
    const previewEl = h('div', { class: 'preview md' });
    const previewScroll = h('div', { class: 'preview-scroll' }, previewEl);
    const root = h('div', { class: 'pane', hidden: true, dataset: { mode: tab.mode } },
      h('div', { class: 'pane-edit' }, scroller), h('div', { class: 'pane-preview' }, previewScroll));
    el.host.append(root);
    pane = { tab: tab, root: root, ta: ta, hl: hl, wrap: wrap, scroller: scroller, blocks: blocks, pop: pop, preview: previewEl, previewScroll: previewScroll, ac: null, raf: 0, stale: false };
    panes.set(tab.rel, pane);
    bindPane(pane);
    renderHl(pane);
    return pane;
  }

  function setTabContent(tab, text, fromOutside) {
    tab.content = text;
    const pane = panes.get(tab.rel);
    if (pane) {
      if (pane.ta.value !== text) pane.ta.value = text;
      renderHl(pane);
      if (tab.mode !== 'edit') schedulePreview(pane);
    }
    if (fromOutside) S.touch(false);
  }

  /* ---------------- Подсветка ---------------- */

  function renderHl(pane) {
    const tab = pane.tab;
    const text = tab.content;
    const exists = function (t) { return !!S.resolver()(t); };
    let html;
    if (text.length > BIG_TEXT) {
      html = text.split('\n').map(function (l) { return '<div class="ln">' + (Core.escapeHtml(l) || '​') + '</div>'; }).join('');
    } else {
      html = MD.highlightLines(text, { exists: exists }).map(function (l) {
        return '<div class="ln' + (l.cls ? ' ' + l.cls : '') + '">' + (l.html || '​') + '</div>';
      }).join('');
    }
    pane.hl.innerHTML = html;
    renderBlocks(pane);
    if (pane.ac) updateAc(pane);
  }

  function scheduleRender(pane) {
    if (pane.raf) return;
    pane.raf = requestAnimationFrame(function () { pane.raf = 0; renderHl(pane); });
  }

  /** Кнопки «Запустить» у строк ```python — поверх редактора, рядом с открывающей строкой блока. */
  function renderBlocks(pane) {
    clear(pane.blocks);
    const tab = pane.tab;
    Core.extractPythonBlocks(tab.content).forEach(function (b) {
      const line = pane.hl.children[b.startLine];
      if (!line) return;
      const box = h('div', { class: 'blk', style: { top: line.offsetTop + 'px', height: line.offsetHeight + 'px' } }, GN.python.controls(tab, b.index, { compact: true }));
      pane.blocks.append(box);
    });
  }

  function refreshBlocks(rel) {
    const pane = panes.get(rel);
    if (pane) renderBlocks(pane);
  }

  /** Координаты символа pos (в px относительно .ed-wrap), измеренные по слою подсветки. */
  function charRect(pane, pos) {
    const text = pane.tab.content;
    let line = 0, idx = -1;
    for (;;) { const n = text.indexOf('\n', idx + 1); if (n === -1 || n >= pos) break; line++; idx = n; }
    const col = pos - idx - 1;
    const lineEl = pane.hl.children[line];
    if (!lineEl) return null;
    const wrapRect = pane.wrap.getBoundingClientRect();
    const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
    let remaining = col, node = walker.nextNode(), last = node;
    while (node) {
      if (remaining <= node.nodeValue.length) {
        const range = document.createRange();
        range.setStart(node, remaining); range.collapse(true);
        const r = range.getClientRects()[0] || range.getBoundingClientRect();
        if (r && (r.height || r.width || r.top)) return { left: r.left - wrapRect.left, top: r.top - wrapRect.top, height: r.height || lineEl.offsetHeight };
        break;
      }
      remaining -= node.nodeValue.length;
      last = node; node = walker.nextNode();
    }
    return { left: 0, top: lineEl.offsetTop, height: lineEl.offsetHeight, fallback: !!last };
  }

  function ensureCaretVisible(pane) {
    const r = charRect(pane, pane.ta.selectionEnd);
    if (!r) return;
    const sc = pane.scroller;
    const top = r.top, bottom = r.top + r.height;
    if (top < sc.scrollTop + 8) sc.scrollTop = Math.max(0, top - 40);
    else if (bottom > sc.scrollTop + sc.clientHeight - 24) sc.scrollTop = bottom - sc.clientHeight + 60;
  }

  /* ---------------- Предпросмотр ---------------- */

  function renderPreview(pane) {
    const tab = pane.tab;
    const st = pane.previewScroll.scrollTop;
    pane.preview.innerHTML = MD.renderMarkdown(tab.content, { exists: function (t) { return !!S.resolver()(t); } });
    GN.python.fillPreview(pane.preview, tab);
    pane.previewScroll.scrollTop = st;
  }

  function schedulePreview(pane) {
    clearTimeout(pane.previewTimer);
    pane.previewTimer = setTimeout(function () { renderPreview(pane); }, 140);
  }

  function togglePreviewCheckbox(pane, line, checked) {
    const tab = pane.tab;
    const lines = tab.content.split('\n');
    if (!lines[line]) return;
    const next = lines[line].replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[[ xX]\]/, '$1[' + (checked ? 'x' : ' ') + ']');
    if (next === lines[line]) return;
    lines[line] = next;
    setTabContent(tab, lines.join('\n'));
    tab.preview = false;
    touchDirty(tab);
    S.touch(false);
    renderPreview(pane);
  }

  function onPreviewClick(pane, e) {
    const t = e.target;
    const wl = t.closest && t.closest('.wikilink');
    if (wl && wl.dataset.target) { e.preventDefault(); GN.links.follow(wl.dataset.target, wl.dataset.anchor || null); return; }
    const tag = t.closest && t.closest('a.tag');
    if (tag) { e.preventDefault(); GN.app.showTag(tag.dataset.tag); return; }
    const ext = t.closest && t.closest('.ext');
    if (ext) {
      e.preventDefault();
      if (ext.classList.contains('blocked')) { toast('Внешние ссылки открываются только на https://github.com/', 'info'); return; }
      S.bridge().openExternal(ext.dataset.href).then(function (r) { if (r && r.ok === false) toast(r.message, 'error'); });
      return;
    }
    if (t.matches && t.matches('input[type=checkbox][data-line]')) {
      togglePreviewCheckbox(pane, +t.dataset.line, t.checked);
    }
  }

  /* ---------------- Ввод и клавиши ---------------- */

  function insertText(ta, text) {
    ta.focus();
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function bindPane(pane) {
    const ta = pane.ta;
    const tab = pane.tab;

    ta.addEventListener('input', function (e) {
      tab.content = ta.value;
      if (tab.preview) { tab.preview = false; renderTabs(); }
      touchDirty(tab);
      tab.conflictWarned = false;
      S.touch(false);
      // авто-закрытие [[ → [[]]
      if (e.inputType === 'insertText' && e.data === '[') {
        const pos = ta.selectionStart, text = ta.value;
        if (text.slice(pos - 2, pos) === '[[' && text.slice(pos, pos + 2) !== ']]' && text[pos - 3] !== '[') {
          insertText(ta, ']]');
          ta.setSelectionRange(pos, pos);
          return;
        }
      }
      renderHl(pane);
      if (tab.mode !== 'edit') schedulePreview(pane);
      updateAc(pane);
      ensureCaretVisible(pane);
      updateStatus();
    });

    ta.addEventListener('keydown', function (e) {
      if (pane.ac && handleAcKey(pane, e)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Enter' && mod) {
        const l = Core.linkAtPosition(ta.value, ta.selectionStart);
        if (l) { e.preventDefault(); GN.links.follow(l.target, l.anchor); }
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !mod && !e.isComposing) { onEnter(e, pane); return; }
      if (e.key === 'Tab' && !mod && !e.altKey) { onTab(e, pane); }
    });

    ta.addEventListener('keyup', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].indexOf(e.key) !== -1) {
        updateAc(pane); ensureCaretVisible(pane); updateStatus();
      }
    });

    ta.addEventListener('click', function (e) {
      if (e.ctrlKey || e.metaKey) {
        const l = Core.linkAtPosition(ta.value, ta.selectionStart);
        if (l) { e.preventDefault(); GN.links.follow(l.target, l.anchor); return; }
      }
      updateAc(pane); updateStatus();
    });

    ta.addEventListener('blur', function () { setTimeout(function () { if (document.activeElement !== ta) closeAc(pane); }, 120); });
    ta.addEventListener('focus', function () { updateStatus(); });

    pane.preview.addEventListener('click', function (e) { onPreviewClick(pane, e); });

    if (window.ResizeObserver) {
      new ResizeObserver(function () { if (!pane.root.hidden) renderBlocks(pane); }).observe(pane.wrap);
    }
  }

  function onEnter(e, pane) {
    const ta = pane.ta;
    if (ta.selectionStart !== ta.selectionEnd) return;
    const pos = ta.selectionStart, text = ta.value;
    const ls = text.lastIndexOf('\n', pos - 1) + 1;
    const le = text.indexOf('\n', pos);
    const full = text.slice(ls, le === -1 ? text.length : le);
    const m = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/.exec(full);
    if (!m) return;
    const markerLen = m[0].length - m[5].length;
    if (pos - ls < markerLen) return;
    e.preventDefault();
    if (m[5].trim() === '' && pos === ls + full.length) {
      ta.setSelectionRange(ls, pos);
      insertText(ta, '');
      return;
    }
    const num = /^\d+/.exec(m[2]);
    const marker = num ? (parseInt(num[0], 10) + 1) + m[2].slice(-1) : m[2];
    insertText(ta, '\n' + m[1] + marker + m[3] + (m[4] ? '[ ] ' : ''));
  }

  function onTab(e, pane) {
    const ta = pane.ta;
    const text = ta.value;
    const s = ta.selectionStart, en = ta.selectionEnd;
    const ls = text.lastIndexOf('\n', s - 1) + 1;
    const multi = text.slice(s, en).indexOf('\n') !== -1;
    const lineEnd = text.indexOf('\n', s);
    const curLine = text.slice(ls, lineEnd === -1 ? text.length : lineEnd);
    if (!multi && !/^\s*([-*+]|\d+[.)])\s/.test(curLine)) return; // обычный Tab — переход фокуса
    e.preventDefault();
    let blockEnd = text.indexOf('\n', en > s && text[en - 1] === '\n' ? en - 1 : en);
    if (blockEnd === -1) blockEnd = text.length;
    const block = text.slice(ls, blockEnd);
    const lines = block.split('\n');
    const out = lines.map(function (l) { return e.shiftKey ? l.replace(/^( {1,2}|\t)/, '') : (l.length ? '  ' + l : l); });
    const next = out.join('\n');
    if (next === block) return;
    ta.setSelectionRange(ls, blockEnd);
    insertText(ta, next);
    const delta0 = out[0].length - lines[0].length;
    const from = Math.max(ls, s + delta0);
    ta.setSelectionRange(from, multi ? ls + next.length : from);
  }

  /* ---------------- Автодополнение [[ ---------------- */

  function detectLink(ta) {
    const pos = ta.selectionStart;
    if (ta.selectionEnd !== pos) return null;
    const text = ta.value;
    const ls = text.lastIndexOf('\n', pos - 1) + 1;
    const m = /\[\[([^\[\]|#\n]*)$/.exec(text.slice(ls, pos));
    if (!m) return null;
    return { start: pos - m[1].length, end: pos, query: m[1] };
  }

  function closeAc(pane) {
    pane.ac = null;
    pane.pop.hidden = true;
    clear(pane.pop);
  }

  function updateAc(pane) {
    const ctx = detectLink(pane.ta);
    if (!ctx || pane.root.hidden) { closeAc(pane); return; }
    const q = ctx.query.trim();
    const items = Core.filterNames(S.allPaths(), q, 8).map(function (r) { return { path: r.path, display: r.display, ranges: r.ranges }; });
    const exact = items.some(function (i) { return i.display.toLowerCase() === q.toLowerCase() || Core.noteTitle(i.path).toLowerCase() === q.toLowerCase(); });
    if (q && !exact) items.push({ create: true, label: q });
    if (!items.length) { closeAc(pane); return; }
    const prev = pane.ac && pane.ac.ctx.query === ctx.query ? pane.ac.index : 0;
    pane.ac = { ctx: ctx, items: items, index: Math.min(prev, items.length - 1) };
    renderAc(pane);
  }

  function renderAc(pane) {
    const ac = pane.ac;
    clear(pane.pop);
    ac.items.forEach(function (it, i) {
      const row = h('div', {
        class: 'ac-item' + (i === ac.index ? ' sel' : '') + (it.create ? ' create' : ''), role: 'option', 'aria-selected': i === ac.index ? 'true' : 'false',
        onmousedown: function (e) { e.preventDefault(); acceptAc(pane, it); },
        onmousemove: function () { if (ac.index !== i) { ac.index = i; renderAc(pane); } }
      });
      if (it.create) {
        row.append(icon('file-plus', 14), h('span', { class: 'ac-main', text: 'Создать «' + it.label + '»' }));
      } else {
        const title = Core.noteTitle(it.path);
        const folder = Core.dirnameRel(it.path);
        const main = h('span', { class: 'ac-main' });
        const off = it.display.length - title.length;
        main.append(markRanges(title, it.ranges.map(function (r) { return [Math.max(0, r[0] - off), Math.max(0, r[1] - off)]; }).filter(function (r) { return r[1] > 0; })));
        row.append(icon('file', 14), main, folder ? h('span', { class: 'ac-dim', text: folder }) : null);
      }
      pane.pop.append(row);
    });
    pane.pop.hidden = false;
    const r = charRect(pane, ac.ctx.start - 2);
    if (r) {
      const popH = pane.pop.offsetHeight;
      const wrapW = pane.wrap.clientWidth;
      pane.pop.style.left = Math.max(8, Math.min(r.left, wrapW - pane.pop.offsetWidth - 8)) + 'px';
      const below = r.top + r.height + 6;
      const sc = pane.scroller;
      const fitsBelow = below + popH < sc.scrollTop + sc.clientHeight;
      pane.pop.style.top = (fitsBelow || r.top - popH - 6 < sc.scrollTop ? below : r.top - popH - 6) + 'px';
    }
    const sel = $('.ac-item.sel', pane.pop);
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
  }

  function handleAcKey(pane, e) {
    const ac = pane.ac;
    if (e.isComposing) return false;
    if (e.key === 'ArrowDown') { e.preventDefault(); ac.index = (ac.index + 1) % ac.items.length; renderAc(pane); return true; }
    if (e.key === 'ArrowUp') { e.preventDefault(); ac.index = (ac.index - 1 + ac.items.length) % ac.items.length; renderAc(pane); return true; }
    if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault(); e.stopPropagation(); acceptAc(pane, ac.items[ac.index]); return true;
    }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAc(pane); return true; }
    return false;
  }

  function acceptAc(pane, item) {
    const ac = pane.ac;
    if (!ac || !item) return;
    const ta = pane.ta;
    const target = item.create ? ac.ctx.query.trim() : Core.suggestLinkTarget(item.path, S.allPaths());
    const closing = ta.value.slice(ac.ctx.end, ac.ctx.end + 2) === ']]';
    ta.setSelectionRange(ac.ctx.start, closing ? ac.ctx.end + 2 : ac.ctx.end);
    closeAc(pane);
    insertText(ta, target + ']]');
  }

  /* ---------------- Переходы ---------------- */

  function goToLine(rel, line, range) {
    const tab = S.tabFor(rel);
    const pane = tab && panes.get(rel);
    if (!tab || !pane) return;
    if (tab.mode === 'preview') setMode('edit');
    if (pane.stale) { pane.stale = false; }
    renderHl(pane);
    const text = tab.content;
    const starts = Core.lineStarts(text);
    const li = Math.max(0, Math.min(line - 1, starts.length - 1));
    const s = starts[li];
    const lineEnd = li + 1 < starts.length ? starts[li + 1] - 1 : text.length;
    const a = range ? s + range[0] : s;
    const b = range ? s + range[1] : lineEnd;
    pane.ta.focus({ preventScroll: true });
    pane.ta.setSelectionRange(a, b);
    const lineEl = pane.hl.children[li];
    if (lineEl) {
      pane.scroller.scrollTop = Math.max(0, lineEl.offsetTop - pane.scroller.clientHeight / 3);
      lineEl.classList.remove('flash'); void lineEl.offsetWidth; lineEl.classList.add('flash');
      setTimeout(function () { lineEl.classList.remove('flash'); }, 1600);
    }
    updateStatus();
  }

  function goToAnchor(tab, anchor) {
    const re = new RegExp('^ {0,3}#{1,6}\\s+' + Core.escapeRegExp(anchor.trim()) + '\\s*#*\\s*$', 'i');
    const lines = tab.content.split('\n');
    for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) { goToLine(tab.rel, i + 1); return; }
  }

  function setMode(mode) {
    const tab = S.activeTab();
    if (!tab || ['edit', 'split', 'preview'].indexOf(mode) === -1) return;
    tab.mode = mode;
    const pane = panes.get(tab.rel);
    pane.root.dataset.mode = mode;
    if (mode !== 'edit') renderPreview(pane);
    updateModeButtons();
    updateDock();
    if (mode !== 'preview') focusEditor();
    if (GN.lens) GN.lens.invalidate(300);
  }

  function cycleMode() {
    const tab = S.activeTab();
    if (!tab) return;
    setMode(tab.mode === 'edit' ? 'preview' : 'edit');
  }

  function switchTab(delta) {
    if (S.tabs.length < 2) return;
    const i = S.tabs.findIndex(function (t) { return t.rel === S.activeRel; });
    activate(S.tabs[(i + delta + S.tabs.length) % S.tabs.length].rel, { focus: true });
  }

  /* ---------------- Нижняя панель вывода и статус ---------------- */

  function updateDock() {
    const tab = S.activeTab();
    const show = tab && tab.mode === 'edit';
    if (!show) { el.dock.hidden = true; return; }
    if (el.dock.dataset.dismissed && !GN.python.runsFor(tab.rel).some(function (r) { return r.status === 'running'; })) {
      GN.python.fillDock(el.dock, tab); el.dock.hidden = true; return;
    }
    delete el.dock.dataset.dismissed;
    GN.python.fillDock(el.dock, tab);
  }

  function updateStatus() {
    const tab = S.activeTab();
    const pos = $('#status-pos');
    if (!pos) return;
    if (!tab) { pos.textContent = ''; return; }
    const pane = panes.get(tab.rel);
    if (!pane) return;
    const ta = pane.ta;
    const text = tab.content;
    const p = ta.selectionStart;
    let line = 1, idx = -1;
    for (;;) { const n = text.indexOf('\n', idx + 1); if (n === -1 || n >= p) break; line++; idx = n; }
    const words = (text.match(/[\p{L}\p{N}_'-]+/gu) || []).length;
    pos.textContent = 'Строка ' + line + ', столбец ' + (p - idx) + ' · ' + words + ' ' + GN.util.plural(words, 'слово', 'слова', 'слов') + ' · ' + GN.util.formatBytes(new Blob([text]).size);
  }

  /* ---------------- Инициализация ---------------- */

  function init() {
    el = {
      tabs: $('#tabs'), host: $('#pane-host'), empty: $('#editor-empty'), dock: $('#py-dock'), modes: $('#mode-switch')
    };
    $$('[data-mode]', el.modes).forEach(function (b) { b.addEventListener('click', function () { setMode(b.dataset.mode); }); });
    bus.on('py:changed', function (p) {
      refreshBlocks(p.rel);
      const pane = panes.get(p.rel);
      if (pane && !pane.root.hidden) {
        if (pane.tab.mode !== 'edit') GN.python.fillPreview(pane.preview, pane.tab);
        if (S.activeRel === p.rel) updateDock();
      }
    });
    const stale = function () {
      panes.forEach(function (pane) {
        if (pane.root.hidden) pane.stale = true; else scheduleRender(pane);
      });
    };
    bus.on('graph:changed', stale);
    bus.on('notes:structure', stale);
    bus.on('tab:activated', function () { /* подписчики сами обновляются */ });
    renderTabs();
  }

  GN.editor = {
    init: init, openNote: openNote, activate: activate, requestClose: requestClose, closeTabsWhere: closeTabsWhere,
    saveTab: saveTab, saveActive: saveActive, saveAll: saveAll, dirtyTabs: dirtyTabs, dropTabs: dropTabs, remap: remap,
    goToLine: goToLine, setMode: setMode, cycleMode: cycleMode, switchTab: switchTab, focus: focusEditor,
    syncWithDisk: syncWithDisk, recent: function () { return mru.slice(); }, renderTabs: renderTabs,
    isDirty: isDirty, charRect: function (rel, pos) { const p = panes.get(rel); return p ? charRect(p, pos) : null; },
    _panes: panes
  };
})();
