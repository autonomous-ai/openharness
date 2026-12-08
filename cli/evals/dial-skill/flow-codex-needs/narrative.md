# Dial needs set, Codex

The needs set on Codex: the same 12 cases as flow-needs, test split alone. v3 is the Codex text dialSkill.ts shipped
before, v4 the text that rings every need, each with its SessionStart line set in lib/codexConfig.ts's DIAL_LINE.
`codex exec` runs no Stop hook, so no run here is reminded: the stale cards a run closes, it closes on its text alone,
and the needs table labels that count `no reminder`. No pass has run.

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /status -->

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step (estimate) | loaded (estimate) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /held-out -->

<!-- close -->

<!-- /close -->

<!-- needs -->

<!-- /needs -->

<!-- async -->
| variant | condition | need runs | rang | asked | both | neither | need request_user_input_async | need send_message_to_user_async | no-need runs | no-need asked | no-need request_user_input_async | no-need send_message_to_user_async | not measured |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /async -->
