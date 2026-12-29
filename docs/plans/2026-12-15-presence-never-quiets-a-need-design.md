# Presence never quiets a need (#5489)

Status: decided (Ken, 2026-12-15; PM approval on #5489; leader's answers on the issue). Base `e0a1b36c84`.

## Intent

Whether the person is with an agent has no bearing on what needs them: a need always notifies (Ken, 2026-12-15).

The field report (PO-866c): an agent in a Harness pane got a Harness Agent Message carrying a need only the person could
meet. It did not ring, and the Stop nudge did not push it to ring. Its turn had begun a moment earlier, and its tile
was on the window in front, so the devices read the person as with it (`harnessPresent`). The turn that a message
starts reads as the person's.

Trade-off Ken accepted: while the person chats with an agent and it asks back, the dial rings.

## Goals

1. Nothing that needs the person reads presence:
   - a notice (`--waiting`, `--proceeding`, plain);
   - a row of the dial's needs list;
   - the Stop hook's nudge.
2. The one kept use of presence: an outside agent's ordinary turn end, with no need in it, ends `silent` under
   `rule:present`, in All and in Needs you, as today (`services/devices.ts:2137`, `outsidePresent`).
3. The counts that only meant something with presence are retired on both sides. The backend still accepts them, so an
   older CLI's report is never refused whole.
4. The design doc of record (`docs/plans/2026-11-26-needs-you-right-design.md`) says the new rule.

## Non-goals and anti-goals

- **No change in the core** (`cli/src/core/`).
- **No skill-text change, no eval family, no climb.** PO's A and B come later, after #5468.
- **No firmware change.**
  - Found, not done: the Harness Pro, `harness-pro` 0.1.38 as the OTA manifest serves it, still has `looking`
    (`devices/harness-pro/firmware/main/app/pod_glue.c:1188`). While the awake glass shows that agent, a `turn.error`
    and a question without `needs` make no sound. It is on main too. The Pro is not ours to change.
  - The round dial served now, `commander` 0.1.16, includes #4654 ("every alert rings, even for the agent on the
    face", `3fbc722727`; first tag `v0.1.16_device`), so that design doc's Open point 3 is done in the released firmware.
- **D ships nothing.** See D below.
- **Anti-goal:** a need that rings less than today in any case.

## What the code does today, and what changes

### Already done by #4791 (2026-12-07)

Ken's scope names "the quiet-card path for presence (`Notices.notify`'s `present` dependency, the presence flag on
cards)". #4791 already removed both: `cli/src/cable/notices.ts` reads no presence, and a card is shown and rung
whoever is with its agent. Nothing is left of that path to remove. A test that a present agent's card rings stays, as
the guard (`services/devices.spec.ts` "a card shown with the person there …").

### Change 1: the Stop nudge reads no presence

- `askedYes` (`services/devices.ts:2657`) drops `presentAtStop(agentId) ? 'present'`. The reasons left, in order:
  `no_dial`, `rang`, `clarify`, `cooldown`.
- `'present'` leaves `DIAL_NO_NUDGE_REASONS` and the `nudge` tally's words. The tally keeps one line an ask, by the
  first reason that held.

### Change 2: the needs list's rows read no presence

- `NeedRow.takes` for a `wait` row (an outside agent's prompt waiting on the person) and a `pane` row (a question in a
  Harness pane) is `true`, as a card's already is (D1). Today it is `!present(agentId)` (`cable/needs.ts:262`).
- The `present` dependency of `Needs` (`NeedsDeps.present`) goes, and so do its wiring in `devices.ts:2432` and its
  comment in `NeedRow.takes`.
- A quota row (an agent stopped on its usage quota, #5343) is made by the same `prompt()` (`needs.ts:252-254`) and
  reads presence the same way today. It is a need too, so it takes the screen whoever is with its agent. This is the
  builder's call from the leader's "no need reads presence anywhere". Its button stays as it is (`act` follows Reply's
  route).
- What the person sees: the dial's face moves to that row while the person is with that agent, as it already does for a
  card. Ken accepted this (leader, 2026-12-15).

### Change 3: what no longer has a reader goes

These have no reader once Changes 1 and 2 land (each checked by `grep`):
- `presentIn`;
- `harnessPresent`;
- `presentAtStop`;
- `lastBegan` and `noteEnded`, with their deletes at `agent_deleted` and at a turn's first card.

Kept, for `rule:present` alone: `PRESENT_MS`, `recent`, `outsidePresent`, `prompted` (and `PROMPTED_MAX`).

Their comments say so: presence is the outside agents' ordinary turn end alone. `began` stays: the turn's duration at
its done reads it (`devices.ts:2100`).

### Change 4: measures

Moved to `DIAL_RETIRED_METRICS` in `cli/src/lib/dialUsageContract.ts`, and in its byte-identical backend copy
`backend/src/types/dialUsage.ts`:
- `dial_notice_present` and `dial_notice_present_roused`. No CLI has sent them since #4791.
- `dial_stop_claude_no_nudge_present` and `dial_stop_codex_no_nudge_present`. They come from `DIAL_NO_NUDGE_REASONS`
  today, so they need explicit names in the retired list.

`dial_notice_present_answered_10m` is already retired there, and stays.

Effects:
- `REPORT_NAMES` (`backend/src/routes/productUsage.ts`) already takes the retired list, so an older CLI's report
  naming any of these is accepted whole.
- The daily review (`backend/src/analytics/dailyDialReview.ts`) loses its two "Quiet…" lines and the `present` no-nudge
  label.
- `docs/product-measurement.md` says these names end with the CLI that brings this change. Older CLIs still send them,
  and their rows stay until their TTL; no review reads them.
- Release order: the backend's copy and the CLI's ship in the same PR. The retired names are accepted before and after,
  so no order is needed.

### C: an Agent Messages delivery counts as relayed, with no new code

The decision said: count a Harness Agent Messages delivery, and any other agent-to-agent prompt Harness types, as
relayed in the hook's `relayedPrompt` (`cli/hook/notify.mjs:857`). The code shows that match would never fire:

- **Who receives a message.** Only an agent in the core's own panes receives Agent Messages:
  - `mailbox.agent` looks in `core.agents.live()` (`cli/src/messages/service.ts:495-499`);
  - the core types the message into that pane, or the pane's hook hands it over as tool context.
- **What its hook posts.** A hook posts the devices' `turn-start`, and with it `relayed`, only from a session outside
  a Harness pane (`cli/hook/notify.mjs:2697`, `paneless`; posted at `notify.mjs:2714-2718`). A Harness pane's hook
  takes the core's route.
- **Who started a Harness agent's turn.** Only the core knows (`services/devices.ts:4123`). Telling the devices would be
  a core change, which this item rules out.

So the leader decided (2026-12-15) that C gets no hook code. A guard for a path that does not exist is code with no task.

The field report is fixed by Changes 1 and 2: nothing reads presence for a Harness agent anymore. The only presence
kept, `outsidePresent`, is an outside agent's, and outside agents receive no Agent Messages. The red tests below use a
Harness agent whose turn began a moment ago, with its tile on screen: the case a delivery makes.

Known limit, unchanged: a Harness agent's plain card still ends at any start of its turn, a delivery's included, as
only the core knows who started it (rule 5, `devices.ts:4123`).

## D: review only, with counts

The question: should the Stop nudge also look at a turn that a relayed message started, ended with a need in its text,
and rang nothing? No code. A proposal with counts goes in the PR, for PO-866c and Ken.

- **Source.** This Mac Studio's Claude Code transcripts from the last 7 days, under `~/.claude/projects/`. The team's
  builders and leaders run here, in Harness panes.
- **What is counted:**
  - Turns opened by an Agent Messages delivery. Its user message starts with the header `header()` writes, the roster
    note, `toldText` or Hachi's `wakeLine`.
  - Turns opened by the person, for comparison.
  - Of each: those that ended with `endsOnAsk` true on the turn's last assistant text (`deviceClaude/stop.ts:61`, the
    hook's own test); of those, how many ran `harness device notify` in the turn.
  - For the delivery-opened turns that asked and rang nothing: how many the nudge would now take up (no `present`), and
    how many the once rule (`cooldown`) or `rang` would still hold, as far as the transcript tells.
- **Rules.** Counts only: no text, names, ids or paths leave the script. The script lives in the session's scratchpad,
  not the repo.
- **Output.** A short table and a recommendation: yes, no, or measure first.

## Tests (red first)

Each case is with the person present by today's rule: a Harness agent whose turn began within `PRESENT_MS`, its tile
on the window in front. Where it applies, also an outside agent whose prompt by the person came within `PRESENT_MS`,
its app in front and shown on the dial.

1. **`services/devices.spec.ts`, the nudge (red).** A present agent's stop that asks, with no ring this turn and a dial
   attached, is answered yes and counted `dial_nudge_<engine>`, not `no_nudge_present`. Claude Code and Codex.
2. **`cable/needs.spec.ts` (red).** A `pane` row, a `wait` row and a quota row of a present agent take the screen (`take: true` in
   the frame), as a card does. The tests that expect `takes: false` while present change to say so.
3. **`services/devices.spec.ts`, end to end through the service (red).** A present Harness agent's pane question takes
   the dial's screen.
4. **Guards, green before and after:**
   - a present agent's card rings (exists);
   - an outside present agent's ordinary turn end stays `silent` under `rule:present` (exists, `devices.spec.ts` "is
     silent in All, logged rule:present");
   - a failed turn rings.
5. **Contract.** The retired names are in both copies' `DIAL_RETIRED_METRICS` and not in `DIAL_USAGE_METRICS`.
   `dialUsage.spec.ts` checks the CLI adds none of them. The backend's `productUsage.test.ts` accepts a report naming
   each. `dailyDialReview.test.ts` has no "Quiet" line and no `present` label.

## Docs in the same PR

**`docs/plans/2026-11-26-needs-you-right-design.md`:**
- Part 2 and 2b: a dated note at the head of each, saying presence quiets no need (Ken, 2026-12-15, #5489) and pointing
  here.
- "Where it applies": item 1 says no presence is read; item 2 is kept.
- Part 5's item 3: "the person is not present" goes.
- The "What the person sees" table, After column:
  - "The person chats with an agent, and it asks back within a minute": the dial rings when the agent rings (its
    notice), or when the Stop nudge makes it ring (dial skill on). With no notice, the turn end itself keeps its tier
    (`onScreen` for a Harness agent, `rule:present` for an outside one), since a turn end's tier has no notion of a
    question (`lib/notifyTier.ts`).
  - "An agent in Orca finishes an ordinary turn the person is watching (All)": its tile alone, kept.
- "The dial's own rule": the round dial's face rule is gone from `commander` 0.1.16, and the Pro's `looking` stays,
  as found.

**Elsewhere:**
- `docs/plans/2026-12-14-dial-quota-needs-you-design.md`: a dated note that a quota row takes the screen whoever is
  with its agent (#5489).
- `cli/AGENTS.md`, the devices row: presence is kept for an outside agent's ordinary turn end alone.
- `docs/product-measurement.md`: the no-nudge row loses `present`, and the retired names are named.

## Platforms

All three (macOS, Windows, Linux). The devices service and the needs list are the same code everywhere. No hook or
firmware change.

## Left to the builder

- The exact test names, and which existing presence tests change and which go.
- The D script.
