# Harness Device plugin for Orca

Shows the Harness dial's state inside Orca: whether a dial is attached, and which agent it shows.

## What it does

A panel, "Harness Device", in Orca's right sidebar shows one state at a time:

- "Dial attached." while a dial is attached and shows no agent.
- The agent's name while it shows one, with the app it runs in on a second line ("Orca", "Claude", "Harness", …).
- "Dial unplugged." while no dial is attached.
- "Harness isn't running." while the Harness daemon is not running.
- "Harness isn't installed." and a **Get Harness** button, which opens `https://harness.autonomous.ai/desktop`, when
  there is no Harness CLI.
- "Open in another Orca." while another Orca on this account shows the dial.

A status bar item shows `Dial`, or the agent's name, while a dial is attached, and nothing otherwise. The panel and the
item change as the dial moves, with no refresh.

While Orca is in front, a swipe on the dial stays among the agents of the worktree on screen, unless you picked Orca on
a Harness Pro: then a swipe there goes through every Orca agent until another app comes forward.

## What it never does

- It types nothing, starts no agent and moves no dial.
- Nothing leaves the computer, and nothing is kept. From the Harness daemon on this computer it reads only whether a
  dial is attached and the name and app of the agent it shows. From Orca it reads only the focused worktree's terminal
  ids and Orca's id of that worktree, and sends those ids to the Harness daemon on this computer: no name, title or
  branch. Orca's id of a worktree with no identity holds the worktree's folder. Neither is logged.

## Install

Harness sets this plugin up for you once a dial has attached on this computer and Orca runs, and keeps it current as
Harness updates. Harness approves the plugin in Orca for you: its own worker process and read-only access to your
workspaces. Remove it in Orca, or run `harness device orca disable`, and Harness will not install it again;
`harness device orca enable` brings it back. An update that asks for more access is not approved.

It needs Orca 1.4.248 or later, on macOS, Linux or Windows.

## The access Orca asks for

Its worker is a Node process with your own access, which Harness approves for you at install; Orca lists it with the
plugin's access. It uses that to run `harness device orca link` (`~/.local/bin/harness`, then `harness` on `PATH`) and
to talk to one local socket, the one that command names. While no dial is attached, it watches the folder that holds
that socket (the Harness daemon's data folder) for the socket to appear.

On Windows it runs `%USERPROFILE%\.harness\bin\harness.exe`, then `harness` on `PATH`, and talks to one local pipe,
the one that command names, with the token it prints: each request proves the token, and an answer that does not prove
it back is dropped unread. The token is never logged or kept. While no dial is attached, it watches the Harness
daemon's data folder for `devices.json` to appear.

It declares one capability, `workspace:read`, which Orca words as "Read your projects and workspaces (names, branches,
paths and agent status) and the terminals in them, and get notified when they change". It uses only the focused
worktree's terminal ids and Orca's id of it.
