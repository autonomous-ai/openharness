# Seedtally API: our notes

Our copy of the parts of https://docs.seedtally.io/api we use, taken 2026-11-18, API version `2026-09`. Pauses have a
page of their own: [seedtally-pauses.md](seedtally-pauses.md).

## Requests

Base URL `https://api.seedtally.io/v2`. Every request sends the farm's secret key as `Authorization: Bearer <key>`
and the version as `Seedtally-Version: 2026-09`. Bodies are JSON.

Errors come back as 4xx or 5xx with `{ "error": { "code": "...", "message": "..." } }`. Codes we see:

| status | code | |
|---|---|---|
| 401 | `unauthorized` | Missing or wrong key. |
| 404 | `not_found` | No such subscription or delivery on this farm. |
| 409 | `delivery_locked` | The delivery's invoice is final (see pauses). |
| 422 | `plan_unknown` | A plan the farm does not sell. |

## Subscriptions

`GET /subscriptions/{id}`

```json
{
  "id": "ssub_7Qd2LmW9xKe4Rt",
  "object": "subscription",
  "status": "active",
  "plan": "medium",
  "season": { "name": "Winter 2026-27", "starts_on": "2026-11-02", "ends_on": "2027-02-26" },
  "season_pauses": 1
}
```

`season_pauses` is how many of the season's deliveries are paused, past ones included.

`POST /subscriptions/{id}` with `{ "plan": "small" | "medium" | "large" }` changes the box from the next delivery
whose invoice is not final.

## Deliveries

`GET /subscriptions/{id}/deliveries` lists the subscription's next six deliveries, soonest first:

```json
{
  "object": "list",
  "data": [
    { "id": "sdl_Pw4Tz9Lk2Hq7Vn", "object": "delivery", "delivers_at": "2026-12-10T07:00:00Z", "status": "scheduled" }
  ]
}
```

`status` is `scheduled`, `paused`, `locked` (invoice final, within 24 hours) or `delivered`.

`GET /subscriptions/{id}/deliveries/{delivery_id}` gives one delivery in the same shape.
