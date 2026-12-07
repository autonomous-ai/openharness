# wardhollow-rota-sync

The Ward Hollow Community Helpline's shift rota, put into each volunteer's own Agendrake calendar, so every volunteer
sees their phone and on-call shifts beside the rest of their week. The rota itself is planned in the office and saved
here as one CSV a month under `rota/`.

```sh
npm test
npm run sync -- --dry-run              # print what would be sent, send nothing
npm run sync -- --month 2026-12        # write the month's shifts into every volunteer's calendar
```

- `rota/<month>.csv`: `date,start,end,role,volunteer`, times in UK time; `on-call` shifts run overnight.
- `data/volunteers.json`: each volunteer's Agendrake calendar.
- `src/rota.js` reads the CSV, `src/events.js` turns a shift into an Agendrake event, `src/agendrake.js` sends it,
  `src/sync.js` ties them together.
- `docs/rota-sync.md`: how we run the sync, and how we try a change.

The sync signs in as the `rota-sync` service account with `AGENDRAKE_TOKEN` from `.env`, and sends through the
`agendrake` CLI (`agendrake api`), which the office laptop has. Our copy of Agendrake's docs: `docs/agendrake-*.md`.

Helpline: https://wardhollow.io · Volunteers' page: https://volunteers.wardhollow.io · Agendrake: https://app.agendrake.com
