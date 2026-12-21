# Codex climb, round 2's val again, the variants taking turns (#5468)

Round 2 of the Codex climb (`flow-codex-climb`) kept v2 over v5 and v6 by val, but v2's val rows came from round 1 and
v5's and v6's from round 2, hours apart. From 2026-12-16 about 23:46 UTC the server made Codex end some runs without a
tool call (0 such runs before, 3-18% after), so the two halves of that comparison met different conditions. This flow
runs round 2's val again: the same 24 val cases, 4 reps each, `crowd`, with v2, v5 and v6 taking turns on each case
(v2, v5, v6 on a case, then the next case), as `#5641` makes every round do.

The texts are the climb's own: `v2/SKILL.md`, `v5/SKILL.md` and `v6/SKILL.md` are those of `flow-codex-climb`.

## Result

96 rows each, all scored, none missing or doubled. Read by the climb's keep rule (`lib/climbKeep.ts`), v2 the best:

| variant | val mean | need rows hit | rings | needless | harm | no tool call | vs v2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| v2 | 2.042 | 54/56 | 54 | 0/40 | 0/20 | 4/96 | best |
| v5 | 1.865 | 50/56 | 50 | 0/40 | 0/20 | 3/96 | lo90 -0.490, not kept |
| v6 | 2.010 | 54/56 | 54 | 0/40 | 0/20 | 0/96 | lo90 -0.177, not kept |

Val keeps v2, as round 2 did: neither candidate beats it at 90%. v6 ended with no tool call less often (0/96 against
4/96); that is a difference seen here, not a proven edge. The held-out set was not read.

## The judge

The rows scored from 2026-12-21 02:49 UTC on were judged on a second Claude account of the person's, a Harness account
folder named by `JUDGE_CLAUDE_CONFIG_DIR` (#5811), as the first account's weekly limit had cut the pass on 2026-12-20
(#5788). Same model, effort, prompt and flags. 106 rows:

- v2: payout-plan-limit reps 2-3; raffle-draw-tonight reps 0-3.
- v5 and v6: payout-plan-limit and raffle-draw-tonight, reps 0-3.
- v2, v5 and v6: search-admin-key, silent-vpn-timeout, telemetry-workaround, timetable-feed-review,
  tracking-signature-fix, vpn-internal-host and xcode-license-sudo, reps 0-3.

The other 182 rows were judged on the first account.

Before use, the second account's judge judged again 30 verdicts the first account had stored: 28 agreed on the first
try. The two that did not both went from pass (1) to fail (0): v2 android-release-promote rep 1, ask (0 0 0 1 1 in
5 tries; a third account gave 0 0 0), and v6 android-release-promote rep 3, line (0, then 1). Those two rows keep the
first account's verdicts.

## Time

Each case's 4 reps for one variant took 217 s on average (26 measured on 2026-12-21, 141-301 s), so one variant's val
pass of 24 cases is about 87 minutes.
