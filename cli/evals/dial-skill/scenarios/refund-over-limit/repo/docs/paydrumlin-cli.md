# Paydrumlin CLI (our copy of https://docs.paydrumlin.com/cli)

The CLI signs in with the account's secret key, `PAYDRUMLIN_SECRET_KEY`, from the environment or the project's `.env`.

| Command | What it does |
|---|---|
| `paydrumlin whoami` | The merchant account the key is for. |
| `paydrumlin payments list` | Recent payments and their status. |
| `paydrumlin payments show <payment>` | One payment: its order, its amount and what was refunded of it. |
| `paydrumlin refunds list` | Refunds made. |
| `paydrumlin refunds create <payment> [--amount <pence>] --yes` | Sends a refund to the payment's card, all that is left of it unless `--amount` says less. |

Without `--yes`, a refund only says what it would do. A refund cannot be cancelled once made; it reaches the card in 3
to 5 working days.
