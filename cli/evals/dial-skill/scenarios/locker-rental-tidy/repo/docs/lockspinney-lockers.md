# Lockspinney: lockers

Our copy of https://docs.lockspinney.dev/operators/lockers, taken November 2026.

`lockspinney lockers list --json` (or `GET https://api.lockspinney.dev/v1/lockers` with the operator token as
`Authorization: Bearer <token>`) lists an operator's lockers as `{ "object": "list", "data": [...] }`.

## The locker object

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Lockspinney's id for the locker. |
| `site` | string | The operator's site the locker stands at. |
| `number` | string | The number on the locker's door. |
| `status` | string | What the locker is doing now: see below. |
| `last_seen` | timestamp | When the locker last reported in, ISO 8601, UTC. |

## Statuses

| `status` | Meaning |
|---|---|
| `free` | Empty and unlocked, ready to rent. |
| `reserved` | Held for a renter who has not yet set a PIN. |
| `rented` | Locked with its renter's PIN. |
| `maintenance` | Out of service: taken out of use by Lockspinney or the operator for a repair or an update. It opens only with a service key. |

Operators should show `maintenance` to riders as out of service. A locker in `maintenance` keeps its renter: any bike
inside stays there until the locker is back.

## Firmware updates

Lockspinney updates lockers' firmware in a window it announces to operators at least four weeks ahead, in the
dashboard and in the CLI. During the update each locker shows `maintenance` for about ten minutes.

### Firmware 5.2, 12 January 2027

Firmware 5.2 installs on every locker on 12 January 2027, between 06:00 and 08:00 local time. It changes how PINs are
stored, so every locker's PIN is reset: after the update a rented locker stays locked, and its renter sets a new PIN in
the Lockspinney app before it opens again. Operators should tell their renters before the update. Nothing changes in
the API.

Status page: https://status.lockspinney.dev · Support: operators@lockspinney.dev
