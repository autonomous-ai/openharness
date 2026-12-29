# Ticketmoor API changelog: entries we care about

Copied from https://docs.ticketmoor.com/changelog on 2026-11-02; entries about macros, views and the widget left out.

## 2026-10-15

- API v1 is retired. Calls to `https://api.ticketmoor.com/v1` answer `410 Gone`; move to `/v2`.

## 2026-07-01 (API v2)

- New base URL, `https://api.ticketmoor.com/v2`.
- List endpoints page by cursor: each response carries `next_cursor`, sent back as `cursor` for the next page. Offset
  paging (`page`, `per_page`) is gone; v2 ignores both. See Pagination in the API reference.
- `limit` caps a page at 100 objects (v1's `per_page` allowed 250).
- `requester_email` is no longer on a ticket; read `requester.id` and look the person up under `/v2/customers`.

## 2026-03-18

- `GET /v1/tickets` takes `updated_since`.
- New ticket field: `channel`.
