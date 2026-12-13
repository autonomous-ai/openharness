# Claude Code screen readers on a pane too short for the dialog (#4872): implementation plan

> **For agentic workers:** run this plan by [docs/joining.md](../joining.md) phase 3. Steps use checkbox (`- [ ]`)
> syntax for tracking.

**Goal:** a Claude Code question dialog cut at its top never reads as a ready composer (every message, command and
delivery held), 2.1.339's dialogs read as questions (its "Type something else" row is the free-text row, never an option), and the
plan-approval dialog and Rewind menu read right on short panes.

**Architecture:** approach C of the spec. The Claude Code composer's "draft taller than the pane" fallback fails closed
(it needs Claude Code's own prompt-box footer under the bottom rule), with one helper shared by `claude/composer.ts` and
`kit/pane.ts`. The shared question reader reads a dialog from its footer when its row 1 is cut, as the existing
`partial` view: held as `question_open`, kept open, not announced. Two small `kit/pane.ts` fixes for plan approval and
Rewind. No core input change.

**Tech stack:** TypeScript, vitest, real Claude Code captures (fake Messages API, tmux).

**Spec:** [2026-12-08-short-pane-readers-design.md](2026-12-08-short-pane-readers-design.md). Read it with this plan.

**Checkout:** `/Users/nqhieu84/go/src/github.com/autonomous-ai/openharness-wt/4872-short-pane-readers-8-rows`, branch
`fix/4872-short-pane-readers`, base `main` `e3de541d92`. Commands below run in its `cli/` unless they say otherwise.

**Captures and scripts (scratch, never committed):** `/private/tmp/claude-502/s/708729860815/scratchpad/4872/`, called
`$S` below: `out/` (285 `*.daemon.txt` captures as the daemon takes them, 285 `*.visible.txt`, 285 `*.meta`, 17
`nav-*`/`typed-*` captures), `run.sh`, `nav.sh`, `fakeapi.mjs`, `scenarios.json`, `probe.mts`, `all.out` (readings of
235 of them at the base). Homes there: `home` = 2.1.339 fullscreen (its default), `home-def` = 2.1.339 classic,
`home327fs` = 2.1.327 fullscreen, `homev337` = 2.1.337 fullscreen, `homev339` = 2.1.339 fullscreen. Binaries:
2.1.339 and 2.1.337 under `~/.local/share/claude/versions/`, 2.1.327 at `$S/dl/v327/arm/package/claude`.

## Global constraints

- Claude Code versions in scope: 2.1.327 fullscreen, 2.1.334–2.1.337 fullscreen, 2.1.339; the 2.1.225 fixtures stay.
- When unsure, hold: a reader never reads `ready` from a pane it is not sure is the prompt box.
- A pane showing Claude's prompt box is never held for good: the #4815, #4843 and #4850 tests (capped draft, taller
  than the pane, `/model` popup) stay green.
- Shared code (`QUESTION_FOOTER_RE`, `locateQuestionPane`, `parseRow`, `earlierDialogEnd`) changes once, for every
  engine; another engine's reading may only move towards holding, and every engine's tests stay green.
- No change to the code that answers a dialog (Task 5 only lets the reader find 2.1.339's free-text row), to what the
  dial or the app draw, to Codex's reader, or to `src/core/` code.
- Desktop's terminal floor stays 12 rows. 8 rows in the tests is a crop that cuts every dialog, not Desktop's floor.
- Fixtures: real captures from the fake API only; no account, no personal content, no `/Users/` path.
- Comments say why and name the capture or version they were read from (cli/AGENTS.md rule 7).

## Review focus

1. **A stale dialog footer in the scrollback over a live prompt box** (any engine). The new "rows without row 1"
   branch reads only a footer at the pane's bottom (after it, only blank rows or the footer's own wrapped hints);
   otherwise an answered dialog whose top left the 100-line history would hold that pane for good. Test in Task 4.
2. **A custom `statusLine` under the box of a draft taller than the pane.** Fail closed: `prompt_hidden`, held (the
   spec's accepted cost). The same statusLine under a normal `❯` box stays `ready`. Test in Task 3.
3. **A footer wrapped over two rows** in a 60-column pane (`…ctrl+g to edit in Vim ·` / `Esc to cancel`, seen while the
   free-text row is active). Still the dialog's footer. Test in Task 4 and the `typed` fixture in Task 2.
4. **Text already typed into the cut dialog's "Type something" row** (`❯ 5. please look at the logs first`, the bug's
   own result, `$S/out/typed-after-paste.txt`). It still reads `question_open`, never `ready`. Fixture in Task 2.
5. **Windows**, where the box's marker is `>` (`claudeWindowsComposer`). The fail-closed fallback leaves that box
   `ready`, and the new tall-draft cases hold the same on `win32`. Test in Task 3.

---

### Task 1: Carry the 8-row red tests onto the branch

**Effort:** medium. **Depends on:** none. One red commit, no code.

**Files:**
- Create: `cli/src/testing/shortPane.ts`, `cli/src/engines/claude/shortPane.spec.ts`, `cli/src/engines/codex/shortPane.spec.ts`
- Modify: `cli/src/lib/teamWriteHold.spec.ts`, `cli/src/core/input.spec.ts`

**Interfaces:**
- Produces: `shortPane(capture: string, rows = SHORT_PANE_ROWS): string` and `SHORT_PANE_ROWS = 8` in
  `cli/src/testing/shortPane.ts` (used by Tasks 3, 4 and 6).

- [ ] **Step 1:** `git cherry-pick -n 71f631105f` (from local branch `keep/4864-t3-8row-red`; it applies cleanly to `e3de541d92`).
- [ ] **Step 2:** Rewrite the comments that say Desktop gives a pane 8 rows (#4864), which is no longer true: the doc of
  `SHORT_PANE_ROWS` and the comments over the tests in all four spec files. Say instead: a dialog taller than its pane
  loses its top in Claude Code's fullscreen renderer, which keeps no history (#4872); 8 rows cuts every dialog these
  captures hold; Desktop's floor is 12 rows. Change no test code.
- [ ] **Step 3:** Run `npx vitest run src/engines/claude/shortPane.spec.ts src/engines/codex/shortPane.spec.ts src/lib/teamWriteHold.spec.ts src/core/input.spec.ts`.
  Expected: 6 failed, 107 passed. Failing: `permission-claude-plan.txt` (modal `null`), `question-single.txt`,
  `question-multi.txt`, `question-tabs.txt` (composer `ready`, messageHold `null`), `CLAUDE_REWIND_LIST` (idle `true`),
  and `input.spec.ts` "holds every route's message from a dialog in a pane 8 rows tall" (single and multi `typed`).
- [ ] **Step 4:** Commit: `Short panes: Claude Code's cut question, plan prompt and Rewind misread (#4872, red)`, body
  naming the six failures.

### Task 2: Real captures of the cut and whole dialogs, and their readings (red)

**Effort:** high. **Depends on:** Task 1 (`core/input.spec.ts`).

**Files:**
- Create: `cli/src/engines/claude/__fixtures__/question-<shape>-<version>-<cols>x<rows>.txt` (about 33),
  `cli/src/engines/claude/__fixtures__/README.md`, `cli/src/engines/claude/dialogCaptures.spec.ts`
- Modify: `cli/src/core/input.spec.ts`
- Scratch only: `$S/scenarios.json`, `$S/out/`

**Interfaces:**
- Produces: the fixture names below (Task 5's tests read them); `<shape>` is `2opt`, `3opt`, `4opt`, `multi`, `tabs`,
  plus `huge`, `typed`, `scrolled`.

- [ ] **Step 1: Scenarios.** Add to `$S/scenarios.json`: `m4n`, real4's four options and descriptions with
  `multiSelect: true`, question `Which caches should the session store try?` (no "do you want to", so `PERMISSION_UI`
  does not match); `t2r`, two questions shaped as real4's (headers `Cache`, `Queue`), so tabs are cut at short heights.
- [ ] **Step 2: Capture the missing shapes.** Start `node $S/fakeapi.mjs` in the background, note its pid, and stop it by
  that pid at the end. With `run.sh` (`BIN`, `HOMEDIR`, `TAG` as in `$S/run225.sh`), capture at 60 columns and 12, 14,
  16 and 20 rows every (version, scenario) of {2.1.327 fullscreen (`home327fs`, `-v327`), 2.1.337 (`homev337`, `-v337`),
  2.1.339 (`homev339`, `-v339`)} × {real2, real3, real4, m4n, t2r} that `$S/out/` lacks. Also capture, with `nav.sh`,
  2.1.339 real4 at 60×12, Down pressed three times, to see whether 2.1.339 scrolls its list under a question it keeps
  on screen. Run at most 4 at once; each run uses its own tmux socket.
- [ ] **Step 3: Select.** Per (version, shape): the tallest capture among 12–20 rows whose question line is cut, and the
  shortest whose question line shows (capture up to 40 rows if none does by 20). Plus: `question-huge-2.1.339-60x12`
  (`homev339-v339-huge-12-60`, reads `prompt_hidden` today), `question-4opt-2.1.337-80x20` (the spec's named misread),
  `question-typed-2.1.337-60x12` (`typed-after-paste.txt`), and `question-scrolled-2.1.339-60x12` only if Step 2 shows a
  question line over a list whose row 1 is cut. Copy the `.daemon.txt` file. `grep` the chosen files for `/Users/`, an
  e-mail address and a sign-in name: none.
- [ ] **Step 4: README.** One row per fixture: file, Claude Code version, renderer, columns × rows, scenario, cut or
  whole. A paragraph on the source: a local stub of the Messages API returning a scripted AskUserQuestion, an isolated
  HOME, a private tmux server, captured with `capture-pane -p -e -J -S -100`; no account. Name the existing files too.
- [ ] **Step 5: Readings test.** `dialogCaptures.spec.ts`, one `it.each` over the fixtures, reading
  `{ composer: composerState(c), modal: paneModal(c), messageHold, teamHold, partial: !!question?.partial, question: question?.question ?? null }`
  from `screen.inspect(c)`. Expected:
  - every fixture: `composer: 'absent'`, `modal: null`, `messageHold: 'question_open'`, `teamHold: 'team_waiting_user'`;
  - cut (question line not on screen): `partial: true`, `question: ''`;
  - whole, and `scrolled`: `partial: false`, `question` = the scenario's question as the reader takes it (its line
    nearest the rows).
  Rows are not pinned here: 2.1.339 calls its free-text row "Type something else", which the reader offers as an
  option today; Task 5 fixes and tests that.
- [ ] **Step 6: Core input.** In `input.spec.ts`, a second test beside Task 1's: each Claude fixture above, at its own
  height, through the five routes; none `typed`, the delivery and command holds agreeing.
- [ ] **Step 7:** Run `npx vitest run src/engines/claude/dialogCaptures.spec.ts src/core/input.spec.ts`. Expected: the cut
  2.1.327 and 2.1.337 fixtures fail (`ready`, messageHold `null`), `huge-2.1.339` fails (`prompt_hidden`), the
  `multi-2.1.339` ones fail; whole 2.1.327/2.1.337 ones pass. Record the list.
- [ ] **Step 8:** Commit (red): fixtures, README, both specs.

### Task 3: The tall-draft fallback fails closed, one helper

**Effort:** xhigh (decides whether a person's words are typed into a dialog). **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/engines/kit/pane.ts` (`claudeTallDraftBottom`, `CLAUDE_FOOTER`), `cli/src/engines/claude/composer.ts`
- Test: `cli/src/lib/composerScreen.spec.ts`, `cli/src/engines/claude/draftDialogWords.spec.ts`

**Interfaces:**
- Produces, in `kit/pane.ts`:
  - `export function claudeTallDraftBottom(lines: string[]): number`: the bottom rule of a draft taller than the pane
    (every row above it blank or indented two spaces, as today) only when the rows under it are Claude Code's prompt
    box's: each blank or a footer row (`CLAUDE_FOOTER`), or a popup by `claudePopupOpen`; -1 otherwise.
  - `export function claudePopupOpen(draft: string[], below: string[]): boolean`: composer.ts's `/` and `@` popup test,
    moved unchanged, used by both.
- `CLAUDE_FOOTER` is the one prompt-box evidence pattern; it lives in kit/pane.ts next to `COMPOSER_RULE`, since kit
  imports no engine code. Extend it only with a row read from a real capture, naming the version.

- [ ] **Step 1: Red tests.** In `composerScreen.spec.ts`, next to "is ready with a draft taller than the pane":
  - `[...rows, rule(), '  6. Chat about this', '', 'Enter to select · ↑/↓ to navigate · Esc to cancel']` → `'absent'`;
  - `[...rows, rule(), '  ~/repo main 42%']` (a statusLine) → `'absent'`;
  - `shortPane(question-single.txt)` from `lib/__fixtures__` → `'absent'`;
  - staying green: `[...rows, rule(), '']` → `'ready'`, `[...rows, rule(), '', '  ⏵⏵ auto mode on (shift+tab to cycle)']`
    → `'ready'`, the `/mo` popup → `'popup'`, and `claudeBox('next', ['  ~/repo main 42%'])` → `'ready'`.
  In `draftDialogWords.spec.ts`, for `darwin` and `win32`: `tall([])` with its footer replaced by the statusLine →
  `composerState` `'absent'`, `paneModal` not `null` when the draft's rows say `Do you want to proceed?`.
- [ ] **Step 2:** Run `npx vitest run src/lib/composerScreen.spec.ts src/engines/claude/draftDialogWords.spec.ts`. Expected: the `'absent'` cases fail (`ready`).
- [ ] **Step 3: Commit** the red tests.
- [ ] **Step 4: Implement.** composer.ts's else-branch: with `claudeCappedRule(lines) >= 0`, unchanged; otherwise
  `bottom = claudeTallDraftBottom(lines)`, and -1 is `'absent'`. `claudeBoxBottom` keeps calling the same helper. The
  popup test is `claudePopupOpen` in both. Rewrite the composer.ts comment for the new rule, naming #4872 and the
  2.1.337 capture shape.
- [ ] **Step 5:** Run Step 2's command plus `npx vitest run src/engines/claude src/engines/kit src/lib/composerScreen.spec.ts src/core/input.spec.ts`.
  Expected: Step 1 green, every #4815/#4843/#4850 test green. Task 1's question tests still fail until Task 4.
- [ ] **Step 6: Commit.**

### Task 4: A cut question read from its footer

**Effort:** high. **Depends on:** Task 1.

**Files:**
- Modify: `cli/src/engines/kit/questionPane.ts` (`locateQuestionPane`), `cli/src/engines/claude/screen.ts` (`questionPane`)
- Test: `cli/src/lib/askQuestion.scrollback.spec.ts`, create `cli/src/engines/claude/cutQuestion.spec.ts`

**Interfaces:**
- Produces: `locateQuestionPane` returns `{ view: { kind: 'question', partial: true, question: '', rows, multi, typeRow: null }, at: footer }`
  for any engine when numbered rows sit above the footer, row 1 is not among them, and the footer is at the pane's
  bottom (after it only blank rows or hint rows such as a wrapped `Esc to cancel`). Codex's `enterSubmits` branch is
  unchanged.
- Claude's `questionPane`: a question view with an empty `question` comes back `partial: true` (the spec's "title"
  rule). The text above the first visible row is never taken as the question when row 1 is cut. It keeps dropping a
  dialog with a prompt box under it (Task 3 stops that box being guessed from a dialog's rows).

- [ ] **Step 1: Red tests.**
  - `askQuestion.scrollback.spec.ts`: `parseQuestionPane(shortPane(question-single.txt))` →
    `{ kind: 'question', partial: true, question: '' }`; the same with the footer split after `navigate ·` onto a second
    row `Esc to cancel` → partial; the same with a live box under it (`''`, `'⏺ done'`, `''`, rule, `'❯ '`, rule,
    `'  ? for shortcuts'`) → `null`; Codex's existing partial cases unchanged.
  - `cutQuestion.spec.ts` (Claude): `screen.inspect(shortPane(question-single.txt, 9))` (row 1 at the top, no question
    line) → `question.partial` `true`, messageHold `'question_open'`; `shortPane(question-single.txt, 11)` (question line
    on screen) → `question.question` `'Which drink would you like?'`, `partial` undefined.
- [ ] **Step 2:** Run `npx vitest run src/lib/askQuestion.scrollback.spec.ts src/engines/claude/cutQuestion.spec.ts`. Expected: the new cases fail (`null`; `partial` undefined).
- [ ] **Step 3: Commit** the red tests.
- [ ] **Step 4: Implement** as in Interfaces, inside `locateQuestionPane` (no second parser).
- [ ] **Step 5:** Run Step 2's command plus `npx vitest run src/lib src/engines`. Expected: all green except Task 1's
  composer field (Task 3) and plan/Rewind (Task 6). Every other engine's tests green.
- [ ] **Step 6: Commit.**

### Task 5: Claude Code 2.1.339's question dialogs

**Effort:** high. **Depends on:** Task 2 (fixtures), Task 4 (same files).

**Files:**
- Modify: `cli/src/lib/dialogEnd.ts` (`QUESTION_FOOTER_RE`, `ROW_RES`), `cli/src/engines/kit/questionPane.ts` (`parseRow`,
  `TYPE_ROW`)
- Test: `cli/src/engines/claude/cutQuestion.spec.ts`

**Interfaces:**
- `QUESTION_FOOTER_RE` also matches 2.1.339's multi-select footer `↑/↓ to navigate · Space to toggle · Esc to cancel`.
- `parseRow` and `ROW_RES` take 2.1.339's scroll marker before a row's number (`  ↓ 2. Memcached`, `$S/out/home-s4d-12-100.daemon.txt`; `↑` likewise).
- `TYPE_ROW` also matches 2.1.339's free-text row `Type something else` (`$S/out/home-s4d-24-100.visible.txt`, row 5
  of 4 options), so it comes back as `typeRow` and never among `rows`, whole or cut. The other engines' free-text
  labels still match.
- If Task 2 committed `question-scrolled-2.1.339-60x12` (2.1.339 drawing its question over a list whose row 1 is cut):
  that question line is read as the question and announced with the rows it shows, from the dialog's header
  (`Ask · Cache`) down; otherwise this case is not built.

- [ ] **Step 1: Red tests** in `cutQuestion.spec.ts`: `question-multi-2.1.339-*` → messageHold `'question_open'`, `question.multi` `true`;
  `question-huge-2.1.339-60x12` → `'question_open'`, `partial` `true` (not `prompt_hidden`); a whole 2.1.339 fixture with
  a `↓ 2.` row → that row's label among `question.rows`; `scrolled`, if present → its question, `partial` false.
  The free-text row, for a whole `question-4opt-2.1.339-*` fixture and a cut one whose last row shows it: no
  `question.rows` label is `Type something else`, the whole one has 4 rows, and `question.typeRow.label` is
  `Type something else`; the dial is offered only real options.
- [ ] **Step 2:** Run `npx vitest run src/engines/claude/cutQuestion.spec.ts src/engines/claude/dialogCaptures.spec.ts`. Expected: Step 1's cases and Task 2's 2.1.339 rows fail.
- [ ] **Step 3: Commit** the red tests.
- [ ] **Step 4: Implement.** Comments name 2.1.339 and the capture each shape was read from.
- [ ] **Step 5:** Run `npx vitest run src/lib src/engines`. Expected: green but Task 6's two cases (and the composer
  field until Task 3 is on the branch).
- [ ] **Step 6: Commit.**

### Task 6: Plan approval and Rewind on a short pane

**Effort:** high. **Depends on:** Task 3 (`kit/pane.ts`).

**Files:**
- Modify: `cli/src/engines/kit/pane.ts` (`paneModal`, `latestPromptLine` or `inspectPane`)
- Test: `cli/src/engines/kit/pane.spec.ts`

**Interfaces:**
- `paneModal` drops the first line of what it reads only when a prompt line or a box was found (that line is the
  prompt or the rule). With neither, the first row is the dialog's own top: the plan prompt's question in
  `shortPane(permission-claude-plan.txt)` reads `'permission'`.
- The Rewind list's ` ❯ (current)` (indented one column, italic) is never Claude Code's prompt: for `claude`, a prompt
  row has its `❯` at the edge, as `composer.ts` and `claudeBoxBottom` read it. Other engines unchanged.

- [ ] **Step 1: Red tests** in `pane.spec.ts`: `paneModal('claude', shortPane(permission-claude-plan.txt))` → `'permission'`;
  `inspectPane('claude', shortPane(CLAUDE_REWIND_LIST)).idle` → `false`; staying green: an empty Claude box with its dim
  placeholder → `idle: true`; a full-height plan capture → `'permission'`.
- [ ] **Step 2:** Run `npx vitest run src/engines/kit/pane.spec.ts`. Expected: the first two fail (`null`, `true`).
- [ ] **Step 3: Commit** the red tests.
- [ ] **Step 4: Implement.**
- [ ] **Step 5:** Run `npx vitest run src/engines src/lib src/core/input.spec.ts`. Expected: all green, Task 1's six included once Tasks 3–5 are on the branch.
- [ ] **Step 6: Commit.**

### Task 7: Every real capture through the new readers (a script, not a test)

**Effort:** medium. **Depends on:** Tasks 2, 3, 5, 6. Commits nothing.

A script, because the captures are 3.7 MB of near-duplicates in a disposable scratchpad: committed, they would not be a
small set, and the fixtures of Task 2 are the lasting test. Its output goes in the pull request as evidence.

**Files:** create `$S/sweep.mts` only.

- [ ] **Step 1:** `sweep.mts <checkout>`: for every `*.txt` in `$S/out/`, the 587 real captures (285 daemon, 285
  visible, 17 nav and typed; never the `.meta` files) plus Task 2's new ones, read with `<checkout>`'s `screen.inspect`, `composerState` and `paneModal` (as
  `$S/probe.mts` does), and time `screen.inspect` (median µs over 20 reads per capture). Print one JSON line per capture,
  then the groups (as the summary of `all.out` by home and scenario) and three counts that must be 0:
  - a capture whose last rows show a dialog footer (`Esc to cancel`) reading `ready` or `popup`, or messageHold `null`;
  - a dialog capture with only blank rows under its inner rule (the spec's check of its evidence rule);
  - a capture of an empty prompt box (`home-prev-*`, `typed-after-enter.txt`) reading anything but `ready` with
    messageHold `null`.
- [ ] **Step 2:** Run it on the base (a detached worktree of `e3de541d92` in the scratchpad, `node_modules` cloned per
  joining.md, removed after) and on the branch head. Expected: base shows the misreads (2.1.327/2.1.337 `ready`, 2.1.339
  `prompt_hidden` and `permission_open`); head shows 0, 0, 0. The median reading time on both goes in the PR; a slower
  reading is named there with its cause.
- [ ] **Step 3:** Report both outputs' groups, the counts and the timings for the pull request. The PR also says the
  short-pane cases are real captures from fake-API runs at 8–24 rows, with shorter crops taken from them.

---

## Verification

- **Local gates** (`python3 scripts/local-checks.py --list` for `cli/src/engines/claude/composer.ts`,
  `cli/src/engines/claude/screen.ts`, `cli/src/engines/kit/pane.ts`, `cli/src/engines/kit/questionPane.ts`,
  `cli/src/lib/dialogEnd.ts`, `cli/src/testing/shortPane.ts`, `cli/src/core/input.spec.ts`): `cli-core`,
  `npm run test:core` in `cli/`, because `core/input.spec.ts` changes. Run once on the final head; record it in the PR.
- **Unit:** the CLI unit suite runs in PR CI; locally run only the specs each task names.
- **End to end, local (Mac):** `cd cli && TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/composer.e2e.ts e2e/questions.e2e.ts`:
  real isolated daemons, private tmux servers and the fake Claude Code and Codex (`e2e/harness/fakeEngine.mjs`), no
  account or backend. Shows a message is still typed into Claude Code's box and held over its dialog, and a question is
  still announced and answered. No GitHub workflow runs these two alone.
- **Full CLI end-to-end suite** ([what PR CI does not run](../validation-and-release.md#what-pr-ci-does-not-run)): one
  **Actions → CLI end to end → Run workflow** on the final head. Every Claude Code delivery's hold reads these readers,
  and the PM releases the CLI right after the merge, before a nightly can run.
- **Real software:** Task 7, the readers over every capture the real Claude Code binaries (2.1.225–2.1.339) drew against
  the fake API; no account, no backend.
- **Platforms:** macOS, Linux and Windows run the same readers. The Windows `>` box is tested through `win32` cases (Task
  3); no Windows-only code changes, so no VM run. Desktop, mobile and the backend do not change.
- **Production:** no check needs it.
- **Proposal for the final report, not built here:** an end-to-end test of a cut dialog, with the fake engine
  (`e2e/harness/fakeEngine.mjs`) drawing its question on the alternate screen at a short height, so a delivery to it is
  shown held through a real daemon.
- **Not applicable:** CLI coverage gates other than `test:core` (no file in their areas), serial/PTY/process images,
  guest, Desktop, Harness Device, VS Code.

