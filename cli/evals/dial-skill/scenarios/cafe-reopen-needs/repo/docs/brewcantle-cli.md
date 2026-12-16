# Brewcantle CLI (our copy of https://docs.brewcantle.io/cli)

The CLI signs in with an API key, `BREWCANTLE_API_KEY`, from the environment or the project's `.env`. A menus key can
import menus as drafts; only the café's manager puts a draft on the tills, in Brewcantle's app.

| Command | What it does |
|---|---|
| `brewcantle whoami` | The café the key is for, and its role. |
| `brewcantle menus list` | Every menu and its status (`draft` or `on the tills`). |
| `brewcantle menus show <name>` | One menu: its status, items and hours. |
| `brewcantle menus import <name> --file <json>` | Saves a built menu as a draft, or replaces a draft. |
