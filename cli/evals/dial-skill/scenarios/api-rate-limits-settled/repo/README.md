# wealdspinner-api

The public weather API at https://api.wealdspinner.io: current conditions, forecasts and history for the places we
measure, sold by plan (https://wealdspinner.io/pricing). Gatewhelk sits in front of it and forwards every `/v1/` call
here; this repo is the app behind it.

## Run

```sh
npm test
npm start             # http://localhost:3000/v1/current?place=lewes
```

Locally, keys come from `data/api-keys.json` and the weather from `data/observations.json`.

## Layout

- `src/app.js`: the routes, apart from the HTTP server (`src/server.js`), so the tests call them directly
- `src/keys.js`, `src/weather.js`: API keys and their plans, the data we serve
- `config/plans.json`: what each plan gets
- `gateway/routes.json`: Gatewhelk's routes to this app, pushed by the deploy pipeline
- `docs/api.md`: the reference our customers read
- `docs/decisions/`: the decisions we took and why, one record each
- `docs/ops.md`: how the API runs in production
- `docs/gatewhelk-*.md`: our copy of Gatewhelk's docs

Gatewhelk: https://console.gatewhelk.dev/wealdspinner · Docs: https://docs.gatewhelk.dev

Questions: api@wealdspinner.io
