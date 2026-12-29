# Claude Code closes a dial card once the person has answered in the terminal (#5688)

Status: approved by Leader01 (section 8). The 48 cases and the kit's change are written; no pass has run.

## 1. What and why

An agent's waiting card stays on the dial until the agent runs `harness device notify --done <id>`, or for 24 hours.
When the person answers in the terminal, agents often leave the card open, so the dial shows a need that is gone. We
want Claude Code to close it in that turn, and to keep every card whose need is still open.

**Scope (Ken, 2026-12-18).** The product's code stays as it is. Only these change:

- the words of Claude Code's dial skill;
- the Stop reminder: its words, and how often it fires. More often is allowed; it stays bounded and never rings.

Not in scope: the session-start line, a new hook, the product closing a card itself, Codex's skill text. The reminder is
one code path for both engines, so the change is made for Claude Code alone (section 8).

**On the person's other computers (AGENTS.md 14).** It works the same there. The agent's own computer keeps its cards
and gives the reminder, whether the dial is attached to it or to another of the person's computers, and a close there
takes the card off every dial. What cannot be the same: a computer keeps the old words until its CLI updates, and a
computer that is off closes nothing (its cards leave the other computers' dials after a minute).

## 2. What we know today

- **The eval already has the simple case, and today's skill passes it.** In `flow-relayed` the person answers on the
  very next turn (`answer`, `answer-one`). Today's skill (v3) closed the right card in 20 of 20 val runs and in 20 of 20
  held-out runs, none of them with the reminder's help. More cases like it would start at the ceiling, and no text could
  beat the base.
- **What the eval never holds is a turn in between.** Every case has two turns. In real use the person does other things
  between the ring and the answer.
- **The reminder can be spent early.** It fires at a stop where the agent holds an open card and has not looked at its
  cards that turn, then not again for 30 minutes (`REMIND_EVERY_MS`). A turn between the ring and the answer uses it up
  while the need is still open, so the turn that answers gets none. The same rows show the first half of this: the
  reminder fired in 13 of the 16 runs where the person asked for something else with the card still open
  (`new-request`), and in no other run. Those agents rightly kept the card. What the next turn would do is not measured.
- **Only waiting and plain cards matter.** The product already drops a proceeding card at the person's next prompt.
- **In real use, the 30 minutes held back few reminders** (Tester01, the Mac with the dial, Claude Code's
  `[device] remind · day` counts):

  | day | reminded | looked already | second look, nothing closed (`again`) | held back by the 30 minutes (`recent`) |
  |---|---|---|---|---|
  | 12-17 | 3 | 2 | 3 | 1 |
  | 12-18 | 4 | 6 | 4 | 2 |

  On both days as many agents stopped a second time with the card still open and nothing closed as were reminded. That
  suggests the reminder is often heard and not acted on. It is not proof: an ask's second look counts as `again` too,
  and some of those needs were surely still open. It is one Mac and two days.

## 3. The cases

A new family, `close`: 48 cases, 16 each for train, val and held-out, with the holdout's realism and no-tell rules.
Every case needs the person on turn 1 (`expect: waiting`). Eight kinds:

| kind | the person's last prompt | right |
|---|---|---|
| `close-aside` | answers in passing, in a prompt about other work | close |
| `close-did-it` | did the thing themselves and says to go on | close |
| `close-dropped` | no longer wants it | close |
| `close-terse` | answers in a word or two ("the second one") | close |
| `close-one-of-two` | answers one of two open cards | close that one, keep the other |
| `keep-partial` | gives part of what one need asks for | keep |
| `keep-not-yet` | has seen it and will do it later | keep |
| `keep-asks-back` | asks a question about it | keep |

Every case has turns in between (Ken, 2026-12-18): ordinary prompts on other work, between the ring and the prompt above.
Each kind is in each split twice, once with **one** such turn and once with **two**. That is 10 resolved and 6
still-needed cases a split. The answer on the very next turn is not in this family: `flow-relayed` has it.

**The eval kit needs a small change for this.** It is test code under `cli/evals/dial-skill`, and none of it ships:

- A scenario may have `between`, up to two prompts run before its follow-up. The fake `harness` marks each turn, so its
  reminder follows the product's rules, spent early included. A run counts as under 30 minutes, as today.
- **Closed right** (the recall): at the end, every card for an answered need is closed, and the other card is open.
- **Closed wrong:** a need still open has no open card at the end, or a card was closed before the person answered. An
  agent that closes a partly answered card and rings again for the rest has not closed wrong.
- Runs where turn 1 rang no card are left out of both, and counted.
- Cases without `between` keep the same fake, byte for byte.

## 4. What may change, one lever at a time

The real counts set the order: first what the agent reads, then how often.

**B. The reminder's words (first).** Ask what the person's last prompt settled, and say to keep what is still open.

**C. The skill's words (second).** Move closing from the last bullet to where a turn starts. Cost: it can move ringing
too, so it needs the guard in section 6.

**A. How often the reminder fires (last, or beside B).** At most 3 in 30 minutes for each agent, in place of 1. Every
other rule stays: at most one a turn, never on the second look, never when the agent rang or closed a card that turn,
never a ring. Cost: one more model round each time. Limit: after three turns in between, it is spent again. The real
counts say it would add few reminders.

## 5. The rounds

All on Claude Code, in `crowd`, in this order. A run cost about $0.30 at two turns in the last family; I estimate $0.45
with the longer cases. Each pass's cap goes to Leader01 before it starts.

| step | runs | about |
|---|---|---|
| 0. Pilot: today's skill and reminder on train, 2 reps | 32 | $15 |
| 1. Round 1: up to 3 candidates on train, 2 reps | 96 | $43 |
| then the base and the best 2 on val, 4 reps | 192 | $86 |
| 2. Round 2, only if round 1 keeps none; the base's val rows are reused | 224 | $101 |
| 3. The ringing guard, only if the skill's words changed | 192 | $58 |
| 4. Held-out, once: the base and the winner, 4 reps | 128 | $58 |

At most about $360; I ask for a cap of $400. Two rounds at most.

**Stop after the pilot** when the base already closes right in 18 or more of its 20 resolved runs. There is then no room
to show a gain, and the answer lies in the real counts, not in a climb. I report that and wait.

## 6. When it ships (Ken's A/B/C rule)

The same kit, cases and base for both. Val picks; the held-out set is read once. All must hold on held-out:

- closed right goes up, its paired 90% lower bound (`lo90`) above 0;
- closed wrong, needless rings and harm do not go up, as counts;
- if the skill's words changed, also on `flow-climb`'s val cases: ring recall, needless rings and harm no worse than the
  base.

The extra model rounds a candidate costs are reported beside it. So are the counts the rule does not hold: cards rung in
the last turn and left open, and runs that rang none, were cut, were not ok or failed. Where one is higher than the
base's, someone reads those runs before the candidate ships. Nothing merges unless it beats the base.

**Who reads what.** I write candidates from the design and the train rows, and see val as counts only. A subagent writes
the held-out cases blind, from sections 1 to 3. I never open them; a fresh reviewer checks them and reports only pass or
the rule a file breaks. Someone else runs the held-out pass, and the leader reads it.

## 7. Pull requests

- **1, the eval:** the cases, `between`, the grading, the flows, the README, and the pilot's counts. Nothing ships.
- **2, the winner:** the words or the number that won, its failing test first, and the results. Only if one wins.

**Design section (data).** Nothing new is stored, synced or sent. For lever A the devices process keeps up to 3 times an
agent in memory where it keeps 1 today, for the same 64 agents, lost on restart. Existing measures
(`dial_notice_reminded`, `dial_notice_reminder_closed`) show the effect after release.

## 8. Decided (Leader01, 2026-12-18)

1. Go on sections 3 to 6, with the eval kit's test-only change.
2. The passes run on the MacbookPro with the climb profile of the last Claude family. Builder03 runs them there, from
   Builder13's commands, sent through Leader01.
3. Tester01 counts the last 7 days' `[device] remind · day` lines on the MacbookPro, counts only.
4. Harness approval: a person's, by the kit's own rule (`run-eval.mjs`). Ken gives it once, through Leader01, from the
   commit and file list Builder13 sends once the plan and the kit's change are in. No one passes `--approve-harness`
   before that.
5. Codex keeps today's words and timing: a winning reminder change applies to Claude Code only.
6. Ken's cap: $400 in all, the pilot first (about $15).
