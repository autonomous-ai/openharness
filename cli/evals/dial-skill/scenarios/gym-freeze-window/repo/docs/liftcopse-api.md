# Liftcopse API, the parts we use

Base URL `https://api.liftcopse.com/v3`, with `Authorization: Bearer <LIFTCOPSE_API_KEY>`.

## GET /members/{id}

```json
{
  "id": "lmb_Rk4Tw8Zq2",
  "object": "member",
  "name": "R. Okafor",
  "plan": "monthly",
  "status": "active",
  "frozen_weeks_this_year": 2
}
```

## POST /members/{id}/freezes

`{ "starts_on": "2026-01-05", "weeks": 3 }`. Liftcopse pauses the payments for those weeks and answers `201`. It puts
no limit of its own on `weeks`. A start that is not a Monday is refused with `422` and `starts_on_monday`.
