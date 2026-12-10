'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../core.js');

const ok = (p, platform) => core.validateAbsolutePath(p, platform).ok;

test('validateAbsolutePath: обычные абсолютные пути (POSIX)', () => {
  assert.equal(ok('/home/user/notes', 'linux'), true);
  assert.equal(ok('/home/user/заметки/идея.md', 'linux'), true);
  assert.equal(ok('/a', 'linux'), true);
  assert.equal(ok('/home/user/my notes/a b.md', 'linux'), true);
});

test('validateAbsolutePath: обычные абсолютные пути (Windows)', () => {
  assert.equal(ok('C:\\Users\\me\\Notes', 'win32'), true);
  assert.equal(ok('C:/Users/me/Notes', 'win32'), true);
  assert.equal(ok('D:\\Заметки\\идея.md', 'win32'), true);
  assert.equal(ok('\\\\server\\share\\folder', 'win32'), true);
});

test('validateAbsolutePath: корень диска запрещён', () => {
  for (const p of ['/', '//', '/./', '/.', '///']) assert.equal(ok(p, 'linux'), false, p);
  for (const p of ['C:\\', 'C:/', 'c:\\', 'C:\\.', 'C:\\\\']) assert.equal(ok(p, 'win32'), false, p);
  assert.equal(ok('\\\\server\\share', 'win32'), false);
  assert.equal(ok('\\\\server\\share\\', 'win32'), false);
  assert.equal(ok('\\\\server', 'win32'), false);
});

test('validateAbsolutePath: «..» запрещён в любом месте', () => {
  for (const p of ['/home/../etc', '/home/user/..', '/../etc', '/a/b/../../c', '/a/./../b']) {
    assert.equal(ok(p, 'linux'), false, p);
  }
  for (const p of ['C:\\Users\\..\\Windows', 'C:\\..\\x', 'C:/a/../b', 'C:\\a\\b\\..']) {
    assert.equal(ok(p, 'win32'), false, p);
  }
  // смешанные разделители
  assert.equal(ok('C:\\a/../b', 'win32'), false);
});

test('validateAbsolutePath: «..» внутри имени — не сегмент «..»', () => {
  assert.equal(ok('/home/user/a..b', 'linux'), true);
  assert.equal(ok('/home/user/..hidden', 'linux'), true);
  assert.equal(ok('/home/user/файл...md', 'linux'), true);
});

test('validateAbsolutePath: NUL-символ', () => {
  assert.equal(ok('/home/user/a\0b', 'linux'), false);
  assert.equal(ok('/home/user\0', 'linux'), false);
  assert.equal(ok('\0', 'linux'), false);
  assert.equal(ok('C:\\a\0.md', 'win32'), false);
});

test('validateAbsolutePath: относительные пути и мусор', () => {
  for (const p of ['notes', './notes', 'a/b', '~/notes', '', ' ', 'file:///etc/passwd']) {
    assert.equal(ok(p, 'linux'), false, JSON.stringify(p));
  }
  for (const p of ['notes', '.\\notes', 'C:notes', 'C:', '\\notes']) {
    assert.equal(ok(p, 'win32'), false, JSON.stringify(p));
  }
  for (const v of [null, undefined, 5, {}, [], true]) assert.equal(ok(v, 'linux'), false);
});

test('validateAbsolutePath: слишком длинные пути', () => {
  assert.equal(ok('/' + 'a'.repeat(5000), 'linux'), false);
});

test('validateAbsolutePath: служебные префиксы Windows запрещены', () => {
  assert.equal(ok('\\\\?\\C:\\Users\\me', 'win32'), false);
  assert.equal(ok('\\\\.\\PhysicalDrive0', 'win32'), false);
});

test('validateAbsolutePath: причина отказа возвращается текстом', () => {
  const r = core.validateAbsolutePath('/a/../b', 'linux');
  assert.equal(r.ok, false);
  assert.match(r.reason, /\.\./);
  assert.match(core.validateAbsolutePath('a', 'linux').reason, /абсолют/);
});

test('validateAbsolutePath: платформа определяется по пути, если не указана', () => {
  assert.equal(ok('C:\\x\\y'), true);
  assert.equal(ok('C:\\'), false);
  assert.equal(ok('/x/y'), true);
  assert.equal(ok('/'), false);
});

/* ---------- isPathInside ---------- */

test('isPathInside: вложенность', () => {
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/notes/a.md', { platform: 'linux' }), true);
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/notes/x/y/a.md', { platform: 'linux' }), true);
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/notes', { platform: 'linux' }), false);
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/notes', { platform: 'linux', allowSame: true }), true);
});

test('isPathInside: соседняя папка с общим префиксом имени — не внутри', () => {
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/notes2/a.md', { platform: 'linux' }), false);
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/note', { platform: 'linux' }), false);
  assert.equal(core.isPathInside('/home/u/notes', '/home/u', { platform: 'linux' }), false);
});

test('isPathInside: «..» всегда отказ', () => {
  assert.equal(core.isPathInside('/home/u/notes', '/home/u/notes/../secret', { platform: 'linux' }), false);
  assert.equal(core.isPathInside('/home/u/notes/..', '/home/u/notes/a', { platform: 'linux' }), false);
});

test('isPathInside: Windows — регистр не важен, разделители любые', () => {
  assert.equal(core.isPathInside('C:\\Users\\Me\\Notes', 'c:/users/me/notes/a.md', { platform: 'win32' }), true);
  assert.equal(core.isPathInside('C:\\Users\\Me\\Notes', 'C:\\Users\\Me\\Notes2\\a.md', { platform: 'win32' }), false);
  // другой диск — не внутри
  assert.equal(core.isPathInside('C:\\Notes', 'D:\\Notes\\a.md', { platform: 'win32' }), false);
});

test('isPathInside: POSIX — регистр важен', () => {
  assert.equal(core.isPathInside('/home/u/Notes', '/home/u/notes/a.md', { platform: 'linux' }), false);
});

/* ---------- Имена ---------- */

test('validateEntryName: допустимые имена', () => {
  for (const n of ['Идея', 'My note', 'файл 2026-11-26', 'a.b.c', 'Заметка (черновик)', 'a_b-c']) {
    assert.equal(core.validateEntryName(n).ok, true, n);
  }
  // пробелы по краям обрезаются, а не отвергаются
  assert.equal(core.validateEntryName('  Идея  ').name, 'Идея');
  assert.equal(core.validateEntryName('конец ').name, 'конец');
});

test('validateEntryName: недопустимые имена', () => {
  const bad = ['', '   ', '.', '..', '.hidden', 'a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b',
    'конец.', 'конец. ', 'con', 'NUL', 'com1.txt', 'LPT9', 'a\0b', 'a\nb', 'x'.repeat(201), '../etc'];
  for (const n of bad) assert.equal(core.validateEntryName(n).ok, false, JSON.stringify(n));
  assert.equal(core.validateEntryName(null).ok, false);
});

test('validateNoteName: .md отрезается, символы ссылок запрещены', () => {
  assert.equal(core.validateNoteName('Идея.md').name, 'Идея');
  assert.equal(core.validateNoteName(' Идея ').name, 'Идея');
  for (const n of ['a[b', 'a]b', 'a#b', 'a^b', 'a|b', 'a/b', '.md', '']) {
    assert.equal(core.validateNoteName(n).ok, false, JSON.stringify(n));
  }
});
