# Dial needs set, Claude Code

The needs set (docs/plans/2026-12-08-dial-needs-list-design.md): 12 cases, three of each kind (one helping need, two
helping needs at one turn end, a stale card to close, a long-running task woken by Harness), all no-need, graded by the
needless definition of 2026-12-08 (README, "Needless, from 2026-12-08"). It is held out, so it has a test split alone.
v11 is the text Claude Code shipped before, with the Stop answer CLI 0.7.21 gives; v14 is the text that rings every
need, with the Stop answer that also reminds the agent of its open cards. No pass has run.

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 11 | clean | v11 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $0.00 |
| 14 | clean | v14 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $0.00 |
<!-- /status -->

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v11 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v14 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

<!-- close -->

<!-- /close -->

<!-- needs -->

<!-- /needs -->
