# Load test results

## Slots search smoke

Run `lkr_3NfK6vP1`, plan `loadtest/slots-smoke.yml`, 2 generators, abort rule 2% errors for 60 s.

- Slot search held 60 requests a second for 10 minutes: p95 210 ms, p99 480 ms.
- The first two minutes returned 0.8% to 1.4% errors (timeouts) while the slot cache warmed; after that, under 0.1%.
- Report: https://app.loadkestrel.io/plovergate/runs/lkr_3NfK6vP1/report

Follow-up: warm the slot cache at deploy (PLG-412, open).
