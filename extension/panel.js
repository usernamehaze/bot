/* Cassie side panel — lives beside ANY tab, including Chrome's PDF viewer (where page
 * scripts can't see the selection or draw on the page). From here: answers for text you
 * right-click ("Explain with Cassie"), Snip part of the tab, read the Whole file, or open the Board.
 */
'use strict';

const $ = (s) => document.querySelector(s);
const view = $('#view');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// the panel can also run in its own small floating window (?float=1): then "this tab" is the
// tab you were last looking at in a normal browser window
const FLOATING = new URLSearchParams(location.search).has('float');
async function activeTab() {
  if (FLOATING) {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    const [t] = await chrome.tabs.query({ active: true, windowId: w.id });
    return t;
  }
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t;
}
function errorText(m) {
  m = String((m && m.message) || m || '');
  if (m === 'no-key') return 'Add a free Groq or Gemini key first. Click the Cassie icon in the toolbar.';
  if (m === 'no-vision') return 'Your Groq key has no picture-reading model right now. Add a free Google (Gemini) key in the Cassie toolbar popup.';
  // (v292) never a vague "something went wrong": what happened and what to do, in plain words (errors.js)
  if (window.CassieErrors && (!m || /failed to fetch|networkerror|load failed|network|timeout|timed out|abort|^\w*Error\b|^HTTP \d|status \d{3}/i.test(m))) return window.CassieErrors.explain({ message: m }, 'unknown');
  return m || 'Cassie couldn’t answer this time. Check your internet, then ask again.';
}

// "Invalid API Key" / no key → fix it right here in the panel, then try again.
const isKeyProblem = (m) => /^no-key$|key (saved in the Cassie extension )?was rejected|invalid api key|key isn.t allowed/i.test(String((m && m.message) || m || ''));
function keyForm(onFixed) {
  const f = document.createElement('div');
  f.className = 'keyfix';
  f.innerHTML = `<p class="hint">Paste your keys here. They’re saved only in this browser.</p>
    <input type="password" data-k="groqKey" placeholder="Groq key (gsk_…)" autocomplete="off">
    <input type="password" data-k="geminiKey" placeholder="Gemini key (AIza…), optional" autocomplete="off">
    <div class="row"><button class="btn" type="button">Save &amp; try again</button></div>
    <p class="hint st"></p>`;
  const [gi, ki] = f.querySelectorAll('input'), st = f.querySelector('.st'), btn = f.querySelector('button');
  chrome.storage.local.get(['groqKey', 'geminiKey'], (o) => { gi.value = o.groqKey || ''; ki.value = o.geminiKey || ''; });
  btn.addEventListener('click', async () => {
    btn.disabled = true; st.textContent = 'Checking your keys…';
    let r = null;
    try { r = await chrome.runtime.sendMessage({ type: 'CASSIE_CHECK_KEYS', save: { groqKey: gi.value, geminiKey: ki.value } }); } catch (e) { /* ignore */ }
    btn.disabled = false;
    if (r && (r.groq === 'ok' || r.gemini === 'ok')) { st.textContent = `Groq: ${r.groq} · Gemini: ${r.gemini}`; onFixed(); return; }
    st.textContent = !r ? 'Couldn’t check. Reload the extension and try again.'
      : `Groq key: ${r.groq === 'invalid' ? 'rejected' : r.groq}. Gemini key: ${r.gemini === 'invalid' ? 'rejected' : r.gemini}. Copy a fresh key from console.groq.com/keys or aistudio.google.com/apikey.`;
  });
  return f;
}

function home(extra = '') {
  view.innerHTML = `<div class="help">
    ${extra ? `<div class="card">${extra}</div>` : ''}
    <p><b>Highlighted text</b>: right-click it and choose <b>Explain with Cassie</b> or <b>Answer with Cassie</b>. This works inside PDFs too.</p>
    <p><b>Snip</b>: take a picture of this tab, drag over the part you need, then Cassie teaches it right there or on her board.</p>
    <p><b>Whole file</b>: on a PDF, Google Slides or Google Doc tab, Cassie reads every page and makes a reviewer.</p>
    <p><b>Board</b>: draw, or paste any screenshot with <b>Ctrl+V</b> (Win+Shift+S makes one).</p>
    <p><b>Teach me</b>: Cassie teaches what’s on this tab step by step, pointing and drawing on it. <b>Ask Cassie</b>: ask about this tab, typed or said, and she draws it for you or shows you where the answer is. She can also look once at another window, only when you ask.</p>
    <button type="button" class="cur-switch tall" aria-pressed="false"><span>Cassie’s cursor beside your mouse</span><i aria-hidden="true"></i></button>
    <section class="lessons" aria-label="Your lessons"></section>
  </div>`;
  const sw = view.querySelector('.cur-switch');
  chrome.storage.local.get(['teachCursor'], (o) => sw.setAttribute('aria-pressed', String(o.teachCursor === 'on')));
  sw.addEventListener('click', () => { const on = sw.getAttribute('aria-pressed') !== 'true'; sw.setAttribute('aria-pressed', String(on)); chrome.storage.local.set({ teachCursor: on ? 'on' : 'off' }); });
  renderLessons();
}

/* ---------- Your lessons: what Cassie taught on a page, kept on this device until deleted ---------- */
function lessonText(l) {
  const qa = Array.isArray(l.qa) ? l.qa : [];
  return `Cassie’s lesson: ${l.title}${l.q ? `\nI asked: ${l.q}` : ''}\n\n${l.steps.map((x, i) => `${i + 1}. ${x}`).join('\n')}\n${qa.length ? `\nMy questions:\n${qa.map((x) => `Q: ${x.q}\nA: ${x.a}`).join('\n\n')}\n` : ''}`;
}
function renderLessons() {
  const box = view.querySelector('.lessons');
  if (!box) return;
  chrome.storage.local.get(['teachLessons'], (o) => {
    const list = Array.isArray(o.teachLessons) ? o.teachLessons : [];
    box.innerHTML = list.length ? '<h2 class="lessons-h">Your lessons</h2>' : '';
    list.forEach((l) => {
      const card = document.createElement('article');
      card.className = 'card lesson'; card.dataset.id = l.id;
      card.innerHTML = `${l.pic ? '<img alt="The page with Cassie’s drawings">' : ''}<b class="lesson-t"></b><small class="lesson-d"></small>
        <details><summary class="tall">Steps</summary><ol></ol><dl class="lesson-qa" hidden></dl></details>
        <div class="row"><button class="btn tall" type="button" data-open>Open in Cassie</button><button class="btn ghost tall" type="button" data-del>Delete</button></div>`;
      if (l.pic) card.querySelector('img').src = l.pic;
      card.querySelector('.lesson-t').textContent = l.title;
      card.querySelector('.lesson-d').textContent = new Date(l.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + (l.q ? ` · ${l.q}` : '');
      const ol = card.querySelector('ol');
      l.steps.forEach((x) => { const li = document.createElement('li'); li.textContent = x; ol.appendChild(li); });
      const dl = card.querySelector('.lesson-qa');
      (Array.isArray(l.qa) ? l.qa : []).forEach((x) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = 'You asked: ' + x.q; dd.textContent = x.a; dl.append(dt, dd); dl.hidden = false; });
      card.querySelector('[data-del]').addEventListener('click', () => {
        chrome.storage.local.get(['teachLessons'], (o2) => chrome.storage.local.set({ teachLessons: (o2.teachLessons || []).filter((x) => x.id !== l.id) }));
      });
      card.querySelector('[data-open]').addEventListener('click', async (e) => {
        const b = e.currentTarget; b.disabled = true; b.textContent = 'Opening…';
        const base64 = btoa(unescape(encodeURIComponent(lessonText(l))));
        const r = await chrome.runtime.sendMessage({ type: 'CASSIE_OPEN_IN_APP', name: 'Cassie lesson.txt', mime: 'text/plain', base64, prompt: `This is a lesson you taught me on a page called “${l.title}”. Go over it with me and check that I understood.` }).catch((err) => ({ error: err.message }));
        b.disabled = false; b.textContent = r && r.ok ? 'Opened in Cassie' : 'Open in Cassie';
      });
      box.appendChild(card);
    });
    if (list.length) {
      const all = document.createElement('button');
      all.type = 'button'; all.className = 'btn ghost tall lessons-clear'; all.textContent = 'Delete all lessons';
      // (v289) asked in the panel, not the browser's OK and Cancel box: the real question, one line, buttons that say what they do
      const ask = document.createElement('div'); ask.className = 'lessons-sure'; ask.hidden = true; ask.setAttribute('role', 'alertdialog'); ask.setAttribute('aria-labelledby', 'ls-h');
      ask.innerHTML = `<h3 id="ls-h">Delete all ${list.length} ${list.length === 1 ? 'lesson' : 'lessons'}?</h3><p>They go from this browser, and this can’t be undone.</p><div class="row"><button type="button" class="btn ghost ls-keep">Keep lessons</button><button type="button" class="btn ls-del">Delete all</button></div>`;
      all.addEventListener('click', () => { all.hidden = true; ask.hidden = false; ask.querySelector('.ls-keep').focus(); });
      ask.querySelector('.ls-keep').addEventListener('click', () => { ask.hidden = true; all.hidden = false; all.focus(); });
      ask.querySelector('.ls-del').addEventListener('click', () => chrome.storage.local.set({ teachLessons: [] }));
      box.append(all, ask);
    }
  });
}
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local') return;
  if (ch.teachLessons) renderLessons();
  if (ch.teachCursor) { const sw = view.querySelector('.cur-switch'); if (sw) sw.setAttribute('aria-pressed', String(ch.teachCursor.newValue === 'on')); }
});

/* ---------- tiny markdown → HTML (with Cassie's graphs) ---------- */
function inline(s) {
  return esc(s).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
}
function renderMd(el, text) {
  el.innerHTML = '';
  String(text).split('```').forEach((seg, i) => {
    if (i % 2 === 1) {
      if (/^\s*cassie-board/.test(seg)) {
        let spec = null; try { const raw = seg.replace(/^\s*cassie-board\s*/, ''); spec = window.CassieBoard && window.CassieBoard.parseSpec ? window.CassieBoard.parseSpec(raw) : JSON.parse(raw); } catch (e) { spec = null; }
        if (spec && window.CassieBoard) window.CassieBoard.renderInto(el, spec, { width: Math.max(240, Math.min(420, el.clientWidth - 24 || 300)) });
        else { const p = document.createElement('p'); p.className = 'muted'; p.textContent = 'Drawing the graph…'; el.appendChild(p); }
        return;
      }
      const pre = document.createElement('pre'); const c = document.createElement('code');
      c.textContent = seg.replace(/^[a-zA-Z0-9+#.\-]{0,15}\n/, '').replace(/\n$/, ''); pre.appendChild(c); el.appendChild(pre);
      return;
    }
    let list = null;
    seg.split('\n').forEach((line) => {
      const t = line.trim();
      const li = t.match(/^[-*•]\s+(.*)$/) || t.match(/^\d+[.)]\s+(.*)$/);
      if (li) {
        const tag = /^\d/.test(t) ? 'OL' : 'UL';
        if (!list || list.tagName !== tag) { list = document.createElement(tag); el.appendChild(list); }
        const item = document.createElement('li'); item.innerHTML = inline(li[1]); list.appendChild(item);
        return;
      }
      list = null;
      if (!t) return;
      const p = document.createElement('p'); p.innerHTML = inline(t.replace(/^#{1,6}\s+/, '')); if (/^#{1,6}\s/.test(t)) p.style.fontWeight = '700';
      el.appendChild(p);
    });
  });
}

/* ---------- text answers (from the right-click menu) ---------- */
const PROMPTS = {
  explain: (t) => `Work through this carefully step by step and double-check your result, then give the answer followed by a clear explanation of why/how:\n\n"${t}"`,
  answer: (t) => `Work out the correct answer to this carefully and double-check it before responding, then give ONLY the final answer. No explanation, no extra words. If it's multiple choice, give the correct option:\n\n"${t}"`,
  code: (t) => `Write clean, well-commented code that correctly solves or implements this. Pick a sensible language if none is stated, put the code in a fenced code block, make sure it actually works, and briefly explain how it works:\n\n"${t}"`,
};
let convo = [];
function ask(messages, outEl, onDone, log) {
  let port;
  try { port = chrome.runtime.connect({ name: 'cassie-stream' }); } catch (e) { outEl.textContent = 'Reload the extension and try again.'; return; }
  let acc = '';
  outEl.innerHTML = '<p class="muted">Thinking…</p>';
  port.onMessage.addListener((m) => {
    if (m.delta != null) { acc += m.delta; renderMd(outEl, acc); }
    else if (m.done) { const full = m.reply != null ? m.reply : acc; renderMd(outEl, full); onDone && onDone(full); try { port.disconnect(); } catch (e) { /* ignore */ } }
    else if (m.error) {
      const keyIssue = isKeyProblem(m.error);
      outEl.innerHTML = `<p class="muted">${esc(keyIssue && m.error !== 'no-key'
        ? 'Groq rejected the key saved in the Cassie extension (“Invalid API Key”). The extension keeps its own copy of your keys, separate from the Cassie website, paste your key below.'
        : errorText(m.error))}</p>`;
      if (keyIssue) outEl.appendChild(keyForm(() => ask(messages, outEl, onDone, log)));
      try { port.disconnect(); } catch (e) { /* ignore */ }
    }
  });
  port.postMessage({ type: 'CASSIE_ASK', messages, log });
}
function showTextJob(text, mode = 'explain') {
  view.innerHTML = `<div class="card">
      <div class="quote"></div>
      <div class="chips"><button class="chip" data-m="explain">Explain</button><button class="chip" data-m="answer">Answer</button><button class="chip" data-m="code">Code</button></div>
      <div class="answer"></div>
      <div class="row"><input type="text" placeholder="Ask a follow-up…"><button class="btn">Ask</button></div>
    </div>`;
  view.querySelector('.quote').textContent = text;
  const out = view.querySelector('.answer');
  const run = (m) => {
    view.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c.dataset.m === m));
    convo = [{ role: 'user', content: PROMPTS[m](text) }];
    ask(convo, out, (full) => convo.push({ role: 'assistant', content: full }), { kind: 'highlight', q: `${m === 'answer' ? 'Answer' : m === 'code' ? 'Code' : 'Explain'}: ${text}` });
  };
  view.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => run(c.dataset.m)));
  const input = view.querySelector('.row input');
  const follow = () => {
    const q = input.value.trim(); if (!q) return;
    input.value = '';
    // a student at risk: care before anything else, no AI is asked (care.js; counted with no words, no id)
    const hit = window.CassieCare && window.CassieCare.check(q);
    if (hit) {
      const reply = window.CassieCare.reply(hit.lang);
      convo.push({ role: 'user', content: q }, { role: 'assistant', content: reply });
      renderMd(out, reply);
      try { chrome.runtime.sendMessage({ type: 'CASSIE_CARE' }); } catch (e) { /* best effort */ }
      return;
    }
    convo.push({ role: 'user', content: q });
    ask(convo, out, (full) => convo.push({ role: 'assistant', content: full }), { kind: 'highlight', q });
  };
  view.querySelector('.row .btn').addEventListener('click', follow);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') follow(); });
  if (window.CassieMic) window.CassieMic.attach(input, { send: follow }); // (say it: it's asked)
  run(mode);
}

/* ---------- pictures → board + explanation ---------- */
const SNIP_PROMPT = (ctx) => `A student snipped part of what they're studying (a graph, diagram, picture, equation, question, or a page of notes).${ctx ? ` Context: ${ctx}.` : ''}\n\nLook at the picture carefully and teach it like a friendly step-by-step tutor: what it shows, how to read it, and the reasoning behind it. If it is a question, work it out step by step and give the answer. Reply with ONLY minified JSON, no prose, no code fence, exactly: {"headline":"one short sentence naming what this is","steps":["step 1","step 2","step 3"]}. Give 3 to 6 short steps, max ~20 words each. Read every label and number you can see; don't invent ones you can't.`;
function parseBoardJSON(text) {
  const t = String(text || '').replace(/```(?:json)?/gi, '').trim();
  const clean = (d) => ({ headline: String(d.headline || '').trim(), steps: (Array.isArray(d.steps) ? d.steps : []).map((x) => String(x).trim()).filter(Boolean) });
  try { const m = t.match(/\{[\s\S]*\}/); if (m) { const d = JSON.parse(m[0]); if (d && (d.headline || d.steps)) return clean(d); } } catch (e) { /* cut off — pull the pieces out below */ }
  if (/"(headline|steps)"\s*:/.test(t)) {
    // the answer was cut off mid-JSON: keep every complete piece (and the last partial step)
    const unq = (s) => { try { return JSON.parse('"' + s + '"'); } catch (e) { return s.replace(/\\"/g, '"').replace(/\\n/g, ' '); } };
    const h = t.match(/"headline"\s*:\s*"((?:[^"\\]|\\.)*)/);
    const after = t.split(/"steps"\s*:\s*\[/)[1] || '';
    const steps = [...after.matchAll(/"((?:[^"\\]|\\.)*)(?:"|$)/g)].map((m) => unq(m[1]).trim()).filter((x) => x.length > 1);
    return { headline: h ? unq(h[1]).trim() : '', steps };
  }
  const lines = t.split('\n').map((s) => s.replace(/^[-*\d.)\s]+/, '').trim()).filter(Boolean);
  return { headline: lines[0] || 'Here’s how to read this', steps: lines.slice(1, 6) };
}
const DRAW_HINT = '\n\nIf they ask you to draw, graph, plot or sketch something, ALSO add one fenced code block tagged cassie-board holding minified JSON. It gets drawn right on their board. Graph: {"type":"graph","title":"y = x^2 - 4","fn":"x^2 - 4","xrange":[-4,4],"points":[{"x":-2,"y":0,"label":"x=-2"},{"x":2,"y":0,"label":"x=2"}]} (fn uses * for multiply and ^ for powers, e.g. x^2*(x+6)^3*(x-4)). Shape: {"type":"shape","shape":"rectangle","w":8,"h":5}. Steps: {"type":"steps","title":"...","steps":["..."]}.';
// Split Cassie's reply into words + something to draw on the board.
const withDrawing = (q, reply) => {
  const B = window.CassieBoard;
  if (!B || typeof reply !== 'string') return reply;
  const { clean, boards } = B.extract(reply);
  let draw = boards[0];
  if (!draw && /\b(graph|plot|sketch|draw)\b/i.test(q || '')) { const eq = B.findEquation(q) || B.findEquation(reply); if (eq) draw = B.graphSpec(eq); }
  return draw ? { reply: clean, draw } : clean;
};
async function vision(image, prompt, maxTokens = 800, board, log, best) {
  const r = await chrome.runtime.sendMessage({ type: 'CASSIE_VISION', image, prompt, maxTokens, board, log, best: !!best });
  if (!r || r.error) throw new Error((r && r.error) || 'Cassie didn’t answer. Try again.');
  return r.reply;
}
async function explainOnBoard(sess, image, ctx = '', kind = 'snip') {
  if (!sess || !image) return;
  sess.showNote({ reply: 'Cassie is reading your picture…' });
  try {
    const d = parseBoardJSON(await vision(image, SNIP_PROMPT(ctx), 800, undefined, { kind, q: kind === 'paste' ? 'Explain the picture I pasted' : 'Explain my snip' }));
    sess.setTitle('Your snip');
    sess.showNote({ headline: d.headline, steps: d.steps || [] });
  } catch (e) { sess.showNote({ reply: errorText(e) }); }
}
function openBoard(image, { title = 'Your board', explain = false, ctx = '', note = null } = {}) {
  let sess = null;
  const p = window.CassieSketch.open({
    root: document.body, image: image || null, dark: image ? false : undefined, dock: 'full',
    title, note,
    onImage: (url) => { if (url) explainOnBoard(sess, url, '', 'paste'); },
    extra: [{ label: 'New snip', title: 'Snip the tab again', onClick: () => { window.CassieSketch.close(); snip(); } }],
    askPlaceholder: 'Ask Cassie, or tell her what to draw (e.g. “graph the answer”)',
    hear: window.CassieMic && window.CassieMic.can() ? window.CassieMic.listen : null,
    onAsk: async (png, q, board) => { try { return withDrawing(q, await vision(png, `This is a student's board (a snip of their lesson, possibly with their own writing on it). Their request: "${q}". Do exactly that. Answer clearly and kindly like a tutor, in under 150 words, plain text.${DRAW_HINT}`, 1200, board, { kind: 'board', q })); } catch (e) { return errorText(e); } },
    checkLabel: 'Check my work',
    onCheck: async (png, board) => { try { return await vision(png, 'This is a student\'s board, maybe with their own writing and sketches. If they wrote or drew an answer, check it like a kind but honest tutor: what is right, any mistake and why, and a hint for the next step. If they haven\'t written anything yet, work out the question shown step by step and give the answer. Under 120 words, plain text.', 500, board, { kind: 'board', q: 'Check my work' }); } catch (e) { return errorText(e); } },
  });
  p.then((x) => { sess = x; if (explain && image) explainOnBoard(sess, image, ctx); });
  return p;
}

/* ---------- Snip: picture of the tab, then drag over the part you want ---------- */
async function snip() {
  const tab = await activeTab();
  view.innerHTML = '<p class="muted">Taking a picture of the tab…</p>';
  if (tab) await chrome.tabs.sendMessage(tab.id, { type: 'CASSIE_TEACH_STOP' }, { frameId: 0 }).catch(() => null); // (her old drawing stays out of the picture)
  let out;
  try { out = await chrome.runtime.sendMessage({ type: 'CASSIE_SNIP', windowId: tab && tab.windowId }); } catch (e) { out = { error: e.message }; }
  if (!out || out.error || !out.dataUrl) {
    home(`<b>Couldn’t take a picture of this tab.</b><br>${esc((out && out.error) || '')}<br><br>Use Win+Shift+S (Cmd+Shift+4 on Mac), then open the <b>Board</b> and press Ctrl+V.`);
    return;
  }
  if (out.full && out.full.std < 4) {
    home('<b>Chrome gave Cassie a blank picture of this tab.</b> On some computers Chrome does this.<br><br>Press <b>Win+Shift+S</b> (Cmd+Shift+4 on Mac), snip what you need, then click <b>Board</b> and press <b>Ctrl+V</b>: Cassie reads it straight away.<br><br><span class="hint">If it keeps happening: Chrome Settings → System → turn off “Use graphics acceleration when available”, relaunch, and try again.</span>');
    return;
  }
  view.innerHTML = `<p class="hint">Drag over the part you want Cassie to read.</p>
    <div class="crop"><img alt="Screenshot of the tab"><div class="sel"></div></div>
    <div class="row"><button class="btn ghost" id="whole">Use the whole screen</button><button class="btn ghost" id="cancel">Don’t snip</button></div>`;
  const wrap = view.querySelector('.crop'), img = wrap.querySelector('img'), sel = wrap.querySelector('.sel');
  img.src = out.dataUrl;
  await new Promise((res) => { if (img.complete) res(); else img.onload = res; });
  const ctx = tab && tab.title ? `they are viewing "${tab.title}"` : '';
  const finish = (x0, y0, x1, y1) => {
    const k = img.naturalWidth / img.clientWidth;
    const sx = Math.round(Math.min(x0, x1) * k), sy = Math.round(Math.min(y0, y1) * k);
    const sw = Math.max(1, Math.round(Math.abs(x1 - x0) * k)), sh = Math.max(1, Math.round(Math.abs(y1 - y0) * k));
    const scale = Math.min(1, 1400 / Math.max(sw, sh));
    const c = document.createElement('canvas'); c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
    const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
    const crop = c.toDataURL('image/jpeg', 0.9);
    // the snipped part, as shares of the tab: Cassie teaches inside it on the page
    const region = { x: sx / img.naturalWidth, y: sy / img.naturalHeight, w: sw / img.naturalWidth, h: sh / img.naturalHeight };
    view.innerHTML = `<div class="card"><p class="hint">What should Cassie do with your snip?</p>
      <div class="row"><button class="btn tall" id="snip-teach">Teach me here</button><button class="btn ghost tall" id="snip-board">On the board</button></div></div>`;
    view.querySelector('#snip-teach').addEventListener('click', () => teach({ tab, snip: { image: crop, region } }));
    view.querySelector('#snip-board').addEventListener('click', () => { home(); openBoard(crop, { title: 'Your snip', explain: true, ctx }); });
  };
  let start = null;
  wrap.addEventListener('pointerdown', (e) => { const b = wrap.getBoundingClientRect(); start = { x: e.clientX - b.left, y: e.clientY - b.top }; wrap.setPointerCapture(e.pointerId); });
  wrap.addEventListener('pointermove', (e) => {
    if (!start) return;
    const b = wrap.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
    Object.assign(sel.style, { display: 'block', left: Math.min(start.x, x) + 'px', top: Math.min(start.y, y) + 'px', width: Math.abs(x - start.x) + 'px', height: Math.abs(y - start.y) + 'px' });
  });
  wrap.addEventListener('pointerup', (e) => {
    if (!start) return;
    const b = wrap.getBoundingClientRect(), x = e.clientX - b.left, y = e.clientY - b.top;
    const s0 = start; start = null;
    if (Math.abs(x - s0.x) < 8 || Math.abs(y - s0.y) < 8) { sel.style.display = 'none'; return; }
    finish(s0.x, s0.y, x, y);
  });
  view.querySelector('#whole').addEventListener('click', () => finish(0, 0, img.clientWidth, img.clientHeight));
  view.querySelector('#cancel').addEventListener('click', () => home());
}

/* ---------- Teach me and Ask Cassie: she teaches the tab you have open ---------- */
// Cassie reads the page (its words and a picture of it), then teaches it step by step on the page
// itself: her arrow points and she draws on a see-through layer (teach.js). Where the extension
// can't draw (the browser's own pages, its PDF viewer, extension stores), she teaches on a picture
// of the tab right here. The page's words and picture go to the AI only when the student taps, and
// are never kept: no log is asked for.
// a page the extension can't draw on: why, in one plain sentence (CassieErrors)
function whyNotHere(tab) {
  const u = String((tab && tab.url) || '');
  if (/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore|microsoftedge\.microsoft\.com\/addons)/i.test(u)) return 'teach_where_store';
  if (/\.pdf([?#]|$)/i.test(u)) return 'teach_where_pdf';
  if (!u || /^(chrome|edge|about|chrome-extension|extension|devtools|view-source|chrome-search):/i.test(u)) return 'teach_where_browser';
  return 'teach_where_page';
}
const teachReach = (tab, msg) => chrome.tabs.sendMessage(tab.id, msg, { frameId: 0 }).catch(() => null);
async function tabPicture(tab) {
  let out = null;
  try { out = await chrome.runtime.sendMessage({ type: 'CASSIE_SNIP', windowId: tab && tab.windowId }); } catch (e) { out = null; }
  return out && out.dataUrl && !(out.full && out.full.std < 4) ? out.dataUrl : null;
}
function teachError(box, words, retry) {
  box.innerHTML = '<div class="card teach-err" role="alert"><p></p><div class="row"><button class="btn tall" type="button">Try again</button></div></div>';
  box.querySelector('p').textContent = words;
  box.querySelector('button').addEventListener('click', retry);
}
let teachRun = 0, lookAgain = null;
// Look again (her card on the page, when the page moved under her drawings): the same lesson, with a fresh look
chrome.runtime.onMessage.addListener((msg) => { if (msg && msg.type === 'CASSIE_TEACH_AGAIN' && lookAgain) lookAgain(); return false; });
// teach({ tab, q, snip: { image, region }, box, onAnswer, picture }) runs one lesson (box: where her words go in the panel)
//   q: a question. She may answer by drawing on her card (live.js) or by pointing at the page.
//   picture: one picture of another window, taken when the student asked her to look (it stands in for the tab)
async function teach({ tab = null, q = '', snip: snipped = null, box = null, onAnswer = null, picture = null } = {}) {
  tab = tab || (await activeTab());
  const run = ++teachRun, again = () => teach({ tab, q, snip: snipped, box, onAnswer, picture });
  const L = q && window.CassieLive ? window.CassieLive : null, say = window.CassieErrors.say;
  if (!box) { view.innerHTML = '<div class="teach-box"></div>'; box = view.querySelector('.teach-box'); }
  if (window.CassieTeach) window.CassieTeach.stop();
  if (window.CassieLive) window.CassieLive.stop();
  chrome.storage.local.get(['teachCursor'], (o) => { if (o.teachCursor == null) chrome.storage.local.set({ teachCursor: 'on' }); }); // (her cursor comes on with the first lesson)
  if (!tab && !picture) { teachError(box, say('teach_no_picture'), again); return; }
  box.innerHTML = `<p class="muted">${L ? esc(say('live_looking')) : q ? 'Cassie is reading your tab to answer…' : 'Cassie is looking at your tab…'}</p>`;
  // 1. can she draw on this page? (it answers with what's on it, numbered). A picture of another window has no page.
  const page = picture ? null : snipped ? ((await teachReach(tab, { type: 'CASSIE_TEACH_PING' })) ? { pictureOnly: true, items: [] } : null) : await teachReach(tab, { type: 'CASSIE_TEACH_SCAN' });
  const onPage = !!(page && Array.isArray(page.items));
  // 2. what she sees: the snip, the picture of another window, or a picture of the tab
  const image = snipped ? snipped.image : picture || await tabPicture(tab);
  if (run !== teachRun) return;
  if (!image) { teachError(box, say('teach_no_picture'), again); return; }
  // 3. her lesson as steps (CassieTeach.parse leaves out any bad step or shape; a reply that can't be
  // used is asked for once more before she says she couldn't), or, for a question, maybe a drawing
  const numbered = onPage && !snipped && !page.pictureOnly;
  const title = picture ? '' : (onPage && page.title) || (tab && tab.title) || '';
  let steps, answer, scene = null, noDraw = false;
  try {
    if (L) {
      const draw = L.wants(q);
      const got = await L.from({ send: (ask, n) => vision(image, ask, n, null, null, true), ask: L.prompt({ q, page: onPage ? { ...page, title } : { title }, draw }), count: numbered ? page.items.length : 0, draw });
      steps = got.steps; answer = got.answer; scene = got.kind === 'card' ? got.scene : null; noDraw = !!got.noDraw;
    } else {
      ({ steps, answer } = await window.CassieTeach.lessonFrom({ send: (ask, n) => vision(image, ask, n), prompt: window.CassieTeach.prompt({ q, page: onPage ? { ...page, title } : { title }, snipped: !!snipped }), count: numbered ? page.items.length : 0, q }));
    }
  } catch (e) {
    if (run === teachRun) teachError(box, L ? L.problem(e) : window.CassieTeach.problem(e), again);
    return;
  }
  if (run !== teachRun) return;
  if (onAnswer && answer) onAnswer(answer + (noDraw ? '\n\n' + say('live_no_drawing') : ''));
  if (scene) {
    // her drawing: on her card on the page, or here on her board when the page won't take it
    const about = scene.about && scene.about.el ? (() => { const it = onPage && page.items[scene.about.el - 1]; return it ? { x: it.box[0], y: it.box[1], w: it.box[2], h: it.box[3] } : null; })() : scene.about;
    if (onPage) {
      const shown = await teachReach(tab, { type: 'CASSIE_LIVE_SHOW', scene, q, shot: image, about });
      if (run !== teachRun) return;
      if (shown && shown.ok) {
        box.innerHTML = `<div class="card teach-on live-on"><p>Cassie is drawing on the page, on her card. Tap Clear on it, or press Escape, to remove what she drew.</p>
          <div class="row"><button class="btn ghost tall" type="button" data-stop>Stop</button></div></div>`;
        box.querySelector('[data-stop]').addEventListener('click', () => { teachReach(tab, { type: 'CASSIE_LIVE_STOP' }); box.innerHTML = '<p class="muted">Cassie stopped drawing.</p>'; });
        return;
      }
    }
    box.innerHTML = '<p class="teach-why" hidden></p><div class="live-mount"></div>';
    if (!picture) { const why = box.querySelector('.teach-why'); why.textContent = say('live_in_panel'); why.hidden = false; }
    L.play(scene, { mount: box.querySelector('.live-mount'), q, page: { title }, send: (ask, n) => vision(image, ask, n, null, null, true),
      onBoard: (canvas, told) => { home(); openBoard(canvas, { title: told.title, note: { headline: told.title, steps: told.steps } }); } });
    return;
  }
  if (!steps.length) { box.innerHTML = ''; return; }
  lookAgain = again;
  // 4. the lesson: on the page, or here on the picture when the page won't let her draw
  const lesson = { type: 'CASSIE_TEACH_SHOW', lesson: { steps, title: (tab && tab.title) || '', q }, region: snipped ? snipped.region : null, shot: image, numbered };
  if (onPage) {
    const shown = await teachReach(tab, lesson);
    if (run !== teachRun) return;
    if (shown && shown.ok) {
      box.innerHTML = `<div class="card teach-on"><p>Cassie is teaching on the page${snipped ? ', inside your snip' : ''}. Tap Next on her card, or press Escape to stop.</p>
        <div class="row"><button class="btn ghost tall" type="button" data-stop>Stop</button><button class="btn ghost tall" type="button" data-again>Start again</button></div></div>`;
      box.querySelector('[data-stop]').addEventListener('click', () => { teachReach(tab, { type: 'CASSIE_TEACH_STOP' }); box.innerHTML = '<p class="muted">Cassie stopped teaching.</p>'; });
      box.querySelector('[data-again]').addEventListener('click', () => teachReach(tab, lesson));
      return;
    }
  }
  box.innerHTML = '<p class="teach-why" hidden></p><div class="teach-mount"></div>';
  if (!picture) { const why = box.querySelector('.teach-why'); why.textContent = say(whyNotHere(tab)); why.hidden = false; } // (a picture of another window: she points on that picture)
  window.CassieTeach.show({ steps, title, q }, { mount: box.querySelector('.teach-mount'), image });
}
// One picture of another window (or the whole screen), only when the student asks: the browser shows its own
// box to choose what to share, she takes a single frame, and the sharing stops at once. Nothing is kept
// after the panel moves on.
async function lookOnce() {
  const md = navigator.mediaDevices;
  if (!md || !md.getDisplayMedia) throw new Error('no-share');
  const stream = await md.getDisplayMedia({ video: true, audio: false });
  try {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.srcObject = stream;
    await v.play();
    await new Promise((r) => setTimeout(r, 300)); // (a real frame arrives)
    const w = v.videoWidth, h = v.videoHeight;
    if (!w || !h) throw new Error('no-frame');
    const k = Math.min(1, 1600 / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    v.srcObject = null;
    return c.toDataURL('image/jpeg', 0.9);
  } finally { stream.getTracks().forEach((t) => t.stop()); }
}
// Ask Cassie: the answer shows here, and she draws it or points at what she means. About this tab, or about
// another window she looks at once.
function askPage() {
  const say = window.CassieErrors.say;
  let seen = null; // (the one picture of another window, until the student goes back to this tab)
  view.innerHTML = `<div class="card ask-page">
      <p class="hint">Ask Cassie about this tab. She answers here, and draws it or points at what she means.</p>
      <form class="row"><input class="tall" type="text" placeholder="Ask about this page…" aria-label="Your question about this page"><button class="btn tall" type="submit">Ask</button></form>
      <div class="look">
        <button class="btn ghost tall" type="button" id="look-window">Look at another window</button>
        <p class="hint look-note" role="status"></p>
        <figure class="look-seen" hidden><img alt="The picture Cassie took of the other window"><button class="btn ghost tall" type="button" id="look-tab">Ask about this tab instead</button></figure>
      </div>
      <div class="answer" aria-live="polite"></div>
    </div><div class="teach-box"></div>`;
  const form = view.querySelector('form'), input = form.querySelector('input'), out = view.querySelector('.answer'), box = view.querySelector('.teach-box');
  const lookBtn = view.querySelector('#look-window'), note = view.querySelector('.look-note'), fig = view.querySelector('.look-seen');
  note.textContent = say('live_once');
  const show = () => { fig.hidden = !seen; if (seen) fig.querySelector('img').src = seen; else fig.querySelector('img').removeAttribute('src'); };
  lookBtn.addEventListener('click', async () => {
    lookBtn.disabled = true;
    try { seen = await lookOnce(); note.textContent = say('live_window_ready'); } catch (e) { seen = null; note.textContent = say('live_no_window'); }
    lookBtn.disabled = false;
    show();
    if (seen) input.focus();
  });
  view.querySelector('#look-tab').addEventListener('click', () => { seen = null; show(); note.textContent = say('live_once'); input.focus(); });
  if (window.CassieMic) window.CassieMic.attach(input, { send: () => form.requestSubmit() });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) { input.focus(); return; }
    out.innerHTML = '';
    // a student at risk: care before anything else, no AI is asked (care.js)
    const hit = window.CassieCare && window.CassieCare.check(q);
    if (hit) {
      renderMd(out, window.CassieCare.reply(hit.lang));
      try { chrome.runtime.sendMessage({ type: 'CASSIE_CARE' }); } catch (err) { /* best effort */ }
      return;
    }
    teach({ q, box, onAnswer: (a) => renderMd(out, a), picture: seen });
  });
  input.focus();
}

/* ---------- Whole file ---------- */
async function wholeFile() {
  const tab = await activeTab();
  if (!tab) return;
  view.innerHTML = '<p class="muted">Checking what this tab is…</p>';
  const info = await chrome.runtime.sendMessage({ type: 'CASSIE_TAB_FILE', tabId: tab.id }).catch(() => null);
  const f = info && info.file;
  if (f && f.kind === 'image') {
    const r = await chrome.runtime.sendMessage({ type: 'CASSIE_FETCH_IMG', url: f.url }).catch(() => null);
    home();
    if (r && r.dataUrl) openBoard(r.dataUrl, { title: 'Your photo', explain: true, ctx: 'a photo: ' + f.name });
    else home('<b>Couldn’t open this photo.</b> Save it and paste it on the Board with Ctrl+V.');
    return;
  }
  if (!f) { home('<b>This tab isn’t a PDF, Google Slides, Google Doc or Office file.</b><br>For a normal web page, use <b>Snip</b> or highlight text and right-click → <b>Explain with Cassie</b>.'); return; }
  const label = { pdf: 'PDF', pptx: 'presentation', docx: 'document' }[f.kind] || 'file';
  view.innerHTML = `<p class="muted">Opening the whole ${label} in Cassie…</p>`;
  const r = await chrome.runtime.sendMessage({ type: 'CASSIE_PANEL_OPEN_FILE', tabId: tab.id }).catch((e) => ({ error: e.message }));
  if (r && r.ok) home(`<b>Opened in a new Cassie tab.</b> She’s reading the whole ${label} (${esc(r.name)}) and writing your reviewer there.`);
  else home(`<b>Couldn’t open it.</b> ${esc((r && r.error) || '')}`);
}

/* ---------- jobs sent from the right-click menu ---------- */
let lastJob = 0;
async function handleJob(job) {
  if (!job || job.at <= lastJob) return;
  lastJob = job.at;
  chrome.storage.session.remove('cassieJob');
  if (job.kind === 'text' && job.text) showTextJob(job.text, job.mode);
  else if (job.kind === 'image' && job.srcUrl) {
    view.innerHTML = '<p class="muted">Opening the picture…</p>';
    let url = job.srcUrl.startsWith('data:') ? job.srcUrl : null;
    if (!url) { const r = await chrome.runtime.sendMessage({ type: 'CASSIE_FETCH_IMG', url: job.srcUrl }).catch(() => null); url = r && r.dataUrl; }
    home();
    if (url) openBoard(url, { title: 'Your picture', explain: true });
    else home('<b>Couldn’t open that picture.</b> Right-click → Copy image, then open the Board and press Ctrl+V.');
  }
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'session' && changes.cassieJob && changes.cassieJob.newValue) handleJob(changes.cassieJob.newValue); });

/* Pop out: Cassie floats in a small window that stays on top of every other app (Word, a PDF
   reader, the desktop). The panel itself moves into the window and comes back when it closes.
   Where Chrome doesn't allow that, a small Cassie window opens instead. */
const popBtn = $('#t-pop');
let pipWin = null;
async function popOut() {
  if (pipWin) { try { pipWin.focus(); } catch (e) { /* ignore */ } return; }
  if (FLOATING) return;
  const parts = [$('header'), $('.tools'), view];
  if ('documentPictureInPicture' in window) {
    try {
      const w = await window.documentPictureInPicture.requestWindow({ width: 380, height: 560 });
      w.document.title = 'Cassie';
      document.querySelectorAll('style').forEach((st) => w.document.head.appendChild(st.cloneNode(true)));
      w.document.body.append(...parts);
      const note = document.createElement('div');
      note.className = 'popped';
      note.innerHTML = '<p>Cassie is in her floating window. It stays on top of your other apps.</p><button type="button" class="btn">Bring her back here</button>';
      note.querySelector('button').addEventListener('click', () => w.close());
      document.body.appendChild(note);
      pipWin = w;
      popBtn.setAttribute('aria-pressed', 'true');
      w.addEventListener('pagehide', () => {
        note.remove();
        document.body.append(...parts);
        pipWin = null;
        popBtn.setAttribute('aria-pressed', 'false');
      });
      return;
    } catch (e) { /* not allowed here: a small window instead */ }
  }
  chrome.windows.create({ url: chrome.runtime.getURL('panel.html?float=1'), type: 'popup', width: 400, height: 620 });
}
popBtn.addEventListener('click', popOut);
if (FLOATING) popBtn.hidden = true;

$('#t-snip').addEventListener('click', snip);
$('#t-teach').addEventListener('click', () => teach());
$('#t-ask').addEventListener('click', askPage);
$('#t-file').addEventListener('click', wholeFile);
$('#t-board').addEventListener('click', () => openBoard(null));
home();
chrome.storage.session.get('cassieJob').then((o) => handleJob(o.cassieJob)).catch(() => {});
