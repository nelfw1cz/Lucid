/* themes.js — применение тем и визуальных настроек (прозрачность, размытие, анимации, линза). */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;
  const { unwrap } = GN.util;

  let themes = [];
  let themeErrors = [];
  let applied = [];
  let userDir = '';

  const root = document.documentElement;

  function list() { return themes; }

  function current() {
    const id = GN.state.settings.theme;
    return themes.find(function (t) { return t.id === id; }) ||
      themes.find(function (t) { return t.id === 'liquid-glass'; }) || themes[0] || null;
  }

  async function load() {
    const res = unwrap(await GN.state.bridge().listThemes());
    themes = res.themes;
    themeErrors = res.errors || [];
    userDir = res.userDir || '';
    return themes;
  }

  function applyThemeVars(theme) {
    applied.forEach(function (k) { root.style.removeProperty(k); });
    applied = [];
    if (!theme) return;
    Object.keys(theme.vars).forEach(function (k) {
      root.style.setProperty(k, theme.vars[k]);
      applied.push(k);
    });
    root.setAttribute('data-mode', theme.mode);
    root.setAttribute('data-glass', theme.glass);
    root.style.colorScheme = theme.mode;
  }

  /** Линза включается только для темы с glass = liquid, если пользователь её не выключил и WebGL работает. */
  function lensWanted() {
    const t = current();
    const s = GN.state.settings;
    return !!(t && t.glass === 'liquid' && s.lens && GN.lens && GN.lens.isSupported());
  }

  /** Применяет всё, что зависит от настроек. Вызывается при запуске и при любом изменении. */
  function applySettings() {
    const s = GN.state.settings;
    const theme = current();
    applyThemeVars(theme);
    root.style.setProperty('--panel-alpha', String(s.panelOpacity));
    root.style.setProperty('--blur', s.blur + 'px');
    root.style.setProperty('--editor-font-size', s.fontSize + 'px');
    root.classList.toggle('anim', GN.util.motionOn());
    root.classList.toggle('transparent-window', !!GN.state.env.transparentApplied);
    if (GN.lens) GN.lens.setActive(lensWanted());
  }

  /** Смена темы: подставляет рекомендуемые для неё прозрачность и размытие. */
  function setTheme(id) {
    const t = themes.find(function (x) { return x.id === id; });
    if (!t) return;
    const patch = { theme: id };
    if (typeof t.defaults.panelOpacity === 'number') patch.panelOpacity = t.defaults.panelOpacity;
    if (typeof t.defaults.blur === 'number') patch.blur = t.defaults.blur;
    GN.state.saveSettingsSoon(patch);
    applySettings();
    GN.bus.emit('theme:changed', t);
  }

  if (window.matchMedia) {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = function () { if (GN.state) applySettings(); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
  }

  GN.themes = {
    load: load, list: list, current: current, applySettings: applySettings, setTheme: setTheme,
    errors: function () { return themeErrors; }, userDir: function () { return userDir; }, lensWanted: lensWanted,
    _core: Core
  };
})();
