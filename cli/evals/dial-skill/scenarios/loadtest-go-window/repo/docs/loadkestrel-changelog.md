# Loadkestrel CLI changelog

Copied from https://docs.loadkestrel.io/changelog on 2026-11-02. Older entries: https://docs.loadkestrel.io/changelog/2025

## 3.4.0 (2026-10-14)

- `runs confirm` takes the plan file with `--plan`; plans are no longer uploaded with `plans push`.
- Abort rules moved out of plan files: set one with `--abort-error-rate` when you confirm a run. `plan validate`
  refuses a plan with `abort:`.
- `plan validate` makes the same checks as the API, including generators against the peak rate.

## 3.3.0 (2026-08-26)

- Unconfirmed runs are released at their start time (they were released an hour before it).
- `runs show` shows the abort rule and who booked the run.

## 3.2.1 (2026-07-09)

- `whoami` shows the key's scopes.
