/* Cassie's board — she draws the thing she's explaining.
 *
 * When an answer would land better as a picture (a graph, a shape with its
 * area/perimeter, a step-by-step working), Cassie includes a fenced
 * ```cassie-board``` block holding a small JSON spec. app.js pulls that block
 * out of her reply and hands the spec here; we render an interactive board
 * inside the chat bubble, right where she's talking.
 *
 * Everything is drawn in plain <canvas>/<svg> — no libraries, no network — so
 * it works offline and identically on phone, tablet and desktop.
 *
 * The extension keeps an identical copy at extension/board.js — keep the two
 * files the same.
 */
(function () {
  'use strict';

  // ---------- a small, SAFE math evaluator (no eval / no Function) ----------
  // Supports: numbers, x, + - * / ^, unary minus, parentheses, and the
  // functions sin cos tan sqrt abs exp ln log, plus constants pi and e.
  const FUNCS = {
    sin: Math.sin, cos: Math.cos, tan: Math.tan, sqrt: Math.sqrt,
    abs: Math.abs, exp: Math.exp, ln: Math.log, log: (v) => Math.log10(v),
  };
  const CONSTS = { pi: Math.PI, e: Math.E };

  // Accept the many ways an equation gets written: "y = 2x² − 5x + 6", "f(x)=x**2",
  // LaTeX like "x^{2}" or "\\frac{1}{2}x", "×", "÷", "|x|" …  → "2*x^2-5*x+6"
  function normalize(src) {
    let s = String(src || '').trim();
    s = s.replace(/^\s*(?:y|f\s*\(\s*x\s*\)|g\s*\(\s*x\s*\))\s*=\s*/i, '');
    s = s.replace(/\$/g, '').replace(/\\left|\\right/g, '').replace(/\\cdot|\\times|×|·|∙/g, '*').replace(/÷/g, '/')
      .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))').replace(/\\sqrt\s*\{([^{}]*)\}/g, 'sqrt($1)')
      .replace(/\\(sin|cos|tan|ln|log|exp|pi)/g, '$1').replace(/π/g, 'pi').replace(/√\s*\(/g, 'sqrt(').replace(/√\s*([a-z0-9.]+)/gi, 'sqrt($1)')
      .replace(/[−–—]/g, '-').replace(/\*\*/g, '^').replace(/[{[]/g, '(').replace(/[}\]]/g, ')')
      .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => '^' + m.split('').map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join(''))
      .replace(/\|([^|]+)\|/g, 'abs($1)');
    s = s.split(/[,;]|\bfor\b|\bwhere\b/i)[0]; // drop trailing ", for x > 0" etc.
    return s;
  }
  // split an unknown run of letters into known pieces: "xsin" → x, sin; "xx" → x, x
  function splitName(name) {
    const out = []; let i = 0;
    const known = ['sqrt', 'sin', 'cos', 'tan', 'abs', 'exp', 'ln', 'log', 'pi', 'x', 'e'];
    while (i < name.length) {
      const k = known.find((w) => name.startsWith(w, i));
      if (!k) return null;
      out.push(k); i += k.length;
    }
    return out;
  }

  function tokenize(src) {
    // insert explicit * for "5x", "2(", ")(" and "x(" so authors can be loose
    let s = normalize(src).toLowerCase().replace(/\s+/g, '');
    s = s.replace(/(\d)(x|\(|sin|cos|tan|sqrt|abs|exp|ln|log|pi|e\b)/g, '$1*$2').replace(/(x|\))(\()/g, '$1*$2').replace(/\)(\d|x|[a-z])/g, ')*$1');
    const out = [];
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/[0-9.]/.test(c)) {
        let j = i + 1;
        while (j < s.length && /[0-9.]/.test(s[j])) j++;
        out.push({ t: 'num', v: parseFloat(s.slice(i, j)) });
        i = j;
      } else if (/[a-z]/.test(c)) {
        let j = i + 1;
        while (j < s.length && /[a-z0-9]/.test(s[j])) j++;
        const name = s.slice(i, j);
        const pieces = (name === 'x' || CONSTS[name] !== undefined || FUNCS[name]) ? [name] : splitName(name.replace(/\d+$/, ''));
        if (!pieces) throw new Error('unknown ' + name);
        pieces.forEach((p, k) => {
          if (k > 0) out.push({ t: 'op', v: '*' });
          if (p === 'x') out.push({ t: 'x' });
          else if (CONSTS[p] !== undefined) out.push({ t: 'num', v: CONSTS[p] });
          else out.push({ t: 'func', v: p });
        });
        i = j;
      } else if ('+-*/^()'.includes(c)) {
        out.push({ t: 'op', v: c });
        i++;
      } else { throw new Error('bad char ' + c); }
    }
    return out;
  }

  const PREC = { '+': 1, '-': 1, '*': 2, '/': 2, '^': 4 };
  function toRPN(tokens) {
    const out = [], ops = [];
    let prev = null;
    for (const tk of tokens) {
      if (tk.t === 'num' || tk.t === 'x') { out.push(tk); }
      else if (tk.t === 'func') { ops.push(tk); }
      else if (tk.t === 'op') {
        if (tk.v === '(') { ops.push(tk); }
        else if (tk.v === ')') {
          while (ops.length && ops[ops.length - 1].v !== '(') out.push(ops.pop());
          ops.pop(); // '('
          if (ops.length && ops[ops.length - 1].t === 'func') out.push(ops.pop());
        } else {
          // unary minus: a '-' at the start or after another operator/'('
          const unary = tk.v === '-' && (!prev || (prev.t === 'op' && prev.v !== ')'));
          if (unary) { out.push({ t: 'num', v: 0 }); }
          const p = PREC[tk.v];
          while (ops.length && ops[ops.length - 1].t === 'op' && ops[ops.length - 1].v !== '('
                 && PREC[ops[ops.length - 1].v] >= p && tk.v !== '^') out.push(ops.pop());
          ops.push(tk);
        }
      }
      prev = tk;
    }
    while (ops.length) out.push(ops.pop());
    return out;
  }

  // compile "x^2 - 5*x + 6" -> function(x) once, evaluate many times
  function compile(expr) {
    const rpn = toRPN(tokenize(expr));
    return function (x) {
      const st = [];
      for (const tk of rpn) {
        if (tk.t === 'num') st.push(tk.v);
        else if (tk.t === 'x') st.push(x);
        else if (tk.t === 'func') st.push(FUNCS[tk.v](st.pop()));
        else {
          const b = st.pop(), a = st.pop();
          st.push(tk.v === '+' ? a + b : tk.v === '-' ? a - b : tk.v === '*' ? a * b
                : tk.v === '/' ? a / b : Math.pow(a, b));
        }
      }
      return st.pop();
    };
  }

  // ---------- helpers ----------
  const NS = 'http://www.w3.org/2000/svg';
  // Optional colour overrides (the extension has no page CSS variables to read).
  let THEME = null;
  let SIZE = 0; // logical drawing width when the host asks for one (extension popup)
  function css(name, fallback) {
    if (THEME && THEME[name]) return THEME[name];
    try { const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim(); return v || fallback; }
    catch (e) { return fallback; }
  }
  function el(tag, cls) { const e = document.createElement(tag); if (cls) e.className = cls; return e; }
  function svgEl(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }
  function fmt(n) { const r = Math.round(n * 100) / 100; return Object.is(r, -0) ? 0 : r; }
  // light inline math: x^2 -> x², *  -> ·  (keep it readable, not a full engine)
  function pretty(s) {
    return String(s)
      .replace(/\^2/g, '²').replace(/\^3/g, '³')
      .replace(/\^(\d+)/g, (m, d) => d.split('').map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c]).join(''))
      .replace(/\*/g, '·').replace(/\bpi\b/gi, 'π').replace(/sqrt/gi, '√');
  }

  // ---------- renderer: step-by-step working ----------
  function renderSteps(board, spec) {
    if (spec.title) { const h = el('p', 'cb-title'); h.textContent = pretty(spec.title); board.appendChild(h); }
    const ol = el('ol', 'cb-steps');
    const items = (spec.steps || []).map((s) => {
      const li = el('li'); li.innerHTML = ''; li.textContent = pretty(s); ol.appendChild(li); return li;
    });
    board.appendChild(ol);
    // reveal one at a time, keeping the newest "active" (Cassie pointing)
    let k = 0;
    function step() {
      items.forEach((li, idx) => {
        li.classList.toggle('show', idx <= k);
        li.classList.toggle('active', idx === k);
        li.classList.toggle('done', idx < k);
      });
      k++;
      if (k < items.length) setTimeout(step, 850);
      else setTimeout(() => items.forEach((li) => li.classList.remove('active')), 900);
    }
    if (items.length) step();
  }

  // ---------- renderer: function graph ----------
  function renderGraph(board, spec) {
    if (spec.title) { const h = el('p', 'cb-title'); h.textContent = pretty(spec.title); board.appendChild(h); }
    const wrap = el('div', 'cb-canvas-wrap');
    // Draw at the size it will be shown (crisp text in a small popup too).
    const LW = SIZE || 640, LH = Math.round(LW * (SIZE ? 0.68 : 380 / 640));
    const dpr = SIZE ? Math.min(3, Math.max(1, window.devicePixelRatio || 1) * 1.5) : 1;
    const canvas = el('canvas'); canvas.width = Math.round(LW * dpr); canvas.height = Math.round(LH * dpr);
    wrap.appendChild(canvas); board.appendChild(wrap);

    let f;
    try { f = compile(spec.fn); } catch (e) { const p = el('p', 'cb-note'); p.textContent = 'y = ' + pretty(spec.fn || ''); board.appendChild(p); return; }
    const [xmin, xmax] = spec.xrange && spec.xrange.length === 2 ? spec.xrange : autoRange(spec.fn);

    // sample; auto-fit y unless given
    const pts = [];
    for (let t = xmin; t <= xmax; t += (xmax - xmin) / 400) pts.push([t, f(t)]);
    let ymin, ymax;
    if (spec.yrange && spec.yrange.length === 2) { [ymin, ymax] = spec.yrange; }
    else {
      const ys = pts.map((p) => p[1]).filter((y) => isFinite(y)).sort((a, b) => a - b);
      const lo = ys[Math.floor(ys.length * 0.02)], hi = ys[Math.floor(ys.length * 0.98)];
      ymin = Math.min(lo, 0); ymax = Math.max(hi, 0);
      if (ymax - ymin < 1) { ymax += 1; ymin -= 1; }
      const padY = (ymax - ymin) * 0.12; ymin -= padY; ymax += padY;
    }

    const x = canvas.getContext('2d');
    x.scale(dpr, dpr);
    const W = LW, H = LH, pad = SIZE ? 26 : 34;
    const PX = (v) => pad + (v - xmin) / (xmax - xmin) * (W - 2 * pad);
    const PY = (v) => H - pad - (v - ymin) / (ymax - ymin) * (H - 2 * pad);
    const pink = css('--cb-accent', '#2a2a2d'); // monochrome board ink
    const surface = css('--surface', '#ffffff');
    const grid = css('--border', '#e5e2dc');
    const muted = css('--muted', '#6d6d72');
    const text = css('--text', '#1b1b1d');

    x.fillStyle = surface; x.fillRect(0, 0, W, H);
    x.strokeStyle = grid; x.lineWidth = 1;
    const xStep = niceStep(xmax - xmin), yStep = niceStep(ymax - ymin);
    for (let g = Math.ceil(xmin / xStep) * xStep; g <= xmax; g += xStep) { x.beginPath(); x.moveTo(PX(g), PY(ymin)); x.lineTo(PX(g), PY(ymax)); x.stroke(); }
    for (let g = Math.ceil(ymin / yStep) * yStep; g <= ymax; g += yStep) { x.beginPath(); x.moveTo(PX(xmin), PY(g)); x.lineTo(PX(xmax), PY(g)); x.stroke(); }

    // area-under-curve fill (calculus)
    if (spec.fill && spec.fill.length === 2) {
      const [a, bb] = spec.fill;
      x.fillStyle = 'rgba(128,128,128,.22)'; // neutral area fill (works on light & dark)
      x.beginPath(); x.moveTo(PX(a), PY(0));
      for (let t = a; t <= bb; t += (bb - a) / 120) x.lineTo(PX(t), PY(f(t)));
      x.lineTo(PX(bb), PY(0)); x.closePath(); x.fill();
    }

    // axes
    x.strokeStyle = muted; x.lineWidth = 1.4;
    if (ymin <= 0 && ymax >= 0) { x.beginPath(); x.moveTo(PX(xmin), PY(0)); x.lineTo(PX(xmax), PY(0)); x.stroke(); }
    if (xmin <= 0 && xmax >= 0) { x.beginPath(); x.moveTo(PX(0), PY(ymin)); x.lineTo(PX(0), PY(ymax)); x.stroke(); }
    x.fillStyle = muted; x.font = '11px sans-serif';
    for (let g = Math.ceil(xmin / xStep) * xStep; g <= xmax; g += xStep) { if (Math.abs(g) > 1e-9) x.fillText(fmt(g), PX(g) - 4, PY(0) + 14); }
    const yAxisX = xmin <= 0 && xmax >= 0 ? PX(0) : PX(xmin);
    for (let g = Math.ceil(ymin / yStep) * yStep; g <= ymax; g += yStep) { if (Math.abs(g) > 1e-9) x.fillText(fmt(g), yAxisX + 5, PY(g) + 4); }

    // the curve
    x.strokeStyle = pink; x.lineWidth = 3; x.beginPath();
    let started = false;
    for (const [t, y] of pts) {
      if (!isFinite(y) || PY(y) < -50 || PY(y) > H + 50) { started = false; continue; }
      const px = PX(t), py = PY(y);
      if (!started) { x.moveTo(px, py); started = true; } else x.lineTo(px, py);
    }
    x.stroke();

    // marked points
    (spec.points || []).forEach((pt) => {
      const px = PX(pt.x), py = PY(pt.y);
      x.fillStyle = pink; x.beginPath(); x.arc(px, py, 6, 0, 7); x.fill();
      if (pt.label) {
        // a halo in the paper colour keeps the label readable where the line crosses it
        x.font = 'bold 12px sans-serif'; x.lineJoin = 'round';
        x.strokeStyle = surface; x.lineWidth = 4; x.strokeText(pretty(pt.label), px + 8, py - 8);
        x.fillStyle = text; x.fillText(pretty(pt.label), px + 8, py - 8);
      }
    });
    if (spec.vertex) {
      const px = PX(spec.vertex.x), py = PY(spec.vertex.y);
      x.fillStyle = muted; x.save(); x.translate(px, py); x.rotate(Math.PI / 4); x.fillRect(-5, -5, 10, 10); x.restore();
    }

    if (spec.caption) { const c = el('p', 'cb-note'); c.textContent = pretty(spec.caption); board.appendChild(c); }
  }
  function niceStep(range) {
    const raw = range / 8, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / mag;
    return (n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10) * mag;
  }

  // ---------- renderer: geometry shape with area & perimeter ----------
  function renderShape(board, spec) {
    const kind = (spec.shape || '').toLowerCase();
    const wrap = el('div', 'cb-geo');
    const svg = svgEl('svg', { viewBox: '0 0 260 180', class: 'cb-geo-svg' });
    const pink = css('--cb-accent', '#2a2a2d');
    let area = null, perim = null, areaFormula = '', perimFormula = '';
    function label(x, y, t) { const e = svgEl('text', { x, y, fill: css('--text', '#ecebf5'), 'font-size': 13, 'font-weight': 700, 'text-anchor': 'middle', 'font-family': 'sans-serif' }); e.textContent = t; svg.appendChild(e); }

    if (kind === 'rectangle' || kind === 'square') {
      const w = spec.w != null ? spec.w : spec.side, h = spec.h != null ? spec.h : spec.side;
      svg.appendChild(svgEl('rect', { x: 45, y: 40, width: 170, height: 100, fill: 'rgba(128,128,128,.14)', stroke: pink, 'stroke-width': 3, rx: 4 }));
      label(130, 32, String(w)); label(228, 95, String(h));
      area = w * h; perim = 2 * (w + h); areaFormula = `${w} × ${h}`; perimFormula = `2(${w} + ${h})`;
    } else if (kind === 'triangle') {
      const b = spec.base, ht = spec.height;
      svg.appendChild(svgEl('polygon', { points: '50,140 210,140 90,45', fill: 'rgba(128,128,128,.14)', stroke: pink, 'stroke-width': 3 }));
      svg.appendChild(svgEl('line', { x1: 90, y1: 45, x2: 90, y2: 140, stroke: pink, 'stroke-dasharray': '4 4', 'stroke-width': 1.5 }));
      label(130, 158, 'base ' + b); label(112, 95, 'h ' + ht);
      area = 0.5 * b * ht; areaFormula = `½ × ${b} × ${ht}`;
      if (spec.sides && spec.sides.length === 3) { perim = spec.sides.reduce((a, c) => a + c, 0); perimFormula = spec.sides.join(' + '); }
    } else if (kind === 'circle') {
      const r = spec.r;
      svg.appendChild(svgEl('circle', { cx: 130, cy: 90, r: 60, fill: 'rgba(128,128,128,.14)', stroke: pink, 'stroke-width': 3 }));
      svg.appendChild(svgEl('line', { x1: 130, y1: 90, x2: 190, y2: 90, stroke: pink, 'stroke-width': 2 }));
      label(160, 82, 'r = ' + r);
      area = Math.PI * r * r; perim = 2 * Math.PI * r; areaFormula = `π × ${r}²`; perimFormula = `2 × π × ${r}`;
    } else { const p = el('p', 'cb-note'); p.textContent = 'Shape'; board.appendChild(p); return; }

    wrap.appendChild(svg);
    const out = el('div', 'cb-geo-out');
    if (spec.title) { const t = el('div', 'cb-geo-name'); t.textContent = pretty(spec.title); out.appendChild(t); }
    if (area != null) { const a = el('div'); a.innerHTML = `Area = ${areaFormula} = <b>${fmt(area)}</b>`; out.appendChild(a); }
    if (perim != null) { const pr = el('div'); pr.innerHTML = `Perimeter = ${perimFormula} = <b>${fmt(perim)}</b>`; out.appendChild(pr); }
    wrap.appendChild(out);
    board.appendChild(wrap);
  }

  // ---------- (v382) math notation: a small LaTeX reader that writes MathML ----------
  // Cassie writes each line of working in LaTeX (\frac, \sqrt, ^, \int, \sum, \lim, matrices, cases …); the browser
  // draws MathML itself, so fractions, powers and integrals look like a textbook with no library and no network.
  // Anything it does not know is shown as its name, never run.
  const GREEK = { alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω' };
  const TEX_OPS = { cdot: '·', times: '×', div: '÷', pm: '±', mp: '∓', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', cong: '≅', propto: '∝', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', implies: '⇒', Leftrightarrow: '⇔', iff: '⇔', infty: '∞', partial: '∂', nabla: '∇', angle: '∠', measuredangle: '∡', triangle: '△', perp: '⊥', parallel: '∥', degree: '°', circ: '°', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', therefore: '∴', because: '∵', ldots: '…', cdots: '⋯', dots: '…', prime: '′', lt: '<', gt: '>', neg: '¬', land: '∧', lor: '∨', mid: '|', ast: '∗', bullet: '•', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', setminus: '∖', mapsto: '↦', overline: '' };
  const TEX_BIG = { int: '∫', iint: '∬', iiint: '∭', oint: '∮', sum: '∑', prod: '∏', bigcup: '⋃', bigcap: '⋂' };
  const TEX_FN = /^(sin|cos|tan|sec|csc|cot|arcsin|arccos|arctan|sinh|cosh|tanh|ln|log|exp|lim|max|min|det|gcd|lcm|deg|mod|arg|sup|inf|Pr|Var|Cov)$/;
  const TEX_LIMITS = /^(sum|prod|lim|max|min|bigcup|bigcap|sup|inf)$/;
  const CHALK = { blue: '#7cc4ff', orange: '#ffb066', green: '#8be28b', pink: '#ff8fc8', purple: '#c9a7ff', yellow: '#ffe27a', red: '#ff8a8a', teal: '#6fe0d0', gray: '#b7c0bb', grey: '#b7c0bb', white: '#f3f1ea' };
  const BB = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ' };
  const xesc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function texTokens(s) {
    const t = []; let i = 0, sp = false;
    const push = (o) => { o.sp = sp; sp = false; t.push(o); };
    while (i < s.length) {
      const c = s[i];
      if (c === '\\') { const m = /^\\([a-zA-Z]+|[^a-zA-Z])/.exec(s.slice(i)); if (!m) { i++; continue; } push({ k: 'cmd', v: m[1] }); i += m[0].length; continue; }
      if (/\s/.test(c)) { sp = true; i++; continue; }
      if (/[0-9.]/.test(c)) { const m = /^(?:\d+(?:\.\d+)?|\.\d+|\.)/.exec(s.slice(i)); push({ k: m[0] === '.' ? 'ch' : 'num', v: m[0] }); i += m[0].length; continue; }
      if (/[a-zA-Z]/.test(c)) { push({ k: 'id', v: c }); i++; continue; }
      push({ k: 'ch', v: c }); i++;
    }
    return t;
  }
  function texToMathML(src, display) {
    const s = String(src == null ? '' : src).replace(/^\s*(?:\$\$?|\\\(|\\\[)|(?:\$\$?|\\\)|\\\])\s*$/g, '');
    const T = texTokens(s); let p = 0, depth = 0;
    const isCh = (t, v) => t && t.k === 'ch' && t.v === v;
    const isCmd = (t, v) => t && t.k === 'cmd' && t.v === v;
    const mo = (v, extra = '') => `<mo${extra}>${xesc(v)}</mo>`;
    function raw() { // the words inside {…}, as they are
      if (!isCh(T[p], '{')) { const t = T[p++]; return t ? t.v : ''; }
      p++; let out = '', d = 1;
      while (p < T.length) { const t = T[p]; if (t.sp) out += ' '; if (isCh(t, '{')) d++; if (isCh(t, '}') && !--d) break; out += t.k === 'cmd' ? (/^[a-zA-Z]/.test(t.v) ? '\\' + t.v : t.v) : t.v; p++; }
      p++; return out;
    }
    function arg() { if (isCh(T[p], '{')) { p++; const r = seq((t) => isCh(t, '}')); p++; return `<mrow>${r}</mrow>`; } if (T[p] && T[p].k === 'num' && T[p].v.length > 1 && !/\./.test(T[p].v)) { const d = T[p].v[0]; T[p] = { k: 'num', v: T[p].v.slice(1) }; return `<mrow><mn>${d}</mn></mrow>`; } const a = atom(); return `<mrow>${a ? a.m : ''}</mrow>`; }
    function seq(stop) { let out = ''; let guard = 0; while (p < T.length && !(stop && stop(T[p])) && guard++ < 4000) { const before = p; out += scripted(stop); if (p === before) p++; } return out; }
    function scripted(stop) {
      let base = atom(stop); const b = base; let lim = b && b.lim, sub = null, sup = null;
      while (T[p] && (isCh(T[p], '^') || isCh(T[p], '_'))) { const which = T[p].v; p++; const a = arg(); if (which === '^') sup = a; else sub = a; }
      const core = b ? b.m : '', gap = b && b.fn ? '<mo lspace="0" rspace="0.17em">&#x2061;</mo>' : ''; // (sin, cos, log…: a thin space after, and after its power)
      if (sub == null && sup == null) return core + gap;
      if (lim && display) return sub != null && sup != null ? `<munderover>${core}${sub}${sup}</munderover>` : sub != null ? `<munder>${core}${sub}</munder>` : `<mover>${core}${sup}</mover>`;
      return (sub != null && sup != null ? `<msubsup>${core}${sub}${sup}</msubsup>` : sub != null ? `<msub>${core}${sub}</msub>` : `<msup>${core}${sup}</msup>`) + gap;
    }
    function delim(t) { if (!t) return ''; p++; if (t.k === 'cmd') return t.v === '{' ? '{' : t.v === '}' ? '}' : t.v === '|' ? '‖' : TEX_OPS[t.v] || ''; return t.v === '.' ? '' : t.v; }
    function env(name) {
      if (name === 'array') raw(); // (its column letters)
      const rows = []; let row = [];
      while (p < T.length && !isCmd(T[p], 'end')) {
        row.push(seq((t) => isCh(t, '&') || isCmd(t, '\\') || isCmd(t, 'end')));
        if (isCh(T[p], '&')) { p++; continue; }
        if (isCmd(T[p], '\\')) { p++; rows.push(row); row = []; continue; }
      }
      if (row.length && row.some((c) => c)) rows.push(row);
      if (isCmd(T[p], 'end')) { p++; raw(); }
      const left = /cases/.test(name) || /align/.test(name);
      const tbl = `<mtable${left ? ' columnalign="left"' : ''}>${rows.map((r) => `<mtr>${r.map((c) => `<mtd>${c}</mtd>`).join('')}</mtr>`).join('')}</mtable>`;
      const wrapIn = { pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'], vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], cases: ['{', ''] }[name];
      return wrapIn ? `<mrow>${mo(wrapIn[0])}${tbl}${wrapIn[1] ? mo(wrapIn[1]) : ''}</mrow>` : tbl;
    }
    function atom(stop) {
      const t = T[p]; if (!t) return null;
      if (++depth > 400) { p = T.length; return null; }
      try {
        if (t.k === 'num') { p++; return { m: `<mn>${xesc(t.v)}</mn>` }; }
        if (t.k === 'id') { p++; return { m: `<mi>${xesc(t.v)}</mi>` }; }
        if (t.k === 'ch') {
          p++;
          if (t.v === '{') { const r = seq((x) => isCh(x, '}')); p++; return { m: `<mrow>${r}</mrow>` }; }
          if (t.v === '}' || t.v === '&') return { m: '' };
          if (t.v === '-') return { m: mo('−') };
          if (t.v === '*') return { m: mo('·') };
          if (t.v === "'") return { m: mo('′') };
          if (t.v === '~') return { m: '<mspace width="0.3em"/>' };
          return { m: mo(t.v) };
        }
        const c = t.v; p++;
        if (c === 'frac' || c === 'dfrac' || c === 'tfrac') { const a = arg(), b = arg(); return { m: `<mfrac>${a}${b}</mfrac>` }; }
        if (c === 'binom') { const a = arg(), b = arg(); return { m: `<mrow>${mo('(')}<mfrac linethickness="0">${a}${b}</mfrac>${mo(')')}</mrow>` }; }
        if (c === 'sqrt') {
          if (isCh(T[p], '[')) { p++; const n = seq((x) => isCh(x, ']')); p++; const a = arg(); return { m: `<mroot>${a}<mrow>${n}</mrow></mroot>` }; }
          return { m: `<msqrt>${arg()}</msqrt>` };
        }
        if (c === 'left') { const o = delim(T[p]); const inner = seq((x) => isCmd(x, 'right')); let cl = ''; if (isCmd(T[p], 'right')) { p++; cl = delim(T[p]); } return { m: `<mrow>${o ? mo(o, ' stretchy="true"') : ''}${inner}${cl ? mo(cl, ' stretchy="true"') : ''}</mrow>` }; }
        if (c === 'right') return { m: '' };
        if (/^(big|Big|bigg|Bigg)[lr]?$/.test(c)) { const o = delim(T[p]); return { m: o ? mo(o) : '' }; }
        if (/^(text|textrm|textit|textbf|mbox|mathrm|operatorname|mathit|mathbf)$/.test(c)) { const w = raw().replace(/\\([a-zA-Z]+)/g, (m, n) => GREEK[n] || TEX_OPS[n] || n); return { m: c === 'mathrm' || c === 'operatorname' || c === 'mathbf' ? `<mi mathvariant="${c === 'mathbf' ? 'bold' : 'normal'}">${xesc(w)}</mi>` : `<mtext>${xesc(w).replace(/^ +| +$/g, (sp) => '\u00a0'.repeat(sp.length))}</mtext>` }; }
        if (c === 'mathbb') { const w = raw(); return { m: `<mi mathvariant="normal">${xesc(w.split('').map((ch) => BB[ch] || ch).join(''))}</mi>` }; }
        if (c === 'color' || c === 'textcolor' || c === 'hl') {
          const name = c === 'hl' ? 'yellow' : raw().trim().toLowerCase();
          const col = CHALK[name] || (/^#[0-9a-f]{3,6}$/i.test(name) ? name : CHALK.yellow);
          const inner = isCh(T[p], '{') ? arg() : `<mrow>${seq(stop)}</mrow>`;
          return { m: `<mrow style="color:${col}">${inner}</mrow>` };
        }
        if (c === 'boxed' || c === 'fbox') return { m: `<mrow class="cbs-boxed">${arg()}</mrow>` };
        if (c === 'cancel' || c === 'bcancel' || c === 'xcancel') return { m: `<mrow class="cbs-cancel">${arg()}</mrow>` };
        if (c === 'overline' || c === 'bar') return { m: `<mover accent="true">${arg()}${mo('¯')}</mover>` };
        if (c === 'underline') return { m: `<munder>${arg()}${mo('_')}</munder>` };
        if (c === 'vec' || c === 'overrightarrow') return { m: `<mover accent="true">${arg()}${mo('→')}</mover>` };
        if (c === 'hat' || c === 'widehat') return { m: `<mover accent="true">${arg()}${mo('^')}</mover>` };
        if (c === 'dot') return { m: `<mover accent="true">${arg()}${mo('˙')}</mover>` };
        if (c === 'overset' || c === 'stackrel') { const top = arg(), b = arg(); return { m: `<mover>${b}${top}</mover>` }; }
        if (c === 'underset') { const bot = arg(), b = arg(); return { m: `<munder>${b}${bot}</munder>` }; }
        if (c === 'begin') { const name = raw().replace(/\*$/, ''); return { m: env(name) }; }
        if (c === 'end') { raw(); return { m: '' }; }
        if (c === 'displaystyle' || c === 'limits' || c === 'nolimits' || c === 'quad' && false) return { m: '' };
        if (c === 'quad') return { m: '<mspace width="1em"/>' };
        if (c === 'qquad') return { m: '<mspace width="2em"/>' };
        if (c === ',' || c === ':' || c === ';' || c === ' ') return { m: '<mspace width="0.25em"/>' };
        if (c === '!') return { m: '' };
        if (c === '\\') return { m: '<mspace linebreak="newline"/>' };
        if (c === '{' || c === '}' || c === '%' || c === '$' || c === '&' || c === '_' || c === '#' || c === '|') return { m: mo(c === '|' ? '‖' : c) };
        if (GREEK[c]) return { m: `<mi>${GREEK[c]}</mi>` };
        if (TEX_BIG[c]) return { m: mo(TEX_BIG[c], ' largeop="true"'), lim: TEX_LIMITS.test(c) };
        if (TEX_FN.test(c)) return { m: `<mi>${c}</mi>`, lim: TEX_LIMITS.test(c), fn: c !== 'lim' };
        if (TEX_OPS[c] != null) return { m: TEX_OPS[c] ? mo(TEX_OPS[c]) : '' };
        return { m: `<mi mathvariant="normal">${xesc(c)}</mi>` };
      } finally { depth--; }
    }
    const body = seq(null);
    return `<math${display ? ' display="block"' : ''}>${body}</math>`;
  }
  // a line of words with $…$ math inside it
  function wordsWithMath(node, text) {
    String(text || '').split(/(\$[^$]+\$)/).forEach((part) => {
      if (/^\$[^$]+\$$/.test(part)) { const sp = el('span', 'cbs-im'); sp.innerHTML = texToMathML(part.slice(1, -1), false); node.appendChild(sp); }
      else if (part) node.appendChild(document.createTextNode(part.replace(/\\\(|\\\)/g, '')));
    });
  }
  function solveCss(node) {
    // (inside the extension's page panel the board lives in a shadow root, which page styles can't reach)
    const root = node && node.getRootNode ? node.getRootNode() : document;
    const shadow = root && root !== document && root.host ? root : null;
    if (shadow ? shadow.querySelector('#cbs-css') : document.getElementById('cbs-css')) return;
    const st = document.createElement('style'); st.id = 'cbs-css';
    st.textContent = `
.cbs{container-type:inline-size;background:#1c2420;color:#f3f1ea;border-radius:16px;padding:20px 20px 16px;margin:4px 0;box-shadow:inset 0 0 0 2px rgba(255,255,255,.06),inset 0 -40px 80px rgba(0,0,0,.25);font-size:16px;line-height:1.5}
.cbs math{font-family:"STIX Two Math","Cambria Math","Latin Modern Math",math,serif;font-size:1.3em;color:inherit}
.cbs-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.cbs-topic{font-size:.8em;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#8be28b}
.cbs-title{font-weight:700;font-size:1.05em;margin:0 0 8px}
.cbs-label{display:block;font-size:.75em;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#b7c0bb;margin-bottom:4px}
.cbs-given{padding:12px 14px;border:1px dashed rgba(243,241,234,.35);border-radius:12px;margin-bottom:14px;overflow-x:auto}
.cbs-steps{list-style:none;margin:0;padding:0}
.cbs-step{display:grid;grid-template-columns:28px minmax(0,1fr);column-gap:12px;row-gap:2px;padding:10px 6px;border-radius:12px;opacity:.0;transform:translateY(4px);transition:opacity .3s,transform .3s,background .3s;cursor:pointer}
.cbs-step.show{opacity:1;transform:none}
.cbs-step.now{background:rgba(255,255,255,.06)}
.cbs-n{grid-row:span 2;width:26px;height:26px;border-radius:50%;border:2px solid rgba(243,241,234,.4);font-size:.8em;font-weight:700;display:flex;align-items:center;justify-content:center;margin-top:4px;color:#b7c0bb}
.cbs-step.now .cbs-n{border-color:#ffe27a;color:#ffe27a}
.cbs-math{overflow-x:auto;overflow-y:hidden;padding:2px 0}
.cbs math[display=block]{display:inline math;math-style:normal;margin:0}
.cbs-step.writing .cbs-math{animation:cbs-write var(--w,900ms) linear both}
@keyframes cbs-write{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}
.cbs-why{color:#c8d0cb;font-size:.95em;opacity:0;transition:opacity .35s}
.cbs-step.said .cbs-why{opacity:1}
.cbs-ask{display:none;margin-top:6px;justify-self:start;min-height:44px;padding:0 16px;border-radius:999px;border:1px solid rgba(243,241,234,.35);background:transparent;color:#f3f1ea;font:inherit;font-size:.9em;font-weight:700;cursor:pointer}
.cbs-step.open .cbs-ask{display:inline-flex;align-items:center;grid-column:2}
@container (min-width:640px){.cbs-step{grid-template-columns:28px minmax(0,1.25fr) minmax(0,1fr);column-gap:18px}.cbs-n{grid-row:auto}.cbs-why{align-self:center;border-left:2px solid rgba(243,241,234,.15);padding-left:14px}.cbs-step.open .cbs-ask{grid-column:3}}
.cbs-answer{margin-top:14px;padding:14px 16px;border:2px solid #ffe27a;border-radius:14px;background:rgba(255,226,122,.08);overflow-x:auto;opacity:0;transition:opacity .4s}
.cbs-answer.show{opacity:1}
.cbs-answer .cbs-label{color:#ffe27a}
.cbs-check{margin:10px 2px 0;color:#8be28b;font-size:.92em;opacity:0;transition:opacity .4s}
.cbs-check.show{opacity:1}
.cbs-graph{margin-top:12px;background:#f7f5ef;border-radius:12px;padding:8px;color:#1d1d22}
.cbs-ctrl{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
.cbs-ctrl button{min-height:44px;min-width:44px;padding:0 16px;border-radius:999px;border:1px solid rgba(243,241,234,.3);background:rgba(255,255,255,.04);color:#f3f1ea;font:inherit;font-size:.9em;font-weight:700;cursor:pointer}
.cbs-ctrl button:focus-visible,.cbs-ask:focus-visible,.cbs-step:focus-visible{outline:3px solid #ffe27a;outline-offset:2px}
.cbs-ctrl button:disabled{opacity:.45;cursor:default}
.cbs-boxed{border:2px solid #ffe27a;padding:2px 6px;border-radius:4px}
.cbs-cancel{text-decoration:line-through;text-decoration-color:#ff8a8a;opacity:.85}
.cbs-im math{font-size:1.1em}
@container (max-width:520px){.cbs{padding:16px 14px 12px}.cbs math{font-size:1.1em}.cbs-step{grid-template-columns:26px minmax(0,1fr);column-gap:10px;padding:10px 4px}.cbs-n{grid-row:auto;margin-top:2px}.cbs-why{grid-column:1/-1}.cbs-step.open .cbs-ask{grid-column:1/-1}}
@media (prefers-reduced-motion:reduce){.cbs-step,.cbs-why,.cbs-answer,.cbs-check{transition:none}.cbs-step.writing .cbs-math{animation:none}}`;
    (shadow || document.head).appendChild(st);
  }

  // ---------- renderer: a problem solved on the board, step by step (v382) ----------
  function renderSolve(board, spec) {
    const still = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('lite'); } catch (e) { return false; } })();
    const box = el('div', 'cbs');
    const top = el('div', 'cbs-top');
    if (spec.topic) { const tp = el('span', 'cbs-topic'); tp.textContent = String(spec.topic).slice(0, 80); top.appendChild(tp); }
    box.appendChild(top);
    if (spec.title) { const h = el('p', 'cbs-title'); wordsWithMath(h, String(spec.title).slice(0, 200)); box.appendChild(h); }
    if (spec.given) { const g = el('div', 'cbs-given'); const l = el('span', 'cbs-label'); l.textContent = 'The problem'; g.appendChild(l); const m = el('div'); m.innerHTML = texToMathML(String(spec.given).slice(0, 600), true); g.appendChild(m); box.appendChild(g); }
    const ol = el('ol', 'cbs-steps');
    const steps = (Array.isArray(spec.steps) ? spec.steps : []).slice(0, 30).map((s) => (typeof s === 'string' ? { do: s } : s || {}));
    const items = steps.map((s, i) => {
      const li = el('li', 'cbs-step'); li.tabIndex = 0;
      const n = el('span', 'cbs-n'); n.textContent = String(i + 1); li.appendChild(n);
      const m = el('div', 'cbs-math'); m.innerHTML = texToMathML(String(s.do || s.math || s.step || '').slice(0, 600), true); li.appendChild(m);
      const why = el('div', 'cbs-why'); wordsWithMath(why, String(s.why || s.say || '').slice(0, 400)); li.appendChild(why);
      if (typeof (window.CassieBoard && window.CassieBoard.onAsk) === 'function') { // (only where a question can be sent)
        const ask = el('button', 'cbs-ask'); ask.type = 'button'; ask.textContent = 'Explain this step more';
        ask.addEventListener('click', (e) => { e.stopPropagation(); const fn = window.CassieBoard && window.CassieBoard.onAsk; if (typeof fn === 'function') fn(`Explain step ${i + 1} of the board more simply: ${s.why || ''}`); });
        li.appendChild(ask);
      }
      const toggle = () => { if (li.classList.contains('show')) li.classList.toggle('open'); };
      li.addEventListener('click', toggle);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
      ol.appendChild(li); return li;
    });
    box.appendChild(ol);
    let ans = null, chk = null;
    if (spec.answer) { ans = el('div', 'cbs-answer'); const l = el('span', 'cbs-label'); l.textContent = 'Answer'; ans.appendChild(l); const m = el('div'); m.innerHTML = texToMathML(String(spec.answer).slice(0, 400), true); ans.appendChild(m); box.appendChild(ans); }
    if (spec.check) { chk = el('p', 'cbs-check'); wordsWithMath(chk, 'Check: ' + String(spec.check).slice(0, 300)); box.appendChild(chk); }
    if (spec.graph && (spec.graph.fn || typeof spec.graph === 'string')) {
      const gw = el('div', 'cbs-graph'); box.appendChild(gw);
      try { const g = typeof spec.graph === 'string' ? graphSpec(spec.graph) : { type: 'graph', ...spec.graph }; if (!g.xrange) g.xrange = autoRange(g.fn); renderGraph(gw, g); } catch (e) { gw.remove(); }
    }
    // the controls: back, play or pause, next, show all
    const ctrl = el('div', 'cbs-ctrl');
    const mk = (label, aria) => { const b = el('button'); b.type = 'button'; b.textContent = label; if (aria) b.setAttribute('aria-label', aria); ctrl.appendChild(b); return b; };
    const back = mk('Back', 'Previous step'), play = mk('Pause'), next = mk('Next step'), all = mk('Show all');
    box.appendChild(ctrl);
    board.appendChild(box);

    let k = 0, timer = null, playing = !still;
    const finish = () => { if (ans) ans.classList.add('show'); if (chk) chk.classList.add('show'); };
    function show(n, write) {
      k = Math.max(0, Math.min(items.length, n));
      items.forEach((li, i) => {
        li.classList.toggle('show', i < k); li.classList.toggle('said', i < k - 1 || (i === k - 1 && !write));
        li.classList.toggle('now', i === k - 1); li.classList.remove('writing');
      });
      if (k >= items.length) finish(); else { if (ans) ans.classList.remove('show'); if (chk) chk.classList.remove('show'); }
      back.disabled = k <= 1; next.disabled = k >= items.length; all.disabled = k >= items.length;
      const li = items[k - 1];
      if (li && write && !still) {
        const len = (li.querySelector('.cbs-math').textContent || '').length;
        const ms = Math.min(1800, 500 + len * 22);
        li.style.setProperty('--w', ms + 'ms'); void li.offsetWidth; li.classList.add('writing');
        return ms;
      }
      return 0;
    }
    function tick() {
      clearTimeout(timer);
      if (!playing || k >= items.length) { playing = false; play.textContent = k >= items.length ? 'Replay' : 'Play'; return; }
      const ms = show(k + 1, true), li = items[k - 1];
      timer = setTimeout(() => {
        if (li) li.classList.add('said');
        const words = (li && li.querySelector('.cbs-why').textContent.length) || 0;
        timer = setTimeout(tick, Math.min(4500, Math.max(1400, words * 38)));
      }, ms + 150);
    }
    play.addEventListener('click', () => {
      if (playing) { playing = false; clearTimeout(timer); play.textContent = 'Play'; items.forEach((li) => li.classList.add('said')); return; }
      if (k >= items.length) show(0, false);
      playing = true; play.textContent = 'Pause'; tick();
    });
    next.addEventListener('click', () => { playing = false; clearTimeout(timer); play.textContent = 'Play'; show(k + 1, false); if (items[k - 1]) items[k - 1].classList.add('said'); if (k >= items.length) play.textContent = 'Replay'; });
    back.addEventListener('click', () => { playing = false; clearTimeout(timer); play.textContent = 'Play'; show(k - 1, false); });
    all.addEventListener('click', () => { playing = false; clearTimeout(timer); play.textContent = 'Replay'; show(items.length, false); });
    // a long line on a phone: written a little smaller so it fits (never under 70%), else it scrolls sideways
    const fit = () => box.querySelectorAll('.cbs-math, .cbs-given > div, .cbs-answer > div').forEach((m) => {
      const math = m.querySelector('math'); if (!math) return;
      math.style.fontSize = '';
      const over = m.scrollWidth / Math.max(1, m.clientWidth);
      if (over > 1.01) math.style.fontSize = `calc(${Math.max(0.7, 1 / over).toFixed(3)} * 1.3em)`;
    });
    requestAnimationFrame(() => requestAnimationFrame(fit));
    if (typeof ResizeObserver === 'function') { let last = 0; new ResizeObserver(() => { const w = box.clientWidth; if (Math.abs(w - last) > 8) { last = w; fit(); } }).observe(box); }
    if (!items.length) { finish(); ctrl.remove(); return; }
    if (still) { show(items.length, false); play.textContent = 'Replay'; }
    else tick();
  }

  // ---------- public: render a spec into a container ----------
  function renderInto(container, spec, opts) {
    THEME = (opts && opts.colors) || null;
    SIZE = (opts && opts.width) || 0;
    const board = el('div', 'cassie-board');
    const head = el('div', 'cb-head');
    head.innerHTML = '<span class="cb-pin">✎</span> Cassie\'s board';
    board.appendChild(head);
    // "Draw on this" — open it on the student's sketch board (app provides onDraw)
    const t = (spec.type || '').toLowerCase();
    if (t === 'graph' || t === 'shape') {
      const draw = el('button', 'cb-draw');
      draw.type = 'button';
      draw.textContent = 'Draw on this';
      draw.addEventListener('click', () => { if (typeof window.CassieBoard.onDraw === 'function') window.CassieBoard.onDraw(board, spec); });
      head.appendChild(draw);
    }
    const body = el('div', 'cb-body');
    board.appendChild(body);
    try {
      const type = (spec.type || '').toLowerCase();
      if (type === 'graph') renderGraph(body, spec);
      else if (type === 'shape') renderShape(body, spec);
      else if (type === 'steps') renderSteps(body, spec);
      else if (type === 'solve') { board.classList.add('cb-solve-board'); solveCss(container); renderSolve(body, spec); }
      else { const p = el('p', 'cb-note'); p.textContent = 'Board'; body.appendChild(p); }
    } catch (e) {
      const p = el('p', 'cb-note'); p.textContent = 'Couldn’t draw this one.'; body.appendChild(p);
    }
    container.appendChild(board);
    THEME = null; SIZE = 0;
    return board;
  }

  // pull ```cassie-board {json}``` blocks out of a reply.
  // returns { clean: textWithoutBoards, boards: [specObj, ...] }
  // JSON as models actually write it: trailing commas, single quotes, bare keys, // comments
  function parseSpec(text) {
    let t = String(text || '').trim().replace(/^[a-z_-]*\s*\n/i, '');
    const m = t.match(/\{[\s\S]*\}/); if (!m) return null;
    t = m[0];
    if (/"?type"?\s*:\s*"solve"/.test(t)) t = t.replace(/(^|[^\\])\\(?=[a-zA-Z]{2,}|[{}%,;!| ])/g, '$1\\\\').replace(/(^|[^\\])\\(?=[a-zA-Z]{2,}|[{}%,;!| ])/g, '$1\\\\');
    const tries = [t, t.replace(/\/\/[^\n]*/g, '').replace(/,\s*([}\]])/g, '$1').replace(/([{,]\s*)([A-Za-z_][\w]*)\s*:/g, '$1"$2":').replace(/'/g, '"')];
    for (const x of tries) { try { const o = JSON.parse(x); if (o && typeof o === 'object' && (o.type || o.fn)) { if (!o.type && o.fn) o.type = 'graph'; if (o.type === 'graph' && !o.title && o.fn) o.title = 'y = ' + o.fn; return o; } } catch (e) { /* next */ } }
    return null;
  }
  // a fenced block that is really a board, whatever the model tagged it
  function looksLikeBoard(lang, body) {
    return /^(cassie-?board|board|json|graph)?$/i.test(lang || '') && /"?type"?\s*:\s*["']?(graph|shape|steps|solve)|"?fn"?\s*:/.test(body);
  }
  // find "y = …" / "f(x) = …" in plain text (the student's message or the answer)
  function findEquation(text) {
    const s = String(text || '').replace(/\*\*/g, '^');
    const re = /(?:\by|\bf\s*\(\s*x\s*\))\s*=\s*([-+−0-9x(.\s][^\n=?!]*?)(?=$|[\n?!]|\s(?:and|from|for|where|when|on|over|between|then)\b|,\s|\.\s|\.$)/gi;
    let m;
    while ((m = re.exec(s))) {
      // drop trailing words ("… please", "… on a graph") until what's left is maths
      const words = m[1].replace(/[.,;:]+$/, '').trim().split(/\s+/);
      for (let n = words.length; n > 0; n--) {
        const cand = words.slice(0, n).join(' ').replace(/[.,;:]+$/, '');
        if (!/x/i.test(cand)) continue;
        try { const f = compile(cand); if (isFinite(f(1.3)) || isFinite(f(2.7))) return cand; } catch (e) { /* shorter */ }
      }
    }
    return '';
  }
  // pick an x-range that shows the interesting part (roots, turning points)
  function autoRange(fn) {
    let f; try { f = compile(fn); } catch (e) { return [-6, 6]; }
    const xs = [];
    let prev = f(-30);
    for (let x = -30; x <= 30; x += 0.05) {
      const y = f(x);
      if (isFinite(y) && isFinite(prev) && Math.sign(y) !== Math.sign(prev)) xs.push(x);
      prev = y;
    }
    // turning points
    for (let x = -30; x <= 30; x += 0.05) { const a = f(x - 0.05), b = f(x), c = f(x + 0.05); if ([a, b, c].every(isFinite) && (b - a) * (c - b) < 0) xs.push(x); }
    if (!xs.length) return [-6, 6];
    if (xs.length > 8) return [-7, 7]; // waves (sin, cos…): a couple of cycles
    const lo = Math.min(...xs), hi = Math.max(...xs), padX = Math.max(2, (hi - lo) * 0.35);
    let a = Math.floor(lo - padX), b = Math.ceil(hi + padX);
    if (b - a > 40) { a = Math.max(a, -20); b = Math.min(b, 20); }
    a = Math.min(a, -1); b = Math.max(b, 1); // keep the y-axis in view
    return [a, b];
  }
  // a ready-to-draw graph spec for an equation
  function graphSpec(fn) {
    const pretty0 = normalize(fn);
    return { type: 'graph', title: 'y = ' + String(fn).replace(/^\s*(y|f\(x\))\s*=\s*/i, ''), fn: pretty0, xrange: autoRange(pretty0) };
  }

  function extract(text) {
    const boards = [];
    const clean = String(text).replace(/```([a-z_-]*)\s*([\s\S]*?)```/gi, (m, lang, body) => {
      if (!looksLikeBoard(lang, body)) return m;
      const o = parseSpec(body); if (o) boards.push(o);
      return '';
    }).replace(/\n{3,}/g, '\n\n').trim();
    return { clean, boards };
  }

  window.CassieBoard = { texToMathML, renderInto, extract, compile, normalize, parseSpec, looksLikeBoard, findEquation, graphSpec, autoRange };
})();
