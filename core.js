/* core.js — чистая логика приложения. Без DOM, без Electron, без Node-API.
 * UMD: в Node подключается через require, в браузере даёт глобальный GlassCore.
 * Всё, что можно проверить тестом, живёт здесь. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GlassCore = factory();
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const MAX_NOTE_BYTES = 5 * 1024 * 1024;
  const ZOOM_STEPS = [70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
  const ZOOM_MIN = 70;
  const ZOOM_MAX = 160;

  /* ------------------------------------------------------------------ */
  /* Общие мелочи                                                        */
  /* ------------------------------------------------------------------ */

  function clamp(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /* ------------------------------------------------------------------ */
  /* Пути                                                                */
  /* ------------------------------------------------------------------ */

  function looksLikeWindowsPath(p) {
    return /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
  }

  function pathSegments(p) {
    return p.split(/[\\/]+/).filter(function (s) { return s !== '' && s !== '.'; });
  }

  /** Проверка абсолютного пути, пришедшего из renderer.
   *  Абсолютный, не корень диска, без «..», без NUL. */
  function validateAbsolutePath(p, platform) {
    function fail(reason) { return { ok: false, reason: reason }; }
    if (typeof p !== 'string') return fail('Путь должен быть строкой');
    if (p.length === 0) return fail('Пустой путь');
    if (p.length > 4096) return fail('Слишком длинный путь');
    if (p.indexOf('\0') !== -1) return fail('Путь содержит NUL-символ');

    const win = platform ? platform === 'win32' : looksLikeWindowsPath(p);
    if (win) {
      if (/^[\\/]{2}[?.][\\/]/.test(p)) return fail('Недопустимый префикс пути');
      const drive = /^[A-Za-z]:[\\/]/.test(p);
      const unc = /^[\\/]{2}[^\\/]/.test(p);
      if (!drive && !unc) return fail('Путь должен быть абсолютным');
      const segs = pathSegments(drive ? p.slice(2) : p);
      if (segs.indexOf('..') !== -1) return fail('Путь содержит «..»');
      if (drive && segs.length === 0) return fail('Корень диска недопустим');
      if (unc && segs.length <= 2) return fail('Корень сетевого ресурса недопустим');
      return { ok: true };
    }
    if (p[0] !== '/') return fail('Путь должен быть абсолютным');
    const segs = pathSegments(p);
    if (segs.indexOf('..') !== -1) return fail('Путь содержит «..»');
    if (segs.length === 0) return fail('Корень диска недопустим');
    return { ok: true };
  }

  /** Лежит ли child строго внутри root (или совпадает, если allowSame). */
  function isPathInside(rootPath, child, options) {
    options = options || {};
    const win = options.platform ? options.platform === 'win32' : looksLikeWindowsPath(rootPath);
    const a = pathSegments(rootPath);
    const b = pathSegments(child);
    if (a.indexOf('..') !== -1 || b.indexOf('..') !== -1) return false;
    const norm = function (s) { return win ? s.toLowerCase() : s; };
    if (b.length < a.length) return false;
    if (b.length === a.length && !options.allowSame) return false;
    for (let i = 0; i < a.length; i++) {
      if (norm(a[i]) !== norm(b[i])) return false;
    }
    return true;
  }

  const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

  /** Имя одного файла/папки (не путь). */
  function validateEntryName(name) {
    function fail(reason) { return { ok: false, reason: reason }; }
    if (typeof name !== 'string') return fail('Имя должно быть строкой');
    const n = name.trim();
    if (!n) return fail('Имя не может быть пустым');
    if (n.length > 200) return fail('Имя слишком длинное');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f]/.test(n)) return fail('Имя содержит управляющие символы');
    if (/[\\/:*?"<>|]/.test(n)) return fail('Имя не может содержать \\ / : * ? " < > |');
    if (n === '.' || n === '..') return fail('Недопустимое имя');
    if (n[0] === '.') return fail('Имя не может начинаться с точки');
    if (/[. ]$/.test(n)) return fail('Имя не может заканчиваться точкой или пробелом');
    if (WIN_RESERVED.test(n)) return fail('Это имя зарезервировано системой');
    return { ok: true, name: n };
  }

  /** Имя заметки: как имя файла, но без символов, ломающих [[ссылки]]. */
  function validateNoteName(name) {
    if (typeof name !== 'string') return { ok: false, reason: 'Имя должно быть строкой' };
    const stripped = name.trim().replace(/\.md$/i, '').trim();
    const base = validateEntryName(stripped);
    if (!base.ok) return base;
    if (/[\[\]#^]/.test(stripped)) {
      return { ok: false, reason: 'В имени заметки нельзя использовать [ ] # ^' };
    }
    return { ok: true, name: stripped };
  }

  function stripMd(p) {
    return String(p).replace(/\\/g, '/').replace(/\.md$/i, '');
  }

  function noteTitle(p) {
    const s = stripMd(p);
    return s.slice(s.lastIndexOf('/') + 1);
  }

  function dirnameRel(p) {
    const s = String(p).replace(/\\/g, '/');
    const i = s.lastIndexOf('/');
    return i === -1 ? '' : s.slice(0, i);
  }

  function uniqueName(existing, base) {
    const set = new Set(Array.prototype.map.call(existing, function (s) { return String(s).toLowerCase(); }));
    if (!set.has(base.toLowerCase())) return base;
    for (let i = 2; i < 10000; i++) {
      const cand = base + ' ' + i;
      if (!set.has(cand.toLowerCase())) return cand;
    }
    return base + ' ' + Date.now();
  }

  /* ------------------------------------------------------------------ */
  /* Код в Markdown: маскирование и поиск блоков                         */
  /* ------------------------------------------------------------------ */

  function blank(s) {
    return s.replace(/[^\r\n]/g, ' ');
  }

  const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

  function maskInlineCode(line) {
    if (line.indexOf('`') === -1) return line;
    return line.replace(/(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, function (m) { return blank(m); });
  }

  /** Заменяет содержимое блоков кода и inline-кода пробелами.
   *  Длина строки и номера строк сохраняются. */
  function maskCode(text) {
    const lines = text.split('\n');
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = FENCE_RE.exec(line.replace(/\r$/, ''));
      if (fence) {
        if (m && m[1][0] === fence.ch && m[1].length >= fence.len && m[2].trim() === '') fence = null;
        lines[i] = blank(line);
        continue;
      }
      if (m && !(m[1][0] === '`' && m[2].indexOf('`') !== -1)) {
        fence = { ch: m[1][0], len: m[1].length };
        lines[i] = blank(line);
        continue;
      }
      lines[i] = maskInlineCode(line);
    }
    return lines.join('\n');
  }

  /** Все блоки ``` ... ``` с языком. Номера строк с нуля. */
  function extractFences(text) {
    const lines = text.split('\n');
    const out = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].replace(/\r$/, '');
      const m = FENCE_RE.exec(raw);
      if (cur) {
        if (m && m[1][0] === cur.ch && m[1].length >= cur.len && m[2].trim() === '') {
          cur.endLine = i;
          cur.closed = true;
          cur.code = cur.body.join('\n');
          delete cur.body; delete cur.ch; delete cur.len;
          out.push(cur);
          cur = null;
        } else {
          cur.body.push(raw);
        }
        continue;
      }
      if (m && !(m[1][0] === '`' && m[2].indexOf('`') !== -1)) {
        const info = m[2].trim();
        cur = {
          ch: m[1][0], len: m[1].length,
          info: info,
          lang: info.split(/\s+/)[0].toLowerCase(),
          startLine: i, endLine: lines.length - 1, closed: false, body: []
        };
      }
    }
    if (cur) {
      cur.code = cur.body.join('\n');
      delete cur.body; delete cur.ch; delete cur.len;
      out.push(cur);
    }
    return out;
  }

  function isPythonLang(lang) {
    return lang === 'python' || lang === 'py' || lang === 'python3';
  }

  /** Python-блоки, пригодные для запуска (закрытые). index — порядковый номер среди них. */
  function extractPythonBlocks(text) {
    const res = [];
    extractFences(text).forEach(function (f) {
      if (!f.closed || !isPythonLang(f.lang)) return;
      res.push({
        index: res.length,
        startLine: f.startLine,
        endLine: f.endLine,
        code: f.code
      });
    });
    return res;
  }

  /* ------------------------------------------------------------------ */
  /* Ссылки [[...]]                                                      */
  /* ------------------------------------------------------------------ */

  function normalizeTarget(t) {
    return String(t)
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/{2,}/g, '/')
      .replace(/^(\.\/)+/, '')
      .replace(/^\//, '')
      .replace(/\.md$/i, '')
      .replace(/\/$/, '')
      .trim();
  }

  /** Разбор содержимого между [[ и ]]: цель, #заголовок, |подпись. */
  function parseWikiInner(inner) {
    let pipe = -1;
    for (let k = 0; k < inner.length; k++) {
      if (inner[k] === '\\') { k++; continue; }
      if (inner[k] === '|') { pipe = k; break; }
    }
    let targetPart = pipe === -1 ? inner : inner.slice(0, pipe);
    const label = pipe === -1 ? null : inner.slice(pipe + 1).trim();
    targetPart = targetPart.replace(/\\\|/g, '|');
    let anchor = null;
    const h = targetPart.indexOf('#');
    if (h !== -1) {
      anchor = targetPart.slice(h + 1).trim() || null;
      targetPart = targetPart.slice(0, h);
    }
    return { target: normalizeTarget(targetPart), anchor: anchor, label: label || null };
  }

  function lineStarts(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
    return starts;
  }

  function lineIndexOf(starts, pos) {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Все [[ссылки]] текста (вне блоков кода). line — с единицы. */
  function parseLinks(text) {
    const masked = maskCode(text);
    const starts = lineStarts(text);
    const re = /\[\[([^\[\]\n]+?)\]\]/g;
    const out = [];
    let m;
    while ((m = re.exec(masked)) !== null) {
      const info = parseWikiInner(text.slice(m.index + 2, m.index + m[0].length - 2));
      if (!info.target) continue;
      const li = lineIndexOf(starts, m.index);
      out.push({
        raw: text.slice(m.index, m.index + m[0].length),
        target: info.target,
        anchor: info.anchor,
        label: info.label,
        start: m.index,
        end: m.index + m[0].length,
        line: li + 1,
        col: m.index - starts[li]
      });
    }
    return out;
  }

  /** Ссылка, внутри которой стоит позиция pos (границы включительно). */
  function linkAtPosition(text, pos) {
    const links = parseLinks(text);
    for (let i = 0; i < links.length; i++) {
      if (pos >= links[i].start && pos <= links[i].end) return links[i];
    }
    return null;
  }

  /** Создаёт функцию target → путь заметки или null. */
  function createResolver(paths) {
    const byFull = new Map();
    const byBase = new Map();
    paths.forEach(function (p) {
      const lower = stripMd(p).toLowerCase();
      const entry = { path: p, lower: lower, depth: lower.split('/').length };
      if (!byFull.has(lower)) byFull.set(lower, entry);
      const base = lower.slice(lower.lastIndexOf('/') + 1);
      if (!byBase.has(base)) byBase.set(base, []);
      byBase.get(base).push(entry);
    });
    byBase.forEach(function (list) {
      list.sort(function (a, b) { return a.depth - b.depth || (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0); });
    });
    return function resolve(target) {
      if (!target) return null;
      const t = normalizeTarget(target).toLowerCase();
      if (!t) return null;
      const full = byFull.get(t);
      if (full) return full.path;
      const slash = t.lastIndexOf('/');
      if (slash !== -1) {
        const cands = byBase.get(t.slice(slash + 1)) || [];
        const suffix = '/' + t;
        for (let i = 0; i < cands.length; i++) {
          if (cands[i].lower.endsWith(suffix)) return cands[i].path;
        }
        return null;
      }
      const list = byBase.get(t);
      return list && list.length ? list[0].path : null;
    };
  }

  /** Что вставлять в [[ ]] для заметки: имя, а при совпадении имён — путь без .md. */
  function suggestLinkTarget(path, allPaths) {
    const title = noteTitle(path).toLowerCase();
    let same = 0;
    for (let i = 0; i < allPaths.length; i++) {
      if (noteTitle(allPaths[i]).toLowerCase() === title) same++;
    }
    return same > 1 ? stripMd(path) : noteTitle(path);
  }

  /* ------------------------------------------------------------------ */
  /* Теги                                                                */
  /* ------------------------------------------------------------------ */

  /** #теги вне кода и вне [[ссылок]]. Нужна хотя бы одна буква: «#123» — не тег. */
  function parseTags(text) {
    let masked = maskCode(text);
    masked = masked.replace(/\[\[[^\[\]\n]*\]\]/g, function (m) { return blank(m); });
    const starts = lineStarts(text);
    const re = /(^|[\s(\[{,;])#([\p{L}\p{N}_\-\/]*\p{L}[\p{L}\p{N}_\-\/]*)/gu;
    const out = [];
    let m;
    while ((m = re.exec(masked)) !== null) {
      let name = m[2].replace(/[-\/]+$/, '');
      if (!name || name.length > 100) continue;
      const start = m.index + m[1].length;
      out.push({
        tag: name,
        start: start,
        end: start + 1 + name.length,
        line: lineIndexOf(starts, start) + 1
      });
    }
    return out;
  }

  /** Уникальные теги заметки в нижнем регистре, в порядке появления. */
  function extractTags(text) {
    const seen = new Set();
    const out = [];
    parseTags(text).forEach(function (t) {
      const k = t.tag.toLowerCase();
      if (!seen.has(k)) { seen.add(k); out.push(k); }
    });
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* Граф                                                                */
  /* ------------------------------------------------------------------ */

  function makeSnippet(lineText, start, end) {
    const MAX_SIDE = 80;
    const len = lineText.length;
    let s = Math.max(0, start - MAX_SIDE);
    let e = Math.min(len, end + MAX_SIDE);
    let text = lineText.slice(s, e);
    let hs = start - s, he = end - s;
    if (s > 0) { text = '…' + text; hs++; he++; }
    if (e < len) text = text + '…';
    return { text: text, start: hs, end: he };
  }

  /** notes: [{path, content}]. Результат:
   *  nodes [{id,title,path,tags,out,in,missing}], edges [{source,target,count}],
   *  backlinks {путь: [{from, line, snippet:{text,start,end}}]},
   *  outgoing {путь: [{target, resolved, line}]},
   *  tags [{tag,count,notes}]. */
  function buildGraph(notes, options) {
    options = options || {};
    const list = options.exclude ? notes.filter(function (n) { return !options.exclude(n.path); }) : notes.slice();
    const resolve = createResolver(list.map(function (n) { return n.path; }));
    const nodes = new Map();
    const edges = new Map();
    const backlinks = Object.create(null);
    const outgoing = Object.create(null);
    const tagMap = new Map();

    list.forEach(function (n) {
      nodes.set(n.path, { id: n.path, path: n.path, title: noteTitle(n.path), tags: [], out: 0, in: 0, missing: false });
    });

    list.forEach(function (n) {
      const node = nodes.get(n.path);
      node.tags = extractTags(n.content);
      node.tags.forEach(function (t) {
        if (!tagMap.has(t)) tagMap.set(t, []);
        tagMap.get(t).push(n.path);
      });
      const lines = n.content.split('\n');
      outgoing[n.path] = [];
      parseLinks(n.content).forEach(function (l) {
        const to = resolve(l.target);
        outgoing[n.path].push({ target: l.target, resolved: to, line: l.line });
        let targetId = to;
        if (!to) {
          if (!options.includeMissing) return;
          targetId = '?' + l.target.toLowerCase();
          if (!nodes.has(targetId)) {
            nodes.set(targetId, { id: targetId, path: null, title: l.target, tags: [], out: 0, in: 0, missing: true });
          }
        }
        if (targetId === n.path) return;
        const key = n.path + '\u0000' + targetId;
        const edge = edges.get(key);
        if (edge) edge.count++;
        else edges.set(key, { source: n.path, target: targetId, count: 1 });
        const bucketKey = to || targetId;
        if (!backlinks[bucketKey]) backlinks[bucketKey] = [];
        const lineText = (lines[l.line - 1] || '').replace(/\r$/, '');
        backlinks[bucketKey].push({ from: n.path, line: l.line, snippet: makeSnippet(lineText, l.col, l.col + (l.end - l.start)) });
      });
    });

    edges.forEach(function (e) {
      nodes.get(e.source).out++;
      nodes.get(e.target).in++;
    });

    const tags = [];
    tagMap.forEach(function (paths, tag) { tags.push({ tag: tag, count: paths.length, notes: paths }); });
    tags.sort(function (a, b) { return b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0); });

    return {
      nodes: Array.from(nodes.values()),
      edges: Array.from(edges.values()),
      backlinks: backlinks,
      outgoing: outgoing,
      tags: tags
    };
  }

  /** Соседи узла (в обе стороны) по рёбрам графа. */
  function neighborsOf(graph, id) {
    const set = new Set();
    graph.edges.forEach(function (e) {
      if (e.source === id) set.add(e.target);
      else if (e.target === id) set.add(e.source);
    });
    return set;
  }

  /** Фильтр графа: по тегу (скрывает остальные узлы) и по тексту (помечает совпадения). */
  function filterGraph(graph, options) {
    options = options || {};
    const tag = options.tag ? String(options.tag).toLowerCase() : null;
    const q = options.query ? String(options.query).trim().toLowerCase() : '';
    const visible = graph.nodes.filter(function (n) {
      if (!options.showMissing && n.missing) return false;
      if (tag && n.tags.indexOf(tag) === -1) return false;
      return true;
    });
    const ids = new Set(visible.map(function (n) { return n.id; }));
    const matches = new Set();
    if (q) {
      visible.forEach(function (n) {
        if (n.title.toLowerCase().indexOf(q) !== -1 || (n.path && n.path.toLowerCase().indexOf(q) !== -1)) matches.add(n.id);
      });
    }
    return {
      nodes: visible,
      edges: graph.edges.filter(function (e) { return ids.has(e.source) && ids.has(e.target); }),
      matches: matches
    };
  }

  /* ------------------------------------------------------------------ */
  /* Поиск                                                               */
  /* ------------------------------------------------------------------ */

  function parseQuery(query) {
    const terms = [];
    const re = /"([^"]+)"|(\S+)/g;
    let m;
    while ((m = re.exec(String(query || ''))) !== null) {
      const t = (m[1] || m[2] || '').trim();
      if (t) terms.push(t);
    }
    return terms;
  }

  /** Полнотекстовый поиск по заметкам. Все слова запроса должны встретиться
   *  в заметке (в имени или в тексте). Слова в кавычках ищутся как фраза. */
  function searchNotes(notes, query, options) {
    options = options || {};
    const maxResults = options.maxResults || 200;
    const maxPerNote = options.maxMatchesPerNote || 50;
    const flags = options.caseSensitive ? 'gu' : 'giu';
    const terms = parseQuery(query);
    if (!terms.length) return [];
    const termRes = terms.map(function (t) { return new RegExp(escapeRegExp(t), options.caseSensitive ? 'u' : 'iu'); });
    const lineRe = new RegExp(terms.map(escapeRegExp).join('|'), flags);
    const results = [];

    notes.forEach(function (n) {
      const name = stripMd(n.path);
      const ok = termRes.every(function (re) { return re.test(n.content) || re.test(name); });
      if (!ok) return;
      const nameHits = termRes.filter(function (re) { return re.test(name); }).length;
      const matches = [];
      let total = 0;
      const lines = n.content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const text = lines[i].replace(/\r$/, '');
        lineRe.lastIndex = 0;
        const ranges = [];
        let m;
        while ((m = lineRe.exec(text)) !== null) {
          if (m[0].length === 0) { lineRe.lastIndex++; continue; }
          ranges.push([m.index, m.index + m[0].length]);
        }
        if (!ranges.length) continue;
        total += ranges.length;
        if (matches.length < maxPerNote) matches.push({ line: i + 1, text: text, ranges: ranges });
      }
      results.push({
        path: n.path,
        title: noteTitle(n.path),
        nameMatch: nameHits > 0,
        count: total,
        matches: matches,
        score: (nameHits === terms.length ? 1500 : nameHits > 0 ? 1000 : 0) + Math.min(total, 100)
      });
    });

    results.sort(function (a, b) { return b.score - a.score || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0); });
    return results.slice(0, maxResults);
  }

  /** Подбор заметок по части имени (для [[ и Ctrl+P). Возвращает
   *  [{path, display, score, ranges}], ranges — отрезки совпадения в display. */
  function filterNames(paths, query, limit) {
    limit = limit || 50;
    const q = String(query || '').trim().toLowerCase();
    const items = [];
    paths.forEach(function (p) {
      const display = stripMd(p);
      if (!q) { items.push({ path: p, display: display, score: 0, ranges: [] }); return; }
      const lower = display.toLowerCase();
      const baseStart = lower.lastIndexOf('/') + 1;
      const base = lower.slice(baseStart);
      const safe = lower.length === display.length;
      let score = -1;
      let ranges = [];
      let idx = base.indexOf(q);
      if (idx !== -1) {
        score = base === q ? 1000 : idx === 0 ? 800 - (base.length - q.length) : 600 - idx;
        ranges = [[baseStart + idx, baseStart + idx + q.length]];
      } else if ((idx = lower.indexOf(q)) !== -1) {
        score = 400 - idx;
        ranges = [[idx, idx + q.length]];
      } else {
        const sub = subsequence(base, q, baseStart) || subsequence(lower, q, 0);
        if (sub) { score = 200 - Math.min(150, sub.spread); ranges = sub.ranges; }
      }
      if (score < 0) return;
      items.push({ path: p, display: display, score: score - display.length * 0.01, ranges: safe ? ranges : [] });
    });
    items.sort(function (a, b) { return b.score - a.score || (a.display < b.display ? -1 : a.display > b.display ? 1 : 0); });
    return items.slice(0, limit);
  }

  function subsequence(hay, needle, offset) {
    let pos = 0;
    const ranges = [];
    let first = -1, last = -1;
    for (let i = 0; i < needle.length; i++) {
      const at = hay.indexOf(needle[i], pos);
      if (at === -1) return null;
      if (first === -1) first = at;
      last = at;
      const prev = ranges[ranges.length - 1];
      if (prev && prev[1] === offset + at) prev[1]++;
      else ranges.push([offset + at, offset + at + 1]);
      pos = at + 1;
    }
    return { ranges: ranges, spread: last - first - needle.length + 1 };
  }

  /* ------------------------------------------------------------------ */
  /* Версии и GitHub                                                     */
  /* ------------------------------------------------------------------ */

  function parseVersion(s) {
    if (typeof s !== 'string') return null;
    const m = /^\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(s);
    if (!m) return null;
    return {
      major: +m[1],
      minor: m[2] ? +m[2] : 0,
      patch: m[3] ? +m[3] : 0,
      pre: m[4] ? m[4].split('.') : []
    };
  }

  /** -1, 0, 1 или NaN, если версия не распознана. */
  function compareVersions(a, b) {
    const pa = parseVersion(a), pb = parseVersion(b);
    if (!pa || !pb) return NaN;
    const keys = ['major', 'minor', 'patch'];
    for (let i = 0; i < keys.length; i++) {
      if (pa[keys[i]] !== pb[keys[i]]) return pa[keys[i]] > pb[keys[i]] ? 1 : -1;
    }
    if (!pa.pre.length && !pb.pre.length) return 0;
    if (!pa.pre.length) return 1;
    if (!pb.pre.length) return -1;
    const n = Math.max(pa.pre.length, pb.pre.length);
    for (let i = 0; i < n; i++) {
      const x = pa.pre[i], y = pb.pre[i];
      if (x === undefined) return -1;
      if (y === undefined) return 1;
      const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y);
      if (xn && yn) { if (+x !== +y) return +x > +y ? 1 : -1; }
      else if (xn) return -1;
      else if (yn) return 1;
      else if (x !== y) return x > y ? 1 : -1;
    }
    return 0;
  }

  function isNewerVersion(latest, current) {
    return compareVersions(latest, current) === 1;
  }

  /** Из поля repository (строка или {url}) достаёт {owner, repo} GitHub. */
  function parseGithubRepo(input) {
    let s = input && typeof input === 'object' ? input.url : input;
    if (typeof s !== 'string') return null;
    s = s.trim();
    let m =
      /^(?:git\+)?https?:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(s) ||
      /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i.exec(s) ||
      /^github:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i.exec(s) ||
      /^([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(s);
    if (!m) return null;
    if (m[1] === '.' || m[1] === '..' || m[2] === '.' || m[2] === '..') return null;
    return { owner: m[1], repo: m[2] };
  }

  /** Внешние ссылки открываем только на https://github.com/… */
  function isAllowedExternalUrl(url) {
    if (typeof url !== 'string' || url.length > 2048) return false;
    let u;
    try { u = new URL(url); } catch (e) { return false; }
    return u.protocol === 'https:' && u.hostname === 'github.com' && u.port === '' &&
      u.username === '' && u.password === '' && url.indexOf('https://github.com/') === 0;
  }

  /* ------------------------------------------------------------------ */
  /* Шаблоны                                                             */
  /* ------------------------------------------------------------------ */

  function pad(n, w) { return String(n).padStart(w || 2, '0'); }

  function formatDate(d, fmt) {
    fmt = fmt || 'YYYY-MM-DD';
    return fmt.replace(/YYYY|YY|MM|DD|HH|mm|ss/g, function (t) {
      switch (t) {
        case 'YYYY': return pad(d.getFullYear(), 4);
        case 'YY': return pad(d.getFullYear() % 100);
        case 'MM': return pad(d.getMonth() + 1);
        case 'DD': return pad(d.getDate());
        case 'HH': return pad(d.getHours());
        case 'mm': return pad(d.getMinutes());
        default: return pad(d.getSeconds());
      }
    });
  }

  /** Подстановка {{date}}, {{time}}, {{title}}; у даты и времени можно задать формат: {{date:DD.MM.YYYY}}. */
  function applyTemplate(text, vars) {
    vars = vars || {};
    const now = vars.now instanceof Date ? vars.now : new Date();
    const title = vars.title == null ? '' : String(vars.title);
    return String(text).replace(/\{\{\s*(date|time|title)\s*(?::([^}]*?))?\s*\}\}/g, function (_, name, fmt) {
      if (name === 'title') return title;
      if (name === 'date') return formatDate(now, fmt && fmt.trim() ? fmt.trim() : 'YYYY-MM-DD');
      return formatDate(now, fmt && fmt.trim() ? fmt.trim() : 'HH:mm');
    });
  }

  function isTemplatePath(p) {
    return /^templates\//i.test(String(p).replace(/\\/g, '/'));
  }

  /* ------------------------------------------------------------------ */
  /* Цвета, темы, настройки                                              */
  /* ------------------------------------------------------------------ */

  /** '#rgb', '#rrggbb[aa]', 'rgb(...)', 'rgba(...)', '12 34 56' → [r,g,b,a] в 0..1 или null. */
  function parseColor(str) {
    if (typeof str !== 'string') return null;
    const s = str.trim();
    let m = /^#([0-9a-f]{3,4})$/i.exec(s);
    if (m) {
      const h = m[1];
      const c = [0, 1, 2].map(function (i) { return parseInt(h[i] + h[i], 16) / 255; });
      c.push(h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1);
      return c;
    }
    m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s);
    if (m) {
      return [0, 2, 4].map(function (i) { return parseInt(m[1].slice(i, i + 2), 16) / 255; })
        .concat([m[2] ? parseInt(m[2], 16) / 255 : 1]);
    }
    m = /^(?:rgba?\()?\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+([\d.]+%?))?\s*\)?$/i.exec(s);
    if (m) {
      let a = 1;
      if (m[4] !== undefined) a = m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
      return [clamp(+m[1], 0, 255) / 255, clamp(+m[2], 0, 255) / 255, clamp(+m[3], 0, 255) / 255, clamp(a, 0, 1)];
    }
    return null;
  }

  const THEME_MODES = ['dark', 'light'];
  const THEME_GLASS = ['none', 'frosted', 'liquid'];
  const REQUIRED_THEME_VARS = [
    '--bg', '--panel-rgb', '--text', '--text-muted', '--accent', '--border',
    '--link', '--link-missing', '--tag', '--code-bg', '--hover', '--selection', '--danger'
  ];

  function isSafeCssValue(v) {
    if (typeof v !== 'string') return false;
    if (v.length === 0 || v.length > 400) return false;
    if (!/^[#a-zA-Z0-9\s.,%()\/+\-]*$/.test(v)) return false;
    if (/url\s*\(|expression|import|javascript|var\s*\(/i.test(v)) return false;
    return true;
  }

  /** Проверка темы из JSON. Возвращает {ok, errors, theme}. */
  function validateTheme(obj) {
    const errors = [];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, errors: ['Тема должна быть JSON-объектом'], theme: null };
    }
    if (typeof obj.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(obj.id)) {
      errors.push('Поле id: латиница, цифры, - и _ (до 64 символов)');
    }
    if (typeof obj.name !== 'string' || !obj.name.trim() || obj.name.length > 60) {
      errors.push('Поле name: непустая строка до 60 символов');
    }
    if (THEME_MODES.indexOf(obj.mode) === -1) errors.push('Поле mode: «dark» или «light»');
    if (THEME_GLASS.indexOf(obj.glass) === -1) errors.push('Поле glass: «none», «frosted» или «liquid»');

    const vars = obj.vars;
    if (!vars || typeof vars !== 'object' || Array.isArray(vars)) {
      errors.push('Поле vars: объект с CSS-переменными');
    } else {
      REQUIRED_THEME_VARS.forEach(function (k) {
        if (!(k in vars)) errors.push('Нет обязательной переменной ' + k);
      });
      Object.keys(vars).forEach(function (k) {
        if (!/^--[a-z0-9][a-z0-9-]{0,40}$/.test(k)) errors.push('Недопустимое имя переменной: ' + k);
        else if (!isSafeCssValue(vars[k])) errors.push('Недопустимое значение переменной ' + k);
      });
    }

    const defaults = {};
    if (obj.defaults !== undefined) {
      if (!obj.defaults || typeof obj.defaults !== 'object' || Array.isArray(obj.defaults)) {
        errors.push('Поле defaults: объект');
      } else {
        if (obj.defaults.panelOpacity !== undefined) {
          const v = obj.defaults.panelOpacity;
          if (typeof v !== 'number' || !(v >= 0.05 && v <= 1)) errors.push('defaults.panelOpacity: число от 0.05 до 1');
          else defaults.panelOpacity = v;
        }
        if (obj.defaults.blur !== undefined) {
          const v = obj.defaults.blur;
          if (typeof v !== 'number' || !(v >= 0 && v <= 60)) errors.push('defaults.blur: число от 0 до 60');
          else defaults.blur = v;
        }
      }
    }

    if (errors.length) return { ok: false, errors: errors, theme: null };
    return {
      ok: true,
      errors: [],
      theme: {
        id: obj.id,
        name: obj.name.trim(),
        mode: obj.mode,
        glass: obj.glass,
        author: typeof obj.author === 'string' ? obj.author.slice(0, 80) : '',
        defaults: defaults,
        vars: Object.assign({}, vars)
      }
    };
  }

  const DEFAULT_SETTINGS = Object.freeze({
    theme: 'liquid-glass',
    panelOpacity: 0.45,
    blur: 24,
    lens: true,
    animations: true,
    zoom: 100,
    fontSize: 15,
    transparentWindow: false,
    pythonPath: '',
    checkUpdates: true,
    skippedVersion: '',
    leftOpen: true,
    rightOpen: true,
    leftTab: 'files',
    rightTab: 'links',
    leftWidth: 270,
    rightWidth: 320
  });

  function clampZoom(v) {
    const n = Math.round(Number(v));
    if (!isFinite(n)) return 100;
    return clamp(n, ZOOM_MIN, ZOOM_MAX);
  }

  /** dir: +1 — крупнее, -1 — мельче, 0 — сброс на 100 %. */
  function nextZoom(current, dir) {
    if (!dir) return 100;
    const cur = clampZoom(current);
    if (dir > 0) {
      for (let i = 0; i < ZOOM_STEPS.length; i++) if (ZOOM_STEPS[i] > cur) return ZOOM_STEPS[i];
      return ZOOM_MAX;
    }
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) if (ZOOM_STEPS[i] < cur) return ZOOM_STEPS[i];
    return ZOOM_MIN;
  }

  /** Оставляет только известные ключи с допустимыми значениями. */
  function sanitizeSettings(patch) {
    const out = {};
    if (!patch || typeof patch !== 'object') return out;
    const bool = function (k) { if (typeof patch[k] === 'boolean') out[k] = patch[k]; };
    const num = function (k, min, max, int) {
      const v = patch[k];
      if (typeof v !== 'number' || !isFinite(v)) return;
      out[k] = int ? Math.round(clamp(v, min, max)) : clamp(v, min, max);
    };
    const oneOf = function (k, list) { if (list.indexOf(patch[k]) !== -1) out[k] = patch[k]; };
    if (typeof patch.theme === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(patch.theme)) out.theme = patch.theme;
    num('panelOpacity', 0.05, 1, false);
    num('blur', 0, 60, true);
    bool('lens'); bool('animations'); bool('transparentWindow'); bool('checkUpdates');
    bool('leftOpen'); bool('rightOpen');
    if (typeof patch.zoom === 'number') out.zoom = clampZoom(patch.zoom);
    num('fontSize', 11, 24, true);
    num('leftWidth', 180, 600, true);
    num('rightWidth', 220, 900, true);
    oneOf('leftTab', ['files', 'search', 'tags']);
    oneOf('rightTab', ['links', 'graph']);
    if (typeof patch.pythonPath === 'string' && patch.pythonPath.length <= 1024 && patch.pythonPath.indexOf('\0') === -1) {
      out.pythonPath = patch.pythonPath.trim();
    }
    if (typeof patch.skippedVersion === 'string' && patch.skippedVersion.length <= 64) out.skippedVersion = patch.skippedVersion;
    return out;
  }

  return {
    MAX_NOTE_BYTES: MAX_NOTE_BYTES,
    ZOOM_STEPS: ZOOM_STEPS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    REQUIRED_THEME_VARS: REQUIRED_THEME_VARS,
    clamp: clamp,
    escapeHtml: escapeHtml,
    escapeRegExp: escapeRegExp,
    validateAbsolutePath: validateAbsolutePath,
    isPathInside: isPathInside,
    validateEntryName: validateEntryName,
    validateNoteName: validateNoteName,
    stripMd: stripMd,
    noteTitle: noteTitle,
    dirnameRel: dirnameRel,
    uniqueName: uniqueName,
    maskCode: maskCode,
    extractFences: extractFences,
    extractPythonBlocks: extractPythonBlocks,
    isPythonLang: isPythonLang,
    normalizeTarget: normalizeTarget,
    parseWikiInner: parseWikiInner,
    parseLinks: parseLinks,
    linkAtPosition: linkAtPosition,
    createResolver: createResolver,
    suggestLinkTarget: suggestLinkTarget,
    parseTags: parseTags,
    extractTags: extractTags,
    lineStarts: lineStarts,
    lineIndexOf: lineIndexOf,
    buildGraph: buildGraph,
    neighborsOf: neighborsOf,
    filterGraph: filterGraph,
    parseQuery: parseQuery,
    searchNotes: searchNotes,
    filterNames: filterNames,
    parseVersion: parseVersion,
    compareVersions: compareVersions,
    isNewerVersion: isNewerVersion,
    parseGithubRepo: parseGithubRepo,
    isAllowedExternalUrl: isAllowedExternalUrl,
    formatDate: formatDate,
    applyTemplate: applyTemplate,
    isTemplatePath: isTemplatePath,
    parseColor: parseColor,
    validateTheme: validateTheme,
    sanitizeSettings: sanitizeSettings,
    clampZoom: clampZoom,
    nextZoom: nextZoom
  };
});
