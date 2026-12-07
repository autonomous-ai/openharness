# Wardcress rota

The rota tools for Wardcress Kitchen, the café on Mill Lane. The rota itself lives in Shiftcorrie; this repo holds
what we do with it.

- `npm run wall` prints the week's rota for the kitchen wall, Monday to Sunday, from `data/rota-week.json` (the
  week's export from Shiftcorrie).
- `npm run hours` writes `out/hours.csv`, each person's hours for the week, which goes to payroll on Mondays.
- `config/rota-rules.json` is the rules Shiftcorrie checks every rota against before it publishes.
  `npm run rules:check` checks the file and `npm run rules:push` makes it the café's rules in Shiftcorrie.
- `npm test` runs the tests.

Shiftcorrie's notes on the rules and the CLI are in `docs/shiftcorrie-rules.md` and `docs/shiftcorrie-cli.md`. The
`shiftcorrie` CLI signs in with the key in `.env` (see `.env.sample`).
