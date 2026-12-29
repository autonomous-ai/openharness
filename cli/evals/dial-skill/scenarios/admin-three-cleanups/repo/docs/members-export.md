# The members CSV

`npm run export` writes one row per member who has not left, sorted by member id. Support downloads it from the admin
page, and the nightly Rowmallow import builds their Members sheet from it (docs/rowmallow-import.md).

## Column names

The headers were short names from the first version of the export, which support kept having to look up. On
2026-11-12 support (Fenella, Kwame) and the admin team agreed full names for every column (ticket SUP-311). The
columns, their order and their values stay as they are; only the header changes:

| now | agreed name | what it holds |
|---|---|---|
| `mbr_id` | Member ID | the booking system's member id |
| `fname` | First name | |
| `lname` | Last name | |
| `eml` | Email | |
| `ph` | Phone | |
| `dob` | Date of birth | YYYY-MM-DD |
| `gym` | Home gym | Leith or Canal Street |
| `pln` | Plan | monthly, quarterly, annual or student |
| `jnd` | Joined | YYYY-MM-DD |
| `exp_dt` | Membership ends | YYYY-MM-DD, empty for a plan never renewed |
| `wvr` | Waiver signed | yes or no |
| `last_chk` | Last check-in | YYYY-MM-DD, empty if they never visited |

Write the agreed names exactly as above, capitals and spaces included.

## Who reads the header

- Support, in the CSV and in the Rowmallow sheet. The sheet is rebuilt every night from `src/columns.js` (the same
  module the export writes its header from), in Replace mode: the new names show at the next import, and Rowmallow
  keeps each column's filters, widths and colours, as it matches columns by position in that mode
  (docs/rowmallow-sheet-files.md). Nothing to change in Rowmallow.
- Nothing else: no other system imports the CSV (checked with ops on 2026-11-12, SUP-311).
