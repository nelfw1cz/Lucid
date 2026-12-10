/* Проверка интерфейса в Chromium (Playwright) с подставным мостом. Запуск: node tools/ui-check.js
 * Скриншоты и отчёт — в каталог OUT (по умолчанию /tmp/glass-ui). Не входит в npm test. */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright');
const installMock = require('./mock-bridge');

const ROOT = path.resolve(__dirname, '..');
const OUT = process.env.OUT || '/tmp/glass-ui';
fs.mkdirSync(OUT, { recursive: true });
const themes = ['dark', 'light', 'liquid-glass'].map((n) => Object.assign({ builtin: true, defaults: {} }, JSON.parse(fs.readFileSync(path.join(ROOT, 'renderer/themes', n + '.json'), 'utf8'))));
const core = require('../core.js');
const vault = {
  'Главная.md': '# Главная\n\nЭто начало. См. [[Идеи]] и [[проекты/Alpha|проект Альфа]], а ещё [[Нет такой]].\n\n#старт #заметки\n\n- [ ] первая задача\n- [x] сделано\n\n```python\nprint("привет")\nfor i in range(3):\n    print(i)\n```\n',
  'Идеи.md': '# Идеи\n\nСсылка назад: [[Главная]]. Тег #идеи.\n\nОчень длинная строка, которая должна переноситься по ширине редактора и не расходиться с подсветкой: ' + 'слово '.repeat(40) + '\n',
  'проекты/Alpha.md': '# Alpha\n\nПроект про [[Идеи]]. #проект\n',
  'проекты/Beta.md': '# Beta\n\nСмотри [[Alpha]].\n',
  'templates/Ежедневная.md': '# {{title}}\n\nДата: {{date}}\n'
};
const results = [];
const check = (name, cond, extra) => { results.push({ name, ok: !!cond, extra }); console.log((cond ? '  ok   ' : '  FAIL ') + name + (cond ? '' : '  ' + (extra || ''))); };

(async () => {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !/GL Driver Message/.test(m.text())) errors.push(m.type() + ': ' + m.text()); });
  await page.addInitScript(installMock, { vault, themes, settings: Object.assign({}, core.DEFAULT_SETTINGS), withRoot: false });

  await page.goto('file://' + path.join(ROOT, 'renderer/index.html'));
  await page.waitForSelector('html.ready', { timeout: 5000 }).catch(() => {});
  check('страница загрузилась (CSP, скрипты)', await page.$('html.ready'), errors.join(' | '));
  await page.screenshot({ path: path.join(OUT, '01-welcome.png') });

  await page.click('.welcome .btn.primary');
  await page.waitForSelector('.tree-row.file');
  check('дерево файлов', (await page.$$('.tree-row.file')).length >= 2);
  await page.screenshot({ path: path.join(OUT, '02-tree.png') });

  await page.click('.tree-row.file >> text=Главная');
  await page.waitForSelector('.ed-ta');
  check('вкладка и редактор', await page.$('.tab.active'));
  const align = await page.evaluate(() => {
    const ta = document.querySelector('.pane:not([hidden]) .ed-ta'), hl = document.querySelector('.pane:not([hidden]) .ed-hl');
    const a = ta.getBoundingClientRect(), b = hl.getBoundingClientRect();
    const cs = (e) => { const s = getComputedStyle(e); return [s.fontSize, s.lineHeight, s.paddingLeft, s.fontFamily, s.whiteSpace].join('|'); };
    return { sameBox: Math.abs(a.width - b.width) < 1 && Math.abs(a.top - b.top) < 1, sameCss: cs(ta) === cs(hl), cs: [cs(ta), cs(hl)], ta: a.height, hl: b.height };
  });
  check('текстовое поле совпадает со слоем подсветки', align.sameBox && align.sameCss, JSON.stringify(align));
  await page.screenshot({ path: path.join(OUT, '03-editor.png') });

  // автодополнение [[
  await page.click('.pane:not([hidden]) .ed-ta');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n\nСсылка: [[Alp');
  await page.waitForSelector('.ac-pop:not([hidden]) .ac-item', { timeout: 2000 }).catch(() => {});
  check('[[ показывает подсказки', await page.$('.ac-pop:not([hidden]) .ac-item'));
  await page.screenshot({ path: path.join(OUT, '04-autocomplete.png') });
  await page.keyboard.press('Enter');
  const val = await page.inputValue('.pane:not([hidden]) .ed-ta');
  check('Enter вставляет ссылку', /\[\[проекты\/Alpha\]\]|\[\[Alpha\]\]/.test(val), val.slice(-40));
  check('вкладка помечена несохранённой', await page.$('.tab.dirty .tab-dot'));
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  check('Ctrl+S сохраняет', (await page.evaluate(() => window.__log.filter((x) => x[0] === 'write').length)) === 1 && !(await page.$('.tab.dirty')));

  // обратные ссылки
  await page.click('.tree-row.file >> text=Идеи');
  await page.waitForTimeout(150);
  const bl = await page.$$eval('.bl-title', (els) => els.map((e) => e.textContent));
  check('обратные ссылки на «Идеи»', bl.some((t) => t.includes('Главная')) && bl.some((t) => t.includes('Alpha')), bl.join(','));
  await page.screenshot({ path: path.join(OUT, '05-links.png') });

  // быстрый поиск Ctrl+P
  await page.keyboard.press('Control+p');
  await page.waitForSelector('.qs-input');
  await page.keyboard.type('beta');
  await page.waitForTimeout(100);
  check('Ctrl+P находит заметку', (await page.textContent('.qs-item.sel')).includes('Beta'));
  await page.screenshot({ path: path.join(OUT, '06-quick.png') });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  check('Enter открывает заметку', (await page.textContent('.tab.active')).includes('Beta'));

  // поиск по всем заметкам
  await page.keyboard.press('Control+Shift+F');
  await page.keyboard.type('проект');
  await page.waitForSelector('.sr-line', { timeout: 2000 }).catch(() => {});
  check('полнотекстовый поиск', (await page.$$('.sr-line')).length > 0 && (await page.$('.search-results mark')));
  await page.screenshot({ path: path.join(OUT, '07-search.png') });
  await page.click('.sr-line');
  await page.waitForTimeout(200);

  // теги
  await page.click('[data-ltab="tags"]');
  check('список тегов', (await page.$$('.tag-row')).length >= 3);

  // граф
  await page.keyboard.press('Control+g');
  await page.waitForSelector('.g-node', { timeout: 3000 }).catch(() => {});
  const nodes = await page.$$('.g-node');
  check('граф рисует узлы', nodes.length >= 4, String(nodes.length));
  await page.waitForTimeout(900);
  await page.hover('.g-node >> nth=0');
  await page.waitForTimeout(150);
  check('подсветка соседей при наведении', await page.$('.graph-svg.hovering .g-node.on'));
  await page.screenshot({ path: path.join(OUT, '08-graph.png') });

  // Python
  await page.click('[data-ltab="files"]');
  await page.click('.tree-row.file >> text=Главная');
  await page.waitForTimeout(200);
  await page.click('[data-mode="preview"]');
  await page.waitForSelector('.run-slot .py-btn');
  await page.click('.run-slot .py-btn');
  await page.waitForSelector('.py-out', { timeout: 2000 });
  await page.waitForTimeout(250);
  check('Python: вывод под блоком', (await page.textContent('.out-slot .py-out')).includes('привет из mock'));
  check('Python: запуск только по клику', (await page.evaluate(() => window.__log.filter((x) => x[0] === 'py').length)) === 1);
  await page.screenshot({ path: path.join(OUT, '09-python.png') });
  await page.click('[data-mode="edit"]');

  // настройки, темы
  await page.keyboard.press('Control+,');
  await page.waitForSelector('.settings');
  await page.screenshot({ path: path.join(OUT, '10-settings.png') });
  for (const id of ['dark', 'light', 'liquid-glass']) {
    await page.selectOption('#set-theme', id);
    await page.waitForTimeout(500);
    const t = await page.evaluate(() => ({ mode: document.documentElement.dataset.mode, lens: document.documentElement.classList.contains('lens-on'), err: window.GN.lens.lastError && window.GN.lens.lastError() }));
    check('тема ' + id, t.mode === (id === 'light' ? 'light' : 'dark'), JSON.stringify(t));
    if (id === 'liquid-glass') check('линза включилась (WebGL)', t.lens, JSON.stringify(t));
    await page.screenshot({ path: path.join(OUT, '11-theme-' + id + '.png') });
  }
  await page.keyboard.press('Escape');

  // линза выключается, CSS-запасной вариант
  await page.evaluate(() => { window.GN.state.saveSettingsSoon({ lens: false }); window.GN.themes.applySettings(); });
  await page.waitForTimeout(200);
  check('без линзы — CSS-стекло', !(await page.evaluate(() => document.documentElement.classList.contains('lens-on'))));
  await page.screenshot({ path: path.join(OUT, '12-css-glass.png') });

  // масштаб
  await page.keyboard.press('Control+=');
  await page.keyboard.press('Control+=');
  check('Ctrl+= увеличивает масштаб', (await page.textContent('#status-zoom')).includes('120'));
  await page.keyboard.press('Control+0');
  check('Ctrl+0 сбрасывает', (await page.textContent('#status-zoom')).includes('100'));

  // анимации
  await page.evaluate(() => { window.GN.state.saveSettingsSoon({ animations: false }); window.GN.themes.applySettings(); });
  check('выключатель анимаций', !(await page.evaluate(() => document.documentElement.classList.contains('anim'))));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => { window.GN.state.saveSettingsSoon({ animations: true }); window.GN.themes.applySettings(); });
  check('prefers-reduced-motion уважается', !(await page.evaluate(() => document.documentElement.classList.contains('anim'))));

  // закрытие с несохранёнными
  await page.click('.pane:not([hidden]) .ed-ta');
  await page.keyboard.type('x');
  await page.evaluate(() => { window.__closeCb(); });
  await page.waitForSelector('.modal', { timeout: 1500 }).catch(() => {});
  check('закрытие: вопрос о несохранённом', (await page.textContent('.modal')).includes('Несохранённые'));
  await page.screenshot({ path: path.join(OUT, '13-close.png') });

  check('нет ошибок в консоли', errors.length === 0, errors.join('\n'));
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(results, null, 1));
  await browser.close();
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + '/' + results.length + ' проверок пройдено');
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
