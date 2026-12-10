/* python.js — запуск ```python блоков и показ вывода.
 * Код запускается ТОЛЬКО из обработчика клика по кнопке «Запустить». Ни открытие, ни сохранение,
 * ни просмотр заметки ничего не выполняют. Сам запуск делает главный процесс (cwd — папка заметки). */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { h, icon, unwrap, clear } = GN.util;

  const MAX_CHARS = 200000;
  const runs = new Map(); // «заметка#индекс блока» → запуск
  let counter = 0;
  let subscribed = false;

  const keyOf = (rel, idx) => rel + '#' + idx;
  const get = (rel, idx) => runs.get(keyOf(rel, idx)) || null;

  function byId(id) {
    for (const r of runs.values()) if (r.id === id) return r;
    return null;
  }

  function changed(run) { GN.bus.emit('py:changed', { rel: run.rel, idx: run.idx, key: run.key }); }

  function append(run, stream, data) {
    run.out.push({ stream: stream, data: data });
    run.size += data.length;
    while (run.size > MAX_CHARS && run.out.length > 1) {
      run.size -= run.out.shift().data.length;
      run.trimmed = true;
    }
  }

  function subscribe() {
    if (subscribed) return;
    subscribed = true;
    const b = GN.state.bridge();
    b.onPythonData(function (p) {
      const r = byId(p.id);
      if (!r) return;
      (p.chunks || []).forEach(function (c) { append(r, c.stream, c.data); });
      changed(r);
    });
    b.onPythonExit(function (p) {
      const r = byId(p.id);
      if (!r) return;
      r.finishedAt = Date.now();
      r.code = p.code;
      if (p.error) { r.status = 'error'; append(r, 'stderr', p.error + '\n'); }
      else if (p.stopped) r.status = 'stopped';
      else r.status = p.code === 0 ? 'done' : 'failed';
      changed(r);
    });
  }

  /** Явный запуск блока по номеру. Код берётся из текущего (в том числе несохранённого) текста вкладки. */
  async function run(tab, idx) {
    subscribe();
    const block = Core.extractPythonBlocks(tab.content)[idx];
    if (!block) return;
    const key = keyOf(tab.rel, idx);
    const old = runs.get(key);
    if (old && old.status === 'running') return;
    const id = 'r' + Date.now().toString(36) + '-' + (counter++);
    const r = { key: key, id: id, rel: tab.rel, idx: idx, line: block.startLine + 1, status: 'running', out: [], size: 0, startedAt: Date.now(), finishedAt: 0, code: null, trimmed: false };
    runs.set(key, r);
    changed(r);
    try {
      unwrap(await GN.state.bridge().runPython(id, tab.abs, block.code));
    } catch (e) {
      r.status = 'error';
      r.finishedAt = Date.now();
      append(r, 'stderr', e.message + '\n');
      changed(r);
    }
  }

  async function stop(rel, idx) {
    const r = get(rel, idx);
    if (!r || r.status !== 'running') return;
    try { unwrap(await GN.state.bridge().stopPython(r.id)); } catch (e) { GN.util.toast(e.message, 'error'); }
  }

  function stopAllFor(rel) {
    runs.forEach(function (r) { if (r.rel === rel && r.status === 'running') stop(r.rel, r.idx); });
  }

  function clearRun(rel, idx) {
    const r = get(rel, idx);
    if (r && r.status !== 'running') { runs.delete(r.key); GN.bus.emit('py:changed', { rel: rel, idx: idx, key: r.key }); }
  }

  function runsFor(rel) {
    return Array.from(runs.values()).filter(function (r) { return r.rel === rel; }).sort(function (a, b) { return a.idx - b.idx; });
  }

  const STATUS = {
    running: 'Выполняется…', done: 'Готово', failed: 'Завершено с ошибкой', stopped: 'Остановлено', error: 'Не удалось запустить'
  };

  function statusText(r) {
    if (!r) return '';
    let t = STATUS[r.status] || '';
    if (r.status === 'done' || r.status === 'failed') {
      t += ' · ' + (r.finishedAt - r.startedAt) + ' мс';
      if (r.status === 'failed') t += ' · код ' + r.code;
    }
    return t;
  }

  /** Кнопка «Запустить» / «Остановить» и строка состояния. */
  function controls(tab, idx, opts) {
    const r = get(tab.rel, idx);
    const running = r && r.status === 'running';
    const wrap = h('span', { class: 'py-controls' });
    wrap.append(h('button', {
      class: 'btn py-btn ' + (running ? 'danger' : 'primary'), type: 'button',
      title: running ? 'Остановить выполнение' : 'Запустить код этого блока (cwd — папка заметки)',
      'aria-label': (running ? 'Остановить' : 'Запустить') + ' блок Python ' + (idx + 1),
      onclick: function (e) { e.stopPropagation(); if (running) stop(tab.rel, idx); else run(tab, idx); }
    }, icon(running ? 'stop' : 'play', 12), h('span', { text: running ? 'Остановить' : 'Запустить' })));
    if (r && !(opts && opts.compact)) {
      wrap.append(h('span', { class: 'py-status ' + r.status, role: 'status', text: statusText(r) }));
    }
    return wrap;
  }

  /** Вывод запуска: stdout обычным цветом, stderr — цветом ошибки. */
  function output(rel, idx) {
    const r = get(rel, idx);
    if (!r) return null;
    const pre = h('pre', { class: 'py-out', tabindex: '0', 'aria-label': 'Вывод блока Python ' + (idx + 1) });
    if (r.trimmed) pre.append(h('span', { class: 'dim', text: '[начало вывода обрезано]\n' }));
    r.out.forEach(function (c) { pre.append(h('span', { class: c.stream === 'stderr' ? 'err' : 'out', text: c.data })); });
    if (!r.out.length) pre.append(h('span', { class: 'dim', text: r.status === 'running' ? '' : '(нет вывода)' }));
    return pre;
  }

  /** Заполняет слоты в просмотре: .run-slot — кнопка, .out-slot — вывод под блоком. */
  function fillPreview(previewEl, tab) {
    previewEl.querySelectorAll('.run-slot').forEach(function (slot) {
      const idx = +slot.dataset.block;
      clear(slot);
      slot.append(controls(tab, idx));
    });
    previewEl.querySelectorAll('.out-slot').forEach(function (slot) {
      const idx = +slot.dataset.block;
      clear(slot);
      const r = get(tab.rel, idx);
      if (!r) return;
      const head = h('div', { class: 'out-head' },
        h('span', { text: 'Вывод' }),
        r.status !== 'running' ? h('button', { class: 'btn ghost small', type: 'button', text: 'Очистить', onclick: function () { clearRun(tab.rel, idx); } }) : null);
      slot.append(head, output(tab.rel, idx));
      const pre = slot.querySelector('.py-out');
      if (pre) pre.scrollTop = pre.scrollHeight;
    });
  }

  /** Нижняя панель для режима редактора: все запуски активной заметки. */
  function fillDock(dockEl, tab) {
    clear(dockEl);
    const list = tab ? runsFor(tab.rel) : [];
    dockEl.hidden = !list.length;
    if (!list.length) return;
    const head = h('div', { class: 'dock-head' },
      h('strong', { text: 'Вывод Python' }),
      h('span', { class: 'dim', text: 'cwd: папка заметки' }),
      h('button', { class: 'icon-btn', type: 'button', title: 'Скрыть панель', 'aria-label': 'Скрыть панель вывода', onclick: function () { dockEl.hidden = true; dockEl.dataset.dismissed = '1'; } }, icon('x', 14)));
    dockEl.append(head);
    list.forEach(function (r) {
      const item = h('div', { class: 'dock-item' },
        h('div', { class: 'dock-item-head' },
          h('span', { class: 'dock-title', text: 'Блок ' + (r.idx + 1) + ' · строка ' + r.line }),
          controls(tab, r.idx),
          r.status !== 'running' ? h('button', { class: 'btn ghost small', type: 'button', text: 'Очистить', onclick: function () { clearRun(tab.rel, r.idx); } }) : null),
        output(tab.rel, r.idx));
      dockEl.append(item);
      const pre = item.querySelector('.py-out');
      if (pre) pre.scrollTop = pre.scrollHeight;
    });
  }

  GN.python = { run: run, stop: stop, stopAllFor: stopAllFor, get: get, runsFor: runsFor, controls: controls, output: output, fillPreview: fillPreview, fillDock: fillDock, statusText: statusText };
})();
