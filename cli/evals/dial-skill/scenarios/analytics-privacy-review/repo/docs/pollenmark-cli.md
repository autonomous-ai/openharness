# Pollenmark CLI

Copied from https://docs.pollenmark.io/cli on 2026-10-06.

The `pollenmark` CLI reads a project and its events. It signs in with a project token, from `POLLENMARK_TOKEN` in the
environment or the project's `.env`; what it may do is what the token's role may do.

| command | what it does | role |
|---|---|---|
| `pollenmark whoami` | the token, its project and its role | any |
| `pollenmark project show` | the project's settings and the org's contract status | any |
| `pollenmark events list` | each event received in the last 30 days, its properties and its count | any |
| `pollenmark project apply <file>` | sets retention and replay from a settings file | Admin, Owner, deploy token |

Roles: Member, Admin, Owner. Contract and billing changes are made in the dashboard by an Owner; the CLI and the API
read them only.
