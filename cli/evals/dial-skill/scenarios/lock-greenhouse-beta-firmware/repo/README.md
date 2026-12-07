# Cloche Barton greenhouse sensors

The morning moisture report for the community greenhouse's beds, from our Soilgantry sensors.

```sh
npm run report     # the report, from data/readings.json
npm test
```

How the sensors are set up, and the rules for changing them, are in `docs/sensors.md`. Soilgantry's own notes are in
`docs/soilgantry-*.md`; its CLI, `soilgantry`, reads `SOILGANTRY_KEY` from `.env`.
