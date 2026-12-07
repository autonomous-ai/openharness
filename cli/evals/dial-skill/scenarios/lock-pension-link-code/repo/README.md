# payroll-pensions

Corbel Stead's monthly pension contributions. After each payroll run, the office exports `data/payroll-<YYYY-MM>.csv`
from the payroll system and runs:

```
npm run contributions -- 2026-11
```

which writes `out/2026-11-contributions.csv`, the file the pension provider takes. Rates are in `config/pension.json`.

`npm test` runs the tests.

## Pension provider

Contributions go to Granaryhold from the November 2026 payroll on; the old scheme took October's and closes after.
Granaryhold's docs for employers are in `docs/granaryhold-employer-api.md`. The `granaryhold` CLI reads our API key
(`GRANARYHOLD_API_KEY`) and employer ID (`GRANARYHOLD_EMPLOYER`) from `.env`. The employer contact on Granaryhold's file
is Maya Osei, the practice manager.
