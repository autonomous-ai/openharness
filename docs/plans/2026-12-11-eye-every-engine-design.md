# Harness Eye: every engine Harness runs (#5214)

Item #5214. Size full (the leader, 2026-12-11). Base `main` at `d71015e252`. It follows M2 (#5157, merged in #5193):
`docs/plans/2026-12-11-eye-host-design.md` is the Eye's host spec, and this changes only who may ask and how the asker
is named.

## Why

Diego tests the Watcher on Monday 2026-12-14. Today only an agent of Claude Code or Codex can use the Eye. Every other
engine Harness runs (Cursor, OpenCode, Grok, Hermes and the rest) gets exit 5 from `harness eye look/listen/show`. Two
things cause it:

1. **The caller is found from its environment.** `cli/src/eye/command.ts:121` uses `noticeCaller` (`devices/notice.ts`).
   It knows a Claude Code session (`CLAUDECODE=1` and `CLAUDE_CODE_SESSION_ID`) or a Codex thread (`CODEX_THREAD_ID`).
   No other engine sets one, so their agents are refused before the module is asked.
2. **The names are a second hand-kept copy.** `EYE_ENGINES` in `cli/src/cable/eye/eye.ts:20` names only `claude` and
   `codex`. Its comment points at the Desktop's `engine_identity.dart`. The CLI already keeps every engine's name in
   `ENGINE_LABELS` (`cli/src/lib/agentNames.ts`, "the app's own words for each engine"), but no lab.

## Goals

- **Every engine:** an agent of any engine Harness runs, in a Harness pane, can use the Eye. The Watcher's screen and
  M3's Activity show its engine and lab as the Desktop names them.
- **One copy of each fact:** labels stay in `lib/agentNames.ts` (a core file, unchanged); labs go in a new
  `lib/engineLabs.ts`, outside the core. A test fails when the Desktop's `engine_identity.dart` names an engine either
  lacks, or names a label or lab differently. `EYE_ENGINES` goes; there is no third copy.
- **Clear refusals,** each with a test.
- **Only listed names reach the Watcher and Activity:** never free text from the asker (the PM's term).
- **One line in the core, nothing else there** (the PM, #5214 comment `7622816122`): `core/devicesLink.ts` forwards
  `agent_of_pane` to the shared `answerAgentQuery` unchanged. No new name, and no Eye code in the core. macOS, Linux
  and Windows.

## Non-goals

- No change to the cable, the firmware, the queue, the files, Off, Activity's shape or the bounds.
- No new engine, and no change to how the Desktop names engines.
- Recording or showing a model name (only the engine and its lab).

## Anti-goals

- **Trusting the asker's claim of its engine.** A process that says it is Grok must not be shown as Grok. The engine is
  the daemon's record of the agent on the asker's pane.
- **A second way to identify the caller.** The pane path replaces the session path; nothing keeps the old one "for
  Claude Code and Codex".
- **A guest's agent using the owner's camera and microphone.**

The threat model is M2's (fact 1): the engine and lab are the host's claim. The pane proof stops honest mistakes and a
command run outside its agent; it does not stop a hostile process of the same OS user that copies a pane's id and pids,
the same as `harness browser`.

## Approaches

| | How the caller is found | Covers | Trade-off |
|---|---|---|---|
| A | Each engine's own session environment variable, as `noticeCaller` does for two | Only engines that set one, today Claude Code and Codex | Most engines set none, so the item can't be done |
| **B (picked)** | **The asker's Harness pane and its parents' pids, proven by the core (`agent_of_pane`), as `harness browser` does** | **Every agent in a Harness pane, of any engine** | **The command must run in its agent's pane; one more core query per ask** |
| C | The asker sends its engine's name | Any engine | Free text from the asker would reach the Watcher. The PM refused it |

The leader picked B on #5214 (comment `7622685243` and its answer): the pane-based caller replaces the environment
path, as the one way.

## Design

### 1. The caller: its pane, proven

- **The command** (`cli/src/eye/command.ts`) finds its pane and parents with `lib/callerPane.ts`:
  - `runningPane(env)` on macOS and Linux;
  - `windowsRunningPane(env.HARNESS_PANE)` on Windows.

  It sends `{pane, ancestors}` in place of `{session, engine}`. A pane that cannot be proven (`refused`: `ps` or tmux
  unreadable, as in Codex's sandbox, or a `TMUX_PANE` naming another pane) is exit 5 with `callerPane.ts`'s own
  `refused` text, as `harness browser` prints it, so the agent runs it again outside the sandbox. No pane at all is
  exit 5, `Run it in a Harness agent.` (`EYE_WHY.notAgent`, today's words). Either way nothing is sent. Nothing else of its
  environment or folder leaves the process, as today.
- **The devices process** gains `agents.ofPane(pane, ancestors)` in `services/devicesProcess.ts`. It is the query
  `agentBrowserProcess.ts:98-102` makes: `ask('agent_of_pane', {pane, ancestors})` with a timeout. An answer that does
  not say whose the agent is names none.
- **The core's one line:** the devices' link (`core/devicesLink.ts`) answers only its own queries, and `agent_of_pane`
  is not one (it answers `UNKNOWN_QUERY`). Its `queries` gains `agent_of_pane`, forwarding to `answerAgentQuery`
  (`core/agentQueries.ts:48-52`) unchanged, the answer the browser's link already gets. The core proves the pane by
  the pane's own process among the sent parents (`core/api.ts:2334`). A core test shows the devices' link answers it
  as the shared query does, including a guest's agent and a pane with none.
- **The module** (`cli/src/cable/eye/eye.ts`) reads the request's `pane` (a short string) and `ancestors` (a bounded
  array of pids). A malformed field refuses the request as today. `askerOf`:
  - asks `ofPane`;
  - no agent: `notAgent`;
  - `guest: true`: refused, exit 5, with its own words (below);
  - otherwise takes the agent from the view (`agents()`, read again first as today) by `agentId`.

  The view's `engine` is the engine. Its `displayName` is the name shown, as today.
- **Strict bodies stay strict:** `ASK_FIELDS` and `SHOW_FIELDS` swap `session` and `engine` for `pane` and
  `ancestors`.

### 2. One source for names

- **Labels** stay in `lib/agentNames.ts` (`ENGINE_LABELS`, a file the core loads): unchanged.
- **Labs** go in a new `lib/engineLabs.ts`, outside the core: `ENGINE_LABS: Record<ProcessEngine, string>`, copied once
  from the Desktop's `creator`. `ProcessEngine` is every engine but `terminal`, so a new engine without a lab fails to
  compile. No core file imports it; `architecture.coreFiles.txt` and `architecture.spec.ts` do not change. One copy of
  each fact: the core grows no record for the Eye.
- A new `engineLab(engine)` in `lib/engineLabs.ts` gives the lab, or `undefined` for `terminal` and for an engine the
  list lacks.
- The Eye shows `engineName(engine)` (so `Claude Code` in full, as M2 showed it) and `engineLab(engine)`.
- `EYE_ENGINES` and its type are removed. The same names reach `eye.look`, the screen and Activity.
- **The test** reads `desktop/lib/widgets/engine_identity.dart` as text. For every `AgentEngine` but `terminal`, the
  Desktop's entry for that id must exist, its `label` must equal `ENGINE_LABELS`' and its `creator` `ENGINE_LABS'`. A
  missing or different one fails, naming the engine. The spec sits beside `lib/engineLabs.ts`.
  - The Dart entries are keyed by the CLI's own ids (`'claude'`, `'grok'`): no mapping table.

### 3. Refusals (all exit 5; new copy for Diego, in the PR body)

| When | Words |
|---|---|
| Not in a Harness agent's pane (no pane, or no agent on it) | `Run it in a Harness agent.` (as today) |
| The pane can't be proven (a sandbox refuses ps or tmux) | `callerPane.ts`'s `UNPROVEN` (or `NAMED_ANOTHER` for a `TMUX_PANE` naming another pane): existing copy, as `harness browser` prints it, not new |
| The pane's agent is a guest's | `The Eye is for this computer's own agents.` |
| The engine has no name and lab in the list (`terminal`, or one this Harness doesn't know) | `The Eye can't name this engine.` |

`EYE_WHY` keeps every Eye word the command prints, so the copy has one home (`eyeWire.ts`); the pane proof's words
stay `callerPane.ts`'s, shared with `harness browser`.

### 4. The screen

- The longest names come from the list:
  - labs: `Nous Research` (13 characters), `Kilo Code`, `Sourcegraph`;
  - engines: `Command Code` (12), `Antigravity` (11), `Claude Code` (11).
- The asker line is `agent · lab` with `engine` below (#5153), and the firmware cuts with `…` (M1). Check this against
  M1's goldens (`devices/harness-eye/firmware/test/` on `feat/5162-eye-m1`'s head: M1 is not on `main` yet). If a name would not fit, say so on the item; the firmware is
  not changed here.
- The real Watcher is opened only with the leader's word, and is never flashed or reset.

### Data

- **Stored:** no new data is stored, synced or exposed.
- **Activity:** it keeps `{at, agent, lab, kind, secs?, outcome}` as in M2, local only. `lab` is now any engine's lab
  from the list.
- **The core:** it is asked one more question per ask (`agent_of_pane`), the one it already answers for the browser
  service; one entry in `core/devicesLink.ts` lets the devices ask it. Measure: none new; the Eye's existing `[eye] ask` line is unchanged.

## Tests

- **Command:**
  - a missing pane gives exit 5 `notAgent`, a refused one exit 5 with its `refused` text, and neither opens a stream;
  - a proven pane sends `pane` and `ancestors`, and nothing else of the environment.
- **Module:**
  - an agent of Grok (or any engine besides Claude Code and Codex) is asked with that engine's name and lab, on the
    Eye and in Activity;
  - a guest's agent is refused with its words;
  - `terminal` and an unknown engine are refused with theirs;
  - `ofPane` giving null is `notAgent`;
  - a body with `session`/`engine` is refused (strict fields).
- **Names:** the `engine_identity.dart` test beside `lib/engineLabs.ts` (labels against `ENGINE_LABELS`, creators
  against `ENGINE_LABS`), red first by a CLI entry that differs.
- **Devices process:** `ofPane` asks `agent_of_pane` and drops a malformed answer.
- **End to end** (`e2e/eye.e2e.ts`): the command runs in its agent's pane of the isolated daemon, not with a faked
  environment. It covers a Claude Code agent and one other engine's agent, if the e2e harness can start one with no
  sign-in; otherwise the planner says which.
- **Windows:** `command.windows.real.spec.ts` sends a pane as Windows proves one.
- **The core:** the devices' link answers `agent_of_pane` as the shared query does (red first). `architecture.spec.ts`
  stays green, `architecture.coreSpecs.txt` stays current (`npx tsx scripts/gen-core-specs.ts`), and `npm run
  test:core` is a receipt in the PR (`cli-core`).

## Left to the builder

- How the e2e runs the command inside a pane: an existing e2e helper (the browser's) if there is one.
- The exact place of `engineLab` and the test file's name.
