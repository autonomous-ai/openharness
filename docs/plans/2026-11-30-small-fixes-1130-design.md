# Small fixes 2026-11-30: a spoken answer is a dial answer

One pull request. Requested by harness-pm, 2026-11-30.

## Intent

`dial_wait_dial_*` should count the waits on the person that were answered on the dial. An answer spoken into the dial is
counted `dial_wait_elsewhere_*` instead: in `cli/src/cable/dialUsage.ts` a wait is marked as the dial's only by
`answeredOnDial` and `tapped`, and `voiceEnded` never touches the waits.

Production has no `dial_wait_used_day_dial_*` row in all its history, while 61 voice messages were delivered
2026-11-23..29. How many of those answered a wait is unknown, so this bug is not claimed to be the only cause of the zero.

## Reproduced

On main `aa9e2aea23`, with a throwaway probe on `createDialUsage` (4 red, 1 green control):

1. The voice is sent, its turn starts, then the agent closes its card: `elsewhere`.
2. The wait closes before its turn start is counted: `elsewhere`. `services/devices.ts` closes an outside agent's wait
   (in `observed.ingest`) and an other card's (in `notices.prompted`) before it calls `usage.turnStarted`.
3. The wait closes and the turn starts before the send returns (`codex queue`, the window): `elsewhere`.
4. The voice is queued into a working agent that holds a notice card, which its agent closes later: `elsewhere`.

By reading, same cause: a reviewed draft (spoken, reviewed, then sent by a press on the dial, `cableSession.ts`
`voiceDraft`) goes through `sendTurn` with nothing said to the counts.

A question answered by reviewed speech is counted right already (`answer.reviewed` → `answeredOnDial`), and stays.

## Goals

- A wait answered by words from the dial counts `dial_wait_dial_*`, once those words reached the agent, whichever comes
  first of the wait's end, its turn's start and the send's return. A reviewed draft follows the same rule.
- No other count changes: no voice count, no value count, no bucket edge. A draft stays `other`: no voice outcome, no
  redirect, no interrupt, no value count of its own.

## Non-goals

- The coverage gate for `lib/registry.ts` and `engines/transcriptBindings.ts`: stopped by harness-pm. Under every
  `test:core` spec and both files' own, `registry.ts` misses 214 of 2,211 branches on 185 lines (about 100 tests) and
  `transcriptBindings.ts` 25 of 201 (about 15). The gate is untouched.
- Codex in Zellij; a Claude pane closed before its first prompt; the voice failure counts.
- No new name, so no backend behavior changes. `backend/src/types/dialUsage.ts`, the contract's byte-identical copy, takes
  the new `DialVoiceEnd` line and field; no backend release is needed.

## Approaches

- **A. Mark at the send's return.** Smallest, but words that reached nothing (`no_turn`) would count as an answer, and a
  wait that closed before the send returned is still missed.
- **B. Mark once the words reached the agent, holding an answered wait up to 10 s.** Chosen (harness-pm). Almost all in
  `dialUsage.ts`. Its cost: an `elsewhere` count is written up to 10 s late, and a crash in those 10 s loses it.
- **C. Tell the counts as each send begins, and hold only while one runs.** A new signal through session, host and
  devices, and the window's route does not know its agent as its send begins.

## The rule

1. **Words** are a sent voice or a sent draft, with the agent, `since`, when the send began, and `spoken`, when the person
   finished speaking: as `voice.end` reached the daemon, before the transcription. A draft's `spoken` is its `since`, the
   press of Send.
2. **Reached** is what the voice counts already say: `delivered` (the agent's turn began within 10 s, or had begun while
   the send ran) or `queued` (an agent at work or waiting on the person, with no turn within 10 s). A failed, held,
   cancelled or `no_turn` voice reached nothing.
3. Delivered words mark that agent's waits opened at or before `spoken`, and not ended before `since`, as the dial's.
4. Queued words mark only that agent's notice waits, by the same times: words held behind a turn, or steered into it, do
   not answer the permission prompt or the question the agent waits on. A wait is a notice's when its key is in the
   `notices` map (`noticeShown` comes before `waitOpened`).
5. A wait that ends `answered`, not yet the dial's, is held 10 s (`DELIVERED_MS`), then counted `elsewhere`. Words that
   reach the agent meanwhile under rule 3 or 4 count it `dial` at once. Its bucket is the time to its end, and the value
   counts are added at its end, as before. A wait already the dial's, or `gone`, is counted at once.
6. At most 64 (`WAITS_MAX`) are held; past it the oldest counts `elsewhere` at once. `stop()` counts every one held
   `elsewhere`. A detach leaves the held ones: their end was seen while the dial was on.
7. Waits of another agent, and waits opened after `spoken`, are never marked by those words, sent direct or by the window:
   the person never heard of a wait opened while the words were transcribed (harness-pm, 2026-11-30).
8. The gateway reported no `dial_wait_dial_*` of a day with no dial use, so a spoken answer counted past UTC midnight, or
   after an unplug before the send returned, would have left the report, where today it is an `elsewhere`. A day with an
   answer on the dial is a used day for its waits, with no other use count (found in review, 2026-11-30).

A draft is told by the session as its send succeeds: one more `DialVoiceEnd`, `{ outcome: 'draft_sent', agentId, since }`,
through the same `voiceEnded`. A `sent` end gains `spoken`, always given. `cableHost.ts` and `devices.ts` pass both on
unchanged. A draft's words wait for the turn beside the voices', without any of the voices' counts; a turn its words start
keeps today's rule for `prompted` (the person's hook only).

## Design (docs/feature-design-rules.md)

No stored data, name, size or reader changes: the same fixed names, written up to 10 s later. The held waits live in
memory, at most 64, each with one timer; agent ids stay in memory, never in a name or a log line. A wait that ends just
before UTC midnight may count on the next day. Older CLIs keep counting spoken answers `elsewhere`, so **numbers from
this version on cannot be compared with earlier days**: the docs and the pull request say so. Platforms: macOS, Windows,
Linux, the same code.

## Tests (red first)

In `cable/dialUsage.spec.ts`, each red today:
- the four cases above;
- a draft whose turn starts after its send returned, and one whose turn started before it; neither adds a `dial_voice_*`
  count but what `other` adds, or a value count;
- a queued draft marks a notice's wait only;
- a voice spoken 2,000 ms before its send began: a wait opened 1 ms after `spoken` is `elsewhere`, delivered or (a notice)
  queued, ended before or after its words reached the agent; opened at `spoken`, `dial` (a control).

Controls, green before and after: a `no_turn` voice (and draft), a voice to another agent, a wait opened after the send
began, a wait that ended before it began, a queued voice with a prompt's wait, a failed, held or cancelled voice: all
`elsewhere`. The hold: nothing at 9,999 ms, `elsewhere` at 10,000; the 65th held counts the oldest; `stop()` counts them.

In `cable/cableSession.spec.ts`: a draft's send that succeeds says `draft_sent` with the time its send began; a refused,
thrown or discarded one says nothing. In `cable/cableVoice.spec.ts`: a voice whose transcription takes 2,000 ms says
`spoken` at `voice.end` and `since` as its send began, direct and by the window.

In `gateway/dialUsage.spec.ts`, invariants: every kind of day closes in one group only, and reports the waits it held.

In `services/devices.spec.ts`, red today, through the real order of events: an outside agent's wait closed by the turn
its voice started, an other notice card's, a waiting card's closed by its agent's `--done`, and a Harness agent's
question ended by that turn, all `dial_wait_dial_*`; an outside agent's wait opened between `spoken` and `since` and
closed by the turn its voice started, `elsewhere`.

## Docs in the same pull request

`docs/product-measurement.md` (the wait row says what "on the dial" is, the 10 s and that numbers from this version on do
not compare with earlier ones) and one decision in `docs/plans/2026-11-23-dial-usage-counts-design.md`.

## Left to the builder

How the held waits and the drafts are kept, within the limits above.
