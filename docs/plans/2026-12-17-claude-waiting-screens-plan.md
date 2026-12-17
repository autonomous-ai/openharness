# Claude Code: read the screens that wait on the person (#5622) Implementation Plan

> **For agentic workers:** follow docs/joining/phases.md phase 3 to implement this plan task by task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Claude Code 2.1.351 screen that waits on the person rings Needs you as a dialog of its own kind, the
sandbox network notice stops ringing, and every `agent_needs_input` outside a pane rings.

**Architecture:**
- Nine new `PersonDialog` kinds, ten if Task 0 finds the stale reset's second line, go through the #5479 pipeline
  unchanged: the Claude reader names a kind on the reading, the core announces a code, and the devices, `agentClient`
  and the Desktop map it to a fixed line.
- The readers are `takeover()` checks in `cli/src/engines/claude/screen.ts`, each matched by two or more of the
  screen's own lines below the prompt box.
- The hook change is in `cli/hook/notify.mjs` and the Claude hook contract. The contract now rewrites an installed
  block whose matcher an earlier release wrote, so the new matcher reaches existing installs.

**Tech Stack:** TypeScript (cli/, backend/), vitest, Flutter (desktop/). No new dependency.

**Spec:** `docs/plans/2026-12-17-claude-waiting-screens-design.md`. Read it, and its table, before any task.

## Global Constraints

- **Base and branch.** Base `3bbb8ea851`, branch `feat/5622-claude-waiting-screens`. Line numbers below are the
  base's.
- **Paths.** Three folders are named by placeholder, and every brief gives their real paths. This plan is committed,
  so it names no one's home.
  - `<main>`: the item's main checkout.
  - `<recon>`: the builder's 2.1.351 recon folder, holding `captures/` and `REPORT.md`.
  - `<cc>`: the unpacked 2.1.351 package, holding `bin/package/claude` and `strings.txt`.
- **Version.** Fixtures are Claude Code 2.1.351. Capture names: `<screen>-2.1.351-<cols>x<rows>.txt`. From-source
  names: `<screen>-2.1.351-from-source.txt`.
- **Captures to copy.** Take them from `<recon>/captures/` into `cli/src/engines/claude/__fixtures__/`, byte for byte,
  with one exception: in the three `cross-session-held-*` files, write the pid `27966` as `<pid>`. Both are five
  columns wide, so no line moves. The `uds:/tmp/cc-socks/` path stays.
  - After copying, check every copied file. The command must print nothing:
    `grep -l -E '/Users/|/private/|/home/|C:\\Users|sk-ant-|27966|[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}' <files>`.
    Task 3's test makes the same check permanent.
  - Never land `auto-continue-armed-*` or `mcp-signin-browser-waiting-*`: neither is in the spec's table.
- **Vendor strings** for the from-source screens:
  - the binary: `<cc>/bin/package/claude` (`@anthropic-ai/claude-code-darwin-arm64@2.1.351`);
  - the string list: `<cc>/strings.txt`;
  - the recon notes: `<recon>/REPORT.md`.

  Offsets below are byte offsets into the binary. Read them with Python `-I`.
- **The new kinds.** Nine are certain. `limit_reset` is added only if Task 0 finds a second line of its own for the
  stale reset; then it takes its place after `credits` in every list. Nothing adds it and later removes it.
  - Counts below are written for nine new kinds: fourteen dialog kinds in all. With `limit_reset`, read ten and
    fifteen.
  - Task 0's answer reaches Tasks 1, 2, 6 and 12 in their briefs.
- **Words.**
  - The lines are exactly the spec's:
    - `bypass`: `Allow bypass mode?`
    - `api_key`: `Use this API key?`
    - `org_settings`: `Approve org settings?`
    - `held_message`: `Deliver a held message?`
    - `mcp_input`: `Answer an MCP server`
    - `resume`: `Resume this conversation?`
    - `credits`: `Use usage credits?`
    - `limit_reset`: `Continue after reset` (only with Task 0's line)
    - `auto_mode`: `Stay in auto mode?`
    - `renderer`: `Try fullscreen?`
  - Hold names are `<kind>_open`. Hold texts are in Task 1; the reviewer checks them and the lines against
    `docs/naming-system.md`.
  - No screen word may reach a reading, frame, log line or measure. That covers an account, a key, a server name, a
    message body and a model name. Only the code travels.
- **One banned name.** The brief names one host product that must appear in no file, code comment, test name or
  commit message. That includes fixtures and the README.
- **The core.**
  - No new core file: `cli/src/architecture.coreFiles.txt` stays unchanged.
  - These core-listed files change: `engines/kit/screen.ts`, `engines/worker/screenProtocol.ts`,
    `lib/messageHolds.ts`, `engines/kit/questionPane.ts` and `engines/claude/hookContract.ts`.
  - Every new line in them is covered by a spec already in `cli/src/architecture.coreSpecs.txt`. Their uncovered
    counts in `cli/coverage-baseline.core.json` only shrink.
  - When a task adds a spec or changes a core-listed spec's imports, run `npx tsx scripts/gen-core-specs.ts` in
    `cli/`. Commit its output if it changed.
- **This machine (MacbookPro): nothing may spawn `codex`.** A climb is running.
  - Fine here: targeted `npx vitest run <files>` in `cli/`, `npm run typecheck`, the backend specs, and `flutter test`.
  - Never here:
    - `npm run test:core`. The leader runs it on the Mac Studio, on the final head (Verification).
    - any `npm run test:e2e`. The e2e harness writes a `codex` stand-in into every isolated daemon's `bin`
      (`cli/e2e/harness/daemon.ts:416-419`), and a dial's setup pass runs that stand-in's `--version`
      (`cli/src/cable/dialCodexPluginSetup.ts:622-628`). Task 11's red and green runs are on the Mac Studio, after
      asking the leader.
- **Setup.**
  - Use Node 24 (`.node-version`: 24.22.3).
  - `cli/node_modules` is already cloned in the main checkout. Clone it into a task's worktree with
    `cp -c -R`, and do the same for `backend/node_modules` from the clone when its lockfile matches.
  - Run `flutter pub get` in `desktop/` for Task 2.
- **Code style.** No semicolons, single quotes, 2 spaces. Comments say why and name #5622.
- **Platforms.** macOS, Linux and Windows. The readers parse text. On Windows the box is `>`, which `claudeBoxBottom`
  already finds. `notify.mjs` runs everywhere.

## What the 2.1.351 captures read as today (base)

A probe ran the base reader (`screen.inspect`) over the 46 captures:
- **Bypass warning, external imports, held message, both MCP elicitations, and auto mode can't check:** no dialog. Each
  holds as `prompt_hidden`. The held message even reads `pane.idle: true`.
- **API key:** `permission_open` with no question.
- **Fullscreen offer:** a question titled `· Selected text auto-copies to your clipboard`.
- **Read right already:** trust, both `.mcp.json` captures, the auto-mode block, the usage-limit menu and MCP sign-in
  mid-call.
  - MCP sign-in at 60×20 reads its question as `│ tool. Sign in now?`. It still rings. Found, not done.
  - The usage-limit menu at 60×20 cuts row 2 at `…at Dec 20 at`: `stripAnsi` keeps OSC 8 links. Found, not done.
- **Teammate prompt: reads no question at all.** Its row 2 (`Yes, and always allow access to <path> from this
  project`) wraps onto a second line. `parsePermissionPane` (`engines/kit/questionPane.ts:257`) wants contiguous rows,
  so the prompt is not found, and nothing rings. Any Claude Code permission prompt with a wrapped row has the same
  cause. Task 7 fixes it.
- **Sandbox notice:** a ready prompt, nothing held. Not a wait, as the spec says.

## Shared test shapes

Tasks 4, 5 and 6 share `cli/src/engines/claude/screen.ts`, a new `cli/src/engines/claude/waitingDialogs.spec.ts` and
`cli/src/engines/claude/draftDialogWords.spec.ts`, so the queue runs them one at a time. Whichever runs first creates
`waitingDialogs.spec.ts` in this shape, and the others add rows:
- `SCREENS: Array<[file: string, dialog: PersonDialog, hold: MessageHold, title: RegExp]>`: one row per fixture.
- `it('reads every capture of these screens here')`: the fixtures whose names start with one of the table's prefixes
  equal the table's files.
- `it.each(SCREENS)('reads %s as the %s dialog, held, and no question')`. It expects `dialog`, `messageHold: hold`,
  `teamHold: 'team_waiting_user'`, `question: null` and `pane: { dialog: true, idle: false }`.
- `it.each(SCREENS)('reads %s with its title cut off as the same dialog')`: the lines matching `title` are removed.
- `it.each(SCREENS)('reads %s with its title wrapped as the same dialog')`: the title line is split after its third
  word onto an indented next line.
- `it.each(SCREENS)('sends none of %s\'s words')`: `JSON.stringify(reading)` holds no word of the title.

In `draftDialogWords.spec.ts`, add a `WAIT_LINES: Record<string, string[]>` table with two of each kind's own lines.
Each kind reads as nothing (`paneModal` null, and `screen.inspect` with `dialog: null, messageHold: null`) in each of
these places, on darwin and win32:
- `draftRows(multiline, lines)`: quoted in a draft;
- `tall(lines)`: in a draft taller than the pane;
- `windowsBox(multiline, ['⏺ The screen said:', ...lines])`: in the conversation over the `>` box.

Each reader is a list of the screen's own lines, title first. A kind is read when **any two** of its lines are
`shown()` below the box, as `ACCOUNT_LINES` is (`screen.ts:96`, `108-113`).
- A row pattern allows an optional `❯` and number and is anchored at both ends.
- A title or body pattern is anchored at its start.
- Rows other screens draw never count. `No, exit` and `Not now` are such rows.

## Review Focus

1. **A screen's words outside its live dialog read as nothing.** That covers words in a draft, a draft taller than
   the pane, the scrollback above a ready box, and on Windows above the `>` box: no hold and no ring. The tests are
   the `WAIT_LINES` cases (Tasks 4-6).
2. **Outside text inside a dialog never wins.** A held message's body, another session's words, quotes the bypass
   warning's or the trust dialog's lines; it still reads as `held_message`. The held-message and MCP checks run before
   every other dialog's in `takeover()`, after only the transcript view's and history search's own footers. Test:
   Task 5.
3. **A narrow pane wraps the title, or a short one cuts it.** The kind is still read from two other lines. Tests: the
   cut and wrapped cases of `waitingDialogs.spec.ts` (Tasks 4-6).
4. **A wrapped permission row is joined, but numbered prose is still no permission prompt.** Assistant text with
   numbered lines and an indented line between them, or a line at the edge between rows, never reads as one. Test:
   Task 7.
5. **An installed hook block with an earlier matcher is rewritten exactly once.** The person's own blocks keep their
   place, and a second start writes nothing. Test: Task 10.
6. **The words.** Each new line and each hold text (Task 1, the `trust_open` text included) is checked against
   `docs/naming-system.md`.

## Tasks and dependencies

| Task | One line | Depends on | Effort |
|---|---|---|---|
| 0 | Task 6's binary check, first: does the stale reset have a second line of its own? No commit | — | medium |
| 1 | Nine kinds (ten with `limit_reset`) and holds in the CLI tables, the usage contract, the backend copy and the docs | 0 | high |
| 2 | The Desktop's dialog lines | 1 | medium |
| 3 | A test that no Claude fixture holds personal or machine data | — | medium |
| 4 | Launch-screen readers: bypass, API key, fullscreen offer, external imports as trust | 1 | high |
| 5 | Mid-session readers: held message, MCP input, auto mode can't check | 1 | high |
| 6 | From-source readers: org settings, costly resume, usage credits, stale reset (if Task 0 found its line), account at 2.1.351 | 0, 1 | high |
| 7 | A permission prompt whose row wraps (the teammate prompt) | — | xhigh |
| 8 | 2.1.351 captures of the screens already read, the trial-ended menu from source, the sandbox notice as no wait, the transcribed `.mcp.json` screen replaced | — | high |
| 9 | The hook: the sandbox notice stops ringing, `agent_needs_input` rings | — | high |
| 10 | The hook contract: the new matcher, and installed blocks take it | — | xhigh |
| 11 | The fake engine's `!bypass` and the dial e2e | 1, 4 | high |
| 12 | The fixtures README: the readers' table and where each fixture came from | 0, 4, 5, 6, 7, 8 | medium |

The longest chain is four tasks: 0 → 1 → 4 → 11 (or → 12).

Shared files are not dependencies; the queue keeps them apart:
- Tasks 4, 5 and 6 share `screen.ts` and two specs.
- Tasks 1 and 8 share `lib/messageHold.spec.ts`.
- Tasks 7 and 8 share `dialogCaptures.spec.ts`.

---

### Task 0: Does the stale reset have a second line of its own?

This is Task 6's binary check, run before Task 1 so that no task adds `limit_reset` and another removes it.

**Files:** none. It reads `<cc>/bin/package/claude`, `<cc>/strings.txt` and `<recon>/REPORT.md`, and commits nothing.

The title `Your usage limit has reset` is at 81987872. The recon found no row or footer of its own near it.

- [ ] **Step 1: Read the bytes around 81987872** with Python `-I`: the component that draws the title, as far as its
  code reaches on both sides. List each string it draws: a body, a row or a footer.
- [ ] **Step 2: Keep only the strings no other screen draws.** A string counts when `<cc>/strings.txt` holds it once,
  or every other place it occurs is this component. `Continue`, `Not now`, `esc to cancel`, `enter to confirm` and
  any string the usage-limit menu, costly resume or model consent draw never count.
- [ ] **Step 3: Report one of two answers to the leader.**
  - **Found:** the string and its offset. Tasks 1, 2, 6 and 12 build `limit_reset` with it.
  - **None:** `limit_reset` is not built. It goes to Found, not done: no one-line reader, and outside a pane the hook
    already rings it (`quota_auto_resume_stale`). Tasks 1, 2, 6 and 12 leave it out.

### Task 1: Nine kinds (ten with `limit_reset`) and holds across the tables

**Files:**
- Modify: `cli/src/engines/facets/screen.ts:73-79` (`PaneTakeover`, `PersonDialog`, `MessageHold`)
- Modify: `cli/src/engines/kit/screen.ts:6-12` (`HOLDS`, `PERSON_DIALOGS`)
- Modify: `cli/src/engines/worker/screenProtocol.ts:15-18` (`HOLDS`, `DIALOGS`)
- Modify: `cli/src/lib/messageHolds.ts` (`HOLDS`, `messageHoldText`; the `trust_open` text)
- Modify: `cli/src/cable/dialogLines.ts` (`DIALOG_LINES`)
- Modify: `cli/src/lib/dialUsageContract.ts:73` and its byte-identical copy `backend/src/types/dialUsage.ts:73`
- Modify: `docs/cli.md:402-405` (the list of `needs you · <line>` lines)
- Modify: `docs/product-measurement.md:158` (the `dial_needs_dialog_<kind>` row)
- Test: `cli/src/cable/dialogLines.spec.ts`, `cli/src/lib/dialUsageContract.spec.ts`, `cli/src/lib/messageHold.spec.ts`,
  `cli/src/engines/worker/screenRequests.spec.ts`, `cli/src/cable/paneDelivery.spec.ts`,
  `backend/src/routes/productUsage.test.ts`

**Interfaces:**
- Consumes: Task 0's answer, in the brief.
- Produces:
  - `PaneTakeover` and `PersonDialog` each gain `'bypass' | 'api_key' | 'org_settings' | 'held_message' |
    'mcp_input' | 'resume' | 'credits' | 'auto_mode' | 'renderer'`, and `'limit_reset'` after `'credits'` only if
    Task 0 found its line.
  - `MessageHold` gains `'bypass_open' | 'api_key_open' | 'org_settings_open' | 'held_message_open' |
    'mcp_input_open' | 'resume_open' | 'credits_open' | 'auto_mode_open' | 'renderer_open'`, and `'limit_reset_open'`
    likewise.
  - The same new kinds are appended, in this order, to every list and table: `DIAL_NEEDS_DIALOG_KINDS`, `DIALOG_LINES`,
    the worker's `DIALOGS`, and `PERSON_DIALOGS`.

Every list below that names `limit_reset` names it only if Task 0 found its line.

- [ ] **Step 1: Write the failing tests.**
  - `dialogLines.spec.ts`: `DIALOG_LINES` equals the fourteen-entry table, the new lines as in Global Constraints.
    The "contract counts the same kinds" test stays as it is.
  - `dialUsageContract.spec.ts`: the new test is `'names the dialog rings: a count per kind, no flag (#5479,
    #5622)'`, replacing the "five" test. The fourteen names are written out from the spec, as the five were.
  - `messageHold.spec.ts`:
    - add `it('tells the person what each screen of #5622 asks, and where to answer')`. For each new hold,
      `isMessageHold(hold)` is true and `messageHoldText('claude', hold)` equals its text from the table below;
    - change `'trust_open'` in the existing "names the engine…" expectation to the new trust text.
  - `screenRequests.spec.ts`: add `it('accepts each dialog of #5622 with its hold, and names it from its takeover')`.
    For each new kind `k`:
    - `screenReading({ ...account, dialog: k, messageHold: \`${k}_open\` })` is true;
    - `assembleScreen('claude', '', { idle: false, plan: false, dialog: true, draft: false }, null, k)` gives
      `{ dialog: k, messageHold: \`${k}_open\` }`.
  - `paneDelivery.spec.ts:189-194`: add the new holds to the list that answers `'Not sent. Finish on the computer.'`.
  - `backend/src/routes/productUsage.test.ts`: add `it('takes the new dialog rings\' names (#5622)')`, with the new
    `dial_needs_dialog_<kind>` names written out. Mirror the #5479 test at line 482.
- [ ] **Step 2: Run and see them fail.**
  - In `cli/`: `npx vitest run src/cable/dialogLines.spec.ts src/lib/dialUsageContract.spec.ts
    src/lib/messageHold.spec.ts src/engines/worker/screenRequests.spec.ts src/cable/paneDelivery.spec.ts`.
  - In `backend/`: `npm test -- src/routes/productUsage.test.ts`.
  - Expected: FAIL. The kinds are unknown, the texts missing, and the backend answers 400 or drops the names.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Add the kinds and holds.**
  - Extend the unions and lists named above.
  - Copy `cli/src/lib/dialUsageContract.ts` over `backend/src/types/dialUsage.ts` byte for byte;
    `backend/src/types/dialUsage.test.ts` checks this.
  - `messageHoldText` cases, word for word, with `${name}` as today. The leader kept these texts; the reviewer checks
    them against `docs/naming-system.md`:

    | Hold | Text |
    |---|---|
    | `trust_open` | `${name} is asking whether to trust this folder, an MCP server it brings or files it imports. Answer it in its terminal, then send the message again.` |
    | `bypass_open` | `${name} is asking whether to allow bypass mode. Answer it in its terminal, then send the message again.` |
    | `api_key_open` | `${name} is asking whether to use an API key. Answer it in its terminal, then send the message again.` |
    | `org_settings_open` | `${name} is asking you to approve your organization's settings. Answer it in its terminal, then send the message again.` |
    | `held_message_open` | `${name} is asking whether to deliver a message from another session. Answer it in its terminal, then send the message again.` |
    | `mcp_input_open` | `${name} has an MCP server asking for your input. Answer it in its terminal, then send the message again.` |
    | `resume_open` | `${name} is asking whether to resume this conversation. Answer it in its terminal, then send the message again.` |
    | `credits_open` | `${name} is asking whether to use usage credits. Answer it in its terminal, then send the message again.` |
    | `limit_reset_open` (only with Task 0's line) | `${name} is asking whether to continue now that its usage limit has reset. Answer it in its terminal, then send the message again.` |
    | `auto_mode_open` | `${name} is asking whether to stay in auto mode. Answer it in its terminal, then send the message again.` |
    | `renderer_open` | `${name} is asking whether to try its fullscreen renderer. Answer it in its terminal, then send the message again.` |

  - `docs/cli.md`: name the new screens and lines in the parenthesis lists.
  - `docs/product-measurement.md`:
    - list the fourteen kinds and say what each new kind counts;
    - add: "From the CLI that brings #5622; an older backend keeps the report and drops these names alone
      (`withoutUnknownCounters`) until it deploys."
- [ ] **Step 5: Run Step 2's commands, plus `npm test -- src/types/dialUsage.test.ts` in `backend/` and
  `npm run typecheck` in `cli/`.** Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 2: The Desktop's dialog lines

**Files:**
- Modify: `desktop/lib/state/pending_question.dart:4-13` (`dialogLines`)
- Test: `desktop/test/pending_question_test.dart:162-208`

**Interfaces:** Consumes Task 1's `DIALOG_LINES` in `cli/src/cable/dialogLines.ts`, which the parity test reads.

**Flutter test need:** The change is nine (or ten) table entries, read by code that already draws a dialog's Needs you. No new
widget, state or flow is added, so `desktop/test/dialog_needs_you_test.dart` already clicks through this path. The
parity test pins the words, so no new click-through test is needed. The design doc and its gallery are unchanged: no
UI element is new.

- [ ] **Step 1: Write the failing tests.**
  - In `'a dialog\'s lines are the CLI\'s, word for word'`: `hasLength(5)` becomes `hasLength(14)` (15 with
    `limit_reset`), and the comment says how many lines.
  - In `'a wait\'s line is its words, a dialog\'s line, or Needs you'`: add `'dialog': 'bypass'` giving
    `'Allow bypass mode?'`.
- [ ] **Step 2: Run `flutter test test/pending_question_test.dart` in `desktop/`.** Expected: FAIL (5 lines, not 14).
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Add the new entries to `dialogLines`, in Task 1's order, word for word.**
- [ ] **Step 5: Run `flutter test test/pending_question_test.dart test/dialog_needs_you_test.dart
  test/notification_parity_test.dart`.** Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 3: No personal or machine data in a Claude fixture

**Files:**
- Create: `cli/src/engines/claude/fixtureRedaction.spec.ts`

No behavior changes: one commit.

- [ ] **Step 1: Write `it('holds no home, account, key or machine path in any Claude Code fixture (#5622)')`.**
  - It reads every file in `cli/src/engines/claude/__fixtures__/`.
  - It expects none to match: `/Users/`, `/private/`, `/home/`, `C:\Users`, `sk-ant-`, or an email address
    (`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}`).
  - A comment says why: the spec's anti-goal, and that `<home>`, `<account>`, `<pid>` and `x`s are how captures are
    written.
- [ ] **Step 2: Run `npx vitest run src/engines/claude/fixtureRedaction.spec.ts`.** Expected: PASS on the base fixtures.
  Run `npx tsx scripts/gen-core-specs.ts`; the list should not change.
- [ ] **Step 3: Commit.**

### Task 4: Launch-screen readers

**Files:**
- Modify: `cli/src/engines/claude/screen.ts:71-106` (`screen.inspect`, `takeover`)
- Modify: `cli/src/engines/kit/screen.ts` (export `personDialogOf`)
- Create or extend: `cli/src/engines/claude/waitingDialogs.spec.ts` (see Shared test shapes)
- Modify: `cli/src/engines/claude/draftDialogWords.spec.ts` (`WAIT_LINES`)
- Create: `cli/src/engines/claude/__fixtures__/` `bypass-warning-2.1.351-{100x30,80x24,60x20}.txt`,
  `apikey-approve-2.1.351-{100x30,80x24,60x20}.txt`, `fullscreen-offer-2.1.351-{100x30,80x24,60x20}.txt`,
  `claudemd-external-imports-2.1.351-{100x30,80x24,60x20}.txt`

**Interfaces:**
- Consumes: Task 1's kinds and holds.
- Produces: `export function personDialogOf(modal: PaneModal): PersonDialog | null` in `kit/screen.ts`. It is the one
  test for "this takeover waits on the person": `assembleScreen` uses it for `dialog`, and Claude's `screen.inspect`
  passes `question: null` whenever it is non-null. That generalizes today's `modal === 'account'` rule (`screen.ts:76`).
  Trust, sign-in and account already read no question, so they are unchanged.

The lines, from the captures:
- `bypass`:
  - `WARNING: Claude Code running in Bypass Permissions mode`
  - `By proceeding, you accept all responsibility for actions`
  - `Yes, I accept`
- `api_key`:
  - `Detected a custom API key in your environment`
  - `Do you want to use this API key?`
  - `No (recommended)`

  It must run before the generic permission check. It already does, since `takeover` runs first in `paneModal`.
- `renderer`:
  - `Try the new fullscreen renderer?`
  - `Yes, try it`
  - `· Flicker-free output:`
- `trust`: `Allow external CLAUDE.md file imports?`, `Yes, allow external imports`, `No, disable external imports`.
  This is a third trust check beside the folder and the MCP servers.

- [ ] **Step 1: Copy the twelve captures** (Global Constraints) and run the redaction grep.
- [ ] **Step 2: Write the failing tests.**
  - The `SCREENS` rows for the twelve fixtures: `claudemd-external-imports-*` reads as `trust` / `trust_open`.
  - The `WAIT_LINES` rows for `bypass`, `api_key`, `renderer` and the imports.
  - Also in `waitingDialogs.spec.ts`: the API key capture's reading holds no `ANTHROPIC_API_KEY` and no run of `x`s.
- [ ] **Step 3: Run `npx vitest run src/engines/claude/waitingDialogs.spec.ts src/engines/claude/draftDialogWords.spec.ts`.**
  Expected: FAIL. Bypass and imports read `prompt_hidden`; the API key reads `permission_open`; the fullscreen offer
  reads a question.
- [ ] **Step 4: Commit the red tests.**
- [ ] **Step 5: Add `personDialogOf`, use it in `assembleScreen` and `screen.inspect`, and add the three readers and the
  imports check to `takeover()`.** Each comment names the screen, 2.1.351 and #5622.
- [ ] **Step 6: Run Step 3's command, plus `src/engines/claude src/lib/messageHold.spec.ts
  src/engines/worker/screenRequests.spec.ts src/core/engines/screens.spec.ts`.** Expected: PASS.
- [ ] **Step 7: Commit.**

### Task 5: Mid-session readers

**Files:**
- Modify: `cli/src/engines/claude/screen.ts` (`takeover`)
- Create or extend: `cli/src/engines/claude/waitingDialogs.spec.ts`
- Modify: `cli/src/engines/claude/draftDialogWords.spec.ts` (`WAIT_LINES`)
- Create: `cli/src/engines/claude/__fixtures__/` `cross-session-held-2.1.351-{100x30,80x24,60x20}.txt` (pid as
  `<pid>`), `mcp-elicitation-form-2.1.351-{100x30,80x24,60x20}.txt`, `mcp-elicitation-url-2.1.351-{100x30,80x24,60x20}.txt`,
  `auto-mode-cant-check-2.1.351-100x30.txt`

**Interfaces:** Consumes Task 1's kinds and holds.

The lines:
- `held_message`:
  - `Held message from another session`
  - `Deliver this message to Claude`
  - `Deny — drop it and tell the sender it was declined`
  - `ctrl+x a to always deliver`
- `mcp_input`:
  - `MCP server “<name>” requests your input`, or `… wants to open a URL`. Curly or straight quotes; the name never
    leaves the reader.
  - the row `Accept    Decline`, two or more spaces between the words;
  - the form's footer `↑/↓ to navigate · backspace to unset`;
  - the URL's footer `←/→ to switch · esc to cancel`.

  A bare `esc to cancel` never counts. That keeps the fake engine's numbered `!elicit` a question, as
  `cli/e2e/hookStatus.e2e.ts:215` needs.
- `auto_mode`:
  - `Auto mode can't check actions in this session`
  - `enter to stay in auto mode`
  - `You can stay in auto mode and approve each action`

`held_message` and `mcp_input` are checked first in `takeover()`, before trust and account: their bodies carry other
people's text (Review Focus 2).

- [ ] **Step 1: Copy the ten captures**, writing the pid as `<pid>`. Run the redaction grep.
- [ ] **Step 2: Write the failing tests.**
  - The `SCREENS` and `WAIT_LINES` rows.
  - `it('reads a held message as held whatever its body quotes')`: the 100×30 held capture, its body line replaced
    by the bypass warning's title and `Yes, I accept`, reads as `held_message`.
  - `it('reads the fake engine\'s numbered MCP request as the question it is')`: the `!elicit` lines from
    `cli/e2e/harness/fakeEngine.mjs:1366-1368`, as the fake draws them, read `dialog: null` with a question.
- [ ] **Step 3: Run `npx vitest run src/engines/claude/waitingDialogs.spec.ts src/engines/claude/draftDialogWords.spec.ts`.**
  Expected: FAIL. All three read `prompt_hidden`, and the held message reads idle.
- [ ] **Step 4: Commit the red tests.**
- [ ] **Step 5: Add the three readers.**
- [ ] **Step 6: Run Step 3's command, plus `src/engines/claude src/lib/messageHold.spec.ts`.** Expected: PASS.
- [ ] **Step 7: Commit.**

### Task 6: From-source readers

**Files:**
- Modify: `cli/src/engines/claude/screen.ts` (`takeover`; `ACCOUNT_LINES` only if the 2.1.351 account fixture needs
  it)
- Create or extend: `cli/src/engines/claude/waitingDialogs.spec.ts`
- Modify: `cli/src/engines/claude/draftDialogWords.spec.ts` (`WAIT_LINES`)
- Create: `cli/src/engines/claude/__fixtures__/` `org-settings-2.1.351-from-source.txt`, `resume-2.1.351-from-source.txt`,
  `credits-2.1.351-from-source.txt`, `account-2.1.351-from-source.txt`, and `limit-reset-2.1.351-from-source.txt` only
  if Task 0 found its line

**Interfaces:** Consumes Task 0's answer and Task 1's kinds and holds.

**Building a fixture.** Lay it out as the 100×30 2.1.351 captures are, with the frame and SGR of
`bypass-warning-2.1.351-100x30.txt`:
- a rule;
- the title;
- the body;
- rows with `❯` on the first;
- the footer `enter to confirm · esc to cancel`.

Use only the screen's own strings from the binary, in the order the bytes give. Write a person's value as `<account>`,
`<model>` or `N`.

The strings, with their offsets:
- `org_settings`, at 88099536-88099600:
  - `Managed settings require approval`
  - `Yes, I trust these settings`
  - `Approving applies:`
- `resume`, at 88100719 ± 300 (`resume_open`):
  - `This conversation has been inactive for`
  - `Compact, then continue`
  - `Continue this conversation?`
  - The title `Resume this conversation?` is named at 88099879.
- `credits`, the model-consent dialog alone, at 87901923 ± 200:
  - `<model> now runs on usage credits. Switch models?`
  - `Continue with usage credits`
  - `Stay on <model>`

  The trial-ended menu (`Add funds to continue with usage credits`) is not `credits`: it reads as a question (Task 8).
- `limit_reset`, only if Task 0 found its line: the title `Your usage limit has reset` (81987872) and Task 0's line.
  Without Task 0's line there is no `limit_reset` row, reader or fixture; never a one-line reader.
- `account` at 2.1.351, at 88594275 and 88088055:
  - `Started as <account>`
  - `Using <account>`
  - `Continue this session as <account>`
  - `Continue, and don't ask again for <account>`
  - `Change login`

  2.1.351 has no `Copy to <account>` row. If two of `ACCOUNT_LINES` do not match, add lines of its own; never a bare
  `Using`.

Costly resume and usage credits must not read as each other. The table-driven test runs every row, so a shared
"usage limit" line would show.

- [ ] **Step 1: Build the fixtures from the binary's strings** (four, or five with `limit_reset`). Run the redaction
  grep.
- [ ] **Step 2: Write the failing tests.**
  - The `SCREENS` and `WAIT_LINES` rows. The account row reads as `account` / `account_open`.
  - `it('reads each from-source screen as its own kind and no other')`.
- [ ] **Step 3: Run `npx vitest run src/engines/claude/waitingDialogs.spec.ts src/engines/claude/draftDialogWords.spec.ts`.**
  Expected: FAIL for the new kinds; the account row may already pass.
- [ ] **Step 4: Commit the red tests.**
- [ ] **Step 5: Add the readers.** Each comment says "from source, 2.1.351" and gives the offset.
- [ ] **Step 6: Run Step 3's command, plus `src/engines/claude src/lib/messageHold.spec.ts`.** Expected: PASS.
- [ ] **Step 7: Commit.**

### Task 7: A permission prompt whose row wraps

**Files:**
- Modify: `cli/src/engines/kit/questionPane.ts:257-289` (`parsePermissionPane`)
- Modify: `cli/src/engines/claude/dialogCaptures.spec.ts` (a teammate describe)
- Test: `cli/src/lib/questionController.spec.ts`. It is core-listed and already reads Claude fixtures
  (line 1412); put the new cases beside the #5599 describe.
- Create: `cli/src/engines/claude/__fixtures__/teammate-permission-2.1.351-{100x30,120x34,60x20}.txt`

**Interfaces:** `parsePermissionPane(lines: string[]): { view: QuestionView; index: number } | null`. The signature is
unchanged.

**The rule.** Walking up from the last row, the walk may pass up to three lines that are not rows, if each is indented
at least to the label column of the row above it. Any other line still ends the walk, as does a blank, an unindented
line or prose. Each row's label is read with `readRow` (`questionPane.ts:63`), so a real wrap joins and a line drawn
under a row by choice does not. The 12-line reach counts rows, not lines.

- [ ] **Step 1: Copy the three captures** and run the redaction grep.
- [ ] **Step 2: Write the failing tests.**
  - `dialogCaptures.spec.ts`, `describe('a teammate\'s permission prompt in its lead\'s pane')`. Each capture reads:
    - `messageHold: 'permission_open'`, `teamHold: 'team_waiting_user'`;
    - a permission question starting `Approve Bash command · from the worker agent`;
    - row numbers `['1','2','3','4']`, row 1 `Yes`, row 4 `No`;
    - row 2 starting `Yes, and always allow access to`.

    A comment says the redaction shortened the path, so where row 2's wrap falls is the original's.
  - `questionController.spec.ts`, `describe('a permission prompt whose row wraps (#5622)')`:
    - The teammate captures, through `parseEngineQuestionPane('claude', …)`, give 4 rows.
    - A Codex prompt (`› 1. Yes, proceed (y)` …) with row 2 wrapped onto an indented line gives 3 rows.
    - Numbered prose with a line at the edge between rows, under a permission footer, gives none.
    - A continuation indented less than its row's label column gives none.
- [ ] **Step 3: Run `npx vitest run src/engines/claude/dialogCaptures.spec.ts src/lib/questionController.spec.ts`.**
  Expected: FAIL: no question is found.
- [ ] **Step 4: Commit the red tests.**
- [ ] **Step 5: Implement the rule.** The comment names the teammate prompt and #5622.
- [ ] **Step 6: Run Step 3's command, plus `src/lib/askQuestion*.spec.ts src/lib/paneQuestionMask.spec.ts
  src/engines/otherScreens.golden.spec.ts src/engines`.** Expected: PASS. A golden that changes is a finding to
  report, never re-recorded silently.
- [ ] **Step 7: Commit.**

### Task 8: 2.1.351 captures of the screens already read

**Files:**
- Modify: `cli/src/engines/claude/dialogCaptures.spec.ts`
- Modify: `cli/src/lib/__fixtures__/takeoverScreens.ts` (delete `CLAUDE_MCP_SERVER_PROMPT`, lines 157-172)
- Modify: `cli/src/lib/messageHold.spec.ts:154`, `:166`, `:177`, `:286`
- Modify: `cli/src/core/agents/close.spec.ts:74`
- Create: `cli/src/engines/claude/__fixtures__/`:
  - `trust-2.1.351-100x30.txt`
  - `mcp-approve-one-2.1.351-{100x30,80x24,60x20}.txt`, `mcp-approve-several-2.1.351-{100x30,80x24,60x20}.txt`
  - `autoblock-2.1.351-{100x30,80x24,60x30,60x20}.txt`, `autoblock-ticked-2.1.351-100x30.txt`
  - `usage-limit-menu-2.1.351-{100x30,80x24,60x20}.txt`
  - `mcp-signin-midcall-2.1.351-{100x30,80x24,60x20}.txt`
  - `sandbox-network-blocked-notice-2.1.351-100x30.txt`
  - `trial-ended-2.1.351-from-source.txt`

These readers already read these screens (see the probe above), so no behavior changes: one commit. The two narrow
cuts (MCP sign-in and the usage-limit menu at 60×20) are Found, not done: pin only what reads right today.

**The trial-ended menu, from source.** `Your Claude Code trial has ended.` (88419175), titled
`What do you want to do?`, with the row `Add funds to continue with usage credits`. Build it as Task 6's "Building a
fixture" says, with its other rows from the bytes near 88419175, in their order. It is a question, as the usage-limit
menu is, and never `credits`. If the base reader does not read it as a question, stop and report: that is a reader
change, not this task.

- [ ] **Step 1: Copy the captures, build the trial-ended fixture,** and run the redaction grep.
- [ ] **Step 2: Extend `dialogCaptures.spec.ts`.**
  - **Launch dialogs.** The list and the listing filter take `trust-2.1.351-100x30.txt` and the six `mcp-approve-*`,
    which read as `trust` / `trust_open` with no question.
  - **Usage-limit menu.** A 2.1.351 list in its own `it.each`:
    - `question: 'What do you want to do?'`, `messageHold: 'question_open'`;
    - rows `['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 20 at 3:54pm',
      'Upgrade your plan']` at 100×30 (`3:55pm` at 80×24);
    - at 60×20, rows 1 and 3 are pinned and row 2 starts `Wait here, then continue automatically at Dec 20 at`.
      A comment says the time is lost to the OSC 8 link, Found, not done.
  - **Trial-ended menu, from source.** `question: 'What do you want to do?'`, `messageHold: 'question_open'`,
    `dialog: null`, its rows as built, one of them `Add funds to continue with usage credits`.
  - **Auto-mode block, five captures.** `messageHold: 'permission_open'`, question
    `Approve Bash command: Run the scripted command`, rows `['Yes', 'No']`.
  - **MCP sign-in mid-call.**
    - `messageHold: 'question_open'`, rows `['Not now', 'Sign in with browser']`.
    - The question is `MCP server "tickets" needs you to sign in to use this tool. Sign in now?` at 100×30 and 80×24.
    - At 60×20, only the kind and the rows are pinned. A comment says the question reads only its last line,
      Found, not done.
  - **Sandbox notice, not a wait.** `{ dialog: null, messageHold: null, question: null }` and `pane.idle: true`.
- [ ] **Step 3: Replace the transcribed `.mcp.json` screen.**
  - Delete `CLAUDE_MCP_SERVER_PROMPT`.
  - Its users in `messageHold.spec.ts` and `core/agents/close.spec.ts` read `mcp-approve-one-2.1.351-100x30.txt` with
    `readFileSync(new URL('../…/engines/claude/__fixtures__/…', import.meta.url), 'utf8')`.
  - Drop its key from the `Record<keyof typeof TAKEOVER, MessageHold>` in `messageHold.spec.ts`.
- [ ] **Step 4: Run `npx vitest run src/engines/claude src/lib/messageHold.spec.ts src/core/agents/close.spec.ts`.**
  Expected: PASS. Then run `npx tsx scripts/gen-core-specs.ts` and keep its output if it changed.
- [ ] **Step 5: Commit.**

### Task 9: The hook: sandbox notice and `agent_needs_input`

**Files:**
- Modify: `cli/hook/notify.mjs:791-793` (`NEEDS_INPUT`), `:834` (the `Notification` branch of `observedEvent`)
- Test: `cli/src/hookNotify.spec.ts:3051-3058`

**Interfaces:** None outside the file. In a pane, `Notification` stays dropped.

- [ ] **Step 1: Write the failing tests.** Use 2.1.351's payloads, with a fake session id and `cwd: '/w'`.
  - The `it.each` at line 3052 adds `'agent_needs_input'`, with `message: "Auto mode can't check actions in this
    session and needs your choice"`. It posts `needs-input`.
  - `it('paneless claude Notification for a sandboxed command\'s network access posts nothing (#5622)')`, with
    `notification_type: 'permission_prompt'` and `message: 'A sandboxed command needs network access'`. It posts
    nothing.
  - `it('paneless claude permission_prompt with any other message still posts needs-input')`, with
    `message: 'Claude needs your permission'`.
- [ ] **Step 2: Run `npx vitest run src/hookNotify.spec.ts -t Notification`.** Expected: FAIL on the first two.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Change the code.**
  - Add `'agent_needs_input'` to `NEEDS_INPUT`.
  - Add `const SANDBOX_NETWORK_NOTICE = 'A sandboxed command needs network access'`. Matched exactly, it makes a
    `Notification` return `null`. The comment says why: on 2.1.351 the host is refused and the turn goes on.
- [ ] **Step 5: Run `npx vitest run src/hookNotify.spec.ts src/hookNotify.question.spec.ts`.** Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 10: The hook contract: the new matcher reaches installed hooks

**Finding.** Claude's contract has `upToDate: { command: 'first-ours', matcher: false }` (`hookContract.ts:59`). An
installed block whose command is current is kept whatever its matcher (`kit/hookSettings.ts:364`). On macOS and Linux
the hook command names `~/.harness/cli/notify.mjs`, and on Windows the stable `cli\notify.mjs`; neither changes at an
update. So without this task, every existing install keeps the old `Notification` matcher, and `agent_needs_input`
never reaches the hook. Earlier matcher changes only added events, which a missing block always writes. There is no
contract version. The fix is `matcher: true`, as Codex has. A rollback is harmless: an older `notify.mjs` ignores
`agent_needs_input`.

**Files:**
- Modify: `cli/src/engines/claude/hookContract.ts:28` (matcher), `:59` (`upToDate.matcher: true`), and the comment at
  `:19-22`
- Modify: `cli/src/engines/hookInstallers.golden.spec.ts:38` (`EVENTS.claude`) and the recorded
  `cli/src/engines/__fixtures__/hook-installers.golden.json`
- Test: `cli/src/engines/hooks.spec.ts`

- [ ] **Step 1: Write the failing tests in `hooks.spec.ts`.**
  - At line 71, expect `'permission_prompt|elicitation_dialog|elicitation_url_dialog|quota_auto_resume_stale|agent_needs_input'`.
  - `it('rewrites an installed Notification block an earlier release wrote, once, and keeps the person\'s own (#5622)')`:
    - install into a temp home, set `hooks.Notification[0].matcher` to the old string, and add a person's own
      `PreToolUse` block first;
    - `installIn` again: the `Notification` matcher is the new one, and the person's block is still first;
    - a third `installIn` leaves the bytes unchanged.
- [ ] **Step 2: Run `npx vitest run src/engines/hooks.spec.ts`.** Expected: FAIL on both.
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Change the matcher and `upToDate.matcher`.** Update `EVENTS.claude` in the golden spec, then re-record
  with `RECORD_HOOK_GOLDEN=1 npx vitest run src/engines/hookInstallers.golden.spec.ts`.
  - Read the recorded diff. Only these may change: the Claude `Notification` matcher string, and the Claude cases
    `our block with another matcher` and `our block missing its matcher`, which are now rewritten (their log lines
    `installed`, not `already installed`).
  - Any other change stops the task and is reported.
- [ ] **Step 5: Run `npx vitest run src/engines src/core/engines/hooks.spec.ts src/core/engines/hookStartup.golden.spec.ts
  src/lib/hooks.spec.ts src/testing/hookInstallOutcome.spec.ts`.** Expected: PASS.
- [ ] **Step 6: Commit.** Say that the golden was re-recorded on purpose, and why.

### Task 11: The fake engine's `!bypass` and the dial e2e

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`:
  - the directive list in the header comment, lines 60-75;
  - a `BYPASS` constant beside `ACCOUNT`, line 1306;
  - `drawDialog`, line 1364;
  - the key handling beside `account`, line 1482;
  - the directive beside `!account`, line 2350.
- Modify: `cli/e2e/dialNeeds.e2e.ts` (one case beside "a pane's question is a row…", line 507)

**Interfaces:**
- Consumes: Task 1's `bypass` line, and Task 4's reader.
- Produces: the fake engine's `!bypass`.

**The directive.** `!bypass` (Claude Code) waits 2 s inside the turn, as `!account` does. It then draws the lines of
`src/engines/claude/__fixtures__/bypass-warning-2.1.351-80x24.txt` from its last rule down, read from the file at run
time with SGR kept. Esc closes it, and the turn ends with `(bypass declined)`. The real warning exits Claude Code on
Esc; the comment says so.

**Machine.** Run the e2e only on the Mac Studio, after asking the leader (Global Constraints). PR CI's `linux-e2e` runs
this file because it changes.

- [ ] **Step 1: Write the failing case.**
  `it('a pane\'s dialog is a row in Harness\'s own line, gone once its screen goes (#5622)')`:
  - `fresh()`, create a Claude agent in a pane, plug a `needs` dial, and send `!bypass`.
  - Expect a row with `{ agentId, kind: 'pane', text: 'Allow bypass mode?' }`. Past the plug's 5 s settle it rings
    once and takes the screen. Use the question case's retry until `take`: Esc, then `!bypass` again.
  - Escape in the pane, then expect `rowGone`, `listAgain(dial)` to be `[]`, and one `ring`.
  - No dial message and no daemon log line holds `Bypass Permissions`.
- [ ] **Step 2: On the Mac Studio, run `npm run test:e2e -- e2e/dialNeeds.e2e.ts -t "dialog is a row"`.** Expected:
  FAIL. The fake echoes `!bypass`, and no row comes.
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Add `!bypass` to the fake engine.**
- [ ] **Step 5: Run Step 2's command.** Expected: PASS. Run `npm run typecheck` here.
- [ ] **Step 6: Commit.**

### Task 12: The fixtures README

**Files:**
- Modify: `cli/src/engines/claude/__fixtures__/README.md`

No behavior changes: one commit.

- [ ] **Step 1: Add `## Screens that wait`.** It is the spec's table, with the file names that landed, and the rule:
  "the one list: a screen is added here with its reader in the same change". Below it goes the spec's "Not a wait"
  paragraph for the sandbox notice. The stale reset's row follows Task 0's answer: `limit_reset` with its fixture, or
  "not read in a pane: one line of its own; outside a pane the hook rings it (`quota_auto_resume_stale`)".
- [ ] **Step 2: Add `## Claude Code 2.1.351 captures (#5622)`.**
  - **How the captures were made:**
    - a throwaway `HOME` and `CLAUDE_CONFIG_DIR`;
    - a private tmux server;
    - a local Messages API stub, with fake keys passed by env only;
    - a logging stand-in for `open` and `BROWSER`;
    - `tmux capture-pane -p -e -J -S -100`.
  - **The redactions:** `<home>`, the key as `x`s, and the pid as `<pid>`.
  - **A table of each file:** its size, what it shows, and how it was reached.
- [ ] **Step 3: Add `## From source (#5622)`.**
  - The package `@anthropic-ai/claude-code-darwin-arm64@2.1.351`, its `claude` binary, and each fixture's string
    offsets (Tasks 6 and 8).
  - How a from-source fixture is laid out.
- [ ] **Step 4: Commit.**

## Verification

Three checks run on the final head, each on its own machine. **Nothing that spawns `codex` runs on the MacbookPro.**

1. **The cli-core receipt.** The leader runs `npm run test:core` in `cli/` on the **Mac Studio**. Its receipt goes in
   the PR body before Ready.
   - It is the one local gate: `python3 scripts/local-checks.py --list` was run with every path the tasks name (the
     `cli/src` files, a fixture and the README, `cli/hook/notify.mjs`, `cli/e2e/harness/fakeEngine.mjs`,
     `cli/e2e/dialNeeds.e2e.ts`, the backend type and test, the Desktop file and test, `docs/cli.md` and
     `docs/product-measurement.md`) and printed only
     `{ "cli-core": { "command": "npm run test:core", "cwd": "cli", "platform": "macos" } }`.
2. **The bypass dial e2e** (Task 11). A tester runs it on the **Mac Studio**:
   `cd cli && npm run test:e2e -- e2e/dialNeeds.e2e.ts -t "dialog is a row"`.
   - It runs against the e2e harness's in-memory fake backend; no account is involved.
   - What a person would see: a `needs` dial shows one row, `Allow bypass mode?`, which rings once. It is gone once
     Esc closes the screen.
3. **The full CLI end to end, by hand on GitHub.** A tester runs **Actions → CLI end to end → Run workflow** on the
   branch, once, after the PR is Ready. Task 7 changes how every engine's permission prompts are read, and Task 10
   changes how existing installs are rewritten, so both reach flows beyond the PR's own e2e files.

**PR CI runs, by the paths changed** (`scripts/ci-plan.py`):
- `linux-e2e` runs all of `dialNeeds.e2e.ts`, because the file changes;
- `hookWait.e2e.ts` and the dial app eval's six files, for `cli/hook/notify.mjs`;
- the `twoAccounts.spike` canary, for `cli/e2e/harness/`.

**No check with a real Claude Code is needed.** The readers are proven on real 2.1.351 captures. Past the reader, the
pipeline is #5479's and does not depend on the kind; #5479's `dialogNeedsYou.e2e.ts` covers it.

**Checks PR CI does not run, against this branch:**

| Check | Applies? | Why |
|---|---|---|
| CLI coverage gates | `test:core` only | Core-listed files change; no file of the other gates does |
| Serial, PTY, process images | none | No serial, shell-startup or image code |
| Full CLI end to end | yes, one run by hand | Check 3 above |
| Codex hook trust | none | No Codex plugin hook, `codexPlugin.ts`, `codexPluginTrust.ts` or `dialCodexPluginSetup.ts` change |
| Guest harness | none | No guest code |
| Desktop on macOS, native window | none | `pending_question.dart` is not macOS code; PR CI runs the Desktop tests |
| VS Code extension, Harness Device, TUI, browser, OS | none | Not touched |

**Pull request notes:**
- **Backend.** No backend-first deploy. An older backend keeps each report and drops only the unknown
  `dial_needs_dialog_*` names (`withoutUnknownCounters`, `backend/src/routes/productUsage.ts`); the PR says so.
- **Hooks.** Existing installs take the new matcher at the next daemon start (Task 10).
- **Platforms.** macOS, Linux and Windows. The readers parse text, and `notify.mjs` runs on every platform.

**Found, not done** (for the final report):
- A teammate in a pane of its own asking its lead to approve a network host (`Waiting for leader to approve network
  access to`, offset 81995864). Not reached.
- Wait notices in the binary that are not built here:
  - `Teammate setup needs your input` (81943670)
  - `Claude proposed a session goal` (81942779)
  - `Claude wants to use your computer` (81947484)
  - `Your cloud session needs an answer before it can start` (81947283)
  - `Auto mode setup flagged some permission rules for review` (81942350)
  - the classifier billing notice (81947428)
  - the auto-mode default notice (81908913)
  - the transcript-sharing survey (81942417)
  - the iTerm2-or-tmux choice (`iTerm2`, first at 80304698)
  - `Claude is waiting on the sign-in to an MCP server` (81947033)
- `atStartupQuestion` (`cli/src/core/agents/close.ts:101`) reads only `trust_open`. A harness held at the bypass
  warning, the API key, org settings or the fullscreen offer before its first conversation cannot be closed `now`
  while its identity is unavailable. This is the same cause as the MCP case of 2026-10-26.
- The fake engine's `!elicit` draws a numbered MCP request that 2.1.351 does not draw: the real one is unnumbered,
  `Accept    Decline`. `hookStatus.e2e.ts`'s elicit case still answers it as a question.
- **MCP sign-in mid-call at 60×20.** The question reads only `│ tool. Sign in now?`: the last line of the wrapped
  question, with its `│` bar. The screen still rings. The cause is the kit's question parser (core).
- **OSC 8 links.** The kit's `stripAnsi` (`questionPane.ts:18`, `pane.ts:5`) strips only CSI, so a hyperlink makes the
  pane look wider than it is, and a wrapped row is not joined. The 2.1.351 usage-limit menu at 60×20 reads row 2 as
  `…at Dec 20 at`, without `3:55pm`. 2.1.351 draws more links than earlier versions.
- **The stale reset, if Task 0 finds no second line.** `Your usage limit has reset` (81987872) has one line of its own,
  so no pane reader reads it. Outside a pane the hook already rings it (`quota_auto_resume_stale`).

## Open questions

None. The leader answered all five on 2026-12-17: the hold texts stand; the MCP sign-in cut and OSC 8 links are
Found, not done; Task 0 decides the stale reset before Task 1; `credits` is the model-consent dialog alone, and the
trial-ended menu is a question (Task 8). Tasks 7 and 10 are confirmed in scope.
