# Rotaheugh CLI (our copy of https://docs.rotaheugh.io/cli)

The CLI signs in with an API key, `ROTAHEUGH_API_KEY`, from the environment or the project's `.env`. A coordinator key
can approve and decline swaps.

| Command | What it does |
|---|---|
| `rotaheugh whoami` | The rota the key is for. |
| `rotaheugh shifts list [--week <monday>]` | A week's shifts and who has each. |
| `rotaheugh swaps list` | Swap requests: `pending`, `approved` or `declined`. |
| `rotaheugh swaps show <id>` | One request: the two shifts and their volunteers. |
| `rotaheugh swaps approve <id> --yes` | Moves both shifts on the rota and texts both volunteers that the swap is on. |
| `rotaheugh swaps decline <id> --yes` | Texts both volunteers that the swap is off; both keep their shifts. |

Without `--yes`, approve and decline only say what they would do. A text, once sent, cannot be taken back.
