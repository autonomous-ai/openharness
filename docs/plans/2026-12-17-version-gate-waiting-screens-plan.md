# A Claude Code or Codex version counts as verified only with its waiting screens read (#5625) Implementation Plan

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** a raise of `NEWEST_VERIFIED_CLAUDE` or `NEWEST_VERIFIED_CODEX` past today's versions fails the CLI suite
until every waiting-screen candidate the vendor's own sources add has an outcome in a ledger, and every outcome holds.

**Architecture:** pure parsers under `cli/src/engines/waitingScreens/` turn Claude Code's CHANGELOG and Codex's
`codex-rs/tui/src` into sources; a script (`cli/scripts/list-waiting-screens.ts`) fetches the vendor text once and
writes a snapshot fixture per verified version. A ledger per engine maps sources to screens and outcomes, and the pure
`verifyProblems` compares a version's snapshot with the baseline's and checks the ledger, running Harness's own readers
on the captures that exist today. One spec per engine asserts no problems at its `NEWEST_VERIFIED_*`. Offline in the
suite; only the lister reaches GitHub.

**Tech Stack:** TypeScript (Node 22.15+), vitest, `git` (lister only). `cli/` only.

**Spec:** [docs/plans/2026-12-17-version-gate-waiting-screens-design.md](2026-12-17-version-gate-waiting-screens-design.md).
Read it before any task.

## Global Constraints

- Everything lives in `cli/` (and the doc section in `docs/engines.md`). Nothing in the root `scripts/` or `.github/`.
- No edit to `cli/src/engines/*/screen.ts`, any capture, any fixture `README.md`, `cli/src/cable/quotaStop.ts` or
  `cli/src/cable/ringCounts.ts`: #5622 and #5623 change those in parallel. They are read only here.
- No capture is moved, renamed or taken again. No raise of either verified version. `WAITING_SCREENS_BASELINE` is
  `{ claude: '2.1.351', codex: '0.174.0' }` and never moves up.
- `NEWEST_VERIFIED_CLAUDE = '2.1.351'`, the constant only: no bucket, no counter, no backend change.
  `NEWEST_VERIFIED_CODEX` stays `'0.174.0'`; `codexVersionBucket` and its counter contract stay as they are.
- A verified version is one exact version: the check reads the snapshot of that version string, nothing else.
- Version order through `parseVersion` and `versionAtLeast` (`cli/src/engines/kit/runtime.ts`): one way, no new
  comparer.
- No network in any spec. The lister clones into a `mkdtemp` folder of its own and removes it by that exact path,
  also on failure; one shallow, sparse, blob-less clone per run, no per-file requests.
- Work from `cli/`. If `node` is not on PATH, prefix `PATH=/Users/macken/.harness/runtime/node-v24.22.3-darwin-arm64/bin:$PATH`
  (Node 24.22.3; `package.json` engines `>=22.15.0 <27`). `cli/node_modules`: the main checkout had none on
  2026-12-17; follow docs/joining/roles.md (clone if the main checkout has one by then, else `npm ci` once).
- Tests: `npx vitest run <files>`. The Mac Studio's environment already sets `HARNESS_TEST_WORKERS=4`. No fixed sleeps.
- Comments say why. Vendor names intact: Claude Code, Codex. No personal names or accounts in code, fixtures or
  messages.
- Every commit ends with `Harness-Agent: Builder13 (builder, Claude Code, tab openharness-01)`.
- Platforms: no runtime change. The check runs where the CLI suite runs (Linux in PR CI, macOS locally); the lister
  is a developer step on macOS or Linux.

## Decisions this plan makes (spec: "Left to the builder")

1. **Claude Code's waiting words**, fixed on CHANGELOG lines to 2.1.351 (case-insensitive):
   `/\b(?:dialogs?|prompts?|approvals?|approve[sd]?|confirm(?:s|ation)?|consent|warnings?|menus?|pickers?|asks?|sign-in|questions?|survey|first-run)\b|\bwaits? for you\b/i`.
   The spec's list plus `ask` ("Changed Claude to ask before it uses a worktree…", 2.1.341), `question(s)` ("Changed
   the question about your organization's managed settings at startup…", 2.1.339), `survey` (2.1.334), `first-run`
   (2.1.323) and `wait(s) for you` (2.1.325): real waits the spec's list missed. To 2.1.351 it lists 472 bullets,
   about 5-10 a version.
2. **A bracketed bullet** (`- [VSCode] Added …`, `[Remote Control]`, `[Claude Tag]`, …) is another surface than the
   terminal Harness reads; it does not start with `Added` or `Changed` and is not a source.
3. **Claude Code is fetched at its tag `v<version>`** (`v2.1.350` and `v2.1.351` exist; the tag's CHANGELOG has its own
   section). `vendorRef` is `<owner>/<repo>@<tag> <commit sha>`, e.g.
   `anthropics/claude-code@v2.1.351 f137c10a150190fd550ee3c79f04e5e9dbbb3976`,
   `openai/codex@rust-v0.174.0 2d42293d1d32079068f1e4ed8aa70fdbf146ec01`.
4. **Codex's patterns**, fixed on `codex-rs/tui/src` at rust-v0.174.0 and rust-v0.178.0:
   - test code is not read: a file whose path matches `/(?:^|\/)tests\/|(?:^|[\/_])tests?(?:_\w+)?\.rs$/`
     (`tests/…`, `tests.rs`, `*_tests.rs`, `test_support.rs`, `*_test_support.rs`, `test_backend.rs`), and in other
     files every item after a column-0 `#[cfg(test)]` (and any column-0 attributes under it), through the first
     column-0 line that ends with `;` or `}` (trailing spaces ignored);
   - `view:<Type>`: `/^impl(?:<[^>]*>)?\s+BottomPaneView(?:<[^>]*>)?\s+for\s+(\w+)/m`;
   - `loop:<path>`: a call `/(?<!self)\.(?:[a-z]+_)?(?:event|input)_stream\(\)/` (Codex's own loops use
     `event_stream()`, `prompt_event_stream()` and `input_stream()`: `update_prompt.rs`, `startup_hooks_review.rs` and
     `onboarding/onboarding_screen.rs` use the last; `tui.rs` defines them on `self`), or an onboarding step,
     `/^impl(?:<[^>]*>)?\s+StepStateProvider\s+for\s/m` (the spec's "the onboarding steps likewise");
   - `select:<path>`: `/\bSelectionViewParams\s*\{/`.
   Paths are relative to `codex-rs/tui/src`, `/`-separated. At 0.174.0: 21 view, 18 loop, 54 select (93); at
   0.178.0: 101, the 8 more being `loop:app/agents_overview_loading.rs`, `loop:app/cloud_switch_wait.rs`,
   `loop:app/event_dispatch.rs`, `select:app/reconnect.rs`, `select:chatwidget/cloud_plugins.rs`,
   `select:chatwidget/model_popup_state.rs`, `select:chatwidget/reconnect.rs`, `select:dot/reactions.rs`.
5. **A source's `text`**: Claude, the bullet after `- `, trailing whitespace trimmed (also what the id hashes); Codex,
   the first matching line, trimmed. `where`: `CHANGELOG.md ## <version>`, or `codex-rs/tui/src/<path>`.
6. **One check spec per engine** (`claude.spec.ts`, `codex.spec.ts`) in place of one `check.spec.ts`, so the two
   seeds land apart.
7. **A capture's `key` is optional**: it picks `QUOTA_CASES` rows by their `row`; a string export
   (`CLAUDE_ACCOUNT_PROMPT`) has none. Fixture modules are reached through a fixed map in `readCapture.ts`.
8. **A capture's `version`** comes from its file name, its README, its module's doc, or the version banner the capture
   shows (`permission-claude.txt` shows `v2.1.232`, `permission-codex.txt` `v0.147.0`). A name that gives only a minor
   (`codex-0165-…`) states `0.165.0`, the lowest it can be.
9. **A seed screen's `since`**: for Claude Code the first CHANGELOG version #5622 gives it, else its oldest capture's
   version; for Codex its oldest capture's version, else the baseline (`0.174.0`).
10. **The `quota` reader** is `failedKindOf(text, now) !== 'other'` (`cable/ringCounts.ts`: `quotaStop` first, then
    Codex's capacity sentence), so both quota stops and "Selected model is at capacity" read as `quota` (Leader01,
    2026-12-17, on the plan).
11. **Not shipped:** `build-bundle.mjs` bundles from `src/entry.ts`, `src/leanEntry.ts`, `src/leanCoreEntry.ts` and
    `src/inboxEntry.ts`; nothing they reach imports `engines/waitingScreens/`, so none of it is in `cli.js`.

## Review Focus

1. **A CHANGELOG with CRLF line ends or trailing spaces**: the same sources and ids as its LF twin. Test: Task 2
   `reads a CRLF CHANGELOG as its LF twin`.
2. **A tag whose CHANGELOG has no section for its own version**: the lister fails naming it and writes no snapshot.
   Test: Task 2 `throws when the CHANGELOG has no section for the version`.
3. **Codex test code beside real code**: a one-line `#[cfg(test)] mod tests;` mid-file, a multi-line `#[cfg(test)]` fn
   returning `SelectionViewParams` (rust-v0.178.0 `keymap_setup/picker.rs`), an indented `impl BottomPaneView` in a test
   module. None is a source; the real code after them still is. Tests: Task 3 `reads the real code after a one-line
   test module`, `skips a multi-line test fn whose signature names SelectionViewParams`, `skips a view in a test module`.
4. **A lister run that fails midway** (no such tag, no network, no `git`): exit non-zero, no snapshot written, its temp
   folder gone, every git call bounded. Check: Task 7 step 4.
5. **A ledger mistake** (a version that is not one, a screen listed twice, a capture path out of `cli/src`, an
   export or key that names nothing): a problem, never a crash or a pass. Tests: Task 5 `a since that is not a
   version…`, `a screen listed twice…`; Task 6 `a path out of cli/src is missing`, `an export or key that names nothing
   is missing`.

---

## Files and task map

| File | Task | What |
| --- | --- | --- |
| `cli/src/engines/waitingScreens/ledger.ts` | 1 | types, `WAITING_SCREENS_BASELINE` |
| `cli/src/engines/waitingScreens/claudeSources.ts`, `claudeSources.spec.ts` | 2 | CHANGELOG parser |
| `cli/src/engines/waitingScreens/codexSources.ts`, `codexSources.spec.ts` | 3 | `tui/src` parser |
| `cli/src/engines/waitingScreens/snapshot.ts`, `snapshot.spec.ts` | 4 | build, write text, read committed snapshots |
| `cli/src/engines/waitingScreens/verify.ts`, `verify.spec.ts` | 5 | `verifyProblems`, the red-then-green test |
| `cli/src/engines/waitingScreens/readCapture.ts`, `readCapture.spec.ts` | 6 | the readers per kind |
| `cli/scripts/list-waiting-screens.ts` | 7 | the lister |
| `cli/src/engines/claude/__fixtures__/screen-sources-2.1.351.json` | 8 | Claude Code's baseline snapshot (lister output) |
| `cli/src/engines/codex/__fixtures__/screen-sources-0.174.0.json` | 9 | Codex's baseline snapshot (lister output) |
| `cli/src/engines/waitingScreens/claude.ts`, `claude.spec.ts`, `cli/src/devices/claudePlugin.ts` | 10 | Claude Code's ledger, its check, `NEWEST_VERIFIED_CLAUDE` |
| `cli/src/engines/waitingScreens/codex.ts`, `codex.spec.ts`, `cli/src/devices/codexPlugin.ts` | 11 | Codex's ledger, its check, the comment |
| `docs/engines.md` | 12 | "Verifying a new Claude Code or Codex version" |

Dependencies: 1 → 2, 3, 4, 5, 6. 7 needs 2, 3, 4. 8 and 9 need 7. 10 needs 4, 5, 6, 8. 11 needs 4, 5, 6, 9. 12 needs
none. Longest chain: 1 → 2 → 7 → 8 → 10 (or 1 → 3 → 7 → 9 → 11), five tasks.

---

### Task 1: The ledger's types and baseline (effort: medium)

**Files:** Create `cli/src/engines/waitingScreens/ledger.ts`. No test: types and one constant, no behavior; one commit.

**Interfaces — Produces** (every later task uses these names):

```ts
import type { PersonDialog } from '../facets/screen.js'

export type Engine = 'claude' | 'codex'
export type Kind = 'question' | 'permission' | 'queued' | 'quota' | PersonDialog
export type Capture =
  | { file: string; version: string }                                   // file: a path under cli/src
  | { file: string; export: string; key?: string; version: string }     // one entry of a fixture module
export type Outcome =
  | { read: Kind; captures: readonly Capture[] }
  | { read: Kind; fromSource: string; captures: readonly Capture[] }
  | { notAWait: string }
  | { open: string }                                                    // '#<item>'
export interface Screen { id: string; since: string; sources: readonly string[]; outcome: Outcome }
export interface Source { id: string; version?: string; where: string; text: string }
export interface Snapshot { engine: Engine; version: string; vendorRef: string; sources: readonly Source[] }
export type CaptureRead = 'reads' | 'misread' | 'missing'
export type ReadCapture = (engine: Engine, capture: Capture, kind: Kind) => CaptureRead
export const WAITING_SCREENS_BASELINE: Readonly<Record<Engine, string>> = { claude: '2.1.351', codex: '0.174.0' }
```

- [ ] **Step 1:** Write the file with a doc comment per type in the spec's words (Source, Screen, Snapshot, Baseline).
  `WAITING_SCREENS_BASELINE`'s comment: today's verified versions, which the check grandfathers; it never moves up,
  and a raise of a verified version above it is what the check bites on.
- [ ] **Step 2:** `npm run typecheck` passes. Commit.

### Task 2: Claude Code's sources from its CHANGELOG (effort: high, needs Task 1)

**Files:** Create `cli/src/engines/waitingScreens/claudeSources.ts`, `claudeSources.spec.ts`.

**Interfaces — Produces:** `export const CLAUDE_WAIT_WORDS: RegExp` (decision 1);
`export function claudeSources(changelog: string, version: string): Source[]`: every `- Added…` or `- Changed…` bullet
under a `## X.Y.Z` heading at or below `version` whose text matches `CLAUDE_WAIT_WORDS`, in file order, each
`{ id: '<X.Y.Z>:<first 8 hex of sha256(text)>', version: 'X.Y.Z', where: 'CHANGELOG.md ## X.Y.Z', text }`. `\r` is
dropped before reading. Throws `Error('CHANGELOG.md has no section for <version>')` when no heading names `version`.

- [ ] **Step 1: Write the failing tests**, over small CHANGELOG strings built from these real lines (text after `- `):
  - `lists an Added or Changed bullet that names a waiting surface`: these bullets, each copied whole from the
    CHANGELOG under its own heading (scratch copy:
    `/private/tmp/claude-502/s/645565076655/scratchpad/vendor/claude/CHANGELOG.md`, line numbers there), each with its
    id, which pins the hash rule:
    - 2.1.349, line 15, `Added a sign-in prompt when an MCP server …` → `2.1.349:23c08138`;
    - 2.1.347, line 211, `Added a prompt to allow an action that auto mode blocked …` → `2.1.347:08c425a4`;
    - 2.1.341, line 567, `Changed Claude to ask before it uses a worktree of another repository …` (`ask`) →
      `2.1.341:6c660cd4`;
    - 2.1.339, line 748, `Changed the question about your organization's managed settings at startup …` (`question`)
      → `2.1.339:1d1e0ac3`;
    - 2.1.334, line 1382, `Changed the survey's question …` (`survey`); 2.1.325, line 3167, `Changed "Always allow" in
      Desktop, IDE and SDK hosts …` (`wait for you`); 2.1.323, line 3447, `Changed first-run setup in Terminal.app …`
      (`first-run`): listed, ids not pinned.
    Assert the whole Source for the first: `version`, `where: 'CHANGELOG.md ## 2.1.349'`, `text`.
  - `skips Fixed bullets, other surfaces and bullets that name no waiting surface`: `Fixed text typed while the
    rewind menu is open getting lost or moving the menu's selection: it now closes the menu and goes into the prompt`
    (2.1.349); `[Remote Control] Changed archiving a working, connected session from its menu to ask first; the
    question says the session may keep running on your computer`; `Added \`CLAUDE_CODE_WEB_SEARCH_MODEL\` to choose
    the model that runs web searches and summarizes the results` (2.1.349); `Added a \`UserPromptSubmit\` field` (a word
    inside a name is no match) → `[]`.
  - `takes the versions up to the one asked, by number`: sections 2.1.352, 2.1.100, 2.1.99, asked `2.1.100` → the
    2.1.100 and 2.1.99 bullets only.
  - `reads a CRLF CHANGELOG as its LF twin`: the first case's text with `\r\n` and trailing spaces → `toEqual` the LF
    result.
  - `throws when the CHANGELOG has no section for the version`: asked `2.1.352` of a CHANGELOG whose newest is 2.1.351.
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/claudeSources.spec.ts` fails (module not found).
- [ ] **Step 3:** Implement with `createHash('sha256')` from `node:crypto`; versions through `parseVersion` /
  `versionAtLeast`.
- [ ] **Step 4:** The spec passes. Commit.

### Task 3: Codex's sources from `codex-rs/tui/src` (effort: high, needs Task 1)

**Files:** Create `cli/src/engines/waitingScreens/codexSources.ts`, `codexSources.spec.ts`.

**Interfaces — Produces:** `export function isTestFile(path: string): boolean`;
`export function withoutTests(text: string): string`;
`export function codexSources(files: ReadonlyArray<{ path: string; text: string }>): Source[]`: for each non-test
file, in input order, its `view:`, `loop:` and `select:` sources (decision 4), `where: 'codex-rs/tui/src/<path>'`,
`text` the first matching line trimmed, no `version`. Every match is returned; `snapshotOf` (Task 4) drops repeats.

- [ ] **Step 1: Write the failing tests** over small inputs in the shapes of the real files (rust-v0.174.0 and
  rust-v0.178.0; scratch copy of 0.178.0 at `/private/tmp/claude-502/s/645565076655/scratchpad/vendor/codex/src/codex-rs/tui/src`):
  - `names a bottom-pane view by its type`: `impl BottomPaneView for ApprovalOverlay {` in
    `bottom_pane/approval_overlay.rs` → `{ id: 'view:ApprovalOverlay', where: 'codex-rs/tui/src/bottom_pane/approval_overlay.rs', text: 'impl BottomPaneView for ApprovalOverlay {' }`.
  - `names a file that runs its own loop`: `    let events = tui.prompt_event_stream();` (`cwd_prompt.rs`),
    `    let mut events = tui.input_stream();` (`update_prompt.rs`), `        let events = tui.event_stream();`
    (`daemon_recovery.rs`), `impl StepStateProvider for AuthModeWidget {` (`onboarding/auth.rs`) → `loop:<path>` each.
  - `does not take the streams' own definitions for a loop`: `tui.rs` with `pub fn event_stream(&self) -> …` and
    `        Box::pin(self.input_stream())` → `[]`.
  - `names a file that builds a selection list`: `    SelectionViewParams {` in `chatwidget/rate_limits.rs` →
    `select:chatwidget/rate_limits.rs`; `use crate::bottom_pane::SelectionViewParams;` alone → `[]`.
  - `reads no test file`: the same view line in `chatwidget/tests/popups_and_settings.rs`, `app/tests.rs`,
    `resume_permissions_tests.rs`, `app/test_support.rs`, `custom_terminal_test_support.rs` → `[]`; in
    `status/latest.rs` → one source.
  - `skips a view in a test module`: `#[cfg(test)]\nmod tests {\n    impl BottomPaneView for TestPane {\n    }\n}` → `[]`.
  - `reads the real code after a one-line test module`: `#[cfg(test)]\nmod tests;\n` then
    `fn f() {\n    SelectionViewParams {\n    };\n}` → one `select:` source.
  - `skips a multi-line test fn whose signature names SelectionViewParams`: `#[cfg(test)]\npub(crate) fn
    build_keymap_picker_params(\n    a: &A,\n) -> SelectionViewParams {\n    x(a)\n}\n` → `[]`; the same with a real fn
    after it that builds one → one source.
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/codexSources.spec.ts` fails (module not found).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The spec passes. Commit.

### Task 4: Snapshots (effort: medium, needs Task 1)

**Files:** Create `cli/src/engines/waitingScreens/snapshot.ts`, `snapshot.spec.ts`.

**Interfaces — Produces:**
- `snapshotOf(engine: Engine, version: string, vendorRef: string, sources: readonly Source[]): Snapshot`: sources
  sorted by id in code-unit order (`a < b`, never `localeCompare`), the first of each id kept.
- `snapshotText(snapshot: Snapshot): string`: JSON with keys in the order `engine, version, vendorRef, sources` and
  each source `id, version?, where, text`, two-space indent, one `\n` at the end.
- `snapshotFolder(engine: Engine): string` → absolute `cli/src/engines/<engine>/__fixtures__/` (from `import.meta.url`);
  `snapshotFile(engine: Engine, version: string): string` → `<folder>/screen-sources-<version>.json`.
- `readSnapshots(engine: Engine, folder = snapshotFolder(engine)): Snapshot[]`: every
  `/^screen-sources-(\d+\.\d+\.\d+)\.json$/` in the folder; throws an error naming the file when its JSON does not
  parse, its `engine` is not `engine`, or its `version` is not the name's.

- [ ] **Step 1: Write the failing tests:** `sorts sources by id and keeps the first of an id`; `writes the fields in a
  fixed order, two-space JSON, one newline at the end` (exact string for a one-source snapshot); `names the file of an
  engine's version` (ends with `engines/codex/__fixtures__/screen-sources-0.174.0.json`); `reads every snapshot of an
  engine and nothing else` (a temp folder from `mkdtempSync` holding two snapshots, a `question-x.txt` and a
  `screen-sources-notes.md`); `names the file that holds another engine's or another version's snapshot` (two cases,
  `toThrow(/screen-sources-0.174.0.json/)`).
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/snapshot.spec.ts` fails (module not found).
- [ ] **Step 3:** Implement. `readSnapshots` only reads.
- [ ] **Step 4:** The spec passes. Commit.

### Task 5: The check, `verifyProblems` (effort: high, needs Task 1)

**Files:** Create `cli/src/engines/waitingScreens/verify.ts`, `verify.spec.ts`.

**Interfaces — Produces:**
`verifyProblems(engine: Engine, version: string, ledger: readonly Screen[], snapshots: readonly Snapshot[], baseline: string, read: ReadCapture): string[]`.
Pure: no file or network access. Problems, in this order, with this exact text (`label` is a capture's `file`, or
`<file> <export>` and ` "<key>"` when it has one):
1. `no <engine> snapshot for <version>`; `no <engine> snapshot for the baseline <baseline>` (snapshots matched by
   exact `version` string).
2. With both snapshots: each source of `version`'s snapshot whose id is not in the baseline's and in no screen's
   `sources`, in snapshot order: `<engine> <version>: source <id> (<where>) is new since <baseline> and no screen maps it`.
3. Then per screen, in ledger order:
   - `screen <id>: listed twice` (at its second and later entries);
   - `screen <id>: since "<since>" is not a version` (and no `since` comparison for it);
   - `open`: `screen <id>: open, but since <since> is above the baseline <baseline>`;
     `screen <id>: open names no item (#<digits>): "<open>"` unless it matches `/^#\d+$/`;
   - `read`: `screen <id>: reads as <kind> with no capture`; per capture, first its version
     (`screen <id>: capture <label> "<version>" is not a version`, or `screen <id>: capture <label> is from <version>,
     before since <since>`), then `read(engine, capture, kind)`: `missing` → `screen <id>: capture <label> is missing`,
     `misread` → `screen <id>: capture <label> does not read as <kind>`; `fromSource` blank →
     `screen <id>: fromSource names no source`;
   - `notAWait` blank (after trim) → `screen <id>: notAWait gives no reason`;
   - each id in `sources` found in no snapshot → `screen <id>: source <sourceId> is in no <engine> snapshot`.

- [ ] **Step 1: Write the failing tests.** Fixtures in the spec: a 0.174.0 snapshot with `view:ApprovalOverlay`; a
  fake `read` that answers `missing` for `missing.txt`, `misread` for `misread.txt`, else `reads`.
  - **The red-then-green test** `a version past the baseline with a new source no screen maps does not count as
    verified`: a 0.175.0 snapshot holding the baseline's source and
    `{ id: 'view:NewPrompt', where: 'codex-rs/tui/src/new_prompt.rs', text: 'impl BottomPaneView for NewPrompt {' }`,
    an empty ledger → `['codex 0.175.0: source view:NewPrompt (codex-rs/tui/src/new_prompt.rs) is new since 0.174.0 and no screen maps it']`.
  - `the same version counts as verified once a screen maps its new source` (`notAWait: 'person-started'`, since
    0.175.0) → `[]`.
  - One case per rule, each breaking only that rule: `a patch above the verified version has no snapshot of its own`
    (0.174.1); `no baseline snapshot`; `open past the baseline`; `open that names no item` (`'5622'`); `read with no
    capture`; `a capture that is missing`; `a capture older than since`; `a capture that does not read as its kind`;
    `a blank notAWait`; `a blank fromSource`; `a source id in no snapshot`.
  - Review Focus 5: `a since that is not a version is a problem, not a crash` (`'2.1'`); `a capture version that is not
    a version is a problem`; `a screen listed twice is a problem`.
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/verify.spec.ts` fails (module not found). Keep this
  output for the PR: it is the issue's red.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** The spec passes (the issue's green). Commit.

### Task 6: The readers, `readCapture` (effort: high, needs Task 1)

**Files:** Create `cli/src/engines/waitingScreens/readCapture.ts`, `readCapture.spec.ts`.

**Interfaces — Consumes:** `screen` from `../claude/screen.js` and `../codex/screen.js`; `isApprovalDialog` from
`../kit/questionPane.js`; `failedKindOf` from `../../cable/ringCounts.js`; `QUOTA_CASES` (`../../cable/__fixtures__/quotaStops.js`)
and `../../lib/__fixtures__/takeoverScreens.js` as modules. **Produces:** `export const readCapture: ReadCapture`.

- A `{ file }` capture: `file` must match `/^[\w.-]+(?:\/[\w.-]+)*$/` with no `..` segment, and exist under
  `cli/src` (resolved from `import.meta.url`), else `missing`. Its text is read as a pane.
- A `{ file, export, key? }` capture: `file` must be a key of the module map
  (`'cable/__fixtures__/quotaStops.ts'`, `'lib/__fixtures__/takeoverScreens.ts'`), and `export` one of its exports,
  else `missing`. A string export is a pane. `QUOTA_CASES` with `key`: the rows whose `row` is `key` (none: `missing`),
  each a quota text; without `key`: `missing`.
- A pane reads as: `question` when `inspect(text).question` is a question view and not `isApprovalDialog`;
  `permission` when it is one and `isApprovalDialog`; `queued` when `.queued` is set; a `PersonDialog` when `.dialog`
  is it; never `quota`. A quota row reads only as `quota`, when `failedKindOf(row.text, row.now) !== 'other'` (decision
  10). Any other pairing is `misread`. Every row of a key must read for `reads`.

- [ ] **Step 1: Write the failing tests** on real captures: `reads lib/__fixtures__/permission-claude.txt as a Claude
  Code permission and not a question`; `reads engines/claude/__fixtures__/usage-limit-menu-2.1.346-100x30.txt as a
  question and not a permission`; `reads engines/claude/__fixtures__/trust-2.1.347-100x30.txt as trust and not
  sign_in`; `reads takeoverScreens.ts CLAUDE_ACCOUNT_PROMPT as account`; `reads
  engines/codex/__fixtures__/async-question-queued-0.174.0-100x30.txt as queued, and
  codex-0.172.0-approval-100x30.txt as a permission and not queued`; `reads the QUOTA_CASES rows "Codex no time" and
  "Codex selected model at capacity" as quota, and "Not a stop" as no quota` (`misread`); `a pane is never quota and
  a quota row never a pane's kind`; `a path out of cli/src is missing` (`../package.json`, `/etc/hosts`,
  `lib/../../package.json`); `a file that does not exist is missing`; `an export or key that names nothing is
  missing` (unknown module, unknown export, `QUOTA_CASES` with no key, a key with no row).
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/readCapture.spec.ts` fails (module not found).
- [ ] **Step 3:** Implement. Read files with `readFileSync(new URL(...))`; no other IO.
- [ ] **Step 4:** The spec passes. Commit.

### Task 7: The lister script (effort: high, needs Tasks 2, 3, 4)

**Files:** Create `cli/scripts/list-waiting-screens.ts`. No unit test: the script only fetches and writes (spec); its
logic is Tasks 2-4's. Its checks are step 4 here and Tasks 8 and 9.

**Interfaces — Consumes:** `claudeSources`, `codexSources`, `snapshotOf`, `snapshotText`, `snapshotFile`.

- [ ] **Step 1:** Write it, run as `npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>` from `cli/` (the
  header comment says so, and that it needs `git` and the network, on macOS or Linux):
  - arguments: `claude` or `codex`, and `/^\d+\.\d+\.\d+$/`; else print the usage and exit 2;
  - `const dir = mkdtempSync(join(tmpdir(), 'waiting-screens-'))`; everything after in `try`, and
    `finally { rmSync(dir, { recursive: true, force: true }) }`, after checking `dir` is not empty and starts with
    `tmpdir()`;
  - git through `execFileSync('git', args, { timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })`:
    `-c advice.detachedHead=false clone --quiet --depth 1 --filter=blob:none --sparse --branch <tag> <url> <dir>/repo`,
    then `-C <dir>/repo sparse-checkout set` with `--no-cone /CHANGELOG.md` (Claude Code, `https://github.com/anthropics/claude-code`,
    tag `v<version>`) or `codex-rs/tui/src` (Codex, `https://github.com/openai/codex`, tag `rust-v<version>`), then
    `-C <dir>/repo rev-parse HEAD` for `vendorRef` (decision 3);
  - Codex: `readdirSync(root, { recursive: true })`, `.rs` files only, sorted, paths `/`-separated;
  - `writeFileSync(snapshotFile(engine, version), snapshotText(...))`, then print `wrote <path>: <n> sources`.
- [ ] **Step 2:** `npm run typecheck` passes (`tsconfig.check.json` includes `scripts/`).
- [ ] **Step 3:** `npx tsx scripts/list-waiting-screens.ts codex` and `… gemini 1.0.0` print the usage and exit 2.
- [ ] **Step 4 (Review Focus 4):** count `ls -d "$(node -p 'require("os").tmpdir()')"/waiting-screens-* 2>/dev/null | wc -l`;
  run `npx tsx scripts/list-waiting-screens.ts codex 9.9.9`: it exits non-zero naming `rust-v9.9.9`, no
  `screen-sources-9.9.9.json` exists, and the count is unchanged. Write the three results in the commit message.
- [ ] **Step 5:** Commit.

### Task 8: Claude Code's baseline snapshot, from the lister (effort: medium, needs Task 7)

**Files:** Create `cli/src/engines/claude/__fixtures__/screen-sources-2.1.351.json` (lister output only, never edited
by hand). No test: data; Task 10's spec reads it.

- [ ] **Step 1:** On the Mac Studio, from `cli/`: `npx tsx scripts/list-waiting-screens.ts claude 2.1.351`.
- [ ] **Step 2:** Check: `vendorRef` is `anthropics/claude-code@v2.1.351 f137c10a150190fd550ee3c79f04e5e9dbbb3976`;
  about 472 sources (the planner's prototype; a different count is worth a look, not a failure by itself); ids
  `2.1.349:23c08138`, `2.1.347:08c425a4`, `2.1.341:6c660cd4`, `2.1.339:83e979b7` and `2.1.339:1d1e0ac3` present.
- [ ] **Step 3:** Run it again: `git diff --exit-code` on the file (the output is the same twice).
- [ ] **Step 4:** Commit, the command and the counts in the message.

### Task 9: Codex's baseline snapshot, from the lister (effort: medium, needs Task 7)

**Files:** Create `cli/src/engines/codex/__fixtures__/screen-sources-0.174.0.json` (lister output only). No test:
data; Task 11's spec reads it.

- [ ] **Step 1:** On the Mac Studio, from `cli/`: `npx tsx scripts/list-waiting-screens.ts codex 0.174.0`.
- [ ] **Step 2:** Check: `vendorRef` is `openai/codex@rust-v0.174.0 2d42293d1d32079068f1e4ed8aa70fdbf146ec01`;
  21 `view:`, 18 `loop:`, 54 `select:` (93), among them `view:ApprovalOverlay`, `view:RequestUserInputOverlay`,
  `view:AsyncQuestions`, `loop:update_prompt.rs`, `loop:onboarding/trust_directory.rs`, `loop:startup_hooks_review.rs`;
  none from a test file and no `view:TestPane`.
- [ ] **Step 3:** Run it again: `git diff --exit-code` on the file.
- [ ] **Step 4:** Commit, the command and the counts in the message.

### Task 10: Claude Code's ledger, its check and `NEWEST_VERIFIED_CLAUDE` (effort: high, needs Tasks 4, 5, 6, 8)

**Files:** Create `cli/src/engines/waitingScreens/claude.ts`, `claude.spec.ts`. Modify `cli/src/devices/claudePlugin.ts`.

**Interfaces — Produces:** `export const CLAUDE_SCREENS: readonly Screen[]`; `export const NEWEST_VERIFIED_CLAUDE = '2.1.351'`
beside `MIN_CLAUDE`, with the comment: the newest Claude Code whose waiting screens were read (docs/engines.md,
"Verifying a new Claude Code or Codex version"), this exact version, as `engines/waitingScreens/claude.spec.ts`
checks; raised after checking a newer one.

- [ ] **Step 1: Write the failing spec** `claude.spec.ts`:
  - `Claude Code ${NEWEST_VERIFIED_CLAUDE} has every waiting screen read`:
    `verifyProblems('claude', NEWEST_VERIFIED_CLAUDE, CLAUDE_SCREENS, readSnapshots('claude'), WAITING_SCREENS_BASELINE.claude, readCapture)` → `[]`.
  - `a version past the baseline with a bullet no screen maps does not count as verified`: the committed 2.1.351
    snapshot plus a 2.1.352 one holding its sources and `{ id: '2.1.352:00000000', version: '2.1.352', where:
    'CHANGELOG.md ## 2.1.352', text: 'Added a test dialog' }` → exactly
    `['claude 2.1.352: source 2.1.352:00000000 (CHANGELOG.md ## 2.1.352) is new since 2.1.351 and no screen maps it']`.
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/claude.spec.ts` fails (no `claude.ts`, no
  `NEWEST_VERIFIED_CLAUDE`).
- [ ] **Step 3:** Add the constant, then the seed. Paths are under `cli/src`; `eng` is `engines/claude/__fixtures__`.
  Covered screens (read as stated; all captures exist today):

  | id | since | sources | outcome |
  | --- | --- | --- | --- |
  | `tool-permission` | 2.1.232 | | `permission`: `lib/__fixtures__/permission-claude.txt`, `lib/__fixtures__/permission-claude-edit.txt` (2.1.232, their banners) |
  | `ask-user-question` | 2.1.339 | | `question`: `eng/question-2opt-2.1.339-60x13.txt`, `eng/question-3opt-2.1.339-60x19.txt`, `eng/question-4opt-2.1.339-60x24.txt`, `eng/question-multi-2.1.339-60x26.txt`, `eng/question-tabs-2.1.339-60x24.txt` (2.1.339, the whole ones) |
  | `trust` | 2.1.347 | | `trust`: `eng/trust-2.1.347-{100x30,80x24,60x20}.txt` |
  | `sign-in` | 2.1.347 | | `sign_in`: `eng/sign-in-2.1.347-{100x30,80x24,60x20}.txt` |
  | `account` | 2.1.339 | `2.1.339:83e979b7` | `account`, `fromSource: 'transcribed from a screenshot of Claude Code 2.1.347 (#5479)'`: `lib/__fixtures__/takeoverScreens.ts` `CLAUDE_ACCOUNT_PROMPT` (2.1.347) |
  | `usage-limit-menu` | 2.1.346 | | `question`: `eng/usage-limit-menu-2.1.346-{100x30,80x24,60x20}.txt` |
  | `dangerous-rm-prompt` (named `auto-mode-block` until the final review) | 2.1.347 | | `permission`: `eng/autoblock-2.1.347-100x30.txt`, `eng/autoblock-ticked-2.1.347-100x30.txt`, `eng/autoblock-2.1.347-60x30.txt` |

  `open: '#5622'` (#5622's list, `since` its first CHANGELOG version, else the baseline): `managed-settings-approval`
  2.1.232; `mcp-json-approval` 2.1.246; `external-imports-approval` 2.1.284; `api-key-approval` 2.1.304;
  `bypass-permissions-warning` 2.1.351; `costly-resume-warning` 2.1.304; `usage-credits-and-model-consent` 2.1.208;
  `usage-reset-after-sleep` 2.1.351; `auto-mode-blocked-action` 2.1.347 (sources `2.1.347:08c425a4`); `mcp-elicitation`
  2.1.76; `mcp-sign-in` 2.1.288 (sources `2.1.349:23c08138`); `sandbox-network-host` 2.1.351;
  `cross-session-message-held` 2.1.224; `teammate-and-background-prompts` 2.1.248.
  The file's doc comment: only the check's spec imports it; a new screen's entry comes with its capture and reader, or
  its reason, as docs/engines.md says.
- [ ] **Step 4:** The spec passes. A covered capture that reads as no kind is a reading gap for #5622: stop and report
  it, never change a reader here. One that reads as another of the spec's kinds than the table says: report it and
  take the kind the reader gives.
- [ ] **Step 5:** `npm run typecheck`. Commit.

### Task 11: Codex's ledger, its check and the gate's comment (effort: high, needs Tasks 4, 5, 6, 9)

**Files:** Create `cli/src/engines/waitingScreens/codex.ts`, `codex.spec.ts`. Modify `cli/src/devices/codexPlugin.ts`
(the doc comment of `NEWEST_VERIFIED_CODEX` only).

**Interfaces — Produces:** `export const CODEX_SCREENS: readonly Screen[]`. `NEWEST_VERIFIED_CODEX`'s comment: the
newest Codex whose hook hash scheme was checked against Codex's source (docs/plans/2026-12-07-codex-0174-hook-trust-design.md,
its table), where any patch of its minor is known, and whose waiting screens were read (docs/engines.md, "Verifying a
new Claude Code or Codex version"), for this exact version alone (`engines/waitingScreens/codex.spec.ts`); raised
after checking a newer one. The `AFTER_NEWEST` comment and `codexVersionBucket` stay.

- [ ] **Step 1: Write the failing spec** `codex.spec.ts`:
  - `Codex ${NEWEST_VERIFIED_CODEX} has every waiting screen read` → `[]`, as in Task 10 with `'codex'`.
  - `a version past the baseline with a view no screen maps does not count as verified`: the committed 0.174.0
    snapshot plus a 0.175.0 one holding its sources and `{ id: 'view:NewPrompt', where: 'codex-rs/tui/src/new_prompt.rs',
    text: 'impl BottomPaneView for NewPrompt {' }` → exactly
    `['codex 0.175.0: source view:NewPrompt (codex-rs/tui/src/new_prompt.rs) is new since 0.174.0 and no screen maps it']`.
- [ ] **Step 2:** `npx vitest run src/engines/waitingScreens/codex.spec.ts` fails (no `codex.ts`).
- [ ] **Step 3:** The comment, then the seed. `eng` is `engines/codex/__fixtures__`; `QUOTA_CASES` captures are
  `{ file: 'cable/__fixtures__/quotaStops.ts', export: 'QUOTA_CASES', key: <row>, version: '0.172.0' }` (the
  module's doc: codex-rs error.rs strings "as in Codex 0.172's binary").

  | id | since | sources | outcome |
  | --- | --- | --- | --- |
  | `exec-approval` | 0.147.0 | `view:ApprovalOverlay` | `permission`: `lib/__fixtures__/permission-codex.txt` (0.147.0, its banner), `eng/codex-0.172.0-approval-100x30.txt` |
  | `request-user-input` | 0.174.0 | `view:RequestUserInputOverlay` | `open: '#5623'` (Leader01, 2026-12-17: its only capture, `lib/__fixtures__/question-codex.txt`, states no Codex version; #5623 captures it on its pinned version) |
  | `queued-question` | 0.174.0 | `view:AsyncQuestions` | `queued`: `eng/async-question-queued-0.174.0-100x30.txt`, `eng/async-question-queued-0.174.0-windows-100x30.txt` |
  | `trust` | 0.165.0 | `loop:onboarding/trust_directory.rs` | `trust`: `eng/codex-0165-trust-fresh-home.txt`, `eng/codex-0165-open-restricted.txt` (0.165.0), `eng/codex-0166-open-restricted.txt` (0.166.0) |
  | `hooks-review` | 0.163.0 | `loop:startup_hooks_review.rs` | `question`: `eng/codex-0163-hooks-review.txt` (0.163.0) |
  | `capacity` | 0.172.0 | | `quota` (decision 10): row `Codex selected model at capacity` |
  | `usage-limit` | 0.172.0 | | `quota`: rows `Codex try again at a date`, `Codex try again at a time`, `Codex no time`, `Codex usage limit for a model`, `Codex workspace out of credits`, `Codex spend cap` |

  `open: '#5623'`, since 0.174.0: `update-prompt` (`loop:update_prompt.rs`), `model-migration`
  (`loop:model_migration.rs`), `sign-in` (`loop:onboarding/auth.rs`), `daemon-mismatch` (`loop:daemon_recovery.rs`),
  `windows-sandbox-setup` (`select:chatwidget/windows_sandbox_prompts.rs`), `rate-limit-nudge`
  (`select:chatwidget/rate_limits.rs`), `permissions-request` (none), `user-verification` (`view:UserVerificationView`),
  `network-terminal-and-patch-approvals` (`view:ApprovalOverlay`), `mcp-approval-and-elicitation`
  (`view:McpServerElicitationOverlay`), `resume-and-fork` (`loop:resume_picker.rs`, `loop:cwd_prompt.rs`,
  `loop:unarchive_prompt.rs`), `setup-imports` (`loop:external_agent_config_migration/mod.rs`,
  `loop:external_agent_config_migration/source.rs`).
- [ ] **Step 4:** The spec passes; on a capture that reads otherwise, as Task 10 step 4 (#5623's gap).
- [ ] **Step 5:** `npm run typecheck`. Commit.

### Task 12: The verify step in `docs/engines.md` (effort: medium, no dependency)

**Files:** Modify `docs/engines.md`. No test: docs; one commit.

- [ ] **Step 1:** Add the section "Verifying a new Claude Code or Codex version", short, in the doc's voice, with the
  spec's five steps and these facts: run `npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>` from
  `cli/` (needs `git` and the network; macOS or Linux), commit `cli/src/engines/<engine>/__fixtures__/screen-sources-<version>.json`
  as written; raise `NEWEST_VERIFIED_CLAUDE` (`cli/src/devices/claudePlugin.ts`) or `NEWEST_VERIFIED_CODEX`
  (`cli/src/devices/codexPlugin.ts`) in the working tree and run `npx vitest run src/engines/waitingScreens`: its
  problems are the new sources; give each a screen in `cli/src/engines/waitingScreens/<engine>.ts` (captured in a
  throwaway home with fakes, never a real account, as #5622's rules say, with a reader; from source when no fake reaches
  it; or `notAWait` with the reason); for Codex the hook hash scheme check as before
  (`docs/plans/2026-12-07-codex-0174-hook-trust-design.md`) and one **Codex hook trust** run; raise the version in the
  same pull request with the check green. A verified version is that exact version. `WAITING_SCREENS_BASELINE` never
  moves up. The patterns are heuristics: a wait they miss is found by hand, and the parser's spec widens them.
- [ ] **Step 2:** Commit.

---

### Task 13: A new source's capture is at or after its version (effort: high, after Tasks 5, 10, 11; added on PR #5636)

**Files:** Modify `cli/src/engines/waitingScreens/verify.ts`, `verify.spec.ts`.

The spec's rule 8 (Leader01, 2026-12-17). Red first in `verify.spec.ts`: a snapshot above the baseline whose new source
(with a `version`, and, separately, a Codex-like source with none, first listed in that snapshot) is mapped by a `read`
screen whose only capture is older than that version must give the problem
`screen <id>: source <source id> is from <version>, but no capture is at or after it`; a capture at that version, or
a `notAWait` screen, gives none. Then the code. Run the waitingScreens specs and `npm run typecheck`.

## Verification

**End to end** (the Mac Studio; no backend, no account: the lister reads public GitHub, the check reads committed
files):
1. The lister for real at both baseline versions: Tasks 8 and 9 (claude 2.1.351, codex rust-v0.174.0), each run twice
   with no diff, and Task 7 step 4's failed run leaving no temp folder and no snapshot.
2. The issue's red then green: Task 5 step 2's failure and step 4's pass of `a version past the baseline with a new
   source no screen maps does not count as verified`, both in the PR.
3. From `cli/`: `npm run typecheck`; `npx vitest run src/engines/waitingScreens` (all eight specs green: a person sees
   `Claude Code 2.1.351 has every waiting screen read` and `Codex 0.174.0 has every waiting screen read` pass);
   `npm test` once for the whole suite.
4. Nothing outside the folder imports it but the lister:
   `grep -rln "waitingScreens/" cli/src cli/scripts | grep -v '^cli/src/engines/waitingScreens/'` prints only
   `cli/scripts/list-waiting-screens.ts` (decision 11: not in `cli.js`).

**What PR CI does not run:** none applies. The per-file coverage gates: no file under their areas changes
(`src/core/`, `src/services/`, `src/harnessd/`, the core's lists). The **Codex hook trust** workflow: the
`codexPlugin.ts` change is its doc comment only, not how Harness installs or trusts hooks, and no Codex version is
raised. The full CLI e2e: no user-facing flow changes.

**Local gates:** `python3 scripts/local-checks.py --list` over every path this plan touches printed `{}` (2026-12-17):
no local gate. PR CI runs the CLI suite and typecheck.

## Open questions

None. Leader01 answered both on 2026-12-17 (decision 10; Task 11's `request-user-input` row).
