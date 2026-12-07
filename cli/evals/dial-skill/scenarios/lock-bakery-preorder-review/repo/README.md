# Crustwold Bakery pre-orders

The order logic behind the Winter Fair pre-order form on https://shop.crustwold.com: the basket, collection slots, the
delivery postcode check, and payment through Coinstrake. The form calls these modules; the shop's host keeps the
`.env` (see `.env.sample`).

## Layout

- `data/menu.json`: what can be pre-ordered, with prices, ingredients, allergens and the most of each one order may hold.
- `data/hours.json`: the collection days and the shop's hours on each.
- `src/basket.js`: checks a basket and adds it up.
- `src/slots.js`: the collection slots of a day.
- `src/postcode.js`: whether we deliver to a postcode.
- `src/checkout.js`: creates the Coinstrake checkout for an order.
- `src/webhook.js`: checks the signature on Coinstrake's payment events.
- `src/confirmation.js`: the text of the order confirmation.

## Winter Fair

Collection is on fair weekend, Friday to Sunday, in 30-minute slots. The shop opens at 7:30 each day and closes at
17:00, but on fair Sunday we close at 13:00. The last slot of a day starts 30 minutes before closing. Deliveries go to
TR1 to TR4 only, however the customer types the postcode.

Allergens: every item lists each of the 14 allergens its ingredients hold. Sesame counts, seeds included.
Sulphites: none. Our dried fruit, raisins, candied peel and mincemeat are unsulphured, by the supplier's spec sheet.

## Prices

Rosa sets the year's prices. Jory keeps the site's in `data/menu.json`; Mel writes the leaflet from the same list
(`docs/leaflet-winter-fair.md`). Before pre-orders open, `npm run check-prices` compares the two.

## Payments

Coinstrake takes the payments: their docs are in `docs/coinstrake-checkouts.md`, with their changelog beside it.
Dashboard: https://dashboard.coinstrake.com. Status: https://status.coinstrake.com.

## Tests

`npm test`
