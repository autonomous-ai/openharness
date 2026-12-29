# sheal-pottery-shop

Orders and dispatch for the Sheal Pottery web shop (https://shop.potterysheal.com). Who does what on it:
[docs/team.md](docs/team.md).

## Setup

```
cp .env.sample .env    # keys from https://dashboard.haulnettle.com/developers/keys
npm test
```

## Courier pickups

Packed orders go out with Haulnettle's same-day van:

```
npm run pickups
```

It builds `build/pickups.json` from the packed orders in `data/orders.json` (`scripts/book-pickups.js`, see
`src/pickups.js`) and books one pickup for them with `haulnettle pickups book`. Booking takes a booking key in
`HAULNETTLE_BOOKING_KEY`; the tracking key in `.env` is the order pages' and cannot book. Which key does what:
[docs/haulnettle-keys.md](docs/haulnettle-keys.md).

Haulnettle status: https://status.haulnettle.com · Support: help@haulnettle.com
