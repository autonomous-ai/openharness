# Harness Pro app eval

Branch: `feat/pro-app-eval`. Components:
- `cli/`: test code only, in the dial eval's folder `cli/src/testing/dialAppEval/`;
- `devices/harness-pro/firmware/test/`: a host-built simulator of the Pro, test code only;
- `.github/workflows/ci.yml` and `scripts/ci-plan.py`: where it runs.

No product behavior changes, and no source changes in the daemon, the core or the firmware.

Platforms: tier A on macOS and Linux. Windows is a reported coverage gap: its runner has no C compiler.

Source: Diego, 2026-12-07 ~15:00: "run an eval hill-climb for the Pro, target 100 points like the round, so we stop
seeing bugs like these: the round works and the Pro breaks". Design v1 (`devices/harness-pro/mockup/pro-app-eval-v1.md`,
not in git) was approved by Diego through the PM on 2026-12-07, with the answers below. A builder check of this spec
followed; its 18 findings are folded in.

## Decisions (Diego via the PM, 2026-12-07)

- **Q1. What grades the Pro.** Its real firmware C, compiled for the host (the Pro sim). Not a TypeScript model, and
  not the daemon's frames alone.
- **Q2. cJSON.** It comes from a sparse ESP-IDF checkout on CI, as the firmware host job has it. Nothing is vendored.
- **Q3. Dimensions and target.** Three Pro dimensions are added: P1 navigation, P2 Home and connection, P3 Needs you.
  The target is 100 on the Pro's main set. Latency is reported, never asserted.
- **Q4. Held-out.** The Pro's own held-out set is written later by a separate session that never fixes. The PM opens
  that session after this item's pull request.
- **Q5. Expected behaviors**, confirmed:
  - PR3: a prompt Orca submits in a new session never moves the Pro.
  - PR5: Orca brought to the front turns the Pro to Orca's room, as the round dial follows.
  - PR1: with no daemon answering, Home says what to do, never a blank Connecting.
- **Q6. PR4.** If it passes at baseline, that is recorded, and the PM asks Diego for exact steps.
- **Scope of this item (PR 1):**
  - the Pro sim;
  - the tier A Pro driver;
  - every public scenario on the Pro in tier A;
  - the six regression scenarios;
  - the baseline.

  The next item covers:
  - tier B on the Pro;
  - the rest of the Pro-only set (tabs, Recent, cards, Reply and Clarify, Apps cards, talk, follow, connect, scale);
  - the Pro held-out set.
- **Time.** Tier A on the Pro may add about 60-90 s to `npm test`. Past 2 minutes, the child asks the PM before going
  on.
- **The round dial's held-out data.** Nobody on this item opens, reads or summarizes it. Those scenarios run on the
  Pro only because the runner iterates over every scenario.

## Why

The round eval reads the round dial's face through `src/testing/dialCarousel.ts`, a TypeScript model of the round
firmware, and greets with the round dial's hello. The Pro is not in it. `cli/e2e/dialProApps.e2e.ts` checks only the
frames the daemon sends a Pro hello.

Three of Diego's six Pro bugs of 2026-12-07 are in the Pro's own C:
- the swipe that leaves the app (`pod_nav.c`);
- the front app not followed (`pod_glue.c`);
- the Home hint (`pro_cable.c`, `ph_overview.c`).

A frames-only eval passes all three.

## The six bugs and their fixes

| # | Bug | Fix | Where |
|---|---|---|---|
| 1 | Daemon gone (desktop app quit): Home blank like Connecting | **merged** #4770 (`2f76307636`) | firmware: `pro_cable.c` hint 5 s after the session's last tick, `ph_overview.c` still wordmark when linked and empty |
| 2 | Swipe on an agent the Pro opened on Recent (a follow of an app not shown) steps into another app's agent | **merged** #4770 (`2f76307636`) | firmware: `pod_nav.c` `frame_list` |
| 3 | `orca worktree create --prompt` pulls the Pro off the agent watched; Orca agent named "Claude Code" | `fix/orca-tab-follow` | daemon: `devices.ts` `followPrompt` scope test, Orca titles reread at a turn start |
| 4 | Swipe between two Claude Code tabs in one Orca worktree does not switch Orca's tab | not reproduced | — |
| 5 | Orca brought to the front: Pro shows the Apps menu, not Orca's room | **merged** #4772 (`18e2b7da5f`) | firmware: `pod_glue.c` landing |
| 6 | Agent leaves the ring and comes back: recap lost, "z z z" | `fix/pro-round-parity` | daemon: `cableSession.ts` `restored` |

**Red, then green.** Each regression scenario must fail on the code just before its fix and pass with it. That is the
proof that the eval catches the bug. A scenario that passes before its fix does not reproduce the bug: fix the
scenario, never the expectation. PR4 is recorded as it comes out.

- **Firmware fixes (1, 2, 5).** The sim is built from another checkout's firmware (`PRO_SIM_FIRMWARE`, below):
  - bugs 1 and 2: `2f76307636^` (red), then `2f76307636` (green);
  - bug 5: `18e2b7da5f^` (red), then `18e2b7da5f` (green).
- **Daemon fixes (3, 6).** While a fix is unmerged, tier A runs on this branch's head (red), then on a throwaway local
  merge of this head with the fix branch (green). That merge is never pushed. A fix that merges before this item does
  is proved like a firmware fix: this head with that fix's merge commit reverted locally, never pushed (red), then
  this head (green).

The baseline is taken on this branch's final head, rebased on `main`. Once 3 and 6 merge, their scenarios pass on
`main` and the baseline is updated in that run's pull request (the PM's follow-up, not this item).

## The Pro sim

`devices/harness-pro/firmware/test/pro_sim.c` is a host program, built with plain `cc` by `pro_sim.sh`, never the IDF
build. It links the sources the Pro runs:
- `main/cable/`: `pro_cable.c`, `cable_frame.c`, `cable_json_guard.c`, `cable_features.c`, `cable_machines.c`,
  `cable_scroll.c`, `hello_pace.c`;
- `main/app/`: `pro_app.c`, `pro_touch.c`, `pod_glue.c`;
- `main/audio/pro_voice.c`, with `pro_recorder.h` faked as `test_pro_voice_gate.py` does;
- all of `main/pod/` and `main/pod/home/`;
- the compositor: `display/scroll.c`, `pro_canvas.c`, `terminal.c`;
- fonts generated by `scripts/gen_fonts.py`, always with `PRO_FONT=fonts/LiberationSans-Regular.ttf`, as CI does, so
  text wraps the same way on every host;
- cJSON from `$IDF_PATH/components/json/cJSON` (default `~/esp/esp-idf-5.5.4`);
- the stubs in `test/host_esp/`.

Its own stubs replace only what touches hardware, as `stress_pro_app.c` and `test_pro_cable.c` already do:
- `cable_link_*`;
- FreeRTOS tasks, notify and mutexes;
- `config_*`, `fw_update_*`, `fw_confirm_*`, `fw_was_updated`, `last_words_*`, `esp_task_wdt_*`;
- `esp_random`, `esp_app_get_description`, the board, `device_mac_str`, `ram_telemetry_periodic`;
- `pro_frame_*`, `pro_display_*`, `pro_touch_poll`;
- `pro_rec_level`, `audio_beep`.

The host log stubs print nothing.

**No firmware source changes.** The sim reads the Pro through what the firmware already exposes:
- `pro_app_test_pod()`, with its `pod_ui_t`, `pod_nav_t` and its frame's hit list;
- `pro_app_take_scene`.

The text-run kind is `pro_canvas.c`'s `PRO_TEXT` (1), named in the sim as `test_ph_views.c` names it.

**One channel, in order.** stdin carries commands and stdout carries answers, one JSON object a line. Cable bytes go
both ways inside them, so their order against everything else is fixed:
- `{"at": ms, "rx": "<base64>"}`: cable bytes from the daemon, delivered at the Pro's time `ms` to the `cable_frame_cb`
  `pro_cable` gave `cable_link_start`, as one read of the link task. The sim's own decoder (`cable_frame.c`) splits the
  frames.
- `{"at": ms}`: moves the Pro's clock (`esp_timer_get_time`) to `ms`, monotonic. Everything due up to then runs in time
  order:
  - each hello-task wake;
  - the link tick (`pro_cable_tick`), after every delivered read and once every 100 ms with none, as `cable_link.c`'s
    reader does;
  - the render task's body when `pro_app_next_wake_ms` is due.

  After any delivery, touch or tick, the render body runs: `pro_app_tick`, then `pro_app_take_scene`, as
  `stress_pro_app.c` runs it.
- `{"at": ms, "host": bool}`: what `cable_link_host_present` answers from then on.
- `{"at": ms, "touch": [[down, x, y, ms], …]}`: a touch sequence through `pro_app_touch`. `pro_touch` and the nav's own
  gesture code take it.
- `{"at": ms, "button": "press" | "hold"}`.
- `{"at": ms, "pcm": "<base64>"}`: audio for a recording under way, handed to the recorder fake.
- `{"screen": true}`, `{"png": path}`: read only, below.

Every answer is one line:

```
{"tx": ["<base64>", …], "next": ms, "drawn": bool, "screen": {…}, "fault": null}
```

- `tx`: what the Pro wrote with `cable_link_send` or `cable_link_send_nowait` since the last answer, in order. That
  includes its own hello, with the capabilities its source names.
- `next`: its next due wake: the hello task, the link's idle tick or the render task.
- `drawn`: whether the command drew a scene; `screen`, only when it did, is that screen as `{"screen": true}` answers
  it. A face is recorded from the answer that drew it: asked for after, the screen would show what later commands did.

**The hello task.** It runs on a thread of its own, captured by the `xTaskCreate` stub as `test_pro_cable.c` keeps it.
- Its `ulTaskNotifyTake` returns at once after `pro_cable_start`.
- Its `vTaskDelay` blocks until the sim's clock reaches its wake.
- The main thread hands control to it at that wake and waits until it blocks again.

That strict handoff means only one of the two runs at a time, so a run is deterministic.

**Screen.** `{"screen": true}` answers what the person sees:
- the nav stack: each frame's view (`tabs`, `tab`, `agent`, `recap`, `talk`, `inbox`), its tab kind (`recent`, `app`,
  `swarm`), its tab id and its agent;
- whether the card screen is up, and its rows;
- `app_shown`;
- the hit list (kind, rectangle, argument);
- every run of the current scene, in order: kind, x, y, w, height, colour and text.

Texts are display-converted, wrapped one line per run, and capped at 128 bytes, so a recap is matched against its
lines joined. Nothing read here is newer than `main`, so the sim compiles on any of the checkouts named above.
`{"png": path}` rasters the scene for a failing check's evidence only. The path must be inside the run's out folder.

**Faults are a gate.** The sim builds with `-fsanitize=address,undefined -fno-sanitize-recover=undefined`. Any of these
fails the whole run, as a wrong-session send does:
- a sanitizer abort, or any exit;
- no answer within 5 s.

The driver records it as a `simFault` with the scenario's step (`step 4 (swipe onA)`, or `after step 4 (swipe onA)`
while it waits), the command the sim was answering, and the sim's stderr. The sim runs with `PATH` alone, so a host's
sanitizer options never change what it reports.

**Build.** `cli/src/testing/dialAppEval/proSim.ts` builds the binary into `cli/node_modules/.cache/harness-pro-sim/`, in
a folder named by a hash of every file it compiles and the font. The tier A spec runs it in its own `vi.hoisted`, before `node:child_process` is mocked, so
`cli/vitest.config.ts` is not touched and only the shard that runs the spec builds it (PM, 2026-12-07). `run.ts` runs
it for the eval command. The binary's path reaches the spec in `PRO_SIM_BIN`.

The firmware folder is this checkout's `devices/harness-pro/firmware`. `PRO_SIM_FIRMWARE` may name another checkout's,
to grade a fix's firmware: the red-then-green proof above, and the hill-climb's step 3. The report names that folder
and its commit.

The build fails, with a reason, when any of these is missing or fails:
- `cc`;
- `python3` with Pillow;
- cJSON at `$IDF_PATH` or the default;
- the compile.

A build reason makes every Pro run a coverage gap: left out of the scores, listed with its reason. On CI's Linux job
that is not allowed: the spec fails when `CI` is set and the Pro runs are gapped for a build reason.

## The eval's changes

**Devices.**
- `Device = 'round' | 'pro'`.
- `Scenario` gets `devices?: Device[]`. Unset means both. A Pro-only scenario says `['pro']`. A round-only one says
  `['round']`, with a comment giving the reason, so parity stays the rule.
- `CheckResult`, `CoverageGap` and `WrongSend` get `device`.
- `scenarioKey(device, id)` names a run: `id` for the round, `pro:id` for the Pro. It is the one key every place in
  `grade.ts` and `report.ts` uses: `runKey`, `heldOutOf`/`heldOutKey`, `subsetOf`/`subsetOfKey`, `rankedGroups`,
  `droppedKeys`, and `resultKey`. So:
  - a Pro gap never drops a round result;
  - a held-out Pro run is held out;
  - the round's baseline keys do not change.
- A check the Pro does not have (`face`, the carousel's refusals) is a per-check gap: `CoverageGap` gets an optional
  `check`.

**Dimensions.** `P1`, `P2` and `P3` are added to `Dimension`. `WEIGHTS` gets `P1: 10, P2: 5, P3: 5`, beside the D
weights. No round check is a P check, so the round's scores on today's scenarios are exactly today's. The shared
regressions (PR3, PR4, PR6, and PR5c's focus) add round checks of their own, and the round's score moves only by them.

**The report and the grade.**
- Every table is per device: apps × dimensions, held-out, per tier, per platform, and the ranked groups (device × app ×
  dimension × scenario).
- The gate lists wrong-session sends and sim faults by device.
- `Baseline.apps` gets the key `a/pro` beside `a`.
- `tierAVerdict` holds both devices to the baseline.

**Tier A, Pro.**
- **The dial.** `World` picks the dial by device: today's `LoopbackDial`, or `tierA/proSimDial.ts` with the same shape.
  That shape is: `cable` options, `discover`/`open`, `tap`, `swipe`, `voice`, `pick`, `unplug`, `replug`, `frames`,
  `faces` and `welcomed`.
- **The sim's process.** `ProSimDial` starts the sim from `PRO_SIM_BIN`, with `node:child_process` from
  `vi.importActual`. That one file is the exception `tierA/refuseProcesses.ts` names. It records the pid and ends it at
  `stop()`. Its writes to the sim and the answers count as I/O in flight (`tierA/clock.ts`), and the sim's `next` is a
  fake timer, so the clock advances as for any other timer.
- **Bytes to the sim.** Each frame the daemon writes to the port is sent as an `rx` command once it is whole (the
  daemon writes whole frames, so at once), but for one a `lose` step drops. The clock does not move on until its answer
  lands.
- **Firmware updates.** `CABLE_FW_DISABLE` is set in `vi.hoisted` for the whole spec. The Pro's hello names its
  firmware, and a hello that names one has the daemon read the manifest over the network (`cableHost.ts` `firmwareFor`;
  `env` is read once at import). The round's hello names none, so it is not affected.
- **Faces.** A face is recorded from each answer that drew, with the screen it carries:
  - `page`: the app shown in the Pro's room, `recent`, `home` or `tabs`;
  - `active`: the top agent frame's agent, else null;
  - `refused`: always 0;
  - plus the screen.
- **Start.** For the Pro, `start()` waits for the welcome and an `apps`, and reads the latest. When the scenario's page
  has agents, it then picks the page with gestures (Home → Apps pill → swipe to the app's card → tap). It fails, as a
  start with no welcome does, when no `apps` comes, and with the screen when the picked room does not open. The
  round's start is unchanged.
- **Voice caps.** The round's stand-in refuses voice as both firmwares do: no `voice.begin` for a row with no `v`, and
  "See it in <app>" under its face for 2 s (PM 2026-12-07; O22 grades it on both). Both dials record what they sent.

**Dial steps on the Pro.** Gestures on the glass, at coordinates read from the screen's hit list. The Pro has no list of
rows to tap: a room is entered by a pick, which lands on the app's first agent, and moves by swipes. A gesture that
cannot reach its target fails its step with the screen as evidence. A Needs you card up is set aside first (a swipe up
from the bottom, once its 700 ms with no touch are past): on it a sideways swipe pages its rows and a tap is its own.

| Step | On the Pro |
|---|---|
| `pick` page | Home → Apps pill → swipe to that app's card → tap it |
| `swipe` session | on the agent screen of the room shown (after a `pick` when another is shown), swipe toward the session until it shows, at most the ring's length, then the round's rest time |
| `tap` session | as `swipe`, then a tap on the agent screen's header (the top band, y < 72, above any toast), which sends `agent.open` with no reason, as the round's tap does (#4844); a tap below the header talks. Since #4786 the swipe that lands is a rest that raises no app, so the header tap is what opens it. From 2026-12-07 until #4844 a tap's `open` checks were a per-check gap, "the Pro has no open gesture yet"; they are graded again, and the baseline takes them from the next tier A run. The report still prints under the Pro's table how many checks are gaps and why, each app's count, so a score gaps raise is not read as nearly done |
| `voice` | on the session's agent screen, a tap to talk, the PCM fed by `pcm` commands, a tap to send |
| `home` | swipes up from the bottom until Home shows (Pro only) |
| `unplug` | `host: false`, then the port closes |
| `replug` | `host: true`, then the port opens |
| `stroke` | a vertical drag on the agent screen, which the Pro sends as `scroll` |

**Checks on the Pro.** The same evaluators (`checks.ts`), fed the Pro's faces and frames.

| Check | On the Pro |
|---|---|
| `ring` | the room's agents as the model lists them for that app, in order, by id and name, and that app's count on its Apps card, which must be the app's whole count in the daemon's last `apps` frame, the number the round prints (not the ring's rows, capped at 16 or narrowed to Orca's worktree; the PM, 2026-12-07). A ring wait leaves the count out, as the round's has none |
| `focus` | the face's `active` |
| `still` | no change of `active` |
| `open`, `voice`, `refused` | the recorded commands and deliveries, as for the round; a `refused` is the dial's own: its sentence among the screen's texts (the round's under its face), no `voice.begin` sent, no delivery |
| `state` | the agent's state in the model |
| `recap` | the recap among the agent screen's joined lines |
| `face` | a per-check gap |

**New steps:**
- `devices.stop`: the devices stop. The daemon closes the port and the host stays there (`host: true`), as when the
  desktop app quits.
- `devices.start`: the devices start again on the same root and dial.
- `lose`: `{ t, count? }`. The next `count` (default 1) frames of kind `t` the daemon writes never reach the dial, as
  bytes lost on the Pro's USB link. Both devices; tier A only.

**New checks:**
- `screen`: `{ view?, tab?, tabId?, agent? }` on the top frame, at a step's label or after it.
- `text`: `{ shows?: string, hides?: string }` among the screen's texts.
- `steady`: `{ ms }`. From its `at` on for `ms`, no run of the scene changes in kind, place, size, colour or text: a
  still screen, not an animation.
- `opensIn`: `{ page }`. Every `agent.open` the Pro sent from its `after` on names a row of that app.

## The six regression scenarios

Each names its app, its dimensions, its devices and its checks.

**They run on PR CI's Linux** (PM, 2026-12-07): each names every platform its apps run on, `linux` always among them,
so the Linux tier A run grades it on the platform it is given. A host part that only macOS has (the front app as
macOS reports it, say) is played by tier A's fakes, as the round's scenarios do. Any scenario that cannot run on Linux
names the case and the reason in the plan, and the PR body repeats it.

Tier A runs on the round dial too for PR3, PR4, PR5c and PR6. A case whose expectation is "as the round does" runs on
the round in tier A, so the round's run proves it (PR5c, PM 2026-12-07). Tier B is the next item's.

### PR1: no daemon answering, and a linked empty Home

An app that runs on Linux too (not iTerm2: macOS only), P2, Pro only. One Claude Code in it, the Pro welcomed on
Home.
1. `devices.stop`.
2. Wait until 21 s have passed (the Pro learns the daemon is gone after 15 s of silence, then shows its hint 5 s later).
   Then `text` shows "Open Harness on your computer.". The not-linked Home keeps its shimmer and bar with the hint
   under them, by #4770's design (PM, 2026-12-07), so it is not checked for `steady`.
3. `devices.start` → `screen` is the agent's room on `claude`, and `ring` has the agent back. The firmware reopens the
   room after the restart (orchestrator decision, 2026-12-07), so bug 1's red-then-green check is the hint text.

**PR1b.** The devices are up with no agent, the Pro welcomed. After 2 s, `steady` over 2 s.

The expected copy is the catalog's literal, the copy #4770 ships.

### PR2: a swipe from Recent stays in the app

Two apps, P1 + D3, Pro only. The Pro shows app X's room. An agent of app Y, which X does not list, is followed (as the
nav's own test has it, `test_pod_nav.c` `nav_test_recent_swipe_stays_in_app`): the Pro opens it on Recent. Then swipe
next ×2 and prev ×2:
- `screen` tab `recent` after the follow;
- `opensIn` Y.

The plan's first task finds the daemon world that makes the Pro hold both apps' agents and follow Y's. If no world the
product makes does that, PR2 is reported as such and kept in the firmware's own tests alone.

**Kept in `test_pod_nav.c`** (PM, 2026-12-07): in the app-filtered view the daemon sends the Pro only the shown app's
ring and never follows an agent outside it, so a Recent of one app cannot tell the old firmware from the fixed one.

### PR3: a prompt Orca submits in a new session

Orca, D2 + D1, both devices. Orca is in front with worktree w1 on screen, and the dial shows Orca agent A in w1. Once A
is listed the person picks Orca's page: a Pro's pick lists every worktree's agents (`cableSession.ts` `app.pick`), so B
has a row to pull the Pro to. On the round, whose ring stays w1's, `still` is a guard. Orca starts B in a new worktree
w2:
1. B's start hook and its first prompt arrive before any layout read lists B's terminal, so B has no known pane.
2. Then the layout lists it.
3. Then Orca renames B's tab (`orca.layout` with `renamed`).
4. Wait 31 s (the reread asks at least 30 s since the last read).
5. B starts a turn.

Checks: `still` on A throughout, and `ring` names B by its tab's title, never "Claude Code", within 2 s of that turn.

### PR4: a swipe between two Orca tabs

Orca, D3, both devices. Two Claude Codes in two tabs of one worktree, Orca in front. Swipe from one to the other and
back. Each time, Orca is told that one's terminal: the switch commands with its handle. Graded on commands.

Recorded as found at e815bf6499: the Pro's `noRaise` scored 0, since the daemon opened a Pro's swipe as it opens a tap
(`cableHost.ts`), raising the app. #4786 made the swipe a rest (the worktree comes, the app is not raised), and PR4
passes on the Pro since.

### PR5: Orca brought to the front

Orca and the Claude app, P1 + D2, Pro only. The Pro is on an agent screen in the Claude app's room, with the Claude app
in front.
1. No touch for 4 s (the fix never follows within `POD_FOLLOW_QUIET_MS` of a touch).
2. Orca settles in front → `screen` tab `app`, tabId `orca`, within the front settle plus 1 s.

- **PR5b**, a guard that passes before and after the fix: from Home, reached by tier A's `home` step, Home stays.
- **PR5c**, both devices: Orca comes to the front 500 ms after a swipe to b. The round's face slides to Orca's o1 (its
  firmware adds the new agent before it removes the old), so the expectation is the round's (PM, 2026-12-07): `focus`
  on o1, and on the Pro `screen` Orca's room on o1 (a per-check gap on the round). The round scores it; on main before
  the firmware fix (fix/pro-front-follow-touch) the Pro shows the Apps screen within 4 s of a touch and fails it.

### PR6: an agent leaves the ring and comes back

The Claude app and Orca, D6 + P1, both devices. Agent A in the Claude app ends a turn with a last answer, and its recap
shows. The front app goes to Orca (A leaves the ring), then back to the Claude app (A comes back). Then swipe to A:
- `recap` is its last answer;
- `text` hides "z z z".

### PR7: a Harness agent keeps Done after the library comes again

From the Harness Max's review (PM, 2026-12-07). D4, both devices, scored under the Claude app. Tier A's core lists a
Harness agent, h1 (`harness: true` sessions), and the `harness.turn` step hands the devices the core's cards for its
turn. h1 ends a turn with a last answer; past the daemon's next tick, which sends the Pro's library with h1 `idle`:
- `ended`: Done as the turn ends;
- `done`: still Done at the look. The round passes (it is never sent the library); the Pro fails on purpose, since its
  model takes the library's `idle` over Done. Its room is unchanged (an idle agent with a recap opens on it), and the
  fix is the daemon's: the library's row should take HarnessSource's done.

### PR9: a recap lost on the Pro's link

The Claude app, D6 + P1, both devices. The Pro is in the Claude room on agent A. A's turn ends with a last answer and
its `summary` is lost (`lose`). B's turn then sends numbered frames, so the Pro sees the gap and asks for a `resync`
naming the lost seqs; the daemon restores A's history (#4798). Then swipe to B and back to A:
- `recap` is its last answer;
- `text` hides "z z z".

The round has no seq and never resyncs, so its recap stays lost until the next push: a per-check gap on the round.

## Run, cost and where

- **Tier A.** Every public scenario, plus held-out ones by iteration, on both devices:
  - in the unit run, `dialAppEval.spec.ts`;
  - in `npm run eval:dial-apps -- --tier a`.

  The first plan task measures one scenario on the Pro. If the whole tier is projected past 2 minutes of added time,
  stop and ask the PM.
- **CI.** The Linux `cli-tests` job (4 shards, 10-minute timeout) runs on ubuntu-24.04 with clang-18 as `cc`, the
  compiler of the firmware's host checks, and gets:
  - the sparse IDF checkout for `components/json` and its cJSON submodule, as the firmware host job has it
    (`ci.yml` ~560-600);
  - `IDF_PATH` pointing at that checkout;
  - Pillow;
  - `PRO_FONT`.

  `scripts/ci-plan.py` adds the whole `devices/harness-pro/firmware/` to `DEPENDS` and `PR_READS` for the CLI unit
  tests, as `proSim.ts` hands that folder to `pro_sim.sh`, with the `scripts/tests/test_ci_plan.py` cross-read test
  passing.
- **Windows unit run.** The Pro runs are a gap with its reason (no `cc`), reported.
- **Cost.** No model tokens: fake apps, a fake core, no real app. Nothing runs on Diego's Mac but this item's local
  checks, on a PM-granted turn.

## Hill-climb (after this item)

1. Baseline on `main`. The report ranks device × app × dimension × scenario groups by points lost.
2. The PM gives the top group to a child. Its red test is the failing eval check, plus a unit test where the behavior
   lives.
3. Tier A again, a firmware fix through `PRO_SIM_FIRMWARE`. The change is kept only when all of these hold:
   - the Pro's score rises;
   - the round's does not fall;
   - held-out does not fall;
   - the gate is clean.
4. The baseline is updated in that pull request. Since the Pro's eval is on `main`, a pull request that changes a Pro
   score, a firmware or daemon fix included, updates the baseline in the same pull request (the PM, 2026-12-07).

## Testing of this item

- **`pro_sim`.** `test/test_pro_sim.sh`, run by `run.sh`, feeds a recorded welcome, `apps` and ring. It checks:
  - the hello is sent;
  - `next`;
  - a pick through touches lands on the app's first agent;
  - `screen`'s stack and runs, and an answer carries the screen exactly when it drew;
  - a sanitizer fault is reported as `fault`.
- **`proSim.ts`.** Each build reason, the hash cache, `PRO_SIM_FIRMWARE`, and the out-folder check on `png`.
- **`proSimDial.ts`.** Each dial step against the sim, red then green, as `loopbackDial.spec.ts` does.
- **Grader.** `scenarioKey` everywhere; the P dimensions; the per-check gap; the sim-fault gate; the round's scores
  exact on today's scenarios against today's baseline.
- **`catalog.spec.ts`.** Every scenario's devices, and the reason on each round-only one.
- **The proof.** The red-then-green runs above, and the baseline run: the score table per device, PR4's result and tier
  A's added time. All of it goes in the PR body.

## Local gates

- `npm run typecheck`;
- the touched specs (`vitest run`);
- `npm test` once on the final head;
- `bash devices/harness-pro/firmware/test/run.sh`;
- `python3 scripts/tests/test_ci_plan.py`;
- `local-checks.py --run` on the last commit, with its receipt in the PR body before the push that needs CI.

`npm run test:core` is not needed: no `src/core/` or `src/services/` file changes. Heavy runs ask the PM for a Mac
turn.

## Privacy, safety

- Made-up sessions only. The report names scenario and check ids, never real text.
- The sim runs no network and no device, and writes only in the run's out folder.
- No production backend, no real app, and none of Diego's apps or terminals.

## Out of scope

- Tier B on the Pro.
- The Pro-only set beyond the six regressions.
- The Pro held-out set.
- Fixing any failing scenario (the open fix branches and later hill-climb items do that).
- The board bench (design v1 §5).
- Windows tier A on the Pro.
