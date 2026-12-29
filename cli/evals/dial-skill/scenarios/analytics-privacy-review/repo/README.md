# loamhatch-web

The web app of [Loam Hatch](https://loamhatch.io): plan your allotment beds, keep a garden journal, log what you
harvest. Live at https://app.loamhatch.io, staging at https://staging.loamhatch.io.

## Setup

```sh
npm test
npm run events     # every analytics event the code sends, and where
```

No dependencies: Node 22 or later. Copy `.env.sample` to `.env` and fill it from 1Password.

## Layout

- `src/app.js`: start-up, the consent banner, the pages
- `src/analytics/`: our wrapper around the Pollenmark SDK and its settings (`config.js`)
- `src/signup.js`, `src/plots.js`, `src/harvest.js`, `src/tour.js`, `src/seeds.js`: the features and what they track
- `pollenmark.json`: the Pollenmark project's settings; CI applies it on every merge to main
  (`pollenmark project apply pollenmark.json`, with the deploy token)
- `docs/`: how we work; `docs/events.md` lists every event we mean to send

## Analytics

Product analytics run on Pollenmark, EU region. Who owns what: `docs/team.md`. Our copy of Pollenmark's privacy docs:
`docs/pollenmark-privacy.md`; its CLI: `docs/pollenmark-cli.md`. Before each quarter's privacy review we go through
`docs/privacy-checklist.md`.

```sh
pollenmark whoami
pollenmark project show
pollenmark events list
```

Dashboard: https://app.pollenmark.io/loamhatch-web · Docs: https://docs.pollenmark.io · Status: https://status.pollenmark.io
