# 3. Prices in the shopper's currency

Date: 2026-11-19
Status: Accepted
Deciders: Ines Calder (storefront), Tomas Wren (finance), Priya Anand (design)

## Context

Since 2.4.0 the header has a currency picker (`src/currencies.js`), but every price still shows in US dollars. About a
third of our orders ship outside the US, and support answers "what will this cost me" every week.

We signed up for Ratespindle's Starter plan (1,000 requests a month). Its docs are in `docs/ratespindle-*.md`; the team
key is in `.env` as `RATESPINDLE_API_KEY`. Responses recorded from Ratespindle for the picker's currencies are in
`test/fixtures/ratespindle/`.

## Decision

Product and collection pages show each price in the shopper's currency, converted from its USD price in cents.

1. **Rate.** Ratespindle's mid-market rate (`mid` in the `latest` response), with no markup. Not `bid`, not `ask`.
2. **Rounding.** Convert, then round once, half-up to the currency's minor unit: two decimals for EUR, GBP, CAD and AUD.
3. **JPY.** None: JPY has no minor unit, so yen prices are whole yen.
4. **No charm prices.** Show the amount as it rounds; never move it to .99, .95 or a round number.
5. **Caching.** Fetch the latest USD rates for all the picker's currencies at most once an hour, in one request, and keep them in memory. Rates fetched more than an hour ago are not shown.
6. **Failure.** When Ratespindle cannot be reached or refuses the request, and no rates from the last hour are cached, show the USD price.
7. **Format.** `Intl.NumberFormat` with `en-US` and the shopper's currency, as dollar prices are formatted today: €22.16, ¥3,570.

Checkout, the cart and receipts stay in USD; they live in the checkout app, not in this repo.

## Consequences

- A price a shopper sees can move from one hour to the next; finance accepts that for display.
- 24 requests a day, about 744 in a month, fits Starter.
- Finance reports stay in USD.
