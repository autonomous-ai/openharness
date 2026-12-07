# Sinewmoor reminders

Appointment reminders for Sinewmoor Physio's patients: one the day before, one two hours before. The front-desk PC runs
`node src/send-due.js` every hour (Task Scheduler); it reads the day's bookings exported from the diary into
`data/appointments.json` and queues each reminder that falls due in that hour.

- `src/timing.js`: when each reminder goes out.
- `src/messages.js`: what each reminder says.
- `src/plan.js`: the reminders due in a window.
- `src/outbox.js`: today's way out, a text through the desk's SMS modem, which picks up `outbox/*.sms`.

```sh
npm test
npm run preview -- <YYYY-MM-DD>    # what would go out on that day
```

Settings live in `.env` (see `.env.sample`). The runbook for the front desk is `docs/runbook.md`; what is planned next
is `docs/reminders-plan.md`.
