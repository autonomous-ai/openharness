# Needs you: Reply | Clarify on the device for agents in every app (#4829)

Status: draft for the PM's approval (2026-12-08). Branch `fix/4829-needs-reply-every-app`, from `main` 9dcc3d278b.
Components: the daemon's devices process (`cli/src/cable/`, `cli/src/services/devices*.ts`) and one word of the core
(`cli/src/core/api.ts` `TURN_DELIVERERS`). No firmware change, no new visible copy.

Context: issue autonomous-ai/openharness#4829 and Diego's decision on it (2026-12-08);
[2026-11-30-notice-reply-design.md](2026-11-30-notice-reply-design.md), its "Routes" table and "A Harness pane".

## Why

Diego (2026-12-08): a Needs you card must be answerable with Reply (and Clarify for Claude Code) on the round dial and the
Pro, whatever app the agent runs in. Today two cards of the same PM agent show no buttons: "Answer in Harness" (an agent in
a Harness tab) and "Answer in Orca".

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
  Pro, and Clarify beside it for Claude Code where its turn can be told (as today). The words reach the agent; the
  card goes when they reached it (rule 4 of the 2026-11-30 design), and stays when they did not, with the route's sentence.
- **Another engine in a pane that types** (Cursor's agent, Gemini, OpenCode, ...): Reply types the words into its
  pane, as for Claude Code, when that engine's own hook has named its process (`caller`), so the pane is known to hold
  that conversation. An engine whose hook was never heard there gets no button: nothing tells which conversation the
  pane holds. Clarify stays Claude Code's alone.
- **Codex: its queue alone** (PM, 2026-12-08). Reply sends the words by `codex queue`, which names the thread, as today.
  They are never typed into its pane, with no queue or after a queue that failed: Codex says nothing of `/new` until the
  new thread's first turn, so the pane may hold another conversation by then.
- **Claude Code with no route** that `voiceRefusal` names (Harness's plugin off, or Claude Code not restarted): Reply
  shows, and pressing it answers with that existing sentence ("For voice, run: harness device claude enable" /
  "Restart Claude Code for voice."), the card kept. This is how the agent's own face already refuses voice.
- **A card whose session is gone** (no longer listed, or ended) leaves Needs you: it is no longer offered as answerable.
  The notice stays in Notices. A card whose agent is listed again (the session back) returns to Needs you as it was.
- **Still no button**, as today, each listed in the PR for Diego: herdr's and cmux's own rows, a Claude Code that only the
  scan found with no hook and no mod, an engine whose hook was never heard, a Codex with no queue (typed into its pane,
  the words could reach the wrong conversation), an app that only holds words (`held`), a question with choices
  (rule 9). They keep `Answer in <app>`.
- **A Harness tab's card**: Reply, Clarify (Claude Code) and plain voice to that agent's face go through the core's
  `turns.deliver`. Delivered or started: reached, the card goes (rules 4 and 6 now hold in a Harness pane). Still queued
  after 20 s: taken back with `cancelDelivery`, and the dial says the existing "… is busy. Say it when it is done.".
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
  voice keeps `turns.send`.
- **`observed.ts` `cardTyper`** takes any engine whose hook named its `caller`, not Claude Code alone, but Codex, whose
  card goes by its queue alone (no queue: no `takesCard`; a failed queue: refused, never typed); `takesClarify` is
  unchanged (Claude Code alone).
- **Claude Code with `voiceRefusal`**: `takesCard` says yes for the button; the reply's route answers with that sentence
  and keeps the card (no typing, no core call).
- **A gone session**: the Needs you rows leave out a card whose agent has no entry on the machine list or whose session
  ended; the notice itself is untouched, so Notices still shows it and the card comes back if the agent is listed again.
  Its row is left out, not closed: no ring, no `notice.close`.

Nothing new is stored, synced or exposed: the cards, notices and routes are the ones that exist; the core's delivery
door is the one Agent Messages and the agent browser already use, now open to the devices process.

## Testing

- Unit, red then green: `cardAct` and `takesVoice` for a Harness agent; `cardTyper` for Cursor/Gemini with and
  without a hook's caller, and never for Codex; the voiceRefusal reply; a gone session's card left out of the rows and back when listed; the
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
