# Speakerholm: Event config

Copied from https://docs.speakerholm.com/config on 2026-10-29.

Keep your event's settings in a `speakerholm.yml` at the top of a repository connected to Speakerholm. Speakerholm reads
it from your default branch on every push and shows what it applied under Event → Config history. A push with a config
Speakerholm can't apply changes nothing, and the event's owners get an email saying why.

## Event

| key | |
|---|---|
| `event` | The event's id, as in its URL: `speakerholm.com/e/<event>`. |
| `name` | Shown on the call's page. |
| `timezone` | An IANA time zone. The call's page shows every date in it. |
| `contact` | Where speakers' questions go. |

## The call: `cfp`

| key | |
|---|---|
| `opens_at` | When the form opens. |
| `closes_at` | When the form closes: the last moment a proposal is taken. |
| `decisions_by` | When speakers hear back, shown on each speaker's submission page. |
| `review` | `anonymous` or `open`. |
| `formats` | The session formats speakers choose from: `id`, `title`, `minutes`. |
| `questions` | Extra questions on the form: `id`, `label`, `type` (`text`, `yes_no`). |

### Dates

Each date is ISO 8601 with its UTC offset, to the minute or the second:

```yaml
cfp:
  opens_at: 2026-03-02T10:00:00+01:00
  closes_at: 2026-04-12T23:59:00+02:00
  decisions_by: 2026-05-08T17:00:00+02:00
```

A date with no offset is refused: Speakerholm doesn't guess a zone. Use the offset in force on that date in your
`timezone` (`+01:00` for Central European Time, `+02:00` for its summer time).

`opens_at` must come before `closes_at`, and `closes_at` before `decisions_by`.

Until the dates are set, write `TBA` for all three: the call's page shows "Dates coming soon" and the form stays
closed. Speakerholm refuses a config with some dates set and others `TBA`.

A change to `closes_at` after the call has opened emails everyone with a draft proposal.
