# Shared tabs on the phone (#5592): design

Issue #5592. Passed by the PO on 2026-12-17, with the decisions at the end. Updated the same day with the leader's
answers and Ken's correction (Decisions 1, 4-12).


**Red test:** `mobile/test/shared_tab_test.dart`, at fffaad1c2f on `feat/5592-shared-tabs-phone`.
- **Setup:** the phone's real API client runs over an in-process backend. A tab another account shared is placed on the desk, holding the owner's agent, and that agent is shared with `write`.
- **Today:** the phone shows the tab's group empty: `Expected: ['Launch: om/x']`, `Actual: ['Launch: ']`.
- **Where it stops:** `mobile/lib/api/api_client.dart:113-120` reads only `machines` from `/api/machines`. The phone never reads `/api/harness-shares`, so the owner's computer and agent never arrive.
- **What the user sees:** the tab shows as a dimmed, empty chip and group, the same as "owner asleep".

### What the phone reads, and from where

Every read is one the desktop already uses. No new route, no backend change.

1. **The tab:** its id, name and pane order, from `GET /api/desk`. The phone already reads this today.
   - The desktop places the shared tab on the account's desk (`desktop/lib/agent_messages/shared_tab_placement.dart`). The phone never writes a derived tab (`mobile/lib/state/phone_desk.dart:17-28`).
2. **The owner's computer, its shared agents and each grant:** from `GET /api/harness-shares` (`backend/src/routes/harnessShares.ts:94-120`), as the desktop reads it (`desktop/lib/api/api_client.dart:794`).
   - Each row has the machine (id, name, owner name, `status`) and its shares: grant id, agent id, name, engine, the owner's public key, expiry and `permission`.
   - The phone builds that machine's agents from the grants, as the desktop does (`desktop/lib/state/app_state.dart:9869-9891`).
   - The phone's `Machine` gains the desktop's shared fields (`ownerName`, `shares`; `shared` it has).
3. **The terminal:** through one of the account's own computers, as the Desktop's native app does (below). The phone
   needs no roster (`agent_messages` `shares`): the placed tab plus the share rows hold all it shows.

### How the terminal reaches it: one path, through the account's own computer

**The Desktop's native app** never dials the owner. Each shared pane opens its own local socket to this computer's
daemon and binds it to the share:
- `desktop/lib/sharing/shared_harness_panel.dart:136-143` dials `/api/local-ws`; `:179-199` builds its `WsConn` with
  `observerShareId` and no relay codec when `viewer == null`; `desktop/lib/ws/ws_conn.dart:653-662` sends
  `machine_select {machineId, shareId}`.
- The daemon hands the socket to its Share relay: `cli/src/localWsServer.ts:395-408` → `core/api.ts:2122`
  (`acquireShare`) → `core/gatewayLink.ts:373` → `gateway/gatewayProcess.ts:140` → `gateway/share.ts:18-29` →
  `sharing/relay.ts:89-94`, which dials `/api/observer-ws?share=` with the account's own token and runs the observer
  handshake. Watching and typing both ride it (`relay.ts:276-303`).
- Only the viewer build (no daemon) dials `/api/observer-ws` itself (`ws_conn.dart:211`, `:584-591`), and it stays read
  only (`shared_harness_panel.dart:107-112`).

**The phone** does the same through one of the account's own computers (Decision 4):
- It opens one more `/api/web-ws` connection to that computer, as it reaches its own agents (`mobile/lib/ws/ws_conn.dart:380-390`,
  `:473-477`), with the backend's existing `relayIsolation` and `offline: 'refuse'` (`backend/src/lib/webWs.ts:599-600`,
  `:475`, `:484-486`), so it hears only what is addressed to it and an offline computer is refused at once.
- The connection's own end-to-end session (`mobile/lib/ws/relay_codec.dart:48-50`, a fresh one per connection; the
  daemon keeps sessions per connection, `cli/src/lib/e2ee/manager.ts:934-948`) carries one new frame,
  `shared_window_open {machineId, shareId}`. Its answer, `shared_window_open_result {readOnly}` or `{error}`, and
  `shared_window_closed {code}` are the only other new frames.
- On that computer, the gateway reads the phone's frames before the core does (`cli/src/gateway/gateway.ts:597-707`).
  A sharing component class hands that connection to the same Share relay the local socket uses, and from then on
  none of the connection's frames or bytes reach the core (`gateway.ts:707`, `:584`). The relay, its refusals, its
  pieces and pacing are used as they are.
- Code: `cli/src/sharing/remoteWindows.ts` (new), hooks in `cli/src/gateway/gateway.ts`, wiring in
  `cli/src/gateway/start.ts`. The gateway is a process of its own (`cli/AGENTS.md`, "The processes"), and no file in
  `cli/src/architecture.coreFiles.txt` changes.
- The backend needs nothing: it forwards a frame type it does not know (`webWs.ts`, outside the `__`, `terminal_`,
  `p2p_` and browser namespaces), and sends any targeted frame back (`backend/src/lib/adapterWs.ts:595`). An older
  daemon answers the open `UNSUPPORTED` (`cli/src/backendSocket.ts:1427-1429`).

**Which computer:** the first of the account's own computers that is online, linked to the phone, not shared with the
account by another, and not a team computer, in the machine list's order. One that refuses (`UNSUPPORTED`,
`NOT_ALLOWED`, `BUSY`, a refused select, a stopped connection, offline) is passed over for the next. Any other answer,
or none in 30 s (the computer's relay waits its own 15 s for an owner already offline, after its share-list read),
means the owner is away on that computer: the phone asks it again after 1 to 30 s, after no answer on a fresh connection
(that computer carries one window a connection, and its first open may still run). The person is not asked which.

**Why one path, not watching straight from `/api/observer-ws`:**
- It is the Desktop's: the native app watches through its daemon too (above). The direct route is the viewer build's,
  and read only.
- A grant switched between read and write changes nothing but the relay's word: no second socket, codec or handshake
  to switch to.
- The phone gets no observer crypto of its own. The direct route would have needed a Dart port of the observer codec
  and its test vectors, a second implementation on a security path.
- Cost: the phone needs one of the account's computers on to watch as well as to type. A member's tab exists only once
  a desktop placed it (Decision 2), so a member has one.

### When none of the account's computers can carry it

The shared agent still shows in Find and Home by its owner's computer. Its page shows a cover saying no computer of the
account is on, and opens by itself when one comes back (on the machine list's push or the app coming forward; no
poll). The words are an open question in the plan.

### How grants reach it, and what each allows

The `permission` on each share row, and the carrying computer's relay, decide what the phone shows. The phone decides
nothing.

- A tab alone always gives `read` (`cli/src/sharing/grants.ts:38-40`).
- `write` comes only from the owner's own "Can control" invitation for that harness (`grants.ts:120-128`).
- **Enforcement stays where it is, three times over, with the phone behind the account's own computer:**
  - the carrying computer's relay sends input only for a write share whose owner reads it (`relay.ts:98-101`,
    `:166-167`), refuses a take as `VIEW_ONLY` and drops a read share's keystrokes (`relay.ts:280-293`);
  - the backend drops a view-only send (`backend/src/lib/observerWs.ts:123-133`), tested in `observerWs.test.ts:235`;
  - the owner's daemon answers `VIEW_ONLY` (`cli/src/sharing/owner.ts:268-276`), tested in `owner.spec.ts:582`
    "refuses input from read, link and derived grants".
- **The account's own computer widens nothing:**
  - it opens a share window only for the account's own app: a `web` session whose paired key is not a shared machine's
    (`gateway.ts:217-221`). A guest of that computer, a device, a P2P frame: `NOT_ALLOWED`;
  - it opens only a share its own account holds: the relay looks the share up in that account's list and signs in
    with that account's token (`relay.ts:311-326`, `gateway/start.ts:280-284`);
  - the phone reaches only its own account's computers: the backend refuses a machine that is neither the person's nor
    shared with them (`webWs.ts:430-443`), and a shared one's daemon refuses the guest (above).
- No change to grants, to `cli/src/core/`, or to the backend.

**What another account's agent offers.** The phone follows the Desktop's native app exactly, with its labels (Decision
1). Desktop files, under `desktop/lib/`: panel `sharing/shared_harness_panel.dart`, bar `sharing/shared_harness_bar.dart`,
tp `widgets/terminal_panel.dart`, ts `terminal/terminal_session.dart`, grid `widgets/pane_grid.dart`, app
`state/app_state.dart`, sw `screens/swarm_screen.dart`. "Controlling": the session holds the owner's terminal
(ts:455-459). Read and write are decided at panel:109-112: write only for a `write` grant whose carrying daemon did not
answer read (`connected.readOnly`, panel:236-240) and whose owner did not take write back (`WRITE_REMOVED`,
panel:226-229, 382-386).

| Control | `read` | `write` | Desktop, deciding line |
|---|---|---|---|
| `View only` label | shown | hidden (shown again once the relay answers read) | bar:190, panel:465 |
| Name; `<engine> · <owner>` | shown | shown | panel:419-427, bar:142-166 |
| Status: `Live`, `Reconnecting`, `Not running`, `Sharing ended`; notices `The owner’s harness isn’t running right now. This view reconnects when it starts again.`, `Access removed`; in the terminal `Waiting for the owner to reconnect.` | shown | shown | bar:9-33, panel:29-30, 257, 433-440 |
| Type into the terminal (the phone: its input dock and key bar) | none: keys go nowhere | only while controlling; while watching a typed key is not sent and the line says `Keys are ignored — tap here to take control.` | tp:2248-2260, 2729-2730, 4304-4316; ts:1571-1572; panel:156-162 |
| Take control | none | while watching or taken over: `Nobody controls this terminal`, `Another app took control of this terminal` or `<name> took control of this terminal`, with `Typing is paused. Tap here to take control.`; a tap in the terminal or ⏎ takes; arriving, a reconnect and a scroll never take | tp:965-974, 1040-1051, 2252-2255, 2671-2677, 2785-2810, 4290-4316; panel:151-154, 249 |
| Release control | none | none | panel:167, 388-399 |
| Stop, Interrupt (button, row, anything labelled Stop) | none | none | bar:196-223; sw:3085, 7385-7396 |
| Esc, ⌃C | nothing sent | plain keys, typed while controlling (the phone: key bar `esc`, `^C`) | tp:2227-2230, 2316; ts:1572 |
| Stop this harness, Stop after it finishes, Delete (`agent_close`) | none | none | app:3517, 3609, 12418-12419; sw:7373-7381 |
| Answer a question | none (no buttons, band or ring) | by typing only, while controlling; no answer buttons or bands | app:11865, 22500-22530; panel:230-231 |
| Paste text (the phone: `paste` key, `Paste from clipboard`, long press) | nothing | while controlling | tp:2081-2087, 2111-2115, 2753; ts:1299-1300 |
| Paste an image | nothing | while controlling (Desktop): **flagged**, plan Open question 2 | tp:2125-2174 |
| Attach a file or image (Desktop: `Drop to attach`; the phone: `Choose from library`, `Take a photo`, `Choose a file`) | none | while controlling (Desktop): **flagged**, plan Open question 2 | panel:500-505; grid:2143-2146, 2315-2321, 3037 |
| Voice (mic, "or say it") | none | none | `state/task_route.dart:104-109`; app:21842 |
| Composer, Chat UI | none | none | panel:514-524 |
| Resize | no size sent | sent only while controlling | tp:2720-2721; ts:1780-1781, 1804 |
| Scroll | this screen's scrollback | scrollback; reaches a full-screen program only while controlling | ts:1572, 1857 |
| Copy a selection | yes | yes | tp:1927-1944, 2706-2707 |
| Find in terminal, Copy last reply | none | none | tp:2575; panel:520; app:19400-19406 |
| Rename, Model, Fork, Clone, Restart, Change agent | none | none (the Desktop's agent picker refuses: `Shared harnesses are view-only.`) | panel:520; sw:6571-6577, 7385-7399; app:16274-16275, 17366-17367 |
| Branches and pull requests | none on the phone: the Desktop's command is there but its read always fails | same | app:9870-9878, 12418-12419; sw:7338-7339 |
| Close the pane here (`Close shared harness`) | none on the phone: it never writes a derived tab | same | bar:96-102; grid:2285-2292 |
| `Retry` (ended, grant still listed) | shown | shown | panel:463-464; bar:213-216 |
| `Remove` (grant gone) | none on the phone: a desk write | same | panel:464 |
| `Comments` ⇄ `Watch`; live viewer `Terminal` / `Viewer` | Desktop shows them: **flagged**, plan Open question 3 | same | bar:199-221; panel:451, 458-462; `sharing/harness_comments.dart:93, 345-386` |
| Share | none (the Desktop's is disabled: `Only the owner can share this harness`) | same | sw:7342-7350 |

### Dimmed while the owner sleeps

- The tab, its group and its agents stay.
- When the share row's machine `status` is not `running`, its agents show offline, as the phone shows its own offline computers. The chip dims by the phone's existing rule (`desk_tab_filter_bar.dart:35-37`).
- Freshness follows the phone's machine list: on start and refresh, on the account's push and its 15-minute read. There is no new poll.
- An open agent whose owner goes away shows the Desktop's status and lines (table above).

### What it caches

- **Memory only:** share rows and the owner's computer, never the on-disk machine cache (`mobile/lib/core/machine_cache.dart`). Another account's machine and agent names are not written to the phone's disk.
- **Ids may be kept:** the shared agent's machine id and agent id, and #5593's kept tab id, in the phone's state file (Decision 5). Never a name.
- **Cost:** after a cold start, the tab shows as loading until the first read returns (Decisions 3, 6).
- **Sign-out:** clears them with the rest of memory (`app_state.dart:2487-2505`). The desk is already cleared there.
- **Terminal screens:** observed screens are kept in memory only, never in the phone's on-disk kept screens
  (`KeptScreenStore`), and cleared at sign-out. No transcript is stored, on the phone or on the carrying computer.

### Who can see a shared tab's names and transcripts

- **Names** (tab, agents, the owner's name):
  - the backend, which holds them in plaintext already;
  - the owner;
  - the tab's accepted members, on each app they use.
  - The phone adds no new reader.
- **Terminal content:** end-to-end encrypted from the owner's daemon to the member's own computer (the relay opens it
  there, `relay.ts:184-205`, as for the Desktop), and again from that computer to the member's phone. The backend
  relays both legs and can read neither. The carrying computer is the member's own, the one the Desktop already uses;
  it logs fixed words and codes only, never a share id, the owner's machine id or a part of it, a name or content.
- **Sealed only:** on the window's connection the phone hears `shared_window_*`, `observer_share_changed`,
  `terminal_closed` and `terminal_error` only sealed by the carrying computer, which seals all it passes on of a window;
  in the clear they are the relay's, and dropped. Only an open's refusal is still heard in the clear, from a daemon
  before share windows (`mobile/lib/ws/ws_conn.dart` `_sealedOnly`, `_isolatedSealedOnly`).
- **An owner's flood:** what the owner sends a window leaves by the carrying computer's own backend link, so each
  window passes on only its share of that link's budgets (Bounds), and the member's own remote terminals keep theirs.

### Bounds

| Bound | Limit | Where |
|---|---|---|
| Share rows read | at most 1,000 | `harnessShares.ts:96` |
| Harnesses per tab | 32 | `cli/src/messages/roster.ts:16` |
| Members per tab | 8 | `cli/src/messages/roster.ts:16` |
| Panes per desk tab | 20 | `desk_sync.dart:24` |
| Observers per harness | 100 | `owner.ts:235` |
| Share windows a phone holds | 1 per attached shared pane, at most 4; a shared agent is never warmed | new, the phone |
| Shares reads on an owner's word (`observer_share_changed`) | 1 a minute per owner's computer, at once; words past it read once at the minute's end, so control given back still reopens the pane as write; one log line a held-back minute, no names or ids | new, the phone (`app_state.dart` `_sharedShareChanged`); the carrying computer reads once a window (`relay.ts:126-127`), windows told at once sharing one read (`relay.ts:339-342`) |
| Share windows one computer carries for remote apps | 1 per connection, at most 16 | new, `remoteWindows.ts` |
| End-to-end sessions one computer holds | 64, every remote app together | `manager.ts:93`, unchanged |
| Relay budget of a window's output | the carrying computer's per-minute terminal budgets on its backend link, shared with the member's own remote terminals there | `backend/src/lib/terminalRelay.ts:70`, unchanged |
| What one window passes on from the owner | 1/32 of each of those budgets in any minute the link counts, so 1/64 a minute of the window's own, whose start is not the link's: each frame in the budget the link counts it in and measured as the link measures it, sealed (`adapterWs.ts`): JSON and binary keyframes together 9 and 1 MiB, JSON and binary output together 7,500 frames and 8 MiB (one of the link's busy streams), syncs 18, every other JSON frame together 9 and 1 MiB; an upload's progress only for a chunk the app sent, 9 and 1 MiB, from a bucket of 5 filled one each 15 s, at most one each 3 s but an upload's last, which goes at once while the bucket holds one, so at most 9 in any 60 s: what the owner says meanwhile is held, the newest alone, and goes as the next is due (one timer a window, only while one is held); each says every byte written so far, and the phone keeps 24 chunks ahead of it on a shared agent (`terminal_binary.dart` `terminalGuestUploadWindowBytes`; 4 on its own), 192 of the 256 pieces the Share relay holds before it refuses input (`relay.ts`), so a 20 MiB upload, 80 chunks of 256 KiB, takes 5 progress frames and 10,963 ms through a window, as with no cap, at the relay's 60 pieces a second (100 ms round trip; 133 s when paced one each 6,667 ms), the phone waiting at most 3 s for a progress, and 15 s once the bucket is spent, under its 30 s give-up; a held progress still goes after the upload's last progress or its paste's result, and is let go at an error that ends it, its stream's close, the phone's cancel or next begin, or the window's end; at most 80 chunks owed, one upload's, gone at its last progress, its paste's result, an error that ends it, its stream's close, the phone's cancel or next begin, or 30 s after its last chunk or progress passed on (the phone's give-up). Past it, dropped until the minute turns, one `[sharing] remote_window_capped <budget>` line a window a minute, no ids or names. 16 windows flooding leave the member's own terminals half of every budget, in frames and bytes, upload progress too | new, `remoteWindows.ts` `PER_MINUTE`, `PROGRESS_BURST`, `PROGRESS_GAP_MS`, `UPLOAD_OWED_MAX`, `UPLOAD_GIVE_UP_MS` |
| Input frame, pieces, pace, queue | 512 KiB, 32,832-byte pieces, 60 messages a second, 256 waiting | `relay.ts:51-59`, `input.ts:13-24`, unchanged |

- Reads happen on the existing triggers only.
- Known limit: link queueing or a clock jump can let 16 windows use 75% of a bucket in one backend minute, not 50%.

### Design (docs/feature-design-rules.md)

1. Growth: nothing is stored. A share window lives while its connection does; the connection leaving, its session
   dropping or the link going ends it (`drop`, `close`).
2. Concurrency: one window per connection; a connection's frames are handled in order (`gateway.ts` `enqueueDown`).
   A window that opens after its connection left is let go at once.
3. Read cost: no new read. Each window open reads the carrying computer's share list at most once a minute
   (`relay.ts:36`); the phone's shares read is Task 1's.
4. Scale: at 10x, a phone opening 40 shared panes holds 4 windows; a computer carrying 160 refuses past 16 with
   `BUSY`, and the phone tries the next computer. What warns first: the `[sharing] remote_window_refused BUSY` lines.
5. Compatibility: an older daemon answers `UNSUPPORTED` and the phone passes over it; an older phone never sends the
   open; the backend forwards both new frame types untouched; the Desktop is unchanged.
6. Migration and rollback: none stored. A rolled-back daemon answers `UNSUPPORTED`; a rolled-back phone shows the tab
   as today (dimmed, empty).
7. Audience: who may see what is the backend's (`observerWs.ts`, `harnessShares.ts`) and the owner's daemon's, as
   today; the carrying computer opens only for its own account's app and its own account's shares (above).
8. Identity: the observer socket runs as the member's own account, signed in on the member's own computer, never the
   owner's; a computer that is not the member's own refuses (`NOT_ALLOWED`) and the phone never offers one.
9. Failure: no computer on, or none new enough: the page's cover, reopening by itself. Owner away: `Reconnecting` and
   `Waiting for the owner to reconnect.`, reopening 1 s to 30 s. Share ended: `Sharing ended` or `Access removed`, no
   reopen. The carrying computer lost mid-stream: the next one carries it.
10. Platforms: the phone on iOS and Android; the carrying daemon on macOS, Linux and Windows, with no platform code.

### Open points as posted (settled below)

1. **Stop.** Settled by Decision 1: the Desktop's table above.
2. **Phone-only member.** The shared tab is placed on the desk by the member's desktop (or web) app, and the phone only reads it. A member who has never opened the desktop sees the shared agents in the phone's machine list but no tab group.
   - Having the phone place tabs too would be a second writer of the desk (the roster is reached through one of the member's own online computers).
   - I'd leave it out and list it under Found, not done.
3. **No disk cache** for another account's machines (above). This is my call.

### Evidence planned

- **Click-through test:** a Flutter test that clicks through, as a person does:
  - the shared tab's chip and group;
  - opening another account's agent through the account's own computer;
  - each row of the table above, for `write` and for `read`;
  - the no-computer cover;
  - dimmed while the owner is offline.
- **Refusal tests:** the carrying computer's (a guest, a device, a read share's keystroke), beside the backend's and
  the owner's, which stay.
- **Screenshots:** Android on an emulator here. iOS needs a MacbookPro slot, asked for through Leader01.
- **Local checks:** the receipt goes in the PR.
- **The real case:** the PR says only "no View only label on the Desktop (2026-12-17)" (Decision 10).

## Decisions

PO, via Leader01, 2026-12-17 (1-3, as amended by 1 below); leader's answers and Ken's correction, the same day (1, 4-12).

1. A tab alone is view-only; control comes only from the owner's "Can control" invitation (`write`). What each grant
   offers is the Desktop's, exactly, with its labels: the table above, read from the Desktop's native code. There is
   no Stop or Interrupt control for another account's agent; Esc and ⌃C are keys typed while controlling. This
   replaces "Type, answer and Stop" and "Stop is Esc" (Ken's correction).
2. A phone-only member (no desktop or web app ever placed the tab) gets no tab group: listed under Found, not done in the PR.
3. No disk cache of another account's machines or agents. After a cold start, Find may reopen on a shared tab (with #5593, which keeps the picked tab) and sit empty until the first `/api/harness-shares` read returns: show it as loading, the way the phone shows its own agents before the list arrives. Not dimmed or asleep, so it does not read as the owner being gone.
4. One path, the Desktop native's: watching and typing go through one of the account's own computers, whose Share
   relay carries them. No Dart port of the relay. What that computer adds is a sharing component, never the core.
5. Ids on disk are allowed: machine id, agent id and the kept tab id, in the phone's state file. Never names.
6. A failed first shares read ends the loading, and the tab then dims as today.
7. `write` follows the Desktop: keys, typed text, paste, image paste and file attach, with the Desktop's limits, only
   while controlling. Voice stays off, as on the Desktop (leader, 2026-12-17, replacing the earlier keys-text-paste answer).
8. Another account's machine stays out of Settings ▸ Computers, Profile and New's chooser. Its agents show in Find and
   Home only.
9. The real check is on Ken's own phone against the real PM agent, after the release; none against production before
   merge.
10. Ken holds `write` on the openharness-pm tab's PM agent. The PR says exactly "no View only label on the Desktop
    (2026-12-17)", and nothing else about that header: no account names or emails.
11. The gallery draws no phone screens: only the design doc's Phone section changes.
12. The Chat UI stays off for shared agents, as the Desktop has none.
13. None of the account's own computers on (or none can carry the share): the tab and its agents still show; opening
    one shows the phone's existing offline state plus one short line that one of your computers must be on. No new
    poll: it opens again only on the phone's existing triggers (leader, 2026-12-17).
14. Comments and the live viewer stay out unless the phone already has them for its own agents: Found, not done
    (leader, 2026-12-17).

## Constraints

- Nothing in `cli/src/core/`, and no file of `cli/src/architecture.coreFiles.txt`. A needed change to grants enforcement: stop and ask on the issue.
- One path: the Desktop native's, through the account's own computer. No backend change; the only new frames are the three above.
- #5593 (phone Find keeps the picked tab, shared with Home, desktop order) changes the same phone tab code and lands first: tasks touching Find/Home tab code build on it once it is on main.
- Platforms: iOS and Android; the carrying daemon on macOS, Linux and Windows. Mac Studio, `HARNESS_TEST_WORKERS=4`; Android emulator here; iOS screenshots need a MacbookPro slot (ask Leader01).
