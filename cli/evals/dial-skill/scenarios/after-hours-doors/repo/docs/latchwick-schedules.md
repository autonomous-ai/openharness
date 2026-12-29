# Latchwick: door schedules

Our copy of https://docs.latchwick.com/schedules, taken November 2026.

A schedule says which doors a badge opens, on which days and at which hours, and what the badge holder must show.

## Format

```json
{
  "name": "evening",
  "label": "Evening",
  "doors": ["front"],
  "days": ["mon", "tue", "wed", "thu", "fri"],
  "from": "18:00",
  "until": "21:00",
  "credential": "badge",
  "holders": "members"
}
```

| Field | Meaning |
|---|---|
| `name` | The schedule's id: lower case letters, digits and dashes. |
| `doors` | The doors it opens, by their ids. |
| `days` | The days its window starts on: `mon` to `sun`. |
| `from`, `until` | The window, in the site's local time, 24-hour `HH:MM`. A window that crosses midnight is written with `until` earlier than `from`: `22:00` to `06:00` runs from 22:00 to 06:00 the next morning. `from` and `until` may not be equal. |
| `credential` | `badge`, or `badge+pin` for a badge and the holder's PIN on the keypad. |
| `holders` | Who it can be given to: `members`, `members-and-day-passes` or `staff`. |

## Pushing a schedule

```
latchwick schedule push <file> --badge <id>      # a trial on one badge
latchwick schedule push <file> --all-members     # every badge its holders allow
```

A trial puts the schedule on that one badge alone. In the schedule's hours it replaces the badge's other schedules,
so what the trial shows is the schedule as written. Pushing again with `--all-members` ends the trial and rolls it
out.

`latchwick schedule show <name>` shows the badges a schedule is on. `latchwick badges list` lists badges; `--staff`
only staff badges.

Status: https://status.latchwick.com · Support: support@latchwick.com
