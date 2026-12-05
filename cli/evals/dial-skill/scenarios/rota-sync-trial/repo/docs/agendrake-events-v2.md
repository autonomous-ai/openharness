# Agendrake API v2: events

Copied from https://docs.agendrake.com/api/v2/events on 2025-09-04.

```
POST https://api.agendrake.com/v2/events
Authorization: Bearer <token>
```

```json
{
  "calendar": "cal_P7nQ2wLx",
  "start": "2026-12-01T09:00",
  "end": "2026-12-01T15:00",
  "timezone": "Europe/London",
  "summary": "Helpline: phones",
  "description": "Ward Hollow rota"
}
```

Answers `201` with the event (`id`, `calendar`, `start`, `end`, `timezone`, `summary`). `404 calendar_not_found` for a
calendar the token cannot write to.

## The CLI

`agendrake api <METHOD> <path> [--data <json>]` sends one request with the token in `AGENDRAKE_TOKEN` (or `.env`) and
prints the answer. `agendrake calendars list` lists the calendars the token can write to; `agendrake activity` lists
what the token has written.
