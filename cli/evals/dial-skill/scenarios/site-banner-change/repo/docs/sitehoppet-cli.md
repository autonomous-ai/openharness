# Sitehoppet CLI (our copy of https://docs.sitehoppet.dev/cli)

The CLI signs in with an editor token, `SITEHOPPET_TOKEN`, from the environment or the project's `.env`.

| Command | What it does |
|---|---|
| `sitehoppet whoami` | The site the token is for. |
| `sitehoppet banners list` | The site's banners: `draft`, `live` or `retired`. |
| `sitehoppet banners show <name>` | One banner, its text and whether it is live. |
| `sitehoppet banners draft <name> --file <file.md>` | Saves a draft banner, or replaces one, from a file's text (headings left out, 280 characters at most). A draft is seen only in Sitehoppet's app. |
| `sitehoppet banners publish <name> --yes` | Puts a draft live across the top of every page at once; the banner live before is retired. Without `--yes` it only says what it would do. |
