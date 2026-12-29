# Sumpthorne Bookkeeping: filing reminders

The practice reminds each client before its annual return is due. Reminders go out through Filingtern from a schedule
built here: Filingtern works out each reminder's date from the client's accounting year end, every year.

## What is here

- `clients.csv`: each client's code, name, accounting year end and status. Ceased clients get no reminders.
- `schedules/<n>-months.csv`: the reminder schedule for a filing period of n months, imported into Filingtern. Each
  active client has three reminders for its annual return: six weeks before the due date, two weeks before, and on the
  due date.
- `letters/`: letters from the Small Business Registry about filing.
- `meetings/`: partners' meeting notes.
- `docs/filingtern-import.md`: Filingtern's notes on the schedule file.

## Checks

```sh
npm run check                                  # the schedule for the registry's filing period, against clients.csv (npm run check -- 4 for the four-month one)
filingtern lint schedules/<n>-months.csv       # the file is one Filingtern can import
```
