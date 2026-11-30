# Harness Pro: a swipe stays in the app the person picked

Date: 2026-11-30. Branch: `fix/pro-app-swipe`. Follows
[tmux and herdr agents on two pages](2026-11-26-dial-mux-host-pages-design.md) (#4649, #4655) and
[Orca's ring is the worktree on screen](2026-11-18-dial-orca-tab-scope-design.md) (#4434).

## Diego's report (2026-11-30, Pro firmware 0.1.16, CLI 0.7.3)

1. Swiping between agents inside an app's page, the Pro jumps back to the app picker (herdr: 3 sessions in Herdr, 2 in a
   herdr terminal inside another app).
2. Orca's card says 4 sessions; inside, only one ("harness") shows and it cannot be swiped.
3. tmux does what herdr does: 2 sessions, in two terminal apps.

## Causes (from `harness.log` and the Pro's own log, fixed words and counts)

| Time (UTC+7) | Lines | What it was |
|---|---|---|
| 10:13:23.9 | `picker`, `switched · pick`, `agents → 2`, `bring · ok` | tmux picked, its first agent's room opens |
| 10:13:26.2 | `switched · notice`, `agents → 5` | a swipe turned the page to the agent's terminal app; the Pro closed the room |
| 10:13:27.6 to 33.5 | a pick at 27.6, 29.9 and 33.5, a `switched · notice` at 28.9 and 33.2 | Diego picks tmux again, the next swipe turns it again |
| 10:13:26.2, 30.9 | Pro `agents: 4` after `agents → 5`, `agents: 1` after `agents → 2`; `seq_gaps` 11 → 14, then a resync | a lost frame: the Pro took a list with a row missing |
| 10:03:35.4 | `agents split · 0 kept · 2 in ring`, Pro `agents: 0`, `agents: 2` 1.3 s later | a pick's ring sent in two steps |
| 10:04:17.4 | `switched · pick`, `agents → 4` | Orca picked: its ring is every Orca agent |
| 10:04:18.8 | Orca settles in front, `agents → 1 of 1` | the ring becomes the agents of the worktree on Orca's screen |

- **A. A swipe is taken for a notice (bugs 1 and 3).** The round dial says `focus` on a swipe and `agent.open` on a tapped
  notice. The Pro says `agent.open` for both (`pod_nav.c step`, `pro_app.c perform`). On `agent.open`,
  `cableSession` turns the dial to `appOf(agent)`, which #4649 made the agent's *terminal app's* page. Before #4649 an
  agent had one page, so this did nothing on a swipe. Now every swipe on tmux's or herdr's page onto an agent that has a
  terminal app turns the page, `app_shown` changes, the room's ring is empty and `pod_nav_sync` closes the room to Home.
- **B. A list with a lost row closes the room (bugs 1 and 3, less often).** The Pro's USB link loses a frame now and
  then (known, `docs/cable.md` §7). `handle_agents_end` installs the list even when an `agent` frame of it was lost. If
  the lost row is the open room's agent, the room closes. The resync that repairs the list comes after. It can also be
  dropped: both sides allow one per 2 s, on two clocks.
- **C. The Pro waits out a split it does not need.** A ring that would overflow the round dial's 16 tiles goes in two
  steps. The Pro replaces its whole list at `agents.end` and holds 32, so for it step 1 only empties the ring for more
  than a second after a pick. A touch in that time ends the pick's wait (`landing`) and the Pro stays on the picker.
- **D. A failed open leaves the record behind.** On a swipe to an agent whose open fails or is superseded, the session's
  `desiredFocus` stays on the agent before it. Any later list push re-asserts that one, and once 4 s have passed since
  the last touch the Pro moves to it on its own.
- **E. Orca's ring narrows under the pick (bug 2).** The card counts every Orca agent, and the pick lists them all. About
  a second later Orca settles in front and its ring becomes the worktree on screen (Diego's rule of 2026-11-18, for a
  swipe that jumped Orca's window between worktrees). That rule was made for a person working in Orca. It also runs
  when the person picked Orca on the device.
- **F. A row that names another host is never in the Pro's room.** The Pro lists the rows whose `host` is the shown app.
  #4649 set that for nested agents only. An agent in Zellij (host `zellij`, page iTerm2), or on Linux one whose app came
  from its process (host `terminal`), is counted on the card and missing from the room: the same "card says more than
  the room" as bug 2.
- **G. Two quick swipes across two apps (by reading, since #4649).** `dialBrings` opens one window and the first front report
  closes it. Two swipes that bring two apps before either came forward leave the second app's report to the person, and
  its settle turns the page. The Pro's swipes have no 400 ms rest before them, so it meets this more.

## Design

### 1. `agent.open` turns the page only when the agent is not on the page shown (A)

`cableHost.appOf(agentId, opts)` answers the page a tap turns the dial to: the page shown (`filter.showing()`) when the
agent is on it (`pagesOf`), else its first page, as now. `pickApp` then answers `same` and nothing is pushed.

- One rule for every dial. For the round dial it changes one case: a notice tapped while its tmux or herdr page shows
  and lists the agent keeps that page, on the agent. #4649's spec turned it to the terminal's page so that the settle of
  the app the tap brings would not flip the page. That reason is gone: `dialBrings` (§6 there) already holds tmux's and
  herdr's page over that settle, and a tap calls it.
- A notice of an agent that is not on the page shown: unchanged (the terminal app's page first).
- On the window's tab `appOf` answers nothing, as now.

### 2. A Pro's `agent.open` is a move of the Pro (D)

For a dial that says `swarms: members-v1` (the Pro alone), an `agent.open` with no reason that names an agent of the list
it holds writes the session's record (`desiredFocus`, `appFocusUnsent = false`), as the round dial's `focus` does. The
open itself is unchanged. So it is told as the dial's move at once (`host.turned()`, as for the round dial's `focus`), and
an open so recorded takes the dial to its agent at its end only while the record still names that agent: one that ends
after the next swipe takes nothing back. (PM, 2026-11-30.) A follow under way as the Pro swipes is older than the swipe:
its record and its focus end there. The machine of a window's follow still comes, as the wheel follows the window.

### 3. A row's `host` is the page it is shown on (F)

`machineSnapshot`: with an app's ring every row says `host: list.shown`. The single ring keeps `a.host`. This replaces
the nested-only condition. For the round dial it changes only the name under an agent in Zellij (its app's, as for tmux)
and on Linux one whose host was the unknown terminal. `hostOf`, voice refusals and notices read `HostAgent.host` and stay.

### 4. The Pro is not sent a split (C)

`syncAgentsNow` splits only for a dial that does not say `members-v1`. The Pro gets the ring whole.

### 5. A pick of Orca on a Pro lists what its card counts (E)

Decided by Diego on 2026-11-30 (option A, for Orca picked on the Pro). So the rule is the Pro's alone, for a dial that says
`swarms: members-v1`: for Orca picked there it replaces his rule of 2026-11-18
([design](2026-11-18-dial-orca-tab-scope-design.md)). That rule stays for Orca brought forward by the person's hand, and in
full for a round dial, whichever dial picked (PM, 2026-11-30). It is a task and commits of its own. No dial eval scenario,
grader or baseline is changed for it: O19 picks Orca on a round dial and stays green.

A pick on a Pro (`pickApp(app, 'pick', true)` answered `switched` or `same`, or the hold off the window's tab) lists that
app's whole ring there: its scope does not apply to that Pro's lists until another app is picked or settles in front, or
the page turns to another app. After that, Orca in front by the person's hand narrows the ring to the worktree on screen,
as today.

- The state is one field in `cableHost` (the app a Pro picked), in memory. `settled(app)` of another app, a switch to
  another page (a window's tab is one) and a pick of another app on any dial clear it. Orca coming forward for the pick
  is not "another app", so it does not clear it. A round dial's pick of Orca never sets it, and on Orca's page leaves the
  Pro's as it is.
- `appRing` asks it only for a read that says `whole`. A Pro's session says so from its first pick not ignored until it
  unplugs, or another dial greets on its port (one flag, reset with its capabilities), for its lists alone. Every other
  read (a round dial's, the devices' own) is scoped as before.
- Two dials on one computer: on Orca's page the Pro has the whole ring and the round dial the worktree's. A Pro unplugged
  and back has the worktree's until it picks again.
- A pick answered `same` (Orca's page already shown, narrowed): the next tick's list is the whole ring.
- A worktree switch in Orca while the pick holds leaves the Pro's ring whole. Swiping it opens the agents, so Orca's window
  moves between worktrees, which is what the person asked for by picking Orca with 4 sessions.

### 6. The Pro drops a list it did not hear whole (B, firmware)

- `handle_agents_end` installs the list only when no `seq` gap was counted since its `agents.begin`. Otherwise it keeps
  the list it has and marks the list torn.
- While torn, `link_resync` keeps asking (`resync`, at most once per 2 s, not during a firmware transfer) until a whole
  list lands or the session ends. So a resync the daemon's own 2 s limit dropped is asked again.
- A welcome without `seq` turns the check off, as today. No wire change: old and new daemons and firmwares work together
  in every combination.
- `docs/cable.md` §7 says so.

### 7. A later front report of an app the dial brought is the dial's too (G)

The opener names the app it brings where it knows it (`bringing(app?)`, `dialBrings(app?)`): the id its front report
carries. A window's first report since the last bring is the dial's, whatever the app, as today. A later one is too when
the dial brought that app after the one just reported and no app has settled between. A report drops its app and every
app brought before it; one of an app not brought, a settle, or 2 s after the last bring drops all. So a bring whose app is
in front already (which reports nothing) leaves no turn behind: swipes within one app, then the person's switch, are as
today inside the 2 s and after them. An app brought but not named (a window known by its process alone) is as today. The
table of sequences is the plan's, task 7. (PM, 2026-11-30.)

One sequence of the person's own hand is taken for the dial's (accepted by the PM, 2026-11-30). The dial brought A, then
B, and one of the two reported nothing. Inside 2 s of the last bring the person goes to A and, within 1 s, on to B. The
reports are those of the bug, so no rule that fixes it can tell the two apart. Today B's page shows; now tmux's or herdr's
page stays, on the agent swiped to last, which is in B, until the person's next switch. Any other order, a settle of A, or
an app between is as today.

§§1-5 and §7 fix the report with the CLI alone, on the firmware Diego has. §6 needs a firmware build.

## Not changed

- The page turning because the person brought another app forward: the Pro goes to Home on that app's card, as today.
- A lost byte on the USB link itself, the counters, the 2 s limits, the core.
- What opening a tmux agent with no client does (`tmux client · none`): its answer, a toast the Pro does not draw, stays.

## A tmux agent with no client (Diego, 2026-11-30: one session detached, the other in iTerm2, since closed)

From 09:26 to 10:13:33 each pair of lookups is one `found` and one `none`: one agent had a client the whole time, the
other had none. So the `none` lines were right (the detached session), and iTerm2 was still there when the bug happened:
the last `found` is 10:13:33.3, just before the last pick. It closed after that. In the log a swipe onto the detached
agent (10:13:25.6) turns no page, and the swipe back onto the other one (10:13:26.2) does. What must hold, all of it by
§1 and §2 with no rule of its own:

- On tmux's page a swipe onto an agent with no client (its open fails) keeps the page and the room, and the record is
  that agent: no later list push moves the Pro back to the agent before it, also after the 4 s without a touch.
- The terminal app closes while the person swipes on tmux's page: the agent's pages go from its terminal app's and
  tmux's to tmux's alone, and its row stays (`host: tmux`). The page and the room stay, whether the lookup lands before
  the swipe, during its open, or after it.
- On the terminal app's own page the same close takes the agent off that page. With agents left there, the page stays
  and only that room closes; with none left, the page turns, as today: the app the person was looking at is gone.
- Another app settling in front after the close turns the page, as any switch of the person's does.

## Platforms

§§1-5 and §7 are host code with no platform call: macOS, Linux and Windows alike (on Windows herdr has the same two pages,
#4629). §6 is the Pro's firmware.

## Design checklist

Nothing is stored or synced. New state: one app id in memory per cable host and one flag per Pro session (§5), one flag on
the Pro (§6), and for at most 2 s after a bring the distinct app ids brought (§7; the opener's closed list bounds them).
Bounds:
resyncs stay one per 2 s. No new field on the wire, so no compatibility step. No new log line carries an id or a name:
the Pro's own line for a torn list is `agents: torn` with the count.

## Testing (red first)

- `cableHost.spec.ts`: `appOf` with tmux's, herdr's and iTerm2's page shown, for nested, plain and detached agents; a
  ring's rows all say the page shown (Zellij in iTerm2, tmux in iTerm2 on both pages, unknown terminal); the single ring
  keeps each host; a Pro's pick of Orca lists it the whole ring through Orca's settle, after a `same`, through a worktree change,
  and narrows again after another app settled and Orca came back by hand; a round dial's pick of Orca, switched or same,
  narrows as before, and every read not a Pro's is scoped.
- `cableSession.spec.ts`, as a Pro: Diego's case, herdr's page of five (three in Herdr, two in iTerm2) walked by
  `agent.open`: one `apps`/`agents` list at the pick and none after; the record after a failed and a superseded open; no
  split for `members-v1`, and the round dial's split unchanged. A Pro and a round dial on one real host (§5): Orca picked on
  either first, then on the other, through a worktree change; another app picked on the round dial; the Pro unplugged and
  back; a notice's open on either.
- An integration test over the real `DaemonCableHost`, `AppFilter` and session (fakes for the world only): the sequence
  of 10:13, pick then swipes, with the front reports, keeps `shown: 'tmux'`.
- The clientless cases above, red first where today's code fails: the swipe back from a detached agent onto one with a
  terminal app (`shown: 'tmux'`), the record after the failed open with a list push 5 s later (no `focus` of the agent
  before it), and the lookup landing with no client before, during and after a swipe's open (real observed source and
  host, fake tmux).
- `appFilter.spec.ts`: every row of the plan's table, red where the page must now hold; `open.spec.ts`: the app each bring
  names; `devices.spec.ts`: two opens across two apps, both before either report.
- Firmware host tests (`test_pro_cable.c`, `test_ph_glue.c`): a list with a lost `agent`, a lost `begin`, a lost `end`
  keeps the old roster and the room; the resync is asked again after a dropped answer; a whole list lands and stops the
  asking; a welcome without `seq` behaves as today.
- The dial eval (public scenarios) on the PM's Mac turn: no app's score drops, wrong-session sends 0. Held-out definitions
  are not opened, and `baseline.json` changes only by its update command.
- `bash devices/harness-pro/firmware/test/run.sh`, the golden screens, and an IDF 5.5.4 build 0.0.99-pod handed to the
  PM. No flash, no release.
