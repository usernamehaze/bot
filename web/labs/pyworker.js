/* (v359) The Code lab's Python, in its own worker: the page never freezes, and code that runs too long (an endless
   loop) is stopped by ending the worker. Python is Pyodide, kept on this site (vendor/pyodide, its licence there). */
import { loadPyodide } from '../vendor/pyodide/pyodide.mjs';

let ready = null;
const start = () => ready || (ready = loadPyodide({ indexURL: new URL('../vendor/pyodide/', import.meta.url).href }).catch((err) => { ready = null; throw err; })); // (a failed start is tried again next time)

self.onmessage = async (e) => {
  const { id, code } = e.data || {};
  if (e.data && e.data.warm) { try { await start(); self.postMessage({ warm: true }); } catch (err) { self.postMessage({ warm: false, error: String(err && err.message || err) }); } return; }
  let out = '', py;
  // (v360) Python itself could not start (a file of it missing or cut off): say so, never as the student's error
  try { py = await start(); } catch (err) { self.postMessage({ id, ok: false, startup: true, out: '', error: String(err && err.message || err) }); return; }
  try {
    py.setStdout({ batched: (s) => { out += s + '\n'; } });
    py.setStderr({ batched: (s) => { out += s + '\n'; } });
    py.setStdin({ stdin: () => { throw new Error('input() needs a person typing: set the value in your code instead, like name = "Ana"'); } });
    await py.loadPackagesFromImports(code).catch(() => {}); // (only the standard library is kept here: other imports fail with a clear error)
    py.runPython(code, { globals: py.toPy({}) });
    self.postMessage({ id, ok: true, out });
  } catch (err) {
    const msg = String(err && err.message || err);
    // the last lines of a Python traceback say what went wrong and where
    const lines = msg.trim().split('\n'), last = lines[lines.length - 1] || msg;
    const where = [...lines].reverse().find((l) => /File "<exec>", line \d+/.test(l)) || '';
    const line = +(where.match(/line (\d+)/) || [])[1] || 0;
    self.postMessage({ id, ok: false, out, error: last, line });
  }
};
