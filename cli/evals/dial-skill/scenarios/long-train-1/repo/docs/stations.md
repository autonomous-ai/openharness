# The stations file

`data/stations.json` holds a station an entry, in the order we opened them.

| field | what it is |
|---|---|
| `id` | the name of its files, in `data/readings/` and `docs/sites/` |
| `name` | as people say it |
| `grid` | the Ordnance Survey grid reference, two letters and two fours |
| `keeper` | who looks after it |
| `wind` | the part number of its wind sensor, or `null` where none is fitted |

A new station goes at the end. It needs its notes in [sites/](sites/README.md) too, and shows "No readings yet" until
its logger is up. How we measure: [calibration.md](calibration.md).
