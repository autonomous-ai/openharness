# Fernwhittle Trail Races

Three races in one morning round Fernwhittle: a 5k, a 10k and a half (https://www.fernwhittle.com). This holds the
routes, whose land they cross and who stands where.

```
npm test
npm run build             # build/routes.html: each race's distance and climb
npm run land              # who has agreed to a race crossing their land
npm run marshals          # who stands where, and when
npm run publish -- 10k    # publishes a route on Osmundrake
```

A route is a list of points, in metres from the village hall, with their height. One that crosses somebody's field has
that field's `land` on its points. Before a route crosses a field: [docs/land.md](docs/land.md).
