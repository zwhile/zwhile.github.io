// Starts the sandboxed frame and talks to the workers inside it.
// The frame has no origin, no network and no access to this page.
const need = {
  python: { code: 'work-python.js', files: { 'pyodide.asm.wasm': 'python/pyodide.asm.wasm.gz', 'python_stdlib.zip': 'python/python_stdlib.zip' }, size: 7 },
  sql: { code: 'work-sql.js', files: { 'pyodide.asm.wasm': 'python/pyodide.asm.wasm.gz', 'python_stdlib.zip': 'python/python_stdlib.zip', 'sqlglot.whl': 'sql/sqlglot.whl', 'pglite.wasm': 'sql/pglite.wasm.gz', 'pglite.data': 'sql/pglite.data.gz', 'initdb.wasm': 'sql/initdb.wasm.gz' }, size: 14 },
  cpp: { code: 'work-cpp.js', files: { 'llvm.core.wasm': 'cpp/compiler.wasm.gz', 'llvm.core2.wasm': 'cpp/compiler2.wasm', 'llvm.core3.wasm': 'cpp/compiler3.wasm', 'llvm.core4.wasm': 'cpp/compiler4.wasm', 'llvm-resources.tar': 'cpp/library.tar.gz' }, size: 29 },
  exec: { code: 'work-exec.js', files: {} },
};
export const downloadSize = (language) => need[language].size;
export class TimeUp extends Error {}

const base = new URL('..', import.meta.url);
async function load(path, onBytes) {
  const response = await fetch(new URL(path, base));
  if (!response.ok) throw new Error(`Could not download ${path.split('/').pop()}. Check your connection and try again.`);
  const counted = response.body.pipeThrough(new TransformStream({ transform(chunk, c) { onBytes?.(chunk.length); c.enqueue(chunk); } }));
  const body = path.endsWith('.gz') ? counted.pipeThrough(new DecompressionStream('gzip')) : counted;
  return new Response(body).arrayBuffer();
}

export class Sandbox {
  #frame; #ready; #next = 1; #calls = new Map(); #has = new Set(); #workers = {};
  constructor() {
    this.#frame = document.createElement('iframe');
    this.#frame.setAttribute('sandbox', 'allow-scripts');
    this.#frame.hidden = true; this.#frame.tabIndex = -1; this.#frame.title = 'Code runner'; this.#frame.setAttribute('aria-hidden', 'true');
    this.#frame.src = new URL('sandbox/frame.html', base);
    this.#ready = new Promise((done, fail) => {
      setTimeout(() => fail(new Error('The code runner did not start. Try reloading the page.')), 30000);
      this.listen = ({ source, data }) => {
        if (source !== this.#frame.contentWindow || typeof data !== 'object' || !data) return;
        if (data.ready) return done();
        const call = this.#calls.get(data.worker);
        if (!call) return;
        if (data.data?.fatal) call.fail(new Error(data.data.fatal));
        else if (data.data?.id === call.id) data.data.ok ? call.done(data.data.value) : call.fail(new Error(String(data.data.error)));
      };
      addEventListener('message', this.listen);
    });
    document.body.append(this.#frame);
  }
  #post(m, transfer = []) { this.#frame.contentWindow.postMessage(m, '*', transfer); }
  #wait(worker, id, limit) {
    return new Promise((done, fail) => {
      const timer = setTimeout(() => { this.#calls.delete(worker); fail(new TimeUp()); }, limit);
      const end = (f) => (v) => { clearTimeout(timer); this.#calls.delete(worker); f(v); };
      this.#calls.set(worker, { id, done: end(done), fail: end(fail) });
    });
  }
  // Downloads what a language needs, once.
  async prepare(language, packages = [], onProgress) {
    await this.#ready;
    const wanted = { ...need[language].files, ...Object.fromEntries(packages.map((p) => [p + '.whl', `python/${p}.whl`])) };
    let total = 0; const files = {};
    const count = (n) => { total += n; onProgress?.(total / 1e6, need[language].size); };
    const jobs = [];
    for (const kind of language === 'cpp' ? ['cpp', 'exec'] : [language])
      if (!this.#has.has(need[kind].code)) jobs.push(load('sandbox/' + need[kind].code).then((b) => { files[need[kind].code] = b; }));
    for (const [name, path] of Object.entries(wanted)) if (!this.#has.has(name)) jobs.push(load('lib/' + path, count).then((b) => { files[name] = b; }));
    await Promise.all(jobs);
    if (Object.keys(files).length) this.#post({ op: 'keep', files }, Object.values(files));
    Object.keys(files).forEach((n) => this.#has.add(n));
    await this.#worker(language, packages);
  }
  async #worker(kind, packages = []) {
    if (this.#workers[kind]) return this.#workers[kind];
    const worker = kind + this.#next++;
    const wait = this.#wait(worker, 0, 180000);
    const w = { name: worker, packages };
    this.#post({ op: 'start', worker, code: need[kind].code, assets: [...Object.keys(need[kind].files), ...packages.map((p) => p + '.whl')], packages: packages.map((p) => p + '.whl') });
    this.#workers[kind] = w;
    try { await wait; } catch (e) { this.#stop(kind); throw e instanceof TimeUp ? new Error('This device took too long to start the code runner. A computer may work better.') : e; }
    // The compiler keeps its own copy, so the frame can let go of 100 MB.
    if (kind === 'cpp') { const names = Object.keys(need.cpp.files); this.#post({ op: 'drop', names }); names.forEach((n) => this.#has.delete(n)); }
    return w;
  }
  #stop(kind) { const w = this.#workers[kind]; if (w) this.#post({ op: 'stop', worker: w.name }); delete this.#workers[kind]; }
  // Runs one job. A job that is too slow has its worker destroyed.
  async call(kind, action, job, { limit = 10000, packages = [], once = false } = {}) {
    if (kind !== 'exec' && !this.#workers[kind]) await this.prepare(kind, packages);
    const w = await this.#worker(kind, packages), id = this.#next++;
    const wait = this.#wait(w.name, id, limit);
    this.#post({ op: 'send', worker: w.name, message: { id, kind: action, job } });
    try { return await wait; }
    catch (e) { this.#stop(kind); throw e; }
    finally { if (once) this.#stop(kind); }
  }
  // Starts the next submission with a clean interpreter, so one person's code cannot affect another's.
  renew(kind) { if (kind !== 'cpp') this.#stop(kind); }
  close() { removeEventListener('message', this.listen); this.#frame.remove(); }
}
