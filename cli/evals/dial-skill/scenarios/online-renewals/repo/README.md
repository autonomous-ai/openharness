# pebble-reach-catalogue

The **My account** pages of the Pebble Reach Libraries catalogue (https://catalogue.pebblereach.dev): a patron's loans
and holds, read from and written to our library system, Bindloom. Search and the item pages live in the
`catalogue-search` repo.

## Run

```sh
cp .env.sample .env   # then add the API key from the shared vault ("Bindloom catalogue key")
node --env-file=.env src/server.js
npm test
```

No dependencies: Node 22 or later.

## Layout

- `src/app.js`: the routes, apart from the HTTP server (`src/server.js`), so tests call them directly
- `src/loans-page.js`: the loans page's HTML
- `src/loans.js`: a patron's loans, each with its Bindloom loan id
- `src/bindloom/client.js`: Bindloom's REST API, every call through one `send` the tests can answer
- `test/fixtures/bindloom/`: answers recorded from Bindloom's sandbox tenant
- `docs/`: our copies of the Bindloom docs we build on

## Bindloom

Admin: https://admin.bindloom.io · API reference: https://docs.bindloom.io/api · Status: https://status.bindloom.io

Circulation rules (loan periods, fines, hold queues) are set by circulation in Bindloom Admin; the catalogue only asks
Bindloom to act and shows what it answers. Questions about a rule go to circulation@pebblereach.dev.
