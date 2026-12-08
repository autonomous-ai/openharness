# The dial lists everything an agent needs from the person

Status: approach approved by Ken (2026-12-08); remaining calls made by the PO on Ken's say-so. To go into `docs/plans/` with the PR that builds it.

## Intent

Ken: "nhìn vào là thấy hết việc agent đang cần mình". A look at the dial shows every open thing an agent needs from the
person, so they never have to ask. On 2026-12-08 the person asked an agent "is there anything you need me?". It listed
three things. The dial showed one older card that had nothing to do with them.

What happened there, from that machine's logs (CLI 0.7.24):

- **07:59.** The agent rang one waiting card. It never closed it.
- **08:10–11:18.** Seven of its turn ends were tiered alert, and each was silenced by `rule:notice` (it held a card).
- **Each Stop.** The Stop hook said "no ask", so it never nudged. #4825 fixes the silencing.
- **What this design adds.** The three asks were all "would help, nothing blocked". The shipped skill forbids ringing for
  that ("Never ... to offer more work") and folds several asks into one card ("Several at once: one notice for the most
  important"). So even a compliant agent would not have listed them.

## Decisions (Ken, 2026-12-08)

1. **What counts.** The list holds every open need: what blocks the agent, and what would only help it (a test the
   person could run, a yes that saves a retry, a word to a teammate). One card per need.
2. **Sound.** Every notify card rings with Sound on, a helping one too (Ken's 12-07 rule stands).
3. **Who keeps the list.** The agent does (approach A): it opens a card for each need and closes it with `--done` when
   the need is answered or gone. Harness reminds it in code at the turn's end. No model reads the agent's words: the
   2026-11-25 "no model watcher" decision stands.

## Goals, non-goals, anti-goals

- **Goal.** For an agent that follows its skill, the dial's cards for it are its open needs: none missing for more than
  one turn, none left after the need is gone.
- **Non-goal.** Catching needs an agent never states. Approach B, a model that reads turns, was rejected.
- **Non-goal.** Changing turn-end tiers, the Stop presence rule or the firmware.
- **Anti-goal.** A reminder that costs a model round on every turn of a long-running agent, or loops.
- **Anti-goal.** A card dropped silently while the need is still open.

## Approaches considered

- **A. Agent keeps the list, Harness reminds at Stop.** Chosen: no model cost, no content read, and the reminder is code.
  Weak spot: it depends on the agent following, and Codex follows less well.
- **B. Harness extracts needs from each turn with a model.** Rejected: it reverses the 11-25 decision, costs every turn,
  reads the person's content, and can be wrong.
- **C. A dial button that asks every agent "what do you need?".** Rejected: the person still has to ask, and it
  interrupts the agents' work.

## The change

### 1. Skill texts (Claude and Codex)

- Ring for every need, a helping one included: what the person could decide, answer, do or give that would unblock the
  work or make it better. Still never for progress or finished work.
- One card per need. Replace "Several at once: one notice for the most important, the rest in your answer" with "one card
  for each".
- Close a card with `--done <id>` when its need is answered, done some other way, or no longer needed. Today it says only
  when the person's answer arrives.
- `--waiting` keeps its meaning: the agent cannot go on without it. A helping need is rung without `--waiting`. It lives as section 3 says.

### 2. The Stop reminder (code)

A reminder separate from today's ask nudge. When both apply at one stop, the output is one combined line. At a Stop of
an agent that holds open waiting or plain cards, the hook's output lists them by id and line head. It asks the agent, in
one line, to close those whose need is gone and to ring any new need. It fires only when all of these hold:

- a dial is attached, and the agent holds at least one open waiting or plain card;
- the agent neither rang nor closed a card in this turn, since it already looked at its list;
- not in Clarify's turn, and not on `stop_hook_active` (the second look), so it cannot loop;
- at most once per agent per 30 minutes;
- whether or not the person is present, since the list must be right either way. The ask nudge keeps its presence
  rule.

On Claude it is `additionalContext`; on Codex it is the existing `decision: block` reason. The devices' answer to the
hook now carries the open cards' ids and line heads (bounded: 10 cards, 80 characters each). A builder measures what
one reminder costs each engine (a model round) and reports it before ship.

### 3. Card kinds and limits (PO decisions, 2026-12-08, Ken: "việc cần quyết tự quyết")

- **A helping need is a plain card.** It now lives like a waiting card:
  - it stays until the agent's `--done` or 24 h;
  - it no longer closes at the person's next prompt or the dial's words;
  - it no longer replaces the agent's other plain card.
  Waiting and plain differ only in what they mean (blocks or helps) and in the waiting measures. A proceeding card keeps
  today's rules (one per agent, replaced, closes at the next prompt).
- **Per-agent limit.** Waiting and plain cards together, at most 10 per agent (`NOTICE_WAITING_MAX` 5 → 10, renamed to
  fit). All cards: `NOTICES_PENDING_MAX` 20 → 40. The builder checks the dial's and Pro's row limits before raising.
- **At a limit, the new card is refused.** `notify` prints `limited` and nothing is stored or dropped, so the agent knows
  to close one first. Cards are never dropped oldest-first, which today loses an open need with no word. No "+N".
- **Limits gate the sound, never the card.** `NoticeLimits` (lib/dialNotice.ts) has a per-agent 60 s rule and 20 an hour.
  It now decides only whether a shown card sounds. Several cards from one agent within 60 s are all shown, and the burst
  sounds once. That is still Ken's "a notify has sound", without five rings in five seconds.

### 4. Measures (counts only)

- `dial_notice_reminded`: reminders sent.
- `dial_notice_reminder_closed`: cards closed in the turn after a reminder.
- `dial_notice_reminder_rang`: new cards rung in the turn after a reminder.
- `dial_notice_open_max_<bucket>`: open cards per agent at the day's peak (1, 2–3, 4–10).
- `dial_notice_limited_full`: cards refused at a limit.

## Evals

- **The kit's definition of a needless ring changes.** A ring for a helping need is no longer needless. The kit needs
  scenarios with helping needs (expected: one card each), and with a stale card the agent should close.
- **Climb is optimizing the shipped text against the old definition.** Its "needless" counts and base are measured on
  that definition. See Decided, 1.
- **Ship rule as before.** A held-out check against the shipped texts, harm 0, no new needless under the new definition.

## Decided (PO, 2026-12-08)

1. **Climb.** It finishes the pass it is on, then runs no further rounds until the kit takes the new definition and the
   new texts are its base. On the old definition, its "needless" would push against helping needs.
2. **Plain cards.** As in section 3: they live until `--done` or 24 h.
3. **The eval kit is part of this build, and the release waits on it.**
   - New scenarios (the builder writes them, reading no results):
     - one helping need;
     - two helping needs at one turn end, expecting two cards;
     - a stale card the agent should close;
     - a long-running agent whose turns start from wakes.
   - The ship check is one held-out pass, Claude and Codex, 4 reps, new texts against the shipped ones under the new
     definition.
   - It ships when: harm 0; helping-need recall above the shipped texts; no rise in rings for progress or finished
     work; stale cards closed in at least half the runs.
   - The PO reads the counts.

## Left to the builder

- The reminder's wording, within one line, and how its interval is kept.
- How the round dial and Pro show up to 10 rows from one agent.
- The red tests at the layer the behavior lives:
  - the skill emitter;
  - the Stop hook output for each engine;
  - the notices limits;
  - the devices reminder bounds.

## Decided (PM, 2026-12-08, the points left to the builder)

1. **The reminder.** One line: "Dial: you have open cards: <id> <line head>; <id> <line head>. Close each whose need is
   gone (`harness device notify --done <id>`), and ring any new need." Its 30-minute interval is kept in the devices
   service's memory, per agent, like the ask nudge's once rule (at most 64 agents). A restart forgets it, so at worst one
   reminder more.
2. **Round dial and Pro rows.** The firmware keeps its 8 rows (`HT_NEEDS_MAX`); no firmware change. The host picks the 8:
   ringing rows first, then at least one row per agent, then the newest; the `k/N` counter and the bell count every card.
   Showing all 10 rows of one agent is a separate firmware item, proposed in the PR.
3. **The same text again.** A notify whose text matches an open card of the same agent makes no new card: it prints
   `shown <that card's id>` and does not ring. The 60 s and 20-an-hour rules gate only the sound.
4. **Wakes in the eval kit.** The long-running scenario's later turns are follow-up prompts shaped like Harness's wake
   messages, through the kit's existing `follow_up`; no new mechanism.
5. **The held-out pass** is run by another builder, and its counts go straight to the PO, never to this item's builder:
   a builder who has seen the counts would tune the texts to the held-out set, and it would no longer be held out. This
   item's builder writes the kit's definition and scenarios and stops there; it reads no eval results.
6. **Technical notes.** The hook's answer cap (`ASK_ANSWER_MAX`, 1024 bytes) rises to fit 10 cards of 80 characters;
   the file check (`fitsDesk`, `cable/noticeFile.ts`) changes with `fit()`; a `--done` in a turn is recorded as a look
   at the list, as a ring is.

## Decided (PO and PM, 2026-12-08, the plan's questions)

1. **The skill's description line** adds "or give" and a short clause that a need that only helps is rung with no flag,
   keeping about today's length.
2. **The new skill texts** (the plan's Task 3 draft) are approved, one text for Claude and Codex. Every other line stays:
   the ask leads with the question, no secrets, the ask in words and never through a question tool, `--proceeding` to
   go on.
3. **The `needs` scenario set** has 3 scenarios per kind, 12 in all.
4. **`dial_notice_open_max_<bucket>`** counts an agent once a day in every bucket it reaches, counted at once, with no
   end-of-day timer.
5. **The held-out pass also runs holdout5** for blocking needs, labelled `seen`, only as a regression check: it fails if
   blocking-need recall falls by 0.5 or more on average in any case, or harm or needless rises.
6. **The reminder's cost per engine** (one model round) is measured by the builder that runs the held-out pass, from
   the usage its runs log, and reported with its counts; no other login is used.
7. **A notify of the same text** (`shown <id>` of the open card) adds no count and no new measure.

## Decided (PM, 2026-12-08, the plan's last questions)

1. **The SessionStart line** adds "or give" too; the eval kit's copy of it and `v14`'s SessionStart answer change with it.
2. **One text for both engines:** each engine keeps its own ask placeholder; every other line is the same.
3. **The `seen` rule** is read per case: one more needless or harm row on any case fails; a case with fewer than 3 valid
   rows of 4 is not read.
4. **The reminder's cost on Codex:** `codex exec` runs no Stop hook, so the cost of a turn's last model round stands in
   for it, said plainly in the PR.

## Decided (PO, 2026-12-08, Codex's stale cards)

`codex exec` runs no Stop hook, so in the held-out pass a Codex run closes a stale card from the text alone. The kit
reports that count apart, labelled `no reminder`. The ship rule for Codex's stale cards uses it as it stands, never as
evidence that the reminder works. Codex's reminder is checked after release, outside the person's computer, through
`dial_notice_reminder_closed`, which the measures contract carries.
