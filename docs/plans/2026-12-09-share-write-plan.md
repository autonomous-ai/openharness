# Share a harness with write permission: implementation plan

> **For agentic workers:** run this plan by docs/joining.md phase 3, task by task. Steps use checkbox (`- [ ]`) syntax
> for tracking.

**Goal:** An email invitation carries a permission, Can view (default) or Can control; a Can control guest drives the
owner's pane from their Desktop exactly as the owner's other machines do, and the owner sees who controls and a control
history per invitation.

**Architecture:** Approach A of the spec. The server (`observerWs.ts`) passes a new sealed outer frame, `observer_input`,
only for a live email share with `permission: 'write'`. Share (owner side, its own process) checks every input frame
against the grant store again, and drives each write guest's stream as the owner's tool over the daemon's local API (one
tool connection while a write guest is attached; `viewId` = the observer's connId; `client = { kind: 'guest', name }`),
so the core's lease, `heldBy`, `takenBy` and `terminal_free` apply unchanged. The guest's own daemon (`relay.ts`) seals
the window's input for a write share. Desktop reads `heldBy`/`terminal_free`, never takes a guest-held pane without a
gesture, and keeps a taken-over pane watching; the owner's phone does not take a guest-held pane on arrival. Nothing
changes in the core.

**Tech Stack:** TypeScript (CLI daemon services, backend Fastify + Prisma on MongoDB, vitest), Flutter/Dart (Desktop,
mobile).

**Spec:** `docs/plans/2026-12-09-share-write-design.md` (read it with this plan).

## Global Constraints

- No change in `cli/src/core/` nor in any file listed in `cli/src/architecture.coreFiles.txt` (checked: every CLI file
  below is outside it). `SHARE_REQUESTS` in `cli/src/core/api.ts` stays as it is: `harness_share_invite` and
  `harness_share_list` are overloaded, no request name is added. Read-only imports of core files are fine
  (`lib/terminalBinary.ts`, `lib/terminalStreamManager.ts` types, `lib/secureState.ts`).
- On the tool connection Share sends only `terminal_open|alive|ack|resync|close|capabilities|resize|scroll` and binary
  kinds `input` (1) and `paste` (5), for the grant's agent. No `agent_*`, settings, model, effort or Accept all, ever.
- Permission values: `'read' | 'write'`, default `'read'`. Derived (tab) grants and a link's synthetic grant are always
  read. Published in `PUT /api/harness-shares/:id` as `permission: 'write'` only when write.
- Input frames: binary keystrokes/pastes (inner `{ type: 'binary', payload: { bytes } }`, bytes = base64 of
  `encodeTerminalLocal`), `terminal_resize`, `terminal_scroll`, and `terminal_open` with explicit `takeover: true`.
- Bounds: server 64 KiB per message and 120 messages a second kept as is; a write guest's paste ≤ 512 KiB and
  uploads at the core's limits, crossing as pieces ≤ 32 KiB + 64 B (Tasks U1–U5, superseding the 32 KiB cap); client name ≤ 64; control history ≤ 100 spans per invitation, kept 30 days after its invitation ends.
- History file `harness-share-control.json` in the daemon's data folder, written with `atomicWriteJson(…, 'cache')`
  (0600, atomic) and read with `readState`; no input content, no byte counts. Log lines carry no email, name or id.
- Copy, exactly: `Can view`, `Can control`, `History`, `They type into your own <engine> login.` (engine display name:
  `Claude Code` for `claude`, else `engineIdentity(engine).label`; `agent` when unknown), history row `Took control 14:02 – 14:30 · Taken by MacBook Pro`, the invite row's label `Permission`, the
  band after `terminal_free` `Nobody controls this terminal`, a removed invitation's row `Removed`, and the people note
  `Viewers can comment; they cannot control your agent.` shown only while no row is Can control. Buttons 1–2 words; an
  empty list shows nothing.
- Every platform: CLI on macOS, Linux and Windows (on Windows Share runs inline in the core's process and the tool
  connection is the daemon pipe); Desktop on macOS, Windows, Linux; the owner's phone on iOS and Android.
- Tests fail first, at the layer of the behavior; fake timers, no fixed sleeps. `src/sharing/**` stays at 100% under
  `npm run test:sharing`, `src/services/**` at 100% under `npm run test:core`, backend `harnessShares.ts` and
  `observerWs.ts` at 100% under backend `npm run test:sharing`.
- Every commit message ends with these two lines:
  ```
  Harness-Agent: Builder31 (builder, Claude Code, tab openharness-02)
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  ```
- Release order (spec, checklist 6): the backend first, then the CLI and the Desktop. The Prisma field is optional, no
  backfill.
- Keyless opens (#5035, answer 3): a `terminal_open` with no `takeover` key goes to the read path
  (`core.terminals.watch`) for every guest, write grants included, so an old Desktop behind a new guest CLI stays read
  only. Only an explicit `takeover: false` (inside `observer_frame`) or `takeover: true` (inside `observer_input`) from a
  write grant uses the tool connection. The guest's relay forwards the window's key as sent and never adds one; the
  Desktop sends it on every writable open (D1).
- The owner's apps key on the taker (answer 2): a pane closed with `takenBy.kind == 'guest'` reopens at once as a
  watcher; they never ask `harness_share_list` for it. A guest's shared pane taken over by anyone does the same.
- The pull request says, from #5035: measures are fixed-word log lines from Share's process, not `core.count`, because
  `cli/src/lib/productUsageContract.ts` is a core file (answer 1); `heldBy` can name a watcher, since the core counts
  watchers among holders (`terminalStreamManager.ts` `holderOf`), accepted with no core fix (answer 4).

## Review Focus

1. **A guest's burst trips the server's 120 messages/s close.** Key repeat, acks (up to one per 16 ms), resize and
   heartbeat together can pass 120/s; the server then closes the guest. Expected: the guest's relay paces what it sends
   to ≤ 60 a second and never gets closed for it. Test in Task G1 (`paces a burst under the server's bound`).
2. **One write guest reaching another's stream on the shared tool connection.** Both ride one connId; the core checks
   streams by connId only. Expected: a guest naming another guest's `streamId` (frame or binary) or replaying its
   `requestId` reaches nothing. Test in Task C4 (`keeps two guests apart on one connection`).
3. **An input frame racing a revoke.** A keystroke queued behind the owner's switch to Can view. Expected: refused, and
   the guest's tool stream is closed before the guest is told `WRITE_REMOVED`. Test in Task C6
   (`refuses input that arrives after a switch to read`).
4. **The daemon core restarts while a guest holds control.** Expected: each guest's stream told closed, the span ends
   `disconnected`, the next guest frame opens a new tool connection. Tests in Task C4 (`tells every stream when the
   tool connection is lost`) and Task C7 (`ends an open span when the tool connection is lost`).
5. **Share restarts mid-span, or its history file is damaged.** Expected: the open span reads `disconnected`; a file
   that cannot be parsed is set aside and Share starts with an empty history, never failing its other work. Test in
   Task C5 (`closes an open span at load and survives a damaged file`).

## Tasks, dependencies and effort

No waves: a task starts when the tasks it depends on are done; tasks that share a file never run at once (here, every
file belongs to one task, except `owner.ts` and `owner.spec.ts` in C1 → C2 → C6 → C7, which the dependencies already
order).

| Task | What | Depends on | Effort |
| --- | --- | --- | --- |
| B1 | Backend: `HarnessShare.permission`, PUT/GET | none | xhigh |
| B2 | Backend: `observer_input` admitted for write only | B1 | xhigh |
| C1 | `grants.ts`, `input.ts`: permission on the grant, invite schema, what input is | none | xhigh |
| C2 | `owner.ts`: invite/list/publish with permission | C1 | xhigh |
| C3 | `toolLink.ts`: Share's tool connection, binary both ways | none | high |
| C4 | `guestStreams.ts`: write guests' streams on the tool connection | C3, C5 | xhigh |
| C5 | `controlHistory.ts`: the control history file | none | xhigh |
| C6 | `owner.ts`: input routing, the daemon's check, revokes | C2, C4 | xhigh |
| C7 | `owner.ts`: history wiring, `history` in the list | C6, C5 | xhigh |
| C8 | `services/sharing.ts`: wiring and measures | C7, C3 | high |
| G1 | `relay.ts`: the guest daemon seals input for a write share | C1 | xhigh |
| G2 | Gateway: a share change re-reads the relay's list | G1 | medium |
| D1 | Desktop `terminal_session.dart`: heldBy, terminal_free, explicit takeover, keep watching | none | high |
| D3 | Desktop `app_state.dart`: no take of guest-held panes, owner panes keep watching | D1 | high |
| D2 | Desktop `terminal_panel.dart`: band, gesture-only take, guest mode | D1, D3 | high |
| D4 | Desktop guest pane: write mode | D1, D2 | high |
| D5 | Desktop Share dialog: choice, notice, rows, History | none | high |
| D6 | Design doc and gallery | D5 | high |
| D7 | Flutter click-through: invite and Take control | D4, D5 | high |
| M1 | Phone `terminal_session.dart`: arrival spares a guest-held pane | none | high |
| M2 | Phone `app_state.dart`, `terminal_page.dart`: intents | M1 | high |
| P1 | `docs/product.md` line 7 | none | medium |
| E1 | CLI end to end: a guest against an owner, write | B2, C8, G1, G2 | high |
| U1 | `input.ts`: uploads and pieces are input frames | the by-hand fixes | high |
| U2 | `relay.ts`: the guest daemon cuts binary frames into pieces | U1 | xhigh |
| U3 | `guestStreams.ts`, `owner.ts`: Share joins pieces and forwards uploads | U1 | xhigh |
| U4 | Desktop guest pane: long paste, image paste, file and image drop | the by-hand fixes | high |
| U5 | CLI end to end: a long paste and a file drop from a write guest | U2, U3 | high |

---

### Task B1: Backend permission on a share

**Files:**
- Modify: `backend/prisma/schema.prisma` (model `HarnessShare`)
- Modify: `backend/src/routes/harnessShares.ts` (body schema, PUT, GET)
- Test: `backend/src/routes/harnessShares.test.ts`

**Interfaces:**
- Produces: `HarnessShare.permission: string | null` (Prisma); PUT body `permission?: 'read' | 'write'`; GET
  `/api/harness-shares` share item gains `permission: 'read' | 'write'`. B2, G1 and the Desktop list read it.

- [ ] **Step 1: Write the failing tests** in `harnessShares.test.ts`:
  - `stores a write permission and clears it on a PUT without one`: PUT `{…, permission: 'write'}` → upsert data has
    `permission: 'write'`; a second PUT without `permission` → `permission: null`.
  - `tells the recipient when only the permission changes`: existing row identical but `permission: null`, PUT with
    `'write'` → `publishShareChanged` and the recipient tell are called once; a PUT that moves only `expiresAt` (same
    permission) → neither is called.
  - `refuses an unknown permission`: PUT `{…, permission: 'admin'}` → 400.
  - `lists each share's permission`: GET → `permission: 'write'` for a row with `'write'`, `'read'` for `null`.
- [ ] **Step 2: Run** `cd backend && npm test -- src/routes/harnessShares.test.ts`. Expected: the four FAIL.
- [ ] **Step 3: Implement.** Schema: `permission String?` with a comment: "'write': the recipient may type into the
  harness (Share's write guests); absent or null = read. Lives and dies with the row." Body:
  `permission: z.enum(['read', 'write']).optional()`; `data` stores `permission: input.permission ?? null`; the
  "told" condition adds `(existing.permission ?? null) !== (input.permission ?? null)`; GET maps
  `permission: s.permission === 'write' ? 'write' : 'read'`. No index, no new query. `npx prisma generate` for the
  client's types.
- [ ] **Step 4: Run** the file, then `npm run test:sharing` (100% gate). Expected: PASS.
- [ ] **Step 5: Commit** `backend: a harness share carries a read or write permission (#5035)`.

### Task B2: The server admits `observer_input` for a live write share only

**Files:**
- Modify: `backend/src/lib/observerWs.ts` (`attachObserver`)
- Test: `backend/src/lib/observerWs.test.ts`

**Interfaces:**
- Consumes: `recipientShare(...)` now returns the row with `permission` (B1).
- Produces: the owner's machine receives `observer_input` (payload as sent, sealed) on the same down channel as
  `observer_frame`.

- [ ] **Step 1: Write the failing tests:**
  - `passes observer_input down for a live write share`: grant mock returns `{…, permission: 'write'}`; after hello,
    `{ type: 'observer_input', payload: { __e2e: {…} } }` → `publishDown` called with `frame.type === 'observer_input'`.
  - `drops observer_input for a read share and keeps the socket`: `permission: null` → nothing published, socket open, a
    following `observer_frame` is still published.
  - `never passes observer_input for a link`: link mode (`linkEnv` set) → dropped.
  - `stops observer_input at once when the share changes to read`: write at admission; the `subscribeShareChanged`
    callback fires with the mock now returning `permission: null`; after the check settles, the next `observer_input`
    is dropped.
  - `counts observer_input in the bounds`: 121 messages in one second (mixing frame and input) → close 1008; one over
    64 KiB → close 1008. An `observer_input` without `__e2e` → close 1008 `Observer connections are view only`.
- [ ] **Step 2: Run** `cd backend && npm test -- src/lib/observerWs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** A `let writable = false` set in `check()` from each answer:
  `writable = !linkEnv && allowed.permission === 'write'`. In the inbox, after the `observer_frame` branch:
  `opened && frame.type === 'observer_input' && frame.payload?.__e2e` → `if (writable) await down('observer_input', …)`
  with the same `.catch` as `observer_frame`; otherwise dropped. Everything else falls to today's close.
- [ ] **Step 4: Run** the file and `npm run test:sharing`. Expected: PASS.
- [ ] **Step 5: Commit** `backend: the observer relay passes input only for a live write share (#5035)`.

### Task C1: Permission on the grant

**Files:**
- Modify: `cli/src/sharing/grants.ts`
- Create: `cli/src/sharing/input.ts` (what an input frame is, shared by the owner and the guest's relay; it imports
  nothing)
- Modify: `cli/src/sharing/owner.ts` (the invite's call to `grants.invite` only, to keep compiling)
- Test: `cli/src/sharing/grants.spec.ts`, `cli/src/sharing/input.spec.ts`

**Interfaces:**
- Produces:
  - `input.ts`: `export function inputFrame(type: string, payload: Record<string, unknown>): boolean` — true for
    `binary`, `terminal_resize`, `terminal_scroll`, and `terminal_open` with `payload.takeover === true` (not for a
    keyless open, nor `takeover: false`).
  - `HarnessGrant.permission: 'read' | 'write'` (schema default `'read'`).
  - `inviteSchema`: `{ emails, days?: 7 | 30 | 90, permission: 'read' | 'write' (default 'read') }` — `days` has no
    default any more.
  - `HarnessGrantStore.invite(input)` takes `permission`.
  - `export function writable(grant: Pick<HarnessGrant, 'tab' | 'permission'>): boolean` — true only for
    `tab === null && permission === 'write'`.

- [ ] **Step 1: Write the failing tests:**
  - `reads a saved grant without permission as read` (file written with today's fields).
  - `keeps an invitation's permission`: `invite({…, permission: 'write'})` → `active(...).permission === 'write'`.
  - `takes days and permission as optional`: `inviteSchema.parse({ emails: ['a@b.co'] })` →
    `{ emails: ['a@b.co'], permission: 'read' }` with `days` undefined; `permission: 'admin'` fails.
  - `derives read grants only`: a revoked person grant with `permission: 'write'` taken over by `derive` →
    `permission: 'read'`.
  - `writable`: `{ tab: null, permission: 'write' }` → true; `{ tab: 't', permission: 'write' }` and
    `{ tab: null, permission: 'read' }` → false.
  - `input.spec.ts` `tells input frames from the rest`: true for `('binary', {})`, `('terminal_resize', {})`,
    `('terminal_scroll', {})`, `('terminal_open', { takeover: true })`; false for `('terminal_open', {})`,
    `('terminal_open', { takeover: false })`, `('terminal_ack', {})`, `('observer_comment_post', {})`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/grants.spec.ts src/sharing/input.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** per the Interfaces; `derive` writes `permission: 'read'` explicitly. `owner.ts` keeps
  compiling by passing `permission: parsed.data.permission` and `days ?? 30` (C2 replaces the expiry rule).
- [ ] **Step 4: Run** both files and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `share: an invitation carries read or write (#5035)`.

### Task C2: Invite, list and publish with permission

**Files:**
- Modify: `cli/src/sharing/owner.ts` (`manageOne` invite and list, `sync`)
- Test: `cli/src/sharing/owner.spec.ts`

**Interfaces:**
- Consumes: C1.
- Produces: `harness_share_invite { agentId, emails, days?, permission? }`; each list row gains
  `permission: 'read' | 'write'`. PUT body gains `permission: 'write'` only for write grants.

- [ ] **Step 1: Write the failing tests** (new `describe('permission')`):
  - `keeps a live invitation's expiry when days is absent`: invite with `days: 7`, advance 1 day, invite the same email
    with `{ permission: 'write' }` → `expiresAt` unchanged, `permission: 'write'`; a new email without days → now + 30
    days; an expired one without days → now + 30 days; with `days: 90` → now + 90 days.
  - `publishes permission only for write`: read invite → PUT body has exactly today's keys
    (`machineId, agentId, recipientEmail, name, engine, ownerPublicKey, expiresAt`); write → the same plus
    `permission: 'write'`.
  - `publishes again a permission changed during a publication`: hold the first PUT, switch to write meanwhile, release
    → grant still pending, a second PUT with `permission: 'write'`.
  - `shows a write invite an older backend refused`: publish answers 400 → the row's `error` is set, `pending` false.
  - `lists each row's permission`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/owner.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Invite: for each email, `live = list(...).find(email)` with expiry in the future →
  `expiresAt = days === undefined && live ? live.expiresAt : now + (days ?? 30) days`. `sync`: add
  `...(grant.permission === 'write' ? { permission: 'write' } : {})` to the PUT body; the synced and failed checks also
  require `current.permission === grant.permission`. List rows add `permission`.
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `share: invite and list with a permission, keep expiry on a switch (#5035)`.

### Task C3: Share's tool connection

**Files:**
- Create: `cli/src/sharing/toolLink.ts`
- Modify: `cli/src/agentClient/daemon.ts` (`connectSocket` return type only: `Promise<WebSocket>`, which it already
  returns in both branches)
- Test: `cli/src/sharing/toolLink.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ToolLinkHandlers {
    frame(type: string, payload: Record<string, unknown>): void
    binary(bytes: Uint8Array): void
    closed(reason: string): void
  }
  /** The least of a ws WebSocket this needs; a test hands in a fake. */
  export interface ToolSocket {
    send(data: string | Uint8Array): void
    close(): void
    on(event: 'open', l: () => void): unknown
    on(event: 'message', l: (data: Buffer, binary: boolean) => void): unknown
    on(event: 'close', l: (code: number, reason: Buffer) => void): unknown
    on(event: 'error', l: (error: Error) => void): unknown
  }
  export class ShareToolLink {
    static open(where: Where, handlers: ToolLinkHandlers,
      connect?: (where: Where) => Promise<ToolSocket>, timeoutMs?: number): Promise<ShareToolLink>
    send(type: string, payload: Record<string, unknown>): boolean
    sendBinary(bytes: Uint8Array): boolean
    close(): void
  }
  ```
  `connect` defaults to `connectSocket`, `timeoutMs` to `DEFAULT_TIMEOUT_MS` (both from `agentClient/daemon.ts`).

- [ ] **Step 1: Write the failing tests** with a fake `ToolSocket`:
  - `introduces itself as the owner's tool`: on `open` sends exactly
    `{"type":"machine_select","payload":{"machineId":"m1","localProtocolVersion":1,"tool":true}}`; resolves on
    `{type:'connected'}`.
  - `fails to open on refusal, close or timeout`: `machine_select_error` → rejects `AgentClientError`; `close` before
    ready → rejects; no answer in `timeoutMs` (fake timers) → rejects and closes the socket.
  - `hands frames and bytes on`: after ready, a JSON frame → `handlers.frame(type, payload)`; a binary message →
    `handlers.binary` with the same bytes; unparsable text dropped.
  - `says closed once`: `close` (or `frame_too_large`) → `handlers.closed(reason)` exactly once; `send`/`sendBinary`
    then return false and send nothing; `sendBinary` before that sends the `Uint8Array` as is.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/toolLink.spec.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement** per the Interfaces, mirroring `openDaemon`'s handshake (`agentClient/daemon.ts:96-140`)
  but keeping binary.
- [ ] **Step 4: Run** the file, `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `share: a tool connection that carries terminal bytes (#5035)`.

### Task C5: The control history file

**Files:**
- Create: `cli/src/sharing/controlHistory.ts`
- Modify: `cli/src/lib/stateWrites.guard.spec.ts` (add `'sharing/controlHistory.ts'` to `STATE_MODULES`)
- Test: `cli/src/sharing/controlHistory.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ControlEnd = 'taken' | 'released' | 'disconnected' | 'removed' | 'expired' | 'owner offline'
  export interface ControlSpan { at: number; until: number | null; end: ControlEnd | null; by?: string }
  export const HISTORY_SPANS = 100, HISTORY_KEEP_MS = 30 * 86_400_000
  export class ControlHistoryStore {
    constructor(path: string, now?: () => number)
    began(invitationId: string): void                              // opens a span; one already open is closed 'disconnected' first
    ended(invitationId: string, end: ControlEnd, by?: string): void // closes the open span; no-op without one
    spans(invitationId: string): ControlSpan[]                     // newest first, copies
    has(invitationId: string): boolean
    invitationEnded(invitationId: string, at: number): void        // keeps the earliest
    invitationRenewed(invitationId: string): void                  // the same id given again: history continues
    prune(): void                                                  // drops invitations ended more than HISTORY_KEEP_MS ago
  }
  ```
  File: `{ "version": 1, "invitations": { "<id>": { "spans": ControlSpan[], "endedAt": number | null } } }`.

- [ ] **Step 1: Write the failing tests:**
  - `records spans newest first`: began at t1, ended `taken` by `MacBook Pro` at t2 → `[{ at: t1, until: t2, end:
    'taken', by: 'MacBook Pro' }]`; `ended` with nothing open changes nothing.
  - `keeps the last 100 spans`: 101 spans → 100, the oldest gone.
  - `closes an open span at load and survives a damaged file`: began, new store on the same path at t3 → the span reads
    `{ until: t3, end: 'disconnected' }`; a file of `{` → empty history, the next write succeeds (cache kind sets the
    bad file aside).
  - `keeps a history 30 days after its invitation ends`: `invitationEnded(id, t)`, `prune()` at t + 30 days → kept; at
    t + 30 days + 1 ms → gone; `invitationRenewed` clears the end; `invitationEnded` twice keeps the earlier time.
  - `writes privately and whole`: file mode `0o600` (skip the mode check on Windows); the guard spec lists the module.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/controlHistory.spec.ts src/lib/stateWrites.guard.spec.ts`.
  Expected: FAIL.
- [ ] **Step 3: Implement:** read with `readState(path, 'cache', parse)` (zod schema), write every change with
  `atomicWriteJson(path, value, 'cache')`, `mkdirSync(dirname, { recursive: true, mode: 0o700 })` as `grants.ts` does.
- [ ] **Step 4: Run** both files. Expected: PASS.
- [ ] **Step 5: Commit** `share: the control history, kept with the share (#5035)`.

### Task C4: Write guests' streams on the tool connection

**Files:**
- Create: `cli/src/sharing/guestStreams.ts`
- Test: `cli/src/sharing/guestStreams.spec.ts`

**Interfaces:**
- Consumes: `ShareToolLink`, `ToolLinkHandlers` (C3); `ControlEnd` (C5).
- Produces:
  ```ts
  export type ShareMeasure = 'write_stream_opened' | 'guest_takeover' | 'input_refused_read'
    | 'input_refused_outer' | 'input_refused_agent' | 'revoke_closed_control'
  export type GuestControl = { connId: string; held: true } | { connId: string; held: false; end: ControlEnd; by?: string }
  export interface GuestStreamsDeps {
    connect(handlers: ToolLinkHandlers): Promise<Pick<ShareToolLink, 'send' | 'sendBinary' | 'close'>>
    toGuest(connId: string, type: string, payload: Record<string, unknown>): void
    control(event: GuestControl): void
    measure(name: ShareMeasure): void
  }
  export class GuestStreams {
    constructor(deps: GuestStreamsDeps)
    owns(connId: string, streamId: unknown): boolean
    frame(connId: string, guest: { agentId: string; name: string }, type: string,
      payload: Record<string, unknown>, takeover: boolean): Promise<void>
    binary(connId: string, bytes: Uint8Array): Promise<void>
    closeGuest(connId: string, end: ControlEnd): Promise<void>
    stop(): Promise<void>
  }
  ```
- Rules the tests pin:
  - One link, opened on the first frame (concurrent first frames share one `connect`), closed when the last stream
    closes; the next frame opens a new one. A failed open answers a `terminal_open` with
    `terminal_error { requestId: <guest's>, code: 'TERMINAL_OPEN_FAILED' }`.
  - `terminal_open` is rebuilt from an allow-list: `protocolVersion, cols, rows, compression` from the guest;
    `requestId: '<tag>:<guest's>'` (tag per guest, e.g. `g1`); `agentId: guest.agentId`; `takeover` (the argument);
    `viewId: connId`; `client: { kind: 'guest', name: guest.name.slice(0, 64) }`. Nothing else is forwarded (`watch`,
    `watchOnly`, `client`, `viewId` from the guest are dropped).
  - Other types allowed on the link: `terminal_capabilities` (tagged requestId), and `terminal_alive|ack|resync|close|
    resize|scroll` only when `owns(connId, payload.streamId)`; a frame naming another stream answers the guest
    `terminal_error { streamId, code: 'TERMINAL_STREAM_NOT_FOUND' }` and sends nothing. Any other type is never sent.
  - `binary`: decode with `decodeTerminalLocal`; forward re-encoded only for kinds `input`/`paste` on an owned stream;
    anything else dropped.
  - Answers: a frame with a tagged `requestId` goes to that guest with the guest's own id restored; `terminal_ready`
    records `streamId → guest` and whether it controls (`readOnly !== true`); frames with a known `streamId`
    (`terminal_closed`, `terminal_free`, `terminal_error`, …) go to that stream's guest; binary goes to its stream's guest
    as `observer_binary { bytes: base64 }`; anything else is dropped.
  - Control: `held: true` when a guest's first controlling stream is ready. Ends: `terminal_closed` code
    `TERMINAL_TAKEN_OVER` with `takenBy` → `taken`, `by: takenBy.name`; `TERMINAL_TAKEN_OVER` without `takenBy` while
    that guest has an open pending (its own reopen) → wait for that open's answer: controlling → the span goes on,
    anything else → `released`; without `takenBy` and nothing pending → `taken` with no `by`; the guest's
    `terminal_close` → `released`; any other `terminal_closed` → `disconnected`.
  - `closeGuest(connId, end)`: sends `terminal_close { streamId }` on the link for each of the guest's streams first;
    then, only for `end` `removed` or `expired`, tells the guest `terminal_closed { streamId, code: 'WRITE_REMOVED' }`;
    a held control ends with `end` (and measures `revoke_closed_control` for `removed`/`expired`).
  - Link lost: each stream's guest gets `terminal_closed { streamId, reason }` (the close's reason), held controls end
    `disconnected`.
  - Measures: `write_stream_opened` on each `terminal_ready`; `guest_takeover` on each open forwarded with
    `takeover: true`.

- [ ] **Step 1: Write the failing tests**, one per rule above, with a fake `connect` that records sends and exposes the
  handlers. Include `keeps two guests apart on one connection` (Review Focus 2): guests A and B each opened; A sends
  `terminal_ack`, `terminal_resize` and binary naming B's `streamId`, and a `terminal_open` whose requestId equals the
  tag B used → nothing for B's stream on the link, A gets `TERMINAL_STREAM_NOT_FOUND`, B's ready is never delivered to
  A. Include `tells every stream when the tool connection is lost` (Review Focus 4).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/guestStreams.spec.ts`. Expected: FAIL (no module).
- [ ] **Step 3: Implement** per the rules; maps bounded by the guests and their streams (entries leave on
  `terminal_closed`, `closeGuest` and link loss).
- [ ] **Step 4: Run** the file and `npm run test:sharing` (100%). Expected: PASS.
- [ ] **Step 5: Commit** `share: write guests' streams over Share's tool connection (#5035)`.

### Task C6: The daemon's check on every input frame

**Files:**
- Modify: `cli/src/sharing/owner.ts` (`ShareOwnerDeps`, constructor, `receive`, `close`, `closeAll`, the 1 s tick,
  `manageOne` invite/remove/link)
- Test: `cli/src/sharing/owner.spec.ts`

**Interfaces:**
- Consumes: `writable`, `inputFrame` (C1), `GuestStreams`, `ShareMeasure`, `GuestControl` (C4), `ToolLinkHandlers`
  (C3).
- Produces:
  - `ShareOwnerDeps.toolLink?: (handlers: ToolLinkHandlers) => Promise<Pick<ShareToolLink, 'send' | 'sendBinary' |
    'close'>>` and `ShareOwnerDeps.measure?: (name: ShareMeasure) => void`. Without `toolLink` every grant behaves as
    read.
  - `close(connId, reason?, retry?, end: ControlEnd = 'disconnected')`.
- Rules (spec "Two checks", "Write guests' streams"):
  - Outer `observer_input` is opened with the same cipher as `observer_frame`. An input frame inside `observer_frame`, or
    a non-input frame inside `observer_input` → close `Invalid observer message`, measure `input_refused_outer`.
  - The grant is read from the store on each frame. An input frame from a read grant, a link or a derived grant →
    `terminal_error { requestId, code: 'VIEW_ONLY' }`, measure `input_refused_read`; a `terminal_open` input for another
    agent → `VIEW_ONLY`, measure `input_refused_agent`.
  - Write grant (`!observer.linkId && writable(grant)` and `toolLink` present): a `terminal_open` with
    `takeover: false` (in `observer_frame`) → `guests.frame(…, takeover = false)`, one with `takeover: true` (in
    `observer_input`) → `guests.frame(…, takeover = true)`; a `terminal_open` with no `takeover` key → the read path
    (`streams.handleFrame`), as for a read guest; `terminal_capabilities` and frames whose `streamId` the guest owns →
    `guests.frame`; binary (`{ type: 'binary', payload: { bytes } }`, base64) → `guests.binary` (which drops bytes for a
    stream the guest does not own on the link, such as a read-path stream); other terminal frames → the read path,
    which answers stale ids.
  - Read grants, links and derived grants: today's path unchanged, an open with `takeover: false` included (the read
    path ignores the key); the tool link is never opened.
  - Revokes close the tool stream first: remove → `closeGuest(id, 'removed')` then today's `close`; an invite that turns
    a write grant read → `closeGuest(id, 'removed')` before the answer (the observer stays and reopens read); link off →
    `removed`; the 1 s tick closes an observer whose grant expired with `end 'expired'`, whose agent is gone with
    `'disconnected'`, otherwise `'removed'`, and calls `closeGuest(id, 'removed')` for a still-authorized observer whose
    grant is no longer writable; a frame from such an observer does the same before it is handled. `observer_close` →
    `'disconnected'`; `closeAll` → `'owner offline'`; `stop` also stops `guests`.

- [ ] **Step 1: Write the failing tests** (new `describe('write guests')`, a fake `toolLink` recording calls, the
  guest's frames sealed with the recipient cipher as `connect()` in the spec file does, `observer_input` sent as
  `owner.receive(id, 'observer_input', cipher.seal(frame))`):
  - `opens a write guest's pane on the tool connection, as a watcher unless it takes control`: an `observer_frame` open
    with `takeover: false` → link `terminal_open` with `takeover: false`, `viewId: 'observer:ken'`, `client: { kind:
    'guest', name: <author> }`; an `observer_input` open with `takeover: true` → `takeover: true`.
  - `sends a write guest's keyless open to the read path`: a write grant's open with no `takeover` key (an old Desktop)
    → answered by the read path (`core.terminals.watch` fake), `toolLink` never called; a binary input naming that
    stream → nothing sent anywhere.
  - `keeps a read guest's explicit watcher open on the read path`: a read grant's `observer_frame` open with
    `takeover: false` → the read path, `toolLink` never called.
  - `routes a write guest's keys to its stream`: binary input after ready → `sendBinary` with the same frame.
  - `closes on input in the wrong outer frame`: `terminal_resize` in `observer_frame` → `observer_closed`
    `Invalid observer message`; `terminal_ack` in `observer_input` → the same; measure `input_refused_outer`.
  - `refuses input from read, link and derived grants`: each → `VIEW_ONLY`, link never opened, measure
    `input_refused_read`; open input for agent `other` → `VIEW_ONLY`, `input_refused_agent`.
  - `refuses input that arrives after a switch to read` (Review Focus 3): write guest controlling; call
    `manage('harness_share_invite', { agentId, emails: [email], permission: 'read' })` and, without awaiting it, deliver
    a binary `observer_input` → the link sees `terminal_close` for the stream before the guest sees
    `terminal_closed { code: 'WRITE_REMOVED' }`, the binary is never sent on the link, the guest gets `VIEW_ONLY`, and
    the observer stays open; its next keyless open goes to the read path.
  - `closes a removed or expired write guest's control first`: remove → `terminal_close` on the link, then
    `observer_closed`; expiry via the tick → `closeGuest` with `'expired'`.
  - `keeps read guests off the tool connection`: a read guest's whole session never calls `toolLink`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/owner.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** per the rules; `GuestStreams` is built in the constructor with `toGuest = (id, type,
  payload) => this.send(id, { type, payload })`, `control` a no-op until C7, `measure = deps.measure ?? (() => {})`.
- [ ] **Step 4: Run** the file and `npm run test:sharing`. Expected: PASS.
- [ ] **Step 5: Commit** `share: the owner checks every input frame and drives write guests' streams (#5035)`.

### Task C7: Control history wiring and the list's `history`

**Files:**
- Modify: `cli/src/sharing/owner.ts`
- Test: `cli/src/sharing/owner.spec.ts`

**Interfaces:**
- Consumes: `ControlHistoryStore` (C5), `GuestControl` (C4).
- Produces: `ShareOwnerDeps.history?: ControlHistoryStore`. `harness_share_list { agentId, history?: string }`
  answers, besides today's fields:
  - each row: `permission`, `hasHistory: boolean`;
  - rows for this harness's removed person invitations whose history is kept: `{ id, email, expiresAt, expired,
    pending: false, error: null, watching: 0, permission, hasHistory: true, removed: true }`;
  - with `history`: `history: { id, spans: ControlSpan[] }` (newest first) when the id is a person invitation of this
    machine and agent (live or removed), else `history: null`.

- [ ] **Step 1: Write the failing tests:**
  - `records who held control and how it ended`: guest becomes controller → `began(grantId)`; owner app takes it with
    `takenBy { kind: 'desktop', name: 'MacBook Pro' }` → span `end: 'taken', by: 'MacBook Pro'`; list with
    `history: grantId` → that span first.
  - `ends spans for each way control can end`: released (guest `terminal_close`), disconnected (`observer_close`),
    removed (switch to read), expired (tick past `expiresAt`), owner offline (`closeAll`).
  - `ends an open span when the tool connection is lost` (Review Focus 4) → `disconnected`.
  - `answers no history for another harness's invitation` → `history: null`.
  - `lists a removed invitation while its history is kept`: remove a grant with spans → row `removed: true,
    hasHistory: true`; advance 30 days + 1 tick of 30 s → row gone and `history` for it `null`.
  - `continues a history when the invitation is given again`: remove, re-invite the same email within 30 days → same
    id, old spans still listed, `removed` absent.
  - `starts the 30 days at an invitation's expiry`: expired grant → `invitationEnded(id, Date.parse(expiresAt))`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/owner.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `GuestStreams.control` maps the event's connId to the observer's grant id →
  `began`/`ended`. Remove and link off call `invitationEnded(id, now)`; invite calls `invitationRenewed(id)`. Every 30 s
  (beside `derive`): for each invitation the history holds, a grant expired → `invitationEnded(id, expiresAt)`, missing
  or revoked → `invitationEnded(id, now)`; then `prune()`.
- [ ] **Step 4: Run** the file and `npm run test:sharing`. Expected: PASS.
- [ ] **Step 5: Commit** `share: the owner's control history per invitation (#5035)`.

### Task C8: Wiring in Share's service

**Files:**
- Modify: `cli/src/services/sharing.ts`
- Test: `cli/src/services/sharing.spec.ts`

**Interfaces:**
- Consumes: C3, C5, C6, C7.
- Produces: `SharingOptions.connect?: (where: Where) => Promise<ToolSocket>` (a test seam, as `viewers` is).

- [ ] **Step 1: Write the failing tests:**
  - `opens write guests' streams on this daemon's own socket`: a write grant's observer frame through
    `ports.sharing.observer` → the fake `connect` is called with `{ port: core.daemon.port, dataDir: core.dataDir,
    machineId: core.daemon.machineId() }`.
  - `keeps the control history in the data folder`: after a span, `<dataDir>/harness-share-control.json` exists.
  - `logs measures with no names or ids`: a refused input → one console line exactly `[share] input_refused_read`
    (log lines, not `core.count`; `cli/src/lib/productUsageContract.ts` is not touched).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/services/sharing.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement:** `toolLink: (handlers) => ShareToolLink.open(where, handlers, options.connect)`,
  `history: new ControlHistoryStore(join(core.dataDir, 'harness-share-control.json'))`,
  `measure: (name) => console.log(`[share] ${name}`)`. Update the module comment (what Share gets from the core: the
  local API as the owner's tool, for write guests).
- [ ] **Step 4: Run** the file, `npm run typecheck`, and `npm run test:core` on macOS (services at 100%). Expected:
  PASS.
- [ ] **Step 5: Commit** `share: wire the tool connection, the control history and its measures (#5035)`.

### Task G1: The guest's daemon seals input for a write share

**Files:**
- Modify: `cli/src/sharing/relay.ts`
- Test: `cli/src/sharing/relay.spec.ts`

**Interfaces:**
- Consumes: `inputFrame` (C1).
- Produces: `SharedHarnessReference.permission?: 'read' | 'write'` (absent = read); `HarnessShareRelay.invalidate():
  void` (public; puts the list in doubt as `doubt()` does); `GUEST_PASTE_MAX_BYTES = 32 * 1024`;
  `RELAY_MESSAGES_PER_SECOND = 60`.
- Rules:
  - `connected { machineId, e2ee: false, readOnly: share.permission !== 'write' }`.
  - Write session: input frames (`inputFrame`) → `observer_input` sealed with the same cipher; other allowed
    frames → `observer_frame` as today. A `terminal_open` is sealed with the window's payload as sent: an explicit
    `takeover: false` keeps its key (in `observer_frame`), a keyless open stays keyless (the owner reads it on the read
    path, so an old Desktop stays read only); the relay never adds the key.
  - Read session: an input `terminal_open` → `terminal_error { requestId, code: 'VIEW_ONLY' }` to the window;
    `terminal_resize`/`terminal_scroll` → today's `${type}_result { error: 'VIEW_ONLY' }`.
  - `sendBinary(clear)` on a write session: kinds `input`/`paste` → `observer_input` with inner
    `{ type: 'binary', payload: { bytes: base64(encodeTerminalLocal(clear)) } }`; a `paste` over 32 KiB →
    `terminal_error { streamId, code: 'TERMINAL_PASTE_FAILED', message: 'Paste is too long for a shared harness.' }` and
    nothing sent; `imagePaste`/`pasteFile` → `terminal_error { streamId, code: 'VIEW_ONLY' }`. Read session: dropped.
  - An opened `terminal_closed { code: 'WRITE_REMOVED' }` from the owner → the session is read from then on, and the
    list is put in doubt; the frame still reaches the window.
  - Pacing (Review Focus 1): at most 60 messages leave per window of 1 s per connection, in order; the excess waits in a
    queue drained as the window turns; a queued `terminal_ack` for a stream is replaced by a later one for that stream;
    past 256 queued, input is refused with `terminal_error { streamId, code: 'TERMINAL_INPUT_FAILED' }`.

- [ ] **Step 1: Write the failing tests**, one per rule, against the spec file's fake backend socket and owner cipher.
  Include `forwards the window's takeover key as sent`: on a write session, an open with `takeover: false` → one
  `observer_frame` whose opened payload has `takeover: false`; a keyless open → `observer_frame` with no `takeover` key;
  `takeover: true` → `observer_input`. Include `paces a burst under the server's bound`: 300 binary inputs and 50 acks
  sent at once (fake timers) → ≤ 60 messages in the first second, all inputs eventually sent in order, the 50 acks
  reduced to the latest per stream.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/sharing/relay.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** per the rules.
- [ ] **Step 4: Run** the file and `npm run test:sharing`. Expected: PASS.
- [ ] **Step 5: Commit** `share: a write guest's daemon seals its input as observer_input (#5035)`.

### Task G2: A share change re-reads the relay's list

**Files:**
- Modify: `cli/src/gateway/gateway.ts` (`RelayGatewayOptions`, the `machines_changed` branch), `cli/src/gateway/start.ts`
  (pass the hook)
- Test: `cli/src/gateway/gateway.spec.ts`

**Interfaces:**
- Consumes: `HarnessShareRelay.invalidate()` (G1).
- Produces: `RelayGatewayOptions.sharesChanged?: () => void`, called on a backend `machines_changed` whose reason is
  `harness_shares` (the backend's `shareListTeller`), before `core.notice`.

- [ ] **Step 1: Write the failing test** `re-reads the shared harnesses when a share changes`: a backend
  `machines_changed { reason: 'harness_shares' }` → `sharesChanged` called once; `reason: 'updated'` → not called.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/gateway/gateway.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**; in `start.ts` pass `sharesChanged: () => shareRelay.invalidate()` (`shareRelay` is
  declared below the gateway in the same function and is called only after start).
- [ ] **Step 4: Run** the file. Expected: PASS.
- [ ] **Step 5: Commit** `gateway: a changed share is looked up again at once (#5035)`.

### Task D1: Desktop session: who holds, free, explicit takeover, keep watching

**Files:**
- Modify: `desktop/lib/terminal/terminal_session.dart`
- Test: `desktop/test/terminal_session_test.dart`

**Interfaces:**
- Produces on `TerminalSession`:
  - `TerminalClientDescriptor? heldBy` — `terminal_ready.heldBy` while watching; cleared by every open and close.
  - `bool holderLeft` — a `terminal_free` for this stream arrived while watching (clears `heldBy`); reset by every open.
  - `bool Function(TerminalClientDescriptor? takenBy)? keepWatchingAfterTakeover` — settable; when it answers true for
    a `TERMINAL_TAKEN_OVER`, the session sets `takeover = false` and reopens at once (a watcher).
  - `bool get rewatching` — true from such a takeover until that reopen is answered.
  - `bool get heldByGuest` — `(status == takenOver && takenOverBy?.kind == 'guest') || (watching && heldBy?.kind ==
    'guest')`.
  - The open payload sends `'takeover': takeover` (true or false) for every session that is not read-only, and no
    `takeover` key for a read-only one (a read guest's open stays keyless).

- [ ] **Step 1: Write the failing tests:**
  - `says takeover on every writable open and never on a read-only one`: writable → `'takeover': true` then, after
    ready, `'takeover': false` on a reopen; read-only → no `takeover` key.
  - `reads who holds a watched terminal`: ready `{ readOnly: true, heldBy: { kind: 'guest', name: 'Dana' } }` →
    `heldBy.name == 'Dana'`, `heldByGuest` true.
  - `hears that the holder left`: `terminal_free { streamId }` → `heldBy` null, `holderLeft` true; another stream's id →
    nothing.
  - `keeps watching after a takeover when asked`: `keepWatchingAfterTakeover = (_) => true`, then
    `terminal_closed { code: 'TERMINAL_TAKEN_OVER', takenBy: { kind: 'guest', name: 'Dana' } }` → one new
    `terminal_open` with `'takeover': false`, `rewatching` true until its ready; answering false (or no callback) →
    status `takenOver`, no open.
- [ ] **Step 2: Run** `make desktop-test ARGS="test/terminal_session_test.dart"`. Expected: FAIL.
- [ ] **Step 3: Implement** per the Interfaces.
- [ ] **Step 4: Run** the file and `cd desktop && flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `desktop: a terminal knows who holds it and can keep watching (#5035)`.

### Task D3: Desktop app: guest-held panes are taken by a gesture only; owner panes keep watching

**Files:**
- Modify: `desktop/lib/state/app_state.dart` (`retakeTakenOverPanes`, `selectAgent`, where pane sessions are made)
- Test: `desktop/test/retake_taken_over_panes_test.dart`

**Interfaces:**
- Consumes: D1.
- Produces: `selectAgent(String machineId, String agentId, {bool takeControl = false})`.

- [ ] **Step 1: Write the failing tests:**
  - `leaves a guest-held pane to its band`: `retakeTakenOverPanes()` reopens a pane taken by a desktop and not one taken
    by `{ kind: 'guest' }`; `selectAgent` on a watcher held by a guest sends no open; with `takeControl: true` it reopens
    with takeover.
  - `keeps an owner pane watching after a guest takes it`: the pane's session answers
    `keepWatchingAfterTakeover({kind: 'guest'})` true, and false for `{kind: 'desktop'}` and for no `takenBy`, whatever
    the harness's shares (the owner's apps key on the taker and never ask `harness_share_list`; no `harness_share_*`
    request is sent).
- [ ] **Step 2: Run** `make desktop-test ARGS="test/retake_taken_over_panes_test.dart"`. Expected: FAIL.
- [ ] **Step 3: Implement**: skip `session.heldByGuest` in `retakeTakenOverPanes` and in `selectAgent`'s watching and
  taken-over branches unless `takeControl`; set `keepWatchingAfterTakeover = (by) => by?.kind == 'guest'` on every
  owner pane session.
- [ ] **Step 4: Run** the file and `flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `desktop: a pane a guest holds is taken only by Take control (#5035)`.

### Task D2: Desktop pane: the band, gesture-only take, guest mode

**Files:**
- Modify: `desktop/lib/widgets/terminal_panel.dart` (`_inputBlocked`, `_takeControl`, `_autoTakeControl`,
  `_ControlBanner`, `_paste`, image paste and file drop)
- Test: `desktop/test/terminal_panel_guest_test.dart` (new)

**Interfaces:**
- Consumes: D1 (`heldBy`, `holderLeft`, `rewatching`, `heldByGuest`), D3 (`selectAgent(…, takeControl:)`).
- Produces: `TerminalPanel.sharedGuest: bool` (default false): Take control is `session.reopen(force: true)`, nothing
  takes control by itself, a paste over 32 KiB is refused, no image paste or file drop.

- [ ] **Step 1: Write the failing tests:**
  - `names who holds a watched pane`: watcher with `heldBy` `Dana` → band `Dana took control of this terminal`; after
    `terminal_free` → `Nobody controls this terminal`; the band stays up while `rewatching`.
  - `does not take a guest-held pane on focus`: a click into a tile whose session `heldByGuest` → no `selectAgent`, no
    `retakeTakenOverPanes`; the band's button → `selectAgent(…, takeControl: true)`; ⏎ on the band the same.
  - `guest mode takes only on Take control`: `sharedGuest: true`, watcher → focusing sends nothing; the button →
    `reopen(force: true)` (open with `'takeover': true`).
  - `refuses a paste too long for a shared harness`: `sharedGuest`, clipboard of 32 × 1024 + 1 bytes → snackbar
    `Paste is too long for a shared harness.`, nothing sent; exactly 32 × 1024 bytes → sent; an image on the clipboard
    or a dropped file in guest mode sends nothing.
- [ ] **Step 2: Run** `make desktop-test ARGS="test/terminal_panel_guest_test.dart"`. Expected: FAIL.
- [ ] **Step 3: Implement**: `takerName = (session.takenOverBy ?? session.heldBy)?.label(...)`; `_inputBlocked`
  includes `session.rewatching`; `_autoTakeControl` returns at once for `sharedGuest` or `session.heldByGuest`;
  `_takeControl` calls `selectAgent(…, takeControl: true)` (owner) or `session.reopen(force: true)` (guest).
- [ ] **Step 4: Run** the file, `test/terminal_panel_focus_test.dart`, and `flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `desktop: the band names the holder, and a guest-held pane waits for Take control (#5035)`.

### Task D4: Desktop guest pane: write mode

**Files:**
- Modify: `desktop/lib/sharing/shared_harness_panel.dart`, `desktop/lib/sharing/shared_terminal_watch.dart`,
  `desktop/lib/ws/ws_conn.dart` (local `connected`), `desktop/lib/core/models.dart` (`SharedHarness`)
- Test: `desktop/test/shared_harness_panel_test.dart`, `desktop/test/shared_terminal_watch_test.dart`

**Interfaces:**
- Consumes: D1, D2 (`sharedGuest`).
- Produces: `SharedHarness.permission: String` (`'write'` or `'read'`; anything else read); `WsConn.localReadOnly:
  bool?` (the local daemon's `connected.readOnly` for this machine).

- [ ] **Step 1: Write the failing tests:**
  - `drives a write share like an owner's pane`: grant `permission: 'write'`, fixture daemon answers
    `connected { readOnly: false }` → session writable with `takeover: false`, `TerminalPanel(sharedGuest: true,
    readOnly: false)`, the open carries `'takeover': false`, a key sends a local binary frame.
  - `stays read only behind an older guest daemon`: write grant, `connected { readOnly: true }` → the pane restarts
    once as today's read pane.
  - `turns read only when write is removed`: `terminal_closed { code: 'WRITE_REMOVED' }` → a new connection, read pane.
  - `restarts when the permission changes`: grant `read` → `write` → new connection.
  - `keeps watching after a takeover`: `TERMINAL_TAKEN_OVER` → polite reopen; `shared_terminal_watch_test`: a session
    `rewatching` is not stopped.
- [ ] **Step 2: Run** `make desktop-test ARGS="test/shared_harness_panel_test.dart test/shared_terminal_watch_test.dart"`.
  Expected: FAIL.
- [ ] **Step 3: Implement**: the pane is write when `grant.permission == 'write'` and the relay did not answer
  `readOnly: true` (then a `_relayRead` flag, reset when the grant's permission changes). Write session:
  `readOnly: false`, `takeover: false`, `sendBinary` via `encodeTerminalLocal` and `sendTerminalBinary`,
  `keepWatchingAfterTakeover: (_) => true`. `sharedTerminalStopped`: `takenOver => !session.rewatching`.
- [ ] **Step 4: Run** both files and `flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `desktop: a write guest's shared pane has the band, Take control and keyboard (#5035)`.

### Task D5: Desktop Share dialog: the choice, the notice, the rows and History

**Files:**
- Modify: `desktop/lib/sharing/share_harness_dialog.dart` (`_ShareRow`, `_invite`, rows, `showShareHarnessDialog`)
- Create: `desktop/lib/sharing/share_control_history.dart`
- Test: `desktop/test/share_harness_test.dart`

**Interfaces:**
- Consumes: the list contract of C2/C7 (tests fake `manage`).
- Produces (public, for the gallery in D6): `ShareHarnessDialog.engine: String?` (display name);
  `SharePermissionNotice({required String? engine})` rendering `They type into your own $engine login.` (`agent` when
  null); `ShareControlHistoryList({required List<Map<String, dynamic>> spans, required DateTime now})`;
  `String shareSpanLabel(Map<String, dynamic> span, DateTime now)`.

- [ ] **Step 1: Write the failing tests:**
  - `invites with Can control`: the permission row (label `Permission`, beside `Invite for`, private only, not in
    `tabMode`) offers `Can view` (default) and `Can control`; choosing Can control shows `They type into your own
    Claude Code login.` (engine `Claude Code`), `…your own agent login.` with no engine; Invite sends
    `{ emails, days, permission: 'write' }`; Can view sends today's payload with no `permission`.
  - `switches a row`: a row with `permission: 'write'` reads `Can control · Until …`; its menu's `Can view` sends
    `harness_share_invite { emails: [email], permission: 'read' }` with no `days`.
  - `opens History`: a row with `hasHistory` (or Can control) offers `History` → `harness_share_list { history: id }`;
    spans render `Took control 14:02 – 14:30 · Taken by MacBook Pro`, `… · Released`, `… · Disconnected`,
    `… · Removed`, `… · Expired`, `… · Owner offline`, an open span `Took control 14:02 – now`; a span not of today is
    prefixed `12/8 `; an empty list shows nothing.
  - `lists a removed invitation with its history`: row `removed: true` reads `Removed` and offers only History.
  - The people note `Viewers can comment; they cannot control your agent.` shows only while no row is Can control.
- [ ] **Step 2: Run** `make desktop-test ARGS="test/share_harness_test.dart"`. Expected: FAIL.
- [ ] **Step 3: Implement**; `showShareHarnessDialog` reads the agent's engine id from `app.stateOf(machineId)` and
  passes its display name (`Claude Code` for `claude`, else `engineIdentity(id).label`).
- [ ] **Step 4: Run** the file and `flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `desktop: Share invites to view or to control, and shows each guest's control history (#5035)`.

### Task D6: Design doc and gallery

**Files:**
- Modify: `desktop/design/desktop-design-system.md` (a `## Share` section; the gallery paragraph's section list),
  `desktop/test/elements_gallery_test.dart` (section `share`)
- Create: `desktop/test/goldens/elements/share-light.png`, `desktop/test/goldens/elements/share-dark.png`

- [ ] **Step 1: Write the failing test:** add `section('share', 'Share: who may control', [...])` drawing the permission
  row (both states), `SharePermissionNotice`, a Can control row, and `ShareControlHistoryList` with three spans. Run
  `make desktop-test ARGS="test/elements_gallery_test.dart"`. Expected: FAIL (`no image yet`).
- [ ] **Step 2: Make the images** `cd desktop && flutter test --no-pub --update-goldens test/elements_gallery_test.dart`,
  look at both images, then run the file again. Expected: PASS.
- [ ] **Step 3: Write the doc section:** each element, its copy (exact strings from Global Constraints), when it shows
  (notice only with Can control; History on Can control rows and rows with spans; removed rows), and the gallery list
  adds `share`.
- [ ] **Step 4: Commit** `desktop: the design doc and gallery show Share's control choice and history (#5035)`.

### Task D7: Flutter click-through of the invite and Take control

**Files:**
- Create: `desktop/test/share_write_flow_test.dart`

**Interfaces:**
- Consumes: D4, D5 (and D2, D3 through them).

- [ ] **Step 1: Write the test** as a person clicks:
  - Owner: open the Share dialog (fake `manage`), type `dana@example.com`, choose `Can control`, see `They type into
    your own Claude Code login.`, press Invite → the fake received `permission: 'write'`; the row reads `Can control`.
  - Guest: a `SharedHarnessPanel` for a write grant on the fixture daemon; the daemon answers a watcher ready with
    `heldBy { kind: 'desktop', name: 'MacBook Pro' }` → band `MacBook Pro took control of this terminal`; click into the
    terminal → no open sent; click `Take control` → an open with `'takeover': true`; answer a controlling ready → the
    band is gone; type `a` → one binary input frame.
  - Owner pane: a `TerminalPanel` whose session is taken over by `{ kind: 'guest', name: 'Dana' }` → band
    `Dana took control of this terminal`, the pane reopens watching; a click into it sends no takeover; `Take control`
    does.
- [ ] **Step 2: Run** `make desktop-test ARGS="test/share_write_flow_test.dart"`. Expected: PASS (it is written after
  the behavior; it must fail if any of D2–D5 is reverted: check by stashing D2's `_autoTakeControl` guard once).
- [ ] **Step 3: Commit** `desktop: click through a write invite and Take control (#5035)`.

### Task M1: Phone session: an arrival spares a guest-held pane

**Files:**
- Modify: `mobile/lib/terminal/terminal_session.dart`
- Test: `mobile/test/terminal_session_guest_hold_test.dart` (new)

**Interfaces:**
- Produces on `TerminalSession`: `void armArrival()` — the next open is polite (`'takeover': false`); answered as a
  watcher whose `heldBy?.kind != 'guest'`, the session sets `takeover = true` and reopens with force at once; held by a
  guest, it stays a watcher. Every arrival opens this way: the phone keys on the holder and never asks
  `harness_share_list`. `bool get heldByGuest` (as Desktop D1). A `TERMINAL_TAKEN_OVER` with
  `takenBy.kind == 'guest'` → `takeover = false` and a polite reopen at once (no cooldown: a polite open takes nothing).

- [ ] **Step 1: Write the failing tests:**
  - `an arrival watches a pane a guest holds`: `armArrival()`, open has `'takeover': false`; ready
    `{ readOnly: true, heldBy: { kind: 'guest', name: 'Dana' } }` → no second open, `watching` true.
  - `an arrival takes a pane another app of the owner holds`: heldBy `{ kind: 'desktop', … }` → a second open with
    takeover; `heldBy` absent → the same.
  - `keeps watching after a guest takes the pane`: `terminal_closed { code: 'TERMINAL_TAKEN_OVER', takenBy: { kind:
    'guest', name: 'Dana' } }` → one polite open; taken by a desktop → today's behavior (no open).
- [ ] **Step 2: Run** `cd mobile && flutter test test/terminal_session_guest_hold_test.dart`. Expected: FAIL.
- [ ] **Step 3: Implement** per the Interfaces.
- [ ] **Step 4: Run** the file, `test/terminal_session_protocol_test.dart`, and `flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: the phone watches a pane a guest holds instead of taking it (#5035)`.

### Task M2: Phone app: arrival and Take control are different intents

**Files:**
- Modify: `mobile/lib/state/app_state.dart` (`AttachIntent`, `selectAgent`, `_attachSession`, `addAgentToSwarm`,
  `_reattachPane`), `mobile/lib/phone/terminal_page.dart` (`_takeControl`)
- Test: `mobile/test/phone_guest_hold_test.dart` (new)

**Interfaces:**
- Consumes: M1.
- Produces: `enum AttachIntent { person, automatic, takeControl }`. `person` (opening the app, a relaunch's restore,
  a swipe onto an agent) arms an arrival (`armArrival()`), and on an existing watcher or taken-over pane held by a
  guest reopens nothing. `takeControl` sets `takeover = true` and reopens with force. `terminal_page.dart`
  `_takeControl()` (a tap or a scroll on a held terminal, a chat or voice send) uses `takeControl`: a person's own
  gesture still takes a guest-held pane; only arrival and swipe spare it. No new phone strip.

- [ ] **Step 1: Write the failing tests:**
  - `swiping onto a pane a guest holds does not take it`: `selectAgent(m, a)` (person) on a watcher with
    `heldBy.kind == 'guest'` → no `terminal_open`.
  - `opening the app on a pane a guest holds does not take it`: `_reattachPane` path (person) for a fresh session → the
    open is polite and, answered with a guest `heldBy`, no second open.
  - `a tap takes it`: on the page, tapping a terminal a guest holds → an open with takeover (today's gesture); a chat
    send on it → the same.
  - `phone_takeover_strip_test.dart` stays green unchanged.
- [ ] **Step 2: Run** `cd mobile && flutter test test/phone_guest_hold_test.dart test/phone_takeover_strip_test.dart`.
  Expected: the new tests FAIL.
- [ ] **Step 3: Implement** per the Interfaces.
- [ ] **Step 4: Run** both files and `flutter analyze`. Expected: PASS.
- [ ] **Step 5: Commit** `mobile: only a person's take, not an arrival, takes a pane a guest holds (#5035)`.

### Task P1: docs/product.md line 7

**Files:**
- Modify: `docs/product.md` (lines 6–7)

- [ ] **Step 1: Replace** "on every machine a person links, under each person's own login." with "on every machine a
  person links. An agent runs under its owner's login, and a person the owner shares it with for writing types into
  it."
- [ ] **Step 2: Commit** (docs only, no test) `docs: product line 7 says a write guest types into the owner's login
  (#5035)`, with the body quoting #5038: "By the owner's decision, the rule "Nobody's work runs under another person's
  login" leaves AGENTS.md (Code standards 7), and "under their own login" leaves the Your computers line in
  docs/product.md."

### Task E1: A guest against an owner, end to end

**Files:**
- Create: `cli/e2e/shareWrite.e2e.ts` (on the pattern of `cli/e2e/twoAccounts.spike.e2e.ts`;
  `describe.skipIf(!process.env.HARNESS_E2E_SERVICES_DIR)`)

**Interfaces:**
- Consumes: B1, B2, C8, G1, G2; `startRealBackend`, `signIn`, `account` (`e2e/harness/realBackend.ts`), `LocalClient`
  (`e2e/harness/client.ts`: `request`, `send`, `sendBinary`, `next`, binary waiters).

- [ ] **Step 1: Write the test** `a write guest drives the owner's pane, and loses it at once`:
  1. Alice makes a harness; invites `bob` with `{ permission: 'write' }`; Bob's `LocalClient.connect(B.d, { tcp: true,
     machineId: A.machineId, shareId })` → `connected.payload.readOnly === false`.
  2. Bob opens keyless (an old Desktop) → `terminal_ready.readOnly === true` from the read path; Bob's binary input
     `echo keyless-no\r` on that stream; Bob closes it and opens with `takeover: false` → `terminal_ready.readOnly ===
     false` (nobody held it); Bob's binary input `echo shared-ok\r` → Alice's `daemon.capture(pane)` shows `shared-ok`
     and no `keyless-no` (no fixed wait: the later echo orders it).
  3. Alice's own client opens with `client: { kind: 'desktop', name: 'Alice Mac' }` → Bob gets `terminal_closed`
     `TERMINAL_TAKEN_OVER` with `takenBy.name === 'Alice Mac'`; Bob reopens with `takeover: false` → watcher,
     `heldBy.name === 'Alice Mac'`; Bob opens with `takeover: true` → Alice gets `takenBy { kind: 'guest', name: 'bob' }`.
  4. Alice's `harness_share_list { agentId, history: share.id }` → newest span open, the one before `end: 'taken', by:
     'Alice Mac'`; its row `permission: 'write'`.
  5. Alice switches Bob to read (invite with `permission: 'read'`, no days) → Bob gets `terminal_closed` `WRITE_REMOVED`;
     the row's `expiresAt` is unchanged; Bob's next binary input never reaches the pane; Bob's `takeover: true` open →
     `VIEW_ONLY`.
  6. Alice switches back to write; a new connection of Bob's, polled with the harness's `until` (bounded, no fixed
     sleep), says `readOnly: false`.
- [ ] **Step 2: Run** `cd cli && HARNESS_E2E_SERVICES_DIR=<dir> npx vitest run --config vitest.e2e.config.ts
  e2e/shareWrite.e2e.ts` (see Verification for `<dir>`). Expected: PASS.
- [ ] **Step 3: Commit** `e2e: a write guest against an owner, through the real backend (#5035)`.

---

---

### Task U1: Uploads and pieces are input frames

Spec: "A guest pastes and drops files as the owner does" (leader, 2026-12-10).

**Files:** Modify `cli/src/sharing/input.ts` (+ spec).

- [ ] **Step 1: Failing tests** `classifies uploads and pieces as input`: `terminal_chunked_upload_begin` and
  `terminal_chunked_upload_cancel` are input frames (refused for read, as every input frame); an inner `binary` with
  `piece`/`pieces` parses when `0 ≤ piece < pieces ≤ 16` and the piece is 1 byte to 32 KiB + 64 B; anything else is not
  input. Kinds 6 (image) and 7 (file) are allowed binary kinds.
- [ ] **Step 2: Code**, then run `cd cli && npx vitest run src/sharing/input.spec.ts`.
- [ ] **Step 3: Commit** red, then green.

### Task U2: The guest daemon cuts binary frames into pieces

**Files:** Modify `cli/src/sharing/relay.ts` (+ spec).

- [ ] **Step 1: Failing tests** in `relay.spec.ts`:
  - `cuts a long paste into pieces that join byte for byte`: a 200 KiB paste from a write window leaves as 7 pieces
    of at most 32 KiB + 64 B inside `observer_input`, at the relay's pace, in order; joined, they are the original frame.
  - `sends an upload as the owner does`: begin, two 256 KiB chunks (each as 8 pieces), cancel pass for a write share.
  - `refuses a paste over 512 KiB with the owner's answer`.
  - `a read share still sends nothing` (paste, begin, chunk).
  - `drops a frame's remaining pieces when the share stops being writable`.
  - The queue bound counts pieces; a frame is queued whole or refused (never half).
- [ ] **Step 2: Code**: remove `GUEST_PASTE_MAX_BYTES`; allow kinds 6 and 7 and the upload frames for a write share;
  one queue entry per frame that `pump` sends piece by piece.
- [ ] **Step 3: Run** `cd cli && npm run test:sharing`. **Commit** red, then green.

### Task U3: Share joins pieces and forwards uploads

**Files:** Modify `cli/src/sharing/guestStreams.ts`, `cli/src/sharing/owner.ts` (+ specs).

- [ ] **Step 1: Failing tests** with the fake tool connection:
  - `joins a guest's pieces into one paste frame` (and one upload chunk, kinds 6 and 7).
  - `drops a frame whose piece comes out of order, too large or past the kind's limit`.
  - `holds one frame per guest and at most 16 MiB across guests`, counted as pieces come; a frame half-joined for
    10 s is let go and its guest told.
  - `rebuilds begin and cancel from typed fields` (`uploadKind` image or file, `totalBytes` 1 B to 20 MiB,
    `filename` 1-255 characters, nothing else passes).
  - `a revoke between pieces drops the frame and sends only terminal_close`.
  - `a read grant's piece gets VIEW_ONLY`; `another guest's stream is refused`.
  - The upload's answers (`…_begin_result`, `…_progress`, `terminal_paste_image_result`, `terminal_paste_file_result`)
    go back to that guest by stream id.
- [ ] **Step 2: Code**; the half-joined frame is dropped on `closeGuest`, `closeAll`, `stop` and a lost tool connection.
- [ ] **Step 3: Run** `cd cli && npm run test:sharing` (100%) and `npm run typecheck`. **Commit** red, then green.

### Task U4: Desktop guest pane: long paste, image paste, file and image drop

**Files:** Modify `desktop/lib/widgets/terminal_panel.dart` (the guest paste guard), `desktop/lib/sharing/
shared_harness_panel.dart`, `desktop/lib/widgets/pane_grid.dart` (the drop zone) (+ tests).

- [ ] **Step 1: Failing Flutter tests** that click and drop as a person does, against the loopback guest daemon fake:
  - a write guest pastes 100 KiB: one binary `paste` frame with all of it; no message.
  - a write guest pastes an image: the owner's chunked upload frames go out.
  - a write guest drops a file (and an image) on the pane: the upload frames go out.
  - a read guest's paste, image paste and drop send nothing.
  - `a Can view pane stays as today`: View only, no band and no Take control even when the read path names a holder;
    a click, ⏎, typing, a paste and a drop send nothing (leader comment 7565121068).
- [ ] **Step 2: Code**: remove `_sharedGuestPasteMaxBytes` and its message; a write guest pane takes the owner's
  remote path for images (never the local Ctrl-V that reads the owner's clipboard); the drop zone works on a write
  guest pane.
- [ ] **Step 3: Run** the changed test files and `flutter analyze`. **Commit** red, then green.

### Task U5: A long paste and a file drop from a write guest, end to end

**Files:** Modify `cli/e2e/shareWrite.e2e.ts`.

- [ ] **Step 1: Steps** added to `a write guest drives the owner's pane`: Bob pastes 300 KiB → Alice's pane gets it as
  one paste (a marker at its end shows in `capture`); Bob uploads a 1 MiB file (begin, 4 chunks) → the
  `terminal_paste_file_result` comes back and the file is in Alice's `paste-drops`; Bob starts another upload and
  Alice switches him to read after 2 chunks → Bob gets `WRITE_REMOVED`, nothing new is in `paste-drops`.
- [ ] **Step 2: Run** with in-memory services (Verification). **Commit** `e2e: a write guest's long paste and file
  drop (#5035)`.

## Verification

### Automated, on this Mac

- Backend: `cd backend && npm test -- src/routes/harnessShares.test.ts src/lib/observerWs.test.ts` and
  `npm run test:sharing` (its 100% gate on `harnessShares.ts`, `harnessLinks.ts`, `observerWs.ts`; PR CI runs the unit
  suite but not this gate).
- CLI: `cd cli && npm run typecheck && npx vitest run src/sharing src/services/sharing.spec.ts src/gateway/gateway.spec.ts
  src/lib/stateWrites.guard.spec.ts`.
- Local gates from `python3 scripts/local-checks.py --list <every path this plan touches>`: `cli-core` (`cd cli && npm run
  test:core`, macOS) and `cli-sharing` (`cd cli && npm run test:sharing`). Record both in the pull request.
- CLI end to end with the real backend (also run by PR CI as the PR's own e2e file): make the in-memory services once in
  the scratchpad as `.github/actions/cli-e2e-setup/action.yml` does (`npm install mongodb-memory-server@10
  redis-memory-server@0.12` in `<scratch>/test-services`; `HARNESS_E2E_REDIS_SERVER=$(command -v redis-server)` if
  Redis is installed), then `cd cli && HARNESS_E2E_SERVICES_DIR=<scratch>/test-services npx vitest run --config
  vitest.e2e.config.ts e2e/shareWrite.e2e.ts e2e/twoAccounts.spike.e2e.ts`.
- Desktop: `cd desktop && flutter analyze`, then `make desktop-test ARGS="test/terminal_session_test.dart
  test/terminal_panel_guest_test.dart test/terminal_panel_focus_test.dart test/retake_taken_over_panes_test.dart
  test/shared_harness_panel_test.dart test/shared_terminal_watch_test.dart
  test/share_harness_test.dart test/share_write_flow_test.dart test/elements_gallery_test.dart"`.
- Phone: `cd mobile && flutter analyze && flutter test test/terminal_session_guest_hold_test.dart
  test/phone_guest_hold_test.dart test/phone_takeover_strip_test.dart test/terminal_session_protocol_test.dart`.

### By hand, isolated: a guest's Desktop against an owner on this Mac (needs the user, or a builder who can see the screen)

Test accounts only (`alice@spike.invalid`, `bob@spike.invalid`); no production backend, account or daemon.

1. Build: `cd cli && npm ci`, `cd backend && npm ci`, then start the two-account stack
   `cd cli && HARNESS_E2E_SERVICES_DIR=<scratch>/test-services SPIKE_OUT=<scratch>/spike npx tsx scripts/spike-a-stack.ts`
   (local backend on in-memory Mongo/Redis, an SSO stand-in, Alice's and Bob's isolated daemons with fake engines;
   Alice's harness is shared with Bob, read; a control API on 127.0.0.1 is printed).
2. Run Bob's Desktop as a dev build under the bundle id `ai.autonomous.harness.spike`, with the environment in
   `<scratch>/spike/app-env.json`, so it reaches Bob's isolated daemon only (as
   `docs/plans/2026-10-16-shared-tabs-1c-desktop.md` Task D1 step 4 did). Never the installed Harness.app, the everyday
   daemon (port 18473), `~/.harness`, `~/.claude`, `~/.codex` or the real tmux server.
3. Switch Bob to write: control API `/rpc?who=alice&type=harness_share_invite&payload={"agentId":"<a1>","emails":
   ["bob@spike.invalid"],"permission":"write"}`. Bob sees: the shared pane restarts as a normal pane (no "view only"),
   with the keyboard live when nobody holds it.
4. Type `echo bob-was-here` and Enter in Bob's pane. `/capture?who=alice` shows it in Alice's pane.
5. Paste 300 KB of text in Bob's pane: it reaches `/capture` as one paste. Paste an image and drop a file: each
   arrives on Alice's side (`paste-drops`). Start another drop and switch Bob to read mid-upload: nothing new arrives.
6. Switch Bob to read (`permission":"read"`): at once the pane is view only again; typing sends nothing.
7. `/rpc?who=alice&type=harness_share_list&payload={"agentId":"<a1>","history":"<share id>"}` lists Bob's span ending
   `removed`, with no input content.
8. Alice's daemon output under `<scratch>/spike` has the fixed-word lines `[share] write_stream_opened` and
   `[share] revoke_closed_control`, and no email, name or share id on any `[share]` line.
9. `/stop` ends the stack; check no process of it is left (`/panes` before stop, `ps` after).

Screenshots of steps 3–6 go in the pull request. The owner's Desktop side (Share dialog, History, the band naming the
guest) has no second Desktop in this stack; Task D7's click-through and Task E1 cover it.

### Checks of "What PR CI does not run" (docs/validation-and-release.md)

- CLI per-file coverage gates: `test:sharing` (`src/sharing/**`) and `test:core` (`src/services/sharing.ts`, and
  `gateway/gateway.spec.ts`, listed in `architecture.coreSpecs.txt`): run locally, above.
- The full CLI end-to-end suite: the branch changes Share and the guest relay, user-facing CLI flows beyond the e2e file
  it adds: one run of **Actions → CLI end to end → Run workflow** on the branch once it is pushed (by whoever pushes; the
  planner and builder never push).
- `npm run test:guest-real`: none. It covers guest machine sharing (an OS guest user, `core/guestPolicy.ts`), not
  harness sharing; nothing in its area changes.
- Desktop tests on macOS: none. No macOS-specific Desktop code changes.
- Codex hook trust, the VS Code extension, Harness Device, TUI, experience and OS checks: none; their areas are not
  touched.
- Production read-only check of the schema field: waits on the user's word (#5035); the PR records it.

### Platforms

macOS: everything above. Linux: PR CI (CLI, backend, Desktop Flutter tests, the e2e file). Windows: PR CI's Windows CLI
job runs the unit specs, including the tool connection's fake socket; a real write guest on Windows (Share inline in the
core's process, the tool connection over the daemon pipe) needs a Windows computer with the isolated stack: **needs the
user**. Phone: the unit and widget tests above on both targets' Dart code; no device check is planned.

## Open questions

None. The seven answers on #5035 are folded into the tasks above.
