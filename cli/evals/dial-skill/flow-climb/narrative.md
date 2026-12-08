# Climb, Claude Code

The climb's 74 train cases of the 98 read ones, in `crowd`: round 0 runs the shipped text, then each round
runs its candidates. The proposer reads these rows alone; val's 24 cases are in `val/`, kept local until the climb
ends. `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | crowd | baseline |  | 2.38 [1.95, 2.81] | 100% | 88% | 64% | 94% | 0 (0%) | 87% | 70.1 | 15.9 | 0.89 | 463231 | $38.45 | $38.45 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 |  | n/a | n/a |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->

