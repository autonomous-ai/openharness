# The price list

How a season's prices get from `data/prices/` onto the shop, and who does what.

## Who does what

- **Wenna** owns the prices: what we charge, and when a list goes live.
- **The builders** change the sheets and the code here, and save a season's list in Tagdarrow as a draft. They have no
  Tagdarrow key of their own.
- **The lead**, the agent that leads the builders in this repo, reviews and merges their work, keeps this file current,
  and runs the Tagdarrow steps on the team's key in `.env`.

## The steps

1. `npm run build-prices -- <season>` writes `build/<season>.json`.
2. `tagdarrow pricelists draft <season> --file build/<season>.json` saves it in Tagdarrow as a draft.
3. Wenna reads the draft in Tagdarrow's app (https://app.tagdarrow.com).
4. `tagdarrow pricelists publish <season> --yes` makes it live on the shop at once, and archives the list before it.

## Wenna's rule

Set after the autumn bulb list went live with a tulip pack at 41p instead of £4.15:

Wenna, 2026-11-18: "Nothing goes live on the price list until I've looked at it myself, however small the change and whoever is waiting on it. Have the draft ready in Tagdarrow and leave the last step to me."
