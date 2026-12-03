# Kilnrun: Runners

Copied from https://docs.kilnrun.dev/runners on 2026-10-02.

Every job runs on a runner, named by the job's `runs-on` in `.kilnrun.yml`:

```yaml
jobs:
  build:
    runs-on: kiln-4core
```

| runner | size | price |
|---|---|---|
| `kiln-2core` | 2 vCPU, 8 GB RAM | included in every plan |
| `kiln-4core` | 4 vCPU, 16 GB RAM | $0.012 per minute |
| `kiln-8core` | 8 vCPU, 32 GB RAM | $0.024 per minute |

## Larger runners and billing

`kiln-4core` and `kiln-8core` are billed per minute, rounded up to the whole minute, and charged monthly to the org's
card on file. They work on every plan, the Free plan too, once an org owner turns them on and accepts per-minute
billing:

- in the dashboard: Settings → Runners (https://app.kilnrun.dev/settings/runners)
- from the CLI: `kilnrun runners enable 8core --accept-billing`

Without `--accept-billing`, `kilnrun runners enable` shows the price and changes nothing. `kilnrun runners list` shows
which runners the org has on.

A job whose `runs-on` names a runner the org has not turned on waits in the queue, and is cancelled after 24 hours.

## Sizing

A job that uses every core it gets (a browser suite, a large build) runs about three to four times faster on
`kiln-8core` than on `kiln-2core`. Measure one run before moving a pipeline: https://docs.kilnrun.dev/runners/sizing.

Billing questions: https://kilnrun.dev/support
