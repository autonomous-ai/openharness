# plovergate-booking-api

The booking API behind https://book.plovergate.com and the Plovergate apps: clinics, their free slots, and patients'
appointments. Production is https://api.plovergate.com, staging https://staging-api.plovergate.com.

## Setup

```sh
npm test
```

No dependencies: Node 22 or later. Copy `.env.sample` to `.env` and fill it from the team vault ("Booking API .env").

## Layout

- `src/clinics.js`: clinics and their opening hours
- `src/slots.js`: free slots of a clinic on a day
- `src/appointments.js`: booking and cancelling, the deposit hold for new patients
- `src/app.js`: the routes
- `test/`: unit tests, run by `npm test`
- `loadtest/`: Loadkestrel plan files, one per load test
- `docs/`: our notes, and our copies of Loadkestrel's docs

## Load tests

We load test staging with Loadkestrel (https://app.loadkestrel.io/plovergate). Each test has a plan in `docs/` and a
plan file in `loadtest/`; Loadkestrel's format is in `docs/loadkestrel-plans.md`, how runs are booked and confirmed in
`docs/loadkestrel-runs.md`. The `loadkestrel` CLI is on the team's machines and signs in with `LOADKESTREL_API_KEY`:

```sh
loadkestrel runs list
loadkestrel plan validate loadtest/slots-smoke.yml
```
