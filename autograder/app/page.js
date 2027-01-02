// Small helpers for building the page. Text is always added as text, never as HTML.
export const $ = (s, from = document) => from.querySelector(s);
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || (v === false && k !== 'spellcheck')) continue;
    if (k === 'on') for (const [n, f] of Object.entries(v)) e.addEventListener(n, f);
    else if (k === 'class') e.className = v;
    else if (k in e && !k.startsWith('aria') && !['list', 'spellcheck'].includes(k)) e[k] = v; else e.setAttribute(k, v === true && !k.startsWith('aria') ? '' : v);
  }
  e.append(...kids.flat(9).filter((x) => x != null && x !== false).map((x) => (x instanceof Node ? x : String(x))));
  return e;
}
export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
export const points = (n) => plural(Math.round(n * 100) / 100, 'point');
export function save(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
export function codeBox(text, { label, output = false, numbered = false, here, first = 1 } = {}) {
  text = String(text); if (output && text.length > 4000) text = text.slice(0, 4000) + '\n(the rest is not shown)';
  const lines = text.replace(/\n$/, '').split('\n');
  const inner = numbered ? el('code', { class: 'numbered' }, lines.map((l, i) => el('span', { class: i + first === here ? 'here' : null }, l))) : el('code', {}, lines.join('\n'));
  if (numbered && first > 1) inner.style.counterReset = `n ${first - 1}`;
  return el('div', { class: 'codebox' + (output ? ' output' : ''), tabIndex: 0, role: 'group', 'aria-label': label }, el('pre', {}, inner));
}
export function dataTable(t, caption) {
  if (t.output) return t.count ? codeBox(t.rows.map((r) => r[0]).join('\n'), { label: caption, output: true }) : el('p', {}, 'Nothing was printed.');
  const shown = t.rows.slice(0, 50);
  return el('div', { class: 'wide', tabIndex: 0, role: 'group', 'aria-label': caption }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, t.columns.map((c) => el('th', { scope: 'col' }, c)))),
    el('tbody', {}, shown.map((r) => el('tr', {}, r.map((v) => (v === null ? el('td', { class: 'none' }, 'null') : el('td', {}, v))))))), t.count > shown.length ? el('p', {}, `${t.count - shown.length} more rows are not shown.`) : null);
}
const words = { passed: 'Passed', failed: 'Not passed', error: 'Error', slow: 'Too slow', skipped: 'Not run' };
const firstDifference = (a, b) => { const x = a.trimEnd().split('\n'), y = b.trimEnd().split('\n'); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? '').trimEnd() !== (y[i] ?? '').trimEnd()) return i + 1; return 0; };

// A line of the student's code with the two lines above it.
export function codeLines(source, spot) {
  const all = source.split('\n'), first = Math.max(1, spot.line - 2);
  return codeBox(all.slice(first - 1, spot.line).join('\n'), { label: `Lines ${first} to ${spot.line} of ${spot.file}`, numbered: true, first, here: spot.line });
}
// Where the error is. A compiler names the line where it gave up, so the mistake is there or above.
export function errorPlace(r, files, goTo) {
  const { spot } = r, source = files?.[spot.file];
  return [
    el('p', { class: 'name' }, r.test ? `A test failed at line ${spot.line} of ${spot.file}.` : r.unclosed ? `Syntax error: the end of ${spot.file} came before a closing brace.` : r.kind === 'syntax' ? `Syntax error near line ${spot.line} of ${spot.file}` : `Your code stopped at line ${spot.line} of ${spot.file}.`),
    source != null ? codeLines(source, spot) : codeBox(spot.text ?? '', { label: `Line ${spot.line} of ${spot.file}` }),
    r.unclosed ? el('p', {}, `The brace opened on line ${spot.line} has no match. The missing one could belong to any block after it.`) : r.kind === 'syntax' ? el('p', {}, 'The mistake is probably on this line or the one above it, but it can be earlier.') : r.test ? null : el('p', {}, 'The cause may be earlier in your code.'),
    goTo ? el('div', { class: 'actions' }, el('button', { type: 'button', class: 'other', on: { click: () => goTo(spot) } }, `Edit line ${spot.line}`)) : null,
  ];
}

const hint = (text) => el('details', { class: 'hint' }, el('summary', {}, Array.isArray(text) ? 'Hints' : 'Hint'), Array.isArray(text) ? el('ul', {}, text.map((t) => el('li', {}, t))) : el('p', {}, text));
// Checks on the student's tests that only run during grading.
export const laterList = (checks) => el('ul', { class: 'checks', role: 'list' }, checks.map((c) => el('li', {}, el('div', { class: 'line' }, el('span', { class: 'what' }, c.name), el('span', { class: 'points' }, points(c.points))), c.hint ? hint(c.hint) : null)));
// One check: its result, what it ran, what it wanted, and what the code did.
export function checkItem(c, r, { files, goTo } = {}) {
  const good = r.status === 'passed', why = el('div', { class: 'why' });
  if (r.say) why.append(el('p', { class: 'name' }, r.say));
  if (!good && r.status !== 'skipped') {
    if (r.spot?.line) why.append(...errorPlace(r, files, goTo).filter(Boolean));
    if (r.detail) why.append(el('p', {}, ['missing', 'syntax'].includes(r.kind) ? 'Message: ' : '', r.detail, r.more > 0 ? ` (and ${plural(r.more, 'more error')} after it)` : ''));
    if (r.note) why.append(el('p', {}, r.note));
    const compile = r.kind === 'syntax' || r.kind === 'missing';
    // A check that hides its code hides the student's output too, since printing can reveal the inputs.
    const both = r.table && c.table && !c.resultOnly;
    if (c.hidden && !both && r.status === 'failed' && c.match !== 'pattern' && (c.expect != null || c.table) && !c.resultOnly) why.append(el('p', { class: 'name' }, c.match === 'contains' ? 'Your output should include' : 'Expected output'), c.table ? dataTable(c.table, 'Expected output') : c.expect.trim() ? codeBox(c.expect, { label: 'Expected output', output: true }) : el('p', {}, 'Nothing should be printed.'));
    if (!c.hidden && !compile && c.code) why.append(el('p', { class: 'name' }, 'Code the check ran'), codeBox(c.code, { label: 'What the check ran' }));
    if (!c.hidden && !compile && c.stdin) why.append(el('p', { class: 'name' }, 'Input'), codeBox(c.stdin, { label: 'What the check typed in' }));
    if (both) why.append(el('div', { class: 'pair' }, el('div', { class: 'box' }, el('p', { class: 'name' }, c.code ? 'Result after a correct answer' : 'Expected result'), dataTable(c.table, 'Expected result')), el('div', { class: 'box' }, el('p', { class: 'name' }, c.code ? 'Result after your answer' : 'Your result'), dataTable(r.table, 'Your result'))));
    else if (!c.hidden && r.got != null && c.expect != null && !compile && c.match !== 'pattern') {
      const at = r.status === 'failed' && ['lines', 'exact', undefined].includes(c.match) ? firstDifference(r.got, c.expect) : 0;
      why.append(el('div', { class: 'pair' }, el('div', { class: 'box' }, el('p', { class: 'name' }, c.match === 'contains' ? 'Your output should include' : 'Expected output'), codeBox(c.expect, { label: 'Expected output', output: true })),
        el('div', { class: 'box' }, el('p', { class: 'name' }, 'Your output'), r.got.trim() ? codeBox(r.got, { label: 'Your output', output: true }) : el('p', {}, 'Nothing was printed.'))));
      if (at && c.expect.trimEnd().includes('\n')) why.append(el('p', {}, `The first difference is on line ${at} of the output.`));
    }
    if (c.hint && !compile) why.append(hint(c.hint));
  }
  return el('li', {}, el('div', { class: 'line' }, el('span', {}, el('span', { class: 'badge' + (good ? '' : ' not') }, words[r.status]), el('span', { class: 'what' }, c.name)), el('span', { class: 'points' }, `${good ? c.points : Math.round((r.earned ?? 0) * 100) / 100} of ${points(c.points)}`)), why.childNodes.length ? why : null);
}
export function resultList(plan, results, sums, { heading = 'h3', ...more } = {}) {
  return plan.parts.map((p, i) => p.manual ? [el(heading, {}, p.name), el('p', {}, `I grade this part by hand. It is worth ${points(p.points)}.`)] : (p.checks ?? []).some((c) => c.id in results) ? [
    el(heading, {}, `${p.name}: ${sums.parts[i].earned} of ${points(sums.parts[i].possible)}`), p.allOrNothing ? el('p', {}, 'Every check in this part must pass to earn its points.') : null,
    el('ul', { class: 'checks', role: 'list' }, p.checks.filter((c) => c.id in results).map((c) => checkItem(c, results[c.id], more)))] : null);
}
// Replaces what is inside an element, skipping empty pieces.
export function fill(e, ...kids) { e?.replaceChildren(...kids.flat(9).filter((x) => x != null && x !== false && x !== '')); }
