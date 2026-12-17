# Shared tabs on the phone (#5592): design

Issue #5592. Passed by the PO on 2026-12-17, with the decisions at the end.


**Red test:** `mobile/test/shared_tab_test.dart`, at fffaad1c2f on `feat/5592-shared-tabs-phone`.
- **Setup:** the phone's real API client runs over an in-process backend. A tab another account shared is placed on the desk, holding the owner's agent, and that agent is shared with `write`.
- **Today:** the phone shows the tab's group empty: `Expected: ['Launch: om/x']`, `Actual: ['Launch: ']`.
- **Where it stops:** `mobile/lib/api/api_client.dart:113-120` reads only `machines` from `/api/machines`. The phone never reads `/api/harness-shares`, so the owner's computer and agent never arrive.
- **What the user sees:** the tab shows as a dimmed, empty chip and group, the same as "owner asleep".

### What the phone reads, and from where

Every read is one the desktop already uses. No new route or field.

1. **The tab:** its id, name and pane order, from `GET /api/desk`. The phone already reads this today.
   - The desktop places the shared tab on the account's desk (`desktop/lib/agent_messages/shared_tab_placement.dart`). The phone never writes a derived tab (`mobile/lib/state/phone_desk.dart:17-28`).
2. **The owner's computer, its shared agents and each grant:** from `GET /api/harness-shares` (`backend/src/routes/harnessShares.ts:94-120`), as the desktop reads it (`desktop/lib/api/api_client.dart:794`).
   - Each row has the machine (id, name, owner name, `status`) and its shares: grant id, agent id, name, engine, the owner's public key, expiry and `permission`.
   - The phone builds that machine's agents from the grants, as the desktop does (`desktop/lib/state/app_state.dart:9869-9891`).
   - The phone's `Machine` gains the desktop's shared fields (`shared`, `ownerName`, `shares`).
3. **The terminal:** over `/api/observer-ws?share=<grantId>`. The desktop's viewer build uses the same route.
   - The phone gets an observer codec for it on its existing e2ee code (`mobile/lib/e2ee/`). The codec is the same protocol as `desktop/lib/viewer/observer_relay_codec.dart`.
   - It verifies the owner's signed ephemeral key and gets no machine group key.
   - The phone needs no roster (`agent_messages` `shares`): the placed tab plus the share rows hold all it shows.

### How grants reach it, and what each allows

The `permission` on each share row decides what the phone shows. The phone decides nothing.

- **`read`:** the agent opens to watch. There is no input box, no answer keys and no Stop. The phone must not take control on its own (`terminal_page.dart:1889-1903` does that today for one's own terminals).
  - A tab alone always gives `read` (`cli/src/sharing/grants.ts:38-40`).
- **`write`:** Type, answering a question (a key) and Stop (Esc) are sent as terminal input.
  - `write` comes only from the owner's own "Can control" invitation for that harness (`grants.ts:120-128`).
- **Closing the harness (`agent_close`):** never a guest's, as on the desktop.
- **Enforcement stays where it is:**
  - The backend drops a view-only send (`backend/src/lib/observerWs.ts:123-133`), tested in `observerWs.test.ts:235`.
  - The owner's daemon answers `VIEW_ONLY` (`cli/src/sharing/owner.ts:268-276`), tested in `owner.spec.ts:582` "refuses input from read, link and derived grants".
  - The PR adds the phone's own end-to-end refusal: a view-only phone send that reaches neither.
  - No change to grants or to `cli/src/core/`.

### Dimmed while the owner sleeps

- The tab, its group and its agents stay.
- When the share row's machine `status` is not `running`, its agents show offline, as the phone shows its own offline computers. The chip dims by the phone's existing rule (`desk_tab_filter_bar.dart:35-37`).
- Freshness follows the phone's machine list: on start and refresh, on the account's push and its 15-minute read. There is no new poll.
- An open agent whose owner goes away shows "Waiting for the owner to reconnect", as the desktop's pane does.

### What it caches

- **Memory only:** share rows and the owner's computer, never the on-disk machine cache (`mobile/lib/core/machine_cache.dart`). Another account's machine and agent names are not written to the phone's disk.
- **Cost:** after a cold start, the tab shows empty until the first read returns.
- **Sign-out:** clears them with the rest of memory (`app_state.dart:2487-2505`). The desk is already cleared there.
- **Terminal screens:** observed screens are kept in memory only, like the phone's own kept screens, and cleared at sign-out. No transcript is stored.

### Who can see a shared tab's names and transcripts

- **Names** (tab, agents, the owner's name):
  - the backend, which holds them in plaintext already;
  - the owner;
  - the tab's accepted members, on each app they use.
  - The phone adds no new reader.
- **Terminal content:** end-to-end encrypted between the owner's daemon and the member's phone. The backend relays it and cannot read it.

### Bounds

| Bound | Limit | Where |
|---|---|---|
| Share rows read | at most 1,000 | `harnessShares.ts:96` |
| Harnesses per tab | 32 | `cli/src/messages/roster.ts:16` |
| Members per tab | 8 | `cli/src/messages/roster.ts:16` |
| Panes per desk tab | 20 | `desk_sync.dart:24` |
| Observers per harness | 100 | `owner.ts:235` |

- The phone opens one observer connection per open agent, as for its own agents.
- Reads happen on the existing triggers only.

### Open points as posted (settled below)

1. **Stop.** The issue says "Type, answer and Stop with the owner's grants". As on the desktop, a tab grants watching only, and control comes from the owner's "Can control" invitation. With control, Stop means Esc (interrupting the turn), never closing the harness.
2. **Phone-only member.** The shared tab is placed on the desk by the member's desktop (or web) app, and the phone only reads it. A member who has never opened the desktop sees the shared agents in the phone's machine list but no tab group.
   - Having the phone place tabs too would be a second writer of the desk (the roster is reached through one of the member's own online computers).
   - I'd leave it out and list it under Found, not done.
3. **No disk cache** for another account's machines (above). This is my call.

### Evidence planned

- **Click-through test:** a Flutter test that clicks through, as a person does:
  - the shared tab's chip and group;
  - opening another account's agent;
  - Type, answer and Stop with `write`;
  - no input with `read`;
  - dimmed while the owner is offline.
- **Refusal test:** a server-side test of a view-only send's refusal.
- **Screenshots:** Android on an emulator here. iOS needs a MacbookPro slot, asked for through Leader01.
- **Local checks:** the receipt goes in the PR.

## Decisions (PO, via Leader01, 2026-12-17)

1. A tab alone is view-only; control comes only from the owner's "Can control" invitation (`write`). Stop is Esc and never closes the harness. A write guest's take follows the desktop's rule exactly (#5035), with nothing new on the phone.
2. A phone-only member (no desktop or web app ever placed the tab) gets no tab group: listed under Found, not done in the PR.
3. No disk cache of another account's machines or agents. After a cold start, Find may reopen on a shared tab (with #5593, which keeps the picked tab) and sit empty until the first `/api/harness-shares` read returns: show it as loading, the way the phone shows its own agents before the list arrives. Not dimmed or asleep, so it does not read as the owner being gone.
4. Evidence: the real case is the PM agent in the openharness-pm tab. Confirm which grant Ken holds there (`write` or `read`) and say in the PR what the phone then allows. If the desktop lets Ken type there today, the phone must too.

## Constraints

- Nothing in `cli/src/core/`. A needed change to grants enforcement: stop and ask on the issue.
- One path: the routes, frames and rules the desktop uses. If the phone needs a field the desktop lacks, add it to that one path for both.
- #5593 (phone Find keeps the picked tab, shared with Home, desktop order) changes the same phone tab code and lands first: tasks touching Find/Home tab code build on it once it is on main.
- Platforms: iOS and Android. Mac Studio, `HARNESS_TEST_WORKERS=4`; Android emulator here; iOS screenshots need a MacbookPro slot (ask Leader01).
