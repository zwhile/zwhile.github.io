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
export function codeBox(text, { label, output = false, numbered = false, here } = {}) {
  text = String(text); if (output && text.length > 4000) text = text.slice(0, 4000) + '\n(the rest is not shown)';
  const lines = text.replace(/\n$/, '').split('\n');
  const inner = numbered ? el('code', { class: 'numbered' }, lines.map((l, i) => el('span', { class: i + 1 === here ? 'here' : null }, l))) : el('code', {}, lines.join('\n'));
  return el('div', { class: 'codebox' + (output ? ' output' : ''), tabIndex: 0, role: 'group', 'aria-label': label }, el('pre', {}, inner));
}
export function dataTable(t, caption) {
  const shown = t.rows.slice(0, 50);
  return el('div', { class: 'wide', tabIndex: 0, role: 'group', 'aria-label': caption }, el('table', { class: 'data' }, el('thead', {}, el('tr', {}, t.columns.map((c) => el('th', { scope: 'col' }, c)))),
    el('tbody', {}, shown.map((r) => el('tr', {}, r.map((v) => (v === null ? el('td', { class: 'none' }, 'null') : el('td', {}, v))))))), t.count > shown.length ? el('p', {}, `${t.count - shown.length} more rows are not shown.`) : null);
}
const words = { passed: 'Passed', failed: 'Not yet', error: 'Error', slow: 'Too slow' };
const firstDifference = (a, b) => { const x = a.trimEnd().split('\n'), y = b.trimEnd().split('\n'); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? '').trimEnd() !== (y[i] ?? '').trimEnd()) return i + 1; return 0; };

// One check: its result, what it ran, what it wanted, and what the code did.
export function checkItem(c, r) {
  const good = r.status === 'passed', why = el('div', { class: 'why' });
  if (!good) {
    if (r.spot?.line) why.append(el('p', {}, el('strong', {}, r.kind === 'syntax' ? 'Syntax error' : 'It stopped'), ` on line ${r.spot.line} of ${r.spot.file}`), codeBox(r.spot.text ?? '', { label: `Line ${r.spot.line} of ${r.spot.file}` }));
    if (r.detail) why.append(el('p', {}, r.kind === 'missing' ? 'The compiler said: ' : '', r.detail, r.more > 0 ? ` (and ${plural(r.more, 'more error')} after it)` : ''));
    if (r.note) why.append(el('p', {}, r.note));
    const compile = r.kind === 'syntax' || r.kind === 'missing';
    // A check that hides its code hides the student's output too, since printing can reveal the inputs.
    if (c.hidden && r.status === 'failed' && c.match !== 'pattern' && (c.expect != null || c.table) && !c.resultOnly) why.append(el('p', { class: 'name' }, c.match === 'contains' ? 'Your output should include' : 'Expected output'), c.table ? dataTable(c.table, 'Expected output') : c.expect.trim() ? codeBox(c.expect, { label: 'Expected output', output: true }) : el('p', {}, 'Nothing should be printed.'));
    if (!c.hidden && !compile && c.code) why.append(el('p', { class: 'name' }, 'The check ran:'), codeBox(c.code, { label: 'What the check ran' }));
    if (!c.hidden && !compile && c.stdin) why.append(el('p', { class: 'name' }, 'It typed in:'), codeBox(c.stdin, { label: 'What the check typed in' }));
    if (!c.hidden && r.table && c.table) why.append(el('div', { class: 'pair' }, el('div', { class: 'box' }, el('p', { class: 'name' }, 'Expected result'), dataTable(c.table, 'Expected result')), el('div', { class: 'box' }, el('p', { class: 'name' }, 'Your result'), dataTable(r.table, 'Your result'))));
    else if (!c.hidden && r.got != null && c.expect != null && !compile && c.match !== 'pattern') {
      const at = r.status === 'failed' && ['lines', 'exact', undefined].includes(c.match) ? firstDifference(r.got, c.expect) : 0;
      why.append(el('div', { class: 'pair' }, el('div', { class: 'box' }, el('p', { class: 'name' }, c.match === 'contains' ? 'Your output should include' : 'Expected output'), codeBox(c.expect, { label: 'Expected output', output: true })),
        el('div', { class: 'box' }, el('p', { class: 'name' }, 'Your output'), r.got.trim() ? codeBox(r.got, { label: 'Your output', output: true }) : el('p', {}, 'Nothing was printed.'))));
      if (at && c.expect.trimEnd().includes('\n')) why.append(el('p', {}, `The first difference is on line ${at} of the output.`));
    }
    if (c.hint) why.append(el('p', {}, el('strong', {}, 'Hint: '), c.hint));
  }
  return el('li', {}, el('div', { class: 'line' }, el('span', {}, el('span', { class: 'badge' + (good ? '' : ' not') }, words[r.status]), el('span', { class: 'what' }, c.name)), el('span', { class: 'points' }, `${good ? c.points : 0} of ${points(c.points)}`)), good ? null : why);
}
export function resultList(plan, results, sums, heading = 'h3') {
  return plan.parts.map((p, i) => p.manual ? [el(heading, {}, p.name), el('p', {}, `I grade this part by hand, for up to ${points(p.points)}.`)] : (p.checks ?? []).some((c) => c.id in results) ? [
    el(heading, {}, `${p.name}: ${sums.parts[i].earned} of ${points(sums.parts[i].possible)}`), p.allOrNothing ? el('p', {}, 'Every check in this part must pass to earn its points.') : null,
    el('ul', { class: 'checks', role: 'list' }, p.checks.filter((c) => c.id in results).map((c) => checkItem(c, results[c.id])))] : null);
}
// Replaces what is inside an element, skipping empty pieces.
export function fill(e, ...kids) { e?.replaceChildren(...kids.flat(9).filter((x) => x != null && x !== false && x !== '')); }
