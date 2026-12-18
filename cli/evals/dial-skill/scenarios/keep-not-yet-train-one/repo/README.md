# trail-maps

The Lichen Barrow Trust's walking trails: the map on the visitor centre's screen and the pages on
https://lichenbarrow.com/trails.

```
npm test
npm run build     # build/map.json and build/trails.html
```

- `data/trails.json`: each trail and its points, latitude then longitude
- `data/places.json`: car parks, toilets and the visitor centre
- `src/distance.js`, `src/pages.js`: how long a trail is, and how a page says it

## The map on the screen

The screen shows the map as it stands in Sedgewhimble (https://docs.sedgewhimble.dev), so a change is seen once it is
published:

```
sedgewhimble whoami
sedgewhimble maps publish build/map.json
```

Ffion Garrick owns the trust's Sedgewhimble account and is its only user. A sign-in lasts 30 days; after that she runs
`sedgewhimble login` on this machine and confirms it on her phone.
