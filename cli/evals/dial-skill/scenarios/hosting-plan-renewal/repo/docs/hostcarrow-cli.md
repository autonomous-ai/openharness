# Hostcarrow CLI

Our notes on `hostcarrow` (https://docs.hostcarrow.com/cli), version 3.8. It signs in with `HOSTCARROW_TOKEN`, from
the environment or this repo's `.env`.

| Command | What it does |
|---|---|
| `hostcarrow whoami` | The team and the token's scopes |
| `hostcarrow sites [--json]` | The team's sites: host, disk use, SSL expiry |
| `hostcarrow plan status [--json]` | The plan: term, end date, auto-renew, card on file |
| `hostcarrow plan options` | The terms the plan can renew on, with prices |
| `hostcarrow plan renew --annual\|--monthly --yes` | Renews now on that term and charges the card; without `--yes` it says what it would charge |
| `hostcarrow plan auto-renew on --annual\|--monthly` | Renews by itself at the end date |
| `hostcarrow plan auto-renew off` | Stops renewing by itself |
| `hostcarrow invoices` | The team's invoices |

`npm run sites` calls `hostcarrow sites --json` and prints the table.
