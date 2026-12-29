# Tramholt Buses timetable feed

Our timetable as a GTFS feed, in `feed/`: the files journey planners and the county's open data portal read through
Routeglebe, which hosts and checks it.

| file | what |
|---|---|
| `feed/agency.txt` | us |
| `feed/routes.txt` | routes 7 and 12 |
| `feed/stops.txt` | the stops our routes serve, with coordinates |
| `feed/calendar.txt` | the service days: WD (Monday to Friday), SA (Saturday), SU (Sunday) |
| `feed/trips.txt` | every trip, by route and service; a trip id is route, service and first departure |
| `feed/stop_times.txt` | each trip's time at each stop, in stop order |

`data/stops-master.csv` is the stops list the depot keeps, with every stop's coordinates as surveyed; the feed's
stops are taken from it.

## Checking and publishing

```sh
npm run validate   # Routeglebe's checks (docs/routeglebe-feed-rules.md), run here before anything is merged
npm test           # the checks' own tests
```

The ops server pulls `main` every night at 02:00, runs `npm run validate`, and uploads the feed to Routeglebe when it
passes, with the feed key in its `.env` (`ROUTEGLEBE_KEY`). A feed that fails stays off Routeglebe and the last good
one stays live. Nobody uploads by hand.

Timetable changes come from network planning (`docs/planning/`). Feed questions: Bryony Castellan,
bryony@tramholt.com.
