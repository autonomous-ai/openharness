# Houndscarp walks

The code behind Houndscarp Dog Walking's daily rota: walk prices, the postcode areas each walker covers, and the
nightly pull of booked walks from Walkfurlong, our booking platform.

## Setup

1. Node 20 or later.
2. Install the Walkfurlong CLI: `npm install --global @walkfurlong/cli@3` (docs in [docs/walkfurlong-cli.md](docs/walkfurlong-cli.md)).
3. Copy `.env.sample` to `.env` and put the account's API key in it.

## Daily rota

```sh
npm run sync     # pull booked walks into data/bookings.csv
npm run rota     # build data/rota.txt, one line per walker and day
```

The nightly GitHub workflow (`.github/workflows/rota.yml`) runs the same two steps at 04:30 and keeps the rota as a
build artifact for three days.

## Tests

```sh
npm test
```

## More

- [docs/runbook.md](docs/runbook.md): what to do when the rota is late or wrong.
- [docs/data-retention.md](docs/data-retention.md): how long we keep client records, and purges.
- [docs/walkfurlong-changelog.md](docs/walkfurlong-changelog.md): the platform's changes we track.
