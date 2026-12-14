# Agent Messages: status by push, replies to the asker only, and a waiting message ends (#5299)

## Intent

An idle Mac Studio's Desktop received 5,755 `agent_messages_result` frames on 2026-12-13 (census on #5293): the daemon
asks each machine holding one of its waiting messages for their status every 15 s, and the relay on the asking computer
copies every reply to every client attached to that machine's connection. 86,400 s / 15 s = 5,760: one peer, all day,
for 7 messages that never ended. This item:
1. has the receiving machine **push** a status when a message moves, so the sender stops polling;
2. sends each **reply only to the client that asked** (also a privacy fix: today any client on the same connection reads
   another client's results);
3. gives a waiting message an **end**: after 7 days it fails, code `EXPIRED`, with why it waited.

And it closes a gap found on the way: a machine's `status` answer to another of the owner's machines is not scoped to
messages that machine sent.

## Decisions (leader, #5299)

- **Q1 (a):** the relay routes each reply to the client whose request carried its `requestId`, through a bounded map;
  an entry goes on the reply, on a timeout, or when its client detaches. Frames with no recorded request still go to
  every attached client. Condition: list each client that reads replies it did not ask for, show none depends on them,
  test each client kind (done: see "Who reads another client's replies today").
- **Q2 (a):** the receiver pushes; the sender asks once when it wakes, plus a 15-minute safety ask, only while it has
  messages waiting on a pushing peer. Older peers keep today's 15 s ask.
- **Q3 (b):** the bound is 7 days, as for file messages. A harness stopped over a weekend loses nothing.
- **The own-account `status` gap** is fixed here, with its test.
- **Design approved** (leader, #5299 comment 7688179672) with the builder's three calls: a late reply to a gone asker is
  dropped; the sender ends only what it never handed over, a receiver of this release answers an unknown id `EXPIRED`
  for every asker, an older receiver gets the 15-minute ask with the "Update it" reason; the sender check goes into
  `applyRemote`.
- **P4 adds a security review** of the relay routing and the `status` and `status_changed` paths: a wrong client, an
  asker that has gone, a forged push, the 1,024 cap and the age. The pull request names it.

## Goals

- A status change reaches the sender without a timer.
- A reply reaches only the client that sent its request, for every reply type and every client kind.
- No message waits for good: it is delivered, fails, or expires at 7 days with a reason a person can act on.
- An older peer keeps working both ways, and no peer ever answers one with another machine's data.

## Non-goals

- No change to how a message is typed, held or refused (the mailbox's rules), only its end.
- No new frame type: the push is an action inside `agent_messages`, so no core list changes.
- Pushes that are not replies (`machines_changed`, `agent_synced`, `commander_question_close`, ...) keep reaching every
  attached client.
- The other census rows (#5293) are other items.

## Anti-goals

- A reply going to the wrong client, or to none, when it used to reach its asker.
- A message expiring while it is being typed, or a delivered message shown as expired.
- A new stored queue or a new timer per message.

## Approaches

**Replies.** (a, chosen) Route by the request's id in the relay (`lib/remoteRelay.ts`, gateway process): every reply
type, every client, no extra connection. (b) Move only the messages service's asks to an isolated connection
(`tool: true`): ends this flood, leaves every other reply copied to every client, costs a connection per peer.

**The net under a push.** (a, chosen) The sender asks at wake and every 15 minutes while it has messages waiting on a
pushing peer. (b) The receiver keeps each push until the sender takes it: a new stored queue with retries.

**The bound.** (b, chosen) 7 days. (a) 24 hours would end the census's all-day waits but lose a weekend's messages.

## Design

### 1. Replies to the asker only (`cli/src/lib/remoteRelay.ts`)

- **Record.** When a client's frame goes up through its session (`sessionFor().send`, before the `agent_browser_*`
  early return) and its payload carries a string `requestId`, the entry records `requestId → {client, reply types, at}`.
  Reply types: `rpcResultType(type)` (`lib/relayFrames.ts`); for `terminal_open` also `terminal_ready` and
  `terminal_error`. Internal sends (`client = null`: `terminal_resync`) record nothing.
- **Route.** In `bindAttached`'s sink, which every inbound path goes through (decrypted relay frames, P2P frames, the
  viewer proxy's delayed `agents_list_result` / `agent_create_result` deliveries): a frame whose type is a recorded
  reply type of its payload's `requestId` goes only to the client(s) that recorded it and are still attached; the record
  goes (for `terminal_open`, on `terminal_ready` or `terminal_error`). Any other frame goes to every attached client, as
  today. A frame is never routed by its id alone: `commander_question_close` carries a question's `requestId` that
  `harness tui` also sends in `question_response`, and every window needs that close.
- **Keyed by client and id.** Two clients may send the same id (counter-based e2e drivers; the TUI's
  `question_response` reuses the question's id): the record holds the set of clients that sent it, and the reply goes
  to each.
- **Bounds.** At most 1,024 records per relay entry; at the cap, the client holding the most records loses its oldest
  (clients that have left count as one holder), so a client flooding ids only pushes out its own. A record older than
  10 minutes (every client's own wait is 20-30 s) is dropped when the next is recorded. An id over 128 characters or a
  type over 64 is not recorded, and a record keeps at most 3 reply types (`terminal_open`'s set). A reply with no record (never recorded, or
  dropped by the cap or the age) goes to every attached client: today's behavior, never a lost reply to a client still
  waiting. The drop count is measured (below).
- **An asker that has gone.** When a client leaves the entry (`detach`; the sink refusing it in `bindAttached`), its
  records are marked "asker gone": a reply that later arrives for one is dropped, never broadcast. The messages
  service's `rpc` closes its line when its own wait ends, so this is the common case of a late reply, and broadcasting
  it would bring back the leak this item closes (builder's call). A record whose asker is gone still leaves at 10
  minutes or by the 1,024 cap. An entry that is replaced (`invalidate`, `forceReconnect`, its socket closing) takes its
  records with it: a reply to the old session cannot arrive on the new one.

### 2. The `status` answer is scoped (`cli/src/messages/service.ts`)

`statusOf(payload, from)` answers only for messages whose sender is `from`, on both paths: the tab path already passes
`ctx.from.machineId`; the own-account path (`case 'status'`) passes `asker.machine.machineId`, as `deliver` does
(`fromAsker`). An asker with no machine gets an empty answer. One predicate, `sentBy(entry, machineId)`, serves this
answer and the push (3).

### 3. The push (`cli/src/messages/service.ts`)

- **Receiver.** Every change of a delivery status this machine makes (`localChanged`: queued with a new reason,
  delivered with its `via`, failed with its code and reason, `EXPIRED`) for a message sent by another machine is pushed
  to that machine: `{ action: 'status_changed', statuses: [...] }`, own account by `rpc(at(machineId))`, another
  account by `askTab(tab, machineId, ...)` (the same route `deliver` used). Changes are batched per sender machine for
  1 s, at most 200 statuses a push, one push at a time to a machine (changes made meanwhile wait, merged, for the
  next). A push that fails is not retried: the sender's asks (below) cover it. With no route yet (the directory not yet
  read at start), the statuses are kept and go about 1 s after the first read.
- **An older sender** answers `UNKNOWN_ACTION`: the receiver stops pushing to it for an hour (as `activity` backs off,
  `ACTIVITY_REFUSED_MS`), and that sender keeps asking, as today.
- **Sender.** `status_changed` is a new remote-only action on the own-account path and a new case in `answerTab`. The
  sending machine is taken from the asker (`asker.machine`, `ctx.from`), never from the payload. A pushed status is
  applied only to a message this machine sent (`from.machineId === self()`) and only for a recipient on the pushing
  machine. Today `applyRemote` checks only the recipient, which was enough while statuses came only as answers to this
  machine's own asks; an unasked push needs the sender check too, or a machine could set statuses on any message in
  this machine's history that names one of its agents. The check goes into `applyRemote`, so the answers get it
  as well. Answer `{ ok: true }`. At most 20 pushes in 10 s are read from one machine (`PUSH_LIMIT`; a receiver flushes
  at most once a second, and a flush over 200 changes goes as several pushes); past that a push is answered ok, not
  read, counted, and that machine is asked at the next look (15 s). The windows hear of each changed message once per
  push. An answer to an ask or a hand-over is read up to 1,600 statuses (`ANSWER_MAX`, 200 × 8 recipients); one that a
  push overtook while it was out takes no queued status (only final ones), and that machine is asked again.
- **Who pushes.** A receiver of this release adds `pushes: true` to its `deliver` and `status` answers, and a push says
  it pushes. The sender keeps, in memory, the set of machines that said so (dropped when a machine leaves the
  directory). After a restart the set is empty, and the wake ask (below) fills it. A machine not heard from since is
  not taken for an older one: only a machine that answered without `pushes` is.
- **The asks.** `remoteStatus()` keeps its shape and caps (200 ids a machine); per machine it runs:
  - at wake (start, sign-in, service waking): every machine with messages waiting;
  - a machine in the pushing set: every 15 minutes (`REMOTE_SAFETY_MS`) while messages wait there;
  - any other machine (an older receiver, or not known yet): every 15 s (`REMOTE_STATUS_MS`), as today.

### 4. A waiting message ends at 7 days

- **One bound:** 7 days (`LIMITS.expiry`), the bound file messages already have (`LIMITS.fileExpiry` becomes this one
  constant).
- **Receiver.** The mailbox fails a delivery still queued 7 days after it took it (the local delivery's own time, this
  machine's clock): `failed`, code `EXPIRED`, reason `Not delivered in 7 days: <the reason it waited>` (for example
  "its harness is stopped"). Its inbox file goes, so it is never typed later. The change is pushed (3), and the sender's
  asks bring it if the push is lost. Checked on the mailbox's existing pump and at `start()`: no new timer.
- **Sender, a message it never handed over.** A text message still in the outbox 7 days after it was sent (the
  receiver never came back) fails `EXPIRED` here, reason `Not delivered in 7 days: <why it waited>` ("that machine is
  away"), and leaves the outbox: since this machine stops trying, it can never be typed later. This is the rule file
  messages already follow (`handOver`: `FILE_EXPIRED` at 7 days, spool deleted), unchanged; text messages join it, each
  keeping its own code (builder's call: files keep `FILE_EXPIRED` and their wording).
- **Sender, a message it handed over.** The sender does not end these itself: the receiver may still type one, and the
  sender would then show `EXPIRED` for a delivered message (an anti-goal) and invite a second send (builder's call).
  - To a receiver of this release, the receiver ends it at 7 days and pushes it, and the sender's wake and 15-minute
    asks bring that end if the push is lost.
  - To an older receiver (no `pushes`), which never expires: once the message is 7 days old the sender asks about it
    every 15 minutes instead of every 15 s, with reason `Waiting on <machine>; its Harness is too old to end this
    message. Update it.`, so it neither costs the 15 s ask for good nor shows a wrong end. It ends when that machine
    updates or answers delivered or failed.
  - A receiver whose history lost the message (pruned) answers nothing for it: the sender keeps the 15-minute ask; when
    that receiver is of this release, its answer carries `pushes`, and an id it does not hold as a message from the
    asker comes back as `failed`, code `EXPIRED`, reason `Not delivered: <machine> no longer holds it`, which ends it.
    An id it holds from another sender gets the very same answer, so an answer never tells one machine whether
    another's message exists; and the asker's store applies it only to its own message (3).
- **A late final answer wins:** the store keeps a final state against a late "queued" but lets one final state replace
  another (`store.ts` `status`), so a receiver's late "delivered" corrects a sender-side `EXPIRED`.
- **Copy:** `model.ts`, `store.ts` and `mailbox.ts` say "a message never expires" today; they change with it.

### 5. Who reads another client's replies today (the leader's condition)

Every client that selects a remote machine on the shared (non-isolated) connection, and what it does with a reply it
did not ask for. Isolated clients (tools: `agentClient`, `devices`, `newCommand`, `toolLink`, companions, the Desktop's
coding-memory connection, `groupSyncer`) get only their own replies already. None depends on another's reply:

| Client | Its request ids | A reply it did not ask for |
|---|---|---|
| Desktop, one `WsConn` per machine | `dsk_` + 32 hex; `term_…`, `brw_…` random | `ws_conn.dart` completes only its own pending ids; the rest reach `_handleEvent`: browser frames are dropped unless the id is the stream's (`browser_stream.dart:106`), `terminal_ready`/`terminal_error` unless it is the open's (`terminal_session.dart:697-703, 850`), every other reply hits `default: return` (`app_state.dart:22588`). |
| `harness tui` (`tui/`) | uuid v4; `question_response` reuses the question's id | `daemon.rs:374-384` completes on id and type; the rest reach `on_frame`, which has no reply arm (`app.rs:1720-1924`). |
| Messages service (`messages/rpc.ts`, `openMessagesLine`) | 16 random bytes | Only `agent_messages_result` with its own id (`rpc.ts:106`). |
| `harness orchestrator` | 16 random bytes | Only its own type and id (`orchestrator/command.ts:27`). |
| `harness remote` (`remoteCommand.ts`) | `randomUUID` | Only its own type and id (`:217`). |
| E2E and dev drivers (`e2e/gridSwitchDriver.ts`, `scripts/…`) | counters in two | Match by id; the per-client record keeps two drivers' equal ids apart. |

The remote gateway already assumes this (`gateway/gateway.ts:512-515`: "each app takes a reply by its own request id
and ignores the rest").

### Design checklist (docs/feature-design-rules.md)

Reviewed revision: this spec. Reviewer: the leader.

1. **Growth.**

   | Record | Created | Updated | Finished | Lost (crash) | Deleted |
   |---|---|---|---|---|---|
   | Reply record (relay, memory) | a client sends a request with an id | another client sends the same id | its reply arrives | gateway restart: gone, replies broadcast | 10 min old, 1,024 cap, its client detaches |
   | Pushing set (sender, memory) | a `deliver`/`status` answer says `pushes` | — | — | restart: empty until the wake ask | the machine leaves the directory |
   | Push refusal (receiver, memory) | a sender answers `UNKNOWN_ACTION` | — | after an hour | restart: gone, tried again | after an hour |
   | Push batch (receiver, memory) | a status changes | more changes within 1 s | sent | crash: lost; the sender's asks cover it | sent or failed |
   | Delivery status (stored, existing) | sent / taken | push, answer, mailbox | delivered, failed, `EXPIRED` (receiver at 7 days; sender for its outbox at 7 days; an id a receiver of this release no longer holds) | kept on disk (`state.json`) | the history cap, now that a waiting one ends |
   | Reply record marked "asker gone" (relay, memory) | its client detaches or is refused | — | its late reply arrives (dropped) | gateway restart: gone | 10 min, 1,024 cap, the entry replaced |

   Readers of "all records" with the new end state: the history list, `harness send` alone, the windows'
   `messages_changed`: an `EXPIRED` message is a failed one with its reason, as `FILE_EXPIRED` is today.
2. **Concurrency.** One event loop per daemon; each write is one `store.status` call. Invariants: a final state is
   never undone by "queued" (existing guard, every path: push, answer, mailbox, expiry); expiry acts only on a status
   still queued when it runs (mailbox pump and service tick read and write in one turn); the record map is touched only
   on the gateway's loop. A push and an answer that cross apply the same states; the later final state stands.
3. **Read cost.** A push: at most 200 statuses (~150 bytes each, ~30 KB), only the changed ones, to the one machine
   that sent them; it loads nothing from disk. A safety ask: at most 200 ids each way, every 15 min per pushing peer
   with messages waiting. A routed reply goes to 1 client instead of all attached. Tests assert the push holds only
   changed statuses and the routed reply reaches one client.
4. **Scale.** At 10x (70 waiting messages, 10 peers): 40 safety asks an hour, against 2,400 today; the record map at
   1,024 holds far more than any client's requests in flight. The first warning: the relay's broadcast-for-lack-of-a-record
   count and the status asks per hour, both logged hourly (8).
5. **Compatibility.** Every reader of each new field and state:
   - old sender, new receiver: its 15 s asks are answered as today, scoped to its own messages; the push is refused
     (`UNKNOWN_ACTION`) and stops for an hour; `pushes: true` in answers is ignored (unknown fields pass).
   - new sender, old receiver: no `pushes` in its answers, so the sender keeps the 15 s ask; the old receiver never
     expires, so after 7 days the sender asks every 15 minutes and says the other machine must update.
   - new receiver, an id it no longer holds: answered `failed`, `EXPIRED` with no recipient and no reason (the plan's
     open question 1); a sender of this release applies it to its own still-queued recipients there, in its own words;
     an older sender skips a status with no recipient and keeps its 15 s ask, as today.
   - `EXPIRED` on an old sender: `applyRemote` accepts any `^[A-Z][A-Z_]{0,31}$` code; it shows as a failure with the
     reason.
   - the Desktop, the TUI, the CLI clients: unchanged readers of replies (5); none branches on a delivery code (search:
     no `EXPIRED`, `FILE_EXPIRED` or `NOT_IN_TAB` in `desktop/lib`, `mobile/`); windows show the reason.
   - a rolling deploy mixes all of these; each pair above holds in either direction.
6. **Migration and rollback.** No migration: no new stored field (`EXPIRED` is a code and reason in the existing
   status). Deploy order does not matter (5). A rollback: the previous release refuses pushes (senders keep asking),
   ignores `pushes`, shows `EXPIRED` messages as failed with their reason, never expires again, and broadcasts replies
   as today. No production data is read or rewritten, so no restore check (N/A).
7. **Audience.** One predicate, `sentBy(entry, machineId)`, decides which statuses a machine may get: the own-account
   answer, the tab answer and the push all call it; the asker's machine comes from the relay's pairing record or the
   tab's sealed sender, never from the payload. Copies of status data: the sender's store and its windows
   (`messages_changed`, local only); replies, now only to the asking client; logs carry counts only. The push carries
   statuses and reasons, no message text.
8. **Identity.** Pushes and asks run as this machine's daemon, over the account's relay (own machines) or the shared
   tab's sealed session (another account's), as `deliver` does. No person's login or engine is used. With no route
   (a tab gone) nothing is pushed, and the existing `NOT_IN_TAB` hold applies; while the directory is still unread at
   start, the push waits for its first read.
9. **Failure.**
   - push lost (sender offline): the sender's wake or 15-minute ask brings it; the person sees the old state for up to
     15 minutes.
   - push refused by an older sender: that sender keeps asking.
   - push past the 20-in-10 s limit: not read; the sender asks that machine within 15 s.
   - a message that cannot be delivered: after 7 days the sender sees "Not delivered in 7 days: its harness is
     stopped" and can send it again.
   - the receiver gone for good before taking it: the sender's own end at 7 days (the outbox).
   - an older receiver that never ends it: after 7 days a 15-minute ask and a reason that names the update.
   - a reply whose asker has gone: dropped, counted. A reply with no record: broadcast, as today; counted.
   - an expiry racing a delivery: one loop turn; a final state from the receiver replaces any earlier one.
10. **Platforms.** The daemon on macOS, Linux and Windows; no platform code. The Desktop and the TUI are unchanged.

## Measures (code standard 8)

An hourly daemon log line, counts only: status pushes sent, received, refused by an older sender, and limited (another
machine's, past 20 in 10 s); status asks by kind (wake, safety, older peer); replies routed, broadcast for lack of a
record, records dropped. Together with the Desktop log's
`agent_messages_result` lines they give the numbers below.

## Numbers

Before (Desktop log, 12-13): 5,755 `agent_messages_result`, about 240 an idle hour. After: on an idle hour with
messages waiting on a pushing peer, the daemon makes 4 safety asks and the Desktop receives none of them. Measured on
this Mac Studio when a release carries it (the everyday daemon is not swapped), and in the tests' counts before.

## Tests (each fails first)

- **A status reaches the sender with no timer:** two machines (`service.files.spec.ts` `pair()`): the receiver delivers;
  the sender's status is "delivered" without the clock passing any ask.
- **A reply reaches only its asker:** `remoteRelay.spec.ts`, two clients on one entry: A's request's reply reaches A
  and not B (the privacy test); a frame with no record (a push) still reaches both; detach drops the record.
- **Each client kind still gets its own replies** (the request shapes the relay sees): a Desktop request
  (`dsk_…` → `*_result`), a terminal open (`term_…` → `terminal_ready` and `terminal_error`), a browser open (the
  early-return path), the viewer proxy's delayed `agents_list_result` (`remoteRelayRestart.spec.ts` fixture), the TUI's
  `question_response` with a shared id (the close still reaches every client), and the messages service's
  `agent_messages` ask.
- **A waiting message ends at its bound:** the mailbox fails it `EXPIRED` at 7 days with its reason and removes the
  inbox file; the sender fails a text message still in its outbox at 7 days; an older receiver's message moves to the
  15-minute ask at 7 days; a receiver of this release answers an id it no longer holds `EXPIRED`.
- **A pushed status changes only this machine's own messages:** a push naming a message another machine sent here
  changes nothing.
- **A late reply to a gone asker is dropped:** the asker detaches, its reply arrives, no other client gets it.
- **The own-account `status` answer is scoped:** machine C asking about a message machine A sent gets nothing.
- **Older peers:** a new sender keeps the 15 s ask for a receiver whose answers lack `pushes`; a new receiver stops
  pushing for an hour after `UNKNOWN_ACTION`, and still answers that sender's asks, scoped.

## Platforms

The daemon on macOS, Linux and Windows. PR CI runs the CLI suites on Linux; the local gates the paths need run on this
Mac.

## Left to the planner

The task split; where the 1 s batch and the hourly measure live; the exact helper names.
