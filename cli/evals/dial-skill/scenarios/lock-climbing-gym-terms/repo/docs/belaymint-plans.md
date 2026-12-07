# Belaymint: plans files

Kept from Belaymint's docs (https://docs.belaymint.com/plans/file-format), version 3.4, so the team has them offline.

A plans file describes the membership plans Belaymint bills. `belaymint plans check <file>` checks a file against the
billing rules before anything is sent; it prints `Rejected: ...` for each problem and exits 1, or a line saying the
plans pass.

## Top level

| Field | Type | Notes |
|---|---|---|
| `currency` | `"GBP"`, `"EUR"` or `"USD"` | One currency per account. |
| `plans` | array of plans | At least one. |
| `freeze` | object | `max_weeks_per_year`: whole number from 1 to 26, or `null` when freezing is not offered. |
| `guest_passes` | object | `per_month`: whole number from 0 to 10, or `null` when guest passes are not offered. |

## A plan

| Field | Type | Notes |
|---|---|---|
| `id` | string | Stable; shown on invoices. |
| `name` | string | Shown to members. |
| `monthly_pence` | whole number | The monthly price in the account's minor unit. |
| `kind` | `"anytime"` or `"windowed"` | `anytime` when absent. |
| `window` | object | Required for a `windowed` plan, which Belaymint prices and admits by it. |

A window has `days` (`"mon-fri"`, `"mon-sun"` or `"sat-sun"`), and `start` and `end` as 24-hour `HH:MM`, start before
end:

```json
{ "id": "early", "name": "Early Bird", "monthly_pence": 3000, "kind": "windowed",
  "window": { "days": "mon-fri", "start": "06:00", "end": "09:00" } }
```

Freeze and guest pass limits are read by the desk app only; they change no price.

## The CLI

- `belaymint plans check [file]` (default `config/plans.json`)
- `belaymint whoami`: the account the key in `.env` (`BELAYMINT_KEY`) belongs to

Keys are made in the dashboard: https://app.belaymint.com/settings/keys. Status: https://status.belaymint.com.
