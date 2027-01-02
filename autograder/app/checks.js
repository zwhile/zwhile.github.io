// Runs the checks for one submission and decides which passed.
// Expected answers stay in this file's hands; the student's code never receives them.
import { TimeUp } from './sandbox.js';
import { fingerprint, fromBase64 } from './seal.js';

// ---- comparing ----
const tidyLines = (s) => s.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
const loose = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const numbers = (s) => (s.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi) ?? []).map(Number);
export function matches(got, want, how = 'lines', tolerance = 1e-6) {
  got = String(got ?? ''); want = String(want ?? '');
  if (how === 'exact') return got.replace(/\r\n/g, '\n') === want.replace(/\r\n/g, '\n');
  if (how === 'loose') return loose(got) === loose(want);
  if (how === 'contains') return want.split('\n').map(loose).filter(Boolean).every((w) => loose(got).includes(w));
  if (how === 'pattern') { try { return new RegExp(want, 'm').test(got); } catch { return false; } }
  if (how === 'numbers') { const a = numbers(got), b = numbers(want); return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= tolerance * Math.max(1, Math.abs(b[i]))); }
  return tidyLines(got) === tidyLines(want);
}
// Checks that show only their result carry a fingerprint of the right answer instead of the answer.
export const canSeal = (how = 'lines') => ['lines', 'exact', 'loose'].includes(how);
export const sealText = (salt, text, how = 'lines') => fingerprint(`${salt}\n${how === 'exact' ? text.replace(/\r\n/g, '\n') : how === 'loose' ? loose(text) : tidyLines(text)}`);
export const sealTable = (salt, t, { ordered = false, columns = false } = {}) => { const rows = t?.rows.map((r) => JSON.stringify(r.map(cell))); return fingerprint(`${salt}\n${t ? JSON.stringify([t.count, t.columns.length, columns ? t.columns.map((c) => c.toUpperCase()) : 0, ordered || t.output ? rows : rows.sort(), ...(t.output ? ['output'] : [])]) : 'none'}`); };
const cell = (v) => (v === null ? '\u0000' : /^-?\d+(\.\d+)?$/.test(v) ? String(+(+v).toFixed(8)) : String(v).trimEnd());
export function sameTable(got, want, { ordered = false, columns = false } = {}) {
  if (!got || !want) return !got && !want;
  if (got.count !== want.count || got.columns.length !== want.columns.length) return false;
  if (columns && got.columns.some((c, i) => c.toUpperCase() !== want.columns[i].toUpperCase())) return false;
  if (!got.output !== !want.output) return false;
  const rows = (t) => { const r = t.rows.map((x) => JSON.stringify(x.map(cell))); return ordered || t.output ? r : r.sort(); };
  return rows(got).join('\n') === rows(want).join('\n');
}

// ---- looking at the code itself ----
export function withoutComments(source, language) {
  const quote = language === 'python' ? /("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|#[^\n]*/g
    : language === 'sql' ? /('(?:''|[^'])*')|--[^\n]*|\/\*[\s\S]*?\*\//g
    : /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  return source.replace(quote, (m, s) => (s ? s[0] + s[0] : ' ') + '\n'.repeat((m.match(/\n/g) ?? []).length));
}
function uses(source, word, language) {
  const safe = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp((/^\w/.test(word) ? '(?<![\\w])' : '') + safe + (/\w$/.test(word) ? '(?![\\w])' : ''), language === 'sql' ? 'i' : '').test(source);
}
function lookFor(check, files, language) {
  const all = Object.entries(files).map(([, t]) => withoutComments(t, language)).join('\n');
  const absent = (check.mustUse ?? []).filter((w) => !uses(all, w, language)), present = (check.mustNotUse ?? []).filter((w) => uses(all, w, language));
  if (absent.length) return `Your code needs to use ${absent.join(' and ')}.`;
  if (present.length) return `Your code uses ${present.join(' and ')}, which this assignment does not allow.`;
  return null;
}

// ---- the names an assignment asks for ----
const SQL_LABEL = /^[ \t]*(?:--|\/\*)[ \t]*(?:question|problem|task|exercise|q)?[ \t]*\.?[ \t]*#?[ \t]*(\d+[a-z]?)[ \t]*(?:[.):\-*]|$|[ \t])/gim;
// Finds the classes, functions and labelled answers in a submission: Map of name to kind.
export function namesIn(files, language) {
  const found = new Map(), add = (n, kind) => found.has(n) || found.set(n, kind);
  for (const source of Object.values(files)) {
    if (language === 'sql') { for (const m of source.matchAll(SQL_LABEL)) add('Q' + m[1].toLowerCase(), 'answer'); continue; }
    const t = withoutComments(source, language);
    if (language === 'python') {
      for (const m of t.matchAll(/^[ \t]*class[ \t]+(\w+)/gm)) add(m[1], 'class');
      for (const m of t.matchAll(/^[ \t]*(?:async[ \t]+)?def[ \t]+(\w+)/gm)) add(m[1], 'function');
      for (const m of t.matchAll(/^(\w+)[ \t]*(?::[^=\n]+)?=(?!=)/gm)) add(m[1], 'name');
      for (const m of t.matchAll(/^[ \t]*(?:from\s+\S+\s+)?import\s+([^\n]+)/gm)) for (const w of m[1].match(/\w+/g) ?? []) add(w, 'name');
    } else {
      for (const m of t.matchAll(/\b(?:class|struct|union|enum(?:\s+(?:class|struct))?)\s+(\w+)(?=[^;(){}]*\{)/g)) add(m[1], 'class');
      for (const m of t.matchAll(/\busing\s+(\w+)\s*=/g)) add(m[1], 'class');
      for (const m of t.matchAll(/([A-Za-z_]\w*)\s*\((?:[^(){};]|\([^(){};]*\))*\)\s*(?:(?:const|noexcept|override|final|&{1,2})\s*)*(?:->\s*[^{};]+)?\{/g)) if (!/^(if|for|while|switch|catch|return|sizeof)$/.test(m[1])) add(m[1], 'function');
      for (const m of t.matchAll(/\bauto\s+(\w+)\s*=\s*\[/g)) add(m[1], 'function');
    }
  }
  return found;
}
// Everything but the student's test file, when the assignment asks for one.
export const codeOnly = (plan, files) => Object.fromEntries(Object.entries(files).filter(([n]) => n !== plan.tests));
// Which required names a submission does not have, with any name that differs only in capital letters.
export function missingNames(plan, files) {
  const has = namesIn(codeOnly(plan, files), plan.language);
  return (plan.required ?? []).filter((r) => !has.has(r.name)).map((r) => ({ ...r, close: [...has.keys()].find((n) => n.toLowerCase() === r.name.toLowerCase()) }));
}

// ---- turning errors into something readable ----
const pythonHelp = {
  NameError: 'A name is used before it has a value. Check the spelling, including capital letters.',
  TypeError: 'A value has the wrong type for what the code does with it, or a function got the wrong number of arguments.',
  IndexError: 'The code asked for a position that is past the end of the list or string.',
  KeyError: 'The dictionary has no entry with that key.',
  ValueError: 'The value has the right type, but the operation cannot use it.',
  AttributeError: 'The object does not have a method or attribute with that name.',
  ZeroDivisionError: 'The code divided by zero.',
  RecursionError: 'A function kept calling itself. Check that the base case is reached.',
  ModuleNotFoundError: 'Python could not find that module. Check the file name, or ask whether the library is allowed.',
  IndentationError: 'The spaces at the start of a line do not match the lines around it.',
  TabError: 'The file mixes tabs and spaces at the start of lines. Use one or the other.',
  EOFError: 'The program asked for more input than the check gives it.',
};
const loopHelp = 'Your program printed far more than expected, so it was stopped. Look for a loop that prints and never ends.';
const line = (files, spot) => { const t = files[spot?.file]; return spot?.line && t ? { file: spot.file, line: spot.line, column: spot.column ?? 0, text: (t.split(/\r?\n/)[spot.line - 1] ?? '').slice(0, 300) } : null; };

function pythonError(e, files) {
  if (e.kind === 'output') return { status: 'error', note: loopHelp };
  const spot = line(files, e);
  if (e.kind === 'input' && e.stage === 'load') return { status: 'error', spot, detail: e.message, note: 'Your file asked for input as soon as it was loaded. Put the part that uses input() under: if __name__ == "__main__":' };
  if (e.file === '<check>' && ['NameError', 'AttributeError'].includes(e.type)) return { status: 'error', detail: e.message, note: 'This check could not find something it needs in your file. Check that your function and class names match the assignment exactly.' };
  return { status: 'error', kind: e.kind, spot, detail: e.message, note: pythonHelp[e.type] ?? '' };
}
function cppFault(e, files) {
  if (e.kind === 'output') return { status: 'error', note: loopHelp };
  if (e.kind === 'recursion') return { status: 'error', note: 'A function kept calling itself until memory ran out. Check that the base case is reached.' };
  return { status: 'error', kind: 'runtime', spot: line(files, e), detail: `Your program ${e.message}.`.replace('Your program the program', 'The program').replace('Your program an ', 'The program stopped: an ') };
}
const compileError = (notes, files) => {
  const first = notes.find((n) => n.level === 'error') ?? notes[0] ?? { message: 'The code did not compile.' };
  const undefinedName = first.message.match(/undefined symbol: (.*)/);
  if (undefinedName) return { status: 'error', kind: 'syntax', detail: first.message, note: /\bmain\b/.test(undefinedName[1]) ? 'There is no main function.' : `${undefinedName[1]} is declared or used, but its body was never found.` };
  const open = first.file in files ? null : notes.find((n) => n.file in files && /to match this '\{'/.test(n.message)); // the file ended too soon
  if (open) return { status: 'error', kind: 'syntax', spot: line(files, open), unclosed: true, detail: first.message, more: 0 };
  return { status: 'error', kind: 'syntax', spot: line(files, first), detail: first.message, more: notes.filter((n) => n.level === 'error').length - 1 };
};
const slow = (limit) => ({ status: 'slow', note: `This took longer than ${limit} second${limit === 1 ? '' : 's'}, so it was stopped. Look for a loop that never ends, or work that repeats more than it needs to.` });

const judge = async (check, out) => ((check.answer ? (await sealText(check.salt, out, check.match)) === check.answer : matches(out, check.expect, check.match, check.tolerance)) ? { status: 'passed', got: out } : { status: 'failed', got: out });

// ---- languages ----
async function python(plan, files, given, checks, box, tell) {
  const main = plan.submit.find((n) => n.endsWith('.py')) ?? plan.submit[0];
  let broken = null;
  for (const c of checks) {
    tell(c);
    if (broken) { c.done(broken); continue; }
    const limit = c.limit ?? plan.limit;
    try {
      const r = await box.call('python', 'run', { files, given, main: c.file ?? main, code: c.code, stdin: c.stdin }, { limit: limit * 1000, packages: plan.packages });
      const result = r.err ? { ...pythonError(r.err, files), got: r.out } : await judge(c, r.out);
      if (result.kind === 'syntax' && r.err.file !== '<check>') broken = result;
      c.done(result);
    } catch (e) { if (!(e instanceof TimeUp)) throw e; c.done(slow(limit)); }
  }
}

const isHeader = (n) => /\.(h|hh|hpp|hxx|tpp|template)$/i.test(n), isSource = (n) => /\.(cpp|cc|cxx|c\+\+)$/i.test(n);
async function cpp(plan, files, given, checks, box, tell, onNotes) {
  const all = { ...given, ...files }, texts = Object.fromEntries(Object.entries(all).filter(([n]) => isHeader(n) || isSource(n)));
  const included = new Set(Object.values(texts).flatMap((t) => [...String(t).matchAll(/^\s*#\s*include\s*"([^"]+)"/gm)].map((m) => m[1].split('/').pop())));
  const sources = Object.keys(texts).filter((n) => isSource(n) && !included.has(n.split('/').pop()));
  const headers = Object.keys(texts).filter((n) => isHeader(n) && n in files && !included.has(n.split('/').pop()));
  const build = (units, extra = {}) => box.call('cpp', 'build', { files: { ...all, ...extra }, units, std: plan.std }, { limit: 90000 });
  const run = async (c, wasm, args) => {
    const limit = c.limit ?? plan.limit;
    try {
      const r = await box.call('exec', 'run', { wasm, args, stdin: c.stdin, files: given }, { limit: limit * 1000, once: true });
      return r.error ? { ...cppFault(r.error, files), got: r.out } : await judge(c, r.out);
    } catch (e) { if (!(e instanceof TimeUp)) throw e; return slow(limit); }
  };
  // 1. Does every file compile on its own?
  const notes = [];
  const probe = headers.length ? { 'autograder_probe.cpp': '#include <iostream>\n#include <string>\n' + headers.map((h) => `#include "${h}"`).join('\n') + '\n' } : {};
  try {
    for (const u of [...sources.filter((n) => n in files), ...Object.keys(probe)]) {
      const r = await build([{ source: u, syntaxOnly: true, warn: true }], probe);
      notes.push(...r.notes.filter((n) => n.file in files));
      if (!r.ok) { const bad = compileError(r.notes, files); onNotes?.(notes); for (const c of checks) { tell(c); c.done(bad); } return; }
    }
  } catch (e) { if (!(e instanceof TimeUp)) throw e; for (const c of checks) c.done({ status: 'slow', note: 'The compiler ran out of time. Look for a template or #include that refers to itself.' }); return; }
  onNotes?.(notes);

  // 2. Checks that run the whole program.
  const whole = checks.filter((c) => c.code == null), part = checks.filter((c) => c.code != null);
  if (whole.length) {
    tell(whole[0]);
    const start = sources.some((n) => /\bmain\s*\(/.test(withoutComments(String(texts[n] instanceof Uint8Array ? new TextDecoder().decode(texts[n]) : texts[n]), 'cpp')));
    if (!start) for (const c of whole) { tell(c); c.done({ status: 'error', kind: 'missing', note: 'There is no main function, so there is no program to run.' }); }
    const r = start ? await build(sources.map((source) => ({ source }))) : null;
    if (r) for (const c of whole) { tell(c); c.done(r.ok ? await run(c, r.wasm, c.args) : compileError(r.notes, files)); }
  }
  // 3. Checks that call the student's functions and classes. One build holds them all;
  //    if that fails, each is built alone so one missing function costs one check.
  if (part.length) {
    const direct = headers.length ? [] : sources.filter((n) => n in files);
    const rest = sources.filter((n) => !direct.includes(n));
    const top = '#include <iostream>\n#include <string>\n#include <vector>\n#include <sstream>\n#include <stdexcept>\n#include <iomanip>\n#include <cstdlib>\nextern "C" long long autograder_live_blocks();\n#define main autograder_student_main\n'
      + (headers.length ? headers : direct).map((n) => `#include "${n}"\n`).join('') + '#undef main\n';
    const body = (c, i) => {
      const code = c.code.trim(), single = !/[;{}]/.test(code);
      const lead = '  using std::cout; using std::cin; using std::endl; using std::string; using std::vector;\n  std::cout << std::boolalpha;\n';
      const inner = `#line 1 "check ${i}"\n${single ? `std::cout << (${code}) << '\\n';` : code}\n`;
      return `static void autograder_check_${i}() {\n${lead}${c.leaks === false ? `  long long before = autograder_live_blocks();\n  {\n${inner}  }\n  long long left = autograder_live_blocks() - before;\n  if (left > 0) std::cout << "\\n[" << left << " block" << (left == 1 ? "" : "s") << " of memory never deleted]\\n";\n` : inner}}\n`;
    };
    const units = [...rest.map((source) => ({ source, defines: ['main=autograder_other_main'] })), { source: 'autograder_checks.cpp' }];
    const make = (list) => build(units, { 'autograder_checks.cpp': `${top}${list.map(([c, i]) => body(c, i)).join('')}int main(int, char** v) { switch (std::atoi(v[1])) { ${list.map(([, i]) => `case ${i}: autograder_check_${i}(); break;`).join(' ')} } std::cout.flush(); }\n` });
    // Which checks caused the errors: named directly, or in the "requested here" notes after an error.
    const blame = (found) => {
      const guilty = new Map(); let error = null;
      for (const n of found) {
        if (n.level === 'error') error = n;
        const m = n.file.match(/^check (\d+)$/);
        if (m && error && !guilty.has(+m[1])) guilty.set(+m[1], error);
      }
      return guilty;
    };
    const problem = (first, r) => {
      const bad = compileError(first ? [first] : r.notes, files);
      return !(first?.file in files) ? { ...bad, kind: 'missing', spot: null, note: 'This check could not use your code the way the assignment describes. Check that your names, parameters and return types match exactly.' } : bad;
    };
    let list = part.map((c, i) => [c, i]);
    tell(part[0]);
    while (list.length) {
      const r = await make(list);
      if (r.ok) { for (const [c, i] of list) { tell(c); c.done(await run(c, r.wasm, [String(i)])); } break; }
      const guilty = blame(r.notes);
      if (guilty.size) { list = list.filter(([c, i]) => { if (!guilty.has(i)) return true; c.done(problem(guilty.get(i), r)); return false; }); continue; }
      if (list.length === 1) { list[0][0].done(problem(r.notes.find((n) => n.level === 'error'), r)); break; }
      for (const [c, i] of list) { tell(c); const one = await make([[c, i]]); c.done(one.ok ? await run(c, one.wasm, [String(i)]) : problem(one.notes.find((n) => n.level === 'error'), one)); }
      break;
    }
  }
}

async function sql(plan, files, given, checks, box, tell) {
  for (const c of checks) {
    tell(c);
    const limit = c.limit ?? plan.limit, name = c.file ?? plan.submit[0];
    try {
      const r = await box.call('sql', 'run', { setup: c.setup ?? plan.setup ?? '', script: files[name] ?? '', question: c.question, code: c.code }, { limit: limit * 1000 + 3000 });
      if (r.err?.kind === 'missing') c.done({ status: 'error', kind: 'missing', note: `Nothing is labelled as question ${r.err.message}. Put a comment such as -- Q${r.err.message} on the line above your answer.` });
      else if (r.err) c.done({ status: 'error', kind: r.err.kind, detail: r.err.message, spot: r.err.line ? line(files, { file: name, line: r.err.line }) : null, note: r.err.kind === 'check' ? 'Your script ran, but something this check uses is missing or has a different name, such as a table, column, procedure or function.' : r.err.kind === 'setup' ? 'The setup for this assignment has a mistake. Please tell me.' : '' });
      else if (c.answer) c.done({ status: (await sealTable(c.salt, r.table, c)) === c.answer ? 'passed' : 'failed' });
      else if (!r.table) c.done({ status: c.table === null ? 'passed' : 'failed', note: c.table?.output ? 'Your code ran, but it did not print anything.' : c.table ? 'Your answer ran, but it did not return a table.' : '', table: null });
      else c.done({ status: sameTable(r.table, c.table, c) ? 'passed' : 'failed', table: r.table, note: c.table && !r.table.output !== !c.table.output ? (c.table.output ? 'This check looks at what your code prints with DBMS_OUTPUT.PUT_LINE, and your answer returned a table.' : 'This check looks at the table a query returns, and your answer printed text.') : r.table.output ? (c.table && r.table.count !== c.table.count ? `Your code printed ${r.table.count} line${r.table.count === 1 ? '' : 's'}. It should print ${c.table.count}.` : 'The printed output is different.') : (c.code && r.changed ? `Your answer changed ${r.changed} row${r.changed === 1 ? '' : 's'}. ` : '') + (c.table && r.table.count !== c.table.count ? (c.code ? `After your answer, the result has ${r.table.count} row${r.table.count === 1 ? '' : 's'}. It should have ${c.table.count}.` : `Your answer returns ${r.table.count} row${r.table.count === 1 ? '' : 's'}. It should return ${c.table.count}.`) : c.table && r.table.columns.length !== c.table.columns.length ? `Your answer has ${r.table.columns.length} column${r.table.columns.length === 1 ? '' : 's'}. It should have ${c.table.columns.length}.` : c.ordered && sameTable(r.table, c.table, { ...c, ordered: false }) ? 'The rows are right, but the order is not.' : c.columns && sameTable(r.table, c.table, { ...c, columns: false }) ? 'The values are right, but a column name is not.' : 'The result is different.') });
    } catch (e) { if (!(e instanceof TimeUp)) throw e; c.done(slow(limit)); }
  }
}

// ---- the student's own tests ----
// A C++ test file has a main() that fails an assert, or ends with a number other than 0, when a test fails.
// A Python one has asserts, functions named test_..., or unittest classes.
const RUN_TESTS = `
import unittest as _u
for _n, _f in list(globals().items()):
    if _n.startswith("test") and callable(_f) and not isinstance(_f, type):
        _f()
_r = _u.TestResult()
for _c in list(globals().values()):
    if isinstance(_c, type) and issubclass(_c, _u.TestCase) and _c is not _u.TestCase:
        _u.defaultTestLoader.loadTestsFromTestCase(_c).run(_r)
if _r.failures or _r.errors:
    raise AssertionError((_r.failures + _r.errors)[0][1].strip().splitlines()[-1])
`;
const PRE = 'precondition';
// Runs the tests against one version of the code: { ok } or { ok: false, built, why }.
// `compiled` holds object files when a version is used without its source.
async function trial(plan, files, code, given, box, limit, compiled = {}) {
  const all = { ...code, [plan.tests]: files[plan.tests] };
  try {
    if (plan.language === 'python') {
      const r = await box.call('python', 'run', { files: all, given, main: plan.tests, code: RUN_TESTS }, { limit: limit * 1000, packages: plan.packages });
      if (!r.err) return { ok: true };
      const why = pythonError(r.err, all);
      if (r.err.file === '<check>') why.note = '';
      return { ok: false, built: !['SyntaxError', 'IndentationError', 'TabError', 'ImportError', 'ModuleNotFoundError'].includes(r.err.type), why };
    }
    const plain = (t) => withoutComments(t instanceof Uint8Array ? new TextDecoder().decode(t) : t, 'cpp');
    const everything = { ...given, ...all }, included = new Set(Object.values(everything).flatMap((t) => [...(t instanceof Uint8Array ? new TextDecoder().decode(t) : t).matchAll(/^\s*#\s*include\s*"([^"]+)"/gm)].map((m) => m[1].split('/').pop())));
    const rest = Object.keys(everything).filter((n) => n !== plan.tests && isSource(n) && !included.has(n.split('/').pop()) && !/\bmain\s*\(/.test(plain(everything[n])));
    const b = await box.call('cpp', 'build', { files: everything, units: [plan.tests, ...rest].map((source) => ({ source })), std: plan.std, compiled }, { limit: 90000 });
    if (!b.ok) return { ok: false, built: false, why: compileError(b.notes, all) };
    const r = await box.call('exec', 'run', { wasm: b.wasm, files: given }, { limit: limit * 1000, once: true });
    // An assert that fails outside the test file is a function's own check of its precondition.
    if (r.error && (r.error.message === PRE || (/^an assert failed/.test(r.error.message ?? '') && r.error.file !== plan.tests))) return { ok: false, built: true, pre: true, why: r.error.message === PRE ? { status: 'failed' } : cppFault(r.error, all) };
    if (r.error) return { ok: false, built: true, why: cppFault(r.error, all) };
    return r.exit ? { ok: false, built: true, why: { status: 'failed', detail: `The tests ended with exit code ${r.exit}.` } } : { ok: true };
  } catch (e) { if (!(e instanceof TimeUp)) throw e; return { ok: false, built: true, why: slow(limit) }; }
}
const aTest = (why, plan) => (why.spot?.file === plan.tests ? { ...why, test: true, detail: why.detail === 'AssertionError' ? '' : why.detail?.replace('The program stopped: an assert failed:', 'This was false:') } : why);
const broke = 'Your tests call a function without meeting its precondition. Tests can only use a function the way its comments allow.';
// With plan.versions (C++ only), the correct and buggy versions are compiled copies and students see how many
// bugs they catch. Without it, those versions exist only on the instructor's computer.
async function studentTests(plan, files, given, checks, box, tell) {
  let base;
  for (const c of checks) {
    tell(c);
    if (!(plan.tests in files)) { c.done({ status: 'error', kind: 'missing', note: `${plan.tests} is missing, so there are no tests to run.` }); continue; }
    const go = (code, compiled) => trial(plan, files, code, given, box, c.limit ?? plan.limit, compiled), ready = (v) => go(v.files, Object.fromEntries(Object.entries(v.objects).map(([n, d]) => [n, fromBase64(d)])));
    if (c.testsOn === 'own') {
      const t = await go(codeOnly(plan, files));
      c.done(t.ok ? { status: 'passed' } : !t.built || t.why.status === 'slow' ? t.why : { ...aTest(t.why, plan), status: 'failed', note: t.pre ? broke : 'Your tests fail on your own code, so there is a mistake in one or the other.' });
      continue;
    }
    base ??= await (plan.versions ? ready(plan.versions.solution) : go(plan.testBase));
    if (c.testsOn === 'solution') { c.done(base.ok ? { status: 'passed' } : { ...(base.built ? aTest(base.why, plan) : base.why), status: base.built ? 'failed' : 'error', note: base.pre ? broke : base.built ? 'These tests fail on a correct version. Compare them with what the assignment says.' : 'These tests do not build with a correct version.' }); continue; }
    if (c.testsOn === 'bugs') {
      if (!base.ok) { c.done({ status: 'failed', earned: 0, note: 'Bugs do not count until your tests pass on a correct version.' }); continue; }
      let caught = 0, earned = 0; for (const [i, v] of plan.versions.bugs.entries()) { const t = await ready(v); if (!t.ok && t.built) { caught++; earned += c.worth[i]; } }
      const all = c.worth.length; c.done(caught === all ? { status: 'passed', say: `Your tests caught all ${all}.` } : { status: 'failed', earned, say: `Your tests caught ${caught} of ${all}.`, note: 'Look for a promise in the assignment that no test checks yet.' }); continue;
    }
    if (!base.ok) { c.done({ status: 'failed', note: 'This cannot count until the tests pass on a correct version.' }); continue; }
    const t = await go(c.swap);
    c.done(t.ok ? { status: 'failed', note: 'The tests passed on this version, so they missed the bug.' } : t.built ? { status: 'passed' } : { ...t.why, status: 'error', note: 'The tests do not build with this buggy version. It needs the same classes and functions as the solution.' });
  }
}

// For checks that do not show what they ran: keeps help about the student's own code,
// and leaves out anything that would tell what was tested.
function resultOnly(r, language) {
  if (r.about === 'code') return { status: r.status, note: 'Look at the assignment again for what your code has to use or avoid.' };
  if (r.status === 'passed') return { status: 'passed' };
  // In SQL the query is the student's own, so its result gives nothing away.
  if (r.status === 'failed' && r.table) return { status: 'failed', table: r.table, note: r.note || 'Your answer ran, but the result is different.' };
  if (r.status === 'failed') return { status: 'failed', note: 'Your code ran, but the answer was different.' };
  if (r.status === 'slow' || r.kind === 'syntax' || (r.kind === 'missing' && language !== 'python')) { const { got, table, ...rest } = r; return rest; }
  const out = { status: r.status, kind: r.kind, spot: r.spot, note: r.note }, type = String(r.detail ?? '').split(':')[0];
  if (language === 'python') { if (pythonHelp[type]) out.detail = type; }
  else if (language === 'cpp') out.detail = r.detail?.replace(/(never caught): [\s\S]*/, '$1.');
  else if (r.spot) out.detail = r.detail;
  return out;
}

// Returns { results: { checkId: result }, notes: [compiler warnings] }.
export async function runChecks(plan, files, box, { onCheck, onResult, keep = () => true } = {}) {
  const results = {}, notes = [], all = plan.parts.flatMap((p) => p.checks ?? []).filter(keep), live = [], tests = [], code = codeOnly(plan, files), needed = plan.submit.filter((n) => n !== plan.tests);
  for (const c of all) {
    const done = (r) => { if (c.hidden) r = resultOnly(r, plan.language); results[c.id] = r; onResult?.(c, r); };
    if (c.testsOn) tests.push({ ...c, done });
    else if (needed.every((n) => !(n in code))) done({ status: 'error', kind: 'missing', note: 'No code was submitted.' });
    else if (c.mustUse || c.mustNotUse) {
      const wrong = lookFor(c, code, plan.language);
      if (wrong || (c.code == null && c.expect == null && c.stdin == null && c.question == null)) done(wrong ? { status: 'failed', note: wrong, about: 'code' } : { status: 'passed' });
      else live.push({ ...c, done });
    } else live.push({ ...c, done });
  }
  if (live.length) await { python, cpp, sql }[plan.language]({ ...plan, submit: needed }, code, plan.given ?? {}, live, box, (c) => onCheck?.(c), (n) => notes.push(...n));
  if (tests.length) await studentTests(plan, files, plan.given ?? {}, tests, box, (c) => onCheck?.(c));
  return { results, notes: notes.filter((n) => n.level === 'warning') };
}

// ---- points ----
const round = (x) => Math.round(x * 100) / 100;
export function score(plan, results, manual = {}) {
  const parts = plan.parts.map((p, i) => {
    if (p.manual) return { name: p.name, possible: p.points, earned: manual[i] ?? null, manual: true };
    const checks = p.checks.filter((c) => c.id in results);
    const possible = round(checks.reduce((n, c) => n + c.points, 0));
    let earned = round(checks.reduce((n, c) => n + (results[c.id].status === 'passed' ? c.points : results[c.id].earned ?? 0), 0));
    if (p.allOrNothing && checks.some((c) => results[c.id].status !== 'passed')) earned = 0;
    return { name: p.name, possible, earned, passed: checks.filter((c) => results[c.id].status === 'passed').length, count: checks.length };
  });
  return { parts, earned: round(parts.reduce((n, p) => n + (p.earned ?? 0), 0)), possible: round(parts.reduce((n, p) => n + (p.earned == null ? 0 : p.possible), 0)) }; // parts not graded yet do not count
}
