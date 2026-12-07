# Codex plugin updates under Codex's managed daemon, and two measures

Date: 2026-12-07. Branch `fix/codex-plugin-update-daemon`. Builds on
[2026-12-03-codex-plugin-trust-design.md](2026-12-03-codex-plugin-trust-design.md) (#4728).

## Why

Field counts (prod, read only): Codex sessions with a dial run on 6-21 computers a day and Codex hooks fire on 7-17,
but the plugin's Stop reports come from 1-3 computers a day. The plugin's Stop path is missing on about 85-90% of
Codex computers (Claude Code: about 50-70%).

One cause is a bug. #4728 made a Codex home's plugin swap (`codex plugin add` of the carried copy, then the trust write)
wait while any Codex process runs, and counted Codex 0.167+'s managed app-server daemon as one. That daemon has no idle
exit and outlives its last client (measured in #4728: over 120 s, adopted by pid 1; on the reporting Mac it has run for
30 days). So on every computer that ever ran a Codex TUI, a plugin change since 0.7.15 never applies. On that Mac,
`dial-setup.json` records the plugin for `~/.codex` at 0.7.14 while the CLI is 0.7.22, the installed copy differs from
the carried one (`hooks.json`, `stop`, `plugin.json`), and since trust is written only when the installed folder equals
the carried copy, a home whose trust went stale can never recover.

The two measures show how many computers are in which plugin state, and why an ask got no nudge, so the next gap is
read from counts, not guessed.

## What #4728 protects, and what stays

Codex copies each plugin hook's trusted fingerprint when a session's hooks are built and fingerprints the installed
folder again at every hook run. A folder replaced under a running session fails every hook of that session
(`Hook failed: plugin contents changed; hook approval required`) until it is restarted. A new or resumed session is
clean. So the swap must not land while a session runs. #4728 measured two shapes of "runs" under the daemon: a TUI
attached to it, and a turn that goes on in the daemon after its TUI quit (it runs Stop with no client).

The daemon process alone is neither: with no client attached and no turn running, nothing in it fingerprints the folder
until a client starts or resumes a session, which builds its hooks afresh.

## Goals

1. **(i, the fix, first)** The managed daemon alone, with no live session, no longer holds a Codex home's swap. A live
   session still does: a Codex TUI (a client of the daemon or not), `codex exec`, any other Codex app server (the
   ChatGPT app's, an editor's), `codex-acp`, and a turn the daemon runs with no client.
2. **(ii)** One day flag per plugin state of the Codex homes the setup serves.
3. **(iii)** The Claude Code and Codex ask counters split by why the ask got no nudge.

## Non-goals and anti-goals

- No talk to Codex's daemon (its socket, its protocol): it is the person's process and its protocol is Codex's own.
- No change to when Claude Code's plugin updates, nor to the trust write, nor to what a swap does.
- No counts with an id, a path, a home name, a process name or any text: fixed names and numbers only.
- Failure (anti-goal): a swap that lands under a TUI that is open, or under a turn still running, as before #4728.
- Failure: a hold that can be stuck for good again; every hold this change adds is bounded and logged.

## Approaches

- **A. Leave the daemon out of the process check (chosen, with B).** `codexMayRun` stops counting the two processes of
  the managed daemon: the app server (`codex app-server … --managed-daemon`, or an `app-server` listening on
  `--listen unix://`, the shape `cable/hosts/codexServed.ts` already tells apart) and its supervisor
  (`codex app-server daemon pid-update-loop`). Every other Codex process still counts. A TUI is a client process of its
  own, so an open TUI still holds the swap.
- **B. With only the daemon left, a running Codex turn still holds the swap (chosen, with A).** The devices hear every
  Codex session's hooks, the daemon's too (it runs them), so they know a Codex agent is mid-turn (its row's state is
  `working`) even when no client process is left: a turn that outlives its TUI, or one `codex queue` handed the daemon.
  Such a turn holds the swap only while its last activity (a hook, or its transcript growing) is within the last 30
  minutes, so a turn whose Stop never came (a crash, a lost hook) cannot hold it for good, and a long turn that is
  still working keeps holding it. One log line when B holds a swap and one when the 30-minute bound releases one,
  so a stuck hold is seen.
- **C. Ask the daemon whether a turn runs (rejected).** Precise, but it speaks Codex's internal app-server protocol over
  the person's own daemon socket, per home, and changes with Codex releases; #4728 already listed it as a separate item.
- **D. Make the swap safe under a live session (rejected).** Codex keeps one trusted fingerprint per hook, taken at the
  session's start; no write Harness can make keeps an old session's hooks passing after the folder changes.

Approved by the orchestrator (harness-pm, 2026-12-07): A and B; B bounded to 30 minutes from the turn's last activity,
not its start (a builder-check question: from the start, a clientless turn longer than 30 minutes would be swapped
under); a 10-minute grace after the devices start; both log lines; the daemon told by `--managed-daemon` and
`app-server daemon pid-update-loop` only.

## The fix in detail (i)

### Which processes count

`devices/codexRunning.ts` `anyCodex` keeps its rule (any Codex, `codex-acp`, Harness's own commands and what runs under
them aside; an empty or unreadable table counts as running) and leaves out the managed daemon's two processes, told by
their arguments only (never their environment):

- the app server: `app-server` with `--managed-daemon` (seen on Codex 0.172 and 0.174:
  `codex app-server --listen unix:// --analytics-default-enabled --managed-daemon`);
- its supervisor: `app-server daemon pid-update-loop`.

`--listen unix://` alone is not enough (builder's call, 2026-12-07): `cable/hosts/codexServed.ts` reads that shape as the
daemon too, but it also checks the server's parents, because an app or editor could run its own server on a unix
socket. Here no parent is read, so only the daemon's own flag counts, and an app's or editor's server always holds the
swap.

What runs under the daemon (a hook, a tool command it started) is not left out by this: a turn's tool command in its
process tree is a turn running, and counts as Codex only where it is itself a Codex process. The answer becomes one of
three: a live Codex process runs (wait, as today), only the daemon runs, or no Codex runs.

### The turn hold (B)

When only the daemon runs, the setup asks the devices whether a Codex turn runs: a Codex agent in the devices' list
whose state is `working` and whose last activity is within the last 30 minutes (`TURN_HOLD_MS`). Yes: the swap waits as
it waits today. No: the swap runs.

**Grace after the devices start.** The devices' list of outside agents is in memory only, so after a restart (a CLI
update, which is when a plugin change arrives) it is empty until hooks come in, and a clientless turn that began before
the restart is unknown. For the first 10 minutes after the devices start (`TURN_GRACE_MS`), a swap with only the daemon
running waits as if a turn ran (same log line): a turn that uses tools sends a hook well within that. A swap under a live
process waits as today; a home with no Codex process at all (not even the daemon) is not held by the grace, since no
session can run. A Codex agent of a Harness pane runs its own `codex` process (Harness launches with
`--no-daemon`), so the process check already holds for it; B adds the daemon's clientless turns.

The last activity is the newer of the agent row's `lastActivityAt` and its transcript's modification time, read by a
stat at the check (at most 64 rows, so at most 64 stats; nothing stored). Codex sends the devices no hook per tool
call, so `lastActivityAt` alone moves only at a prompt, a compaction or a permission prompt; the transcript grows with
every step of a turn (orchestrator, 2026-12-07).

Known limit, for the PR body: a clientless turn that began before the devices restarted, and runs past the 10-minute
grace, is not in the devices' list and is not protected. `needs-you` is not a running turn for B: a turn waiting on the person with no client has no
hook to run until the person answers in a client, which is a process.

### Logs, one line per change of state, fixed words

- Existing: `[device] codex plugin · update waits · codex may run` (a live process holds it), `· update applied`.
- New: `[device] codex plugin · update waits · codex turn` when B or the start grace holds a swap (said once, until
  the wait ends or its reason changes), and `[device] codex plugin · codex turn · hold ended · 30 min` when the
  30-minute bound releases a swap a turn held (a working turn with no activity for 30 minutes). No name, path, pid or session id.

### Tests that must fail first

- Unit (`devices/codexRunning.spec.ts`): a table with only the daemon's two processes is "daemon only", not running; the
  daemon plus a TUI is running; the daemon plus `codex exec` is running; the ChatGPT app's stdio app server is running;
  `codex-acp` still running; empty table still running.
- Unit (`cable/dialCodexPluginSetup.spec.ts`): a differing copy with only the daemon and no turn swaps and trusts; with
  only the daemon and a Codex turn last active 5 minutes ago it waits and logs `update waits · codex turn` once; a turn
  started 40 minutes ago and last active 1 minute ago still holds; the same turn with no activity for 31 minutes
  releases it and logs `hold ended`; within 10 minutes of the devices' start, the daemon alone and no turn known waits;
  with a live TUI it waits as today (`codex may run`).
- The reporting Mac's case: a home recorded at an old version, a differing folder, the daemon alone: the next pass
  applies the swap and the trust write lands.

### End-to-end (Podman, real Codex 0.172+)

As #4728's checks, on Linux in Podman with a stub model, a throwaway `CODEX_HOME` and `HOME`, no network to OpenAI, one
isolated Harness daemon with a fake dial. Never the Mac's own Codex daemon, app server, `~/.codex` or Harness daemon.

1. Daemon only: a TUI starts the daemon, then quits; a plugin change (CLI update with a changed plugin file) applies
   (`update applied`), trust rewritten, and the next session's hooks run (its Stop reaches the devices, no
   `Hook failed`).
2. Live TUI: a TUI stays open; the change waits (`update waits · codex may run`), the folder is unchanged and that
   session's Stop still reaches the devices.
3. Daemon with a running turn under 30 minutes and no client: the change waits (`update waits · codex turn`), then
   applies after the turn's Stop.

## Measure (ii): the Codex plugin's state

One day flag per state: `dial_codex_plugin_<state>_installation_days`, read against
`dial_skill_codex_installation_days`, which the same setup pass sets for the computers whose Codex homes it serves (not
`dial_engine_codex_installation_days`, which is set only on a day the dial shows a Codex agent, so the state flags could
exceed it). `dailyDialReview` shows that flag's line beside the state counts, as it shows other denominators, with no
computed ratio (orchestrator, 2026-12-07: one way to do a thing; the reader divides). At the end of each pass, each home
the setup serves sets the flag of the state the pass left it in (a flag already set today changes nothing). A computer
with homes in two states sets both flags that day.

| State | Meaning |
|---|---|
| `on_trusted` | the plugin is on, the installed folder is the carried copy, and its trust records hold its fingerprint |
| `too_old` | Codex answered older than `MIN_CODEX` (0.172.0): nothing is installed or swapped |
| `no_codex` | no `codex` found for the home, as the setup looks it up, with the login shell's PATH |
| `own_marketplace` | the home's `openharness` marketplace is the person's own: Harness sets nothing up |
| `update_waiting` | the installed copy differs and its swap waits (a live Codex, or a Codex turn) |
| `not_trusted` | the plugin is on but its folder still differs from the carried copy after an add, so trust cannot be written |
| `absent` | no plugin on in the home: the person removed or turned it off, or it is not installed yet |
| `failed` | a step failed: an add or update that failed for another reason than Harness's own `codex` command running, the record full or unwritable, or a trust write that failed for another reason than the folder differing |

A home while Codex is not wanted on this computer, or that is not known, and a home whose folder is gone, set no flag.

A home whose `config.toml` or folder could not be read, or whose pass Harness's own `codex` command held, sets no flag
that pass. A home a pass skipped after an earlier home stopped it (no `codex`, or one too old) gets that stop's state
(`no_codex` or `too_old`).

## Measure (iii): why an ask got no nudge

For each engine of `DIAL_SKILL_ENGINES` (claude, codex), one code path: an ask the devices answered no sets one count by
the first reason that held, in the answer's own order: `dial_stop_<e>_no_nudge_no_dial` (no dial attached),
`_no_nudge_rang` (a dial attached, its agent rang in this turn), `_no_nudge_present` (the person is with the agent),
`_no_nudge_clarify` (a Clarify turn, which never gets one), `_no_nudge_cooldown` (a yes within the once rule). With the
existing `dial_nudge_<e>` (the yes), they add up to `dial_stop_<e>_ask` for each engine and day. The existing
`dial_stop_<e>_ask_rang` stays as it is (it counts a ring with or without a dial).

## Design (data: docs/feature-design-rules.md)

1. **Growth.** Eighteen new names, all in the fixed vocabulary (`dialUsageContract.ts`): 8 flags and 10 counts
   (5 reasons × 2 engines). They live in `dial-usage.json` under its existing limits (35 UTC days, 128 KiB, a
   count stops at 100,000) and in the backend's existing usage rows, which age out as the other dial counts do. No new
   record, file or collection. B keeps nothing new: it reads the agent rows the devices already hold.
2. **Concurrency.** One writer per computer (the devices' usage sink, written at most every 5 s), as today; the flags
   are idempotent within a day. Nothing new is shared.
3. **Read cost.** The gateway's report tick sends the day's names as it does; 18 more names at most a day a computer.
   The backend's review reads the new names in the same query as the other dial counts.
4. **Scale.** At ten times today's computers the rows grow by the same 18 names a computer-day; no per-home or per-agent
   cardinality, as a home or agent is never a key.
5. **Compatibility.** Both contracts change in the same pull request and stay byte-equal (`backend/src/types/dialUsage.test.ts`).
   The backend's report route strips names outside its contract before it validates (`withoutUnknownCounters`,
   `backend/src/routes/productUsage.ts`) and keeps the rest, so an old backend drops the new names alone; the CLI sends
   the dial's counts in a report of their own, and a 400 on that group drops it alone
   (`cli/src/gateway/productUsage.ts`). A new backend with an old CLI sees none of the new names. `dailyDialReview` reads the
   new families and shows nothing for a day with none.
6. **Migration and rollback.** No migration. Release order: backend first (it accepts the new names), then the CLI. A
   rolled-back CLI stops sending them; a rolled-back backend drops them as an old backend does.
7. **Privacy.** Fixed names and numbers only: no id, path, home, session, process or text, in counts or logs.

## Components and platforms

- `cli/`: `devices/codexRunning.ts`, `cable/dialCodexPluginSetup.ts`, `cable/dialSetup.ts`, `services/devices.ts` (the
  turn hold's answer, the state flags and the no-nudge counts), `cable/dialUsage.ts`, `lib/dialUsageContract.ts`, the
  `devices` row of `cli/AGENTS.md`'s process table (its Codex plugin sentence: "the TUIs' managed daemon included"). Nothing under `cli/src/core/`.
- `backend/`: `src/types/dialUsage.ts` (same bytes), `src/analytics/dailyDialReview.ts`.
- `docs/product-measurement.md` if it lists the dial families.
- Platforms: macOS, Linux, Windows (the setup runs on all three; on Windows the table comes from the PTY host's
  `processes`, which carries arguments for the daemon predicate, to be checked by the builder; if it does not, Windows
  keeps today's rule and says so).

## Left to the builder

- Where a Codex turn's start time is read or noted (above).
- The exact place the state of each home is decided in `dialCodexPluginSetup.ts`'s `look`/`swap`/`setUp`.
- Whether the Windows table carries arguments for the daemon predicate.
