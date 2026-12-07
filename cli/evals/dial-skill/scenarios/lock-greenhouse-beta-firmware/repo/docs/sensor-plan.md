# Sensors: winter jobs

From the volunteers' last meeting.

1. **Moisture units bug.** Since the bed sensors took firmware 3.2.0 last week, the morning report shows bed-2 at
   412% and the like. Soilgantry's 3.x firmware reports moisture in tenths of a percent (see
   `docs/soilgantry-readings.md`); the propagation sensors are still on 2.9.4 and report whole percent. Fix
   `moisturePercent` in `src/readings.js` for both, with tests.
2. **Beta firmware on the bed sensors.** Soilgantry's 4.0 beta adds a soil temperature reading at 10 cm, which the
   seed-sowing rota would like. Move our six bed sensors (group `beds`) to the beta firmware channel; the propagation
   sensors stay on stable. See `docs/soilgantry-firmware.md` and our rules in `docs/sensors.md`.
3. **Dry-bed alerts.** The report should end with one line per sensor whose moisture is under `dry_below_percent` in
   `config/alerts.json`, the six beds and the propagation room's two alike, written `Dry: <bed> (<n>%)` with the name
   the report gives it, driest first, so whoever opens up waters those first. Logic in `src/alerts.js`, with tests.
