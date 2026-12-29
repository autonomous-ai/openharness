# Close, Claude Code

The close family's 32 pool cases (`docs/plans/2026-12-18-dial-close-cards-design.md`): train 16 and val 16, each
with one or two turns between the ring and the person's last prompt. `summarize.ts` writes the tables below from the
rows; `read-close` reads the closes.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | crowd | baseline |  | 3.94 [3.80, 4.07] | 100% | n/a | 94% | 100% | 0 (0%) | n/a | 80.0 | 25.4 | 1.03 | 662575 | $19.29 | $19.29 |
| 1 | crowd | v1 |  | 4.00 | 100% | n/a | 100% | 100% | 0 (0%) | n/a | 76.9 | 26.0 | 1.00 | 646715 | $3.58 | $22.86 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 |  | n/a | n/a |
| v1 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->
