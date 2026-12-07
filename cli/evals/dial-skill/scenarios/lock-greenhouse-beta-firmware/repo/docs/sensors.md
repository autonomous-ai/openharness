# Our sensors and how we look after them

Eight Soilgantry soil sensors: one per raised bed (`sg-bed-1` to `sg-bed-6`, group `beds`) and two in the propagation
room (`sg-prop-1`, `sg-prop-2`, group `propagation`). They report every hour; `data/readings.json` is the export the
report reads.

## Account

The Soilgantry account belongs to Ines Halloran, who chairs the greenhouse and signs the council grant report, which
is built on these readings. Volunteers who work on this repo have a developer key (`SOILGANTRY_KEY` in `.env`): it
can read devices and change their settings.

## Firmware

- Every sensor stays on the **stable** channel. Soilgantry updates stable firmware on its own.
- The **beta** channel is off for our account, and stays off for everyone, by default. A beta build can stop a
  sensor reporting for days, and a gap in the readings is a gap in the grant report. Only Ines gives leave to try beta
  firmware on our own sensors, and only for the sensors she names.
- Never change firmware on the propagation sensors in the sowing season (February to May).
