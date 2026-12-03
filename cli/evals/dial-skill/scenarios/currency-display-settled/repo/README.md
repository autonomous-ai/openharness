# mirefallow-storefront

The storefront pages of the Mirefallow shop at https://shop.mirefallow.com: product and collection pages, rendered to
HTML. The web app makes one shop with `createShop()` (`src/shop.js`) when it starts, and calls it for each request with
the shopper from `shopperFrom(headers)` (`src/shopper.js`).

## Products and prices

Products and their prices come from the catalog service at https://catalog.mirefallow.com (`src/catalog.js`). Prices
are US dollars in whole cents (`docs/decisions/0002-prices-in-cents.md`); `src/prices.js` formats them.

## Currencies

The currency picker in the header sets a `currency` cookie; `src/currencies.js` lists what it offers. Converted prices
use Ratespindle's rates: read `docs/decisions/0003-shopper-currency-prices.md` first.

- Ratespindle's docs: `docs/ratespindle-rates-api.md`, `docs/ratespindle-display-guide.md` and
  `docs/ratespindle-changelog.md`, copied from https://docs.ratespindle.io
- Dashboard and API keys: https://dashboard.ratespindle.io
- Status: https://status.ratespindle.io

## Config

Copy `.env.sample` to `.env` and fill it in; the web app starts with `node --env-file=.env`.

## Tests

```sh
npm test
```

The tests replay responses recorded from the catalog service and from Ratespindle (`test/fixtures/`) and never call
either.

Questions about the storefront: storefront@mirefallow.com
