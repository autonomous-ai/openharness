# Harness Device: the dial skill in every agent home

Status: approved (Ken and the orchestrator, 2026-11-16). Branch `feat/dial-skill-every-home`, from main at 266e814cde
(after #4379). Replaces the second pull request of the Release order in
`docs/plans/2026-11-16-dial-agent-notify-design.md` (a skill inside the Claude Code plugin, #4386, closed).

## What and why

#4379 gave agents `harness device notify` and a `dial` skill that says when to use it, written into Codex's home by
`harness device codex enable`. Claude Code was to get the same skill through the `harness-device` plugin. Tried on
2026-11-16, that path falls short:

- A plugin skill does not reach a Claude Code session that is already running, and the `openharness` marketplace is a
  third-party one, so Claude Code does not update it on its own. People who already have the plugin would not get the
  skill until they run `claude plugin update`.
- An Orca profile is a Claude Code config dir of its own (`CLAUDE_CONFIG_DIR`) with its own `settings.json`, so a
  plugin turned on in `~/.claude` is not on there. Orca links the profile's `skills/` (and `projects/`, `plugins/`) to
  `~/.claude`'s (checked on this Mac: every profile under `orca/claude-profiles/*/home`), so a skill in
  `~/.claude/skills` is there.
- A skill file in a home's `skills/` folder reaches a running session at once: Claude Code 2.1.325 reloads `skills/`
  in a running session, and a running Codex 0.167.1 listed a new skill at once (`$dial-probe`).

So Harness writes `skills/dial/SKILL.md` itself into every Claude Code and Codex home the person's agents use, while
that engine is On in the Harness Device menu, and removes it from all of them when it is turned off. The plugin keeps
its hook and gets no skill.

The menu-bar app's first-run offer windows for Claude Code and Codex go: **Turn on** in the menu turns the engine on
directly.

Done when, on a Mac with a dial and the Harness Device menu-bar app:
1. Claude Code: Off · **Turn on** in the menu installs the plugin as today and writes the dial skill into `~/.claude`,
   with no window. A Claude Code session already running in Orca (its own profile) or in a terminal lists the
   `dial` skill without a restart. The same for Codex and `~/.codex`, and for a running Codex in another `CODEX_HOME`
   once the devices service's scan has seen it (Where it is written).
2. **Turn off** removes every skill file Harness wrote, in every home, and nothing else. A skills folder the other
   engine shares (`~/.codex/skills` linked to `~/.claude/skills`) keeps the file while that engine is On.
3. A person's own `skills/dial/SKILL.md` is never changed or removed.
4. The Claude Code row shows when Claude Code is on this computer, also before the plugin is installed.

## Goals, non-goals, anti-goals

- Goal: the skill reaches every Claude Code and Codex home in use, including running sessions and Orca profiles,
  with no restart and no plugin update.
- Goal: one source for the skill text (`DIAL_SKILL`) for both engines.
- Non-goal: the core changes nothing. The devices service (its own process) does the daemon-side writing.
- Non-goal: the plugin's hook, mod and README do not change. Desktop, mobile, the website, the Orca plugin and the
  firmware do not change.
- Non-goal: no new poll. The writes ride on moments that already happen (Turn on, the devices service's start, its
  open scan while a dial is attached).
- Anti-goal: reading another process's environment. The hard rule in
  `docs/specs/2026-11-14-dial-app-filter.md` (Never read another process's environment) stands. A home is found from a
  file path the scan or a hook already has, never from `ps -E`, `/proc/<pid>/environ` or the like.
- Anti-goal: touching a skill the person wrote, or anything else in their home.
- Anti-goal: a window, a prompt or a second consent for this. **Turn on** is the consent.

## Approaches

- **A. Harness writes the skill into each home it knows or finds (chosen).** Reaches running sessions and, through
  `~/.claude/skills`, every Orca profile. Cost: a Codex home is learned only once the scan sees it, and a Claude config
  dir that neither Harness knows nor links to `~/.claude/skills` gets nothing (Known gaps).
- B. The plugin carries the skill (#4386). Simple, one file, but no running session, no Orca profile and no
  existing install gets it without an update. Dropped.
- C. Read `CLAUDE_CONFIG_DIR` / `CODEX_HOME` from each agent process's environment. Finds every home at once, but
  breaks the hard rule above (an environment holds secrets). Dropped.

## The skill

- `cli/src/devices/codexSkill.ts` becomes `cli/src/devices/dialSkill.ts`: the skill text and the write, check and
  remove of one home's `skills/dial/SKILL.md`, the same for both engines (both read `<home>/skills/<name>/SKILL.md`).
  Both the `harness device` command and the devices service import it. It loads nothing of the core or of
  `deviceClaude/`.
- The text is `DIAL_SKILL` from #4379 with one line added in its frontmatter, a YAML comment that marks it as
  Harness's:

  ```
  ---
  name: dial
  description: "…"
  # Written by Harness. Turn off the agent in Harness Device to remove it.
  ---
  ```

  A YAML comment is ignored by both engines' frontmatter parsers. The builder check and the testers confirm that
  Claude Code 2.1.325 and Codex 0.167.1 still list the skill with it.
- **Ours** is a regular file, not a link, at most 4 KiB, whose frontmatter holds that exact marker line. Anything else
  at the path, including a missing marker, is the person's: never written over or removed. Reading uses
  `O_NOFOLLOW | O_NONBLOCK` and a size bound, as #4379's `held()` does.
- Writing: when the path holds nothing, or holds ours with other bytes (an older text), the folder is made (0700) and
  the file goes to a temp file (0600), synced to disk, then renamed into place. When it already holds exactly
  `DIAL_SKILL`, nothing is written. A write that fails takes out the `dial` folder it made.
- Removing: only ours. Then the `dial` folder only if it is empty. `skills/` and the home stay. A file another remover
  took first (the command and the devices service both remove at a Turn off) is no failure.
- No released CLI carries #4379 (no tag contains 266e814cde), so no installed copy holds the old exact bytes without
  the marker. Exact-byte matching is replaced, not kept beside the marker.

## On and off

- `<dataDir>/dial-skill.json`: `{"claude":true|false,"codex":true|false,"homes":{"claude":[…],"codex":[…]}}`. Its
  one writer is the `harness device` command. `homes` holds the resolved skills folders the command wrote into, so a
  Turn off run with another `CODEX_HOME` or `CLAUDE_CONFIG_DIR` still finds them (orchestrator, 2026-11-16). It is kept
  like the homes list (below): at most 64 per engine, each path `listable`; the key is left out when both are empty.
  Read with a 256 KiB bound, the homes list's. A missing or bad file reads as no answer for each engine, as below.
  Written via a 0600 temp file and a rename, like `dial-notify.json` (`cable/notifyMode.ts`).
- `harness device claude enable`: the plugin, as today (`claudeEnable`). On success, `claude: true` in the file, before
  anything is made, so a failed save leaves nothing; then the default Claude home's resolved skills folder in `homes`,
  then the skill into that folder. A folder the record
  cannot hold (not `listable`, or 64 already there) gets no skill: still On, exit 1, `Could not write the Claude Code
  skill.`
- `harness device claude disable`, in this order:
  1. `claude: false` in the file.
  2. The plugin uninstalled, as today.
  3. The skill removed from the default home, from every folder in `homes` and from every home in the homes list
     (below). A folder the other engine holds its skill in while it is On (its default home, its `homes` or its list)
     keeps the file. Then `homes` keeps only the folders whose removal failed, for the next Turn off.

  A step that fails does not stop the ones after it. The command exits 1 with the first error.
- `harness device codex enable` / `disable`: the same for Codex, with no plugin.
- A person's own `dial` skill already in the default home: enable skips that home, still sets On, prints one line to
  stderr (`Codex already has a skill named dial that Harness did not write; it stays.`) and exits 0. Today
  `codexEnable` refuses instead; that refusal goes.
- Status:
  - `codex status` reports `enabled` from the file.
  - `claude status` reports `enabled` when the plugin is on (as today) and the file does not say `claude: false`.
- The default home:
  - For the command: its own `CLAUDE_CONFIG_DIR` / `CODEX_HOME`, else `~/.claude` / `~/.codex`. That is today's
    `codexHome` rule, and `claudeSettingsPath()`'s for Claude. The menu-bar app runs the command with neither set, so
    it is `~/.claude` / `~/.codex`.
  - For the devices service: the daemon's own, `dirname(env.CLAUDE_PROJECTS_DIR)` and `env.CODEX_HOME`.
- **What the devices service counts as On:**
  - Claude: the file does not say `claude: false`, and Claude Code's own record says the plugin is on. The record is
    `enabledPlugins["harness-device@openharness"] === true` in the default home's `settings.json`, read with a 1 MiB
    bound. One reader, `claudePluginState` in `devices/dialSkill.ts`, answers `on`, `off` (the entry false or gone) or
    `unknown` (the file missing, not a regular file, too big, not JSON or not an object). The skill needs `on`; the
    plugin's hook and mod (`claudePluginOn`, `deviceClaude/`) keep acting unless `off`.
  - Claude is also On while the core lists a Claude agent of Harness's on this computer, with the plugin not reading
    on ([Needs you](2026-11-22-needs-you-notify-design.md), "Claude in the Harness app gets the skill"). The person's
    own off wins: `claude: false` in the file, or the plugin's entry `false`. Before the devices' first view of the
    core's agents the answer is not known yet: it turns nothing on and nothing off, as the plugin's `unknown` does.
  - This way people who turned the plugin on before this change get the skill at the devices service's next start.
    A plugin uninstalled through `/plugin` turns the skills off at the service's next scan too (Turn on again, below).
  - Codex: the file says `codex: true`. With no answer, Off.

## Where it is written

While an engine is On, the devices service writes the skill into each of these homes it has not handled yet in this
process's run:

| Moment | Homes |
|---|---|
| The devices service starts (a dial or a paired Wi-Fi device; the master starts it, `core/devicesWake.ts`) | Claude and Codex: the default home, every adopted home in `engine-homes.json` (`movedEngineHomes()`), every home in the homes list |
| The open scan (`cable/hosts/observed.ts` `scanOnce`, at a dial's attach and every 60 s while attached; absent when `HARNESS_DEVICE_OBSERVED=off`) | Codex only: the home of each session owner's rollout path the scan read, with or without a row. `lsof` already sees every open rollout, whatever its home. Codex 0.167.1 holds a terminal session's rollout in its managed `app-server`, so server owners count too. |

Claude gets no home from the scan or from hooks. The scan's Claude records are read only under the default and adopted
homes (`engines/kit/adoption.ts`), and the hooks that carry a `transcriptPath` (Harness's own `notify.mjs`) are
installed only there. An Orca profile shares `~/.claude/skills` through its link, so the default home covers it.

When the engine is Off at one of these moments, the devices service removes the skill (only ours) from every folder in
the homes list, from the default home's and from every folder in the command's `homes`, which no list holds (a plugin
uninstalled through `/plugin` runs no Turn off), and empties the list for that engine. A folder the other engine holds
its skill in while it is On only leaves this engine's list. The command's removal is the Turn off itself; the service
only catches up.

`harness device … enable` also writes the default home itself, so Turn on works with no dial attached and no devices
service running.

**A Codex home from a rollout path.** The path comes from `lsof`, and it is the file of another process, so a home is
taken from it only when all of these hold:
- Any owner the scan read, with or without a row, server owners included (orchestrator, 2026-11-16: a home in another
  `CODEX_HOME` never has a row, and Codex 0.167.1's managed `app-server` holds the rollout). Not a Harness-run owner
  (`harness`), and not one placed from its arguments (`fromArgs`, which has no path).
- The path is `listable`, the lists' own rule (`devices/dialSkillFiles.ts`): absolute, normalised, with no `..` and no
  control character (`\p{Cc}`), and at most 1024 bytes. It is not under the daemon's data dir, compared by the data
  dir's real path, as `lsof` names files by theirs.
- The path is exactly `<home>/sessions/YYYY/MM/DD/rollout-*.jsonl` (four digits, two, two), and the home is five
  levels up. It is never found by searching for the first `sessions`.
- The home is an existing directory owned by the daemon's uid (stat).
- It is not temporary (Temporary Codex homes, below).

A path that fails a check is dropped, and the path is not logged.

**Where the file goes.** `<home>/skills/dial/SKILL.md`:
- The skill folder is resolved with `realpath(<home>/skills)` when `skills/` exists. A link is followed (an Orca
  profile's `skills/` points at `~/.claude/skills`), and its target must be a directory owned by this user.
- Homes are deduplicated by that resolved skills folder, so `~/.claude` and every profile linked to it is one write.
- When `skills/` does not exist it is made (0700), only once the list has room for it.
- The resolved folder must be `listable` before anything is written into it, so no file is written that a list would
  drop. One that is not is refused (`shape`).

**The homes list.** `<dataDir>/dial-skill-homes.json` is `{"claude":[…],"codex":[…]}`: the resolved skills folders
the devices service wrote into, so Turn off finds them.
- Its one writer is the devices service. The command only reads it.
- At most 64 per engine. When it is full, a new home gets no skill, and the service logs one line with a count and
  no path. So every file Harness wrote stays in the list.
- Written through a temp file and a rename.
- Each pass drops from the list the homes whose skills folder no longer exists (a throwaway test home, say), so they
  do not fill the 64. One that `stat` cannot reach now (a folder above it shut) stays listed, and is not written.

**Turn on again while the service runs.** Each scan `stat`s `dial-skill.json` and the default Claude home's
`settings.json` once. When either changed, the service reads them again, forgets the homes it handled and refused, and
runs the start pass again. So Turn off then Turn on brings the skill back to every home without a restart, and a plugin
uninstalled through `/plugin` takes it away.

**The race with Turn off.**
- The command writes Off first, then removes.
- The service reads `dial-skill.json` right before each write. After writing a new home and listing it, or writing a
  listed folder again (at a start pass or a scan), it reads the file again. If the engine is Off by then, it removes
  what it just wrote.
- So a skill left by a write in flight goes at the service's next check at the latest.
- A listing that cannot be saved takes out only a skill that write put there: one already there may be the command's,
  which its own Turn off finds.

**Bounds.** The service keeps a set of the rollout homes it handled in this run (at most 64, like the list; full, it
handles no new one), and one of those it refused for a reason the next scan would meet again (no skills folder, a full
list, a write or a save that failed; at most 64), both forgotten when the stamp changes. So a scan every 60 s costs a
set lookup per owner and no file work once a home is done or refused. A home is handled once it is listed. One write
or check per new home. No new timer.

## Temporary Codex homes (2026-11-30)

Amends "Where it is written" (the maintainer, 2026-11-30: the daemon stops setting up temporary Codex homes; real homes
and Orca's stay as they are). Where the two differ, this section wins.

**Why.** The open scan takes the home of every Codex whose rollout it sees open, so a test's or a tool's throwaway home
was set up like the person's. Writing one skill file there was the choice above. Since Part 7 of
[Needs you, right](2026-11-26-needs-you-right-design.md) the same list of homes also runs `codex plugin` in each, ends
it with SIGKILL after 60 s, and writes `config.toml` and hook trust there. On 2026-11-30 that reached an eval's homes,
which must stay exactly as the eval made them. The maintainer's own computer had four such homes in its record: all
four under the system's temporary folders.

**What is temporary.** A home the scan found, by where it is and nothing else: its real path is one of these roots, or
under one, whole segments compared, ignoring case on macOS.

| | Roots, each by its real path |
|---|---|
| macOS | `/private/tmp`, `/private/var/tmp`, `/private/var/folders`, the daemon's `os.tmpdir()` |
| Linux | `/tmp`, `/var/tmp`, `/dev/shm`, the daemon's `os.tmpdir()` |

On Windows the scan gives no home today (`rolloutHome` reads a `/` path and Windows' rollouts are `C:\…`), so there is
no Windows root. Whoever makes the scan give one adds the Windows roots in the same change.

- A root that is the person's home folder, or holds it, is not a root: a `TMPDIR` set to the home folder, or an account
  whose home is under `/tmp` (a container, the end-to-end suite), would make every home temporary.
- A root that does not resolve is left out. The roots are worked out once a process start.
- Only a home the scan found can be temporary. The default home, the adopted ones and Orca's never are, wherever they
  are: the person or Orca chose them. A home reached both ways is theirs.
- Not used, and why: an `auth.json` there (Harness does not look at a login, and a throwaway home can link to the real
  one); the home's age (a new home is new on its first day, and a test home can live a week); a name with `tmp` or
  `test` in it (a person's project can be called that); another process's environment (the hard rule above).

**What a temporary home gets.** Nothing: no skill, no skills folder, no plugin, no `codex` run, no trust record, no
place in the record, and none of the 64 places this run keeps for handled and refused homes. The order in a scan: the
path's shape; a home already handled or refused, or no place left; then temporary, before `ownDirectory` or anything
else in the home is read. A home that is plainly under a root costs a string comparison; only another is resolved to its
real path first. `lsof` names a real path, so a home already under a root needs no resolving to be judged. The homes
that are the person's own are resolved at a scan's first temporary home, once a scan.

**Temporary homes already recorded.** Not brought current any more, and not set up again after a CLI update. The record
holds skills folders, so a recorded one is judged by its parent folder: it is left so when that folder is temporary and
no default, adopted or Orca home's skills folder is the same one (a real `~/.codex/skills` can be a link into a temporary
folder: it stays the person's). Nothing is taken out: `disable` still removes what Harness put there, and a home that is
gone leaves the record's `homes` as today; its plugin version leaves with the pass that serves the home, so a temporary
one's stays, until a full record drops the homes that are gone. No cleanup pass and no migration.

**The command is the exception.** `harness device … enable` is the person's own act: it still writes the recorded
skills folders again and runs `codex plugin` in the recorded homes, temporary ones included.

**Claude Code.** No rule of its own, and none is added: it gets no home from the scan (above). Its homes are the
default, the adopted and Orca's, and one the person names with `harness device claude enable`. A test holds that the
scan gives Claude Code no home.

**Not changed.** The scan itself, so a Codex in a temporary home is still listed and shown on the dial; its hooks, where
its home has any; the default home's setup after a CLI update, which still runs `codex plugin` there (whether ending
that with SIGKILL can harm a login is a separate question, not answered here).

**Measure.** `[device] dial setup · codex · skipped · temporary` in the log, once a process, with no path, by a scan. It joins
no tally: `skipped` is not a counted result. No new count
leaves the computer. After the release, on a computer where a Codex ran in a temporary home with a dial attached for
three scans: `dial-setup.json` gains no path under a root, and that home's files are the ones its owner made. Two field
counts may move on the release day and are not compared across it: `dial_hooked_codex_*` (agents whose hooks came from
a temporary home's plugin) and `dial_notice_codex` (agents that read the skill there). How many there are is not known.

**Known limit.** A throwaway home outside these roots (in a checkout, in `~/work`) is set up as before. A person who
keeps a Codex home they care about under a temporary folder gets no dial there, unless it is their default or adopted.

**Tests (red first).** A pure function beside `cable/codexRolloutHome.ts`, given the platform, the roots and the home:
- each root of each platform, the root itself, a child, and a sibling that only shares its first letters
  (`/private/tmpx`); case on macOS; Linux keeps case. Windows has no roots.
- a root that is, or holds, the person's home is dropped; a temporary folder inside the home is not.
- `dialHomeSetup`: a temporary owner writes nothing, makes no `skills/`, is not in `codexHomes()`, does not take one of
  the 64 places, and is said once; the same path as the default, as an adopted and as an Orca home is served; a home
  reached through a link is judged by where it is; a recorded temporary folder is not written by a start pass, and
  `disable` still removes it; a real home's `skills/` linked into a temporary folder is still brought current.
- `dialSetup`: a recorded temporary home at an older version, then scanned, runs no `codex`, which the fake fails on
  (`dialCodexPluginSetup` reads only `homes()`, so its own test could not go red).
- The scan gives Claude Code no home: green from the start, held as a guard.
- End to end (`deviceDialSkill.e2e.ts`): a held rollout in a home under the daemon's `TMPDIR` gets nothing while one
  under its `HOME` in the same scans gets the skill, so the empty one is not a scan that never ran.

**Release.** CLI only, every platform. Devices code alone (on Windows it runs in the core's process): no core file
changes. The commands do not change.

## Windows

The devices listener does not exist on Windows (`devices/listenerPath.ts`), so `harness device notify` always prints
`no dial` there. Claude enable (`supported`) and Codex enable are macOS and Linux only today, and the open scan has no
Windows branch. A skill on Windows would tell the agent to call a command that cannot ring. So on Windows nothing is
written: enable keeps refusing as today, and the devices service writes no skill. A follow-up comes when the listener
reaches Windows.

## The menu-bar app (`device-app/`)

- The first-run offer windows for Claude Code and Codex go. `Screen::Claude` and `Screen::Codex`, their faces in
  `ui/src/screens.ts` (offer, working, failed), their gallery states (`ui/src/gallery.ts`), `Action::TurnOn` and
  `Action::NotNow` (Sign in uses neither; `ui/src/api.ts` too), the `due()` arms and the `first_answers` wait on Claude
  and Codex all go. Sign in's `offer` phase stays. `device-app/AGENTS.md` says four action names, not six.
- `askedClaude` and `askedCodex` leave `Saved`. Old state files still load: `Saved` ignores unknown keys (the
  `a_newer_key_is_ignored` test). A test loads a state file that has both keys.
- Menu, two rows per engine as today:
  - Off: `Claude Code: Off` then **Turn on**, with no "…" since no window opens. **Turn on** runs `harness device claude enable`
    directly, one change at a time as `set_claude` does today.
  - While a change runs: `Claude Code: Turning on…` (or `Turning off…`), with no action row. The fetch can take up
    to a minute.
  - On: `Claude Code: On` then **Turn off**, as today.
  - The same for Codex.
- The Claude Code rows show when `supported` (Claude Code 2.1.287 or later on macOS or Linux), also when the plugin is
  not installed: Off then. `available()` in `model.rs` becomes `supported`. They are absent when not supported.
  Codex keeps showing when Codex is installed.
- An enable or disable that fails: the status row reads `Claude Code: Could not turn on` (or `Codex: Could not turn
  on`, `Could not turn off`), with the action row under it to try again. The runner logs the CLI's reason as today
  (`claude: …`). No window. A new `AppState` field holds it. Every change, failed or not, is followed by a status read,
  and the row clears at the next change.

## Data (the checklist)

- **What is stored:** `dial-skill.json` (two booleans, and the folder paths the command wrote into) and
  `dial-skill-homes.json` (folder paths of the person's own agent homes), in the daemon's data dir, mode 0600. Plus
  the skill file in each home, which is Harness's text, not the person's data.
- **Who reads and writes:** the `harness device` command writes the first file. The devices service writes the
  second. Both run as the person.
- **Synced or sent:** nothing. Neither file leaves the computer. No path goes to a log, a metric, the relay or the
  dial.
- **Retention:** each path stays until Turn off. The command's `homes` keeps only a folder whose removal failed. The
  devices service empties the list at its next moment that sees Off.
- **Deletion:** Turn off removes every skill file Harness wrote (the command), and the service then empties the list.
  Uninstalling Harness leaves the data dir as today.
- **Access:** local files of the person's own account. A path from outside text is checked before use (A home from a
  path).

## Measures

One log line per devices-service pass that changed or failed something: `dial skill: claude wrote 2 removed 0 failed 0,
codex wrote 1 removed 0 failed 0`. `failed` counts the writes, removals and list saves that failed. Counts only: no
path and no home name. One line when a path is refused, with the reason (`shape`, `owner`, `missing`, `unreadable`), no
path. One line when the list is full, with the count. The command logs nothing new, and prints errors as today.

## Docs to change

- `docs/plans/2026-11-13-device-menubar-design.md`: Goal 3, the four screens, the Claude Code voice section, the Menu
  table, Window and UI, the State file and Testing.
- `desktop/design/desktop-design-system.md`, Harness Device. The gallery is `device-app/ui/gallery.html`, built from
  `ui/src/gallery.ts`.
- `device-app/AGENTS.md` (the offers and the screens), `docs/cli.md` (`harness device claude/codex enable` now write the
  skill into the default home, and the devices service writes it into other homes).
- `cli/src/deviceClaude/command.ts` `DEVICE_USAGE`.
- `docs/plans/2026-11-16-dial-agent-notify-design.md`, Release order: one line saying the second pull request was
  replaced by this design.

## Testing (red first)

- `dialSkill`:
  - writes into an empty home, 0700/0600.
  - writes over ours with older bytes.
  - leaves the person's file (no marker, a link, a FIFO, over 4 KiB) untouched.
  - removes only ours.
  - removes the empty `dial` folder and keeps `skills/`.
  - a write that fails takes out the `dial` folder it made; a file another remover took first is `none`.
  - a folder `stat` cannot reach is `unreadable`, not `missing`.
  - `claudePluginState`: `on`, `off` and `unknown`, a FIFO read without a wait.
- Codex home from a rollout path:
  - Accepted: the `sessions/YYYY/MM/DD` shape, with the fixed levels, from a terminal owner or an `app-server` owner.
    A home path that itself holds a `sessions` folder name still resolves right.
  - Rejected: a relative path, `..`, a control character past ASCII (U+0085), the wrong shape (`archived_sessions/`
    included), a home owned by another user, a path under the data dir (by its real path too), and an owner that is a
    Harness one or placed from arguments.
  - A listed home whose skills folder is gone is dropped from the list.
  - A changed `dial-skill.json` makes the next scan run the start pass again.
- Where the file goes: a linked `skills/` is followed, and a profile linked to `~/.claude/skills` dedupes to one write.
- On and off:
  - `dial-skill.json` is read and written.
  - Claude On needs the strict plugin entry. A missing file falls back to that entry for Claude and to Off for Codex.
  - A plugin entry gone reads Off.
- The command:
  - Claude enable writes the skill into a throwaway `CLAUDE_CONFIG_DIR` and sets On.
  - Enable over a person's skill sets On, skips that home and exits 0.
  - Disable writes Off first, then removes from the default home and every listed home, and keeps a person's skill.
  - Enable records the folder it wrote; a disable run with another home removes it. A home no record could hold gets
    no skill.
  - Disable keeps the skill in a folder the other engine shares while it is On.
  - A failing step still runs the rest.
  - The same for Codex.
- The devices service, with throwaway homes and a fake scan:
  - At start it writes the default, adopted and listed homes.
  - A Codex owner in a new `CODEX_HOME` gets the skill, and its home is listed.
  - Off at a moment removes the listed ones and empties the list.
  - The race: Off set between write and recheck removes the new one.
  - A known home, and a refused one, costs no file work on the next scan.
  - A full list writes no new home, and makes no empty `skills/`.
  - A folder both engines share keeps the skill until both are Off.
  - Off removes ours from the default home and the command's `homes` too; a `/plugin` uninstall is seen at the next
    scan.
  - The race: Off set while a listed folder is written again removes it.
  - A listed folder `stat` cannot reach stays listed.
  - A failed write, removal or save is counted.
- Windows: enable refuses and the service writes nothing (platform injected).
- The menu-bar app (Rust unit tests and UI tests):
  - no offer screen at first run.
  - Turn on in the menu emits the enable effect with no window, and the row reads Turning on… until it ends.
  - The Claude row shows when supported and not installed.
  - "Turn on" has no "…".
  - A failed enable shows the row's error.
  - A state file with `askedClaude`/`askedCodex` loads.
- End to end (Verification in the plan): on this Mac, with throwaway homes only and never the person's real
  `~/.claude`, `~/.codex`, live daemon or Harness.app:
  - a running Claude Code in a throwaway `CLAUDE_CONFIG_DIR`, and a running Codex in a throwaway `CODEX_HOME`, list
    the `dial` skill after the write, with the marker line present.
  - Turn off removes it.

## Known gaps

- A Claude Code config dir that is neither `~/.claude`, nor adopted in `engine-homes.json`, nor linked to
  `~/.claude/skills` (as Orca's profiles are) gets no skill. Finding it would mean reading the process's environment,
  which the hard rule forbids.
- A Codex home is learned only once a session there has an open rollout during a scan while a dial is attached.
- A person's own copy of the skill that keeps Harness's marker line reads as Harness's and is written over.
- Homes are learned only while the devices service runs. On macOS and Linux that is while a dial or a paired Wi-Fi
  device is present, which is when the skill matters.
- Windows: no skill until the devices listener reaches Windows.
