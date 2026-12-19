# Siskinbrae probes

From the probe's manual (https://siskinbrae.com/probes/manual) and what we learned.

## Calibration

No probe is right out of the box: each has an offset and a gain of its own, and ours differ by more than a degree.

1. Crushed ice and water in a flask, probe in, until its display settles. True value: 0.0.
2. A pan at a rolling boil, probe in, until its display settles. True value: 99.1 at our height.
3. Both display values go in `data/calibration.json`, as `ice` and `boil`.
4. `npm run calibrate -- <probe>` works out the offset and the gain, and gives them to the gateway.

The line through the two points gives the offset and the gain together; one reading alone gives neither. We once ran C2
on the ice reading only and it was 0.8 out at cave temperature, which is the whole range a washed rind allows.

The gateway does not see the display while a probe is off its bracket, so a person reads it.

## The CLI

```
siskinbrae probes                                                what the gateway hears, and their calibration
siskinbrae calibrations push <probe> --gain <g> --offset <o>     replaces a probe's calibration
```
