# Every Needs you row on a linked computer reaches the account's dial (#5683)

## Intent

Ken's goal: the dial treats every computer of the account the same. Suppose an agent on a linked computer (B) is stuck:
it is at its usage limit, asks a question, waits on a dialog, or its turn was stopped. Then the account's dial on
another computer (A) shows the same Needs you row as for an agent on A. That is the same kind, one ring per need, the
same buttons, the same ✕ and the same closes. Nobody has to sit at B to notice.

Found on Ken's Pro on 2026-12-18. Leader01, on the Mac Studio, hit its 5-hour limit. The MacbookPro's dial showed only
the turn's last words as a bubble, with no Needs you row.

## Every computer (AGENTS.md 14)

- **Both ways:** every computer of the account runs this, so an agent on any of them reaches every dial on the others,
  A's rows reach a dial on B as B's reach A, and a computer with a dial of its own posts its rows to the others too.
- **What cannot be the same, and why:**
  - A tap on A doesn't bring B's app forward: each screen keeps its own view, and A never moves B's (AGENTS.md 14). It
    toasts `On <computer>`, as a remote card does today. Reply, the answer and ✕ work as on B.
  - A computer that is off or unreachable has its rows closed on the others after a minute, and brought back when it
    returns. Its agents can't be reached meanwhile.
  - A computer that holds no key for another (#5597's `not linked` line) can't seal a row for it, and `notify` there
    says why.
- **A window's tab on A** covers B's outside waits as it covers A's own: they show, and ring once, as the tab goes. A
  window on B covers none of them on A.
- **One gap, a non-goal:** dials older than `needs` (round dial firmware before
  #4711). There, B's rows show no equivalent on A, though B's own older dial would show some of them as a question frame
  or a turn error.

## What reaches A today

This was surveyed at eafa5a3970 and probed end to end on Linux with a round dial and a Needs you dial on A
(issuecomment-7836753968, issuecomment-7836849563).

| B's row (`cable/needs.ts`) | On A today |
|---|---|
| `notify` card | yes (#5597) |
| quota stop `u` | no |
| usage-limit menu `m` (#5326) | no |
| stopped turn `s` (#5545) | no |
| outside agent's wait `w` | no |
| outside agent's startup dialog (#5624) | no: B does not even look for it without a dial of its own |
| Harness pane question `q` | only the fleet's question frame; no Needs you row |
| Harness pane dialog (#5479) | nothing |

## Goals

- **Parity:** each of the seven kinds above reaches A's Needs you dial as the same row it would be had the agent run on A.
  The only difference is that the place names B. The same ring rule applies (once per need, quiet when it would be
  quiet here), and so do the same buttons (Reply only on a quota row whose words reach its agent, a pick on the menu,
  none elsewhere), the same ✕, and the same closes.
- **The proof** is a parity test. Each kind runs once with the agent on A and once with it on B, and A's needs frames
  must match field by field, apart from the row id and its place.
- B's idle cost, with and without the send-only lane, is measured in the PR.

## Non-goals

- Dials older than `needs` (the round dial before #4711): they keep what they show today. The rows of their own
  computer reach them differently anyway (a turn error, a question frame), and Ken's dial is a Pro.
- Opening B's agent from A. A tap toasts `On <computer>`, as a remote card does today.
- Any answer #5640 does not allow from a dial.

## Anti-goals

- **A second path.** Every kind crosses by `notice_*` (PM). No new `DEVICES_REQUESTS` entry, no core change, no second
  lane.
- **A double.** A need that rings twice on A, or shows twice as a row. A pane question already crosses as a fleet
  question frame, and it must stay one need on A.
- **A cost on an account with no dial anywhere.** Nothing new runs there.

## Constraints

- **The core** (`cli/AGENTS.md`, Protect the core): nothing new in it. Every new piece runs in the devices process.
- **The answer rule (#5640).** A dial answers only a one-session allow or a decline. Any other row says
  `answer on the computer`. Locally, the wait, pane, dialog and stopped rows have no button (P19), so on A they have
  none either.
- **The notice limits (#5597):** 40 remote cards per sending machine, a burst of 5 posts refilled 1 a second, and the
  sizes in `noticeFrames.ts`. Rows count against them.
- **Compatibility with 0.7.70 hosts and senders.** An older host refuses a whole post or sync answer that holds a card
  of a kind it does not know (`noticeFrames.ts` `cardOf`). Rows must not make an older host drop the `notify` cards
  travelling beside them.

## Approaches

- **A. B posts each of its Needs you rows over `notice_*` (chosen; leader, 2026-12-18).** B's devices already hold six
  of the seven kinds, quietly, while A watches. The core copies each card it sends a watching device to B's own devices
  (`core/main.ts` `onOutboundCommander`), and the hook-made kinds reach B's devices anyway. B posts each row as a row
  card, carrying its kind and its buttons. It closes and syncs the rows as it does `notify` cards, and resends a failed
  sync by #5680's path. A draws each row as one of its own.
- **B. A builds rows from what the fleet relays, plus new fleet events for the other kinds.** Rejected. The quota stop,
  the wait and the stopped turn are made in B's devices, not its core, so the fleet would need core changes, and it
  would be a second path.
- **C. B relays its whole needs frame to A as a new request.** Rejected. It needs a new core request name, and it is a
  second path with none of the cards' limits or closes.

## Design

### On B (the agent's computer)

1. **Making the rows.** B holds its Needs you rows as it does today. While B holds the send-only lane (the account has
   a dial elsewhere and none is plugged in here), its `Needs` treats the lane as an attached dial for the newness rule
   (`needs.attached`). A row made at the lane's start, or replayed then, is quiet; one that comes later is new. That is
   the rule a dial attached here follows.
2. **The outside startup dialog look (#5624)** runs while a dial is attached here, and now also while B holds the
   send-only lane. The look has no process list of its own: it reads the open scan's, and takes its candidates from
   herdr's source. So while B holds the lane, B also runs the open scan (`scanOpen`, every `OPEN_SCAN_MS`) and herdr's
   source, for full parity (leader, 2026-12-18, option 2). Each keeps its existing bounds, back-off and caps. All three
   stop when the lane closes, and the look's rows go then, as they go with the last dial today. The lane is let go once
   the closes of those rows are answered, 15 s at most. The PR measures B's
   idle cost (CPU and memory of the devices process) with and without a lane, and the open scan's and herdr's watch's
   cost apart. If herdr's watch costs more than the scan, the leader is told with the numbers before anything
   changes. Outside waits (`w`) are unaffected: they come from hooks alone, here and on B.
3. **Posting.** At each change of its rows (`needsChanged`), B posts its own rows that are new or changed since its
   last post: not a `notify` card, which already crosses, and not another computer's row. A row changes when its line,
   buttons or options change under the same id: a wait's new prompt, a queued question taking the open row's place, the
   menu's line after a pick. All of a change's rows go in one post (builder's call, after the builder check). A changed
   row rings again only when it became new again, as it would here. It posts them to the account's linked
   dial hosts through `NoticePosts`, at most 40 open, never retried. A row card carries:
   - the row's id;
   - its kind (`wait`, `question`, `dialog`, `menu`, `quota`, `stopped`);
   - its line, as the row holds it;
   - its buttons: `v` for a quota row whose words reach its agent, `m` with its options for the menu, and none
     otherwise;
   - the agent (id, name, engine, pane);
   - `sound`: whether the row is new, decided by B's own rules, notify limits included, as a `notify` card's is today
     (builder's call);
   - for the usage-limit menu and its quota row, both rows with their `pick` and `replaces`, so A picks per dial as
     `NeedsDial` does here (builder's call).

   With more than 40 rows open, B posts the newest 40 (builder's call).
4. **Closes.** A row that goes on B (answered, its agent's next turn, deleted, left, ✕ on B or on A) is closed at
   every host by `notice_close`, as a card is.
5. **Syncs.** A host's sync answer carries B's open rows, restored and never rung, beside its cards. A host syncs as a
   dial comes to it, so each row in the answer counts as told: one made while A's dial was out comes quiet and never rings
   later, as a row made here with no dial does. A post that failed on the way may still have arrived, so its rows
   stay in B's posted set, to be posted again or closed. A sync that fails
   on the way is resent by #5680's owed path.
6. **Answers from A** (`notice_answer`), each routed to what that press does on a dial here:
   - a Reply on a quota row goes where a Reply on that row goes now (`needs.quotaPin`, then the voice send);
   - a pick on the menu goes to `needs.pick`;
   - a ✕ goes to that row's ✕ (`needs.ignore` for a wait or a pane row, the quota row's and the stopped row's own
     closes);
   - anything else is answered `not sent · answer on the computer`.

### On the wire (`cable/noticeFrames.ts`)

- Row cards travel in a new `rows` field of a post and of a sync answer's post, beside `cards`. An older host reads
  `cards` and ignores `rows`, so it never drops a `notify` card over one.
- A post of rows alone has an empty `cards`, which an older host refuses as `malformed`. That is logged on B by kind,
  as a post refused today.
- A row card is bounded as a card is: the line within `NOTICE_LINE_MAX_BYTES`, the agent as `agentOf` checks it, the
  menu's options at most as many and as long as the dial's menu row takes, and one id once in a post.
- A new `pick` answer joins `reply` and `close` in `parseNoticeAnswer`.

### On A (the dial host)

1. **Showing.** `RemoteNotices` keeps B's rows beside its cards, under limits of their own: 40 rows per sending machine
   and a burst of 5 posts refilled 1 a second. A burst of rows never makes a `notify` card `limited` (builder's
   call). Each is
   rung once by its id when `sound` is set, and never when restored. `Needs` draws each as the row kind B named, with
   the act B named, with `where` as `<place> · <B's name>` cut to the dial's width.
2. **One need, once.** A pane question of B's is both the fleet's question frame and B's posted row. On A they are one
   need, as a local pane question and its frame are: the row does not ring over a frame that rang, and closing one
   closes the other. The parity test checks this against the local pair. A ✕ on the row leaves the frame open, as it does
   here. A quota stop's row and its failed turn's card are one need too, whichever comes first: the row stands for the
   card on a dial that says `needs`, with one ring.
3. **Presses on A:**
   - Reply, pick and ✕ go back to B as `notice_answer`;
   - B's outcome is shown as a remote card's is today;
   - a tap toasts `On <computer>`.
4. **Losses.** B lost for a minute closes its rows, as its cards close today (`REMOTE_LOSS_MS`). B back brings them
   again by the sync, restored.

### Measures and logs

- **Counts** (fixed names, numbers only), by kind: `dial_remote_row_<kind>_shown`, `_rang` and `_closed` on A; on B,
  `dial_row_post_<kind>` and `dial_row_post_failed`.
- **Logs:** `[device] row · post · <kind> · <outcome>` on B, and `[device] notice · take · <kind> · rang|quiet` on A, for
  a card and a row alike. A row's line, name or ids are never logged.

## The parity test

- **Unit** (`devices.spec.ts`): for each of the seven kinds, the agent made on A, then the same agent on B whose row
  reaches A. Two daemons' devices in one spec, wired by the fake fleet's lane. A's needs frame rows compare field by
  field (kind, act, text, opts, ring, takes), apart from the id and the place. A ✕, a Reply (quota), a pick (menu) and
  the close are checked the same way. Red first, kind by kind.
- **End to end** (`notifyAcrossMachines.e2e.ts`, Linux): two real daemons, a fake Needs you dial on A, and B's fake
  Claude Code and Codex in a pane and outside one. Each kind is made on B and must ring once on A as its local twin
  does, then close. The pane question must ring once on each dial.
- **The real check** on #5597: row 9 (a B agent at its usage limit) and a row per kind that the fake engine cannot
  draw, proved from both ends' logs.

## Design (docs/feature-design-rules.md)

Reviewed revision: draft  Reviewer: Builder08

1. **Growth:** each row card on A lives until B closes it, B is lost a minute, A's devices stop, or the per-machine
   limit of 40 drops its oldest. B's posted set is its open rows, at most 40, and goes as each row goes. Nothing is
   stored on disk. [x]
2. **Concurrency:** single-threaded per process. B's posted set changes only in `needsChanged`. A's store changes only
   in its lane handlers, inside `part.call('dial')`. A resend and a post of one row are deduped by id on A. [x]
3. **Read cost:** a post is one row of at most ~1.5 KiB with the menu's options; a sync answer at most 40 rows. A reads
   nothing on disk. The parity test bounds the frame. [x]
4. **Scale:** 16 computers × 40 rows per host is 640 rows at most in memory (~1 MiB). The first warning is
   `dial_row_post_failed` and A's `limited`. [x]
5. **Compatibility:** new fields only (`rows`, `pick`). An older host ignores `rows` and refuses a rows-only post
   (logged), and its cards are untouched. An older sender posts no rows. Every reader of a post and of a sync answer is
   `parseNoticePost` and `parseNoticeSyncAnswer`, found by search. [x]
6. **Migration and rollback:** nothing stored, so a rollback leaves only B's rows unshown on A, as today. [x]
7. **Audience:** `noticeSender` on every `notice_*` request: the same account, a listed and pinned computer, sealed
   both ways. A row's line is the person's own text, as a card's is, and crosses only sealed. [x]
8. **Identity:** a Reply or pick runs on B as that press on B's own dial does, under the person's own agent session.
   No login is used. [x]
9. **Failure:** a post or close that fails is logged by kind on B. A sync restores what a failed post missed, by
   #5680's path. A host that refuses rows is logged on B. A row that did not reach A leaves A as it is today, and B's
   own dial (if one is plugged in later) still has it. [x]
10. **Platforms:** the devices process on macOS, Linux and Windows. The #5624 look is macOS and Linux only, as today.
    Tested on Linux (e2e) and macOS (unit). Windows runs the same post path in the core's process. [x]

## Left to the builder

- The exact field names of a row card and the `pick` answer, within the bounds above.
- How B diffs its rows for posts and closes (one set of posted ids, bounded by 40).
- How A ties B's pane question row to the fleet's frame of the same request, so it is one need (by agent and request
  id).
