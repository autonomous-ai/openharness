# Shipsheave CLI (our copy of https://docs.shipsheave.io/cli)

The CLI signs in with a token, `SHIPSHEAVE_TOKEN`, from the environment or the project's `.env`. A deployer token can
promote releases and set staging's secrets.

| Command | What it does |
|---|---|
| `shipsheave whoami` | The team, and the token's role. |
| `shipsheave releases list` | Every release, where it runs (`on staging`, `on production` or `retired`) and when it was built. |
| `shipsheave releases show <id>` | One release: what it holds, its commit, its checks and where it runs. |
| `shipsheave releases promote <id> --to production --yes` | Makes a staging release the live one. Without `--yes` it only says what it would do. |
| `shipsheave env list <staging\|production>` | An environment's secrets, by name, and whether each is set. Values are never shown. |
| `shipsheave env set <staging\|production> NAME=value` | Sets a secret. Production's need an owner. |
