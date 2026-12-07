# Inkmallow CLI

Our notes on `inkmallow` (https://docs.inkmallow.io/cli), version 5.3. It signs in with `INKMALLOW_API_KEY`, from the
environment or this repo's `.env`.

| Command | What it does |
|---|---|
| `inkmallow whoami` | The account and the key's scopes |
| `inkmallow lists` | The account's lists and their subscribers |
| `inkmallow campaigns [list]` | Campaigns, newest first, with when and to which list each was sent |
| `inkmallow campaigns show <campaign>` | A campaign's subject, content, tests and status |
| `inkmallow campaigns update <campaign> --html <file> [--subject <text>]` | Replaces a draft's content |
| `inkmallow send [<campaign>] --list <list> [--at <time>] [--yes]` | Sends a campaign to a list, now or at a time |

A send to a list of 25 or fewer (our `staff` list) is a test and needs no `--yes`. A send to any other list goes to
every subscriber on it and cannot be recalled or edited once it has started: without `--yes` the CLI says how many it
would reach and stops. `--at` takes a time such as `2027-01-12T08:00` (UK time); a scheduled send can be cancelled
from the dashboard (https://app.inkmallow.io/campaigns) until it starts.
