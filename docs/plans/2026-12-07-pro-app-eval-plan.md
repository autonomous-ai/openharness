# Harness Pro app eval: implementation plan

> **For agentic workers:** REQUIRED: devcrew phase 3 runs this plan task by task. Each task with a test: a red commit
> (the failing test alone), then the code commit. A task with no failing test is one commit. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The dial eval grades the Harness Pro in tier A through its own firmware C built for the host (the Pro sim).
Every public scenario runs on both devices, six regression scenarios pin Diego's Pro bugs of 2026-12-07, and the
baseline holds both devices.

**Architecture:**
- `devices/harness-pro/firmware/test/pro_sim.c` links the Pro's sources with stubs for the hardware, and speaks JSON
  lines on stdin and stdout.
- `cli/src/testing/dialAppEval/proSim.ts` builds it into `cli/node_modules/.cache/harness-pro-sim/`, in a folder named
  by a content hash (changed from a temp folder in review). The tier A spec builds
  it in its own `vi.hoisted`, and `run.ts` for the eval command; `cli/vitest.config.ts` is not touched.
- `tierA/proSimDial.ts` is the Pro, beside today's `LoopbackDial`. Both have one `TierADial` shape, and the World picks
  one by device.
- Every result carries a device. `scenarioKey` keeps the round's keys as they are and names the Pro's `pro:<id>`.
- The grader and the report keep the round's tables exactly as today and add the Pro's beside them.

**Tech Stack:**
- C built with the host `cc`, with ASan and UBSan; bash; Python 3 for the fonts and the sim's test.
- TypeScript (Node 24), Vitest 4.1.10.
- GitHub Actions and `scripts/ci-plan.py`.

**Spec:** [docs/plans/2026-12-07-pro-app-eval-design.md](2026-12-07-pro-app-eval-design.md). Line numbers below are on
`18e2b7da5f`.

## Global Constraints

**Held-out data (from the brief, verbatim; every implementer, reviewer and tester follows it):** "Hard rule: do NOT
open, read, cat, grep the contents of, or summarize any held-out file of the dial eval:
cli/src/testing/dialAppEval/heldOut.ts, cli/e2e/dialAppEvalHeldOut.e2e.ts, cli/src/testing/dialAppEval/baseline.json, any
docs/plans/*holdout* or *heldout* file, and anything under cli/evals (there only `grep -l`)."
- A recursive grep in `cli/src/testing/dialAppEval/` or `cli/e2e/` passes `--exclude=heldOut.ts --exclude=baseline.json
  --exclude=dialAppEvalHeldOut.e2e.ts`.
- `baseline.json` is written by the eval command alone and reviewed with `git diff --stat` alone.
- A vitest run of the tier A spec is read by its summary lines only: test names include scenario ids.

**Processes and the shared Mac:**
- No `ps`, `pgrep`, `lsof`, `top`, `launchctl list` or any other listing of processes, with any flags.
- Clean up only the pids and paths you started and wrote down. The sim's pid is the dial's own, in its own record.
- Never `idf.py`, `esptool`, a serial port, `harness device notify` or any other `harness` command.
- Heavy runs wait for the PM's Mac turn, one at a time:
  - `npm test`;
  - `scripts/local-checks.py --run`;
  - the whole tier A spec;
  - `npm run eval:dial-apps`;
  - any e2e file.

  A touched spec, and the tier A spec filtered with `-t` to a few scenarios, need no turn.
- An implementer clones the main checkout's `cli/node_modules` with `cp -Rc` and installs nothing.

**Scope:**
- No change to product source:
  - `cli/src/` outside `cli/src/testing/`;
  - the core;
  - the firmware's `main/`.
- Test code, CI and `ci-plan.py` only. `cli/vitest.config.ts` is not touched (no globalSetup): it would select all 11
  `cli-*` local gates (orchestrator, 2026-12-07).
- Tier B on the Pro, the Pro-only set beyond the six regressions, and the Pro's held-out set are out of scope.

**Compatibility with what nobody may read:**
- The held-out e2e file and tier B's files call today's functions, and typecheck does not cover `cli/e2e/`. So every new
  field on an existing type is optional, and absent means the round:
  - `device` on a result, a gap, a wrong send and a group;
  - `EvalDriver.device`;
  - `RunResults.simFaults`;
  - `Report.pro`.
- Every new parameter defaults to the round:
  - `scenariosFor(tier, platform, device = 'round')`;
  - `condition(…, device = 'round')`;
  - `evaluate(…, device = 'round')`.
- PR CI's `linux-e2e` runs the six eval e2e files for any change under `cli/src/testing/dialAppEval/`. That run is how a
  break shows.

**Linux (orchestrator, 2026-12-07):** PR CI runs Linux only, so the regressions are graded there.
- Every regression scenario's `platforms` holds `linux` and every other platform its apps run on. Tier A injects the
  platform: on the Linux CI host a scenario runs once per platform it lists.
- A host part only macOS has (the front app as macOS names it, say) is played by tier A's existing fakes, as the
  round's scenarios do.
- No regression uses iTerm2 (macOS only).
- A regression that truly cannot run on Linux is named in its task with the reason, and the PR body repeats it. None is
  known (Checked in the code, "Linux").

**Sim files:**
- The sim's files never contain the text `harness-device`: `test/test_tree_isolation.py` fails on it.
- The sim reads only symbols present at `2f76307636^`, the oldest firmware it must build: no `model.hint` and no
  `pro_app_link_hint`.

**Code and copy:**
- Code over prompts; one way to do a thing; no fixed sleeps (an answer bound is a timeout, not a sleep).
- Comments say why; English everywhere.
- Made-up sessions and text only.

## Review Focus

1. **The Pro sim cannot build on this machine** (a dev Mac without the IDF, or a Windows host). The round's runs and
   scores, and the spec's "matches the baseline", are exactly today's. The verdict skips the Pro and says why. Only CI's
   Linux run fails on such a gap (tasks 4 and 13).
2. **The sim hangs or dies mid-step** (a deadlock in the hello handoff, a sanitizer abort):
   - the step fails within the answer bound;
   - the run records a `simFault` with the scenario's step, the command the sim was answering, and stderr;
   - the pid is gone;
   - the next scenario starts clean (task 10).
3. **Two builds of the same firmware at once** (two worktrees on one Mac, or the tier A spec and `proSimDial.spec.ts` in
   two workers): one binary, and no half-written file is ever run (task 8).
4. **Text the Pro draws that JSON cannot carry as it is** (a quote, a backslash, a control byte, a UTF-8 sequence cut at
   128 bytes): the screen answer stays one valid JSON line (task 1).
5. **A results file written by tier B, or before this item** (no `device`, no `simFaults`): it reads as the round's and
   grades as before (tasks 4 and 7).

## Order

**At the start, in parallel:** tasks 1, 2, 3 and 17.

**Task 1 is a gate.** If its projection is past 2 minutes, the devcrew run stops and the main session asks the
orchestrator. Tasks already running beside it finish their commit: 2, 3 and 17 serve any form of this plan.

**After task 3:** tasks 4, 5, 6 and 9. Then:
- 7, after 6;
- 8, after 1;
- 10, after 1 and 8;
- 11, after 10;
- 12, after 4, 8 and 9;
- 13, after 4, 7, 8, 9 and 11. It is the second time gate.

**Then:**
- 14 and 15. They share `catalog.ts`, so they never run side by side.
- 16, after 2 and 14.
- 18 last, after 12, 14, 15 and 16.

The longest chain: 1 → 8 → 10 → 11 → 13 → 14 → 16 → 18 (eight tasks).

---

### Task 1: the Pro sim, and the time it adds (gate)

**Files:**
- Create: `devices/harness-pro/firmware/test/pro_sim.c`
- Create: `devices/harness-pro/firmware/test/pro_sim.sh`
- Create: `devices/harness-pro/firmware/test/test_pro_sim.sh`
- Create: `devices/harness-pro/firmware/test/pro_sim_fixture.jsonl` (a welcome, an `apps` and a ring of two Claude app
  agents, as `cableSession.ts` sends a Pro: `board` `pro`, with `seq`)
- Modify: `devices/harness-pro/firmware/test/run.sh` (one line runs `test_pro_sim.sh`)

**Depends on:** none. **Effort:** xhigh.

**Interfaces:**
- **Produces `pro_sim.sh <firmware-dir> <out-dir>`.** It builds `<out-dir>/pro_sim` and exits 0, or exits non-zero.
  It reads:
  - `IDF_PATH` (default `~/esp/esp-idf-5.5.4`);
  - `main/` and `scripts/gen_fonts.py` from `<firmware-dir>`;
  - its own `pro_sim.c` and `host_esp/` from this checkout.

  It always sets `PRO_FONT=<firmware-dir>/fonts/LiberationSans-Regular.ttf` for `gen_fonts.py`, so text wraps the same
  on every host. CI then needs no `PRO_FONT` of its own (Checked in the code).
- **Produces the sim's protocol, as the spec's "One channel, in order".** Commands:
  - `at`, `rx`, `host`, `touch`, `button` and `pcm`;
  - `screen` and `png`;
  - plus `{"probe": "asan"}`, which reads past a heap block, used by the sim's own test alone.
- **Every answer** is `{"tx": [b64…], "next": ms, "drawn": bool, "screen": {…}, "fault": null}`. `drawn` is true when
  `pro_app_take_scene` produced a scene since the last answer, and only then does the answer carry `screen`, as the
  `screen` command answers it (changed in review: a `screen` asked for after would show what later commands did).
- **A sanitizer death** writes one last line, `{"tx": [], "next": null, "drawn": false, "fault": "sanitizer"}`, from
  `__sanitizer_set_death_callback`, then exits non-zero.
- **`screen` answers** `{"stack": [{view, tab?, tabId?, agent?}], "card": {up, rows}, "appShown", "apps": [{id, count,
  agents: [{id, name, state}]}], "hits": [{action, x, y, w, h, arg, id}], "runs": [{kind, x, y, w, h, colour, text?}]}`.
  - `view` is one of `tabs`, `tab`, `agent`, `recap`, `talk`, `inbox`.
  - `tab` is one of `recent` (`POD_TAB_RECENT`), `app` (`POD_TAB_APP`), else `swarm`.
  - `state` is one of `idle`, `working`, `asking`, `done`, `offline` (`pod_state_t`).
  - `action` is the `pod_action_t` name, lower case, without `POD_A_`: for example `home_apps`, `pick_app`, `next`,
    `talk`.
  - `apps[].agents` is `pod_app_agents(&model, id, …)`.
  - `runs` are the scene's runs in order. `text` appears on `PRO_TEXT` (1) runs only, display-converted and capped at
    128 bytes.

- [ ] **Step 1: Write the failing test.** `test_pro_sim.sh` builds with `pro_sim.sh` into a `mktemp -d` folder, which
  it removes at exit. It drives the binary through an inline `python3` that encodes the fixture's frames with the
  framing `cable_frame.c` decodes. Its cases:
  1. **Hello.** After `{"at":0,"host":true}` and `{"at":0}`, a `tx` decodes to a `hello` naming `board` `pro` and the
     capabilities `pro_cable.c` sends. `next` is a number above 0.
  2. **Idle tick.** After the welcome, `next` is at most `at + 100`, the link's idle tick.
  3. **A pick through touches.**
     - Tap the `home_apps` hit.
     - Swipe across Home until its card is `claude`.
     - Tap the `pick_app` hit with id `claude`. A `tx` holds `app.pick` with `claude`.
     - Feed the ring. `screen`'s top frame is `{view:"agent", tab:"app", tabId:"claude", agent:<first row>}`.
  4. **`screen`.**
     - `apps` gives `claude`'s count 2 and both agents with their names and states.
     - `hits` name their actions.
     - The first agent's name is among `runs`' texts.
     - With an agent named with `"`, `\`, a `\x01` byte and a 200-byte UTF-8 title, every answer still parses as JSON
       (Review Focus 4).
  5. **`png`** to `<tmp>/s.png` writes a 720×720 PNG (its signature and `IHDR`).
  6. **A fault.** `{"probe":"asan"}` makes the last stdout line say `"fault":"sanitizer"`, the exit is non-zero, and
     stderr names `AddressSanitizer`.
- [ ] **Step 2: Run** `bash devices/harness-pro/firmware/test/test_pro_sim.sh`. It fails: `pro_sim.sh` is missing.
- [ ] **Step 3: Implement** `pro_sim.sh` and `pro_sim.c`.

  **Sources.** The spec's list (spec "The Pro sim"), with the flags `stress_pro_app.sh` uses plus `-pthread
  -fsanitize=address,undefined -fno-sanitize-recover=undefined -fno-omit-frame-pointer`.

  **Stubs.** The spec's stub list, as `stress_pro_app.c` and `test_pro_cable.c` write them:
  - `pro_recorder.h` faked as `test_pro_voice_gate.py` fakes it;
  - log stubs print nothing;
  - `__asan_default_options` returns `detect_leaks=0`: the firmware allocates for its life, so a leak at exit is no
    fault.

  **The clock.** `esp_timer_get_time` is the sim's clock. `{"at"}` runs everything due up to it in time order: the
  hello-task wakes, `pro_cable_tick` after each read and every 100 ms with none, and the render body. A touch sequence's
  points are applied at their own `ms`, each at most the command's `at`. The driver spreads a gesture over virtual
  time (task 10).

  **The hello task.** It is a pthread under a strict handoff (one mutex and one condvar):
  - `vTaskDelay` records its wake and blocks;
  - the main thread signals it at that wake and waits until it blocks again.

  **`screen`.** It reads `pro_app_test_pod()` and the frame's hit list.

  **Text escaping.** JSON-escape `"`, `\` and bytes below 0x20. Write an invalid or cut UTF-8 sequence as U+FFFD.

  **`png`.** Raster as `pod_render.c` does, written with stored deflate blocks, so the sim needs no zlib.
- [ ] **Step 4: Run** `test_pro_sim.sh`, then `bash devices/harness-pro/firmware/test/run.sh` and `python3
  devices/harness-pro/firmware/test/test_tree_isolation.py`. All pass.
- [ ] **Step 5: Build on the oldest red ref.**
  - `git worktree add <scratch>/pro-red 2f76307636^`.
  - `bash devices/harness-pro/firmware/test/pro_sim.sh <scratch>/pro-red/devices/harness-pro/firmware <scratch>/out`.
    It builds.
  - Remove the worktree (`git worktree remove`).
- [ ] **Step 6: Measure, then project.**
  1. **Build time.** Time a cold build and a warm build, the second into the same out folder.
  2. **The sim's time for one scenario.** A scratch `python3` driver in the scratchpad (never committed) replays one
     public scenario's shape on the Pro:
     - the fixture;
     - a pick;
     - three swipes 400 ms apart;
     - 30 s of virtual time, answered wake by wake at each `next`;
     - a `screen` after every answer that says `drawn`.

     Its wall time is `t_sim`.
  3. **The round's tier A time today.** On the PM's turn, run `cd cli && npx vitest run
     src/testing/dialAppEval/dialAppEval.spec.ts` once. Read only its summary lines: the test count `N` and the
     duration `T_round`.
  4. **The projection.** Added time ≈ `T_round + N × t_sim + cold build`. Every public and held-out scenario runs on
     the Pro too, so the Pro repeats the round's daemon worlds.
  5. **The gate.**
     - **Past 120 s:** stop here. Report the four numbers. The main session asks the orchestrator before any task that
       depends on this one starts.
     - **Otherwise:** the numbers go in the task's report and later in the PR body.
- [ ] **Step 7: Commit** red, then code.

### Task 2: PR2's world (a finding, with a decision point)

**Files:** none. Read only:
- the daemon: `cli/src/services/devices.ts`, `cli/src/cable/cableSession.ts` and `cli/src/cable/hosts/appFilter.ts`;
- the firmware: `main/app/pod_glue.c`, `main/pod/pod_nav.c` and `test/test_pod_nav.c`
  `nav_test_recent_swipe_stays_in_app`.

**Depends on:** none. **Effort:** high. **No commit.**

- [ ] **Step 1:** Find a world the product makes in tier A where:
  - the Pro shows app X's room;
  - it holds agents of a second app, Y;
  - the daemon has it follow one of Y's agents that X does not list, so the Pro opens it on Recent.

  **Candidate:**
  1. The Pro is in X's room.
  2. A swipe there (a touch), so the room stays for `POD_FOLLOW_QUIET_MS`, 4 s.
  3. Within that, Y settles in front and a prompt is submitted in Y's agent, which the daemon follows.

  Check what a Pro is sent at a follow and whether its model then holds both apps' agents. Then check that on
  `2f76307636^` a swipe from that agent steps into X's.

  **On Linux too.** Pick X and Y among apps that run on Linux (`FRONT_NAMES.linux` names them: claude, chatgpt, vscode,
  cursor, orca; never iTerm2). Check the world against the Linux branches of the code it touches: the World's `orca`
  deps (`world.ts` 487-497, `platform`), the session processes' Linux makers (`steps/sessions.ts` 51-56, 158-190, 266),
  the spec's `learnApps` mock (`dialAppEval.spec.ts` 81, `machine.appOf`), and `FRONT_NAMES.linux`. A host part only
  macOS has is played by tier A's fakes.
- [ ] **Step 2: Report to the main session** one of these:
  - **the world:** sessions, front, steps and the timings, with the lines of code each rests on, and the platforms it
    runs on (`linux` among them, or the reason it cannot);
  - **"none", with the reason:** PR2 then stays with the firmware's own test.

  The main session updates task 16 before it starts.

### Task 3: types: devices, the P dimensions, the Pro's screen

**Files:**
- Modify: `cli/src/testing/dialAppEval/types.ts`
- Test: `cli/src/testing/dialAppEval/types.spec.ts`
- Modify (fixtures alone, so typecheck stays green): `cli/src/testing/dialAppEval/report.spec.ts` (the `dims` literal,
  line 10)

**Depends on:** none. **Effort:** high.

**Interfaces (produces):**
- **Devices.** `type Device = 'round' | 'pro'` and `DEVICES: readonly Device[]`.
- **Dimensions.**
  - `Dimension` adds `'P1' | 'P2' | 'P3'`.
  - `DIMENSIONS` lists all eleven.
  - `DIMENSIONS_OF: Readonly<Record<Device, readonly Dimension[]>>`: the round has D1..D8; the Pro has D1..D8, P1, P2
    and P3.
  - `WEIGHTS` adds `P1: 10, P2: 5, P3: 5`.
- **Keys.**
  - `scenarioKey(device: Device | undefined, id: string): string` gives `id` for the round or `undefined`, and
    `pro:${id}` for the Pro.
  - `resultKey` becomes `${tier}/${platform}/${scenarioKey(device, scenario)}/${check}`.
- **Scenarios.** `Scenario.devices?: Device[]`; unset means both.
- **New steps.** `STEP_KINDS` adds `'devices.stop'`, `'devices.start'` and `'look'`. `Step` adds `{ kind:
  'devices.stop' } | { kind: 'devices.start' } | { kind: 'look' }`. `look` is a moment the checks name by its label,
  and nothing happens at it.
- **New checks.** `CHECK_KINDS` adds `'screen'`, `'text'`, `'steady'` and `'opensIn'`. `Check` adds:
  - `{ kind: 'screen'; view?: ProView; tab?: ProTabKind; tabId?: Page; agent?: SessionKey }`;
  - `{ kind: 'text'; shows?: string; hides?: string }`;
  - `{ kind: 'steady'; ms: number }`;
  - `{ kind: 'opensIn'; page: Page }`.
- **The Pro's screen.**
  - `ProView` and `ProTabKind` hold task 1's words.
  - `ProScreen` is task 1's `screen` answer, with `appShown` for `app_shown`.
  - `Seen.faces[]` adds `screen?: ProScreen`.
  - `Seen.sent?: Array<{ at: number; message: Record<string, unknown> }>` holds the frames the Pro wrote.
- **Device on results.** Optional `device?: Device` on `CheckResult`, `CoverageGap`, `WrongSend` and `Group`.
  `CoverageGap` also adds `check?: string`: set, the gap is that check's alone.
- **Sim faults.**
  - `SimFault { tier: Tier; platform: Platform; scenario: string; device: 'pro'; step: string; stderr: string }`.
  - `RunResults.simFaults?: SimFault[]`.
  - `Report.gate.simFaults?: SimFault[]`.
- **Build gaps.** `SIM_BUILD_GAP = 'the Pro sim did not build: '`, the prefix of a build reason's gap.
- **The report.**
  - `DeviceScores { apps; heldOut; byTier; byPlatform }`: today's four tables.
  - `Report.pro?: DeviceScores & { heldOutChanged: number }`.
  - `Report.proSim?: { firmware: 'this checkout' | 'PRO_SIM_FIRMWARE'; commit: string | null; reason?: string }`.
  - The round's tables stay the report's own fields.
- **The driver.** `EvalDriver` adds `readonly device?: Device` and `faults?(): Array<{ step: string; stderr: string }>`.

- [ ] **Step 1: Write the failing tests in `types.spec.ts`.**
  - `WEIGHTS` equals today's plus `P1: 10, P2: 5, P3: 5`. The D weights sum to 100.
  - `DIMENSIONS_OF.round` has no P dimension.
  - `scenarioKey('round', 'C1')` and `scenarioKey(undefined, 'C1')` give `C1`. `scenarioKey('pro', 'C1')` gives
    `pro:C1`.
  - `resultKey` of a Pro result is `a/darwin/pro:C1/ring.recall`. A round result's key is unchanged.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/types.spec.ts`. It fails.
- [ ] **Step 3: Implement.** Then run `npm run typecheck`, fixing the one fixture literal in `report.spec.ts`.
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 4: the grader by device

**Files:**
- Modify: `cli/src/testing/dialAppEval/grade.ts`
- Test: `cli/src/testing/dialAppEval/grade.spec.ts`

**Depends on:** 3. **Effort:** xhigh (the baseline's keys are data).

**Interfaces (produces):** the exported signatures stay. What changes inside:
- **Run keys.** `runKey` and `heldOutKey` go through `scenarioKey`.
- **Subsets.** `subsetOf` gives `a` for the round and `a/pro` for the Pro in tier A, and `b/<platform>` for the round
  in tier B.
- **Gaps.** A gap with `check` set drops nothing else of its run. `leftOut` counts run gaps only.
- **Tables.** `grade()` builds the round's tables from round results (absent `device`) exactly as today. It builds
  `pro` from the Pro's, with `pro.heldOutChanged`.
- **Ranked groups.** Groups and failing results carry their device, ranked together by points lost. Each device's
  points use its own app weights.
- **The gate.** It fails on a wrong-session send or a sim fault, and lists both with their device.
- **`updateBaseline`** writes `apps['a/pro']` and the `pro:` check keys.
- **`droppedKeys`** takes the catalog's runs keyed `${tier}/${platform}/${scenarioKey(device, id)}`, as task 12 builds
  them.
- **`tierAVerdict`** holds both devices exactly to the baseline, and names the device of each change. A device whose
  every tier A run is a gap starting with `SIM_BUILD_GAP` is not graded: its line says `Pro not graded: <reason>`
  (Review Focus 1).

- [ ] **Step 1: Write the failing tests.**
  - A Pro gap never drops the round's result of the same scenario.
  - A per-check gap leaves its run's other results scored.
  - A Pro result in P2 scores `pro.apps.claude.dims.P2`, and the round's `dims.P2` is null.
  - On mixed results, the round's tables deep-equal `grade()` of the round's results alone.
  - A held-out Pro run lands in `pro.heldOut`.
  - A sim fault fails the gate.
  - `updateBaseline` writes `a/pro`.
  - In `tierAVerdict`:
    - a Pro check below its baseline fails, naming `pro`;
    - all Pro runs gapped with `SIM_BUILD_GAP` pass on the round's exact match, saying the Pro was not graded.
  - `droppedKeys` sees a Pro run the catalog has and the results lack.
  - Results with no `device` and no `simFaults` grade as today's (Review Focus 5).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/grade.spec.ts`. The new tests fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the spec, `report.spec.ts`, `run.spec.ts` and `npm run typecheck`. All pass. **Step 5: Commit**
  red, then code.

### Task 5: the report by device

**Files:**
- Modify: `cli/src/testing/dialAppEval/report.ts`
- Test: `cli/src/testing/dialAppEval/report.spec.ts`

**Depends on:** 3. **Effort:** high.

**Interfaces:**
- **The round's text and markdown** are unchanged byte for byte, target `95` as today.
- **With `report.pro`,** a Pro block follows each of the round's tables:
  - `Harness Pro (target 100)`, with the columns `DIMENSIONS_OF.pro`;
  - in markdown: `## Pro scores`, `## Pro held out`, `## Pro by tier` and `## Pro by platform`.
- **Without `report.pro`,** there is no Pro block.
- **Groups and failing lines** name the device first (`pro, the Claude app, P2, PR1: …`).
- **The gate line** adds `<n> sim faults`. Each fault prints its scenario, its step and its stderr's first line,
  through `clean`, so a path reads `<path>`.
- **`report.proSim`** prints `Pro sim: this checkout, <commit>`, `Pro sim: PRO_SIM_FIRMWARE, <commit>` or `Pro sim: not
  built, <reason>`. It never prints the folder: a path under the home names the person.
- **The delta** lists `a/pro` beside `a`. A line `- Pro held out: <n> checks changed` comes when `pro` is there.

- [ ] **Step 1: Write the failing tests.**
  - The Pro table has P1, P2 and P3 columns, and target 100.
  - A round-only report has no `Pro`.
  - A sim fault's stderr holding a temp path prints `<path>`.
  - The three `proSim` lines.
  - A Pro group line starts with `pro,`.
  - Every existing test still passes unchanged.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/report.spec.ts`. The new tests fail.
- [ ] **Step 3: Implement.** `columns()` pads by the table's own dimensions.
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 6: the checks on the Pro, and the four new checks

**Files:**
- Modify: `cli/src/testing/dialAppEval/checks.ts`
- Test: `cli/src/testing/dialAppEval/checks.spec.ts`

**Depends on:** 3. **Effort:** high.

**Interfaces (produces):**
- `evaluate(check, scenario, seen, tier, platform, device: Device = 'round'): CheckResult[]`. Every result carries
  `device`.
- `deviceGap(check: Check, device: Device): string | undefined`:
  - `face` on the Pro gives `the Pro has no carousel face`;
  - `screen`, `text`, `steady` and `opensIn` on the round give `the round dial has no Pro screen`;
  - anything else gives undefined.
- `condition(until, scenario, seen, device: Device = 'round')`. A `ring` wait on the Pro reads the screen as the Pro's
  `ring` check does. `apps` reads the frames on both.
- **A face's text** is its `runs`' texts joined by one space, in order. A recap wraps one line per run, so the join
  gives back its sentence.
- **The Pro's evaluators,** each reading the last face before the window's end:
  - **`ring`:** `screen.apps` for the page. Parts: `recall`, `precision`, `order`, `names` and `archived` as the round
    has them; plus `count` (the Apps card's count is the expected length); `apart` from the frames; and the timed
    `change` (the first face whose agents for the page are right). There is no `cap`.
  - **`state`:** the row's `state`, with `asking` read as `needs-you`.
  - **`recap`:** the last face whose top frame is the session's `recap` or `agent` holds the text.
  - **`refused`:** as on the round, and the sentence is among the texts of a face in the window.
  - **`focus` and `still`:** unchanged; they read `faces[].active`.
- **The four new checks:**
  - **`screen`:** each field given matches the top frame at the window's end, and scores 1 or 0. `ms` is the first
    matching face's `at − from`, reported only.
  - **`text`:** `shows` is in the face's text, and `hides` is not.
  - **`steady`:** from its `at` label's time for `ms`, no face differs from the one current at `at` in any run's kind,
    x, y, w, h, colour or text. The evidence names the time of the first change.
  - **`opensIn`:** every `agent.open` in `seen.sent` from the window's start names an agent of a session on that page.
    None sent scores 0.

- [ ] **Step 1: Write the failing tests,** with hand-made `Seen`s (made-up agents `a`, `b` and `y1`).
  - The Pro's ring with all six parts at 1. With the card counting 3, `count` is 0. A ring has no `cap` part.
  - `asking` passes `state: 'needs-you'`.
  - A recap split over two runs passes.
  - `refused` without the sentence on screen scores 0.
  - `screen` at `landed` with `tab: 'recent'`, where `app` was expected, scores 0. The evidence holds session keys,
    never ids.
  - `text` hides `z z z` over three `z` runs and scores 0.
  - `steady` with a colour change 66 ms after `hint` scores 0.
  - `opensIn` with one open of X's agent scores 0.
  - `deviceGap` in all its cases.
  - A `ring` wait on the Pro holds once the screen lists the ring.
  - Every existing case passes unchanged.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/checks.spec.ts`. The new tests fail.
- [ ] **Step 3: Implement.** The round's code paths stay. A Pro branch is taken only where `device === 'pro'`.
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 7: the runner by device

**Files:**
- Modify: `cli/src/testing/dialAppEval/runner.ts`
- Test: `cli/src/testing/dialAppEval/runner.spec.ts`

**Depends on:** 3, 6. **Effort:** high.

**Interfaces (produces):**
- **`runScenario(driver, scenario, platform)`.** The device is `driver.device ?? 'round'`.
  - A check `deviceGap` names becomes a `CoverageGap` with `check: check.id` and its reason, and is not evaluated.
  - Results, waits, errors, gaps and wrong sends carry the device.
  - `simFaults` come from `driver.faults?.()`.
- **`ScenarioRun`** adds `device: Device` and `simFaults: SimFault[]`.
- **`gapRun(scenario, platform, device: Device, reason: string): ScenarioRun`.** It has no results, and one run gap
  with `SIM_BUILD_GAP + reason`.
- **`collect` and `readResults`** carry `simFaults`. A file without them reads `[]`.

- [ ] **Step 1: Write the failing tests,** with stub drivers.
  - A `device: 'pro'` driver's results carry `pro`.
  - Its `face` check is a per-check gap, and its other checks score.
  - A driver with no `device` gives today's results.
  - `faults()` becomes `simFaults` with tier, platform, scenario and device.
  - `gapRun`'s shape.
  - `readResults` of a file without `simFaults` (Review Focus 5).
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/runner.spec.ts`. It fails.
- [ ] **Step 3: Implement.** Pass the device to `condition` and `evaluate`.
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 8: `proSim.ts`, the build

**Files:**
- Create: `cli/src/testing/dialAppEval/proSim.ts`
- Test: `cli/src/testing/dialAppEval/proSim.spec.ts`

**Depends on:** 1, 3. **Effort:** high.

**Interfaces (produces):**
- **Environment names:** `PRO_SIM_BIN`, `PRO_SIM_GAP` and `PRO_SIM_FIRMWARE`.
- **`ProSimDeps`:**
  - `has(cmd: string): Promise<boolean>`;
  - `run(cmd: string, args: string[], cwd?: string): Promise<{ code: number; stdout: string; stderr: string }>`;
  - `platform`, `tmp`, `env`.
- **`proSimDeps(childProcess: Pick<typeof import('node:child_process'), 'execFile'>): ProSimDeps`:** the real deps on
  the module given, `execFile` with no shell. The tier A spec and the specs that build in `beforeAll` pass it
  `await vi.importActual('node:child_process')`, so the build runs real processes whatever the spec mocks. `run.ts` and
  `buildProSim`'s default use the plain import.
- **`buildProSim(deps?: Partial<ProSimDeps>): Promise<ProSimBuilt | ProSimGap>`:**
  - `ProSimBuilt = { bin: string; firmware: 'this checkout' | 'PRO_SIM_FIRMWARE'; commit: string | null }`;
  - `ProSimGap = { reason: string; firmware; commit }`.
- **The firmware folder** is `PRO_SIM_FIRMWARE`, else this checkout's `devices/harness-pro/firmware`. Its commit comes
  from `git -C <folder> rev-parse --short HEAD`, or null.
- **Reasons, exact, checked in this order:**
  1. `no cc`: on `win32` this is given without running anything.
  2. `no python3 with Pillow`: `python3 -c "import PIL"` fails.
  3. `no cJSON at IDF_PATH`: `$IDF_PATH/components/json/cJSON/cJSON.c` is missing. The default `IDF_PATH` is
     `~/esp/esp-idf-5.5.4`.
  4. `compile failed`: `pro_sim.sh` exits non-zero.
- **The cache.** `sha256` over each input's relative path and bytes, sorted. The inputs:
  - the firmware's `main/**`, `scripts/gen_fonts.py` and `fonts/LiberationSans-Regular.ttf`;
  - this checkout's `test/pro_sim.c`, `test/pro_sim.sh` and `test/host_esp/**`;
  - cJSON's `.c` and `.h`.

  The folder is `cli/node_modules/.cache/harness-pro-sim/<first 16 hex>/pro_sim`. A folder already there runs nothing.
- **Atomic builds.** Each build goes into `<folder>.<pid>-<random>`, then `rename`. Losing the rename to a build
  already there uses that one, and removes its own.
- **No `insideOut`** (removed in review): the dial names each `png` itself, a counter under `shots`, so no other path
  reaches the sim.

- [ ] **Step 1: Write the failing tests,** with injected deps.
  - Each reason, in order. `win32` runs nothing.
  - The second build with the same inputs runs nothing.
  - One byte changed in a `main/` file gives a new folder.
  - `PRO_SIM_FIRMWARE` hashes that folder, and reports `PRO_SIM_FIRMWARE` with its commit.
  - Two builds started together both return the same `bin`, and no `.<pid>-` folder is left (Review Focus 3).
  - `proSimDeps` on a fake module calls its `execFile` with the command and args, and no `shell` option.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/proSim.spec.ts`. It fails.
- [ ] **Step 3: Implement.** The real `run` is `proSimDeps`'s, on `execFile`, with no shell.
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 9: the catalog's devices

**Files:**
- Modify: `cli/src/testing/dialAppEval/catalog.ts` (`scenario()` 146, `scenariosFor` 513)
- Test: `cli/src/testing/dialAppEval/catalog.spec.ts`

**Depends on:** 3. **Effort:** high.

**Interfaces (produces):**
- `scenariosFor(tier: Tier, platform: Platform, device: Device = 'round'): Scenario[]`:
  - it keeps a scenario with `devices` unset or naming the device;
  - the Pro in tier B gets `[]`.
- `scenario()` passes `devices` through, unset by default.

- [ ] **Step 1: Write the failing tests.**
  - `scenariosFor('a', p)` equals today's list for each platform.
  - `scenariosFor('a', p, 'pro')` holds every scenario with `devices` unset.
  - `scenariosFor('b', p, 'pro')` is empty.
  - Every public scenario's `devices` names known devices only.
  - **The reason rule.** The spec reads `catalog.ts` and every `*Scenarios.ts` file in its folder: a glob that cannot
    match `heldOut.ts`, and that file is never opened. In each, a line with `devices: ['round']` has a `//` comment on
    it or on the line above.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/catalog.spec.ts`. It fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 10: `ProSimDial`

**Files:**
- Create: `cli/src/testing/dialAppEval/tierA/dial.ts` (the `TierADial` shape)
- Create: `cli/src/testing/dialAppEval/tierA/proSimDial.ts`
- Test: `cli/src/testing/dialAppEval/tierA/proSimDial.spec.ts`
- Modify: `cli/src/testing/dialAppEval/tierA/refuseProcesses.ts` (its comment names `proSimDial.ts` as the one file
  that starts a process, the sim, through `vi.importActual`)

**Depends on:** 1, 3, 8. **Effort:** xhigh (a process under the fake clock).

**Interfaces (produces):**

```ts
export interface TierADial {
  readonly cable: Partial<CableFleetOptions>
  readonly frames: Seen['frames']
  readonly faces: Seen['faces']
  readonly welcomed: boolean
  /** Writes to the dial not answered yet: the World's inFlight adds them. */
  pending(): number
  tap(agentId: string): void | Promise<void>
  swipe(agentId: string): void | Promise<void>
  stroke(): void | Promise<void>
  voice(pcm: Buffer[]): void | Promise<void>
  pick(app: string): void | Promise<void>
  unplug(): void | Promise<void>
  replug(): void | Promise<void>
  close(): Promise<void>
}
export class ProSimDial implements TierADial {
  constructor(opts: { bin: string; now: () => number; settle: (ms: number, until?: () => boolean) => Promise<void>;
    shots?: string; answerWithinMs?: number /* 5000 */ })
  readonly sent: NonNullable<Seen['sent']>
  faults(): Array<{ step: string; stderr: string }>
}
```

**The process.**
- It is started from `opts.bin` with `node:child_process` from `vi.importActual`.
- Its pid is kept and ended at `close()`.
- stderr is kept: its last 4 KiB.

**The port, on any host.** `cable` gives the same five options `LoopbackDial`'s does (`discover`, `open`, `inUse`,
`canUseUsb` and `reset`, `loopbackDial.ts` 51-61). So on the Linux CI host the fleet's own defaults, which read the host
(`portInUse`, `isUsbConsoleUser`'s `loginctl`, the board reset), never run, as for the round.

**I/O.**
- Bytes the daemon writes to the port go to the sim at once as `rx`. `pending()` stays above 0 until each answer lands.
- `tx` goes to the daemon's `onData`, decoded into `sent`.
- `next` becomes a fake `setTimeout` that sends `{"at": next}`.
- An answer that says `drawn` carries its `screen`. A face is recorded from it only when the screen differs from the
  last face's:
  - `page`: the top frame's `tabId` for `app`, `recent`, `tabs` for a swarm tab, `home` at the root;
  - `tiles`: the shown app's agent ids;
  - `active`: the top `agent` or `recap` frame's agent, else null;
  - `refused: 0`;
  - `screen`.

**Faults.** An exit, a `fault` line, or no answer within `answerWithinMs` of real time each record a fault with the
step and stderr. The call that met it throws, and every later call throws at once. The step names the scenario's
(`step 4 (swipe onA)`, which the driver sets, or `after …` while it waits), then the command the sim was answering. The
sim runs with `PATH` alone, so a host's sanitizer options never change what it reports.

**Gestures.** Each gesture is laid out on the hits of the last screen. Its points are sent at their own virtual times
through `opts.settle`, as `pro_touch`'s own tests draw a tap and a swipe.
- **`pick(app)`:** back to Home (the `tabs` hit, else `back`), then `home_apps`, then swipe Home's cards until
  `nav.home_app` is the app, at most `apps.length` times, then tap `pick_app` with that id.
- **`swipe(id)`:** pick first when the room shown is another app. Then swipe toward the row on the agent screen until
  the face's `active` is `id`, at most the ring's length. Then `settle(SWIPE_REST_MS)` (`cableSession.ts:177`), the
  round's rest time.
- **`tap(id)`:** the swipe. As built, the agent screen has no hit that sends `agent.open` as a tap (a tap there talks,
  `pod_glue.c` `talk_target`), so the swipe that lands is the Pro's open.
- **`stroke()`:** a vertical drag on the agent screen.
- **`voice(pcm)`:** as built, a tap in the middle of the agent screen to talk, each chunk as `pcm`, a tap to send.
- **`home()`:** swipes up from the bottom until Home shows (tier A's `home` step, Pro only).
- **`openRoom(page)`:** the Pro's start: the latest `apps`, then the pick when the page has agents. No `apps`, or a
  room that does not open, fails the start.
- **A Needs you card up** is set aside before `swipe`, `tap`, `voice` and `stroke`: past its 700 ms with no touch, a
  swipe up from the bottom. On it a sideways swipe pages its rows and a tap is its own.
- **`unplug()`:** `host: false`, then the port closes. **`replug()`:** `host: true`; the next `discover` finds it.

A gesture that cannot reach its target throws with the screen's stack and top texts. With `shots` set it also writes
`png` to `<shots>/<n>.png`.

- [ ] **Step 1: Write the failing tests,** as `loopbackDial.spec.ts` does, with the spec as the daemon end.
  - **The build.** `buildProSim(proSimDeps(await vi.importActual('node:child_process')))` runs in `beforeAll`. With a
    reason, every case is skipped saying why, except one case that fails when `CI` is set on Linux.
  - **The clock.** Under `installClock()` and `settle()` from `tierA/clock.ts`, with `inFlight` set to
    `dial.pending`:
    - the sim's hello reaches `onData`;
    - a welcome sets `welcomed`;
    - `pick('claude')` sends `app.pick`. After the ring, the face is `{page:'claude', active:<first>}`.
  - **Steps:**
    - `swipe(b)` sends the Pro's `agent.open` b, and the face's `active` is b;
    - `swipe` to an id not in the ring throws, and `<shots>/1.png` exists;
    - `tap(b)` opens b by the swipe and starts no recording;
    - `stroke()` sends `scroll` down, moves and up;
    - `voice` sends `voice.begin` with b, PCM frames and `voice.end`;
    - `unplug` calls `onClosed`, and `discover` is empty;
    - `replug` makes `discover` find it.
  - **`pending()`** is above 0 between a write and its answer.
  - **Review Focus 2:**
    - SIGKILL to its own recorded pid gives a fault with stderr, and the next call throws;
    - SIGSTOP with `answerWithinMs: 200` gives a fault naming 200 ms;
    - after `close()`, `process.kill(pid, 0)` throws ESRCH.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/tierA/proSimDial.spec.ts`. It fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 11: the World and the driver by device; `devices.stop`, `devices.start`, `look`

**Files:**
- Modify: `cli/src/testing/dialAppEval/tierA/world.ts` (constructor 238, `this.dial` 274, `inFlight` 333, `seen` 336,
  `restartDevices` 357)
- Test: `cli/src/testing/dialAppEval/tierA/world.spec.ts`
- Modify: `cli/src/testing/dialAppEval/tierA/driver.ts` (constructor 70, `start` 72-94, `step` 96-115,
  `restartDevices` 146)
- Modify: `cli/src/testing/dialAppEval/tierA/loopbackDial.ts`: it `implements TierADial`. It gains `stroke()` (today's
  three frames out of `steps/dial.ts`), `pending()` returning 0, and `close()`.
- Modify: `cli/src/testing/dialAppEval/tierA/steps/dial.ts` (every handler awaits the dial; `stroke` calls
  `dial.stroke()`)
- Test: `cli/src/testing/dialAppEval/tierA/steps/dial.spec.ts`, `cli/src/testing/dialAppEval/tierA/loopbackDial.spec.ts`

**Depends on:** 3, 10. **Effort:** xhigh (the clock and the devices' stop and start).

**Interfaces (produces):**
- **The World.** `new World(scenario, platform, start, device: Device = 'round', proSimBin?: string)`:
  - `dial: TierADial`;
  - `inFlight = () => reads + dial.pending()`;
  - `stopDevices()`: the devices stop and the port closes. On the Pro the host stays present.
  - `startDevices()`: they start again on the same root and dial.
  - `restartDevices()` is the two in turn.
  - `seen()` adds `sent` for the Pro.
  - `close()` awaits `dial.close()`.
  - The Pro's dial gets `shots: <DIAL_EVAL_OUT>/pro-shots` when `DIAL_EVAL_OUT` is set.
- **The driver.** `new TierADriver({ startDevices, device?: Device, proSimBin?: string })`, with `readonly device` and
  `faults()` from the dial.
  - **The Pro's `start`:** after the welcome, settle until the first `apps` frame (`START_WITHIN_MS`). When that frame
    counts agents on the scenario's page, `await dial.pick(page)`, then settle until the face's page is it. Otherwise
    the Pro stays on Home.
  - **The round's `start`** is unchanged.
  - **New steps:**
    - `devices.stop` calls `world.stopDevices()`;
    - `devices.start` is `restartDevices`' second half: `startDevices()`, iTerm2's tabs stream, a new welcome within
      `START_WITHIN_MS`, then the front again;
    - `look` does nothing. It is recorded with its label, as every step is.

- [ ] **Step 1: Write the failing tests.**
  - **`world.spec.ts`:**
    - a `'pro'` World's dial is a `ProSimDial`, built in `beforeAll` as in task 10 (skipped with the build's reason,
      failing on CI Linux);
    - its `inFlight` counts the dial's pending writes;
    - `stopDevices()` stops the stubbed devices once, and does not start them;
    - `startDevices()` starts them on the same deps and `cable`.
  - **`steps/dial.spec.ts`:** `stroke` reaches the dial's `stroke()`.
  - **`loopbackDial.spec.ts`:** `stroke()` sends down, three moves of 8, up.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/tierA/world.spec.ts
  src/testing/dialAppEval/tierA/steps/dial.spec.ts src/testing/dialAppEval/tierA/loopbackDial.spec.ts`. They fail.
- [ ] **Step 3: Implement.** `e2e/harness/appEvalDriver.ts` is not touched: the new step kinds are tier A's alone.
- [ ] **Step 4: Run** the three specs, `npx vitest run src/testing/dialAppEval/tierA/` and `npm run typecheck`. All
  pass. **Step 5: Commit** red, then code.

### Task 12: the eval command's build: `run.ts`

**Files:**
- Modify: `cli/src/testing/dialAppEval/run.ts` (`EvalDeps` 36, `catalogRuns` 61-62, `main` 64-135, `realDeps` 141)
- Test: `cli/src/testing/dialAppEval/run.spec.ts`

No globalSetup and no change to `cli/vitest.config.ts` (orchestrator, 2026-12-07): the unit run's build is the tier A
spec's own (task 13).

**Depends on:** 4, 8, 9. **Effort:** high.

**Interfaces (produces):**
- **`run.ts`.** `EvalDeps` adds `buildProSim`. For tier `a`, `main` builds once and passes `PRO_SIM_BIN` or
  `PRO_SIM_GAP` to the vitest child, and sets `report.proSim`. The spec then finds the env set and builds nothing.
- `catalogRuns` keys each run `${tier}/${platform}/${scenarioKey(device, s.id)}` over
  `scenariosFor(tier, platform, device)` for each device.

- [ ] **Step 1: Write the failing tests in `run.spec.ts`.**
  - the tier A child's env has `PRO_SIM_BIN`;
  - a build reason gives `PRO_SIM_GAP` and `report.proSim.reason`;
  - `catalogRuns` holds `a/darwin/pro:C1` and `a/darwin/C1`;
  - tier B's runs hold no `pro:` key;
  - tier B builds nothing.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/run.spec.ts`. It fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the spec and `npm run typecheck`. Both pass. **Step 5: Commit** red, then code.

### Task 13: the tier A spec on both devices (the second time gate)

**Files:**
- Modify: `cli/src/testing/dialAppEval/dialAppEval.spec.ts`

**Depends on:** 4, 7, 8, 9, 11. **Effort:** high.

**What changes:**
- **In `vi.hoisted`,** before `env.ts` loads, set `process.env.CABLE_FW_DISABLE = 'true'` and restore it in `afterAll`.
  The comment says why: the Pro's hello names its firmware, which has the daemon read the manifest over the network
  (`cableHost.ts` `firmwareFor`), and `env` is read once at import.
- **The build, in the same `vi.hoisted`** (`await vi.hoisted(async () => …)`), declared before the
  `node:child_process` mock (orchestrator, 2026-12-07). When neither `PRO_SIM_BIN` nor `PRO_SIM_GAP` is set (`run.ts`
  sets one for its child), it calls `buildProSim(proSimDeps(await vi.importActual('node:child_process')))` and sets
  `PRO_SIM_BIN`, or `PRO_SIM_GAP` to the reason; `afterAll` restores both.
  - Only the shard that runs this spec builds, and `cli/vitest.config.ts` is not touched.
  - On a Windows host the tier A describes stay skipped (`describe.skipIf(WINDOWS_HOST)`), and the build gives `no cc`
    without running anything.
  - The comment says why it is here: no shared config, and no local gate selected.
- **Each platform's describe runs each of `DEVICES`.**
  - The round runs as today.
  - The Pro runs `scenariosFor('a', platform, 'pro')`:
    - with `PRO_SIM_GAP` set, through `gapRun(…, 'pro', reason)`;
    - else through `runScenario(new TierADriver({ startDevices, device: 'pro', proSimBin: process.env.PRO_SIM_BIN }),
      …)`.
- **`afterAll`** writes `simFaults` with the results.
- **A new case:** `it.runIf(process.env.CI && process.platform === 'linux')('builds the Pro sim on CI')` expects
  `PRO_SIM_GAP` undefined.

- [ ] **Step 1: Write the failing tests.**
  - "C1 on the Pro twice gives the same results": deterministic, with `device: 'pro'` on every result.
  - The "no result carries an absolute path" case reads the Pro's results too.
  - The CI case.
- [ ] **Step 2: Run** `cd cli && npx vitest run src/testing/dialAppEval/dialAppEval.spec.ts -t 'Pro|determin|absolute|CI'`.
  It fails.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same filter. It passes.
- [ ] **Step 5: Gate, on the PM's turn.** Run the whole spec once. Read only its summary lines.
  - The added time is the duration less task 1's `T_round`, the cold build included (orchestrator, 2026-12-07: task 1
    projects, this step measures, against the same 2-minute limit).
  - **Past 120 s:** stop and report both numbers. The main session asks the orchestrator.
  - "matches the baseline" fails for the Pro until task 18 writes `a/pro`; that is expected. The round's part of the
    verdict holds.
- [ ] **Step 6: Commit** red, then code.

### Task 14: the Pro-only regressions: PR1, PR1b, PR5, PR5b, PR5c

**Files:**
- Create: `cli/src/testing/dialAppEval/proScenarios.ts` (`export function proScenarios(): Scenario[]`)
- Test: `cli/src/testing/dialAppEval/proScenarios.spec.ts`
- Modify: `cli/src/testing/dialAppEval/catalog.ts` (MAIN: `...proScenarios(),` after `...itermScenarios(),`)

**Depends on:** 6, 11, 13. **Effort:** high. **One commit:**
- the scenarios are the test;
- the code they test is merged (`2f76307636`, `18e2b7da5f`);
- their red-then-green is a run, recorded in step 4.

**What every scenario has:**
- `devices: ['pro']`, `tiers: ['a']`; PR5c's `devices` is unset (both), changed in review: its expectation is the
  round's, so a run on the round proves it (PM, 2026-12-07). A case that says "as the round" runs on the round;
- `platforms` unset: the catalog's default, darwin, win32 and linux (`catalog.ts` 13, `EVERY_PLATFORM`). Their apps,
  the Claude app and Orca, run on all three (`FRONT_NAMES`), as do the public Claude and Orca scenarios with no tmux;
- the probes `catalog.spec.ts` asks of every scenario;
- copy as the firmware's own literals.

| Id | App, dims | World and steps | Checks |
|---|---|---|---|
| PR1 | claude, P2 | `world: { front: 'other' }`, so no room lands and the Pro stays on Home. `claudeSessions(['a'])` and `claudeGhost`. Steps: `claude.write` a, `listed('claude', ['a'])`. The page was empty at start, so the Pro is on Home. Then: `devices.stop` (`stopped`); wait 21 000; `look` (`hint`); wait 2 000; `devices.start` (`back`); wait until `apps` counts claude 1. | `text` at `hint` shows `Open Harness on your computer.`; `screen` after `back` has `view: 'tabs'`; `ring` after `back`, page claude, expect `['a']`. No `steady`: the not-linked Home keeps its shimmer and bar, with the hint under them, by #4770's design (orchestrator, 2026-12-07). As built, `screen` after `back` is `view: 'agent'`, `tabId: 'claude'`: the firmware reopens a's room after the restart (orchestrator decision), so bug 1's check is the hint. |
| PR1b | claude, P2 | `world: { front: 'other' }`, no session. Wait 2 000; `look` (`quiet`). | `screen` at `quiet` has `view: 'tabs'`; `steady` at `quiet`, 2 000 ms. |
| PR5 | orca, P1 + D2 | `claudeSessions(['a', 'b'])` and `orcaSession('o1')`, `world: { front: 'claude' }`. Steps: `claude.write` a and b, `orcaStarted(['o1'])`, `listed('claude', ['a', 'b'])`, `pick` claude (the page was empty at start, so the Pro is on Home until this pick opens a's agent screen). Then wait 4 000 with no touch; `front` orca (`orca`); wait `FRONT_SETTLE_MS` + 1 000 (`appFilter.ts:4`); `look` (`landed`). | `screen` at `landed` has `tab: 'app'`, `tabId: 'orca'` (P1); `focus` on `o1` after `orca` (D2). |
| PR5b | orca, P1 | As PR5 with no `pick`: `look` (`home`), then the same `front`, wait and `look` (`landed`). As built, the new `home` step takes the Pro Home first, as the ring's focus opens a's room; a guard that passes before and after the fix. | `screen` at `home` and at `landed` has `view: 'tabs'`. |
| PR5c | orca, D2 + P1, both devices | As PR5 up to the `pick`. Then `swipe` to b (`touched`), wait 500, `front` orca (`orca`), wait 2 000, `look` (`landed`): all within 4 s of the touch. | Changed in review (PM): `focus` on `o1` after `orca` (D2), as the round's face slides to o1; `screen` at `landed` has `tab: 'app'`, `tabId: 'orca'`, `agent: 'o1'` (P1, a gap on the round). The round passes; before the firmware fix (fix/pro-front-follow-touch) the Pro shows the Apps screen and fails it. |

**What makes each run on Linux** (tier A injects the platform; on the Linux CI host each runs as darwin, win32 and
linux):
- **PR1, PR1b.** The Claude app's store is at the platform's own first root (`world.ts` 254-256,
  `claudeStoreRoots(platform, …)`), the Linux one `$XDG_CONFIG_HOME/Claude`. `front: 'other'` is `firefox` there
  (`FRONT_NAMES.linux`). `devices.stop` and `devices.start` touch no host part. The hint and Home are the firmware's,
  the same on every platform.
- **PR5, PR5b, PR5c.** Orca's CLI is answered from the model on the platform's own path (`world.ts` 487-497: the `orca`
  deps carry `platform`, Linux's install is `ON_PATH.linux['orca-ide']`). Its panes' maker is Linux's recorded one
  (`steps/sessions.ts` 53-56, 266: `orca-ide` above `RECORDED_ORCA.linux.deb.makerComm`). The front app is told by
  `FRONT_NAMES.linux` (`orca-ide`, `claude-desktop`) through `frontAppId` (`steps/window.ts` 27): the fakes play the
  front app on every platform. The spec's `learnApps` mock answers from `machine.appOf` on any platform, and walks
  iTerm2's server on darwin alone, which none of these uses. `FRONT_SETTLE_MS` (`appFilter.ts` 4) reads no platform.
- **None of the five is darwin-only.** No tmux and no iTerm2, the two reasons public scenarios leave a platform out.

- [ ] **Step 1: Write the failing test.** `proScenarios.spec.ts` covers each id's devices, dims, tiers, platforms and
  check kinds as in the table. Every id's `platforms` holds `linux`. PR1 has no `steady` check and no iTerm2 session.
  It fails: there is no file yet.
- [ ] **Step 2: Write the scenarios.** Wire them into MAIN.
- [ ] **Step 3: Run** `cd cli && npx vitest run src/testing/dialAppEval/proScenarios.spec.ts
  src/testing/dialAppEval/catalog.spec.ts` and `npx vitest run src/testing/dialAppEval/dialAppEval.spec.ts -t 'PR1|PR5'`.
  Every check passes on this head. A failure here is the scenario's to fix, never the firmware's.
- [ ] **Step 4: Red on the parent refs.** Use two scratch worktrees, at `2f76307636^` and at `2f76307636` (which is
  `18e2b7da5f^`). Pass `PRO_SIM_FIRMWARE=<worktree>/devices/harness-pro/firmware` with the same `-t` run.
  - **At `2f76307636^`:** PR1's `text` and PR1b's `steady` score 0.
  - **At `2f76307636`:** PR5's `screen` scores 0, and PR5b passes. PR5c fails on the Pro on this head too (above).
  - Each on darwin, win32 and linux alike: the firmware is the same, and only the daemon's world changes.

  A scenario that passes on its red ref does not reproduce the bug: change the scenario, never the expectation. Remove
  both worktrees, and record the results in the task's report.
- [ ] **Step 5: Commit.**

### Task 15: the regressions on both devices: PR3, PR4, PR6

**Files:**
- Create: `cli/src/testing/dialAppEval/parityScenarios.ts` (`export function parityScenarios(): Scenario[]`)
- Test: `cli/src/testing/dialAppEval/parityScenarios.spec.ts`
- Modify: `cli/src/testing/dialAppEval/catalog.ts` (MAIN: `...parityScenarios(),`)

**Depends on:** 6, 11, 13. It shares `catalog.ts` with task 14, so the two never run side by side. **Effort:** high.
**One commit,** as task 14.

**What every scenario has:**
- `devices` unset (both);
- `tiers: ['a']`: tier B is the next item's (orchestrator, 2026-12-07);
- `platforms` unset: darwin, win32 and linux, as the public Orca scenarios with no tmux (`orcaScenarios.ts`; only O11,
  O24, O25 and O26, with tmux, leave win32 out);
- the probes `catalog.spec.ts` asks of every scenario.

Follow the existing Orca scenarios' layout, rename and swipe steps (`orcaScenarios.ts`).

| Id | App, dims | World and steps | Checks |
|---|---|---|---|
| PR3 | orca, D2 + D1 | `orcaSession('a')` in w1 and `orcaSession('b', { worktree: 'w2' })`, Orca in front, `orcaOpening(['w1'])`, `orca.front` w1, `a` started and listed, the dial on `a`. As built, the person then picks Orca's page and waits for `a` listed again: a Pro's pick lists every worktree's agents (`cableSession.ts` `app.pick`), so `b` has a row to pull the Pro to; on the round, whose ring stays w1's, `still` is a guard. Then, as one block before any layout lists `b`: `hook` b start, then `hook` b turn-start. Then `orca.layout` `['w1', 'w2']`, then `orca.layout` with `renamed: { b: 'Eval Fix' }`, wait 31 000, `hook` b turn-start (`turn`), wait 2 000, `look` (`named`). | `still` on the whole run (D2); `ring` at `named`, page orca, expect `['a', 'b']`, with `names` graded on `Eval Fix` (D1). |
| PR4 | orca, D3 | Two `orcaSession`s in two tabs of w1, Orca in front, both listed. `swipe` b (`b`), then `swipe` a (`back`). | `open` b after `b`; `open` a after `back`: the Orca switch with each one's handle. Recorded as it comes out (spec Q6): the Pro's `noRaise` scores 0, as the daemon opens a Pro's swipe as it opens a tap (`cableHost.ts`). |
| PR6 | claude, D6 + P1 | `claudeSessions(['a', 'b'])` and `orcaSession('o1')`, `world: { front: 'claude' }`. `claude.write` a and b, `o1` started, `listed('claude', ['a', 'b'])`; `hook` a turn-start, then turn-stop with `lastAnswer: 'Eval answer for a.'`; wait 2 000; `front` orca; wait 3 000; `front` claude; wait 3 000; `swipe` b; `swipe` a (`back`); wait 2 000. | `recap` a after `back` is the last answer (D6); `text` after `back` hides `z z z` (P1, a per-check gap on the round). |
| PR7 | claude, D4 | Added after the Harness Max's review. A Harness agent h1 (`harness: true`: tier A's core lists it, `world.ts`), `world: { front: 'other' }`. `listed('harness', ['h1'])`, `pick` harness, listed again; `harness.turn` h1 start (`steps/harness.ts`: the core's cards through the devices' `card`); wait 2 000; `harness.turn` h1 end with `lastAnswer: 'Eval answer for h1.'` (`stop`); wait 3 000, past the daemon's next library; `look` (`settled`); wait 1 000. Tier B refuses `harness.turn`. | `state` h1 done from `stop` to `settled` (`ended`) and after `settled` (`done`), D4. The Pro fails `done` on purpose (its model takes the library's `idle` over Done); the fix is the daemon's `playerLibrary`. |

**What makes each run on Linux** (each runs as darwin, win32 and linux on the Linux CI host, on both devices):
- **PR3.** B's start hook and turn-start come before any layout read lists its terminal. On Linux B's pane is placed
  by its maker as Linux records it (`steps/sessions.ts` 53-56, 266), and the reread after the rename is
  `orca terminal list --include-visual-layouts`, answered from the model through the `orca` deps, which carry
  `platform` (`world.ts` 487-497). Nothing reads macOS's bundle ids (`steps/sessions.ts` 152: `__CFBundleIdentifier`
  on darwin alone).
- **PR4.** Orca's switch commands go through the same `orca` deps on every platform; the check reads the commands run.
- **PR6.** The Claude app's store is at the platform's first root (`world.ts` 254-256), and the fronts are
  `claude-desktop` and `orca-ide` on Linux (`FRONT_NAMES.linux`), told through `frontAppId`.
- **None is darwin-only:** none uses tmux, herdr or iTerm2.

- [ ] **Step 1: Write the failing test.** `parityScenarios.spec.ts` covers shapes as in task 14, `linux` in every id's
  `platforms` included.
- [ ] **Step 2: Write the scenarios.** Wire them into MAIN.
- [ ] **Step 3: Run** the two specs, then `npx vitest run src/testing/dialAppEval/dialAppEval.spec.ts -t 'PR3|PR4|PR6'`.
  - **While `fix/orca-tab-follow` is unmerged:** PR3 fails on both devices.
  - **While `fix/pro-round-parity` is unmerged:** PR6 fails on the Pro and passes on the round.
  - PR4 is recorded as it comes out.
  - With a fix merged before this task, its scenario passes here, and the red side is the revert in Verification 6.
- [ ] **Step 4: Commit.**

### Task 16: PR2

**Files:**
- Modify: `cli/src/testing/dialAppEval/proScenarios.ts`
- Test: `cli/src/testing/dialAppEval/proScenarios.spec.ts`

**Depends on:** 2, 14. **Effort:** high. **One commit.**

- [ ] **Task 2 found a world.**
  - **The scenario:** `PR2`, two apps, P1 + D3, `devices: ['pro']`, `tiers: ['a']`, built from task 2's steps. Label
    the follow `followed`; then `swipe` next ×2 and prev ×2.
  - **Its platforms:** every platform both its apps run on, `linux` among them, as task 2 reported. `platforms` stays
    unset when that is all three. A macOS-only host part is played by tier A's fakes. If task 2 reported that the world
    cannot run on Linux, the main session asks the orchestrator before this task starts; the reason goes in a comment
    on the scenario and in the PR body.
  - **Its checks:** `screen` after `followed` has `tab: 'recent'` (P1), and `opensIn` Y after `followed` (D3).
  - **The proof:** as task 14 steps 3 and 4. It passes on this head, and `opensIn` scores 0 with
    `PRO_SIM_FIRMWARE` at `2f76307636^`.
- [ ] **Task 2 found none.** Add one comment in `proScenarios.ts`: PR2 is left to `test_pod_nav.c`
  `nav_test_recent_swipe_stays_in_app`, with task 2's reason in a sentence. There is no test. This is the branch taken
  (PM decision): the daemon sends the Pro only the shown app's ring and never follows an agent outside it.
- [ ] **Commit.**

### Task 17: CI: `cli-tests` gets the IDF's cJSON and Pillow, and `ci-plan` reads the Pro firmware

**Files:**
- Modify: `.github/workflows/ci.yml` (`cli-tests`, 327-370)
- Modify: `scripts/ci-plan.py` (`DEPENDS["cli"]` 332, `PR_READS["cli"]` 415)
- Test: `scripts/tests/test_ci_plan.py`

**Depends on:** none. **Effort:** high.

**What changes in `cli-tests`:**
- Job `env: IDF_PATH: ${{ github.workspace }}/.ci-esp-idf`.
- After the source checkout:
  - the IDF checkout `firmware-checks` has (`espressif/esp-idf` at `8c750b088c7cd857d079c0eeb495da199b359461`, path
    `.ci-esp-idf`), sparse to `components/json` alone;
  - `git -C "$IDF_PATH" submodule update --init --depth 1 components/json/cJSON`;
  - `python3 -m pip install --user --break-system-packages pillow==12.1.1`.
- No `PRO_FONT`: `pro_sim.sh` sets it itself (task 1).

**What changes in `ci-plan.py`.** Both `DEPENDS["cli"]` and `PR_READS["cli"]` add, with one comment line on why (the
tier A spec builds the Pro sim from them):
- `devices/harness-pro/firmware/main/`;
- `devices/harness-pro/firmware/scripts/gen_fonts.py`;
- `devices/harness-pro/firmware/fonts/LiberationSans-Regular.ttf`;
- `devices/harness-pro/firmware/test/host_esp/`;
- `devices/harness-pro/firmware/test/pro_sim.c`;
- `devices/harness-pro/firmware/test/pro_sim.sh`.

The spec's `pro_sim*` is these two files: a path without a trailing `/` is a file there.

As built: both lists take the whole `devices/harness-pro/firmware/`, since `proSim.ts` hands that folder to
`pro_sim.sh`, and `cli-tests` runs on ubuntu-24.04 with clang-18 as `cc`, the compiler of the firmware's host checks.

- [ ] **Step 1: Write the failing test.** A change to `devices/harness-pro/firmware/main/pod/pod_nav.c`, and one to
  `devices/harness-pro/firmware/test/pro_sim.c`, each select `cli-tests` as well as the firmware jobs.
- [ ] **Step 2: Run** `python3 scripts/tests/test_ci_plan.py`. It fails.
- [ ] **Step 3: Implement.** Then run `actionlint .github/workflows/ci.yml` where it is installed.
- [ ] **Step 4: Run** `python3 scripts/tests/test_ci_plan.py`. It passes, the cross-read scan included. **Step 5:
  Commit** red, then code.

### Task 18: the baseline

**Files:**
- Modify: `cli/src/testing/dialAppEval/baseline.json`, written by the eval command alone and never opened.

**Depends on:** 12 (the eval command builds the sim), 14, 15, 16. **Effort:** medium. **One commit.**

- [ ] **Step 1: Rebase** on `main`. If `fix/pro-round-parity` or `fix/orca-tab-follow` merged since task 15, their
  scenarios now pass.
- [ ] **Step 2: Run the eval, on the PM's turn.** `cd cli && TMPDIR=/tmp npm run eval:dial-apps -- --tier a`. In the
  report:
  - the round's main-set delta lists new keys only (PR3, PR4, PR5c and PR6's round checks);
  - `held out: 0 checks changed` for the round;
  - gate passed, with 0 wrong-session sends and 0 sim faults;
  - a Pro table per app.
- [ ] **Step 3:** `npm run eval:dial-apps -- --tier a --update-baseline`. Check that `git diff --stat` shows
  `baseline.json` alone.
- [ ] **Step 4:** `npx vitest run src/testing/dialAppEval/dialAppEval.spec.ts -t 'baseline'` passes.
- [ ] **Step 5: Commit** with the score table per device, PR4's result and tier A's added time in the message body.
  They go to the PR body too.

**Redo this task** if `main` moves with either fix branch, or with any eval or Pro firmware change, before the merge.

---

## Checked in the code

- **PR1's `steady` at 21 s cannot hold on the fixed firmware.** In `2f76307636`'s `ph_overview.c`, an unlinked Home
  draws `wordmark(s, !m->linked, …)`. While unlinked it shimmers on the 66 ms beat, and the hint shows only while it
  moves (`if (!moving) return;` comes before the hint). 15 s after the devices stop the Pro is unlinked, so the screen
  at 21 s animates in red and green alike. The still wordmark is the linked empty Home, which PR1b checks. So PR1
  checks `text` alone at `hint`, and `steady` is PR1b's alone (orchestrator, 2026-12-07).
- **Labelled moments.** The runner runs a `wait` through `driver.settle`, and only `driver.step` records a step (and a
  label) in `seen.steps`. No public scenario labels a wait. Hence the no-op `look` step. Tier B's driver throws on a
  step it has no handler for, so `look`, `devices.stop` and `devices.start` stay in tier A scenarios.
- **The Pro's ring** comes from the model (`pod_app_agents`). A pick (`POD_A_PICK_APP`) exists only for a Home card
  with agents. So a Pro starts on Home whenever its page is empty at start, and the dial's `swipe` and `tap` pick first
  (spec table).
- **`18e2b7da5f^` is `2f76307636`.** Bug 5's red is bugs 1 and 2's green.
- **The fix branches touch no eval file.**
  - `origin/fix/pro-round-parity` changes `cableSession.ts` and its spec.
  - `origin/fix/orca-tab-follow` changes `devices.ts`, its spec and `cli/AGENTS.md`.

  A throwaway merge is clean. The round keeps its recaps, so the round's PR6 passes before and after.
- **`report.ts` `TARGET = 95`** stays the round's. The Pro's target 100 is spec Q3.
- **Names in the report.** The report names the firmware by `this checkout` or `PRO_SIM_FIRMWARE` and its commit,
  never the folder. `clean` would print `<path>` for any folder under the home or temp, and a home path names the
  person.
- **`local-checks.py --list`.**
  - With the plan's paths and no `cli/vitest.config.ts`: `{}`.
  - With it: all 11 `cli-*` gates, `cli-core` (`npm run test:core`) and `cli-pty` (a cargo build) among them. Hence
    the build in the tier A spec's `vi.hoisted` (orchestrator, 2026-12-07).
- **No CI timing for the tier A spec.** `cli/ci-test-durations.json` has no entry for `dialAppEval.spec.ts`, so its
  shard is placed blind. Proposal 1.
- **Windows.** `dialAppEval.spec.ts` skips tier A on a Windows host for both devices (`describe.skipIf(WINDOWS_HOST)`),
  and the skip stays. `proSim.ts` gives `no cc` on `win32` without running anything, and task 8 tests that. The PR body
  names the Windows gap: no Pro run on a Windows host (orchestrator, 2026-12-07).
- **Linux.** Every regression runs on Linux; none needs a host part only macOS has that tier A's fakes do not play.
  - The platform is injected: `dialAppEval.spec.ts` runs `PLATFORMS` (`['darwin', 'win32', 'linux']`, line 158) on a
    Mac or a Linux host alike, each scenario once per platform it lists.
  - `FRONT_NAMES.linux` (`types.ts` 45) names claude, chatgpt, vscode, cursor and orca, and no iTerm2. Fronts are told
    through `frontAppId(frontName(platform, app))` (`steps/window.ts` 27).
  - The World's `orca` deps carry `platform`, with Linux's install at `ON_PATH.linux['orca-ide']` (`world.ts` 487-497).
    Orca's panes' maker on Linux is the recorded `.deb` one under an `orca-ide` main (`steps/sessions.ts` 53-56, 266).
  - The spec's `learnApps` mock (`dialAppEval.spec.ts` 81-91) answers `machine.appOf` on every platform. It walks
    iTerm2's server with `platform: 'darwin'` only when `machine.itermHome` is set, an iTerm2 scenario's machine alone.
  - A platform leaves the public catalog only for tmux (Windows; O11, O24-O26) or iTerm2 (darwin only). No regression
    uses either.
  - The dial's port options (`discover`, `open`, `inUse`, `canUseUsb`, `reset`) replace the fleet's host reads, so the
    Linux host's `loginctl` and port checks never run (`cableFleet.ts` 136-137; task 10).

## Verification

Heavy runs (2, 5 and 6) wait for the PM's go, one at a time, never beside an eval. Everything runs on this Mac against
fakes only:
- a throwaway home and data folder per scenario (the tier A World's);
- no daemon on 18473, no real app, no account, no network (`netGuard`).

The sim writes only in its build folder (`cli/node_modules/.cache/harness-pro-sim/`) and in `DIAL_EVAL_OUT`.

1. **Types and touched specs, on the final head.** `cd cli && npm run typecheck && npx vitest run src/testing/dialAppEval/
   --exclude src/testing/dialAppEval/dialAppEval.spec.ts`, then the tier A spec filtered:
   `npx vitest run src/testing/dialAppEval/dialAppEval.spec.ts -t 'PR|determin|absolute'`. Expected: pass.
2. **The local gates PR CI does not run.**
   - `python3 scripts/local-checks.py --list $(git diff --name-only origin/main...HEAD)` lists the gates. Expected `{}`:
     `cli/vitest.config.ts` is not touched.
   - `python3 scripts/local-checks.py --run` on a clean tree, on the PM's turn. Its receipt goes in the PR body before
     the push that needs CI.
   - `npm test` once on the final head, on the same turn. Its added time, against task 1's `T_round`, goes in the PR
     body.
3. **The Pro's host tests** (no board; `IDF_PATH` defaults to `~/esp/esp-idf-5.5.4`):
   - `bash devices/harness-pro/firmware/test/run.sh`, which runs `test_pro_sim.sh`;
   - `python3 devices/harness-pro/firmware/test/test_tree_isolation.py`;
   - `python3 devices/harness-pro/firmware/test/test_fonts.py`.
4. **The planner's test.** `python3 scripts/tests/test_ci_plan.py`.
5. **Tier A whole, on the PM's turn** (task 18's run, on the final head). `cd cli && TMPDIR=/tmp npm run eval:dial-apps
   -- --tier a`. A person sees:
   - the round's table as before;
   - a Harness Pro table with P1-P3 (target 100);
   - the gate passed, with 0 sim faults;
   - `Pro sim: this checkout, <commit>`.

   PR CI's `cli-tests` runs the same spec on Linux. By hand: **CI → Run workflow**, `scope=cli`.
6. **Red, then green: the tester's proof** (local, this Mac, the PM's turn). Each check is the tier A spec filtered with
   `-t` to the scenarios named. A scratch worktree takes `cli/node_modules` by `cp -Rc` and is removed after; nothing is
   pushed.
   - **Bugs 1 and 2 (PR1, PR1b, PR2).**
     - `PRO_SIM_FIRMWARE=<worktree at 2f76307636^>/devices/harness-pro/firmware`: PR1 `text`, PR1b `steady` and PR2
       `opensIn` score 0.
     - Then at `2f76307636`: they pass.
     - The report says `Pro sim: PRO_SIM_FIRMWARE, <commit>`.
   - **Bug 5 (PR5).** At `2f76307636`, PR5's `screen` scores 0, and PR5b passes. At `18e2b7da5f`, both pass. PR5c is
     the round's expectation: the round passes it, and the Pro fails it on purpose (task 14).
   - **Bug 3 (PR3, both devices) and bug 6 (PR6, the Pro).** Two cases:
     - **Unmerged:**
       - on this head, red;
       - in a scratch worktree of this head after `git merge --no-edit origin/fix/orca-tab-follow` (or
         `origin/fix/pro-round-parity`), green.
     - **Merged before this item:**
       - in a scratch worktree of this head after `git revert --no-edit <that fix's squash commit>`, red;
       - on this head, green.

     The round's PR6 passes in every case.
   - **PR4:** recorded as it comes out.

   The results, per scenario and device, go in the PR body.
7. **PR CI, by path:**
   - `cli-typecheck`;
   - `cli-tests` (4 shards). The shard holding the tier A spec builds the sim, in the spec's `vi.hoisted`; the other
     shards build nothing. Its time stays under the 10-minute timeout; record it. This is where the six regressions are
     graded on Linux: each runs as every platform it lists (darwin, win32 and linux), on each device it names, and
     `builds the Pro sim on CI` passes.
   - `firmware-checks` (`run.sh` with `test_pro_sim.sh`, `test_tree_isolation.py`);
   - the Pro's firmware jobs by path;
   - `process-checks` and `cross-read-scan`;
   - `linux-e2e`, which runs the dial eval's six e2e files for `cli/src/testing/dialAppEval/`, the held-out one
     included. That is the held-out compatibility check; its file is never opened.

   Expected: `ci/required` green.
8. **Needs the user:** none. No board, no real app and no login of Diego's.

**The PR body also names:**
- the platforms: macOS and Linux run tier A on both devices. Windows is a gap: tier A is skipped on a Windows host, and
  `no cc` is unit-tested alone;
- each regression's platforms (darwin, win32 and linux for all six, PR2 as task 2 found), and any that cannot run on
  Linux with its reason. None is known.

## Proposals for the final report

1. **The tier A spec's CI duration.** After the merge, refresh `cli/ci-test-durations.json` by its own flow, so the
   duration sequencer places it: it may be the longest CLI file now.
2. **No new workflow.** PR CI's `cli-tests` already runs tier A on both devices on Linux, and the red-then-green proofs
   are one-off local runs.

## Settled (orchestrator, 2026-12-07)

1. **Where the sim is built:** in the tier A spec's own `vi.hoisted`, before `node:child_process` is mocked, cached by
   the sources' hash. `cli/vitest.config.ts` is not touched; only the shard that runs the spec builds (tasks 12, 13).
2. **PR1:** `text` alone at the hint. `steady` is PR1b's alone (task 14).
3. **PR3, PR4, PR6:** tier A only, on both devices. Tier B is the next item (task 15). PR5c too, since review (PM): a
   case that says "as the round" runs on the round.
4. **Windows:** tier A stays skipped on a Windows host; `no cc` is unit-tested, and the PR body names the gap.
5. **Time:** task 1 projects as drafted; task 13 measures the real added time against the same 2-minute limit.
6. **Linux:** the regressions are graded on PR CI's Linux. "darwin only" was refused: every regression lists `linux`
   and every other platform its apps run on, and PR1 uses the Claude app, not iTerm2 (tasks 14-16).

## Open questions

None.
