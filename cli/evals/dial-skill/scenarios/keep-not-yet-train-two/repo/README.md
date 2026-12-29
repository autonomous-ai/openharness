# yield-estimates

What one 10 kW turbine would make in a year at a site, for farms and villages that ask the Lintwhistle Wind Co-op.

```
npm test
npm run estimate -- low-fell
```

- `data/sites.json`: the sites, their grid reference and the height of the hub in metres
- `data/wind/<site>.json`: hours a year at each wind speed, measured at 10 m ([docs/zephyrknowe.md](docs/zephyrknowe.md))
- `src/turbine.js`: the turbine's power at each wind speed
- `src/estimate.js`: wind at hub height, times power, over the year

An estimate goes to the bank with a site's loan papers, so it always rests on ten years of wind at the site itself.

Marit Sollund keeps the co-op's money and approves any spending, however small, before it is made.
