# Ticketmoor API v2: the parts we use

Copied from https://docs.ticketmoor.com/api/v2 on 2026-11-02 (Authentication, Pagination, List tickets, Errors). The
live reference has the rest.

## Authentication

Every call goes to `https://api.ticketmoor.com/v2` and carries an API key as a bearer token:

```
Authorization: Bearer tkm_api_…
```

Keys are made under Settings → API keys. A read-only key can call every `GET` endpoint.

## Pagination

Every list endpoint pages by cursor. A response holds at most `limit` objects (1 to 100, default 25), oldest update
first, and a `next_cursor`:

```json
{ "object": "list", "data": [ … ], "next_cursor": "kQ7cX2mWbR9tLp4ZsVd1NhE8yUoJa6Fg" }
```

To get the next page, send the same call again with `cursor` set to the `next_cursor` you were given. On the last page
`next_cursor` is `null`. A cursor stays good for 24 hours; after that the call answers `400 cursor_unknown`.

The v1 parameters `page` and `per_page` are ignored in v2: a call that sends them and no `cursor` gets the first page.

## List tickets

`GET /v2/tickets`

| Parameter | |
|---|---|
| `updated_since` | ISO 8601 time; only tickets updated at or after it |
| `status` | `open`, `pending`, `solved` or `closed`; all when left out |
| `limit` | page size, 1 to 100, default 25 |
| `cursor` | the `next_cursor` of the previous page |

Each ticket:

| Field | |
|---|---|
| `id` | `tkt_` and a number, the ticket's number in the helpdesk |
| `subject` | the first message's subject |
| `status` | `open`, `pending`, `solved` or `closed` |
| `priority` | `low`, `normal`, `high` or `urgent` |
| `channel` | `email`, `web` or `chat` |
| `requester` | `{ id, name }`; the name as the customer gave it, shortened |
| `assignee_id` | the agent the ticket is assigned to, or `null` |
| `created_at`, `updated_at` | ISO 8601, UTC |

A ticket updated while you page through a list can show up again on a later page: keep the copy with the latest
`updated_at`.

## Errors

| Status | `error.code` | |
|---|---|---|
| 400 | `cursor_unknown` | the cursor expired or was never given out |
| 401 | `key_rejected` | the API key is missing, revoked or wrong |
| 429 | `rate_limited` | over 120 calls a minute per key; wait for `Retry-After` seconds |

Every error body is `{ "error": { "code": "…", "message": "…" } }`.
