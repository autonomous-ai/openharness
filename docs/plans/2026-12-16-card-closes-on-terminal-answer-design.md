# An outside agent's permission card clears when its approved command starts

Issue #5548. Builder04, tab Leader. The leader's pick (2026-12-16, A, kept tight): while an outside agent waits on a
prompt its hook told of, the approved command's own process clears the card, matched exactly, read locally and never
logged.

## Why

A permission card on the dial must go when the person answers the prompt in the terminal. Two cases already work. In a
Harness pane, Claude Code or Codex, the screen watcher closes the card once the dialog leaves the pane
(`core/questions.ts` `onQuestionGone`, sent to every client). For an agent outside a pane, only a hook or the
transcript can move the card, and neither does at the approval:

- **Claude Code 2.1.348** (captured 2026-12-16 with a throwaway home, a fake key and a local mock):
  - The prompt opened at 03:48:31 and was approved in the terminal at 03:48:37.
  - The transcript stayed at 94423 bytes and 26 lines until 03:49:17, when the 40 s command ended and its result was
    written.
  - No hook comes between the approval and the tool's end.
- **Codex** (source, 0.177.4): the rollout persists neither `ExecApprovalRequest` nor `ExecCommandBegin` (both
  "transient, non-durable", `codex-rs/rollout/src/policy.rs`). Nothing is written until the call's output.

So the card stays for the whole approved command, which can run for minutes. During that time the dial says "needs
you" for an agent that is working.

## Goals

- While an outside Claude Code or Codex session waits on a permission prompt its hook told of, the approved command's
  start clears the card within one 3 s check, on every client that shows it (dial, phone, Desktop), as the transcript
  clears it today.
- Each pane case and each outside case is recorded by a test.
- A count by kind of how each outside wait was cleared: by the command's process or by the transcript.

## Non-goals

- No change in a Harness pane: its screen watcher already closes the card at the answer.
- No change for prompts other than a shell command (Edit, Write, `apply_patch`, MCP tools, web fetch). They write
  their result at once, and the transcript check clears them within 3 s.
- No reading of terminal input or titles. Outside agents run in terminals Harness does not own, and the
  issue rules out titles.
- No new hook, no change to the engines' settings, and no change to how a prompt is answered.

## Anti-goals

The change fails, even if it works, when:
- a card clears while its prompt still waits: a child that is not the approved command (Claude Code starts
  `caffeinate -i -t 300` as the prompt opens), a denied prompt, or another session's process;
- a command line, a summary or any part of one reaches a log, a measure, a frame or GitHub;
- processes are read when no hook-told wait is open, or the read grows with the number of sessions rather than with the
  open waits;
- the core gains a rule or a field for it.

## Constraints

- **Devices process only** (`cli/src/cable/hosts/observed.ts`, the observed source). The core hands outside-agent
  events on and keeps nothing (`core/observedHook.ts`); this change adds nothing there.
- **The match is exact against what the hook already sends.** The plugin's hook posts the prompt's one-line summary
  (`lib/askedSummary.ts` `askedSummary`, which the hook client and the devices share: for Bash, the command's first line
  with text, its keys masked, cut to 200 bytes). The daemon takes the command out of the child's command line by the
  engine's own wrapper form, computes the same summary from it, and compares the two for equality. No new field crosses
  the core.
- **Only a whole summary can clear by process** (Builder04's call, from the anti-goal). A summary is the whole command
  only when the command is one line, holds no masked key and was not cut. A summary that ends in ` …` (more lines), holds
  a mask, or reaches the 200-byte cut stands for more than one command, so its wait stays with the transcript. Then
  equal summaries mean equal commands. This also keeps multi-line commands away from the process table's rows, which
  `ps` splits at a newline (`lib/processTable.ts`).
  A summary of 197 bytes or more counts as possibly cut (a cut one is always 197 to 200 bytes), so a whole command of
  that length also stays with the transcript (Builder04's call).
- **Only an agent in a process of its own** (Builder04's call). A session whose process serves other live sessions
  too (a Codex app-server or a host that runs several, as the observed source's `servedBy` says, or any two live
  sessions on one pid) cannot tell its children from another session's, so its wait stays with the transcript.
- **The wrapper forms come from captures, per engine and platform.** Claude Code on macOS (captured, 2.1.348; the shell
  is the person's own, here zsh):
  `<shell> -c source <snapshot> … && eval '<command, with each ' written '\''>' < /dev/null && pwd -P >| <tmp>/claude-<hex>-cwd`.
  It is a direct child of the `claude` process, started about 1 s after the approval. Codex on macOS (captured on a
  second Mac, 0.175.0, `exec_command` approved with escalation): `/bin/zsh -c <the command, as is>`, a direct child of
  the `codex` process, 1 s after the approval; nothing is started while the prompt waits. Codex's `exec_command` yields
  its output after about 10 s while the command runs on, so its rollout grows then (04:00:01, 10 s after the approval
  at 03:59:51): the process clears its card about 8 s sooner, and Claude Code's for the whole command. Linux (UTM
  Ubuntu 26.04 arm64, Claude Code 2.1.348 and Codex 0.175.0, the person's shell bash): Claude Code
  `/bin/bash -c source <snapshot> … && eval '<command>' < /dev/null && pwd -P >| /tmp/claude-<hex>-cwd` (its wrapper
  holds other `'eval'` words before the end, so the parser anchors on the tail), Codex `/bin/bash -c <command, as is>`;
  each a direct child, 1 s after the approval, nothing started while waiting. The shell is the person's login shell on
  both engines (zsh on these Macs, bash on the VM), so the parsers accept `bash` and `zsh` by name. Windows (Windows 11
  ARM64 VM; Claude Code 2.1.348 native, Codex 0.175.0; nothing while waiting for either):
  - Claude Code **without Git Bash** (its default there) offers a `PowerShell` tool, not `Bash`, and starts
    `cmd.exe /d /s /c "chcp 65001 & powershell.exe … -Command "$__claudeCodeScript = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT; … Invoke-Expression …" > <TEMP>\claude\…\tasks\<id>.output"`:
    the command travels only in an environment variable, never on a command line. No exact match is possible, so a
    `PowerShell` prompt stays with the transcript.
  - Claude Code **with Git Bash** (`Bash` tool): `<git>\bin\bash.exe -c "source <snapshot> … && export TEMP=… TMP=… && … && _cc_keep=… && { eval '<command, each ' as '"'"'>' < /dev/null; } && { case ${PWD-} in … pwd -PW … >| …/claude-<hex>-cwd || pwd -P >| …/claude-<hex>-cwd; }"`,
    a direct child of `claude.exe` about 0.05 s after the approval; the Windows command line escapes each `"` as `\"`,
    so the parser reads the argument list the PTY host already gives on Windows (`nativeArgv`, split by Windows' own
    rules), then its `-c` argument; a row without that list matches nothing. Git's launcher
    starts the real `usr\bin\bash.exe` and a fork with the same `-c` string: the direct child alone is matched.
  - Codex: `powershell.exe -Command "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}<LF><command, as is>"`,
    a direct child of `codex.exe` at the approval (its Windows sandbox off, the default here). Codex in its Windows
    sandbox (`[windows] sandbox`) was not captured and stays with the transcript.

  A platform, engine or tool whose form has not been captured keeps today's transcript-only behavior.
- **Bounded.** The process table is read once per 3 s check, and only while at least one outside entry waits on a
  hook-told shell prompt. Only that entry's direct children are looked at (every capture's command is a direct child),
  and a child counts only when its reported start is at or after the prompt (`row.started >= since`). `ps` reports a
  start rounded down to its second on macOS and up to about a second earlier on Linux, so an approval whose command
  starts within about 1 s (macOS) or 2 s (Linux) of the prompt is passed over and its card closes by the transcript, as
  before. Windows starts are to the millisecond. The table read uses what the observed source already uses
  (`lib/sessionSearch/externals/support.ts` `listProcesses`: pid, ppid, args, started, on macOS, Linux and Windows,
  plus the Windows argument list the PTY host gives, which `listProcesses` keeps on its own return type).

## Approaches

- **A, chosen: the approved command's process.** It is exact where captured, costs one table read per check while a
  wait is open, and needs no hook or engine change.
- **B: no code.** Record that an outside card stays until the approved tool ends. Rejected: the dial says "needs you"
  for minutes while the agent works.
- **C: inferring the answer from terminal input.** Not open to Harness for outside agents, whose terminals
  it does not own.

## The design

### The observed source (`cli/src/cable/hosts/observed.ts`)

- `asked()` also keeps the prompt's tool (`entry.askedTool`) beside its summary (`entry.asked`). `clearAsked()` drops
  both.
- In `checkOnce`, before the transcript pass:
  - Take the entries that are `needs-you` and have `asked` set, with all of these:
    - `askedTool` is `Bash` (Claude Code's tool; `deviceClaude/codexAsked.ts` sends Codex's shell prompt as `Bash` too;
      Claude Code's Windows `PowerShell` tool is not matched, above);
    - the summary is whole (Constraints);
    - it was asked while no other prompt of its session waited (`entry.askedOverOpen` unset): parallel subagents can
      hold two open, the entry keeps only the newer, and the person may answer either first;
      a prompt asked within one 3 s check of an earlier one (even one already answered) clears by its transcript
      alone, since nothing on record tells whether the earlier was answered;
    - the engine and platform have a captured form;
    - the `pid` is known and serves no other live session (`servedBy`, and no second live entry on that pid).
  - With none, nothing is read.
  - Otherwise, read the process table once and take each entry's direct children whose reported start is at or after the
    prompt.
  - For each, the engine's parser takes the command out of its args, or gives nothing when the form does not match.
  - A command whose summary equals `entry.asked` clears the wait as the transcript does: the state becomes `working`,
    `lastActivityAt` is now, and `emit()` runs. The clearing is marked as by process.
- The parsers live in their own small file, one function per engine and platform form, pure and unit-tested. Each one
  takes the process row (its command line; on Windows the host's argument list) and returns the command or null.
- A failed table read clears nothing and logs nothing new. The transcript check still runs.
- Logging: the existing fixed line `[observed] waiting prompt · cleared` is kept. A fixed variant may say
  `· by process`, never the command, summary or pid.

### Measures

- Two counts, by kind only, of what moved an outside wait from needs-you to working in the 3 s check:
  `dial_wait_cleared_process` (the command's process) and `dial_wait_cleared_transcript` (the transcript grew).
  A wait ended by a hook (turn start, turn error, Codex's interrupt, session end) or by the agent leaving is in neither:
  the existing `dial_wait_*` counts keep counting every end as today (Builder04's call). Their share says how often the
  process clears a card the transcript would have held.
- The names are added to the backend's dial usage list (`backend/src/types/dialUsage.ts`) and to the CLI's.
- No id, command or session goes into either count.

## Tests that fail first

- `observed.spec.ts`: an outside Claude Code session asks for Bash. A child process started after the prompt, with the
  captured wrapper and the same command, clears the wait within one check, while the transcript does not grow. Red
  today, as the card waits for the transcript.
- The same session, each kept waiting (no clear):
  - a child that is not the command (`caffeinate -i -t 300`);
  - a wrapper holding another command;
  - a child started before the prompt;
  - another session's child;
  - a denied prompt, which starts no child;
  - a non-shell tool.
- No table read while no hook-told shell wait is open; one read per check however many entries wait.
- The parser per captured form, with quotes (`'\''`) and a command at the 200-byte edge.
- The Windows parsers: the command line split by the Windows rules (`\"` inside a quoted argument), Claude Code's Git
  Bash form (`'"'"'` for each `'`), Codex's `-Command` with its fixed first line and the LF; a Claude Code `PowerShell`
  prompt never clears by process.
- A wait whose summary is not whole (a multi-line command, a masked key, a summary cut at 200 bytes) is not cleared by
  a matching child; the transcript still clears it.
- A session whose process serves another live session is not cleared by a child of that process.
- The pane cases, recorded: `QuestionWatcher` with `permission-claude.txt` and with `permission-codex.txt`. Each is
  announced, then closed once the dialog leaves the pane.
- The two counts, each once per wait end, by kind.

## Design (docs/feature-design-rules.md)

- **What is read:** the command lines of one agent's child processes, on this computer, by the devices process, only
  while that agent waits on a shell prompt its own hook told of.
- **What is stored:** nothing. Each check reads and drops what it read; the entry keeps only a "cleared by process"
  mark until the wait's end is counted.
- **What is exposed:** nothing new. The card goes as it does when the transcript grows, and the counts carry kinds
  only.
- **Limits:** one table read per 3 s check while at least one such wait is open; the direct children of the waiting
  entries only.

## Left to the builder

- A Codex command run in its sandbox (not escalated) may start under another wrapper: only captured forms match; any
  other stays with the transcript.
- Whether the parsers sit with the observed source or under `cable/hosts/` as their own file: the builder's call.
