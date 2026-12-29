# Claude Code 2.1.351 waits #5622 left unread (#5640) Implementation Plan

> **For agentic workers:** follow docs/joining/phases.md phase 3 to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close #5638's eight `open: '#5640'` ledger entries (a reader with a capture, a reader from source, or not a
wait), give the waiting-screens lister the Claude Code binary's wait lines as a second source, and let the core close or
delete an unused chat at any screen drawn before a conversation through one flag on the reading.

**Architecture:**
- **Screens.** Each of the eight is captured with a throwaway rig, or built from the binary's strings, in a task of its
  own. A reader task per screen group then writes its outcome. A new dialog kind, if any, takes #5638's whole path in
  one task. Readers are `takeover()` or question-path changes in `cli/src/engines/claude/screen.ts`, which runs in the
  reader worker, not the core.
- **Lister.** A pure parser `cli/src/engines/waitingScreens/claudeWaitLines.ts` reads wait lines from the binary's
  bytes. `cli/scripts/list-waiting-screens.ts` fetches `@anthropic-ai/claude-code-linux-x64@<version>` with
  `npm pack` into its temp folder and adds a `need:<8 hex>` source per line.
- **Core flag.** `ScreenReading.beforeConversation` is set by `assembleScreen` from the dialog kind, through a set
  beside `PERSON_DIALOGS`. One function in `core/agents/close.ts` reads it for the close and for the delete.

**Tech Stack:** TypeScript (cli/, backend/), vitest, Flutter (desktop/, only with a new kind), Node 24, tmux, npm.
No new dependency.

**Spec:** `docs/plans/2026-12-17-claude-unread-waits-design.md`, its Decisions included. Read it before any task.

## Global Constraints

- **Base.** Code starts only after PR #5638 (#5622) merges; the branch `feat/5640-claude-unread-waits` is then reset
  onto that `main`. Line numbers here are #5638's head `02690e7a4a`. If #5638 changes before it merges, re-check
  [What this plan assumes from #5638](#what-this-plan-assumes-from-5638) first.
- **Paths.** Three folders are placeholders; every brief gives the real path. This plan is committed, so it names no
  one's home.
  - `<main>`: the item's main checkout.
  - `<rig>`: the capture rig's folder (Task 1), outside every checkout.
  - `<cc-bundle>`: the installed Claude Code 2.1.351 binary, read as bytes only, never run. Its byte offsets equal
    those #5638's fixtures README gives for `@anthropic-ai/claude-code-darwin-arm64@2.1.351` (seven checked while
    planning). Every offset below is into it.
- **Fakes only.** Never a real account, machine, network or cloud.
  - Every capture runs the rig's scratch copy of the binary, never the installed one.
  - "Claude wants to use your computer" and a teammate's network approval never run for real.
  - A screen no fake reaches is built from source, with its offsets in the README.
- **Names.**
  - A capture is `<ledger id>-2.1.351-<cols>x<rows>.txt`; the sizes are `100x30`, `80x24`, `60x20`.
  - A from-source fixture is `<ledger id>-2.1.351-from-source.txt`, laid out as #5638's README "From source" says.
- **Redaction.** Write a home as `<home>`, an account as `<account>`, a pid as `<pid>`, a host as `<host>`, and other
  personal text as `x`s of its length. `npx vitest run src/engines/claude/fixtureRedaction.spec.ts` passes after every
  fixture lands.
- **New dialog kinds.**
  - Each costs three components, so a kind is new only where [the outcome rules](#outcome-rules-tasks-2-8) say so.
  - A new kind's line and hold text go to the leader before Task 12 starts. Task 12's brief carries the approved words.
  - No screen word reaches a reading, frame, log line or measure: only the kind's code travels.
- **The core.**
  - No new core file: `cli/src/architecture.coreFiles.txt` stays unchanged.
  - These core-listed files change:
    - Task 11: `engines/kit/screen.ts`, `engines/worker/screenProtocol.ts`, `core/agents/close.ts`, `core/main.ts`;
    - only with a new kind (Task 12): `lib/messageHolds.ts`, `kit/screen.ts` and `screenProtocol.ts`.
  - Every new line in them is covered by a spec in `cli/src/architecture.coreSpecs.txt`. Their uncovered counts in
    `cli/coverage-baseline.core.json` only shrink.
  - A task that adds a spec, or changes a core-listed spec's imports, runs `npx tsx scripts/gen-core-specs.ts` in
    `cli/` and commits its output if it changed.
- **Machine.** Mac Studio. Use Node 24 (`.node-version` 24.22.3; the brief names its folder) and
  `HARNESS_TEST_WORKERS=4` for every vitest and e2e run.
  - Clone `cli/node_modules` from `<main>` with `cp -c -R` when the lockfile matches. Do the same for `backend/` when
    Task 12 runs.
  - Run `flutter pub get` in `desktop/` for Task 13.
- **Commits.** Every commit ends with `Harness-Agent: Builder13 (builder, Claude Code, tab openharness-01)`.
- **Code style.** No semicolons, single quotes, 2 spaces. Comments say why and name #5640.
- **Platforms.**
  - The readers and the parser read text: the same on macOS, Linux and Windows.
  - The lister runs on macOS and Linux, as today, and reads the Linux x64 binary on both.
  - Captures are taken on the Mac Studio.

## What this plan assumes from #5638

Re-check each against `main` once #5638 merges. A change to any of them is reported before a task that uses it starts:
- **The ledger.** `cli/src/engines/waitingScreens/claude.ts` holds the eight entries:
  - `teammate-setup` (since 2.1.186, source `2.1.186:4b7ecf68`);
  - `session-goal-proposal`;
  - `computer-use-approval` (2.1.243, three CHANGELOG sources);
  - `teammate-network-host`;
  - `cloud-launch-question`;
  - `auto-mode-setup-review`;
  - `auto-mode-default-offer`;
  - `auto-mode-billing-notice` (2.1.341).

  Each is `open: '#5640'`, and the `fromSource(name)` and `sizes()` helpers are there.
- **The kinds.** `PersonDialog` has its 14 kinds (`facets/screen.ts:77`). `PERSON_DIALOGS` and `personDialogOf` are in
  `kit/screen.ts:14-20`, and `assembleScreen` sets `dialog` at `kit/screen.ts:37-38`.
- **The protocol.** `screenReading()` lists its fields at `worker/screenProtocol.ts:81`.
- **The core.** It reads `messageHold === 'trust_open'` at `core/agents/close.ts:101` and `core/main.ts:3012`.
- **The specs.**
  - `claude/waitingDialogs.spec.ts`: `SCREENS`, `FROM_SOURCE`, `sizes()` and the cut/wrapped/no-words cases.
  - `claude/draftDialogWords.spec.ts`: `WAIT_LINES`.
  - `claude/dialogCaptures.spec.ts`: describes per screen.
  - `claude/fixtureRedaction.spec.ts`.
- **The fixtures README.** It has "Screens that wait", "Claude Code 2.1.351 captures (#5622)" and "From source
  (#5622)".
- **The fake engine.** `cli/e2e/harness/fakeEngine.mjs` has `!bypass`, and `cli/e2e/dialNeeds.e2e.ts` has the
  "a pane's dialog is a row" case.
- **The snapshot.** `cli/src/engines/claude/__fixtures__/screen-sources-2.1.351.json` holds CHANGELOG sources only.

## Outcome rules (Tasks 2-8)

Each screen gets the first of these that holds. The task reports which, with the evidence:
1. **Not a wait.** With the screen drawn, the turn goes on, or the composer is ready (the person can type). Or the
   person answers it in another pane that already rings, as a lead's pane does for its teammate. The reason names what
   is drawn and where it is answered.
2. **Read as it is.** The base reader already gives either:
   - a question or permission prompt whose title and rows are the screen's own (the ledger's `readsAs` passes for
     `question` or `permission`);
   - or an existing dialog kind whose line reads true of it.
3. **A question or permission, with a reader fix.** The base misreads it, but its rows are Claude Code's own words, with
   no person's, server's or other session's value on a row, and the kit can read them.
4. **A dialog.** Its rows or body carry someone's words, or the kit cannot read its rows.
   - Reuse a kind whose line reads true.
   - Otherwise propose a new kind: a `snake_case` code, a line of at most four words (a question where it asks), and a
     hold text in #5638's form (`${name} is asking whether to …. Answer it in its terminal, then send the message
     again.`). The leader approves them before Task 12.

Each report also says whether the screen is drawn before the first prompt. That matters only for a new dialog kind
(Task 12 and the before-conversation set).

**The probe.** `npx tsx <rig>/probe.ts <files…>` from `<main>/cli` (Task 1). It prints, per file, what the base
`screen.inspect` reads: `dialog`, `messageHold`, the question's title, row labels and `partial`, and `pane`.

## Shared files

The queue keeps tasks that share a file apart; sharing is not a dependency:
- **The readers.** Tasks 14-17 share `claude/screen.ts`, `claude/waitingDialogs.spec.ts`,
  `claude/dialogCaptures.spec.ts`, `claude/draftDialogWords.spec.ts`, `waitingScreens/claude.ts` and the fixtures
  README.
  - Task 10 also writes `waitingScreens/claude.ts`.
  - Task 9 also writes the README.
- **The core.** Tasks 11 and 12 share `facets/screen.ts`, `kit/screen.ts`, `worker/screenProtocol.ts` and
  `worker/screenRequests.spec.ts`.
- **The README sections.** Whichever reader task runs first adds "Claude Code 2.1.351 captures (#5640)" and "From
  source (#5640)" to the README, shaped as #5622's. The others add rows to them.

## Review Focus

1. **A reading that says `beforeConversation` without a drawn dialog is refused.** That covers the flag beside no
   dialog, beside a question, or as anything but `true`. Such a reading never closes or deletes a chat at once. Test:
   Task 11 (`screenRequests.spec.ts`).
2. **A chat with a conversation at a before-conversation screen keeps it.** The chat is bound, has a transcript, or a
   hook reached it, and its pane shows the bypass warning (a resumed session, say). It is never closed or deleted
   without its conversation. Tests: Task 11 (`closeAgentService.spec.ts`, `purgeAtFolderTrust.spec.ts`).
3. **The lister fails part way.** `npm` is missing or times out, its answer names no tarball, `tar` leaves no binary,
   or the binary is no regular file or too large. Then:
   - no snapshot is written;
   - the temp folder goes, by its exact path;
   - the error names the step.

   Test: Task 10 (`lister.spec.ts`).
4. **A wait line glued to a neighbouring string.** The neighbour can be a flag, a key, kebab text, a `(`, or a
   capital inside a word (`iTerm2`). The line still reads as its own text, at most 80 characters, and never as prose
   that only contains a shape. Test: Task 9 (`claudeWaitLines.spec.ts`).
5. **A new reader's words outside its live screen read as nothing.** That covers a draft, a draft taller than the
   pane, the scrollback, and Windows' `>` box. Test: the reader tasks (14-17), `WAIT_LINES` rows for any screen read
   by a new or changed `takeover()` check.

## Tasks and dependencies

| Task | One line | Depends on | Effort |
|---|---|---|---|
| 1 | The capture rig (no commit) | — | high |
| 2 | Capture: teammate setup (the iTerm2-or-tmux choice) | 1 | high |
| 3 | Capture: a teammate's network host | 1 | high |
| 4 | Capture: the session goal proposal | 1 | high |
| 5 | Capture: auto mode's setup review | 1 | high |
| 6 | Capture: the offer to make auto mode the default | 1 | high |
| 7 | Capture: auto mode's classifier billing notice | 1 | high |
| 8 | From source: computer use, and the cloud session's launch question | — | high |
| 9 | The wait-line parser | — | high |
| 10 | The lister fetches the binary; the 2.1.351 snapshot again; the eight entries map their lines | 9 | xhigh |
| 11 | `beforeConversation`: the flag, the protocol, the core's two reads | — | xhigh |
| 12 | New dialog kinds (only if Tasks 2-8 name one) | 2-8; 11 if a new kind is drawn before the first prompt | high |
| 13 | The Desktop's lines for the new kinds (only with Task 12) | 12 | medium |
| 14 | Readers: teammate setup and network host | 2, 3; 12 if either reads as a new kind | high |
| 15 | Reader: the session goal proposal | 4; 12 if it reads as a new kind | high |
| 16 | Readers: auto mode's setup review, default offer and billing notice | 5, 6, 7; 12 if one reads as a new kind | high |
| 17 | Readers from source: computer use and the cloud launch question | 8; 12 if one reads as a new kind | high |
| 18 | The fake engine and the dial e2e for one new kind (only with Task 12) | 12, and the reader task of that kind | high |

The longest chain is five tasks: 1 → 3 → 12 → 14 → 18. With no new kind it is three: 1 → 2 → 14.

---

### Task 1: The capture rig

**Files:** none in the repo. Everything lives in `<rig>`, and nothing is committed.

No behavior changes, and no commit. It reproduces #5638's capture setup (its README, "Claude Code 2.1.351 captures"), so
Tasks 2-7 share one rig.

**Produces** (Tasks 2-7 use these names):
- **`<rig>/package/claude`.** `npm pack @anthropic-ai/claude-code-darwin-arm64@2.1.351 --ignore-scripts --cache
  <rig>/npm-cache --pack-destination <rig>`, then `tar -xzf` of `package/claude` only. This is the copy every capture
  runs.
- **`<rig>/home-template/`.** A `HOME` with `CLAUDE_CONFIG_DIR=$HOME/.claude`. Its config marks onboarding done, five
  earlier starts since 2026-12-01, and the folder `$HOME/work` trusted.
- **`<rig>/stub.mjs <port>`.** A Messages API stub on `127.0.0.1`.
  - `POST /v1/messages` answers streaming or not, as asked.
  - Its content comes from the scenario named by the last `Q:<name>` in the request's user text, read from
    `<rig>/scenarios.mjs`: text, or a `tool_use` with a name and input. With no scenario it answers `ok`.
  - `POST /v1/messages/count_tokens` answers `{ "input_tokens": 1 }`. Any other path gets 404.
  - Each request's method, path and the tool names it offers go to `<rig>/stub.log`, never a body.
- **`<rig>/bin/open` and `<rig>/bin/xdg-open`.** Each logs its arguments to `<rig>/opened.log` and exits 0. `BROWSER`
  points at `open`.
- **`<rig>/run.sh <name> <cols>x<rows> [VAR=value…] -- [claude args…]`.**
  - It copies the template to `<rig>/homes/<name>` and starts `tmux -L rig-<name> -f /dev/null new-session -d -x
    <cols> -y <rows>`, running `<rig>/package/claude` in `$HOME/work`.
  - The environment is `HOME`, `CLAUDE_CONFIG_DIR`, `ANTHROPIC_BASE_URL=http://127.0.0.1:<port>`, a fake
    `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_AUTOUPDATER=1`,
    `DISABLE_TELEMETRY=1`, `TZ=UTC`, `TERM=xterm-256color`, `BROWSER`, and `PATH=<rig>/bin:<node>:/usr/bin:/bin`.
  - `HTTPS_PROXY` and `HTTP_PROXY` are set to `http://127.0.0.1:9`, with `NO_PROXY=127.0.0.1,localhost`, so any call
    past the stub fails at once.
- **`<rig>/capture.sh <name> <file>`.** It runs `tmux -L rig-<name> capture-pane -p -e -J -S -100`, and
  `<rig>/stop.sh <name>` runs `tmux -L rig-<name> kill-server`. Delete `<rig>/homes/<name>` only by that exact path.
- **`<rig>/probe.ts`.** The probe of [the outcome rules](#outcome-rules-tasks-2-8). It imports `screen` from the
  checkout named by `HARNESS_CLI`.

- [ ] **Step 1: Build the rig as above.**
- [ ] **Step 2: Prove it on a screen #5638 captured.** Capture the bypass warning at 100×30:
  `run.sh bypass 100x30 -- --dangerously-skip-permissions`.
  - Expected: from its rule down, the capture's lines equal those of
    `cli/src/engines/claude/__fixtures__/bypass-warning-2.1.351-100x30.txt`, and the probe reads `dialog: 'bypass'`.
  - `stub.log` names only loopback requests, and `opened.log` is empty.
- [ ] **Step 3: Report the rig's path and the proof's output to the builder.**

### Tasks 2-7: Captures

Each is one screen, and each follows the same steps. The task's own section below names:
- the screen;
- how to try to reach it;
- what the binary says gates it;
- its files.

**Files** (each task): create its captures under `cli/src/engines/claude/__fixtures__/`. Either three sizes, or one
from-source fixture when no fake reaches the screen. A "not a wait" screen keeps one 100×30 capture as its evidence,
as `sandbox-network-blocked-notice-2.1.351-100x30.txt` does.

No behavior changes: one commit. The commit body gives, per file, its size, what it shows, how it was reached and its
redactions; the reader task copies these into the README.

- [ ] **Step 1: Reach the screen with the rig**, as the task says.
  - The stub's tool names show what the session offers. If the screen does not draw, look in `<cc-bundle>` for what
    gates it: a setting, an env var, a config count or a flag.
  - Any of these the throwaway home, the env or the stub can set is a fake and allowed. Try once more with it.
  - Never answer a screen in a way that would act outside the rig: install software, open a page, or reach a host.
  - Leave each screen with Esc or Ctrl-C.
- [ ] **Step 2: If it still does not draw, build it from source.** Take only the screen's own strings, in the bytes'
  order, from the component around its needs-input line. Write down each string's offset. Lay it out as #5638's README
  "From source" layout says.
- [ ] **Step 3: Redact.**
  - Run `grep -l -E '/Users/|/private/|/home/|C:\\Users|sk-ant-|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}' <files>`.
    It must print nothing.
  - Then `npx vitest run src/engines/claude/fixtureRedaction.spec.ts`. Expected: PASS.
- [ ] **Step 4: Probe each file** and decide its outcome by the outcome rules.
- [ ] **Step 5: Commit the fixtures.**
- [ ] **Step 6: Report to the builder:**
  - the outcome and its evidence;
  - the probe's output;
  - whether the screen is drawn before the first prompt;
  - and for rule 4, the proposed kind, line and hold text.

#### Task 2: Teammate setup

- **Screen.** The iTerm2-or-tmux choice (`needs_it2_setup`, 81930541). Its notification is `Teammate setup needs
  your input` (81943670), and its summary `choose: install the iTerm2 integration or use tmux` (81943596). Its rows are
  `Install it2 now` (88133218), `Use tmux instead` (88133747) and `Don't open teammates for now` (88133763).
- **Reach.**
  - Set `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`.
  - Inside the pane, make Claude Code see iTerm2 and no tmux: unset `TMUX` and `TMUX_PANE`, and set
    `TERM_PROGRAM=iTerm.app`, `LC_TERMINAL=iTerm2` and a fake `ITERM_SESSION_ID`. No `it2` is on `PATH`.
  - The stub scripts the lead starting a teammate, as #5638's teammate capture did.
  - Never pick `Install it2 now`: it runs a package manager.
- **Files.** `teammate-setup-2.1.351-{100x30,80x24,60x20}.txt`.

#### Task 3: A teammate's network host

- **Screen.** `Waiting for leader to approve network access to` (81995864), in the teammate's own pane. #5638 did not
  reach it.
- **Reach.**
  - Use agent teams in tmux panes, the rig's own tmux.
  - Turn the sandbox on with auto-allow off.
  - The teammate runs a scripted `curl https://example.invalid`, as #5638's sandbox notice did.
  - Capture the teammate's pane, and the lead's pane at the same moment. The lead's pane decides rule 1: if the
    approval is answered there, and that pane reads as a permission prompt, the teammate's screen is not a wait.
- **Files.**
  - `teammate-network-host-2.1.351-{100x30,80x24,60x20}.txt`, or one 100×30 capture if it is not a wait.
  - The lead's pane at 100×30 as `teammate-network-host-lead-2.1.351-100x30.txt`.

#### Task 4: The session goal proposal

- **Screen.** `Claude proposed a session goal` (81942779). The dialog strings near 88141181 are `Claude proposes a
  goal`, `Set this goal`, `dismiss this proposal`, `Replace the goal` and `Claude continues with the current work while
  you decide.`
- **What gates it.** The model's goal tool (`set_goal`, 81323954), gated by `tengu_goal_proposal_available` (81323925).
- **Reach.**
  - The stub scripts that tool's `tool_use`.
  - If `stub.log` shows the tool is not offered, find what offers it. A value the stub or the env serves is a fake;
    the real service never is.
  - The task notes whether the turn goes on while the dialog shows ("continues with the current work"). That bears on
    rule 1.
- **Files.** `session-goal-proposal-2.1.351-{100x30,80x24,60x20}.txt`.

#### Task 5: Auto mode's setup review

- **Screen.** `Auto mode setup is ready for review` (81947196) and `Auto mode setup flagged some permission rules for
  review` (81942350): one screen. The review strings near 88134185 are `Review rules that skip checks`, `Pick which to
  remove`, `Remove selected` and `Remove them all`. The scan's own notice is near 88439155.
- **Reach.**
  - Auto mode, with a home whose settings hold allow rules.
  - The stub drafts the scan's proposal. The scan names a GitHub org, so `PATH` holds a `gh` stand-in that logs and
    fails; nothing reaches GitHub.
- **Files.** `auto-mode-setup-review-2.1.351-{100x30,80x24,60x20}.txt`.

#### Task 6: The offer to make auto mode the default

- **Screen.** `choose: make auto mode the default permission mode` (81944281), with its dialog near 88118469:
  - `Make auto mode your default permission mode?`
  - `Yes, set auto mode as my default permission mode` (88118513)
  - `Yes, use auto mode next time too` (88118356)
- **Reach.** Auto mode in a home whose config counts are seeded to the offer's condition, found in the binary.
- **Files.** `auto-mode-default-offer-2.1.351-{100x30,80x24,60x20}.txt`.

#### Task 7: Auto mode's classifier billing notice

- **Screen.** `Auto mode has a classifier billing notice to acknowledge` (81947428), with:
  - its summary `acknowledge the classifier billing notice (Enter continues in auto mode)` (81184430);
  - the turn states `Held at the classifier billing notice` (82385497) and `Cancelled at the classifier billing
    notice` (79989687).
- **Reach.** Auto mode, with the stub's answer to the safety check carrying whatever the binary shows raises the
  notice. If the notice depends on the account's billing state, which only the real service gives, build it from
  source.
- **Files.** `auto-mode-billing-notice-2.1.351-{100x30,80x24,60x20}.txt`, or `…-from-source.txt`.

### Task 8: From source: computer use and the cloud launch question

Both are from source by the spec's anti-goal: no fake reaches computer use without a real machine, nor a cloud session
without the cloud. No rig is needed.

**Files:** create `cli/src/engines/claude/__fixtures__/computer-use-approval-2.1.351-from-source.txt` and
`cli/src/engines/claude/__fixtures__/cloud-launch-question-2.1.351-from-source.txt`.

No behavior changes: one commit.

- **Computer use.**
  - `Claude wants to use your computer` (81947484), with its summary `choose: allow or deny the computer-use action`
    (81947517).
  - Find its dialog's own title, rows and footer. Start from the computer-use permission strings, such as
    `Allow for this session` (87903589).
- **The cloud launch question.**
  - `Your cloud session needs an answer before it can start` (81947283), key `cloud_launch_question` (81947337),
    summary `answer: a question before the cloud session starts` (81946892). Also the `claude -p --cloud` refusal at
    88664296.
  - Find whether the question is drawn in the local pane at all. If it is drawn, find its title and rows. If it is not
    (the person answers it in the cloud session's own view), it is rule 1.

- [ ] **Step 1: Read the strings** with Python `-I` over `<cc-bundle>`, and write down each one's offset.
- [ ] **Step 2: Build each fixture, redact, and probe it.** These are Tasks 2-7's Steps 2-4.
- [ ] **Step 3: Commit, and report as Tasks 2-7's Step 6 does.**

### Task 9: The wait-line parser

**Files:**
- Create: `cli/src/engines/waitingScreens/claudeWaitLines.ts`
- Create: `cli/src/engines/waitingScreens/claudeWaitLines.spec.ts`
- Create: `cli/src/engines/claude/__fixtures__/binary-runs-2.1.351.txt`. It holds real excerpts, one printable run
  slice a line, each written as `<offset> <text>`.
- Modify: `cli/src/engines/claude/__fixtures__/README.md` (a row for the excerpts file, under "From source (#5640)")

**Interfaces:**
- **Produces**, for Task 10:
  - `printableRuns(bytes: Uint8Array): string[]`: maximal runs of at least 12 printable characters. A printable
    character is ASCII `0x20-0x7E`, or a whole UTF-8 sequence for a code point from U+00A0 up. Anything else ends a run.
  - `claudeWaitLines(runs: readonly string[]): string[]`: the wait lines, each once, in first-seen order.
  - `claudeBinarySources(bytes: Uint8Array, version: string): Source[]`: one source per line. Its `id` is `need:`
    and the first 8 hex of the line's sha256, its `where` is `claude-code-linux-x64@<version> binary`, and its `text`
    is the line. It has no `version` field, so the check reads a source's version from the snapshots, as for Codex
    (`verify.ts`).
- **Pure.** No I/O. The file's top comment says it is the heuristic the spec describes, fixed on 2.1.351.

**The rules.** They are fixed on `<cc-bundle>` while planning, and found the eleven lines of the eight screens below
and the five other baseline waits, 47 lines in all. If a simpler rule keeps every expectation of the spec, use it,
and say so in the doc comment.
- **Where a string starts** in a run:
  - the run's start;
  - a capital `A-Z` directly after a lowercase letter, a digit or a closing mark (`. ? ! : ) ] } " ' ’ ”`). Never
    after a lone `i` or `e` that begins a word (`iTerm2`);
  - a `/` or `(` directly after a letter and before a lowercase letter (`plan/ship`, `now(file`);
  - the words `choose: `, `confirm: ` and `answer: `;
  - a flag name `tengu_` or `bot_protected_tengu_`.
- **Shapes with a fixed tail.**
  - The tails: `needs your input|answer|approval|review`, `needs an answer before it can start`, `is ready for review`,
    `for review`, `to acknowledge`, `requires confirmation`.
  - The line runs from a string start to the tail's end.
  - The tail must be followed by the run's end, or directly by a letter, digit, `/` or `:` (the next string, glued).
    A space or punctuation after it means prose.
- **Open shapes.**
  - The heads: `Claude wants to `, `Claude proposed `, `Waiting for <word> to approve `, `choose: `, `confirm: `.
  - A head starts at a string start or after a space, and runs to the next string start.
  - `Waiting for … to approve …` ends, past its head, after the first ` to` or ` for` that a space and a capital
    follow: its template's gap (`… network access to` then ` Network Access`).
  - A glued identifier on the last word (a run joined by `_`, `-` or `:`, as `modepeer_inbound_approval`) is cut. The
    last word keeps its longest prefix that the given runs hold as a whole word elsewhere.
- **Length.** At most 80 characters from the line's start to its end.

- [ ] **Step 1: Write the excerpts file.**
  - Take a slice of about 120 bytes either side of each line below, from its run in `<cc-bundle>`, plus the
    negative cases' runs.
  - Include one run where each glued line's last word (`mode`, `now`, `action`) stands alone.
  - It must pass `fixtureRedaction.spec.ts`: trim a slice that holds an email or a path.
- [ ] **Step 2: Write the failing spec.**
  - **`it('finds each wait line of the eight screens #5640 closes, as its own text (#5640)')`.** `claudeWaitLines`
    over the file's runs holds each of these, and `claudeBinarySources(…, '2.1.351')` gives these ids:

    | Id | Line |
    |---|---|
    | `need:214286fc` | `Teammate setup needs your input` |
    | `need:89b3a104` | `choose: install the iTerm2 integration or use tmux` |
    | `need:00091cac` | `Claude proposed a session goal` |
    | `need:66e479fa` | `Claude wants to use your computer` |
    | `need:86fc7742` | `choose: allow or deny the computer-use action` |
    | `need:bc5985b1` | `Waiting for leader to approve network access to` |
    | `need:23ea736e` | `Your cloud session needs an answer before it can start` |
    | `need:8f5c567e` | `Auto mode setup is ready for review` |
    | `need:0c74d64a` | `Auto mode setup flagged some permission rules for review` |
    | `need:5890aa6b` | `choose: make auto mode the default permission mode` |
    | `need:5be4ad3a` | `Auto mode has a classifier billing notice to acknowledge` |

  - **`it('finds the other waits the 2.1.351 binary raises')`.**
    - `A message from another session needs your approval`
    - `A hook run for this remote session requires confirmation`
    - `choose: run ultraplan in the cloud`
    - `choose: turn computer use on, turn it off, or not now`
    - `choose: turn on Remote Control and send, or not now`
  - **`it('ends a line glued to its neighbour where its own text ends')`.** One case each:
    - a flag (`…session goalbot_protected_tengu_sorted_giraffe`);
    - a key after a fixed tail (`…it can startcloud_launch_question`);
    - a key after an open line (`…permission modepeer_inbound_approval`);
    - kebab text (`…computer-use actionforget-saved-use-case`);
    - a `(` (`…or not now(file family: no shell tool)`);
    - lowercase prose (`…ready for reviewholds a letter…`);
    - `iTerm2` kept whole (`choose: install the iTerm2 integration or use tmux`).
  - **`it('finds no line in prose that only contains a shape')`.**
    - `An action was declined earlier, so this save needs your approval too.` gives none.
    - `This terminal is too short. Make it taller to choose Yes, or choose No.` gives none.
    - A line longer than 80 characters with a fixed tail gives none.
  - **`it('reads printable runs of 12 or more, whole UTF-8 only')`.** A run ends at `0x00`, `0x01`, a C1 control and
    a broken UTF-8 sequence. `’` stays in a run, and a run of 11 characters is dropped.
- [ ] **Step 3: Run `npx vitest run src/engines/waitingScreens/claudeWaitLines.spec.ts`.** Expected: FAIL (no module).
- [ ] **Step 4: Commit the red spec and the excerpts.**
- [ ] **Step 5: Implement the three functions.** Skip a run that holds no shape's words before splitting it, so the
  whole binary reads fast.
- [ ] **Step 6: Run Step 3's command.** Expected: PASS.
  - Then run `claudeBinarySources` once over `<cc-bundle>` with `npx tsx`. Report its time and peak RSS (target:
    under 30 s and 2 GB) and the lines it finds.
- [ ] **Step 7: Add the README row and commit.**

### Task 10: The lister's second source

**Files:**
- Modify: `cli/scripts/list-waiting-screens.ts`
- Create: `cli/src/engines/waitingScreens/lister.spec.ts`
- Modify: `cli/src/engines/waitingScreens/claudeSources.ts` (its top comment: the CHANGELOG is no longer the only
  source)
- Modify: `cli/src/engines/claude/__fixtures__/screen-sources-2.1.351.json` (regenerated, never edited by hand)
- Modify: `cli/src/engines/waitingScreens/claude.ts` (the eight entries' `sources`)
- Modify: `docs/engines.md` ("Verifying a new Claude Code or Codex version", step 1)

**Interfaces:**
- **Consumes:** `claudeBinarySources(bytes, version)` (Task 9).
- **Produces:** in the script,
  `export type Run = (command: string, args: readonly string[], timeoutMs: number) => string` and
  `export function fetchClaudeBinary(version: string, dir: string, run?: Run, maxBytes?: number): { ref: string; file: string }`.
  - The default `run` is `execFileSync`, with piped stdio, a 4 MiB `maxBuffer`, `GIT_TERMINAL_PROMPT=0`, and npm's
    audit, fund and update notifier off.
  - The default `maxBytes` is 512 MiB.
  - `main` runs only when the script is the entry point
    (`import.meta.url === pathToFileURL(process.argv[1] ?? '').href`), so the spec can import it.

**What `fetchClaudeBinary` does, in order:**
1. It runs `npm pack @anthropic-ai/claude-code-linux-x64@<version> --json --ignore-scripts --pack-destination <dir>
   --cache <dir>/npm-cache`, in `<dir>`, bounded at 600 000 ms. The cache sits inside the run's folder, so nothing of
   the package stays behind.
2. It reads npm's JSON. It throws unless the JSON names exactly one `.tgz` file and its `integrity`.
3. It runs `tar -xzf <dir>/<file> -C <dir> package/claude`, bounded at 120 000 ms.
4. It checks `lstat` of `<dir>/package/claude`: a regular file no larger than `maxBytes`, else it throws.

Each throw names its step. The `ref` is `@anthropic-ai/claude-code-linux-x64@<version> <integrity>`.

**`main` for Claude Code:**
- The vendor ref is `<the CHANGELOG ref> + <the binary's ref>`.
- The sources are the CHANGELOG's, then `claudeBinarySources(readFileSync(file), version)`.
- The temp folder and its removal by exact path stay as they are. Codex is unchanged.

- [ ] **Step 1: Write the failing tests.**
  - **`lister.spec.ts`.** Each case uses a temp folder and a fake `run` that records its calls.
    - `it('fetches the fixed Linux x64 package of the version and unpacks only its binary (#5640)')`.
      - The fake npm answers `[{"filename":"p.tgz","integrity":"sha512-abc"}]`.
      - The fake tar writes `package/claude` holding `\0Teammate setup needs your input\0`.
      - Expect the two calls above, exactly, each with its timeout.
      - Expect `ref === '@anthropic-ai/claude-code-linux-x64@2.1.351 sha512-abc'`.
      - `claudeBinarySources` over the file gives `need:214286fc`.
    - `it.each` of the failures, each throwing an error that names its step:
      - npm throws;
      - npm's JSON names no tarball;
      - tar leaves no `package/claude`;
      - it is a symlink or a folder;
      - it is larger than `maxBytes` (passed small).
  - **`waitingScreens/claude.ts`.** Add to each entry's `sources` the `need:` ids of its own lines (Task 9's table):
    - `teammate-setup`: `need:214286fc` and `need:89b3a104`;
    - `session-goal-proposal`: `need:00091cac`;
    - `computer-use-approval`: `need:66e479fa` and `need:86fc7742`;
    - `teammate-network-host`: `need:bc5985b1`;
    - `cloud-launch-question`: `need:23ea736e`;
    - `auto-mode-setup-review`: `need:8f5c567e` and `need:0c74d64a`;
    - `auto-mode-default-offer`: `need:5890aa6b`;
    - `auto-mode-billing-notice`: `need:5be4ad3a`.
- [ ] **Step 2: Run `npx vitest run src/engines/waitingScreens`.** Expected: FAIL.
  - `lister.spec.ts` fails: no `fetchClaudeBinary`.
  - `claude.spec.ts` names each `source need:… is in no claude snapshot`.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Implement `fetchClaudeBinary` and the guarded `main`.**
  - Update the script's header: it needs `git`, `npm` and `tar`. For Claude Code it also downloads the binary of the
    fixed package, about 317 MB unpacked, into the same temp folder.
  - Make the same change in `docs/engines.md` step 1.
  - Update `claudeSources.ts`'s top comment.
- [ ] **Step 5: Re-run the baseline.** From `<main>/cli`, run `npx tsx scripts/list-waiting-screens.ts claude
  2.1.351`.
  - Expected: `wrote …screen-sources-2.1.351.json: N sources`.
  - `git diff` shows the CHANGELOG sources unchanged, the vendor ref extended, and `need:` sources added: the eleven
    ids above among them.
  - If an id differs because the Linux binary glues a line differently, fix the parser and Task 9's spec, never the
    ledger alone.
  - Afterwards, `find "${TMPDIR:?}" -maxdepth 1 -name 'waiting-screens-*'` prints nothing.
- [ ] **Step 6: Run Step 2's command.** Expected: PASS.
- [ ] **Step 7: Commit.**
- [ ] **Step 8: Report** the baseline's other `need:` lines for the final report: the five other baseline waits, and
  the rest. They stay grandfathered.

### Task 11: `beforeConversation`

**Files:**
- Modify: `cli/src/engines/facets/screen.ts:101-113` (`ScreenReading`)
- Modify: `cli/src/engines/kit/screen.ts:14-38` (the set, and `assembleScreen`)
- Modify: `cli/src/engines/worker/screenProtocol.ts:80-96` (`screenReading`)
- Modify: `cli/src/core/agents/close.ts:101`, `cli/src/core/main.ts:3012`
- Test: `cli/src/engines/worker/screenRequests.spec.ts`, `cli/src/core/agents/close.spec.ts:72-78`,
  `cli/src/lib/closeAgentService.spec.ts` (beside the test at line 695), `cli/src/lib/purgeAtFolderTrust.spec.ts`
- Comments only (Open question 1): `cli/src/lib/closeAgentService.ts:144-145`, `cli/src/lib/purgeAgentService.ts:271`,
  `cli/src/core/agents/lifecycle.ts:38`

**Interfaces:**
- **`ScreenReading`.** It gains `beforeConversation?: boolean`, documented as: present, and `true`, only beside a
  dialog of a kind the engine draws before it takes a first prompt (#5640). It is absent otherwise, as `queued` is,
  so no golden or whole-reading expectation moves.
- **The set.** `kit/screen.ts` gains
  `export const BEFORE_CONVERSATION: ReadonlySet<PersonDialog> = new Set(['trust', 'bypass', 'api_key', 'org_settings', 'renderer'])`.
  Its comment gives each kind's evidence:
  - `trust`: the folder's, a `.mcp.json`'s and external imports' captures, each at a fresh folder's launch, and Codex's
    trust at its launch;
  - `bypass`: `bypass-warning-2.1.351-*`, `--dangerously-skip-permissions` in a home that never accepted it;
  - `api_key`: `apikey-approve-2.1.351-*`, at the launch;
  - `org_settings`: Claude Code's 2.1.339 CHANGELOG, "the question about your organization's managed settings at
    startup";
  - `renderer`: `fullscreen-offer-2.1.351-*`, a home's first start past its launch dialogs.

  `assembleScreen` adds `beforeConversation: true` when `dialog` is in the set.
- **The protocol.** It accepts the field only as `true`, and only beside a non-null `dialog`. That way no question can
  sit beside it, by the existing rule.
- **The core.** `core/agents/close.ts` gains
  `export async function showsBeforeConversation(readScreen: ScreenReader, captureTerminal: ClosingDeps['captureTerminal'], s: RegisteredSession): Promise<boolean>`.
  It returns `(await readScreen(s, await captureTerminal(s.agentId, 80)))?.beforeConversation === true`. Its comment
  says: one test for the close and the delete, and no kind named in the core.
  - `atStartupQuestion` in `close.ts` calls it.
  - `atFolderTrust` in `main.ts` calls it, with `screens.read`. `main.ts` already imports from `./agents/close.js`.

- [ ] **Step 1: Write the failing tests.**
  - **`screenRequests.spec.ts`.**
    - `it('names a dialog drawn before any conversation from its kind alone (#5640)')`.
      - For each kind in the set, `assembleScreen('claude', '', pane, null, k).beforeConversation` is `true`.
      - For `account`, `sign_in`, `update`, `model`, `held_message`, `mcp_input`, `resume`, `credits` and `auto_mode`
        it is `undefined`.
      - It is `undefined` too with a question on screen.
    - `it('accepts beforeConversation only as true, beside a dialog (#5640)')`.
      - The bypass capture's reading is accepted.
      - Refused: that reading with `false` or `'yes'`; `answer` (no dialog) with `true`.
  - **`close.spec.ts`.** Replace the test at :72-78 with two `it.each` tables through `close.atStartupQuestion`.
    - **True:**
      - `trust-2.1.351-100x30.txt`;
      - `mcp-approve-one-2.1.351-100x30.txt`;
      - `claudemd-external-imports-2.1.351-100x30.txt`;
      - `bypass-warning-2.1.351-100x30.txt`;
      - `apikey-approve-2.1.351-100x30.txt`;
      - `org-settings-2.1.351-from-source.txt`;
      - `fullscreen-offer-2.1.351-100x30.txt`;
      - `TAKEOVER.CLAUDE_TRUST_PROMPT`;
      - `TAKEOVER.CODEX_TRUST_PROMPT`, on a Codex row.
    - **False:**
      - `cross-session-held-2.1.351-100x30.txt`;
      - `mcp-elicitation-form-2.1.351-100x30.txt`;
      - `auto-mode-cant-check-2.1.351-100x30.txt`;
      - `resume-2.1.351-from-source.txt`;
      - `credits-2.1.351-from-source.txt`;
      - `account-2.1.351-from-source.txt`;
      - `question-2opt-2.1.339-60x13.txt`;
      - `'screen'`.
  - **`closeAgentService.spec.ts`.**
    - `it.each` over one capture of each kind in the set:
      `'past its start, held at %s, is closed now without one (#5640)'`.
      - Shape it as the test at :695.
      - Its `atStartupQuestion` is
        `s => showsBeforeConversation(readInlineScreen, async () => fixture, s)`.
    - Add the held-message capture as the case that is refused (`IDENTITY_UNAVAILABLE`).
  - **`purgeAtFolderTrust.spec.ts`.**
    - `it('deletes at once an unused Claude Code chat held at its bypass warning, read from its pane (#5640)')`.
      - The row has `engine: 'claude'`.
      - Its `atFolderTrust` is `s => showsBeforeConversation(readInlineScreen, async () => bypass, s)`.
      - It is deleted.
    - `it('does not delete at once a chat with a turn held at the same warning (#5640)')`.
      - The same row with `boundAt: 7`.
      - It is refused (`IDENTITY_UNAVAILABLE`), and `kill` is not called.
- [ ] **Step 2: Run the four specs** with `npx vitest run src/engines/worker/screenRequests.spec.ts
  src/core/agents/close.spec.ts src/lib/closeAgentService.spec.ts src/lib/purgeAtFolderTrust.spec.ts`.
  - Expected: FAIL. There is no `showsBeforeConversation`, the readings carry no flag, and bypass is read as no
    startup question.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Implement the interfaces above.**
  - The doc comments named under Files say "a screen its engine draws before any conversation" in place of the
    folder's trust.
- [ ] **Step 5: Run Step 2's command, plus `src/engines src/lib/messageHold.spec.ts src/core/engines/screens.spec.ts
  src/lib/purgeAgentService*.spec.ts`.** Expected: PASS.
  - Then run `npx tsx scripts/gen-core-specs.ts`.
  - `git diff --exit-code src/architecture.coreFiles.txt` must pass.
- [ ] **Step 6: Commit.**

### Task 12: New dialog kinds (only if Tasks 2-8 name one)

Skip it when no report names rule 4 with a new kind. Then Tasks 13 and 18 are skipped too.

**Files:** as #5638's Task 1, for each new kind:
- `cli/src/engines/facets/screen.ts` (`PaneTakeover`, `PersonDialog`, `MessageHold`)
- `cli/src/engines/kit/screen.ts` (`HOLDS`, `PERSON_DIALOGS`; `BEFORE_CONVERSATION` only for a kind its report shows
  drawn before the first prompt)
- `cli/src/engines/worker/screenProtocol.ts` (`HOLDS`, `DIALOGS`)
- `cli/src/lib/messageHolds.ts`
- `cli/src/cable/dialogLines.ts`
- `cli/src/lib/dialUsageContract.ts`, and its byte-identical copy `backend/src/types/dialUsage.ts`
- `docs/cli.md` (the `needs you · <line>` list)
- `docs/product-measurement.md` (the `dial_needs_dialog_<kind>` row)
- Test:
  - `cli/src/cable/dialogLines.spec.ts`
  - `cli/src/lib/dialUsageContract.spec.ts`
  - `cli/src/lib/messageHold.spec.ts`
  - `cli/src/engines/worker/screenRequests.spec.ts`
  - `cli/src/cable/paneDelivery.spec.ts`
  - `backend/src/routes/productUsage.test.ts`
  - for a before-conversation kind, a row in each of Task 11's `close.spec.ts` and `closeAgentService.spec.ts` tables

**Interfaces:** each new kind `k` goes, after `renderer`, into:
- `PersonDialog`, `PaneTakeover`, `DIAL_NEEDS_DIALOG_KINDS`, `DIALOG_LINES` and the worker's `DIALOGS`;
- the hold `${k}_open` in `MessageHold` and the worker's `HOLDS`.

The words are the leader's, from the brief.

- [ ] **Step 1: Write the failing tests.** Mirror #5638's Task 1 Step 1, for the new kinds only.
- [ ] **Step 2: Run them.** In `cli/`: `npx vitest run src/cable/dialogLines.spec.ts src/lib/dialUsageContract.spec.ts
  src/lib/messageHold.spec.ts src/engines/worker/screenRequests.spec.ts src/cable/paneDelivery.spec.ts`. In
  `backend/`: `npm test -- src/routes/productUsage.test.ts`. Expected: FAIL.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Add the kinds.**
  - Copy `dialUsageContract.ts` over the backend's file byte for byte.
  - `docs/product-measurement.md` says what each new count counts, and that an older backend drops the name alone
    (`withoutUnknownCounters`) until it deploys.
- [ ] **Step 5: Run Step 2's commands, plus these.** Expected: PASS.
  - In `backend/`: `npm test -- src/types/dialUsage.test.ts`.
  - In `cli/`: `npm run typecheck` and `npx tsx scripts/gen-core-specs.ts`.
- [ ] **Step 6: Commit.**

### Task 13: The Desktop's lines (only with Task 12)

**Files:**
- Modify: `desktop/lib/state/pending_question.dart` (`dialogLines`)
- Test: `desktop/test/pending_question_test.dart`

**Flutter test need:** the change adds table entries, read by code that already draws a dialog's Needs you.
`desktop/test/dialog_needs_you_test.dart` already clicks through that path, and the parity test pins the words. So no
new click-through test is needed. The design doc and its gallery are unchanged: no UI element is new.

- [ ] **Step 1: Raise the parity test's count by the new kinds.** Add one wait whose `dialog` is a new kind, with its
  line.
- [ ] **Step 2: Run `flutter test test/pending_question_test.dart`.** Expected: FAIL.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Add the entries word for word.**
- [ ] **Step 5: Run `flutter test test/pending_question_test.dart test/dialog_needs_you_test.dart
  test/notification_parity_test.dart`.** Expected: PASS.
- [ ] **Step 6: Commit.**

### Tasks 14-17: Readers

Each reader task closes its screens' ledger entries by their reports' outcomes, the same way.

**Files** (each task):
- Modify: `cli/src/engines/waitingScreens/claude.ts` (its entries' `outcome`)
- Modify: `cli/src/engines/claude/__fixtures__/README.md`
  - "Screens that wait": one row per screen.
  - A "Not a wait" paragraph for each such screen.
  - Rows in "Claude Code 2.1.351 captures (#5640)" or "From source (#5640)", from the capture task's commit body.
- Modify, only as the outcome needs:
  - `cli/src/engines/claude/screen.ts`;
  - `cli/src/engines/claude/waitingDialogs.spec.ts` (`SCREENS` or `FROM_SOURCE`, for a dialog);
  - `cli/src/engines/claude/dialogCaptures.spec.ts` (for a question, a permission prompt or not a wait);
  - `cli/src/engines/claude/draftDialogWords.spec.ts` (`WAIT_LINES`, for a new or changed `takeover()` check).

**The ledger outcome per rule:**
- Rule 1: `{ notAWait: '<reason>' }`.
- Rules 2-4: `{ read: <kind>, captures: sizes('<id>', '2.1.351', SHAPES) }`.
- From source: `{ read: <kind>, fromSource: '<the binary's strings (#5640)>', captures: [fromSource('<id>')] }`.

The task that closes the last `open: '#5640'` entry also removes the comment above them (`Waits #5622 found … #5640
reads them`).

- [ ] **Step 1: Write the failing tests.**
  - Change the entries' outcomes first.
  - Add the spec rows:
    - **Rules 2 and 3:** a describe in `dialogCaptures.spec.ts` per screen pins its title, its row labels and its hold
      (`question_open` or `permission_open`).
    - **Rule 4:** `SCREENS` rows, and two of the screen's own lines in `WAIT_LINES`.
    - **Rule 1:** the capture reads `{ dialog: null, question: null }`, with the hold its report shows, as the
      sandbox notice's case does.
- [ ] **Step 2: Run `npx vitest run src/engines/waitingScreens/claude.spec.ts src/engines/claude`.**
  - Expected: FAIL for rules 3 and 4: `capture … does not read as <kind>`, and the new spec rows.
  - Rules 1 and 2 already pass: they pin what reads right today, so the task is one commit (skip Steps 3-5).
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Fix the reader.**
  - **A dialog:** a `takeover()` check by any two of its own lines, title first, as #5638's readers are. A row pattern
    allows `❯` and a number, and is anchored at both ends. A body or title pattern is anchored at its start.
  - **A question or permission:** the smallest change in the question path that reads its rows.
  - Each comment names the screen, 2.1.351 and #5640, and for a fixture from source its offsets.
- [ ] **Step 5: Run Step 2's command, plus `src/lib/messageHold.spec.ts src/lib/questionController.spec.ts
  src/engines/otherScreens.golden.spec.ts`.**
  - Expected: PASS.
  - A golden that changes is a finding to report, never re-recorded silently.
- [ ] **Step 6: Commit.**

| Task | Screens | Its own notes |
|---|---|---|
| 14 | `teammate-setup`, `teammate-network-host` | If the network host is not a wait, the reason names the lead's pane and its capture. That pane's reading is pinned beside it |
| 15 | `session-goal-proposal` | If the turn goes on while it shows, rule 1 still needs the composer ready. A dialog that holds the composer while the turn runs is a wait |
| 16 | `auto-mode-setup-review`, `auto-mode-default-offer`, `auto-mode-billing-notice` | `auto_mode` (`Stay in auto mode?`) is reused only where that line reads true, such as the billing notice's "Enter continues in auto mode" |
| 17 | `computer-use-approval`, `cloud-launch-question` | From source. For a cloud question drawn as a dialog before the first prompt, Task 12 added it to `BEFORE_CONVERSATION` |

### Task 18: The fake engine and the dial e2e (only with Task 12)

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`. Add a directive `!<kind>` beside `!bypass`: its header comment, a
  constant reading its 80×24 capture or its from-source fixture, `drawDialog`, its key handling, and the directive.
- Modify: `cli/e2e/dialNeeds.e2e.ts` (one case beside #5638's "a pane's dialog is a row" case)

**Interfaces:**
- **Consumes:** Task 12's line, and the reader task's reader.
- **Produces:** the directive `!<kind>`.
  - It draws the fixture's lines from its last rule down, 2 s into the turn, SGR kept.
  - Esc closes it, and the turn ends `(<kind> declined)`.

For more than one new kind, the e2e takes one; the readers' specs cover the rest.

- [ ] **Step 1: Write the failing case**
  `it('a pane\'s <kind> dialog is a row in Harness\'s own line, gone once its screen goes (#5640)')`, shaped as
  #5638's.
  - The row's `text` is the new line, with `kind: 'pane'` and one `ring`.
  - Esc removes the row.
  - No dial message and no daemon log line holds the screen's title.
- [ ] **Step 2: Run `HARNESS_TEST_WORKERS=4 npm run test:e2e -- e2e/dialNeeds.e2e.ts -t "<kind> dialog is a row"`.**
  Expected: FAIL: the fake echoes the directive, and no row comes.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Add the directive.**
- [ ] **Step 5: Run Step 2's command, and `npm run typecheck`.** Expected: PASS.
- [ ] **Step 6: Commit.**

## Verification

Every check runs on the final head on the **Mac Studio**, with `HARNESS_TEST_WORKERS=4`.

1. **The cli-core receipt.** Run `npm run test:core` in `<main>/cli`. Its receipt goes in the PR body before it is
   pushed for Ready.
   - It is the one local gate. `python3 scripts/local-checks.py --list` with every path the tasks name, the new kinds'
     paths included, printed only
     `{ "cli-core": { "command": "npm run test:core", "cwd": "cli", "platform": "macos" } }`.
   - Run the same `--list` again on the branch's real changed paths (`git diff --name-only origin/main...`). Run any
     other gate it prints.
2. **The lister for real at 2.1.351, twice.** From `<main>/cli`, run
   `npx tsx scripts/list-waiting-screens.ts claude 2.1.351` twice.
   - It runs against the public GitHub CHANGELOG and npm registry: no account, nothing of a person's.
   - After the first run the snapshot equals the committed one, and after the second it is the same again:
     `git diff --exit-code src/engines/claude/__fixtures__/screen-sources-2.1.351.json`.
   - After each run, `find "${TMPDIR:?}" -maxdepth 1 -name 'waiting-screens-*'` prints nothing.
   - The snapshot holds Task 9's eleven ids.
   - `npx vitest run src/engines/waitingScreens` passes.
3. **The dial e2e for one new kind** (only with Task 18):
   `cd cli && npm run test:e2e -- e2e/dialNeeds.e2e.ts -t "<kind> dialog is a row"`.
   - It runs against the e2e harness's in-memory fake backend; no account is involved.
   - What a person would see: a `needs` dial shows one row with the new line, which rings once and is gone once Esc
     closes the screen.
4. **The full CLI end to end, by hand on GitHub.** A tester runs **Actions → CLI end to end → Run workflow** on the
   branch, once, after the PR is Ready. Task 11 changes when the core closes or deletes every unused Claude Code or
   Codex chat, a flow beyond the PR's own e2e files.

**PR CI runs, by the paths changed** (`scripts/ci-plan.py`):
- `linux-e2e` runs `dialNeeds.e2e.ts` when Task 18 changes it.
- The `twoAccounts.spike` canary runs for `cli/e2e/harness/`.

**No check with a real Claude Code is needed.** The readers are proven on 2.1.351 captures and from-source fixtures.
Past the reader, the pipeline is #5479's and #5622's, and does not depend on the kind.

**Checks PR CI does not run, against this branch:**

| Check | Applies? | Why |
|---|---|---|
| CLI coverage gates | `test:core` only | Core-listed files change (Task 11, and Task 12 if it runs); no other gate's files do |
| Serial, PTY, process images | none | No serial, shell-startup or image code |
| Full CLI end to end | yes, one run by hand | Check 4 |
| Codex hook trust | none | No Codex plugin hook or its install changes |
| Guest harness | none | No guest code |
| Desktop on macOS, native window | none | `pending_question.dart` is not macOS code; PR CI runs the Desktop tests |
| VS Code extension, Harness Device, TUI, browser, OS | none | Not touched |

**Pull request notes:**
- **Backend.** Only with a new kind. There is no backend-first deploy: an older backend keeps each report and drops the
  unknown `dial_needs_dialog_*` names (`withoutUnknownCounters`).
- **Platforms.** macOS, Linux and Windows. The readers and the parser read text. The lister runs on macOS and Linux and
  reads the Linux x64 binary.

**Found, not done** (for the final report):
- **Other baseline waits the new source shows**, grandfathered and not read here:
  - `choose: turn computer use on, turn it off, or not now`
  - `choose: run ultraplan in the cloud`
  - `choose: turn on Remote Control and send, or not now`
  - `A message from another session needs your approval`
  - `A hook run for this remote session requires confirmation`

  Also any other line Task 10 reports.
- **More screens at the launch.** `sign_in`, and Codex's `update` and `model`, are drawn at a launch too. They are not
  in `BEFORE_CONVERSATION`: they are not among the spec's candidates, and no task here gathers their evidence.

## Open questions

None. Leader01, 2026-12-17, on the plan: go. Task 11 keeps the three comment fixes in core-listed files
(`lib/closeAgentService.ts`, `lib/purgeAgentService.ts`, `core/agents/lifecycle.ts`; comments only). Task 12 starts
only after the leader approves each new kind's dial line. The assumptions from #5638 are re-checked once it merges.
