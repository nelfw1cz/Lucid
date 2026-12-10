'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const MD = require('../renderer/js/markdown.js');

function plain(html) {
  return html.replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

const SAMPLES = [
  '# Заголовок',
  '## Подзаголовок с **жирным** и [[ссылкой|подписью]]',
  '- пункт списка',
  '  * вложенный `код` пункт',
  '1. первый #тег',
  '- [ ] задача',
  '- [x] готово',
  '> цитата с **жирным**',
  '---',
  'Обычный *курсив* и _тоже_ и ~~зачёркнуто~~ и **жирный *вложенный* курсив**',
  'Ссылка [текст](https://github.com/a/b) и [[Идея#раздел]]',
  '`inline **не жирный** [[не ссылка]]`',
  '```python',
  'def f(x):  # коммент',
  '    return "строка" + str(1.5)',
  '```',
  '~~~',
  'сырой <script>alert(1)</script>',
  '~~~',
  '<b>html</b> & "кавычки" \'апострофы\'',
  '**не закрыто и [[не закрыта',
  '*',
  '**',
  '[[]]',
  '# ',
  '#',
  'a\tтабуляция',
  '\u0000 управляющий'
];

test('highlightLines: текст каждой строки сохраняется ровно (слой совпадает с textarea)', () => {
  const text = SAMPLES.join('\n');
  const lines = MD.highlightLines(text, { exists: () => true });
  const src = text.split('\n');
  assert.equal(lines.length, src.length);
  lines.forEach((l, i) => assert.equal(plain(l.html), src[i], 'строка ' + (i + 1) + ': ' + src[i]));
});

test('highlightLines: CRLF-окончания сохраняются', () => {
  const text = '# A\r\n- b\r\n```py\r\nx = 1\r\n```\r\n';
  const lines = MD.highlightLines(text);
  text.split('\n').forEach((s, i) => assert.equal(plain(lines[i].html), s));
});

test('highlightLines: заголовки, списки, цитаты, разделители', () => {
  const l = MD.highlightLines('# Один\n### Три\n- пункт\n1. номер\n> цитата\n---\n#тег');
  assert.match(l[0].cls, /ln-h1/);
  assert.match(l[1].cls, /ln-h3/);
  assert.match(l[2].html, /tok-list/);
  assert.match(l[3].html, /tok-list/);
  assert.match(l[4].cls, /ln-quote/);
  assert.match(l[5].cls, /ln-hr/);
  assert.equal(l[6].cls, ''); // «#тег» без пробела — не заголовок
  assert.match(l[6].html, /tok-tag/);
});

test('highlightLines: жирный, курсив, код, зачёркнутый, теги', () => {
  const [l] = MD.highlightLines('**ж** *к* `c` ~~з~~ #т');
  assert.match(l.html, /tok-bold/);
  assert.match(l.html, /tok-italic/);
  assert.match(l.html, /tok-code/);
  assert.match(l.html, /tok-strike/);
  assert.match(l.html, /tok-tag/);
});

test('highlightLines: внутри inline-кода разметка не подсвечивается', () => {
  const [l] = MD.highlightLines('`**x** [[a]] #t`');
  assert.equal((l.html.match(/tok-/g) || []).length, 1);
});

test('highlightLines: ссылка на несуществующую заметку помечается', () => {
  const exists = (t) => t === 'Есть';
  const [a] = MD.highlightLines('[[Есть]]', { exists });
  const [b] = MD.highlightLines('[[Нет|подпись]]', { exists });
  assert.ok(!/tok-wl-missing/.test(a.html));
  assert.match(a.html, /tok-wikilink/);
  assert.match(b.html, /tok-wl-missing/);
});

test('highlightLines: вложенное форматирование внутри жирного', () => {
  const [l] = MD.highlightLines('**a [[b]] c**');
  assert.match(l.html, /tok-bold[^]*tok-wikilink/);
  assert.equal(plain(l.html), '**a [[b]] c**');
});

test('highlightLines: блок кода — содержимое не размечается как Markdown', () => {
  const l = MD.highlightLines('```\n# не заголовок\n**не жирный** [[x]]\n```');
  assert.equal(l[0].cls, 'ln-fence');
  assert.equal(l[1].cls, 'ln-code');
  assert.ok(!/tok-/.test(l[1].html + l[2].html));
  assert.equal(l[3].cls, 'ln-fence');
});

test('highlightLines: Python — ключевые слова, строки, комментарии, тройные кавычки', () => {
  const l = MD.highlightLines('```python\nfor i in range(3):  # цикл\n    print("x", 42)\ns = """многострочная\nстрока"""\nx = 1\n```');
  assert.match(l[1].html, /py-k">for/);
  assert.match(l[1].html, /py-c">#/);
  assert.match(l[2].html, /py-b">print/);
  assert.match(l[2].html, /py-s">&quot;x&quot;/);
  assert.match(l[2].html, /py-n">42/);
  assert.match(l[4].html, /py-s">строка&quot;&quot;&quot;|py-s">строка"""/);
  assert.ok(!/py-s/.test(l[5].html));
});

test('highlightLines: экранирование HTML', () => {
  const [l] = MD.highlightLines('<img src=x onerror=alert(1)> & "q"');
  assert.ok(!/<img/.test(l.html));
  assert.match(l.html, /&lt;img/);
});

/* ---------- renderMarkdown ---------- */

test('renderMarkdown: заголовки, абзацы, разделитель', () => {
  const h = MD.renderMarkdown('# Один\n\nабзац\nвторая строка\n\n---\n\n###### шесть');
  assert.match(h, /<h1>Один<\/h1>/);
  assert.match(h, /<p>абзац<br>вторая строка<\/p>/);
  assert.match(h, /<hr>/);
  assert.match(h, /<h6>шесть<\/h6>/);
});

test('renderMarkdown: вики-ссылки, подпись, отсутствующая заметка', () => {
  const exists = (t) => t === 'Идея';
  const h = MD.renderMarkdown('[[Идея]] [[папка/Нет|Подпись]] [[Идея#Раздел]]', { exists });
  assert.match(h, /<a class="wikilink" data-target="Идея" data-anchor=""/);
  assert.match(h, /class="wikilink missing" data-target="папка\/Нет"[^>]*>Подпись<\/a>/);
  assert.match(h, /data-anchor="Раздел"/);
});

test('renderMarkdown: форматирование и теги', () => {
  const h = MD.renderMarkdown('**ж** и *к* и ~~з~~ и `код` и #тег');
  assert.match(h, /<strong>ж<\/strong>/);
  assert.match(h, /<em>к<\/em>/);
  assert.match(h, /<del>з<\/del>/);
  assert.match(h, /<code>код<\/code>/);
  assert.match(h, /<a class="tag" data-tag="тег">#тег<\/a>/);
});

test('renderMarkdown: вложенные списки и задачи', () => {
  const h = MD.renderMarkdown('- а\n  - б\n  - в\n- г\n\n1. раз\n2. два\n\n- [ ] дело\n- [x] сделано');
  assert.match(h, /<ul><li>а<ul><li>б<\/li><li>в<\/li><\/ul><\/li><li>г<\/li><\/ul>/);
  assert.match(h, /<ol><li>раз<\/li><li>два<\/li><\/ol>/);
  assert.match(h, /<input type="checkbox" data-line="\d+">/);
  assert.match(h, /class="task done"><input type="checkbox" data-line="\d+" checked>/);
});

test('renderMarkdown: номера строк у задач совпадают с исходником', () => {
  const src = 'текст\n\n- [ ] первая\n- [ ] вторая';
  const h = MD.renderMarkdown(src);
  const lines = [...h.matchAll(/data-line="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(lines, [2, 3]);
  assert.match(src.split('\n')[lines[1]], /вторая/);
});

test('renderMarkdown: цитаты и таблицы', () => {
  const h = MD.renderMarkdown('> цитата\n> **ж**\n\n| а | б |\n|---|:-:|\n| 1 | 2 |');
  assert.match(h, /<blockquote><p>цитата<br><strong>ж<\/strong><\/p><\/blockquote>/);
  assert.match(h, /<th>а<\/th><th style="text-align:center">б<\/th>/);
  assert.match(h, /<td>1<\/td><td style="text-align:center">2<\/td>/);
});

test('renderMarkdown: Python-блоки получают слот запуска, остальные — нет', () => {
  const h = MD.renderMarkdown('```python\nprint(1)\n```\n\n```js\nx\n```\n\n```py\nprint(2)\n```\n\n```python\nне закрыт');
  const slots = [...h.matchAll(/class="run-slot" data-block="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(slots, [0, 1]);
  assert.match(h, /data-lang="python"/);
  assert.equal((h.match(/out-slot/g) || []).length, 2);
});

test('renderMarkdown: индексы блоков совпадают с core.extractPythonBlocks', () => {
  const Core = require('../core.js');
  const src = '```python\na\n```\n```js\nb\n```\n```python\nнезакрыт';
  const idx = Core.extractPythonBlocks(src).map((b) => b.index);
  const slots = [...MD.renderMarkdown(src).matchAll(/class="run-slot" data-block="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(slots, idx);
});

test('renderMarkdown: внешние ссылки только на github.com', () => {
  const h = MD.renderMarkdown('[гх](https://github.com/u/r) [плохо](https://evil.com/x) [js](javascript:alert(1)) [файл](file:///etc/passwd)');
  assert.match(h, /<a class="ext" data-href="https:\/\/github.com\/u\/r"/);
  // evil.com и file:// — заблокированные «ссылки»; javascript:alert(1) со скобками вообще не ссылка, а текст
  assert.equal((h.match(/class="ext blocked"/g) || []).length, 2);
  assert.ok(!/(?<!data-)href=/.test(h), 'нет настоящих href (только data-href)');
  assert.ok(!/evil\.com/.test(h));
  assert.ok(!/<a [^>]*javascript:/i.test(h), 'javascript: не попадает в атрибуты');
  assert.ok(!/data-href="(?!https:\/\/github\.com\/)/.test(h), 'data-href только на github.com');
});

test('renderMarkdown: XSS — сырой HTML и атрибуты экранируются', () => {
  const evil = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[[" onmouseover="alert(1)]]',
    '[[x"><script>alert(1)</script>]]',
    '[a"onclick="x](https://github.com/"onclick="x)',
    '#тег"onclick="x',
    '```\n</code></pre><script>alert(1)</script>\n```',
    '```python\n</code><script>alert(1)</script>\n```',
    '# <b onclick=x>'
  ].join('\n\n');
  const h = MD.renderMarkdown(evil);
  assert.ok(!/<script/i.test(h), h);
  assert.ok(!/<img/i.test(h), h);
  assert.ok(!/<b onclick/i.test(h), h);
  // кавычки в атрибутах не могут «выйти» из значения
  assert.ok(!/"\s*on\w+\s*=/i.test(h), h);
});

test('renderMarkdown: пустой текст и странные входы не падают', () => {
  assert.equal(MD.renderMarkdown(''), '');
  assert.doesNotThrow(() => MD.renderMarkdown('\n\n\n'));
  assert.doesNotThrow(() => MD.renderMarkdown('|||\n|-|\n'));
  assert.doesNotThrow(() => MD.renderMarkdown('> > > > вложенно'));
  assert.doesNotThrow(() => MD.renderMarkdown('- \n-\n  - '));
  assert.doesNotThrow(() => MD.renderMarkdown('[[' + 'a'.repeat(5000)));
});

test('производительность: большой документ рендерится и подсвечивается быстро', () => {
  const para = '# Заголовок\nТекст с **жирным**, *курсивом*, [[ссылкой]] и #тегом `кодом`.\n- пункт\n';
  const big = para.repeat(5000);
  let t = Date.now();
  MD.highlightLines(big);
  const hl = Date.now() - t;
  t = Date.now();
  MD.renderMarkdown(big);
  const rd = Date.now() - t;
  assert.ok(hl < 3000, 'highlight ' + hl + ' мс');
  assert.ok(rd < 3000, 'render ' + rd + ' мс');
});
