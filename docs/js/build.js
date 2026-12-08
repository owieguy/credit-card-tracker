// build.js: turn parsed reports + the user's answers into the tracker HTML (in memory, in the browser).
// Mirrors build() and render() in build_tracker.py.
import { ISSUER_NAME, issuerKey, mergeTradelines, mergeInquiries } from './parse.js';
import { CATALOG } from './catalog.js';

export const STORAGE_KEY = 'cc-tracker-web';
const titleCase = s => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
const fmtMonth = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';

/** One card per credit-report account. `answers[id]` holds what the user told us. */
export function accountsFor(people, reportsByPerson, skipIds = new Set()) {
  const out = [];
  for (const p of people) {
    const reps = reportsByPerson[p.key] || [];
    for (const t of mergeTradelines(reps)) {
      const role = t.resp === 'au' || t.resp === 'terminated' ? 'au' : 'primary';
      const id = `${p.key}-${t.issuer}-${t.opened}`;
      if (skipIds.has(id)) continue; // deleted in the tracker last time
      out.push({
        id, person: p.key, t, role,
        issuerKey: t.issuer, issuer: ISSUER_NAME[t.issuer] && t.issuer !== 'other' ? ISSUER_NAME[t.issuer] : titleCase(t.creditor),
        closed: !!t.closed || t.resp === 'terminated',
        // the report's last 4 is the card's own only for your own non-Amex accounts (AU + Amex show other numbers)
        trustedLast4: t.resp === 'individual' && t.issuer !== 'amex' ? t.last4 : '',
        reportLast4: t.last4,
      });
    }
  }
  return out;
}

/** Which questions to ask for an account. */
export function questionsFor(acct) {
  if (acct.closed) return ['product'];
  if (acct.role === 'au') return ['product', 'last4', 'exp', 'inUse'];
  return ['product', 'last4', 'exp', 'inUse', 'af', 'intro', 'bonusEarned', 'downgradeNote'];
}

const expEnd = ym => { // "2029-09" -> last day of that month
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  if (!m) return '';
  const d = new Date(Date.UTC(+m[1], +m[2], 0));
  return d.toISOString().slice(0, 10);
};

export function buildData(people, reportsByPerson, answers, todayIso, carry = {}) {
  const accts = accountsFor(people, reportsByPerson, carry.skipIds);
  const pname = k => people.find(p => p.key === k)?.name || k;
  const cards = accts.map(a => {
    const ans = answers[a.id] || {};
    const prod = CATALOG.find(c => c.id === ans.product);
    const name = (ans.name || '').trim() || (prod ? prod.name : '');
    if (name) a.t.cardName = name; // used to label the matching inquiry
    const t = a.t;
    const af = ans.af !== undefined && ans.af !== '' ? Number(ans.af) : (a.role === 'au' ? null : (prod ? prod.af : null));
    return {
      id: a.id, person: a.person, role: a.role, issuer: a.issuer,
      name: name || `${a.issuer} card`,
      origProduct: ans.origProduct || (prod ? prod.id : ''), currentProduct: prod ? prod.id : '',
      last4: (ans.last4 || a.trustedLast4 || '').replace(/\D/g, '').slice(-4),
      active: a.closed ? 'N' : 'Y', exp: expEnd(ans.exp), inUse: ans.inUse || '',
      balance: '', repBal: t.balance, limit: t.limit,
      cardholder: a.role === 'au' ? '' : pname(a.person), cardName: pname(a.person),
      af, opened: t.opened, closed: t.closed && t.closed !== 'closed' ? t.closed : '', openedSrc: 'report',
      downgradeDate: '', downgradeNote: ans.downgradeNote || '', refunded: '', intro: ans.intro || '',
      bonusEarned: a.role === 'au' ? 'n/a' : (ans.bonusEarned || ''), pctUsed: null, offerAgainNote: '', remaining: '',
      biz: prod ? prod.biz : 'P',
      ...(t.resp === 'terminated' ? { includeInRules: 'N' } : {}),
      notes: [
        a.role === 'au' ? 'Authorized user on someone else\'s account (counts toward Chase 5/24 while it\'s open).' : '',
        t.resp === 'terminated' ? 'Authorized-user relationship ended; still listed on the report.' : '',
        !name ? `Listed on your ${t.bureaus.map(b => ({ EX: 'Experian', EQ: 'Equifax', TU: 'TransUnion' })[b]).join(', ')} report as ${t.creditor}. Click Edit to say which card it is.` : '',
      ].filter(Boolean).join(' '),
      ...(!name ? { flag: true } : {}),
    };
  }).map((c, i) => applyExtra(c, (answers[accts[i].id] || {}).extra));
  // cards from the past report that aren't on these reports (added by hand, aged off, corporate...)
  const have = new Set(cards.map(c => c.id));
  for (const c of carry.cards || []) if (!have.has(c.id)) { cards.push(c); have.add(c.id); }

  const NAMES = { EX: 'Experian', EQ: 'Equifax', TU: 'TransUnion' };
  const profiles = {};
  for (const p of people) {
    const reps = reportsByPerson[p.key] || [];
    const tl = accts.filter(a => a.person === p.key).map(a => a.t);
    const lates = tl.filter(t => t.late).length;
    const oldestOwn = tl.filter(t => t.resp === 'individual').map(t => t.opened).sort()[0] || '';
    let notes;
    if (reps.length) {
      const bureaus = ['EX', 'EQ', 'TU'].filter(b => reps.some(r => r.bureau === b));
      const last = reps.map(r => r.date).filter(Boolean).sort().pop();
      const when = last ? new Date(last + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'undated';
      notes = `${bureaus.map(b => NAMES[b]).join(', ')} (${when}): ` + (lates ? `${lates} account(s) with late or non-current status` : 'no late payments')
        + `. ${tl.length} card accounts. Oldest card in your own name: ${fmtMonth(oldestOwn) || 'none'}.`;
      const missing = ['EX', 'EQ', 'TU'].filter(b => !bureaus.includes(b)).map(b => NAMES[b]);
      if (missing.length) notes += ` ${missing.join(', ')} not loaded.`;
    } else {
      notes = 'No credit report loaded yet.';
    }
    const was = (carry.profiles || {})[p.key] || {};
    profiles[p.key] = { name: p.name, score: was.score ?? '', income: was.income ?? '', reportLoaded: reps.length > 0, reportNotes: notes, lates,
      oldest: oldestOwn, inquiries: mergeInquiries(reps, tl, todayIso) };
  }
  return { cards, profiles, points: carry.points || [], extra: carry.extra || {} };
}

function hash(s) { // FNV-1a, for the build stamp
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

const js = v => JSON.stringify(v, null, 1).replace(/<\//g, '<\\/').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** Fill the template's /*@@NAME@@*\/ ... /*@@/NAME@@*\/ marker pairs. */
export function render(template, people, data, answers, todayIso) {
  const blob = JSON.stringify(data);
  const values = {
    PEOPLE: JSON.stringify(people.map(p => ({ key: p.key, name: p.name }))).replace(/<\//g, '<\\/'),
    SEED_CARDS: js(data.cards), SEED_PROFILES: js(data.profiles), SEED_POINTS: js(data.points || []), CARD_IMG: '{}',
    SEED_EXTRA: js(data.extra || {}),
    BUILD_ID: JSON.stringify(`${todayIso}-${hash(blob)}`), LS_KEY: JSON.stringify(STORAGE_KEY),
  };
  let html = template;
  for (const [name, val] of Object.entries(values)) {
    const re = new RegExp(`/\\*@@${name}@@\\*/[\\s\\S]*?/\\*@@/${name}@@\\*/`, 'g');
    const n = (html.match(re) || []).length;
    if (n !== 1) throw new Error(`template marker ${name} found ${n} times`);
    html = html.replace(re, () => val);
  }
  if (/\/\*@@\/?[A-Z_]+@@\*\//.test(html)) throw new Error('unfilled template marker');
  // answers ride along in the file so next time you can drop it in and skip the questions
  const saved = { app: 'card-tracker-builder', version: 1, savedAt: todayIso, people: people.map(p => ({ key: p.key, name: p.name })), answers };
  const end = html.lastIndexOf('</body>'); // the real closing tag is the last one
  html = html.slice(0, end) + `<script type="application/json" id="cc-builder-answers">${JSON.stringify(saved).replace(/</g, '\\u003c')}</script>\n` + html.slice(end);
  return html;
}

// ---------------------------------------------------------------------------------------------
// Past tracker files: read what the user already entered, without running any of the file's code.
// ---------------------------------------------------------------------------------------------
// Fields the user (not the credit report) owns, carried onto the matching card in the new build.
const EXTRA_KEYS = ['notes', 'downgradeDate', 'refunded', 'remaining', 'offerAgainNote', 'pctUsed', 'balance', 'rewards',
  'includeInRules', 'biz', 'cardholder', 'cardName', 'bonusDate'];
const CARD_KEYS = ['id', 'person', 'role', 'issuer', 'name', 'origProduct', 'currentProduct', 'last4', 'active', 'exp', 'inUse',
  'balance', 'repBal', 'limit', 'cardholder', 'cardName', 'af', 'opened', 'closed', 'openedSrc', 'downgradeDate', 'downgradeNote',
  'refunded', 'intro', 'bonusEarned', 'bonusDate', 'pctUsed', 'offerAgainNote', 'remaining', 'biz', 'includeInRules', 'rewards', 'notes', 'flag'];
const AUTO_NOTE = /^(Listed on your|On your .* report as|Found on .* but not in|Authorized user on someone else's account|Authorized-user relationship ended)/;
const prim = v => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const clean = (o, keys) => Object.fromEntries(keys.filter(k => o && k in o && prim(o[k])).map(k => [k, typeof o[k] === 'string' ? o[k].slice(0, 500) : o[k]]));

function applyExtra(card, extra) {
  if (!extra) return card;
  for (const k of EXTRA_KEYS) if (extra[k] !== undefined && extra[k] !== null && extra[k] !== '') card[k] = extra[k];
  return card;
}

/** Parse a tracker file made by this site or by build_tracker.py (or its JSON backup). Returns null if it isn't one. */
export function readPrevious(text) {
  if (typeof text !== 'string' || text.length > 30e6) return null;
  const grab = re => { const m = re.exec(text); if (!m) return undefined; try { return JSON.parse(m[1]); } catch { return undefined; } };
  let saved = grab(/<script type="application\/json" id="cc-saved-state">([\s\S]*?)<\/script>/);
  let answersBlock = grab(/<script type="application\/json" id="cc-builder-answers">([\s\S]*?)<\/script>/);
  if (/^\s*\{/.test(text)) { // a JSON file: the tracker's "Export JSON backup" or an answers file
    try { const o = JSON.parse(text); if (o && o.app === 'card-tracker-builder') answersBlock = o; else if (o && Array.isArray(o.cards)) saved = o; } catch { return null; }
  }
  if (/const BUILD_ID = \/\*@@BUILD_ID@@\*\/'demo'/.test(text)) return null; // the demo page
  const seedCards = grab(/const SEED_CARDS = (\[\]|\[[\s\S]*?\n\]);/);
  const seedProfiles = grab(/const SEED_PROFILES = (\{\}|\{[\s\S]*?\n\});/);
  const seedPoints = grab(/const SEED_POINTS = (\[\]|\[[\s\S]*?\n\]);/);
  let people = grab(/const PEOPLE = (\[[^\n]*?\]);/);
  const src = saved && Array.isArray(saved.cards) ? saved : null;
  const cards = (src ? src.cards : seedCards) || [];
  if (!Array.isArray(cards) || (!cards.length && !answersBlock)) return null;
  const profilesIn = (src && src.profiles) || seedProfiles || {};
  if (!Array.isArray(people) || !people.length) people = answersBlock?.people || Object.entries(profilesIn).map(([key, p]) => ({ key, name: p && p.name }));
  people = people.filter(p => p && typeof p.key === 'string').slice(0, 2).map(p => ({ key: p.key, name: typeof p.name === 'string' ? p.name.slice(0, 40) : '' }));
  return {
    people,
    cards: cards.filter(c => c && typeof c === 'object' && typeof c.id === 'string').map(c => clean(c, CARD_KEYS)),
    points: ((src ? src.points : seedPoints) || []).filter(x => x && typeof x === 'object').map(x => clean(x, ['id', 'person', 'cur', 'bal', 'cardId', 'updated', 'note', 'flag'])),
    profiles: Object.fromEntries(Object.entries(profilesIn).map(([k, p]) => [k, clean(p, ['score', 'income'])])),
    extra: src ? { offerLog: src.offerLog && typeof src.offerLog === 'object' ? src.offerLog : {}, cpp: src.cpp && typeof src.cpp === 'object' ? src.cpp : {} } : {},
    deletedIds: (src && Array.isArray(src.deletedIds) ? src.deletedIds : []).filter(x => typeof x === 'string'),
    answers: answersBlock && typeof answersBlock.answers === 'object' ? answersBlock.answers : {},
    withEdits: !!src, savedAt: (src && src.savedAt) || answersBlock?.savedAt || '',
  };
}

/** What the past card says, in the builder's answer format. */
function answerFromCard(c) {
  const prod = CATALOG.find(x => x.id === c.currentProduct);
  const generic = !c.name || /^NEW on report/.test(c.name) || c.name === `${c.issuer} card`;
  const a = {};
  if (prod) a.product = prod.id;
  if (!generic && (!prod || c.name !== prod.name)) a.name = c.name;
  if (c.origProduct && c.origProduct !== a.product) a.origProduct = c.origProduct;
  if (c.last4) a.last4 = String(c.last4).replace(/\D/g, '').slice(-4);
  if (c.exp) a.exp = String(c.exp).slice(0, 7);
  if (c.inUse) a.inUse = c.inUse;
  if (c.af !== null && c.af !== undefined && c.af !== '') a.af = String(c.af);
  if (c.intro) a.intro = c.intro;
  if (c.bonusEarned && !['n/a', '?'].includes(String(c.bonusEarned).toLowerCase())) a.bonusEarned = c.bonusEarned;
  if (c.downgradeNote) a.downgradeNote = c.downgradeNote;
  const extra = clean(c, EXTRA_KEYS);
  if (extra.notes && AUTO_NOTE.test(extra.notes)) delete extra.notes;
  for (const k of Object.keys(extra)) if (extra[k] === '' || extra[k] === null) delete extra[k];
  if (Object.keys(extra).length) a.extra = extra;
  return a;
}

/**
 * Line a past tracker up with this build's people: person keys map in order (1st -> p1, 2nd -> p2),
 * and each past card maps to the account id it would get now (person + issuer + open date).
 */
export function mapPrevious(prev, people) {
  const keyMap = {};
  prev.people.forEach((p, i) => { if (people[i]) keyMap[p.key] = people[i].key; });
  const idFor = c => keyMap[c.person] && c.opened ? `${keyMap[c.person]}-${issuerKey(c.issuer)}-${c.opened}` : null;
  const byId = {}, idMap = {};
  for (const c of prev.cards) {
    const id = idFor(c);
    if (!id) continue;
    idMap[c.id] = id;
    if (!c.flag || c.currentProduct || (c.name && !/^NEW on report/.test(c.name))) byId[id] = answerFromCard(c);
  }
  // answers saved by the builder last time (ids already in p1/p2 form) fill any gaps
  for (const [id, a] of Object.entries(prev.answers || {})) if (a && typeof a === 'object') byId[id] = { ...a, ...(byId[id] || {}) };
  const placeholder = c => c.flag && !c.currentProduct && (!c.name || /^NEW on report/.test(c.name) || c.name === `${c.issuer} card`);
  return {
    answersById: byId,
    // past cards with no account on the new reports: keep them as they were (re-keyed to this build's people)
    leftovers: activeIds => prev.cards
      .filter(c => keyMap[c.person] && !placeholder(c) && !activeIds.has(idFor(c) || ''))
      .map(c => ({ ...c, person: keyMap[c.person], id: idFor(c) || `${keyMap[c.person]}-${c.id}` })),
    points: prev.points.filter(x => keyMap[x.person]).map(x => ({ ...x, person: keyMap[x.person], cardId: idMap[x.cardId] || x.cardId || '' })),
    profiles: Object.fromEntries(Object.entries(prev.profiles).filter(([k]) => keyMap[k]).map(([k, v]) => [keyMap[k], v])),
    skipIds: new Set(prev.deletedIds.map(id => { const m = /^(p[12])-/.exec(id); return m ? id : null; }).filter(Boolean)),
    extra: prev.extra,
  };
}
