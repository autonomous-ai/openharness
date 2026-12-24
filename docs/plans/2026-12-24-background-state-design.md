# Background: an agent whose turn is over while its commands still run (#6127)

Date: 2026-12-24. Status: approved by the leader, the PM and the core reviewer on the issue.
Base: `review/6121` `8bc1446a88`.

## Why
An agent that ended its turn but left a build or a test running reads Idle. It looks free, while what it waits for still
runs and will wake it. The row should say so, quietly, and stop saying so when the commands end.

## What the person sees
`Background · 4m` where `Idle · 4m` stands, for Claude Code, Codex and Antigravity: both lists (Desktop and phone, which
show no word for Idle today), the tab overview, the tooltip, the preview, `harness ps` and `harness show`.

| The turn is over, and what still runs is | Shows |
|---|---|
| nothing | Finished until read, then Idle |
| only commands (a shell, a monitor, an agy timer or daemon command) | Finished until read, then Background |
| a subagent that ended its own turn to wait for its command | the same: Background |
| a subagent or a workflow at work | Working |

- Order for a tab's most urgent agent: Working, Background, Idle. The look of Idle: no spinner, no mark, no sound, no notice.
- An agent in the middle of a turn, with a dev server beside it, reads Working.
- The time counts from the end of the turn, as Idle's does (`lastActivityAt`).
- The name keeps its room at the narrowest list and the largest text; the word is never cut in the middle.
- In each app one function turns state and count into the word. No screen decides for itself.

## What the engines say (real runs, 2026-12-24)
Claude Code 2.1.357, Codex 0.180.0, Antigravity 1.6.3. Every engine's screen says what runs, lets go when it ends or is
killed, and still says it after a Harness restart. Hooks don't: Claude Code and Antigravity send no Stop after a kill in
their own list, Codex starts no turn at a command's end.
- Claude Code: footer `· 1 shell ·`, `· 1 monitor ·`; the process table gives the same number, a monitor included.
- Codex: `1 background terminal running · /ps to view` right over the box (`engines/codex/activity.ts backgroundCommands`).
- Antigravity: tray rows `● [hh:mm:ss] … running`; `● Agent(…) … Waiting for 1 background task` for a waiting helper; an
  `Agent(` row without those words is a helper at work. A daemon command keeps its row after `fullyIdle: true`.

## Design
1. **The count.** `lib/backgroundCommands.ts` counts for all three: Claude Code by the process table, on Windows by its
   footer; Codex by its line; Antigravity by its tray rows. Each reading is its engine's, in `engines/`; Codex's is
   loaded as Hermes's is (`loadEngine`) or through the engine's contract, as the core loads no new file. A screen with none
   of the known shapes reads none, so an engine that changes its words reads Idle, never Background.
2. **Two fields.** `agent_close` `inspect` keeps `backgroundCommands` as it is: today's engines, an idle agent only. A new
   field beside it, `background: { count, waits? }`, is the one for all three, and is given for an idle agent and for an
   agent whose turn the core's wait watch holds open (`core/turns/waitBackstop.ts` `waits`; `waits: true`): no engine is
   named there. It reads the screen `inspect` has just read, never a second capture. So `harness wait`, `watch`, `harness close`, the clean-up's close, the
   automatic switch and `agent_restart` can't change: they never see the new field. A test holds each one.
3. **The looks** live outside the core, in a small service in the edge host. It looks once at each turn's end, and once at
   each open idle agent as it starts, spread and bounded. Then only at agents in Background, once a minute, spread. Claude
   Code is counted in the service's own process, one process table for all of them; Codex and Antigravity by `inspect`.
   A look that can't read is made once more a minute later, then the count goes.
4. **Telling the apps.** The service publishes `background` on the agent's frame (`publishFrame`), and clears it at 0 and as
   a turn starts or ends. An Antigravity's stays as a turn starts, until a look 2 s later: its open turn may wait on its
   commands already. A prompt typed into that turn starts none, so it brings a look 2 s later too. The
   core keeps it for that run only. The two frames can cross, so the apps' function reads `working` with a count as
   Background only with `waits`, else Working.
5. **An older app or daemon:** a field it doesn't know; it shows what it shows today. A row on another computer comes by the
   same frame, so it reads the same there.
6. **Switch now** names Codex's and Antigravity's commands as it names Claude Code's, from the same count. The automatic
   switch does not ask.
7. **`harness ps` and `harness show`** say Background in text. In `--json` the state is `idle` (Antigravity: `working`) with
   the count beside it. `docs/cli.md` says that `working` with a count means the turn is over and only commands run.

## Data
A number and a flag for each live agent, in memory, gone with the run. No command, description or path. Nothing stored.

## Not in it
The dial's firmware; Hermes and other engines; a mark, a sound or a notice; the move of an idle agent to a new terminal
host, which doesn't ask about its commands (noted on the issue).

## Approaches
- **Looks in the core's turn code** (first design): refused, as a service can do it with what the core offers.
- **The Stop hook's list as the count:** exact at the Stop, but nothing says when a killed command is gone. Not used.
- **One field for every reader:** `wait` on a Codex with a dev server would never return, and the clean-up would stop
  closing it. So two fields.

## Proof
- Red first: the table's four rows for each engine; a turn at work with a dev server beside it; an older app; a restart; two
  commands of which one ends; a kill in the engine's list; a changed screen reads Idle; each reader in 2 unchanged; an `inspect` of a
  waiting Antigravity answers `working` with a count, and the clean-up skips it.
- The screens of these runs as fixtures, named with the engine's version.
- Numbers for 50 agents, before and after, on a Mac and on Windows: CPU and pane reads a minute, `inspect` for 50 Codex,
  and how long a person's Close waits behind an `inspect` of the same agent.
- Desktop and phone tests that click through it as a person does; pictures of the list, a tab and the phone, light and dark.
- Real runs of the three engines at the end, in containers on stand-in servers, with a real Harness restart.
- The word in the Naming System first, then the design doc and its gallery, in the same change.
