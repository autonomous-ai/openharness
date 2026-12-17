# Outside a pane, a startup dialog rings Needs you: implementation plan (#5624)

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3 says: one implementer per task, test
> first (a red commit, then the code commit), in the task order and dependencies below. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** A Claude Code or Codex that a person started in their own tmux, WezTerm, kitty or herdr, and that sits at a
startup dialog with no hook yet, rings Needs you with the dialog's fixed line; the row leaves when the dialog does.

**Architecture:** A component of the devices service, `cable/hosts/dialogLook.ts`, runs after each open-scan look
(at a dial's attach, then every 60 s while one is attached). It takes the process list the scan's last look already
read, keeps the Claude Code and Codex processes that no listed agent holds, finds each one's pane
through the host that made its terminal, reads that pane's visible screen through a new `readScreen` verb on the host
adapter, and matches it with the engine's own screen reader. A dialog makes a `dialog` row in `cable/needs.ts`; the
look is also a `HostSource` that keeps that process unlisted, so a tap on the row opens its pane through the #5545
`kept` route. Nothing goes in `cli/src/core/` or in a file `cli/src/architecture.coreFiles.txt` lists.

**Tech Stack:** TypeScript (cli, devices service), vitest, the e2e harness (real daemon, private tmux, fake engines,
fake dials), recorded host output (Podman containers on the Mac Studio, as `recordedKitty.ts` and its siblings were
made).

**Spec:** `docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md`, with the leader's answers to its two
questions (1: an agent whose hook told of a wait is not read; 2: Zellij is left out and the PR says so) and the PO's
three decisions of 2026-12-17 (every `PersonDialog` kind rings, kitty with remote control off is a named limit, the
0-read test of a listed agent comes first).

## Global Constraints

- **Nothing in the core.** No edit under `cli/src/core/` nor to any file `cli/src/architecture.coreFiles.txt` lists
  (`lib/processTable.ts` among them: imported, never edited). The look runs in the devices service's process only.
- **Who is read:** a Claude Code or Codex process (`engineProcessMatch`, `lib/processTable.ts`; never a name alone),
  not a Codex server (`servesOthers` with Codex's `owners.open.servers`), with a start (`generation`), that no listed
  agent holds, on a terminal tmux, WezTerm or kitty made (`readMadeBy`), or a herdr agent herdr lists with no session
  that no other source folds and herdr does not say is `working` (one herdr says works keeps its record and is not
  read). A listed process holds itself, its parents and every process below it (`dialogCandidates.ts` `listedHold`):
  the listed processes are each entry of the observed source (hooked or found by the scan, working or idle, a hook's
  wait included), its latest hook's caller and the client it is seen through (a session Codex's daemon runs: its
  client TUI, or the multiplexer client one in tmux or herdr is seen through, or the TUIs its lookup found with no app
  or running on once one exited, `ObservedSource.listedPids`), and each Harness agent's process the core knows
  (`core.agents.live()`). While a listed Codex session's first served lookup runs (`ObservedSource.codexClientUnknown`),
  no outside Codex is walked, read or made a record, as any may be that session's; a lookup that failed or found none
  is not waited on. **A listed agent costs 0 reads.** Zellij: never.
  Windows: never (`scanLearnsApps`).
- **No new `ps` listing:** the candidates come from the list the open scan's last look read while a dial is attached,
  which the devices keep through a view of their own they give the scan's `OpenSessions` (`devices.ts` `openScan`), and
  drop as the last dial goes; `OpenSessions` keeps none. No list that look, no candidate. Each tty read is one
  `ps -o tty=` of one pid.
- **Bounds:** the visible screen only; the last 60 rows that show (trailing blank rows dropped) and at most 64 KB
  (65,536 bytes), cut before matching; one command under 2,000 ms a read; at most 16 tty reads and 8 screen reads a
  look, one after another; a look's reads stop once 20,000 ms have passed since it began.
- **Back-off a process** (pid + start): read at its first look, then 1, 2, 4, 8, 16 and 30 minutes after each read with
  no dialog, then every 30 minutes. A dialog showing: every look. Two reads in a row with no dialog close its row and
  start the back-off again at 1 minute. A failed read counts as a read with no dialog.
- **Only while a dial is attached** and `HARNESS_DEVICE_OBSERVED` is on (the observed source exists). No new timer: the
  look rides `OPEN_SCAN_MS` (60 s) and the attach's scan.
- **Rows:** `needs.pane(agentId, requestId, dialogLine(kind), 'dialog')`, closed by `needs.paneClosed`; no Reply, no
  question frame for any dial (as #5479). `usage.needsDialog(kind)` only when it rang a dial that says `needs`.
- **Privacy:** the screen text never leaves the function that read it: not in a log line, an error, a record, a row, a
  count or a test snapshot of a real screen. Fixtures are recorded from throwaway homes and disposable containers.
  Log lines: `[dialogs] <host> · <cause>` (fixed causes: `no pane`, `not read`, `no socket`, `harness`, `no line`)
  once a process and cause; `[dialogs] <kind> · <rang|quiet|same>` at a ring;
  `[dialogs] closed · <read|exit|listed|dial|working>`; `[dialogs] full` once as the records reach 64, again only after
  they went below; `[dialogs] look · <n> found · <n> read · <ms> ms` once a look that read anything. Never a pid, a
  path, a tty, a pane id, an agent id or a line of the screen.
- **In memory only:** at most 64 records; at 64 no new one is kept until one goes (a record held keeps its back-off,
  so the 64 are never churned and read again at each look). The processes never read (no terminal a host made, or a
  pane Harness made) are kept apart by `<pid>:<start>`, at most 256, the oldest forgotten first, each while it runs and
  through a dial's going, so none is walked again. Every record is dropped when the last dial goes or the devices
  stop.
- **kitty with remote control off** (its default) has no socket: nothing is read there, one log line a process. It is
  a named limit the PR states, beside Zellij (left out) and Windows (no reads).
- **Tests:** a red test first per task, at the layer the behavior lives in. Fake clocks, no fixed sleeps. Throwaway
  homes, fake engines and fake dials only; no real account. Every local run on the Mac Studio with
  `HARNESS_TEST_WORKERS=4`. `cli/src/services/devices.ts` is under `test:core`'s 100% per-file coverage.
- **GitHub text:** the other apps' host is never named. Commits carry the trailers of the implementer's brief.

## Decisions this plan makes where the spec left them open

1. **Back-off numbers.** The schedule gives reads at minutes 0, 1, 3, 7, 15 and 31 (6 in the first hour), then 61, 91,
   … (2 an hour). The spec's "about 8 the first hour" was an estimate; the tests pin 6 and 2.
2. **Agent id:** `observedAgentId(engine, 'process:<pid>:<generation>')` (a UUID of the observed form; no session id
   has that shape). **Request id:** `<agentId>:<kind>:<n>`, `n` counting the dialogs this record has shown, so a dialog
   that comes back after its row closed rings as a new one. herdr's agents keep herdr's own agent id.
3. **The tap** goes through the `kept` route #5545 built (`HostRegistry.kept` → the source's `focus`), not
   `tappedUnlisted` (open question 1): the look is a `HostSource` whose `list()` is empty and whose `kept(agentId)`
   answers for a process whose dialog row is open. Its `focus` runs the host adapter's `focus`. The row's engine then
   comes from `cableHost.describe` and its place from the devices' `place` (below), with no change to `needs.ts`.
4. **kitty without `@ ls`** (open question 2): the window is matched by `pid:<the window's own process>` (the process
   just below the terminal's maker in the agent's parent chain; `RECORDED_KITTY.focusWindowPid` shows `pid:` matches
   kitty's child alone), on the listening path socket of the kitty process that made the terminal (or of its kitty
   parent, when a helper made it), found from that process's sockets alone. `ls` returns each window's environment
   (`kitty.ts` header, #4227; `cli/AGENTS.md` rule 4).
5. **Where the look runs:** after `source.scanOpen()` in the devices' `scanOpen`, started and not awaited, so the dial's
   greeting (which waits for the attach's scan) never waits up to 20 s of reads. One look at a time (its own single
   flight).
6. **A dialog found at the attach's look** comes quiet, a row with no ring, as a pane's dialog does within
   `PANE_SETTLE_MS` of a dial's coming (`needs.pane`): it was there before the dial. The timing, accepted: quiet is
   judged when the ring is asked, so a dialog read within 5 s of the first dial's coming is quiet, and one read later
   rings, though it was there before the dial too: in the attach's look behind slow reads (up to 2 s each, 8 a look),
   or at a later look when the attach's look left it for its bounds (16 ttys, 8 screens, 20 s). `needs.pane` is not
   changed for it; `devices.spec.ts` pins both sides ("a dialog there before the dial came").
7. **Clearing on a hook:** besides each look, the observed and herdr sources' change (`onChange`, push) rechecks the
   records, so a hook that lists the process closes its row at once.
8. **Harness's own:** a tmux pane Harness made (its tag, or a `harness-` session) is `harness`: never read. Harness's
   headless engine runs (the voice router, summaries) are on no terminal, so they are no candidate; no folder is read.

## Readers of an outside dialog's agent id (search of 2026-12-17)

`needs.rows()` → the devices' `place` (changed in Task 10 to ask the look's `kept`) and `engineOf` (→
`cableHost.describe` → `registry.kept`); `CableHost.openAgent` (→ `registry.kept` → the look's `focus`);
`CableHost.describe` (the row's name); the devices' `tapped` wiring (`failureOpened`, `stoppedGone`, `rings.acted`,
`usage.used`: no effect for this id; `rowTapped`: guarded in Task 10); `needs.ignore` (by row id); `cable.syncNeeds`
(the rows, as #5545's rows of an agent no list holds). `usage.needsDialog` takes the kind alone. `tappedUnlisted` is
never reached for it.

## Review Focus

1. **One terminal, two engine processes:** Codex from npm (`node codex.js` and its native child) or an engine started
   inside another's turn on the same terminal: one candidate, and none when any of them is listed (Task 8 tests).
2. **macOS cuts `comm` to 16 bytes** in the scan's rows (`executable`), with the whole path in `commandPath`: the
   terminal's maker is named by `commandOf(row)`, or kitty and WezTerm are never found on a Mac (Task 9 test).
3. **The last dial goes while a look reads:** nothing the look reads after that rings or is kept (Task 9 test).
4. **A tap on an outside dialog row** must not count `answered_on_dial` for a wait never opened (`rowTapped` reads
   `questionsOpen`, which this path never sets): guarded and tested in Task 10.
5. **Another account's agent on a shared Mac** (the Mac Studio): its tty is read once, no pane of this account's tmux
   or WezTerm holds it (`no pane`), and another account's kitty socket is refused (`ours`): never read (Tasks 4, 9).

---

## Tasks and their order

| Task | What | Effort | Depends on | Runs beside |
|---|---|---|---|---|
| 1 | The screen's bounds and the dialog host's shape | medium | — | 6, 7, 8 |
| 2 | tmux: a pane by its tty, and its screen | high | 1 | 3–9 |
| 3 | WezTerm: a pane by its tty, and its screen | high | 1 | 2, 4–9 |
| 4 | kitty: a window by its process, its socket, and its screen | xhigh | 1 | 2, 3, 5–9 |
| 5 | herdr: a pane's screen | high | 1 | 2–4, 6–9 |
| 6 | The scan's process list, kept for the look | medium | — | 1–5, 7–9 |
| 7 | The observed source's listed processes | medium | — | 1–6, 8, 9 |
| 8 | Who is a candidate | high | — | 1–7 |
| 9 | The dialog look | xhigh | 1, 8 | 2–7 |
| 10 | The devices run the look | xhigh | 2, 3, 4, 5, 6, 7, 9 | — |
| 11 | End to end on a private tmux | high | 10 | — |

Longest chain: 1 → 9 → 10 → 11 (also 8 → 9 → 10 → 11, and 1 → 2|3|4|5 → 10 → 11): four tasks. No two tasks that run
beside each other share a file.

---

### Task 1: The screen's bounds and the dialog host's shape

**Files:**
- Create: `cli/src/cable/hosts/screenRead.ts`
- Modify: `cli/src/cable/hosts/adapter.ts` (`HostAdapter`)
- Test: `cli/src/cable/hosts/screenRead.spec.ts`

**Interfaces:**
- Produces (`screenRead.ts`):
  - `interface ScreenBounds { rows: number; bytes: number; timeoutMs: number }`
  - `const SCREEN_BOUNDS: ScreenBounds = { rows: 60, bytes: 65_536, timeoutMs: 2_000 }`
  - `cutScreen(text: string, bounds: ScreenBounds): string` — rows split at `\n`; trailing rows that are blank once
    ANSI is stripped are dropped; the last `rows` kept; then whole leading rows dropped until the UTF-8 length is at
    most `bytes`; a single row longer than `bytes` keeps its last `bytes` on a code-point boundary. ANSI kept.
  - `interface DialogFound { pid: number; tty: string; window: number; makers: readonly number[] }` — the process,
    its tty as `ps` names it (`ttys004`, `pts/2`), the process just below the terminal's maker in its parent chain,
    and the maker with up to three of its parents.
  - `type DialogMiss = 'no pane' | 'not read' | 'no socket' | 'harness'`
  - `interface DialogHost { panes(found: readonly DialogFound[]): Promise<ReadonlyMap<number, Pane | DialogMiss>>;
    read(pane: Pane): Promise<string | null>; focus(pane: Pane): Promise<boolean | 'refused'> }` — `panes` makes at
    most one host listing for all of [found], keyed by `found.pid`.
- Produces (`adapter.ts`): `HostAdapter.readScreen?(pane: Pane, bounds: ScreenBounds): Promise<string | null>` — the
  pane's visible screen, cut by `cutScreen`, or null when it was not read (no host, a failed run, past
  `bounds.timeoutMs`). Its doc comment says the text never leaves the caller.

- [ ] **Step 1: Write the failing tests** in `screenRead.spec.ts`:
  - `keeps the last 60 rows that show, trailing blank rows dropped` — 100 rows `r1`…`r100`, then five rows of only
    `\x1b[0m` and spaces → `r41`…`r100`.
  - `keeps at most 64 KB, in whole rows from the end` — 50 rows of 2,000 bytes → byte length ≤ 65,536, last row
    `r50`'s, first row whole.
  - `cuts one row longer than 64 KB to its last 64 KB on a character boundary` — one row of 30,000 `€` → length ≤
    65,536 bytes, no `\uFFFD`.
  - `keeps the ANSI the screen readers expect` — `cutScreen(CLAUDE_TRUST_PROMPT, SCREEN_BOUNDS)` (it holds colour) unchanged; then
    `screenFor('claude').inspect(cut).dialog === 'trust'` (fixture from `lib/__fixtures__/takeoverScreens.ts`).
  - `SCREEN_BOUNDS is 60 rows, 64 KB and 2 s`.
- [ ] **Step 2: Run, expect fail** — `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run src/cable/hosts/screenRead.spec.ts`
  → FAIL (module not found).
- [ ] **Step 3: Implement** `screenRead.ts` and the `readScreen` member.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The dial reads a pane's screen in bounds: 60 rows, 64 KB, 2 s (#5624)`.

### Task 2: tmux: a pane by its tty, and its screen

**Files:**
- Modify: `cli/src/cable/hosts/tmux.ts`
- Test: `cli/src/cable/hosts/tmux.spec.ts`

**Interfaces:**
- Consumes: Task 1's `ScreenBounds`, `cutScreen`, `DialogFound`, `DialogMiss`.
- Produces (`TmuxAdapter`):
  - `dialogPanes(found: readonly DialogFound[]): Promise<ReadonlyMap<number, Pane | DialogMiss>>` — one
    `list-panes -a -F TMUX_PANES` (the listing `createTmuxNested` runs: move its `listPanes` to module level, one way
    for both), each found matched by `/dev/<tty>` to `{ adapter: 'tmux', id: '<pane id>:<pid>' }` (the form `focus`
    checks); a pane not the person's (`factsOf(...).persons` false) is `harness`; no line on that tty is `no pane`; no
    tmux or a failed run is `not read` for every one. Past `PANES_A_LISTING` lines as today.
  - `readScreen(pane, bounds)` — `capture-pane -p -e -J -t <pane id>` (no `-S`: the visible screen) under
    `bounds.timeoutMs`; exit 0 → `cutScreen(stdout, bounds)`, else null; a pane out of form is never asked.

- [ ] **Step 1: Write the failing tests** (the `run` stubs and `paneLine` outputs `tmux.spec.ts` already records):
  - `dialogPanes lists the panes once for every process found, and names each one's pane by its tty` — two founds on
    `ttys003` and `ttys009`, one listed → one `list-panes` call; `%3:<pid>` and `no pane`.
  - `a pane Harness made, or one in a harness- session, is the harness's` → `harness`.
  - `no tmux, or tmux not answering: each process found is not read` → `not read`.
  - `readScreen captures the visible screen with its colours, joined` — args exactly
    `['capture-pane', '-p', '-e', '-J', '-t', '%3']`, timeout 2,000; result `cutScreen(stdout, SCREEN_BOUNDS)`.
  - `readScreen of a pane out of form, a failed run or one past its time is null`, and no run for the first.
  - `a pane showing Claude Code's trust dialog reads as it` — stdout `CLAUDE_TRUST_PROMPT` →
    `screenFor('claude').inspect(text).dialog === 'trust'`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/tmux.spec.ts` → FAIL.
- [ ] **Step 3: Implement** the two members and the shared listing.
- [ ] **Step 4: Run, expect pass** — the Step 2 command (the nested lookup's tests included) and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `tmux: a pane found by its tty, and its visible screen read in bounds (#5624)`.

### Task 3: WezTerm: a pane by its tty, and its screen

**Files:**
- Modify: `cli/src/cable/hosts/wezterm.ts`, `cli/src/testing/recordedWezterm.ts`
- Test: `cli/src/cable/hosts/wezterm.spec.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces (the WezTerm adapter):
  - `dialogPanes(found)` — one `cli --no-auto-start list --format json`; each found matched by `/dev/<tty>` to
    `{ adapter: 'wezterm', id: '<pane_id>' }`; else `no pane`; no `wezterm` or a failed run: `not read`. The list is
    read by one parser shared with the tab adapter's `paneOnTty` (`ttyPanes(stdout): Map<string, string> | undefined`,
    the same form checks and `LISTED_PANES_MAX`): one way.
  - `readScreen(pane, bounds)` — `cli --no-auto-start get-text --pane-id <n> --escapes` under `bounds.timeoutMs`
    (`get-text`'s default range is the visible screen); exit 0 → `cutScreen`, else null.
- Recording: add `RECORDED_WEZTERM.getText` (a pane at `cat` of `CLAUDE_TRUST_PROMPT`'s bytes) and
  `getTextMissing` (a pane id no pane has), made as the file's header says (the same release's `.deb`, a disposable
  `ubuntu:24.04` container under Podman on the Mac Studio, `wezterm-mux-server` headless), each value its exact argv,
  exit code and output; the header says how.

- [ ] **Step 1: Record** the two values and write the failing tests against them:
  - `dialogPanes reads the list once and names the pane on each tty` (`RECORDED_WEZTERM.list`'s `tty_name`s).
  - `readScreen gets the visible screen with its escapes` — args exactly as above, timeout 2,000; the recorded text
    reads `trust` through `screenFor('claude')`.
  - `a pane no pane has, a failed run or one past its time reads null` (`getTextMissing`).
  - The tab adapter's existing `paneOnTty` tests pass unchanged on the shared parser.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/wezterm.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `WezTerm: a pane found by its tty, and its visible screen read in bounds (#5624)`.

### Task 4: kitty: a window by its process, its socket, and its screen

**Files:**
- Modify: `cli/src/cable/hosts/kitty.ts`, `cli/src/testing/recordedKitty.ts`
- Test: `cli/src/cable/hosts/kitty.spec.ts`

**Interfaces:**
- Consumes: Task 1; `procSockets` (`herdrOuter.ts`).
- Produces:
  - A kitty pane form `pid:<window process>@unix:<path>` beside `<window id>@<socket>`: `focus` runs
    `focus-window --match pid:<n>`; `readScreen` runs `get-text --match pid:<n> --ansi` (extent: the screen) under
    `bounds.timeoutMs`; `canType`/`type` refuse it; `focusedWindows` passes it over. Only a path socket this account
    owns (`ours`) is spoken to; an abstract socket is never this form.
  - `KittyDeps.listening(pid: number): Promise<readonly string[] | undefined>` and its real one,
    `listeningSockets(pid, deps)`: the unix socket paths [pid] listens on, at most 16 — macOS `lsof -a -p <pid> -U -F n`
    (`n/` paths only, never `n->`); Linux the inodes of `procSockets(pid)` met in `ss -xlnH`'s listening rows. None
    when unreadable. No environment, no argv, never `@ ls`.
  - `dialogPanes(found)` — per found, the first of `found.makers` with a listening path socket in `PATH_SOCKET` form
    that `ours` accepts gives `{ adapter: 'kitty', id: 'pid:<found.window>@unix:<path>' }`; none: `no socket`.
    Each maker asked once a call.
- Recording (a disposable `ubuntu:24.04` container under Podman on the Mac Studio, as the file's header describes; the
  macOS `lsof` form from a throwaway unix-socket listener on the Mac Studio, no kitty needed): `ps -axo pid=,ppid=,comm=`
  with a window running `sh -c 'claude-like'` (whether a helper process sits between kitty and the window's shell),
  `get-text --match pid:<window's own process> --ansi` of a window at `cat` of `CLAUDE_TRUST_PROMPT`'s bytes, the same
  for a process below it (no match) and a pid no window has, `ss -xlnH` and the `/proc/<kitty>/fd` socket links, kitty
  with remote control off (no listening socket), and `lsof -a -p <pid> -U -F n` on macOS.

- [ ] **Step 1: Record** the values above and write the failing tests against them:
  - `dialogPanes names the window by its own process on its kitty's listening socket` →
    `pid:<n>@unix:/tmp/kitty`.
  - `the socket is the kitty parent's when a helper made the terminal` (only if the recorded tree shows one; else the
    test is that the maker's own socket is taken).
  - `kitty with remote control off listens on nothing: no socket`.
  - `another account's socket, an abstract one or one out of form is none`.
  - `readScreen asks get-text of the window by its process, with its colours` — args exactly
    `['@', '--to', 'unix:/tmp/kitty', 'get-text', '--match', 'pid:<n>', '--ansi']`, timeout 2,000; the recorded text
    reads `trust`.
  - `a process below the window's own, or a pid no window has, reads null` (recorded `No matching windows`).
  - `a tap on a pid pane focuses that window` (`RECORDED_KITTY.focusWindowPid`).
  - `a pid pane takes no words and is not asked for focus by the poll`.
  - `listeningSockets reads lsof's unix rows on macOS and ss's listening rows by the process's inodes on Linux`.
  - `no call is ever ls` — over every test's runs.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/kitty.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** If the recording shows `get-text` does not take `pid:` as `focus-window` does, stop and
  report to the leader: no `ls` fallback.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `kitty: a window found by its own process on its socket, its screen read in bounds (#5624)`.

### Task 5: herdr: a pane's screen

**Files:**
- Modify: `cli/src/cable/hosts/herdr.ts` (`HerdrAdapterDeps.client` takes `request` too), `cli/src/testing/recordedHerdr.ts`,
  `cli/src/testing/fakeHerdr.ts`
- Test: `cli/src/cable/hosts/herdr.spec.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces: the herdr adapter's `readScreen(pane, bounds)` — `client.request('pane.read', { pane_id: <bare id>,
  source: 'visible' })`, answered within `bounds.timeoutMs` (a timer races the request), the answer's text checked as
  a string → `cutScreen`, else null; a pane id out of form (`herdrPaneParts`) is never asked. fakeHerdr answers
  `pane.read` with the recorded answer.
- Recording: herdr 0.9.5 as `RECORDED_HERDR` was made (the same container recipe), `pane.read` of a pane at `cat` of
  `CLAUDE_TRUST_PROMPT`'s bytes, and of a pane id no pane has; each its exact request and answer.

- [ ] **Step 1: Record** and write the failing tests:
  - `readScreen asks herdr for the pane's visible text` — the request exactly as above; the recorded text reads
    `trust` through `screenFor('claude')`.
  - `a refused request, a failed socket or an answer past 2 s reads null` (fake timers).
  - `an answer whose text is no string reads null`; `a pane id out of form is never asked`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/herdr.spec.ts` → FAIL.
- [ ] **Step 3: Implement.** If herdr 0.9.5 has no `pane.read`, stop and report to the leader.
- [ ] **Step 4: Run, expect pass** — the Step 2 command, `npx vitest run src/cable/hosts/herdrSource.spec.ts` and
  `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `herdr: a pane's visible screen read in bounds (#5624)`.

### Task 6: The scan's process list, kept for the look

> Changed after review (2026-12-17): `OpenSessions` keeps no list. It held every answer's whole list, command lines
> and all, past the last dial and in ⌘P's own instance. The devices give the scan's `OpenSessions` a `view` of their
> own that tells them each list a look reads, keep the latest one read while a dial is attached, and drop it as the
> last dial goes (`devices.ts` `openScan`); `lastProcesses` and its tests are gone.

**Files:**
- Modify: `cli/src/lib/sessionSearch/external.ts` (`OpenSessions`; not a core file: checked against
  `architecture.coreFiles.txt`)
- Test: `cli/src/lib/sessionSearch/external.spec.ts`

**Interfaces:**
- Produces: `OpenSessions.lastProcesses(): Promise<readonly RunningProcess[]> | null` — the list the last answer's
  `ProcessView` read (its `list()`, which providers call; commandcode's, muse's and pi's always do), the same promise,
  never a second read; null before the first answer and when no provider asked for the list.

- [ ] **Step 1: Write the failing tests:**
  - `lastProcesses gives the rows the last answer's view listed, with no second read` — a `view` whose `list` counts
    calls → one call, the same rows.
  - `none before the first answer, and none when no provider listed the processes`.
  - `a newer answer's list replaces the older`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/lib/sessionSearch/external.spec.ts` → FAIL.
- [ ] **Step 3: Implement** by wrapping the view's `list` in `read()` and keeping its promise on the answer.
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The open scan keeps the process list it read, for the devices to reuse (#5624)`.

### Task 7: The observed source's listed processes

**Files:**
- Modify: `cli/src/cable/hosts/observed.ts`
- Test: `cli/src/cable/hosts/observed.spec.ts`

**Interfaces:**
- Produces: `ObservedSource.listedPids(): ReadonlySet<number>` — the `pid` and `caller` of every entry it holds,
  hooked or found by the scan, ended ones included (a process whose session ended may start the next).

- [ ] **Step 1: Write the failing tests:** `listedPids holds a hooked agent's process and its caller, and a
  scan-found agent's process`; `an agent the tick drops is no longer in it`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/observed.spec.ts -t listedPids` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The observed source names the processes it lists (#5624)`.

### Task 8: Who is a candidate

**Files:**
- Create: `cli/src/cable/hosts/dialogCandidates.ts`
- Test: `cli/src/cable/hosts/dialogCandidates.spec.ts`

**Interfaces:**
- Produces:
  - `interface DialogCandidate { pid: number; generation: string; engine: 'claude' | 'codex'; group: readonly number[] }`
  - `dialogCandidates(rows: readonly RunningProcess[], listed: ReadonlySet<number>,
    ownership = agentCommandOwnershipSnapshot()): DialogCandidate[]` — pure. An engine process is a row with a
    `generation` that `engineProcessMatch(row, engine, ownership).score > 0` names Claude Code or Codex, and, for
    Codex, not `servesOthers(row, <codex adoption>.owners.open.servers)` (`engines/kit/adoption.ts`). A candidate is
    an engine process with no engine process among its parents (`parentChain`, at most `WALK_PARENTS`); its `group`
    is it and every engine process below it. A group with a pid in [listed], or a listed pid among the candidate's
    parents, is no candidate.

- [ ] **Step 1: Write the failing tests** (rows in `listProcesses`' shapes, macOS and Linux):
  - `Claude Code's native binary, named by its version, and npm's node running it, are candidates`.
  - `Codex from npm is one candidate: its launcher, its native child in its group`.
  - `a Codex server (app-server, mcp-server) is no candidate`.
  - `a listed group is no candidate: by its own pid, by its native child's, or an engine started under a listed one`.
  - `a process with no start is no candidate`.
  - `a program whose arguments only mention claude or codex is no candidate` (`python worker.py "ask claude"`).
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/dialogCandidates.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The Claude Code and Codex processes no listed agent holds (#5624)`.

### Task 9: The dialog look

**Files:**
- Create: `cli/src/cable/hosts/dialogLook.ts`
- Test: `cli/src/cable/hosts/dialogLook.spec.ts`

**Interfaces:**
- Consumes: Task 1 (`DialogHost`, `DialogFound`, `DialogMiss`), Task 8 (`dialogCandidates`), `readMadeBy` and
  `parentChain` (`scannedApp.ts`), `commandOf` (`processTable.ts`), `observedAgentId`, `screenFor`, `dialogLine`,
  `isPersonDialog`.
- Produces:
  - `type DialogHostId = 'tmux' | 'wezterm' | 'kitty'`
  - `interface HerdrCandidate { agentId: string; engine: 'claude' | 'codex'; pane: string; working: boolean }`
  - `interface DialogLookDeps { processes(): Promise<readonly RunningProcess[]> | null; listed(): ReadonlySet<number>;
    herdr(): readonly HerdrCandidate[]; herdrRead(pane: string): Promise<string | null>;
    tty(pid: number): Promise<string | undefined>; hosts: Readonly<Record<DialogHostId, DialogHost>>;
    inspect?(engine: 'claude' | 'codex', screen: string): PersonDialog | null;
    lineOf?(kind: PersonDialog): string | undefined;
    ring(agentId: string, requestId: string, line: string, kind: PersonDialog): void;
    clear(agentId: string, requestId: string): void; now(): number; log(line: string): void }` — `inspect` defaults to
    `screenFor(engine).inspect(screen).dialog`, `lineOf` to `isPersonDialog(kind) ? dialogLine(kind) : undefined`.
  - `class DialogLook implements HostSource` (`id = 'dialogs'`): `look(): Promise<void>` (one at a time: a second call
    joins the one under way); `recheck(): void` (drops what is now listed, named or gone, closing its row);
    `clear(): void` (closes every row, drops every record, and a look under way rings nothing more); `list()` → `[]`;
    `kept(agentId)` → for a process record whose row is open: `{ id, engine, name: engine, host: <its host>,
    app: UNKNOWN_APP, state: 'needs-you', lastActivityAt, unseenDone: false }`; `focus(agent, latest)` → the host's
    `focus(pane)` once `latest()` still holds, `true` only for `true`; `capabilities()` → status and focus.
  - Constants: `LOOK_READS_MAX = 8`, `LOOK_TTYS_MAX = 16`, `LOOK_MS = 20_000`, `RECORDS_MAX = 64`,
    `BACK_OFF_MIN = [1, 2, 4, 8, 16, 30]`.
- The look, in order (the algorithm the signatures leave open):
  1. No list this look (`processes()` null): nothing. Records whose pid and generation are no row of it: row closed
     (`exit`), dropped.
  2. `dialogCandidates(rows, listed())`; groups now listed: row closed (`listed`), dropped. herdr: candidates not
     `working`, by herdr's agent id; a record whose agent herdr no longer lists, or now names, is dropped (`listed`).
  3. Due records (new ones due at once; at `RECORDS_MAX` no new one is kept until one goes, changed after review),
     those with a dialog first, then by due time.
  4. A due process record with no terminal yet: `readMadeBy([pid], rows as { pid, ppid, executable: commandOf(row) },
     tty, ['tmux', 'wezterm', 'kitty'])` through a `tty` that refuses past `LOOK_TTYS_MAX` reads this look; found →
     tty, host, maker, `window` (the chain's process just below the maker) and `makers` kept; not found after a tty
     read → the record is never read; past the budget → it waits for the next look.
  5. Per host with due records: one `hosts[host].panes(found)`; a miss logs `[dialogs] <host> · <cause>` once a record
     and cause, and puts the record on its back-off (`harness`: never read).
  6. Reads one at a time, at most `LOOK_READS_MAX`, none started once `now()` is `LOOK_MS` past the look's start; after
     each, the record must still be held and no `clear()` have come. The screen goes to `inspect` and is dropped in
     the same function.
  7. A kind with a line: `ring(agentId, '<agentId>:<kind>:<n>', line, kind)`, due every look; a kind with no line:
     `[dialogs] <host> · no line`, no ring. No kind (or a failed read): a record with a row counts a miss, two in a
     row close it (`clear`, `[dialogs] closed · read`) and restart the back-off; one with none takes its next step.
  8. `[dialogs] look · <found> found · <reads> read · <ms> ms` when it read anything.

- [ ] **Step 1: Write the failing tests** (fake hosts that count calls, a fake clock; the screens are
  `takeoverScreens.ts` fixtures, never a real person's). **First:**
  - `a listed agent is never read: hooked and working, hooked and idle, found by the scan and idle — no tty read, no
    host listing, no screen read, no row` — three Claude Code processes whose pids are listed, each on a pane showing
    `CLAUDE_TRUST_PROMPT`, beside one unlisted control: the control alone is read, once.

  Then:
  - `an unhooked idle agent is read at its first look, then after 1, 2, 4, 8, 16 and 30 minutes, then every 30: 6 reads
    its first hour, 2 an hour after` — looks every 60 s for three hours.
  - `a dialog is read every look while it shows, and rings once` — `ring` once with `'Trust this folder?'`, `'trust'`.
  - `two reads with no dialog close its row; one does not`; `a failed read counts as one with no dialog`.
  - `its process exiting closes its row; a pid used again is another agent` (another generation, another id).
  - `a hook or the scan listing it closes its row at recheck, and it is never read again`.
  - `a look reads at most 8 screens and 16 ttys; the rest wait for the next look` — 20 candidates.
  - `a look reads nothing once 20 s have passed since it began` — reads that advance the clock 3 s each.
  - `past 64 kept, no more is kept until one goes` (changed after review: the oldest dropped first churned the 64,
    each read again at every look).
  - `a kind the screen readers add later rings outside a pane with no change here` (PO, 2026-12-17) — a stub
    `inspect` returning `'later_kind' as PersonDialog` and a stub `lineOf` giving `'Later line'` → `ring(…, 'Later
    line', 'later_kind')`.
  - `a kind with no line rings nothing, throws nothing, and says so in fixed words` — the default `lineOf`.
  - `the screen's words are in no log line, ring, kept agent or thrown error` — a screen holding a marker string.
  - `one log line a process for each host and cause`.
  - `a herdr agent with no session is read through herdr and rings under herdr's id; a working or named one is not`.
  - `clear closes every row, and a look under way rings nothing after it`.
  - `kept names a process at a dialog with its host, focus taps its pane through that host, and once its row closes it
    keeps none`.
  - `one look at a time`; `no process list: nothing read`.
  - `a process on no terminal, or on one no tmux, WezTerm or kitty made, is never read`.
  - `on macOS, with comm cut to 16 bytes and its whole path in commandPath, kitty and WezTerm are still found`.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/cable/hosts/dialogLook.spec.ts` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass** — the Step 2 command and `npm run typecheck`.
- [ ] **Step 5: Commit** — red, then `The dialog look: a startup dialog outside a pane, read in bounds (#5624)`.

### Task 10: The devices run the look

**Files:**
- Modify: `cli/src/services/devices.ts`, `cli/AGENTS.md` (the devices row of "The processes": what the look reads and
  keeps in memory)
- Test: `cli/src/services/devices.spec.ts`

**Interfaces:**
- Consumes: Tasks 2–5 (`dialogPanes`, `readScreen`), 6 (`lastProcesses`), 7 (`listedPids`), 9 (`DialogLook`).
- Produces:
  - `DevicesDeps.dialogs?: Partial<Pick<DialogLookDeps, 'processes' | 'tty' | 'hosts' | 'herdrRead'>>` — the
    specs' fakes; the real ones by default.
  - One `OpenSessions` built in `startDevices` and given to `observedSource`, with the devices' own `view`, whose
    last list read while a dial is attached the look reads (changed after review; Task 6).
  - The look built only when the observed source exists and `scanLearnsApps(platform)`; its hosts from the tmux,
    WezTerm and kitty adapters (`dialogPanes`, `readScreen` with `SCREEN_BOUNDS`, and the focus of the noted copy
    in `adapters`, so a tap is the dial's own move); `herdr()` from `registry.entries()` (the herdr source's agents
    with no session, Claude Code or Codex, `paneAt`, `state === 'working'`); `herdrRead` the herdr adapter's
    `readScreen`.
  - `scanOpen`: after `source.scanOpen()`, `void partEnd('dialogs', () => dialogs.look())`, not awaited.
  - `observed.onChange` and `herdr.onChange` → `part.call('dialogs', () => dialogs.recheck())`; `dialAttached(false)`
    and the devices' stop → `dialogs.clear()`; the look is a source of `registry` (after the others).
  - `ring` and the pane path's dialog branch share one helper, `dialogRang(agentId, requestId, line, kind)`:
    `needs.pane(…, 'dialog')`, `usage.needsDialog(kind)` when it rang and `cable.wantsNeeds()`, the log line by
    kind, `needsChanged()`. The pane branch keeps its own `questionsOpen`, `questionRang` and `noteCard`.
  - `place`: `(rowEntries.get(agentId)?.agent ?? dialogs?.kept(agentId))` named by `agentPlaceName`, else
    `hostDisplayName(host)` as today.
  - `rowTapped`: a row whose agent the look keeps counts nothing more than `used` (a pane row's question is answered
    only while one is open, which an outside dialog row never has).

- [ ] **Step 1: Write the failing tests** (`DevicesDeps.dialogs` fakes that count each call). **First:**
  - `a listed agent outside a pane gets 0 reads: one hooked and working, one hooked and idle, one found by the scan and
    idle` — through the real observed source (hook events for the first two, a scan for the third), each on a fake
    pane at Claude Code's trust dialog: no tty read, no host listing, no screen read, no row, over two looks.

  Then:
  - `an unhooked Claude Code at its trust dialog in tmux rings Needs you: "Trust this folder?", place tmux, engine
    claude, counted dial_needs_dialog_trust once, logged by its kind alone`.
  - `the same dialog again is the row already held: no second ring, no second count`.
  - `a tap on its row opens its tmux pane through the adapter, counted as a tap that opened, never answered on the dial`.
  - `its first hook closes the row at once`.
  - `the last dial going closes every dialog row, and no look runs with no dial`.
  - `a dial that does not say needs gets no question frame for it`.
  - `with the observed agents off, or on Windows, nothing is read`.
  - `the dial's greeting never waits for the look`.
  - `a throw in the look stops neither the scan nor the dial` (`HARNESSD_TEST_FAULTS`-style fault on the part).
  - The #5479 pane-dialog tests pass unchanged on the shared helper.
- [ ] **Step 2: Run, expect fail** — `npx vitest run src/services/devices.spec.ts -t "dialog"` → FAIL.
- [ ] **Step 3: Implement**, and the `cli/AGENTS.md` devices row: the look's reads (its hosts, its bounds), its
  records in memory (at most 64, gone with the last dial), and its limits (Zellij, kitty with remote control off,
  Windows).
- [ ] **Step 4: Run, expect pass** — `npx vitest run src/services/devices.spec.ts`, `npm run typecheck`, then
  `npm run test:core` (devices.ts at 100%).
- [ ] **Step 5: Commit** — red, then `Outside a pane, a startup dialog rings Needs you (#5624)`.

### Task 11: End to end on a private tmux

**Files:**
- Create: `cli/e2e/dialogOutsidePane.e2e.ts`
- Modify: `cli/e2e/harness/ownTmux.ts` (start Claude Code or Codex in a person's own tmux without waiting for its
  SessionStart: `InOwnTmux.atDialog(d, session, folder, engine)`, its pid the pane's process); if a screen reader does
  not name the fake engine's trust screen, `cli/e2e/harness/fakeEngine.mjs` draws the recorded one
  (`takeoverScreens.ts`) in its place, faithfully.

**Interfaces:**
- Consumes: Task 10, the e2e harness (`IsolatedDaemon.create({ trustPrompt: true, env })`, its private tmux made by
  `testing/isolatedTmux.ts`, `Desk`/`FakeDial`, `FakeBackend` sign-in for the counts, as `dialStopped.e2e.ts` sets
  them up).

- [ ] **Step 1: Write the failing tests:**
  - `claude in a person's own tmux at its trust dialog rings Needs you once on a needs dial, counted, with none of the
    screen's words in any frame or log line; answered in the pane, its row goes` — the dial plugged first; the row
    `Trust this folder?` comes within the next look (waited for, up to 90 s); `dial_needs_dialog_trust` is 1; Enter in
    the pane → its SessionStart lists it → the row leaves (within 20 s); no frame or daemon log line holds
    `Quick safety check` (words of the fake's screen the row's line does not have).
  - `codex in a person's own tmux at its trust dialog: the same` (its marker `subject to your permission settings`).
  - `a hooked idle Claude Code in a person's own tmux is never read` — its folder trusted beforehand; the look's line
    counts only the dialog's agent.
  - Each look's line: at most 8 reads, under 20,000 ms.
- [ ] **Step 2: Run, expect fail** —
  `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/dialogOutsidePane.e2e.ts` → FAIL
  (on the branch before Task 10, or with the look's part faulted).
- [ ] **Step 3: Implement** the harness helper (and the fake's screen, only if needed).
- [ ] **Step 4: Run, expect pass** — the Step 2 command, then `e2e/dialogNeedsYou.e2e.ts`, `e2e/dialStopped.e2e.ts` and
  `e2e/agentClient.e2e.ts` (the fake's trust prompt) the same way.
- [ ] **Step 5: Commit** — red, then `End to end: a startup dialog outside a pane rings and clears (#5624)`.

---

## Verification

**End-to-end checks**

1. **`cli/e2e/dialogOutsidePane.e2e.ts` on Linux:** PR CI's `linux-e2e` runs a PR's own e2e files. The e2e harness's
   isolated daemon (throwaway home and data folder, a private tmux server from `testing/isolatedTmux.ts`, a fake
   backend, no account), fake Claude Code and Codex at their trust dialogs in a tmux session opened as a person opens
   one, a fake dial that says `needs: "v1"`. Seen: one row `Trust this folder?` and one ring, its count, and the row
   gone once the dialog is answered in the pane; a hooked idle agent never read.
2. **The same file on macOS, locally on the Mac Studio:**
   `cd cli && HARNESS_TEST_WORKERS=4 npx vitest run --config vitest.e2e.config.ts e2e/dialogOutsidePane.e2e.ts`
   (macOS's `ps` and ttys, which the look reads). Fake engines, throwaway homes, no window server needed.
3. **Real Claude Code, by hand, on the Mac Studio:** the e2e's Claude case once more with the installed Claude Code in
   place of the fake (a scratch copy of the case with `CLAUDE_PATH` set to it for that run alone, never committed),
   in the harness's throwaway home, no sign-in: its first screen (the trust dialog, or the sign-in, both `PersonDialog`
   kinds) rings, and the row goes once it is answered. Its version and what showed go in the PR body; no screen text.
4. **`dial-hosts` (PR CI, selected by `cli/src/cable/hosts/`):** the host e2e files with real herdr, kitty and
   WezTerm on Linux run as regression for the adapters this branch changes (kitty's pane forms, WezTerm's shared
   list parser, the tmux listing). Found, not done: a dialog case in `dialHostKitty`, `dialHostWezterm` and
   `dialHostHerdrPane`, for a later PR.
5. **The full CLI end-to-end suite, once, on the final head:** Actions → CLI end to end → Run workflow on the branch
   (`.github/workflows/cli-e2e.yml`): the devices' scan, the needs rows, the observed source and the fake engine's
   trust prompt are read by other files (`dialNeeds`, `dialogNeedsYou`, `dialStopped`, `agentClient`, `enginehomes`).
6. **What PR CI does not run, in this branch's area:** `test:core` (below) and the full e2e suite (check 5). No serial,
   PTY, login-shell, guest, Desktop, device-app or Codex hook trust area is touched.

None of these needs the user, a real dial, a real account or production.

**Local gates** (`python3 scripts/local-checks.py --list` over the branch's paths names one):

- `cli-core`: `cd cli && npm run test:core`, on macOS (the Mac Studio, `HARNESS_TEST_WORKERS=4`): `services/devices.ts`
  at 100% per file. Its receipts go in the PR body.

**The PR body** names the platforms (macOS and Linux read; Windows reads nothing), the limits (Zellij left out; kitty
with remote control off, its default, has no socket and is not read; an agent in an app is not read), the bounds as
numbers (6 reads the first hour then 2 an hour for an unhooked idle agent, 0 for a listed one, 60 rows / 64 KB, 8 reads
and 16 tty reads a look, 20 s), the e2e evidence, the `test:core` receipts, and the devices process's lean-bundle size
before and after (the screen readers it now loads).

## Open questions

Draft: `docs/plans/2026-12-17-startup-dialogs-outside-pane-plan.md`. The plan is written with the pick of each; a
change of answer changes Task 9 and Task 10 (question 1) or Task 4 (question 2) only.

1. **The tap: `kept`, not `tappedUnlisted`?** The brief and the spec say a tap reaches `tappedUnlisted`. There,
   `cableHost.openAgent` counts every such tap as a failed open (`unknown_agent`, `cableHost.ts` ~1462) whatever the
   focus does, and it would be a second way to open a row's agent beside #5545's `kept` route, which opens an agent no
   list holds through its source's `focus` and counts the outcome. Pick: `kept` (Decision 3). Keeping
   `tappedUnlisted` also needs a change in `cableHost.ts` so its outcome is counted.
2. **kitty without `@ ls`?** The spec finds the window in `@ ls`'s `foreground_processes`. `ls` returns each window's
   environment, which the kitty adapter never reads (#4227) and `cli/AGENTS.md` rule 4 bars. Pick: match the window by
   `pid:<the window's own process>` on the kitty process's own listening socket (Decision 4), checked against a fresh
   recording in Task 4.
