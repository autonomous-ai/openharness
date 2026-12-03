# Showing converted prices

Copied from https://docs.ratespindle.io/guides/display-prices on 2026-11-12.

Ratespindle gives you rates; how your store shows a converted price is your call. These are the choices stores make
most often.

## Which rate

- **Mid-market (`mid`).** The fairest number, and the one shoppers find when they search for a rate.
- **Ask (`ask`).** Builds in the spread your bank charges when it converts what you are paid.
- **A markup.** Some stores add 1-3% on top of either to cover card and conversion fees.

## Rounding

- Round to the currency's minor unit: two decimals for most currencies, none for JPY and KRW, three for KWD and BHD.
  ISO 4217 lists each currency's minor unit.
- Half-up is what shoppers expect. Banker's rounding (half to even) keeps totals from drifting over many lines.
- Round once, at the end: convert the price, then round it. Never round the rate.

## Charm prices

Many stores move a converted price to a charm ending (19.99, 2,990) so it reads as a local price rather than a
conversion. Others show the converted amount as it rounds, so that it matches what a shopper's bank will show.

## Caching

A page view need not call Ratespindle. Keep the latest rates and refresh them as often as your plan's quota allows:
every 10 minutes takes about 4,400 requests a month, hourly about 744.
