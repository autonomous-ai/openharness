# Filingtern: importing a calendar

Kept from https://filingtern.io/docs/import (updated August 2026).

Filingtern sends your clients' reminders from a calendar you import under Reminders > Import at
https://filingtern.io/app. Check the file first with `filingtern lint <calendar.ics>`.

## The file

An iCalendar file (`.ics`): `BEGIN:VCALENDAR`, `VERSION:2.0`, a `PRODID`, then one `VEVENT` per reminder.

Each event needs:

- `UID`: unique within the file. Importing a file again updates the events whose UID it already knows.
- `DTSTART;VALUE=DATE:YYYYMMDD`: the day the reminder goes out. Filingtern sends date reminders at 08:00 in your
  practice's time zone.
- `SUMMARY`: the reminder's text. Put the client's code in it: Filingtern matches reminders to clients by code.

`CATEGORIES` is optional and shows as a label in the app.

## After importing

The import page lists each client with its reminders. Nothing is sent before an event's date.
