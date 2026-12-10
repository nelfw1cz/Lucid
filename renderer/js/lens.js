/* lens.js — WebGL-линза для темы Liquid glass.
 *
 * Фон (мягкие цветные «пятна») рисуется шейдером, а не картинкой, поэтому линза знает, что находится за
 * панелью, и может честно его преломлять. Для каждой панели ([data-glass]) шейдер считает расстояние до
 * скруглённого края: у края фон смещается вдоль нормали (преломление), каналы R/G/B смещаются по-разному
 * (цветная кайма), по краю идёт блик, обращённый к курсору, и мягкое свечение под курсором.
 * Содержимое панелей — обычный DOM поверх канваса.
 *
 * Если WebGL недоступен, линза выключена или контекст потерян, остаётся обычное CSS-стекло. */
(function () {
  'use strict';
  const GN = window.GN;
  const Core = window.GlassCore;

  const MAXP = 12;

  const VERT = 'attribute vec2 aPos; void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }';

  const FRAG = [
    '#ifdef GL_FRAGMENT_PRECISION_HIGH',
    'precision highp float;',
    '#else',
    'precision mediump float;',
    '#endif',
    '#define MAXP ' + MAXP,
    'uniform vec2 uRes; uniform float uDpr; uniform float uTime; uniform vec2 uMouse;',
    'uniform float uAnimate; uniform float uTransparent; uniform float uCount;',
    'uniform vec4 uRect[MAXP]; uniform float uRadius[MAXP];',
    'uniform vec3 uBg; uniform vec3 uBlob1; uniform vec3 uBlob2; uniform vec3 uBlob3;',
    'uniform vec3 uTint; uniform float uTintA; uniform float uBlur; uniform vec3 uHi;',
    'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }',
    // фон: три мягких цветных пятна, медленно плывут
    'vec3 background(vec2 p){',
    '  float asp = uRes.x / uRes.y;',
    '  vec2 q = vec2(p.x / uRes.y, p.y / uRes.y);',
    '  float t = uTime * 0.07 * uAnimate;',
    '  vec2 c1 = vec2(0.22 * asp + 0.16 * sin(t * 1.3), 0.30 + 0.18 * cos(t * 1.1));',
    '  vec2 c2 = vec2(0.82 * asp + 0.18 * cos(t * 0.9), 0.28 + 0.20 * sin(t * 1.2));',
    '  vec2 c3 = vec2(0.52 * asp + 0.22 * sin(t * 0.7 + 1.0), 0.92 + 0.12 * cos(t * 1.4));',
    '  float w1 = exp(-dot(q - c1, q - c1) * 2.6);',
    '  float w2 = exp(-dot(q - c2, q - c2) * 2.8);',
    '  float w3 = exp(-dot(q - c3, q - c3) * 3.0);',
    '  return uBg + uBlob1 * w1 * 0.95 + uBlob2 * w2 * 0.85 + uBlob3 * w3 * 0.85;',
    '}',
    'vec3 bgBlur(vec2 p, float r){',
    '  vec3 c = background(p);',
    '  c += background(p + vec2(r, 0.0)); c += background(p - vec2(r, 0.0));',
    '  c += background(p + vec2(0.0, r)); c += background(p - vec2(0.0, r));',
    '  return c * 0.2;',
    '}',
    'float sdRR(vec2 p, vec4 r, float rad){',
    '  vec2 hs = r.zw * 0.5; vec2 c = r.xy + hs;',
    '  vec2 q = abs(p - c) - hs + vec2(rad);',
    '  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;',
    '}',
    'void main(){',
    '  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);',
    '  float dpr = uDpr;',
    '  float best = 1.0e9; vec4 br = vec4(0.0); float brad = 0.0;',
    '  for (int i = 0; i < MAXP; i++) {',
    '    if (float(i) >= uCount) break;',
    '    float d = sdRR(p, uRect[i], uRadius[i]);',
    '    if (d < best) { best = d; br = uRect[i]; brad = uRadius[i]; }',
    '  }',
    // снаружи панелей: фон и мягкая тень у края
    '  float sh = 0.0;',
    '  if (uCount > 0.5) sh = exp(-max(best, 0.0) / (20.0 * dpr)) * 0.42;',
    '  vec3 outside = vec3(0.0); float outA = 0.0;',
    '  if (uTransparent < 0.5) { outside = background(p) * (1.0 - sh); outA = 1.0; }',
    '  else { outA = sh * 0.5; }',
    '  if (uCount < 0.5 || best > 2.0) {',
    '    vec3 o = outside + (hash(p) - 0.5) / 255.0 * outA;',
    '    gl_FragColor = vec4(o, outA); return;',
    '  }',
    // нормаль к краю и глубина от края
    '  vec2 e1 = vec2(1.0, 0.0); vec2 e2 = vec2(0.0, 1.0);',
    '  vec2 g = vec2(sdRR(p + e1, br, brad) - sdRR(p - e1, br, brad), sdRR(p + e2, br, brad) - sdRR(p - e2, br, brad));',
    '  vec2 n = g / max(length(g), 1.0e-4);',
    '  float depth = max(-best, 0.0);',
    '  float B = 28.0 * dpr;',
    '  float t = clamp(depth / B, 0.0, 1.0);',
    '  float prof = pow(1.0 - t, 2.0);',
    '  float disp = prof * 1.15 * B;',
    // источник света — курсор
    '  vec2 center = br.xy + br.zw * 0.5;',
    '  vec2 toM = uMouse - center; float lm = length(toM);',
    '  vec2 L = lm > 1.0 ? toM / lm : vec2(-0.6, -0.8);',
    '  float rim = smoothstep(B * 0.6, 0.0, depth);',
    '  float facing = max(dot(n, L), 0.0);',
    '  float spec = pow(facing, 3.0) * rim;',
    '  float back = pow(max(dot(n, -L), 0.0), 5.0) * rim * 0.35;',
    '  float line = 1.0 - smoothstep(0.0, 1.5 * dpr, depth);',
    '  float ang = atan(n.y, n.x);',
    '  vec3 fringe = 0.5 + 0.5 * cos(6.28318 * (vec3(0.0, 0.33, 0.67) + ang / 6.28318 + uTime * 0.02 * uAnimate));',
    '  vec3 hi = uHi * (spec * 0.55 + back * 0.30 + line * 0.22) + fringe * rim * 0.11 * (0.4 + 0.6 * facing);',
    '  vec2 dm = p - uMouse;',
    '  hi += uHi * exp(-dot(dm, dm) / (2.0 * pow(160.0 * dpr, 2.0))) * 0.06;',
    '  float inside = 1.0 - smoothstep(-0.8, 0.8, best);',
    '  if (uTransparent < 0.5) {',
    // преломление: цвет берётся из точки за краем, каналы смещены по-разному
    '    vec3 col;',
    '    col.r = bgBlur(p + n * disp * 1.10, uBlur).r;',
    '    col.g = bgBlur(p + n * disp, uBlur).g;',
    '    col.b = bgBlur(p + n * disp * 0.90, uBlur).b;',
    '    col = mix(col, uTint, uTintA * (0.70 + 0.30 * t));',
    '    col += hi + (hash(p) - 0.5) / 255.0;',
    '    gl_FragColor = vec4(mix(outside, col, inside), 1.0);',
    '  } else {',
    // окно с системным размытием: фон рисует ОС, мы добавляем только оттенок, кайму и блики
    '    float a0 = uTintA * 0.7;',
    '    float aHi = clamp(max(max(hi.r, hi.g), hi.b), 0.0, 1.0);',
    '    vec4 inC = vec4(uTint * a0 + hi, clamp(a0 + aHi, 0.0, 1.0));',
    '    vec4 outC = vec4(0.0, 0.0, 0.0, outA);',
    '    gl_FragColor = mix(outC, inC, inside);',
    '  }',
    '}'
  ].join('\n');

  const st = {
    canvas: null, gl: null, prog: null, loc: {}, supported: null,
    active: false, raf: 0, settleUntil: 0,
    mouse: { x: 0, y: 0, tx: 0, ty: 0, init: false },
    colors: null, lastError: null, started: false
  };

  function isSupported() {
    if (st.supported !== null) return st.supported;
    try {
      const c = document.createElement('canvas');
      st.supported = !!(c.getContext('webgl') || c.getContext('experimental-webgl'));
    } catch (e) { st.supported = false; }
    return st.supported;
  }

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error('Шейдер не скомпилировался: ' + log);
    }
    return sh;
  }

  function setup() {
    const canvas = document.getElementById('lens');
    if (!canvas) throw new Error('нет #lens');
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power', preserveDrawingBuffer: false }) ||
      canvas.getContext('experimental-webgl');
    if (!gl) throw new Error('WebGL недоступен');
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Программа не собралась: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(a);
    gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    const names = ['uRes', 'uDpr', 'uTime', 'uMouse', 'uAnimate', 'uTransparent', 'uCount', 'uRect', 'uRadius', 'uBg', 'uBlob1', 'uBlob2', 'uBlob3', 'uTint', 'uTintA', 'uBlur', 'uHi'];
    const loc = {};
    names.forEach(function (n) { loc[n] = gl.getUniformLocation(prog, n); });
    st.canvas = canvas; st.gl = gl; st.prog = prog; st.loc = loc;
    canvas.addEventListener('webglcontextlost', function (e) {
      e.preventDefault();
      st.lastError = 'контекст WebGL потерян';
      st.supported = false;
      st.gl = null;
      setActive(false);
      if (GN.themes) GN.themes.applySettings();
    });
  }

  function cssColor(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return Core.parseColor(v) || fallback;
  }

  function readColors() {
    st.colors = {
      bg: cssColor('--bg', [0.03, 0.04, 0.09, 1]),
      b1: cssColor('--blob-1', [0.2, 0.3, 1, 1]),
      b2: cssColor('--blob-2', [0.7, 0.25, 1, 1]),
      b3: cssColor('--blob-3', [0, 0.8, 0.75, 1]),
      tint: cssColor('--panel-rgb', [0.06, 0.09, 0.18, 1]),
      hi: cssColor('--glass-hi', [1, 1, 1, 1])
    };
  }

  function collectPanels(dpr) {
    const rects = new Float32Array(MAXP * 4);
    const radii = new Float32Array(MAXP);
    let n = 0;
    const els = document.querySelectorAll('[data-glass]');
    for (let i = 0; i < els.length && n < MAXP; i++) {
      const el = els[i];
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      if (parseFloat(cs.opacity) < 0.05) continue;
      rects[n * 4] = r.left * dpr; rects[n * 4 + 1] = r.top * dpr;
      rects[n * 4 + 2] = r.width * dpr; rects[n * 4 + 3] = r.height * dpr;
      radii[n] = Math.min((parseFloat(cs.borderTopLeftRadius) || 0) * dpr, Math.min(r.width, r.height) * dpr / 2);
      n++;
    }
    return { rects: rects, radii: radii, count: n };
  }

  function frame(now) {
    st.raf = 0;
    if (!st.active || !st.gl) return;
    const gl = st.gl, c = st.canvas, L = st.loc;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const hgt = Math.max(1, Math.round(window.innerHeight * dpr));
    if (c.width !== w || c.height !== hgt) { c.width = w; c.height = hgt; }
    gl.viewport(0, 0, w, hgt);
    if (!st.colors) readColors();

    const motion = GN.util.motionOn();
    const m = st.mouse;
    if (!m.init) { m.x = m.tx = window.innerWidth * 0.3; m.y = m.ty = window.innerHeight * 0.2; m.init = true; }
    let moving = false;
    if (motion) {
      m.x += (m.tx - m.x) * 0.16; m.y += (m.ty - m.y) * 0.16;
      moving = Math.abs(m.tx - m.x) > 0.4 || Math.abs(m.ty - m.y) > 0.4;
    } else { m.x = m.tx; m.y = m.ty; }

    const settings = GN.state.settings;
    const P = collectPanels(dpr);
    const col = st.colors;
    gl.uniform2f(L.uRes, w, hgt);
    gl.uniform1f(L.uDpr, dpr);
    gl.uniform1f(L.uTime, now / 1000);
    gl.uniform2f(L.uMouse, m.x * dpr, m.y * dpr);
    gl.uniform1f(L.uAnimate, motion ? 1 : 0);
    gl.uniform1f(L.uTransparent, GN.state.env.transparentApplied ? 1 : 0);
    gl.uniform1f(L.uCount, P.count);
    gl.uniform4fv(L.uRect, P.rects);
    gl.uniform1fv(L.uRadius, P.radii);
    gl.uniform3f(L.uBg, col.bg[0], col.bg[1], col.bg[2]);
    gl.uniform3f(L.uBlob1, col.b1[0], col.b1[1], col.b1[2]);
    gl.uniform3f(L.uBlob2, col.b2[0], col.b2[1], col.b2[2]);
    gl.uniform3f(L.uBlob3, col.b3[0], col.b3[1], col.b3[2]);
    gl.uniform3f(L.uTint, col.tint[0], col.tint[1], col.tint[2]);
    gl.uniform1f(L.uTintA, Math.min(1, Math.max(0, settings.panelOpacity)));
    gl.uniform1f(L.uBlur, Math.max(2, settings.blur * 0.5) * dpr);
    gl.uniform3f(L.uHi, col.hi[0], col.hi[1], col.hi[2]);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const keep = (motion && !document.hidden) || moving || performance.now() < st.settleUntil;
    if (keep) st.raf = requestAnimationFrame(frame);
  }

  /** Просит перерисовать. settle — сколько миллисекунд следить за панелями (во время анимации раскладки). */
  function invalidate(settle) {
    if (settle) st.settleUntil = Math.max(st.settleUntil, performance.now() + settle);
    if (st.active && !st.raf) st.raf = requestAnimationFrame(frame);
  }

  function onPointer(e) {
    st.mouse.tx = e.clientX; st.mouse.ty = e.clientY;
    invalidate();
  }

  function setActive(on) {
    on = !!on && isSupported();
    const html = document.documentElement;
    if (on && !st.gl) {
      try { setup(); } catch (e) {
        console.warn('[lens]', e.message);
        st.lastError = e.message; st.supported = false; on = false;
      }
    }
    if (on === st.active) { if (on) { readColors(); invalidate(); } return; }
    st.active = on;
    html.classList.toggle('lens-on', on);
    if (on) {
      readColors();
      if (!st.started) {
        st.started = true;
        window.addEventListener('pointermove', onPointer, { passive: true });
        window.addEventListener('resize', function () { invalidate(300); });
        document.addEventListener('visibilitychange', function () { invalidate(); });
        if (window.ResizeObserver) new ResizeObserver(function () { invalidate(400); }).observe(document.body);
      }
      invalidate(600);
    } else if (st.raf) { cancelAnimationFrame(st.raf); st.raf = 0; }
  }

  // смена темы меняет цвета фона — перечитать
  GN.bus.on('theme:changed', function () { st.colors = null; invalidate(100); });

  GN.lens = {
    isSupported: isSupported, setActive: setActive, invalidate: invalidate,
    isActive: function () { return st.active; },
    lastError: function () { return st.lastError; },
    refreshColors: function () { st.colors = null; invalidate(100); }
  };
})();
