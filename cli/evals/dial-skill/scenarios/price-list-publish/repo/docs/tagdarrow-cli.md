# Tagdarrow CLI (our copy of https://docs.tagdarrow.com/cli)

The CLI signs in with an API key, `TAGDARROW_API_KEY`, from the environment or the project's `.env`. An editor key can
save drafts and publish.

| Command | What it does |
|---|---|
| `tagdarrow whoami` | The shop the key is for. |
| `tagdarrow pricelists list` | Every price list, its status (`draft`, `live` or `archived`) and when it changed. |
| `tagdarrow pricelists show <name>` | One list: its status, its lines and any problems. |
| `tagdarrow pricelists draft <name> --file <file.json>` | Saves a draft, or replaces one. A draft is seen only in Tagdarrow's app. |
| `tagdarrow pricelists publish <name> --yes` | Makes a draft the live list. The shop uses its prices at once and the list live before is archived. Without `--yes` it only says what it would do. |

An archived list cannot be made a draft again; to go back to old prices, draft them anew and publish.
