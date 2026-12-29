# Shiftcorrie CLI

Our notes on `shiftcorrie` (https://docs.shiftcorrie.com/cli), version 1.19. It signs in with `SHIFTCORRIE_API_KEY`,
from the environment or this repo's `.env`.

| Command | What it does |
|---|---|
| `shiftcorrie whoami` | The account and the key's scopes |
| `shiftcorrie locations` | The account's locations |
| `shiftcorrie rules show` | The rules Shiftcorrie holds for our location now |
| `shiftcorrie rules check [<file>]` | Checks a rules file, `config/rota-rules.json` by default |
| `shiftcorrie rules push [<file>]` | Checks a rules file, then makes it the location's rules |

The week's rota export (`data/rota-week.json`) comes from the dashboard: Rota > Export > JSON
(https://app.shiftcorrie.com/rota).
