# Codex plugin hooks never fail because Harness updated

Approved direction: Ken, 2026-12-03 (short design kept by the PM). This spec checks each point of it against Harness's
code and Codex's own source, and fills in what it left to the builder.

## Why

After a CLI update, Codex sessions show `Hook failed: plugin contents changed; hook approval required`. While that
shows, Harness's Codex hooks (PermissionRequest, PreToolUse, SessionStart, Stop) do not run, which matches
`dial_stop_codex` near 0 (1 of 13 hooked Codex machines on 12-02, against 12 of 15 for Claude Code).

## The cause, from the source

Codex (codex-rs `rust-v0.172.0`; the same files are unchanged in `rust-v0.173.0` and on `main`):

1. **Trust is read once, when a session's hooks are built.** `hooks/src/engine/discovery.rs` copies each plugin hook's
   `trusted_hash` and `trusted_content_hash` from config.toml into a `PluginHookTrust` when the session starts
   (`Hooks::new` in `hooks/src/registry.rs`, called from `core/src/session/session.rs`).
2. **The folder is fingerprinted again at every hook run.** `hooks/src/engine/plugin_trust.rs` `verify()` hashes the
   installed folder and compares it with that copy. A mismatch is the exact error people see.
3. **A running session does not read Harness's new trust.** `refresh_hook_runtimes` rebuilds hooks from the session's
   in-memory config. Only `reload_user_config_layer` reads config.toml from disk again, and only the session's own
   client triggers it (after its own config writes). Nothing reacts to another process writing config.toml.
4. **Codex keeps one copy.** Installing a plugin replaces the cache folder. A version in `.codex-plugin/plugin.json`
   would only name a new folder, and `remove_old_plugin_versions` (`core-plugins/src/store.rs`) deletes the old one, so
   a running session would fail on that too.
5. **Codex does not reinstall Harness's plugin by itself.** Its cache refresh for a local marketplace reinstalls only
   when the plugin's version changes (always `local` here) or the marketplace's path changes
   (`core-plugins/src/loader.rs`, `manager.rs`). So Harness rewriting its marketplace folder for Claude Code does not
   reach Codex's copy; only Harness's `codex plugin add` does.

Harness (`cli/`):

6. `scripts/lib/claudePluginBundle.mjs` stamps each plugin's `.claude-plugin/plugin.json` with
   `<CLI version>+<hash of its files>`. The device plugin's folder serves both engines, so Codex installs that file too,
   and its fingerprint changes with every CLI release.
7. `cable/dialCodexPluginSetup.ts` runs `codexUpdate` once per CLI version in each home (`codex plugin add`, then
   `writePluginTrust`). The trust it writes is right, but by point 3 every session running across the update keeps the
   old trust and fails each hook until it is restarted. A session that starts between the add and the trust write fails
   the same way for its whole life.
8. `recheck` returns without writing while a `codex` command of Harness's runs (`held()`), and tries again only at the
   next pass. An update that fails after the add leaves the new folder untrusted until its hour is up.

So harness-po's first guess is right, and the gap is a second, smaller way to the same failure.

Numbers, from release history (the 18 CLI releases since the Codex plugin first shipped, 0.6.95 to 0.7.14; 17 updates):

| | Releases that changed Codex's fingerprint | Running Codex sessions blocked |
|---|---|---|
| Today | 17 of 17 | every session open at each of them |
| After part 1 | 4 of 17 (those that changed a file of `plugins/harness-device`) | every session open at those 4 |
| After part 2 | 4 of 17, each applied only when no Codex runs | none |

The real-Codex tests below measure the same thing: sessions blocked across an update, before and after.

## Goals

- Nobody using Codex sees a Harness hook fail because Harness updated.
- A session keeps its hooks working through any CLI update.
- Harness's hooks run in every session where the plugin is on and trusted.

## Non-goals

- New usage counts (Ken: test and fix instead). Nothing is added to the devices' counts.
- Codex older than 0.172.0 stays unsupported.

## Anti-goals

- Interrupting, restarting or prompting a person's Codex session to apply an update.
- Trusting a folder that is not the copy this CLI carries.

## Design

### 1. The plugin's files change only when its sources change

`readClaudePluginBundle` stamps `version` with the hash of the plugin's files alone, no CLI version:
`0.0.0+<hash>` (still semver; Claude Code does not check versions against semver and finds an update when the version
differs, per its plugin manifest reference). It applies to both plugins (`harness` and `harness-device`), as one
function builds both. Claude Code reads Harness's local marketplace in place, so this only stops a new version showing
at every CLI release; nothing else changes for it.

The first release with this fix changes the device plugin's files once more (the version loses the CLI part), and
part 2 applies that change like any other.

### 2. A changed plugin waits until no Codex runs

At each pass, for each home where the plugin is on:

- **Installed fingerprint equals the carried copy's:** the folder is left as it is, and no `codex` command runs. Only
  the trust records are checked, and written when they do not hold the folder's fingerprint (part 4).
- **It differs** (an older Harness copy, or a person's edit): while any Codex session may be running, nothing changes,
  with no time limit. When none runs, `codex plugin add` and the trust write run back to back, as today.
- **Not installed:** set up as today. No session runs the plugin yet, so there is nothing to wait for.

**Whether a Codex session may be running**, read from the process table Harness already reads
(`lib/sessionSearch/externals/support.ts` `listProcesses`, `processTable.ts` `engineProcessMatch`):

- Any Codex process counts, on every home: a TUI (Harness's own panes included), `codex exec`, any app server (the
  Codex app, an editor, and Harness's own: the rate-limit reader, a provider move, the proxy), `codex queue` and
  codex-acp. Which home a process serves is in its environment, which macOS and Windows do not let Harness read, and an
  app server's clients are not in the process table either, so a process counts for every home. (Spec's call: a
  provider move's thread runs hooks, and the readers end within minutes; a reader that never ends is a bug of its own.)
- Only the commands the setup runs itself inside its turn (the version check, the plugin commands) do not count.
- **The TUIs' managed daemon** (`app-server --managed-daemon`, codexServed.ts) counts too, by default. In the source a
  thread outlives its client's connection (the daemon keeps loaded threads and recovers them,
  `loaded-threads.json`), so a turn may keep running there after its TUI quits. The
  real-Codex run measures two things: whether a turn goes on after its TUI quits, and whether a thread with no client
  ever runs a hook. Only if both say no, the daemon stops counting (an idle thread with no client is shut down and loaded
  fresh when resumed, `thread_processor.rs`, so its trust is read anew).
  **Measured, 2026-12-03, Codex 0.172.0** (throwaway homes, stub provider): the daemon counts. The TUI is a client of
  `codex app-server --managed-daemon`, and hooks run in the daemon. A TUI that quits mid-turn leaves its turn running:
  it finishes and Stop runs with no client (2 of 2, once with no TUI at all), so both measures say yes. An update
  during such a turn loses that turn's Stop. Resuming after an update is clean: a resume shuts a loaded thread down and
  loads it fresh, and an idle thread with no client is shut down after about 60 s. The daemon outlives its last client
  (over 120 s, adopted by pid 1, no launchd label), and the source has no idle exit. So a real plugin change reaches a
  home only once the daemon ends, at a restart of the computer or a Codex update that replaces it; the old plugin's
  hooks keep working meanwhile (the contract test pins them).
- A process table that cannot be read counts as a running session.

The table is read only while some home's installed fingerprint differs from the carried copy's, at most once a pass.
The pull request states how often a pass runs and what one read costs on each platform; on Windows a read must not
start a PowerShell each time when a lighter way exists (PM, 2026-12-03).

While a change waits because Codex runs, the setup logs one line each time that state changes (waiting, applied), not
at every pass, with no name or path (PM, 2026-12-03).

Cost: with the Codex app open all day, a changed plugin waits until it closes. The old plugin's hooks only run
`harness device codex <event>`, so they keep working with the new CLI meanwhile.

**Constraint:** the CLI keeps working with every older Codex copy, which can stay installed for weeks. Only Codex's
copy is held back (Claude Code reads Harness's folder in place, so it always runs the current files). A contract test
holds, as checked-in fixtures, each distinct `hooks/codex.json` and `hooks/codex-*` set shipped since the Codex plugin
first shipped (CLI 0.6.95), and checks for each against the current CLI: the command is accepted, the hook's stdin is
read, and what the CLI prints still starts with the prefix the old script passes on (`{"decision":"block","reason":`
for Stop, the SessionStart `hookSpecificOutput` line for start). A new fixture is added whenever those files change.
(Spec's call: fixtures rather than git history, as CI clones are shallow.)

**What remains:** a session that starts in the moment between `plugin add` replacing the folder and the trust write
(tens of milliseconds, now only when no Codex was running) still gets old trust. Codex keeps a single trusted
fingerprint per hook, so writing trust first would open the same gap for a session starting before the add. The spec
accepts it; the swap runs only when no Codex runs, which makes it rare. The pull request names it as a limit.

### 3. No trust gap after Harness's own commands

A trust write or an update skipped because a `codex` command of Harness's held Codex runs again as soon as that command
ends, not at the next pass. (Spec's call: a command still within its time limit is followed to its end at once; one stuck past
it is picked up at the first pass after it ends, within 60 s while a dial is attached, so nothing polls a hung command.) A swap whose trust write failed is retried at the next pass, not after the home's hour:
the folder Harness changed must not stay untrusted.

### 4. Self-heal

A home whose installed folder is the carried copy but whose trust records do not hold its fingerprint is repaired at
the first pass after the fix is installed. Sessions started after that run their hooks; a session already running
with the broken trust stays blocked until it is restarted (point 3 of the cause), which Harness cannot change.

## Tests

Red-then-green at the layer where each behaviour lives:

- Bundle: two builds of different CLI versions from the same plugin files give the same files; a changed file changes
  the version.
- Setup: equal fingerprints run no `codex` and write nothing when trust holds; differing fingerprints with a Codex
  process running run nothing; with none running, add then trust; a skipped trust write runs when Harness's own command
  ends; a home in the broken state is healed on the first pass; an unreadable process table waits.
- Process rule: which processes count (TUI, exec, every app server, the managed daemon by default) and which do not
  (the setup's own commands).
- Compatibility: the contract test above, over every shipped Codex hook set.

Real Codex 0.172.0, only once the PM says "codex stub ok": a throwaway `CODEX_HOME` and `HOME` under the scratch
folder, a dummy login, a local stub provider, no network to OpenAI:

- A session running, then an update with no plugin change: no `Hook failed`; Stop reaches a stub devices endpoint.
- A session running, then a real plugin change: no failure in that session; the new plugin arrives after it ends; a new
  session gets the new hooks.
- The before number: the same run with today's CLI shows the failure in the running session.
- A home in the broken state: healed on the first pass; the next session has no failure.
- The managed daemon: quit a TUI mid-turn and see whether the turn goes on; with no client, see whether a thread runs
  a hook; then whether resuming that session after an update has no failure. This decides whether the daemon counts.
  Result (2026-12-03): the turn goes on and runs Stop with no client, and a resume after an update is clean; the daemon
  counts (part 2).

Platforms: macOS, Linux and Windows. The unit tests run on all three in CI. The real-Codex runs: macOS here; Linux and
Windows need the PM's go for a VM or Podman.

## Left to the builder

- Where the process check sits (`dialCodexPluginSetup.ts` or `codexPlugin.ts`), and how a pass learns that Harness's
  own `codex` command ended.
- How the setup's records change now that "due" means "fingerprint differs" rather than "new CLI version".
