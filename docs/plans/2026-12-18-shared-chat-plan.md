# Chat for a shared agent on the phone (#5676) Implementation Plan

> **For agentic workers:** execute with docs/joining/phases.md phase 3, task by task. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** The phone shows a shared agent's Chat. It holds the turns since the guest's current grant began and follows
them live. A guest with control can also send in it. Everything goes over #5627's sealed guest path, with no core and no
backend change.

**Architecture:** The owner's Share process answers two new sealed observer requests (`observer_chat_read`,
`observer_chat_send`) and pushes `observer_chat_events`. It reads the agent's history over tool connections of its own to
the owner's daemon (`session_get`, `agents_watch`, `message`), filtered by a mark saved on each grant. The guest's
computer passes the frames through its Share relay and its window, with chat allowlists and a chat budget. The phone
routes a shared agent's Chat through its `SharedWindow`.

**Tech Stack:** TypeScript (cli, vitest), Dart/Flutter (mobile, flutter_test).

**Spec:** `docs/plans/2026-12-18-shared-chat-design.md`, with the leader's decisions Q1-Q5 (2026-12-18) as the brief
gives them, and the leader's answers A1-A7 (2026-12-18) to this plan's draft questions, folded into the spec.

## Global Constraints

- **Frames.** Each hop's allowlist names exactly these:
  - `observer_chat_read {requestId, agentId, before?}` rides `observer_frame`. It is answered by
    `observer_chat_page {requestId, events, before?, more}`, or `{requestId, error}`.
  - `observer_chat_events {agentId, events}` goes from the owner to the guest, with no request.
  - `observer_chat_send {requestId, agentId, content}` rides `observer_input` (`inputFrame` is true for it). It is
    answered by `observer_chat_send_result {requestId, ok: true}`, or `{requestId, error}`.
- **Codes.**
  - From the owner: `NOT_ALLOWED`, `VIEW_ONLY`, `NOT_HELD`, `INVALID`, `TOO_LARGE`, `UNAVAILABLE`.
  - From the guest's relay, as `<type>_result`: `VIEW_ONLY`, `TOO_LARGE`, `BUSY`, `UNSUPPORTED`.
- **A page.** Events go oldest first, and pages go back from the newest. A page holds at most 40 turns
  (`CHAT_PAGE_TURNS`) and 256 KiB of event JSON (`CHAT_PAGE_MAX_BYTES = 256 * 1024`). It is one frame, up to 256 KiB (A2). A read
  stops at 10 s (`CHAT_PAGE_DEADLINE_MS`) with what it has, and says `more: true`.
- **Live.**
  - Chat moves per turn: at a turn's start, at a question and at a turn's end, never at each tool step (A1). The tool
    watch tells states only. The pull request body says this plainly.
  - At most 1 history read a second for each agent (`CHAT_READ_EVERY_MS = 1000`). Changes inside that second are
    coalesced.
  - A push walks back at most 4 turns (`CHAT_PUSH_TURNS`).
  - Share runs at most 4 `session_get` at once (`CHAT_READS_AT_ONCE`).
- **The mark.**
  - It is `{sessionId: string | null, cursor: string | null}`, each at most 256 characters (512 bytes together).
  - `cursor: null` is the session's start: an empty session at the grant's start, or no session at all (A5).
  - It is saved on the grant record as `mark`, and `null` means not taken yet.
  - It never leaves the owner's computer.
- **A send.** `content` must be a non-blank string (`INVALID`). `JSON.stringify(content)` must be at most 32 KiB in
  UTF-8 (`CHAT_SEND_MAX_BYTES = 32 * 1024`), checked on the guest's computer and on the owner's: both answer
  `TOO_LARGE` (A2).
- **What a guest gets** (`chatEvent`, the fields the phone's Chat draws):
  - `user_message {content}`.
  - `text_delta {content, commentary?}`.
  - `tool_start {id, tool, input}`, where `input` is a summary string of at most 160 characters, from its first line.
  - `tool_end {id, tool, isError}`.
  - Each `content` is cut to 64 KiB (`CHAT_TEXT_MAX_BYTES`).
  - Everything else is dropped: thinking, images, tool output, compaction, `done`, sub-agent ends.
  - Live adds `turn_started {}` and `turn_ended {}`, which carry no content.
- **Measures.** They are Share's fixed-word log lines, `[share] <word>`:
  - `share_chat_read` for each page served, `share_chat_send` for each accepted send, and `share_chat_refused` for each
    refusal.
  - Each refusal also logs one `[share] chat <CODE>` line.
  - None of them holds content, a name, an email or an id.
- **The guest's computer.** Each window gets a `chat` budget a minute: 120 frames and 4 MiB (`remoteWindows.ts`
  `PER_MINUTE.chat`). The window's other budgets do not change.
- **Phone copy.** The PO checks it in the pull request.
  - Chat unavailable: `Update Harness on the owner's computer`.
  - Ended: `sharedEndText` (`Access removed` / `Sharing ended`).
  - Question: the existing `Answer in terminal`.
  - A refused send flashes `✗ View only` (`VIEW_ONLY`), `✗ Typing is paused` (`NOT_HELD`), or `✗ not sent` (anything
    else).
- **What does not change.**
  - Nothing under `cli/src/core/`, `backend/` or `desktop/lib/` changes, and nor does `cli/src/services/sharing.ts`.
  - Nothing is written to disk on the phone or on the guest's computer.
  - No chat frame type is written to the phone's log (`ws_conn.dart` `_unlogged`).
- **Platforms.** The CLI runs on macOS, Linux and Windows, with no platform code. The phone runs on iOS and Android, with
  the same Dart.
- **The MacbookPro.**
  - Nothing that spawns `codex` runs here: no `npm run test:core`, no `python3 scripts/local-checks.py --run`, nothing
    under `cli/e2e`.
  - Allowed: named vitest specs under `cli/src/sharing/`, `cli/src/lib/e2ee/applicationFrames.spec.ts`, and
    `npm run test:sharing`. They use fakes only; `viewer.tied.spec.ts` starts a stand-in `chrome`.
  - Never run `src/engines/kit/launchExecutable.spec.ts`, `src/engines/codex/*` or `e2e/*` here.

## Decisions this plan makes ("Left to the builder" in the spec)

- **One page is one turn.** A `session_get {sessionId, limit: 1}` page is the newest turn, because a page starts at a
  turn's first line (`lib/transcriptPages.ts` `pageBefore`; Claude's `claudePageLine`). Its `oldestCursor` names that
  turn.
  - The mark is the newest turn's cursor at the grant's start.
  - A read walks back one turn per `session_get`, from the newest, and stops at the mark, which it leaves out.
  - So the turn that was running when the grant began is shown neither in a read nor live (Q1: turns since the grant
    began).
- **Only the agent's current session is read,** as the phone's own Chat reads it (A4). In the mark's session that means
  the turns after the mark. A later session is read from its start only when Task 18's `laterSessionShown` says it
  began empty; otherwise it is live-only (A4).
- **No cursor, no Chat.** A session whose newest page has events but no cursor of 1-256 characters gives an empty page
  and no live push, not even the turn markers (A6).
- **A `before` the guest sends is read only if Share handed it to that observer.** Share keeps the last 64 it handed each
  one. Any other `before` gets an empty page with `more: false`, and no `session_get`. A forged older cursor never
  reaches the core.
- **Chat has tool connections of its own** (`ChatLinks`), opened with the `toolLink` factory that write guests already
  use. So `services/sharing.ts` does not change.
  - A link watches at most 8 agents (core `toolWatches.ts` `TOOL_WATCH_MAX_AGENTS`), so Share holds one per 8 shared
    agents that have a Chat open. That is at most 13 at Share's 100 observers.
  - A lost link is opened again once, at once. If that fails, `tool_link_failed <code>` is logged.
- **A grant's mark is taken while it is null:**
  - right after a fresh invite or derive;
  - when Share starts, for grants saved before this release;
  - on the 30 s tick;
  - on a guest's first read.

  It is never taken for an agent Share cannot resolve; that grant is tried again later.
- **Pushes are filtered for each observer.**
  - Only events after its join point pass. The join point is the newest turn and event count its last read without
    `before` saw.
  - Nothing from its grant's mark turn or before passes.

## Review Focus

1. **A turn running when the grant began, still running while the guest watches:** none of it reaches the guest, in a
   read or live. Tests: Task 3 "running turn", Task 5 "mark turn".
2. **The owner removes the same email and adds it back while the guest's read is in flight:** the grant id stays and the
   mark is new, so the page is dropped. Test: Task 6 "re-add mid-read".
3. **Two guests of one agent, each with its own mark and join point:** each gets only its own events. Test: Task 5 "two
   observers".
4. **The owner's daemon restarts while a window is open,** so Share's tool link drops. Pushes resume, the missed turns
   (at most 4) come once, and nothing from before a mark comes. Tests: Task 4 "link lost", Task 5 "after a lost link".
5. **A 100 KB paste in the guest's composer:** it is refused on the guest's computer (`TOO_LARGE`), and the window stays
   open. The backend closes a guest message past 64 KiB. A forged one past the relay is refused `TOO_LARGE` on the
   owner. Tests: Task 8 "too large", Task 7 "content", Task 14 "send codes".
6. **The agent resumes an older conversation while a guest watches** (a new session id holding older turns): nothing
   from it reaches the guest, in a read or live. Tests: Task 18 per path, Task 5 "live-only session".

---

### Task 1: Chat frame names, their sealing, and the send as input (CLI)

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/sharing/protocol.ts`, `cli/src/sharing/input.ts`
- Test: `cli/src/sharing/input.spec.ts`, `cli/src/lib/e2ee/applicationFrames.spec.ts`

**Interfaces:**
- Produces, in `protocol.ts`:
  - `CHAT_READ = 'observer_chat_read'`
  - `CHAT_PAGE = 'observer_chat_page'`
  - `CHAT_EVENTS = 'observer_chat_events'`
  - `CHAT_SEND = 'observer_chat_send'`
  - `CHAT_SEND_RESULT = 'observer_chat_send_result'`
  - `SHARE_REQUEST_TYPES` gains `CHAT_READ` and `CHAT_SEND`, so every client seals them, as it seals
    `shared_window_open`.
- Produces, in `input.ts`:
  - `CHAT_SEND_MAX_BYTES = 32 * 1024`
  - `chatContentError(value: unknown): 'INVALID' | 'TOO_LARGE' | null`: `INVALID` for a non-string or a blank one,
    `TOO_LARGE` for a string whose JSON is over the bound, `null` for one that fits (A2).
  - `INPUT` gains `CHAT_SEND`, so the owner and the relay agree it rides `observer_input`.

- [ ] **Step 1: Write the failing tests.**
  - `input.spec.ts`:
    - `inputFrame(CHAT_SEND, {})` is `true`, and `inputFrame(CHAT_READ, {})` is `false`.
    - `chatContentError('x'.repeat(32 * 1024 - 2))` is `null`. (Its JSON is exactly 32,768 bytes, quotes included.)
    - `chatContentError('x'.repeat(32 * 1024 - 1))` is `'TOO_LARGE'`.
    - `chatContentError('  \n')` and `chatContentError(5)` are `'INVALID'`.
  - `applicationFrames.spec.ts`:
    - `encryptDownFrame` is true for both chat requests.
    - `encryptRpcResult('observer_chat_send_result')` is true.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/input.spec.ts src/lib/e2ee/applicationFrames.spec.ts`. It
  fails on missing exports.
- [ ] **Step 3:** Add the constants, `chatContentError` and the two set entries. Each gets a comment that says why.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green. `input.spec.ts` is in `architecture.coreSpecs.txt`: the `cli-core`
  receipt runs on the Mac Studio.

### Task 2: The grant's mark (grants.ts)

**Effort:** xhigh (data, migration). **Depends on:** none.

**Files:**
- Modify: `cli/src/sharing/grants.ts`
- Test: `cli/src/sharing/grants.spec.ts`

**Interfaces:**
- Produces:

```ts
export type ChatMark = { sessionId: string | null; cursor: string | null }
// HarnessGrant gains `mark: ChatMark | null` (schema: each field z.string().min(1).max(256).nullable();
// the whole `.nullable().default(null).catch(null)`: a mark from a later version that this one cannot read is
// taken again, and the file stays readable)
HarnessGrantStore.marked(id: string, expiresAt: string, mark: ChatMark): boolean
HarnessGrantStore.unmarked(machineId: string): HarnessGrant[]   // live, not revoked, not expired, mark null
```

- **A grant is fresh when** `!previous || previous.revoked || Date.parse(previous.expiresAt) <= now`.
  - In `invite()` and `derive()`, a fresh grant gets `mark: null`. Any other grant keeps `previous.mark`.
  - That covers: a first invite, an add after a revoke, an invite after expiry, and a derived grant taken over after a
    revoke.
- **`marked()` sets the mark and saves it only when** the grant exists, is not revoked, has `mark === null`, and has the
  `expiresAt` it was given. An add after a revoke changes `expiresAt`, so a mark read for the old grant is refused.
- **Who reads `harness-shares.json`:** only `HarnessGrantStore` (searched on 2026-12-18). `core/api.ts` names the file
  as Share's state, and nothing else reads it. `hookServer.ts`, `core/main.ts` and `core/gatewayLink.ts` name the
  backend's `/api/harness-shares` route, not the file. `sync()` publishes chosen fields, so `mark` never reaches the
  backend (Task 6 test).

- [ ] **Step 1: Write the failing tests.**
  - A first invite gives `mark: null`. `marked(id, expiresAt, {sessionId: 's', cursor: 'c3'})` returns `true`, and a
    new store read from the same file holds that mark.
  - **Kept:** a live invite given again (with days, without days, switched read→write and back) keeps the mark.
  - **Fresh:** `revoke()` then `invite()` gives `null`, and so does `invite()` after `expiresAt` has passed.
  - **derive():**
    - A new grant gets `null`.
    - A live derived grant that is renewed or renamed keeps its mark.
    - A derived grant taken over after a revoke gets `null`.
    - A person's invite over a live derived grant keeps its mark.
  - **Refused:** `marked()` returns `false` and leaves the file's bytes unchanged for a revoked grant, for a changed
    `expiresAt`, and for a mark already set.
  - **Legacy:** a file whose records have no `mark` key loads with `mark: null`, and `unmarked('m')` lists them.
  - **Rollback:** a record with a key this version does not know (`future: 1`) loads. That is what the previous release
    does with `mark` (zod strips unknown keys).
  - **Malformed:** a record whose `mark.cursor` is 300 characters loads with `mark: null`.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/grants.spec.ts`. It fails.
- [ ] **Step 3:** Add the schema, the fresh rule, `marked` and `unmarked`.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 3: Reading a shared agent's chat (chat.ts)

**Effort:** xhigh (security: no turn from before the grant). **Depends on:** Tasks 2, 4.

**Files:**
- Create: `cli/src/sharing/chat.ts`
- Test: `cli/src/sharing/chat.spec.ts`

**Interfaces:**
- Consumes: `ChatMark` (Task 2), and `ChatRequests` and `ChatUnavailable` (Task 4).
- Produces:

```ts
export const CHAT_PAGE_TURNS = 40, CHAT_PAGE_MAX_BYTES = 256 * 1024, CHAT_TEXT_MAX_BYTES = 64 * 1024,
  CHAT_PAGE_DEADLINE_MS = 10_000
export interface ChatEvent { type: 'user_message' | 'text_delta' | 'tool_start' | 'tool_end' | 'turn_started' | 'turn_ended'; payload: Record<string, unknown> }
export interface Turn { cursor: string; events: ChatEvent[]; hasMore: boolean }
export interface Position { sessionId: string; cursor: string; index: number }   // index: projected events seen
export interface ChatPage { events: ChatEvent[]; before?: string; more: boolean; from?: Position }
export function chatEvent(event: unknown): ChatEvent | null
export function toolSummary(input: unknown): string    // mobile chat_transcript.dart toolInputSummary, ported
export const NO_CURSOR = 'no_cursor'
export function turnBefore(requests: ChatRequests, sessionId: string, before?: string): Promise<Turn | null | typeof NO_CURSOR>
export function markOf(requests: ChatRequests, sessionId: string | null): Promise<ChatMark>
export function chatPage(requests: ChatRequests,
  at: { sessionId: string; mark: ChatMark; laterShown: boolean; before?: string }, now?: () => number): Promise<ChatPage>
```

- **`turnBefore`** sends one `session_get {sessionId, limit: 1, before?}`.
  - An `error` throws `ChatUnavailable`.
  - It answers `null` for `staleCursor` and for no events.
  - It answers `NO_CURSOR` for events whose `oldestCursor` is not a string of 1-256 characters (A6).
  - Otherwise it answers the turn, projected by `chatEvent`.
- **`markOf`:**
  - A null session gives `{sessionId: null, cursor: null}`.
  - A null turn (an empty session) gives `{sessionId, cursor: null}`: the session's start, so the guest reads every turn
    of it (A5).
  - `NO_CURSOR` gives `{sessionId, cursor: null}` too. It shows nothing, because every read of that session meets
    `NO_CURSOR` (A6).
  - Otherwise it gives `{sessionId, cursor: turn.cursor}`.
- **`chatPage`:**
  - In the mark's session (`sessionId === mark.sessionId`) it reads back to `stopAt = mark.cursor`; a null cursor is
    the session's start (A5).
  - In a later session: from its start when `at.laterShown`; otherwise it is live-only, and the page is empty with
    `more: false`, after one `turnBefore` that sets `from` (A4).
  - It walks with `turnBefore`, starting at `before`, one turn after another:
    - Its first `turnBefore` answering `NO_CURSOR` gives an empty page, `more: false`, no `from`. A later one ends the
      page there with `more: false` (A6).
    - It stops with `more: false` at a null turn, at a turn whose cursor is `stopAt` (which it leaves out), or after a
      turn with `hasMore: false`.
    - It stops with `more: true` at 40 turns, at the deadline, or at a turn that does not fit in what is left of 256 KiB.
  - A first turn that alone is over 256 KiB keeps its newest events that fit, and the page says `more: true`.
  - `before` in the answer is the cursor of the oldest turn collected.
  - `from` is set only when `before` was not given. It is the newest turn's position (its projected event count), even
    when that turn is `stopAt`.

- [ ] **Step 1: Write the failing tests.** A fake `ChatRequests` serves scripted turns `c1..cN` in sessions `s1` and
  `s2`, and counts its calls.
  - **After the mark:** mark `{s1, c3}`, turns `c1..c6`. The events are those of `c4..c6`, oldest first, with
    `more: false` and `before: 'c4'`.
  - **Running turn:** mark `{s1, c6}`, where `c6` has grown since the grant. The page is empty, with `more: false` and
    `from.cursor === 'c6'`.
  - **Later session:** mark `{s1, c3}`, current session `s2` with turns `d1..d3`. With `laterShown: true` the page
    holds all of `d1..d3`. With `laterShown: false` it is empty, `more: false`, `from.cursor === 'd3'` (A4).
  - **Empty session at the mark:** mark `{s1, null}`, then turns `c1..c3` are written. The page holds all of `c1..c3`
    (A5). Mark `{null, null}` with current session `s2`, `laterShown: true`, gives all of `s2`.
  - **No cursor:** a session whose page has events and no `oldestCursor` gives an empty page, `more: false`, no `from`
    (A6).
  - **40 turns:** 45 turns after the mark give 40, with `more: true`. The next page, from the returned `before`, holds
    the remaining 5, with `more: false`.
  - **Bytes:** two turns of 150 KiB each give a page of one, with `more: true`. A single turn of 300 KiB gives its newest
    events within 256 KiB.
  - **Deadline:** with a fake clock that moves 6 s per call, the page stops after 2 turns, with `more: true`.
  - **Stale:** `staleCursor`, or no `oldestCursor`, gives an empty page with `more: false`. A `session_get` error throws
    `ChatUnavailable`.
  - **`chatEvent`:**
    - `thinking_delta`, `thinking_title`, `context_compact`, `done` and `subagent_finished` give `null`.
    - `user_message` loses its `images`.
    - `tool_end` loses `output`, `outputTail`, `summary` and `subagent`.
    - `tool_start` with input `{command: 'npm test\nrm x'}` gives `'npm test'`.
    - A 70 KiB `text_delta` is cut to 64 KiB.
  - **`toolSummary`:** it gives what the phone's `chat_transcript_test.dart` cases expect, `{file_path: '/a/b.dart'}`
    and `null` among them.
  - **`markOf`:**
    - No session gives `{null, null}`.
    - An empty transcript gives `{s1, null}`.
    - Turns give `{s1, c6}`.
    - A 300-character cursor gives `{s1, null}`, and a page of that session is then empty (no turn from its start).
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/chat.spec.ts`. It fails.
- [ ] **Step 3:** Write `chat.ts`. Its top comment says why a turn is the unit (Q1), why `before` is never trusted, and
  why a session without cursors shows nothing (A6).
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 4: Share's chat links (chatLinks.ts)

**Effort:** xhigh (concurrency). **Depends on:** none.

**Files:**
- Create: `cli/src/sharing/chatLinks.ts`
- Test: `cli/src/sharing/chatLinks.spec.ts`

**Interfaces:**
- Consumes: `ToolLinkHandlers` and `ShareToolLink` (`toolLink.ts`), and `ShareMeasure` (`guestStreams.ts`, its existing
  words `tool_link_failed <code>` and `tool_link_lost`).
- Produces:

```ts
export const CHAT_WATCH_PER_LINK = 8           // core/toolWatches.ts TOOL_WATCH_MAX_AGENTS: never imported from the core
export const CHAT_REQUEST_TIMEOUT_MS = 20_000
export class ChatUnavailable extends Error {}
export interface ChatRequests { request(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> }
export interface ChatLinksDeps {
  connect(handlers: ToolLinkHandlers): Promise<Pick<ShareToolLink, 'send' | 'close'>>
  heard(agentId: string, type: string, payload: Record<string, unknown>): void
  measure(name: ShareMeasure): void
}
export class ChatLinks implements ChatRequests {
  request(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>>  // ChatUnavailable on timeout, loss, no link
  post(type: string, payload: Record<string, unknown>): Promise<boolean>   // `message`: no answer to wait for
  watch(agentId: string): Promise<boolean>
  unwatch(agentId: string): void
  stop(): void
}
```

- **Requests.** Each carries `requestId: 'chat:<n>'` and is answered by that id, whatever the reply's type.
- **Pushes.** `agent_activity`, `turn_ended`, `commander_question` and `commander_question_close` go to `heard`, by
  `payload.agentId`.
- **Watches.** Each change sends the link's whole set in `agents_watch`. A new agent goes to the first link with room,
  or to a new link.
- **Closing.** A link with no agent and no request waiting closes.
- **The daemon closes a link:**
  - its waiting requests reject;
  - `tool_link_lost` is logged;
  - its agents are watched again on one new link, at once;
  - if that link fails, `tool_link_failed <code>` is logged and they wait for the next link this pool opens.

- [ ] **Step 1: Write the failing tests.** A fake `connect` makes links that record frames and can answer or close.
  - **Answers:** a request resolves on a reply with its `requestId`, whatever the type. It rejects `ChatUnavailable`
    after 20 s (fake timers), and when its link closes.
  - **Nine agents:** they make 2 links. The first link's last `agents_watch` lists 8 agents. Unwatching the 9th closes
    the second link.
  - **Pushes:** a push reaches `heard(agentId, type, payload)`. A reply with an id nobody waits for goes nowhere.
  - **Link lost:** the daemon closes a link. `tool_link_lost` is logged, a new link opens, and its `agents_watch` names
    the same agents.
  - **Connect fails:** `tool_link_failed DAEMON_UNREACHABLE` is logged, and `request` rejects `ChatUnavailable`.
  - **`post`:** it sends `message` and resolves `true`, or `false` when no link opens. `stop()` closes every link and
    rejects the waiting requests.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/chatLinks.spec.ts`. It fails.
- [ ] **Step 3:** Write `chatLinks.ts`.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 5: Following a shared agent live (chatLive.ts)

**Effort:** xhigh (concurrency, security). **Depends on:** Tasks 2, 3, 4.

**Files:**
- Create: `cli/src/sharing/chatLive.ts`
- Test: `cli/src/sharing/chatLive.spec.ts`

**Interfaces:**
- Consumes: `chatPage`, `turnBefore`, `NO_CURSOR`, `ChatEvent`, `Position` (Task 3), `ChatLinks` (Task 4), `ChatMark` (Task 2).
- Produces:

```ts
export const CHAT_READ_EVERY_MS = 1000, CHAT_PUSH_TURNS = 4, CHAT_HANDED_MAX = 64, CHAT_READS_AT_ONCE = 4
export interface ShareChatDeps {
  links: Pick<ChatLinks, 'request' | 'post' | 'watch' | 'unwatch' | 'stop'>
  sessionOf(agentId: string): string | null
  laterShown(agentId: string): boolean   // Task 18's laterSessionShown for the agent's current session
  push(connId: string, agentId: string, events: ChatEvent[]): void
  now?: () => number
}
export class ShareChat {
  read(connId: string, agentId: string, mark: ChatMark, before?: string): Promise<ChatPage>
  heard(agentId: string, type: string, payload: Record<string, unknown>): void
  send(agentId: string, content: string): Promise<boolean>
  unfollow(connId: string): void
  stop(): void
}
```

- **`read`:**
  - A `before` not among the last 64 handed to `connId` gives an empty page, `more: false`, and no request.
  - A read without `before` sets `connId`'s join point (`page.from`) and its mark, and follows the agent. The agent is
    watched once, however many observers it has.
  - Every page's `before` is handed to `connId`.
  - With no session (`sessionOf` null), the page is empty.
  - `chatPage` gets `laterShown: deps.laterShown(agentId)` when the current session is not the mark's.
- **`heard`:**
  - `agent_activity` with `state: 'working'` queues `turn_started {}`. `turn_ended` queues `turn_ended {}`. Each of
    those, and each question event, asks for a read.
  - Reads are paced at 1 a second per agent. Asks inside a second are coalesced into one read at the second's end. A read
    asked while one runs reads once more after it.
- **The push read:**
  - It walks back from the newest turn (`turnBefore`) to the agent's last pushed position. It takes that turn's events
    after its index, and at most 4 turns in all. In a new session it takes that session's newest 4 turns when
    `laterShown(agentId)`; otherwise the new session is live-only: its position becomes the newest at once, and nothing
    from before is pushed (A4).
  - A walk that meets `NO_CURSOR` pushes nothing, not even the markers (A6).
  - It sends each observer the queued `turn_started`, then its events, then `turn_ended`.
  - An observer gets only events after its own join point. When its mark is in this session, it gets nothing from the
    mark turn or before it (a mark turn missing from the walk lies before all of it).
  - Then the agent's position becomes the newest.
  - A read that fails pushes the markers alone.
- **`unfollow`:** when the last observer of an agent goes, the watch goes, and so do the agent's state, its timer and
  its last position.
- **`send`:** it posts `message {agentId, content}`.

- [ ] **Step 1: Write the failing tests.** Fake links serve scripted turns; fake timers.
  - **Follow once:** two observers read the same agent. `watch` is called once. When both unfollow, the agent is
    unwatched and its state is gone (`followed()` test hook empty).
  - **Markers:** a `working` event gives one `session_get` and the push `[turn_started, …new events]`. `turn_ended`
    gives `[…new events, turn_ended]`.
  - **Pacing:** 5 events within 300 ms give 2 reads: one at once and one at +1,000 ms. No two reads are ever less than
    1 s apart.
  - **Two observers:** A follows at `c2:3` and B at `c4:1`, and a push covers `c2..c5`. A gets `c2[3..]..c5`. B gets
    `c4[1..]` and `c5`.
  - **Mark turn:** an observer whose mark is the running turn `c6` gets the markers, but none of `c6`'s events. `c7`'s
    events reach it.
  - **Walk-back:** a baseline 3 turns behind gives those turns once. A baseline 6 behind gives the newest 4 only.
  - **New session:** after a session change with `laterShown` true, the push holds the new session's newest turn. A
    mark from another session passes it all (A4).
  - **Live-only session:** after a session change with `laterShown` false to a session of 3 older turns, the push holds
    none of them. A turn written after it reaches the observer.
  - **No cursor:** a `working` event on an agent whose page has no cursor pushes nothing (A6).
  - **Handed:** an unhanded `before` gives an empty page and 0 requests. A handed one pages from there. Only the last 64
    are kept.
  - **After a lost link:** once the link is watched again, the next event pushes the missed turns once.
  - **Reads at once:** 6 agents reading together have at most 4 `session_get` outstanding.
  - **`send`:** it posts `message {agentId, content}` and resolves what `post` resolves. `stop()` clears every timer.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/chatLive.spec.ts`. It fails.
- [ ] **Step 3:** Write `chatLive.ts`. Its comment says why live moves at a turn's start, a question and a turn's end
  (the tool watch tells states only: A1).
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 6: The owner's read, live pushes and marks (owner.ts)

**Effort:** xhigh (security, data). **Depends on:** Tasks 1, 2, 3, 4, 5, 18.

**Files:**
- Modify: `cli/src/sharing/owner.ts`, `cli/src/sharing/guestStreams.ts` (`ShareMeasure` gains `share_chat_read` and
  `share_chat_refused`)
- Test: `cli/src/sharing/owner.spec.ts`

**Interfaces:**
- Consumes: `ShareChat` (Task 5), `ChatLinks` (Task 4), `markOf` (Task 3), `CHAT_READ` and `CHAT_PAGE` (Task 1),
  `grants.marked`, `grants.unmarked` (Task 2), and `laterSessionShown` (Task 18).
- **Construction.** When `deps.toolLink` is given, the owner builds `ChatLinks` with that factory, `heard` pointing to
  the chat, and `measure`. It then builds `ShareChat` with:
  - `sessionOf: id => deps.resolveAgent(id)?.sessionId ?? null`;
  - `laterShown: id => { const agent = deps.resolveAgent(id); return !!agent && laterSessionShown(agent) }`;
  - `push`, which sends `CHAT_EVENTS {agentId, events}` through `this.send`, so the grant is checked again on every push.
- **Welcome:** `{ ...welcome, input: true, ...(chat ? { chat: true } : {}) }`.
- **`OBSERVER_FRAMES` gains `CHAT_READ`.** In `receive`, after the outer and input checks, `CHAT_READ` goes to
  `chatRead`:
  - **Refused `NOT_ALLOWED`:** a link's viewer, no grant, or `p.agentId !== grant.agentId`. Without chat the answer is
    `UNAVAILABLE`.
  - **The mark:** `grant.mark ?? await takeMark(grant)`. A failure answers `UNAVAILABLE`.
  - **`before`:** kept only when it is a string of 1-256 characters.
  - **Before sending:** read the grant again (`invitation`). Send nothing, and unfollow, if it is gone or its mark is no
    longer the one read under.
  - **The answer:** `CHAT_PAGE {requestId, events, before?, more}`, then `measure('share_chat_read')`.
  - **Each refusal:** `CHAT_PAGE {requestId, error}`, then `measure('share_chat_refused')`, then
    `console.log('[share] chat <CODE>')`.
- **`close()`** unfollows first. `stop()` stops the chat.
- **`takeMark(grant)`:**
  - An agent that does not resolve throws, so the mark stays null.
  - Otherwise `markOf(links, sessionOf(agentId))`, then `grants.marked(grant.id, grant.expiresAt, mark)`.
  - Called after each invite in `manageOne` (awaited, errors kept as null), and after `deriveLocally` for the grants it
    invited.
  - `markMissing()`, one pass at a time, runs at start and on every 30th tick, over `grants.unmarked(machineId)`, one
    grant after another.

- [ ] **Step 1: Write the failing tests.** These go through `receive` with sealed frames, as the file's `connect`,
  `request` and `read` do. A fake `toolLink` serves `session_get`, `agents_watch` and `message`.
  - **Welcome:** it says `chat: true` with `toolLink`, and has no `chat` without one. A read without `toolLink` is
    answered `UNAVAILABLE`.
  - **After the mark:** invite at turn `c3`, then turns `c4` and `c5` are added. The read grant's page holds `c4` and
    `c5`'s events only.
  - **Refusals:** a link's viewer, and another `agentId`, are answered `NOT_ALLOWED`. The log lines match
    `/^\[share\] (share_chat_(read|send|refused)|chat [A-Z_]+)$/` and hold no typed word.
  - **Revoke mid-read:** `harness_share_remove` while `session_get` is held. The observer gets no `CHAT_PAGE`.
  - **Re-add mid-read:** remove and invite (a new mark) while the read is held. The page is dropped.
  - **Marks:**
    - A fresh invite makes exactly one `session_get {limit: 1}` and saves the mark.
    - An invite given again while live makes no `session_get`, and neither does a switch read→write.
    - Remove then invite takes a new mark.
    - A legacy grant (no `mark`) is marked at start.
    - An agent that does not resolve stays null, and is marked on the 30 s tick once it resolves.
    - A grant read with a null mark is marked, then paged.
    - An agent shared before its first prompt (empty session): after two turns, the read holds both (A5).
    - The published `PUT` body has no `mark`.
  - **Live:** after a read, `agent_activity working` brings the observer `CHAT_EVENTS`. After a revoke (observer closed),
    nothing comes. An observer the tick closes as expired is unfollowed.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/owner.spec.ts`. The new tests fail.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run `cd cli && npx vitest run src/sharing/owner.spec.ts src/sharing/guestStreams.spec.ts`. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 7: The owner's send (owner.ts, guestStreams.ts)

**Effort:** xhigh (security). **Depends on:** Tasks 1, 6.

**Files:**
- Modify: `cli/src/sharing/owner.ts`, `cli/src/sharing/guestStreams.ts`
- Test: `cli/src/sharing/owner.spec.ts`, `cli/src/sharing/guestStreams.spec.ts`

**Interfaces:**
- Produces: `GuestStreams.holds(connId: string): boolean`, which is true while the guest holds a controlling stream. It
  also adds `share_chat_send` to `ShareMeasure`.
- `CHAT_SEND` is input, so it is read only inside `observer_input`. The checks run in this order:
  1. `NOT_ALLOWED`: a link's viewer, no grant, or another `agentId`.
  2. `VIEW_ONLY`: `!this.writes(observer, grant)`.
  3. `NOT_HELD`: `!this.guests.holds(connId)`.
  4. `INVALID` or `TOO_LARGE`: `chatContentError(p.content)`.
  5. `UNAVAILABLE`: `!(await chat.send(agentId, content))`.

  It answers `CHAT_SEND_RESULT {requestId, ok: true}` and measures `share_chat_send`. Each refusal answers
  `{requestId, error}`, measures `share_chat_refused` and logs `[share] chat <CODE>`.

- [ ] **Step 1: Write the failing tests.**
  - **View-only refusal on the owner's daemon:** a read grant sends `CHAT_SEND` sealed in `observer_input`, as a forged
    or late relay would. The answer is `{error: 'VIEW_ONLY'}`, no `message` reaches any tool link, and
    `[share] chat VIEW_ONLY` is logged once.
  - **Holding control:**
    - A write grant that holds no control is answered `NOT_HELD`.
    - After `terminal_open {takeover: true}` is answered ready and controlling, the send is answered `ok`, and
      `message {agentId: 'agent', content}` leaves on the chat link.
    - Once the owner takes control back (`terminal_closed TERMINAL_TAKEN_OVER`), the answer is `NOT_HELD` again.
  - **Revoke in flight:** `harness_share_remove` waiting on an earlier publish leaves the grant withdrawn. The answer is
    `VIEW_ONLY`.
  - **Outer frame:** `CHAT_SEND` sealed in `observer_frame` closes the window as `Invalid observer message` and measures
    `input_refused_outer`.
  - **Content:** `''`, `'   '` and a number are answered `INVALID`. A 32 KiB + 1 JSON string sealed past the relay is
    answered `TOO_LARGE` (A2). Another `agentId` is answered `NOT_ALLOWED`.
  - **`guestStreams.spec.ts`:** `holds` is false before an open, true after a controlling ready, and false after release
    or a take.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/owner.spec.ts src/sharing/guestStreams.spec.ts`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 8: The guest's relay passes chat (relay.ts)

**Effort:** xhigh (security). **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/sharing/relay.ts`
- Test: `cli/src/sharing/relay.spec.ts`

**Interfaces:**
- Consumes: `CHAT_*`, `chatContentError` and `inputFrame` (Task 1).
- **Allowlists.** `READ_FRAMES` gains `CHAT_READ`. `WRITE_FRAMES` gains `CHAT_SEND`. A read share's `CHAT_SEND` is
  therefore answered `observer_chat_send_result {requestId, error: 'VIEW_ONLY'}` by the existing branch.
- **`chats`** is the owner's welcome `chat === true`. Without it, both chat requests are answered `<type>_result`
  `{requestId, error: 'UNSUPPORTED'}` and nothing leaves (A3).
- **Size.** A `CHAT_SEND` for which `chatContentError(content)` is `'TOO_LARGE'` is answered `TOO_LARGE` (A2). It never
  reaches the backend, which would close the whole window past 64 KiB.
- **`sending`.** The relay keeps the `requestId`s of chat sends queued or sent and not answered.
  - `observer_input_refused` and the pump's drop of queued input both answer each one `VIEW_ONLY`.
  - The owner's `CHAT_SEND_RESULT` clears its id, and `detach` clears them all.
- **`post`.** Its `refused` payload becomes a `refuse: () => void` callback. A full queue answers a chat send `BUSY`,
  while terminal input keeps `terminal_error TERMINAL_INPUT_FAILED`.

- [ ] **Step 1: Write the failing tests.**
  - **Read share:** `CHAT_READ` leaves sealed in `observer_frame`. `CHAT_SEND` is answered `VIEW_ONLY` locally, and the
    socket gets nothing.
  - **Write share:** `CHAT_SEND` leaves sealed in `observer_input`. With content of exactly the bound, the outer message
    is under 65,536 bytes.
  - **Older owner:** a welcome without `chat` answers both requests `UNSUPPORTED`, and the socket gets nothing.
  - **Too large:** the bound + 1 is answered `TOO_LARGE`.
  - **Input refused:** `observer_input_refused` with a send out answers it `VIEW_ONLY`, once.
  - **Write removed:** `terminal_closed WRITE_REMOVED` with a send queued answers it `VIEW_ONLY`, and it is never sent.
  - **Queue full:** 256 queued pieces make the next send `BUSY`.
  - **Down:** the owner's `CHAT_PAGE`, `CHAT_EVENTS` and `CHAT_SEND_RESULT` reach the sink as they are.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/relay.spec.ts`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 9: A window's chat budget (remoteWindows.ts)

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/sharing/remoteWindows.ts`
- Test: `cli/src/sharing/remoteWindows.spec.ts`

**Interfaces:**
- `Paced` gains `'chat'`. `CHAT_PAGE`, `CHAT_EVENTS`, `CHAT_SEND_RESULT` and `'observer_chat_read_result'` count in it,
  not in `json`.
- `PER_MINUTE.chat` is `{ frames: 120, bytes: 4 * MiB }`. Its comment says why: one push a second and the pages a person
  scrolls. It is not a share of a link budget, because the backend carries `observer_*` frames on its general path
  (`adapterWs.ts`).
- The first drop of a minute measures `remote_window_capped chat`.

- [ ] **Step 1: Write the failing tests.**
  - A window that spent its `json` budget still passes chat frames, and a window that spent its `chat` budget still
    passes `json` frames.
  - 120 chat frames pass in a minute. The 121st does not, and `remote_window_capped chat` is said once.
  - 4 MiB of pages stops the next one. A new minute passes it.
  - Before the window's open is answered, no chat frame passes.
- [ ] **Step 2:** Run `cd cli && npx vitest run src/sharing/remoteWindows.spec.ts`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 10: Chat steps end to end (Mac Studio)

**Effort:** high. **Depends on:** Tasks 7, 8, 9, 18.

**Files:**
- Modify: `cli/e2e/sharedWindowPhone.e2e.ts`
- Modify `cli/e2e/harness/fakeEngine.mjs` only if a step needs something its Claude transcript lacks, and then follow the
  real Claude Code faithfully (cli/AGENTS.md rule 5).

Add these steps after step 7. Each prints its `PASS n` line with codes and counts alone. "Words" are new `typed` values.

- [ ] **Step 1: Write the steps.**
  - **8. After the grant's mark.**
    1. The owner removes the share.
    2. The owner sends `message` with `typed.chatPre`, and waits for it in `session_get`.
    3. The owner invites again (read) and sends `typed.chatPost`.
    4. A fresh window's `observer_chat_read {agentId}` page holds `chatPost` and not `chatPre`.
    5. The owner's log holds `[share] share_chat_read`. The PASS line prints the page's time in ms and its turn count.
  - **9. Live.** On that window, the owner sends `typed.chatLive`. Within 30 s the phone hears `observer_chat_events`
    holding it. No event it heard holds `chatPre`.
  - **10. View only.** `observer_chat_send {content: typed.chatRo}` is answered `VIEW_ONLY`, and the owner's pane never
    shows `chatRo`.
  - **11. Can control.**
    1. The owner switches the share to write, and a fresh window opens with `readOnly: false`.
    2. A send before taking control is answered `NOT_HELD`.
    3. `terminalOpen({takeover: true})` takes control.
    4. A send of `typed.chatRw` is answered `ok`, the owner's pane shows `chatRw`, and the next page holds it.
    5. The owner's log holds `share_chat_send` and `[share] chat NOT_HELD`.
  - **12. Later sessions (A4).**
    1. The owner's agent clears (the fake engine's `!clear`), and the owner sends `typed.chatNew`. The next page holds
       what Task 18's table says for `/clear`: `chatNew` when it starts an empty session; nothing from before the clear
       but what step 8 allowed, either way.
    2. The owner restarts the agent, resuming its conversation, and sends `typed.chatResumed`. A fresh window's page
       holds no `chatPre`; live brings `chatResumed`.
    3. The same for each other path Task 18's table marks live-only that the e2e harness can drive.
  - **13. Revoke.**
    1. The owner removes the share, and the window closes `ACCESS_REMOVED` or `SHARING_ENDED`.
    2. A fresh window's open is answered `SHARING_ENDED`.
    3. No word of `typed.chat*` is in either daemon's log, and step 7's no-names count covers the new lines.
- [ ] **Step 2: Run** it on the Mac Studio, through the leader. Never run it on the MacbookPro: the harness writes a
  `codex` stand-in.
  `cd cli && HARNESS_E2E_SERVICES_DIR=<services> HARNESS_E2E_REDIS_SERVER=<redis-server> HARNESS_E2E_MONGOD=<mongod>
  npx vitest run --config vitest.e2e.config.ts e2e/sharedWindowPhone.e2e.ts`.
  `Tests 14 passed (14)` is required. `skipped` is not a pass.
- [ ] **Step 3:** Commit, with the PASS lines in the commit body.

### Task 11: The phone seals and asks chat on the window (shared_window.dart, envelope.dart, ws_conn.dart)

**Effort:** xhigh (security). **Depends on:** Task 1 (`encrypted_down_types_test.dart` reads the CLI's
`protocol.ts`).

**Files:**
- Modify: `mobile/lib/sharing/shared_window.dart`, `mobile/lib/e2ee/envelope.dart`, `mobile/lib/ws/ws_conn.dart`
- Test: `mobile/test/sharing/shared_window_test.dart`, `mobile/test/ws/ws_conn_isolated_test.dart`,
  `mobile/test/encrypted_down_types_test.dart`

**Interfaces:**
- Produces: `SharedWindow.request(String type, Map<String, dynamic> payload, {Duration timeout = const Duration(seconds: 30)})`
  `→ Future<Map<String, dynamic>>`. It goes on the carrying connection, and throws `StateError` unless the window is
  live.
- `encryptedDownTypes` gains `observer_chat_read` and `observer_chat_send`.
- `ws_conn.dart`:
  - `_isolatedSealedOnly` gains `observer_chat_page`, `observer_chat_events`, `observer_chat_send_result` and
    `observer_chat_read_result`. The relay could write them in the clear.
  - `_unlogged` gains all six chat types: they carry the owner's transcript and the guest's words.

- [ ] **Step 1: Write the failing tests.**
  - `shared_window_test.dart`: a request while live goes on the carrying conn. While connecting, or once ended, it
    throws and sends nothing.
  - `ws_conn_isolated_test.dart`:
    - On an isolated connection, `observer_chat_events` and `observer_chat_page` in the clear are dropped: no event,
      and no pending request answered. Sealed ones pass.
    - `WsConn.worthLogging` is false for each chat type.
  - `encrypted_down_types_test.dart`: `encryptedDownTypes` contains both chat requests, and the existing "nothing is
    sealed that the machine would not open" passes.
- [ ] **Step 2:** Run
  `cd mobile && flutter test test/sharing/shared_window_test.dart test/ws/ws_conn_isolated_test.dart test/encrypted_down_types_test.dart`.
  It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 12: A shared agent's conversation, in memory only (chat_transcript.dart)

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `mobile/lib/chat/chat_transcript.dart`
- Test: `mobile/test/chat/chat_transcript_test.dart`

**Interfaces:**
- Produces:

```dart
enum ChatLoad { idle, loading, loaded, failed, unavailable }
class ChatUnavailable implements Exception { const ChatUnavailable(); }
// ChatConversation:
void forget();   // rows, cursor and hasMore emptied, load idle, listeners told; not disposed (a page may still listen)
// ChatConversations:
ChatConversation openShared(String machineId, String agentId, ChatHistoryReader read, {bool streamsText = false});
ChatConversation? sharedOf(String machineId, String agentId);
void ingestShared(String machineId, String agentId, List<Map<String, dynamic>> events);
void dropShared(String machineId, String agentId);   // forget(), then removed
```

- Shared conversations are held apart from `_open`, and `maxOpen` does not count them. The app's 4 windows bound them.
- `clear()` forgets and removes them too.
- When the reader throws `ChatUnavailable`, `open()` sets `load` to `unavailable`.

- [ ] **Step 1: Write the failing tests.**
  - `openShared` reads once. Asking again gives the same conversation and makes no read.
  - `ingestShared([turn_started, text_delta 'hi', turn_ended])`: working, then a row `hi`, then not working.
  - `dropShared`: rows empty, `sharedOf` null, and a later `ingestShared` changes nothing.
  - A `ChatUnavailable` read gives `unavailable`. Any other throw gives `failed`.
  - Opening 6 of one's own chats keeps the shared one.
- [ ] **Step 2:** Run `cd mobile && flutter test test/chat/chat_transcript_test.dart`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 13: Chat widgets for a guest (chat_composer.dart, chat_view.dart)

**Effort:** high. **Depends on:** Task 12.

**Files:**
- Modify: `mobile/lib/chat/chat_composer.dart`, `mobile/lib/chat/chat_view.dart`
- Test: `mobile/test/chat/chat_ui_test.dart`

**Interfaces:**
- **`ChatComposer.onStop` becomes `VoidCallback?`.** Null leaves Stop out, and Send stays in its place while the agent
  works.
- **`ChatTranscriptView` gains `bool questionReadOnly = false`.** When true, the question card shows the question and
  `Answer in terminal` (`onAnswerInTerminal`) and no answer rows, whether or not the question can be tapped.
- **`ChatNotice(String text)`** is the centered line in `"Couldn't load the chat."`'s style, with no Retry.
  `ChatLoad.unavailable` renders `ChatNotice("Update Harness on the owner's computer")`.

- [ ] **Step 1: Write the failing tests.**
  - A composer with no `onStop` shows no Stop while working.
  - A read-only question card shows the question and `Answer in terminal`, which calls back, and no `1. Yes` button.
  - An unavailable conversation shows `Update Harness on the owner's computer`, and no Retry.
- [ ] **Step 2:** Run `cd mobile && flutter test test/chat/chat_ui_test.dart`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 14: The app's shared chat (app_state.dart, shared_agents.dart)

**Effort:** xhigh (data: dropped from memory at once). **Depends on:** Tasks 11, 12.

**Files:**
- Modify: `mobile/lib/state/app_state.dart`, `mobile/lib/state/shared_agents.dart`
- Create (test): `mobile/test/shared_chat_state_test.dart`

**Interfaces:**
- Consumes: `SharedWindow.request` (Task 11), and `openShared`, `ingestShared`, `dropShared`, `ChatUnavailable`
  (Task 12).
- Produces:

```dart
ChatConversation? sharedChat(TerminalPane pane);            // null with no window, or an ended one
Future<String?> sendSharedChat(TerminalPane pane, String text);  // null: sent; else the flash's words
// SharedAgents gains `required void Function(TerminalPane pane) onGone`, called as a pane's window goes:
// evicted past `max`, `close`, `end`, `closeAll`.
```

- **`sharedChat`'s reader** sends `window.request('observer_chat_read', {'agentId': agentId, 'before': ?before})`.
  - It maps `{events, more, before}` to `(events, hasMore: more, oldestCursor: before)`.
  - `WsRequestFailure` `UNSUPPORTED` or `VIEW_ONLY` throws `ChatUnavailable`. (`VIEW_ONLY` is what an older guest's
    computer answers a read.)
  - `streamsText` is set for an `opencode` or `kilo` grant.
- **`onFrame`.** `observer_chat_events` for the pane's agent goes to `ingestShared`, never to the terminal session.
- **Back to live.** A shared conversation in `failed` reads again once when its window turns live.
- **Dropping.** `onGone` and the window's ended state (`_sharedWindowChanged`) call `dropShared`.
- **`sendSharedChat`** sends `window.request('observer_chat_send', {'agentId', 'content': text.trimRight()})`.
  - `ok` gives `null`.
  - `VIEW_ONLY` gives `'✗ View only'`. `NOT_HELD` gives `'✗ Typing is paused'`.
  - Any other code, a timeout, or a window not live gives `'✗ not sent'`.

- [ ] **Step 1: Write the failing tests** with `FakeSharedDial`.
  - **Read:** the request's payload is `{agentId, requestId}`, and a page answer lands as rows.
  - **Events:** `observer_chat_events` adds rows, and the terminal session never sees them.
  - **Gone:** `shared_window_closed ACCESS_REMOVED` leaves the old conversation's rows empty and `sharedChat(pane)` null.
    So do the share leaving the shares, a fifth window evicting the first, and sign-out.
  - **Unavailable:** `UNSUPPORTED` and `VIEW_ONLY` on a read give `unavailable`.
  - **Send codes:** `ok` gives null, `VIEW_ONLY` gives `'✗ View only'`, `NOT_HELD` gives `'✗ Typing is paused'`, and
    `TOO_LARGE` and a timeout give `'✗ not sent'`.
  - **Live again:** a failed read reads again once when the window is live again.
- [ ] **Step 2:** Run `cd mobile && flutter test test/shared_chat_state_test.dart`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command, and also `test/shared_agent_attach_test.dart test/shared_tab_test.dart`. It
  passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 15: The shared agent's page (terminal_page.dart)

**Effort:** high. **Depends on:** Tasks 13, 14.

**Files:**
- Modify: `mobile/lib/phone/terminal_page.dart`
- Test: `mobile/test/phone_shared_agent_page_test.dart`

**Interfaces:**
- Consumes: `sharedChat` and `sendSharedChat` (Task 14), and `ChatNotice`, `questionReadOnly`, a nullable `onStop`
  (Task 13).
- **The gates go.** `_showsChat` loses its `_shared` gate, which lifts #5592 Decision 12 on the phone. The actions sheet
  for a shared agent offers `Show chat` / `Show terminal` as for one's own, beside Paste while it controls.
- **The chat.** A shared agent's `chat` is `widget.notifier.sharedChat(pane)`. Once the window has ended,
  `ChatNotice(endedText)` takes the chat's place, with no composer.
- **The composer** shows only while the window is live and not `sharedViewOnly`. It has `onSend: _sendSharedChat`,
  `onStop: null`, `onAttach: null`, `model: null`, `onModel: null`, `mic: null`, `commands: null` and
  `sheetCommands: const {}`.
  - For a shared agent there is no Sign in panel and no `prefetchAgentModelChoices`.
- **The question.** A `QuestionPaneWatcher` of its own, attached to the guest's terminal only while the shared chat
  shows. It raises no keyboard, tells the daemon nothing and gives no hints. The transcript gets
  `questionReadOnly: true`, `onAnswer: null` and `onAnswerInTerminal: () => _setShowsChat(false)`.
- **`_sendSharedChat(text)`:**
  1. `_sessionForInput(why: 'chat')` takes control first.
  2. With no session, it flashes `✗ not sent`.
  3. Otherwise it calls `sendSharedChat`, flashes any refusal, and returns whether the message went. The composer keeps
     the text when it did not.

- [ ] **Step 1: Write the failing tests.**
  - `neverRows` loses `Show chat` and `Show terminal`. Both grants offer `Show chat`.
  - **Read grant:** after `Show chat`, the transcript shows and there is no `ChatComposer`.
  - **Write grant:** a `ChatComposer` with no Stop, chip, `+` or mic.
  - **A question on the screen:** the chat shows the read-only card. `Answer in terminal` shows the terminal, and no
    keyboard is raised.
- [ ] **Step 2:** Run `cd mobile && flutter test test/phone_shared_agent_page_test.dart`. It fails.
- [ ] **Step 3:** Write the code above.
- [ ] **Step 4:** Run the same command, and also `test/shared_tab_click_through_test.dart test/chat`. It passes.
- [ ] **Step 5:** Commit the red, then the green.

### Task 16: Click-through test, both grants (Flutter)

**Effort:** high. **Depends on:** Task 15.

**Files:**
- Create (test): `mobile/test/shared_chat_click_through_test.dart`. It reuses `test/sharing/fake_shared_dial.dart` and
  the `openShared` and `openSheet` helpers of `phone_shared_agent_page_test.dart`, moved to a shared fixture if they are
  needed twice.

- [ ] **Step 1: Write the test**, tapping as a person does.
  - **Can control:**
    1. Open the shared agent. In the sheet, tap `Show chat`.
    2. The `observer_chat_read` request is answered with `fix the build` / `Done.`, and both rows show.
    3. `observer_chat_events` with a tool `npm test` and the text `All green.` adds both.
    4. Type `ship it` and tap Send. A `terminal_open {takeover: true}` is asked; answer it ready and controlling.
    5. `observer_chat_send {agentId, content: 'ship it'}` is answered `ok`, and the composer is empty.
    6. Type `again` and tap Send; it is answered `VIEW_ONLY`. `✗ View only` shows and `again` stays in the composer.
    7. `terminal_closed WRITE_REMOVED` takes the composer away, and the rows stay.
  - **Can view:**
    1. `Show chat` shows the rows, with no composer, Stop, chip or mic.
    2. A question on the screen shows the read-only card. Tapping `Answer in terminal` shows the terminal.
  - **Revoke:** `shared_window_closed ACCESS_REMOVED` puts `Access removed` in the chat's place. The conversation is gone
    (`notifier.chatConversations.sharedOf(...)` is null, and the old rows are empty).
  - **Older owner:** a read answered `UNSUPPORTED` shows `Update Harness on the owner's computer`, and `Show terminal`
    is still offered.
- [ ] **Step 2:** Run `cd mobile && flutter test test/shared_chat_click_through_test.dart`. It passes. If it fails, fix
  the task that owns the behavior, not the test.
- [ ] **Step 3:** Commit.

### Task 17: The design doc's shared-harness paragraph

**Effort:** medium (no test; docs only). **Depends on:** none (it describes Tasks 13-15).

**Files:**
- Modify: `desktop/design/desktop-design-system.md`, the Phone section's "Another account's harness" paragraph.

- [ ] **Step 1:** Replace "Neither grant has the mic, Chat UI, answer bands or any row that acts on the owner's
  harness." with words that say:
  - Both grants have Chat UI (`Show chat` / `Show terminal`), with the phone's own Chat style and rows. Chat holds the
    turns since the grant began.
  - A write grant's composer shows while it may type, with no Stop, model chip, `+`, mic or `/` commands. A send takes
    control first, and a refusal flashes `✗ View only` / `✗ Typing is paused`.
  - A question shows read-only, with `Answer in terminal`.
  - An older owner's computer reads `Update Harness on the owner's computer`. An ended share's Chat reads
    `Access removed` / `Sharing ended`.
  - Neither grant has the mic, answer bands or any row that acts on the owner's harness.

  The Elements gallery is the Desktop's (`desktop/test/elements_gallery_test.dart`) and has no phone section. No Desktop
  element changes, so the gallery does not change.
- [ ] **Step 2:** Commit (one commit, no test).

### Task 18: Later sessions: from their start, or live-only (laterSessions.ts)

**Effort:** xhigh (security: no turn from before the grant). **Depends on:** none.

**Files:**
- Create: `cli/src/sharing/laterSessions.ts`
- Test: `cli/src/sharing/laterSessions.spec.ts`

**Interfaces:**
- Produces: `laterSessionShown(agent: RegisteredSession): boolean`. It is asked only when the agent's current session
  is not the grant mark's. True when the current session began empty, by a path the trace below shows writes a new,
  empty transcript. False, so the session is live-only, for every path that copies older turns in and for any path
  the trace does not name (A4: the least data).

- [ ] **Step 1: Trace** where a running agent's `sessionId` changes, for Claude Code and Codex, reading the core without
  changing it: resume (`core/agents/launches.ts` `resumeSessionId`, `core/agents/externalResume.ts`), restart and
  restore (`core/agents/restoreLaunch.ts`), move, a re-bind (`core/agents/bind.ts`, `rebound`, `earlierSessionIds`),
  and the engines' own `/clear` and `/resume`. For each: does the new session hold turns written before it began, and
  what on `RegisteredSession` tells it apart? Put the table in the task's commit body.
- [ ] **Step 2: Write the failing tests,** one per row of the table: a `RegisteredSession` shaped as that path leaves
  it gives `true` only for a path that starts an empty transcript. An unknown shape gives `false`.
- [ ] **Step 3:** Run `cd cli && npx vitest run src/sharing/laterSessions.spec.ts`. It fails.
- [ ] **Step 4:** Write `laterSessions.ts`. Its comment names each path and why it is shown or live-only.
- [ ] **Step 5:** Run the same command. It passes.
- [ ] **Step 6:** Commit the red, then the green, with the table.

---

## Verification

1. **End to end (Task 10), Mac Studio, through the leader.**
   - The real backend and the owner's and member's isolated daemons, per
     [isolated end-to-end testing](../development.md#isolated-end-to-end-testing): `startRealBackend`, test accounts
     `owner` and `member`, data under `TMPDIR`, step 0's isolation check.
   - Command: the one in Task 10, Step 2. Expected: 14 passed, and the PASS 8-13 lines.
   - PR CI's `linux-e2e` runs this changed e2e file on Linux.
   - Owner and relay paths are shared with `sharedTabs.e2e.ts` and the other sharing e2e files, so the leader starts one
     **Actions → CLI end to end → Run workflow** on the branch (the nightly's workflow) before ready.
2. **Phone on an iOS simulator and an Android emulator** (A7).
   - **Where:** the stack (the isolated local backend and both daemons, as check 1 starts them) runs on the Mac Studio.
     The iOS simulator and the Android emulator run on the MacbookPro, pointed at the Mac Studio over the LAN. Both are
     booked through the leader. Nothing on the MacbookPro spawns `codex`: no daemon, no e2e harness there.
   - A debug build from `mobile/`, its `app_api_base_url` set to that backend's LAN address, signed in as the test
     account `member`. The owner's daemon runs the fake Claude agent, shared with `member`. Never production.
   - A person should see each of these, on both platforms:
     1. Open the shared agent and tap `Show chat`. Only the turns since the invite show.
     2. The owner sends a message: the row comes at the turn's start or end, not at each tool step (A1).
     3. Can view: no composer.
     4. Can control: Send takes control (the terminal's line says `Taking control…`), and the message lands in the
        owner's pane and the Chat.
     5. A question shows the read-only card. `Answer in terminal` works.
     6. Remove the share: `Access removed` in the Chat. Then reopen the app, and no old row is anywhere.
   - Screenshots of each go in the pull request.
3. **Flutter.**
   - On the MacbookPro, for each task: the named files above.
   - Before ready: `cd mobile && flutter test`, compared with the same run on a clean `main` worktree, because the mobile
     suite has reds on `main` already. PR CI runs the whole suite.
4. **Local gates.** `python3 scripts/local-checks.py --list` with the branch's paths gives:
   - `cli-sharing`: `npm run test:sharing`, any platform. It covers `src/sharing/**` at 100%, the new `chat.ts`,
     `chatLinks.ts` and `chatLive.ts` included. It can run on the MacbookPro; it spawns no `codex`.
   - `cli-core`: `npm run test:core`, macOS. `input.spec.ts`, `owner.spec.ts`, `relay.spec.ts`, `remoteWindows.spec.ts`
     and `guestStreams.spec.ts` are listed in `cli/src/architecture.coreSpecs.txt`. It runs on the Mac Studio only.
   - The receipts come from `python3 scripts/local-checks.py --run` on the Mac Studio, through the leader. They are
     pasted into the PR body before push or ready.
5. **What PR CI does not run otherwise.**
   - `test:guest-real`: none. It covers a guest as another OS user, which nothing here touches.
   - Desktop macOS tests and native window checks: none. Nothing under `desktop/` changes but the design doc.
   - Codex hook trust: none.
6. **Numbers** (rule 4; a new path, so there is no "before").
   - The unit tests pin the counts: at most 40 `session_get` a page, at most 4 a push, at most 1 push read a second per
     agent, at most 4 at once.
   - Check 1's PASS 8 prints a page's time and turn count from the real daemon.
   - On the guest's computer, `remote_window_capped chat` never appears in check 1's log.
7. **Platforms.**
   - CLI: macOS (Mac Studio end to end, `cli-core`), Linux (PR CI unit and `linux-e2e`), Windows (PR CI unit). The CLI
     side has no platform code.
   - Phone: iOS simulator and Android emulator (check 2).
8. **The PO** checks the pull request before `ready-to-merge`: the copy in Global Constraints, and check 2's
   screenshots. The pull request body says plainly that Chat moves per turn (a turn's start, a question, a turn's end),
   not at each tool step (A1).

## Open questions

None. The draft's seven were answered by the leader on 2026-12-18 (A1-A7), and the spec carries them.
