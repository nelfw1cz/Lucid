'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');

/* ---------------- Ссылки ---------------- */

test('parseLinks: простая ссылка', () => {
  const l = core.parseLinks('Смотри [[Идея]] тут');
  assert.equal(l.length, 1);
  assert.equal(l[0].target, 'Идея');
  assert.equal(l[0].label, null);
  assert.equal(l[0].line, 1);
  assert.equal(l[0].start, 7);
  assert.equal(l[0].raw, '[[Идея]]');
});

test('parseLinks: [[a|b]] — подпись отделяется от цели', () => {
  const [l] = core.parseLinks('[[a|b]]');
  assert.equal(l.target, 'a');
  assert.equal(l.label, 'b');
});

test('parseLinks: вложенные папки и подпись [[папка/имя|подпись]]', () => {
  const [l] = core.parseLinks('[[проекты/2026/план|Мой план]]');
  assert.equal(l.target, 'проекты/2026/план');
  assert.equal(l.label, 'Мой план');
});

test('parseLinks: .md в конце и обратные слэши нормализуются', () => {
  assert.equal(core.parseLinks('[[a/b.md]]')[0].target, 'a/b');
  assert.equal(core.parseLinks('[[a\\b]]')[0].target, 'a/b');
  assert.equal(core.parseLinks('[[./a//b]]')[0].target, 'a/b');
});

test('parseLinks: #заголовок отделяется от цели', () => {
  const [l] = core.parseLinks('[[Заметка#Раздел|текст]]');
  assert.equal(l.target, 'Заметка');
  assert.equal(l.anchor, 'Раздел');
  assert.equal(l.label, 'текст');
});

test('parseLinks: экранированная вертикальная черта остаётся в цели', () => {
  const [l] = core.parseLinks('[[a\\|b|подпись]]');
  assert.equal(l.target, 'a|b');
  assert.equal(l.label, 'подпись');
});

test('parseLinks: ссылки в блоках кода и inline-коде игнорируются', () => {
  const text = ['Текст `[[в коде]]` и [[настоящая]]', '```', '[[в блоке]]', '```', '~~~py', '[[тоже]]', '~~~'].join('\n');
  const l = core.parseLinks(text);
  assert.deepEqual(l.map((x) => x.target), ['настоящая']);
});

test('parseLinks: номер строки и столбец', () => {
  const [a, b] = core.parseLinks('первая\nвторая [[x]]\n\n[[y]]');
  assert.equal(a.line, 2);
  assert.equal(a.col, 7);
  assert.equal(b.line, 4);
  assert.equal(b.col, 0);
});

test('parseLinks: пустые и незакрытые ссылки не считаются', () => {
  assert.equal(core.parseLinks('[[]] [[ ]] [[#только]] [[незакрыта').length, 0);
  assert.equal(core.parseLinks('[[a\nb]]').length, 0);
});

test('parseLinks: CRLF не ломает позиции', () => {
  const l = core.parseLinks('a\r\n[[x]]\r\n[[y]]');
  assert.deepEqual(l.map((x) => [x.target, x.line]), [['x', 2], ['y', 3]]);
});

test('linkAtPosition находит ссылку под курсором', () => {
  const t = 'ab [[cd]] ef';
  assert.equal(core.linkAtPosition(t, 5).target, 'cd');
  assert.equal(core.linkAtPosition(t, 0), null);
  assert.equal(core.linkAtPosition(t, 11), null);
});

test('createResolver: по имени, по пути, регистр, неоднозначность', () => {
  const r = core.createResolver(['Идея.md', 'проекты/план.md', 'архив/2020/план.md', 'a/b/c.md']);
  assert.equal(r('идея'), 'Идея.md');
  assert.equal(r('Идея'), 'Идея.md');
  assert.equal(r('проекты/план'), 'проекты/план.md');
  // одно имя в двух папках — выигрывает менее вложенная
  assert.equal(r('план'), 'проекты/план.md');
  // частичный путь
  assert.equal(r('b/c'), 'a/b/c.md');
  assert.equal(r('2020/план'), 'архив/2020/план.md');
  assert.equal(r('нет такой'), null);
  assert.equal(r(''), null);
  // путь, который не совпадает ни с одним суффиксом
  assert.equal(r('x/план'), null);
});

test('suggestLinkTarget: имя, а при дубликатах — путь', () => {
  const all = ['план.md', 'a/план.md', 'идея.md'];
  assert.equal(core.suggestLinkTarget('идея.md', all), 'идея');
  assert.equal(core.suggestLinkTarget('a/план.md', all), 'a/план');
});

/* ---------------- Теги ---------------- */

test('extractTags: теги, регистр, дубликаты', () => {
  assert.deepEqual(core.extractTags('#Дом и #дом и #работа/проект'), ['дом', 'работа/проект']);
});

test('extractTags: заголовки, числа, код, ссылки и URL — не теги', () => {
  const text = [
    '# Заголовок', '## Ещё', '#123', 'цвет #fff;', 'http://x.com/#anchor',
    '`#код`', '[[Заметка#раздел]]', '```', '#вблоке', '```', 'a#b'
  ].join('\n');
  assert.deepEqual(core.extractTags(text), ['fff']);
});

test('extractTags: тег рядом со скобками и знаками', () => {
  assert.deepEqual(core.extractTags('(#один), #два; [#три] #чет-вёртый-'), ['один', 'два', 'три', 'чет-вёртый']);
});

test('parseTags: позиции и строки', () => {
  const [t] = core.parseTags('abc\nxx #тег yy');
  assert.equal(t.line, 2);
  assert.equal(t.start, 7);
  assert.equal(t.end, 11);
});

/* ---------------- Граф ---------------- */

const NOTES = [
  { path: 'Главная.md', content: 'Старт: [[Идея]] и [[проекты/план|план]] #старт\n[[Идея]] ещё раз\n[[нет такой]]' },
  { path: 'Идея.md', content: 'Вернёмся на [[Главная]]. #идея #старт' },
  { path: 'проекты/план.md', content: 'Смотри [[Идея]] и [[себя]]\n[[план]]' },
  { path: 'templates/шаблон.md', content: '[[Идея]] {{title}} #шаблон' }
];

test('buildGraph: узлы, рёбра, счётчики', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  assert.equal(g.nodes.length, 3);
  const ids = g.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ['Главная.md', 'Идея.md', 'проекты/план.md']);
  const edge = g.edges.find((e) => e.source === 'Главная.md' && e.target === 'Идея.md');
  assert.equal(edge.count, 2);
  assert.equal(g.edges.length, 4);
  const idea = g.nodes.find((n) => n.id === 'Идея.md');
  assert.equal(idea.in, 2);
  assert.equal(idea.out, 1);
});

test('buildGraph: самоссылки не образуют рёбер', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  assert.ok(!g.edges.some((e) => e.source === e.target));
});

test('buildGraph: несуществующие заметки — только по запросу', () => {
  const without = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  assert.ok(!without.nodes.some((n) => n.missing));
  const withMissing = core.buildGraph(NOTES, { exclude: core.isTemplatePath, includeMissing: true });
  const missing = withMissing.nodes.filter((n) => n.missing);
  assert.deepEqual(missing.map((n) => n.title).sort(), ['нет такой', 'себя']);
  assert.ok(withMissing.edges.some((e) => e.target === '?нет такой'));
});

test('buildGraph: шаблоны исключаются из графа и тегов', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  assert.ok(!g.nodes.some((n) => n.id.startsWith('templates/')));
  assert.ok(!g.tags.some((t) => t.tag === 'шаблон'));
  const all = core.buildGraph(NOTES);
  assert.ok(all.tags.some((t) => t.tag === 'шаблон'));
});

test('buildGraph: обратные ссылки с фрагментом строки', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  const back = g.backlinks['Идея.md'];
  assert.equal(back.length, 3);
  const fromMain = back.filter((b) => b.from === 'Главная.md');
  assert.deepEqual(fromMain.map((b) => b.line), [1, 2]);
  const s = fromMain[0].snippet;
  assert.equal(s.text.slice(s.start, s.end), '[[Идея]]');
  assert.deepEqual(g.backlinks['Главная.md'].map((b) => b.from), ['Идея.md']);
});

test('buildGraph: длинная строка обрезается вокруг ссылки', () => {
  const long = 'x'.repeat(300) + ' [[Идея]] ' + 'y'.repeat(300);
  const g = core.buildGraph([{ path: 'a.md', content: long }, { path: 'Идея.md', content: '' }]);
  const s = g.backlinks['Идея.md'][0].snippet;
  assert.ok(s.text.length < 200);
  assert.equal(s.text.slice(s.start, s.end), '[[Идея]]');
  assert.ok(s.text.startsWith('…') && s.text.endsWith('…'));
});

test('buildGraph: теги с количеством и заметками', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  const start = g.tags.find((t) => t.tag === 'старт');
  assert.equal(start.count, 2);
  assert.deepEqual(start.notes.sort(), ['Главная.md', 'Идея.md']);
  assert.equal(g.tags[0].tag, 'старт');
});

test('buildGraph: outgoing содержит и разрешённые, и битые ссылки', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath });
  const out = g.outgoing['проекты/план.md'];
  assert.deepEqual(out.map((o) => o.resolved), ['Идея.md', null, 'проекты/план.md']);
});

test('buildGraph: пустая папка', () => {
  const g = core.buildGraph([]);
  assert.deepEqual(g.nodes, []);
  assert.deepEqual(g.edges, []);
});

test('neighborsOf и filterGraph', () => {
  const g = core.buildGraph(NOTES, { exclude: core.isTemplatePath, includeMissing: true });
  const n = core.neighborsOf(g, 'Идея.md');
  assert.deepEqual(Array.from(n).sort(), ['Главная.md', 'проекты/план.md']);

  const byTag = core.filterGraph(g, { tag: 'СТАРТ' });
  assert.deepEqual(byTag.nodes.map((x) => x.id).sort(), ['Главная.md', 'Идея.md']);
  assert.ok(byTag.edges.every((e) => ['Главная.md', 'Идея.md'].includes(e.source) && ['Главная.md', 'Идея.md'].includes(e.target)));

  const noMissing = core.filterGraph(g, {});
  assert.ok(!noMissing.nodes.some((x) => x.missing));
  const withMissing = core.filterGraph(g, { showMissing: true });
  assert.ok(withMissing.nodes.some((x) => x.missing));

  const q = core.filterGraph(g, { query: 'ПЛАН' });
  assert.deepEqual(Array.from(q.matches), ['проекты/план.md']);
});

/* ---------------- Поиск ---------------- */

const SEARCH_NOTES = [
  { path: 'Рецепты/Борщ.md', content: 'Свёкла, капуста.\nВарить борщ 2 часа.\nПодавать со сметаной.' },
  { path: 'Идея.md', content: 'Купить свёклу для борща' },
  { path: 'Борщ идей.md', content: 'ничего' },
  { path: 'Пусто.md', content: '' }
];

test('searchNotes: находит с подсветкой диапазонов и номером строки', () => {
  const r = core.searchNotes(SEARCH_NOTES, 'борщ');
  const recipe = r.find((x) => x.path === 'Рецепты/Борщ.md');
  assert.equal(recipe.matches[0].line, 2);
  const m = recipe.matches[0];
  assert.equal(m.text.slice(m.ranges[0][0], m.ranges[0][1]).toLowerCase(), 'борщ');
});

test('searchNotes: регистр не важен, можно включить', () => {
  assert.equal(core.searchNotes(SEARCH_NOTES, 'СМЕТАНОЙ').length, 1);
  assert.equal(core.searchNotes(SEARCH_NOTES, 'СМЕТАНОЙ', { caseSensitive: true }).length, 0);
});

test('searchNotes: все слова должны встретиться (И), фраза в кавычках', () => {
  const r = core.searchNotes(SEARCH_NOTES, 'свёкл борщ');
  assert.deepEqual(r.map((x) => x.path).sort(), ['Идея.md', 'Рецепты/Борщ.md']);
  assert.equal(core.searchNotes(SEARCH_NOTES, '"варить борщ"').length, 1);
  assert.equal(core.searchNotes(SEARCH_NOTES, '"борщ варить"').length, 0);
});

test('searchNotes: совпадение по имени ранжируется выше', () => {
  const r = core.searchNotes(SEARCH_NOTES, 'борщ');
  assert.ok(r[0].nameMatch);
  assert.ok(['Борщ идей.md', 'Рецепты/Борщ.md'].includes(r[0].path));
  assert.equal(r[r.length - 1].path, 'Идея.md');
});

test('searchNotes: спецсимволы regexp ищутся буквально', () => {
  const notes = [{ path: 'a.md', content: 'цена (100$) [x] a.b' }];
  assert.equal(core.searchNotes(notes, '(100$)').length, 1);
  assert.equal(core.searchNotes(notes, 'a.b').length, 1);
  assert.equal(core.searchNotes(notes, 'axb').length, 0);
  assert.equal(core.searchNotes(notes, '[').length, 1);
});

test('searchNotes: пустой запрос и лимиты', () => {
  assert.deepEqual(core.searchNotes(SEARCH_NOTES, '   '), []);
  const many = Array.from({ length: 10 }, (_, i) => ({ path: 'n' + i + '.md', content: 'слово\n'.repeat(5) }));
  assert.equal(core.searchNotes(many, 'слово', { maxResults: 3 }).length, 3);
  assert.equal(core.searchNotes(many, 'слово', { maxMatchesPerNote: 2 })[0].matches.length, 2);
  assert.equal(core.searchNotes(many, 'слово')[0].count, 5);
});

test('searchNotes: несколько вхождений в строке', () => {
  const r = core.searchNotes([{ path: 'a.md', content: 'ab ab ab' }], 'ab');
  assert.equal(r[0].matches[0].ranges.length, 3);
});

test('filterNames: поиск по части имени и приоритеты', () => {
  const paths = ['Идея.md', 'Большая идея.md', 'проекты/идея-2.md', 'Другое.md'];
  const r = core.filterNames(paths, 'идея');
  assert.deepEqual(r.map((x) => x.path), ['Идея.md', 'проекты/идея-2.md', 'Большая идея.md']);
  assert.deepEqual(r[0].ranges, [[0, 4]]);
  assert.equal(core.filterNames(paths, 'ИДЕЯ').length, 3);
});

test('filterNames: нечёткое совпадение по символам и по пути', () => {
  const paths = ['Список покупок.md', 'проекты/план.md'];
  assert.deepEqual(core.filterNames(paths, 'спк').map((x) => x.path), ['Список покупок.md']);
  assert.deepEqual(core.filterNames(paths, 'проекты/пл').map((x) => x.path), ['проекты/план.md']);
  assert.deepEqual(core.filterNames(paths, 'zzz'), []);
});

test('filterNames: пустой запрос возвращает всё, лимит работает', () => {
  const paths = ['a.md', 'b.md', 'c.md'];
  assert.equal(core.filterNames(paths, '').length, 3);
  assert.equal(core.filterNames(paths, '', 2).length, 2);
});

/* ---------------- Python-блоки ---------------- */

test('extractPythonBlocks: только закрытые python-блоки', () => {
  const text = ['# T', '```python', 'print(1)', '```', '```js', 'x', '```', '```py', 'a = 2', 'print(a)', '```', '```python', 'не закрыт'].join('\n');
  const b = core.extractPythonBlocks(text);
  assert.equal(b.length, 2);
  assert.equal(b[0].code, 'print(1)');
  assert.equal(b[0].startLine, 1);
  assert.equal(b[0].endLine, 3);
  assert.equal(b[1].index, 1);
  assert.equal(b[1].code, 'a = 2\nprint(a)');
});

test('extractPythonBlocks: ``` внутри ~~~ не закрывает блок', () => {
  const text = '~~~python\n```\nprint(1)\n~~~';
  const b = core.extractPythonBlocks(text);
  assert.equal(b.length, 1);
  assert.equal(b[0].code, '```\nprint(1)');
});

/* ---------------- Версии и GitHub ---------------- */

test('compareVersions', () => {
  assert.equal(core.compareVersions('1.2.3', '1.2.3'), 0);
  assert.equal(core.compareVersions('v1.10.0', '1.9.9'), 1);
  assert.equal(core.compareVersions('1.0.0', '1.0.1'), -1);
  assert.equal(core.compareVersions('2', '1.99.99'), 1);
  assert.equal(core.compareVersions('1.0.0-beta.1', '1.0.0'), -1);
  assert.equal(core.compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(core.compareVersions('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(core.compareVersions('1.0.0+build5', '1.0.0'), 0);
  assert.ok(Number.isNaN(core.compareVersions('release-x', '1.0.0')));
  assert.ok(Number.isNaN(core.compareVersions(null, '1.0.0')));
});

test('isNewerVersion: мусор не считается новым', () => {
  assert.equal(core.isNewerVersion('v0.2.0', '0.1.0'), true);
  assert.equal(core.isNewerVersion('v0.1.0', '0.1.0'), false);
  assert.equal(core.isNewerVersion('0.0.9', '0.1.0'), false);
  assert.equal(core.isNewerVersion('nightly', '0.1.0'), false);
});

test('parseGithubRepo: разные формы записи', () => {
  const ok = { owner: 'user', repo: 'glass-notes' };
  assert.deepEqual(core.parseGithubRepo('https://github.com/user/glass-notes'), ok);
  assert.deepEqual(core.parseGithubRepo('https://github.com/user/glass-notes.git'), ok);
  assert.deepEqual(core.parseGithubRepo('git+https://github.com/user/glass-notes.git'), ok);
  assert.deepEqual(core.parseGithubRepo('git@github.com:user/glass-notes.git'), ok);
  assert.deepEqual(core.parseGithubRepo('github:user/glass-notes'), ok);
  assert.deepEqual(core.parseGithubRepo('user/glass-notes'), ok);
  assert.deepEqual(core.parseGithubRepo({ type: 'git', url: 'https://github.com/user/glass-notes.git' }), ok);
  assert.equal(core.parseGithubRepo('https://gitlab.com/user/x'), null);
  assert.equal(core.parseGithubRepo(''), null);
  assert.equal(core.parseGithubRepo(null), null);
  assert.equal(core.parseGithubRepo('../x'), null);
});

test('isAllowedExternalUrl: только https://github.com/', () => {
  assert.equal(core.isAllowedExternalUrl('https://github.com/user/repo/releases'), true);
  assert.equal(core.isAllowedExternalUrl('https://github.com/'), true);
  assert.equal(core.isAllowedExternalUrl('http://github.com/user'), false);
  assert.equal(core.isAllowedExternalUrl('https://github.com.evil.com/x'), false);
  assert.equal(core.isAllowedExternalUrl('https://github.com@evil.com/x'), false);
  assert.equal(core.isAllowedExternalUrl('https://evil.com/https://github.com/'), false);
  assert.equal(core.isAllowedExternalUrl('https://gist.github.com/x'), false);
  assert.equal(core.isAllowedExternalUrl('https://user:pw@github.com/x'), false);
  assert.equal(core.isAllowedExternalUrl('https://github.com:444/x'), false);
  assert.equal(core.isAllowedExternalUrl('file:///etc/passwd'), false);
  assert.equal(core.isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(core.isAllowedExternalUrl(null), false);
});

/* ---------------- Шаблоны ---------------- */

test('applyTemplate: {{date}}, {{title}}, {{time}} и форматы', () => {
  const now = new Date(2026, 10, 5, 9, 7, 3);
  assert.equal(core.applyTemplate('# {{title}}\n{{date}}', { title: 'Идея', now }), '# Идея\n2026-11-05');
  assert.equal(core.applyTemplate('{{ date }} {{time}}', { now }), '2026-11-05 09:07');
  assert.equal(core.applyTemplate('{{date:DD.MM.YYYY}}', { now }), '05.11.2026');
  assert.equal(core.applyTemplate('{{unknown}}', { now }), '{{unknown}}');
});

test('applyTemplate: $ в названии не ломает подстановку', () => {
  assert.equal(core.applyTemplate('{{title}}', { title: 'Цена $& $1' }), 'Цена $& $1');
});

test('isTemplatePath', () => {
  assert.equal(core.isTemplatePath('templates/a.md'), true);
  assert.equal(core.isTemplatePath('Templates\\a.md'), true);
  assert.equal(core.isTemplatePath('x/templates/a.md'), false);
});

/* ---------------- Прочее ---------------- */

test('parseColor', () => {
  assert.deepEqual(core.parseColor('#fff'), [1, 1, 1, 1]);
  assert.deepEqual(core.parseColor('#000000'), [0, 0, 0, 1]);
  assert.deepEqual(core.parseColor('rgb(255, 0, 0)'), [1, 0, 0, 1]);
  assert.deepEqual(core.parseColor('rgba(0,0,0,0.5)'), [0, 0, 0, 0.5]);
  assert.deepEqual(core.parseColor('255 255 255'), [1, 1, 1, 1]);
  assert.equal(core.parseColor('красный'), null);
});

test('zoom: границы и шаги', () => {
  assert.equal(core.clampZoom(30), 70);
  assert.equal(core.clampZoom(999), 160);
  assert.equal(core.clampZoom('abc'), 100);
  assert.equal(core.nextZoom(100, 1), 110);
  assert.equal(core.nextZoom(160, 1), 160);
  assert.equal(core.nextZoom(100, -1), 90);
  assert.equal(core.nextZoom(70, -1), 70);
  assert.equal(core.nextZoom(135, 1), 140);
  assert.equal(core.nextZoom(135, -1), 130);
  assert.equal(core.nextZoom(150, 0), 100);
});

test('sanitizeSettings: чужие ключи и неверные типы отбрасываются', () => {
  const s = core.sanitizeSettings({
    theme: 'dark', panelOpacity: 5, blur: -3, lens: 'yes', zoom: 500, evil: 1,
    pythonPath: 'python3', leftTab: 'hack', fontSize: 15.4, __proto__: { x: 1 }
  });
  assert.deepEqual(s, { theme: 'dark', panelOpacity: 1, blur: 0, zoom: 160, pythonPath: 'python3', fontSize: 15 });
  assert.deepEqual(core.sanitizeSettings(null), {});
  assert.deepEqual(core.sanitizeSettings({ theme: '../x' }), {});
  assert.deepEqual(core.sanitizeSettings({ pythonPath: 'a\0b' }), {});
});

test('uniqueName', () => {
  assert.equal(core.uniqueName(['A', 'B'], 'C'), 'C');
  assert.equal(core.uniqueName(['Без названия'], 'Без названия'), 'Без названия 2');
  assert.equal(core.uniqueName(['без названия', 'Без названия 2'], 'Без названия'), 'Без названия 3');
});
