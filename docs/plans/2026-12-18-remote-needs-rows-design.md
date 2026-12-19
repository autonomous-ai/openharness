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

- **A second path.** Every kind crosses by `notice_*` (PM). No new `DEVICES_REQUESTS` entry, no core change but the
  one in Constraints, no second lane.
- **A double.** A need that rings twice on A, or shows twice as a row. A pane question already crosses as a fleet
  question frame, and it must stay one need on A.
- **A cost on an account with no dial anywhere.** Nothing new runs there.

## Constraints

- **The core** (`cli/AGENTS.md`, Protect the core): nothing new in it, with one exception. It says its open questions to
  the devices as they connect: a plain fact of its own, the same cards a dial's attach gets. A devices process started
  again knows of none otherwise, so B's rows of them would go on A. Every other new piece runs in the devices process.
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
   the closes of those rows are answered, 30 s at most (15 s, and 15 s more for a new session's hello). The PR measures B's
   idle cost (CPU and memory of the devices process) with and without a lane, and the open scan's and herdr's watch's
   cost apart. If herdr's watch costs more than the scan, the leader is told with the numbers before anything
   changes. The bar is 0.25 % of a core at idle, on every platform, and no look holds the loop, which on Windows is the
   core's. So a look reads this computer once:
   - on macOS the process list gives each terminal too, so none is asked one by one, and reads command lines and whole
     paths of this account's processes alone (`lib/macProcessRows.ts`, `cable/hosts/scanView.ts`, `dialogLook.ts`);
   - `lsof` runs only while a process of this account names the engine whose files it lists, and again only as one of
     those starts or ends, a conversation starts, its read failed, or five minutes went. A Codex with no hook that goes
     back to an older conversation is so listed under it within five minutes, where it was one;
   - the half-minute look at the listed agents reads the process list once a minute, with the scan, while each one's
     process runs, and at once when one is gone. An agent whose pid went to another process may so stay listed for up to
     a minute, where it was half of one;
   - every engine's reader shares one read of PATH a look (`ownershipOf`, `externals/support.ts`). On Windows alone it is
     off the loop (`engineFiles`), for the look at listed agents and Codex's server too: elsewhere that read may wait for
     the person's login shell, and the check before a conversation opens, which the core gives 4 s, never does.
   Outside waits (`w`) are unaffected: they come from hooks alone, here and on B.
3. **Posting.** At each change of its rows (`needsChanged`), B posts each dial host its own rows which that host has
   not taken as they are: not a `notify` card, which already crosses, and not another computer's row. A row changes
   when its line, buttons or options change under the same id: a wait's new prompt, a queued question taking the open
   row's place, the menu's line after a pick. All of a change's rows go in one post (builder's call, after the builder
   check). A changed row rings again only when it became new again, as it would here. B keeps what each linked dial host
   answered (`RowsOut`), at most 40 rows open, and asks a host one thing at a time: a close, then a post. A row that
   became new again under its id (a prompt asked again in the same words) is closed there first, so it rings again. One
   that went and comes back as it was (a wait the person cleared) is posted again, quiet.

   **What a host is still owed goes again by itself** (the leader's decision, 2026-12-19, in place of "never retried"):
   a row past A's limits, or a post, an `all` post or a close that got no answer.
   - One timer for each host, only while that host is owed something: after 1 s, doubling to 60 s, back to 1 s once
     nothing is owed. What is owed goes as one post, after one close of the rows gone.
   - None while the link to that host is down. The lane says so (`gone`), or the live list shows it offline after a post
     or close got no answer. Its return (the lane's `alive` or `open`, the list's online edge) sends what is owed once.
   - None for a host that refused (an older CLI's `BAD_REQUEST`, `NOT_ALLOWED` and the like) or has no dial. It is asked
     again only with the next change, its link's return or its sync.
   - A row a host leaves out, of a kind its CLI does not know, is not owed there.
   - An owed row whose need ended is dropped. Its close goes only if the host took it, or may have.
   - One ring a need, however often it is sent: A remembers what it rang until the row closes.

   The first post waits for the core's first view. Before it B's devices know neither B's id nor what is open: A refuses
   a post under no id, and is then not asked again until something changes.

   B reads its core's view for a row only while its rows have somewhere to go (a dial on B or elsewhere), never for a
   cloud agent: once for an agent the view does not list yet, and with each open scan while a stopped row is posted, as
   an engine may run again in that shell.

   A row card carries:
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
4. **Closes.** A row that goes on B (answered, its agent's next turn, deleted, left, ✕ on B or on A) is closed by
   `notice_close` at every host that took it, or may have: a post that failed on the way may still have arrived. A close
   with no answer is owed, as a post is.
5. **Syncs.** A host's sync answer carries B's open rows, restored and never rung, beside its cards. A host syncs as a
   dial comes to it, so a row made while A's dial was out comes quiet and never rings later, as a row made here with no
   dial does. A row whose own sounding post lands after the answer that showed it rings then, once, as a card does.
   - The answer takes another way than B's posts and closes. A leaves its rows and its `goneRows` out when a post or a
     close of B's, or a ✕ on A, landed since the sync was asked: one time, for both.
   - So the answer proves nothing of what A holds. B posts that host every row once more after it, quiet. A host that
     names no `heldRows` (an older CLI) gets none.
   - A closes the answer's gone rows before it shows its rows, so those find room in the 40. Cards the same.
   - A sync that fails on the way is resent by #5680's owed path.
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
   and a burst of 5 posts refilled 1 a second; posts that say they are restored have a burst of 40 of their own, and a
   sync's answer, which A asked for, none. A burst of rows never makes a `notify` card `limited` (builder's
   call). Each is
   rung once by its id until B closes it, when `sound` is set, and never when restored. A menu and the quota row it
   stands for are one ring. `Needs` draws each as the row kind B named, with
   the act B named, with `where` as `<place> · <B's name>` cut to the dial's width.
2. **One need, once.** A pane question of B's is both the fleet's question frame and B's posted row. On A they are one
   need, as a local pane question and its frame are: the row does not ring over a frame that rang, and closing one
   closes the other. The parity test checks this against the local pair. A ✕ on the row leaves the frame open, as it does
   here.
   - The rows and the fleet's words come by two ways, each in its own order. So A holds what B posted and has not closed,
     and the fleet's word only takes a question's row off the dials or puts it back, with no ring.
   - A's fleet may not know the id of B's row: B keeps one question row an agent, under its turn's first queued question.
     A finds the row by its agent.
   - B's own close of a row is its question's end too. The fleet's next word of that question is older than what came
     since, so it takes nothing.
   - What came before A's fleet knew where the agent runs moves to that agent at the fleet's first word of it.
   - A card of B's agent waits behind that agent's question, dialog or wait on A, as a card here does.

   A quota stop's row and its failed turn's card are one need too, whichever comes first: the row stands for the
   card on a dial that says `needs`, with one ring.
3. **Presses on A:**
   - Reply, pick and ✕ go back to B as `notice_answer`;
   - B's outcome is shown as a remote card's is today;
   - a tap toasts `On <computer>`.
4. **Losses.** B lost for a minute closes its rows, as its cards close today (`REMOTE_LOSS_MS`). B back brings them
   again by the sync, restored, also when the list never said it came online. The fleet says a question's close once: one
   with no row here as B is lost, or as a dial comes to A, is forgotten, so it holds back no card of its agent. A
   computer that left the account has its cards and rows closed at once, as A reads the list without it: its own closes
   are refused from then on.

### Measures and logs

- **Counts** (fixed names, numbers only), by kind: `dial_remote_row_<kind>_shown`, `_rang` and `_closed` on A, `_shown`
  only with a dial attached that says `needs`; on B, `dial_row_post_<kind>` once for each new or changed row, and
  `dial_row_post_failed` once for each host that took none of the rows in its first post after a change, or after it
  came. A try after that counts in neither.
- **Logs:** `[device] row · post · <kind> · <outcome>` on B, each once until its rows or hosts change, and
  `[device] notice · take · <kind> · rang|quiet` on A, for a card and a row alike. An outcome is one of a fixed list:
  another computer's word is never logged. A row's line, name or ids are never logged.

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

1. **Growth:** each row card on A lives until B closes it, B is lost a minute or A's devices stop. A holds at most 40 a
   machine: one past them is `limited`, and owed. What B knows of each host is the rows it may hold, which go as each
   closes there (64 at most while that host answers no post), and what it was told (64 ids, or those it may hold), and
   goes with the host. A remembers at most 80 rung rows a machine. Nothing is stored on disk. [x]
2. **Concurrency:** single-threaded per process. B asks each host one thing at a time and works out the next from its
   answer, so two posts to a host cross only where one given up after its wait lands late: what it names may be held
   there, so it is closed or posted again, and A rings none of it twice, as only B's own close or `all` post ends a
   ring's memory there, never a sync's answer. A's store changes only in its lane handlers, inside `part.call('dial')`.
   A resend and a post of one row are deduped by id on A. [x]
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
9. **Failure:** a post or close that fails is logged by kind on B, and goes again by itself: 1 s doubling to 60 s, only
   while something is owed and the link is up, and once as the link is back (the leader's decision, 2026-12-19). A host
   that refuses is logged on B and not asked again until something changes. A hung request holds that host's next one
   for 15 s, 30 s with a new session's hello, and only while that host is out of reach: the next would wait on the same
   session, and all fail at once as the lane says it is gone. B's own dial (if one is plugged in later) still has every
   row. [x]
10. **Platforms:** the devices process on macOS, Linux and Windows. The #5624 look is macOS and Linux only, as today.
    Tested on Linux (e2e) and macOS (unit). Windows runs the same post path in the core's process. [x]

## Left to the builder

- The exact field names of a row card and the `pick` answer, within the bounds above.
- How B diffs its rows for posts and closes (what each host took, by id).
- How A ties B's pane question row to the fleet's frame of the same request, so it is one need (by agent and request
  id).
