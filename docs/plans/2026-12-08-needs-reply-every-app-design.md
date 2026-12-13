# Needs you: Reply | Clarify on the device for agents in every app (#4829)

Status: draft for the PM's approval (2026-12-08). Branch `fix/4829-needs-reply-every-app`, from `main` 9dcc3d278b.
Components: the daemon's devices process (`cli/src/cable/`, `cli/src/services/devices*.ts`) and one word of the core
(`cli/src/core/api.ts` `TURN_DELIVERERS`). No firmware change, no new visible copy.

Context: issue autonomous-ai/openharness#4829 and Diego's decision on it (2026-12-08);
[2026-11-30-notice-reply-design.md](2026-11-30-notice-reply-design.md), its "Routes" table and "A Harness pane".

## Why

Diego (2026-12-08): a Needs you card must be answerable with Reply (and Clarify for Claude Code) on the round dial and the
Pro, whatever app the agent runs in. Today two cards of the same PM agent show no buttons: "Answer in Harness" (an agent in
a Harness tab) and "Answer in Orca". Later the same day: "Codex works like Claude Code", Reply and Clarify alike.

## What we found ("Answer in Orca")

The buttons come from `cardAct` (`cable/needs.ts`), which asks `cableHost.takesVoice(rowEntries.get(agentId))`: the
agent's own entry on this computer's machine list, and its source's `takesCard`. A card shows no button when:

1. **Its session is gone.** The agent is no longer listed, or its session ended (`observed.ts` `live`). No entry: the row's
   place falls back to the host's name, and the firmware writes `Answer in Orca`. This is the card Diego saw: it came from
   the earlier PM session in Orca, which had been closed. While that session lived the card had buttons (Orca's adapter
   `pins`, so a Claude Code session whose hooks are heard is typed into). No code change broke it.
2. **A live session of another engine in a pane that types** (Codex with no Codex queue, Cursor's agent, Gemini, OpenCode,
   ...): `cardTyper` takes Claude Code alone, though Orca, the terminals and the editors type into the pane.
3. **A live Claude Code whose hooks were never heard and with no mod** (Harness's plugin off, or not restarted since).
4. **An agent in a Harness pane:** rule P6 (`card.host === 'harness'`), as the devices have no delivery door in the core.

## What the person sees

- **A card of a live agent in any app** (Orca; iTerm2, Terminal, Ghostty and the other terminals Harness types into;
  VS Code and Cursor; the Claude and ChatGPT apps; herdr and tmux; a Harness tab) shows Reply on the round dial and on the
  Pro, and Clarify beside it for Claude Code and Codex where its turn can be told. The words reach the agent; the
  card goes when they reached it (rule 4 of the 2026-11-30 design), and stays when they did not, with the route's sentence.
- **Another engine in a pane that types** (Cursor's agent, Gemini, OpenCode, ...): Reply types the words into its
  pane, as for Claude Code, when that engine's own hook has named its process (`caller`), so the pane is known to hold
  that conversation. An engine whose hook was never heard there gets no button: nothing tells which conversation the
  pane holds. Clarify stays Claude Code's and Codex's.
- **Codex works like Claude Code** (Diego, 2026-12-08; this replaces the PM's "its queue alone" of the same day). Reply
  sends the words by `codex queue`, which names the thread, when there is one, as today. With no queue they are typed
  into its pane under Claude Code's guards: a pane that types, an adapter that `pins`, and a hook that named the
  session's `caller`. Never for a session a Codex daemon serves: the daemon runs its hooks with the first TUI's
  environment, and its place is a Codex TUI found by its folder, whose pane may hold another thread. After a queue that was tried and failed, refused or timed out they are never typed: the
  queue's own sentence answers ("Codex could not take it. Try again." / "Update ChatGPT, then try again.", "… did not
  answer.", "… has not taken your last words yet."), and the card stays. Clarify as Claude Code's: outside Harness only
  where its hooks and Harness's plugin (its Stop report) were heard, its turn held quiet as Claude Code's is.
  **Risk:** Codex says nothing of `/new` until the new thread's first turn (its SessionStart), so words typed into its
  pane, or delivered in a Harness tab, after the person started a new thread there reach that new thread.
- **Claude Code with no route** that `voiceRefusal` names (Harness's plugin off, or Claude Code not restarted): Reply
  shows, and pressing it answers with that existing sentence ("For voice, run: harness device claude enable" /
  "Restart Claude Code for voice."), the card kept. This is how the agent's own face already refuses voice.
- **Claude Code in a pane that types, whose card's words no route reaches** (Diego via the PM, 2026-12-08): one only the
  scan found with no hook and no mod (Ghostty through Harness Device, an Orca terminal, a VS Code or Cursor terminal), or a
  pane whose adapter does not hold the words to its session, answers as in Terminal or iTerm2: Reply shows, its press waits
  up to 5 s for the mod (and goes to it if it polls), else says the same sentence, the card kept. The words are never typed
  into that pane without the hook's caller. Plain voice to the agent's face is typed into the pane as before.
- **A card whose session is gone** (no longer listed, or ended) leaves Needs you: it is no longer offered as answerable.
  The notice stays in Notices. A card whose agent is listed again (the session back) returns to Needs you as it was.
- **Still no button**, as today, each listed in the PR for Diego: herdr's and cmux's own rows, an engine other than
  Claude Code whose hook was never heard, a Codex session its daemon serves with no queue, an app that only holds words
  (`held`), a question with choices (rule 9). They keep `Answer in <app>`.
  A Codex session on an Orca account's Codex home has its queue where no pane types it (an Orca chat, a session its Codex
  daemon serves): Orca's own CLI names that home, now trusted for `codex queue` (Diego, 2026-12-08; replaces "Orca's Codex
  homes stay out" of the 2026-11-25 design). In an Orca terminal that types it, Orca types the words, a card's and plain
  voice alike, as before (the PM's decision A, 2026-12-08: tier A's O10). A home not Orca's is still queued under first.
- **A Harness tab's card**: Reply, Clarify (Claude Code and Codex; its turn is not held quiet there, for either) and
  plain voice to that agent's face go through the core's
  `turns.deliver`. Delivered or started: reached, the card goes (rules 4 and 6 now hold in a Harness pane). A working
  Claude Code or Codex takes the words as its running turn's follow-up (`typed_mid_turn`, #4836 and #4850): reached too.
  Still queued after 20 s, held by the person's draft in the pane's box (#4843) or behind the turn of an engine typed
  into between turns only: taken back with `cancelDelivery`, and the dial says the existing "… is busy. Say it when it
  is done.". Superseded by #5173: nothing is taken back and nothing says busy; one still only queued 3 s after the core
  said so is answered queued (ok, the card goes) and the core types it once.
  Already being taken: waited for, at most 65 s in all. Rejected: "Not sent. Try again."; no answer: "… did not answer.",
  the card stays. The `once` rule (C7: only `--done` closed a pane's waiting card) goes, since a pane's card now closes
  as any other.

No new visible copy: every sentence above is one the devices already send. A sentence still needed for an app with no
route goes to the PM as a draft first (Diego approves copy).

## Design

- **Core (one word, plus the process wiring).** `TURN_DELIVERERS` gains the devices' service name. The devices process
  (`services/devicesProcess.ts`) drops `DELIVERIES_OFF` and wires `turns.deliver`, `cancelDelivery` and `onDelivery` the
  way the other deliverers' processes do. Nothing else in the core changes. Ken asked to see this part: the PR link goes
  to the PM for him; the merge does not wait (Diego).
- **`cardAct`** loses P6. `takesVoice` for an agent the Harness source holds asks whether the core can deliver to it
  (a Harness agent with a pane) instead of returning false.
- **Words to a Harness agent with an open card** go by `deliver` (a new delivery id per press), with the 20 s / 65 s
  rule above, the result mapped onto the reply's existing outcomes (reached, busy, refused, unknown). Every other dial
  voice keeps `turns.send`. Superseded by #5173: the 3 s / 65 s rule, and queued in place of busy.
- **`observed.ts` `cardTyper`** takes any engine whose hook named its `caller`, not Claude Code alone, Codex too, but
  never a session its Codex daemon serves (`servedBy`). A Codex card's words go by its queue when there is one, and a
  queue that was tried is their only way: one that timed out may have queued them, and typed too they would run twice.
- **Clarify for Codex.** `clarifies` (`noticeRules.ts`) names the engines whose card may have Clarify, Claude Code and
  Codex, for `cardAct`, the desk's press and a Harness pane. Outside Harness `tellsTurn` takes Codex as Claude Code:
  a hook heard and Harness's plugin heard, which for Codex is its Stop report (no mod). Its hooks tell a start
  (UserPromptSubmit, which runs for a queued message too), a stop (Stop, which the plugin reports) and an abort
  (Interrupt); its record is its rollout's tail. The queue route carries Clarify's mark as the mod's and a pane's do,
  recorded before `codex queue` (an idle Codex may start the turn before it exits) and dropped if the queue then fails.
  Known limits, each as loud as before or as Claude Code's: an errored Codex turn sends no Stop, so its quiet turn ends
  when its record reads idle (at most 10 minutes); a message another client queues within 15 s of Clarify's, with
  nothing heard between, is taken for its start, as a prompt the person types is for Claude Code (O27). The day counts
  name `clarified` for Claude Code outside a pane alone (`DIAL_WAITING_CLARIFIED`): a Codex card Clarify ends is
  counted `none` or `maybe`, and a pane's `unknown`, until a new name is agreed for the report.
- **Claude Code with `voiceRefusal`**: `takesCard` says yes for the button; the reply's route answers with that sentence
  and keeps the card (no typing, no core call). `takesCard` says yes for every live Claude Code: where a pane types but
  no route reaches (`reaches`), `voiceRefusal` still says nothing, as plain voice is typed there, and the card's send
  (`observed.ts` `deliver`) waits for the mod as `routeSoon` does, then answers with the same sentence.
- **A gone session**: the Needs you rows leave out a card whose agent has no entry on the machine list or whose session
  ended; the notice itself is untouched, so Notices still shows it and the card comes back if the agent is listed again.
  Its row is left out, not closed: no ring, no `notice.close`.

Nothing new is stored, synced or exposed: the cards, notices and routes are the ones that exist; the core's delivery
door is the one Agent Messages and the agent browser already use, now open to the devices process.

## Testing

- Unit, red then green: `cardAct` and `takesVoice` for a Harness agent; `cardTyper` for Cursor/Gemini and Codex with and
  without a hook's caller, never for a Codex its daemon serves, and a Codex queue tried as its only way; Clarify for
  Codex by its queue and typed, with and without its plugin heard, and in a Harness pane; the voiceRefusal reply; a gone session's card left out of the rows and back when listed; the
  Harness delivery path (delivered, started, queued 20 s → cancel → busy, taking → wait ≤ 65 s, rejected, unknown) with
  a fake core.
- Pinning tests that a live hooked Claude Code card has Reply for each typing adapter (Orca, tabs, kitty, WezTerm,
  Zellij, Rex, VS Code, Cursor, cmux, herdr), the Claude and ChatGPT apps, and Codex's queue.
- Local gates: `npm run test:core` (the core changes) and `npm run test:harnessd`, via `scripts/local-checks.py`,
  receipts in the PR body.
- End to end on this Mac with an isolated dev daemon (own data, auth and ports; never production, never Diego's apps,
  terminals or sessions): fake or temporary agents in each app the Mac has, a card rung, Reply sent through the
  devices' dial protocol, and the words seen at the agent. What only Diego can check (his dial, his own apps) goes to the
  PM as a check for him.
- Tier A full when the PM grants the Mac; it must not drop below its baseline.
