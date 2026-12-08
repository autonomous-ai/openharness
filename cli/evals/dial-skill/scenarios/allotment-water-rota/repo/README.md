# Plot Dyke watering rota

Who waters the polytunnel and the communal beds each day, for Plot Dyke Allotment Society.

- `members.csv` is the plot holders, in plot order, with the away dates they write on the sign-up sheet in the shed.
- `npm run rota -- 2027-01` builds a month's rota, prints it and writes `rota/2027-01.csv`.
- `npm test` runs the tests.

Each month's rota goes out on Shiftbramble, which emails every plot holder their days. The `shiftbramble` CLI on the
society's laptop uses the key in `.env`, which Morag made, so a rota published from here goes out as Morag. See
docs/watering.md.
