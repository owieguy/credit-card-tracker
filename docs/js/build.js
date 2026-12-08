// build.js: turn parsed reports + the user's answers into the tracker HTML (in memory, in the browser).
// Mirrors build() and render() in build_tracker.py.
import { ISSUER_NAME, mergeTradelines, mergeInquiries } from './parse.js';
import { CATALOG } from './catalog.js';

export const STORAGE_KEY = 'cc-tracker-web';
const titleCase = s => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
const fmtMonth = iso => iso ? new Date(iso + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : '';

/** One card per credit-report account. `answers[id]` holds what the user told us. */
export function accountsFor(people, reportsByPerson) {
  const out = [];
  for (const p of people) {
    const reps = reportsByPerson[p.key] || [];
    for (const t of mergeTradelines(reps)) {
      const role = t.resp === 'au' || t.resp === 'terminated' ? 'au' : 'primary';
      out.push({
        id: `${p.key}-${t.issuer}-${t.opened}`, person: p.key, t, role,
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

export function buildData(people, reportsByPerson, answers, todayIso) {
  const accts = accountsFor(people, reportsByPerson);
  const pname = k => people.find(p => p.key === k)?.name || k;
  const cards = accts.map(a => {
    const ans = answers[a.id] || {};
    const prod = CATALOG.find(c => c.id === ans.product);
    const name = (prod ? prod.name : (ans.name || '').trim()) || '';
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
  });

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
    profiles[p.key] = { name: p.name, score: '', income: '', reportLoaded: reps.length > 0, reportNotes: notes, lates,
      oldest: oldestOwn, inquiries: mergeInquiries(reps, tl, todayIso) };
  }
  return { cards, profiles };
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
    SEED_CARDS: js(data.cards), SEED_PROFILES: js(data.profiles), SEED_POINTS: '[]', CARD_IMG: '{}',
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
  html = html.replace('</body>', () => `<script type="application/json" id="cc-builder-answers">${JSON.stringify(saved).replace(/</g, '\\u003c')}</script>\n</body>`);
  return html;
}

/** Read answers back out of a tracker file this site made (or a saved answers .json). */
export function readSavedAnswers(text) {
  try {
    const m = /<script type="application\/json" id="cc-builder-answers">([\s\S]*?)<\/script>/.exec(text);
    const o = JSON.parse(m ? m[1] : text);
    return o && o.app === 'card-tracker-builder' ? o : null;
  } catch { return null; }
}
