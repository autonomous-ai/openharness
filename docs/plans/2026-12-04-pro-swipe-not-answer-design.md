# A Harness Pro swipe is not a tap

Date: 2026-12-04. Branch: `fix/pro-swipe-not-answer`. Components: Harness Pro firmware, CLI (devices process).
Backlog: Ken, 2026-11-30.

## Problem

The Pro says `agent.open` for a sideways swipe between agents (`pod_nav.c` `step`, from `pod_glue.c` alone), and the same
frame, with no reason and no row `id`, for a tap on an agent's row (`POD_A_OPEN_AGENT`), a Home tab card
(`POD_A_ENTER_TAB`), an Inbox entry (`POD_A_OPEN_NOTIF`), a pet on the Working card (`POD_A_FOLLOW`) and a card's name over
the agent's own screen (`pod_glue.c` `POD_A_NEED_OPEN`, its `""` row). The daemon cannot tell them apart
and takes every one as a person's tap (`cableHost.ts` `openAgent` → `wiring.tapped`), so each swipe:

- counts dial use a second time (the swipe's `turned` already counts it, as the round dial's swipe does);
- marks every wait of the agent swiped to as handled on the dial (`dialUsage.ts` `tapped`), so a later answer elsewhere is
  counted `dial_wait_dial_*`;
- ends the wait of the card the dial shows of that agent as `answered` on the dial (`devices.ts` `tapped`);
- counts a tap's open (`dial_open_*`, `openEnded`);
- for an agent no list holds, ends its notice card (`tappedUnlisted`).

Swiping past an agent that holds a Needs you card is therefore counted as answering it on the dial. #4741 split off the
tap on a Needs you card (it carries the row `id`); the swipe is still mixed with a tap on an agent's row.

## Frame contract

`agent.open` (Pro to daemon) gains one value of its existing optional `reason` field:

```
{"t":"agent.open","agentId":"a1","reason":"swipe"}
```

- `reason: "swipe"`: the person swiped sideways to this agent on its Agent or Recap screen (`POD_A_PREV`, `POD_A_NEXT`).
  Never with a row `id`. Every other `agent.open` the Pro sends is unchanged.
- A frame with `swipe` and a row `id` (the Pro sends none) is a tap on that row: the row wins.
- `reason: "question"` keeps its meaning (a question screen that came up by itself). Any other value still reads as a tap,
  as today.
- The daemon does not pass `swipe` on to the window: its `dial_open` carries no reason for a swipe, as today.
- `devices/harness-pro/docs/cable.md` documents the value beside `agent.open.id` (line 95), and its `members-v1` row
  (line 53), which says an open "with no reason and no row `id`" is the Pro's move, says: with no row `id`, and with no
  reason or `swipe`.

## How the daemon carries it

`swipe` is not an `OpenReason`. The session reads it into a separate flag and keeps `reason` undefined for a swipe, so
every place that reads "no reason" keeps working for it as today: the move (`cableSession.ts` `moved`), the turn to
another app's ring (`appOf`/`pickApp`), and the face move after an outside open (`focusAgent`). `openAgent` takes the
flag as one more argument, `swipe?: boolean`, and for a swipe:

- keeps `taps++`, `brings++` and `endWaiting` (the last open wins; a Desktop tap still waiting ends `desktop_no_window`
  when the swipe is on another app's or another machine's agent, as a swipe ends it today);
- for one of this computer's Harness agents while a tap's Desktop start still waits, takes that wait over: the window
  that comes opens the swiped agent, so the Pro and Desktop show the same one, and the wait counts no end however it
  ends (window, timer, failed start, a later open, the agent leaving), nor does the tap it replaced;
- calls no `tapped`;
- for an agent of another app, opens it through its app as today and toasts a failed open as today, with no `openEnded`;
- for an agent with no machine, logs it as today, with no `tappedUnlisted` and no `openEnded`;
- with no window, starts no Desktop: it logs the open and returns;
- with a window, sends `opened(machineId, agentId)` as today, with no `openEnded`.

## What a swipe does and counts

Exactly what a Pro swipe does today, minus the tap:

| | Today | After |
|---|---|---|
| Move (`desiredFocus`, `turned`, dial use once) | yes | yes |
| Opens the agent (window `dial_open`, another app brought forward, last open wins) | yes | yes |
| `tapped`: dial use again, waits marked on the dial, shown card's wait `answered` | yes | **no** |
| `openEnded`: `dial_open_*` | yes | **no** |
| `tappedUnlisted`: an unlisted agent's card ended | yes | **no** |
| Starts Desktop when no window is open | yes | **no**: nothing to open into; the round dial's swipe never starts it either; it takes over a start a tap made |

A tap (no reason, with or without a row `id`) is unchanged.

## Compatibility

- **New firmware, older CLI:** an older daemon reads `swipe` as a tap (`str('reason') === 'question'`, else none): the
  same counts as today. Nothing breaks.
- **Older firmware, new CLI:** no reason, so a tap, as today.
- No `hello` feature: the value needs no negotiation, as unknown reasons already read as a tap.

## Where

- Firmware: `pod_nav.h` (`pod_out_t` gains `bool swipe`), `pod_nav.c` (`step` sets it on its open), `pro_app.c`
  (`perform` passes it), `pro_cable.c`/`.h` (`bool pro_cable_send_open(const char *agent_id, const char *row_id, bool swipe)`
  writes `"reason":"swipe"`; a swipe with a row id sends nothing and returns false). The stubs of `pro_cable_send_open`
  take the new signature: `test/test_pro_app.py` (two), `test/test_pro_voice_gate.py`, `test/stress_pro_app.c`.
- CLI: `cableSession.ts` (reads `swipe` into the flag), `cableHost.ts` (`openAgent`'s `swipe` argument, above).
- Doc: `devices/harness-pro/docs/cable.md` (lines 53 and 95).

## Tests that fail first

- `cli/src/cable/cableSession.spec.ts`: a Pro's `agent.open` with `reason: "swipe"` of an agent it holds that has a
  shown card: still moves (focus record) and opens, `tapped` and `openEnded` are not called; with no reason, both are (as
  now).
- `cli/src/cable/cableHost.spec.ts`: `openAgent(id, undefined, undefined, true)` calls no `tapped`; of an agent with no
  machine, no `tappedUnlisted` and no `openEnded`; with no window, no `launchDesktop`; of another app's agent, it opens
  through that app with no `openEnded`.
- The session spec's existing `swipe` helper (`cableSession.spec.ts`, `opening({ t: 'agent.open', agentId }, openEnded)`)
  stays as it is: it drives an open with no reason, which is a tap, and an older Pro's swipe. New swipe tests wait on the
  open itself (the outside source's open, or the window's `opened`), not on `openEnded`.
- `devices/harness-pro/firmware/test/test_pro_cable.c`: the swipe open is `{"t":"agent.open","agentId":"a1","reason":"swipe"}`;
  a swipe with a row id sends nothing; a tap's frame is unchanged.
- `devices/harness-pro/firmware/test/test_pod_nav.c`: `POD_A_PREV`/`POD_A_NEXT` give an open with `swipe` set;
  `POD_A_OPEN_AGENT`, `POD_A_ENTER_TAB`, `POD_A_OPEN_NOTIF` and `POD_A_FOLLOW` do not.

Firmware tests run on the host (`cc`); the IDF build is the PM's, from the final head's SHA.

## Known limit

A swipe is still the last open, so it supersedes a tap still opening its agent in another app: that tap's open then
counts no `dial_open_*`, and the swipe counts none either (orchestrator, 2026-12-04).

## Out of scope

- The round dial (it says `focus` for a swipe).
- Whether a tap on an agent's row should count as answering its card (unchanged).
