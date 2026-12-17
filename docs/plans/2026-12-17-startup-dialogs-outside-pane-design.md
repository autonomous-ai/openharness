# Outside a pane, a startup dialog rings Needs you (#5624)

## Intent

A person starts Claude Code or Codex in their own terminal (tmux, herdr, Zellij, kitty, WezTerm), not in a Harness
pane, and walks away. The agent stops at a startup dialog: trust this folder, sign in, choose an account, update, switch
model. No hook runs before that dialog is answered, so today the dial never rings and the person comes back to an agent
that did nothing. Inside a Harness pane the same dialog already rings Needs you (`devices.ts` dialog branch, #5479).
This brings that ring to the person's own terminal, part of Ken's "the dial rings when an agent waits".

Goals:
- An agent outside a pane that sits at a startup dialog rings Needs you with the dialog's fixed line ("Trust this
  folder?", "Sign in", ...), as inside a pane; the row leaves when the dialog does.
- The person's screen is read only where Harness already reaches the terminal, only for an agent that is not working,
  and in hard bounds of count, size and time.

Non-goals:
- Answering the dialog. Nothing is typed into the person's terminal; the row has no Reply.
- Dialogs of other engines, or of agents in apps (the Claude app, the Codex app, VS Code, other apps).
- Windows: the open scan learns no terminal there (`scanLearnsApps`), so nothing is read (Platforms).
- Zellij and kitty with remote control off: no way to the pane of an agent with no hook (What the code shows, 4).

Anti-goals (a failure even if it works):
- Any read of an agent that is working, or a new poll of its own.
- Screen text kept, logged, counted, sent or stored anywhere, or anything in `cli/src/core/`.
- A false ring that cannot clear itself.

## What the code shows (2026-12-17, main d6b45aa94b)

1. **The open scan never lists an agent at a startup dialog.** It lists sessions that have an owner record and a session
   row (`observed.ts` `scanOnce`): Claude Code's `~/.claude/sessions/<pid>.json` plus a transcript, Codex's open
   rollout. Checked live with Claude Code 2.1.351 in a throwaway home at its trust dialog: `sessions/` holds only a
   `.key` file, no `<pid>.json`, and no `projects/` folder. So such an agent has to be found in the processes the scan
   already reads: each look's `OpenSessions.owners()` builds a fresh `processView` (`lib/sessionSearch/external.ts:225`,
   `listProcesses`: pid, parent, command line, start), then drops it. Claude Code's native binary is named by its
   version and an npm install runs as `node`, so the engine is told by `engineProcessMatch` (`lib/processTable.ts`),
   not by a name.
2. **The engine screen readers are pure and already outside the core.** `screenFor(engine).inspect(capture).dialog`
   (`engines/screens.ts`) takes a raw capture string and returns a `PersonDialog`: Claude `trust` (also MCP servers
   found), `sign_in`, `account`; Codex `trust`, `update`, `model`, `sign_in`. `cable/dialogLines.ts` maps each kind to
   its row line.
3. **No host adapter reads a screen today**, but each host has a read verb: tmux `capture-pane`, herdr
   `pane.read {source:'visible'}`, Zellij `action dump-screen --pane-id`, kitty `kitten @ get-text`, WezTerm
   `cli get-text --pane-id`.
4. **Pid to pane with no hook:** tmux by tty (`list-panes -a`, as `createTmuxNested` does); WezTerm by `tty_name` in
   `cli list --format json`; kitty by the pids in each window's `foreground_processes` in `@ ls`, over a socket only a
   hook names today (`kitty.ts:5`). herdr already lists its own agents with no hook (`herdrSource.ts`, herdr's
   `blocked` → needs-you) with herdr's pane id. Zellij's `list-panes --json` names no pid or tty: a Zellij agent with
   no hook has no pane Harness can find without reading the process's environment.
5. **Rows:** `needs.pane(agentId, requestId, dialogLine(kind), 'dialog')` rings once per request id ('same' after) and
   `needs.paneClosed` clears it; `usage.needsDialog(kind)` counts by kind only. A row's place and engine come from the
   listed agents (`devices.ts` `rowEntries`); a tap on an agent no list holds goes to `tappedUnlisted`
   (`cableHost.ts:1461`). #5479's dialog rows send no question to any dial (`devices.ts:4389`).

## Approaches

- **A. A dialog look in the devices service, on the open scan's look (picked).** A new component
  `cable/hosts/dialogLook.ts`, run by `devices.ts` after each open-scan look (once at a dial's attach, then every 60 s
  while a dial is attached). It picks candidates from the processes the look already read, reads each one's screen through a
  new `readScreen` verb on the five host adapters, matches with the engine screen reader, rings or clears the row.
  No new timer, no new process, nothing in the core. Latency: up to 60 s from the dialog to the ring, fine for an agent
  someone walked away from.
- **B. A timer of its own (every few seconds) per candidate.** Rings faster, but is a new poll, costs reads for every
  idle unhooked agent and breaks "no new poll". Rejected.
- **C. Read the agent's environment for its host's pane variables** (`ZELLIJ_PANE_ID`, `KITTY_WINDOW_ID`, ...). Would
  reach Zellij and kitty with no socket, but reads another process's whole environment, which holds the person's keys
  and tokens. Rejected: the privacy cost is far larger than the gain.

## The design

### Who is read (candidates)

The devices keep the process list the open scan's last look read while a dial is attached, through a view of their
own they give the scan's `OpenSessions` (`devices.ts` `openScan`), and drop it as the last dial goes (outside the core;
no new `ps` listing; `OpenSessions` keeps none). After each open-scan look, a process from it is a candidate only when
all hold:
- `engineProcessMatch` says it is Claude Code or Codex, and it is not a Codex server (`app-server`, `mcp-server`, ...);
- it runs on a terminal (its tty, read with `readTtyName`) that tmux, kitty or WezTerm made (`readPtyMaker`), or herdr
  lists it as one of its agents with no session, and does not say it is working;
- it is not Harness's own (not under a Harness pane, not in Harness's data folder, as the scan already excludes, nor a
  Harness agent's process the core knows);
- no listed process is it, one of its parents, or one below it (Codex's daemon its first TUI started, a hook's shell:
  `dialogCandidates.ts` `listedHold`): **no hook yet**. The listed processes are each entry of the open scan and the
  hooks, its latest hook's caller, and the client it is seen through: a session Codex 0.167+'s daemon runs names the
  daemon alone, so its client TUI, or the multiplexer client one in tmux or herdr is seen through, or the TUIs its
  lookup found with no app, or those running on once one exited, are its (`ObservedSource.listedPids`).

While a listed Codex session's first served lookup runs, its client is not known yet: no outside Codex is walked, read
or made a record, as any may be that session's (`ObservedSource.codexClientUnknown`), a pause bound to the lookup,
which Claude Code does not share. A named limit: a lookup that failed, or found no TUI it could tell (one's folder or
terminal unread, more than 16 Codex TUIs, none in the session's folder), lists none, and is not waited on, as an idle
session sends no hook to ask again: its TUI may be read as an outside Codex then, at the back-off's pace, and ring only
at a startup dialog.

A listed agent, hooked or found by the scan, is never read: **zero reads** for a working or idle agent. One whose hook
told of a wait already rings Needs you (`showWaits`), so it is not read either (a question for the leader, below).

### What is read, and the bounds

- One read: the pane's visible screen only, no scrollback; at most 60 rows and 64 KB (the rest is cut before
  matching); one command under a 2 s timeout; ANSI kept as the screen readers expect.
- At most 16 tty reads and 8 screen reads a look, one after another; the look's reads end within 20 s or stop there.
- Back-off per process (pid + start time): read at its first look, then after 1, 2, 4, 8, 16 and 30 minutes, then
  every 30 minutes, while no dialog is seen. A dialog seen sets it to every look (60 s) until it goes. An unhooked
  idle agent costs about 8 reads its first hour and 2 an hour after; a listed one costs 0.
- Only while a dial is attached and the outside view is on (the open scan's own conditions).

### Mapping and reading, per host

| Host | Pane of the process | Read |
|---|---|---|
| tmux | its tty in `list-panes -a -F '#{pane_id}|#{pane_tty}'` on the person's server (`tmuxAt`) | `capture-pane -p -e -J -t <pane>` |
| WezTerm | its tty in `cli list --format json` (`tty_name`) | `cli get-text --pane-id <n> --escapes` |
| kitty | the window `pid:<the window's own process>` matches, on the listening path socket of the kitty that made the terminal or of a kitty parent of it (its own sockets alone: socket paths only; never `@ ls`, which holds every window's environment) | `@ get-text --match pid:<n> --ansi` |
| herdr | herdr's own pane id for an agent its list holds with no session | `pane.read {pane_id, source:'visible'}` |
| Zellij | none with no hook (above) | none |

Each read is a new `readScreen(pane, {rows, bytes, timeoutMs})` verb on the host's adapter, returning the text or
`null`. A pane not found or a socket not listening (kitty with remote control off, its default): no read, nothing
rung, one log line per host and cause a process.

### Ringing and clearing

- Matched with `screenFor(engine).inspect(text).dialog`; the text is dropped right after, in the same function.
- A dialog → `needs.pane(agentId, requestId, dialogLine(kind), 'dialog')`, `requestId` from the process and the kind:
  the same dialog seen again is 'same', no second ring. Counted with the existing `usage.needsDialog(kind)` when it
  rings a dial that takes `needs`. As #5479: no Reply, and no question for a dial without `needs`.
- The agent id: herdr's own for a herdr agent (it is listed, so a tap opens it as today); for any other process, one
  made from its engine, pid and start time, so a reused pid is another agent. That process is **not listed** on the
  dial until its first hook (as today): it is a row only. Its place line is the host's name ("In tmux"), and a tap on
  it reaches `tappedUnlisted`, which focuses its pane through the host's adapter.
- Cleared (`needs.paneClosed`) when two reads in a row see no dialog, when the process exits, or when the scan or a
  hook lists it (its own wait or card takes over).

### Design (docs/feature-design-rules.md)

1. **Growth.** Nothing stored on disk. In memory: one record a candidate process (pid, start, engine, host, pane id,
   back-off step, dialog kind, misses), at most 64 held; at 64 no new one is kept until one goes, logged
   `[dialogs] full` once (the oldest dropped first would churn the 64, each read again at every look). A process never
   read (no terminal a host made, or a pane Harness made) is kept apart by `<pid>:<start>` alone, at most 256, the
   oldest forgotten first, while it runs and through a dial's going, so it takes no place among the 64 and is not
   walked again. The scan's process list is kept while a dial is attached alone. A record leaves when its process
   leaves the process table, when its first hook lists it, or when a dial detaches (all dropped). Lifecycle: created at
   a look that finds it; updated at each read; dialog shown → row; dialog gone (2 misses) → row closed, record kept on
   back-off; process exits → record and row dropped; hooked → dropped; dial detaches or devices restart → all dropped,
   rebuilt at the next look; pid reused → a new record (start differs).
2. **Concurrency.** One writer: the devices process's look, one at a time (it rides `scanOpen`'s own single flight). The
   rows' writer is `needs` as today; the inside-pane path and this one never share an agent id (a pane agent is
   Harness's own and never a candidate).
3. **Read cost.** Per look: no new `ps` listing (the scan's own list), at most 16 `ps -o tty=` of one pid, at most
   one host listing per host in use (tmux `list-panes`, WezTerm `cli list`; kitty runs no `@ ls`: it reads the
   listening sockets of the kittys asked, `lsof` of each on macOS and one `ss` a call on Linux, each under the 2 s
   screen bound, at most 4 kittys a call (`KITTYS_ASKED_MAX`), a socket refused skipped until a new socket appears at
   its path), at most 8 screen reads of ≤64 KB each. Sent to the dial: the row's fixed line
   only. A test asserts the bytes cut and the read count for idle (back-off), working (0) and dialog (each look).
4. **Scale.** At 10x (80 outside agents), still at most 8 reads a look; the back-off keeps idle ones near 2 an hour.
   Warning metric: the look's duration and reads per look, measured in the e2e and kept under 20 s and 8.
5. **Compatibility.** No new field on the wire: rows use the existing `dialog` kind and lines, which every dial already
   takes (#5479); a dial without `needs` gets nothing, as for a pane's dialog. Readers of the new unlisted agent id:
   `needs` (place, engine), `tappedUnlisted`, `usage.needsDialog`: listed in the plan from a search.
6. **Migration and rollback.** None: no data. A rolled-back release reads no screens and rings no outside dialogs.
7. **Audience.** The screen text never leaves the function that reads it: not in logs, rows, counts, errors or tests'
   snapshots of real screens (fixtures are captured from throwaway homes). The row carries only the fixed line. It goes
   to this computer's dials alone, as today's outside waits do. Text shaped by someone else (what the agent's folder
   prints on screen) is matched only against the engine readers' fixed patterns, after the size cut, in the devices
   process, never in the core.
8. **Identity.** Reads run as the person's own OS user against their own terminal's socket or CLI, as typing and focus
   already do. No engine login or account is touched.
9. **Failure.** A host that does not answer: that read is `null` under its timeout, one log line `[dialogs] <host> ·
   <cause>` a process (host and cause only), no ring; the next look tries again. A misread (a screen that looks like a
   dialog): a row with a fixed line that taps to the pane; nothing is typed, and it clears after two reads with no
   dialog. A missed dialog: no ring, as today. A look over its 20 s: the rest wait for the next look.
10. **Platforms.** macOS and Linux: tmux, WezTerm, kitty (remote control on) and herdr as in the table; Zellij none.
    Windows: no reads (no process table with ttys; the open scan learns no terminal there), said in the PR.

### Turning it off

No new switch (a product rule): the reads run only while a dial is attached, and `HARNESS_DEVICE_OBSERVED=off` turns
off the whole outside view, these reads with it.

## Evidence wanted

- Red then green per host: `readScreen` against recorded CLI output (tmux, herdr, WezTerm, kitty), and the look
  ringing on captured dialog screens from throwaway homes (the existing `__fixtures__` and `takeoverScreens.ts`).
- The bounds: reads per hour for an unhooked idle agent (≈8 the first hour, 2 after), 0 for a listed one, the cut at
  60 rows / 64 KB, 8 a look.
- An e2e on an isolated tmux: Claude Code (and Codex where its dialog shows) in a throwaway home at its trust dialog
  rings Needs you on a fake dial; answering it in the pane clears the row.

## Open for the leader

1. **An agent whose hook told of a wait** is not read (above): it already rings Needs you, and reading it would give it
   a second row. The issue says to read it too. My pick: not read.
2. **Zellij** can be reached for an agent with no hook only by reading the process's environment, which holds the
   person's keys (approach C). My pick: Zellij is left out and the PR says so.

## Left to the builder

The agent-id and request-id shapes, where the per-process records live in `devices.ts` or the new component, the
exact log causes, and how the row's place reaches `needs`.
