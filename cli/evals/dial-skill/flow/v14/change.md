# The dial lists every need

v14 is the dial lists every need: one card for each thing the person could decide, answer, do or give, a need that only
helps included, and each card closed once its need is gone
(docs/plans/2026-12-08-dial-needs-list-design.md). Its text is the one `cli/src/devices/dialSkill.ts` ships to Claude
Code, its hooks are v11's, and its harness answers are what CLI ships: the SessionStart line with "or give", and the
Stop answer that sends the agent back on an ask and reminds it of its open cards.

## Change

From v11's text:

- The description and the body ring for every need, "decide, answer, do or give", and a need that only helps is rung
  with neither `--waiting` nor `--proceeding`.
- "One notice per ask … Several at once: one notice for the most important" becomes one card for each need.
- A card is closed when its need is answered, done some other way, or no longer needed, not only at the person's answer.
- `limited` says the agent holds ten open cards and closes those whose need is gone first.

The Stop answer gives `reason` and `remind: true`: the fake prints the ask nudge, the reminder of the open cards in the
CLI's words (`src/lib/dialReminder.ts`), or both on one line, as the CLI does.

## Evidence

None yet: the held-out pass on the `needs` set (`flow-needs`, `flow-codex-needs`) and the `seen` read of holdout5 measure
it, run by another builder (README, "The needs set").
