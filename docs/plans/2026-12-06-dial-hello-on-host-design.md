# Dial hello on host: a replugged dial greets at once and drops its old session on unplug

Owner decision (Diego, 2026-12-06): unplug a dial, plug it back, and it is live again in under 1 s. The host side is
done (#4588, #4624 scan at the OS's plug event; #4580, #4586 push the first list whole). What is left is the firmware:
option A, no host change, no frame or protocol change, no copy change.

## Today

Both firmwares (round dial `devices/harness-device/firmware/main/cable_client.c`, Harness Pro
`devices/harness-pro/firmware/main/cable/pro_cable.c`) run the same loop:

- A hello task greets every 2 s with no session (`HELLO_ALONE_MS`) and every 15 s with one (`HELLO_SESSION_MS`),
  waking every 250 ms to check.
- The reader's tick ends a session only after 15 s with nothing received (`SILENCE_MS`).
- Neither looks at the USB host for the session: the round reads `usb_serial_jtag_is_connected()` for its "open the
  app" hint only; the Pro reads `cable_link_host_present()` for its self re-plug only.

So a replug costs up to 2 s of hello cadence on a dial with no session, and a dial that keeps power across the unplug
(the round's AXP2101 battery) keeps its old session: back within 15 s, the host's 5 s ping refreshes the silence clock,
the dial greets only every 15 s, and the list can take up to 15 s.

## Change

1. **Greet as soon as a host appears.** When the host goes from absent to present (USB start-of-frame packets seen),
   the hello task sends a hello on its next wake (at most 250 ms), then one every 250 ms while there is no session,
   for at most 3 s from the host appearing. After that, or once a `welcome` starts the session, the old cadence holds
   (2 s alone, 15 s in a session).
2. **Drop the link when the host goes.** The reader's tick ends the link (below: the screen holds) once the host has
   been absent on two ticks at least 300 ms apart. The silence rule stays: it clears the screen 15 s after the last
   frame, for an unplugged dial and for a host whose daemon went quiet alike.

### What the person sees: the screen holds, only the link drops

`session_down` does two things today: it ends the link (the session flag, the log framing, a firmware transfer) and it
clears the screen's state. Called at the unplug, the second half would take away more than today's short replug does.
Measured from the code (round `ui/habitat/ui_habitat.c`, Pro `app/pro_app.c`, `pod/`):

- **Round.** `ui_set_connected(false)` closes an open question (its chosen option and typed text), a form, a draft and
  a voice capture, sends the screen to the "Harness" wordmark, clears the Needs you rows (they come back unseen, so read
  cards count as unread again), and forgets the current agent (the refill may land elsewhere).
- **Pro.** `pro_app_link(false)` forgets open questions and busy marks and empties the app ring, so a room opened from
  an app's ring goes to Home and the refill can land on another agent.
- **Today** none of that happens on a replug within 15 s: the daemon already drops its own session when the port closes
  (`cableSession.ts` `onClosed`) and greets the replugged dial as new, pushing lists, Needs you rows and open questions
  again, while the dial's screen stays where it was.

So the unplug splits `session_down` in two:

1. **At the unplug (host gone 300 ms): the link only.** The session flag goes false, so the hello burst runs at the
   replug and the next `welcome` is a new session (it asks for `machines.list` and `agents.list`, the Pro its resync);
   the log goes back to the plain console; a firmware transfer is aborted (it cannot go on, and the daemon offers again
   after the replug); on the round, a half-received pet pack is dropped too (the packs already held stay); the Pro resets its half-received frame and its seq count and restarts its fresh-image session count
   (`fw_confirm_session_down`, below). The screen and everything on it stay as
   they are, the agents and features included.
2. **15 s after the last frame with no new session (today's silence rule): the rest**, exactly as today: the screen's
   state is cleared and the dial shows it is not connected, in today's copy. A new `welcome` before then replaces the
   lists in place, as today's re-greeting does.

A replug within 15 s therefore loses nothing today's replug keeps, and the session comes back from the burst in well
under a second instead of at the next 15 s keepalive. No new display state and no new copy: during the 15 s hold the
screen shows what it showed, as it does today. Two things a person may notice, both as today: a voice capture under way
at the unplug fails on its next write (the Pro says its existing "Recording stopped. Please try again."); a button that
sends while unplugged fails as any send to an absent host does.

### A fresh image's confirmation keeps today's safety (Pro)

The Pro confirms a freshly installed image (`sys/fw_update.c` `fw_confirm_due`) once a frame has painted and either
the image has run 60 s with a cable session up for 30 s without a break, or it has run 180 s (`IDLE_MS`, the
cable-less case). A reset before that rolls back to the previous image; so does a first frame that never paints
(`fw_no_frame`). This branch changes none of that rule. What it guarantees:

- **An unplug never brings a confirmation closer.** The link drop at the unplug calls `fw_confirm_session_down`, so the
  30 s count starts again from the next `welcome`; time spent unplugged, and the session before the unplug, never count
  toward it. Today the count runs on through the unplug until the silence rule ends the session 15 s later, so this is
  stricter than today, never looser. An image that resets in the new session's first 30 s still rolls back.
- **An image that never gets a `welcome` is treated exactly as today.** Its session clock stays at 0, so only the 180 s
  idle rule can confirm it, at the same moment as today; a reset or a dark first frame before then rolls back. The
  hello burst sends greetings and changes no clock.
- **The cost:** a replug inside a fresh image's first 30 s of session delays its confirmation, at most until 180 s of
  uptime. A crash in that extra time rolls back, which is the safe side.

The round dial confirms its image at boot once the cable link starts (`fw_update.c` `fw_confirm_boot`), with no session
rule, so nothing here touches it.

### Measured

Each firmware logs one line when a session starts after a host arrival: `session up <N> ms after host`, N the time
from the host appearing to the `welcome`, with no identifier. A host that appears while a session holds is a blip the
link rode through, not an arrival, so no later session is timed from it. Framed like every log line once the session
is up, it lands in the daemon's dial log, so the under-1-s target can be read from the field rather than only timed by
hand.

One pure pacing function per firmware decides when to greet (`hello_pace_due(state, now, host, session)`), so the
cadence is tested on the host without tasks or a clock; the hello task calls it with the host state it reads itself.
Each firmware keeps its own copy, as with every other cable file: the two share no code.

## Why these numbers

- **250 ms, 3 s.** The host opens the port only after the OS reports the plug (#4624), some hundreds of ms after
  start-of-frame begins, so the first hello may go to a port nobody reads. A 250 ms repeat bounds the wait after the
  port opens to 250 ms; 3 s covers a slow open. 250 ms is the hello task's existing wake, so no new timer. The task
  sleeps one tick past it (251 ticks at 1 kHz), so every wake reads the clock more than 250 ms after the last: an
  exact 250 ms lands a few µs either side of the last read, and an early wake would skip its turn of the burst.
- **Bounded, never a flood.** The burst is at most 13 hellos per host arrival and stops at the first `welcome`. A
  flapping host restarts it, but the rate never exceeds one hello per 250 ms (4 a second), the hello task's wake. The
  daemon answers a hello from a dial it already greeted as a keepalive (cableSession.ts rule 1): a `welcome` and no
  state push.
- **300 ms on unplug.** `usb_serial_jtag_is_connected()` reads "no start-of-frame within about 3 FreeRTOS ticks"
  (IDF 5.5.4 `usb_serial_jtag_connection_monitor.c`), and IDF itself warns a delayed tick can read a live bus as
  absent. Two ticks 300 ms apart keep a blip from ending a session (which aborts a firmware update) while still well
  under the 1 s target. A host that suspends the bus (the computer sleeps) reads as gone too, which is right: nothing
  can be said to it, and waking is a new arrival that greets at once.

## Cases

- **Charge-only cable, wall charger.** No data lines, no start-of-frame: the host never appears, so no burst and no
  session; the 2 s alone cadence is unchanged (its writes time out at 100 ms as today).
- **Host with no daemon.** One 3 s burst per plug, then 2 s as today. The "open the app" hint keeps its 5 s.
- **The host's 5 s ping after a replug.** The old session is already gone at the unplug, so a ping cannot keep it
  alive; the new session starts from the burst's `welcome`, which asks for `machines.list` and `agents.list` as a new
  session does.
- **Pro self re-plug.** It runs only with no session, so dropping the session on host loss never fights it; its
  re-enumeration is a host arrival and greets at once, which is what the re-plug is for.
- **Firmware update in flight at the unplug.** Aborted with the link, where today it fails 10-15 s later; it could not
  continue anyway, and the daemon offers it again after the replug. A voice capture fails on its next write, as today.
- **Plugged into another computer within 15 s.** Its `welcome` starts a new session and its lists replace the old
  ones, as today's re-greeting from another daemon does.
- **Dial with no battery.** It reboots on unplug; at boot the host's first presence is an arrival and greets at once.

## Tests (host C, red first)

- Round: `test/test_cable_session.py` (session_tick with a fake USB host): a host absent on two ticks 300 ms apart
  ends the link and leaves the screen's state (no `ui_set_connected(false)`, no rows forgotten); one absent tick, or
  two closer than 300 ms, does not; 15 s after the last frame the rest runs as today; a `welcome` inside the 15 s
  starts a new session (lists asked for) with nothing cleared. A new host-C test for `hello_pace_due`:
  arrival greets at once, every 250 ms for 3 s with no session, 2 s after, 15 s in a session, a session stops the
  burst, a second arrival restarts it.
- Pro: `test/test_pro_cable.c` (pro_cable_tick with `cable_link_host_present` stubbed): the same link, hold and
  silence cases (no `pro_app_link(false)` until the 15 s; a `welcome` inside them does not move the screen); two confirmation
  cases with the recording `fw_confirm_*` hooks: (a) a session, an unplug and a replug: `fw_confirm_session_down` at the
  link drop and `fw_confirm_session_up` at the new `welcome`, so a pure-function check over the hook sequence shows no
  confirmation at 30 s counted across the unplug; (b) host arrivals and the hello burst with no `welcome` ever: no
  `fw_confirm_session_up` is called. The
  stub's default becomes "host present" so existing session tests keep their meaning, and the self re-plug tests set
  it absent where they need it. The same pacing test against the Pro's copy.

No IDF build, flash or serial in this branch: the PM builds the final firmware head of both and the sizes go in the
PR body. OTA release is Diego's.
