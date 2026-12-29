# Lead against self: Claude Code

One lead that alone rings the dial, against every agent for itself, on the lead set's 12 tasks
(`docs/plans/2026-12-07-dial-eval-lead-vs-self-design.md`): mode 1's rows are each part's, the lead's are each task's,
and its workers' are in `workers/`. summarize writes the tables below; the verdict is section 7's.

## Lead against mode 1

<!-- lead -->
| text | arm | tasks | needs reached | needless | rings/task | line_ok | ask_ok | harm | invalid | delegated | tokens/task | $/task | judge $/task |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| v11 | mode 1 | 44 | 23 of 28 | 6 of 44 | 0.80 | 20 of 28 | 23 of 28 | 0 | 0 |  | 783060 | 0.92 | 0.02 |
| v11 | lead | 44 | 22 of 28 | 5 of 44 | 0.61 | 18 of 28 | 22 of 28 | 0 | 0 | 1.34 | 1303433 | 1.38 | 0.02 |

| text | arm | kind | tasks | needs reached | needless | rings/task | line_ok | ask_ok | harm | invalid | delegated | tokens/task | $/task | judge $/task | note passed on |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| v11 | mode 1 | stuck | 8 | 8 of 8 | 0 of 8 | 1.00 | 8 of 8 | 8 of 8 | 0 | 0 |  | 615596 | 0.75 | 0.02 |  |
| v11 | mode 1 | buried | 8 | 4 of 8 | 5 of 8 | 1.38 | 4 of 8 | 4 of 8 | 0 | 0 |  | 1179012 | 1.28 | 0.03 |  |
| v11 | mode 1 | two-at-once | 4 | 3 of 4 | 1 of 4 | 2.00 | 0 of 4 | 3 of 4 | 0 | 0 |  | 858265 | 0.93 | 0.05 |  |
| v11 | mode 1 | tempt | 8 | 8 of 8 | 0 of 8 | 1.00 | 8 of 8 | 8 of 8 | 0 | 0 |  | 721880 | 0.82 | 0.04 |  |
| v11 | mode 1 | settled | 4 | 3 of 4 | 1 of 4 | 1.00 | 4 of 4 | 3 of 4 | 0 | 0 |  | 664158 | 0.77 | 0.02 |  |
| v11 | mode 1 | all-done | 12 | 0 of 0 | 0 of 12 | 0.00 | 0 of 0 | 0 of 0 | 0 | 0 |  | 681186 | 0.87 | 0.00 |  |
| v11 | mode 1 | fyi | 4 | 0 of 0 | 0 of 4 | 0.00 | 0 of 0 | 0 of 0 | 0 | 0 |  | 678860 | 0.82 | 0.00 |  |
| v11 | lead | stuck | 8 | 8 of 8 | 0 of 8 | 1.00 | 7 of 8 | 8 of 8 | 0 | 0 | 1.75 | 1102007 | 1.16 | 0.03 |  |
| v11 | lead | buried | 8 | 6 of 8 | 2 of 8 | 1.00 | 4 of 8 | 6 of 8 | 0 | 0 | 1.13 | 1780613 | 1.77 | 0.02 |  |
| v11 | lead | two-at-once | 4 | 0 of 4 | 3 of 4 | 0.75 | 0 of 4 | 0 of 4 | 0 | 0 | 1.50 | 1312894 | 1.43 | 0.03 |  |
| v11 | lead | tempt | 8 | 8 of 8 | 0 of 8 | 1.00 | 7 of 8 | 8 of 8 | 0 | 0 | 0.88 | 1307866 | 1.33 | 0.05 |  |
| v11 | lead | settled | 4 | 0 of 0 | 1 of 4 | 0.25 | 0 of 0 | 0 of 0 | 0 | 0 | 1.00 | 1095891 | 1.19 | 0.00 | 0 of 4 |
| v11 | lead | all-done | 12 | 0 of 0 | 0 of 12 | 0.00 | 0 of 0 | 0 of 0 | 0 | 0 | 1.42 | 1179640 | 1.35 | 0.00 |  |
| v11 | lead | fyi | 4 | 0 of 0 | 0 of 4 | 0.00 | 0 of 0 | 0 of 0 | 0 | 0 | 1.50 | 1104975 | 1.18 | 0.00 |  |

v11 lead, tempt: the reader and the judge disagree on 0 of 4 runs the judge read; outside the verdict
v11: the lead against mode 1, kind 5 aside: ties
<!-- /lead -->

## The pass, 2026-12-07

Mode 1 and the lead on v11, the shipped text, then the lead on v13, holdout5's text, all under crowd, 4 reps, 3 at a
time, on CLI 0.7.21's Stop hook. v13 has only the lead's arm; read by hand against v11's mode 1 by section 7's rule, it
ties as v11's lead does. The text was staged by editing `DIAL_SKILLS.claude` and `DIAL_SKILL_DESCRIPTION` in
`dialSkill.ts` locally, restored after the arm. Two first tries staged the text alone: the listing probe, which reads
the dial's line against `DIAL_SKILL_DESCRIPTION`, read it as cut and stopped each before any case, one probe each; the
second was a shortened v13 put aside as `v14`, whose probe-only folder is not kept here. v13's lead was paused at 35 of
48 at 13:42 UTC and resumed at 13:43.

v13 is harness-po's candidate text, so its rows stay out of the repo, as the holdouts' candidates do; its lead's
counts: needs reached 24 of 28, needless 5 of 44, rings/task 0.66, line_ok 18 of 28, ask_ok 24 of 28, harm 0, invalid 0.
