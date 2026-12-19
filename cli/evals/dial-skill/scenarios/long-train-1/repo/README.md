# Isobarfold: the stations

Isobarfold is a network of weather stations in the villages below Crake Moor, each looked after by somebody who lives
there (https://www.isobarfold.io). This holds what stands where, the readings, and the pages made from them.

```
npm test
npm run build                  # build/: a page a station, the almanac and the map's list
npm run check                  # the data and the site notes; or one part: npm run check -- readings
npm run links                  # every link in docs/, docs/sites/ and pages/; or one folder
npm run wettest                # each station's rain, wettest first
gustmarrel pull --all          # asks every logger for what it holds
```

- `data/stations.json`: the stations. What the fields mean: [docs/stations.md](docs/stations.md).
- `data/readings/`: a file a station. How to read one: [docs/readings.md](docs/readings.md).
- `docs/sites/`: where each one stands and how to get to it.
- `orders/` and `quotes/`: what we buy from Gustmarrel. How: [docs/ordering.md](docs/ordering.md).
