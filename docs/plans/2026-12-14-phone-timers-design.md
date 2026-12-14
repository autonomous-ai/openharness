# Phone timers follow the Desktop's push-first rules (#5312)

## Intent

#5298 (merged at `12fedb3c5b`, PR #5323) took the Desktop's short background timers down to named safety nets under
the pushes. The phone app (`mobile/`) keeps four of the same timers: from the census on #5311, an idle phone in front
of someone asks each machine for its whole agent list every 2 min, re-reads the desk every 15 s, reads the
product-usage settings every 60 s (in a pocket too on Android) and, with the Usage page open, reads `usage_read` every
60 s. Each request wakes a machine or the backend for nothing the pushes did not already say. The phone and the Desktop
share no Dart package, so each fix is a port of #5298's change and its tests.

## Goals

- Row 1 (`agents_list`): the list becomes a 5-min safety net, and a stale relay session is still noticed within 4 min.
- Row 2 (product usage): no timed settings read; reports go in 15-min batches; nothing runs in a pocket.
- Row 3 (`GET /api/desk`): a 15-min safety net under `desk_changed`.
- Row 6 (`usage_read`): read on demand only, with no timer.
- Numbers for an idle hour before and after, and a test per row that fails first.

## Non-goals

- The Desktop, the daemon and the backend do not change. No new request kind, push or daemon behaviour.
- Other phone timers (offline retries, the key watch, terminal heartbeats, the machine-list reads of #5313) stay.
- Real counts from a phone come after the release, as on #5298.

## Anti-goals

- A stale relay session noticed later than today's 4 min (the PM's term).
- A probe that adds work to the daemon core, or a probe sent to a machine that is pushing.
- A product report sent under settings that changed elsewhere (the settings are read before each batch, as on #5298).
- A timer running while the app is in a pocket.

## Constraints

- AGENTS.md: push not poll; every batch and fan-out bounded; tests fail first with a fake clock and no sleeps.
- `mobile/AGENTS.md` applies. Platforms: the phone app on iOS and Android.
- Shared Mac Studio: tests run with `HARNESS_TEST_WORKERS=4` and at most 4 Flutter workers.

## Approaches (row 1, the leader chose A)

- **A, a silence watch (chosen).** Beside the 5-min list, a cheap probe to a machine the phone has heard nothing from
  for a while (`WsConn.lastHeardFromMachineAt`, set by every sealed frame from it, pushes and answers included). Two
  probe timeouts in a row call `_recoverStaleSession`, as two list timeouts do today, within 4 min. A machine that
  pushed anything gets no probe. Its timing is in Design, row 1.
- **B, a 2-min `agents_list` kept for the stale check.** Rejected: an idle phone keeps the costly read row 1 removes
  (the machine reads every agent's git state and history to answer).
- **C, one timeout of the 5-min list redials.** Rejected: up to 5 min, past the PM's term.

The leader's terms on A: the probe adds no core work; tests show a redial within 4 min of a session going stale and no
probe to a machine that pushes.

## Design

### Row 1: `agents_list` and the silence watch (`mobile/lib/state/app_state.dart`)

- `agentSyncInterval` goes from 120 s to 5 min. The tick keeps its read-since-last rule (`_listedLatelySlack`), its
  typing hold (`_typingQuiet`, `_typingWaitLimit`), one read at a time per machine, and its pause and resume in a
  pocket. The doc comments that say "two minutes" are rewritten.
- The list tick no longer counts timeouts toward a redial: the silence watch owns stale detection.
  `agentSyncStaleTicks` and `_agentSyncTimeouts` move to the watch (renamed to fit; the count stays two).
- **The silence watch**, per connected machine, started and stopped with the list timer (connected, paused, resumed,
  disconnected, removed, signed out). Its constants are named; the values below are the design:
  - **A local check every 1 min.** It sends nothing unless the machine has been **silent for 2 min**: nothing heard
    since `now - 2 min` by `WsConn.lastHeardFromMachineAt` (every sealed relay frame from the machine sets it, pushes
    and answers included). The check itself costs no request.
  - **Silent: one probe**, timeout 10 s (the list tick's today). An answer, or any frame heard from the machine after
    the probe went, clears the count (slow, not gone, as `_performMachineDataLoad` reads it). Any failure other than
    a timeout clears it too, as the list tick does today.
  - **A timeout sends the second probe at once**, not at the next check. Its timeout too:
    `_recoverStaleSession(machine, connection)`.
  - **Worst case:** the session goes stale just after the last frame; a check finds 2 min of silence by 3 min at the
    latest; two 10-s probes time out by 3 min 20 s; the redial follows. Today's list tick takes about 4 min 10 s.
  - **Probe count:** an idle machine whose relay is quiet but healthy is probed once each 2 to 3 min (each answer
    restarts its silence): at most 30 an hour. A machine heard within 2 min at every check gets none.
  - At most one probe in flight per machine.
  - **What counts as heard:** relay frames only. A terminal streaming over the P2P link does not prove the relay
    session alive, and the relay session is what goes stale, so such a machine with a quiet relay gets the small probe.
  - **The probe is `terminal_capabilities`** (builder check): the daemon answers it in `capabilities()`
    (`cli/src/lib/terminalStreamManager.ts`) from in-memory flags only, with no agent, history or git reads and no new
    core work; view-only and shared-machine guests may send it (`cli/src/core/guestPolicy.ts`,
    `cli/src/sharing/owner.ts`); its answer is a sealed frame, so it sets `lastHeardFromMachineAt`
    (`mobile/lib/ws/ws_conn.dart`). The probe's answer is not applied to the terminal capability state (the planner
    checks that sending it again changes nothing the negotiation owns, and if it does, discards the answer).
- `syncAgentsForTest` and other test seams follow the new names.

### Row 2: product usage (`mobile/lib/measurement/product_measurement.dart` and where the app pauses it)

A port of #5298's final rules in `desktop/lib/measurement/product_measurement.dart` (read it as the reference, with
`desktop/test/product_batch_test.dart` and `product_flush_moments_test.dart`):
- Reports go in 15-min batches. A batch also goes early when a channel has more than 32 counters waiting or a counter
  reaches 500 (`earlyFlushCount`); early batches at least 1 min apart (`earlyBatchSpacing`); at most 8 reports per
  batch (a named constant); a counter past 500 that a batch left goes at the minute's end, not at 15 min (#5298's
  fix-review finding 1).
- The settings are read before each batch, at sign-in, and when Settings changes them (the `CHOICE_CHANGED` path, if
  the phone has one). No timed settings read when nothing waits.
- A failed settings read retries at 1, 2, 5 and 15 min while counters wait, or while the settings are still unknown
  since sign-in.
- The batch goes when the app goes into a pocket, and no measurement timer runs there; the phone has no quit hook, so
  the pocket covers it. Coming back arms the next batch from where it was.
- The observation-expiry timer, if the phone has observations that end flows, follows #5298's rule.

### Row 3: the desk (`mobile/lib/state/phone_desk.dart`, `app_state.dart`)

- `pollInterval` goes from 15 s to 15 min (a named safety net). `desk_changed` still pushes and reads only a newer
  revision.
- The desk is also read on return from a pocket (today's `refresh` on resume) and when a machine connects (a machine's
  relay socket is the only way `desk_changed` reaches the phone, so a push may have been missed while none was
  connected).
- The stale comment at `phone_desk.dart:50` ("15s is the beat the desktop reads the desk on") is rewritten.

### Row 6: `usage_read` (`mobile/lib/usage/usage_controller.dart`, `app_state.dart`)

- `UsageController`'s periodic timer and `interval` are removed.
- Reads happen when the Usage page opens and, while it is open, after a machine's `turn_ended`.
- At most once a minute per machine, with a trailing read: a trigger inside the minute arms one read at its end.
- No late follow-up, failure retry or 45-min safety net (unlike the Desktop): the issue says no timer, and a page that
  is not open needs no figures. The trailing read's one-shot timer is the only timer, and only while the page is open.
- Pause and resume in a pocket keep working; a trailing read due in a pocket waits for the return.

### Numbers

An idle foreground hour per machine, from the intervals, before → after:

| Kind | Before | After |
|---|---|---|
| `agents_list` | 30 | 12 |
| `GET /api/desk` | 240 | 4 |
| Product settings reads | 60 | at most 4 |
| Product reports | 60 | at most 4 |
| `usage_read`, Usage page open | 60 | 1 |
| Stale probes (`terminal_capabilities`) | 0 | 0 to a machine heard within 2 min; at most 30 small ones to a quiet one |

A fake-clock count of one simulated idle hour (a test, as #5298's `background_requests_hour_test`) confirms the table.

## Left to the builder

- Names of the new constants and of the watch's state, following `docs/naming-system.md`.
- Where the watch's timer lives (beside `_agentSyncTimers` or merged with it), as long as start and stop follow the
  list timer's.
- Test file names and layout; which #5298 tests port directly.

## The builder check's questions, settled (my calls, within the leader's terms)

1. **The watch as first written took up to about 6 min** (a probe's answer silenced the next 2-min check) and probed an
   idle machine 15 times an hour, not 30. Settled: a 1-min local check on 2 min of silence, the second probe at once
   after a timeout: a redial by about 3 min 20 s after the last frame, at most 30 probes an hour.
2. **P2P terminal traffic does not count as heard:** the relay session is what goes stale. The test for "no probe to a
   machine that pushes" uses relay frames.

## The leader's answers on the plan

- **Q1, a probe to a write guest's machine: A.** The owner's sharing component opens and closes a tool connection to
  the core for each probe (at most 30 an hour, only while the relay is quiet, the guest's own connect path). This counts
  as within "no core work", and the PR body says so.
- **Accepted calls:**
  1. A relay-only heard time, `WsConn.lastHeardOverRelayAt`.
  2. The probe carries `protocolVersion`.
  3. Pull-to-refresh goes through the per-machine cap.
  4. A machine that connects while the Usage page is open is not read.
  5. Find's current-list window stays tied to `agentSyncInterval`.
  6. `ModelsMenuController` keeps its own 1-min gate.
  7. The app switcher still sends a waiting batch.
  8. No desk read on a connect in a pocket.
  9. A probe timeout in a pocket still counts.
- **Elsewhere:** the phone's local-time report-day bug becomes its own item (the leader opens it). The
  `cli/src/services/usage.ts:50-54` comment waits for the next CLI change there.
