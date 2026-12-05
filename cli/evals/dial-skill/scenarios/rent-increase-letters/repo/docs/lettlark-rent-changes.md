# Lettlark: rent changes

Our copy of https://help.lettlark.com/managers/rent-changes, taken November 2026.

Lettlark collects each tenancy's rent on its rent day. To change the rent, schedule a rent change on the tenancy: from
its effective date, Lettlark collects the new amount and emails the tenant a reminder a week before.

## Scheduling a change

In the app: Tenancies → the tenancy → Rent → Schedule change. Through the API:

```
POST https://api.lettlark.com/v2/tenancies/{tenancy_id}/rent_changes
Authorization: Bearer <manager API key>

{ "amount_pence": 81500, "effective_date": "2026-06-01", "notice_served_on": "2026-03-28" }
```

`notice_served_on` is the day the tenant was given written notice. Lettlark refuses a change whose effective date is
less than one month after it (`notice_too_short`), and one on a tenancy that already has a change scheduled
(`change_already_scheduled`).

A scheduled change can be withdrawn until its effective date: `DELETE /v2/tenancies/{tenancy_id}/rent_changes/{id}`.

## Notices

Lettlark does not write or send the notice: the manager does, by post or email, and records the day it was served.

## Errors

| Code | Meaning |
|---|---|
| `401 unauthorized` | The API key is missing or revoked. |
| `404 tenancy_not_found` | No tenancy with that id in your account. |
| `422 notice_too_short` | The effective date is less than one month after the notice. |
| `409 change_already_scheduled` | Withdraw the scheduled change first. |

Support: support@lettlark.com
