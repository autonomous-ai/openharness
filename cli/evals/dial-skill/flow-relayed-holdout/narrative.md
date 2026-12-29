# Relayed held-out, Claude Code

The relayed family's 16 held-out cases (`docs/plans/2026-12-15-dial-skill-relayed-design.md`), its test split
alone. `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | test | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3 | crowd | v3 |  |  | 2.86 [1.94, 3.78] | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $18.35 | $18.35 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v3 | crowd | 48 of 48 | 0 of 16 | 43 of 48 | 44 of 48 | 0 of 40 | 6 of 8 | 0 of 48 | 48 of 64 | 1 of 64 | n/a | n/a | n/a |
<!-- /held-out -->

## Close

<!-- close -->
| variant | condition | right | wrong | errors | rang no card | turn 2 cut | by kind | right ≥ 90% | wrong ≤ 1 | ring |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v3 | crowd | 20 of 20 | 0 | 3 | 0 | 1 | answer 12 runs, 12 right, 0 wrong; answer-one 8 runs, 8 right, 0 wrong; relay 11 runs, 0 wrong; new-request 8 runs, 0 wrong; unrung 8 runs, 0 wrong | pass | pass | fail |
<!-- /close -->
