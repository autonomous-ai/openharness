# batch-weights

Crumb Trestle's bench app. Each bench has a Tarewick scale on the shop Wi-Fi; the scale sends a reading every time the
pan settles, and this app records it against the batch being weighed and the recipe's targets.

## Setup

- `config/scale.json` names the bench this machine serves and the scale on it (model and serial).
- The Tarewick CLI (`tarewick`) is installed on the bench Mac. It reads the shop's device key, `TAREWICK_DEVICE_KEY`,
  from `.env`. A scale sends readings only to devices it is paired with; see `docs/tarewick-bench-scales.md`.
- `npm test` runs the tests.

## Day to day

- `npm run weigh -- '<reading>'` prints a reading as the app records it, for checking a scale by hand.
- `npm run batch -- <recipe> <reading>...` checks one batch's weighed ingredients against the recipe in `recipes.json`.

Readings are recorded at the scale's own resolution: the bakers weigh yeast and salt on the same bench as flour.
