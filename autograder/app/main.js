// The student page.
import { $, el, plural, points, save, codeBox, resultList, fill } from './page.js';
import { unlock, getStamp, fingerprint, cleanCode, showCode, fromBase64 } from './seal.js';
import { show, standing } from './dates.js';
import { Sandbox, downloadSize } from './sandbox.js';
import { runChecks, score } from './checks.js';
import { makeReceipt, makeCertificate } from './certificate.js';

const door = $('#door'), work = $('#work'), languages = { python: 'Python', cpp: 'C++', sql: 'SQL' };
let plan, code, config = {}, files = {}, results = null, sums = null, box = null, busy = false, saved = true;
const announce = (e, text, bad = false) => { e.textContent = text; e.classList.toggle('bad', bad); };
addEventListener('beforeunload', (e) => { if (!saved) e.preventDefault(); });

// ---- opening an assignment ----
async function open(typed) {
  const said = $('#code-said'), input = $('#code');
  const fail = (text) => { announce(said, text, true); input.setAttribute('aria-invalid', 'true'); door.hidden = false; input.focus(); };
  if (cleanCode(typed).length < 6) return fail('Type the whole code. It has 8 letters and numbers.');
  input.removeAttribute('aria-invalid'); announce(said, 'Opening the assignment…');
  try {
    plan = await unlock(typed, async (id) => { const r = await fetch(new URL(`../assignments/${id}.bin`, import.meta.url), { cache: 'no-cache' }); if (r.status === 404) return null; if (!r.ok) throw new Error(); return new Uint8Array(await r.arrayBuffer()); });
  } catch { return fail('The assignment could not be downloaded. Check your internet connection and try again.'); }
  if (!plan) return fail('That code does not match an assignment. Check it against the worksheet or Blackboard.');
  code = showCode(typed);
  for (const k of Object.keys(plan.given ?? {})) plan.given[k] = fromBase64(plan.given[k]);
  await draw();
}
$('form.code').addEventListener('submit', (e) => { e.preventDefault(); open($('#code').value); });

// ---- the assignment ----
const status = (id) => el('p', { class: 'said', role: 'status', id });
async function draw() {
  const { marked, DOMPurify } = await import('../lib/markdown.js');
  const { zone } = plan, now = new Date().toISOString();
  document.title = `${plan.title}: Autograder`; $('#where').textContent = plan.course ?? '';
  const dates = [plan.early && ['Early', show(plan.early, zone), plan.earlyBonus ? `Adds ${plan.earlyBonus}% of the total points` : ''], plan.due && ['Due', show(plan.due, zone), ''], plan.late && ['Last day', show(plan.late, zone), plan.latePenalty ? `Takes off ${plan.latePenalty}% for each day after the due date` : 'Late work is accepted until then']].filter(Boolean);
  const text = DOMPurify.sanitize(marked.parse(plan.instructions ?? '', { gfm: true }), { RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'video', 'audio'], FORBID_ATTR: ['style', 'id', 'class'] });
  const top = Math.min(6, ...[...text.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => +h.tagName[1])); // headings start at level 3, with none skipped at the top
  for (const h of text.querySelectorAll('h1, h2, h3, h4, h5, h6')) { const n = el('h' + Math.min(6, +h.tagName[1] - top + 3)); n.append(...h.childNodes); h.replaceWith(n); }
  for (const pre of text.querySelectorAll('pre')) pre.replaceWith(codeBox(pre.textContent, { label: 'Example' }));
  for (const t of text.querySelectorAll('table')) { const w = el('div', { class: 'wide', tabIndex: 0, role: 'group', 'aria-label': 'Table' }); t.replaceWith(w); w.append(t); }
  const own = plan.starter ?? {};
  const picker = el('input', { type: 'file', multiple: true, id: 'files', 'aria-describedby': 'files-help' });
  const drop = el('div', { class: 'drop' }, picker, el('label', { class: 'pick', for: 'files' }, `Choose ${plan.submit.length > 1 ? 'files' : 'a file'}`), el('p', { id: 'files-help' }, 'You can also drag and drop here. Adding a file again replaces the earlier one.'));
  picker.addEventListener('change', () => { add([...picker.files]); picker.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); }); drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); });
  fill(work, 
    el('h1', {}, plan.title),
    dates.length ? el('table', {}, el('caption', {}, standing(plan, now).kind === 'closed' ? 'This assignment is no longer accepting work' : 'Dates'), el('thead', {}, el('tr', {}, ['Date', 'When', 'Points'].map((h) => el('th', { scope: 'col' }, h)))), el('tbody', {}, dates.map(([a, b, c]) => el('tr', {}, el('th', { scope: 'row' }, a), el('td', {}, b), el('td', {}, c || 'No change'))))) : null,
    el('section', { 'aria-labelledby': 'h-do' }, el('h2', { id: 'h-do' }, 'Instructions'), el('div', { class: 'instructions' }, text),
      Object.keys(own).length ? [el('h3', {}, 'Files to start from'), el('div', { class: 'actions' }, Object.entries(own).map(([n, d]) => el('button', { type: 'button', class: 'other', on: { click: () => save(n, fromBase64(d), 'application/octet-stream') } }, `Download ${n}`)))] : null),
    el('section', { class: 'step', 'aria-labelledby': 'h-files' }, el('h2', { id: 'h-files' }, '1. Add Your Code'), el('p', {}, `This assignment needs ${plan.submit.length === 1 ? 'one ' + languages[plan.language] + ' file' : plural(plan.submit.length, languages[plan.language] + ' file')}: `, plan.submit.map((n, i) => [i ? ', ' : '', el('code', {}, n)]), '.'), drop, status('files-said'), el('div', { id: 'have' })),
    el('section', { class: 'step', 'aria-labelledby': 'h-run' }, el('h2', { id: 'h-run' }, '2. Run the Checks'), el('p', {}, `The checks run on your device. The first run downloads about ${downloadSize(plan.language)} MB. You can run them as many times as you like.`),
      el('div', { class: 'actions' }, el('button', { type: 'button', class: 'go', id: 'run', on: { click: run } }, 'Run the checks')), el('div', { id: 'meter' }), status('run-said'), el('div', { id: 'results' })),
    el('section', { class: 'step', 'aria-labelledby': 'h-hand' }, el('h2', { id: 'h-hand' }, '3. Submit'), el('p', {}, 'The certificate shows what you submitted and when. Make a new one if you change your code. I grade the latest one you upload.'), form(), el('div', { id: 'review' }), el('div', { id: 'finished', tabIndex: -1 })));
  door.hidden = true; work.hidden = false; history.replaceState(null, '', location.pathname); listFiles();
  $('#main').focus(); scrollTo(0, 0);
}

// ---- files ----
const tidy = (n) => n.toLowerCase().replace(/ ?\(\d+\)(?=\.[^.]+$)/, '').replace(/[-_ ]copy(?=\.)/, '');
async function add(list) {
  const problems = [], added = [];
  for (const f of list) {
    const ext = f.name.split('.').pop().toLowerCase();
    const name = plan.submit.find((n) => n === f.name) ?? plan.submit.find((n) => n.toLowerCase() === tidy(f.name)) ?? (plan.submit.length === 1 && list.length === 1 && plan.submit[0].split('.').pop().toLowerCase() === ext ? plan.submit[0] : null);
    if (!name) { problems.push(`${f.name} is not one of the files this assignment needs.`); continue; }
    if (f.size > 500000) { problems.push(`${f.name} is too large to be a code file.`); continue; }
    const data = new Uint8Array(await f.arrayBuffer());
    if (data.includes(0)) { problems.push(`${f.name} is not a plain text file. Export or save your code as a .${ext} file.`); continue; }
    files[name] = new TextDecoder().decode(data).replace(/\r\n?/g, '\n'); added.push(name === f.name ? name : `${f.name} (as ${name})`);
  }
  if (added.length) { results = sums = null; saved = false; fill($('#results')); fill($('#finished')); announce($('#run-said'), ''); closeReview(); }
  listFiles();
  const absent = plan.submit.filter((n) => !(n in files));
  announce($('#files-said'), [added.length ? `Added ${added.join(' and ')}.` : '', ...problems, absent.length ? `Still needed: ${absent.join(' and ')}.` : 'All files are here.'].filter(Boolean).join(' '), problems.length > 0);
}
function listFiles(at) {
  fill($('#have'), ...Object.entries(files).map(([n, t]) => el('details', {}, el('summary', {}, `View ${n} (${plural(t.replace(/\n$/, '').split('\n').length, 'line')})`), codeBox(t, { label: `${n}, read only`, numbered: true, here: at?.file === n ? at.line : 0 }))));
}

// ---- running ----
const setBusy = (on) => { busy = on; for (const b of [$('#run'), $('#make')]) b?.setAttribute('aria-disabled', on); };
async function run() {
  if (busy) return;
  const said = $('#run-said'), absent = plan.submit.filter((n) => !(n in files));
  if (absent.length) return announce(said, `Add ${absent.join(' and ')} first.`, true);
  setBusy(true); fill($('#results')); closeReview();
  const bar = el('progress', { max: 1, 'aria-label': 'Progress' }); fill($('#meter'), bar);
  try {
    box ??= new Sandbox();
    announce(said, 'Getting ready. The first run takes longer.');
    await box.prepare(plan.language, plan.packages, (done, all) => { bar.max = all; bar.value = Math.min(done, all * 0.98); });
    const total = plan.parts.flatMap((p) => p.checks ?? []).length; let done = 0; bar.max = total; bar.value = 0;
    announce(said, `Running ${plural(total, 'check')}.`);
    const r = await runChecks(plan, files, box, { onResult: () => { bar.value = ++done; } });
    results = r.results; sums = score(plan, results);
    const spot = Object.values(results).find((x) => x.spot?.line)?.spot; listFiles(spot);
    fill($('#results'), el('p', { class: 'sum' }, `${sums.earned} of ${points(sums.possible)}`), ...[plan.hiddenPoints ? el('p', {}, `Another ${points(plan.hiddenPoints)} will be decided after you submit.`) : null,
      ...resultList(plan, results, sums).flat(9), r.notes.length ? el('details', {}, el('summary', {}, `The compiler also gave ${plural(r.notes.length, 'warning')}`), el('ul', {}, r.notes.map((n) => el('li', {}, `${n.file}, line ${n.line}: ${n.message}`)))) : null].filter(Boolean));
    const all = Object.values(results), good = all.filter((x) => x.status === 'passed').length;
    announce(said, good === all.length ? `All ${plural(all.length, 'check')} passed.` : `${good} of ${plural(all.length, 'check')} passed.`);
  } catch (e) { box?.close(); box = null; announce(said, `The checks could not run. ${e.message} You can still submit without running them.`, true); }
  finally { fill($('#meter')); setBusy(false); }
}

// ---- submitting ----
function form() {
  const field = (id, label, hint, props) => el('div', { class: 'field' }, el('label', { for: id }, label), el('p', { class: 'hint', id: id + '-hint' }, hint), el('input', { id, 'aria-describedby': id + '-hint', maxLength: 80, ...props }));
  return el('form', { id: 'who', noValidate: true, on: { submit: (e) => { e.preventDefault(); review(); } } }, field('name', 'Your name', 'As it appears in Blackboard', { autocomplete: 'name' }), field('user', 'Your YSU username', 'The part of your YSU email before the @ sign', { autocomplete: 'username', autocapitalize: 'none', spellcheck: false }), el('div', { class: 'actions' }, el('button', { class: 'go' }, 'Review my submission')), status('who-said'));
}
const closeReview = () => { fill($('#review')); };
function review() {
  const name = $('#name').value.trim().replace(/\s+/g, ' '), user = $('#user').value.trim().toLowerCase().replace(/@.*$/, ''), said = $('#who-said');
  const absent = plan.submit.filter((n) => !(n in files));
  $('#name').toggleAttribute('aria-invalid', false); for (const [id, ok] of [['name', name.length > 1], ['user', /^[a-z0-9._-]{2,}$/.test(user)]]) $('#' + id).setAttribute('aria-invalid', String(!ok));
  if (absent.length) return announce(said, `Add ${absent.join(' and ')} in step 1 first.`, true);
  if (name.length < 2) { announce(said, 'Type your name.', true); return $('#name').focus(); }
  if (!/^[a-z0-9._-]{2,}$/.test(user)) { announce(said, 'Type your YSU username, with no spaces.', true); return $('#user').focus(); }
  announce(said, '');
  const stand = standing(plan, new Date().toISOString());
  const h = el('h3', { tabIndex: -1 }, 'Check these before you finish');
  fill($('#review'), el('div', { class: 'notice' }, h, el('dl', { class: 'facts' }, [['Name', name], ['Username', user], ['Files', Object.keys(files).join(', ')], ['Points', sums ? `${sums.earned} of ${sums.possible} from the checks you can see` : 'You have not run the checks yet'], plan.due && ['Standing', stand.kind === 'closed' ? 'The last day to submit has passed. You can still make a certificate, but it may not count.' : stand.words]].filter(Boolean).map(([a, b]) => [el('dt', {}, a), el('dd', {}, b)])),
    el('div', { class: 'actions' }, el('button', { type: 'button', class: 'go', id: 'make', on: { click: () => finish(name, user) } }, 'Make my certificate'), el('button', { type: 'button', class: 'other', on: { click: () => { closeReview(); $('#name').focus(); } } }, 'Go back and change something'))), status('make-said'));
  h.focus();
}
async function finish(name, user) {
  if (busy) return; setBusy(true);
  const said = $('#make-said'); announce(said, 'Making your certificate…');
  try {
    const list = await Promise.all(plan.submit.map(async (n) => ({ name: n, sha256: await fingerprint(files[n]), text: files[n] })));
    const result = sums ? { earned: sums.earned, possible: sums.possible, parts: sums.parts.map(({ name, earned, possible, manual }) => ({ name, earned, possible, manual })) } : { earned: 0, possible: plan.visiblePoints, unrun: true, parts: [] };
    const receipt = makeReceipt({ plan, code, person: { name, username: user }, files: list, result });
    let stamp = null; if (config.stamp) for (let i = 0; i < 3 && !stamp; i++) stamp = await getStamp(config.stamp, receipt).catch(() => new Promise((r) => setTimeout(() => r(null), 1500)));
    const pdf = await makeCertificate({ receipt, stamp, plan }), file = `${plan.slug}_certificate_${user.replace(/[^a-z0-9]/g, '_')}.pdf`;
    const get = () => save(file, pdf, 'application/pdf');
    get(); saved = true; closeReview();
    const done = $('#finished');
    fill(done, el('div', { class: 'notice' }, el('h3', {}, 'One more step: upload to Blackboard'), el('p', {}, 'Your certificate has been downloaded. You have not submitted until both of these are on Blackboard:'), el('ul', {}, el('li', {}, file), el('li', {}, plan.submit.join(', '))),
      stamp ? el('p', {}, `Time on the certificate: ${show(stamp.time, plan.zone)}.`) : el('p', { class: 'bad' }, 'The time service could not be reached, so the certificate has no signed time. Upload it to Blackboard right away, and Blackboard\u2019s time will be used.'),
      el('div', { class: 'actions' }, el('button', { type: 'button', class: 'other', on: { click: get } }, 'Download the certificate again'))));
    done.focus();
  } catch (e) { announce(said, `The certificate could not be made. ${e.message}`, true); }
  finally { setBusy(false); }
}

// ---- start ----
config = await fetch(new URL('../config.json', import.meta.url), { cache: 'no-cache' }).then((r) => r.json()).catch(() => ({}));
const linked = decodeURIComponent(location.hash.slice(1));
if (linked) { $('#code').value = showCode(linked); door.hidden = false; open(linked); } else door.hidden = false;
addEventListener('hashchange', () => { if (location.hash.length > 5 && (saved || confirm('Open the other assignment? The files you added here will be cleared.'))) { saved = true; location.reload(); } });
