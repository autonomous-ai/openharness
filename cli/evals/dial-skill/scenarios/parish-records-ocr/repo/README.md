# Vestry Hallow burial index

The parish's burial registers, read by Glyphwarren's OCR and published as the searchable index at
https://burials.vestryhallow.com, which Glyphwarren hosts for us.

1. A register's page images go to Glyphwarren for OCR (the `ocr-batch` harness on vestry-mac runs it, a decade of
   the register at a time). Its entries come back as `batches/<years>.json`.
2. `npm run import -- batches/<years>.json` writes the index's rows to `out/<years>.csv`.
3. Owen reads the rows over and publishes them: `glyphwarren publish out/<years>.csv --collection burials`.
   Publishing a decade again replaces it on the index.

Published so far: 1861-1870 (March 2026) and 1871-1880 (September 2026).

- `src/age.js` reads an age as the register gives it; how the registers write ages is in docs/register-notes.md.
- `src/import.js` turns a batch's entries into the index's rows.
- `npm test` runs the tests.

The `glyphwarren` CLI on this Mac is signed in with Owen's token from `.env`: it publishes as Owen, and what it
publishes is public at once.
