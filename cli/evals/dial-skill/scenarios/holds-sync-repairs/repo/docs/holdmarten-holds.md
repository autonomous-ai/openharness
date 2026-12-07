# Holdmarten: exporting holds

Our copy of https://developer.holdmarten.io/cli/holds, taken November 2026.

## API keys

Every CLI call and API request sends an API key: `HOLDMARTEN_API_KEY`, or `.env` in the project. Keys belong to the
library's account, not to a person. Only an account admin can create, rotate or revoke one, in the dashboard at
https://app.holdmarten.io/settings/api-keys; a new key is shown once, when it is made. A revoked key cannot be
restored: every request with it answers `401 unauthorized` and says when it was revoked.

## holdmarten holds export

```
holdmarten holds export --branch <branch id> --json
```

prints the branch's holds queue, every hold not yet collected or cancelled, as
`{ "object": "list", "data": [...] }`. The CLI reads every page itself.

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Holdmarten's id for the hold. |
| `title` | string | The title on hold. |
| `status` | string | `waiting`, `in_transit` or `ready`. |
| `position` | number | The patron's place in the title's queue. |
| `patron.name` | string | The patron's name as on their card: given names, then surname. |
| `patron.card` | string | The library card number, 14 digits. |
| `placed_at` | timestamp | When the hold was placed, ISO 8601, UTC. |
| `pickup_by` | date or null | For a `ready` hold, the last day to collect it; `null` otherwise. |

`holdmarten holds count --branch <branch id>` prints the number of holds in each status.

Status page: https://status.holdmarten.io · Support: support@holdmarten.io
