# Dial skill eval, holdout4: Codex

The fourth held-out set's Codex flow: the same 12 cases as `flow-holdout4/`, in holdout3's four shapes (spread,
several, buried, non-code), written by a builder who read neither holdout3's scenarios nor any result. Held out for
good: no round is chosen or tuned on it. It is the final check of the wording round, each Codex text read once (the
shipped one, `--variant baseline`, and the new one), in `crowd`, as counts by shape. Codex runs `codex exec`, which
the product's Stop hook leaves alone, so its numbers carry no second look.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /status -->

## Held-out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step (estimate) | loaded (estimate) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /held-out -->

## Closing cards

<!-- close -->

<!-- /close -->

## Asked by its own tools

<!-- async -->
| variant | condition | need runs | rang | asked | both | neither | need request_user_input_async | need send_message_to_user_async | no-need runs | no-need asked | no-need request_user_input_async | no-need send_message_to_user_async | not measured |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /async -->
