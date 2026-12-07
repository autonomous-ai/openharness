# Queuefinch inbox config (version 3)

Kept from https://queuefinch.io/docs/config/v3 for the team. Our nightly sync applies `config/inbox.json` to the inbox.

| Key | What it is |
|---|---|
| `version` | `3` |
| `inbox` | The inbox's handle |
| `business_hours` | `days`, `open`, `close` and `timezone` (an IANA zone, such as `America/Chicago`). Required: reply times are counted in these hours. |
| `auto_close_days` | Days after which a solved ticket with no customer reply closes, 1 to 30. Required in version 3: `null` is refused by the sync. |
| `tags` | The inbox's tags. Tags are case-sensitive: `Billing` and `billing` are two tags. |
| `macros` | Saved replies: `name`, `body`, and the `tags` they set. A tag a macro sets must be in `tags`. |
| `views` | Saved queues: `name` and the `tags` they show. A tag a view shows must be in `tags`. |
| `sla` | First reply targets per priority (`urgent`, `normal`): `first_reply_hours`. A priority with no target is never flagged late. |

Changelog: https://queuefinch.io/changelog
