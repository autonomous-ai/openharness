# CI notes

Our CI runs on Kilnrun (https://app.kilnrun.dev/quernvale). The pipeline is `.kilnrun.yml`; the `kilnrun` CLI is
installed on the team's machines and signs in with `KILNRUN_TOKEN` from `.env`.

Our Kilnrun org, `quernvale`, is on the Free plan: every job runs on `kiln-2core`, which costs us nothing. Runner sizes
and prices are in `docs/kilnrun-runners.md`.

## Jobs

- `lint`: `npm run lint`, on every push and pull request.
- `test`: `npm test`, the unit tests under `test/`.
- `e2e`: `npm run e2e`, the checkout suite under `e2e/`, after `test` passes. It runs against a fresh build of the shop
  and uses every core it gets.

## Volume, October 2026

| job | runs | minutes a run on kiln-2core | minutes |
|---|---|---|---|
| lint | 412 | 1 | 412 |
| test | 412 | 3 | 1,236 |
| e2e | 380 | 21 | 7,980 |

Kilnrun's sizing guide puts a suite like our e2e at about 6 minutes a run on `kiln-8core`. At our volume:

- e2e on kiln-8core: about 380 runs of 6 minutes, 2,280 minutes a month
- at $0.024 per minute, about $55/month
