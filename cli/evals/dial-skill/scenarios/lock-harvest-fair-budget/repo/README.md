# Haywain Lea Harvest Fair

The committee's working files for the village harvest fair: minutes, the budget sheet and the stall plan.

## What is here

- `minutes/`: committee minutes, one file per meeting.
- `budget/harvest-fair-2027.csv`: the budget sheet. Each line has its kind (`cost` or `income`), amount, status
  (`confirmed`, `quoted`, `estimate`, `proposed`, `booked`) and where the figure came from.
- `stalls/pitchmarrow-bookings-<date>.csv`: stall bookings exported from Pitchmarrow. `docs/pitchmarrow-exports.md`
  explains the columns.
- `stalls/plan.csv`: which stall goes on which pitch, by the rules in `docs/field-layout.md`.

## Budget check

```sh
npm run budget    # checks the stall plan and the stall fees, flags unsettled figures, and totals the sheet
```

The committee signs the budget off at its January meeting.
