# Sendloft API: what we use

Our notes on the Sendloft calls these scripts make. The full reference is at https://docs.sendloft.io/api and
incidents are posted on https://status.sendloft.io/ (subscribe in the dashboard under Settings → Notifications).

## Authentication

Every request sends `Authorization: Bearer <key>`. Keys are made in the dashboard under Settings → API keys; a read
key is enough for everything here. Keys start with `sdl_key_`.

## List members

`GET /v1/lists/{list_id}/members?page=<n>&per_page=<n>` (SDK: `client.lists.members(listId, { page, perPage })`)

- Pages are numbered from 1; `per_page` is at most 500. The response has `page` and `total_pages`; read until
  `page` equals `total_pages`.
- Members come oldest first, by `subscribed_at`.
- There is no date filter on this endpoint: filter the members after reading them.

A member:

| field | type | notes |
|---|---|---|
| `id` | string | `mbr_` and 16 characters |
| `email` | string | lower case |
| `name` | string | may be empty |
| `status` | string | `subscribed`, `unsubscribed` or `bounced` |
| `subscribed_at` | string | ISO 8601 in UTC, to the second (`2026-11-03T07:21:09Z`); the first sign-up, kept when someone unsubscribes |
| `tags` | string[] | list tags set in the dashboard |

## Rate limits

10 requests a second per key. Over it, a `429` with `Retry-After` in seconds. A full export of the Almanac is a few
requests, so the export does not wait or retry.

## Errors

The body is `{ "error": { "code": "...", "message": "..." } }`; the SDK throws a `SendloftError` with `status`, `code`
and the message. A `401` with code `key_revoked` means the key was revoked in the dashboard.
