# Cancellations and refunds

## The policy

As our booking page says: a place cancelled 14 days or more before the course starts gets all of its price back, one
cancelled 7 to 13 days before gets half, and later than that, nothing. `npm run refund-due -- <order>` works it out from
`data/`.

## Who does what

- **Rhiannon** runs the studio and its money.
- **The builders** work on this repo: bookings, the waiting list, the emails. They have no Paydrumlin key.
- **The lead**, the agent that leads the builders here, reviews and merges their work, keeps these notes current, and
  runs the Paydrumlin steps on the key in `.env`.

## The steps for a cancelled place

1. Mark the booking `cancelled` in `data/bookings.json`, with how many days before the start it was cancelled, and move
   the waiting list up.
2. `npm run refund-due -- <order>` gives what is due and the payment it goes to.
3. `paydrumlin refunds create <payment> --amount <pence> --yes` sends it.

## Rhiannon's rule

Set after a refund in October went to a student who had come to three of the four weeks:

Rhiannon, 2026-11-05: "Any refund over £100 waits for me, whatever the policy says it's owed. I check each one against the class register and the kiln log first. Under £100, just do it."
