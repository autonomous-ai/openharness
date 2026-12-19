# Every Needs you row on a linked computer reaches the account's dial (#5683) Implementation Plan

> **For agentic workers:** run this plan with docs/joining/phases.md phase 3: a queue, each task's failing test committed
> before its code, one implementer a task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Each of the seven kinds of a linked computer's (B's) Needs you rows reaches the account's dial host (A) as the
row it would be had the agent run on A. Only its place differs. It rings by the same rule, has the same buttons, the same
✕ and the same closes. A parity test proves it kind by kind.

**Architecture:**
- **On B,** while B has a dial host elsewhere, the devices diff B's own rows at each `needsChanged`. They post what is new
  or changed as row cards in a new `rows` field of `notice_post`, and close what went with `notice_close`. A sync's
  answer carries them too. While B holds the send-only lane, B's `Needs` counts as attached, and the open scan, herdr's
  source and the #5624 dialog look run.
- **On A,** `RemoteNotices` keeps B's rows beside its cards, under limits of their own. `Needs` draws each row as the kind
  B named. A Reply, a pick or a ✕ goes back as `notice_answer`, which B routes to what that press does on a dial at B.
- No core change but the one the design's Constraints names, no new request, no second lane.

**Tech Stack:** TypeScript, vitest (fake timers), the CLI e2e harness (`startFleet`, `FakeDial`, the fake engines).

**Spec:** `docs/plans/2026-12-18-remote-needs-rows-design.md` (approved). Written at `eafa5a3970`.

## Terms

- **B:** the agent's computer. **A:** the dial host.
- **A row:** one of B's own Needs you rows (`cable/needs.ts`), id `w`, `q`, `d`, `u` or `s` and 8 hex. Cards (`kind:
  'card'`) and another computer's rows (`r…`) are not B's own rows.
- **A row card:** a row as a post carries it (`NoticeRowCard`).
- **A remote row:** B's row as A holds it, under A's own id: `r` and 8 hex (`REMOTE_ROW_ID`), as a remote card's.

| B's row | Wire `kind` | A's `NeedRow.kind` | Buttons on A |
|---|---|---|---|
| `w…` | `wait` | `wait` | none |
| `q…`, act `''` | `question` | `pane` | none |
| `q…`, act `m` | `menu` | `pane` | `m` and its `opts`; `pick: true`; `replaces` its quota row |
| `d…` (#5479 in a pane, #5624 outside) | `dialog` | `pane` | none |
| `u…` | `quota` | `pane` | `v` when B's row has it; `pick: false` beside a menu |
| `s…` | `stopped` | `pane` | none |

## Decisions this plan makes (the spec leaves them to the builder)

1. **Field names:**
   - `NoticeRowCard` (Task 2);
   - `rows` beside `cards` in a post and in a sync answer's post;
   - `heldRows` in a sync and `goneRows` in its answer, apart from `held` and `gone`, because an older computer refuses a
     whole sync or answer that names an id it does not know (`idsOf`);
   - `{ id, pick }` as the new answer.
2. **A row card carries `where`.** That is B's row's place as B cut it (at most 23 bytes). A shows
   `<place> · <B's name>`, and only B knows the place.
3. **A row's line crosses as the row holds it.** A line is refused unless `noticeSummary(line) === line`, and A never
   cleans it again. A pane question with a glyph the round dial lacks then reads on A as it does locally.
4. **A's id for a remote row is `r` and 8 hex,** so Reply, ✕ and the tap toast take the remote card's routes
   (`replyPin`, `needsIgnore`, `elsewhere`).
5. **B's rows at each host (`RowsOut`, in `cable/noticePosts.ts`).** Changed on 2026-12-19 after the review; it replaces
   Task 5's `RowsOut` and `postRows` as first built, "answered" and "the leader's answer 4" with them.
   - The target is the newest 40 rows by `at`. `RowsOut` posts and closes them itself; `NoticePosts` has the cards only.
   - For each host it keeps what that host may hold (the card it took, or "may hold it, not known how", as after a lost
     post or close; 64 ids while it is owed every row), what it was told (by `newAt`, and whether it
     surely heard; 64 ids, past a row's leaving), and whether it is owed every row.
   - A host is asked one thing at a time: a close of what went, then a post of what it has not taken as it is. What
     changes meanwhile goes after the answer. So no late answer or crossing has to be told apart.
   - `sound` follows `NeedsDial`'s rule, with the host's coming as the greeting: a row sounds when `newAt >= since` and
     that host did not surely hear that `newAt`. One whose answer never came is sent with its sound again, and A rings
     it once. A post that carried no sound and was lost changes nothing of it.
   - A row new again under its id, which the host may hold, is closed there first, then posted with its sound. That
     includes one it may hold from before it came: an `all` post that was lost, or limited the row.
   - A row that went and comes back with the same `newAt` (a wait the person cleared) is posted again, quiet: A forgot
     its ring with it.
   - A row A leaves out of its answer (a kind its CLI does not know) counts as taken, so it is not posted again.
   - A menu in its quota row's place was told as that row was.
   - **What is owed goes again by itself (the leader's decision, 2026-12-19).** A limited or lost row, an owed `all` or
     a close with no answer arms that host's one timer: 1 s, doubling to 60 s, back to 1 s once nothing is owed. A
     change goes at once, with what is owed. No timer while the link is down (the lane's `gone`, or the live list's
     offline after a lost ask): its return sends what is owed once. The lane's `open` and the list's online edge are a
     return though nothing said it was down. None after a refusal or `dial: false`: the next change, the link's return
     or a sync asks again.
   - The first post to a host that came, and the one after its sync, carries `all: true` and the whole target, even an
     empty one, until a host with a dial answers it. A then closes B's other rows (answer 3).
   - A sync's answer tells every row: one made while A's dial was out comes quiet, as a row made here with no dial does
     (found in Task 12; parity with one computer). A leaves the answer's rows out when a post, a close or a ✕ landed
     since it asked (`RemoteNotices.synced`).

   It lives in `noticePosts.ts`, not a new file. `scripts/ci-plan.py` already maps that file to
   `notifyAcrossMachines.e2e.ts`, and a new file would need a change to the planner's script (two reviews).
6. **A sync's answer carries all of B's rows** (restored, at most 40), not only those A lacks. A held row that a lost post
   left stale is then refreshed in place. Every row is posted once more after it, quiet (Decision 5).
7. **A ties B's pane question row to the fleet's frame** by B's agent id and the row id. The row id is `q` and the first
   8 hex of the sha256 of the fleet frame's `requestId`, as `Needs.pane` makes it.
8. **A press is counted where it is pressed (A),** as a remote card's ✕ is. B's answer path counts nothing.
   - A Reply, a pick or a ✕ on a remote row is `rings.acted(agentId)` on A, as on a remote card.
   - A ring is counted where a dial rang (the leader's answer 1). On A, each remote row's ring is
     `rings.waitRang('remote:<r id>', agentId, 'remote', …)`, so `dial_ring_wait_remote`, and its close is
     `waitClosed`, as a remote card's (`remoteChanged`). One need counts once: the menu, its quota row and its failed
     turn's card count under one key for their agent (`remoteStops`, Task 11), and B's pane question counts by the fleet's frame alone (Task 13).
   - On B, a ring count (`dial_ring_*`) needs a dial attached on B (`dialOn`). A row that is `rang` only because B holds
     the lane counts no ring on B. It counts as a quiet row does today (`failedKind`, not `failedRang`).
     `dial_stopped_<engine>_<where>` stays counted on B: it counts a stop made there, not a ring.
9. **B posts its rows also while a dial is attached on B,** as the spec's "Every computer" says ("a computer with a dial
   of its own posts its rows to the others too"), so `posting` needs only a dial host elsewhere, not the lane.
10. **A pick's answer is `sent` when B took it, else `not sent`.** A drops the row on `closed`. Everything else shows by B's
   next post of the row (`MENU_LINES`).

## Global Constraints

- **One path:** every kind crosses by `notice_post`, `notice_answer` and `notice_close`.
  - No new `DEVICES_REQUESTS` entry, nothing in `cli/src/core/` but the open questions said to
    the devices as they connect (the design's Constraints), and no second lane.
  - `cli/src/architecture.coreFiles.txt` stays unchanged.
- **No double:** one ring per need on A, and one row per need. B's pane question is one need with the fleet's question
  frame.
- **No cost on an account with no dial:** with no dial host listed, B posts nothing, holds no lane, and runs no scan,
  herdr source or look that it does not run today.
- **The answer rule (#5640):** a dial on A answers only these:
  - a Reply on a quota row with `act: 'v'`;
  - a pick on the menu;
  - a ✕ on any row.

  Anything else is answered `{ outcome: 'not sent', message: HELD_LINES.question }`, which reads
  `Not sent. Answer on the computer.` (`cable/paneDelivery.ts`).
- **The limits on A for rows,** apart from the cards':
  - 40 rows per sending machine (`REMOTE_ROWS_MAX`);
  - a burst of 5 row posts, refilled 1 a second (`REMOTE_POST_BURST`, `REMOTE_POST_MS`);
  - restored posts aside.

  A row post never makes a card post `limited`, or the reverse.
- **The wire's bounds:** a post holds at most 40 rows, and each id once. A field past its bound refuses the whole frame,
  but a row whose `kind` is a short string this CLI does not know (a later CLI's) is left out alone, logged in fixed
  words at most once a frame.
- **Compatibility with 0.7.70:**
  - an older host ignores `rows`, `heldRows` and `goneRows`;
  - a rows-only post has `cards: []`, which an older host refuses (logged on B by kind). An `all` post is one too;
  - card posts never carry `rows`.
- **Closes and resends:** `NoticePosts` closes a card, and `NoticeSyncs` sends a sync it owes once B is alive (#5680).
  `RowsOut` closes a row, and sends again what a host is owed (Decision 5, 2026-12-19). No polling, and no timer while
  nothing is owed, the link is down or the host refused.
- **Logs** are fixed words only, and a failure's code only from a fixed list:
  - on B, `[device] row · post · <kind> · <outcome>` (`<kind>` is `all` for an empty `all` post) and
    `[device] row · close · <code>`, each once until B's rows or hosts change;
  - on A, `[device] notice · take · <kind> · rang|quiet`;
  - never a row's line, name or ids.
- **Counts** (Task 1):
  - on A, `dial_remote_row_<kind>_shown` (with a dial attached that says `needs`), `_rang` and `_closed`;
  - on A, each remote row's ring also counts `dial_ring_wait_remote`, once a need (answer 1, Decision 8);
  - on B, `dial_row_post_<kind>` once per new or changed row card, however many hosts and tries, and
    `dial_row_post_failed` once for each host that took none of the rows in its first post after a change, or after it
    came (2026-12-19, in place of answer 2). A try after it, a post of every row with nothing new, a sync's answer and
    an empty `all` post count neither;
  - on B, a ring count only for a dial attached on B (answer 1, Decision 8).
- **Tests:**
  - red first, each kind's parity test included;
  - 100% per-file coverage for `src/services` (`npm run test:core`);
  - no fixed sleeps, and comments say why.
- **Stop rule:** if Task 9 measures herdr's watch costing more than the open scan, stop the queue and report the numbers
  to the leader before anything changes.

## Review Focus

1. **One post delivered twice** (the lane asks again after `E2EE_SESSION_GONE`, `fleet.ts` `laneAsk`): A shows and rings
   the row once. Test: Task 3.
2. **One row in a change that the wire would refuse** (an agent id that is no UUID, or a line past 239 bytes): the other
   rows of that change still reach A, and B logs the refused one by kind. Test: Task 5.
3. **A rows-only post to a 0.7.70 host:** refused there, logged once by kind on B. B's `notify` cards to that host still
   go and are taken. Test: Task 7.
4. **A's dial unplugged and plugged in again while B's rows are open,** one of them gone meanwhile: the rest come back
   restored with no ring, and the gone one never shows. Test: Task 7.
5. **B's pane question row reaching A before A's fleet places its agent, or before the fleet's frame:** still one need.
   Test: Task 13.
6. **B's devices restarted while A holds B's rows,** one of them gone meanwhile: A keeps the open ones with no ring, and
   the gone one closes. With no row left on B, all of B's rows close on A. A late copy of the `all` post never closes
   a newer row. Tests: Tasks 3, 5 and 7.

---

### Task 1: The counts' names, in both copies of the contract

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts` (the same bytes), `cli/src/cable/dialUsage.ts`
- Test: `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/cable/dialUsage.spec.ts`

**Interfaces (Produces):**
```ts
export const DIAL_REMOTE_ROW_KINDS = ['wait', 'question', 'dialog', 'menu', 'quota', 'stopped'] as const
export type DialRemoteRowKind = typeof DIAL_REMOTE_ROW_KINDS[number]
// DialUsage:
remoteRow(kind: DialRemoteRowKind, what: 'shown' | 'rang' | 'closed'): void   // dial_remote_row_<kind>_<what>
rowPosted(kind: DialRemoteRowKind): void       // dial_row_post_<kind>: once per new or changed row card in a post
rowPostFailed(): void                          // dial_row_post_failed: once per post no host took
```

- [ ] **Step 1: Write the failing tests.**
  - The contract names the 25 counts, written out, not built from the lists (as the funnel test at line 284 does). Place
    them beside `dial_needs_dialog_*`, with a comment naming this spec.
  - `DialUsage` counts each method into its name.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/lib/dialUsageContract.spec.ts src/cable/dialUsage.spec.ts`
- [ ] **Step 3: Write the names and the methods.** Copy the contract to `backend/src/types/dialUsage.ts`.
  `diff cli/src/lib/dialUsageContract.ts backend/src/types/dialUsage.ts` prints nothing.
- [ ] **Step 4: Run again,** then `npm run typecheck` in `cli/` and `backend/`. All pass.
- [ ] **Step 5: Commit** the test, then the code.

### Task 2: The row card on the wire (`cable/noticeFrames.ts`)

**Effort:** xhigh (everything another computer sends). **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/cable/noticeFrames.ts`, and `cli/src/cable/needs.ts` (only `export` on `WHERE_MAX`)
- Test: `cli/src/cable/noticeFrames.spec.ts`

**Interfaces (Produces):**
```ts
export type RowKind = DialRemoteRowKind
export const ROW_CARD_ID = /^[wqdus][0-9a-f]{8}$/
export const ROW_OPTS_MAX = 3            // firmware needs.h HT_NEED_OPTS
export const ROW_LABEL_MAX_BYTES = 41    // firmware HT_NEED_LABEL 42, its end included
export interface NoticeRowCard {
  id: string; kind: RowKind; line: string; where: string
  act: '' | 'v' | 'm'; opts?: MenuOpt[]; pick?: boolean; replaces?: string
  sound: boolean; agent: NoticePostCard['agent']
}
export function parseRowCard(value: unknown): NoticeRowCard | null
// changed:
NoticePost { …; rows: NoticeRowCard[]; all?: true }     // rows: [] when the frame has none
// all: the post names every row of its sender's; the host closes the sender's other rows (answer 3)
NoticeSync { …; heldRows: string[] }                    // [] when absent
NoticeSyncAnswer { post: NoticePost; gone: string[]; goneRows: string[] }
type NoticeAnswer = { id; reply } | { id; close: true } | { id: string; pick: MenuKey }
```

**The bounds** (a field past its bound refuses the whole frame):
- **id:** matches `ROW_CARD_ID`, and its letter matches its kind:
  - `w` is `wait`;
  - `q` is `question` or `menu`;
  - `d` is `dialog`;
  - `u` is `quota`;
  - `s` is `stopped`.
- **line:** a non-empty string of at most `NOTICE_LINE_MAX_BYTES`, with `noticeSummary(line) === line`.
- **where:** a string with `dialText(where, WHERE_MAX) === where`. It may be `''`.
- **act and opts:**
  - `v` only on `quota`;
  - `m` only on `menu`, and a menu always has `m`;
  - `opts` only with `m`: 1 to 3 entries, each `{ key: MenuKey, label }`, the label 1 to 41 bytes with
    `dialText(label, 41) === label`, and each key once.
- **pick:** `true` only on `menu`, `false` only on `quota`.
- **replaces:** only on `menu`, and an id of the `u` kind.
- **agent:** as `agentOf`.
- **A post:**
  - `rows` is 0 to 40 row cards, each id once;
  - `cards` is 1 to 40 when there are no rows and no `all`, else 0 to 40;
  - `all` is absent or `true`, and `true` only with `cards: []` and `restored: false`. So `{ cards: [], rows: [],
    all: true }` is a post: B with no row left.
- **A sync:** `heldRows` is 0 to 40 row ids.
- **A sync answer:** `post.rows` is 0 to 40, and `goneRows` 0 to 40 row ids. Its post never has `all` (`goneRows` does
  that work there).
- **An answer:** exactly one of `reply`, `close` or `pick`.
  - `reply` and `close` take a card id or a row id;
  - `pick` takes a row id and a `MenuKey`.
- **A close, and a post answer's `taken` and `limited`:** each id is a card id or a row id.

- [ ] **Step 1: Write the failing tests.** One `it.each` table for each function. The quota row card:
  ```ts
  const ROW = { id: 'u0a1b2c3d', kind: 'quota', line: 'Usage limit · resets 3:50pm', where: 'Harness', act: 'v',
    sound: true, agent: { id: AGENT, name: 'api', engine: 'claude', pane: true } }
  ```
  - **Accepted:**
    - `ROW`, `ROW` with `pick: false`, and a menu (`q…`, `act: 'm'`, three `menuCard` opts, `pick: true`,
      `replaces: 'u0a1b2c3d'`);
    - a post `{ kind: 'post', restored: false, cards: [], rows: [ROW] }`;
    - that post with `all: true`, and `{ kind: 'post', restored: false, cards: [], rows: [], all: true }`;
    - a card post with no `rows` field, which parses with `rows: []` and no `all`;
    - a sync with no `heldRows`, which parses with `[]`;
    - `{ id: 'q0a1b2c3d', pick: 'wait' }`;
    - a close mixing card ids and row ids;
    - `taken: ['u0a1b2c3d']`.
  - **Refused, each alone:**
    - `id: 'q0a1b2c3d'` as `quota`;
    - `act: 'v'` on a `wait`;
    - a menu without opts;
    - opts on a quota;
    - four opts;
    - a label of 42 bytes;
    - one key twice;
    - `replaces` on a quota;
    - `replaces: 'q0a1b2c3d'`;
    - a line of `''`, a line of 240 bytes, and `'a  b'` (two spaces: not as a row holds it);
    - a `where` of 24 bytes;
    - 41 rows;
    - a repeated row id;
    - `cards: []` with no rows and no `all`;
    - `all: false`, `all: 1`, `all: true` beside a card, `all: true` with `restored: true`, and `all: true` in a sync
      answer's post;
    - a card id in `heldRows`;
    - `pick: 'later'`;
    - a pick on a card id;
    - `reply` together with `pick`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/noticeFrames.spec.ts`
- [ ] **Step 3: Write the parsers.** One helper reads card ids and row ids (`idsOf` taking the patterns it allows).
- [ ] **Step 4: Run again and run `npm run typecheck`.** Callers that build a `NoticeSyncAnswer` or a `NoticePost`
  gain `rows: []` and `goneRows: []`. Nothing else changes in this task.
- [ ] **Step 5: Commit** the test, then the code.

### Task 3: A keeps B's rows (`cable/remoteNotices.ts`, `cable/noticeSyncs.ts`)

**Effort:** high. **Depends on:** Task 2.

**Files:**
- Modify: `cli/src/cable/remoteNotices.ts`, `cli/src/cable/noticeSyncs.ts`
- Test: `cli/src/cable/remoteNotices.spec.ts`, `cli/src/cable/noticeSyncs.spec.ts`

**Interfaces (Produces):**
```ts
export const REMOTE_ROWS_MAX = 40
export interface RemoteRow {
  row: string; machineId: string; id: string; kind: RowKind; line: string; where: string
  act: NoticeRowCard['act']; opts?: MenuOpt[]; pick?: boolean
  /** The id here of the row it took the place of, resolved once the whole post is applied, while that row is held. */
  replaces?: string
  agentId: string; agent: NoticePostCard['agent']; sound: boolean; at: number
}
export interface RemoteRowChange { added: RemoteRow[]; rang: RemoteRow[]; changed: RemoteRow[]; closed: RemoteRow[] }
RemoteNoticesDeps.rowsChanged(change: RemoteRowChange): void
RemoteNotices.post(machineId, post)          // cards and rows; taken and limited name both; `all` closes the rest
RemoteNotices.close(machineId, ids)          // card and row ids
RemoteNotices.heldRows(machineId): string[]
RemoteNotices.remoteRows(): RemoteRow[]
RemoteNotices.remoteRow(id: string): RemoteRow | undefined
RemoteNotices.remoteRowDone(id: string): RemoteRow | undefined   // a ✕ here: dropped, told closed, remembered as a close
NoticeSyncsDeps.heldRows(machineId: string): string[]            // the sync's payload gains `heldRows`
```

- [ ] **Step 1: Write the failing tests** (`remoteNotices.spec.ts`). B posts rows; A shows them:
  - **Showing:**
    - each new row gets an `r` id, and `rowsChanged` tells it as `added`, and as `rang` when `sound` and not restored;
    - B's rows of an outside agent share one minted `n` id with its cards;
    - a pane agent the fleet places on B keeps B's agent id.
  - **Posted again:**
    - a row posted again under its id is `changed` in place (its row id, agent and `at` stay) and never rings while
      held;
    - **the same post delivered twice rings once (Review Focus 1)**;
    - closed, then posted again with `sound`, it rings again;
    - a restored post never rings;
    - a restored row closed within the minute is not shown again.
  - **Limits apart from the cards':**
    - a 41st row is `limited`;
    - a 6th row post within a second is `limited` while a card post in that second is taken, and the reverse;
    - a refill of 1 a second.
  - **`replaces`:** a menu and its quota row in one post resolve `replaces` to the quota row's `r` id. With the quota
    row not held, it has none.
  - **`all` (answer 3, Review Focus 6):**
    - A holds B's rows `s1`, `s2` and `w1`. A post with `all: true` and rows `[s1]` keeps `s1` in place under its `r` id,
      with no ring, and tells `s2` and `w1` as `closed`, never `rang`;
    - their closes are remembered, as any close;
    - B's cards stay, and another machine's rows stay;
    - `{ cards: [], rows: [], all: true }` closes all of B's rows and is answered `{ taken: [], limited: [] }`;
    - an `all` post past the row bucket is `limited` for its rows, and still closes B's other rows;
    - the same `all` post delivered twice leaves what the first left, with no ring.
  - **Losing and closing:**
    - `lost` closes B's rows with its cards, a minute on, with no ring, and `back` keeps them;
    - `heldRows` lists B's row ids;
    - `remoteRowDone` drops the row and remembers its close.

  `noticeSyncs.spec.ts`: a sync's payload is `{ kind: 'sync', machineId, held, heldRows }`.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/remoteNotices.spec.ts src/cable/noticeSyncs.spec.ts`
- [ ] **Step 3: Write it.**
  - B's rows go in a map of their own for each machine, with their own rate bucket and their own close memory (40,
    `CLOSED_KEEP_MS`).
  - The ids minted for rows never collide with cards' ids.
  - `all` is applied before the bucket is read: closing costs nothing, so a limited post still closes.
- [ ] **Step 4: Run again.** All pass, `remoteNotices.spec.ts`'s existing card tests untouched.
- [ ] **Step 5: Commit** the test, then the code.

### Task 4: A draws B's rows (`cable/needs.ts`)

**Effort:** high. **Depends on:** Task 3.

**Files:** Modify `cli/src/cable/needs.ts`. Test `cli/src/cable/needs.spec.ts`.

**Interfaces:**
- Consumes `RemoteRow` (Task 3).
- Produces:
  ```ts
  export interface RemoteRowNeed { row: RemoteRow; machine: string; newAt?: number }
  NeedsDeps.remoteRows(): RemoteRowNeed[]
  ```

`Needs.rows()` maps each remote row to a `NeedRow` with these fields:

| Field | Value |
|---|---|
| `id` | `row.row` |
| `agentId` | `row.agentId` |
| `engine` | `row.agent.engine ?? ''` |
| `text` | `row.line` |
| `at` | `row.at` |
| `kind` | `wait` for `wait`, else `pane` |
| `act`, `opts`, `pick` | as the row has them |
| `replaces` | `row.replaces` |
| `where` | `dialText(row.where ? \`${row.where} · ${machine}\` : machine, WHERE_MAX)` |
| `takes` | `true` |
| `newAt` | the `newAt` of the row it `replaces` while that row is held (rung or not), else `need.newAt` |

The `newAt` rule is `Needs.pane`'s for a menu over its quota row.

- [ ] **Step 1: Write the failing tests.**
  - Each kind maps to the row of its local twin, apart from `id`, `agentId` and `where`: a `NeedRow` built through
    `Needs.stopped`, `pane`, `quota` and `waits` on a second `Needs`.
  - `where` reads `Harness · Studio`, reads `Studio` for an empty place, and is cut at 23 bytes.
  - A menu row that replaces a held quota row takes that row's `newAt`.
  - `NeedsDial.frame` shows the menu row to a dial that picks and the quota row to one that does not. A dial that rang
    the quota row does not ring the menu row.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/needs.spec.ts`
- [ ] **Step 3: Write it.**
- [ ] **Step 4: Run again.** All pass.
- [ ] **Step 5: Commit** the test, then the code.

### Task 5: B's rows out: the diff, the posts, the closes and the sync (`cable/noticePosts.ts`)

**Effort:** xhigh. **Depends on:** Task 2.

**Files:** Modify `cli/src/cable/noticePosts.ts`. Test `cli/src/cable/noticePosts.spec.ts`.

**Interfaces (Produces):**
```ts
/** The wire kind of one of this computer's own rows; undefined for any other row. Task 5 maps `s…` alone; each kind's
 *  task adds its own. */
export function rowKindOf(row: NeedRow): RowKind | undefined
export const ROWS_TOLD_MAX = 64
export interface RowsOutDeps { agent(row: NeedRow): NoticePostCard['agent']; refused(kind: RowKind): void }
export interface RowsChange { seq: number; post: NoticeRowCard[]; close: string[]; all: boolean }
export class RowsOut {
  constructor(deps: RowsOutDeps)
  begin(since: number): void                         // posting starts (monotonic ms): rows new from then may sound
  end(): void                                        // no dial host: forgets what was posted
  changed(rows: readonly NeedRow[]): RowsChange
  /** That post's answer: [untaken], its rows no host took; [applied], a host with a dial answered it. */
  answered(seq: number, untaken: readonly string[], applied: boolean, lost?: boolean): void
  synced(rows: readonly NeedRow[], held: readonly string[]): { rows: NoticeRowCard[]; gone: string[] }
}
export interface RowsPosted { untaken: string[]; applied: boolean; lost: boolean }
NoticePostsDeps.syncRows(held: readonly string[]): { rows: NoticeRowCard[]; gone: string[] }
/** Once a post with rows, after every host answered or failed: a kind per row card in it, and whether any host took
 *  one of them (answer 2). */
NoticePostsDeps.rowsPosted(kinds: readonly RowKind[], taken: boolean): void
NoticePosts.postRows(rows: readonly NoticeRowCard[], all: boolean): Promise<RowsPosted>
NoticePosts.rowsClosed(ids: readonly string[]): void
```

**The rules:**
- **The target:** B's own rows (`rowKindOf`) that `parseRowCard` takes, the newest 40 by `at`.
- **`changed`:**
  - posts each target row that was never posted, or whose card (`sound` aside) changed;
  - closes each posted id that left the target;
  - gives each post a new `seq`, and the posted set keeps, per id, the `seq` that last carried it.
- **`all` (answer 3):** the first `changed` after each `begin` has `all: true` and posts the whole target, even an
  empty one. `all` stays owed until `answered` says `applied` for an `all` post; while owed, each `changed` is again
  the whole target with `all: true`, never a diff, as A closes every row the post does not name.
- **`sound`:** `newAt !== undefined && newAt >= since && told.get(id) !== newAt`. What was told is kept for 64 ids,
  past a row's leaving.
- **`answered` (answer 4):** each `untaken` id whose last post is that `seq` goes back to the card a host took before,
  or out of the posted set when none did, and its told sound is forgotten. So B's next post carries it, and it rings
  when it first reaches a dial. An id a later post carried is left as it is, so a late answer never undoes a newer
  post.
- **`synced`:** answers the whole target, with `sound: false`, and the held ids not in it. It marks the target posted.
- **`postRows`:**
  - one `{ kind: 'post', machineId: self, restored: false, cards: [], rows }` to each host, with `all: true` when
    asked, at `NOTICE_POST_WAIT_MS`, never retried;
  - each host's outcome is logged once per kind and outcome: `taken`, `limited`, `no dial`, or the failure's code as
    `failure()` gives it. An empty `all` post logs its outcome under the kind `all`;
  - a host that took a row holds it for its close, as a card's taker does;
  - it resolves once every host answered or failed: `untaken` is each row no host's `taken` names (a `limited`, a
    `no dial`, a failure); `applied` is whether a host answered with its dial;
  - with rows, `rowsPosted` is told once: a kind per row card, and `taken` when any host took one of them (answer 2).
    An empty post tells nothing.
- **`rowsClosed`:** one `notice_close { machineId: self, ids }` to every host the list names now, and every host that
  took one of them.

- [ ] **Step 1: Write the failing tests.**
  - **`rowKindOf`:** a stopped row is `stopped`. These are `undefined`: a card, another computer's `r…` row, and a
    `w`, `q`, `d` or `u` row.
  - **`changed`:**
    - after `begin(100)`, a row with `newAt: 150` posts with `sound: true` and one with `newAt: 50` with `false`;
    - that first post has `all: true`, and the next, after `answered(seq, [], true)`, has `all: false`;
    - the same rows again post nothing;
    - a changed line posts again with `sound: false`;
    - a gone row's id is in `close`;
    - of 41 rows, the newest 40 post, and the oldest, posted before, is closed;
    - a row that left and came back with the same `newAt` posts `sound: false`, and with a new `newAt`, `true`.
  - **Review Focus 2:** a row with agent id `'not-a-uuid'` is left out, `refused('stopped')` is told, and the rest post.
  - **`synced`:** it gives the whole target and the gone ids. After it, `changed` with the same rows posts nothing, and
    a row that goes is closed.
  - **`end`:** after `end` and `begin`, every row posts again, with `all: true`.
  - **A restart (answer 3, Review Focus 6):** a new `RowsOut` and `begin`:
    - with two rows, the first `changed` posts both with `all: true`;
    - with no row, the first `changed` is `{ post: [], close: [], all: true }`;
    - `answered(seq, [], false)` (no host with a dial): the next `changed` is again the whole target with `all: true`,
      though nothing changed;
    - after `answered(seq, [], true)`, a change posts only the diff, with `all: false`.
  - **`answered` (answer 4):**
    - a row in `untaken` posts again at the next `changed`, with `sound: true` while it is new;
    - a row a host took before, changed, then untaken, posts again, and its close still goes when it leaves;
    - a late answer of an older `seq` naming a row a newer post carried changes nothing;
    - a row taken stays posted: the next `changed` posts nothing for it.
  - **`postRows`:**
    - the payload as above, to every host, with `all: true` when asked;
    - logs `[device] row · post · stopped · taken`, `· limited`, `· BAD_REQUEST` (an older host) and `· error`, once
      each, and an empty `all` post `[device] row · post · all · taken`;
    - it resolves `untaken` with the rows a host limited, answered `no dial` for, or failed on, and leaves out a row
      any host took; `applied` is `false` when every host failed or said `no dial`;
    - **the counts (answer 2):** a post of two stopped rows and a quota row tells `rowsPosted(['stopped', 'stopped',
      'quota'], true)` once, whatever the number of hosts; a post no host took tells it with `false`; an empty `all`
      post tells nothing;
    - nothing is sent again.
  - **`rowsClosed`:** it reaches a host no longer listed that took the row, and a failure logs
    `[device] row · close · <code>`.
  - **`synced`:** a sync's answer carries `post.rows` and `goneRows` from `syncRows`, and the syncing host is then
    closed when a row goes.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/cable/noticePosts.spec.ts`
- [ ] **Step 3: Write it.** The card paths stay as they are.
- [ ] **Step 4: Run again.** All pass.
- [ ] **Step 5: Commit** the test, then the code.

### Task 6: B answers a press on its row (`services/devicesNotices.ts`)

**Effort:** high. **Depends on:** Task 2.

**Files:** Modify `cli/src/services/devicesNotices.ts`. Test `cli/src/services/devicesNotices.spec.ts`.

**Interfaces (Produces):**
```ts
export interface RowPresses {
  /** This computer's open row of that id now: its kind and agent; none when it went. */
  open(id: string): { kind: RowKind; agentId: string } | undefined
  pin(id: string, agentId: string): PinAnswer          // needs.quotaPin
  pick(id: string, key: MenuKey): boolean              // as a dial's Send here
  ignore(id: string, kind: RowKind): boolean           // as a dial's ✕ here
}
export function answerRow(rows: RowPresses, replies: Pick<ReplySends, 'voice'>, answer: NoticeAnswer): Promise<NoticeAnswerOutcome>
export function postAgent(agentId: string, name: string | undefined, engine: string | undefined, pane: boolean): NoticePostCard['agent']
```
`postCard` is rewritten on `postAgent`, so one function cuts and cleans a name.

**`answerRow`:**

| Press | Answer |
|---|---|
| Any, on a row that went | `closed` |
| `close` | `ignore`, then `closed` |
| `reply` on `quota`, pinned | `outcomeOf(await voice(pin, words))` |
| `reply` on `quota`, pin is `sending` | `not sent`, `Still sending.` |
| `reply` on `quota`, pin is `gone` | `not sent`, `Answered elsewhere.` |
| `pick` on `menu`, taken | `sent` |
| `pick` on `menu`, refused | `not sent` |
| Anything else | `{ outcome: 'not sent', message: HELD_LINES.question }` |

`answerOnce` keys a pick apart from a reply and a close.

- [ ] **Step 1: Write the failing tests.**
  - The `answerRow` table, one row a case.
  - `notice_post` with rows reaches `posted`, and `notice_close` with row ids reaches `closed`.
  - The same pick from one host while the first waits is answered once.
  - `postAgent` cuts a 70-character name to 64.
- [ ] **Step 2: Run them to see them fail.** `cd cli && npx vitest run src/services/devicesNotices.spec.ts`
- [ ] **Step 3: Write it.**
- [ ] **Step 4: Run again.** All pass, at 100% for the file (`npm run test:core` covers it at the end).
- [ ] **Step 5: Commit** the test, then the code.

### Task 7: The first kind end to end: B's stopped row on A, the pair, and the parity test (`services/devices.ts`)

**Effort:** xhigh. **Depends on:** Tasks 1, 3, 4, 5 and 6.

**Files:** Modify `cli/src/services/devices.ts`. Test `cli/src/services/devices.spec.ts`: a new
`describe('every Needs you row of a linked computer reaches the account\'s dial (#5683)')` at the end of the file.

**Interfaces:**
- **Consumes:** everything above.
- **Produces, in `devices.ts`:**
  - `rowsDial`: a dial is there for B's rows, attached here or held a lane for. `holdLane()` keeps it.
  - `posting`: `!stopped && hosts().length > 0`, kept by `holdLane()`, which calls `rowsOut.begin(monotonic())` and
    `needsChanged()` as it starts, and `rowsOut.end()` as it ends.
  - `needs.attached(on)`, called when `rowsDial` changes, and by `dialAttached` each time a dial attaches.
  - `rowIgnored(id, kind)`: the `needsIgnore` body for B's own rows, used by a dial's ✕ here and by a host's.
  - `remoteNewAt: Map<string, number>`, `remoteRowsChanged(change)` and `remoteIgnored(id)`.
- **Produces, in `devices.spec.ts`:**
  ```ts
  /** A (machine-1: a Pro saying needs and needsPick 'v1', and a round dial saying needs, on real CableSessions) and B
   *  (machine-b, no dial), each pinning the other, A a dial host on B's list. Each one's notice_* requests are carried by
   *  the other's fake lane (`seen.fleet.answers.laneAsk` calling the other's `requests`). Both are in Needs you mode, on
   *  one fake clock. */
  const pair: () => Promise<Pair>
  /** The fields parity compares, of a needs frame's row: all but its id, agent, names, place and age. */
  const twin = ({ kind, act, text, opts, ring, take }: Item) => ({ kind, act, text, opts, ring, take })
  /** Runs [steps] on a fresh pair, once with the need made on A and once on B. Gives A's two dials' last rows, by twin,
   *  after each step. */
  const parity: (steps: ReadonlyArray<(p: Pair, on: Side) => Promise<void>>) => Promise<{ local: Seen[]; remote: Seen[] }>
  ```
  The pair is `seen` snapshotted after each `start`. Its dials are the `plugged` helper (about line 12053), bound to
  A's snapshot.

**The wiring:**
- **On B:**
  - in `needsChanged`'s microtask, while `posting`, `rowsOut.changed(needRows())` goes to `posts.postRows` (with its
    `all`) when it has rows or `all`, and to `posts.rowsClosed` when it has closes. `needRows()` is read once a turn;
  - each post's `RowsPosted` goes to `rowsOut.answered(seq, untaken, applied)` (answers 3 and 4);
  - while an `all` post is on its way, B sends no other row post. The changes made meanwhile wait, and one
    `needsChanged()` follows its answer. So a late copy of the `all` post (the lane's second ask) never closes a newer
    row on A;
  - `syncRows` is `rowsOut.synced`;
  - `rowsPosted` counts `rowPosted(kind)` for each kind it names, and `rowPostFailed()` once when `taken` is false
    (answer 2);
  - B's ring counts need a dial attached on B (Decision 8). The stopped row's only ring on B is
    `cable.stoppedMidTurn`, which tells no one with no dial; the kinds that count on `said === 'rang'` gate it in
    their own tasks (10, 11 and 13);
  - `answered` sends a `ROW_CARD_ID` to `answerRow`. `open` is `needRows()` with `rowKindOf`, and `ignore` is
    `rowIgnored`. `pin` and `pick` answer `gone` and `false` until Tasks 10 and 11.
- **On A:**
  - `rowsChanged` goes to `remoteRowsChanged`. Each `added` row logs `[device] notice · take · <kind> · rang|quiet` and counts
    `shown`. Each `rang` row sets `remoteNewAt`, counts `rang`, and is
    `rings.waitRang('remote:<r id>', agentId, 'remote', alreadyOnScreen(agentId))` (answer 1). Each `closed` row
    deletes it, counts `closed`, and is `rings.acted` while its agent is on screen, then `rings.waitClosed`, as
    `remoteChanged` does for a card. Then `needsChanged()`;
  - `Needs`' `remoteRows` gets `remote.remoteRows()` with `machineName` and `remoteNewAt`;
  - `needsIgnore` sends an `r…` id of kind `pane` or `wait` to `remoteIgnored` (`rings.acted(agentId)` as
    `remoteIgnored` does, `remoteRowDone`, then `notice_answer { id, close: true }`);
  - `elsewhere` and `noticeFrom` find rows' agents too;
  - `syncs` sends `heldRows`, and applies `post` (rows included), `gone` and `goneRows`.

- [ ] **Step 1: Write the failing parity test** for the stopped turn:
  ```ts
  const { local, remote } = await parity([made, ignoredOnPro, madeAgain, closed])
  expect(local[0].pro).toEqual([expect.objectContaining({ kind: 'pane', act: '', text: STOPPED_LINE, ring: true })])
  expect(remote).toEqual(local)
  ```
  - **made:** `port.card(stoppedIn())` on that side's core, as in "a turn without end (#5545)".
  - **ignoredOnPro:** the Pro sends `needs.ignore` for the row.
  - **madeAgain** and **closed:** another stop, then its place goes.
- [ ] **Step 2: Write the failing tests of the paths parity does not cover.**
  - B with no dial and A listed as a dial host holds the lane. A stopped row made 5 s after the lane's start rings on A
    once, and one made before the lane is shown quiet.
  - A's sync on attach brings B's open rows with no ring.
  - **Review Focus 4:** A's dial unplugged and plugged in again, one of B's rows gone meanwhile. The rest come back
    with no ring, and the gone one never shows.
  - A losing B on the lane closes B's rows a minute on, with no ring.
  - **Review Focus 3:** B's rows-only post answered `BAD_REQUEST` by an older A logs
    `[device] row · post · stopped · BAD_REQUEST` once. B's `notify` card to A is still posted and taken.
  - With no dial host listed, a stopped row on B sends nothing on the lane, and `laneForSend(true)` is never called.
  - With a dial attached on B too, B's stopped row still reaches A, and rings on each dial once (Decision 9).
  - **The ring counts (answer 1):**
    - B's stopped row that rang on A counts `dial_ring_wait_remote` once on A, even when the post comes twice. Its
      close settles it: `dial_ring_wait_remote_cleared_5s` when it went within 5 s with nothing of the person;
    - a row restored by a sync, or posted quiet, counts no ring on A;
    - a ✕ on A's Pro is `acted`: that ring is not counted as cleared on its own;
    - B with no dial of its own counts no `dial_ring_*` name for that row. It still counts
      `dial_stopped_<engine>_<where>`.
  - **The post counts (answer 2):** B counts `dial_row_post_stopped` once for the post, and once more when the row's
    line changes. A post that every host answered `no dial` counts `dial_row_post_failed` once.
  - **A row no host took (answer 4):** A's row bucket spent (six row posts in a second, the sixth limited). The limited
    row is carried by B's next post, shown on A, and rung once.
  - **B's devices restarted (answer 3, Review Focus 6):** A holds two of B's stopped rows. B's devices stop, one row's
    place goes meanwhile, and B's devices start again on the same core:
    - B's first post carries `all: true`;
    - on A the open row stays with no ring and the gone one closes;
    - with no row left on B at its start, its empty `all` post closes both on A;
    - a new row made while the `all` post is on its way, that post asked twice by the lane (`E2EE_SESSION_GONE`): the
      new row goes in the next post, after the answer, and stays on A.
  - No log line of either side holds a row's line, a row id or an agent id.
- [ ] **Step 3: Run them to see them fail.** `cd cli && npx vitest run src/services/devices.spec.ts -t '#5683'`
- [ ] **Step 4: Commit the failing tests.**
- [ ] **Step 5: Write the wiring above.**
- [ ] **Step 6: Run the new tests, then the whole file.** Then run `npx tsx scripts/gen-core-specs.ts && npm run
  test:core`. All pass, `devices.ts` and `devicesNotices.ts` at 100%.
- [ ] **Step 7: Commit the code.**

### Task 8: Dialogs: in a Harness pane (#5479), then outside one (#5624), with the scan and herdr while B holds the lane

**Effort:** xhigh. **Depends on:** Task 7.

**Files:**
- Modify `cli/src/services/devices.ts` and `cli/src/cable/noticePosts.ts` (`rowKindOf`: `d…` is `dialog`).
- Test `cli/src/services/devices.spec.ts` and `cli/src/cable/noticePosts.spec.ts`.

It has two red-then-green cycles, a kind each.

- [ ] **Step 1: Cycle 1, red.** The parity test for a dialog in a Harness pane, with the fixtures of "a dialog in a
  Harness pane (#5479)" (about line 17150): `[made, ignoredOnPro, closed]` with `expect(remote).toEqual(local)`. Add
  the `rowKindOf` case `d…` to `dialog` in `noticePosts.spec.ts`. Run both; they fail. Commit.
- [ ] **Step 2: Cycle 1, green.** Map `d…` in `rowKindOf`. Run both; they pass. Commit.
- [ ] **Step 3: Cycle 2, red.** Write the failing tests:
  - **The parity test** for a startup dialog outside a pane, with the fixtures of "a startup dialog outside a pane
    (#5624)" (about line 17281, `deps.dialogs` for each side): `[made, closed]`. On A the look runs under A's dial; on
    B, under B's lane.
  - **B holding the lane:**
    - runs one open scan at the lane's start and one every `OPEN_SCAN_MS`;
    - starts herdr's source when herdr is installed;
    - runs the look after each scan.
  - **The lane closing** (the list says A has no dial):
    - stops all three, with no scan after;
    - herdr's source stops;
    - the look's rows are cleared, and are closed on A.
  - **A dial attaching on B while the lane is held** keeps them running, with no second scan timer, and the dial
    going gives them back to the lane.
  - **With no dial anywhere,** no scan runs on B (`readers.scans` stays 0), and herdr's source never starts.

  Run them; they fail. Commit.
- [ ] **Step 4: Cycle 2, green.** In `devices.ts`, run the open scan, herdr's source and the look while
  `!stopped && rowsDial`:
  - `scanOpen`'s gate, the scan list's callback and the look's gate read that state;
  - herdr's source starts and stops on its edges, behind today's check that herdr is installed;
  - the scan timer is its own;
  - what stays the dial's alone stays in `dialAttached`: Herdr Core, cmux, opencode, the Claude and ChatGPT apps, the
    other host apps' sources, the reminders, `showWaits` and pane focus.

  A comment names this spec and the leader's option 2. Run the file and `npm run test:core`; they pass. Commit.

### Task 9: B's idle cost, with and without a lane (measure; the stop rule)

**Effort:** high. **Depends on:** Task 8. It runs beside Tasks 10 to 13. It shares no file with them.

**Files:** Create `cli/e2e/remoteNeedsIdle.e2e.ts`, opt-in as `perf.e2e.ts` is
(`describe.runIf(process.env.PERF === '1')`). Its header says what it measures and how to run it. It has no red test:
it is a measure, committed once.

**Windows:** each uses its own `startFleet`, with B's observed agents on, as in `dialogOutsidePane.e2e.ts`.

| Window | Setup |
|---|---|
| (a) no lane | No dial on A. B's devices are woken by one `harness device notify` on B, answered `no dial`. |
| (b) lane | A's dial plugged in, B holding the lane, no herdr on B's PATH. |
| (c) lane and herdr | As (b), with a `PrivateHerdr` installed and running on B, no panes. |

**For each window:**
- wait for B's devices pid;
- settle 60 s;
- for `PERF_SECONDS` (default 300), sample `ps -o time=,rss= -p <pid>` once a second;
- sum the `[observed] scan · … · <n> ms` lines of B's log in the window.

The report goes to `PERF_REPORT` as JSON. It gives each window's CPU % of one core, mean and max RSS, scans, and scan ms.
The scan's cost is (b) − (a), beside its own ms. herdr's is (c) − (b).

- [ ] **Step 1: Write the file.**
- [ ] **Step 2: Run it on the Mac Studio (macOS) and on Linux (Podman).** Use `E2E_BUNDLE=1` for the branch's bundle, and
  run (b) once more on the base `eafa5a3970`'s bundle as the before number.
- [ ] **Step 3: The stop rule.** If herdr's cost is more than the scan's on either platform, stop the queue and send
  the leader both reports before anything changes. Else put the table in the item's notes for the PR body.
- [ ] **Step 4: Commit the file.**

### Task 10: The quota stop (`u`)

**Effort:** high. **Depends on:** Task 8.

**Files:** Modify `cli/src/services/devices.ts` and `cli/src/cable/noticePosts.ts` (`u…` is `quota`). Test
`cli/src/services/devices.spec.ts` and `cli/src/cable/noticePosts.spec.ts`.

**The wiring:**
- **On B:** `RowPresses.pin` is `needs.quotaPin`, and the words go by `replySends.voice`. `quotaReplied` closes the row
  as it does here.
- **On B, the ring count (answer 1):** `quotaStopped` counts `failedRang` only when `said === 'rang' && dialOn`. A row
  `rang` only because B holds the lane is `failedKind(agentId, 'quota')`, as a quiet row is.
- **On A:** `replyPin` and `sendReply` take an `r…` row with `act: 'v'` through `remotePin` and `remoteReply`, which read
  `remote.remoteRow(id)` where there is no card. A Reply is `rings.acted(agentId)`, as on a remote card. The row's ring
  counts by Task 7's path, under the key `remote:quota:<agent id>` in place of `remote:<r id>`, which Task 11's menu
  shares.

- [ ] **Step 1: Write the failing tests.**
  - **The parity test,** with the fixtures of "a quota stop (#5343)" (about line 12672): `[made, repliedOnPro, madeAgain,
    ignoredOnPro, madeAgain, nextTurn]`, for Codex in a pane and for Claude Code's hook report.
  - **On B:** the words of the Reply on A reach B's agent through `replySends.voice`, and B logs
    `quota · closed · replied`.
  - **Past B's notify limits,** the row reaches A quiet, as locally.
  - **The ring counts (answer 1):**
    - on A, the quota row that rang counts `dial_ring_wait_remote` once, and a Reply on A is `acted`;
    - on B with no dial of its own, no `dial_ring_failed_*` name is counted for it;
    - on B with a dial of its own too, `dial_ring_failed_<source>` is counted once, from the source `quotaStopped` is
      given today.
  - The `rowKindOf` case.

  Run them; they fail. Commit.
- [ ] **Step 2: Write the wiring.** Run the file and `npm run test:core`; they pass. Commit.

### Task 11: The usage-limit menu (`m`)

**Effort:** xhigh. **Depends on:** Task 10.

**Files:** Modify `cli/src/services/devices.ts` and `cli/src/cable/noticePosts.ts`. Test
`cli/src/services/devices.spec.ts` and `cli/src/cable/noticePosts.spec.ts`.

**The wiring:**
- **`noticePosts.ts`:**
  - `q…` with `act: 'm'` is `menu`;
  - a menu's `opts`, `pick` and `replaces`, and its quota row's `pick: false`, go into the row card;
  - `RowsOut` copies what was told of the row it `replaces` before it decides `sound`, as `NeedsDial.frame` does.
- **On B:** `menuPicked(id, key)` is the `needsPick` body, used by a dial's Send here and by `RowPresses.pick`.
- **On B, the ring count (answer 1):** `paneAsked`'s menu counts `failedRang` only when `said === 'rang' && dialOn`,
  else `failedKind(agentId, 'quota')`, as `quotaStopped` does (Task 10).
- **On A:** `needsPick` sends an `r…` id of a menu row to `remotePick(id, key)`. It returns `true` as a local pick does,
  and sends `notice_answer { id, pick }` once while a pick of that row is on its way. On `closed`, the row is dropped.
  A pick is `rings.acted(agentId)`.
- **On A, the ring count (answer 1):** the menu and its quota row are one need, as one failed turn an agent is in
  `ringCounts`. The menu counts under its quota row's key, `remote:quota:<agent id>` (Task 10), which `waitRang`
  holds once, in either order.

- [ ] **Step 1: Write the failing tests.**
  - **The parity test,** with the fixtures of "#5326" (`limitMenu`, `menuCard`): `[quotaMade, menuAsked, pickedWait,
    menuClosed]` and `[quotaMade, menuAsked, pickedUpgrade]`. It is compared on both dials: the Pro, which picks, gets
    the menu row, and the round dial gets the quota row.
  - **One ring for the need** on each dial.
  - **The ring counts (answer 1):**
    - on A, the quota row then its menu count `dial_ring_wait_remote` once, and so do the menu then its quota row, in
      one post and in two;
    - on B with no dial of its own, no `dial_ring_failed_*` name is counted for the menu;
    - on B with a dial of its own too, one `dial_ring_failed_harness` for the stop, as today.
  - **On B:** the pick reaches B's `core.questions.answerReviewed` with the menu's label, and the row's line after a
    refused pick reads `MENU_LINES.closed` on A.
  - **The `noticePosts.spec.ts` cases:** the menu mapping, and the menu's `sound: false` when its quota row was told.

  Run them; they fail. Commit.
- [ ] **Step 2: Write the wiring.** Run the file and `npm run test:core`; they pass. Commit.

### Task 12: An outside agent's wait (`w`)

**Effort:** high. **Depends on:** Task 11.

**Files:** Modify `cli/src/services/devices.ts` and `cli/src/cable/noticePosts.ts` (`w…` is `wait`). Test
`cli/src/services/devices.spec.ts` and `cli/src/cable/noticePosts.spec.ts`.

- [ ] **Step 1: Write the failing tests.**
  - **The parity test** for a permission prompt outside a pane, made by the hook through each side's `fakeListener`:
    `[asked, ignoredOnPro, askedAgain, answered]`.
  - After ✕, the row is hidden on both, and it comes back quiet at the next prompt, as locally (`needs.ignore`).
  - The `rowKindOf` case.

  Run them; they fail. Commit.
- [ ] **Step 2: Map `w…` and fix what the parity test shows** (B's waits with no dial attached here). Run the file and
  `npm run test:core`; they pass. Commit.

### Task 13: A Harness pane's question (`q`): one need with the fleet's frame

**Effort:** xhigh. **Depends on:** Task 12.

**Files:** Modify `cli/src/services/devices.ts` and `cli/src/cable/noticePosts.ts` (`q…` with `act: ''` is
`question`). Test `cli/src/services/devices.spec.ts` and `cli/src/cable/noticePosts.spec.ts`.

**The wiring on A:**
- B's question row is tied to the fleet's open question (`farOpen`) by `row.agent.id === event.agentId` and
  `row.id === 'q' + sha256(requestId).slice(0, 8)` (Decision 7).
- The pair rings as the local pair does:
  - one question frame on each dial;
  - the row's `ring` and `take` as locally;
  - one ring count for the need (answer 1): a `question` row counts no ring of its own on A. The need's count is the
    fleet frame's, `questionWait(agentId, requestId)` with source `remote` (`dial_ring_wait_remote`, as A counts it
    today), counted at the frame whether the row came before it or after.
- The fleet's `questionClosed` drops the tied row at once, remembered as a close.
- **A ✕ on the row leaves the frame open** (answer 5), as on one computer: the row goes from A's dials and B is told
  (`needs.ignore` there), and no `questionClose` is sent. B's close of the row that follows leaves the frame too. The
  frame closes only with the fleet's own `questionClosed`.
- **On B (answer 1):** the pane question's ring count stays behind `cable.isConnected` (a dial attached on B), as
  today, so a row `rang` only for the lane counts no `dial_ring_wait_harness` on B.

**The pair helper:** `askOnB` hands B's port the question card and fires A's fleet `question` event, as B's core does.
Its order is the test's to choose.

- [ ] **Step 1: Write the failing tests.**
  - **The parity test:** `[asked, ignoredOnPro, answered]`, comparing needs rows, A's `question` and `questionClose`
    calls, and its ring counts.
  - **A queued question that follows in place (#5520) on B** keeps the row with no ring on A.
  - **Review Focus 5:**
    - the row first, then the frame: one need;
    - the fleet placing B's agent after the row came: one need;
    - the frame closed first: the row goes.
  - **A ✕ on the row (answer 5):** ✕ on A's Pro drops the row from both of A's dials, B's row goes, and A sends no
    `questionClose`: the frame stays open on each dial. The fleet's `questionClosed` then closes it. Locally the same
    steps give the same calls (the parity test's `ignoredOnPro`).
  - **The ring counts (answer 1):**
    - on A, one `dial_ring_wait_remote` for the need, the row first or the frame first;
    - on B with no dial of its own, no `dial_ring_wait_harness`.
  - The `rowKindOf` case.

  Run them; they fail. Commit.
- [ ] **Step 2: Write the wiring.** Run the file and `npm run test:core`; they pass. Commit.

### Task 14: End to end: B's Harness pane kinds on A's Needs you dial

**Effort:** xhigh. **Depends on:** Tasks 13 and 9 (the stop rule cleared).

**Files:** Modify `cli/e2e/notifyAcrossMachines.e2e.ts` (its header lists the new cases), and `cli/e2e/harness/fleet.ts`
only if B needs a Codex pane helper.

**Setup:** `fresh({ secondDialOnA: NEEDS_DIAL })`, with B's agents in Harness panes.

**For each kind** (`it` each):
- A's `NEEDS_DIAL` gets the row, rung once: `rowRang(dial, row.id)` has length 1, with `where` ending
  `· <B's name>`;
- its `kind`, `act` and `text` are those the single-machine file asserts for that kind;
- it is gone from A once the need ends on B.

| Kind | How it is made on B | Row on A | Its end on B |
|---|---|---|---|
| Stopped | Claude Code, `!hold`, then its engine SIGKILLed, as `dialStopped.e2e.ts` does | `text: STOPPED_LINE`, `act: ''` | its pane closed |
| Pane dialog | Claude Code `!account` | `text: dialogLine('account')` | Esc in the pane |
| Quota | Codex `!fail usage` | `act: 'v'` | a voice Reply spoken on A reaches B's Codex (the fake backend's words, as the Reply test does) |
| Pane question | Claude Code `!ask` | one question frame on each of A's dials, and one ring on the row | answered on B |

**Logs:**
- B logs `[device] row · post · <kind> · taken`, and A logs `[device] notice · take · <kind> · rang|quiet`;
- neither daemon's log holds a row's line, B's row ids or an agent id.

**Not here:** the menu is not drawn by the fake engine. It is the unit test's and the real check's.

- [ ] **Step 1: Write the cases and run them on the branch head:**
  `cd cli && E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts e2e/notifyAcrossMachines.e2e.ts`. Fix any gap
  red-first at the layer where it lives.
- [ ] **Step 2: Commit.**

### Task 15: End to end: B's outside kinds on A's Needs you dial

**Effort:** xhigh. **Depends on:** Task 14 (the same file).

**Files:** Modify `cli/e2e/notifyAcrossMachines.e2e.ts`.

- **Wait:** an outside Claude Code on B (`Outside`) runs `!permit printf hi`.
  - A's `NEEDS_DIAL` gets `{ kind: 'wait', act: '' }`, rung once.
  - ✕ on A hides it on both, and it comes back quiet at the next prompt.
  - Answered, it goes.
- **Startup dialog:** a fake Claude Code at its trust dialog in B's own tmux (`InOwnTmux`), B's observed agents on, B
  holding the lane.
  - A rings once with `{ kind: 'pane', text: dialogLine('trust') }` within `LOOK_MS`.
  - Answered in the pane, it goes on A.
  - B logs `[dialogs] look ·` lines with no dial of its own.

- [ ] **Step 1: Write the cases and run them** as in Task 14.
- [ ] **Step 2: Commit.**

### Task 16: The docs

**Effort:** medium. **Depends on:** Task 13. A docs task: no test, one commit.

**Files:**
- `cli/AGENTS.md`, the devices row (line 81), beside the cards between computers:
  - B's own Needs you rows posted to the dial hosts (`cable/noticePosts.ts`);
  - A keeping them under limits of their own (`cable/remoteNotices.ts`);
  - the open scan, herdr's source and the #5624 look running while B holds the send-only lane.
- `docs/product-measurement.md`: the new counts' rows, beside `dial_ring_wait_remote`, as the leader's answers 1 and 2
  decide them:
  - `dial_ring_wait_remote` now also counts a linked computer's Needs you row that rang here, once a need;
  - a computer's `dial_ring_*` counts only the rings of a dial attached there, never a row posted for another's;
  - `dial_row_post_<kind>` is once per new or changed row card in a post, and `dial_row_post_failed` once per post no
    host took.

- [ ] **Step 1: Edit both files.**
- [ ] **Step 2: Commit.**

**The order:**
- T1 → T2, then T3 → T4, T5 and T6 at once;
- then T7 → T8;
- then T9 beside T10 → T11 → T12 → T13;
- then T14 → T15, and T16 after T13.

The longest chain is 12 tasks: T1 → T2 → T3 → T4 → T7 → T8 → T10 → T11 → T12 → T13 → T14 → T15.

---

## Verification

**Local gates** (on macOS, recorded in the PR body):
- `cd cli && npx tsx scripts/gen-core-specs.ts && npm run test:core`;
- `npm run typecheck` in `cli/` and `backend/`;
- `python3 scripts/local-checks.py --run` from a clean tree at the final commit, its receipt pasted into the PR body.

**PR CI must be green:**
- the CLI unit suite (macOS, Linux and Windows);
- `linux-e2e`, which `scripts/ci-plan.py` selects for these paths: `LINUX_E2E_DIAL_CARD_FILES` with
  `notifyAcrossMachines.e2e.ts`, the needs and dialog files for `needs.ts` and `devices.ts`;
- the backend jobs, for the contract's copy.

**End to end:** Tasks 14 and 15's file, on the Mac Studio (macOS) and on Linux (Podman), with `HARNESS_TEST_WORKERS=4`.

**Measures:** Task 9's table goes in the PR body, before and after, with and without a lane, and the scan and herdr
apart.

**Windows:** the unit suite in PR CI runs the same post path. There is no end-to-end check there (the spec's
platforms).

**The real check, the user's** (held for the leader; the tester does not run it):
- on #5597's pair, Ken's Pro on the MacbookPro (A) and the Mac Studio (B), at Ken's "ready";
- row 9: a Claude Code agent on B at its usage limit, its quota row and its menu on A's Pro;
- a row per kind the fake engine cannot draw: the menu, a Claude Code quota stop;
- each proved from both ends' logs (`row · post`, `notice · take`).

## The leader's answers (2026-12-18)

1. **Ring counts.** A counts each remote row's ring as `dial_ring_wait_remote`. B counts only the rings of a dial
   attached on B: a row `rang` only because B holds the lane counts nothing on B. Tasks 7, 10, 11 and 13.
2. **`dial_row_post_*`.** `dial_row_post_<kind>` once per new or changed row card in a post; `dial_row_post_failed`
   once per post no host took. Tasks 5 and 7.
3. **B's devices restart.** B's first rows post after its start carries `all: true`, and A closes B's other rows.
   Tasks 2, 3 and 5.
4. **Rows a host limited.** A row a host did not take is owed there, and goes again by itself (Decision 5).
5. **B's pane question.** A ✕ on the row leaves the fleet's question frame open, as on one computer; the frame closes
   with the fleet's own `questionClosed`. Task 13.

## Builder's calls on the planner's last two questions (Builder08, from answers 3 and parity)

The plan builds what each says first; the "Else" is the other way.

1. **B starting with no row (answer 3).** To close A's rows left from before, B sends an empty post,
   `{ cards: [], rows: [], all: true }`, which the wire then accepts (Tasks 2, 3, 5). Else those rows stay on A until
   B's first row or A's next sync.
2. **The sound of a row a host did not take.** It is sent with its sound until that host surely heard, so it rings when
   it first reaches A, as a dial's own `told` works (Decision 5).
