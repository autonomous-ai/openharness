# Harness Pro: a swipe stays in the app the person picked: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing test alone), then the code commit. A task with no failing test is one commit. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Swiping a Harness Pro inside an app's page keeps that page and that room: a tap turns the page only when the
agent is not on it, a Pro's `agent.open` is recorded as its move, every row of a ring names the page it is on, the Pro
gets its ring whole, a pick of Orca lists every Orca agent, the Pro's firmware keeps its list when it did not hear the new
one whole, and two quick swipes across two apps keep the page.

**Architecture:** `cable/cableHost.ts` owns the page a tap turns to, a row's `host` and Orca's scope; `cable/cableSession.ts`
owns the record and the split; the Pro's `pro_cable.c` owns the torn list; `hosts/appFilter.ts` owns which front report is
the dial's, told the app by `hosts/open.ts`. `hosts/select.ts`, the core and the wire do not change; of the services one
line of `devices.ts` does.

**Tech Stack:** TypeScript (Node 24), Vitest; C (ESP-IDF 5.5.4), the firmware's host tests.

**Spec:** [docs/plans/2026-11-30-pro-app-swipe-design.md](2026-11-30-pro-app-swipe-design.md). Line numbers below are on
`aa9e2aea23`.

## Global Constraints

- One pull request. §1's rule is for every dial; §2 and §4 for a dial that says `swarms: 'members-v1'` alone.
- No change to `cli/src/core/`, the wire or the round dial's firmware. In `cli/src/services/` only task 8's one line of
  `devices.ts` and its test; in `cli/src/cable/hosts/` only task 7's two files and their specs.
- PR #4683 is about to merge: one comment line in `CableHostWiring` of `cableHost.ts`, +8 -3 in `cableSession.ts` (the
  `voiceEnded` comment near 517, `answerVoice` near 2577-2857) and cases at the end of `devices.spec.ts`. Every task keeps
  its changes small there and moves no unrelated code.
- The dial eval: no task edits a scenario, the grader or `baseline.json`, and no held-out definition
  (`cli/src/testing/dialAppEval/heldOut.ts`) is opened. A score that drops is reported to the PM, before and after.
- Never `pgrep -f`, `ps aux` or `ps -o args` on others' processes. Never `esptool`, `idf.py flash`, `idf.py monitor` or a
  serial port. Never `harness device notify`. No real app, Orca, herdr or tmux of the user, no real account.
- The Mac is shared: an e2e file, the eval and the IDF build wait for the PM's go, one at a time.
- Tests: red first, at the layer of the behavior; no fixed sleep. Never an id, a name or text in a log line.
- `npm ci` is already done in the main checkout (the main session does it): an implementer clones its `cli/node_modules`
  (`cp -Rc`), and installs nothing.
- Docs in English, copy short, comments say why.

## Review Focus

1. A tap on an agent that left the page shown since the last list (its multiplexer gone, its app another): its first
   page, as today; and `appOf` before any list was read, with no page shown: its first page (task 1 tests both).
2. A Pro's `agent.open` naming an agent it does not hold (another tab's member, a stale id), or sent with
   `reason: 'question'`: the record does not move (task 3).
3. Orca picked on the dial, then Safari or Finder (`none`, no listed app) settles, then Orca by hand: narrowed again; and
   Orca picked, Harness picked, Orca by hand: narrowed (task 2).
4. A frame that is not the list's (a `ping`) lost inside a list: the list is kept back and asked again; a daemon that
   numbers its frames but does not name `resync` is asked the old way, every 2 s, until a whole list lands (task 5).
5. A list torn while a firmware transfer runs: nothing asked during it, asked after it (task 5).

## Order

At the start, in parallel: **1, 3, 5, 7** (7 once the open question is answered). Then **2** (after 1), **8** (after 7;
it shares `cableHost.ts` with 1 and 2, so never beside them), **6** (it shares `cable.md` with 5 and `cli/AGENTS.md` with 2)
and last **4** (after 1, 3 and 8; it shares `cableSession.spec.ts` with 3).

---

### Task 1: the page a tap keeps, and a row's host (§1, §3)

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (`appOf` 807-812, `machineSnapshot` 1059-1069, their comments)
- Test: `cli/src/cable/cableHost.spec.ts` (describe "an agent in tmux or herdr on its terminal app's page and the
  multiplexer's", 1628; the notice test, 2279)
- Test: `cli/e2e/dialAppFilter.e2e.ts` (224-233)

**Depends on:** none. **Effort:** high.

**Interfaces:**
- Produces: `appOf(agentId: string, opts?: { apps?: boolean }): string | undefined`, same signature: `undefined` when
  `onMachine` finds none (an unknown id, the window's tab); else `filter.showing()` when `pagesOf(on.agent)` includes it,
  else `pagesOf(on.agent)[0]`.
- Produces: in `machineSnapshot` a row's `host` is `list ? list.shown : a.host`; the `nest` condition goes.

- [ ] **Step 1: Write the failing tests** (`setup` and `settling` as that describe has them). Agents: `a1` iTerm2 plain,
  `b1` iTerm2 in tmux, `c1` iTerm2 in herdr, `r1` `{ app: 'herdr', host: 'herdr' }` with no `nest`, `d1`
  `agent('d1', 'terminal', { nest: 'tmux', host: 'tmux' })` (detached), `z1` `agent('z1', 'iterm', { host: 'zellij' })`,
  `u1` `agent('u1', 'vscode', { host: 'terminal' })`.
  - `a tap keeps the page shown when it lists the agent` (`it.each` over the page picked first):

    ```ts
    ['tmux', { a1: 'iterm', b1: 'tmux', c1: 'iterm', r1: 'herdr', d1: 'tmux' }],
    ['herdr', { a1: 'iterm', b1: 'iterm', c1: 'herdr', r1: 'herdr', d1: 'tmux' }],
    ['iterm', { a1: 'iterm', b1: 'iterm', c1: 'iterm', r1: 'herdr', d1: 'tmux' }],
    ```

    and for each agent on the page: `pickApp(appOf(id)!, 'notice')` is `'same'`, `appSwitched` gets no call after the
    pick, and the next snapshot's `shown` is that page. Red: `b1` on tmux's page and `c1` on herdr's answer `iterm`.
  - `with a window open on an app's ring the same, and undefined on its tab` (`onTab`, `pickApp('tmux')` off the tab, every
    call with `{ apps: true }`).
  - `a tap on tmux's page holds it through the settle of the app the tap brings`: pick tmux, `appOf('b1')` is `tmux`, then
    `dialBrings()` and `settle('iterm')`: `shown` is `tmux`, `appDialFront` called once; `settle('ghostty')` turns it.
  - Review Focus 1: with tmux's page shown, `b1` replaced by `agent('b1', 'ghostty')`: `appOf('b1')` is `ghostty` and
    `pickApp('ghostty', 'notice')` is `'switched'`. A fresh host with no read and no pick: `appOf('b1')` is `iterm`.
  - `every row of an app's ring names the page shown; the single ring keeps each agent's own host`: iTerm2's page:
    `a1`, `b1`, `c1`, `z1` all `iterm`; VS Code's: `u1` `vscode`; tmux's: `b1`, `d1` `tmux`; herdr's: `c1`, `r1` `herdr`;
    the single ring: `z1` `zellij`, `u1` `terminal`, `b1` `tmux`; `hostOf('z1')` `zellij`, `hostOf('u1')` `terminal`. Red:
    `z1` and `u1`.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/cable/cableHost.spec.ts` — the new tests fail as said.
- [ ] **Step 3: Implement** both. `appOf`'s comment: the Pro says `agent.open` for a swipe too, so a tap that turned the
  page closed its room (2026-11-30); `dialBrings` holds tmux's and herdr's page over the settle of the app it brings.
- [ ] **Step 4:** In the existing `a notice of a nested agent picks its terminal app's page; …` (2279) the default page is
  tmux's (three agents): pick `ghostty` first; its expectations then stand. In `cli/e2e/dialAppFilter.e2e.ts` the Zellij
  case's row is `host: 'ghostty'` and its title says the row names the page it is on (run in Verification 5).
- [ ] **Step 5: Run** `npx vitest run src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts` and `npm run typecheck`
  — pass. **Step 6: Commit** red, then code.

### Task 2: a pick of Orca lists every Orca agent (§5)

Commits of its own. After task 1: they share `cableHost.ts` and its spec.

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (the `AppFilter` deps 306-321, `pickApp` 816-828, `appRing` 1083-1089, `RingScope`'s
  comment 52, `setScope`'s 756-758)
- Test: `cli/src/cable/cableHost.spec.ts` (describe "the front app's ring scoped", 1391)
- Modify: `docs/plans/2026-11-18-dial-orca-tab-scope-design.md` (a line at the top), `plugins/harness-device-orca/README.md`
  (line 20), `cli/AGENTS.md` (the devices row's "while Orca is settled in front, Orca's ring … is that worktree's agents")

**Depends on:** 1. **Effort:** high.

**Interfaces:**
- Produces: `private pickedApp: string | undefined` in `DaemonCableHost`, in memory:
  - set in `pickApp` after `answerPick`, when `cause === 'pick'` and the answer is not `'ignored'` (`'switched'`, `'same'`,
    the hold off the window's tab, and `'tabs'`, which sets `harness`);
  - cleared in the filter's `switched` dep (before `wiring.appSwitched`; `pick` runs it before `pickApp` sets the field),
    and in its `settled` dep when the app that settled is another one (`none` included);
  - `appRing(agents, app)` takes the scope only when `this.filter.settledApp() === app && this.pickedApp !== app`.

- [ ] **Step 1: Write the failing tests** (`mixed()`: three Orca agents, two Ghostty; `without('o2')` the scope):
  - `a pick of Orca lists its whole ring, through Orca's own settle`: Ghostty settled, scope set, `pickApp('orca')`
    `'switched'`: `['o1', 'o2', 'o3']`, total 3; `settle('orca')`: the same, and the list's length is the card's count
    (`apps.find(orca).count`). Red: `['o1', 'o3']` after the settle.
  - `a pick answered same lists it whole`: Orca settled and narrowed, `pickApp('orca')` `'same'`, next snapshot all three.
  - `another worktree on screen while the pick holds changes nothing`: `setScope('orca', without('o1'))`: all three.
  - `another app settled, then Orca by hand: narrowed`, `it.each(['ghostty', 'vscode', 'none'])` (agents, no agents, no
    listed app): after `settle(app)` and `settle('orca')`: `['o1', 'o3']` (Review Focus 3).
  - `the page turned to another app by a notice, then back by a notice: narrowed` (`pickApp('ghostty', 'notice')`,
    `pickApp('orca', 'notice')`, Orca settled throughout).
  - `picked off the window's tab: whole`; `Harness picked after it, then Orca by hand: narrowed` (`onTab`,
    `pickApp('harness')` `'tabs'`, `settle('harness')`, `settle('orca')`, every read `{ apps: true }`).
  - `a notice of an Orca agent holds nothing`: Orca settled, `pickApp('orca', 'notice')` `'same'`: still `['o1', 'o3']`
    (a regression test: passes today).
  - Change the existing `another app shown is not scoped: … a pick back lists Orca's scope`: the pick back lists all three
    (title and expectation), as Diego decided.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/cable/cableHost.spec.ts` — the new tests fail.
- [ ] **Step 3: Implement.** The field's comment: Diego, 2026-11-30: Orca's card said 4, and a second after the pick the
  ring was the 1 of the worktree on screen.
- [ ] **Step 4: Docs.** The 2026-11-18 design, under its title: `For Orca picked on the dial this is replaced by
  [A pick of Orca lists what its card counts](2026-11-30-pro-app-swipe-design.md) (Diego, 2026-11-30); it stays for Orca
  brought forward by hand.` The plugin's README: `While Orca is in front, a swipe on the dial stays among the agents of the
  worktree on screen, unless you picked Orca on the dial: then it goes through every Orca agent until another app comes
  forward.` The AGENTS.md row: after "then its chats", `, but a pick of Orca on the dial lists every Orca agent until another
  app settles in front or the page turns`.
- [ ] **Step 5: Run** `npx vitest run src/cable/cableHost.spec.ts src/services/devices.spec.ts` and `npm run typecheck` —
  pass. **Step 6: Commit** red, then code with the docs.

### Task 3: the Pro's open is its move, and its ring comes whole (§2, §4)

It holds the PM's answers 1 and 2 of 2026-11-30: the closing `focusAgent`, and `turned()`.

**Files:**
- Modify: `cli/src/cable/cableSession.ts` (`agent.open` 1798-1821, `syncAgentsNow` 3028-3036, the comments of `appOf` 469 and
  `swarmMembers` 817-819)
- Test: `cli/src/cable/cableSession.spec.ts` (describes "a Harness Pro hello", 7459, and "a ring that would overflow the dial
  goes in two steps", 6232)

**Depends on:** none. **Effort:** high.

**Interfaces:**
- Produces: in `case 'agent.open'`, right after the `if (!agentId) return`, the local `moved`: `!reason &&
  this.swarmMembers` and `this.lastRing` holds `agentId`. When it is true: `this.desiredFocus = agentId`,
  `this.appFocusUnsent = false` and `this.host.turned?.()`, in that order, before `appOf`.
- Produces: the closing `focusAgent(agentId)` (1818) also needs `!moved || this.desiredFocus === agentId`. An open §2 did not
  record closes as today. Nothing else of the case changes.
- Produces: `split = !this.swarmMembers && held.size > 0 && …`. `splitAt` then stays null for a Pro, so `holdsStep2` never
  holds one.

- [ ] **Step 1: Write the failing tests**, §2 (`appHost`, `pro(host)`, the record landed on `g1` at the attach):
  - `an agent.open of an agent it holds is the Pro's move, its open failing or superseded` (`it.each`:
    `{ ok: false, error }`, `'superseded'`): say `agent.open g2`; then a rename of `g3`, past 1,100 ms,
    `session.syncAgents()`: the `focus` frames since are `[{ t: 'focus', agentId: 'g2' }]`, never `g1`;
    `session.focusRecorded()` is `g2`. Red: `g1`.
  - `the host hears the agent at the open, not at its end` (`dialShows` spied, `openAgent` pending): the last call names
    `g2` before the open settles. Red.
  - `a pick after a failed open lands on it`: `g2` on tmux's ring too; `agent.open g2` fails, `app.pick tmux`:
    `pickLanded` is called with `('tmux', 'g2')`. Red: `t1`.
  - `on the window's tab, the window's focus of the agent the Pro opened sends no focus back` (`state.window`,
    `agent.open a2`, `followApp('mac-local', 'a2')`): no `focus` frame. Red.
  - `a local follow of the agent the Pro opened says nothing`: `agent.open g2` pending, `followLocal('g2', 'tab')`:
    `localFollowed` not called, no `focus`. Red.
  - `an open that ends after the Pro moved on takes nothing back`: `g2`'s open held, `agent.open g3` answers
    `{ ok: false, error }`, then `g2`'s is released `{ ok: true }`: no `focus g2` frame, `session.focusRecorded()` is `g3`,
    and a list push after 1,100 ms re-asserts `g3`. Red: `focus g2`.
  - `a Pro's swipe is told as its move before its open acts`: `turned` spied, `openAgent` pending: called once, when
    `focusRecorded()` is already `g2`. Red: not called.
  - Regression tests (pass today): an open §2 did not record still closes with its `focus` (a Pro's of an agent not in its
    list, a round dial's after another tap's open failed); `turned` is not called by any of the three of the next line.
  - Regression tests (pass today): `reason: 'question'`, an agent not in its list (`v1`, `appOf` answering undefined) and a
    round dial (`appFilter` alone): the next push re-asserts `g1` (Review Focus 2); a Pro's own `focus` echo guard stays
    closed (`armFocusEcho` is a no-op for `board: 'pro'`): `agent.open g2`, then `g3`, at once: the record is `g3`.
- [ ] **Step 2: Write the failing tests**, §4 (`greet(port, PRO)`, `SIXTEEN`, `ORCA`, `MIXED`; `PRO` from "the app filter"
  moves to the file's top so both describes read it):
  - `a Harness Pro is sent the ring whole`: after `SIXTEEN`, `ORCA`: `lists(port, mark)` is `[['o1', 'o2']]` in the same
    push, no `agents split` line, no `focus` (proposal 1). Red: `[[]]`.
  - `a ring that keeps some`: `MIXED` with the record on `f3`: one list in `MIXED`'s order and one `focus f3`. Red.
  - Regression tests: a Pro's voice open, or one that closed just now, holds no list; a Pro that held no agent lands on
    the ring's first (`heldNone`); every existing round-dial test of that describe is unchanged.
- [ ] **Step 3: Run** `cd cli && npx vitest run src/cable/cableSession.spec.ts` — the red ones fail as said.
- [ ] **Step 4: Implement** both. §2's comment: the Pro says `agent.open` for a swipe, where the round dial says `focus`
  (2026-11-30: a failed open left the record on the agent before, and the next list moved the Pro back after 4 s). The closing
  `focusAgent`'s: an open that ends after the next swipe would take the record back. §4's: the
  Pro replaces its whole list at `agents.end` and holds 32. `appOf`'s interface comment: the page a tap turns the dial to.
- [ ] **Step 5: Run** the spec and `npm run typecheck` — pass. **Step 6: Commit** red, then code.

### Task 4: the swipes over the real host, filter and session

Tests only: one commit. Their red is shown on the base (step 3), as the code they need is tasks 1, 3, 7 and 8.

**Files:**
- Test: `cli/src/cable/cableSession.spec.ts` (a new describe, `a Pro's swipes over the real host
  (docs/plans/2026-11-30-pro-app-swipe-design.md)`, beside `a registry change reaches the dial by the next tick`, 5745)

**Depends on:** 1, 3, 8. **Effort:** high.

**Interfaces:**
- Consumes: `DaemonCableHost`, `HostRegistry`, `AppFilter` inside it, `CableSession`, `LoopbackPort`, `PRO` (task 3),
  `dialBrings(app?: string)` (task 8).
- The world, the test's alone: `appTimer` keeps `{ ms, run }` in a list; `front(app)` calls `host.front(app)` and runs the
  last `FRONT_SETTLE_MS` timer (the `DIAL_BRINGS_MS` one is left open); `appSwitched` calls `session.syncAgents()` in a
  microtask, as `devices.ts` does; `appRandom: () => 0`. The plain source's `focus(agent, latest)` calls
  `host.dialBrings(agent.app)` (as `open.ts bringing` does), answers what the test says for that agent, and the test then reports
  the app it brought. Fake `Date` and `performance`, 1,100 ms between pushes; no sleep.

- [ ] **Step 1: Write the tests**, over the plain source. `t1` `agent('t1', 'iterm', { nest: 'tmux', host: 'tmux' })`, `t2` the
  same in Ghostty, `d1` detached, and plain `i1`, `i2` in iTerm2 and `g1` in Ghostty:
  - red: `the sequence of 10:13: tmux picked, then swiped, keeps tmux's page`: Ghostty settled; `app.pick tmux`; its open
    brings iTerm2, `front('iterm')`; `agent.open t2`, `front('ghostty')`; `agent.open t1`, `front('iterm')`: every `apps`
    frame after the pick says `shown: 'tmux'`, exactly one list goes after it, and the snapshot's `shown` is `tmux`.
  - red: `herdr's page of five, three in Herdr and two in iTerm2, walked by agent.open`: one `apps` and one list at the pick
    and none after; each row `host: 'herdr'`. (A fake host cannot turn the page, so this is here and not in task 3.)
  - red: `back from a detached agent onto one with a terminal app`: `d1`'s open answers false; `agent.open d1`, then
    `agent.open t1`: `shown: 'tmux'`.
  - red: `a detached agent's failed open is the record`: `agent.open t1` (opened), `agent.open d1` (failed), 5,000 ms
    later a row renamed and `session.syncAgents()`: every `focus` since `d1`'s open names `d1`.
  - red: `two swipes, both apps brought before either came forward, keep tmux's page`: `t3` a third one in VS Code; tmux
    picked and its iTerm2 settled; `agent.open t2`, `agent.open t3`, then `host.front('ghostty')` and `front('vscode')`:
    `shown: 'tmux'`, no `apps` frame after the pick's; then `front('ghostty')` by hand: `shown: 'ghostty'`.
  - regression: `three swipes within iTerm2, then the person's switch`: `t4` a second tmux one in iTerm2, iTerm2 settled,
    `agent.open` of `t4`, `t1`, `t4` with no report: after the `DIAL_BRINGS_MS` timer ran, `front('ghostty')` turns the
    page; before it, `front('vscode')` keeps it and the next `front('ghostty')` turns it.
  - regression (passes today): `another app settling in front after the terminal app closed turns the page`.
- [ ] **Step 2: Write the tests**, over the real `ObservedSource` with `outer: createTmuxOuter(…)` and
  `actions.adapters: [createTmuxAdapter(…)]`, a fake `run` answering `display-message` and `list-clients -t <pane>`, and
  Terminal as the terminal app (the `TABLE`, `CLIENT_CHAIN`, `says` and `places` shapes of `hosts/tmux.spec.ts` 400-450;
  `ObservedDeps` as `hosts/observed.spec.ts setup` builds them). Two hooked sessions in panes `%3` (client in Terminal) and
  `%4` (none). The client gone is `list-clients` answering `''` and a `turn-start` ingested 5 s of the lookup's clock
  later (`OUTER_EVERY_MS` holds its last answer). `actions.open` is a promise the test settles.
  - regression: `the lookup lands with no client before the swipe`; red: `… during its open` (the hook ingested while
    `actions.open` is pending); red: `… after it`. In each: `shown: 'tmux'`, the row is still in the last list with
    `host: 'tmux'`, no list without it was sent, and the record is the agent swiped to.
  - regression: `on Terminal's own page the lookup takes the row off: with another agent there the page stays; with none
    left the page turns` (`switched · empty`).
- [ ] **Step 3: Show the red on the base**, in a throwaway worktree:

  ```bash
  BASE="$(mktemp -d)/base" && git worktree add --detach "$BASE" aa9e2aea23
  cp cli/src/cable/cableSession.spec.ts "$BASE/cli/src/cable/" && ln -s "$PWD/cli/node_modules" "$BASE/cli/node_modules"
  (cd "$BASE/cli" && npx vitest run src/cable/cableSession.spec.ts -t "a Pro's swipes over the real host")
  git worktree remove --force "$BASE"
  ```

  Expected: each test named red above fails, each named regression passes. One that says otherwise is reported, not
  adjusted.
- [ ] **Step 4: Run** `cd cli && npx vitest run src/cable/cableSession.spec.ts` on the branch — pass, three times in a row.
  **Step 5: Commit** (one commit, its message naming the red tests and the base).

### Task 5: the Pro keeps its list when it did not hear the new one whole (§6, firmware)

**Files:**
- Modify: `devices/harness-pro/firmware/main/cable/pro_cable.c` (`track_seq` 384, `handle_agent` 418,
  `handle_agents_end` 443, `session_up` 873, `session_down` 912, the `agents.begin` line 948, `link_resync` 1046)
- Test: `devices/harness-pro/firmware/test/test_pro_cable.c`, `devices/harness-pro/firmware/test/test_ph_glue.c`
- Modify: `devices/harness-pro/docs/cable.md` §7

**Depends on:** none. **Effort:** high.

**Interfaces:**
- Produces: `static uint32_t s_agents_gaps` (the gap count at `agents.begin`) and `static bool s_agents_torn`, both of the
  cable_link task alone:
  - `agents.begin`: `s_agents_gaps = s_seq_gaps`, as it opens the list. A gap before it does not tear this list.
  - `track_seq`: a gap counted while a list is open sets `s_agents_torn` (a lost `agents.end` is seen at the next frame).
  - an `agent` or `agents.end` with no list open, while `s_seq_on`: `s_agents_torn = true` (a lost `agents.begin`).
  - `handle_agents_end`: with `s_seq_gaps != s_agents_gaps` it closes the list, installs nothing, sets torn and logs
    `ESP_LOGW(TAG, "agents: torn %d", s_agent_count)`. Otherwise it installs as today and clears torn.
  - `link_resync`: its first test also passes while torn; what it sends and its 2 s stay; during `fw_update_active()` it
    drops the one-shot loss as today and keeps torn.
  - `session_down`, and `session_up` where it drops a half-streamed roster, clear torn. With `s_seq_on` false nothing is
    ever torn.

- [ ] **Step 1: Write the failing host tests** in `test_pro_cable.c` (`feed`, `reset`, `now_us`, a welcome with `seq:0` and
  `resync`; a first whole list of two so there is one to keep):
  - `torn_list_is_kept_back`: a lost `agent`: no `EV_AGENTS`, one `resync` at the tick. Red (installed with one row).
  - `a_lost_begin`, `a_lost_end`: no `EV_AGENTS`; `resync` at the tick, nothing at +1,999 ms, `resync` again at +2,000 ms and
    at +4,000 ms while no list comes. Red (asked once).
  - `a_whole_list_stops_the_asking`: after a torn one, a whole list: `EV_AGENTS` with its rows, and no `resync` 10 s on.
  - `a_gap_before_the_begin_tears_nothing`; `a_lost_ping_inside_a_list_tears_it` (Review Focus 4).
  - `torn_without_resync_asks_the_old_way`: a welcome with `seq` and no `resync`: `swarms.list` and `agents.list` every 2 s
    until a whole list (Review Focus 4).
  - `torn_during_a_transfer`: `offer_active`: nothing asked; after it, asked (Review Focus 5).
  - `the_session_ends_the_asking`: `end_session()`, a new welcome, a tick: none. A welcome that names another machine: none
    but its own `machines.list` and `agents.list`.
  - `no_seq_is_as_today`: a welcome without `seq`, a list whose frames carry a hole: installed, nothing asked.
- [ ] **Step 2: Write the glue's regression tests** in `test_ph_glue.c` (they pass today: the glue does not change; they pin
  what a list kept back means for it): `a_kept_list_keeps_the_room`: in ChatGPT's room on `a6`, an `apps` frame saying the
  same app and no roster: the room stays on `a6`; `a_torn_pick_opens_when_the_whole_list_lands`: `pick_codex()`, the `apps`
  frame of the pick, no roster (2 s), then `ring_roster()` inside `POD_LANDING_MS`: Home until then, then the first
  agent's room with no `agent.open`.
- [ ] **Step 3: Run** `bash devices/harness-pro/firmware/test/run.sh` — `test_pro_cable` fails at the first red test.
- [ ] **Step 4: Implement**, and §7 of `cable.md`: after the `seq` bullet, that a list with a gap between its `agents.begin`
  and its `agents.end`, or heard without one of them, is not installed (the Pro keeps the one it has and logs
  `agents: torn <rows heard>`), and that `resync` is then sent every 2 s, outside a transfer, until a whole list lands or the
  session ends. A frame lost with no later one yet is found by the CRC counter or by the next `ping` (5 s).
- [ ] **Step 5: Run** `run.sh`, `python3 devices/harness-pro/firmware/test/test_tree_isolation.py` and
  `python3 devices/harness-pro/firmware/test/test_fonts.py` — pass. **Step 6: Commit** red, then code with the doc.

### Task 6: the docs that §§1-4 and §7 make untrue

**Files:**
- Modify: `cli/AGENTS.md` (the devices row: "on a dial that shows one app's ring (`appFilter`), a row names as its `host` …"),
  `docs/plans/2026-11-26-dial-mux-host-pages-design.md` (a line at the top),
  `docs/plans/2026-11-20-dial-orca-pick-choose-pane-design.md` (a line at the top), `devices/harness-pro/docs/cable.md` §2 (the
  `members-v1` row)

**Depends on:** none (it shares `cli/AGENTS.md` with task 2 and `cable.md` with task 5). **Effort:** medium. No failing test:
one commit.

- [ ] **Step 1:** The AGENTS.md sentence becomes: "on a dial that shows one app's ring (`appFilter`), every row names as its
  `host` the page it is shown on, whatever its own (tmux, herdr, Zellij, the unknown terminal), while the single ring keeps
  each agent's own; a tap keeps the page shown when it lists the agent, else turns to the agent's first page, its terminal
  app's; a Harness Pro (`swarms: 'members-v1'`) is sent a ring whole, never in two steps, and its `agent.open` of an agent
  it holds is its move, as the round dial's `focus` is".
- [ ] **Step 2:** The 2026-11-26 design, under its date line: `Replaced in part by
  [a swipe stays in the app the person picked](2026-11-30-pro-app-swipe-design.md): a tapped notice keeps the page shown when
  it lists the agent (§1 there; here "Which app…", §1's appOf), and every row of a ring names the page shown (§3 there; here
  §2), and a later front report of an app the dial brought after the one just reported is the dial's too (§7 there; here
  §6).` The 2026-11-20 split design, under its title: `A Harness Pro is not sent a split since
  [2026-11-30](2026-11-30-pro-app-swipe-design.md) §4.` `cable.md` §2, the `swarms: "members-v1"` row, at its end: `A ring
  goes to such a device whole, never in two steps, and its agent.open with no reason, of an agent in the list it holds, is
  recorded as its move.`
- [ ] **Step 3: Check** `git diff --stat` names these four files, and each link resolves. **Step 4: Commit.**

### Task 7: two brings before either app came forward (§7, the filter and the opener)

**Files:**
- Modify: `cli/src/cable/hosts/appFilter.ts` (`cancelDialBrings` and `dialApp` 77-80, `dialBrings` 110-118, `front` 120-129,
  `settle` 171-174), `cli/src/cable/hosts/open.ts` (`bringing` 65-68 and its five calls: 118, 135, 145, 152, 185)
- Test: `cli/src/cable/hosts/appFilter.spec.ts` (the describe of `tmuxPicked`, 723-840), `cli/src/cable/hosts/open.spec.ts`
  (1258-1326)

**Depends on:** none (starts once the open question is answered). **Effort:** high.

**Interfaces:**
- Produces: `AppFilter.dialBrings(app?: string): void`, `OpenDeps.bringing?(app?: string): void`.
- The rule. The window keeps `brought`, the distinct apps brought and not yet come, in the order of each one's last bring,
  and `unreported`: no front report since the last bring (today's rule alone). Its end empties both (one private method).

  ```
  dialBrings(app): (re)arm the one DIAL_BRINGS_MS timer, whose end ends the window; unreported = true;
                   with an app: brought = brought without it, then it
  front(app):      (a repeat returns first, as today) at = brought.indexOf(app)
                   dialApp = unreported || at >= 0 ? app : undefined
                   brought = at < 0 ? [] : brought.slice(at + 1); unreported = false
                   the window ends when brought is empty
  settle(app):     when !unreported the window ends (dials is read first, as today)
  ```

- The app in `open.ts`: `forward(bundle)` gives `frontAppId(bundle)` (frontApp.ts: the name the front report of that bundle
  carries, Alacritty's and Harness's too; the bundles are a closed list, so never `none`); a Linux pick its `app`;
  `raiseWindow` `window?.app`; a pane instead of its app `frontAppId(bundle)`, or with none `windowFor(agentId,
  target)?.app`; `ownerWindow` (Windows Terminal, known by its process alone) nothing. A name that is no front report's
  (`herdr` on Linux) is never matched, so it is today's outcome.

**Why this and not another rule.** A counter leaves a turn behind at each bring whose app is in front already: after three
swipes within A, the person's next two switches are the dial's. A set that drops only the app reported leaves A in it at
`b A, b B, f B` with A in front, and the person's way back to A is the dial's. Dropping the app and all brought before it,
moving a re-bring to the end, and ending at the first report of an app not brought and at a settle, leaves neither. The
rule reads no `lastFront`, so a stale one changes nothing.

Run on the real `AppFilter` and the changed copy (2026-11-30), tmux's page picked (`b` is a bring, `f` a front report,
`1 s` a settle; the page after the last settle; `held` is tmux's page kept):

| # | In front | Sequence | Today | New | Why it is not worse |
|---|---|---|---|---|---|
| 1 | C | b A, b B, f A, f B | B | held | the bug: both are the dial's |
| 2 | C | b terminal, b A, f terminal, f A (`terminal`: Alacritty) | A | held | the same |
| 3 | C | b A, b B, f A, b A, f B, f A | A | held | the same: each report is an app brought and not yet come |
| 4 | A | b A ×2 or ×3, f B | held | held | one window: the first report is the dial's, as today |
| 5 | A | b A ×2 or ×3, f B, f C | C | C | the second report is the person's |
| 6 | A | b A ×3, f B, 1 s, f C | C | C | the same, after the settle |
| 7 | A | b A ×3, f B, 1 s, f A | A | A | B was not brought: it ended the window, A's entry too |
| 8 | A | b A ×3, f B, f A | held | held | back where it was before the settle: no page turns (A is the settled app) |
| 9 | A | b A ×3, 2 s, f B | B | B | the window is over |
| 10 | A | b A, b B, f B, 1 s, f A | A | A | B's report dropped A, brought before it |
| 11 | A | b A, b B, f B, f C | C | C | the window ended at B |
| 12 | C | b A, b B, f B, f A (reversed) | A | A | B's report dropped A: today's outcome |
| 13 | C | b A, b B, f B (A's missing) | held | held | |
| 14 | C | b A, b B, f A, f C (B's missing) | held | held | C is the settled app; C's report is the person's and ends the window |
| 15 | C | b A, b B, f A, f B, 1 s or not, f A | A | A | each report used its own entry once |
| 16 | C | b A, b B, f A, 1 s, f B | B | B | A stayed: its settle ended the window, so a later B is today's |
| 17 | C | b A, b B, f none, f A, f B | B | B | an app not brought uses the one window, once, as today |
| 18 | C | b A, b B, b A, f A, f B | B | B | A's last bring is after B's: ambiguous with a merged report, so today's |
| 19 | C | b A, b B, b A, f A, f B, f A | A | A | the same: not fixed, not worse |
| 20 | C | b ?, b A, f none, f A | A | A | an app not named: today's |
| 21 | C | b A, b ?, f A, f terminal | held | held | `terminal` is the person's, as today; no agents there, so no page |
| 22 | C | b A, b B, 2 s, f A | A | A | the window is over |

Every sequence of up to six steps 50 ms apart over `b A, b B, b ?, f A, f B, f X, 1 s, 2 s` (181,134, each from five starts:
picked and default page, A or another app or none settled, with and without list reads): the new rule never turns
a page today's holds, and it holds one today's turns in one shape alone: X and Y brought, X's last bring before Y's, then X reported, then Y with
nothing between and no settle, inside 2 s of the last bring. That shape is row 1. Whether the person's hand made those two
reports instead is the open question.

- [ ] **Step 1: Write the failing tests** in `appFilter.spec.ts`, by `it.each` over the table's rows (`Ghostty`, `iTerm2`, `VS
  Code` for A, B, C, each with an agent and tmux with more; what is in front settles, tmux's page is picked, then the steps
  50 ms apart, the last settle, `shown()`; a row with `or` is one test each). Red: rows 1, 2 and 3, where `dialFront` is
  called once; the others pass today and stay. Besides:
  - `one timer, ended with the window`: after row 1, after row 5, after row 16 and after 2 s, `vi.getTimerCount()` is 0 once
    the settles ran; `dialBrings('iterm')` three times leaves one.
  - `the default's page, not picked`: rows 1, 5, 7 and 10 again on tmux's page shown by the default, with
    nothing settled before.
  - `on an app's own page nothing is held`: `pick('ghostty')`, row 1: iTerm2's page and no `dialFront`, as today.
  - Existing tests call `dialBrings()` with no app and stay unchanged.
- [ ] **Step 2: Write the failing tests** in `open.spec.ts`: `sequenced`'s `bringing` pushes `bringing <app>` (`bringing` with
  none), and the two tests expect: macOS `terminal-app`, `terminal-app`, `iterm`, `harness`; a bundle `org.alacritty`:
  `terminal`; Linux `wezterm`, `wezterm`, `iterm`; Windows: the window by its process none, then `terminal-app`, `harness`;
  a pane instead of its app `terminal-app`, and on Linux with no bundle its window's `wezterm`.
- [ ] **Step 3: Run** `cd cli && npx vitest run src/cable/hosts/appFilter.spec.ts src/cable/hosts/open.spec.ts` — they fail as
  said. **Step 4: Implement.** `DIAL_BRINGS_MS`'s and `dialBrings`' comments say the rule and why (two quick swipes across
  two apps, 2026-11-30); `front`'s "any app is the dial's" stays, for the first report.
- [ ] **Step 5: Run** the two specs, `src/cable/cableHost.spec.ts` and `npm run typecheck` — pass. A row that answers otherwise is
  reported, not adjusted. **Step 6: Commit** red, then code.

### Task 8: the app a bring names reaches the filter (§7, the wire)

Apart from task 7 so that 7 can run beside 1 and 2.

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (`dialBrings` 883-888: `dialBrings(app?: string)`, passed on),
  `cli/src/services/devices.ts` (887: `bringing: (app) => cableHost.dialBrings(app)`)
- Test: `cli/src/services/devices.spec.ts` (describe "a pick of tmux's page", 8486)

**Depends on:** 7. It shares `cableHost.ts` with 1 and 2. **Effort:** high. `devices.ts` is the one way the opener reaches
the filter, so it cannot be left out; it selects `cli-core` (Verification 2), which needs the PM's Mac turn.

- [ ] **Step 1: Write the failing test** `two opens, both apps brought before either came forward, keep tmux's page`:
  `dialWith()`, `settle('ghostty')`, `pickApp('tmux')` `'switched'`; `openAgent(observedAgentId('claude', 'sess-t'))`, then
  `openAgent(PLAIN)` (the runs are `open -b com.apple.Terminal`, `open -b com.googlecode.iterm2`);
  `listener.front('terminal-app')`, `settle('iterm')`: one `[device] app filter: front · dial`, `shown` is `tmux`; then
  `settle('terminal-app')`: `shown` is `terminal-app`. Red (run 2026-11-30 on the base: no `front · dial` line).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/services/devices.spec.ts -t "a pick of tmux's page"` — fails as said.
  **Step 3: Implement** the two lines. **Step 4: Run** the same, `src/cable/cableHost.spec.ts` and `npm run typecheck` — pass.
  **Step 5: Commit** red, then code.

---

## Checked in the code

- **A row's `host` other than the page shown** is relied on by one test, `cli/e2e/dialAppFilter.e2e.ts:231` (task 1). The only
  readers of a row's `host` are `cableSession.reportShown` (921: the app Orca's plugin shows; a Zellij agent was "Zellij", a
  Linux one "Other", now the page's app) and the round dial's face and "See it in" hint (`ui_habitat.c` 1221, 3133). Scroll
  goes by id; `hostOf`, refusals, notices, usage and `present` read `HostAgent.host`. On the window's tab rows carry none.
- **The split gone for a Pro**: `holdsStep2` stays false (`splitAt` is set by a split alone); `heldNone` still lands an attach
  and an emptied list. One thing goes with it: proposal 1.
- **The record at `agent.open`**: `armFocusEcho` is a no-op for `board: 'pro'`; `reportShown` tells the host the agent at once
  (scroll and Orca's plugin no longer wait for the open's end); `pickLanded` lands where the Pro is; a follow of that agent
  is silent. Its two bad meetings are in task 3: a finished open after the next swipe, and a report before the open acts.
- **A loss only the CRC counter saw** needs nothing more: `agents.end` is after every `agent`, so the gap is seen at it at the
  latest, and a lost `agents.end` installs nothing and is marked at the next frame (a `ping` at most 5 s on); the CRC
  counter asks the first `resync` meanwhile. A frame the guard or the parser refuses counts as a gap today too; no list
  frame the daemon sends can be refused (`dialJson`, the size cap that takes no `seq`), so a list cannot be torn for good by
  one. A keepalive welcome inside a list restarts the count, so a loss just before it is not seen, as today.
- **The clientless cases**: `appFilter.shown()` keeps `tmux` while one agent has it (`has(counts.all)`; `givesWay` needs a
  default page with no known agent); `AppRings` keeps the agent's place, as its id and tmux's ring stay; `landOuter` with no
  client keeps `nest: 'tmux'`. A tap's own fresh read of a clientless pane lands nothing by design (`observed.ts` 789-803), so
  an agent leaves its terminal app's page at its next turn's or session's hook, not at the close itself.
- **The public eval**: no scenario or grader encodes a page turn at a tap. I7, I13 and I15 tap on tmux's or herdr's page and
  grade the open alone; none picks Orca, none has Zellij. A public scenario for a Pro is not cheap (the loopback dial and the
  grader's face are the round dial's carousel), so task 4 covers it.

## Verification

Heavy runs (2 and 4-6) wait for the PM's go, one at a time, never beside an eval.

1. **Types and units**, on the final head: `cd cli && npm run typecheck && npx vitest run src/cable/cableHost.spec.ts
   src/cable/cableSession.spec.ts src/cable/hosts/appFilter.spec.ts src/cable/hosts/open.spec.ts
   src/cable/hosts/select.spec.ts src/services/devices.spec.ts`. Expected: pass.
2. **Local gates PR CI does not run:** `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` on
   the final head answers `cli-core` (`npm run test:core`, for task 8's line of `devices.ts`; checked 2026-11-30), and nothing
   else. `python3 scripts/local-checks.py --run` on a clean tree, on the PM's Mac turn, and its receipt is in the pull
   request's text before the push. `cli/src/cable/` alone selects no gate.
3. **The Pro's host tests, locally** (no board; `IDF_PATH` default `~/esp/esp-idf-5.5.4`): `bash
   devices/harness-pro/firmware/test/run.sh`; `python3 devices/harness-pro/firmware/test/test_tree_isolation.py`; `python3
   devices/harness-pro/firmware/test/test_fonts.py`; the golden screens, unchanged, with both fonts: `bash
   devices/harness-pro/firmware/test/golden.sh --check` and `PRO_FONT=fonts/LiberationSans-Regular.ttf bash
   devices/harness-pro/firmware/test/golden.sh --check`. On GitHub: `firmware-checks`, `pro-golden` and `pro-firmware-build`,
   by path.
4. **The IDF build, left for the PM:** `. ~/esp/esp-idf-5.5.4/export.sh && cd devices/harness-pro/firmware && idf.py -B build
   -DPROJECT_VER=0.0.99-pod build`. Expected: `build/harness_pro.bin`, below the 8,257,536 B partition; its size against
   `docs/size-baseline.txt` and its SHA-256 go to the PM with the path. No flash, no monitor, no serial port.
5. **End to end on this Mac**, isolated by the harness (a throwaway home, data folder, port and private tmux server a daemon,
   fake Claude Codes, fake dials on pseudo-terminals, a fake `open`, signed out; never the daemon on 18473, `~/.claude`,
   `~/.codex` or a real app): `cd cli && TMPDIR=/tmp E2E_BUNDLE=1 npx vitest run --config vitest.e2e.config.ts
   e2e/dialAppFilter.e2e.ts e2e/dialProApps.e2e.ts e2e/dialTmuxTerminal.e2e.ts e2e/dialOrcaFullRing.e2e.ts
   e2e/dialStream.e2e.ts`. Seen: all pass; a Zellij row on Ghostty's page says `ghostty`; the round dial's Orca ring over
   sixteen tiles still goes in two steps; Orca brought forward by hand is still narrowed. On GitHub `linux-e2e` runs
   `dialAppFilter` by path; the others by hand only if the PM hands out the turn (**CI → Run workflow**, `scope=linux-e2e`,
   `e2e_files`; `dialTmuxTerminal` is macOS only).
6. **The dial eval on the PM's Mac turn** (fakes only): `cd cli && TMPDIR=/tmp npm run eval:dial-apps -- --tier a`, then
   `--tier b`. Expected: wrong-session sends 0 and no app below `baseline.json`. A drop is reported to the PM by app and
   dimension, before and after, from the report alone; nothing of the eval is edited for it. No workflow runs tier B by hand;
   PR CI runs its six files on Linux for `cli/src/cable/hosts/` and `devices.ts` (7), but not iTerm2's and not tier A's.
7. **PR CI, by path:** `cli-typecheck`, `cli-tests`, `companions`, `pty-checks`, `firmware-checks`, `pro-firmware-build`,
   `pro-golden`, `cross-read-scan`, `windows-e2e` on x64 (`cli/src/cable/`), `linux-e2e` (`dialAppFilter.e2e.ts`, and for
   `hosts/` and `devices.ts` the eval's six: `dialAppEvalClaude`, `Chatgpt`, `Vscode`, `Cursor`, `Orca`, `HeldOut`), and for
   `hosts/` `dial-hosts` (the real WezTerm, kitty, Zellij, tmux and herdr on Linux). Expected: `ci/required` green. §§1-5 and
   §7 hold no platform call: Linux and Windows are proven by it.
8. **Needs Diego (his Pro, his Mac, his eye).** After the merge, once a CLI release he allows reaches his daemon by its own
   update: cli/AGENTS.md lets no test touch the machine's own daemon, so not before. On firmware 0.1.16 and the new CLI:
   (a) herdr picked, the five sessions swiped through, two of them in a herdr terminal inside another app: that app comes
   forward at each and the Pro stays in the room, never on the picker; (b) tmux picked, its two sessions swiped back and
   forth, one detached: the same; (c) Orca picked: as many sessions as its card says, all swiped, also after Orca came
   forward; then another app and back to Orca by hand: the worktree on screen alone; (d) an app picked with more than
   sixteen sessions between it and the one before: its room opens at once; (e) tmux or herdr picked, quick swipes across
   sessions of two and three apps: the Pro stays in the room; then another app by hand: the page turns. Then, once the PM flashed the build of 4:
   (f) a day of use with `seq_gaps` moving: no room closes by itself, and `agents: torn` in the dial's log is followed by a
   whole list within a few seconds.

## Proposals for the final report

1. **A pick that used to split no longer lands by the daemon** (§4; `cableSession.ts` 3132-3142). Step 2 of a split found the
   dial holding none and sent `focus <first row>`, so the record and the shown agent were right after such a pick. The ring
   sent whole lands as every other pick does today: the Pro opens the first row by itself, the record keeps the old agent
   and the host hears no shown agent until the first swipe, so a scroll there is skipped (`scroll · skipped · no agent`).
   The PM's answer (2026-11-30): left, as any pick that did not split already does that. The proposal: in `app.pick`, for a
   Pro, record the agent `pickLanded` is told (one line), together with a Home the person went back to holding against it:
   today a list push re-asserts the record, and a Pro put back on Home 0.8 s ago is moved into that room
   (`POD_FOLLOW_ECHO_MS`), as after any swipe.
2. **A hook's lookup that could not be read takes the agent off tmux's page** (`hosts/tmux.ts` 352-354, `observed.ts` 1169-1185): a
   hung tmux, an unreadable process table or pane answers `{}` with no `nest`, and `landOuter` drops the last confirmed one;
   with iTerm2's bundle id in the hints the row goes to iTerm2's page, and the Pro's room on tmux's closes. Not in Diego's
   log (no `tmux client · not read`), and today's behavior. Smallest fix: an unread answer keeps what the same caller's last
   ask landed. The PM's answer (2026-11-30):
   not here.

## Open questions

1. **The one ambiguity task 7 cannot choose today's outcome for.** The PM's two conditions hold with no exception (table rows
   4-9, 15 and 17). But the sequence to fix (`b A, b B, f A, f B`) is, report for report, also this one: the dial brought A,
   then B, one of the two reported nothing (its `open -b` failed, or B was in front and A's coming was merged), and inside
   2 s of the last bring the person's own hand went to A, left it within 1 s, and went to B. Today that shows B's page; the
   new rule keeps tmux's or herdr's page, on the agent the person swiped to last, which is in B, until their next switch.
   Every rule that fixes the bug has this case, as nothing the filter hears tells the two apart; the exhaustive run shows
   it is the only one. A settle of A, any other app between, the other order or a third report is today's outcome.
   Recommended: yes, take it. On a no, tasks 7 and 8 and their two cases in task 4 go, with the spec's §7, and the rest of
   the plan stands.
