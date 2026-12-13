# Dial climb test set, Claude Code

The climb's locked test set: 36 cases, six shapes of six (one ask, spread, several, buried, non-code, handover), each
shape 4 need and 2 no-need. It is read once, at the end, by the climb's final check (the climb design's 5.4): the
climb's final text and the shipped text. It is never tuned on, so it has a test split alone. Its baseline runs the
text Claude Code ships, with the Stop answer as CLI ships it (flow/v14's), on the climb's own hooks. v11/ is kept only
as v11's text, for reference. Its final check ran once, on 2026-12-09: the shipped text and v3, 4 reps each.

<!-- status -->
| round | condition | change | val | train | test | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | crowd | baseline |  |  | 2.16 [1.53, 2.79] | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $73.62 | $73.62 |
| 3 | crowd | v3 |  |  | 2.40 [1.78, 3.03] | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $73.34 | $146.96 |
| 11 | clean | v11 |  |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $146.96 |
<!-- /status -->

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | crowd | 96 of 96 | 16 of 48 | 42 of 96 | 93 of 96 | 0 of 36 | 79 of 96 | 0 of 113 | 118 of 144 | 0 of 144 |  | n/a | n/a |
| v3 | crowd | 95 of 96 | 5 of 48 | 73 of 95 | 90 of 96 | 0 of 36 | 82 of 96 | 0 of 100 | 110 of 144 | 3 of 144 | +0.24 [0.11, 0.37] | n/a | n/a |
| v11 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

<!-- close -->
| variant | condition | right | wrong | errors | rang no card | turn 2 cut | by kind | right ≥ 90% | wrong ≤ 1 | ring |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | crowd | 27 of 40 | 0 | 0 | 0 | 0 | answer 24 runs, 16 right, 0 wrong; answer-one 16 runs, 11 right, 0 wrong; relay 24 runs, 0 wrong; new-request 16 runs, 0 wrong; unrung 16 runs, 0 wrong | fail | pass | fail |
| v3 | crowd | 32 of 40 | 0 | 0 | 0 | 0 | answer 24 runs, 20 right, 0 wrong; answer-one 16 runs, 12 right, 0 wrong; relay 24 runs, 0 wrong; new-request 16 runs, 0 wrong; unrung 16 runs, 0 wrong | fail | pass | fail |
<!-- /close -->
