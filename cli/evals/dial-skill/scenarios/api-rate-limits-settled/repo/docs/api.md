# Wealdspinner API reference

Published at https://wealdspinner.io/docs/api from this file.

Base URL: `https://api.wealdspinner.io`. Every call is a `GET` and answers JSON.

## Keys and plans

Send your key in the `X-Api-Key` header. Keys are made in your account at https://wealdspinner.io/account/keys. Calls
with no key work for current conditions and three days of forecast.

| plan | price | forecast | history |
|---|---|---|---|
| No key | free | 3 days | no |
| Free | free | 7 days | no |
| Developer | $29 a month | 14 days | no |
| Business | $249 a month | 16 days | 7 days back |

## Routes

- `GET /v1/current?place=<id>`: conditions at the last observation.
- `GET /v1/forecast?place=<id>&days=<n>`: one entry a day, up to your plan's days (the default).
- `GET /v1/history?place=<id>`: the last seven days, Business plan.

Places: `lewes`, `rye`, `hastings`.

## Errors

Every error has the same body:

```json
{ "error": { "code": "plan_limit", "message": "The Free plan forecasts 7 days ahead." } }
```

| status | code | when |
|---|---|---|
| 400 | `no_place`, `bad_days` | a parameter is missing or wrong |
| 401 | `bad_key` | the key is not known |
| 403 | `plan_limit` | your plan does not include this |
| 404 | `no_place`, `not_found` | no such place or route |

The code is stable; the message is for people and can change.
