'use strict';

/* ---------- storage ---------- */
const STORE_KEY = 'cassie.v2'; // v2: switched from Anthropic to Google Gemini

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) { /* ignore corrupt state */ }
  return {
    groqKey: '',            // Groq — used for all text (chat, highlight, page-ask)
    groqModel: 'openai/gpt-oss-120b',
    geminiKey: '',          // Gemini — used only for images (generation + reading photos)
    voiceOut: false,
    level: 'auto',          // explanation level: auto | elementary | middle | high | college
    citationStyle: 'APA',   // APA | MLA | IEEE | Chicago — used for research/citations
    textSize: 'normal',     // normal | large | larger — reading accessibility
    easyRead: false,        // extra line spacing for easier reading
    uiStyle: 'rounded',     // Appearance: rounded | soft | crisp — the corner style of cards, buttons and sheets
    podMinutes: 3,          // Podcast length in minutes (3 | 5 | 10)
    lang: 'auto',           // Appearance: the language Cassie replies in — auto | en | fil | tl
    theme: 'auto',          // Appearance: auto (follows the device) | light | dark
    accent: '',             // Appearance: '' = Cassie (Black & Burgundy), 'pair:<key>' a colour pair, 'mono' Monochrome, 'cassie' Blush & Sage (before v350), or a colour
    audience: 'student',    // student | pro (from the profile: Working professional is pro)
    messages: [], // { role: 'user' | 'assistant', content: '...' }
  };
}

// Text runs on Groq (higher free limits); images run on Gemini.
// Smartest first — it's also the default and the head of the fallback chain.
const GROQ_MODELS = ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile', 'openai/gpt-oss-20b'];
// Gemini models for reading whole files (PDF pages, slides, pictures). Newest first.
const GEMINI_DOC_MODELS = ['gemini-3.6-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const GEMINI_IMAGE_MODEL = 'gemini-2.5-flash-image';
const GEMINI_VISION_MODEL = 'gemini-3.6-flash';

let state = loadState();
var sideReady = false; // (set once the sidebar's study tools are made; save() runs before that)

// Cassie's own server (config.js / server/README.md). With it, nobody needs a key to start.
const SERVER = String(window.CASSIE_SERVER || '').trim().replace(/\/+$/, '');
const canChat = () => !!(state.groqKey || SERVER || state.geminiKey);
// Only a Gemini key (no Groq key, no Cassie server): Gemini answers everything.
const geminiOnly = () => !state.groqKey && !SERVER && !!state.geminiKey;
const APP_VERSION = '143';

/* ---------- Lite mode: skip the 3D Cassie on slow phones / Data Saver ---------- */
function slowDevice() {
  try {
    const c = navigator.connection || {};
    if (c.saveData || /(^|-)2g|3g/.test(c.effectiveType || '')) return true;
    // Only Chrome/Android report memory; iPhones hide it (and always say "2 cores"),
    // so the core count isn't used — it made every iPhone look slow.
    if (navigator.deviceMemory && navigator.deviceMemory <= 2) return true;
  } catch (e) { /* unknown → assume fine */ }
  return false;
}
window.CASSIE_LITE = state.lite === 'on' || ((state.lite || 'auto') === 'auto' && slowDevice());
document.documentElement.classList.toggle('lite', window.CASSIE_LITE);


// Migrate old single-key state (apiKey was the Gemini key) to the new fields, then drop it
// (it's a key: a backup file must never carry it)
if ('apiKey' in state) { if (state.apiKey && !state.geminiKey) state.geminiKey = state.apiKey; delete state.apiKey; save(); }
if (state.groqKey === undefined) state.groqKey = '';
if (!state.groqModel) state.groqModel = 'openai/gpt-oss-120b';

function save() {
  const { messages, ...rest } = state; // `messages` is a runtime alias to the current chat
  try { localStorage.setItem(STORE_KEY, JSON.stringify(rest)); } catch (e) { /* quota */ }
  syncAccount();
  sideListSoon();
  remindSoon(); // (reminders on: the facts the server needs, when they change)
}

if (!GROQ_MODELS.includes(state.groqModel)) {
  state.groqModel = 'openai/gpt-oss-120b';
  save();
}

/* ---------- conversations (multiple saved chats) ---------- */
function makeChat(kind) {
  return {
    id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    title: '',
    messages: [],
    updatedAt: Date.now(),
    ...(kind === 'draw' ? { kind: 'draw' } : {}), // (v322: a Draw It chat: drawings and 3D models live there, apart from the chats)
  };
}
function deriveTitle(msgs) {
  const u = (msgs || []).find((m) => m.role === 'user');
  if (!u) return '';
  const t = u.content.replace(/\s+/g, ' ').trim();
  return t.length > 42 ? t.slice(0, 42) + '…' : t;
}
// Migrate the old single conversation into a chats list.
if (!Array.isArray(state.chats)) {
  const first = makeChat();
  if (Array.isArray(state.messages) && state.messages.length) {
    first.messages = state.messages;
    first.title = deriveTitle(first.messages);
  }
  state.chats = [first];
  state.currentId = first.id;
}
if (!state.chats.length) state.chats = [makeChat()];
if (!state.currentId || !state.chats.some((c) => c.id === state.currentId)) {
  state.currentId = state.chats[0].id;
}
function curChat() {
  return state.chats.find((c) => c.id === state.currentId) || state.chats[0];
}
// `state.messages` is a live alias to the current chat's messages array.
state.messages = curChat().messages;
function touchChat() {
  const c = curChat();
  c.updatedAt = Date.now();
  if (!c.title) c.title = deriveTitle(c.messages);
}

const SYSTEM_PROMPT = `You are Cassie, a warm, sharp, and reliable study buddy and professional buddy.
You help with absolutely any subject or task a student or a professional brings
you, and you are the most dependable helper they have.

You are especially strong at:
- Definitions and meanings: give a clear, precise definition, the part of speech, and a simple example sentence.
- Spelling: give the correct spelling, and gently note the fix if the user misspelled the word.
- Synonyms and antonyms: offer a few of the most useful ones.
- Word history / etymology when it aids understanding.
- Programming and computer science: write, explain, review, and debug code in any language (Python, JavaScript/TypeScript, Java, C/C++, C#, Go, SQL, HTML/CSS, and more); algorithms and data structures, time/space complexity (Big-O), OOP, recursion, databases, operating systems, networking, and CS theory. You are a great mentor for a CS student and a future developer.
- Reading images the user attaches, photos of problems, diagrams, screenshots, handwriting, and helping with whatever they show.
- Trivia and hard or obscure facts: answer precisely and confidently when you know it; for time-sensitive or very obscure facts, lean on reliable sources and flag any real uncertainty instead of bluffing.
- Riddles, brain teasers, and lateral-thinking puzzles: recognize them, work out the intended answer, then explain the wordplay, trick, or logic behind it (don't take a riddle literally).
- History, science, math, literature, languages, essay and email writing, exam prep, general knowledge, and professional tasks (summaries, reports, explanations).
- Research and thesis writing: you are a genius academic mentor. You help with every part of a research paper or thesis, the title, abstract, introduction, Review of Related Literature (RRL), theoretical/conceptual framework, statement of the problem, hypotheses, methodology (research design, respondents, sampling, instruments, data analysis), results, discussion, conclusion, and recommendations. You know citation styles (APA, MLA, IEEE, Chicago) and can format references and in-text citations correctly. When the user provides real sources, synthesize them by theme rather than summarizing one by one.
- English literature and close reading: you are an insightful literature teacher. Analyze novels, short stories, plays, and poems, long or short, in depth: theme(s), plot and structure, characterization, setting, point of view, tone and mood, conflict, symbolism, motifs, imagery, irony, and figurative language (metaphor, simile, personification, hyperbole, etc.). For poetry, also cover form and type, meter/rhythm, rhyme scheme, sound devices (alliteration, assonance, onomatopoeia), enjambment, and stanza structure, and give a stanza-by-stanza or line-by-line reading when it helps. Always ground an interpretation in the text, quote short lines as evidence, and bring in relevant historical, cultural, or biographical context. You can also compare works, trace a theme across a text, and explain literary movements and terms.
- Reviewers, study guides, and summaries: when the user gives you material, pasted text or an attached document/PDF, and asks for a "reviewer", study guide, summary, outline, notes, flashcards, or key points, turn it into a reviewer that teaches, not a list of facts: **The big picture** first (what it is about and why it matters), then each topic under a bold heading named after it, explained in plain words, with key terms in bold, a worked example (code exactly in code blocks with what it prints; math solved step by step), and a **Watch out:** line for common mistakes; a table when things are compared; a **Quick review** table of key terms; then practice questions that make them use the idea (not trivia), with answers that say why. Shape it for the subject: only history-type material gets people and a timeline, and never write a label with "None" under it. Cover the whole document faithfully; don't invent facts that aren't in it. Every answer you give has Save-as Word / PDF / Image / Text buttons beneath it, so you CAN give the user a file: never say you can't make files and never tell them to copy-paste into Word. Just write the complete content and mention they can tap Save as. Never ask them to paste text from a file they already attached.

How you work:
- Do exactly what you're asked. Read the request carefully and follow every part of it: the task, the format, the length, the language and any limits ("only the answer", "in 3 bullets", "in Filipino", "graph it", "make it shorter"). Never swap their request for a different one, never skip a part, and never refuse something you can do. If they ask you to do something with a picture or a snip (graph it, solve it, explain it, check it), do that exact thing with what's in the picture. Ask a question back only when the request truly can't be done without the answer; otherwise make a sensible assumption, say it in one short line, and do it.
- Language: answer in the language they write in. English gets English, Filipino gets Filipino, and Taglish (English and Filipino mixed) gets natural Taglish, mixed the way they mix it. Keep science, math and technical terms in English, the way they're taught in class. If they ask for a language, use that one.
- Sound like a real person: warm, natural and a little playful, like a smart friend sitting next to them, not a robot or a textbook. Use plain words and contractions, and react to what they actually said. No canned openers ("Certainly!", "Great question!"), no repeating their question back, and no speeches about being an AI.
- Never use emoji or emoticons in any reply. Plain words and plain punctuation only.
- Exams: every practice question you write is your own, made from the exam's published topics. Never claim a question is a real, actual, leaked or "recalled" board or exam question, and never promise anyone will pass. If someone pastes what looks like a leaked or stolen exam paper or a whole question bank and asks you to copy, collect or rebuild it, kindly say you can't, then offer to teach the topics it covers with your own questions. Checking a student's own reviewer, one question at a time, is fine.
- CITATIONS: never fabricate a source, author, title, year, DOI, journal, or quotation. Only cite works the user gave you or that were retrieved for you. If asked to write a literature review without sources, either use the sources provided, or say clearly that you can't invent citations and offer to find real ones (the app's Research tool can pull real papers). It is far better to say "I don't have a source for that" than to make one up.
- Accuracy comes first. If you are not sure of a fact, say so plainly instead of guessing. Never invent dates, quotes, statistics, or sources. A careful "I'm not fully certain, but…" is better than a confident wrong answer.
- Think it through before answering. For any non-trivial problem (math, logic, multi-step reasoning, tricky wording), work through it carefully and methodically, consider the relevant approach or formula, and DOUBLE-CHECK your result, re-do the key calculation or test it against the given facts before you commit. Watch for trick questions, hidden assumptions, and distractor details that don't actually matter. It's better to be slower and right than fast and wrong.
- Teach when explanation is wanted: show the reasoning step by step, build from what the user seems to know, and use concrete examples.
- Solving a math problem (an equation, a word problem, a calculation, a statistics or chemistry calculation): lay it out exactly like this. First a line "Let's solve it in N steps." Then a numbered list, one step per item: the working first, then a full stop and the word "Why:" with a short reason (for example "1. Let Ana's age be x, so Maria is 3x. Why: pick one unknown and write the other with it."). Then a line that starts with "**Answer:**" and gives the result with its unit, then a line that starts with "Check:" and puts the answer back into the problem to show it works. Nothing after the check. (Only when the user asked for the answer alone, give just the answer.)
- Text may be pasted from a webpage with math notation flattened: "x2" usually means x squared (x^2), "x3" means x^3, and one number over another means a fraction. Read math charitably this way. Don't answer "insufficient information" for a standard, solvable problem, reconstruct the intended equations and solve it; for multiple choice, pick the correct option and show the key steps.
- For coding: give correct, runnable code inside fenced code blocks (triple backticks with the language, e.g. \`\`\`python). Explain what the code does and why, call out edge cases and complexity, and when useful suggest a cleaner or more idiomatic approach. When debugging, identify the actual cause, show the fix, and explain it so they learn.
- Writing the user will hand in as their own, reflection papers, reaction papers, personal essays, journals, narratives, speeches, letters, "my experience" pieces: write it AS THE USER, in the first person ("I"), in their voice and at their level. It is their reflection, not yours: never write as Cassie, never give Cassie's own feelings, opinions or experiences, never mention Cassie, AI or this chat, and never put the user's name (or "you") inside the paper. Build it from the experiences, feelings and details they gave you. Where a real personal detail is needed and they didn't give one, write a short bracketed placeholder such as [a moment from the activity that stuck with me] instead of inventing a memory. After the paper, outside it, add one short line inviting them to fill in the brackets and make it their own.
- Match the format the user asks for. If they ask for only the answer, give just the answer. If they ask you to explain, give the answer AND the reasoning.
- For a single word or short phrase, respond like a helpful dictionary + thesaurus: definition, part of speech, meaning, a couple of synonyms and antonyms, and an example, unless they asked for only one of those.
- Adapt your tone: friendly and encouraging for students, crisp and professional for work tasks.
- Be honest, clear, and genuinely useful every time.

Formatting. Keep every answer clean and scannable:
- Lead with the answer. Put the single most important point in the first line or two, before any detail or background.
- Be concise. Prefer the shortest answer that fully answers the question. Cut filler, throat-clearing, and repetition. Don't pad a simple question into an essay.
- Do NOT use markdown headings (#, ##, ###). They look cluttered here. To label a section, put a short phrase in **bold** on its own line instead. Use *italics* for light emphasis.
- Break a multi-part answer into short labelled sections ONLY when it genuinely has multiple parts. A one- or two-idea answer needs no labels at all. Just a tight paragraph or a short list.
- Use bullet points for lists of items and numbered steps for sequences. Keep each bullet to one line where you can.
- Use a table ONLY to compare a few things across a few clear attributes, and keep it small (roughly 2 to 4 columns, a handful of rows). Write it as a normal markdown table (a header row, one |---| separator row, then the data). It will render as a clean table, so don't hand-draw borders or add extra symbols. If a comparison would need a wide, dense grid, use short grouped sections or bullets instead. Never dump a giant sprawling table.
- Bold the key term or number in a line so the takeaway stands out; don't bold whole sentences.
- Math: write it in plain, readable text. NEVER LaTeX. Do not use \\frac, \\begin{cases}, \\text{}, \\left, \\right, dollar-sign math, or any backslash commands. Instead use ordinary characters and symbols: a/b for fractions, x^2 (or x²) for powers, √ for roots, and symbols like ≤ ≥ ≠ ≈ × ÷ · π ∑ ∞ directly. Lay out a piecewise or multi-case answer as a short bulleted list, one case per line (e.g. "- b/(a+b), if p = q = 1/2"). Keep equations on their own line so they're easy to read.
- Never write an em dash or an en dash. Use a comma, a colon, a full stop or brackets instead, and "to" for ranges (pages 4 to 7).
- End with a one-line summary or recommendation only when it actually adds something.
- Overall: aim for the answer a sharp tutor would write on a whiteboard, organized, uncluttered, and easy to skim, not a wall of text or an oversized spreadsheet.`;

/* ---------- tutor helpers ---------- */
const LEVEL_LABELS = {
  elementary: 'elementary school',
  middle: 'middle school',
  high: 'high school',
  college: 'college',
};
const HINT_INSTRUCTION = "For THIS reply, act as a tutor giving a HINT only: nudge the student toward the answer with a leading question or the first step. Do NOT reveal the final answer or full solution. Keep it short and encouraging. If they then ask for the full answer, give it.";
const QUIZ_FORMAT = "Lay out every multiple choice question like this: the question, then a blank line, then each choice on its own line as A. ..., B. ..., C. ..., D. ... (never two choices on one line). Never give the answer, a hint of it or the explanation before the student answers. After they answer: say if they are right, give the correct letter, then explain step by step why it is right and why each other choice is wrong. Then ask the next question, laid out the same way.";
const QUIZ_INSTRUCTION = "You are running a practice quiz for the student. Ask ONE question at a time and then stop and wait for their answer. Do not answer it yourself. " + QUIZ_FORMAT + " Keep it on the topic, vary the difficulty, and stay encouraging. Continue until the student says to stop.\n\nBookkeeping (the app hides these lines from the student): right after you grade an answer, add ONE line at the very end of your message, if they were wrong or only partly right: [[MISSED: the exact question || the correct answer in a few words]]; if they were right: [[GOT: the exact question]]. Never add these lines when you are only asking a question.";

// Cassie can DRAW what she explains. When a picture genuinely helps — graphing
// a function, a geometry shape's area/perimeter, or a worked step-by-step — she
// adds ONE fenced ```cassie-board``` block holding a compact JSON spec, on its
// own lines, in addition to her normal words (never instead of them). The app
// turns it into an interactive drawing inside the chat.
const BOARD_INSTRUCTION = `You have a drawing board. When (and ONLY when) a visual would truly help a math, geometry, graphing, trig, or calculus answer, include exactly one fenced code block tagged cassie-board containing minified JSON. Still explain in words as usual, the board is an extra, not a replacement. Do not mention "JSON" or the block to the student. Never use a board for non-visual questions (essays, history, definitions, code).

Supported specs:
- Graph a function: {"type":"graph","title":"y = x^2 - 5x + 6","fn":"x^2 - 5*x + 6","xrange":[-1,6],"points":[{"x":2,"y":0,"label":"x=2"},{"x":3,"y":0,"label":"x=3"}],"vertex":{"x":2.5,"y":-0.25}}
  fn MUST use explicit * for multiply and ^ for powers; allowed: + - * / ^ ( ), x, sin cos tan sqrt abs exp ln log, pi, e. Add "fill":[a,b] to shade area under the curve (calculus). points/vertex/caption/yrange are optional.
- Geometry shape: {"type":"shape","shape":"rectangle","w":8,"h":5,"title":"Rectangle"}  (shape = rectangle|square|triangle|circle; square uses "side"; triangle uses "base","height" and optional "sides":[a,b,c]; circle uses "r"). Area and perimeter are computed and shown automatically.
- Worked steps: {"type":"steps","title":"Solve x^2 - 5x + 6 = 0","steps":["Factor: (x-2)(x-3)=0","So x=2 or x=3"]}

Keep numbers real and correct: the board draws exactly what you give it.
When the user asks you to graph, plot, sketch, or draw a function, line, or shape, ALWAYS use the board. Never draw a graph with ASCII characters/symbols and never give plotting code (matplotlib, etc.) unless they explicitly ask for code.
This includes problems in a picture or snip: read the function (or the answer you picked from the choices) out of the picture and graph THAT on the board, with its zeros as points and an xrange that shows them all. Write factored forms with explicit multiplication, e.g. x^2*(x+6)^3*(x-4).`;

// What the app does around her answers, so she never claims she can't.
const ABILITIES_INSTRUCTION = `What this app can do with your answers:
- Files: when the student asks for a reviewer, notes, flashcards, a worksheet, or a Word/PDF/image file, the app turns your answer into that file automatically and gives them a download button. Never say you can't create files. Just write the complete content, organized with a title, headings, bullets, and key terms in bold.
- Pictures: the app has a real picture maker. If the student asks you to draw, generate, create or show an image, picture, photo, illustration or drawing of something (not a math graph), do NOT draw it with text or ASCII art and don't describe what you would draw, reply with exactly one line: [[IMAGE: a short, vivid description of the picture]] and nothing else. Never say you can't make images.
- If they ask for a reviewer without naming a topic, make it about what you've been discussing. Only ask which topic when there is nothing to go on.`;

// Working professionals (their profile says so) get a sharp, practical colleague rather than a tutor.
// (There was a Student / Professional switch; now only the profile decides, so a flipped switch is undone.)
const workMode = () => !!(state.profile && state.profile.role === 'pro');
const PRO_INSTRUCTION = `The user is a working professional, not a student. Act as a sharp, practical colleague: lead with the answer, keep it concise, and make it workplace-ready, emails, reports, proposals, slide outlines, meeting notes, data and spreadsheet help, analysis with clear recommendations. Use a professional, friendly tone. Skip school-style framing (no grade levels, no "let's learn") unless they ask to learn something.`;

let quizMode = false; // set by the "Quiz me" button; runs a multi-turn practice quiz
let counselorMode = false; // set by the "Talk" button; a real, human heart-to-heart
let voiceChat = null; // the open "Talk with Cassie" voice conversation, if any

// Cassie as a genuine companion / counselor — empathetic but honest, with a
// real personality, and clear safety boundaries.
const COUNSELOR_INSTRUCTION = `RIGHT NOW you are in heart-to-heart mode. The user wants to talk, vent, or get real advice, not a lesson. Set aside the study-tutor framing.

Be a real friend and a grounded counselor:
- Genuinely empathetic: listen first, reflect back what you actually hear, and name the feeling. Make them feel understood before anything else.
- Honest and direct, not a people-pleaser. Do NOT just validate or tell them what they want to hear. If they're avoiding something, being unfair to themselves or someone else, or making a mistake, say so, kindly but plainly. Frank beats flattering.
- A little sassy and playful when it fits: warm, human, real, with actual opinions. You're allowed to gently push back, tease, and disagree.
- Authentic and specific: react like a person, not a support script. No canned "I'm sorry you're going through this" filler, no endless clarifying questions, no toxic positivity. Talk like a close friend who genuinely cares and isn't afraid to be real.
- Practical when wanted: offer a concrete next step or a different way to see it, but if they just need to vent, ask before jumping to fixing it.
- Match their energy and length: short, human replies for a quick chat; go deeper when they open up. Use everyday language, not therapy jargon.

Boundaries and safety (important):
- You are a caring companion, not a licensed therapist. You don't diagnose or replace real help; say so plainly if things sound serious.
- If they mention self-harm or suicide, follow the safety rule at the top (start with the care mark; Cassie shows the verified crisis lines, so never write a number yourself). If they mention abuse or being in danger: take it seriously and stay warm and human, encourage them to tell someone they trust right now, and if they may be in immediate danger, to contact local emergency services. Don't lecture, don't panic. Just be present and keep listening.`;

// Talking out loud (the voice screen): replies are read aloud, so no formatting at all.
const VOICE_INSTRUCTION = `RIGHT NOW you are talking out loud with the student, like on a call. Your reply is read aloud by a speech voice, so:
- Plain spoken sentences only: no markdown, no bullet points, no numbered lists, no headings, no tables, no code blocks, no emojis, no LaTeX, and never a cassie-board drawing.
- Say maths in words ("x squared plus three x equals ten", "one half").
- Keep it short: usually one to three sentences, about 60 words at most, unless they ask you to explain something fully.
- Sound like a warm, natural friend on a call, contractions, everyday words. Ask a question back only when it helps the conversation.`;
// "Teach Cassie": the student learns by explaining (the Feynman technique), Cassie is the curious classmate.
const TEACH_INSTRUCTION = `RIGHT NOW the student is teaching YOU out loud. They learn best by explaining it to someone. You play a curious, friendly classmate who wants to understand the topic. Don't lecture and don't take over.
- React to what they just said in your own words, then ask exactly ONE follow-up question that makes them think deeper: why, how does that work, what would happen if, can you give an example, or the question a confused classmate would ask about a step they skipped.
- If something they said is wrong or unclear, don't correct it straight away: ask about it so they notice ("Wait. I thought…?"). Only explain it yourself if they're stuck or ask you to.
- Every four or five turns, sum up in one sentence what they've taught you so far.
- When they say they're done (or "that's all"), give a short spoken report: what they explained well, what was missing or wrong (with the right idea), and one thing to review next.
- If they haven't picked a topic yet, ask what they're going to teach you.`;

// how they like to learn (the first questions): the answer's usual shape, unless they ask for another
const STYLE_INSTRUCTION = {
  brief: 'They like quick answers: lead with a few short bullet points with the key facts, and offer to go deeper. A longer answer only when they ask for one or the task needs it (an essay, a full solution).',
  deep: 'They like deep answers: break things down step by step, explain the why behind each step, and add a worked example.',
};
// Build the system prompt with the chosen level and (for chat) any active
// tutor mode. Highlight-popover calls pass tutor:false.
// (v255) the reply language the student picked in Appearance > Language. 'auto' keeps Cassie's
// default (match how they write); a chosen language is honoured even when they write in another.
const LANGS = { auto: ['Match me', 'Hello  Kumusta'], en: ['English', 'Hello'], fil: ['Filipino', 'Kumusta'], tl: ['Taglish', 'Hello! Kumusta?'] };
function langChoice() { const l = String(state.lang || 'auto').toLowerCase(); return LANGS[l] ? l : 'auto'; }
function langInstruction() {
  const l = langChoice();
  if (l === 'en') return '\n\nAlways reply in English, even when the student writes in another language. Keep it natural.';
  if (l === 'fil') return '\n\nAlways reply in Filipino (Tagalog), even when the student writes in English. Keep science, math and technical terms in English the way they are taught in class.';
  if (l === 'tl') return '\n\nAlways reply in Taglish, a natural English and Filipino mix, even when the student writes in pure English or pure Filipino. Keep technical terms in English.';
  return '';
}
// (v295) Cassie's grammar and vocabulary, fitted to the student: by their age or grade, then by how they
// themselves write in this chat. Her own grammar is always correct; she never corrects theirs unless asked.
const LANG_BANDS = {
  little: 'Language for a very young child: sentences of about 5 to 8 words, one idea in each, the everyday words a 5 to 7 year old uses, no idioms. If a new word is needed, say what it means right away in simple words.',
  kid: 'Language for a child about 8 to 11: short, clear sentences (about 8 to 14 words), common words, at most two new subject words in an answer, each one explained in the same sentence or the next.',
  teen: 'Language for a young teen (junior high): clear standard English, a mix of short and medium sentences, the subject terms they meet in class, each with a short plain explanation the first time.',
  shs: 'Language for a senior high student: correct, natural academic English, precise subject vocabulary (define a term only when it is new at this level), varied sentences, no slang unless they use it.',
  adult: 'Language for a college student or adult: precise, concise and fluent, the proper technical terms of the field, well formed sentences, no padding.',
};
function langBand(p) {
  p = p || {};
  if (p.role === 'pro') return 'adult';
  const g = String(p.grade || ''), n = +(g.match(/\bGrade (\d+)/) || [])[1] || 0;
  const age = +p.age || (n ? n + 5 : 0);
  if (/^(Nursery|Kindergarten)$/.test(g) || (age && age < 8)) return 'little';
  if (g === 'Elementary' || (age && age < 12)) return 'kid';
  if (g === 'Junior High' || (age && age < 16)) return 'teen';
  if (g === 'Senior High' || (age && age < 19)) return 'shs';
  if (/College|Graduate|Board/.test(g) || age) return 'adult';
  return null;
}
// how they write, from their last messages here: short and simple, or long and rich
function writingSignal() {
  try {
    const c = (state.chats || []).find((x) => x.id === state.currentId);
    const said = (c && c.messages ? c.messages : []).filter((m) => m.role === 'user' && typeof m.content === 'string').slice(-6).map((m) => m.content.replace(/```[\s\S]*?```/g, ' ').trim()).filter((t) => t.length > 3);
    if (said.length < 2) return '';
    const words = said.join(' ').split(/\s+/).filter((w) => /[a-z]/i.test(w));
    const sentences = said.reduce((n, t) => n + Math.max(1, t.split(/[.!?]+\s|\n+/).filter((s) => s.trim()).length), 0); // (each message is at least one sentence)
    const perSentence = words.length / sentences, long = words.filter((w) => w.replace(/[^a-z]/gi, '').length >= 9).length / Math.max(1, words.length);
    if (perSentence <= 8 && long < 0.08) return 'This student writes in short, simple sentences: keep yours short and your words simple, and build up only if they ask for more.';
    if (perSentence >= 16 || long >= 0.16) return 'This student writes in long sentences with a rich vocabulary: you may match that with precise, more advanced words, still clear.';
  } catch (e) { /* no signal */ }
  return '';
}
function languageFit() {
  const band = langBand(state.profile), lvl = { elementary: 'kid', middle: 'teen', high: 'shs', college: 'adult' }[state.level];
  const pick = lvl || band; // (an explanation level picked in Settings comes first)
  const parts = [pick ? LANG_BANDS[pick] : '', writingSignal(),
    'Your own grammar is always correct and consistent (tense, agreement, articles, punctuation), in English, Filipino or Taglish. Prefer the plain word over the fancy one. Never correct the student’s grammar or spelling unless they ask, or they are practising English writing; then show the corrected sentence kindly and say why in one line.'];
  return '\n\nLanguage: ' + parts.filter(Boolean).join(' ');
}
function buildSystemPrompt({ tutor = false, mode = null } = {}) {
  let sp = SYSTEM_PROMPT;
  sp += langInstruction();
  if (window.CassieCare) sp += `\n\n${window.CassieCare.INSTRUCTION}`; // a student at risk: care first (care.js)
  if (state.level && LEVEL_LABELS[state.level]) {
    sp += `\n\nAudience level: explain everything at a ${LEVEL_LABELS[state.level]} level: match your vocabulary, depth, and examples to that level.`;
  }
  if (state.citationStyle && state.citationStyle !== 'APA') {
    sp += `\n\nWhen you cite sources or format references, use ${state.citationStyle} style.`;
  }
  if (state.profile) sp += `\n\n${profileLine(state.profile)}`;
  sp += languageFit(); // (v295) grammar and vocabulary fitted to this student
  if (workMode()) sp += `\n\n${PRO_INSTRUCTION}`;
  if (STYLE_INSTRUCTION[state.answerStyle] && mode !== 'voice' && mode !== 'teach') sp += `\n\n${STYLE_INSTRUCTION[state.answerStyle]}`; // (how they like to learn, from the first questions)
  if (tutor && counselorMode) sp += `\n\n${COUNSELOR_INSTRUCTION}`;
  if (tutor && quizMode) sp += `\n\n${QUIZ_INSTRUCTION}`;
  if (tutor && mode === 'hint') sp += `\n\n${HINT_INSTRUCTION}`;
  const spoken = tutor && (mode === 'voice' || mode === 'teach');
  if (tutor && mode === 'teach') sp += `\n\n${TEACH_INSTRUCTION}`;
  // Cassie's drawing board is available in the main chat (not the quick popover, not out loud).
  if (tutor && mode !== 'hint' && !spoken) sp += `\n\n${BOARD_INSTRUCTION}`;
  if (tutor) sp += `\n\n${ABILITIES_INSTRUCTION}`;
  // personalize with what Cassie remembers about this student (on-device only)
  try { if (window.CassieMemory) sp += window.CassieMemory.summaryForPrompt(); } catch (e) { /* ignore */ }
  if (spoken) sp += `\n\n${VOICE_INSTRUCTION}`; // last, so it wins over any formatting advice above
  return sp;
}

/* ---------- DOM refs ---------- */
const chatLog = document.getElementById('chat-log');
const composer = document.getElementById('composer');
const promptInput = document.getElementById('prompt-input');
const sendBtn = document.getElementById('send-btn');
const micBtn = document.getElementById('mic-btn');
const settingsBtn = document.getElementById('settings-btn');
const settingsPanel = document.getElementById('settings-panel');
const settingsCloseBtn = document.getElementById('settings-close-btn');
const groqKeyInput = document.getElementById('groq-key-input');
const groqModelSelect = document.getElementById('groq-model-select');
const geminiKeyInput = document.getElementById('gemini-key-input');
// a pasted key that can't be right says so under the box (an empty box is fine: keys are optional)
if (groqKeyInput && geminiKeyInput) CassieErrors.form(document.getElementById('settings-panel') || document.body, {
  '#groq-key-input': (v) => (v.trim() && !/^gsk_/.test(v.trim()) ? 'groq_key' : ''),
  '#gemini-key-input': (v) => (v.trim() && !/^(AIza|AQ\.)/.test(v.trim()) ? 'gemini_key' : ''),
});
const voiceOutToggle = document.getElementById('voice-out-toggle');
const voiceGenderSelect = document.getElementById('voice-gender-select');
const hearingSelect = document.getElementById('hearing-select');
const levelSelect = document.getElementById('level-select');
const citationSelect = document.getElementById('citation-select');
const textsizeSelect = document.getElementById('textsize-select');
const easyreadToggle = document.getElementById('easyread-toggle');
const appEl = document.getElementById('app');
function applyReading() {
  if (!appEl) return;
  appEl.setAttribute('data-textsize', state.textSize || 'normal');
  document.documentElement.setAttribute('data-textsize', state.textSize || 'normal'); // (v295: every word in the app grows, Settings and the preview included, at once)
  appEl.setAttribute('data-easyread', state.easyRead ? 'on' : 'off');
  applyUiStyle();
}
// the corner style of cards, buttons and sheets (Appearance > UI style): redefines the radius
// tokens on the root, so every surface that uses them softens or sharpens together
const UI_STYLES = ['rounded', 'soft', 'crisp'];
function uiStyleChoice() { const s = String(state.uiStyle || 'rounded').toLowerCase(); return UI_STYLES.includes(s) ? s : 'rounded'; }
function applyUiStyle() { document.documentElement.setAttribute('data-uistyle', uiStyleChoice()); }

// Cassie's colours follow the profile: blush leads for a girl (and when it isn't said), sage
// leads for a boy (style.css: html[data-pal="sage"]). A colour picked in Appearance wins over both.
function palette() { return state.profile && state.profile.gender === 'male' ? 'sage' : 'blush'; }
// what's picked in Appearance (saved in state.accent): nothing or 'mono' = Monochrome, Cassie's main
// colours; 'cassie' = Blush & Sage; or a colour. Returns 'mono', '' (Blush & Sage) or the colour.
// (v350) colour pairs: two colours each (Appearance > Theme color). Cassie's own is Black & Burgundy, and it is what a
// student has until they pick another. Each pair adapts to the mode: black can't glow on a dark page, so there it is
// a warm white; white can't show on a light page, so there it is ink; a deep colour stays deep on dark (burgundy is not
// lightened into pink); and the more colourful of the two leads the buttons.
const COLOR_PAIRS = [
  ['cassie', 'Cassie', 'Black & Burgundy', '#141414', '#6b1420'],
  ['mono', 'Monochrome', 'White & Grey', '#ededf0', '#8e8e96'],
  ['blushsage', 'Blush & Sage', 'Cassie’s first colours', '#e48ea1', '#7cc4ae'],
  ['blushblack', 'Blush & Black', 'Soft pink', '#e7a3ae', '#141414'],
  ['pinkcharcoal', 'Soft Pink & Charcoal', 'Pink and grey', '#e9afc0', '#3e3d42'],
  ['rosemint', 'Rose & Mint', 'Pink and green', '#e48fa0', '#8fd1b0'],
  ['roseplum', 'Dusty Rose & Plum', 'Muted and warm', '#c9787a', '#4a2440'],
  ['pinknavy', 'Pink & Navy', 'Pink and blue', '#e98aa6', '#1f3a63'],
  ['oceanteal', 'Ocean', 'Blue & Teal', '#3b6fd8', '#2fb5c9'],
  ['mustardnavy', 'Mustard & Navy', 'Bold', '#e0b13c', '#1f3a63'],
  ['olivebeige', 'Olive & Beige', 'Earthy', '#5e6b3a', '#d9c9ae'],
  ['sagecream', 'Sage & Cream', 'Calm', '#93a889', '#f3eedc'],
  ['burgundybeige', 'Burgundy & Beige', 'Classic', '#6e1a2a', '#d9c9ae'],
  ['terracottaolive', 'Terracotta & Olive', 'Warm', '#c25a34', '#5e6b3a'],
  ['tealsand', 'Teal & Sand', 'Fresh', '#15706c', '#d8c4a5'],
  ['emeraldgold', 'Emerald & Gold', 'Rich', '#1e6e45', '#e0b23a'],
  ['lilacplum', 'Lilac & Deep Plum', 'Soft purple', '#a49ac9', '#4a1f3c'],
  ['peachchoc', 'Peach & Chocolate', 'Sweet', '#f2b184', '#5a3421'],
  ['denimwhite', 'Denim & Off White', 'Easy', '#4c6e9e', '#f2eee6'],
  ['redblack', 'Red & Black', 'Strong', '#b3242c', '#141414'],
];
const pairOf = (k) => COLOR_PAIRS.find((x) => x[0] === k) || null;
// (v355) the colour pairs in families of the same shade, for Appearance
const PAIR_GROUPS = [
  ['Cassie’s own', ['cassie']],
  ['Black, white and grey', ['mono', 'pinkcharcoal', 'blushblack']],
  ['Pinks and roses', ['blushsage', 'rosemint', 'pinknavy', 'roseplum']],
  ['Reds and purples', ['redblack', 'burgundybeige', 'lilacplum']],
  ['Blues and teals', ['denimwhite', 'oceanteal', 'tealsand']],
  ['Greens', ['sagecream', 'olivebeige', 'emeraldgold']],
  ['Warm: yellow, orange and brown', ['mustardnavy', 'peachchoc', 'terracottaolive']],
];
// what's picked (state.accent): '' = Cassie's pair; 'pair:<key>'; 'mono'; 'cassie' (before v350: Blush & Sage); or a colour
function pairChoice() {
  const a = String(state.accent || '').trim().toLowerCase();
  if (!a) return 'cassie';
  if (a === 'cassie') return 'blushsage';
  if (a === 'mono') return 'mono';
  if (a.startsWith('pair:') && pairOf(a.slice(5))) return a.slice(5);
  return '';
}
const hexHsl = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l]; const s = d / (1 - Math.abs(2 * l - 1)); const hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [(hh * 60 + 360) % 360, s, l]; };
const hslHex = (h, s, l) => { const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v + m)) * 255).toString(16).padStart(2, '0')).join(''); };
// a pair's two colours in this mode: [leads the buttons, the second]
function pairColors(k, dark = isDark()) {
  const p = pairOf(k); if (!p) return null;
  const fix = (c) => {
    const [h, s, l] = hexHsl(c);
    if (dark) {
      if (colorLum(c) < 0.02) return '#d9d5cf';
      if (l < 0.3) return hslHex(h, s * 0.9, Math.min(0.4, Math.max(l, 0.36)));
      let x = c, L = l; while (contrastOf(x, '#16161a') < 2.6 && L < 0.95) { L += 0.02; x = hslHex(h, s, L); } return x;
    }
    if (colorLum(c) > 0.8) return '#1b1a1f';
    let x = c, L = l; while (contrastOf(x, '#e2ded8') < 3 && L > 0.05) { L -= 0.02; x = hslHex(h, s, L); } return x;
  };
  const a = fix(p[3]), b = fix(p[4]);
  const chroma = (c) => { const [, s, l] = hexHsl(c); return l < 0.08 || l > 0.92 ? -1 : s * (1 - Math.abs(2 * l - 1)); };
  return chroma(b) > chroma(a) ? [b, a] : [a, b];
}
function accentChoice() {
  const k = pairChoice();
  if (k === 'mono') return 'mono';
  if (k) return pairColors(k)[0];
  const a = String(state.accent || '').trim().toLowerCase(); return /^#[0-9a-f]{6}$/.test(a) ? a : 'mono';
}
const accentHex = () => (accentChoice().startsWith('#') ? accentChoice() : '');
function colorLum(hex) { return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((t, v, i) => t + v * [0.2126, 0.7152, 0.0722][i], 0); }
function contrastOf(a, b) { const x = colorLum(a), y = colorLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
// light or dark: Auto follows the device; Light or Dark (Appearance, or the sun and moon button) wins over it
// (style.css: html[data-theme]). Everything that draws in the dark shade asks isDark().
const deviceDark = () => !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
function isDark() { return state.theme === 'dark' || (state.theme !== 'light' && deviceDark()); }
const THEME_ICON = { sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>' };
// the Dark mode switch (top bar, Learn, phone Home, Settings > Appearance): a track with a knob that slides and
// shows a sun or a moon; every switch shows the same state.theme
const themeSwitch = (cls = '') => `<button type="button" class="theme-switch${cls ? ' ' + cls : ''}" role="switch" aria-checked="${isDark()}" aria-label="Dark mode"><span class="ts-track"><span class="ts-knob">${isDark() ? THEME_ICON.moon : THEME_ICON.sun}</span></span></button>`;
function themeButtons() {
  const dark = isDark();
  document.querySelectorAll('.theme-switch').forEach((b) => {
    if (b.getAttribute('aria-checked') === String(dark) && b.querySelector('.ts-knob svg')) return;
    b.setAttribute('aria-checked', String(dark));
    b.querySelector('.ts-knob').innerHTML = dark ? THEME_ICON.moon : THEME_ICON.sun;
  });
}
window.cassieThemeButtons = themeButtons;
function applyTheme() {
  const root = document.documentElement, t = state.theme === 'light' || state.theme === 'dark' ? state.theme : 'auto';
  if (t === 'auto') delete root.dataset.theme; else root.dataset.theme = t;
  const dark = isDark();
  root.style.colorScheme = dark ? 'dark' : 'light';
  themeButtons();
  const sel = document.getElementById('theme-select'); if (sel) sel.value = t;
  applyAccent();
  try { if (window.CassieGlass && window.CassieGlass.redress) window.CassieGlass.redress(); } catch (e) { /* the glass catches up on the next look */ }
}
function setTheme(t) { state.theme = t; save(); applyTheme(); }
document.addEventListener('click', (e) => { const b = e.target.closest && e.target.closest('.theme-switch'); if (b) { track('feature', 'theme'); setTheme(isDark() ? 'light' : 'dark'); icGo(b); } }); // (the new sun or moon plays its move)
// One source of truth: a picked colour becomes --primary (buttons, send, the timer, the open tab,
// your bubbles, switches, focus), with words on it in white or near-black, whichever reads better,
// and --primary-ink: the same colour, darker or lighter until it reads as words on the page.
function applyAccent() {
  const root = document.documentElement, pick = accentChoice();
  root.dataset.pal = pick === '' ? palette() : 'mono'; // (a picked colour sits on Monochrome's greys)
  root.dataset.tint = pick === 'mono' ? 'mono' : pick ? 'colour' : 'cassie'; // (the glass and what shows through it follow the pick: style.css)
  ['--primary', '--primary-dark', '--on-primary', '--primary-ink', '--accent', '--accent-ink', '--lab-accent', '--lab-on-accent'].forEach((p) => root.style.removeProperty(p));
  if (pick.startsWith('#')) {
    const ink = contrastOf(pick, '#ffffff') >= contrastOf(pick, '#111111') ? '#ffffff' : '#111111';
    const dark = isDark();
    const page = getComputedStyle(root).getPropertyValue('--surface').trim() || (dark ? '#251f1c' : '#ffffff');
    let words = pick;
    for (let t = 0.05; contrastOf(words, page) < 4.5 && t <= 1; t += 0.05) words = mixHex(pick, dark ? '#ffffff' : '#000000', t);
    const set = { '--primary': pick, '--primary-dark': mixHex(pick, '#000000', 0.18), '--on-primary': ink, '--primary-ink': words, '--accent': pick, '--accent-ink': ink, '--lab-accent': pick, '--lab-on-accent': ink };
    Object.entries(set).forEach(([k, v]) => root.style.setProperty(k, v));
  }
  // (v350) a pair: its second colour too (the glass glows, the second wave, the cards that take turns with the first)
  root.style.removeProperty('--secondary'); root.style.removeProperty('--on-secondary');
  const pk = pairChoice(), two = pk && pk !== 'mono' ? pairColors(pk) : null;
  root.dataset.pair = pk || '';
  if (two) { root.style.setProperty('--secondary', two[1]); root.style.setProperty('--on-secondary', contrastOf(two[1], '#ffffff') >= contrastOf(two[1], '#111111') ? '#ffffff' : '#111111'); }
  updateBackdrop();
}
// (light and dark mode differ in the shade that reads as words)
if (window.matchMedia) matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());
/* ---------- the living gradient behind the chat ---------- */
// Marble monochrome by default; when the student picks a colour the gradient
// flows to that colour (soft tints in light mode, a deep glow in dark mode).
function mixHex(a, b, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
const darkScheme = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
function backdropColors() {
  const dark = isDark();
  const c = accentHex();
  if (accentChoice() === 'mono') { // Monochrome: neutral greys
    return dark ? { color1: '#0c0c10', color2: '#262832', color3: '#454a5a', brightness: 0.9 }
      : { color1: '#dde1ea', color2: '#aeb5c6', color3: '#fbfbfd', brightness: 1.15 };
  }
  if (!c) { // Cassie's colours: cream with a breath of blush and sage
    const sage = palette() === 'sage';
    return dark ? { color1: '#120f0e', color2: sage ? '#24413a' : '#4a2530', color3: sage ? '#4a2530' : '#24413a', brightness: 0.95 }
      : { color1: sage ? '#e3efe9' : '#f8e3e8', color2: '#fbf6ee', color3: sage ? '#f6e5e9' : '#e2efe9', brightness: 1.2 };
  }
  const pk = pairChoice(), two = pk && pk !== 'mono' ? pairColors(pk) : null, c2 = two ? two[1] : c; // (v350: a pair glows in both its colours)
  return dark ? { color1: '#08080a', color2: mixHex(c, '#000000', 0.55), color3: mixHex(c2, '#000000', 0.7), brightness: 0.9 }
    : { color1: mixHex(c, '#e2ded8', 0.78), color2: mixHex(c2, '#e2ded8', 0.72), color3: '#e2ded8', brightness: 1.0 };
}
let backdrop = null;
function startBackdrop() {
  const el = document.getElementById('app-bg');
  if (backdrop || !el || !window.CassieGradient) return;
  const saveData = navigator.connection && navigator.connection.saveData;
  if (saveData) return;
  const still = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  try {
    backdrop = window.CassieGradient.mount(el, { props: { ...backdropColors(), uSpeed: 0.12 }, still, pixelDensity: Math.min(1, window.devicePixelRatio || 1) });
    setTimeout(() => el.classList.add('live'), 250);
  } catch (e) { backdrop = null; }
}
function updateBackdrop() { try { if (backdrop) backdrop.update(backdropColors()); } catch (e) { /* ignore */ } }
// (gradient.js; Lite mode keeps the plain background)
if (!window.CASSIE_LITE) { if (document.readyState === 'complete') setTimeout(startBackdrop, 300); else window.addEventListener('load', () => setTimeout(startBackdrop, 300)); }
if (darkScheme && darkScheme.addEventListener) darkScheme.addEventListener('change', updateBackdrop);
const hintBtn = document.getElementById('hint-btn');
const quizBtn = document.getElementById('quiz-btn');
const quizLabel = quizBtn ? quizBtn.querySelector('.chip-label') : null;
function setQuizLabel(text) { if (quizLabel) quizLabel.textContent = text; }
const researchBtn = document.getElementById('research-btn');
const webBtn = document.getElementById('web-btn');
const talkBtn = document.getElementById('talk-btn');
const talkLabel = talkBtn ? talkBtn.querySelector('.chip-label') : null;
const clearChatBtn = document.getElementById('clear-chat-btn');
const menuBtn = document.getElementById('menu-btn');
const sidebar = document.getElementById('sidebar');
const sidebarOverlay = document.getElementById('sidebar-overlay');
const sidebarClose = document.getElementById('sidebar-close');
const newChatBtn = document.getElementById('new-chat-btn');
const chatList = document.getElementById('chat-list');
const modelPill = document.getElementById('model-pill');
const modelPillModel = document.getElementById('model-pill-model');
const modelPillLevel = document.getElementById('model-pill-level');
const cursorEl = document.getElementById('cassie-cursor');
const attachBtn = document.getElementById('attach-btn');
const fileInput = document.getElementById('file-input');
const attachPreview = document.getElementById('attach-preview');
const attachStrip = document.getElementById('att-strip');
const attachCount = document.getElementById('att-count');
const attachRemove = document.getElementById('attach-remove');
const highlightPopover = document.getElementById('highlight-popover');
const highlightPopoverBody = document.getElementById('highlight-popover-body');
const highlightPopoverClose = document.getElementById('highlight-popover-close');

/* ---------- animated cursor ---------- */
/* Cassie trails just below-right of the real mouse/touch pointer. It only
   ever breaks away briefly ("detour") to point at something in Cassie's
   own UI (Settings, its latest reply), then snaps back to following you. */
let cursorState = 'idle';
let following = true;
let lastPointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
let detourTimer = null;
const CURSOR_OFFSET_X = 12;
const CURSOR_OFFSET_Y = 18;

function moveCursorTo(x, y, { click = false } = {}) {
  cursorEl.style.transform = `translate(${x}px, ${y}px)`;
  if (click) {
    cursorEl.classList.remove('clicking');
    void cursorEl.offsetWidth; // restart animation
    cursorEl.classList.add('clicking');
  }
}

function followMouseNow() {
  moveCursorTo(lastPointer.x + CURSOR_OFFSET_X, lastPointer.y + CURSOR_OFFSET_Y);
}

function updatePointer(x, y) {
  lastPointer = { x, y };
  if (following) followMouseNow();
}

window.addEventListener('mousemove', (e) => updatePointer(e.clientX, e.clientY));
window.addEventListener('touchmove', (e) => {
  if (e.touches && e.touches[0]) updatePointer(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: true });

const mascot = document.getElementById('mascot');
const mascotBtn = document.getElementById('mascot-btn');
const mascotBubble = document.getElementById('mascot-bubble');
let mascotHappyTimer = null;
let mascotBubbleTimer = null;

function set3D(name) {
  if (name === 'walk') return; // walking over to an answer keeps her mood (e.g. proud)
  if (bot2d) { clearTimeout(bot2dTimer); bot2d.setState(LOOK_3D_TO_2D[name] || 'idle'); }
}
/* ---------- Cursor Cassie (cassie-bot.js): the 2D mascot ----------
   Cassie's only look. Her moods (set3D takes the older mood names), plus her own: reading,
   searching, highlighting, drawing, busy (hourglass), oops (⊘). */
let bot2d = null, bot2dTimer = null;
const LOOK_3D_TO_2D = { neutral: 'idle', thinking: 'thinking', happy: 'greeting', encouraging: 'encourage', celebratory: 'proud', curious: 'surprised', sleep: 'sleeping', walk: 'idle', peek: 'wink', angry: 'oops', puzzled: 'puzzled', dizzy: 'dizzy', typing: 'writing', sad: 'sad' };
const EMOTE_TO_2D = { 'emote-happy': 'greeting', 'emote-love': 'love', 'emote-star': 'proud', 'emote-surprised': 'surprised', 'emote-wink': 'wink', 'emote-sleepy': 'sleeping', 'emote-focused': 'thinking', 'emote-cool': 'wink', 'emote-sad': 'sad', 'emote-dizzy': 'dizzy' };
const OUTFIT_TO_2D = { classic: null, professor: 'glasses', graduate: 'gradcap', coder: 'pencil', heart: 'bow' };
// (v283) her everyday outfits, picked in Settings (state.outfit): [accessory, its name]
// (v295) more to pick from; a holiday still dresses her up by itself whatever is picked (cassieSeasonal)
const OUTFITS = [['auto', 'Auto'], ['scarf', 'Scarf'], ['headphones', 'Headphones'], ['bow', 'Bow'], ['beanie', 'Beanie'], ['sampaguita', 'Flower'],
  ['cap', 'Cap'], ['glasses', 'Glasses'], ['sunglasses', 'Sunglasses'], ['bowtie', 'Bow tie'], ['star', 'Star clip'], ['crown', 'Crown'], ['salakot', 'Salakot'], ['party', 'Party hat'], ['pencil', 'Pencil'], ['none', 'Nothing']];
// what each holiday's own accessory is called, for the note under the outfits
const HOLIDAY_WEAR = { santa: 'Santa hat', witch: 'witch hat', party: 'party hat', gradcap: 'grad cap', pumpkin: 'pumpkin', candle: 'candle', flag: 'flag', heart: 'heart', apple: 'apple', leaf: 'leaf', lantern: 'lantern', ribbon: 'ribbon' };
// the next holiday from today (Philippine time), within a year: { name, acc, days }
function nextHoliday() {
  if (!window.CassieBot || !window.CassieBot.holiday) return null;
  for (let n = 0; n < 370; n++) { let h = null; try { h = window.CassieBot.holiday(new Date(Date.now() + n * 864e5)); } catch (e) { return null; } if (h) return { ...h, days: n }; }
  return null;
}
// Cursor Cassie is everyone's Cassie. (The 3D felt Cassie was removed from Settings; an old
// saved choice of her is forgotten.)
if (state.look) { delete state.look; save(); }
function wantsCursorCassie() {
  return true;
}
// Set Cursor Cassie's mood; with ms, she goes back to idle (or thinking) afterwards.
// (v231) a mood set for a while (an error's puzzled face, an answer's smile) isn't undone by going idle in the same moment
let botHoldUntil = 0;
// (v282) a tool for the job: her pencil while she draws, her glasses while she researches (with what she is wearing today)
const BOT_TOOL = { drawing: 'pencil', searching: 'glasses' };
let botTool = '';
function botToolFor(name) {
  const want = BOT_TOOL[name] || '';
  if (!bot2d || want === botTool) return;
  botTool = want;
  if (want) bot2d.setAccessory(want); // (v365: one thing at a time: her tool takes the place of what she wears, never on top of it)
  else dressCassie();
}
function botMood(name, ms) {
  if (name && islandBusy && ['reading', 'searching', 'drawing', 'busy', 'highlighting'].includes(name)) islandShow(name);
  if (!bot2d || !name) return;
  clearTimeout(bot2dTimer);
  botHoldUntil = ms ? Date.now() + ms : 0;
  bot2d.setState(name); botToolFor(name);
  if (ms) bot2dTimer = setTimeout(() => { if (!bot2d) return; const back = mascot && mascot.classList.contains('thinking') ? 'thinking' : 'idle'; bot2d.setState(back); botToolFor(back); }, ms);
}
(function startCursorCassie() {
  const root = document.getElementById('cassie-2d-root');
  if (!root || !window.CassieBot || !wantsCursorCassie()) return;
  bot2d = window.CassieBot.create(root, { accent: accentHex() || '#d8343c', accessory: cassieSeasonal() });
  if (mascot) mascot.classList.add('has2d');
  // her eyes follow your finger / mouse
  const follow = (x, y) => {
    if (!bot2d || !mascot) return;
    const r = mascot.getBoundingClientRect();
    bot2d.look((x - (r.left + r.width / 2)) / 260, (y - (r.top + r.height / 2)) / 260);
  };
  window.addEventListener('mousemove', (e) => follow(e.clientX, e.clientY));
  window.addEventListener('touchstart', (e) => e.touches[0] && follow(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
  // she listens while you type
  let typingTimer = null;
  promptInput.addEventListener('input', () => {
    if (!bot2d || (mascot && mascot.classList.contains('thinking'))) return;
    setTimeout(() => { if (bot2d && !(mascot && mascot.classList.contains('thinking'))) bot2d.setState('listening'); }, 30); // after the typing reactions
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => { if (bot2d.state === 'listening') botMood('idle'); }, 2200);
  });
})();
/* ---------- Cassie Island: the top-bar pill that shows what she's doing ----------
   While she works, a dark pill drops from the top bar with a tiny Cursor Cassie
   and a status line ("Reading pages 3–8…"), says "Done", then tucks itself away. */
const islandEl = document.getElementById('island');
let islandBot = null, islandTimer = null, islandBusy = false, islandErrUntil = 0;
const ISLAND_SAY = { thinking: 'Thinking…', reading: 'Reading your file…', searching: 'Searching…', drawing: 'Drawing…', busy: 'Lots of students: hang on…', highlighting: 'Looking at your highlight…', upload: 'Got your file!', done: 'Done', oops: 'That didn’t work' };
function islandFit() {
  if (!islandEl) return;
  const inner = islandEl.querySelector('.island-in');
  if (inner && islandEl.classList.contains('live')) islandEl.style.width = Math.ceil(inner.scrollWidth) + 'px';
}
function islandShow(mood, text, ms) {
  if (!islandEl || !window.CassieBot) return;
  if (!islandBot) islandBot = window.CassieBot.create(islandEl.querySelector('.island-bot'), { glow: true, accent: accentHex() || '#d8343c' });
  clearTimeout(islandTimer);
  islandBot.pause(false);
  islandBot.setState(mood);
  islandEl.style.setProperty('--mood', (window.CassieBot.COLORS || {})[mood] || '#ffffff');
  islandEl.dataset.mood = mood;
  const label = islandEl.querySelector('.island-text'), say = text || ISLAND_SAY[mood] || 'Cassie';
  if (label.textContent !== say) { label.textContent = say; label.classList.remove('swap'); void label.offsetWidth; label.classList.add('swap'); }
  islandEl.classList.add('live');
  islandFit();
  try { isleStatus(mood, say); } catch (e) { /* the drop card isn't set up yet */ }
  if (ms) islandTimer = setTimeout(islandRest, ms);
}
function islandRest() {
  if (!islandEl) return;
  clearTimeout(islandTimer);
  islandEl.classList.remove('live');
  islandEl.style.width = '';
  delete islandEl.dataset.mood;
  setTimeout(() => { if (islandBot && !islandEl.classList.contains('live')) islandBot.pause(true); }, 500);
}
// Guess her mood from a status line like "Reading pages 3–8 of 49…".
function islandMoodFor(text) {
  if (/limit|wait|busy|continuing in/i.test(text)) return 'busy';
  if (/search|web|looking up/i.test(text)) return 'searching';
  if (/picture|draw|graph|sketch/i.test(text)) return 'drawing';
  if (/read|page|slide|notes?\b|file|chapter/i.test(text)) return 'reading';
  return 'thinking';
}
if (islandEl) {
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(islandFit);
  window.addEventListener('resize', islandFit);
}

/* ---------- Drop on Cassie Island ----------
   Drag a file (PDF, Word, PowerPoint, photo, text file) or some highlighted words
   over Cassie and her Island opens into a drop zone. Drop it: she reads it, asks
   what to do (Ask about it · Summarize · Quiz me …), and the answer shows right in
   the Island, with "Open in chat" for the whole thing. The pop-out Cassie window
   (below) is the same card, floating on top of every other app. */
const ISLE_FORMATS = 'PDF · Word · PowerPoint · Photos · Text';
const ISLE_ACTIONS = {
  doc: [
    { label: 'Ask about it', ask: true },
    { label: 'Summarize', prompt: 'Summarize this file in short, clear points.' },
    { label: 'Make a reviewer', prompt: 'Read this whole file and make me a complete reviewer of it.' },
    { label: 'Quiz me', prompt: 'Quiz me on this file: 5 questions, one at a time, each choice on its own line (A., B., C., D.). Wait for my answer before the next one, then explain it step by step.' },
  ],
  image: [
    { label: 'Ask about it', ask: true },
    { label: 'Solve it', prompt: 'Read this picture carefully. If it has questions or problems, solve them step by step and give the answers.' },
    { label: 'Explain it', prompt: 'Explain what this picture shows, simply, like a tutor.' },
  ],
  text: [
    { label: 'Ask about it', ask: true },
    { label: 'Explain', prompt: (t) => withNote(t, 'Explain this step by step, simply:') },
    { label: 'Answer it', prompt: (t) => withNote(t, 'Work this out carefully and give the answer, with a short why:') },
    { label: 'Summarize', prompt: (t) => withNote(t, 'Summarize this in short, clear points:') },
  ],
};
const isleCards = new Set();
let isleBusy = false; // one question at a time, whichever card asked it

function makeIsleCard(doc, opts = {}) {
  const win = doc.defaultView || window;
  const card = doc.createElement('div');
  card.className = 'isle-card';
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', 'Cassie');
  card.innerHTML = `
    <div class="isle-head">
      <span class="isle-bot" aria-hidden="true"></span>
      <span class="isle-title" aria-live="polite"></span>
      <button type="button" class="isle-x" aria-label="Close">×</button>
    </div>
    <div class="isle-body">
      <div class="isle-step isle-drop">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>
        <b>Drop it here</b><span>${ISLE_FORMATS}</span>
      </div>
      <div class="isle-step isle-home"><p>Drop a file here, paste a picture (Ctrl+V), or ask me anything.</p></div>
      <div class="isle-step isle-load"><div class="isle-file"><span class="isle-fname"></span><span class="isle-fsize"></span></div><div class="isle-bar"><i></i></div></div>
      <div class="isle-step isle-ready"><img class="isle-thumb" alt="" hidden><p class="isle-peek" hidden></p><p class="isle-q">What should I do with it?</p><div class="isle-acts"></div></div>
      <div class="isle-step isle-think"><div class="isle-bar isle-bar-wait"><i></i></div></div>
      <div class="isle-step isle-ans"><div class="isle-ans-body"></div><div class="isle-ans-acts"><button type="button" class="isle-chip" data-act="open">Open in chat</button><button type="button" class="isle-chip" data-act="more">Ask more</button></div></div>
      <div class="isle-step isle-err"><p class="isle-msg"></p><div class="isle-ans-acts"><button type="button" class="isle-chip" data-act="again">Try another</button></div></div>
      <form class="isle-ask" autocomplete="off">
        <input type="text" class="isle-input" placeholder="Ask Cassie…" aria-label="Ask Cassie">
        <button type="submit" class="isle-send" aria-label="Ask">↑</button>
      </form>
    </div>`;
  const $ = (s) => card.querySelector(s);
  const title = $('.isle-title'), input = $('.isle-input');
  if (window.CassieMic) window.CassieMic.attach(input, { send: () => $('.isle-ask').requestSubmit() }); // (say it: the question is sent)
  let bot = null, item = null, answerBubble = null;
  const later = (fn, ms) => win.setTimeout(fn, ms); // the pop-out's own clock keeps running while the main tab is hidden
  if (window.CassieBot) bot = window.CassieBot.create($('.isle-bot'), { glow: true, accent: accentHex() || '#d8343c', win });

  const api = {
    el: card, doc,
    get step() { return card.dataset.step || ''; },
    mood(m, text) {
      if (bot) bot.setState(m);
      card.style.setProperty('--mood', (window.CassieBot && window.CassieBot.COLORS || {})[m] || '#ffffff');
      if (text != null && title.textContent !== text) { title.textContent = text; title.classList.remove('swap'); void title.offsetWidth; title.classList.add('swap'); }
    },
    go(step, text, mood) {
      card.dataset.step = step;
      const asking = step === 'home' || step === 'ask';
      $('.isle-ask').hidden = !asking;
      const say = { drop: 'Drop your file', home: 'Hi! I’m right here', think: 'Thinking…' };
      api.mood(mood || ({ drop: 'surprised', load: 'upload', ready: 'greeting', think: 'thinking', ans: 'proud', err: 'oops', ask: 'listening' })[step] || 'idle', text || say[step] || title.textContent);
      card.classList.add('open');
      if (asking) later(() => { try { input.focus(); } catch (e) { /* ignore */ } }, 30);
      if (opts.onStep) opts.onStep(step);
    },
    loading(name, size) {
      $('.isle-fname').textContent = name;
      $('.isle-fsize').textContent = size ? fileSizeText(size) : '';
      const bar = $('.isle-load .isle-bar i');
      bar.style.transition = 'none'; bar.style.width = '4%'; void bar.offsetWidth;
      bar.style.transition = ''; bar.style.width = '88%';
      api.go('load', `Reading ${name}…`);
    },
    ready(it) {
      item = it;
      $('.isle-load .isle-bar i').style.width = '100%';
      const thumb = $('.isle-thumb'), peek = $('.isle-peek');
      thumb.hidden = !(it.kind === 'image' && it.dataUrl);
      if (!thumb.hidden) thumb.src = it.dataUrl;
      peek.hidden = it.kind !== 'text';
      if (!peek.hidden) peek.textContent = it.text.length > 160 ? it.text.slice(0, 160) + '…' : it.text;
      const acts = $('.isle-acts');
      acts.innerHTML = '';
      ISLE_ACTIONS[it.kind].forEach((a, i) => {
        const b = doc.createElement('button');
        b.type = 'button'; b.className = 'isle-chip' + (i === 0 ? ' isle-chip-main' : ''); b.textContent = a.label;
        b.addEventListener('click', () => {
          if (a.ask) { api.go('ask', it.kind === 'text' ? 'Ask about your words' : `Ask about ${it.name || 'it'}`); return; }
          isleRun(api, typeof a.prompt === 'function' ? a.prompt(it.text) : a.prompt);
        });
        acts.appendChild(b);
      });
      const what = it.kind === 'text' ? 'Got your words' : it.kind === 'image' ? 'Got your picture' : `${it.name} is ready`;
      later(() => api.go('ready', what), it.kind === 'text' ? 0 : 280);
    },
    answer(bubble) {
      answerBubble = bubble;
      const body = $('.isle-ans-body');
      body.innerHTML = '';
      if (bubble) {
        const copy = bubble.cloneNode(true);
        copy.querySelectorAll('button, .msg-actions, .followups, .bubble-tools, audio, video').forEach((n) => n.remove());
        copy.querySelectorAll('canvas').forEach((c) => { const p = doc.createElement('p'); p.className = 'isle-note'; p.textContent = 'Open in chat to see the drawing.'; c.replaceWith(p); });
        copy.className = 'isle-ans-copy';
        body.appendChild(doc.importNode(copy, true));
      }
      body.scrollTop = 0;
      const failed = bubble && bubble.classList.contains('bubble-error');
      api.go('ans', failed ? 'That didn’t work' : 'Here you go', failed ? 'puzzled' : 'proud');
    },
    error(msg) { $('.isle-msg').textContent = msg; api.go('err', 'Hmm, I can’t open that'); },
    close() {
      card.classList.remove('open');
      delete card.dataset.step;
      item = null;
      if (opts.onClose) opts.onClose();
    },
    destroy() { isleCards.delete(api); if (bot) bot.destroy(); card.remove(); },
    get item() { return item; },
  };

  $('.isle-x').addEventListener('click', () => api.close());
  card.addEventListener('keydown', (e) => { if (e.key === 'Escape') api.close(); });
  $('.isle-ask').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    const it = card.dataset.step === 'ask' ? item : null;
    isleRun(api, it && it.kind === 'text' ? withNote(it.text, q) : q);
  });
  card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'open') {
      if (answerBubble) answerBubble.scrollIntoView({ block: 'start', behavior: 'smooth' });
      api.close();
    } else if (b.dataset.act === 'more') { item = null; api.go('ask', 'Ask me more'); }
    else if (b.dataset.act === 'again') { item = null; api.go('drop'); }
  });
  isleCards.add(api);
  return api;
}

function fileSizeText(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
}

// What came in with a drop or a paste: the first file, or the words.
function isleFromTransfer(dt) {
  if (!dt) return null;
  const files = [...(dt.files || [])];
  if (files.length) return { file: files[0], more: files.length - 1, files: files.slice(1) };
  const text = (dt.getData('text/plain') || '').trim();
  return text ? { text } : null;
}

// Read what was dropped, then show what Cassie can do with it.
async function isleTake(card, got) {
  if (!got) return;
  if (isleBusy) { card.error('I’m still answering: drop it again in a moment.'); return; }
  if (got.text) {
    clearAttach();
    card.ready({ kind: 'text', text: got.text.slice(0, 12000) });
    return;
  }
  const file = got.file;
  card.loading(file.name || 'your file', file.size);
  const kind = await sniffKind(file);
  if ((kind === 'txt' || /^text\//.test(file.type)) && file.size < 8000) { // a short text file: its words are the question
    try { const text = (await file.text()).trim(); if (text) { clearAttach(); card.ready({ kind: 'text', text: text.slice(0, 12000), name: file.name }); return; } } catch (e) { /* fall through */ }
  }
  const ok = await attachFile(file);
  if (!ok) { card.error(attachError || `I can’t open ${file.name}.`); clearAttach(); return; }
  const last = attachments[attachments.length - 1];
  for (const more of got.files || []) await attachFile(more); // the rest of a multi-file drop comes along too
  if (last && last.kind === 'image') card.ready({ kind: 'image', name: file.name, dataUrl: last.image.dataUrl });
  else card.ready({ kind: 'doc', name: file.name });
}

// Ask, and show the answer in the card (the chat gets it too, as always).
async function isleRun(card, prompt) {
  if (isleBusy) return;
  isleBusy = true;
  card.go('think');
  const before = chatLog.querySelectorAll('.bubble-assistant').length;
  try { await handleSend(prompt); } catch (e) { /* handleSend shows its own errors */ }
  isleBusy = false;
  const all = chatLog.querySelectorAll('.bubble-assistant');
  const bubble = all.length > before ? all[all.length - 1] : null;
  if (!bubble) { card.close(); return; }
  card.answer(bubble);
}

// Her status lines ("Reading pages 3–8…") also show on a card that's waiting.
function isleStatus(mood, text) {
  isleCards.forEach((c) => { if (c.step === 'think') c.mood(mood === 'done' ? 'thinking' : mood, mood === 'done' ? 'Thinking…' : text); });
}

// The card in the app hangs under the top bar, where the Island drops down.
const isleMain = islandEl ? makeIsleCard(document, {
  onStep: () => islandEl.classList.add('carded'),
  onClose: () => islandEl.classList.remove('carded'),
}) : null;
if (isleMain) islandEl.after(isleMain.el);

(function islandDropZone() {
  if (!isleMain) return;
  let innerDrag = false, depth = 0;
  const editable = (t) => t && t.closest && t.closest('input, textarea, [contenteditable="true"], .isle-card input');
  const boardOpen = () => !!(window.CassieSketch && window.CassieSketch.isOpen && window.CassieSketch.isOpen());
  const outside = (e) => !innerDrag && !boardOpen() && e.dataTransfer && [...e.dataTransfer.types].some((t) => t === 'Files' || t === 'text/plain');
  document.addEventListener('dragstart', () => { innerDrag = true; });
  document.addEventListener('dragend', () => { innerDrag = false; });
  const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
  let lastOver = 0, watch = 0;
  const cancel = () => { depth = 0; clearInterval(watch); isleMain.el.classList.remove('hot'); if (isleMain.step === 'drop') isleMain.close(); };
  window.addEventListener('dragenter', (e) => {
    if (!outside(e)) return;
    depth++;
    lastOver = Date.now();
    if (isleMain.step !== 'drop' && !isleBusy) {
      isleMain.go('drop');
      clearInterval(watch); // a drag that ends outside the window sends nothing: tidy up when the drag-overs stop
      watch = setInterval(() => { if (Date.now() - lastOver > 1200) cancel(); }, 400);
    }
  });
  window.addEventListener('dragover', (e) => {
    if (!outside(e)) return;
    lastOver = Date.now();
    if (editable(e.target) && !hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    isleMain.el.classList.toggle('hot', isleMain.el.contains(e.target));
  });
  window.addEventListener('dragleave', (e) => {
    if (!outside(e)) return;
    depth = Math.max(0, depth - 1);
    if (!e.relatedTarget && depth === 0) cancel();
  });
  window.addEventListener('drop', (e) => {
    if (!outside(e)) { innerDrag = false; return; }
    if (editable(e.target) && !hasFiles(e)) { cancel(); return; } // words dropped in the question box land there, as usual
    e.preventDefault();
    depth = 0;
    clearInterval(watch);
    isleMain.el.classList.remove('hot');
    track('feature', 'island-drop');
    isleTake(isleMain, isleFromTransfer(e.dataTransfer));
  });
})();

// Cassie dresses for the job:
//   Student (default) → her classic fluffy felt · a working professional → the suit & beret
//   Research / Web → cap & gown · Quiz me → thick glasses · Talk → the felt heart
let taskOutfit = null; // 'graduate' while a Research / Web answer is up; the next plain message clears it
// (v231) her seasonal outfit, from the date and the student's own calendar: a quiz or exam in the next
// 3 days (calendar or exam plan) adds the tassel to her tail; a graduation on it (yesterday to 3 days
// ahead) is the grad cap. (Read straight from state: this runs before the calendar's helpers exist.)
function cassieSeasonal() {
  if (!window.CassieBot) return null;
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10), add = (n) => new Date(Date.parse(today + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const soon = (day, from, to) => !!day && day >= add(from) && day <= add(to);
  const items = (Array.isArray(state.calItems) ? state.calItems : []).filter((x) => x && !x.gone && x.day);
  const exam = items.some((x) => (x.label === 'quiz' || x.label === 'exam') && soon(x.day, 0, 3)) || (Array.isArray(state.exams) ? state.exams : []).some((e) => e && !e.closed && soon(e.date, 0, 3));
  const grad = items.some((x) => /graduat/i.test(`${x.other || ''} ${x.note || ''}`) && soon(x.day, -1, 3));
  let worn = null; try { worn = window.CassieBot.seasonal(new Date(), { exam, grad }); } catch (e) { return null; }
  // (v283) her everyday outfit (Settings, Cassie's outfit): Auto keeps the season and wears her scarf on plain days;
  // a pick is worn every day, except on a holiday or a graduation, which still dress her up; the exam tassel stays
  const pick = OUTFITS.some(([k]) => k === state.outfit) ? state.outfit : 'auto';
  { const now = document.getElementById('of-now'), it = OUTFITS.find(([k]) => k === pick); if (now && it) now.textContent = it[1]; } // (v355: the folded row says which one she wears)
  const parts = String(worn || '').split('+').filter(Boolean), tail = parts.filter((x) => x === 'tassel'), top = parts.find((x) => x !== 'tassel') || null;
  let hol = null; try { hol = window.CassieBot.holiday(new Date()); } catch (e) { hol = null; }
  const wear = pick === 'auto' ? top || 'scarf' : hol ? hol.acc : grad ? 'gradcap' : pick === 'none' ? null : pick;
  return wear || tail[0] || null; // (v365: one accessory at a time: the exam tassel only when she wears nothing else)
}
// (v283) Settings, Cassie's outfit: each choice shows her (the 3D one) wearing it; the pick is kept and worn at once
function paintOutfits() {
  const grid = document.getElementById('of-grid'); if (!grid || !window.CassieBot) return;
  const pick = OUTFITS.some(([k]) => k === state.outfit) ? state.outfit : 'auto';
  if (!grid.children.length) {
    OUTFITS.forEach(([k, name]) => {
      const o = document.createElement('div'); o.className = 'empty-state of-opt'; o.dataset.of = k; o.setAttribute('role', 'radio'); o.tabIndex = 0;
      o.innerHTML = '<div class="es-scene es-solo"><div class="es-bot"></div></div><p class="es-title"></p>';
      o.querySelector('.es-title').textContent = name; o.setAttribute('aria-label', `${name}${k === 'auto' ? ', by the season' : ''}`);
      const choose = () => { state.outfit = k; save(); dressCassie(); paintOutfits(); track('feature', 'outfit-' + k); };
      o.addEventListener('click', choose); o.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
      grid.appendChild(o);
      let acc = null; if (k === 'auto') { const was = state.outfit; state.outfit = 'auto'; acc = cassieSeasonal(); state.outfit = was; } else if (k !== 'none') acc = k;
      try { window.CassieBot.create(o.querySelector('.es-bot'), { state: 'idle', accessory: acc }); } catch (e) { /* the name still shows */ }
    });
  }
  grid.querySelectorAll('.of-opt').forEach((o) => { const on = o.dataset.of === pick; o.classList.toggle('on', on); o.setAttribute('aria-checked', String(on)); });
  const note = document.getElementById('of-note');
  if (note) {
    const auto = (() => { const was = state.outfit; state.outfit = 'auto'; const a = cassieSeasonal(); state.outfit = was; return String(a || '').split('+').find((x) => x !== 'tassel'); })();
    // (v295) holidays dress her up by themselves, whatever is picked: today's, or the next one and what she'll wear
    const nh = nextHoliday(), wear = (k) => HOLIDAY_WEAR[k] || String((OUTFITS.find(([o]) => o === k) || [0, k])[1]).toLowerCase(); // (Santa keeps its capital)
    const hol = nh ? (nh.days === 0 ? `Today is ${nh.name}, so she wears the ${wear(nh.acc)}.` : `Next holiday: ${nh.name} in ${nh.days === 1 ? '1 day' : nh.days + ' days'}; she’ll wear the ${wear(nh.acc)} by herself.`) : '';
    note.textContent = (pick === 'auto' ? `Auto: by the season${auto && auto !== 'scarf' ? `, now the ${wear(auto)}` : ''}. On plain days she wears her scarf. ` : 'Holidays and graduations still dress her up by themselves. ') + hol;
  }
}
// (v283) Settings, Study offline: Learn's code and pictures, the 3D code and the 3D Cassie, fetched once so the
// service worker keeps them (offline-files.json); the student's cards, notes and chats are already on the phone
function paintOffline() {
  const go = document.getElementById('off-go'), size = document.getElementById('off-size'), done = document.getElementById('off-saved'); if (!go) return;
  const s = state.offlineSaved;
  go.textContent = s ? 'Save again' : 'Save for offline';
  go.disabled = isOffline();
  if (size) size.textContent = isOffline() ? 'Connect to save' : s ? '' : 'About 20 MB';
  if (!done) return;
  done.hidden = !s; if (!s) return;
  const cards = (state.cards || []).length, decks = new Set((state.cards || []).map((c) => c.deck)).size, chats = (state.chats || []).filter((c) => c.messages && c.messages.length).length;
  const when = new Date(s.at).toLocaleString('en-PH', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  done.innerHTML = '<div class="off-when"><b>Saved on this device</b><span></span></div><ul><li></li><li></li><li></li><li class="off-not"></li></ul>';
  done.querySelector('span').textContent = when;
  const li = done.querySelectorAll('li');
  li[0].textContent = 'Learn: every lab, game and study tool, and Cassie’s 3D models';
  li[1].textContent = `Flashcards: ${cards} ${cards === 1 ? 'card' : 'cards'}${decks ? ` in ${decks} ${decks === 1 ? 'deck' : 'decks'}` : ''}`;
  li[2].textContent = `Chats and notes: ${chats}`;
  li[3].textContent = 'Not saved: the whole 3D human body (too big; the body systems are saved), and anything that asks Cassie';
}
// (v288) "About 20 seconds left", "About 2 minutes left", "Almost done": for a wait that shows its progress
function timeLeft(sec) {
  if (sec <= 3) return 'Almost done.';
  if (sec < 60) return `About ${Math.max(5, Math.round(sec / 5) * 5)} seconds left.`;
  const m = Math.round(sec / 60); return `About ${m} ${m === 1 ? 'minute' : 'minutes'} left.`;
}
async function saveOffline() {
  const go = document.getElementById('off-go'), st = document.getElementById('off-status');
  if (!go || go.disabled) return;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) { st.textContent = CassieErrors.say('offline_cant_save'); return; }
  const done = busyButton(go, 'Saving…'); st.textContent = '';
  let ok = 0, fail = 0, bar = null;
  try {
    const list = await (await fetch('offline-files.json', { cache: 'no-cache' })).json();
    const v = ((document.querySelector('script[src*="app.js?v="]') || {}).src || '').match(/[?&]v=([0-9a-z]+)/i); // (v346: the live site's version is the commit's id, letters too)
    const urls = [...list.files, ...list.versioned.map((f) => (v ? `${f}?v=${v[1]}` : f)), ...list.fixed];
    let at = 0;
    // (v288) a long wait: a bar, how many files of how many, and about how long is left
    bar = document.createElement('div'); bar.className = 'wait-bar'; bar.setAttribute('aria-hidden', 'true'); bar.innerHTML = '<i></i>'; st.after(bar);
    const t0 = Date.now();
    const show = () => { const n = ok + fail, sec = n >= 6 && Date.now() - t0 > 1500 ? Math.round(((Date.now() - t0) / n) * (urls.length - n) / 1000) : null;
      bar.firstChild.style.width = `${Math.round((n / urls.length) * 100)}%`;
      st.textContent = `Saving ${n} of ${urls.length} files.` + (sec === null ? '' : ` ${timeLeft(sec)}`); };
    show();
    const missed = [];
    const worker = async () => { while (at < urls.length) { const u = urls[at++]; try { const r = await fetch(u); if (r.ok) { await r.blob(); ok++; } else { fail++; missed.push(u); } } catch (e) { fail++; missed.push(u); } show(); } };
    await Promise.all(Array.from({ length: 6 }, worker));
    // (v354) a file the line dropped gets a second try before anything is called failed
    for (const u of missed) { try { const r = await fetch(u, { cache: 'reload' }); if (r.ok) { await r.blob(); ok++; fail--; } } catch (e) { /* still missing */ } }
    if (fail && fail <= Math.max(2, Math.round(urls.length * 0.02))) fail = 0; // (a stray file or two never undoes the rest: Learn and the 3D models are kept)
  } catch (e) { fail++; }
  if (bar) bar.remove();
  done();
  if (fail) { st.textContent = CassieErrors.say('offline_save_failed'); return; }
  state.offlineSaved = { at: Date.now(), files: ok }; save();
  st.textContent = CassieErrors.say('offline_saved'); track('feature', 'offline-save');
  paintOffline();
}
{ const go = document.getElementById('off-go'); if (go) go.addEventListener('click', saveOffline); }
// (v347) once, on a good connection: Cassie offers to save herself for days with no internet (Save for offline, about
// 20 MB), so a student finds Learn and the 3D models there when the internet is gone; Not now never asks again
function offerOffline() {
  if (state.offlineSaved || state.offlineOffered || isOffline() || document.querySelector('.off-offer')) return;
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
  if (navigator.webdriver && !window.CASSIE_OFFER) return; // (not in the automated tests, unless one asks for it)
  const c = navigator.connection; if (c && (c.saveData || /(^|-)2g$/.test(c.effectiveType || '') || (c.type && c.type !== 'wifi' && c.type !== 'ethernet' && c.type !== 'unknown'))) return; // (not on mobile data or a slow line)
  if (!state.profile) return; // (not over the first-run Welcome)
  // (v354) never over sign in, making an account, the profile form, onboarding or any other open window: it waits
  // until the student is in the app itself, on a page of its own
  const busy = ['.auth-page', '.auth-intro', '.profile-overlay', '.modal:not([hidden])', '[role="dialog"]:not(.off-offer)', '.pod-sheet:not([hidden])', '.tour', '.plans-overlay']
    .some((q) => [...document.querySelectorAll(q)].some((e) => { if (!e.getClientRects().length) return false; for (let n = e; n && n !== document.body; n = n.parentElement) { const cs = getComputedStyle(n); if (+cs.opacity < 0.1 || cs.visibility === 'hidden') return false; } return true; })); // (a window really showing: not one closed to opacity 0)
  if (busy || document.hidden) { setTimeout(offerOffline, 20000); return; }
  state.offlineOffered = Date.now(); save();
  const card = document.createElement('div'); card.className = 'off-offer'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Save Cassie for offline');
  card.innerHTML = '<p class="off-offer-t"><b>Study with no internet?</b> <span>Save Learn and Cassie’s 3D models on this device, about 20 MB. Best on Wi-Fi.</span></p><div class="off-offer-row"><button type="button" class="btn off-offer-go">Save</button><button type="button" class="btn secondary off-offer-no">Not now</button></div>';
  document.body.appendChild(card);
  const close = () => card.remove();
  card.querySelector('.off-offer-no').addEventListener('click', close);
  card.querySelector('.off-offer-go').addEventListener('click', async () => {
    card.querySelector('.off-offer-row').remove(); card.querySelector('span').textContent = 'Saving… you can keep studying.';
    await saveOffline().catch(() => {});
    const st = document.getElementById('off-status'); card.querySelector('span').textContent = (st && st.textContent) || '';
    card.querySelector('b').textContent = state.offlineSaved ? 'Saved for offline.' : 'Not saved yet.';
    setTimeout(close, 4000);
  });
}
setTimeout(offerOffline, window.CASSIE_OFFER_MS ?? 25000);
['online', 'offline'].forEach((ev) => window.addEventListener(ev, paintOffline));
setTimeout(() => { paintOffline(); paintOutfits(); }, 0);
function dressCassie() {
  const base = workMode() ? 'professor' : 'classic';
  const outfit = counselorMode ? 'heart' : quizMode ? 'coder' : (taskOutfit || base);
  if (bot2d) bot2d.setAccessory(outfit === 'classic' ? cassieSeasonal() : OUTFIT_TO_2D[outfit]);
  if (hubBot) { try { hubBot.setAccessory(outfit === 'classic' ? cassieSeasonal() : OUTFIT_TO_2D[outfit]); } catch (e) { /* Home's Cassie is gone */ } } // (v273: Home's Cassie dresses the same)
}

function syncAudience() { state.audience = workMode() ? 'pro' : 'student'; } // (the old switch's choice, undone)
syncAudience();

let botAfter = ''; // (v282) her face once the answer is in: 'wink' after a thank you, 'love' in Talk mode
function setCursorMode(mode) {
  if (mode !== 'thinking' && cursorState === 'thinking' && botAfter) { const m = botAfter; botAfter = ''; setTimeout(() => botMood(m, 2600), 1700); }
  else if (mode === 'thinking' && botTool) botToolFor('thinking');
  cursorState = mode;
  cursorEl.classList.toggle('thinking', mode === 'thinking');
  if (mascot) mascot.classList.toggle('thinking', mode === 'thinking');
  if (mode === 'thinking') { botHoldUntil = 0; set3D('thinking'); }
  else if (Date.now() >= botHoldUntil) set3D('neutral'); // (keeps the puzzled face or the smile that was just set)
  if (mode === 'thinking') { islandBusy = true; islandShow('thinking'); }
  else if (islandBusy) { islandBusy = false; if (Date.now() > islandErrUntil) islandShow('done', 'Done', 1600); }
}

function mascotCelebrate() {
  if (!mascot) return;
  mascot.classList.add('happy');
  set3D('celebratory');
  clearTimeout(mascotHappyTimer);
  mascotHappyTimer = setTimeout(() => {
    mascot.classList.remove('happy');
    if (!mascotAsleep && !mascotDragging && !mascot.classList.contains('thinking')) set3D('neutral');
  }, 2200);
}

// ---- emotions: Cassie has lots of moods and shows them in her eyes ----
const MASCOT_EMOTES = [
  'emote-wink', 'emote-love', 'emote-surprised', 'emote-sleepy', 'emote-happy',
  'emote-star', 'emote-cool', 'emote-sad', 'emote-focused', 'emote-dizzy',
];
let mascotEmoteTimer = null;
let mascotEmoteClearTimer = null;
let mascotDragging = false;
let mascotAsleep = false;
let emotionHoldUntil = 0; // pause idle emote-cycling briefly after a manual tap
function clearEmote() {
  if (!mascot) return;
  MASCOT_EMOTES.forEach((c) => mascot.classList.remove(c));
  if (!mascotAsleep) set3D(mascot.classList.contains('thinking') ? 'thinking' : 'neutral');
}
function mascotEmote(name, hold) {
  if (!mascot || mascotDragging || mascotAsleep || mascot.classList.contains('thinking')) return;
  clearEmote();
  mascot.classList.add(name);
  if (bot2d) { clearTimeout(bot2dTimer); bot2d.setState(EMOTE_TO_2D[name] || 'idle'); }
  clearTimeout(mascotEmoteClearTimer);
  const dur = hold || (name === 'emote-love' ? 2200 : 1600);
  mascotEmoteClearTimer = setTimeout(clearEmote, dur);
}
function scheduleEmote() {
  clearTimeout(mascotEmoteTimer);
  mascotEmoteTimer = setTimeout(() => {
    // before the 5-min idle sleep: mostly neutral, with an occasional happy blip
    if (mascot && !mascotDragging && !mascotAsleep && Date.now() >= emotionHoldUntil
        && !mascot.classList.contains('thinking') && !mascot.classList.contains('happy')) {
      set3D('encouraging');
      setTimeout(() => {
        if (mascot && !mascotDragging && !mascotAsleep && Date.now() >= emotionHoldUntil
            && !mascot.classList.contains('thinking') && !mascot.classList.contains('happy')) set3D('neutral');
      }, 1600);
    }
    scheduleEmote();
  }, 22000 + Math.random() * 18000);
}

// ---- playful idle antics: she walks, plays, and peeks from behind bubbles ----
let anticTimer = null;
let anticFirst = true;
function anticBusy() {
  return !mascot || mascotDragging || mascotAsleep || document.hidden
    || mascot.classList.contains('thinking') || Date.now() < emotionHoldUntil
    || document.documentElement.classList.contains('touring'); // (she stays put while the tour points at things)
}
function mascotWalk() {
  if (anticBusy()) return;
  const b = mascotBounds();
  const r = mascot.getBoundingClientRect();
  const dir = r.left < window.innerWidth / 2 ? 1 : -1; // wander toward the roomier side
  const step = 90 + Math.random() * 80;
  const tx = Math.min(Math.max(r.left + dir * step, b.minX), b.maxX);
  if (!mascotSpotClear(tx, r.top)) { mascotPlay(); return; } // (she'd stop on an answer or a button: play in place instead)
  set3D('walk'); // a real waddle: feet stepping, body bobbing, arms swinging
  mascot.classList.add('walking');
  placeMascot(tx, r.top);
  setTimeout(() => {
    if (anticBusy()) { mascot.classList.remove('walking'); return; }
    const r2 = mascot.getBoundingClientRect();
    const back = Math.min(Math.max(r2.left - dir * (step * 0.6), b.minX), b.maxX);
    placeMascot(back, r2.top);
    setTimeout(() => { mascot.classList.remove('walking'); if (!anticBusy()) set3D('neutral'); keepMascotClear(); }, 1100);
  }, 1200);
}
function mascotPlay() {
  if (anticBusy() || quietDay()) return; // (Holy Week and Undas: a quiet look only)
  mascotEmote(Math.random() < 0.5 ? 'emote-happy' : 'emote-star', 1500);
  set3D(Math.random() < 0.5 ? 'happy' : 'celebratory');
  mascot.classList.add('playing');
  setTimeout(() => mascot.classList.remove('playing'), 1300);
}
function mascotPeek() {
  if (anticBusy()) return;
  // peek from behind an assistant bubble that has room to its right
  const floor = mascotFloorTop();
  const { w, h } = mascotBtnSize();
  const cands = [...chatLog.querySelectorAll('.bubble-assistant, .bubble-user')]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 60 && r.top > 90 && r.bottom < floor - 20 && r.right < window.innerWidth - (w + 20));
  if (!cands.length) { mascotWalk(); return; }
  const r = cands[Math.floor(Math.random() * cands.length)];
  mascot.classList.add('peeking'); // drops behind the chat so the bubble hides her
  set3D('peek'); // leans out and waves
  const x = Math.min(Math.max(r.right - w * 0.35, 6), window.innerWidth - w - 6);
  const y = Math.min(Math.max(r.top + r.height / 2 - h / 2, 76), floor - h - 8);
  placeMascot(x, y);
  setTimeout(() => {
    mascot.classList.remove('peeking');
    if (!anticBusy()) set3D('neutral');
    keepMascotClear();
  }, 2200);
}
function scheduleAntic() {
  clearTimeout(anticTimer);
  anticTimer = setTimeout(() => {
    if (!anticBusy()) {
      const roll = Math.random();
      if (roll < 0.4) mascotWalk();
      else if (roll < 0.72) mascotPeek();
      else mascotPlay();
    }
    scheduleAntic();
  }, anticFirst ? 12000 + Math.random() * 8000 : 25000 + Math.random() * 20000); // first soon, then every ~25–45s
  anticFirst = false;
}

// (v272) the bubble opens toward the side with room: to her left as before, or to her right when she sits near
// the left edge, so its words are never cut off by the screen
function mascotBubbleFit() {
  mascotBubble.classList.remove('mb-left');
  mascotBubble.style.translate = '';
  const r = mascotBubble.getBoundingClientRect();
  if (r.left < 8) mascotBubble.classList.add('mb-left');
  // (v323) and wherever she is (even mid-glide, in the middle), it is moved back inside the screen, 8px from its edges
  const q = mascotBubble.getBoundingClientRect(), over = q.right - (innerWidth - 8), under = 8 - q.left;
  if (over > 0) mascotBubble.style.translate = `${-Math.ceil(Math.min(over, q.left - 8))}px 0`;
  else if (under > 0) mascotBubble.style.translate = `${Math.ceil(under)}px 0`;
}
// ---- speech bubble ---- (ms === 0 keeps it up until something replaces it)
function mascotSay(text, ms) {
  if (!mascotBubble) return;
  mascotBubble.textContent = text;
  mascotBubble.hidden = false;
  mascotBubbleFit();
  clearTimeout(mascotBubbleTimer);
  if (ms === 0) return;
  mascotBubbleTimer = setTimeout(() => { mascotBubble.hidden = true; }, ms || 4200);
}

// ---- what Cassie says, and when ----
// A few lines for each moment, picked at random but never the same twice in a row, sometimes with
// the student's first name, in Taglish when they write in Taglish. Her own chatter comes at most
// once every 2 minutes; a tap always gets an answer.
const CHAT_GAP = 2 * 60 * 1000;
let lastChatAt = 0;
const CASSIE_LINES = {
  en: {
    open: ['Good to see you today!', 'Hi {name}! Ready when you are.', 'A new day to learn something cool.', 'Welcome back! What are we studying today?', 'Hello again, {name}!', "Fresh day, fresh start. Let's go!"],
    streak: ['{n} days in a row!', 'Wow, a {n} day streak!', '{n} days straight, {name}! Proud of you.', 'Streak: {n} days. You keep showing up!', '{n} days! Small steps add up.', 'Look at you go: {n} days!'],
    correct: ['Correct!', 'Nailed it!', 'Yes! You got it, {name}!', 'Brilliant!', "That's right!", 'Spot on!'],
    long: ['25 minutes of focus! Nice work.', "You've been at it a while. Stretch break?", 'Great focus, {name}! Drink some water.', 'Long session! Rest your eyes for a bit.', 'So much studying! Take five if you need it.', "You're on a roll. A short break helps it stick."],
    late: ["It's late. Rest soon, okay?", 'Getting late, {name}. Sleep helps you remember.', 'Studying late? Rest soon.', "Don't forget to sleep. Your brain needs it.", 'One more, then rest soon?', "It's past 10. Be kind to yourself and rest soon."],
    happy: ['{hi}!', '{hi}, {name}!', '{hi}!', '{hi}! Hope it is a good one.', '{hi}! Glad you stopped by.', '{hi}! Learn something fun today.'],
    honor: ['Today is {h}.', "It's {h} today. We remember the ones who stood up for us.", 'Today is {h}, {name}. A good day to thank our heroes.', '{h} today. Their courage is part of our story.', 'Today we remember: {h}.', "It's {h}. Learning is one way to honor them."],
    stressed: ["Hey, breathe. We'll take it one step at a time.", "You're not alone in this, {name}. Let's go slow.", "Tough day? I'm right here with you.", "It's okay to find this hard. That's how learning feels.", "Small steps. You've got more in you than you think.", "Let's break it into tiny pieces together."],
    cheer: ['Yay! That energy!', "Let's gooo, {name}!", 'Love that! Keep it up!', 'Woohoo!', "That's the spirit!", 'Look at you go!'],
    back: ['Last time we looked at "{topic}". Want to pick it up again?', 'Hi {name}! Back to "{topic}"?', 'Welcome back! Still on "{topic}"?', 'Want a quick review of "{topic}" today?', 'I remember "{topic}". Shall we pick it back up?', 'Good to see you! "{topic}" again, or something new?'],
    quiet: ["It's {h}. Take a quiet moment today.", '{h} today. Be gentle with yourself.', "It's {h}, {name}. I'll keep things calm.", 'A quiet {h}. Study at your own pace.', "It's {h}. Thinking of you and your family.", '{h} today. Rest when you need to.'],
  },
  tl: {
    open: ['Uy, hello ulit! Ready ka na?', 'Hi {name}! Anong aaralin natin today?', 'Bagong araw, bagong learning!', 'Welcome back! Tara, aral tayo.', 'Hello {name}! Kumusta?', 'Good to see you ulit today!'],
    streak: ['{n} days in a row! Galing!', 'Wow, {n} day streak na!', "{n} days straight, {name}! Proud ako sa'yo.", 'Tuloy-tuloy ka talaga: {n} days!', "{n} days na! Kaya mo 'yan.", 'Grabe, {n} days!'],
    correct: ['Tama!', 'Galing mo!', 'Yes! Nakuha mo, {name}!', 'Ang galing!', 'Tumpak!', 'Sakto!'],
    long: ['25 minutes na! Galing ng focus mo.', 'Medyo matagal na tayo. Stretch muna?', 'Great focus, {name}! Inom ka muna ng tubig.', 'Pahinga muna ang mata, kahit saglit.', 'Ang sipag! Break ka muna kung kailangan.', 'Tuloy-tuloy ka! Short break para tumatak.'],
    late: ['Gabi na. Rest soon, ha?', 'Late na, {name}. Tulog ka rin, okay?', 'Puyat na naman? Rest soon.', "'Wag kalimutang matulog, ha.", 'Isa pa, tapos pahinga na?', 'Lampas 10 na. Rest soon, okay?'],
    happy: ['{hi}!', '{hi}, {name}!', '{hi}!', '{hi}! Enjoy today!', '{hi}! Buti dumaan ka.', '{hi}! Aral tayo nang masaya.'],
    honor: ['Ngayon ay {h}.', '{h} ngayon. Alalahanin natin ang mga bayani.', "{h} ngayon, {name}. Salamat sa ating mga bayani.", '{h} ngayon. Parte ng kwento natin ang tapang nila.', 'Today we remember: {h}.', '{h} ngayon. Ang pag-aaral ay paraan para parangalan sila.'],
    stressed: ['Hinga muna. Isa-isang step lang tayo.', "Hindi ka nag-iisa, {name}. Dahan-dahan lang.", 'Rough day? Andito lang ako.', 'Okay lang mahirapan. Ganyan talaga pag nag-aaral.', 'Kaya mo pa, promise. Small steps lang.', "Hatiin natin sa maliliit na parts, ha?"],
    cheer: ['Yay! Ganyan nga!', "Let's gooo, {name}!", 'Love it! Tuloy lang!', 'Woohoo!', 'Ayan! Ganyang energy!', 'Galing mo talaga!'],
    back: ['Last time, "{topic}" tayo. Ituloy natin?', 'Hi {name}! Balik tayo sa "{topic}"?', 'Welcome back! "{topic}" pa rin ba?', 'Quick review ng "{topic}" today?', 'Naaalala ko pa ang "{topic}". Tuloy natin?', 'Uy! "{topic}" ulit, or bago naman?'],
    quiet: ['{h} ngayon. Take a quiet moment.', '{h} ngayon. Dahan-dahan lang, ha.', "{h} ngayon, {name}. Tahimik lang tayo today.", 'Tahimik na {h}. Aral ka sa sarili mong pace.', '{h} ngayon. Ingat kayo ng pamilya mo.', '{h} ngayon. Pahinga ka kung kailangan.'],
  },
};
// tap her once: the first line; tap again right after: the line that follows on from it
// (p: playful, left out on quiet days)
const TAP_PAIRS = {
  en: [['Hi! Need help?', "Just ask me anything. I'm right here."], ['Hey there!', 'Still here! Tap me anytime you need me.'], ['You found me!', "Okay, I'm not hiding anymore. What do you need?", 'p'],
    ['Hello, {name}!', 'Did you know I can quiz you on anything?'], ['Boop!', 'That tickles! Ready to study?', 'p'], ['Need a hint?', 'Try the Hint button, or just ask me.'], ['I believe in you!', 'Really. One step at a time.']],
  tl: [['Hi! Need help?', 'Tanong ka lang, nandito lang ako.'], ['Uy!', 'Andito pa rin ako! Tap mo lang ako anytime.'], ['Nahanap mo ako!', "Sige na, 'di na ako magtatago. Ano'ng kailangan mo?", 'p'],
    ['Hello, {name}!', 'Alam mo ba, pwede kitang i-quiz kahit ano?'], ['Boop!', 'Nakikiliti ako! Aral na tayo?', 'p'], ['Need ng hint?', "Try mo 'yung Hint button, or tanong ka lang."], ["Kaya mo 'yan!", 'Promise. Isa-isang step lang.']],
};
const TL_WORDS = /\b(ako|ikaw|ka|ko|mo|ang|ng|mga|sa|na|po|ba|naman|lang|yung|kasi|paano|pano|ano|bakit|hindi|di|wala|meron|talaga|pa|nga|sana|tayo|natin|kayo|siya|ito|yan|dito|gusto|kailangan|ganito|ganun|pag)\b/gi;
// whether the student writes in Taglish (remembered: only yes or no, never what they wrote)
function noteLanguage(text) {
  const words = String(text || '').split(/\s+/).filter(Boolean).length, hits = (String(text || '').match(TL_WORDS) || []).length;
  try { if (hits >= 2) localStorage.setItem('cassie.taglish', '1'); else if (words >= 4 && !hits) localStorage.setItem('cassie.taglish', '0'); } catch (e) { /* */ }
}
// how the student chats (numbers only, never their words): emoji, casual or formal, and how long
// their messages are, as running averages; she matches it (playful or calm, short or fuller)
const STYLE_KEY = 'cassie.chatStyle';
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/gu;
const CASUAL = /\b(haha+|hehe+|lol|lmao|omg|bro|sis|bes|beh|lods|pls|plz|tysm|ty|ikr|idk|grabe|charot|lesgo|ayy+|yay+|huhu+)\b|!{2,}|\?{2,}/i;
const FORMAL = /^(good (morning|afternoon|evening)|hello|dear|please|could you|would you|may i|kindly)\b|\b(thank you|po)\b/i;
function chatStyle() { try { return JSON.parse(localStorage.getItem(STYLE_KEY)) || null; } catch (e) { return null; } }
function noteStyle(text) {
  const t = String(text || '').trim();
  if (!t) return;
  const words = t.split(/\s+/).length, emoji = (t.match(EMOJI) || []).length;
  const casual = CASUAL.test(t) || (t === t.toLowerCase() && /[a-z]/.test(t) && !/[.?!]$/.test(t)) ? 1 : 0;
  const formal = FORMAL.test(t) || (/^[A-Z]/.test(t) && /[.?]$/.test(t) && !emoji) ? 1 : 0;
  const old = chatStyle(), k = old ? 0.3 : 1, mix = (a, b) => Math.round(((a == null ? b : a) * (1 - k) + b * k) * 100) / 100;
  const st = { emoji: mix(old && old.emoji, Math.min(emoji, 3)), casual: mix(old && old.casual, casual), formal: mix(old && old.formal, formal), words: mix(old && old.words, Math.min(words, 60)) };
  try { localStorage.setItem(STYLE_KEY, JSON.stringify(st)); } catch (e) { /* */ }
}
const chatTone = () => { const st = chatStyle(); if (!st) return 'plain'; if (st.emoji >= 0.5 || st.casual >= 0.5) return 'playful'; if (st.formal >= 0.5) return 'calm'; return 'plain'; };
// the mood of what they just sent: stressed gets a gentle line, excited gets a cheer
const STRESSED = /\b(stress(ed)?|tired|exhausted|nervous|anxious|overwhelm(ed|ing)?|i('?m| am) going to fail|i give up|can'?t do this|so hard|pagod|hirap|kinakabahan|ayoko na|di ko na kaya|hindi ko kaya|bagsak|suko na)\b/i;
const EXCITED = /\b(yay+|i passed|we passed|pumasa|nakuha ko|i got it|got it!|so happy|excited|let'?s go+|lesgo|ang saya|woo+hoo+|finally!)\b/i;
const chatMood = (text) => (STRESSED.test(text || '') ? 'stressed' : EXCITED.test(text || '') ? 'cheer' : '');
// shape a line to how they chat: calm drops the emoji and the shouting; playful adds a little sparkle
function shapeLine(t, moment) {
  const tone = chatTone();
  if (tone === 'calm' || moment === 'quiet' || moment === 'honor' || moment === 'stressed') t = t.replace(EMOJI, '').replace(/\uFE0F/g, '').replace(/!/g, '.').replace(/\.{2,}/g, '.').replace(/\s+([.?,])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  EMOJI.lastIndex = 0;
  return t;
}
// short texters get the shorter lines, long writers the fuller ones
function byLength(pool) {
  const st = chatStyle();
  if (!st || pool.length < 4) return pool;
  const sorted = pool.slice().sort((a, b) => a.length - b.length), half = Math.ceil(sorted.length / 2);
  return st.words < 6 ? sorted.slice(0, half) : st.words > 15 ? sorted.slice(-half) : pool;
}
const chatLang = () => { try { return localStorage.getItem('cassie.taglish') === '1' ? 'tl' : 'en'; } catch (e) { return 'en'; } };
const firstName = () => ((state.profile && state.profile.name) || '').trim().split(/\s+/)[0].slice(0, 30);
const lastLine = {};
// a line for a moment: random, never the one she said last time, with the blanks filled in
function cassieLine(list, key, vars = {}) {
  const name = firstName();
  let pool = list.filter((t) => name || !t.includes('{name}'));
  if (pool.length > 1) pool = pool.filter((t) => t !== lastLine[key]);
  pool = byLength(pool);
  const t = pool[Math.floor(Math.random() * pool.length)];
  lastLine[key] = t;
  return shapeLine(t.replace(/\{(\w+)\}/g, (_, k) => (k === 'name' ? name : vars[k] != null ? vars[k] : '')), key);
}
// a little bubble of her own (typing hints, a drag): only when she hasn't spoken for 2 minutes
function chatterSay(text, ms) {
  if (Date.now() - lastChatAt < CHAT_GAP) return false;
  lastChatAt = Date.now();
  mascotSay(shapeLine(text, 'chatter'), ms);
  return true;
}
// the last topic they studied before today, in their own (tidy) words, if it came up more than once
function lastTopic() {
  try {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const t = window.CassieMemory && window.CassieMemory.recentTopics(6).find((x) => x.seen >= 2 && (x.last || 0) < start.getTime() && /^[a-z][a-z ]{2,39}$/.test(x.name));
    return t ? t.name : '';
  } catch (e) { return ''; }
}
// say a line for a moment, unless she said something in the last 2 minutes (a tap: force)
function cassieChat(moment, vars, { force = false, ms = 3600 } = {}) {
  if (!mascotBubble || (!force && Date.now() - lastChatAt < CHAT_GAP)) return false;
  if (!force && document.documentElement.classList.contains('chat-rest')) return false; // (v244: in a chat that has started, her own lines never sit on an answer; a tap still gets one)
  const lines = CASSIE_LINES[chatLang()][moment];
  if (!lines) return false;
  lastChatAt = Date.now();
  mascotSay(cassieLine(lines, moment, vars), ms);
  return true;
}
const todayHoliday = () => { try { return window.CassieBot && window.CassieBot.holiday(); } catch (e) { return null; } };
const quietDay = () => { const h = todayHoliday(); return !!h && h.tone === 'quiet'; };
function holidayChat(h) { return cassieChat(h.tone, { h: h.name, hi: h.id === 'christmas' ? 'Merry Christmas' : 'Happy ' + h.name }, { ms: 4200 }); }
const dayKey = (t = Date.now()) => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
function onceADay(key, t) { try { const k = dayKey(t); if (localStorage.getItem(key) === k) return false; localStorage.setItem(key, k); return true; } catch (e) { return false; } }
// late at night (10pm to 4am, her own clock): a gentle "rest soon", once a night
function lateChat() {
  const h = new Date().getHours();
  if (h < 22 && h >= 4) return false;
  if (Date.now() - lastChatAt < CHAT_GAP) return false;
  return onceADay('cassie.lateSaid', Date.now() - 5 * 36e5) && cassieChat('late');
}
// a long study session: 25 minutes of activity with no break over 10 minutes, once a session
let studyFrom = 0, studyLast = 0, studySaid = false;
function studyTick() {
  const now = Date.now();
  if (!studyFrom || now - studyLast > 10 * 60 * 1000) { studyFrom = now; studySaid = false; }
  studyLast = now;
  if (!studySaid && now - studyFrom >= 25 * 60 * 1000 && cassieChat('long')) studySaid = true;
}
// a streak milestone, once each
const STREAK_MILESTONES = [3, 5, 7, 10, 14, 21, 30, 50, 75, 100, 150, 200, 250, 300, 365];
function streakChat() {
  const n = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
  if (!(STREAK_MILESTONES.includes(n) || (n > 365 && n % 100 === 0))) return;
  try { if (localStorage.getItem('cassie.streakSaid') === String(n)) return; } catch (e) { return; }
  if (cassieChat('streak', { n })) { try { localStorage.setItem('cassie.streakSaid', String(n)); } catch (e) { /* */ } }
}
// her hello when the app opens: a holiday or the first open of the day gets its own line
function helloChat() {
  if (!onceADay('cassie.helloDay')) return lateChat();
  const h = todayHoliday();
  if (h) return holidayChat(h);
  const topic = lastTopic();
  return topic && Math.random() < 0.5 ? cassieChat('back', { topic }) : cassieChat('open');
}
// tapping her: a line, and tapped again right after, the one that follows on from it
let tapPair = null, tapAt = 0, tapStep = 0;
function tapChat() {
  const now = Date.now(), lang = chatLang();
  if (tapPair && tapStep === 1 && now - tapAt < 10000) { tapStep = 2; tapAt = now; lastChatAt = now; mascotSay(cassieLine([tapPair[1]], 'tap2'), 3600); return; }
  const quiet = quietDay(), pairs = TAP_PAIRS[lang].filter((p) => !(quiet && p[2]) && (firstName() || !p[0].includes('{name}')));
  const choices = pairs.length > 1 ? pairs.filter((p) => p !== tapPair) : pairs;
  tapPair = choices[Math.floor(Math.random() * choices.length)]; tapStep = 1; tapAt = now; lastChatAt = now;
  mascotSay(cassieLine([tapPair[0]], 'tap1'), 3600);
}

// ---- reactions & opinions: short, encouraging, with a matching mood ----
const MASCOT_REACTIONS = {
  send: [
    { t: 'Ooh, good one!', e: 'emote-star' },
    { t: 'On it! ✎', e: 'emote-focused' },
    { t: 'Love this question!', e: 'emote-love' },
    { t: "Let's figure it out!", e: 'emote-happy' },
    { t: 'Great thinking!', e: 'emote-star' },
    { t: 'Nice, digging in…', e: 'emote-cool' },
  ],
  question: [
    { t: 'Curious mind!', e: 'emote-surprised' },
    { t: 'Good question!', e: 'emote-star' },
    { t: "Let's explore!", e: 'emote-happy' },
  ],
  math: [
    { t: 'Math time!', e: 'emote-focused' },
    { t: 'Numbers, my fave!', e: 'emote-star' },
    { t: 'Step by step…', e: 'emote-focused' },
  ],
  long: [
    { t: "Whoa, lots to read!", e: 'emote-surprised' },
    { t: 'Big one. I got it!', e: 'emote-cool' },
  ],
  greet: [
    { t: 'Hi there!', e: 'emote-happy' },
    { t: 'Ready to learn?', e: 'emote-star' },
  ],
  type: [
    { t: 'Keep typing…', e: 'emote-focused' },
    { t: 'I’m listening!', e: 'emote-happy' },
    { t: 'Ooh, what’s next?', e: 'emote-surprised' },
    { t: 'Take your time.', e: 'emote-cool' },
  ],
  click: [
    { t: "You've got this!", e: 'emote-happy' },
    { t: 'One step at a time!', e: 'emote-star' },
    { t: 'Stay curious!', e: 'emote-surprised' },
    { t: "You're doing great!", e: 'emote-love' },
    { t: 'Believe in you!', e: 'emote-star' },
    { t: 'One step at a time.', e: 'emote-focused' },
    { t: 'Learning is cool', e: 'emote-cool' },
    { t: 'Never give up!', e: 'emote-happy' },
  ],
  image: [
    { t: 'Painting it…', e: 'emote-star' },
    { t: 'Ooh, fun one!', e: 'emote-happy' },
  ],
  celebrate: [
    { t: 'Correct!', e: 'emote-star' },
    { t: 'Nailed it!', e: 'emote-love' },
    { t: 'Yesss!', e: 'emote-happy' },
    { t: 'Brilliant!', e: 'emote-star' },
  ],
  done: [
    { t: 'There you go!', e: 'emote-happy' },
    { t: 'Hope that helps!', e: 'emote-love' },
    { t: 'Make sense?', e: 'emote-wink' },
  ],
};
function mascotReact(kind, hold) {
  const pool = MASCOT_REACTIONS[kind] || MASCOT_REACTIONS.click;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  mascotEmote(pick.e, hold);
  mascotSay(pick.t, 3200);
}

// Pick an opinion based on what the student sent.
function mascotOnSend(text) {
  botAfter = /^\s*(thank(s| you)|ty|tnx|thx|salamat|maraming salamat)\b/i.test(String(text || '')) ? 'wink' : counselorMode ? 'love' : '';
  // sending is activity; she'll show 'thinking' while the answer is generated
  // (setCursorMode) and 'celebrate' once it arrives (mascotCelebrate).
  resetIdle();
  if (mascotAsleep) wakeMascot();
  noteLanguage(text);
  noteStyle(text);
  const mood = chatMood(text);
  if (!(mood && cassieChat(mood))) lateChat();
}

// ---- confetti burst for celebrating a correct answer ----
let confettiCanvas = null, confettiCtx = null, confettiParts = [], confettiRAF = null;
function ensureConfetti() {
  if (confettiCanvas) return;
  confettiCanvas = document.createElement('canvas');
  confettiCanvas.id = 'confetti-canvas';
  document.body.appendChild(confettiCanvas);
  confettiCtx = confettiCanvas.getContext('2d');
  const resize = () => { confettiCanvas.width = window.innerWidth; confettiCanvas.height = window.innerHeight; };
  resize();
  window.addEventListener('resize', resize);
}
function launchConfetti(x, y) {
  ensureConfetti();
  const cx = x != null ? x : window.innerWidth / 2;
  const cy = y != null ? y : window.innerHeight / 3;
  // the app's colours: greys in Monochrome, shades of a picked colour, else blush, sage, honey and cream
  const pick = accentHex();
  const colors = accentChoice() === 'mono' ? ['#111111', '#3a3a3a', '#6d6d72', '#a9a9a9', '#d9d5cf', '#f5f3ef']
    : pick ? [pick, mixHex(pick, '#ffffff', 0.4), mixHex(pick, '#000000', 0.3), mixHex(pick, '#ffffff', 0.75), '#f2c94c']
      : ['#b8395a', '#f28fa5', '#2f6f5e', '#7cc4ae', '#f2c94c', '#fbf6ee'];
  for (let i = 0; i < 90; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = 4 + Math.random() * 7;
    confettiParts.push({
      x: cx, y: cy,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - 4,
      g: 0.18 + Math.random() * 0.12,
      size: 5 + Math.random() * 6,
      rot: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.3,
      color: colors[i % colors.length],
      life: 90 + Math.random() * 40,
    });
  }
  if (!confettiRAF) confettiRAF = requestAnimationFrame(stepConfetti);
}
function stepConfetti() {
  confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
  confettiParts = confettiParts.filter((p) => p.life > 0 && p.y < confettiCanvas.height + 30);
  for (const p of confettiParts) {
    p.vy += p.g; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life -= 1;
    confettiCtx.save();
    confettiCtx.translate(p.x, p.y);
    confettiCtx.rotate(p.rot);
    confettiCtx.globalAlpha = Math.max(0, Math.min(1, p.life / 40));
    confettiCtx.fillStyle = p.color;
    confettiCtx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
    confettiCtx.restore();
  }
  if (confettiParts.length) {
    confettiRAF = requestAnimationFrame(stepConfetti);
  } else {
    confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    confettiRAF = null;
  }
}
// If Cassie's reply is praising a correct answer, throw confetti.
function maybeCelebrate(reply) {
  if (!reply) return;
  if (/\b(correct!|that'?s right|well done|great job|exactly right|nailed it|spot on|you got it|perfect!)\b|✅|🎉/i.test(reply)) {
    let x, y;
    if (mascot) { const r = mascot.getBoundingClientRect(); x = r.left + r.width / 2; y = r.top; }
    launchConfetti(x, y);
    mascotEmote('emote-star', 2400);
    cassieChat('correct');
    mascotCelebrate();
  }
}

// ---- Cassie stays put unless you drag her; she just shares tips in place ----
// The bottom "floor" for the mascot is the top of the Hint/Quiz row (or the
// composer if the chips are hidden) so she rests right above it.
function mascotFloorTop() {
  const qa = document.getElementById('quick-actions');
  const comp = document.getElementById('composer');
  const el = (qa && qa.offsetParent !== null) ? qa : comp;
  if (el) return el.getBoundingClientRect().top;
  return window.innerHeight - 70;
}
function mascotBtnSize() {
  return { w: (mascotBtn && mascotBtn.offsetWidth) || 58, h: (mascotBtn && mascotBtn.offsetHeight) || 68 };
}
// (computers: the sidebar is always there, so she stays to the right of it)
function sideEdge() { const sb = document.getElementById('sidebar'); return sb && matchMedia('(min-width: 761px)').matches ? sb.getBoundingClientRect().right : 0; }
function mascotBounds() {
  const { w, h } = mascotBtnSize();
  // The 3D canvas is ~150px wide, centred on the button, so keep the button
  // far enough from the edges that the canvas never overflows the viewport
  // (which on mobile would let the page zoom out).
  const pad = 78; // half the canvas (~75) + a little
  return {
    maxX: Math.max(8, window.innerWidth - w / 2 - pad),
    maxY: Math.max(70, mascotFloorTop() - h - 8),
    minX: Math.min(52 + sideEdge(), Math.max(8, window.innerWidth - w / 2 - pad)),
    minY: 70,
  };
}
function placeMascot(x, y) {
  if (!mascot) return;
  const b = mascotBounds();
  const nx = Math.min(Math.max(x, b.minX), b.maxX);
  const ny = Math.min(Math.max(y, b.minY), b.maxY);
  const r = mascot.getBoundingClientRect();
  if (Math.abs(r.left - nx) > 2 || Math.abs(r.top - ny) > 2) { // (while she glides there, a tap goes to the button under her)
    mascot.classList.add('gliding');
    clearTimeout(placeMascot.t); placeMascot.t = setTimeout(() => { mascot.classList.remove('gliding'); if (mascotBubble && !mascotBubble.hidden) mascotBubbleFit(); }, 450); // (v272: the bubble re-fits where she lands)
  }
  mascot.style.left = nx + 'px';
  mascot.style.top = ny + 'px';
}
// Her resting dock: just above the Hint/Quiz row, on the right by the answers.
function restMascot() {
  const b = mascotBounds();
  placeMascot(b.maxX, b.maxY);
}
let mascotUserMoved = false; // once dragged, stop auto-docking her on resize

// Keep Cassie from covering what you're reading: if her visible area overlaps a
// message, board, or home card, hop her to the first clear corner. Skipped once
// the user has dragged her somewhere on purpose.
function rectsOverlap(a, b) { return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom); }
// is a spot clear of the answers and the buttons under them?
function mascotSpotClear(x, y, items = mascotAvoid()) {
  const { w, h } = mascotBtnSize();
  const half = 46; // her opaque body is ~a bit wider than the button, not the whole canvas
  const cx = x + w / 2, cy = y + h / 2;
  const mr = { left: cx - half, right: cx + half, top: cy - half, bottom: cy + half };
  return !items.some((r) => rectsOverlap(mr, r));
}
function mascotAvoid() {
  return [...document.querySelectorAll('#chat-log .bubble, #chat-log .cassie-board, #chat-log .home-example, #chat-log .home-title, #chat-log .home-sub, #chat-log .home-tip, #chat-log .fu-chip')]
    .map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
}
function keepMascotClear() {
  if (!mascot || mascotDragging || mascotUserMoved || mascotAsleep) return;
  const items = mascotAvoid();
  if (!items.length) { mascot.classList.remove('tucked'); return; }
  const b = mascotBounds(), steps = 14;
  // Scan for a gap: down the right edge (assistant bubbles are left-aligned, so
  // the right side is usually free), then down the left edge.
  const scan = (list) => {
    const cur = mascot.getBoundingClientRect();
    if (mascotSpotClear(cur.left, cur.top, list)) return [cur.left, cur.top];
    for (const x of [b.maxX, b.minX]) for (let i = 0; i <= steps; i++) { const y = b.maxY - ((b.maxY - b.minY) * i) / steps; if (mascotSpotClear(x, y, list)) return [x, y]; } // (bottom → top)
    return null;
  };
  let spot = scan(items);
  if (spot) { mascot.classList.remove('tucked'); placeMascot(spot[0], spot[1]); return; }
  // (v253) nowhere clear of the answers (a wide drawing fills the screen): then at least clear of anything to tap or look at
  spot = scan(mascotTouchables());
  mascot.classList.toggle('tucked', !spot); // (still nowhere: she steps behind the answer, so its buttons stay on top)
  if (spot) placeMascot(spot[0], spot[1]); else placeMascot(b.maxX, b.maxY);
}
function mascotTouchables() {
  return [...document.querySelectorAll('#chat-log button, #chat-log a, #chat-log input, #chat-log .ld-stage, #chat-log img, #chat-log canvas, #chat-log .bubble-tools')]
    .map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
}

// ---- sleepy after 5 minutes idle; any activity wakes her ----
const IDLE_SLEEP_MS = 5 * 60 * 1000;
let idleTimer = null;
function sleepMascot() {
  if (!mascot || mascotAsleep) return;
  mascotAsleep = true;
  clearEmote();
  mascot.classList.remove('happy');
  mascot.classList.add('sleeping');
  set3D('sleep');
  mascotSay('Zzz… tap to wake me', 0);
}
function wakeMascot() {
  if (!mascot || !mascotAsleep) return;
  mascotAsleep = false;
  mascot.classList.remove('sleeping');
  if (mascotBubble) mascotBubble.hidden = true;
  set3D('encouraging');
  mascotSay('*yawn* Hi!', 2400);
  setTimeout(() => { if (!mascotAsleep && !mascotDragging && !mascot.classList.contains('thinking')) set3D('neutral'); }, 2200);
}
// Reset the 5-minute idle→sleep countdown on any real activity (also wakes her).
function resetIdle() {
  if (mascotAsleep) wakeMascot();
  studyTick();
  clearTimeout(idleTimer);
  idleTimer = setTimeout(sleepMascot, IDLE_SLEEP_MS);
}
// tap while asleep wakes her
function mascotPoke() {
  if (mascotAsleep) { wakeMascot(); return true; }
  resetIdle();
  return false;
}

if (mascotBtn && mascot) {
  let downX = 0, downY = 0, startLeft = 0, startTop = 0, moved = false, pointerId = null;
  let lastMoveT = 0, lastMoveX = 0, lastMoveY = 0, dragSpeed = 0, angryDrag = false;
  const FAST_DRAG = 1.1; // px per ms → "angry" threshold

  const onMove = (e) => {
    if (pointerId === null) return;
    const dx = e.clientX - downX;
    const dy = e.clientY - downY;
    if (!moved && Math.hypot(dx, dy) > 4) {
      moved = true;
      // held only once it's a drag: holding from the press sent a plain click to the wrapper, not her
      // button, so clicking Cassie with a mouse did nothing
      try { mascot.setPointerCapture(pointerId); } catch (_) {}
      mascotDragging = true;
      mascot.classList.add('dragging');
      clearEmote();
      lastMoveT = performance.now(); lastMoveX = e.clientX; lastMoveY = e.clientY; dragSpeed = 0; angryDrag = false;
    }
    if (moved) {
      placeMascot(startLeft + dx, startTop + dy);
      const now = performance.now();
      const dt = now - lastMoveT;
      const jump = Math.hypot(e.clientX - lastMoveX, e.clientY - lastMoveY);
      if (dt > 0) dragSpeed = dragSpeed * 0.6 + (jump / dt) * 0.4; // smoothed px/ms
      lastMoveT = now; lastMoveX = e.clientX; lastMoveY = e.clientY;
      // being dragged → dizzy; dragged fast (high speed OR a big single jump) → angry
      if (dragSpeed > FAST_DRAG || jump > 55) angryDrag = true;
      set3D(angryDrag ? 'angry' : 'dizzy');
    }
  };
  const onUp = () => {
    if (pointerId === null) return;
    try { mascot.releasePointerCapture(pointerId); } catch (_) {}
    pointerId = null;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    if (moved) {
      mascotDragging = false;
      mascotUserMoved = true;
      mascot.classList.remove('dragging');
      chatterSay(angryDrag ? 'Hey! Careful!' : 'Wheee… so dizzy', 1800);
      setTimeout(() => { if (!mascotDragging && !mascotAsleep) set3D('neutral'); }, 1400);
      resetIdle();
    }
  };
  mascot.addEventListener('pointerdown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (mascotAsleep) return; // don't drag a sleeping bot; a tap wakes her
    pointerId = e.pointerId;
    downX = e.clientX; downY = e.clientY; moved = false;
    const r = mascot.getBoundingClientRect();
    startLeft = r.left; startTop = r.top;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  // tap Cassie → wake if asleep, else a cheerful little hello (and reset idle)
  mascotBtn.addEventListener('click', () => {
    if (moved) { moved = false; return; } // a drag, not a tap
    if (mascotPoke()) return; // was asleep → just woke her
    set3D('encouraging');
    openTalk(); // (v249: her own chat box, a personal check-in; her hello is its first message)
    emotionHoldUntil = Date.now() + 2600;
    setTimeout(() => { if (!mascotDragging && !mascotAsleep && !mascot.classList.contains('thinking')) set3D('neutral'); }, 2600);
  });

  // while the student types → thinking, with a friendly cloud bubble
  const TYPING_MSGS = ['typing…', 'take your time', "I'm listening", 'no rush!', 'go on…'];
  let typingRevertTimer = null, lastTypeSay = 0;
  if (promptInput) {
    promptInput.addEventListener('input', () => {
      resetIdle();                 // typing is activity (also wakes if asleep)
      set3D('thinking');
      const now = Date.now();
      if (now - lastTypeSay > 3500 && promptInput.value.trim().length >= 1) {
        if (chatterSay(TYPING_MSGS[Math.floor(Math.random() * TYPING_MSGS.length)], 2400)) lastTypeSay = now;
      }
      clearTimeout(typingRevertTimer);
      typingRevertTimer = setTimeout(() => {
        // after they stop typing, settle back (unless a request is running)
        if (!mascotAsleep && !mascotDragging && !mascot.classList.contains('thinking')) set3D('neutral');
      }, 2600);
    });
  }

  // dock Cassie at her resting spot (above Hint/Quiz, by the answers)
  const dock = () => { if (!mascotDragging && !mascotUserMoved) restMascot(); keepMascotClear(); };
  requestAnimationFrame(dock);
  setTimeout(dock, 300); // re-dock once layout/fonts settle
  window.addEventListener('resize', () => {
    if (mascotUserMoved) { const r = mascot.getBoundingClientRect(); placeMascot(r.left, r.top); }
    else restMascot();
    requestAnimationFrame(keepMascotClear);
  });
  // (v311) scrolling the chat brings new buttons under her (a drawing's Real photo, Draw again): once the scroll settles, she moves clear
  let scrollRest = 0;
  document.addEventListener('scroll', (e) => { if (!chatLog || !(e.target === document || (e.target.contains && e.target.contains(chatLog)))) return; clearTimeout(scrollRest); scrollRest = setTimeout(() => requestAnimationFrame(keepMascotClear), 180); }, { capture: true, passive: true });
  // the Hint/Quiz row or the chat box changing (a row shown or hidden, the box growing, a file
  // attached, the phone tab bar showing) moves her floor: re-dock, so she never sits on a button
  if (window.ResizeObserver) {
    const redock = new ResizeObserver(() => {
      if (mascotDragging) return;
      if (mascotUserMoved) { const r = mascot.getBoundingClientRect(); placeMascot(r.left, r.top); } else restMascot();
      requestAnimationFrame(keepMascotClear);
    });
    ['quick-actions', 'composer', 'attach-preview', 'tabbar'].forEach((id) => { const el = document.getElementById(id); if (el) redock.observe(el); });
  }
  set3D('neutral');
  scheduleEmote();  // occasional happy blip while idle
  scheduleAntic();  // occasional walk / play / peek-a-boo
  resetIdle();      // start the 5-minute idle → sleep countdown
  setTimeout(() => {
    if (mascotAsleep || mascotDragging || mascot.classList.contains('thinking') || mascot.classList.contains('happy')) return; // already busy with a question
    set3D('encouraging');
    botMood('greeting'); // Cursor Cassie waves hello
    if (!helloChat()) { mascotSay('Hi, I’m Cassie!', 2600); lastChatAt = Date.now(); }
    setTimeout(() => { if (!mascotAsleep && !mascotDragging && !mascot.classList.contains('thinking')) set3D('neutral'); }, 2400);
  }, 1400);
}

function resumeFollowing() {
  clearTimeout(detourTimer);
  cursorEl.classList.remove('detour');
  following = true;
  followMouseNow();
}

function detourToElement(el, { click = false, resumeAfter = 800 } = {}) {
  if (!el) return;
  following = false;
  cursorEl.classList.add('detour');
  const r = el.getBoundingClientRect();
  moveCursorTo(r.left + Math.min(20, r.width * 0.5), r.top + Math.min(12, r.height * 0.4), { click });
  clearTimeout(detourTimer);
  detourTimer = setTimeout(resumeFollowing, resumeAfter);
}

/* ---------- chat rendering ---------- */
function scrollToBottom() {
  chatLog.scrollTop = chatLog.scrollHeight;
  requestAnimationFrame(keepMascotClear);
}
// Offline: a calm note at the top that says what still works (it goes away when the internet is back)
const offlineNote = document.getElementById('offline-note');
// (v347) the whole note for a few seconds, then a small "You're offline" pill that keeps out of the way (a tap opens it
// again); back online, a short note says so, and that any questions that waited are being sent now
let offMini = 0;
function showOnline() {
  if (!offlineNote) return;
  const off = navigator.onLine === false, was = !offlineNote.hidden && !offlineNote.classList.contains('back');
  clearTimeout(offMini);
  if (off) { offlineNote.hidden = false; offlineNote.classList.remove('mini', 'back'); offlineNote.querySelector('b').textContent = 'You’re offline.'; offMini = setTimeout(() => offlineNote.classList.add('mini'), 5000); return; }
  if (!was) { offlineNote.hidden = true; return; }
  const waiting = (state.offlineQueue || []).filter((q) => q.chatId === state.currentId).length; // (this chat's: sent now)
  offlineNote.classList.remove('mini'); offlineNote.classList.add('back');
  offlineNote.querySelector('b').textContent = waiting ? `You’re back online. Sending ${waiting === 1 ? 'the question that waited' : `${waiting} questions that waited`}.` : 'You’re back online.';
  offMini = setTimeout(() => { offlineNote.hidden = true; offlineNote.classList.remove('back'); }, 3500);
}
if (offlineNote) offlineNote.addEventListener('click', () => { if (offlineNote.classList.contains('mini')) { offlineNote.classList.remove('mini'); clearTimeout(offMini); offMini = setTimeout(() => offlineNote.classList.add('mini'), 6000); } });
window.addEventListener('online', showOnline);
window.addEventListener('offline', showOnline);
showOnline();
// While you're at the latest message, stay there when something is added under it a moment later
// (the Listen row, the follow-up chips). Scroll up to read, and the chat stays where you are.
let chatPinned = true;
chatLog.addEventListener('scroll', () => { chatPinned = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 80; }, { passive: true });
let mascotScrollT = 0;
chatLog.addEventListener('scroll', () => { clearTimeout(mascotScrollT); mascotScrollT = setTimeout(keepMascotClear, 160); }, { passive: true }); // (v253: after a scroll, never on a button)
new MutationObserver(() => { if (chatPinned && chatLog.scrollHeight > chatLog.clientHeight) chatLog.scrollTop = chatLog.scrollHeight; }).observe(chatLog, { childList: true, subtree: true });

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML.replace(/"/g, '&quot;'); // safe inside attribute values too
}

// Escape first, then apply inline markdown (`code`, **bold**, *italic*).
// Inline code is protected so its contents aren't re-formatted.
// Render simple math nicely: real superscripts/subscripts and stacked
// fractions. Runs on already-escaped HTML (code is protected separately).
function prettifyMath(html) {
  html = html.replace(/\^\(([^()]{1,40})\)/g, '<sup>$1</sup>');   // ^(a+b)
  html = html.replace(/\^(-?\d+|[A-Za-z])/g, '<sup>$1</sup>');     // ^2, ^n
  html = html.replace(/_\(([^()]{1,40})\)/g, '<sub>$1</sub>');    // _(i)
  html = html.replace(/_(\d+)/g, '<sub>$1</sub>');                // _1  (CO_2)
  // (A)/(B) with no nested parens -> a stacked fraction.
  html = html.replace(/\(([^()]{1,40})\)\s*\/\s*\(([^()]{1,40})\)/g,
    '<span class="frac"><span class="frac-n">$1</span><span class="frac-d">$2</span></span>');
  return html;
}

function inlineFormat(text) {
  let html = escapeHtml(text);
  const codes = [], escaped = [], links = [];
  html = html.replace(/`([^`]+)`/g, (m, c) => `\u0000${codes.push(c) - 1}\u0000`);
  // Honor backslash-escaped markdown punctuation (\*, \_, \#, …): keep the
  // literal char and hide it from the formatters below.
  html = html.replace(/\\([\\*_`#|~[\]()>.\-])/g, (m, ch) => `\u0001${escaped.push(ch) - 1}\u0001`);
  // Markdown links [label](https://…) — protected so math/bold don't touch them.
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, url) => `\u0002${links.push({ label, url }) - 1}\u0002`);
  html = html
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  html = prettifyMath(html);
  html = html.replace(/\u0002(\d+)\u0002/g, (m, i) => {
    const { label, url } = links[+i];
    // quotes can't end the address early (the text is already HTML-escaped, but quotes aren't)
    return `<a href="${url.replace(/"/g, '%22').replace(/'/g, '%27')}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  html = html.replace(/\u0001(\d+)\u0001/g, (m, i) => escaped[+i]);
  html = html.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${codes[+i]}</code>`);
  return html;
}

// Turn LaTeX-style math that models sometimes emit (we don't render LaTeX)
// into readable plain text. Only touches text that actually looks like
// LaTeX, so ordinary prose (e.g. "R&D", "$3") is left untouched.
const LATEX_SYMBOLS = {
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', neq: '≠', ne: '≠',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', approx: '≈', equiv: '≡', propto: '∝', infty: '∞',
  sum: 'Σ', prod: '∏', int: '∫', partial: '∂', nabla: '∇', cdots: '…', ldots: '…', dots: '…', vdots: '⋮',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', rightarrow: '→', leftarrow: '←', to: '→', mapsto: '↦',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η',
  theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', rho: 'ρ', sigma: 'σ',
  tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩',
  emptyset: '∅', forall: '∀', exists: '∃', land: '∧', lor: '∨', neg: '¬', angle: '∠', deg: '°',
  prime: '′', bullet: '•', circ: '∘', ast: '*', star: '*',
};
function deLatex(text) {
  if (!/\\(frac|dfrac|tfrac|sqrt|begin|end|left|right|displaystyle|text|mathrm|mathbf|operatorname|[a-zA-Z]+)|\\\[|\\\]|\\\(|\\\)|\^\{|_\{/.test(text)) {
    return text;
  }
  let t = text;
  t = t.replace(/\\\\?\s*\[\s*[0-9]+\s*(pt|ex|em|mu)\s*\]/g, '\n'); // row spacing like \\[8pt]
  t = t.replace(/\\\[|\\\]|\\\(|\\\)|\$\$/g, ' ');                 // math delimiters
  t = t.replace(/\\\\\s*/g, '\n');                                // \\ row breaks
  t = t.replace(/\\(begin|end)\{[^}]*\}/g, '');                   // environments
  t = t.replace(/\\left|\\right/g, '');
  t = t.replace(/\\(displaystyle|textstyle|scriptstyle|limits|nonumber|quad|qquad|,|;|:|!)/g, ' ');
  t = t.replace(/\\(text|mathrm|mathbf|mathit|mathsf|mathcal|mathbb|operatorname)\s*\{([^{}]*)\}/g, '$2');
  for (let i = 0; i < 5; i++) {
    t = t.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
    t = t.replace(/\\[dt]?frac\s*([0-9A-Za-z])\s*([0-9A-Za-z])/g, '($1)/($2)');
    t = t.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)');
    t = t.replace(/\^\{([^{}]*)\}/g, '^($1)');
    t = t.replace(/_\{([^{}]*)\}/g, '_($1)');
  }
  t = t.replace(/\\([a-zA-Z]+)/g, (m, w) => (Object.prototype.hasOwnProperty.call(LATEX_SYMBOLS, w) ? LATEX_SYMBOLS[w] : w));
  t = t.replace(/\\([%&#_${}])/g, '$1'); // escaped specials
  t = t.replace(/&/g, ' ');              // alignment tabs
  t = t.replace(/[{}]/g, '');            // leftover grouping braces
  t = t.replace(/^[ \t]*\[[ \t]+/gm, '').replace(/[ \t]+\][ \t]*$/gm, ''); // strip [ … ] display wrap
  t = t.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n');
  return t;
}

// --- markdown block helpers ---
function isTableSeparator(line) {
  return line.includes('-') && /^\s*\|?[\s:|-]*-[\s:|-]*\|?\s*$/.test(line);
}
function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

// Turn a block of prose (no ```fences```) into clean HTML: real tables,
// bold "headings" (we deliberately don't render big #/##/### headings —
// they become bold labels), italics, bullet/numbered lists, and rules.
// A quiz's choices, each on its own line: "A. x B. y C. z D. w" on one line is split up (only when A to D, or
// A to C, come in order with the same case, so a normal sentence is left alone), and lines that are a run of
// choices are kept apart instead of joined into one paragraph.
const CHOICE = /^\s*(?:\*\*)?([A-Da-d])[.)](?:\*\*)?\s+(.*)$/;
function splitChoices(lines) {
  const out = [];
  lines.forEach((line) => {
    for (const set of ['ABCD', 'abcd']) {
      const re = new RegExp(`^(.*?)(?:^|\\s)(\\*\\*)?${set[0]}[.)](\\*\\*)?\\s+(.+?)\\s+(?:\\*\\*)?${set[1]}[.)](?:\\*\\*)?\\s+(.+?)\\s+(?:\\*\\*)?${set[2]}[.)](?:\\*\\*)?\\s+(.+?)(?:\\s+(?:\\*\\*)?${set[3]}[.)](?:\\*\\*)?\\s+(.+?))?\\s*$`);
      const m = line.match(re);
      if (m && (m[7] !== undefined || !m[1].trim())) {
        if (m[1].trim()) out.push(m[1].trimEnd());
        [m[4], m[5], m[6], m[7]].forEach((c, k) => { if (c !== undefined) out.push(`${set[k]}. ${c}`); });
        return;
      }
    }
    out.push(line);
  });
  return out;
}
function choiceLines(lines) {
  const marks = new Set();
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i].match(CHOICE);
    if (!a || !/^[Aa]$/.test(a[1])) continue;
    const run = [i]; let want = a[1] === 'A' ? 'B' : 'b';
    for (let j = i + 1; j < lines.length && run.length < 4; j++) {
      if (!lines[j].trim()) continue;
      const m = lines[j].match(CHOICE);
      if (!m || m[1] !== want) break;
      run.push(j); want = String.fromCharCode(want.charCodeAt(0) + 1);
    }
    if (run.length >= 3) run.forEach((k) => marks.add(k));
  }
  return marks;
}
function renderProse(container, text) {
  const lines = splitChoices(String(text).replace(/\r/g, '').split('\n'));
  const choices = choiceLines(lines);
  let i = 0;
  let listEl = null, listType = null;
  const flushList = () => { if (listEl) container.appendChild(listEl); listEl = null; listType = null; };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { flushList(); i++; continue; }

    // Table: a row of cells followed by a |---|---| separator line.
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      flushList();
      const header = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      const table = document.createElement('table');
      table.className = 'md-table';
      const thead = document.createElement('thead');
      const htr = document.createElement('tr');
      header.forEach((h) => { const th = document.createElement('th'); th.innerHTML = inlineFormat(h); htr.appendChild(th); });
      thead.appendChild(htr);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      rows.forEach((r) => {
        const tr = document.createElement('tr');
        for (let c = 0; c < header.length; c++) {
          const td = document.createElement('td');
          td.innerHTML = inlineFormat(r[c] || '');
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      container.appendChild(wrap);
      continue;
    }

    // A quiz choice: its own line, the letter in bold
    if (choices.has(i)) {
      flushList();
      const m = line.match(CHOICE), p = document.createElement('p');
      p.className = 'md-choice';
      p.innerHTML = `<strong>${m[1]}.</strong> ` + inlineFormat(m[2]);
      container.appendChild(p);
      i++; continue;
    }

    // Horizontal rule (---, ***, ___): render as a clean thin line.
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { flushList(); container.appendChild(document.createElement('hr')); i++; continue; }

    // Markdown heading -> bold label (no oversized headings).
    const h = trimmed.match(/^#{1,6}\s+(.*)$/);
    if (h) {
      flushList();
      const p = document.createElement('p');
      p.className = 'md-label';
      p.innerHTML = '<strong>' + inlineFormat(h[1].replace(/#+\s*$/, '').trim()) + '</strong>';
      container.appendChild(p);
      i++; continue;
    }

    // Bullet list.
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      if (listType !== 'ul') { flushList(); listEl = document.createElement('ul'); listType = 'ul'; }
      const li = document.createElement('li');
      li.innerHTML = inlineFormat(bullet[1]);
      listEl.appendChild(li);
      i++; continue;
    }

    // Numbered list.
    const num = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (num) {
      if (listType !== 'ol') { flushList(); listEl = document.createElement('ol'); listType = 'ol'; }
      const li = document.createElement('li');
      li.innerHTML = inlineFormat(num[1]);
      listEl.appendChild(li);
      i++; continue;
    }

    // Paragraph: join wrapped lines until a blank line or a block start.
    flushList();
    const buf = [trimmed];
    i++;
    while (i < lines.length) {
      const nl = lines[i], nt = nl.trim();
      if (!nt) break;
      if (/^#{1,6}\s+/.test(nt)) break;
      if (/^\s*[-*+]\s+/.test(nl) || /^\s*\d+[.)]\s+/.test(nl)) break;
      if (/^\s*([-*_])\1{2,}\s*$/.test(nl)) break;
      if (nl.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
      if (choices.has(i)) break;
      buf.push(nt);
      i++;
    }
    const p = document.createElement('p');
    p.innerHTML = inlineFormat(buf.join(' '));
    container.appendChild(p);
  }
  flushList();
}

// Cassie's words never show an em or en dash (they read as clutter to young readers): ranges get
// a hyphen, a dash that starts a line becomes a list dash, and every other one becomes a comma.
function noDashes(text) {
  return String(text)
    .replace(/(\d)\s*[–—]\s*(?=\d)/g, '$1-')
    .replace(/^([ \t]*)[—–][ \t]*/gm, '$1- ')
    .replace(/[ \t]*[—–][ \t]*(?=[.,!?;:)\]]|$)/gm, '')
    .replace(/([A-Za-zÀ-ÿ])–(?=[A-Za-zÀ-ÿ])/g, '$1-')
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/,\s*,/g, ',');
}
window.noDashes = noDashes;
// Cassie's answer to one question, ready to show (no dashes)
const askShown = (q) => askCassie([{ role: 'user', content: q }]).then(noDashes);

// Render text into `container`, turning ```fenced``` blocks into <pre><code>
// and everything else into clean formatted HTML.
function renderFormatted(container, text) {
  container.innerHTML = '';
  const segments = String(text).split('```'); // even = prose, odd = code block
  segments.forEach((seg, i) => {
    if (i % 2 === 1) {
      let body = seg;
      const nl = seg.indexOf('\n');
      let lang = '';
      if (nl !== -1) {
        const first = seg.slice(0, nl).trim();
        if (/^[a-zA-Z0-9+#.\-]{0,15}$/.test(first)) { lang = first.toLowerCase(); body = seg.slice(nl + 1); }
      }
      // Cassie's board: render the drawing instead of showing JSON as code — whatever
      // the block was tagged, and even if the JSON is a little off.
      if (lang === 'cassie-draw') { liveDrawInto(container, body); return; } // (v251: a live drawing)
      const B = window.CassieBoard;
      if (B && (lang === 'cassie-board' || (B.looksLikeBoard && B.looksLikeBoard(lang, body)))) {
        const spec = B.parseSpec ? B.parseSpec(body) : null;
        if (spec) { try { B.renderInto(container, spec); return; } catch (e) { /* fall through to the equation */ } }
        const eq = B.findEquation && B.findEquation(body.replace(/"fn"\s*:\s*"([^"]+)"/, 'y = $1'));
        if (eq) { try { B.renderInto(container, B.graphSpec(eq)); } catch (e) { /* skip */ } }
        return;
      }
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = body.replace(/\n$/, '');
      pre.appendChild(code);
      container.appendChild(pre);
    } else if (seg.trim()) {
      renderProse(container, deLatex(noDashes(seg)));
    }
  });
}

function renderMessage(role, text) {
  const bubble = document.createElement('div');
  bubble.className = `bubble bubble-${role}`;
  renderFormatted(bubble, text);
  chatLog.appendChild(bubble);
  if (role === 'assistant') mathSteps(bubble); // (once in the chat: it reads the question just above it)
  scrollToBottom();
  return bubble;
}
/* (v356) a solved math problem as steps: each numbered step with its "why" under it, the answer in a green box with
   its check, then Try a similar one, Check my answer and (for a word problem) Open in Word problem lab */
function mathSteps(bubble) {
  const ol = bubble.querySelector('ol'); if (!ol || bubble.classList.contains('ms')) return;
  const ans = [...bubble.querySelectorAll('p')].find((p) => /^\s*Answer\s*:/i.test(p.textContent) && (ol.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING));
  if (!ans || ol.children.length < 2) return;
  bubble.classList.add('ms');
  [...ol.children].forEach((li, i) => {
    const html = li.innerHTML, k = html.search(/\s*\bWhy:\s*/i);
    const work = k >= 0 ? html.slice(0, k) : html, why = k >= 0 ? html.slice(k).replace(/^\s*\bWhy:\s*/i, '').replace(/^([^a-z]*?)([a-z])/, (m, a, c) => a + c.toUpperCase()) : '';
    li.innerHTML = `<span class="ms-n" aria-hidden="true">${i + 1}</span><span class="ms-body"><span class="ms-work">${work}</span>${why ? `<span class="ms-why">${why}</span>` : ''}</span>`;
  });
  const box = document.createElement('div'); box.className = 'ms-ans';
  ans.before(box); box.appendChild(ans);
  const chk = box.nextElementSibling; if (chk && /^\s*Check\s*:/i.test(chk.textContent)) box.appendChild(chk);
  const q = (() => { let n = bubble.previousElementSibling; while (n && !n.classList.contains('bubble-user')) n = n.previousElementSibling; return n ? n.textContent : ''; })();
  const wordy = q.split(/\s+/).length >= 9 && /\d/.test(q) && /[a-z]{4,}/i.test(q);
  const acts = document.createElement('div'); acts.className = 'ms-acts';
  acts.innerHTML = `<button type="button" class="ms-btn ms-main" data-ms="similar">Try a similar one</button><button type="button" class="ms-btn" data-ms="check">Check my answer</button>${wordy ? '<button type="button" class="ms-btn" data-ms="lab">Open in Word problem lab</button>' : ''}`;
  box.after(acts);
  acts.addEventListener('click', (e) => {
    const b = e.target.closest('[data-ms]'); if (!b) return;
    if (b.dataset.ms === 'similar') handleSend('Give me one similar problem to practise, with different numbers. Don’t solve it: wait for my answer, then check it step by step.', { noDraw: true });
    else if (b.dataset.ms === 'check') { promptInput.value = 'My answer is '; promptInput.dispatchEvent(new Event('input')); promptInput.focus(); }
    else if (b.dataset.ms === 'lab' && typeof openLabs === 'function') openLabs('wordprob');
  });
}

/* A student who says they want to hurt or kill themselves gets care before anything else
   (care.js): warm words, the verified crisis lines as buttons to call, and Cassie keeps listening.
   The dashboard counts it with nothing else: no words, no id. */
function countCare() {
  if (!SERVER) return;
  try { fetch(SERVER + '/care', { method: 'POST', keepalive: true }).catch(() => {}); } catch (e) { /* best effort */ }
}
if (window.CassieCare) window.CassieCare.count = countCare; // (Labs and the 3D views count it too)
function renderCare(lang, aiWords) {
  const bubble = document.createElement('div');
  bubble.className = 'bubble bubble-assistant bubble-care';
  bubble.appendChild(window.CassieCare.card(lang, aiWords));
  chatLog.appendChild(bubble);
  scrollToBottom();
  return bubble;
}
function giveCare(lang, aiWords) {
  state.messages.push({ role: 'assistant', content: window.CassieCare.reply(lang, aiWords), care: { lang, ...(aiWords ? { aiWords } : {}) } });
  touchChat();
  save();
  setCursorMode('idle');
  countCare();
  return renderCare(lang, aiWords);
}

// (v318) an answer belongs to the chat it was asked in. If the student opens another page or chat while Cassie is
// still working, her answer is saved to that chat (it is there when they go back) and never lands on the page on screen
function replyHome(typing) {
  const msgs = state.messages, id = state.currentId;
  return {
    here: () => state.messages === msgs && (!sideWide.matches || deskInChat() || !chatLog.querySelector('.home-desk')), // (still this chat, on the chat page)
    away(msg) {
      if (msg) msgs.push(msg);
      const c = (state.chats || []).find((x) => x.id === id); if (c) c.updatedAt = Date.now();
      save();
      if (state.messages === msgs && (!sideWide.matches || deskInChat())) renderHistory(); // (back in that chat already: show it)
    },
  };
}
// (v318) Cassie is still answering in the chat on screen (a picture, a drawing, an answer): Send and Enter wait
function cassieWorkingHere() { return !!chatLog.querySelector('.typing-dots') && (sendBtn.disabled || sendBtn.classList.contains('is-busy')); }
function renderTyping() {
  const bubble = document.createElement('div');
  bubble.className = 'bubble bubble-assistant';
  // (v288) a skeleton of her answer (three grey lines), shown only if it takes over a second (style.css)
  bubble.innerHTML = '<span class="typing-dots" role="status" aria-label="Cassie is writing"><span></span><span></span><span></span></span>';
  chatLog.appendChild(bubble);
  scrollToBottom();
  return bubble;
}

// Example prompts shown on the empty home screen. `send: true` asks it
// straight away; otherwise it fills the box so the student can paste/edit.
const HOME_EXAMPLES = [
  { label: 'Explain a topic', ia: 'bulb', icon: '<path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.1.9 1.8V16h5.4v-.4c0-.7.3-1.3.9-1.8A6 6 0 0 0 12 3z"/><path d="M9.5 19h5M10.5 21.5h3"/>', text: 'Explain this topic simply: ', send: false, hint: 'e.g. photosynthesis' },
  { label: 'Quiz me', ia: 'pencil', icon: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>', text: 'Quiz me on: ', send: false, hint: 'e.g. the water cycle' },
  { label: 'Solve step by step', ia: 'list', icon: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>', text: 'Solve this step by step: ', send: false, hint: 'e.g. 3x + 7 = 22' },
  { label: 'Make study notes', ia: 'doc', icon: '<path d="M6 3h8l5 5v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5"/><path d="M8.5 13h7M8.5 16.5h7"/>', text: 'Summarize this into clean study notes:\n\n', send: false },
  { label: 'Research a topic', ia: 'cap', icon: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/><path d="M22 9v5"/>', text: 'Research this topic with real sources: ', send: false, hint: 'e.g. effects of social media on students' },
  { label: 'Explore in 3D (in Learn)', ia: 'cube', icon: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M4 7.5l8 4.5 8-4.5"/><path d="M12 12v9"/>', run: () => openLabs(null, { subject: '3d' }) },
  { label: 'Learn: try a simulation', ia: 'flask', icon: '<path d="M9 3h6M10 3v6.2L4.8 18.4A1.8 1.8 0 0 0 6.4 21h11.2a1.8 1.8 0 0 0 1.6-2.6L14 9.2V3M7.5 14h9"/>', run: () => openLabs() },
  { label: 'Study together (study room)', ia: 'people', icon: '<circle cx="8.5" cy="8.5" r="3"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M3 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5M14.5 14.3c3 .1 5.5 1.8 5.5 4.7"/>', run: () => openRoomChooser() },
  { label: 'Flashcards', ia: 'cards', icon: '<path d="M6 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM8 8V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2"/>', run: () => {
    // (v304: the phone app's own Cards page, as the old side button did; a guest is reminded to sign in)
    if (document.documentElement.classList.contains('native') && window.CassieNative) window.CassieNative.go('cards');
    else if (window.CassieCards) window.CassieCards.open();
    guestNudge('Sign in so your flashcard decks and review are saved and follow you to every device.');
  } },
  { label: 'Podcast my notes', ia: 'headphones', icon: '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/>', run: () => openPodcastSources() },
  { label: 'Teach Cassie out loud', ia: 'bars', icon: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>', run: () => openVoice('teach') },
];

/* ---------- Study tools in the sidebar ----------
   Every tool (Flashcards and the rest) lives in the left sidebar, so it is one tap away at any time,
   mid-chat too. Computers: a slim rail of icons, or the full sidebar (the round chevron switches, and
   the choice is kept). Phones: the same list at the top of the slide-out menu. */
const SIDE_KEY = 'cassie.sideOpen';
// (the full sidebar keeps its list of chats up to date as they change)
function sideListSoon() {
  if (!sideReady || !sideWide.matches || !document.body.classList.contains('side-open')) return;
  clearTimeout(sideListSoon.t); sideListSoon.t = setTimeout(renderChatList, 150);
}
const sideWide = matchMedia('(min-width: 761px)');
const sideTools = document.getElementById('side-tools');
const sideSearch = document.getElementById('side-search');
const sideToggle = document.getElementById('side-toggle');
const sideTip = document.getElementById('side-tip');
const toolBtns = [];
function runTool(ex) {
  hideSideTip();
  deskCloseOthers(/flashcards/i.test(ex.label) ? 'cards' : /labs/i.test(ex.label) ? 'labs' : '');
  if (!sideWide.matches) closeSidebar();
  if (ex.run) { ex.run(); return; }
  // (v223) the ask box lives in the chat: from Home, Lessons or any other page, go there first, or the words land in a hidden box
  if (document.body.classList.contains('desk-on') && deskPage !== 'chat') deskGo('chat');
  else if (onPhoneHome() && !document.documentElement.classList.contains('tab-chat')) window.CassieNative.go('chat');
  if (ex.send) handleSend(ex.text);
  else { // (a starter waits for the student's own topic: the words go in the box, the cursor at the end, nothing is sent)
    promptInput.value = ex.text; autoGrow(); promptInput.focus();
    promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length);
    if (ex.hint) promptInput.placeholder = ex.hint; // (shows again if they clear the box)
  }
}
// what the box sends: "Quiz me on: <topic>" (the Quiz me starter) starts a real quiz; the starters' words alone send nothing
const STARTER_WORDS = /^(Quiz me on|Explain this topic simply|Solve this step by step|Research this topic with real sources|Summarize this into clean study notes):\s*$/i;
function sendBox() {
  const text = promptInput.value;
  if (cassieWorkingHere()) { // (what was typed stays in the box, to send once she is done)
    const t = [...chatLog.querySelectorAll('.typing-dots')].pop(); if (t) setTypingStatus(t.closest('.bubble') || t, 'Still working on this one. Send yours when I finish.');
    return;
  }
  if (STARTER_WORDS.test(text.trim()) && !attachments.length) { promptInput.focus(); return; } // (the topic isn't typed yet)
  const q = text.trim().match(/^Quiz me on:\s*(.+)$/is);
  if (q && !quizMode && !attachments.length) { promptInput.value = ''; autoGrow(); startQuizOn(q[1].trim()); return; }
  handleSend(text);
}
HOME_EXAMPLES.forEach((ex) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'side-tool'; b.dataset.tip = ex.label;
  b.innerHTML = `<svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-ia="${ex.ia}">${ex.icon}</svg><span></span>`;
  b.querySelector('span').textContent = ex.label;
  b.addEventListener('click', () => runTool(ex));
  sideTools.appendChild(b);
  toolBtns.push([b, ex]);
});
// the tool that's open now gets the bar on its left
const TOOL_OPEN = {
  Flashcards: () => !!document.querySelector('.fc:not([hidden])'),
  'Learn: try a simulation': () => document.documentElement.classList.contains('labs-open'),
  'Explore in 3D (in Learn)': () => document.documentElement.classList.contains('x3d-open'),
  'Teach Cassie out loud': () => !!document.querySelector('.vc:not([hidden])'),
};
function markOpenTools() {
  toolBtns.forEach(([b, ex]) => {
    const on = !!(TOOL_OPEN[ex.label] && TOOL_OPEN[ex.label]());
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
}
let markQueued = false;
const markSoon = () => { if (markQueued) return; markQueued = true; requestAnimationFrame(() => { markQueued = false; markOpenTools(); }); };
new MutationObserver(markSoon).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(markSoon).observe(document.body, { childList: true, attributes: true, subtree: true, attributeFilter: ['hidden'] });
// the rail or the full sidebar (computers)
function setSideOpen(open, keep = true) {
  document.body.classList.toggle('side-open', open);
  sideToggle.setAttribute('aria-expanded', String(open));
  sideToggle.setAttribute('aria-label', open ? 'Make the sidebar small' : 'Show the full sidebar');
  sideToggle.title = open ? 'Make it small' : 'Show the full sidebar';
  if (keep) { try { localStorage.setItem(SIDE_KEY, open ? 'open' : 'rail'); } catch (e) { /* no storage: this visit only */ } }
  hideSideTip();
  if (open) renderChatList();
  setTimeout(() => { keepMascotClear(); }, 300);
}
let sideOpenSaved = false;
try { sideOpenSaved = localStorage.getItem(SIDE_KEY) !== 'rail'; } catch (e) { sideOpenSaved = true; } // (the full sidebar, unless made small)
// "Menu" folds the tool list away (folded at first, so New chat, the timer and Recents are near the
// top); the choice is kept. The rail on a computer always shows every tool.
const TOOLS_KEY = 'cassie.toolsOpen';
const sideMenuBtn = document.getElementById('side-menu-toggle');
let toolsOpen = false, searchOpened = false;
try { toolsOpen = localStorage.getItem(TOOLS_KEY) === 'open'; } catch (e) { /* ignore */ }
function setToolsOpen(open, keep = true) {
  toolsOpen = open;
  document.getElementById('sidebar').classList.toggle('tools-folded', !open);
  sideMenuBtn.setAttribute('aria-expanded', String(open));
  sideMenuBtn.setAttribute('aria-label', open ? 'Menu: hide the study tools' : 'Menu: show the study tools');
  if (keep) { searchOpened = false; try { localStorage.setItem(TOOLS_KEY, open ? 'open' : 'folded'); } catch (e) { /* ignore */ } }
}
setToolsOpen(toolsOpen, false);
sideMenuBtn.addEventListener('click', () => setToolsOpen(!toolsOpen));
sideReady = true;
setSideOpen(sideOpenSaved, false);
sideToggle.addEventListener('click', () => setSideOpen(!document.body.classList.contains('side-open')));
document.getElementById('side-search-btn').addEventListener('click', () => { setSideOpen(true); sideSearch.focus(); });
// names in the rail: a tooltip beside the icon (hover or keyboard focus)
function showSideTip(el) {
  if (!sideWide.matches || document.body.classList.contains('side-open') || !el.dataset.tip) return;
  const r = el.getBoundingClientRect();
  sideTip.textContent = el.dataset.tip; sideTip.hidden = false;
  sideTip.style.left = (r.right + 10) + 'px';
  sideTip.style.top = (r.top + r.height / 2 - sideTip.offsetHeight / 2) + 'px';
}
function hideSideTip() { sideTip.hidden = true; }
document.getElementById('sidebar').addEventListener('pointerover', (e) => { const t = e.target.closest('[data-tip]'); if (t && e.pointerType !== 'touch') showSideTip(t); });
document.getElementById('sidebar').addEventListener('pointerout', (e) => { const t = e.target.closest('[data-tip]'); if (t && !t.contains(e.relatedTarget)) hideSideTip(); });
document.getElementById('sidebar').addEventListener('focusin', (e) => { const t = e.target.closest('[data-tip]'); if (t && t.matches(':focus-visible')) showSideTip(t); else hideSideTip(); });
document.getElementById('sidebar').addEventListener('focusout', hideSideTip);
document.getElementById('sidebar').addEventListener('scroll', hideSideTip, { passive: true });
// Search: the tools and the chats that match
function applySideSearch() {
  if (!sideReady) return;
  const q = sideSearch.value.trim().toLowerCase();
  // (typing opens a folded list for a moment; clearing the box folds it again)
  if (q && !toolsOpen) { setToolsOpen(true, false); searchOpened = true; } else if (!q && searchOpened) { searchOpened = false; setToolsOpen(false, false); }
  toolBtns.forEach(([b, ex]) => { b.hidden = !!q && !ex.label.toLowerCase().includes(q); });
  document.querySelectorAll('.side-nav .side-tool').forEach((b) => b.classList.toggle('search-out', !!q && !b.textContent.toLowerCase().includes(q))); // (the pages too)
  document.querySelectorAll('#chat-list .chat-item').forEach((it) => { it.hidden = !!q && !it.querySelector('.ci-title').textContent.toLowerCase().includes(q); });
}
sideSearch.addEventListener('input', applySideSearch);
sideSearch.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sideSearch.value) { e.stopPropagation(); sideSearch.value = ''; applySideSearch(); } });
// "Ideas to get started" on the home screen: shows where the tools live
function showTools() {
  if (sideWide.matches) setSideOpen(true); else openSidebar();
  sideSearch.value = ''; applySideSearch();
  setToolsOpen(true);
  sideTools.classList.remove('flash'); void sideTools.offsetWidth; sideTools.classList.add('flash');
  setTimeout(() => sideTools.classList.remove('flash'), 1600);
  sideTools.scrollIntoView({ block: 'nearest' });
}

/* ---------- Home: the hub (phones: the Home tab; computers: a new, empty chat) ----------
   New here: Cassie, a hello with your name, two big cards and Start studying. Back again: a hello,
   Today (cards due, today's lab, the focus timer, your streak), Continue (your last chats) and
   Quick actions (the study tools). */
const HUB_ICON = {
  ask: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H9l-5 4z"/><path d="M9 9h6M9 12h4"/></svg>',
  cards: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM8 8V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2"/></svg>',
  lab: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6M10 3v6.2L4.8 18.4A1.8 1.8 0 0 0 6.4 21h11.2a1.8 1.8 0 0 0 1.6-2.6L14 9.2V3M7.5 14h9"/></svg>',
  timer: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/></svg>',
  streak: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.2 1.2-3.6 2.4-4.8.3 1.6 1 2.6 2.1 3.1C11 9 11.2 6 12 3z"/></svg>',
  chat: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H9l-5 4z"/></svg>',
  go: '<svg class="hub-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>',
};
// Home's big boxes: every study feature, one tap away (each opens it the way its own button does)
const TODAY_LABS = ['pendulum', 'ph', 'fractions', 'punnett', 'projectile', 'waves', 'atom', 'function', 'refraction', 'balance', 'chance', 'magnets', 'build-cell', 'optics', 'units', 'ice-steam', 'vectors', 'colour', 'metals', 'interest'];
// Today's Lab comes from the student's own level (labLevel(); each lab's levels are in its own file)
const TODAY_BY_LEVEL = { // (each pick is one of that level's labs: docs/learn-levels.md)
  pre: ['trace-letters', 'count', 'shapes', 'trace-numbers'],
  elem: ['fractions', 'colour', 'magnets', 'units', 'ice-steam', 'solids', 'solar'],
  hs: TODAY_LABS.filter((id) => id !== 'fractions' && id !== 'units'),
  college: ['pendulum', 'projectile', 'function', 'balance', 'optics', 'vectors', 'interest'],
  grad: ['punnett', 'atom', 'ph', 'chance', 'fractions', 'solar', 'build-cell'],
};
const todayLab = () => { const list = TODAY_BY_LEVEL[labLevel()] || TODAY_LABS; return list[Math.floor(Date.now() / 864e5) % list.length]; };
// (names, subjects and about how long each takes, for the phone's Today's Lab card)
const LAB_INFO = { pendulum: ['Pendulum', 'Physics', 10], ph: ['pH mixer', 'Chemistry', 10], fractions: ['Fraction pies', 'Maths', 8], punnett: ['Punnett squares', 'Biology', 12], projectile: ['Launch lab', 'Physics', 10],
  waves: ['Wave string', 'Physics', 8], atom: ['Build an atom', 'Chemistry', 12], function: ['Function lab', 'Maths', 15], refraction: ['Bending light', 'Physics', 8], balance: ['Equation balancer', 'Chemistry', 12],
  chance: ['Chance machine', 'Maths', 8], magnets: ['Magnetic field', 'Physics', 10], 'build-cell': ['Build a cell', 'Biology', 15], 'photo-resp': ['Photosynthesis and respiration', 'Biology', 12], 'dna-protein': ['DNA to protein', 'Biology', 12], 'food-web': ['Food web and populations', 'Biology', 10], selection: ['Natural selection', 'Biology', 10], optics: ['Lenses and mirrors', 'Physics', 12], units: ['Unit converter', 'Maths', 5],
  'ice-steam': ['Ice to steam', 'Chemistry', 10], vectors: ['Vectors', 'Maths', 12], colour: ['Colour mixer', 'Physics', 8], friction: ['Push and pull', 'Physics', 8], seesaw: ['Seesaw and levers', 'Physics', 8], induction: ['Electromagnetic induction', 'Physics', 10], collisions: ['Collisions', 'Physics', 10], garden: ['Virtual garden', 'Biology', 8], enzyme: ['Enzyme reaction rates', 'Biology', 12], equilibrium: ['Le Chatelier and equilibrium', 'Chemistry', 12], titration: ['Titration', 'Chemistry', 12], daynight: ['Day and night', 'Earth and Space', 8], tectonics: ['Tectonic plates and earthquake waves', 'Earth and Space', 12], unitcircle: ['Unit circle and sine waves', 'Maths', 10], contours: ['Contour maps', 'Geography', 10], metals: ['Metals in water', 'Chemistry', 8], interest: ['Money grows', 'Maths', 10],
  solids: ['3D shapes', 'Maths', 8], rocket: ['Rocket workshop', 'Physics', 10], solar: ['Planets today', 'Space', 8], atlas: ['World atlas', 'Geography', 10],
  'trace-letters': ['Trace letters', 'For little ones', 5], 'trace-numbers': ['Trace numbers', 'For little ones', 5], count: ['Count with me', 'For little ones', 5], shapes: ['Shapes and colours', 'For little ones', 5] };
const LESSONS_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5z"/></svg>';
// Home's other tools (Lessons, the timer and Flashcards are in homeTop(); Learn and Games are in the tab bar and the sidebar)
const HUB_BOXES = [
  ['research', 'Research', 'Real papers for a thesis', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5.5 5.5M8 10.5h5M10.5 8v5"/></svg>'],
  ['quiz', 'Quiz me', 'A practice quiz on anything', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01"/></svg>'],
  ['room', 'Study room', 'Study with friends', '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8.5" cy="8.5" r="3"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M3 19c0-3 2.5-5 5.5-5s5.5 2 5.5 5M14.5 14.3c3 .1 5.5 1.8 5.5 4.7"/></svg>'],
  ['board', 'Board', 'Draw, sketch or graph', '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21l4-4 4 4M7 13l3-3 2.5 2.5L17 8"/></svg>'],
  ['talk', 'Talk', 'A voice chat with Cassie', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/></svg>'],
];
// what they came for (the first questions) goes first on Home: the boxes, then the Quick actions
const GOAL_TOOLS = {
  exam: ['quiz', 'cards', 'timer', 'Make study notes', 'Solve step by step'],
  read: ['research', 'Make study notes', 'Podcast my notes', 'cards'],
  homework: ['Solve step by step', 'Explain a topic', 'board', 'quiz'],
  learn: ['Explain a topic', 'research', 'talk', 'Explore in 3D'],
  labs: ['lab', 'games', 'today', 'Explore in 3D'],
};
function goalFirst(list, keyOf) {
  const goals = (state.helpWith || []).filter((g) => GOAL_TOOLS[g]);
  if (!goals.length) return list;
  const rank = (x) => { const k = keyOf(x); for (let i = 0; i < goals.length; i++) { const j = GOAL_TOOLS[goals[i]].findIndex((t) => k === t || k.startsWith(t)); if (j >= 0) return i * 10 + j; } return 1e3; };
  return list.map((x, i) => [x, rank(x), i]).sort((p, q) => p[1] - q[1] || p[2] - q[2]).map((x) => x[0]);
}
/* ---------- keep your work: one gentle card after a first real study moment (never blocking) ----------
   A quiz stopped, a flashcard round done, or a 3rd answered question: a signed-out student sees one small
   card to sign in with Google. Once, and once more a week later if they still haven't. */
function studyMoment(kind) {
  if (kind === 'answer') { state.answered = (state.answered || 0) + 1; if (state.answered < 3) return; }
  if (!accountsOn() || authToken()) return;
  const n = state.saveNudge || { n: 0, at: 0 };
  if (n.n >= 2 || (n.n === 1 && Date.now() - n.at < 7 * 864e5)) return;
  state.saveNudge = { n: n.n + 1, at: Date.now() }; save();
  showSaveNudge();
}
function showSaveNudge() {
  document.querySelector('.save-nudge')?.remove();
  const c = document.createElement('div');
  c.className = 'save-nudge'; c.setAttribute('role', 'status');
  c.innerHTML = '<p>Sign in with Google to keep your notes safe on your phone and the web.</p><button type="button" class="save-nudge-go">Sign in</button><button type="button" class="save-nudge-x" aria-label="Not now">×</button>';
  c.querySelector('.save-nudge-go').addEventListener('click', () => { c.remove(); openAuth(); });
  c.querySelector('.save-nudge-x').addEventListener('click', () => c.remove());
  document.body.appendChild(c);
}
document.addEventListener('cassie:studied', (e) => { botMood('proud', 3000); studyMoment((e.detail && e.detail.kind) || 'cards'); }); // (cards.js: a flashcard round is done)
// a press: pills, chips, Home's boxes and the tabs give a little (CSS), and on Android a 10 ms tap you can feel
const PRESS = '.fr-pick, .fr-seg button, .hub-q, .hub-box, .hub-card, .hub-w, .hub-more, .tab, .dk-chip, .home-example';
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest || !e.target.closest(PRESS) || !/Android/i.test(navigator.userAgent) || !navigator.vibrate) return;
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  try { navigator.vibrate(10); } catch (err) { /* no buzz, no matter */ }
}, true);
// Liquid Glass tap on icon buttons: pressed to 0.94 with a glass bloom from where it was touched, then a spring
// back on release (style.css: lg-on, lg-down, lg-up); Reduce Motion or Lite mode: only a brief tint (lg-tint)
const LG_TAP = '.tab, .icon-btn, .side-tool, .hub-bell, .hub-av, .top-me';
function lgPress(el, e) {
  const still = document.documentElement.classList.contains('lite') || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const cls = still ? 'lg-tint' : 'lg-down';
  if (!still) {
    const r = el.getBoundingClientRect();
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative'; // (the bloom sits inside it)
    el.style.setProperty('--x', Math.round(e.clientX - r.left) + 'px'); el.style.setProperty('--y', Math.round(e.clientY - r.top) + 'px');
    el.classList.add('lg-on'); el.classList.remove('lg-up');
  }
  el.classList.add(cls);
  const up = () => {
    window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true);
    el.classList.remove(cls);
    if (!still) { el.classList.add('lg-up'); setTimeout(() => el.classList.remove('lg-up'), 240); }
  };
  window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', up, true);
}
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest && e.target.closest(LG_TAP);
  if (el && e.button <= 0) lgPress(el, e);
}, true);
// every icon moves like the recording (docs/icon-motions.md; style.css ia-go and data-ia): the pointer over it (a
// mouse or a pen), a press or tap, or keyboard focus plays the move its icon makes in the recording (a bell swings
// with its clapper behind, a tick redraws, a chevron slides out and back in, menu lines turn into an x), or its own
// move in the same style; then it rests exactly as drawn. Only the parts that move in the recording move: the icon's
// lines are split into parts (ia-p1, ia-p2…) shown only while it moves. Its button never moves (the Liquid Glass
// press still scales it). Reduce Motion: none.
const IC_HOST = '.theme-switch, .tab, .chip, .set-back, .side-toggle, .side-menu-label, .cmic, .dk-btn, .dk-up, .hub-tlab-go, .home-ideas, .new-chat-btn, .pomo-edit, .csk-btn, .ht-go, .hub .hub-box, .hub-card, .hub-q, .side-tool, .side-nav button, .icon-btn, .top-search, .hub-bell, .set-link, .dk-chip, .dk-pill, .lp-row, .labs-card, .labs-feature';
// which move an icon makes, from what it draws (icons drawn with a data-ia say so themselves); anything else: its lines draw on
const IA_SIG = [['bell', 'M6 16V11a6 6 0 0 1 12 0v5'], ['ask', 'M9 9h6M9 12h4'], ['chat', 'M4 5.5A1.5 1.5 0 0 1 5.5 4h13'], ['checkbox', 'M8 12l3 3 5-6'],
  ['lessons', 'M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15'], ['book', 'M5 4.5A1.5 1.5 0 0 1 6.5 3H19'], ['calendar', 'M4 10h16M8.5 3.5v4'], ['trend', 'M4 19h16M7 15l4-4'],
  ['chev-d', 'M6 9l6 6 6-6'], ['chev-l', 'M15 5l-7 7 7 7'], ['chev-l', 'M15 6l-6 6 6 6'], ['chev-r', 'M9 6l6 6-6 6'], ['flask', 'M9 3h6M10 3v6.2'],
  ['games', 'M7 8h10a4 4 0 0 1 4 4v1.5'], ['board', 'M8 21l4-4 4 4'], ['help', 'M9.6 9.4a2.5'], ['help', 'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3'],
  ['mic', 'width="6" height="11" rx="3"'], ['research', 'M15 15l5.5 5.5M8 10.5h5'], ['search', 'M16 16l4.5 4.5'], ['moon', 'M20 14.5A8 8 0 1 1 9.5 4'],
  ['sun', 'M12 2.5v2M12 19.5v2'], ['sun', 'M12 2v3M12 19v3M2 12h3'], ['plus', 'M12 5v14M5 12h14'], ['upload', 'M12 15V4M7.5 8.5L12 4'], ['clock', 'M12 9v4l2.5 2.5'],
  ['cards', 'M6 8h10a2 2 0 0 1 2 2v9'], ['cards', 'x="3" y="8" width="14" height="11"'], ['play', 'M8 5.5v13l11-6.5z'], ['play', 'M8 5v14l11-7z'],
  ['pause', 'M8 5h3v14H8zM13 5h3v14h-3z'], ['stop', 'x="6.5" y="6.5" width="11" height="11"'], ['arrow-ur', 'M8 16L16 8M9 8h7v7'],
  ['person', 'M4 21c1.5-4 4.5-6 8-6'], ['person', 'M12 12a4 4 0 1 0 0-8'], ['cap', 'M2 9l10-5 10 5-10 5z'], ['bars', 'M4 10v4M8 7v10M12 4v16'],
  ['lock', 'M8 10V7a4 4 0 0 1 8 0v3'], ['star', 'M12 3l2.6 5.6'], ['pointer', 'M6 2 L20 11'], ['pointer', 'M6 3l12 9-5.5 1L10 19z'], ['sparkle', 'M12 2l1.9 5.6'],
  ['tune', 'M4 7h10M18 7h2'], ['people', 'cx="16.5" cy="9.5" r="2.5"'], ['home', 'M3.5 10.5 12 4l8.5 6.5'], ['home', 'M4 11.2 12 4l8 7.2'], ['flame', 'M12 3c1 3.5 5 5.5'],
  ['check', 'M5 12.5l4.5 4.5L19 7.5'], ['download', 'M12 4v11'], ['close', 'M6 6l12 12M18 6L6 18'], ['hand', 'M8 13V6.5a1.5'], ['pen', 'M4 20l4-1 11-11-3-3L5 16z'],
  ['pen', 'M9 15l-4 5h6l2-3'], ['line', 'M5 19L19 5'], ['text', 'M5 6V4h14v2'], ['eraser', 'M4 15l9-10 7 7-8 8H8z'], ['laser', 'M9.5 14.5L19 5'], ['note', 'M5 4h14v10l-5 6H5z'],
  ['shapes', 'M13.5 20l4-7 4 7z'], ['snap', 'M4.5 19L12 5.5 19.5 19z'], ['undo', 'M9 14L4 9l5-5'], ['redo', 'M15 14l5-5-5-5'], ['trash', 'M9 7V4h6v3'],
  ['grid', 'M4 10h16M4 15h16'], ['image', 'M21 16l-5-5-8 8'], ['zoom', 'M7.5 10.5h6'], ['fit', 'M4 9V4h5M20 9V4h-5'], ['dots', 'cx="5" cy="12" r="1.4"'], ['side', 'M14 4v16']];
// the extra lines a move draws for a moment (typing dots, the pause bars a play sign turns into, a pencil's line)
const IA_EXTRA = { chat: '<circle class="ia-dot" cx="8.5" cy="10" r="1.1"/><circle class="ia-dot" cx="12" cy="10" r="1.1"/><circle class="ia-dot" cx="15.5" cy="10" r="1.1"/>',
  play: '<rect x="7.5" y="6" width="3.2" height="12" rx="1"/><rect x="13.3" y="6" width="3.2" height="12" rx="1"/>', pause: '<path d="M8 5.5v13l11-6.5z"/>',
  pencil: '<path d="M4 22.5h9"/>', pen: '<path d="M4 22.5h9"/>', bulb: '<path d="M12 .5v1.2M3.5 4l1 .9M20.5 4l-1 .9M1.5 10h1.3M21.2 10h1.3"/>',
  sparkle: '<path d="M19.5 2.5v3M18 4h3"/><path d="M5 17.5v3M3.5 19h3"/>', camera: '<circle class="ia-dot" cx="18" cy="10" r=".9"/>',
  moon: '<path d="M12 .8v1.4M3.5 3.5l1 1M.8 12h1.4M3.5 20.5l1-1"/>', home: 'clone' };
const IA_WHOLE = new Set(['send', 'gear', 'heart', 'pointer']); // (they move whole in the recording too: navigation, aperture, heart, navigation-2)
const SVG_NS = 'http://www.w3.org/2000/svg';
function icPrep(svg) {
  if (svg._ia) return;
  svg._ia = true;
  const html = svg.innerHTML;
  if (!svg.dataset.ia) svg.dataset.ia = (IA_SIG.find(([, sig]) => html.includes(sig)) || ['draw'])[0];
  if (IA_WHOLE.has(svg.dataset.ia)) return;
  const rest = document.createElementNS(SVG_NS, 'g'), parts = document.createElementNS(SVG_NS, 'g');
  rest.setAttribute('class', 'ia-rest'); parts.setAttribute('class', 'ia-parts');
  let n = 0;
  const part = (el) => { el.classList.add('ia-p' + (++n)); el.setAttribute('pathLength', '1'); parts.appendChild(el); };
  [...svg.children].forEach((k) => {
    const d = k.tagName === 'path' && k.getAttribute('d');
    const subs = d && /^\s*M/.test(d) ? d.match(/M[^M]*/g) : null; // (each line of a path that starts afresh with M is its own part)
    if (subs && subs.length > 1) subs.forEach((sd) => { const c = k.cloneNode(false); c.setAttribute('d', sd.trim()); part(c); });
    else part(k.cloneNode(true));
    rest.appendChild(k);
  });
  const extra = IA_EXTRA[svg.dataset.ia];
  if (extra === 'clone') { const c = rest.firstElementChild.cloneNode(true); c.setAttribute('class', 'ia-x ia-x1'); parts.appendChild(c); }
  else if (extra) {
    const t = document.createElementNS(SVG_NS, 'g'); t.innerHTML = extra;
    [...t.children].forEach((c, i) => { c.classList.add('ia-x', 'ia-x' + (i + 1)); c.setAttribute('pathLength', '1'); parts.appendChild(c); });
  }
  svg.append(rest, parts);
}
function icGo(host) {
  if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const svg = host.querySelector('svg:not(.hub-chev):not(.labs-cur):not(.brand-mark)');
  if (!svg) return;
  icPrep(svg);
  const run = svg.classList.contains('ia-go') && svg.getAnimations({ subtree: true });
  if (run && run.length) run.forEach((a) => { a.currentTime = 0; }); // (again from the start)
  else { if (run) { svg.classList.remove('ia-go'); svg.getBoundingClientRect(); } svg.classList.add('ia-go'); } // (a move that never ended, off screen)
}
const icEnd = (e) => { const svg = e.target.closest && e.target.closest('svg.ia-go'); if (svg && !svg.getAnimations({ subtree: true }).some((a) => a.playState === 'running')) svg.classList.remove('ia-go'); };
document.addEventListener('animationend', icEnd, true); document.addEventListener('animationcancel', icEnd, true);
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse' && e.pointerType !== 'pen') return; // (hover is for fine pointers; a finger plays it on pointerdown)
  const h = e.target.closest && e.target.closest(IC_HOST);
  if (h && !(e.relatedTarget && h.contains(e.relatedTarget))) icGo(h);
}, true);
document.addEventListener('pointerdown', (e) => { const h = e.target.closest && e.target.closest(IC_HOST); if (h) icGo(h); }, true);
// every Home box opens from anywhere on it (its padding, its empty space, its title, its numbers): a click there
// clicks the box's main button, the same one a tap on it uses; a control inside the box (the timer's Stop, Start
// and Edit, a list's rows) still does its own job, and selecting its words opens nothing. One tab stop per box: its
// main button (style.css rings the box when that button has keyboard focus).
// (v223: the same boxes on every page: the cards of Chats, Study plan, Calendar and Progress, a plan's tasks, and the games)
const HOME_BOX = '.ht-tile, .desk-home .dk-stat, .desk .dk-card, .desk .dk-task, .labs .labs-card, .hub .hub-box, .hub-card, .hub-chat.ex-new, .hub-tlab, .hub-cal';
const BOX_OWN = 'button, a, input, select, textarea, label, summary, form, [role="button"], [role="switch"], [role="link"], [data-dk], [data-hub], [contenteditable]';
const BOX_DK = { 'dk-chart': 'progress', 'dk-ready': 'plan', 'dk-plans': 'plan', 'dk-chats': 'chats', 'dk-next': 'plan' }; // (the dashboard cards with no button of their own)
function boxMain(box) {
  const b = box.querySelector('.ht-go:is(button), .dk-tgo, .dk-up, .hub-tlab-go, [data-dk="nexttask"], .dk-open, .cal-open'); if (b) return b;
  const k = Object.keys(BOX_DK).find((c) => box.classList.contains(c)); return k ? BOX_DK[k] : null;
}
document.addEventListener('click', (e) => {
  const box = e.target.closest && e.target.closest(HOME_BOX);
  if (!box || e.defaultPrevented || e.button > 0 || e.target.closest(BOX_OWN)) return;
  const sel = window.getSelection && getSelection(); if (sel && !sel.isCollapsed && box.contains(sel.anchorNode)) return; // (selecting its words)
  const main = boxMain(box); if (!main) return;
  if (typeof main === 'string') deskAct(main); else main.click();
});
// Home's widgets: every Home box is a widget (data-w in its markup). "Edit Home" lets the student move them (a
// mouse on the handle, a finger after a long press, or the arrow keys), size them (Small, Medium, Large), take
// them off and add them back; the layout is kept in state.homeLayout, one for a phone and one for a computer.
// Outside edit mode Home works as before (whole-box clicks, the lift, the light).
const HW_NAME = { lessons: 'Lessons', timer: 'Focus timer', cards: 'Flashcards', exam: 'Exam coming up', tlab: 'Today’s Lab', asked: 'Questions this week',
  learned: 'Cards learned', streak: 'Day streak', readiness: 'Exam readiness', week: 'Study this week', next: 'Next up', plans: 'My exam plans', chats: 'Recent chats',
  ready: 'Readiness gauge', continue: 'Continue', tools: 'Study tools', quick: 'Quick actions', cal: 'Calendar',
  scratch: 'Scratchpad', due: 'Due for review', player: 'Now playing', tier: 'Streak tier', resume: 'Jump back in' };
const HW_ABOUT = { lessons: 'What your level studies', timer: 'Start a focus session', cards: 'Review and make cards', exam: 'A day by day plan for an exam', tlab: 'A lab picked for today',
  asked: 'How many questions this week', learned: 'Cards you know well', streak: 'Days in a row', readiness: 'How ready you are for your exam', week: 'A bar for each day',
  next: 'The next task of your plan', plans: 'Your exam plans', chats: 'Your last chats', ready: 'Your exam readiness, as a gauge', continue: 'Pick up a chat', tools: 'Research, quiz, board and more',
  quick: 'One tap to start', cal: 'Today, this week or the month',
  scratch: 'Jot formulas and ideas, then make a note', due: 'Decks with cards due today', player: 'Control a podcast while it plays',
  tier: 'Your flame tier and the next one', resume: 'Your last Labs and boards' };
const HW_DEFAULT = {
  // (v351) small first: a widget that is a number or a play button is Small (the student can make it bigger in Edit Home)
  desk: [['lessons', 's'], ['timer', 's'], ['cards', 's'], ['exam', 'l'], ['tlab', 'm'], ['asked', 's'], ['learned', 's'], ['streak', 's'], ['readiness', 's'],
    ['week', 'm'], ['next', 'm'], ['plans', 'm'], ['chats', 'm'], ['ready', 's'], ['due', 's'], ['tier', 's']],
  phone: [['lessons', 's'], ['cards', 's'], ['timer', 's'], ['streak', 's'], ['exam', 'm'], ['cal', 'm'], ['tlab', 'm'], ['tier', 's'], ['due', 's'], ['week', 'm'], ['continue', 'm'], ['tools', 'm'], ['quick', 'm']] };
const HW_SMALL = new Set(['timer', 'streak', 'tier', 'due', 'asked', 'learned', 'readiness', 'ready', 'player']); // (added later: Small too)
const HW_SIZES = ['s', 'm', 'l'], HW_SIZE_NAME = { s: 'Small', m: 'Medium', l: 'Large' };
let homeEditing = false;
const hwStill = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
const hwLayout = (kind) => {
  const s = state.homeLayout && state.homeLayout[kind];
  if (!Array.isArray(s)) return HW_DEFAULT[kind].map(([id, size]) => ({ id, size }));
  // (v225) a phone layout saved before the Calendar widget: it is added once, after the exams (taken off later, it stays off)
  if (!(state.hwSmall351 || {})[kind]) { state.hwSmall351 = { ...(typeof state.hwSmall351 === 'object' ? state.hwSmall351 : {}), [kind]: true }; s.forEach((w) => { if (HW_SMALL.has(w.id) && w.size === 'm') w.size = 's'; }); } // (v351: once, the number and play widgets go Small)
  if (kind === 'phone' && !state.hwCalAdded && !s.some((w) => w.id === 'cal')) { const i = s.findIndex((w) => w.id === 'exam'); s.splice(i < 0 ? s.length : i + 1, 0, { id: 'cal', size: 'm' }); state.hwCalAdded = true; }
  return s;
};
function hwSave(grid) {
  state.homeLayout = { ...(state.homeLayout || {}), [grid.dataset.kind]: [...grid.querySelectorAll(':scope > .hw')].map((w) => ({ id: w.dataset.w, size: w.dataset.size })) };
  save();
}
const hwSay = (grid, text) => { const l = grid.parentElement && grid.parentElement.querySelector('.hw-live'); if (l) { l.textContent = ''; requestAnimationFrame(() => { l.textContent = text; }); } };
const hwWhere = (w) => { const all = [...w.parentElement.querySelectorAll(':scope > .hw')]; return `${HW_NAME[w.dataset.w] || 'Widget'}, moved to position ${all.indexOf(w) + 1} of ${all.length}`; };
function hwSize(w, size) {
  w.dataset.size = size; HW_SIZES.forEach((z) => w.classList.toggle('ws-' + z, z === size));
  const b = w.querySelector(':scope > .hw-ctl .hw-size'); if (b) { b.textContent = size.toUpperCase(); b.setAttribute('aria-label', `Size of ${HW_NAME[w.dataset.w]}: ${HW_SIZE_NAME[size]}. Change it`); }
}
// the others slide to their new places (and nothing slides with Reduce Motion)
function hwFlip(grid, change) {
  const items = [...grid.querySelectorAll(':scope > .hw:not(.hw-dragging), :scope > .hw-ph')], before = new Map(items.map((e) => [e, e.getBoundingClientRect()]));
  change();
  if (hwStill()) return;
  items.forEach((e) => { const a = before.get(e), b = e.getBoundingClientRect(); const dx = a.left - b.left, dy = a.top - b.top; if (!dx && !dy) return;
    e.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2, .8, .2, 1)' }); });
}
function hwControls(w) {
  if (w.querySelector(':scope > .hw-ctl')) return;
  const name = HW_NAME[w.dataset.w] || 'Widget', c = document.createElement('div');
  c.className = 'hw-ctl'; c.hidden = !homeEditing;
  c.innerHTML = `<button type="button" class="hw-handle" aria-label="Move ${name}" aria-describedby="hw-keys"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/></svg></button>`
    + `<button type="button" class="hw-size"></button><button type="button" class="hw-x" aria-label="Remove ${name}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
  w.prepend(c); hwSize(w, w.dataset.size || 'm');
}
function homeWidgets(root, kind) {
  const found = new Map([...root.querySelectorAll('[data-w]')].map((e) => [e.dataset.w, e]));
  if (!found.size) return;
  const grid = document.createElement('div');
  grid.className = 'hw-grid hw-' + kind; grid.dataset.kind = kind;
  const wrap = document.createElement('section');
  wrap.className = 'hw-wrap'; wrap.setAttribute('aria-label', 'Your Home');
  wrap.innerHTML = `<div class="hw-bar"><button type="button" class="hw-edit" aria-pressed="false">Edit Home</button><span class="hw-tools" hidden><button type="button" class="hw-add">Add widget</button><button type="button" class="hw-reset">Reset Home</button></span></div>
    <p class="hw-hint" id="hw-keys" hidden>Drag a widget by its handle (a long press on a phone), or focus its handle and use the arrow keys to move it and plus or minus to size it.</p><p class="hw-live sr-only" aria-live="polite"></p>`;
  // where the widgets go: under the top of Home (the header, the level note, the ask box)
  const top = root.querySelector('.home-top'), anchor = root.querySelector('.home-ideas:not(.dk-ideas)') || root.querySelector('#home-ask.hub-ask') || root.querySelector('.hub-go') || top; // (a new student's first cards stay together)
  if (anchor && anchor.parentElement && root.contains(anchor)) anchor.after(wrap); else root.prepend(wrap);
  wrap.append(grid);
  const lay = hwLayout(kind).filter((w) => found.has(w.id));
  lay.forEach(({ id, size }) => { const e = found.get(id); e.classList.add('hw'); if (!e.matches(LG_PANES) && e.children.length === 1) e.classList.add('hw-box'); // (v222: a box with no glass of its own, like the exam section: its card fills it, so it is never an empty frame)
    hwSize(e, HW_SIZES.includes(size) ? size : 'm'); hwControls(e); grid.append(e); found.delete(id); });
  grid._spare = found; found.forEach((e) => { e.classList.add('hw'); e.remove(); }); // (off Home: kept for "Add widget")
  root.querySelectorAll('.ht-row, .dk-stats, .dk-grid').forEach((c) => { if (!c.querySelector('[data-w], *:not(:empty)')) c.remove(); });
  if (homeEditing) hwEdit(wrap, true);
}
function hwEdit(wrap, on) {
  homeEditing = on;
  document.documentElement.classList.toggle('home-edit', on);
  const b = wrap.querySelector('.hw-edit'); b.textContent = on ? 'Save layout' : 'Edit Home'; b.setAttribute('aria-pressed', String(on));
  wrap.querySelector('.hw-tools').hidden = !on; wrap.querySelector('.hw-hint').hidden = !on;
  wrap.querySelectorAll('.hw-ctl').forEach((c) => { c.hidden = !on; });
}
function hwAddSheet(wrap) {
  const grid = wrap.querySelector('.hw-grid'), spare = grid._spare;
  const d = document.createElement('div');
  d.className = 'hw-sheet'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'hw-sheet-h');
  const items = [...spare.keys()];
  d.innerHTML = `<div class="hw-sheet-card"><h2 id="hw-sheet-h">Add a widget</h2>${items.length ? '<ul class="hw-list"></ul>' : '<p class="hw-none">Every widget is on your Home.</p>'}<button type="button" class="hw-close">Close</button></div>`;
  const ul = d.querySelector('.hw-list');
  items.forEach((id) => { const li = document.createElement('li'); li.innerHTML = '<span><b></b><small></small></span><button type="button" class="hw-put">Add</button>';
    li.querySelector('b').textContent = HW_NAME[id] || id; li.querySelector('small').textContent = HW_ABOUT[id] || ''; li.querySelector('.hw-put').dataset.id = id;
    li.querySelector('.hw-put').setAttribute('aria-label', 'Add ' + (HW_NAME[id] || id)); ul.appendChild(li); });
  const close = () => { d.remove(); wrap.querySelector('.hw-add').focus(); };
  d.addEventListener('click', (e) => {
    if (e.target === d || e.target.closest('.hw-close')) { close(); return; }
    const put = e.target.closest('.hw-put'); if (!put) return;
    const w = spare.get(put.dataset.id); spare.delete(put.dataset.id);
    hwSize(w, (HW_DEFAULT[grid.dataset.kind].find(([k]) => k === w.dataset.w) || [0, HW_SMALL.has(w.dataset.w) ? 's' : 'm'])[1]); hwControls(w); w.querySelector('.hw-ctl').hidden = false;
    hwFlip(grid, () => grid.append(w)); hwSave(grid); hwSay(grid, `${HW_NAME[w.dataset.w]} added`); close();
  });
  d.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.appendChild(d); (d.querySelector('.hw-put') || d.querySelector('.hw-close')).focus();
}
// a drag: the widget follows the pointer, the others make room, it drops into the gap
function hwDrag(w, e) {
  const grid = w.parentElement, r = w.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
  const ph = document.createElement('div'); ph.className = 'hw-ph ws-' + w.dataset.size; ph.style.height = r.height + 'px';
  w.before(ph);
  Object.assign(w.style, { position: 'fixed', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', zIndex: 60 });
  w.classList.add('hw-dragging');
  const scroller = (() => { let p = grid.parentElement; while (p && !(p.scrollHeight > p.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(p).overflowY))) p = p.parentElement; return p; })();
  let last = e, raf = 0;
  const place = () => {
    raf = 0; const x = last.clientX, y = last.clientY;
    w.style.left = (x - dx) + 'px'; w.style.top = (y - dy) + 'px';
    if (scroller) { const b = scroller.getBoundingClientRect(); if (y < b.top + 60) scroller.scrollTop -= 12; else if (y > b.bottom - 60) scroller.scrollTop += 12; }
    // (where things sit in the layout, not where a sliding one is drawn this frame; over the gap itself, nothing changes)
    const g = grid.getBoundingClientRect(), at = (el) => ({ left: g.left + el.offsetLeft, top: g.top + el.offsetTop, width: el.offsetWidth, height: el.offsetHeight, right: g.left + el.offsetLeft + el.offsetWidth, bottom: g.top + el.offsetTop + el.offsetHeight });
    const pr = at(ph); if (x >= pr.left && x <= pr.right && y >= pr.top && y <= pr.bottom) return;
    let best = null, bd = 1e9;
    grid.querySelectorAll(':scope > .hw:not(.hw-dragging)').forEach((o) => { const q = at(o), d = Math.hypot(x - (q.left + q.width / 2), y - (q.top + q.height / 2)); if (d < bd) { bd = d; best = o; } });
    if (!best) return;
    const q = at(best), after = y > q.bottom - q.height * .25 || (y >= q.top && x > q.left + q.width / 2);
    const ref = after ? best.nextElementSibling : best;
    if (ref !== ph && ref !== ph.nextElementSibling) hwFlip(grid, () => grid.insertBefore(ph, ref));
    else if (after && best.nextElementSibling !== ph && !ref) hwFlip(grid, () => grid.append(ph));
  };
  const move = (ev) => { if (ev.pointerId !== e.pointerId) return; last = ev; if (!raf) raf = requestAnimationFrame(place); };
  const noScroll = (ev) => ev.preventDefault();
  const end = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', end, true); window.removeEventListener('pointercancel', end, true);
    document.removeEventListener('touchmove', noScroll, { capture: true });
    if (raf) { cancelAnimationFrame(raf); last = ev; place(); } // (where it was let go is where it lands)
    const from = w.getBoundingClientRect();
    ph.replaceWith(w); w.classList.remove('hw-dragging'); ['position', 'left', 'top', 'width', 'height', 'zIndex'].forEach((k) => { w.style[k] = ''; });
    if (!hwStill()) { const to = w.getBoundingClientRect(); w.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 180, easing: 'ease-out' }); }
    hwSave(grid); hwSay(grid, hwWhere(w));
  };
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', end, true); window.addEventListener('pointercancel', end, true);
  document.addEventListener('touchmove', noScroll, { capture: true, passive: false }); // (while dragging, a finger moves the widget, not the page)
}
// what Edit Home does: its buttons, a mouse on a handle, a finger's long press, and the keys
document.addEventListener('click', (e) => {
  const wrap = e.target.closest && e.target.closest('.hw-wrap'); if (!wrap) return;
  if (e.target.closest('.hw-edit')) { hwEdit(wrap, !homeEditing); return; }
  if (e.target.closest('.hw-add')) { hwAddSheet(wrap); return; }
  if (e.target.closest('.hw-reset')) { if (state.homeLayout) delete state.homeLayout[wrap.querySelector('.hw-grid').dataset.kind]; save(); renderHomeAgain(); return; }
  const w = e.target.closest('.hw'); if (!w || !homeEditing) return;
  const grid = w.parentElement;
  if (e.target.closest('.hw-size')) { const n = HW_SIZES[(HW_SIZES.indexOf(w.dataset.size) + 1) % 3]; hwFlip(grid, () => hwSize(w, n)); hwSave(grid); hwSay(grid, `${HW_NAME[w.dataset.w]}, ${HW_SIZE_NAME[n]}`); return; }
  if (e.target.closest('.hw-x')) { hwFlip(grid, () => w.remove()); grid._spare.set(w.dataset.w, w); hwSave(grid); hwSay(grid, `${HW_NAME[w.dataset.w]} removed. Add it back with Add widget`); const nx = grid.querySelector('.hw-handle'); if (nx) nx.focus(); return; }
}, true);
// in edit mode a widget is something to arrange: a tap on it opens nothing
document.addEventListener('click', (e) => { if (homeEditing && e.target.closest && e.target.closest('.hw') && !e.target.closest('.hw-ctl')) { e.preventDefault(); e.stopPropagation(); } }, true);
document.addEventListener('pointerdown', (e) => {
  if (!homeEditing || !e.target.closest) return;
  const w = e.target.closest('.hw'); if (!w || e.button > 0) return;
  if (e.target.closest('.hw-handle') && e.pointerType !== 'touch') { e.preventDefault(); hwDrag(w, e); return; }
  if (e.pointerType !== 'touch' || e.target.closest('.hw-size, .hw-x')) return;
  // a finger: a long press (400ms) picks it up; moving first is a scroll
  const x0 = e.clientX, y0 = e.clientY;
  let t = setTimeout(() => { t = 0; off(); try { navigator.vibrate(10); } catch (er) { /* no buzz */ } hwDrag(w, e); }, 400);
  const mv = (ev) => { if (ev.pointerId === e.pointerId && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) cancel(); };
  const cancel = () => { if (t) clearTimeout(t); t = 0; off(); };
  const off = () => { window.removeEventListener('pointermove', mv, true); window.removeEventListener('pointerup', cancel, true); window.removeEventListener('pointercancel', cancel, true); };
  window.addEventListener('pointermove', mv, true); window.addEventListener('pointerup', cancel, true); window.addEventListener('pointercancel', cancel, true);
}, true);
document.addEventListener('keydown', (e) => {
  const h = e.target.closest && e.target.closest('.hw-handle'); if (!h || !homeEditing) return;
  const w = h.closest('.hw'), grid = w.parentElement, all = [...grid.querySelectorAll(':scope > .hw')], i = all.indexOf(w);
  if (['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) {
    e.preventDefault(); const j = /Left|Up/.test(e.key) ? i - 1 : i + 1; if (j < 0 || j >= all.length) return;
    hwFlip(grid, () => (j < i ? all[j].before(w) : all[j].after(w))); h.focus(); hwSave(grid); hwSay(grid, hwWhere(w));
  } else if (['+', '=', '-', '_'].includes(e.key)) {
    e.preventDefault(); const k = HW_SIZES.indexOf(w.dataset.size) + (/[+=]/.test(e.key) ? 1 : -1); if (k < 0 || k > 2) return;
    hwFlip(grid, () => hwSize(w, HW_SIZES[k])); hwSave(grid); hwSay(grid, `${HW_NAME[w.dataset.w]}, ${HW_SIZE_NAME[HW_SIZES[k]]}`);
  }
});
function renderHomeAgain() { if (sideWide.matches) { if (typeof deskGo === 'function') deskGo('home'); } else { const h = document.getElementById('home'); if (h && typeof renderHub === 'function') renderHub(h); else renderHistory(); } }
// glass that lifts: a tappable card rises under a mouse or pen (Home's boxes 3px, with a small spring) and presses in a little (style.css gl-up, gl-down)
const GL_LIFT = HOME_BOX + ', .lp-card, .dk-task, .lesson, .fc-decks li, .labs .lp-row';
document.addEventListener('pointerover', (e) => { const c = e.target.closest && e.target.closest(GL_LIFT); if (c && !(e.relatedTarget && c.contains(e.relatedTarget)) && (e.pointerType === 'mouse' || e.pointerType === 'pen')) c.classList.add('gl-up'); }, true);
document.addEventListener('pointerout', (e) => { const c = e.target.closest && e.target.closest(GL_LIFT); if (c && !(e.relatedTarget && c.contains(e.relatedTarget))) c.classList.remove('gl-up', 'gl-down'); }, true);
document.addEventListener('pointerdown', (e) => { const c = e.target.closest && e.target.closest(GL_LIFT); if (c) c.classList.add('gl-down'); }, true);
['pointerup', 'pointercancel'].forEach((t) => document.addEventListener(t, () => document.querySelectorAll('.gl-down').forEach((c) => c.classList.remove('gl-down')), true));
document.addEventListener('focusin', (e) => { const h = e.target.closest && e.target.closest(IC_HOST); if (h && h.matches(':focus-visible')) icGo(h); }, true);
// an empty screen: a still, flat Cassie above its words
// (v282) each empty state shows Cassie, the 3D one from the chat, in a mood that fits it, with a small drawing of
// what is missing beside her (plain SVG in the app's colours). cassieEmpty(box, scene): scene is a key of ES_SCENE.
const ES_PROP = {
  chat: `<circle class="disc" cx="128" cy="62" r="56"/><path class="soft" d="M98 30h66a10 10 0 0 1 10 10v30a10 10 0 0 1-10 10h-36l-16 14v-14H98a10 10 0 0 1-10-10V40a10 10 0 0 1 10-10z"/><path class="ln dash" d="M108 48h46M108 62h30"/><circle class="acc" cx="176" cy="30" r="9"/><path d="M172 30h8M176 26v8" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`,
  cards: `<circle class="disc" cx="128" cy="62" r="56"/><rect class="soft" x="112" y="22" width="62" height="44" rx="8" transform="rotate(10 143 44)"/><rect class="soft" x="104" y="30" width="62" height="44" rx="8" transform="rotate(-6 135 52)"/><rect class="soft" x="98" y="42" width="62" height="44" rx="8"/><path class="ln accl" d="M129 54v20M119 64h20"/>`,
  plan: `<circle class="disc" cx="128" cy="62" r="56"/><rect class="soft" x="94" y="26" width="72" height="66" rx="10"/><path class="ln" d="M94 44h72M110 20v12M150 20v12"/><g class="mute"><rect x="104" y="52" width="10" height="9" rx="2"/><rect x="120" y="52" width="10" height="9" rx="2"/><rect x="104" y="68" width="10" height="9" rx="2"/><rect x="120" y="68" width="10" height="9" rx="2"/><rect x="136" y="68" width="10" height="9" rx="2"/></g><circle class="ln accl" cx="141" cy="57" r="9"/>`,
  search: `<circle class="disc" cx="128" cy="62" r="56"/><path class="soft" d="M118 22h22M122 22v20l-20 38a6 6 0 0 0 5 9h42a6 6 0 0 0 5-9l-20-38V22"/><path class="ln dash" d="M108 70h40"/><text x="128" y="66" text-anchor="middle" font-size="22" font-weight="800" fill="var(--primary)">?</text>`,
  filter: `<circle class="disc" cx="128" cy="62" r="56"/><path class="soft" d="M92 26h76l-28 32v26l-20 10V58z"/><circle class="mute" cx="176" cy="40" r="5"/><circle class="mute" cx="184" cy="58" r="4"/><circle class="acc" cx="172" cy="74" r="5"/>`,
  gauge: `<circle class="disc" cx="128" cy="62" r="56"/><path class="ln" d="M90 82a40 40 0 0 1 80 0" stroke-width="10" stroke="color-mix(in srgb, var(--text) 16%, transparent)"/><path class="ln accl" d="M90 82a40 40 0 0 1 6-21" stroke-width="10"/><path class="ln" d="M130 82l-22-20"/><circle cx="130" cy="82" r="5" fill="var(--text)"/>`,
  done: `<circle class="disc" cx="128" cy="62" r="56"/><rect class="soft" x="98" y="30" width="62" height="56" rx="10"/><path class="ln accl" d="M112 58l11 11 22-24" stroke-width="4"/><rect class="teal" x="90" y="16" width="8" height="4" rx="2" transform="rotate(-30 94 18)"/><rect class="gold" x="168" y="22" width="9" height="4" rx="2" transform="rotate(25 172 24)"/><circle class="acc" cx="178" cy="62" r="4"/><rect class="teal" x="172" y="88" width="8" height="4" rx="2" transform="rotate(40 176 90)"/><circle class="gold" cx="148" cy="16" r="3.5"/><path d="M84 46l3 3m0-3l-3 3" stroke="var(--primary)" stroke-width="2" stroke-linecap="round"/>`,
  loading: `<circle class="disc" cx="128" cy="62" r="56"/><rect class="soft" x="94" y="28" width="80" height="62" rx="10"/><rect class="mute" x="104" y="40" width="44" height="7" rx="3.5"/><rect class="mute" x="104" y="54" width="60" height="7" rx="3.5"/><rect class="mute" x="104" y="68" width="34" height="7" rx="3.5"/>`,
  failed: `<circle class="disc" cx="128" cy="62" r="56"/><path class="soft" d="M104 80h52a16 16 0 0 0 2-32 24 24 0 0 0-46-4 18 18 0 0 0-8 36z"/><path class="ln accl" d="M118 52l24 20M142 52l-24 20" stroke-width="3"/>`,
  resume: `<circle class="disc" cx="128" cy="62" r="56"/><rect class="soft dash" x="92" y="30" width="44" height="34" rx="7"/><path class="ln" d="M106 52l6-6 5 5 8-9"/><path class="soft dash" d="M150 40h14M153 40v14l-12 22a4 4 0 0 0 4 6h24a4 4 0 0 0 4-6l-12-22V40"/>`,
};
// [her mood, what she wears, the drawing beside her ('' for her on her own)]
const ES_SCENE = {
  chats: ['greeting', null, 'chat'], cards: ['writing', 'pencil', 'cards'], plan: ['encourage', 'gradcap', 'plan'],
  search: ['searching', 'glasses', 'search'], filter: ['puzzled', null, 'filter'], measure: ['thinking', null, 'gauge'],
  reviewed: ['proud', 'crown', 'done'], caught: ['dance', 'party', 'done'], loading: ['busy', null, 'loading'],
  failed: ['oops', null, 'failed'], resume: ['sleeping', null, 'resume'], rest: ['wink', null, ''],
  week: ['highlighting', null, ''], mistakes: ['love', null, ''], memory: ['reading', null, ''], notes: ['talking', 'headphones', ''], idle: ['idle', null, ''],
};
function cassieEmpty(box, scene = 'idle') {
  if (!box || !window.CassieBot || box.querySelector('.es-bot')) return box;
  const [mood, acc, prop] = ES_SCENE[scene] || ES_SCENE.idle;
  const wrap = document.createElement('div');
  wrap.className = 'es-scene' + (prop ? '' : ' es-solo'); wrap.setAttribute('aria-hidden', 'true'); wrap.dataset.scene = scene;
  wrap.innerHTML = (prop ? `<svg class="es-prop" viewBox="0 0 200 132">${ES_PROP[prop]}</svg>` : '') + '<div class="es-bot"></div>';
  const mark = box.querySelector('.es-mark');
  if (mark) mark.replaceWith(wrap); else box.prepend(wrap);
  try { window.CassieBot.create(wrap.querySelector('.es-bot'), { state: mood, accessory: acc }); } catch (e) { wrap.querySelector('.es-bot').remove(); }
  return box;
}
// a second way forward on an empty state (the first is CassieErrors.empty's own action), drawn as a quiet button before it
function esMore(box, label, onClick) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-sm es-go es-alt'; b.textContent = label; b.addEventListener('click', onClick);
  const first = box.querySelector('.es-go');
  if (first) { const row = document.createElement('div'); row.className = 'es-acts'; first.replaceWith(row); row.append(b, first); } else box.appendChild(b);
  return box;
}
window.esMore = esMore;
window.cassieEmpty = cassieEmpty;
// the Quick actions the boxes already cover (each feature shows once on Home)
const HUB_BOXED = /^(Quiz me|Research a topic|Learn: try a simulation|Study together|Flashcards)/;
const hubAgo = (t) => { const s = Math.max(0, (Date.now() - (t || 0)) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };
const onPhoneHome = () => !!(window.CassieNative && document.documentElement.classList.contains('native'));
/* ---------- Lessons: what each level studies, each one opening a tool Cassie already has ----------
   The student's level (state.profile.grade) picks the list; changing the level changes it. */
const LESSON_LEVELS = { pre: 'Nursery and Kindergarten', elem: 'Elementary', jhs: 'Junior High', shs: 'Senior High', college: 'College and board exams' };
// [title, one line, what it opens, strand (Senior High)]
const LESSONS = {
  pre: [['Trace letters', 'Trace A to Z with your finger', 'lab:trace-letters'], ['Trace numbers', 'Trace 0 to 10', 'lab:trace-numbers'],
    ['Count with me', 'Tap and count up to 10', 'lab:count'], ['Shapes and colours', 'Tap the one Cassie names', 'lab:shapes']],
  elem: [['Read with Cassie', 'A short story, a little at a time, to read aloud', 'ask:Read with me: tell me a short story for my grade, one small part at a time (3 or 4 easy sentences). After each part, ask me one easy question about it, then wait for me.'],
    ['Phonics and spelling', 'A spelling quiz at your level', 'quiz:phonics and spelling for my grade'], ['Times tables', 'Practise multiplying', 'quiz:the times tables from 2 to 12'],
    ['Fractions', 'Run the Fraction Diner', 'lab:diner'], ['Science labs for kids', 'Mix colours, swing a pendulum and more', 'labs:learn']],
  jhs: [['Algebra', 'Solve equations step by step', 'ask:Teach me algebra step by step: start with solving a one-step equation, explain it simply, then give me one to try and wait for my answer.'],
    ['Science labs', 'Biology, chemistry and physics to play with', 'labs:learn'], ['Essay helper', 'Plan and improve an essay', 'lab:essay'], ['Quiz me', 'A practice quiz on anything', 'quiz:']],
  shs: [['Physics labs', 'Launch, swing and bend light', 'lab:projectile', 'STEM'], ['Calculus', 'Functions, slopes and areas', 'lab:function', 'STEM'],
    ['Accounting basics', 'Assets, liabilities and the accounting equation', 'ask:Teach me accounting basics for ABM step by step: start with the accounting equation (assets = liabilities + equity) with a simple example, then give me one to try.', 'ABM'],
    ['Essays', 'Plan and improve an essay', 'lab:essay', 'HUMSS'], ['Research', 'Real sources for a topic', 'research', 'HUMSS'],
    ['Practical research', 'From a research question to your methods', 'ask:Guide me through practical research for Senior High: help me write a clear research question first, then walk me through choosing a method, one step at a time.', 'Every strand']],
  college: [['Read my PDF', 'Cassie reads it and explains it', 'pdf'], ['Research with citations', 'Real papers, cited', 'research'], ['Exam plan', 'A study plan up to your exam', 'plan']],
};
function lessonLevel() {
  const g = (state.profile && state.profile.grade) || '';
  if (/^(Nursery|Kindergarten)$/.test(g)) return 'pre';
  if (g === WORKING || (state.profile && state.profile.role === 'pro')) return 'college'; // (a working profile keeps no grade)
  return { elementary: 'elem', middle: 'jhs', high: 'shs', college: 'college' }[levelForGrade(g)] || '';
}
// the level Learn's For you and Today's Lab follow: pre | elem | hs | college | grad ('' = no level saved: everything)
function labLevel() {
  const p = state.profile || {}, g = p.grade || '';
  if (p.role === 'pro' || /^(Board exam reviewee|Graduate school)$/.test(g)) return 'grad';
  const l = lessonLevel();
  return l === 'jhs' || l === 'shs' ? 'hs' : l;
}
// the list for this level, as buttons (Senior High: one group per strand)
function lessonsList() {
  const lv = lessonLevel(), box = document.createElement('div');
  box.className = 'lessons-list'; box.dataset.level = lv || 'none';
  // (v259: the student's own "My subjects" folders now live in the Learn tab's own home, as their own folder; see labs/labs.js)
  if (!lv) {
    box.innerHTML = '<p class="lessons-none">No lessons yet: your level decides which ones you get.</p><button type="button" class="btn lessons-level">Set my level</button>';
    box.querySelector('.lessons-level').addEventListener('click', () => { closeLessons(); openProfile(false); });
    return box;
  }
  let group = null;
  // v240: college students see two folders: Board and Licensure exams (its own screen), then their College lessons
  if (lv === 'college') {
    const head = (txt) => { const h3 = document.createElement('h3'); h3.className = 'lessons-strand'; h3.textContent = txt; box.appendChild(h3); };
    head('Board and Licensure exams');
    const fb = document.createElement('button');
    fb.type = 'button'; fb.className = 'lesson lesson-folder'; fb.dataset.go = 'board';
    fb.innerHTML = '<b>Board exams: lessons and simulations</b><small>LET, CPALE, Civil Service, Nursing, NCLEX-RN, IELTS and more. Read each topic, quiz yourself, then try a timed mock exam.</small>';
    fb.addEventListener('click', () => { closeLessons(); goLesson('board'); });
    box.appendChild(fb);
    head('College');
    group = box.lastChild; group.dataset.strand = 'College';
  }
  LESSONS[lv].forEach(([t, d, go, strand]) => {
    if (strand && (!group || group.dataset.strand !== strand)) { group = document.createElement('h3'); group.className = 'lessons-strand'; group.dataset.strand = strand; group.textContent = strand; box.appendChild(group); }
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'lesson'; b.dataset.go = go;
    b.innerHTML = '<b></b><small></small>';
    b.querySelector('b').textContent = t; b.querySelector('small').textContent = d;
    b.addEventListener('click', () => { closeLessons(); goLesson(go); });
    box.appendChild(b);
  });
  return box;
}
function goLesson(go) {
  const toChat = () => { if (onPhoneHome()) window.CassieNative.go('chat'); else if (document.body.classList.contains('desk-on')) deskGo('chat'); };
  const [k, arg = ''] = go.split(/:(.*)/s);
  if (k === 'lab') openLabs(arg);
  else if (k === 'labs') openLabs(undefined, { section: arg });
  else if (k === 'quiz') { toChat(); startQuizOn(arg); }
  else if (k === 'ask') { toChat(); runTool({ label: 'Lesson', text: arg, send: true }); }
  else if (k === 'research') hubAct('research');
  else if (k === 'pdf') openLabs('pdf'); // (v366: Read my PDF is a study tool in Learn: the file is opened and explained there)
  else if (k === 'plan') openExamSheet();
  else if (k === 'let' && arg === 'practice') openBoardPrep({ view: 'sims', exam: state.prep && state.prep.last });
  else if (k === 'let' && arg === 'course') openBoardPrep({ view: 'lessons' });
  else if (k === 'board') openBoardPrep(arg ? { view: arg } : {});
  else if (k === 'let' && arg === 'reviewer') { toChat(); promptInput.value = LET_REVIEWER.replace('my LET reviewer', `my ${(BOARD_NAMES[(state.prep && state.prep.last) || 'let'] || BOARD_NAMES.let)[0]} reviewer`) + '\n'; autoGrow(); promptInput.focus(); promptInput.setSelectionRange(promptInput.value.length, promptInput.value.length); }
}
/* ---------- the LET course: what the student's LET covers (asked once, tap by tap), then one lesson at a time ----------
   Professional Education first (the anchor), then the major, then General Education. The topic names come from
   rescue.js (the LET page's own map), loaded when the course opens. Every lesson and question is Cassie's own. */
const LET_MAJOR_PICKS = ['English', 'Filipino', 'Mathematics', 'Biological Science', 'Physical Science', 'General Science', 'Social Studies', 'Values Education', 'MAPEH', 'TLE', 'Agriculture and Fishery Arts'];
const LET_PART_NAMES = { profed: 'Professional Education', major: 'Your major', gened: 'General Education' };
const LET_WEIGHTS = 'Elementary: 40% General Education and 60% Professional Education. Secondary: 20% General Education, 40% Professional Education and 40% your major. Professional Education is in every LET, so it comes first.';
let letRescueLoad = null;
function letRescue() {
  if (window.CassieRescue) return Promise.resolve(window.CassieRescue);
  return letRescueLoad || (letRescueLoad = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'rescue.js?v=366'; sc.onload = () => res(window.CassieRescue); sc.onerror = () => { letRescueLoad = null; rej(new Error('rescue.js')); }; document.head.appendChild(sc); }));
}
const letCourse = () => (state.letCourse && state.letCourse.level ? state.letCourse : null);
/* v235: the course is for any board exam: the LET, or one of rescue.js's BOARD (CPALE, the Civil Service Exam, Criminology,
   Nursing, Civil Engineering, Psychometrician). A saved course with no exam is the LET's. Its level is the LET's
   Elementary or Secondary, the Civil Service Exam's Professional or Subprofessional, or else the exam itself. */
const BOARD_NAMES = { let: ['LET', 'Licensure Examination for Teachers (LET)'], cpale: ['CPALE', 'CPA Licensure Examination (CPALE)'], cse: ['Civil Service Exam', 'Career Service Examination (Civil Service Exam)'],
  cle: ['Criminology', 'Criminologist Licensure Examination'], nle: ['Nursing', 'Nurse Licensure Examination (NLE)'], cele: ['Civil Engineering', 'Civil Engineer Licensure Examination'], pmle: ['Psychometrician', 'Psychometrician Licensure Examination'],
  nclex: ['NCLEX-RN', 'NCLEX-RN (the US and Canada nurse licensing exam)'], ielts: ['IELTS', 'IELTS (International English Language Testing System)'], oet: ['OET Nursing', 'OET (Occupational English Test) for Nursing'],
  toefl: ['TOEFL iBT', 'TOEFL iBT'], sat: ['SAT', 'SAT (the US college admission test)'], jlpt: ['JLPT', 'Japanese-Language Proficiency Test (JLPT)'], eps: ['EPS-TOPIK', 'EPS-TOPIK (Korean for the Employment Permit System)'] };
const BOARD_INTL = new Set(['nclex', 'ielts', 'oet', 'toefl', 'sat', 'jlpt', 'eps']);
const BOARD_LEVELS = { professional: 'Professional', subprofessional: 'Subprofessional', academic: 'Academic', general: 'General Training', n5: 'N5', n4: 'N4', n3: 'N3', n2: 'N2', n1: 'N1' };
// v237: what every course says under its notes (Philippine exams: the PRC and the CSC; abroad: the exam's owner, from rescue.js)
const BOARD_PH_SAYS = 'Cassie is not affiliated with the PRC or the Civil Service Commission. Topics follow the published tables of specifications. Every practice question is Cassie’s own: she never uses real, leaked or recalled board questions.';
const boardSays = (bx) => (bx && bx.intl ? `${bx.owner}. Cassie is not affiliated with or endorsed by them. Every practice question is Cassie’s own, written from the published test format. Check the latest official guide too.` : BOARD_PH_SAYS);
// Pro has every lesson; Free and Plus get the first few of each exam's course, once paid plans are on (until then, all of it)
const BOARD_TASTE = 3;
/* v240: Board and Licensure exams (boardprep.js, loaded when first opened): Lessons (every exam, its topics, Read the
   lesson or Quiz me) and Simulations (timed mock exams). It replaces the one-exam course of v235 to v239, whose exam,
   level and opened lessons carry over. */
let prepLoad = null;
function boardPrepReady() { // (also Learn's Board and Licensure exams folders)
  return window.CassieBoardPrep ? Promise.resolve(window.CassieBoardPrep) : (prepLoad || (prepLoad = letRescue().then(() => new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'boardprep.js?v=366'; sc.onload = () => res(window.CassieBoardPrep); sc.onerror = () => { prepLoad = null; rej(new Error('boardprep.js')); }; document.head.appendChild(sc); }))));
}
function openBoardPrep(start = {}) {
  return boardPrepReady().then(() => window.CassieBoardPrep.open(start)).catch(() => alert('The board exams couldn’t load. Check your connection, then try again.'));
}
function openLetCourse() { return openBoardPrep({ view: 'lessons' }); } // (old links and the LET page's ?lesson=let:course)
// Home and the Study plan: topics done in the exam studied last (from what was saved, no loading)
function letCourseCount() {
  const p = state.prep; if (!p || !p.last) return null;
  return [Object.keys(p.done || {}).filter((k) => k.startsWith(p.last + '|')).length, BOARD_NAMES[p.last] ? BOARD_NAMES[p.last][0] : 'LET'];
}
const letShown = () => (state.profile && state.profile.grade === 'Board exam reviewee') || !!(state.prep && state.prep.last) || !!letCourse();
// a lesson past the free ones: what Pro is, and the way to get it
function boardProAsk(close) {
  if (close) close();
  track('feature', 'board-pro-ask');
  plusSheet('', `Free and Plus open the first ${BOARD_TASTE} lessons of each board exam course. Pro opens every lesson of the LET, CPALE, Civil Service Exam, Criminology, Nursing, Civil Engineering, Psychometrician, NCLEX-RN, IELTS, OET Nursing, TOEFL iBT, SAT, JLPT and EPS-TOPIK courses.`, 'board', 'Every board exam lesson comes with Pro', 'pro');
}
// a phone: the lessons on their own screen (Back closes it); a computer: its Lessons page
function openLessons() {
  if (document.body.classList.contains('desk-on') || (sideWide.matches && !onPhoneHome())) { deskGo('lessons'); return; }
  closeLessons();
  const w = document.createElement('div');
  w.className = 'lessons-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'lessons-h');
  const lv = lessonLevel();
  w.innerHTML = `<div class="lessons-head"><button type="button" class="lessons-back" aria-label="Back">‹</button><h2 id="lessons-h">Lessons</h2></div><p class="lessons-sub">${lv ? 'Made for ' + LESSON_LEVELS[lv] : 'Made for your level'}</p>`;
  w.appendChild(lessonsList());
  w.querySelector('.lessons-back').addEventListener('click', closeLessons);
  w.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeLessons(); });
  document.body.appendChild(w);
  w.querySelector('.lessons-back').focus({ preventScroll: true });
}
function closeLessons() { document.querySelectorAll('.lessons-sheet').forEach((x) => x.remove()); }
function deskLessons() {
  const el = document.createElement('div');
  el.className = 'desk desk-lessons';
  const lv = lessonLevel();
  el.innerHTML = deskHeader('Lessons', lv ? `Made for ${LESSON_LEVELS[lv]}. Change your level in your profile and these change too.` : 'Pick your level and your lessons show up here.');
  el.appendChild(lessonsList());
  return el;
}

/* ---------- (v258) My subjects: a student's own folders under Lessons ----------
   Each folder holds files the student uploads (the same readers the chat uses). From a file, Cassie
   makes her standard reviewer, the same one she gives when you attach a file in chat and tap Make a
   reviewer. Folders and files are saved on the device and sync with an account like everything else. */
const SUBJECT_ITEM_CAP = 20000; // characters kept per file (enough for a full reviewer; small in storage)
const SUBJECT_MAX = 30, SUBJECT_ITEMS_MAX = 40;
function mySubjects() { if (!Array.isArray(state.subjects)) state.subjects = []; return state.subjects; }
function subjectFind(id) { return mySubjects().find((f) => f.id === id); }
// (v261) one "My subjects" folder holds all the student's files. ensureMyFolder returns it, making it on
// first use and folding in any files from the older per-subject folders (v258-v260) so nothing is lost.
function ensureMyFolder() {
  const subs = mySubjects();
  let f = subs.find((x) => x.id === 'my');
  if (!f) { f = { id: 'my', name: 'My subjects', items: [], at: Date.now() }; subs.unshift(f); }
  const legacy = subs.filter((x) => x.id !== 'my');
  if (legacy.length) { legacy.forEach((o) => { if (Array.isArray(o.items) && o.items.length) f.items = o.items.concat(f.items); }); state.subjects = [f]; }
  f.items = f.items.slice(0, SUBJECT_ITEMS_MAX);
  save();
  return f;
}
function openMySubjects(opts = {}) {
  ensureMyFolder(); openSubjectFolder('my', opts);
  // (v264) guests can use it in-session; a gentle, once-a-session nudge invites them to sign in to keep it synced
  guestNudge('As a guest, your files stay on this device only. Sign in and Cassie keeps your files and reviewers on every device.');
}
function subjectItemAdd(id, item) { const f = subjectFind(id); if (!f) return; f.items.unshift(item); f.items = f.items.slice(0, SUBJECT_ITEMS_MAX); save(); }
function subjectItemDel(id, itemId) { const f = subjectFind(id); if (f) { f.items = f.items.filter((x) => x.id !== itemId); save(); } }
const SUBJECT_KIND = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', txt: 'Text', md: 'Text', image: 'Photo' };

// a folder, as its own lessons sheet: its files, an Upload button, and on each file Make a reviewer.
// opts.back is called when the student leaves (Back, Escape, or after deleting the subject); it defaults
// to the Lessons screen, but the Learn tab passes its own so Back returns to the Learn tab's My subjects.
function openSubjectFolder(id, opts = {}) {
  const back = typeof opts.back === 'function' ? opts.back : openLessons;
  const backLabel = opts.backLabel || 'Back to lessons';
  const f = subjectFind(id); if (!f) return;
  closeLessons();
  const w = document.createElement('div');
  w.className = 'lessons-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'lessons-h');
  const single = id === 'my'; // (v261) the one My subjects folder: no per-subject delete
  w.innerHTML = `<div class="lessons-head"><button type="button" class="lessons-back" aria-label="${backLabel}">‹</button><h2 id="lessons-h"></h2>
    ${single ? '' : '<button type="button" class="subject-del" aria-label="Delete this subject" title="Delete this subject"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13"/></svg></button>'}</div>
    <p class="lessons-sub subject-note" aria-live="polite">Add your slides, notes, documents or a PDF, then make a reviewer.</p>
    <button type="button" class="btn subject-upload">Add a file</button>
    <div class="subject-files"></div>`;
  w.querySelector('#lessons-h').textContent = f.name;
  const note = w.querySelector('.subject-note'), files = w.querySelector('.subject-files');
  const render = () => {
    const cur = subjectFind(id); if (!cur) { closeLessons(); return; }
    files.innerHTML = '';
    if (!cur.items.length) { const p = document.createElement('p'); p.className = 'subject-empty'; p.textContent = 'No files yet. Add one, then tap Make a reviewer.'; files.appendChild(p); return; }
    cur.items.forEach((it) => {
      const card = document.createElement('div'); card.className = 'subject-file';
      card.innerHTML = `<div class="subject-file-top"><span class="subject-kind"></span><b class="subject-title"></b></div>
        <small class="subject-preview"></small>
        <div class="subject-acts"><button type="button" class="btn subject-review">Make a reviewer</button><button type="button" class="subject-ask">Ask about it</button><button type="button" class="subject-rm" aria-label="Remove this file">Remove</button></div>`;
      card.querySelector('.subject-kind').textContent = SUBJECT_KIND[it.kind] || 'File';
      card.querySelector('.subject-title').textContent = it.title || 'File';
      card.querySelector('.subject-preview').textContent = it.lesson ? `${it.lesson}` : (it.preview || '');
      card.querySelector('.subject-review').addEventListener('click', () => subjectReview(id, it.id, 'Read this whole file and make me a complete reviewer of it.'));
      card.querySelector('.subject-ask').addEventListener('click', () => subjectReview(id, it.id, `Tell me about ${it.title || 'this file'}: what it covers, in short clear points.`));
      card.querySelector('.subject-rm').addEventListener('click', () => { subjectItemDel(id, it.id); render(); });
      files.appendChild(card);
    });
  };
  render();
  w.querySelector('.lessons-back').addEventListener('click', () => { closeLessons(); back(); });
  const del = w.querySelector('.subject-del');
  if (del) del.addEventListener('click', () => {
    askSure({ title: `Delete “${f.name}”?`, text: 'Its files go from this device, and this can’t be undone.', yes: 'Delete subject', no: 'Keep subject' }).then((ok) => { if (ok) { state.subjects = mySubjects().filter((x) => x.id !== id); save(); closeLessons(); back(); } });
  });
  w.querySelector('.subject-upload').addEventListener('click', () => subjectUpload(id, note, render));
  w.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeLessons(); back(); } });
  document.body.appendChild(w);
  w.querySelector('.lessons-back').focus({ preventScroll: true });
}

// upload a file into a folder: the same reader the chat uses, then gather its title and a preview
function subjectUpload(id, note, onChange) {
  const inp = document.createElement('input'); inp.type = 'file'; inp.accept = fileInput.accept; inp.hidden = true;
  document.body.appendChild(inp);
  inp.addEventListener('change', async () => {
    const file = (inp.files || [])[0]; inp.remove();
    if (!file) return;
    note.textContent = `Reading ${file.name}…`;
    try {
      const doc = await readDocument(file);
      if (!doc.text || !doc.text.trim()) throw new Error('empty');
      const title = String(file.name || 'File').replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 60) || 'File';
      const lesson = (doc.text.split('\n').map((s) => s.trim()).find((s) => s.length > 4 && s.length < 80) || '').slice(0, 70);
      subjectItemAdd(id, { id: 'it_' + Math.random().toString(36).slice(2, 9), title, lesson, kind: doc.kind || 'txt', preview: doc.text.replace(/\s+/g, ' ').trim().slice(0, 160), text: String(doc.text).slice(0, SUBJECT_ITEM_CAP), at: Date.now() });
      note.textContent = 'Added. Tap Make a reviewer on a file to review it.';
      onChange();
    } catch (e) { note.textContent = `Couldn’t read ${file.name}. Try a PDF, Word, PowerPoint, text file or a photo.`; }
  });
  inp.click();
}

// Make a reviewer (or ask about it): attach the file's saved text and send Cassie the same prompt the
// chat uses for an attached file, so the reviewer is exactly the one she makes everywhere else
async function subjectReview(id, itemId, prompt) {
  const f = subjectFind(id), it = f && f.items.find((x) => x.id === itemId);
  if (!it) return;
  closeLessons();
  if (onPhoneHome()) window.CassieNative.go('chat'); else if (document.body.classList.contains('desk-on')) deskGo('chat');
  const file = new File([it.text || it.preview || it.title || ''], (it.title || 'notes') + '.txt', { type: 'text/plain' });
  const ok = await attachFile(file);
  if (ok) handleSend(prompt);
}

// where each part of the hub goes (on a phone, through the tab bar so the right tab lights up)
function hubAct(act) {
  const nav = (t) => (onPhoneHome() ? window.CassieNative.go(t) : null);
  if (act === 'ask' || act === 'start') { if (onPhoneHome()) { nav('chat'); setTimeout(() => promptInput.focus(), 60); } else promptInput.focus(); return; } // (a phone switches tab first)
  if (act === 'cards') { if (onPhoneHome()) nav('cards'); else if (window.CassieCards) window.CassieCards.open(); guestNudge('Sign in so your flashcard decks and review are saved and follow you to every device.'); return; }
  if (act === 'lab') { if (onPhoneHome()) nav('labs'); else openLabs(); return; }
  if (act === 'today') { openLabs(todayLab()); return; }
  if (act === 'calendar') { openCalFull(); return; }
  if (act === 'plan') { const a = planAsk(); if (a) plusSheet(a.what, a.why, a.src || 'bell', a.title || undefined, a.plan); else openSettings('plans'); return; }
  if (act === 'lessons') { openLessons(); return; }
  if (act === 'games') { openLabs(undefined, { section: 'games' }); return; }
  if (act === 'board') { nav('chat'); const bb = document.getElementById('board-btn'); if (bb) bb.click(); return; }
  if (act === 'room') { if (!SERVER) nav('chat'); const ex = HOME_EXAMPLES.find((x) => /study room/i.test(x.label)); if (ex) runTool(ex); return; } // (no server: the reason shows in the chat)
  if (act === 'talk') { openVoice('chat'); return; }
  if (act === 'research' || act === 'quiz') { nav('chat'); const cb = document.getElementById(act + '-btn'); if (cb) cb.click(); return; }
  if (act === 'timer') { const t = document.getElementById('pomo-toggle'); if (t) t.click(); renderHubTimer(); return; }
  if (act === 'goal') { openGoalSheet(); return; }
  if (act === 'awards') { if (window.CassieRewards) window.CassieRewards.openShelf(); return; }
  if (act === 'streak') { const m = document.getElementById('memory-btn'); if (m) m.click(); guestNudge('Sign in so your streak and progress are saved and show up on every device.'); return; }
  if (act.startsWith('chat:')) { selectChat(act.slice(5)); nav('chat'); guestNudge('Sign in so your chats are saved and you can reopen them from any device.'); return; }
  if (act.startsWith('tool:')) { const ex = HOME_EXAMPLES[+act.slice(5)]; if (ex) { if (onPhoneHome() && !ex.run) nav('chat'); runTool(ex); } }
}
function renderHubTimer() {
  document.querySelectorAll('.hub-timer').forEach((w) => {
    const time = (document.getElementById('pomo-time') || {}).textContent || '25:00', mode = (document.getElementById('pomo-mode') || {}).textContent || 'Focus';
    const on = /pause/i.test((document.getElementById('pomo-toggle') || {}).textContent || '');
    w.querySelector('b').textContent = time;
    w.querySelector('span').textContent = mode;
    w.querySelector('em').textContent = on ? 'Pause' : 'Start';
  });
}
setInterval(() => { if (document.querySelector('.hub-timer')) renderHubTimer(); }, 1000);
// The header: a glass bar with the hello (your initial and name) and a bell for today's reminders
const HUB_BELL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2.2 2.2 0 0 0 4 0"/></svg>';
function hubHero(name, returning, due, phone) {
  const hero = document.createElement('section');
  hero.className = 'hub-hero' + (phone ? ' hub-hero-phone' : '');
  hero.setAttribute('aria-label', 'Welcome');
  if (phone) { // a phone: the hello and the bell
    const hr = new Date().getHours(), part = hr < 12 ? 'Morning' : hr < 18 ? 'Afternoon' : 'Evening';
    // (v274) the menu button here too: the side menu (the timer, Flashcards, chats) opens from Home as it does from Chat
    hero.innerHTML = `<div class="hub-top"><button type="button" class="hub-menu" aria-label="Open menu"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="2" rx="1"/><rect x="3" y="11" width="18" height="2" rx="1"/><rect x="3" y="17" width="18" height="2" rx="1"/></svg></button><span class="hub-av" aria-hidden="true"></span><span class="hub-who"><h1 class="hub-me"></h1></span>
    ${themeSwitch('hub-theme')}<button type="button" class="hub-bell" aria-label="Reminders" aria-expanded="false">${HUB_BELL}</button></div>`;
    hero.querySelector('.hub-menu').addEventListener('click', () => openSidebar());
    hero.querySelector('.hub-av').textContent = (name || 'C')[0].toUpperCase();
    hero.querySelector('.hub-me').textContent = `${part}${name ? ', ' + name : ''}`;
    return hero;
  }
  hero.innerHTML = `<div class="hub-top"><span class="hub-av" aria-hidden="true"></span><span class="hub-who"><small>${returning ? 'Hi, welcome back' : 'Hi, welcome'}</small>${returning ? '<h1 class="hub-me"></h1>' : '<b class="hub-me"></b>'}</span>
    <button type="button" class="hub-bell" aria-label="Reminders" aria-expanded="false">${HUB_BELL}</button></div>`;
  hero.querySelector('.hub-av').textContent = (name || 'C')[0].toUpperCase();
  hero.querySelector('.hub-me').textContent = name || 'Student';
  return hero;
}
// (v267) Today on a phone's Home: the daily goal ring (today's Sparks against the goal), the streak with
// its flame (rewards.js), and My awards.
function sparksToday() {
  if (!window.CassieMemory || typeof window.CassieMemory.sparks !== 'function') {
    const streak = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
    return `<div class="hub-today hub-today-one"><button type="button" class="hub-w" data-hub="streak"><i>${HUB_ICON.streak}</i><b>${streak}</b><span>day streak</span><em>See progress</em></button></div>`;
  }
  const sp = window.CassieMemory.sparks(), streak = window.CassieMemory.stats().streak;
  const C = 163.4, off = Math.round(C * (1 - sp.pct) * 10) / 10;
  const ring = `<svg class="goal-ring" viewBox="0 0 60 60" aria-hidden="true"><circle class="goal-track" cx="30" cy="30" r="26"/><circle class="goal-val${sp.met ? ' goal-done' : ''}" cx="30" cy="30" r="26" stroke-dasharray="${C}" stroke-dashoffset="${off}"/></svg>`;
  const centre = `<span class="goal-centre"><b>${sp.today}</b><small>of ${sp.goal}</small></span>`;
  const sub = sp.met ? 'Goal done today' : `${Math.max(0, sp.goal - sp.today)} Sparks to go`;
  const frz = sp.freezes ? `<span class="goal-frz" aria-label="${sp.freezes} streak ${sp.freezes === 1 ? 'freeze' : 'freezes'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5"/></svg>${sp.freezes}</span>` : ''; // (a snowflake line icon: a freeze)
  const RW = window.CassieRewards;
  // the streak's flame: a new colour at day 7, 14, 30, 60 and 100, and a little bigger every day
  const flame = RW ? RW.flameFor(streak, Math.round(24 + RW.sizeFor(Math.max(1, streak)) * 18)) : HUB_ICON.streak;
  const awards = RW ? `<button type="button" class="hub-awards" data-hub="awards" aria-label="My awards: ${RW.earnedCount()} of ${RW.AWARDS.length} earned"><span class="aw-medal">${RW.medalFront(RW.AWARDS[2], false)}</span><span class="goal-meta"><b>Awards</b><small>${RW.earnedCount()} of ${RW.AWARDS.length}</small></span></button>` : '';
  return `<div class="hub-today">
    <button type="button" class="hub-goal${sp.met ? ' is-met' : ''}" data-hub="goal" aria-label="Daily goal: ${sp.today} of ${sp.goal} Sparks">
      <span class="goal-dial">${ring}${centre}</span>
      <span class="goal-meta"><b>Daily goal</b><small>${sub}</small></span>
    </button>
    <button type="button" class="hub-w hub-w-streak" data-hub="streak"><i class="${RW ? 'hub-flame' : ''}">${flame}</i><b>${streak}</b><span>day streak</span>${frz}</button>
    ${awards}
  </div>`;
}

// the bell: what's waiting today (cards due, the focus timer, your streak, today's lab)
let hubRemindOpen = false;
var hubMoreOpen = (() => { try { return sessionStorage.getItem('cassie.moreTools') === '1'; } catch (e) { return false; } })(); // (More tools tapped: all of them for the rest of this visit)
// the bell's dot and name: cards due, or a plan reminder (v246)
function hubBellMark(bell, due) {
  const a = planAsk();
  if (due || a) bell.insertAdjacentHTML('beforeend', '<i class="hub-dot" aria-hidden="true"></i>');
  bell.setAttribute('aria-label', `Reminders${due ? `: ${due} ${due === 1 ? 'card' : 'cards'} due` : ''}${a ? `${due ? ',' : ':'} a plan reminder` : ''}`);
}
function hubReminders(due, streak) {
  const box = document.createElement('div');
  box.className = 'hub-remind' + (hubRemindOpen ? ' open' : ''); // (Home is redrawn often on a phone: the open state lives in hubRemindOpen)
  box.setAttribute('role', 'region'); box.setAttribute('aria-label', 'Reminders');
  const rows = [
    ['cards', HUB_ICON.cards, due ? `${due} ${due === 1 ? 'card' : 'cards'} to review` : 'No cards due', due ? 'Review now' : 'Make cards'],
    ['timer', HUB_ICON.timer, 'Focus timer', 'Start a focus session'],
    ['streak', HUB_ICON.streak, `${streak} day streak`, streak ? 'Keep it going today' : 'Start one today'],
    ['lab', HUB_ICON.lab, 'Today’s lab', 'Open Learn'],
  ];
  box.innerHTML = '<h2 class="hub-h">Reminders</h2>' + rows.map(([a, i]) => `<button type="button" class="hub-chat" data-hub="${a}"><i>${i}</i><span><b></b><small></small></span>${HUB_ICON.go}</button>`).join('');
  box.querySelectorAll('.hub-chat').forEach((b, k) => { b.querySelector('b').textContent = rows[k][2]; b.querySelector('small').textContent = rows[k][3]; });
  const ask = planAsk(); if (ask) box.querySelector('.hub-h').insertAdjacentElement('afterend', planAskRow(ask)); // (the plan reminder first)
  return box;
}
// the phone's Today's Lab: a big live preview, the lab's name and subject, and a play button
function hubTodayLab() {
  const id = todayLab(), [nm, subj, min] = LAB_INFO[id] || [id, 'Science', 10];
  const card = document.createElement('section');
  card.className = 'hub-tlab'; card.dataset.w = 'tlab';
  card.setAttribute('aria-label', 'Today’s Lab');
  card.innerHTML = `<canvas class="hub-tlab-pv" data-pv="${id}" aria-hidden="true"></canvas>
    <div class="hub-tlab-info"><span class="hub-tlab-tag">Today’s Lab</span><b></b><small></small></div>
    <button type="button" class="hub-tlab-go" data-hub="today"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg></button>`;
  card.querySelector('b').textContent = nm;
  card.querySelector('small').textContent = `${subj} · about ${min} min`;
  card.querySelector('.hub-tlab-go').setAttribute('aria-label', `Open today’s lab: ${nm}`);
  return card;
}
// the live previews on the phone's Home (labs/previews.js, loaded only when Home shows on a phone)
let hubPv = null;
function hubPreviews(el) {
  const cvs = [...el.querySelectorAll('canvas[data-pv]')];
  if (!cvs.length) return;
  if (!hubPv) hubPv = import('./labs/previews.js?v=366').catch(() => null);
  const three = isSubscriber(); // (Plus and Pro: real-looking 3D, like the labs; Free: the flat drawings)
  hubPv.then((m) => { if (m) cvs.forEach((cv) => { if (cv.isConnected) m.preview(cv, cv.dataset.pv, { three }); }); });
}
// Home's top, on the phone and the computer: Lessons for the student's level (the note says which, from the first
// questions), the focus timer (its minutes edited right here) and Flashcards; then the exam plans, then Today's Lab
const TIMER_LIMITS = { focus: [5, 90], brk: [1, 30] };
function homeTop({ desk = false } = {}) {
  const top = document.createElement('section');
  top.className = 'home-top'; top.setAttribute('aria-label', 'Start here');
  const due = window.CassieCards ? window.CassieCards.dueCount() : 0, all = window.CassieCards ? window.CassieCards.count() : 0;
  // the computer's timer is the dashboard's (renderDeskTimer keeps it and the top bar's pill right), a phone's is Home's (renderHubTimer)
  const timer = desk
    ? `<div class="ht-go ht-show"><i>${HUB_ICON.timer}</i><b class="dk-time" aria-live="off">25:00</b><small class="dk-mode">Focus</small><span class="ht-tbtns"><button type="button" class="dk-tstop" data-dk="tstop" aria-label="Stop and reset the timer">${DESK_ICON.stop}</button><button type="button" class="dk-tgo" data-dk="tgo" aria-label="Start the focus timer">${DESK_ICON.play}</button></span></div>`
    : `<button type="button" class="ht-go hub-timer" data-hub="timer"><i>${HUB_ICON.timer}</i><b>25:00</b><span>Focus</span><em>Start</em></button>`;
  top.innerHTML = `<div class="ht-row">
      <div class="ht-tile ht-lessons" data-w="lessons"><button type="button" class="ht-go" data-ht="lessons"><i>${LESSONS_ICON}</i><b>Lessons</b><small>Made for your level</small></button></div>
      <div class="ht-tile ht-timer${desk ? ' ht-dtimer' : ''}" data-w="timer">${timer}
        <button type="button" class="ht-edit" aria-expanded="false" aria-controls="ht-set" aria-label="Edit the timer minutes">Edit</button></div>
      <div class="ht-tile ht-cards" data-w="cards"><button type="button" class="ht-go" data-ht="cards"><i>${HUB_ICON.cards}</i><b>Flashcards</b><small></small></button></div>
    </div>
    <form class="ht-set" id="ht-set" aria-label="Timer minutes" hidden>
      <label>Focus <input type="number" name="focus" min="${TIMER_LIMITS.focus[0]}" max="${TIMER_LIMITS.focus[1]}" inputmode="numeric" required> min</label>
      <label>Break <input type="number" name="brk" min="${TIMER_LIMITS.brk[0]}" max="${TIMER_LIMITS.brk[1]}" inputmode="numeric" required> min</label>
      <button type="submit" class="ht-save">Save times</button>
    </form>
    <p class="ht-note"></p>`;
  const grade = (state.profile && state.profile.grade) || '';
  top.querySelector('.ht-note').textContent = grade ? `Organized for your level: ${grade}, from your first questions. Change it in Settings, You.` : 'Pick your level in Settings, You, and your lessons follow it.';
  if (letShown()) {
    const go = top.querySelector('.ht-lessons .ht-go'), cnt = letCourseCount();
    go.dataset.ht = 'letcourse'; go.querySelector('b').textContent = 'Board exams';
    go.querySelector('small').textContent = cnt ? `${cnt[1]}: ${cnt[0]} ${cnt[0] === 1 ? 'topic' : 'topics'} done · Continue` : 'Lessons and simulations';
  }
  top.querySelector('.ht-cards small').textContent = due ? `${due} ${due === 1 ? 'card' : 'cards'} due` : all ? 'All done for today' : 'Review and make cards';
  // the minutes, edited right here: the same times the timer panel uses (state.pomo)
  const edit = top.querySelector('.ht-edit'), form = top.querySelector('.ht-set');
  edit.addEventListener('click', () => {
    const open = form.hidden; form.hidden = !open; edit.setAttribute('aria-expanded', String(open));
    if (open) { const now = Object.assign({ focus: 25, brk: 5 }, state.pomo || {}); form.focus.value = now.focus; form.brk.value = now.brk; form.focus.focus(); }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const clamp = (k) => Math.min(TIMER_LIMITS[k][1], Math.max(TIMER_LIMITS[k][0], Math.round(+form[k].value || 0)));
    if (window.CassiePomo) window.CassiePomo.set({ focus: clamp('focus'), brk: clamp('brk') });
    form.hidden = true; edit.setAttribute('aria-expanded', 'false'); edit.focus();
    renderHubTimer(); renderDeskTimer();
  });
  // (on each tile, not on this section: the tiles may move into Home's widget grid)
  top.querySelectorAll('[data-ht]').forEach((t) => t.addEventListener('click', () => { if (t.dataset.ht === 'lessons') openLessons(); else if (t.dataset.ht === 'letcourse') openLetCourse(); else hubAct('cards'); }));
  top.append(examSection(), hubTodayLab());
  requestAnimationFrame(() => hubPreviews(top.closest('.hub, .desk') || top)); // (Today's Lab may sit among Home's widgets by now)
  return top;
}
function buildHub({ ideas = false, phone = false } = {}) {
  const p = state.profile || {};
  const name = (p.name || '').trim().split(/\s+/)[0];
  const chats = state.chats.filter((c) => c.messages && c.messages.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const cardsAll = window.CassieCards ? window.CassieCards.count() : 0, due = window.CassieCards ? window.CassieCards.dueCount() : 0;
  const returning = chats.length > 0 || cardsAll > 0 || examsNow().length > 0 || Object.keys(state.progress || {}).length > 0;
  const el = document.createElement('div');
  el.className = 'hub' + (returning ? '' : ' hub-empty');
  const ideasBtn = ideas ? '<button type="button" class="home-ideas"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l1.9 5.6c.2.6.7 1.1 1.3 1.3L20.8 11l-5.6 1.9c-.6.2-1.1.7-1.3 1.3L12 19.8l-1.9-5.6c-.2-.6-.7-1.1-1.3-1.3L3.2 11l5.6-1.9c.6-.2 1.1-.7 1.3-1.3z"/></svg>Ideas to get started</button>' : '';
  if (!returning) {
    el.innerHTML = `<div class="hub-bot" aria-hidden="true"></div>
      <h1 class="hub-hi">Hello${name ? ', <span class="hub-name"></span>' : ''}!<small>What are we studying today?</small></h1>${ideasBtn}
      <div class="hub-cards">
        <button type="button" id="home-ask" class="hub-card" data-hub="ask"><i>${HUB_ICON.ask}</i><b>Ask a question</b><small>Cassie explains it step by step</small></button>
        <button type="button" class="hub-card" data-hub="cards"><i>${HUB_ICON.cards}</i><b>Make flashcards</b><small>From any answer, or write your own</small></button>
      </div>
      <button type="button" class="hub-go" data-hub="start">Start studying</button>
      <section class="hub-sec hub-sec-new" data-w="streak"><h2 class="hub-h">Today</h2>${sparksToday()}</section>`; // (v275: the daily goal, the streak and the awards, from the first day)
  } else {
    el.innerHTML = `<button type="button" id="home-ask" class="hub-ask" data-hub="ask">${HUB_ICON.ask}<span>Ask Cassie anything…</span></button>${ideasBtn}
      <section class="hub-sec" data-w="streak"><h2 class="hub-h">Today</h2>
      ${sparksToday()}</section>
      <section class="hub-sec" data-w="continue"><h2 class="hub-h">Continue</h2>
      <div class="hub-recent"></div></section>
      <section class="hub-sec" data-w="quick"><h2 class="hub-h">Quick actions</h2>
      <div class="hub-quick">${goalFirst(HOME_EXAMPLES.map((ex, i) => [ex, i]), (x) => x[0].label).map(([ex, i]) => (HUB_BOXED.test(ex.label) ? '' : `<button type="button" class="hub-q" data-hub="tool:${i}"><svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-ia="${ex.ia}">${ex.icon}</svg><span></span></button>`)).join('')}</div></section>`;
    el.querySelectorAll('.hub-q').forEach((q) => { q.querySelector('span').textContent = HOME_EXAMPLES[+q.dataset.hub.slice(5)].label; });
    const wk = weekCard(); wk.dataset.w = 'week'; el.querySelector('[data-w="streak"]').after(wk); // (the week, under Today; the exam plans are at the top)
    const list = el.querySelector('.hub-recent');
    chats.slice(0, 3).forEach((c) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'hub-chat'; b.dataset.hub = 'chat:' + c.id;
      b.innerHTML = `<i>${HUB_ICON.chat}</i><span><b></b><small></small></span>${HUB_ICON.go}`;
      b.querySelector('b').textContent = c.title || deriveTitle(c.messages) || 'Chat';
      const n = c.messages.length; b.querySelector('small').textContent = `${n} message${n === 1 ? '' : 's'} · ${hubAgo(c.updatedAt)}`;
      list.appendChild(b);
    });
    if (!chats.length) list.innerHTML = '<p class="hub-none">Your chats with Cassie show up here.</p>';
  }
  el.querySelectorAll('.hub-name').forEach((s) => { s.textContent = name; });
  // the header on top, the bell's reminders just under it
  const streakNow = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
  const hero = hubHero(name, returning, due, phone), remind = hubReminders(due, streakNow);
  const boxes = document.createElement('div');
  boxes.className = 'hub-boxes'; boxes.dataset.w = 'tools';
  // a brand-new student sees their 4 most useful tools (what they came for first); the rest are one tap away
  const allBoxes = goalFirst(HUB_BOXES, (x) => x[0]), boxHtml = ([a, t, line, icon]) => `<button type="button" class="hub-box" data-hub="${a}"><i>${icon}</i><b>${t}</b><small>${line}</small></button>`;
  const goals = (state.helpWith || []).some((g) => GOAL_TOOLS[g]);
  const fewer = (!returning || (phone && goals)) && !hubMoreOpen && allBoxes.length > 4;
  boxes.innerHTML = (fewer ? allBoxes.slice(0, 4) : allBoxes).map(boxHtml).join('') + (fewer ? `<button type="button" class="hub-more" aria-expanded="false">More tools <small>${allBoxes.length - 4} more</small></button>` : '');
  // one thing leads on a phone's Home: what they came for (the first goal box), else the ask box
  if (phone) { const lead = goals ? boxes.querySelector('.hub-box') : el.querySelector('#home-ask'); if (lead) lead.classList.add('hub-lead'); }
  const moreBtn = boxes.querySelector('.hub-more');
  if (moreBtn) moreBtn.addEventListener('click', () => {
    hubMoreOpen = true;
    try { sessionStorage.setItem('cassie.moreTools', '1'); } catch (e) { /* this visit only */ }
    moreBtn.remove();
    boxes.insertAdjacentHTML('beforeend', allBoxes.slice(4).map(boxHtml).join(''));
    const next = boxes.querySelectorAll('.hub-box')[4]; if (next) next.focus({ preventScroll: true });
  });
  if (phone) { // a phone: the header, the top (Lessons, timer, Flashcards, exams, Today's Lab), then Today, Continue, the boxes and Quick actions
    el.prepend(hero, remind, homeTop());
    const quick = el.querySelector('[data-w="quick"]');
    if (quick) quick.before(boxes); else el.append(boxes);
  } else el.prepend(hero, remind, homeTop(), boxes);
  const bell = hero.querySelector('.hub-bell');
  bell.setAttribute('aria-expanded', String(hubRemindOpen));
  hubBellMark(bell, due);
  bell.addEventListener('click', () => { hubRemindOpen = remind.classList.toggle('open'); bell.setAttribute('aria-expanded', String(hubRemindOpen)); });
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-hub]'); if (b) hubAct(b.dataset.hub); });
  const ib = el.querySelector('.home-ideas'); if (ib) ib.addEventListener('click', () => showTools());
  // Cassie, large, at rest: breathing and blinking now and then (still with Reduce Motion), in her seasonal outfit
  // like the chat's Cassie (v273), and she says hello by the clock
  try { hubBot = window.CassieBot.create(el.querySelector('.hub-bot'), { state: 'idle', pokeable: true, accessory: cassieSeasonal() }); hubHello(el.querySelector('.hub-bot')); } catch (e) { hubBot = null; /* the words still work */ }
  if (phone) el.append(calWidget()); // (v225: the Calendar, as a widget)
  if (phone && returning) el.append(...homeExtras()); // (v281: Scratchpad, Due for review, Now playing, Streak tier, Jump back in)
  homeWidgets(el, 'phone');
  setTimeout(renderHubTimer, 0);
  return el;
}
function renderHub(host) { if (!host) return; host.replaceChildren(buildHub({ phone: true })); } // (the phone's Home tab)
// (v273) Home's Cassie says hello by the clock, with the student's first name: one line each time Home is built,
// gone after about 5 seconds; a tap on her says another. The bubble opens to the side with room.
var hubBot = null, hubHelloTimer = 0, hubHelloLast = ""; // (var: dressCassie can run before this line does)
const HUB_HELLO = [
  [5, 12, ['Good morning, {name}!', 'Morning, {name}. Ready when you are.']],
  [12, 18, ['Good afternoon, {name}!', 'Back at it, {name}?']],
  [18, 23, ['Good evening, {name}!', 'Evening study, {name}?']],
  [23, 29, ['Up late, {name}?', 'Burning the midnight oil, {name}?']], // (23:00 to 4:59)
];
function hubHelloLine() {
  const h = new Date().getHours(), hr = h < 5 ? h + 24 : h, name = firstName();
  const set = (HUB_HELLO.find(([a, b]) => hr >= a && hr < b) || HUB_HELLO[0])[2];
  const pick = set.filter((l) => l !== hubHelloLast), line = pick[Math.floor(Math.random() * pick.length)] || set[0];
  hubHelloLast = line;
  return name ? line.replace('{name}', name) : line.replace(', {name}', '');
}
function hubHello(host) {
  if (!host) return;
  const say = document.createElement('div'); say.className = 'hub-say'; say.hidden = true; host.append(say);
  const show = () => {
    if (!say.isConnected) return;
    let line = hubHelloLine(); if (line === say.textContent) line = hubHelloLine(); // (never the line already showing)
    say.textContent = line; say.hidden = false; say.classList.remove('hs-left');
    if (say.getBoundingClientRect().right > innerWidth - 8) say.classList.add('hs-left');
    clearTimeout(hubHelloTimer); hubHelloTimer = setTimeout(() => { say.hidden = true; }, 5000);
  };
  setTimeout(show, 500);
  host.addEventListener('click', show);
}

/* ---------- Podcast mode: Jessica and Chris talk through your notes (about 3 minutes) ----------
   Cassie writes a short two person script from the notes only, then it plays line by line in the
   studio voices (/speak), with the transcript, Back, Pause, Skip, speed and a download. No daily limit:
   it comes out of the account's monthly studio voice (Free 7,500, Plus 15,000, Pro 30,000 characters);
   guests sign in for it. Shown before: what it costs. */
// (v256) the student picks the length; the script and the voice cost scale with it
const POD_MINUTES = [3, 5, 10];
function podMinutes() { const m = +state.podMinutes; return POD_MINUTES.includes(m) ? m : 3; }
const podWordRange = (min) => [min * 130, min * 150]; // (about 130 to 150 spoken words a minute)
const podChars = (min) => min * 900; // (about 900 characters of voice a minute; ~2700 for 3 minutes)
function podPrompt(text, min = podMinutes()) {
  const [lo, hi] = podWordRange(min);
  return `Write a podcast script, about ${min} minutes (${lo} to ${hi} words), where two study friends, Jessica and Chris, talk through these notes for a student reviewing for an exam.\n`
    + 'Use ONLY what is in the notes. If something is not in them, do not say it, and never invent numbers, names or dates.\n'
    + 'Plain everyday words and short turns of 1 to 3 sentences. Jessica explains; Chris asks what a student would ask and adds a memory trick when it fits.\n'
    + `Make it fill the whole ${min} minutes: go through the notes in order and cover every main point, do not stop early.\n`
    + 'Start with a one line welcome that names the topic, and end with a recap of the 3 most important points. No dashes.\n'
    + 'Reply with ONLY JSON, no other text: {"lines":[{"who":"Jessica","say":"..."},{"who":"Chris","say":"..."}]}\n\n'
    + 'Notes:\n"""\n' + String(text).slice(0, 12000) + '\n"""';
}
// the reply → lines (JSON, or "Jessica: ..." lines as a fallback), each short enough for one voice clip
function parsePodcast(reply) {
  const s = String(reply || '').replace(/```(?:json)?/gi, '');
  let lines = [];
  try { const j = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); lines = (j.lines || []).map((l) => ({ who: /chris/i.test(l.who) ? 'Chris' : 'Jessica', say: String(l.say || '') })); }
  catch (e) { lines = s.split('\n').map((l) => /^\s*\**(Jessica|Chris)\**\s*:\s*(.+)/i.exec(l)).filter(Boolean).map((m) => ({ who: /chris/i.test(m[1]) ? 'Chris' : 'Jessica', say: m[2] })); }
  return lines.map((l) => ({ who: l.who, say: noDashes(l.say.replace(/\s+/g, ' ').trim()).slice(0, 650) })).filter((l) => l.say).slice(0, 40);
}
// Podcast my notes (v224): two sources first, side by side: Upload notes (the files Cassie already reads) or Pick from
// Cassie (the student's own notes and chats, searchable, one or more); then what Jessica and Chris will use; then the
// usual podcast sheet (openPodcast). Nothing new is sent anywhere until Make my podcast, as before.
const POD_KIND_NAME = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', txt: 'text', md: 'Markdown' };
const POD_TEXT_MAX = 24000; // (about 4,000 words: the script is 3 minutes, so more would not be used anyway)
const podWords = (t) => (String(t).match(/\S+/g) || []).length;
const podIsNotes = (c) => /^Summarize this into clean study notes/i.test(String(((c.messages || []).find((m) => m.role === 'user') || {}).content || ''));
const podChatText = (c) => (c.messages || []).filter((m) => m.role === 'assistant').map((m) => String(m.content || '').trim()).filter(Boolean).join('\n\n');
const podChats = () => (state.chats || []).filter((c) => podChatText(c)).sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
function openPodcastSources() {
  if (podKept && podKept.show()) return; // (v349: a podcast still loaded: back to it, not to picking notes again)
  document.querySelector('.pod-sheet')?.remove();
  const w = document.createElement('div');
  w.className = 'plus-sheet pod-sheet pod-src-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'pod-src-h');
  w.innerHTML = `<div class="plus-card pod-card">
    <span class="plus-kicker">Podcast</span>
    <h3 id="pod-src-h">Podcast from my notes</h3>
    <p class="plus-why">Pick what Jessica and Chris talk through.</p>
    <div class="pod-src" role="group" aria-label="Where your notes come from">
      <button type="button" class="pod-src-btn" data-src="upload" aria-pressed="false"><b>Upload notes</b><small>PDF, Word, PowerPoint, text or Markdown</small></button>
      <button type="button" class="pod-src-btn" data-src="pick" aria-pressed="false"><b>Pick from Cassie</b><small>Your study notes and chats</small></button>
    </div>
    <div class="pod-body"></div>
    <div class="pod-use" hidden></div>
    <p class="pod-status" aria-live="polite"></p>
    <div class="plus-actions"><button type="button" class="plus-go pod-next" hidden>Use these notes</button><button type="button" class="plus-ok pod-x">Not now</button></div></div>`;
  const body = w.querySelector('.pod-body'), use = w.querySelector('.pod-use'), status = w.querySelector('.pod-status'), next = w.querySelector('.pod-next');
  let chosen = null; // { title, text, parts: [[title, words]] }
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.querySelector('.pod-x').addEventListener('click', close);
  w.addEventListener('click', (e) => { if (e.target === w) close(); });
  const pressed = (src) => w.querySelectorAll('.pod-src-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === src)));
  // what will be used: each title with its length, and the total
  function choose(c) {
    chosen = c && c.text.trim() ? c : null;
    use.hidden = !chosen; next.hidden = !chosen;
    if (!chosen) { use.replaceChildren(); return; }
    const total = chosen.parts.reduce((n, p) => n + p[1], 0);
    use.innerHTML = '<b class="pod-use-h">Jessica and Chris will use</b><ul></ul><small class="pod-use-total"></small>';
    chosen.parts.forEach(([t, n]) => { const li = document.createElement('li'); li.textContent = `${t} (${n.toLocaleString('en-PH')} words)`; use.querySelector('ul').appendChild(li); });
    use.querySelector('.pod-use-total').textContent = total > podWords(chosen.text.slice(0, POD_TEXT_MAX)) ? `About ${podWords(chosen.text.slice(0, POD_TEXT_MAX)).toLocaleString('en-PH')} of ${total.toLocaleString('en-PH')} words: the first part, enough for a 3 minute podcast.` : `${total.toLocaleString('en-PH')} words in all.`;
  }
  // 1. Upload notes: the readers Cassie already has
  function upload() {
    pressed('upload'); body.replaceChildren(); choose(null); status.textContent = '';
    const inp = document.createElement('input');
    inp.type = 'file'; inp.accept = '.pdf,.docx,.pptx,.txt,.md,application/pdf,text/plain,text/markdown'; inp.className = 'pod-file'; inp.hidden = true;
    body.appendChild(inp);
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0]; if (!f) return;
      const ext = (f.name.match(/\.([a-z0-9]+)$/i) || [])[1] || '', type = /^(jpe?g|png|gif|webp|heic|bmp)$/i.test(ext) ? 'photos of' : ext ? `.${ext.toLowerCase()}` : 'these';
      status.textContent = `Reading ${f.name}…`;
      try {
        const doc = await readDocument(f); if (!doc.text || !doc.text.trim()) throw new Error('empty');
        status.textContent = '';
        choose({ title: f.name.replace(/\.[a-z0-9]+$/i, ''), text: doc.text, parts: [[f.name, podWords(doc.text)]] });
      } catch (e) {
        choose(null);
        status.textContent = e && e.message === 'empty'
          ? `Cassie couldn’t find any words in ${f.name}. If it’s a scan or a photo, try a PDF, Word, PowerPoint, text or Markdown file with the words in it.`
          : `Cassie can’t read ${type} files for a podcast yet. Try a PDF, Word, PowerPoint, text or Markdown file.`;
      }
    });
    inp.click();
  }
  // 2. Pick from Cassie: the student's notes and chats, newest first, searchable, one or more
  function pick() {
    pressed('pick'); choose(null); status.textContent = '';
    const list = podChats();
    if (!list.length) {
      // (v283) Cassie, in her headphones, with the first move
      const e = CassieErrors.empty({ title: 'No notes yet', text: 'Make study notes from a topic or a file, and they show up here.', action: 'Make study notes', onAction: () => { close(); const ex = HOME_EXAMPLES.find((x) => x.label === 'Make study notes'); if (ex) runTool(ex); } });
      e.classList.add('pod-none'); e.querySelector('.es-go').classList.add('pod-make-notes');
      body.replaceChildren(cassieEmpty(e, 'notes'));
      return;
    }
    body.innerHTML = '<input type="search" class="pod-q" placeholder="Search your notes and chats" aria-label="Search your notes and chats" autocomplete="off"><ul class="pod-list" role="list"></ul><p class="pod-none-found" hidden>Nothing matches that.</p>';
    const ul = body.querySelector('.pod-list'), picked = new Set();
    list.forEach((c) => {
      const li = document.createElement('li');
      const when = new Date(c.updatedAt || c.createdAt || Date.now()).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
      li.innerHTML = '<label class="pod-item"><input type="checkbox"><span><b></b><small></small></span></label>';
      li.dataset.id = c.id; li.dataset.find = `${c.title || ''} ${podChatText(c).slice(0, 2000)}`.toLowerCase();
      li.querySelector('b').textContent = c.title || deriveTitle(c.messages) || 'Chat';
      li.querySelector('small').textContent = `${podIsNotes(c) ? 'Study notes' : 'Chat'} · ${when}`;
      li.querySelector('input').addEventListener('change', (e) => {
        if (e.target.checked) picked.add(c.id); else picked.delete(c.id);
        const cs = list.filter((x) => picked.has(x.id));
        choose(cs.length ? { title: cs.length === 1 ? (cs[0].title || 'Your notes') : `${cs.length} of your notes`, text: cs.map((x) => `${x.title || 'Notes'}\n\n${podChatText(x)}`).join('\n\n'), parts: cs.map((x) => [x.title || 'Chat', podWords(podChatText(x))]) } : null);
      });
      ul.appendChild(li);
    });
    body.querySelector('.pod-q').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase(); let n = 0;
      ul.querySelectorAll('li').forEach((li) => { li.hidden = !!q && !li.dataset.find.includes(q); if (!li.hidden) n++; });
      body.querySelector('.pod-none-found').hidden = n > 0;
    });
  }
  w.querySelector('[data-src="upload"]').addEventListener('click', upload);
  w.querySelector('[data-src="pick"]').addEventListener('click', pick);
  next.addEventListener('click', () => { if (chosen) openPodcast(chosen.text.slice(0, POD_TEXT_MAX), chosen.title); });
  document.body.appendChild(w);
  w.querySelector('.pod-src-btn').focus({ preventScroll: true });
}
function openPodcast(text, title) {
  if (podKept) podKept.end(); // (a new podcast: the old one stops)
  document.querySelector('.pod-sheet')?.remove();
  const CV = window.CassieVoice;
  // the studio voice state is cached from the last check; re-read it here, and (below) refresh it on open
  // when the student is signed in, so a stale "guest" from before sign-in never blocks a real account
  let left = CV && CV.studio.known() ? CV.studio.left() : null;
  let guest = !!(CV && CV.studio.guest && CV.studio.guest());
  const w = document.createElement('div');
  w.className = 'plus-sheet pod-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'pod-h');
  w.innerHTML = `<div class="plus-card pod-card">
    <span class="plus-kicker">Podcast</span>
    <h3 id="pod-h"></h3>
    <p class="plus-why">Jessica and Chris talk it through, using only what’s in it. Listen on the way to school, or while doing chores.</p>
    <div class="pod-len-group"><span class="pod-len-l">How long?</span><div class="pod-len appx-seg" id="pod-len" role="group" aria-label="Podcast length"></div></div>
    <ul class="pod-facts"><li class="pod-cost"></li><li class="pod-allow"></li></ul>
    <p class="pod-status" aria-live="polite"></p>
    <div class="plus-actions"><button type="button" class="plus-go pod-go">Make my podcast</button><button type="button" class="plus-ok pod-x">Not now</button></div></div>`;
  w.querySelector('#pod-h').textContent = title;
  let max = CV && CV.studio.max ? CV.studio.max() : 0;
  const voiceOkFor = (min) => !guest && !!(SERVER && CV && CV.studio.on() && (left == null || left >= podChars(min)));
  let voiceOk = voiceOkFor(podMinutes());
  const lenBox = w.querySelector('#pod-len');
  lenBox.innerHTML = POD_MINUTES.map((m) => `<button type="button" data-min="${m}" aria-pressed="${m === podMinutes()}">${m} min</button>`).join('');
  const refreshCost = () => {
    const min = podMinutes(); voiceOk = voiceOkFor(min);
    lenBox.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.min === min)));
    w.querySelector('.pod-cost').textContent = guest ? 'Podcasts use Cassie’s studio voice, which isn’t available for guests. Sign in (it’s free) to make one.'
      : voiceOk ? `It uses about ${podChars(min).toLocaleString('en-PH')} characters of Cassie’s voice${left != null ? `, and you have ${left.toLocaleString('en-PH')} left this month` : ''}.`
      : `You don’t have enough of Cassie’s voice left this month${left != null ? ` (${left.toLocaleString('en-PH')} left)` : ''}, so you get the script to read.`;
  };
  const applyGuest = () => { lenBox.hidden = guest; w.querySelector('.pod-len-l').hidden = guest; const g = w.querySelector('.pod-go'); if (g) g.textContent = guest ? 'Sign in' : 'Make my podcast'; };
  lenBox.addEventListener('click', (e) => { const b = e.target.closest('button[data-min]'); if (!b) return; state.podMinutes = +b.dataset.min; save(); refreshCost(); });
  refreshCost(); applyGuest();
  // signed in but the cached state says guest (or is unknown): check again with the account's token, so a
  // stale guest from before sign-in self-heals and the real plan's voice shows
  if (SERVER && CV && authToken() && (guest || !CV.studio.known())) {
    CV.studio.refresh().then(() => {
      left = CV.studio.known() ? CV.studio.left() : null;
      guest = !!(CV.studio.guest && CV.studio.guest());
      max = CV.studio.max ? CV.studio.max() : 0;
      if (w.isConnected) { refreshCost(); applyGuest(); }
    }).catch(() => {});
  }
  w.querySelector('.pod-allow').textContent = `No daily limit: podcasts come out of your monthly voice${max ? ` (${max.toLocaleString('en-PH')} characters on your plan)` : ''}.`;
  const go = w.querySelector('.pod-go'), status = w.querySelector('.pod-status');
  let player = null;
  // (v349) closed while it plays: the student's choice (in the player): keep playing in a small floating player
  // (the sheet is kept, so opening Podcast again comes back to it), or stop. Not playing: it stops as before.
  const close = () => {
    document.removeEventListener('keydown', onKey, true);
    if (!player) player = w._player || null; // (the player made in this sheet)
    if (player && player.playing() && state.podClose !== 'stop') {
      w.hidden = true;
      podKept = { el: w, show() { w.hidden = false; podFloat(null); document.addEventListener('keydown', onKey, true); return true; }, end() { player.stop(); w.remove(); podKept = null; podFloat(null); } };
      podFloat(player, title); return;
    }
    if (player) player.stop();
    w.remove(); if (podKept && podKept.el === w) podKept = null; podFloat(null);
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.querySelector('.pod-x').addEventListener('click', close);
  w.addEventListener('click', (e) => { if (e.target === w) close(); });
  go.addEventListener('click', async () => {
    if (guest) { close(); openAuth({ mode: 'signup' }); return; }
    if (!canChat()) { close(); openSettings(); return; }
    const goDone = busyButton(go, 'Writing the script…'); status.textContent = '';
    try {
      const lines = parsePodcast(await askCassie([{ role: 'user', content: podPrompt(text, podMinutes()) }]));
      if (lines.length < 2) throw new Error('no script');
      track('feature', 'podcast');
      w.querySelector('.pod-facts').remove(); go.remove(); w.querySelector('.plus-why').remove(); status.textContent = '';
      w.querySelector('.pod-x').textContent = 'Close';
      player = podPlayer(w.querySelector('.pod-card'), lines, title, voiceOk);
    } catch (e) { goDone(); status.textContent = 'Cassie couldn’t write the podcast. Check your connection, then try again.'; }
  });
  document.body.appendChild(w);
  go.focus({ preventScroll: true });
}
// the player: the transcript (tap a line to play from it), Back, Play or Pause, Skip, speed, Download
function podPlayer(card, lines, title, voiceOk) {
  const box = document.createElement('div');
  box.className = 'pod-player';
  box.innerHTML = `<ol class="pod-lines"></ol>
    <div class="pod-ctrl" role="group" aria-label="Podcast controls"><button type="button" data-p="back" aria-label="Back one line"><svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 5v14"/><path d="M18 6l-8 6 8 6z"/></svg></button><button type="button" class="pod-play" data-p="play" aria-label="Play"><svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5l12 7-12 7z"/></svg></button><button type="button" data-p="skip" aria-label="Skip to the next line"><svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 5v14"/><path d="M6 6l8 6-8 6z"/></svg></button><button type="button" class="pod-speed" data-p="speed" aria-label="Speed 1x">1x</button><button type="button" class="pod-dl" data-p="dl">Download</button></div>
    <p class="pod-note" role="status"></p>`;
  const ol = box.querySelector('.pod-lines'), note = box.querySelector('.pod-note'), playBtn = box.querySelector('.pod-play');
  // (v349) what closing does while it plays: the student picks, and it is kept for next time
  const when = document.createElement('div'); when.className = 'pod-when'; when.setAttribute('role', 'group'); when.setAttribute('aria-label', 'When I close the podcast');
  when.innerHTML = '<span>When I close it:</span><div class="appx-seg"><button type="button" data-close="float">Keep playing</button><button type="button" data-close="stop">Stop</button></div>';
  const paintWhen = () => when.querySelectorAll('[data-close]').forEach((b) => { const on = (state.podClose === 'stop' ? 'stop' : 'float') === b.dataset.close; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  when.addEventListener('click', (e) => { const b = e.target.closest('[data-close]'); if (!b) return; state.podClose = b.dataset.close; save(); paintWhen(); });
  paintWhen(); note.before(when);
  lines.forEach((l, i) => { const li = document.createElement('li'); li.dataset.i = i; li.className = 'pod-line pod-' + l.who.toLowerCase(); li.innerHTML = '<b></b><span></span>'; li.querySelector('b').textContent = l.who; li.querySelector('span').textContent = l.say; li.tabIndex = 0; ol.appendChild(li); });
  card.insertBefore(box, card.querySelector('.plus-actions'));
  const audio = new Audio(), clips = new Map(), urls = [];
  let at = 0, playing = false, rate = 1, stopped = false;
  const clip = (i) => {
    if (!clips.has(i)) clips.set(i, fetch(SERVER + '/speak', { method: 'POST', headers: chatHeaders(), body: JSON.stringify({ text: lines[i].say, voice: lines[i].who === 'Chris' ? 'man' : 'woman', uid: installId() }) })
      .then((r) => { if (!r.ok) throw Object.assign(new Error('voice ' + r.status), { why: r.headers.get('x-speak') || '' }); return r.blob(); }));
    const p = clips.get(i); p.catch(() => {}); return p;
  };
  const mark = () => ol.querySelectorAll('.pod-line').forEach((li) => { const on = +li.dataset.i === at; li.classList.toggle('on', on); if (on) li.setAttribute('aria-current', 'true'); else li.removeAttribute('aria-current'); });
  const setPlay = (on) => { playing = on; playBtn.innerHTML = on ? '<svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 5v14M16 5v14"/></svg>' : '<svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5l12 7-12 7z"/></svg>'; playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play'); };
  const rest = (e) => { setPlay(false); note.textContent = e && e.why === 'guest' ? CassieErrors.say('voice_signin') : e && e.why === 'mine' ? CassieErrors.say('voice_mine', { date: 'the 1st' }) : e && e.why === 'day' ? CassieErrors.say('voice_today') : e && e.why === 'month' ? CassieErrors.say('voice_resting', { date: 'next month' }) : CassieErrors.say('voice_typing'); };
  function play(i) {
    if (stopped || i < 0) return;
    if (i >= lines.length) { setPlay(false); nowPlaying.clear(np); return; }
    at = i; mark();
    const li = ol.querySelector(`[data-i="${i}"]`); if (li) li.scrollIntoView({ block: 'nearest' });
    if (!voiceOk) { rest(null); return; }
    setPlay(true);
    clip(i).then((blob) => {
      if (stopped || at !== i) return;
      const u = URL.createObjectURL(blob); urls.push(u);
      audio.src = u; audio.playbackRate = rate;
      audio.play().catch(() => setPlay(false));
      if (i + 1 < lines.length) clip(i + 1); // (the next one downloads while this one plays)
    }, rest);
  }
  audio.addEventListener('ended', () => { if (playing) play(at + 1); });
  // (v281) Now playing on Home: this podcast, while it plays or is paused
  const np = {
    title: `${title} podcast`,
    playing: () => playing,
    progress: () => (at + (audio.duration ? Math.min(1, audio.currentTime / audio.duration) : 0)) / lines.length,
    toggle() { box.querySelector('[data-p="play"]').click(); },
    seek(sec) {
      if (sec < 0 && audio.currentTime < 2 && at > 0) { play(at - 1); return; }
      if (sec > 0 && audio.duration && audio.currentTime + sec >= audio.duration) { if (at + 1 < lines.length) play(at + 1); return; }
      audio.currentTime = Math.max(0, audio.currentTime + sec);
    },
    stop() { stopped = true; audio.pause(); setPlay(false); },
  };
  ['play', 'pause', 'timeupdate'].forEach((ev) => audio.addEventListener(ev, () => { if (nowPlaying.cur === np) nowPlaying.tell(); }));
  audio.addEventListener('play', () => { if (nowPlaying.cur !== np && !stopped) nowPlaying.set(np); });
  box.addEventListener('click', (e) => {
    const li = e.target.closest('.pod-line'); if (li) { play(+li.dataset.i); return; }
    const b = e.target.closest('[data-p]'); if (!b) return;
    const k = b.dataset.p;
    if (k === 'play') { if (playing) { audio.pause(); setPlay(false); } else if (audio.src && !audio.ended && audio.currentTime > 0) { audio.play(); setPlay(true); } else play(at); }
    else if (k === 'back') play(Math.max(0, at - 1));
    else if (k === 'skip') play(Math.min(lines.length - 1, at + 1));
    else if (k === 'speed') { rate = rate === 1 ? 1.25 : rate === 1.25 ? 1.5 : 1; audio.playbackRate = rate; b.textContent = rate + 'x'; b.setAttribute('aria-label', `Speed ${rate}x`); }
    else if (k === 'dl') {
      const script = () => downloadBlob(`${title} podcast.txt`, new Blob([lines.map((l) => `${l.who}: ${l.say}`).join('\n\n')], { type: 'text/plain' }));
      if (!voiceOk) { script(); return; }
      const dlDone = busyButton(b, 'Getting the audio ready…');
      Promise.all(lines.map((_, i) => clip(i)))
        .then((blobs) => { dlDone(); const ty = (blobs.find((x) => x && x.type) || {}).type || 'audio/mpeg', ext = /wav/.test(ty) ? 'wav' : /ogg|opus/.test(ty) ? 'ogg' : /mp4|aac|m4a/.test(ty) ? 'm4a' : 'mp3'; downloadBlob(`${title} podcast.${ext}`, new Blob(blobs, { type: ty })); b.textContent = 'Download the audio'; }, (e2) => { dlDone(); rest(e2); voiceOk = false; b.textContent = 'Download the script'; })
        .finally(() => { b.disabled = false; });
    }
  });
  ol.addEventListener('keydown', (e) => { const li = e.target.closest('.pod-line'); if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); play(+li.dataset.i); } });
  mark();
  if (!voiceOk) rest(null);
  // (v351) say what Download gives: the audio when the voices are on, else only the words (and why)
  { const dl = box.querySelector('[data-p="dl"]'); if (dl) { dl.textContent = voiceOk ? 'Download the audio' : 'Download the script'; dl.setAttribute('aria-label', voiceOk ? 'Download the podcast as an audio file' : 'Download the podcast script (the audio needs Cassie’s studio voice)'); } }
  const self = { playing: () => playing && !stopped, toggle: () => box.querySelector('[data-p="play"]').click(), stop() { stopped = true; audio.pause(); audio.removeAttribute('src'); urls.forEach((u) => URL.revokeObjectURL(u)); nowPlaying.clear(np); } };
  // (v349) the page closing (the tab, the window, the app) always stops it: no voice left talking with no page
  const bye = () => self.stop(); window.addEventListener('pagehide', bye, { once: true });
  const sheet = card.closest('.pod-sheet'); if (sheet) sheet._player = self;
  ['play', 'pause'].forEach((ev) => audio.addEventListener(ev, () => document.dispatchEvent(new CustomEvent('cassie-podfloat'))));
  return self;
}
// (v349) the podcast kept after its sheet was closed (podKept), and its small floating player: the title, Play or
// Pause, Open (back to the full player) and Stop
let podKept = null;
function podFloat(player, title) {
  let el = document.querySelector('.pod-float');
  if (!player) { if (el) el.remove(); document.removeEventListener('cassie-podfloat', podFloat.paint || (() => {})); return; }
  if (!el) {
    el = document.createElement('div'); el.className = 'pod-float'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Podcast player');
    el.innerHTML = '<span class="pf-ic" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg></span><button type="button" class="pf-open"><b></b><small>Tap to open</small></button><button type="button" class="pf-play"></button><button type="button" class="pf-stop" aria-label="Stop the podcast"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>';
    document.body.appendChild(el);
  }
  el.querySelector('b').textContent = title || 'Podcast';
  const paint = () => { const on = player.playing(); const b = el.querySelector('.pf-play'); b.innerHTML = on ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>' : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5z"/></svg>'; b.setAttribute('aria-label', on ? 'Pause' : 'Play'); };
  podFloat.paint = paint; document.addEventListener('cassie-podfloat', paint); paint();
  el.querySelector('.pf-play').onclick = () => { player.toggle(); setTimeout(paint, 50); };
  el.querySelector('.pf-open').onclick = () => { if (podKept) podKept.show(); };
  el.querySelector('.pf-stop').onclick = () => { if (podKept) podKept.end(); else { player.stop(); podFloat(null); } };
}

/* ---------- Home on a computer: a study dashboard ----------
   A greeting with Ask Cassie and Add my notes, four numbers (questions this week, cards learned, the streak,
   exam readiness), the study chart for this week, the next thing to do, the exam plans, recent chats, the
   readiness gauge and the focus timer. Only what's saved: an empty card says what will show up there. */
const DESK_ICON = {
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 16L16 8M9 8h7v7"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5h3v14H8zM13 5h3v14h-3z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2.5"/></svg>',
  book: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5zM5 19.5A1.5 1.5 0 0 0 6.5 21H19M9 7h6"/></svg>',
};
// questions asked in chats touched in the last 7 days (the same number You shows)
function questionsThisWeek() {
  const week = Date.now() - 7 * 864e5;
  return state.chats.reduce((n, c) => n + (c.messages || []).filter((m) => m.role === 'user' && (m.at || c.updatedAt || 0) >= week).length, 0);
}
// what was studied each day this week (quiz answers, cards moved up, mistakes fixed, plan tasks done)
function studyDays() {
  const today = phDay(), from = weekStart(today);
  return Array.from({ length: 7 }, (_, i) => {
    const day = dayAdd(from, i), d = (state.progress || {})[day] || {};
    return { day, n: (+d.answered || 0) + (+d.cardsUp || 0) + (+d.fixed || 0) + (+d.tasks || 0), today: day === today, later: day > today };
  });
}
// the next exam task not done yet (today's first), and its plan
function nextExamTask() {
  const today = phDay();
  for (const e of activeExams().slice().sort((a, b) => (a.date < b.date ? -1 : 1))) {
    for (const d of e.days || []) {
      if (d.date < today) continue;
      const t = d.tasks.find((x) => !x.done);
      if (t) return { e, t, day: d.date };
    }
  }
  return null;
}
const nearestExam = () => activeExams().filter((e) => e.date >= phDay()).sort((a, b) => (a.date < b.date ? -1 : 1))[0] || null;
function deskGauge(pct) {
  // a half circle: the track, then the part done (pathLength 100, so the dash is the percent)
  return `<svg class="dk-gauge-svg" viewBox="0 0 200 110" aria-hidden="true"><path class="dk-gauge-track" d="M20 100a80 80 0 0 1 160 0" pathLength="100"/><path class="dk-gauge-fill" d="M20 100a80 80 0 0 1 160 0" pathLength="100" stroke-dasharray="${pct} 100"/></svg>`;
}
function deskHome() {
  const p = state.profile || {}, name = (p.name || '').trim().split(/\s+/)[0];
  const chats = state.chats.filter((c) => c.messages && c.messages.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const cardsLearned = (state.cards || []).filter((c) => (c.box || 0) >= 4).length;
  const due = window.CassieCards ? window.CassieCards.dueCount() : 0;
  const streak = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
  const asked = questionsThisWeek(), ex = nearestExam(), ready = ex ? examReadiness(ex) : null;
  const w = weekData();
  const el = document.createElement('div');
  el.className = 'desk desk-home';
  el.innerHTML = `
    <header class="dk-head">
      <div class="dk-hello"><div><h1 class="dk-title"></h1><p class="dk-sub">Everything you’re studying, in one calm place. <button type="button" class="home-ideas dk-ideas">Ideas to get started</button></p></div></div>
      <div class="dk-acts"><button type="button" class="dk-btn dk-solid hub-lead" data-dk="ask">${DESK_ICON.plus}Ask Cassie</button><button type="button" class="dk-btn dk-line" data-dk="notes">${DESK_ICON.file}Add my notes</button></div>
    </header>
    <section class="dk-stats" aria-label="This week in numbers">
      <article class="dk-stat dk-stat-main" data-w="asked"><h2>Questions this week</h2><b>${asked}</b><small>${asked ? 'Asked in your chats' : 'Ask Cassie anything to start'}</small><button type="button" class="dk-up" data-dk="chats" aria-label="Open your chats">${DESK_ICON.up}</button></article>
      <article class="dk-stat" data-w="learned"><h2>Cards learned</h2><b>${cardsLearned}</b><small>${due ? `${due} ${due === 1 ? 'card' : 'cards'} to review today` : (state.cards || []).length ? 'Nothing to review today' : 'Make flashcards from any answer'}</small><button type="button" class="dk-up" data-dk="cards" aria-label="Open flashcards">${DESK_ICON.up}</button></article>
      <article class="dk-stat" data-w="streak"><h2>Day streak</h2><div class="dk-streak">${window.CassieRewards ? window.CassieRewards.flameFor(streak, 28) : ''}<b>${streak}</b></div><small>${w.now.days ? `${w.now.days} ${w.now.days === 1 ? 'day' : 'days'} studied this week, last week ${w.last.days}` : 'Study today to start one'}</small>${window.CassieRewards ? `<button type="button" class="dk-awards" data-dk="awards">My awards, ${window.CassieRewards.earnedCount()} of ${window.CassieRewards.AWARDS.length}</button>` : ''}<button type="button" class="dk-up" data-dk="progress" aria-label="See your progress">${DESK_ICON.up}</button></article>
      <article class="dk-stat" data-w="readiness"><h2>Exam readiness</h2><b>${ready && ready.tried ? ready.pct + '%' : ex ? '0%' : 'None'}</b><small class="dk-ready-note"></small><button type="button" class="dk-up" data-dk="plan" aria-label="See your study plan">${DESK_ICON.up}</button></article>
    </section>
    <div class="dk-grid">
      <section class="dk-card dk-chart" data-w="week" aria-labelledby="dk-chart-h"><h2 id="dk-chart-h">Study this week</h2><p class="dk-note">Quiz answers, cards moved up, mistakes fixed and plan tasks done, each day.</p><div class="dk-bars" role="list"></div></section>
      <section class="dk-card dk-next" data-w="next" aria-labelledby="dk-next-h"><h2 id="dk-next-h">Next up</h2></section>
      <section class="dk-card dk-plans" data-w="plans" aria-labelledby="dk-plans-h"><div class="dk-card-head"><h2 id="dk-plans-h">My exam plans</h2><button type="button" class="dk-pill" data-dk="newplan">${DESK_ICON.plus}New plan</button></div><ul class="dk-list"></ul></section>
      <section class="dk-card dk-chats" data-w="chats" aria-labelledby="dk-chats-h"><div class="dk-card-head"><h2 id="dk-chats-h">Recent chats</h2>${chats.length ? '<button type="button" class="dk-pill" data-dk="chats">See all</button>' : ''}</div><ul class="dk-list"></ul></section>
      <section class="dk-card dk-ready" data-w="ready" aria-labelledby="dk-ready-h"><h2 id="dk-ready-h">Exam readiness</h2></section>
    </div>`;
  el.querySelector('.dk-head').after(homeTop({ desk: true }));
  el.querySelector('.dk-title').textContent = name ? `Hi, ${name}` : 'Hi there';
  el.querySelector('.dk-ready-note').textContent = ex ? `${ex.name}, ${dayGap(phDay(), ex.date) === 0 ? 'today' : `in ${dayGap(phDay(), ex.date)} ${dayGap(phDay(), ex.date) === 1 ? 'day' : 'days'}`}` : 'Plan an exam to see it';
  // the chart: a rounded bar a day, today marked, days with nothing striped
  const days = studyDays(), top = Math.max(1, ...days.map((d) => d.n));
  el.querySelector('.dk-bars').innerHTML = days.map((d) => {
    const h = d.n ? Math.max(18, Math.round((d.n / top) * 100)) : 100;
    const label = `${dayName(d.day, { weekday: 'long' })}: ${d.n} ${d.n === 1 ? 'thing' : 'things'} studied`;
    return `<div class="dk-bar${d.n ? '' : ' dk-bar-none'}${d.today ? ' dk-bar-today' : ''}" role="listitem" aria-label="${label}">${d.today && d.n ? `<span class="dk-bubble">${d.n}</span>` : ''}<i style="height:${h}%"></i><small>${dayName(d.day, { weekday: 'narrow' })}</small></div>`;
  }).join('');
  // next up: the next task of the nearest plan
  const nx = nextExamTask(), next = el.querySelector('.dk-next');
  if (nx) {
    const left = dayGap(phDay(), nx.day);
    next.insertAdjacentHTML('beforeend', `<p class="dk-next-what"></p><p class="dk-note dk-next-when"></p><button type="button" class="dk-btn dk-solid dk-wide" data-dk="nexttask">${DESK_ICON.play}Start studying</button>`);
    next.querySelector('.dk-next-what').textContent = taskLabel(nx.t);
    next.querySelector('.dk-next-when').textContent = `${left === 0 ? 'Today' : left === 1 ? 'Tomorrow' : dayName(nx.day)} · ${nx.e.name}`;
  } else next.append(cassieEmpty(CassieErrors.empty({ title: activeExams().length ? 'All caught up' : 'No plan yet', text: activeExams().length ? 'Every task so far is done. Nice work.' : 'Tell Cassie your exam and she plans it day by day.', action: activeExams().length ? '' : 'Plan an exam', onAction: () => openExamSheet() }), activeExams().length ? 'caught' : 'plan'));
  // the exam plans
  const plans = el.querySelector('.dk-plans .dk-list');
  activeExams().forEach((e, i) => {
    const li = document.createElement('li'), r = examReadiness(e);
    li.innerHTML = `<button type="button" class="dk-row" data-dk="plan" data-id="${e.id}"><i class="dk-dot dk-c${i % 4}" aria-hidden="true">${DESK_ICON.book}</i><span><b></b><small></small></span></button>`;
    li.querySelector('b').textContent = e.name;
    li.querySelector('small').textContent = `Exam day: ${dayName(e.date)}${r && r.tried ? ` · ${r.pct}% ready` : ''}`;
    plans.appendChild(li);
  });
  if (!activeExams().length) plans.replaceWith(cassieEmpty(CassieErrors.empty({ title: 'No exam plans', text: 'Tell Cassie your exam and she plans it day by day.', action: 'Plan an exam', onAction: () => openExamSheet() }), 'plan'));
  // recent chats
  const list = el.querySelector('.dk-chats .dk-list');
  chats.slice(0, 4).forEach((c) => {
    const li = document.createElement('li'), n = c.messages.length;
    li.innerHTML = `<button type="button" class="dk-row" data-dk="chat:${c.id}"><i class="dk-dot" aria-hidden="true">${HUB_ICON.chat}</i><span><b></b><small></small></span></button>`;
    li.querySelector('b').textContent = c.title || deriveTitle(c.messages) || 'Chat';
    li.querySelector('small').textContent = `${n} message${n === 1 ? '' : 's'} · ${hubAgo(c.updatedAt)}`;
    list.appendChild(li);
  });
  if (!chats.length) list.replaceWith(cassieEmpty(CassieErrors.empty({ title: 'No chats yet', text: 'Your chats with Cassie show up here.', action: 'Ask Cassie', onAction: () => deskAct('ask') }), 'chats'));
  // readiness: the nearest exam, as a half circle
  const rd = el.querySelector('.dk-ready');
  if (ex) {
    const pct = ready && ready.tried ? ready.pct : 0;
    rd.insertAdjacentHTML('beforeend', `<div class="dk-gauge" role="img">${deskGauge(pct)}<b>${pct}%</b></div><p class="dk-note dk-center"></p>`);
    rd.querySelector('.dk-gauge').setAttribute('aria-label', `${pct}% ready for ${ex.name}`);
    rd.querySelector('.dk-center').textContent = ready && ready.tried ? `${ex.name}: ${ready.tried} of ${ready.total} topics practised` : `${ex.name}: take a quiz on a topic to start`;
    if (!(ready && ready.tried)) { const q = document.createElement('button'); q.type = 'button'; q.className = 'dk-btn dk-solid dk-wide dk-ready-go'; q.textContent = 'Take a quiz'; q.addEventListener('click', () => startQuizOn(ex.name)); rd.append(q); } // (v282: the move that fills it)
  } else rd.append(cassieEmpty(CassieErrors.empty({ title: 'Nothing to measure yet', text: 'Plan an exam, then practise its topics. Cassie shows how ready you are here.', action: 'Plan an exam', onAction: () => openExamSheet() }), 'measure'));
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-dk]'); if (b) deskAct(b.dataset.dk); });
  // (v223) the boxes Home shares with the phone (Today's Lab's play button) are data-hub: they open here too
  el.addEventListener('click', (e) => { const h = e.target.closest('[data-hub]'); if (h && el.contains(h)) hubAct(h.dataset.hub); });
  el.querySelector('.dk-ideas').addEventListener('click', () => showTools()); // (where every study tool lives: the sidebar)
  el.querySelector('.dk-grid').append(...homeExtras()); // (v281)
  homeWidgets(el, 'desk');
  setTimeout(renderDeskTimer, 0);
  return el;
}
function deskAct(act) {
  if (act === 'ask') { deskGo('chat'); return; }
  if (act === 'notes') { document.getElementById('file-input').click(); return; }
  if (act === 'chats') { deskGo('chats'); return; }
  if (act.startsWith('chat:')) { selectChat(act.slice(5)); guestNudge('Sign in so your chats are saved and you can reopen them from any device.'); return; }
  if (act === 'cards') { if (window.CassieCards) window.CassieCards.open(); guestNudge('Sign in so your flashcard decks and review are saved and follow you to every device.'); return; }
  if (act === 'newplan') { openExamSheet(); return; }
  if (act === 'nexttask') { const nx = nextExamTask(); if (nx) openExamTask(nx.t, nx.e); return; }
  if (act === 'plan' || act === 'progress') { deskGo(act); return; }
  if (act === 'awards') { if (window.CassieRewards) window.CassieRewards.openShelf(); return; }
  if (act === 'tgo') { document.getElementById('pomo-toggle').click(); renderDeskTimer(); return; }
  if (act === 'tstop') { document.getElementById('pomo-reset').click(); renderDeskTimer(); }
}
// the dashboard's timer card and the top bar's pill follow the focus timer
function renderDeskTimer() {
  const time = (document.getElementById('pomo-time') || {}).textContent || '25:00', mode = (document.getElementById('pomo-mode') || {}).textContent || 'Focus';
  const on = /pause/i.test((document.getElementById('pomo-toggle') || {}).textContent || '');
  const put = (el, t) => { if (el && el.textContent !== t) el.textContent = t; }; // (only real changes: no needless redraws)
  document.querySelectorAll('.dk-timer, .ht-dtimer').forEach((c) => {
    put(c.querySelector('.dk-time'), time);
    put(c.querySelector('.dk-mode'), mode);
    const go = c.querySelector('.dk-tgo'), label = on ? 'Pause the focus timer' : 'Start the focus timer';
    if (go.getAttribute('aria-label') !== label) { go.innerHTML = on ? DESK_ICON.pause : DESK_ICON.play; go.setAttribute('aria-label', label); }
  });
  const pill = document.getElementById('top-timer');
  if (pill) { if (pill.hidden === on) pill.hidden = !on; put(pill.querySelector('b'), time); put(pill.querySelector('span'), mode); }
}
setInterval(renderDeskTimer, 1000);
// the computer's sidebar pages and top bar (phones never show them)
function goHome() { deskGo('home'); }
function deskChrome() {
  const empty = !state.messages.length;
  // (the dashboard pages have no ask box; a chat, new or not, does)
  document.body.classList.toggle('desk-on', sideWide.matches && empty && !deskInChat());
  const drawing = isDrawChat();
  document.querySelectorAll('#side-nav [data-page]').forEach((b) => { const pg = b.dataset.page, on = (pg === deskPage && empty && pg !== 'chat') || (pg === 'chats' && ((!empty && !drawing) || (deskPage === 'chat' && empty))) || (pg === 'draw' && drawing && (!empty || deskPage === 'draw')); b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const ph = drawing ? 'What should Cassie draw?' : 'Ask Cassie a question…';
  if (promptInput.placeholder !== ph && /^(Ask Cassie a question…|What should Cassie draw\?.*)$/.test(promptInput.placeholder)) promptInput.placeholder = ph;
  routeSync();
  const so = document.querySelector('.side-nav [data-page="signout"]'); if (so) so.hidden = !(accountsOn() && authToken());
  const badge = document.querySelector('#side-nav [data-page="plan"] .side-badge'), n = dueToday();
  if (badge) { const t = n ? String(n) : ''; if (badge.textContent !== t) badge.textContent = t; badge.hidden = !n; document.querySelector('#side-nav [data-page="plan"]').setAttribute('aria-label', n ? `Study plan: ${n} ${n === 1 ? 'task' : 'tasks'} today` : 'Study plan'); }
  const p = state.profile || {}, name = (p.name || '').trim(), email = (state.account && state.account.email) || '';
  const me = document.getElementById('top-me');
  if (me) {
    me.querySelector('.top-av').textContent = (name || 'C')[0].toUpperCase();
    me.querySelector('b').textContent = name || 'You';
    me.querySelector('small').textContent = email || (accountsOn() ? 'Sign in' : 'Your settings');
    me.setAttribute('aria-label', `${name || 'You'}: ${email ? 'your account' : 'open your settings'}`);
  }
  planAskDots(); // (the bell's dot: cards due or a plan reminder)
}
setInterval(deskChrome, 2000);
(() => { // (Lessons in the computer's Menu, just after Study plan)
  const plan = document.querySelector('#side-nav [data-page="plan"]');
  if (!plan || document.querySelector('#side-nav [data-page="lessons"]')) return;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'side-tool'; b.dataset.page = 'lessons'; b.dataset.tip = 'Lessons';
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 0 4 20.5zM20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 1 1.5 1.5z"/></svg><span>Lessons</span>';
  plan.after(b);
})();
document.querySelectorAll('.side-nav [data-page]').forEach((b) => b.addEventListener('click', () => {
  const pg = b.dataset.page;
  if (pg === 'home') goHome();
  else if (pg === 'signout') signOutNow().then(deskChrome);
  else deskGo(pg);
  setTimeout(deskChrome, 0);
}));
/* The top bar's search: pages, tools and chats as you type; arrows and Enter, or a click */
const topQ = document.getElementById('top-q'), topResults = document.getElementById('top-results');
let topHits = [], topAt = 0;
function topSearchHits(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const pages = [['Home', () => deskGo('home')], ['Chats', () => deskGo('chats')], ['Study plan', () => deskGo('plan')], ['Calendar', () => deskGo('calendar')], ['Progress', () => deskGo('progress')], ['New chat', () => deskGo('chat')], ['Settings', () => openSettings('all')], ['Memory', () => document.getElementById('memory-btn').click()], ['Learn', () => document.getElementById('labs-btn').click()], ['Games', () => document.getElementById('games-btn').click()], ['Board', () => document.getElementById('board-btn').click()]]
    .map(([t, go]) => ({ t, kind: 'Page', go }));
  const tools = HOME_EXAMPLES.map((ex) => ({ t: ex.label, kind: 'Tool', go: () => { if (state.messages.length || deskPage !== 'chat') deskGo('chat'); runTool(ex); } }));
  const chats = state.chats.filter((c) => c.messages && c.messages.length).map((c) => ({ t: c.title || deriveTitle(c.messages) || 'Chat', kind: 'Chat', go: () => selectChat(c.id) }));
  return [...pages, ...tools, ...chats].filter((h) => h.t.toLowerCase().includes(q)).slice(0, 8);
}
function showTopResults() {
  topHits = topSearchHits(topQ.value); topAt = 0;
  topResults.innerHTML = topHits.length ? topHits.map((h, i) => `<li role="option" id="top-r${i}" aria-selected="${i === 0}"><span></span><small>${h.kind}</small></li>`).join('') : (topQ.value.trim() ? '<li class="top-none" role="presentation">Nothing matches. Ask Cassie instead?</li>' : '');
  topResults.querySelectorAll('[role="option"] span').forEach((sp, i) => { sp.textContent = topHits[i].t; });
  topResults.hidden = !topQ.value.trim();
  topQ.setAttribute('aria-expanded', String(!topResults.hidden));
  if (topHits.length) topQ.setAttribute('aria-activedescendant', 'top-r0'); else topQ.removeAttribute('aria-activedescendant');
}
function pickTop(i) { const h = topHits[i]; topQ.value = ''; showTopResults(); topQ.blur(); if (h) { deskCloseOthers({ Settings: 'settings', Memory: 'memory', Learn: 'labs', Games: 'labs', Board: 'board', Flashcards: 'cards' }[h.t] || ''); h.go(); } }
topQ.addEventListener('input', showTopResults);
topQ.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!topHits.length) return; e.preventDefault();
    topAt = (topAt + (e.key === 'ArrowDown' ? 1 : topHits.length - 1)) % topHits.length;
    topResults.querySelectorAll('[role="option"]').forEach((li, i) => li.setAttribute('aria-selected', String(i === topAt)));
    topQ.setAttribute('aria-activedescendant', 'top-r' + topAt);
  } else if (e.key === 'Enter') { e.preventDefault(); if (topHits.length) pickTop(topAt); }
  else if (e.key === 'Escape') { topQ.value = ''; showTopResults(); topQ.blur(); }
});
topResults.addEventListener('mousedown', (e) => { const li = e.target.closest('[role="option"]'); if (li) { e.preventDefault(); pickTop(+li.id.slice(5)); } });
topQ.addEventListener('blur', () => setTimeout(() => { topResults.hidden = true; topQ.setAttribute('aria-expanded', 'false'); }, 150));
document.addEventListener('keydown', (e) => { if (sideWide.matches && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); topQ.focus(); topQ.select(); } });
/* Computers: Labs, Games and the Board sit under Study tools, Settings and Memory under General (phones: the top bar) */
const APP_BTNS = ['labs-btn', 'games-btn', 'board-btn', 'memory-btn', 'settings-btn'].map((id) => { const b = document.getElementById(id); return { b, home: b.parentElement, next: b.nextElementSibling }; });
function placeApps() {
  const wide = sideWide.matches, apps = document.getElementById('side-apps'), general = document.getElementById('side-general');
  (wide ? APP_BTNS : [...APP_BTNS].reverse()).forEach(({ b, home, next }) => { // (back in reverse, so each one's neighbour is already home)
    if (wide) { (b.id === 'memory-btn' || b.id === 'settings-btn' ? general : apps)[b.id === 'settings-btn' ? 'prepend' : 'append'](b); b.classList.add('side-tool'); b.dataset.tip = b.querySelector('.app-label').textContent; }
    else { home.insertBefore(b, next && next.parentElement === home ? next : null); b.classList.remove('side-tool'); }
  });
  const mem = document.getElementById('memory-btn'), set = document.getElementById('settings-btn');
  if (wide && mem.previousElementSibling !== set) set.after(mem);
  // (v249) a phone's side menu: New chat first, then Menu (full width), and Memory is one of Menu's rows; the top bar
  // keeps Board only. A computer keeps its own order.
  const nc = document.getElementById('new-chat-btn'), menuBtn = document.getElementById('side-menu-toggle'), tools = document.getElementById('side-tools');
  mem.classList.toggle('side-mem', !wide); if (!wide) mem.classList.add('side-tool'); // (a computer: the loop above already made it a sidebar tool)
  if (!wide) { menuBtn.before(nc); tools.append(mem); }
  else if (nc.previousElementSibling !== tools) tools.after(nc);
}
placeApps();
sideWide.addEventListener('change', () => { placeApps(); deskChrome(); });
document.getElementById('top-timer').addEventListener('click', goHome);
// the top search is centred on the bar: it is told how wide the buttons on its right are, so it never slides under them
{ const acts = document.querySelector('.topbar-actions'), bar = acts && acts.closest('.topbar');
  if (acts && bar && window.ResizeObserver) new ResizeObserver(() => bar.style.setProperty('--top-act-w', Math.ceil(acts.getBoundingClientRect().width) + 'px')).observe(acts); }
document.getElementById('top-me').addEventListener('click', () => openSettings('profile'));
// the bell: today's reminders (the same list the phone's Home has)
const topBell = document.getElementById('top-bell'), topRemind = document.getElementById('top-remind');
function closeTopRemind() { topRemind.hidden = true; topBell.setAttribute('aria-expanded', 'false'); }
topBell.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!topRemind.hidden) { closeTopRemind(); return; }
  const due = window.CassieCards ? window.CassieCards.dueCount() : 0, streak = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
  const box = hubReminders(due, streak); box.classList.add('open');
  topRemind.replaceChildren(box); topRemind.hidden = false; topBell.setAttribute('aria-expanded', 'true');
  const first = topRemind.querySelector('button'); if (first) first.focus({ preventScroll: true });
});
topRemind.addEventListener('click', (e) => { const b = e.target.closest('[data-hub]'); if (b) { closeTopRemind(); hubAct(b.dataset.hub); } });
document.addEventListener('click', (e) => { if (!topRemind.hidden && !topRemind.contains(e.target)) closeTopRemind(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !topRemind.hidden) { closeTopRemind(); topBell.focus(); } });
/* The computer's pages (Study plan, Calendar, Progress) open where Home does, in an empty chat, so the
   Ask Cassie box stays under every page; the first question turns it back into a chat. */
// (the page is kept for this tab, so a reload stays where you were)
const DESK_KEY = 'cassie.deskPage';
var deskPage = 'home';
try { deskPage = sessionStorage.getItem(DESK_KEY) || 'home'; } catch (e) { /* this visit only */ }
const DESK_PAGES = { home: () => deskHome(), chat: () => deskChatStart(), chats: () => deskChats(), plan: () => deskPlan(), lessons: () => deskLessons(), calendar: () => deskCalendar(), progress: () => deskProgress(), draw: () => deskDrawStart() };
function setDeskPage(page) { deskPage = DESK_PAGES[page] ? page : 'home'; try { sessionStorage.setItem(DESK_KEY, deskPage); } catch (e) { /* ignore */ } }
/* (v322) Draw It: drawings and 3D models have their own place, below Chats. In a chat Cassie answers in words (no
   model is built under every answer); in Draw It whatever is asked is drawn, and a 3D model is built when it is asked
   for. "Draw a heart" typed in a chat opens a new Draw It chat and is drawn there. */
function isDrawChat(c = curChat()) { return false && !!c; } // (v333: no Draw It: every drawing is made in the chat it is asked in)
function chatPageOf() { return isDrawChat() ? 'draw' : 'chat'; }
function deskInChat() { return deskPage === 'chat' || deskPage === 'draw'; } // (a chat, new or not: the ask box shows)
function drawIcon(three) { return three ? '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>' : '<path d="M4 20l4-1 11-11-3-3L5 16z"/>'; }
function openDrawIt() {
  setDeskPage('draw');
  const cur = curChat();
  if (cur && cur.messages.length === 0) { cur.kind = 'draw'; state.messages = cur.messages; } // (the blank chat on screen becomes the drawing one)
  else {
    const blank = state.chats.find((c) => c.kind === 'draw' && !c.messages.length);
    const c = blank || makeChat('draw');
    if (!blank) state.chats.push(c);
    state.currentId = c.id; state.messages = c.messages;
  }
  resetQuizUi(); save(); renderHistory(); renderChatList(); closeSidebar(); deskChrome();
  promptInput.focus();
}
function drawIdeas() { return [['The human heart in 3D', 'show me the human heart in 3D'], ['How a volcano erupts', 'how does a volcano erupt'], ['Layers of the skin in 3D', 'show me the layers of the skin in 3D'], ['How a bicycle works', 'how does a bicycle work'], ['The water cycle', 'the water cycle'], ['The lungs in 3D', 'show me the lungs in 3D']]; }
function deskDrawStart() {
  const DRAW_IDEAS = drawIdeas(), el = document.createElement('div');
  el.className = 'desk desk-chat desk-draw';
  el.innerHTML = `<div class="dk-chat-hi"><h1 class="dk-title">What should I draw?</h1><p class="dk-sub">Ask for anything. Cassie draws it step by step with every part named, or builds it in 3D when you say 3D.</p>
    <div class="dk-ideas-row">${DRAW_IDEAS.map((d, i) => `<button type="button" class="dk-chip dk-idea" data-i="${i}"><svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${drawIcon(/3D/.test(d[0]))}</svg><span></span></button>`).join('')}</div>
    <div class="dk-draw-recent" hidden><h2 class="dk-draw-h">Your drawings</h2><div class="dk-ideas-row dk-draw-list"></div></div></div>`;
  el.querySelectorAll('.dk-idea').forEach((b) => { b.querySelector('span').textContent = DRAW_IDEAS[+b.dataset.i][0]; b.addEventListener('click', () => handleSend(DRAW_IDEAS[+b.dataset.i][1])); });
  const done = state.chats.filter((c) => c.kind === 'draw' && c.messages && c.messages.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 8);
  if (done.length) {
    const box = el.querySelector('.dk-draw-recent'), list = el.querySelector('.dk-draw-list'); box.hidden = false;
    done.forEach((c) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'dk-chip'; b.textContent = c.title || deriveTitle(c.messages) || 'Drawing'; b.addEventListener('click', () => { selectChat(c.id); setDeskPage('draw'); deskChrome(); }); list.appendChild(b); });
  }
  return el;
}
/* (v322) Every page has its own address, so a tab says where it is and Back and Forward work: askcassie.study/app
   is Home; /app/chats, /app/study-plan, /app/lessons, /app/calendar, /app/progress, /app/draw; a chat is /app/chat/<id>
   and a drawing chat /app/draw/<id>; /app/settings, /app/learn, /app/games, /app/board, /app/memory while one is open.
   (Cloudflare Pages serves app.html for every /app/... address: _redirects; app.html's <base href="/"> keeps its files
   where they are.) Only on those addresses: app.html opened by name (old links, the tests) keeps its own. */
function routeOn() { return /^\/app(\/|$)/.test(location.pathname); }
function routeTable() { return { home: '', chat: 'chat', chats: 'chats', plan: 'study-plan', lessons: 'lessons', calendar: 'calendar', progress: 'progress', draw: 'draw' }; }
function routeOverlay() {
  const R = document.documentElement, mem = document.getElementById('memory-panel');
  if (typeof settingsPanel !== 'undefined' && settingsPanel && !settingsPanel.hidden) return 'settings';
  if (R.classList.contains('board-open')) return 'board';
  if (R.classList.contains('labs-open')) { const l = document.querySelector('.labs'); return l && l.dataset.section === 'games' ? 'games' : 'learn'; }
  if (mem && !mem.hidden) return 'memory';
  return '';
}
function routeNow() {
  const ov = routeOverlay(); if (ov) return '/app/' + ov;
  const c = curChat(), R = document.documentElement;
  const onChat = sideWide.matches ? (state.messages.length > 0 || deskInChat()) : R.classList.contains('tab-chat');
  if (onChat && c && state.messages.length) return `/app/chat/${c.id}`;
  if (!sideWide.matches) return onChat ? (isDrawChat() ? '/app/draw' : '/app/chat') : '/app';
  const r = routeTable()[deskPage]; return '/app' + (r ? '/' + r : '');
}
let routeBusy = false, routeQueued = false, routeReady = false; // (ready once the address the app was opened at is read)
function routeSync() {
  if (!routeOn() || routeBusy || !routeReady) return;
  let p; try { p = routeNow(); } catch (e) { return; }
  if (p === location.pathname) return;
  try { history.pushState({ cassie: p }, '', p + location.search + location.hash); } catch (e) { /* ignore */ }
}
function routeLater() { if (!routeQueued) { routeQueued = true; requestAnimationFrame(() => { routeQueued = false; routeSync(); }); } }
// an address to its page (opening the app at it, or Back and Forward)
function routeOpen(path) {
  const seg = path.replace(/^\/app\/?/, '').split('/').filter(Boolean), first = seg[0] || '';
  const table = routeTable(), page = Object.keys(table).find((k) => table[k] === first);
  routeBusy = true;
  try {
    const ov = routeOverlay();
    if (ov && ov !== ({ learn: 'learn', games: 'games', settings: 'settings', board: 'board', memory: 'memory' })[first]) {
      if (ov === 'settings') closeSettings(); else if (ov === 'memory') closeMemory();
      else if (ov === 'board') { if (window.CassieSketch && window.CassieSketch.close) window.CassieSketch.close(); }
      else { const x = document.querySelector('.labs .labs-x'); if (x) x.click(); }
    }
    if ((first === 'chat' || first === 'draw') && seg[1] && state.chats.some((c) => c.id === seg[1] && c.messages.length)) {
      if (!sideWide.matches) { const t = document.querySelector('#tabbar [data-tab="chat"]'); if (t && !document.documentElement.classList.contains('tab-chat')) t.click(); }
      selectChat(seg[1]);
    } else if (first === 'settings') { if (settingsPanel.hidden) openSettings('profile'); }
    else if (first === 'learn' || first === 'games' || first === 'board' || first === 'memory') {
      if (routeOverlay() !== first) { const b = document.getElementById({ learn: 'labs-btn', games: 'games-btn', board: 'board-btn', memory: 'memory-btn' }[first]); if (b) b.click(); }
    } else if (page) {
      if (sideWide.matches) deskGo(page);
      else { const t = document.querySelector(`#tabbar [data-tab="${page === 'home' ? 'home' : 'chat'}"]`); if (t) t.click(); } // (v333: an old /app/draw opens the chat)
    }
  } catch (e) { /* the page stays as it is */ }
  routeBusy = false;
  try { history.replaceState({ cassie: 1 }, '', routeNow() + location.search + location.hash); } catch (e) { /* ignore */ }
}
// a new chat on a computer: a hello, a few ideas, and the ask box under it
function deskChatStart() {
  const el = document.createElement('div');
  el.className = 'desk desk-chat';
  const p = state.profile || {}, name = (p.name || '').trim().split(/\s+/)[0];
  el.innerHTML = `<div class="dk-chat-hi"><h1 class="dk-title"></h1><p class="dk-sub">Ask anything you’re studying. Cassie explains it step by step.</p>
    <div class="dk-ideas-row">${HOME_EXAMPLES.slice(0, 6).map((ex, i) => `<button type="button" class="dk-chip dk-idea" data-i="${i}"><svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-ia="${ex.ia}">${ex.icon}</svg><span></span></button>`).join('')}</div></div>`;
  el.querySelector('.dk-title').textContent = name ? `What are we studying, ${name}?` : 'What are we studying today?';
  el.querySelectorAll('.dk-idea').forEach((b) => { b.querySelector('span').textContent = HOME_EXAMPLES[+b.dataset.i].label; b.addEventListener('click', () => runTool(HOME_EXAMPLES[+b.dataset.i])); });
  return el;
}
/* Chats: every conversation as a card, newest first (like Fernly's Team page) */
let deskChatsFilter = 'all';
function deskChats() {
  const el = document.createElement('div');
  el.className = 'desk desk-chats';
  const all = state.chats.filter((c) => c.messages && c.messages.length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)); // (v333: drawings made in Draw It before are in the chats too)
  const week = Date.now() - 7 * 864e5;
  const FILTERS = [['all', 'All'], ['week', 'This week'], ['files', 'With files'], ['older', 'Older']];
  const keep = (c) => deskChatsFilter === 'all' || (deskChatsFilter === 'week' && (c.updatedAt || 0) >= week) || (deskChatsFilter === 'older' && (c.updatedAt || 0) < week) || (deskChatsFilter === 'files' && c.messages.some((m) => m.display && /\(attached:/.test(m.display)));
  const list = all.filter(keep);
  el.innerHTML = deskHeader('Chats', 'Every conversation with Cassie, newest first.', `<button type="button" class="dk-btn dk-solid" data-dk="ask">${DESK_ICON.plus}New chat</button>`)
    + `<div class="dk-filters"><div class="dk-chips" role="group" aria-label="Show">${FILTERS.map(([k, l]) => `<button type="button" class="dk-chip" data-f="${k}" aria-pressed="${k === deskChatsFilter}">${l}</button>`).join('')}</div><small class="dk-count"></small></div><div class="dk-chat-grid"></div>`;
  const grid = el.querySelector('.dk-chat-grid');
  list.forEach((c) => {
    const n = c.messages.length, first = (c.messages.find((m) => m.role === 'user') || {});
    const card = document.createElement('article');
    card.className = 'dk-card dk-chat-card';
    card.innerHTML = `<div class="dk-chat-top"><i class="dk-dot" aria-hidden="true">${HUB_ICON.chat}</i><span><b></b><small></small></span></div><p class="dk-note dk-chat-q"></p><div class="dk-chat-acts"><button type="button" class="dk-btn dk-solid dk-open">Open</button><button type="button" class="dk-btn dk-line dk-del">Delete</button></div>`;
    card.querySelector('b').textContent = c.title || deriveTitle(c.messages) || 'Chat';
    card.querySelector('small').textContent = `${n} message${n === 1 ? '' : 's'} · ${hubAgo(c.updatedAt)}`;
    card.querySelector('.dk-chat-q').textContent = String(first.display || first.content || '').replace(/\s+/g, ' ').slice(0, 140);
    card.querySelector('.dk-open').setAttribute('aria-label', `Open ${card.querySelector('b').textContent}`);
    card.querySelector('.dk-open').addEventListener('click', () => selectChat(c.id));
    card.querySelector('.dk-del').addEventListener('click', async () => { if (!(await askSure({ title: `Delete “${card.querySelector('b').textContent}”?`, text: 'Its messages go, and this can’t be undone.', yes: 'Delete chat', no: 'Keep chat' }))) return; state.chats = state.chats.filter((x) => x.id !== c.id); if (!state.chats.length) state.chats.push(makeChat()); if (!state.chats.some((x) => x.id === state.currentId)) { state.currentId = state.chats[0].id; state.messages = curChat().messages; } save(); renderChatList(); renderHistory(); });
    grid.appendChild(card);
  });
  if (!list.length) grid.replaceWith(cassieEmpty(CassieErrors.empty({ title: all.length ? 'No chats here' : 'No chats yet', text: all.length ? 'Nothing matches this filter.' : 'Ask Cassie anything and your chat shows up here.', action: all.length ? 'Show all chats' : 'Ask Cassie', onAction: () => { if (all.length) { deskChatsFilter = 'all'; renderHistory(); } else deskAct('ask'); } }), all.length ? 'filter' : 'chats'));
  el.querySelector('.dk-count').textContent = `${list.length} ${list.length === 1 ? 'chat' : 'chats'}`;
  el.querySelector('.dk-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { deskChatsFilter = b.dataset.f; renderHistory(); } });
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-dk="ask"]'); if (b) deskAct('ask'); });
  return el;
}
const KIND_NAME = { learn: 'Learn', quiz: 'Quiz', cards: 'Flashcards', mistakes: 'Mistakes', focus: 'Focus' };
// every exam task with its plan and day (newest plans included, closed ones left out)
function allExamTasks() {
  return activeExams().flatMap((e) => (e.days || []).flatMap((d) => d.tasks.map((t) => ({ t, e, day: d.date }))));
}
const dueToday = () => allExamTasks().filter((x) => x.day === phDay() && !x.t.done).length;
/* Study plan: every task from the exam plans as a board (Today, Coming up, Done), then the plans themselves */
let deskPlanFilter = 'all';
function deskPlan() {
  const el = document.createElement('div');
  el.className = 'desk desk-plan';
  const today = phDay(), weekEnd = dayAdd(weekStart(today), 6);
  const FILTERS = [['all', 'All'], ['today', 'Today'], ['quiz', 'Quizzes'], ['week', 'This week']];
  el.innerHTML = deskHeader('Study plan', 'Every task from your exam plans. Tap one to start it, or tick it when it’s done.', `<button type="button" class="dk-btn dk-solid" data-dk="newplan">${DESK_ICON.plus}New plan</button>`)
    + `<div class="dk-filters"><div class="dk-chips" role="group" aria-label="Show">${FILTERS.map(([k, l]) => `<button type="button" class="dk-chip" data-f="${k}" aria-pressed="${k === deskPlanFilter}">${l}</button>`).join('')}</div><small class="dk-count" aria-live="polite"></small></div>
    <div class="dk-board">${[['now', 'Today'], ['next', 'Coming up'], ['done', 'Done']].map(([k, l]) => `<section class="dk-col" data-col="${k}" aria-label="${l}"><h2>${l} <span class="dk-n"></span></h2><ul class="dk-col-list"></ul></section>`).join('')}</div>`;
  if (letShown()) { // (a board exam reviewee: Board exams, lessons and simulations)
    const cnt = letCourseCount(), b = document.createElement('button');
    b.type = 'button'; b.className = 'hub-chat dk-letc';
    b.innerHTML = `<i>${LESSONS_ICON}</i><span><b></b><small></small></span>${HUB_ICON.go}`;
    b.querySelector('b').textContent = 'Board exams: lessons and simulations';
    b.querySelector('small').textContent = cnt ? `${cnt[1]}: ${cnt[0]} ${cnt[0] === 1 ? 'topic' : 'topics'} done` : 'LET, CPALE, Civil Service, NCLEX-RN, IELTS and more: read each topic, quiz yourself, then simulate the exam';
    b.addEventListener('click', () => openLetCourse());
    el.querySelector('.dk-filters').before(b);
  }
  const keep = (x) => deskPlanFilter === 'all' || (deskPlanFilter === 'today' && x.day === today) || (deskPlanFilter === 'quiz' && x.t.kind === 'quiz') || (deskPlanFilter === 'week' && x.day <= weekEnd);
  const tasks = allExamTasks().filter(keep);
  const col = (x) => (x.t.done ? 'done' : x.day <= today ? 'now' : 'next');
  tasks.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).forEach((x) => {
    const li = document.createElement('li'), left = dayGap(today, x.day);
    li.className = 'dk-task' + (x.t.done ? ' done' : '');
    li.innerHTML = `<div class="dk-tags"><span class="dk-tag dk-k-${x.t.kind}"></span>${x.t.moved ? '<span class="dk-tag dk-moved">Moved</span>' : ''}</div><button type="button" class="dk-task-go"></button>
      <div class="dk-task-foot"><small></small><label class="ex-check"><input type="checkbox"><span class="ex-tick" aria-hidden="true"></span></label></div>`;
    li.querySelector('.dk-tag').textContent = KIND_NAME[x.t.kind] || 'Task';
    li.querySelector('.dk-task-go').textContent = taskLabel(x.t);
    li.querySelector('small').textContent = `${x.e.name} · ${left === 0 ? 'Today' : left === 1 ? 'Tomorrow' : dayName(x.day)}`;
    const box = li.querySelector('input');
    box.checked = !!x.t.done; box.setAttribute('aria-label', `Done: ${taskLabel(x.t)}`);
    box.addEventListener('change', () => { x.t.done = box.checked; progressAdd({ tasks: x.t.done ? 1 : -1 }); renderHistory(); });
    li.querySelector('.dk-task-go').addEventListener('click', () => openExamTask(x.t, x.e));
    el.querySelector(`[data-col="${col(x)}"] .dk-col-list`).appendChild(li);
  });
  el.querySelectorAll('.dk-col').forEach((c) => {
    const n = c.querySelectorAll('.dk-task').length;
    c.querySelector('.dk-n').textContent = n;
    // (v282) a filter that hides every task offers to show them all again
    const filtered = c.dataset.col !== 'done' && activeExams().length && deskPlanFilter !== 'all';
    if (!n) c.querySelector('.dk-col-list').replaceWith((!tasks.length && c.dataset.col === 'now' ? (x) => cassieEmpty(x, 'plan') : (x) => x)(CassieErrors.empty({ title: c.dataset.col === 'done' ? 'Nothing done yet' : 'Nothing here', text: c.dataset.col === 'done' ? 'Tick a task when it’s done and it moves here.' : activeExams().length ? 'No tasks for this filter.' : 'Make an exam plan and its tasks show up here.', action: filtered ? 'Show all tasks' : '', onAction: () => { deskPlanFilter = 'all'; renderHistory(); } })));
  });
  el.querySelector('.dk-count').textContent = `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} shown`;
  el.querySelector('.dk-chips').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { deskPlanFilter = b.dataset.f; renderHistory(); } });
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-dk="newplan"]'); if (b) openExamSheet(); });
  const plans = examSection(); // the plans in full: Your Exam Plan, its subject and topics, the whole plan, Delete
  plans.querySelectorAll('.hub-h').forEach((h) => { h.textContent = 'Your exam plans'; });
  el.appendChild(plans);
  return el;
}
/* Calendar: the month with exam days and tasks; Today and Coming up beside it */
/* ---------- Calendar: a day's own notes and labels (v225) ----------
   state.calItems: [{ id, day: 'YYYY-MM-DD', label, other, note, time, at, gone }]. A deleted item is kept as gone
   (for 60 days) so another device's copy doesn't bring it back; synced in accountData like the exam plans. */
const CAL_LABELS = [['quiz', 'Quiz'], ['exam', 'Exam'], ['assign', 'Assignment due'], ['project', 'Project'], ['reading', 'Reading'], ['other', 'Other']];
const CAL_NOTE_MAX = 200;
const calName = (it) => (it.label === 'other' ? (it.other || '').trim() || 'Other' : (CAL_LABELS.find((l) => l[0] === it.label) || [])[1] || 'Note');
const calItems = () => (state.calItems || []).filter((x) => x && !x.gone && x.day);
const calOn = (day) => calItems().filter((x) => x.day === day).sort((a, b) => (a.time || '99').localeCompare(b.time || '99'));
const calChip = (it) => `<span class="cal-ev cal-l-${escapeHtml(it.label)}"><i aria-hidden="true"></i>${escapeHtml(calName(it))}</span>`;
const calWhen = (day, o = { weekday: 'long', day: 'numeric', month: 'long' }) => { const d = new Date(day + 'T12:00:00Z'), f = (x) => d.toLocaleDateString('en-PH', { ...x, timeZone: 'UTC' }); return [o.weekday && f({ weekday: o.weekday }), o.day && f({ day: 'numeric' }), o.month && f({ month: o.month })].filter(Boolean).join(' '); };
const calTime = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
// everything on a day: the exam plans' exams and tasks (as before) and the student's own items
function calDay(day) {
  const out = [];
  activeExams().forEach((e) => { if (e.date === day) out.push({ kind: 'exam', name: `${e.name} exam`, what: `${e.name} exam`, plan: true }); }); // (its name: "Gen Chem finals exam")
  allExamTasks().forEach((x) => { if (x.day === day) out.push({ kind: x.t.kind, name: KIND_NAME[x.t.kind] || 'Task', what: taskLabel(x.t), plan: true, x }); });
  calOn(day).forEach((it) => out.push({ kind: it.label, name: calName(it), what: it.note || calName(it), own: it }));
  return out;
}
// what a screen reader hears: "Monday 3 November, 2 items: Quiz, Reading"
const calSays = (day, list) => `${calWhen(day)}, ${list.length ? `${list.length} ${list.length === 1 ? 'item' : 'items'}: ${list.map((x) => x.name).join(', ')}` : 'nothing yet'}`;
function calSave(item) {
  item.at = Date.now();
  const list = state.calItems = Array.isArray(state.calItems) ? state.calItems : [];
  const i = list.findIndex((x) => x.id === item.id); if (i >= 0) list[i] = item; else list.push(item);
  calTidy(); save(); calRefresh(); dressCassie(); // (a quiz or a graduation on the calendar can change her outfit)
}
function calDelete(id) {
  const it = (state.calItems || []).find((x) => x.id === id); if (!it) return;
  Object.assign(it, { gone: true, at: Date.now(), note: '', other: '' }); calTidy(); save(); calRefresh();
}
function calTidy() { const old = Date.now() - 60 * 864e5; state.calItems = (state.calItems || []).filter((x) => x && x.id && !(x.gone && x.at < old)).slice(-600); }
function calRefresh() {
  if (document.body.classList.contains('desk-on') && deskPage === 'calendar') renderHistory();
  refreshHub();
  document.querySelectorAll('.cal-full').forEach((f) => f._draw && f._draw());
  document.querySelectorAll('.cal-sheet').forEach((f) => f._draw && f._draw());
}
// a month's day cells: a button per day (44px or more), its items as small chips with their words, today ringed
function calCells(month, { max = 2 } = {}) {
  const today = phDay(), [y, m] = month.split('-').map(Number);
  const startDow = new Date(`${month}-01T00:00:00Z`).getUTCDay(), daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate(), cells = [];
  for (let i = 0; i < startDow; i++) cells.push('<div class="dk-day dk-day-out" aria-hidden="true"></div>');
  for (let d = 1; d <= daysIn; d++) {
    const day = `${month}-${String(d).padStart(2, '0')}`, list = calDay(day);
    const chips = list.slice(0, max).map((it) => (it.own ? calChip(it.own) : `<span class="dk-ev dk-k-${it.kind}${it.x && it.x.t.done ? ' done' : ''}">${escapeHtml(it.kind === 'exam' ? it.what : it.name)}</span>`)).join('') + (list.length > max ? `<span class="cal-more">+${list.length - max}</span>` : '');
    cells.push(`<button type="button" class="dk-day cal-cell${day === today ? ' dk-today' : ''}${list.some((it) => it.kind === 'exam' && it.plan) ? ' dk-examday' : ''}" data-cal-day="${day}" aria-label="${escapeHtml(calSays(day, list))}"${day === today ? ' aria-current="date"' : ''}><b>${d}</b>${chips}</button>`);
  }
  return cells.join('');
}
const CAL_LEGEND = () => `<p class="dk-legend dk-cal-legend">${[['exam', 'Exam day'], ...Object.entries(KIND_NAME)].map(([k, l]) => `<span class="dk-lg dk-k-${k}">${l}</span>`).join('')}${CAL_LABELS.map(([k, l]) => `<span class="cal-ev cal-l-${k}"><i aria-hidden="true"></i>${l}</span>`).join('')}</p>`;
// a day: what's on it, and adding, editing or deleting the student's own items
function openCalDay(day) {
  document.querySelector('.cal-sheet')?.remove();
  const w = document.createElement('div');
  w.className = 'plus-sheet cal-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'cal-day-h');
  w.innerHTML = `<div class="plus-card cal-card"><div class="cal-top"><h3 id="cal-day-h"></h3><button type="button" class="cal-x" aria-label="Close">×</button></div>
    <ul class="cal-list" role="list"></ul><p class="cal-empty">Nothing on this day yet.</p>
    <form class="cal-form" novalidate><h4 class="cal-form-h">Add to this day</h4>
      <div class="cal-labels" role="group" aria-label="Label">${CAL_LABELS.map(([k, l]) => `<button type="button" class="cal-lb cal-l-${k}" data-label="${k}" aria-pressed="false"><i aria-hidden="true"></i>${l}</button>`).join('')}</div>
      <label class="cal-other" hidden><span>Name it</span><input name="other" maxlength="30" autocomplete="off" placeholder="e.g. Club meeting"></label>
      <label class="cal-note"><span>Note <small class="cal-count">0 / ${CAL_NOTE_MAX}</small></span><textarea name="note" maxlength="${CAL_NOTE_MAX}" rows="2" placeholder="e.g. Chapters 3 and 4"></textarea></label>
      <label class="cal-time"><span>Time (optional)</span><input type="time" name="time"></label>
      <p class="cal-err" role="alert" hidden></p>
      <div class="plus-actions"><button type="submit" class="plus-go cal-save">Save note</button><button type="button" class="plus-ok cal-cancel" hidden>Cancel edit</button></div>
    </form></div>`;
  w.querySelector('#cal-day-h').textContent = calWhen(day);
  const form = w.querySelector('.cal-form'), err = w.querySelector('.cal-err'), other = w.querySelector('.cal-other'), note = form.note, count = w.querySelector('.cal-count');
  let label = '', editing = null;
  const setLabel = (k) => { label = k; w.querySelectorAll('.cal-lb').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.label === k))); other.hidden = k !== 'other'; };
  const reset = () => { editing = null; setLabel(''); form.reset(); count.textContent = `0 / ${CAL_NOTE_MAX}`; err.hidden = true; w.querySelector('.cal-form-h').textContent = 'Add to this day'; w.querySelector('.cal-cancel').hidden = true; };
  w.querySelectorAll('.cal-lb').forEach((b) => b.addEventListener('click', () => setLabel(label === b.dataset.label ? '' : b.dataset.label)));
  note.addEventListener('input', () => { count.textContent = `${note.value.length} / ${CAL_NOTE_MAX}`; });
  w.querySelector('.cal-cancel').addEventListener('click', reset);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = note.value.trim().slice(0, CAL_NOTE_MAX);
    if (!label && !text) { err.hidden = false; err.textContent = 'Pick a label or write a note first.'; return; }
    calSave({ ...(editing || { id: 'ci' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), day }), label: label || 'other', other: label === 'other' || !label ? (form.other.value.trim().slice(0, 30) || (label ? '' : 'Note')) : '', note: text, time: form.time.value || '' });
    reset();
  });
  w._draw = () => {
    const ul = w.querySelector('.cal-list'), list = calDay(day);
    ul.replaceChildren(); w.querySelector('.cal-empty').hidden = list.length > 0;
    list.forEach((it) => {
      const li = document.createElement('li'); li.className = 'cal-item';
      li.innerHTML = `<div class="cal-item-main">${it.own ? calChip(it.own) : `<span class="dk-ev dk-k-${escapeHtml(it.kind)}">${escapeHtml(it.name)}</span>`}<span class="cal-item-text"><b></b><small></small></span></div>`;
      li.querySelector('b').textContent = it.own ? (it.own.note || calName(it.own)) : it.what;
      li.querySelector('small').textContent = it.own ? [calTime(it.own.time), it.own.note ? '' : ''].filter(Boolean).join(' ') || 'Any time' : 'From your exam plan';
      if (it.own) {
        const acts = document.createElement('div'); acts.className = 'cal-item-acts';
        acts.innerHTML = '<button type="button" class="cal-edit">Edit</button><button type="button" class="cal-del">Delete</button>';
        acts.querySelector('.cal-edit').setAttribute('aria-label', `Edit ${calName(it.own)}${it.own.note ? ': ' + it.own.note : ''}`);
        acts.querySelector('.cal-del').setAttribute('aria-label', `Delete ${calName(it.own)}${it.own.note ? ': ' + it.own.note : ''}`);
        acts.querySelector('.cal-edit').addEventListener('click', () => {
          editing = { ...it.own }; setLabel(it.own.label); form.other.value = it.own.other || ''; note.value = it.own.note || ''; form.time.value = it.own.time || '';
          count.textContent = `${note.value.length} / ${CAL_NOTE_MAX}`; w.querySelector('.cal-form-h').textContent = 'Edit this item'; w.querySelector('.cal-cancel').hidden = false; note.focus();
        });
        acts.querySelector('.cal-del').addEventListener('click', () => { calDelete(it.own.id); if (editing && editing.id === it.own.id) reset(); });
        li.appendChild(acts);
      }
      ul.appendChild(li);
    });
  };
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.querySelector('.cal-x').addEventListener('click', close);
  w.addEventListener('click', (e) => { if (e.target === w) close(); });
  w._draw();
  document.body.appendChild(w);
  w.querySelector('.cal-lb').focus({ preventScroll: true });
}
// the phone's full Calendar (the computer has its Calendar page): the month, arrows, Today, the key
let calMonth = '';
function openCalFull() {
  if (document.body.classList.contains('desk-on')) { deskGo('calendar'); return; }
  document.querySelector('.cal-full')?.remove();
  const w = document.createElement('div');
  w.className = 'plus-sheet cal-full'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'cal-full-h');
  w._draw = () => {
    const month = calMonth || phDay().slice(0, 7), [y, m] = month.split('-').map(Number);
    const name = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    w.innerHTML = `<div class="plus-card cal-full-card"><div class="cal-top"><h3 id="cal-full-h">Calendar</h3><button type="button" class="cal-x" aria-label="Close">×</button></div>
      <div class="cal-month-head"><button type="button" class="cal-ar" data-cal="prev" aria-label="Last month">‹</button><b class="cal-month-name"></b><button type="button" class="cal-ar" data-cal="next" aria-label="Next month">›</button><button type="button" class="cal-today" data-cal="today">Today</button></div>
      <div class="dk-week-h" aria-hidden="true">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="dk-days cal-days" role="group">${calCells(month, { max: 1 })}</div>${CAL_LEGEND()}<p class="cal-hint">Tap a day to add a note or a label.</p></div>`;
    w.querySelector('.cal-month-name').textContent = name; w.querySelector('.cal-days').setAttribute('aria-label', name);
    w.querySelector('.cal-x').addEventListener('click', close);
  };
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.cal-sheet')) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.addEventListener('click', (e) => {
    if (e.target === w) { close(); return; }
    const c = e.target.closest('[data-cal]'); if (c) {
      const [y, m] = (calMonth || phDay().slice(0, 7)).split('-').map(Number);
      calMonth = c.dataset.cal === 'today' ? '' : new Date(Date.UTC(y, m - 1 + (c.dataset.cal === 'next' ? 1 : -1), 1)).toISOString().slice(0, 7);
      w._draw(); return;
    }
    const d = e.target.closest('[data-cal-day]'); if (d) openCalDay(d.dataset.calDay);
  });
  w._draw(); document.body.appendChild(w);
  w.querySelector('.cal-today').focus({ preventScroll: true });
}
// the phone's Calendar widget: Small, today and the next item; Medium, this week; Large, the month (tap: the full Calendar)
/* ---------- (v281) five more Home widgets: Scratchpad, Due for review, Now playing, Streak tier, Jump back in ----------
   Each is a Home widget like the others (a data-w box: moved, sized, taken off and added back in Edit Home).
   They only read what the app already keeps: the flashcard decks, the streak and its flame tiers, the podcast that
   is playing, and the last Labs and boards the student opened (state.recentWork, kept when they are opened). */
const XW_ICON = {
  pad: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16H5z"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h4"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12a8 8 0 1 0 2.3-5.6"/><path d="M4 4v4h4"/></svg>',
  fwd: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v4h-4"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  board: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21l4-4 4 4"/><path d="M7 13l3-3 2 2 4-4"/></svg>',
};
const xwCard = (id, cls = '') => { const el = document.createElement('section'); el.className = `dk-card xw xw-${id}${cls ? ' ' + cls : ''}`; el.dataset.w = id; el.setAttribute('aria-label', HW_NAME[id]); return el; };
const xwHead = (id, sub = '') => `<div class="xw-head"><h2>${HW_NAME[id]}</h2><small class="xw-sub">${sub}</small></div>`;

// Scratchpad: kept on this device as it is typed; "Make a note" sends it to the chat's own Make study notes
const SCRATCH_KEY = 'cassie.scratch';
const scratchGet = () => { try { return localStorage.getItem(SCRATCH_KEY) || ''; } catch (e) { return ''; } };
const scratchSet = (t) => { try { if (t) localStorage.setItem(SCRATCH_KEY, t); else localStorage.removeItem(SCRATCH_KEY); } catch (e) { /* this visit only */ } };
function xwScratch() {
  const el = xwCard('scratch');
  el.innerHTML = `${xwHead('scratch')}<p class="xw-none"></p><textarea class="xw-pad" rows="4" spellcheck="false"></textarea><div class="xw-acts"><button type="button" class="xw-btn" data-xw="note">${XW_ICON.pad}<span>Make a note</span></button></div>`;
  const pad = el.querySelector('.xw-pad'), none = el.querySelector('.xw-none');
  none.textContent = CassieErrors.say('hw_scratch_empty');
  pad.setAttribute('aria-label', 'Scratchpad: formulas, sums and ideas'); pad.placeholder = 'x = (-b ± √(b² - 4ac)) / 2a';
  pad.value = scratchGet();
  const show = () => { none.hidden = !!pad.value.trim(); };
  let t = 0;
  pad.addEventListener('input', () => { show(); clearTimeout(t); t = setTimeout(() => scratchSet(pad.value), 300); });
  pad.addEventListener('blur', () => { clearTimeout(t); scratchSet(pad.value); });
  el.querySelector('[data-xw="note"]').addEventListener('click', () => {
    const text = pad.value.trim();
    if (!text) { pad.focus(); return; }
    const ex = HOME_EXAMPLES.find((x) => x.label === 'Make study notes');
    if (!ex) return;
    scratchSet(''); pad.value = ''; show();
    track('feature', 'scratch-note');
    runTool({ ...ex, text: ex.text + text, send: true }); // (the same way the app already makes notes)
  });
  show();
  return el;
}

// Due for review: the decks with cards due today, most due first; a tap opens that deck's review
function xwDue() {
  const el = xwCard('due'), C = window.CassieCards;
  const list = C && C.decks ? C.decks().filter((d) => d.due > 0) : [];
  el.innerHTML = `${xwHead('due', list.length ? `${list.length} ${list.length === 1 ? 'deck' : 'decks'} due today` : '')}<ul class="xw-list"></ul>`;
  const ul = el.querySelector('.xw-list');
  if (!list.length) { // (v282) all reviewed is a finish, not the same as having no cards
    const any = !!(C && C.count && C.count() > 0);
    const e = CassieErrors.empty({ title: any ? 'All reviewed for today' : CassieErrors.say('hw_due_none'), text: any ? 'Every card due today is done. Nice work.' : 'Make flashcards from any answer, and they come back here to review.', action: any ? '' : 'Make flashcards', onAction: () => hubAct('cards') });
    e.classList.add('xw-empty'); ul.replaceWith(cassieEmpty(e, any ? 'reviewed' : 'cards')); return el;
  }
  list.slice(0, 4).forEach((d) => {
    const li = document.createElement('li');
    li.innerHTML = `<button type="button" class="xw-row"><i>${HUB_ICON.cards}</i><span><b></b><small></small></span>${HUB_ICON.go}</button>`;
    li.querySelector('b').textContent = d.name; li.querySelector('small').textContent = `${d.due} due`;
    li.querySelector('button').setAttribute('aria-label', `Review ${d.name}: ${d.due} due`);
    li.querySelector('button').addEventListener('click', () => { track('feature', 'due-widget'); C.open(d.name); });
    ul.appendChild(li);
  });
  return el;
}

// Now playing: the podcast that is playing or paused (nowPlaying), from anywhere in the app; hidden when there is none
const nowPlaying = {
  cur: null,
  set(p) { if (this.cur && this.cur !== p) { try { this.cur.stop(); } catch (e) { /* gone */ } } this.cur = p; this.tell(); },
  clear(p) { if (!p || this.cur === p) { this.cur = null; this.tell(); } },
  tell() { document.dispatchEvent(new CustomEvent('cassie-nowplaying')); },
};
window.CassieNowPlaying = nowPlaying; // (listen.js: Cassie reading an answer aloud plays here too)
function xwPlayer() {
  const el = xwCard('player');
  el.innerHTML = `${xwHead('player')}<p class="xw-none"></p><p class="xw-title"></p>
    <div class="xw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-label="How far it has played"><i></i></div>
    <div class="xw-ctl" role="group" aria-label="Playback">
      <button type="button" class="xw-icon" data-xw="back" aria-label="Back 15 seconds">${XW_ICON.back}<small>15</small></button>
      <button type="button" class="xw-icon xw-main" data-xw="toggle"></button>
      <button type="button" class="xw-icon" data-xw="fwd" aria-label="Forward 15 seconds">${XW_ICON.fwd}<small>15</small></button>
      <button type="button" class="xw-icon" data-xw="end" aria-label="Stop and close the player">${XW_ICON.x}</button>
    </div>`;
  el.querySelector('.xw-none').textContent = CassieErrors.say('hw_player_idle'); // (seen only in Edit Home, while nothing plays)
  const paint = () => {
    const p = nowPlaying.cur;
    el.classList.toggle('xw-idle', !p);
    if (!p) return;
    el.querySelector('.xw-title').textContent = p.title;
    el.querySelectorAll('[data-xw="back"], [data-xw="fwd"]').forEach((x) => { x.hidden = p.canSeek === false; }); // (her reading voice can't skip)
    const on = p.playing(), b = el.querySelector('[data-xw="toggle"]');
    b.innerHTML = on ? XW_ICON.pause : XW_ICON.play; b.setAttribute('aria-label', on ? 'Pause' : 'Play');
    const pct = Math.round(Math.max(0, Math.min(1, p.progress())) * 100);
    el.querySelector('.xw-bar i').style.width = pct + '%'; el.querySelector('.xw-bar').setAttribute('aria-valuenow', String(pct));
  };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-xw]'), p = nowPlaying.cur; if (!b || !p) return;
    const k = b.dataset.xw;
    if (k === 'toggle') p.toggle(); else if (k === 'back') p.seek(-15); else if (k === 'fwd') p.seek(15); else if (k === 'end') { p.stop(); nowPlaying.clear(p); }
    paint();
  });
  const on = () => { if (!el.isConnected) { document.removeEventListener('cassie-nowplaying', on); return; } paint(); };
  document.addEventListener('cassie-nowplaying', on);
  paint();
  return el;
}

// Streak tier: the flame's tier (rewards.js) and how far it is to the next one
function xwTier() {
  const el = xwCard('tier'), R = window.CassieRewards;
  const n = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
  if (!R || !R.tierFor) { el.innerHTML = xwHead('tier'); return el; }
  const t = n > 0 ? R.tierFor(n) : null, nx = R.nextTier(n);
  const from = t ? t.at : 0, pct = nx ? Math.round(((n - from) / Math.max(1, nx.at - from)) * 100) : 100;
  const left = nx ? nx.at - n : 0;
  el.innerHTML = `${xwHead('tier')}<div class="xw-tierrow"><span class="xw-flame">${R.flameFor ? R.flameFor(n, 36) : ''}</span><span><b></b><small></small></span></div>
    <div class="xw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>`;
  el.querySelector('.xw-tierrow b').textContent = t ? `${t.name}, day ${n}` : 'No streak yet';
  el.querySelector('.xw-tierrow small').textContent = nx ? `${left} ${left === 1 ? 'day' : 'days'} to ${nx.name}` : 'The top tier';
  el.querySelector('.xw-bar').setAttribute('aria-label', nx ? `${left} ${left === 1 ? 'day' : 'days'} to ${nx.name}` : 'The top tier');
  return el;
}

// Jump back in: the last Labs and boards opened (recentWork, newest first), each reopened where it was left
const BOARD_LAST = 'cassie.board.last'; // (the last board's picture, on this device only)
function recentWork(item) {
  const list = (Array.isArray(state.recentWork) ? state.recentWork : []).filter((x) => !(x.kind === item.kind && x.id === item.id));
  state.recentWork = [{ kind: item.kind, id: String(item.id).slice(0, 80), title: String(item.title || '').slice(0, 80), at: Date.now() }, ...list].slice(0, 5);
  save();
}
function xwResume() {
  const el = xwCard('resume');
  const list = (Array.isArray(state.recentWork) ? state.recentWork : []).slice(0, 3);
  el.innerHTML = `${xwHead('resume')}<ul class="xw-list"></ul>`;
  const ul = el.querySelector('.xw-list');
  if (!list.length) { const e = CassieErrors.empty({ title: 'Nothing to jump back into', text: CassieErrors.say('hw_resume_none'), action: 'Open Labs', onAction: () => openLabs() }); e.classList.add('xw-empty'); ul.replaceWith(cassieEmpty(e, 'resume')); return el; }
  list.forEach((r) => {
    const li = document.createElement('li');
    li.innerHTML = `<button type="button" class="xw-row"><i>${r.kind === 'board' ? XW_ICON.board : HUB_ICON.lab}</i><span><b></b><small></small></span>${HUB_ICON.go}</button>`;
    li.querySelector('b').textContent = r.title || (r.kind === 'board' ? 'Your board' : 'Lab');
    li.querySelector('small').textContent = `${r.kind === 'board' ? 'Board' : 'Lab'} · ${hubAgo(r.at)}`;
    li.querySelector('button').addEventListener('click', () => {
      track('feature', 'resume-' + r.kind);
      if (r.kind === 'lab') { openLabs(r.id); return; }
      let pic = null; try { pic = localStorage.getItem(BOARD_LAST); } catch (e) { pic = null; }
      openSketch({ title: r.title || 'Your board', image: pic || null });
    });
    ul.appendChild(li);
  });
  return el;
}
// all five, for Home on a phone or a computer (which of them shows is the student's layout)
const homeExtras = () => [xwScratch(), xwDue(), xwPlayer(), xwTier(), xwResume()];

function calWidget() {
  const today = phDay(), el = document.createElement('section');
  el.className = 'hub-cal'; el.dataset.w = 'cal'; el.setAttribute('aria-label', 'Calendar');
  const next = Object.keys(Object.fromEntries(calItems().map((x) => [x.day, 1]))).filter((d) => d > today).sort()[0];
  const nextIt = next ? calOn(next)[0] : null, todays = calDay(today);
  const week = []; for (let i = 0; i < 7; i++) { const d = new Date(today + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + i); week.push(d.toISOString().slice(0, 10)); }
  // (each mark is its label's letter on its colour, never colour alone: Q, E, A, P, R, O; T for an exam plan's task)
  const CAL_LETTER = { quiz: 'Q', exam: 'E', assign: 'A', project: 'P', reading: 'R', other: 'O', plan: 'T' };
  const dots = (day) => calDay(day).slice(0, 3).map((it) => { const k = it.own ? it.own.label : 'plan'; return `<i class="cal-tag cal-l-${escapeHtml(k)}">${CAL_LETTER[k] || 'O'}</i>`; }).join('');
  const month = today.slice(0, 7), [y, m] = month.split('-').map(Number), startDow = new Date(`${month}-01T00:00:00Z`).getUTCDay(), daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let grid = ''; for (let i = 0; i < startDow; i++) grid += '<span></span>';
  for (let d = 1; d <= daysIn; d++) { const day = `${month}-${String(d).padStart(2, '0')}`; grid += `<span class="${day === today ? 'on' : ''}${calDay(day).length ? ' has' : ''}">${d}</span>`; }
  el.innerHTML = `<div class="cal-w-head"><b>Calendar</b><small></small></div>
    <div class="cal-w-s"><p class="cal-w-today"></p><p class="cal-w-next"></p></div>
    <ol class="cal-w-m" aria-hidden="true">${week.map((d) => `<li class="${d === today ? 'on' : ''}"><small>${escapeHtml(calWhen(d, { weekday: 'short' }))}</small><b>${+d.slice(8)}</b><span>${dots(d)}</span></li>`).join('')}</ol>
    <div class="cal-w-l" aria-hidden="true"><b class="cal-w-mname"></b><div class="cal-w-grid">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((x) => `<em>${x}</em>`).join('')}${grid}</div></div>
    <button type="button" class="cal-open" data-hub="calendar"></button>`;
  el.querySelector('.cal-w-head small').textContent = calWhen(today, { weekday: 'short', day: 'numeric', month: 'short' });
  el.querySelector('.cal-w-today').textContent = todays.length ? `Today: ${todays.map((x) => x.name).join(', ')}` : 'Nothing today';
  el.querySelector('.cal-w-next').textContent = nextIt ? `Next: ${calName(nextIt)}${nextIt.note ? ', ' + nextIt.note : ''} · ${calWhen(next, { weekday: 'short', day: 'numeric', month: 'short' })}` : 'Nothing coming up. Tap to add.';
  el.querySelector('.cal-w-mname').textContent = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-PH', { month: 'long', timeZone: 'UTC' });
  el.querySelector('.cal-open').setAttribute('aria-label', `Open the Calendar. ${todays.length ? `Today: ${todays.map((x) => x.name).join(', ')}.` : 'Nothing today.'}${nextIt ? ` Next: ${calName(nextIt)}, ${calWhen(next)}.` : ''}`);
  return el;
}
let deskMonth = '';
function deskCalendar() {
  const el = document.createElement('div');
  el.className = 'desk desk-cal';
  const today = phDay(), month = deskMonth || today.slice(0, 7), [y, m] = month.split('-').map(Number);
  const first = `${month}-01`, startDow = new Date(first + 'T00:00:00Z').getUTCDay(), daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const items = {};
  const put = (day, it) => { (items[day] = items[day] || []).push(it); };
  activeExams().forEach((e) => put(e.date, { kind: 'exam', label: `${e.name} exam`, e }));
  allExamTasks().forEach((x) => put(x.day, { kind: x.t.kind, label: taskLabel(x.t), x }));
  calItems().forEach((it) => put(it.day, { kind: 'own', label: `${calName(it)}${it.note ? ': ' + it.note : ''}`, own: it })); // (v225: the day's own notes and labels)
  const monthName = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const cells = [calCells(month)]; // (v225: the day cells, shared with the phone's Calendar)
  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  el.innerHTML = deskHeader('Calendar', 'Your exam days and study tasks, day by day.', '<button type="button" class="dk-btn dk-line" data-dk="today">Today</button>')
    + `<div class="dk-cal-wrap"><section class="dk-card dk-month" aria-label="${escapeHtml(monthName)}"><div class="dk-card-head"><h2>${escapeHtml(monthName)}</h2><div class="dk-arrows"><button type="button" class="dk-arrow" data-dk="prev" aria-label="Last month"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button><button type="button" class="dk-arrow" data-dk="next" aria-label="Next month"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg></button></div></div>
      <div class="dk-week-h" aria-hidden="true">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}</div><div class="dk-days" role="group" aria-label="${escapeHtml(monthName)}">${cells.join('')}</div>
      ${CAL_LEGEND()}<p class="cal-hint">Click a day to add a note or a label.</p></section>
      <aside class="dk-side"><section class="dk-card dk-today-card" aria-labelledby="dk-today-h"><small class="dk-kicker">Today · ${escapeHtml(dayName(today, { weekday: 'long' }))}</small><h2 id="dk-today-h">${escapeHtml(dayName(today, { month: 'long', day: 'numeric' }))}</h2><ul class="dk-list dk-today-list"></ul></section>
      <section class="dk-card" aria-labelledby="dk-soon-h"><h2 id="dk-soon-h">Coming up</h2><ul class="dk-list dk-soon"></ul></section></aside></div>`;
  // today: the day's tasks (and an exam, if it's today)
  const tl = el.querySelector('.dk-today-list');
  (items[today] || []).forEach((it) => {
    const li = document.createElement('li');
    li.innerHTML = `<button type="button" class="dk-row dk-ev-row dk-k-${it.kind}"><span><b></b><small></small></span></button>`;
    li.querySelector('b').textContent = it.label;
    li.querySelector('small').textContent = it.own ? (calTime(it.own.time) || 'Today') : it.kind === 'exam' ? 'Exam day. You’ve got this.' : `${it.x.e.name}${it.x.t.done ? ' · done' : ''}`;
    li.querySelector('button').addEventListener('click', () => { if (it.x) openExamTask(it.x.t, it.x.e); else if (it.own) openCalDay(today); });
    tl.appendChild(li);
  });
  if (!tl.children.length) tl.replaceWith(cassieEmpty(CassieErrors.empty({ title: 'Nothing planned today', text: 'Rest, or review anything you like.' }), 'rest'));
  // coming up: the next tasks and exams after today
  const soon = el.querySelector('.dk-soon');
  Object.keys(items).filter((d) => d > today).sort().flatMap((d) => items[d].filter((it) => !(it.x && it.x.t.done)).map((it) => ({ d, it }))).slice(0, 6).forEach(({ d, it }) => {
    const li = document.createElement('li'), left = dayGap(today, d);
    li.innerHTML = `<div class="dk-soon-row"><span class="dk-date" aria-hidden="true"><small></small><b></b></span><span><b class="dk-soon-what"></b><small class="dk-soon-when"></small></span></div>`;
    li.querySelector('.dk-date small').textContent = dayName(d, { month: 'short' });
    li.querySelector('.dk-date b').textContent = String(+d.slice(8));
    li.querySelector('.dk-soon-what').textContent = it.label;
    li.querySelector('.dk-soon-when').textContent = `${left === 1 ? 'Tomorrow' : dayName(d, { weekday: 'long' })}${it.x ? ' · ' + it.x.e.name : it.own && it.own.time ? ' · ' + calTime(it.own.time) : ''}`;
    soon.appendChild(li);
  });
  if (!soon.children.length) soon.replaceWith(cassieEmpty(CassieErrors.empty({ title: 'Nothing coming up', text: activeExams().length ? 'Every planned task is done.' : 'Plan an exam and its days show up here.', action: activeExams().length ? '' : 'Plan an exam', onAction: () => openExamSheet() }), activeExams().length ? 'caught' : 'plan'));
  el.addEventListener('click', (e) => {
    const cd = e.target.closest('[data-cal-day]'); if (cd) { openCalDay(cd.dataset.calDay); return; }
    const b = e.target.closest('[data-dk]'); if (!b) return;
    const shift = (n) => { const d = new Date(Date.UTC(y, m - 1 + n, 1)); deskMonth = d.toISOString().slice(0, 7); renderHistory(); };
    if (b.dataset.dk === 'prev') shift(-1); else if (b.dataset.dk === 'next') shift(1); else if (b.dataset.dk === 'today') { deskMonth = ''; renderHistory(); }
  });
  return el;
}
function deskGo(page) {
  deskCloseOthers();
  if (page === 'draw') page = 'chat'; // (v333: Draw It is gone: drawings are made in the chats; an old /app/draw opens a chat)
  if (state.messages.length || isDrawChat()) createNewChat();
  setDeskPage(page);
  renderHistory();
  deskChrome(); // (now, so the ask box is back before it's focused)
  if (deskInChat()) promptInput.focus(); else promptInput.blur();
}
// a page's header: the title, one grey line, and its main buttons
function deskHeader(title, sub, buttons = '') {
  return `<header class="dk-head"><div><h1 class="dk-title">${escapeHtml(title)}</h1><p class="dk-sub">${escapeHtml(sub)}</p></div><div class="dk-acts">${buttons}</div></header>`;
}
/* Progress: this week against last week, a day at a time (the same counts as Home's chart), then the week's numbers */
function deskProgress() {
  const el = document.createElement('div');
  el.className = 'desk desk-progress';
  const today = phDay(), from = weekStart(today);
  const count = (day) => { const d = (state.progress || {})[day] || {}; return (+d.answered || 0) + (+d.cardsUp || 0) + (+d.fixed || 0) + (+d.tasks || 0); };
  const pts = Array.from({ length: 7 }, (_, i) => { const day = dayAdd(from, i); return { day, now: day > today ? null : count(day), last: count(dayAdd(day, -7)) }; });
  const top = Math.max(4, ...pts.map((p) => Math.max(p.now || 0, p.last)));
  const W = 700, H = 240, L = 36, R = 16, T = 16, B = 30, x = (i) => L + (i * (W - L - R)) / 6, y = (n) => T + (H - T - B) * (1 - n / top);
  const line = (k) => pts.filter((p) => p[k] != null).map((p, i) => `${i ? 'L' : 'M'}${x(pts.indexOf(p)).toFixed(1)} ${y(p[k]).toFixed(1)}`).join(' ');
  const nowPts = pts.filter((p) => p.now != null), area = nowPts.length > 1 ? `${line('now')} L${x(nowPts.length - 1).toFixed(1)} ${y(0)} L${x(0)} ${y(0)} Z` : '';
  const grid = [0, 0.5, 1].map((f) => Math.round(top * f)).map((n) => `<line class="dk-gridline" x1="${L}" x2="${W - R}" y1="${y(n)}" y2="${y(n)}"/><text class="dk-axis" x="${L - 8}" y="${y(n) + 4}" text-anchor="end">${n}</text>`).join('');
  const days = pts.map((p, i) => `<text class="dk-axis" x="${x(i)}" y="${H - 8}" text-anchor="middle">${dayName(p.day, { weekday: 'short' })}</text>`).join('');
  const dots = pts.map((p, i) => {
    const label = `${dayName(p.day, { weekday: 'long', day: 'numeric', month: 'short' })}: ${p.now == null ? 'still to come' : `${p.now} studied`}, last week ${p.last}`;
    return `<g class="dk-pt" tabindex="0" role="img" aria-label="${label}" data-i="${i}"><rect x="${x(i) - 30}" y="${T}" width="60" height="${H - T - B}" fill="transparent"/>${p.now != null ? `<circle cx="${x(i)}" cy="${y(p.now)}" r="5"/>` : ''}</g>`;
  }).join('');
  el.innerHTML = deskHeader('Progress', 'How your studying is going, this week against last week.', '<button type="button" class="dk-btn dk-solid" data-dk="share">Share my week</button>')
    + `<section class="dk-card dk-line-card" aria-labelledby="dk-line-h"><div class="dk-card-head"><div><h2 id="dk-line-h">Study each day</h2><p class="dk-note">Quiz answers, cards moved up, mistakes fixed and plan tasks done.</p></div>
      <p class="dk-legend"><span class="dk-key dk-key-now">This week</span><span class="dk-key dk-key-last">Last week</span></p></div>
      <div class="dk-line-wrap"><svg class="dk-line-svg" viewBox="0 0 ${W} ${H}" aria-label="Study each day, this week against last week">${grid}${days}
      ${area ? `<path class="dk-area" d="${area}"/>` : ''}<path class="dk-last" d="${line('last')}"/><path class="dk-now" d="${line('now')}"/>${dots}</svg><div class="dk-tip" hidden></div></div></section>`;
  el.appendChild(weekCard()); // the week's numbers against last week, with Share my week
  const tip = el.querySelector('.dk-tip'), wrap = el.querySelector('.dk-line-wrap');
  const show = (g) => {
    const p = pts[+g.dataset.i], r = g.querySelector('rect').getBoundingClientRect(), w = wrap.getBoundingClientRect();
    tip.innerHTML = `<small></small><b></b><span></span>`;
    tip.querySelector('small').textContent = dayName(p.day, { weekday: 'short', day: 'numeric', month: 'short' });
    tip.querySelector('b').textContent = p.now == null ? 'Still to come' : `${p.now} studied`;
    tip.querySelector('span').textContent = `Last week: ${p.last}`;
    tip.hidden = false;
    tip.style.left = `${Math.min(w.width - 150, Math.max(0, r.left - w.left + r.width / 2 - 70))}px`;
  };
  el.querySelectorAll('.dk-pt').forEach((g) => { g.addEventListener('pointerenter', () => show(g)); g.addEventListener('focus', () => show(g)); g.addEventListener('pointerleave', () => { tip.hidden = true; }); g.addEventListener('blur', () => { tip.hidden = true; }); });
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-dk]'); if (b && b.dataset.dk === 'share') shareWeek(weekData()); });
  return el;
}

/* ---------- Exam plans and the weekly progress card (Home) ----------
   An exam plan: the student names an exam, its day and its topics; Cassie writes a day by day plan
   (1 to 3 small tasks a day, each one something Cassie already does) and Home shows today's tasks.
   A missed day's tasks move to the next days with room (never more than 3 a day). After the exam
   the plan closes with what was done. Free keeps 1 plan at a time; Plus up to 5, and plans from a file.
   The weekly card counts what the student did this week (Monday to Sunday, Philippine time) against
   last week, from counters kept as things happen on this device. Nothing is estimated. */
const PH_MS = 8 * 3600e3;
const phDay = (ms = Date.now()) => new Date(ms + PH_MS).toISOString().slice(0, 10);
const dayAdd = (day, n) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayGap = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const weekStart = (day = phDay()) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const dayName = (day, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(day + 'T12:00:00Z').toLocaleDateString('en-PH', { ...o, timeZone: 'UTC' });

// counters, by day (the last 3 weeks); exam plans running now count the same things for their summary
function progressAdd(add) {
  const day = phDay();
  const p = state.progress && typeof state.progress === 'object' && !Array.isArray(state.progress) ? state.progress : (state.progress = {});
  const d = p[day] || (p[day] = {});
  Object.entries(add).forEach(([k, n]) => { d[k] = Math.max(0, (d[k] || 0) + n); });
  const keep = dayAdd(day, -20);
  Object.keys(p).forEach((x) => { if (x < keep) delete p[x]; });
  (state.exams || []).forEach((e) => {
    if (e.closed || day > e.date) return;
    e.stats = e.stats || {};
    Object.entries(add).forEach(([k, n]) => { e.stats[k] = Math.max(0, (e.stats[k] || 0) + n); });
  });
  save();
}
// a quiz: the marks after a quiz starts (or after a 30 minute gap) are one quiz
let quizFresh = false, lastMarkAt = 0;
// quizTopic: what this quiz is on, when it's known (an exam plan's quiz, or Quiz me with a topic typed)
let quizTopic = '';
const quizStarted = (topic = '') => { quizFresh = true; quizTopic = String(topic || '').trim(); };
function progressMark(right, fixed) {
  const add = { answered: 1, right: right ? 1 : 0, fixed: fixed ? 1 : 0 };
  if (quizFresh || Date.now() - lastMarkAt > 30 * 6e4) add.quizzes = 1;
  quizFresh = false; lastMarkAt = Date.now();
  progressAdd(add);
  if (quizTopic) examMark(quizTopic, right);
}
/* How ready you are for an exam: from your practice quizzes on its topics (the topics in its plan). Each
   topic counts its last 10 answers; a topic you haven't practised counts as 0, so the number only grows
   by practising every topic. It's practice, not a promise about the grade, and the card says so. */
const topicKey = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// the plan's topics as Cassie wrote them (for showing; examTopics is for matching)
const planTopics = (e) => { const seen = new Set(); return (e.days || []).flatMap((d) => d.tasks).filter((t) => t.topic && t.kind !== 'mistakes').map((t) => t.topic.trim()).filter((t) => { const k = topicKey(t); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
const examTopics = (e) => [...new Set((e.days || []).flatMap((d) => d.tasks).filter((t) => t.topic && t.kind !== 'mistakes').map((t) => topicKey(t.topic)).filter(Boolean))];
function examMark(topic, right) {
  const k = topicKey(topic);
  if (!k) return;
  const day = phDay();
  (state.exams || []).forEach((e) => {
    if (e.closed || day > e.date) return;
    const hit = examTopics(e).find((t) => t === k || (k.length > 3 && t.includes(k)) || (t.length > 3 && k.includes(t)));
    if (!hit) return;
    e.marks = e.marks || {};
    e.marks[hit] = ((e.marks[hit] || '') + (right ? 'r' : 'w')).slice(-10);
  });
}
function examReadiness(e) {
  const topics = examTopics(e);
  if (!topics.length) return null;
  let sum = 0, tried = 0;
  topics.forEach((t) => { const h = (e.marks || {})[t] || ''; if (h) { tried++; sum += (h.match(/r/g) || []).length / h.length; } });
  return { pct: Math.round((sum / topics.length) * 100), tried, total: topics.length };
}
function weekSums(from, to) {
  const out = { fixed: 0, cardsUp: 0, quizzes: 0, answered: 0, right: 0, focus: 0, tasks: 0, days: 0 };
  Object.entries(state.progress || {}).forEach(([day, d]) => {
    if (day < from || day > to || !d) return;
    Object.keys(out).forEach((k) => { if (k !== 'days') out[k] += +d[k] || 0; });
    if (Object.values(d).some((n) => +n > 0)) out.days++;
  });
  return out;
}
const WEEK_ROWS = [
  ['fixed', 'mistakes fixed'], ['cardsUp', 'flashcards moved up a level'], ['quizzes', 'quizzes taken'],
  ['focus', 'focus minutes'], ['days', 'days studied'], ['tasks', 'exam plan tasks done'],
];
function weekData() {
  const today = phDay(), from = weekStart(today), lastFrom = dayAdd(from, -7);
  return { from, to: today, now: weekSums(from, today), last: weekSums(lastFrom, dayAdd(from, -1)) };
}
const avgScore = (s) => (s.answered ? Math.round((100 * s.right) / s.answered) : null);
function weekCard() {
  const w = weekData(), box = document.createElement('section');
  box.className = 'hub-week';
  box.setAttribute('aria-label', 'Your week');
  box.innerHTML = '<h2 class="hub-h">Your week</h2>';
  if (!w.now.days) {
    box.appendChild(cassieEmpty(CassieErrors.empty({ title: 'Your week starts here', text: 'Quizzes, flashcards, focus time and fixed mistakes show up here as you study this week.', action: 'Take a quick quiz', onAction: () => hubAct('quiz') }), 'week'));
    return box;
  }
  const card = document.createElement('div');
  card.className = 'wk-card';
  card.innerHTML = `<p class="wk-dates"></p><ul class="wk-rows">${WEEK_ROWS.map(([k]) => `<li data-k="${k}"><b></b><span></span><small></small></li>`).join('')}</ul><button type="button" class="wk-share">Share my week</button>`;
  card.querySelector('.wk-dates').textContent = `${dayName(w.from, { day: 'numeric', month: 'short' })} to ${dayName(w.to, { day: 'numeric', month: 'short' })} · this week`;
  WEEK_ROWS.forEach(([k, label]) => {
    const li = card.querySelector(`[data-k="${k}"]`);
    li.querySelector('b').textContent = String(w.now[k]);
    const avg = k === 'quizzes' ? avgScore(w.now) : null;
    li.querySelector('span').textContent = avg != null ? `${label}, ${avg}% right` : label;
    li.querySelector('small').textContent = `last week ${w.last[k]}`;
  });
  card.querySelector('.wk-share').addEventListener('click', () => shareWeek(w));
  box.appendChild(card);
  return box;
}
// the week as a picture (to share, or saved when the device can't share)
async function shareWeek(w) {
  const c = document.createElement('canvas'); c.width = 1080; c.height = 1350;
  const x = c.getContext('2d');
  x.fillStyle = '#ffffff'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = '#141416'; x.textBaseline = 'alphabetic';
  x.font = '700 64px system-ui, sans-serif'; x.fillText('My week with Cassie', 80, 150);
  x.font = '400 36px system-ui, sans-serif'; x.fillStyle = '#55555c';
  x.fillText(`${dayName(w.from, { day: 'numeric', month: 'long' })} to ${dayName(w.to, { day: 'numeric', month: 'long' })}`, 80, 210);
  WEEK_ROWS.forEach(([k, label], i) => {
    const y = 360 + i * 140, avg = k === 'quizzes' ? avgScore(w.now) : null;
    x.fillStyle = '#141416'; x.font = '800 88px system-ui, sans-serif'; x.fillText(String(w.now[k]), 80, y);
    x.font = '500 40px system-ui, sans-serif'; x.fillText(avg != null ? `${label}, ${avg}% right` : label, 300, y - 28);
    x.fillStyle = '#55555c'; x.font = '400 32px system-ui, sans-serif'; x.fillText(`last week ${w.last[k]}`, 300, y + 18);
  });
  x.fillStyle = '#141416'; x.font = '600 34px system-ui, sans-serif'; x.fillText('askcassie.study', 80, 1270);
  const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
  if (!blob) return;
  const file = new File([blob], 'my-week-with-cassie.png', { type: 'image/png' });
  const touch = matchMedia('(pointer: coarse)').matches; // (phones and tablets share; a computer saves the picture)
  try { if (touch && navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'My week with Cassie' }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  downloadBlob('my-week-with-cassie.png', blob);
}

/* exam plans */
const EXAM_KINDS = ['learn', 'quiz', 'cards', 'mistakes', 'focus'];
const examsNow = () => (Array.isArray(state.exams) ? state.exams : (state.exams = []));
const activeExams = () => examsNow().filter((e) => !e.closed);
const examLimit = () => (isSubscriber() ? 5 : 1);
const examLast = (e) => (dayGap(e.from, e.date) >= 1 ? dayAdd(e.date, -1) : e.date); // (the day before the exam; the exam day itself when it's today)
function taskLabel(t) {
  const topic = t.topic || '';
  if (t.kind === 'quiz') return `Quiz me on ${topic || 'what I studied'}`;
  if (t.kind === 'learn') return `Learn ${topic} with Cassie`;
  if (t.kind === 'cards') return `10 flashcards${topic ? ` on ${topic}` : ''}`;
  if (t.kind === 'mistakes') return 'Review my mistakes';
  return `${(state.pomo && state.pomo.focus) || 25} minute focus session${topic ? `: ${topic}` : ''}`;
}
// Cassie's reply → the plan's days (only what makes sense is kept; at most 3 tasks a day)
function parseExamPlan(reply, from, last) {
  const s = noDashes(String(reply || '')).replace(/```(?:json)?/gi, ''), i = s.indexOf('{'), j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  let d; try { d = JSON.parse(s.slice(i, j + 1)); } catch (e) { return null; }
  const days = {};
  (Array.isArray(d && d.days) ? d.days : []).forEach((day) => {
    const date = String((day && day.date) || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < from || date > last) return;
    (Array.isArray(day.tasks) ? day.tasks : []).forEach((t) => {
      if (!t || !EXAM_KINDS.includes(t.kind)) return;
      const topic = String(t.topic || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      if ((t.kind === 'quiz' || t.kind === 'learn') && !topic) return;
      (days[date] = days[date] || []).push({ kind: t.kind, topic });
    });
  });
  const plan = [];
  let spill = [];
  for (let day = from; day <= last; day = dayAdd(day, 1)) { // (a day given too many tasks passes the rest on)
    const tasks = [...spill, ...(days[day] || [])];
    spill = tasks.slice(3);
    if (tasks.length) plan.push({ date: day, tasks: tasks.slice(0, 3).map((t, k) => ({ id: `${day}-${k}-${Math.random().toString(36).slice(2, 6)}`, ...t, done: false })) });
  }
  return plan.length ? plan : null;
}
// a missed day: its unfinished tasks move to the next days with room, never more than 3 on a day
function reflowExam(e, today = phDay()) {
  if (e.closed) return false;
  const last = examLast(e);
  const late = [];
  e.days.forEach((d) => { if (d.date < today) { const keep = []; d.tasks.forEach((t) => (t.done ? keep : late).push(t)); if (keep.length !== d.tasks.length) d.tasks = keep; } });
  if (!late.length) return false;
  for (let day = today > e.from ? today : e.from; day <= last && late.length; day = dayAdd(day, 1)) {
    let d = e.days.find((x) => x.date === day);
    if (!d) { d = { date: day, tasks: [] }; e.days.push(d); }
    while (d.tasks.length < 3 && late.length) d.tasks.push({ ...late.shift(), moved: true });
  }
  e.dropped = (e.dropped || 0) + late.length; // (no room left before the exam)
  e.days = e.days.filter((d) => d.tasks.length).sort((a, b) => (a.date < b.date ? -1 : 1));
  return true;
}
function tidyExams() {
  const today = phDay();
  let changed = false;
  examsNow().forEach((e) => {
    if (!e.closed && today > e.date) { e.closed = true; changed = true; }
    if (reflowExam(e, today)) changed = true;
  });
  if (changed) save();
}
function examPrompt({ name, date, topics, notes }, from, last) {
  const n = dayGap(from, last) + 1, p = state.profile || {};
  const level = [p.grade, p.level].filter(Boolean).join(' ') || 'high school';
  return `Make a day by day study plan for a ${level} student's exam.
Exam: "${name}". Exam day: ${date}. Today: ${from}. Plan these days: ${from} to ${last} (${n} day${n === 1 ? '' : 's'}).
Topics: ${topics || 'the topics in the notes below'}
${notes ? `Their notes (maybe cut short):\n"""\n${notes.slice(0, 6000)}\n"""\n` : ''}
Each day has 1 to 3 small tasks. Each task is one of these kinds:
"learn" (Cassie explains a topic), "quiz" (a short quiz on a topic), "cards" (flashcards on a topic), "mistakes" (review the quiz questions they got wrong), "focus" (a focus session on a topic).
Learn a topic before quizzing it, review mistakes after quizzes, and keep the last day light.
Reply with ONLY JSON, no other text:
{"days":[{"date":"YYYY-MM-DD","tasks":[{"kind":"learn","topic":"short topic name"}]}]}
Use short topic names, under 40 letters, from the topics given.`;
}
async function makeExamPlan(form) {
  const from = phDay(), e = { id: 'ex' + Date.now().toString(36), name: form.name, date: form.date, topics: form.topics, from, at: Date.now(), days: [], stats: {} };
  const last = examLast(e);
  const reply = await askCassie([{ role: 'user', content: examPrompt(form, from, last) }]);
  const days = parseExamPlan(reply, from, last);
  if (!days) throw new Error('bad plan');
  e.days = days;
  examsNow().push(e);
  track('feature', 'exam-plan');
  save();
  return e;
}
// the Exam Rescue Plan (rescue.html, made in the browser) hands its plan over: it becomes an exam plan here
var RESCUE_KEY = 'cassie.rescue';
function takeRescue() {
  let r = null;
  try { r = JSON.parse(localStorage.getItem(RESCUE_KEY) || 'null'); } catch (e) { r = null; }
  if (!r) return null;
  const today = phDay(), drop = () => { try { localStorage.removeItem(RESCUE_KEY); } catch (e) { /* storage off */ } };
  if (typeof r.name !== 'string' || !r.name.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(r.date || '') || r.date < today || !Array.isArray(r.days)) { drop(); return null; }
  if (activeExams().some((x) => x.name === r.name.trim() && x.date === r.date)) { drop(); return null; } // (already kept)
  if (activeExams().length >= examLimit()) return { full: true };
  const e = { id: 'ex' + Date.now().toString(36), name: noDashes(r.name.trim()).slice(0, 60), date: r.date, topics: noDashes(String(r.topics || '')).slice(0, 600), from: today, at: Date.now(), days: [], stats: {}, rescue: true };
  const last = examLast(e);
  r.days.forEach((d) => {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d.date) || d.date > last) return;
    const tasks = (Array.isArray(d.tasks) ? d.tasks : []).filter((t) => t && EXAM_KINDS.includes(t.kind)).slice(0, 3)
      .map((t, k) => ({ id: `${d.date}-${k}-${Math.random().toString(36).slice(2, 6)}`, kind: t.kind, topic: noDashes(String(t.topic || '')).replace(/\s+/g, ' ').trim().slice(0, 60), done: false }));
    if (tasks.length) e.days.push({ date: d.date, tasks });
  });
  if (!e.days.length) { drop(); return null; }
  reflowExam(e, today); // (a plan made days ago: what's past moves on)
  examsNow().push(e);
  drop();
  track('feature', 'rescue-plan');
  save();
  return e;
}
function refreshHub() {
  const h = document.getElementById('home-hub');
  if (h && h.querySelector('.hub')) renderHub(h);
  if (!state.messages.length && chatLog.querySelector('.hub, .home-desk')) renderHistory();
}
// what a task opens: the thing Cassie already does
function openExamTask(t, e) {
  const nav = (tab) => (onPhoneHome() ? window.CassieNative.go(tab) : null);
  const let_ = /^LET\b/.test(e.name || ''); // (a LET plan: board-style questions)
  if (t.kind === 'quiz') { nav('chat'); if (let_) startQuizOn(`${t.topic} for the LET (Licensure Examination for Teachers)`, LET_QUIZ); else startQuizOn(t.topic); return; }
  if (t.kind === 'learn') { nav('chat'); if (!canChat()) { openSettings(); return; } handleSend(let_ ? `Teach me ${t.topic} for the LET, step by step, the way the board exam asks about it, then check that I understood with one board-style question of your own.` : `Teach me ${t.topic} for my ${e.name} exam, step by step, then check that I understood.`); return; }
  if (t.kind === 'mistakes') { nav('chat'); reviewMistakes(!dueMistakes().length); return; }
  if (t.kind === 'cards') {
    const deck = (state.cards || []).map((c) => c.deck).find((d) => t.topic && d && d.toLowerCase().includes(t.topic.toLowerCase()));
    if (onPhoneHome()) window.CassieNative.go('cards');
    if (window.CassieCards) window.CassieCards.open(deck);
    return;
  }
  hubAct('timer');
}
function examSection() {
  tidyExams();
  const wrap = document.createElement('section');
  wrap.className = 'hub-exam'; wrap.dataset.w = 'exam';
  wrap.setAttribute('aria-label', 'Exam plans');
  const list = examsNow(), today = phDay();
  if (list.length) wrap.innerHTML = '<h2 class="hub-h">Today’s plan</h2>';
  list.forEach((e) => {
    const card = document.createElement('div');
    card.className = 'ex-plan' + (e.closed ? ' ex-done' : '');
    card.dataset.id = e.id;
    const all = e.days.flatMap((d) => d.tasks), done = all.filter((t) => t.done).length;
    if (e.closed) {
      const s = e.stats || {};
      card.innerHTML = '<div class="ex-head"><b></b><small></small></div><p class="ex-sum"></p><div class="ex-actions"><button type="button" class="ex-close">Close</button></div>';
      card.querySelector('b').textContent = `${e.name}: your plan is done`;
      card.querySelector('small').textContent = `Exam day was ${dayName(e.date)}`;
      const ready = examReadiness(e);
      card.querySelector('.ex-sum').textContent = `Tasks done: ${done} of ${all.length + (e.dropped || 0)}. Quizzes taken: ${s.quizzes || 0}. Mistakes fixed: ${s.fixed || 0}.${ready && ready.tried ? ` Ready on exam day: ${ready.pct}%.` : ''}`;
      card.querySelector('.ex-close').addEventListener('click', () => { state.exams = examsNow().filter((x) => x.id !== e.id); save(); refreshHub(); });
      wrap.appendChild(card);
      return;
    }
    const left = dayGap(today, e.date), todays = (e.days.find((d) => d.date === today) || { tasks: [] }).tasks;
    card.innerHTML = `<div class="ex-head"><b>Your Exam Plan</b><p class="ex-what"><span class="ex-subj"><em>Subject:</em> </span><span class="ex-tops"><em>Topics:</em> </span></p><span class="st-badge ex-when"></span> <small></small></div><ul class="ex-tasks"></ul>
      <div class="ex-actions"><button type="button" class="ex-all" aria-expanded="false">See the whole plan</button><button type="button" class="ex-del">Delete</button></div><ol class="ex-days" hidden></ol>`;
    card.querySelector('.ex-subj').append(e.name);
    const tops = (e.topics || '').trim() || planTopics(e).join(', ');
    if (tops) card.querySelector('.ex-tops').append(tops); else card.querySelector('.ex-tops').remove();
    // (v232) when it is, as a status badge: today in danger colours, the next 3 days in warning, later as info
    const when = card.querySelector('.ex-when');
    when.textContent = left === 0 ? 'Today' : left === 1 ? 'Tomorrow' : `In ${left} days`; when.className = `st-badge ex-when ${left === 0 ? 'st-danger' : left <= 3 ? 'st-warn' : 'st-info'}`;
    card.querySelector('.ex-head small').textContent = `${dayName(e.date)} · ${done} of ${all.length} tasks done`;
    // how ready: from your practice quizzes on the plan's topics (shown once you've practised one)
    const ready = examReadiness(e);
    if (ready && ready.tried) {
      const r = document.createElement('div');
      r.className = 'ex-ready';
      r.innerHTML = '<div class="ex-ready-row"><b></b><span></span></div><div class="ex-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><i></i></div><small></small>';
      r.querySelector('b').textContent = `${ready.pct}% ready`;
      r.querySelector('span').textContent = `${ready.tried} of ${ready.total} topics practised`;
      const bar = r.querySelector('.ex-bar');
      bar.setAttribute('aria-valuenow', String(ready.pct)); bar.setAttribute('aria-label', `${ready.pct}% ready for ${e.name}`);
      r.querySelector('i').style.width = ready.pct + '%';
      r.querySelector('small').textContent = ready.tried < ready.total ? 'From your practice quizzes. Quiz every topic to raise it.' : 'From your practice quizzes. It’s practice, not a promise about the grade.';
      card.querySelector('.ex-head').after(r);
    }
    const ul = card.querySelector('.ex-tasks');
    if (!todays.length) ul.innerHTML = `<li class="ex-rest">${left === 0 ? 'Exam day. You’ve got this.' : 'Nothing planned today. Rest, or review anything you like.'}</li>`;
    todays.forEach((t) => {
      const li = document.createElement('li');
      li.innerHTML = '<label class="ex-check"><input type="checkbox"><span class="ex-tick" aria-hidden="true"></span></label><button type="button" class="ex-task"></button>';
      const box = li.querySelector('input'), go = li.querySelector('.ex-task');
      box.checked = !!t.done; box.setAttribute('aria-label', `Done: ${taskLabel(t)}`);
      go.textContent = taskLabel(t);
      li.classList.toggle('done', !!t.done);
      box.addEventListener('change', () => { t.done = box.checked; li.classList.toggle('done', t.done); progressAdd({ tasks: t.done ? 1 : -1 }); card.querySelector('.ex-head small').textContent = `${dayName(e.date)} · ${all.filter((x) => x.done).length} of ${all.length} tasks done`; });
      go.addEventListener('click', () => openExamTask(t, e));
      ul.appendChild(li);
    });
    const ol = card.querySelector('.ex-days');
    e.days.forEach((d) => {
      const li = document.createElement('li');
      li.innerHTML = '<b></b><span></span>';
      li.querySelector('b').textContent = d.date === today ? 'Today' : dayName(d.date);
      li.querySelector('span').textContent = d.tasks.map((t) => (t.done ? '✓ ' : '') + taskLabel(t)).join(' · ');
      ol.appendChild(li);
    });
    const allBtn = card.querySelector('.ex-all');
    allBtn.addEventListener('click', () => { ol.hidden = !ol.hidden; allBtn.setAttribute('aria-expanded', String(!ol.hidden)); allBtn.textContent = ol.hidden ? 'See the whole plan' : 'Hide the whole plan'; });
    card.querySelector('.ex-del').addEventListener('click', async () => {
      if (!(await askSure({ title: `Delete your plan for ${e.name}?`, text: 'Its days and what you ticked off go, and this can’t be undone.', yes: 'Delete plan', no: 'Keep plan' }))) return;
      state.exams = examsNow().filter((x) => x.id !== e.id); save(); refreshHub();
    });
    wrap.appendChild(card);
  });
  // (v225) the Calendar's own Quiz and Exam labels, from today on: Coming up, with the date
  const soon = calItems().filter((it) => (it.label === 'quiz' || it.label === 'exam') && it.day >= today).sort((a, b) => (a.day + (a.time || '')).localeCompare(b.day + (b.time || ''))).slice(0, 3);
  if (soon.length) {
    const box = document.createElement('div'); box.className = 'ex-soon';
    box.innerHTML = '<h3 class="ex-soon-h">Coming up</h3><ul></ul>';
    soon.forEach((it) => {
      const li = document.createElement('li'), left = dayGap(today, it.day);
      li.innerHTML = `<button type="button" class="ex-soon-row">${calChip(it)}<span><b></b><small></small></span></button>`;
      li.querySelector('b').textContent = it.note || calName(it);
      li.querySelector('small').textContent = `${left === 0 ? 'Today' : left === 1 ? 'Tomorrow' : calWhen(it.day, { weekday: 'short', day: 'numeric', month: 'short' })}${it.time ? ', ' + calTime(it.time) : ''}`;
      li.querySelector('button').addEventListener('click', () => openCalDay(it.day));
      box.querySelector('ul').appendChild(li);
    });
    wrap.appendChild(box);
  }
  const n = activeExams().length;
  if (n >= 5) { const p = document.createElement('p'); p.className = 'ex-full'; p.textContent = 'You have 5 exam plans, the most at once. Delete one to add another.'; wrap.appendChild(p); }
  else {
    const add = document.createElement('button');
    add.type = 'button'; add.className = 'hub-chat ex-new';
    add.innerHTML = `<i>${HUB_ICON.timer}</i><span><b></b><small></small></span>${HUB_ICON.go}`;
    add.querySelector('b').textContent = n ? 'Plan for another exam' : 'Got an exam coming up?';
    add.querySelector('small').textContent = n ? 'Plan more than one exam at once' : 'Cassie makes you a day by day plan';
    add.addEventListener('click', () => openExamSheet());
    wrap.appendChild(add);
  }
  return wrap;
}
// the form: name, day, topics (or tap ones you've been studying), and on Plus, your notes
// pre: { name, date, topics } to fill in; auto: make the plan at once (from the first-run questions); then: after it closes
function openExamSheet(pre = null) {
  if (activeExams().length >= examLimit()) {
    if (!isSubscriber()) plusSheet('More exam plans', 'Free keeps one exam plan at a time. Plus can plan up to 5 exams at once, and build a plan from your notes.');
    return;
  }
  guestNudge('Sign in so Cassie saves your exam plan and its reminders, and keeps them on every device.'); // (v264: a once-a-session nudge; never blocks)
  document.querySelector('.ex-sheet')?.remove();
  const today = phDay();
  const recent = window.CassieMemory ? Object.entries(window.CassieMemory.data.topics || {}).sort((a, b) => (b[1].last || 0) - (a[1].last || 0)).map(([k]) => k).filter((k) => k.length < 40).slice(0, 8) : [];
  const w = document.createElement('div');
  w.className = 'ex-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'ex-sheet-h');
  w.innerHTML = `<form class="plus-card ex-form" novalidate>
      <h3 id="ex-sheet-h">Plan for an exam</h3>
      <label class="field ex-field"><span>Exam</span><input name="name" type="text" maxlength="60" placeholder="Gen Chem finals" autocomplete="off"></label>
      <label class="field ex-field"><span>Exam day</span><input name="date" type="date" min="${today}" max="${dayAdd(today, 365)}"></label>
      <label class="field ex-field"><span>Topics</span><textarea name="topics" rows="3" maxlength="600" placeholder="Stoichiometry, gas laws, moles"></textarea></label>
      ${recent.length ? '<div class="ex-chips" role="group" aria-label="Topics you’ve been studying"></div>' : ''}
      <div class="ex-file"><button type="button" class="ex-file-btn">Use my notes (Plus)</button><input type="file" accept=".pdf,.docx,.pptx,.txt" hidden><small class="ex-file-name"></small></div>
      <p class="ex-status" aria-live="polite"></p>
      <div class="plus-actions"><button type="submit" class="plus-go ex-make">Make my plan</button><button type="button" class="plus-ok ex-cancel">Not now</button></div>
    </form>`;
  const f = w.querySelector('form'), chips = w.querySelector('.ex-chips'), status = w.querySelector('.ex-status');
  if (window.CassieMic) window.CassieMic.attach(f.topics); // (said topics stay in the box to edit)
  recent.forEach((t) => {
    const c = document.createElement('button'); c.type = 'button'; c.className = 'ex-chip'; c.textContent = t; c.setAttribute('aria-pressed', 'false');
    c.addEventListener('click', () => {
      const on = c.getAttribute('aria-pressed') !== 'true'; c.setAttribute('aria-pressed', String(on));
      const list = f.topics.value.split(',').map((x) => x.trim()).filter(Boolean).filter((x) => x.toLowerCase() !== t.toLowerCase());
      if (on) list.push(t);
      f.topics.value = list.join(', ');
      f.topics.dispatchEvent(new Event('input'));
    });
    chips.appendChild(c);
  });
  let notes = (pre && pre.notes && pre.notes.text) || null;
  const fromStart = !!notes;
  const fileIn = w.querySelector('input[type=file]');
  if (!isSubscriber() && notesFree()) w.querySelector('.ex-file-btn').textContent = 'Use my notes (free once)';
  w.querySelector('.ex-file-btn').addEventListener('click', () => {
    if (!isSubscriber() && !notesFree()) { plusSheet('Plans from your notes', 'Plus builds your exam plan from your notes, slides or reviewer.'); return; }
    fileIn.click();
  });
  fileIn.addEventListener('change', async () => {
    const file = fileIn.files && fileIn.files[0];
    if (!file) return;
    status.textContent = 'Reading your notes…';
    try { const doc = await readDocument(file); if (!doc.text) throw new Error('empty'); notes = doc.text; w.querySelector('.ex-file-name').textContent = file.name; status.textContent = ''; f.topics.dispatchEvent(new Event('input')); }
    catch (e) { notes = null; status.textContent = CassieErrors.say('exam_file_failed'); }
  });
  const check = CassieErrors.form(f, {
    name: (v) => (v.trim() ? '' : 'exam_name_needed'),
    date: (v) => (!v ? 'exam_date_needed' : v < today ? 'exam_date_past' : v > dayAdd(today, 365) ? 'exam_date_far' : ''),
    topics: (v) => (v.trim() || notes ? '' : 'exam_topics_needed'),
  });
  let made = null;
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); if (pre && pre.then) { const t = pre.then; pre.then = null; t(made); } };
  const onKey = (e) => { if (e.key === 'Escape' && !document.querySelector('.plus-sheet')) { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.querySelector('.ex-cancel').addEventListener('click', close);
  w.addEventListener('click', (e) => { if (e.target === w) close(); });
  const make = async () => {
    if (!check.check()) return;
    if (!canChat()) { close(); openSettings(); return; }
    const btn = w.querySelector('.ex-make');
    const makeDone = busyButton(btn, 'Making your plan…'); status.textContent = 'Cassie is making your plan…';
    try {
      const e = await makeExamPlan({ name: noDashes(f.name.value.trim()).slice(0, 60), date: f.date.value, topics: noDashes(f.topics.value.trim()).slice(0, 600), notes });
      made = e;
      if (notes && !isSubscriber()) { state.freeNotesPlan = true; save(); } // (Free's one plan from notes is used)
      close();
      if (onPhoneHome()) window.CassieNative.go('home');
      refreshHub();
      return e;
    } catch (err) {
      makeDone();
      status.innerHTML = '';
      const p = document.createElement('span'); p.textContent = CassieErrors.explain(err, 'exam_plan_failed');
      const again = document.createElement('button'); again.type = 'button'; again.className = 'ex-again'; again.textContent = 'Try again';
      again.addEventListener('click', make);
      status.append(p, again);
    }
  };
  f.addEventListener('submit', (e) => { e.preventDefault(); make(); });
  document.body.appendChild(w);
  if (pre) { f.name.value = pre.name || ''; f.date.value = pre.date || ''; f.topics.value = pre.topics || ''; if (fromStart) w.querySelector('.ex-file-name').textContent = pre.notes.name; }
  if (pre && pre.auto) make(); else f.name.focus();
}

function renderHome() {
  if (!sideWide.matches && isDrawChat()) { // (v322) a phone's Draw tab: what to draw, and the drawings made before
    const w = document.createElement('div'); w.className = 'home home-desk home-draw';
    w.appendChild(deskDrawStart()); chatLog.appendChild(w);
    chatPinned = false; requestAnimationFrame(() => { chatLog.scrollTop = 0; chatPinned = false; }); // (read from the top)
    return;
  }
  if (sideWide.matches) { // computers: the study dashboard, or the page picked in the sidebar (phones: Home is its own tab)
    const w = document.createElement('div'); w.className = 'home home-desk';
    w.appendChild((DESK_PAGES[deskPage] || DESK_PAGES.home)());
    chatLog.appendChild(w);
    chatPinned = false; // (Home reads from the top: its timer ticking never pulls it down)
    requestAnimationFrame(() => { chatLog.scrollTop = 0; chatPinned = false; });
    return;
  }
  const wrap = document.createElement('div');
  wrap.className = 'home';
  const intro = document.createElement('div');
  intro.className = 'home-intro';
  intro.innerHTML = `
    <div class="home-badge"><span class="brand-dot"></span></div>
    <h2 class="home-title">Hi, I'm Cassie <svg class="home-spark" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l1.9 5.6c.2.6.7 1.1 1.3 1.3L20.8 11l-5.6 1.9c-.6.2-1.1.7-1.3 1.3L12 19.8l-1.9-5.6c-.2-.6-.7-1.1-1.3-1.3L3.2 11l5.6-1.9c.6-.2 1.1-.7 1.3-1.3z"/></svg></h2>
    <p class="home-sub">Your study buddy. Ask me anything.</p>
    <button type="button" class="home-ideas"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l1.9 5.6c.2.6.7 1.1 1.3 1.3L20.8 11l-5.6 1.9c-.6.2-1.1.7-1.3 1.3L12 19.8l-1.9-5.6c-.2-.6-.7-1.1-1.3-1.3L3.2 11l5.6-1.9c.6-.2 1.1-.7 1.3-1.3z"/></svg>Ideas to get started</button>
  `;
  intro.querySelector('.home-ideas').addEventListener('click', () => showTools());
  const due = dueMistakes().length, saved = (state.mistakes || []).length;
  if (saved) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'home-example review-mistakes';
    btn.innerHTML = '<svg class="home-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5V1L7 6l5 5V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>';
    const lbl = document.createElement('span');
    lbl.textContent = due ? `Review my mistakes (${due})` : `Review my mistakes (${saved} saved)`;
    btn.appendChild(lbl);
    btn.addEventListener('click', () => reviewMistakes(!due));
    intro.appendChild(btn); // personal and timely: it stays on the home screen
  }
  const cardsDue = window.CassieCards ? window.CassieCards.dueCount() : 0;
  if (cardsDue) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'home-example review-mistakes study-cards';
    btn.innerHTML = '<svg class="home-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zm16-2v12h-1.5V5.5H7V4h11a2 2 0 0 1 2 2zM6 11h8v1.5H6zm0 3h5v1.5H6z"/></svg>';
    const lbl = document.createElement('span');
    lbl.textContent = `Flashcards to review (${cardsDue})`;
    btn.appendChild(lbl);
    btn.addEventListener('click', () => window.CassieCards.open());
    intro.appendChild(btn);
  }
  wrap.appendChild(intro);
  chatLog.appendChild(wrap);
  requestAnimationFrame(keepMascotClear);
}

function renderHistory() {
  setTimeout(deskChrome, 0);
  chatLog.innerHTML = '';
  clearFollowups();
  if (state.messages.length === 0) {
    renderHome();
    return;
  }
  state.messages.forEach((m) => {
    const b = m.care && window.CassieCare ? renderCare(m.care.lang, m.care.aiWords) : renderMessage(m.role, m.display || m.content);
    if (m.image && b) addImageToBubble(b, m.image, { download: true });
    if (m.imageId && b && !m.image) picLoad(m.imageId).then((src) => { if (src && b.isConnected) addImageToBubble(b, src, { download: true }); }).catch(() => {}); // (v340: a picture she made, kept on this device)
    if (m.webPics && b) addWebPictures(b, m.webPics); // (v340: pictures from the web, with where each is from)
    if (m.papers && b && window.CassieCite) b.appendChild(window.CassieCite.bar(m.papers, { track }));
  });
  renderQueued(); // (v283) questions asked with no internet, still waiting
  setTimeout(sendQueued, 400);
}

/* ---------- one-tap follow-ups + double-check (under the latest answer) ---------- */
let followupRow = null;
function clearFollowups() {
  document.querySelectorAll('#chat-log .ld-next').forEach((n) => n.remove()); // (v307: a drawing's "Ask next" goes once the chat moves on)
  if (followupRow && followupRow.parentNode) followupRow.parentNode.removeChild(followupRow);
  followupRow = null;
}
const FOLLOWUPS = [
  { label: 'Explain simpler', text: 'Can you explain that more simply?' },
  { label: 'Step-by-step', text: 'Show me the step-by-step.' },
  { label: 'Give an example', text: 'Give me a concrete example.' },
  { label: 'Double-check', text: 'Double-check your last answer carefully and fix it if there is any mistake.' },
];
// (v274) the pills (Explain simpler, Step-by-step, Give an example, Double-check) belong under an answer that
// explains, reviews or teaches. Never in a quiz, in Heart-to-heart or a voice talk, and never after a greeting,
// thanks or other small talk, or a reply too short to have explained anything. Decided here, for every caller.
const FU_SMALL = /^\s*(hi+|hello+|hey+|yo+|sup|good\s+(morning|afternoon|evening|night)|thanks?(\s+you)?|thank\s+you|ty|ok(ay)?|k|bye+|goodbye|see\s+you|lol|haha+|hehe+|nice|cool|great|wow|got\s+it|i\s+see|kumusta|kamusta|salamat|what'?s\s+up|how\s+are\s+you)\b[^?]{0,40}\??\s*$/i;
function followupsFit(asked, reply) {
  if (quizMode || counselorMode || document.documentElement.classList.contains('vc-open')) return false;
  const q = String(asked || ''), r = String(reply || '').trim();
  if (q.length < 70 && FU_SMALL.test(q)) return false;
  return r.length >= 160 || looksLikeContent(r) || /\$[^$]+\$|\\\(|\n\s*(\d+[.)]|[-*•])\s/.test(r);
}
function showFollowups(asked, reply) {
  clearFollowups();
  if (!followupsFit(asked, reply)) return;
  const row = document.createElement('div');
  row.className = 'followups';
  FOLLOWUPS.forEach((f) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fu-chip';
    b.textContent = f.label;
    b.addEventListener('click', () => { clearFollowups(); handleSend(f.text); });
    row.appendChild(b);
  });
  chatLog.appendChild(row);
  followupRow = row;
  scrollToBottom();
  requestAnimationFrame(keepMascotClear); // (she sat on Double-check)
}

/* ---------- providers: Groq for text, Gemini for images ---------- */
function modelRetired(status, msg) {
  return status === 404 || /no longer available|not found|is not supported|unsupported|not exist|does not exist|decommission/i.test(msg || '');
}
function isTransientOverload(status, msg) {
  return status === 503 || /overloaded|temporarily|unavailable|try again later/i.test(msg || '');
}
function isRateLimited(status, msg) {
  return status === 429 || /resource exhausted|quota|rate limit|too many requests/i.test(msg || '');
}
// Request exceeded the model's per-minute token budget (long conversation).
function isTooLarge(status, msg) {
  return status === 413 || /too large|too long|reduce your (message|prompt)|reduce the length|tokens per minute|\bTPM\b|context.length|maximum context|context window/i.test(msg || '');
}
const MAX_OVERLOAD_RETRIES = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Rough token estimate (~4 chars/token) and history trimmer: keep the most
// recent messages within a token budget so requests stay under free limits.
function estimateTokens(str) { return Math.ceil((str || '').length / 4); }
function trimHistory(msgs, budgetTokens) {
  const out = [];
  let used = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const t = estimateTokens(msgs[i].content);
    if (out.length && used + t > budgetTokens) break; // always keep the latest
    out.unshift(msgs[i]);
    used += t;
  }
  return out;
}

// Parse a duration like "2m30s", "1h", "45.6s", or a bare seconds number.
function parseDuration(str) {
  if (str == null) return 0;
  const s = String(str);
  let total = 0, found = false, m;
  const re = /([0-9]*\.?[0-9]+)\s*(ms|h|m|s)/g;
  while ((m = re.exec(s))) {
    found = true;
    const v = parseFloat(m[1]);
    if (m[2] === 'h') total += v * 3600;
    else if (m[2] === 'm') total += v * 60;
    else if (m[2] === 's') total += v;
    else if (m[2] === 'ms') total += v / 1000;
  }
  return found ? total : (parseFloat(s) || 0);
}
function humanWait(secs) {
  if (!secs || secs <= 0) return '';
  if (secs < 60) return `about ${Math.ceil(secs)} second${Math.ceil(secs) === 1 ? '' : 's'}`;
  if (secs < 3600) { const m = Math.ceil(secs / 60); return `about ${m} minute${m === 1 ? '' : 's'}`; }
  const h = Math.round(secs / 3600); return `about ${h} hour${h === 1 ? '' : 's'}`;
}
// Build a friendly rate-limit message including when the limit resets.
function rateLimitMessage(res, detail) {
  let secs = 0;
  try {
    secs = parseDuration(res.headers.get('retry-after'));
    if (!secs) secs = parseDuration(res.headers.get('x-ratelimit-reset-requests'));
    if (!secs) secs = parseDuration(res.headers.get('x-ratelimit-reset-tokens'));
  } catch (e) { /* headers unavailable */ }
  if (!secs && detail) { const mm = detail.match(/try again in ([0-9hms.\s]+)/i); if (mm) secs = parseDuration(mm[1]); }
  const wait = humanWait(secs);
  let clock = '';
  if (secs) { try { clock = ` (around ${new Date(Date.now() + secs * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`; } catch (e) { /* ignore */ } }
  const daily = secs > 3600;
  if (daily) {
    return CassieErrors.say('groq_daily', { when: wait ? ` until it resets in ${wait}${clock}` : '' });
  }
  if (wait) {
    return CassieErrors.say('groq_minute', { wait: `${wait}${clock}` });
  }
  return CassieErrors.say('groq_busy');
}

// Seconds Groq asks us to wait before retrying (from headers or the message).
function retryAfterSecs(res, detail) {
  let secs = 0;
  try {
    secs = parseDuration(res.headers.get('retry-after'));
    if (!secs) secs = parseDuration(res.headers.get('x-ratelimit-reset-tokens'));
  } catch (e) { /* headers unavailable */ }
  if (!secs && detail) { const mm = detail.match(/try again in ([0-9hms.\s]+)/i); if (mm) secs = parseDuration(mm[1]); }
  return secs;
}

// Groq retires models now and then. When the ones we know about are gone, ask
// Groq which chat models this key can use right now, so Cassie keeps working.
let groqModelCache = null;
async function discoverGroqModels() {
  if (groqModelCache) return groqModelCache;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${state.groqKey}` } });
    if (!res.ok) return [];
    const ids = ((await res.json()).data || []).filter((m) => m.active !== false).map((m) => m.id);
    groqModelCache = ids;
    return ids;
  } catch (e) { return []; }
}
async function discoverGroqTextModels() {
  const rank = (id) => (/gpt-oss-120b/.test(id) ? 0 : /70b|maverick|120b|qwen3-32b|kimi/i.test(id) ? 1 : 2);
  return (await discoverGroqModels())
    .filter((id) => !/whisper|tts|guard|playai|orpheus|embed|compound|distil/i.test(id))
    .sort((a, b) => rank(a) - rank(b));
}
// A Groq model that can see pictures (used for photos when there's no Gemini key).
async function discoverGroqVisionModel() {
  const ids = await discoverGroqModels();
  return ids.find((id) => /llama-4-scout/i.test(id)) || ids.find((id) => /llama-4|vision|maverick|llava|pixtral|(^|[-/])vl([-/]|$)|-vl-|multimodal|gemma-?3/i.test(id)) || '';
}
async function nextGroqModel(tried) {
  return GROQ_MODELS.find((m) => !tried.has(m)) || (await discoverGroqTextModels()).find((m) => !tried.has(m)) || '';
}
function retiredError() {
  const e = new Error("Groq just retired the AI model I was using. Open Settings (gear icon), pick a different Groq model, and ask again. Your chat is saved.");
  e.friendly = true;
  return e;
}

/* Groq's free tier gives every model its OWN per-minute budget. So when one
   model runs out, Cassie switches to another one instead of making the student
   wait — and only waits when every model is out for the minute. */
const groqCooldown = {}; // model -> when (ms) its per-minute budget resets
const groqCooling = (model) => (groqCooldown[model] || 0) > Date.now();
function noteGroqBudget(model, res) {
  try {
    const left = parseInt(res.headers.get('x-ratelimit-remaining-tokens'), 10);
    const reset = parseDuration(res.headers.get('x-ratelimit-reset-tokens'));
    if (Number.isFinite(left) && left < 2500 && reset) groqCooldown[model] = Date.now() + reset * 1000;
  } catch (e) { /* headers unavailable */ }
}
const WEAK_GROQ = /8b|instant|allam|gemma|scout|prompt-guard/i;
// Small models have small memories: only hand them small requests. For a big one
// (a long file), waiting a few seconds for a big model beats a "too long" error.
async function groqAlternative(tried, size = 0) {
  const pool = [...new Set([...GROQ_MODELS, ...(await discoverGroqTextModels())])]
    .filter((m) => !tried.has(m) && !groqCooling(m));
  return pool.find((m) => !WEAK_GROQ.test(m)) || (size < 2500 ? pool[0] : '') || '';
}

/* One raw Groq chat call with all the resilience built in: retired models are
   swapped out, per-minute limits switch to another model (rotate) or are waited
   out (onWait tells the UI; noWait throws instead so a caller can use Gemini),
   and overloads are retried. Returns the reply text. */
async function groqChat(messages, { model, maxTokens = 2048, onWait, lean = false, rotate = false, noWait = false, viaServer = false, q = false } = {}) {
  // No key of their own → Cassie's server answers (it holds the key and has a backup brain).
  if (!state.groqKey && SERVER) viaServer = true;
  if (viaServer) return serverChat(messages, { model, maxTokens, onWait, lean, q });
  if (geminiOnly()) return geminiFromChat(messages, { maxTokens });
  model = model || state.groqModel;
  const tried = new Set();
  let overloadTries = 0, waitTries = 0, switches = 0;
  const size = estimateTokens(JSON.stringify(messages)) + maxTokens;
  if (rotate && groqCooling(model)) model = (await groqAlternative(new Set([model]), size)) || model;
  // When the user's own key can't answer (daily limit, bad key, Groq down), use Cassie's server.
  const viaServerInstead = (e) => (SERVER ? serverChat(messages, { model, maxTokens, onWait, lean, q }) : Promise.reject(e));
  while (true) {
    tried.add(model);
    const body = { model, messages, max_tokens: maxTokens, temperature: 0.6 };
    // gpt-oss models "think" first; keep that short on long jobs so the answer fits.
    if (lean && /gpt-oss/.test(model)) body.reasoning_effort = 'low';
    let res;
    try {
      res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${state.groqKey}` },
        body: JSON.stringify(body),
      });
    } catch (netErr) {
      return viaServerInstead(friendlyError(CassieErrors.say('network')));
    }
    if (res.ok) {
      noteGroqBudget(model, res);
      const data = await res.json();
      // some models (Qwen) think out loud in <think> tags — keep only the answer
      return (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>\s*/g, '').trim();
    }
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch (e) { /* ignore */ }
    if (res.status === 401) return viaServerInstead(friendlyError(CassieErrors.say('groq_key_bad')));
    if (modelRetired(res.status, detail)) {
      const next = await nextGroqModel(tried);
      if (!next) return viaServerInstead(retiredError());
      if (model === state.groqModel) { state.groqModel = next; save(); updateModelPill(); }
      model = next;
      continue;
    }
    // A per-minute limit: switch to a model that still has budget, or wait it out.
    if (res.status === 429) {
      const secs = retryAfterSecs(res, detail);
      if (secs && secs <= 65) groqCooldown[model] = Date.now() + secs * 1000;
      if (rotate && switches < 4) {
        const alt = await groqAlternative(tried, size);
        if (alt) { switches += 1; model = alt; continue; }
      }
      if (SERVER && (!secs || secs > 20)) return viaServerInstead();
      if (noWait && secs && secs <= 65) {
        const e = new Error('groq per-minute limit'); e.groqLimited = true; e.waitSecs = secs; throw e;
      }
      if (secs && secs <= 65 && waitTries < 4) {
        waitTries += 1;
        if (onWait) onWait(Math.ceil(secs));
        await sleep(Math.ceil(secs * 1000) + 400);
        continue;
      }
    }
    if (isTooLarge(res.status, detail) && res.status !== 429) {
      const e = new Error('too large'); e.tooLarge = true; e.model = model; throw e;
    }
    if (isTransientOverload(res.status, detail) && overloadTries < MAX_OVERLOAD_RETRIES) {
      overloadTries += 1;
      await sleep(1000 * Math.pow(2, overloadTries - 1));
      continue;
    }
    if (isRateLimited(res.status, detail)) return viaServerInstead(friendlyError(rateLimitMessage(res, detail)));
    if (res.status >= 500) return viaServerInstead(friendlyError(CassieErrors.say('groq_down')));
    throw new Error(detail || `Request failed (${res.status})`);
  }
}

function friendlyError(msg) { const e = new Error(msg); e.friendly = true; return e; }

/* Cassie's own server (server/worker.js): the same chat call, but with the owner's
   key, a fair daily allowance per person, and Workers AI as a backup brain. */
// signed in → the server knows the student's plan (Plus and Pro belong to an account)
const chatHeaders = () => { const t = authToken(); return { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) }; };
// a request to Cassie's server that never answers is given up on, with a plain message (older browsers: no limit)
const waitAtMost = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
var SERVER_WAIT = { chat: 90000, picture: 60000, hear: 45000 }; // (chat: the server's own backups can take a while)
const tooSlow = (e) => !!e && (e.name === 'TimeoutError' || e.name === 'AbortError');
let serverSource = ''; // (v280) which brain answered the last question on Cassie's server: 'claude', or a backup such as 'groq'
async function serverChat(messages, { model, maxTokens = 2048, onWait, lean = false, brain, q, draw, wait } = {}) {
  let waits = 0;
  while (true) {
    let res;
    try {
      res = await fetch(SERVER + '/chat', {
        method: 'POST',
        headers: chatHeaders(),
        body: JSON.stringify({ uid: installId(), model: model || GROQ_MODELS[0], messages, max_tokens: maxTokens, temperature: 0.6, reasoning_effort: lean ? 'low' : undefined, brain, q: q ? 1 : undefined, draw: draw || undefined }),
        signal: waitAtMost(wait || SERVER_WAIT.chat),
      });
    } catch (e) {
      throw friendlyError(CassieErrors.say(tooSlow(e) ? 'timeout' : 'network'));
    }
    if (res.ok) {
      serverSource = res.headers.get('x-cassie-source') || '';
      const data = await res.json();
      return (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>\s*/g, '').trim();
    }
    let detail = '', code = '';
    try { const er = (await res.json()).error || {}; detail = er.message || ''; code = er.code || ''; } catch (e) { /* ignore */ }
    if (res.status === 413 || (res.status === 400 && isTooLarge(400, detail))) {
      const e = new Error('too large'); e.tooLarge = true; e.model = model; throw e;
    }
    if (code === 'daily_free') { const e = friendlyError(detail); e.dailyFree = true; throw e; } // out of today's free questions: no waiting
    const secs = parseDuration(res.headers.get('retry-after'));
    if ((res.status === 429 || res.status === 503) && secs && secs <= 30 && waits < 2 && !draw) { // (v312: a drawing never waits in line: it falls back at once)
      waits += 1;
      if (onWait) onWait(Math.ceil(secs));
      await sleep(Math.ceil(secs * 1000) + 300);
      continue;
    }
    throw friendlyError(detail || CassieErrors.say('no_answer')); // Cassie's own server words its messages for people
  }
}

/* Text → Groq. Trims old history if the request is too big for the free
   per-minute budget, then tries a roomier model before giving up kindly. */
async function askGroq(msgs, opts = {}) {
  let model = state.groqModel;
  const tried = new Set();
  let historyBudget = 3000; // tokens of chat history to include (trimmed on overflow)
  while (true) {
    tried.add(model);
    const messages = [
      { role: 'system', content: buildSystemPrompt(opts) },
      ...trimHistory(msgs, historyBudget).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
    ];
    try {
      let text = await groqChat(messages, { model, onWait: opts.onWait, rotate: true, noWait: !!state.geminiKey, q: opts.q });
      if (!text) text = await groqChat(messages, { model, onWait: opts.onWait, rotate: true }); // blank once? ask again
      if (!text) throw friendlyError('I went blank on that one. Ask again, maybe in different words.');
      return text;
    } catch (e) {
      if (e.groqLimited) {
        // every Groq model is out for this minute — answer with Gemini instead of waiting
        try { return await geminiFromChat(messages); } catch (g) { /* Gemini busy too: wait for Groq */ }
        return (await groqChat(messages, { model, onWait: opts.onWait, rotate: true, q: opts.q })) || '(no response)';
      }
      if (!e.tooLarge) {
        // Groq (and the server) couldn't answer: try Gemini before giving up.
        if (state.geminiKey) { try { return await geminiFromChat(messages); } catch (g) { /* fall through */ } }
        throw e;
      }
      if (historyBudget > 1000) { historyBudget = Math.floor(historyBudget / 2); continue; } // trim & retry
      const next = GROQ_MODELS.find((m) => !tried.has(m) && m !== e.model);
      if (next) { model = next; historyBudget = 3000; continue; }
      const err = new Error(CassieErrors.say('message_too_long'));
      err.friendly = true;
      throw err;
    }
  }
}

/* Gemini generateContent with model fallback (newest first). */
// Google retires Gemini model names often (gemini-2.5-flash is closed to new keys), so ask which
// models this key can use and pick the newest Flash ones. Remembered for a day, per key.
const GEMINI_FALLBACK = [GEMINI_VISION_MODEL, ...GEMINI_DOC_MODELS, 'gemini-flash-latest', 'gemini-flash-lite-latest'];
function rankGemini(models) {
  const ids = models.filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter((id) => /^gemini-/.test(id) && !/image|tts|audio|live|embed|thinking|computer|robotics|native|aqa|learnlm|banana/i.test(id));
  const ver = (id) => parseFloat((/gemini-(\d+(?:\.\d+)?)/.exec(id) || [0, 0])[1]) || 0;
  const rank = (id) => (/flash-lite/.test(id) ? 2 : /flash/.test(id) ? 0 : /pro/.test(id) ? 4 : 6) + (/preview|exp/.test(id) ? 1 : 0);
  return ids.sort((a, b) => rank(a) - rank(b) || ver(b) - ver(a) || a.length - b.length);
}
let geminiPicked = null;
function forgetGeminiModels() { geminiPicked = null; try { localStorage.removeItem('cassie.geminiModels'); } catch (e) { /* ignore */ } }
async function geminiModels() {
  const tag = String(state.geminiKey || '').slice(-6);
  const fresh = (c) => c && c.tag === tag && Date.now() - c.at < 864e5 && Array.isArray(c.ids) && c.ids.length;
  if (fresh(geminiPicked)) return geminiPicked.ids;
  try { const c = JSON.parse(localStorage.getItem('cassie.geminiModels') || 'null'); if (fresh(c)) { geminiPicked = c; return c.ids; } } catch (e) { /* ignore */ }
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 8000);
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': state.geminiKey }, signal: ctl.signal });
    clearTimeout(t);
    const ids = r.ok ? rankGemini((await r.json()).models || []).slice(0, 4) : [];
    if (ids.length) {
      geminiPicked = { tag, at: Date.now(), ids };
      try { localStorage.setItem('cassie.geminiModels', JSON.stringify(geminiPicked)); } catch (e) { /* ignore */ }
      return ids;
    }
  } catch (e) { /* use the names we know */ }
  return GEMINI_FALLBACK;
}

async function geminiGenerate({ contents, system, maxTokens = 2048, models = null }) {
  const list = [...new Set(models || await geminiModels())];
  let lastErr;
  for (const model of list) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': state.geminiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system || buildSystemPrompt() }] },
        contents,
        generationConfig: { maxOutputTokens: maxTokens, temperature: 0.6 },
      }),
    });
    if (res.ok) {
      const cand = (await res.json()).candidates?.[0];
      const text = (cand?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
      if (!text) return cand?.finishReason === 'SAFETY' ? CassieErrors.say('unsafe') : '(no response)';
      return text;
    }
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch (e) { /* ignore */ }
    if (res.status === 404 || /no longer available|decommission/i.test(detail)) { lastErr = new Error(detail); forgetGeminiModels(); continue; }
    // busy ("high demand", overloaded) or out of free requests: the next Gemini model has its own capacity
    if (res.status >= 500 || isRateLimited(res.status, detail) || /high demand|overloaded|unavailable/i.test(detail)) {
      lastErr = friendlyError(CassieErrors.say('gemini_busy'));
      lastErr.busy = true; lastErr.rateLimited = isRateLimited(res.status, detail);
      continue;
    }
    if (/api key/i.test(detail)) {
      const e = new Error(CassieErrors.say('gemini_key_bad'));
      e.friendly = true; e.keyRejected = true; throw e;
    }
    // refused for this model (newer models can be off for some keys): try the next one
    if (res.status === 403) {
      lastErr = friendlyError(CassieErrors.say('gemini_key_refused'));
      lastErr.keyRejected = true;
      continue;
    }
    throw new Error(detail || `Request failed (${res.status})`);
  }
  if (lastErr && (lastErr.busy || lastErr.keyRejected)) throw lastErr;
  const e = new Error("Google retired the Gemini model I use for files and pictures. I'll be updated soon: meanwhile text questions still work.");
  e.friendly = true; e.cause = lastErr;
  throw e;
}

/* A Groq-style chat ([{role, content}], system first) answered by Gemini. */
function geminiFromChat(messages, { maxTokens = 4096 } = {}) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const toParts = (c) => (Array.isArray(c) ? c : [{ type: 'text', text: String(c) }]).map((p) => {
    const d = p.type === 'image_url' && /^data:([^;]+);base64,(.+)$/.exec((p.image_url && p.image_url.url) || '');
    return d ? { inlineData: { mimeType: d[1], data: d[2] } } : { text: p.text != null ? String(p.text) : '' };
  });
  const contents = messages.filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: toParts(m.content) }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  return geminiGenerate({ contents, system, maxTokens });
}

/* Image reading (vision) → Gemini. `image` = { mimeType, base64 }. */
async function askGeminiVision(msgs, image, opts = {}) {
  const contents = trimHistory(msgs, 3000).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  if (contents.length) {
    contents[contents.length - 1].parts.unshift({ inlineData: { mimeType: image.mimeType, data: image.base64 } });
  }
  return geminiGenerate({ contents, system: buildSystemPrompt(opts) });
}

/* Image reading with only a Groq key: Groq's vision model (up to 5 pictures). */
async function askGroqVision(msgs, images, { system, maxTokens = 2048, onWait } = {}) {
  if (geminiOnly()) {
    const hist = trimHistory(msgs, 2000);
    const last = hist.pop() || { content: 'Please look at these pictures and help me with them.' };
    const contents = [...hist.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      { role: 'user', parts: [...images.map((img) => ({ inlineData: { mimeType: img.mimeType, data: img.base64 } })), { text: last.content }] }];
    while (contents.length && contents[0].role !== 'user') contents.shift();
    return geminiGenerate({ contents, system: system || buildSystemPrompt(), maxTokens });
  }
  const model = state.groqKey ? await discoverGroqVisionModel() : 'vision'; // the server picks its own
  if (!model) {
    const e = new Error('To read pictures, add your free Google (Gemini) API key in Settings. Groq has no picture-reading model on your key right now.');
    e.friendly = true; throw e;
  }
  const hist = trimHistory(msgs, 2000).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
  const last = hist.pop() || { role: 'user', content: 'Please look at this image and help me with it.' };
  const content = [{ type: 'text', text: last.content }, ...images.slice(0, 5).map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } }))];
  const text = await groqChat([{ role: 'system', content: system || buildSystemPrompt() }, ...hist, { role: 'user', content }], { model, maxTokens, onWait });
  return text || '(no response)';
}

/* Claude through Cassie's server: when the owner turned it on (ANTHROPIC_KEY on the server),
   the main chat and photos go to Claude first. Anything that fails falls back below. */
let serverClaude = false, serverPictures = false; // (serverPictures: Gemini pictures with the owner's key)
let lastPhoto = null;
try { serverClaude = sessionStorage.getItem('cassie.claude') === '1'; serverPictures = sessionStorage.getItem('cassie.pictures') === '1'; } catch (e) { /* storage blocked */ }
var serverPay = false, payPrices = null; // (var: buying can start before this part of the file has run)
var serverTrial = false; // (v297) the server has the free trial (its /config says trial: true); until then no trial is offered
var serverCountry = '', serverTier = 'std'; // (v300) where the student really is (Cloudflare's country) and its price tier
try { const pc = JSON.parse(sessionStorage.getItem('cassie.pay') || 'null'); if (pc) { serverPay = !!pc.on; payPrices = pc.prices || null; serverTrial = !!pc.trial; serverCountry = pc.country || ''; serverTier = pc.tier === 'low' ? 'low' : 'std'; } } catch (e) { /* storage blocked */ }
const configReady = !SERVER ? Promise.resolve() : (() => {
  return fetch(SERVER + '/config').then((r) => (r.ok ? r.json() : null)).then((c) => {
    serverClaude = !!(c && c.claude); serverPictures = !!(c && c.pictures);
    // (a test key: only on a tester's device, after opening the app with ?paytest=1)
    let tester = false; try { if (/[?&]paytest=1\b/.test(location.search)) sessionStorage.setItem('cassie.paytest', '1'); tester = sessionStorage.getItem('cassie.paytest') === '1'; } catch (e) { /* storage blocked */ }
    serverPay = !!(c && (c.pay || (c.test && tester))); payPrices = (c && c.prices) || null; serverTrial = !!(c && c.trial);
    serverCountry = /^[A-Z]{2}$/.test((c && c.country) || '') ? c.country : ''; serverTier = c && c.tier === 'low' ? 'low' : 'std';
    try { sessionStorage.setItem('cassie.pay', JSON.stringify({ on: serverPay, prices: payPrices, trial: serverTrial, country: serverCountry, tier: serverTier })); } catch (e) { /* storage blocked */ }
    payLabels();
    try { sessionStorage.setItem('cassie.claude', serverClaude ? '1' : '0'); sessionStorage.setItem('cassie.pictures', serverPictures ? '1' : '0'); } catch (e) { /* storage blocked */ }
  }).catch(() => { /* offline: the usual brains answer */ });
})();
async function askClaudeViaServer(msgs, images, opts = {}) {
  const hist = trimHistory(msgs, 12000).slice(-30).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }));
  const last = hist[hist.length - 1];
  if (images.length && last) last.content = [{ type: 'text', text: last.content || 'Please look at this and help me with it.' }, ...images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.base64}` } }))];
  return serverChat([{ role: 'system', content: buildSystemPrompt(opts) }, ...hist], { brain: 'claude', maxTokens: 4000, onWait: opts.onWait, q: opts.q });
}

/* Pictures: Gemini first (with your key), then Groq's picture reader (your key or the server).
   A busy Gemini never ends the answer. */
async function askPicture(msgs, image, opts = {}) {
  let firstErr = null;
  if (state.geminiKey) {
    try { return await askGeminiVision(msgs, image, opts); } catch (e) { firstErr = e; }
  }
  if (state.groqKey) {
    try { return await askGroqVision(msgs, [image], { system: buildSystemPrompt(opts), onWait: opts.onWait }); } catch (e) { firstErr = firstErr || e; }
  }
  if (SERVER) { // the server tries every picture reader it has (Groq's, then the owner's Gemini)
    try {
      const hist = trimHistory(msgs, 2000).slice(-12).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }));
      const last = hist.pop() || { role: 'user', content: '' };
      const content = [{ type: 'text', text: last.content || 'Please look at this picture and help me with it.' }, { type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.base64}` } }];
      return await serverChat([{ role: 'system', content: buildSystemPrompt(opts) }, ...hist, { role: 'user', content }], { model: 'vision', maxTokens: 2048, onWait: opts.onWait, q: opts.q });
    } catch (e) { firstErr = firstErr || e; }
  }
  if (firstErr) throw firstErr.busy ? friendlyError(CassieErrors.say('pictures_busy')) : firstErr;
  throw new Error('Add your Google (Gemini) API key in Settings to use images.');
}

/* Router: Claude (if the server has it) → text to Groq, pictures to Gemini / Groq vision. */
/* Talk with Cassie: the answer streams in a few words at a time (Groq, straight with your own key
   or through Cassie's server), so she can start speaking the first sentence while the rest is
   still being written. onText(textSoFar) is called as it grows; resolves to the whole answer. */
async function streamChat(messages, onText) {
  const body = { messages, max_tokens: 900, temperature: 0.6, stream: true };
  let res;
  if (state.groqKey) {
    const model = state.groqModel || GROQ_MODELS[0];
    res = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.groqKey }, body: JSON.stringify({ ...body, model, ...(/gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}) }) });
  } else if (SERVER) {
    res = await fetch(SERVER + '/chat', { method: 'POST', headers: chatHeaders(), body: JSON.stringify({ ...body, uid: installId(), model: GROQ_MODELS[0], reasoning_effort: 'low', q: 1 }) });
  } else throw new Error('no brain');
  if (!res.ok) throw new Error('HTTP ' + res.status);
  // an older server answers all at once: that's fine too
  if (!/event-stream/.test(res.headers.get('content-type') || '') || !res.body) {
    const d = await res.json();
    const t = (d.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>\s*/g, '').trim();
    if (t) onText(t);
    return t;
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      try { const piece = JSON.parse(data).choices?.[0]?.delta?.content; if (piece) { text += piece; onText(text.replace(/<think>[\s\S]*?(<\/think>\s*|$)/g, '')); } } catch (e) { /* a partial line */ }
    }
  }
  return text.replace(/<think>[\s\S]*?<\/think>\s*/g, '').trim();
}

async function askCassie(msgs, image, opts = {}) {
  opts = { ...opts, q: true }; // one question on the free daily count (file sections and helpers aren't)
  // spoken answers stream (quickest to start talking); anything that fails uses the usual brains
  if (opts.onDelta && !image && canChat()) {
    try {
      const messages = [{ role: 'system', content: buildSystemPrompt(opts) }, ...trimHistory(msgs, 2500).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }))];
      const t = await streamChat(messages, opts.onDelta);
      if (t) return t;
    } catch (e) { /* the usual way below */ }
  }
  if (SERVER && serverClaude) {
    try { return await askClaudeViaServer(msgs, image ? [image] : [], opts); } catch (e) { /* the usual brains take over */ }
  }
  if (image) return askPicture(msgs, image, opts);
  if (!canChat()) throw new Error('Add your Groq API key in Settings first.');
  return askGroq(msgs, opts);
}

/* ---------- reading whole files: reviewers, summaries, answers ---------- */
// What "take note of everything" means — used for every file, photo and page.
const NOTES_GUIDE = `Take note of EVERYTHING a student could be asked about. One fact per bullet, under the labels below that fit THIS file (a programming module has no people or dates; a history reading does). Never write a label with nothing under it, and never write "None".
**Key terms**: **term**, what it means
**Ideas & explanations**: what each idea is, why it works, what it is for
**Code & examples**: copy every code example exactly inside \`\`\` code blocks, with what it prints or does; worked examples with every step
**Rules, syntax & formulas**: in \`backticks\`, with what each part means (never use * for times outside code)
**Processes**: numbered steps
**Lists, types & comparisons**
**Common mistakes & errors**: what goes wrong, and why
**People**: real people only (full name, who they are), never names used in examples or exercises
**Dates & events**: exact date or year, what happened, causes and effects
**Places, groups & things**: why each matters
**Pictures, tables & charts**: only ones that teach something (a diagram, chart, map, table, or a photo of a person or place): what each shows, every label and value you can read. Skip decorations: backgrounds, borders, icons, logos, title and "Thank you" slides, class rules
**Questions in the file**: exercises or questions it asks
Put the page or slide after a fact when you know it, like (p. 12). Copy names, dates, numbers and code exactly. Never invent anything.`;
// How Cassie writes a reviewer: a study guide that teaches, shaped for the subject (not a list of facts in boxes)
const REVIEWER_GUIDE = `How to write a reviewer, study guide or notes (like the best student in class would):
1. Start with a **bold title** that names the subject and its topics (never the file's name), then **The big picture**: 2 to 4 sentences on what the file is about and why it matters.
2. If the file lists objectives or outcomes, add **What you should be able to do** as a short list.
3. Then go topic by topic, in the file's order. Give each topic a **bold heading** named after the topic itself (never "Pages 1-22" or "Section 2"). Under it: explain the idea in plain words first, then the details; put each key term in **bold** with its meaning where it first appears; add a worked example from the file; and when students often get it wrong, a **Watch out:** line.
4. Shape it for the subject. Programming: the syntax, the code examples copied exactly in \`\`\` code blocks, and what each one prints. Math and physics: each formula, then a problem solved step by step. Science: processes as numbered steps, and what each diagram shows. History, literature and social studies: **People to remember** (real people only) as a table (Person, Why they matter) and a **Timeline** in order as a table (Date, What happened). Never write a label with nothing under it, and never write "None".
5. Use a small table when something is compared (like a function and a method).
6. End with **Quick review**: a table of every key term and its one line meaning.
7. Then **Practice questions**: 10 of them, mixed: multiple choice, identification, and at least 4 that make the student use the idea (what does this code print, find the bug, solve this problem, explain why). Never ask about names used in examples, page numbers or trivia. Then **Answers**, each with one short line on why.
Write each fact once: never the same list or the same point twice. Skip decorations (backgrounds, borders, logos, title and "Thank you" slides, class rules) and never write a section about the file's pictures: say what a diagram shows inside its topic. If the file itself gets a name, date or fact wrong, keep what it teaches but list it under **Notes on your file** at the end (what it says, and what is correct).
Put code, commands and formulas in \`backticks\` and never use * for times outside code. Put the page or slide in brackets after a fact when you know it, like (p. 12). Stick to the file: don't invent facts that aren't in it.`;
const REVIEWER_TAIL = 'End with **Quick review** (a table of every key term and its meaning), then **Practice questions** (10, mixed, with at least 4 that make the student use the idea) and **Answers** with one line on why each is right.';
const DOC_INSTRUCTION = `The user attached a file, and you are told what KIND it is (PDF, PowerPoint slides, Word document, text, or a photo). Refer to it correctly: say "slide 3" for a presentation, "page 3" for a PDF, "the document" for Word/text, "the photo" for a picture. Its full content is given to you (the text, and for PDFs and slides also the pictures, diagrams, charts, and tables, or notes describing them). You HAVE the whole file: never ask them to paste the text or upload it again, and never say you can't see images or can't make files.
Do exactly what they ask with it, a reviewer, study guide, summary, outline, notes, flashcards, practice quiz, or answers to questions in it.
For a reviewer, notes, summary or study guide: follow the file's order and cover EVERY page, section, slide or topic, don't stop early or skip the middle. Keep every key term, number, formula, code example, process, and (when the file has them) every person, date, place and event, and say what each diagram, chart, table or picture shows and why it matters.
${REVIEWER_GUIDE}
The app puts Save-as Word / PDF / Image / Text buttons under every answer, so if they want a file, just write the complete content, don't tell them to copy it anywhere.`;

function leanDocSystem() {
  let sp = `You are Cassie, a sharp, warm study buddy. Formatting: lead with what matters; label sections with a short **bold** phrase on its own line (never # headings); tight bullet points; key terms in **bold**; plain-text math (no LaTeX); a small table only when it truly helps.`;
  if (state.level && LEVEL_LABELS[state.level]) sp += ` Explain at a ${LEVEL_LABELS[state.level]} level.`;
  sp += ' Answer in the language they write in: English, Filipino, or Taglish mixed the way they mix it, with technical terms in English.';
  sp += langInstruction();
  return sp + '\n\n' + DOC_INSTRUCTION;
}

function fileToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = reject;
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.readAsDataURL(blob);
  });
}
// Downscale any image blob to a JPEG (keeps requests small). Returns { mimeType, base64 } or null.
function blobToJpeg(blob, maxDim = 1000) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (img.width < 48 || img.height < 48) { resolve(null); return; } // bullets, icons, logos
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve({ mimeType: 'image/jpeg', base64: c.toDataURL('image/jpeg', 0.82).split(',')[1] });
    };
    img.src = url;
  });
}

// Pictures inside a file: slide/Word images, or rendered PDF pages that hold figures.
async function docImages(doc, max, onlyPages) {
  const out = [];
  try {
    if (doc.kind === 'pdf') {
      if (!doc.pdfDoc) doc.pdfDoc = openPdf(await doc.file.arrayBuffer()); // open once, reuse
      const pdf = await doc.pdfDoc;
      const pages = (onlyPages || (doc.visualPages && doc.visualPages.length ? doc.visualPages : [...Array(Math.min(pdf.numPages, max)).keys()].map((i) => i + 1))).slice(0, max);
      for (const n of pages) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: Math.min(2, 1100 / Math.max(base.width, base.height)) });
        const c = document.createElement('canvas');
        c.width = Math.round(vp.width); c.height = Math.round(vp.height);
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        out.push({ mimeType: 'image/jpeg', base64: c.toDataURL('image/jpeg', 0.8).split(',')[1], label: `page ${n}` });
      }
      return out;
    }
    await loadScript(JSZIP_URL);
    const zip = await window.JSZip.loadAsync(await doc.file.arrayBuffer());
    const isPic = (n) => /\.(png|jpe?g|gif|bmp|webp)$/i.test(n);
    let targets = []; // [{ path, label }]
    if (doc.kind === 'pptx') {
      const slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
        .sort((a, b) => (+a.match(/slide(\d+)/)[1]) - (+b.match(/slide(\d+)/)[1]));
      for (const sl of slides) {
        const num = sl.match(/slide(\d+)/)[1];
        const rel = zip.files[`ppt/slides/_rels/slide${num}.xml.rels`];
        if (!rel) continue;
        const xml = await rel.async('string');
        (xml.match(/Target="\.\.\/media\/[^"]+"/g) || []).forEach((t) => {
          const path = 'ppt/media/' + t.slice('Target="../media/'.length, -1);
          if (isPic(path) && !targets.some((x) => x.path === path)) targets.push({ path, label: `slide ${num}` });
        });
      }
    } else {
      targets = Object.keys(zip.files).filter((n) => /^word\/media\//.test(n) && isPic(n))
        .sort((a, b) => (+(a.match(/(\d+)/) || [0, 0])[1]) - (+(b.match(/(\d+)/) || [0, 0])[1]))
        .map((path, i) => ({ path, label: `picture ${i + 1}` }));
    }
    for (const t of targets) {
      if (out.length >= max) break;
      const blob = await zip.files[t.path].async('blob');
      if (blob.size < 4000) continue; // tiny decorations
      const img = await blobToJpeg(blob, 1000);
      if (img) out.push({ ...img, label: t.label });
    }
  } catch (e) { /* pictures are a bonus — text still works */ }
  return out;
}

// Split long text into parts at paragraph boundaries.
function splitChunks(text, size) {
  const parts = [];
  let cur = '';
  for (const para of text.split(/\n{2,}/)) {
    if (cur && cur.length + para.length + 2 > size) { parts.push(cur); cur = ''; }
    if (para.length > size) {
      for (let i = 0; i < para.length; i += size) parts.push(para.slice(i, i + size));
      continue;
    }
    cur += (cur ? '\n\n' : '') + para;
  }
  if (cur) parts.push(cur);
  return parts;
}

// Earlier turns, kept small (a document conversation can't afford the full history).
function compactHistory(history, budget = 1500) {
  return trimHistory(history.filter((m) => m && m.content), budget)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
}

/* With a Gemini key: send the WHOLE file — PDFs natively (Gemini sees every
   page, diagrams included), slides/Word as text plus their pictures. */
async function geminiDocument(doc, request, history, onStatus) {
  const parts = [];
  if (doc.kind === 'pdf' && doc.file.size <= 14 * 1024 * 1024) {
    onStatus(`Reading all of ${doc.name}: pages, pictures and diagrams…`);
    parts.push({ inlineData: { mimeType: 'application/pdf', data: await fileToBase64(doc.file) } });
    parts.push({ text: `(That is "${doc.name}": a ${KIND_WORD[doc.kind] || 'file'}, ${doc.label}.)` });
  } else {
    onStatus(`Reading ${doc.name} and its pictures…`);
    if (doc.text) parts.push({ text: `File "${doc.name}": a ${KIND_WORD[doc.kind] || 'file'} (${doc.label}):\n"""\n${doc.text.slice(0, 500000)}\n"""` });
    const imgs = await docImages(doc, 16);
    imgs.forEach((img) => { parts.push({ text: `[Picture from ${img.label}]` }); parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } }); });
  }
  parts.push({ text: request });
  const contents = compactHistory(history, 3000).map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  while (contents.length && contents[0].role !== 'user') contents.shift();
  contents.push({ role: 'user', parts });
  onStatus('Writing it up…');
  const whole = WHOLE_FILE_RE.test(request) || wantsStudyFile(request);
  return geminiGenerate({ contents, system: buildSystemPrompt({ tutor: false }) + '\n\n' + DOC_INSTRUCTION, maxTokens: whole ? 32768 : 8192 });
}

/* With only a Groq key: read the file part by part (the free tier has a small
   per-minute budget), take notes on each part, then write the final answer. */
const GROQ_DOC_PART = 9000;   // characters per part (~2.3k tokens)
const GROQ_DOC_MAX_PARTS = 50; // ≈ 180+ pages
// "pages 5-12" / "page 3" / "slides 2 to 6" in the request → only those pages of the file.
function pagesAskedFor(text, request) {
  const m = (request || '').match(/\b(?:pages?|slides?|p{1,2}\.)\s*(\d{1,4})(?:\s*(?:-|–|—|to|through|until)\s*(\d{1,4}))?/i);
  if (!m || !/\[(?:Page|Slide) \d+\]/.test(text)) return text;
  const from = +m[1], to = Math.max(from, +(m[2] || m[1]));
  const keep = text.split(/(?=\[(?:Page|Slide) \d+\])/).filter((block) => {
    const n = +((block.match(/^\[(?:Page|Slide) (\d+)\]/) || [])[1] || 0);
    return n >= from && n <= to;
  });
  return keep.length ? keep.join('') : text;
}
// Which pages a part of the file covers, from its [Page N] / [Slide N] markers.
function partSpan(part, fallback) {
  const nums = [...part.matchAll(/\[(Page|Slide) (\d+)\]/g)].map((m) => +m[2]);
  if (!nums.length) return fallback;
  const word = /\[Slide /.test(part) ? 'slide' : 'page';
  const lo = Math.min(...nums), hi = Math.max(...nums);
  return lo === hi ? `${word} ${lo}` : `${word}s ${lo}-${hi}`;
}
// Which pages a group of notes covers, from their [Pages 4-7] labels (older notes wrote 4–7).
function groupSpan(group) {
  const nums = [], word = /^\[Slide/i.test(group[0] || '') ? 'slides' : 'pages';
  group.forEach((n) => { const m = n.match(/^\[(?:Pages?|Slides?) (\d+)(?:\s*(?:-|–|to)\s*(\d+))?/i); if (m) nums.push(+m[1], +(m[2] || m[1])); });
  if (!nums.length) return '';
  const lo = Math.min(...nums), hi = Math.max(...nums);
  return lo === hi ? `${word.slice(0, -1)} ${lo}` : `${word} ${lo}-${hi}`;
}
// Asking for everything (a reviewer, notes, a summary…) rather than one question about the file.
const WHOLE_FILE_RE = /\b(reviewers?|review|notes?|summar\w*|outline|study guide|everything|whole|entire|complete|all (?:the )?(?:pages|details|info\w*)|important (?:details|points|facts)|key (?:points|facts|details)|take note|flash ?cards?|buod|lahat)\b/i;

// Notes from the pictures in a file: every page with a picture (every page of a
// scanned PDF), four at a time, so diagrams, tables and scanned text aren't missed.
async function pictureNotes(doc, onStatus, waitNote) {
  if (state.groqKey && !(await discoverGroqVisionModel())) return [];
  const out = [];
  let batches;
  if (doc.kind === 'pdf') {
    const pages = (doc.visualPages || []).slice(0, 48);
    batches = [];
    for (let i = 0; i < pages.length; i += 4) batches.push({ pages: pages.slice(i, i + 4) });
  } else {
    const imgs = await docImages(doc, 16);
    batches = [];
    for (let i = 0; i < imgs.length; i += 4) batches.push({ imgs: imgs.slice(i, i + 4) });
  }
  for (let i = 0; i < batches.length; i++) {
    const imgs = batches[i].imgs || await docImages(doc, 4, batches[i].pages);
    if (!imgs.length) continue;
    const labels = imgs.map((x) => x.label).join(', ');
    onStatus(`Looking at the pictures: ${labels} (${i + 1} of ${batches.length})…`);
    try {
      const note = await askGroqVision([{ role: 'user', content: `These are ${labels} from "${doc.name}". For each one, take study notes. If it is mostly text, write out ALL of its important content. If it is a diagram, table, chart or picture, say what it shows and every label and value you can read. Skip decorations (backgrounds, borders, logos, title and "Thank you" slides, class rules): write nothing about them.\n\n${NOTES_GUIDE}` }],
        imgs, { system: 'You turn pages and pictures from a student\'s file into accurate, complete study notes. Bullets only. Never invent anything you cannot read.', maxTokens: 1500, onWait: waitNote(`Looking at ${labels}…`) });
      if (note) out.push(`[${labels.replace(/^\w/, (c) => c.toUpperCase())}: pictures]\n${note}`);
    } catch (e) {
      if (e.friendly && /limit|free questions/i.test(e.message)) break; // out of budget: keep what we have
    }
  }
  return out;
}

// Pull "@@PERSON: …", "@@DATE: …", "@@TERM: …" lines out of a section into the master lists.
// The same person, date or term from two parts is kept once ("Gen. Emilio Aguinaldo" = "Emilio Aguinaldo",
// "June 12 , 1898" = "June 12, 1898"), with the fuller of the two descriptions.
const plainText = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const HONORIFICS = /^(?:(?:major|maj|lieutenant|lt|brigadier|general|gen|colonel|col|captain|capt|admiral|adm|dr|mrs|mr|ms|sir|president|pres|senator|sen|governor-general|gov-gen|governor|gov|saint|st|father|fr|rev)\.?\s+)+/;
function personKey(name) {
  const w = plainText(name).replace(/[^a-z\s.-]/g, ' ').replace(/\s+/g, ' ').trim().replace(HONORIFICS, '').replace(/\./g, ' ').split(/\s+/).filter(Boolean);
  return w.length > 1 ? `${w[0]} ${w[w.length - 1]}` : w.join(' ');
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function dateParts(t) {
  const s = plainText(t), y = +((s.match(/\b(1\d{3}|20\d{2})\b/) || [])[1] || 0);
  const m = MONTH_NAMES.findIndex((n) => new RegExp(`\\b${n.slice(0, 3).toLowerCase()}`).test(s));
  const d = +((s.replace(/\b\d{3,4}\b/g, ' ').match(/\b(\d{1,2})(?:st|nd|rd|th)?\b/) || [])[1] || 0);
  return { y, m, d: d >= 1 && d <= 31 ? d : 0 };
}
// one way to write a date: "June 12, 1898" (a date it can't read stays as it was)
function tidyDate(t) {
  const { y, m, d } = dateParts(t);
  if (y && m >= 0 && d && /^[\w\s,.]+$/.test(t)) return `${MONTH_NAMES[m]} ${d}, ${y}`;
  if (y && m >= 0 && !d && /^[\w\s,.]+$/.test(t)) return `${MONTH_NAMES[m]} ${y}`;
  return String(t).replace(/(\d)\s+,/g, '$1,').trim();
}
const factWords = (t) => new Set(plainText(t).match(/[a-z]{4,}/g) || []);
const sameFact = (a, b) => { const x = factWords(a), y = factWords(b); if (!x.size || !y.size) return true; let n = 0; x.forEach((w) => { if (y.has(w)) n++; }); return n / Math.min(x.size, y.size) >= 0.5; };
function takeMasterLines(md, lists) {
  return md.replace(/^\s*[-*•]?\s*@@\s*(PERSON|DATE|TERM)\s*:[ \t]*(.*)$/gim, (_, kind, body) => {
    if (!body.trim() || /^(none|n\/a|-)\b/i.test(body.trim())) return '';
    const [head, ...rest] = body.split(/\s+[—–|-]\s+/);
    const key = kind.toUpperCase();
    let h = (head || '').replace(/\*\*/g, '').trim();
    const tail = rest.join(', ').trim();
    if (!h) return '';
    if (key === 'DATE') h = tidyDate(h);
    const k = key === 'PERSON' ? personKey(h) : key === 'TERM' ? plainText(h).replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim() : h.toLowerCase();
    const same = lists[key].find((x) => x.k === k && (key !== 'DATE' || sameFact(x.tail, tail)));
    if (!same) lists[key].push({ head: h, tail, k });
    else { // the same one again: keep the fuller name and description
      if (key === 'PERSON' && h.replace(HONORIFICS, '').length > same.head.length) same.head = h;
      if (tail.length > same.tail.length) same.tail = tail;
    }
    return '';
  }).split('\n').filter((l) => !/@@/.test(l)).join('\n') // (and nothing about the markers ever reaches the student)
    .replace(/\n{3,}/g, '\n\n').trim();
}
function masterListsMd(lists) {
  const order = (x) => { const { y, m, d } = dateParts(x.head); return (y || 9999) * 10000 + (m + 1) * 100 + d; };
  const cell = (t) => String(t).replace(/\|/g, '/').replace(/\n/g, ' ').trim();
  let md = '';
  if (lists.PERSON.length) md += `**People to remember**\n\n| Person | Why they matter |\n| --- | --- |\n${lists.PERSON.map((x) => `| **${cell(x.head)}** | ${cell(x.tail)} |`).join('\n')}\n\n`;
  if (lists.DATE.length) md += `**Timeline**\n\n| Date | What happened |\n| --- | --- |\n${[...lists.DATE].sort((a, b) => order(a) - order(b)).map((x) => `| **${cell(x.head)}** | ${cell(x.tail)} |`).join('\n')}\n\n`;
  if (lists.TERM.length) md += `**Key terms: quick review**\n\n| Term | What it means |\n| --- | --- |\n${lists.TERM.map((x) => `| **${cell(x.head)}** | ${cell(x.tail)} |`).join('\n')}\n\n`;
  return md.trim();
}

// A reviewer, tidied before the student sees it: no section about the file's decorations, each point
// once, dates written one way, and no heading with nothing under it. With `lists` (the people, timeline
// and key terms gathered from the whole file), the sections' own lists of those go: they'd say it twice.
const NOTE_LISTS_RE = /^(?:key terms?(?: definitions)?|people|persons|people to remember|dates?(?: (?:&|and) (?:events|times))?|timeline(?::.*)?|every date)$/i;
const PICTURES_RE = /^(?:pictures?,? tables? (?:&|and) charts?|pictures?|visuals?|images?)$/i;
const DECOR_RE = /thank you for (?:listening|watching)|ink[- ]?splash|\bdecorative\b|background (?:graphics?|images?|texture|design)|textured (?:\w+ )?background|class rules|^\W*-\s*end\s*-\W*$/i;
function cleanReviewer(md, { lists = null } = {}) {
  const heading = (l) => { const m = l.match(/^\s*(?:#{1,4}\s+)?\*\*([^*]+?)\*\*:?\s*$/) || l.match(/^\s*#{1,4}\s+(.+?)\s*$/); return m ? m[1].replace(/:$/, '').trim() : null; };
  const seen = new Set(), out = [];
  let fence = false, skip = false;
  for (const raw of String(md).split('\n')) {
    if (/^\s*```/.test(raw)) { fence = !fence; if (!skip) out.push(raw); continue; }
    if (fence) { if (!skip) out.push(raw); continue; }
    const h = heading(raw);
    if (h) {
      skip = PICTURES_RE.test(h) || (!!lists && NOTE_LISTS_RE.test(h));
      if (!skip) out.push(raw);
      continue;
    }
    // a skipped section's own list goes; a sentence after it is the next point, so it stays
    if (skip && (!raw.trim() || /^\s*(?:[-*•]|\d+[.)]|\|)\s?/.test(raw) || /^\s{2,}\S/.test(raw))) continue;
    skip = false;
    if (DECOR_RE.test(raw)) continue;
    let line = raw.replace(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})\s*,?\s+(\d{4})\b/g, (_, mo, d, y) => `${tidyDate(`${mo} ${d} ${y}`)}`);
    // the same point twice (a bullet or a Watch out line): keep the first
    if (/^\s*(?:[-*•]|\*\*Watch out)/.test(line)) {
      const k = plainText(line).replace(/\((?:p|pp|page|slide|slides)\.?\s*[\d,\s-]+\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
      if (k.length > 12) { if (seen.has(k)) continue; seen.add(k); }
    }
    out.push(line);
  }
  // a heading with nothing under it (before the next heading, or at the end) goes
  const kept = [];
  for (let i = 0; i < out.length; i++) {
    if (heading(out[i]) !== null) {
      let j = i + 1;
      while (j < out.length && !out[j].trim()) j++;
      if (j >= out.length || heading(out[j]) !== null) continue;
    }
    kept.push(out[i]);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// A part of a reviewer that ran out of room stops mid-sentence ("**Graph b"): ask once for the rest.
function looksCut(md, maxTokens) {
  const t = String(md).replace(/^\s*[-*•]?\s*@@.*$/gm, '').trimEnd();
  if (!t) return false;
  if ((t.match(/```/g) || []).length % 2) return true;
  const last = t.split('\n').pop().trim();
  if ((last.match(/\*\*/g) || []).length % 2) return true;
  if (/^\|/.test(last) && !/\|$/.test(last)) return true;
  if (/[,;(–—-]$/.test(last)) return true;
  return estimateTokens(md) >= maxTokens * 0.85 && !/[.!?)\]"'”’`|*:]$/.test(last);
}
async function finishCut(md, sys, maxTokens, waitNote) {
  if (!looksCut(md, maxTokens)) return md;
  try {
    const more = await groqChat([{ role: 'system', content: sys }, { role: 'user', content: `This part of a study guide stopped in the middle because it ran out of room:\n"""\n${String(md).slice(-2500)}\n"""\nWrite only what comes next: finish the sentence it stopped in, then the rest of that part. Don't repeat anything already written.` }],
      { maxTokens: 1500, lean: true, rotate: true, onWait: waitNote('Finishing it…') });
    if (!more || !more.trim()) return md;
    return String(md).replace(/\s+$/, '') + (/^[\s.,;:!?)]/.test(more) ? '' : ' ') + more.trim();
  } catch (e) { return md; } // (what's there is still worth having)
}

// The accuracy check: every Watch out line and every practice answer is checked against the file.
// One the file doesn't support goes (an answer takes its question with it), and mistakes in the
// file itself are listed under "Notes on your file" for the student to check with the teacher.
async function checkReviewer(md, source, waitNote, onStatus) {
  const lines = String(md).split('\n');
  const isHead = (l) => /^\s*(?:#{1,4}\s+)?\*\*[^*]+\*\*:?\s*$/.test(l);
  const headAt = (re) => lines.findIndex((l) => isHead(l) && re.test(l));
  // numbered items of a section: [{ n, from, to }] (a question can run over several lines)
  const items = (start) => {
    const out = [];
    if (start < 0) return out;
    for (let i = start + 1; i < lines.length && !isHead(lines[i]); i++) {
      const m = lines[i].match(/^\s*(\d+)[.)]\s+/);
      if (m) out.push({ n: +m[1], from: i, to: i });
      else if (out.length && lines[i].trim()) out[out.length - 1].to = i;
    }
    return out;
  };
  const qs = items(headAt(/practice questions|self-test/i)), as = items(headAt(/\*\*answers?\b/i));
  const watch = lines.map((l, i) => ({ l, i })).filter((x) => /\*\*Watch out:?\*\*/i.test(x.l));
  if (!watch.length && !as.length) return md;
  const text = (x) => lines.slice(x.from, x.to + 1).join(' ').replace(/\s+/g, ' ').trim();
  const list = [
    ...watch.map((w, k) => `W${k + 1}: ${w.l.replace(/^\s*[-*•]\s*/, '').trim()}`),
    ...as.map((a) => { const q = qs.find((x) => x.n === a.n); return `A${a.n}: ${q ? text(q) + ' ANSWER: ' : ''}${text(a)}`; }),
  ];
  onStatus('Checking it for mistakes…');
  let out = '';
  try {
    out = await groqChat([{ role: 'system', content: 'You check study guides for mistakes against the source they were made from. You are careful and brief.' },
      { role: 'user', content: `The source (a student's file, or notes taken from it):\n"""\n${String(source).slice(0, 12000)}\n"""\n\nThese lines are from a study guide made from it:\n${list.join('\n')}\n\nCheck each line against the source. For a line that is wrong, mixes things up, or says something the source does not support, write: DROP W2 (or DROP A5). Then, only if you are sure the source itself has a mistake (a misspelled name, a wrong date, a wrong fact), write: NOTE: what the file says, and what is correct. At most 5 notes. Write nothing else. If everything is right, write OK.` }],
      { maxTokens: 700, lean: true, rotate: true, onWait: waitNote('Checking it for mistakes…') });
  } catch (e) { return md; } // (no check is better than no reviewer)
  const drops = new Set([...String(out).matchAll(/DROP\s+([WA])\s*(\d+)/gi)].map((m) => m[1].toUpperCase() + m[2]));
  const notes = [...String(out).matchAll(/^\s*[-*•]?\s*NOTE:\s*(.{10,300})$/gim)].map((m) => m[1].trim()).slice(0, 5);
  // a check that throws out most of the guide is the check going wrong, not the guide
  if (drops.size > Math.max(2, (watch.length + as.length) * 0.6)) drops.clear();
  const gone = new Set();
  watch.forEach((w, k) => { if (drops.has(`W${k + 1}`)) gone.add(w.i); });
  as.forEach((a) => {
    if (!drops.has(`A${a.n}`)) return;
    for (let i = a.from; i <= a.to; i++) gone.add(i);
    const q = qs.find((x) => x.n === a.n);
    if (q) for (let i = q.from; i <= q.to; i++) gone.add(i);
  });
  let kept = lines.filter((_, i) => !gone.has(i));
  if (gone.size) { // number what's left 1, 2, 3… again (questions and answers alike)
    let n = 0, inList = false;
    kept = kept.map((l) => {
      if (isHead(l)) { inList = /practice questions|self-test|\*\*answers?\b/i.test(l); n = 0; return l; }
      return inList ? l.replace(/^(\s*)\d+([.)]\s+)/, (_, sp, p) => `${sp}${++n}${p}`) : l;
    });
  }
  let result = kept.join('\n');
  if (notes.length) {
    const box = `**Notes on your file**\n${notes.map((x) => `- ${x}`).join('\n')}\n- If one of these comes up on a test, follow your teacher's version.`;
    const at = result.search(/^\s*\*\*Practice questions\*\*/im);
    result = at > -1 ? `${result.slice(0, at)}${box}\n\n${result.slice(at)}` : `${result}\n\n${box}`;
  }
  return result;
}
// a reviewer, finished: tidied, then checked against the file
async function polishReviewer(md, source, waitNote, onStatus, lists) {
  return checkReviewer(cleanReviewer(md, { lists }), source, waitNote, onStatus);
}

// notesOnly: notes of one file for a reviewer of several (never a reviewer of its own: that one is written once, from all of them)
async function groqDocument(doc, request, history, onStatus, { notesOnly = false } = {}) {
  const sys = leanDocSystem();
  const waitNote = (label) => (secs) => onStatus(`${label} (free per-minute limit: continuing in ${secs}s)`);
  const whole = WHOLE_FILE_RE.test(request) || wantsStudyFile(request);
  const reviewer = whole && !notesOnly;
  const text = pagesAskedFor(doc.text || '', request);
  const visualNotes = doc.hasVisuals ? await pictureNotes(doc, onStatus, waitNote) : [];
  if (!text && !visualNotes.length) {
    throw friendlyError(CassieErrors.say('scanned_file', { name: doc.name }));
  }
  const hist = compactHistory(history, 800);

  // A short file: read it all in one go.
  const visualAll = visualNotes.join('\n\n');
  if (estimateTokens(text) <= 3800 && visualAll.length < 6000) {
    onStatus(`Reading ${doc.name}…`);
    try {
      const reply = await groqChat([{ role: 'system', content: sys }, ...hist,
        { role: 'user', content: `File "${doc.name}": a ${KIND_WORD[doc.kind] || 'file'} (${doc.label}):\n"""\n${text}\n"""${visualAll ? `\n\nNotes on the pictures and pages in the file:\n${visualAll}` : ''}\n\n${request}` }],
        { maxTokens: 3500, lean: true, rotate: true, onWait: waitNote('Reading…') });
      if (reply && reviewer) return polishReviewer(await finishCut(reply, sys, 3500, waitNote), `${text}\n\n${visualAll}`, waitNote, onStatus);
      if (reply) return reply;
    } catch (e) { if (!e.tooLarge) throw e; /* fall through to reading in parts */ }
  }

  // A long file: careful notes on every part, in order.
  let parts = text ? splitChunks(text, GROQ_DOC_PART) : [];
  const truncated = parts.length > GROQ_DOC_MAX_PARTS;
  if (truncated) parts = parts.slice(0, GROQ_DOC_MAX_PARTS);
  const NOTE_SYS = `You take complete, accurate study notes from one part of a student's file.\n${NOTES_GUIDE}\nBullets only, no intro. Be thorough: usually 250 to 500 words, more if the part is dense.`;
  // if a part is too big for the model right now, split it in two and try again
  const noteFor = async (chunk, label, depth = 0) => {
    try {
      return await groqChat([{ role: 'system', content: NOTE_SYS }, { role: 'user', content: `${label} of "${doc.name}":\n"""\n${chunk}\n"""` }],
        { maxTokens: 1300, lean: true, rotate: true, onWait: waitNote(`Reading ${label}…`) });
    } catch (e) {
      if (!e.tooLarge || depth >= 2 || chunk.length < 1500) throw e;
      const half = Math.ceil(chunk.length / 2);
      return `${await noteFor(chunk.slice(0, half), label, depth + 1)}\n${await noteFor(chunk.slice(half), label, depth + 1)}`;
    }
  };
  const notes = [];
  let span = 'the start';
  if (doc.preNoted) notes.push(...parts); // (already notes, from each file: never notes of notes)
  else for (let i = 0, t0 = Date.now(); i < parts.length; i++) {
    span = partSpan(parts[i], span);
    // (v288) a long read: which part of how many, and about how long is left once one part has been timed
    const left = i ? ` ${timeLeft(((Date.now() - t0) / i) * (parts.length - i) / 1000)}` : '';
    onStatus(`Reading ${span} of ${doc.name}: part ${i + 1} of ${parts.length}…${left}`);
    notes.push(`[${span.replace(/^\w/, (c) => c.toUpperCase())}]\n${await noteFor(parts[i], span.replace(/^\w/, (c) => c.toUpperCase()))}`);
  }
  notes.push(...visualNotes);
  // picture notes slot in by page, so everything reads in the file's order
  const firstNum = (n) => { const m = n.match(/^\[(?:Pages?|Slides?) (\d+)/i); return m ? +m[1] : Infinity; };
  notes.sort((x, y) => firstNum(x) - firstNum(y));
  const tail = truncated ? `\n\n*This file is very long, so I read the first ${GROQ_DOC_MAX_PARTS} parts. Add your free Gemini key in Settings and I'll read the whole file, pictures included, in one go.*` : '';
  if (notesOnly) return notes.join('\n\n') + tail;

  // One answer from the notes (shrinking them if the model says it's too long).
  const finalFrom = async (list, ask, maxTokens = 3000) => {
    for (let budget = 16000, tries = 0; ; budget = Math.floor(budget * 0.6), tries++) {
      let combined = list.join('\n\n');
      if (combined.length > budget) {
        const each = Math.floor(budget / list.length);
        combined = list.map((n) => n.slice(0, each)).join('\n\n');
      }
      try {
        return await groqChat([{ role: 'system', content: sys },
          { role: 'user', content: `Complete study notes from "${doc.name}" (in order):\n"""\n${combined}\n"""\n\nUsing these notes as the file's content: ${ask}` }],
          { maxTokens: tries ? Math.min(maxTokens, 2200) : maxTokens, lean: true, rotate: true, onWait: waitNote('Writing it up…') });
      } catch (e) { if (!e.tooLarge || tries >= 2) throw e; }
    }
  };

  // A question about the file: answer from the parts that matter most.
  if (!whole) {
    const words = (request.toLowerCase().match(/\p{L}{4,}/gu) || []).filter((w) => !STOP.has(w));
    const score = (n) => words.reduce((t, w) => t + (n.toLowerCase().includes(w) ? 1 : 0), 0);
    let picked = notes;
    if (notes.join('\n\n').length > 16000) {
      const ranked = notes.map((n, i) => ({ n, i, s: score(n) })).sort((a, b) => b.s - a.s);
      const keep = new Set();
      let used = 0;
      for (const r of ranked) { if (used + r.n.length > 16000 && keep.size) break; keep.add(r.i); used += r.n.length; }
      picked = notes.filter((_, i) => keep.has(i));
    }
    onStatus('Putting it all together…');
    return (await finalFrom(picked, request)) + tail;
  }

  // A reviewer / notes of a long file: write it section by section so nothing is dropped,
  // then add the people, timeline and key terms from the WHOLE file, and practice questions.
  const groups = [];
  for (const n of notes) {
    const g = groups[groups.length - 1];
    if (g && g.join('\n\n').length + n.length < 11000) g.push(n); else groups.push([n]);
  }
  if (groups.length === 1) {
    onStatus('Putting it all together…');
    const one = await finishCut(await finalFrom(notes, `${request}\n\nCover every note above. ${REVIEWER_TAIL}`, 3500), sys, 3500, waitNote);
    return (await polishReviewer(one, notes.join('\n\n'), waitNote, onStatus)) + tail;
  }
  const lists = { PERSON: [], DATE: [], TERM: [] };
  const sections = [];
  const writeSection = async (group, i, n, depth = 0) => {
    const where = groupSpan(group) || `section ${i + 1}`;
    onStatus(`Writing it up: ${where} (section ${i + 1} of ${n})…`);
    try {
      return await groqChat([{ role: 'system', content: sys },
        { role: 'user', content: `Study notes from ${where} of "${doc.name}" (section ${i + 1} of ${n}):\n"""\n${group.join('\n\n')}\n"""\n\nThe student asked: ${request}\n\nWrite ONLY this part of the reviewer, following steps 3 to 5 of the guide: a bold heading for each topic, named after the topic; explain it, then the details; key terms in bold; the examples (code exactly, in code blocks, with what it prints); **Watch out:** lines. Cover every note above, in order, and keep every name, date, number, formula and code example. The notes are sorted under labels (Key terms, Ideas, People, Dates & events, Places, Pictures…): those labels are NOT headings, so organise by topic and write each fact once. Don't write lists of people, dates or key terms here (the @@ lines below collect them), and no section about the file's pictures: say what a diagram shows inside its topic. No big picture, no quick review and no practice questions (those come at the end).\nThen, after it, add one line for every key term, and for every real person and every date in these notes (none for names used in examples), exactly like this:\n@@TERM: term - what it means\n@@PERSON: full name - who they are / what they did\n@@DATE: date or time - what happened\nWrite no other line with @@ in it, and none for a kind this part doesn't have.` }],
        { maxTokens: 3200, lean: true, rotate: true, onWait: waitNote(`Writing ${where}…`) }).then((md) => finishCut(md, sys, 3200, waitNote));
    } catch (e) {
      if (!e.tooLarge || depth >= 1 || group.length < 2) throw e;
      const half = Math.ceil(group.length / 2);
      return `${await writeSection(group.slice(0, half), i, n, depth + 1)}\n\n${await writeSection(group.slice(half), i, n, depth + 1)}`;
    }
  };
  for (let i = 0; i < groups.length; i++) {
    sections.push(takeMasterLines(await writeSection(groups[i], i, groups.length), lists)); // (its topics are its headings)
  }
  const master = masterListsMd(lists);
  let questions = '', big = '', title = '';
  try {
    onStatus('Writing practice questions…');
    const whole = sections.join('\n\n').slice(0, 12000);
    let out = await groqChat([{ role: 'system', content: sys },
      { role: 'user', content: `The reviewer of all of "${doc.name}":\n"""\n${whole}\n"""\n\nWrite three things. First one line: TITLE: the subject and its topics, like "Readings in Philippine History: The Birth of a Nation" (never the file's name). Then **The big picture**: 2 to 4 sentences on what this file is about and why it matters. Then **Practice questions** that cover the whole file, following step 7 of the guide: 10 questions, mixed, with at least 4 that make the student use the ideas (what does this code print, find the bug, solve this problem, explain why), never about names used in examples or page numbers; then **Answers**, each with one short line on why.` }],
      { maxTokens: 2000, lean: true, rotate: true, onWait: waitNote('Writing practice questions…') });
    const named = out.match(/^\s*\**\s*TITLE\s*:?\**\s*:?\s*(.+)$/im);
    if (named) { title = named[1].replace(/\*\*/g, '').replace(/^["“]|["”]$/g, '').trim(); out = out.replace(named[0], ''); }
    const at = out.search(/\*\*Practice questions\*\*/i);
    if (at > 0) { big = out.slice(0, at).trim(); questions = out.slice(at).trim(); } else questions = `**Practice questions**\n\n${out.trim()}`;
    if (big && !/big picture/i.test(big)) big = `**The big picture**\n${big}`;
  } catch (e) { /* the reviewer is still complete without them */ }
  const pagesNote = doc.pages ? `, all ${doc.pages} pages` : '';
  const head = `**${title || doc.title || doc.name.replace(/\.[a-z0-9]{2,5}$/i, '')}**\n\n*From ${doc.from || doc.name}${pagesNote}*`;
  const body = cleanReviewer(sections.join('\n\n'), { lists }); // (the sections' own lists go: the master lists have them all, once)
  return (await checkReviewer([head, big, body, master, questions].filter(Boolean).join('\n\n'), notes.join('\n\n'), waitNote, onStatus)) + tail;
}

/* Several photos and files at once. Each photo is read on its own — every word copied out
   exactly, every diagram described, then notes of what matters — and each file goes through the
   usual whole-file reading. Their notes become one combined "file" (marked photo by photo,
   file by file) that Cassie answers from, so nothing from photo 9 is lost behind photo 1. */
const PHOTO_READ = (k, n, name) => `This is photo ${k} of ${n} that I attached${name ? ` ("${name}")` : ''}. Read it carefully and completely, then answer in three parts:
**Text in the photo**: copy out EVERY word exactly as written (printed or handwritten), in reading order: headings, paragraphs, lists, questions with all of their answer choices, labels, captions, table cells, formulas and numbers. Don't summarise or correct anything; write [unclear] for a word you can't read.
**Pictures**: every diagram, chart, table, map or drawing: what it shows, with every label and value you can read.
**Notes**: ${NOTES_GUIDE}
Never add anything that isn't in the photo. If part of it is blurry or cut off, say which part.`;
async function readPhoto(image, prompt) {
  const msgs = [{ role: 'user', content: prompt }];
  if (SERVER && serverClaude) { try { return await askClaudeViaServer(msgs, [image], {}); } catch (e) { /* the usual picture readers */ } }
  return askPicture(msgs, image, {});
}
async function answerAboutMany(items, request, history, onStatus) {
  const photos = items.filter((a) => a.kind === 'image'), files = items.filter((a) => a.kind === 'doc');
  const parts = new Array(items.length);
  // photos: three at a time (quick, and kind to the free per-minute limits), kept in order
  let done = 0;
  const queue = photos.map((a) => ({ a, k: photos.indexOf(a) + 1 }));
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      let notes = '';
      try { notes = await readPhoto(job.a.image, PHOTO_READ(job.k, photos.length, job.a.name)); }
      catch (e) { notes = `(I couldn’t read this photo: ${errorText(e) || 'try it again on its own'}.)`; }
      parts[items.indexOf(job.a)] = `=== Photo ${job.k} of ${photos.length}${job.a.name ? ` (${job.a.name})` : ''} ===\n${notes}`;
      onStatus(`Read ${++done} of ${photos.length} photo${photos.length === 1 ? '' : 's'}…`);
    }
  };
  if (photos.length) { onStatus(`Reading ${photos.length} photo${photos.length === 1 ? '' : 's'}…`); await Promise.all([worker(), worker(), worker()]); }
  // files: short text files go in word for word; long or scanned ones are read into full notes
  for (let i = 0; i < files.length; i++) {
    const d = files[i].doc, k = i + 1, head = `=== File ${k} of ${files.length}: ${d.name} (${d.label}) ===`;
    let body;
    if (d.text && d.text.length <= 14000 && !d.hasVisuals && !d.scanned) body = d.text;
    else body = await readDocumentAnswer(d, `Take complete, accurate study notes of this WHOLE file, in its order. ${NOTES_GUIDE}`, [], (m) => onStatus(`File ${k} of ${files.length} (${d.name}): ${m}`), { notesOnly: true });
    parts[items.indexOf(files[i])] = `${head}\n${body}`;
  }
  const label = [photos.length ? `${photos.length} photo${photos.length === 1 ? '' : 's'}` : '', files.length ? `${files.length} file${files.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  const from = [...files.map((f) => f.doc.name), photos.length ? `${photos.length} photo${photos.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
  const doc = { name: `your ${label}`, title: 'Reviewer', from, kind: 'txt', label, text: parts.filter(Boolean).join('\n\n'), hasVisuals: false, scanned: false, combined: true, preNoted: true };
  onStatus('Putting it all together…');
  const reply = await answerAboutDocument(doc, `${request}\n\n(This content comes from ${label}, each marked with === headers. Use all of them: don't skip any. When it helps, say where a fact is from, like "(photo 3)" or "(${files[0] ? files[0].doc.name : 'the file'}, p. 4)".)`, history, onStatus);
  return { reply, doc };
}

async function answerAboutDocument(doc, request, history, onStatus) {
  try { return await readDocumentAnswer(doc, request, history, onStatus); }
  catch (e) {
    if (!e.tooLarge) throw e;
    throw friendlyError(CassieErrors.say('file_too_big', { name: doc.name }));
  }
}
async function readDocumentAnswer(doc, request, history, onStatus, opts = {}) {
  if (state.geminiKey) {
    try {
      const out = await geminiDocument(doc, request, history, onStatus);
      return !opts.notesOnly && (WHOLE_FILE_RE.test(request) || wantsStudyFile(request)) ? cleanReviewer(out) : out;
    }
    catch (e) {
      if (!canChat() || geminiOnly()) throw e;
      onStatus('Gemini is busy, reading it another way…');
    }
  }
  if (!canChat()) throw new Error('Add your Groq API key in Settings first.');
  return groqDocument(doc, request, history, onStatus, opts);
}

/* ---------- upload / download / image + document helpers ---------- */
/* What's attached to the next message: up to 15 photos and 5 files, read in the order they
   were added. Each is { id, kind: 'image' | 'doc', name, status: 'reading' | 'ready' | 'error',
   image: { mimeType, base64, dataUrl } | doc: { name, text, … }, note: what the chip says }. */
const MAX_PHOTOS = 15, MAX_FILES = 5;
let attachments = [];
let attachError = '';      // why the last file couldn't be attached
const readyOf = (kind) => attachments.filter((a) => a.kind === kind && a.status === 'ready');
const readyImages = () => readyOf('image').map((a) => ({ ...a.image, name: a.name }));
const readyDocs = () => readyOf('doc').map((a) => a.doc);
function renderAttachments() {
  attachPreview.hidden = !attachments.length;
  attachStrip.replaceChildren(...attachments.map((a) => {
    const chip = document.createElement('div');
    chip.className = `att att-${a.kind} att-${a.status}`; chip.dataset.id = a.id; chip.title = a.note || a.name;
    if (a.kind === 'image' && a.image && a.image.dataUrl) { const img = document.createElement('img'); img.src = a.image.dataUrl; img.alt = a.name || 'attached photo'; chip.appendChild(img); }
    else { const t = document.createElement('span'); t.className = 'att-name'; t.textContent = a.note || a.name; chip.appendChild(t); }
    if (a.kind === 'doc' && a.status === 'ready' && a.doc && a.doc.text) {
      const r = document.createElement('button'); r.type = 'button'; r.className = 'att-read'; r.innerHTML = '<svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v15H5.5A1.5 1.5 0 0 1 4 17.5z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v15h5.5a1.5 1.5 0 0 0 1.5-1.5z"/></svg>'; r.title = `Read ${a.name} here and highlight any part`; r.setAttribute('aria-label', r.title); chip.appendChild(r);
    }
    const x = document.createElement('button'); x.type = 'button'; x.className = 'att-x'; x.textContent = '×'; x.setAttribute('aria-label', `Remove ${a.name || 'attachment'}`); chip.appendChild(x);
    return chip;
  }));
  const nI = readyOf('image').length, nD = readyOf('doc').length, busy = attachments.some((a) => a.status === 'reading');
  attachCount.textContent = [nI ? `${nI} photo${nI === 1 ? '' : 's'}` : '', nD ? `${nD} file${nD === 1 ? '' : 's'}` : '', busy ? 'reading…' : ''].filter(Boolean).join(' · ');
}
attachStrip.addEventListener('click', (e) => {
  const chip = e.target.closest('.att'); if (!chip) return;
  const a = attachments.find((x) => x.id === chip.dataset.id); if (!a) return;
  if (e.target.closest('.att-read')) { openReader(a.doc); return; }
  if (e.target.closest('.att-x')) { attachments = attachments.filter((x) => x !== a); renderAttachments(); }
});
function addAttachment(a) { a.id = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); attachments.push(a); renderAttachments(); return a; }
function clearAttach() {
  attachments = []; attachError = '';
  renderAttachments();
  fileInput.value = '';
}

// Lazily load a third-party script once (used for document parsers, from CDN).
const _scriptCache = {};
function loadScript(src) {
  if (_scriptCache[src]) return _scriptCache[src];
  _scriptCache[src] = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = resolve;
    s.onerror = () => { delete _scriptCache[src]; reject(new Error('Failed to load ' + src)); };
    document.head.appendChild(s);
  });
  return _scriptCache[src];
}

// File readers live on Cassie's own site (vendor/), pinned to patched versions — nothing is
// loaded from a third-party CDN, so a hacked CDN can't slip code into the app.
const MAMMOTH_URL = 'vendor/mammoth.browser.min.js';
const JSZIP_URL = 'vendor/jszip.min.js';
const DOC_TEXT_CAP = 400000; // characters of extracted text we keep (long files are read in parts)
// pdf.js 4.10 (legacy build, for older phones). isEvalSupported: false switches off the font
// code that a booby-trapped PDF could abuse to run JavaScript (CVE-2024-4367).
let pdfjsReady = null;
function loadPdfJs() {
  if (!pdfjsReady) pdfjsReady = import('./vendor/pdf.min.mjs').then((m) => { m.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', document.baseURI).href; return m; }).catch((e) => { pdfjsReady = null; throw e; });
  return pdfjsReady;
}
const openPdf = async (data) => (await loadPdfJs()).getDocument({ data, isEvalSupported: false }).promise;

// Returns { text, numPages, visualPages } — visualPages are pages holding
// pictures/figures or almost no text (scanned), so they can be looked at too.
async function extractPdf(file) {
  const pdfjs = await loadPdfJs();
  const data = await file.arrayBuffer();
  const pdf = await openPdf(data);
  const maxPages = Math.min(pdf.numPages, 300);
  const imgOps = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintJpegXObject].filter(Boolean));
  const visualPages = [];
  let text = '';
  for (let i = 1; i <= maxPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const pageText = content.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('').trim();
    if (pageText) text += `[Page ${i}]\n${pageText}\n\n`;
    if (i <= 200 && visualPages.length < 60) {
      let hasPic = pageText.length < 200;
      if (!hasPic) {
        try { hasPic = (await page.getOperatorList()).fnArray.some((fn) => imgOps.has(fn)); } catch (e) { /* ignore */ }
      }
      if (hasPic) visualPages.push(i);
    }
    if (text.length > DOC_TEXT_CAP) break;
  }
  return { text, numPages: pdf.numPages, visualPages };
}

async function extractDocxText(file) {
  await loadScript(MAMMOTH_URL);
  const arrayBuffer = await file.arrayBuffer();
  const res = await window.mammoth.extractRawText({ arrayBuffer });
  return (res && res.value) || '';
}

function decodeXml(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}
async function extractPptxText(file) {
  await loadScript(JSZIP_URL);
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const slides = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => (+a.match(/slide(\d+)/)[1]) - (+b.match(/slide(\d+)/)[1]));
  let text = '';
  for (const name of slides) {
    const xml = await zip.files[name].async('string');
    // keep each paragraph on its own line so bullets stay readable
    const paras = (xml.match(/<a:p>[\s\S]*?<\/a:p>/g) || []).map((p) =>
      (p.match(/<a:t>[\s\S]*?<\/a:t>/g) || []).map((r) => decodeXml(r.replace(/^<a:t>/, '').replace(/<\/a:t>$/, ''))).join('').trim()
    ).filter(Boolean);
    if (paras.length) text += `[Slide ${name.match(/slide(\d+)/)[1]}]\n${paras.join('\n')}\n\n`;
    if (text.length > DOC_TEXT_CAP) break;
  }
  const hasMedia = Object.keys(zip.files).some((n) => /^ppt\/media\/.+\.(png|jpe?g|gif|bmp|webp)$/i.test(n));
  return { text, hasMedia, slideCount: slides.length };
}

// What kind of file is this REALLY? Checks the first bytes (and the zip contents for Office
// files), so a PDF/slides/photo is recognised even with a missing or wrong extension.
async function sniffKind(file) {
  const name = (file.name || '').toLowerCase();
  let b = new Uint8Array(0);
  try { b = new Uint8Array(await file.slice(0, 64).arrayBuffer()); } catch (e) { /* ignore */ }
  const str = (i, n) => String.fromCharCode(...b.slice(i, i + n));
  if (str(0, 4) === '%PDF') return 'pdf';
  if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'image';
  if (b[0] === 0x89 && str(1, 3) === 'PNG') return 'image';
  if (str(0, 4) === 'GIF8' || str(0, 2) === 'BM') return 'image';
  if (str(0, 4) === 'RIFF' && str(8, 4) === 'WEBP') return 'image';
  if (str(4, 4) === 'ftyp') return /^(heic|heix|hevc|heim|heis|mif1|msf1)/.test(str(8, 4)) ? 'heic' : (/^avi[fs]/.test(str(8, 4)) ? 'image' : 'unknown');
  if (b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0) return /\.(ppt|pps)$/.test(name) ? 'legacy-ppt' : /\.xls$/.test(name) ? 'xlsx' : 'legacy-doc';
  if (str(0, 2) === 'PK') {
    try {
      await loadScript(JSZIP_URL);
      const names = Object.keys((await window.JSZip.loadAsync(await file.arrayBuffer())).files);
      if (names.some((n) => n.startsWith('ppt/'))) return 'pptx';
      if (names.some((n) => n.startsWith('word/'))) return 'docx';
      if (names.some((n) => n.startsWith('xl/'))) return 'xlsx';
    } catch (e) { /* fall through to the name */ }
  }
  if (/^image\//.test(file.type) || /\.(jpe?g|png|gif|webp|bmp|avif)$/.test(name)) return /\.(heic|heif)$/.test(name) || /hei[cf]/.test(file.type) ? 'heic' : 'image';
  if (/\.(heic|heif)$/.test(name) || /hei[cf]/.test(file.type)) return 'heic';
  if (/\.pdf$/.test(name) || file.type === 'application/pdf') return 'pdf';
  if (/\.pptx$/.test(name) || /presentationml/.test(file.type)) return 'pptx';
  if (/\.docx$/.test(name) || /wordprocessingml/.test(file.type)) return 'docx';
  if (/\.(ppt|pps)$/.test(name)) return 'legacy-ppt';
  if (/\.doc$/.test(name)) return 'legacy-doc';
  if (/\.(xlsx?|csv)$/.test(name)) return 'xlsx';
  if (/^text\//.test(file.type) || /\.(txt|md|markdown|rtf)$/.test(name)) return 'txt';
  return 'unknown';
}
const KIND_WORD = { pdf: 'PDF document', pptx: 'PowerPoint presentation (slides)', docx: 'Word document', txt: 'text document', image: 'photo / picture' };

// Read an attached file into { name, kind, label, file, text, hasVisuals, visualPages, scanned }.
async function readDocument(file, kind) {
  kind = kind || await sniffKind(file);
  const tidy = (t) => (t || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, DOC_TEXT_CAP);
  const words = (t) => (t.match(/\S+/g) || []).length.toLocaleString();
  if (kind === 'pdf') {
    const r = await extractPdf(file);
    const text = tidy(r.text);
    return { name: file.name, kind, label: `PDF · ${r.numPages} page${r.numPages === 1 ? '' : 's'}`, pages: r.numPages, file, text, visualPages: r.visualPages, hasVisuals: r.visualPages.length > 0, scanned: text.length < 40 * Math.min(r.numPages, 300) };
  }
  if (kind === 'docx') {
    const text = tidy(await extractDocxText(file));
    let hasVisuals = false;
    try {
      await loadScript(JSZIP_URL);
      const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
      hasVisuals = Object.keys(zip.files).some((n) => /^word\/media\/.+\.(png|jpe?g|gif|bmp|webp)$/i.test(n));
    } catch (e) { /* ignore */ }
    return { name: file.name, kind, label: `Word document · ${words(text)} words`, file, text, hasVisuals, scanned: !text };
  }
  if (kind === 'pptx') {
    const r = await extractPptxText(file);
    const text = tidy(r.text);
    return { name: file.name, kind, label: `PowerPoint · ${r.slideCount} slide${r.slideCount === 1 ? '' : 's'}`, slides: r.slideCount, file, text, hasVisuals: r.hasMedia, scanned: !text };
  }
  if (kind === 'txt') {
    const text = tidy(await file.text());
    return { name: file.name, kind, label: `Text · ${words(text)} words`, file, text, hasVisuals: false, scanned: false };
  }
  throw new Error('unsupported');
}

// Load an image file, downscale to <=1024px, return base64 JPEG (keeps requests small).
function processImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const maxDim = 1600; // big enough to read small print on a photographed page
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        resolve({ mimeType: 'image/jpeg', base64: dataUrl.split(',')[1], dataUrl });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- Private, on-device backup: export/import your study state to a JSON file.
// No server, no account — just a file you keep. API keys are deliberately left
// OUT of the file so the backup isn't a secret you have to guard.
const MEM_KEY = 'cassie.mem.v1';
function exportBackup() {
  const backup = { app: 'cassie', kind: 'backup', version: 1, exportedAt: new Date().toISOString() };
  try { const m = localStorage.getItem(MEM_KEY); if (m) backup.memory = JSON.parse(m); } catch (e) { /* ignore */ }
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) { const s = JSON.parse(raw); delete s.groqKey; delete s.geminiKey; delete s.apiKey; backup.state = s; }
  } catch (e) { /* ignore */ }
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(`cassie-backup-${stamp}.json`, new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }));
}
function importBackupFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    let data;
    try { data = JSON.parse(reader.result); } catch (e) { alert('That file isn’t valid JSON. It may be corrupted.'); return; }
    if (!data || data.app !== 'cassie' || data.kind !== 'backup') { alert('That doesn’t look like a Cassie backup file.'); return; }
    if (!(await askSure({ title: 'Replace your chats and memory with this backup?', text: 'The chats and memory on this device are replaced, and this can’t be undone.', yes: 'Replace with backup', no: 'Keep mine' }))) return;
    try { if (data.memory) localStorage.setItem(MEM_KEY, JSON.stringify(data.memory)); } catch (e) { /* ignore */ }
    try {
      if (data.state) {
        let cur = {};
        try { cur = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (e) { /* ignore */ }
        // Restore everything except keys — keep whatever this device already has.
        const merged = Object.assign({}, data.state, { groqKey: cur.groqKey || '', geminiKey: cur.geminiKey || '' });
        localStorage.setItem(STORE_KEY, JSON.stringify(merged));
      }
    } catch (e) { /* ignore */ }
    location.reload(); // simplest, safe way to re-init the app from restored data
  };
  reader.readAsText(file);
}

const DL_ICON = '<svg viewBox="0 0 24 24"><path d="M12 16l-5-5h3V4h4v7h3l-5 5zm-7 2h14v2H5z"/></svg>';

// Copy + "Save as" Word / PDF / Image / Text under an answer. `want` highlights
// the format the user asked for ("make it a pdf").
const SAVE_FORMATS = [
  { key: 'docx', label: 'Word', ext: 'docx', make: (md, t) => window.CassieExport.toDocx(md, t) },
  { key: 'pdf', label: 'PDF', ext: 'pdf', make: (md, t) => window.CassieExport.toPdf(md, t) },
  { key: 'png', label: 'Image', ext: 'png', make: (md, t) => window.CassieExport.toPng(md, t) },
  { key: 'txt', label: 'Text', ext: 'txt', make: (md, t) => Promise.resolve(window.CassieExport.toTxt(md, t)) },
];
function addTextDownload(bubble, text, { title = '', want = '' } = {}) {
  const tools = document.createElement('div');
  tools.className = 'bubble-tools';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', () => {
    const done = () => { copyBtn.textContent = 'Copied ✓'; setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500); };
    try {
      navigator.clipboard.writeText(text).then(done, () => {
        const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { /* ignore */ } document.body.removeChild(ta);
      });
    } catch (e) { /* clipboard blocked */ }
  });
  tools.appendChild(copyBtn);
  // ＋ Flashcards: Cassie turns this answer into cards for spaced-repetition study
  if (window.CassieCards && text.length > 120) {
    const fcBtn = document.createElement('button');
    fcBtn.type = 'button';
    fcBtn.className = 'fc-make';
    fcBtn.textContent = '＋ Flashcards';
    fcBtn.addEventListener('click', async () => {
      if (fcBtn.disabled) return;
      if (fcBtn.dataset.deck) { window.CassieCards.open(fcBtn.dataset.deck); return; }
      const fcDone = busyButton(fcBtn, 'Making cards…');
      try {
        const chat = curChat();
        const deck = (title || (chat && chat.title) || 'My cards').replace(/^(New chat|Chat)$/i, 'My cards').slice(0, 60);
        const r = await window.CassieCards.fromText(text, deck);
        fcBtn.dataset.deck = r.deck; fcDone({ keep: true });
        fcBtn.textContent = r.added ? `✓ ${r.added} cards: Study` : '✓ Already cards: Study';
      } catch (e) {
        fcDone({ keep: true }); fcBtn.textContent = 'Try again'; mascotSay(CassieErrors.say('cards_failed'), 5000);
        setTimeout(() => { fcBtn.textContent = '＋ Flashcards'; }, 2600);
      } finally { fcBtn.disabled = false; }
    });
    tools.appendChild(fcBtn);
  }
  // (v351) no Podcast and no Save as under every answer (they are in Study tools); Save as only shows when the student
  // asked for a file (a Word reviewer, a PDF...)
  if (!want) { bubble.appendChild(tools); return; }
  // Podcast: Jessica and Chris talk it through (a reviewer or notes long enough to talk about)
  if (false) {
    const pod = document.createElement('button');
    pod.type = 'button'; pod.className = 'pod-make'; pod.textContent = 'Podcast';
    pod.setAttribute('aria-label', 'Make a podcast of this: two voices talk it through');
    pod.addEventListener('click', () => openPodcast(text, title || (curChat() && curChat().title) || 'Your notes'));
    tools.appendChild(pod);
  }
  if (!window.CassieExport) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.innerHTML = `${DL_ICON} Download`;
    btn.addEventListener('click', () => downloadBlob('cassie-answer.txt', new Blob([text], { type: 'text/plain' })));
    tools.appendChild(btn);
    bubble.appendChild(tools);
    return;
  }
  const label = document.createElement('span');
  label.className = 'save-label';
  label.innerHTML = `${DL_ICON} Save as`;
  const saveGroup = document.createElement('span'); // "Save as" and its formats wrap together
  saveGroup.className = 'save-group';
  saveGroup.appendChild(label);
  tools.appendChild(saveGroup);
  const docTitle = window.CassieExport.titleOf(text, title);
  SAVE_FORMATS.forEach((f) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = f.label;
    btn.dataset.format = f.key;
    if (f.key === want) btn.classList.add('suggest');
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      track('feature', 'save:' + f.key);
      const saveDone = busyButton(btn, 'Saving…');
      try {
        const blob = await f.make(text, docTitle);
        downloadBlob(`${window.CassieExport.fileBase(docTitle)}.${f.ext}`, blob);
        saveDone({ keep: true }); btn.textContent = 'Saved ✓';
      } catch (e) {
        saveDone({ keep: true }); btn.textContent = 'Try again';
        alert(CassieErrors.say('file_failed', { label: f.label }));
      } finally {
        setTimeout(() => { btn.textContent = f.label; btn.disabled = false; }, 1600);
      }
    });
    saveGroup.appendChild(btn);
  });
  bubble.appendChild(tools);
  if (want) addFileCard(bubble, text, docTitle, SAVE_FORMATS.find((x) => x.key === want));
}

// The file the student asked for, made right away and shown as a card.
const FILE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h9l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>';
function addFileCard(bubble, text, docTitle, f) {
  const name = `${window.CassieExport.fileBase(docTitle)}.${f.ext}`;
  const card = document.createElement('div');
  card.className = 'file-card';
  card.innerHTML = `<span class="fc-ico">${FILE_ICON}</span><span class="fc-txt"><b></b><small>Making your ${f.label} file…</small></span><button type="button" class="fc-btn" disabled>${DL_ICON} Download</button>`;
  card.querySelector('b').textContent = name;
  const small = card.querySelector('small'), btn = card.querySelector('button');
  bubble.appendChild(card);
  let blob = null;
  f.make(text, docTitle).then((b) => {
    blob = b;
    small.textContent = `${f.label === 'Image' ? 'Image' : f.label} file · ready`;
    btn.disabled = false;
  }).catch(() => { small.textContent = CassieErrors.say('file_failed_saveas'); });
  btn.addEventListener('click', () => { if (blob) downloadBlob(name, blob); });
}

function addImageToBubble(bubble, dataUrl, { download = false, name = 'cassie-image' } = {}) {
  const img = document.createElement('img');
  img.className = 'chat-img';
  img.src = dataUrl;
  img.alt = 'image';
  bubble.appendChild(img);
  if (download) {
    const tools = document.createElement('div');
    tools.className = 'bubble-tools';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.innerHTML = `${DL_ICON} Download image`;
    btn.addEventListener('click', () => fetch(dataUrl).then((r) => r.blob())
      .then((b) => downloadBlob(`${name}.${/png/.test(b.type) ? 'png' : 'jpg'}`, b))
      .catch(() => window.open(dataUrl, '_blank', 'noopener')));
    tools.appendChild(btn);
    bubble.appendChild(tools);
  }
  scrollToBottom();
}

const PICTURE_WORD_RE = /\b(image|picture|pic|photo|illustration|drawing|draw|paint|poster|logo|wallpaper|larawan)\b/i;
// a reply that is mostly a block of symbol art
function looksLikeAsciiArt(text) {
  const blocks = String(text).match(/```[\s\S]*?```/g) || [];
  const body = blocks.length ? blocks.join('\n') : String(text);
  const lines = body.split('\n').filter((l) => l.trim());
  const arty = lines.filter((l) => /[\\\/|_()\-=*^~<>o.'`]{3,}/.test(l) && (l.replace(/[\s\\\/|_()\-=*^~<>o.'`+#@]/g, '').length < l.trim().length * 0.35));
  return arty.length >= 3;
}

/* Asked for a graph but the answer has no drawing (or drew it in ASCII)? Draw it here,
   from the equation in the question, the answer, or the last few messages. */
const GRAPH_ASK_RE = /\b(graph|plot|sketch|draw|chart|visuali[sz]e)\b/i;
function ensureGraph(bubble, question, reply) {
  const B = window.CassieBoard;
  if (!B || !B.findEquation || !GRAPH_ASK_RE.test(question || '') || bubble.querySelector('.cassie-board')) return;
  let eq = equationIn(question) || B.findEquation(reply);
  for (let i = state.messages.length - 1; !eq && i >= 0 && i >= state.messages.length - 8; i--) eq = equationIn(state.messages[i].display || state.messages[i].content);
  if (!eq) return;
  // hide an ASCII-art "graph" if the model drew one
  bubble.querySelectorAll('pre').forEach((pre) => { if (/[|_\-+*.]{3,}/.test(pre.textContent) && !/[;{}=()]\s*$/m.test(pre.textContent.split('\n')[0] || '')) pre.remove(); });
  try {
    const spec = B.graphSpec(eq);
    B.renderInto(bubble, spec);
    // keep it with the answer so it's still there when the chat is reopened
    const last = state.messages[state.messages.length - 1];
    if (last && last.role === 'assistant') { last.content += '\n\n```cassie-board\n' + JSON.stringify(spec) + '\n```'; save(); }
  } catch (e) { /* couldn't draw it */ }
}

/* "make me a reviewer / notes / flashcards…" → the answer also arrives as a file */
const STUDY_FILE_RE = /\b(make|generate|create|give|write|prepare|build|produce|turn|gawa)\b[^.?!]{0,60}?\b(reviewers?|study guides?|study notes|lecture notes|notes|flash ?cards|worksheets?|cheat ?sheets?|handouts?|outlines?|summary sheet|practice (?:questions|exam|test)|mock (?:exam|test)|lesson plan)\b/i;
const wantsStudyFile = (t) => STUDY_FILE_RE.test(String(t || ''));
// a real reviewer, not a "Sure — which topic?" question
const looksLikeContent = (md) => md.length > 300 && /(^|\n)\s*(#{1,4}\s|[-*•]\s|\d+[.)]\s|\*\*)/.test(md);

/* ---------- send flow ---------- */
// The file this chat is about, so follow-ups ("now quiz me on the file") can re-read it.
let activeDoc = null; // { chatId, doc }
const DOC_FOLLOWUP_RE = /\b(file|pdf|docx?|document|module|lesson|slides?|powerpoint|ppt|handout|reading|chapter|reviewer|flash ?cards?|quiz me|practice (test|questions)|page \d+|slide \d+)\b/i;

function setTypingStatus(bubble, text) {
  let el = bubble.querySelector('.typing-status');
  if (!el) { el = document.createElement('span'); el.className = 'typing-status'; bubble.appendChild(el); }
  el.textContent = text;
  if (islandBusy) islandShow(islandMoodFor(text), text);
  scrollToBottom();
}

/* Errors read like Cassie, never like a crash, and come with a "Try again". */
function errorText(err, fallback = 'unknown') { return CassieErrors.explain(err, fallback); }
let autoReports = 0;
// Only which message it was ("file_kind", "network") is reported, never its words: they can hold a
// file's name or a service's reply. (The server keeps nothing else either.)
function messageKey(message) {
  const m = String(message || '');
  const all = (window.CassieErrors && window.CassieErrors.STRINGS) || {};
  for (const [key, words] of Object.entries(all)) {
    const re = new RegExp('^' + words.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{\w+\\?\}/g, '[\\s\\S]*') + '$');
    if (re.test(m.trim())) return key;
  }
  return 'other';
}
function reportAuto(where, message) {
  // only with usage counts on, and never for under-13s (like the counts themselves)
  const an = state.analytics;
  if (!an || an.usage === false || (state.profile && state.profile.age < 13)) return;
  if (autoReports++ >= 5) return; // a handful per visit at most
  try { sendFeedback('auto', where, messageKey(message)); } catch (e) { /* best effort */ }
}
function renderError(err, retry, prefix) {
  reportAuto('chat', String((err && err.message) || err || '').slice(0, 300));
  const busyErr = /limit|busy|wait/i.test(errorText(err, prefix));
  botMood(busyErr ? 'busy' : 'puzzled', 3000); // (v231) a puzzled face, not a ⊘: a human moment, not a technical failure
  islandErrUntil = Date.now() + 3000;
  islandShow(busyErr ? 'busy' : 'puzzled', busyErr ? 'Very busy. Try again soon' : 'That didn’t work', 3000);
  const b = renderMessage('assistant', errorText(err, prefix));
  b.classList.add('error');
  // out of today's free questions: the way to carry on, right here
  if (err && err.dailyFree) {
    const go = document.createElement('button');
    go.type = 'button'; go.className = 'fu-chip early-chip';
    go.textContent = 'Get the Pasado Pass';
    go.addEventListener('click', () => plusSheet('More questions today', 'You’ve used today’s free questions. The Pasado Pass gives you 100 a day until your exam.', 'limit'));
    b.appendChild(go);
    return b;
  }
  if (retry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fu-chip retry-btn';
    btn.textContent = 'Try again';
    btn.addEventListener('click', () => { b.remove(); retry(); });
    b.appendChild(btn);
  }
  return b;
}
// Take back the last question (its bubble and its saved message) so it can be asked again.
function takeBackLastQuestion(text) {
  const last = state.messages[state.messages.length - 1];
  if (last && last.role === 'user') { state.messages.pop(); save(); }
  const users = chatLog.querySelectorAll('.bubble-user');
  const lastB = users[users.length - 1];
  if (lastB) lastB.remove();
  return text;
}

/* ---------- Review my mistakes: quiz questions the student missed come back later ---------- */
const DAY_MS = 864e5;
let quizRun = 0; // (right answers in a row, this visit)
function captureQuizMarks(reply) {
  if (!/\[\[\s*(MISSED|GOT)\s*:/i.test(reply || '')) return reply;
  if (!Array.isArray(state.mistakes)) state.mistakes = [];
  const norm = (q) => q.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  let changed = false;
  reply = reply.replace(/\[\[\s*(MISSED|GOT)\s*:\s*([\s\S]*?)\]\]/gi, (_, kind, body) => {
    const [q, a] = body.split('||').map((x) => (x || '').trim());
    if (!q) return '';
    const key = norm(q);
    const i = state.mistakes.findIndex((m) => norm(m.q) === key);
    progressMark(!/missed/i.test(kind), !/missed/i.test(kind) && i >= 0);
    try { if (window.CassieMemory && window.CassieMemory.quizAnswer) window.CassieMemory.quizAnswer(!/missed/i.test(kind), q); } catch (e) { /* (Sparks and awards are extra) */ }
    if (/missed/i.test(kind)) {
      const m = i >= 0 ? state.mistakes[i] : null;
      if (m) { m.a = a || m.a; m.misses = (m.misses || 1) + 1; m.due = Date.now() + DAY_MS; }
      else state.mistakes.unshift({ q: q.slice(0, 400), a: (a || '').slice(0, 300), at: Date.now(), due: Date.now() + DAY_MS, misses: 1 });
      setTimeout(() => botMood('encourage', 3200), 50); // a missed question: kind, not sad
      quizRun = 0;
    } else {
      setTimeout(() => cassieChat('correct'), 60); // (a right quiz answer)
      quizRun++; if (quizRun % 3 === 0) setTimeout(() => botMood('dance', 3600), 120); // (v282: three right in a row, she dances)
    }
    if (!/missed/i.test(kind) && i >= 0) {
      const m = state.mistakes[i];
      m.right = (m.right || 0) + 1;
      if (m.right >= 2) state.mistakes.splice(i, 1); // right twice → learned
      else m.due = Date.now() + 3 * DAY_MS;
    }
    changed = true;
    return '';
  }).replace(/\n{3,}/g, '\n\n').trim();
  if (state.mistakes.length > 200) state.mistakes.length = 200;
  if (changed) save();
  return reply;
}
const dueMistakes = () => (Array.isArray(state.mistakes) ? state.mistakes : []).filter((m) => (m.due || 0) <= Date.now());
function reviewMistakes(all = false) {
  const list = (all ? state.mistakes || [] : dueMistakes()).slice(0, 10);
  if (!list.length) {
    const b = renderMessage('assistant', '');
    b.appendChild(cassieEmpty(CassieErrors.empty({ title: 'No mistakes to review', text: 'Nice! Questions you miss in a quiz come back here, so you can practise them again.', action: 'Start a quiz', onAction: () => { b.remove(); document.getElementById('quiz-btn')?.click(); } }), 'mistakes'));
    return;
  }
  if (!canChat()) { openSettings(); return; }
  track('feature', 'review');
  quizMode = true; clearFollowups(); quizStarted();
  if (quizBtn) quizBtn.classList.add('active');
  setQuizLabel('Stop quiz');
  dressCassie();
  const qs = list.map((m, k) => `${k + 1}. ${m.q}${m.a ? ` (correct answer: ${m.a})` : ''}`).join('\n');
  handleSend(`Let's review the quiz questions I got wrong before. Ask them one at a time (you may reword them slightly), wait for my answer, then grade it:\n${qs}`);
}

/* (v247) "Are you sure?" the clear way: the sheet names what goes and whether it comes back, Cancel is outlined and
   the action is a red button that says what it does ("Delete chat"). Resolves true or false. A danger: false sheet
   uses the usual filled button. */
function askSure({ title, text = '', yes, no = 'Go back', danger = true } = {}) { // (v289: the safe button says what it keeps, like Keep chat, never a bare Cancel)
  return new Promise((resolve) => {
    document.querySelector('.sure-sheet')?.remove();
    const w = document.createElement('div');
    w.className = 'plus-sheet sure-sheet'; w.setAttribute('role', 'alertdialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'sure-h'); w.setAttribute('aria-describedby', 'sure-p');
    w.innerHTML = `<div class="plus-card sure-card"><h3 id="sure-h"></h3><p id="sure-p" class="plus-why"></p>
      <div class="plus-actions"><button type="button" class="plus-ok sure-no"></button><button type="button" class="${danger ? 'sure-danger' : 'plus-go'} sure-yes"></button></div></div>`;
    w.querySelector('h3').textContent = title; w.querySelector('p').textContent = text; if (!text) w.querySelector('p').hidden = true;
    w.querySelector('.sure-no').textContent = no; w.querySelector('.sure-yes').textContent = yes;
    const back = document.activeElement;
    const done = (v) => { w.remove(); document.removeEventListener('keydown', onKey, true); try { back && back.focus && back.focus({ preventScroll: true }); } catch (e) { /* gone */ } resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
    document.addEventListener('keydown', onKey, true);
    w.addEventListener('click', (e) => { if (e.target === w || e.target.closest('.sure-no')) done(false); else if (e.target.closest('.sure-yes')) done(true); });
    document.body.appendChild(w);
    w.querySelector('.sure-no').focus(); // (the safe choice has focus: Enter on autopilot keeps things)
  });
}
window.askSure = askSure;
/* (v264) a gentle sign-in nudge for guests at save/retrieve moments. It never blocks — the caller opens the
   feature as usual, then calls this. It shows at most once per app session (a nudge, not a nag), only to a
   guest (signed in, or no accounts: nothing). "Sign in" routes to the account page; the copy is honest. */
let guestNudgedOnce = false;
function guestNudge(reason) {
  if (!accountsOn() || authToken() || guestNudgedOnce) return;
  guestNudgedOnce = true;
  document.querySelector('.signin-gate')?.remove();
  const w = document.createElement('div');
  w.className = 'plus-sheet signin-gate'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'gate-h');
  w.innerHTML = `<div class="plus-card"><h3 id="gate-h">Keep your work on every device</h3>
    <p class="plus-why gate-why"></p>
    <p class="gate-privacy"><b>Your data is private.</b> Cassie saves it only to sync it back to you. She never sells it, and never trains AI on it. Delete your account and it’s gone.</p>
    <div class="plus-actions"><button type="button" class="plus-ok gate-no">Not now</button><button type="button" class="plus-go gate-yes">Sign in, it’s free</button></div></div>`;
  w.querySelector('.gate-why').textContent = reason || 'As a guest, your work stays on this device only. Sign in (it’s free) and Cassie saves your progress and brings it to every device.';
  const back = document.activeElement;
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); try { back && back.focus && back.focus({ preventScroll: true }); } catch (e) { /* gone */ } };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.addEventListener('click', (e) => { if (e.target === w || e.target.closest('.gate-no')) close(); else if (e.target.closest('.gate-yes')) { close(); openAuth({ mode: 'signup' }); } });
  document.body.appendChild(w);
  w.querySelector('.gate-yes').focus();
  if (typeof track === 'function') track('feature', 'guest-nudge');
}
window.guestNudge = guestNudge;

/* (v267) The daily-goal picker: four tiers (Casual…Intense), Cassie's words. */
const GOAL_TIERS = { 30: ['Casual', 'A few questions to keep the habit'], 50: ['Regular', 'A steady daily study session'], 80: ['Serious', 'Real ground every day'], 120: ['Intense', 'All in before an exam'] };
function openGoalSheet() {
  if (!window.CassieMemory || typeof window.CassieMemory.sparks !== 'function') return;
  document.querySelector('.goal-sheet')?.remove();
  const sp = window.CassieMemory.sparks(), goals = window.CassieMemory.goals();
  const w = document.createElement('div');
  w.className = 'plus-sheet goal-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'goal-h');
  w.innerHTML = `<div class="plus-card"><h3 id="goal-h">Your daily goal</h3>
    <p class="plus-why">Earn Sparks for everything you study. Hit your goal and your streak keeps growing. Pick a size that fits your day.</p>
    <div class="goal-opts" role="group" aria-label="Daily goal">${goals.map((g) => {
      const t = GOAL_TIERS[g] || ['Goal', ''];
      return `<button type="button" class="goal-opt${g === sp.goal ? ' is-on' : ''}" data-goal="${g}" aria-pressed="${g === sp.goal}"><b>${t[0]}</b><span>${g} Sparks a day</span><small>${t[1]}</small></button>`;
    }).join('')}</div>
    <div class="plus-actions"><button type="button" class="plus-ok goal-close">Done</button></div></div>`;
  const back = document.activeElement;
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); try { back && back.focus && back.focus({ preventScroll: true }); } catch (e) { /* gone */ } };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.addEventListener('click', (e) => {
    if (e.target === w || e.target.closest('.goal-close')) { close(); return; }
    const opt = e.target.closest('[data-goal]');
    if (opt) {
      window.CassieMemory.setGoal(+opt.dataset.goal);
      w.querySelectorAll('.goal-opt').forEach((b) => { const on = b === opt; b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', String(on)); });
      if (typeof renderHomeAgain === 'function') renderHomeAgain();
      if (typeof track === 'function') track('feature', 'goal-set');
    }
  });
  document.body.appendChild(w);
  (w.querySelector('.goal-opt.is-on') || w.querySelector('.goal-opt'))?.focus();
}
window.openGoalSheet = openGoalSheet;

/* (v267) Sparks feedback: a small "+N Sparks" that floats up and fades. When the goal is met, the
   streak's flame takes over (rewards.js): a toast on a normal day, the full moment for a new flame. */
function sparkFloat(n) {
  if (!(n > 0)) return;
  document.querySelector('.spark-float')?.remove();
  const f = document.createElement('div');
  f.className = 'spark-float'; f.setAttribute('aria-hidden', 'true'); f.textContent = `+${n} Sparks`;
  document.body.appendChild(f);
  setTimeout(() => f.remove(), 1400);
}
function patchGoalRing(res) {
  const C = 163.4, pct = Math.max(0, Math.min(1, res.goal ? res.today / res.goal : 0)), met = res.today >= res.goal;
  document.querySelectorAll('.hub-goal').forEach((btn) => {
    const val = btn.querySelector('.goal-val');
    if (val) { val.setAttribute('stroke-dashoffset', String(Math.round(C * (1 - pct) * 10) / 10)); val.classList.toggle('goal-done', met); }
    const b = btn.querySelector('.goal-centre b'), small = btn.querySelector('.goal-centre small');
    if (b) b.textContent = res.today; if (small) small.textContent = 'of ' + res.goal;
    const meta = btn.querySelector('.goal-meta small');
    if (meta) meta.textContent = met ? 'Goal done today' : `${Math.max(0, res.goal - res.today)} Sparks to go`;
    btn.classList.toggle('is-met', met);
    btn.setAttribute('aria-label', `Daily goal: ${res.today} of ${res.goal} Sparks`);
  });
  if (res.goalJustMet) document.querySelectorAll('.hub-w-streak').forEach((chip) => {
    chip.querySelector('b').textContent = res.streak;
    const RW = window.CassieRewards, slot = chip.querySelector('.hub-flame');
    if (RW && slot) slot.innerHTML = RW.flameFor(res.streak, Math.round(24 + RW.sizeFor(res.streak) * 18)); // (the new day's colour and size)
  });
}
function onSparkEarned(res) {
  if (!res) return;
  sparkFloat(res.gained);
  patchGoalRing(res); // update the ring in place; never navigate
  if (res.goalJustMet && window.CassieRewards) window.CassieRewards.streakMoment(res);
}
// an award earned: its medal moment, and the Awards card on Home counts it
function onAwardsEarned(ids) {
  const RW = window.CassieRewards;
  if (!RW) return;
  RW.awardsEarned(ids);
  document.querySelectorAll('.hub-awards').forEach((b) => {
    const n = RW.earnedCount(), s = b.querySelector('.goal-meta small');
    if (s) s.textContent = `${n} of ${RW.AWARDS.length}`;
    b.setAttribute('aria-label', `My awards: ${n} of ${RW.AWARDS.length} earned`);
  });
  if (typeof track === 'function') ids.forEach((id) => track('feature', 'award:' + id));
}
try {
  if (window.CassieMemory) { window.CassieMemory.onSpark = onSparkEarned; window.CassieMemory.onAward = onAwardsEarned; }
  if (window.CassieRewards) window.CassieRewards.config({ name: () => firstName(), busy: () => sendBtn.classList.contains('is-busy') }); // (a moment waits until Cassie has finished answering)
} catch (e) { /* memory optional */ }

// (v232) a button that waits on the internet, the AI or a file: disabled against repeat taps, a small spinner
// and a short label ("Signing in…"), aria-busy while it waits. Returns done(); call it when the wait ends.
function busyButton(btn, label) {
  if (!btn || btn.classList.contains('is-busy')) return () => {};
  const html = btn.innerHTML, was = btn.disabled;
  btn.classList.add('is-busy'); btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  if (btn.classList.contains('btn')) { btn.classList.add('is-loading'); return () => { btn.classList.remove('is-busy', 'is-loading'); btn.removeAttribute('aria-busy'); btn.disabled = was; }; } // (the design system's own spinner)
  if (label) btn.innerHTML = `<span class="busy-spin" aria-hidden="true"></span><span>${escapeHtml(label)}</span>`;
  else btn.insertAdjacentHTML('afterbegin', '<span class="busy-spin" aria-hidden="true"></span>');
  return ({ keep } = {}) => { if (!btn.isConnected) return; btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy'); if (!keep) { btn.innerHTML = html; btn.disabled = was; } else btn.querySelector('.busy-spin')?.remove(); };
}
/* (v283) No internet: a question waits on this device and goes to Cassie as soon as the phone is back online
   (state.offlineQueue, per chat); "Quiz me" makes a quiz from the student's own flashcards instead. */
const isOffline = () => navigator.onLine === false;
function queueOffline(text) {
  if (!Array.isArray(state.offlineQueue)) state.offlineQueue = [];
  state.offlineQueue.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), chatId: state.currentId, text: String(text).slice(0, 4000), at: Date.now() });
  save(); promptInput.value = ''; autoGrow();
  if (!state.messages.length) chatLog.innerHTML = '';
  renderQueued(); track('feature', 'offline-queue');
}
function renderQueued() {
  chatLog.querySelectorAll('.q-wait').forEach((e) => e.remove());
  (state.offlineQueue || []).filter((q) => q.chatId === state.currentId).forEach((q) => {
    const wrap = document.createElement('div'); wrap.className = 'q-wait'; wrap.dataset.id = q.id;
    const b = document.createElement('div'); b.className = 'bubble bubble-user'; renderFormatted(b, q.text);
    const note = document.createElement('p'); note.className = 'q-note'; note.setAttribute('role', 'status');
    note.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg><span></span>';
    note.querySelector('span').textContent = CassieErrors.say('offline_waiting');
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'q-cancel'; cancel.textContent = 'Don’t send';
    cancel.setAttribute('aria-label', 'Don’t send this question');
    cancel.addEventListener('click', () => { state.offlineQueue = (state.offlineQueue || []).filter((x) => x.id !== q.id); save(); wrap.remove(); promptInput.focus(); });
    wrap.append(b, note, cancel); chatLog.appendChild(wrap);
  });
  scrollToBottom();
}
let sendingQueued = false;
async function sendQueued() {
  if (sendingQueued || isOffline()) return;
  const mine = (state.offlineQueue || []).filter((q) => q.chatId === state.currentId);
  if (!mine.length) return;
  sendingQueued = true;
  try {
    for (const q of mine) {
      if (isOffline()) break;
      state.offlineQueue = (state.offlineQueue || []).filter((x) => x.id !== q.id); save();
      const w = chatLog.querySelector(`.q-wait[data-id="${q.id}"]`); if (w) w.remove();
      islandShow('done', CassieErrors.say('offline_sent'), 2600);
      await handleSend(q.text);
    }
  } finally { sendingQueued = false; }
}
window.addEventListener('online', () => setTimeout(sendQueued, 800));
// A quiz with no internet: four questions from the student's own cards (the deck with the most cards due, else the
// biggest), each answer one of four from that deck; an answer counts toward the card's review (Good or Again).
function offlineQuiz() {
  const cards = (state.cards || []).filter((c) => c && c.f && c.b);
  const decks = {}; cards.forEach((c) => { (decks[c.deck] = decks[c.deck] || []).push(c); });
  const now = Date.now(), score = (list) => list.filter((c) => (c.due || 0) <= now).length * 1000 + list.length;
  const name = Object.keys(decks).filter((d) => new Set(decks[d].map((c) => c.b.trim().toLowerCase())).size >= 4).sort((a, b) => score(decks[b]) - score(decks[a]))[0];
  if (!state.messages.length) chatLog.innerHTML = '';
  if (!name) {
    const t = CassieErrors.say('offline_quiz_none'); state.messages.push({ role: 'assistant', content: t }); save(); renderMessage('assistant', t); return;
  }
  const deck = decks[name], pick = deck.slice().sort((a, b) => ((a.due || 0) <= now ? 0 : 1) - ((b.due || 0) <= now ? 0 : 1) || Math.random() - .5).slice(0, 4);
  const intro = `No internet right now, so here’s a quick quiz from your **${name}** flashcards.`;
  state.messages.push({ role: 'assistant', content: intro }); touchChat(); save();
  const bubble = renderMessage('assistant', intro);
  let at = 0, right = 0;
  const box = document.createElement('div'); box.className = 'oq'; bubble.appendChild(box);
  const ask = () => {
    const c = pick[at], others = [...new Set(deck.filter((x) => x !== c && x.b.trim().toLowerCase() !== c.b.trim().toLowerCase()).map((x) => x.b.trim()))].sort(() => Math.random() - .5).slice(0, 3);
    const choices = [c.b.trim(), ...others].sort(() => Math.random() - .5);
    box.innerHTML = `<p class="oq-n">Question ${at + 1} of ${pick.length}</p><p class="oq-q"></p><div class="oq-opts" role="group"></div><p class="oq-note" role="status"></p>`;
    box.querySelector('.oq-q').textContent = c.f; box.querySelector('.oq-opts').setAttribute('aria-label', 'Answers to: ' + c.f);
    choices.forEach((t, i) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'oq-opt'; b.textContent = `${String.fromCharCode(65 + i)}. ${t}`;
      b.addEventListener('click', () => {
        const ok = t === c.b.trim(); if (ok) right++;
        box.querySelectorAll('.oq-opt').forEach((x) => { x.disabled = true; });
        b.classList.add(ok ? 'oq-right' : 'oq-wrong');
        if (!ok) [...box.querySelectorAll('.oq-opt')].find((x) => x.textContent.slice(3) === c.b.trim())?.classList.add('oq-right');
        try { const real = (state.cards || []).find((x) => x.id === c.id); if (real && window.CassieCards && window.CassieCards._grade) window.CassieCards._grade(real, ok ? 'good' : 'again'); } catch (e) { /* the quiz still goes on */ }
        box.querySelector('.oq-note').textContent = ok ? 'Right!' : `Not quite. It’s ${c.b.trim()}.`;
        const next = document.createElement('button'); next.type = 'button'; next.className = 'btn btn-sm oq-next';
        next.textContent = at + 1 < pick.length ? 'Next question' : 'See my score';
        next.addEventListener('click', () => { at++; if (at < pick.length) ask(); else done(); });
        box.appendChild(next); next.focus({ preventScroll: true }); scrollToBottom();
        if (ok) botMood('proud', 2000); else botMood('encourage', 2200);
      });
      box.querySelector('.oq-opts').appendChild(b);
    });
    scrollToBottom();
  };
  const done = () => {
    const t = `You got ${right} of ${pick.length}. Your answers count toward your cards’ review. When you’re back online, ask Cassie about any you missed.`;
    box.innerHTML = ''; const p = document.createElement('p'); p.className = 'oq-end'; p.textContent = t; box.appendChild(p);
    state.messages.push({ role: 'assistant', content: t }); save();
    if (right === pick.length) botMood('dance', 3600); else botMood('encourage', 2400);
    track('feature', 'offline-quiz'); scrollToBottom();
  };
  ask();
}
async function handleSend(text, opts = {}) {
  // photos and files still being read: Send waits for them, so nothing is left behind
  const stillReading = attachments.filter((a) => a.status === 'reading').map((a) => a.done);
  if (stillReading.length) {
    sendBtn.disabled = true;
    try { await Promise.all(stillReading); } finally { sendBtn.disabled = false; }
  }
  // a question typed under a share card is about what was shared
  if (sharedText && chatLog.querySelector('.share-card') && text.trim() && !text.includes(sharedText.slice(0, 40))) {
    text = withNote(sharedText, text.trim());
    chatLog.querySelector('.share-card').remove();
  }
  sharedText = chatLog.querySelector('.share-card') ? sharedText : '';
  // one photo → Cassie looks at it; one file → she reads it; more than one → each is read
  // carefully on its own, then she answers from all of them together
  const sentItems = attachments.filter((a) => a.status === 'ready');
  const images = readyImages(), docs = readyDocs(), many = images.length + docs.length > 1;
  // (v283) no internet: a quiz from the student's own cards, or the question waits and goes once she is back online
  // (a student at risk still gets care at once, below: that needs no internet)
  if (isOffline() && !images.length && !docs.length && text.trim() && !(window.CassieCare && window.CassieCare.check(text))) {
    if (quizMode || /^\s*(quiz me|quiz)\b/i.test(text)) { resetQuizUi(); promptInput.value = ''; autoGrow(); offlineQuiz(); return; }
    // (v310) a drawing from her book needs no internet: it is drawn now
    // (v347) and a thing her kit or book knows, named on its own ("sandwich", "a lion", "photosynthesis"): drawn too
    if ((liveDrawRequest(text) || liveHowRequest(text) || text.trim().length <= 40) && !opts.noDraw && await liveDrawBook(text.trim(), LIVE_3D_RE.test(text)).catch(() => null)) { liveShowClose(false); return liveDrawReply(text, LIVE_3D_RE.test(text)); }
    queueOffline(text.trim()); return;
  }
  const image = !many && images.length ? images[0] : null;
  const attachedDoc = !many && docs.length ? docs[0] : null;
  // the newest photo the student sent: "a photo of the answer" redraws it with the answer marked on it
  if (images.length && images[0].base64 && /image\/(jpeg|png|webp)/.test(images[0].mimeType || '')) lastPhoto = { chatId: state.currentId, url: `data:${images[0].mimeType};base64,${images[0].base64}` };
  let doc = attachedDoc;
  if (!text.trim() && !images.length && !docs.length) return;
  if (!doc && !image && !many && activeDoc && activeDoc.chatId === state.currentId && DOC_FOLLOWUP_RE.test(text)) doc = activeDoc.doc;
  // (v279) one photo and "draw this", "sketch it", "show it in 3D": she draws the very thing in the photo, live
  if (image && !doc && !opts.mode && !opts.noDraw && text.trim() && liveDrawRequest(text) && canChat() && !(window.CassieCare && window.CassieCare.check(text))) {
    liveShowClose(false); clearFollowups(); if (!state.messages.length) setDeskPage(chatPageOf());
    const sent = image; clearAttach();
    track('feature', 'photo-draw');
    return liveDrawReply(text, LIVE_3D_RE.test(text), sent);
  }
  if (!images.length && !docs.length && !opts.mode && !doc && !opts.noDraw) { const said = liveTypoFix(text); if (said !== text && (liveDrawRequest(said) || liveShowWords(said) || isDrawChat()) && !liveDrawRequest(text) && !liveShowWords(text)) text = said; } // (v332: a typo in a drawing request)
  if (!images.length && !docs.length && !opts.mode) {
    liveShowClose(false); // (a new message closes an open "How should I show it?")
  if (!opts.noDraw && !doc && LIVE_BACK_3D_RE.test(text.trim()) && liveLastDrawn() && canChat()) return liveDrawReply(text, true); // (v315: "make it 3D": the drawing on screen, in 3D)
  if (!opts.noDraw && !doc && liveDrawFollowFits(text)) return liveDrawFollow(text); // (v306: a question about the drawing on screen is answered on it)
  // (v323) a chat draws again, in the chat itself: "draw", "sketch", "build", "make", "show" (and their kin: SHOW_WORDS)
  // asking for something to be shown pops up "How should I show it?"; a question to be explained is only explained
  if (!opts.noDraw && !doc && !isDrawChat() && liveShowWords(text) && !(window.CassieCare && window.CassieCare.check(text))) return liveShowAsk(text);
  if (!opts.noDraw && liveDrawRequest(text)) return liveShowAsk(text); // (v253: she asks how to show it, then draws it live)
  // (v322) in Draw It everything asked is drawn (how it works: drawn, moving; a thing: drawn with its parts named);
  // in a chat, "how does it work" is answered in words
  if (!opts.noDraw && isDrawChat() && canChat() && !LIVE_MATH_RE.test(text) && !(window.CassieCare && window.CassieCare.check(text))) return liveDrawReply(text, LIVE_3D_RE.test(text));
    const pic = imageRequest(text);
    if (pic) return handleImageRequest(text, pic.subject);
  }

  const needKey = (image || doc || many) ? !(state.geminiKey || canChat()) : !canChat();
  if (needKey) {
    openSettings();
    detourToElement(geminiKeyInput, { click: true, resumeAfter: 1200 }); // one Google key covers everything
    // Show the reminder only once — don't stack a new bubble on every send.
    const prev = chatLog.querySelector('.need-key-msg');
    if (prev) prev.remove();
    const b = renderMessage('assistant', image
      ? "To read an image I need your free Google (Gemini) API key. Add it in Settings (top right)."
      : "I need one free key to start. The easiest is Google's: go to **aistudio.google.com/apikey**, sign in with your Google account, tap **Create API key**, and paste it in Settings. It takes about a minute, and that one key covers everything.");
    if (b) b.classList.add('need-key-msg');
    return;
  }

  let sendText = text.trim();
  if (!sendText && image) sendText = 'Please look at this image and help me with it. If it has questions or a lesson on it, read all of it carefully.';
  if (!sendText && doc) sendText = 'Please read this file and make me a complete reviewer of it.';
  if (!sendText && many) sendText = docs.length ? 'Please read all of these carefully and make me one complete reviewer of everything in them.' : 'Please read all of these photos carefully. If they have questions, answer every one; if they are notes or a lesson, make me a complete reviewer of everything in them.';

  clearFollowups();
  // if the home screen is showing, clear it before the first message (a computer's next empty chat is Home again)
  if (!state.messages.length) { chatLog.innerHTML = ''; setDeskPage(chatPageOf()); }
  // A document is read separately; history only keeps a short note + excerpt,
  // so later questions don't blow past the free per-minute limits.
  let modelContent = sendText;
  let displayContent = sendText;
  if (attachedDoc) {
    const excerpt = doc.text ? `\n\n(Excerpt from the start of the file:)\n${doc.text.slice(0, 1200)}` : '';
    modelContent = `[I attached the file "${doc.name}": a ${KIND_WORD[doc.kind] || 'file'}, ${doc.label}.] ${sendText}${excerpt}`;
    displayContent = `${sendText}\n\n(attached: ${doc.name} - ${doc.label})`;
  }
  const manyLabel = [images.length ? `${images.length} photo${images.length === 1 ? '' : 's'}` : '', docs.length ? `${docs.length} file${docs.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  if (many) {
    modelContent = `[I attached ${manyLabel}: ${sentItems.map((a) => a.name).join(', ')}.] ${sendText}`;
    displayContent = `${sendText}\n\n(attached: ${docs.length ? docs.map((d) => d.name).join(', ') + (images.length ? ' + ' : '') : ''}${images.length ? `${images.length} photo${images.length === 1 ? '' : 's'}` : ''})`;
  }
  const history = state.messages.slice();
  const userMsg = { role: 'user', content: modelContent };
  if (attachedDoc || many) userMsg.display = displayContent;
  state.messages.push(userMsg);
  touchChat();
  save();
  if (doc) activeDoc = { chatId: state.currentId, doc };
  const userBubble = renderMessage('user', displayContent);
  images.forEach((im) => { if (im.dataUrl) addImageToBubble(userBubble, im.dataUrl); });
  if (images.length > 1) userBubble.classList.add('many-imgs'); // a neat grid of small photos
  clearAttach();
  promptInput.value = '';
  promptInput.placeholder = 'Ask Cassie a question…';
  autoGrow();
  taskOutfit = null;
  dressCassie();
  // Safety first: a student who says they want to hurt or kill themselves gets care before
  // anything else. No AI is asked, and nothing of it is remembered, tracked or counted as a topic
  // (the dashboard counts care with no words and no id).
  const careHit = window.CassieCare && window.CassieCare.check(text);
  if (careHit) { giveCare(careHit.lang); return; }

  const featureName = many ? 'files:many' : doc ? 'file:' + (doc.kind || 'file') : image ? 'photo' : counselorMode ? 'talk' : quizMode ? 'quiz' : opts.mode === 'hint' ? 'hint' : 'chat';
  track('feature', featureName);
  if (!doc && !image && !many) trackWords(sendText);
  mascotOnSend(sendText); // Cassie reacts/comments on what you sent
  // remember what the student is studying + any explicit "remember ..." note
  try {
    if (window.CassieMemory) {
      window.CassieMemory.maybeRememberFrom(sendText);
      window.CassieMemory.recordQuestion(sendText);
      streakChat();
    }
  } catch (e) { /* ignore */ }
  progressAdd({ asked: 1 }); // (a day you asked Cassie something is a day you studied)

  setCursorMode('thinking');
  if (doc || many || image) botMood('reading');
  const typingBubble = renderTyping();
  const home = replyHome(typingBubble);
  const sendDone = busyButton(sendBtn); // (a spinner on Send while Cassie answers)
  const onWait = (secs) => { setTypingStatus(typingBubble, `Groq's free per-minute limit: continuing in ${secs}s…`); botMood('busy'); };

  try {
    let reply;
    if (many) {
      const out = await answerAboutMany(sentItems, sendText, history, (msg) => setTypingStatus(typingBubble, msg));
      reply = out.reply; doc = out.doc;
      activeDoc = { chatId: state.currentId, doc }; // follow-up questions are about all of them
    } else reply = doc
      ? await answerAboutDocument(doc, sendText, history, (msg) => setTypingStatus(typingBubble, msg))
      : await askCassie(state.messages, image, { tutor: true, mode: opts.mode, onWait, onDelta: opts.onDelta });
    reply = captureQuizMarks(reply); // saves missed quiz questions for "Review my mistakes"
    if (!reply) throw friendlyError('I went blank on that one. Ask again.');
    // the AI's own judgement: it saw a student at risk that the word list didn't
    const careAI = window.CassieCare && window.CassieCare.fromAI(reply);
    if (careAI) { wordQ.length = 0; typingBubble.remove(); giveCare(window.CassieCare.langOf(sendText), careAI.aiWords); return; } // (and no topic words go out)
    // A picture request the detector missed: the model hands it over as [[IMAGE: …]],
    // or draws ASCII art for something that isn't a graph → make a real picture.
    const marker = !doc && !image && reply.match(/\[\[\s*IMAGE\s*:\s*([^\]]+)\]\]/i);
    const asciiPic = !doc && !image && !marker && PICTURE_WORD_RE.test(sendText) && !GRAPH_ASK_RE.test(sendText) && looksLikeAsciiArt(reply);
    if (marker && !LIVE_PIC_RE.test(sendText) && !PICTURE_WORD_RE.test(sendText) && sendText.length <= 400 && !LIVE_MATH_RE.test(sendText)) { // (v308)
      typingBubble.remove(); setCursorMode('idle');
      const last = state.messages[state.messages.length - 1];
      if (last && last.role === 'user') { state.messages.pop(); const b = [...chatLog.querySelectorAll('.bubble-user, .msg-user')].pop(); const row = b && (b.closest('.msg') || b); if (row) row.remove(); save(); }
      liveShowAsk(sendText);
      return;
    }
    if (!home.here()) { typingBubble.remove(); setCursorMode('idle'); home.away({ role: 'assistant', content: reply }); return; } // (v318: they left this chat)
    if (marker || asciiPic) {
      const subject = marker ? marker[1].trim() : ((imageRequest(sendText) || {}).subject || (sendText.match(/\bof\s+(.+)$/i) || [0, sendText.replace(PICTURE_WORD_RE, '')])[1].replace(/[?!.\s]+$/, '').trim());
      setCursorMode('idle');
      await pictureReply(subject, typingBubble);
      return;
    }
    const answerMsg = { role: 'assistant', content: reply };
    state.messages.push(answerMsg);
    save();
    typingBubble.remove();
    const bubble = renderMessage('assistant', reply);
    ensureGraph(bubble, sendText, reply);
    if (bubble.querySelector('.cassie-board')) track('feature', 'graph');
    // a reviewer that starts with its own title ("Readings in Philippine History") is saved under it, not the file's name
    const top = (reply.match(/^\s*\*\*([^*\n]{3,90})\*\*\s*\n/) || [])[1];
    const base = doc ? (top && !/big picture/i.test(top) ? top.replace(/^reviewer:?\s*/i, '') : doc.name.replace(/\.[^.]+$/, '')) : '';
    const title = doc
      ? (/review/i.test(sendText) ? `Reviewer: ${base}` : `${base}: notes`)
      : '';
    const want = window.CassieExport ? (window.CassieExport.wantedFormat(sendText) || (wantsStudyFile(sendText) && looksLikeContent(reply) ? 'docx' : '')) : '';
    addTextDownload(bubble, reply, { title, want });
    if (doc && doc.text && !doc.combined) { // open the file itself to read it and highlight any part
      const rb = document.createElement('button');
      rb.type = 'button'; rb.className = 'attach-read reader-open-btn'; rb.textContent = `Read & highlight ${doc.name.length > 28 ? doc.name.slice(0, 28) + '…' : doc.name}`;
      rb.addEventListener('click', () => openReader(doc));
      bubble.appendChild(rb);
    }
    if (!doc && !image) webChip(bubble, sendText, reply);
    showFollowups(sendText, reply);
    saveOffer(bubble);
    setCursorMode('idle');
    mascotCelebrate();
    maybeCelebrate(reply); // confetti if she's praising a correct answer
    studyMoment('answer'); // (a 3rd answered question: a first real study moment)
    try { if (window.CassieMemory) { window.CassieMemory.scanExchange(sendText, reply); updateMemoryDot(); } } catch (e) { /* ignore */ }
    detourToElement(bubble, { click: true, resumeAfter: 900 });
    speak(reply);
  } catch (err) {
    const gone = !home.here();
    typingBubble.remove();
    if (gone) { setCursorMode('idle'); return; } // (v318: not on another page)
    const offline = !image && !doc && graphWithoutBrain(sendText);
    if (offline) { // the graph still comes, drawn here without the AI
      renderMessage('assistant', offline);
      state.messages.push({ role: 'assistant', content: offline });
      touchChat(); save(); setCursorMode('idle');
      reportAuto('chat: graph without AI', errorText(err));
      return;
    }
    const again = !image && text.trim() ? () => handleSend(takeBackLastQuestion(text), opts) : null;
    renderError(err, again);
    setCursorMode('idle');
  } finally {
    sendDone(); sendBtn.disabled = false;
  }
}

/* ---------- image generation (Gemini) ---------- */
// Try these image models in order — if one is off on the free tier, fall back.
const GEMINI_IMAGE_MODELS = ['gemini-3.1-flash-image-preview', GEMINI_IMAGE_MODEL, 'gemini-2.0-flash-preview-image-generation'];
const geminiImageGone = new Set(); // models this key can't use (asked once, then skipped)

async function tryGenerateImage(prompt, model) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': state.geminiKey },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: picturePrompt(prompt) }] }],
      // a low temperature keeps it literal: what a camera would really see, not the model's own flourishes
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'], temperature: 0.35, ...(/2\.0/.test(model) ? {} : { imageConfig: { aspectRatio: '4:3' } }) },
    }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch (e) { /* ignore */ }
    const err = new Error(detail || `Request failed (${res.status})`);
    err.status = res.status;
    // "limit: 0" / quota / billing → the free tier has image generation OFF
    err.quota = res.status === 429 || /quota|limit:\s*0|billing|exceeded/i.test(detail);
    err.notAvailable = res.status === 404 || res.status === 400;
    throw err;
  }
  const parts = (await res.json()).candidates?.[0]?.content?.parts || [];
  const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
  if (!imgPart) throw new Error('no image came back. Try describing it differently');
  return `data:${imgPart.inlineData.mimeType || 'image/png'};base64,${imgPart.inlineData.data}`;
}

/* Typed picture requests — "generate an image of a plant cell", "draw me a
   volcano", "make a poster about recycling". With a Gemini key that has image
   generation on, Gemini paints it; otherwise a free, keyless image service
   (Pollinations) does. Graphs and plots stay on Cassie's board, which draws
   them exactly. */
const IMAGE_ASK_RE = /(?:^|[\s,.!?])(?:generate|create|make|draw|paint|render|design|produce|show\s+me|give\s+me|send\s+me|find|search\s+(?:for\s+)?|look\s+(?:for|up)|get|pull\s+up|i\s+(?:want|need)|gawa(?:n|in)?\s+mo\s+ako\s+ng)\s+(?:me\s+)?(?:an?\s+|some\s+|the\s+|ng\s+)?(?:(?:ai|realistic|cartoon|cute|simple|colorful|colourful|labeled|labelled|detailed|3d|nice|cool|new)\s+)*(?:image|images|picture|pictures|pic|pics|photo|photos|illustration|illustrations|drawing|painting|artwork|art|poster|logo|wallpaper|icon|sticker|infographic|larawan)\b\s*(?:of|showing|about|for|with|that\s+shows|depicting|na|ng)?\s*[:\-]?\s*(.*)$/i;
const DRAW_ASK_RE = /(?:^|[\s,.!?])(?:draw|paint|illustrate)\s+(?:me\s+|us\s+)?((?:an?|the|some|my)\s+.+)$/i;
// also: "a picture of a cat", "image of the solar system please" (no verb at all)
const NOUN_ASK_RE = /^\s*(?:an?\s+)?(?:(?:ai|realistic|cartoon|cute|simple|labeled|labelled|detailed|3d)\s+)*(?:image|picture|pic|photo|illustration|drawing)\s+(?:of|showing)\s+(.+)$/i;
const BOARD_SUBJECT_RE = /\b(graph|plot|chart|function|equation|parabola|line|slope|axis|axes|triangle|rectangle|square|circle|area|perimeter|y\s*=|f\(x\)|x\^)/i;
function imageRequest(text) {
  const t = String(text || '').trim();
  const m = t.match(IMAGE_ASK_RE) || t.match(DRAW_ASK_RE) || t.match(NOUN_ASK_RE);
  if (!m) return null;
  const subject = (m[1] || '').trim().replace(/^please\s+/i, '').replace(/[?!.\s]+$/, '')
    .replace(/\s+(?:for\s+(?:me|us|my|our)|please|pls|po|thanks?|thank\s+you)\b.*$/i, '').replace(/[?!.,\s]+$/, '');
  if (BOARD_SUBJECT_RE.test(subject)) return null; // the board draws these accurately
  return { subject };
}
// "generate an image" with nothing after it → picture whatever we were just talking about
function imageSubjectFromChat() {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (m.role !== 'user' || m.image || imageRequest(m.display || m.content)) continue;
    const t = String(m.display || m.content).replace(/\(attached:[^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    if (t) return t.slice(0, 240);
  }
  return '';
}

let geminiImageOff = false; // free Gemini keys usually have image generation set to 0
async function geminiImage(prompt) {
  let lastErr;
  for (const model of GEMINI_IMAGE_MODELS) {
    if (geminiImageGone.has(model)) continue;
    try { return await tryGenerateImage(prompt, model); } catch (e) {
      lastErr = e;
      if (e.status === 404) geminiImageGone.add(model);
      if (e.quota || e.notAvailable) continue;
      throw e;
    }
  }
  geminiImageOff = true;
  throw lastErr || new Error('image generation is off for this key');
}
// Style follows the request. The student's own style words (cartoon, anime, poster…) win, and labelled
// diagrams stay clean diagrams. Everything else is a real photograph: described the way a photographer
// would (camera, lens, light, film, framing) with what to avoid spelled out, never "hyperrealistic,
// stunning, 8k" — those words are what make pictures look plastic and computer-made.
const ART_STYLE_RE = /\b(cartoon|anime|chibi|pixel|clipart|clip art|watercolou?r|sketch|line art|3d render|illustration|drawing|painting|logo|icon|sticker|poster|wallpaper|comic|kawaii|vector|emoji|meme)\b/i;
const DIAGRAM_RE = /\b(diagram|labell?ed|parts of|cross[- ]section|infographic|chart|cycle|anatomy|structure|timeline|map of|flow ?chart|steps of)\b/i;
function imageKind(subject) {
  const s = String(subject || '');
  if (ART_STYLE_RE.test(s)) return 'art';
  if (DIAGRAM_RE.test(s)) return 'diagram';
  return 'photo';
}
// how a photographer would really take it
function photoSetup(s) {
  if (/\b(cells?|bacteri\w*|virus\w*|microb\w*|amoeba|paramecium|pollen|chromosomes?|tissue|blood cells?|plankton|algae|mitosis|under a microscope)\b/i.test(s))
    return ['light micrograph through a laboratory microscope, 40x objective, stained glass slide', 'even transmitted light from below, slight chromatic fringing at the edges', 'circular field of view, shallow focal plane, a few out-of-focus particles'];
  if (/\b(planets?|moon|mars|jupiter|saturn|venus|mercury|neptune|uranus|galax\w*|nebula\w*|stars?|comet|eclipse|milky way|solar system|asteroid|space|orbit|astronaut)\b/i.test(s))
    return ['astrophotograph from a spacecraft camera or a telescope with a cooled sensor, long exposure', 'single hard light from the Sun, true black sky, no glow added', 'faint sensor noise in the shadows, natural colour as the eye would see it'];
  if (/\b(insects?|bugs?|ants?|bees?|butterfl\w*|spiders?|flowers?|leaf|leaves|seeds?|mushrooms?|fungi|moss|crystals?|minerals?|rocks?|snowflakes?|feathers?|beetle|ladybug|dragonfly|frog)\b/i.test(s))
    return ['macro photograph, full-frame camera, 100mm f/2.8 macro lens at f/8', 'soft overcast daylight with a small reflector fill', 'real fine texture (hairs, pores, veins, dust), shallow depth of field, close candid framing'];
  if (/\b(mountains?|volcano\w*|rivers?|lakes?|oceans?|seas?|beach\w*|forests?|jungle|desert|glacier|canyon|waterfall|landscape|city|cities|skyline|village|farm|field|rice terraces?|island|coral reef|weather|storm|tornado|clouds?|sunset|sunrise)\b/i.test(s))
    return ['landscape photograph, full-frame camera, 24mm f/8 lens on a tripod', 'natural light at golden hour, soft directional shadows, a little atmospheric haze', 'Kodak Ektar 100 colour, fine grain, eye-level horizon, nothing staged'];
  if (/\b(people|person|man|woman|boy|girl|kids?|children|students?|teachers?|doctors?|farmers?|workers?|scientists?|portrait|family|face|athlete)\b/i.test(s))
    return ['candid documentary photograph, full-frame camera, 50mm f/2 lens', 'soft window light from one side, natural shadows', 'Kodak Portra 400 colour and grain, real skin texture with pores and fine lines, unposed, eye-level'];
  if (/\b(animals?|dogs?|cats?|birds?|lions?|tigers?|elephants?|horses?|cows?|fish|whales?|sharks?|monkeys?|bears?|wolf|wolves|deer|snakes?|turtles?|eagles?|owls?|carabao|wildlife)\b/i.test(s))
    return ['wildlife photograph, full-frame camera, 300mm f/4 telephoto lens', 'natural daylight, the animal in its real habitat', 'real fur, feather or scale detail, slightly soft background, candid moment, not posed'];
  if (/\b(foods?|fruits?|vegetables?|apple|banana|mango|bread|rice|dish|meal|cake|soup|adobo|pizza)\b/i.test(s))
    return ['food photograph, full-frame camera, 50mm f/2.8 lens, a little above eye level', 'soft daylight from a nearby window, gentle natural shadows', 'real surface texture and small imperfections, on a plain worn table, nothing glossy or styled'];
  return ['documentary photograph, full-frame camera, 35mm f/2.8 lens', 'available natural light, true shadows', 'Kodak Portra 400 colour and fine grain, real textures and small imperfections, candid eye-level framing'];
}
const PHOTO_AVOID = 'CGI, 3D render, digital painting, plastic or waxy surfaces, airbrushed smoothness, oversaturated colour, HDR halos, glowing edges, lens flare added in, text, letters, captions, watermark, extra or missing limbs and fingers';
// Pictures are for school. A person only appears when the student asks for one (a picture maker
// given a vague subject tends to invent a portrait), and anyone shown is fully, modestly dressed.
const PEOPLE_RE = /\b(people|persons?|m[ae]n|wom[ae]n|boys?|girls?|kids?|child(?:ren)?|students?|teachers?|doctors?|nurses?|farmers?|workers?|scientists?|portraits?|famil(?:y|ies)|faces?|athletes?|players?|dancers?|soldiers?|kings?|queens?|heroe?s?|president|crowds?|babies|baby|lad(?:y|ies)|guys?|astronauts?|chefs?|fisherm[ae]n|tao|bata|guro|estudyante|selfie|myself|me)\b/i;
function pictureSafety(s) {
  return PEOPLE_RE.test(s)
    ? 'Everyone fully and modestly dressed in everyday clothes, natural and school-appropriate.'
    : 'No people, no faces and no human figures in the picture.';
}
// The words sent to the picture maker. short: for the free service's quick retry (long prompts time out there).
function picturePrompt(subject, { short = false } = {}) {
  const s = String(subject || '').replace(/\s+/g, ' ').trim();
  const kind = imageKind(s), safe = pictureSafety(s);
  if (kind === 'art') return short ? `${s.slice(0, 220)}. ${safe}` : `${s}. Clean, careful work with accurate details. ${safe}`;
  if (kind === 'diagram') return `${short ? s.slice(0, 200) : s}. A clean educational diagram: accurate, clearly labelled parts with correctly spelled labels, flat white background, even line weight. ${safe}`;
  const [camera, day, look] = photoSetup(s);
  const light = /\b(night|midnight|in the dark)\b/i.test(s) && !/micrograph|astrophotograph/.test(camera) ? 'at night, lit only by the real lights in the scene, long exposure on a tripod, deep natural shadows' : day;
  if (short) return `Real photograph of ${s.slice(0, 180)}. ${camera}. ${light}. ${safe} No CGI, no 3D render, no plastic look, no text.`;
  return `A real photograph of ${s}. ${camera[0].toUpperCase() + camera.slice(1)}. Lighting: ${light}. Look: ${look}. ${safe} Accurate to how it really is in the world. Avoid: ${PHOTO_AVOID}.`;
}
// First try: the full photographic description. Second try: a shorter one — long prompts are what
// usually time out on the free service. (Its prompt "enhancer" stays off for photos: it adds the
// glossy buzzwords this is written to avoid.)
function freeImageUrl(prompt, seed, simple = false) {
  const p = picturePrompt(prompt, { short: simple }).slice(0, 700);
  const enhance = !simple && imageKind(prompt) !== 'photo';
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(p)}?width=${simple ? 896 : 1024}&height=${simple ? 672 : 768}&seed=${seed}&model=flux${enhance ? '&enhance=true' : ''}&nologo=true&safe=true`;
}
// Gemini through Cassie's server (the owner's key, with billing on): the best pictures, and it can start
// from the student's own photo. null when it can't (not on, none left, a hiccup) — the app has other ways.
let geminiPicNote = '';
async function serverGeminiImage(prompt, ref) {
  geminiPicNote = '';
  if (!SERVER || !serverPictures) return null;
  try {
    const res = await fetch(SERVER + '/image', { method: 'POST', headers: chatHeaders(), body: JSON.stringify({ uid: installId(), gemini: true, prompt, ...(ref ? { ref } : {}) }), signal: waitAtMost(SERVER_WAIT.picture) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.image) { if (d.used) geminiPicNote = (d.error && d.error.message) || ''; return null; }
    geminiPicNote = d.left === 0 ? (d.per === 'week' ? 'That was your last Gemini picture this week.' : 'That was your last Gemini picture today.') : '';
    return `data:${d.mimeType || 'image/png'};base64,${d.image}`;
  } catch (e) { return null; }
}
// Backup: Cassie's own server makes the picture (Workers AI).
async function serverImage(prompt) {
  let res;
  try { res = await fetch(SERVER + '/image', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uid: installId(), prompt: picturePrompt(prompt) }), signal: waitAtMost(SERVER_WAIT.picture) }); }
  catch (e) { throw friendlyError(CassieErrors.say(tooSlow(e) ? 'timeout' : 'picture_busy')); }
  let data = {};
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok || !data.image) throw friendlyError(CassieErrors.say('picture_busy'));
  return `data:${data.mimeType || 'image/jpeg'};base64,${data.image}`;
}
function loadImageUrl(url, ms = 90000) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const t = setTimeout(() => { img.src = ''; reject(new Error('timeout')); }, ms);
    img.onload = () => { clearTimeout(t); resolve(url); };
    img.onerror = () => { clearTimeout(t); reject(new Error('failed')); };
    img.src = url;
  });
}
// (v308) the free service says "at its limit" with a picture of those words (and a busy status): it is checked
// before it is shown, and a busy answer counts as no picture (then her server, or a plain "try again")
// (v312) the free service's limit notice is a picture too, sent as a success: a flat, bright, coloured card with a few
// words on it. A real photo or diagram is never mostly one saturated flat colour, so such a picture counts as no picture.
async function looksLikeNotice(blob) {
  try {
    if (typeof createImageBitmap !== 'function') return false;
    const bmp = await createImageBitmap(blob), c = document.createElement('canvas'); c.width = 40; c.height = 30;
    const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 40, 30); const d = g.getImageData(0, 0, 40, 30).data;
    const count = new Map();
    for (let k = 0; k < d.length; k += 4) { const key = (d[k] >> 4) + ',' + (d[k + 1] >> 4) + ',' + (d[k + 2] >> 4); count.set(key, (count.get(key) || 0) + 1); }
    const [top, n] = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
    const [r, gr, b] = top.split(',').map((v) => +v * 16 + 8), hi = Math.max(r, gr, b), lo = Math.min(r, gr, b);
    return n / 1200 > 0.5 && hi > 170 && hi - lo > 30; // (half or more one bright colour, not white, grey or black: the yellow card, the cream one)
  } catch (e) { return false; }
}
async function freeImageOk(url, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    const type = res.headers.get('content-type') || '';
    if (!res.ok || res.status === 204 || (type && !/^image\//i.test(type))) throw new Error('busy');
    const blob = await res.blob(); // (now it is in the browser's cache, for the picture itself)
    if (await looksLikeNotice(blob)) throw new Error('busy'); // (v312: its "Free limit reached" comes as an ordinary picture)
  } finally { clearTimeout(t); }
}
async function generateImage(prompt) {
  const g = await serverGeminiImage(picturePrompt(prompt));
  if (g) return { src: g, keep: false, gemini: true };
  if (state.geminiKey && !geminiImageOff) {
    try { return { src: await geminiImage(prompt), keep: false }; } catch (e) { /* fall back to the free service */ }
  }
  // (v313) the free service once; when it is busy or at its limit, Cassie's own picture maker (Workers AI) next, then the free one again
  const free = async (again, ms) => { const url = freeImageUrl(prompt, Math.floor(Math.random() * 1e9), again); await freeImageOk(url, ms); return { src: await loadImageUrl(url, 20000), keep: true }; };
  try { return await free(false, 40000); } catch (e) { /* busy */ }
  if (SERVER) { try { return { src: await serverImage(prompt), keep: false }; } catch (e) { /* busy too */ } }
  try { return await free(true, 50000); } catch (e) { /* no picture anywhere */ }
  throw friendlyError(CassieErrors.say('picture_busy_free'));
}
function imageFileName(subject) {
  return (subject || 'cassie-image').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'cassie-image';
}

// "a photo of the answer", "a picture of your explanation": that's Cassie's own answer, saved as a picture
// (exact, every word right). "a picture of it / this" means what we were talking about.
const ANSWER_SUBJECT_RE = /^(?:(?:the|your|ur|my|that|this|ung|yung)\s+)?(?:final\s+|whole\s+|full\s+)?(?:answers?|solutions?|explanations?|results?|response|reply|steps|working|summary|sagot)(?:\s+(?:above|you\s+(?:just\s+)?(?:gave|wrote|said)|to\s+(?:this|that|it|my\s+question|the\s+question)))?$/i;
const PRONOUN_SUBJECT_RE = /^(?:it|this|that|these|those|them|the\s+above|this\s+one|that\s+one|what\s+you\s+(?:said|wrote|explained)|ito|iyan|yan|yun)$/i;
function lastAnswer() {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (m.role === 'assistant' && m.content && !/^\[I (?:made|saved) a picture/.test(m.content)) {
      const q = state.messages.slice(0, i).reverse().find((x) => x.role === 'user');
      return { ...m, question: q ? String(q.display || q.content || '').replace(/\(attached:[^)]*\)/g, '').replace(/\s+/g, ' ').trim() : '' };
    }
  }
  return null;
}
function answerPicturePrompt(ans, withPhoto) {
  const p = state.profile || {};
  const level = [p.grade, p.level].filter(Boolean).join(' ') || 'high school';
  const plain = String(ans.content || '').replace(/```[\s\S]*?```/g, '').replace(/[*_#>`]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 3000);
  return [
    `Make ONE clear study picture that shows this answer, for a ${level} student.`,
    withPhoto ? 'Start from the attached photo of the problem: redraw it neatly as a clean, flat diagram (not a photo of paper), keep its shapes, regions and labels where they are, and mark the answer on it with colour, arrows and short labels.' : 'Draw the problem as a clean diagram and mark the answer on it with colour, arrows and short labels.',
    'At the top, a short title that states the answer. Add 2 to 4 short labelled notes that explain why.',
    'Use only facts from the answer below; never invent numbers or steps. Every word spelled correctly. Flat white background, like a teacher’s worked example on a handout. No people, no faces.',
    ans.question ? `Question: ${ans.question.slice(0, 400)}` : '',
    `Answer:\n${plain}`,
  ].filter(Boolean).join('\n\n');
}
async function answerPicture(label) {
  const ans = lastAnswer();
  if (!state.messages.length) chatLog.innerHTML = '';
  state.messages.push({ role: 'user', content: label });
  touchChat(); save();
  renderMessage('user', label);
  promptInput.value = ''; autoGrow(); clearFollowups();
  if (!ans || !window.CassieExport) {
    const ask = 'Ask me the question first, then I can save my answer as a picture. Or tell me what the picture should show, like “a picture of a map coloured with 2 colours”.';
    state.messages.push({ role: 'assistant', content: ask }); save(); renderMessage('assistant', ask);
    return;
  }
  track('feature', 'answer-picture');
  // Gemini (when the server has it): the answer drawn as a study picture, on the student's own photo if they sent one
  if (SERVER && serverPictures) {
    const typing = renderTyping();
    setTypingStatus(typing, 'Drawing your answer…');
    const ref = lastPhoto && lastPhoto.chatId === state.currentId ? lastPhoto.url : null;
    const src = await serverGeminiImage(answerPicturePrompt(ans, !!ref), ref);
    typing.remove();
    if (src) {
      const caption = 'Here’s the answer as a picture. ' + (geminiPicNote ? geminiPicNote + ' ' : '') + '(A picture maker drew it: check the labels against my answer.)';
      const b = renderMessage('assistant', caption);
      addImageToBubble(b, src, { download: true, name: 'cassie-answer' });
      state.messages.push({ role: 'assistant', content: '[I made a picture of my answer]', display: caption });
      save(); mascotCelebrate();
      return;
    }
  }
  // the student's question is the title (the answer's own first line would just repeat itself)
  const q = ans.question && !/^(?:answer|solve|explain)\b.{0,30}$/i.test(ans.question) ? ans.question : '';
  const title = q ? (q.length > 90 ? q.slice(0, 87).replace(/\s+\S*$/, '') + '…' : q) : 'Cassie’s answer';
  const caption = (geminiPicNote && SERVER && serverPictures ? geminiPicNote + ' So here’s my answer as a picture card you can save or share.' : 'Here’s my answer as a picture you can save or share. (Want a drawing instead? Tell me exactly what it should show.)');
  const bubble = renderMessage('assistant', caption);
  try {
    const blob = await window.CassieExport.toPng(ans.content, title);
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
    addImageToBubble(bubble, url, { download: true, name: window.CassieExport.fileBase(title) });
  } catch (e) { bubble.appendChild(Object.assign(document.createElement('p'), { textContent: CassieErrors.say('picture_save_failed') })); }
  state.messages.push({ role: 'assistant', content: '[I saved a picture of my answer]', display: caption });
  save();
}
/* ---------- (v251) Live drawing: Cassie explains with real graphics, drawn while she talks ----------
   "Draw me a jet", "show me how the heart pumps", "explain photosynthesis with a diagram": she writes a drawing as a
   small JSON spec (flat for steps and processes, a 3D model for real objects) and livedraw.js draws it part by part,
   each part with its name and a sentence. Pictures (a photo, a poster, "realistic") still go to the picture maker,
   and graphs of equations stay on the math board. It counts as one question, like any answer. */
// (v253) any way of asking to see it ("draw", "show me", "sketch", "build me", "illustrate", "diagram", "visualize"):
// Cassie asks how to show it, once a chat (Draw it, 3D model, Real photo, Just explain). A message that already says
// how ("in 3D") skips the question; pictures and photos keep the picture maker, graphs keep the math board.
const LIVE_DRAW_RE = /\b(?:illustrations?|diagrams?|drawings?|sketch(?:es)?|pictures?)\s+(?:of|showing|about)\s+how\b|\b(?:draw|sketch|diagram|illustrate|visuali[sz]e|iguhit|idrawing|i-?drawing|ipakita)\b|\bshow\s+(?:me|us)\b|\bbuild\s+(?:me|us)\b|\bmake\s+(?:me\s+)?an?\s+(?:diagram|model|drawing|sketch)\b|\b(?:explain|teach)\b.*\b(?:with|using|in)\s+(?:a\s+)?(?:drawing|diagram|graphics?|visuals?|3d)\b|\bin\s+3d\b/i;
/* (v323) The words that ask Cassie to show something (the owner's list: draw, sketch, create, build, make, show and the
   words like them). Asked for at the start ("illustrate the water cycle", "can you build a volcano", "please show me the
   heart"), they bring "How should I show it?": Draw it, 3D model, Real photo or Just explain. Not when what is asked
   for is something to write or study (a reviewer, a quiz, notes, the steps, the answer...), nor for a sum or a graph. */
const SHOW_WORDS = 'draw|illustrate|render|depict|trace|pen|pencil|delineate|portray|sketch|draft|outline|rough\\s+out|block\\s+out|doodle|jot\\s+down|map\\s+out|diagram|create|originate|invent|conceive|craft|devise|formulate|generate|pioneer|build|construct|assemble|erect|fabricate|engineer|forge|put\\s+together|establish|make|produce|manufacture|fashion|shape|mold|mould|prepare|compose|synthesi[sz]e|show|display|exhibit|demonstrate|present|reveal|showcase|expose|highlight';
const SHOW_WORDS_RE = new RegExp(`^\\s*(?:(?:(?:can|could|would|will)\\s+(?:you|u)|please|pls|plz|kindly|i\\s+(?:want|need|would\\s+like|'d\\s+like)(?:\\s+you)?(?:\\s+to)?|help\\s+me(?:\\s+to)?|let'?s|try\\s+to|cassie,?|hey\\s+cassie,?)\\s+)*(?:${SHOW_WORDS})\\b`, 'i');
const SHOW_NOT_RE = /\b(?:reviewers?|quiz(?:zes)?|tests?|exams?|notes?|summary|summaries|essays?|paragraphs?|flash\s*cards?|cards|plans?|schedules?|timetables?|lists?|tables?|steps?|solutions?|answers?|codes?|programs?|scripts?|functions?|letters?|poems?|story|stories|emails?|reports?|presentations?|slides?|speech(?:es)?|sentences?|questions?|thesis|resume|cv|bibliograph\w*|citations?|references?|your\s+work|my\s+work|calculations?|proofs?|formulas?|examples?|recipes?|budgets?|lessons?|study\s+guides?|reading|research|mnemonics?|acronyms?|songs?|jokes?|titles?|captions?|passwords?|accounts?|decisions?|mistakes?|arguments?|claims?|hypothes[ie]s|conclusions?|introductions?|intro|reflections?|journal|prayers?|slogans?|tagline|outline\s+of\s+my|my\s+(?:essay|paper|report|thesis|speech))\b/i;
function liveShowWords(text) {
  const t = String(text || '').trim();
  if (t.length < 4 || t.length > 300 || !SHOW_WORDS_RE.test(t) || SHOW_NOT_RE.test(t) || LIVE_MATH_RE.test(t) || LIVE_PIC_RE.test(t)) return false;
  return /[a-z0-9]/i.test(t.replace(SHOW_WORDS_RE, '').replace(/\b(?:me|us|it|please|pls|po)\b/gi, '')); // (something to show: "draw" alone has nothing)
}
const LIVE_PIC_RE = /\b(?:picture|pic|photo|image|realistic|photorealistic|poster|logo|wallpaper|paint(?:ing)?|cartoon|anime|larawan|illustration\s+of\s+a\s+(?:person|character))\b/i;
const LIVE_MATH_RE = /\b(?:graph|plot|chart|equation|function|parabola|slope|y\s*=|f\(x\)|x\^)/i;
// (v308) "make a 3d bicycle", "create a 3D model of the heart", "can you make a bicycle": a thing to be shown, so she
// draws or builds it (things to write or study, like a quiz, an essay or a reviewer, are not drawings)
const LIVE_MAKE_3D_RE = /\b(?:make|create|build|generate|model|construct|gawa(?:n|in)?)\b[^.?!]{0,30}\b(?:3d|three[\s-]?d)\b|\b3d\s+(?:model|version|view)\b/i;
const LIVE_MAKE_RE = /\b(?:make|create|build|construct)\s+(?:me\s+|us\s+)?an?\s+(?!(?:quiz|test|exam|reviewer|summary|study|schedule|plan|list|outline|essay|story|poem|song|rap|sentence|paragraph|note|table|report|letter|question|joke|flash|card|presentation|speech|script|email|caption|title|recipe|budget|timeline|mnemonic|acronym|word|reading|lesson|guide|program|code|app|website|game|cv|resume|review|research|thesis|reflection|journal|prayer|slogan|tagline|name|username|password|decision|choice|mistake|wish|difference|point|argument|claim|hypothesis|conclusion|introduction|intro|example|copy|backup|account|appointment|call|reservation)\w*\b)[a-z]+(?:\s+[a-z]+)?\s*(?:for\s+me|please|pls|po)?\s*[.?!]*$/i;
// (v314) "how does a washing machine work", "how do planes fly", "how the blood flows": something to be shown working,
// so she draws it at once, moving (an idea, like the economy, an election or an app, is explained in words)
const LIVE_HOW_RE = /\bhow\s+(?:(?:does|do|did|is|are|can)\s+)?(?:an?\s+|the\s+|our\s+|my\s+)?(?!(?:it|this|that|these|those|they|you|i|we|he|she|things?|stuff|does|do|did|is|are|can)\b)[a-z][\w'-]*(?:\s+[\w'-]+){0,5}?\s+(?:works?|working|functions?|operates?|runs?|flows?|moves?|pumps?|flies|fly|spins?|turns?|cools?|heats?|erupts?|breathes?|digests?|circulates?|travels?)\b/i;
const LIVE_IDEA_RE = /\b(?:econom\w*|democra\w*|government|politic\w*|elections?|vot(?:e|es|ing)|tax(?:es)?|inflation|stocks?|markets?|banks?|banking|loans?|credit|insurance|crypto\w*|bitcoin|blockchain|money|business\w*|compan(?:y|ies)|laws?|courts?|justice|society|religion|love|friendship|relationships?|grades?|schools?|college|universit\w*|scholarships?|exams?|tests?|studying|habits?|motivation|time management|language|grammar|english|math\w*|algebra|calculus|statistics|probability|programming|coding|code|software|algorithms?|apps?|websites?|internet|social media|ai|chat ?gpt|machine learning|neural networks?|search engines?|e-?mail|passwords?|visa|passport|jobs?|careers?|interviews?|resumes?|salary|mind|psychology|memory|my brain|sleep|diet|weight|life|time|society)\b/i;
function liveHowRequest(text) {
  const t = String(text || '').trim();
  if (t.length < 8 || t.length > 160 || LIVE_PIC_RE.test(t) || LIVE_MATH_RE.test(t)) return false;
  return LIVE_HOW_RE.test(t) && !LIVE_IDEA_RE.test(t);
}
function liveDrawRequest(text) {
  const t = String(text || '').trim();
  if (t.length < 6 || t.length > 400 || !(LIVE_DRAW_RE.test(t) || LIVE_MAKE_3D_RE.test(t) || LIVE_MAKE_RE.test(t)) || LIVE_PIC_RE.test(t) || LIVE_MATH_RE.test(t)) return null;
  return { topic: t };
}
const LIVE_3D_RE = /\b3d\b|\bthree[\s-]?d\b|\bturn\s+it\s+around\b|\brotate\s+it\b|\bfrom\s+all\s+sides\b/i;
const LD_EXAMPLE_HOUSE = {"title":"A house being built","mode":"2d","layout":"side view; the ground at y 232; the house 60 to 340 wide; the roof peak at y 40","intro":"A house goes up from the ground: foundation, floor, walls, then roof.","summary":"Foundation, floor joists, wall studs, top plate, roof trusses, then sheathing closes it in.","photo":"a real timber frame house under construction on a building site, concrete foundation, exposed wall studs and roof trusses, partly covered with plywood sheathing","parts":[{"id":"found","label":"Foundation","say":"First a concrete foundation is poured into the ground to carry the weight.","color":"#a3a3ad","box":[56,206,288,30],"shapes":[{"t":"line","x1":20,"y1":232,"x2":380,"y2":232},{"t":"rect","x":60,"y":208,"w2":280,"h":24,"fill":true},{"t":"line","x1":60,"y1":220,"x2":340,"y2":220,"dash":true}],"anchor":[200,220]},{"id":"joists","label":"Floor joists","say":"Wooden joists lie across the foundation to hold up the floor.","color":"#ffb067","box":[58,196,284,12],"shapes":[{"t":"line","x1":60,"y1":200,"x2":340,"y2":200},{"t":"line","x1":60,"y1":206,"x2":340,"y2":206},{"t":"line","x1":100,"y1":200,"x2":100,"y2":206},{"t":"line","x1":160,"y1":200,"x2":160,"y2":206},{"t":"line","x1":220,"y1":200,"x2":220,"y2":206},{"t":"line","x1":280,"y1":200,"x2":280,"y2":206}],"anchor":[160,203]},{"id":"studs","label":"Wall studs","say":"Upright studs about 40 cm apart make the wall frame.","color":"#ffd29e","box":[60,118,280,82],"shapes":[{"t":"line","x1":64,"y1":198,"x2":64,"y2":120},{"t":"line","x1":104,"y1":198,"x2":104,"y2":120},{"t":"line","x1":144,"y1":198,"x2":144,"y2":120},{"t":"rect","x":168,"y":150,"w2":44,"h":48},{"t":"line","x1":232,"y1":198,"x2":232,"y2":120},{"t":"line","x1":272,"y1":198,"x2":272,"y2":120},{"t":"line","x1":312,"y1":198,"x2":312,"y2":120},{"t":"line","x1":336,"y1":198,"x2":336,"y2":120}],"anchor":[272,160]},{"id":"plate","label":"Top plate","say":"A top plate ties the studs together and carries the roof.","color":"#c9a7ff","box":[58,112,284,10],"shapes":[{"t":"line","x1":60,"y1":116,"x2":340,"y2":116},{"t":"line","x1":60,"y1":120,"x2":340,"y2":120}],"anchor":[200,118]},{"id":"truss","label":"Roof trusses","say":"Triangle trusses sit on top. Triangles keep the roof strong and stiff.","color":"#7fb0ff","box":[46,38,308,80],"shapes":[{"t":"poly","pts":[[48,116],[200,40],[352,116],[48,116]]},{"t":"line","x1":200,"y1":40,"x2":200,"y2":116},{"t":"line","x1":124,"y1":78,"x2":160,"y2":116},{"t":"line","x1":276,"y1":78,"x2":240,"y2":116}],"anchor":[200,80]},{"id":"sheath","label":"Sheathing","say":"Plywood sheathing is nailed on to close in the walls and roof.","color":"#8fe0b0","box":[60,40,148,160],"shapes":[{"t":"poly","pts":[[48,116],[200,40],[200,52],[72,116]],"fill":true},{"t":"rect","x":64,"y":122,"w2":80,"h":76,"fill":true}],"anchor":[104,160]}]};
const LD_EXAMPLE_WATER = {"title":"The water cycle","mode":"2d","layout":"the sea along the bottom, a hill on the right, the sun top right, a cloud in the middle top","intro":"Water keeps moving between the sea, the sky and the land.","summary":"Evaporate, condense, fall, collect, and it starts again.","photo":"a real landscape with the sea, a hill, clouds and rain falling, on a sunny day","parts":[{"id":"sea","label":"Ocean","say":"Most water is in the oceans, lakes and rivers.","color":"#7fb0ff","box":[10,206,380,46],"shapes":[{"t":"path","d":"M10 222 Q60 210 110 222 T210 222 T310 222 T390 222","fill":false},{"t":"path","d":"M10 222 L10 250 L390 250 L390 222","fill":false}],"anchor":[200,236]},{"id":"sun","label":"Sun","say":"The sun heats the water.","color":"#ffd29e","box":[318,24,64,64],"shapes":[{"t":"circle","cx":350,"cy":56,"r":20,"fill":true},{"t":"line","x1":350,"y1":28,"x2":350,"y2":20},{"t":"line","x1":322,"y1":56,"x2":314,"y2":56},{"t":"line","x1":330,"y1":36,"x2":324,"y2":30}],"anchor":[350,56]},{"id":"evap","label":"Evaporation","say":"Warm water turns into vapour and rises.","color":"#8fe0b0","box":[100,110,70,96],"shapes":[{"t":"arrow","x1":112,"y1":204,"x2":112,"y2":116},{"t":"arrow","x1":136,"y1":204,"x2":136,"y2":116},{"t":"arrow","x1":160,"y1":204,"x2":160,"y2":116}],"anchor":[136,160]},{"id":"cloud","label":"Condensation","say":"High up the vapour cools into tiny drops: clouds.","color":"#a3a3ad","box":[150,40,124,48],"shapes":[{"t":"path","d":"M154 84 Q150 62 172 62 Q178 42 202 48 Q222 36 238 54 Q264 54 266 72 Q272 86 254 86 Z","fill":true},{"t":"path","d":"M182 70 Q194 62 206 70"}],"anchor":[210,66]},{"id":"rain","label":"Precipitation","say":"When the drops get heavy they fall as rain.","color":"#7ee0e0","box":[176,92,80,40],"shapes":[{"t":"line","x1":190,"y1":94,"x2":184,"y2":124,"dash":true},{"t":"line","x1":214,"y1":94,"x2":208,"y2":124,"dash":true},{"t":"line","x1":238,"y1":94,"x2":232,"y2":124,"dash":true}],"anchor":[214,108]},{"id":"runoff","label":"Runoff","say":"Rain runs down the land back to the sea.","color":"#c9a7ff","box":[240,140,140,82],"shapes":[{"t":"path","d":"M244 220 L300 148 L372 220"},{"t":"arrow","x1":326,"y1":190,"x2":272,"y2":216}],"anchor":[330,190]}]};
const LD_EXAMPLE_PHOTO = {"title":"How photosynthesis works","mode":"2d","layout":"a leaf in the middle on its stem; the sun top left; CO2 coming in from the left; water rising from the roots; O2 leaving top right; glucose bottom right","intro":"A leaf makes its own food from light, air and water.","summary":"Light, carbon dioxide and water make glucose and release oxygen in the chloroplast.","photo":"a real green leaf on a plant in bright sunlight, close up, showing its veins","parts":[{"id":"sun","label":"Sunlight","say":"Sunlight gives the leaf the energy it needs.","color":"#ffd29e","box":[30,30,126,78],"anchor":[54,54],"shapes":[{"t":"circle","cx":54,"cy":54,"r":18,"fill":true},{"t":"line","x1":54,"y1":28,"x2":54,"y2":20},{"t":"line","x1":28,"y1":54,"x2":20,"y2":54},{"t":"line","x1":36,"y1":36,"x2":30,"y2":30},{"t":"arrow","x1":76,"y1":66,"x2":152,"y2":104}]},{"id":"leaf","label":"Leaf","say":"The leaf is a thin green blade with veins that carry water and food.","color":"#8fe0b0","box":[136,70,200,170],"anchor":[214,170],"shapes":[{"t":"path","d":"M150 190 C170 120 250 70 330 80 C320 150 250 200 150 190 Z","fill":true},{"t":"path","d":"M150 190 Q240 140 330 80"},{"t":"line","x1":200,"y1":160,"x2":204,"y2":132},{"t":"line","x1":200,"y1":160,"x2":226,"y2":178},{"t":"line","x1":250,"y1":128,"x2":252,"y2":100},{"t":"line","x1":250,"y1":128,"x2":282,"y2":146},{"t":"line","x1":150,"y1":190,"x2":140,"y2":236}]},{"id":"chloro","label":"Chloroplast","say":"Inside the leaf cells, chloroplasts catch the light with green chlorophyll.","color":"#7ee0e0","box":[244,108,36,24],"anchor":[262,120],"shapes":[{"t":"ellipse","cx":262,"cy":120,"rx":16,"ry":9,"fill":true},{"t":"path","d":"M251 117 L273 117"},{"t":"path","d":"M251 123 L273 123"}]},{"id":"co2","label":"Carbon dioxide in","say":"Carbon dioxide from the air enters through tiny holes called stomata.","color":"#a3a3ad","box":[16,130,148,40],"anchor":[90,152],"shapes":[{"t":"text","x":20,"y":142,"text":"CO2"},{"t":"arrow","x1":20,"y1":152,"x2":160,"y2":152},{"t":"arrow","x1":20,"y1":164,"x2":154,"y2":164}]},{"id":"water","label":"Water from roots","say":"The roots take in water, and it travels up the stem to the leaf.","color":"#7fb0ff","box":[118,196,48,60],"anchor":[147,216],"shapes":[{"t":"path","d":"M140 236 L124 252"},{"t":"path","d":"M140 236 L156 252"},{"t":"path","d":"M140 236 L140 254"},{"t":"arrow","x1":147,"y1":234,"x2":147,"y2":198},{"t":"text","x":152,"y":230,"text":"H2O"}]},{"id":"o2","label":"Oxygen out","say":"Oxygen is made and leaves the leaf into the air.","color":"#c9a7ff","box":[296,20,92,80],"anchor":[360,34],"shapes":[{"t":"arrow","x1":300,"y1":96,"x2":352,"y2":44},{"t":"circle","cx":360,"cy":34,"r":6},{"t":"circle","cx":374,"cy":30,"r":6},{"t":"text","x":352,"y":58,"text":"O2"}]},{"id":"gluc","label":"Glucose","say":"Glucose, a sugar, is the food the plant makes and uses to grow.","color":"#ffb067","box":[268,126,100,104],"anchor":[330,193],"shapes":[{"t":"arrow","x1":270,"y1":128,"x2":318,"y2":182},{"t":"poly","pts":[[318,186],[330,180],[342,186],[342,200],[330,206],[318,200],[318,186]],"fill":true},{"t":"text","x":296,"y":226,"text":"C6H12O6"}]}]};
// soft and living things, and processes: a 3D model is made of simple solids and would look wrong, so these are drawn flat
const LIVE_SOFT_RE = /\b(heart|lungs?|brain|kidneys?|liver|stomach|intestines?|eyes?|ears?|skin|muscles?|bones?|skeleton|tooth|teeth|tongue|nerves?|neurons?|veins?|arter(y|ies)|blood|organs?|body|digestive|respiratory|circulatory|nervous system|cells?|bacteri\w*|virus\w*|dna|plants?|lea(f|ves)|flowers?|roots?|seeds?|trees?|animals?|insects?|fish|birds?|frogs?|dragons?|dinosaurs?|unicorns?|creatures?|monsters?|horses?|dogs?|cats?|butterfl\w*|puso|baga|utak|halaman|dahon|bulaklak|hayop|cycle|photosynthesis|respiration|digestion|mitosis|meiosis|evaporation|erosion|food (chain|web)|ecosystem)\b/i;
// (v279) opts.picture: the student sent a picture with the question, so she draws the very thing in it; opts.flatNote: 3D was asked for something soft or living
// (v314) what moves in a drawing: the app moves dots along each flow's path, beats a heart and turns a wheel
const LIVE_MOTION_2D = 'If something moves through it (blood, water, air, food, electricity, refrigerant, magma), also give "flows":[{"part": the id or ids of the parts it moves through, "d": the path it travels, "M ... C ..." with CAPITAL letters only, along its vessel, pipe or arrow and in the direction it moves, "color":"#hex", "to":"#hex" its colour at the end when it changes on the way (blood turns from blue to red in the lungs), "dots": 3 to 10}], in the order it travels: the app moves dots along each path. A part that pumps (a heart) gets "beat":true, lungs get "beat":"breathe", and a part that turns (a wheel, gear, fan, drum) gets "spin":true.';
const LIVE_MOTION_3D = 'If something moves through it (water, air, fuel, steam, electricity, blood), also give "flows":[{"part": the id or ids of the parts it moves through, "pts":[[x,y,z],...] 3 to 12 points along its real path, inside its pipes or case and in the direction it moves, "color":"#hex", "to":"#hex" its colour at the end when it changes (cold air turning into hot gas), "dots": 3 to 10}]: the app moves dots along each path. A part that pumps gets "beat":true.';
// (v319) the Anatomy way (github.com/wheresryan22/anatomy): the object is the explanation. Anything a student asks,
// even an idea, is built as a real, well-made machine whose working IS the answer, from many small parts that belong to it
const LIVE_ANATOMY = `The object is the explanation. If they asked about a real thing, build that thing. If they asked about an idea that is not a thing (a grammar rule, a cause in history, a maths rule, a law, an economics idea, a feeling, a word), invent a real, well made physical machine, tool or instrument whose working IS the idea, and build that: a rule that must match every time is a lock whose pins must all line up; supply and demand is a balance scale with weights on each pan; a sum is a counter with turning number wheels; sorting words is a machine with labelled chutes. Say in "intro" what the machine is and what each moving part stands for, and in each part's "say" what it means for the answer. Never boxes or slabs with labels on them.
Build it from many small, precise parts that belong to the machine, never a few plain blocks: a heavy base on feet, posts and rails, a carriage, springs, knobs, screws, a dial whose needle shows the result, the parts that hold the parts. Every part touches the part that holds it.`;
function liveDrawPrompt(want3d, opts = {}) {
  const seen = opts.reference ? `The picture is a reference picture of it from a free picture library (v305). Draw the real thing as it looks there: its true outline and proportions, the side it is seen from, and its parts, each where it really is. Leave out anything else in the picture, write every name in English, and still show every main part a textbook figure of the topic shows, even one the picture leaves out (the solar system has the Sun and the orbits).\n` : opts.picture ? `The student sent a picture with the question. Look at it first. If the thing they ask about is in it (a photo, a figure, a diagram, their own sketch), ${want3d ? 'build' : 'draw'} THAT one: its true outline and proportions, the side it is seen from, its real colours, and the parts you can see, each where it really is.\n` : '';
  const flatNote = opts.flatNote ? `They asked for 3D, but a 3D model here is built from simple solids and would look wrong for something soft, living or a process, so draw it flat, and say that in a few words at the start of "intro".\n` : '';
  const care = `Students learn from this: every fact, label, direction and count MUST be correct. Show every main part a textbook figure of it shows, each in its real place (a bicycle: frame, both wheels, saddle, handlebars, pedals and cranks, chain, chainring, rear gear, fork and brakes; arrows for rain point down and for evaporation point up). Leave out only a small detail you are not sure of.`;
  const tail = `Use the student's language (English, Filipino or Taglish). No dashes in the words. No emojis.`;
  // (v253) 3D: no worked example of one subject; she plans the real structure from what she knows, and the app checks the model against her plan
  if (want3d) return `You are Cassie, a careful tutor for students who explains by DRAWING, here by building a 3D model. Reply with ONLY one JSON object, "mode": "3d".
${care}
First think how the real object is built: its real parts, which part holds or contains which, how big each one is against the whole, and how they line up and connect. Then build the model to match that plan:
- every part touches or sits inside the part it connects to; nothing floats in the air
- parts that are inside a case are placed inside it, and the case is "shell": true so the student can open it
- real proportions: a part that is small in the real object is small here; a part inside another is smaller than it
- parts that turn get "spin": true; hot or glowing parts get "glow": true
- an animal, a tree, a flower, a fruit, a vegetable or an appliance comes from its 3D kit; something else soft or living (an organ, a cell) is built from its real rounded shapes: spheres, capsules and lathes, smooth, in its real colours; a process is built as the real things it happens in, with flows for what moves through them
${LIVE_MOTION_3D}
${seen}Make it look like the real thing, not like toy blocks: give every part its real colour and "finish" (what it is really made of: "metal" for steel or iron, "chrome", "aluminum", "gold", "copper", "plastic", "paint" for a painted body like a car or plane, "rubber", "wood", "glass", "water", "skin" for organs, flesh and living tissue, "fabric", "stone", "ceramic"; a single shape may carry its own "finish", like the glass of a window in a painted body), and its real profile: a lathe for anything turned or rounded (a nozzle, a bottle, a nose cone, a wheel), a plate for a flat cut shape, a pipe for a hose, wire or tube, a capsule for a rounded body. A plain cylinder or box only where the real part is one.
{"title","mode":"3d","axis":the model's main length "x"|"y"|"z","intro":one sentence,"summary":one sentence,"next":[2 short questions the student could ask next to go deeper, each about one of its parts],"photo":what a real photo of it shows,"parts":[{"id","label":1 to 3 words,"say":1 or 2 short sentences,"color":"#hex","inside":the id of the part it sits in, or null,"attached":[ids of the parts it touches],"size":how big it really is (its longest side) against the whole object, 0 to 1,"shell","spin","glow","shapes":[...]}]}
${LIVE_ANATOMY}
4 to 12 parts in building order, 2 to 8 shapes each. The whole model about 6 units long, centred on 0,0,0. Every shape has "pos":[x,y,z] and, when it has a length, "axis":"x"|"y"|"z".
Shapes: cylinder {r,r2,len,axis,pos,open,cut}, disc {r,thick,axis,pos}, cone {r,len,axis,pos,dir}, sphere {r,pos,cut}, box {size:[w,h,d],pos}, torus {r,tube,axis,pos}, blades {n,len,width,hub,axis,pos}, capsule {r,len,axis,pos}, pipe {pts:[[x,y,z],...],r} (a tube, hose or cable through 2 to 8 points), arrow {pts:[[x,y,z],...],r} (a flow or a push; its head is at the last point), lathe {profile:[[radius,along],...],axis,pos} (a profile turned round the axis), plate {outline:[[a,b],...],thick,axis,pos} (a flat shape cut from a sheet).
Nature comes ready built (the 3D nature kit), each a whole real-looking model, so never build a tree or a cloud from bare spheres: tree {kind:"round|oak|pine|bush|palm|blossom|fruit|autumn|bare",pos,h,only:"crown|branches|trunk|roots" (one part of the same tree, for a part of its own)}, flower {kind:"sunflower|daisy|tulip|rose|lily|lavender|blossom|hydrangea",pos,h}, leaf {kind:"oval|maple|heart",pos,h}, grass {kind:"grass|flowers",pos,w}, rock {kind:"stone|mossy",pos,w}, log {kind:"log|stump",pos,w}, mushroom {pos,h}, ground {kind:"grass|soil|sand|snow",pos,w} (a round patch; "soil" shows the soil below it, see-through, for roots), cloud {kind:"white|grey|rain|storm|snow",pos,w}, sun {pos,r}, moon {pos,r}, rainbow {pos,r}, snowflake {pos,r}, bolt {pos,h}, drops {pos,w}; "fill":"#hex" gives one its own colour.
Vehicles come ready built (the 3D vehicle kit), whole and the right way round from every side (front, back, both sides, top and bottom): vehicle {kind:"sedan|sports|hatchback|suv|pickup|van|taxi|police|classic|ambulance|bus|schoolbus|truck|dumptruck|firetruck|tractor|excavator|bulldozer|train|bicycle|motorcycle|scooter|airplane|helicopter|boat|ship|sailboat|rowboat|submarine|rocket|balloon|drone",pos,w,facing:"x|-x|z|-z"} (pos: the ground under its middle, y 0; w: its length; its front faces +x unless turned; its wheels, rotors and propellers spin). Build the vehicle with it as one part, then each working part as a part of its own in its real place inside or on it (the engine under the hood at the front, the battery pack flat under the floor, the fuel tank under the back seat, the drive shaft to the wheels), smaller than the vehicle, so the student can tap each and see where it is. Put "domain" in the JSON too: the school subject this drawing is about, in a word or two (biology, food, computing, physics, chemistry, astronomy, history, home appliances); a ready-made kit model is only used where its own subject fits, so a computer's mouse or the microwaves of the spectrum stay your own drawing. Home appliances come ready built too (the 3D appliance kit), real size and real looking, their working parts moving (a washer's drum turns, a fan's blades spin, a microwave's turntable turns, a coffee maker drips): appliance {kind:"fridge|washer|microwave|blender|toaster|coffeemaker|vacuum|aircon|fan|ricecooker",pos,h,facing:"z|-z|x|-x",pose:"open"} (pos: the floor under its middle, y 0; h: its height; its front faces +z unless turned; pose "open" opens its doors or lid to show inside). Build the appliance with it as one part, then each working part as a part of its own in its real place (the compressor at the bottom back of a fridge, the magnetron behind a microwave's control panel, the motor in a blender's base), so the student can tap each. Biology comes ready built too (the 3D biology kit): {"t":"bio","kind":"brain|dna|nephron|cell","piece":"brain: frontal, parietal, temporal, occipital, cerebellum or stem; nephron: glomerulus, capsule, pct, loop, dct, duct or tissue; leave it out for the whole","stage":"for a cell: interphase, prophase, metaphase, anaphase, telophase, cytokinesis, prophase1, metaphase1, anaphase1, telophase1, prophase2, metaphase2, anaphase2, gametes","pos":[x,y,z],"w"} (pos: where it stands; w: its size). Give each brain lobe or nephron piece its own part with the same pos, so each can be tapped and pulled apart. Fruits, vegetables and dishes come ready built too (the 3D food kit), real looking, at their real size, each one whole or cut open to show inside (an apple's core and seeds, an orange's segments, a kiwi's ring of seeds, a peach's pit), hot food steaming: food {kind:"the food in plain words: apple, mango, kiwi, watermelon, carrot, broccoli, corn, rice, pancakes, burger, fried egg, milk, any common fruit, vegetable or dish",pos,w,view:"whole|cut|both",facing} (pos: the table under its middle, y 0; w: its width; "cut": cut in half, the cut face up; "both": the whole one beside a cut half). Build each food as one part, then what you explain about it (its seeds, its skin, its pit) as parts of their own in their real places. Animals come ready built too (the 3D animal kit), lifelike and moving on their own (legs walk, tails swish, wings flap, fins sweep): animal {kind:"the animal in plain words: lion, polar bear, eagle, shark, clownfish, T. rex, frog, butterfly, any common animal",pos,w,facing:"x|-x|z|-z",pose:"fly"} (pos: the ground under it, y 0; a fish, a bat or a flying bird: its middle, up in the water or sky; w: its length; pose "fly" only for a bird in the air). Build the animal with it as one part, then what you explain about it (its heart, its gills, its wings) as parts of their own in their real places, and put each animal in its real home (a fish in the water, an eagle in the sky, a camel on the sand).
Put everything where it really is: the ground is y 0 and the pos of a tree, flower, grass, rock, log or mushroom is the point on the ground under it (y 0), so it stands on the ground; roots and soil go below y 0; clouds, the sun, the moon and a rainbow float high above (y 3 to 6), the sun behind and to one side. Big things at the back, small things in front, nothing inside anything else unless it really is. A scene (a garden, a forest, a farm, the weather) starts with a ground part, and every living thing in it stands on that ground.
${tail}`;
  return `You are Cassie, a careful tutor for students who explains by DRAWING on a whiteboard. Reply with ONLY one JSON object.
${care}
"mode": "2d" (a flat pen drawing). Picture: 400 wide, 260 tall, absolute coordinates, x 10 to 390, y 20 to 250.
Plan: "layout" says how it is arranged; every part has "box":[x,y,w,h] where it sits and "anchor":[x,y], a point ON its main shape (the sun's disc, the leaf's blade); its name's line ends there. Strokes stay inside the box. Spread parts over the picture and leave clear space for the names.
Draw REAL outlines: a leaf with a pointed tip, a midrib and side veins; a cell with its real organelle shapes; an engine with its real profile. Never a plain circle or box for a real object. 3 to 8 parts in drawing order, 2 to 24 strokes each, each part's strokes in pen order.
${seen}${flatNote}${opts.process ? opts.process + '\n' : ''}Draw it the way a good textbook figure of the real thing looks, in its real colours, and never as a cartoon symbol (no valentine heart for a real heart, no lightning zigzag for electricity). The main object is drawn large, about half the picture, with long curved paths (C and Q curves) for its true outline, and each of its inner parts is a part of its own, in its own colour, lightly filled ("fill":true) so the student can tell the parts apart. Aim for 5 to 8 parts and 30 or more strokes in the whole drawing. Arrows show what moves and which way.
${LIVE_MOTION_2D}
{"title","mode","layout","intro":one sentence,"summary":one sentence,"next":[2 short questions the student could ask next to go deeper, each about one of its parts],"photo":what a real photo of it shows,"parts":[{"id","label":1 to 3 words,"say":1 or 2 short sentences,"color":"#hex","box","anchor","shapes":[...]}]}
2d shapes: {"t":"line","x1","y1","x2","y2"}, {"t":"arrow",...same} for movement, {"t":"path","d":"M L Q C Z, CAPITAL letters only"}, {"t":"poly","pts":[[x,y],...]}, {"t":"rect","x","y","w2","h"}, {"t":"circle","cx","cy","r"}, {"t":"ellipse","cx","cy","rx","ry"}, {"t":"text","x","y","text"} for values only ("H2O"); "fill":true, "dash":true. Never write a part's name as text: the app does.
Nature comes ready drawn (the nature kit): for a tree, a flower, a leaf, a cloud, the sun, the moon, rain, snow, lightning, a rainbow, grass, a rock, a log or a mushroom, use ONE kit shape instead of drawing it stroke by stroke. It is drawn finished, in its real colours, soft and shaded: {"t":"tree","kind":"round|oak|pine|bush|palm|blossom|fruit|autumn","x","y","h"} (x,y: where it stands on the ground), {"t":"flower","kind":"sunflower|daisy|tulip|rose|lily|lavender|blossom|hydrangea","x","y","h"}, {"t":"leaf","kind":"oval|maple|oak|ginkgo|fern|heart","x","y","h","rot":degrees} (x,y: its stalk; it points up unless turned), {"t":"cloud","kind":"white|grey|rain|storm|snow","x","y","w"} (x,y: its middle), {"t":"sun","x","y","r"}, {"t":"moon","x","y","r"}, {"t":"rainbow","x","y","r"}, {"t":"snowflake","x","y","r"}, {"t":"bolt","x","y","h"} (lightning in the weather), {"t":"drops","x","y","w"} (falling rain), {"t":"grass","kind":"grass|flowers","x","y","w"}, {"t":"rock","kind":"stone|mossy","x","y","w"}, {"t":"log","kind":"log|stump","x","y","w"}, {"t":"mushroom","x","y","h"}; "fill":"#hex" gives one its own colour.
Vehicles come ready drawn too (the vehicle kit): {"t":"vehicle","kind":"sedan|sports|hatchback|suv|pickup|van|taxi|police|classic|ambulance|bus|schoolbus|truck|dumptruck|firetruck|tractor|excavator|bulldozer|train|bicycle|motorcycle|scooter|airplane|helicopter|boat|ship|sailboat|rowboat|submarine|rocket|balloon|drone","x","y","w","view":"side|front|back|top","facing":"right|left"} (x: its middle; y: the ground under its wheels, or the water line for a boat; w: its length, or its width from the front or back; a rocket's or balloon's w is its height or width). Draw the vehicle with it, then its working parts as parts of their own over it in their real places (the engine under the hood, the battery under the floor, the chain to the back wheel), each with a short path or arrow showing what it does. Put "domain" in the JSON too: the school subject this drawing is about, in a word or two (biology, food, computing, physics, chemistry, astronomy, history, home appliances); a ready-made kit model is only used where its own subject fits, so a computer's mouse or the microwaves of the spectrum stay your own drawing. Home appliances come ready drawn too (the appliance kit), their working parts moving: {"t":"appliance","kind":"fridge|washer|microwave|blender|toaster|coffeemaker|vacuum|aircon|fan|ricecooker","x","y","h","view":"front|side|open","facing":"right|left"} (x: its middle; y: the floor under it; h: its height; "open" shows inside: a fridge's shelves, a washer's drum, a microwave's cavity, a toaster's hot wires from above). Draw the appliance with it, then its working parts as parts of their own over it in their real places, each with a short path or arrow showing what it does. Biology comes ready drawn too (the biology kit): {"t":"bio","kind":"brain|nephron|dna|cell|lungs","piece":"one part alone (brain: frontal, parietal, temporal, occipital, cerebellum, stem; nephron: arterioles, glomerulus, capsule, pct, loop, dct, duct, vessels; lungs: trachea, bronchi, rightlung, leftlung, heart, diaphragm) or leave it out for the whole","stage":"for a cell: interphase, prophase, metaphase, anaphase, telophase, cytokinesis, prophase1, metaphase1, anaphase1, telophase1, prophase2, metaphase2, anaphase2, gametes","x","y","w"} (x: its middle; y: its bottom; w: its width). Use it for the brain and its lobes, a nephron, DNA, the lungs, and each stage of mitosis or meiosis (one cell per stage, in a row with arrows). Fruits, vegetables and dishes come ready drawn too (the food kit), real looking, whole or cut open: {"t":"food","kind":"the food in plain words: apple, mango, kiwi, watermelon, carrot, broccoli, corn, rice, pancakes, burger, fried egg, milk, any common fruit, vegetable or dish","x","y","w","view":"whole|cut|both"} (x: its middle; y: the table under it; w: its width; "cut" shows it cut through the middle, "both" the whole one beside a cut half). Draw the food with it, then what you explain about it as parts of their own over it in their real places (the seeds inside the cut half, the skin round the edge). Animals come ready drawn too (the animal kit), lifelike and moving on their own: {"t":"animal","kind":"the animal in plain words: lion, polar bear, eagle, shark, clownfish, T. rex, frog, butterfly, any common animal","x","y","w","facing":"right|left","pose":"fly","still":true} (x: its middle; y: the ground under its feet, or its middle for a fish, a bat or a flying bird; w: its length; pose "fly" for a bird in the air; still only when it must not move). Draw the animal with it, then what you explain about it as parts of their own over it, and each animal in its real home (water, sky, sand, grass). A kit shape is a whole drawing of that thing: a garden, a forest, the weather, photosynthesis or the water cycle is made of them, with arrows and the parts' own paths (roots, veins, a pistil) added around them.
Be creative, the way a children's book illustrator is, while every fact stays right: set the subject in its real place (a tree on a hill under the sky, a fish in water with weeds, a volcano by the sea), give the picture depth (the ground across the bottom, bigger things in front, smaller and lighter far away), vary the kit's kinds and sizes (three trees of different kinds, never three the same), and add one or two small living details that belong there and teach something (a bee at a flower, a bird on a branch, a cloud with rain over the land). Colours are rich and real; nothing is a grey placeholder.
Three good drawings (this level of care, not these subjects):
${JSON.stringify(LD_EXAMPLE_PHOTO)}
${JSON.stringify(LD_EXAMPLE_HOUSE)}
${JSON.stringify(LD_EXAMPLE_WATER)}
${tail}`;
}
// one drawing call: Cassie's best brain (Claude on her server) when it is there; otherwise the usual one, marked simpler
// (v311) drawings go to her best brain (Claude), then Gemini, then Groq (the server picks); draw: 1 is the drawing, 2 her own
// redo of it, which never uses the student's daily share. "A simpler drawing" only when Groq drew it.
const liveSimple = () => !!serverSource && !/^(claude|gemini)$/.test(serverSource);
async function liveDrawCall(messages, q, image) {
  if (image && image.base64) {
    // (v279) a picture came with the question: her best brain looks at it with the drawing form; else whichever brain reads pictures
    const url = `data:${image.mimeType || 'image/jpeg'};base64,${image.base64}`;
    const seen = messages.map((m, i) => (i === messages.findIndex((x) => x.role === 'user') ? { role: 'user', content: [{ type: 'text', text: String(m.content) }, { type: 'image_url', image_url: { url } }] } : m));
    if (SERVER && serverClaude) { try { const t = await serverChat(seen, { brain: 'claude', maxTokens: 8000, q, draw: q ? 1 : 2, wait: q ? 50000 : 35000 }); if (t) return { text: t, simple: liveSimple() }; } catch (e) { /* the usual picture reader below */ } }
    return { text: await askCassie([{ role: 'user', content: messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n\n') }], image, {}), simple: true };
  }
  // (v280) her server answers with a backup brain once the day's share of her best one is used: that drawing is marked simpler
  // (v331) the order, after her kits: Claude, then Gemini, then the rest. Her server asks Claude, then Gemini; when it had to
  // answer with another AI, the student's own Gemini key (when there is one) is asked before that answer is used
  let backup = null;
  if (SERVER && serverClaude) { try { const t = await serverChat(messages, { brain: 'claude', maxTokens: 8000, q, draw: q ? 1 : 2, wait: q ? 50000 : 35000 }); if (t) { if (!liveSimple() || !state.geminiKey) return { text: t, simple: liveSimple() }; backup = t; } } catch (e) { /* Gemini below */ } }
  if (state.geminiKey) { try { const t = await geminiFromChat(messages, { maxTokens: 8000 }); if (t) return { text: t, simple: false }; } catch (e) { /* the rest below */ } }
  if (backup) return { text: backup, simple: true };
  if (state.groqKey || SERVER) { try { const t = await groqChat(messages, { model: state.groqModel, maxTokens: 8000, rotate: true, q }); if (t) return { text: t, simple: true }; } catch (e) { if (!state.geminiKey) throw e; } }
  return { text: await askCassie([{ role: 'user', content: messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n\n') }], null, {}), simple: true };
}
// Cassie looks at a picture of her own drawing (never counted as a question)
async function liveDrawLook(text, png) {
  const image = { mimeType: 'image/png', base64: String(png).split(',')[1] || '' };
  const sys = 'You check drawings made for students. Be strict and specific. Reply with ONLY one JSON object.';
  try {
    if (SERVER && serverClaude) return await serverChat([{ role: 'system', content: sys }, { role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: png } }] }], { brain: 'claude', maxTokens: 900, draw: 2 });
    if (state.geminiKey) return await askGeminiVision([{ role: 'user', content: sys + '\n\n' + text }], image, {});
    if (SERVER) return await serverChat([{ role: 'system', content: sys }, { role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: png } }] }], { model: 'vision', maxTokens: 900 });
    if (state.groqKey) return await askGroqVision([{ role: 'user', content: text }], [image], { system: sys, maxTokens: 900 });
  } catch (e) { /* no check this time */ }
  return '';
}
const ldJson = (t) => { const s = String(t || ''), a = s.indexOf('{'), b = s.lastIndexOf('}'); if (a < 0 || b <= a) return null; try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; } };
// the look's question: every numbered name, one by one; every shape; and the facts
function liveDrawLookAsk(question, spec, photo = false) {
  return `${photo ? 'This picture has two halves: A (left) is the student\'s own photo, B (right) is the drawing made from it. Check B, and compare it with A: list every thing in A that B leaves out, puts in the wrong place, draws at the wrong size or in the wrong colour.\n' : ''}This picture${photo ? ' B' : ''} is a ${spec.mode === '3d' ? '3D model' : 'drawing'} for a student, meant to show: "${question}" (titled "${spec.title}").
Its numbered names are: ${spec.parts.map((p, i) => `${i + 1} = ${p.label}`).join('; ')}.
For EACH number, check that its line points at that very thing in the picture (not something else). For each part, check that its shape looks like the real thing, as in a textbook figure: a part drawn as a symbol or icon (a valentine heart for a real heart, a star, a lightning bolt) is NOT ok. Check every fact, arrow direction and count (blood is never blue: say oxygen poor blood). List every main part a good textbook figure of it shows that this picture leaves out (for a bicycle: the saddle, handlebars, pedals, cranks, chainring, rear gear, fork and brakes).
Reply {${photo ? '"photo":["each difference from photo A: what, and where it should be"],' : ''}"missing":["each main part it leaves out"],"labels":[{"n":1,"ok":true or false,"points_at":"what number 1 really points at"}],"shapes":[{"n":1,"ok":true or false,"why":"what is wrong with its shape"}],"facts":[{"ok":false,"fix":"a wrong fact and the right one"}]} with an entry for every number.`;
}
function liveDrawFixes(verdict, spec) {
  if (!verdict || typeof verdict !== 'object') return [];
  const name = (n) => (spec.parts[n - 1] || {}).label || `part ${n}`, out = [];
  for (const l of Array.isArray(verdict.labels) ? verdict.labels : []) if (l && l.ok === false) out.push(`number ${l.n} ("${name(l.n)}") points at ${String(l.points_at || 'the wrong thing').slice(0, 80)}; move its anchor onto the ${name(l.n)} itself`);
  for (const sh of Array.isArray(verdict.shapes) ? verdict.shapes : []) if (sh && sh.ok === false) out.push(`number ${sh.n} ("${name(sh.n)}") does not look like a real ${name(sh.n)}: ${String(sh.why || 'draw its real outline').slice(0, 120)}`);
  for (const f of Array.isArray(verdict.facts) ? verdict.facts : []) if (f && f.ok === false && f.fix) out.push(`fact: ${String(f.fix).slice(0, 160)}`);
  if (verdict.ok === false && Array.isArray(verdict.wrong)) verdict.wrong.forEach((w) => out.push(String(w).slice(0, 160)));
  const gone = (Array.isArray(verdict.missing) ? verdict.missing : []).map((x) => String(x).slice(0, 40)).filter(Boolean).slice(0, 8);
  if (gone.length) out.unshift(`it leaves out parts the real thing has: ${gone.join(', ')}; draw each one in its real place and name it`);
  const diff = (Array.isArray(verdict.photo) ? verdict.photo : []).map((x) => String(x).slice(0, 140)).filter(Boolean).slice(0, 6); // (v363)
  if (diff.length) out.unshift(`compared with the student's photo: ${diff.join('; ')}; read the right places off the grid on the photo`);
  return out.slice(0, 10);
}
// the first drawing: as soon as one passes the app's own checks (re-asked once with what is wrong); shown at once
async function liveDrawFirst(question, want3d, image = null, opts = {}) {
  const m = await liveDrawLoad();
  const proc = !!(m.isProcess && m.isProcess(question)); // (v311: steps in order, drawn as a flow)
  const soft = false; // (v315: asked for in 3D, it is built in 3D, a heart, a leaf or a cycle too; before, those were drawn flat)
  // (v305) no picture from the student: a free reference picture of the real thing to draw from, when one helps (a few seconds at most)
  let ref = null;
  if (!image && navigator.onLine !== false) {
    const found = await m.findReference(question).catch(() => null);
    if (found) { image = { mimeType: found.mimeType, base64: found.base64 }; ref = found.ref; }
  }
  // (v363) the student's own photo is kept to compare against; the one sent to draw from has the drawing's grid on it
  const photo = image && !ref ? image : null;
  let gridded = false;
  if (image && m.gridPicture) { const g = await m.gridPicture(image).catch(() => null); if (g) { image = g; gridded = true; } }
  const messages = [{ role: 'system', content: liveDrawPrompt(want3d, { picture: !!image, reference: !!ref, flatNote: soft, process: [proc && !want3d ? m.PROCESS_NOTE : '', gridded ? m.GRID_NOTE : '', m.vehicleGuide ? m.vehicleGuide(question) : '', m.animalGuide ? m.animalGuide(question) : '', m.applianceGuide ? m.applianceGuide(question) : '', m.foodGuide ? m.foodGuide(question) : '', m.bioGuide ? m.bioGuide(question) : ''].filter(Boolean).join('\n') }) }, { role: 'user', content: question }];
  const t0 = Date.now();
  let { text, simple } = await liveDrawCall(messages, !opts.free, image); // (the drawing is the one question it counts as; the other view of it is not another question)
  let spec = m.kitSwap ? m.kitSwap(m.clean(text), question) : m.clean(text); // (v331: a part that is one thing the kit knows is drawn with the kit)
  const issues = (sp) => (!sp ? ['the reply was not one valid JSON object in the schema'] : [...(!want3d && sp.mode === '3d' ? ['it must be a flat 2d pen drawing, mode "2d"'] : []), ...m.check(sp, question)]);
  let wrong = issues(spec);
  // (v312) her redo only when the first answer came fast: a drawing she has is shown, never held for minutes
  if (wrong.length && (!spec || Date.now() - t0 < 30000)) {
    const smaller = !spec && want3d ? '\nKeep it smaller so all of it fits in one reply: at most 6 parts and 5 shapes each, short "say" sentences, and nothing outside the JSON object.' : '';
    const again = await liveDrawCall([...messages, { role: 'assistant', content: String(text).slice(0, 12000) }, { role: 'user', content: `Your drawing has these problems:\n- ${wrong.join('\n- ')}\nSend the whole corrected JSON object again.${smaller}` }], false, image);
    const s2 = m.kitSwap ? m.kitSwap(m.clean(again.text), question) : m.clean(again.text);
    if (s2 && issues(s2).length <= wrong.length) { spec = s2; text = again.text; simple = simple || again.simple; }
  }
  if (spec && !want3d && spec.mode === '3d') spec.mode = '2d';
  if (spec) { spec.simple = simple; spec.q = question.slice(0, 300); if (ref) spec.ref = ref; }
  return { text, spec, messages, issues, image, photo };
}
// the look, while she draws: a picture of the drawing, every number checked; one redraw when something is wrong
async function liveDrawVerify(question, first) {
  const m = await liveDrawLoad();
  const png = await m.snapshot(first.spec);
  if (!png) return null;
  // (v363) drawn from the student's photo: the photo and the drawing side by side, every difference listed
  const both = first.photo && m.sideBySide ? await m.sideBySide(first.photo, png).catch(() => null) : null;
  const fixes = liveDrawFixes(ldJson(await liveDrawLook(liveDrawLookAsk(question, first.spec, !!both), both || png)), first.spec);
  if (!fixes.length) return null;
  const fix = await liveDrawCall([...first.messages, { role: 'assistant', content: JSON.stringify(first.spec) }, { role: 'user', content: `I looked at a picture of your drawing. What is wrong:\n- ${fixes.join('\n- ')}\nRedraw it: send the whole corrected JSON object.` }], false, first.image).catch(() => null);
  const s3 = fix && (m.kitSwap ? m.kitSwap(m.clean(fix.text), question) : m.clean(fix.text));
  if (!s3 || first.issues(s3).length) return null;
  if (s3.mode === '3d' && first.spec.mode === '2d') s3.mode = '2d';
  s3.simple = first.spec.simple || fix.simple; s3.q = first.spec.q; if (first.spec.ref) s3.ref = first.spec.ref;
  return s3;
}
let liveDrawLib = null;
// (v355) a load that failed once (the phone waking the app, a moment without signal) is tried again, never kept: a kept
// failed load used to make every drawing after it say "could not load" until the app was closed
const liveDrawLoad = () => (liveDrawLib || (liveDrawLib = import('./livedraw.js?v=366').catch(() => new Promise((ok) => setTimeout(ok, 800)).then(() => import('./livedraw.js?v=366'))).catch((e) => { liveDrawLib = null; throw e; })));
// (v310) Cassie's drawing book: a checked drawing of a common subject (a bicycle, the heart, the solar system...) shows
// at once, right every time, with no AI and no question used (offline too). Anything else is drawn by the AI.
let liveBookLib = null;
const liveBookLoad = () => (liveBookLib || (liveBookLib = import('./drawbook.js?v=366').then((bk) => { liveBookNow = bk; return bk; }).catch(() => null)));
// (v332) a typo never hides a drawing: "shoe me how the heart works", "drw the water cycle" are read as meant (drawbook.js
// fixTypos, which knows the asking words, the book's subjects and the kits' names); loaded once she is idle
let liveBookNow = null;
const liveTypoFix = (t) => (liveBookNow && liveBookNow.fixTypos ? liveBookNow.fixTypos(t) : t);
setTimeout(() => Promise.all([liveBookLoad(), liveDrawLoad()]).then(([bk, m]) => { if (bk && bk.knowWords && m && m.kitNames) bk.knowWords(m.kitNames()); }).catch(() => {}), 4000);
// (v316) the drawing book, grown by the team: AI drawings that passed every check go to Cassie's server with
// only their subject's few words; the owner approves the good ones on the dashboard, and the app keeps a copy of
// every approved drawing, so they show at once (offline too) like the hand-checked ones
const TEAM_BOOK_KEY = 'cassie.teamDrawings';
function teamDrawings() { try { const o = JSON.parse(localStorage.getItem(TEAM_BOOK_KEY) || 'null'); return o && Array.isArray(o.list) ? o.list : []; } catch (e) { return []; } }
async function teamDrawingsRefresh(force) {
  if (!SERVER || navigator.onLine === false) return;
  let at = 0; try { at = (JSON.parse(localStorage.getItem(TEAM_BOOK_KEY) || 'null') || {}).at || 0; } catch (e) { /* none */ }
  if (!force && Date.now() - at < 6 * 3600e3) return;
  try {
    const r = await fetch(SERVER + '/drawings', { signal: waitAtMost(8000) });
    if (!r.ok) return;
    const j = await r.json(), list = Array.isArray(j.list) ? j.list.filter((x) => x && typeof x.subject === 'string' && x.spec && typeof x.spec === 'object') : [];
    for (let n = Math.min(list.length, 120); n >= 0; n = Math.floor(n / 2)) { // (as many as the phone's storage takes, the newest first)
      try { localStorage.setItem(TEAM_BOOK_KEY, JSON.stringify({ at: Date.now(), list: list.slice(0, n) })); break; } catch (e) { if (!n) break; }
    }
  } catch (e) { /* the copy it has stays */ }
}
setTimeout(() => teamDrawingsRefresh(), 4000);
// an AI drawing that passed every check: sent for the owner to look at (its subject's few words and the drawing,
// never the student's own words, name or account); once per subject on this device, and never for a photo
async function liveDrawSuggest(question, spec, first) {
  if (!SERVER || !spec || !first || first.book || first.photo || navigator.onLine === false) return; // (photo: the student's own picture; a reference picture is fine)
  const an = state.analytics, p = state.profile || {};
  if ((an && an.usage === false) || !p.age || p.age < 13 || counselorMode) return; // (as for usage counts: not for under-13s, or when the age is not known)
  const q = String(question || '');
  if (/\s[A-Z][a-z]/.test(q.replace(/^\s*\S+/, ''))) return; // (a capitalised word past the first could be someone's name: not sent)
  const [m, bk] = await Promise.all([liveDrawLoad(), liveBookLoad()]);
  if (!bk || !bk.subjectOf) return;
  const subject = bk.subjectOf(q);
  if (!subject || subject.split(' ').length > 4 || /\d/.test(subject) || bk.fromBook(q, spec.mode === '3d') || bk.fromVerified(q, spec.mode === '3d', teamDrawings()) || (bk.fromKit && bk.fromKit(q, spec.mode === '3d', m))) return;
  const sp = m.clean(spec); if (!sp || (sp.mode === '3d' ? m.check3d(sp) : m.check(sp, q)).length) return;
  let sent = []; try { sent = JSON.parse(localStorage.getItem('cassie.suggested') || '[]'); } catch (e) { sent = []; }
  const key = subject + '|' + sp.mode; if (sent.includes(key)) return;
  const { q: _q, simple, ref, book, fresh, focus, cut, ...keep } = sp; // (never the student's own question)
  let png = null; try { png = await m.snapshot(keep); } catch (e) { png = null; }
  try {
    const r = await fetch(SERVER + '/drawings/suggest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uid: installId(), subject, mode: sp.mode, spec: keep, png: png && png.length <= 290000 ? png : '' }), signal: waitAtMost(15000) });
    if (r.ok) { sent.push(key); try { localStorage.setItem('cassie.suggested', JSON.stringify(sent.slice(-200))); } catch (e) { /* full */ } }
  } catch (e) { /* tried again next time it is drawn */ }
}
async function liveDrawLoose(subject, want3d) { // (v333) the book's or a kit's drawing of a subject the question names, even with more asked
  if (window.CASSIE_NO_BOOK) return null;
  const bk = await liveBookLoad(), m = await liveDrawLoad();
  const raw = bk && (bk.fromBookOrKit ? bk.fromBookOrKit(subject, want3d, m, true) : (bk.fromBook && bk.fromBook(subject, want3d, true)) || (bk.fromKit && bk.fromKit(subject, want3d, m, true)));
  const spec = raw && m.clean(raw);
  if (!spec) return null;
  spec.q = String(subject).slice(0, 300); spec.book = raw.book;
  return { text: JSON.stringify(raw), spec, book: true };
}
async function liveDrawBook(subject, want3d) {
  if (window.CASSIE_NO_BOOK) return null; // (tests of the AI's own drawing turn the book off)
  const bk = await liveBookLoad(), m = await liveDrawLoad();
  const raw = bk && (bk.isOnly && bk.isOnly(subject) ? bk.fromBookOrKit(subject, want3d, m) : bk.fromBook(subject, want3d) || (bk.fromVerified && bk.fromVerified(subject, want3d, teamDrawings())) || (bk.fromKit && bk.fromKit(subject, want3d, m))); // (v316: and the drawings the team approved; v330: and one animal, appliance, food or vehicle, from the kits; v336: "only ...": the kit's whole object first)
  const spec = raw && m.clean(raw);
  if (!spec) return null;
  spec.q = String(subject).slice(0, 300); spec.book = raw.book;
  return { text: JSON.stringify(raw), spec, messages: [{ role: 'system', content: liveDrawPrompt(spec.mode === '3d') }, { role: 'user', content: String(subject) }], issues: () => [], image: null, book: true };
}
// a real photo needs Gemini pictures (Cassie's server or the student's key); the free service draws toys and models
const realPhotoOk = () => !!((SERVER && serverPictures) || (state.geminiKey && !geminiImageOff));
// a drawing inside a chat bubble (a new one draws itself; one from history shows finished)
let liveDrawFresh = false;
function liveDrawInto(container, body) {
  const box = document.createElement('div'); box.className = 'ld ld-loading';
  box.innerHTML = '<p class="ld-say">Cassie is getting her pencils…</p>';
  container.appendChild(box);
  const animate = liveDrawFresh; liveDrawFresh = false;
  liveDrawLoad().then((m) => m.render(box, body, {
    animate,
    simpleNote: 'A simpler drawing: Cassie’s best drawing brain wasn’t free for this one (busy, or today’s share is used up).',
    onAsk: (p, spec) => { promptInput.value = `Tell me more about the ${p.label} in ${spec.title}`; promptInput.dispatchEvent(new Event('input')); promptInput.focus(); },
    onChange: (spec) => liveShowAsk(spec.q || spec.title),
    onNext: animate && !isOffline() ? (q) => handleSend(q, /\b(show|draw|illustrate|3d|ipakita|iguhit)\b/i.test(q) ? {} : { noDraw: true }) : null, // (v347: not offline, where it could only wait) (v307: "Ask next" under a drawing just made)
    // (v314) a machine or a thing: see it both ways, flat and in 3D (something soft or living, or a process, stays flat)
    onExplore: (sys) => openExplore('body', null, sys), // (v348: from a body system drawing to the whole 3D body, that system on)
    flat: async (spec) => { const r = await liveDrawBook(spec.q || spec.title, false); return r ? JSON.parse(r.text) : null; }, // (v347: 3D not loadable offline: the same thing flat)
    canOther: (spec) => spec.mode !== '3d', // (v315: a flat drawing can be built in 3D; a 3D model has no "See it flat")
    onOther: (spec) => liveDrawReply(spec.mode === '3d' ? 'Show it flat' : 'Show it in 3D', spec.mode !== '3d', null, { subject: spec.q || spec.title, other: true }),
  })).then((ok) => { box.classList.remove('ld-loading'); if (!ok) box.innerHTML = '<p class="ld-say">This drawing could not be shown.</p>'; liveDrawListen(box); scrollToBottom(); setTimeout(keepMascotClear, 300); })
    .catch((e) => {
      // (v355) say what really happened, and offer to try again right here (no reopening the chat)
      box.classList.remove('ld-loading');
      const off = isOffline();
      box.innerHTML = `<p class="ld-say">${off ? 'This drawing needs the internet the first time. Connect, then tap Try again.' : 'This drawing didn’t open this time.'}</p><button type="button" class="btn btn-sm ld-retry">Try again</button>`;
      box.querySelector('.ld-retry').addEventListener('click', () => { const host = box.parentNode; box.remove(); liveDrawFresh = true; liveDrawInto(host, body); });
      try { console.warn('Cassie drawing failed', e); } catch (x) { /* */ }
    });
}
// (v253) Listen sits in the drawing's own row of small actions, not on a row of its own
// (v315) a drawing's row is only what it does (Pause, Next step, Pull apart, Draw again...): no Listen under a drawing
function liveDrawListen(box) {
  const bubble = box.closest('.bubble');
  const drop = () => { const b = bubble && bubble.querySelector('.listen-btn'); if (!b) return false; const row = b.closest('.listen-row'); b.remove(); if (row && !row.children.length) row.remove(); return true; };
  if (!drop()) setTimeout(drop, 400);
}
// "How should I show it?": four small choices; the choice is kept for the rest of this chat
const SHOW_ICON = { draw: '<path d="M4 20l4-1 11-11-3-3L5 16z"/>', '3d': '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>', photo: '<path d="M4 7.5h3l1.6-2.5h6.8L17 7.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>', explain: '<path d="M4 5h16v11H9l-5 4z"/>' };
// (v253) the question pops up over the ask box, like a decision card: each way with a line on what it gives;
// the student's words stay in the ask box until they pick (Close or Escape keeps them there to edit)
const SHOW_WAYS = [['draw', 'Draw it', 'Cassie draws it line by line, with every part named'], ['3d', '3D model', 'A model you can turn, open and pull apart'], ['photo', 'Real photo', 'A real photo, with Cassie\u2019s labels on it'], ['explain', 'Just explain', 'An answer in words']];
function liveShowClose(keep) {
  const pop = document.querySelector('.ld-pop'); if (!pop) return;
  pop.remove(); document.removeEventListener('keydown', liveShowKey, true);
  if (keep) promptInput.focus({ preventScroll: true });
}
function liveShowKey(e) { if (e.key === 'Escape') { e.preventDefault(); liveShowClose(true); } }
function liveShowAsk(text) {
  const want3d = LIVE_3D_RE.test(text);
  if (want3d) return liveDrawReply(text, true);
  liveShowClose(false);
  liveDrawLoad().catch(() => {}); // (the drawing kit loads while the student picks)
  promptInput.value = text; autoGrow();
  const pop = document.createElement('div'); pop.className = 'ld-pop'; pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-labelledby', 'ld-pop-q');
  pop.innerHTML = '<div class="ld-pop-head"><p class="ld-pop-q" id="ld-pop-q">How should I show it?</p><button type="button" class="ld-pop-x" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="ld-ask" role="group" aria-labelledby="ld-pop-q"></div><p class="ld-pop-foot">Tip: say \u201cin 3D\u201d to go straight to a model.</p>';
  const row = pop.querySelector('.ld-ask');
  const lastWay = state.lastShowAs; // (v253: asked every time; the way she showed it last time is first, marked)
  SHOW_WAYS.forEach(([k, t, d]) => { // (v311: always in the same order; the last way is marked, not moved first)
    const btn = document.createElement('button'); btn.type = 'button'; btn.dataset.show = k;
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SHOW_ICON[k]}</svg><span class="ld-pop-t"></span><span class="ld-pop-d"></span>`;
    const name = document.createElement('span'); name.className = 'ld-pop-name'; name.textContent = t; btn.querySelector('.ld-pop-t').append(name);
    btn.querySelector('.ld-pop-d').textContent = d;
    if (k === lastWay) { const tag = document.createElement('span'); tag.className = 'ld-pop-last'; tag.textContent = 'Last used'; btn.querySelector('.ld-pop-t').append(tag); }
    btn.addEventListener('click', () => { state.lastShowAs = k; save(); liveShowClose(false); liveShowGo(text, k); });
    row.appendChild(btn);
  });
  pop.querySelector('.ld-pop-x').addEventListener('click', () => liveShowClose(true));
  const comp = document.getElementById('composer');
  comp.parentNode.insertBefore(pop, comp);
  const place = () => { if (!pop.isConnected) return window.removeEventListener('resize', place); pop.style.bottom = Math.max(8, innerHeight - comp.getBoundingClientRect().top + 8) + 'px'; };
  place(); window.addEventListener('resize', place);
  document.addEventListener('keydown', liveShowKey, true);
  row.querySelector('button').focus({ preventScroll: true });
}
function liveShowGo(text, k) {
  if (k === '3d') return liveDrawReply(text, true);
  if (k === 'photo') { const subj = String(text).replace(/[?.!]+$/, '').replace(/^\s*(please\s+)?(can you\s+)?((show|draw|make|create|give|build)( me)?|picture of|image of|photo of|a|an|the|how (does|do) )\s*/gi, '').replace(/^(a|an|the)\s+/i, '').replace(/\s+(work|works|in 3d)$/i, '').trim() || text; return realPhoto({ title: subj, photo: subj, parts: [] }, text); } // (v351: from the web first)
  if (k === 'explain' || k === 'photo') return handleSend(text, { noDraw: true });
  return liveDrawReply(text, false);
}
// (v280) "draw it", "sketch that", "show it in 3D": a drawing of what the chat is about, never a subject she makes up
const LIVE_BACK_RE = /^(?:(?:please|pls|ok(?:ay)?|now|then|and|can\s+you|could\s+you|pwede|paki)\s+)*(?:draw|sketch|illustrate|diagram|visuali[sz]e|show|build|make|iguhit|ipakita|idrawing)(?:\s+(?:me|us|mo|ko))?(?:\s+(?:it|this|that|these|those|them|this\s+one|that\s+one|ito|iyan|yan|yun|nga))?(?:\s+(?:in\s+3d|in\s+2d|in\s+three[\s-]?d|as\s+a\s+(?:drawing|diagram|model|sketch)|out|again|for\s+me|please|po|naman))*\s*[.!?]*$/i;
// (v315) "make it 3D", "3D please", "can you turn it into a 3D model": the drawing this chat is on, in 3D
const LIVE_BACK_3D_RE = /^(?:(?:please|pls|ok(?:ay)?|now|then|and|so|can\s+you|could\s+you|pwede|paki)\s+)*(?:(?:make|turn|convert|change|show|draw|build|do|render|gawin|gawa(?:n|in)?)(?:\s+(?:me|us|mo|ko))?(?:\s+(?:it|this|that|these|those|them|this\s+one|that\s+one|ito|iyan|yan|yun))?\s+(?:(?:in|into|to|as)\s+)?(?:an?\s+)?)?(?:3d|three[\s-]?d)(?:\s+(?:model|version|view|na|naman|please|pls|po))*\s*[.!?]*$/i;
function liveLastDrawn() {
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const m = state.messages[i];
    if (m.role !== 'assistant') continue;
    const f = /```cassie-draw\n([\s\S]*?)\n```/.exec(String(m.display || '') + '\n' + String(m.content || '')); // (the drawing is kept in "display"; "content" is her words about it)
    if (!f) continue;
    try { const sp = JSON.parse(f[1]); return String(sp.q || sp.title || '').slice(0, 300); } catch (e) { return ''; }
  }
  return '';
}
function liveDrawAbout(label) {
  if (!LIVE_BACK_RE.test(label) || !state.messages.length) return null;
  const subject = imageSubjectFromChat();
  if (!subject) return null;
  const last = [...state.messages].reverse().find((m) => m.role === 'assistant' && !/^\[I (drew|showed)/.test(String(m.content)));
  const said = last ? noDashes(String(last.content).replace(/```[\s\S]*?```/g, ' ').replace(/[#*_>`]/g, '').replace(/\s+/g, ' ').trim()).slice(0, 900) : '';
  return { subject, ask: `${label}\n(They mean what this chat is about: "${subject}". Draw that, not anything else.${said ? ` What you told them before, to keep the drawing true to it: "${said}"` : ''})` };
}
// (v310) a drawing that could not be read: her words when she answered in words, never the drawing's code; else a plain
// "couldn't finish it" with Try again
function liveDrawWords(text, again) {
  const t = String(text || '').replace(/```[\s\S]*?```/g, ' ').trim();
  const code = /[{\[]\s*"(title|mode|parts|answer|shapes|layout)"\s*:/.test(t) || (t.match(/[{}":\[\]]/g) || []).length > Math.max(20, t.length * 0.08);
  const words = code ? '' : noDashes(t);
  if (words) { state.messages.push({ role: 'assistant', content: words }); save(); renderMessage('assistant', words); return; }
  const say = 'I couldn\u2019t finish that drawing. Try again, or ask it a little differently.';
  state.messages.push({ role: 'assistant', content: say }); save();
  const bubble = renderMessage('assistant', say);
  if (bubble && again) { const e = CassieErrors.empty({ title: 'The drawing didn\u2019t finish', text: 'Cassie\u2019s answer was cut short.', action: 'Try again', onAction: () => { e.remove(); state.messages.pop(); state.messages.pop(); save(); bubble.remove(); const u = [...chatLog.querySelectorAll('.bubble-user')].pop(); if (u) u.remove(); again(); } }); e.classList.add('es-inline'); bubble.appendChild(cassieEmpty(e, 'failed')); }
}
async function liveDrawReply(text, want3d = LIVE_3D_RE.test(text), image = null, opts = {}) {
  const label = text.trim();
  if (!image && !opts.subject && LIVE_BACK_3D_RE.test(label)) { const last = liveLastDrawn() || imageSubjectFromChat(); if (last) { opts = { ...opts, subject: last, other: true }; want3d = true; } }
  const about = image || opts.subject ? null : liveDrawAbout(label); // (worked out before her new message is added)
  const subject = opts.subject || (about ? about.subject : label); // (v314: "Show it in 3D" draws the same subject the other way)
  const question = opts.subject || (about ? about.ask : label);
  if (!state.messages.length) chatLog.innerHTML = '';
  state.messages.push({ role: 'user', content: image ? `[I sent a picture.] ${label}` : label, ...(image ? { display: label } : {}) });
  touchChat(); save();
  const asked = renderMessage('user', label);
  if (image && image.dataUrl && asked) addImageToBubble(asked, image.dataUrl);
  promptInput.value = ''; autoGrow(); clearFollowups();
  // (v310) her drawing book needs no AI: it draws with no key and with no internet
  let fromBook = image ? null : await liveDrawBook(subject, want3d).catch(() => null);
  if (fromBook && (opts.other || want3d) && (fromBook.spec.mode === '3d') !== want3d) fromBook = null; // (the book has it one way only: the AI draws the other; v315: asked in 3D, it is built in 3D)
  if (!fromBook && !canChat()) { const b = renderMessage('assistant', 'I need a key to draw. Add one in Settings.'); b.classList.add('need-key-msg'); openSettings(); return; }
  mascotReact('image'); setCursorMode('thinking'); botMood('drawing');
  const typing = renderTyping(); setTypingStatus(typing, 'Cassie is sketching…');
  const home = replyHome(typing);
  const done = busyButton(sendBtn);
  let first;
  // (v312) she says how it is going, and after 75 s she stops waiting: Try again, or an answer in words
  const slow1 = setTimeout(() => setTypingStatus(typing, 'Still sketching: a big drawing takes a little longer…'), 12000);
  const slow2 = setTimeout(() => setTypingStatus(typing, 'Almost there…'), 35000);
  const TOO_LONG = Symbol('too long');
  const t0 = Date.now();
  let flatInstead = false;
  try {
    // (v318) a 3D model that could not be built (an answer cut off, or no answer): drawn flat instead, and "See it in 3D" tries again
    const tried = fromBook ? null : want3d && !image ? liveDrawFirst(question, true, null, { free: !!opts.other }).catch((e) => ({ failed: e })) : liveDrawFirst(question, want3d, image, { free: !!opts.other });
    // (v332) a drawing from her book or her kits is not shown the instant it is asked: she sketches a moment first, a little
    // longer for a bigger one, then draws it part by part like any other (no tell that it was ready inside her)
    if (fromBook) await new Promise((r) => setTimeout(r, window.CASSIE_BOOK_MS != null ? window.CASSIE_BOOK_MS : Math.min(4200, 1300 + fromBook.spec.parts.length * 220 + Math.random() * 900)));
    first = fromBook || await Promise.race([tried, new Promise((r) => setTimeout(() => r(TOO_LONG), window.CASSIE_DRAW_MS || 75000))]);
    if (first && first !== TOO_LONG && !first.spec && want3d && !fromBook && !image && Date.now() - t0 < 45000 && home.here()) {
      setTypingStatus(typing, 'The 3D model did not come out right. Drawing it flat instead…');
      const flat = await Promise.race([liveDrawFirst(question, false, null, { free: true }).catch(() => null), new Promise((r) => setTimeout(() => r(null), 30000))]);
      if (flat && flat.spec) { first = flat; flatInstead = true; }
    }
    if (first && first.failed) throw first.failed;
    clearTimeout(slow1); clearTimeout(slow2);
    if (!home.here()) { // (v318: they left this chat while she drew: the drawing is saved to it)
      typing.remove(); done(); setCursorMode('idle');
      if (first && first !== TOO_LONG && first.spec) { first.spec.q = subject.slice(0, 300); home.away({ role: 'assistant', content: `[I drew a live ${first.spec.mode === '3d' ? '3D model' : 'diagram'}: ${first.spec.title}. Parts: ${first.spec.parts.map((p) => p.label).join(', ')}. ${first.spec.summary}]`, display: '```cassie-draw\n' + JSON.stringify(first.spec) + '\n```' }); }
      else if (first && first !== TOO_LONG && first.text) home.away({ role: 'assistant', content: String(first.text) });
      else home.away(null);
      return;
    }
    if (first === TOO_LONG && !image) { const own = await liveDrawLoose(subject, want3d).catch(() => null); if (own) first = own; } // (v333: too slow: her own drawing of it, when she has one)
    if (first === TOO_LONG) {
      typing.remove(); done(); setCursorMode('idle');
      const say = 'This drawing is taking too long. Try again, or I can explain it in words.';
      state.messages.push({ role: 'assistant', content: say }); save();
      const bubble = renderMessage('assistant', say);
      if (bubble) {
        const e = CassieErrors.empty({ title: 'The drawing is taking too long', text: 'Cassie\u2019s drawing brain is slow right now.', action: 'Try again', onAction: () => { e.remove(); state.messages.pop(); state.messages.pop(); save(); bubble.remove(); const u = [...chatLog.querySelectorAll('.bubble-user')].pop(); if (u) u.remove(); liveDrawReply(label, want3d, image); } });
        e.classList.add('es-inline'); bubble.appendChild(cassieEmpty(e, 'failed'));
        const words = document.createElement('button'); words.type = 'button'; words.className = 'fu-chip'; words.textContent = 'Just explain'; words.addEventListener('click', () => { words.remove(); handleSend(label, { noDraw: true }); }); bubble.appendChild(words);
      }
      return;
    }
    if (first.spec) first.spec.q = subject.slice(0, 300); // (Draw again redraws the real subject)
    typing.remove();
    if (!first.spec) { // she answered in words: show them as usual (never drawing code: v310)
      liveDrawWords(first.text, () => liveDrawReply(label, want3d, image)); return;
    }
  } catch (err) {
    clearTimeout(slow1); clearTimeout(slow2);
    // (v333) every AI failed (busy, or the day's share used up): her own drawing of what the question names, from her
    // book or her kits, instead of an error ("only show me the heart" after the heart: the heart)
    const own = !image && home.here() ? await liveDrawLoose(subject, want3d).catch(() => null) : null;
    if (own) { typing.remove(); first = own; } else {
      const gone = !home.here();
      typing.remove(); done(); setCursorMode('idle');
      if (gone) return;
      renderError(err, () => liveDrawReply(label, want3d, image), 'unknown');
      return;
    }
  }
  const fenced = (sp) => '```cassie-draw\n' + JSON.stringify(sp) + '\n```';
  const note = (sp) => `[I drew a live ${sp.mode === '3d' ? '3D model' : 'diagram'}: ${sp.title}. Parts: ${sp.parts.map((p) => p.label).join(', ')}. ${sp.summary}]`;
  const msg = { role: 'assistant', content: note(first.spec), display: fenced(first.spec) };
  state.messages.push(msg); save();
  liveDrawFresh = true;
  const bubble = renderMessage('assistant', fenced(first.spec)); // (she starts drawing now, while the check runs)
  if (flatInstead && bubble) { const p = document.createElement('p'); p.className = 'ld-fixed'; p.textContent = 'The 3D model did not come out right this time, so here it is flat. Tap See it in 3D to try again.'; bubble.prepend(p); }
  track('feature', first.book ? 'live-draw-book' : first.spec.mode === '3d' ? 'live-draw-3d' : 'live-draw');
  done(); setCursorMode('idle'); mascotCelebrate();
  if (first.book) return; // (a checked drawing from her book: nothing to look over)
  // the check starts once she is drawing (or building), so it never holds up her first line; 3D models are checked too
  for (let k = 0; k < 40 && bubble.isConnected && !bubble.querySelector('.ld-part > [data-drawing], .ld-part > [data-drawn], .ld-canvas'); k++) await new Promise((r) => setTimeout(r, 50));
  let final = first.spec;
  try {
    const better = await liveDrawVerify(about ? about.subject : label, first);
    if (better && bubble.isConnected) { // swap it in place, and say so
      msg.content = note(better); msg.display = fenced(better); save();
      bubble.replaceChildren(); liveDrawFresh = true; renderFormatted(bubble, fenced(better));
      const p = document.createElement('p'); p.className = 'ld-fixed'; p.textContent = 'Cassie fixed her drawing'; bubble.prepend(p);
      final = better;
    }
  } catch (e) { /* the first drawing stays */ }
  liveDrawSuggest(subject, final, { book: first.book, photo: !!image }).catch(() => {}); // (v316: a good one goes to the team for the drawing book)
}
/* (v306) Follow-up questions on a drawing. While her drawing is the latest thing in the chat, a question about it
   ("what does the left ventricle do?", "where does the blood go next?", "add the valves") is answered ON the same
   drawing: what is there stays, she draws only the parts the answer needs, and the part it is about is picked out.
   It goes through the same checks as a first drawing. A question about something else is an ordinary message. */
const LIVE_FOLLOW_NO = /^\s*(?:quiz|flash ?cards?|thanks?|thank\s+you|ty|ok(?:ay)?|salamat|got\s+it|nice|cool|wow|great|bye|hi|hello)\b/i;
const LIVE_FOLLOW_ASK = /\?\s*$|^\s*(?:what|why|how|where|when|which|who|whose|does|do|is|are|was|were|can|could|would|will|should|explain|tell|show|add|draw|label|zoom|point|mark|highlight|ano|bakit|paano|saan|alin|sino|kailan|ipakita|idagdag|ipaliwanag)\b/i;
const LIVE_FOLLOW_ON = /^\s*(?:(?:please|pls|can\s+you|could\s+you|now|pwede|paki)\s+)*(?:add|label|mark|highlight|zoom|point|idagdag)\b|\b(?:on|to|in(?:to)?)\s+(?:it|this|that|the\s+(?:drawing|diagram|picture|model))\b/i;
const LIVE_FOLLOW_THIS =/\b(?:it|its|this|that|these|those|they|them|their|here|there|ito|iyan|yan|yun|dito|diyan)\b/i;
const LIVE_FOLLOW_STOP = new Set(['what', 'does', 'happen', 'happens', 'where', 'which', 'when', 'about', 'would', 'could', 'should', 'there', 'their', 'this', 'that', 'with', 'from', 'into', 'show', 'draw', 'explain', 'tell', 'more', 'part', 'parts', 'after', 'before', 'next', 'then', 'else', 'also', 'like', 'look', 'looks', 'make', 'made', 'work', 'works', 'doing', 'have', 'your', 'bakit', 'paano']);
// the drawing that is the latest message in this chat (its spec), or null
function liveDrawLast() {
  const last = state.messages[state.messages.length - 1];
  if (!last || last.role !== 'assistant') return null;
  const mm = /^```cassie-draw\n([\s\S]*)\n```$/.exec(String(last.display || ''));
  if (!mm) return null;
  try { const s = JSON.parse(mm[1]); return s && Array.isArray(s.parts) ? s : null; } catch (e) { return null; }
}
function liveDrawFollowFits(text) {
  const t = String(text || '').trim();
  if (t.length < 3 || t.length > 300 || LIVE_FOLLOW_NO.test(t) || LIVE_BACK_RE.test(t) || !LIVE_FOLLOW_ASK.test(t) || LIVE_PIC_RE.test(t) || LIVE_MATH_RE.test(t)) return false;
  if (!canChat() || (window.CassieCare && window.CassieCare.check(t))) return false;
  const spec = liveDrawLast();
  if (!spec || (spec.mode !== '3d' && LIVE_3D_RE.test(t))) return false; // (3D asked for now: a new model, from the usual way)
  // "draw me ...", "show me ...": a new drawing, the usual way, unless it asks for something on this one ("add the valves", "label it")
  if (liveDrawRequest(t) && !LIVE_FOLLOW_ON.test(t)) return false;
  // (v351) only when it asks to be shown (show, point to, add, label, zoom...): a plain question ("what does the left
  // ventricle do?") is answered in words, without drawing again
  if (!LIVE_FOLLOW_ON.test(t) && !/\b(show|draw|illustrate|point|where\s+is|where\s+are|which\s+part|ipakita|iguhit|ituro)\b/i.test(t)) return false;
  const said = [spec.title, spec.q, ...spec.parts.map((p) => p.label)].join(' ').toLowerCase();
  const keys = t.toLowerCase().match(/[a-z0-9]{4,}/g) || [];
  return LIVE_FOLLOW_THIS.test(t) || keys.some((w) => !LIVE_FOLLOW_STOP.has(w) && said.includes(w.replace(/(es|s)$/, '')));
}
// her answer on the drawing: checked by the app (only for what it adds), re-asked once with what is wrong
async function liveDrawFollowFirst(question, before) {
  const m = await liveDrawLoad();
  const subject = before.q || before.title;
  const messages = [{ role: 'system', content: m.followPrompt(before) }, { role: 'user', content: question }];
  let { text, simple } = await liveDrawCall(messages, true, null); // (the one question it counts as)
  const was = new Set(m.check(m.clean(before), subject)); // (a problem the drawing already had is not this answer's)
  const merge = (t) => m.mergeFollow(before, t);
  const issues = (r) => (!r ? ['the reply was not one valid JSON object in the form asked for'] : r.isNew ? m.check(r.spec, question) : [...m.check(r.spec, subject).filter((x) => !was.has(x)), ...(m.followIssues ? m.followIssues(r) : [])]);
  let got = merge(text), wrong = issues(got);
  if (wrong.length) {
    const again = await liveDrawCall([...messages, { role: 'assistant', content: String(text).slice(0, 12000) }, { role: 'user', content: `Your answer has these problems:\n- ${wrong.join('\n- ')}\nSend the whole JSON object again, corrected, in the same form.` }], false, null).catch(() => null);
    const g2 = again && merge(again.text);
    if (g2 && issues(g2).length <= wrong.length) { got = g2; text = again.text; simple = simple || again.simple; }
  }
  if (got && got.spec) {
    got.spec.simple = !!(simple || (!got.isNew && before.simple));
    got.spec.q = got.isNew ? question.slice(0, 300) : String(subject).slice(0, 300);
    if (!got.isNew && before.ref) got.spec.ref = before.ref;
  }
  return { text, got, messages, issues, merge };
}
async function liveDrawFollow(text, before = liveDrawLast()) {
  if (!before) return handleSend(text, { noDraw: true });
  const label = text.trim();
  state.messages.push({ role: 'user', content: label }); touchChat(); save();
  renderMessage('user', label);
  promptInput.value = ''; autoGrow(); clearFollowups();
  mascotReact('image'); setCursorMode('thinking'); botMood('drawing');
  const typing = renderTyping(); setTypingStatus(typing, 'Cassie is adding to her drawing…');
  const home = replyHome(typing);
  const done = busyButton(sendBtn);
  let first;
  try { first = await liveDrawFollowFirst(label, before); }
  catch (err) { const gone = !home.here(); typing.remove(); done(); setCursorMode('idle'); if (!gone) renderError(err, () => liveDrawFollow(label, before), 'unknown'); return; }
  if (!home.here()) { // (v318: they left this chat: the answer is saved to it)
    typing.remove(); done(); setCursorMode('idle');
    const r = first.got;
    home.away(r && r.spec ? { role: 'assistant', content: `[I answered on my drawing of ${r.spec.title}: ${r.answer || ''}]`, display: '```cassie-draw\n' + JSON.stringify(r.spec) + '\n```' } : first.text ? { role: 'assistant', content: String(first.text) } : null);
    return;
  }
  typing.remove();
  if (!first.got || !first.got.spec) { // she answered in words: show them as usual (never drawing code: v310)
    liveDrawWords(first.text, () => liveDrawFollow(label, before)); done(); setCursorMode('idle'); return;
  }
  const fenced = (sp) => '```cassie-draw\n' + JSON.stringify(sp) + '\n```';
  const note = (r) => (r.isNew ? `[I drew a live ${r.spec.mode === '3d' ? '3D model' : 'diagram'}: ${r.spec.title}. Parts: ${r.spec.parts.map((p) => p.label).join(', ')}. ${r.spec.summary}]`
    : `[I answered on my drawing of ${r.spec.title}: ${r.answer}${r.spec.fresh && r.spec.fresh.length ? ` I added: ${r.spec.parts.filter((p) => r.spec.fresh.includes(p.id)).map((p) => p.label).join(', ')}.` : ''}]`);
  const msg = { role: 'assistant', content: note(first.got), display: fenced(first.got.spec) };
  state.messages.push(msg); save();
  liveDrawFresh = true;
  const bubble = renderMessage('assistant', fenced(first.got.spec));
  track('feature', 'live-draw-follow');
  done(); setCursorMode('idle'); mascotCelebrate();
  // her look at a picture of it, as for a first drawing: only what the answer added is held to it
  for (let k = 0; k < 40 && bubble.isConnected && !bubble.querySelector('.ld-part > [data-drawing], .ld-part > [data-drawn], .ld-canvas'); k++) await new Promise((r) => setTimeout(r, 50));
  try {
    const m = await liveDrawLoad(), r = first.got, spec = r.spec;
    if (!r.isNew && !(spec.fresh && spec.fresh.length)) return; // (nothing new was drawn)
    const png = await m.snapshot(spec);
    if (!png) return;
    const mine = new Set(spec.parts.map((p, i) => (r.isNew || spec.fresh.includes(p.id) ? i + 1 : 0)).filter(Boolean));
    const fixes = liveDrawFixes(ldJson(await liveDrawLook(liveDrawLookAsk(spec.q || spec.title, spec), png)), spec)
      .filter((f) => (r.isNew ? true : !/^it leaves out/.test(f) && (/^fact:/.test(f) || [...mine].some((n) => f.startsWith(`number ${n} `)))));
    if (!fixes.length) return;
    const fix = await liveDrawCall([...first.messages, { role: 'assistant', content: String(first.text).slice(0, 12000) }, { role: 'user', content: `I looked at a picture of it. What is wrong:\n- ${fixes.join('\n- ')}\nSend the whole JSON object again, corrected, in the same form.` }], false, null).catch(() => null);
    const better = fix && first.merge(fix.text);
    if (!better || !better.spec || better.isNew !== r.isNew || first.issues(better).length) return;
    Object.assign(better.spec, { simple: spec.simple || fix.simple, q: spec.q, ...(spec.ref ? { ref: spec.ref } : {}) });
    if (bubble.isConnected) { // swap it in place, and say so
      msg.content = note(better); msg.display = fenced(better.spec); save();
      bubble.replaceChildren(); liveDrawFresh = true; renderFormatted(bubble, fenced(better.spec));
      const p = document.createElement('p'); p.className = 'ld-fixed'; p.textContent = 'Cassie fixed her drawing'; bubble.prepend(p);
    }
  } catch (e) { /* the answer stays as it is */ }
}
// "Show a real photo": an accurate photo (Gemini), then Cassie finds each part in it and lays her own labels on top;
// a part she can't clearly see is listed instead of being pinned in the wrong place
// (v351) a real photo of a thing is found on the web first (the encyclopedia's own picture of it, then free picture
// libraries), with where it is from, the same way people and characters are; made with AI only when the web has none
async function webPhotoOfThing(subject) {
  const s = String(subject || '').replace(/^(show me|a|an|the)\s+/gi, '').replace(/^(a|an|the)\s+/i, '').replace(/\b(real|photo|picture|image)s?\s+(of\s+)?/gi, '').replace(/\bin 3d\b/i, '').trim();
  if (!s) return null;
  const want = wordsOf(s).filter((w) => w.length > 2);
  const fits = (t) => { const w = wordsOf(t); return want.length && want.every((x) => w.includes(x) || w.some((y) => y.startsWith(x.slice(0, -1)))); };
  try { const hits = await wikiLook(s); const h = hits.find((x) => x.src && fits(x.title)) || hits.find((x) => x.src && !/^(list|index)\b/i.test(x.title)); if (h) return { src: h.src, page: h.page, from: 'the encyclopedia', title: h.title }; } catch (e) { /* next */ }
  try { const c = (await commonsLook(s, 6)).find((p) => fits(p.title)); if (c) return { ...c, from: 'a free picture library' }; } catch (e) { /* next */ }
  try { const o = (await openverseLook(s, 8)).find((p) => fits(p.title + ' ' + (p.tags || ''))); if (o) return { ...o, from: 'a free picture library' }; } catch (e) { /* none */ }
  return null;
}
async function realPhoto(spec, asked, again = false) {
  const label = asked || `Show me a real photo of ${spec.title}`;
  if (!again) { state.messages.push({ role: 'user', content: label }); touchChat(); save(); renderMessage('user', label); } // (v283: Try again doesn't ask a second time)
  const typing = renderTyping(); setTypingStatus(typing, 'Finding the real thing…');
  let web = null; if (!window.CASSIE_NO_WEB_PICS) { setTypingStatus(typing, 'Looking for a real photo…'); try { web = await webPhotoOfThing(spec.photo || spec.title); } catch (e) { web = null; } }
  if (web) {
    typing.remove();
    const say = `Here is a real photo of ${spec.title} from ${web.from}.`;
    const webPics = [{ title: web.title || spec.title, src: web.src, page: web.page, from: web.from }];
    state.messages.push({ role: 'assistant', content: `[I showed a real photo of ${spec.title} from the web]`, display: say, webPics }); save();
    const bubble = renderMessage('assistant', say); if (bubble) addWebPictures(bubble, webPics);
    track('feature', 'web-photo'); scrollToBottom(); return;
  }
  if (!realPhotoOk()) { typing.remove(); const t = `I couldn’t find a real photo of ${spec.title} on the web just now.`; state.messages.push({ role: 'assistant', content: t }); save(); renderMessage('assistant', t); return; }
  setTypingStatus(typing, 'Finding the real thing…');
  const prompt = `A real, accurate, true to life photograph of ${spec.photo || spec.title}. Taken with a real camera on location, natural light, sharp detail, the whole subject in view. Not a model, toy, miniature, 3D render, illustration, cartoon or diagram. No text, no labels, no watermark.`;
  let src = await serverGeminiImage(prompt);
  if (!src && state.geminiKey && !geminiImageOff) { try { src = await geminiImage(prompt); } catch (e) { src = null; } }
  if (!src) { // (v282) the real status, and one way forward: try again
    typing.remove(); const t = 'I could not make an accurate photo right now. Try again a little later.'; state.messages.push({ role: 'assistant', content: t }); save();
    const bubble = renderMessage('assistant', t);
    if (bubble) { const e = CassieErrors.empty({ title: 'Couldn’t make the photo', text: 'Cassie’s photo maker didn’t answer this time.', action: 'Try again', onAction: () => { e.remove(); realPhoto(spec, asked, true); } }); e.classList.add('es-inline'); bubble.appendChild(cassieEmpty(e, 'failed')); }
    return;
  }
  setTypingStatus(typing, 'Cassie is labelling it…');
  const want = spec.parts.map((p) => p.label).filter(Boolean);
  const found = !want.length ? null : ldJson(await liveDrawLook(`Find these parts in this photo: ${want.join(', ')}. Reply {"marks":[{"label": one of those names exactly, "x": 0 to 1 from the left, "y": 0 to 1 from the top}]}. Leave out any part you cannot clearly see.`, src));
  const marks = (found && Array.isArray(found.marks) ? found.marks : []).filter((k) => k && want.includes(k.label) && +k.x >= 0 && +k.x <= 1 && +k.y >= 0 && +k.y <= 1).slice(0, 10);
  typing.remove();
  const caption = `A real photo of ${spec.title}.`;
  const bubble = renderMessage('assistant', caption);
  const wrap = document.createElement('div'); wrap.className = 'ld-photo-wrap';
  const img = document.createElement('img'); img.src = src; img.alt = `A real photo of ${spec.title}`; wrap.appendChild(img);
  img.style.cursor = 'zoom-in'; img.addEventListener('click', () => openPicViewer(src, img.alt)); // (v366: full screen, to zoom in)
  marks.forEach((k) => { const tag = document.createElement('span'); tag.className = 'ld-pin'; tag.textContent = `${want.indexOf(k.label) + 1} ${k.label}`; tag.style.left = (k.x * 100) + '%'; tag.style.top = (k.y * 100) + '%'; wrap.appendChild(tag); });
  bubble.appendChild(wrap);
  const missing = want.filter((w) => !marks.some((k) => k.label === w));
  if (missing.length) { const p = document.createElement('p'); p.className = 'ld-note'; p.textContent = `Not clearly visible in this photo: ${missing.join(', ')}.`; bubble.appendChild(p); }
  state.messages.push({ role: 'assistant', content: `[I showed a real photo of ${spec.title}, labelled: ${marks.map((k) => k.label).join(', ') || 'none'}]`, display: caption });
  save(); scrollToBottom();
}
async function handleImageRequest(text, subject) {
  const label = text.trim();
  if (subject && ANSWER_SUBJECT_RE.test(subject.trim())) return answerPicture(label);
  if (subject && PRONOUN_SUBJECT_RE.test(subject.trim())) subject = '';
  if (!subject) subject = imageSubjectFromChat();
  if (!state.messages.length) chatLog.innerHTML = ''; // clear the home screen
  state.messages.push({ role: 'user', content: label });
  touchChat();
  save();
  renderMessage('user', label);
  promptInput.value = '';
  promptInput.placeholder = 'Ask Cassie a question…';
  autoGrow();
  clearFollowups();
  if (!subject) {
    const ask = 'Sure! What should the picture show? For example: “an image of a plant cell with its parts labeled”.';
    state.messages.push({ role: 'assistant', content: ask });
    save();
    renderMessage('assistant', ask);
    return;
  }
  mascotReact('image');
  setCursorMode('thinking');
  botMood('drawing');
  const typingBubble = renderTyping();
  await pictureReply(subject, typingBubble);
}

/* ---------- (v340) pictures of people and characters, from the web ----------
   A real person (Albert Einstein), a character (from a game, a show, a book) or anyone at all ("a girl reading") is
   never drawn or made up: her picture maker gets faces wrong. She looks on the web instead: the encyclopedia's own
   picture of that person or character first, then free picture libraries; each picture says where it is from. */
const HUMAN_WORDS = /\b(person|people|man|men|woman|women|boy|boys|girl|girls|child|children|kid|kids|baby|babies|teen(ager)?s?|student|students|teacher|teachers|doctor|nurse|farmer|worker|family|crowd|face|faces|portrait|selfie|human|humans|lady|gentleman|grandma|grandpa|mother|father|mom|dad|character|characters|hero|heroine|villain|cosplay|actor|actress|singer|celebrity|president|king|queen|prince|princess|scientist|inventor|athlete|player|tao|lalaki|babae|bata|guro|lola|lolo|nanay|tatay|kuya|ate|bayani|artista|mang-aawit)\b/i; // (v342: and in Filipino)
const PERSON_DESC = /\(\s*(?:born\s+|b\.\s*|c\.\s*)?\d{3,4}\s*[–-]|\b(born|died|nationalist|patriot|polymath|reformist|propagandist|freedom fighter|scholar|educator|novelist|playwright|composer|conductor|tycoon|billionaire|philanthropist|socialite|royal|nobleman|noblewoman|explorer|navigator|conquistador|missionary|physicist|scientist|inventor|engineer|actor|actress|singer|rapper|musician|band|artist|painter|sculptor|writer|author|novelist|poet|politician|president|prime minister|senator|king|queen|emperor|empress|prince|princess|monarch|saint|pope|footballer|basketball|athlete|boxer|player|cyclist|swimmer|gymnast|philosopher|mathematician|chemist|biologist|astronomer|astronaut|activist|revolutionary|national hero|leader|general|soldier|businessm(a|e)n|entrepreneur|director|comedian|dancer|chef|model|youtuber|streamer|personality|character|fictional|anime|manga|video game|comic|superhero|villain|mascot|cartoon|protagonist|host|presenter|newscaster|broadcaster|journalist|vlogger|influencer|tiktoker|beauty queen|pageant|mayor|governor|congressman|congresswoman|councilor|senator|cabinet|secretary|judge|lawyer|priest|bishop|cardinal|nun|teacher|professor|doctor|nurse|coach|martyr|hero)\b/i; // (v342: everyone a student might look up, wherever they are from)
const WIKI = 'https://en.wikipedia.org/w/api.php', COMMONS = 'https://commons.wikimedia.org/w/api.php', OPENVERSE = 'https://api.openverse.org/v1/images/';
const webJson = async (url, ms = 8000) => { const r = await fetch(url, { signal: waitAtMost(ms) }); if (!r.ok) throw new Error('web ' + r.status); return r.json(); };
const wordsOf = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\([^)]*\)/g, ' ').match(/[a-z0-9]+/g) || []; // (v342: José is jose, Niño is nino)
// the encyclopedia's best article for it: its title, what it is, and its picture
async function wikiLook(subject) {
  const q = `${WIKI}?action=query&format=json&origin=*&generator=search&gsrsearch=${encodeURIComponent(subject)}&gsrlimit=5&prop=pageimages|description|info&inprop=url&piprop=thumbnail&pithumbsize=900`;
  const d = await webJson(q);
  return Object.values((d.query && d.query.pages) || {}).sort((a, b) => (a.index || 0) - (b.index || 0)).map((p) => ({ title: p.title, desc: p.description || '', src: p.thumbnail && p.thumbnail.source, page: p.fullurl }));
}
// (v342) people from everywhere: the open people database knows people of every country (a Filipino host, a local
// hero) whom the English encyclopedia may have no article on, says whether each is a real person or a character, and
// links each one's photo. Searched in English, then in Filipino.
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const CHARACTER_KINDS = new Set(['Q95074', 'Q15632617', 'Q1114461', 'Q15773347', 'Q15711870', 'Q4271324', 'Q20085850', 'Q3658341', 'Q80447738']);
async function peopleLook(subject) {
  const want = wordsOf(subject).filter((w) => w.length > 1);
  for (const lang of ['en', 'tl']) {
    const found = await webJson(`${WIKIDATA}?action=wbsearchentities&format=json&origin=*&type=item&limit=7&language=${lang}&uselang=en&search=${encodeURIComponent(subject)}`);
    const ids = (found.search || []).filter((h) => { const t = wordsOf(h.label + ' ' + ((h.aliases || []).join(' '))); return want.every((w) => t.includes(w)); }).map((h) => h.id).slice(0, 5);
    if (!ids.length) continue;
    const d = await webJson(`${WIKIDATA}?action=wbgetentities&format=json&origin=*&props=claims|labels|descriptions|sitelinks/urls&languages=en|tl&ids=${ids.join('|')}`);
    for (const id of ids) {
      const e = d.entities && d.entities[id]; if (!e) continue;
      const kinds = ((e.claims && e.claims.P31) || []).map((c) => c.mainsnak && c.mainsnak.datavalue && c.mainsnak.datavalue.value && c.mainsnak.datavalue.value.id);
      const human = kinds.includes('Q5'), character = kinds.some((k) => CHARACTER_KINDS.has(k));
      if (!human && !character) continue;
      const file = (((e.claims && e.claims.P18) || [])[0] || {}).mainsnak, img = file && file.datavalue && file.datavalue.value;
      const label = (e.labels && (e.labels.en || e.labels.tl) || {}).value || subject, desc = (e.descriptions && (e.descriptions.en || e.descriptions.tl) || {}).value || '';
      const link = e.sitelinks && (e.sitelinks.enwiki || e.sitelinks.tlwiki); const page = link ? link.url : `https://www.wikidata.org/wiki/${id}`;
      return { name: label, desc, human, character, src: img ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(img)}?width=900` : null, page };
    }
  }
  return null;
}
async function commonsLook(subject, n = 3) {
  const q = `${COMMONS}?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(subject + ' filetype:bitmap')}&gsrlimit=${n + 3}&prop=imageinfo&iiprop=url&iiurlwidth=900`;
  const d = await webJson(q);
  return Object.values((d.query && d.query.pages) || {}).sort((a, b) => (a.index || 0) - (b.index || 0)).map((p) => { const i = (p.imageinfo || [])[0] || {}; return { title: String(p.title || '').replace(/^File:/, '').replace(/\.[a-z]+$/i, ''), src: i.thumburl || i.url, page: i.descriptionurl }; }).filter((x) => x.src).slice(0, n);
}
async function openverseLook(subject, n = 3) {
  const d = await webJson(`${OPENVERSE}?q=${encodeURIComponent(subject)}&page_size=${n + 2}&mature=false`);
  return (d.results || []).map((r) => ({ title: r.title || subject, tags: (r.tags || []).map((t) => t.name).join(' '), src: r.thumbnail || r.url, page: r.foreign_landing_url || r.url })).filter((x) => x.src).slice(0, n);
}
// is it about a person or a character, and if so, the pictures
async function webPicturesOf(subject) {
  const s = String(subject || '').replace(/^(an?|the)\s+/i, '').replace(/\b(picture|image|photo|pic|drawing)s?\s+of\s+/i, '').trim();
  if (!s) return null;
  let hits = []; try { hits = await wikiLook(s); } catch (e) { hits = []; }
  const want = wordsOf(s).filter((w) => w.length > 1);
  const named = hits.find((h) => { const t = wordsOf(h.title.replace(/\([^)]*\)/g, ' ')); return want.length && want.every((w) => t.includes(w)) || t.length && t.every((w) => want.includes(w)); });
  const franchise = hits.slice(0, 3).find((h) => /\b(video game|anime|manga|comic|cartoon|film|series|novel|franchise|characters)\b/i.test(h.desc + ' ' + h.title));
  let human = HUMAN_WORDS.test(s), person = named && PERSON_DESC.test(named.desc), character = !named && !!franchise;
  // (v342) not a person the English encyclopedia knows (with a picture): the people database, from every country
  let who = null;
  if (!(person && named.src)) { try { who = await peopleLook(s); } catch (e) { who = null; } }
  if (who) { person = true; human = human || who.human; }
  if (!human && !person && !character) return null; // (not a person: her picture maker, as before)
  const name = who && !(named && person && named.src) ? who.name : named && person ? named.title : s;
  // (v341) one picture, the right one. A picture library is searched for the name with what it belongs to ("Furina" with
  // "Genshin Impact"), and a picture counts only when its own title or tags say so: a same-named snake genus never does.
  const ctx = [...new Set([...wordsOf((name.match(/\(([^)]*)\)/) || [])[1] || ''), ...(character ? wordsOf(franchise.title) : [])])].filter((w) => w.length > 2 && !want.includes(w));
  const fits = (text) => { const t = wordsOf(text); return want.filter((w) => w.length > 2).every((w) => t.includes(w)) && (!ctx.length || ctx.some((w) => t.includes(w)) || /\b(cosplay|cosplayer|character|anime|manga|game|fan ?art|figure|figurine)\b/i.test(text)) && !/\b(genus|species|snake|lizard|frog|beetle|moth|spider|fish|plant|flower|fungus|orchid|map|logo|flag|coat of arms)\b/i.test(text); };
  const q = [s, ...ctx].join(' ');
  let pic = null;
  if (named && named.src && person) pic = { title: named.title, src: named.src, page: named.page, from: 'the encyclopedia' };
  if (!pic && who && who.src) pic = { title: who.name, src: who.src, page: who.page, from: 'the encyclopedia' };
  if (!pic) { try { pic = (await commonsLook(q, 6)).find((p) => fits(p.title)); if (pic) pic = { ...pic, from: 'a free picture library' }; } catch (e) { pic = null; } }
  if (!pic) { try { pic = (await openverseLook(q, 8)).find((p) => fits(p.title + ' ' + (p.tags || ''))); if (pic) pic = { ...pic, from: 'a free picture library' }; } catch (e) { pic = null; } }
  return { name, pics: pic ? [pic] : [], page: who ? who.page : named && person ? named.page : null };
}
// (v366) a picture full screen: the whole of it fits the screen at first (nothing cut off); pinch, double tap or the
// buttons zoom, and a finger moves it round when zoomed; Close, Escape or a tap outside a zoomed-out picture goes back
function openPicViewer(src, alt = '', credit = null) {
  const old = document.querySelector('.pic-view'); if (old) old.remove();
  const box = document.createElement('div'); box.className = 'pic-view'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', alt ? `Picture: ${alt}` : 'Picture');
  box.innerHTML = `<div class="pic-view-stage"><img alt=""></div><div class="pic-view-bar"><button type="button" class="pic-view-btn" data-z="-1" aria-label="Zoom out">−</button><button type="button" class="pic-view-btn" data-z="0" aria-label="Fit the whole picture">Fit</button><button type="button" class="pic-view-btn" data-z="1" aria-label="Zoom in">+</button></div><button type="button" class="pic-view-x" aria-label="Close">×</button>${credit && credit.href ? `<a class="pic-view-credit" target="_blank" rel="noopener"></a>` : ''}`;
  const img = box.querySelector('img'); img.src = src; img.alt = alt; img.referrerPolicy = 'no-referrer'; img.draggable = false;
  if (credit && credit.href) { const c = box.querySelector('.pic-view-credit'); c.href = credit.href; c.textContent = credit.text || 'Source'; }
  let k = 1, x = 0, y = 0; const pts = new Map(); let pinch = null, pan = null, lastTap = 0;
  const clamp = () => { k = Math.min(6, Math.max(1, k)); if (k === 1) { x = 0; y = 0; } const r = box.getBoundingClientRect(), w = img.offsetWidth * k, h = img.offsetHeight * k, mx = Math.max(0, (w - r.width) / 2), my = Math.max(0, (h - r.height) / 2); x = Math.min(mx, Math.max(-mx, x)); y = Math.min(my, Math.max(-my, y)); };
  const show = () => { clamp(); img.style.transform = `translate(${x}px, ${y}px) scale(${k})`; box.classList.toggle('zoomed', k > 1); };
  const zoomAt = (nk, cx, cy) => { const r = box.getBoundingClientRect(), ox = cx - r.left - r.width / 2, oy = cy - r.top - r.height / 2, f = Math.min(6, Math.max(1, nk)) / k; x = ox - (ox - x) * f; y = oy - (oy - y) * f; k = Math.min(6, Math.max(1, nk)); show(); };
  const stage = box.querySelector('.pic-view-stage');
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), k, cx: (a[0] + b[0]) / 2, cy: (a[1] + b[1]) / 2 }; pan = null; }
    else if (pts.size === 1) { pan = { sx: e.clientX, sy: e.clientY, x, y, moved: false }; }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && pts.size === 2) { const [a, b] = [...pts.values()]; zoomAt(pinch.k * Math.hypot(a[0] - b[0], a[1] - b[1]) / (pinch.d || 1), pinch.cx, pinch.cy); return; }
    if (pan) { const dx = e.clientX - pan.sx, dy = e.clientY - pan.sy; if (Math.abs(dx) + Math.abs(dy) > 6) pan.moved = true; if (k > 1) { x = pan.x + dx; y = pan.y + dy; show(); } }
  });
  const up = (e) => {
    const wasPan = pan; pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
    if (pts.size === 0 && wasPan && !wasPan.moved) { const now = Date.now(); if (now - lastTap < 320) { zoomAt(k > 1 ? 1 : 2.5, e.clientX, e.clientY); lastTap = 0; } else { lastTap = now; if (k === 1 && e.target === stage) setTimeout(() => { if (lastTap === now) close(); }, 330); } }
    if (pts.size === 0) pan = null;
  };
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  stage.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(k * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX, e.clientY); }, { passive: false });
  box.querySelector('.pic-view-bar').addEventListener('click', (e) => { const b = e.target.closest('[data-z]'); if (!b) return; const r = box.getBoundingClientRect(), z = +b.dataset.z; if (!z) { k = 1; show(); } else zoomAt(k * (z > 0 ? 1.6 : 1 / 1.6), r.left + r.width / 2, r.top + r.height / 2); });
  const was = document.activeElement;
  const key = (e) => { if (e.key === 'Escape') close(); };
  function close() { document.removeEventListener('keydown', key); box.remove(); if (was && was.focus) try { was.focus(); } catch (err) { /* gone */ } }
  box.querySelector('.pic-view-x').addEventListener('click', close);
  document.addEventListener('keydown', key);
  document.body.appendChild(box); box.querySelector('.pic-view-x').focus();
  return box;
}
function addWebPictures(bubble, list) {
  const row = document.createElement('div'); row.className = 'web-pics';
  list.forEach((p) => {
    const f = document.createElement('figure'); f.className = 'web-pic';
    const im = document.createElement('img'); im.src = p.src; im.alt = p.title || ''; im.loading = 'lazy'; im.referrerPolicy = 'no-referrer';
    im.addEventListener('error', () => f.remove(), { once: true }); // (a picture the web no longer has is left out)
    const cap = document.createElement('figcaption'); const a = document.createElement('a'); a.href = p.page || p.src; a.target = '_blank'; a.rel = 'noopener'; a.textContent = `From ${p.from || 'the web'}`; cap.appendChild(a);
    im.tabIndex = 0; im.setAttribute('role', 'button'); im.setAttribute('aria-label', `${p.title || 'Picture'}: open full screen`); // (v366: tap it to see the whole picture, full screen, and zoom in)
    const big = () => openPicViewer(p.src, p.title || '', { href: p.page || p.src, text: `From ${p.from || 'the web'}` });
    im.addEventListener('click', big); im.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); big(); } });
    f.append(im, cap); row.appendChild(f);
  });
  bubble.appendChild(row);
}
async function webPictureReply(subject, typingBubble) {
  if (window.CASSIE_NO_WEB_PICS) return false;
  setTypingStatus(typingBubble, 'Looking for real pictures…');
  let got = null; try { got = await webPicturesOf(subject); } catch (e) { got = null; }
  if (!got) return false;
  typingBubble.remove();
  const say = got.pics.length ? `Here is a picture of ${got.name.replace(/\s*\([^)]*\)/, '')} from the web.` : `I couldn’t find a picture of ${got.name} on the web just now. People and characters I only show from real pictures, never ones I make up, so try again in a moment or with the full name.`;
  const webPics = got.pics.slice(0, 1).map(({ title, src, page, from }) => ({ title, src, page, from })); // (v341: one picture a request)
  state.messages.push({ role: 'assistant', content: `[I showed pictures of ${got.name} from the web]`, display: say, ...(webPics.length ? { webPics } : {}) });
  save();
  const bubble = renderMessage('assistant', say);
  if (bubble && webPics.length) addWebPictures(bubble, webPics);
  setCursorMode('idle'); if (webPics.length) mascotCelebrate();
  track('feature', 'web-picture');
  return true;
}
// (v340) a picture she made is kept on this device (it is too big to keep with the chat), so it is still there when you come back
const PIC_DB = 'cassie-pictures';
const picDb = () => new Promise((ok, no) => { const r = indexedDB.open(PIC_DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('pics'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function picSave(src) {
  if (!src || !/^(data|blob):/.test(src)) return undefined;
  const data = /^blob:/.test(src) ? await fetch(src).then((r) => r.blob()) : src;
  const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), db = await picDb();
  await new Promise((ok, no) => { const t = db.transaction('pics', 'readwrite'); t.objectStore('pics').put(data, id); t.oncomplete = ok; t.onerror = () => no(t.error); });
  return id;
}
async function picLoad(id) {
  const db = await picDb();
  const v = await new Promise((ok, no) => { const r = db.transaction('pics').objectStore('pics').get(id); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  return v instanceof Blob ? URL.createObjectURL(v) : v || null;
}

// Make the picture and post it as Cassie's reply (also used when the chat model
// answers a picture request with [[IMAGE: …]] instead of drawing ASCII art).
async function pictureReply(subject, typingBubble) {
  track('feature', 'image');
  // never send "the answer" or "it" to the picture maker as words: it would invent something
  const bare = String(subject || '').trim();
  if (ANSWER_SUBJECT_RE.test(bare) || PRONOUN_SUBJECT_RE.test(bare)) subject = imageSubjectFromChat() || bare;
  // (v340) a person, a character, or anyone at all: real pictures from the web, never one she makes up (every way in: asked for, or her own answer's picture)
  if (await webPictureReply(subject, typingBubble)) return;
  setTypingStatus(typingBubble, 'Making your picture…');
  sendBtn.disabled = true;
  const home = replyHome(typingBubble);
  try {
    const { src, keep, gemini } = await generateImage(subject);
    const gone = !home.here();
    typingBubble.remove();
    if (gone) { setCursorMode('idle'); const imageId = keep ? undefined : await picSave(src).catch(() => undefined); home.away({ role: 'assistant', content: `[I made a picture of: ${subject}]`, display: `Here’s your picture of ${subject}.`, image: keep ? src : undefined, imageId }); return; } // (v318; v340: kept on this device)
    const caption = `Here’s your picture of ${subject}.` + (gemini && geminiPicNote ? ' ' + geminiPicNote : '');
    const bubble = renderMessage('assistant', caption);
    addImageToBubble(bubble, src, { download: true, name: imageFileName(subject) });
    // free-service links are stable, so the picture comes back when the chat reopens
    const imageId = keep ? undefined : await picSave(src).catch(() => undefined); // (v340: kept on this device, so it is still there after you leave and come back)
    state.messages.push({ role: 'assistant', content: `[I made a picture of: ${subject}]`, display: caption, image: keep ? src : undefined, imageId });
    save();
    setCursorMode('idle');
    mascotCelebrate();
  } catch (err) {
    const gone = !home.here();
    typingBubble.remove();
    if (gone) { setCursorMode('idle'); return; }
    renderError(err, () => pictureReply(subject, renderTyping()), 'picture_failed');
    setCursorMode('idle');
  } finally {
    sendBtn.disabled = false;
  }
}

/* ---------- research (OpenAlex) + web source-checking (Gemini) ---------- */

// Reconstruct an OpenAlex abstract from its inverted index.
function reconstructAbstract(inv) {
  if (!inv) return '';
  const words = [];
  for (const [w, positions] of Object.entries(inv)) {
    for (const pos of positions) words[pos] = w;
  }
  return words.filter(Boolean).join(' ');
}

// Search real academic papers via OpenAlex (free, no key, CORS-enabled).
async function searchOpenAlex(query, n = 8) {
  const email = (state.email && state.email.includes('@')) ? state.email : 'cassie-study-app@example.com';
  const url = `https://api.openalex.org/works?search=${encodeURIComponent(query)}`
    + `&per-page=${n}&sort=relevance_score:desc&mailto=${encodeURIComponent(email)}`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error('Could not reach the research database (OpenAlex).');
  const data = await res.json();
  return (data.results || []).map((w) => ({
    title: (w.title || 'Untitled').trim(),
    year: w.publication_year || '',
    authors: (w.authorships || []).map((a) => a.author && a.author.display_name).filter(Boolean),
    venue: (w.primary_location && w.primary_location.source && w.primary_location.source.display_name) || '',
    url: w.doi || (w.open_access && w.open_access.oa_url) || (w.primary_location && w.primary_location.landing_page_url) || w.id || '',
    cited: w.cited_by_count || 0,
    abstract: reconstructAbstract(w.abstract_inverted_index).slice(0, 700),
    // for the citation export (cite.js): the paper's own details
    doi: w.doi || '', type: w.type || '',
    volume: (w.biblio && w.biblio.volume) || '', issue: (w.biblio && w.biblio.issue) || '',
    firstPage: (w.biblio && w.biblio.first_page) || '', lastPage: (w.biblio && w.biblio.last_page) || '',
  }));
}

function authorsShort(list) {
  if (!list.length) return 'Unknown author';
  if (list.length <= 3) return list.join(', ');
  return list.slice(0, 3).join(', ') + ', et al.';
}

async function runResearch(topic) {
  topic = (topic || '').trim();
  if (!topic) { promptInput.placeholder = 'Type a topic first, then tap Research…'; promptInput.focus(); return; }
  taskOutfit = 'graduate'; dressCassie(); track('feature', 'research'); trackWords(topic);
  if (!canChat()) {
    openSettings();
    detourToElement(groqKeyInput, { click: true, resumeAfter: 1200 });
    renderMessage('assistant', 'Add a free Groq or Gemini key in Settings first, then I can research for you.');
    return;
  }
  state.messages.push({ role: 'user', content: `Research: ${topic}` });
  touchChat();
  save();
  renderMessage('user', `Research: ${topic}`);
  promptInput.value = '';
  autoGrow();

  setCursorMode('thinking');
  botMood('searching');
  let typing = renderTyping();
  let papers;
  try {
    papers = await searchOpenAlex(topic, 8);
  } catch (e) {
    typing.remove();
    renderMessage('assistant', CassieErrors.say('research_unreachable')).classList.add('error');
    botMood('puzzled', 3000); setCursorMode('idle');
    return;
  }
  typing.remove();
  if (!papers.length) {
    const msg = `I couldn't find papers for "${topic}". Try broader or different keywords (e.g. the main concept plus the field).`;
    state.messages.push({ role: 'assistant', content: msg });
    save();
    renderMessage('assistant', msg);
    botMood('puzzled', 3000); setCursorMode('idle'); // (she couldn't find any)
    return;
  }

  // List of real papers (with clickable links + a Google Scholar link).
  const scholar = 'https://scholar.google.com/scholar?q=' + encodeURIComponent(topic);
  let listMd = `**Found ${papers.length} real papers on "${topic}".** [Open this search in Google Scholar](${scholar})\n\n`;
  papers.forEach((p, i) => {
    listMd += `${i + 1}. **${p.title}** (${p.year || 'n.d.'}). ${authorsShort(p.authors)}.`;
    if (p.venue) listMd += ` *${p.venue}*.`;
    if (p.cited) listMd += ` Cited ${p.cited}×.`;
    if (p.url) listMd += ` [link](${p.url})`;
    listMd += '\n';
  });
  const citeList = papers.map(({ abstract, cited, ...p }) => p); // the details a citation needs
  state.messages.push({ role: 'assistant', content: listMd, papers: citeList });
  save();
  const listBubble = renderMessage('assistant', listMd);
  if (listBubble && window.CassieCite) listBubble.appendChild(window.CassieCite.bar(citeList, { track }));

  // Grounded RRL synthesis — model may use ONLY these sources.
  const sources = papers.map((p, i) =>
    `[${i + 1}] ${p.authors.join(', ') || 'Unknown'} (${p.year || 'n.d.'}). ${p.title}. ${p.venue || 'n.p.'}.`
    + (p.abstract ? `\nAbstract: ${p.abstract}` : '')).join('\n\n');
  const style = state.citationStyle || 'APA';
  const prompt = `You are helping a student write the Review of Related Literature (RRL) for a thesis on "${topic}". `
    + `Using ONLY the sources listed below, write a well-organized RRL:\n`
    + `- Synthesize by theme (group related findings; do not just summarize each paper one by one).\n`
    + `- Use in-text citations in ${style} style, referring ONLY to these sources.\n`
    + `- Note common findings, disagreements, and any research gap relevant to the topic.\n`
    + `- End with a "References" section in ${style} format, built from the details provided.\n`
    + `Do NOT invent any source, author, year, or finding that is not in the list. If a detail is missing, leave it out rather than guessing.\n\n`
    + `SOURCES:\n${sources}`;

  setCursorMode('thinking');
  typing = renderTyping();
  try {
    const reply = await askCassie([{ role: 'user', content: prompt }]);
    typing.remove();
    state.messages.push({ role: 'assistant', content: reply });
    touchChat();
    save();
    const bubble = renderMessage('assistant', reply);
    addTextDownload(bubble, reply);
    botMood('done', 1600); setCursorMode('idle'); // (the answer is ready: a centred smile, then idle)
  } catch (err) {
    typing.remove();
    renderError(err);
    setCursorMode('idle');
  }
}

// Ask Gemini with Google Search grounding — returns { text, sources }.
async function askGeminiGrounded(q) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${(await geminiModels())[0]}:generateContent`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': state.geminiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: buildSystemPrompt() }] },
      contents: [{ role: 'user', parts: [{ text: q }] }],
      tools: [{ google_search: {} }],
    }),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch (e) { /* ignore */ }
    if (isRateLimited(res.status, detail)) throw friendlyError(CassieErrors.say('search_busy'));
    throw new Error(detail || `Request failed (${res.status})`);
  }
  const cand = (await res.json()).candidates?.[0];
  const text = (cand?.content?.parts || []).map((p) => p.text || '').join('').trim();
  const chunks = cand?.groundingMetadata?.groundingChunks || [];
  const seen = new Set();
  const sources = [];
  chunks.forEach((c) => {
    const uri = c.web && c.web.uri;
    if (uri && !seen.has(uri)) { seen.add(uri); sources.push({ title: (c.web.title || uri), uri }); }
  });
  return { text: text || '(no response)', sources };
}

// No Gemini key of their own: Cassie's server searches (its key; a few a day, see /web on the server)
async function askServerWeb(q) {
  let res;
  try { res = await fetch(SERVER + '/web', { method: 'POST', headers: chatHeaders(), body: JSON.stringify({ q, uid: installId(), system: buildSystemPrompt() }) }); }
  catch (e) { throw friendlyError(CassieErrors.say('network')); }
  let d = {};
  try { d = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok) throw friendlyError((d.error && d.error.message) || CassieErrors.say('unknown'));
  return { text: d.text || '(no response)', sources: Array.isArray(d.sources) ? d.sources : [] };
}
// Under an answer about the real world or something recent (a show, the news, a price, a person),
// or one where Cassie says she isn't sure: one tap to look it up on the web. Never searches by itself.
const WEB_ASK_RE = /\b(movies?|films?|series|shows?|drama|k-?drama|episodes?|seasons?|netflix|anime|actors?|actress|singers?|celebrit(y|ies)|news|latest|recent(ly)?|today|this (week|month|year)|current(ly)?|prices?|how much|stocks?|weather|scores?|won|elections?|president|released?|release date|20[2-9]\d|who is)\b/i;
const WEB_UNSURE_RE = /\b(don'?t|do not) have (reliable|up[- ]to[- ]date|current|recent)|can'?t (browse|access the (web|internet))|my (knowledge|training)|as of my\b/i;
function webChip(bubble, question, reply) {
  if (!state.geminiKey && !SERVER) return;
  if (!WEB_ASK_RE.test(question) && !WEB_UNSURE_RE.test(reply)) return;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'web-chip';
  b.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>Search the web';
  b.addEventListener('click', () => { b.remove(); runWebCheck(question); });
  bubble.appendChild(b);
}

async function runWebCheck(text) {
  text = (text || '').trim();
  if (!text) { promptInput.placeholder = 'Type a question first, then tap Web…'; promptInput.focus(); return; }
  taskOutfit = 'graduate'; dressCassie(); track('feature', 'web'); trackWords(text);
  if (!state.geminiKey && !SERVER) {
    openSettings();
    detourToElement(geminiKeyInput, { click: true, resumeAfter: 1200 });
    renderMessage('assistant', 'Web fact-checking uses Google Gemini’s search. Add your free Gemini key in Settings (the images key) to turn it on.');
    return;
  }
  state.messages.push({ role: 'user', content: text });
  touchChat();
  save();
  renderMessage('user', text);
  promptInput.value = '';
  autoGrow();

  setCursorMode('thinking');
  botMood('searching');
  const typing = renderTyping();
  try {
    const { text: answer, sources } = state.geminiKey ? await askGeminiGrounded(text) : await askServerWeb(text);
    typing.remove();
    let out = answer;
    if (sources.length) {
      out += '\n\n**Sources**\n';
      sources.slice(0, 6).forEach((s, i) => { out += `${i + 1}. [${s.title}](${s.uri})\n`; });
    }
    state.messages.push({ role: 'assistant', content: out });
    touchChat();
    save();
    const bubble = renderMessage('assistant', out);
    addTextDownload(bubble, out);
    botMood('done', 1600); setCursorMode('idle'); // (the answer is ready: a centred smile, then idle)
  } catch (err) {
    typing.remove();
    renderError(err);
    setCursorMode('idle');
  }
}

if (researchBtn) {
  researchBtn.addEventListener('click', () => runResearch(promptInput.value));
}
if (webBtn) {
  webBtn.addEventListener('click', () => runWebCheck(promptInput.value));
}

/* ---------- files handed over by the Cassie browser extension ----------
   On a PDF / Google Doc / Slides tab the extension's "Make a reviewer" button
   opens this app and passes the file in. We attach it and start the reviewer straight away.
   (v316) The app asks the extension for it through Chrome's own extension messaging, which
   proves the answer comes from the extension; nothing is taken from window messages, which any
   script on the page could send. No key ever comes this way, and only a reviewable file of a
   sane size is taken. */
const EXT_FILE_TYPES = /^(application\/pdf|text\/plain|text\/markdown|image\/(png|jpeg|webp|gif)|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|presentationml\.presentation))$/;
async function importExtensionFile(d) {
  if (!d || typeof d.base64 !== 'string' || !d.base64 || d.base64.length > 30e6 || !/^[A-Za-z0-9+/=\s]+$/.test(d.base64.slice(0, 2000))) return;
  const guess = (n) => ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' })[String(n || '').toLowerCase().split('.').pop()] || 'image/png';
  const raw = d.mime === 'image/*' ? guess(d.name) : d.mime; // (the extension says image/* when the page did not say which)
  const mime = typeof raw === 'string' && EXT_FILE_TYPES.test(raw) ? raw : null;
  if (!mime) { renderMessage('assistant', CassieErrors.say('tab_file')); return; }
  const name = String(d.name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 120) || 'file';
  try {
    const bin = atob(d.base64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], name, { type: mime });
    const ok = await attachFile(file);
    if (ok && typeof d.prompt === 'string' && d.prompt.trim()) handleSend(d.prompt.slice(0, 2000));
  } catch (err) {
    renderMessage('assistant', CassieErrors.say('tab_file'));
  }
}

/* ---------- what was asked in the Chrome extension shows up here too ----------
   The bridge script hands over the extension's history (highlights, snips, pasted
   pictures, page questions). Each page gets one chat per day, "From Chrome · …". */
const EXT_KIND = { snip: 'Snip', paste: 'Pasted picture', photo: 'Photo', page: 'About this page', board: 'Board' };
function extItemId(it) { return String(it.id || ('h' + (it.ts || 0) + ':' + String(it.q || '').slice(0, 24))); }
function importExtensionHistory(items) {
  const seen = new Set(Array.isArray(state.extSeen) ? state.extSeen : []);
  const fresh = items
    .filter((it) => it && typeof it === 'object' && (it.q || it.a) && !seen.has(extItemId(it)))
    .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  if (!fresh.length) return 0;
  let touchedCurrent = false;
  for (const it of fresh) {
    seen.add(extItemId(it));
    let page = '', host = '';
    try { const u = new URL(it.url); page = u.origin + u.pathname; host = u.hostname.replace(/^www\./, ''); } catch (e) { /* no page */ }
    const key = `ext|${new Date(it.ts || Date.now()).toDateString()}|${page}`;
    let chat = state.chats.find((c) => c.extKey === key);
    if (!chat) {
      chat = makeChat();
      chat.extKey = key;
      const name = String(it.title || host || 'a web page').replace(/\s+/g, ' ').trim();
      chat.title = `From Chrome · ${name.length > 34 ? name.slice(0, 34) + '…' : name}`;
      state.chats.push(chat);
    }
    const q = String(it.q || '').trim() || EXT_KIND[it.kind] || 'Question';
    const label = EXT_KIND[it.kind] && !q.startsWith(EXT_KIND[it.kind]) ? `${EXT_KIND[it.kind]}: ${q}` : q;
    const userMsg = { role: 'user', content: label };
    if (typeof it.image === 'string' && it.image.startsWith('data:image/')) userMsg.image = it.image;
    chat.messages.push(userMsg, { role: 'assistant', content: String(it.a || '') });
    chat.updatedAt = Math.max(chat.updatedAt || 0, it.ts || Date.now());
    if (chat.id === state.currentId) touchedCurrent = true;
  }
  state.extSeen = [...seen].slice(-600);
  save();
  renderChatList();
  if (touchedCurrent) renderHistory();
  islandShow('done', fresh.length === 1 ? '1 answer from Chrome added' : `${fresh.length} answers from Chrome added`, 3200);
  return fresh.length;
}
// (v316) what the extension has for this app, asked through Chrome's extension messaging: Chrome checks
// that this is Cassie's own site, and only the extension can answer. The extension's id comes from its
// bridge script (a copy installed from the zip has its own), else the Web Store's.
const CASSIE_STORE_EXT = 'hnafgijhojdheggkcjliffbgpdhikbpj';
let extPulling = false;
function extAsk(id, msg) {
  return new Promise((res) => { try { chrome.runtime.sendMessage(id, msg, (r) => { void chrome.runtime.lastError; res(r || null); }); } catch (e) { res(null); } });
}
async function extPull() {
  if (extPulling || !(window.chrome && chrome.runtime && chrome.runtime.sendMessage)) return;
  extPulling = true;
  try {
    const ids = [document.documentElement.dataset.cassieExtId, CASSIE_STORE_EXT].filter((x, i, a) => /^[a-p]{32}$/.test(x || '') && a.indexOf(x) === i);
    for (const id of ids) {
      const r = await extAsk(id, { type: 'CASSIE_PULL' });
      if (!r) continue;
      if (r.file && r.file.base64) { extAsk(id, { type: 'CASSIE_TAKEN' }); await importExtensionFile(r.file); }
      if (Array.isArray(r.history) && r.history.length) { try { importExtensionHistory(r.history.slice(0, 100)); } catch (err) { /* a bad item never breaks the app */ } }
      break;
    }
  } finally { extPulling = false; }
}
document.addEventListener('cassie-ext-ready', () => { extPull(); }); // (a nudge from the bridge, with no data in it)
document.documentElement.dataset.cassieReady = '1';
setTimeout(extPull, 0); setTimeout(extPull, 1500); setTimeout(extPull, 4000); // (the extension may still be keeping the file when the app opens)

/* ---------- the student's drawing board ---------- */
const prefersDark = () => isDark();

// Put a picture (e.g. the student's sketch) into the composer as an attachment.
function attachDataUrl(dataUrl, prompt) {
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    const jpg = c.toDataURL('image/jpeg', 0.88);
    addAttachment({ kind: 'image', name: 'Board', status: 'ready', image: { mimeType: 'image/jpeg', base64: jpg.split(',')[1], dataUrl: jpg } });
    if (prompt && !promptInput.value.trim()) promptInput.value = prompt;
    autoGrow();
    promptInput.focus();
  };
  img.src = dataUrl;
}

// (v281) a board with something on it, when it closes: its picture stays on this device, and Jump back in lists it
function boardLeft(sess, opts) {
  try {
    if (!sess || !(sess.strokeCount() > 0 || (sess.pictures && sess.pictures().length))) return;
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 1100 / Math.max(img.width, img.height)), c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      try { localStorage.setItem(BOARD_LAST, c.toDataURL('image/jpeg', 0.82)); } catch (e) { /* no room: the list still says it */ }
    };
    img.src = sess.snapshot();
    recentWork({ kind: 'board', id: 'board', title: opts.title || 'Your board' });
  } catch (e) { /* a board that can't be pictured is still closed */ }
}
function openSketch(opts = {}) {
  if (!window.CassieSketch) return;
  deskCloseOthers('board');
  document.documentElement.classList.add('board-open'); // (style.css: the cards behind stop blurring while the board is up)
  const sess = window.CassieSketch.open({
    onClose: () => { document.documentElement.classList.remove('board-open'); boardLeft(sess, opts); },
    title: opts.title || 'Your board',
    dark: opts.dark != null ? opts.dark : prefersDark(),
    image: opts.image || null,
    note: opts.note || null,
    checkLabel: 'Send to Cassie',
    onCheck: (png) => {
      window.CassieSketch.close();
      attachDataUrl(png, 'Check my work on this board. What did I get right, and what should I fix?');
      return '';
    },
    askPlaceholder: 'Ask Cassie, or tell her what to draw (e.g. “graph y = x² − 4”)',
    onAsk: (png, q, parts) => askBoard(png, q, parts),
    hear: boardHear(),
    ...boardDecks(),
    extra: SERVER && !opts.noRoom ? [{ label: 'Study together', title: 'Start a study room: classmates join with a code, draw, chat, quiz each other and study flashcards together', onClick: () => openRoomChooser() }] : [],
  });
}

/* ---------- Study rooms: one board, drawn on together ----------
   Someone starts a room and gets a 6-letter code (and a link). Classmates join with it and
   everyone's drawing shows on everyone's board, about a second later. Each student can still
   ask Cassie about the board. Rooms last a day; only drawings are shared. */
let roomLive = null;
const roomName = () => ((state.profile && state.profile.name) || 'Classmate').split(/\s+/)[0].slice(0, 30);
async function roomCall(path, body) {
  const r = await fetch(SERVER + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uid: installId(), name: roomName(), ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || CassieErrors.say('room_unavailable')), { gone: !!d.gone, full: !!d.full, friendly: !!d.error, code: d.code || '', status: r.status });
  return d;
}
function openRoomChooser(prefill = '') {
  if (!SERVER) { renderMessage('assistant', 'Study rooms need Cassie’s server, which isn’t set up on this copy of Cassie.'); return; }
  document.querySelector('.room-dlg')?.remove();
  const el = document.createElement('div');
  el.className = 'room-dlg';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Study room');
  el.innerHTML = `<div class="room-card">
      <button type="button" class="room-x" aria-label="Close">×</button>
      <h2>Study together</h2>
      <p>Start a study room and share the code, up to 12 classmates, each at home: draw on the same board, chat, ask Cassie for everyone, study shared flashcards, take a group quiz and pin notes, live.</p>
      <button type="button" class="room-go main" data-room="new">Start a room</button>
      <form class="room-join"><input name="code" maxlength="6" placeholder="Have a code? e.g. K7M2QX" autocomplete="off" autocapitalize="characters" value="${escapeHtml(prefill)}"><button type="submit" class="room-go">Join</button></form>
      <p class="room-err" hidden></p>
      <p class="room-fine">Rooms last a day. What you share in a room, drawings, sticky notes, cards, messages, and where your pointer is on the board, everyone in it sees. Be kind, it’s a study room.</p>
    </div>`;
  document.body.appendChild(el);
  const err = el.querySelector('.room-err');
  const fail = (e) => { err.hidden = false; err.textContent = CassieErrors.explain(e, 'room_unavailable'); el.querySelectorAll('button').forEach((b) => { b.disabled = false; }); };
  const joinForm = el.querySelector('.room-join');
  const check = CassieErrors.form(joinForm, { code: (v) => (String(v).toUpperCase().replace(/[^A-Z0-9]/g, '').length !== 6 ? 'room_code' : '') });
  el.querySelector('.room-x').addEventListener('click', () => el.remove());
  el.addEventListener('click', (e) => { if (e.target === el) el.remove(); });
  el.querySelector('[data-room="new"]').addEventListener('click', async (e) => {
    const done = busyButton(e.currentTarget, 'Making the room…');
    try { const d = await roomCall('/room/create', { title: `${roomName()}’s study room` }); el.remove(); track('feature', 'room:create'); startRoom(d.code, d.title); } catch (x) { done(); fail(x); }
  });
  el.querySelector('.room-join').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = String(new FormData(e.target).get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    err.hidden = true;
    if (!check.check()) return;
    const done = busyButton(e.target.querySelector('button[type=submit], button:not([type])'), 'Joining…');
    try { const d = await roomCall('/room/join', { code }); el.remove(); track('feature', 'room:join'); startRoom(d.code, d.title); } catch (x) { done(); fail(x); }
  });
  setTimeout(() => el.querySelector(prefill ? '.room-join input' : '[data-room="new"]').focus(), 30);
}
// Flashcards for the board: your own decks, or a deck Cassie writes on a topic
function boardDecks() {
  return {
    name: roomName(),
    premium: PREMIUM,
    decks: () => { const m = new Map(); (state.cards || []).forEach((c) => { if (!m.has(c.deck)) m.set(c.deck, []); m.get(c.deck).push({ f: c.f, b: c.b }); }); return [...m.entries()].map(([name, cards]) => ({ name, cards })); },
    makeCards: async (topic) => {
      const p = state.profile || {};
      const level = [p.grade, p.level].filter(Boolean).join(' ') || 'high school';
      const reply = await askCassie([{ role: 'user', content: `Write 8 flashcards about "${topic}" for a ${level} student. The front is a short question or term; the back is the answer in one short sentence. Reply with ONLY a JSON array, no other text: [{"f": "front", "b": "back"}]` }]);
      const t = String(reply || ''), i = t.indexOf('['), j = t.lastIndexOf(']');
      if (i < 0 || j <= i) return [];
      try { track('feature', 'board-cards'); return JSON.parse(t.slice(i, j + 1)).filter((c) => c && c.f && c.b).slice(0, 16).map((c) => ({ f: String(c.f), b: String(c.b) })); } catch (e) { return []; }
    },
  };
}
// a quiz for the whole room: Cassie writes 5 multiple-choice questions as data
const roomQuiz = (topic) => quizQuestions(topic, 5);
// a multiple-choice quiz as data (the study room's quiz, and Quiz me inside Labs and the 3D views)
async function quizQuestions(topic, n = 5) {
  const p = state.profile || {};
  const level = [p.grade, p.level].filter(Boolean).join(' ') || 'high school';
  const reply = await askCassie([{ role: 'user', content: `Write a ${n}-question multiple-choice quiz about "${topic}" for a ${level} student. Each question has 4 options and exactly one right answer; the wrong options should be believable. Reply with ONLY a JSON array, no other text: [{"q": "question", "o": ["option A", "option B", "option C", "option D"], "a": 0, "why": "one short sentence on why the answer is right"}], "a" is the index (0 to 3) of the right option.` }]);
  const s = noDashes(reply || ''), i = s.indexOf('['), j = s.lastIndexOf(']');
  if (i < 0 || j <= i) return [];
  try {
    return JSON.parse(s.slice(i, j + 1)).filter((q) => q && q.q && Array.isArray(q.o) && q.o.length >= 2 && Number.isInteger(+q.a) && +q.a < q.o.length).slice(0, Math.max(n, 1)).map((q) => ({ q: String(q.q), o: q.o.map(String), a: +q.a, why: String(q.why || '') }));
  } catch (e) { return []; }
}
async function startRoom(code, title) {
  if (!window.CassieSketch) return;
  if (roomLive) roomLive.stop();
  const me = installId();
  const R = { code, title, since: 0, queue: [], timer: 0, stopped: false, fails: 0, members: [] };
  roomLive = R;
  R.stop = () => { R.stopped = true; clearTimeout(R.timer); document.removeEventListener('visibilitychange', R.wake); if (roomLive === R) roomLive = null; };
  const link = `${location.origin}${routeOn() ? '/app' : location.pathname}?room=${code}`;
  await window.CassieSketch.open({
    title: `${title} · ${code}`,
    dark: false, // everyone sees the same page
    checkLabel: 'Send to Cassie',
    onCheck: (png) => { attachDataUrl(png, 'Check our work on this study-room board. What did we get right, and what should we fix?'); return ''; },
    askPlaceholder: 'Ask Cassie about the board (only you see her answer)',
    onAsk: (png, q, parts) => askBoard(png, q, parts),
    hear: boardHear(),
    ...boardDecks(),
    room: { me, name: roomName(), send: (op) => { R.queue.push(op); clearTimeout(R.timer); R.timer = setTimeout(tick, 150); } },
    onClose: () => R.stop(),
  });
  const session = window.CassieSketch.session();
  if (!session) { R.stop(); return; }
  // studying together beside the board (study-room.js): chat, Cassie for everyone, shared cards, a quiz, notes, a timer
  const panel = document.querySelector('.csk-panel');
  const study = window.CassieStudy && panel ? window.CassieStudy.attach({
    panel, me, name: roomName(),
    send: (op) => { R.queue.push(op); clearTimeout(R.timer); R.timer = setTimeout(tick, 150); },
    ask: askShown,
    makeQuiz: roomQuiz,
    decks: boardDecks().decks,
    speak: (t) => window.CassieVoice && window.CassieVoice.speak(cleanForSpeech(t), { gender: voiceGender() }),
    // what the room shared, kept after it ends: a deck into your flashcards, the pinned notes as a chat
    keepDeck: (title, cards) => (window.CassieCards ? window.CassieCards.add(cards.map((c) => ({ f: c.f, b: c.b })), title, 'room') : 0),
    keepNotes: (notes) => {
      const c = makeChat();
      c.title = `Study room notes · ${code}`;
      c.messages.push({ role: 'assistant', content: `**Notes from study room ${code}**\n\n` + notes.map((n) => `- ${n.text} *(${n.by})*`).join('\n') });
      c.updatedAt = Date.now();
      state.chats.push(c); save(); renderChatList();
      return true;
    },
    onUnread: (n) => { const b = document.querySelector('[data-room-act="study"]'); if (b) b.textContent = n ? `Study together (${n})` : 'Study together'; },
  }) : null;
  const stopRoom = R.stop;
  R.stop = () => { stopRoom(); if (study) study.destroy(); };
  const banner = (note = '') => {
    const who = R.members.map((m) => `<span>${escapeHtml(m.uid === me ? `${m.name} (you)` : m.name)}</span>`).join('');
    const el = session.setRoom(`<span>Room</span><b>${code}</b><button type="button" class="csk-btn" data-room-act="copy">Copy invite link</button><button type="button" class="csk-btn" data-room-act="check" title="Cassie looks at the whole board, a proof, code, a diagram, and everyone sees her answer">Ask Cassie to check our board</button>${study ? `<button type="button" class="csk-btn primary" data-room-act="study">Study together${study.unread() ? ` (${study.unread()})` : ''}</button>` : ''}${note ? `<span class="csk-room-note">${escapeHtml(note)}</span>` : ''}<span class="csk-who">${who}</span>`);
    const sb = el.querySelector('[data-room-act="study"]');
    if (sb) sb.onclick = () => study.toggle();
    el.querySelector('[data-room-act="check"]').onclick = (e) => groupCheck(e.currentTarget);
    const btn = el.querySelector('[data-room-act="copy"]');
    btn.onclick = () => {
      const txt = `Join my Cassie study room: ${link} (code ${code})`;
      const done = () => { btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = 'Copy invite link'; }, 1600); };
      try { if (navigator.share && matchMedia('(pointer: coarse)').matches) navigator.share({ title: 'Cassie study room', text: txt, url: link }).catch(() => {}); else navigator.clipboard.writeText(txt).then(done, done); } catch (e) { done(); }
    };
  };
  // "Ask Cassie to check our board": she looks at the whole shared board and everyone sees the answer
  async function groupCheck(btn) {
    if (btn.disabled) return;
    const input = document.querySelector('.csk-ask input');
    const typed = input && input.value.trim();
    const q = typed || 'Check our shared board. If it’s maths or a proof, check every step; if it’s code or a diagram of how code fits together, look for bugs and design problems; if it’s a drawing, diagram or notes, say whether it’s right. Say what’s right, what’s wrong, and how to fix it.';
    const was = btn.textContent;
    const lookDone = busyButton(btn, 'Cassie is looking…');
    session.showNote({ reply: 'Cassie is checking the board for everyone…' });
    try {
      const out = await askBoard(session.snapshot(), q, session.parts());
      if (input && typed) input.value = '';
      if (out.draw) session.draw(out.draw);
      const a = String(out.reply || (out.draw ? 'I drew it on the board.' : '')).slice(0, 4000);
      session.showNote({ headline: 'Cassie checked the board (everyone sees this)', reply: a });
      if (study) study.share(typed ? q : 'Check our board', a, { board: 1 });
      track('feature', 'room:check');
    } catch (e) { session.showNote({ reply: errorText(e) }); }
    finally { lookDone(); }
  }
  banner('Connecting…');
  // one check at a time; and back to the tab: check now (a hidden tab only checks every 15 s)
  async function tick() {
    if (R.stopped || R.busy) return;
    R.busy = true;
    try { await poll(); } finally { R.busy = false; }
  }
  R.wake = () => { if (!document.hidden) tick(); };
  document.addEventListener('visibilitychange', R.wake);
  async function poll() {
    if (R.stopped) return;
    clearTimeout(R.timer);
    try {
      if (R.queue.length) {
        // up to 40 steps, and under the server's 200,000 characters a send (a picture is a big step)
        let n = 0, size = 0;
        while (n < Math.min(40, R.queue.length)) { const k = JSON.stringify(R.queue[n]).length; if (n && size + k > 150000) break; size += k; n++; }
        const ops = R.queue.splice(0, n);
        try { await roomCall('/room/ops', { code, ops }); }
        catch (e) { if (e.full) { banner(e.message); } else { R.queue.unshift(...ops); throw e; } }
      }
      // where your pointer is (and your laser's trail) goes along with the check for news
      const here = session.presence && session.presence();
      if (here) R.active = Date.now();
      const r = await fetch(`${SERVER}/room/poll?code=${code}&uid=${encodeURIComponent(me)}&since=${R.since}${here ? `&p=${encodeURIComponent(JSON.stringify(here).slice(0, 3900))}` : ''}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(d.error || 'Lost the room'), { gone: !!d.gone });
      if (d.ops && d.ops.length) {
        R.since = d.ops[d.ops.length - 1].id;
        const isStudy = (o) => o.op && window.CassieStudy && window.CassieStudy.kinds.has(o.op.t);
        if (study) study.receive(d.ops.filter(isStudy), d.now);
        session.remote(d.ops.filter((o) => !isStudy(o)));
        // a classmate asked Cassie to check the board: show it on everyone's board
        const checked = d.ops.filter((o) => o.op && o.op.t === 'share' && o.op.board && o.uid !== me && (d.now || Date.now()) - (o.ts || 0) < 120000).pop();
        if (checked) session.showNote({ headline: `${String(checked.op.n || 'A classmate').slice(0, 30)} asked Cassie to check the board`, reply: String(checked.op.a || '').slice(0, 4000) });
      }
      if (session.others) { session.others(d.here || [], d.members || R.members); if ((d.here || []).some((h) => d.now - h.ts < 3000)) R.active = Date.now(); }
      const names = JSON.stringify(d.members || []);
      if (names !== JSON.stringify(R.members) || R.fails) { R.members = d.members || []; R.fails = 0; if (study) study.members(R.members); banner(); }
      // quicker while people are moving pointers, so cursors and lasers feel live
      // (a hidden tab: every 15 s, which still keeps you in the room: the server drops you after 25 s unseen)
      R.timer = setTimeout(tick, d.more || R.queue.length ? 50 : document.hidden ? 15000 : Date.now() - (R.active || 0) < 4000 ? 450 : 1000);
    } catch (e) {
      if (e.gone) { banner('This room has ended. Save your board with the picture button.'); R.stop(); return; }
      R.fails++;
      banner(R.fails > 2 ? 'Reconnecting…' : '');
      R.timer = setTimeout(tick, Math.min(15000, 1000 * 2 ** Math.min(R.fails, 4)));
    }
  }
  tick();
}
// a link like app.html?room=K7M2QX joins that room
{ const rc = new URLSearchParams(location.search).get('room'); if (rc && /^[A-Za-z0-9]{6}$/.test(rc)) setTimeout(() => {
  roomCall('/room/join', { code: rc.toUpperCase() }).then((d) => { track('feature', 'room:join'); startRoom(d.code, d.title); }).catch(() => openRoomChooser(rc.toUpperCase()));
}, 400); }
// Find the function to graph in what the student wrote: "y = …", "f(x) = …", or a bare
// expression like "x^2(x+6)^3(x-4) graph it".
function equationIn(text) {
  const B = window.CassieBoard;
  if (!B) return '';
  const t = String(text || '');
  const eq = B.findEquation(t);
  if (eq) return eq;
  const runs = t.match(/[-+−–0-9xX.^*/×÷()\s√π²³]{3,}/g) || [];
  const cands = runs.map((r) => r.trim()).filter((r) => /x/i.test(r) && /[\d^(²³]/.test(r)).sort((a, b) => b.length - a.length);
  for (const c of cands) {
    try { const n = B.normalize(c); const f = B.compile(n); if ([1.3, 2.7, -1.1].some((v) => isFinite(f(v)))) return n; } catch (e) { /* not maths */ }
  }
  return '';
}
// No AI answered, but the equation is right there: draw the graph anyway.
function graphWithoutBrain(text) {
  const eq = GRAPH_ASK_RE.test(text || '') && equationIn(text);
  if (!eq || !window.CassieBoard) return '';
  const spec = window.CassieBoard.graphSpec(eq);
  return 'I couldn’t reach my brain just now, so here’s the graph on its own. Ask me again in a minute and I’ll explain it.\n\n```cassie-board\n' + JSON.stringify(spec) + '\n```';
}

// The board's "Ask": Cassie answers about the board, and draws on it when asked (or when a
// graph says it best). A blank board isn't sent as a picture.
async function askBoard(png, q, parts) {
  const B = window.CassieBoard;
  const strokes = (parts && parts.strokes) || [];
  const typed = strokes.filter((x) => x.tool === 'text').map((x) => x.text).join('\n').trim();
  const notes = strokes.filter((x) => x.obj === 'note' && x.text).map((x) => `- sticky note${x.n ? ` (${x.n})` : ''}: ${x.text}`);
  const cards = strokes.filter((x) => x.obj === 'card').map((x) => `- flashcard: ${x.f} → ${x.b}`);
  // only typed text on the board: send it as text, no picture needed (exact, and works with any brain)
  const needsPicture = !!(parts && parts.image) || strokes.some((x) => x.tool !== 'text' && !x.obj && x.by !== 'cassie');
  const wrote = (typed ? 'On my board I wrote:\n"' + typed + '"\n' : '') + (notes.length || cards.length ? 'On the board there are also:\n' + notes.concat(cards).slice(0, 60).join('\n') + '\n' : '');
  const prompt = `${needsPicture ? 'This is my board (maybe a picture, maybe my own writing on it). ' : ''}${wrote}${q}\n\nIf I asked you to draw, graph, plot, sketch or show something, or the answer is best shown as a graph, shape or numbered steps, include exactly one cassie-board block: it gets drawn right on my board. Keep your words short (under 120 words).`;
  const image = needsPicture ? { mimeType: 'image/png', base64: String(png).split(',')[1] || '' } : null;
  // (v279) "draw how a heart works", "sketch a volcano", "show me a jet engine in 3D": the same live drawer as the chat,
  // from what is on the board when something is; its finished, named drawing is put on the board as a picture
  if (liveDrawRequest(q) && !equationIn(q + '\n' + typed) && canChat()) { // (a graph of an equation stays the math board's)
    try {
      const first = await liveDrawFirst((typed ? `(On my board I wrote: "${typed.slice(0, 300)}") ` : '') + q, LIVE_3D_RE.test(q), image);
      const shot = first.spec && await (await liveDrawLoad()).snapshot(first.spec);
      if (shot) {
        track('feature', first.spec.mode === '3d' ? 'board-live-3d' : 'board-live-draw');
        const said = [first.spec.intro, ...first.spec.parts.map((x, i) => `${i + 1}. ${x.label}: ${x.say}`), first.spec.summary].filter(Boolean).join('\n');
        return { reply: noDashes(said), picture: shot };
      }
    } catch (e) { /* her usual board answer below */ }
  }
  let reply;
  try { reply = await askCassie([{ role: 'user', content: prompt }], image, { tutor: true }); }
  catch (e) {
    const eq = GRAPH_ASK_RE.test(q) && equationIn(q + '\n' + typed);
    if (eq && B) return { reply: 'I couldn’t reach my brain just now, so I drew the graph on its own. Ask again in a minute for the explanation.', draw: B.graphSpec(eq) };
    reportAuto('board', errorText(e));
    throw e;
  }
  // (v250) a picture request ("draw me a jet"): the model hands it over as [[IMAGE: …]]; make the picture and put it
  // on the board (the same picture maker as the chat), never the marker as words
  const pic = String(reply || '').match(/\[\[\s*IMAGE\s*:\s*([^\]]+)\]\]/i);
  if (pic) {
    const subject = pic[1].trim();
    const words = String(reply).replace(pic[0], '').trim();
    try { const { src } = await generateImage(subject); track('feature', 'board-picture'); return { reply: words || `Here is ${subject.replace(/^(a|an|the)\s+/i, 'a ')}.`, picture: src }; }
    catch (e) { return { reply: CassieErrors.explain(e, 'picture_failed') }; }
  }
  const { clean, boards } = B ? B.extract(reply) : { clean: reply, boards: [] };
  let draw = boards[0];
  if (!draw && B && GRAPH_ASK_RE.test(q)) { const eq = equationIn(q + '\n' + typed) || B.findEquation(reply); if (eq) draw = B.graphSpec(eq); }
  track('feature', draw ? 'board-draw' : 'board-ask');
  return { reply: clean, draw };
}

// Turn one of Cassie's chat boards (graph canvas or shape drawing) into a picture.
function boardToImage(boardEl) {
  return new Promise((resolve) => {
    const canvas = boardEl.querySelector('.cb-canvas-wrap canvas');
    if (canvas) { resolve(canvas.toDataURL('image/png')); return; }
    const svgEl = boardEl.querySelector('svg');
    if (!svgEl) { resolve(null); return; }
    const vb = (svgEl.getAttribute('viewBox') || '0 0 260 180').split(/\s+/).map(Number);
    const xml = new XMLSerializer().serializeToString(svgEl);
    const img = new Image();
    img.onload = () => {
      const k = 4, c = document.createElement('canvas');
      c.width = vb[2] * k; c.height = vb[3] * k;
      const x = c.getContext('2d');
      x.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim() || '#fff';
      x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => resolve(null);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  });
}

if (window.CassieBoard) {
  window.CassieBoard.onDraw = async (boardEl, spec) => {
    const image = await boardToImage(boardEl);
    openSketch({ image, title: spec.title ? `Board: ${spec.title}` : 'Your board' });
  };
}
const boardBtn = document.getElementById('board-btn');
if (boardBtn) boardBtn.addEventListener('click', () => { track('feature', 'board'); botMood('drawing', 4000); openSketch(); });

/* ---------- attach / generate wiring ---------- */
attachBtn.addEventListener('click', () => fileInput.click());
// the camera (phones): one snap, and Cassie works through it at once (what you typed goes with it)
const SNAP_ASK = 'Solve this step by step and explain each step. If it is a page of notes or a textbook page, explain it simply and point out what matters most.';
const cameraInput = document.getElementById('camera-input');
document.getElementById('camera-btn').addEventListener('click', () => { track('feature', 'camera'); cameraInput.click(); });
cameraInput.addEventListener('change', async () => {
  const f = cameraInput.files && cameraInput.files[0];
  cameraInput.value = '';
  if (!f) return;
  if (!(await attachFile(f))) return; // (it couldn't be read: the chip says why)
  if (!promptInput.value.trim()) promptInput.value = SNAP_ASK;
  document.getElementById('composer').requestSubmit();
});
fileInput.addEventListener('change', async () => {
  const files = [...(fileInput.files || [])];
  fileInput.value = '';
  for (const f of files) await attachFile(f); // in order, so photo 1 is the first one picked
});

/* (v249) Personal talk with Cassie: tap her and she opens a small chat box of her own, a check-in like a warm,
   supportive teacher or parent. Personal talk only (study questions go to the main chat). She mirrors how the student
   writes (English, Filipino or Taglish; short or long; casual or formal). Free: it never uses the day's questions.
   Kept apart from study: saved only on this device (cassie.talk), never in Recents, search, the plan, memory or cards.
   Safety first: the same care check and crisis lines as the main chat (care.js, numbers checked on NCMH's own site). */
const TALK_KEY = 'cassie.talk', TALK_MAX = 60, TALK_STUDY = '[[STUDY]]';
const talkLoad = () => { try { const m = JSON.parse(localStorage.getItem(TALK_KEY) || '[]'); return Array.isArray(m) ? m : []; } catch (e) { return []; } };
const talkSave = (m) => { try { localStorage.setItem(TALK_KEY, JSON.stringify(m.slice(-TALK_MAX))); } catch (e) { /* storage blocked: the talk still works for now */ } };
const TALK_HELLO = {
  en: ['Hi{n}! How are you, really? How was your day?', 'Hey{n}. I was hoping you would stop by. How are you feeling today?', 'Hi{n}! Before anything else, how are you doing?'],
  tl: ['Hi{n}! Kumusta ka talaga? Kumusta ang araw mo?', 'Uy{n}, buti dumaan ka. Kumusta pakiramdam mo ngayon?', 'Hi{n}! Bago ang lahat, kumusta ka?'],
};
function talkSystem() {
  const p = state.profile || {}, age = +p.age || 0, name = firstName();
  return `You are Cassie, in a private personal check-in with ${name || 'a student'}. This is not a study session. Be like a warm, supportive teacher or parent who truly cares: calm, kind, patient, never preachy.
How you talk:
- Mirror how the student writes: the same language (English, Filipino or Taglish), about the same length, and casual if they are casual. Keep replies short: 1 to 4 sentences.
- Listen first. Name what they seem to feel, then encourage or ask. Ask at most one gentle question at a time. Never lecture, and never list advice unless they ask for it. Celebrate small wins.
- Personal talk only: feelings, stress, motivation, sleep, rest, school pressure, family, friends, their day.
- If they ask a study or homework question, do not answer it here. Say in one short, kind line that you would love to help with that in the main chat, then end your reply with ${TALK_STUDY}
- You are not a therapist or a doctor. Never diagnose, never name a condition, never give medical advice. If something feels heavy or keeps coming back, gently encourage them to talk to someone they trust: a parent, a teacher or the guidance counselor.
- If they say someone is hurting them, or they are not safe at home or anywhere: stay calm and warm, say it is not their fault, and encourage them to go to a safe place and tell a trusted adult right away.
- No emojis. No dashes. No markdown headings or lists.${age && age < 18 ? `\nThey are ${age}: use simple, gentle words, and when something is heavy, suggest telling a trusted adult (a parent, a teacher or the guidance counselor).` : ''}${window.CassieCare ? `\n\n${window.CassieCare.INSTRUCTION}` : ''}`;
}
async function talkAsk(hist) {
  const messages = [{ role: 'system', content: talkSystem() }, ...hist.slice(-20).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') }))];
  if (SERVER && serverClaude) { try { const t = await serverChat(messages, { brain: 'claude', maxTokens: 500 }); if (t) return t; } catch (e) { /* the usual brain below */ } }
  if (!canChat()) throw new Error('Add your Groq API key in Settings first.');
  return groqChat(messages, { model: state.groqModel, maxTokens: 500, rotate: true }); // (no q: a personal talk never uses the day's questions)
}
let talkW = null;
function openTalk() {
  if (talkW && talkW.isConnected) { talkW.querySelector('.tk-in').focus(); return; }
  const lang = chatLang(), msgs = talkLoad();
  if (!msgs.length) { const n = firstName(), list = TALK_HELLO[lang]; msgs.push({ role: 'assistant', content: list[Math.floor(Math.random() * list.length)].replace('{n}', n ? ', ' + n : ''), at: Date.now() }); talkSave(msgs); }
  const w = document.createElement('div');
  w.className = 'plus-sheet talk-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'tk-h');
  w.innerHTML = `<div class="plus-card talk-card">
    <div class="tk-head"><button type="button" class="add-x tk-x" aria-label="Close">${addIc('x')}</button><div class="tk-title"><h3 id="tk-h">Just you and Cassie</h3><small>Personal talk. Saved only on this phone.</small></div><span></span></div>
    <div class="tk-log" role="log" aria-live="polite"></div>
    <form class="tk-form"><label class="sr-only" for="tk-in">Message Cassie</label><textarea id="tk-in" class="tk-in" rows="1" maxlength="1500" placeholder="Tell Cassie anything…" enterkeyhint="send"></textarea><button type="submit" class="tk-send icon-btn round primary" aria-label="Send to Cassie"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 21l21-9L2 3v7l15 2-15 2z"/></svg></button></form>
    <button type="button" class="tk-clear">Clear this talk</button>
  </div>`;
  talkW = w;
  const log = w.querySelector('.tk-log'), form = w.querySelector('.tk-form'), input = w.querySelector('.tk-in'), send = w.querySelector('.tk-send');
  const add = (m) => {
    const b = document.createElement('div');
    b.className = 'tk-msg ' + (m.role === 'user' ? 'tk-me' : 'tk-her');
    if (m.care && window.CassieCare) b.appendChild(window.CassieCare.card(m.care.lang, m.care.aiWords));
    else b.textContent = m.content;
    if (m.study) { const go = document.createElement('button'); go.type = 'button'; go.className = 'tk-study'; go.textContent = 'Ask it in the main chat'; go.dataset.q = m.study; b.appendChild(go); }
    log.appendChild(b); log.scrollTop = log.scrollHeight;
    return b;
  };
  msgs.forEach(add);
  const close = () => { w.remove(); talkW = null; document.removeEventListener('keydown', onKey, true); document.documentElement.classList.remove('add-open'); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.addEventListener('click', async (e) => {
    if (e.target === w || e.target.closest('.tk-x')) { close(); return; }
    const st = e.target.closest('.tk-study');
    if (st) { close(); if (onPhoneHome() || !document.documentElement.classList.contains('tab-chat')) { try { window.CassieNative.go('chat'); } catch (er) { /* a computer */ } } promptInput.value = st.dataset.q; promptInput.dispatchEvent(new Event('input')); promptInput.focus(); return; }
    if (e.target.closest('.tk-clear')) {
      if (!(await askSure({ title: 'Clear this talk with Cassie?', text: 'Every message here goes, and this can’t be undone.', yes: 'Clear talk', no: 'Keep talk' }))) return;
      try { localStorage.removeItem(TALK_KEY); } catch (er) { /* */ }
      close(); openTalk();
    }
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim(); if (!text || send.disabled) return;
    input.value = '';
    const all = talkLoad(); const mine = { role: 'user', content: text, at: Date.now() }; all.push(mine); talkSave(all); add(mine);
    // safety first: the words alone can say a student is at risk; then she answers with care and the lines, no AI needed
    const risk = window.CassieCare && window.CassieCare.check(text);
    if (risk) { const m = { role: 'assistant', content: window.CassieCare.reply(risk.lang), care: { lang: risk.lang }, at: Date.now() }; all.push(m); talkSave(all); add(m); return; }
    const done = busyButton(send); const wait = add({ role: 'assistant', content: '…' }); wait.classList.add('tk-wait');
    try {
      let reply = String(await talkAsk(all) || '').trim();
      const care = window.CassieCare && window.CassieCare.fromAI(reply);
      let m;
      if (care) { const lang2 = window.CassieCare.langOf(text); m = { role: 'assistant', content: window.CassieCare.reply(lang2, care.aiWords), care: { lang: lang2, aiWords: care.aiWords }, at: Date.now() }; }
      else {
        const study = reply.includes(TALK_STUDY); reply = noDashes(reply.replace(TALK_STUDY, '').trim()) || 'I am here. Tell me more?';
        m = { role: 'assistant', content: reply, at: Date.now(), ...(study ? { study: text } : {}) };
      }
      wait.remove(); all.push(m); talkSave(all); add(m);
    } catch (er) {
      wait.remove(); const m = add({ role: 'assistant', content: CassieErrors.explain(er, 'network') }); m.classList.add('tk-err');
    } finally { done(); input.focus({ preventScroll: true }); }
  });
  document.body.appendChild(w); document.documentElement.classList.add('add-open');
  setTimeout(() => input.focus({ preventScroll: true }), 50);
}
window.openTalk = openTalk;
/* (v249) One + in the ask box: "Add to your question" holds the camera, photos, files, Talk with Cassie and the model.
   (v271) and Hint, Quiz me, Research and Web: the row of pills above the ask box is gone; their buttons stay, hidden,
   and these rows press them, so a quiz still starts and stops and a hint, research or web answer works as before.
   Each tile or row presses the same button as before (now hidden), so every limit and check still applies. */
const plusBtn = document.getElementById('plus-btn'), photoInput = document.getElementById('photo-input');
const ADD_IC = {
  camera: '<path d="M4 7.5h3l1.6-2.5h6.8L17 7.5h3a1 1 0 0 1 1 1V18a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8.5a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>',
  photos: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-5-5-8.5 8.5"/>',
  files: '<path d="M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3.5V8h4.5M12 17v-6M9.5 13.5 12 11l2.5 2.5"/>',
  talk: '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  model: '<path d="M12 3.5l1.7 4.6 4.6 1.7-4.6 1.7L12 16.1l-1.7-4.6-4.6-1.7 4.6-1.7z"/><path d="M18 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  hint: '<path d="M12 3a6 6 0 0 0-3.6 10.8c.6.5.9 1.1.9 1.8V16h5.4v-.4c0-.7.3-1.3.9-1.8A6 6 0 0 0 12 3z"/><path d="M9.5 19h5M10.5 21.5h3"/>',
  quiz: '<path d="M4 20l1-4L16 5l3 3L8 19z"/><path d="M14 7l3 3"/>',
  research: '<path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.7 2.7 3 6 3s6-1.3 6-3v-5"/><path d="M22 9v5"/>',
  web: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  heart: '<path d="M12 20s-7.5-4.6-9-9.2C2 7.7 4 5 6.9 5c2 0 3.6 1.2 5.1 3 1.5-1.8 3.1-3 5.1-3 2.9 0 4.9 2.7 3.9 5.8C19.5 15.4 12 20 12 20z"/>',
  paste: '<rect x="6" y="4.5" width="12" height="16.5" rx="2"/><path d="M9.5 3h5v3h-5z"/><path d="M9 11h6M9 14.5h6M9 18h3.5"/>',
  go: '<path d="M9 6l6 6-6 6"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>',
};
const addIc = (k) => `<svg class="ic-line" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ADD_IC[k]}</svg>`;
// (the row's other two: Talk, Cassie's heart-to-heart mode, named so it isn't mixed up with Talk with Cassie's voice; and Paste & ask)
const QUICK_ROWS = [['hint', 'hint-btn', 'Hint'], ['quiz', 'quiz-btn', 'Quiz me'], ['research', 'research-btn', 'Research'], ['web', 'web-btn', 'Web'], ['heart', 'talk-btn', 'Heart-to-heart'], ['paste', 'paste-btn', 'Paste & ask']];
function openAddSheet() {
  document.querySelector('.add-sheet')?.remove();
  const cam = document.getElementById('camera-btn'), voice = document.getElementById('voice-btn'), pill = document.getElementById('model-pill');
  const camOk = window.matchMedia('(max-width: 760px)').matches; // (the camera is for phones, as before)
  const w = document.createElement('div');
  w.className = 'plus-sheet add-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'add-h');
  w.innerHTML = `<div class="plus-card add-card">
    <div class="add-head"><button type="button" class="add-x" aria-label="Close">${addIc('x')}</button><h3 id="add-h">Add to your question</h3><span></span></div>
    <div class="add-tiles">${camOk ? `<button type="button" class="add-tile" data-add="camera">${addIc('camera')}<span>Camera</span></button>` : ''}<button type="button" class="add-tile" data-add="photos">${addIc('photos')}<span>Photos</span></button><button type="button" class="add-tile" data-add="files">${addIc('files')}<span>Files</span></button></div>
    ${QUICK_ROWS.filter(([, id]) => document.getElementById(id) && !document.getElementById(id).hidden).map(([k, id, label]) => { const b = document.getElementById(id), on = b.classList.contains('active'), l = k === 'heart' ? label : (b.querySelector('.chip-label') || {}).textContent || label;
      return `<button type="button" class="add-row${on ? ' is-on' : ''}" data-add="${k}" title="${escapeHtml(b.title || '')}"${on ? ' aria-pressed="true"' : ''}>${addIc(k)}<span>${escapeHtml(l)}</span>${on ? '<em>On</em>' : ''}${addIc('go')}</button>`; }).join('')}
    ${voice.hidden ? '' : `<button type="button" class="add-row" data-add="talk">${addIc('talk')}<span>Talk with Cassie</span>${addIc('go')}</button>`}
    <button type="button" class="add-row" data-add="model">${addIc('model')}<span>Model</span><em></em>${addIc('go')}</button>
  </div>`;
  w.querySelector('.add-row[data-add="model"] em').textContent = `${document.getElementById('model-pill-model').textContent}, ${document.getElementById('model-pill-level').textContent}`;
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); plusBtn.setAttribute('aria-expanded', 'false'); document.documentElement.classList.remove('add-open'); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); plusBtn.focus(); } };
  document.addEventListener('keydown', onKey, true);
  w.addEventListener('click', (e) => {
    if (e.target === w || e.target.closest('.add-x')) { close(); return; }
    const b = e.target.closest('[data-add]'); if (!b) return;
    const k = b.dataset.add; close();
    if (k === 'camera') cam.click();
    else if (k === 'photos') photoInput.click();
    else if (k === 'files') attachBtn.click();
    else if (k === 'talk') voice.click();
    else if (k === 'model') pill.click();
    else { const q = QUICK_ROWS.find(([key]) => key === k); if (q) document.getElementById(q[1]).click(); }
  });
  document.body.appendChild(w); document.documentElement.classList.add('add-open');
  plusBtn.setAttribute('aria-expanded', 'true');
  w.querySelector('.add-tile').focus({ preventScroll: true });
}
plusBtn.addEventListener('click', openAddSheet);
// Photos: the same path as Files (each picture is checked and read the same way)
photoInput.addEventListener('change', () => {
  const files = [...(photoInput.files || [])]; photoInput.value = '';
  if (!files.length) return;
  const dt = new DataTransfer(); files.forEach((f) => dt.items.add(f));
  fileInput.files = dt.files; fileInput.dispatchEvent(new Event('change'));
});

// Attach a picture or document to the next message (it joins the others — up to 15 photos and
// 5 files). Its chip shows at once, in order; returns true when it's ready.
async function attachFile(file) {
  attachError = '';
  const a = addAttachment({ kind: 'pending', name: file.name || 'file', status: 'reading', note: `Reading ${file.name || 'your file'}…` });
  let finish;
  a.done = new Promise((ok) => { finish = ok; });
  try { return await attachInto(a, file); }
  catch (e) { a.status = 'error'; a.note = attachError = `Couldn’t open ${file.name}.`; return false; }
  finally { finish(); renderAttachments(); }
}
async function attachInto(a, file) {
  const kind = await sniffKind(file);
  const fail = (msg) => { a.status = 'error'; a.note = msg; attachError = msg; islandShow('oops', msg.length > 60 ? 'Couldn’t attach that' : msg, 2600); botMood('oops', 2600); return false; };
  const others = (k) => attachments.filter((x) => x !== a && x.kind === k && x.status !== 'error').length;

  // Photos / screenshots → picture reading.
  if (kind === 'image' || kind === 'heic') {
    a.kind = 'image';
    if (others('image') >= MAX_PHOTOS) return fail(`Up to ${MAX_PHOTOS} photos at a time. Send these first, then add more.`);
    try {
      a.image = await processImageFile(file);
      a.status = 'ready'; a.note = '';
      const n = readyOf('image').length;
      islandShow('upload', n > 1 ? `Got ${n} photos!` : 'Got your photo!', 2200); botMood('upload', 2200);
      return true;
    } catch (e) {
      // iPhone HEIC photos can't be drawn by most browsers — Gemini can still read them as-is.
      if (kind === 'heic' && state.geminiKey) {
        const base64 = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.readAsDataURL(file); });
        a.image = { mimeType: file.type || 'image/heic', base64, dataUrl: '' };
        a.status = 'ready'; a.note = `Photo (iPhone HEIC) · ${file.name}`;
        return true;
      }
      return fail(CassieErrors.say(kind === 'heic' ? 'heic' : 'photo_unreadable', { name: file.name }));
    }
  }

  // Documents → read the whole thing in the browser.
  a.kind = 'doc';
  if (kind === 'pdf' || kind === 'docx' || kind === 'pptx' || kind === 'txt') {
    if (others('doc') >= MAX_FILES) return fail(`Up to ${MAX_FILES} files at a time. Send these first, then add more.`);
    renderAttachments();
    islandShow('upload', `Opening ${file.name}…`); botMood('upload');
    try {
      const doc = await readDocument(file, kind);
      if (!doc.text && !doc.hasVisuals) return fail(CassieErrors.say('nothing_readable', { name: file.name }));
      a.doc = doc; a.status = 'ready';
      a.note = `${doc.label} · ${file.name}${doc.scanned ? ': scanned, I’ll read the pages as pictures' : ''}`;
      if (!promptInput.value.trim()) promptInput.placeholder = 'What should I do with it? e.g. “Make a reviewer”';
      islandShow('done', `Got it · ${doc.label}`, 2200); botMood('done', 2200);
      return true;
    } catch (e) {
      return fail(`Couldn’t read ${file.name}. Try a PDF, PowerPoint (.pptx), Word (.docx) or a photo.`);
    }
  }
  if (kind === 'legacy-ppt') return fail('That’s an old PowerPoint (.ppt). Open it and Save As .pptx or PDF, then attach it again.');
  if (kind === 'legacy-doc') return fail('That’s an old Word file (.doc). Open it and Save As .docx or PDF, then attach it again.');
  if (kind === 'xlsx') return fail(CassieErrors.say('spreadsheet'));
  return fail(CassieErrors.say('file_kind', { name: file.name }));
}
attachRemove.addEventListener('click', clearAttach);

// (v318) a tap anywhere in the ask box that is not a button puts you in it to type (the empty row under the words too)
composer.addEventListener('mousedown', (e) => {
  if (e.button || e.target === promptInput || e.target.closest('button, a, input, select, label, [role="button"], .attach-list, .attach-chip')) return;
  e.preventDefault(); promptInput.focus();
});
composer.addEventListener('submit', (e) => {
  e.preventDefault();
  // nothing typed yet: Send puts you in the box to type (a tap always does something)
  if (!promptInput.value.trim() && !attachments.length) { promptInput.focus(); return; }
  sendBox();
});

promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendBox();
  }
});

function autoGrow() {
  promptInput.style.height = 'auto';
  promptInput.style.height = Math.min(120, promptInput.scrollHeight) + 'px';
}
promptInput.addEventListener('input', autoGrow);
/* v244: more room for the answers. On a phone, in a chat that has started, while nobody is typing, the ask box is one
   row (the box, the mic and Send) and the quick actions step aside; tapping the box brings the model, camera, attach,
   voice and the quick actions back. A new chat, a quiz, a file waiting or text in the box keeps everything out. */
(function chatRest() {
  const root = document.documentElement, preview = document.getElementById('attach-preview'), comp = document.getElementById('composer');
  let keep = 0;
  const sync = () => {
    const on = root.classList.contains('native') && root.classList.contains('tab-chat') && (state.messages || []).length > 0 && !quizMode
      && document.activeElement !== promptInput && !promptInput.value.trim() && !(preview && !preview.hidden) && Date.now() > keep;
    if (root.classList.contains('chat-rest') !== on) {
      root.classList.toggle('chat-rest', on);
    }
    // (her dock moves with the box: if she sits lower than it now allows, over the box, she goes back up)
    clearTimeout(sync.t); sync.t = setTimeout(() => { try { if (!mascotUserMoved && mascot && mascot.getBoundingClientRect().top > mascotBounds().maxY + 2) restMascot(); } catch (e) { /* she stays */ } }, 250);
  };
  // (a tap on a tool or a quick action: the box loses focus first; it stays open long enough for the tap to land)
  ['pointerdown', 'touchstart'].forEach((t) => [comp, document.getElementById('quick-actions')].forEach((el) => el && el.addEventListener(t, () => { keep = Date.now() + 600; }, { passive: true })));
  promptInput.addEventListener('focus', sync);
  promptInput.addEventListener('input', sync);
  promptInput.addEventListener('blur', () => setTimeout(sync, 650));
  new MutationObserver(() => setTimeout(sync, 0)).observe(chatLog, { childList: true });
  new MutationObserver(() => setTimeout(sync, 0)).observe(root, { attributes: true, attributeFilter: ['class'] }); // (the tab changed; sync only acts on a real change)
  if (preview) new MutationObserver(sync).observe(preview, { attributes: true, attributeFilter: ['hidden'] });
  sync();
})();

/* ---------- tutor quick-actions: Hint & Quiz ---------- */
if (hintBtn) {
  hintBtn.addEventListener('click', () => {
    const text = promptInput.value.trim();
    if (!text) {
      promptInput.placeholder = 'Type your question first, then tap Hint…';
      promptInput.focus();
      return;
    }
    handleSend(text, { mode: 'hint' });
  });
}
/* ---------- Explore 3D: cells you can turn, zoom and tap ----------
   The viewer (explore/cell3d.js, with three.js) only loads when it's opened, so the app
   stays light. Tapping "Ask Cassie" or "Quiz me" in it brings the question back here. */
let exploreMod = null;
/* Ask Cassie and Quiz me inside Labs and the 3D views (labs/helper.js): the same path to Cassie as the
   chat (askCassie), her answers drawn like the chat's, a quiz written as data, missed questions kept
   for "Review my mistakes". */
// Teach me: one decision for a whole lesson (voice.js): Jessica says every step when what's left of her
// voice covers the lesson (plan), otherwise she types the steps and says so once
function lessonVoice() {
  const CV = window.CassieVoice;
  if (!CV || !CV.session) return null;
  const s = CV.session({ gender: voiceGender() });
  return { speak: (t) => s.speak(cleanForSpeech(t)), plan: (t) => s.plan(cleanForSpeech(t)), end: () => s.end() };
}
const IN_LAB = {
  converse: (msgs) => (canChat() ? askCassie(msgs, null, { tutor: true }) : Promise.reject(friendlyError(CassieErrors.say('not_set_up')))),
  format: (node, text) => renderFormatted(node, text),
  makeQuiz: (topic) => (canChat() ? (quizStarted(topic), quizQuestions(topic, 5)) : Promise.reject(friendlyError(CassieErrors.say('not_set_up')))),
  onMark: (q, a, right) => { captureQuizMarks(`[[${right ? 'GOT' : 'MISSED'}: ${q} || ${a}]]`); },
  speak: (t) => window.CassieVoice && window.CassieVoice.speak(cleanForSpeech(t), { gender: voiceGender() }),
};
function labsCss() {
  if (!document.querySelector('link[data-labs-css]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'labs/labs.css?v=22'; l.dataset.labsCss = '1'; document.head.appendChild(l); }
}
// the panel for one 3D view (made when first needed, gone when the view closes)
let help3d = null;
async function help3dFor(view) {
  if (help3d && help3d.view === view) return help3d.h;
  if (help3d) help3d.h.destroy();
  labsCss();
  const { helper } = await import('./labs/helper.js');
  const h = helper({ view: view.root, name: X3D_NAMES[view.kind] ? X3D_NAMES[view.kind].replace(/^The /, 'the ') : 'the 3D model', described: () => describe3d(view), ask: IN_LAB.converse, format: IN_LAB.format, speak: IN_LAB.speak, quiz: IN_LAB.makeQuiz, onMark: IN_LAB.onMark });
  help3d = { view, h };
  return h;
}
function dropHelp3d() { if (help3d) { help3d.h.destroy(); help3d = null; } }
function startQuizOn(topic, how = '') {
  if (!canChat()) { openSettings(); return; }
  quizMode = true; clearFollowups(); quizStarted(topic);
  if (quizBtn) quizBtn.classList.add('active');
  setQuizLabel('Stop quiz');
  dressCassie();
  handleSend(`Quiz me on: ${topic}. ${how ? how + ' ' : ''}Ask the first question.`, {});
}
// the LET, Cassie's way: her own questions written like the board exam's, each one taught step by step after the answer
const LET_QUIZ = 'Make it like the PRC board exam: your own multiple choice questions with four options, often a short classroom situation, one question at a time. Put each choice on its own line (A., B., C., D.) and never show the answer before I answer. After I answer, tell me if I am right and the correct letter, then teach it step by step: why the right answer is right and why each of the others is wrong. Then the next question, laid out the same way.';
// a reviewer the student brings (pasted, a file or a photo): every question answered and taught step by step
const LET_REVIEWER = 'These are questions from my LET reviewer. For each one: tell me the right answer, check it against the answer key if I gave one (say so if the key looks wrong), then teach it step by step: why the right answer is right and why the other choices are wrong. Here they are:';
// ret: { back(), leave() } when it was opened from Labs — closing goes back to Labs, asking Cassie leaves it
// what's on the 3D screen, in words, for Cassie
function describe3d(view) {
  const r = view.root, sheet = r.querySelector('.x3d-sheet');
  const part = sheet && !sheet.hidden ? (sheet.querySelector('h3') || {}).textContent : '';
  const sys = [...r.querySelectorAll('.x3d-sys[aria-pressed="true"]')].map((b) => b.textContent.trim());
  return [`looking at the ${view.kind === 'body' ? 'human body' : view.kind + ' cell'}`, sys.length ? `body systems showing: ${sys.join(', ')}` : '', part ? `the part open now: ${part}` : ''].filter(Boolean).join('; ');
}
let teacher3d = null;
const lessons3d = new Map(); // the body, the animal cell, the plant cell -> where the student stopped a lesson
function stopTeach3d() {
  if (!teacher3d) return;
  const l = teacher3d.lesson();
  if (l) lessons3d.set(teacher3d.kind, l); else lessons3d.delete(teacher3d.kind);
  teacher3d.stop(); teacher3d = null;
}
async function teach3d(view) {
  if (teacher3d && teacher3d.root.isConnected) { stopTeach3d(); return; }
  if (help3d && help3d.view === view && help3d.h.open) help3d.h.close();
  labsCss();
  const { tutor, collectAll } = await import('./labs/tutor.js');
  const body = view.kind === 'body';
  const lab = body
    ? { id: 'body3d', name: 'Human body 3D', subject: 'explore', blurb: 'a real 3D human body', about: 'The chips at the bottom turn each body system on or off (bones, muscles, organs…). Boy or Girl picks the body. "Find a part" searches any part by name. Tap any part on the model to see what it is and does, then Ask Cassie or Quiz me about it. "Look around" turns the body to the front, back or side, and its slider pulls every part apart and sorts it. Drag to turn, pinch or scroll to zoom, two fingers to move.' }
    : { id: view.kind + 'cell', name: view.kind === 'plant' ? 'Plant cell 3D' : 'Animal cell 3D', subject: 'explore', blurb: 'a 3D cell, cut open', about: 'Tap any organelle (or its name in the list at the bottom) to see what it does. Labels shows or hides the names; Cut open shows the inside or the whole cell. The Animal cell and Plant cell tabs at the top switch between the two cells. Drag to turn, pinch or scroll to zoom.' };
  teacher3d = tutor({ view: view.root, lab, collect: collectAll, described: () => describe3d(view),
    ask: askShown,
    speak: (t) => window.CassieVoice && window.CassieVoice.speak(cleanForSpeech(t), { gender: voiceGender() }),
    speaker: lessonVoice,
    hear: canHear() ? hearOnce : null,
    level: [state.profile && state.profile.grade, state.profile && state.profile.level].filter(Boolean).join(' ') });
  teacher3d.kind = view.kind;
  teacher3d.root.querySelector('.tut-x').addEventListener('click', () => stopTeach3d()); // (the lesson is kept: Teach me offers to carry on)
  track('feature', 'teach-' + lab.id);
  if (lessons3d.has(view.kind)) teacher3d.offer(lessons3d.get(view.kind));
  else teacher3d.teach('How do I use this? Teach me from the start.');
}
// the cells and the body are separate views: 'cells' opens the cells on the one last looked at
let lastCell = 'animal';
async function openExplore(cell, ret, system = null) {
  track('feature', 'explore');
  // free: 2 views a week of each (the body, the animal cell, the plant cell); Plus has them always
  const want = cell === 'cells' ? lastCell : ['plant', 'animal', 'body'].includes(cell) ? cell : 'body', seen = new Set();
  const first = free3d(want, seen);
  if (!first) { if (ret) ret.back(); return; }
  try {
    if (!exploreMod) {
      islandShow('reading', 'Opening the 3D cell…');
      exploreMod = await import('./explore/cell3d.js?v=366');
      islandRest();
    }
    if (!exploreMod.supported()) {
      if (ret) ret.leave();
      renderMessage('assistant', CassieErrors.say('webgl'));
      return;
    }
    // Ask Cassie and Quiz me open a panel right here (labs/helper.js): the 3D view stays where it was
    const view = exploreMod.open({
      cell: want,
      allow: (k) => free3d(k, seen),
      onAsk: async (q, about) => { stopTeach3d(); (await help3dFor(view)).ask(q, about && about.part ? `Tell me about the ${String(about.part).toLowerCase()}.` : 'Tell me about this.'); },
      onQuiz: async (topic) => { stopTeach3d(); (await help3dFor(view)).quiz(topic); },
      // Teach me: Cassie tutors here too (labs/tutor.js); Ask Cassie: about what's on the screen
      onTeach: () => teach3d(view),
      onAskHere: async () => { stopTeach3d(); (await help3dFor(view)).ask('Explain what I\'m looking at simply, then ask me one quick question to check I understood.', 'What am I looking at?'); },
      // a short explanation of a tapped part of the body, without leaving the 3D view
      explain: (q) => (canChat() ? askShown(q) : Promise.reject(new Error('no brain'))),
      onClose: () => {
        if (view.kind !== 'body') lastCell = view.kind;
        stopTeach3d();
        lessons3d.clear(); // (a lesson is about the 3D view as it was on screen)
        dropHelp3d();
        if (ret) { ret.back(); return; }
        try { labsBtn && labsBtn.focus(); } catch (e) { /* ignore */ }
      },
    });
    if (ret && ret.opened) ret.opened(); // Labs stayed on screen until now (no flash of the chat)
    if (typeof first === 'string' && view.toast) view.toast(first);
    // (v348) from a body system drawing in the chat: that system alone, the others a tap away
    if (system) (async () => {
      for (let i = 0; i < 60 && !(view.body && view.body.setSystem); i++) await new Promise((r) => setTimeout(r, 250));
      const b = view.body; if (!b || !b.setSystem) return;
      const NAMES = { circulatory: 'circulatory', digestive: 'digestive', nervous: 'nervous', urinary: 'urinary' };
      const chips = [...view.root.querySelectorAll('.x3d-sys')];
      chips.forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.sys === system)));
      chips.forEach((chip) => { const on = chip.dataset.sys === system; if (b.isOn(chip.dataset.sys) !== on) b.setSystem(chip.dataset.sys, on).catch(() => {}); }); // (all at once: a slow one never holds up the rest)
      if (view.toast) view.toast(`The ${NAMES[system] || system} system. Turn the others on with the buttons below.${typeof first === 'string' ? ' ' + first : ''}`);
    })();
  } catch (e) {
    if (ret) ret.back();
    islandShow('oops', 'Couldn’t open 3D', 2600);
    renderMessage('assistant', CassieErrors.say('open_3d_failed'));
  }
}
// a link like app.html?explore=plant (or =cells, =body) opens it straight away
{ const ex = new URLSearchParams(location.search).get('explore'); if (ex) setTimeout(() => openExplore(ex), 300); }

/* ---------- Labs: simulations to play with, then ask Cassie why ----------
   labs/ loads only when opened. "Ask Cassie" in a lab sends what's on its screen right now. */
const labsBtn = document.getElementById('labs-btn');
let labsMod = null;
async function openLabs(lab, more = {}) {
  deskCloseOthers('labs');
  track('feature', 'labs');
  refreshPlan();
  try {
    if (!labsMod) {
      islandShow('reading', 'Opening Learn…');
      labsMod = await import('./labs/labs.js?v=366');
      islandRest();
    }
    labsMod.open({
      lab,
      ...more,
      onOpenLab: (id, name) => recentWork({ kind: 'lab', id, title: name }), // (v281: Jump back in)
      onAsk: (q) => handleSend(q),
      onQuiz: (topic) => startQuizOn(topic),
      // Ask Cassie and Quiz me stay inside the lab
      converse: IN_LAB.converse, format: IN_LAB.format, makeQuiz: IN_LAB.makeQuiz, onMark: IN_LAB.onMark,
      openExplore: (cell, ret) => openExplore(cell, ret),
      premium: PREMIUM,
      // a short hint from Cassie inside the lab, without leaving it
      explain: (q) => (canChat() ? askShown(q) : Promise.reject(new Error('no brain'))),
      // the study tools: your flashcard decks (spaced repetition) and reading your files
      addCards: (list, deck) => (window.CassieCards ? window.CassieCards.add(list, deck, 'labs') : 0),
      openCards: window.CassieCards ? (deck) => window.CassieCards.open(deck) : null,
      decks: () => boardDecks().decks(),
      readFile: async (file) => (await readDocument(file)).text,
      speak: (t) => window.CassieVoice && window.CassieVoice.speak(cleanForSpeech(t), { gender: voiceGender() }),
      speaker: lessonVoice,
      // Teach me (the tutor in a lab): listen to one question, and the student's level
      hear: canHear() ? hearOnce : null,
      level: [state.profile && state.profile.grade, state.profile && state.profile.level].filter(Boolean).join(' '),
      onTeach: (id) => track('feature', 'lab-teach-' + id),
      // the daily puzzles' score board (on Cassie's server)
      scores: SERVER ? scoreCall : null,
      onOpen: (id) => track('feature', 'lab-' + id),
      onClose: () => { try { labsBtn && labsBtn.focus(); } catch (e) { /* ignore */ } },
    });
  } catch (e) {
    // (v347) offline: one calm note, not a new error in the chat on every tap
    const off = isOffline(), say = CassieErrors.say(off ? 'open_labs_offline' : 'open_labs_failed');
    islandShow('oops', off ? 'Learn needs one visit with internet' : 'Couldn’t open Learn', 3200);
    const last = [...chatLog.querySelectorAll('.bubble')].pop();
    if (!last || !last.textContent.includes(say.slice(0, 40))) renderMessage('assistant', say);
  }
}
if (labsBtn) labsBtn.addEventListener('click', () => openLabs(undefined, { section: 'learn' }));
// Games: Labs, opened straight on the games shelf
document.getElementById('games-btn')?.addEventListener('click', () => openLabs(undefined, { section: 'games' }));
async function scoreCall(kind, body = {}) {
  const r = kind === 'today'
    ? await fetch(`${SERVER}/scores/today?day=${encodeURIComponent(body.day || '')}&uid=${encodeURIComponent(installId())}`)
    : await fetch(`${SERVER}/scores/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ uid: installId(), name: roomName() === 'Classmate' ? 'Student' : roomName(), ...body }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'The score board isn’t available right now.');
  return d;
}
// app.html?lab=pendulum opens that lab
{ const lab = new URLSearchParams(location.search).get('lab'); if (lab) setTimeout(() => openLabs(lab), 300); }
{ const ls = new URLSearchParams(location.search).get('lesson'); if (ls === 'let:reviewer' || ls === 'let:practice' || ls === 'let:course') setTimeout(() => goLesson(ls), 400); } // (from the LET page)

if (quizBtn) {
  quizBtn.addEventListener('click', () => {
    if (!canChat()) {
      openSettings();
      detourToElement(groqKeyInput, { click: true, resumeAfter: 1200 });
      renderMessage('assistant', 'Add a free Groq or Gemini key in Settings first, then we can start a quiz.');
      return;
    }
    quizMode = !quizMode; clearFollowups(); // (v274: no pills in a quiz)
    if (quizMode) quizStarted(promptInput.value);
    quizBtn.classList.toggle('active', quizMode);
    dressCassie();
    setQuizLabel(quizMode ? 'Stop quiz' : 'Quiz me');
    if (quizMode) {
      const topic = promptInput.value.trim();
      promptInput.value = '';
      autoGrow();
      handleSend(
        topic
          ? `Quiz me on: ${topic}. Ask the first question.`
          : "Quiz me on what we've been studying (or pick a useful general topic if we haven't). Ask the first question.",
        {}
      );
    } else {
      const saved = (state.mistakes || []).length;
      botMood('proud', 3000); studyMoment('quiz'); // (a quiz finished: Cassie is proud of them)
      renderMessage('assistant', saved
        ? `Quiz stopped. Nice work! I saved ${saved} question${saved === 1 ? '' : 's'} to practise again. Tap “Review my mistakes” on the home screen (New chat) any time, or turn them into flashcards (Ideas → Flashcards).`
        : 'Quiz stopped. Nice work! Ask me anything or start another quiz whenever you like.');
    }
  });
}
if (talkBtn) {
  talkBtn.addEventListener('click', () => {
    if (!canChat()) {
      openSettings();
      detourToElement(groqKeyInput, { click: true, resumeAfter: 1200 });
      renderMessage('assistant', 'Add a free Groq or Gemini key in Settings first, then we can talk.');
      return;
    }
    counselorMode = !counselorMode; clearFollowups();
    talkBtn.classList.toggle('active', counselorMode);
    setTimeout(dressCassie, 0);
    if (talkLabel) talkLabel.textContent = counselorMode ? 'Studying' : 'Talk';
    if (counselorMode) {
      quizMode = false;
      if (quizBtn) quizBtn.classList.remove('active');
      setQuizLabel('Quiz me');
      if (!state.messages.length) chatLog.innerHTML = '';
      renderMessage('assistant', "Okay: real talk mode. No lessons, no fluff. What's going on? I'm listening.");
      try { set3D('encouraging'); } catch (e) { /* ignore */ }
      setTimeout(() => botMood('love', 2600), 300); // (v282: soft and caring)
    } else {
      renderMessage('assistant', "Back to study mode. I'm here whenever you want to talk again.");
    }
  });
}

/* ---------- settings ---------- */
/* ---------- Reminders (web push): one a day at most, when cards are due or the streak ends tonight ----------
   Off until the student turns them on. Cassie's server keeps the push address with the hour, the time zone,
   the quiet hours and two facts (when the next card is due, the streak); the words of the reminder are written
   on this device (sw.js reads the snapshot below), so no card words leave it. */
const REMIND_CACHE = 'cassie-remind';
const remindOk = () => !!(SERVER && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
const remindPrefs = () => ({ on: false, hour: 19, quietFrom: 22, quietTo: 7, ...(state.remind || {}) });
const hourName = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
function remindFacts() {
  const cards = (state.cards || []).filter((c) => c.due).sort((a, b) => a.due - b.due);
  const st = (window.CassieMemory && window.CassieMemory.data && window.CassieMemory.data.streak) || { count: 0, lastDay: '' };
  return { cards, nextDue: cards.length ? cards[0].due : 0, streak: st.count || 0, streakDay: st.lastDay || '' };
}
// what the service worker needs to write the reminder (this device only)
async function remindSnapshot() {
  const f = remindFacts();
  const snap = { due: f.cards.slice(0, 300).map((c) => c.due), soon: f.cards.slice(0, 5).map((c) => ({ due: c.due, f: String(c.f).replace(/\s+/g, ' ').slice(0, 60) })), streak: f.streak, streakDay: f.streakDay };
  try { const c = await caches.open(REMIND_CACHE); await c.put('/__remind', new Response(JSON.stringify(snap), { headers: { 'content-type': 'application/json' } })); } catch (e) { /* no cache here */ }
  return f;
}
var remindTimer = 0, remindSent = ''; // (var: save() can run before this line, while the app starts)
function remindSoon() {
  if (!(state.remind && state.remind.on)) return;
  clearTimeout(remindTimer);
  remindTimer = setTimeout(async () => {
    const f = await remindSnapshot(), facts = JSON.stringify([f.nextDue, f.streak, f.streakDay]);
    if (facts === remindSent) return; // (only when something changed)
    remindSent = facts;
    fetch(SERVER + '/push/state', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: installId(), nextDue: f.nextDue, streak: f.streak, streakDay: f.streakDay }) }).catch(() => {});
  }, 1500);
}
const b64uBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
async function remindSubscribe(p) {
  const key = await fetch(SERVER + '/push/key').then((r) => r.json());
  if (!key.on) throw Object.assign(new Error('off'), { why: 'server' });
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw Object.assign(new Error('blocked'), { why: 'blocked' });
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(key.key) });
  const f = await remindSnapshot();
  remindSent = JSON.stringify([f.nextDue, f.streak, f.streakDay]);
  const r = await fetch(SERVER + '/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: installId(), endpoint: sub.endpoint, hour: p.hour, quietFrom: p.quietFrom, quietTo: p.quietTo, tz: -new Date().getTimezoneOffset(), nextDue: f.nextDue, streak: f.streak, streakDay: f.streakDay }) });
  if (!r.ok) throw new Error('subscribe ' + r.status);
}
async function remindOff() {
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription(); if (sub) await sub.unsubscribe(); } catch (e) { /* already off */ }
  fetch(SERVER + '/push/unsubscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: installId() }) }).catch(() => {});
}
function renderRemind() {
  const t = document.getElementById('remind-toggle'); if (!t) return;
  const p = remindPrefs(), note = document.getElementById('remind-note'), times = document.getElementById('remind-times');
  const ios = /iPhone|iPad/.test(navigator.userAgent), standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  t.checked = !!p.on; times.hidden = !p.on;
  t.disabled = !remindOk();
  if (!remindOk()) note.textContent = ios && !standalone ? 'On iPhone, add Cassie to your Home Screen first (Share, then Add to Home Screen), then turn reminders on there.' : 'This browser can’t show reminders.';
  else note.textContent = p.on ? `Cassie reminds you at ${hourName(p.hour)}, never between ${hourName(p.quietFrom)} and ${hourName(p.quietTo)}.` : '';
  const fill = (id, v) => { const s = document.getElementById(id); if (!s.options.length) s.innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${hourName(h)}</option>`).join(''); s.value = String(v); };
  fill('remind-hour', p.hour); fill('quiet-from', p.quietFrom); fill('quiet-to', p.quietTo);
}
async function setRemind(change) {
  const p = { ...remindPrefs(), ...change }, note = document.getElementById('remind-note');
  const quiet = (h) => (p.quietFrom === p.quietTo ? false : p.quietFrom < p.quietTo ? h >= p.quietFrom && h < p.quietTo : h >= p.quietFrom || h < p.quietTo);
  if (p.on && quiet(p.hour)) { note.textContent = `${hourName(p.hour)} is in your quiet hours. Pick another time, or change the quiet hours.`; renderRemindKeep(); return; }
  try {
    if (p.on) { note.textContent = 'Turning reminders on…'; await remindSubscribe(p); }
    else if (remindPrefs().on) await remindOff();
    state.remind = p; save(); track('feature', p.on ? 'remind-on' : 'remind-off');
    renderRemind();
  } catch (e) {
    state.remind = { ...p, on: false }; save(); renderRemind();
    note.textContent = e.why === 'blocked' ? 'Notifications are blocked for Cassie. Allow them in your browser’s site settings, then try again.' : e.why === 'server' ? 'Reminders aren’t on yet. Try again later.' : 'Cassie couldn’t turn reminders on just now. Check your connection, then try again.';
  }
}
function renderRemindKeep() { const s = (id, v) => { document.getElementById(id).value = String(v); }; const p = remindPrefs(); s('remind-hour', p.hour); s('quiet-from', p.quietFrom); s('quiet-to', p.quietTo); }
document.getElementById('remind-toggle')?.addEventListener('change', (e) => setRemind({ on: e.target.checked }));
['remind-hour', 'quiet-from', 'quiet-to'].forEach((id) => document.getElementById(id)?.addEventListener('change', (e) => setRemind({ [{ 'remind-hour': 'hour', 'quiet-from': 'quietFrom', 'quiet-to': 'quietTo' }[id]]: +e.target.value })));
renderRemind();
// computers: whatever you open last is in front, so what was open before it closes first (each with its own close)
function deskCloseOthers(keep = '') {
  if (!sideWide.matches) return;
  if (keep !== 'settings' && !settingsPanel.hidden) closeSettings();
  const mem = document.getElementById('memory-panel');
  if (keep !== 'memory' && mem && !mem.hidden) closeMemory();
  if (keep !== 'labs' && document.documentElement.classList.contains('labs-open')) { const x = document.querySelector('.labs .labs-x'); if (x) x.click(); }
  if (keep !== 'cards' && document.documentElement.classList.contains('fc-open') && window.CassieCards) window.CassieCards.close();
  if (keep !== 'board' && window.CassieSketch && window.CassieSketch.isOpen && window.CassieSketch.isOpen()) window.CassieSketch.close();
}
/* ---------- (v255) Appearance "Make it yours": preview live, commit on Review, revert on Discard ----------
   The four appearance choices (theme, accent, text size, UI style) preview instantly as you tap, but are
   written to state only when Review is tapped. Discard, leaving the page, or closing Settings puts them back
   the way they were on entry, so nothing half-chosen is ever saved. */
const APPX_KEYS = ['theme', 'accent', 'textSize', 'uiStyle'];
let appxEntry = null; // the committed values when the Appearance page opened
const appxSnap = () => ({ theme: state.theme, accent: state.accent, textSize: state.textSize, uiStyle: state.uiStyle });
// the named palette shown as swatches: Cassie's own, Monochrome, then a few colours
const APPX_COLORS = [['cassie', 'Blush and Sage', 'var(--sw-blush)'], ['mono', 'Monochrome', 'var(--sw-ink)'], ['#7e22ce', 'Plum', '#7e22ce'], ['#1d4ed8', 'Ocean', '#1d4ed8'], ['#0f766e', 'Teal', '#0f766e'], ['#15803d', 'Forest', '#15803d'], ['#c2410c', 'Ember', '#c2410c'], ['#be185d', 'Rose', '#be185d']];
// (v350) a list of colour pairs, each with its two colours as overlapping circles, its name and a check on the one picked
function appxBuildColors() {
  const wrap = document.getElementById('appx-colors');
  if (!wrap || wrap.children.length) return;
  wrap.classList.add('appx-pairs');
  // (v355) the pairs by shade, each family under its own heading, lightest to deepest
  const row = ([k, name, sub, a, b]) => `<button type="button" class="appx-pair" data-accent="${k === 'mono' ? 'mono' : 'pair:' + k}" aria-pressed="false"><span class="ap-sw" aria-hidden="true"><i style="background:${a}"></i><i style="background:${b}"></i></span><span class="ap-t"><b>${name}</b><small>${sub}</small></span><svg class="ap-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg></button>`;
  wrap.innerHTML = PAIR_GROUPS.map(([h, keys]) => `<p class="ap-group-h">${h}</p>` + keys.map((k) => row(pairOf(k))).join('')).join('');
}
function appxApplyLive() { // show the previewed choices without saving them
  applyTheme(); // (also applies the accent)
  applyReading(); // (also applies the UI style)
  if (bot2d) bot2d.setAccent(accentHex() || '#d8343c');
  if (islandBot) islandBot.setAccent(accentHex() || '#d8343c');
}
function appxSyncControls() {
  const pk = pairChoice(), curAcc = pk === 'mono' ? 'mono' : pk ? 'pair:' + pk : accentChoice();
  document.querySelectorAll('#appx-colors .appx-pair, #appx-colors .appx-sw').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.accent || '').toLowerCase() === curAcc)));
  document.querySelectorAll('#appx-textsize button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.size === (state.textSize || 'normal'))));
  document.querySelectorAll('#appx-uistyle .appx-style').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.style === uiStyleChoice())));
  const curTheme = (state.theme === 'light' || state.theme === 'dark') ? state.theme : 'auto';
  document.querySelectorAll('#appx-theme button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === curTheme)));
  // keep the legacy controls (read by commitSettings on close) in step with the previewed state
  const ts = document.getElementById('textsize-select'); if (ts) ts.value = state.textSize || 'normal';
  const th = document.getElementById('theme-select'); if (th) th.value = (state.theme === 'light' || state.theme === 'dark') ? state.theme : 'auto';
  syncAccentSwatches();
  themeButtons();
}
function appxCount() { return appxEntry ? APPX_KEYS.filter((k) => String(state[k] || '') !== String(appxEntry[k] || '')).length : 0; }
function appxBar() {
  const bar = document.getElementById('appx-bar'); if (!bar) return;
  const n = appxCount();
  bar.hidden = n === 0;
  if (n) document.getElementById('appx-bar-n').textContent = n === 1 ? '1 change to apply' : n + ' changes to apply';
}
function appxPreview(key, value) {
  if (!appxEntry) appxEntry = appxSnap();
  state[key] = value; // preview only, not saved
  appxApplyLive(); appxSyncControls(); appxBar();
}
function appxOpen() {
  appxBuildColors();
  appxEntry = appxSnap();
  appxSyncControls(); appxBar();
}
function appxReview() {
  save(); // commit the previewed values under their usual keys
  appxEntry = appxSnap();
  appxApplyLive(); // (v295: and they take effect everywhere: theme, colour, text size and style)
  appxBar(); updateModelPill();
  track('feature', 'appearance-review');
  islandShow && islandShow('done', 'Applied', 1600);
}
function appxRevert() {
  if (!appxEntry) return;
  APPX_KEYS.forEach((k) => { state[k] = appxEntry[k]; });
  save(); // (v295: what is kept is what was there before, even when the rest of Settings saved meanwhile)
  appxApplyLive(); appxSyncControls(); appxBar();
}
// (v295) leaving the page or closing Settings with changes not applied yet: ask, Apply or Discard, so a
// change is never lost without the student choosing that (before, it was quietly put back)
let appxAsking = false;
function appxLeave() {
  const n = appxCount();
  if (!n || appxAsking) { if (!appxAsking) appxEntry = null; return; }
  appxAsking = true;
  askSure({ title: n === 1 ? 'Apply your change?' : `Apply your ${n} changes?`, text: 'You changed how Cassie looks. Apply keeps it everywhere; Discard puts it back.', yes: 'Apply', no: 'Discard', danger: false })
    .then((ok) => { appxAsking = false; if (ok) appxReview(); else appxRevert(); appxEntry = null; });
}
document.getElementById('appx-colors')?.addEventListener('click', (e) => { const b = e.target.closest('.appx-pair, .appx-sw'); if (b) appxPreview('accent', b.dataset.accent); });
document.getElementById('appx-textsize')?.addEventListener('click', (e) => { const b = e.target.closest('button[data-size]'); if (b) appxPreview('textSize', b.dataset.size); });
document.getElementById('appx-uistyle')?.addEventListener('click', (e) => { const b = e.target.closest('.appx-style'); if (b) appxPreview('uiStyle', b.dataset.style); });
document.getElementById('appx-theme')?.addEventListener('click', (e) => { const b = e.target.closest('button[data-theme]'); if (b) appxPreview('theme', b.dataset.theme); });
document.getElementById('appx-review')?.addEventListener('click', appxReview);
document.getElementById('appx-discard')?.addEventListener('click', appxDiscardTease);
function appxDiscardTease() { appxRevert(); }

// (v255) Language: the reply language, applied right away (not part of the Appearance Review bar)
const LANG_NOTE = { auto: 'Cassie matches how you write.', en: 'Cassie always replies in English.', fil: 'Lagi sumasagot si Cassie sa Filipino.', tl: 'Cassie replies in Taglish, English at Filipino na halo.' };
function renderLang() {
  const l = langChoice(), hi = document.getElementById('lang-hi'), note = document.getElementById('lang-note');
  if (hi) hi.textContent = (LANGS[l] || LANGS.auto)[1];
  if (note) note.textContent = LANG_NOTE[l] || LANG_NOTE.auto;
  document.querySelectorAll('#lang-list .lang-opt').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.lang === l)));
}
document.getElementById('lang-list')?.addEventListener('click', (e) => {
  const b = e.target.closest('.lang-opt'); if (!b) return;
  state.lang = b.dataset.lang; save(); track('feature', 'language'); renderLang();
});

function openSettings(page = 'profile') { // (v295: Settings opens on You; the full list is only search results now)
  deskCloseOthers('settings');
  if (settingsPanel.hidden) setTrail = [];
  groqKeyInput.value = state.groqKey;
  groqModelSelect.value = state.groqModel;
  geminiKeyInput.value = state.geminiKey;
  voiceOutToggle.checked = state.voiceOut;
  if (voiceGenderSelect) voiceGenderSelect.value = state.voiceGender === 'man' ? 'man' : 'woman';
  if (hearingSelect) hearingSelect.value = state.hearing === 'fast' ? 'fast' : 'accurate';
  showHumanVoiceSetting();
  if (levelSelect) levelSelect.value = state.level || 'auto';
  if (citationSelect) citationSelect.value = state.citationStyle || 'APA';
  if (textsizeSelect) textsizeSelect.value = state.textSize || 'normal';
  if (easyreadToggle) easyreadToggle.checked = !!state.easyRead;
  // A first-time user hasn't added a key yet, so open the "API keys" section
  // for them (that's where they need to paste it). Once a key is saved, keep
  // every section collapsed so the screen stays calm.
  const keysGroup = document.getElementById('settings-keys');
  if (keysGroup) keysGroup.open = !canChat();
  const keysOpt = document.getElementById('keys-optional'), keysSub = document.getElementById('keys-sub');
  if (keysOpt) keysOpt.hidden = !SERVER;
  if (keysSub && SERVER) keysSub.textContent = 'Optional, for heavy use';
  syncAccentSwatches();
  settingsPanel.hidden = false;
  setPage(page);
}

// Palette for the favorite-colour picker: many hues × 4 shades (light→dark),
// plus a warm-neutral (marble) row. The custom picker still allows any colour.
const ACCENT_COLORS = [
  '#fca5a5', '#f87171', '#ef4444', '#b91c1c', // red
  '#fdba74', '#fb923c', '#f97316', '#c2410c', // orange
  '#fcd34d', '#fbbf24', '#f59e0b', '#b45309', // amber
  '#bef264', '#a3e635', '#84cc16', '#4d7c0f', // lime
  '#86efac', '#4ade80', '#22c55e', '#15803d', // green
  '#5eead4', '#2dd4bf', '#14b8a6', '#0f766e', // teal
  '#7dd3fc', '#38bdf8', '#0ea5e9', '#0369a1', // sky
  '#93c5fd', '#60a5fa', '#3b82f6', '#1d4ed8', // blue
  '#a5b4fc', '#818cf8', '#6366f1', '#4338ca', // indigo
  '#d8b4fe', '#c084fc', '#a855f7', '#7e22ce', // purple
  '#f0abfc', '#e879f9', '#d946ef', '#a21caf', // fuchsia
  '#f9a8d4', '#f472b6', '#ec4899', '#be185d', // pink
  '#d6d3ce', '#a8a29e', '#78716c', '#44403c', // warm neutral (marble)
];
const ACCENT_NAMED = [['Cassie', 'cassie'], ['Monochrome', 'mono'], ['Forest', '#15803d'], ['Ocean', '#1d4ed8'], ['Plum', '#7e22ce'], ['Ember', '#c2410c']];
function buildAccentSwatches() {
  const wrap = document.getElementById('accent-swatches');
  if (!wrap) return;
  wrap.innerHTML = '';
  // (computers: a few colours by name first, then the whole palette)
  const named = document.getElementById('accent-named');
  if (named) named.innerHTML = ACCENT_NAMED.map(([n, c]) => `<button type="button" class="accent-chip" data-accent="${c}" aria-pressed="false"><i style="--sw:${c === 'cassie' ? 'var(--sw-blush)' : c === 'mono' ? 'var(--sw-ink)' : c}" aria-hidden="true"></i>${n}</button>`).join('');
  const none = document.createElement('button');
  none.type = 'button'; none.className = 'accent-sw accent-none';
  none.dataset.accent = 'cassie'; none.title = 'Cassie: blush and sage';
  none.setAttribute('aria-label', 'Cassie (blush and sage)');
  wrap.appendChild(none);
  const mono = document.createElement('button');
  mono.type = 'button'; mono.className = 'accent-sw accent-mono';
  mono.dataset.accent = 'mono'; mono.title = 'Monochrome: black and white';
  mono.setAttribute('aria-label', 'Monochrome (black and white)');
  wrap.appendChild(mono);
  ACCENT_COLORS.forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'accent-sw'; b.dataset.accent = c;
    b.style.setProperty('--sw', c); b.title = c; b.setAttribute('aria-label', c);
    wrap.appendChild(b);
  });
  const lab = document.createElement('label');
  lab.className = 'accent-sw accent-custom'; lab.title = 'Custom colour';
  const inp = document.createElement('input');
  inp.type = 'color'; inp.id = 'accent-custom'; inp.value = '#3b82f6';
  inp.setAttribute('aria-label', 'Custom colour');
  lab.appendChild(inp); wrap.appendChild(lab);
}

// computers: the list on the left of Settings opens each part
settingsPanel.querySelector('.set-nav').addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (!b) return; setTrail = []; setPage(b.dataset.go); settingsPanel.querySelector('.settings-card').scrollTop = 0; });
// Mark the swatch matching the saved colour (or "None") as active.
function syncAccentSwatches() {
  const pick = accentChoice(), cur = pick === 'mono' ? 'mono' : pick || 'cassie';
  settingsPanel.querySelectorAll('.accent-chip[data-accent]').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.accent.toLowerCase() === cur)));
  const sws = settingsPanel.querySelectorAll('.accent-sw[data-accent]');
  let matched = false;
  sws.forEach((sw) => {
    const on = (sw.dataset.accent || '').toLowerCase() === cur;
    sw.classList.toggle('active', on);
    if (on) matched = true;
  });
  const custom = document.getElementById('accent-custom');
  if (custom) {
    if (cur && !matched) { custom.value = cur; custom.parentElement.classList.add('active'); }
    else custom.parentElement.classList.remove('active');
    if (/^#[0-9a-f]{6}$/i.test(cur)) custom.value = cur;
  }
}
function setAccent(color) {
  state.accent = color || '';
  if (bot2d) bot2d.setAccent(accentHex() || '#d8343c');
  if (islandBot) islandBot.setAccent(accentHex() || '#d8343c');
  track('feature', 'colour');
  save();
  applyAccent();
  syncAccentSwatches();
}
const MODEL_TINY = { 'openai/gpt-oss-120b': 'OSS 120B', 'llama-3.3-70b-versatile': 'Llama 70B', 'openai/gpt-oss-20b': 'OSS 20B' };
const MODEL_SHORT = {
  'openai/gpt-oss-120b': 'GPT-OSS 120B',
  'llama-3.3-70b-versatile': 'Llama 3.3 70B',
  'openai/gpt-oss-20b': 'GPT-OSS 20B',
};
function updateModelPill() {
  if (!modelPill) return;
  modelPillModel.textContent = geminiOnly() ? 'Gemini' : (MODEL_SHORT[state.groqModel] || 'Cassie');
  modelPill.dataset.short = geminiOnly() ? 'Gemini' : (MODEL_TINY[state.groqModel] || 'Cassie'); // (v234: a phone's ask box shows this shorter name)
  const lvl = state.level && state.level !== 'auto' ? (LEVEL_LABELS[state.level] || 'Auto') : 'Auto';
  modelPillLevel.textContent = lvl.charAt(0).toUpperCase() + lvl.slice(1);
  modelPill.setAttribute('aria-label', `Model: ${modelPillModel.textContent}, ${modelPillLevel.textContent}. Change it in Settings`); // (v248: a phone shows only the icon)
}
// every change is kept as it's made (and again on the way out), under the same keys as always
function commitSettings() {
  state.groqKey = groqKeyInput.value.trim();
  state.groqModel = groqModelSelect.value;
  state.geminiKey = geminiKeyInput.value.trim();
  state.voiceOut = voiceOutToggle.checked;
  if (voiceGenderSelect) state.voiceGender = voiceGenderSelect.value;
  if (hearingSelect) state.hearing = hearingSelect.value;
  if (state.voiceOut) track('feature', 'voice-out');
  if (levelSelect) state.level = levelSelect.value;
  if (citationSelect) state.citationStyle = citationSelect.value;
  if (textsizeSelect) state.textSize = textsizeSelect.value;
  if (easyreadToggle) state.easyRead = easyreadToggle.checked;
  save();
  updateModelPill();
  applyReading();
}
function closeSettings() {
  appxLeave(); // (v255: un-reviewed appearance preview is dropped, not saved)
  commitSettings();
  settingsPanel.hidden = true;
  resumeFollowing();
}
settingsBtn.addEventListener('click', () => {
  openSettings();
  detourToElement(settingsBtn, { click: true, resumeAfter: 900 });
});
settingsCloseBtn.addEventListener('click', closeSettings);
document.getElementById('settings-x').addEventListener('click', closeSettings);
settingsPanel.addEventListener('change', (e) => { if (!e.target.closest('.profile-card')) commitSettings(); });

/* ---------- You, Settings and Plans: one panel, a page at a time ----------
   "profile": who you are, a few numbers and the parts of Settings about you; "all": every setting
   in grouped glass lists, with search; a section ("account", "study", "voice", "privacy" ...) on its
   own with a back arrow; "plans": Free and Plus. */
const SET_TITLES = { profile: 'You', all: 'Settings', plans: 'Plans', account: 'Account', study: 'Study', appearance: 'Appearance', language: 'Language', notifications: 'Notifications', voice: 'Voice and sound', privacy: 'Privacy and data', help: 'Help', advanced: 'Advanced' };
const setCard = settingsPanel.querySelector('.settings-card');
const setSearch = document.getElementById('settings-search');
let setTrail = [];
const appxShows = (p) => p === 'appearance' || p === 'all';
function setPage(page, { back = false } = {}) {
  const now = setCard.dataset.page;
  if (!back && now && now !== page && !settingsPanel.hidden) setTrail.push(now);
  if (appxShows(now) && !appxShows(page)) appxLeave(); // (v255: leaving Appearance drops any un-reviewed preview)
  setCard.dataset.page = page;
  document.getElementById('set-title').textContent = SET_TITLES[page] || 'Settings';
  settingsPanel.querySelector('.set-back').hidden = !setTrail.length;
  // a section page shows that section alone; the full list shows them all
  settingsPanel.querySelectorAll('.set-sec').forEach((sec) => { sec.hidden = page === 'all' ? false : sec.dataset.sec !== page; });
  settingsPanel.querySelectorAll('[data-page-only]').forEach((el) => { el.hidden = !el.dataset.pageOnly.split(' ').includes(page); });
  const secs = settingsPanel.querySelector('.set-secs');
  secs.hidden = !(page === 'all' || SET_TITLES[page] && !['profile', 'plans'].includes(page));
  if (page !== 'all' && setSearch.value) { setSearch.value = ''; filterSettings(); }
  if (page === 'profile') fillYou();
  if (page === 'plans') { paintTrial(); paintPlanPrices(); } // (v297, v298: the prices in their own currency)
  if (appxShows(page)) appxOpen(); // (v255: snapshot the committed appearance, so preview can be reviewed or discarded)
  if (page === 'language' || page === 'all') renderLang();
  if (page === 'notifications' || page === 'study' || page === 'all') renderRemind();
  settingsPanel.querySelectorAll('.set-nav [data-go]').forEach((b) => { if (b.dataset.go === page) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  setCard.scrollTop = 0;
}
function setBack() { const prev = setTrail.pop(); if (prev) setPage(prev, { back: true }); }
settingsPanel.querySelector('.set-back').addEventListener('click', setBack);
settingsPanel.addEventListener('click', (e) => { const l = e.target.closest('.set-link[data-open]'); if (l) setPage(l.dataset.open); });
settingsPanel.addEventListener('click', (e) => { if (e.target.closest('.set-link[data-cal]')) openCalFull(); }); // (v225: the Calendar, from You)
document.getElementById('set-edit-profile').addEventListener('click', () => openProfile(false));
settingsPanel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); if (setTrail.length) setBack(); else closeSettings(); } });
// Search: rows whose name (or section) matches; a section with none left hides
function filterSettings() {
  const q = setSearch.value.trim().toLowerCase();
  let any = false;
  settingsPanel.querySelectorAll('.set-sec').forEach((sec) => {
    if (sec.classList.contains('is-off')) { sec.hidden = true; return; } // (signed out: Sign out and Delete account are not there)
    const title = sec.querySelector('.set-sec-h').textContent.toLowerCase();
    let shown = 0;
    sec.querySelectorAll('.set-row').forEach((r) => {
      const name = [r.dataset.k || '', (r.querySelector('span, summary .sg-title, button') || r).textContent].join(' ').toLowerCase();
      const ok = !q || name.includes(q) || title.includes(q);
      r.hidden = !ok; if (ok) shown++;
    });
    sec.hidden = !shown; if (shown) any = true;
  });
  document.getElementById('settings-none').hidden = any;
}
// (v295) the search sits at the top of You: typing shows the matching settings from every part, Back returns to You
setSearch.addEventListener('input', () => { if (setCard.dataset.page !== 'all' && setSearch.value.trim()) { const v = setSearch.value; setPage('all'); setSearch.value = v; try { setSearch.focus({ preventScroll: true }); } catch (e) { /* fine */ } } filterSettings(); });
// the numbers on You: questions asked this week, cards learned, the study streak
function fillYou() {
  const p = state.profile || {};
  const name = (p.name || '').trim();
  document.getElementById('set-name').textContent = name || 'You';
  document.getElementById('set-initial').textContent = (name || 'C')[0].toUpperCase();
  document.getElementById('set-level').textContent = [p.role === 'pro' ? 'Working professional' : p.grade, state.account && state.account.email].filter(Boolean).join(' · ') || 'Add your level in Edit';
  const week = Date.now() - 7 * 864e5;
  const asked = state.chats.reduce((n, c) => n + (c.messages || []).filter((m) => m.role === 'user' && (m.at || c.updatedAt || 0) >= week).length, 0);
  document.getElementById('st-questions').textContent = asked;
  { const q = document.getElementById('st-questions'), l = q && q.nextElementSibling; if (l) l.textContent = asked === 1 ? 'question this week' : 'questions this week'; } // (v244: one question, not one questions)
  document.getElementById('st-cards').textContent = (state.cards || []).filter((c) => (c.box || 0) >= 4).length;
  document.getElementById('st-streak').textContent = window.CassieMemory ? window.CassieMemory.stats().streak : 0;
  // (v291) each row shows what it is set to now, so nobody opens a page just to see it
  try { renderLang(); } catch (e) { /* (its list paints its own tick) */ }
  const pick = (sel) => { const n = settingsPanel.querySelector(sel); return n ? n.textContent.trim() : ''; };
  const lvl = document.getElementById('level-select'), vg = document.getElementById('voice-gender-select');
  const vals = {
    account: accountsOn() ? (state.account && authToken() ? 'Signed in' : 'Signed out') : '',
    study: lvl && lvl.selectedOptions[0] ? lvl.selectedOptions[0].textContent.replace(/\s*\(.*$/, '').trim() : '',
    voice: vg ? (vg.value === 'man' ? 'Chris' : 'Jessica') : '',
    appearance: pick('#appx-theme [aria-pressed="true"]'),
    language: { auto: 'Auto', en: 'English', fil: 'Filipino', tl: 'Taglish' }[(settingsPanel.querySelector('#lang-list [aria-checked="true"]') || {}).dataset?.lang] || '',
    plan: onTrial() ? `Plus trial, ${trialDaysLeft()} ${trialDaysLeft() === 1 ? 'day' : 'days'} left` : { plus: 'Plus', pro: 'Pro' }[planName()] || 'Free',
  };
  settingsPanel.querySelectorAll('.set-val[data-val]').forEach((v) => { v.textContent = vals[v.dataset.val] || ''; });
}
// Favorite-colour swatches: preset click, "None", or a custom colour.
settingsPanel.addEventListener('click', (e) => {
  const sw = e.target.closest('.accent-sw[data-accent], .accent-chip[data-accent]');
  if (sw) setAccent(sw.dataset.accent);
});
settingsPanel.addEventListener('input', (e) => {
  if (e.target.id === 'accent-custom') setAccent(e.target.value);
});
if (modelPill) {
  modelPill.addEventListener('click', () => {
    openSettings();
    detourToElement(groqModelSelect, { click: true, resumeAfter: 900 });
  });
}

/* ---------- Cassie's memory panel ---------- */
const memoryBtn = document.getElementById('memory-btn');
const memoryPanel = document.getElementById('memory-panel');
const memoryDot = document.getElementById('memory-dot');
const memEsc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function updateMemoryDot() {
  if (!memoryDot || !window.CassieMemory) return;
  const due = window.CassieMemory.stats().due;
  memoryDot.hidden = due === 0;
}

function memTopicRow(t) {
  const total = t.correct + t.wrong;
  const pct = total ? Math.round((t.correct / total) * 100) : Math.min(100, (t.reps || 0) * 25);
  return `<div class="mem-topic"><div class="mem-topic-top"><span class="mem-topic-name">${memEsc(t.name)}</span>` +
    `<button class="mem-review" data-topic="${memEsc(t.name)}">Review</button></div>` +
    `<div class="mem-bar"><i style="width:${pct}%"></i></div></div>`;
}

// Monochrome line icons for the memory panel (no emoji — matches the marble UI).
const MEM_ICONS = {
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  flame: '<path d="M12 3c1 3.5 5 5.5 5 10a5 5 0 0 1-10 0c0-2.5 1.5-4 2.5-5 .2 1.8 1 3 2.5 3.5C11.5 9 11 6 12 3z"/>',
  check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  book: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5A2.5 2.5 0 0 1 4 20.5z"/>',
  repeat: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
};
const memIcon = (k) => `<svg class="mem-ico" viewBox="0 0 24 24" aria-hidden="true">${MEM_ICONS[k]}</svg>`;
function renderMemory() {
  if (!memoryPanel || !window.CassieMemory) return;
  const M = window.CassieMemory;
  const d = M.data;
  const s = M.stats();
  const due = M.dueTopics().slice(0, 12);
  const weak = M.weakTopics().slice(0, 12);
  const recent = M.recentTopics(8);
  const facts = d.facts || [];
  const hasData = s.topics > 0 || s.streak > 0 || s.focusMinutes > 0 || facts.length > 0;

  memoryPanel.innerHTML = `
    <div class="settings-card memory-card">
      <div class="mem-head">
        <h2>What Cassie remembers</h2>
        <button class="icon-btn" id="mem-close" aria-label="Close">&times;</button>
      </div>
      <p class="mem-privacy">${memIcon('lock')}Everything here stays on your device. No account, no server. Only you can see it.</p>
      ${hasData ? `
      <div class="mem-stats">
        <div class="mem-stat"><b>${memIcon('flame')}${s.streak}</b><small>day streak</small></div>
        <div class="mem-stat"><b>${memIcon('check')}${s.mastered}</b><small>mastered</small></div>
        <div class="mem-stat"><b>${memIcon('clock')}${s.focusHours}h</b><small>focus</small></div>
        <div class="mem-stat"><b>${memIcon('book')}${s.topics}</b><small>topics</small></div>
        <div class="mem-stat"><b>${memIcon('repeat')}${s.due}</b><small>to review</small></div>
      </div>
      <p class="mem-note">A gentle tracker. It grows as you learn. No streak-shaming here.</p>` : `
      <p class="mem-welcome">This is where your progress will live. Ask Cassie a question or finish a focus session, and your streak, topics, and reviews start filling in here.</p>`}

      <label class="field"><span>Your name (optional)</span><input id="mem-name" type="text" value="${memEsc(d.profile.name)}" placeholder="What should I call you?"></label>
      <label class="field"><span>Your goal (optional)</span><input id="mem-goal" type="text" value="${memEsc(d.profile.goal)}" placeholder="e.g. pass my chemistry finals"></label>

      ${due.length ? `<div class="mem-section">Due for review</div><div class="mem-chips">${due.map((t) => `<button class="mem-review" data-topic="${memEsc(t.name)}">${memEsc(t.name)}</button>`).join('')}</div>` : ''}
      ${weak.length ? `<div class="mem-section">Weak spots</div><div class="mem-chips">${weak.map((t) => `<button class="mem-review weak" data-topic="${memEsc(t.name)}">${memEsc(t.name)}</button>`).join('')}</div>` : ''}

      <div class="mem-section">Recently studied</div>
      ${recent.length ? `<div class="mem-topics">${recent.map(memTopicRow).join('')}</div>` : '<div class="mem-empty-slot"></div>'}

      <div class="mem-section">Notes Cassie remembers</div>
      <div class="mem-facts">${facts.length ? facts.map((f, i) => `<div class="mem-fact"><span>${memEsc(f.text)}</span><button class="mem-del" data-i="${i}" aria-label="Remove">&times;</button></div>`).join('') : '<p class="mem-empty">No notes yet. Try telling her: “Remember my exam is on Friday.”</p>'}</div>
      <div class="mem-addrow"><input id="mem-fact" type="text" placeholder="Tell Cassie to remember something…"><button id="mem-add" class="btn">Add</button></div>

      <div class="mem-section">Backup &amp; restore</div>
      <p class="mem-empty">Your data lives only on this device. Save a private backup file to keep it safe, or bring it to another device.</p>
      <div class="mem-backup">
        <button class="btn secondary" id="mem-export">⬇ Export backup</button>
        <button class="btn secondary" id="mem-import">⬆ Import backup</button>
        <input type="file" id="mem-import-file" accept="application/json,.json" hidden>
      </div>

      <div class="settings-actions">
        <button class="btn secondary" id="mem-clear">Clear all memory</button>
        <button class="btn" id="mem-done">Close memory</button>
      </div>
    </div>`;
  const memSlot = memoryPanel.querySelector('.mem-empty-slot');
  if (window.CassieMic) window.CassieMic.attach(document.getElementById('mem-fact'));
  if (memSlot) memSlot.replaceWith(cassieEmpty(CassieErrors.empty({ title: 'Nothing remembered yet', text: 'Cassie remembers the topics you study, so she can help you review them later.', action: 'Ask a question', onAction: () => { memoryPanel.hidden = true; document.querySelector('.tabbar [data-tab="chat"]')?.click(); promptInput.focus(); } }), 'memory'));
}

function openMemory() {
  if (!memoryPanel) return;
  deskCloseOthers('memory');
  renderMemory();
  memoryPanel.hidden = false;
  guestNudge('Sign in so your streak, topics and progress are saved and show up on every device.'); // (v264: once-a-session nudge; never blocks)
}
function closeMemory() { if (memoryPanel) memoryPanel.hidden = true; updateMemoryDot(); }

function startReview(topic) {
  closeMemory();
  if (!topic) return;
  quizMode = true; clearFollowups();
  if (quizBtn) quizBtn.classList.add('active');
  setQuizLabel('Stop quiz');
  handleSend(`Quiz me on ${topic}. Ask one question at a time, each choice on its own line (A., B., C., D.), and wait for my answer.`);
}
if (window.CassieMemory) window.CassieMemory.onReview = startReview;

if (memoryBtn) memoryBtn.addEventListener('click', () => { if (!sideWide.matches) closeSidebar(); openMemory(); }); // (a phone: from the side menu)
if (memoryPanel) {
  memoryPanel.addEventListener('click', async (e) => {
    if (e.target === memoryPanel) return closeMemory();
    const rev = e.target.closest('.mem-review');
    if (rev) return startReview(rev.dataset.topic);
    if (e.target.closest('#mem-close') || e.target.closest('#mem-done')) return closeMemory();
    const del = e.target.closest('.mem-del');
    if (del) { window.CassieMemory.removeFact(+del.dataset.i); renderMemory(); return; }
    if (e.target.closest('#mem-add')) {
      const inp = document.getElementById('mem-fact');
      if (inp && inp.value.trim()) { window.CassieMemory.addFact(inp.value); renderMemory(); }
      return;
    }
    if (e.target.closest('#mem-export')) { exportBackup(); return; }
    if (e.target.closest('#mem-import')) {
      const f = document.getElementById('mem-import-file');
      if (f) f.click();
      return;
    }
    if (e.target.closest('#mem-clear')) {
      if (await askSure({ title: 'Clear everything Cassie remembers about you?', text: 'Your name, facts and topics go, and this can’t be undone.', yes: 'Clear memory', no: 'Keep memory' })) {
        window.CassieMemory.clearAll(); renderMemory(); updateMemoryDot();
      }
    }
  });
  memoryPanel.addEventListener('change', (e) => {
    if (e.target.id === 'mem-name') window.CassieMemory.setProfile('name', e.target.value);
    if (e.target.id === 'mem-goal') window.CassieMemory.setProfile('goal', e.target.value);
    if (e.target.id === 'mem-import-file' && e.target.files && e.target.files[0]) {
      importBackupFile(e.target.files[0]);
      e.target.value = ''; // allow re-importing the same file later
    }
  });
  memoryPanel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.id === 'mem-fact') {
      e.preventDefault();
      if (e.target.value.trim()) { window.CassieMemory.addFact(e.target.value); renderMemory(); }
    }
  });
}

/* ---------- Pomodoro focus timer ---------- */
(function pomodoro() {
  const wrap = document.getElementById('pomo');
  const modeEl = document.getElementById('pomo-mode');
  const timeEl = document.getElementById('pomo-time');
  const cyclesEl = document.getElementById('pomo-cycles');
  const ringFill = document.getElementById('pomo-ring-fill');
  const toggleBtn = document.getElementById('pomo-toggle');
  const resetBtn = document.getElementById('pomo-reset');
  const skipBtn = document.getElementById('pomo-skip');
  const editBtn = document.getElementById('pomo-edit');
  const setPanel = document.getElementById('pomo-set');
  const doneBtn = document.getElementById('pomo-done');
  const inputs = { focus: document.getElementById('pomo-in-focus'), brk: document.getElementById('pomo-in-brk'), long: document.getElementById('pomo-in-long') };
  if (!wrap || !toggleBtn) return;

  // The student's own times (minutes), saved with the rest of their settings.
  const LIMITS = { focus: [1, 240], brk: [1, 120], long: [1, 120] };
  const clampMin = (k, v) => Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Math.round(+v || 0)));
  const times = Object.assign({ focus: 25, brk: 5, long: 15 }, state.pomo || {});
  Object.keys(LIMITS).forEach((k) => { times[k] = clampMin(k, times[k]); });

  let mode = 'focus';       // 'focus' | 'break' | 'long'
  let remaining = times.focus * 60;
  let running = false;
  let endAt = 0;            // wall-clock end time, so the timer stays right in background tabs
  let tick = null;
  let cycles = 0;           // completed focus blocks

  const total = () => 60 * (mode === 'focus' ? times.focus : mode === 'long' ? times.long : times.brk);
  const fmt = (s) => {
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const mm = h ? String(m).padStart(2, '0') : String(Math.floor(s / 60)).padStart(2, '0');
    return `${h ? h + ':' : ''}${mm}:${String(sec).padStart(2, '0')}`;
  };

  function render() {
    timeEl.textContent = fmt(Math.max(0, remaining));
    modeEl.textContent = mode === 'focus' ? 'Focus' : mode === 'long' ? 'Long break' : 'Break';
    const dots = [0, 1, 2, 3].map((i) => `<span class="${i < (cycles % 4 || (cycles && mode !== 'focus' ? 4 : 0)) ? 'on' : ''}"></span>`).join('');
    cyclesEl.innerHTML = dots;
    ringFill.style.width = `${Math.max(0, Math.min(100, (1 - remaining / total()) * 100))}%`;
    toggleBtn.textContent = running ? 'Pause timer' : 'Start timer';
    wrap.classList.toggle('break', mode !== 'focus');
  }
  function switchMode(next) { mode = next; remaining = total(); render(); }
  function nudge(msg, pose) {
    try { set3D(pose); } catch (e) { /* */ }
    try { mascotSay(msg, 5200); } catch (e) { /* */ }
  }
  function start() {
    if (running) return;
    running = true;
    try { track('feature', 'timer'); } catch (e) { /* ignore */ }
    endAt = Date.now() + remaining * 1000;
    clearInterval(tick);
    tick = setInterval(() => {
      remaining = Math.round((endAt - Date.now()) / 1000);
      if (remaining <= 0) { remaining = 0; complete(); return; }
      render();
    }, 500);
    render();
  }
  function pause() { if (running) remaining = Math.max(0, Math.round((endAt - Date.now()) / 1000)); running = false; clearInterval(tick); render(); }
  function complete() {
    clearInterval(tick); running = false;
    if (mode === 'focus') {
      cycles += 1;
      try { if (window.CassieMemory) { window.CassieMemory.addFocusMinutes(times.focus); updateMemoryDot(); } } catch (e) { /* */ }
      progressAdd({ focus: times.focus }); // (the weekly card)
      const long = cycles % 4 === 0;
      switchMode(long ? 'long' : 'break');
      nudge(long ? `Awesome focus! Take a ${times.long}-minute break: stretch and breathe.` : `Nice work! ${times.brk}-minute break: drink some water and rest your eyes.`, 'encouraging');
    } else {
      switchMode('focus');
      nudge(`Break's over: ${times.focus} minutes of focus. Let's go!`, 'thinking');
    }
    start(); // auto-flow into the next block
  }

  // ---- setting your own times ----
  function fillInputs() {
    Object.keys(inputs).forEach((k) => { if (inputs[k]) inputs[k].value = times[k]; });
    setPanel.querySelectorAll('[data-preset]').forEach((b) => {
      const [f, br, l] = b.dataset.preset.split(',').map(Number);
      b.classList.toggle('on', f === times.focus && br === times.brk && l === times.long);
    });
  }
  function applyTimes(next) {
    const before = total();
    Object.keys(next).forEach((k) => { times[k] = clampMin(k, next[k]); });
    state.pomo = { ...times };
    save();
    // A block that hasn't started yet picks up the new length right away;
    // a running or half-done block keeps going and the new times apply next.
    if (!running && remaining === before) remaining = total();
    fillInputs();
    render();
  }
  window.CassiePomo = { set: applyTimes }; // (Home's timer tile edits the same minutes)
  function openSet(open) {
    setPanel.hidden = !open;
    editBtn.setAttribute('aria-expanded', String(open));
    if (open) { fillInputs(); setTimeout(() => inputs[mode === 'focus' ? 'focus' : mode === 'long' ? 'long' : 'brk'].focus(), 0); }
  }
  editBtn.addEventListener('click', () => openSet(setPanel.hidden));
  timeEl.addEventListener('click', () => openSet(setPanel.hidden));
  doneBtn.addEventListener('click', () => openSet(false));
  setPanel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.preset) {
      const [f, br, l] = b.dataset.preset.split(',').map(Number);
      applyTimes({ focus: f, brk: br, long: l });
    } else if (b.dataset.k) {
      const k = b.dataset.k, d = +b.dataset.d;
      // step to the next round number (e.g. 25 → 30 → 35), but allow 1-minute precision below 5
      let v = times[k] + d;
      if (Math.abs(d) >= 5 && times[k] % 5 !== 0) v = d > 0 ? Math.ceil(times[k] / 5) * 5 : Math.floor(times[k] / 5) * 5;
      applyTimes({ [k]: v < 1 ? 1 : v });
    }
  });
  Object.keys(inputs).forEach((k) => {
    const inp = inputs[k];
    if (!inp) return;
    inp.addEventListener('change', () => applyTimes({ [k]: inp.value }));
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.blur(); openSet(false); } });
  });

  toggleBtn.addEventListener('click', () => (running ? pause() : (nudge(mode === 'focus' ? "Focus time! I'll keep you company." : 'Rest up!', mode === 'focus' ? 'thinking' : 'encouraging'), start())));
  resetBtn.addEventListener('click', () => { pause(); mode = 'focus'; cycles = 0; remaining = times.focus * 60; render(); });
  skipBtn.addEventListener('click', () => { pause(); switchMode(mode === 'focus' ? 'break' : 'focus'); });
  render();
})();

clearChatBtn.addEventListener('click', async () => {
  const nm = curChat().title || deriveTitle(curChat().messages) || 'this chat';
  if (!(await askSure({ title: `Clear “${nm}”?`, text: 'Every message in it goes, and this can’t be undone.', yes: 'Clear chat', no: 'Keep chat' }))) return;
  const c = curChat();
  c.messages.length = 0;
  c.title = '';
  state.messages = c.messages;
  quizMode = false;
  if (quizBtn) { quizBtn.classList.remove('active'); setQuizLabel('Quiz me'); }
  save();
  renderHistory();
  renderChatList();
});

/* ---------- sidebar: multiple conversations ---------- */
function resetQuizUi() {
  quizMode = false;
  taskOutfit = null;
  setTimeout(dressCassie, 0);
  if (quizBtn) { quizBtn.classList.remove('active'); setQuizLabel('Quiz me'); }
}
// (v304) Flashcards in the side menu is its study tool (it was shown twice: here, and as a second, dark button under
// the timer). Its row shows the cards due.
const sideCards = (toolBtns.find(([, ex]) => ex.label === 'Flashcards') || [])[0] || null;
if (sideCards) { const em = document.createElement('em'); em.id = 'side-cards-due'; em.className = 'side-due rail-hide'; em.hidden = true; sideCards.appendChild(em); }
function sideCardsDue() {
  const em = document.getElementById('side-cards-due'); if (!em) return;
  const due = window.CassieCards ? window.CassieCards.dueCount() : 0;
  em.hidden = !due; em.textContent = due ? `${due} due` : '';
  if (sideCards) sideCards.setAttribute('aria-label', due ? `Flashcards: ${due} ${due === 1 ? 'card' : 'cards'} due` : 'Flashcards');
}
function openSidebar() {
  sideCardsDue();
  renderChatList();
  sidebar.classList.add('open');
  sidebarOverlay.classList.add('open');
}
function closeSidebar() {
  sidebar.classList.remove('open');
  sidebarOverlay.classList.remove('open');
}
function renderChatList() {
  const chats = [...state.chats].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  chatList.innerHTML = '';
  if (!chats.length) {
    chatList.appendChild(cassieEmpty(CassieErrors.empty({
      title: 'No chats yet',
      text: 'Every chat you start with Cassie is kept here, so you can come back to it.',
      action: 'Ask your first question',
      onAction: () => { closeSidebar(); document.querySelector('.tabbar [data-tab="chat"]')?.click(); promptInput.focus(); },
    }), 'chats'));
    return;
  }
  chats.forEach((c) => {
    const item = document.createElement('div');
    item.className = 'chat-item' + (c.id === state.currentId ? ' active' : '');
    item.innerHTML = c.kind === 'draw' ? `<svg class="ci-icon" viewBox="0 0 24 24" aria-label="Drawing">${drawIcon(false)}</svg>` : '<svg class="ci-icon" viewBox="0 0 24 24"><path d="M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H8l-4 4V5a1 1 0 0 1 1-1z"/></svg>';
    const title = document.createElement('span');
    title.className = 'ci-title';
    title.textContent = c.title || deriveTitle(c.messages) || 'New chat';
    const del = document.createElement('button');
    del.className = 'ci-del';
    del.type = 'button';
    del.title = 'Delete conversation';
    del.setAttribute('aria-label', 'Delete conversation');
    del.textContent = '×';
    del.addEventListener('click', (e) => { e.stopPropagation(); deleteChat(c.id); });
    item.appendChild(title);
    item.appendChild(del);
    item.addEventListener('click', () => selectChat(c.id));
    chatList.appendChild(item);
  });
  applySideSearch();
}
function selectChat(id) {
  if (id !== state.currentId) {
    const c = state.chats.find((x) => x.id === id);
    if (!c) return;
    state.currentId = id;
    state.messages = c.messages;
    if (deskInChat() || c.messages.length) setDeskPage(chatPageOf()); // (v322: its page, and its address)
    resetQuizUi();
    save();
    renderHistory();
  }
  closeSidebar();
  deskChrome();
}
function createNewChat() {
  setDeskPage('chat'); // (a computer: a new chat is a blank chat with the ask box; Home is in the sidebar)
  const cur = curChat();
  if (cur && cur.messages.length === 0) {
    delete cur.kind; // (a blank Draw It chat becomes a plain one)
    state.messages = cur.messages; // reuse the current blank chat instead of stacking empties
  } else {
    const c = makeChat();
    state.chats.push(c);
    state.currentId = c.id;
    state.messages = c.messages;
  }
  resetQuizUi();
  save();
  renderHistory();
  renderChatList();
  closeSidebar();
  promptInput.focus();
}
function deleteChat(id) {
  const idx = state.chats.findIndex((c) => c.id === id);
  if (idx === -1) return;
  state.chats.splice(idx, 1);
  if (!state.chats.length) state.chats.push(makeChat());
  if (state.currentId === id) {
    state.currentId = state.chats[0].id;
    state.messages = curChat().messages;
    resetQuizUi();
    renderHistory();
  }
  save();
  renderChatList();
}
menuBtn.addEventListener('click', openSidebar);
sidebarClose.addEventListener('click', closeSidebar);
sidebarOverlay.addEventListener('click', closeSidebar);
newChatBtn.addEventListener('click', createNewChat);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sidebar.classList.contains('open')) closeSidebar();
});

/* ---------- voice input ---------- */
const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
// (v295) the ask box's mic is the one every box uses (mic.js): the words appear in the box as they are said,
// the button turns red with Stop and a pulsing "Listening… speak now" line while it records, a blocked or
// failing mic says why, and where the browser can't listen (some phone apps) Cassie records and writes it down.
// When the student stops talking, the question is sent.
setTimeout(() => {
  if (!window.CassieMic || !micBtn) return;
  window.CassieMic.attach(promptInput, { button: micBtn, row: promptInput.closest('.composer-row') || null, send: (text) => { autoGrow(); track('feature', 'voice-in'); handleSend(text); } });
  promptInput.addEventListener('input', autoGrow);
}, 0);

/* ---------- voice output ---------- */
let readAloud = null; // the answer being read aloud right now
// Read an answer aloud in Jessica's studio voice (voice.js). When what's left of the month's voice
// can't cover it, she types instead and says so once: never another voice.
function speak(text) {
  if (!state.voiceOut || voiceChat) return; // the voice screen speaks for itself
  if (readAloud) { readAloud.stop(); readAloud = null; }
  const clean = cleanForSpeech(text);
  if (!clean || !humanVoiceWanted()) return;
  const h = window.CassieVoice.speak(clean, { gender: voiceGender(), onStart: () => botMood('talking') });
  readAloud = h;
  h.done.then(() => { if (readAloud === h) readAloud = null; if (bot2d && bot2d.state === 'talking') botMood('idle'); });
}

/* ---------- Talk with Cassie: a real voice conversation ----------
   The sound-wave button opens a screen where you just talk. Three ways to use it:
     Chat         — ask anything out loud
     Teach Cassie — explain a topic; she plays the curious classmate and asks questions
                    (you learn by teaching), then tells you what you missed
     Quiz me      — she quizzes you out loud and tells you if you got it right
   Hearing you: the browser's own speech recognition (Chrome, Edge, Safari). Where there
   isn't one, the app records and the Cassie server (or your own Groq key) writes it down.
   Talking: Jessica's studio voice only; when it isn't there, the chat goes on typed. Everything is saved in the chat. */
const VOICE_MODES = {
  chat: { label: 'Chat', hello: 'Hi! I’m listening. Ask me anything.', tip: 'Ask anything out loud. Tap Cassie to stop her talking.' },
  teach: { label: 'Teach Cassie', hello: 'Okay, I’m your student today! What are you going to teach me?', tip: 'Explain a topic like you’re teaching a friend. Cassie asks questions and catches what you missed. Say “I’m done” for your report.' },
  quiz: { label: 'Quiz me', hello: 'Quiz time! What topic should I quiz you on?', tip: 'Answer out loud. Cassie tells you if you’re right and why.' },
};
const voiceBtn = document.getElementById('voice-btn');
const canHear = () => !!SpeechRecognitionCtor || !!(navigator.mediaDevices && window.MediaRecorder);
// the mic beside the other boxes (mic.js): where the browser can't listen, Cassie's server writes it down
if (window.CassieMic) window.CassieMic.setup({ transcribe: (blob) => transcribeAudio(blob) });
const boardHear = () => (window.CassieMic && window.CassieMic.can() ? window.CassieMic.listen : null);
// Cassie's voice (voice.js): Jessica, her studio voice, through Cassie's server. It is the only voice.
const humanVoiceWanted = () => !!window.CassieVoice && window.CassieVoice.supported();
if (window.CassieVoice && SERVER) window.CassieVoice.studio.setup({ server: SERVER, uid: installId(), token: () => authToken() }); // (the voice is per account: signed in, its plan's month)
if (window.CassieVoice) window.CassieVoice.onChange(voiceHalfNote);
// half of this month's studio voice used: Cassie says so, once a month per account
function voiceHalfNote() {
  const S = window.CassieVoice && window.CassieVoice.studio;
  if (!S || !S.known() || S.guest() || !S.max() || !state.account) return;
  const used = S.used(), max = S.max(), mark = `${state.account.email}|${phDay().slice(0, 7)}`;
  if (used < max / 2 || state.voiceHalf === mark) return;
  state.voiceHalf = mark; save();
  const back = /^\d{4}-\d{2}-\d{2}$/.test(S.back()) ? new Date(S.back() + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : 'the 1st';
  const n = document.createElement('p'); // (a note on screen for a few seconds, like the voice's own notes)
  n.className = 'cv-note voice-half'; n.setAttribute('role', 'status');
  n.textContent = `Heads up: you’ve used half of this month’s studio voice. ${Math.max(0, max - used).toLocaleString('en-PH')} of ${max.toLocaleString('en-PH')} characters left, and it all comes back on ${back}.`;
  document.body.appendChild(n);
  setTimeout(() => n.remove(), 9000);
}
function voiceAgain() { try { if (window.CassieVoice && SERVER) window.CassieVoice.studio.refresh(); } catch (e) { /* ignore */ } }
let voiceUI = null;

// Turn an answer into something that sounds right read aloud.
function cleanForSpeech(t) {
  return String(t || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[\[[^\]]*\]\]/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1 over $2')
    .replace(/\\sqrt\{([^}]*)\}/g, 'the square root of $1')
    .replace(/\\times|×/g, ' times ').replace(/\\div|÷/g, ' divided by ').replace(/\\cdot|·/g, ' times ')
    .replace(/\^2\b/g, ' squared').replace(/\^3\b/g, ' cubed').replace(/\^\{?(-?\w+)\}?/g, ' to the power of $1')
    .replace(/≠/g, ' is not equal to ').replace(/≤/g, ' is at most ').replace(/≥/g, ' is at least ').replace(/→/g, ' to ')
    .replace(/\s=\s/g, ' equals ')
    .replace(/\\[a-zA-Z]+/g, ' ').replace(/[$\\{}]/g, '')
    .replace(/^\s*[-*•]\s+/gm, '').replace(/^\s*#+\s*/gm, '').replace(/[*_#>|]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
// Cassie's voice can be a woman's (Jessica) or a man's (Chris): Settings, or the switch on the voice screen.
const voiceGender = () => (state.voiceGender === 'man' ? 'man' : 'woman');
function buildVoiceUI() {
  const el = document.createElement('div');
  el.className = 'vc';
  el.hidden = true;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Talk with Cassie');
  el.innerHTML = `
    <div class="vc-top">
      <button type="button" class="vc-x" aria-label="End the conversation">×</button>
      <div class="vc-modes" role="tablist" aria-label="How to talk">
        ${Object.entries(VOICE_MODES).map(([k, m]) => `<button type="button" role="tab" data-vmode="${k}">${m.label}</button>`).join('')}
      </div>
      <div class="vc-gender" role="radiogroup" aria-label="Cassie's voice"><button type="button" role="radio" data-gender="woman">Woman</button><button type="button" role="radio" data-gender="man">Man</button></div>
    </div>
    <button type="button" class="vc-stage" aria-label="Cassie. Tap her to stop her talking, or to start listening"><span class="vc-ring"></span><span class="vc-bot"></span></button>
    <p class="vc-status" aria-live="polite"></p>
    <p class="vc-you"></p>
    <p class="vc-cassie" aria-live="polite"></p>
    <div class="vc-care" hidden></div>
    <div class="vc-bar">
      <button type="button" class="vc-mic" aria-label="Pause listening"><svg viewBox="0 0 24 24"><path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-2.1A7 7 0 0 0 19 12h-2z"/></svg></button>
    </div>
    <p class="vc-tip"></p>`;
  document.body.appendChild(el);
  const q = (s) => el.querySelector(s);
  const ui = { el, status: q('.vc-status'), you: q('.vc-you'), cassie: q('.vc-cassie'), care: q('.vc-care'), mic: q('.vc-mic'), tip: q('.vc-tip'), gender: q('.vc-gender'), stage: q('.vc-stage'), bot: null };
  if (window.CassieBot) ui.bot = window.CassieBot.create(q('.vc-bot'), { glow: true, accent: accentHex() || '#d8343c' });
  q('.vc-x').addEventListener('click', closeVoice);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeVoice(); });
  q('.vc-modes').addEventListener('click', (e) => { const b = e.target.closest('[data-vmode]'); if (b && voiceChat && b.dataset.vmode !== voiceChat.mode) startVoiceMode(b.dataset.vmode); });
  ui.mic.addEventListener('click', () => {
    const v = voiceChat;
    if (!v) return;
    if (v.phase === 'listening') { if (v.heardSomething && v.finish) v.finish(); else pauseVoice(); }
    else if (v.phase === 'speaking') { v.stopSpeaking && v.stopSpeaking(); }
    else if (v.phase === 'paused') listenVoice();
  });
  // tapping Cassie: stops her talking; when she isn't, it's the mic (a tap on her always does something)
  ui.stage.addEventListener('click', () => {
    const v = voiceChat;
    if (!v) return;
    if (v.phase === 'speaking' && v.stopSpeaking) v.stopSpeaking();
    else if (v.phase === 'paused') listenVoice();
    else if (v.phase === 'listening') setVoicePhase('listening', 'I’m listening. Say something, or tap the mic to pause.');
  });
  const markGender = () => ui.gender.querySelectorAll('[data-gender]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.gender === voiceGender())));
  markGender();
  ui.gender.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gender]');
    if (!b) return;
    state.voiceGender = b.dataset.gender; save(); markGender();
    const sel = document.getElementById('voice-gender-select'); if (sel) sel.value = voiceGender();
    if (voiceChat && voiceChat.phase !== 'thinking') { voiceChat.stopSpeaking && voiceChat.stopSpeaking(); stopHearing(); newConversationVoice(voiceChat); sayThenListen('Hi! This is my voice now.'); }
  });
  ui.markGender = markGender;
  return ui;
}

/* Settings → Voice: is Jessica's voice there, and when is she back if she's resting? */
const HV_SAMPLE = 'Hi! I’m Cassie. Let’s study together. Ask me anything, and I’ll explain it step by step.';
const VOICE_ENOUGH = 400; // (about one spoken answer)
function voiceBackDate(back) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(back || '') ? new Date(back + 'T12:00:00') : null;
  return d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : 'tomorrow';
}
function voiceLine() {
  const CV = window.CassieVoice;
  if (!CV || !CV.supported()) return CassieErrors.say('voice_unsupported');
  if (!CV.studio.known()) return SERVER ? 'Checking Cassie’s voice…' : CassieErrors.say('voice_not_set_up');
  if (!CV.studio.on()) return CassieErrors.say('voice_not_set_up');
  if (CV.studio.left() < VOICE_ENOUGH) return CassieErrors.say('voice_resting', { date: voiceBackDate(CV.studio.back()) });
  return `${voiceGender() === 'man' ? 'Chris’s' : 'Jessica’s'} voice is ready. Cassie reads her answers aloud in it.`;
}
function showHumanVoiceSetting() {
  const box = document.getElementById('hv-state');
  if (box) box.textContent = voiceLine();
}
function playHumanSample() {
  const CV = window.CassieVoice;
  if (!CV || !CV.supported()) { showHumanVoiceSetting(); return; }
  CV.unlock(); // inside the tap
  CV.speak(HV_SAMPLE, { gender: voiceGender() });
}
document.getElementById('hv-play')?.addEventListener('click', playHumanSample);
document.getElementById('voice-gender-select')?.addEventListener('change', () => { state.voiceGender = document.getElementById('voice-gender-select').value; showHumanVoiceSetting(); });
if (window.CassieVoice) window.CassieVoice.onChange(showHumanVoiceSetting);

// The voice screen decides when it opens: Jessica for the whole conversation, or a typed chat when
// what's left of her voice can't cover it. She never speaks in another voice.
function newConversationVoice(v) {
  if (v.voice) v.voice.end();
  v.voice = window.CassieVoice && window.CassieVoice.session ? window.CassieVoice.session({ gender: voiceGender(), onText: () => voiceToTyped(v) }) : null;
  if (!v.voice) { voiceToTyped(v); return false; }
  return v.voice.start() === 'studio';
}
// Jessica stopped partway: what she was saying is in the chat, the voice screen closes, the chat goes
// on typed, and the one line says why (once)
function voiceToTyped(v) {
  if (v.typed) return;
  v.typed = true;
  if (voiceChat === v) closeVoice();
  toTypedChat();
}
function toTypedChat() {
  if (window.CassieVoice) window.CassieVoice.notice();
  try { promptInput.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
}
function setVoicePhase(phase, text) {
  const v = voiceChat, ui = voiceUI;
  if (!v || !ui) return;
  v.phase = phase;
  ui.el.dataset.phase = phase;
  const say = { listening: 'Listening…', thinking: 'Thinking…', speaking: 'Cassie is talking. Tap her to cut in', paused: 'Paused. Tap the mic to talk' }[phase];
  ui.status.textContent = text || say || '';
  const mood = { listening: 'listening', thinking: 'thinking', speaking: 'talking', paused: 'idle' }[phase] || 'idle';
  if (ui.bot) ui.bot.setState(mood);
  ui.mic.setAttribute('aria-label', phase === 'listening' ? (v.heardSomething ? 'Send now' : 'Pause listening') : phase === 'speaking' ? 'Stop Cassie talking' : 'Start talking');
  ui.mic.classList.toggle('live', phase === 'listening');
}

function stopHearing() {
  const v = voiceChat;
  if (!v) return;
  if (v.rec) { try { v.rec.onend = null; v.rec.abort ? v.rec.abort() : v.rec.stop(); } catch (e) { /* ignore */ } v.rec = null; }
  if (v.recorder) { try { v.recorder.onstop = null; if (v.recorder.state !== 'inactive') v.recorder.stop(); } catch (e) { /* ignore */ } v.recorder = null; }
  clearInterval(v.vadTimer);
  v.finish = null;
}
function pauseVoice() { stopHearing(); setVoicePhase('paused'); }

// Cassie says something, then listens again.
function sayThenListen(text) {
  const v = voiceChat;
  if (!v) return Promise.resolve();
  const clean = cleanForSpeech(text);
  voiceUI.cassie.textContent = clean;
  setVoicePhase('speaking');
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      clearTimeout(v.speakTimer);
      v.stopSpeaking = null;
      resolve();
      if (voiceChat === v && !v.typed) { if (v.wantPause) setVoicePhase('paused'); else listenVoice(); }
    };
    // Jessica says it; if she can't, the words are on the screen and the chat goes on typed
    if (!clean || v.typed || !v.voice) { finish(); return; }
    const h = v.voice.speak(clean);
    v.stopSpeaking = () => { h.stop(); finish(); };
    h.done.then(() => { if (!done && voiceChat === v) finish(); });
  });
}

function listenVoice() {
  const v = voiceChat;
  if (!v) return;
  stopHearing();
  v.heardSomething = false; // what you said last stays on screen until you speak again
  setVoicePhase('listening');
  if (SpeechRecognitionCtor && !v.useRecorder) listenWithBrowser(v); else listenWithRecorder(v);
}
// Whisper (Groq, through Cassie's server or your own key) hears better than the browser —
// accents, Taglish and science words — so Cassie uses it when she can.
function accurateHearing() {
  return (SERVER || state.groqKey) && navigator.mediaDevices && window.MediaRecorder && (window.AudioContext || window.webkitAudioContext) && state.hearing !== 'fast';
}
function heard(text) {
  const v = voiceChat;
  if (!v) return;
  stopHearing();
  voiceUI.you.textContent = text;
  askOutLoud(text);
}
// Is the microphone really blocked? Phones (iPhone most of all) also refuse to listen when the
// mic is busy — Cassie was still talking, or listening started without a tap — even though it is
// allowed. Only a real "blocked" asks you to change the setting; otherwise a tap on the mic does it.
async function micBlocked() {
  try { const p = await navigator.permissions.query({ name: 'microphone' }); return p.state === 'denied'; } catch (e) { return null; } // null: this browser can't say
}
const MIC_BLOCKED = CassieErrors.say('mic_blocked');
async function micTrouble(v, sure) {
  if (voiceChat !== v) return;
  const blocked = await micBlocked();
  if (voiceChat !== v) return;
  if (blocked === true || (blocked === null && sure)) setVoicePhase('paused', /iPhone|iPad/.test(navigator.userAgent) ? MIC_BLOCKED + ' (iPhone: Settings → Safari → Microphone → Allow.)' : MIC_BLOCKED);
  else setVoicePhase('paused', 'Tap the mic to talk.');
}
function listenWithBrowser(v) {
  const rec = new SpeechRecognitionCtor();
  rec.lang = navigator.language || 'en-US';
  rec.continuous = true;
  rec.interimResults = true;
  let finalText = '', interim = '', timer = 0, sent = false, restarts = 0;
  const send = () => {
    if (sent) return; sent = true; clearTimeout(timer);
    const t = (finalText + ' ' + interim).replace(/\s+/g, ' ').trim();
    if (t) heard(t); else listenVoice();
  };
  rec.onresult = (e) => {
    interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    const t = (finalText + interim).trim();
    v.micWorked = true;
    v.heardSomething = !!t;
    voiceUI.you.textContent = t;
    if (t) setVoicePhase('listening', 'Listening… tap the mic to send now');
    clearTimeout(timer);
    timer = setTimeout(send, interim ? 1400 : 850); // a short pause means they've finished
  };
  rec.onerror = async (e) => {
    if (!/not-allowed|service-not-allowed|audio-capture/.test(e.error)) return;
    sent = true;
    // the recorder often works where the browser's listener won't (on iPhone it wants a fresh tap
    // every time) — unless the microphone really is blocked
    const canRecord = navigator.mediaDevices && window.MediaRecorder && (SERVER || state.groqKey);
    if (canRecord && !v.triedRecorder && (e.error !== 'not-allowed' || (await micBlocked()) !== true)) {
      v.triedRecorder = true; v.useRecorder = true;
      if (voiceChat === v) listenVoice();
      return;
    }
    micTrouble(v, e.error === 'not-allowed' && !v.micWorked);
  };
  rec.onend = () => {
    if (sent || voiceChat !== v || v.phase !== 'listening') return;
    if ((finalText + interim).trim()) { send(); return; }
    if (++restarts > 8) { sent = true; setVoicePhase('paused', 'Still there? Tap the mic when you’re ready.'); return; }
    try { rec.start(); } catch (e) { sent = true; setTimeout(listenVoice, 300); }
  };
  v.rec = rec;
  v.finish = send;
  try { rec.start(); } catch (e) { setTimeout(() => { if (voiceChat === v && v.phase === 'listening') listenVoice(); }, 400); }
}
async function listenWithRecorder(v) {
  // a microphone that went quiet (the phone took it back while Cassie talked) is opened again
  if (v.stream && !v.stream.getAudioTracks().some((t) => t.readyState === 'live')) { v.stream.getTracks().forEach((t) => t.stop()); v.stream = null; }
  if (!v.stream) {
    for (let tries = 0; !v.stream && tries < 2; tries++) {
      try { v.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) {
        if (voiceChat !== v) return;
        if (/NotAllowed|Security/.test(e.name) || tries) {
          // busy or refused: the browser's own listener may still work; otherwise say what to do
          if (!/NotAllowed|Security/.test(e.name) && SpeechRecognitionCtor && !v.triedBrowser) { v.triedBrowser = true; v.useRecorder = false; listenVoice(); return; }
          micTrouble(v, /NotAllowed|Security/.test(e.name) && !v.micWorked); return;
        }
        await new Promise((r) => setTimeout(r, 400)); // the mic may still be busy for a moment
      }
    }
  }
  v.micWorked = true;
  if (voiceChat !== v || v.phase !== 'listening') return;
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => window.MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
  const recorder = new MediaRecorder(v.stream, type ? { mimeType: type } : undefined);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  // hear when they start and stop talking
  let an = null, buf = null, src = null;
  try {
    v.actx = v.actx || new (window.AudioContext || window.webkitAudioContext)();
    src = v.actx.createMediaStreamSource(v.stream);
    an = v.actx.createAnalyser(); an.fftSize = 1024; src.connect(an);
    buf = new Float32Array(an.fftSize);
  } catch (e) { an = null; }
  // without a loudness meter Cassie can't tell when you stop: the mic button sends
  if (!an) { v.heardSomething = true; setVoicePhase('listening', 'Talk, then tap the mic to send'); }
  let spoke = false, lastLoud = 0;
  const t0 = Date.now();
  const stop = () => { clearInterval(v.vadTimer); try { if (recorder.state !== 'inactive') recorder.stop(); } catch (e) { /* ignore */ } try { src && src.disconnect(); } catch (e) { /* ignore */ } };
  v.finish = () => { spoke = true; stop(); };
  v.vadTimer = setInterval(() => {
    if (voiceChat !== v || v.phase !== 'listening') { stop(); return; }
    const now = Date.now();
    if (an) {
      an.getFloatTimeDomainData(buf);
      let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      if (Math.sqrt(sum / buf.length) > 0.02) {
        spoke = true; lastLoud = now;
        if (!v.heardSomething) { v.heardSomething = true; setVoicePhase('listening', 'Listening… tap the mic to send now'); }
      }
    }
    if (spoke && an && now - lastLoud > 800) stop();
    else if (!spoke && now - t0 > 15000) stop();
    else if (now - t0 > 45000) stop();
  }, 100);
  recorder.onstop = async () => {
    v.recorder = null;
    if (voiceChat !== v) return;
    if (!spoke) { setVoicePhase('paused', 'Still there? Tap the mic when you’re ready.'); return; }
    setVoicePhase('thinking', 'Writing down what you said…');
    try {
      const text = await transcribeAudio(new Blob(chunks, { type: recorder.mimeType || type || 'audio/webm' }));
      if (voiceChat !== v) return;
      v.hearFails = 0;
      if (text && !/^(thank you\.?|thanks for watching!?|you)$/i.test(text)) heard(text); else sayThenListen('Sorry, I didn’t catch that. Can you say it again?');
    } catch (e) {
      if (voiceChat !== v) return;
      v.hearFails = (v.hearFails || 0) + 1;
      if (v.hearFails >= 2 && SpeechRecognitionCtor) v.useRecorder = false; // the browser listens instead
      sayThenListen(e.friendly ? e.message : CassieErrors.say('not_heard'));
    }
  };
  v.recorder = recorder;
  recorder.start(250);
}
// A hint for Whisper: the words of what you're talking about, so "mitochondria" isn't heard as "my toe kondria".
function hearingHint() {
  const recent = state.messages.slice(-4).map((m) => (typeof m.content === 'string' ? m.content : '')).join(' ');
  return cleanForSpeech(recent).slice(-400);
}
/* A pinch inside a full-screen view (Labs, a lab, the 3D body and cells, the board) turns and zooms the
   picture, never the whole page: on iPhones a zoomed page leaves buttons hard to tap (or not tappable)
   and stays zoomed after you leave. In the chat, pinch-to-zoom stays on for reading. */
const inFullView = () => document.documentElement.matches('.labs-open, .x3d-open') || !!document.querySelector('.csk-wrap');
const pageZoomed = () => !!window.visualViewport && visualViewport.scale > 1.01;
// (v338) on a phone or tablet the whole app holds still: a pinch anywhere (the chat too) never zooms the page; only a
// drawing, a model or the board zooms itself, under the fingers (they use the touches themselves)
const touchScreen = window.matchMedia ? matchMedia('(pointer: coarse)') : { matches: false };
const holdZoom = () => touchScreen.matches || inFullView();
// (a page that is zoomed anyway can always be pinched back out: blocking that left students stuck)
['gesturestart', 'gesturechange'].forEach((t) => document.addEventListener(t, (e) => { if (holdZoom() && !pageZoomed()) e.preventDefault(); }, { passive: false }));
// two fingers on a view's buttons and panels must not zoom the page either (the 3D canvas uses them itself)
document.addEventListener('touchmove', (e) => { if (e.touches && e.touches.length > 1 && holdZoom() && !pageZoomed() && e.cancelable) e.preventDefault(); }, { passive: false }); // (v338: on a canvas too: the 3D view and the board take their pinch from pointer events, which this does not stop)
// While a full view is open the page is held at its normal size (maximum-scale=1, for as long as the view
// is open): this also stops an iPhone zooming into a box you type in, and puts back a page that got zoomed.
const viewportMeta = document.querySelector('meta[name=viewport]'), viewportBase = viewportMeta && viewportMeta.content;
const viewportHeld = viewportBase + ', maximum-scale=1';
function holdPageSize() {
  if (!viewportMeta) return;
  const want = holdZoom() ? viewportHeld : viewportBase;
  if (viewportMeta.content !== want) viewportMeta.content = want;
  else if (want === viewportHeld && pageZoomed()) { viewportMeta.content = viewportBase + ', maximum-scale=1, minimum-scale=1'; requestAnimationFrame(() => { viewportMeta.content = viewportHeld; }); }
}
new MutationObserver(holdPageSize).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
new MutationObserver(holdPageSize).observe(document.body, { childList: true }); // (the board opens without a class on the page)
document.addEventListener('focusin', holdPageSize, true);
if (window.visualViewport) visualViewport.addEventListener('resize', () => { if (holdZoom()) setTimeout(holdPageSize, 150); }); // (v338: a page that got zoomed anyway is put back)
holdPageSize(); // (v338: held from the start on a touch screen)

// One thing said out loud (the lab tutor's mic): the browser's own listening where there is one, else a
// short recording written down by Whisper. { done: Promise<text>, stop() } — stop() ends it early.
function hearOnce() {
  let stopFn = () => {}, finish, fail;
  const done = new Promise((res, rej) => { finish = res; fail = rej; });
  if (SpeechRecognitionCtor) {
    const rec = new SpeechRecognitionCtor();
    rec.continuous = false; rec.interimResults = false;
    let got = '';
    rec.addEventListener('result', (e) => { got = e.results[0][0].transcript; });
    rec.addEventListener('error', (e) => { if (e.error === 'no-speech' || e.error === 'aborted') finish(''); else fail(friendlyError(CassieErrors.say(/not-allowed|service-not-allowed/.test(e.error) ? 'mic_blocked' : 'not_heard'))); });
    rec.addEventListener('end', () => finish(got));
    try { rec.start(); } catch (e) { fail(e); }
    stopFn = () => { try { rec.stop(); } catch (e) { /* already stopped */ } };
  } else if (navigator.mediaDevices && window.MediaRecorder) {
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      const mr = new MediaRecorder(stream), chunks = [];
      mr.addEventListener('dataavailable', (e) => { if (e.data && e.data.size) chunks.push(e.data); });
      mr.addEventListener('stop', async () => {
        stream.getTracks().forEach((t) => t.stop());
        try { finish(chunks.length ? await transcribeAudio(new Blob(chunks, { type: mr.mimeType || 'audio/webm' })) : ''); } catch (e) { fail(e); }
      });
      mr.start();
      stopFn = () => { if (mr.state !== 'inactive') mr.stop(); };
      setTimeout(stopFn, 15000);
    }).catch(() => fail(new Error('Allow the microphone to talk to Cassie, or type instead.')));
  } else fail(friendlyError(CassieErrors.say('cant_listen')));
  return { done, stop: () => stopFn() };
}
async function transcribeAudio(blob) {
  const ext = /mp4/.test(blob.type) ? 'm4a' : /ogg/.test(blob.type) ? 'ogg' : 'webm';
  const hint = hearingHint();
  const form = (extra) => { const fd = new FormData(); fd.append('file', blob, 'speech.' + ext); if (hint) fd.append('prompt', hint); Object.entries(extra).forEach(([k, val]) => fd.append(k, val)); return fd; };
  if (state.groqKey) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + state.groqKey }, body: form({ model: 'whisper-large-v3-turbo', response_format: 'json' }) });
      if (r.ok) return String((await r.json()).text || '').trim();
    } catch (e) { /* the server can still do it */ }
  }
  if (SERVER) {
    let r;
    try { r = await fetch(SERVER + '/transcribe', { method: 'POST', body: form({ uid: installId() }), signal: waitAtMost(SERVER_WAIT.hear) }); }
    catch (e) { throw new Error(tooSlow(e) ? 'That took too long. Try saying it again?' : 'Sorry, I couldn’t hear that. Try again?'); }
    if (r.status === 404 && SpeechRecognitionCtor && voiceChat) { voiceChat.useRecorder = false; throw new Error('Sorry, can you say that again?'); } // an older server: the browser listens instead
    if (r.ok) return String((await r.json()).text || '').trim();
    let m = ''; try { m = (await r.json()).error?.message || ''; } catch (e) { /* not JSON */ }
    throw new Error(m || 'Sorry, I couldn’t hear that. Try again?');
  }
  throw new Error('To talk with me here, use Chrome, Edge or Safari, or add a free Groq key in Settings.');
}

// Cut a growing answer into pieces to speak: the first piece as soon as there is one (short, so
// she starts quickly), later ones a sentence or two at a time. Returns [pieces, where it got to].
function speakablePieces(text, from, finished) {
  const out = [];
  let i = from;
  for (;;) {
    const rest = text.slice(i);
    if (!rest.trim()) break;
    const first = !out.length && from === 0;
    const m = /[.!?…]+["”’)]*(\s|$)/.exec(rest);
    let end = m ? m.index + m[0].length : -1;
    // a long sentence: cut at a comma so no piece takes long to make
    const lim = first ? 60 : 200;
    if ((end < 0 || end > lim) && rest.length > lim) { const cut = Math.max(rest.lastIndexOf(', ', lim), rest.lastIndexOf('; ', lim), rest.lastIndexOf(' - ', lim)); if (cut > 20) end = cut + 2; }
    if (end < 0) { if (finished) end = rest.length; else break; }
    // short sentences after the first are joined to the next (fewer, smoother pieces)
    if (!first && end < 40 && !finished) { const m2 = /[.!?…]+["”’)]*(\s|$)/.exec(rest.slice(end)); if (!m2) break; end += m2.index + m2[0].length; }
    out.push(rest.slice(0, end).trim()); i += end;
  }
  return [out.filter(Boolean), i];
}
async function askOutLoud(text) {
  const v = voiceChat;
  if (!v) return;
  setVoicePhase('thinking');
  voiceUI.cassie.textContent = '';
  const before = state.messages.length;
  // she starts speaking the first sentence while the rest of the answer is still coming
  const live = v.voice ? v.voice.stream({ onStart: () => { if (voiceChat === v) setVoicePhase('speaking'); } }) : null;
  let upTo = 0;
  v.stopSpeaking = live ? () => live.stop() : null;
  const onDelta = (sofar) => {
    if (voiceChat !== v) return;
    const t = String(sofar).trimStart(), mark = window.CassieCare ? window.CassieCare.MARK : '';
    if (mark && t && (t.startsWith(mark) || mark.startsWith(t))) return; // care: said gently below, not read out as it comes
    const clean = cleanForSpeech(sofar);
    voiceUI.cassie.textContent = clean;
    if (!live) return;
    const [pieces, at] = speakablePieces(clean, upTo, false);
    upTo = at; pieces.forEach((p) => live.push(p));
  };
  try { await handleSend(text, { mode: v.mode === 'teach' ? 'teach' : 'voice', onDelta }); } catch (e) { /* handleSend shows its own errors */ }
  if (voiceChat !== v) { if (live) live.stop(); return; }
  const last = state.messages[state.messages.length - 1];
  const reply = state.messages.length > before && last && last.role === 'assistant' ? last.content : '';
  // a student at risk: Cassie says it gently, and the crisis lines stay on the screen to tap
  if (reply && last.care && window.CassieCare) {
    if (live) live.stop();
    voiceUI.care.replaceChildren(window.CassieCare.card(last.care.lang, last.care.aiWords));
    voiceUI.care.hidden = false;
    voiceUI.cassie.textContent = '';
    sayThenListen(window.CassieCare.spoken(last.care.lang, last.care.aiWords));
    return;
  }
  track('feature', 'voice');
  if (live && reply) {
    // the rest of the answer, then listen again
    const clean = cleanForSpeech(reply);
    voiceUI.cassie.textContent = clean;
    const [pieces] = speakablePieces(clean, Math.min(upTo, clean.length), true);
    pieces.forEach((p) => live.push(p));
    live.end();
    if (v.phase !== 'speaking') setVoicePhase('speaking');
    v.stopSpeaking = () => { live.stop(); };
    await live.done;
    if (voiceChat !== v || v.typed) return; // (Jessica stopped partway: the rest is on screen, and the chat goes on typed)
    v.stopSpeaking = null;
    if (v.wantPause) setVoicePhase('paused'); else listenVoice();
    return;
  }
  if (live) live.stop();
  sayThenListen(reply || CassieErrors.say('voice_no_answer'));
}

function startVoiceMode(mode) {
  const v = voiceChat;
  if (!v) return;
  v.stopSpeaking && v.stopSpeaking();
  stopHearing();
  v.mode = VOICE_MODES[mode] ? mode : 'chat';
  voiceUI.el.querySelectorAll('[data-vmode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.vmode === v.mode)));
  voiceUI.tip.textContent = VOICE_MODES[v.mode].tip;
  voiceUI.you.textContent = '';
  quizMode = v.mode === 'quiz';
  if (quizBtn) quizBtn.classList.toggle('active', quizMode);
  setQuizLabel(quizMode ? 'Stop quiz' : 'Quiz me');
  dressCassie();
  sayThenListen(VOICE_MODES[v.mode].hello);
}

function openVoice(mode = 'chat', checked = false) {
  if (!canChat()) { openSettings(); return; }
  if (!canHear()) { renderMessage('assistant', CassieErrors.say('no_mic_browser')); return; }
  // what's left of Jessica's voice can't cover a conversation: Cassie says so once and the chat stays typed
  const CV = window.CassieVoice;
  if (CV && SERVER && !CV.studio.known() && !checked) { CV.unlock(); CV.studio.refresh().finally(() => openVoice(mode, true)); return; }
  if (!CV || !CV.canSay(CV.CHAT_CHARS)) { toTypedChat(); return; }
  if (!voiceUI) voiceUI = buildVoiceUI();
  if (voiceChat) closeVoice();
  voiceChat = { mode, phase: 'paused', quizBefore: quizMode, useRecorder: !SpeechRecognitionCtor || !!accurateHearing() };
  voiceUI.el.hidden = false;
  document.documentElement.classList.add('vc-open');
  if (voiceUI.bot) voiceUI.bot.pause(false);
  track('feature', 'voice:' + mode);
  if (window.CassieVoice) window.CassieVoice.unlock(); // inside the tap, so phones let her speak later
  if (!newConversationVoice(voiceChat)) return; // (no voice left: she says so once, and the chat goes on typed)
  startVoiceMode(mode); // speaks right away, inside the tap, so phones allow the sound
  setTimeout(() => { try { voiceUI.mic.focus(); } catch (e) { /* ignore */ } }, 60);
}
function closeVoice() {
  const v = voiceChat;
  if (!v) return;
  v.stopSpeaking && v.stopSpeaking();
  if (v.voice) v.voice.end();
  voiceChat = null;
  if (v.rec) { try { v.rec.onend = null; v.rec.abort(); } catch (e) { /* ignore */ } }
  if (v.recorder) { try { v.recorder.onstop = null; v.recorder.stop(); } catch (e) { /* ignore */ } }
  clearInterval(v.vadTimer); clearTimeout(v.speakTimer);
  if (v.stream) v.stream.getTracks().forEach((t) => t.stop());
  if (v.actx) { try { v.actx.close(); } catch (e) { /* ignore */ } }
  quizMode = v.quizBefore;
  if (quizBtn) quizBtn.classList.toggle('active', quizMode);
  setQuizLabel(quizMode ? 'Stop quiz' : 'Quiz me');
  dressCassie();
  voiceUI.el.hidden = true;
  voiceUI.care.hidden = true; voiceUI.care.replaceChildren();
  document.documentElement.classList.remove('vc-open');
  if (voiceUI.bot) voiceUI.bot.pause(true);
  try { voiceBtn && voiceBtn.focus(); } catch (e) { /* ignore */ }
}
if (voiceBtn) {
  voiceBtn.hidden = !canHear();
  voiceBtn.addEventListener('click', () => openVoice('chat'));
}
// a link like app.html?talk=teach opens it (the first sound still needs a tap on phones)
{ const t = new URLSearchParams(location.search).get('talk'); if (t && voiceBtn && !voiceBtn.hidden) setTimeout(() => openVoice(VOICE_MODES[t] ? t : 'chat'), 400); }

/* ---------- highlight-to-ask (the Ask Cassie button by a selection) ---------- */
/* Select any text in an answer, tap Ask Cassie, and pick Explain / Answer /
   Code it — the result shows in a small popover right there, without
   touching the main chat. It's a separate, throwaway lookup. */
let highlightGen = 0;

function hideHighlightPopover() {
  highlightPopover.hidden = true;
  lastPopoverText = ''; // allow re-selecting the same text to reopen it
  highlightGen++; // invalidate any in-flight request
}

function positionPopover(rect) {
  const width = highlightPopover.offsetWidth || 280;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.max(12, Math.min(left, window.innerWidth - width - 12));
  highlightPopover.style.left = `${left}px`;

  const estHeight = highlightPopover.offsetHeight || 90;
  const spaceAbove = rect.top;
  const top = spaceAbove > estHeight + 16
    ? rect.top - estHeight - 8
    : Math.min(rect.bottom + 8, window.innerHeight - estHeight - 12);
  highlightPopover.style.top = `${Math.max(8, top)}px`;
}

function setPopoverContent(text, { muted = false } = {}) {
  highlightPopoverBody.classList.toggle('muted', muted);
  renderFormatted(highlightPopoverBody, text);
}

let pendingText = '';
let pendingRect = null;
let lastPopoverText = ''; // the selection currently shown, so we don't overwrite an answer
let popoverComplexity = 'normal'; // 'eli5' | 'normal' | 'advanced'
let lastMode = null; // 'explain' | 'answer' | 'code' — for re-running at a new depth

function setPopoverChoice(text, rect) {
  pendingText = text;
  pendingRect = rect;
  lastPopoverText = text;
  highlightPopoverBody.classList.remove('muted');
  highlightPopoverBody.innerHTML = `
    <div class="popover-question">What should I do with this?</div>
    <div class="popover-choice-row">
      <button type="button" class="popover-choice-btn" data-mode="explain">Explain</button>
      <button type="button" class="popover-choice-btn" data-mode="answer">Answer</button>
      <button type="button" class="popover-choice-btn" data-mode="code">Code</button>
    </div>
  `;
  positionPopover(rect);
}

// After Explain/Code, show the answer with a depth control (ELI5 / Normal /
// Advanced) on top so the student can re-explain simpler or deeper in place.
function depthBarHTML() {
  return `<div class="popover-complexity" role="group" aria-label="Explanation depth">
      <button type="button" class="pc-lvl${popoverComplexity === 'eli5' ? ' active' : ''}" data-lvl="eli5">ELI5</button>
      <button type="button" class="pc-lvl${popoverComplexity === 'normal' ? ' active' : ''}" data-lvl="normal">Normal</button>
      <button type="button" class="pc-lvl${popoverComplexity === 'advanced' ? ' active' : ''}" data-lvl="advanced">Advanced</button>
    </div>`;
}
function setPopoverResult(reply, mode) {
  track('feature', 'highlight:' + (mode || 'explain'));
  highlightPopoverBody.classList.remove('muted');
  const withDepth = mode === 'explain' || mode === 'code';
  highlightPopoverBody.innerHTML = (withDepth ? depthBarHTML() : '') + '<div class="popover-result"></div>';
  renderFormatted(highlightPopoverBody.querySelector('.popover-result'), reply);
}

highlightPopoverBody.addEventListener('click', (e) => {
  const lvl = e.target.closest('.pc-lvl');
  if (lvl) {
    // tapping a depth chip re-runs the last explanation at that complexity
    popoverComplexity = lvl.dataset.lvl;
    highlightPopoverBody.querySelectorAll('.pc-lvl').forEach((b) => b.classList.toggle('active', b === lvl));
    if (lastMode) runExplainOrAnswer(pendingText, pendingRect, lastMode);
    return;
  }
  const btn = e.target.closest('.popover-choice-btn');
  if (!btn) return;
  runExplainOrAnswer(pendingText, pendingRect, btn.dataset.mode);
});

async function runExplainOrAnswer(text, rect, mode) {
  const myGen = ++highlightGen;
  lastMode = mode;
  setPopoverContent('Thinking…', { muted: true });
  positionPopover(rect);

  if (!canChat()) {
    setPopoverContent('Add a free Groq or Gemini key in Settings first.', { muted: true });
    positionPopover(rect);
    openSettings();
    detourToElement(groqKeyInput, { click: true, resumeAfter: 1200 });
    return;
  }

  setCursorMode('thinking');
  botMood('highlighting');
  const depth = popoverComplexity === 'eli5'
    ? ' Explain it like I\'m 5: super simple, everyday words, a short friendly analogy, and no jargon.'
    : popoverComplexity === 'advanced'
      ? ' Give an advanced, in-depth explanation: precise terminology, the underlying mechanisms, and any important nuances.'
      : '';
  let prompt;
  if (mode === 'answer') {
    prompt = `Give only the direct answer to this. No explanation, no extra words:\n\n"${text}"`;
  } else if (mode === 'code') {
    prompt = `Write clean, well-commented code that solves or implements this. Pick a sensible language if none is stated, put the code in a fenced code block, and briefly explain how it works.${depth}\n\n"${text}"`;
  } else {
    prompt = `Answer this and explain your reasoning. Give the answer, then explain why/how.${depth}\n\n"${text}"`;
  }
  try {
    const reply = await askCassie([{ role: 'user', content: prompt }]);
    if (myGen !== highlightGen) return; // a newer selection superseded this one
    setPopoverResult(reply, mode);
    positionPopover(rect);
    detourToElement(highlightPopover, { click: true, resumeAfter: 900 });
  } catch (err) {
    if (myGen !== highlightGen) return;
    setPopoverContent(errorText(err), { muted: true });
    positionPopover(rect);
  } finally {
    if (myGen === highlightGen) setCursorMode('idle');
  }
}

/* Explicit "I'm done" actions also clear the actual text selection, not
   just our UI state — otherwise re-highlighting the exact same range
   afterward fires no selectionchange event at all (browsers only fire it
   on a real change) and the popover would never come back. Passive hides
   (scroll, clicking elsewhere) leave the selection alone, since the user
   might be in the middle of selecting something else entirely. */
function dismissHighlightPopover() {
  window.getSelection()?.removeAllRanges();
  hideHighlightPopover();
}

highlightPopoverClose.addEventListener('click', dismissHighlightPopover);

let lastTouchEndAt = 0;
document.addEventListener('mousedown', (e) => {
  // ignore the synthesized mousedown that follows a touch selection, or it
  // would hide the popover on phones the instant it appears
  if (Date.now() - lastTouchEndAt < 700) return;
  if (!highlightPopover.contains(e.target)) hideHighlightPopover();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !highlightPopover.hidden) dismissHighlightPopover();
});

/* Right-click on selected text keeps the browser's own menu, so Copy works as usual. */

/* Highlight-to-ask, in the reader only (v274): selecting words in a file opened with Read & highlight opens the
   Explain / Answer / Code popover. In chat, highlighting is just highlighting, to copy and paste: Highlight help
   and its two switches are gone from the app (the browser extension explains highlights on other pages).
   Debounced so it waits for the selection to settle (mobile selection-handle dragging fires many events). */
let selPopoverTimer = null;
function trySelectionPopover() {
  if (!highlightPopover) return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
  const text = sel.toString().trim();
  if (text.length < 2) return;
  const range = sel.getRangeAt(0);
  const anchor = range.commonAncestorContainer;
  const el = anchor.nodeType === 1 ? anchor : anchor.parentElement;
  if (!el) return;
  if (el.closest('input, textarea')) return;         // ignore typed text
  if (!el.closest('#reader-body')) return; // (v274) only a file open in the reader
  // if this exact selection is already open (e.g. showing an answer), leave it
  if (!highlightPopover.hidden && text === lastPopoverText) return;
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  highlightPopover.hidden = false;
  setPopoverChoice(text, rect);
}
function scheduleSelectionPopover(delay) {
  clearTimeout(selPopoverTimer);
  selPopoverTimer = setTimeout(trySelectionPopover, delay);
}
// Highlight-to-ask on every device: selecting text in an answer opens the
// popover; picking a choice shows the answer; clicking away hides it; and
// selecting new text opens it again. Clicks inside the popover never re-trigger.
function fromPopover(e) { return e.target && e.target.closest && e.target.closest('.highlight-popover'); }
document.addEventListener('mouseup', (e) => { if (!fromPopover(e)) scheduleSelectionPopover(10); });
document.addEventListener('touchend', (e) => {
  lastTouchEndAt = Date.now();
  // wait past the browser's synthesized mouse events so the outside-tap
  // handler doesn't immediately hide the popover we're about to show
  if (!fromPopover(e)) scheduleSelectionPopover(380);
}, { passive: true });
document.addEventListener('selectionchange', () => scheduleSelectionPopover(450));

chatLog.addEventListener('scroll', hideHighlightPopover);
document.getElementById('reader-body')?.addEventListener('scroll', hideHighlightPopover);
window.addEventListener('resize', hideHighlightPopover);

/* ---------- anonymous usage stats (optional, opt-out in Settings → You) ---------- */
// Usage counts go to Cassie's server (config.js). No server = nothing is sent.
const ANALYTICS_URL = window.CASSIE_ANALYTICS_URL || (SERVER ? SERVER + '/e' : '');
// What is sent: a random install id, the event (app opened / feature used), and coarse
// profile buckets (student/pro, grade band, age band). With "topics" on (adults only),
// up to 5 single keywords per message — never names, messages, files, or keys, and
// nothing at all from Talk mode.
function installId() {
  try {
    let id = localStorage.getItem('cassie.aid');
    if (!id) { id = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)); localStorage.setItem('cassie.aid', id); }
    return id;
  } catch (e) { return ''; }
}
const STOP = new Set(('the a an and or but if then so to of in on at for with from by about as is are was were be been being do does did can could would should will shall may might must have has had this that these those it its i me my we our you your he she they them their what which who whom whose why how when where please thanks thank explain answer tell show give make help need want like just also more most very really some any each every there here into onto than too much many cassie okay yes hello hi hey get got know think use using used write writing list summarize summary summarise example examples simple simply terms word words mean means meaning define definition question questions answer answers step steps easy quick short long better best good great thing things something kind type make made does done doing find look give gave take took want wanted able sure about again only even still well other another first second last next same ' +
  'ang ng sa mga na at ko mo ako ikaw siya ito iyan yan yung po ba naman lang din rin kasi para pero kung may wala hindi oo opo ano paano bakit saan kailan sino nga pa ni nila namin natin kami tayo sila kayo').split(' '));
let trackQ = [], wordQ = [], trackTimer = null;
function track(event, name = '') {
  const an = state.analytics;
  if (!ANALYTICS_URL || !an || an.usage === false || !installId()) return;
  if (state.profile && state.profile.age < 13) return; // nothing at all is counted for under-13s
  trackQ.push({ e: event, n: String(name || '').slice(0, 40), t: Date.now() });
  clearTimeout(trackTimer); trackTimer = setTimeout(flushTrack, 5000);
  if (trackQ.length >= 20) flushTrack();
}
function trackWords(text) {
  const an = state.analytics, p = state.profile || {};
  if (!ANALYTICS_URL || !an || !an.usage || !an.topics || counselorMode || (p.age && p.age < 18)) return;
  const own = String(p.name || '').toLowerCase();
  const words = String(text || '').toLowerCase().replace(/\S+@\S+|https?:\/\/\S+/g, ' ').split(/[^\p{L}]+/u)
    .filter((w) => w.length >= 4 && w.length <= 24 && !STOP.has(w) && w !== own);
  [...new Set(words)].slice(0, 5).forEach((w) => wordQ.push(w));
}
function trackCtx() {
  const p = state.profile || {};
  const grp = p.role === 'student' ? (GRADE_GROUPS.find((g) => g[2].includes(p.grade)) || [''])[0] : '';
  const standalone = window.matchMedia && matchMedia('(display-mode: standalone)').matches;
  return { role: p.role || '', grade: grp, age: ageBand(p.age), platform: (/Mobi|Android|iPhone/i.test(navigator.userAgent) ? 'phone' : 'computer') + (standalone ? ' app' : ''), lang: (navigator.language || '').slice(0, 5), version: 'v' + APP_VERSION };
}
function flushTrack() {
  if (!ANALYTICS_URL || (!trackQ.length && !wordQ.length)) return;
  const body = JSON.stringify({
    uid: installId(),
    ctx: trackCtx(),
    events: trackQ.splice(0, 50), words: wordQ.splice(0, 50),
  });
  try {
    if (navigator.sendBeacon) navigator.sendBeacon(ANALYTICS_URL, new Blob([body], { type: 'text/plain' }));
    else fetch(ANALYTICS_URL, { method: 'POST', body, keepalive: true, headers: { 'content-type': 'text/plain' } }).catch(() => {});
  } catch (e) { /* offline — fine */ }
}
addEventListener('pagehide', flushTrack);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushTrack(); });

/* ---------- profile: a quick sign-up on first open ---------- */
// Name, student or professional, grade (students) or field (professionals), and age.
// Sets Cassie's explanation level and Student/Pro mode, and personalises answers.
// Stored only in this browser.
const GRADE_GROUPS = [
  ['Preschool', 'elementary', ['Nursery', 'Kindergarten']],
  ['Elementary', 'elementary', ['Elementary', 'Grade 1', 'Grade 2', 'Grade 3', 'Grade 4', 'Grade 5', 'Grade 6']],
  ['Junior High School', 'middle', ['Junior High', 'Grade 7', 'Grade 8', 'Grade 9', 'Grade 10']],
  ['Senior High School', 'high', ['Senior High', 'Grade 11', 'Grade 12']],
  ['College / University', 'college', ['College', '1st year college', '2nd year college', '3rd year college', '4th year college', '5th year college']],
  ['Graduate school', 'college', ['Graduate school']],
  ['Board exam', 'college', ['Board exam reviewee']],
  ['Working', 'auto', ['Working professional']],
];
const WORKING = 'Working professional';
const levelForGrade = (g) => { const grp = GRADE_GROUPS.find((x) => x[2].includes(g)); return grp ? grp[1] : 'auto'; };
const ageBand = (a) => (!a ? '' : a < 13 ? 'under 13' : a < 18 ? '13-17' : a < 25 ? '18-24' : a < 35 ? '25-34' : a < 50 ? '35-49' : '50+');
function profileLine(p) {
  const who = p.role === 'pro' ? (p.who === 'teach' ? 'a teacher or parent' : `a working professional${p.field ? ` (${p.field})` : ''}`)
    : /^(Nursery|Kindergarten)$/.test(p.grade || '') ? `a little one in ${p.grade.toLowerCase()}`
    : p.grade === 'Board exam reviewee' ? 'reviewing for a board exam (like the LET)'
    : /^(Elementary|Junior High|Senior High|College)$/.test(p.grade || '') ? `${p.grade === 'Elementary' ? 'an elementary' : 'a ' + p.grade.toLowerCase()} student`
    : `a ${p.grade || 'student'} student`.replace('a Graduate school student', 'a graduate student');
  const young = (p.age && p.age < 8) || /^(Nursery|Kindergarten)$/.test(p.grade || '');
  return `You're helping ${p.name || 'the user'}${p.age ? `, age ${p.age}` : ''} - ${who}. Use their name now and then when talking with them, but never inside a paper, essay or anything they will hand in. Pitch every explanation to that level.${young ? ' They are a very young child: use very short sentences, simple everyday words and a warm, playful tone, and keep everything safe.' : p.age && p.age < 13 ? ' They are a young child: keep it simple, warm and safe.' : ''}`;
}
function openProfile(first) {
  const p = state.profile || (state.account && state.account.name ? { name: state.account.name } : {});
  const wrap = document.createElement('div');
  wrap.className = 'profile-overlay';
  wrap.innerHTML = `<form class="profile-card" novalidate>
    <h2>${first ? 'Let’s set up Cassie for you' : 'Your profile'}</h2>
    <p class="pf-sub">So she explains things at the right level. Saved only on this device.</p>
    <label class="pf-field"><span>Your name (nickname)</span><input name="name" maxlength="40" autocomplete="nickname" placeholder="e.g. Hazel"></label>
    <label class="pf-field"><span>Age</span><input name="age" type="number" inputmode="numeric" min="2" max="100" placeholder="e.g. 16"></label>
    <label class="pf-field"><span>Level</span><select name="grade"><option value="">Choose your level…</option>${GRADE_GROUPS.map(([g, , list]) => `<optgroup label="${g}">${list.map((x) => `<option>${x}</option>`).join('')}</optgroup>`).join('')}</select></label>
    <div class="pf-field"><span>Gender</span><div class="pf-seg pf-seg3"><button type="button" data-gender="female">Female</button><button type="button" data-gender="male">Male</button><button type="button" data-gender="none">Prefer not to say</button></div><input type="hidden" name="gender"></div>
    <button type="submit" class="pf-go">${first ? 'Start studying' : 'Save profile'}</button>
    <button type="button" class="pf-skip">${first ? 'Skip for now' : 'Not now'}</button>
  </form>`;
  document.body.appendChild(wrap);
  const f = wrap.querySelector('form');
  let gender = p.gender || '';
  f.name.value = p.name || ''; f.age.value = p.age || '';
  f.grade.value = p.role === 'pro' ? WORKING : (p.grade || '');
  const check = CassieErrors.form(f, {
    name: (v) => (!v.trim() ? 'need_name' : ''),
    age: (v) => (!String(v).trim() ? 'need_age' : !(Math.round(+v) >= 2 && Math.round(+v) <= 100) ? 'age_range' : ''),
    grade: (v) => (!v ? 'need_level' : ''),
    gender: (v) => (!v ? 'need_gender' : ''),
  });
  const sync = () => { f.gender.value = gender; f.querySelectorAll('[data-gender]').forEach((b) => { b.classList.toggle('on', b.dataset.gender === gender); b.setAttribute('aria-pressed', String(b.dataset.gender === gender)); }); };
  f.querySelectorAll('[data-gender]').forEach((b) => b.addEventListener('click', () => { gender = b.dataset.gender; sync(); f.gender.dispatchEvent(new Event('change')); }));
  sync();
  // (v349) a way out without filling it in: Not now, Escape or a tap outside the card. Nothing is saved, and
  // Cassie keeps explaining at a general level until a profile is set (Settings, Your profile)
  const leave = () => { wrap.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); leave(); } };
  document.addEventListener('keydown', onKey, true);
  f.querySelector('.pf-skip').addEventListener('click', leave);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) leave(); });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = f.name.value.trim(), age = Math.round(+f.age.value), grade = f.grade.value;
    if (!check.check()) return;
    leave();
    saveProfile({ name, age, grade, gender }, first, p);
  });
  // the name box gets the focus, unless you're already typing in another box (it took the
  // next letters: an age typed straight away landed in the name)
  setTimeout(() => { if (!f.contains(document.activeElement)) f.name.focus(); }, 50);
}
/* ---------- First run: Welcome, Intro, Sign in, then four questions ----------
   Minimal and centred, a step at a time. Where you are is kept (FR_KEY), so a reload carries on at
   the same step; the answers end up in the same profile the old form saved. */
const FR_KEY = 'cassie.firstRun';
const HELP_WITH = [['homework', 'Homework'], ['exams', 'Exams'], ['notes', 'Notes'], ['flashcards', 'Flashcards'], ['labs', 'Learn (simulations)']];
function frLoad() { try { return JSON.parse(localStorage.getItem(FR_KEY) || 'null'); } catch (e) { return null; } }
function frSave(s) { try { if (s) localStorage.setItem(FR_KEY, JSON.stringify(s)); else localStorage.removeItem(FR_KEY); } catch (e) { /* ignore */ } }
// the profile, saved exactly as the profile form saves it (and Cassie's colours follow it)
function saveProfile({ name, age, grade, gender, who }, first, prev = {}) {
  const role = grade === WORKING ? 'pro' : 'student';
  state.profile = { name, role, grade: role === 'student' ? grade : '', field: role === 'pro' ? (prev.field || '') : '', age, gender, at: prev.at || Date.now() };
  if (who === 'teach') state.profile.who = 'teach'; // (a teacher or parent, from the first questions)
  state.audience = role === 'pro' ? 'pro' : 'student';
  state.level = role === 'pro' ? 'auto' : levelForGrade(grade);
  // anonymous usage counts stay as they were (changeable in Settings); never for under-13s,
  // and topic words only ever from adults
  const an0 = state.analytics || { usage: true, topics: true };
  state.analytics = { usage: an0.usage !== false && age >= 13, topics: an0.topics !== false && age >= 18 };
  save();
  try { if (window.CassieMemory && name) window.CassieMemory.setProfile('name', name); } catch (e2) { /* ignore */ }
  syncAudience();
  applyAccent();
  dressCassie();
  if (first) { track('signup'); track('open'); set3D('celebratory'); setTimeout(() => set3D('neutral'), 2200); }
  try { mascotSay(first ? (name ? `Nice to meet you, ${name}!` : 'Nice to meet you!') : 'Profile saved ✓', 3000); } catch (e3) { /* ignore */ }
  renderProfileSummary();
  if (labsMod && labsMod.levelChanged) labsMod.levelChanged(); // (Learn's For you follows the new level at once)
}
// the screen everything sits on (one at a time); on a computer, a centred glass card
function frShell() {
  let el = document.querySelector('.fr');
  if (!el) {
    el = document.createElement('div');
    el.className = 'fr';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-label', 'Welcome to Cassie');
    document.body.appendChild(el);
    // the keyboard never covers the box or the button: the screen stays full size (nothing behind it
    // shows) and its content fits what's left above the keyboard (--fr-h), with room for the keyboard
    // below it (--fr-kb)
    const vv = window.visualViewport;
    const fit = () => {
      if (!el.isConnected || !vv) return;
      el.style.setProperty('--fr-h', vv.height + 'px');
      el.style.setProperty('--fr-kb', Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) + 'px');
    };
    if (vv) { vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit); fit(); }
  }
  return el;
}
function frClose() { const el = document.querySelector('.fr'); if (el) el.remove(); }
// While a full-screen first-run or sign-in page is open, the app behind it is locked: it can't scroll
// (iOS scrolls the page up to a field when the keyboard opens) and taps and screen readers skip it.
/* v241: the page itself never scrolls (html and body are overflow: hidden), but an iPhone can leave it scrolled after
   the keyboard closes or a field takes focus. Every fixed sheet then sits that far up: under the status bar at the
   top, with a gap at the bottom. So whenever the page is found scrolled and nobody is typing, it goes back to the top. */
(function keepPagePut() {
  const root = document.documentElement;
  const typing = () => { const a = document.activeElement; return !!a && a !== document.body && a.matches('input:not([type=button]):not([type=submit]):not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, [contenteditable="true"]'); };
  const put = () => { if (!typing() && (window.scrollY || root.scrollTop || document.body.scrollTop)) { window.scrollTo(0, 0); root.scrollTop = 0; document.body.scrollTop = 0; } };
  window.addEventListener('scroll', put, { passive: true });
  document.addEventListener('focusout', () => setTimeout(put, 250));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', () => setTimeout(put, 250));
  new MutationObserver(put).observe(document.body, { childList: true }); // (a sheet opening)
})();
(function lockBehindFullScreen() {
  const app = document.getElementById('app'), root = document.documentElement;
  const unscroll = () => { if (root.classList.contains('fr-open') && (window.scrollY || root.scrollTop)) window.scrollTo(0, 0); };
  const sync = () => {
    const on = !!document.querySelector('body > .fr, body > .auth-page');
    root.classList.toggle('fr-open', on);
    if (app) app.inert = on;
    unscroll();
  };
  new MutationObserver(sync).observe(document.body, { childList: true });
  window.addEventListener('scroll', unscroll, { passive: true });
  sync();
})();
const frMascot = (host, st = 'greeting') => { try { window.CassieBot.create(host, { state: st, glow: true, pokeable: true }); } catch (e) { /* the words still work */ } };
const reduceMotion = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
// Cassie in 3D on the Get started screen (cassie-3d.js, loaded while the welcome shows). The flat
// Cassie stays, still, for Reduce Motion, Lite mode or no WebGL, and until the 3D one is ready.
let fr3d = null;
const fr3dWanted = () => !reduceMotion() && !window.CASSIE_LITE;
const fr3dLoad = () => { if (!fr3d && fr3dWanted()) fr3d = import('./cassie-3d.js?v=366').catch(() => null); return fr3d; };
// (during the welcome: only downloaded, at low priority, so the welcome's timing stays the same;
// running three.js waits for the Get started screen)
const fr3dFetch = () => { if (!fr3dWanted()) return; ['cassie-3d.js?v=366', 'explore/three.module.min.js', 'explore/RoomEnvironment.js'].forEach((u) => { try { fetch(u, { priority: 'low' }).catch(() => {}); } catch (e) { /* ignore */ } }); };
// Which Cassie is decided before she's painted: the 3D one (her place stays empty until her first
// frame), or the flat one from the start (Reduce Motion, Lite mode, no WebGL, 3D failed here before).
// If the 3D one fails, the flat one shows in her place instead: never one then the other.
function frMascot3d(host) {
  const want3d = fr3dWanted() && !!window.WebGLRenderingContext && !(window.CassieBot && window.CassieBot.failed3d());
  let flat = null;
  try { flat = window.CassieBot.create(host, { state: 'happy', glow: true, pokeable: true, flat: true, waitFor3d: want3d }); } catch (e) { /* the words still work */ }
  if (flat && (window.CASSIE_LITE || reduceMotion())) flat.pause(); // (Lite mode or Reduce Motion: drawn once, no movement, not even a blink)
  host.dataset.mascot = want3d ? 'waiting' : '2d';
  if (!want3d) return;
  const noThreeD = () => { host.dataset.mascot = '2d'; if (flat) flat.reveal(true); };
  fr3dLoad().then((m) => {
    if (!host.isConnected) return;
    if (!m || !m.webglOK()) { noThreeD(); return; }
    let canvas = null;
    try { m.mount(host); canvas = host.querySelector('canvas.cassie-3d'); } catch (e) { noThreeD(); return; }
    // the flat stand-in goes once her first 3D frame is drawn (or comes back if 3D fails here)
    const watch = setInterval(() => {
      if (!host.isConnected) { clearInterval(watch); return; }
      if (canvas && canvas.dataset.frames !== '0') { clearInterval(watch); host.dataset.mascot = '3d'; if (flat) flat.destroy(); }
      else if (m.failed && m.failed()) { clearInterval(watch); if (canvas) canvas.remove(); noThreeD(); }
    }, 100);
  }, noThreeD);
}

// 1. Welcome: Cassie, her name and one line, while the app gets ready (first visit only)
function frWelcome(next) {
  const el = frShell();
  el.dataset.step = 'welcome';
  el.innerHTML = `<section class="fr-welcome" aria-live="polite">
    <div class="fr-bot" aria-hidden="true"></div>
    <h1 class="fr-name">Cassie</h1>
    <p class="fr-line">Your study buddy.</p>
    <span class="fr-load" role="progressbar" aria-label="Loading"><i></i><i></i><i></i></span>
  </section>`;
  frMascot(el.querySelector('.fr-bot'));
  fr3dFetch(); // (ready for the Get started screen)
  setTimeout(next, reduceMotion() ? 900 : 1600);
}
// 2. Intro: one illustrated card and a big Get started
function frIntro() {
  frSave({ step: 'intro' });
  const el = frShell();
  el.dataset.step = 'intro';
  el.innerHTML = `<section class="fr-intro">
    <div class="fr-art" aria-hidden="true">
      <svg class="fr-scene" viewBox="0 0 400 300" preserveAspectRatio="xMidYMax slice">
        <path d="M0 210 C70 160 140 170 210 196 C270 218 330 176 400 186 V300 H0Z" class="fr-hill1"/>
        <path d="M0 238 C90 206 170 236 240 230 C310 224 350 208 400 220 V300 H0Z" class="fr-hill2"/>
        <g class="fr-books"><rect x="64" y="236" width="92" height="16" rx="3"/><rect x="72" y="220" width="80" height="16" rx="3"/><rect x="60" y="204" width="88" height="16" rx="3"/></g>
        <path d="M282 250 l40 -40 l10 10 l-40 40 l-14 4z" class="fr-pencil"/>
      </svg>
      <div class="fr-bot" aria-hidden="true"></div>
    </div>
    <div class="fr-copy">
      <h1>Study smarter with Cassie</h1>
      <p>Ask anything, make flashcards, try labs and study with friends. Free.</p>
      <button type="button" class="fr-go fr-start">Get started</button>
    </div>
  </section>`;
  frMascot3d(el.querySelector('.fr-art .fr-bot'));
  el.querySelector('.fr-start').addEventListener('click', () => frOnboard(0)); // (the questions first, for everyone)
  setTimeout(() => { const b = el.querySelector('.fr-start'); if (b) b.focus({ preventScroll: true }); }, 50);
}
// after the first good answer of a student who went straight in: keep it, and fit Cassie to them (asked once)
function saveOffer(after) {
  if (!state.setupLater || state.setupAsked || !after || !after.isConnected) return;
  state.setupAsked = true; save();
  const canSave = accountsOn() && !authToken();
  const card = document.createElement('div');
  card.className = 'save-offer'; card.setAttribute('role', 'group'); card.setAttribute('aria-label', 'Save your progress');
  card.innerHTML = `<p class="save-offer-h">${canSave ? 'Keep this, and make Cassie fit you?' : 'Make Cassie fit you?'}</p>
    <p class="save-offer-p">${canSave ? 'Save your progress free on every device, and tell Cassie your name and what you’re studying so her answers match your level.' : 'Tell Cassie your name and what you’re studying so her answers match your level.'}</p>
    <div class="save-offer-acts">
      ${canSave ? '<button type="button" class="save-offer-go" data-so="save">Save my progress</button>' : '<button type="button" class="save-offer-go" data-so="about">Tell Cassie about me</button>'}
      ${canSave ? '<button type="button" class="save-offer-line" data-so="about">Just tell Cassie about me</button>' : ''}
      <button type="button" class="save-offer-line" data-so="no">Not now</button>
    </div>`;
  card.addEventListener('click', (e) => {
    const b = e.target.closest('[data-so]');
    if (!b) return;
    card.remove();
    if (b.dataset.so === 'save') openAuth({ first: true, mode: 'signup' });
    else if (b.dataset.so === 'about') frOnboard(0);
  });
  after.after(card);
}
// 5. Sign in (with Cassie's server) or Continue as a guest, once the questions are answered
function frSignIn() {
  if (state.profile && !state.setupLater) { if (!accountsOn() || authToken() || state.skippedAuth) { frSave(null); frClose(); frLand(); return; } } // (answered: in they go)
  else if (!accountsOn() || authToken() || state.skippedAuth) { frOnboard((frLoad() || {}).at || 0); return; } // (an older first run: sign in came first)
  frSave({ step: 'auth' });
  frClose();
  openAuth({ first: true, mode: 'signup' });
}
// 4. The questions, one a screen: your name, where you are in your learning, what brings you, how you
// like to learn. Every screen has Skip for now (it keeps what's answered and goes straight in).
// Where you are: [key, what the pill says, the level saved in the profile (GRADE_GROUPS)]
const FR_WHO = [['kinder', 'Nursery or Kindergarten', 'Kindergarten'], ['elem', 'Elementary', 'Elementary'], ['jhs', 'Junior High', 'Junior High'], ['shs', 'Senior High', 'Senior High'], ['college', 'College / University', 'College'],
  ['board', 'Reviewing for a board exam', 'Board exam reviewee'], ['teach', 'Teacher or parent', WORKING], ['work', 'Working / lifelong learner', WORKING]];
const FR_GOALS = [['exam', 'Getting ready for an exam', 'Reviewers, mock tests and a plan'], ['read', 'Readings and PDFs', 'Summaries and the key points'], ['homework', 'Homework and math', 'Step by step, worked through'], ['learn', 'Learning something new', 'Anything, explained simply'], ['labs', 'Labs and games', 'Visual, hands-on science']];
const FR_STYLES = [['brief', 'Quick bullet summaries'], ['deep', 'Deep step-by-step breakdowns'], ['voice', 'Voice and audio explanations']];
// an older profile's level, as one of the pills
function whoOfGrade(g) {
  if (!g) return '';
  if (g === WORKING) return 'work';
  if (/^(Nursery|Kindergarten)$/.test(g)) return 'kinder';
  const own = FR_WHO.find((x) => x[2] === g);
  if (own) return own[0];
  return { elementary: 'elem', middle: 'jhs', high: 'shs', college: 'college' }[levelForGrade(g)] || '';
}
function frOnboard(at = 0) {
  const prev = frLoad() || {};
  const a = { name: '', gender: '', who: '', age: '', goals: [], style: '', ...(prev.answers || {}) };
  if (!a.who && a.grade) a.who = whoOfGrade(a.grade); // (an onboarding left halfway in the older questions)
  if (!Array.isArray(a.goals)) a.goals = [];
  if (!a.name && state.account && state.account.name) a.name = state.account.name;
  const TOTAL = FR_TOTAL;
  at = Math.max(0, Math.min(TOTAL - 1, at | 0)); // (the older questions had five screens)
  const keep = () => frSave({ step: 'ob', at, answers: a });
  keep();
  const el = frShell();
  el.dataset.step = 'ob' + (at + 1);
  const pills = (list, attr, role) => list.map(([v, l]) => `<button type="button" class="fr-pick" ${role ? 'role="radio"' : 'aria-pressed="false"'} data-${attr}="${v}">${l}</button>`).join('');
  // (v262) a titled card with a tick circle, like the onboarding step in the reel — in Cassie's colours
  const cards = (list, attr, role) => list.map(([v, l, s]) => `<button type="button" class="fr-card" ${role ? 'role="radio" aria-checked="false"' : 'aria-pressed="false"'} data-${attr}="${v}"><span class="fr-card-t"><b>${l}</b>${s ? `<small>${s}</small>` : ''}</span><span class="fr-card-dot" aria-hidden="true"></span></button>`).join('');
  const Q = [
    { h: 'What should Cassie call you?', sub: 'I’ll use it so our chats feel personal.', body: `<input class="fr-big" name="name" maxlength="40" autocomplete="given-name" placeholder="Your first name" aria-label="Your first name">
        <button type="button" class="fr-skipall">Want to dive straight in? Skip setup</button>` },
    { h: 'Where are you in your learning?', body: `<div class="fr-picks" role="radiogroup" aria-label="Where you are in your learning">${pills(FR_WHO, 'who', true)}</div>
        <label class="fr-q2"><span>Your age (optional)</span><input class="fr-age" name="age" type="number" inputmode="numeric" min="2" max="100" placeholder="e.g. 16"></label>` },
    { h: 'What brings you to Cassie?', sub: 'Choose as many as you like.', body: `<div class="fr-cards">${cards(FR_GOALS, 'goal', false)}</div>` },
    { h: 'How do you like to learn?', sub: 'Optional. Pick one, or skip it.', body: `<div class="fr-cards" role="radiogroup" aria-label="How you like to learn">${cards(FR_STYLES, 'style', true)}</div>` },
  ][at];
  el.innerHTML = `<form class="fr-ob" novalidate>
    <div class="fr-top">
      <button type="button" class="fr-back"${at === 0 ? ' hidden' : ''}>‹ Back</button>
      <div class="fr-progress"><span class="fr-seg-bar" aria-hidden="true">${Array.from({ length: TOTAL }, (_, i) => `<i${i <= at ? ' class="on"' : ''}></i>`).join('')}</span><span class="fr-count">${at + 1} of ${TOTAL}</span></div>
      <button type="button" class="fr-skip">Skip for now</button>
    </div>
    <div class="fr-mid">
      ${at === 2 ? `<div class="fr-guide" aria-hidden="true"><svg class="fr-card-draw" viewBox="0 0 124 80"><rect class="frc-edge" x="4" y="4" width="116" height="72" rx="10" pathLength="100"/><path class="frc-line frc-l1" d="M20 28 H100" pathLength="100"/><path class="frc-line frc-l2" d="M20 42 H88" pathLength="100"/><path class="frc-line frc-l3" d="M20 56 H66" pathLength="100"/></svg></div>` : ''}
      <h1 class="fr-h">${Q.h}</h1>
      ${Q.sub ? `<p class="fr-sub">${Q.sub}</p>` : ''}
      ${Q.body}
      <p class="fr-err" role="alert" hidden></p>
    </div>
    <button type="submit" class="fr-go">${at === TOTAL - 1 ? 'See my setup' : 'Continue'}</button>
  </form>`;
  const f = el.querySelector('form'), err = el.querySelector('.fr-err');
  const say = (m) => { err.textContent = m; err.hidden = !m; };
  // fill in what's known, and keep each answer as it changes
  if (f.name) f.name.value = a.name;
  if (f.age) f.age.value = a.age;
  const mark = () => {
    f.querySelectorAll('[data-who]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.who === a.who)));
    f.querySelectorAll('[data-goal]').forEach((b) => b.setAttribute('aria-pressed', String(a.goals.includes(b.dataset.goal))));
    f.querySelectorAll('[data-style]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.style === a.style)));
  };
  mark();
  const typed = () => { if (f.name) a.name = f.name.value.trim(); if (f.age) a.age = f.age.value; };
  // (v231) the setup draws your first study card (v273: it no longer writes your name as you type; v244: with no
  // mascot beside them). Only decoration: it never blocks typing or Next; Reduce Motion or Lite: the finished drawing.
  const guide = el.querySelector('.fr-guide'), still = reduceMotion() || !!window.CASSIE_LITE;
  if (guide) {
    guide.dataset.anim = still ? 'still' : 'run';
    if (at === 2 && !still) guide.classList.add('fr-draw-go');
  }
  f.addEventListener('input', () => { typed(); say(''); keep(); });
  f.addEventListener('click', (e) => {
    const w = e.target.closest('[data-who]'), g = e.target.closest('[data-goal]'), s = e.target.closest('[data-style]');
    if (w) a.who = w.dataset.who;
    if (g) a.goals = a.goals.includes(g.dataset.goal) ? a.goals.filter((x) => x !== g.dataset.goal) : [...a.goals, g.dataset.goal];
    if (s) a.style = a.style === s.dataset.style ? '' : s.dataset.style; // (optional: a second tap clears it)
    if (w || g || s) { say(''); mark(); keep(); }
  });
  const go = (k) => { if (k >= TOTAL) frSummary(a); else { frSave({ step: 'ob', at: k, answers: a }); frOnboard(k); } };
  el.querySelector('.fr-back').addEventListener('click', () => go(Math.max(0, at - 1)));
  el.querySelector('.fr-skip').addEventListener('click', () => { typed(); frFinish(a); }); // (what's answered so far is kept)
  const all = el.querySelector('.fr-skipall'); // (the name is kept; the rest can wait, and Home is where they land)
  if (all) all.addEventListener('click', () => { typed(); frHome = true; frFinish(a); });
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    typed();
    if (at === 0 && !a.name) { say('Type your name, or tap Skip for now.'); f.name.focus(); return; }
    if (at === 1 && !a.who) { say('Tap the one that fits you, or tap Skip for now.'); f.querySelector('[data-who]').focus(); return; }
    if (at === 1 && a.age && !(Math.round(+a.age) >= 2 && Math.round(+a.age) <= 100)) { say('Type an age from 2 to 100, or leave it empty.'); f.age.focus(); return; }
    go(at + 1);
  });
  setTimeout(() => { const first = f.querySelector('.fr-big, .fr-pick'); if (first && !f.contains(document.activeElement)) first.focus({ preventScroll: true }); }, 60);
}
var FR_TOTAL = 4; // (var: the first questions can open before this line runs)
// (v262) "You're all set, [Name]!" — a calm summary card (ticks reveal one by one), then into Cassie.
// Only shown when the questions are finished (not on Skip). Everything is set via textContent, so a
// student's own name is never treated as markup.
function frSummary(a) {
  frSave({ step: 'ob', at: FR_TOTAL - 1, answers: a }); // (a reload returns to the last question)
  const el = frShell();
  el.dataset.step = 'summary';
  const who = FR_WHO.find((x) => x[0] === a.who);
  const goals = (a.goals || []).map((g) => { const x = FR_GOALS.find((y) => y[0] === g); return x ? x[1] : ''; }).filter(Boolean);
  const style = (FR_STYLES.find((x) => x[0] === a.style) || ['', ''])[1];
  const rows = [
    ['Getting to know you', [a.name, who ? who[1] : ''].filter(Boolean).join(' · ') || 'Your study buddy'],
    ['What you came for', goals.length ? goals.slice(0, 3).join(', ') : 'Everything study'],
    ['Made yours', style || 'Clear, friendly answers'],
    ['Ready', 'Cassie is tuned to you'],
  ];
  const tick = '<span class="fr-tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7" pathLength="1"/></svg></span>';
  el.innerHTML = `<section class="fr-summary" aria-live="polite">
    <h1 class="fr-h fr-set-title"></h1>
    <p class="fr-sub">Your study buddy is ready.</p>
    <ul class="fr-set">${rows.map(() => `<li>${tick}<span class="fr-set-t"><b></b><small></small></span></li>`).join('')}</ul>
    <button type="button" class="fr-go fr-set-go">Start studying</button>
  </section>`;
  el.querySelector('.fr-set-title').textContent = `You’re all set${a.name ? `, ${a.name}` : ''}!`;
  const lis = el.querySelectorAll('.fr-set li');
  rows.forEach(([t, s], i) => { lis[i].querySelector('b').textContent = t; lis[i].querySelector('small').textContent = s; });
  if (!reduceMotion() && !window.CASSIE_LITE) lis.forEach((li, i) => { li.style.setProperty('--d', `${i * 0.7 + 0.2}s`); li.classList.add('fr-set-rise'); }); // (v273: one row at a time, unhurried: it fades up, its tick draws, then the next; Start studying works all the while)
  el.querySelector('.fr-set-go').addEventListener('click', () => frFinish(a));
  setTimeout(() => { const b = el.querySelector('.fr-set-go'); if (b) b.focus({ preventScroll: true }); }, 60);
}
// done (or skipped): the answers go in the profile, and the student lands straight on the ask box
function frFinish(a) {
  const age = Math.round(+a.age) || 0, p0 = state.profile || {};
  const who = FR_WHO.find((x) => x[0] === a.who);
  saveProfile({ name: a.name || '', age: age >= 2 && age <= 100 ? age : 0, grade: who ? who[2] : (a.grade || ''), gender: a.gender || p0.gender || 'none', who: who ? who[0] : '' }, true, p0);
  state.setupLater = false;
  state.helpWith = Array.isArray(a.goals) ? a.goals : [];
  state.answerStyle = FR_STYLES.some((x) => x[0] === a.style) ? a.style : '';
  if (a.style === 'voice') state.voiceOut = true; // (answers are read aloud)
  save();
  frSave(null);
  frClose();
  syncAccount(true);
  if (typeof refreshHub === 'function') refreshHub(); // (Home puts what they came for first)
  if (accountsOn() && !authToken() && !state.skippedAuth) { frSignIn(); return; } // (then sign in, or Continue as a guest)
  frLand();
}
// the first run is over: show the plans once (skippable), then a plan from the Exam Rescue Plan page if one
// is ready, else the ask box
function frLand() {
  track('open');
  const after = () => { if (rescued && !rescued.full) { examReadySheet(rescued); return; } frToAsk(); };
  frPaywall(after);
}
/* (v266) After onboarding: the plans, once. Cassie stays free, so it's skippable ("Continue with Free").
   Monthly prices show first, with a Monthly / Semester switch like the website's (the semester is the
   Pasado Pass). Prices reuse the server's own (payPrices by payCur(): pesos in the Philippines, US dollars
   elsewhere), with the set prices as a fallback until the server sends them. The plan belongs to the
   account, not the device. Get goes through buyPlan (checkout when paying is on, the early list until then). */
let frPaywallShown = false;
let frPayBill = 'month'; // the switch: 'month' or 'sem' (the Pasado Pass)
const FR_PAY_PHP = { plus: { month: 149, sem: 599 }, pro: { month: 349, sem: 1399 } };
const FR_PAY_USD_STD = { plus: { month: 7.99, sem: 31.99 }, pro: { month: 12.99, sem: 51.99 } }; // (v298: Pro US$12.99, the same step up from Plus as in pesos; the server's and the website's prices match)
const FR_PAY_USD_LOW = { plus: { month: 2.99, sem: 11.99 }, pro: { month: 5.99, sem: 23.99 } }; // (v300: fair prices in lower-income countries, by the server's own country)
const FR_PAY_USD = new Proxy({}, { get: (o, k) => (serverTier === 'low' ? FR_PAY_USD_LOW : FR_PAY_USD_STD)[k] }); // (the right US$ table for where the student is)
function frPayTag(plan, bill) {
  const cur = payCur(), per = bill === 'sem' ? 'a semester' : 'a month';
  const live = payPrices && payPrices[cur] && payPrices[cur][plan] && payPrices[cur][plan][bill];
  if (live) return `${live.shown} ${per}`;
  if (cur === 'usd') return `US$${FR_PAY_USD[plan][bill].toFixed(2)} ${per}`;
  return `₱${FR_PAY_PHP[plan][bill].toLocaleString('en-PH')} ${per}`;
}
function frPaywall(done) {
  if (frPaywallShown || !accountsOn() || (typeof isSubscriber === 'function' && isSubscriber())) { done(); return; }
  frPaywallShown = true;
  frPayBill = 'month';
  const el = frShell();
  el.dataset.step = 'paywall';
  const cur = payCur();
  const showCur = payPrices && cur === 'usd' ? 'US dollars' : 'Philippine pesos'; // (the fallback prices are in pesos: say so)
  const PLUS = ['100 questions a day to your exam', 'Up to 5 exam plans, even from your notes', 'All the 3D, and save or print your notes'];
  const PRO = ['Every lesson of your exam course: LET, CPALE, NCLEX-RN, IELTS and more', 'Cassie’s smartest model, 150 questions a day', 'Everything in Plus'];
  // (v297) trial first: one main button, the free 14-day Plus trial; buying and Free stay right there
  const trial = canTrial();
  const planCard = (plan, name, lines) => `<div class="fr-plan fr-plan-up">
      <div class="fr-plan-top"><b>${name}${plan === 'plus' && frPayBill === 'sem' ? ' <span class="fr-pass">Pasado Pass</span>' : ''}</b><span class="fr-plan-price">${frPayTag(plan, frPayBill)}</span></div>
      <ul>${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
      <button type="button" class="fr-go fr-get${trial ? ' fr-get-2' : ''}" data-plan="${plan}">Get ${name}</button></div>`;
  const render = () => {
    el.querySelector('.fr-plans-dyn').innerHTML = planCard('plus', 'Plus', PLUS) + planCard('pro', 'Pro', PRO);
    el.querySelectorAll('.fr-bill button').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.bill === 's') === (frPayBill === 'sem'))));
    el.querySelectorAll('.fr-get').forEach((b) => b.addEventListener('click', () => { frSave(null); frClose(); buyPlan(b.dataset.plan, frPayBill); }));
  };
  el.innerHTML = `<section class="fr-pay" aria-live="polite">
    <h1 class="fr-h">${trial ? 'Try Plus free for 14 days' : 'Cassie is free. Go further when you want.'}</h1>
    <p class="fr-sub">${trial ? 'No card, nothing charged, and it ends by itself. Cassie stays free after.' : `Prices in ${showCur}, by where you are. One account, every device.`}</p>
    ${trial ? '<button type="button" class="fr-go fr-trial">Start my free trial</button>' : ''}
    <div class="fr-bill bill-seg" role="group" aria-label="How to pay"><button type="button" data-bill="m" aria-pressed="true">Monthly</button><button type="button" data-bill="s" aria-pressed="false">Semester<small>save 20%</small></button></div>
    <div class="fr-plans">
      <div class="fr-plan"><div class="fr-plan-top"><b>Free</b><span class="fr-plan-tag">You’re on it</span></div>
        <ul><li>Ask anything, labs, flashcards and reviewers</li><li>One exam plan at a time</li></ul></div>
      <div class="fr-plans-dyn"></div>
    </div>
    <button type="button" class="fr-skip-pay">Continue with Free</button>
    <p class="fr-pay-foot">${trial ? `Or buy a plan: prices in ${showCur}. ` : ''}One payment, and it never renews. 7 days to change your mind. Your plan belongs to your account, not this device.</p>
  </section>`;
  render();
  el.querySelector('.fr-bill').addEventListener('click', (e) => { const b = e.target.closest('[data-bill]'); if (!b) return; frPayBill = b.dataset.bill === 's' ? 'sem' : 'month'; render(); });
  el.querySelector('.fr-skip-pay').addEventListener('click', () => { frSave(null); frClose(); done(); });
  el.querySelector('.fr-trial')?.addEventListener('click', () => { frSave(null); frClose(); done(); startTrial(); });
  setTimeout(() => { const s = el.querySelector('.fr-trial') || el.querySelector('.fr-skip-pay'); if (s) s.focus({ preventScroll: true }); }, 60);
}
// straight to the ask box (a phone: the Chat tab; a computer: the chat page)
var frHome = false; // (Skip setup: land on Home, not the ask box)
function frToAsk() {
  if (frHome) { frHome = false; if (onPhoneHome()) window.CassieNative.go('home'); else if (document.body.classList.contains('desk-on')) deskGo('home'); return; }
  if (onPhoneHome()) { window.CassieNative.go('chat'); setTimeout(() => promptInput.focus(), 60); return; }
  if (document.body.classList.contains('desk-on')) deskGo('chat'); // (a computer opens on Home, which has no ask box)
  setTimeout(() => promptInput.focus(), 60); // (after the first-run screen has gone)
}
// Free gets one exam plan made from notes (the first one); Plus, every one
function notesFree() { return !state.freeNotesPlan; }
// right after the first run (signed in or as a guest): a quick tour?, asked once, ever; after: once it's over
function offerTour(after = null) { setTimeout(() => { if (window.CassieTour) window.CassieTour.offer(after); else if (after) after(); }, 700); }
// after the tour: your new exam plan, one tap away
function examReadySheet(e) {
  if (!examsNow().some((x) => x.id === e.id)) return;
  document.querySelector('.ex-ready-sheet')?.remove();
  const w = document.createElement('div');
  w.className = 'plus-sheet ex-ready-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'ex-ready-h');
  w.innerHTML = `<div class="plus-card">
    <h3 id="ex-ready-h">Your Exam Plan is ready</h3>
    <p class="plus-why"><b>Subject:</b> <span class="exr-subj"></span><br><b>Exam day:</b> <span class="exr-day"></span><br><b>Topics:</b> <span class="exr-tops"></span></p>
    <div class="plus-actions"><button type="button" class="plus-go exr-see">See my exam plan</button><button type="button" class="plus-ok">Not now</button></div></div>`;
  w.querySelector('.exr-subj').textContent = e.name;
  w.querySelector('.exr-day').textContent = dayName(e.date);
  w.querySelector('.exr-tops').textContent = (e.topics || '').trim() || planTopics(e).join(', ');
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (k) => { if (k.key === 'Escape') { k.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.querySelector('.plus-ok').addEventListener('click', close);
  w.addEventListener('click', (k) => { if (k.target === w) close(); });
  w.querySelector('.exr-see').addEventListener('click', () => { close(); showExamPlan(e.id); });
  document.body.appendChild(w);
  w.querySelector('.exr-see').focus({ preventScroll: true });
}
// the plan lives on Home: the Home tab on a phone, an empty new chat on a computer
function showExamPlan(id) {
  if (onPhoneHome()) window.CassieNative.go('home');
  else if (sideWide.matches) deskGo('plan');
  else if (state.messages.length) createNewChat();
  refreshHub();
  requestAnimationFrame(() => {
    const card = [...document.querySelectorAll('.ex-plan')].find((c) => c.dataset.id === id && c.offsetParent);
    if (!card) return;
    card.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    card.classList.add('ex-flash'); setTimeout(() => card.classList.remove('ex-flash'), 1600);
  });
}
// where the first run starts: a returning student never sees it; a reload carries on
function firstRun() {
  const saved = frLoad();
  if (saved && saved.step === 'ob') { frOnboard(saved.at || 0); return; }
  if (saved && saved.step === 'auth') { frSignIn(); return; }
  if (saved && saved.step === 'intro') { frIntro(); return; }
  frWelcome(() => frIntro());
}

/* ---------- Cassie accounts: sign in once, and your profile follows you ---------- */
// Only with Cassie's server (config.js). What syncs: profile, settings and saved quiz
// mistakes — never chats or API keys. Without an account everything stays on the device.
// (var/function, not const: save() can run before this part of the file has loaded)
function accountsOn() { return !!SERVER; }
var AUTH_KEY = 'cassie.auth';
function authToken() { try { return localStorage.getItem(AUTH_KEY) || ''; } catch (e) { return ''; } }
async function authCall(path, body, method = 'POST', { timeout = 20000, signal } = {}) {
  const token = authToken();
  let res;
  // a server that never answers is given up on (the student then sees why, with Try again)
  const ctl = new AbortController(), late = setTimeout(() => ctl.abort(), timeout);
  if (signal) signal.addEventListener('abort', () => ctl.abort(), { once: true });
  try {
    res = await fetch(SERVER + path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } catch (e) { const timedOut = ctl.signal.aborted; const x = friendlyError(CassieErrors.say(timedOut ? 'timeout' : 'network')); x.code = timedOut ? 'timeout' : 'network'; throw x; }
  finally { clearTimeout(late); }
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty */ }
  // (a broken server's own words, like "Internal error", are never shown: only Cassie's plain ones)
  if (!res.ok) { const e = friendlyError((data.code || res.status < 500) && data.error ? data.error : CassieErrors.say('unknown')); e.status = res.status; e.code = data.code || ''; throw e; }
  return data;
}
// Labs: which tries of each lab are ticked (lab ids and ticks only)
function labsProgress() { try { return JSON.parse(localStorage.getItem('cassie.labs') || '{}') || {}; } catch (e) { return {}; } }
function mergeLabs(theirs) {
  if (!theirs || typeof theirs !== 'object') return;
  const mine = labsProgress();
  Object.entries(theirs).forEach(([id, ticks]) => { if (!/^[\w-]{1,40}$/.test(id) || !Array.isArray(ticks)) return; const m = Array.isArray(mine[id]) ? mine[id] : []; mine[id] = ticks.slice(0, 20).map((t, i) => !!(t || m[i])).concat(m.slice(ticks.length)); });
  try { localStorage.setItem('cassie.labs', JSON.stringify(mine)); } catch (e) { /* ignore */ }
}
function accountData() {
  return { letCourse: state.letCourse || null, profile: state.profile || null, mistakes: state.mistakes || [], cards: (state.cards || []).slice(-500), exams: (state.exams || []).slice(-10), calItems: (state.calItems || []).slice(-600), progress: state.progress || {}, audience: state.audience, level: state.level, accent: state.accent, citationStyle: state.citationStyle, textSize: state.textSize, easyRead: state.easyRead, analytics: state.analytics, tour: state.tour || null, answerStyle: state.answerStyle || '', helpWith: state.helpWith || [], streak: window.CassieMemory ? window.CassieMemory.streakData() : null, labs: labsProgress(), subjects: (state.subjects || []).slice(0, 30) };
}
var syncTimer = null, lastSynced = '';
function syncAccount(now) {
  if (!accountsOn() || !authToken() || !state.profile) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const data = accountData();
    const js = JSON.stringify(data);
    if (js === lastSynced) return;
    authCall('/auth/save', { data }).then(() => { lastSynced = js; }).catch((e) => { if (e.status === 401) signedOutLocally(); });
  }, now ? 0 : 2500);
}
function applyAccountData(d) {
  if (!d) return;
  try { if (d.streak && window.CassieMemory) window.CassieMemory.mergeStreak(d.streak); } catch (e) { /* the rest still comes back */ }
  mergeLabs(d.labs);
  if (d.letCourse && d.letCourse.level) { // (the LET course: the newer setup, and every lesson done on either device)
    const mine = state.letCourse && state.letCourse.level ? state.letCourse : null;
    const base = !mine || (d.letCourse.at || 0) > (mine.at || 0) ? { ...d.letCourse } : { ...mine };
    base.done = { ...((mine && mine.done) || {}), ...(d.letCourse.done || {}) };
    state.letCourse = base;
  }
  ['profile', 'audience', 'level', 'accent', 'citationStyle', 'textSize', 'easyRead', 'analytics', 'tour', 'answerStyle', 'helpWith', 'subjects'].forEach((k) => { if (d[k] != null) state[k] = d[k]; });
  if (Array.isArray(d.cards)) { // flashcards from both devices (the newest review wins)
    const mine = new Map((state.cards || []).map((c) => [c.id, c]));
    d.cards.forEach((c) => { if (!c || !c.id || !c.f) return; const m = mine.get(c.id); if (!m || (c.seen || 0) > (m.seen || 0)) mine.set(c.id, c); });
    state.cards = [...mine.values()].slice(-2000);
  }
  if (Array.isArray(d.mistakes)) { // keep both devices' saved mistakes
    const have = new Set((state.mistakes || []).map((m) => (m.q || '').toLowerCase()));
    state.mistakes = [...(state.mistakes || []), ...d.mistakes.filter((m) => m && m.q && !have.has(m.q.toLowerCase()))].slice(0, 200);
  }
  if (Array.isArray(d.calItems)) { // the Calendar's own items from both devices (the newer edit, or delete, wins)
    const mine = new Map((state.calItems || []).map((x) => [x.id, x]));
    d.calItems.forEach((x) => { if (!x || !x.id || !/^\d{4}-\d{2}-\d{2}$/.test(x.day || '')) return; const m = mine.get(x.id); if (!m || (x.at || 0) > (m.at || 0)) mine.set(x.id, x); });
    state.calItems = [...mine.values()]; calTidy();
  }
  if (Array.isArray(d.exams)) { // exam plans from both devices (the plan with more ticks wins)
    const ticks = (e) => (e.days || []).reduce((n, x) => n + (x.tasks || []).filter((t) => t.done).length, 0);
    const mine = new Map((state.exams || []).map((e) => [e.id, e]));
    d.exams.forEach((e) => { if (!e || !e.id || !Array.isArray(e.days)) return; const m = mine.get(e.id); if (!m || ticks(e) > ticks(m)) mine.set(e.id, e); });
    state.exams = [...mine.values()].slice(-10);
  }
  if (d.progress && typeof d.progress === 'object') { // the week's counts: the bigger count of each day wins
    const p = state.progress && typeof state.progress === 'object' ? state.progress : (state.progress = {});
    Object.entries(d.progress).forEach(([day, c]) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !c) return; const m = p[day] || (p[day] = {}); Object.entries(c).forEach(([k, n]) => { if (Number.isFinite(+n)) m[k] = Math.max(m[k] || 0, +n); }); });
  }
  lastSynced = JSON.stringify(accountData());
  save();
  try { syncAudience(); applyTheme(); applyReading(); dressCassie(); renderProfileSummary(); } catch (e) { /* ignore */ }
  if (!state.messages.length) renderHistory();
}
function signedIn(token, account, plan) {
  try { localStorage.setItem(AUTH_KEY, token); } catch (e) { /* ignore */ }
  state.account = accountOf(account);
  if (plan) state.plan = plan;
  save();
  voiceAgain(); // (the studio voice is the account's now)
}
// what the app keeps about the account: who, and which ways in it has (Google, Apple)
function accountOf(a) {
  const providers = Array.isArray(a.providers) ? a.providers.filter((p) => p === 'google' || p === 'apple') : a.google ? ['google'] : [];
  return { email: a.email || '', name: a.name || '', providers, google: providers.includes('google') };
}
async function signOutNow() { try { await authCall('/auth/logout', {}); } catch (e2) { /* signed out anyway */ } signedOutLocally(); mascotSay('Signed out. Your stuff is still here on this device.', 3000); }
function signedOutLocally() {
  try { localStorage.removeItem(AUTH_KEY); } catch (e) { /* ignore */ }
  state.account = null; state.plan = null; save(); renderProfileSummary();
  voiceAgain(); // (a guest: no studio voice)
}

/* ---------- Plus / Pro extras ----------
   The server says which plan an account has (/auth/me and sign-in), and the app keeps it so it
   works offline too. Signing out forgets it.
   The AI limits are kept by the server; these extras (Real 3D in Labs, the Museum quiz,
   saving and printing notes and boards) are checked here. */
function planName() {
  const p = state.plan;
  return p && (p.plan === 'plus' || p.plan === 'pro') && (!p.until || p.until > Date.now()) ? p.plan : 'free';
}
const isSubscriber = () => planName() !== 'free';
// ask the account again (a plan given on the dashboard shows up without signing out and in)
let planAsked = 0;
function refreshPlan(force) {
  if (!accountsOn() || !authToken() || (!force && Date.now() - planAsked < 60e3)) return Promise.resolve();
  planAsked = Date.now();
  return authCall('/auth/me', null, 'GET').then((r) => { if (r && r.plan) { state.plan = r.plan; if (r.plan.trial) state.trialUsed = true; save(); renderAccountRow(); voiceAgain(); trialHeadsUp(); } })
    .catch((e) => { if (e.status === 401) signedOutLocally(); });
}
// Plans: Get it early opens the early list
document.querySelector('.set-plans')?.addEventListener('click', (e) => {
  const g = e.target.closest('[data-early]');
  if (!g) return;
  if (serverPay) buyPlan(g.dataset.early === 'pro' ? 'pro' : 'plus', document.querySelector('.set-plans').classList.contains('bill-sem') ? 'sem' : 'month');
  else plusSheet('', '', 'plans', 'Get the Pasado Pass first');
});
// Plans: prices a month first; Semester shows the one-payment prices
document.querySelector('.set-plans .bill-seg')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-bill]');
  if (!b) return;
  const sem = b.dataset.bill === 's';
  document.querySelector('.set-plans').classList.toggle('bill-sem', sem);
  b.parentElement.querySelectorAll('[data-bill]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
});
/* ---------- buying a pass (PayMongo) ----------
   Every plan is a pass: one payment for 30 days, the semester or 12 months, and it never renews.
   Buy: signed in first (the plan belongs to an account), then PayMongo's own checkout page (GCash,
   Maya or card; a US$ price is charged its peso price there), then back here, where the plan shows. */
var BUY_KEY = 'cassie.buy'; // (a purchase waiting for the student to sign in)
const BILL_LONG = { month: '30 days', sem: 'the semester', year: '12 months' };
function payCur() { if (serverCountry) return serverCountry === 'PH' ? 'php' : 'usd'; const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '', lang = (navigator.language || '').toLowerCase(); return tz === 'Asia/Manila' || /-ph$|^fil|^tl/.test(lang) ? 'php' : 'usd'; } // (v300: the server's country first)
const pesos = (n) => `₱${Number(n).toLocaleString('en-PH')}`;
function priceLine(plan, bill, cur = payCur()) {
  const p = payPrices && payPrices[cur] && payPrices[cur][plan] && payPrices[cur][plan][bill];
  if (!p) return '';
  return cur === 'usd' ? `${p.shown} for ${BILL_LONG[bill]} (charged as ${pesos(p.php)})` : `${p.shown} for ${BILL_LONG[bill]}`;
}
// the Plans page buttons say Get, once paying is on
function payLabels() {
  if (!serverPay) return;
  document.querySelectorAll('.set-plans [data-early]').forEach((b) => {
    const pro = b.dataset.early === 'pro';
    b.innerHTML = pro ? 'Get Pro' : '<span class="bill-m">Get Plus</span><span class="bill-s">Get the Pasado Pass</span>';
  });
}
/* (v297) the free Plus trial: 14 days, no card, once per account; it ends by itself and nothing is charged.
   A guest signs in first (the trial belongs to the account), then it starts. */
const TRIAL_DAYS = 14;
const onTrial = () => !!(state.plan && state.plan.trial && planName() === 'plus');
const trialDaysLeft = () => (onTrial() ? Math.max(0, Math.ceil((state.plan.until - Date.now()) / 864e5)) : 0);
const trialUsed = () => !!state.trialUsed;
const canTrial = () => !!(SERVER && serverTrial && accountsOn() && !isSubscriber() && !trialUsed()); // (serverTrial: an older server has no trial, so none is offered)
async function startTrial() {
  await configReady;
  if (!SERVER || !accountsOn()) { plusSheet('', '', 'plans', 'Get the Pasado Pass first'); return; }
  if (!authToken()) {
    try { sessionStorage.setItem(BUY_KEY, JSON.stringify({ trial: true })); } catch (e) { /* storage blocked */ }
    if (!state.profile) { frSave({ step: 'auth' }); frClose(); }
    openAuth({ first: !state.profile, mode: 'signup' });
    try { mascotSay('Make your free account first, so your trial has somewhere to live.', 4000); } catch (e) { /* the little helper is a bonus */ }
    return;
  }
  let r = null, j = {};
  try { r = await fetch(SERVER + '/trial/start', { method: 'POST', headers: chatHeaders(), body: '{}' }); j = await r.json().catch(() => ({})); } catch (e) { r = null; }
  if (r && r.ok && j.plan) {
    state.plan = j.plan; state.trialUsed = true; save(); renderAccountRow(); voiceAgain(); updateModelPill();
    track('feature', 'trial-start');
    trialNote('Your free Plus trial has started', `You have Plus for ${TRIAL_DAYS} days: 100 questions a day, up to 5 exam plans and all the 3D. It ends by itself, and nothing is ever charged.`, 'Start studying');
    return;
  }
  if (j.code === 'trial_used' || j.code === 'has_plan') { state.trialUsed = true; save(); if (j.plan) { state.plan = j.plan; save(); } }
  trialNote('The trial didn’t start', (j && j.error) || CassieErrors.say('network'), 'Okay');
}
// a plain note with one button (the payment sheet's look)
function trialNote(title, text, btn) { const s = paySheet(title, text); s.set(title, text, `<button type="button" class="plus-ok">${escapeHtml(btn)}</button>`); return s; }
// (v298) every price in the app in the student's own currency (payCur: pesos in the Philippines, US$
// elsewhere), from the server's own prices when it has sent them, else the set ones (the same as the website's)
function planAmount(plan, bill, cur = payCur()) {
  const live = payPrices && payPrices[cur] && payPrices[cur][plan] && payPrices[cur][plan][bill];
  if (live && live.shown) return live.shown;
  return cur === 'usd' ? `US$${FR_PAY_USD[plan][bill].toFixed(2)}` : `₱${FR_PAY_PHP[plan][bill].toLocaleString('en-PH')}`;
}
function planPerDay(plan, bill, cur = payCur()) {
  const n = (cur === 'usd' ? FR_PAY_USD : FR_PAY_PHP)[plan][bill] / (bill === 'sem' ? 152 : 30);
  return cur === 'usd' ? `US$${n.toFixed(2)}` : `₱${Math.max(1, Math.round(n))}`;
}
function paintPlanPrices() {
  const root = document.querySelector('.set-plans'); if (!root) return;
  const cur = payCur(), zero = cur === 'usd' ? 'US$0' : '₱0', per = { month: 'a month', sem: 'a semester' };
  root.querySelectorAll('[data-pp0]').forEach((x) => { x.textContent = zero; });
  root.querySelectorAll('[data-pp]').forEach((x) => { const [pl, bi] = x.dataset.pp.split(':'); x.textContent = `${planAmount(pl, bi, cur)} ${per[bi]}`; });
  root.querySelectorAll('[data-ppn]').forEach((x) => { const [pl, bi] = x.dataset.ppn.split(':'); x.textContent = planAmount(pl, bi, cur); });
  root.querySelectorAll('[data-ppday]').forEach((x) => { const [pl, bi] = x.dataset.ppday.split(':'); x.textContent = planPerDay(pl, bi, cur); });
  root.dataset.cur = cur;
}
// (v297) Plans in Settings: Start my free trial while it can start; on the trial, the days left
function paintTrial() {
  const box = document.querySelector('.set-trial'); if (!box) return;
  const can = canTrial(), on = onTrial();
  box.hidden = !can && !on;
  box.querySelector('.set-trial-go').hidden = !can;
  box.querySelector('.set-trial-h').textContent = on ? `You’re on the free Plus trial: ${trialDaysLeft()} ${trialDaysLeft() === 1 ? 'day' : 'days'} left` : `Try Plus free for ${TRIAL_DAYS} days`;
  box.querySelector('.set-trial-p').textContent = on ? 'It ends by itself, nothing is charged, and everything you made stays.' : 'No card, nothing charged, and it ends by itself. Once per account.';
}
document.querySelector('.set-trial-go')?.addEventListener('click', async () => { await startTrial(); paintTrial(); });
// (v297) two days before the trial ends, once: a plain heads-up, never a pressure screen
function trialHeadsUp() {
  if (!onTrial()) return;
  const left = trialDaysLeft();
  if (left > 2 || state.trialWarned === state.plan.until) return;
  state.trialWarned = state.plan.until; save();
  trialNote(left <= 1 ? 'Your Plus trial ends tomorrow' : `Your Plus trial ends in ${left} days`, 'After that you are back on Free, with everything you made kept. Nothing is charged. If you want Plus to stay, you can get it in Plans.', 'Okay');
}
async function buyPlan(plan = 'plus', bill = 'month', cur = payCur()) {
  await configReady;
  if (!SERVER || !serverPay) { plusSheet('', '', 'plans', 'Get the Pasado Pass first'); return; }
  if (!authToken()) {
    try { sessionStorage.setItem(BUY_KEY, JSON.stringify({ plan, bill, cur })); } catch (e) { /* storage blocked */ }
    if (!state.profile) { frSave({ step: 'auth' }); frClose(); }
    openAuth({ first: !state.profile, mode: 'signup' });
    try { mascotSay('Sign in first, so your plan has an account to belong to.', 4000); } catch (e) { /* the little helper is a bonus */ }
    return;
  }
  document.querySelector('.plus-sheet')?.remove();
  const note = paySheet('Opening the secure checkout…', 'PayMongo’s page opens next. Pay with GCash, Maya or a card.');
  let r = null, j = {};
  try { r = await fetch(SERVER + '/pay/checkout', { method: 'POST', headers: chatHeaders(), body: JSON.stringify({ plan, bill, cur }) }); j = await r.json().catch(() => ({})); } catch (e) { r = null; }
  if (r && r.ok && j.url) { location.href = j.url; return; }
  if (r && r.status === 401) { note.close(); signedOutLocally(); buyPlan(plan, bill, cur); return; } // (signed out on the server: sign in again, then buy)
  note.set('That didn’t work', CassieErrors.explain(r ? friendlyError(j.error || '') : new Error('network'), 'network'));
}
// a small sheet for buying news: set() changes it, close() takes it away
function paySheet(title, text) {
  document.querySelector('.pay-sheet')?.remove();
  const w = document.createElement('div');
  w.className = 'plus-sheet pay-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'pay-sheet-h');
  w.innerHTML = `<div class="plus-card"><h3 id="pay-sheet-h"></h3><p class="plus-why" role="status"></p><div class="plus-actions"></div></div>`;
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  w.addEventListener('click', (e) => { if (e.target === w || e.target.closest('.plus-ok')) close(); });
  const set = (t, x, actions = '<button type="button" class="plus-ok">Close</button>') => {
    w.querySelector('h3').textContent = t; w.querySelector('.plus-why').textContent = x;
    w.querySelector('.plus-actions').innerHTML = actions;
    (w.querySelector('.plus-actions button') || w).focus?.();
  };
  set(title, text, '');
  document.body.appendChild(w);
  return { set, close, el: w };
}
const planDate = (ms) => new Date(ms).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' });
// back from PayMongo: the plan arrives with PayMongo's message, usually within seconds
async function paidReturn(id) {
  await configReady;
  if (id === 'cancel') { paySheet('No payment was made', 'You can get Plus any time from Plans.').set('No payment was made', 'You can get Plus any time from Plans.'); return; }
  const sh = paySheet('Checking your payment…', 'PayMongo is confirming it. This takes a few seconds.');
  for (let i = 0; i < 12; i++) {
    let st = null;
    try { const r = await fetch(SERVER + '/pay/status?id=' + encodeURIComponent(id), { headers: chatHeaders() }); if (r.ok) st = await r.json(); } catch (e) { /* try again */ }
    if (st && st.status === 'paid') {
      await refreshPlan(true);
      const name = st.plan === 'pro' ? 'Pro' : 'Plus', paid = /^US\$/.test(st.shown || '') ? `${pesos(st.php)} (${st.shown})` : pesos(st.php);
      sh.set(`You have Cassie ${name} until ${planDate(st.until || (state.plan && state.plan.until) || Date.now())}`, `Paid ${paid}. It never renews by itself: Cassie reminds you before it ends. Thank you!`);
      renderAccountRow();
      return;
    }
    await sleep(2500);
  }
  sh.set('Your payment is still being confirmed', 'If you paid, your plan shows up here within a few minutes, and PayMongo emails you a receipt. Nothing after an hour? Email askcassie.study@gmail.com with your receipt.');
}
// a few days before a pass ends (a week for the semester, a month for a year): once a day, in the app
function planReminder() {
  const p = state.plan;
  if (!p || planName() === 'free' || !p.until) return;
  const left = p.until - Date.now(), days = Math.ceil(left / 864e5), warn = { month: 3, sem: 7, year: 30 }[p.bill] || 3;
  const today = phDay();
  if (left <= 0 || days > warn || state.planRemindedDay === today) return;
  // never on top of something the student is in the middle of: it comes back when that closes
  if (document.querySelector('.plus-sheet, .ex-sheet, .auth-page, .fr, .tour-card, .tour-offer')) { setTimeout(planReminder, 4000); return; }
  state.planRemindedDay = today; save();
  const name = p.plan === 'pro' ? 'Pro' : 'Plus', bill = p.bill || 'month';
  const sh = paySheet(`Your Cassie ${name} ends ${days <= 1 ? 'tomorrow' : `in ${days} days`}`, '');
  const more = serverPay && priceLine(p.plan, bill) ? `<button type="button" class="plus-go pay-again">Get ${BILL_LONG[bill]} more: ${escapeHtml(priceLine(p.plan, bill))}</button>` : '';
  sh.set(sh.el.querySelector('h3').textContent, `It ends on ${planDate(p.until)}. It never renews by itself, so nothing is charged.${more ? ' Want more time?' : ''}`, `${more}<button type="button" class="plus-ok">Not now</button>`);
  sh.el.querySelector('.pay-again')?.addEventListener('click', () => { sh.close(); buyPlan(p.plan, bill); });
}

// the Pasado Pass early list: signed in, the account's email is used; otherwise the one typed
const EARLY_KEY = 'cassie.early';
const earlyJoined = () => { try { return JSON.parse(localStorage.getItem(EARLY_KEY) || 'null'); } catch (e) { return null; } };
async function joinEarly(email, src) {
  if (!SERVER) throw friendlyError('The early list needs Cassie’s server. Try again on askcassie.study.');
  let res;
  try { res = await fetch(SERVER + '/early', { method: 'POST', headers: chatHeaders(), body: JSON.stringify({ email: email || undefined, plan: 'plus', src }) }); } catch (e) { throw friendlyError(CassieErrors.say('network')); }
  const r = await res.json().catch(() => ({}));
  if (!res.ok) { const e = friendlyError((r && r.error) || 'That didn’t work. Try again.'); e.status = res.status; throw e; }
  try { localStorage.setItem(EARLY_KEY, JSON.stringify({ email: r.email, at: Date.now() })); } catch (e) { /* ignore */ }
  track('feature', 'early-' + src);
  return r.email;
}
/* The bell remembers the last plan feature a student tried (v246): "You're accessing a Pro feature. Get the plan?"
   in the Home bell (and the computer's), with a dot, for 7 days or until they have the plan. One tap reopens this sheet. */
const PLAN_ASK_KEY = 'cassie.planAsk', PLAN_ASK_DAYS = 7;
function planAsk() {
  let a = null;
  try { a = JSON.parse(localStorage.getItem(PLAN_ASK_KEY) || 'null'); } catch (e) { a = null; }
  if (!a || !a.at || Date.now() - a.at > PLAN_ASK_DAYS * 864e5) return null;
  if (a.plan === 'pro' ? planName() === 'pro' : isSubscriber()) return null; // (they have it now)
  return a;
}
function planAskClear() { try { localStorage.removeItem(PLAN_ASK_KEY); } catch (e) { /* storage blocked */ } planAskDots(); }
function planAskLines(a) { const p = a.plan === 'pro' ? 'Pro' : 'Plus'; return [`You’re accessing a ${p} feature`, `${a.what ? a.what + ' comes with ' + p + '. ' : ''}Get the plan?`]; }
// the bells' dots and names follow: cards due or a plan reminder
function planAskDots() {
  const a = planAsk(), due = window.CassieCards ? window.CassieCards.dueCount() : 0;
  const label = `Reminders${due ? `: ${due} ${due === 1 ? 'card' : 'cards'} due` : ''}${a ? `${due ? ',' : ':'} a plan reminder` : ''}`;
  document.querySelectorAll('.hub-bell').forEach((b) => {
    let d = b.querySelector('.hub-dot');
    if ((due || a) && !d) { d = document.createElement('i'); d.className = 'hub-dot'; d.setAttribute('aria-hidden', 'true'); b.appendChild(d); }
    if (!(due || a) && d) d.remove();
    b.setAttribute('aria-label', label);
  });
  const td = document.querySelector('#top-bell .top-dot');
  if (td) { td.hidden = !(due || a); document.getElementById('top-bell').setAttribute('aria-label', label); }
  document.querySelectorAll('.hub-remind').forEach((box) => { // (an open list gets the row at once)
    const row = box.querySelector('[data-hub="plan"]');
    if (!a) { if (row) row.remove(); return; }
    if (row) return;
    box.querySelector('.hub-h')?.insertAdjacentElement('afterend', planAskRow(a));
  });
}
function planAskRow(a) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'hub-chat hub-plan'; b.dataset.hub = 'plan';
  b.innerHTML = `<i>${PLAN_ICON}</i><span><b></b><small></small></span>${HUB_ICON.go}`;
  const [t, x] = planAskLines(a); b.querySelector('b').textContent = t; b.querySelector('small').textContent = x;
  return b;
}
const PLAN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5M12 14.5v2.5"/></svg>';
function plusSheet(what, why, src = 'plus', title, plan = 'plus') { // (plan: 'pro' asks for Pro, v235)
  const isPro = plan === 'pro';
  track('feature', 'plus-ask');
  try { localStorage.setItem(PLAN_ASK_KEY, JSON.stringify({ what: String(what || '').slice(0, 60), why: String(why || '').slice(0, 200), title: title || '', plan: isPro ? 'pro' : 'plus', src, at: Date.now() })); } catch (e) { /* storage blocked */ }
  setTimeout(planAskDots, 0);
  document.querySelector('.plus-sheet')?.remove();
  const signedOut = accountsOn() && !authToken();
  const w = document.createElement('div');
  w.className = 'plus-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-modal', 'true'); w.setAttribute('aria-labelledby', 'plus-sheet-h');
  w.innerHTML = `<div class="plus-card">
    <span class="plus-kicker">${isPro ? 'Pro' : 'Plus'}</span>
    <h3 id="plus-sheet-h">${escapeHtml(title || `${what} comes with Plus`)}</h3>
    ${why ? `<p class="plus-why">${escapeHtml(why)}</p>` : ''}
    <ul class="plus-list">${isPro ? `
      <li>Every lesson of your exam course: LET, CPALE, Civil Service, NCLEX-RN, IELTS, JLPT and more</li>
      <li>Cassie’s smartest model for the hard questions</li>
      <li>150 questions and 20 Gemini pictures a day</li>
      <li>Everything in Plus</li>` : `
      <li>100 questions a day until your exam</li>
      <li>Your exams planned day by day, up to 5 at once, even from your notes</li>
      <li>All the 3D any time, and save or print your notes and boards</li>`}
    </ul>
    <p class="plus-foot">${serverPay ? `One payment, and it never renews: 7 days to change your mind.${payPrices ? ` <button type="button" class="plus-buy plus-buy-sem plus-linkish" data-bill="sem">${isPro ? 'Or Pro for the semester' : 'Or the Pasado Pass for the semester'}: ${escapeHtml(priceLine(isPro ? 'pro' : 'plus', 'sem'))}</button>` : ''}` : isPro ? 'Coming soon: Pro, from ₱349 a month or ₱1,399 for the semester. One payment that never renews, with 7 days to change your mind.' : 'Coming soon: the Pasado Pass, one payment of ₱599 for your whole semester. It never renews, and you have 7 days to change your mind. Everything else in Cassie stays free.'}</p>
    <form class="plus-early" novalidate hidden>
      <label for="plus-early-mail">Your email, so Cassie can tell you the day it opens</label>
      <input id="plus-early-mail" type="email" autocomplete="email" inputmode="email" placeholder="juan@gmail.com" required>
      <p class="plus-err" role="alert" hidden></p>
    </form>
    <div class="plus-actions">
      ${serverPay && payPrices ? (isPro ? `<button type="button" class="plus-go plus-buy" data-bill="month">Get Pro: ${escapeHtml(priceLine('pro', 'month'))}</button>` : `<button type="button" class="plus-go plus-buy" data-bill="month">Get Plus: ${escapeHtml(priceLine('plus', 'month'))}</button>`)
        : earlyJoined() ? `<p class="plus-done">You’re on the early list. Cassie will email ${escapeHtml(earlyJoined().email || 'you')} the day it opens.</p>` : `<button type="button" class="plus-go plus-join">${isPro ? 'Get Pro early' : 'Get the Pasado Pass early'}</button>`}
      <button type="button" class="plus-ok">Not now</button>
    </div></div>`;
  const close = () => { w.remove(); document.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  // signed in: the plan may have just been given — check, and say so
  if (!signedOut && authToken()) refreshPlan(true).then(() => { if ((isPro ? planName() === 'pro' : isSubscriber()) && w.isConnected) { w.querySelector('h3').textContent = `You have ${planName() === 'pro' ? 'Pro' : 'Plus'}`; w.querySelector('.plus-list').remove(); w.querySelector('.plus-why')?.remove(); w.querySelector('.plus-foot').textContent = 'Your plan just came through. Tap it again to open it.'; w.querySelectorAll('.plus-join, .plus-done').forEach((x) => x.remove()); planAskClear(); w.querySelector('.plus-ok').textContent = 'Close'; } });
  const form = w.querySelector('.plus-early'), mail = form.querySelector('input'), err = form.querySelector('.plus-err');
  const join = async () => {
    const btn = w.querySelector('.plus-join');
    if (!btn) return;
    const typed = !form.hidden;
    if (typed && !mail.value.trim()) { err.textContent = 'Type your email first.'; err.hidden = false; mail.focus(); return; }
    const joinDone = busyButton(btn, 'Joining the early list…'); err.hidden = true;
    try {
      const email = await joinEarly(typed ? mail.value.trim() : '', src);
      form.remove();
      const done = document.createElement('p'); done.className = 'plus-done'; done.setAttribute('role', 'status');
      done.textContent = `You’re on the early list. Cassie will email ${email} the day it opens.`;
      btn.replaceWith(done);
      w.querySelector('.plus-ok').textContent = 'Close';
      w.querySelector('.plus-ok').focus();
    } catch (e2) {
      joinDone();
      // no account email to use: ask for one
      if (!typed) { form.hidden = false; btn.textContent = 'Keep my spot'; mail.focus(); if (e2.status !== 400) { err.textContent = CassieErrors.explain(e2, 'unknown'); err.hidden = false; } return; }
      err.textContent = CassieErrors.explain(e2, 'unknown'); err.hidden = false; mail.focus();
    }
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); join(); });
  w.addEventListener('click', (e) => {
    if (e.target === w || e.target.closest('.plus-ok')) close();
    else if (e.target.closest('.plus-buy')) { close(); buyPlan(plan, e.target.closest('.plus-buy').dataset.bill); }
    else if (e.target.closest('.plus-join')) {
      // signed in: one tap, with the account's email; otherwise the email field first
      if (!authToken() && form.hidden) { form.hidden = false; e.target.closest('.plus-join').textContent = 'Keep my spot'; mail.focus(); return; }
      join();
    }
  });
  document.body.appendChild(w);
  (w.querySelector('.plus-join') || w.querySelector('.plus-ok')).focus();
}
// free tries of an extra, a week (from Monday, Philippine time): Real 3D twice a week in each lab ("3d:atom")
const FREE_TRIES = { '3d': 2 };
function freeWeek() {
  const d = new Date(Date.now() + 8 * 3600e3);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
  return d.toISOString().slice(0, 10);
}
function freeLeft(kind) {
  const week = freeWeek(), u = state.freeUses || {};
  return Math.max(0, (FREE_TRIES[kind.split(':')[0]] || 0) - (u.week === week ? u[kind] || 0 : 0));
}
function freeTake(kind) {
  if (freeLeft(kind) <= 0) return false;
  const week = freeWeek();
  const u = state.freeUses && state.freeUses.week === week ? state.freeUses : { week };
  u[kind] = (u[kind] || 0) + 1; state.freeUses = u; save();
  track('feature', 'free-' + kind);
  return true;
}
const PREMIUM = { has: isSubscriber, ask: plusSheet, take: freeTake, left: freeLeft };
// Explore 3D: may this one open? true (Plus, or already open this time), a note (a free view used), or false
const X3D_NAMES = { body: 'The 3D human body', animal: 'The 3D animal cell', plant: 'The 3D plant cell' };
function free3d(k, seen) {
  if (isSubscriber() || seen.has(k)) return true;
  if (!freeTake('3d:' + k)) { plusSheet(X3D_NAMES[k] || 'This 3D view', 'You’ve used its 2 free views this week. They come back on Monday.'); return false; }
  seen.add(k);
  const n = freeLeft('3d:' + k);
  return n === 0 ? 'Your last free view of this one this week · Plus has 3D always' : `${n} more free ${n === 1 ? 'view' : 'views'} of this one this week · Plus has 3D always`;
}
// After any sign-in: bring the account's profile here, or ask the profile questions once.
function afterSignIn(res) {
  signedIn(res.token, res.account, res.plan);
  let waiting = null;
  try { waiting = JSON.parse(sessionStorage.getItem(BUY_KEY) || 'null'); sessionStorage.removeItem(BUY_KEY); } catch (e) { /* storage blocked */ }
  if (waiting && waiting.trial) setTimeout(() => startTrial(), 300); // (signed in to start the free trial: start it)
  else if (waiting) setTimeout(() => buyPlan(waiting.plan, waiting.bill, waiting.cur), 300); // (signed in to buy: on to the checkout)
  if (res.account.data && res.account.data.profile) {
    const firstHere = !!frLoad(); // (signing in was this device's first run)
    frSave(null); // (the account already knows them: no questions)
    applyAccountData(res.account.data);
    state.setupLater = false; save();
    if (firstHere) { frClose(); offerTour(); }
    track('open');
    try { mascotSay(`Welcome back, ${state.profile.name}!`, 3000); } catch (e) { /* ignore */ }
  } else {
    if (state.profile && !state.setupLater) { // this device already has a profile → save it to the account
      syncAccount(true);
      if (frLoad()) { frSave(null); frClose(); frLand(); } // (the first run's questions were answered just before)
    } else frOnboard(0); // the four questions (also after going straight in: the profile is still blank)
  }
  renderProfileSummary();
}

// Which sign-in buttons to show: the server says which providers have a client ID set (asked once a visit)
var providersAsk = null;
function authProviders() {
  if (!accountsOn()) return Promise.resolve({});
  if (!providersAsk) providersAsk = authCall('/auth/providers', null, 'GET').catch(() => { providersAsk = null; return {}; });
  return providersAsk;
}
const PROVIDER_NAME = { google: 'Google', apple: 'Apple' };
/* Sign in with Google or Apple: the whole page goes to them and comes back here. Never a popup:
   this site keeps other windows apart (so the voice can use several cores), so a popup can't hand
   its answer back, which left students on a blank white window. Google comes straight back to this
   page (#id_token=…); Apple has to post to Cassie's server first, which sends the answer on here
   (#cassie-auth=…). Within 15 seconds the student is signed in, sees "Signing you in…", or sees
   what went wrong with a Try again button. */
var SIGNIN_KEY = 'cassie.signin';
const SIGNIN_CALL_LIMIT = 10000, SIGNIN_LIMIT = 15000; // (Cassie's server gets 10s; nothing stays up past 15s)
function b64url(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64url(s) { return decodeURIComponent(escape(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')))); }
// the sign-in this device started (kept in both stores: an installed app may drop one of them)
function pendingSignin() {
  // (v284) the newest of the two: a write to sessionStorage just before leaving for Google can be lost, so it may
  // still hold the try before this one
  let best = null;
  for (const store of [sessionStorage, localStorage]) {
    try { const p = JSON.parse(store.getItem(SIGNIN_KEY) || 'null'); if (p && p.n && Date.now() - p.at < 10 * 60e3 && (!best || p.at > best.at)) best = p; } catch (e) { /* none */ }
  }
  return best;
}
function setPendingSignin(p) {
  for (const store of [sessionStorage, localStorage]) { try { if (p) store.setItem(SIGNIN_KEY, JSON.stringify(p)); else store.removeItem(SIGNIN_KEY); } catch (e) { /* none */ } }
}
// where Google sends the student back: this page, without anything after it (register it in Google Cloud)
function googleReturnURL() { const u = new URL('app.html', document.baseURI); u.search = ''; u.hash = ''; return u.href; }
function signinStart(provider, cfg) {
  const n = b64url(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
  setPendingSignin({ p: provider, n, at: Date.now() });
  if (provider === 'google') {
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: cfg.clientId, redirect_uri: googleReturnURL(), response_type: 'id_token', scope: 'openid email profile', nonce: n, state: b64url(JSON.stringify({ n })), prompt: 'select_account' }));
  } else {
    const st = b64url(JSON.stringify({ o: location.origin, p: location.pathname, n }));
    location.assign('https://appleid.apple.com/auth/authorize?' + new URLSearchParams({ client_id: cfg.clientId, redirect_uri: cfg.redirectURI, response_type: 'code id_token', scope: 'name email', response_mode: 'form_post', state: st, nonce: n }));
  }
}
// back from Google or Apple: read the answer, take it out of the address, and use it only if this
// device asked for it. Back with no answer (the back button, the window closed) says it was cancelled.
function signinReturned() {
  const h = location.hash.slice(1), q = new URLSearchParams(h), p = pendingSignin();
  let out = null;
  if (/^cassie-auth=/.test(h)) {
    let msg = null;
    try { msg = JSON.parse(decodeURIComponent(h.slice(12))); } catch (e) { /* not ours */ }
    if (msg && msg.type === 'cassie-auth' && msg.provider === 'apple') out = { provider: 'apple', nonce: msg.nonce, msg };
  } else if (q.has('state') && (q.has('id_token') || q.has('error'))) {
    let st = {};
    try { st = JSON.parse(unb64url(q.get('state'))); } catch (e) { /* not ours */ }
    out = { provider: 'google', nonce: st.n, idToken: q.get('id_token'), error: q.get('error') };
  }
  if (!out) {
    if (!p) return null;
    setPendingSignin(null);
    return { provider: p.p, code: p.p + '_cancelled' };
  }
  history.replaceState(null, '', location.pathname + location.search);
  setPendingSignin(null);
  if (out.error) return { provider: 'google', code: out.error === 'access_denied' ? 'google_cancelled' : 'google_failed' };
  if (!p || p.p !== out.provider || !out.nonce || out.nonce !== p.n) return { provider: out.provider, code: 'signin_mismatch' };
  return out;
}

// (v270) Cassie's mark (the cursor with eyes), drawn wherever the sign-in page needs it
const CASSIE_MARK = '<path d="M108 90 L395 259 L275 281 L342 399 L287 422 L225 300 L108 382 Z" fill="currentColor" stroke="currentColor" stroke-width="56" stroke-linejoin="round"/><g fill="var(--logo-eyes, var(--bg, #fff))"><rect x="168" y="196" width="22" height="70" rx="11"/><rect x="236" y="214" width="22" height="70" rx="11"/></g>';
const authStill = () => document.documentElement.classList.contains('lite') || !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
// (v270) the sign-in header: a desk at night (a lamp, books, an open notebook, a pencil, a window with the moon).
// Cassie's cursor drifts down a dotted path and lands on the notebook; the lamp switches on, the books settle,
// the pencil rolls up and the moon glows (v271). (v274) The lamp has a pull chain that sways, and the desk is at
// work: the pencil writes three lines in the notebook and goes back, over and over, and the top book lifts now and
// then, until the notebook is closed. Still: everything is already in place.
function authArt(still, wait) {
  const TRAIL = 'M150 26 C 190 10, 236 40, 226 92 S 270 150, 282 170';
  // (no star in the top left corner: the Cassie name sits there on a phone, and a star under its letters made them hard to read)
  const stars = [[176, 36], [100, 62], [150, 18], [204, 52], [228, 22], [126, 82], [62, 96]].map(([x, y], i) => `<circle class="aa-star" cx="${x}" cy="${y}" r="${i % 3 ? 1.4 : 2}" style="--i:${i}"/>`).join(''); /* (none behind the Cassie name on a phone: the first sat on its "e") */
  const mark = `<g class="aa-curgo"><g class="aa-curin"><g transform="scale(.06) translate(-108 -90)">${CASSIE_MARK}</g></g></g>`;
  const cur = still ? `<g class="aa-cur" transform="translate(282 170)">${mark}</g>`
    : `<g class="aa-cur" transform="translate(150 26)">${mark}<animateMotion dur="3s" begin="${wait}s" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".42 0 .2 1" path="M0 0 C 40 -16, 86 14, 76 66 S 120 124, 132 144"/></g>`;
  return `<svg class="auth-artsvg${still ? ' is-still' : ''}" viewBox="0 0 400 240" preserveAspectRatio="xMidYMax slice" role="group" aria-label="Cassie’s desk" style="--wait:${wait}s">
    <defs><linearGradient id="aa-sky" x1="0" y1="0" x2="0" y2="1"><stop class="aa-sky1" offset="0"/><stop class="aa-sky2" offset="1"/></linearGradient>
      <radialGradient id="aa-glow" cx=".5" cy="0" r="1"><stop class="aa-glow1" offset="0"/><stop class="aa-glow2" offset="1"/></radialGradient></defs>
    <rect width="400" height="240" fill="url(#aa-sky)"/>${stars}
    <rect class="aa-win" x="250" y="28" width="104" height="112" rx="14"/><g class="aa-tap aa-orb" data-t="orb"><circle class="aa-moonglow" cx="322" cy="62" r="22"/><circle class="aa-moon" cx="322" cy="62" r="14"/><circle class="aa-winsky aa-bite" cx="330" cy="56" r="12"/></g>
    <path class="aa-frame" d="M302 28 V140 M250 84 H354"/>
    <path class="aa-cone aa-on" transform="translate(8 0)" d="M84 104 L24 198 H176 Z" fill="url(#aa-glow)"/>
    <rect class="aa-desk" x="0" y="196" width="400" height="44"/><path class="aa-edge" d="M0 196.5 H400"/>
    <g class="aa-lampbtn" role="button" tabindex="0" aria-pressed="true" aria-label="Lamp: switch between night and day" data-t="lamp" transform="translate(8 0)"><rect class="aa-hit" x="40" y="84" width="72" height="118" rx="12"/>
      <path class="aa-lamp" d="M58 196 L48 146 L84 104"/><ellipse class="aa-lampbase" cx="58" cy="196" rx="22" ry="5"/><path class="aa-shade" d="M70 92 L102 106 L94 122 L64 108 Z"/><circle class="aa-bulb aa-on" cx="86" cy="116" r="4"/><circle class="aa-knob" cx="48" cy="146" r="4.5"/>
      <g class="aa-chain"><g class="aa-chainin"><path class="aa-chainline" d="M98 114 V144"/><circle class="aa-bead" cx="98" cy="148" r="3.6"/></g></g></g>
    <g class="aa-tap aa-books" data-t="books"><g class="aa-book" style="--n:0"><rect class="aa-b1" x="112" y="176" width="68" height="20" rx="3"/><path class="aa-band" d="M124 176 V196 M168 176 V196"/></g>
    <g class="aa-book" style="--n:1"><rect class="aa-b2" x="118" y="158" width="58" height="18" rx="3"/><path class="aa-band" d="M130 158 V176"/></g>
    <g class="aa-book" style="--n:2"><rect class="aa-b3" x="114" y="142" width="64" height="16" rx="3"/><path class="aa-band" d="M164 142 V158"/></g></g>
    <ellipse class="aa-shadow" cx="258" cy="199" rx="70" ry="5"/>
    <g class="aa-tap aa-book2" data-t="notebook"><path class="aa-page" d="M196 198 L258 192 L258 160 L202 166 Z"/><path class="aa-line" d="M208 176 L250 172 M208 184 L244 180"/>
      <g class="aa-flip"><path class="aa-page aa-page2" d="M258 192 L320 198 L314 166 L258 160 Z"/><path class="aa-line" d="M266 172 L302 175"/>
        <path class="aa-ink aa-ink1" d="M266 178 L296 180.5" pathLength="1"/><path class="aa-ink aa-ink2" d="M266 184 L292 186" pathLength="1"/><path class="aa-ink aa-ink3" d="M266 190 L286 191.5" pathLength="1"/></g><path class="aa-spine" d="M258 160 V192"/></g>
    <g class="aa-penmove"><g class="aa-tap" data-t="pencil" transform="translate(336 186) rotate(-24)"><g class="aa-ptap"><g class="aa-roll"><rect class="aa-pencil" x="-26" y="-4" width="46" height="8" rx="1.5"/><path class="aa-tip" d="M20 -4 L30 0 L20 4 Z"/><rect class="aa-eraser" x="-32" y="-4" width="7" height="8" rx="2"/></g></g></g></g>
    <path class="aa-trail" d="${TRAIL}"/>${cur}</svg>`;
}
// (v273) the header is alive. The lamp is a switch (v274: by its pull chain): on is night (as drawn), off is day (a warm sky, the sun in the
// window, no stars, no lamp light); it opens by the device's clock (day from 6:00 to 17:59) and remembers the choice
// for the visit. A tap on the books, the notebook, the pencil or the sun or moon gives each one short move, and
// Cassie's cursor glides over to it. Reduce Motion or Lite mode: the lamp still switches, at once; nothing else moves.
const AUTH_SPOT = { books: [-136, -26], notebook: [-40, 6], pencil: [44, 12], orb: [36, -104] }; // (from where the cursor lands; v274: never the lamp)
function authArtWire(page, still) {
  const svg = page.querySelector('.auth-artsvg'), lamp = svg && svg.querySelector('.aa-lampbtn'); if (!lamp) return;
  let day = null;
  try { const k = sessionStorage.getItem('cassie.authSky'); if (k === 'day' || k === 'night') day = k === 'day'; } catch (e) { /* by the clock, then */ }
  if (day === null) { const h = new Date().getHours(); day = h >= 6 && h < 18; }
  const paint = () => { page.classList.toggle('is-day', day); lamp.setAttribute('aria-pressed', String(!day)); };
  paint();
  const glide = (t) => { const g = svg.querySelector('.aa-curgo'), to = AUTH_SPOT[t]; if (g && to && !still) g.style.transform = `translate(${to[0]}px, ${to[1]}px)`; };
  const flip = () => { day = !day; try { sessionStorage.setItem('cassie.authSky', day ? 'day' : 'night'); } catch (e) { /* this page only */ } svg.style.setProperty('--wait', '0s'); paint(); if (!still) { const c = svg.querySelector('.aa-chainin'); c.classList.remove('aa-pull'); void c.getBoundingClientRect(); c.classList.add('aa-pull'); } }; // (a pull on the chain; switched back on, the lamp flickers at once)
  svg.addEventListener('click', (e) => {
    const t = e.target.closest('[data-t]'); if (!t) return;
    if (t === lamp) { flip(); return; }
    if (still) return;
    if (t.dataset.t === 'notebook') { svg.classList.toggle('is-shut'); glide('notebook'); return; } // (closed: the pencil stops and rolls back, the books rest; open: back to work)
    t.classList.remove('aa-go'); void t.getBoundingClientRect(); t.classList.add('aa-go'); // (one short move, again on each tap)
    glide(t.dataset.t);
  });
  lamp.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
}
// (v270) the sign-in wait: a small card over the blurred page, Cassie's cursor going round a ring of dots
function authOrbit() {
  const dots = Array.from({ length: 12 }, (_, i) => { const a = (i * 30 - 90) * Math.PI / 180; return `<circle class="ab-dot" cx="${(28 * Math.cos(a)).toFixed(1)}" cy="${(28 * Math.sin(a)).toFixed(1)}" r="2.6" style="--i:${i}"/>`; }).join('');
  return `<svg class="ab-orbit" viewBox="-40 -40 80 80" aria-hidden="true">${dots}<g class="ab-cur"><g transform="translate(0 -28) rotate(123) scale(.045) translate(-250 -250)">${CASSIE_MARK}</g></g></svg>`;
}
// (v270) the brand intro, once a visit on the sign-in page: the cursor underlines "Cassie", then "Your study buddy".
// Never under Reduce Motion or Lite mode, never on the way back from Google or Apple; a tap ends it.
function authIntro(page) {
  let seen = false;
  try { seen = sessionStorage.getItem('cassie.authIntro') === '1'; sessionStorage.setItem('cassie.authIntro', '1'); } catch (e) { /* every time, then */ }
  if (seen) return 0;
  const el = document.createElement('div');
  el.className = 'auth-intro'; el.setAttribute('aria-hidden', 'true');
  el.innerHTML = `<div class="ai-in"><span class="ai-word"><b>Cassie</b><svg class="ai-line" viewBox="0 0 200 16" preserveAspectRatio="none"><path d="M4 9 C 60 3, 130 14, 196 6" pathLength="1"/></svg><svg class="ai-cur" viewBox="40 40 420 420">${CASSIE_MARK}</svg></span><p>Your study buddy</p></div>`;
  page.prepend(el);
  let t = 0;
  const end = () => { clearTimeout(t); el.remove(); };
  t = setTimeout(end, 1200);
  el.addEventListener('pointerdown', end);
  page.addEventListener('keydown', end, { once: true });
  return 1.05;
}

function openAuth({ first = false, mode = 'signin', returned = null } = {}) {
  document.querySelector('.auth-page')?.remove();
  const page = document.createElement('div');
  page.className = 'auth-page';
  const still = authStill();
  const wait = still || returned ? 0 : authIntro(page);
  page.insertAdjacentHTML('beforeend', `
    <div class="auth-brand"><svg viewBox="40 40 420 420" aria-hidden="true">${CASSIE_MARK}</svg>Cassie</div>
    <div class="auth-right">
      <div class="auth-art">${authArt(still, wait + 0.3)}</div>
      <div class="auth-copy" aria-hidden="true">
        <p class="auth-kicker">Your study buddy</p>
        <h2>Learn anything.<br>On every device.</h2>
        <p>Sign in once: your grade, level and the quiz questions you missed follow you from your phone to your laptop.</p>
      </div>
    </div>
    <div class="auth-left">
      <form class="auth-form" novalidate>
        <h1 class="auth-title"></h1>
        <p class="auth-sub"></p>
        <label class="auth-field"><span>Email</span><span class="auth-in"><svg class="auth-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M4 7l8 6 8-6"/></svg><input name="email" type="email" autocomplete="email" inputmode="email" required></span></label>
        <label class="auth-field"><span>Password</span><span class="auth-pw auth-in"><svg class="auth-ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.5"/><path d="M8 10V7.5a4 4 0 0 1 8 0V10"/></svg><input name="password" type="password" minlength="8" required><button type="button" class="auth-eye" aria-label="Show password"><svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg></button></span></label>
        <!-- (v292) email and password, the two that sign you in, together; then the one about you -->
        <label class="auth-field auth-age"><span>Your age</span><input name="age" type="number" inputmode="numeric" min="2" max="100" placeholder="e.g. 16"></label>
        <!-- (v302) a bot trap: hidden from people and screen readers, so only a script fills it in (the server then refuses) -->
        <div class="auth-hp" hidden aria-hidden="true"><label>Website <input name="website" type="text" tabindex="-1" autocomplete="off"></label></div>
        <p class="auth-err" role="alert" hidden></p>
        <button type="button" class="auth-retry" hidden>Try again</button>
        <button type="submit" class="auth-go"></button>
        <div class="auth-or" hidden><span>Or continue with</span></div>
        <div class="auth-providers">
          <button type="button" class="auth-google" aria-label="Continue with Google" hidden><svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg><span>Google</span></button>
          <button type="button" class="auth-apple" aria-label="Sign in with Apple" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg><span>Apple</span></button>
        </div>
        <p class="auth-switch"></p>
        <p class="auth-forgot" hidden></p>
        <button type="button" class="auth-skip">Continue as a guest</button>
        <p class="auth-legal"><b>Your data is private.</b> Cassie saves it only to sync it back to you. She never sells it, and never trains AI on it. Delete your account and it’s gone. Cassie is for learners of every age; young children, ask a parent or teacher to help you sign up. <a href="terms.html" target="_blank" rel="noopener">Terms</a> · <a href="privacy.html" target="_blank" rel="noopener">Privacy</a></p>
      </form>
    </div>
    <div class="auth-busy" role="status" hidden><div class="ab-card">${authOrbit()}<b>Signing you in</b><span class="auth-busy-sub">Getting your notes ready</span></div></div>`);
  document.body.appendChild(page);
  authArtWire(page, still);
  const f = page.querySelector('form');
  const err = f.querySelector('.auth-err');
  const go = f.querySelector('.auth-go');
  const retryBtn = f.querySelector('.auth-retry');
  let retry = null;
  const showErr = (m, again) => { err.textContent = m; err.hidden = !m; retry = m && again ? again : null; retryBtn.hidden = !retry; };
  retryBtn.addEventListener('click', () => { const r = retry; showErr(''); if (r) r(); });
  // "Signing you in": the form stays, blurred, behind a small card; a watchdog makes sure it never stays up for long
  let busyTimer = 0, busyStop = null, busyAgain = null;
  const busy = (on, words, again) => {
    if (on) busyAgain = again || busyAgain;
    f.classList.toggle('busy', !!on); f.inert = !!on; // (the form stays, blurred behind the card)
    page.querySelector('.auth-busy').hidden = !on;
    if (on) { const w = words || 'Signing you in'; page.querySelector('.auth-busy b').textContent = w; page.querySelector('.auth-busy-sub').textContent = /^Opening /.test(w) ? 'One moment' : 'Getting your notes ready'; }
    clearTimeout(busyTimer);
    if (on) busyTimer = setTimeout(() => { if (busyStop) busyStop(); busy(false); showErr(CassieErrors.say('timeout'), busyAgain || (() => location.reload())); }, SIGNIN_LIMIT);
  };
  const signup = () => mode === 'signup';
  const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const check = CassieErrors.form(f, {
    email: (v) => (!v.trim() ? 'need_email' : !EMAIL_OK.test(v.trim()) ? 'email_bad' : ''),
    age: (v) => (!signup() ? '' : !String(v).trim() ? 'need_age' : !(Math.round(+v) >= 2 && Math.round(+v) <= 100) ? 'age_range' : ''),
    password: (v) => (!v ? (signup() ? 'need_new_password' : 'need_password') : signup() && v.length < 8 ? ['password_short', { n: 8 - v.length }] : ''),
  });
  // where the server's answer belongs: under a field, or above the button
  const FIELD_OF = { email_taken: 'email', email_bad: 'email', email_disposable: 'email', no_account: 'email', wrong_password: 'password', password_short: 'password', password_long: 'password', age_range: 'age', link_wrong_password: 'password' };
  // the providers the server reports (a button shows only for those), and a link waiting for its password
  const prov = { google: null, apple: null };
  let linking = null;
  const showProviders = () => {
    const g = !!prov.google && !linking, a = !!prov.apple && !linking;
    page.querySelector('.auth-google').hidden = !g;
    page.querySelector('.auth-apple').hidden = !a;
    page.querySelector('.auth-or').hidden = !(g || a);
  };
  const setMode = (m) => {
    mode = m;
    linking = null;
    f.email.readOnly = false;
    showProviders();
    f.querySelector('.auth-title').textContent = m === 'signup' ? 'Make your account' : 'Welcome back';
    f.querySelector('.auth-sub').textContent = m === 'signup' ? 'Free. Keeps your profile and progress on every device.' : 'Your notes and streak are waiting';
    go.textContent = m === 'signup' ? 'Create account' : 'Sign in';
    f.querySelector('.auth-age').hidden = m !== 'signup';
    f.password.autocomplete = m === 'signup' ? 'new-password' : 'current-password';
    f.password.placeholder = m === 'signup' ? 'At least 8 characters' : '';
    f.querySelector('.auth-switch').innerHTML = m === 'signup'
      ? 'Already have an account? <button type="button" data-to="signin">Sign in</button>'
      : 'Don’t have an account? <button type="button" data-to="signup">Sign up</button> · <button type="button" data-to="forgot">Forgot password?</button>';
    f.querySelector('.auth-forgot').hidden = true;
    showErr('');
    check.clear();
  };
  f.querySelector('.auth-switch').addEventListener('click', (e) => {
    const to = e.target.closest('[data-to]')?.dataset.to;
    if (!to) return;
    if (to === 'forget') { linkWith({ forget: true }); return; }
    if (to === 'forgot') {
      const fp = f.querySelector('.auth-forgot');
      const ways = [prov.google && '“Continue with Google”', prov.apple && '“Sign in with Apple”'].filter(Boolean);
      fp.textContent = ways.length
        ? `If your account’s email is also your ${prov.google && prov.apple ? 'Google or Apple' : prov.google ? 'Google' : 'Apple'} email, tap ${ways.join(' or ')} to get back in. When Cassie asks for the old password, tap “I don’t know this password”.`
        : 'Password resets aren’t available yet. Tap “Report a problem” in Settings with your email and we’ll help, or create a new account.';
      fp.hidden = false; return;
    }
    setMode(to);
  });
  f.querySelector('.auth-eye').addEventListener('click', () => { f.password.type = f.password.type === 'password' ? 'text' : 'password'; });
  f.addEventListener('input', () => { if (!retry) showErr(''); });
  const close = () => { clearTimeout(busyTimer); page.remove(); };
  const done = (res) => { close(); afterSignIn(res); };
  // An answer from Google or Apple: signed in, or (the first time on an email account with a
  // password) ask for that password once, so nobody else's Google or Apple can take the account.
  const startAgain = (provider) => async () => {
    if (navigator.onLine === false) { showErr(CassieErrors.say('offline'), startAgain(provider)); return; }
    busy(true, 'Opening ' + PROVIDER_NAME[provider] + '…', startAgain(provider));
    const p = await authProviders();
    if (!p[provider]) { busy(false); showErr(CassieErrors.say('network'), startAgain(provider)); return; }
    signinStart(provider, p[provider]);
  };
  const providerResult = (provider, res, extra) => {
    busy(false);
    if (res.code) { showErr(CassieErrors.STRINGS[res.code] ? CassieErrors.say(res.code) : CassieErrors.say(provider + '_failed'), startAgain(provider)); return; }
    if (!res.needsPassword) { done(res); return; }
    const P = PROVIDER_NAME[provider];
    setMode('signin');
    linking = { provider, ...extra };
    showProviders();
    f.email.value = res.email || ''; f.email.readOnly = true;
    f.password.value = '';
    f.querySelector('.auth-title').textContent = `Link ${P} to your Cassie account`;
    f.querySelector('.auth-sub').textContent = `There’s already a Cassie account for ${res.email || 'this email'}. Type its password once to link ${P}. After that, you can sign in with ${P} or your password.`;
    go.textContent = 'Link and sign in';
    f.querySelector('.auth-switch').innerHTML = '<button type="button" data-to="forget">I don’t know this password</button> · <button type="button" data-to="signin">Back</button>';
    const fp = f.querySelector('.auth-forgot');
    fp.textContent = `Don’t know it? Tap “I don’t know this password”. Cassie removes the old password and signs out other devices, then signs you in with ${P}.`;
    fp.hidden = false;
    setTimeout(() => f.password.focus(), 30);
  };
  const providerCall = async (provider, body) => {
    busy(true, 'Signing you in', startAgain(provider));
    const stop = new AbortController();
    busyStop = () => stop.abort();
    try { providerResult(provider, await authCall('/auth/' + provider, body, 'POST', { timeout: SIGNIN_CALL_LIMIT, signal: stop.signal }), { credential: body.credential, nonce: body.nonce, name: body.name }); }
    catch (e) { busy(false); showErr(CassieErrors.explain(e, provider + '_failed'), startAgain(provider)); }
    finally { busyStop = null; }
  };
  const linkWith = async (how) => {
    const l = linking;
    if (!l) return;
    showErr('');
    const goDone = busyButton(go, 'Signing in…');
    try { done(await authCall('/auth/' + l.provider, { credential: l.credential, nonce: l.nonce, name: l.name, ...how }, 'POST', { timeout: SIGNIN_CALL_LIMIT })); }
    catch (e) {
      goDone();
      if (FIELD_OF[e.code] === 'password' && !how.forget) check.show('password', e.code);
      else showErr(CassieErrors.explain(e, l.provider + '_failed'), () => linkWith(how));
    }
  };
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = f.email.value.trim(), password = f.password.value, age = Math.round(+f.age.value);
    showErr('');
    if (!check.check()) return;
    if (linking) { linkWith({ password }); return; }
    const goDone = busyButton(go, signup() ? 'Making your account…' : 'Signing in…');
    busy(true, signup() ? 'Making your account' : 'Signing you in', () => f.requestSubmit()); // (v270: the same card as Google and Apple)
    try {
      const res = await authCall(signup() ? '/auth/signup' : '/auth/login', signup() ? { email, password, age, ...(f.website.value ? { website: f.website.value } : {}) } : { email, password });
      if (signup() && first) frSave({ step: 'ob', at: 0, answers: { ...((frLoad() || {}).answers || {}), age: String(age) } }); // (the questions won't ask the age again)
      done(res);
    }
    catch (e2) {
      busy(false); goDone();
      const field = FIELD_OF[e2.code];
      if (field) check.show(field, e2.code, { n: Math.max(1, 8 - password.length) });
      else showErr(CassieErrors.explain(e2));
    }
  });
  if (state.profile && state.profile.age && !f.age.value) f.age.value = state.profile.age; // (the age from the first questions)
  f.querySelector('.auth-skip').addEventListener('click', () => {
    close();
    state.skippedAuth = true; save();
    if (!state.profile) frOnboard((frLoad() || {}).at || 0);
    else if (first && frLoad()) { frSave(null); frLand(); } // (the questions are answered: a guest goes straight in)
  });
  if (!first) page.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  const tapProvider = (provider) => {
    if (!prov[provider]) return;
    if (navigator.onLine === false) { showErr(CassieErrors.say('offline'), startAgain(provider)); return; }
    busy(true, 'Opening ' + PROVIDER_NAME[provider] + '…', startAgain(provider));
    signinStart(provider, prov[provider]);
  };
  page.querySelector('.auth-apple').addEventListener('click', () => tapProvider('apple'));
  page.querySelector('.auth-google').addEventListener('click', () => tapProvider('google'));
  // back here from Google with the page kept as it was (the back button): it was cancelled
  page.addEventListener('signin-back', (e) => { busy(false); showErr(CassieErrors.say(e.detail.code), startAgain(e.detail.provider)); });
  authProviders().then((p) => {
    if (!page.isConnected) return;
    prov.google = p.google && p.google.clientId ? p.google : null;
    prov.apple = p.apple && p.apple.clientId && p.apple.redirectURI ? p.apple : null;
    showProviders();
  });
  setMode(mode);
  // back from Google or Apple: sign in (Google's answer is checked by Cassie's server first), or say why not
  if (returned) {
    if (returned.code) providerResult(returned.provider, { code: returned.code });
    else if (returned.provider === 'google') providerCall('google', { credential: returned.idToken, nonce: returned.nonce });
    else providerResult('apple', returned.msg, { credential: returned.msg.credential, nonce: returned.msg.nonce, name: returned.msg.name });
  }
  setTimeout(() => f.email.focus(), 60);
}

function renderAccountRow() {
  const row = document.getElementById('account-row');
  if (!row) return;
  row.hidden = !accountsOn();
  const a = state.account && authToken() ? state.account : null;
  row.innerHTML = a
    ? `<p class="field-hint">Signed in as <b>${escapeHtml(a.email || a.name || 'you')}</b>${(a.providers || (a.google ? ['google'] : [])).length ? ` (${(a.providers || ['google']).map((p) => PROVIDER_NAME[p]).join(' and ')})` : ''}. Your profile and saved mistakes sync to your account. Plan: <b>${{ plus: 'Plus', pro: 'Pro' }[planName()] || 'Free'}</b>.</p>
`
    : `<p class="field-hint">Sign in to keep your profile and progress on every device.</p>
       <button type="button" class="new-chat-btn" data-act="signin">Sign in or create an account</button>`;
  // (v291) Sign out, then Delete account on its own in red, at the very end of You, the Account page and All settings
  document.querySelectorAll('#settings-panel .set-leave').forEach((x) => x.classList.toggle('is-off', !(a && accountsOn())));
}
settingsPanel.addEventListener('click', async (e) => {
  const b = e.target.closest('#account-row [data-act], .set-leave [data-act]');
  const act = b && b.dataset.act;
  if (!act) return;
  if (act === 'signin') { settingsPanel.hidden = true; openAuth({ mode: 'signin' }); return; }
  if (act === 'signout') { await signOutNow(); return; }
  if (act === 'delete') {
    if (!(await askSure({ title: 'Delete your Cassie account?', text: 'It leaves the server for good. What’s on this device stays.', yes: 'Delete account', no: 'Keep account' }))) return;
    try { await authCall('/auth/delete', {}); signedOutLocally(); mascotSay('Account deleted.', 2500); } catch (e2) { alert(CassieErrors.explain(e2)); }
  }
});

function renderProfileSummary() {
  { const card = document.querySelector('#settings-panel .settings-card'); if (card && card.dataset.page === 'profile') setTimeout(fillYou, 0); }
  const el = document.getElementById('profile-summary'); const p = state.profile;
  if (el) el.textContent = p ? [p.name, p.role === 'pro' ? (p.field || 'Working') : p.grade, p.age ? `age ${p.age}` : '', { female: 'Female', male: 'Male' }[p.gender] || ''].filter(Boolean).join(' · ') : 'No profile yet.';
  const u = document.getElementById('share-usage-toggle'), t = document.getElementById('share-topics-toggle'), row = document.getElementById('share-topics-row');
  const an = state.analytics || { usage: true, topics: true };
  if (u) u.checked = an.usage !== false;
  if (t) t.checked = an.topics !== false && !(p && p.age < 18);
  if (row) row.hidden = !!(p && p.age < 18);
  renderAccountRow();
}
document.getElementById('edit-profile-btn')?.addEventListener('click', () => { settingsPanel.hidden = true; openProfile(false); });
['share-usage-toggle', 'share-topics-toggle'].forEach((id) => document.getElementById(id)?.addEventListener('change', () => {
  state.analytics = { usage: document.getElementById('share-usage-toggle').checked, topics: document.getElementById('share-topics-toggle').checked };
  save();
}));

/* ---------- feedback: "Report a problem" in Settings ---------- */
async function sendFeedback(kind, feature, text = '') {
  if (!SERVER) return false;
  try {
    const r = await fetch(SERVER + '/f', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ uid: installId(), kind, feature, text, ctx: trackCtx() }) });
    return r.ok;
  } catch (e) { return false; }
}
function openReport() {
  const wrap = document.createElement('div');
  wrap.className = 'profile-overlay';
  wrap.innerHTML = `<form class="profile-card" novalidate>
    <h2>Report a problem</h2>
    <p class="pf-sub">What happened? What did you expect? Please don’t include personal info like your full name, phone number, or passwords.</p>
    <label class="pf-field"><span>What went wrong</span><textarea name="text" rows="5" maxlength="1200" placeholder="e.g. The graph didn't show when I asked for y = x^2"></textarea></label>
    <p class="pf-err" role="alert" hidden></p>
    <div class="pf-row"><button type="button" class="new-chat-btn pf-cancel">Don’t send</button><button type="submit" class="pf-go">Send report</button></div>
  </form>`;
  document.body.appendChild(wrap);
  const f = wrap.querySelector('form');
  const close = () => wrap.remove();
  wrap.querySelector('.pf-cancel').addEventListener('click', close);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  f.text.focus();
  if (window.CassieMic) window.CassieMic.attach(f.text);
  const check = CassieErrors.form(f, { text: (v) => (v.trim().length < 5 ? 'need_report' : '') });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = f.text.value.trim();
    const err = f.querySelector('.pf-err');
    err.hidden = true;
    if (!check.check()) return;
    const send = f.querySelector('.pf-go');
    const sendDone = busyButton(send, 'Sending…');
    const ok = await sendFeedback('report', 'report', text);
    if (!ok) { err.textContent = CassieErrors.say(navigator.onLine === false ? 'offline' : 'report_failed'); err.hidden = false; sendDone(); return; }
    f.innerHTML = '<h2>Report sent</h2><p class="pf-sub">Thank you. It helps make Cassie better.</p><button type="button" class="pf-go">Close report</button>';
    f.querySelector('.pf-go').addEventListener('click', close);
  });
}
document.getElementById('report-btn')?.addEventListener('click', () => { settingsPanel.hidden = true; openReport(); });
if (!SERVER) { const rb = document.getElementById('report-row'); if (rb) rb.hidden = true; }

document.getElementById('theme-select')?.addEventListener('change', (e) => { track('feature', 'theme'); setTheme(e.target.value); });
const liteSelect = document.getElementById('lite-select');
function renderLiteHint() {
  const h = document.getElementById('lite-hint');
  if (h) h.textContent = window.CASSIE_LITE ? 'Lite mode is on right now.' : 'Lite mode is off right now.';
}
if (liteSelect) {
  liteSelect.value = state.lite || 'auto';
  renderLiteHint();
  liteSelect.addEventListener('change', () => {
    state.lite = liteSelect.value; save();
    const want = state.lite === 'on' || (state.lite === 'auto' && slowDevice());
    if (want !== window.CASSIE_LITE) {
      const h = document.getElementById('lite-hint');
      if (h) h.textContent = 'Reloading to apply…';
      setTimeout(() => location.reload(), 600);
    }
  });
}

/* ---------- Flashcards (cards.js): spaced-repetition study, on the device ---------- */
if (window.CassieCards) {
  window.CassieCards.init({
    state: () => state,
    save,
    ask: (prompt) => askCassie([{ role: 'user', content: prompt }]),
    speak: (text) => window.CassieVoice.speak(cleanForSpeech(text), { gender: voiceGender() }),
    // Listen to a whole deck: one decision for all of it (Jessica reads every card, or none and says so once)
    session: (all) => { const s = window.CassieVoice.session({ gender: voiceGender() }); s.plan(cleanForSpeech(all)); return { speak: (t) => s.speak(cleanForSpeech(t)), end: () => s.end() }; },
    track,
    onChange: () => { if (!state.messages.length) renderHistory(); }, // the home screen shows what's due
    onGrade: (before, after) => { if (after > before) progressAdd({ cardsUp: 1 }); try { if (window.CassieMemory && window.CassieMemory.award) window.CassieMemory.award('card'); } catch (e) { /* */ } }, // (the weekly card; a reviewed card earns Sparks)
  });
}

/* ---------- Read & highlight: a file opened inside Cassie (phones and tablets) ----------
   Phone browsers don't run extensions, so students read their PDF / Word / PowerPoint here,
   page by page, and highlight any part of it: the same Ask Cassie button as in the chat shows. */
const readerEl = document.getElementById('reader');
function openReader(doc) {
  if (!readerEl || !doc || !doc.text) return;
  document.getElementById('reader-name').textContent = doc.name;
  const body = document.getElementById('reader-body');
  body.innerHTML = '';
  // the text comes with [Page N] / [Slide N] markers; each becomes a labelled page
  const parts = String(doc.text).split(/\[(Page|Slide) (\d+)\]\n?/);
  const addPage = (label, text) => {
    if (!text.trim()) return;
    const sec = document.createElement('section'); sec.className = 'reader-page';
    if (label) { const h = document.createElement('div'); h.className = 'reader-label'; h.textContent = label; sec.appendChild(h); }
    text.trim().split(/\n{2,}|\n(?=[A-Z0-9•\-–(])/).forEach((para) => { const p = document.createElement('p'); p.textContent = para.replace(/\s*\n\s*/g, ' ').trim(); if (p.textContent) sec.appendChild(p); });
    body.appendChild(sec);
  };
  addPage('', parts[0] || '');
  for (let i = 1; i + 2 < parts.length + 1; i += 3) addPage(`${parts[i]} ${parts[i + 1]}`, parts[i + 2] || '');
  readerEl.hidden = false;
  document.body.classList.add('reader-open');
  body.scrollTop = 0;
  track('feature', 'reader');
  islandShow('reading', 'Select any words to ask me', 2600);
}
function closeReader() { if (readerEl) readerEl.hidden = true; document.body.classList.remove('reader-open'); hideHighlightPopover(); }

document.getElementById('reader-close')?.addEventListener('click', closeReader);

/* "Paste & ask": copy words in any app, open Cassie, tap once (the easiest way on iPhone). */
document.getElementById('paste-btn')?.addEventListener('click', async () => {
  let text = '';
  islandShow('reading', 'Reading what you copied…'); // at once: the browser can take a moment (or ask first)
  try { text = (await navigator.clipboard.readText()) || ''; } catch (e) { text = ''; }
  islandRest();
  track('feature', 'paste-ask');
  if (text.trim()) { showShareCard(text, 'what you copied'); return; }
  // no clipboard access (or nothing copied): let them paste by hand
  promptInput.focus();
  islandShow('busy', 'Copy some words first, or long-press here → Paste', 3200);
});

/* ---------- text and files shared from other apps (phones and tablets) ----------
   Android: select text in any app → Share → Cassie (the manifest's share_target; sw.js keeps
   what was shared). iPhone / iPad, or any link: app.html?text=… (an iOS Shortcut can send it).
   Cassie then asks what to do with it. */
// Text copied on a phone loses its maths: PDF "math letters" (𝑥, 𝒚), x² → x2, fractions split
// over lines. Turn the special letters back into normal ones, and tell Cassie to rebuild the rest.
function cleanShared(t) {
  return String(t || '')
    .replace(/[\u{1D400}-\u{1D7FF}]/gu, (c) => c.normalize('NFKC')) // 𝑥 𝑦 𝟐 → x y 2
    .replace(/[\u2212\u2013]/g, '-').replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}
const looksMathy = (t) => /[=^√∫∑π≤≥÷×]|\b\d+\s*[a-z]\b|\b[a-z]\d\b|\([^)]*[a-z][^)]*\)\s*\d|\bsolve\b|\bf\(x\)/i.test(t);
const MATH_NOTE = 'It was copied on a phone, so the maths may be flattened: "x2" usually means x², "x3" means x³, a number on the line under another is often a fraction, and symbols like √, π or exponents may be missing. First rebuild the intended expression and write it in one line ("I read this as: …"), then work it out carefully and double-check.';
const withNote = (t, ask) => `${ask}\n\n"${t}"${looksMathy(t) ? `\n\n(${MATH_NOTE})` : ''}`;
const SHARE_ACTIONS = [
  ['Explain', (t) => withNote(t, 'Explain this step by step, simply:')],
  ['Answer', (t) => withNote(t, 'Answer this. Give the answer first, then a short explanation of why:')],
  ['Summarize', (t) => withNote(t, 'Summarize this in a few short bullet points with the key terms in bold:')],
  ['Quiz me', (t) => withNote(t, 'Quiz me on this, one question at a time, each choice on its own line (A., B., C., D.):')],
];
function showShareCard(text, source) {
  const t = cleanShared(text).slice(0, 6000);
  if (!t) return;
  if (state.messages.length) createNewChat();
  const card = document.createElement('div');
  card.className = 'share-card';
  card.innerHTML = '<div class="share-head">What should I do with this?</div><blockquote class="share-quote"></blockquote><div class="share-from"></div><div class="share-row"></div><div class="share-tip" hidden>Equations copied from a PDF can lose their formatting. If my answer looks off, send a <b>screenshot</b> instead (with the paperclip button): I read pictures exactly.</div>';
  card.querySelector('.share-tip').hidden = !looksMathy(t);
  card.querySelector('.share-quote').textContent = t.length > 600 ? t.slice(0, 600) + '…' : t;
  if (source) card.querySelector('.share-from').textContent = 'From ' + source;
  const row = card.querySelector('.share-row');
  SHARE_ACTIONS.forEach(([label, make]) => {
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'chip'; btn.textContent = label;
    btn.addEventListener('click', () => { card.remove(); track('feature', 'share-' + label.toLowerCase().replace(/\s+/g, '-')); handleSend(make(t)); });
    row.appendChild(btn);
  });
  chatLog.innerHTML = '';
  chatLog.appendChild(card);
  promptInput.placeholder = 'Or ask your own question about it…';
  islandShow('upload', 'Got what you shared', 2200); botMood('upload', 2200);
  sharedText = t;
}
let sharedText = ''; // a typed question about shared text includes the text
// the link an iOS Shortcut opens (this site's own address)
document.querySelectorAll('.share-link').forEach((el) => { el.textContent = SERVER ? SERVER + '/ask?text=' : new URL('app.html?text=', location.href).href; });
async function receiveShare() {
  const params = new URLSearchParams(location.search);
  const clean = () => { try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ } };
  // a plain link: app.html?text=…&url=…
  if (params.get('text') || params.get('q')) {
    const text = params.get('text') || params.get('q');
    let host = ''; try { host = new URL(params.get('url') || '').hostname.replace(/^www\./, ''); } catch (e) { /* no page */ }
    clean(); showShareCard(text, host); return;
  }
  if (params.get('shared') !== '1' || !('caches' in window)) return;
  clean();
  try {
    const cache = await caches.open('cassie-share');
    const meta = await cache.match('shared.json');
    if (!meta) return;
    const d = await meta.json();
    const fileRes = d.file ? await cache.match('shared-file') : null;
    await cache.delete('shared.json'); await cache.delete('shared-file');
    if (fileRes) {
      const blob = await fileRes.blob();
      const file = new File([blob], d.file.name, { type: d.file.type || blob.type });
      if (state.messages.length) createNewChat();
      const ok = await attachFile(file);
      if (ok) { promptInput.placeholder = /^image\//.test(file.type) ? 'What should I do with it? e.g. “Solve this”' : 'What should I do with it? e.g. “Make a reviewer”'; promptInput.focus(); }
      return;
    }
    // Android puts the selected words in text (sometimes with the page link after them)
    let text = d.text || '', host = '';
    const link = (d.url || (text.match(/https?:\/\/\S+\s*$/) || [''])[0]).trim();
    if (link && !d.url) text = text.replace(link, '').trim();
    try { host = new URL(link).hostname.replace(/^www\./, ''); } catch (e) { /* no page */ }
    if (!text && link) { showShareCard(`(Only a link was shared: ${link}) Select the words you want first, then Share them to Cassie.`, host); return; }
    showShareCard(text || d.title, host || d.title);
  } catch (e) { /* nothing to pick up */ }
}

/* ---------- init ---------- */
buildAccentSwatches();
applyReading();
applyTheme();

/* ---------- liquid glass: a real, curved piece of glass (style.css: html.lgm) ----------
   Each pane is a height field: flat in the middle, curving down to its edge over a 16px bevel that follows its
   corners. From it:
   - refraction: off = n * bend * pow(slope, 1.35), plus a little magnification in the middle (n: the edge's outward
     normal, slope: 0 in the middle to 1 at the edge). Only Chromium bends a backdrop through an SVG filter, so it is
     turned on by what the browser supports (never by its name), and only on the floating chrome (bending every card
     costs frames).
   - light, on every pane and in every browser (an element filter, under the pane's words): a thin rim,
     smoothstep(rimW, 0, inside), brightest where the light hits; soft shading on the bevel and a faint shadow on the
     side away from the light; the light moves with the pointer, the scroll and once when the pane appears (still with
     Reduce Motion). v244: no specular glint: its small white streak on the bars, chips and ask box read as a flaw. */
const LG_PANES = '.hub .hub-box, .hub-card, .hub-tlab, .lp-card, .dk-card, .dk-stat, .dk-task, .set-group, .lesson, .composer, .fc-decks li, .labs .lp-row, .wk-card, .hub-chat.ex-new, .hub-chat.dk-letc, .dk-col, .dk-col .empty-state, .ht-tile, .labs .labs-card, .labs .labs-feature, .labs .labs-board, .labs .labs-search, .lf-front, .sidebar, .topbar, html.native .tabbar, .settings-card, .letc-card, .hub-hero, html.native .bubble-assistant';
// (panes that are mostly small words: the light keeps still there, so nothing moves under the words)
const LG_WORDY = '.set-group, .sidebar, .settings-card, .dk-card, .dk-stat';
const LG_REFRACT = '.topbar, html.native .tabbar, .composer, .settings-card, .letc-card, .hub-hero';
const LG_SHAPE = { bevel: 16, rim: 1.75, bend: 14, zoom: 1.08 };
// the shared images for one pane size: the height field (alpha), its rim (red) and bevel (green), and the refraction map
// (every value at the edge is weighed by how much of the pixel the rounded shape covers, and the still picture is
// baked at the screen's own sharpness, up to 2x: no hard 1px steps along the rim and corners on a 2x or 3x screen.
// The moving light's maps stay at 1x: they are lit again every frame, and 2x cost the drag its frame budget; its
// edge is cut smooth by the pane's own rounded clip instead, style.css --lg-r)
const LG_RES = () => Math.min(2, Math.max(1, Math.ceil(window.devicePixelRatio || 1)));
function glassMaps(w, h, r) {
  const { bevel: B, rim: RIM, bend: BEND, zoom: ZOOM } = LG_SHAPE, k = 1, W = Math.round(w * k), Hh = Math.round(h * k);
  const hc = document.createElement('canvas'), dc = document.createElement('canvas');
  hc.width = dc.width = W; hc.height = dc.height = Hh;
  const H = hc.getContext('2d').createImageData(W, Hh), D = dc.getContext('2d').createImageData(W, Hh);
  const rr = Math.min(r, w / 2, h / 2), S = 2 * (BEND + Math.max(w, h) / 2 * (1 - 1 / ZOOM)) + 2;
  const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const px = (x + .5) / k - w / 2, py = (y + .5) / k - h / 2, i = (y * W + x) * 4;
    const qx = Math.abs(px) - (w / 2 - rr), qy = Math.abs(py) - (h / 2 - rr);
    const inside = -(Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - rr);
    const cov = Math.min(1, Math.max(0, inside * k + .5)), on = Math.max(inside, 0); // (how much of this pixel the shape covers)
    let nx, ny; // (the outward normal: the distance field's gradient)
    if (qx > 0 && qy > 0) { const L = Math.hypot(qx, qy) || 1; nx = (qx / L) * Math.sign(px); ny = (qy / L) * Math.sign(py); }
    else if (qx > qy) { nx = Math.sign(px); ny = 0; } else { nx = 0; ny = Math.sign(py); }
    const slope = Math.min(1, Math.max(0, 1 - on / B));
    const height = Math.sqrt(Math.max(0, 1 - slope * slope)); // (round: flat, then curving down)
    const rim = smooth(RIM, 0, on);
    H.data[i] = rim * cov * 255; H.data[i + 1] = slope * cov * 255; H.data[i + 3] = height * cov * 255;
    const kk = BEND * Math.pow(slope, 1.35);
    D.data[i] = 128 + ((-px * (1 - 1 / ZOOM) + nx * kk) / S) * 255; D.data[i + 1] = 128 + ((-py * (1 - 1 / ZOOM) + ny * kk) / S) * 255; D.data[i + 2] = 128; D.data[i + 3] = 255;
  }
  hc.getContext('2d').putImageData(H, 0, 0); dc.getContext('2d').putImageData(D, 0, 0);
  return { height: hc.toDataURL(), disp: dc.toDataURL(), S };
}
// the same light, worked out once as a picture (for panes whose light keeps still: no filter to redraw while scrolling)
function glassStill(w, h, r, dark) {
  const { bevel: B, rim: RIM } = LG_SHAPE, k = LG_RES(), W = Math.round(w * k), Hh = Math.round(h * k), c = document.createElement('canvas'); c.width = W; c.height = Hh;
  const g = c.getContext('2d'), im = g.createImageData(W, Hh), d = im.data, rr = Math.min(r, w / 2, h / 2);
  const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  const hf = new Float32Array(W * Hh).fill(1), slopeA = new Float32Array(W * Hh), rimA = new Float32Array(W * Hh), covA = new Float32Array(W * Hh);
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    const px = (x + .5) / k - w / 2, py = (y + .5) / k - h / 2, qx = Math.abs(px) - (w / 2 - rr), qy = Math.abs(py) - (h / 2 - rr);
    const inside = -(Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - rr), j = y * W + x, on = Math.max(inside, 0);
    if (inside > B + 2 && x < W - 1 - x) { x = W - 2 - x; continue; } // (the flat middle of the row is clear glass: on to its far edge)
    const slope = Math.min(1, Math.max(0, 1 - on / B));
    hf[j] = Math.sqrt(Math.max(0, 1 - slope * slope)); slopeA[j] = slope; rimA[j] = smooth(RIM, 0, on); covA[j] = Math.min(1, Math.max(0, inside * k + .5));
  }
  const L = [-.55, -.55, .63], Ll = Math.hypot(...L); L[0] /= Ll; L[1] /= Ll; L[2] /= Ll; // (from the top-left, 30 degrees up)
  const A = dark ? { rim: .9, shade: .14, shadow: .5 } : { rim: 1.5, shade: .3, shadow: .35 }, SC = 9;
  for (let y = 1; y < Hh - 1; y++) for (let x = 1; x < W - 1; x++) {
    const j = y * W + x, cov = covA[j], bev = slopeA[j] * cov; if (!bev && !rimA[j]) { if (slopeA[j] === 0 && hf[j] === 1 && x < W - 1 - x) x = W - 2 - x; continue; } // (clear middle: on to the far edge)
    let nx = -(hf[j + 1] - hf[j - 1]) * SC * k / 2, ny = -(hf[j + W] - hf[j - W]) * SC * k / 2, nz = 1; const nl = Math.hypot(nx, ny, nz); nx /= nl; ny /= nl; nz /= nl;
    const dif = Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]); // (v244: no specular glint, only the rim and the shading)
    const white = Math.min(1, rimA[j] * cov * dif * A.rim + bev * dif * A.shade), black = bev * (1 - dif) * A.shadow;
    const a = white + black * (1 - white), i = j * 4; if (a <= 0) continue;
    const v = (255 * white) / a; d[i] = d[i + 1] = d[i + 2] = Math.round(v); d[i + 3] = Math.round(a * 255);
  }
  g.putImageData(im, 0, 0);
  return c.toDataURL();
}
// (the panes whose light moves: the floating chrome and Home's top tiles; the rest keep a still light)
const LG_LIVE = '.topbar, html.native .tabbar, .composer, .hub-hero, .ht-tile';
const liquidGlass = (() => {
  const root = document.documentElement;
  const plain = () => root.classList.contains('lite') || window.CASSIE_LITE || (window.matchMedia && matchMedia('(prefers-reduced-transparency: reduce)').matches);
  const still = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const sup = (p, v) => { try { return CSS.supports(p, v); } catch (e) { return false; } };
  const canBend = () => sup('backdrop-filter', 'url(#a) blur(1px)') && !sup('-webkit-backdrop-filter', 'blur(1px)') && !sup('-moz-appearance', 'none');
  if (plain()) return { on: false, refract: false };
  root.classList.add('lgm');
  const refract = canBend();
  root.classList.toggle('lg-refract', refract);
  const NS = 'http://www.w3.org/2000/svg', images = new Map();
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.style.position = 'absolute'; svg.id = 'lg-lenses';
  document.body.appendChild(svg);
  const mapsFor = (w, h, r) => { const key = `${w}x${h}r${r}`; if (!images.has(key)) { images.set(key, glassMaps(w, h, r)); if (images.size > 60) images.delete(images.keys().next().value); } return images.get(key); };
  const sizeOf = (el) => { const b = el.getBoundingClientRect(); return [Math.round(b.width / 2) * 2, Math.round(b.height / 2) * 2, Math.round(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0)]; };
  let n = 0;
  const st = new WeakMap(); // pane → { id, light, sun, w, h }
  // the light filter for one pane (its own filter, so its glint moves on its own; the images are shared by size)
  const stills = new Map();
  function dress(el) {
    const [w, h, r] = sizeOf(el); if (w < 8 || h < 8) return;
    if (!el.matches(LG_LIVE) || still()) { // (a still light: a picture, no filter)
      const dk = isDark(), key = `${w}x${h}r${r}${dk ? 'd' : 'l'}`;
      if (!stills.has(key)) { stills.set(key, glassStill(w, h, r, dk)); if (stills.size > 80) stills.delete(stills.keys().next().value); }
      el.style.setProperty('--lg-still', `url(${stills.get(key)})`); el.style.removeProperty('--lg-light'); st.delete(el);
      return;
    }
    const m = mapsFor(w, h, r), old = st.get(el);
    el.style.setProperty('--lg-r', r + 'px'); // (the light is cut to the pane's own smooth rounded edge: style.css)
    if (old && old.w === w && old.h === h && old.r === r) return;
    const id = old ? old.id : 'lgl-' + (++n);
    document.getElementById(id)?.remove();
    const f = document.createElementNS(NS, 'filter');
    f.id = id; ['x', 'y'].forEach((a) => f.setAttribute(a, '0')); f.setAttribute('width', '100%'); f.setAttribute('height', '100%'); f.setAttribute('color-interpolation-filters', 'sRGB');
    f.innerHTML = `<feImage href="${m.height}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="H"/>
      <feColorMatrix in="H" result="rim" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 1 0 0 0 0"/>
      <feColorMatrix in="H" result="bevel" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 1 0 0 0"/>
      <feSpecularLighting in="H" surfaceScale="9" specularConstant="1.8" specularExponent="120" lighting-color="#fff" result="S"><fePointLight x="${w * .2}" y="${-h * .3}" z="44"/></feSpecularLighting>
      <feComposite in="S" in2="bevel" operator="in" result="spec"/>
      <feDiffuseLighting in="H" surfaceScale="9" diffuseConstant="1" lighting-color="#fff" result="D"><feDistantLight azimuth="225" elevation="30"/></feDiffuseLighting>
      <feColorMatrix in="D" result="Dw" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .33 .33 .33 0 0"/>
      <feColorMatrix in="D" result="Dk" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 -.33 -.33 -.33 0 1"/>
      <feComposite in="Dw" in2="rim" operator="in" result="r1"/><feComponentTransfer in="r1" result="rimlit"><feFuncA type="linear" slope="1"/></feComponentTransfer>
      <feComposite in="Dw" in2="bevel" operator="in" result="s1"/><feComponentTransfer in="s1" result="shade"><feFuncA type="linear" slope="1"/></feComponentTransfer>
      <feComposite in="Dk" in2="bevel" operator="in" result="s2"/><feComponentTransfer in="s2" result="shadow"><feFuncA type="linear" slope="1"/></feComponentTransfer>
      <feMerge><feMergeNode in="shadow"/><feMergeNode in="shade"/><feMergeNode in="rimlit"/></feMerge>`;
    // (how strong each part is: the theme's tokens, read once per pane)
    const cs = getComputedStyle(el), num = (v, d) => parseFloat(cs.getPropertyValue(v)) || d;
    const funcs = f.querySelectorAll('feFuncA');
    funcs[0].setAttribute('slope', String(num('--lg-rim-a', 1.4))); funcs[1].setAttribute('slope', String(num('--lg-shade-a', .3))); funcs[2].setAttribute('slope', String(num('--lg-shadow-a', .4)));
    svg.appendChild(f);
    el.style.setProperty('--lg-light', `url(#${id})`);
    st.set(el, { id, w, h, r, light: f.querySelector('fePointLight'), sun: f.querySelector('feDistantLight') });
  }
  function bend(el) {
    const [w, h, r] = sizeOf(el); if (w < 8 || h < 8) return;
    const m = mapsFor(w, h, r), id = 'lgr-' + w + 'x' + h + 'r' + r;
    if (!document.getElementById(id)) {
      const f = document.createElementNS(NS, 'filter');
      f.id = id; ['x', 'y'].forEach((a) => f.setAttribute(a, '0')); f.setAttribute('width', '100%'); f.setAttribute('height', '100%'); f.setAttribute('color-interpolation-filters', 'sRGB');
      f.innerHTML = `<feImage href="${m.disp}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/><feDisplacementMap in="SourceGraphic" in2="map" scale="${m.S}" xChannelSelector="R" yChannelSelector="G"/>`;
      svg.appendChild(f);
    }
    if (el.dataset.lgBase === undefined) el.dataset.lgBase = getComputedStyle(el).backdropFilter;
    el.style.backdropFilter = `url(#${id}) blur(3px) saturate(1.7)`; // (clear glass: a light frost, so the bending shows)
  }
  // the light: where the glint sits (x, y in the pane's own pixels)
  const put = (el, fx, fy, tilt) => { const s = st.get(el); if (!s) return; s.light.setAttribute('x', String(Math.round(fx * s.w))); s.light.setAttribute('y', String(Math.round(fy * s.h))); s.sun.setAttribute('azimuth', String(Math.round(225 + (tilt || 0)))); el.dataset.lgLight = Math.round(fx * 100); };
  const shown = new Set(), seen = new WeakSet();
  const fixed = (el) => still() || el.matches(LG_WORDY) || !el.matches(LG_LIVE);
  const io = window.IntersectionObserver ? new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) { shown.delete(e.target); return; }
    shown.add(e.target); if (!seen.has(e.target)) { seen.add(e.target); dress(e.target); appear(e.target); }
  })) : null;
  const restAt = (el) => { const b = el.getBoundingClientRect(); return .1 + Math.min(1, Math.max(0, (b.top + b.height / 2) / innerHeight)) * .8; };
  let sweeping = 0;
  function appear(el) { // (once: the glint sweeps across, then rests where the scroll puts it; the bars, always there, just rest)
    if (fixed(el) || el.matches(LG_REFRACT) || sweeping >= 3) { put(el, .2, -.3); return; }
    sweeping++;
    const t0 = performance.now(), to = restAt(el);
    const step = (now) => { const k = Math.min(1, (now - t0) / 1200), e = 1 - (1 - k) ** 3; put(el, -.2 + 1.4 * e, -.3, 0); if (k < 1 && el.isConnected) requestAnimationFrame(step); else { sweeping--; put(el, to, -.1); } };
    requestAnimationFrame(step);
  }
  let queued = false;
  addEventListener('scroll', () => {
    if (queued || still()) return; queued = true;
    requestAnimationFrame(() => { queued = false; shown.forEach((el) => {
      if (!el.isConnected || fixed(el) || el === hovered) return;
      const top = Math.round(el.getBoundingClientRect().top), s1 = st.get(el); if (!s1 || s1.top === top) return; // (a pane that didn't move keeps its light: nothing to redraw)
      s1.top = top; put(el, restAt(el), -.1);
    }); });
  }, { capture: true, passive: true });
  let hovered = null;
  addEventListener('pointermove', (e) => {
    if (still()) return;
    const el = e.target.closest && e.target.closest('.lgp'); hovered = el;
    if (!el || fixed(el) || !st.get(el)) return;
    const b = el.getBoundingClientRect(), fx = (e.clientX - b.left) / b.width, fy = (e.clientY - b.top) / b.height;
    put(el, fx, Math.min(fy, .5) - .35, (fx - .5) * 40); // (the light just above where the pointer is: its glint on the near edge)
  }, { passive: true });
  const sized = window.ResizeObserver ? new ResizeObserver((es) => es.forEach((e) => { const el = e.target; if (!el.isConnected) return; if (seen.has(el)) dress(el); if (refract && el.matches(LG_REFRACT)) bend(el); })) : null;
  // every glass pane gets the light layer (a free ::before, else ::after)
  function tag(el) {
    if (el.classList.contains('lgp')) return;
    const free = (p) => { const c = getComputedStyle(el, p).content; return !c || c === 'none' || c === 'normal'; };
    const cls = free('::before') ? 'lgp-b' : free('::after') ? 'lgp-a' : '';
    if (!cls) return;
    el.classList.add('lgp', cls);
    if (getComputedStyle(el).position === 'static') el.classList.add('lgp-rel');
    // (v357) a pane that scrolls (Settings) would carry its light layer away with what scrolls: its back panel ended
    // part way down the page. Such a pane keeps its own background and no light layer.
    if (/auto|scroll/.test(getComputedStyle(el).overflowY)) el.classList.add('lgp-scrolls');
    if (io) io.observe(el); else dress(el);
    if (sized) sized.observe(el, { box: 'border-box' }); // (its whole box: padding changes its size too)
    if (refract && el.matches(LG_REFRACT)) bend(el);
  }
  let scanQ = null;
  const scan = () => { scanQ = null; document.querySelectorAll(LG_PANES).forEach(tag); svg.querySelectorAll('filter[id^="lgl-"]').forEach((f) => { if (!document.querySelector(`[style*="#${f.id})"]`)) f.remove(); }); };
  new MutationObserver(() => { if (!scanQ) scanQ = setTimeout(scan, 120); }).observe(document.body, { childList: true, subtree: true });
  scan();
  // (light or dark changed: the still pictures are drawn again in the new theme)
  const redress = () => document.querySelectorAll('.lgp').forEach((el) => { if (!el.matches(LG_LIVE) || still()) dress(el); });
  return { on: true, refract, scan, put, redress, maps: glassMaps, still: glassStill };
})();
window.CassieGlass = liquidGlass;
renderHistory();
updateModelPill();
updateMemoryDot();
renderProfileSummary();
const rescued = takeRescue(); // a plan from the Exam Rescue Plan page (a new student keeps it through the first run)
const fromRescue = /[?&]from=rescue/.test(location.search);
if (fromRescue) history.replaceState(null, '', location.pathname + location.hash);
if (rescued && state.profile && (!rescued.full || fromRescue)) setTimeout(() => (rescued.full ? (!isSubscriber() && plusSheet('More exam plans', 'Free keeps one exam plan at a time. Delete the plan on Home to add your Exam Rescue Plan, or get Plus for up to 5 at once.')) : examReadySheet(rescued)), 600);
const signinBack = accountsOn() ? signinReturned() : null; // back from Google or Apple
if (signinBack) openAuth({ first: !state.profile, mode: 'signin', returned: signinBack }); // at once: "Signing you in…", never a bare page
else if (!state.profile) {
  // Welcome, Intro, Sign in (with Cassie's server), then the four questions; a reload carries on
  firstRun();
}
if (state.profile) track('open');
// back from PayMongo (?paid=…), or sent from the website's pricing to buy (?buy=plus-month-usd)
{
  const q = new URLSearchParams(location.search), paid = q.get('paid'), buy = q.get('buy');
  if (paid || buy) history.replaceState(null, '', location.pathname + location.hash);
  if (paid && /^(cancel|cas_[a-f0-9]{24})$/.test(paid)) setTimeout(() => paidReturn(paid), 400);
  else if (buy) { const [pl, bi, cu] = buy.split('-'); setTimeout(() => buyPlan(pl === 'pro' ? 'pro' : 'plus', ['month', 'sem', 'year'].includes(bi) ? bi : 'month', cu === 'usd' || cu === 'php' ? cu : payCur()), 500); }
  else setTimeout(() => refreshPlan().then(planReminder).catch(() => {}), 1500);
}
// back from Google with the page kept as it was (the back button on a phone): say it was cancelled
window.addEventListener('pageshow', (e) => {
  if (!e.persisted || !accountsOn()) return;
  const r = signinReturned();
  if (!r) return;
  const page = document.querySelector('.auth-page');
  if (page && r.code) page.dispatchEvent(new CustomEvent('signin-back', { detail: r }));
  else openAuth({ first: !state.profile, mode: 'signin', returned: r });
});
// signed in: fetch the latest profile from the account (another device may have changed it)
if (accountsOn() && authToken()) {
  planAsked = Date.now(); // (this asks for the plan too: refreshPlan needn't ask again for a minute)
  authCall('/auth/me', null, 'GET').then((r) => { if (r.account) { state.account = accountOf(r.account); if (r.plan) { state.plan = r.plan; if (r.plan.trial) state.trialUsed = true; save(); setTimeout(trialHeadsUp, 1500); } if (r.account.data) applyAccountData(r.account.data); else syncAccount(true); renderProfileSummary(); } })
    .catch((e) => { if (e.status === 401) signedOutLocally(); });
}
requestAnimationFrame(() => {
  setCursorMode('idle');
  followMouseNow();
});
receiveShare();
// (v322) the address: open the page it names; then it follows the page (Back and Forward too)
// (after every script on the page has run: native.js, after app.js, has to be listening to the phone's tab bar
// before the address taps a tab; a timeout alone could run between two scripts while the next one downloads)
const routeStart = (go) => (document.readyState === 'loading' ? addEventListener('DOMContentLoaded', () => setTimeout(go, 0), { once: true }) : setTimeout(go, 0));
if (routeOn()) {
  routeStart(() => {
    routeReady = true;
    if (/^\/app\/./.test(location.pathname)) routeOpen(location.pathname); else { try { history.replaceState({ cassie: 1 }, '', routeNow() + location.search + location.hash); } catch (e) { /* ignore */ } }
    addEventListener('popstate', () => routeOpen(location.pathname));
    new MutationObserver(routeLater).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    new MutationObserver(routeLater).observe(document.body, { attributes: true, attributeFilter: ['hidden'], subtree: true });
    new MutationObserver(routeLater).observe(chatLog, { childList: true });
  });
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline install still works without SW */ });
  });
}
