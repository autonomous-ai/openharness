# Pro ring scope: the worktree on screen, the front Harness tab (#4860, #4862)

Date: 2026-12-08. Issues: #4862 (O19, Orca), #4860 (Harness app). Branch `fix/4860-4862-pro-ring-scope`.

## Goal

On the Harness Pro, the agents a sideways swipe moves through are the agents on screen in the chosen app, the same as
on the round dial:

- **Orca chosen** (#4862, Diego's decision O19, 2026-12-08): only the agents of the Orca worktree on screen. The rule of
  2026-11-30 (the Pro keeps the whole ring of the app it picked) no longer applies.
- **Harness app chosen** (#4860, Diego's bug, 2026-12-08): only the panes of one Harness tab. A swipe wraps inside that
  tab and never reaches a pane of another tab.

One source for both dials: the daemon's ring scope (Orca) and the Desktop window's tab (Harness). No second way, no new
copy.

## Decisions (PM, standing in for the user)

1. Size full; one branch for both issues, one source shared with the round.
2. Diego saw #4860 with the Harness Desktop window **open**.
3. When the window closes, the Harness ring keeps the **last tab** the window showed. The round follows the same rule.
4. **Recent is unchanged** as a room the person opens. It is no longer where a Harness agent of a tab falls back to: such
   an agent opens in its own tab's room, else the front tab's.
5. Orca's app card **counts the agents of the worktree on screen**, the same set its ring lists (O19), so the card and
   the ring never disagree.
6. The round follows the same daemon source as the Pro, as Diego intends.
7. With the window closed, the Harness card counts the last tab's live agents, the same rule as Orca's card (plan Q1).
8. The front-tab fallback stays, for a frame that drops member ids (plan Q2, Task 5). Diego's Pro log of 2026-12-08
   shows `[daemon] swarms too large for one frame — tiles dropped, selected tab only` nine times (last 09:42:51Z); the
   planner found that this line is also logged for the empty frame sent with no window (a window close, a Pro
   reconnect), so those nine lines are most likely not trims. Task 6 stops logging it for the empty frame.
9. Orca in front on a worktree with no agents: its card says 0, and the Pro hides a card at 0 as it does today
   (plan Q3).
10. With the window closed, a notice for a Harness agent outside the last tab opens in Recent as today: the Pro knows no
    tabs then (plan Q4, no task).
11. A trimmed swarms frame must still let a swipe move through the agent's tab (PM, 2026-12-08: a room that holds one
    agent is not acceptable). When the swarms frame is too large for one frame, the daemon drops the tiles before it
    drops any tab's member ids (cheap), so the Pro places the agent in its tab (Task 4) and the room's list is that tab's
    panes. No new field is needed: a tab sent with ids and no tiles already takes the firmware's ids path, so older
    firmware and the round behave as today. The selected-tab-only fallback
    remains only past that (about 134 agents over 24 tabs with UUID ids, the 480-token frame limit).

## What happens today (origin/main 140091a59b)

### Orca (#4862)

- The daemon scopes Orca's ring to the worktree on screen: `services/devices.ts` `orcaFronted` calls
  `cableHost.setScope('orca', …)`, and `cableHost.appRing` lists only the scope's agents while Orca is the settled
  front app.
- The Pro skips the scope. A Pro that picks an app asks for a `whole` ring (`cableSession.wholePick`,
  `cableFleet.wantsWhole`, `devices.ts` `listedIds`), and `appRing` gives the whole ring while that app is the one picked
  (`pickedApp`). This was added on 2026-11-30 because the card said 4 while the scoped ring was 1: the card's count
  (`AppList` from `AppRings.apps()` / `counts`) is not scoped.
- The round never asks `whole`, so it already shows only the worktree on screen.

### Harness app (#4860)

- **Window open.** The daemon sends both dials the front tab's panes as the agents frame (`cableHost.windowOf` /
  `viewOnRing`, `this.swarms.active`). The Pro also gets every tab and its members (`swarms` frame), so its tab rooms each
  wrap inside one tab (`pod_nav.c` `frame_list`, `tab_list`).
- The Pro crosses tabs through its fallback room. An agent opened with no list tapped (a notice from the Inbox, a pet on
  the Working card, the daemon's focus) opens in `list_of`'s room: the selected tab if it holds the agent, else the first
  tab that does, else the app's ring, else **Recent**. Tabs hold roster indices, so an agent the Pro holds in no tab
  (its tab's members are not all in the roster, or it arrived by a notice) lands in Recent. Recent lists the newest
  agents with the same host, and with a window open every Harness row has host `""`: Harness agents of every tab.
- **Window closed.** The daemon knows no tabs (`setSwarms(null)`), and both dials get `rings.ring('harness')`: up to 16
  Harness agents of every tab. The Pro's `harness` app room lists them.

## Design

### A. Orca: the Pro follows the scope (#4862), daemon

- `appRing` applies an app's scope for every read while that app is settled in front, `whole` or not: the `pickedApp`
  exemption goes for scoped apps. An app with no scope keeps today's ring, so a `whole` read of an unscoped app is
  unchanged.
- The app card's count for a scoped app is the scoped set while the scope applies (settled in front), the same agents
  the ring lists: `AppList` row `count` (and its `waiting`/`working` if they come from the same agents). Otherwise
  today's count.
- Whether `wholePick`/`wantsWhole`/`listedIds`' second read still have a purpose once no scoped app is exempt is for the
  plan to settle; if nothing reads them, they go.

### B. Harness tab: the Pro opens a Harness agent in its tab (#4860), Pro firmware

- `list_of` (`pod_nav.c`): an agent of a Harness tab never falls back to Recent. Its room is the tab that holds it
  (the selected tab first, as today), else the front tab's room. The agent the room opens on is in that room's list, so
  a swipe from it moves through that tab's panes.
- "Holds" must not depend on the roster alone: an agent that a tab's members name, by id, belongs to that tab even when
  the Pro had not yet placed it. The plan decides between matching the `swarms` frame's member ids and making sure the
  daemon sends the rows the tab names.
- An agent in no tab at all (no Harness pane: an observed agent, another app's) opens as today.
- Recent, opened by the person, is unchanged.

### C. Window closed: the last tab (decision 3), daemon

- When the window's connection closes, the daemon keeps the last tab it showed (its id and member agent ids) for the
  Harness ring. With no window, the Harness ring lists those agents that are still live, in the ring's order; when none
  are left, or no tab was ever known, it is today's `rings.ring('harness')`.
- A new window replaces it. Both dials read it, as they read the Harness ring today.
- In memory only, as `this.swarms` is today: nothing new is stored, synced or exposed.

### Not changed

- The round's firmware; no new copy on either dial or in Desktop.
- Recent as a room; other apps' rings; tmux and herdr pages.

## Testing

Red then green, each test committed before its code:

- `cli/src/cable/cableHost.spec.ts`:
  - a `whole` read of Orca picked on a Pro, with Orca settled and a scope set, lists only the scope's agents;
  - Orca's card count is the scoped count while the scope applies, the whole count otherwise;
  - an unscoped app's `whole` read is unchanged;
  - with no window after one closed, the Harness ring is the last tab's live agents; none left gives today's ring;
  - the round's reads (no `whole`) give the same rings as before.
- `devices/harness-pro/firmware/test/test_pod_nav.c`:
  - a notice, a Working-card pet and a focus on an agent of a non-selected tab open that tab's room, and a swipe from
    it never reaches another tab's agent;
  - an agent named by a tab but not yet placed in its roster index opens in that tab, not Recent;
  - an agent in no tab opens as today; Recent opened by the person is unchanged.

## Verification

- Pro and Max host suites: `devices/harness-pro/firmware/test/run.sh`, `devices/harness-max/firmware/test/run.sh`
  (Max builds the shared pod code).
- CLI: the cable specs that change, plus the coverage gate `local-checks.py` names for `src/cable/` and
  `src/services/` if any.
- Dial app eval tier A (`npm run eval:dial-apps`, tier A; ask the PM for the Mac first): no drop from
  `baseline.json`.
- On a device: none by the team. The PM builds the Pro with ESP-IDF; a bench on Diego's Pro (Orca with two worktrees;
  Harness with two tabs and a notice from the back tab) is the user's, by OTA, after the merge.
