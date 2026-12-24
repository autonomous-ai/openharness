# Harness Device plugin for Claude Code and Codex

Shows Claude Code's and Codex's waiting prompts on the Harness round dial (a permission ask, a question form and, in
Claude Code, a plan approval), with the agent running in Orca, Ghostty or any terminal on this computer. In Claude Code
it also takes a prompt said at the dial.

## What it does

When Claude Code is about to ask the person to allow a tool call, its `PermissionRequest` hook (`hooks/asked`) tells
the Harness daemon on this computer, and decides nothing. While a dial is attached, the dial shows the agent waiting,
with one line of what it asks: "npm test · answer in Orca". A question form shows its first question (else its header,
else "A question"), and a plan approval the words "Plan ready to approve". Answer the prompt where it is, in the
terminal or the app; the line goes once the agent goes on.

Voice: a prompt said at the dial goes to the session as yours, idle or working. The plugin's mod (`hooks/device.js`)
keeps one request open to the daemon, and the prompt comes back as its answer; Claude Code starts it once its turn is
over. Nothing is kept for later.

The mod also tells the daemon which session the Claude app shows, and the dial turns to it while the app is in front.

On Windows, where a mod reaches no named pipe, the mod runs the Harness CLI instead
(`%USERPROFILE%\.harness\bin\harness.exe`, else `harness` on `PATH`): one `harness device claude inbox` per session
holds that request, and `harness device claude attach` tells which session the app shows. The CLI proves Harness's
tokens in its own process, and the mod is handed no token or other credential. A waiting prompt is the mod's to tell
there too, through `harness device claude asked`: it hears the prompt before the hook, and sets
`HARNESS_DEVICE_MOD_ASKS` for it, so the hook runs nothing.

With no dial attached, no Harness daemon running, or no Harness CLI (`~/.local/bin/harness`, on Windows
`%USERPROFILE%\.harness\bin\harness.exe`, then `harness` on `PATH`), the hook tells nothing, and Claude Code carries
on as it would without the plugin. On Windows Claude Code still starts the hook, in Git Bash, or in PowerShell when
there is none, and the prompt shows once it ends: about 0.5-1 s later in Git Bash, 2-3.5 s in PowerShell (measured on a Windows 11 ARM64 VM). The dial shows
the prompt as soon as the mod has told it. Where an organization manages Claude Code, its hooks pass over the mod: the
hook tells, and a PowerShell slower than the hook's 5 s rings nothing at the dial for that prompt, which still waits in
the session. There, on a busy machine, the prompt can show up to about 4 s later: on Windows `asked` waits up to 4 s
for the daemon (its process check up to 3 s, then 1 s for the post).

## Codex

The same folder is a Codex plugin too (`.codex-plugin/plugin.json`, Codex 0.172.0 or later). Its hooks are in
`hooks/codex.json`: `PermissionRequest`, on every tool, `PreToolUse`, on `request_user_input`, and `PostToolUse`, on
`request_user_input_async`. All three run `harness device codex asked` (off Windows through `hooks/codex-asked`), which
tells the daemon and decides nothing.
Claude Code's `hooks/hooks.json` and its mod stay Claude Code's.

Codex runs these hooks before its own automatic review, and their input does not say whether the person is asked. So
the command reads the turn's setting from the session's rollout (`transcript_path` in the hook's input): backwards from
its end, at most 16 MiB, the `turn_context` line of the hook's turn, and of it only `approvals_reviewer` and
`collaboration_mode.mode`. It reads only a regular file inside the session's Codex home. A permission ask is told when
the reviewer is `user`, a question when the mode is `plan`. Anything else, a file it may not read, or no such line
within the bound tells nothing. Nothing of the rollout is kept or sent. A question Codex queues and keeps working past
(`request_user_input_async`) is told in any mode, with no rollout read, once its response says Codex accepted it. Its
row stays until the turn ends, and comes back once an ask over it is answered: a question queued after it in that turn
keeps the first's row and rings nothing more.

The dial's line: for `Bash`, the command's first line; for `apply_patch`, the first file it adds, updates or deletes;
for `request_user_input`, its first question; for `request_user_input_async`, its first question's title; for any
other tool, the tool's name. In a Harness pane, Harness hears the wait itself, and this one is dropped.

On Windows Codex runs these hooks before its dialog shows, so on a busy machine the dialog can open up to about 4 s
later while `asked` waits for the daemon (see above).

Missed on purpose:

- A command the automatic review hands to the person, and a question in Default mode with Codex's
  `default_mode_request_user_input` on: both ring nothing, as before; a ring at every command the review approves would
  be worse.
- A hook input over 256 KiB, such as a large `apply_patch`: the command reads it to its end and tells nothing.
- Codex's own app tools (`mcp__codex_apps__…`): Codex takes their reviewer from `[apps]` in `config.toml`, over the
  turn's, so the rollout cannot say who reviews them, and they ring nothing.
- An organization's managed requirements for automatic review (`requirements.toml`): the command does not read them and
  goes by the turn's own setting.
- A `request_user_input` Codex refuses with no form (questions that do not parse, none, or one without options): it
  rings nothing. Nor does a `request_user_input_async` Codex did not accept, or whose questions lack a title or options.
- The same ask again: Codex checks a "don't ask again this session" approval after the hook has run, so the dial rings
  only the first ask of a session for the same tool and line, until the session ends. After a plain "Yes", the very
  same command asked again in that session is not rung again. After the Harness devices process restarts, a command
  approved for the session can ring once more.
- Codex waits for the hook before it shows its prompt: about 0.25 s on macOS and 0.5-1.5 s on Windows, where Codex runs
  it through Windows PowerShell. Codex can run a hook in the background (`"async": true`), but then its word can reach
  the dial after the person has answered, and the dial rings for an ask already answered: on Windows, in 4 of 5 turns
  that ended right after the command (#4668). So the hooks stay in the foreground.

## At session start

When a session starts, resumes, is cleared or compacts, the plugin adds one line to its context. Claude Code's:

> The person has a Harness dial. Before you end a turn that leaves them something to decide, answer, do or give, load
> the dial skill and follow it. Not for finished work or progress.

Codex's, as its eval measured it with its skill, `ring-the-dial-when-you-need-the-person`:

> The person has a Harness dial; the skill ring-the-dial-when-you-need-the-person says how to use it. A turn that ends
> leaving them something to decide, answer or do, in any task, code or not, and also when the need turned up mid-work,
> runs once: harness device notify "<the ask first, then why>" --suggest "<your pick>" --waiting (or --proceeding when
> you go on with your pick). Finished work, progress and what the task already settles ring nothing. Anyone near the
> dial can read the line, so it never holds a secret, a token or file content.

Each line names its skill: a Codex home that holds Harness's skill as `dial` alone, such as one whose skills folder is
Claude Code's too, gets Claude Code's line, which names that skill.

In Claude Code it comes from the `SessionStart` hook in `hooks/hooks.json` (`hooks/start`), in Codex from the one in
`hooks/codex.json` (`hooks/codex-start`), which Harness trusts as the plugin's other hooks. Each runs
`harness device claude start` or `harness device codex start`, which prints the line only while Harness's own dial
skill is in that session's home, the plugin is on, `disable` has not removed that engine, and the session's folder is
outside Harness's data folder, where Harness's own one-shots run. It reads no daemon and no network, and decides
nothing. Anything else the launcher prints is dropped. `harness device claude disable` and `harness device codex disable`
take the line away.

## When a turn stops

Each engine's `Stop` hook runs `harness device claude stop` (`hooks/stop`, in `hooks/hooks.json`) or
`harness device codex stop` (`hooks/codex-stop`, in `hooks/codex.json`). It reads the session's id, its folder, the
turn's last answer and whether the stop already continues one. For Codex it also reads the first line of the session's
rollout, only a regular file inside the session's Codex home, to know a headless run.

Not on Windows in this release: there the CLI writes both hooks files without the `Stop` entry, for Claude Code and
Codex (Claude Code's `StopFailure` entry stays, below). The engine waits for the hook at every turn end, and on a
Windows 11 ARM64 VM it added 0.7-1.5 s to each, most of it PowerShell starting and Node loading the CLI. It comes back
with a faster start.

It tells the devices nothing, and the turn ends as it would without Harness, for a headless run (`claude -p`,
`codex exec`, Codex run as another agent's MCP tool), a session in Harness's data folder (Harness's own one-shots), or
an engine whose dial skill is not on.
Every other turn end is reported to the devices on this computer: the engine, the session's id, and whether the answer
asks. The answer asks when its last 400 characters hold a question mark (`?` or `？`) and the stop does not already
continue one. Once a session has reported, the devices wait for its report, at most 6 s, before the dial hears its
turn is done. A session's first stop does not wait.

The devices say yes only when all four hold:

- a dial is attached;
- the dial skill is on (the hook checks it);
- the agent rang no notice in this turn: a notice rung in an earlier turn does not count, and another session's
  message to it starts no new turn;
- the turn is not one the dial's Clarify started (Claude Code alone). That turn is the agent asking its question again,
  so nothing in it rings: `harness device notify` there answers `not needed`, exits 0, writes nothing on stderr and
  gives no id.

On a yes, the hook stops the turn's end and gives the agent this text, as the Stop hook's additional context in Claude
Code and as a block's reason in Codex, whose Stop hook takes no additional context:

> Harness: if your question needs the person, ring their dial with harness device notify, then end your turn. If not, just end your turn.

The agent decides. It is stopped once: no second yes for that agent until the person's next prompt to it (another
session's message does not count), it leaves, or 10 minutes pass. The devices hold the turn's end while it goes on:
until its next stop, or 10 s with no activity, at most 120 s. The hook waits at most 300 ms for the devices' answer; no
answer is a no. On Windows those 300 ms start once the hook has found the devices' process in the process table, which
can take up to 3 s.

What the person sees: one more round of the agent, and in Claude Code a plain "Stop hook says:" line with the text,
not the problem line Claude Code shows for a block.
`harness device claude disable` and `harness device codex disable` take it away.

### A quota stop

Claude Code's hook also runs on `StopFailure`, a turn ended by an API error (`hooks/hooks.json`, the same command;
Claude Code ignores what it prints). On it and on `Stop`, with the same checks as above, a last message that is a
usage-quota stop (`You've hit your weekly limit · resets Dec 17 at 3:50pm (UTC)`: it starts with the quota sentence and
is at most 400 characters) is reported to the devices first, so the dial shows a Needs you row for the agent. The
report holds the engine, the session's id, the limit's kind, a model's name for a model's own limit, and the reset as a
time, nothing else: never the message. A `StopFailure` then ends, with no nudge; a `Stop` goes on as above. An API
error that is not a quota stop, and an answer that only quotes the sentence, report nothing. The devices read a Codex
pane's quota stop from its failed-turn card, so Codex's hook reports none.

On Windows the `StopFailure` entry stays: it runs only on an API error. An install made before gets it at the first
dial pass after the CLI update, which writes the plugin's folder again in place; a session already running keeps the
hooks it loaded. `harness device claude disable` takes it away with the rest.

## Measured hook times

- Codex 0.172.0, hook start to exit, Harness CLI start-up included, median of 5 (#4660): macOS 238-269 ms; a Windows
  11 ARM64 VM 1.49-1.54 s, about 860 ms of it Windows PowerShell 5.1 starting. In the real macOS TUI, Codex's own hook
  log: 243-250 ms; the first ask after a fresh build 1.16 s (cold start). The hook's bound is 5 s.
- Codex on Windows x64, from the model's answer to the approval dialog (#4668): 928-966 ms, about 0.41 s of it
  Harness's own `PermissionRequest` hook in `CODEX_HOME/hooks.json`.
- Claude Code on Windows: the prompt shows about 0.5-1 s later in Git Bash, 2-3.5 s in PowerShell (a Windows 11 ARM64
  VM).

## What it never does

- It never answers a prompt: the dial approves nothing, and each prompt is answered in its own app.
- Nothing leaves the computer: the hook and the mod talk only to the daemon on it, and the dial attached to it. The
  dial sees the tool's name and one line: what a permission ask acts on (a command, a file, a site's host, an MCP
  server and tool), the first question for a form, fixed words for a plan approval, whose plan never leaves the hook.
  The rest stays in the hook. The mod sends only the session's id.
- It adds no other text to a session than that one line and, on a yes at a turn's end, that reason.
- It never logs, keeps or sends the answer: the hook reads its last characters and tells the devices one bit, and of a
  quota stop only its kind, model and reset.

## Install and remove

With a dial plugged in, Harness installs it by itself, once, and keeps it current; removed (with `/plugin` or below), it
stays removed.
`harness device claude enable` installs and turns it on again. To remove it:

```
harness device claude disable
```

It takes effect at once, also in a session already running: the hook and the mod check Claude Code's settings and
Harness's removal before they act, so the dial shows no more prompts and nothing said at it reaches the session.

Codex: with a dial plugged in, Harness sets the plugin up in each Codex home it serves, through Codex's own
`codex plugin`, from `claude-marketplace` in Harness's data folder, which holds the copy this CLI carries. It adds that
folder as the `openharness` marketplace and brings the plugin current after each CLI update. Turned off in Codex, it
stays off. Removed, it stays removed while Harness's record of that home (`dial-setup.json` in Harness's data folder)
holds; an older CLI that rewrites that file drops the record, and the next pass sets the plugin up again.

Codex asks a person to review a plugin's hooks before they first run. Harness writes the records Codex writes on
"Trust" into the home's `config.toml`, only when the installed folder is the copy this CLI carries, and checks that
again at each dial setup pass. A folder that differs, such as one edited by hand, gets no trust from Harness: Codex asks
the person to review it, and Harness logs `untrusted · differs` once.

A Codex home whose `openharness` marketplace is the person's own (added from GitHub, as
[the harness plugin](../harness/README.md) shows, or from anywhere else) gets nothing from Harness, so its Codex waits
outside a pane do not reach the dial.

`harness device codex enable` sets the plugin up again, and `harness device codex disable` removes it where Harness set
it up; the marketplace stays, as Claude Code's plugin comes from it too. A session already running still runs the hook
after `disable`, which then tells nothing.
