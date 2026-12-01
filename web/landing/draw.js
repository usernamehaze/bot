/* (v372) The landing page's first demo: ask how something works and Cassie draws it, part by part, with every
   part named. It uses the app's own drawing engine and its own drawing book and kits, so nothing waits on the AI.
   The drawing lives in its own shadow root with the app's stylesheet, so the app's styles never touch the page. */
import * as ld from '../livedraw.js?v=372';
import * as bk from '../drawbook.js?v=372';

const CHOICES = [
  ['The human heart', 'Show me how the human heart works', () => bk.fromBook('the human heart')],
  ['A linked list', 'Draw a singly linked list with the values 10, 20, 30, 40', () => ld.dsSpec('draw a singly linked list with the values 10, 20, 30, 40')],
  ['The water cycle', 'Explain the water cycle', () => bk.fromBook('the water cycle')],
  ['The periodic table', 'Show me the periodic table', () => bk.fromBook('the periodic table')],
  ['An electric circuit', 'How does an electric circuit work?', () => bk.fromBook('an electric circuit')],
];
const OWN = `
  .ldh { color: var(--text); font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .dd { padding: 16px; }
  .dd-ask { display: flex; align-items: center; gap: 10px; margin: 0 0 12px; padding: 12px 16px; border-radius: 16px; background: rgba(255, 255, 255, .06); border: 1px solid rgba(255, 255, 255, .12); font-size: 16px; min-height: 24px; }
  .dd-ask svg { flex: none; width: 18px; height: 18px; }
  .dd-ask span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dd-chips { display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; padding: 0 0 12px; }
  .dd-chips::-webkit-scrollbar { display: none; }
  .dd-chips button { flex: none; min-height: 44px; padding: 0 16px; border-radius: 999px; border: 1px solid rgba(255, 255, 255, .2); background: transparent; color: inherit; font: 600 14px/1 system-ui, sans-serif; cursor: pointer; }
  .dd-chips button[aria-pressed="true"] { background: #f2f2f5; color: #121216; border-color: #f2f2f5; }
  .dd-chips button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
  .dd-out { max-width: 680px; margin: 0 auto; min-height: 360px; }
  .dd-out .ld { margin: 0; }
  .dd-out .ld-acts, .dd-out .ld-steps-box, .dd-out .ld-next, .dd-out .ld-note, .dd-out .ld-ref { display: none !important; }
  .dd-out .ld-say { min-height: 3.2em; }
`;

async function mount(host) {
  const root = host.attachShadow({ mode: 'open' });
  let css = '';
  try { css = await (await fetch(new URL('../style.css?v=372', import.meta.url))).text(); } catch (e) { css = ''; }
  css = css.replace(/:root/g, '.ldh'); // (the app's colours and sizes, on this one box instead of the page)
  root.innerHTML = `<style>${css}</style><style>${OWN}</style><div class="ldh" data-theme="dark"><div class="dd">
    <div class="dd-ask" aria-live="polite"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg><span class="dd-q"></span></div>
    <div class="dd-chips" role="group" aria-label="Pick something for Cassie to draw"></div>
    <div class="dd-out"></div></div></div>`;
  const chips = root.querySelector('.dd-chips'), out = root.querySelector('.dd-out'), ask = root.querySelector('.dd-q');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let turn = 0;
  async function show(i) {
    const my = ++turn, [, q, make] = CHOICES[i];
    chips.querySelectorAll('button').forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    if (!still) { ask.textContent = ''; for (let k = 0; k <= q.length; k += 2) { if (my !== turn) return; ask.textContent = q.slice(0, k); await new Promise((r) => setTimeout(r, 22)); } }
    ask.textContent = q;
    const spec = make();
    if (!spec || my !== turn) return;
    const box = document.createElement('div');
    out.replaceChildren(box);
    await ld.render(box, spec, { animate: !still });
  }
  CHOICES.forEach(([name], i) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = name; b.addEventListener('click', () => show(i)); chips.appendChild(b); });
  // it starts drawing once it is on screen
  let started = false;
  const go = () => { if (!started) { started = true; show(0); } };
  if ('IntersectionObserver' in window) new IntersectionObserver(([e], io) => { if (e.isIntersecting) { io.disconnect(); go(); } }, { threshold: 0.2 }).observe(host);
  else go();
}
const host = document.getElementById('draw-demo');
if (host) mount(host);
