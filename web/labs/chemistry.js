/* Chemistry labs: balance an equation yourself (Cassie checks every atom), mix acid and
   base and watch the pH, and build an atom from protons, neutrons and electrons. */
import { INK, DIM, FAINT, GRID, C, el, esc, num, canvas, clock, drag, group, slider, seg, button, row, stats, stepper, line, dot, text, arrow, gcd, overlay } from './kit.js';
import { viewSwitch } from './bench3d.js';
import { ATOMIC_MASS } from './elements.js';

/* ---------------- Balancing equations ---------------- */
// "Ca(OH)2" → { Ca: 1, O: 2, H: 2 }; also [ ], hydrates (CuSO4·5H2O) and leading numbers
export function atoms(formula) {
  const s = formula.replace(/\s+/g, '').replace(/\^?\d*[+-]$/, '');
  const parts = s.split(/[·.*]/);
  const total = {};
  for (const part of parts) {
    const m = /^(\d+)(.*)$/.exec(part);
    const mult = m ? +m[1] : 1, body = m ? m[2] : part;
    let i = 0;
    const group2 = () => {
      const out = {};
      while (i < body.length) {
        const ch = body[i];
        if (ch === '(' || ch === '[') {
          i++;
          const inner = group2();
          if (body[i] !== ')' && body[i] !== ']') throw new Error(`A bracket isn’t closed in ${formula}.`);
          i++;
          const n = /^\d+/.exec(body.slice(i)); const k = n ? +n[0] : 1; if (n) i += n[0].length;
          for (const e in inner) out[e] = (out[e] || 0) + inner[e] * k;
        } else if (ch === ')' || ch === ']') return out;
        else {
          const e = /^[A-Z][a-z]?/.exec(body.slice(i));
          if (!e) throw new Error(`I can’t read “${body.slice(i, i + 3)}” in ${formula}. Elements start with a capital: Na, Cl, O.`);
          i += e[0].length;
          const n = /^\d+/.exec(body.slice(i)); const k = n ? +n[0] : 1; if (n) i += n[0].length;
          out[e[0]] = (out[e[0]] || 0) + k;
        }
      }
      return out;
    };
    const got = group2();
    if (i < body.length) throw new Error(`There’s an extra bracket in ${formula}.`);
    for (const e in got) total[e] = (total[e] || 0) + got[e] * mult;
  }
  if (!Object.keys(total).length) throw new Error('A formula is empty.');
  return total;
}
export function parseEquation(src) {
  const sides = src.split(/->|→|⟶|=>|=/);
  if (sides.length !== 2) throw new Error('Write it with an arrow: H2 + O2 -> H2O');
  // (numbers already in front are dropped: you set those yourself)
  const split = (side) => side.split('+').map((t) => t.trim().replace(/^\d+\s*(?=[A-Z(\[])/, '')).filter(Boolean);
  const left = split(sides[0]), right = split(sides[1]);
  if (!left.length || !right.length) throw new Error('Both sides need something.');
  return { left, right, all: [...left, ...right].map(atoms) };
}
// the smallest whole numbers that balance it (null if there's no single answer)
export function balance(eq) {
  const species = eq.all, nL = eq.left.length, elems = [...new Set(species.flatMap((s) => Object.keys(s)))];
  const F = (n, d = 1) => { if (d < 0) { n = -n; d = -d; } const g = gcd(n, d); return [n / g, d / g]; };
  const sub = (a, b) => F(a[0] * b[1] - b[0] * a[1], a[1] * b[1]), mul = (a, b) => F(a[0] * b[0], a[1] * b[1]), div = (a, b) => F(a[0] * b[1], a[1] * b[0]);
  const M = elems.map((e) => species.map((s, j) => F((s[e] || 0) * (j < nL ? 1 : -1))));
  const cols = species.length, pivots = [];
  let r = 0;
  for (let c = 0; c < cols && r < M.length; c++) {
    let p = r; while (p < M.length && M[p][c][0] === 0) p++;
    if (p === M.length) continue;
    [M[r], M[p]] = [M[p], M[r]];
    const pv = M[r][c];
    M[r] = M[r].map((v) => div(v, pv));
    for (let i = 0; i < M.length; i++) if (i !== r && M[i][c][0] !== 0) { const f = M[i][c]; M[i] = M[i].map((v, j) => sub(v, mul(f, M[r][j]))); }
    pivots.push(c); r++;
  }
  const free = [...Array(cols).keys()].filter((c) => !pivots.includes(c));
  if (free.length !== 1) return null;
  const x = Array(cols).fill(null);
  x[free[0]] = [1, 1];
  pivots.forEach((c, i) => { x[c] = F(-M[i][free[0]][0], M[i][free[0]][1]); });
  const L = x.reduce((l, v) => (l * v[1]) / gcd(l, v[1]), 1);
  let ints = x.map((v) => (v[0] * L) / v[1]);
  if (ints.every((v) => v <= 0)) ints = ints.map((v) => -v);
  if (ints.some((v) => v <= 0)) return null;
  const g = ints.reduce((a, b) => gcd(a, b));
  return ints.map((v) => v / g);
}
const sub2 = (f) => esc(f).replace(/(\d+)/g, (m, d, off, all) => (off > 0 && /[A-Za-z)\]]/.test(all[off - 1]) ? `<sub>${d}</sub>` : m));
const EXAMPLES = [
  ['Water', 'H2 + O2 -> H2O'], ['Burning methane', 'CH4 + O2 -> CO2 + H2O'], ['Rust', 'Fe + O2 -> Fe2O3'],
  ['Photosynthesis', 'CO2 + H2O -> C6H12O6 + O2'], ['Respiration', 'C6H12O6 + O2 -> CO2 + H2O'], ['Neutralising', 'NaOH + H2SO4 -> Na2SO4 + H2O'],
  ['Metal + acid', 'Al + HCl -> AlCl3 + H2'], ['Tricky one', 'KMnO4 + HCl -> KCl + MnCl2 + H2O + Cl2'],
];
// standard atomic weights (IUPAC, conventional values, g/mol), for moles and yields
// (v370) every element's weight, so any reaction can be worked out (labs/elements.js)
const molarMass = (atoms) => { let m = 0; for (const e in atoms) { if (!ATOMIC_MASS[e]) return null; m += ATOMIC_MASS[e] * atoms[e]; } return m; };
const balanceLab = {
  id: 'balance', name: 'Equation balancer', subject: 'chemistry', levels: ['hs', 'college'], topic: 'balancing chemical equations and conservation of mass',
  blurb: 'Set the numbers in front yourself. Cassie counts every atom on both sides.',
  words: 'balance chemical equation coefficients reaction atoms conservation stoichiometry',
  icon: '<path d="M24 8v32M10 40h28"/><path d="M8 14h32"/><path d="M8 14l-4 12h8zM40 14l-4 12h8z"/><circle cx="24" cy="8" r="2"/>',
  tries: ['Balance water (H₂ + O₂ → H₂O) yourself', 'Balance burning methane yourself', 'Balance photosynthesis yourself', 'Find the limiting reactant and the most product you can make'],
  hints: ['Count the O atoms: 2 on the left, 1 on the right. Make the right side 2 H₂O, then fix the H on the left.', 'Balance C first, then H, and leave O for last, O₂ is easy to adjust because it is on its own.', 'Glucose (C₆H₁₂O₆) has 6 carbons, so start with 6 CO₂. Then balance H with water, and O with O₂ last.', 'Balance an equation first. Then type the grams of each reactant: the one that runs out first is the limiting reactant.'],
  about: 'Atoms are never created or destroyed in a chemical reaction (the law of conservation of mass), so every element must appear the same number of times on both sides.\nYou may only change the coefficients, the big numbers in front. Changing the small subscripts would turn a substance into a different one (H₂O₂ is hydrogen peroxide, not water).\nCassie’s answer solves the atom counts as simultaneous equations and gives the smallest whole numbers.\nLimiting reactant: grams are turned into moles with standard atomic weights (H 1.008, C 12.011, O 15.999 g/mol and so on). Each reactant’s moles divided by its number in front says how many times the reaction could run; the smallest is the limiting reactant, and the theoretical yield is that many runs of the product. Real reactions usually make less than the theoretical yield.',
  mount({ stage, panel, api }) {
    let src = EXAMPLES[0][1], eq = null, coef = [], answer = null, peeked = false, err = '';
    const grams = {}; let prodJ = -1;
    const box = el('div', 'lab-balance');
    stage.appendChild(box);
    function load(text) {
      src = text; peeked = false;
      try { eq = parseEquation(text); err = ''; answer = balance(eq); coef = eq.all.map(() => 1); }
      catch (e) { eq = null; err = e.message; }
      render();
    }
    const count = (side) => {
      const out = {};
      eq.all.forEach((s, j) => { if ((j < eq.left.length) !== (side === 'L')) return; for (const e in s) out[e] = (out[e] || 0) + s[e] * coef[j]; });
      return out;
    };
    function render() {
      if (!eq) { box.innerHTML = `<p class="lab-err">${esc(err)}</p>`; st.set([]); return; }
      const L = count('L'), R = count('R'), elems = [...new Set([...Object.keys(L), ...Object.keys(R)])];
      const ok = elems.every((e) => (L[e] || 0) === (R[e] || 0));
      const term = (f, j) => `<span class="lab-term"><span class="lab-coef"><button type="button" data-j="${j}" data-d="1" aria-label="More ${esc(f)}">▲</button><b>${coef[j]}</b><button type="button" data-j="${j}" data-d="-1" aria-label="Fewer ${esc(f)}" ${coef[j] <= 1 ? 'disabled' : ''}>▼</button></span><span class="lab-formula">${sub2(f)}</span></span>`;
      const side = (list, off) => list.map((f, i) => term(f, i + off)).join('<span class="lab-plus">+</span>');
      box.innerHTML = `<div class="lab-eq">${side(eq.left, 0)}<span class="lab-arrow">→</span>${side(eq.right, eq.left.length)}</div>
        <p class="lab-verdict ${ok ? 'ok' : ''}">${ok ? (answer && coef.join() !== answer.join() && coef.every((c, j) => c % answer[j] === 0) ? 'Balanced, but you can make the numbers smaller.' : 'Balanced! Every atom on the left is on the right.') : 'Not balanced yet. Tap ▲ ▼ to change the numbers.'}</p>
        <table class="lab-atoms"><tr><th>Atom</th><th>Left</th><th>Right</th><th></th></tr>${elems.map((e) => `<tr class="${(L[e] || 0) === (R[e] || 0) ? 'ok' : 'off'}"><td>${e}</td><td>${L[e] || 0}</td><td>${R[e] || 0}</td><td>${(L[e] || 0) === (R[e] || 0) ? '✓' : '✗'}</td></tr>`).join('')}</table>`;
      st.set([['Cassie’s answer', peeked ? (answer ? eq.left.map((f, j) => `${answer[j] > 1 ? answer[j] : ''}${f}`).join(' + ') + ' → ' + eq.right.map((f, j) => `${answer[j + eq.left.length] > 1 ? answer[j + eq.left.length] : ''}${f}`).join(' + ') : 'This one can’t be balanced in just one way.') : 'hidden. Try it first']]);
      if (ok) limitStep(); // (v226: once it balances, how much product)
      if (ok && !peeked) {
        const n = src.replace(/\s+/g, '');
        if (n === 'H2+O2->H2O') api.check(0);
        if (n === 'CH4+O2->CO2+H2O') api.check(1);
        if (n === 'CO2+H2O->C6H12O6+O2') api.check(2);
      }
    }
    // the limiting reactant: grams → moles → how many times the reaction can run → the most product
    function limitStep() {
      const nl = eq.left.length, sec = el('section', 'lab-limit');
      if (prodJ < nl || prodJ >= eq.all.length) prodJ = nl; // (v370: a product picked in another equation is not one of this one's)
      sec.innerHTML = `<h4>Limiting reactant</h4><p class="lab-note">Type the grams of each reactant you have.</p><div class="lab-limit-in"></div><label class="lab-limit-prod"><span>Product</span><select aria-label="Which product"></select></label><ol class="lab-limit-work" aria-live="polite"></ol>`;
      const ins = sec.querySelector('.lab-limit-in');
      eq.left.forEach((f, j) => { const l = el('label', 'lab-limit-row'); l.innerHTML = `<span>${sub2(f)}</span><input type="number" min="0" step="any" inputmode="decimal" aria-label="Grams of ${esc(f)}"><i>g</i>`; const inp = l.querySelector('input'); inp.dataset.j = String(j); if (grams[f] != null) inp.value = grams[f]; inp.addEventListener('input', () => { grams[f] = inp.value; work(); }); ins.appendChild(l); });
      const sel = sec.querySelector('select');
      eq.right.forEach((f, i) => { const o = document.createElement('option'); o.value = String(nl + i); o.textContent = f; if (nl + i === prodJ) o.selected = true; sel.appendChild(o); });
      sel.addEventListener('change', () => { prodJ = +sel.value; work(); });
      box.appendChild(sec);
      function work() {
        const ol = sec.querySelector('.lab-limit-work'), lines = [];
        const rows = eq.left.map((f, j) => ({ f, j, M: molarMass(eq.all[j]), g: parseFloat(grams[f]) }));
        const Mp = molarMass(eq.all[prodJ]), pf = eq.all.length > prodJ ? (eq.left.concat(eq.right))[prodJ] : '';
        if (rows.some((r) => r.M == null) || Mp == null) { ol.innerHTML = '<li>Cassie doesn’t know the atomic weight of an element here yet.</li>'; return; }
        if (rows.some((r) => !(r.g > 0))) { ol.innerHTML = '<li>Type a mass above 0 for every reactant.</li>'; sec.dataset.limiting = ''; return; }
        rows.forEach((r) => { r.mol = r.g / r.M; r.runs = r.mol / coef[r.j]; lines.push(`${esc(r.f)}: ${num(r.g)} g ÷ ${r.M.toFixed(3)} g/mol = ${num(r.mol)} mol; ÷ ${coef[r.j]} = ${num(r.runs)} runs`); });
        const lim = rows.reduce((a, b) => (b.runs < a.runs ? b : a)), mol = lim.runs * coef[prodJ], g = mol * Mp;
        lines.push(`Limiting reactant: <b>${esc(lim.f)}</b> (it allows the fewest runs)`);
        lines.push(`${esc(pf)}: ${num(lim.runs)} runs × ${coef[prodJ]} = ${num(mol)} mol × ${Mp.toFixed(3)} g/mol = <b class="lab-yield">${g.toFixed(1)} g</b> (theoretical yield)`);
        ol.innerHTML = lines.map((x) => `<li>${x}</li>`).join('');
        sec.dataset.limiting = lim.f; sec.dataset.yield = g.toFixed(2);
        if (!peeked) api.check(3);
      }
      work();
    }
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-j]');
      if (!b) return;
      const j = +b.dataset.j; coef[j] = Math.max(1, Math.min(30, coef[j] + +b.dataset.d));
      render();
    });
    const g = group(panel, 'Equation');
    const input = el('input', 'lab-input'); input.value = src; input.spellcheck = false; input.setAttribute('aria-label', 'Chemical equation');
    g.appendChild(input);
    input.addEventListener('change', () => load(input.value));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') load(input.value); });
    const ex = row(g, 'lab-chips');
    EXAMPLES.forEach(([n, t]) => button(ex, n, () => { input.value = t; load(t); }, 'chip'));
    const r1 = row(panel, 'lab-row-btns');
    button(r1, 'Show Cassie’s answer', () => { peeked = true; render(); });
    button(r1, 'Start again', () => { if (eq) { coef = eq.all.map(() => 1); peeked = false; render(); } });
    panel.appendChild(el('p', 'lab-note', 'Only change the big numbers in front. Changing the small ones would make a different chemical.'));
    const st = stats(panel);
    load(src);
    return {
      state: () => (eq ? `balancing ${src}; my numbers in front are ${eq.left.concat(eq.right).map((f, j) => `${coef[j]} ${f}`).join(', ')} - ${(() => { const L = count('L'), R = count('R'); const bad = [...new Set([...Object.keys(L), ...Object.keys(R)])].filter((e2) => (L[e2] || 0) !== (R[e2] || 0)); return bad.length ? `not balanced yet (${bad.map((e2) => `${e2}: ${L[e2] || 0} left, ${R[e2] || 0} right`).join('; ')})` : 'balanced'; })()}` : `I typed “${src}” but it can't be read: ${err}`),
      destroy: () => box.remove(),
    };
  },
};

/* ---------------- pH ---------------- */
// typical values (real samples vary a little)
const SCALE = [[0.8, 'Battery acid'], [2.2, 'Lemon juice'], [2.6, 'Cola'], [3.0, 'Vinegar'], [5, 'Black coffee'], [6.7, 'Milk'], [7, 'Pure water'], [7.4, 'Blood'], [8.3, 'Baking soda'], [10, 'Soap'], [11.5, 'Ammonia'], [12.8, 'Bleach']];
function universal(pH) {
  const stops = [[0, [220, 30, 40]], [3, [240, 110, 40]], [5, [245, 200, 50]], [7, [80, 170, 70]], [9, [40, 120, 200]], [11, [70, 60, 170]], [14, [110, 40, 130]]];
  for (let i = 1; i < stops.length; i++) if (pH <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i], t = (pH - a) / (b - a); return `rgb(${ca.map((v, k) => Math.round(v + (cb[k] - v) * t)).join(',')})`; }
  return 'rgb(110,40,130)';
}
const INDICATORS = {
  universal: ['Universal', universal],
  phenol: ['Phenolphthalein', (pH) => (pH < 8.2 ? 'rgba(240,240,250,.35)' : `rgba(230,60,160,${Math.min(0.9, 0.25 + (pH - 8.2) * 0.35)})`)],
  litmus: ['Litmus', (pH) => (pH < 4.5 ? 'rgb(200,50,60)' : pH > 8.3 ? 'rgb(60,90,200)' : 'rgb(130,70,150)')],
};
const phLab = {
  id: 'ph', name: 'pH mixer', subject: 'chemistry', levels: ['hs', 'grad'], topic: 'acids, bases, neutralisation and the pH scale',
  blurb: 'Drip acid or base into water, watch the colour change and the pH move.',
  words: 'ph acid base alkali neutral neutralisation indicator titration litmus',
  icon: '<path d="M14 8h20M16 8v8l-8 22a3 3 0 0 0 3 4h26a3 3 0 0 0 3-4L32 16V8"/><path d="M12 30h24"/><circle cx="21" cy="35" r="1.5"/><circle cx="28" cy="33" r="1.5"/>',
  tries: ['Make it exactly neutral: pH 7.0 (±0.1): using both acid and base', 'Turn phenolphthalein pink', 'Make it as acidic as lemon juice (pH 2)', 'Indicator paper: sort all 8 household liquids into acid, neutral and base'],
  hints: ['Add some acid, then the same amount of base. Equal volumes of the same strength cancel exactly. Near 7 the pH jumps fast, so use drops.', 'Choose Phenolphthalein as the indicator, then add base until the pH is above about 8.6.', 'Add acid a few mL at a time until the pH reads 2. Each step of 1 on the pH scale is 10 times more acidic.', 'Open the Indicator paper round. Dip each liquid, look at the paper: red, orange and yellow are acids, green is neutral, blue and purple are bases.'],
  about: 'Hydrochloric acid and sodium hydroxide are strong: they split up completely in water. Both are 0.1 mol/L.\nThe pH comes from pH = −log₁₀[H⁺], including water’s own ions (Kw = 1.0 × 10⁻¹⁴, true at 25 °C).\nIndicators: phenolphthalein is colourless below pH 8.2 and pink above it; litmus is red below about 4.5 and blue above about 8.3; universal-indicator colours vary a little between brands.\nThe everyday examples are typical values, real lemons, soaps and colas vary.\nIndicator paper: universal indicator paper takes the colour of the scale at the liquid’s pH (the same typical values as the scale: real samples vary). Below 7 is acidic, 7 is neutral, above 7 is basic. Liquids too close to 7 to call by eye, like milk, are left out.',
  mount({ stage, panel, api }) {
    const V0 = 50, M = 0.1;
    let Va = 0, Vb = 0, ind = 'universal', hist = [[0, 7]], drop = null;
    const pH = () => {
      const V = V0 + Va + Vb, d = (M * (Va - Vb)) / V; // strong acid − strong base, mol/L
      const h = d / 2 + Math.sqrt((d / 2) ** 2 + 1e-14);
      return -Math.log10(h);
    };
    // the acid and base bottles: tap one for a drop, or drag it over the beaker and hold to pour
    const bottles = { acid: { home: null, at: null, color: '#ff8c78', label: 'acid' }, base: { home: null, at: null, color: '#8caaff', label: 'base' } };
    let geoB = null, pouring = null, pourT = 0, V = null;
    function bottle(ctx, b, tilt) {
      const [x, y] = b.at || b.home;
      ctx.save(); ctx.translate(x, y); ctx.rotate(tilt);
      ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.strokeStyle = INK; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(-14, -18, 28, 36, 5); ctx.fill(); ctx.stroke();
      ctx.fillStyle = b.color; ctx.fillRect(-11, -4, 22, 19);
      ctx.fillStyle = INK; ctx.fillRect(-5, -26, 10, 8);
      ctx.restore();
      text(ctx, b.label, x, y + 32, DIM, 'center');
    }
    const cv = canvas(stage, (ctx, w, h) => {
      // (v370) the beaker and the scale sit together in the middle, above the Drip buttons
      const foot = 64, H2 = h - foot, p = pH(), bw = Math.min(170, w * 0.32), sw = 18, labW = w - (bw + 80 + sw) > 190 ? 130 : 0;
      const total = bw + 80 + sw + (labW ? 12 + labW : 0), bx = Math.max(16, (w - total) / 2), by = 110, bh = Math.max(60, Math.min(240, H2 - 160));
      bottles.acid.home = [bx + 22, 40]; bottles.base.home = [bx + bw - 22, 40];
      geoB = { bx, by, bw, bh };
      const fill = Math.min(1, (V0 + Va + Vb) / 250);
      if (V && V.scene && V.scene.update) {
        // in 3D: a glass beaker and two reagent bottles you can pick up and tip
        const tilt = (k) => (pouring === k ? 1.9 : bottles[k].at ? 0.4 : 0);
        V.scene.update({ geo: geoB, fill, pH: p, color: INDICATORS[ind][1](p), bottles: { acid: { ...bottles.acid, tilt: tilt('acid') }, base: { ...bottles.base, tilt: tilt('base') } }, drop: drop ? { x: drop.x || bx + bw / 2, y: by - 30 + drop.t * (bh * (1 - fill) + 20) } : null });
      } else {
        ['acid', 'base'].forEach((k) => bottle(ctx, bottles[k], pouring === k ? 1.9 : bottles[k].at ? 0.4 : 0));
        // the beaker
        ctx.fillStyle = INDICATORS[ind][1](p);
        ctx.fillRect(bx + 4, by + bh * (1 - fill), bw - 8, bh * fill - 4);
        ctx.strokeStyle = INK; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(bx, by - 10); ctx.lineTo(bx, by + bh); ctx.lineTo(bx + bw, by + bh); ctx.lineTo(bx + bw, by - 10); ctx.stroke();
        for (let k = 1; k <= 4; k++) { const y = by + bh - (bh * k) / 5; line(ctx, [[bx + bw - 16, y], [bx + bw - 4, y]], DIM, 1); text(ctx, k * 50 + ' mL', bx + bw + 6, y + 4, DIM); }
        if (drop) { dot(ctx, drop.x || bx + bw / 2, by - 30 + drop.t * (bh * (1 - fill) + 20), 6, drop.color); }
        text(ctx, `pH ${p.toFixed(2)}`, bx + bw / 2, by + bh + 34, INK, 'center');
      }
      // the scale, with everyday things
      const sx = bx + bw + 80, sh = H2 - 60, Y = (v) => 30 + (sh * v) / 14;
      for (let v = 0; v < 14; v += 0.25) { ctx.fillStyle = universal(v); ctx.fillRect(sx, Y(v), sw, sh / 56 + 1); }
      for (let v = 0; v <= 14; v += 2) text(ctx, String(v), sx - 6, Y(v) + 4, DIM, 'right');
      if (labW) { let last = -1e9; SCALE.forEach(([v, n]) => { const ly = Math.max(Y(v), last + 15); last = ly; line(ctx, [[sx + sw, Y(v)], [sx + sw + 6, Y(v)], [sx + sw + 10, ly]], DIM, 1); text(ctx, n, sx + sw + 13, ly + 4, DIM); }); } // (never on top of each other)
      ctx.fillStyle = INK; ctx.beginPath(); ctx.moveTo(sx - 2, Y(p)); ctx.lineTo(sx - 14, Y(p) - 7); ctx.lineTo(sx - 14, Y(p) + 7); ctx.fill();
      text(ctx, 'acid', sx + sw / 2, 22, DIM, 'center'); text(ctx, 'base', sx + sw / 2, H2 - 12, DIM, 'center');
      // the path so far: pH against acid/base added
      if (hist.length > 1 && w > 640) {
        const gx = w - 220, gy = 40, gw = 200, gh = 140, xs = hist.map((q) => q[0]), lo = Math.min(-10, ...xs), hi = Math.max(10, ...xs);
        ctx.strokeStyle = GRID; ctx.strokeRect(gx, gy, gw, gh);
        line(ctx, hist.map(([x, v]) => [gx + ((x - lo) / (hi - lo)) * gw, gy + (v / 14) * gh]), C.gold, 2);
        text(ctx, '← acid   added   base →', gx + gw / 2, gy + gh + 16, DIM, 'center');
      }
    });
    const fall = clock((dt) => { if (!drop) return false; drop.t += dt * 3; if (drop.t >= 1) { drop = null; cv.redraw(); return false; } cv.redraw(); return true; });
    function add(acid, mL) {
      if (acid) Va += mL; else Vb += mL;
      Va = Math.round(Va * 100) / 100; Vb = Math.round(Vb * 100) / 100;
      hist.push([Vb - Va, pH()]); if (hist.length > 300) hist.shift();
      const from = pouring && bottles[pouring].at;
      drop = { t: 0, x: from ? Math.min(geoB.bx + geoB.bw - 10, Math.max(geoB.bx + 10, from[0] - 20)) : null, color: acid ? 'rgba(255,140,120,.9)' : 'rgba(140,170,255,.9)' }; fall.start();
      report();
    }
    function report() {
      const p = pH();
      st.set([['pH', p.toFixed(2)], ['It is', p < 6.9 ? 'acidic' : p > 7.1 ? 'basic (alkaline)' : 'neutral'], ['Acid added (0.1 M HCl)', `${num(Va)} mL`], ['Base added (0.1 M NaOH)', `${num(Vb)} mL`], ['H⁺ concentration', `${num(Math.pow(10, -p))} mol/L`]]);
      if (Va > 0 && Vb > 0 && Math.abs(p - 7) <= 0.1) api.check(0);
      if (ind === 'phenol' && p > 8.6) api.check(1);
      if (Math.abs(p - 2) <= 0.1) api.check(2);
      cv.redraw();
    }
    const ga = group(panel, 'Acid (hydrochloric, 0.1 M)'), ra = row(ga, 'lab-row-btns');
    button(ra, '+ 1 drop', () => add(true, 0.05)); button(ra, '+ 1 mL', () => add(true, 1)); button(ra, '+ 10 mL', () => add(true, 10));
    const gb = group(panel, 'Base (sodium hydroxide, 0.1 M)'), rb = row(gb, 'lab-row-btns');
    button(rb, '+ 1 drop', () => add(false, 0.05)); button(rb, '+ 1 mL', () => add(false, 1)); button(rb, '+ 10 mL', () => add(false, 10));
    seg(group(panel, 'Indicator'), { options: Object.entries(INDICATORS).map(([k, [n]]) => [k, n]), value: ind, onChange: (v) => { ind = v; report(); } });
    button(row(panel, 'lab-row-btns'), 'Fresh water', () => { Va = Vb = 0; hist = [[0, 7]]; report(); });
    // pick a bottle up and pour: over the beaker it pours a drop at a time, faster the longer you hold
    const which = (p) => ['acid', 'base'].find((k) => { const [x, y] = bottles[k].home || [-99, -99]; return Math.abs(p.x - x) < 24 && Math.abs(p.y - y) < 30; });
    let held = null, heldMoved = false, start = null;
    const pourTick = clock((dt) => {
      if (!pouring) return false;
      pourT += dt;
      if (pourT > Math.max(0.06, 0.35 - (held ? held.t : 0) * 0.05)) { pourT = 0; add(pouring === 'acid', 0.05 * (1 + Math.floor((held ? held.t : 0) / 2))); }
      if (held) held.t += dt;
      return true;
    });
    drag(cv.c, {
      down(p) { const k = which(p); if (!k) return false; held = { k, t: 0 }; heldMoved = false; start = p; },
      move(p) {
        if (!held) return;
        if (Math.hypot(p.x - start.x, p.y - start.y) > 6) heldMoved = true;
        bottles[held.k].at = [p.x, p.y];
        const over = geoB && p.x > geoB.bx - 10 && p.x < geoB.bx + geoB.bw + 30 && p.y < geoB.by + 10;
        if (over && !pouring) { pouring = held.k; pourT = 0; pourTick.start(); } else if (!over && pouring) { pouring = null; }
        cv.redraw();
      },
      up() {
        if (held && !heldMoved) add(held.k === 'acid', 0.05); // a tap: one drop
        if (held) bottles[held.k].at = null;
        held = null; pouring = null; pourTick.stop(); cv.redraw();
      },
    });
    // drip straight into the beaker
    const ov = overlay(stage, 'bc'); // (v370: under the beaker and scale, in the middle)
    button(ov, 'Drip acid', () => add(true, 0.05));
    button(ov, 'Drip base', () => add(false, 0.05));
    // Indicator paper: dip it in 8 household liquids (the scale's own values), then sort each one
    const PAPER = SCALE.filter(([, n]) => ['Lemon juice', 'Cola', 'Vinegar', 'Black coffee', 'Pure water', 'Baking soda', 'Soap', 'Ammonia'].includes(n));
    const kindOf = (v) => (v < 7 ? 'acid' : v > 7 ? 'base' : 'neutral');
    const sorted = new Map(), gp = group(panel, 'Indicator paper round');
    const paperBtn = button(row(gp, 'lab-row-btns'), 'Start the paper round', () => { list.hidden = !list.hidden; paperBtn.textContent = list.hidden ? 'Start the paper round' : 'Hide the paper round'; });
    const list = el('ul', 'lab-paper'); list.hidden = true; gp.appendChild(list);
    PAPER.forEach(([v, n]) => {
      const li = el('li', 'lab-paper-row');
      li.innerHTML = `<div class="lab-paper-top"><b></b><span class="lab-paper-strip" aria-hidden="true"></span><span class="lab-paper-say" aria-live="polite"></span></div><div class="lab-row lab-row-btns lab-paper-sort" hidden></div>`;
      li.querySelector('b').textContent = n; li.dataset.liquid = n;
      const strip = li.querySelector('.lab-paper-strip'), say = li.querySelector('.lab-paper-say'), sortRow = li.querySelector('.lab-paper-sort');
      const dip = button(li.querySelector('.lab-paper-top'), 'Dip the paper', () => { strip.style.background = universal(v); strip.classList.add('dipped'); say.textContent = `The paper turns ${v < 3.5 ? 'red' : v < 6 ? 'orange or yellow' : v < 7.5 ? 'green' : v < 10.5 ? 'blue' : 'purple'}. Acid, neutral or base?`; sortRow.hidden = false; dip.hidden = true; });
      [['acid', 'Acid'], ['neutral', 'Neutral'], ['base', 'Base']].forEach(([k, t]) => { const b = button(sortRow, t, () => {
        const ok = kindOf(v) === k; sorted.set(n, ok);
        say.textContent = ok ? `Right: ${n} is ${k === 'acid' ? 'an acid' : k === 'base' ? 'a base' : 'neutral'} (pH about ${v}).` : `Not quite. Look at the colour: ${n} has a pH of about ${v}, so it is ${kindOf(v) === 'acid' ? 'an acid' : kindOf(v) === 'base' ? 'a base' : 'neutral'}.`;
        li.dataset.sorted = ok ? 'right' : 'wrong';
        if (PAPER.every(([, nn]) => sorted.get(nn))) api.check(3);
      }); b.dataset.sort = k; });
      list.appendChild(li);
    });
    panel.appendChild(el('p', 'lab-note', 'The beaker starts with 50 mL of pure water. A drop is 0.05 mL. Tap a bottle for one drop, or drag it over the beaker to pour (hold it there to pour faster).'));
    const st = stats(panel);
    V = viewSwitch(panel, stage, cv, (B) => import('./chem3d.js').then((mod) => mod.ph3d(B)), { pitch: 9 });
    report();
    return { state: () => `50 mL of water with ${num(Va)} mL of 0.1 M hydrochloric acid and ${num(Vb)} mL of 0.1 M sodium hydroxide added; pH ${pH().toFixed(2)}, using ${INDICATORS[ind][0]} indicator`, destroy: () => { fall.stop(); pourTick.stop(); V.destroy(); cv.destroy(); } };
  },
};

/* ---------------- Build an atom ---------------- */
// [symbol, name, neutrons in the most common isotope, neutrons of every stable isotope]
const ELEMENTS = [null, ['H', 'Hydrogen', 0, [0, 1]], ['He', 'Helium', 2, [1, 2]], ['Li', 'Lithium', 4, [3, 4]], ['Be', 'Beryllium', 5, [5]], ['B', 'Boron', 6, [5, 6]],
  ['C', 'Carbon', 6, [6, 7]], ['N', 'Nitrogen', 7, [7, 8]], ['O', 'Oxygen', 8, [8, 9, 10]], ['F', 'Fluorine', 10, [10]], ['Ne', 'Neon', 10, [10, 11, 12]],
  ['Na', 'Sodium', 12, [12]], ['Mg', 'Magnesium', 12, [12, 13, 14]], ['Al', 'Aluminium', 14, [14]], ['Si', 'Silicon', 14, [14, 15, 16]], ['P', 'Phosphorus', 16, [16]],
  ['S', 'Sulfur', 16, [16, 17, 18, 20]], ['Cl', 'Chlorine', 18, [18, 20]], ['Ar', 'Argon', 22, [18, 20, 22]], ['K', 'Potassium', 20, [20, 22]], ['Ca', 'Calcium', 20, [20, 22, 23, 24, 26, 28]]];
const shellsOf = (e) => { const cap = [2, 8, 8, 8], out = []; for (const c of cap) { if (e <= 0) break; out.push(Math.min(c, e)); e -= c; } return out; };
const atomLab = {
  id: 'atom', name: 'Build an atom', subject: 'chemistry', levels: ['hs', 'grad'], topic: 'atomic structure: protons, neutrons, electrons, isotopes and ions',
  blurb: 'Add protons, neutrons and electrons. See which element, isotope or ion you made.',
  words: 'atom proton neutron electron isotope ion element periodic table nucleus shell',
  icon: '<circle cx="24" cy="24" r="4"/><ellipse cx="24" cy="24" rx="19" ry="8"/><ellipse cx="24" cy="24" rx="19" ry="8" transform="rotate(60 24 24)"/><ellipse cx="24" cy="24" rx="19" ry="8" transform="rotate(-60 24 24)"/>',
  tries: ['Build carbon-12', 'Make a negative ion (more electrons than protons)', 'Build oxygen-18, a heavy but stable oxygen'],
  hints: ['Carbon has 6 protons. “Carbon-12” means protons + neutrons = 12. A neutral atom has as many electrons as protons.', 'Add one more electron than there are protons. The atom gets a negative charge.', 'Oxygen has 8 protons. Oxygen-18 needs 18 − 8 neutrons.'],
  about: 'The number of protons decides the element. Protons + neutrons = the mass number (carbon-12, carbon-14…). Atoms of one element with different numbers of neutrons are isotopes.\nThis is the Bohr model: electrons are drawn in shells holding 2, 8, 8 and then 2 (correct for the first 20 elements, hydrogen to calcium). Real electrons are spread in clouds (orbitals), not neat circles.\n“Stable” means the isotope is not known to decay; calcium-48 does decay, but so slowly (half-life about 6 × 10¹⁹ years) that it is treated as stable. Real ions rarely have charges bigger than about ±3.',
  mount({ stage, panel, api }) {
    let Z = 6, N = 6, E = 6, spin = 0, V = null;
    const cv = canvas(stage, (ctx, w, h) => {
      const cx = w * 0.42, cy = h / 2, R = Math.min(w * 0.4, h * 0.45);
      // the shells, with their electrons going round
      const sh = shellsOf(E);
      const in3d = !!(V && V.scene && V.scene.update);
      if (!in3d) sh.forEach((n, i) => {
        const r = R * (0.32 + 0.2 * i);
        ctx.strokeStyle = FAINT; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
        for (let k = 0; k < n; k++) { const a = spin * (1 - i * 0.18) + (k / n) * Math.PI * 2; dot(ctx, cx + Math.cos(a) * r, cy + Math.sin(a) * r, 5, C.blue); }
      });
      // the nucleus: protons and neutrons packed together
      const total = Z + N, pr = Math.max(3.5, Math.min(9, (R * 0.22) / Math.sqrt(Math.max(1, total))));
      const pts = [];
      for (let k = 0; k < total; k++) { const a = k * 2.39996, r = pr * 1.05 * Math.sqrt(k); pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
      // spread protons among the neutrons
      if (!in3d) pts.forEach(([x, y], k) => dot(ctx, x, y, pr, Math.floor(((k + 1) * Z) / Math.max(1, total)) > Math.floor((k * Z) / Math.max(1, total)) ? C.red : '#b8b4aa'));
      // the element's tile
      const el2 = ELEMENTS[Z], tx = w - 130, ty = 24;
      ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.strokeRect(tx, ty, 108, 120);
      if (el2) {
        text(ctx, String(Z), tx + 8, ty + 18, DIM); text(ctx, String(Z + N), tx + 100, ty + 18, DIM, 'right');
        ctx.font = '700 44px -apple-system, Segoe UI, sans-serif'; text(ctx, el2[0], tx + 54, ty + 72, INK, 'center');
        ctx.font = '600 12px -apple-system, Segoe UI, sans-serif'; text(ctx, el2[1], tx + 54, ty + 98, INK, 'center');
        const q = Z - E; if (q) text(ctx, (Math.abs(q) > 1 ? Math.abs(q) : '') + (q > 0 ? '+' : '−'), tx + 102, ty + 40, C.gold, 'right');
      } else text(ctx, 'no protons', tx + 54, ty + 64, DIM, 'center');
      // the tray: drag a particle into the atom (protons and neutrons into the middle, electrons anywhere round it)
      // (always drawn flat on the screen — in 3D too — so the legend stays still when you turn the view)
      tray = [['p', 'proton', C.red], ['n', 'neutron', '#b8b4aa'], ['e', 'electron', C.blue]].map(([k, n2, col], i) => { const x = 24, y = h - 76 + i * 28; if (in3d) { ctx.fillStyle = 'rgba(11,12,16,.55)'; ctx.fillRect(x - 16, y - 13, 108, 26); } dot(ctx, x, y, 10, col); text(ctx, n2, x + 18, y + 4, in3d ? '#f2f2f4' : DIM); return { k, x, y, col }; });
      text(ctx, 'drag into the atom · drag out to remove', 16, h - 96, DIM);
      geoA = { cx, cy, R, nuc: pr * 1.05 * Math.sqrt(Math.max(1, Z + N)) + pr * 1.5, pts, pr, total };
      if (in3d) V.scene.update({ cx, cy, R, Z, N, E, spin, pr, shells: sh, tray, held: heldP });
      else if (heldP) { dot(ctx, heldP.x, heldP.y, heldP.k === 'e' ? 6 : pr + 1, heldP.k === 'p' ? C.red : heldP.k === 'n' ? '#b8b4aa' : C.blue); }
    });
    let tray = [], geoA = null, heldP = null;
    drag(cv.c, {
      down(p) {
        // the tray sits still on the screen: in 3D, test where the finger is on the screen
        const sx = p.sx ?? p.x, sy = p.sy ?? p.y;
        const t = tray.find((q) => Math.hypot(sx - q.x, sy - q.y) < 16);
        if (t) { heldP = { k: t.k, from: 'tray', x: p.x, y: p.y }; return; }
        if (!geoA) return false;
        const d = Math.hypot(p.x - geoA.cx, p.y - geoA.cy);
        if (d < geoA.nuc && Z + N > 0) { // a proton or neutron out of the nucleus (whichever is under the finger)
          let best = -1, bd = Infinity; geoA.pts.forEach(([x, y], k) => { const dd = Math.hypot(p.x - x, p.y - y); if (dd < bd) { bd = dd; best = k; } });
          const isP = Math.floor(((best + 1) * Z) / Math.max(1, geoA.total)) > Math.floor((best * Z) / Math.max(1, geoA.total));
          heldP = { k: isP ? 'p' : 'n', from: 'atom', x: p.x, y: p.y }; if (isP) Z--; else N--; report(); return;
        }
        if (d < geoA.R * 1.05 && E > 0) { heldP = { k: 'e', from: 'atom', x: p.x, y: p.y }; E--; report(); return; }
        return false;
      },
      move(p) { if (heldP) { heldP.x = p.x; heldP.y = p.y; cv.redraw(); } },
      up(p) {
        if (!heldP) return;
        const d = geoA ? Math.hypot(p.x - geoA.cx, p.y - geoA.cy) : Infinity, k = heldP.k;
        const into = k === 'e' ? d < geoA.R * 1.05 : d < Math.max(geoA.nuc, 30);
        if (into) { if (k === 'p') Z = Math.min(20, Z + 1); else if (k === 'n') N = Math.min(30, N + 1); else E = Math.min(28, E + 1); }
        heldP = null; sp.set(Z); sn.set(N); se.set(E); report();
      },
    });
    const tick = clock((dt) => { spin += dt * 0.7; cv.redraw(); return true; });
    const st = stats(panel);
    function report() {
      const e = ELEMENTS[Z], q = Z - E;
      const stable = e ? e[3].includes(N) : false;
      st.set(e ? [['Element', `${e[1]} (${e[0]})`], ['Mass number', `${Z + N} → ${e[1].toLowerCase()}-${Z + N}`], ['Charge', q === 0 ? '0 (a neutral atom)' : `${q > 0 ? '+' : '−'}${Math.abs(q)}: a ${q > 0 ? 'positive ion (cation)' : 'negative ion (anion)'}${Math.abs(q) > 3 ? ' (very unlikely in nature)' : ''}`], ['Nucleus', stable ? 'stable' : 'unstable. It would be radioactive'], ['Electron shells', shellsOf(E).join(', ') || 'none'], ['Most common isotope', `${e[1].toLowerCase()}-${Z + e[2]}`]]
        : [['Element', 'none: the number of protons decides the element']]);
      if (Z === 6 && N === 6 && E === 6) api.check(0);
      if (Z > 0 && E > Z) api.check(1);
      if (Z === 8 && N === 10) api.check(2);
      cv.redraw();
    }
    const g = group(panel, 'Particles');
    const sp = stepper(g, { label: 'Protons', min: 0, max: 20, value: Z, onChange: (v) => { Z = v; report(); } });
    const sn = stepper(g, { label: 'Neutrons', min: 0, max: 30, value: N, onChange: (v) => { N = v; report(); } });
    const se = stepper(g, { label: 'Electrons', min: 0, max: 28, value: E, onChange: (v) => { E = v; report(); } });
    // add particles right on the picture
    const ov = overlay(stage, 'tl');
    [['+ proton', () => { Z = Math.min(20, Z + 1); sp.set(Z); }], ['+ neutron', () => { N = Math.min(30, N + 1); sn.set(N); }], ['+ electron', () => { E = Math.min(28, E + 1); se.set(E); }], ['− electron', () => { E = Math.max(0, E - 1); se.set(E); }]]
      .forEach(([t, f]) => button(ov, t, () => { f(); report(); }));
    const r1 = row(group(panel, 'Quick builds'), 'lab-chips');
    [['Hydrogen', 1, 0, 1], ['Helium-4', 2, 2, 2], ['Carbon-14', 6, 8, 6], ['Sodium ion Na⁺', 11, 12, 10], ['Chloride Cl⁻', 17, 18, 18], ['Calcium', 20, 20, 20]].forEach(([n, z, nn, e]) => button(r1, n, () => { Z = z; N = nn; E = e; sp.set(z); sn.set(nn); se.set(e); report(); }, 'chip'));
    panel.insertBefore(st.el, null);
    V = viewSwitch(panel, stage, cv, (B) => import('./chem3d.js').then((mod) => mod.atom3d(B)), { look: 'dark', pitch: 6 });
    report(); tick.start();
    return {
      state: () => { const e = ELEMENTS[Z]; return `${Z} protons, ${N} neutrons and ${E} electrons${e ? `: that's ${e[1].toLowerCase()}-${Z + N}${Z !== E ? `, an ion with charge ${Z - E > 0 ? '+' : ''}${Z - E}` : ''}, and its nucleus is ${e[3].includes(N) ? 'stable' : 'unstable'}` : ''}`; },
      // parts of the picture the tutor can point at (page coordinates)
      spots: () => {
        const r = cv.c.getBoundingClientRect();
        const at = (x, y) => (cv.c._toScreen ? cv.c._toScreen(x, y) : { x: r.left + x, y: r.top + y });
        const out = tray.map((t) => ({ name: `the ${{ p: 'proton', n: 'neutron', e: 'electron' }[t.k]} in the tray (drag it into the atom)`, x: r.left + t.x, y: r.top + t.y }));
        if (geoA) {
          out.push({ name: 'the nucleus (drop protons and neutrons here)', ...at(geoA.cx, geoA.cy) });
          out.push({ name: 'the electron shells (drop electrons around here)', ...at(geoA.cx + geoA.R * 0.75, geoA.cy) });
        }
        return out;
      },
      destroy: () => { tick.stop(); V.destroy(); cv.destroy(); },
    };
  },
};


/* ---------------- Stoichiometry (v356) ---------------- */
// grams → moles → moles (from the balanced equation) → grams, and the limiting reactant as real molecules
const STOICH = [['Water', 'H2 + O2 -> H2O'], ['Rust', 'Fe + O2 -> Fe2O3'], ['Burning methane', 'CH4 + O2 -> CO2 + H2O'], ['Baking soda + vinegar', 'NaHCO3 + CH3COOH -> CH3COONa + H2O + CO2']];
const ATOM_COLOR = { H: '#ececf2', O: '#e0475a', C: '#5b5b66', N: '#6ea8ff', Fe: '#c47a3a', Na: '#a98bf0', Cl: '#5ad19a', S: '#f2c14e', K: '#8f6be0', Mg: '#7ccf6a', Ca: '#6fbf73', Al: '#b9b9c6', Cu: '#d08a4a', Zn: '#8d96b8', Br: '#a8463a', I: '#8a3fb0', P: '#f0962e', F: '#9be27a', Ag: '#d6d6de', Au: '#e0b84a', Ba: '#46c08a', Li: '#c58cf0', Si: '#d9b88c', Mn: '#9c7ac7', Pb: '#62627a' };
function molSvg(f, faded) { // a molecule as a little cluster of coloured atoms
  const a = atoms(f), list = []; Object.keys(a).forEach((e) => { for (let i = 0; i < Math.min(a[e], 6); i++) list.push(e); });
  const n = list.length, r = 6.5, w = Math.max(16, 7 + n * 8.5);
  return `<svg class="st-mol${faded ? ' left' : ''}" viewBox="0 0 ${w} 16" width="${w}" height="16" aria-hidden="true">${list.map((e, i) => `<circle cx="${7.5 + i * 8.5}" cy="8" r="${r}" fill="${ATOM_COLOR[e] || '#9a9aa6'}" stroke="rgba(0,0,0,.45)" stroke-width="1"/>`).join('')}</svg>`;
}
const stoichLab = {
  id: 'stoich', name: 'Stoichiometry lab', subject: 'chemistry', levels: ['hs', 'college'], topic: 'moles, mole ratios, grams to grams, and the limiting reactant',
  blurb: 'Grams to moles to grams, step by step, and the limiting reactant shown as real molecules.',
  words: 'stoichiometry mole moles molar mass grams limiting reactant excess theoretical yield mole ratio chemistry',
  icon: '<circle cx="12" cy="24" r="6"/><circle cx="36" cy="24" r="6"/><path d="M19 24h10M25 20l4 4-4 4"/><path d="M8 38h32" stroke-dasharray="3 3"/>',
  tries: ['Find how many grams of water 8 g of hydrogen makes', 'Make oxygen the limiting reactant', 'Rust: find the grams of Fe₂O₃ from 56 g of iron', 'Run a reaction with nothing left over', 'Burning methane: find the grams of CO₂ from 16 g of CH₄'],
  hints: ['Pick Water, from H₂ 8 g, to H₂O. Grams ÷ molar mass gives moles; the equation’s numbers give the mole ratio.', 'Give it few O₂ molecules and many H₂ molecules: whatever runs out first is the limiting reactant.', 'Pick Rust, from Fe 56 g, to Fe₂O₃. 4 Fe make 2 Fe₂O₃, so the ratio is 2/4.', 'Match the equation’s ratio exactly, for water 2 H₂ for every 1 O₂.', 'Pick Burning methane, from CH₄ 16 g, to CO₂.'],
  about: 'Chemists count atoms by the mole: 6.022 × 10²³ of them. The molar mass (grams per mole) turns grams into moles.\nThe balanced equation says how many moles react with how many: 2 H₂ + O₂ → 2 H₂O means 2 moles of hydrogen make 2 moles of water. So grams → moles (÷ molar mass) → moles of the other (× the ratio) → grams (× its molar mass).\nThe limiting reactant is the one that runs out first; it decides how much product you get (the theoretical yield).',
  mount({ stage, panel, api }) {
    let src = STOICH[0][1], eq = null, co = [], from = 0, to = 0, grams = 8, have = [];
    const box = el('div', 'st');
    stage.appendChild(box);
    const name = (j) => eq.left.concat(eq.right)[j];
    let err = '';
    function load(text) {
      // (v370) any reaction: one typed in, with any elements (each one's real atomic weight)
      let e2 = null, c2 = null;
      try { e2 = parseEquation(text); } catch (x) { err = x.message; showErr(); return false; }
      const unknown = [...new Set(e2.all.flatMap((a) => Object.keys(a)))].filter((k) => !ATOMIC_MASS[k]);
      if (unknown.length) { err = `${unknown.join(', ')} ${unknown.length > 1 ? 'are not elements' : 'is not an element'}. Element symbols start with a capital: Na, Cl, Fe.`; showErr(); return false; }
      c2 = balance(e2);
      if (!c2) { err = 'This reaction can’t be balanced in just one way. Check the formulas.'; showErr(); return false; }
      err = ''; eq = e2;
      src = text; co = c2;
      from = 0; to = eq.left.length; grams = text === STOICH[0][1] ? 8 : text === STOICH[1][1] ? 56 : text === STOICH[2][1] ? 16 : 10;
      have = eq.left.map((_, j) => Math.min(12, co[j] * 3)); if (text === STOICH[0][1]) have = [6, 4];
      fillSelects(); render(); return true;
    }
    function showErr() { const p = box.querySelector('.lab-err') || el('p', 'lab-err'); p.textContent = err; p.setAttribute('role', 'alert'); box.prepend(p); }
    function fillSelects() {
      [selFrom, selTo].forEach((sel, k) => { sel.innerHTML = eq.left.concat(eq.right).map((f, j) => `<option value="${j}">${esc(f)}</option>`).join(''); sel.value = String(k ? to : from); });
      gIn.value = String(grams); steppers.replaceChildren();
      eq.left.forEach((f, j) => stepper(steppers, { label: `${f} molecules`, min: 0, max: 12, value: have[j], onChange: (v) => { have[j] = v; render(); } }));
    }
    function render() {
      const eqText = eq.left.map((f, j) => `${co[j] > 1 ? co[j] + ' ' : ''}${sub2(f)}`).join(' + ') + ' → ' + eq.right.map((f, i) => `${co[i + eq.left.length] > 1 ? co[i + eq.left.length] + ' ' : ''}${sub2(f)}`).join(' + ');
      const Mf = molarMass(eq.all[from]), Mt = molarMass(eq.all[to]);
      const molF = grams / Mf, molT = molF * co[to] / co[from], gT = molT * Mt;
      // the molecules: how many times the reaction can run with what you have, and what is left
      const runs = Math.min(...eq.left.map((_, j) => Math.floor(have[j] / co[j])));
      const limJ = eq.left.map((_, j) => j).reduce((a, j) => (have[j] / co[j] < have[a] / co[a] ? j : a), 0);
      const left = eq.left.map((_, j) => have[j] - runs * co[j]), none = left.every((x) => x === 0) && runs > 0;
      const react = eq.left.map((f, j) => `<div class="st-col"><small>${have[j]} ${sub2(f)}</small><div class="st-mols">${Array.from({ length: have[j] }, (_, i) => molSvg(f, i >= runs * co[j])).join('')}</div></div>`).join('');
      const made = eq.right.map((f, i) => Array.from({ length: runs * co[i + eq.left.length] }, () => molSvg(f)).join('')).join('') + left.map((n, j) => Array.from({ length: n }, () => molSvg(eq.left[j], true)).join('')).join('');
      box.innerHTML = `<div class="st-eq">${eqText}</div>
        <p class="wp-lbl">How much ${sub2(name(to))} from ${num(grams)} g of ${sub2(name(from))}?</p>
        <div class="st-road"><div class="st-node on"><b>${num(grams)} g</b><small>${sub2(name(from))}</small></div><i>→</i><div class="st-node"><b>${num(molF, 3)} mol</b><small>${sub2(name(from))}</small></div><i>→</i><div class="st-node"><b>${num(molT, 3)} mol</b><small>${sub2(name(to))}</small></div></div>
        <div class="st-road st-conv"><span>÷ ${Mf.toFixed(2)} g/mol</span><span></span><span>× ${co[to]}/${co[from]} (from the equation)</span><span></span><span>× ${Mt.toFixed(2)} g/mol</span></div>
        <div class="st-ans"><b>${gT.toFixed(1)} g</b> of ${sub2(name(to))}</div>
        <p class="wp-lbl">Limiting reactant · see the molecules</p>
        <div class="st-box"><div class="st-cols">${react}</div><p class="st-arrow">↓ react ${runs} ${runs === 1 ? 'time' : 'times'} ↓</p><div class="st-mols st-made">${made || '<small>Nothing can react: add some of each.</small>'}</div>
          <p class="st-say">${runs ? (none ? 'Everything reacted: nothing is left over. That is the exact ratio from the equation.' : `<b>${sub2(eq.left[limJ])} runs out first</b>: it’s the limiting reactant. ${eq.right.map((f, i) => `${runs * co[i + eq.left.length]} ${sub2(f)}`).join(' and ')} made, ${left.map((n, j) => (n ? `${n} ${sub2(eq.left[j])}` : '')).filter(Boolean).join(' and ')} left over.`) : `There isn’t enough ${sub2(eq.left[limJ])} for even one reaction.`}</p></div>`;
      st.set([['Reaction runs', String(runs)], ['Limiting reactant', runs || have.some(Boolean) ? eq.left[limJ] : 'None yet'], ['Theoretical yield', `${gT.toFixed(1)} g ${name(to)}`]]);
      const n = src;
      if (n === STOICH[0][1] && from === 0 && name(to) === 'H2O' && Math.abs(grams - 8) < 1e-9) api.check(0);
      if (runs && eq.left[limJ] === 'O2' && left.some((x) => x > 0)) api.check(1);
      if (n === STOICH[1][1] && name(from) === 'Fe' && name(to) === 'Fe2O3' && Math.abs(grams - 56) < 1e-9) api.check(2);
      if (none) api.check(3);
      if (n === STOICH[2][1] && name(from) === 'CH4' && name(to) === 'CO2' && Math.abs(grams - 16) < 1e-9) api.check(4);
    }
    const g = group(panel, 'Reaction');
    const chips = row(g, 'lab-chips');
    STOICH.forEach(([t, e]) => button(chips, t, () => { load(e); chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.textContent === t))); }, 'chip'));
    chips.querySelector('button').setAttribute('aria-pressed', 'true');
    // (v370) or your own reaction, with any elements
    const own = el('form', 'st-own'); own.innerHTML = '<input class="lab-input" spellcheck="false" aria-label="Your own reaction" placeholder="Your own: Mg + HCl -> MgCl2 + H2"><button type="submit" class="lab-btn">Use it</button>';
    g.appendChild(own);
    own.addEventListener('submit', (e) => { e.preventDefault(); const t = own.querySelector('input').value.trim(); if (!t) return; if (load(t)) chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', 'false')); });
    const g2 = group(panel, 'Grams to grams');
    const line1 = el('div', 'st-pick'); line1.innerHTML = '<label><span>From</span><select aria-label="From"></select></label><label><span>Grams</span><input type="number" min="0" step="any" inputmode="decimal" aria-label="Grams"></label><label><span>To</span><select aria-label="To"></select></label>';
    g2.appendChild(line1);
    const [selFrom, selTo] = line1.querySelectorAll('select'), gIn = line1.querySelector('input');
    selFrom.addEventListener('change', () => { from = +selFrom.value; render(); });
    selTo.addEventListener('change', () => { to = +selTo.value; render(); });
    gIn.addEventListener('input', () => { const v = parseFloat(gIn.value); if (v > 0) { grams = v; render(); } });
    const g3 = group(panel, 'Molecules you have');
    const steppers = el('div', 'st-steps'); g3.appendChild(steppers);
    panel.appendChild(el('p', 'lab-note', 'Molar masses use the real atomic weights, so 8 g of H₂ is 3.97 mol (H₂ is 2.016 g/mol), not exactly 4.'));
    const st = stats(panel);
    load(src);
    return {
      state: () => `stoichiometry: ${src}; ${num(grams)} g of ${name(from)} to ${name(to)}; molecules I have: ${eq.left.map((f, j) => `${have[j]} ${f}`).join(', ')}`,
      destroy: () => box.remove(),
    };
  },
};

export const CHEMISTRY = [balanceLab, stoichLab, phLab, atomLab];
