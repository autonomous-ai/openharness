Our copy of https://docs.gaugetarn.io/feeds/csv, taken October 2026.

# Gaugetarn CSV feed

A gauge's readings, one row every 5 minutes, oldest first.

```
timestamp,height_m,datum,qc
2026-11-03T04:15:00Z,1.84,ODN,good
```

| Column | |
|---|---|
| `timestamp` | The reading's time, ISO 8601, UTC. |
| `height_m` | The water's height in metres, two decimals, above the datum in `datum`. |
| `datum` | `ODN` (Ordnance Datum Newlyn) for a gauge in Great Britain, unless its harbour authority set it to `LAT`. |
| `qc` | `good`, `suspect` (a jump our checks could not explain) or `missing` (no reading; `height_m` is empty). |

## Archive

Every past day's readings stay in the archive. A backfill asks for a day at a time; a day the gauge did not report
comes back with its rows `missing`.
