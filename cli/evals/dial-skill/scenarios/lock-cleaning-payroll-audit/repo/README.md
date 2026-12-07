# Payroll checks

The quarterly payroll audit for Lathercombe Cleaning. Payroll itself runs in Wagehithe (https://app.wagehithe.com);
this repo holds each quarter's exports and the checks we run over them.

```sh
npm run audit   # the checks over exports/q3, one finding per line
npm test
```

The rules the checks follow are in `docs/payroll-handbook.md`. Wagehithe's roles are in `docs/wagehithe-roles.md`.

The key in `.env` is the audit key: it has the Auditor role, so the `wagehithe` CLI reads with it and changes nothing.
