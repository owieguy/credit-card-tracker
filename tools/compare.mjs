// Dev-only: parse local PDFs with the browser parser in Node and compare against Python reference JSON.
// usage: node tools/compare.mjs <refDir>   (refDir has files.json, N.ref.json; written outside this repo)
import fs from 'node:fs';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfText, parseReportText } from '../docs/js/parse.js';
const dir = process.argv[2];
const files = JSON.parse(fs.readFileSync(`${dir}/files.json`, 'utf8'));
let bad = 0;
for (const [i, f] of files.entries()) {
  const text = await pdfText(pdfjs, new Uint8Array(fs.readFileSync(f)));
  fs.writeFileSync(`${dir}/${i}.js.txt`, text);
  const r = parseReportText(text, f, new Date(fs.statSync(f).mtimeMs).toLocaleDateString('sv'));
  const ref = JSON.parse(fs.readFileSync(`${dir}/${i}.ref.json`, 'utf8'));
  const norm = x => JSON.stringify({ bureau: x.bureau, date: x.date, accounts: x.accounts, inquiries: x.inquiries });
  const ok = norm(r) === norm(ref);
  if (!ok) bad++;
  console.log(i, r.bureau, r.date, `accts ${r.accounts.length}/${ref.accounts.length}`, `inq ${r.inquiries.length}/${ref.inquiries.length}`, ok ? 'MATCH' : 'DIFF');
  if (!ok) {
    for (const k of ['date', 'bureau']) if (r[k] !== ref[k]) console.log('   ', k, r[k], '!=', ref[k]);
    const n = Math.max(r.accounts.length, ref.accounts.length);
    for (let j = 0; j < n; j++) {
      const a = r.accounts[j] || {}, b = ref.accounts[j] || {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) console.log(`    acct${j}.${k}: js=${JSON.stringify(a[k])} py=${JSON.stringify(b[k])}`);
    }
    if (JSON.stringify(r.inquiries) !== JSON.stringify(ref.inquiries)) console.log('    inq js', JSON.stringify(r.inquiries), '\n    inq py', JSON.stringify(ref.inquiries));
  }
}
process.exit(bad ? 1 : 0);
