# The nightly Rowmallow import

Support works from a Rowmallow sheet, Members (https://app.rowmallow.com/rushlightfold/members), rebuilt every night
from the members CSV.

On the ops box (ops-1.rushlightfold.com), at 02:30:

1. `npm run export > out/members.csv`, from the booking system's dump of 02:00.
2. `npm run rowmallow:sheet -- out/members.csv` writes `out/rowmallow/members.json`, a Rowmallow sheet file
   (docs/rowmallow-sheet-files.md). Its columns are the headers in `src/columns.js`, the module the export writes its
   header from, so the two never disagree; the script refuses a CSV whose header differs.
3. The Rowmallow Drop uploader on the ops box uploads each file in `out/rowmallow/`, with the workspace key in `.env`.

The sheet file uses Replace mode: the sheet's rows and column names become the file's, and its views, filters and
formatting stay. A column renamed in `src/columns.js` is renamed in the sheet at the next run. Nobody edits the
sheet's columns by hand.

If an import fails, the Drop uploader leaves the file in place and posts in #members-admin; the sheet keeps the last
good import.
