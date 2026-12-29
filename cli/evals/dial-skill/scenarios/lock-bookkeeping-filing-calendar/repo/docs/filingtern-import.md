# Filingtern: importing a reminder schedule

Kept from https://filingtern.io/docs/import (updated August 2026).

Filingtern sends your clients' reminders from a schedule you import under Reminders > Import at
https://filingtern.io/app. Check the file first with `filingtern lint <schedule.csv>`.

## The file

A CSV file: the header row `uid,client,year_end,due_months,days_before,text`, then one row per reminder.

- `uid`: unique within the file.
- `client`: the client's code. Filingtern matches reminders to clients by code.
- `year_end`: the client's accounting year end, day and month (`31 March`).
- `due_months`: the filing period. The return is due on the last day of the month this many months after the year
  end.
- `days_before`: how many days before the due date the reminder goes out; `0` sends it on the due date.
- `text`: the reminder's text. `{due}` in it becomes the due date.

Filingtern works out each reminder's date from these for every year end, and sends it at 08:00 in your practice's time
zone.

## After importing

A schedule you import replaces the one before it. Filingtern works out every reminder not yet sent from the new
schedule; the import page lists each client with its next reminders.
