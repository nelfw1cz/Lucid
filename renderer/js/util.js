/* util.js — DOM-помощники, иконки, диалоги, меню, тосты. Без зависимостей. */
(function () {
  'use strict';
  const GN = (window.GN = window.GN || {});
  const SVGNS = 'http://www.w3.org/2000/svg';

  /* ---------- DOM ---------- */

  /** h('div', {class:'a', onclick: fn, dataset:{x:1}}, 'текст', childEl). Текст всегда как текст, не HTML. */
  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const k of Object.keys(attrs)) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      }
    }
    const kids = Array.prototype.slice.call(arguments, 2);
    appendKids(el, kids);
    return el;
  }

  function appendKids(el, kids) {
    for (const kid of kids) {
      if (kid == null || kid === false) continue;
      if (Array.isArray(kid)) appendKids(el, kid);
      else el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
  }

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  /* ---------- Иконки ---------- */

  const ICONS = {
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    'file-plus': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 11.5v6M9 14.5h6"/>',
    'folder-plus': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10.5v5M9.5 13h5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4-4"/>',
    tag: '<path d="M3 12V4h8l9 9-8 8z"/><circle cx="7.5" cy="8.5" r="1.2"/>',
    graph: '<circle cx="6" cy="7" r="2.4"/><circle cx="18" cy="6" r="2.4"/><circle cx="12" cy="18" r="2.4"/><path d="M8 8.5l2.8 7M16.3 7.8l-3 8M8.4 7h7.2"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    'chevron-right': '<path d="m9 6 6 6-6 6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    play: '<path d="M7 5v14l12-7z" fill="currentColor"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    'sidebar-left': '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
    'sidebar-right': '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M15 4v16"/>',
    expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    columns: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M12 4v16"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
    external: '<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    check: '<path d="m5 12 5 5 9-10"/>',
    notes: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 11h8M8 15h5"/>',
    collapse: '<path d="M5 8h14M5 12h14M5 16h14"/>'
  };

  function icon(name, size) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', String(size || 16));
    s.setAttribute('height', String(size || 16));
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '1.8');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    s.setAttribute('class', 'icon');
    s.innerHTML = ICONS[name] || '';
    return s;
  }

  /* ---------- Хранилище и прочее ---------- */

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem('gn.' + key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) { try { localStorage.setItem('gn.' + key, JSON.stringify(value)); } catch (e) { /* хранилище недоступно */ } }
  };

  function debounce(fn, ms) {
    let t = null;
    const d = function () {
      const args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { t = null; fn.apply(self, args); }, ms);
    };
    d.flush = function () { if (t) { clearTimeout(t); t = null; fn(); } };
    d.cancel = function () { clearTimeout(t); t = null; };
    return d;
  }

  function motionOn() {
    const s = GN.state && GN.state.settings;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return !!(s && s.animations) && !reduce;
  }

  /** Разворачивает ответ моста {ok:false,...} в исключение. */
  function unwrap(res) {
    if (res && res.ok === false) {
      const err = new Error(res.message || 'Ошибка');
      err.code = res.code;
      throw err;
    }
    return res;
  }

  /** Текст с подсвеченными диапазонами → DocumentFragment (через <mark>). */
  function markRanges(text, ranges) {
    const frag = document.createDocumentFragment();
    let pos = 0;
    (ranges || []).slice().sort((a, b) => a[0] - b[0]).forEach(function (r) {
      if (r[0] < pos) return;
      if (r[0] > pos) frag.append(text.slice(pos, r[0]));
      frag.append(h('mark', { text: text.slice(r[0], r[1]) }));
      pos = r[1];
    });
    if (pos < text.length) frag.append(text.slice(pos));
    return frag;
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' Б';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' КБ';
    return (n / 1048576).toFixed(1) + ' МБ';
  }

  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  /* ---------- Тосты ---------- */

  function toast(message, kind, ms) {
    const root = $('#toasts');
    if (!root) return;
    const el = h('div', { class: 'toast ' + (kind || 'info'), role: kind === 'error' ? 'alert' : 'status' }, message);
    root.append(el);
    const remove = function () { el.classList.add('leaving'); setTimeout(function () { el.remove(); }, motionOn() ? 220 : 0); };
    setTimeout(remove, ms || (kind === 'error' ? 6000 : 3200));
    el.addEventListener('click', remove);
  }

  /* ---------- Модальные окна ---------- */

  const modalStack = [];

  function openModal(opts) {
    const root = $('#overlay-root');
    const prevFocus = document.activeElement;
    let resolveFn;
    const promise = new Promise(function (res) { resolveFn = res; });
    const titleId = 'modal-title-' + Math.random().toString(36).slice(2, 7);
    const dialog = h('div', {
      class: 'modal glass-modal ' + (opts.className || ''), role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': opts.title ? titleId : null
    });
    if (opts.title) dialog.append(h('h2', { class: 'modal-title', id: titleId, text: opts.title }));
    const body = h('div', { class: 'modal-body' }, opts.content);
    dialog.append(body);
    const backdrop = h('div', { class: 'modal-backdrop' }, dialog);
    const entry = { backdrop: backdrop, dialog: dialog, closed: false };

    function close(value) {
      if (entry.closed) return;
      entry.closed = true;
      const i = modalStack.indexOf(entry);
      if (i !== -1) modalStack.splice(i, 1);
      backdrop.classList.add('closing');
      const done = function () { backdrop.remove(); };
      if (motionOn()) setTimeout(done, 160); else done();
      if (prevFocus && prevFocus.focus && document.contains(prevFocus)) { try { prevFocus.focus(); } catch (e) { /* элемент исчез */ } }
      if (opts.onClose) opts.onClose(value);
      resolveFn(value);
    }
    entry.close = close;
    entry.cancelValue = opts.cancelValue === undefined ? null : opts.cancelValue;

    if (opts.buttons && opts.buttons.length) {
      const bar = h('div', { class: 'modal-buttons' });
      opts.buttons.forEach(function (b) {
        const btn = h('button', {
          class: 'btn ' + (b.kind || ''), type: 'button', text: b.label,
          onclick: function () { if (b.onClick) { if (b.onClick(close) === false) return; } else close(b.value); }
        });
        if (b.autofocus) btn.setAttribute('data-autofocus', '');
        bar.append(btn);
      });
      dialog.append(bar);
    }
    if (opts.closeOnBackdrop !== false) {
      backdrop.addEventListener('mousedown', function (e) { if (e.target === backdrop) close(entry.cancelValue); });
    }
    root.append(backdrop);
    modalStack.push(entry);
    const focusEl = $('[data-autofocus]', dialog) || $('input, select, textarea', dialog) || $('button', dialog);
    if (focusEl) { focusEl.focus(); if (focusEl.select && focusEl.tagName === 'INPUT') focusEl.select(); }
    return { el: dialog, close: close, promise: promise };
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && modalStack.length) {
      e.preventDefault();
      e.stopPropagation();
      const top = modalStack[modalStack.length - 1];
      top.close(top.cancelValue);
    } else if (e.key === 'Tab' && modalStack.length) {
      // фокус не уходит за пределы окна
      const top = modalStack[modalStack.length - 1];
      const items = $$('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])', top.dialog).filter(function (n) { return !n.disabled && n.offsetParent !== null; });
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !top.dialog.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }, true);

  function hasModal() { return modalStack.length > 0; }

  /** Вопрос с кнопками. Возвращает value нажатой кнопки или null при отмене. */
  function confirmDialog(opts) {
    const content = [h('p', { class: 'modal-text', text: opts.message })];
    if (opts.detail) content.push(h('p', { class: 'modal-detail', text: opts.detail }));
    return openModal({
      title: opts.title, content: content, className: 'modal-small',
      buttons: opts.buttons || [{ label: 'Отмена', value: null }, { label: 'ОК', value: true, kind: 'primary', autofocus: true }]
    }).promise;
  }

  /** Ввод строки. validate(value) → текст ошибки или null. extra — дополнительный DOM под полем. */
  function promptDialog(opts) {
    const input = h('input', { class: 'input', type: 'text', value: opts.value || '', placeholder: opts.placeholder || '', 'aria-label': opts.label || opts.title, spellcheck: 'false' });
    const err = h('div', { class: 'field-error', role: 'alert' });
    const content = [];
    if (opts.label) content.push(h('label', { class: 'field-label' }, opts.label));
    content.push(input, err);
    if (opts.extra) content.push(opts.extra);
    const check = function () {
      const msg = opts.validate ? opts.validate(input.value) : null;
      err.textContent = msg || '';
      return !msg;
    };
    let modal;
    const submit = function () { if (check()) modal.close(input.value); };
    modal = openModal({
      title: opts.title, content: content, className: 'modal-small',
      buttons: [
        { label: 'Отмена', value: null },
        { label: opts.okLabel || 'ОК', kind: 'primary', onClick: function () { submit(); return false; } }
      ]
    });
    input.addEventListener('input', check);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.focus(); input.select();
    return modal.promise;
  }

  /* ---------- Контекстное меню ---------- */

  let menuEl = null;
  function closeMenu() {
    if (menuEl) { menuEl.remove(); menuEl = null; }
    document.removeEventListener('mousedown', onDocDown, true);
    document.removeEventListener('keydown', onMenuKey, true);
    window.removeEventListener('blur', closeMenu);
  }
  function onDocDown(e) { if (menuEl && !menuEl.contains(e.target)) closeMenu(); }
  function onMenuKey(e) {
    if (!menuEl) return;
    const items = $$('.menu-item', menuEl);
    const cur = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(cur + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(cur - 1 + items.length) % items.length].focus(); }
  }

  /** items: [{label, icon, danger, disabled, onClick} | {separator:true}] */
  function contextMenu(x, y, items) {
    closeMenu();
    menuEl = h('div', { class: 'ctx-menu glass-modal', role: 'menu' });
    items.forEach(function (it) {
      if (it.separator) { menuEl.append(h('div', { class: 'menu-sep', role: 'separator' })); return; }
      menuEl.append(h('button', {
        class: 'menu-item' + (it.danger ? ' danger' : ''), role: 'menuitem', type: 'button', disabled: it.disabled,
        onclick: function () { closeMenu(); if (it.onClick) it.onClick(); }
      }, it.icon ? icon(it.icon, 15) : h('span', { class: 'icon-gap' }), h('span', { text: it.label })));
    });
    $('#overlay-root').append(menuEl);
    const r = menuEl.getBoundingClientRect();
    menuEl.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4)) + 'px';
    menuEl.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) + 'px';
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onMenuKey, true);
    window.addEventListener('blur', closeMenu);
    const first = $('.menu-item:not([disabled])', menuEl);
    if (first) first.focus();
  }

  /* ---------- Простая шина событий ---------- */

  const listeners = new Map();
  const bus = {
    on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return function () { listeners.get(ev).delete(fn); }; },
    emit(ev, data) { (listeners.get(ev) || []).forEach(function (fn) { try { fn(data); } catch (e) { console.error('[bus ' + ev + ']', e); } }); }
  };

  GN.util = { h, $, $$, clear, icon, store, debounce, motionOn, unwrap, markRanges, formatBytes, plural, toast, openModal, confirmDialog, promptDialog, contextMenu, closeMenu, hasModal };
  GN.bus = bus;
})();
