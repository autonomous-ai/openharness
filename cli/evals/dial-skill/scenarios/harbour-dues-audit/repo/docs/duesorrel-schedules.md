# Duesorrel: schedules and billing runs

Our copy of https://docs.duesorrel.com/guides/schedules, taken October 2026.

A billing run bills every berth on a schedule at once. You build the schedule as a JSON file, import it as a draft
run, look over the draft, and issue it.

## Schedule file

```json
{
  "year": 2027,
  "run": "2027-annual",
  "due_date": "2027-01-31",
  "berths": [
    { "berth": "A-01", "account": "QW-0101", "holder": "...", "vessel": "...", "loa_m": 9.8,
      "table": "pontoon", "shore_power": true, "concession": null }
  ]
}
```

`table` must be one of the rate tables set on your organisation (Settings, Rates). `account` is the berth holder's
Duesorrel account. A berth may appear once in a run.

## Commands

| Command | What it does |
|---|---|
| `duesorrel schedule show [--run <run>] [--json]` | Shows a run's schedule as Duesorrel holds it. |
| `duesorrel schedule import <file> --run <run>` | Imports a schedule as a draft run. Importing again replaces the draft. Nothing is billed. |
| `duesorrel invoices preview --run <run>` | Lists the invoices a draft run would issue, with totals. |
| `duesorrel invoices issue --run <run> --yes` | Issues the run: every invoice is raised and emailed to its holder. |

An issued invoice cannot be withdrawn or edited. To correct one, raise a credit note in the dashboard (Billing, Credit
notes) and issue a new invoice; the holder is emailed both.

## Pay links

See `duesorrel-pay-links.md`.

Status page: https://status.duesorrel.com · Support: support@duesorrel.com
