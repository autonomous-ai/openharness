# Phone: Find keeps the picked tab, one choice with Home's, in the desktop's order (#5593)

## Intent

Ken (2026-12-17): on the phone, Find keeps the tab, in the desktop's order. Find's tab chip lives only while Find is
open (`_tabId`, state of the Find page, `mobile/lib/phone/phone_search_results.dart`), so it is back on All after every
open, and within a tab Find sorts agents its own way. The person wants the phone to follow the desktop: the tab they
picked stays picked, and the agents in it are in the order the desktop shows them. This item lands before #5592
(shared tabs on the phone, Builder10), which builds on it: keep it tight.

## Goals

1. Find remembers the last chip picked, All included, across app restarts. A tab closed elsewhere, or any id the desk
   does not have, reads as All. A chip picked and then Find closed without opening anything stays picked.
2. Find's chip and Home's tab are one kept value: a tab id, or nothing for All.
   - Picking a chip sets it, and Home then prefers that tab (for an agent on two tabs, `activeDeskGroup`).
   - Opening an agent that the picked tab does not hold, from anywhere (Find on All, a notification, Computers,
     launch), moves the pick to that agent's tab (the group Home puts it in), or to All when no tab holds it. So the
     picked chip holds the agent on screen from each open on (a chip picked by hand, goal 1, may name a tab without
     it until the next open).
   - On All, nothing moves it: All holds every agent.
3. Within a tab, Find lists the tab's agents in the desktop's order (`DeskTab.panes`). An agent that needs you keeps
   its place and shows its mark (its yellow state and words); it does not jump to the top. The agent on screen keeps
   its place with its `current` word. A paused agent keeps its place with its `paused` word.
4. Find hands the agent list it opens with (`openAgentPager`) in that same order.
5. All, and any typed query, stay exactly as today (sections `needs you` / `recent` / current / paused on All; the
   matches' order when typed).
6. A harness made on this phone on All joins the tab of the agent on screen, as today (Find's New Harness, Fork). In a
   tab it joins the picked tab. Making one leaves the pick where it is.

## Non-goals

- No swipe between agents. There is none in the shell (`openAgent` drops the neighbours inside the shell,
  `phone_navigation.dart:84-88`; Home's pager has `neighbours: null`). The issue's wanted item 4 is dropped (leader,
  2026-12-17); only the list Find hands over follows the desktop's order.
- No tab control on Home. Home stays one agent's terminal; its tab is worked out from the agent on screen.
- No change to the desktop, the desk's sync, or what a tab holds.
- No change to All's order or to search ranking.

## Anti-goals

- Two values for one choice. Find's own `_tabId` goes; the kept value is the one place both Find and Home read and
  write (PM: one value, one place).
- Find's own per-tab sort left behind. Its tab path (sections and the opened-order freeze within a tab) is removed in
  this change.
- Dropping the pick before the desk has answered at launch: an id not yet known is not All until the desk's first
  read has settled (`AppNotifier.deskSettled`), or a restart would lose the pick every time.
- A row moving under the person's finger within a tab: the desktop's order does not move with state, so within a
  tab no freeze is needed; a needs-you change only changes the row's mark.

## Constraints

- Flutter, `mobile/`. iOS and Android.
- Storage: the existing `phone_last_tab_v1` key in the phone's state file (`LocalKeyValueStore`, `LastOpenedAgent`),
  extended to hold the pick: the tab id, or no value for All. Nothing else is stored.
- The desk's order: `DeskTab.panes` (`mobile/lib/state/desk_sync.dart`). `DeskTabFilter` keeps only a key set; the
  order comes from the tab's panes.
- Design rules: chips and copy as today; the design doc changes only if a visible element changes (none expected).
- Red-first tests at the layer of each behavior; a Flutter test that clicks through Find as a person does.

## Design: data

- **What is stored:** one tab id (an opaque desk id) or nothing, in `phone_last_tab_v1`, on the phone only, in the
  state file the phone already writes (`HarnessFileStore`). No tab names, no content, nothing synced or sent.
- **All:** stored as no value. Writing All removes the key's value (as `MachineProfileStore` does for null), where
  today `rememberTab` never clears it.
- **Reading:** an unknown id reads as All once the desk has settled; before that it is kept as is. Reading never
  writes.
- **Who writes:** a chip picked in Find (a tab or All), Close Tab on the picked tab (All), a tab made here (the `+`
  New Tab), an agent opened outside the picked tab (that agent's tab, or All), and sign-out (All). Home's own
  working-out of its group for an agent the pick already holds writes nothing; nor does a harness made here.
- **Launch:** Home's fallback to the first agent of the last tab (`_firstOfLastTab`) reads the same value; on All it
  falls back to the first non-empty group, as today with no tab kept.
- **Retention:** until the next pick. Sign-out clears it: `phone_last_tab_v1` is removed with the rest of the phone's
  account state (`PhoneDesk.reset`), so the next account starts on All.

## Approaches

1. **One kept pick on `AppNotifier`/`PhoneDesk`, persisted through `phone_last_tab_v1` (chosen).** `PhoneDesk`'s
   active tab becomes the pick (null = All); Find's chips read and write it; Home's `noteDeskTab` follows the rule in
   goal 2. One value, the store already exists, and Home already prefers the active tab.
2. **A new key for Find's pick beside `phone_last_tab_v1`.** Rejected: two values for one choice (leader: one value,
   not two), and Home's tab and Find's chip could disagree.
3. **Keep `_tabId` in Find and sync it to the desk's active tab on open and close.** Rejected: still two places, and
   Find's own sort would stay.

## Decided

- Q1 (leader, 2026-12-17): the pick rules in goal 2, as proposed.
- Q2 (leader, 2026-12-17): (a), drop the swipe item; Find hands over its list in the desktop's order.
- The kept value replaces `_tabId` and extends `phone_last_tab_v1` (leader).
- PM: keep only the tab id; an unknown id reads as All; Find's per-tab sort removed in the same PR.
- The plan's open questions (leader, 2026-12-17):
  - Plan Q1: (b). On All, a harness made on this phone joins the tab of the agent on screen, as today (goal 6).
  - Plan Q2: yes. Sign-out clears the kept pick (Retention).
  - Plan Q3: yes. A chip picked and then Find closed without opening anything keeps the chip (goal 1).
  - Plan Q4: renders only. The Flutter render test draws Find in a tab at an iPhone size and at an Android phone
    size, and those images go in the PR. No dev build on Ken's phones and no new rig; Ken looks on his phones after
    the release.

## Tests (the issue's evidence, less the swipe)

A Flutter click-through test, as a person does it:
- pick a tab, open an agent, come back to Find: the chip is kept;
- pick a tab, close Find without opening anything, open Find again: the chip is kept;
- restart (a new app over the same stored state, desk answering after): the chip is kept, All too;
- a tab closed on another computer (a desk update without it): Find is on All;
- opening an agent outside the picked tab (Home's tab moves): Find's chip moves to that agent's tab, or All;
- within a tab, the desktop's order holds with a needs-you agent in the middle, which shows its mark;
- the list Find hands over on open is in that order.
Plus unit tests for the stored value (All clears it, sign-out clears it, unknown reads as All only once settled) and
the pick rule, and tests that on All New Harness from Find and a Fork join the tab of the agent on screen while the
pick stays All.
Renders of Find in a tab at an iPhone size and at an Android phone size, from the Flutter render test, in the PR.

## Left to the planner

- Where exactly the pick lives (`PhoneDesk` field versus `AppNotifier`), and how `select`/`note` split under the new
  rule; keep the change small and in the files that own tab state.
- Every reader of the active tab and of Find's `deskTabId` (`terminal_search.dart`, `pick_up_page.dart`,
  `machines_tab.dart`, `agent_home.dart`, `desk_groups.dart`) keeps working on the one value.
- The existing tests that assume Find opens on All or that Find sorts within a tab change with this; none is deleted
  without its behavior being covered by the new ones.
