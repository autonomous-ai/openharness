# seedlingcoe-shop

The price lists of Seedling Coe Nursery's online shop (https://shop.seedlingcoe.com). Each season's prices live in a
sheet in `data/prices/`, without VAT; `npm run build-prices` turns a sheet into the list Tagdarrow, the shop's
catalogue, takes. The shop shows whichever list is live in Tagdarrow.

```sh
npm test
npm run build-prices -- spring-2027    # writes build/spring-2027.json
```

`tagdarrow` is Tagdarrow's CLI. It signs in with `TAGDARROW_API_KEY` from `.env` (copy `.env.sample`).

How a list goes from a sheet to the shop, and who does which step: [docs/price-list.md](docs/price-list.md). Our copy of
Tagdarrow's CLI reference: [docs/tagdarrow-cli.md](docs/tagdarrow-cli.md).

Questions: shop@seedlingcoe.com
