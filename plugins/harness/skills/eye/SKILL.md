---
name: eye
description: Harness Eye is a camera and microphone on the person's bench, aimed at the device under test. Use it from an agent in a Harness pane when a check needs eyes or ears on that device, as after a flash, to see its screen or LEDs or hear it, or to show the person a line on the Eye. Not for anything else in the room.
---

# Harness Eye

The Eye is the person's: it shows who asks, and lights its red dot while it looks or listens. Only its wheel turns it
on or off; nothing you run does.

## When to look

After you flash a device, or when a check needs eyes on it: its screen, its LEDs, whether it booted. Look once for each
thing you need to know, not to watch it.

```
harness eye look                         # a photo of the device under test
harness eye listen 5                     # 5 seconds of its sound, 1 to 30
harness eye show "Flashed. Booting now"  # a line on the Eye for the person
```

- An ask takes its turn in line, up to 5 minutes. Status lines go to stderr.
- The last stdout line is the answer: the bare path of a JPEG or a WAV, whole even with spaces. Read the file at once:
  it is deleted within 10 minutes (`deleted in 10 min` on stderr).
- `show` shows printable ASCII, cut at 60 characters, one line every 2 s. `--` ends the flags, for a line that starts
  with a dash: `harness eye show -- "-5 V on the rail"`.

## Exit codes

Each says what to do once. Never ask again in a loop.

- **exit 0, done:** read the file, or your line is on the Eye (`shown`). While the Eye is off it waits there, unseen,
  until the person turns it on.
- **exit 2, usage:** the words were wrong and nothing was sent. Fix them.
- **exit 4, the Eye could not:** the line says why.
  - `The Eye is off. Ask a person to turn it on.` Off is the person's: tell them, and do not ask again until they say
    it is on.
  - Too dark, nothing in view, blurry or lens covered: put what you need on the Eye, as
    `harness eye show "Need light on the device"`, tell the person, and look once more after they say it is done.
  - `No photo came through. Ask again.` or `No sound came through. Ask again.`: ask once more. The same again: tell
    the person.
- **exit 5, no Eye for you here:** the Eye answers only this computer's own agents, run in the agent's own Harness
  pane, of an engine it can name. Never set TMUX_PANE or HARNESS_PANE yourself.
  - `No Eye on this computer.`, `Update Harness.`, `Run it in a Harness agent.`,
    `The Eye is for this computer's own agents.` or `The Eye can't name this engine.`: tell the person and go on
    without it.
  - `This command names a pane…`: run it once more, with no TMUX_PANE of your own.
  - `Harness could not tell which pane…`: your sandbox refused ps or tmux. Run it once more outside the sandbox.
- **exit 6, busy:** the line is full, or you asked too soon. Wait a minute (2 s after `One line every 2 s.`), then
  try once. Busy again: tell the person and go on without it.

## What you may not do

- Use what the Eye saw or heard for the task at hand only. Never store, copy, forward or upload the file, never put it
  in a commit, pull request, issue or message, and say only what the task needs of the device under test ("the screen
  shows v2.4"), never anything else in view.
- Ask the person for light, aim or anything else only through the Eye's own flow: a `show` line, then your reply.
  Never reach for a light, another camera or a microphone yourself.
- Never try to turn the Eye on, or to look while it is off.
