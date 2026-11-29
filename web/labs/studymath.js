/* (v356) Study math labs, from what students search most: word problems (turning words into an equation)
   and statistics (mean, median, mode, spread, the bell curve and outliers). */
import { el, esc, num, group, slider, button, row, stats } from './kit.js';

/* ---------------- Word problems ---------------- */
// t: the problem as pieces; a piece [role, words] is marked: x the unknown, n a number, o the operation, r the result
// bar: the bar model; nums: the number tiles; ans: the value of x; steps: Cassie's solution, line by line
const PROBLEMS = [
  { topic: 'Money', unit: 'days', ans: 12,
    t: ['A jeepney ride costs ', ['n', '₱13'], '. Lia rides ', ['x', 'some days'], ' and spends ', ['r', '₱156'], ' ', ['o', 'in total'], '. How many days did she ride?'],
    bar: { parts: [['13', 1, 'n'], ['13', 1, 'n'], ['13', 1, 'n'], ['… x days …', 3.4, 'x']], total: '₱156 in total' },
    nums: ['13', '156'], steps: ['13 × x = 156', 'x = 156 ÷ 13', 'x = 12'] },
  { topic: 'Money', unit: 'pesos', ans: 50,
    t: ['Ana buys ', ['n', '4'], ' notebooks at ', ['n', '₱25'], ' ', ['o', 'each'], ' and pays with ', ['n', '₱150'], '. How much is her ', ['x', 'change'], '?'],
    bar: { parts: [['25', 1, 'n'], ['25', 1, 'n'], ['25', 1, 'n'], ['25', 1, 'n'], ['change x', 2, 'x']], total: '₱150 paid' },
    nums: ['4', '25', '150'], steps: ['x = 150 − 4 × 25', 'x = 150 − 100', 'x = 50'] },
  { topic: 'Ages', unit: 'years old', ans: 10,
    t: ['Maria is ', ['o', '3 times as old'], ' as ', ['x', 'Ana'], '. ', ['n', 'In 5 years'], ' their ages will ', ['o', 'add up'], ' to ', ['r', '50'], '. How old is Ana?'],
    bar: { parts: [['Ana x', 1, 'x'], ['+5', 0.5, 'n'], ['Maria 3x', 3, 'x'], ['+5', 0.5, 'n']], total: '50 in 5 years' },
    nums: ['3', '5', '50'], steps: ['(x + 5) + (3 × x + 5) = 50', '4x + 10 = 50', '4x = 40', 'x = 10'] },
  { topic: 'Distance & speed', unit: 'hours', ans: 3.5,
    t: ['A bus travels at ', ['n', '60 km/h'], '. How ', ['x', 'many hours'], ' does it take to go ', ['r', '210 km'], '? (', ['o', 'distance = speed × time'], ')'],
    bar: { parts: [['60', 1, 'n'], ['60', 1, 'n'], ['60', 1, 'n'], ['30', 0.5, 'n']], total: '210 km' },
    nums: ['60', '210'], steps: ['60 × x = 210', 'x = 210 ÷ 60', 'x = 3.5'] },
  { topic: 'Percent', unit: 'pesos', ans: 400,
    t: ['A ', ['n', '₱500'], ' bag is ', ['n', '20'], ['o', '% off'], '. What is the ', ['x', 'sale price'], '?'],
    bar: { parts: [['sale price x', 4, 'x'], ['20% off', 1, 'o']], total: '₱500 at first' },
    nums: ['500', '20', '100'], steps: ['x = 500 − 500 × 20 ÷ 100', 'x = 500 − 100', 'x = 400'] },
  { topic: 'Mixtures', unit: 'cups of water', ans: 10,
    t: ['A juice uses ', ['n', '3 cups of mango'], ' ', ['o', 'for every'], ' ', ['n', '2 cups of water'], '. For ', ['r', '15 cups of mango'], ', how many ', ['x', 'cups of water'], '?'],
    bar: { parts: [['3 mango', 3, 'n'], ['2 water', 2, 'x']], total: 'the same mix, 5 times over' },
    nums: ['3', '2', '15'], steps: ['3 ÷ 2 = 15 ÷ x', '3x = 30', 'x = 10'] },
];
const TOPICS = [...new Set(PROBLEMS.map((p) => p.topic))];
const ROLE_WORD = { x: 'the unknown', n: 'a number', o: 'the operation', r: 'the result' };
const OPS = ['+', '−', '×', '÷', '=', '(', ')'];
// is this equation true when x is the answer (and not true for every x)? any correct form counts
export function equationWorks(tiles, ans) {
  if (tiles.filter((t) => t === '=').length !== 1 || !tiles.includes('x')) return false;
  const k = tiles.indexOf('='), L = tiles.slice(0, k), R = tiles.slice(k + 1);
  const f = (v) => calc(L, v) - calc(R, v);
  try { const a = f(ans), b = f(ans + 1.37); return Number.isFinite(a) && Math.abs(a) < 1e-6 && Math.abs(b) > 1e-6; } catch (e) { return false; }
}
// + − × ÷ and brackets over the tiles, with x as a number; "4 x" and ") (" multiply (no eval: the site forbids it)
function calc(toks, X) {
  const t = []; toks.forEach((s, i) => { const prev = t[t.length - 1]; const val = s === 'x' || /^[\d.]+$/.test(s) || s === '('; if (val && prev && (prev === 'x' || prev === ')' || /^[\d.]+$/.test(prev))) t.push('×'); t.push(s); });
  let i = 0;
  const atom = () => { const s = t[i++]; if (s === '(') { const v = sum(); if (t[i++] !== ')') throw new Error('bracket'); return v; } if (s === '−') return -atom(); if (s === 'x') return X; if (/^[\d.]+$/.test(s || '')) return +s; throw new Error('bad'); };
  const prod = () => { let v = atom(); while (t[i] === '×' || t[i] === '÷') { const o = t[i++], w = atom(); v = o === '×' ? v * w : v / w; } return v; };
  const sum = () => { let v = prod(); while (t[i] === '+' || t[i] === '−') { const o = t[i++], w = prod(); v = o === '+' ? v + w : v - w; } return v; };
  const v = sum(); if (i !== t.length) throw new Error('left over'); return v;
}
export const tilesOf = (text) => (String(text).replace(/(\d)x/g, '$1 × x').match(/\d+(?:\.\d+)?|x|[+−×÷=()]/g) || []);
const wordLab = {
  id: 'wordprob', name: 'Word problem lab', subject: 'math', levels: ['elem', 'hs'], topic: 'turning a word problem into an equation, then solving it',
  blurb: 'Tap the words that matter, see the problem as a bar, then build the equation from tiles.',
  words: 'word problem problems equation algebra translate words math story problem bar model',
  icon: '<path d="M8 8h32v20H22l-8 7v-7H8z"/><path d="M14 15h20M14 21h12"/><path d="M30 38h12M36 32v12"/>',
  tries: ['Tap every word that matters in a problem', 'Build a correct equation for the jeepney problem', 'Solve one problem from each topic', 'Solve the ages problem', 'Solve the percent problem', 'Solve the mixtures problem'],
  hints: ['The coloured words are the ones you need: the unknown, the numbers, the operation and the result.', 'Each day costs 13, so 13 times the days is the total: 13 × x = 156.', 'Use the topic chips under the problem.', 'Ana is x, so Maria is 3 × x. In 5 years both are 5 older: (x + 5) + (3 × x + 5) = 50.', '20% of 500 is 500 × 20 ÷ 100. Take it away from 500.', 'The mix stays the same: 3 ÷ 2 = 15 ÷ x.'],
  about: 'Every word problem has the same parts: what you don’t know (the unknown, x), the numbers you are given, what happens to them (the operation), and the result. Find them first, draw them as a bar, and the equation almost writes itself.\nCassie checks your equation by putting the real answer into it: any correct form counts, like 13 × x = 156 or x = 156 ÷ 13.',
  mount({ stage, panel, api }) {
    let at = 0, tray = [], tapped = new Set(), solvedTopics = new Set();
    const box = el('div', 'wp');
    stage.appendChild(box);
    const P = () => PROBLEMS[at];
    function render() {
      const p = P(), marks = p.t.filter((x) => Array.isArray(x)).length;
      const text = p.t.map((x, i) => Array.isArray(x) ? `<button type="button" class="wp-w${tapped.has(i) ? ' on wp-' + x[0] : ''}" data-i="${i}" aria-label="${esc(x[1])}${tapped.has(i) ? ', ' + ROLE_WORD[x[0]] : ''}">${esc(x[1])}</button>` : esc(x)).join('');
      const bar = p.bar.parts.map(([t, w, k]) => `<div class="wp-seg wp-${k}" style="flex:${w}">${esc(t)}</div>`).join('');
      const works = equationWorks(tray, p.ans), full = tray.includes('=') && tray.includes('x');
      box.innerHTML = `
        <section><p class="wp-lbl">1 · Tap the words that matter <span>${tapped.size} of ${marks}</span></p>
          <div class="wp-prob">${text}</div>
          <p class="wp-key"><i class="wp-x">the unknown</i><i class="wp-n">a number</i><i class="wp-o">the operation</i><i class="wp-r">the result</i></p></section>
        <section><p class="wp-lbl">2 · See it as a bar</p><div class="wp-bar">${bar}</div><p class="wp-total">${esc(p.bar.total)}</p></section>
        <section><p class="wp-lbl">3 · Build the equation <span>tap a tile to add it, tap it in the box to take it out</span></p>
          <div class="wp-tray" aria-label="Your equation">${tray.length ? tray.map((t, i) => `<button type="button" class="wp-tk ${tk(t)}" data-out="${i}" aria-label="Remove ${esc(t)}">${esc(t)}</button>`).join('') : '<span class="wp-empty">Your equation goes here</span>'}</div>
          <div class="wp-tiles">${['x', ...p.nums, ...OPS].map((t) => `<button type="button" class="wp-tk ${tk(t)}" data-in="${esc(t)}">${esc(t)}</button>`).join('')}</div>
          ${works ? `<div class="wp-ok"><b>✓ ${esc(tray.join(' '))}</b> is right. Now solve it:<ol>${p.steps.map((s) => `<li><code>${esc(s)}</code></li>`).join('')}</ol><p><b>x = ${num(p.ans)}</b> ${esc(p.unit)}.</p></div>`
            : full ? '<p class="wp-no">Not quite: put the answer into it and the two sides don’t match. Check which number is multiplied, and what equals the total.</p>' : ''}</section>`;
      if (tapped.size === marks) api.check(0);
      if (works) {
        solvedTopics.add(p.topic);
        if (at === 0) api.check(1);
        if (solvedTopics.size === TOPICS.length) api.check(2);
        if (p.topic === 'Ages') api.check(3); if (p.topic === 'Percent') api.check(4); if (p.topic === 'Mixtures') api.check(5);
      }
      st.set([['Problem', `${at + 1} of ${PROBLEMS.length}`], ['Topic', p.topic], ['Solved', `${solvedTopics.size} of ${TOPICS.length} topics`]]);
      chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === p.topic)));
    }
    const tk = (t) => (t === 'x' ? 'x' : /^[\d.]+$/.test(t) ? 'n' : t === '=' ? 'eq' : 'op');
    box.addEventListener('click', (e) => {
      const w = e.target.closest('[data-i]'), add = e.target.closest('[data-in]'), out = e.target.closest('[data-out]');
      if (w) { tapped.add(+w.dataset.i); render(); return; }
      if (add && tray.length < 16) { tray.push(add.dataset.in); render(); return; }
      if (out) { tray.splice(+out.dataset.out, 1); render(); }
    });
    const go = (i) => { at = (i + PROBLEMS.length) % PROBLEMS.length; tray = []; tapped = new Set(); render(); };
    const g = group(panel, 'Topic');
    const chips = row(g, 'lab-chips');
    TOPICS.forEach((t) => button(chips, t, () => go(PROBLEMS.findIndex((p) => p.topic === t)), 'chip'));
    const r1 = row(panel, 'lab-row-btns');
    button(r1, 'Next problem', () => go(at + 1));
    button(r1, 'Clear the equation', () => { tray = []; render(); });
    button(r1, 'Show Cassie’s equation', () => { tray = tilesOf(P().steps[0]); render(); });
    panel.appendChild(el('p', 'lab-note', 'Any correct equation counts: Cassie puts the answer into yours and checks that both sides match.'));
    const st = stats(panel);
    render();
    return {
      state: () => `word problem: "${P().t.map((x) => (Array.isArray(x) ? x[1] : x)).join('')}"; my equation so far: ${tray.join(' ') || '(empty)'}`,
      destroy: () => box.remove(),
    };
  },
};

/* ---------------- Statistics ---------------- */
function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const normal = (r) => { let u = 0, v = 0; while (!u) u = r(); while (!v) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const SHAPES = { bell: 'Bell curve', skew: 'Skewed', two: 'Two groups' };
function makeData(shape, n, seed) {
  const r = seeded(seed), out = [];
  for (let i = 0; i < n; i++) {
    let v = shape === 'bell' ? 74 + 9 * normal(r) : shape === 'skew' ? 92 - Math.abs(14 * normal(r)) * (0.6 + r()) : (r() < 0.5 ? 62 + 5 * normal(r) : 86 + 5 * normal(r));
    out.push(Math.max(40, Math.min(100, Math.round(v))));
  }
  return out;
}
export function describe(d) {
  const s = d.slice().sort((a, b) => a - b), n = s.length, mean = s.reduce((a, b) => a + b, 0) / n;
  const med = n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
  const cnt = {}; s.forEach((v) => { cnt[v] = (cnt[v] || 0) + 1; }); const top = Math.max(...Object.values(cnt)); const mode = +Object.keys(cnt).find((k) => cnt[k] === top);
  const sd = Math.sqrt(s.reduce((a, v) => a + (v - mean) ** 2, 0) / n); // (the whole class: the population standard deviation)
  const q = (p) => { const i = (n - 1) * p, lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };
  return { n, mean, med, mode, sd, min: s[0], max: s[n - 1], q1: q(0.25), q3: q(0.75) };
}
const statsLab = {
  id: 'statistics', name: 'Statistics lab', subject: 'math', levels: ['hs', 'college'], topic: 'mean, median, mode, standard deviation, the bell curve and outliers',
  blurb: 'Drag the scores of a class and watch the mean, median and spread change, with the bell curve over them.',
  words: 'statistics mean median mode average standard deviation spread bell curve normal distribution outlier box plot z-score data',
  icon: '<path d="M4 40h40"/><path d="M6 38C14 37 16 14 24 14s10 23 18 24"/><path d="M24 14v26" stroke-dasharray="3 3"/>',
  tries: ['Drag one score far to the right: the mean moves, but does the median?', 'Make the mean higher than the median', 'Find a score more than 2 standard deviations from the mean', 'Make the standard deviation smaller than 5'],
  hints: ['An outlier pulls the mean toward it, but the median only cares about the middle score.', 'Drag a few scores far to the right (a long tail on the right).', 'Turn on z-scores: z = (score − mean) ÷ SD. Look for one above 2 or below −2.', 'Drag the far scores in toward the middle, so they are all close together.'],
  about: 'The mean is the total ÷ how many; the median is the middle score once they are in order; the mode is the most common one.\nThe standard deviation (SD) is how far the scores usually are from the mean. In a bell-shaped (normal) set about 68% of scores are within 1 SD of the mean and 95% within 2 SD.\nThis lab treats the scores as the whole class (the population SD, ÷ n). For a sample you divide by n − 1 instead.',
  mount({ stage, panel, api }) {
    let shape = 'bell', n = 40, seed = 7, data = makeData(shape, n, seed), box = false, z = false, dragI = -1, start = null;
    const host = el('div', 'stl');
    stage.appendChild(host);
    const X0 = 18, X1 = 352, lo = 40, hi = 100, xOf = (v) => X0 + ((v - lo) / (hi - lo)) * (X1 - X0), vOf = (x) => Math.round(lo + ((x - X0) / (X1 - X0)) * (hi - lo));
    function render() {
      const D = describe(data), base = 186;
      // the dots, stacked by score (two points wide), with their place remembered for dragging
      const stack = {}, pos = data.map((v) => { const b = Math.round(v / 2) * 2; stack[b] = (stack[b] || 0) + 1; return [xOf(v), base - 6 - (stack[b] - 1) * 10]; });
      const topY = Math.min(...pos.map((p) => p[1]));
      const k = Math.max(1, (base - 10 - Math.max(20, topY)) / (base - 30)), sy = (y) => base - (base - y) / k;
      // the bell curve with this mean and SD, scaled to the tallest stack
      const pdf = (v) => Math.exp(-((v - D.mean) ** 2) / (2 * D.sd * D.sd));
      let path = ''; for (let v = lo; v <= hi; v += 1) path += `${v === lo ? 'M' : 'L'}${xOf(v).toFixed(1)} ${(base - pdf(v) * (base - sy(topY) + 4)).toFixed(1)}`;
      const sdBand = `<rect x="${xOf(D.mean - D.sd)}" y="${base + 4}" width="${xOf(D.mean + D.sd) - xOf(D.mean - D.sd)}" height="7" rx="3.5" class="stl-sd"/>`;
      const bx = box ? `<g class="stl-box"><line x1="${xOf(D.min)}" y1="206" x2="${xOf(D.max)}" y2="206"/><rect x="${xOf(D.q1)}" y="199" width="${xOf(D.q3) - xOf(D.q1)}" height="14" rx="3"/><line x1="${xOf(D.med)}" y1="199" x2="${xOf(D.med)}" y2="213"/></g>` : '';
      const far = data.map((v, i) => [i, (v - D.mean) / (D.sd || 1)]).filter(([, zz]) => Math.abs(zz) > 2);
      host.innerHTML = `<p class="wp-lbl">${n} quiz scores · drag a dot left or right</p>
        <svg class="stl-plot" viewBox="0 0 370 ${box ? 226 : 212}" role="img" aria-label="Dot plot of ${n} scores with a bell curve">
          <path d="${path}" class="stl-curve"/>${sdBand}
          <line x1="${xOf(D.mean)}" y1="14" x2="${xOf(D.mean)}" y2="${base}" class="stl-mean"/><line x1="${xOf(D.med)}" y1="30" x2="${xOf(D.med)}" y2="${base}" class="stl-med"/>
          <text x="${xOf(D.mean) + (D.mean >= D.med ? 5 : -5)}" y="22" text-anchor="${D.mean >= D.med ? 'start' : 'end'}" class="stl-tmean">mean ${num(D.mean, 3)}</text>
          <text x="${xOf(D.med) + (D.mean >= D.med ? -5 : 5)}" y="38" text-anchor="${D.mean >= D.med ? 'end' : 'start'}" class="stl-tmed">median ${num(D.med)}</text>
          ${pos.map(([x, y], i) => `<circle cx="${x.toFixed(1)}" cy="${sy(y).toFixed(1)}" r="4.6" data-i="${i}" class="stl-dot${far.some(([j]) => j === i) ? ' far' : ''}"/>`).join('')}
          ${z ? far.map(([i, zz]) => `<text x="${pos[i][0]}" y="${sy(pos[i][1]) - 9}" text-anchor="middle" class="stl-z">z ${zz > 0 ? '+' : ''}${zz.toFixed(1)}</text>`).join('') : ''}
          <line x1="${X0}" y1="${base}" x2="${X1}" y2="${base}" class="stl-axis"/>${[40, 50, 60, 70, 80, 90, 100].map((v) => `<text x="${xOf(v)}" y="${base + 24}" text-anchor="middle" class="stl-tick">${v}</text>`).join('')}${bx}
        </svg>
        <div class="stl-stats"><div><b class="m">${num(D.mean, 3)}</b><small>Mean</small></div><div><b class="d">${num(D.med)}</b><small>Median</small></div><div><b>${D.mode}</b><small>Mode</small></div><div><b class="s">${D.sd.toFixed(1)}</b><small>Std dev</small></div></div>
        <p class="stl-say">${say(D)}</p>`;
      st.set([['Scores', String(n)], ['Range', `${D.min} to ${D.max}`], ['Middle half (IQR)', `${num(D.q1)} to ${num(D.q3)}`]]);
      if (start && Math.abs(D.mean - start.mean) >= 0.5 && Math.abs(D.med - start.med) < 0.01) api.check(0);
      if (D.mean - D.med >= 1) api.check(1);
      if (far.length) api.check(2);
      if (D.sd < 5) api.check(3);
    }
    function say(D) {
      const gap = D.mean - D.med;
      if (Math.abs(gap) < 0.6) return `The mean and median are about the same (${num(D.mean, 3)} and ${num(D.med)}): the scores are balanced on both sides. About 68% are between ${num(D.mean - D.sd, 3)} and ${num(D.mean + D.sd, 3)}.`;
      return `The mean is ${gap > 0 ? 'above' : 'below'} the median by ${num(Math.abs(gap), 2)}: a few ${gap > 0 ? 'high' : 'low'} scores pull the mean toward them, but the median only cares about the middle. For data like this, the median describes a typical student better.`;
    }
    host.addEventListener('pointerdown', (e) => { const c = e.target.closest('.stl-dot'); if (!c) return; dragI = +c.dataset.i; start = start || describe(data); host.setPointerCapture && host.setPointerCapture(e.pointerId); e.preventDefault(); });
    host.addEventListener('pointermove', (e) => {
      if (dragI < 0) return;
      const svg = host.querySelector('svg'), r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * 370;
      const v = Math.max(lo, Math.min(hi, vOf(x))); if (v !== data[dragI]) { data[dragI] = v; render(); }
    });
    const stop = () => { dragI = -1; }; host.addEventListener('pointerup', stop); host.addEventListener('pointercancel', stop);
    const remake = () => { data = makeData(shape, n, seed); start = null; render(); };
    const g = group(panel, 'Data');
    const sh = row(g, 'lab-chips');
    Object.entries(SHAPES).forEach(([k, t]) => button(sh, t, () => { shape = k; remake(); sh.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === t))); }, 'chip'));
    sh.querySelector('button').setAttribute('aria-pressed', 'true');
    slider(panel, { label: 'Sample size', min: 10, max: 100, step: 5, value: n, fmt: (v) => `${v} scores`, onInput: (v) => { n = v; remake(); } });
    const r1 = row(panel, 'lab-row-btns');
    const bb = button(r1, 'Box plot', () => { box = !box; bb.setAttribute('aria-pressed', String(box)); render(); });
    const zb = button(r1, 'z-scores', () => { z = !z; zb.setAttribute('aria-pressed', String(z)); render(); });
    button(r1, 'New class', () => { seed++; remake(); });
    panel.appendChild(el('p', 'lab-note', 'Drag any dot. Mean = total ÷ count; median = the middle score; SD = how far scores usually are from the mean.'));
    const st = stats(panel);
    render();
    return {
      state: () => { const D = describe(data); return `statistics: ${n} scores, mean ${num(D.mean, 3)}, median ${num(D.med)}, mode ${D.mode}, SD ${D.sd.toFixed(1)}, range ${D.min} to ${D.max}`; },
      destroy: () => host.remove(),
    };
  },
};

export const STUDYMATH = [wordLab, statsLab];
