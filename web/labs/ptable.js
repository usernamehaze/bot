/* The periodic table: every element in its place, coloured by kind or by block. Tap one to read
   about it: its name, number, mass, where it sits, what kind it is, whether it is a solid, liquid or
   gas, and what it is known for. Search by name, symbol or number. The facts come from the drawing
   engine (livedraw.js), so the chat's periodic table and this one always agree. */
import { el, esc, group, seg } from './kit.js';
import { elInfo, elWhere, ptColors } from '../livedraw.js?v=376';

const KINDS = [['alkali', 'Alkali metals'], ['alkaline', 'Alkaline earth metals'], ['transition', 'Transition metals'], ['post', 'Other metals'], ['metalloid', 'Metalloids'], ['nonmetal', 'Nonmetals'], ['halogen', 'Halogens'], ['noble', 'Noble gases'], ['lanthanide', 'Lanthanides'], ['actinide', 'Actinides']];
const ONE = { alkali: 'Alkali metal', alkaline: 'Alkaline earth metal', transition: 'Transition metal', post: 'Other metal', metalloid: 'Metalloid', nonmetal: 'Nonmetal', halogen: 'Halogen', noble: 'Noble gas', lanthanide: 'Lanthanide', actinide: 'Actinide' };
const BLOCKS = [['s', 's block'], ['p', 'p block'], ['d', 'd block'], ['f', 'f block']];

export const ptableLab = {
  id: 'ptable', name: 'Periodic table', subject: 'chemistry', levels: ['elem', 'hs', 'college'],
  topic: 'the periodic table: elements, atomic number, atomic mass, groups, periods, blocks and families of elements',
  blurb: 'All 118 elements in their places. Tap one to read its name, mass, family and what it is known for.',
  words: 'periodic table elements atomic number mass symbol group period block metal nonmetal noble gas halogen alkali',
  icon: '<rect x="5" y="9" width="7" height="7" rx="1"/><rect x="36" y="9" width="7" height="7" rx="1"/><rect x="5" y="18" width="7" height="7" rx="1"/><rect x="14" y="18" width="7" height="7" rx="1"/><rect x="27" y="18" width="7" height="7" rx="1"/><rect x="36" y="18" width="7" height="7" rx="1"/><rect x="5" y="27" width="38" height="7" rx="1"/><rect x="11" y="37" width="26" height="5" rx="1"/>',
  tries: ['Find the only metal that is liquid at room temperature', 'Find the lightest metal', 'Find the element with 79 protons'],
  hints: ['It is in period 6, group 12. Its symbol, Hg, comes from its old Latin name.', 'It is in group 1, just under hydrogen.', 'The atomic number is the number of protons. Search for 79.'],
  about: 'Atomic masses are the standard atomic weights (IUPAC), rounded. For an element with no stable atoms, the number in brackets is the mass of its longest-lived kind of atom.',
  mount({ stage, panel }) {
    const COL = ptColors();
    let by = 'kind', on = null;
    const wrap = el('div', 'pt-wrap'), grid = el('div', 'pt-grid');
    grid.setAttribute('role', 'grid'); grid.setAttribute('aria-label', 'The periodic table');
    wrap.appendChild(grid); stage.appendChild(wrap);
    const cells = [];
    for (let z = 1; z <= 118; z++) {
      const it = elInfo(z), [r, c] = elWhere(z);
      const b = el('button', 'pt-el', `<span class="pt-z">${z}</span><b>${esc(it.sym)}</b><span class="pt-n">${esc(it.name)}</span>`);
      b.type = 'button'; b.style.gridRow = String(r + (r >= 8 ? 1 : 0)); b.style.gridColumn = String(c);
      b.setAttribute('aria-label', `${it.name}, ${z}`);
      b.addEventListener('click', () => show(z));
      grid.appendChild(b); cells.push([b, it]);
    }
    [[6, '57 to 71'], [7, '89 to 103']].forEach(([r, t]) => { const s = el('div', 'pt-gap', esc(t)); s.style.gridRow = String(r); s.style.gridColumn = '3'; grid.appendChild(s); });
    const paint = () => cells.forEach(([b, it]) => { b.style.setProperty('--pt', COL[by === 'kind' ? it.cat : it.block]); });

    // the controls: colour by kind or block, a search, the key, and the element you tapped
    const g1 = group(panel, 'The element');
    const card = el('div', 'pt-card'); card.setAttribute('aria-live', 'polite'); g1.appendChild(card);
    const search = el('input', 'pt-find'); search.type = 'search'; search.placeholder = 'Find: a name, symbol or number'; search.setAttribute('aria-label', 'Find an element');
    g1.prepend(search);
    search.addEventListener('input', () => {
      const q = search.value.trim().toLowerCase(); if (!q) return;
      const hit = cells.find(([, it]) => String(it.z) === q || it.sym.toLowerCase() === q) || cells.find(([, it]) => it.name.toLowerCase().startsWith(q));
      if (hit) show(hit[1].z);
    });
    const g2 = group(panel, 'Colours');
    seg(g2, { label: 'Colour by', options: [['kind', 'Kind'], ['block', 'Block']], value: by, onChange: (v) => { by = v; paint(); key(); } });
    const keyBox = el('div', 'pt-key'); g2.appendChild(keyBox);
    const key = () => { keyBox.innerHTML = (by === 'kind' ? KINDS : BLOCKS).map(([k, t]) => `<span><i style="background:${COL[k]}"></i>${esc(t)}</span>`).join(''); };
    function show(z) {
      const it = elInfo(z); if (!it) return;
      if (on) on.classList.remove('on');
      on = cells[z - 1][0]; on.classList.add('on');
      on.scrollIntoView({ block: 'nearest', inline: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      card.innerHTML = `<div class="pt-big" style="--pt:${COL[by === 'kind' ? it.cat : it.block]}"><span>${it.z}</span><b>${esc(it.sym)}</b></div>`
        + `<div class="pt-txt"><h5>${esc(it.name)}</h5><dl>`
        + `<dt>Atomic number</dt><dd>${it.z}</dd><dt>Atomic mass</dt><dd>${esc(it.mass.replace(/[[\]]/g, ''))}${it.mass[0] === '[' ? ' (longest-lived kind)' : ''}</dd>`
        + `<dt>Period</dt><dd>${it.period}</dd><dt>Group</dt><dd>${it.group || 'none (f block)'}</dd><dt>Block</dt><dd>${it.block}</dd>`
        + `<dt>Kind</dt><dd>${esc(ONE[it.cat] || '')}</dd>`
        + `<dt>At room temperature</dt><dd>${esc(it.state || 'not known')}</dd></dl>`
        + (it.fact ? `<p>${esc(it.fact)}</p>` : '') + '</div>';
    }
    paint(); key();
    card.innerHTML = '<p class="pt-empty">Tap an element to read about it.</p>';
    return { destroy() {} };
  },
};
