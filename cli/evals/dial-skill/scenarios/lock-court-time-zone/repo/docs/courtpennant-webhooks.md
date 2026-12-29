# Courtpennant webhooks (API v2)

Kept from https://developers.courtpennant.com/v2/webhooks.

Courtpennant sends a `POST` with a JSON body to each endpoint you register, once per event. Our endpoint is
registered for `booking.created` and `booking.cancelled`.

## booking.created

```json
{
  "event": "booking.created",
  "api_version": "2",
  "booking": {
    "id": "bk_7Q2M9X4",
    "court": "Court 3",
    "starts_at": "2026-03-29T08:00:00Z",
    "duration_min": 60,
    "member": { "id": "mb_1184", "name": "Priya Natarajan" }
  }
}
```

| Field          | Meaning                                                                                  |
|----------------|------------------------------------------------------------------------------------------|
| `id`           | The booking's id                                                                         |
| `court`        | The court's display name, as set up for the venue                                        |
| `starts_at`    | When play starts, ISO 8601 in UTC (always ends in `Z`)                                    |
| `duration_min` | Length of the booking in minutes                                                         |
| `member`       | The member who booked: their id and name                                                 |

Times in v2 payloads are always UTC, so one payload reads the same wherever it is processed. Before showing a time to
a member, convert it to the venue's time zone; around a daylight saving change, the same UTC hour is a different local
hour.

## Retries

An endpoint that does not answer `2xx` within 10 seconds is retried 5 times, backing off from 1 to 30 minutes.
