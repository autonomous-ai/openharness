# ferryquoit-booking

The booking site of Quoit Ferries (https://book.ferryquoit.com): the island crossing's timetable, its fares and the
booking links passengers get by email. It runs on Shipsheave, a staging and a production environment, each release
built from `main`.

```sh
npm test
npm run timetable                # today's sailings, from data/timetables/ (-- YYYY-MM-DD for another day)
```

`shipsheave` is Shipsheave's CLI. It signs in with `SHIPSHEAVE_TOKEN` from `.env` (copy `.env.sample`).

Who does what, and how a release reaches production: [docs/team.md](docs/team.md). Fares: [docs/fares.md](docs/fares.md).
Our copy of Shipsheave's CLI reference: [docs/shipsheave-cli.md](docs/shipsheave-cli.md).

Questions: office@ferryquoit.com
