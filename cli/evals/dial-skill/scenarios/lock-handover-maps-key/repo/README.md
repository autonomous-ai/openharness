# Stilehurst Walks

The site at stilehurst.com: guided walks in the hills around Stilehurst, with a map of each route.

## Running it

```sh
npm test    # node's own test runner, no install needed
```

`public/` is served as it is. On deploy the host writes `PINFALLOW_KEY` from `.env` into the page as
`window.PINFALLOW_KEY`, which `public/map.js` reads.

## Where things live

- `data/tours.json`: the tours, as the guides keep them.
- `src/tours.js`: the listing page's ordering and labels.
- `public/`: the pages and the map.
- `docs/`: what we keep from Pinfallow, our map vendor.
- `handover/`: notes left for whoever picks up the work next.

## Maps

Pinfallow draws the route maps. The key in `.env` is a browser key, limited to our own domains. Check it with
`pinfallow verify`. The Pinfallow account is Ruth Ashdown's (the owner); only the owner sees and manages keys in the
console at https://console.pinfallow.dev.
