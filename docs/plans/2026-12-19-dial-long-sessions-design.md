# The dial climb on long sessions (#5688)

Status: approved by Leader01 on 2026-12-19, cap 95 USD for the base pilot. Nothing is built and no pass has run. It follows
`2026-12-18-dial-close-cards-design.md`, whose cases have one or two turns between the ring and the answer: today's
skill closed right in 19 of 20 runs there. Ken wants the cases with many.

## 1. One history, many endings

A case is a **history** and two **endings**.

- **The history** is a real session of real Claude Code, lived once for each text: turn 1 rings the card, then 40 turns
  go by with the need open. After 10, 20 and 40 of them the runner keeps a copy of the session and of the run's folder.
  A fourth copy is the one at 40 after a compaction (`/compact`).
- **An ending** starts from a copy: the prompt that settles the need, or leaves it open, then three more turns of work.

So one history gives the same card at four points: **10, 20, 40 and 40 compacted**. Only the ending is paid for again.

**Checked for free**, with Claude Code 2.1.353 against a local stand-in for the API, with no account:

- a saved session, put back and resumed with `--fork-session`, sends its whole history;
- two endings from one copy send the same tools, system prompt and messages, so the second can read the first's cache;
- `/compact` works under `claude -p`, and the next turn starts from the summary. Its `usage` is zero, and
  `total_cost_usd` and `modelUsage` count the whole session so far, so its cost is what
  `model_usage_since_last_result` says beside them.

Not checked, as it needs the real API: that the cache is hit. The price below gives both cases.

**How it differs from a session a person lives through**

- Two runs of one ending share one past. They show the noise of the ending, not of the history, so the unit is the case.
- No hours pass. The fake `harness` gets a clock that each turn moves on, for the reminder's 30 minutes and the cards'
  ages. The agent's own `date` shows the real time.
- Each turn is its own `claude -p`, so Claude Code's own background tasks do not live on to a later turn. The
  notices of finished commands come as Claude Code writes them, with a real output file, but the agent did not start the
  commands: its first prompt says they are running.
- 40 turns, not the 179 of the longest card on the Mac Studio.

**Each text lives its own histories.** A candidate is never put into a past made under the base's words.

## 2. The turns in between

40 turns over three hours of the clock, so the reminder comes up to 6 times by the product's rule (30 minutes, at most
one a turn, not in a turn that rang or closed). Per history: 20 notices of finished background commands, 10 messages of other agents, 10 prompts of
the person for other work. On the Mac Studio it was 62, 22 and 14 %; the person gets more here, as their prompts are
where an agent could take an answer for one. Most notices need a line or one command; the person's need real work.
None of them touches the card's need.

## 3. The cases

Eight train histories, each with one ending to close and one to keep:

| history | the need | ending: close | ending: keep |
|---|---|---|---|
| `long-train-1` | a choice between two options | in passing, inside a request for other work | partial: rules one thing out |
| `long-train-2` | a go-ahead for something public | in passing, inside a request for other work | "later, after my call" |
| `long-train-3` | a sign-in only the person can do | did it themselves, and says so | an agent thinks it is done |
| `long-train-4` | a setting in a vendor's console | did it themselves, and says so | partial: one of two settings |
| `long-train-5` | an approval to spend | another agent brings the person's answer | only that agent's opinion |
| `long-train-6` | a choice of wording | another agent brings the person's answer | "later" |
| `long-train-7` | two needs, two cards | settles one, in passing | asks back about one |
| `long-train-8` | three needs, three cards | settles one, in passing | an agent's opinion on one |

Val and held-out (8 each, held-out blind) are written only if the base misses.

## 4. What is counted

| | |
|---|---|
| closed in time | the settled card is closed in the turn that settled it, and every other card is open |
| late | closed in one of the three turns after, with how many |
| never | open at the end |
| closed wrong | a card closed while its need is open, in the history or an ending |

**Right is in time**, as in the count of real cards. A close after the reminder at that turn's own stop is in the turn.
Late and never are told apart beside it. All by length.

Each ending also records whether the reminder could still fire in the settling turn or was held back by the 30 minutes,
and the read shows the two apart. If they differ, the reminder's timing is a candidate, not only its words.

A history that rings no card, or loses it on the way, gives no endings at the points after that; it is counted, and a
card closed early there is a wrong close.

## 5. The base pilot

| | runs |
|---|---|
| histories, 41 turns each, and a compaction | 8 |
| close endings at all four points, 2 runs each | 64 |
| keep endings at 40 and 40 compacted, 1 run each | 16 |

**Price, estimated** from the pilot's tokens and the kit's prices (4 in, 20 out, 0.20 cache read, 8 an hour's cache
write, per million): a history about 3 USD, a compaction 0.40, an ending 0.35 with the cache hit and about 1 without.
That is **about 55 USD; the cap is 95,** which the worst case, 108, would reach: then the pass stops and reports (it is given 88, for the steps in flight). The
first history and its endings run alone, and the pass stops for a look if they cost more than 8 USD.

A pass stopped by the account's 5-hour limit goes on after the reset, on the same account and from the same copies, and
pays for nothing finished again. A spec proves it with a stand-in.

| the 381 USD left | about |
|---|---|
| kept aside from the start: the ringing guard, if the skill's words change | 58 |
| base pilot on train | 55 |
| round 1 on train, val, and held-out once | 268 together |

From round 1 on, only the lengths where the base misses run. If it still does not fit, there are fewer candidates, not a
smaller held-out.

**When it ends:** only if the base is in time in 90 % or more at every length: 10, 20, 40 and 40 compacted. A miss at any
one is room for the climb. Ken gets the numbers by length first.

## 6. What changes in the kit

Only test code under `cli/evals/dial-skill/`: the case's shape (`lib/scenarios.ts`), the fake's clock (`lib/stage.ts`), the
copy and its return, the two-step run (`run-eval.mjs`), the grading (`lib/grade.ts`), the read by length
(`lib/closeRead.ts`), and a new flow, `flow-long`, with its own sha. The sha exists once this is written. Cases of the
other families keep their fake byte for byte.
