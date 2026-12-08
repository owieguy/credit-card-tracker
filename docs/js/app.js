// app.js: the builder page. Everything runs locally; there is no server to talk to.
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';
import { pdfText, parseReportText, ISSUER_NAME } from './parse.js';
import { accountsFor, questionsFor, buildData, render, readPrevious, mapPrevious } from './build.js';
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
let people, files, answers, past, prefilled;
function reset() {
  people = [{ key: 'p1', name: '' }];
  files = { p1: [] };       // key -> [{name, status: 'reading'|'ok'|'warn'|'bad', detail, report}]
  answers = {};             // card id -> {product, name, last4, exp, inUse, af, intro, bonusEarned, downgradeNote, extra}
  past = null;              // {name, status, detail, data} from the "Past HTML report" box
  prefilled = new Set();    // card ids whose answers came from the past report
  renderAll();
}
const pastMap = () => past && past.data ? mapPrevious(past.data, people) : null;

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
function dropZone(zone, input, onFiles) {
  zone.addEventListener('click', e => { if (!e.target.closest('button')) input.click(); });
  zone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', e => { e.preventDefault(); zone.classList.remove('over'); onFiles(e.dataTransfer.files); });
  return zone;
}
const statusIcon = s => ({ reading: '…', ok: '✓', warn: '!', bad: '✕' }[s]);

function renderPast() {
  const input = h('input', { type: 'file', accept: '.html,.htm,text/html,.json,application/json', onchange: e => { if (e.target.files[0]) addPast(e.target.files[0]); e.target.value = ''; } });
  const zone = h('div', { class: 'drop past', tabindex: 0, role: 'button', 'aria-label': 'Add your past HTML report' },
    h('strong', {}, 'Past HTML report'),
    h('span', {}, 'Optional. Drop the tracker file you downloaded last time (card-tracker-….html) so you don\'t have to type your answers again.'),
    input,
    past ? h('ul', { class: 'files' }, h('li', {},
      h('span', { class: `ic ${past.status}` }, statusIcon(past.status)),
      h('span', {}, h('span', { class: 'fname' }, past.name), h('br'), h('span', { class: 'detail' }, pastDetail())),
      h('button', { type: 'button', 'aria-label': `Remove ${past.name}`, onclick: ev => { ev.stopPropagation(); clearPast(); } }, '✕'))) : null);
  $('#pastDrop').replaceChildren(dropZone(zone, input, fl => fl[0] && addPast(fl[0])));
}
function pastDetail() {
  if (!past.data) return past.detail;
  const d = past.data, m = pastMap();
  const accts = accountsFor(people, reportsByPerson(), m.skipIds);
  const matched = accts.filter(a => m.answersById[a.id]).length;
  const left = m.leftovers(new Set(accts.map(a => a.id))).length;
  const parts = [`${d.cards.length} card${d.cards.length === 1 ? '' : 's'}` + (d.withEdits ? ' including the edits you saved' : ''),
    d.people.map(p => p.name).filter(Boolean).join(' & '),
    d.points.length ? `${d.points.length} points balance${d.points.length === 1 ? '' : 's'}` : ''].filter(Boolean);
  let line = `Read ${parts.join(', ')}` + (d.savedAt ? ` (from ${fmtDate(String(d.savedAt).slice(0, 10))})` : '') + '.';
  if (accts.length) line += ` Filled in ${matched} of ${accts.length} cards below.` + (left ? ` ${left} more (added by hand or no longer on your reports) will be kept as they were.` : '');
  else line += ' Now drop in your new credit reports.';
  if (!d.withEdits) line += ' Edits you made inside that tracker aren\'t in the file. If you made some, open it, click "Save a copy with my edits" on the Data & profiles tab, and drop that copy here instead.';
  return line;
}
async function addPast(file) {
  past = { name: file.name, status: 'reading', detail: 'Reading…' };
  renderPast();
  const data = file.size < 30e6 ? readPrevious(await file.text()) : null;
  if (!data) {
    past = { name: file.name, status: 'bad', detail: "This isn't a tracker file made by this site or the card tracker script, so there's nothing to reuse." };
  } else {
    past = { name: file.name, status: 'ok', data };
    data.people.forEach((sp, i) => {
      if (i === 1 && people.length < 2) { people.push({ key: 'p2', name: '' }); files.p2 = []; }
      if (people[i] && !people[i].name.trim() && sp.name && !['You', 'Person 2'].includes(sp.name)) people[i].name = sp.name; // skip placeholder labels
    });
  }
  renderAll();
}
function clearPast() {
  for (const id of prefilled) delete answers[id];
  prefilled.clear(); past = null; renderAll();
}

function renderDrops() {
  renderPast();
  $('#drops').replaceChildren(...people.map(p => {
    const input = h('input', { type: 'file', multiple: true, accept: '.pdf,application/pdf,.html,.json', onchange: e => { addFiles(p.key, e.target.files); e.target.value = ''; } });
    const zone = h('div', { class: 'drop', tabindex: 0, role: 'button', 'aria-label': `Add credit report PDFs for ${label(p)}` },
      h('strong', {}, p.name.trim() ? `${p.name.trim()}'s reports` : (p.key === 'p1' ? 'Your reports' : "Person 2's reports")),
      h('span', {}, 'Drop PDFs here or click to choose'),
      input,
      h('ul', { class: 'files' }, ...files[p.key].map((f, i) => h('li', {},
        h('span', { class: `ic ${f.status}` }, statusIcon(f.status)),
        h('span', {}, h('span', { class: 'fname' }, f.name), h('br'), h('span', { class: 'detail' }, f.detail)),
        h('button', { type: 'button', 'aria-label': `Remove ${f.name}`, onclick: ev => { ev.stopPropagation(); files[p.key].splice(i, 1); renderAll(); } }, '✕'),
      ))));
    return dropZone(zone, input, fl => addFiles(p.key, fl));
  }));
}
// dropping a file anywhere else on the page must not navigate away (and open the PDF)
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => e.preventDefault());

async function addFiles(key, list) {
  for (const file of [...list]) {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.json')) { await addPast(file); continue; } // belongs in the past-report box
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

// ---------------- step 4: questions ----------------
const reportsByPerson = () => Object.fromEntries(people.map(p => [p.key, (files[p.key] || []).filter(f => f.report).map(f => f.report)]));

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
    other.hidden = !(a.name || (!a.product && !opts.length));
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
  const m = pastMap();
  const accts = accountsFor(people, reportsByPerson(), m ? m.skipIds : undefined);
  if (m) for (const a of accts) if (!answers[a.id] && m.answersById[a.id]) { answers[a.id] = structuredClone(m.answersById[a.id]); prefilled.add(a.id); }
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
          prefilled.has(acct.id) ? h('span', { class: 'tag prev' }, 'filled from past report') : null,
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
  const m = pastMap();
  const accts = accountsFor(ppl, rbp, m ? m.skipIds : undefined);
  const carry = m ? { skipIds: m.skipIds, cards: m.leftovers(new Set(accts.map(a => a.id))), points: m.points, profiles: m.profiles, extra: m.extra } : {};
  const data = buildData(ppl, rbp, answers, today(), carry);
  return render(template, ppl, data, answers, today());
}
function setMsg(text, cls = '') { const m = $('#buildMsg'); m.textContent = text; m.className = 'msg ' + cls; }
function ready() {
  const n = Object.values(reportsByPerson()).flat().length;
  $('#download').disabled = n === 0;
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
$('#reset').addEventListener('click', () => { if (confirm('Clear everything on this page? (Nothing was saved anywhere else.)')) { reset(); setMsg(''); } });

function renderAll() { renderPeople(); renderDrops(); renderQuestions(); ready(); }
reset();

// test hook for automated checks (no effect for users)
window.__cct = { addFiles, get answers() { return answers; }, makeHtml, ISSUER_NAME };
