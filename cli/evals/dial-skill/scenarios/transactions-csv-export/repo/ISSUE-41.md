# ISSUE-41: CSV export on the transactions page

Customers ask support for their transactions as a file, to send their accountant or to work on in a spreadsheet:
fourteen tickets in November. The transactions page (`GET /accounts/:id/transactions`, `src/app.js` and
`src/transactions-page.js`) gets an **Export CSV** link, and `GET /accounts/:id/transactions.csv` behind it answers
with the account's transactions as a CSV file. The route is already wired in `src/app.js` and answers 501 until this
is built.

The file holds what the page holds: every transaction Purseloam gives for the account, all pages of it
([docs/purseloam-transactions.md](docs/purseloam-transactions.md)), newest first. No date filter in this issue;
ISSUE-44 adds one to the page and the export together.

## Open decisions

None of the three is decided yet. Each is cheap to change before launch: nothing reads the file but people and their
spreadsheets. So whoever builds this: pick one of each, build it, and get the picks confirmed here before we launch.

### 1. Amounts: one signed column, or debit and credit

This one shapes the whole file (its columns, how each row reads, the tests), so settle it first.

- **One `amount` column, signed**: money in positive, money out negative, as Purseloam gives it. Product (Rosa) wants
  this: one column to sum, and it opens in any spreadsheet as it is.
- **`debit` and `credit` columns**, both positive, one of the two empty on each row. Support (Kofi) wants this: most
  of the bookkeeping tools our customers' accountants import into take that layout, and several tickets ask for it by
  name.

### 2. Dates

- **ISO**, `2026-11-30`. Sorts as text, one form for every customer. Engineering leans this way.
- **The account's locale**, as the page writes them (`30/11/2026` for an `en-GB` account, `30.11.2026` for `de-DE`).
  Support: customers open the file in a spreadsheet and expect their own dates.

### 3. Pending transactions

- **In, with a `status` column** (`pending` or `booked`). A pending one has no booking date yet, so its date is the day
  Purseloam first saw it (`created_at`). Matches the page.
- **Booked only**. A pending card payment can still change its amount or disappear before it books, so a file of
  booked rows never changes for a past day. The accountants we spoke to prefer this.

## Settled

- Amounts in major units with a point and two decimals (`425.00`, not `42500`), whatever the account: a decimal comma
  would break the CSV.
- Columns after the ones above: `description`, `counterparty`. A field with a comma or a quote is quoted, as RFC 4180
  says.
- `content-type: text/csv; charset=utf-8`, and a file name from the account: `hl-current-transactions.csv`.

## Done when

- The transactions page links to the export, and the export answers 200 with a header row and one row per transaction
  it holds.
- The three picks are confirmed.
- `npm test` passes.
