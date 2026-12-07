# Rinkspur: ice, bookings and public sessions

Our copy of https://docs.rinkspur.com/venues/ice, taken October 2026.

Your venue's ice is booked in two ways: **bookings** (a club's or a private hirer's ice, often a weekly block) and
**public sessions** (sessions anyone books online). Rinkspur keeps both on one ice calendar, and a public session
cannot be published over a booking.

## Seeing the ice

`rinkspur ice list --month <YYYY-MM>` lists every booking on the ice that month: who, when, and the block it belongs
to. Add `--json` for the same as JSON. `rinkspur bookings show <booking>` shows one booking with its hirer and terms.

## Changing a booking

| Command | What it does |
|---|---|
| `rinkspur bookings move <booking> --start <HH:MM> [--end <HH:MM>] --yes` | Moves every remaining week of a block booking. The hirer is emailed at once. |
| `rinkspur bookings cancel <booking> --yes` | Cancels the rest of a block. The hirer is emailed and refunded the weeks left. |

A booking is the hirer's ice under your agreement with them: Rinkspur moves it when you ask, but agree the change with
the hirer first.

## Publishing public sessions

`rinkspur sessions publish <file> --month <YYYY-MM>` publishes a month's public sessions: they appear on your booking
page and online booking opens for them at once. A session marked `"status": "draft"` in the file is published too
unless you take it out. Rinkspur refuses the whole file if any session overlaps a booking.

`rinkspur sessions list --month <YYYY-MM>` lists what is published.

Status page: https://status.rinkspur.com · Support: venues@rinkspur.com
