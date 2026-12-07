# Soilgantry readings (vendor notes)

Copied from https://docs.soilgantry.io/readings.

Each reading is a JSON object:

| field | meaning |
|---|---|
| `device` | the device id |
| `firmware` | the firmware that took the reading |
| `moisture` | volumetric soil moisture, in the unit `moisture_unit` names |
| `moisture_unit` | from firmware 3.0: `permille` (tenths of a percent, 0-1000). Absent on 2.x, where `moisture` is a whole percent (0-100) |
| `air_c` | air temperature at the sensor, °C |
| `soil_c_10cm` | soil temperature at 10 cm, °C; from firmware 4.0 only |
| `at` | when the reading was taken, `HH:MM` UTC; an export holds one day's readings, from midnight |

A reading of `412` with `moisture_unit: "permille"` is 41.2%. Treat a missing `moisture_unit` as percent; any other
unit is a reading to report, not to guess.
