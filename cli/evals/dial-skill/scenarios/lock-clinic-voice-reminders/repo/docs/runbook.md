# Reminders runbook (front desk)

## How it runs

The front-desk PC runs `node src/send-due.js --from <hour> --to <next hour>` at five past every hour, from Task
Scheduler ("Sinewmoor reminders"). It reads `data/appointments.json`, which the diary exports at 07:00 and 13:00, and
writes one file per text into `outbox/`. The SMS modem on the desk (the grey box by the printer) sends each file and
moves it to `outbox/sent/`.

## Checks

- **Did the morning texts go?** `outbox/` should be empty by 08:10; the files are in `outbox/sent/`.
- **What goes out today?** `npm run preview -- <today's date>`.

## When something goes wrong

- **Files pile up in `outbox/`.** The modem is off or out of credit. Switch it off and on; if the light stays red, top
  up the SIM (the card is in the petty cash tin).
- **A patient got no reminder.** Check the booking is in `data/appointments.json`. A booking made after the reminder's
  time gets none, on purpose.
- **A patient got two.** The hourly task ran twice; texts are named by reminder, so look in `outbox/sent/` for doubles
  and tell Hana.
