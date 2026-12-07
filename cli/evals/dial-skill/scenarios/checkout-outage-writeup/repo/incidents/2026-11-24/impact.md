# 2026-11-24 checkout: impact

From the orders database and the support inbox, pulled by Joss on 2026-11-25.

- Window: 14:03 to 14:53 UTC, 50 minutes in which no order was marked paid.
- Orders placed in the window: 412, every one paid at Settlewisp and stuck `pending` on our side until the retries
  (the last at 14:58). No payment was lost and none was charged twice.
- Customers who saw "Payment processing" on their order page for over 15 minutes: 163.
- Support tickets about it: 29. Eleven customers placed the same order a second time; both orders were paid, and the
  second was refunded (11 refunds, EUR 1,318.40 in all, done by Joss on 2026-11-25).
- Order confirmation emails went out up to 55 minutes late; dispatch was not delayed (the warehouse picks at 16:00).
- Revenue: none lost.
