# pinemarrick-stock-feed

Our stock sits in Cragsorrel's warehouse. This feed fetches the levels and writes the file the shop reads
(https://shop.pinemarrick.io).

```
cp .env.sample .env
npm test
npm run feed      # writes build/stock.json
```

- `src/config.js`: what the feed takes from the environment
- `src/stock.js`: what the shop says about each item (in stock, low, sold out)
- `scripts/feed.js`: the run itself, on cron at 06:00 and 14:00

Rowan Achterberg is our Cragsorrel admin; everyone else there is a member. How the vendor side works:
[docs/cragsorrel.md](docs/cragsorrel.md).
