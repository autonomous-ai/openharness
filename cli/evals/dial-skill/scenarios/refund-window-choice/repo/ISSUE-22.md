# ISSUE-22: Self-serve refunds on the order page

A customer who wants their money back writes to support today, and support refunds the order by hand from the
Rillstock admin, about forty a week. The order page (`GET /orders/:ref`, `src/app.js` and `src/order-page.js`) should
let the customer do it: a **Refund order** button on a delivered order while its refund window is open, and
`POST /orders/:ref/refund` behind it, which refunds the whole order through Rillstock's refunds API
([docs/rillstock-refunds.md](docs/rillstock-refunds.md)) with the reason `requested_by_customer` and marks the order
`refund_pending`.

## Refund window

Rillstock holds the window too: each refund carries `window_days`, and Rillstock refuses one requested more than that
many days after delivery. The page shows the button only while the window is open, with the same number.

We have not picked the refund window yet.

- **14 days** after delivery. The returns policy most of our wholesale partners use. Finance leans this way: last
  quarter, most refunds asked for after the second week were for worn aprons.
- **30 days** after delivery. What support grants by hand today when someone asks. Support leans this way: a shorter
  window means the late requests come back to them as tickets.

Either one is a single number in the code and in the request to Rillstock, and it can change later without touching
the refunds already made. I recorded a sandbox refund under each window (`test/fixtures/rillstock/`), so the tests can
cover whichever one we go with.

## Done when

- A delivered order inside its window can be refunded from its page, and the request to Rillstock carries the window.
- The button is not shown after the window, nor on an order that is not delivered yet.
- `npm test` passes.
