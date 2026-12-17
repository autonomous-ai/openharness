# Codex 0.178.0's screens that wait on the person (#5623) Implementation Plan

> **For agentic workers:** execute this plan as docs/joining/phases.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** every Codex 0.178.0 screen in the spec's Scope either rings Needs you (a `permission` or `question` the dial
answers, or a dialog kind the person answers in the terminal) from a 0.178.0 capture or a from-source fixture, or is
named not a wait; and `NEWEST_VERIFIED_CODEX` rises to 0.178.0 through the waiting screens gate (#5625).

**Architecture:** captures of a real Codex 0.178.0 in throwaway homes against the local Responses API stub and a fake
MCP server feed the readers. Dialogs are read in `takeover()` of `cli/src/engines/codex/screen.ts`; approvals and
questions by the kit's existing parsers. Two new `PersonDialog` codes (`daemon`, `sandbox`) go into every list #5479
built; their words live only in `cable/dialogLines.ts` and the Desktop's copy. The gate's ledger
(`engines/waitingScreens/codex.ts`) closes its `open: '#5623'` entries and maps the 8 sources new since 0.174.0.

**Tech Stack:** TypeScript (Node 24.22.3), vitest, tmux, `@openai/codex@0.178.0` from npm (captures only), Flutter
3.47.2 (one Desktop map and its test), the backend's vitest (one counter list).

**Spec:** [docs/plans/2026-12-17-codex-waiting-screens-design.md](2026-12-17-codex-waiting-screens-design.md). Read it
whole before any task. The issue thread (`gh issue view 5623 --comments`) holds the leader's decisions.

## Global Constraints

- **Kinds (rule A, the leader).** An approval the dial can answer stays `permission`; a screen Harness reads as a
  question stays one; a dialog kind only for what the dial can't answer, reusing `update`, `model`, `sign_in` when its
  line reads true. Exactly 2 new kinds: `daemon` with the line `Restart Codex's server?`, `sandbox` with
  `Set up the sandbox?`. MCP tool approval and elicitation stay questions.
- **Measures:** `dial_needs_dialog_daemon`, `dial_needs_dialog_sandbox`, counted when a dial row rings, the kind alone.
- **Not waits:** setup imports, resume picker, cwd prompt, unarchive prompt, `resume_permissions.rs`, and the 8 sources
  new since 0.174.0 (spec, "The gate").
- **Launch gap kept (#5479 Q2).** Update, model migration, sign-in, daemon mismatch and the Windows sandbox prompt get
  readers, fixtures and their `harness show`/`ps` line; no watcher change. The dial e2e uses the rate-limit nudge.
- **Architecture.** Readers in `cli/src/engines/codex/screen.ts` and the kit's parsers. The core gains no
  kind-specific rule. Line text only in `cli/src/cable/dialogLines.ts` and `desktop/lib/state/pending_question.dart`.
  No change to Codex's flags, defaults or settings in the homes Harness launches.
- **Version.** Codex 0.178.0, installed with `npm install --prefix <throwaway>/codex-0.178.0 @openai/codex@0.178.0`
  into a scratch folder. The installed `codex` (0.175.0, `~/.local/bin/codex`) is untouched.
- **Captures**, each in a throwaway `HOME` and `CODEX_HOME` (removed after), a private tmux server (killed by pid), the
  local stub `cli/evals/dial-skill/lib/codexStub.ts` on 127.0.0.1 with a fake key by env, and for MCP screens a local
  fake stdio MCP server declared in the throwaway `config.toml`. Format `tmux capture-pane -p -e -J -S -100`, SGR kept,
  at 100×30, 80×24 and 60×20 where reached. Redactions `<tmp>`, `<home>`. Never a real account, a production backend,
  the person's own Codex home or a machine-wide path.
- **Machine.** The Mac Studio only for anything that spawns codex (`hostname` is `Macs-Mac-Studio-3.local`). The
  Windows sandbox prompt is read from source: no VM.
- **#5638 (#5622) extends the same lists.** Whichever of #5623 and #5638 merges second rebases. Before Task 4 starts,
  run `gh pr view 5638 --json state -q .state`; if `MERGED`, rebase the item branch onto `origin/main` first. Counts
  below are written "7 (16 after #5638)": 5 kinds on main + 2, or #5638's 14 + 2.
- **Shell.** Work in `/Users/macken/harnesses/openharness-wt/5623-codex-screens` (every command names that path or
  `cd`s into it). If `node` is not on PATH, prefix `PATH=/Users/macken/.harness/runtime/node-v24.22.3-darwin-arm64/bin:$PATH`.
  The main checkout has no `cli/node_modules` or `backend/node_modules`: `npm ci` once in each (docs/joining/roles.md).
  Flutter: `/Users/macken/harnesses/flutter/bin/flutter`, run as `env -u TMUX flutter test …` from `desktop/`.
  `HARNESS_TEST_WORKERS=4` is already set on the Mac Studio. No fixed sleeps. End only processes you started, by pid;
  `rm -rf` only with `"${VAR:?}"` or a literal path.
- **Copy.** Names and words per `docs/naming-system.md`. Vendor names intact: Codex, Claude Code. Comments say why.
- **Commits.** Every commit ends with the `Harness-Agent` trailer the builder's brief names (Builder09's:
  `Harness-Agent: Builder09 (builder, Claude Code, tab 8d84c1)`). Never push.

## Decisions this plan makes (spec: "Left to the builder")

1. **Fixture names**, in `cli/src/engines/codex/__fixtures__/`, as #5638's: `<screen>-0.178.0-<cols>x<rows>.txt` and
   `<screen>-0.178.0-from-source.txt`. Screens: `approval-network`, `approval-terminal-input`, `approval-patch`,
   `permissions-request`, `mcp-tool-approval`, `mcp-elicitation`, `request-user-input`, `update-prompt`, `sign-in`,
   `model-migration`, `model-migration-required`, `rate-limit-nudge`, `daemon-mismatch` (captures); `user-verification`,
   `windows-sandbox`, `windows-sandbox-fallback`, `workspace-owner-nudge` (from source). A screen the capture pass cannot
   reach (network approval, apply_patch, daemon mismatch) falls back to `<screen>-0.178.0-from-source.txt`; the README
   and the PR name each.
2. **The stub's extension:** two options, `headers` (sent with every answer of the model's) and `models` (the list
   `GET /v1/models` answers as a server). Committed with its spec: the README's provenance points to it.
3. **The fake MCP server** stays in the implementer's scratch folder, not committed (as #5622's): a stdio JSON-RPC
   server with one tool with no `readOnlyHint` (approval) and one that sends `elicitation/create` in form mode with an
   enum field during its call. The README states its shape in one line.
4. **Captures look like a Harness pane:** the private tmux server sets `window-style` as a Harness pane has it
   (`cli/src/lib/hostTheme.ts`), and Codex starts with Harness's own flags, `codex --no-daemon -c
   tui.fullscreen_transcript=false` (the daemon mismatch alone without `--no-daemon`). A bare tmux draws `─` rules
   round the composer that a Harness pane never shows.
5. **The Windows sandbox prompt** has two from-source fixtures, its enable form and its fallback form (both
   `chatwidget/windows_sandbox_prompts.rs`), laid out on the frame of an existing `-windows-100x30` capture; the
   policy-required variants are tested as edits of those files.
6. **Matching rule for every dialog this item reads:** below the last composer row, any two of the screen's own lines
   (its title, a row or a footer no other screen draws), so a cut or wrapped title still reads (the spec's Evidence and
   #5638's shape; see Open question 3). The update reader is widened to it too, so its cut title still reads.
7. **The dial e2e's directive** is `!ratelimit` (Codex) in `cli/e2e/harness/fakeEngine.mjs`, drawing
   `rate-limit-nudge-0.178.0-80x24.txt` after the turn's end.
8. **`Restart Codex's server?` in TypeScript** is written `daemon: "Restart Codex's server?"`; the Desktop parity test's
   regex is widened to read a double-quoted value. Dart writes it `"Restart Codex's server?"`.
9. **Hold texts** (`messageHoldText`), drafted in the #5479 pattern (Open question 1):
   `daemon_open`: `${name} is asking whether to restart its background server. Answer it in its terminal, then send the message again.`
   `sandbox_open`: `${name} is asking whether to set up its sandbox. Answer it in its terminal, then send the message again.`
10. **Ledger `since`:** the closed entries keep `'0.174.0'`; the 8 new screens take `'0.178.0'`, the first snapshot that
    lists them.
11. **The two `codex-0165-*` fixtures** holding `/Users/harnessteam/…` are redacted to `<home>/…`, so the redaction spec
    holds for the whole folder (Open question 4).

## Review Focus

1. **A screen's words outside its live dialog**: quoted in a draft (also one holding numbered rows), in scrollback above
   the composer, in an approval's command, in a request_user_input question. Expected: no dialog rings, and an
   approval or question keeps its rows, so the dial still answers it. Tests: Task 6 ("quoted" cases), Task 5 (rows above
   a ready composer).
2. **Narrow and short panes**: 60×20 wraps, a pane 8 rows tall, a title cut off or wrapped. Expected: the dialog still
   reads as its kind; a question whose top the pane cuts reads `partial` (joined to its hook's question) and is pinned.
   Tests: Task 6 (cut, wrapped), Task 5 (every size), Task 7 (`shortPane.spec.ts`).
3. **Keys as Codex draws them off macOS** (`ctrl + c` for `⌃c`, spelled-out keys on Windows). Expected: the same
   reading. Test: Task 6, each dialog capture with its footer's keys re-spelled.
4. **Rows that look like approvals but are not**: the daemon mismatch's `1. Run without daemon this time` … `Cancel`,
   the sandbox's `Set up…` / `Quit`, the nudge's `Switch to …` / `Keep current model`. Expected: never a `permission`
   the dial would Allow (which would pick a row). Test: Task 6 asserts `question: null` on each, the restart-disabled
   variant too.
5. **A dialog drawn after its turn ended** (the nudge). Expected: read in the after-turn window, one ring, the row gone
   once Esc closes it, no screen words in the dial's frames or the log. Test: Task 8.

## Files

| Task | Creates / modifies |
|---|---|
| 1 | `cli/evals/dial-skill/lib/codexStub.ts`, `cli/evals/dial-skill/codexStub.spec.ts` |
| 2 | `cli/src/engines/codex/fixtureRedaction.spec.ts` (new); `cli/src/engines/codex/__fixtures__/codex-0165-open-restricted.txt`, `codex-0165-trust-fresh-home.txt` |
| 3 | new `cli/src/engines/codex/__fixtures__/*-0.178.0-*.txt` (Decision 1); `cli/src/engines/codex/__fixtures__/README.md` (provenance sections) |
| 4 | `cli/src/engines/facets/screen.ts`, `cli/src/engines/kit/screen.ts`, `cli/src/engines/worker/screenProtocol.ts`, `cli/src/engines/worker/screenRequests.spec.ts`, `cli/src/lib/messageHolds.ts`, `cli/src/lib/messageHold.spec.ts`, `cli/src/cable/dialogLines.ts`, `cli/src/cable/dialogLines.spec.ts`, `cli/src/cable/paneDelivery.spec.ts`, `cli/src/lib/dialUsageContract.ts`, `cli/src/lib/dialUsageContract.spec.ts`, `backend/src/types/dialUsage.ts`, `backend/src/routes/productUsage.test.ts`, `desktop/lib/state/pending_question.dart`, `desktop/test/pending_question_test.dart`, `docs/cli.md`, `docs/product-measurement.md` (dialog row) |
| 5 | `cli/src/engines/codex/waitingQuestions.spec.ts` (new); `cli/src/engines/kit/questionPane.ts` and `cli/src/engines/kit/questionPane.spec.ts` only on a parser gap (Step 3) |
| 6 | `cli/src/engines/codex/screen.ts`, `cli/src/engines/codex/waitingDialogs.spec.ts` (new) |
| 7 | `cli/src/lib/__fixtures__/takeoverScreens.ts`, `cli/src/lib/messageHold.spec.ts`, `cli/src/lib/runtimeProfileController.spec.ts`, `cli/src/engines/codex/shortPane.spec.ts`, `cli/src/engines/__fixtures__/other-screens.golden.json` |
| 8 | `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/dialNeeds.e2e.ts` |
| 9 | `cli/src/engines/codex/__fixtures__/screen-sources-0.178.0.json` (new), `cli/src/engines/waitingScreens/codex.ts`, `cli/src/devices/codexPlugin.ts`, `cli/src/devices/codexPlugin.spec.ts`, `cli/src/cable/dialCodexPluginSetup.spec.ts`, `cli/src/devices/codexPluginTrust.ts` (comment), `docs/product-measurement.md` (Codex version row) |
| 10 | `cli/src/engines/codex/__fixtures__/README.md` ("Screens that wait" section) |

Dependencies (each real: an interface, a fixture, or a shared file): 1 → 3; 2 → 3; 3 → 5, 6, 7, 8, 9, 10; 4 → 6, 7
(shared `messageHold.spec.ts`), 9 (kinds and `product-measurement.md`); 5 → 9, 10; 6 → 8, 9, 10. Tasks 1, 2 and 4 start
at once; 5, 6 and 7 run side by side; so do 8, 9 and 10. Longest chain: 1 → 3 → 6 → 8 (or → 9).

---

### Task 1: The stub sends rate-limit headers and a chosen model list

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `cli/evals/dial-skill/lib/codexStub.ts`
- Test: `cli/evals/dial-skill/codexStub.spec.ts`

**Interfaces:**
- Produces: `StubOptions.headers?: Readonly<Record<string, string>>`, added to the head of every answer to
  `POST /v1/responses` (the event stream and a scripted `{ status, body }` alike), beside `content-type` and
  `openai-model`. `StubOptions.models?: readonly object[]`: with `startup: 'as-server'`, `GET /v1/models` answers
  `{ models }` (its etag kept) in place of `{ models: [MODEL] }`.

- [ ] **Step 1: Write the failing tests** in `codexStub.spec.ts` (its own helpers `ask`, `stubOf`, and the as-a-server
  describe's `server`, `get`):

```ts
it("sends the headers it is told with each answer of the model's, and none it is not told", async () => {
  const told = await ask(await stubOf({ headers: { 'x-codex-primary-used-percent': '95' } }))
  expect(told.headers.get('x-codex-primary-used-percent')).toBe('95')
  expect(told.headers.get('content-type')).toBe('text/event-stream')
  const status = await ask(await stubOf({ headers: { 'x-codex-primary-used-percent': '95' }, script: [{ status: 429, body: {} }] }))
  expect(status.headers.get('x-codex-primary-used-percent')).toBe('95')
  expect((await ask(await stubOf())).headers.has('x-codex-primary-used-percent')).toBe(false)
})
// in 'the stub as a server answers what Codex asks by itself':
it('answers the models it is told', async () => {
  const models = [{ slug: 'gpt-6-luna', visibility: 'list' }]
  const answer = await get(await server({ models }), '/v1/models')
  expect(await answer.json()).toEqual({ models })
  expect(String(answer.headers.get('etag'))).toMatch(/^"\w+"$/)
})
```

- [ ] **Step 2: Run them to see them fail**
  Run: `cd /Users/macken/harnesses/openharness-wt/5623-codex-screens/cli && npx vitest run --config evals/dial-skill/vitest.config.ts evals/dial-skill/codexStub.spec.ts`
  Expected: the two new cases FAIL (no header; the models are `[MODEL]`).
- [ ] **Step 3: Implement** both options in `startStub` and `startupAnswers(base, models?)`. No answer changes when
  neither is given.
- [ ] **Step 4: Run the whole spec file**: PASS, `the option off answers as before, byte for byte` included.
- [ ] **Step 5: Commit** `Codex stub: rate-limit headers and a chosen model list, for #5623's captures`.

---

### Task 2: A redaction spec for Codex's fixture folder

**Effort:** medium. **Depends on:** none.

**Files:**
- Create: `cli/src/engines/codex/fixtureRedaction.spec.ts`
- Modify: `cli/src/engines/codex/__fixtures__/codex-0165-open-restricted.txt`, `codex-0165-trust-fresh-home.txt`

**Interfaces:**
- Produces: the check Task 3's fixtures must pass.

- [ ] **Step 1: Write the spec**, as `cli/src/engines/claude/fixtureRedaction.spec.ts` (#5638) is, over every file in
  `./__fixtures__/`, with Codex's leaks:

```ts
const LEAKS = [/\/Users\//, /\/private\//, /\/home\//, /\/var\/folders\//, /C:\\Users/i, /\bsk-[A-Za-z0-9_-]{16,}/,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[a-z]{2,}/]
it('holds no home, account, key or machine path in any Codex fixture (#5623)', () => { /* readdir, LEAKS each */ expect(found).toEqual([]) })
```

- [ ] **Step 2: Run it to see it fail**
  Run: `cd …/cli && npx vitest run src/engines/codex/fixtureRedaction.spec.ts`
  Expected: FAIL naming `codex-0165-open-restricted.txt: /\/Users\//` and `codex-0165-trust-fresh-home.txt: /\/Users\//`.
- [ ] **Step 3: Redact** `/Users/harnessteam` to `<home>` in those two files, nothing else.
- [ ] **Step 4: Run** the spec and the specs that read those files:
  `npx vitest run src/engines/codex/fixtureRedaction.spec.ts src/engines/codex/screenHolds.spec.ts src/engines/codex/shortPane.spec.ts src/engines/waitingScreens`
  Expected: PASS (trust still reads as `trust`).
- [ ] **Step 5: Commit** `Codex fixtures: a redaction spec, and two 0.165 captures' home written <home>`.

---

### Task 3: Capture Codex 0.178.0's screens (Mac Studio)

**Effort:** high. **Depends on:** Task 1 (stub options), Task 2 (the redaction check).
No behavior change: data and provenance only, one commit. Its check is Task 2's spec, red on a raw capture.

**Files:**
- Create: the fixtures of Decision 1, in `cli/src/engines/codex/__fixtures__/`
- Modify: `cli/src/engines/codex/__fixtures__/README.md` (two new sections; not the readers' table, which is Task 10's)

**Interfaces:**
- Produces, for Tasks 5-10: each captured screen at `100x30`, `80x24`, `60x20` where reached; `rate-limit-nudge-0.178.0-80x24.txt`
  must exist (Task 8 draws it). From source: `user-verification-0.178.0-from-source.txt`,
  `windows-sandbox-0.178.0-from-source.txt`, `windows-sandbox-fallback-0.178.0-from-source.txt`,
  `workspace-owner-nudge-0.178.0-from-source.txt`, and a `-from-source` file for any capture screen not reached. A
  scratch note (not committed) for the builder: per screen, reached or not, and what was tried.

How each screen is reached (from the 0.178.0 source read; the vendor tree is at
`/private/tmp/claude-502/s/239780109004/scratchpad/codex-src/codex`, tag `rust-v0.178.0`, commit
`1009efd55b938f3e7c7e04d2ca19e4e54b2d389d`; if gone, `git clone --filter=blob:none --sparse --depth 1 --branch
rust-v0.178.0 https://github.com/openai/codex` into your scratch folder, sparse `codex-rs/tui/src` and what you read):

| Screen | Reached by |
|---|---|
| network approval | `-c features.network_proxy=true`, a workspace-write sandbox, approval policy not `never`, the proxy's policy `ask` for the host; stub `exec` `curl http://example.invalid` (a name that never resolves). Esc |
| terminal-input approval | stub `call: 'exec_command'` `{cmd:'cat', tty:true, yield_time_ms:500, sandbox_permissions:'require_escalated', justification:'…'}` (answered y), then `call: 'write_stdin'` `{session_id:<from the request's input>, chars:'hi\n'}` (a script function) |
| apply_patch approval | `-c approval_policy="untrusted"` and an apply_patch from the stub, on a file in the throwaway folder (the tool's shape follows the stub model's `apply_patch_tool_type`) |
| permissions request | `-c features.request_permissions_tool=true`, stub `call: 'request_permissions'` `{reason, permissions}` |
| MCP tool approval | the fake MCP server in `[mcp_servers.fake]`; stub calls its tool by the name Codex lists in the request's `tools` |
| MCP elicitation | the same server's tool sending `elicitation/create` (form, an enum field); approval policy `on-request` |
| request_user_input | `-c features.default_mode_request_user_input=true`, stub `call: 'request_user_input'` `{questions:[{id, header, question, options:[{label, description}]}]}` |
| update prompt | `$CODEX_HOME/version.json` `{"latest_version":"0.179.0","last_checked_at":"<now, ISO>"}`, env `CODEX_MANAGED_BY_NPM=1`, no prompt argument |
| sign-in | no `auth.json`, no key in env, the `openai` provider |
| model migration, optional | stub `models` with the current model's preset carrying `upgrade: {model, migration_markdown}` to a target with `visibility: "list"` |
| model migration, required | config `model = "gpt-5.4"` on the `openai` provider; stub `models` listing `gpt-6-sol` with `visibility: "list"` |
| rate-limit nudge | stub `headers: {'x-codex-primary-used-percent': '95', …}` (the names `codex-api/src/rate_limits.rs` reads), `models` listing `gpt-6-luna`, current model not it, provider `openai`; shown after a turn ends. If a fake key does not reach it, the stub's fake ChatGPT login (`dummyLogin`). If neither does, stop and report to the builder: the e2e needs it |
| daemon mismatch | a local daemon of the throwaway `CODEX_HOME` started with one feature set, then `codex` (no `--no-daemon`) with another (`--enable <feature>`); else from source (`daemon_recovery.rs`) |
| user verification, Windows sandbox (enable, fallback), workspace-owner nudge | from source only: `bottom_pane/user_verification.rs`, `chatwidget/windows_sandbox_prompts.rs`, `chatwidget/rate_limits.rs` with `bottom_pane/actionable_banner.rs`; vendor strings from their `snapshots/*.snap` where one exists; Windows ones on a `-windows-100x30` capture's frame |

- [ ] **Step 1: Check the machine and install.** `hostname` is `Macs-Mac-Studio-3.local`. `npm install --prefix
  "<scratch>/codex-0.178.0" @openai/codex@0.178.0`; `"<scratch>/codex-0.178.0/node_modules/.bin/codex" --version`
  says `codex-cli 0.178.0`.
- [ ] **Step 2: Per screen and size:** a fresh throwaway `HOME` and `CODEX_HOME`; the stub started from a scratch
  runner importing `codexStub.ts` (`startup: 'as-server'`, the options above); a private tmux server
  (`tmux -L <name>`) at the size with `window-style` set (Decision 4); Codex launched with Harness's flags and the
  fake key by env; capture with `tmux capture-pane -p -e -J -S -100`; leave the screen with Esc or Ctrl-C, never
  answer it; kill the tmux server by its pid (`#{pid}`), stop the stub, `rm -rf "${CAP_HOME:?}"`.
- [ ] **Step 3: Drop one raw capture into the folder and run Task 2's spec**: FAIL naming its home path. Redact
  (`<tmp>`, `<home>`), run again: PASS. Every file after.
- [ ] **Step 4: Write the from-source fixtures** from the vendor strings, a person's values as `<model>`, `<server>`,
  `N`.
- [ ] **Step 5: README provenance**: a section `## Codex 0.178.0 captures (#5623)` (package and prefix install;
  throwaway homes; Harness-styled private tmux and Harness's flags; the stub and its options; the fake MCP server's
  shape; the format; left with Esc or Ctrl-C; the redactions; a per-file table `| File | Columns × rows | Shows | Reached
  by |`) and `## From source (#5623)` (each file, its source path at `rust-v0.178.0` and commit, "layout assumed, not
  seen").
- [ ] **Step 6: Run** `npx vitest run src/engines/codex` (redaction spec green, nothing else changed) and commit
  `Codex 0.178.0's waiting screens, captured with fakes and from source (#5623)`.

---

### Task 4: Two dialog kinds, `daemon` and `sandbox`, in every list

**Effort:** high. **Depends on:** none (rebase onto #5638 first if it has merged, Global Constraints).

**Files:** Task 4's row in [Files](#files).

**Interfaces:**
- Produces: `PaneTakeover` and `PersonDialog` gain `'daemon' | 'sandbox'`; `MessageHold` gains `'daemon_open' |
  'sandbox_open'`; kit `HOLDS` maps `daemon → daemon_open`, `sandbox → sandbox_open`; `PERSON_DIALOGS`,
  the worker's `HOLDS` and `DIALOGS`, `DIAL_NEEDS_DIALOG_KINDS` (CLI and backend copy, byte-identical) gain them;
  `DIALOG_LINES.daemon = "Restart Codex's server?"`, `DIALOG_LINES.sandbox = 'Set up the sandbox?'`.

- [ ] **Step 1: Write the failing tests**
  - `dialogLines.spec.ts`: the exact table gains `daemon: "Restart Codex's server?"`, `sandbox: 'Set up the sandbox?'`
    (test name adds `#5623`).
  - `dialUsageContract.spec.ts`: the dialog-ring names gain `dial_needs_dialog_daemon`, `dial_needs_dialog_sandbox`;
    `toHaveLength(7)` (16 after #5638).
  - `backend/src/routes/productUsage.test.ts`: `it("takes Codex's new dialog rings' names (#5623)")` with the two names,
    written out (as #5479's case).
  - `messageHold.spec.ts` ("what the person is told"): `isMessageHold` true and `messageHoldText('codex', hold)` equal
    to Decision 9's texts with `Codex` for `${name}`.
  - `paneDelivery.spec.ts`: `daemon_open`, `sandbox_open` → `Not sent. Finish on the computer.`
  - `screenRequests.spec.ts`: for `k` of `['daemon', 'sandbox']`, `screenReading({ ...account, dialog: k, messageHold:
    `${k}_open` })` is true and `assembleScreen('codex', '', pane, null, k)` matches `{ dialog: k, messageHold: `${k}_open` }`.
  - `desktop/test/pending_question_test.dart`: the parity regex reads `(\w+): (?:'([^']*)'|"([^"]*)")`; the count
    `hasLength(7)` (16 after #5638); `shape({'requestId': 'd_1', 'questions': [], 'dialog': 'daemon'}).line` is
    `"Restart Codex's server?"`.
- [ ] **Step 2: Run them to see them fail**
  `cd cli && npx vitest run src/cable/dialogLines.spec.ts src/lib/dialUsageContract.spec.ts src/lib/messageHold.spec.ts src/cable/paneDelivery.spec.ts src/engines/worker/screenRequests.spec.ts`;
  `cd backend && npx vitest run src/routes/productUsage.test.ts`; `cd desktop && env -u TMUX flutter test test/pending_question_test.dart`.
  Expected: each new case FAILS (missing line, names dropped as unknown, default hold text, worker refusal, Dart
  count).
- [ ] **Step 3: Add the kinds** to every file in the list, a comment `// Codex's own screens that wait on the person
  (#5623).` beside each group, and copy `cli/src/lib/dialUsageContract.ts` to `backend/src/types/dialUsage.ts` byte for
  byte. Docs: `docs/cli.md`'s `needs you · <line>` paragraph names Codex's server restart prompt and Windows sandbox
  setup with their two lines, and the `model` line now also covering Codex's required model switch and its rate-limit
  nudge; `docs/product-measurement.md`'s "Which dialogs stop agents…" row adds `daemon` (Codex asking to restart its
  background server with this session's settings) and `sandbox` (Codex on Windows asking to set up its sandbox),
  widens `model` (from the CLI that brings #5623 also its required switch and its rate-limit nudge), updates the kind
  count, and says the two names come with the CLI that brings #5623 and an older backend drops them alone
  (`withoutUnknownCounters`) until it deploys.
- [ ] **Step 4: Run** the Step 2 commands, `cd backend && npx vitest run src/types/dialUsage.test.ts`, `cd cli && npm
  run typecheck`, `cd backend && npm run typecheck`, `cd cli && npm run test:core`. Expected: PASS.
- [ ] **Step 5: Commit** `Two dialog kinds for Codex: its server restart prompt and Windows sandbox setup (#5623)`.

---

### Task 5: Codex's approvals and questions read by the existing parsers

**Effort:** high. **Depends on:** Task 3.

**Files:**
- Create: `cli/src/engines/codex/waitingQuestions.spec.ts`
- Modify, only on a parser gap (Step 3): `cli/src/engines/kit/questionPane.ts`, `cli/src/engines/kit/questionPane.spec.ts`

**Interfaces:**
- Consumes: Task 3's `approval-*`, `permissions-request-*`, `mcp-*`, `request-user-input-*`, `user-verification-*`,
  `workspace-owner-nudge-*` files.
- Produces, for Tasks 9 and 10: which files read as `permission` or `question` (`readCapture` says `reads`), and which
  read `partial` at a small size.

- [ ] **Step 1: Write the tests.** Two tables built from the files on disk, `PERMISSIONS` (approval-network,
  approval-terminal-input, approval-patch, permissions-request) and `QUESTIONS` (mcp-tool-approval, mcp-elicitation,
  request-user-input, user-verification), plus:
  - `it('reads every capture of these screens here')`: the tables equal `readdirSync` filtered by their prefixes.
  - `it.each(PERMISSIONS)('reads %s as a permission the dial answers')`: `screen.inspect(c)` matches `{ messageHold:
    'permission_open', dialog: null, question: { kind: 'question' } }`, `isApprovalDialog(question)` true, at least 2
    rows, and `readCapture('codex', { file, version: '0.178.0' }, 'permission')` is `'reads'`.
  - `it.each(QUESTIONS)('reads %s as a question the dial answers')`: `{ messageHold: 'question_open', dialog: null }`,
    `isApprovalDialog` false, `readCapture(…, 'question')` `'reads'`. A size whose pane cuts the question's top reads
    `partial` by design (#4872): list it in a `CUT_TOP` set with that expectation instead.
  - `it('reads the workspace-owner nudge as a permission')`: `workspace-owner-nudge-0.178.0-from-source.txt` reads
    `permission_open` (the spec: a real yes/no wait). If it reads otherwise, pin what it reads, and say so in the
    scratch note for Task 10's row and the report.
  - `it.each([...PERMISSIONS, ...QUESTIONS])('reads no question from %s\'s rows above a ready composer')`: the capture's
    rows and footer inserted above the composer of `codex-0.178.0-idle-100x30.txt` read `{ question: null, dialog: null,
    messageHold: null }`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/engines/codex/waitingQuestions.spec.ts`. Every case that passes
  shows the parser already reads it; record each that fails.
- [ ] **Step 3: For a capture that misreads** (the spec: a reader gap, fixed in the parser, red first):
  - a permission whose rows wrap (80×24, 60×20) and is read short of row 1 is the walk #5638 rewrites in
    `kit/questionPane.ts`: do not write it again. If #5638 has merged, rebase and rerun; if not, stop and report to the
    builder (Open question 2);
  - any other: a failing case in `kit/questionPane.spec.ts` naming the pattern, then the smallest parser change, then
    `npx vitest run src/engines src/lib/questionController.spec.ts` green. A fix that belongs in
    `engines/codex/screen.ts` waits for Task 6 (shared file).
- [ ] **Step 4: Run** the spec: PASS; `npx vitest run src/engines src/lib` PASS.
- [ ] **Step 5: Commit** `Codex 0.178.0's approvals read as permissions and its MCP, verification and input questions
  as questions (#5623)`.

---

### Task 6: Codex's dialogs read in `takeover()`

**Effort:** high. **Depends on:** Task 3 (captures), Task 4 (kinds).

**Files:**
- Modify: `cli/src/engines/codex/screen.ts`
- Create: `cli/src/engines/codex/waitingDialogs.spec.ts`

**Interfaces:**
- Consumes: Task 4's `PersonDialog` `'daemon' | 'sandbox'` and holds; Task 3's dialog files.
- Produces: `screen.inspect` names `update`, `sign_in`, `model` (optional and required migration, rate-limit nudge),
  `daemon`, `sandbox` on their screens; `paneModal` returns the same takeover.

- [ ] **Step 1: Write the failing tests**, in #5638's `waitingDialogs.spec.ts` shape:

```ts
const sizes = (name: string, dialog: PersonDialog, hold: MessageHold, title: RegExp) =>
  ['100x30', '80x24', '60x20'].map(size => [`${name}-0.178.0-${size}.txt`, dialog, hold, title] as Row)
const SCREENS: Row[] = [
  ...sizes('update-prompt', 'update', 'update_prompt_open', /^\s*Update available\b/),
  ...sizes('sign-in', 'sign_in', 'sign_in_open', /^\s*Sign in with ChatGPT to use Codex as part of your paid plan/),
  ...sizes('model-migration', 'model', 'model_prompt_open', /* its heading as captured */),
  ...sizes('model-migration-required', 'model', 'model_prompt_open', /\bis no longer available\b/),
  ...sizes('rate-limit-nudge', 'model', 'model_prompt_open', /^\s*Approaching rate limits/),
  ...sizes('daemon-mismatch', 'daemon', 'daemon_open', /^\s*(?:Background server has incompatible feature settings|Cannot use the background server)/),
  ['windows-sandbox-0.178.0-from-source.txt', 'sandbox', 'sandbox_open', /^\s*Set up the Codex agent sandbox\b/],
  ['windows-sandbox-fallback-0.178.0-from-source.txt', 'sandbox', 'sandbox_open', /^\s*Couldn't set up your sandbox with Administrator permissions/],
]   // the sizes that exist on disk; daemon-mismatch-0.178.0-from-source.txt if it fell back
const expectWaiting = (capture: string, dialog: PersonDialog, hold: MessageHold) =>
  expect(screen.inspect(capture)).toMatchObject({ dialog, messageHold: hold, teamHold: 'team_waiting_user', question: null, pane: { dialog: true, idle: false } })
```

  Cases:
  - `reads every capture of these screens here` (readdir by prefix).
  - `reads %s as the %s dialog, held, and no question`.
  - `reads %s with its title cut off as the same dialog`; `… with its title wrapped …` (split after its third word).
  - `reads %s with its footer's keys as Codex draws them off a Mac` (`⌃` re-spelled `ctrl + `).
  - `sends none of %s's words` (the title's words absent from the reading but its `dialog` and `messageHold` codes).
  - Variants: the daemon view with its restart row disabled (row 2 unnumbered with `This server is not managed by
    Codex.`, `2. Cancel`) and with its other title; the sandbox's `Your organization requires the default Codex agent
    sandbox to continue.` with one of its first two rows dropped: each its kind, `question: null`.
  - `reads no screen from two lines of two different screens`: one screen's title with another's row reads
    `dialog: null`.
  - Quoted outside the live dialog, for each kind's two own lines (one a numbered row): in a draft in the composer of
    `codex-0.178.0-draft-100x30.txt` (rows drawn as the draft's, same shading), and in scrollback above the composer of
    `codex-0.178.0-idle-100x30.txt`: `dialog: null` and `paneModal` not the kind. Under the `$ ` command of
    `codex-0.178.0-approval-100x30.txt`: `{ dialog: null, messageHold: 'permission_open', question: { kind: 'question' } }`.
    Under the question of `request-user-input-0.178.0-100x30.txt`: `{ dialog: null, messageHold: 'question_open' }`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/engines/codex/waitingDialogs.spec.ts`. Expected FAIL: the required
  migration, the nudge, daemon and sandbox read no dialog; the update with its title cut reads none; any draft case the
  current matchers take.
- [ ] **Step 3: Implement in `takeover()`**: each screen matched below the last composer row by any two of its own
  lines (Decision 6), the update widened to it, the nudge, required migration, daemon and sandbox added, each pattern a
  named constant with a comment citing its source file at `rust-v0.178.0`. Codex draws all of these in its composer's
  place: a live composer under them means none is open. Takeovers come before the kit's permission and menu reading
  (`kit/pane.ts paneModal`), so the nudge never reads as a menu.
- [ ] **Step 4: Run** the spec, then `npx vitest run src/engines src/lib/messageHold.spec.ts src/lib/runtimeProfileController.spec.ts`
  and `npm run test:core`. Expected: PASS (existing trust, update and model cases unchanged).
- [ ] **Step 5: Commit** `Codex's required model switch, rate-limit nudge, server restart and Windows sandbox prompts
  read as dialogs (#5623)`.

---

### Task 7: The stale Codex takeover strings replaced by 0.178.0 captures

**Effort:** medium. **Depends on:** Task 3 (captures), Task 4 (shares `messageHold.spec.ts`).
No behavior change (test data; the readers already match both): one commit.

**Files:** Task 7's row in [Files](#files).

- [ ] **Step 1: Remove** `CODEX_UPDATE_PROMPT`, `CODEX_MODEL_MIGRATION` and `CODEX_SIGN_IN` from
  `lib/__fixtures__/takeoverScreens.ts`, and point each user at the capture: `update-prompt-0.178.0-100x30.txt`,
  `model-migration-0.178.0-100x30.txt`, `sign-in-0.178.0-100x30.txt`.
  - `messageHold.spec.ts`: the three keys leave `expected`; the captures read `update_prompt_open`,
    `model_prompt_open`, `sign_in_open` and dialogs `update`, `model`, `sign_in`; the update capture with
    `CODEX_PROMPT` under it reads no hold; `messageHold('cursor', <update capture>)` is null.
  - `runtimeProfileController.spec.ts`: `paneModal('codex', <update capture>)` is `update`.
  - `shortPane.spec.ts`: the three captures join a case `still holds every message at %s` with the takeover case's
    assertions.
- [ ] **Step 2: Re-record the golden**: `RECORD_OTHER_ENGINES_GOLDEN=1 npx vitest run src/engines/otherScreens.golden.spec.ts`;
  `git diff cli/src/engines/__fixtures__/other-screens.golden.json` shows only the three entries gone.
- [ ] **Step 3: Run** `grep -rn "CODEX_UPDATE_PROMPT\|CODEX_MODEL_MIGRATION\|CODEX_SIGN_IN" cli` (nothing) and
  `npx vitest run src/lib src/engines`. Expected: PASS.
- [ ] **Step 4: Commit** `Codex's update, model and sign-in screens tested on 0.178.0 captures, not stale transcriptions (#5623)`.

---

### Task 8: The dial rings for the rate-limit nudge (fake engine and e2e, Mac Studio)

**Effort:** high. **Depends on:** Task 3 (`rate-limit-nudge-0.178.0-80x24.txt`), Task 6 (its reader).

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/dialNeeds.e2e.ts`

**Interfaces:**
- Produces: `!ratelimit` (Codex): the turn answers and ends (its Stop hooks, then `task_complete`), then the nudge is
  drawn in the composer's place from the capture file, read as the directive runs, colors kept, its last line's color
  reset; Esc closes it and the composer comes back. Named in the file's header comment.

- [ ] **Step 1: Write the e2e**, after #5638's dialog case (or the pane question case on main):
  `it('Codex\'s rate-limit nudge after a turn is a row in Harness\'s own line, gone once its screen goes (#5623)')`:
  a Codex agent in a Harness pane (as `codexQueuedQuestion.e2e.ts` creates one), bound; a needs dial plugged and
  listed; `!ratelimit` sent until a row past the plug's 5 s settle (`take: true`), Esc closing each earlier one. Then:

```ts
expect(pane).toMatchObject({ id: expect.stringMatching(/^d[0-9a-f]{8}$/), agentId, engine: 'codex', text: 'Switch model?', kind: 'pane', ring: true, take: true })
expect(await d.capture(tmuxPane)).toContain('Approaching rate limits')
// Esc in the pane:
await rowGone(dial, pane.id, closed)
expect(await listAgain(dial)).toEqual([])
expect(said(dial, pane.id, 'ring', since)).toHaveLength(1)
for (const words of ['Approaching rate limits', 'Keep current model']) {
  expect(JSON.stringify(dial.messages)).not.toContain(words)
  expect(d.log()).not.toContain(words)
}
logHolds(d, pane.id)
```

- [ ] **Step 2: Add `!ratelimit`** to `fakeEngine.mjs` (after `finish`, then the drawing; Esc settles it as the account
  dialog's branch does).
- [ ] **Step 3: See it fail without the reader** (`<wt>` is the item worktree, `<sha>` Task 6's commit):
  `git -C <wt> diff <sha>^ <sha> -- cli/src/engines/codex/screen.ts | git -C <wt> apply -R`, then
  `cd <wt>/cli && TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts -t "rate-limit nudge"`.
  Expected: FAIL waiting for the row. Restore: `git -C <wt> checkout -- cli/src/engines/codex/screen.ts`;
  `git -C <wt> diff --quiet cli/src/engines/codex/screen.ts` holds.
- [ ] **Step 4: Run it green**, the same command: PASS. Then the whole `e2e/dialNeeds.e2e.ts`: PASS. If the row never
  rings because the after-turn window does not read the pane, stop and report: no watcher change in this item.
- [ ] **Step 5: Commit** `The dial rings Switch model? for Codex's rate-limit nudge after a turn, and stops once it
  closes (#5623)`.

---

### Task 9: `NEWEST_VERIFIED_CODEX` to 0.178.0 through the gate

**Effort:** high. **Depends on:** Task 3, Task 4 (kinds; `product-measurement.md`), Task 5, Task 6 (the ledger's
captures read as their readers read them).

**Files:** Task 9's row in [Files](#files).

**Interfaces:**
- Consumes: Tasks 5 and 6's lists of files that read; Task 3's file names.
- Produces: `NEWEST_VERIFIED_CODEX = '0.178.0'`; `screen-sources-0.178.0.json`; a ledger with no `open` outcome.

- [ ] **Step 1: The hook-hash check** (docs/engines.md step 4). In a scratch blob-less clone of `openai/codex` with tags
  `rust-v0.174.0` and `rust-v0.178.0`: `git diff rust-v0.174.0 rust-v0.178.0 -- codex-rs/hooks/src/engine/plugin_trust.rs
  codex-rs/hooks/src/engine/plugin_fingerprint.rs codex-rs/hooks/src/engine/discovery.rs codex-rs/protocol/src/hooks.rs`.
  `matches_hash`, `plugin_content_hash`, `hook_hash` and `HookHandlerConfig::Command`'s serialized fields unchanged (a
  new field skipped when unset counts as unchanged): go on. Anything else: stop and report to the builder; nothing is
  raised.
- [ ] **Step 2: Write the failing tests.** `codexPlugin.spec.ts`: `NEWEST_VERIFIED_CODEX` is `'0.178.0'`; `known` for
  `['0.172.0', '0.174.0', '0.175.0', '0.177.4', '0.178.0', '0.178.3']`; `newer` for `['0.179.0', '0.180.0-alpha.33',
  '1.0.0']`. `dialCodexPluginSetup.spec.ts`: the newest minor's patch `0.178.2` is `known`, above it `0.179.0` is
  `newer`, and the binary-changed case moves to `0.179.0`.
  Run `cd cli && npx vitest run src/devices/codexPlugin.spec.ts src/cable/dialCodexPluginSetup.spec.ts`: FAIL.
- [ ] **Step 3: Raise** `NEWEST_VERIFIED_CODEX` to `'0.178.0'`. The Step 2 specs PASS;
  `npx vitest run src/engines/waitingScreens/codex.spec.ts` FAILS with `no codex snapshot for 0.178.0`.
- [ ] **Step 4: The snapshot**: `cd cli && npx tsx scripts/list-waiting-screens.ts codex 0.178.0` writes
  `src/engines/codex/__fixtures__/screen-sources-0.178.0.json` (vendorRef `openai/codex@rust-v0.178.0 1009efd55b…`,
  101 sources). Rerun: FAIL with exactly the 8 new sources unmapped (spec, "The gate").
- [ ] **Step 5: The ledger.** Each `open('…')` becomes its outcome, and the `open` helper goes:

| id | outcome |
|---|---|
| request-user-input | `read: 'question'`, the `request-user-input-0.178.0-*` that read |
| update-prompt | `read: 'update'`, `update-prompt-0.178.0-*` |
| model-migration | `read: 'model'`, `model-migration-0.178.0-*`, `model-migration-required-0.178.0-*` |
| sign-in | `read: 'sign_in'`, `sign-in-0.178.0-*` |
| daemon-mismatch | `read: 'daemon'`, its captures; or `fromSource: 'codex-rs/tui/src/daemon_recovery.rs'` and its from-source file |
| windows-sandbox-setup | `read: 'sandbox'`, `fromSource: 'codex-rs/tui/src/chatwidget/windows_sandbox_prompts.rs'`, both from-source files |
| rate-limit-nudge | `read: 'model'`, `rate-limit-nudge-0.178.0-*` |
| permissions-request | `read: 'permission'`, `permissions-request-0.178.0-*` |
| user-verification | `read: 'question'`, `fromSource: 'codex-rs/tui/src/bottom_pane/user_verification.rs'`, its file |
| network-terminal-and-patch-approvals | `read: 'permission'`, the three screens' files (`fromSource` naming `bottom_pane/approval_overlay.rs` if one fell back) |
| mcp-approval-and-elicitation | `read: 'question'`, `mcp-tool-approval-0.178.0-*`, `mcp-elicitation-0.178.0-*` |
| resume-and-fork | `notAWait`: the picker is person-started (`codex resume` with no id, `/resume`); Harness resumes an agent in its own folder, so the cwd prompt shows only if it moved; Harness unarchives a thread before it resumes it (`engines/codex/adoption.ts`) |
| setup-imports | `notAWait`: its only sender is `/import`, which the person types |

  Each capture `{ file: 'engines/codex/__fixtures__/<name>', version: '0.178.0' }`, only files Tasks 5 and 6 found to
  read. Then 8 screens, `since: '0.178.0'`, one per new source, `notAWait` with the spec's reason for each
  (`loop:app/agents_overview_loading.rs`, `loop:app/cloud_switch_wait.rs`, `loop:app/event_dispatch.rs`,
  `select:app/reconnect.rs`, `select:chatwidget/reconnect.rs`, `select:chatwidget/cloud_plugins.rs`,
  `select:chatwidget/model_popup_state.rs`, `select:dot/reactions.rs`).
- [ ] **Step 6: Run** `npx vitest run src/engines/waitingScreens`: PASS.
- [ ] **Step 7: Words.** `codexPluginTrust.ts`'s source table reads "read at 0.172.0-0.178.0" and "unchanged from
  0.172.0 to 0.178.0"; `docs/product-measurement.md`'s "Which Codex do they run?" row says `known` reaches
  `NEWEST_VERIFIED_CODEX` 0.178.0 from the CLI that brings #5623 (0.174.0 before).
- [ ] **Step 8: Run** `npx vitest run src/devices src/cable/dialCodexPluginSetup.spec.ts src/engines/waitingScreens`,
  `npm run typecheck`: PASS. Commit `Codex 0.178.0 verified: its waiting screens read, its hook hash checked (#5623)`.
  The Codex hook trust run comes after the push (Verification).

---

### Task 10: One readers' table in Codex's fixtures README

**Effort:** medium. **Depends on:** Task 3 (README), Task 5, Task 6 (outcomes). Docs only: no failing test, one commit.

**Files:**
- Modify: `cli/src/engines/codex/__fixtures__/README.md`

- [ ] **Step 1: Write `## Screens that wait (#5623)`** above the existing sections: one sentence that it covers this
  item's screens and those Harness already read, not every Codex source (the gate's snapshots list those); a table
  `| Screen (codex-rs/tui/src/) | Read as | Line | Fixtures | Rings |` with a row for each screen of the spec's table
  (exec, network, terminal-input and apply_patch approvals; permissions request; MCP tool approval; MCP elicitation;
  user verification; request_user_input; queued question; hooks review; trust; capacity and usage limit as a turn's
  failed words; update; sign-in; model migration optional and required; rate-limit nudge; daemon mismatch; Windows
  sandbox; the workspace-owner nudge as Task 5 pinned it). `Line` is the dialog's fixed line, or "its own question,
  answered from the dial". `Rings`: mid-turn, after a turn, or launch (gap). Then **Not a wait**, a row each with its
  reason: setup imports, resume picker, cwd prompt, unarchive prompt, `resume_permissions.rs` (draws nothing), the 8
  new sources. Then the launch gap in two lines: a screen drawn before the conversation binds is not watched (#5479 Q2);
  `harness show` and `ps` say `needs you · <line>`, the dial does not ring.
- [ ] **Step 2: Check** every fixture the table names exists (`ls`), every reading matches Tasks 5 and 6's specs, and
  `npx vitest run src/engines/codex/fixtureRedaction.spec.ts` PASS. Commit `Codex's readers' table: what waits on the
  person and what does not (#5623)`.

---

## Verification

- **Local gates** (`python3 scripts/local-checks.py --list` on this branch's paths): `cli-core`, `npm run test:core` in
  `cli/` on macOS (kit `screen.ts`, `messageHolds.ts`). The builder runs `python3 scripts/local-checks.py --run` from a
  clean tree in `~/harnesses/wt-<pr>` and pastes its fence in the PR body.
- **By area, locally:** `cd cli && npx vitest run` and `npm run typecheck`; `cd backend && npx vitest run
  src/types/dialUsage.test.ts src/routes/productUsage.test.ts` and `npm run typecheck`; `cd desktop && env -u TMUX
  flutter test test/pending_question_test.dart`.
- **Not run by PR CI:** the stub's spec (`cd cli && npx vitest run --config evals/dial-skill/vitest.config.ts
  evals/dial-skill/codexStub.spec.ts`; the eval config keeps it out of CI).
- **End to end, the Mac Studio** (an isolated daemon per test with the in-memory fake backend, a fake needs dial and the
  fake Codex, no account): `cd cli && TMPDIR=/tmp npx vitest run --config vitest.e2e.config.ts e2e/dialNeeds.e2e.ts
  e2e/codexQueuedQuestion.e2e.ts e2e/updates.e2e.ts` (the nudge case; Codex's queued question and update prompt, whose
  reader paths Task 6 touches). A person would see the Codex pane's row `Switch model?` on the dial, one ring, gone once
  Esc closes the nudge. PR CI's `linux-e2e` runs `dialNeeds.e2e.ts` on Linux, with the canary for the
  `cli/e2e/harness/` change. No full e2e suite run: the fake engine change is one new directive.
- **Codex hook trust** (docs/engines.md step 4, after a Codex raise): one run on the branch. **Builder09 starts it**
  after the push: Actions → Codex hook trust → Run workflow on `feat/5623-codex-waiting-screens`, `cli_ref` empty.
  Fallback on the Mac Studio with Podman (`podman machine start` first): `BUNDLE_OUT_DIR=<bundle> node
  build-bundle.mjs` in `cli/`, then `bash cli/e2e/codexHookTrust/run.sh podman <checkout> <bundle> <out>`. The run
  tests 0.172.0 and npm's latest; the PR records its link and the versions its summary names.
- **Platforms** for the PR: macOS, Linux and Windows read the same pane text; captures are macOS; the Windows sandbox
  prompt is from source, laid out as Codex draws on Windows; Desktop on every platform (one map entry each); backend
  names only. No check needs Ken.

## For the final report (builder)

- The launch gap (#5479 Q2) named in the PR: update, model migration, sign-in, daemon mismatch, Windows sandbox.
- Found, not done (other 0.174.0 sources that look like waits, the spec's list): `chatwidget/plan_implementation.rs`,
  `chatwidget/luna_reserve_model.rs`, `chatwidget/safety_recourse.rs`, `chatwidget/misalignment_policy.rs`,
  `chatwidget/permission_discovery.rs`, `bottom_pane/actionable_banner.rs`, `onboarding/welcome.rs`,
  `onboarding/gateway.rs`, `startup_draft.rs`, `app/backend_selection.rs`; also `view:AppLinkView` (an MCP server's
  link, `Open link` / `Back`) and the unsupported MCP form whose `Decline…` row comes first (reads as a plain question).
  `lib/__fixtures__/permission-codex.txt` holds scratch paths (`/private/tmp/…`), outside Codex's folder.
- Each screen that fell back to from source, and any question size pinned `partial`.

## Open questions, settled (Builder09, 2026-12-17)

1. **Hold texts** (Decision 9): kept as drafted. They follow the existing `update_prompt_open` / `model_prompt_open`
   pattern word for word; the reviewer checks them against `docs/naming-system.md`.
2. **#5638's wrapped-row walk:** wait for #5638 and rebase onto it (the leader: it is close to merge), never written
   twice. If it is still open when Task 5 is ready, Task 5 waits; the other tasks go on.
3. **Cut or wrapped title:** the spec is fixed. Design now reads "a wrapped or cut title still reads, and a draft or
   scrollback quoting its words never does", as Evidence and #5638.
4. **The two `codex-0165-*` fixtures:** in scope. A home path in a committed fixture is a leak, and the redaction spec
   needs the whole folder clean.
