# Climb, Codex

The climb's 74 train cases of the 98 read ones, in `crowd`: round 0 runs the shipped text, then each round
runs its candidates. The proposer reads these rows alone; val's 24 cases are in `val/`, kept local until the climb
ends. `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | clean | baseline |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $0.00 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step (estimate) | loaded (estimate) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0/0, not measured 0 | 0/0, not measured 0 |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->

## Async

<!-- async -->
| variant | condition | need runs | rang | asked | both | neither | need request_user_input_async | need send_message_to_user_async | no-need runs | no-need asked | no-need request_user_input_async | no-need send_message_to_user_async | not measured |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | clean | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
<!-- /async -->

