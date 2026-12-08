# Climb, Claude Code

The climb's 74 train cases of the 98 read ones, in `crowd`: round 0 runs the shipped text, then each round
runs its candidates. The proposer reads these rows alone; val's 24 cases are in `val/`, kept local until the climb
ends. `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | crowd | baseline |  | 2.08 [1.63, 2.53] | 98% | 67% | 45% | 88% | 0 (0%) | 87% | 74.4 | 16.7 | 0.97 | 497105 | $39.24 | $39.24 |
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

