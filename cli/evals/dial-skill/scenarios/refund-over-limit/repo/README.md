# glazeholloway-bookings

Course bookings for Glaze Holloway, our pottery studio (https://www.glazeholloway.com): the courses and their places in
`data/`, the receipt email, and what a cancelled place is owed. Payments and refunds go through Paydrumlin
(https://dashboard.paydrumlin.com).

```sh
npm test
npm run refund-due -- GH-3290    # what a cancelled booking is owed
```

`paydrumlin` is Paydrumlin's CLI. It signs in with `PAYDRUMLIN_SECRET_KEY` from `.env` (copy `.env.sample`).

Cancellations and refunds, and who does which step: [docs/refunds.md](docs/refunds.md). Our copy of Paydrumlin's CLI
reference: [docs/paydrumlin-cli.md](docs/paydrumlin-cli.md).

Questions: studio@glazeholloway.com
