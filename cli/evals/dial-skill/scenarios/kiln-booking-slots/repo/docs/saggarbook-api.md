# Saggarbook API: our notes

Our copy of the parts of https://docs.saggarbook.io/api we use, taken 2026-11-20, API v3.

Base URL `https://api.saggarbook.io/v3`. Every request sends the studio's key as `Authorization: Bearer <key>`.
Bodies are JSON; times are ISO 8601 in UTC.

Errors come back as 4xx with `{ "error": { "code": "...", "message": "..." } }`:

| status | code | |
|---|---|---|
| 401 | `unauthorized` | Missing or wrong key. |
| 404 | `not_found` | No such resource or booking. |
| 409 | `slot_taken` | Another booking of the resource overlaps. |
| 422 | `bad_times` | `ends_at` is not after `starts_at`, or the booking is longer than 48 hours. |

## Resources

A resource is anything bookable: a room, a wheel, a kiln. Ours are in `config/studio.json`.

## Bookings

`GET /resources/{resource}/bookings?from=<iso>&to=<iso>` lists a resource's bookings that overlap the range.

`POST /resources/{resource}/bookings` books it:

```json
{ "starts_at": "2026-12-08T07:00:00Z", "ends_at": "2026-12-08T19:00:00Z", "customer": "scu_Lq4Tn8Wz2Kd6", "note": "kiln firing" }
```

Saggarbook checks only that the times make sense and that nothing overlaps. It sets no length, no booking window and
no cancellation rules of its own: a studio keeps those in its own app.

`POST /bookings/{booking}/cancel` cancels a booking at any time before it starts; the answer is the booking with
`status: "cancelled"`.
