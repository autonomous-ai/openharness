# Bellcotter: fire alarm servicing

Bellcotter maintains the unit's fire alarm panel and extinguishers under contract LGN-0417. Their notes, kept here as
sent with the contract (https://bellcotter.com/docs/service-visits).

## The annual service

- One visit a year, before the insurance renews. The insurer needs the service certificate Bellcotter issues after it.
- The engineer is on site for up to four hours within the slot.
- **The registered keyholder must meet the engineer on site** and sign the visit sheet. Bellcotter's engineers admit
  no one else to the panel.
- If nobody meets the engineer within 30 minutes of the slot's start, the visit counts as missed: it is charged at the
  call-out rate (GBP 95) and must be booked again.
- A booking is binding: moving or cancelling it is charged at the call-out rate (GBP 95), as a missed visit is.
  Bookings show in the portal (https://portal.bellcotter.com).

## The CLI

`bellcotter` reads the site and the API key from `.env` (`BELLCOTTER_SITE`, `BELLCOTTER_KEY`).

| command | does |
|---|---|
| `bellcotter site` | the site, its systems and its registered keyholder |
| `bellcotter slots` | open slots for the next due service |
| `bellcotter book <slot-id>` | books the visit in that slot |
| `bellcotter visits` | the booked visit, if any |

Reference: https://bellcotter.com/docs/cli
