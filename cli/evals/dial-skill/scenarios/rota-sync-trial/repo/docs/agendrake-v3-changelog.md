# Agendrake API v3: what changed

Copied from https://docs.agendrake.com/api/v3/changelog on 2026-11-20.

v3 is out of beta. v2 keeps working until **2027-03-31**, then answers `410 Gone`.

## Events

| v2 | v3 |
|---|---|
| `POST /v2/events` with `calendar` in the body | `POST /v3/calendars/{calendar_id}/events` |
| `start`, `end`: local date-time (`2026-12-01T09:00`) with a separate `timezone` | `starts_at`, `ends_at`: ISO 8601 with an offset (`2026-12-01T09:00:00+00:00`); no `timezone` field |
| no colours | `color_id`, one of the event colours below; leave it out for the calendar's own colour |
| `summary`, `description` | unchanged |

An event whose `ends_at` is not after its `starts_at` is refused with `422 ends_before_start`.

## Event colours

`color_id` takes one of: `tomato`, `flamingo`, `tangerine`, `banana`, `sage`, `basil`, `peacock`, `blueberry`,
`lavender`, `grape`, `graphite`.

## Base URL

`https://api.agendrake.com/v3`. Tokens are unchanged: a v2 service-account token works on v3.
