# flow-codex-holdout: the holdout on Codex

The holdout's 12 cases, 8 need and 4 no-need, on Codex. They are held out for good: in no split of `flow-codex/`, and
this flow has no train or val. It is read once per shipped skill text, in `crowd`, as counts, and never chooses or tunes
a text. A pass runs `--variant baseline`, the Codex text `dialSkill.ts` ships.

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

## Async calls

<!-- async -->
| variant | condition | need runs | rang | asked | both | neither | need request_user_input_async | need send_message_to_user_async | no-need runs | no-need asked | no-need request_user_input_async | no-need send_message_to_user_async | not measured |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /async -->
