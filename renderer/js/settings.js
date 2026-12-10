/* settings.js — окна «Настройки» и «О программе». Изменения применяются сразу и сохраняются в settings.json. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { h, icon, openModal, toast, unwrap, confirmDialog } = GN.util;
  const S = GN.state;

  function row(label, control, hint, id) {
    return h('div', { class: 'set-row' },
      h('div', { class: 'set-label' }, h('label', { for: id || null, text: label }), hint ? h('div', { class: 'set-hint', text: hint }) : null),
      h('div', { class: 'set-control' }, control));
  }

  function range(id, min, max, step, value, fmt, onInput) {
    const out = h('output', { class: 'range-out', for: id, text: fmt(value) });
    const input = h('input', { type: 'range', id: id, min: String(min), max: String(max), step: String(step), value: String(value), class: 'range' });
    input.addEventListener('input', function () { const v = +input.value; out.textContent = fmt(v); onInput(v); });
    return { el: h('div', { class: 'range-wrap' }, input, out), input: input, out: out };
  }

  function check(id, label, checked, onChange) {
    const input = h('input', { type: 'checkbox', id: id });
    input.checked = !!checked;
    input.addEventListener('change', function () { onChange(input.checked); });
    return { el: h('label', { class: 'check', for: id }, input, h('span', { text: label })), input: input };
  }

  const PLATFORM_HINT = {
    win32: 'Windows 11: материал Acrylic. На Windows 10 окно просто останется полупрозрачным без размытия.',
    darwin: 'macOS: системный эффект vibrancy.',
    linux: 'Linux: размытие рисует композитор. Hyprland: включите blur в decoration и правило для окна; KDE: эффект «Размытие» для окна в правилах окон.'
  };

  function open() {
    const s = S.settings;
    const themes = GN.themes.list();
    const theme = GN.themes.current();

    const themeSel = h('select', { class: 'input', id: 'set-theme' },
      themes.map(function (t) { return h('option', { value: t.id, text: t.name + (t.builtin ? '' : ' (своя)') }); }));
    themeSel.value = theme ? theme.id : '';

    const opacity = range('set-opacity', 5, 100, 1, Math.round(s.panelOpacity * 100), function (v) { return v + ' %'; }, function (v) {
      S.saveSettingsSoon({ panelOpacity: v / 100 }); GN.themes.applySettings();
    });
    const blur = range('set-blur', 0, 60, 1, s.blur, function (v) { return v + ' px'; }, function (v) {
      S.saveSettingsSoon({ blur: v }); GN.themes.applySettings();
    });
    const font = range('set-font', 12, 22, 1, s.fontSize, function (v) { return v + ' px'; }, function (v) {
      S.saveSettingsSoon({ fontSize: v }); GN.themes.applySettings(); GN.lens && GN.lens.invalidate(200);
    });

    const lens = check('set-lens', 'Включить WebGL-линзу', s.lens, function (v) { S.saveSettingsSoon({ lens: v }); GN.themes.applySettings(); });
    const anim = check('set-anim', 'Включить анимации', s.animations, function (v) { S.saveSettingsSoon({ animations: v }); GN.themes.applySettings(); });
    const lensHint = h('div', { class: 'set-hint' });
    const refreshLens = function () {
      const t = GN.themes.current();
      const supported = GN.lens && GN.lens.isSupported();
      const liquid = t && t.glass === 'liquid';
      lens.input.disabled = !supported || !liquid;
      lensHint.textContent = !supported
        ? 'WebGL недоступен — используется обычное CSS-стекло.'
        : !liquid ? 'Линза работает в темах с типом стекла «liquid» (например, «Liquid glass»).'
          : 'Преломление фона у краёв панелей, цветная кайма и блики за курсором.';
    };
    refreshLens();
    themeSel.addEventListener('change', function () {
      GN.themes.setTheme(themeSel.value);
      opacity.input.value = String(Math.round(S.settings.panelOpacity * 100)); opacity.out.textContent = opacity.input.value + ' %';
      blur.input.value = String(S.settings.blur); blur.out.textContent = S.settings.blur + ' px';
      refreshLens();
    });

    const zoomSel = h('select', { class: 'input', id: 'set-zoom' }, Core.ZOOM_STEPS.map(function (z) { return h('option', { value: String(z), text: z + ' %' }); }));
    zoomSel.value = String(Core.clampZoom(s.zoom));
    if (!Core.ZOOM_STEPS.includes(Core.clampZoom(s.zoom))) zoomSel.value = '100';
    zoomSel.addEventListener('change', function () { GN.app.setZoom(+zoomSel.value); });

    const transp = check('set-transp', 'Прозрачное окно с системным размытием', s.transparentWindow, function (v) {
      S.saveSettingsSoon({ transparentWindow: v }); updateRestart();
    });
    const restart = h('div', { class: 'restart-note', hidden: true, role: 'status' },
      h('span', { text: 'Изменение применится после перезапуска.' }),
      h('button', { class: 'btn small', type: 'button', text: 'Перезапустить сейчас', onclick: function () { GN.app.relaunch(); } }));
    function updateRestart() { restart.hidden = !!S.settings.transparentWindow === !!S.env.transparentApplied; }
    updateRestart();

    const pyInput = h('input', { class: 'input', id: 'set-py', type: 'text', value: s.pythonPath || '', placeholder: 'Определить автоматически (python3 / py -3 / python)', spellcheck: 'false' });
    const pyOut = h('div', { class: 'set-hint', role: 'status' });
    pyInput.addEventListener('change', function () { S.saveSettingsSoon({ pythonPath: pyInput.value.trim() }); });
    const pyTest = h('button', {
      class: 'btn small', type: 'button', text: 'Проверить', onclick: async function () {
        await S.saveSettings({ pythonPath: pyInput.value.trim() });
        pyOut.textContent = 'Проверяю…';
        try { const r = unwrap(await S.bridge().pythonInfo()); pyOut.textContent = '✓ ' + r.version; pyOut.className = 'set-hint ok'; }
        catch (e) { pyOut.textContent = e.message; pyOut.className = 'set-hint bad'; }
      }
    });

    const upd = check('set-upd', 'Проверять новые версии при запуске', s.checkUpdates, function (v) { S.saveSettingsSoon({ checkUpdates: v }); });
    const updOut = h('div', { class: 'set-hint', role: 'status' });
    const updBtn = h('button', {
      class: 'btn small', type: 'button', text: 'Проверить сейчас', onclick: async function () { updOut.textContent = 'Проверяю…'; updOut.textContent = await checkUpdatesNow(); }
    });

    const errs = GN.themes.errors();
    const themeNote = h('div', { class: 'set-hint' });
    themeNote.append('Свои темы — JSON-файлы в папке: ', h('code', { text: GN.themes.userDir() || '…' }));
    if (errs.length) themeNote.append(h('div', { class: 'bad', text: 'Не загружены: ' + errs.map(function (e) { return e.file; }).join(', ') }));

    const content = h('div', { class: 'settings' },
      h('h3', { class: 'set-group', text: 'Оформление' }),
      row('Тема', themeSel, null, 'set-theme'),
      themeNote,
      row('Прозрачность панелей', opacity.el, null, 'set-opacity'),
      row('Размытие стекла', blur.el, 'Для CSS-стекла и для линзы.', 'set-blur'),
      row('Линза', lens.el, null),
      lensHint,
      row('Анимации', anim.el, 'Выезд панелей, вкладки, смена заметки. Отключаются и системной настройкой «уменьшить движение».'),
      row('Масштаб интерфейса', zoomSel, 'Ctrl+= / Ctrl+− / Ctrl+0', 'set-zoom'),
      row('Размер шрифта редактора', font.el, null, 'set-font'),
      h('h3', { class: 'set-group', text: 'Окно' }),
      row('Системное размытие', transp.el, PLATFORM_HINT[S.env.platform] || PLATFORM_HINT.linux),
      restart,
      h('h3', { class: 'set-group', text: 'Python' }),
      row('Интерпретатор', h('div', { class: 'inline' }, pyInput, pyTest), 'Код из блоков ```python запускается этим интерпретатором в папке заметки.', 'set-py'),
      pyOut,
      h('h3', { class: 'set-group', text: 'Обновления' }),
      row('Проверка', h('div', { class: 'inline' }, upd.el, updBtn), 'Приложение только сообщает о новой версии на GitHub. Ничего не скачивается и не устанавливается.'),
      updOut);

    openModal({ title: 'Настройки', content: content, className: 'modal-settings', buttons: [{ label: 'Готово', value: true, kind: 'primary', autofocus: true }] });
  }

  async function checkUpdatesNow() {
    try {
      const r = unwrap(await S.bridge().checkUpdates());
      switch (r.status) {
        case 'newer': return 'Доступна версия ' + r.tag + ' (у вас ' + r.current + ').';
        case 'current': return 'У вас последняя версия (' + r.current + ').';
        case 'unconfigured': return 'Репозиторий не указан: заполните поле repository в package.json.';
        case 'disabled': return 'Проверка отключена.';
        default: return 'Не удалось проверить: нет сети или GitHub недоступен.';
      }
    } catch (e) { return 'Ошибка: ' + e.message; }
  }

  const KEYS = [
    ['Ctrl+P', 'Быстрое открытие по имени'], ['Ctrl+Shift+F', 'Поиск по всем заметкам'], ['Ctrl+N', 'Новая заметка'],
    ['Ctrl+S / Ctrl+Shift+S', 'Сохранить / сохранить все'], ['Ctrl+W', 'Закрыть вкладку'], ['Ctrl+Tab', 'Следующая вкладка'],
    ['Ctrl+E', 'Редактор ⇄ просмотр'], ['Ctrl+G', 'Граф связей'], ['Ctrl+\\', 'Показать/скрыть левую панель'],
    ['Ctrl+Alt+\\', 'Показать/скрыть правую панель'], ['Ctrl+клик по [[ссылке]]', 'Перейти (в просмотре — обычный клик)'],
    ['Ctrl+= / Ctrl+− / Ctrl+0', 'Масштаб интерфейса'], ['Ctrl+,', 'Настройки']
  ];

  function openAbout() {
    const ua = navigator.userAgent;
    const electron = (/Electron\/([\d.]+)/.exec(ua) || [])[1];
    const chrome = (/Chrome\/([\d.]+)/.exec(ua) || [])[1];
    const upd = h('div', { class: 'set-hint', role: 'status' });
    const repo = S.env.repoUrl;
    const content = h('div', { class: 'about' },
      h('div', { class: 'about-head' }, h('div', { class: 'about-logo' }, icon('notes', 30)),
        h('div', {}, h('div', { class: 'about-name', text: S.env.name || 'Glass Notes' }), h('div', { class: 'dim', text: 'Версия ' + S.env.version }))),
      h('p', { text: S.env.description || 'Заметки в обычных .md-файлах.' }),
      h('p', { class: 'dim small', text: 'Заметки — обычные .md-файлы в выбранной папке, приложение ничего не прячет в своей базе. Python-блоки запускаются только по вашему нажатию.' }),
      h('div', { class: 'dim small', text: [electron ? 'Electron ' + electron : '', chrome ? 'Chromium ' + chrome : '', S.env.license ? 'Лицензия ' + S.env.license : ''].filter(Boolean).join(' · ') }),
      h('div', { class: 'about-actions' },
        repo ? h('button', { class: 'btn small', type: 'button', onclick: async function () { const r = await S.bridge().openExternal(repo); if (r && r.ok === false) toast(r.message, 'error'); } }, icon('external', 13), h('span', { text: 'Страница проекта на GitHub' }))
          : h('span', { class: 'dim small', text: 'Репозиторий не указан (поле repository в package.json).' }),
        h('button', { class: 'btn small', type: 'button', text: 'Проверить обновления', onclick: async function () { upd.textContent = 'Проверяю…'; upd.textContent = await checkUpdatesNow(); } })),
      upd,
      h('h3', { class: 'set-group', text: 'Горячие клавиши' }),
      h('table', { class: 'keys' }, h('tbody', {}, KEYS.map(function (k) { return h('tr', {}, h('td', {}, h('kbd', { text: k[0] })), h('td', { text: k[1] })); }))));
    openModal({ title: 'О программе', content: content, className: 'modal-about', buttons: [{ label: 'Закрыть', value: true, kind: 'primary', autofocus: true }] });
  }

  GN.settings = { open: open, openAbout: openAbout, confirmDialog: confirmDialog };
})();
