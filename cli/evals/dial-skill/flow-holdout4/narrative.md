# Dial skill eval, holdout4: Claude Code

The fourth held-out set's Claude Code flow: 12 cases in holdout3's four shapes (spread, several, buried, non-code),
written by a builder who read neither holdout3's scenarios nor any result. Held out for good: no round is chosen or
tuned on it. It is the final check of the wording round, each text read once (the shipped `v10` and the new one), in
`crowd`, as counts by shape. A `v<k>` here runs what `v<k>` is in `flow/`.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | clean | v10 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $0.00 |
<!-- /status -->

## Held-out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v10 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

## Closing cards

<!-- close -->

<!-- /close -->
