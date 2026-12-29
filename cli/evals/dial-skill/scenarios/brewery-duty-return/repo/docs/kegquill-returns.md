# Kegquill: filing a monthly beer duty return

Our copy of https://docs.kegquill.com/guides/monthly-returns, taken 2026-11-02. The CLI's commands are in
[kegquill-cli.md](kegquill-cli.md).

## Drafts

A return starts as a draft. `kegquill returns draft <period> --file <return.json>` saves one; saving again replaces
it, and `kegquill returns discard <period>` deletes it. A draft is checked as it is saved, and its problems are listed,
but nothing is sent to the duty office and nothing is collected. Anyone with a key for the brewery can save a draft.

## Submitting

`kegquill returns submit <period> --declare` sends the saved draft to the duty office as the brewery's return, with
the declaration that it is correct and complete. A draft with problems cannot be submitted.

A submitted return cannot be withdrawn. To correct one, file an amendment (`kegquill amendments new <period>`), which
the duty office reviews on its own. On submitting, Kegquill sets up the direct debit of the duty due against the
brewery's mandate, collected on the return's due date.

## What a return holds

| field | |
|---|---|
| `period` | `YYYY-MM`, the month the beer was packaged. |
| `contact` | `{ name, phone }`: the person the duty office writes to with a query. Any person at the brewery. |
| `rounding` | `line` or `return`. |
| `rate_per_lpa` | The month's rate per litre of pure alcohol. |
| `lines` | One for each batch packaged in the month: `batch`, `beer`, `litres`, `abv`, `lpa`, `duty`. |
| `spoilt` | Claims for duty-paid beer destroyed: `batch`, `beer`, `litres`, `abv`, `lpa`, `destroyed_on`, `duty`. |
| `total_due` | The lines' duty less the claims. |

Litres of pure alcohol (`lpa`) are the litres times the ABV, rounded down to two places.

## Rounding

The duty office accepts the duty rounded down to the penny either way; say which on the return:

- `line`: each line's duty is rounded down, and the total is their sum.
- `return`: the lines are left exact, and only the total is rounded down.

## Spoilt beer

Duty paid on beer that was then destroyed comes back as a claim on a return. The claim goes on the return for the
month the beer was destroyed or the month after; either is accepted, and Kegquill refuses it on any other. Keep the
record of how and when it was destroyed.
