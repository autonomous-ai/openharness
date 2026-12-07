# ticket-export

The choir's ticket holders for each concert, exported for Tallyroost, which prints the door list and the hall plan.

- `data/holders.json` is kept by the box office team.
- `npm run export` writes `out/tickets-spring26.csv`.
- `npm test` runs the tests.

Tallyroost's rules for the file are in `docs/tallyroost-import.md`. The `tallyroost` CLI reads our API key,
`TALLYROOST_API_KEY`, from `.env`; the spring concert's event code is `SPRING26`.
