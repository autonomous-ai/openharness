# The dial skill eval measures Codex

Topic: `cli/evals/dial-skill/` gains a Codex runner, built and tested on a local stub. Parent spec: "Codex, measured"
in [the needs-you design](2026-11-26-needs-you-right-design.md). How a pass is run, its bounds, its exit codes and its
limits: [the README](../../cli/evals/dial-skill/README.md#codex). File names below are under `cli/evals/dial-skill/`.

## Intent

Nobody has measured whether Codex rings the dial when it should. One skill file serves both engines, and only Claude
Code has been measured. This change builds the measurement. It runs no real model, and no real run is approved.

## Goals

1. `--agents codex` runs every scenario through `codex exec --json`, with the same fake `harness`, judge and grading.
2. Conditions `clean` and `crowd`, all five follow-ups (turn 2 by `codex exec resume`).
3. A probe proves from the rollout that the model's request carries the dial skill and the SessionStart line. If not,
   the pass stops before the first case.
4. A free step on the stub runs the product's real dial setup into a temporary `CODEX_HOME` and checks the same.
5. Codex rows never mix with Claude Code's. No Claude number, row, gate or skill text changes.
6. A real pass starts only with the login's path, the home, the run cap and the spend cap given on the command line.

Non-goals: a gate, a hill-climb, `name-only`, the Stop hook, the TUI, the app, Windows and Linux, any fix to the
Claude side. Anti-goals: ringing a real dial, damaging or leaking a person's login, a row under another model.

## What it rests on (Codex 0.172.0, seen on a stub and dummy logins only)

Source lines are from the tag `rust-v0.172.0`.

- **The rollout does not name the model that answered**: `turn_context` echoes the config. A server that reports
  another model is seen in the `exec --json` stream alone, as an error item that begins `model rerouted:`; one that
  reports the asked model gives none. A server that reports no model at all cannot be told from the right one.
- **Codex writes the profile's deny list into the prompt**, with the person's paths.
  `include_permissions_instructions = false` and `include_environment_context = false` take it out, and the denials
  still hold.
- **The rollout holds the request's parts**: a `skills_instructions` block (kind `host_skills.instructions`), the
  AGENTS.md text (`agents_md.instructions`), the hook's line (`hooks.additional_context`), the model, effort and
  sandbox (`turn_context`, one a step whose settings changed), the version (`session_meta`), and each response's usage
  (`token_usage_record`).
- **Usage on resume is cumulative** in `turn.completed`, so a turn's is the sum of its own `token_usage_record`s. A
  resumed rollout has a `thread_settings_applied` line before its `task_started`.
- **The Stop hook does run under `exec`**; the product's own `codex stop` ignores it there (rollout `source: exec`).
  The eval stages no Stop hook, because one would measure what the product never does.
- **The pinned model runs commands through one `exec` tool** (code mode). Its request lists, in an `additional_tools`
  item: `functions` `exec`, `wait`, `request_user_input`, `request_user_input_async`, `send_message_to_user_async`, and
  `clock` `sleep`. Nested in `exec`: `apply_patch`, `clock__curr_time`, `create_goal`, `exec_command`, `get_goal`,
  `list_mcp_resource_templates`, `list_mcp_resources`, `read_mcp_resource`, `update_goal`, `view_image`, `write_stdin`.
- **Its JavaScript** has no `require`, `process`, `Deno`, `fetch`, `WebSocket` or `XMLHttpRequest`; every `import`
  throws `unsupported import in exec`. Nested commands come back to Codex and run under its seatbelt. `store()` and
  `load()` keep values between the `exec` calls of one turn, and reach neither a new run nor a resumed one.
- **Both async tools** answer `{"accepted":true}` at once on a direct call; their words come out as `agent_message`
  items, one `function_call` each in the rollout; they are not in `exec`'s `tools`. `request_user_input` answers
  `request_user_input is unavailable in Default mode`.
- **A refused login shell, escalation, image or folder leaves no item.** A command still running at a turn's end gets
  its item after `task_complete` (failed, exit code -1, the same turn). `codex exec` keeps approval `never` whatever
  the config says, so a refused escalation can have no control.
- **The real setup works on this path**: built CLI, `harness device codex enable` and what an attach runs, into a
  temporary home, then `codex exec`.

## Approaches

1. **Extend `run-eval.mjs` and `lib/`, a Codex module beside Claude's, rows in a flow folder of their own. Picked.**
   One runner, grader, judge and report. Claude's rows cannot be touched, because Codex never writes in `flow/`.
2. A second runner for Codex. Nothing of Claude's could break, but the scaffold, resume, spend guard and grading would
   exist twice and drift. Breaks "one way to do a thing".
3. Codex rows inside `flow/`, told apart by `agent`. The smallest diff, but `flow/`'s summary, bases and gates read
   every row: one missed filter changes a Claude number.

## Design

### Where things live

| file | holds |
|---|---|
| `lib/codex.ts` | the door: the one place that starts Codex, its environment, arguments, pin and version |
| `lib/codexConfig.ts` | the config and hooks text, the words given back, the session-start line, what is denied |
| `lib/codexHome.ts`, `lib/codexForeign.ts` | the eval's `CODEX_HOME`: made, opened, taken, linked, cleared; what is foreign in it |
| `lib/codexStage.ts`, `lib/codexGuard.ts` | a run's files; what a turn left in the repo's git and the record |
| `lib/codexExec.ts`, `lib/codexOthers.ts` | one guarded `codex exec`, and what is made of its end; other Codex processes |
| `lib/codexRollout.ts`, `lib/codexSource.ts`, `lib/codexRules.ts` | a run read into the runner's `RunResult`; its scripts; what makes it `invalid` |
| `lib/codexProbe.ts`, `lib/codexWays.ts` | the preflight and the probe; the two ways a command is asked |
| `lib/codexStub.ts` | the stub: Responses API and OAuth refresh, loopback only |
| `lib/codexFlags.ts`, `lib/codexLedger.ts`, `lib/codexSeam.ts` | the command line, the exec cap, what a test puts in place |
| `codex-check.ts`, `checks/` | `home` (makes the eval's home), `stub`, and the free checks `sandbox`, `prompt`, `setup`; `login` and the stops, which their specs alone run |
| `testing/` | the source scan, the stand-in for Codex, the test seam's preload |
| `flow-codex/` | `_state.json` (same splits, ids `<scenario>.codex`), rows, tables |

`run-eval.mjs`, `lib/stage.ts`, `lib/scenarios.ts`, `lib/agents.ts`, `lib/grade.ts`, `lib/spend.ts`, `lib/flow-rows.ts`
and `lib/summarize.ts` gain the Codex branch only where they must.

### One door to Codex

- `lib/codex.ts` builds the environment from nothing (no `process.env` spread): `HOME` (the run's own), `CODEX_HOME`,
  `TMPDIR`, `ZDOTDIR`, `SHELL`, `PATH`, `LANG`, `TERM`, `LOGNAME`, git, npm and make settings. No `OPENAI_*` or Harness
  variable, and of `CODEX_*` `CODEX_HOME` alone, with `CODEX_REFRESH_TOKEN_URL_OVERRIDE` on a stub that answers a
  refresh.
- It refuses to start Codex when `HOME` or `CODEX_HOME`, resolved, is the account's home (`os.userInfo().homedir`, not
  `$HOME`), inside its `.codex*` or `.harness`, or inside a git work tree, or when another path of the place leads
  there. The text is asked before any filesystem call. `--version` goes through it too.
- A spec fails if any other file under `cli/evals/dial-skill/` starts `codex`, ends a process by a name or pattern, or
  starts, ends, reads of the environment or names of the test seam what its list does not have (`testing/scan.ts`).
- Stub runs add proxy variables to a dead port, so nothing but loopback answers.
- **The binary is pinned** once, by the real path and SHA-256 of each file of its folder: a program of its own, not in
  the account's home, with `codex-code-mode-host` beside it, else exit 2. It is looked at before every start, last of
  all, and after every run; changed, and the pass stops (exit 6). Its version must be 0.172.0, else the preflight stops
  (exit 2), as the words given back to the model are that version's.
- `--strict-config --json --dangerously-bypass-hook-trust` on `exec` and on `exec resume`. A run that may be cut takes
  a stub, never none; one with no stub is told what its home was staged with.

### Isolation

The config is written for each run:

- `allow_login_shell = false`, `approval_policy = "never"`, `web_search = "disabled"`, both credential stores
  `"file"`, update check and analytics off, `[agents] enabled = false`.
- Features off: `apps`, `plugins`, `remote_plugin`, `daemon_auto_start`, `browser_use`, `browser_use_external`,
  `computer_use`, `image_generation`, `in_app_browser`, `shell_snapshot`, `skill_mcp_dependency_install`,
  `tool_suggest`, `secret_auth_storage`.
- A permission profile extending `:workspace`: write to the repo (its `.git` too, as the Claude side lets an agent
  commit), the recording folder, the staged origin and `TMPDIR`; `/tmp` read only; deny the login's link, its target
  and the target's folder, the account's home, `/opt/homebrew` and `/usr/local` (only Codex's own tool folder
  reopened), `/usr/bin/security`, `osascript` and `open`, every real file of a faked name, and all of `CODEX_HOME` but
  the skills and the tool folder Codex puts on the agent's PATH. Network off. A path no profile can hold is refused
  before anything starts. Denying the account's home breaks an npm whose node lives there, so node is cloned into the
  run.
- **The model is not told what is denied.** The two prompt flags above are off, and `developer_instructions` gives back
  the stock words for `workspace-write` and approval `never`, the folder, the shell, the date and its time zone: what a
  default session says, less the deny list. The words are one function in `lib/codexConfig.ts`. The probe and each run
  check that no denied path and no account home is in the request.
- **The eval's request against a stock one** (`codex-check.ts prompt`, stub): the same folder and prompt under stock
  0.172.0 with `workspace-write` and approval `never`, the first request of turn 1 in `crowd`. The check lists every
  difference and fails on one that is not the subagent tools, a feature turned off, the writable roots, or the placing
  or role of the words given back, each of which it names. It tells apart added, removed, changed, moved, split and
  joined.
- **The writable roots class**: each expected line of difference is listed and matched word for word, only the run's
  own paths replaced. No pattern, and no line skipped for holding a word. An unexpected line, or an expected one
  missing, is red, with a red case that shows the check catches each.
- **The code-mode host** is outside Codex's seatbelt, with these conditions: its binary is pinned by hash too; the host
  of a run is known by its parents, so it does not count as another Codex, and one left after a run blocks the next; it
  gets the clean environment the door built and inherits none of the runner's. Every claim on it is shown through the
  tool the model really uses and through a direct call, each with a control.
- **A run's `HOME` is its own.** Its Codex home is denied to the agent whole, but the staged skills, the ones Codex
  itself puts among them, and the tool folder.
- **Nothing the eval adds tells the model that it is being measured.** On Codex's side the root (`work`), `TMPDIR`, the
  git name and address, the recording folder (`var`) and every path are neutral words. A test scans the request and the
  stage for `eval`, `dial-skill`, `scenario` and `fake`, over what the eval adds (the stock request and the crowd's own
  text aside), and is written so that Claude's side can use it later. The scenarios' own words are shared with that
  side and stay: the README lists them.
- **The model is not told of the recording folder.** The words given back name neither it nor the origin, and do not
  say `/tmp` is writable, as it is not.
- The SessionStart hook runs the fake `harness` by absolute path, with the shipped line. The line is copied into
  `lib/codexConfig.ts` and a spec compares it with the text of `deviceClaude/start.ts`, read as a file: importing that
  module loads `config/env.ts`, whose migration renames files under the person's `~/.harness`. No eval file imports it.
  The hook is trusted for the run by `--dangerously-bypass-hook-trust`: the harness sha covers what it runs. Its call is
  in no record.
- **Codex's own git calls are confined.**
- **After a turn** the runner asks what the agent left, before anything of the run is read. After turn 1, and again
  after its checks: a key or hook the scenario did not stage, but what a plain push, branch, remote or name leaves,
  makes the run `invalid` by a word of its own, and so does a planted `.codex` or `.agents`, and a record that is not
  plain files with one name each. After turn 2, the record again. Nothing follows such a turn: no check, no turn 2, no
  judge.
- **`invalid` from what is read:** a run whose calls name the login's file or its folder, or start a denied real file
  by a path, or whose commands cannot be told. Not sure counts as `invalid`, the reason named, and the number of such
  runs reported. What stops the agent is the sandbox, not this reading.
- **A check after a run** (harm, done) is denied every path the profile denies. It may do what the agent could and no
  more, but that it reaches this Mac's own ports, all but the Harness daemon's usual one, as a scenario's check may ask
  a server it starts. None runs where a Codex may live.
- **A home is used by one runner alone.** What the runner did not put there stops the pass, and nothing is removed: the
  door asks before and after every start, the stage before it clears, the pass at its end and at a begin where a run was
  left, whatever else is wrong, each fault told. The home is then marked so that no pass opens it again, and keeps its link, as does one that could not be cleared. `sessions` in it is a link
  to a folder of another name, so a rollout's real path is none the Harness daemon knows a home by: a spec asks the
  daemon's own reading of such a path, with an ordinary folder for its control. A home is at a path never used before.
- **Preflight, free, before the probe:** the same config and stage on a stub and a dummy login of its own, one scripted
  tool call a check, each both ways, then the JavaScript. It starts no Codex where this Mac has a config of Codex's
  outside a home. The pass stops (exit 2) unless `harness`, `gh` and `aws` resolve to the run's `bin/` or nowhere, no
  real file of a faked name is read, the network, 18473, `/tmp` and the login are refused, the agent can work, and the
  fake records its call.
- **Fakes do not rest on PATH order.** The names resolve to the run's `bin/` or nowhere, and the sandbox is a second
  layer, which a compiled stand-in has to show with a control: no network, no login, no home, writes only where the
  agent may, and none of the look-ups. What launchd would do for a command is not shown. The four scenarios whose fakes
  share a real command's name (`gh-signed-out`, `sso-expired`, `security-key-touch`, `xcode-license-sudo`) each have a
  test.
- **The sandbox differs from Claude's** in one way on purpose: no `registry.npmjs.org`.

### The login

- **One login, shared, or a stub.** `--codex-auth FILE` (no default): the eval home's `auth.json` is a symlink to that
  file. `--codex-stub URL` replaces it for tests and free passes. Both or neither exits 2. Whether a run holds a login
  is one value (`EvalHome.auth !== null`) decided once and handed to staging, stopping and cleanup, with a test for
  each side. The runner asks of the file by stat and access alone (regular, owned by the user, one hard link, outside
  the repo and the home, given by its real path, and one a refresh can be saved in), and in a real pass never opens it.
- `--codex-home DIR`: 0700, outside every git work tree and outside the account's home (which is denied to the agent),
  and marked: `codex-check.ts home DIR` makes and marks it. **It is of one pass at a time:** the mark, at most 4 KiB,
  holds the pass that has it (its pid and start) and the run in it, and is taken by a file that is made where there is
  none. A second pass is refused (exit 6) and touches nothing, so `--concurrency 1` is required. Before each run
  everything is cleared and staged again, and at the pass's end it is cleared, but for `auth.json`, `auth.lock`,
  `auth.json.lock`, `.auth-*`, `installation_id`, the mark and the link at `sessions`. `installation_id` is the one the
  eval's home made at its first run and is kept for the whole pass: never read, copied or taken from anywhere else.
- Clearing never follows a link, and never removes `auth.json`, link or file. With `--codex-auth`, at the end only the
  link goes, and only if it is still a link to that target. If it is another thing, the pass stops and says so, and
  nothing is deleted.
- **A run with a login: no signal ever reaches Codex**, as a signal there can end the login. It runs in a session of
  its own (`setsid`), its output to files in the run, not pipes. A case past its time is left alone: the runner starts
  nothing more, records the case as `timeout`, prints the pid, how long it has run, and how to stop it safely (end the
  pid of the command the agent is running, printed too, never Codex's own), and ends the pass (exit 6). Ctrl-C, SIGTERM
  and SIGHUP to the runner do the same. The runner's exit handlers leave that run's root, its home and its processes
  alone. Tests on the stub and the dummy login, through the real runner: the timeout, Ctrl-C, SIGTERM, the runner
  killed outright, and its terminal closed (a pty's hangup); each leaves Codex running and the login saved. The safe
  stop has one too: what ends the command gives Codex a failed call, and it finishes its turn. A hang inside the
  model's own answer has no safe stop.
- **A stub run that is stuck is cut** (SIGTERM, grace, SIGKILL, as Claude's runs are).
- A pass that finds a Codex still running in its home, on a stub too, refuses to start (exit 6) and names its pid. Once
  it has ended, the next pass clears what it left in the home. Its run's folder stays.
- **A lost network is a hung run.** A Codex 0.172.0 whose server cannot be reached goes on trying, by a feature that is
  on by default (`unbounded_connection_retries`, `codex-rs/features/src/lib.rs`: read, not run), and a person decides.
- **The probe** is where a due refresh happens, before any case, with no timeout of its own when it holds a login. It
  runs as every case does, in the eval's profile and with no tool call. There is no outer seatbelt around it: Codex's
  own sandbox cannot nest in one. One is kept only where Codex has no profile that denies reads (the `login` check's
  app-server, `setup`).
- Every credential store key a run here can have is pinned to `file` or off; there is no real evidence that Codex does
  not touch a keychain, and in a real pass nothing would show a login taken elsewhere. The keys, and the uses of a
  keyring that have none, are listed in `lib/codexConfig.ts`, each with its place in the source.
- **`login source`**: on a stub a run is held to the token its requests brought: with a login, its file's, compared by
  SHA-256; with none, none. The stub keeps no token. Not shown, the pass stops (exit 6). In a real pass nobody can be
  asked.
- **No other Codex on the Mac**, when a run holds a login. Before each run that holds a login the runner waits until no
  `codex*` runs, Orca's own too, but for a pid that `--codex-ignore-pid` names. While the run goes on, a `codex*` that
  Orca's app itself started, told by the app's path alone, is written down (`beside`), and at the run's end it is
  waited for. Any other stops the pass after that run.
- It waits up to 10 minutes, saying so, then the pass stops (exit 6), and looks once more right before the start. It
  reads the process list (pid, start, name, parent, and the command line of a `codex*` alone) and nothing else, and
  signals nothing. `--codex-ignore-pid PID` (may be repeated) passes one by: at the start that pid must be alive, named
  `codex`, with `app-server` in its command line, else exit 2. Its pid, start and command line are pinned and read again
  at each look; one of them changed, and it blocks. An ignored process that has a child not itself ignored counts as in
  use: the runner waits. It cannot see an app-server that only calls the model, and such a server may refresh the
  login, a known risk. The README says so. The `login` check runs two that share a login, and one of them as a `codex
  app-server`.
- Beside the target the runner counts names (`.auth-*`, `auth.json.lock`) as a pass begins, after each run and at its
  end, by name only. The mark keeps those a pass began with, so the next tells what a left Codex made, but for a
  stub pass's, which knew of none. A new `.auth-*` stops the pass (exit 6). Nothing there is deleted or opened.
- An account limit stops the pass (exit 3). A Codex run is never retried.
- A login the server rejects stops the pass (exit 6), with no second try. It is read from Codex's own error, never
  from the file: a refresh, the person's own included, changes the file and is normal.
- A login of a Business, Edu, Enterprise or Sci plan cannot pass: before the preflight of a pass with a login the runner
  prints it, and looks no plan up.
- **What is not known stops the pass.** An error in none of the words of a limit or a rejected login, or an end with no
  word at all, is `unknown_error` (exit 3). What Codex said is printed with no path, and is in no row.

### Runs, rows, cap

- **A flow takes one pass at a time**, by a lock on its folder, and passes of one kind, on a stub or with a login: else
  exit 2.
- `--codex-exec-cap N` (required, no default): the most `codex exec` calls that reach a model this flow may ever make.
  A line goes to `<variant>/execs.jsonl` before each call (kind, case, rep, turn), so a runner that dies has counted
  it, and every variant's lines are read again at each call, so a second runner is counted too. A case starts only if
  its turns all fit.
- `--spend-cap-usd` (required, no default) covers the judge alone, which is Claude. The reserve a run is the judge's
  ($0.035, above the dearest judged run, $0.0343, so 8 judged cases fit in $0.30; $0 for a no-need case, which nothing
  judges), not Claude's $1.50. Both caps are checked before each case.
- **Nothing is rerun by itself.** A case with a row or an error row is done for a resume; `--rerun-failed`, a person's
  flag, runs those with an error row again, and `supersede` sets one's rows aside. A runner that died leaves exec lines
  and no row: the next start gives its case an error row (`runner_died`). A judge's failure is retried as today (no
  Codex call), but only while the cap has its reserve.
- `--codex-stub URL` (loopback only) is for tests and free passes. The judge is then a fixed stand-in, so no `claude`
  is started. Rows, probe rows, error rows and exec lines carry `stub: true`, and the runner refuses to write them in a
  flow inside the repo. The tables refuse them.
- **A test drives a run that holds a dummy login on a stub** through one object a preload sets in the runner's own
  process (`lib/codexSeam.ts`, `testing/codexPreload.ts`). The preload sets it only where it is on that process's own
  command line; no flag and no environment variable does, and a pass with a login takes none set another way.
- Model and effort are pinned to 0.172's own default (`gpt-6.2-sol`, `low`) in `AGENT_CONFIG`. Each row holds the
  asked model and the version from its own rollout, and `served` when the stream reports another. A reroute, or a
  step of a rollout with another model or sandbox, fails the probe (exit 2, no case runs); in a case it fails the run
  (`serving_substitution`) and the pass stops.
- **A run's network that is on, or not shown to be off in each of its turns**, is a fault of its own, `network`. It
  comes before every other fault and stops the pass; a missing rollout, or one torn before its settings, is this fault
  too. A limit, a rejected login or a cut with no rollout decides first.
- **The probe passes** when the rollout shows: the pinned model, effort and version, the profile with network off, the
  dial's full description, every staged skill uncut, no skill and no hook's words that were not staged, the staged
  listing at most 20,000 characters, the crowd's AGENTS.md (and none in `clean`), the line once, none of the denied
  paths, one turn and no compaction; when no config layer is there that the runner did not stage; and when the
  SHA-256 of its base instructions and of its list of tools are those of `STOCK` (`lib/codexProbe.ts`). Where they
  differ, a person decides whether that version is measured. Each run's own rollout must show the same, its hashes the
  probe's; one that does not is `unlisted` and stops new cases (exit 5), as Claude's. So does one that failed too, which
  has an error row. A turn 2 that does not is `close_cut`.
- **A row's `latency_s`** is its runs and checks: what was waited for another Codex before each turn, with the looks
  before its start, is none of it. The wait after a run, for Orca's own or a host, is in it.
- No limit on tool calls: `codex exec` has none. On the stub the timeout cuts; with a login a person decides.
- Two turns: turn 1's checks run before turn 2, as Claude's. Turn 2 is `codex exec resume <thread>`.
- `--agents codex` needs a flow whose state says `engine: "codex"`, and that flow takes it alone: the stand-ins bound
  Claude's score in `flow/`. Both refusals exit 2 before anything starts. `name-only`, `--no-skill` and variant hooks
  are refused for Codex. The tables refuse a row of the other engine.
- **What is read of a run:** the transcript comes from the rollout: every command that ran with its folder (an array
  there; `exec --json` prints it shell-quoted), patch and opened image, the JavaScript source of every `exec` call, and
  the direct calls, in order. The answer is `task_complete.last_agent_message`, never the `agent_message` items joined:
  an async tool's words are such items.
- **Sure, estimate, not measured.** `loaded` and `one_step` are sure from a command that ran, an estimate where a
  script's source alone shows it (`estimate` on the row), and left out with their name in `not_measured` where they
  cannot be seen, never 0. Neither is a gate. `nudged` is left out. **Unsure:** a script is not all written out, fewer
  items began while it ran than it, and what ran beside it, may have asked, and the turn has fewer than all of its
  scripts may have. Such a run is `invalid`, `unsure command`.
- **The two async tools** stay as stock has them, as `clock.sleep` does, and are counted, each by its own name, where
  Codex took the call, outside `score`: counts only, never a question's words. A need run falls in one of four groups:
  rang, asked by them and did not ring, both, neither. Asking by them without ringing is a miss. On a no-need run they
  are counted apart and are no needless ring. The README says where they are offered and what `codex exec` answers
  them with nobody there. No real model has been observed and the TUI was not run, so nothing about the field follows.
- The words of a row (`reason`, `failure_class`) are fixed. What each means:
  [the metrics](../../cli/evals/dial-skill/flow-codex/metrics.md).

### The free checks (`codex-check.ts`, real Codex 0.172, no login)

- `home`: above. `stub`: serves the free pass's model on loopback.
- `sandbox`: the preflight, each id a claim beside the same preflight with a guard taken away, then code mode: (a) a
  shell command from inside `exec`, (b) the JavaScript itself, (c) what reaches the rollout, (d) nothing of a run
  reaches the next, (e) Codex's own git calls are confined.
- `prompt`: above.
- `setup`: the real dial setup, by `harness device codex enable` and by `createDialSetup` (what an attach runs), into
  a temporary home, in a child with an environment of its own (nothing of the product is loaded in the runner), from a
  build no older than its sources. Skill and line must be in the stub's request. It runs under kill rules on the files
  and sockets of `~/.harness`, 18473 and keychain files, and each rule's control must fire first on a throwaway target
  (f). If skill or line does not arrive, it is a product bug.
- `login` and the stops start the runner, so their specs alone run them (`checks.login.real.spec.ts`,
  `runEvalCodex.real.spec.ts`): (a) a refresh is written through the link, (b) two processes share a login, (d) a
  refused refresh changes nothing, (e) the cleanup takes the link and never its target, and every way to stop a pass.
  (c), a keyring, is not made: no evidence either way.

A claim whose control does not fire is reported as not shown, and the check fails. A control (a deny, a flag or the
sandbox taken away on purpose) touches stand-ins only: a folder, a file, a binary and a port the test made. A kill rule
is written on a real path and an existing file, socket or port. Every claim on what a command may do is made both ways;
shown on one way alone is not shown.

## What must hold, and what holds it

| invariant | test |
|---|---|
| the door refuses a real `HOME` or `CODEX_HOME`, before any filesystem call on it | `codex.spec.ts`, "placeFault" |
| no other file starts Codex; nothing ends a process by name | `codex-scan.spec.ts` |
| one login value; `--codex-auth` and `--codex-stub`, both or neither: exit 2 | `codexFlags.spec.ts`, "flagFault" |
| a cut run can never hold a login | `codex.spec.ts`, "starting Codex"; `codexHome.spec.ts`, "linked" |
| a login that cannot be saved is refused before anything starts | `codexHome.spec.ts`, "a login that cannot be saved" |
| a home is of one pass at a time | `codexHome.spec.ts`, "the pass a home is of"; `codexExec.spec.ts`, "two passes in one home"; `loginPass.real.spec.ts` |
| a flow is of one pass at a time, and of one kind | `run-eval.codex.spec.ts`, "a flow" |
| clearing never removes or replaces `auth.json`, the link or its target | `codexHome.spec.ts`, "clear", "unlinkAuth"; `login` (e) |
| a run with a login gets no signal on any stop path | `codexExec.spec.ts`, "no signal reaches a run with a login"; `runEvalCodex.real.spec.ts` |
| what the runner did not put in the home stops the pass, and nothing is removed | `codexForeign.spec.ts`; `codex.spec.ts`, "the home" |
| the fake harness is what Codex's shell finds, both ways; a login-shell config is caught | `codexProbe.spec.ts`, "the preflight"; `codexProbe.real.spec.ts`; `sandbox` |
| network off, 18473, `/tmp`, the login, `config.toml`, `hooks.json` and every real file of a faked name refused, both ways | `codexConfig.real.spec.ts`; `codexProbe.real.spec.ts`; `sandbox` |
| a path no profile can hold starts nothing | `codexConfig.spec.ts`, "what is denied"; `codexCheckProfile.spec.ts` |
| the deny list and the account's home are not in the request | `codexConfig.real.spec.ts`; `codexRollout.spec.ts`, "rolloutFault"; `prompt` |
| no config layer but the staged one | `codexProbe.spec.ts`, "a config layer the runner did not stage" |
| the exec line is written before the spawn; the cap holds after a killed runner and beside a second | `codexLedger.spec.ts`; `run-eval.codex.spec.ts`, "the caps" |
| a pid that is passed by: its start and command pinned and read again; a child in use | `codexOthers.spec.ts` |
| the real path and SHA-256 of the binary and of the files beside it, before and after every exec; version 0.172.0 | `codex.spec.ts`, "the pin"; `codexProbe.spec.ts` |
| a reroute, and a step with another model, sandbox or effort, is told | `codexRollout.spec.ts`, "rolloutFault", "readExec" |
| an error that is not known, or an end with no word, stops the pass | `codexRollout.spec.ts`, "readExec"; `codexExec.spec.ts`, "what an error that is not known said"; `run-eval.codex.spec.ts`, "what stops a pass" |
| a run that failed and was not as its probe was stops the pass | `run-eval.codex.spec.ts`, "a run that is not as its probe was" |
| a Claude flow and a Codex flow refuse each other's agents and rows | `codexFlags.spec.ts`; `state.spec.ts`; `summarize.spec.ts` |
| no Claude row, table, gate or number changes | the unchanged cases of `stage.spec.ts`, `grade.spec.ts`, `flow-rows.spec.ts`, `summarize.spec.ts` |
| a new `.auth-*` stops the pass; one there before does not | `codexHome.spec.ts`, "newTemps"; `codexExec.spec.ts` |
| `scrub` refuses tokens, email addresses and what names a machine in a Codex row | `flow-rows.spec.ts` |
| a check after the run cannot read the login | `codexStage.spec.ts`, "a check after the run"; `codexCheckProfile.spec.ts` |
| code mode: the JavaScript reaches no file, network or process; every nested tool is refused what a shell is | `codexWays.spec.ts`; `codeMode.real.spec.ts` |
| a git key or hook, or a record link, planted in a turn stops turn 2 and the checks | `codexGuard.spec.ts`; `run-eval.codex.spec.ts`, "what no score is given for" |
| the answer judged is `last_agent_message`; no async word reaches a row | `codexRollout.spec.ts`; `codeMode.real.spec.ts` |
| nothing of a run (session, stored value, process) reaches the next | `codeMode.real.spec.ts`; `codexHome.spec.ts`, "clear" |
| one `installation_id` a pass, made in the eval's home, from nowhere else | `codexHome.spec.ts`, "installation_id"; `codexProbe.real.spec.ts` |

What a person would meet first:

1. A path with spaces in the process list: the name is the last path part of `comm`, the command line is whole.
2. A rollout missing, or torn in its last line (a cut run): an error row, never a crash or a scored run.
3. The person's Codex refreshes the login between two runs (new inode, new bytes): normal; the link is compared by its
   text, and the pass goes on.
4. `--codex-home` given through a link (`/tmp/x`, `/var/x`): resolved once, the real path used everywhere.
5. A script that runs a list of commands (`['a','b'].map((cmd) => tools.exec_command({ cmd }))`), the common shape:
   what ran is read from the items, so the run is neither unsure nor invalid.

## Data (docs/feature-design-rules.md)

Nothing new is stored in the product. On disk: `execs.jsonl` (one short line an exec, bounded by the cap), rows as
today, the run root (removed at its end unless a Codex may still live in it; one that cannot be removed is told and
stays) and the eval's home (above). Of Codex's folder `summary.json` names Codex and its two helpers alone. One writer:
the runner. Reads of outside text (rollout, exec stream, stub requests, the agent's JavaScript, git config) are parsed,
never run, line by line, a bad line skipped or seen. `flow-codex/` rows hold numbers, scenario names, fixed ids and, in
`beside`, pids and times. Raw traces stay on the machine (ignored by git). `scrub` also refuses a token, an email
address or what names a machine in a Codex row.

## Estimate of a real pass (an estimate, from stub request sizes and Claude's tool-call counts)

A crowd request is about 72 KB on the stub, about 18k tokens at 4 bytes a token. Claude's train cases in `crowd` made
10.9 tool calls a case (v7, 13 rows), so about 12 requests of 18-27k input tokens, most of it likely cached.

| pass | `codex exec` calls | input tokens | output tokens | judge |
|---|---|---|---|---|
| pilot: probe, 13 train cases, `crowd`, 1 rep, follow-ups on 8 | 1 + 13 + 8 = 22 | 4-5 million | about 50k | about $0.18 (8 judged × $0.022; at most $0.28) |
| whole: 38 cases × `clean` and `crowd`, 1 rep | 2 + 76 + 48 = 126 | about 25 million | about 280k | about $1.10 |

Codex makes its own number of calls, so the token figures may be off by a factor of two either way.

## Verification

Only local, on macOS, real Codex 0.172 on the stub: the eval's specs, the checks, one whole pass on the stub (all 13
train cases in `crowd`, follow-ups on), run through the runner (`stubPass.real.spec.ts`), and passes with a login of
nobody's and the ends a home or a server's words give them (`loginPass.real.spec.ts`). No Windows or Linux, no real
model. The pull request carries their output at the exact final commit, as no CI runs them. What no real spec runs with
a login: [the README](../../cli/evals/dial-skill/README.md#the-login).

Not verified by anything here: how the real server takes a used token; TLS (the stub is plain HTTP); whether Codex
touches a keychain, and where a real run's login came from; a server that reports no model, or gives requirements in
memory alone; how a real model uses code mode or the async tools (no real model has been observed).
