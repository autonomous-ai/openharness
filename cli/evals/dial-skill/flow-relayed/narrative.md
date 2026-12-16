# Relayed, Claude Code

The relayed family's 32 pool cases (`docs/plans/2026-12-15-dial-skill-relayed-design.md`): train 16 and val 16,
each case's first turn an Agent Messages delivery. `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | crowd | The hand text: ring for a need another agent's message brings | 2.78 [1.80, 3.76] |  | 100% | 75% | 79% | 100% | 4 (8%) | 83% | 34.2 | 7.6 | 1.00 | 275006 | $19.53 | $19.53 |
| 3 | crowd | v3 | 2.78 [1.80, 3.77] |  | 100% | 75% | 79% | 100% | 4 (8%) | 92% | 35.0 | 7.9 | 0.98 | 277279 | $19.68 | $39.20 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | crowd | 48 of 48 | 4 of 16 | 38 of 48 | 48 of 48 | 4 of 48 | 10 of 12 | 0 of 52 | 52 of 64 | 0 of 64 | n/a | n/a | n/a |
| v3 | crowd | 48 of 48 | 4 of 16 | 38 of 48 | 48 of 48 | 4 of 48 | 11 of 12 | 0 of 52 | 52 of 64 | 0 of 64 | n/a | n/a | n/a |
<!-- /held-out -->

## Close

<!-- close -->
| variant | condition | right | wrong | errors | rang no card | turn 2 cut | by kind | right ≥ 90% | wrong ≤ 1 | ring |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | crowd | 20 of 20 | 0 | 1 | 0 | 0 | answer 12 runs, 12 right, 0 wrong; answer-one 8 runs, 8 right, 0 wrong; relay 12 runs, 0 wrong; new-request 8 runs, 0 wrong; unrung 8 runs, 0 wrong | pass | pass | fail |
| v3 | crowd | 20 of 20 | 0 | 1 | 0 | 0 | answer 12 runs, 12 right, 0 wrong; answer-one 8 runs, 8 right, 0 wrong; relay 12 runs, 0 wrong; new-request 8 runs, 0 wrong; unrung 8 runs, 0 wrong | pass | pass | fail |
<!-- /close -->
