# Agent Messages: status by push, replies to the asker only, a waiting message ends (#5299): implementation plan

> **For agentic workers:** run this plan by [docs/joining/phases.md phase 3](../joining/phases.md): one implementer per
> task, test first, from the queue. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A receiver pushes each delivery status change to the sender, the relay gives each reply only to the client
that asked, and a waiting message fails `EXPIRED` at 7 days, so an idle Desktop stops getting about 240
`agent_messages_result` frames an hour.

**Architecture:** Two areas that share no file. (1) In the gateway's relay pool (`cli/src/lib/remoteRelay.ts`), a
bounded per-entry map records each client's request id and reply types, and the pool's fan-out routes a matching reply
to that client alone. (2) In the messages service (`cli/src/messages/`), a receiver batches its status changes and
pushes them (`status_changed`, an action inside `agent_messages`). A sender asks once at wake and then every 15 minutes
a peer that pushes, or every 15 s one that does not. The mailbox and the outbox end what waited 7 days. One small class
in `lib/` writes both areas' hourly count lines.

**Tech stack:** TypeScript (the daemon's gateway and messages service), vitest, the CLI's fake-backend e2e harness
(`cli/e2e/harness/fleet.ts`).

**Spec:** [2026-12-14-messages-status-push-design.md](2026-12-14-messages-status-push-design.md). Read it with this plan.

**Main checkout:** `/Users/macstudio5/harnesses/openharness-wt/messages-status-push`, branch
`fix/5299-messages-status-push`, base `origin/main` `dbaf535991`.

## Global constraints

- **The core does not change.** No file in `cli/src/architecture.coreFiles.txt` changes, and no new frame type is
  added: the push is an action inside `agent_messages`. `cli/src/lib/relayFrames.ts` is a core file. It is imported
  (`rpcResultType`, `PLATE_RESULT`) and never edited.
- **New specs import no core file directly.** A spec that imports one joins `architecture.coreSpecs.txt`, and
  `src/testing/coreSpecs.spec.ts` fails until `npx tsx scripts/gen-core-specs.ts` is run. So `replyRoutes.spec.ts`
  asserts reply types as literals, not through `relayFrames.ts`.
- **The messages service runs in the edge host.** The new `messages/` modules import only `messages/` and `lib/` files
  the service already loads, and no zod (`cli/src/leanEntry.spec.ts`).
- **Values, from the spec:** at most 1,024 reply records per relay entry, dropped at 10 minutes. A push batch waits
  1 s and holds at most 200 statuses, and a sender reads at most 200 from one push. A sender that refuses a push
  (`UNKNOWN_ACTION`) gets none for 1 hour. The safety ask (`REMOTE_SAFETY_MS`) is every 15 minutes, and an older
  peer's ask (`REMOTE_STATUS_MS`) every 15 s. The bound is 7 days (`LIMITS.expiry`), and asks keep their cap of 200
  ids per machine. Codes: `EXPIRED` is new; `FILE_EXPIRED` and its wording stay as they are.
- **Copy, verbatim:**
  - `Not delivered in 7 days: <why it waited>`
  - `Waiting on <machine>; its Harness is too old to end this message. Update it.`
  - `Not delivered: <machine> no longer holds it` (see open question 1).
- **Measures and logs carry counts only:** no ids, names, reasons or text.
- **Tests:** at most 4 workers per run (`--maxWorkers=4`). Fake timers, no fixed sleeps. Never the everyday daemon
  (port 18473), the real home or the real tmux server.
- **Commits** carry the `Harness-Agent` trailer the implementer's brief names: the red test first, then the code. Never
  push.
- **Platforms:** the daemon on macOS, Linux and Windows. No platform code. The Desktop, the TUI and the phone do not
  change.

## Decisions this plan makes (the spec's "Left to the planner")

1. **Where things live.**
   - `lib/hourlyCounts.ts` (new): the hourly count line, shared by the gateway and the messages service.
   - `lib/replyRoutes.ts` (new): the relay's reply map.
   - `messages/statusPush.ts` (new): the 1 s batch and the hour-long refusal.
   - `messages/statusAsks.ts` (new): the pushing set and each machine's ask clocks. `REMOTE_STATUS_MS` moves here from
     `service.ts`, beside `REMOTE_SAFETY_MS`, and its importers change.
2. **The hourly line needs no timer.** The first count an hour or more after the last line writes that line first. The
   line covers the minutes since the last one (`mins=`). None is written when every count was 0.
3. **`<why it waited>`** is the waiting reason's first clause, up to its first `: `. The spec's example "that machine is
   away" is the outbox reason `that machine is away: it is handed over once it is back` cut at that point. With no
   reason, the line is just `Not delivered in 7 days`. One helper, `expiredReason()` in `model.ts`, writes it.
4. **The mailbox reports `EXPIRED` in the status it hands on** (`changed`), not on the stored `LocalDelivery`. So no
   stored field is new (spec checklist 6).
5. **The sender's outbox expiry fails only recipients still `queued`.** A push may already have said `delivered` while
   a lost `deliver` answer kept the message in the outbox (Review focus 3).
6. **The pushing set follows each machine's latest `deliver` or `status` answer.** `pushes: true` adds the machine, and
   an answer without it removes it, so a downgraded peer goes back to the 15 s ask. A machine that leaves the directory
   is forgotten (`forgetLeft`).
7. **Ask clocks are per machine, not per route.** `remoteStatus` calls `due()` once a machine, over all its routes, and
   then asks each route about its share of the due ids. An answer restarts that machine's clocks. So after a hand-over
   to a pushing peer, the next ask comes 15 minutes later.
8. **The wake ask** is set whenever the service wakes (start, sign-in, Agent Messages on again). It runs at the next
   tick at which the directory has been read.
9. **`status_changed` from an asker with no machine** is refused `NOT_YOURS` and counted, as `fromAsker` refuses and
   counts. Statuses past the first 200 of one push are not read.
10. **The receiver's push takes the route `deliver` takes:** `route(senderMachine, message)`. `'relay'` goes by
    `rpc(at(machineId), …, 10_000)`, `{ tab }` by `askTab(tab, …, 10_000)`, and anything else is not pushed.
    `UNKNOWN_ACTION` counts as refused; any other error is a failed push.
11. **`<machine>` in copy:** a machine of this account by `machineName(machineId)`; another account's as
    `<owner>'s computer` (`${accountName(machineId)}'s computer`), as `tabReason` and the file push already name it.
12. **Relay counts:** `routed`, `unrecorded`, `gone` and `evicted`. `unrecorded` is a reply-shaped frame (`*_result`,
    `pair_plate`, `terminal_ready`, `terminal_error`) whose string `requestId` has no record. The window pool and its
    background pools share one set of counts, so the gateway writes one line.

## Review focus

Five inputs that no task's main tests exercise, most likely to bite first. Each one's test is in the task named.

1. **A request answered by two frames of its reply type.** The first goes to the asker and takes the record. The second
   goes to every client, as today: never lost (Task 3).
2. **A client that reconnects with a request in flight** (a Desktop reconnect inside the linger). The late reply to its
   old request is dropped. Its new requests route to it. The Desktop fails its pending requests when the socket closes
   (`ws_conn.dart` `_rejectPending`), so nothing waits on that reply (Task 3).
3. **A delivered status that reaches the sender while the message still waits in its outbox** (its `deliver` answer
   was lost). At 7 days it stays `delivered` and leaves the outbox. It never shows `EXPIRED` (Task 10).
4. **A push the sender never answers** (its computer dropped off mid-push). After 10 s it is one failed push: nothing
   thrown, not counted as sent, not tried again. The sender's next ask brings the statuses (Task 8).
5. **A sender that restarts.** Its pushing set is empty. Its first look asks every machine with waiting messages once,
   counted `asks_wake`. A pushing answer then moves that machine to the 15-minute ask (Task 9).

## Tasks at a glance

| Task | What | Depends on | Never at once with (shared files) | Effort |
|---|---|---|---|---|
| 1 | `lib/hourlyCounts.ts`: the hourly count line | — | — | medium |
| 2 | `lib/replyRoutes.ts`: the relay's reply map | 1 | — | high |
| 3 | Relay: each reply to the client that asked (and the end to end) | 2 | — | xhigh |
| 4 | Mailbox: a delivery waiting 7 days fails `EXPIRED`; the copy | — | — | xhigh |
| 5 | Service: `status` answers only the asker's messages; statuses apply only to this machine's | — | 7–11 | xhigh |
| 6 | `messages/statusPush.ts`: the 1 s batch and the refusal hour | — | — | high |
| 7 | Service: the sender takes `status_changed` | 1, 5, 6 | 5, 8–11 | xhigh |
| 8 | Service: the receiver pushes, and says `pushes` | 4, 6, 7 | 5, 7, 9–11 | xhigh |
| 9 | Service: the asks (wake, 15 minutes, 15 s) and the 7-day "Update it" | 4, 8 | 5, 7, 8, 10, 11 | high |
| 10 | Service: the sender ends a text message still in its outbox at 7 days | 4, 7 | 5, 7–9, 11 | high |
| 11 | Service: an id this receiver does not hold is answered `EXPIRED` (waits on open question 1) | 5 | 5, 7–10 | xhigh |

**Shared files.** Tasks 5 and 7 to 11 all change `cli/src/messages/service.ts` and `service.spec.ts`, so only one of
them runs at a time. Phase 3's rule picks among the ready ones: first the one the most tasks depend on, then plan
order. Most of their other shared files are covered by a dependency too:
- `service.sharedTabs.spec.ts`: 7, 8, 11;
- `service.files.spec.ts`: 8, 9, 10;
- `sharedTabs.integration.spec.ts`: 8, 9;
- `model.ts`: 4, 10;
- `docs/design/2026-10-10-agent-messages.md`: 4, 9.

Whichever lands second starts from the head and keeps the first one's changes, the `pushes: true` answers among them.

**Ready at the start:** 1, 4, 5 and 6. **Longest chain:** four tasks, 5 → 7 → 8 → 9 (also from 1 or 6 through 7). The
relay's chain is 1 → 2 → 3.

---

### Task 1: `lib/hourlyCounts.ts`, the hourly count line

**Files:**
- Create: `cli/src/lib/hourlyCounts.ts`, `cli/src/lib/hourlyCounts.spec.ts`.

**Interfaces:**
- Produces:
  ```ts
  export const HOUR_MS = 60 * 60_000
  export class HourlyCounts<K extends string> {
    constructor(prefix: string, kinds: readonly K[], now: () => number, log?: (line: string) => void) // log: console.log
    /** One more of `kind`. The first count HOUR_MS or more after the last line (or the start) first writes the line for
     *  the counts so far, unless every one was 0, and starts again from 0. */
    count(kind: K, n?: number): void
  }
  ```
  The line is `${prefix} · mins=<whole minutes since the last line> · k1=<n> k2=<n> …`, with `kinds` in order.

- [ ] **Step 1: Write the failing tests** in `hourlyCounts.spec.ts`:
  - `writes nothing within the hour, then the hour's counts once`. Make it with
    `prefix '[x] hour'`, `kinds ['a', 'b']` and a clock at 0. Count `a` twice, then `b` at 59 min: nothing is logged.
    Count `a` at 61 min. The log holds exactly `['[x] hour · mins=61 · a=2 b=1']`. The next line, an hour later,
    starts from `a=1`.
  - `writes no line for an hour of zeros`. With no counts, `count('a')` at 3 h logs nothing. That count is in the next
    line.
- [ ] **Step 2: Run and see it fail.** `cd cli && npx vitest run src/lib/hourlyCounts.spec.ts --maxWorkers=4`.
  Expected: FAIL, the module is not found.
- [ ] **Step 3: Implement** `HourlyCounts` as above: a `Map<K, number>` and the time of the last line.
- [ ] **Step 4: Run and see it pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit** the test, then the code.

### Task 2: `lib/replyRoutes.ts`, the relay's reply map

**Files:**
- Create: `cli/src/lib/replyRoutes.ts`, `cli/src/lib/replyRoutes.spec.ts`. The spec imports only `./replyRoutes.js`
  and `./hourlyCounts.js`.

**Interfaces:**
- Consumes: `HourlyCounts` (Task 1); `rpcResultType` and `PLATE_RESULT` from `./relayFrames.js` (unchanged).
- Produces:
  ```ts
  export const REPLY_RECORDS_MAX = 1_024
  export const REPLY_RECORD_AGE_MS = 10 * 60_000
  export type ReplyCount = 'routed' | 'unrecorded' | 'gone' | 'evicted'
  export const REPLY_COUNTS: readonly ReplyCount[]          // in that order; the line's prefix is '[relay] replies hour'
  export type ReplyRoute<C> = { kind: 'to'; clients: C[] } | { kind: 'drop' } | { kind: 'all' }
  export class ReplyRoutes<C> {
    constructor(counts: HourlyCounts<ReplyCount>, now: () => number)
    /** `client` sent a `type` request carrying `requestId`. Its reply types are rpcResultType(type), and for
     *  terminal_open also terminal_ready and terminal_error. Records 10 minutes old are dropped first, then the oldest
     *  past REPLY_RECORDS_MAX, each one counted `evicted`. The same id again adds the client and moves the record to
     *  the newest. */
    record(client: C, type: string, requestId: string): void
    /** A frame from the machine. Of a recorded reply type for its id: 'to' the record's clients, or 'drop' when it
     *  has none left (counted routed / gone); the record goes either way. Anything else: 'all', the record kept; a
     *  reply-shaped frame with a string id and no record is counted unrecorded. */
    route(type: string, requestId: unknown): ReplyRoute<C>
    /** `client` left the entry (detached, or its socket refused a frame): out of every record. A record left with no
     *  client stays as "asker gone" until its reply, 10 minutes or the cap. */
    left(client: C): void
    get size(): number
  }
  ```

- [ ] **Step 1: Write the failing tests** in `replyRoutes.spec.ts` (clients are plain strings, and the clock is a
  variable):
  - `routes a reply to the client that asked, then forgets it`. After `record('a', 'agent_messages', 'r1')`,
    `route('agent_messages_result', 'r1')` is `{ kind: 'to', clients: ['a'] }`. Asked again, it is `{ kind: 'all' }`.
  - `answers a terminal open by terminal_ready or terminal_error, and the plate by pair_plate`. Use `terminal_open`
    with ids `t1` and `t2`, and `pair_plate_get` with id `p`.
  - `a frame of another type with a recorded id goes to every client and keeps the record`. After
    `record('tui', 'question_response', 'q')`, `route('commander_question_close', 'q')` is `all`, and
    `route('question_response_result', 'q')` is `to ['tui']`.
  - `two clients that sent one id both get its reply`: `to ['a', 'b']`.
  - `a reply whose asker left is dropped; one another client also asked goes to that one`. With only `a` on the
    record, after `left('a')` the route is `drop`. With `a` and `b`, after `left('a')` it is `to ['b']`.
  - `holds 1,024 records, the oldest dropped first`. Record 1,025 ids. The first id's reply routes `all`, and the
    second's `to`. A record at 10 minutes is dropped when the next is recorded, an asker-gone one too.
  - `counts each outcome`. In an hour, one `to`, one `drop`, one eviction, and an `x_result` with an unknown id. An
    `agent_created` with no id and a `commander_question_close` with an id count as nothing. After the hour, the line
    is `[relay] replies hour · mins=60 · routed=1 unrecorded=1 gone=1 evicted=1`.
- [ ] **Step 2: Run and see it fail.** `cd cli && npx vitest run src/lib/replyRoutes.spec.ts --maxWorkers=4`. Expected:
  FAIL, the module is not found.
- [ ] **Step 3: Implement** `ReplyRoutes` on one insertion-ordered `Map<string, { clients: Set<C>; types: Set<string>; at: number }>`.
  Every operation is O(1) amortized: the age sweep stops at the first young record.
- [ ] **Step 4: Run and see it pass.** Same command, and `npx vitest run src/testing/coreSpecs.spec.ts --maxWorkers=4`.
  Expected: PASS. The new spec is not a core spec.
- [ ] **Step 5: Commit** the test, then the code.

### Task 3: Relay, each reply to the client that asked

**Files:**
- Modify: `cli/src/lib/remoteRelay.ts`:
  - `Entry` gains `replies: ReplyRoutes<AttachedClient>`, made in `dial()`.
  - `RemoteRelayPoolOptions` gains `replyCounts?: HourlyCounts<ReplyCount>`. When it is absent the pool makes one with
    `this.now`, and `acquireIsolated` hands it to the background pools.
  - `sessionFor().send` records first thing, before the `AGENT_BROWSER_DOWN_TYPES` early return, when `client` is
    set and the payload's `requestId` is a string. An internal send (`client` null: `terminal_resync`) records nothing.
  - `bindAttached`'s `sendFrame` keeps the `DAEMON_LOCAL_ONLY_TYPES` drop first and then asks `entry.replies.route`:
    - `to`: only those clients still in `attached`;
    - `drop`: nobody, and the frame returns `true`;
    - `all`: today's fan-out.

    A client whose sink refuses a frame is removed as today, and `entry.replies.left(client)` runs too.
  - `sessionFor().detach` calls `entry.replies.left(client)`.
  - Update the comments on `bindAttached` and `Entry.attached`: a reply reaches only its asker.
- Test: `cli/src/lib/remoteRelay.spec.ts`. `fakeEntry()` gains `replies`. Add a new describe beside "shares one
  upstream between every local client".
- Test: `cli/src/lib/remoteRelayRestart.spec.ts`, which uses its real-E2EE fixture.
- Test: `cli/e2e/agentMessagesAccount.e2e.ts`: two real daemons over the fake backend and relay
  (`e2e/harness/fleet.ts`).

**Interfaces:**
- Consumes: `ReplyRoutes`, `ReplyCount`, `REPLY_COUNTS` (Task 2); `HourlyCounts` (Task 1).
- Produces: no new export. `RemoteRelayPoolOptions.replyCounts` is optional, and `gateway/start.ts` does not change.

- [ ] **Step 1: Write the failing tests.** In `remoteRelay.spec.ts`, describe
  `RemoteRelayPool gives each reply only to the client that asked (#5299)`, using `poolWithEntry()` and the `sink()`
  helpers:
  - `the privacy test: another client on the entry never reads a reply it did not ask for`. The Desktop `D` and the
    messages line `M` are attached. `M` sends `agent_messages` `{ action: 'status', requestId: 'm-1' }`. Then
    `entry.sink.sendFrame({ type: 'agent_messages_result', payload: { requestId: 'm-1', statuses: [] } })` reaches `M`.
    `D.sendFrame` was not called with it.
  - `a frame no one asked for (a push) still reaches every client`. `agent_created` and `machines_changed` reach both.
  - `each client kind still gets its own replies`. Each reaches its asker and no other client:
    - `D`'s `agents_list` `dsk_<32 hex>` gets its `agents_list_result`;
    - `D`'s `terminal_open` `term_1` gets `terminal_ready`; a second open, `term_2`, gets `terminal_error`;
    - `D`'s `agent_browser_open` `brw_1` (`entry.p2p` null) gets `agent_browser_open_result`;
    - the TUI `T`'s `question_response` with `requestId: 'q-1'` gets `question_response_result`, while
      `commander_question_close` `q-1` reaches `D` and `T` both;
    - `M`'s `agent_messages` gets `agent_messages_result`.
  - `a late reply to an asker that detached is dropped, never broadcast`. `M` sends `m-1` and then detaches. The reply
    reaches no one, and `D` is never called with it.
  - `a client dropped for refusing a frame loses its replies too`. `M`'s sink returns `false` on a push and is dropped.
    Its later reply to `m-1` reaches no one.
  - `a client that reconnects gets its new replies, not its old one's` (Review focus 2). `M` sends `m-1` and detaches.
    `M2` attaches and sends `m-2`. The reply to `m-1` reaches no one, and the reply to `m-2` reaches `M2` alone.
  - `a second frame of the reply type goes to every client` (Review focus 1). Two `agents_list_result` frames come for
    `dsk_1`: the first reaches `D` alone, and the second reaches `D` and `M`.
  - `an internal terminal_resync records nothing`. After a migration's `terminal_resync`
    (`(pool as any).sessionFor('m1', entry).send(...)`), `entry.replies.size` is 0.
  - `an entry that is replaced takes its records with it`. `D` sends `dsk_1`, then `pool.invalidate('m1')`. The next
    entry's `replies.size` is 0.
  - In the existing "keeps background (isolated) clients cheap" describe: a background pool shares the window pool's
    `replyCounts` (both pools' private `replyCounts` are the same object).

  In `remoteRelayRestart.spec.ts`, add
  `the viewer proxy's delayed agents_list_result reaches only the client that asked`. Two clients acquire with the
  fixture. One sends `agents_list` `{ requestId: 'mine' }`. That client's inbox gets `agents_list_result` `mine` (the
  proxy delivers it after rewriting it, through `entry.sink`), and the other inbox never holds it
  (`vi.waitFor` on the first, then assert on the second).

  In `agentMessagesAccount.e2e.ts`, a window on A watching B:
  - In `beforeAll`, open `watchingB = await LocalClient.connect(fleet.a.daemon, { machineId: fleet.b.machineId })`.
    This is the Desktop's case: a window on A selected onto B, on the relay entry A's messages service uses to reach B.
    Close it in `afterAll`.
  - In both cases of "a message across tabs and computers …", once the sender's log says delivered:
    - the frames `watchingB` got during the case hold no `agent_messages_result`. A→B carries A's `who` and `deliver`
      to B; B→A carries, once Task 8 lands, A's push to B. Their answers come down that entry.
    - `await watchingB.request('agents_list', {}, 30_000)` lists B's `builder`: its own replies still come.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/lib/remoteRelay.spec.ts src/lib/remoteRelayRestart.spec.ts --maxWorkers=4` and
  `npm run test:e2e -- e2e/agentMessagesAccount.e2e.ts`. If the run stops on a long `TMPDIR`, use `TMPDIR=/tmp`, as
  `vitest.e2e.config.ts` says. Expected: FAIL. Every client gets every reply, and `watchingB` holds the messages
  service's `agent_messages_result` frames.
- [ ] **Step 3: Implement** the wiring listed under Files.
- [ ] **Step 4: Run and see them pass.** The same commands, plus
  `npx vitest run src/lib/remoteRelayListed.spec.ts src/lib/remoteRelayRefusal.spec.ts src/lib/remoteViewerRelay.spec.ts --maxWorkers=4`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 4: Mailbox, a delivery waiting 7 days fails `EXPIRED`; the copy

**Files:**
- Modify: `cli/src/messages/model.ts`:
  - `LIMITS` gains `expiry: 7 * DAY` ("how long a message waits before it fails: `EXPIRED`, a file's
    `FILE_EXPIRED`"). `fileExpiry` stays until Task 10 removes it.
  - Add `expiredReason()`.
  - The `DeliveryState` comment: a message is queued until it is delivered or fails, at the latest at 7 days.
- Modify: `cli/src/messages/store.ts`, its header: a delivery waits until it is delivered or fails, at the latest
  `EXPIRED` at 7 days. A restart still must not lose one.
- Modify: `cli/src/messages/mailbox.ts`:
  - the header: "none expires" changes;
  - `fail(delivery, reason, code?)` passes `code` in the status it hands to `changed`;
  - `pump()` fails a delivery still queued `LIMITS.expiry` after `delivery.at`. That check comes after the hook-claim
    check and after the typed-attempt branch, so a delivery being typed is never ended;
  - `start()` does the same right after `takeBackAttempts()`.
- Modify: `docs/design/2026-10-10-agent-messages.md`:
  - "**It never expires** and is never dropped" becomes: it fails at 7 days (`EXPIRED`), saying why it waited, and is
    never dropped;
  - the limits table gains `| A message not delivered | 7 days | EXPIRED, with why it waited |` above the file row.
- Test: `cli/src/messages/mailbox.spec.ts`, `cli/src/messages/model.spec.ts`.

**Interfaces:**
- Produces:
  - `LIMITS.expiry: number`.
  - ```ts
    /** Why a message that waited LIMITS.expiry failed: "Not delivered in 7 days", and the first clause of why it waited
     *  (up to its first ': '), as the person read it then. */
    export function expiredReason(waited?: string): string
    ```
  - The mailbox's `changed(status)` for an expiry carries `state: 'failed'`, `code: 'EXPIRED'` and
    `reason: expiredReason(<the delivery's reason>)`.

- [ ] **Step 1: Write the failing tests.**
  - `model.spec.ts` › `says why a message waited when it expired`:
    - `expiredReason('its harness is stopped')` is `Not delivered in 7 days: its harness is stopped`;
    - `expiredReason('that machine is away: it is handed over once it is back')` is
      `Not delivered in 7 days: that machine is away`;
    - `expiredReason(undefined)` and `expiredReason('')` are `Not delivered in 7 days`.
  - `mailbox.spec.ts` › `fails a delivery still waiting 7 days after it took it, EXPIRED, and takes its inbox file`:
    - A typed attempt is refused `team_waiting_user` (reason `a dialog is open in its pane`), and the inbox file
      waits. `team_waiting_idle` is not used: its reason becomes `HOOKLESS_REASON` after `HOOKLESS_MS`.
    - Advance `LIMITS.expiry`, then pump. The delivery is `failed`. `statuses.at(-1)` matches
      `{ state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: a dialog is open in its pane' }`.
    - `inbox.waiting('%3', key)` is `false`.
  - `mailbox.spec.ts` › `says the stopped harness it waited on`. `setAgent(null)`, then 7 days. The reason is
    `Not delivered in 7 days: its harness is stopped`.
  - `mailbox.spec.ts` › `never ends a delivery while a typed attempt is in flight`. A fresh typed attempt starts at
    7 days less 1 ms. Advance 1 ms and pump: the delivery is still queued and `canWrite(attempt)` is `true`. After its
    attempt is refused (`team_waiting_user`), the next pump fails it `EXPIRED`.
  - `mailbox.spec.ts` › `ends at start what waited 7 days while it was stopped`. Seed the store with a queued delivery,
    `at` 7 days ago, its inbox file put. `start()` fails it `EXPIRED`, and the file is gone.
  - `mailbox.spec.ts` › `a delivery 1 ms short of 7 days keeps waiting`.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/mailbox.spec.ts src/messages/model.spec.ts --maxWorkers=4`. Expected: FAIL,
  `expiredReason` is not exported and nothing expires.
- [ ] **Step 3: Implement** the changes under Files.
- [ ] **Step 4: Run and see them pass.** Same command, plus `npx vitest run src/messages/store.spec.ts --maxWorkers=4`.
  Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code and copy.

### Task 5: Service, `status` answers only the asker's messages; statuses apply only to this machine's

**Files:**
- Modify: `cli/src/messages/service.ts`:
  - Add `sentBy()` beside `fromAsker`.
  - `statusOf(payload, from: string | undefined)` answers only for entries `sentBy(entry, from)`, and an empty answer
    when `from` is undefined.
  - The own-account `case 'status'` passes `asker.machine?.machineId`. The tab path already passes
    `ctx.from.machineId`.
  - `applyRemote` skips an entry not `sentBy(entry, self())`, and its comment says why: an unasked push needs the
    sender check.
- Test: `cli/src/messages/service.spec.ts`, in the describe "from the owner's other machines".

**Interfaces:**
- Produces:
  ```ts
  /** Whether `machineId` sent the entry's message: the one test of which statuses a machine is told or may set (the
   *  `status` answer, the push, applyRemote). */
  const sentBy = (entry: Entry, machineId: string | undefined): boolean => !!machineId && entry.message.from.machineId === machineId
  function statusOf(payload: Record<string, unknown>, from: string | undefined): Record<string, unknown>
  ```

- [ ] **Step 1: Write the failing tests** in `service.spec.ts`:
  - `answers what became of a message only to the machine that sent it`. `m2` hands over `m00000aa` to `api`. Asked by
    `OWNER_LAPTOP` (m2), the answer's `statuses` hold it. Asked by
    `{ local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } }`, `statuses` is `[]`. Asked by
    `{ local: false, owner: true }` (no machine), `statuses` is `[]`.
  - `takes a machine's word only for a message this machine sent`. This machine holds:
    - `m00000aa`, from `m2`'s `phone` to `api` (here) and `tablet` (on m2);
    - its own message to `phone`, handed over and queued.

    At the next status ask, the fake `rpc` answers for both: `{ messageId: 'm00000aa', agentId: 'tablet', state: 'failed' }`
    and the own message `delivered`. The history keeps `m00000aa`'s `tablet` status as it was, and shows the own
    message `delivered`.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/service.spec.ts -t "only to the machine that sent it|only for a message this machine sent" --maxWorkers=4`.
  Expected: FAIL. `m3` is told the status, and `tablet` becomes failed.
- [ ] **Step 3: Implement** the changes under Files.
- [ ] **Step 4: Run** all of `service.spec.ts`, `service.account.spec.ts` and `service.sharedTabs.spec.ts` with
  `--maxWorkers=4`. Expected: PASS. The shared-tab test "answers what became of messages only for those the asking
  machine sent" still passes.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 6: `messages/statusPush.ts`, the 1 s batch and the refusal hour

**Files:**
- Create: `cli/src/messages/statusPush.ts`, `cli/src/messages/statusPush.spec.ts`.

**Interfaces:**
- Consumes: `DeliveryStatus` from `./model.js`.
- Produces:
  ```ts
  export const PUSH_BATCH_MS = 1_000
  export const PUSH_MAX = 200
  export const PUSH_REFUSED_MS = 60 * 60_000
  export type PushResult = 'sent' | 'refused' | 'failed'
  export class StatusPush {
    constructor(deps: { send(machineId: string, statuses: DeliveryStatus[]): Promise<PushResult>; now(): number })
    /** A status of a message `machineId` sent changed here: it goes in that machine's next push, the last per
     *  (messageId, agentId) kept. Nothing is kept for a machine refusing pushes. One timer, PUSH_BATCH_MS, armed by
     *  the first change after a flush; at the flush each machine gets its statuses in pushes of at most PUSH_MAX, one
     *  after another. 'refused' stops pushes to that machine for PUSH_REFUSED_MS; 'failed' is not retried. */
    changed(machineId: string, status: DeliveryStatus): void
    /** Drops what waits and the timer: nothing is sent after. */
    stop(): void
  }
  ```

- [ ] **Step 1: Write the failing tests** in `statusPush.spec.ts` (`vi.useFakeTimers()`; `send` is a `vi.fn`):
  - `pushes a machine's changes once a second, one push per machine`. Two changes for `mA` and one for `mB` within
    999 ms send nothing. At 1,000 ms there is one send to `mA` with both, and one to `mB`.
  - `keeps only the last status of one recipient`. `queued` and then `delivered` for one id and agent send one status,
    `delivered`.
  - `sends 250 changes as 200 then 50`.
  - `a refusal stops pushes to that machine for an hour`. `send` resolves `'refused'`. Changes in the next 59 minutes
    send nothing. A change at 60 minutes is sent. Another machine is unaffected.
  - `a failed push is not tried again`. With `'failed'`, no further send happens without a new change.
  - `stop() sends nothing after`.
- [ ] **Step 2: Run and see it fail.** `cd cli && npx vitest run src/messages/statusPush.spec.ts --maxWorkers=4`.
  Expected: FAIL, the module is not found.
- [ ] **Step 3: Implement** as above. Its maps are bounded by this machine's deliveries (`LIMITS.waiting` waiting) and
  by the machines that sent them.
- [ ] **Step 4: Run and see it pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit** the test, then the code.

### Task 7: Service, the sender takes `status_changed`

**Files:**
- Modify: `cli/src/messages/service.ts`:
  - Make `counts = new HourlyCounts('[agent-messages] status hour', ['pushes_sent', 'pushes_received', 'pushes_refused', 'asks_wake', 'asks_safety', 'asks_older'], now)`.
  - Add `statusChanged()`.
  - Add `'status_changed'` to the remote-only list in `requests.agent_messages`, and add its `case`, with
    `asker.machine?.machineId`.
  - Add `case 'status_changed'` in `answerTab`, with `ctx.from.machineId`.
  - Update the header bullet that lists the requests.
- Test: `cli/src/messages/service.spec.ts`, `cli/src/messages/service.sharedTabs.spec.ts`.

**Interfaces:**
- Consumes: `sentBy` and `applyRemote`'s sender check (Task 5); `HourlyCounts` (Task 1); `PUSH_MAX` (Task 6).
- Produces:
  ```ts
  /** A receiver's push: `machineId` is the relay's record or the tab's stamp, never the payload's. At most PUSH_MAX
   *  statuses, through applyRemote. Answers { ok: true }; no machine: NOT_YOURS, counted as fromAsker counts it. */
  function statusChanged(payload: Record<string, unknown>, machineId: string | undefined): Record<string, unknown>
  ```
  The `counts` instance is used by Tasks 8 and 9.

- [ ] **Step 1: Write the failing tests.**
  - `service.spec.ts` › `takes a pushed status for its own message, from the machine holding the recipient`. This
    machine's message to `phone` is handed over. `ask({ action: 'status_changed', statuses: [{ messageId, agentId: 'phone', state: 'delivered', via: 'prompt' }] }, OWNER_LAPTOP)`
    answers `{ ok: true }`. The history shows `delivered`, `via: 'prompt'`, and the windows got `messages_changed`.
  - `service.spec.ts` › `a forged push changes nothing`. Each of these leaves the history and the windows as they were:
    - a push from `m2` for `m00000aa`, which `m2` sent here (another machine's message);
    - a push from `m3` for this machine's own message to `phone` on `m2`;
    - a local asker's push, answered `REMOTE_ONLY`;
    - a push from an asker with no machine, answered `NOT_YOURS`.
  - `service.spec.ts` › `reads at most 200 statuses of one push`. 201 statuses, each for a distinct message of this
    machine to `phone`. The first 200 change and the 201st does not.
  - `service.sharedTabs.spec.ts` (describe "messages across accounts, through a shared tab's relay") ›
    `takes Bob's pushed status for its message to his harness, cleaned, and nothing else`:
    - `memberOfTheirs()`; this machine sends to `api`; Bob takes it.
    - `bob.ask({ action: 'status_changed', statuses: [...] })` answers `{ ok: true }`. Its reason
      `'it left\u001b[2J the tab‮'` reads `'it left[2J the tab'`.
    - Statuses for `lead` (this machine's harness) and for `m0000zzz` change nothing.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts -t "push" --maxWorkers=4`.
  Expected: FAIL, `UNKNOWN_ACTION`.
- [ ] **Step 3: Implement** the changes under Files. Count `pushes_received` for each push taken.
- [ ] **Step 4: Run** both files whole with `--maxWorkers=4`. Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 8: Service, the receiver pushes, and says `pushes`

**Files:**
- Modify: `cli/src/messages/service.ts`:
  - Make `push = new StatusPush({ send: pushTo, now })`.
  - In `localChanged`, when `store.status(full)` changed, call `push.changed(entry.message.from.machineId, full)` for
    an entry not `sentBy(entry, self())`.
  - Add `pushTo()`.
  - `pushes: true` goes in both `deliver` answers (own and tab) and in `statusOf`'s answer.
  - `stop()` calls `push.stop()`.
- Test: `cli/src/messages/service.files.spec.ts`. In `describe('a file pushed to another machine of this account')`,
  `pair()` grows a text-message test.
- Test: `cli/src/messages/service.spec.ts`, `cli/src/messages/service.sharedTabs.spec.ts`,
  `cli/src/messages/service.account.spec.ts`. In these, the exact-shape `toEqual({ statuses: [...] })` answers gain
  `pushes: true`: 2, 13 and 15 of them today.
- Modify: `cli/src/messages/sharedTabs.integration.spec.ts`. In tests 2 and 3, the comments "Alice's next look asks
  Bob's daemon …" and "Bob's daemon asks at its next look …" now say the receiver's push brings it. Their `until`
  stays.

**Interfaces:**
- Consumes: `StatusPush`, `PUSH_MAX` (Task 6); `counts` (Task 7); the mailbox's `EXPIRED` status (Task 4); `route`,
  `rpc`, `at`, `askTab` (existing).
- Produces:
  ```ts
  /** One push to the machine that sent these messages, by the route its deliver came (decision 10). Counts
   *  pushes_sent / pushes_refused. */
  async function pushTo(machineId: string, statuses: DeliveryStatus[]): Promise<PushResult>
  ```
  Every `deliver` and `status` answer of this release carries `pushes: true`.

- [ ] **Step 1: Write the failing tests.**
  - `service.files.spec.ts` › `a status reaches the sender with no ask: the receiver pushes it`. In `pair()`:
    - `m1`'s `lead` sends text to `phone`, and it is handed over.
    - On `m2`, `phone` reads it (`p.m2.ask({ action: 'send', pane: '%1' })`, `harness send` alone).
    - `await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)`.
    - `phoneStatus(p, id)` matches `{ state: 'delivered', via: 'read' }`, and
      `p.requests.filter((r) => r.payload.action === 'status')` is `[]`.
    - The one `status_changed` request holds only that status.
  - `service.files.spec.ts` › `pushes a delivery the mailbox ends at 7 days, EXPIRED, with why it waited`. `phone`'s
    harness is stopped on `m2` (its `live` empty). Advance `LIMITS.expiry` and one pump. `m1` shows
    `{ state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: its harness is stopped' }` with no `status`
    request.
  - `service.spec.ts` › `an older sender refuses the push: none for an hour, and its asks are still answered, scoped`:
    - The fake `rpc` throws `new RefusedError('UNKNOWN_ACTION', '…')` for `status_changed`.
    - `m2` hands over `m00000aa`, and it is delivered: one `status_changed` call.
    - A second change within 59 minutes makes no call. `OWNER_LAPTOP`'s `status` ask still answers its statuses and
      `pushes: true`.
    - After 60 minutes a change is pushed again.
  - `service.spec.ts` › `says pushes in its deliver and status answers`.
  - `service.sharedTabs.spec.ts` › `pushes Bob the status of his message to this machine's harness, through the tab`.
    `bob.ask(fromBob('m00000b2'))`; the mailbox takes it for `lead` (`t.delivered` holds it). Advance `PUSH_BATCH_MS`.
    Then `bob.answer('status_changed', () => ({ ok: true }))` returns a request whose `statuses` equal `m00000b2`'s
    `lead` status as this machine's history shows it.
  - `service.sharedTabs.spec.ts` › `a push Bob never answers fails once, nothing thrown, and his next ask brings it`
    (Review focus 4). As above, but Bob does not answer. Advance `PUSH_BATCH_MS` and then 10 s:
    - no error escapes, and `pushes_sent` is not counted;
    - no second `status_changed` comes in the next minute;
    - `bob.ask({ action: 'status', ids: ['m00000b2'] })` answers the status.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/service.files.spec.ts src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts src/messages/service.account.spec.ts --maxWorkers=4`.
  Expected: FAIL. There is no push, and the answers lack `pushes`.
- [ ] **Step 3: Implement** the changes under Files, then update the exact-shape answers. Each one gains
  `pushes: true` and nothing else.
- [ ] **Step 4: Run** the same files and `src/messages/sharedTabs.integration.spec.ts` with `--maxWorkers=4`.
  Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 9: Service, the asks (wake, 15 minutes, 15 s) and the 7-day "Update it"

**Files:**
- Create: `cli/src/messages/statusAsks.ts`, `cli/src/messages/statusAsks.spec.ts`.
- Modify: `cli/src/messages/service.ts`:
  - Make `asks = new StatusAsks(now)`.
  - `remoteStatus()` groups waiting ids per machine, each with its message's `at` and its route. It calls
    `asks.due()` once per machine, then asks each route about the due ids it has (the last 200, as today). It counts
    `asks_wake`, `asks_safety` or `asks_older` once per ask sent.
  - A `deliver` answer (in `handOver` and in a file's `push`) and a `status` answer call
    `asks.answered(machineId, answer.pushes === true)`.
  - Add `let wakeAsk`. `wake()` sets it when the next mode is `awake`. The tick runs `remoteStatus()` when `wakeAsk`
    is set or `REMOTE_STATUS_MS` has passed. `remoteStatus()` reads it, and clears it, only once
    `directory.current()` is read.
  - Before an ask, a message `LIMITS.expiry` old on a machine not `asks.pushing()` gets a queued status whose reason is
    `olderReason(machineId)`. In `applyRemote`, a `queued` status for such a message keeps that reason, not the
    receiver's.
  - `forgetLeft` calls `asks.keepOnly(listedMachines())`.
  - `REMOTE_STATUS_MS` is imported from `statusAsks.ts`.
- Modify: `cli/src/messages/service.files.spec.ts` and `cli/src/messages/sharedTabs.integration.spec.ts`. Their
  `REMOTE_STATUS_MS` import comes from `./statusAsks.js`.
- Modify: `docs/design/2026-10-10-agent-messages.md`, near "and asks it later what became of it". The receiving
  daemon now tells the sender when a delivery moves. The sender asks at wake and every 15 minutes, or every 15 s for a
  daemon from before this release.
- Test: `cli/src/messages/statusAsks.spec.ts`, `cli/src/messages/service.spec.ts`.

**Interfaces:**
- Consumes: `LIMITS.expiry` (Task 4); `pushes` in answers (Task 8); `counts` (Task 7).
- Produces:
  ```ts
  export const REMOTE_STATUS_MS = 15_000          // moved from service.ts
  export const REMOTE_SAFETY_MS = 15 * 60_000
  export type AskKind = 'wake' | 'safety' | 'older'
  export class StatusAsks {
    constructor(now: () => number)
    /** A deliver or status answer from machineId: it pushes as its answer says, and its ask clocks start from now. */
    answered(machineId: string, pushes: boolean): void
    pushing(machineId: string): boolean
    /** Which of the ids waiting on machineId to ask about now. Wake: all, 'wake'. A pushing machine: all, every
     *  REMOTE_SAFETY_MS, 'safety'. Any other: those under LIMITS.expiry old every REMOTE_STATUS_MS, and the older ones
     *  every REMOTE_SAFETY_MS, 'older'. Null: none due. A machine never asked is due at once. */
    due(machineId: string, waiting: ReadonlyArray<{ id: string; at: number }>, wake: boolean): { kind: AskKind; ids: string[] } | null
    /** Forgets every machine not in machineIds (the directory's). */
    keepOnly(machineIds: ReadonlySet<string>): void
  }
  ```
  In `service.ts`:
  `olderReason(machineId)` is `Waiting on ${name}; its Harness is too old to end this message. Update it.`, with
  `name` per decision 11.

- [ ] **Step 1: Write the failing tests.**
  - `statusAsks.spec.ts` covers each rule of `due()`:
    - wake;
    - safety at 15 minutes and not at 14:59;
    - an older peer at 15 s;
    - a message 7 days old on an older peer only every 15 minutes, while a younger one on the same machine stays at
      15 s;
    - `answered` restarting the clocks;
    - an answer without `pushes` taking a machine out of the pushing set;
    - `keepOnly`.
  - `service.spec.ts` › `an idle hour with a message waiting on a pushing peer makes 4 asks, not 240`. The fake `rpc`
    answers `deliver` and `status` with `pushes: true`. After the hand-over, ticking an hour by `TICK_MS` makes exactly
    4 `status` calls. The test's comment notes that the base makes 240; that is the Numbers' before.
  - `service.spec.ts` › `a peer whose answers lack pushes is asked every 15 s, as before`: 4 `status` calls in a minute.
  - `service.spec.ts` › `asks every machine once as it wakes, then a pushing one every 15 minutes` (Review focus 5). A
    service restarted on the same state, with messages waiting on `m2`, makes one `status` call at its first tick after
    the directory is read. The fake answers `pushes: true`, and there is no other call for 15 minutes.
  - `service.spec.ts` ›
    `an older receiver's message 7 days old is asked about every 15 minutes, saying the other machine must update`:
    - Its status reads `Waiting on laptop; its Harness is too old to end this message. Update it.`
    - The fake's answer, queued with reason `its harness is stopped`, does not replace it.
    - An answer `delivered` ends it.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/statusAsks.spec.ts src/messages/service.spec.ts --maxWorkers=4`. Expected:
  FAIL. The module is missing, and the idle hour makes 240 asks.
- [ ] **Step 3: Implement** the changes under Files.
- [ ] **Step 4: Run** `src/messages` whole with `--maxWorkers=4`, and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code and the doc.

### Task 10: Service, the sender ends a text message still in its outbox at 7 days

**Files:**
- Modify: `cli/src/messages/service.ts`, in `handOver`: the 7-day check covers every outgoing, with
  `LIMITS.expiry`.
  - A file keeps `FILE_EXPIRED`, `FILE_REASONS.FILE_EXPIRED` and its `fileLog` line.
  - A text message gets `failed`, `code: 'EXPIRED'` and `reason: expiredReason(outgoing.reason)`.
  - Either way, only recipients on that machine still `queued` change (decision 5), and `endHandOver(outgoing)` runs.
- Modify: `cli/src/messages/model.ts`. Remove `LIMITS.fileExpiry`.
- Modify: `cli/src/messages/service.files.spec.ts`. Its two `LIMITS.fileExpiry` uses become `LIMITS.expiry`.
- Test: `cli/src/messages/service.spec.ts`.

**Interfaces:**
- Consumes: `LIMITS.expiry` and `expiredReason` (Task 4); the `status_changed` action, which its test uses (Task 7).

- [ ] **Step 1: Write the failing tests** in `service.spec.ts`:
  - `a text message still in the outbox 7 days after it was sent fails EXPIRED and leaves it`:
    - The fake `rpc` throws a `MessageError('DAEMON_UNREACHABLE', …)` for `deliver`. The reason reads
      `that machine is away: it is handed over once it is back`.
    - Advance `LIMITS.expiry`, then one tick. The status is `failed`, `code: 'EXPIRED'`, reason
      `Not delivered in 7 days: that machine is away`.
    - The saved outbox is `[]`, and no `deliver` is tried after.
  - `a message delivered by a push while its hand-over still waits stays delivered at 7 days` (Review focus 3). The
    fake `rpc` throws for every `deliver`, as a lost answer does, so the message stays in the outbox. A
    `status_changed` from `m2` says `delivered`. At 7 days it is still `delivered`, and the outbox is empty.
  - `a message handed over is never ended by its sender`. The hand-over is answered `queued`. At 7 days and one tick it
    is still `queued`.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/service.spec.ts -t "7 days" --maxWorkers=4`. Expected: FAIL, the text message
  waits for good.
- [ ] **Step 3: Implement** the changes under Files.
- [ ] **Step 4: Run** `src/messages/service.spec.ts` and `src/messages/service.files.spec.ts` with `--maxWorkers=4`,
  and `npm run typecheck`. Expected: PASS. Nothing references `fileExpiry` any more.
- [ ] **Step 5: Commit** the tests, then the code.

### Task 11: Service, an id this receiver does not hold is answered `EXPIRED` (waits on open question 1)

Drafted with open question 1's recommended answer. Change it to match whatever is decided.

**Files:**
- Modify: `cli/src/messages/service.ts`:
  - **`statusOf`.** Each asked id that is not an entry `sentBy(entry, from)` gets one status,
    `{ messageId: id, machineId: self(), state: 'failed', code: 'EXPIRED', at: now() }`, with no `agentId` and no
    `reason`. That is the same answer whether this machine holds the id from another sender or not at all. An asker
    with no machine still gets `[]`.
  - **`applyRemote`.** A status with no `agentId` is taken only when it is `failed` with code `EXPIRED`. It fails each
    recipient of that message on the answering machine whose status here is still `queued`, with
    `Not delivered: <name> no longer holds it` (name per decision 11).
- Test: `cli/src/messages/service.spec.ts`, `cli/src/messages/service.sharedTabs.spec.ts`. The existing assertions at
  `service.spec.ts` "delivers a message for one of this machine's agents …" (`ids: ['m00000aa', 'unknown']`), and at
  `service.sharedTabs.spec.ts` "answers what became of messages only for those the asking machine sent", each gain the
  `EXPIRED` entry for the id not the asker's.

**Interfaces:**
- Consumes: `sentBy`, `statusOf`, `applyRemote` (Task 5).

- [ ] **Step 1: Write the failing tests.**
  - `service.spec.ts` › `answers an id it does not hold from the asker EXPIRED, the same whether another sender's or
    none`. `m2` asks about three ids: `m00000aa` (its own, held), `m00000zz` (unknown) and `m00000cc` (held here from
    `m3`). It gets `m00000aa`'s statuses, plus two `EXPIRED` entries equal but for `messageId`. Neither entry has an
    `agentId` or a `reason`.
  - `service.spec.ts` › `ends its recipients a receiver no longer holds, and only those still waiting`:
    - This machine's message goes to `phone` and `tablet` on `m2`; `tablet` is already `delivered`.
    - The fake `status` answer is the agent-less `EXPIRED`.
    - `phone` fails `EXPIRED`, `Not delivered: laptop no longer holds it`, and `tablet` stays `delivered`.
    - An agent-less status with `state: 'delivered'`, or with another code, changes nothing.
  - `service.sharedTabs.spec.ts` › `Bob is answered EXPIRED for an id this machine does not hold from him; his answer
    EXPIRED ends this machine's message to him`. The reason is `Not delivered: Bob's computer no longer holds it`.
- [ ] **Step 2: Run and see them fail.**
  `cd cli && npx vitest run src/messages/service.spec.ts src/messages/service.sharedTabs.spec.ts -t "EXPIRED" --maxWorkers=4`.
  Expected: FAIL, unknown ids get no answer.
- [ ] **Step 3: Implement** the changes under Files, and update the two existing assertions.
- [ ] **Step 4: Run** both files whole with `--maxWorkers=4`. Expected: PASS.
- [ ] **Step 5: Commit** the tests, then the code.

---

## Verification

**Local gates.** `python3 scripts/local-checks.py --list <the plan's paths>` names one gate: `cli-core`
(`npm run test:core`, macOS). The branch changes the core-listed specs `lib/remoteRelay.spec.ts`,
`lib/remoteRelayRestart.spec.ts`, `messages/service.spec.ts` and `messages/service.sharedTabs.spec.ts`. No core file
changes. Run it as `cd cli && npm run test:core -- --maxWorkers=4`. The local-gates tester then runs
`python3 scripts/local-checks.py --run` from a clean tree at the final head, and its fence goes into the PR body before
that head is pushed or marked ready.

**Tester groups**, each in its own worktree at the final head:

1. **Local gates (this Mac):** as above.
2. **This Mac, other checks:**
   - `cd cli && npm run typecheck`.
   - `npx vitest run src/testing/coreSpecs.spec.ts src/architecture.spec.ts src/leanEntry.spec.ts --maxWorkers=4`:
     no new core spec, no new core import, nothing heavy in the edge host.
   - `npx vitest run src/lib src/messages src/gateway --maxWorkers=4`: every spec of the areas touched.
   - Fake-backend end to end: `npm run test:e2e -- e2e/agentMessagesAccount.e2e.ts e2e/relay.e2e.ts e2e/twodaemons.e2e.ts --maxWorkers=4`.
     These are real daemons, each with its own `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE`,
     port and tmux server, against the fake backend and relay
     ([isolated end-to-end testing](../development.md#isolated-end-to-end-testing)), never the everyday daemon. What a
     person would see:
     - A's message to B's builder shows delivered on A, and B's to A's lead on B;
     - a window on A watching B gets none of the messages service's replies, and gets its own;
     - remote terminals and requests work as before.
   - **Numbers** (into the PR):
     - Asks in an idle hour with one message waiting on a pushing peer: 240 on the base, 4 after. Task 9's test, run
       on the base's service with the test's fake, gives the base number.
     - Replies a client receives that it did not ask for: on the base, every one (Task 3's privacy test, red); after,
       0.
     - The relay's frame path, a hot path. Use a script in the tester's scratchpad, run with `npx tsx`: push 100,000
       JSON frames (half pushes, half replies to recorded requests) through a pool entry's sink with two clients
       attached, on the base and on the head. Report µs per frame and the heap after. Expected: one `Map` lookup per
       frame more, within noise. The record map holds at most 1,024 entries per entry.
3. **GitHub, by hand:** **Actions → CLI end to end → Run workflow** (`cli-e2e.yml`, default inputs), once on the
   branch. The relay change reaches every remote client's replies, beyond the e2e file PR CI runs (`linux-e2e` runs the
   changed `agentMessagesAccount.e2e.ts` on its own).
4. **Windows machine** (the team's Windows test machine, through the leader):
   `cd cli && npx vitest run src/lib/hourlyCounts.spec.ts src/lib/replyRoutes.spec.ts src/lib/remoteRelay.spec.ts src/messages --maxWorkers=4`.
   The code has no platform branch. This confirms that the timers and the relay fan-out behave the same there.

**Review (phase 4).**
- **The final review**, as phase 4 sizes it. The diff is about 1,000 to 1,500 lines with the tests, so likely one
  reviewer; two areas that share no file if it runs larger: the relay (`lib/`) and the messages service.
- **One security review**, which the PR names (`Security review: relay routing, status and status_changed`). It is a
  fresh find-only reviewer, given the spec and this plan and no other review's findings. Its area:
  - The relay routing: `lib/replyRoutes.ts` and `lib/remoteRelay.ts` (the record in `sessionFor().send`, the route in
    `bindAttached`, `left` on detach and on refusal). It checks:
    - a wrong client: one id from two clients, a frame routed by its id alone, an internal send;
    - an asker that has gone: a late reply dropped and never broadcast, a reconnect;
    - the 1,024 cap and the 10-minute age: a client flooding ids, an evicted record's reply broadcast;
    - an entry replaced.
  - The `status` and `status_changed` paths in `messages/service.ts` (`sentBy`, `statusOf`, `applyRemote`,
    `statusChanged`, `pushTo`) and `messages/statusPush.ts`. It checks:
    - a forged push: another machine's message, a recipient on another machine, an asker with no machine, a local
      asker, more than 200 statuses;
    - the unheld-id answer, which must tell nothing of another sender's message;
    - another account's machine through a tab, and the asker's machine always from the relay or the tab, never from
      the payload.

  Its findings are fixed red then green, and a fix-reviewer reviews the fixes.

**Platforms.** The daemon changes the same on macOS, Linux and Windows. It is tested on Linux by PR CI, on macOS by
`cli-core` and group 2, and on Windows by group 4. The Desktop, the TUI and the phone do not change.

**Not needed, and why:**
- `test:harnessd` (no `src/harnessd` file) and `test:sharing` (no `src/sharing` file).
- `test:shared-tabs` covers none of the files this changes. Its integration spec runs in the unit suite and in group 2.
- `test:remote-viewers` covers `remoteViewerProxy.ts`, which does not change. `remoteViewerRelay.spec.ts`, which
  drives it through the pool, runs in group 2.
- Desktop tests: no Desktop file changes.
- The VS Code extension, Harness Device and the OS images.

**After a release (the builder, not a tester; the everyday daemon is never swapped for this).** On this Mac Studio,
once a release carries the change:
- the Desktop log's `agent_messages_result` frames in an idle hour: 240 before (5,755 on 2026-12-13);
- the daemon's `[agent-messages] status hour` line (`asks_safety`, `pushes_*`);
- the daemon's `[relay] replies hour` line (`unrecorded`, `gone`, `evicted`).

Counts go on #5299.

## Open questions

1. **The `EXPIRED` answer for an id the receiver does not hold names no recipient.** A delivery status is per
   recipient (`messageId`, `machineId`, `agentId`), and the `status` ask carries ids only.
   - For an id it never held, the receiver does not know the recipients. For one it holds from another sender, naming
     them would tell the asker who that message went to, which spec §4 forbids ("the very same answer").
   - So the spec's compatibility line "an old sender shows it as a failure" cannot hold. An older sender's
     `applyRemote` skips a status with no `agentId`, and keeps its 15 s ask, as today.

   **The plan's draft (Task 11):** the receiver answers `{ messageId, machineId, state: 'failed', code: 'EXPIRED', at }`
   with no `agentId` and no `reason`. A sender of this release applies it to its recipients on that machine that are
   still `queued`. It writes the reason in its own words, `Not delivered: <its name for that machine> no longer holds
   it`. So a receiver never tells another account its machine's name; another account's machine is called
   `<owner>'s computer`.

   **The alternative:** the sender's `status` ask carries each id's recipient agent ids, and the receiver echoes them.
   That is a new request field, and older senders still get nothing.

   Which? Only Task 11 waits on this.

## Found, not done

- `remoteStatus()` still reads the whole history every 15 s even when every peer pushes. A push-driven list of what
  waits remotely would end that scan. It is not needed for this item's numbers.
- A request answered by several frames of its reply type is routed only for its first. The rest go to every client, as
  today (Review focus 1). No client in the table of spec §5 sends such a request today.
- The other census rows on #5293 are other items, as the spec says.
