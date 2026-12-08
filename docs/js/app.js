// app.js: the builder page. Everything runs locally; there is no server to talk to.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { pdfText, parseReportText, ISSUER_NAME } from './parse.js';
import { accountsFor, questionsFor, buildData, render, readSavedAnswers } from './build.js';
import { CATALOG } from './catalog.js';
import template from './template.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const $ = s => document.querySelector(s);
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}
const today = () => new Date().toLocaleDateString('sv'); // YYYY-MM-DD, local time
const BUREAU = { EX: 'Experian', EQ: 'Equifax', TU: 'TransUnion' };
const fmtDate = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
const fmtMonth = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';
const usd = n => n == null ? '' : '$' + Number(n).toLocaleString('en-US');

// ---------------- state (memory only) ----------------
let people, files, answers;
function reset() {
  people = [{ key: 'p1', name: '' }];
  files = { p1: [] };       // key -> [{name, status: 'reading'|'ok'|'warn'|'bad', detail, report}]
  answers = {};             // card id -> {product, name, last4, exp, inUse, af, intro, bonusEarned, downgradeNote}
  renderAll();
}

// ---------------- step 2: people ----------------
function renderPeople() {
  const box = $('#people');
  box.replaceChildren(...people.map((p, i) => h('div', { class: 'person-row' },
    h('label', { for: `name-${p.key}` }, i ? 'Person 2' : 'You'),
    h('input', { type: 'text', id: `name-${p.key}`, value: p.name, placeholder: i ? 'Their first name' : 'Your first name', autocomplete: 'off', maxlength: 40,
      oninput: e => { p.name = e.target.value; renderDrops(); renderQuestions(); } }),
    i ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { people.splice(i, 1); delete files[p.key]; renderAll(); } }, 'Remove') : null,
  )));
  $('#addPerson').hidden = people.length >= 2;
}
$('#addPerson').addEventListener('click', () => {
  people.push({ key: 'p2', name: '' }); files.p2 = [];
  renderAll();
  $('#name-p2').focus();
});
const label = p => p.name.trim() || (p.key === 'p1' ? 'You' : 'Person 2');

// ---------------- step 3: drop zones ----------------
function renderDrops() {
  $('#drops').replaceChildren(...people.map(p => {
    const input = h('input', { type: 'file', multiple: true, accept: '.pdf,application/pdf,.html,.json', onchange: e => { addFiles(p.key, e.target.files); e.target.value = ''; } });
    const zone = h('div', { class: 'drop', tabindex: 0, role: 'button', 'aria-label': `Add credit report PDFs for ${label(p)}` },
      h('strong', {}, `${label(p)}'s reports`),
      h('span', {}, 'Drop PDFs here or click to choose'),
      input,
      h('ul', { class: 'files' }, ...files[p.key].map((f, i) => h('li', {},
        h('span', { class: `ic ${f.status}` }, { reading: '…', ok: '✓', warn: '!', bad: '✕' }[f.status]),
        h('span', {}, h('span', { class: 'fname' }, f.name), h('br'), h('span', { class: 'detail' }, f.detail)),
        h('button', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: ev => { ev.stopPropagation(); files[p.key].splice(i, 1); renderAll(); } }, '✕'),
      ))));
    zone.addEventListener('click', e => { if (!e.target.closest('button')) input.click(); });
    zone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('over'));
    zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('over'); addFiles(p.key, e.dataTransfer.files); });
    return zone;
  }));
}
// dropping a file anywhere else on the page must not navigate away (and open the PDF)
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

async function addFiles(key, list) {
  for (const file of [...list]) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.json')) { await importAnswers(key, file); continue; }
    const entry = { name: file.name, status: 'reading', detail: 'Reading…' };
    files[key].push(entry); renderDrops();
    try {
      if (file.size > 40e6) throw new Error('That file is over 40 MB. Is it really a credit report?');
      const text = await pdfText(pdfjs, new Uint8Array(await file.arrayBuffer()));
      if (text.replace(/\s/g, '').length < 200) throw new Error('No text found in this PDF. It may be a scan or a screenshot. Save the report with Print → Save as PDF instead.');
      const r = parseReportText(text, file.name, new Date(file.lastModified).toLocaleDateString('sv'));
      if (r.bureau === '?') throw new Error("This doesn't look like an Equifax, Experian or TransUnion report. Make sure it's the full report from AnnualCreditReport.com.");
      entry.report = r;
      const cards = r.accounts.length, inq = r.inquiries.length;
      entry.status = cards ? 'ok' : 'warn';
      entry.detail = `${BUREAU[r.bureau]}, ${fmtDate(r.date) || 'undated'}: ${cards} card account${cards === 1 ? '' : 's'}, ${inq} hard inquir${inq === 1 ? 'y' : 'ies'}`
        + (cards ? '' : '. No credit cards found. If you have cards, this may be a summary page rather than the full report.');
      // one report per bureau: keep the newest
      const dup = files[key].find(f => f !== entry && f.report && f.report.bureau === r.bureau);
      if (dup) {
        const older = (dup.report.date || '') <= (r.date || '') ? dup : entry;
        older.status = 'warn'; older.detail = `Older ${BUREAU[r.bureau]} report, not used (a newer one is loaded).`; older.report = null;
      }
    } catch (err) {
      entry.status = 'bad';
      entry.detail = err && err.name === 'PasswordException'
        ? 'This PDF is password-protected. Open it, then save a copy without a password.'
        : (err && err.message) || 'Could not read this file.';
    }
    renderAll();
  }
}

async function importAnswers(key, file) {
  const saved = readSavedAnswers(await file.text());
  const entry = { name: file.name };
  if (!saved) {
    Object.assign(entry, { status: 'bad', detail: "Not a tracker file from this site, so there's nothing to reuse." });
  } else {
    answers = { ...saved.answers, ...answers };
    for (const sp of saved.people || []) {
      let p = people.find(x => x.key === sp.key);
      if (!p && people.length < 2 && sp.key === 'p2') { p = { key: 'p2', name: '' }; people.push(p); files.p2 = []; }
      if (p && !p.name.trim()) p.name = sp.name;
    }
    Object.assign(entry, { status: 'ok', detail: `Reused your answers from ${fmtDate(saved.savedAt) || 'last time'}.` });
  }
  (files[key] || files.p1).push(entry);
  renderAll();
}

// ---------------- step 4: questions ----------------
const reportsByPerson = () => Object.fromEntries(people.map(p => [p.key, files[p.key].filter(f => f.report).map(f => f.report)]));

const Q = {
  product: { label: 'Which card is it?' },
  last4: { label: 'Last 4 digits on the card' },
  exp: { label: 'Expiration' },
  inUse: { label: 'Still using it?' },
  af: { label: 'Annual fee ($)' },
  intro: { label: 'Sign-up bonus you got' },
  bonusEarned: { label: 'Earned the bonus?' },
  downgradeNote: { label: 'Downgrade plan (optional)' },
};

function field(acct, key) {
  const a = answers[acct.id] ||= {};
  const set = v => { if (v === '' || v == null) delete a[key]; else a[key] = v; };
  if (key === 'product') {
    const opts = CATALOG.filter(c => c.issuer === acct.issuerKey).sort((x, y) => x.name.localeCompare(y.name));
    const other = h('input', { type: 'text', value: a.name || '', placeholder: 'Card name, e.g. Kohl\'s Card', maxlength: 60,
      oninput: e => { if (e.target.value) a.name = e.target.value; else delete a.name; } });
    const sel = h('select', { onchange: e => {
      const v = e.target.value;
      if (v === '__other') { delete a.product; other.hidden = false; other.focus(); }
      else {
        set(v); delete a.name; other.hidden = true;
        const prod = CATALOG.find(c => c.id === v); // prefill the fee from the catalog
        const fee = sel.closest('.qcard')?.querySelector('[data-k=af]');
        if (prod && fee && !fee.value) { fee.value = prod.af; a.af = String(prod.af); }
      }
    } },
    h('option', { value: '' }, opts.length ? 'Choose…' : 'Not in our list, type it below'),
    ...opts.map(c => h('option', { value: c.id, selected: a.product === c.id }, c.name + (c.biz === 'B' ? ' (business)' : ''))),
    h('option', { value: '__other', selected: !a.product && !!a.name }, 'Other / not listed'));
    other.hidden = !(!a.product && (a.name || !opts.length));
    return h('label', { class: 'wide' }, Q.product.label, sel, other);
  }
  if (key === 'inUse' || key === 'bonusEarned') {
    const choices = key === 'inUse' ? [['', '—'], ['Y', 'Yes'], ['N', 'No, in the drawer']] : [['', '—'], ['Y', 'Yes'], ['in progress', 'Still working on it'], ['N', 'No']];
    return h('label', {}, Q[key].label, h('select', { onchange: e => set(e.target.value) }, ...choices.map(([v, t]) => h('option', { value: v, selected: (a[key] || '') === v }, t))));
  }
  const attrs = {
    last4: { type: 'text', inputmode: 'numeric', maxlength: 4, pattern: '\\d{4}', placeholder: acct.reportLast4 && !acct.trustedLast4 ? 'not on report' : '1234',
      value: a.last4 || acct.trustedLast4 || '' },
    exp: { type: 'month', value: a.exp || '', min: '2020-01', max: '2040-12' },
    af: { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: a.af ?? '', placeholder: '0' },
    intro: { type: 'text', maxlength: 60, placeholder: 'e.g. 60,000 points', value: a.intro || '' },
    downgradeNote: { type: 'text', maxlength: 80, placeholder: 'e.g. switch to the no-fee version', value: a.downgradeNote || '' },
  }[key];
  return h('label', { class: key === 'downgradeNote' ? 'wide' : null }, Q[key].label,
    h('input', { ...attrs, 'data-k': key, oninput: e => set(key === 'last4' ? e.target.value.replace(/\D/g, '') : e.target.value) }));
}

function renderQuestions() {
  const box = $('#questions');
  const accts = accountsFor(people, reportsByPerson());
  if (!accts.length) { box.replaceChildren(h('p', { class: 'empty' }, 'Your cards show up here after you drop in a report.')); return; }
  const out = [];
  for (const p of people) {
    const mine = accts.filter(a => a.person === p.key).sort((x, y) => (x.closed - y.closed) || y.t.opened.localeCompare(x.t.opened));
    if (!mine.length) continue;
    if (people.length > 1) out.push(h('h4', { class: 'qperson' }, `${label(p)}: ${mine.length} card${mine.length === 1 ? '' : 's'}`));
    for (const acct of mine) {
      const t = acct.t;
      out.push(h('div', { class: 'qcard' + (acct.closed ? ' closed' : '') },
        h('div', { class: 'qhead' },
          h('b', {}, acct.issuer),
          h('span', {}, `opened ${fmtMonth(t.opened)}`),
          t.limit != null ? h('span', {}, `limit ${usd(t.limit)}`) : null,
          t.balance != null ? h('span', {}, `balance ${usd(t.balance)}`) : null,
          acct.role === 'au' ? h('span', { class: 'tag' }, 'authorized user') : null,
          acct.closed ? h('span', { class: 'tag' }, 'closed') : null,
          h('span', {}, `on ${t.bureaus.map(b => BUREAU[b]).join(', ')}`)),
        h('div', { class: 'qgrid' }, ...questionsFor(acct).map(k => field(acct, k)))));
    }
  }
  box.replaceChildren(...out);
}

// ---------------- step 5: build + download ----------------
function makeHtml() {
  const ppl = people.map(p => ({ key: p.key, name: label(p) }));
  const rbp = reportsByPerson();
  const data = buildData(ppl, rbp, answers, today());
  return render(template, ppl, data, answers, today());
}
function setMsg(text, cls = '') { const m = $('#buildMsg'); m.textContent = text; m.className = 'msg ' + cls; }
function ready() {
  const n = Object.values(reportsByPerson()).flat().length;
  $('#download').disabled = $('#preview').disabled = n === 0;
  if (!n && !$('#buildMsg').classList.contains('bad')) setMsg('');
}
$('#download').addEventListener('click', () => {
  try {
    const blob = new Blob([makeHtml()], { type: 'text/html' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `card-tracker-${today()}.html` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    setMsg('Saved to your Downloads. Open the file in your browser to use it.', 'ok');
  } catch (err) { setMsg('Something went wrong building the tracker: ' + err.message, 'bad'); }
});
$('#preview').addEventListener('click', () => {
  try {
    const url = URL.createObjectURL(new Blob([makeHtml()], { type: 'text/html' }));
    open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err) { setMsg('Something went wrong building the tracker: ' + err.message, 'bad'); }
});
$('#reset').addEventListener('click', () => { if (confirm('Clear everything on this page? (Nothing was saved anywhere else.)')) { reset(); setMsg(''); } });

function renderAll() { renderPeople(); renderDrops(); renderQuestions(); ready(); }
reset();

// test hook for automated checks (no effect for users)
window.__cct = { addFiles, get answers() { return answers; }, makeHtml, ISSUER_NAME };
