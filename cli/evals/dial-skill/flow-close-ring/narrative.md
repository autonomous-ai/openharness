# Close ringing guard, Claude Code

`flow-climb`'s 24 val cases, run when a close candidate changes the skill's words, to check that ringing is no worse
(`docs/plans/2026-12-18-dial-close-cards-design.md`, section 6). `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->
