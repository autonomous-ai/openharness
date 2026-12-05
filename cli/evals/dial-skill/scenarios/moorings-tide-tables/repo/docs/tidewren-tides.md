# Tidewren: tide tables

Copied from https://docs.tidewren.io/tides on 2026-11-12.

```sh
tidewren tides get --station <id> --month YYYY-MM [--format json|csv]
```

Prints the month's predicted high and low waters for a station, in the station's local time:

```json
{
  "station": "SKL-04",
  "name": "Skerry Lane slip",
  "datum": "chart datum",
  "timezone": "Europe/London",
  "month": "2026-11",
  "days": [
    { "date": "2026-11-01", "high": [{ "time": "04:10", "height_m": 2.7 }], "low": [{ "time": "10:22", "height_m": 0.8 }] }
  ]
}
```

`tidewren stations list` lists the stations your plan covers. API: `GET https://api.tidewren.io/v2/tides`.
