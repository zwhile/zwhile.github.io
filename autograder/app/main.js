// The student page.
import { $, el, plural, points, save, resultList, laterList, errorPlace, fill } from './page.js';
import { unlock, cleanCode, showCode, fromBase64 } from './seal.js';
import { show, standing, timeLeft, deadlines } from './dates.js';
import { Sandbox, downloadSize } from './sandbox.js';
import { runChecks, score, missingNames } from './checks.js';

const door = $('#door'), work = $('#work'), languages = { python: 'Python', cpp: 'C++', sql: 'SQL' };
let plan, box = null, busy = false, results = null;
let files = {};           // needed name -> code, edits included
let uploaded = {};        // needed name -> code as it was added
let addedAs = {};         // needed name -> the name the file had
let waiting = [];         // added files whose names do not match
let unsaved = new Set();  // files edited here and not downloaded since
let arrived = {};         // needed name -> when its file was added and what changed
let accepted = '';        // problems the student chose to run with
const announce = (e, text, bad = false) => { e.textContent = text; e.classList.toggle('bad', bad); };
const list = (words) => words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
const button = (text, click, kind = 'other') => el('button', { type: 'button', class: kind, on: { click } }, text);
// How many lines students may change on the page. 0 turns the editor off.
const editLimit = () => plan.edits ?? (plan.language === 'sql' ? 0 : 10);
const status = (id) => el('p', { class: 'said', role: 'status', id });
const absent = () => plan.submit.filter((n) => !(n in files));
addEventListener('beforeunload', (e) => { if (unsaved.size) e.preventDefault(); });

// ---- opening an assignment ----
async function open(typed) {
  const said = $('#code-said'), input = $('#code');
  const fail = (text) => { announce(said, text, true); input.setAttribute('aria-invalid', 'true'); door.hidden = false; input.focus(); };
  if (cleanCode(typed).length < 6) return fail('Type the whole code. It has 8 letters and numbers.');
  input.removeAttribute('aria-invalid'); announce(said, 'Opening the assignment…');
  try {
    plan = await unlock(typed, async (id) => { const r = await fetch(new URL(`../assignments/${id}.bin`, import.meta.url), { cache: 'no-cache' }); if (r.status === 404) return null; if (!r.ok) throw new Error(); return new Uint8Array(await r.arrayBuffer()); });
  } catch { return fail('The assignment could not be downloaded. Check your internet connection and try again.'); }
  if (!plan) return fail('That code does not match an assignment. Check it against Blackboard.');
  for (const k of Object.keys(plan.given ?? {})) plan.given[k] = fromBase64(plan.given[k]);
  draw();
}
$('form.code').addEventListener('submit', (e) => { e.preventDefault(); open($('#code').value); });

// ---- the assignment ----
function draw() {
  const later = plan.parts.flatMap((p) => p.later ?? []);
  document.title = `${plan.title}: Autograder`; $('#where').textContent = plan.course ?? '';
  const picker = el('input', { type: 'file', multiple: true, id: 'files', 'aria-describedby': 'files-help' });
  const drop = el('div', { class: 'drop' }, picker, el('label', { class: 'pick', for: 'files' }, `Choose ${plan.submit.length > 1 ? 'files' : 'a file'}`), el('p', { id: 'files-help' }, 'You can also drag and drop here. Adding a file again replaces the earlier one.'));
  picker.addEventListener('change', () => { add([...picker.files]); picker.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); }); drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); });
  const more = [plan.hiddenPoints ? `These are not the only checks. I run others when I grade, worth ${points(plan.hiddenPoints)}, so test your code with your own examples too.` : null, later.length ? `I also run your tests in ${plan.tests} on other versions of the code when I grade. Those checks are listed below.` : null, `The first run downloads about ${downloadSize(plan.language)} MB. Your code runs on this device.`];
  fill(work, el('h1', {}, plan.title), plan.due ? dateTable() : null,
    el('section', { class: 'step', 'aria-labelledby': 'h-files' }, el('h2', { id: 'h-files' }, '1. Code files'), el('p', {}, `This assignment needs ${plan.submit.length === 1 ? `one ${languages[plan.language]} file` : plural(plan.submit.length, 'file')}: `, plan.submit.map((n, i) => [i ? ', ' : '', el('code', {}, n)]), '.'), drop, status('files-said'), el('div', { id: 'have' }), el('div', { id: 'issues' })),
    el('section', { class: 'step', 'aria-labelledby': 'h-run' }, el('h2', { id: 'h-run' }, '2. Checks'), more.filter(Boolean).map((t) => el('p', {}, t)),
      el('div', { class: 'actions' }, el('button', { type: 'button', class: 'go', id: 'run', on: { click: () => run() } }, 'Run the checks')), el('div', { id: 'before', tabIndex: -1 }), el('div', { id: 'meter' }), status('run-said'), el('div', { id: 'results' }), el('div', { id: 'editors', hidden: true }),
      later.length ? [el('h3', {}, 'Checks on your tests'), el('p', {}, `I run ${plan.tests} on a correct version and on versions with a bug. Good tests pass on the correct one and fail on the others.`), laterList(later)] : null),
    el('section', { class: 'step', 'aria-labelledby': 'h-hand' }, el('h2', { id: 'h-hand' }, '3. Blackboard submission (required)'), el('p', {}, 'You must upload your final code to Blackboard. This page does not submit anything, and I can only grade what is on Blackboard.'), el('div', { id: 'final', 'aria-live': 'polite' })));
  door.hidden = true; work.hidden = false; history.replaceState(null, '', location.pathname); refreshDates(); listFiles(); drawFinal();
  $('#main').focus(); scrollTo(0, 0);
}

// ---- deadlines ----
function dateTable() {
  return el('table', { class: 'dates' }, el('caption', {}, 'Deadlines'), el('thead', {}, el('tr', {}, ['Deadline', 'Date', 'Grade'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, deadlines(plan).map(([key, name, date, grade]) => el('tr', { id: `row-${key}` }, el('th', { scope: 'row' }, name, el('span', { class: 'now', hidden: true }, 'Current')), el('td', {}, show(date, plan.zone), el('p', { class: 'left' })), el('td', {}, el('span', { class: 'usual' }, grade), el('p', { class: 'left' }))))),
    el('tfoot', {}, el('tr', { id: 'row-closed', hidden: true }, el('td', { colSpan: 3 }, 'The last day to submit has passed. You can still run the checks.'))));
}
function refreshDates() {
  if (!plan?.due) return;
  const now = new Date().toISOString(), at = standing(plan, now), put = (e, text) => { if (e.textContent !== text) e.textContent = text; };
  for (const [key] of deadlines(plan)) {
    const row = $(`#row-${key}`), here = at.row === key, [when, grade] = row.querySelectorAll('.left');
    row.classList.toggle('current', here); $('.now', row).hidden = !here;
    const late = here && key === 'late';
    put(when, here ? `${timeLeft(late ? plan.lateDays.at(-1).until : at.until, now)} left` : '');
    put(grade, late ? `${at.next != null ? `Drops to ${at.next}% in ${timeLeft(at.until, now)}.` : 'This is the last day.'}` : '');
    if (key === 'late') put($('.usual', row), late ? `If you submit now, your grade is capped at ${at.cap}%.` : deadlines(plan).find((d) => d[0] === 'late')[3]);
  }
  $('#row-closed').hidden = at.kind !== 'closed';
}
setInterval(refreshDates, 15000); document.addEventListener('visibilitychange', refreshDates);

// ---- files ----
const ending = (n) => n.split('.').pop().toLowerCase();
async function add(chosen) {
  const problems = [], good = [], news = new Set();
  for (const f of chosen) {
    if (f.size > 500000) { problems.push(`${f.name} is too large to be a code file.`); continue; }
    const data = new Uint8Array(await f.arrayBuffer());
    if (data.includes(0)) { problems.push(`${f.name} is not a plain text file. Save your code as plain text and add it again.`); continue; }
    const text = new TextDecoder().decode(data).replace(/\r\n?/g, '\n');
    if (plan.submit.includes(f.name)) { if (!mayReplace(f.name)) { problems.push(`Kept the ${f.name} you changed on this page.`); continue; } problems.unshift(use(f.name, text, f.name)); good.push(f.name); news.add(f.name); }
    else if (plan.submit.some((n) => ending(n) === ending(f.name))) waiting = [...waiting.filter((w) => w.name !== f.name), { name: f.name, text }];
    else problems.push(`${f.name} was left out, because this assignment does not need it.`);
  }
  // A file left over after every needed one arrived is an extra, unless it could be a newer copy.
  if (good.length && !absent().length) { const extra = waiting.filter((w) => chosen.some((f) => f.name === w.name)); if (extra.length) problems.push(`${list(extra.map((w) => w.name))} ${extra.length > 1 ? 'were' : 'was'} left out. This assignment needs only ${list(plan.submit)}.`); waiting = waiting.filter((w) => !extra.includes(w)); }
  const bad = problems.length > good.length; changed(problems, bad, news);
}
// Lines of the new version that differ, and how many old lines are gone.
function compareLines(before, after) {
  let a = before.replace(/\n$/, '').split('\n'), b = after.replace(/\n$/, '').split('\n'), skip = 0;
  while (skip < a.length && skip < b.length && a[skip] === b[skip]) skip++;
  a = a.slice(skip); b = b.slice(skip); while (a.length && b.length && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); }
  if (a.length * b.length > 4e6) return null;
  const same = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) same[i][j] = a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  const fresh = []; let i = 0, j = 0;
  while (j < b.length) { if (i < a.length && a[i] === b[j]) { i++; j++; } else if (i < a.length && same[i + 1][j] >= same[i][j + 1]) i++; else fresh.push(skip + ++j); }
  const gone = a.length - same[0][0], added = fresh.length, edits = Math.min(gone, added);
  return { edits, added: added - edits, removed: gone - edits, at: fresh };
}
function describe(d) {
  if (!d) return 'Many lines changed.';
  const parts = [d.edits && `${plural(d.edits, 'line')} changed`, d.added && `${plural(d.added, 'line')} added`, d.removed && `${plural(d.removed, 'line')} removed`].filter(Boolean);
  if (!parts.length) return 'No lines changed.';
  return `${list(parts)}${d.at.length && d.at.length <= 6 ? ` (see line${d.at.length > 1 ? 's' : ''} ${list(d.at.map(String))})` : ''}.`;
}
const mayReplace = (name) => !unsaved.has(name) || confirm(`You changed ${name} on this page and have not downloaded it. Replace it with this file?`);
// Takes a file in and says what happened.
function use(name, text, from) {
  const before = files[name], time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }), what = before == null ? '' : before === text ? 'It is the same as the version you had.' : describe(compareLines(before, text));
  put(name, text, from); arrived[name] = { time, what, again: before != null };
  return `${before == null ? 'Added' : 'Replaced'} ${from === name ? name : before == null ? `${from} as ${name}` : `${name} with ${from}`}. ${what}`.trim();
}
function put(name, text, from) { files[name] = uploaded[name] = text; addedAs[name] = from; unsaved.delete(name); }
function changed(words = [], bad = false, news) {
  results = null; fill($('#results')); fill($('#before')); announce($('#run-said'), ''); $('#editors').hidden = true;
  listFiles(news); drawEditors(); drawFinal();
  announce($('#files-said'), words.filter(Boolean).join(' '), bad);
}
const nameProblem = (r) => r.kind === 'answer' ? `No answer is labelled ${r.name}. Put the comment -- ${r.name} on the line above it.` : `There is no ${r.kind} called ${r.name}.${r.close ? ` Your code has ${r.close}, and capital letters count.` : ''}`;
function listFiles(news) {
  const lines = (t) => plural(t.replace(/\n$/, '').split('\n').length, 'line');
  fill($('#have'), Object.keys(files).length ? el('ul', { class: 'have' }, plan.submit.map((n) => el('li', { class: news?.has(n) ? 'fresh' : null }, el('code', {}, n), n in files ? [`: ${lines(files[n])}${addedAs[n] !== n ? ` (from ${addedAs[n]})` : ''}`, el('span', { class: 'got' }, `${arrived[n].again ? 'Replaced' : 'Added'} at ${arrived[n].time}`)] : ': missing'))) : null);
  const names = Object.keys(files).length && !absent().length ? missingNames(plan, files) : [];
  fill($('#issues'), waiting.map((w) => {
    const fits = plan.submit.filter((n) => ending(n) === ending(w.name)), open = fits.filter((n) => !(n in files));
    return el('div', { class: 'notice' }, el('p', {}, el('code', {}, w.name), ` does not match a file name in this assignment. ${open.length ? '' : `You already added ${list(fits)}.`}`),
      el('div', { class: 'actions' }, (open.length ? open : fits).map((n) => button(`${n in files ? 'Replace' : 'Use it as'} ${n}`, () => { waiting = waiting.filter((x) => x !== w); if (!mayReplace(n)) return listFiles(); changed([use(n, w.text, w.name)], false, new Set([n])); $('#run').focus(); })), button('Leave it out', () => { waiting = waiting.filter((x) => x !== w); listFiles(); announce($('#files-said'), `${w.name} was left out.`); $('#files').focus(); })));
  }), names.length ? el('div', { class: 'notice' }, el('p', {}, 'Your code is missing something this assignment asks for:'), el('ul', {}, names.map((r) => el('li', {}, nameProblem(r))))) : null);
}

// ---- running ----
const setBusy = (on) => { busy = on; $('#run')?.setAttribute('aria-disabled', on); };
function ready() {
  const said = $('#run-said'), missing = absent(), names = missing.length ? [] : missingNames(plan, files), problems = [...waiting.map((w) => `${w.name} does not match a needed file name.`), ...missing.map((n) => `${n} is missing.`), ...names.map(nameProblem)], key = problems.join('\n');
  fill($('#before'));
  if (missing.length === plan.submit.length) { announce(said, waiting.length ? `Choose what to do with ${list(waiting.map((w) => w.name))} first.` : `Add ${list(missing)} first.`, true); return false; }
  if (!problems.length || key === accepted) return true;
  announce(said, '');
  fill($('#before'), el('div', { class: 'notice' }, el('p', {}, 'Some checks will probably fail:'), el('ul', {}, problems.map((p) => el('li', {}, p))), el('div', { class: 'actions' }, button('Run anyway', () => { accepted = key; run(); }), button('Change my files', () => { fill($('#before')); $('#files').focus(); }))));
  $('#before').focus(); return false;
}
async function run() {
  if (busy || !ready()) return;
  const said = $('#run-said');
  setBusy(true); fill($('#results'));
  const bar = el('progress', { max: 1, 'aria-label': 'Progress' }); fill($('#meter'), bar);
  try {
    box ??= new Sandbox();
    announce(said, 'Getting ready. The first run takes longer.');
    await box.prepare(plan.language, plan.packages, (done, all) => { bar.max = all; bar.value = Math.min(done, all * 0.98); });
    const total = plan.parts.flatMap((p) => p.checks ?? []).length; let done = 0; bar.max = total; bar.value = 0;
    announce(said, `Running ${plural(total, 'check')}.`);
    const ran = { ...files }, r = await runChecks(plan, ran, box, { onResult: () => { bar.value = ++done; } });
    results = r.results; drawResults(r.notes, ran);
    const all = Object.values(results), good = all.filter((x) => x.status === 'passed').length;
    announce(said, good === all.length ? `All ${plural(all.length, 'check')} passed.` : `${good} of ${plural(all.length, 'check')} passed.`);
  } catch (e) { box?.close(); box = null; announce(said, `The checks could not run. ${e.message} You still need to submit your code to Blackboard.`, true); }
  finally { fill($('#meter')); setBusy(false); $('#editors').hidden = false; }
}
function drawResults(notes, ran) {
  const sums = score(plan, results), all = Object.values(results), first = all[0];
  // One syntax error stops everything, so it is shown once.
  const stopped = plan.language !== 'sql' && first?.kind === 'syntax' && all.every((r) => r.kind === 'syntax' && r.detail === first.detail && r.spot?.line === first.spot?.line);
  const shown = stopped ? Object.fromEntries(Object.keys(results).map((k) => [k, { status: 'skipped' }])) : results;
  const byHand = plan.parts.filter((p) => p.manual).reduce((n, p) => n + p.points, 0);
  const rest = [plan.hiddenPoints && `${points(plan.hiddenPoints)} from checks that are not shown here`, plan.testPoints && `${points(plan.testPoints)} from the checks on your tests`, byHand && `${points(byHand)} that I grade by hand`].filter(Boolean);
  fill($('#results'), el('p', { class: 'sum' }, `${sums.earned} of ${points(sums.possible)} on these checks`), rest.length ? el('p', {}, `This is not your final grade. There are also ${list(rest)}.`) : null,
    stopped ? el('div', { class: 'notice' }, first.spot?.line ? errorPlace(first, ran, editLimit() ? goTo : null) : el('p', {}, 'Your code did not compile.'), el('p', {}, `Message: ${first.detail}${first.more > 0 ? ` (and ${plural(first.more, 'more error')} after it)` : ''}`), first.note ? el('p', {}, first.note) : null, el('p', {}, 'No checks can run until this is fixed.')) : null,
    resultList(plan, shown, sums, { files: ran, goTo: editLimit() ? goTo : null }), notes.length ? el('details', {}, el('summary', {}, `Compiler warnings (${notes.length})`), el('ul', {}, notes.map((n) => el('li', {}, `${n.file}, line ${n.line}: ${n.message}`)))) : null);
}

// ---- small changes on the page ----
const download = (n) => { save(n, files[n], 'text/plain'); unsaved.delete(n); drawFinal(); };
function drawEditors() {
  if (!Object.keys(files).length) return fill($('#editors'));
  const most = editLimit();
  if (!most) return fill($('#editors'), el('p', {}, 'To fix your code, change it in your own editor and test it there. Then add the file again.'));
  fill($('#editors'), el('h3', {}, 'Your code'), el('p', {}, `You can change up to ${plural(most, 'line')} here and run the checks again. For anything bigger, use your own editor and add the file again. The file on your device does not change, so download your new version when you finish.`),
    plan.submit.filter((n) => n in files).map((n, i) => {
      const gutter = el('pre', { class: 'gutter', 'aria-hidden': 'true' }), area = el('textarea', { id: `edit-${i}`, class: 'code', spellcheck: false, autocomplete: 'off', autocapitalize: 'none', wrap: 'off', value: files[n] });
      const count = () => { const k = area.value.split('\n').length; if (gutter.childElementCount !== k) fill(gutter, Array.from({ length: k }, (_, j) => el('span', {}, j + 1))); area.rows = Math.min(Math.max(k, 6), 24); };
      area.addEventListener('scroll', () => { gutter.scrollTop = area.scrollTop; });
      const tally = el('p', { role: 'status' }), edits = (t) => { const d = compareLines(uploaded[n], t); return d ? d.edits + d.added + d.removed : Infinity; };
      const show = (full) => { const k = edits(files[n]), text = full ? `That would change more than ${plural(most, 'line')}. Make bigger changes in your own editor, then add the file again.` : k ? `${k} of ${plural(most, 'line')} changed.` : ''; if (tally.textContent !== text) tally.textContent = text; };
      for (const kind of ['paste', 'drop']) area.addEventListener(kind, (e) => { e.preventDefault(); tally.textContent = 'Pasting is turned off here. Paste into your own editor, then add the file again.'; });
      for (const kind of ['copy', 'cut']) area.addEventListener(kind, (e) => { e.preventDefault(); tally.textContent = 'Copying is turned off here. Use the download button to keep your changes.'; });
      let caret = 0; area.addEventListener('beforeinput', () => { caret = area.selectionStart; });
      area.addEventListener('input', () => { if (edits(area.value) > most) { const top = area.scrollTop; area.value = files[n]; area.setSelectionRange(caret, caret); area.scrollTop = top; return show(true); } files[n] = area.value; show(); if (area.value === uploaded[n]) unsaved.delete(n); else unsaved.add(n); count(); listFiles(); drawFinal(); if (results) announce($('#edit-said'), 'These results are for the code before your change. Run the checks again to update them.'); });
      count();
      return el('div', { class: 'field' }, el('label', { for: `edit-${i}` }, n), el('div', { class: 'editor' }, gutter, area), tally, el('div', { class: 'actions' }, button(`Download ${n}`, () => download(n)), button(`Undo changes to ${n}`, () => { if (files[n] === uploaded[n] || !confirm(`Go back to the ${n} you added?`)) return; files[n] = uploaded[n]; unsaved.delete(n); area.value = files[n]; show(); count(); listFiles(); drawFinal(); })));
    }), el('div', { class: 'actions' }, button('Run the checks again', () => { announce($('#edit-said'), ''); $('#h-run').scrollIntoView(); run(); }, 'go')), status('edit-said'));
}
function goTo(spot) {
  const i = plan.submit.filter((n) => n in files).indexOf(spot.file), area = $(`#edit-${i}`); if (!area) return;
  const rows = area.value.split('\n'), from = rows.slice(0, spot.line - 1).reduce((n, l) => n + l.length + 1, 0);
  $('#editors').hidden = false; area.focus(); area.setSelectionRange(from, from + (rows[spot.line - 1]?.length ?? 0));
  area.scrollTop = Math.max(0, (spot.line - 4) * parseFloat(getComputedStyle(area).lineHeight)); area.scrollIntoView({ block: 'center' });
}

// ---- what to upload ----
function drawFinal() {
  const edited = [...unsaved], renamed = Object.keys(files).filter((n) => addedAs[n] !== n && !unsaved.has(n));
  const text = JSON.stringify([edited, renamed]); if ($('#final').dataset.now === text) return; $('#final').dataset.now = text;
  fill($('#final'), el('p', {}, 'Upload ', plan.submit.map((n, i) => [i ? ', ' : '', el('code', {}, n)]), '. If you change your code later, upload it again. I grade the latest one.'),
    edited.length ? el('div', { class: 'notice' }, el('p', {}, `You changed ${list(edited)} on this page. Download the new version and upload that one.`), el('div', { class: 'actions' }, edited.map((n) => button(`Download ${n}`, () => download(n))))) : null,
    renamed.length ? el('div', { class: 'notice' }, renamed.map((n) => el('p', {}, `Your file is named ${addedAs[n]}, but Blackboard needs ${n}. Rename it, or download it here with the right name.`)), el('div', { class: 'actions' }, renamed.map((n) => button(`Download ${n}`, () => download(n))))) : null);
}

// ---- copying ----
// This discourages copying; it cannot prevent screenshots. The editor has its own rules.
const typing = (t) => t instanceof Element && t.closest('textarea, #code');
for (const kind of ['copy', 'cut']) document.addEventListener(kind, (e) => {
  if (typing(e.target)) return;
  e.preventDefault(); document.querySelector('.no-copy')?.remove(); document.body.append(el('p', { class: 'no-copy', role: 'status' }, 'Copying is turned off on this page.'));
});
document.addEventListener('dragstart', (e) => { if (!typing(e.target)) e.preventDefault(); });
for (const kind of ['pointerdown', 'keydown']) document.addEventListener(kind, (e) => { if (!e.ctrlKey && !e.metaKey) document.querySelector('.no-copy')?.remove(); });

// ---- start ----
const linked = decodeURIComponent(location.hash.slice(1));
door.hidden = false;
if (linked) { $('#code').value = showCode(linked); open(linked); }
addEventListener('hashchange', () => { if (location.hash.length > 5 && (!unsaved.size || confirm('Open the other assignment? The changes you made here will be lost.'))) { unsaved.clear(); location.reload(); } });
