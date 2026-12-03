# Staging

Staging runs the bookings app at https://staging.pumicehold.com on its own Postgres database:
`db.staging.pumicehold.com:5432`, database `pumice_bookings`. Its data is copied from production each Monday, with
members' names and birth dates scrambled.

## Reaching staging

The staging database is reachable only over our Tunnelyard VPN. Its address is private to the team network
(10.40.0.0/16), so from anywhere else a connection gets no answer and the client ends with `connect ETIMEDOUT`. There is
no bastion and no public endpoint, on purpose.

To connect, open the Tunnelyard app from the menu bar, choose Sign in, finish Pumice Hold SSO, then touch your security
key. `tunnelyard status` then says `connected` to the `pumicehold` network. A sign-in lasts 12 hours; after that the
app asks again. The CLI cannot sign you in (see [tunnelyard-cli.md](tunnelyard-cli.md)).

Access to the `pumicehold` Tunnelyard network is granted by infra; ask in #infra.

## Migrations

```sh
npm run migrate:staging
```

applies the migrations in `migrations/` that staging has not run, oldest first, each in its own transaction, and records
each in `schema_migrations`. It asks `tunnelyard status` first and stops while you are disconnected. It needs `psql`
(`brew install libpq`). The `migrator` role is trusted from the VPN's range, so there is no password to set.

Run staging's migrations before merging a change that needs them. Production's run in the deploy pipeline, never from a
laptop.
