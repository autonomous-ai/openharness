# bradawl-row-loans

The loans desk of the [Bradawl Row Tool Library](https://bradawlrow.com): members borrow drills, saws, ladders and the
rest for a week at a time. This is the app the volunteers on the desk use: loans out, returns in, and what members pay,
charged through Dueslate, which also takes our membership dues.

## Run

```sh
cp .env.sample .env   # the loans desk key is in the volunteers' vault ("Dueslate loans desk")
node --env-file=.env src/server.js
npm test
```

No dependencies: Node 22 or later.

## Layout

- `src/app.js`: the desk's routes, apart from the HTTP server (`src/server.js`), so the tests call them directly
- `src/loans.js`, `src/directory.js`: loans, and members and tools by id (`data/`)
- `src/dates.js`: calendar dates, which is all the desk counts in
- `src/dueslate/client.js`: Dueslate's API, every call through one `send` the tests can answer
- `test/fixtures/dueslate/`: answers recorded from Dueslate's sandbox

## Decisions

How the library runs is decided at the members' meetings and written down in `docs/decisions/`. The desk app does
what those records say; a change to a rule is a new record first.

Dueslate: https://app.dueslate.com · API docs: https://docs.dueslate.com · Status: https://status.dueslate.com
