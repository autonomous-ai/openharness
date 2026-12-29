# Engines

Harness never wraps an agent. It reads the transcript the agent already writes and installs the
vendor's own hooks or plugin to learn when a turn starts and ends. Your credentials stay in your
`~/.claude`, `~/.codex`, and so on.

| Engine | Binary | How Harness follows it | Resume | Auto-approve | Grid |
|---|---|---|---|---|---|
| Claude Code | `claude` | hooks in `~/.claude/settings.json` + JSONL transcript | `--resume` | `--permission-mode auto` | yes |
| Codex | `codex` | `hooks.json` per `CODEX_HOME` + JSONL rollouts | `resume` | `--approve-for-me` | yes |
| Cursor | `cursor-agent` | `~/.cursor/hooks.json` + transcript | `--resume` | `--force` | — |
| OpenCode | `opencode` | plugin + SQLite | `--session` | `--auto` | yes |
| Pi | `pi` | extension + transcript | `--session` | — | yes |
| Hermes | `hermes` | its terminal record (v0.21.6+) or hooks, + SQLite | `--resume` | — | yes |
| Command Code | `cmd` | hooks + transcript | `--resume` | — | — |
| Devin | `devin` | hooks + SQLite | — | — | — |
| Muse Code | `muse` | transcript | `resume` | — | — |
| Amp | `amp` | plugin writes the transcript Harness tails | `threads continue` | — | — |
| Kilo | `kilo` | plugin + SQLite | `--session` | — | — |
| Grok Build | `grok` | hooks + `updates.jsonl` | `--resume` | — | yes |
| Antigravity | `agy` | hooks + transcript | `--conversation` | — | — |
| GitHub Copilot | `copilot` | hooks + transcript | `--resume` | — | yes |

**Auto-approve** is the default permission mode for a new harness: the engine's own auto mode, not its
skip-every-check flag. New Harness ▸ Advanced offers the engine's other modes (`PERMISSION_MODES` in
`cli/src/lib/engineLaunch.ts`).

A launcher that hands the pane to one of these is that engine: `ori claude` is a Claude Code agent,
and the daemon reads the gateway off the live process so recaps and routing go through it too.

**Grids.** An agent can be pointed at an [Autonomous Grid](https://www.autonomous.ai/grid) relay
instead of the engine's own login, at creation or later with **Retarget**, which respawns the same
pane with the grid's environment and `--resume`. The engines marked above support it; the key travels
in the tmux session environment, never in argv or a file. Needs tmux ≥ 3.2.

## Verifying a new Claude Code or Codex version

`NEWEST_VERIFIED_CLAUDE` (`cli/src/devices/claudePlugin.ts`) and `NEWEST_VERIFIED_CODEX`
(`cli/src/devices/codexPlugin.ts`) move to a newer Claude Code or Codex only once every screen where it waits on the
person is read. A verified version is that exact version: the check reads the snapshot of that version string, nothing
else.

1. From `cli/`, run `npx tsx scripts/list-waiting-screens.ts <claude|codex> <version>`. It needs `git`, `npm`, `tar`
   and the network, on macOS or Linux. For Claude Code it also downloads the binary of one fixed package,
   `@anthropic-ai/claude-code-linux-x64@<version>`, about 317 MB unpacked, into the same temporary folder, and lists
   its wait lines (`need:` sources) beside the CHANGELOG's. Commit
   `cli/src/engines/<engine>/__fixtures__/screen-sources-<version>.json` as written. It stops, and names the screen, when
   the binary holds none of the `words` a Claude Code screen is read by: capture that screen again, read it, and add its
   new words.
2. Raise `NEWEST_VERIFIED_CLAUDE` or `NEWEST_VERIFIED_CODEX` in the working tree and run
   `npx vitest run src/engines/waitingScreens`. Its problems are the new sources.
3. Give each new source a screen in `cli/src/engines/waitingScreens/<engine>.ts`:
   - capture it in a throwaway home with fakes, never a real account (the capture rules of #5622), and give it a reader;
     Codex's approvals at 100, 48 and 42 columns too, as its own words wrap there;
   - or take it from source, when no fake reaches it;
   - or mark it `notAWait`, with the reason.
   Capture a question and a permission at 80x12, 80x10 and 42x9 for every version too, and read them: an engine that hides
   some of its answers in a low pane has no line a source lists (`*-answers-hidden`, #6258).
4. For Codex, check the hook hash scheme as before
   ([Codex 0.174 hook trust](plans/2026-12-07-codex-0174-hook-trust-design.md)), and start one **Codex hook trust** run
   ([validation and release](validation-and-release.md)).
5. Raise the version in the same pull request, with the check green.

`WAITING_SCREENS_BASELINE` never moves up. The lister's patterns are heuristics: a wait they miss is found by hand, and
the parser's spec widens them.
