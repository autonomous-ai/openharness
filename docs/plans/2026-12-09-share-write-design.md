# Share a harness with write permission

Issue #5035. Branch `feat/5035-share-write`. Spec written for the plan; the leader (ken-leader02) stands in for the user
(Ken) and answered on the issue.

## Intent

Colleagues who work on the same task need to drive a shared harness, also while its owner is away. Today a share is
view only. An email invitation now carries a permission: **read** (the default, today's view) or **write**. A write
guest drives the pane exactly as the owner's other machines do: one controller per pane, everyone else a watcher with
the band's **Take control**, no approval, the last taker wins. The owner turns write on for a named person on purpose
and is responsible for what runs (#5038 dropped the rule that forbade it).

## Goals

- The invite form picks **Can view** (default) or **Can control** per invitation; an existing row can switch either way.
- A write guest's pane on the guest's Desktop has the same band, Take control and keyboard as a pane of the owner's.
- Everyone on the pane's lease sees who controls it: the owner's apps name the guest, the guest's pane names the owner's
  machine or the other guest.
- Revoking write (removing the invitation, switching it to Can view, the invitation expiring, link or sharing off)
  takes effect at once; a guest who holds control loses it on that frame.
- The server and the owner's daemon each check the permission on every input frame.
- The owner sees what a guest did: the band now, and a **control history** per invitation (who took control, when, and
  when and why it ended), opened from the guest's row in the Share dialog.

## Non-goals

- Write by public or private link: a link stays read only, enforced by the server and by Share.
- Write for a shared tab's derived grants (`rosterGrants`): they stay read only.
- Mobile as a guest: it has no shared-harness view to extend. Guests are on the Desktop (macOS, Windows, Linux). The
  owner's phone is in scope for one thing only (Taking control, below).
- Storing or logging anything a guest typed. What was done is the pane and its transcript, which the owner has.
- Marking a guest's input in the transcript.
- The harness's own controls for a guest (rename, restart, stop and start, close, delete, composer send, pull requests,
  viewer, and the rest): they stay the owner's; the guest pane has no harness menus. Can control is input on the
  terminal (the user, 2026-12-10, leader comment 7565035428).

## Anti-goals

- Any change in `cli/src/core/` or `architecture.coreFiles.txt` (cli/AGENTS.md "Protect the core", rule 7).
- Share sending anything but terminal frames for the shared agent: no `agent_*`, no settings, no model or effort, no
  Accept all. Keys a write guest types in the pane (Shift+Tab, `/model`) are theirs, as the owner's keys are (leader,
  answer to question 1).
- A read guest gaining input by any path, including an old Desktop or a crafted frame.

## Decisions (as given)

From the user (Ken), via the leader's item comment:
- Each email invite picks read (default) or write; a public link stays read only.
- Write behaves exactly like the owner's own machines: one controller, the others watch with Take control, no approval,
  the last taker wins.
- The owner is no exception: typing on the owner's machine does not take control back; the owner presses Take control
  like anyone.
- Everyone sees who controls; revoking write takes effect at once and drops a guest's control.

From the PM's approval (binding): write only to a named person by email invite, link read only enforced by the server;
server and daemon each check every input frame, revoke at once even mid-keystroke; everyone sees who controls and the
owner sees what a guest did; a write share never changes an engine's settings, Accept all stays off for subscriptions,
the invite says in one short line that the guest types into the owner's own agent login; outside the core; this Design
section; the design doc and its gallery in the same PR; a Flutter test that clicks through the invite and Take control;
every platform; docs/product.md line 7 aligned, quoting the owner's word (#5038).

From the leader on #5035:
- "The owner sees what a guest did" = the band naming who holds control now, plus a control history kept with the share
  (owner side only, in Share's own file, the last 100 entries per invitation, deleted with the invitation, no input
  content), opened from the guest's row.
- Input travels as its own outer frame type, `observer_input`, sealed inside; the server passes it only for a live write
  share; the daemon checks again.
- Approach A (below).
- On the plan's questions: log lines, not core counters; key on the taker, the phone opens politely first; accept a
  watcher-named `heldBy`; the phone's tap, scroll and send stay a person's own gesture (only arrival and swipe spare a
  guest-held pane); the production numbers for the schema field wait on the user.
- After the builder check: a taken-over pane on a write-shared harness reopens as a watcher with live output (owner and
  guests); the owner's phone does not take a guest's pane on arrival or swipe; no request name is added to the core's
  list (overload `harness_share_list` and `harness_share_invite`); the control history is kept 30 days after its
  invitation ends.

## Approaches

- **A. Share drives the pane as the owner's tool over the local API (chosen).** cli/AGENTS.md rule 7: "a component's
  process may open [the local API the apps use] as this computer's owner's tool (`agentClient/daemon.ts`)". Share's
  process opens one tool connection to the daemon's socket (the pipe on Windows) while at least one write guest is
  attached, and opens each write guest's terminal stream on it, with the guest's own `viewId` and a `client` descriptor
  naming the guest. The core's single-controller lease, `heldBy`, `takenBy`, `terminal_free` and last-taker-wins then
  apply as they do to the owner's apps. Nothing changes in the core.
- **B. `core.terminals.watch` grows a writable mode routed to the core's main stream manager.** Dropped: a core
  mechanism only Share would use (rule 7: "not even a generic one only it would use").
- **C. The guest's Desktop reaches the owner's daemon through the gateway as a remote client, `core/guestPolicy.ts`
  admitting the shared agent.** Dropped: a sharing rule inside the core, it bypasses Share's check, and it mixes in
  machine-share pairing.

## How it works today

- Owner side: Share (`cli/src/services/sharing.ts`, `cli/src/sharing/owner.ts`) runs in its own process. Observers
  arrive from the backend's observer relay as `observer:<uuid>` connections; Share checks the grant on every frame
  (`authorized`), allows only `terminal_capabilities|open|alive|ack|resync|close` and the comment and viewer frames, and
  answers anything else `VIEW_ONLY`. Their terminals are read through `core.terminals.watch`, a read-only stream manager
  the core runs (`cli/src/core/terminalWatch.ts`) apart from the main one that holds the controller lease.
- Grants: `HarnessGrantStore` (`cli/src/sharing/grants.ts`, file `harness-shares.json`), published to the backend as
  `PUT/DELETE /api/harness-shares/:id` (`backend/src/routes/harnessShares.ts`, `.strict()` body).
- Relay: `backend/src/lib/observerWs.ts` admits `observer_hello` then `observer_frame` (sealed) only, rechecks the share
  every minute and on `subscribeShareChanged`, and closes anything else "Observer connections are view only".
- Guest side: a Desktop build has no viewer services (`viewer_services.dart`), so its shared pane
  (`shared_harness_panel.dart`) talks to the guest's **own local daemon** (`localWsServer.ts` `payload.shareId` →
  `gateway/share.ts` → `cli/src/sharing/relay.ts` `HarnessShareRelay`), which holds the `observer-ws` socket, seals
  and opens frames, answers anything outside the read list `VIEW_ONLY`, drops binary (`sendBinary` does nothing) and
  tells the window `connected { readOnly: true }`. `ws_conn.dart`'s direct observer path is for viewer builds only.
- Keystrokes and pastes are binary frames on the local API; the core answers JSON `terminal_input`/`terminal_paste`
  with `TERMINAL_BINARY_REQUIRED`.
- `agentClient/daemon.ts` opens the socket as a tool (`machine_select { tool: true }`) but drops binary frames, so it
  cannot carry terminal streams.
- The lease (`cli/src/lib/terminalStreamManager.ts`): an open with `takeover: false` while someone holds the pane is a
  watcher (`terminal_ready.readOnly`, `heldBy`); an open with takeover closes every other stream of that pane, watchers
  included, with `terminal_closed{code: TERMINAL_TAKEN_OVER, takenBy}`; a controller leaving sends watchers
  `terminal_free`. Owners are keyed `[connId, viewId]`, so one tool connection carries several guests apart.
- The owner's Desktop band (`desktop/lib/widgets/terminal_panel.dart` `_ControlBanner`) names `takenBy`; a watcher's
  `heldBy` is not read yet. A tile the person focuses takes control automatically (`_autoTakeControl`), and a take
  retakes every other taken-over pane of the app (`retakeTakenOverPanes`).

## Design

### Permission on the invitation

- `HarnessGrant` gains `permission: 'read' | 'write'`, default `'read'` (every saved grant reads as read). Derived
  (tab) grants are always read; a link's synthetic grant is always read.
- **No new request type** (leader: no core line; `SHARE_REQUESTS` in `cli/src/core/api.ts` stays as it is). Share's
  existing requests are overloaded:
  - `harness_share_invite { emails, days?, permission? }`: `permission` (default read) applies to every email of that
    invite. `days` becomes optional: absent, an email that already has a live invitation keeps its expiry (the row's
    permission switch is this re-invite with one email), and a new one gets 30 days, as the default is today.
  - `harness_share_list { agentId, history? }`: with `history: <invitation id>`, the answer also carries that
    invitation's control history (below).
  Owner requests only, as today. If the plan finds either overload unworkable, it says so with the evidence; no request
  name is added.
- Published in `PUT /api/harness-shares/:id` as `permission`, only when `'write'` (a read invite's body is unchanged, so
  an older backend still takes it). Backend: `HarnessShare.permission String?` (absent or null = read), the zod body
  takes `permission: z.enum(['read','write']).optional()` and stores `permission ?? null` on every PUT (so a switch back
  to read, whose body omits it, clears it), and a change of permission is a change the recipient is told
  (`publishShareChanged` + `tellRecipient`). `GET /api/harness-shares` returns `permission` per share.

### Two checks on every input frame

Input frames are: keystrokes and text pastes (binary on the local API), image and file uploads
(`terminal_chunked_upload_begin`, their binary chunks, `terminal_chunked_upload_cancel`), `terminal_resize`,
`terminal_scroll`, and a `terminal_open` with an explicit `takeover: true` (Take control). They travel as `observer_input`, sealed exactly as
`observer_frame`; the bytes of a keystroke or paste go inside it as base64 (`{ type: 'binary', bytes }`), the mirror of
`observer_binary` going the other way, and Share turns them back into the binary frame for the core. A `terminal_open`
without a `takeover` key (every open today's guests send) is not an input frame, stays in `observer_frame`, and goes to
the read path (`core.terminals.watch`) for every guest, so an old Desktop behind a new guest CLI stays read only. Only
an explicit `takeover: false` (in `observer_frame`) or `takeover: true` (in `observer_input`) from a write grant uses the
tool connection.

**The guest's own daemon** (`cli/src/sharing/relay.ts`) is the sealing side for a Desktop guest: for a share the list
says is write, it tells the window `connected { readOnly: false }`, accepts the window's binary input and the input
frames, and sends them as `observer_input`; for a read share it behaves as today. A new Desktop against an old guest
CLI stays read only (the old relay answers `VIEW_ONLY`). Viewer builds (`ws_conn.dart`'s direct path) stay read only in
this item.

**A switch to write reaches an open guest at once.** The account's notice of a share change is spread over 10 s on the
guest's daemon (a load rule in the core, kept), so after the owner saves and publishes a switch to write, Share sends
each observer connection it already has for that invitation an empty `observer_share_changed`; the guest's relay takes
it only as a reason to read its share list again at once (at most once per window) and tells that window only if the
fresh list says write; the window reads the shares and reopens as write. Measured: an open window learns in 3-5 ms
after the owner's answer, where it waited 0.8-8.7 s plus the Desktop's 2 s collapse. Measure `write_granted_told`.

**Bounds.** The relay closes a connection for a message over 64 KiB or over 120 messages a second, input and acks
together. Kept as is.

**What a guest types is not filtered.** A write guest's keystrokes and pastes reach the agent as typed, slash
commands included (`/model`, `/effort` work as for the owner); only the Desktop's own harness menus stay the owner's
(the user, leader comment 7565069744). A **Can view** guest stays exactly as today: View only, no band, no Take
control, nothing it can press to send input (leader comment 7565121068); a test pins it (Task U4).

### A guest pastes and drops files as the owner does

The user's rule (2026-12-10, leader comments 7564563526, 7564629198, 7565035428): Can control is input on the
terminal, and on it the guest is the owner: no guest-only limit, prompt or copy. So a write guest's paste, image paste
and file and image drop take the owner's own remote path and limits, not a guest cap:

- **Text paste:** up to 512 KiB, the limit the owner's own remote panes have today (the backend's binary frame bound),
  one paste for the agent. The guest's Desktop sends it as one binary `paste` frame, as the owner's does; a longer
  one is refused by the guest's daemon with the answer the backend gives the owner's remote pane.
- **Image paste, file and image drop, cancel:** the owner's chunked upload as is (`terminal_chunked_upload_begin`,
  256 KiB chunks, at most 4 ahead of the core's acks, `…_cancel`; 8 MiB an image, 20 MiB a file, the core's limits).
  The image lands on the owner's clipboard and a file in the owner's `paste-drops` folder, as from the owner's own
  remote panes.
- **Across the guest path**, whose messages are at most 64 KiB: the guest's daemon cuts each binary frame (a paste or a
  chunk) into **pieces of at most 32 KiB and 64 bytes**, room for the frame's header, so a 256 KiB chunk is 8 pieces
  (at most 58,566 bytes once base64 and sealed), sent in order inside `observer_input` at its 60-a-second pace (about
  1.9 MiB/s); `observer_input`'s inner binary carries `piece` and `pieces` (at most 16: no frame is over 512 KiB,
  checked on its own in the guest's daemon and in Share, as 16 such pieces could carry 1 KiB more). Share joins one
  guest's pieces, one frame at a time and in order, into the original frame, and hands it to the core as the owner's
  tool. A piece out of order, over its size, or past the kind's limit drops that guest's frame; Share holds at most one
  frame per guest and at most 16 MiB across all guests, counted as pieces come: a piece past that refuses its frame,
  and a frame still half-joined 10 s after its first piece is dropped, its guest told. Every piece is checked against
  the grant on the server and in Share.
- **Revoke mid-upload:** Share drops the guest's half-joined frame and closes its streams first, as for any revoke; the
  core writes nothing before an upload's last byte and drops a closed stream's upload, so nothing is half-written. A
  file whose last chunk arrived before the revoke is written and not pasted, as for the owner when a pane closes then.
- A **Can view** guest still sends nothing. `Paste is too long for a shared harness.` and the 32 KiB cap go.

- **Server** (`observerWs.ts`): admits `observer_input` only when the share it admitted is an email share (not a link)
  whose latest check shows it live with `permission: 'write'`. The check runs at admission, every minute, and on every
  share change, so a downgrade or revoke stops `observer_input` at once on that server process. A refused
  `observer_input` is dropped, not a close: the guest keeps watching, and the daemon's closing of the write stream
  (below) tells the guest. Same per-second count and size bounds as `observer_frame`.
- **Owner daemon** (Share): on every frame, `authorized` as today, then:
  - an input frame inside `observer_frame`, or any frame inside `observer_input` that is not an input frame: closed,
    "Invalid observer message";
  - an input frame from a read grant, a link or a derived grant: `VIEW_ONLY`, as today;
  - an input frame for another agent than the grant's: `VIEW_ONLY`.
  The grant is read from the store on each frame (as `authorized` does), so a switch to read applies to the next frame.

### Write guests' streams (approach A)

- Share holds one **tool connection** to the daemon's local API (the socket, the pipe on Windows), found and
  introduced as `agentClient/daemon.ts` does (`machine_select { tool: true }`) but with a stream client of Share's own
  that carries binary terminal frames both ways, opened when the first write guest's terminal frame arrives and closed
  when the last write guest's stream closes. A read guest never opens it.
- Each write guest's terminal frames (`terminal_open|alive|ack|resync|close|capabilities` and the input frames) go on
  it under `viewId = <observer connId>` and `client = { kind: 'guest', name: <guest's display name, ≤64> }`. The core
  answers that connection; Share hands each answer and each binary frame to its observer, sealed, as it does for
  `core.terminals.watch` now.
- Opens without Take control go with `takeover: false`, so a write guest lands as a watcher when someone holds the pane,
  and as the controller when nobody does. Take control sends `takeover: true`.
- Read guests stay on `core.terminals.watch`, unchanged.
- **Revoke** (remove, switch to read, expiry, sharing or link off, the agent gone): Share closes that guest's tool stream
  (`terminal_close`) before anything else and sends the guest `terminal_closed{code: 'WRITE_REMOVED'}`; the guest's pane
  reopens read only through `core.terminals.watch` (a removal closes the observer as today). The pane is then free for
  whoever takes it (`terminal_free` to the watchers).
- **Tool connection lost** (core restart): every write guest's stream is told closed with the daemon's reason; the guest
  reopens as today after a lost stream, and Share opens a new tool connection.

### Who controls, seen by everyone on the lease

- The owner's apps: `takenBy` names the guest ("Dana took control of this terminal"), and a watcher on the owner's side
  reads `heldBy`.
- The guest's pane: `heldBy`/`takenBy` name the owner's machine or the other guest.
- The Desktop starts reading `terminal_ready.heldBy` for a watcher's band (today it says "Another app" until a takeover)
  and `terminal_free` (today read by no app), which clears the holder. That serves the owner's own machines too.
- Read guests see the pane as today (view only); they hold no lease. Builder's call: the leader may widen this.

### Taking control: a person's gesture only, on both sides

- On a pane a guest holds (`takenBy.kind == 'guest'` or `heldBy.kind == 'guest'`) the owner's Desktop does not take it
  by focus that is not a click (⌘1–9, a tab switched to, the window brought to the front) nor by taking another pane
  (`retakeTakenOverPanes`); a click in that pane takes it as the band's Take control does (its button or ⏎), the same
  `terminal_open` with `takeover: true` (#5082). Typing elsewhere in the pane only nudges the band, as now.
- On the guest's Desktop a shared pane never takes control by itself either: open as a watcher; a click in it or Take
  control takes it, focus alone does not (#5082).
- **The owner's phone** (`mobile/lib/terminal/terminal_session.dart`, which takes control on arrival: opening the app,
  swiping onto an agent) does not take a pane a guest holds that way; it watches with the band and takes control only
  when the owner presses Take control (leader). Owner side only; the phone's other panes and machines stay as today.
  Its own test.

### A taken-over pane keeps watching (write-shared harness)

A pane taken over by a guest (`terminal_closed.takenBy.kind == 'guest'`) reopens at once as a watcher
(`takeover: false`), with its band naming the taker and live output, on the owner's apps (Desktop and phone); a guest's
shared pane taken over by anyone does the same on the guest's Desktop. Without this, an owner whose guest takes control would see a blank pane, which breaks "the
owner sees what a guest did" (leader). The owner's machines among themselves, on a harness with no write invitation,
stay as today. The owner's apps key on the taker and never ask `harness_share_list` for this (it would start Share's
process on every daemon; leader, plan question 2). The owner's phone opens on arrival politely first
(`takeover: false`): when `heldBy.kind == 'guest'` it stays a watcher, otherwise it takes over as today (one more round
trip only when another app holds the pane).

**Known limit, accepted (leader, plan question 3):** the core counts a watcher among a pane's holders
(`terminalStreamManager.ts` `holderOf`), so after the controller leaves, `heldBy` can name a guest who only watches;
the band names them and the phone does not take the pane on arrival until the owner presses Take control. Named in the
PR; no core fix.

### Control history

- Share records, per invitation, each span during which that guest held control: `{ at, until, end }`, where `end` is
  `taken` (with the taker's descriptor name), `released` (the guest closed the pane), `disconnected`, `removed` (revoke
  or switch to read), `expired`, or `owner offline`. No input content, no byte counts.
- Kept in Share's own file `harness-share-control.json` in the daemon's data folder (0600, atomic writes as the grants
  file). The last 100 spans per invitation; oldest dropped. Kept **30 days after its invitation ends** (removed or
  expired), then deleted on the 30 s tick (leader). An invitation given again before then continues its history. An
  open span is closed with `disconnected` when Share restarts.
- Read by the owner only: `harness_share_list { agentId, history: <id> }` → the spans, newest first. Opened from the
  guest's row in the Share dialog, a removed or expired invitation's too while its history is kept.

### Desktop

- Invite form: a two-way choice **Can view** (default) | **Can control** beside "Invite for". Choosing Can control shows
  one line: "They type into your own <engine> login." (`engine` display name; "agent" when unknown).
- Each row says "Can view" or "Can control" and its menu switches it, and has **History** (Can control rows, or any row
  with spans) opening a small list: "Took control 14:02 – 14:30 · Taken by MacBook Pro".
- The guest's shared pane: write → a normal pane (band, Take control, keyboard); read → today's view.
- The design doc (`desktop/design/desktop-design-system.md`) and its gallery gain the invite choice, the notice line,
  the row state and the history list in the same PR.

### docs/product.md

Line 7 changes from "under each person's own login" so the doc does not contradict a write share, quoting the owner's
word (#5038): an agent runs under its owner's login, and a person the owner shares it with for writing types into it.

## Design checklist (docs/feature-design-rules.md)

1. **Growth.** Grant: as today, plus `permission` (one field). Control span: created when a write guest becomes the
   controller; updated once when it ends; dropped past 100 per invitation; deleted 30 days after its invitation ends
   (removed, expired, link or sharing off revoking it), on the tick; a span still open at Share's restart is closed as
   `disconnected`; the invitation given again within the 30 days (same id) → its spans continue. Readers of all spans:
   only `harness_share_list` with `history`. Backend
   `HarnessShare.permission`: lives and dies with the row.
2. **Concurrency.** Grant writes stay behind Share's `mutation` queue; the permission switch goes through it. Spans are
   written by Share alone (one process), on stream events, in order per observer. Invariant "no input from a read
   grant": checked on each frame against the store's current grant, so no queue can let one through.
3. **Read cost.** `harness_share_list` adds one field per row. `harness_share_list` with `history` adds ≤100 spans
   of one invitation. The backend list adds one field; the observer relay's per-frame check reads the cached share, no query.
4. **Scale (10x).** Share caps observers at 100 (today); write guests ride one tool connection; each stream costs what
   an owner's app's does. History file ≤100 × invitations (≈100 bytes each). The first warning: observer frame drops
   (the relay's 120/s bound) and the stream manager's backlog closes, already measured.
5. **Compatibility.** New Desktop + old guest CLI: the old relay answers `VIEW_ONLY` and says `readOnly: true` → read
   only. Old guest CLI + new owner: its guest never sends `observer_input` → read only. Old Desktop as guest: never sends `observer_input`, gets read behavior (it opens read only). Old
   Desktop as owner: no permission choice, every invite read. New daemon + old backend: a read invite unchanged; a write
   invite refused 400 (`.strict()`), shown on the row as a failed invitation ("could not be shared"). Old daemon + new
   backend: never publishes permission → read; observer_input never reaches it (its guests are read). New guest Desktop
   + old daemon: the share list says read (old daemon never published write). Readers of the new field: the backend list
   route, `recipientShare`/observer relay, Desktop shared-harness list.
6. **Migration and rollback.** Prisma field optional, no backfill (absent = read). Deploy backend first, then the CLI
   and the Desktop. Rollback of the backend: the field is ignored, `observer_input` is closed "view only" by the old
   relay → guests are read only; a write invite's next publish fails 400 and the row shows it. Rollback of the CLI: old
   Share reads `permission` as unknown (zod strips it) → read; the history file is left unread.
7. **Audience.** Permission: the owner and the recipient read it (the list routes as today). Control history: owner's
   daemon only, never published to the backend, never logged with names (log lines carry a hash as the stream manager
   does). Guest names on `takenBy`/`heldBy` reach the owner's apps and the pane's other write guests, who already see each
   other's pane. Input content is never stored.
8. **Identity.** A write guest's keys run in the owner's pane, under the owner's agent login, on the owner's computer:
   the owner's explicit choice per invitation, with the invite line saying so (#5038 changed the rule). Share sends only
   terminal frames for that agent; no action runs as the guest anywhere.
9. **Failure.** Owner offline: the relay closes the guest's connection (today) and the span ends `owner offline`. Tool
   connection lost: streams closed with the reason, reopened. Write invite refused by the backend: the row's error. A
   refused input frame: `VIEW_ONLY` to the guest, and the band says the pane is view only. Revoke mid-keystroke: the frame
   that arrives after the store's revoke is refused; the stream is closed first.

## Measures

Share writes fixed-word log lines from its own process (no names, no ids, no content): a write stream opened, a
takeover by a guest, an input frame refused with its reason (`read`, `outer`, `agent`), a revoke that closed a held
control. Not `core.count`: its names live in `cli/src/lib/productUsageContract.ts`, a core file, and an experiment adds
no core line (leader, plan question 1). The PR says so.

## Left to the builder

The exact frame routing inside Share, the Dart state of a write share on the guest's side, the copy of the history row,
and the tests per layer (backend route and relay, Share unit tests with a fake tool connection, a guest-against-owner
end-to-end check, the Flutter click-through of invite and Take control, the mobile test of the owner's phone).
