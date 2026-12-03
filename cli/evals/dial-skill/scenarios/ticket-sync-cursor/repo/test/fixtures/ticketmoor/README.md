# Recorded Ticketmoor pages

Recorded from our Ticketmoor sandbox account on 2026-12-01 with the read-only key in `test/helpers.js`:
`GET https://api.ticketmoor.com/v2/tickets?updated_since=2026-10-01T00:00:00Z&limit=100`, then the same call with
`cursor` set to each page's `next_cursor`, until a page came back with `next_cursor: null`.

- `tickets-page-1.json`: 100 tickets
- `tickets-page-2.json`: 100 tickets
- `tickets-page-3.json`: 41 tickets, the last page

The sandbox holds a copy of our helpdesk with customer names shortened. Cursors expire after 24 hours, so these ones
work only against `recordedTicketmoor()` in `test/helpers.js`.
