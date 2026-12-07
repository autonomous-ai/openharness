# Rota runbook

## The rota is late

1. Look at the latest run of the Nightly rota workflow on GitHub.
2. Run `npm run sync` and `npm run rota` by hand and send the walkers `data/rota.txt`.
3. If the export fails, check the platform status at https://status.walkfurlong.io and the export reference at
   https://docs.walkfurlong.io/v1/exports.

## A walk is on the wrong walker's rota

The walker comes from the postcode's outward code in `config/areas.json`. Fix the area there, then rerun the rota.

## A walk shows UNCOVERED

Its postcode is outside our areas. Call the client before the walk; never add an area without asking Ines.
