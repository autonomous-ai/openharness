# A restart keeps the model and effort the agent runs now (#6038): implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: follow docs/joining/phases.md phase 3 to carry out this plan task by task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every restart (a switch by tap, automatic, asked by an agent, Move all, Go back, a plain restart, a resume of a
stopped agent, the restore after a reboot) passes the model and effort the conversation runs now, explicitly, on Claude
Code and Codex.

**Architecture:** The engine worker reads the agent's own file and answers with **finished launch words**: Claude Code
`--effort <e>` (and `--model <m>`), Codex `-m <m>` (and `-c model_reasoning_effort="<e>"`). It answers through a new
snapshot kind on the existing worker transport (`engine_restart_read`), the same shape as the resume repair's. The core
asks once, after the old engine has stopped, with a 2 s deadline. It checks the words against a fixed table of flags
and value shapes, puts them at the end of the launch's `extraArgs` in place of any model and effort words already there,
and logs one line. With no answer, the launch is as today. Nothing is saved and the core keeps no new state.

The core's part lives in 5 files, 1 of them new (see "Core lines"). These stay untouched: `lib/transcriptTail.ts`,
`engines/codex/launch.ts`, `engines/claude/launch.ts`, `lib/launchModel.ts`, `lib/launchOverrides.ts`, the runtime
transport, `restart.ts`, `restartHome.ts`, `lib/restoreAgents.ts` and `lib/resumeAgentService.ts`. Codex gets no
`modelArgs`, so creates and the Codex picker work as today (leader, 7990968898, decision 1).

**Tech Stack:** TypeScript (daemon core, engine workers), vitest (unit, `test:core`, e2e on the fake engines), and the
real CLIs in throwaway Podman containers (the #6038 kit).

**Spec:** `docs/plans/2026-12-23-restart-keeps-model-effort-design.md`, the rule table on #6038 (comment 7990055176),
and the leader's decisions and cuts (comment 7990968898).

## Decisions this plan builds on (leader, 7990968898)

1. Codex's model and effort flags are passed on restarts only: no new create behaviour, and the Codex picker doesn't
   save to `launchModel`.
2. The restore after a reboot is a restart. Its reads run beside each other within a stated bound, and a slow one holds
   no other back.
3. The read runs after the old engine has stopped. When it fails or passes its 2 s deadline, nothing is passed and the
   restart goes on.
4. No row line, no row or Desktop change, no accounts-service state, no Flutter task. Where the ultracode version gate
   says no, `xhigh` is passed, and the PR says so.
- Cuts:
  - `/effort auto` uses no environment variable. With replies since, the most common level among them is passed;
    with none, nothing is passed (a stated limit).
  - With no reply yet and no `/effort` record, nothing is passed. The home's `modelSettings` is never read.
  - The file wins whenever it holds a record. `launchModel` is passed only when the engine answers nothing.
- Calls the leader accepted:
  - A Codex `turn_context` with a null effort passes `-m` alone.
  - Ultrathink and skill turns are left out by their markers.
  - The most common level of the last 5 replies is used, and a tie goes to the newer level.
  - After `ultra_effort_exit`, the level the ultracode record named is used.
  - A picker model name counts only on an exact `normalizeClaudeDisplay` match.
  - The grid-remembered model is still added when the answer names no model.
  - The deadline is 2 s.

## Decided here, within those rules

- **The bound.** The reader walks the newest 256 MiB of the file. A file larger than that is decided by what that part
  holds, and older records aren't seen. This Mac's agents' files are 0.2 to 250 MB (sizes only), and most are over
  88 MB: under "a file over the bound passes nothing", the longest agents would lose the fix. Records over 1 MiB are
  passed over unread, so a walk holds at most about 2 MiB.
- **The walk is the core's unchanged `scanRecordsBackward`.** It was measured on the Mac Studio (M2 Ultra, warm cache)
  with a visit that only looks for a marker. A 100 MB file takes 120-180 ms (53,821 records) and 256 MiB about 430 ms.
  A 1 MiB-chunk copy of the loop took 128 ms on 100 MB, about 20 % less, which isn't worth a core change. The floor
  (1 MiB reads plus a raw `lastIndexOf`) is 44 ms. The spec's "1 MiB chunks… about 50 ms" line is replaced by these
  numbers in the PR.
- **The reboot's bound.** After a reboot, the boot pass holds every Claude Code and Codex row for `native`
  (lib/restoreAgents.ts `needs`). The held launches then bring them back one agent per flight, at most 4 flights at
  once across the core (core/agents/heldLaunches.ts `restoreOne`). So each read runs in its own flight, at most 4 at
  once, each within 2 s. A slow read holds only its own flight. No prefetch and no change to `restoreAgents.ts` are
  needed.
  - The 2 s counts from the ask and includes the worker's start. The engine workers start on demand. In this Mac's log,
    six starts took 70-120 ms from spawn to connect.
  - A read past its 2 s passes nothing and logs `keeps nothing · ENGINE_UNAVAILABLE`.
- **The transport's bounds.** At most 4 reads at once per engine in the core and in the worker: the walk is CPU on the
  worker's one thread, and fewer at once means more finish in time. At most 60 queued, so 64 in all, which is over 5
  times this Mac's 11 Claude Code agents. Past that, `ENGINE_BUSY`: nothing passed, logged.
- **Who isn't asked:**
  - an engine other than Claude Code and Codex;
  - an engine its worker doesn't host (inline or older-master mode);
  - a row with no `sessionId` or `transcriptPath`;
  - a grid or saved-API row, or a launch onto one. These are `session.gridLaunch` and `launch.gridLaunchRecord`, so a
    retarget never asks.
  - A host move to the pty host (`core/agents/hostMove.ts`) builds its argv while the engine runs, and its fallback
    replaces `prepareResume`, so it passes what it passes today (question 1).
- **Measures:** one log line per ask with the rule word, the effort word and the ms. It holds no path, no model shape
  outside the checked one, and no content. No product measure.

## Global Constraints

- One rule for both engines, always explicit: Claude Code `--effort <e>` (and `--model <m>` when the answer names a
  model), Codex `-m <m>` (and `-c model_reasoning_effort="<e>"` when the thread names an effort).
- The core runs no words a component hands it (cli/AGENTS.md, Protect the core, rule 5). It accepts only these flags,
  each at most once, and only with values of these shapes. Anything else is no answer:
  - Claude Code: `--effort` with a value in `RUNTIME_EFFORTS` other than `auto`; `--model` with a `MODEL`-shaped value.
  - Codex: `-m` with a `MODEL`-shaped value (required); `-c` with
    `model_reasoning_effort="<word in RUNTIME_EFFORTS other than auto>"`.
  - The shapes are `storedLaunchModel`'s (lib/launchModel.ts, unchanged), and the words are `RUNTIME_EFFORTS`'s
    (engines/kit/runtime.ts, unchanged).
- "Only the agent's own records count." The worker refuses a path whose file name isn't the session's own
  (`<sessionId>.jsonl` for Claude Code, `…-<sessionId>.jsonl` for Codex), so a subagent's file is never read.
  `api-request-blob` and `api-request-route` records are never parsed. "Unknown words count as no record, and the
  reader looks further back."
- Nothing is written to the row, to `launchModel`, or to any account's `settings.json` or `config.toml` (byte for byte).
- Ultracode gate: `CLAUDE_ULTRACODE_MIN_VERSION = [2, 1, 209]` (engines/claude/runtimeProfile.ts) against the row's
  `cliVersion`. Below it, or unknown, the answer is `xhigh`.
- "Never invent a field name" (cli/src/engines/README.md). Every record shape below was read off the kit's real runs
  (`/Users/macken/harnesses/6038-box/`).
- Every transcript read goes through `openTranscript` (cli/AGENTS.md rule 10). Both readers walk only through
  `scanRecordsBackward` and join `transcriptOpen.guard.spec.ts`'s `WHOLE` list.
- Coverage gate: `npm run test:core` at 100 % per file for every core file touched. Those are
  `engines/worker/restartProtocol.ts` (new), and `core/agents/launch.ts`, `swap.ts` and `restoreLaunch.ts`, which are
  at 100 % today. `core/main.ts` is outside coverage, so its lines are proved by the e2e. A new core spec joins
  `src/architecture.coreSpecs.txt` with `npx tsx scripts/gen-core-specs.ts`.
- Fixtures: made-up values in the real shapes, UTC timestamps, no emails, and no `/Users/`, `/private/` or `/home/`
  paths (each engine's `fixtureRedaction.spec.ts`). They are flat files in `engines/<engine>/__fixtures__/`.
- No flaky-table edits, and no other host app named. Copy follows docs/naming-system.md.
- Platforms: macOS, Linux and Windows alike: argv words and transcript reads only. The path checks use `node:path`'s
  `isAbsolute` and `basename` for the platform it runs on, and the walk reads CRLF.
- Shell: rm only on a guarded path (`rm -rf "${X:?}/y"`), never in a command with cd. Every tmux command is
  `env -u TMUX -u TMUX_PANE tmux -S "${SOCK:?}" …`. In zsh, no `${(f)...}`. No bare `git stash`.

## Review Focus

1. **A worker's answer becomes argv.** `restartAnswer` accepts only the flag table above, each flag once, with checked
   values. `keptArgs` removes only whole pairs of those same flags. Tests: Task 7, `refuses any other flag, a flag
   twice, a value of another shape, or a Codex answer with no -m`; `keptArgs replaces the engine's model and effort
   pairs and leaves every other word`.
2. **Outside text that holds a command's words.** A prompt, a tool result or a pasted log containing
   `<local-command-stdout>Set effort level to max …` is never a record. Only a linked command and output pair counts.
   Test: Task 5, `ignores a prompt or tool result that holds the command's words`.
3. **A file that is half-written, shrinks or is replaced under the walk.**
   - A half-written last line is passed over and the walk goes on.
   - A file replaced since the stat (`expectedFile`), or one that shrank (the walk resolves `false`), passes nothing.
   - Tests: Task 5, `passes over a half-written last line` and `answers nothing when the file was replaced or shrank
     under the walk`, and Task 6, the same for a rollout.
4. **A worker that is slow, gone, starting or older.** Nothing is passed, the restart goes on, and one log line says so.
   Tests: Task 8, `a worker that never answers: nothing, after RESTART_WAIT_MS, one line` and `an older worker that
   doesn't know the read: nothing`.
5. **The home restart's time.** The read sits inside `swap.prepareResume`, which restartHome.ts bounds with
   `REPAIR_MS` (4 s). Its at most 2 s comes out of the `start` step's 30 s: a Codex repair at its full 4 s plus 2 s
   still leaves the 24 s the respawn and its look need. Test: Task 9,
   `a home restart whose prepareResume takes REPAIR_MS and RESTART_WAIT_MS still starts`.
6. **The file wins over `launchModel`.** With an answer, the launch model's `--model` and `--effort` and Codex's
   remembered `-m` go, and the owner's words stay last. With none, the launch is as built. Tests: Task 3 and Task 9.

---

## Core lines

| File | Change | Why it can't stay out |
|---|---|---|
| `engines/worker/restartProtocol.ts` (new, one line in `architecture.coreFiles.txt`) | the read's names, version, bounds, the ask's check for the worker, the answer's check and `keptArgs` for the core | The worker's words are checked in the core's process before they reach argv (rule 5). Both sides share one protocol file, as every worker kind does (`resumeRepairProtocol.ts`). |
| `core/agents/launch.ts` | `askRunning` (who is asked, the deadline, the log line) and `relaunchStopped` (a stopped agent's resume) | Where the core builds what a relaunch needs. The resume's overrides are built here, after its engine has stopped, so `resumeAgentService.ts` and `lifecycle.ts` stay out. |
| `core/agents/swap.ts` | the read after the conversation is prepared, and the kept words in the relaunch's options | The only code that runs between the old engine's stop and the new argv for a plain restart, both home-restart tries, Move all and Go back. `restart.ts` and `restartHome.ts` stay out. |
| `core/agents/restoreLaunch.ts` | the same, in the `prepare !== false` branch | The reboot restore's launch is built here once the engine is gone. A host move's `prepare: false` asks nothing. |
| `core/main.ts` | the snapshot transport, its connect and disconnect fencing, and the ask handed to the three callers | The core's wiring. |

## File map (not core)

| File | Change |
|---|---|
| `cli/e2e/harness/fakeEngine.mjs`, `fakeEngineModels.mjs`, `accounts.ts`, `movedHomes.ts` | the fakes run as the real CLIs |
| `cli/e2e/restartKeepsEffort.e2e.ts` (new) | the fakes' rules and every proof, both engines |
| `cli/e2e/accountSwitch.e2e.ts` | the existing models test on the real settings shape |
| `cli/src/engines/claude/restartProfile.ts` (new), spec, fixtures | Claude Code's reader |
| `cli/src/engines/codex/restartProfile.ts` (new), spec, fixtures | Codex's reader |
| `cli/src/engines/claude/runtimeProfile.ts` | exports `CLAUDE_ULTRACODE_MIN_VERSION` and `normalizeClaudeDisplay` |
| `cli/src/engines/worker/restartRequests.ts` (new), spec | the worker answers the read |
| `cli/src/engines/worker/process.ts` | registers it for `claude` and `codex` |
| `cli/src/engines/kit/transcriptOpen.guard.spec.ts` | the two readers join `WHOLE` |

---

### Task 1: The fake Claude Code runs as the real one did on the stubs

Effort: **high**. Depends on: none. Core: none.

**Files:**
- Create: `cli/e2e/restartKeepsEffort.e2e.ts`, with `describe('the fakes run as the real CLIs did on the stubs (#6038)')`.
- Modify: `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/harness/fakeEngineModels.mjs`, `cli/e2e/harness/accounts.ts`, `cli/e2e/harness/movedHomes.ts`.
- Kit only: `/Users/macken/harnesses/6038-box/claude/probe-6038-flags.sh`. It follows `claude/run.sh`: `--network
  none`, made-up homes, the stubs, and the container removed at the end.
- Start from 989c5d0d15, not from 8a2c407135. Its two tests come back in Task 3 on the real shapes, and its
  `saveEffort` and `settingsRunOf` are not carried over.

**Interfaces:**
- Produces:
  - `TestAccounts.prefers(account, model, effort = 'high')`. For Claude it writes `{ model, modelSettings: { [model]:
    { effortLevel: effort } } }`; Codex is unchanged.
  - `launchesOf(d: IsolatedDaemon): Array<{ engine: string; args: string[] }>` in `movedHomes.ts`, read from
    `launch-argv` (modelSwitch.e2e.ts's inline reader moves there).
  - The fake's `runs <model> · <effort>` lines, unchanged in form.

These are the real shapes the fake must write, from out2/ and out4/:

| Typed | Records written (all `type:"user"`, `isSidechain:false`; caveat → command → output linked by `parentUuid`, one new `promptId`) | Saved to the home's `settings.json` |
|---|---|---|
| `/effort low\|medium\|high\|xhigh` | caveat `isMeta:true` `<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It's recorded here as context for later messages.</local-command-caveat>`; command `<command-name>/effort</command-name>\n            <command-message>effort</command-message>\n            <command-args>LEVEL</command-args>`; output `<local-command-stdout>Set effort level to LEVEL (saved as your default for new sessions): …</local-command-stdout>` | `modelSettings[<full model id>].effortLevel = LEVEL`, other keys kept |
| `/effort max` | output `Set effort level to max (this session only): …` | nothing |
| `/effort ultracode` | output `Ultracode on (this session only): dynamic workflows on every task. Effort stays max.`; the next turn writes `{type:"attachment",attachment:{type:"ultra_effort_enter",reminderType:"full"}}`, and the first turn after a later `/effort` writes `{attachment:{type:"ultra_effort_exit"}}` | nothing |
| `/effort auto` | output `Effort level set to auto`; the session runs at `medium` | `modelSettings[<model>].effortLevel` removed |
| `/effort <other word>` | output `Unknown option: <word>. Options: low, medium, high, xhigh, max, auto, ultracode [on\|off]` | nothing |
| `/model <alias>` | output ``Set model to `<Display>` and saved as your default for new sessions``; the effort is kept (note 2) | top-level `model` |
| `ultrathink …` (a prompt) | `{attachment:{type:"ultrathink_effort"}}`; that turn's replies run at `xhigh`, and the level is unchanged | nothing |
| `/<skill>` for `skills/<name>/SKILL.md` | `<command-message>NAME</command-message>\n<command-name>/NAME</command-name>`, then `isMeta` `Base directory for this skill: DIR\n\n…`; that turn runs at the skill's `effort:` frontmatter (the key the fake already reads for agents) | nothing |

- Each assistant record carries a top-level `effort`: the effort that turn ran at.
- A start or a resume takes `--effort`, else the home's `modelSettings[<model>].effortLevel`, else `medium`. The
  top-level `effortLevel` is never read.
- A resume's model is `--model`, else the last reply's `message.model` in the file, else the home's `model`. So a
  `/model` with no turn after it is lost.
- Each running session keeps its own level: another session's `/effort` writes the file but never changes a running one.
- `--effort ultracode` and `--resume … --model … --effort …` act as Step 1's probe records.

- [ ] **Step 1: Ask the real Claude Code 2.1.357 the two things the fake can't be told from the kit yet.**
  - (a) `--resume <sid> --model sonnet --effort xhigh` in home B, whose settings name `opus` and level `low`. Record
    the request's `params.model` and `params.output_config.effort`, and `jdiff.py` of home B's `settings.json`.
  - (b) `--resume <sid> --effort ultracode`. Record whether the next turn writes `ultra_effort_enter`, and the
    request's effort.
  - Post both results on #6038 as one table (check, argv, request model and effort, settings changed), with the out
    folders' paths and no content from a home.
- [ ] **Step 2: Write the failing tests** in the new file's describe, on a Claude agent with two accounts:
  - `claude: /effort writes the three linked records and the per-model level; max, ultracode and auto save as Claude Code does`.
    It asserts the records' `content`, the `parentUuid` chain and the shared `promptId`. Home A's `settings.json` is
    `{ model: 'claude-opus-5-5', modelSettings: { 'claude-opus-5-5': { effortLevel: 'xhigh' } } }` after
    `/effort xhigh`. It is the same after `/effort max` and after `/effort ultracode`, and has no `effortLevel` for the
    model after `/effort auto`.
  - `claude: a start and a resume take --effort, else the home's per-model level, else medium, never a top-level effortLevel`.
    A home with `{ effortLevel: 'low' }` alone resumes as `runs claude-opus-5-5 · medium`.
  - `claude: a resume keeps the last reply's model, takes --model over it, and loses a /model with no turn after`.
  - `claude: each reply records its effort, an ultrathink turn runs at xhigh, and a second session keeps its own level`.
  - `claude: --effort ultracode starts ultracode where its version takes it` (as Step 1 (b) recorded).
- [ ] **Step 3: Run them and watch them fail.** `cd cli && npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts -t "claude:"`.
  Expected: FAIL, because today's fake writes `type:'system'` records and a top-level `effortLevel`.
- [ ] **Step 4: Teach the fake those rules.**
  - In `fakeEngine.mjs`, change:
    - the `/model` and `/effort` handling (about lines 2179-2190);
    - the start and resume effort and model (about lines 968-978);
    - every Claude assistant record (through the `claude()` helper);
    - the `ultrathink` and skill prompts.
  - In `fakeEngineModels.mjs`, `settingsRun` reads `modelSettings[model].effortLevel`, and `lastRun` reads the last
    reply's `effort`.
  - Change `prefers`, and update the existing `the same models for the agent and its subagents…` test in
    accountSwitch.e2e.ts to it.
- [ ] **Step 5: Run the tests and the other account suites.** Run the Step 3 command, then
  `npm run test:e2e -- e2e/accountSwitch.e2e.ts e2e/accountMoveAll.e2e.ts e2e/restartHome.e2e.ts e2e/modelSwitch.e2e.ts`.
  Expected: the new tests PASS, and the others PASS as before. A test that now fails on the faithful fake is named in
  the task report, not bent to pass.
- [ ] **Step 6: Commit:** `e2e: the fake Claude Code saves and restores its effort as 2.1.357 does (#6038)`.

### Task 2: The fake Codex runs as the real one did on the stubs

Effort: **high**. Depends on: none. Core: none.

**Files:**
- Modify: `cli/e2e/harness/fakeEngine.mjs`, `cli/e2e/harness/fakeEngineModels.mjs` and
  `cli/e2e/restartKeepsEffort.e2e.ts` (the same describe).
- Kit only: `/Users/macken/harnesses/6038-box/probe-resume-flags.sh`, following `run-box.sh`.

**Interfaces:**
- Produces:
  - From version 0.172.0, the fake's `turn_context` carries `effort` (0.172.0 and 0.180.0 write `effort` and no
    `reasoning_effort`, in every kit rollout). Below that it keeps `reasoning_effort`.
  - `thread_settings_applied` as today's `applyChoice` writes it, but only once the thread has had a turn.
  - A resume runs as Step 1 recorded.

- [ ] **Step 1: Ask real Codex 0.172.0 and 0.180.0 what a resume with the words named runs.**
  - Run a thread at `gpt-6-luna`/`xhigh` in a home whose `config.toml` names `gpt-6-sol`/`low`, and quit.
  - Resume it with Harness's argv plus the kept words where the core puts them, at the end:
    `resume <id> -c model_provider="openai" -m gpt-6-luna -c model_reasoning_effort="xhigh"`. Do it once more with
    `-m gpt-6-luna` alone.
  - Expected: the stub's first request after the resume carries `gpt-6-luna` and `xhigh` (the second run carries the
    home's effort), and `config.toml` is unchanged (`snapdiff.mjs`).
  - Also: a subagent spawned after the resume runs its own model and effort.
  - Post the results on #6038 beside Task 1's.
- [ ] **Step 2: Write the failing tests** (the fake's version set to `0.180.0`):
  - `codex: a resume restores the thread's model and effort only when its launch names no model, provider or effort`.
    A bare resume runs the thread's. With `-c model_provider="openai"` it runs the home's `config.toml`. With `-m`
    and `-c model_reasoning_effort=` it runs what Step 1 recorded.
  - `codex: a pick writes thread_settings_applied once the thread has had a turn, and nothing before`.
  - `codex: the picker's default writes model and model_reasoning_effort to config.toml, its session choice (s) nothing`.
    The reasoning screen's footer is `enter default · s session · esc back`, as 0.180.0 draws it.
- [ ] **Step 3: Run them and watch them fail.** `cd cli && npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts -t "codex:"`. Expected: FAIL.
- [ ] **Step 4: Teach the fake those rules.**
  - The resume rule goes beside the `before` and `settings` lines (about line 968).
  - The pick goes in `applyChoice`, and the reasoning view's Enter writes `config.toml`.
  - In `fakeEngineModels.mjs`, `lastRun` reads `effort ?? reasoning_effort` and also takes a later
    `thread_settings_applied`.
- [ ] **Step 5: Run** the Step 3 command, then
  `npm run test:e2e -- e2e/accountSwitch.e2e.ts e2e/modelSwitch.e2e.ts e2e/engineModelControl.e2e.ts`.
  Expected: the new tests PASS. If a Codex picker test fails because Harness's driver accepts with a digit (the
  "default" choice, which now writes `config.toml`), name it in the report as a finding for the leader. Don't change
  the driver.
- [ ] **Step 6: Commit:** `e2e: the fake Codex restores a resumed thread's settings as 0.180.0 does (#6038)`.

### Task 3: Claude Code's proofs, red

Effort: **high**. Depends on: Task 1. Core: none.

**Files:** Modify `cli/e2e/restartKeepsEffort.e2e.ts`, adding
`describe('claude: a restart keeps what the agent runs (#6038)')`.
- Two accounts: A prefers `claude-opus-5-5`/`high`, and B prefers `claude-haiku-5-5`/`low`.
- Subagent definitions: `scout` (`model: claude-sonnet-5-5`) and `mate` (none).

**Interfaces:**
- Consumes: `prefers`, `launchesOf`, `accounts.tap`, `accounts.limit`, `restarted`, the Move all helpers from
  accountMoveAll.e2e.ts, and a reboot as adopt.e2e.ts makes one (`await d.stop(); await d.tmux.run('kill-server');
  await d.start()`).
- Produces: with `E2E_LAUNCHES_OUT=<file>` set, each test appends its `launchesOf(d)` entries to the file as JSON lines
  (the test's name, the engine and the args). Task 11 reads them.

- [ ] **Step 1: Write the failing tests.** Each asserts the fake's `runs` lines. The "nothing passed" cases assert the
  last `launchesOf(d)` entry instead.
  - `there and back by tap: the agent and its subagents run what they ran, whatever each account saves`. After
    `/effort xhigh` on A, the tap and Go back both give `['runs claude-opus-5-5 · xhigh', 'subagent scout runs
    claude-sonnet-5-5 · xhigh', 'subagent mate runs claude-opus-5-5 · xhigh']`.
  - `each other way of switching passes it too: automatic, asked by the agent, Move all` (one `it` per way).
  - `a plain restart at max: max again` and `a resume of a stopped agent at max: max again` give
    `['runs claude-opus-5-5 · max']`.
  - `a reboot: each agent comes back at what it ran`: two agents, at `xhigh` and at `max`, and the tmux server killed
    with the daemon stopped.
  - `the newest choice wins, at this restart and the next`. Replies at `xhigh`, then `/effort high` with no turn, then
    a restart give `· high`. Then `/effort max` and a second restart give `· max`.
  - `a subagent at another effort is never the agent's`. `!spawn scout effort=low`, then a switch: the agent runs at
    `xhigh`.
  - `one ultrathink turn among the last replies doesn't count`. Four replies at `medium` and one ultrathink give `· medium`.
  - `auto: the level most replies since it ran at`.
  - `auto with no reply since: nothing is passed`. The last launch's args hold no `--effort` (a stated limit).
  - `ultracode where its Claude Code takes it (2.1.270), xhigh where it doesn't (2.1.205)`, with the fake's `version` set.
  - `a /model with no turn after: that model`. `/model sonnet` puts `--model sonnet` in the last launch.
  - `no record yet: nothing is passed`. The last launch's args hold no `--effort` and no `--model`.
  - `an unknown effort or a model of another shape in the file: not passed`. `/effort turbo` and `/model a$b` leave
    the argv without those values.
  - `the file wins over a saved choice: its --model and --effort go`. An agent is created on `haiku` at `low` (its
    `launchModel`), and then `/effort xhigh` is typed. The last launch holds `--effort xhigh` once, and no
    `--model haiku`.
  - `a saved choice still passes when the file holds nothing`. The same create with no reply gives `--model haiku
    --effort low`, as today.
  - `no account's settings.json changes, byte for byte, across a switch there and back`.
- [ ] **Step 2: Run them.** `cd cli && npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts -t "claude: a restart"`.
  Expected: every test FAILS but these, which pass today and guard the fix: `auto with no reply since`,
  `no record yet`, `a saved choice still passes` and the byte-for-byte test.
- [ ] **Step 3: Commit the red tests** (phases.md: the red test is committed before its code):
  `e2e: red, a Claude Code restart keeps its model and effort (#6038)`.

### Task 4: Codex's proofs, red

Effort: **high**. Depends on: Task 2. Core: none.

**Files:** Modify `cli/e2e/restartKeepsEffort.e2e.ts`, adding
`describe('codex: a restart keeps what the agent runs (#6038)')`. Accounts A (`gpt-5.5-codex`/`high`) and B
(`gpt-5.5-mini`/`low`), and the fake's version `0.180.0`.

- [ ] **Step 1: Write the failing tests:**
  - `there and back by tap: the agent and its subagents run what they ran, whatever each config.toml names`.
  - `each other way of switching passes it too: automatic, asked by the agent, Move all`.
  - `a plain restart: the thread's model and effort, not the home's`.
  - `a resume of a stopped agent: the thread's`.
  - `a reboot: each agent comes back at its thread's model and effort` (two agents).
  - `a pick with no turn since: the newest wins` (a `thread_settings_applied` after the last `turn_context`).
  - `a subagent at another effort is never the agent's`.
  - `no rollout yet: nothing is passed` (no `-m` and no `model_reasoning_effort` in the last launch).
  - `an unknown effort in the rollout: not passed, and the one before it is`.
  - `a create passes no model or effort words, as today` (decision 1).
  - `no account's config.toml changes, byte for byte, across a switch there and back`.
- [ ] **Step 2: Run:** `cd cli && npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts -t "codex: a restart"`. Expected:
  FAIL, but for `no rollout yet`, `a create passes…` and the byte-for-byte test.
- [ ] **Step 3: Commit:** `e2e: red, a Codex restart keeps its model and effort (#6038)`.

### Task 5: Claude Code's reader

Effort: **xhigh** (outside text decides argv). Depends on: Task 1 (its Step 1 (b) for the ultracode case). Core: none.

**Files:**
- Create: `cli/src/engines/claude/restartProfile.ts` and `restartProfile.spec.ts`.
- Create these fixtures from the kit's real records, with made-up text, ids and paths (`/tmp/box/work`), in
  `cli/src/engines/claude/__fixtures__/`:
  - `restart-effort-2.1.357.jsonl` (out2's whole sequence);
  - `restart-auto-2.1.357.jsonl` (out4 `00745603…`);
  - `restart-picker-2.1.357.jsonl` (out4 `ea9d5745…` and `ffc8e2fb…`);
  - `restart-two-sessions-2.1.357.jsonl` (out4 `83441a2b…`);
  - `restart-unknown-2.1.357.jsonl` (out4 `0854451c…`);
  - `restart-clear-2.1.357.jsonl` (out4 `631d0ee4…`).
  - They keep the real records' `api-request-blob` and `api-request-route` lines and attachments, made up.
- Create: `cli/src/engines/worker/restartProtocol.ts`, with the two types below alone. Task 7 adds the rest, and the
  readers import only its types.
- Modify: `cli/src/engines/claude/runtimeProfile.ts` (export `CLAUDE_ULTRACODE_MIN_VERSION` and
  `normalizeClaudeDisplay`), and `cli/src/engines/kit/transcriptOpen.guard.spec.ts` (`WHOLE` gains the reader).

**Interfaces:**
- Produces the two types the readers and the link share:

```ts
export interface RestartAsk { sessionId: string; transcriptPath: string; cliVersion: string | null }
/** Finished launch words for the restart, and which rule found them, for its log line: never content. */
export interface RestartAnswer { args: string[]; rule: 'command' | 'auto' | 'replies' | 'thread' }
```

- Produces: `claudeRestartArgs(ask: RestartAsk, until: number, walk = scanRecordsBackward): Promise<RestartAnswer | null>`.
  It stats `ask.transcriptPath`, then walks it from that size with that file identity as `expectedFile`, records up
  to 1 MiB (`RECORD_BYTES`), and no further back than 256 MiB from the end (`READ_BYTES`). It stops at `until`
  (checked in each visit) and answers null.

The rules, walking newest first (the #6038 table, with the leader's cuts):

1. **An effort record** is a `type:"user"` output whose `parentUuid` is the `uuid` of a `type:"user"` command record
   with the same `promptId`, both with `isSidechain:false`.
   - The command's content is exactly the `/effort` or `/model` shape in Task 1's table, and the output's string
     content is one `<local-command-stdout>…</local-command-stdout>`.
   - The walk meets the output first, so it keeps at most 8 outputs aside, by `parentUuid`, until it meets their
     command.
   - Its words, and what they pass:
     - `Set effort level to <L>` → L.
     - `Ultracode on` → `ultracode` when `versionAtLeast(ask.cliVersion, CLAUDE_ULTRACODE_MIN_VERSION)`, else `xhigh`.
       With an `ultra_effort_exit` attachment newer than it → `max`, the level its words name ("Effort stays max").
     - `Effort level set to auto` → the most common level among the own replies newer than it (rule 3's count), with
       `rule: 'auto'`. With none, no effort (cut).
     - ``… with `<L>` effort`` on a `/model` output → L.
     - Any other words (`Cancelled`, `Unknown option: …`) are no record, and the walk goes on.
2. **A model** comes only from a `/model` record newer than the newest own reply. It is the command's `<command-args>`
   when that is non-empty and `MODEL`-shaped. Otherwise it is the picker's `` `Display` `` when `normalizeClaudeDisplay`
   maps it exactly. Otherwise there is none.
3. **No effort record in the part read:** the most common level among the newest 5 own replies, a tie going to the
   newer level (`rule: 'replies'`).
   - A reply is one assistant message: `type:"assistant"` records with `isSidechain:false`, counted once per
     `message.id`, with an `effort` in Claude's levels.
   - A reply of a turn that holds an `ultrathink_effort` attachment, or whose prompt is a skill (its `isMeta`
     `Base directory for this skill:` record), is left out. The walk keeps the current turn's levels aside until it
     meets that turn's prompt.
4. **Nothing to pass:** no reply and no record (cut), an empty file, a walk that resolves `false` or throws, or
   `until` reached → null.
5. The answer's words: `['--effort', E]`, then `['--model', M]` when rule 2 found one. With neither → null.
6. **What the walk never reads:** `api-request-blob` and `api-request-route` records are passed over unparsed, by a
   marker check before `JSON.parse`, as deviceClaude/codexTurn.ts does. Only records holding one of the markers this
   walk needs are parsed.
7. **When the walk stops:** once the effort is decided and the model is too.
   - The effort is decided by a counting effort record, `auto` included: with no reply since it, nothing is passed, and
     no older record is looked for.
   - The model is decided by the first own reply, or a `/model` record before it.
   - Otherwise the walk goes on to the start of the file or the 256 MiB bound.

- [ ] **Step 1: Write the failing tests**, one per rule, on the fixtures:
  - `the newest /effort record wins over later replies` (`xhigh` after `medium` replies → `--effort xhigh`, `rule: 'command'`).
  - `a record older than the replies still wins: replies at high after /effort xhigh pass xhigh` (today's bug in a file).
  - `max and the picker's "with X effort" count as records`.
  - `an /effort record holds across a /model that names no effort` (note 2).
  - `ultracode where its Claude Code takes it, else xhigh` (cliVersion `2.1.357`, `2.1.205` and null).
  - `an ultracode ended by ultra_effort_exit passes max`.
  - `auto with replies since: their most common level; with none: no effort`.
  - `a /model newer than the last reply names the model, by its args or the picker's exact name; another name, none`.
  - `a /model older than the last reply names none`.
  - `with no effort record, most of the last 5 replies, leaving out an ultrathink and a skill turn, a tie to the newer`.
  - `a reply's records count once`.
  - `no record and no reply: null` and `a cleared conversation's new file before its first reply: null` (note 5).
  - `two sessions on one home: each file answers its own level` (note 1).
  - `Cancelled and Unknown option are no record: it reads further back`.
  - `ignores a prompt or tool result that holds the command's words` (Review Focus 2). These are a person's prompt
    whose string content is the output text, and a tool result holding the whole triple.
  - `ignores a sidechain's records`.
  - `passes over a half-written last line` (Review Focus 3).
  - `answers nothing when the file was replaced or shrank under the walk` (`walk` resolves `false`, or throws
    `ENGINE_CONTROL_BOUNDARY_CHANGED`).
  - `reads only the newest 256 MiB`. A `walk` stub visits an effort record at an offset past the bound and replies
    after it: the replies decide.
  - `passes over a record over 1 MiB unread`.
  - `stops at its time and answers null`.
  - `never parses an api-request-blob line` (a spy on `JSON.parse` sees none).
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/engines/claude/restartProfile.spec.ts src/engines/claude/fixtureRedaction.spec.ts src/engines/kit/transcriptOpen.guard.spec.ts`.
  Expected: FAIL (there is no module).
- [ ] **Step 3: Write `claudeRestartArgs`** on `scanRecordsBackward`. The walk holds only:
  - the pending outputs;
  - up to 5 reply levels and the current turn's;
  - the turn markers seen since the last prompt;
  - whether an `ultra_effort_exit` was seen.
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS. Then measure under `RUN_PERF=1` in the spec, warm cache:
  - one 100 MB and one 256 MiB made-up file with no record (the full walk);
  - four 256 MiB files at once (a reboot's 4 flights).
  - Put the times in the task report. The plan's numbers are 120-180 ms for 100 MB and about 430 ms for 256 MiB.
- [ ] **Step 5: Commit:** `claude: read what a conversation runs now, as launch words for its restart (#6038)`.

### Task 6: Codex's reader

Effort: **high**. Depends on: Task 5 (the types). Core: none.

**Files:**
- Create: `cli/src/engines/codex/restartProfile.ts` and `restartProfile.spec.ts`.
- Create these fixtures from the kit's rollouts (`out/picks/c180`, `out/run-3`), with made-up ids and paths:
  `cli/src/engines/codex/__fixtures__/restart-turns-0.180.0.jsonl`, `restart-pick-after-turn-0.180.0.jsonl`,
  `restart-subagent-parent-0.180.0.jsonl`, and `restart-null-effort-0.180.0.jsonl`. The last is the S3 turn's real
  `turn_context` line with `effort` set to `null`, since no kit rollout holds one.
- Modify: `cli/src/engines/kit/transcriptOpen.guard.spec.ts` (`WHOLE` gains the reader).

**Interfaces:**
- Produces: `codexRestartArgs(ask: RestartAsk, until: number, walk = scanRecordsBackward): Promise<RestartAnswer | null>`,
  with the same stat, identity, bounds and time as Task 5.

The rule: walking back from the end, the first of these decides (`rule: 'thread'`):
- a `turn_context` line: `payload.model` and `payload.effort ?? payload.reasoning_effort`;
- an `event_msg` whose `payload.type` is `thread_settings_applied` and whose `payload.thread_id` is `ask.sessionId`:
  `payload.thread_settings.model` and `.reasoning_effort`.

What it answers:
- The model must be `MODEL`-shaped. Without one, the line is no record and the walk goes on.
- An effort in Codex's levels other than `auto` (`CODEX_EFFORTS`) → `['-m', M, '-c', 'model_reasoning_effort="E"']`.
- A null effort (Codex's own default, which Harness calls `auto`) → `['-m', M]` (accepted call).
- Any other effort word: no record, and the walk goes on.
- Only lines that hold `"turn_context"` or `"thread_settings_applied"` are parsed.

- [ ] **Step 1: Write the failing tests:**
  - `the later of the last turn_context and the last thread_settings_applied`, both orders.
  - `0.180's effort and the older reasoning_effort`.
  - `a null effort passes -m alone`.
  - `a thread_settings_applied of another thread doesn't count`.
  - `an unknown effort or a model of another shape: it reads further back`.
  - `no rollout or no turn: null`.
  - `passes over a half-written last line`.
  - `answers nothing when the file was replaced or shrank under the walk`.
  - `stops at its time and answers null`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/engines/codex/restartProfile.spec.ts src/engines/codex/fixtureRedaction.spec.ts src/engines/kit/transcriptOpen.guard.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Write `codexRestartArgs`.**
- [ ] **Step 4: Run** the Step 2 command. Expected: PASS.
- [ ] **Step 5: Commit:** `codex: read what a thread runs now, as launch words for its restart (#6038)`.

### Task 7: The restart read on the worker link

Effort: **xhigh** (a new kind on a trusted link; the core's check of argv words). Depends on: Tasks 5 and 6.
Core: **`engines/worker/restartProtocol.ts`** (new). It joins the core's files in Task 8, where main.ts first imports
it: `architecture.spec.ts` refuses a listed file the core doesn't load.

**Files:**
- Modify: `cli/src/engines/worker/restartProtocol.ts`, and create `restartProtocol.spec.ts`.
- Create: `cli/src/engines/worker/restartRequests.ts` and `restartRequests.spec.ts` (not core).
- Modify: `cli/src/engines/worker/process.ts` (not core): `...engineRestartRequests(engine)` for both engines.

**Interfaces:**
- Produces, in `restartProtocol.ts`:
  - `RESTART_VERSION = 1`, `RESTART_CAPABILITIES = 'engine_restart_capabilities'`, `RESTART_READ = 'engine_restart_read'`,
    `RESTART_WAIT_MS = 2_000`, `RESTART_IN_FLIGHT = 4`, `RESTART_QUEUED = 60` and `RESTART_REPLY_BYTES = 1024`.
  - `restartAsk(engine: string, v: unknown): v is RestartAsk`, the worker's check:
    - exactly the three fields;
    - `sessionId` as `repairSource` checks it;
    - `transcriptPath` absolute, at most 4096 bytes, no NUL, and named for the session (`<sessionId>.jsonl` for
      `claude`, ending `-<sessionId>.jsonl` for `codex`);
    - `cliVersion` null or `^\d{1,4}\.\d{1,4}\.\d{1,6}$`.
  - `restartAnswer(engine: string, v: unknown): v is RestartAnswer | null`, the core's check:
    - null, or exactly `args` and `rule`;
    - `args` are pairs from the engine's flag table (Global Constraints), each flag at most once, at least one pair;
    - a Codex answer always holds `-m`;
    - `rule` is one of the four words.
  - `keptArgs(engine: string, extraArgs: readonly string[], answer: RestartAnswer | null): string[]`:
    - null → the words as they are;
    - otherwise it removes every whole pair of the engine's flags (Claude Code `--model x` and `--effort x`; Codex
      `-m x` and `-c model_reasoning_effort=…`) and appends `answer.args`;
    - a word like `--model=x` is left alone (only a Store harness could carry one; a stated limit).
- Produces, in `restartRequests.ts`: `engineRestartRequests(engine: ReaderEngine, deps?)`, through `snapshotRequests`:
  - `inFlight: RESTART_IN_FLIGHT`, `waitMs: 10_000` (the worker's own recycle bound, for a read stuck in the file
    system) and `capability: 'restart'`;
  - the method answers `claudeRestartArgs` or `codexRestartArgs` with `until = performance.now() + RESTART_WAIT_MS`;
  - its `valid` is `restartAnswer`, and its `accepts` is `restartAsk`.

- [ ] **Step 1: Write the failing tests:**
  - `restartProtocol.spec.ts`:
    - `accepts an ask with the session's own file, and refuses another file, a relative path, a long id or an extra field`.
    - `accepts Claude Code's --effort and --model and Codex's -m and model_reasoning_effort answers`.
    - `refuses any other flag, a flag twice, a value of another shape, auto, or a Codex answer with no -m` (Review Focus 1).
    - `keptArgs replaces the engine's model and effort pairs and leaves every other word` (the provider's `-c`,
      `--permission-mode`, `--model=x`).
    - `keptArgs with no answer gives the words as they are`.
  - `restartRequests.spec.ts`:
    - `answers the read from the engine's reader, and its capability`;
    - `refuses an ask from anyone but the core`;
    - `answers a reader's null as null`;
    - `refuses a reader's answer the core would refuse`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/engines/worker/restartProtocol.spec.ts src/engines/worker/restartRequests.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Write both files, and register the requests.**
- [ ] **Step 4: Run** the Step 2 command with
  `--coverage --coverage.include=src/engines/worker/restartProtocol.ts --coverage.thresholds.lines=100
  --coverage.thresholds.statements=100 --coverage.thresholds.branches=100 --coverage.thresholds.functions=100`
  (as `test:resume` spells it). Expected: PASS,
  with `restartProtocol.ts` at 100 %, as `test:core` will hold it from Task 8.
- [ ] **Step 5: Commit:** `engine worker: answer a restart's launch words (#6038)`.

### Task 8: The core asks, and a stopped agent's resume passes the answer

Effort: **xhigh**. Depends on: Task 7. Core: **`core/agents/launch.ts`**, **`core/main.ts`**, and
**`engines/worker/restartProtocol.ts`** joins.

**Files:**
- Modify: `cli/src/core/agents/launch.ts`, `cli/src/core/agents/launch.spec.ts` and `cli/src/core/main.ts`.
- Modify: `cli/src/architecture.coreFiles.txt`, adding `engines/worker/restartProtocol.ts` in order. The PR says why
  every session needs it: every restart of a Claude Code or Codex agent asks through it.
- Regenerate `cli/src/architecture.coreSpecs.txt` with `npx tsx scripts/gen-core-specs.ts`, so `test:core` runs
  `restartProtocol.spec.ts`.

**Interfaces:**
- Consumes: `RESTART_*`, `restartAnswer` and `keptArgs` (Task 7), and `createSnapshotTransport` (unchanged).
- Produces:
  - `LaunchHelperDeps` gains:
    - `readRunning(engine: string, ask: RestartAsk): Promise<unknown>`;
    - `runningHosted(engine: string): boolean`.
  - `createLaunchHelpers(...).askRunning(session: RegisteredSession, launch?: Pick<LaunchOverrides, 'gridLaunchRecord'>): Promise<RestartAnswer | null>`:
    - null without asking for the cases in "Who isn't asked";
    - asks `{ sessionId, transcriptPath, cliVersion: session.cliVersion ?? null }`;
    - never throws;
    - logs `[restart] <sid> keeps <rule> · <effort or -> · <ms> ms`, or `[restart] <sid> keeps nothing · <ms> ms`,
      or `[restart] <sid> keeps nothing · <ENGINE_* code> · <ms> ms`.
  - `createLaunchHelpers(...).relaunchStopped(session, source, current)`: `relaunchOverrides`, then, while
    `current()`, `askRunning(session, built.overrides)`, with `extraArgs = keptArgs(...)`. It is for an agent whose
    engine is not running: the stopped agent's resume. Its read comes before the Codex repair there (resumeAgentService.ts
    builds the overrides first), one after the other, never beside each other on one file.
  - main.ts:
    - `const restartReads = createSnapshotTransport({ call }, { version: RESTART_VERSION, capabilities: RESTART_CAPABILITIES, capability: 'restart', inFlight: RESTART_IN_FLIGHT, queued: RESTART_QUEUED, waitMs: RESTART_WAIT_MS, replyBytes: RESTART_REPLY_BYTES })`;
    - `restartReads.connected(service)` and `.disconnected(service)` beside `resumeRepairs`';
    - `readRunning: (engine, ask) => restartReads.read(engine, RESTART_READ, { ...ask }, answer => restartAnswer(engine, answer))`;
    - `runningHosted: isolatedLive`;
    - `createAgentLifecycle({ …, relaunchOverrides: launchHelpers.relaunchStopped })`.

- [ ] **Step 1: Write the failing tests** in `launch.spec.ts`:
  - `asks nothing for another engine, one its worker doesn't host, a grid row or launch, or a row with no conversation`;
  - `asks the row's session, file and version, and passes a checked answer`;
  - `a worker that never answers: nothing, after RESTART_WAIT_MS, one line`. It uses the real `createSnapshotTransport`,
    a `call` that never settles, and fake timers (Review Focus 4).
  - `an older worker that doesn't know the read: nothing`. The capability probe answers an unknown method.
  - `a refused answer is nothing, and the line names it`;
  - `relaunchStopped puts the answer's words in place of the launch model's, and the owner's words stay apart`;
  - `relaunchStopped with no answer gives the overrides as built`;
  - `relaunchStopped asks nothing once the resume stops being current`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/core/agents/launch.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Write `askRunning` and `relaunchStopped`, and wire main.ts.**
- [ ] **Step 4: Run** the Step 2 command, `npx vitest run src/architecture.spec.ts`, `npm run test:core`,
  `npm run test:resume` (the resume path's behaviour changes through its dep) and the e2e:
  `npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts -t "resume of a stopped agent"`. Expected: PASS, with `launch.ts`
  at 100 %, and both `resume of a stopped agent` tests green.
- [ ] **Step 5: Commit:** `core: ask the engine what a stopped agent's conversation runs, for its resume (#6038)`.

### Task 9: Every restart in a pane passes it

Effort: **xhigh** (the held window of a switch; every swap path). Depends on: Tasks 3, 4 and 8.
Core: **`core/agents/swap.ts`**, **`core/main.ts`**.

**Files:** Modify `cli/src/core/agents/swap.ts`, `swap.spec.ts`, `restartHome.spec.ts` (tests only) and `core/main.ts`.

**Interfaces:**
- Consumes: `askRunning` (Task 8) and `keptArgs` (Task 7).
- Produces:
  - `PaneSwapDeps` gains `askRunning`. main.ts's `createPaneSwap` passes `launchHelpers.askRunning`.
  - In `paneSwapDeps`, `prepareResume` becomes: `await prepareSessionResume(reopened, …)`, then
    `kept = await askRunning(reopened, launch)`.
  - `relaunchOptions` gives `extraArgs: keptArgs(session.engine, launch.extraArgs ?? [], kept)`.
  - `reopened` is the conversation the swap reopens: the copy in the new home for a home restart's `into` try, and the
    original for its `back` try.
- What this covers:
  - restart.ts, restartHome.ts and retarget.ts are unchanged.
  - A plain restart, both home-restart tries (tap, automatic, asked by an agent, Move all, Go back) and a retarget all
    reach the read through `swap.prepareResume`. A retarget always has a grid on one side, so it asks nothing.
  - A host move's fallback replaces `prepareResume`, so it asks nothing (question 1).

- [ ] **Step 1: Write the failing tests:**
  - `swap.spec.ts`:
    - `a restart asks after the old engine stopped and its conversation is prepared, and passes the answer`;
    - `no answer: the relaunch has the words it was built with`;
    - `the answer takes the place of the launch model's words and Codex's remembered -m; the owner's words stay last`;
    - `a swap onto or off a grid asks nothing`;
    - `a restart with no conversation to resume asks nothing`;
    - `the read is of the conversation the swap reopens: a home restart's copy`.
  - `restartHome.spec.ts`: `a home restart whose prepareResume takes REPAIR_MS and RESTART_WAIT_MS still starts`
    (Review Focus 5; fake timers, a fake `paneSwapDeps` as the spec's others use).
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/core/agents/swap.spec.ts src/core/agents/restartHome.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Wire it.**
- [ ] **Step 4: Run the units, then the red e2e of Tasks 3 and 4** (all but the reboot tests, which are Task 10's):
  `npm run test:core && npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts e2e/accountSwitch.e2e.ts e2e/accountMoveAll.e2e.ts e2e/restartHome.e2e.ts e2e/restartHomeCrash.e2e.ts e2e/modelSwitch.e2e.ts`.
  Expected: everything PASSES but the two `a reboot` tests, and `swap.ts` is at 100 %.
- [ ] **Step 5: Commit:** `core: every restart passes the model and effort the agent runs now (#6038)`.

### Task 10: The restore after a reboot passes it

Effort: **xhigh**. Depends on: Task 9. Core: **`core/agents/restoreLaunch.ts`**, **`core/main.ts`**.

**Files:** Modify `cli/src/core/agents/restoreLaunch.ts`, `restoreLaunch.spec.ts` and `core/main.ts`.

**Interfaces:**
- Produces:
  - `RestoreLaunchDeps` gains `askRunning`. main.ts's `createRestoreLaunch` passes `launchHelpers.askRunning`.
  - In the `prepare !== false` branch, after `prepareSessionResume` and its `current()` check:
    - `kept = await deps.askRunning(entry, built.overrides)`, then a `current()` check;
    - `deps.launch` gets the overrides with `extraArgs: keptArgs(entry.engine, built.overrides.extraArgs, kept)`.
  - The `prepare: false` branch (a host move, built while the engine runs) asks nothing.
- The bound (decision 2), from code that is already there:
  - each Claude Code and Codex row comes back in a held flight of its own, at most 4 at once
    (core/agents/heldLaunches.ts);
  - so each read runs in its own flight, within its 2 s, and a slow one holds only its own.

- [ ] **Step 1: Write the failing tests** in `restoreLaunch.spec.ts`:
  - `a restore asks after the conversation is prepared, and launches with the answer`;
  - `no answer: the launch as built`;
  - `a host move's launch (prepare: false) asks nothing`;
  - `a restore cancelled while it asks launches nothing`.
- [ ] **Step 2: Run:** `cd cli && npx vitest run src/core/agents/restoreLaunch.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Wire it.**
- [ ] **Step 4: Run** `npm run test:core`, `npm run test:portability` and
  `npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts e2e/adopt.e2e.ts e2e/folders.e2e.ts`. Expected: everything
  PASSES, the two `a reboot` tests included, with `restoreLaunch.ts` at 100 %. The daemon log of the reboot tests shows
  one `[restart] … keeps` line per agent: note their ms in the task report.
- [ ] **Step 5: Commit:** `core: the restore after a reboot passes the model and effort each agent ran (#6038)`.

### Task 11: The real CLIs, run with the fixed daemon's argv

Effort: **high**. Depends on: Task 10. Core: none.

**Files:** Kit only: `/Users/macken/harnesses/6038-box/claude/rerun-6038.sh` and `/Users/macken/harnesses/6038-box/rerun-6038.sh`.

- [ ] **Step 1: Take the argv** that the fixed daemon gave each restart in Tasks 3 and 4:
  `E2E_LAUNCHES_OUT=/private/tmp/6038-launches.jsonl npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts`.
- [ ] **Step 2: Run real Claude Code 2.1.357 with that argv** in the kit's two homes:
  - there, back, a plain restart at `max`, `ultracode`, `auto` with replies since, and a `/model` with no turn after;
  - record each request's `params.model` and `params.output_config.effort` from the stub's log, and `jdiff.py` of both
    homes' `settings.json`.
- [ ] **Step 3: Run real Codex 0.172.0 and 0.180.0 the same way.** Record each request's model and effort, and
  `snapdiff.mjs` of both homes' `config.toml`.
- [ ] **Step 4: Post the table on #6038.** It goes in the PR body too: the effort each request carries, and both
  homes' settings unchanged.

---

## Verification

- **End to end, on the fake engines** (this Mac, the e2e harness's isolated daemon under harnessd, so the engine
  workers run as in production, a fake backend and no account):
  - `cd cli && npm run test:e2e -- e2e/restartKeepsEffort.e2e.ts e2e/accountSwitch.e2e.ts e2e/accountMoveAll.e2e.ts e2e/restartHome.e2e.ts e2e/restartHomeCrash.e2e.ts e2e/modelSwitch.e2e.ts e2e/adopt.e2e.ts`.
    PR CI's `linux-e2e` runs the PR's own e2e files on Linux.
  - What a person sees: an agent at `/effort xhigh` moved to another account still says `xhigh`, for itself and its
    subagents, there and back, and after a reboot.
- **The real CLIs** (Mac Studio, Podman, `--network none`, made-up homes and the stubs; no account and no backend): the
  probes in Tasks 1 and 2 before, and Task 11 after. The table goes on #6038 and in the PR body.
- **Local gates PR CI doesn't run:** `python3 scripts/local-checks.py --list` over the touched paths names
  `npm run test:core` (macOS), `npm run test:resume` and `npm run test:portability`.
  - On the Mac Studio, run them through `bash /private/tmp/leader-core-run.sh <name> -- npm run test:core` with
    `HARNESS_TEST_WORKERS=4`.
  - Record each in the PR.
- **The full CLI e2e suite**, once on the branch: **Actions → CLI end to end → Run workflow**, since restarts touch
  every account, resume and restore flow.
- **Platforms:** macOS, Linux and Windows. The reads go through `openTranscript`, and the argv is plain words. PR CI
  covers Linux and Windows. The Dell (`172.168.20.15`) runs `e2e/restartKeepsEffort.e2e.ts` once on Windows, by ssh.
- **Core review:** Builder07 reviews the core lines (Tasks 7-10, the five files in "Core lines") and names the line
  hash.
- **The PR body:**
  - the core lines by file, with one reason each (the "Core lines" table);
  - that a refused ultracode passes `xhigh`;
  - the stated limits: `auto` with no reply since, a `/model` pick before a Codex thread's first turn, grid and
    saved-API agents, a host move, and words like `--model=x`;
  - the walk's numbers.

## Self-review against the spec

- What must hold:
  - 1 (every restart): Tasks 3 and 4 cover every switch kind, the plain restart, the resume and the reboot. Tasks 8-10
    wire them.
  - 2 (the newest choice wins, now and at the next restart): Task 5 rules 1-2, Task 6, and the `newest` tests.
  - 3 (no account's settings change): the byte-for-byte tests in Tasks 3 and 4, and Task 11.
  - 4 (no row line): nothing in the row, the accounts service or the clients changes.
  - 5 (ultracode): Task 5, the Task 3 test, and Task 1 Step 1 (b).
- Every row of the rule table has a test in Task 5 or 6. The cut rows (`modelSettings`, the `auto` variable) have none,
  and their "nothing" cases do.
- Notes 1-6:
  - 1 (two sessions on one home): Task 1's second-session test and Task 5's `two sessions` test.
  - 2 (`/model` keeps the session's effort): `an /effort record holds across a /model that names no effort`.
  - 3 (`auto` with no reply since): `auto with no reply since: nothing is passed`.
  - 4 (`/model` with no turn after): the `/model` rows of Tasks 3 and 5.
  - 5 (`/clear`): the `clear` fixture.
  - 6 (`--effort` values): values come only from the session's own records, through the version gate and the core's
    table.
- Every Proof item maps to a named test in Task 3 or 4. The red tests of 8a2c407135 are redone in Task 3 on the real
  shapes.
- "Where it lives": the reader is in the worker (Tasks 5-7), with finished launch words (leader). The core asks,
  checks and passes (Tasks 8-10), and keeps no state.
  - The spec's file list (`restartHome.ts`, `lib/launchOverrides.ts`) is replaced by the "Core lines" table, which the
    PR body carries.
  - The spec's walk line becomes the measured numbers above.
- "Not in it": Harness's own picker typing `/effort` is untouched. Task 2 may find the same on Codex (a digit accepts
  "default", which writes `config.toml`). It is noted for the leader, not changed.

## Remaining questions

1. **A host move to the pty host passes nothing new.** `core/agents/hostMove.ts` builds its argv while the engine
   still runs, and its fallback replaces `prepareResume`. Bringing it in would add `lib/hostMove/moveAgent.ts` and
   `hostMove.ts` to the core lines. Proposed: leave it, since it isn't among the leader's restarts, and the PR names it.
2. **Decided here; overturn if wrong:**
   - The newest 256 MiB decide a larger file, rather than "a file over the bound passes nothing".
   - Grid and saved-API agents ask nothing.
   - A log line is the only measure.
