# Routeglebe: Feed rules

Our copy of Routeglebe's feed rules (https://routeglebe.dev/docs/feed-rules), taken 2026-09-21.

Routeglebe checks every feed as it is uploaded. A feed with any **error** is rejected and the feed live before it
stays live. **Warnings** are shown in the upload report and change nothing.

## Errors

| rule | what it checks |
|---|---|
| `required-files` | `agency.txt`, `routes.txt`, `stops.txt`, `calendar.txt`, `trips.txt` and `stop_times.txt` are all there |
| `stop-coordinates` | every stop has `stop_lat` and `stop_lon`, in range |
| `trip-route` | every trip's `route_id` is in `routes.txt` |
| `trip-service` | every trip's `service_id` is in `calendar.txt` |
| `stop-times-trip` | every row of `stop_times.txt` names a trip in `trips.txt` |
| `stop-times-stop` | every row of `stop_times.txt` names a stop in `stops.txt` |
| `stop-times-order` | along each trip, `stop_sequence` rises and the times never go back |
| `duplicate-row` | no file holds the same row twice |
| `calendar-end` | no service has already ended |

## Warnings

| rule | what it checks |
|---|---|
| `calendar-end` | a service ends within 120 days of the upload: riders' apps show no trips after it, so the next feed should be uploaded before then |

## Uploading

Feeds are uploaded with a feed key (`rtg_feed_…`), made in the dashboard under Feeds → Keys, by
`POST https://api.routeglebe.dev/v2/feeds/<feed id>/versions` with the zipped files. Routeglebe answers with the
upload report.
