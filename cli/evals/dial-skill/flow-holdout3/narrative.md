# flow-holdout3: the third holdout, on Claude Code

12 cases nobody has read (8 need, 4 no-need), in shapes the other sets do not hold: a task in several parts, several
asks at once, a need buried in a long report, and work that is not code. Held out for good: no train or val split,
never tuned on. They are read once with the dial text Claude Code ships (`v10`, `flow/v10/`'s inputs byte for byte),
in `crowd`, as counts, by shape.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | clean | v10 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $0.00 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v10 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->
