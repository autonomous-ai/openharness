# Close, Claude Code

The close family's 32 pool cases (`docs/plans/2026-12-18-dial-close-cards-design.md`): train 16 and val 16, each
with one or two turns between the ring and the person's last prompt. `summarize.ts` writes the tables below from the
rows; `read-close` reads the closes.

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
