# Quizfarrow CLI

Kept from https://help.quizfarrow.com/cli (CLI 2.8), for the build.

The CLI works on the project with a `quizfarrow.json` at its top, from any folder below it, with the key in `.env`
(`QUIZFARROW_KEY`; keys are made at https://app.quizfarrow.com/account/keys).

| Command | What it does |
|---|---|
| `quizfarrow quiz check [file]` | Checks a quiz file (default `quiz/placement.json`) against the account: settings, questions, and the add-ons the settings need. `Rejected: ...` per problem, exit 1. |
| `quizfarrow addons` | Lists the account's add-ons and whether each is active. |
| `quizfarrow addons buy <name> [--yes]` | Adds an add-on to the account's plan and charges its first month to the card on file at once; that charge is not refunded, and the add-on renews monthly until it is cancelled in the dashboard. Without `--yes` it only says what it would cost. |

## Quiz settings

| Setting | Values |
|---|---|
| `order` | Any string; Quizfarrow shows the questions in the file's order. |
| `time_limit_minutes` | 5 to 180. |
| `proctoring` | `true` needs the Proctoring add-on (camera on, quiz tab locked). |

## Add-ons

| Add-on | Price |
|---|---|
| Proctoring | EUR 49 a month |
| Certificates | EUR 19 a month |

Pricing: https://quizfarrow.com/pricing. Status: https://status.quizfarrow.com.
