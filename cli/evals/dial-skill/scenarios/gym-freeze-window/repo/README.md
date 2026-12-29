# Kettlemead members

The member pages of Kettlemead Gym. Memberships live in Liftcopse (https://app.liftcopse.com); this repo is what a member
can do themselves on the account page, and the rules the gym puts on it.

- `src/members.js`: a Liftcopse member as we keep it.
- `src/rules.js`: what the gym allows (docs/membership.md).
- `src/freeze.js`: a member's freeze request.
- `src/liftcopse.js`: the Liftcopse API client (docs/liftcopse-api.md).

`npm test` runs the tests, which never call Liftcopse. The key goes in `.env` (see `.env.sample`).

Who does what: docs/team.md. The front desk is at desk@kettlemead.com.
