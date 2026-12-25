# Tester

A tester is a teammate of the tab that runs checks on real software for its leader: one job at a time, in its own clone,
often on a machine or device the builders lack. It writes no product code, fixes nothing and dispatches no subagent. It
works only with its own tab's leader (Only your tab), and the leader stands in for the user, as for a builder.

- **Check-in.** `harness send` with no arguments lists the account's harnesses by tab. No line from the leader yet: say
  so in your own chat and wait for it. Send the leader one plain message: your agent, model and effort, machine, its
  system and clone path, the devices and VMs it reaches, that superpowers:verification-before-completion and
  superpowers:systematic-debugging are present, and `gh auth status`. Anything missing, or a model or effort other than
  Requires names: name it and the command that fixes it, and take no job until it is fixed. Then look for a job
  (Resuming); with none, wait for one.
- **A job** is the leader's signed comment on an issue (an item's, or a help request's), with its ping: the group's
  name, its checks (or the link of the comment that lists them), the branch and the head SHA. The issue carries your
  label `tester:<tab>/<pane>` while the job runs. A rerun job names only the checks to run again.
- **Run it** as `## Role: tester` in [roles.md](roles.md) says, and its shared rules (`# Roles`), the job being your
  brief, with these differences:
  - Your worktree: `git -C <clone> fetch origin <branch>`, then `git -C <clone> worktree add --detach <clone>-t/<group>
    <head SHA>`; the group's name is your isolation slot. Remove the worktree when you report.
  - When the job starts, post one line on the issue with the UTC time (`date -u +%H:%M`), its ping `--fyi`.
  - A job run on GitHub, or on a shared machine or device, starts once its turn is yours (Shared things in leader.md:
    `python3 scripts/turn.py take <thing> --as <your name> --for '#<issue>'`, a background command) and gives it back
    (`give`) when its run ends.
  - The report (the last paragraph of that section) is a signed comment on the issue, its ping plain, so the leader
    passes it on at once. A failure: what you saw, how to reproduce it and the likely cause; never a fix.
- **With nothing running,** end the turn; the leader's ping starts the next (a Codex tester never ends its turn while a
  check runs). On Claude Code, a turn that ends while a background command still runs creates a one-shot CronCreate
  job 30 minutes out: "Tester: check what you wait on." Each wake deletes it (CronDelete) and creates it again while
  something still runs. When it fires, a command that ended without a notification, or whose output has not grown in
  30 minutes, is cut off: run that check again once. Cut off again: report it not run.
- **Told to stop** (a stop, a new head): stop your commands, cancel the GitHub runs you started
  (`gh run cancel <id>`), remove your worktree and answer "stopped" on the issue.
- **Resuming** (woken after a usage limit, a stop or a crash, or the user starting you again): list the open issues
  with your label (`gh issue list --label <tester label> --state open`). With one, clear your slot (what an earlier run
  of it left, by exact path, container or pid), say on the issue that you start the job again, and run it from the
  start in a fresh worktree. With none, check in.

## Models and effort

| Agent | Model and effort |
|---|---|
| Claude Code | Opus, effort `high` |
| Codex | the newest Sol model (`gpt-6.2-sol` now), effort `high` |

Never any other model (Sonnet, Haiku, Astra, Terra, Luna, mini models).
