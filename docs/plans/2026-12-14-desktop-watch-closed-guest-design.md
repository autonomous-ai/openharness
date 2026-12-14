# Desktop: a watched pane whose stream ended never takes from a guest (#5348)

Issue: https://github.com/autonomous-ai/openharness/issues/5348. Spec approved by Diego-lead, 2026-12-14 (https://github.com/autonomous-ai/openharness/issues/5348#issuecomment-7696537087), with the answer: a fresh attach is an arrival too.


**Cause, on `main` (e57b199d5e).** In `desktop/lib/terminal/terminal_session.dart`, `terminal_closed` (not a takeover), `transportLost`, `_fail` and `close()` end the stream but leave `watching` true; `terminal_closed` and `close()` also drop `heldBy`. `heldByGuest` then reads false, and three paths force a take:
- **a pick:** `selectAgent` → `terminal.watching` → `reopen(force: true)`;
- **a click in another pane:** `retakeTakenOverPanes` (watching, not `heldByGuest`) → `reopen(force: true)`;
- **a tab arrival:** the watcher loop on a tab switch → `_reattachPane(person)` → `reopen(force: true)`.

**Resetting `watching` alone is not enough.** The pane then reads as dead, and two paths reopen it with `force: true`, still taking from a guest who holds the terminal by then:
- the pick's dead-pane retry in `selectAgent`;
- the tab arrival's `_attachPendingPanes(intent: person)`.

The Desktop has no polite-then-take path like the phone's arrival.

**Fix: #5329's rule, ported to the Desktop.**
1. **`_endStream()`** resets `streamId`, `linkMode`, `watching`, `heldBy` and `holderLeft` at every end of a stream:
   - `terminal_closed`, except the rewatch branch, which names the taker until the new `terminal_ready`;
   - `transportLost`, `_fail` and `close()`.

   A watched pane whose stream ended shows its closed or reconnect state, not the band.
2. **`armArrival()`** on `TerminalSession`, as on the phone: the next open is polite. On its `terminal_ready`:
   - read-only, with a holder that is not a guest: the session raises the claim and sends one forced reopen;
   - read-only, held by a guest: it stays a watcher, and the band names the guest, with **Take control**.

   Every automatic open, and every write of the claim, lowers the arrival.
3. **In `AppNotifier`, a person's reopen of a pane whose stream ended is an arrival,** not a forced open:
   - `selectAgent`'s dead-pane branch, with or without `takeControl`, since nobody can see who holds a dead pane;
   - `_reattachPane(intent: person)`, used by a tab arrival and a pending attach.

   **Take control** on a live watched pane, and a click in it, stay forced, as #5082 says: the band showed whose it is.
4. **A daemon without `noTakeover`** takes on the polite open anyway, as today and as on the phone.

**A fresh attach is an arrival too** (Diego-lead): `_attachSession(intent: person)`, a pane with no session yet (a new tile, a pick of an agent not on screen), opens politely as an arrival, so one rule covers every person's open whose holder is unknown, as on the phone.

**Tests, each red on `main` first:**
- **`TerminalSession`:** a close, a lost transport and a terminal error each reset `watching` and `heldBy`.
- **`AppNotifier`, with a real session.** A watched pane is held by a guest and its stream closes; then:
  - a pick, a click in another pane and a tab arrival send no forced `terminal_open`;
  - an arrival answered with a desktop holder sends one forced open;
  - a fresh attach (a pane with no session yet) while a guest holds the terminal sends no forced open.
- **A Flutter widget test that clicks through as a person does.** The guest's watched pane closes; the person clicks the agent in the rail, clicks another pane and switches tabs. After the polite answer, the band shows **Take control** naming the guest.

**UI:** no new band state or copy, so no change to the design doc. If one turns out to be needed, the doc and its gallery change in this PR.

**#5327 (Builder10).** `attached_task_delivery.dart:215` keys on `session.watching` with a stream id; after (1), an ended pane has neither, and #5327's `takeControlOf` replaces that branch anyway. Whichever of #5348 and #5327 merges second integrates the other and reruns both PRs' tests (Diego-lead).

**Platforms:** the Desktop on macOS, Linux and Windows. The change is Dart only, with no platform code. Tests run on macOS with `HARNESS_TEST_WORKERS=4`.

**Size:** medium.
