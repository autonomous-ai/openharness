# Tidewhelk: the sailings feed

Our copy of https://docs.tidewhelk.com/feeds/sailings, taken September 2026.

`GET https://api.tidewhelk.com/v1/routes/<route>/sailings?from=<date>&to=<date>` lists a route's sailings for the
operating days from `from` to `to`. Send the feed key as `Authorization: Bearer <key>`. The answer is
`{ "route": "...", "generated_at": "...", "sailings": [...] }`, in no set order.

## The sailing object

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Tidewhelk's id for the sailing. |
| `service_date` | string | The operating day the sailing belongs to, `YYYY-MM-DD`: see below. |
| `departs` | string | Departure time, `HH:MM`, 24-hour, local time at the port of departure. |
| `crossing_minutes` | integer | How long the crossing takes. |
| `from`, `to` | string | The ports, by the names the operator gave them. |
| `status` | string | `scheduled`, `cancelled` or `tidal_hold`: see below. |
| `note` | string or null | A line from the operator, shown to passengers. |

## Operating days

An operating day runs from 04:00 to 03:59 the next morning, so that a late boat stays in the schedule of the evening it
belongs to. A sailing whose `departs` is before 04:00 therefore leaves on the **calendar day after** its
`service_date`: a sailing with `service_date` `2026-03-06` and `departs` `00:30` leaves at 00:30 on 7 March.

## Statuses

| `status` | Meaning |
|---|---|
| `scheduled` | The sailing runs. |
| `cancelled` | The operator cancelled the sailing. It does not run. |
| `tidal_hold` | The tide will be too low at a slip at that time, so the sailing does not run. Tidewhelk sets it from the tide tables up to 14 days ahead; the operator can lift it if the tables change. |

Only a `scheduled` sailing runs. A feed may hold sailings of either other status for any day.
