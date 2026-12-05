# fennelbight-routes-api

The API behind the Fennelbight driver app: the day's routes, their stops, and where each stop is up to. It runs as a
function on the platform at https://api.fennelbight.com; the planner writes the routes, we serve them to drivers.

## Working on it

```sh
npm test         # unit tests, and a check that docs/api-reference.md matches openapi.json
npm run docs     # writes docs/api-reference.md from openapi.json
npm run build    # writes dist/, what the platform runs, with source maps
```

No dependencies: Node 22 or later is all it takes. Copy `.env.sample` to `.env` and fill it from 1Password.

## Layout

- `src/handler.js`: the platform's entry point and the route table
- `src/routes.js`, `src/stops.js`: the endpoints
- `src/store.js`: routes and stops as the planner writes them
- `src/monitoring.js`: what we send to Stackmorrow when something fails
- `openapi.json`: the API spec, the source of `docs/api-reference.md`
- `scripts/`: build and docs
- `CHANGELOG.md`: what changed in each release; new entries go under "Unreleased"

## Errors

Failures go to Stackmorrow, project `routes-api` (https://app.stackmorrow.io/fennelbight/routes-api). Each event
carries the release (the version in package.json), and Stackmorrow shows our source in stack traces once that
release's source maps are uploaded. See [docs/releasing.md](docs/releasing.md).

## Releasing

[docs/releasing.md](docs/releasing.md).

Owner: routes team (#routes-api). Planner and driver app questions: https://wiki.fennelbight.com/routes
