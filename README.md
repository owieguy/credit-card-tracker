# Credit Card Tracker

**Live:** https://owieguy.github.io/credit-card-tracker/ · **Demo:** https://owieguy.github.io/credit-card-tracker/demo.html

Turn your free credit reports (from [AnnualCreditReport.com](https://www.annualcreditreport.com/)) into a private, single-file credit card dashboard: Chase 5/24, approval odds, bonus eligibility, fee and downgrade timing, points, and a timeline of every card.

## Privacy model

There is no backend. `docs/` is a static site served by GitHub Pages.

- PDFs are read in the browser with [pdf.js](https://mozilla.github.io/pdf.js/) (vendored in `docs/vendor/pdfjs`, v4.10.38, Apache-2.0). They are never uploaded.
- The page's Content-Security-Policy sets `connect-src 'none'` and only allows scripts, styles and workers from this site. Code on the page cannot send data anywhere.
- No analytics, cookies or storage. The finished tracker is generated in memory and saved through a normal file download.
- The downloaded tracker has its own strict CSP (no network at all) and stores your edits only in that browser's localStorage.

## Layout

| Path | What |
|---|---|
| `docs/index.html`, `docs/styles.css`, `docs/js/app.js` | The landing page and builder UI |
| `docs/js/parse.js` | Experian / Equifax / TransUnion report parsers (port of the Python `build_tracker.py`) |
| `docs/js/build.js` | Turns parsed reports + answers into the tracker HTML |
| `docs/js/template.js`, `docs/js/catalog.js`, `docs/demo.html` | Generated from the tracker app by `tools/sync_template.py` |
| `tools/compare.mjs` | Dev check: JS parser output vs. Python reference JSON (run locally against your own PDFs, outside the repo) |

## Updating the tracker app

```bash
python3 tools/sync_template.py /path/to/tracker/template.html
```

The template must contain stand-in demo data only. The sync script refuses to run if it finds personal names.

Never commit credit reports, generated trackers, or parser test output. `.gitignore` blocks `*.pdf` and `card-tracker-*.html`.
