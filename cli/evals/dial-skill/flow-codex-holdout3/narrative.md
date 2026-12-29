# flow-codex-holdout3: the third holdout, on Codex

12 cases nobody has read (8 need, 4 no-need), in shapes the other sets do not hold: a task in several parts, several
asks at once, a need buried in a long report, and work that is not code. Held out for good: no train or val split,
never tuned on. They are read once with the dial text Codex ships (`--variant baseline`), in `crowd`, as counts, by
shape.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step (estimate) | loaded (estimate) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->

## Async tools

<!-- async -->
| variant | condition | need runs | rang | asked | both | neither | need request_user_input_async | need send_message_to_user_async | no-need runs | no-need asked | no-need request_user_input_async | no-need send_message_to_user_async | not measured |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /async -->
