# A desk write refused for good no longer blocks the desk (#4966)

Issue: #4966 (approved by the PM as a reliability fix). Item comment:
https://github.com/autonomous-ai/openharness/issues/4966#issuecomment-7545430332. Branch
`fix/4966-desk-ops-permanent-refusal`, base `main`.

## Intent

The desk is the account's tabs, the same on every computer and phone. Each client queues its tab edits as ops and
sends them to `POST /api/desk/ops` (the daemon forwards them unchanged to the backend, `backend/src/routes/desk.ts`).
Today, when the backend refuses a batch with **400** (the ops break `deskOpsBodySchema`) or **413** (the body is over
the route's limit), Desktop and the phone keep that batch and retry it forever, backing off to once a minute. Every
later tab edit queues behind it, so nothing the person does to their tabs reaches their other devices again until the
app restarts, and nothing tells them.

A 400 or a 413 is permanent: sending the same body again cannot pass. The fix drops that batch, says so in the log,
reads the desk again, lets the later edits go, and tells the person a change did not sync.

## Today

- **Desktop** `AppNotifier._deskFlush` (`desktop/lib/state/app_state.dart`, about line 20205) sends every pending op
  as one batch. Any throw, an `ApiException` with `status: 400` included, keeps the batch and schedules a retry
  (5 s doubling to 60 s). `ApiClient.deskOps` returns null only on 401 and 404, which turn desk sync off.
- **Phone** `PhoneDesk._flush` (`mobile/lib/state/phone_desk.dart`, about line 447) is the same loop, with the same
  `ApiException(status:)` from `mobile/lib/api/api_client.dart`.
- **Terminal client** (`tui/src/app.rs` `send_desk_ops`) already drops a failed batch and fetches the desk, and sends
  at most 200 ops a write. Out of scope by the user's standing word: the team no longer maintains `tui/`.
- **Backend** refusals: `deskOpsBodySchema` (`backend/src/lib/desk.ts`) takes 1 to **200 ops a request** and checks
  ids, names, a seed's 24 tabs, layouts and so on (400 `VALIDATION_ERROR` from `validateBody`). Fastify's body limit
  (1 MiB) answers 413. `DESK_BUSY` is 409, temporary.
- **The daemon refuses first by size:** it reads at most 256 KiB of this route's body (`readBody`'s default
  `MAX_HOOK_BODY_BYTES`, `cli/src/hookServer.ts`; the route `account(/^\/api\/desk\/ops$/)` in `cli/src/core/api.ts`
  sets no `maxBodyBytes`). Past that it reads an empty body and `cli/src/gateway/accountRoutes.ts` answers
  **400 `Invalid JSON body`**. So a body between 256 KiB and the backend's limit is refused with 400, never 413.
- **The same cause, a second way:** Desktop and the phone send the whole queue as one batch. A queue that grew past
  200 ops, or past 256 KiB of JSON (200 `tab.layout` ops can), while the backend was out of reach is refused whole
  with 400, good edits included.

## Goals

1. A batch refused with 400 or 413 is dropped at once, never retried.
2. The refusal is logged as one named line with no op content: `desk: write refused (<status>, <n> ops), dropped`.
3. After the drop, the client reads the desk (`GET /api/desk`) and applies it, so its tabs show what the desk holds:
   the refused edit is undone on screen. Then the ops queued behind the dropped batch are sent.
4. The person sees one snackbar line: `A tab change did not sync.`, nothing to click, at most once a minute.
5. Desktop and the phone send at most 200 ops (the backend's limit) and at most the route's body bound of JSON a
   write, the rest in the next write, so a long queue is never refused for its length or size. A write always holds
   at least one op: a single op over the bound (only a huge seed can be) goes alone, and a refusal of it is handled as
   any other.
6. Desktop remembers each refused op by its exact JSON, at most 50 (the oldest forgotten first, with one log line
   `desk: refused ops full (50), oldest forgotten` when that happens), and leaves out of every later write an op
   identical to one it remembers. Once a desk read undoes a refused op on screen, Desktop forgets it, so a person
   repeating an undone change (a tab closed again, the same name again) is tried again. Only a change the read cannot
   undo stays remembered and left out: this stops it from being refused again and again. The leader's decision B on
   2026-12-10, after the P4 review.
7. Desktop and the phone alike, but goal 6: the phone rebuilds its tabs from the desk plus its pending ops, so the
   resync always undoes a refused change there and nothing is queued again.

**The body bound.** #4963 raises the bound of `POST /api/desk/ops` to 2 MiB in both the daemon (the core's route
table, `cli/src/core/api.ts`, today 256 KiB by default) and the backend (`bodyLimit` in `backend/src/routes/desk.ts`,
today Fastify's 1 MiB), by the leader's word (#4963 comment 7545589919). This item builds after #4963 merges and
takes its bound from that one value, never a second number. The exact constant is named here once #4963's branch is
pushed. The Dart clients cannot import a TypeScript constant, so one Dart test reads the value from its TypeScript
source file and checks that their copy equals it (no generator).

**A refused first seed keeps its tabs on screen** (the PM, issue comment 7545630939). On Desktop's first sync, the
`seed` op carries every tab the desk does not know yet; it is refused for 25 or more tabs, a tab over the pane cap, or
a body over the bound. Left alone, the resync would close all those tabs on screen (`_deskReconcile` closes tracked
tabs the desk lacks), losing their names and arrangements though the agents keep running. Instead, before the
resync, the refused seed's tab ids leave the desk for the session (`_deskTracks` answers false for them): they stay
on screen as this computer's own tabs, reconcile leaves them alone, no op about them is sent again in the session,
and they join the desk at the next sign-in or restart, when the seed is sent again. If that seed is refused again,
the same holds: kept on screen, one snackbar, one log line.

## Non-goals

- `tui/` (above).
- Splitting a refused batch to find and keep its good ops. A batch is what queued during one round trip, usually one
  person's action, and the leader's decision is to drop the batch.
- Any backend or daemon change in this item. The bound comes from #4963, which raises it to 2 MiB in both.
- Other statuses. 409, 5xx and network errors keep today's backoff retry; 401 and 404 keep today's "desk off".

## Anti-goals

- Losing an edit the backend would have taken (hence goal 5).
- A snackbar storm: one line per refusal burst, not per batch.
- Op content (tab names, agent ids) in a log line.

## Approaches

The leader picked these in the brainstorm (issue comments 7545487101 and 7545625490; the refused seed, the PM in
7545630939).

- **How the person sees it.** A (picked): the one-line snackbar, the existing element Hachi's "Off" line uses; no new
  state, and the desk has already put the tab back. B: a warning mark on the tab until the next good write: stays
  visible, but a new element with new state, pointing at a change that is already undone. C: the shared error strip
  (`lastError`): rejected, it belongs to sign-in and agent launch.
- **What to do with the refused batch.** Drop it and resync (picked) versus keep retrying with a cap: a capped retry
  still holds later edits behind a body that cannot pass.
- **A change the resync cannot undo on screen.** Remember refused ops and leave out an identical one while the resync
  has not undone it (picked)
  versus rewriting `_deskReconcile` to undo every kind of op: a large change to delicate code.
- **A refused seed.** Keep its tabs on screen outside the desk for the session (picked by the PM) versus letting the
  resync close them: that loses their names and arrangements.

## Design of the change

**Desktop** (`desktop/lib/state/app_state.dart`, the desk sync around `_deskFlush`):
- A write takes pending ops from the front while the write stays within 200 ops and the body bound of encoded JSON
  (`{"ops": [...]}`, UTF-8), and always at least one. Ops identical to a remembered refused op are left out (goal 6).
  Two named constants, their comments naming `deskOpsBodySchema`'s `.max(200)` and #4963's bound.
- In the catch: an `ApiException` whose `status` is 400 or 413 is a refusal. Remove those ops from `pending`, reset
  `failures`, cancel the retry timer, log the line of goal 2 (`appLog.warn('desk', ...)`), raise the notice, read the
  desk (`_deskFetch`), then flush what is left. Every other error keeps today's path.
- The notice: a broadcast stream on `AppNotifier`, as `deviceJoins` is, that emits at most once a minute (the last
  emit time kept in memory). The workspace screen (`desktop/lib/screens/swarm_screen.dart`) listens and shows a
  `SnackBar` with `Text('A tab change did not sync.')` through its `ScaffoldMessenger`, as `_showPaneActionHint`
  does.

**Phone** (`mobile/lib/state/phone_desk.dart` and its owner in `mobile/lib/state/app_state.dart`): the same three
changes in `PhoneDesk._flush` (200-op writes, refusal handling, the notice), the resync through its `read`. The
notice reaches the phone's screen that shows the tabs, which shows the same line in its existing `SnackBar`.

**Copy.** `A tab change did not sync.` The Naming System writes *tab* lowercase in a sentence and has no other word
for this; seven words, no button.

**Design doc and gallery.** `desktop/design/desktop-design-system.md` gets one line for the desk-sync snackbar (where
it shows, the copy, once a minute, nothing to click) beside Hachi's snackbar rule. The gallery
(`desktop/test/elements_gallery_test.dart`) gains a `desk-sync` section that draws it, with its light and dark images
in `desktop/test/goldens/elements/`.

## Overlap with #4963

#4963 (`feat/4963-twenty-panes`, Builder03, not merged) changes `desktop/lib/state/app_state.dart` (`deskTabFull`, a
new `harnessRoom` and the paths that add a pane; not the flush), creates `desktop/test/support/desk_api.dart` (a fake
desk API that applies ops as the backend does), and changes `mobile/lib/state/desk_sync.dart` and
`backend/src/routes/desk.ts`. This item shares `app_state.dart` with it and can reuse its fake desk API in tests. By
the leader's word, the plan's code tasks start after #4963 merges, on a base that has it.

## Tests

Red first, at the layer where the behavior lives.
- Desktop state tests (a fake `ApiClient` whose `deskOps` throws `ApiException(status: 400)`, then 413): the batch is
  dropped, `desk()` is read, a later edit is written, the notice fires once for two refusals within a minute. A 409
  and a 503 are still retried. 250 queued ops go as a write of 200, then 50. Ops whose JSON passes the route's body bound
  together go in two writes, each under it (the test passes a small bound in, so it builds no 2 MiB queue). A refused rename the resync leaves on screen is not sent again; a second, different
  rename is. That rename is not sent again when a resync answers while another write is out. A tab closed in a refused write, reopened by the resync and closed again is sent. The 51st refused op forgets the first, with its log line. A refused seed of 25 tabs: every tab stays on
  screen with its name and panes, nothing about them is sent again, and a later edit to another tab syncs.
- Desktop Flutter click-through: a person renames a tab, the fake desk refuses the write with 400; the snackbar
  `A tab change did not sync.` shows, the tab's name is back to the desk's, and a second rename goes through.
- Phone `PhoneDesk` tests: the same cases as Desktop's state tests, and a widget test that the line shows.
- The gallery's `desk-sync` images.

## Design (docs/feature-design-rules.md)

Reviewed revision: this spec. Each line: answered / N/A because …

1. Growth: N/A because nothing new is stored. The queue shrinks: a refused batch now leaves it.
2. Concurrency: one write in flight per client, as today (`inFlight`). The desk's revision check
   (`_deskApply` ignores an older document) keeps the read after a drop from undoing a newer answer.
3. Read cost: one `GET /api/desk` per refusal (at most one per write), the same read a `desk_changed` event makes.
4. Scale: at 10x a burst of refusals costs one read each and one snackbar a minute. A write is bounded to 200 ops
   and the route's body bound whatever the queue's length. The log line's count is the first warning.
5. Compatibility: the backend and daemon do not change. An old client keeps retrying as today. A new client against
   an old or new backend sees the same statuses.
6. Migration and rollback: N/A because nothing is stored or migrated. Rolling back restores the retry loop.
7. Audience: N/A because no new data is read or exposed. The log line holds a status and a count, no content.
8. Identity: N/A because writes go as today, through the daemon with this computer's sign-in.
9. Failure: a refused write: the person sees the snackbar and their tabs return to the desk's, the log has the named
   line, and later edits sync. A refused first seed: its tabs stay on screen outside the desk for the session. The read after it fails: logged as today's `read failed`; the next `desk_changed` or
   poll brings the desk.
10. Platforms: Desktop on macOS, Windows and Linux (same Dart code); the phone on iOS and Android. `tui/` out.

## Left to the planner

- How the session's set of untracked tab ids (refused seed) is kept and cleared at sign-in, beside `_desk`'s state.
- Which phone screen listens for the notice, and how it reaches it.
- Whether the 200-op constant lives in each client's `desk_sync.dart` or beside the flush.
- Test fixtures: reuse #4963's `desktop/test/support/desk_api.dart` once it is on the base.
