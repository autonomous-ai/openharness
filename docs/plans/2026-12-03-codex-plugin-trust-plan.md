# Codex plugin hooks never fail because Harness updated. Implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing tests alone), then the code commit. Task 8 has no test and is one commit. Task 9 runs only once
> Verification 4d has an answer. Steps use checkbox (`- [ ]`) syntax.

**Goal:** a CLI update never makes a running Codex session's Harness hooks fail. The device plugin's files change only
when its sources change. A changed plugin reaches a Codex home only while no Codex runs on this computer. A home whose
trust records miss the carried copy is healed at the first pass, with no `codex` command.

**Architecture:** the bundle stamps each plugin's `plugin.json` with `0.0.0+<hash of its files>` (Task 1). The Codex
plugin setup (`cable/dialCodexPluginSetup.ts`) no longer acts on "a new CLI version". At each pass it looks at each home
whose stats changed. It calls `writePluginTrust` on an installed, enabled folder: `ok` means the folder is the carried copy,
and only the trust records were checked. `differs` means a swap is due (Task 3). A swap waits while
`codexMayRun` (`devices/codexRunning.ts`, Task 2) says a Codex process may run. The process table is read lazily, once a
pass (Task 4). A step skipped because a Harness `codex` command held Codex's turn makes another pass run as soon
as the turn is free (`runs.hold`). A swap whose trust write failed is looked at again at the next pass (Task 5).
`cable/dialSetup.ts` wires the table, the record's own pids, the wait and the log (Task 6). Fixtures pin every shipped
Codex hook set to the current CLI (Task 7).

**Tech Stack:** TypeScript (Node 24), Vitest with the spec's injected clock, fake `codex` runs and throwaway homes.

**Spec:** [2026-12-03-codex-plugin-trust-design.md](2026-12-03-codex-plugin-trust-design.md), approved with the
orchestrator's decisions below. Line numbers are on `f50277e127`.

| Task | Depends on | Effort |
| --- | --- | --- |
| 1. The plugins' version is the hash of their files alone | none | high |
| 2. Which processes are a Codex that may run | none | high |
| 3. A swap is due when the installed folder differs; self-heal | none | xhigh |
| 4. A swap waits while Codex may run; its two log lines | 3 | xhigh |
| 5. No trust gap after Harness's own `codex` command | 4 | xhigh |
| 6. Wiring: the table, Harness's own pids, the wait, the log | 2, 5 | high |
| 7. Every shipped Codex hook set against the current CLI | none | high |
| 8. Docs | 6 | medium |
| 9. Conditional: the managed daemon stops counting, or the result is recorded | 2, 8, Verification 4d | high (code) or medium (record only) |

The longest chain has five tasks: 3, 4, 5, 6, 8 (six with Task 9). Tasks 3, 4 and 5 share
`dialCodexPluginSetup.ts` and its spec. Tasks 2 and 9 share `codexRunning.ts` and its spec. Tasks 8 and 9 share
`cli/AGENTS.md`. No other two tasks share a file. Tasks 1, 2, 3 and 7 can start at once.

## Global Constraints

- Base `f50277e127`, branch `fix/codex-plugin-trust`. Run CLI commands from `cli/`. Commit only through the tasks; never
  push. That is the PR phase's job.
- Codex 0.172.0 or later (`MIN_CODEX`); an older Codex stays unsupported.
- Each plugin's `.claude-plugin/plugin.json` version is `0.0.0+<hash>`. `<hash>` is today's first 8 hex of the
  SHA-256 of the plugin's sorted `[path, text]` pairs, for both plugins. No CLI version goes into the bundle.
- The log lines, exact: `[device] codex plugin · update waits · codex may run` and `[device] codex plugin · update
  applied`. They carry no name, path, pid or number. No new tally kind and no new usage count: `CODEX_SETUP_COUNTS` and
  the devices' counts stay as they are.
- No Codex session is interrupted, restarted, prompted or signalled. Only the carried copy is trusted: `writePluginTrust`'s
  rule is unchanged.
- The process table is read only while some home's swap is due, at most once a pass, through `listProcesses`
  (`lib/sessionSearch/externals/support.ts`). On Windows that is the PTY host's `processes` op (the devices run in the
  core's process there, `ptyHostBackend.ts` sets the source), else `harness-pty ps --json`, never PowerShell. An empty
  table is one that could not be read. That counts as Codex running.
- Tests use throwaway homes and data folders: never `~/.codex`, `~/.claude`, `~/.harness`, the daemon on 18473, or a
  real `codex` or `claude`. No fixed sleeps.
- Comments say why (`cli/AGENTS.md` rule 7). `dial-setup.json` is written only through the existing `record()`.
- Platforms: macOS, Linux and Windows. The unit tests run on all three in PR CI.
- The pull request states: when a pass runs (Verification 3), one table read's cost on each platform (Verification 3), the
  numbers of Verification 4, its limits, and the platforms. The limits are: (a) a session that starts in the tens of ms
  between `plugin add` and the trust write gets old trust; (b) one table read serves every home swapped in that pass;
  (c) a command of Harness's left past its time is seen ended at the next pass (open question 2); (d) a person's edit of
  Codex's installed copy is replaced once no Codex runs.

## Review Focus

1. **A Codex the rule misses** runs a session while its folder is swapped. Examples: the ChatGPT app's bundled
   `codex`, the VS Code extension's `bin/<platform>/codex`, npm's `node …/codex.js` and its native child, Windows'
   `codex.exe`, `codex-acp`. Each is a row in Task 2's test.
2. **An add that never makes the folder the carried copy** (Codex fingerprints it otherwise, or a person's marketplace
   content) must not run `plugin add` at every pass. It is said untrusted once and waits its hour: Task 3, test 4.
3. **A trust write that fails every time after a swap** (a `config.toml` Harness will not edit) is tried once at the
   next pass, then once an hour. It never logs at every pass: Task 5, test 3.
4. **A Harness command that never ends, or a record that cannot be written,** must not set off a run of passes, one
   right after another. `free()` answers false at once for a command past its time, and `record <code>` keeps its hour:
   Task 5, tests 2 and 4.
5. **The person turns the plugin off or removes it while its swap waits.** No add follows, and no `applied` line: Task 4,
   test 5.

## Decisions

The orchestrator, 2026-12-03:

- The version is `0.0.0+<hash>`, with no CLI version, for both plugins.
- With equal fingerprints no `codex` command runs and the folder is not touched. Trust is written only when the records
  do not hold the fingerprint.
- With differing fingerprints on an installed, enabled plugin, the swap waits while any Codex process runs. That is
  machine-wide: every app server counts, Harness's readers included, and so does the managed daemon by default. An
  unreadable table counts as running. Only the setup's own commands do not count. With none running, `codex plugin add`
  and the trust write run back to back. A home where the plugin is not installed is set up as today, with no wait.
- The table is read only while a swap is due, at most once a pass.
- There is one log line at each change of state and none at each pass. No usage counts are added.
- A step skipped while Harness's own `codex` command holds Codex runs again as soon as that command ends. A swap whose
  trust write failed is retried at the next pass.
- The contract test holds fixtures of every distinct shipped set. Git between `v0.6.86_cli` and `v0.7.14_cli` finds three.
  The Codex plugin first shipped in **0.6.95**: no Codex hook file exists in 0.6.86 to 0.6.94. The three sets
  are 0.6.95 to 0.6.98 (`codex.json`, `codex-asked`), 0.6.99 to 0.7.2 (plus `codex-start`), and 0.7.3 to 0.7.14 (plus
  `codex-stop`, the same as `f50277e127`).
- Real-Codex runs wait for "codex stub ok" (Verification 4).

Left to the builder by the spec, decided here:

- **The record keeps its form.** `codexPlugin` still maps a home to the CLI version that last set it up or brought it
  current, or to `0.0.0`. `harness device codex disable` and the uninstall read it as today. What makes a home due is
  its installed folder (Task 3's table), no longer `recorded !== version`. A CLI update that changes no plugin file
  writes no record.
- **The check sits in the setup.** The rule and the reader are in `devices/codexRunning.ts`. `dialSetup.ts` hands the
  setup `codexRuns`, `free` and `log`. Harness's own commands are those in the engine-runs record (`runs.running('codex')`)
  with every process under them.
- **The setup learns that Harness's own command ended** through `free()`: `runs.hold('codex', COPY_MS)` waits while a
  command of Codex's is within its time. A pass that ended held starts one such wait, then passes again.
- **Consequences, named in the PR:**
  - A recorded home whose plugin the person removed or turned off no longer gets a `codex --version` and a
    `left removed` count at each CLI update.
  - A recorded home whose installed folder is gone while the plugin is on is installed again at the next pass, not
    only at the next CLI update.

## Open questions

1. **Answered: confirmed as the plan reads it.** **The managed daemon's rule.** The spec says the daemon stops counting "only if both say no" to "whether quitting a
   TUI ends its turn, and whether a thread with no client ever runs a hook". Read literally, (a) is the wrong way
   round. The plan reads it as: the daemon stops counting only if (a) a turn does **not** go on after its TUI quits,
   and (b) no thread without a client runs a hook. Confirm.
2. **Answered: confirmed.** **A Harness `codex` command left past its time** (a hung `plugin add`). The plan runs the held step at the next pass
   after that command ends: within 60 s while a dial is attached. It does not run it the moment the command ends.
   Waiting on a command with no bound would mean reading the engine-runs record every 250 ms for as long as the command
   runs. A command within its time is followed at once (`free()`). Confirm.
3. **Where Verification 4b's second half runs.** The wait counts every Codex on the machine. This Mac runs other
   agents' Codex sessions, so `update applied` may never come here while they run. The two choices:
   - a Podman Linux container with its own process table, running the same rig with npm's Codex 0.172.0;
   - the Ubuntu VM.
   Each needs the orchestrator's go. **Answered (orchestrator, 2026-12-03): Podman**, the machine named `harness`
   (stopped now: start it for the run, stop it after), a container with a name of its own, removed by that exact
   name; Codex in it with a dummy login, the stub, no network to OpenAI. Never at the same time as a VM. The Linux
   table-read cost (Verification 3) is measured in the same container. The Windows VM waits for phase 4 and the
   orchestrator's go.

---

### Task 1: the plugins' version is the hash of their files alone

**Effort:** high. **Depends on:** none.

**Files:** Modify `cli/scripts/lib/claudePluginBundle.mjs` (57-74, its import of `extensionVersion`), `cli/build.mjs`
(82), `cli/build-bundle.mjs` (103), `plugins/harness/README.md` (68-70). Test: `cli/src/devices/claudePluginBundle.spec.ts`;
callers updated in `cli/src/devices/claudePlugin.spec.ts` (27-28, 392), `cli/src/devices/codexPlugin.spec.ts` (32-33, 308).

**Interfaces:** Produces `readClaudePluginBundle(root?: string): string`, the same JSON as today but each
`plugin.json` at `0.0.0+<hash>`. The builds call `readClaudePluginBundle()`.

- [ ] **Step 1: the failing tests** in `claudePluginBundle.spec.ts`:
  - `each plugin.json carries 0.0.0 and the hash of its own files, no CLI version`:
    `expect(carried.version, key).toMatch(/^0\.0\.0\+[0-9a-f]{8}$/)`. The rest of today's test stays: the manifest
    is the repo's own but for `version`; a changed `hooks/device.js` changes the device plugin's version alone.
  - `two builds from the same plugin files are the same bytes, whatever the CLI's version`: run the builds'
    expression twice with `ADAPTER_VERSION` `0.7.90` and `0.7.91` in a child, as
    `a build run from another folder is the same bytes` does, and compare.
  - `both builds inline it` matches `/__CLAUDE_PLUGIN__: JSON\.stringify\(readClaudePluginBundle\(\)\)/`.
  - Delete `a dev version is made semver as the extension's is`: no version goes in any more.
  - Every other call is `readClaudePluginBundle()` or `readClaudePluginBundle(root)`.
- [ ] **Step 2: red.** `npx vitest run src/devices/claudePluginBundle.spec.ts`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** Drop the `version` parameter and the `extensionVersion` import, and set
  `version: \`0.0.0+${hash}\``. Fix the doc comment: Claude Code sees a new version whenever a plugin's files change,
  and only then. Update the two builds' calls and comments. Update the README sentence: the copy is stamped `0.0.0`
  plus a hash of the plugin's files, so it updates when they change. Update the two callers' specs: their import type
  is `() => string`, and they call `readClaudePluginBundle()`.
- [ ] **Step 5: green.** `npx vitest run src/devices/claudePluginBundle.spec.ts src/devices/claudePlugin.spec.ts src/devices/codexPlugin.spec.ts`
  and `npm run typecheck`.
- [ ] **Step 6: commit.** `Plugins: the carried plugin.json is 0.0.0 and the hash of its files, so a CLI release that changes none changes nothing`

### Task 2: which processes are a Codex that may run

**Effort:** high. **Depends on:** none.

**Files:** Create `cli/src/devices/codexRunning.ts`. Test: `cli/src/devices/codexRunning.spec.ts` (new).

**Interfaces:** Produces:

```ts
/** Whether [rows] hold a Codex process that may run a session, leaving out [own] and every process under them (by ppid). */
export function anyCodex(rows: readonly RunningProcess[], own: readonly number[]): boolean
/** anyCodex over the machine's table. True when the table is empty or rejects: it always holds its reader. [own]
 *  rejecting leaves nothing out. */
export async function codexMayRun(deps: { processes(): Promise<readonly RunningProcess[]>; own(): Promise<readonly number[]> }): Promise<boolean>
```

A row is Codex when `engineProcessMatch(row, 'codex', ownership).score > 0`, with one `agentCommandOwnershipSnapshot()`
a call, as `cable/hosts/codexServed.ts` (103-104) does. It is also Codex when `programName(commandOf(row))`, or
`programName` of its first argv token, is `codex-acp`. `engineCapabilityProbe` already scores a lone `codex --version`
or `--help` as 0.

- [ ] **Step 1: the failing tests**, rows as `RunningProcess` (`pid`, `ppid`, `executable`, `args`, and `commandPath`
  where macOS gives one):
  - `every Codex counts`: `it.each` over these rows, each alone: `anyCodex([row], [])` is `true`.
    - a TUI: `codex`
    - `codex exec "fix it"`
    - `codex queue --thread 019abc00-0000-7000-8000-000000000001`
    - the managed daemon: `codex app-server --listen unix:///tmp/codex.sock --managed-daemon`
    - the ChatGPT app's server: executable `/Applications/ChatGPT.app/Contents/Resources/codex`, args that path plus
      `app-server`
    - the VS Code extension's: `/Users/p/.vscode/extensions/openai.chatgpt-26.1.0/bin/macos-aarch64/codex app-server`
    - npm's launcher: executable `node`, args `node /usr/local/lib/node_modules/@openai/codex/bin/codex.js`
    - Linux's native binary, its `comm` cut to 15 bytes: executable `codex-aarch64-u`, args
      `/opt/codex/codex-aarch64-unknown-linux-musl`
    - Windows: `C:\Users\p\AppData\Local\Programs\codex\codex.exe app-server`
    - `codex-acp`: executable `/opt/bin/codex-acp`, args `/opt/bin/codex-acp`
  - `Harness's own commands and what runs under them do not count`: `own = [20]`. Row 20 is
    `node …/@openai/codex/bin/codex.js plugin add harness-device@openharness --json` and row 21 (ppid 20) its native
    `codex plugin add …`. The result is `false`. The same table with `own = []` is `true`.
  - `what is not Codex does not count`: `vim codex.json`, `node server.js`, `codexbar`, a lone `codex --version`. Each
    gives `false`.
  - `a table that cannot be read counts as running`: `codexMayRun` with `processes` resolving `[]` gives `true`, and
    with `processes` rejecting gives `true`.
  - `a record that cannot be read leaves nothing out`: `own` rejects, and the table holds only row 20 above. The
    result is `true`.
- [ ] **Step 2: red.** `npx vitest run src/devices/codexRunning.spec.ts` (the module does not exist).
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** The header comment says why every Codex counts, on every home. Which home a process
  serves is in its environment, and Harness reads no process's environment (`cli/AGENTS.md`, Protect the core 4). An
  app server's clients are not in the table either.
- [ ] **Step 5: green**, and `npm run typecheck`.
- [ ] **Step 6: commit.** `Codex plugin: which processes are a Codex that may run, Harness's own commands aside`

### Task 3: a swap is due when the installed folder differs; self-heal

**Effort:** xhigh. **Depends on:** none.

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts` (its header comment 1-11, `setUp` 223-256, `setUpStep`
259-282, `recheck` 287-327, `pass` 347). Test: `cli/src/cable/dialCodexPluginSetup.spec.ts`.

**Interfaces:** `DialCodexPluginSetupDeps` is unchanged. `trust(home, root, expected)` (`writePluginTrust`) is what
tells an installed folder from the carried copy: `ok` means it is the carried copy, and the records were written only
if they lacked it. `differs` means a swap is due.

One step over the served homes replaces `setUpStep` and `recheck`. Each home is looked at in these cases:

- at the process's first pass, as it has no stamp;
- again when its stamp (`stampOf`, the stats of the installed folder and of `config.toml`) changed;
- once its hour is up.

`held()` is asked right before a home is looked at, as today. `wanted()` is read only when a home needs a `codex`
command or a new record: in memory first, as `setUpStep` does.

| Installed folder | `config.toml` | Record | The pass |
| --- | --- | --- | --- |
| any | the `openharness` marketplace is the person's own | any | skipped, as today (`skipOwn`) |
| there | plugin on | any | `deps.trust(home, root, carried)`. `ok`: nothing runs; a home with no record or `0.0.0` is recorded at this version and counted `set up` (needs `wanted()` true and room). `differs`: a swap, `codexUpdate` if recorded at a version, else `codexSetUp`. Any other kind: `failed · trust · <kind>` and its hour, as `recheck` does today |
| absent | plugin on | a version | `codexUpdate` now, as Codex's copy is gone |
| any | plugin off or absent | a version | left as the person left it: no `codex`, nothing counted |
| any | unreadable | a version | left until a stat changes, as `recheck` does today |
| any other case | | none or `0.0.0` | `codexSetUp` now, as today |

After a swap, `setUp`'s handling stays: the record, `stamps.delete`, `set up` or `updated`, `trusted()`. New: a swap
whose trust says `differs` (Codex's copy is still not the carried one) is said `untrusted · differs` once, as today, and
the home waits its hour. So `plugin add` does not run at every pass.

- [ ] **Step 1: the failing tests.**
  - `a CLI update that changes no plugin file runs no codex, leaves the folder, and writes nothing while trust holds`.
    Set up at `0.6.59`, then `r.make({ version: '0.6.60' }).pass()` with the same files. The fake's calls are
    unchanged (no `--version`, no `ADD`). The installed folder's `ino` and `mtimeMs` are unchanged, `config.toml`'s
    bytes are unchanged, and `r.records` and `r.counted` gain nothing.
  - `a home whose trust records lack the carried copy is healed at the first pass after an update, with no codex`.
    `withoutTrust(home)`, then a new process at `0.6.60` with the same files. `contentHashes(home)` is
    `[EXPECTED, EXPECTED]`, and no call is made.
  - `a folder edited after it was trusted is added again from Harness's folder, then trusted`. Append to the installed
    `README.md` and `touch(home)`, then pass. The calls end `['--version', ADD]` and the records hold `EXPECTED` again.
    This replaces `a folder that differs is never trusted, and said once` (361), whose "never trusted while it
    differs" check stays.
  - `an add that leaves the folder differing is said untrusted once and waits its hour: one add, not one a pass`. Use
    `installed` to change the copy, and pass three times with `touch(home)`: `ADD` once, `trust` once, and
    `['untrusted', 'differs']` once. With `state.now += HOUR`, the next pass adds again. This replaces 390's second
    half, where the re-check called `trust` within the hour.
  - `a home with the carried copy installed and on but no record is trusted and recorded with no codex, and counted
    set up`. Copy the carried plugin into `installedRoot(home)` and write config.toml with Harness's marketplace and the
    plugin on. No call is made, `r.state.recorded` is `{ [home]: VERSION }`, and `r.counted` is `[['set up']]`.
  - `a recorded home the person removed the plugin from runs no codex at a CLI update`. `REMOVE`, then a new process
    at `0.6.60`: no `--version`, nothing counted.
  - `a recorded home whose installed folder is gone while the plugin is on is installed again`. `rmSync(installedRoot)`
    with the table still on, then `touch(home)` and pass: the calls end `['--version', ADD]` (the rig's fake has no
    binary, so its version is asked each time), and trust is written.
  - Run the whole spec. Update the tests whose expectations the table changes, keeping what they hold. Expected:
    - 540 (`stays removed`): a recorded home with the plugin absent now runs no `--version`, counts nothing, and keeps
      its old record.
    - 361 and 390, as above.
    Expected unchanged: 236 (`trust is written … after an update`, the same calls), 564 (turned off), and 859 (a left
    add that copied nothing is still set up afresh).
- [ ] **Step 2: red.** `npx vitest run src/cable/dialCodexPluginSetup.spec.ts`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement** the table, keeping the existing pieces: `withCodex`, `undoStep`, `room`, `drop`,
  `skipOwn`, `failed` and `wait`. Rewrite the header comment. A home is due when its installed folder is not the carried
  copy, not when a CLI version is new. Say why equal folders run nothing: a running session holds the trust it read at
  its start, codex-rs `hooks/src/engine/discovery.rs`.
- [ ] **Step 5: green**, and `npm run typecheck`.
- [ ] **Step 6: commit.** `Codex plugin: a home is brought current only when its installed copy differs, and healed with no codex when only trust is missing`

### Task 4: a swap waits while Codex may run; its two log lines

**Effort:** xhigh. **Depends on:** 3.

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts`. Test: `cli/src/cable/dialCodexPluginSetup.spec.ts`.

**Interfaces:** Adds to `DialCodexPluginSetupDeps`:

```ts
/** Whether a Codex process may run on this computer, Harness's own commands of Codex aside (devices/codexRunning.ts
 *  codexMayRun); true when that cannot be told. Asked only while a home's swap is due, once a pass. */
codexRuns(): Promise<boolean>
/** One line for the devices' log, in fixed words. */
log(line: string): void
```

A swap's home goes through these steps:

1. `wanted()` is true, or nothing more happens.
2. The pass's one answer, `codexRuns ??= deps.codexRuns()`, is taken once a pass at the first such home.
3. If it is true, the home waits. It is kept in a `waits` set and looked at again at every pass, even with its stamp
   unchanged. Only its stamp and that answer are read.
4. If it is false, the swap runs as in Task 3.

A home whose stamp changes while it waits is looked at afresh: it may now be off, removed or equal. The log is held to
one state, "waiting". It is entered with `[device] codex plugin · update waits · codex may run` when a pass leaves a
home waiting. It is left with `[device] codex plugin · update applied` when a swap ran after the wait. It is left
silently when no home waits any more and no swap ran.

- [ ] **Step 1: the failing tests.** The rig gains `codexRuns: vi.fn(async () => state.running)` with
  `running: false`, and `log` into `r.logs`.
  - `a changed plugin waits while Codex may run: no codex command, the folder untouched`. Set up, then a new process
    carrying a changed `README.md`, with `running = true`. Pass twice: no `--version` and no `ADD`, the installed
    `ino` is unchanged, and the records still hold `EXPECTED`. Then `running = false` and pass: the calls end
    `['--version', ADD]`, and the records hold the new copy's hash.
  - `the process table is asked only while a swap is due, once a pass`. Three homes current: `codexRuns` is not called.
    Then three homes whose folders differ, with `running = true`: one call a pass.
  - `a home with no plugin installed is set up at once: the table is not asked`. A first install with
    `running = true`: the calls are `['--version', marketplace add, ADD]`, and `codexRuns` is not called.
  - `the wait is logged once when it starts and once when the swap ran, never at each pass, with no name or path`.
    With `running = true`, three passes give `r.logs` equal to
    `['[device] codex plugin · update waits · codex may run']`. Then `running = false`, and the next pass adds
    `'[device] codex plugin · update applied'`. No line holds a home's path.
  - `a home turned off while its swap waits gets no add, and no applied line`. Waiting, then `enabled = false` in
    `config.toml` and `running = false`: no `ADD` and no `applied`.
- [ ] **Step 2: red.** `npx vitest run src/cable/dialCodexPluginSetup.spec.ts`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** Comment the wait's cost. With the Codex app open all day, the change waits until it
  closes. The old plugin's hooks only run `harness device codex <event>` and keep working: Task 7 holds that.
- [ ] **Step 5: green**, and `npm run typecheck`.
- [ ] **Step 6: commit.** `Codex plugin: a changed plugin waits until no Codex runs, said once when it waits and once when it is applied`

### Task 5: no trust gap after Harness's own `codex` command

**Effort:** xhigh. **Depends on:** 4.

**Files:** Modify `cli/src/cable/dialCodexPluginSetup.ts` (`stepFailed` 111-119, `held` 120, `pass`). Test:
`cli/src/cable/dialCodexPluginSetup.spec.ts`.

**Interfaces:** Adds to `DialCodexPluginSetupDeps`:

```ts
/** Waits while a command of Codex's that Harness runs, in any process, is within its time: true once none runs, false
 *  when one still runs past its time. Never rejects. */
free(): Promise<boolean>
```

A pass is held by Harness's own command in two cases:

- `held()` said so;
- a step failed `busy` or `still running` (`CodexFailure.whole`, those two `reason`s).

Such a step starts no hour. Its home's stamp is dropped, so the home is looked at again. A `record <code>` failure
keeps its hour. When a pass ends held and no wait is pending, it starts `deps.free()` and does not await it. On `true`
it runs `pass()` again; on `false` it does nothing, and the next pass runs. There is one wait at a time. A swap whose
step failed after the add (`added`, `step === 'trust'`) starts no hour, and its stamp is dropped. The next pass finds
the folder equal and takes the trust row of Task 3's table. A failure there keeps its hour, as any trust failure does.

- [ ] **Step 1: the failing tests.** The rig gains `free: vi.fn(() => freed)`, a promise the test resolves.
  - `a trust write skipped while Harness's own codex command held Codex is written once that command ends, before
    the next pass`. Set up, `withoutTrust(home)` with a stat change, and `state.held = true`, then pass: no trust
    write, and `free` is called. Then `state.held = false`, resolve `true`, and `await vi.waitFor(...)` until
    `contentHashes(home)` is `[EXPECTED, EXPECTED]`, with no `pass()` call by the test.
  - `an add met by a busy turn waits no hour: it runs once the command ends`. `it.each` over `busy` and
    `still running` from `NOT_OVER`: `instead[ADD]` once, then normal. After `free` resolves `true`, `ADD` has run
    twice with `state.now` unchanged. For `record ENOSPC`, `free` is not called, and the add waits for `HOUR`.
  - `a swap whose trust write failed is tried again at the next pass, not after its hour, and never added again`. The
    `trust` mock answers `{ ok: false, kind: 'write' }` once at the update. The next pass, at the same `now`, writes
    trust with no `ADD`. A second failure there waits its hour. This replaces 1237's hour.
  - `a command left past its time is not waited for: the next pass tries again`. `free` resolves `false`: no extra
    pass. With `state.held = false`, the next `pass()` writes trust.
  - `one wait at a time`. Two held passes while `free` is pending give one `free` call.
  - Update 976 (`a home that is %s is counted so, alone, and waits its own hour`). `busy` and `still running` no
    longer wait the hour: the add runs once `free` resolves, with `state.held` true while the left command "runs".
    `record ENOSPC` still waits it. The rig's `free` stays pending unless a test resolves it, so 995, 1036, 1061 and
    1077 (held, then the next pass) keep their assertions.
- [ ] **Step 2: red.** `npx vitest run src/cable/dialCodexPluginSetup.spec.ts`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** Comment why: a folder Harness changed must not stay untrusted for an hour, as the spec's
  cause 8 says.
- [ ] **Step 5: green**, and `npm run typecheck`.
- [ ] **Step 6: commit.** `Codex plugin: a step Harness's own codex command held runs as soon as that command ends, and a failed trust write after a swap at the next pass`

### Task 6: wiring: the table, Harness's own pids, the wait, the log

**Effort:** high. **Depends on:** 2, 5.

**Files:** Modify `cli/src/cable/dialSetup.ts` (68-82) and `cli/src/devices/codexPlugin.ts` (48: `export const
COPY_MS`). Test: `cli/src/cable/dialSetup.spec.ts`.

**Interfaces:** It consumes `codexMayRun` (Task 2), and `codexRuns`, `free` and `log` (Tasks 4-5). Wiring:

```ts
codexRuns: () => codexMayRun({ processes: listProcesses, own: async () => (await runs.running('codex')).flatMap(({ pid }) => pid === null ? [] : [pid]) }),
free: async () => await runs.hold('codex', COPY_MS) === null,
log: deps.log,
```

`listProcesses` comes from `lib/sessionSearch/externals/support.ts`. `devices.ts` is not touched, so the `cli-core` gate
is not set off.

- [ ] **Step 1: the failing tests**, in `dialSetup.spec.ts`. Each feeds the table through `setProcessTableSource`
  (`lib/processTable.ts`) and resets it to `null` in `afterEach`.
  - `a home whose plugin differs waits while the table lists a Codex, and is brought current once none is listed`.
    The rig's Codex home gets Harness's marketplace and the plugin on in `config.toml`, and an installed folder that is
    not the carried copy (any file in `installedRoot(codexHome)`). With the source (`() => Promise<ProcessRow[] |
    null>`) answering one `codex` TUI row, an attach gives no `plugin add` in `codexIn(codexHome).calls`, and `r.logs`
    holds the `update waits` line. With rows holding no Codex, the next scan runs `plugin add` (the rig's fake fails
    it, which is counted as today).
  - `a process table that cannot be read waits`: the source answers `null` (`listProcesses` gives `[]`), and no
    `plugin add` runs.
- [ ] **Step 2: red.** `npx vitest run src/cable/dialSetup.spec.ts`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: implement.** Update the header comment: the Codex step reads the table only while a swap is due.
- [ ] **Step 5: green.** `npx vitest run src/cable/dialSetup.spec.ts src/cable/dialCodexPluginSetup.spec.ts src/devices/codexRunning.spec.ts`
  and `npm run typecheck`.
- [ ] **Step 6: commit.** `Codex plugin: the setup reads the process table and Harness's own codex commands, and passes again once they end`

### Task 7: every shipped Codex hook set against the current CLI

**Effort:** high. **Depends on:** none.

**Files:** Create `cli/src/deviceClaude/__fixtures__/codex-hooks/0.6.95/{codex.json,codex-asked}`,
`…/0.6.99/{codex.json,codex-asked,codex-start}` and `…/0.7.3/{codex.json,codex-asked,codex-start,codex-stop}`. Each is
the exact bytes of `git show v<version>_cli:plugins/harness-device/hooks/<file>`. Test: `cli/src/deviceClaude/command.spec.ts`. Add a
`describe('every Codex hook set shipped')` nested at the end of `describe('harness device codex')` (1345-1618). There
it can reuse that block's `permissionRequest`, `USER_TURN`, `CODEX_START_INPUT`, `codexHomeOn` and `codexStopInput`,
and the file's `device`, `chunks` and `nudges`.

From each fixture's `codex.json` hook command the test reads two forms. The sh form names the script
(`exec "$PLUGIN_ROOT/hooks/<script>"`); from the script come its `device codex <word>` (every occurrence the same) and
its `prefix='…'` line, or none. The PowerShell form is the text after `#>`: its `device codex <word>` and its
`StartsWith('…')`, or none. Both forms must give the same word and the same prefix. CRLF is read as LF on both sides,
for Windows checkouts.

- [ ] **Step 1: the failing tests.**
  - `the shipped Codex hooks are one of the fixtures`. `plugins/harness-device/hooks/codex.json` and every
    `hooks/codex-*` file, by name and text, equal exactly one folder under `__fixtures__/codex-hooks/`. If not, it fails
    with `A changed Codex hook set needs a fixture under src/deviceClaude/__fixtures__/codex-hooks/<the CLI version that ships it>.`
  - `it.each` over every fixture and hook: `the current CLI accepts <set> <event>'s command, reads its input to the
    end, and prints what its script passes on`. Run `device(['codex', word], …)` with the event's input: `asked` takes
    `permissionRequest(…)`; `start` takes `codexHomeOn()` and `CODEX_START_INPUT`; `stop` takes `codexHomeOn()`,
    `codexStopInput(home, 'tui')` and `nudges()` answering yes. Expect `code` 0 and `err` `[]`. The stdin iterable
    must be drained to its end: wrap `chunks` in a generator that notes its end. With a prefix, `out` is one line that
    `startsWith(prefix)`; with none, `out` is `[]`. A word the test has no input for fails with its name.
  - Red: write both before any fixture exists. The first fails with the message above.
- [ ] **Step 2: red.** `npx vitest run src/deviceClaude/command.spec.ts -t 'Codex hook set'`
- [ ] **Step 3: commit the red tests.**
- [ ] **Step 4: add the three fixtures** from the tags above, byte for byte.
- [ ] **Step 5: green**, the same command.
- [ ] **Step 6: commit.** `Codex plugin: every Codex hook set shipped since 0.6.95 still runs against the current CLI`

### Task 8: docs

**Effort:** medium. **Depends on:** 6. No test; one commit.

**Files:** `cli/AGENTS.md` (81, the devices row's Codex plugin clause), `docs/cli.md` (35).

- [ ] **Step 1: write.**
  - `cli/AGENTS.md`: the clause from "Codex's `harness-device` plugin" up to `devices/codexPluginTrust.ts`) is
    rewritten to say:
    - "brought current when its installed copy differs from the carried one, only while no Codex process runs on this
      computer (`devices/codexRunning.ts`: any `codex` or `codex-acp`, Harness's own commands of the engine-runs record
      aside, the table read through `listProcesses` only while a swap is due, once a pass; an unreadable table is a
      running Codex)";
    - "a folder equal to the carried copy runs no `codex` and only gets its trust records checked";
    - the two log lines;
    - "a step held by Harness's own `codex` command runs again once its turn is free, and a swap whose trust write
      failed at the next pass";
    - "`untrusted · differs` said once for an add that leaves the folder differing, which then waits its hour".
    - Remove "brought current after each CLI update" and "re-checked … logged once for a folder that differs".
  - `docs/cli.md` 35: after "keeps it current as Harness updates" add `A change to the plugin reaches a Codex home only
    while no Codex runs on this computer, so a session never loses its hooks to an update.`
- [ ] **Step 2: commit.** `Docs: the Codex plugin changes only while no Codex runs`

### Task 9 (conditional): the managed daemon stops counting, or the result is recorded

**Effort:** high if the daemon stops counting, else medium. **Depends on:** 2, 8, and Verification 4d's answers.

It is decided by Verification 4d's two answers, read as open question 1 frames them:

- (a) does a turn go on in the managed daemon after its TUI quits?
- (b) does a thread with no client ever run a hook?

**If both are no:**

- **Files:** `cli/src/devices/codexRunning.ts`, its spec, `cli/AGENTS.md` (the clause Task 8 wrote), and
  `docs/plans/2026-12-03-codex-plugin-trust-design.md` (the managed-daemon bullet).
- [ ] **Step 1: the failing test.** `the managed daemon alone does not count`: the
  `codex app-server --listen unix:///tmp/codex.sock --managed-daemon` row alone is `false`, and with a TUI beside it
  `true`. Move the daemon row out of `every Codex counts`.
- [ ] **Step 2: red.** `npx vitest run src/devices/codexRunning.spec.ts`
- [ ] **Step 3: commit the red test.**
- [ ] **Step 4: implement.** A row for which `codexSharedServerProcess(row)` (`lib/processTable.ts`) is true does not
  count. The comment cites 4d's numbers and the source (`thread_processor.rs`: an idle thread with no client is shut
  down and loaded fresh, so its trust is read anew).
- [ ] **Step 5: green.**
- [ ] **Step 6:** record 4d's numbers in the spec's bullet, and say in `cli/AGENTS.md` that the managed daemon alone
  does not count.
- [ ] **Step 7: commit.** `Codex plugin: the TUIs' managed daemon alone does not hold a change back`

**Else:**

- **Files:** the spec only, with no test and one commit.
- [ ] **Step 1:** record 4d's answers and numbers in the spec's managed-daemon bullet: "the daemon counts".
- [ ] **Step 2: commit.** `Spec: the managed daemon keeps counting, as measured`

## Verification

1. **Unit, per task.** Run its command above and `npm run typecheck` on the final head. No full suite runs on this
   Mac. PR CI (`ci.yml`) runs the unit suites on macOS, Linux and Windows by itself. Nothing is started by hand.

2. **Local gates PR CI does not run.** From the repo root, at the final commit:
   `python3 scripts/local-checks.py --list <every changed path>`. Expected: nothing required. Nothing under
   `src/core/`, `src/services/`, `src/harnessd/` or any other gate's paths changes, which is why Task 6 leaves
   `devices.ts` alone. Paste its output into the pull request.

3. **When a pass runs, and what a read costs.** These are the PR's numbers.
   - **When.** A pass runs at the devices' start, at each dial attach, and at each open scan. That is every 60 s
     while a dial is attached (`OPEN_SCAN_MS`, `services/devices.ts` 302). A pass also runs at each change of Orca's
     homes, and once more when a Harness `codex` command that held Codex ends. A table read happens only in a pass
     where a swap is due, at most once a pass: at most once a minute while a change waits with a dial attached, and
     never otherwise.
   - **macOS (this Mac).** A scratch script in the session scratchpad times 20 `codexMayRun({ processes:
     listProcesses, own: async () => [] })` calls. Record the median, the p95 and the table's row count. If the Mac is
     busy, say so (at most 2 isolated daemons running). Today's reference: `ps` 63 ms plus 44 ms beside it, and 8 ms on
     the event loop for a table of 900 (`processTable.ts`, `codexServed.ts`).
   - **Linux** (Ubuntu VM, `192.168.64.6`) and **Windows** (the Windows VM, or the Dell): the same script, from the
     branch's build. Each needs the orchestrator's go, one VM at a time. On Windows the read is the PTY host's
     `processes` op (`ptyHostBackend.ts`), with no PowerShell. Without a go, the PR says these two were not measured.

4. **Real Codex 0.172.0 on a stub, this Mac. Only after the orchestrator says "codex stub ok".**

   No check needs the user: every account here is a test one, and nobody's login is used. The isolation:
   - **Folders.** One scratch root, `/private/var/tmp/codex-trust-<random>`. In it go `HOME`, `CODEX_HOME`, Harness's
     data folder, `TMPDIR` and `TMUX_TMPDIR`. `TMUX` and `TMUX_PANE` are unset.
   - **Never touched:** the owner's `~/.codex`, `~/.claude`, `~/.harness`, keychain, daemon (18473) and tmux server.
     The real `claude` never runs.
   - **The daemon.** One `IsolatedDaemon` with a fake dial (`Desk`, `HARNESSD_TEST_DIAL_PORT`), as
     `e2e/deviceStartLine.e2e.ts` runs them, plus its `launcher()` in the throwaway `~/.local/bin`. The `codex` in
     the daemon's bin folder is replaced by a shim that execs the pinned Codex 0.172.0 (`evals/dial-skill/lib/codex.ts`
     `pinCodex`). `claude` stays the fake engine.
   - **The model.** The stub of `evals/dial-skill/lib/codexStub.ts` (`startStub`, on 127.0.0.1). A `{ hold: true }`
     step keeps a turn open across an update, and `release()` lets it end. `config.toml` names a provider whose
     `base_url` is the stub. Credentials are kept in files (`cli_auth_credentials_store` and
     `mcp_oauth_credentials_store` = `"file"`, as `codexConfig.ts` `STORES` sets them). `auth.json` is a dummy. The
     proxy variables are dead and `NO_PROXY` is local, as `doorEnv` sets them, so nothing reaches OpenAI. The features
     are the eval's `FEATURES_OFF`, but `plugins` and `daemon_auto_start` stay on.
   - **The builds.** `BUNDLE_OUT_DIR=<root>/<name> ADAPTER_VERSION=<v> node build-bundle.mjs` makes these:
     - `after-a` at 0.7.90 and `after-b` at 0.7.91, from the head;
     - `after-c` at 0.7.92, from a scratch copy of the head where `plugins/harness-device/README.md` gains one line;
     - `before-a` and `before-b`, the same as the first two, from a scratch worktree of `f50277e127`.
     An update replaces the bundle at the daemon's script path, `notify.mjs` beside it, and calls `restart()`. The
     scratch worktree and root are removed after, each by its exact path.
   - **The sessions.** Codex TUIs start in a private tmux server under the root, with the throwaway env. The tester
     ends only the pids it started.

   The checks. A person (the tester) sees each in the TUI's pane and in the daemon's log:
   - **a. An update with no plugin change.** Start on `after-a`, a session mid-turn (held), then update to `after-b`
     and release. Seen: no `Hook failed` in the pane. The Stop reaches the devices (`[device] nudge · codex · …` in the
     log). `plugin add` never ran, and the installed folder's inode is unchanged. The same run on `before-a` to
     `before-b` shows `Hook failed: plugin contents changed; hook approval required`. That is the "before" number:
     sessions blocked, out of sessions running.
   - **b. A real plugin change.** On `after-b`, a session mid-turn, then update to `after-c`. Seen:
     `update waits · codex may run` once, the folder unchanged, and the session's Stop with no failure. Quit that TUI
     (`/quit`, or its own pid). Seen at the first pass after the last Codex process is gone: `update applied` once, the
     folder now `after-c`'s, and the trust records holding it. A new session's request at the stub holds the
     session-start line, and its Stop has no failure. The table is the whole machine's. That includes the managed daemon
     and the isolated daemon's own `codex app-server` reader. Record which Codex processes stayed after the TUI quit, and
     how long until `applied`. Before this half, list the machine's Codex processes (read only). If any is not the
     tester's own, `applied` cannot come on this Mac: see open question 3.
   - **c. A home in the broken state.** On `after-b`, take the plugin's `hooks.state` tables out of `config.toml`, then
     `restart()`. Seen: the records back at the first pass with no `codex` run, and the next session with no
     `Hook failed`.
   - **d. The managed daemon.** These answers decide Task 9.
     - Quit a TUI mid-turn, its turn held, then `release()`. (a) Does the stub get that thread's next request, or does
       the log show its Stop? That is whether the turn goes on.
     - With no client for 10 minutes: (b) does any hook run? Count the stub's requests and the log's hook lines.
     - Then swap the folder by hand while the daemon still holds that thread with no client. This is what the
       product would do if the daemon did not count. Run `codex plugin add harness-device@openharness --json` in the
       throwaway home, from `after-c`'s marketplace folder, then the trust write: a scratch script calls
       `writePluginTrust`. Then `codex resume <id>` of that session: is there a `Hook failed`?
     - Record (a), (b) and the resume's result with their numbers.

   Linux and Windows real-Codex runs, the same checks on the Ubuntu VM and the Windows VM (`docs/testing/windows-dial-e2e.md`
   for the Windows rig), need the orchestrator's go for a VM or Podman, one at a time. Without one, the PR names them as
   not run.

5. **On GitHub.** No workflow runs these checks, and none is added. PR CI runs no e2e file of this change, so CLI end
   to end (`cli-e2e.yml`) is not run by hand: its nightly covers the setup's e2e paths with fake engines. **Proposal**
   (not in this PR): a `workflow_dispatch` job that runs Verification 4a-4c on a Linux runner, with npm's Codex 0.172.0
   and the stub, so later pull requests that touch the Codex plugin setup can run it.
