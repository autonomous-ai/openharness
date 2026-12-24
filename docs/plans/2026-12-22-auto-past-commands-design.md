# An automatic switch goes past background commands, and the agent is told to start them again (#5926)

## Why

An automatic switch stops and asks when an agent runs background commands. Agents that keep long-running commands
(watchers, loops, dev servers) then stay at their limit until a person comes back, which defeats an automatic switch.
The person turned the setting on; Settings tells them what a switch does to commands.

## What changes

1. **Auto goes ahead.** A switch made by `auto` (`automatic.ts`, both the agent at its own stop and the quiet followers)
   ends the background commands it read, as a Now does: it asks the switcher with `mayEnd` = the count it read, never
   more. A command started after that read makes the core refuse the restart (`busy('background')`), and the switch
   reads again and retries, as it does today. Unsent text is unchanged: the core refuses with `draft` and the row asks.
2. **The one message names what stopped.** After any switch that restarted an agent with commands running, the one
   message the agent gets (`tell()`) adds: `The switch stopped your background commands: <list>. Start again the ones
   you still need.` The list has each command cut to one short line (its first line, blanks squeezed, at most 60
   characters then `…`), at most 5, then `+N`.
3. **Who gets what.**
   - Told to go on (it stood at its limit, it asked for itself, or a person's Now stopped its turn): `Continue where you
     left off. Use the same models as before, subagents too.` and, when commands stopped, the line above.
   - A Now now tells it to go on (the scope addition, Ken via the PO): `isTold` no longer excludes `now`.
   - Moved with nothing cut off (a quiet follower, a pick of an idle agent): only the line, and only when commands
     stopped. One with no commands gets nothing, as today.
4. **Windows**, where commands can't be counted (`background` is null): the switch goes, and an agent told to go on
   gets `Your background commands may have stopped with the switch; start again the ones you still need.` in place of
   the list. One moved with nothing cut off gets nothing there: nothing says it had any, and every quiet follower would
   otherwise get a line on every switch. (My call.)
5. **A survivor** (a command that still runs after the restart, #5869's `left()`) is counted as today and is named in
   the same list with ` (still running)` after it, so nothing outlives the switch unseen by the agent. Ending a
   survivor by force is not in this item.
6. **A switch by hand is unchanged**: a tap or a pick still asks first (`mayEnd: 0` unless the person pressed Now,
   which names the commands it stops).
7. **Settings ▸ Accounts**, under the automatic switch, on the Desktop and the phone: one line, `A switch restarts the
   agent: its background commands stop, and it is told to start them again.`

## Design (data)

- **Where the text comes from.** `accounts/background.ts` already reads the engine's direct children from the process
  table (`claudeBackgroundCommands`). Each is a shell started as `… -c … eval '<command>' …`. The reader now also takes
  each command's text, parsed out of that `eval '…'` (the shell's quoting undone). A command whose text can't be parsed
  is counted in `+N`. Claude Code only, as today: other engines and Windows give null.
- **Where it goes.** Only into the one message typed into that same agent's own prompt, by the same daemon. It is never
  written to a log, a metric, the switch record on disk, an `AccountState` row, the dial, the phone or another
  computer. Logs keep counts. It lives on the in-memory job only. A service that restarted mid-switch has no text: that
  agent gets the Windows line.
- **Who can see it.** The agent itself, which ran the command. A guest of the pane sees what the pane shows, as with any
  message Harness types.
- **Bounds.** At most 5 commands named, each at most 60 characters; the process walk keeps its 256-process bound.

## Every computer

The switch runs where the agent runs, and the message goes into that agent's pane there, whichever computer the
person watches from. The Settings line is the same on the Desktop and the phone. Nothing new syncs.

## Not in scope

Keeping commands alive across the restart. Unsent text (point 4 of the issue, dropped).

## Tests (red first)

- `background.spec.ts`: the text of each command, quoting undone; one that can't be parsed is counted only.
- `switcher.spec.ts`: auto goes past commands with `mayEnd` = what it read; the message to go on carries the list
  (5, then `+N`; a survivor marked); a quiet follower gets the line alone, none without commands; a Now is told to go
  on, with the list; Windows' line; a tap without Now still refuses with `commands`.
- `automatic.spec.ts`: auto asks with the count it read.
- No log line, row or metric holds command text (checked in the same specs).
- Desktop and phone: the Settings line, clicked through.
- Before release: one real run on the Mac Studio (a team agent with a watcher reaches a limit, moves, starts it again).
