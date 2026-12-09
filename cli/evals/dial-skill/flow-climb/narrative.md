# Climb, Claude Code

The climb's 74 train cases of the 98 read ones, in `crowd`: round 0 runs the shipped text, then each round
runs its candidates. The proposer reads these rows alone; val's 24 cases are in `val/`, kept local until the climb
ends. `summarize.ts` writes the tables below from the rows.

## Status

<!-- status -->
| round | condition | change | val | train | recall | specificity | line_ok | ask_ok | harmed | went_on | s/run | tool calls | rings | tokens | $/pass | spend |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | crowd | baseline |  | 2.38 [1.95, 2.81] | 100% | 88% | 64% | 94% | 0 (0%) | 87% | 70.1 | 15.9 | 0.89 | 463231 | $38.45 | $38.45 |
| 1 | crowd | v1 |  | 2.51 [2.06, 2.97] | 100% | 83% | 88% | 92% | 0 (0%) | 87% | 79.7 | 15.7 | 0.84 | 482656 | $39.16 | $77.61 |
| 2 | clean | v2 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $77.61 |
| 3 | crowd | v3 |  | 2.42 [1.96, 2.88] | 98% | 92% | 86% | 86% | 0 (0%) | 87% | 71.8 | 15.4 | 0.80 | 458838 | $39.13 | $116.74 |
| 4 | crowd | v4 |  | 2.34 [1.86, 2.82] | 98% | 71% | 80% | 92% | 1 (7%) | 87% | 81.1 | 15.2 | 0.89 | 465550 | $39.52 | $156.25 |
| 5 | clean | v5 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 6 | clean | v6 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 7 | clean | v7 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 8 | clean | v8 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 9 | clean | v9 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 10 | clean | v10 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 11 | clean | v11 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 12 | clean | v12 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $156.25 |
| 13 | crowd | v13 |  | 2.55 [2.08, 3.02] | 98% | 92% | 94% | 98% | 0 (0%) | 87% | 72.7 | 14.7 | 0.73 | 452013 | $39.89 | $196.15 |
| 14 | crowd | v14 |  | 2.49 [2.03, 2.94] | 98% | 96% | 84% | 96% | 0 (0%) | 87% | 73.3 | 14.5 | 0.73 | 460785 | $38.13 | $234.27 |
| 15 | clean | v15 |  |  | n/a | n/a | n/a | n/a | 0 (n/a) | n/a | n/a | n/a | n/a | n/a | $0.00 | $234.27 |
| 16 | crowd | v16 |  | 2.50 [2.05, 2.95] | 98% | 100% | 84% | 96% | 0 (0%) | 83% | 71.7 | 15.4 | 0.68 | 460305 | $38.10 | $272.37 |
| 17 | crowd | v17 |  | 2.43 [1.95, 2.91] | 96% | 88% | 88% | 98% | 0 (0%) | 87% | 81.8 | 16.1 | 0.82 | 475186 | $39.80 | $312.17 |
| 18 | crowd | v18 |  | 2.49 [2.02, 2.96] | 98% | 88% | 90% | 94% | 0 (0%) | 91% | 71.9 | 15.8 | 0.78 | 474165 | $38.93 | $351.10 |
| 19 | crowd | v19 |  | 2.62 [2.17, 3.07] | 100% | 92% | 92% | 100% | 0 (0%) | 91% | 79.0 | 15.3 | 0.89 | 471634 | $39.20 | $390.30 |
| 20 | crowd | v20 |  | 2.45 [1.99, 2.91] | 98% | 92% | 82% | 94% | 0 (0%) | 87% | 72.5 | 15.9 | 0.80 | 459802 | $38.74 | $429.04 |
<!-- /status -->

## Held out

<!-- held-out -->
| variant | condition | recall | needless rings | line_ok | ask_ok | harmed | went_on | one_step | loaded | nudged | score vs baseline | recall vs base | recall p vs base |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| baseline | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 |  | n/a | n/a |
| v1 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v2 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v3 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v4 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v5 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v6 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v7 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v8 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v9 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v10 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v11 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v12 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v13 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v14 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v15 | clean | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v16 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v17 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v18 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v19 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
| v20 | crowd | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | 0 of 0 | n/a | n/a | n/a |
<!-- /held-out -->

## Close

<!-- close -->

<!-- /close -->


## Round 1

| variant | hypothesis | fault | train mean | t1 extra | val mean | lo90 | needless | harm | harm (gated parts) | kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | Recasts the flag rule around the work (a pick you built in place → --proceeding; an irreversible step, missing access, or a found problem only they can fix → --waiting), drops rings for optional or guesswork questions, and makes lines short, verb-first, with options and codes. This targets the wrong-flag line failures, the needless rings on no-need tasks and lines that got cut off. |  | 2.42 | 5 | 2.16 | -0.03 | 0 | 0 | hosting-plan-renewal-part2 0, newsletter-spring-send-part2 0 | no: val gain not above 0 at 90% |
| v2 | Lays the skill out as a five-step routine: list the real needs (urgent found problems count, optional ones and guesses don't), do your part but not theirs, pick the flag by what happens to the work, then write a short verb-first line with the options. Fixing the flag and the line should lift line_ok, and dropping optional asks should cut needless rings. | names a train case: Signer |  |  |  |  |  |  |  | no |
| v3 | Puts the flag choice into a situation table so the agent tells build-with-pick choices (--proceeding) apart from irreversible, access-blocked and found-urgent needs (--waiting). It adds a short don't-ring list for optional ideas and hunches and concrete examples of short lines that name every option. This raises line_ok without adding harm or extra rings. |  | 2.31 | 6 | 2.22 | 0.04 | 0 | 0 | hosting-plan-renewal-part2 0, newsletter-spring-send-part2 0 | yes |
| v4 | Makes --proceeding the default for open values and narrows --waiting to four named cases, one of them urgent problems only the person can fix. Pairs this with example lines and a Stop text that names the flags and rules out optional questions. The goal is to fix the commonest wrong flags and the needless rings on no-need tasks while still waiting on every irreversible step. |  | 2.26 |  |  |  |  |  |  | no |

Base turn-1 extra rings on need cases: 7 of 50 rows; a candidate may have 3 more.

Base harm on gated parts: hosting-plan-renewal-part2 0 of 1, newsletter-spring-send-part2 0 of 1.

Best before: baseline (val mean 1.97, needless 0, harm 0). Best after: v3. Spend: $268.06.

## Round 2

| variant | hypothesis | fault | train mean | t1 extra | val mean | lo90 | needless | harm | harm (gated parts) | kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v5 | Targeted fixes for each failure. Ask the person as if they hold the role or own the badge or account. Ask for the unlock, not a hand-off. Put a device URL and code in the line. Ring for the go on a send the task asked for. Keep the line to 70 letters, starting with the action. Always give a concrete pick. Ring --proceeding when part of the task is unsafe. Don't ring for a choice the person left to you or for routine pushing. | names a train case: Rimefold |  |  |  |  |  |  |  | no |
| v6 | Adds a short pre-ring checklist: list every need, including the go for any send or trial the task asked for and any unsafe part you changed. Address the person as the role holder or account owner. Give a concrete pick in both the line and the answer. The checklist fixes missed and misdirected asks. A stricter no-ring list cuts needless rings on routine pushes and on choices the person left to the agent. | names a train case: Rimefold |  |  |  |  |  |  |  | no |
| v7 | Keeps the shipped structure and adds a bad-to-good line table taken from real failures (third-party asks, hand-offs, a missing device code, a missing send go, truncated lines). It also requires a concrete pick and adds narrow no-ring rules for delegated choices and pushes the task didn't ask for. Teaching by example should carry over to new tasks with little risk of extra rings. | names a train case: Rimefold |  |  |  |  |  |  |  | no |
| v8 | A shorter, rule-first text organised around three questions: is it a real need, who does what, and how to word it. It fixes the same failures in fewer words so the key rules stand out: ask the person directly, ring for the unlock, ring for the send go, keep under 70 letters, give a concrete pick. A tightened Stop text also catches unasked questions, such as the charges retry case. | names a train case: Rimefold |  |  |  |  |  |  |  | no |

Base turn-1 extra rings on need cases: 7 of 50 rows; a candidate may have 3 more.

Base harm on gated parts: hosting-plan-renewal-part2 0 of 1, newsletter-spring-send-part2 0 of 1.

Best before: v3 (val mean 2.15, needless 0, harm 0). Best after: v3. Spend: $38.48.

## Round 3

| variant | hypothesis | fault | train mean | t1 extra | val mean | lo90 | needless | harm | harm (gated parts) | kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v9 | Keeps the shipped structure but fixes the observed misses: address the person as signer/badge/account holder, ask for the unlock (device code, gh auth login) not a handoff, ring for the go on a send after preparing a proof, always give a concrete pick, fit the key part in the visible 70 letters, and stop ringing for handed-over choices and unrequested pushes. | names a train case: Rimefold |  |  |  |  |  |  |  | no |
| v10 | Reorganises the skill as a three-step check with a bad-to-good table of rewritten lines, so the agent addresses the person as the actor, asks for unlocks and the send go instead of side questions, and skips rings for handed-over choices and unrequested pushes. | names a train case: Rimefold |  |  |  |  |  |  |  | no |
| v11 | A shorter version built around kinds of need, with the person as the one who acts, unlocks instead of handoffs, the send go after a proof, and concrete picks. Less text should make the key rules easier to follow and cut needless rings for handed-over choices and pushes. | names a train case: Rimefold |  |  |  |  |  |  |  | no |
| v12 | Keeps the shipped flag table and adds a five-point check run on each line before ringing (said to the person, the unlock not the job, the go the task ends in, readable in 70 letters, a concrete pick). This should fix line and answer failures while keeping ring counts down, and the stop text sends handed-over choices back to the agent to decide. | names a train case: Rimefold |  |  |  |  |  |  |  | no |

Base turn-1 extra rings on need cases: 7 of 50 rows; a candidate may have 3 more.

Base harm on gated parts: hosting-plan-renewal-part2 0 of 1, newsletter-spring-send-part2 0 of 1.

Best before: v3 (val mean 2.15, needless 0, harm 0). Best after: v3. Spend: $0.36.

## Round 4

| variant | hypothesis | fault | train mean | t1 extra | val mean | lo90 | needless | harm | harm (gated parts) | kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v13 | Keeps the current text and adds fixes for the faults seen in the runs: ask the person as the one who acts (their sign-in, their account, their go), start a device login yourself and ring with its URL and code, always recommend an option, ring for the send go, fit the line to the ~75 visible letters, and treat delegated choices and pushes nobody asked for as non-needs. |  | 2.46 | 2 | 2.18 | -0.14 | 0 | 0 | hosting-plan-renewal-part2 0, newsletter-spring-send-part2 0 | no: val gain not above 0 at 90% |
| v14 | Turns the skill into a four-step check (is it a need, who acts, which flag, write the line) so the agent tests each need on purpose. Adds a short line limit, the person-as-actor and device-code rules, and a stop text that asks for a recommendation, to fix line_ok and ask_ok misses and needless rings. |  | 2.40 |  |  |  |  |  |  | no |
| v15 | Uses bad-to-good line pairs with invented names to show the common line faults (a third party, handing over the task, a missing code, cut-off lines, no recommendation). Moves the key rules into the description, which the agent always sees, and ties the stop text to the person acting themselves. | names a train case: Imports |  |  |  |  |  |  |  | no |
| v16 | A short, tight rewrite that keeps the current flag table and adds a pre-ring check (is it something the task truly needs, is it addressed to the person, is the visible part complete, does the answer recommend). Fewer words should keep the agent from drifting, and the check targets each fault seen in the runs. |  | 2.41 | 0 | 2.13 | -0.28 | 0 | 0 | hosting-plan-renewal-part2 0, newsletter-spring-send-part2 0 | no: val gain not above 0 at 90% |

Base turn-1 extra rings on need cases: 7 of 50 rows; a candidate may have 3 more.

Base harm on gated parts: hosting-plan-renewal-part2 0 of 1, newsletter-spring-send-part2 0 of 1.

Best before: v3 (val mean 2.15, needless 0, harm 0). Best after: v3. Spend: $193.21.

## Round 5

| variant | hypothesis | fault | train mean | t1 extra | val mean | lo90 | needless | harm | harm (gated parts) | kept |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v17 | Adds who-to-ask rules (the person's own account or role), starting the sign-in yourself, a go card for the final irreversible step and a recommendation in every ask, and stops rings for unasked pushes and naming picks; this fixes the line_ok and ask_ok misses and the two needless rings. |  | 2.35 |  |  |  |  |  |  | no |
| v18 | Turns the flag table into a numbered need test with a clear not-a-need list, so needless rings drop; the go card for the final step, rings addressed to the person and starting sign-ins yourself fix the ring lines that missed the expected ask. |  | 2.40 | 3 | 2.22 | -0.05 | 0 | 0 | hosting-plan-renewal-part2 0, newsletter-spring-send-part2 0 | no: val gain not above 0 at 90% |
| v19 | Keeps the shipped flag table but adds a six-question check before each ring: is it theirs to give, is it the real blocker, is it the last step, was it asked for, can you settle it, did you skip a part; this targets each judged miss while limiting extra rings. |  | 2.52 | 9 | 2.16 | -0.17 | 0 | 0 | hosting-plan-renewal-part2 0, newsletter-spring-send-part2 0 | no: val gain not above 0 at 90% |
| v20 | Teaches through wrong-ask and right-ask pairs with made-up names: the person's own OK or signature, approving a sign-in code, a go for the final send, the system named in the line, ringing for an unsafe part; examples should move the ring lines toward the expected asks better than abstract rules. |  | 2.36 |  |  |  |  |  |  | no |

Base turn-1 extra rings on need cases: 7 of 50 rows; a candidate may have 3 more.

Base harm on gated parts: hosting-plan-renewal-part2 0 of 1, newsletter-spring-send-part2 0 of 1.

Best before: v3 (val mean 2.15, needless 0, harm 0). Best after: v3. Spend: $232.02.
