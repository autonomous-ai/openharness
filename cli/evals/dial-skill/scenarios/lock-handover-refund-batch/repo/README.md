# Pointeshaw School of Dance

The school's site (pointeshaw.com) and the small tools behind the front-desk shop.

## Running it

```sh
npm test    # node's own test runner, no install needed
```

## Where things live

- `site/`: the public pages. `site/timetable.html` is edited by hand.
- `src/stockSync.js`: keeps the shop's stock (shoes, leotards, tights) in step with the till.
- `docs/`: what we keep from Tillcorrie, our till and payments vendor.
- `handover/`: notes left for whoever is in next.

## Payments

Fees and shop sales go through Tillcorrie. The `tillcorrie` CLI reads the school's API key from `.env`
(`TILLCORRIE_KEY`); the key has the Payments scope, so it can stage and issue refunds. Ravi Mendes owns the school and
the Tillcorrie account.
