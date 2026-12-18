# Chat for a shared agent on the phone (#5676)

## Intent

On the phone, an agent in a tab shared with you opens only as a terminal (#5592, Decision 12). Ken wants Chat for a
shared agent too, as for one's own: the same toggle and the same Chat. The owner's grants decide what it does:
- a guest with view reads the chat;
- a guest with control also sends in it, as on the terminal.

Nothing goes beyond what the terminal already allows a guest. It runs over #5627's guest path, sealed end to end, with
nothing new on the backend.

## Goals

- The phone's Chat toggle and Chat view work for a shared agent as for one's own.
- **Read:** a guest reads that agent's chat, but only the turns since their current grant began.
- **Live:** the chat follows the agent live while the window is open, pushed and never polled. It moves per turn: at
  a turn's start, at a question, and at a turn's end, not at each tool step and not word by word (leader, 2026-12-18).
- **Send:** a guest whose grant can control sends a message, after taking control as the terminal requires. A view-only
  guest is refused on the owner's daemon, and the phone shows no composer.
- **Revoke:** when the share or grant goes, the open Chat closes at once, and the phone drops that chat from memory.
- iOS and Android.

## Non-goals

- The Desktop's shared pane stays terminal-only.
- No voice, attachments or slash commands for a guest, as #5592 left them out for the guest terminal.
- Nothing new on the owner's screen (leader, 2026-12-18).
- No backend change.
- Comments and the live viewer stay as #5592 left them.

## Anti-goals

- A guest reads any turn from before their current grant began, or any other agent's turns.
- A view-only guest's message reaches the agent by any route.
- A transcript, or any part of one, is stored on the guest's phone, the guest's computer or the backend, or is left
  cached after a revoke.
- A log line or measure holds content, names, emails or ids.

## What exists (main 84799a64ef)

- **The guest path (#5627):** phone → the guest's computer (`cli/src/sharing/remoteWindows.ts`, its gateway) → Share
  relay (`relay.ts`) → backend observer-ws → the owner's daemon (`sharing/owner.ts`). One isolated, sealed connection
  per window. Only `terminal_*` and `observer_*` frames pass.
- **Grants are checked three times:**
  - in the guest relay's `READ_FRAMES` / `WRITE_FRAMES`;
  - in the backend's `observer_input` while writable;
  - on the owner's daemon on every frame (`owner.ts` `receive`, `writes()` / `grants.ts` `writable`).

  A shared tab's derived grant is always view. Control comes only from a person's "Can control" invitation.
- **Write guests** drive the owner's pane over Share's one tool connection to the owner's daemon (`toolLink.ts`,
  `guestStreams.ts`), as one more of the owner's apps. So the core's lease, `heldBy` and `takenBy` apply unchanged.
- **Revoke:**
  - `observer_closed 'Access removed'` → `shared_window_closed` → the phone ends the window and does not reopen it.
  - A 1 s tick catches expiry.
  - A switch to view sends `WRITE_REMOVED`.
- **The phone's own Chat:**
  - It reads `session_get` (80 events a page, at most 1,500 rows kept) and follows the live `turn_started`,
    `user_message`, `text_delta`, `tool_start`, `tool_end` and `turn_ended` events.
  - It sends `message`, all over the phone's own connection to the agent's computer.
  - It keeps transcripts in memory only.
  - It is hidden for shared agents (`terminal_page.dart` `_shared`).
- **No share start time:** a grant's `createdAt` survives re-invites and a re-add after a revoke, so it cannot mark the
  current grant's start.
- **History events carry no time:** a `session_get` page has one `timestamp` (the transcript file's last change), and
  its events (`engines/kit/events.ts` `SessionEvent`) have none. Pages go back by the core's opaque `before` cursor.
- **A tool connection never gets chat content:** a tool's watch (`core/toolWatches.ts`, `agents_watch`) is told names and
  states only. Share is an experiment, and an experiment never touches the core (AGENTS.md), so Share cannot follow
  `text_delta` and the rest.

## Approaches

- **A. Three new observer requests on #5627's path (chosen).** The owner's daemon serves a bounded read of the one
  shared agent's chat, pushes its live chat events, and takes a message under the grant. The phone routes Chat through
  its `SharedWindow`. This reuses the sealed path and its three grant checks, and adds no backend change.
- **B. The guest's computer reads the owner's transcript over the share and serves it to the phone.** Rejected: the
  guest's computer would hold the owner's transcript, a copy the anti-goals forbid, and the owner's daemon would no
  longer be the one place that filters it.
- **C. A Chat built from the terminal's screen on the phone.** Rejected: it is not the phone's Chat, it misses what
  scrolled away, and it reads tool output as text.

## Design

### The grant's start: a mark on the transcript (leader, 2026-12-18)

History events carry no time, so the grant marks where the agent's transcript stood when the grant began.
- **The mark.** A grant gains `mark`: `{ sessionId, cursor }`.
  - `sessionId` is the agent's session at that moment.
  - `cursor` is the newest history cursor the core gives for it (the core's own opaque `before`).
  - Share takes it by one `session_get` read of the agent over its tool connection.
- **When the mark is set:** when a guest gets access afresh. That means a first invite, a re-add after a revoke, an
  invite after the old grant expired, and a derived grant taken over after a revoke.
- **When it is kept:** when a live grant is re-invited, renewed, or switched between view and control.
- **What a read returns:** only events after the mark.
  - **In the mark's session:** Share reads pages back from the newest and stops at the mark's cursor, exclusive.
  - **An empty session** (the agent was shared before its first prompt): the mark is the session's start, so the guest
    reads every turn of that session. The same holds when the agent had no session when the grant began.
  - **Only the agent's current session is shown.** The mark's session, once the agent has moved on, is not.
  - **In a later session** (the agent's current session is not the mark's): it is live-only, for every engine: the
    guest gets no history from it, only what comes live after the window opens. Even a session that began empty (a
    `/clear`, a Codex agent's first thread) is live-only, as the agent's row cannot tell it from a resume whose start
    was lost, which holds older turns (leader, 2026-12-18).
  - **No cursor:** when the agent's engine gives none, the guest gets no Chat history and no live: Share tells what is
    new by the cursor alone. Claude Code and Codex give cursors (leader, 2026-12-18).
- **Grants saved before this release** have no `mark`. The release takes one at its first load of the file, and saves
  it. Such a guest reads only what came after the update.
- **Enforced on the owner's daemon:** it re-reads the grant on every request, as it does today. The guest never sends a
  mark or a cursor older than its own pages, and the owner's daemon ignores any it sends.

### The three requests

All three ride the window's existing sealed path, and each hop's allowlist gains exactly these types.

1. **`observer_chat_read {agentId, before?}` → `observer_chat_page {events, before?, more}`**
   - **Owner's daemon:**
     - The grant must be active and must name this `agentId`; otherwise `NOT_ALLOWED`.
     - Share reads the agent's history over its tool connection, as any client reads it (`session_get`, which the core
       already serves). It keeps only events after the grant's mark.
     - It sends back at most 40 turns and 256 KiB of events a page, newest first, with the phone's `before` cursor.
     - A page goes out as one frame, up to 256 KiB. The backend's 64 KiB bound is on what a guest sends, not on what
       the owner sends (leader, 2026-12-18).
   - **A page with nothing after the mark** is empty, with `more: false`.
   - The same read serves view and control guests.
2. **Live: `observer_chat_events {agentId, events}`, a read on each change (leader, 2026-12-18)**
   - **What Share watches:** while at least one observer of that agent is open, Share watches the agent with the tool
     watch the core already gives every tool (`agents_watch`: `agent_activity`, `turn_ended`, `commander_question`,
     names and states only). There is no core change.
   - **What it does on a change:** it reads the newest history page and pushes the events new since its last push to
     every open observer whose grant is active, still after the mark.
   - **Pacing:** at most one read a second per agent. Changes inside that second are coalesced into the next read.
   - **What the guest sees:** Chat moves per turn: at a turn's start, at a question, and at a turn's end. The tool watch
     tells states only, never a tool's start or end, so Chat does not move at each tool step, nor word by word
     (leader, 2026-12-18).
   - **What it holds:** the last event it pushed, in memory only. It drops the watch when the last observer closes.
   - **Window budget:** a window gains a chat budget of its own on the guest's computer (`remoteWindows.ts` `PER_MINUTE`),
     sized for one push a second. The window's other budgets are untouched.
3. **`observer_chat_send {agentId, content}` → `observer_chat_send_result {ok | error}`**
   - **Accepted only when** the owner's daemon finds `writes()` true for the grant (control, not a link, a tool link up,
     not withdrawn) and the guest holds control of the pane, as the terminal requires.
   - It then reaches the agent over Share's tool connection, as the owner's other apps send a message, under the core's
     own checks.
   - **Otherwise** `VIEW_ONLY`, or `NOT_HELD` when the guest has not taken control.
   - `content` is capped at 32 KiB, checked on the guest's computer and again on the owner's daemon: both answer
     `TOO_LARGE`. The guest's computer never sends a frame the backend would close the window for.
   - **Defence in depth:** the guest relay allows the send only while its window is writable, as it does for input. The
     backend's observer-ws check carries the new frame as it carries `observer_input`.

### The phone

- **Chat for a shared agent:**
  - The `_shared` gates on the Chat toggle and on `_showsChat` go (this lifts #5592 Decision 12 on the phone only).
  - Chat's reader and live events for a shared agent come from its `SharedWindow`, not from `_conn(machineId)`.
  - Chat opens the window the terminal would open. One window carries both.
- **What a guest's Chat holds (leader, 2026-12-18):** the transcript, plus the composer for a guest with control.
  - A question the agent asks shows read-only, with "answer in the terminal", as #5592 allows a guest.
  - Off for a guest, as #5592 left them: Stop, the model chip, the agent's settings, Sign in, answer buttons and bands,
    voice, attachments and slash commands.
- **Composer:** shown only while the window is writable. Sending takes control first, as the terminal does. A refusal
  shows the terminal's own words for it.
- **On `shared_window_closed`, on a share that disappears, and on a switch to view:**
  - Close and revoke: the agent's `ChatConversation` and its pages are dropped from memory at once, and the Chat shows
    the window's ended state ("Access removed" / "Sharing ended").
  - Switch to view: Chat stays, and the composer goes.
  - Nothing is written to disk, as for one's own Chat today.
- **Style:** the phone's own Chat style, as for any agent (Ken: follow the platform). Shared rows look like one's own,
  with no extra label.

### On and for the person's other computers (AGENTS.md 14)

- **Through any of the guest's own computers, wherever the agent lives.** The guest's phone opens a shared agent
  through whichever of the guest's own computers is on, whichever of the owner's computers the agent lives on: the
  window names the owner's computer, and the carrying computer's Share relay reaches it.
- **Preferring one that can pass Chat.** A carrying computer from before shared chat opens the window and says nothing
  of Chat. While another of the guest's computers is left to try, the phone lets that one go before it carries
  anything and tries the next. One that says whether it passes Chat, yes or no, speaks for the owner's computer and is
  kept at once, so when every computer is current nothing more is opened. With every computer older, the last to open
  carries the window, terminal only; one let go is dialled again, once a round, when none of the rest opens it.
- **The Desktop** has no Chat for any agent, so a shared agent stays a terminal there, as one's own does.
- **What cannot work, and why:**
  - None of the guest's computers on: nothing can carry the window to the owner. Chat and the terminal read `One of
    your computers must be on`.
  - The owner's computer off: nothing answers behind the relay. They read `Waiting for the owner to reconnect.`
  - An older Harness on the owner's computer: it does not serve Chat. Chat reads `Update Harness on the owner's
    computer`, and the terminal works.
  - An older Harness on all of the guest's computers that are on: none passes Chat. Chat reads `Update Harness on
    <computer>`, naming the guest's computer that carries the window by its name in the machine list (`your computer`
    with none), and the terminal works through it.

### Measures and logs

- **Counts, by kind alone, on the owner's daemon:** `share_chat_read`, `share_chat_send`, `share_chat_refused`.
- **Log lines:** one `[share] chat <kind>` line for each refusal. Never content, names, emails or ids.
- **Owner's screen:** nothing new. A sent message shows in the transcript as a user turn, as terminal typing does, and
  the control hold is already in the share's history.

## Design (docs/feature-design-rules.md)

Reviewed revision: this file, 2026-12-18. Reviewer: the leader. Each line: answered / N/A because …

1. **Growth.** The only stored field is the grant's `mark` (a session id and one cursor, bounded at 512 bytes). It lives
   and dies with its grant record in `harness-shares.json` (removed with the grant, as today). Pages and live events
   are held in memory only:
   - on the owner's daemon, for one request, or the last pushed event while a watch is open;
   - on the guest's computer, only while forwarding;
   - on the phone, while the Chat is open, bounded by the phone's 1,500 rows.

   | Record | Where | Deleted by |
   |---|---|---|
   | grant `mark` | owner's `harness-shares.json` | the grant's own removal |
   | a page in flight | owner's Share process, then the guest's computer | the request's end |
   | an agent's watch and last pushed event | owner's Share process | the last observer of that agent closing, or a revoke |
   | the chat in view | the guest's phone, in memory | Chat closing, the window ending, revoke, share gone |

2. **Concurrency.**
   - A read takes no lock: it reads the grant and its mark once per request.
   - Setting a mark: it is written in the same save as the grant's invite. Before the agent's history read answers, the
     grant holds no mark and serves no history, never an older one.
   - A send goes through the core's own `message` path, which keeps its ordering.
   - A revoke racing a read: the grant is re-read before the page is sent, so a page started before the revoke is
     dropped, not sent. The window then closes.
3. **Read cost.**
   - **A page:** at most 40 turns and 256 KiB sent. The owner's Share process loads one `session_get` page (core bound
     500 events / 4 MiB on SQLite) and drops what is not after the mark, with a test at 256 KiB.
   - **Live:** at most one history read a second per watched agent, at a turn's start, a question or a turn's end, of
     the newest turns only, sending only the events new since the last push.
   - **Removals reach readers:** a revoke closes the window and the phone drops the chat.
4. **Scale.**
   - At 10x guests: the owner follows each shared agent once, whatever the number of observers. Reads are per request,
     bounded by the window's 16-per-computer cap.
   - **First warning:** the window's chat budget refusals and `share_chat_refused`.
5. **Compatibility.**
   - **An older owner's daemon** does not know the new requests, and would close the whole window on an unknown frame
     inside `observer_input`. So the owner adds `chat: true` to its welcome, as `input: true` does today. When it is
     missing, the guest's relay answers both chat requests `UNSUPPORTED` itself and sends nothing, and the phone shows
     "Update Harness on the owner's computer", keeping the terminal (leader, 2026-12-18).
   - **An older guest's computer** does not pass the new frames. The phone goes through another of the guest's
     computers that does, and with none, names the older one (see "On and for the person's other computers").
   - **An older phone** never asks.
   - **Readers of the new field `mark`:** only `grants.ts` and the owner's read path. A search of `harness-shares.json`
     readers is part of the plan.
6. **Migration and rollback.**
   - On first load, the release takes and writes a `mark` for each live grant without one.
   - A previous release reads the file with zod's default handling of an unknown field. The plan checks that it keeps
     the file readable, and so the grants.
   - No backend data changes.
7. **Audience.**
   - **One predicate on every read and push:** the owner's daemon serves an event only if the grant is active, names
     this `agentId`, and the event is after the grant's mark.
   - **Copies of the transcript:**
     - the owner's Share process memory (guarded by that predicate);
     - the guest's computer memory while forwarding (sealed to the phone);
     - the phone's memory (dropped on close or revoke).
   - The backend sees only sealed frames.
8. **Identity.**
   - **Reads** run as the owner's Share process, under the guest's grant, checked per request.
   - **A send** runs over Share's tool connection, as a write guest's terminal input does today, and only for a guest
     whose grant can control and who holds control. It never runs as the owner's login on the guest's side.
   - **No grant, or no tool link:** refused.
9. **Failure.**
   | Failure | What the guest sees |
   |---|---|
   | The owner is away or his daemon is down | The window's existing offline state |
   | A refused send | The terminal's words for it, with the message kept in the composer |
   | A read that fails | Chat's own retry |
   | Revoke | "Access removed", and the window does not reopen |

   The owner's logs carry the kind of each refusal.
10. **Platforms.**
    - The phone runs on iOS and Android, with the same Dart code.
    - The CLI side runs on the owner's and the guest's computers on macOS, Linux and Windows.
    - Nothing in it differs by platform.

## Evidence

- **Owner's daemon:** unit tests, each red then green:
  - a view-only guest's `observer_chat_send` is refused;
  - a read or a push never returns an event at or before the grant's mark, in its session or a later one;
  - a read for another agent is refused;
  - a revoke mid-read sends nothing;
  - the mark is set and kept as Design says, an empty session's mark is its start, and an engine with no cursor gives
    no history and no live;
  - every later session is live-only, a `/clear` and a Codex first thread included;
- **Guest's computer:** the relay and window allowlists pass the new frames, and the chat budget holds.
- **Phone:** a Flutter click-through test for both grants. It opens a shared agent, switches to Chat, reads it, sends
  with control, and is refused with view only. Revoke closes the Chat and drops it from memory.
- **End to end:** `cli/e2e/sharedWindowPhone.e2e.ts` gains Chat steps: read after the grant's mark, live steps, send with control, refusal
  with view, revoke. It runs on the Mac Studio, since the e2e harness writes a `codex` stand-in.
- **Platforms:** a run on an iOS simulator and an Android emulator.

## Platforms

The phone (iOS, Android) and the CLI on the owner's and the guest's computers (macOS, Linux, Windows). The Desktop
does not change.

## Left to the builder

- The exact frame names, as long as each hop's allowlist names them.
- The size of the window's chat budget, from the pacing above.
- The exact page read Share takes for the mark, and how it walks pages back to the mark across sessions.
