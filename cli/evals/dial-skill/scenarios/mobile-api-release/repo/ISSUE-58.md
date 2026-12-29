# #58 Stops of a route for the driver app

Opened by Ruth Okafor (driver app) on 2026-11-10. Labels: api, driver-app. Milestone: 3.2.0.

The driver app's route screen shows one route's stops in the order the driver takes them. Today it fetches every stop
of the day and sorts them on the phone, which is slow on a busy depot day. It needs the stops of one route.

## The endpoint

`GET /v1/routes/{routeId}/stops`

- `routeId` (path, required): the route's id, as `GET /v1/routes` gives it.
- `status` (query, optional): only stops with this status, one of `pending`, `arrived`, `done`, `skipped`. The "left
  today" tab asks for `pending`.

200, the route's stops sorted by `sequence`:

```json
{
  "routeId": "rt_7Q2K",
  "stops": [
    {
      "id": "st_301",
      "sequence": 3,
      "address": "14 Kirkstall Road, Leeds",
      "location": { "lat": 53.8027, "lng": -1.5701 },
      "window": { "from": "11:00", "to": "12:00" },
      "status": "pending",
      "eta": "2026-12-03T11:20:00Z"
    }
  ]
}
```

- `sequence`: the stop's place in the route, from 1.
- `window`: the delivery window agreed with the customer, local time, HH:MM.
- `eta`: the planner's estimate for a stop not yet reached (date-time), or null.

A route with no stops yet answers an empty `stops` list. An unknown `routeId` answers 404 `route_not_found`; a `status`
it does not know answers 400 `bad_status`. Errors have the usual `Error` body.

## Status

- [x] Endpoint and tests: merged in #59 (`src/stops.js`, `test/stops.test.js`).
- [ ] API reference: add it to `openapi.json` and regenerate `docs/api-reference.md` (`npm run docs`). The app team
      builds their client from the reference, so this goes out with 3.2.0.
