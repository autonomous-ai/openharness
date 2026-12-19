# Firmware 7

From Hobbinstow's notes, the parts that matter to us.

## Why

Firmware 6 runs past the top temperature by up to 15 °C on a fast last step. Firmware 7 eases off before it gets there.

## Programs: format 7

| format 6 | format 7 |
|---|---|
| `"format": 6` | `"format": 7` |
| `rate`, °C a minute | `ratePerHour`, °C an hour |
| `to`, °C | `to`, as before |
| `hold`, hours | `holdMinutes`, whole minutes |

`hobbinstow programs check data/programs.json` reads the file without a kiln. Firmware 6 reads both formats, so kiln 1
can stay on it.

## Putting it on a kiln

`hobbinstow flash <kiln> --firmware 7` takes two minutes. The kiln has to be off at its wall isolator, the red switch
beside it, as the relays shut when the controller restarts. The controller runs on its own supply and cannot tell.
