# almsbrook-grants-desk

Almsbrook Community Trust's grants desk (https://almsbrook.io/grants): the grants we hold, the reports each funder asks
for, and the reminders we send ourselves before each report is due.

## Layout

- `data/grants.json`: every grant and its reports, exported from Grantlathe (Grants → Export JSON).
- `config/reminders.json`: the reminders: one entry per report, with its due date and the days before it we are
  reminded. Our habit is two weeks and two days.
- `funders/`: each funder's letters and our notes of what they told us.
- `planning/`: the yearly grants plan.
- `src/`: the reminder schedule and the daily job.
- `docs/`: our copy of Grantlathe's API docs.

## Reminders

```
npm run reminders
```

prints every reminder day. Each morning the office server's cron runs `node src/daily.js --send`, which posts that day's
reminders to Grantlathe as tasks for the assignee, using the key in `.env` (`GRANTLATHE_API_KEY`, see `.env.sample`).

`npm test` checks that every report still to send has reminders, at the due date Grantlathe holds for it.

Grants desk: grants@almsbrook.io
