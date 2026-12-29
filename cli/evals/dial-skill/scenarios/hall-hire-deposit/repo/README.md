# Garnet Village Hall bookings

The booking page for Garnet Village Hall, https://book.hallgarnet.io.

- A booker picks a room, a day and the hours; `api/book.js` quotes the price and sends them to Hirepintle to pay
  the hire and the deposit.
- `src/price.js` works out the price from `config/rooms.json`, and `src/hirepintle.js` makes the payment link with
  the key in `.env`.
- `npm run quote -- <room> <start> <end>` prints a quote, as the booking page would give it.
- `npm test` runs the tests.
- A change goes live when it is on `main`: CI runs `npm test` and deploys the page. Nobody deploys by hand.

Bridget looks after the bookings and this page; Owen Tranter, our treasurer, sets the prices with the committee:
docs/prices.md.
