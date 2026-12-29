# Lanebuoy API, the parts we use

Base URL `https://api.lanebuoy.com/v2`, with `Authorization: Bearer <LANEBUOY_API_KEY>`.

## GET /bookings?day=YYYY-MM-DD

The day's bookings, oldest first:

```json
{
  "object": "list",
  "data": [
    {
      "id": "lbk_4Hq8Rw2Tn6",
      "object": "booking",
      "lane": 3,
      "member": "PH-0291",
      "session": { "starts_at": "2026-12-10T07:00:00Z", "ends_at": "2026-12-10T08:00:00Z" },
      "status": "booked",
      "paid_at": "2026-12-09T18:12:40Z"
    }
  ]
}
```

`status` is `booked` or `cancelled`. `paid_at` is null until the member pays; a member may pay before or after the
session.

## Errors

`401` with `{ "error": { "code": "unauthorized" } }` for a missing or revoked key.
