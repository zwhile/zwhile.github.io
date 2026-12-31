// The submission certificate. What counts is the signed record stored inside
// the PDF (receipt + stamp); the printed page is only a readable copy of it.
import { show, standing } from './dates.js';
const NAME = 'submission.json';
const fonts = {};
const font = (n) => (fonts[n] ??= fetch(new URL(`../lib/pdf/${n}.ttf`, import.meta.url)).then((r) => r.arrayBuffer()));

export function makeReceipt({ plan, code, person, files, result, via = 'web page' }) {
  return JSON.stringify({ version: 1, assignment: { slug: plan.slug, title: plan.title, course: plan.course, code }, student: person, files, score: result, via, made: new Date().toISOString(), number: crypto.randomUUID() });
}

export async function makeCertificate({ receipt, stamp, plan }) {
  const { PDFDocument, PDFName, PDFString, PDFNumber, PDFOperator, PDFHexString, rgb, fontkit } = await import('../lib/pdf/pdf.js');
  const r = JSON.parse(receipt), pdf = await PDFDocument.create(); pdf.registerFontkit(fontkit);
  const load = (n) => font(n).then((b) => pdf.embedFont(b, { subset: false, features: { liga: false, clig: false, dlig: false } }));
  const printed = [r.student.name, r.student.username, r.assignment.title, r.assignment.course ?? '', ...r.score.parts.map((p) => p.name), ...r.files.map((f) => f.name)].join('');
  const more = /[\u0100-\u024f\u1e00-\u1eff]/.test(printed) ? [load('text_more')] : [];
  const family = (first) => Promise.all([load(first), ...more]);
  const [plain, bold, caps] = await Promise.all(['text', 'bold', 'caps'].map(family));
  const sets = new Map([plain, bold, caps].map((f) => [f, f.map((x) => new Set(x.getCharacterSet()))]));
  // Each letter is drawn with the first font that has it.
  const runs = (text, family) => { const out = []; for (const ch of String(text).normalize('NFC')) { let i = sets.get(family).findIndex((s) => s.has(ch.codePointAt(0))), c = ch; if (i < 0) { i = 0; c = '?'; } if (out.at(-1)?.i === i) out.at(-1).t += c; else out.push({ i, t: c }); } return out; };
  const width = (text, family, size) => runs(text, family).reduce((n, x) => n + family[x.i].widthOfTextAtSize(x.t, size), 0);

  // --- a tagged document, so screen readers get headings and tables ---
  const cx = pdf.context, root = cx.nextRef(), docRef = cx.nextRef(), kids = [], parents = [];
  let page, y, marks;
  const L = 60, R = 552;
  const newPage = () => { page = pdf.addPage([612, 792]); y = 792 - 54; marks = []; page.node.set(PDFName.of('StructParents'), PDFNumber.of(parents.length)); page.node.set(PDFName.of('Tabs'), PDFName.of('S')); parents.push(marks); };
  const element = (type, parentRef, children, extra = {}) => { const ref = cx.nextRef(); cx.assign(ref, cx.obj({ Type: 'StructElem', S: type, P: parentRef, K: children(ref), ...extra })); return ref; };
  const marked = (type, owner, draw) => { const id = marks.length; page.pushOperators(PDFOperator.of('BDC', [PDFName.of(type), cx.obj({ MCID: id })])); draw(); page.pushOperators(PDFOperator.of('EMC')); marks.push(owner); return cx.obj({ Type: 'MCR', Pg: page.ref, MCID: id }); };
  const decoration = (draw) => { page.pushOperators(PDFOperator.of('BMC', [PDFName.of('Artifact')])); draw(); page.pushOperators(PDFOperator.of('EMC')); };
  const write = (text, x, at, family, size, color = rgb(0, 0, 0)) => { for (const { i, t } of runs(text, family)) { page.drawText(t, { x, y: at, size, font: family[i], color }); x += family[i].widthOfTextAtSize(t, size); } };
  const wrap = (text, family, size, max) => { const lines = ['']; for (let w of String(text).split(/\s+/)) { while (width(w, family, size) > max) { let n = w.length - 1; while (n > 1 && width(w.slice(0, n), family, size) > max) n--; lines.push(w.slice(0, n)); w = w.slice(n); lines.push(''); } const next = lines.at(-1) ? lines.at(-1) + ' ' + w : w; if (width(next, family, size) > max) lines.push(w); else lines[lines.length - 1] = next; } return lines.filter((l, i) => l || !i); };
  const room = (h) => { if (y - h < 54) newPage(); };
  const rule = (thick, color) => decoration(() => page.drawRectangle({ x: L, y: y - thick, width: R - L, height: thick, color }));
  const para = (type, text, family, size, { gap = 8, color, max = R - L } = {}) => { const lines = wrap(text, family, size, max); room(lines.length * size * 1.3); kids.push(element(type, docRef, (ref) => [marked(type, ref, () => { for (const l of lines) { y -= size * 1.3; write(l, L, y + size * 0.25, family, size, color); } })])); y -= gap; };
  const table = (rows, { head, last = false } = {}) => {
    const ref = cx.nextRef(), rowRefs = [];
    const line = (cells, isHead, isLast) => {
      const wrapped = cells.map((c, i) => (i === 1 && !head ? wrap(c, plain, 12, R - L - 150) : wrap(c, plain, 12, i ? 90 : R - L - 110)));
      const h = Math.max(...wrapped.map((w) => w.length)) * 16 + 7; room(h + 4);
      if (isLast) { y -= 2; rule(1.2, rgb(0, 0, 0)); y -= 3; }
      rowRefs.push(element('TR', ref, (tr) => cells.map((c, i) => { const type = isHead || i === 0 ? 'TH' : 'TD'; const family = isHead || isLast || (!head && i === 0) ? bold : plain;
        return element(type, tr, (td) => [marked(type, td, () => wrapped[i].forEach((t, k) => write(t, head && i ? R - width(t, family, 12) : i ? L + 150 : L, y - 14 - k * 16, family, 12)))], type === 'TH' ? { A: { O: 'Table', Scope: isHead ? 'Column' : 'Row' } } : {}); })));
      y -= h; if (isHead) { rule(0.6, rgb(0, 0, 0)); y -= 3; }
    };
    if (head) line(head, true); rows.forEach((x, i) => line(x, false, last && i === rows.length - 1));
    cx.assign(ref, cx.obj({ Type: 'StructElem', S: 'Table', P: docRef, K: rowRefs })); kids.push(ref); y -= 12;
  };

  newPage();
  const when = stamp?.time ?? r.made, stand = standing(plan, when);
  decoration(() => { page.drawRectangle({ x: 0, y: 792 - 66, width: 612, height: 66, color: rgb(0, 0, 0) }); page.drawRectangle({ x: 0, y: 792 - 72, width: 612, height: 6, color: rgb(168 / 255, 11 / 255, 36 / 255) }); });
  kids.push(element('H1', docRef, (ref) => [marked('H1', ref, () => write('Submission Certificate', L, 792 - 43, caps, 27, rgb(1, 1, 1)))]));
  y = 792 - 92;
  para('P', r.student.name, bold, 21, { gap: 0 });
  para('P', `${r.student.username}${r.assignment.course ? `, ${r.assignment.course}` : ''}`, plain, 13, { gap: 12 });
  table([
    ['Assignment', r.assignment.title], ['Assignment code', r.assignment.code],
    ['Submitted', stamp ? `${show(when, plan.zone)}` : `${show(when, plan.zone)}, by this device's clock`],
    ['Standing', plan.due ? stand.words : 'No due date'], ['Certificate number', r.number.slice(0, 13).toUpperCase()],
  ]);
  para('H2', 'Points from the checks you can see', bold, 15, { gap: 4 });
  table([...r.score.parts.map((p) => [p.name, p.manual ? 'graded by hand' : `${p.earned} of ${p.possible}`]), ['Total', `${r.score.earned} of ${r.score.possible}`]], { head: ['Part', 'Points'], last: true });
  if (r.score.unrun) para('P', 'The checks were not run before this was submitted.', plain, 12);
  if (plan.hiddenPoints) para('P', `Another ${plan.hiddenPoints} point${plan.hiddenPoints === 1 ? '' : 's'} will be decided after you submit.`, plain, 12, { gap: 12 });
  para('H2', 'Files', bold, 15, { gap: 4 });
  for (const f of r.files) para('P', `${f.name}, ${f.text.replace(/\n$/, '').split('\n').length} lines`, plain, 12, { gap: 1 });
  y -= 12;
  para('P', 'To finish, upload this certificate and your code to Blackboard.', plain, 12, { gap: 0 });

  cx.assign(docRef, cx.obj({ Type: 'StructElem', S: 'Document', P: root, K: kids }));
  cx.assign(root, cx.obj({ Type: 'StructTreeRoot', K: [docRef], ParentTree: cx.register(cx.obj({ Nums: parents.flatMap((m, i) => [i, m]) })), ParentTreeNextKey: parents.length }));
  pdf.catalog.set(PDFName.of('StructTreeRoot'), root); pdf.catalog.set(PDFName.of('MarkInfo'), cx.obj({ Marked: true })); pdf.catalog.set(PDFName.of('Lang'), PDFString.of('en-US'));
  pdf.setTitle(`${r.assignment.title}: submission certificate`, { showInWindowTitleBar: true }); pdf.setAuthor(r.student.name); pdf.setCreator('Autograder'); pdf.setProducer('Autograder');
  // Stored as an attachment. Every string below is its own object, because encryption changes each one in place.
  const record = cx.register(cx.flateStream(new TextEncoder().encode(JSON.stringify({ receipt, stamp })), { Type: 'EmbeddedFile', Subtype: 'application/json' }));
  const spec = cx.register(cx.obj({ Type: 'Filespec', F: PDFString.of(NAME), UF: PDFHexString.fromText(NAME), EF: { F: record, UF: record }, Desc: PDFHexString.fromText('Submission record'), AFRelationship: 'Data' }));
  pdf.catalog.set(PDFName.of('Names'), cx.obj({ EmbeddedFiles: cx.register(cx.obj({ Names: [PDFString.of(NAME), spec] })) })); pdf.catalog.set(PDFName.of('AF'), cx.obj([spec]));
  await pdf.encrypt({ userPassword: '', ownerPassword: toHex(crypto.getRandomValues(new Uint8Array(24))), permissions: { printing: 'highResolution', copying: true, contentAccessibility: true, modifying: false, annotating: false, fillingForms: false, documentAssembly: false } });
  return pdf.save();
}
const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

// Reads the signed record back out. Returns { receipt, stamp } or null.
export async function readCertificate(data) {
  const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, decodePDFRawStream } = await import('../lib/pdf/pdf.js');
  const pdf = await PDFDocument.load(data, { password: '', updateMetadata: false });
  const names = pdf.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('EmbeddedFiles'), PDFDict)?.lookupMaybe(PDFName.of('Names'), PDFArray);
  const file = names && names.size() > 1 && names.lookup(1, PDFDict).lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'));
  if (!(file instanceof PDFRawStream)) return null;
  const inside = JSON.parse(new TextDecoder().decode(decodePDFRawStream(file).decode()));
  return typeof inside.receipt === 'string' ? inside : null;
}
