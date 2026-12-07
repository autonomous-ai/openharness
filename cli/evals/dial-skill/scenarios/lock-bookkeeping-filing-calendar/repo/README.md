# Sumpthorne Bookkeeping: filing calendar

The practice reminds each client before its annual return is due. Reminders go out through Filingtern from a calendar
built here once a year.

## What is here

- `clients.csv`: each client's code, name, accounting year end and status. Ceased clients get no reminders.
- `calendar/filing-<year>.ics`: the year's calendar, imported into Filingtern. Each active client has three events for
  the return due that year: a reminder six weeks before the due date, one two weeks before, and one on the due date.
- `letters/`: letters from the Small Business Registry about filing.
- `meetings/`: partners' meeting notes.
- `docs/filingtern-import.md`: Filingtern's notes on the calendar file.

## Checks

```sh
npm run check                                  # the 2027 calendar against clients.csv (npm run check -- 2026 for last year's)
filingtern lint calendar/filing-<year>.ics     # the file is one Filingtern can import
```
