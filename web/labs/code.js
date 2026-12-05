/* (v359) Computing: the Code lab. Real Python, run in the browser (labs/pyworker.js), ten challenges from printing to
   functions, a Check that reads what the program printed, hints, and Cassie on an error: what it means in plain words,
   then a question that leads to the fix (not the fix itself). */
import { el, esc, group, button, row, stats } from './kit.js';

const CH = [
  { topic: 'Printing', text: 'Make Python say <b>Hello, Cassie!</b>', code: '# print shows words on the screen\nprint("Hello")\n', want: 'Hello, Cassie!', hint: 'Put exactly Hello, Cassie! between the quotes inside print( ).' },
  { topic: 'Variables', text: 'Set <code>name</code> to <b>Ana</b> and <code>age</code> to <b>12</b>, then print <b>Ana is 12</b> using the variables.', code: 'name = "Ben"\nage = 10\nprint(name + " is " + str(age))\n', want: 'Ana is 12', hint: 'Change the values in the first two lines. str(age) turns the number into words so it can join the sentence.' },
  { topic: 'Loops', text: 'Print the even numbers from <b>2 to 10</b>, one per line.', code: '# a loop runs the same lines again\nfor n in range(1, 4):\n    print(n)\n', want: '2\n4\n6\n8\n10', hint: 'range(start, stop, step) stops before stop. Try range(2, 11, 2).' },
  { topic: 'If and else', text: 'A score of <b>75</b> or more passes. Print <b>Pass</b> or <b>Try again</b> for <code>score = 75</code>.', code: 'score = 75\nif score > 75:\n    print("Pass")\nelse:\n    print("Try again")\n', want: 'Pass', hint: 'Is 75 more than 75? Use >= for “75 or more”.' },
  { topic: 'Adding up', text: 'Add all the whole numbers from <b>1 to 100</b> and print the total.', code: 'total = 0\nfor n in range(1, 10):\n    total = total + n\nprint(total)\n', want: '5050', hint: 'range(1, 101) goes from 1 up to 100.' },
  { topic: 'Lists', text: 'Print each fruit in <b>CAPITAL LETTERS</b>, one per line.', code: 'fruits = ["mango", "banana", "calamansi"]\nfor f in fruits:\n    print(f)\n', want: 'MANGO\nBANANA\nCALAMANSI', hint: 'A word has .upper(): f.upper() gives it in capitals.' },
  { topic: 'Functions', text: 'Finish <code>area(w, h)</code> so it gives back the area of a rectangle. It should print <b>20</b>.', code: 'def area(w, h):\n    return 0\n\nprint(area(4, 5))\n', want: '20', hint: 'The area of a rectangle is width times height: return w * h.' },
  { topic: 'FizzBuzz', text: 'For 1 to 15 print the number, but <b>Fizz</b> for multiples of 3, <b>Buzz</b> for 5, <b>FizzBuzz</b> for both.', code: 'for n in range(1, 16):\n    print(n)\n', want: '1\n2\nFizz\n4\nBuzz\nFizz\n7\n8\nFizz\nBuzz\n11\nFizz\n13\n14\nFizzBuzz', hint: 'n % 3 == 0 means n is a multiple of 3. Check for both (n % 15 == 0) first.' },
  { topic: 'Strings', text: 'Print the word <b>Cassie</b> backwards.', code: 'word = "Cassie"\nprint(word)\n', want: 'eissaC', hint: 'word[::-1] reads a word from the end to the start.' },
  { topic: 'Counting', text: 'Count the vowels (a, e, i, o, u) in <b>photosynthesis</b> and print how many.', code: 'word = "photosynthesis"\ncount = 0\nfor letter in word:\n    pass\nprint(count)\n', want: '4', hint: 'Inside the loop: if letter in "aeiou": count = count + 1' },
];
// what an error means, in plain words, and a question that leads to the fix
const ERRORS = [
  [/^NameError: name '(\w+)' is not defined/, (m) => [`Python doesn’t know the name <b>${esc(m[1])}</b> yet.`, `Did you spell it the same way where you made it? Did you make it before this line?`]],
  [/^SyntaxError: (.*)/, (m) => [`Python couldn’t read this line: ${esc(m[1])}.`, 'Is a bracket, a quote or a colon ( : ) missing at the end of the line?']],
  [/^IndentationError: (.*)/, (m) => [`The spaces at the start of a line are off: ${esc(m[1])}.`, 'Lines inside a loop, an if or a def need 4 spaces in front. Do they all line up?']],
  [/^TypeError: can only concatenate str \(not "(\w+)"\) to str/, (m) => [`You joined words with a ${esc(m[1])} (a number), and + can’t mix them.`, 'How could you turn the number into words first? (Try str( ).)']],
  [/^TypeError: (.*)/, (m) => [`A value is the wrong kind for what you did: ${esc(m[1])}.`, 'Is one of them a number and the other words?']],
  [/^ZeroDivisionError/, () => ['You divided by zero, which has no answer.', 'Which number below the line could be 0 here?']],
  [/^IndexError: (.*)/, (m) => [`You asked for a place in a list that isn’t there: ${esc(m[1])}.`, 'Lists start counting at 0. How many things are in the list?']],
  [/^ValueError: (.*)/, (m) => [`The value doesn’t fit: ${esc(m[1])}.`, 'What kind of value does this need, a number or words?']],
  [/input\(\) needs a person typing/, () => ['input( ) waits for someone to type, and the lab can’t type for you.', 'Could you write the value straight into the code instead?']],
];
export function explainError(err) {
  for (const [re, f] of ERRORS) { const m = String(err).match(re); if (m) return f(m); }
  return [`Python stopped: ${esc(err)}.`, 'Which line did it stop on, and what did you expect that line to do?'];
}
export const outputMatches = (out, want) => String(out).replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').trim() === want;

const codeLab = {
  id: 'code', name: 'Code lab: Python', subject: 'computing', levels: ['hs', 'college'], topic: 'programming in Python: printing, variables, loops, if and else, lists, functions',
  blurb: 'Write real Python and run it. Ten challenges, from Hello to functions, and Cassie when it breaks.',
  words: 'code coding programming python program computer science loop if else function variable list computing',
  icon: '<path d="M16 14l-8 10 8 10M32 14l8 10-8 10M27 10l-6 28"/>',
  tries: CH.map((c, i) => `Challenge ${i + 1}: ${c.topic}`),
  hints: CH.map((c) => c.hint),
  about: 'This is real Python (Pyodide, Python made to run in a web browser). The first time it opens it downloads about 13 MB, once; after that it starts in a second.\nYour code runs on its own, away from the page, so a loop that never ends is simply stopped after 5 seconds. input( ) can’t be typed here: write the value in your code. Only Python’s own built-in modules can be imported.',
  mount({ stage, panel, api }) {
    let at = 0, worker = null, ready = false, busy = false, seq = 0, last = null;
    const codes = CH.map((c) => c.code);
    const box = el('div', 'cl'); stage.appendChild(box);
    box.innerHTML = `<div class="cl-task"></div>
      <div class="cl-ed"><pre class="cl-gut" aria-hidden="true"></pre><textarea class="cl-code" spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="Your Python code"></textarea></div>
      <div class="cl-run"><button type="button" class="cl-go" data-a="run"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>Run</button><button type="button" data-a="check">Check</button><button type="button" data-a="hint">Hint</button></div>
      <div class="cl-out" aria-live="polite"><p class="cl-lbl">Output</p><pre class="cl-pre"></pre></div>
      <div class="cl-say" aria-live="polite"></div>`;
    const ta = box.querySelector('.cl-code'), gut = box.querySelector('.cl-gut'), pre = box.querySelector('.cl-pre'), say = box.querySelector('.cl-say');
    const lines = () => { gut.textContent = ta.value.split('\n').map((_, i) => i + 1).join('\n'); };
    function show() {
      const c = CH[at];
      box.querySelector('.cl-task').innerHTML = `<b>Challenge ${at + 1} of ${CH.length} · ${esc(c.topic)}</b><br>${c.text}`;
      ta.value = codes[at]; lines(); pre.textContent = ready ? '' : 'Getting Python ready…'; say.innerHTML = '';
      st.set([['Challenge', `${at + 1} of ${CH.length}`], ['Topic', c.topic], ['Python', ready ? 'Ready' : 'Getting ready']]);
    }
    ta.addEventListener('input', () => { codes[at] = ta.value; lines(); });
    ta.addEventListener('scroll', () => { gut.scrollTop = ta.scrollTop; });
    ta.addEventListener('keydown', (e) => { // (Tab writes 4 spaces, as Python wants)
      if (e.key !== 'Tab' || e.shiftKey) return; e.preventDefault();
      const s = ta.selectionStart; ta.setRangeText('    ', s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input'));
    });
    function boot() {
      if (worker) return;
      worker = new Worker(new URL('./pyworker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => { if (e.data && 'warm' in e.data) { ready = !!e.data.warm; if (!busy) pre.textContent = ready ? 'Python is ready. Press Run.' : 'Python couldn’t start here. Connect to the internet once, then open the lab again.'; st.set([['Challenge', `${at + 1} of ${CH.length}`], ['Topic', CH[at].topic], ['Python', ready ? 'Ready' : 'Not available']]); } };
      worker.postMessage({ warm: true });
    }
    function run(check) {
      if (busy) return; busy = true; boot();
      const id = ++seq, code = ta.value; pre.textContent = ready ? 'Running…' : 'Getting Python ready (the first time takes a little while)…'; say.innerHTML = '';
      const stop = setTimeout(() => { if (id !== seq || !busy) return; worker.terminate(); worker = null; ready = false; busy = false; pre.textContent = '(stopped)'; say.innerHTML = '<div class="cl-bad"><b>It ran for too long, so Cassie stopped it.</b> Is there a loop that never ends? Check what changes each time round.</div>'; }, ready ? 5000 : 60000);
      const prev = worker.onmessage;
      worker.onmessage = (e) => {
        if (e.data && 'warm' in e.data) { prev(e); return; }
        if (e.data.id !== id) return;
        clearTimeout(stop); busy = false; ready = !e.data.startup; worker.onmessage = prev; last = e.data;
        if (e.data.startup) { pre.textContent = ''; say.innerHTML = '<div class="cl-bad"><b>Python couldn’t start.</b><p>This is not your code. The first run downloads Python once, so it needs internet that one time. Press Run again.</p></div>'; return; }
        pre.textContent = e.data.out || (e.data.ok ? '(nothing printed)' : '');
        if (!e.data.ok) {
          const [what, ask] = explainError(e.data.error);
          say.innerHTML = `<div class="cl-bad"><b>${esc(e.data.error)}</b>${e.data.line ? ` <span>(line ${e.data.line})</span>` : ''}<p>${what}</p><p class="cl-q">${ask}</p>${api.canAsk() ? '<button type="button" data-a="ask">Ask Cassie about this error</button>' : ''}</div>`;
          return;
        }
        if (check) {
          const good = outputMatches(e.data.out, CH[at].want);
          say.innerHTML = good ? `<div class="cl-ok"><b>✓ Correct.</b> ${at < CH.length - 1 ? 'On to the next one when you’re ready.' : 'That’s all ten. Well done!'}</div>`
            : `<div class="cl-bad"><b>Not yet.</b> It printed something different from what the challenge asks.<p class="cl-q">Look at the output above: which line is not what you want?</p></div>`;
          if (good) api.check(at);
        }
      };
      worker.postMessage({ id, code });
    }
    box.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      if (b.dataset.a === 'run') run(false);
      else if (b.dataset.a === 'check') run(true);
      else if (b.dataset.a === 'hint') say.innerHTML = `<div class="cl-hint"><b>Hint.</b> ${esc(CH[at].hint)}</div>`;
      else if (b.dataset.a === 'ask' && last) {
        b.disabled = true; b.textContent = 'Cassie is looking…';
        try {
          const a = await api.ask(`I'm learning Python. My code:\n${ta.value}\nIt stopped with: ${last.error}${last.line ? ` (line ${last.line})` : ''}.\nExplain what the error means in plain words, then ask me one question that helps me find the fix myself. Don't give me the fixed code.`);
          b.replaceWith(Object.assign(el('p', 'cl-cassie'), { textContent: a }));
        } catch (err) { b.textContent = (err && err.friendly && err.message) || 'Cassie isn’t free right now. Try again in a moment.'; }
      }
    });
    const g = group(panel, 'Challenges');
    const pick = row(g, 'lab-chips');
    CH.forEach((c, i) => button(pick, `${i + 1} · ${c.topic}`, () => { at = i; show(); pick.querySelectorAll('button').forEach((x, j) => x.setAttribute('aria-pressed', String(j === at))); }, 'chip'));
    pick.querySelector('button').setAttribute('aria-pressed', 'true');
    const r1 = row(panel, 'lab-row-btns');
    button(r1, 'Next challenge', () => { at = (at + 1) % CH.length; show(); pick.querySelectorAll('button').forEach((x, j) => x.setAttribute('aria-pressed', String(j === at))); });
    button(r1, 'Start this one again', () => { codes[at] = CH[at].code; show(); });
    panel.appendChild(el('p', 'lab-note', 'Real Python, run on this device. The first time it downloads about 13 MB; after that it opens in a second, even with no internet.'));
    const st = stats(panel);
    show(); boot();
    return {
      state: () => `Code lab, challenge ${at + 1} (${CH[at].topic}): ${CH[at].text.replace(/<[^>]+>/g, '')}\nMy code:\n${ta.value}\nOutput: ${pre.textContent}`,
      destroy: () => { if (worker) worker.terminate(); box.remove(); },
    };
  },
};

export const COMPUTING = [codeLab];
