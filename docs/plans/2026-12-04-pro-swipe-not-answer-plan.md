# A Harness Pro swipe is not a tap — Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **devcrew phase 3**, task by task, each task test-first (a red
> commit, then the code commit; the docs task is one commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a Pro's sideways swipe says `agent.open` with `reason: "swipe"`, and the daemon takes it as a move and an open
but never as a tap: no `tapped`, no `openEnded`, no `tappedUnlisted`, and (Task 6, droppable) no Desktop start.

**Architecture:** the firmware marks the open `step` emits (`pod_out_t.swipe`) and `pro_cable_send_open` writes the
reason. The daemon's session reads `swipe` into a flag beside `reason` (which stays undefined, so the move, the app turn
and the face move work as today) and passes it to `openAgent` as a fourth argument; the host keeps the open and drops the
three counting calls. No core change, no new process, no `hello` feature.

**Tech Stack:** C11 firmware with host tests (`cc`, Python harnesses) in `devices/harness-pro/firmware/`; TypeScript
(vitest) in `cli/src/cable/`.

**Spec:** `docs/plans/2026-12-04-pro-swipe-not-answer-design.md` (approved as written). Read it beside this plan.

**Base:** `fix/pro-swipe-not-answer` at `f2b6dceda5`; every line number below is of that head. `F` stands for
`devices/harness-pro/firmware`. **RUN** stands for `bash F/test/run.sh` (every Pro host test; it reads only the SDK's
cJSON source, from `$HOME/esp/esp-idf-5.5.4` by default, and needs plain `python3` with Pillow). Never build with
ESP-IDF (`idf.py`): the orchestrator builds the image from the final head's SHA.

## Global Constraints

- Wire: `{"t":"agent.open","agentId":"a1","reason":"swipe"}`, keys in that order, byte for byte. Never with a row `id`:
  the firmware sends nothing and returns false for a swipe with a non-empty row id. Every other `agent.open` is unchanged.
- Daemon: `swipe` is not an `OpenReason` (`'question'` stays the only one). `reason` stays `undefined` for a swipe. Any
  other unknown reason still reads as a tap. The window's `dial_open` carries no reason for a swipe (`opened(machineId,
  agentId, undefined)`).
- A swipe keeps `taps++`, `brings++` and the `endWaiting({ outcome: 'failed', code: 'desktop_no_window' })` of a tap
  still waiting (the last open wins). A tap's calls and counts are unchanged, and its `openAgent` argument list is
  today's (`agentId, reason, ...row`): existing specs assert it exactly.
- Firmware frames stay under the 1 KB cap of the cable task (`run.sh` `cable_task`, `test_pro_app.py`'s guard).
- No agent id, row id or card text in a new log line beyond the format `cable: open <machine>/<agent> (...)` already uses.
- CLI tests: `cableSession.spec.ts` and `cableHost.spec.ts` follow their own style (`vi.waitFor` is used there today;
  `settle()`); `devices.spec.ts` is not touched. No fixed sleeps.
- Platforms: firmware is the Pro's alone; the CLI change is platform-neutral (macOS, Linux, Windows run the same code).

## Review Focus

1. **An unknown reason** (`"reason":"bogus"`, a newer firmware's value): still a tap, `tapped` and `openEnded` called as
   today. Test in Task 4.
2. **A swipe while a tap waits for Desktop's window:** the waiting tap still ends `desktop_no_window` and is counted; the
   swipe counts nothing of its own. Test in Task 3.
3. **A tap still waiting in another app's source, superseded by a later swipe** (`taps++`): the tap answers
   `superseded` and counts no end, and the swipe counts none either, so that tap has no `dial_open_*` at all. This is
   the spec's rule (the swipe keeps `taps++`); the test pins it so a reviewer sees it. Test in Task 3.
4. **The card's name over the agent's own screen** (`pod_glue.c:460`, `out_of(POD_FX_AGENT_OPEN, a->id, "")`) stays a
   tap: `swipe` false. Test in Task 1 (`test_ph_glue.c`).
5. **A swipe from the voice screen** (`step` while `talking`) emits `VOICE_ABORT`, never an open, and carries no
   `swipe`. Test in Task 1.

---

## Task 1: Firmware — the nav marks a swipe's open

**Effort:** medium. **Depends on:** none.

**Files:**
- Modify: `F/main/pod/pod_nav.h:82-86` (`pod_out_t`, the comment above `pod_nav_act`)
- Modify: `F/main/pod/pod_nav.c:150-171` (`step`)
- Test: `F/test/test_pod_nav.c` (new `nav_test_open_swipe_flag`, `leave_case` at :152-165, `main` at :1494)
- Test: `F/test/test_ph_glue.c:2686-2697` (`tap_pane_row_own_agent`)

**Interfaces:**
- Produces: `typedef struct { pod_effect_t fx; char agent[ID_MAX]; char row[16]; bool swipe; } pod_out_t;` —
  `swipe` true only on the `POD_FX_AGENT_OPEN` that `step` (POD_A_PREV/POD_A_NEXT on an Agent or Recap frame) returns.
  Every other constructor (`out_none`, `out_fx`, `pod_glue.c` `out_of`, `(pod_out_t){0}`) leaves it false.

- [ ] **Step 1: Write the failing tests**

  In `test_pod_nav.c`, add `nav_test_open_swipe_flag` and call it from `main`:
  - `fresh(); to_agent(0, 0);` then `o = act(POD_A_NEXT, 0, 0)`: `o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a2") && o.swipe`;
    `o = act(POD_A_PREV, 0, 0)`: `o.fx == POD_FX_AGENT_OPEN && !strcmp(o.agent, "a1") && o.swipe`.
  - `fresh(); act(POD_A_OPEN_TAB, 0, 0); o = act(POD_A_OPEN_AGENT, 0, 0)`: `o.fx == POD_FX_AGENT_OPEN && !o.swipe`.
  - `fresh(); o = act(POD_A_ENTER_TAB, 0, 0)`: `o.fx == POD_FX_AGENT_OPEN && !o.swipe`.
  - `fresh(); pod_model_unread_add(&M, "a3", "Gamma", "It works.", 20, 21); act(POD_A_INBOX, 0, 1); o = act(POD_A_OPEN_NOTIF, 0, 2)`:
    `o.fx == POD_FX_AGENT_OPEN && !o.swipe`.
  - `fresh(); o = act(POD_A_FOLLOW, pod_model_find(&M, "a4") - M.agents, 0)`: `o.fx == POD_FX_AGENT_OPEN && !o.swipe`.

  In `leave_case`, extend the check at :159 to `o.fx == POD_FX_VOICE_ABORT && !strcmp(o.agent, "a2") && !o.swipe`
  (Review Focus 5). In `tap_pane_row_own_agent`, extend :2696 with `&& !o.swipe` (Review Focus 4).

- [ ] **Step 2: Run them to verify they fail**

  Run: `bash F/test/run.sh`
  Expected: FAIL at the compile of `test_pod_nav.c` (`no member named 'swipe' in 'pod_out_t'`).

- [ ] **Step 3: Add `bool swipe` to `pod_out_t` in `pod_nav.h`; set it in `step` on its open**

  `step` sets `o.swipe = true` only where it sets `o = out_fx(POD_FX_AGENT_OPEN, to->id)` (:168). Say it in the
  `pod_out_t` comment (:82) and in the `pod_nav_act` comment (:86): the open a sideways swipe emits is marked, so the
  cable can tell it from a tap.

- [ ] **Step 4: Run them to verify they pass**

  Run: `bash F/test/run.sh`
  Expected: every suite PASS, `Pod nav: PASS (<n> checks)` with the new checks counted.

- [ ] **Step 5: Commit** (`F/main/pod/pod_nav.h F/main/pod/pod_nav.c F/test/test_pod_nav.c F/test/test_ph_glue.c`)

## Task 2: Firmware — the cable writes `reason: "swipe"`

**Effort:** high. **Depends on:** Task 1 (`pod_out_t.swipe`).

**Files:**
- Modify: `F/main/cable/pro_cable.h:16-18` (signature and comment)
- Modify: `F/main/cable/pro_cable.c:278-286` (`pro_cable_send_open`)
- Modify: `F/main/app/pro_app.c:157-162` (`perform`)
- Test: `F/test/test_pro_cable.c:697-703` and `:1818-1829` (`sends_needs`)
- Test: `F/test/test_pro_app.py` (stub :120, `R` :111-115, `tap_by_nav` :225, `swipe_steps_panes` :389-400,
  `follow_waits_out_the_users_touch` :1119-1123)
- Modify (stub only): `F/test/test_pro_voice_gate.py:115`, `F/test/stress_pro_app.c:65`

**Interfaces:**
- Consumes: `pod_out_t.swipe` (Task 1).
- Produces: `bool pro_cable_send_open(const char *agent_id, const char *row_id, bool swipe);` — `swipe` adds
  `"reason":"swipe"` after `agentId`; false, sending nothing, for `swipe` with a non-empty `row_id`; NULL or `""` row
  with `swipe` is no row. `perform` calls `pro_cable_send_open(o->agent, o->row, o->swipe)`.

- [ ] **Step 1: Write the failing tests**

  `test_pro_cable.c`: every existing call takes `false` (:698, :702, :1824-1829, bytes unchanged). In `sends_needs`
  after :1829, `reset()` then:
  - `pro_cable_send_open("a1", NULL, true) && nsent == 1` and
    `!strcmp(sent[0], "{\"t\":\"agent.open\",\"agentId\":\"a1\",\"reason\":\"swipe\"}")`;
  - `pro_cable_send_open("a1", "", true) && nsent == 2 && !strcmp(sent[1], sent[0])`;
  - `!pro_cable_send_open("a1", "0a1b2c3d", true) && nsent == 2` (a swipe with a row id sends nothing);
  - `!pro_cable_send_open("", NULL, true) && nsent == 2`.

  `test_pro_app.py`: `R` gains `bool open_swipe`; the stub becomes
  `bool pro_cable_send_open(const char *id, const char *row, bool swipe)` and records `R.open_swipe = swipe`;
  `tap_by_nav` passes `o.swipe`. In `swipe_steps_panes`, each of the four swipes also checks `R.open_swipe`. In
  `follow_waits_out_the_users_touch`, after `tap(POD_A_ENTER_TAB, 0)`: `CHECK(R.opens == 1 && !R.open_swipe)`.

  `test_pro_voice_gate.py:115` and `stress_pro_app.c:65`: the stubs take the new signature (`(void)swipe`), nothing else.

- [ ] **Step 2: Run them to verify they fail**

  Run: `python3 F/test/test_pro_app.py`
  Expected: FAIL at compile (conflicting types for `pro_cable_send_open`). `bash F/test/run.sh` fails the same way at
  `test_pro_cable.c` (too many arguments).

- [ ] **Step 3: Implement the signature in `pro_cable.h`/`.c` and pass `o->swipe` in `pro_app.c` `perform`**

  In `pro_cable.c`, refuse `swipe && row_id && row_id[0]` beside the existing checks, then
  `if (swipe) msg_string(&root, "reason", "swipe");` after `agentId`. The header comment says: a sideways swipe to the
  agent, which the daemon takes as a move and an open, never a tap; never with a row id.

- [ ] **Step 4: Run them to verify they pass**

  Run: `bash F/test/run.sh` — Expected: every suite PASS (it runs `test_pro_cable`, `test_pro_app.py` and
  `test_pro_voice_gate.py`).
  Run: `bash F/test/stress_pro_app.sh` — Expected: exits 0, no sanitizer report.

- [ ] **Step 5: Commit** (the seven files above)

## Task 3: CLI host — a swipe opens and counts nothing

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (wiring docs :130-174, `waiting` :730-756, `openAgent`/`startDesktop` :1247-1311)
- Test: `cli/src/cable/cableHost.spec.ts` (beside :995-1027, and in `describe('a tap on a Harness agent with no
  window')` :1043-1324, reusing its `setup` and `outsideApp`)

**Interfaces:**
- Produces: `openAgent(agentId: string, reason?: OpenReason, rowId?: string, swipe?: boolean): void | Promise<void |
  'superseded' | { ok: false; error: string }>`. For `swipe`: `taps++`, `brings++`, `endWaiting(desktop_no_window)` as a
  tap; no `tapped`; another app's agent opens through `openThrough` with its result and error returned as today but no
  `openEnded`; no machine: the log line, no `tappedUnlisted`, no `openEnded`; a window: `opened(machineId, agentId,
  undefined)`, no `openEnded`.
- Desktop start for a swipe with no window (kept here, removed by Task 6): `startDesktop` takes `swipe`, the `waiting`
  entry remembers it (`{ machineId, agentId, swipe, cancel }`), and both places that end a waiting open skip
  `openEnded` for a swipe: `endWaiting` (window came, launch failed, a later tap, the agent left the list) and the
  `HARNESS_OPEN_WAIT_MS` timer (which still clears `waiting` and calls `desktopTimedOut`). Chosen because every end of a
  waiting open goes through those two places, so one field covers them all.

- [ ] **Step 1: Write the failing tests**

  Beside :1011, `it("a swipe opens an agent of any app and is no tap: neither tell, and no open end")`: wiring with
  `sessions`, `opened`, `tapped`, `tappedUnlisted`, `openEnded` spies, registry `host.harness` + an outside source
  holding `o1` whose `focus` is a spy answering true, `onTab(host, ['h1'])`, `await host.listAgentSnapshot()`; then
  `openAgent(id, undefined, undefined, true)` for `o1`, `h1`, `ghost`. Expect: `focus` called once with `o1`; `opened`
  calls `[['mine', 'h1', undefined]]`; `tapped`, `tappedUnlisted`, `openEnded` not called.

  In the no-window `describe`:
  - `it('a swipe the other app did not open answers the dial and counts no end')`: `outsideApp(false)` →
    `openAgent('o1', undefined, undefined, true)` resolves `{ ok: false, error: <the same text a tap gets> }`; a `focus`
    that throws rejects; `openEnded` not called in either.
  - `it('a swipe with no window starts Desktop as a tap does and counts none of its ends')`: `launchDesktop` called
    once; `onTab(host, [])` → `opened` calls `[['mine', 'h1']]`; `openEnded` not called. Then a fresh `setup()`:
    swipe, `timers[0].run()` → `desktopTimedOut` once, `openEnded` not called. Then `setup({ launchDesktop: async () =>
    false })`: the swipe resolves `{ ok: false, error: 'Harness did not open it.' }`, `openEnded` not called.
  - `it('a swipe ends a tap waiting for Desktop, which counts its end; a later tap ends a waiting swipe, which counts
    none')` (Review Focus 2): tap `h1`, swipe `h2` → `openEnded` calls `[['h1', { outcome: 'failed', code:
    'desktop_no_window' }]]`; fresh setup: swipe `h1`, tap `h2`, `onTab(host, [])` → `[['h2', { outcome: 'ok' }]]`.
  - `it('a tap waiting in its source is superseded by a later swipe: neither counts an open end')` (Review Focus 3):
    as the test at :1213, with the second open `openAgent('c1', undefined, undefined, true)`; expect the tap
    `'superseded'`, `opened` (the sources') `['c1']`, `openEnded` not called.

- [ ] **Step 2: Run them to verify they fail**

  Run (in `cli/`): `npx vitest run src/cable/cableHost.spec.ts -t swipe`
  Expected: FAIL: `tapped`/`openEnded` called for the swipes (the fourth argument is ignored today).

- [ ] **Step 3: Implement `swipe` in `openAgent`, `startDesktop` and the `waiting` entry**

  Update the doc comments of `tapped`, `tappedUnlisted`, `openEnded` (wiring) and of `waiting`/`endWaiting`: a Pro's
  swipe (`swipe`) opens as a tap and is none of them. A tap's path is unchanged.

- [ ] **Step 4: Run them to verify they pass**

  Run (in `cli/`): `npx vitest run src/cable/cableHost.spec.ts` — Expected: PASS, the whole file.
  Run (in `cli/`): `npm run typecheck` — Expected: no errors.

- [ ] **Step 5: Commit** (`cli/src/cable/cableHost.ts cli/src/cable/cableHost.spec.ts`)

## Task 4: CLI session — a Pro's `reason: "swipe"` is a swipe

**Effort:** high. **Depends on:** Task 3 (its test runs on the real host and asserts no `tapped`/`openEnded`).

**Files:**
- Modify: `cli/src/cable/cableSession.ts` (`OpenReason` doc :417-418, host interface `openAgent` :560-573,
  `case 'agent.open'` :1875-1912)
- Test: `cli/src/cable/cableSession.spec.ts` (the `pro()` world :8487-8563, a new test after
  `describe('over a plain source')`'s tests)

**Interfaces:**
- Consumes: `DaemonCableHost.openAgent(agentId, reason?, rowId?, swipe?)` (Task 3).
- Produces: the host interface member `openAgent(agentId: string, reason?: OpenReason, rowId?: string, swipe?:
  boolean)`. The session reads `const swipe = str('reason') === 'swipe'`, keeps `reason` `undefined` for it, and calls
  `openAgent(agentId, undefined, undefined, true)` for a swipe, `openAgent(agentId, reason, ...row)` (today's arguments)
  otherwise. `moved`, `app`/`pickApp` and the `focusAgent` after the open read `reason` as today, so a swipe is a move.
  A frame with both `swipe` and a row `id` that is kept (`row.length`) is a tap on that row: the session sets `swipe`
  only when no row id is kept (orchestrator, 2026-12-04).

- [ ] **Step 1: Write the failing test**

  `pro()` wires a `tapped` spy beside `openEnded` and returns both. New test,
  `it("a Pro's swipe moves and opens, and is no tap: no tapped, no open end; an unknown reason is still a tap")`:
  `pro()` over a source `{ id: 'observed', list: () => [agent('g1', 'ghostty'), agent('g2', 'ghostty')], capabilities:
  () => ({ status: true, voice: false, focus: true, answer: false }), focus }` with `focus = vi.fn(async () => true)`,
  before `'ghostty'`. Then:
  - `port.say({ t: 'agent.open', agentId: 'g2', reason: 'swipe' })`; wait on `focus` called once (the open itself, not
    `openEnded`); `await settle()`; expect `session.focusRecorded()` `'g2'`, `tapped` and `openEnded` not called.
  - `port.say({ t: 'agent.open', agentId: 'g1' })`; wait on `openEnded` called once; expect `tapped` calls
    `[['g1', undefined]]`.
  - `port.say({ t: 'agent.open', agentId: 'g2', reason: 'bogus' })` (Review Focus 1); wait on `openEnded` called twice;
    expect `tapped` called twice.
  - `port.say({ t: 'agent.open', agentId: 'g1', reason: 'swipe', id: '0a1b2c3d' })`; wait on `openEnded` called three
    times; expect the last `tapped` call `['g1', '0a1b2c3d']` (the row id wins: a tap on that row).

  The `swipe` helper at :8546 stays as it is (an open with no reason: a tap, and an older Pro's swipe).

- [ ] **Step 2: Run it to verify it fails**

  Run (in `cli/`): `npx vitest run src/cable/cableSession.spec.ts -t "is no tap"`
  Expected: FAIL: `tapped` called with `'g2'` (the session reads `swipe` as a tap today).

- [ ] **Step 3: Read `swipe` in `case 'agent.open'` and pass it**

  Update the comments at :1876 and :1881-1884 (the Pro now names its swipe; an older Pro's open with no reason is still
  read as its move and a tap) and the interface doc at :568-571.

- [ ] **Step 4: Run them to verify they pass**

  Run (in `cli/`): `npx vitest run src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts` — Expected: PASS.
  Run (in `cli/`): `npm run typecheck` — Expected: no errors.

- [ ] **Step 5: Commit** (`cli/src/cable/cableSession.ts cli/src/cable/cableSession.spec.ts`)

## Task 5: Docs — `cable.md` names the swipe

**Effort:** medium. **Depends on:** none. **Failing test:** none (docs only; one commit).

**Files:**
- Modify: `devices/harness-pro/docs/cable.md:53` and beside `:95`

- [ ] **Step 1: Line 53** (`swarms: "members-v1"` row): "its `agent.open` with no reason and no row `id`" becomes "its
  `agent.open` with no row `id`, and with no reason or `reason: "swipe"`"; the rest of the row is unchanged.
- [ ] **Step 2: Beside line 95**, a paragraph of its own: **`agent.open.reason: "swipe"`** (dial to daemon, optional):
  the person swiped sideways to this agent on its Agent or Recap screen; never with a row `id` (the Pro sends none). The
  daemon opens the agent and records the move, and counts no tap: no dial use beyond the move's, no wait answered on the
  dial, no `dial_open_*`, no unlisted card ended. The window's `dial_open` carries no reason for it. An older daemon
  reads it as a tap; `reason: "question"` keeps its meaning; any other value reads as a tap.
- [ ] **Step 3: Commit** (`devices/harness-pro/docs/cable.md`)

## Task 6: CLI host — a swipe with no window starts no Desktop (droppable)

**Effort:** medium. **Depends on:** Task 3.

Its own task so it can be dropped if the product owner keeps today's behaviour: without it, Task 3's Desktop start for a
swipe stands.

**Files:**
- Modify: `cli/src/cable/cableHost.ts` (`openAgent`'s Desktop branch :1283-1287, `startDesktop`, `waiting`, `endWaiting`)
- Test: `cli/src/cable/cableHost.spec.ts` (Task 3's two Desktop tests)

**Interfaces:**
- Consumes: Task 3's `openAgent(..., swipe)`.
- Produces: in the branch that would start Desktop (`this.swarms === null && !reason && launchDesktop && local`), a swipe
  logs `cable: open ${machineId}/${agentId} (swipe · no window)` and returns `undefined`: no `launchDesktop`, no timer,
  no `opened`, no `openEnded`. Since no swipe waits any more, Task 3's `swipe` field on `waiting`, `startDesktop`'s
  `swipe` parameter and both checks are removed (nothing left behind).

- [ ] **Step 1: Rewrite the failing tests**

  Task 3's `'a swipe with no window starts Desktop as a tap does and counts none of its ends'` becomes
  `it('a swipe with no window starts no Desktop and counts nothing')`: `openAgent('h1', undefined, undefined, true)`
  resolves `undefined`; `launchDesktop`, `opened`, `openEnded`, `desktopTimedOut` not called; `timers` empty; the log
  holds `cable: open mine/h1 (swipe · no window)`; `onTab(host, [])` then opens nothing. Task 3's Review Focus 2 test
  keeps its first half (a swipe still ends a waiting tap, counted `desktop_no_window`) and drops its second (no swipe
  waits).

- [ ] **Step 2: Run them to verify they fail**

  Run (in `cli/`): `npx vitest run src/cable/cableHost.spec.ts -t swipe`
  Expected: FAIL: `launchDesktop` called once.

- [ ] **Step 3: Implement the early return; remove the waiting swipe field and its checks**

- [ ] **Step 4: Run them to verify they pass**

  Run (in `cli/`): `npx vitest run src/cable/cableHost.spec.ts src/cable/cableSession.spec.ts` — Expected: PASS.
  Run (in `cli/`): `npm run typecheck` — Expected: no errors.

- [ ] **Step 5: Commit** (`cli/src/cable/cableHost.ts cli/src/cable/cableHost.spec.ts`)

## Decisions (orchestrator, 2026-12-04)

1. **A frame with `reason: "swipe"` and a row `id`:** the row `id` wins, the frame is a tap on that row. Task 4 pins it.
2. **A swipe supersedes a tap still opening its agent in another app:** that tap's open then counts no `dial_open_*`.
   Accepted; the pull request names it as a known limit.
3. **Task 6** waits for the orchestrator's word (the product owner's answer, or the recommendation once Task 3 lands).

## Verification

**End to end: none automated.** The behaviour lives in two pure layers, each covered where it lives: the Pro's frame
(`test_pod_nav.c`, `test_pro_cable.c`, `test_pro_app.py` through the real `pro_app.c` and `pod_glue.c`) and the
daemon's reading of it (`cableSession.spec.ts` on the real `DaemonCableHost`, with the counting wiring as spies). What
connects them is the frame's bytes, pinned on both sides. A real Pro check needs the IDF image and a flash, which are the
orchestrator's and the user's.

**Held for the orchestrator and the user (needs the user's own Pro and computer; their eye):**
1. The orchestrator builds the image from the final head's SHA (PR CI's `pro-firmware-build` also builds it) and the
   user flashes it on one Pro unit (dev version `0.0.99-pod`, as for every dev Pro build).
2. The daemon runs the branch's CLI. In a scratch folder, a throwaway agent holds a waiting Needs you card (the user
   makes it ring; no agent of this plan runs `harness device notify`).
3. Note the day's `dial_wait_dial_*`, `dial_wait_elsewhere_*` and `dial_open_*` in `dial-usage.json` (Harness's data
   folder, `cable/dialUsageFile.ts`; written at most every 5 s while signed in).
4. On the Pro, swipe past that agent both ways, a few times. Expect: the agent's app still comes forward on each swipe;
   the counts do not move.
5. Answer the card at the keyboard. Expect: one `dial_wait_elsewhere_*`, no `dial_wait_dial_*`.
6. Control: tap an agent's row on the Pro. Expect: one more `dial_open_*`.
7. If Task 6 is kept: quit Harness Desktop, swipe onto a Harness agent: Desktop does not start; tap one: it does.

**Unit and host checks (each task runs its own; the reviewer reruns them on the final head):**
- `bash devices/harness-pro/firmware/test/run.sh` and `bash devices/harness-pro/firmware/test/stress_pro_app.sh`
  (PR CI's `Run the Harness Pro host contracts` runs `run.sh` too; `pro-golden` is unaffected: nothing draws
  differently).
- In `cli/`: `npx vitest run src/cable/cableSession.spec.ts src/cable/cableHost.spec.ts`, `npm run typecheck`.

**Required local checks:** `npm run test:core` is not needed: nothing under `cli/src/core` or `cli/src/services`
changes. `python3 scripts/local-checks.py --run`, from a clean tree at the final commit, runs once in phase 4 on the
machine turn the orchestrator grants; its output goes in the pull request body. No workflow is run by hand and none is
proposed: PR CI already runs the Pro's host contracts and its firmware build.
