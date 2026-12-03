# fernquarto-shop-core

Accounts, catalog, cart, checkout and downloads for the Fern Quarto sheet music shop (https://shop.fernquarto.io), shared
by the web app and the nightly jobs. No dependencies to install: Node 22 or later is all it needs.

## Scripts

- `npm test`: the unit tests, with `node --test`.
- `npm run smoke`: after any change to the Quillmesh SDK, sends one message of each kind we send to our Quillmesh
  sandbox project and prints how many were taken. It reads `QUILLMESH_SANDBOX_TOKEN` from `.env`.

## Configuration

`.env` (never committed) holds the production values the web app and the jobs read:

- `SHOP_BASE_URL`, `FILES_BASE_URL`: where the shop and the score PDFs live.
- `QUILLMESH_WRITE_KEY`: the production key events are sent with. Without it the client keeps events in memory and
  sends nothing, which is what the unit tests rely on.
- `QUILLMESH_SANDBOX_TOKEN`: for `npm run smoke` only.

## Analytics

Product events go to Quillmesh; which events we send and why is in `docs/quillmesh-events.md`.

The build box has no registry access, so the SDK is vendored: one folder per release under `vendor/`
(`quillmesh-sdk-<version>`), and `src/lib/analytics.js` loads the one we run. A release we move to is copied in beside
the old one first; the old folder goes once nothing loads it.

Questions about the shop's data: analytics@fernquarto.io
