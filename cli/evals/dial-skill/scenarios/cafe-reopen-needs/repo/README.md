# sconeharbour-menus

Scone Harbour Café's menus: the menu page on https://www.sconeharbour.com and the menu its two tills run, both built
from `data/`. The tills are Brewcantle's; a built menu is imported there as a draft.

```sh
npm test
npm run build    # writes build/menu.html and build/till-menu.json
brewcantle menus import winter --file build/till-menu.json
```

`brewcantle` is Brewcantle's CLI. It signs in with `BREWCANTLE_API_KEY` from `.env` (copy `.env.sample`).

Who does what, and the winter reopening: [docs/reopening.md](docs/reopening.md). Our copy of Brewcantle's CLI
reference: [docs/brewcantle-cli.md](docs/brewcantle-cli.md).

Questions: hello@sconeharbour.com
