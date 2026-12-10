/* markdown.js — подсветка редактора и рендер просмотра. Чистые функции: строки на входе, строки HTML на выходе.
 * Весь пользовательский текст экранируется; внешние ссылки пропускаются только на github.com.
 * UMD: в Node (тесты) и в браузере (GlassMarkdown). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../../core.js'));
  else root.GlassMarkdown = factory(root.GlassCore);
})(typeof self !== 'undefined' ? self : globalThis, function (Core) {
  'use strict';

  const esc = Core.escapeHtml;
  const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

  /* ---------------- Python: лёгкая подсветка ---------------- */

  const PY_KEYWORDS = 'False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case'.split(' ');
  const PY_BUILTINS = 'print len range int str float list dict set tuple bool open input sum min max abs sorted enumerate zip map filter type isinstance super self'.split(' ');
  const PY_TOKEN_RE = new RegExp(
    '(#.*)|("""|\'\'\')|("(?:\\\\.|[^"\\\\\\n])*"?|\'(?:\\\\.|[^\'\\\\\\n])*\'?)|\\b(' + PY_KEYWORDS.join('|') +
    ')\\b|\\b(' + PY_BUILTINS.join('|') + ')\\b|(\\b\\d[\\d_]*(?:\\.\\d+)?\\b)', 'g');

  function pySpan(cls, text) { return '<span class="' + cls + '">' + esc(text) + '</span>'; }

  /** Подсвечивает одну строку Python. st.tq хранит открытую тройную кавычку между строками. */
  function highlightPythonLine(line, st) {
    let out = '';
    let i = 0;
    while (i < line.length) {
      if (st.tq) {
        const j = line.indexOf(st.tq, i);
        if (j === -1) { out += pySpan('py-s', line.slice(i)); i = line.length; }
        else { out += pySpan('py-s', line.slice(i, j + 3)); i = j + 3; st.tq = null; }
        continue;
      }
      PY_TOKEN_RE.lastIndex = i;
      const m = PY_TOKEN_RE.exec(line);
      if (!m) { out += esc(line.slice(i)); break; }
      if (m.index > i) out += esc(line.slice(i, m.index));
      if (m[2]) { st.tq = m[2]; out += pySpan('py-s', m[2]); i = m.index + 3; continue; }
      const cls = m[1] ? 'py-c' : m[3] ? 'py-s' : m[4] ? 'py-k' : m[5] ? 'py-b' : 'py-n';
      out += pySpan(cls, m[0]);
      i = m.index + m[0].length;
    }
    return out;
  }

  /* ---------------- Инлайн-разметка ---------------- */

  const PRIORITY = { code: 0, wikilink: 1, mdlink: 1, tag: 1, bold: 2, strike: 2, italic: 3 };
  const ATOMIC = { code: true, wikilink: true, mdlink: true, tag: true };

  /** Находит непересекающиеся (но возможно вложенные) участки строки.
   *  Результат отсортирован: по началу, затем по убыванию длины. */
  function findSpans(line) {
    const cands = [];
    let m;
    let re = /(?<!`)(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;
    while ((m = re.exec(line))) cands.push({ type: 'code', s: m.index, e: m.index + m[0].length, cs: m.index + m[1].length, ce: m.index + m[0].length - m[1].length });
    re = /\[\[([^\[\]]+?)\]\]/g;
    while ((m = re.exec(line))) cands.push({ type: 'wikilink', s: m.index, e: m.index + m[0].length, inner: m[1] });
    re = /\[([^\[\]]+)\]\(([^()\s]+)\)/g;
    while ((m = re.exec(line))) cands.push({ type: 'mdlink', s: m.index, e: m.index + m[0].length, text: m[1], url: m[2] });
    Core.parseTags(line).forEach(function (t) { cands.push({ type: 'tag', s: t.start, e: t.end, tag: t.tag }); });
    re = /\*\*(?=\S)(.+?)(?<=\S)\*\*|__(?=\S)(.+?)(?<=\S)__/g;
    while ((m = re.exec(line))) cands.push({ type: 'bold', s: m.index, e: m.index + m[0].length, cs: m.index + 2, ce: m.index + m[0].length - 2 });
    re = /~~(?=\S)(.+?)(?<=\S)~~/g;
    while ((m = re.exec(line))) cands.push({ type: 'strike', s: m.index, e: m.index + m[0].length, cs: m.index + 2, ce: m.index + m[0].length - 2 });
    re = /(?<![*\w])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![*\w])|(?<![_\w])_(?=[^\s_])(.+?)(?<=[^\s_])_(?![_\w])/g;
    while ((m = re.exec(line))) cands.push({ type: 'italic', s: m.index, e: m.index + m[0].length, cs: m.index + 1, ce: m.index + m[0].length - 1 });

    cands.sort(function (a, b) { return PRIORITY[a.type] - PRIORITY[b.type] || a.s - b.s; });
    const accepted = [];
    cands.forEach(function (c) {
      for (let i = 0; i < accepted.length; i++) {
        const a = accepted[i];
        if (!(c.s < a.e && a.s < c.e)) continue;
        const cContainsA = c.s <= a.s && c.e >= a.e;
        const aContainsC = a.s <= c.s && a.e >= c.e;
        if (cContainsA && !ATOMIC[c.type]) continue;
        if (aContainsC && !ATOMIC[a.type]) continue;
        return;
      }
      accepted.push(c);
    });
    accepted.sort(function (a, b) { return a.s - b.s || b.e - a.e; });
    return accepted;
  }

  function wikiInfo(span) {
    return Core.parseWikiInner(span.inner);
  }

  /* ---------------- Подсветка редактора ---------------- */

  /** Подсветка строки без изменения её длины: каждый символ остаётся на месте,
   *  чтобы слой подсветки совпадал с textarea. */
  function highlightInline(line, opts) {
    const spans = findSpans(line);
    let pos = 0;
    let out = '';
    const stack = [];
    function closeUntil(limit) {
      while (stack.length && stack[stack.length - 1].e <= limit) {
        const top = stack.pop();
        out += esc(line.slice(pos, top.e)); pos = top.e;
        out += '</span>';
      }
    }
    spans.forEach(function (sp) {
      closeUntil(sp.s);
      if (sp.s > pos) { out += esc(line.slice(pos, sp.s)); pos = sp.s; }
      if (ATOMIC[sp.type]) {
        let cls = 'tok-' + sp.type;
        if (sp.type === 'wikilink') {
          const info = wikiInfo(sp);
          if (info.target && opts && opts.exists && !opts.exists(info.target)) cls += ' tok-wl-missing';
          if (!info.target) cls += ' tok-wl-self';
        }
        out += '<span class="' + cls + '">' + esc(line.slice(sp.s, sp.e)) + '</span>';
        pos = sp.e;
      } else {
        out += '<span class="tok-' + sp.type + '">';
        stack.push(sp);
      }
    });
    closeUntil(Infinity);
    if (pos < line.length) out += esc(line.slice(pos));
    return out;
  }

  /** Подсветка всего текста. Возвращает массив {cls, html} по строкам.
   *  opts.exists(target) → есть ли такая заметка. */
  function highlightLines(text, opts) {
    const lines = text.split('\n');
    const out = [];
    let fence = null;
    const py = { tq: null };
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const line = raw.replace(/\r$/, '');
      const cr = raw.length !== line.length ? '\r' : '';
      const m = FENCE_RE.exec(line);
      if (fence) {
        if (m && m[1][0] === fence.ch && m[1].length >= fence.len && m[2].trim() === '') {
          fence = null;
          out.push({ cls: 'ln-fence', html: esc(raw) });
        } else if (Core.isPythonLang(fence.lang)) {
          out.push({ cls: 'ln-code', html: highlightPythonLine(line, py) + esc(cr) });
        } else {
          out.push({ cls: 'ln-code', html: esc(raw) });
        }
        continue;
      }
      if (m && !(m[1][0] === '`' && m[2].indexOf('`') !== -1)) {
        fence = { ch: m[1][0], len: m[1].length, lang: m[2].trim().split(/\s+/)[0].toLowerCase() };
        py.tq = null;
        out.push({ cls: 'ln-fence', html: esc(raw) });
        continue;
      }
      let cls = '';
      let body = line;
      let prefixHtml = '';
      const h = /^( {0,3})(#{1,6})(\s+.*|)$/.exec(line);
      if (h && (h[3] === '' || /^\s/.test(h[3]))) cls = 'ln-h ln-h' + h[2].length;
      else if (/^\s*>/.test(line)) cls = 'ln-quote';
      else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) cls = 'ln-hr';
      if (!cls) {
        const l = /^(\s*)([-*+]|\d+[.)])(\s+)(\[[ xX]\]\s)?/.exec(line);
        if (l) {
          prefixHtml = esc(l[1]) + '<span class="tok-list">' + esc(l[2]) + '</span>' + esc(l[3]) +
            (l[4] ? '<span class="tok-task">' + esc(l[4]) + '</span>' : '');
          body = line.slice(l[0].length);
        }
      }
      out.push({ cls: cls, html: prefixHtml + highlightInline(body, opts) + esc(cr) });
    }
    return out;
  }

  /* ---------------- Рендер просмотра ---------------- */

  function wikiAttr(s) { return esc(s); }

  function renderInline(text, opts) {
    const spans = findSpans(text);
    const top = [];
    let end = -1;
    spans.forEach(function (sp) { if (sp.s >= end) { top.push(sp); end = sp.e; } });
    let pos = 0;
    let out = '';
    top.forEach(function (sp) {
      if (sp.s > pos) out += esc(text.slice(pos, sp.s));
      pos = sp.e;
      switch (sp.type) {
        case 'code': out += '<code>' + esc(text.slice(sp.cs, sp.ce).replace(/^ (.*) $/, '$1')) + '</code>'; break;
        case 'wikilink': {
          const info = wikiInfo(sp);
          const shown = info.label || (info.target ? info.target.slice(info.target.lastIndexOf('/') + 1) : info.anchor || '');
          if (!info.target) { out += '<span class="wikilink wl-self">' + esc(shown) + '</span>'; break; }
          const exists = !opts || !opts.exists || opts.exists(info.target);
          out += '<a class="wikilink' + (exists ? '' : ' missing') + '" data-target="' + wikiAttr(info.target) +
            '" data-anchor="' + wikiAttr(info.anchor || '') + '" title="' + wikiAttr(exists ? info.target : 'Заметки нет — нажмите, чтобы создать') + '">' +
            esc(shown) + (exists ? '' : '') + '</a>';
          break;
        }
        case 'mdlink':
          if (Core.isAllowedExternalUrl(sp.url)) {
            out += '<a class="ext" data-href="' + esc(sp.url) + '" title="' + esc(sp.url) + '">' + esc(sp.text) + '</a>';
          } else {
            out += '<span class="ext blocked" title="Внешние ссылки открываются только на github.com">' + esc(sp.text) + '</span>';
          }
          break;
        case 'tag': out += '<a class="tag" data-tag="' + esc(sp.tag.toLowerCase()) + '">#' + esc(sp.tag) + '</a>'; break;
        case 'bold': out += '<strong>' + renderInline(text.slice(sp.cs, sp.ce), opts) + '</strong>'; break;
        case 'strike': out += '<del>' + renderInline(text.slice(sp.cs, sp.ce), opts) + '</del>'; break;
        default: out += '<em>' + renderInline(text.slice(sp.cs, sp.ce), opts) + '</em>';
      }
    });
    if (pos < text.length) out += esc(text.slice(pos));
    return out;
  }

  const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

  function isBlockStart(line) {
    return FENCE_RE.test(line) || /^ {0,3}#{1,6}(\s|$)/.test(line) || /^\s*>/.test(line) ||
      LIST_RE.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
  }

  function splitRow(row) {
    let r = row.trim();
    if (r[0] === '|') r = r.slice(1);
    if (r[r.length - 1] === '|' && r[r.length - 2] !== '\\') r = r.slice(0, -1);
    return r.split(/(?<!\\)\|/).map(function (c) { return c.replace(/\\\|/g, '|').trim(); });
  }

  function renderList(items, opts) {
    // items: [{indent, ordered, text, line}] → вложенные списки по отступам
    let html = '';
    const stack = []; // {indent, ordered}
    items.forEach(function (it) {
      while (stack.length && it.indent < stack[stack.length - 1].indent) {
        html += '</li></' + (stack.pop().ordered ? 'ol' : 'ul') + '>';
      }
      const top = stack[stack.length - 1];
      if (!top || it.indent > top.indent) {
        html += '<' + (it.ordered ? 'ol' : 'ul') + '>';
        stack.push({ indent: it.indent, ordered: it.ordered });
      } else {
        html += '</li>';
      }
      const task = /^\[([ xX])\]\s+(.*)$/.exec(it.text);
      if (task) {
        const done = task[1] !== ' ';
        html += '<li class="task' + (done ? ' done' : '') + '"><input type="checkbox" data-line="' + it.line + '"' + (done ? ' checked' : '') + '> ' + renderInline(task[2], opts);
      } else {
        html += '<li>' + renderInline(it.text, opts);
      }
    });
    while (stack.length) html += '</li></' + (stack.pop().ordered ? 'ol' : 'ul') + '>';
    return html;
  }

  /** Markdown → HTML. Python-блоки получают контейнер .code-block[data-block] и пустой .run-slot,
   *  в который интерфейс вставит кнопку запуска и вывод. */
  function renderMarkdown(text, opts) {
    opts = opts || {};
    const lines = text.split('\n').map(function (l) { return l.replace(/\r$/, ''); });
    let pyIndex = 0;

    function blocks(ls, base) {
      let html = '';
      let i = 0;
      while (i < ls.length) {
        const line = ls[i];
        if (/^\s*$/.test(line)) { i++; continue; }

        let m = FENCE_RE.exec(line);
        if (m && !(m[1][0] === '`' && m[2].indexOf('`') !== -1)) {
          const ch = m[1][0], len = m[1].length;
          const lang = m[2].trim().split(/\s+/)[0].toLowerCase();
          const body = [];
          let j = i + 1;
          let closed = false;
          for (; j < ls.length; j++) {
            const c = FENCE_RE.exec(ls[j]);
            if (c && c[1][0] === ch && c[1].length >= len && c[2].trim() === '') { closed = true; break; }
            body.push(ls[j]);
          }
          const isPy = Core.isPythonLang(lang);
          let inner;
          if (isPy) {
            const st = { tq: null };
            inner = body.map(function (b) { return highlightPythonLine(b, st); }).join('\n');
          } else {
            inner = esc(body.join('\n'));
          }
          if (isPy && closed) {
            const idx = pyIndex++;
            html += '<div class="code-block" data-lang="python" data-block="' + idx + '"><div class="code-head"><span class="code-lang">python</span><span class="run-slot" data-block="' + idx + '"></span></div><pre><code>' + inner + '</code></pre><div class="out-slot" data-block="' + idx + '"></div></div>';
          } else {
            html += '<div class="code-block"><div class="code-head"><span class="code-lang">' + esc(lang || 'текст') + '</span></div><pre><code>' + inner + '</code></pre></div>';
          }
          i = closed ? j + 1 : ls.length;
          continue;
        }

        m = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
        if (m || /^ {0,3}#{1,6}\s*$/.test(line)) {
          const n = m ? m[1].length : line.trim().length;
          html += '<h' + n + '>' + renderInline(m ? m[2] : '', opts) + '</h' + n + '>';
          i++; continue;
        }

        if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { html += '<hr>'; i++; continue; }

        if (/^\s*>/.test(line)) {
          const q = [];
          while (i < ls.length && /^\s*>/.test(ls[i])) { q.push(ls[i].replace(/^\s*> ?/, '')); i++; }
          html += '<blockquote>' + blocks(q, base + i - q.length) + '</blockquote>';
          continue;
        }

        if (LIST_RE.test(line)) {
          const items = [];
          while (i < ls.length) {
            const l = LIST_RE.exec(ls[i]);
            if (l) {
              items.push({ indent: l[1].replace(/\t/g, '    ').length, ordered: /\d/.test(l[2]), text: l[3], line: base + i });
              i++;
            } else if (/^\s+\S/.test(ls[i]) && items.length && !isBlockStart(ls[i])) {
              items[items.length - 1].text += ' ' + ls[i].trim();
              i++;
            } else break;
          }
          html += renderList(items, opts);
          continue;
        }

        if (line.indexOf('|') !== -1 && i + 1 < ls.length && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(ls[i + 1]) && ls[i + 1].indexOf('-') !== -1) {
          const head = splitRow(line);
          const aligns = splitRow(ls[i + 1]).map(function (c) { return /^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''; });
          let t = '<div class="table-wrap"><table><thead><tr>' + head.map(function (c, k) {
            return '<th' + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : '') + '>' + renderInline(c, opts) + '</th>';
          }).join('') + '</tr></thead><tbody>';
          i += 2;
          while (i < ls.length && ls[i].indexOf('|') !== -1 && !/^\s*$/.test(ls[i])) {
            t += '<tr>' + splitRow(ls[i]).map(function (c, k) {
              return '<td' + (aligns[k] ? ' style="text-align:' + aligns[k] + '"' : '') + '>' + renderInline(c, opts) + '</td>';
            }).join('') + '</tr>';
            i++;
          }
          html += t + '</tbody></table></div>';
          continue;
        }

        const para = [line];
        i++;
        while (i < ls.length && !/^\s*$/.test(ls[i]) && !isBlockStart(ls[i])) { para.push(ls[i]); i++; }
        html += '<p>' + para.map(function (p) { return renderInline(p, opts); }).join('<br>') + '</p>';
      }
      return html;
    }

    return blocks(lines, 0);
  }

  return {
    highlightLines: highlightLines,
    highlightInline: highlightInline,
    highlightPythonLine: highlightPythonLine,
    renderMarkdown: renderMarkdown,
    renderInline: renderInline,
    findSpans: findSpans
  };
});
