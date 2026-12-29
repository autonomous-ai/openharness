# Seedtally pauses: our notes

Our copy of https://docs.seedtally.io/guides/pausing-deliveries, taken 2026-11-18, API version `2026-09`. General
notes (auth, errors, subscriptions): [seedtally-api.md](seedtally-api.md).

## Pause a delivery

`POST /subscriptions/{id}/deliveries/{delivery_id}/pause`

| field | |
|---|---|
| `billing` | Required. `skip` or `credit`. |
| `note` | Optional, shown in the dashboard. |

- `skip`: the delivery's line is left off the next invoice. The subscriber pays nothing for that week.
- `credit`: the delivery is invoiced as usual and the same amount is added to the subscription's account balance,
  which Seedtally takes off the next invoice.

A farm sends the billing it offers its subscribers. It can differ from one pause to the next.

```json
{ "billing": "skip" }
```

```json
{ "billing": "credit" }
```

The answer is the pause (`201`):

```json
{
  "id": "spz_Hq2Wn7Kt4Lx9Bd",
  "object": "pause",
  "subscription": "ssub_7Qd2LmW9xKe4Rt",
  "delivery": "sdl_Pw4Tz9Lk2Hq7Vn",
  "billing": "skip",
  "created": 1795512000
}
```

## When a delivery can be paused

Seedtally makes a delivery's invoice final 24 hours before its `delivers_at`; from then on the delivery is `locked`
and a pause is refused with `409 delivery_locked`. Any earlier time is the farm's own cutoff to set: most farms stop
pauses 48 or 72 hours before delivery, so the packing lists hold. Seedtally does not enforce a farm's cutoff; check it
before you call.

## How many pauses

Seedtally sets no limit on pauses. The subscription's `season_pauses` counts the current season's paused deliveries,
for a farm that sets a limit of its own.

## Undo a pause

`DELETE /subscriptions/{id}/deliveries/{delivery_id}/pause` takes a pause back while the delivery is not `locked`.
