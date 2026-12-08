// parse.js: read credit-report PDFs entirely in the browser (or Node, for tests).
// A port of the parsers in build_tracker.py. Nothing here touches the network.
//
// account  = {creditor, number, last4, opened, closed, limit, balance, resp, status, late, kind}
// inquiry  = {date, who}
// report   = {bureau: 'EX'|'EQ'|'TU'|'?', date, accounts, inquiries, file}

export const ISSUER_NAME = {
  amex: 'American Express', chase: 'Chase', capone: 'Capital One', citi: 'Citi', boa: 'Bank of America',
  barclays: 'Barclays', wells: 'Wells Fargo', usbank: 'U.S. Bank', synchrony: 'Synchrony', fnbo: 'FNBO',
  discover: 'Discover', other: 'Other',
};

export function issuerKey(s) {
  s = (s || '').toLowerCase();
  if (s.includes('amer') || s.includes('amex')) return 'amex';
  if (s.includes('chase') || s.includes('jpm')) return 'chase';
  if (s.includes('capital') || s.includes('captial') || s.includes('cap1')) return 'capone';
  if (s.includes('citi') || s.includes('cbna')) return 'citi';
  if (s.includes('bank of america') || s === 'boa' || s.includes('bk of amer')) return 'boa';
  if (s.includes('barclay')) return 'barclays';
  if (s.includes('wells') || s.includes('wf ')) return 'wells';
  if (s.includes('u.s. bank') || s.includes('us bank') || s.includes('usbank')) return 'usbank';
  if (s.includes('synchrony') || s.includes('syncb')) return 'synchrony';
  if (s.includes('fnbo') || s.includes('first national bank of omaha')) return 'fnbo';
  if (s.includes('discover')) return 'discover';
  return 'other';
}

const pad = n => String(n).padStart(2, '0');
export function mdy(s) {
  const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s || '');
  return m ? `${m[3]}-${pad(+m[1])}-${pad(+m[2])}` : '';
}
function money(s) {
  const all = [...(s || '').matchAll(/\$\s?([\d,]+)/g)];
  return all.length ? parseInt(all[all.length - 1][1].replace(/,/g, ''), 10) : null;
}
function firstMoney(s) {
  const m = /\$\s?([\d,]+)/.exec(s || '');
  return m ? parseInt(m[1].replace(/,/g, ''), 10) : null;
}
const isCard = kind => { const k = (kind || '').toLowerCase(); return k.includes('credit card') || k.includes('charge'); };
function respNorm(s) {
  s = (s || '').toLowerCase();
  if (s.includes('terminated')) return 'terminated';
  if (s.includes('authorized')) return 'au';
  if (s.includes('joint')) return 'joint';
  return 'individual';
}

// ---------------------------------------------------------------------------------------------
// PDF -> text lines (rebuilds reading order the way pdfplumber's extract_text does:
// glyph runs on the same baseline become one line, left to right, words separated by one space)
// ---------------------------------------------------------------------------------------------
export async function pdfText(pdfjs, data) {
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const items = tc.items.filter(it => it.str !== undefined && it.str.trim() !== '')
        .map(it => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: Math.abs(it.transform[3]) || it.height || 8 }));
      items.sort((a, b) => b.y - a.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const ln = lines.find(l => Math.abs(l.y - it.y) <= 3);
        if (ln) ln.items.push(it); else lines.push({ y: it.y, items: [it] });
      }
      lines.sort((a, b) => b.y - a.y);
      pages.push(lines.map(l => {
        l.items.sort((a, b) => a.x - b.x);
        let out = '', end = null;
        for (const it of l.items) {
          if (end !== null && it.x - end > Math.max(1, it.h * 0.15)) out += ' ';
          out += it.s; end = it.x + it.w;
        }
        return out.replace(/[\u0000-\u0008\u000b-\u001f ]/g, ' ').replace(/\s+/g, ' ').trim();
      }).join('\n'));
      page.cleanup();
    }
  } finally {
    await doc.destroy();
  }
  return pages.join('\n');
}

// ---------------------------------------------------------------------------------------------
// bureau parsers
// ---------------------------------------------------------------------------------------------
export function detectBureau(text) {
  if (text.includes('TransUnion Credit Report')) return 'TU';
  if (text.toLowerCase().includes('experian') && text.includes('Account Name')) return 'EX';
  if (text.includes('Equifax') || text.includes('EFX-ACR') || text.includes('Confirmation #')) return 'EQ';
  return '?';
}

function parseExperian(text) {
  const lines = text.split('\n').map(l => l.trim());
  const accts = []; let cur = null;
  const FIELDS = [['Account Number ', 'number'], ['Account Type ', 'kind'], ['Responsibility ', 'resp'], ['Date Opened ', 'opened'],
    ['Date Closed ', 'closed'], ['Status ', 'status'], ['Balance ', 'balance'], ['Credit Limit ', 'limit']];
  for (const l of lines) {
    if (l.startsWith('Account Name ')) { cur = { creditor: l.slice(13).trim() }; accts.push(cur); continue; }
    if (!cur) continue;
    for (const [key, f] of FIELDS) {
      if (l.startsWith(key) && !(f in cur) && !l.startsWith('Status Updated') && !l.startsWith('Balance Updated')) cur[f] = l.slice(key.length).trim();
    }
  }
  const out = [];
  for (const a of accts) {
    if (!isCard(a.kind)) continue;
    const num = a.number || '', digits = num.replace(/\D/g, '');
    const status = a.status || '';
    out.push({
      creditor: a.creditor, number: num, last4: digits.length >= 15 ? digits.slice(-4) : '',
      opened: mdy(a.opened), closed: /closed/i.test(status) ? (mdy(a.closed) || 'closed') : '',
      limit: firstMoney(a.limit), balance: firstMoney(a.balance), resp: respNorm(a.resp), status,
      late: !status.toLowerCase().includes('never late'), kind: a.kind || '',
    });
  }
  // Hard inquiries print in two columns: "NAME1 NAME2" / "Inquired on d1 Inquired on d2"
  const inq = [];
  const start = lines.indexOf('Hard Inquiries');
  let stop = -1;
  if (start >= 0) stop = lines.findIndex((l, i) => i >= start && l.startsWith('Soft Inquiries'));
  if (start >= 0 && stop >= 0) {
    for (let i = start + 1; i < stop; i++) {
      const dates = [...lines[i].matchAll(/Inquired on (\d{2}\/\d{2}\/\d{4})/g)].map(m => m[1]);
      if (!dates.length) continue;
      const names = lines[i - 1];
      if (dates.length === 1) { inq.push({ date: mdy(dates[0]), who: names }); continue; }
      let pos = null;
      for (const tok of ['CAPITAL ONE', 'JPMCB', 'CHASE', 'CITI', 'AMERICAN EXPRESS', 'AMEX', 'BARCLAYS', 'BANK OF AMERICA',
        'WELLS FARGO', 'SYNCHRONY', 'SYNCB', 'DISCOVER', 'US BANK', 'U.S. BANK', 'FNBO']) {
        const k = names.lastIndexOf(tok);
        if (k > 0 && (pos === null || k > pos)) pos = k;
      }
      const [left, right] = pos ? [names.slice(0, pos).trim(), names.slice(pos).trim()] : [names, names];
      inq.push({ date: mdy(dates[0]), who: left }, { date: mdy(dates[1]), who: right });
    }
  }
  return { bureau: 'EX', accounts: out, inquiries: inq };
}

function parseEquifax(text) {
  const lines = text.split('\n').map(l => l.trimEnd());
  const out = [];
  lines.forEach((l, i) => {
    const m = /Account Number:\s*\*?(\w+)\s*\|\s*Owner:\s*(.*?)\s+Credit Limit:\s*(\$[\d,]+)?/.exec(l);
    if (!m) return;
    let creditor = '', bal = null;
    for (let k = i - 1; k > Math.max(i - 14, -1); k--) {
      if (lines[k].includes('Date Reported') && lines[k].includes('|')) {
        bal = lines[k].includes('Balance:') ? money(lines[k].split('Balance:').pop()) : null;
        creditor = k ? lines[k - 1].trim() : '';
        break;
      }
    }
    const block = lines.slice(i, i + 8).join('\n');
    const kind = /Loan\/Account Type:\s*(.*?)\s*\|/.exec(block);
    const status = /Status:\s*(.*)/.exec(block);
    const opened = /Date Opened:\s*(\d{2}\/\d{2}\/\d{4})/.exec(block);
    const closed = /Date Closed:\s*(\d{2}\/\d{2}\/\d{4})/.exec(block);
    if (kind && !isCard(kind[1])) return;
    const st = status ? status[1].trim() : '';
    out.push({
      creditor, number: '*' + m[1], last4: m[1].slice(-4), opened: opened ? mdy(opened[1]) : '', closed: closed ? mdy(closed[1]) : '',
      limit: firstMoney(m[3]), balance: bal, resp: respNorm(m[2]), status: st, late: !st.toLowerCase().includes('pays as agreed'),
      kind: kind ? kind[1] : '',
    });
  });
  const inq = [];
  lines.forEach((raw, i) => {
    const m = /^(.*?)\bHard\s+((?:\d{2}\/\d{2}\/\d{4}[,\s]*)+)/.exec(raw.trim());
    if (!m) return;
    let who = m[1].trim();
    if (!who) {
      for (let k = i - 1; k > Math.max(i - 5, 0); k--) {
        const t = lines[k].trim();
        if (t && !/^(PO BOX|P O BOX|\d|Phone)/i.test(t) && /^[A-Z0-9 &/.,'\-]+$/.test(t)) { who = t; break; }
      }
    }
    for (const d of m[2].match(/\d{2}\/\d{2}\/\d{4}/g)) inq.push({ date: mdy(d), who });
  });
  return { bureau: 'EQ', accounts: out, inquiries: inq };
}

// TransUnion PDFs hide a glyph at random spots that extracts as a space ("Relationsh ip").
// fz('Date Opened') builds a pattern that tolerates one stray space between any two letters.
const fz = phrase => phrase.split('').map(c => c === ' ' ? '\\s+' : c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&') + ' ?').join('').replace(/ \?$/, '');
const fzr = (src, flags = '') => new RegExp(src.replace(/@\{([^}]+)\}/g, (_, p) => fz(p)), flags);

function parseTransunion(text) {
  const lines = text.replaceAll('(cid:11)', '').split('\n').map(l => l.trim()
    // TransUnion hides a glyph inside account numbers ("1234567890 12****"); rejoin the digits
    .replace(/(\d)\s+(?=\d*\*{2,}$)/g, '$1'));
  const START = /^(.+?)\s+(\d{6,}[\dX]*\*{2,})$/;
  const ADDR = fzr('^@{Address}');
  const starts = [];
  lines.forEach((l, i) => { if (START.test(l) && lines.slice(i + 1, i + 3).some(x => ADDR.test(x))) starts.push(i); });
  const accts = [];
  starts.forEach((i, n) => {
    const m = START.exec(lines[i]);
    const end = n + 1 < starts.length ? starts[n + 1] : lines.length;
    const head = lines.slice(i, end).join('\n').split(fzr('@{Payment History}'))[0];
    const g = re => { const r = re.exec(head); return r ? r[1] : null; };
    const kind = (g(fzr('@{Loan Type}[^\\n]*\\n\\s*([A-Z][A-Z /]+?)(?:\\s+-?\\$|\\s*\\n|$)')) || '').replace(/\s+/g, ' ');
    if (!isCard(kind)) return;
    const resp = g(fzr('(@{Individual Account}|@{Authorized Account}|@{Authorized User}|@{Joint Account}|@{Relationship Terminated})')) || '';
    const status = (g(fzr('(@{Current Account}|@{Paid or paying as agreed}|Account \\d+ @{Days Past Due}[^\\n]*|\\d+ @{Days Late}[^\\n]*|Charged? Off[^\\n]*|@{Collection}[^\\n]*)')) || '').replace(/\s+/g, ' ');
    const lim = g(fzr('@{Credit limit of} ([^\\n]*)'));
    const bal = g(fzr('@{Loan Type}[^\\n]*\\n[^\\n$]*\\$([\\d,]+)'));
    accts.push({
      creditor: m[1].trim(), number: m[2], last4: '',
      opened: mdy(g(fzr('@{Date Opened}[^\\n]*\\n[^\\n]*?(\\d{2}/\\d{2}/\\d{4})'))), closed: mdy(g(fzr('@{Date Closed}[^\\n]*\\n[^\\n]*?(\\d{2}/\\d{2}/\\d{4})'))),
      limit: lim ? money(lim) : null, balance: bal ? parseInt(bal.replace(/,/g, ''), 10) : null,
      resp: respNorm(resp), status, late: !!status && !/current|as agreed/i.test(status), kind,
    });
  });
  const inq = [];
  const RI = fzr('^@{Regular Inquiries}$'), PI = fzr('^@{Promotional Inquiries}');
  const start = lines.findIndex(l => RI.test(l));
  const stop = start >= 0 ? lines.findIndex((l, i) => i >= start && PI.test(l)) : -1;
  if (start >= 0 && stop >= 0) {
    for (let i = start + 1; i < stop; i++) {
      const m = /^([A-Z][A-Z0-9 &/.,'\-]+?)\s+((?:\d{2}\/\d{2}\/\d{4}(?:,\s*)?)+)$/.exec(lines[i]);
      if (m) for (const d of m[2].match(/\d{2}\/\d{2}\/\d{4}/g)) inq.push({ date: mdy(d), who: m[1].trim() });
    }
  }
  return { bureau: 'TU', accounts: accts, inquiries: inq };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function reportDate(text, fallback) {
  const m = /Report Date\s+([A-Z][a-z]+) (\d{1,2}), (\d{4})/.exec(text) || /Date:\s+([A-Z][a-z]+) (\d{1,2}), (\d{4})/.exec(text);
  if (m && MONTHS.includes(m[1])) return `${m[3]}-${pad(MONTHS.indexOf(m[1]) + 1)}-${pad(+m[2])}`;
  const c = /Date Created:\s*\n?\s*(\d{2}\/\d{2}\/\d{4})/.exec(text);
  if (c) return mdy(c[1]);
  return fallback;
}

export function parseReportText(text, fileName = '', fallbackDate = '') {
  const b = detectBureau(text);
  const parser = { EX: parseExperian, EQ: parseEquifax, TU: parseTransunion }[b];
  if (!parser) return { bureau: '?', date: '', accounts: [], inquiries: [], file: fileName };
  const r = parser(text);
  r.date = reportDate(text, fallbackDate);
  r.file = fileName;
  return r;
}

// ---------------------------------------------------------------------------------------------
// merge one person's reports
// ---------------------------------------------------------------------------------------------
export function mergeTradelines(reports) {
  const merged = new Map();
  const order = { EQ: 0, EX: 1, TU: 2 }; // Equifax first (last 4 + balance), then Experian, TransUnion
  for (const r of [...reports].sort((a, b) => (order[a.bureau] ?? 9) - (order[b.bureau] ?? 9))) {
    for (const a of r.accounts) {
      if (!a.opened) continue;
      const key = issuerKey(a.creditor) + '|' + a.opened;
      if (!merged.has(key)) merged.set(key, { issuer: issuerKey(a.creditor), opened: a.opened, bureaus: [], creditor: a.creditor,
        last4: '', limit: null, balance: null, closed: '', resp: a.resp, late: false, status: {} });
      const t = merged.get(key);
      t.bureaus.push(r.bureau);
      t.status[r.bureau] = a.status;
      t.last4 = t.last4 || a.last4;
      if (t.limit === null) t.limit = a.limit;
      if (t.balance === null) t.balance = a.balance;
      if (a.closed) t.closed = (t.closed && t.closed !== 'closed') ? t.closed : a.closed;
      if (a.resp === 'terminated') t.resp = 'terminated';
      t.late = t.late || a.late;
    }
  }
  return [...merged.values()].sort((a, b) => a.opened.localeCompare(b.opened));
}

const days = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
export function mergeInquiries(reports, tradelines, todayIso) {
  const seen = new Map();
  for (const r of reports) for (const q of r.inquiries) {
    if (!q.date) continue;
    const k = issuerKey(q.who), key = k + '|' + q.date;
    if (!seen.has(key)) seen.set(key, { date: q.date, issuer: k, names: [], bureaus: [] });
    const e = seen.get(key);
    if (q.who && !e.names.includes(q.who)) e.names.push(q.who);
    if (!e.bureaus.includes(r.bureau)) e.bureaus.push(r.bureau);
  }
  return [...seen.values()].sort((a, b) => a.date.localeCompare(b.date)).map(e => {
    let label = e.issuer !== 'other' ? ISSUER_NAME[e.issuer] : (e.names.join(' / ') || 'Unknown lender');
    const hit = tradelines.find(t => t.issuer === e.issuer && e.issuer !== 'other' && days(t.opened, e.date) >= 0 && days(t.opened, e.date) <= 45);
    if (hit && hit.cardName) label += ` (${hit.cardName})`;
    else if (!hit && e.issuer !== 'other' && days(todayIso, e.date) <= 90) label += ' (new application?)';
    return { date: e.date, who: label, bureau: e.bureaus.join(', ') };
  });
}
