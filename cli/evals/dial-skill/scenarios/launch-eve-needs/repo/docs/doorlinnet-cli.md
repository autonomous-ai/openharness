# Doorlinnet CLI (our copy of https://docs.doorlinnet.com/cli)

The CLI signs in with an API key, `DOORLINNET_API_KEY`, from the environment or the project's `.env`. A box office
editor key can set up, check and open shows.

| Command | What it does |
|---|---|
| `doorlinnet whoami` | The box office the key is for, and its role. |
| `doorlinnet shows list` | Every show and its status (`draft`, `on sale` or `closed`). |
| `doorlinnet shows show <id>` | One show: its status, performances, seats and price bands. |
| `doorlinnet shows check <id>` | Checks a draft's seat plan, prices and performances. |
| `doorlinnet shows open <id> --yes` | Puts a draft on sale and emails the members list. Without `--yes` it only says what it would do. |
