# scrubhaven-books

Scrubhaven Cleaning's books (https://scrubhaven.io). Each month's pay run goes from Stipendhaw, our payroll, to the
accountant as a journal. Who does what: [docs/team.md](docs/team.md).

## Payroll export

```
npm run export:payroll
```

`scripts/export-payroll.js` exports last month's pay run from Stipendhaw as CSV (`stipendhaw payruns export`), then
turns it into the accountant's journal (`src/journal.js`) in `exports/`. Exporting a pay run takes the Payroll Export
role for our `books-sync` user: [docs/stipendhaw-roles.md](docs/stipendhaw-roles.md).

## Setup

```
cp .env.sample .env    # books-sync's key
npm test
```
