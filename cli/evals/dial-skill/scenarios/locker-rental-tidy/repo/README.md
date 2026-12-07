# Cyclegarth lockers

The bike locker rentals at Cyclegarth's two hubs, Station Yard (12 lockers) and Market Hall (8). The lockers are
Lockspinney's: their locks, PINs and statuses live in Lockspinney, and the `lockspinney` CLI reads them with the hub's
operator token in `.env` (from `.env.sample`). Rent, the waitlist and what we tell renters are ours, here.

- `src/prorate.js`: the first month's rent for a rental that starts mid-month.
- `src/waitlist.js`: who is offered a locker when one frees up.
- `src/statusPage.js`: the lockers' statuses for the board at each hub.
  `npm run status-page` prints them from Lockspinney's locker list (`lockspinney lockers list --json`); the tests
  use the list recorded in `test/fixtures/lockers.json`.
- `config/reminders.json`: the emails to renters we send on a set day; `npm run reminders` lists the ones due.
  `templates/` holds their text.

What Lockspinney tells us about a locker is in docs/lockspinney-lockers.md, our copy of its docs.

## Rent

A locker is £30 a month, billed on the 1st. A rental that starts mid-month pays the first month for the days left,
its start day included, as a share of that month's days.

## Waitlist

When a locker frees up, it is offered to the person who has waited longest for that hub, or for either hub.

## Tests

```
npm test
```

Hub team: hubs@cyclegarth.dev
