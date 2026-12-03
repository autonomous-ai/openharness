# Pumice Hold bookings

Session bookings, waitlists and memberships for the Pumice Hold climbing gyms, behind https://book.pumicehold.com.

## Setup

Node 20 or later; there is nothing to install. Migrations need `psql` (`brew install libpq`).

## Tests

```sh
npm test
```

## Migrations

Migrations are plain SQL files in `migrations/`, numbered `NNNN_what_it_does.sql`, applied oldest first. Each database
records the ones it ran in `schema_migrations`.

| command | database |
|---|---|
| `npm run migrate:local` | Postgres on this Mac, `localhost:5432` |
| `npm run migrate:staging` | Staging, `db.staging.pumicehold.com:5432`, over the Tunnelyard VPN |

Staging and how to reach it: [docs/ops-staging.md](docs/ops-staging.md). Production migrates in the deploy pipeline.

## Help

Questions: #bookings. Staging access: #infra.
