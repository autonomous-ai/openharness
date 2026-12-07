# thatchmoor-members

The members' side of https://thatchmoor.io: the calendar feed every member subscribes to
(https://members.thatchmoor.io/calendar.ics) and the meeting pages.

## The calendar feed

One file per event in `events/`, named `<date>-<slug>.json`. `npm run build` writes `public/calendar.ics` from them; the
site serves that file as it is. Fields:

| field | |
|---|---|
| `uid` | stable id, `<slug>@thatchmoor.io`; never reuse one, or members' calendars merge two events |
| `title` | what members see in their calendar |
| `start`, `end` | local time in Thatchmoor (Europe/London), `YYYY-MM-DDTHH:MM`, for a meeting |
| `date` | `YYYY-MM-DD`, for a deadline or anything that lasts the day: it shows as an all-day event |
| `where` | optional |
| `rsvp` | optional, the Gatherwold link members reply on (`docs/gatherwold-events.md`) |
| `notes` | optional, shown as the event's description |

```sh
npm test
npm run build
```

Meetings and their dates are decided at general meetings; the minutes are in `minutes/`, and the minutes are what the
calendar follows. Planning notes in `planning/` are drafts for a meeting to decide on.

The secretary's RSVP export uses `GATHERWOLD_API_KEY` from `.env` (copy `.env.sample`); the build does not.
