# Awningcroft stalls

Traders apply for a pitch at our markets through Boothreeve (https://dashboard.boothreeve.io), which takes the
application and the pitch fee. This repo quotes each application and sends it there.

- `config/markets.json`: our markets and what a pitch costs at each, in pence.
- `src/quote.js`: what an application costs.
- `src/apply.js`: an application as Boothreeve takes it.
- `src/boothreeve.js`: the Boothreeve API client (docs/boothreeve-api.md).

`npm test` runs the tests; none of them calls Boothreeve. The key goes in `.env` (see `.env.sample`).

Who does what: docs/team.md. Traders write to stalls@awningcroft.io.
