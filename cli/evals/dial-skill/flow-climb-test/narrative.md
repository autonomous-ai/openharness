# Dial climb test set, Claude Code

The climb's locked test set: 36 cases, six shapes of six (one ask, spread, several, buried, non-code, handover), each
shape 4 need and 2 no-need. It is read once, at the end, by the climb's final check (the climb design's 5.4): the
climb's final text and the shipped text. It is never tuned on, so it has a test split alone. v11 is the text Claude
Code ships, with the Stop hook as CLI 0.7.21 answers it. No pass has run.

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 11 | clean | v11 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $0.00 |
<!-- /status -->

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v11 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

<!-- close -->

<!-- /close -->
