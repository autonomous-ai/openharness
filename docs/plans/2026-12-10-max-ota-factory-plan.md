# Harness Max M5: update over the cable, and a factory image — Implementation Plan

> **For agentic workers:** REQUIRED: docs/joining.md phase 3 runs this plan task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** The Max can take an update over the cable as the Pro does, on an update screen of its own. The Pro's upload
and factory-image scripts serve both boards. The hello keeps offering no update until the PM's first-release PR.
Nothing is built for release, uploaded, published or flashed.

**Architecture:**
- **Pure C, host-tested.** The update's hold, gate, screen, failure notice and "Updated to" notice live in
  `max_feed.c`. A replay over the Pro's real `pro_voice.c` fixes the order `max_app.c` must keep.
- **Drawing.** `max_view.c` draws a new `MAX_SCREEN_UPDATE` frame and the two notices.
- **The app.** `max_app.c` only locks and forwards the Pro's gate, `fw_update_ui_*` hooks and `pro_app_note_update`.
- **The hello.** `CABLE_HELLO_OTA` stays `0`. The flip to `ota:"v1"` goes in the PM's first-release PR, with the first
  `harness-max` image.
- **Bootloader.** The Max compiles the Pro's `wdt_pc` hook where it is.
- **Scripts.** `upload-firmware.sh` and `factory_image.py` each take `--board pro|max` from one small table. Offline
  tests cover both boards.

**Tech Stack:**
- C11: ESP-IDF 5.5.4, on PR CI only; on the host, `cc` with UBSan.
- bash, and Python 3 test scripts.
- vitest: Task 2's two cli specs only.

**Spec:** `docs/plans/2026-12-10-max-ota-factory-design.md` (item #5049). The leader's answers of 2026-12-10
(https://github.com/autonomous-ai/openharness/issues/5049, all seven as recommended; see "Decisions" at the end) hold
under Diego's word for the night. They are on his morning list, and his word wins.

## Global Constraints

**Scope**
- No release build, upload, publish or flash in any task or check.
- No local IDF build. IDF builds run only on PR CI: `pro-firmware-build`, and `max-firmware-build` with its ota_0
  fit.
- One PR: `devices/`, `scripts/`, `Makefile`, plus Task 2's two cli spec files.
- No daemon change, so no `cli-core` gate.
- **The hello is not flipped here.** `CABLE_HELLO_OTA=0` stays in `devices/harness-max/firmware/main/CMakeLists.txt`,
  and the `_Static_assert` in `max_app.c` keeps `== 0`. Unchanged: `devices/harness-pro/firmware/test/test_pro_hello.py`,
  `pro_cable.c`, and the fake Max in `cli/e2e/dialMax.e2e.ts`. All of them change in the PM's first-release PR.
- No CI `nm` check on the Max bootloader; `.github/workflows/` is not touched.

**The board table** (spec §4):

| | `pro` | `max` |
|---|---|---|
| OTA key | `harness-pro` | `harness-max` |
| Project | `harness_pro` | `harness_max` |
| App binary | `harness_pro.bin` | `harness_max.bin` |
| Firmware folder | `devices/harness-pro/firmware` | `devices/harness-max/firmware` |
| Bucket folder | `harness/esp32-pro/bin/` | `harness/esp32-max/bin/` |
| Chip | ESP32-P4 (id 18), v3.0 | ESP32-P4 (id 18), v3.0 |

**Scripts**
- `--board` defaults to `pro`.
- A board that is not `pro` or `max`, or a `--board` with no value, gets the usage line. The script exits 64
  (`upload-firmware.sh`) or 2 (`factory_image.py`) before reading anything.
- `make upload-pro` is unchanged. `make upload-max` is added.
- The factory image is `harness-<board>-<version>-factory.bin`, with these parts:
  - 0x2000: the bootloader;
  - 0x8000: the partition table;
  - 0xF000: `ota_data_initial`;
  - 0x20000: the board's app.

**Copy**
- Only the Pro's words, from `ph_ota.c:42-45` and `pro_app.c`. `·` is U+00B7, written `\xc2\xb7` in C.

  | Where | Words |
  |---|---|
  | headline, writing | `Updating to <to>` |
  | headline, restarting | `Restarting into <to>` |
  | status, below 100 | `Writing the new firmware · keep the cable in` |
  | status, at 100 before the restart | `Checking the new firmware · keep the cable in` |
  | status, restarting | `Almost there` |
  | failure notice (3 s, only while linked) | `Update failed · trying again later` |
  | after a confirmed update, once, 3 s on the first linked screen (`pro_app.c:1237-1255`) | `Updated to <v>` |
  | a voice start that met the gate | `Updating` |

- Nothing else is drawn: no running version, no `<from> → <to>` line. The update screen shows the headline, the status
  and the percent.

**The look**
- Only the existing `MAX_FACES` (`devices/harness-pro/firmware/scripts/gen_fonts.py:63`) and the Max palette.
- `mx_sb_112` and `mx_sb_80` are cut to digits and have no `%`.

**The rest**
- **Bootloader:** the Pro's `wdt_pc`, never `c5_hold`.
- **Dev builds are never offered an image:** the Max's local build is `0.0.99-dev` and its CI build `0.0.99-ci`
  (`shouldOffer`'s plain X.Y.Z rule).
- **Mockups:**
  - only in `/Users/duynguyen/go/src/github.com/autonomous-ai/autonomous-harness/devices/harness-max/mockup/` (the main
    clone; `.gitignore:108`);
  - shown with `open <file>`;
  - never in the repo, a gist or an Artifact link.
- **Goldens:** recorded on macOS arm64 (CI `max-golden` runs on macos-15).
- **Commits:** every commit carries the builder's trailer,
  `Harness-Agent: <pane name> (<role>, <agent>, tab <tab name>)`. A red commit comes before its code wherever a test
  can fail first.

## Review Focus

1. **A finger on the glass when the update screen comes up.** Its lift, swipe or drag must reach nothing, as the Pro
   cancels the contact (`pod_glue.c:1016`).
   Tests: Task 5 `test_update_drops_the_contact`, Task 6 `test_update_frame_has_no_hits`.
2. **A Needs you row or chime due while the image is written.** No card is taken over the update and no chime rings.
   After a failure, the card comes as usual.
   Test: Task 5 `test_no_card_over_the_update`.
3. **The link lost mid-write.** `fw_update.c:180` calls `ui_failed`. Not connected shows without the notice, and voice
   is free again. A relink within 3 s shows the notice.
   Test: Task 5 `test_failed_while_unlinked`.
4. **A second `fw.offer` while one is writing.** The cable runs the gate again; `fw_update_offer` declines without
   `fw.error`, and the cable calls no end. The screen and the hold stay.
   Test: Task 5 `test_second_offer_keeps_the_screen`.
5. **A mistyped board.** `--board maxx`, `--board MAX`, or `--board` with no value gets the usage line. Nothing is
   checked, built or merged, and it never falls back to `pro`.
   Tests: Task 8, case 10; Task 9, `test_main_unknown_board`.

## The hello's `ota:"v1"` is safe, and waits for the release (the leader's condition)

**Why the flip waits for the first release.** The daemon caches only a manifest entry it found (`cableHost.ts`
`firmwareFor`: 30 min, `releases.delete(key)` on a miss). A Max with `ota` and no `harness-max` entry would read the
public `metadata.json` at every hello, keepalives included: every 15 s (`HELLO_SESSION_MS`). So this PR keeps
`CABLE_HELLO_OTA=0`: it changes no daemon behaviour and causes no manifest polling. The PM's first-release PR flips
the hello (`main/CMakeLists.txt`, the `_Static_assert`, `test_pro_hello.py`, the `pro_cable.c` comment and the fake Max
in `cli/e2e/dialMax.e2e.ts`) together with the first `harness-max` image, on Diego's go.

**Even then, no image means no offer, and a dev build is never offered.** This chain is unchanged by the plan:

1. `cableSession.ts:2487` calls `otaKeyFor(hw, 'max', 'v1')`, which gives `'harness-max'` (`fwPush.ts:78`).
2. `cableHost.ts:1706-1723` `firmwareFor` calls `fetchRelease(CABLE_FW_MANIFEST_URL, 'harness-max')`.
   - That returns `null` when the manifest has no entry for the key (`fwPush.ts:118-119`).
   - Then `if (!release || !shouldOffer(…)) return null`.
3. `cableSession.ts:2511`: `if (!candidate) return`. There is no `fw.offer` and no transfer.
4. **The dev-build rule.** `shouldOffer` (`fwPush.ts:95-107`) offers only to a running version that is plain
   `X.Y.Z` and strictly older.
   - `0.0.99-pod`, `0.0.99-dev` and `0.0.99-ci` never get an offer.
   - Pinned by `fwPush.spec.ts:28-34` ('never touches a dev build') and `:269-271` ('pro -pod version not offered').

**Tests that exist:**
- `fwPush.spec.ts`: 'max with ota v1 is offered the harness-max entry' (the key).
- `cableSession.spec.ts:1436-1445`: a Max with `ota` asks `firmwareFor` for `'harness-max'`.
- `cableHost.spec.ts:76-82`: `firmwareFor` gives `null` when the manifest read fails, which is the same `!release`
  branch.

**What no test pins:** a manifest that is read but has no `harness-max` entry, and a Max v1 session whose lookup
comes back empty. Task 2 adds both, as the guard for the release's flip.
- It is a cli test-only task, in `fwPush.spec.ts` and `cableSession.spec.ts`, with no local gate.
- `cableHost.spec.ts` is left alone because it would need `cli-core`.

**The log line.** In this PR the Max greets without `ota`, so the daemon keeps writing
`cable: not offering firmware — board "max" has no image channel` (`cableSession.ts:2492`) once per device, as today,
and `dialMax.e2e.ts` keeps asserting it. After the release's flip, a Max v1 with no `harness-max` entry gets no
firmware line, only its greeting, `cable: dial <mac> on fw <fw> proto 2 hw harness-max board max…`
(`cableSession.ts:1712`); "offering firmware" needs a candidate. Task 2 pins that greeting-only log.

**The first offer** can only come with the PM's first-release PR (the hello's flip and `make upload-max`), on Diego's
go. No task here publishes or flips.

---

### Task 1: The update screen's mockup

**Effort:** high. **Depends on:** none.

**Files:**
- Create (main clone, gitignored; never in the worktree, never committed):
  `/Users/duynguyen/go/src/github.com/autonomous-ai/autonomous-harness/devices/harness-max/mockup/max-update-m5.html`
- Read, all in that folder:
  - `max-ui-v5.html`: `.glass` 1920 × 480; palette `--ground #000`, `--ink #EAEAF0`, `--dim #ADA6AD`, `--fail #FF6B6B`;
    MaxInter from `../../harness-pro/mockup/pro-polish/`;
  - `m2-goldens/*.png`;
  - `max-roadmap-v5.md` §4 (M5).
- Read: `devices/harness-pro/firmware/main/pod/home/ph_ota.c` (the copy and its stages).

**Produces:** five frames at the glass size.
1. Writing, 0 %.
2. Writing, 42 %.
3. Restarting.
4. Failed: the Overview's page 1 (six agents, as in the M2 goldens) with the failure notice.
5. Updated: the same Overview with "Updated to 0.1.4".

Each frame gets a notes panel naming, for every element, its face from `MAX_FACES`, its colour and its box. Use
`0.1.4` as the new version. The frames carry only the Copy table's words: no running version and no `→` line. Nothing
on the frames can be tapped. Task 6 follows these frames.

**The draft's faces** (Task 6's tests assert these unless the notes change them):

| Element | Face | Colour |
|---|---|---|
| headline | `mx_sb_52` | `INK` |
| status | `mx_sb_32` | `DIM` |
| percent digits | `mx_sb_112` | `INK` |
| the `%` after the digits | `mx_sb_52` | `INK` |
| progress | a bar, track and fill; the mockup sets its geometry | |
| failure notice | `mx_sb_32` | `FAIL` (the Pro's red pill) |
| "Updated to" notice | `mx_sb_32` | `INK` (the Pro's dark pill, `pod_glue.c:53`; never `FAIL`) |

Both notices go over any linked screen in the same place; the mockup places them.

- [ ] **Step 1:** Write the file.
- [ ] **Step 2:** Run `open <file>` and check the frames by eye against `max-ui-v5.html`.
- [ ] **Step 3:** Send the path to the leader for Diego's morning look. No test and no commit. Task 6 does not wait for
  that look (leader, 2026-12-10); if Diego changes the look, Task 6 is reworked.

---

### Task 2: Pin "no harness-max entry, no offer" in the daemon's tests (cli, test-only)

**Effort:** medium. **Depends on:** none.

**Files** (nothing else under `cli/`):
- Modify: `cli/src/cable/fwPush.spec.ts`
- Modify: `cli/src/cable/cableSession.spec.ts`

**Flag:** this task touches `cli/`, and stays in this PR (leader, 2026-12-10): it is the guard for the release's flip.
- `python3 scripts/local-checks.py --list` on both files prints `{}`: no local gate.
- PR CI adds `companions`, `pty` and `windows-e2e` for these paths. `cli` is already selected by the Pro script paths.

**Red:** none. It pins behaviour that already holds, so it is one commit.

- [ ] **Step 1:** In `fwPush.spec.ts`, add a `describe('fetchRelease')` (restore the mocks after each test):

```ts
const manifest = { 'harness-pro': { version: '0.1.25', url: 'https://x.test/p.bin', sha256: 'a'.repeat(64), size: 10 } }
it('finds no harness-max entry in a manifest that has none', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(manifest)))
  expect(await fetchRelease('http://manifest.test/metadata.json', MAX_OTA_KEY)).toBeNull()
})
it('reads the entry its key names', async () => {   // the control: the same manifest has the Pro's
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(manifest)))
  expect(await fetchRelease('http://manifest.test/metadata.json', PRO_OTA_KEY)).toEqual(manifest['harness-pro'])
})
```

Then add, under `describe('shouldOffer')`, `it('never offers to the Max dev or CI build')`:
- `shouldOffer('0.0.99-dev', '0.1.0')` is false;
- `shouldOffer('0.0.99-ci', '0.1.0')` is false.

- [ ] **Step 2:** In `cableSession.spec.ts`, add a test beside 'max with ota v1 is offered the harness-max entry':
  'a max with ota v1 and no harness-max image is offered nothing'.
  - Set up `firmwareFor = vi.fn(async (_v: string, _k: string) => null)` and a `log` that collects lines.
  - The hello is `{ t: 'hello', product: 'harness', fw: '0.1.0', proto: 2, mac: 'aa:bb', hw: 'harness-max',
    board: 'max', ota: 'v1' }`.
  - Assertions:
    - `firmwareFor` was called with `('0.1.0', 'harness-max')`;
    - `port.types()` holds no `'fw.offer'`;
    - `transfer` is `null`;
    - one line starts with `'cable: dial aa:bb on fw 0.1.0 proto 2 hw harness-max board max'`;
    - no line includes `'offering firmware'` or `'no image channel'`.

- [ ] **Step 3:** Run `cd cli && npx vitest run src/cable/fwPush.spec.ts src/cable/cableSession.spec.ts`. Use the
  machine's arm64 Node 22 setup. Expected: PASS.
- [ ] **Step 4:** Commit: `test(cable): a Max with ota v1 and no harness-max image gets no offer (#5049)`.

---

### Task 3: Each board's image refused by the other, on the device (host), in both runs

**Effort:** high. **Depends on:** none.

**Files:**
- Modify: `devices/harness-pro/firmware/test/test_fw_update.c` (the running project becomes a variable; adds the
  both-ways rows)
- Modify: `devices/harness-max/firmware/test/run.sh` (builds and runs the Pro's `test_fw_update.c`)
- Modify: `scripts/ci-plan.py` (`PR_READS["max"]`)

`PR_READS["max"]` names only the Pro files the Max's builds read (here and in Task 4). The Pro scripts are not listed:
no Max job runs them, and `firmware-checks` tests them for both boards (leader, 2026-12-10).

**Red:** once the run.sh lines are in, this test fails, naming each newly read Pro file that does not select `max`:
`python3 scripts/tests/test_ci_plan.py SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`.
The `test_fw_update.c` rows pin behaviour that already holds (`fw_update.c:295`) and pass on their first run.

- [ ] **Step 1: The running project becomes a variable.** In `test_fw_update.c`:
  - add `static char running_project[32] = "harness_pro";`;
  - `esp_app_get_description()` returns version `"0.0.99-pod"` with `running_project`;
  - `reset()` copies `running_project` into `new_desc.project_name`, so every existing row is still "the same
    product".
- [ ] **Step 2: The both-ways rows.** Add `static void products_apart(void)` and call it from `main()` after
  `end_checks()`. Each row offers and feeds a whole image:

  | running | image | Expected |
  |---|---|---|
  | `harness_max` | `harness_pro` | `c_set_boot == 0 && c_abort && h_failed == 1 && strstr(last_err, "another product")` |
  | `harness_pro` | `harness_max` | the same |
  | `harness_max` | `harness_max` | `c_set_boot == 1 && h_restart == 1` |

  Afterwards, set `running_project` back to `"harness_pro"`.
- [ ] **Step 3:** Run `bash devices/harness-pro/firmware/test/run.sh`. Expected: `test_fw_update: ok`, exit 0.
- [ ] **Step 4: The Max's run.** In the Max's `run.sh`, after the Talk-over-voice block, build the pair as the Pro's
  `run.sh:139-141` does:
  - `fw_update.c` with `-DFW_UPDATE_HOST_TEST -Wframe-larger-than=1024`, linked into the Pro's `test_fw_update.c`;
  - use the Max's `cflags` and the Pro's include folders (`$pro/main`, `$pro/main/sys`, `$pro/test/host_esp`, and any
    other the compile asks for) in one array;
  - then run it.

  `test_ci_plan`'s `max_build_reads` scan follows that array.
- [ ] **Step 5:** Run `bash devices/harness-max/firmware/test/run.sh`. Expected: `test_fw_update: ok`, exit 0.
- [ ] **Step 6:** Run the red test. Expected: FAIL, listing:
  - `devices/harness-pro/firmware/test/test_fw_update.c`;
  - the `host_esp` stand-ins not yet listed. The draft expects `esp_app_desc.h`, `esp_app_format.h`, `esp_ota_ops.h`,
    `esp_partition.h`, `esp_system.h`, `hal/efuse_hal.h` and `mbedtls/sha256.h`; the test's list decides.
- [ ] **Step 7:** Commit (red): `test(max): the Max's host run checks fw_update both ways (#5049)`.
- [ ] **Step 8:** Add exactly the listed paths to `PR_READS["max"]`, in sorted place.
- [ ] **Step 9:** Run `python3 scripts/tests/test_ci_plan.py`. Expected: OK.
- [ ] **Step 10:** Commit: `ci(plan): the Pro's fw_update test runs Max's jobs (#5049)`.

---

### Task 4: The Max's bootloader takes the Pro's wdt_pc hook

**Effort:** high. **Depends on:** Task 3, because both edit the same `PR_READS["max"]` tuple.

**Files:**
- Create: `devices/harness-max/firmware/bootloader_components/wdt_pc/CMakeLists.txt`
- Modify: `devices/harness-max/firmware/CMakeLists.txt:34-36` (the comment)
- Modify: `scripts/tests/test_ci_plan.py` (`max_build_reads`, and `test_every_pro_file_the_max_builds_read_selects_max`)
- Modify: `scripts/ci-plan.py` (`PR_READS["max"]` and its comment)

**Interfaces:** the component compiles the Pro's hook where it is, as the Pro's `bootloader_components/wdt_pc/CMakeLists.txt`
does.
- `PRO_FW` is `get_filename_component(... "${CMAKE_CURRENT_LIST_DIR}/../../../../harness-pro/firmware" ABSOLUTE)`.
- `idf_component_register(SRCS "${PRO_FW}/bootloader_components/wdt_pc/wdt_pc.c" PRIV_INCLUDE_DIRS "${PRO_FW}/main/sys"
  PRIV_REQUIRES hal soc esp_rom)`.
- No `WHOLE_ARCHIVE`: `wdt_pc.c` defines `bootloader_hooks_include` itself. Only the Pro's second hook, `c5_hold`, needs
  it.
- No `c5_hold`.

**Red:** in `test_every_pro_file_the_max_builds_read_selects_max`:
- add `self.assertIn("devices/harness-pro/firmware/bootloader_components/wdt_pc/wdt_pc.c", read)` and
  `self.assertEqual([p for p in read if "/c5_hold/" in p], [])`;
- `max_build_reads` adds `(fw / "bootloader_components/wdt_pc/CMakeLists.txt").read_text()` as a command, with the
  bases `{"${PRO_FW}": pro}`.

Until the component exists, the read raises `FileNotFoundError`.

- [ ] **Step 1:** Make the test changes above.
- [ ] **Step 2:** Run `python3 scripts/tests/test_ci_plan.py SelectionTests.test_every_pro_file_the_max_builds_read_selects_max`.
  Expected: ERROR, no such file.
- [ ] **Step 3:** Commit (red): `test(plan): the Max's bootloader reads the Pro's wdt_pc (#5049)`.
- [ ] **Step 4:** Create the component.
- [ ] **Step 5:** Replace the top-level comment ("The Pro's bootloader hooks (wdt_pc, c5_hold) stay out …") with two
  points:
  - the bootloader takes the Pro's `wdt_pc` (a watchdog reset leaves each core's PC for the next boot's crash record);
  - `c5_hold` stays the Pro's (it holds the Pro module's ESP32-C5 in reset through GPIO13), and whether the Max board
    has that line is open (#5049).
- [ ] **Step 6:** Add `bootloader_components/wdt_pc/wdt_pc.c` to `PR_READS["max"]`. Name the bootloader component's
  `CMakeLists.txt` among the scanned files in its comment.
- [ ] **Step 7:** Run `python3 scripts/tests/test_ci_plan.py`. Expected: OK. The Max's `run.sh` is unchanged; the
  Pro's `run.sh` already tests `wdt_pc.c` (`test_wdt_pc_hook`, board-independent).
- [ ] **Step 8:** Commit: `feat(max): the bootloader keeps the watchdog crumb, as the Pro's (#5049)`.

`max-firmware-build` builds the bootloader with the hook on PR CI. No `nm` step checks it: that waits with the
bootloader question on Diego's list (leader, 2026-12-10), so `.github/workflows/ci.yml` is not touched.

---

### Task 5: The update in the Max's feed: the hold, the gate, the screen and the two notices (pure)

**Effort:** xhigh. **Depends on:** none.

**Files:**
- Modify: `devices/harness-max/firmware/main/app/max_feed.h`, `max_feed.c`
- Modify: `devices/harness-max/firmware/main/app/max_talk.h`, `max_talk.c`
- Modify: `devices/harness-max/firmware/main/app/max_view.c`: only a `case MAX_SCREEN_UPDATE: break;` so the switch
  builds under `-Wall -Werror`; Task 6 draws the frame.
- Test: `devices/harness-max/firmware/test/test_max_feed.c`, `test_max_talk_voice.c`

**Interfaces (Produces):**

```c
// max_feed.h
#define MAX_UPDATE_NOTICE_MS 3000u                                       // pod_ui_notice(_bad)'s 3 s
#define MAX_UPDATE_FAILED "Update failed \xc2\xb7 trying again later"   // pro_app.c fw_update_ui_failed
#define MAX_UPDATED_FMT "Updated to %s"                                  // pro_app.c show_updated
#define MAX_UPDATE_BACKED_OUT "Updating"                                 // pro_app.c block_reason
typedef struct {
    bool held;                        // voice held off: the gate raises it, the screen keeps it
    bool on;                          // the update screen owns the glass
    char to[32];                      // the new version (esp_app_desc_t.version's size), cut to fit
    int pct;                          // 0..100
    bool restarting;
    char notice[48];                  // MAX_UPDATE_FAILED or "Updated to <v>"; "": none (pro_app.c's text[48])
    bool notice_bad;                  // the failure's: drawn in FAIL
    uint32_t notice_ms;               // shown from; ends at + MAX_UPDATE_NOTICE_MS
    char updated[24];                 // a confirmed update's version until a linked tick shows it; "": none (s_updated)
} max_update_t;
// max_screen_kind_t gains MAX_SCREEN_UPDATE, last. max_screen_t gains:
//   const max_update_t *update;   // UPDATE: the whole frame
//   const char *notice;           // update.notice over a linked screen while it lasts; NULL: none
//   bool notice_bad;              // update.notice_bad
// max_feed_t gains: max_update_t update;
bool max_feed_update_gate(max_feed_t *f, bool (*voice_busy)(void));  // held first, then asks; busy: false
void max_feed_update_end_gate(max_feed_t *f);                        // held down unless the screen is on
void max_feed_update_begin(max_feed_t *f, const char *to);           // the screen at 0 % (the `from` is not drawn)
void max_feed_update_pct(max_feed_t *f, int pct);                    // clamped to 0..100
void max_feed_update_restarting(max_feed_t *f, const char *to);      // 100 %, restarting
void max_feed_update_failed(max_feed_t *f, uint32_t now_ms);         // the screen under it, the failure notice
void max_feed_update_confirmed(max_feed_t *f, const char *version);  // pro_app_note_update: waits for a linked tick
void max_feed_talk_backed_out(max_feed_t *f, uint32_t now_ms);       // a start that met the hold
// max_talk.h
void max_talk_backed_out(max_talk_t *t, const char *why, uint32_t now_ms);   // as max_talk_begun refused, with `why`
```

**Rules** (from `pro_app.c:1185-1255`, `:349` and `pod_glue.c:996-1026`):

*The gate*
- `max_feed_update_gate` raises `held`, and only then calls `voice_busy`.
- If busy, `held` goes back to `on` and the gate returns false. So a busy reader never lowers the hold under a screen
  that is showing.

*The screen*
- `begin`, `pct` and `restarting` each show the screen: `on = held = true`.
- The first show sets `f->dropped`, so the contact under way reaches nothing (`pod_ui_touch_cancel`).
- Versions are copied with `pod_copy_str`, and NULL becomes "".

*The failure*
- `failed` sets `on = held = false`, and the notice to `MAX_UPDATE_FAILED`, `notice_bad = true`, at `now_ms`.
- The screen under it (page, card, Talk) is left exactly as it was.

*"Updated to <v>"* (the Pro's `pro_app_note_update` and `show_updated`)
- `confirmed` copies the version into `updated`; it draws nothing by itself.
- The first `max_feed_card_tick` that finds `updated[0]`, `model->linked` and `!on` sets the notice to
  `"Updated to <v>"` (`MAX_UPDATED_FMT`), `notice_bad = false`, at its `now`, clears `updated`, and returns true. So it
  shows on the first linked screen, at once if already linked, and only once.
- A later failure notice replaces it; one notice at a time.

*What the feed shows*
- Every call that changes what is drawn bumps `f->model->revision`, which is what `max_app.c`'s `unlock_redraw` wakes
  on.
- In `max_feed_screen`, `on` gives kind `UPDATE` first, over `UNLINKED` and everything else. It sets `update`, and
  leaves `toast` and `notice` NULL.
- Otherwise the screen is as today, plus `notice = update.notice` and `notice_bad` while `notice[0]`,
  `model->linked` and the kind is not `UNLINKED`.

*Timing and the card*
- `max_feed_card_tick` ends either notice at `notice_ms + MAX_UPDATE_NOTICE_MS` (clears `notice[0]`), as it ends the
  toast. `max_feed_edge` counts that end.
- `card_guard` passes `f->update.on` as `pod_card_guard`'s `ota`, as `pod_glue.c:1203` does.

*Talk backing out*
- `max_talk_backed_out` clears `begin_pending`.
- Only a Talk still in `STARTING` becomes `IDLE`, with `why` as its notice and `vfail++`.
- `max_feed_talk_backed_out` also ends a Reply (`reply_over`), so the card comes back with "Updating" as its line.

*Unchanged*
- `max_feed_chime`: it already takes `updating`.
- `max_feed_why_not_talk`: no tap reaches Talk on the update screen.
- The library sweep: the Pro's runs on during an update.

**The replay order.** `test_max_talk_voice.c` holds it; Task 7 copies it into `max_app.c`. The voice goes first, as in
`talk_tap`:

```c
static bool voice_busy(void) { return pro_voice_open() || pro_voice_start_pending(); }   // atomic readers: allowed under the lock
static bool offer_gate(void) { lock(); const bool ok = max_feed_update_gate(&F, voice_busy); unlock(); return ok; }
static void feed_begin(const char *agent, const char *reply)   // max_app.c begin_voice
{
    pro_voice_begin(agent, reply[0] ? reply : NULL);
    if (AFTER_BEGIN) AFTER_BEGIN();
    lock(); const bool held = F.update.held; unlock();
    if (held) pro_voice_end(false);   // the gate came first: no recording over a firmware write
    lock();
    if (held) max_feed_talk_backed_out(&F, now); else max_feed_talk_begun(&F, pro_voice_open(), now);
    unlock();
}
```

- [ ] **Step 1: The feed's tests.** In `test_max_feed.c`, add these tests and call them from `main`:

| Test | Assertions |
|---|---|
| `test_update_gate` | The reader records `s_feed.update.held` and sees it true. An idle reader gives true and `held`. A busy reader gives false and `!held`. After `begin`, a busy reader gives false and `held` stays. |
| `test_update_end_gate` | The gate passes, then `end_gate`: `!held`. `begin`, then `end_gate`: `held && on`. |
| `test_update_screen_owns_the_glass` | Agent page open, toast due, `begin("0.1.4")`: kind `UPDATE`, `pct 0`, `update->to` "0.1.4", `toast == NULL`. `pct(42)`: 42. `pct(150)`: 100. `pct(-5)`: 0. `restarting("0.1.4")`: `pct 100 && restarting`. Link down: still `UPDATE`. |
| `test_update_versions_cut` | A 40-character `to` is stored NUL-terminated, `strlen < 32`. |
| `test_update_drops_the_contact` | `max_feed_touch(down)`, then `begin`: `s_feed.dropped`. |
| `test_no_card_over_the_update` | A ringing row, then `begin`: `card_tick` takes nothing (`!card.up`) and the screen is `UPDATE`. `failed`: the next `card_tick` takes the row, giving `CARD` with `!strcmp(notice, MAX_UPDATE_FAILED) && notice_bad`. |
| `test_update_failed_brings_back` | Page a1, `begin`, `failed(now)`: `AGENT` a1, the failure notice, `notice_bad`, `!held`, `edge <= 3000`. At `now + 2999` the notice is still there. At `now + 3000`, `card_tick` gives notice NULL and the revision moved. |
| `test_failed_while_unlinked` | `begin`, link down, `failed`: `UNLINKED` with notice NULL. Link up at `+1000`: the notice. At `+3000`: none. |
| `test_second_offer_keeps_the_screen` | `begin`, then gate (idle): true, `on && held`. Gate (busy): false, `held` stays. |
| `test_updated_notice_once` | The Pro's `updated_notice` (`test_pro_app.py:2764-2789`). Link down, `confirmed("0.1.0")`, `card_tick(30000)`: notice NULL. Link up, `card_tick(40000)`: true, notice "Updated to 0.1.0", `!notice_bad`. At `42999` it is still there; `card_tick(43000)` ends it. Link down, up, `card_tick(44000)`: none (once only). Already linked, `confirmed("0.1.0")`, `card_tick(50000)`: the notice at once. |
| `test_updated_notice_not_over_the_update` | Linked, `begin`, `confirmed("0.1.4")`, `card_tick`: kind `UPDATE`, notice NULL, `updated` still "0.1.4". |
| `test_talk_backed_out` | A page Talk started (`BEGIN`), then `backed_out`: `IDLE`, `!begin_pending`, notice "Updating", `vfail + 1`. A Reply: the card is back, and `max_feed_card_line` is "Updating". |

- [ ] **Step 2: The replay's tests.** In `test_max_talk_voice.c`, over the real `pro_voice.c`, with `offer_gate` and
  `feed_begin` as above. The fakes' `CHECK(depth == 0)` proves no recorder call is made under the lock.

| Test | What it shows |
|---|---|
| `gate_refused_while_listening` | Talk is listening: `offer_gate()` is false, `REC.recording` goes on, `!F.update.held`. |
| `gate_refused_while_starting` | `IN_BEGIN` runs `offer_gate()` during `pro_voice_begin`'s steps: false. |
| `talk_after_the_gate_backs_out` | `offer_gate()` is true, then a page tap: the voice ends, `!pro_voice_open()`, Talk `IDLE` with "Updating", and no clip sent. |
| `gate_after_begin_sees_the_voice` | `AFTER_BEGIN` runs `offer_gate()`: false, and Talk keeps listening. One of the two always sees the other. |
| `reply_after_the_gate_backs_out` | A card's Reply: the card is back with "Updating". |
| `end_gate_lets_talk_back` | Gate, then `end_gate`: a page tap starts listening. |

- [ ] **Step 3:** Run `bash devices/harness-max/firmware/test/run.sh`. Expected: FAIL, compile errors (the names do
  not exist).
- [ ] **Step 4:** Commit (red): `test(max): the update's hold, gate, screen and notices (#5049)`.
- [ ] **Step 5:** Implement the Interfaces and Rules, plus the `max_view.c` placeholder case.
- [ ] **Step 6:** Run `run.sh`. Expected: `test_max_feed: … checks passed`, `test_max_talk_voice: … checks passed`,
  exit 0. Then `bash devices/harness-max/firmware/test/golden.sh --check`: `golden: 19 screens match`.
- [ ] **Step 7:** Commit: `feat(max): the feed holds voice off for an update and shows its screen (#5049)`.

---

### Task 6: The update frame and the two notices on the glass, with goldens

**Effort:** high. **Depends on:** Task 1 (the look) and Task 5 (the kind and fields). It goes ahead on the leader's go
without waiting for Diego's morning look; if he changes the mockup, this task is reworked (leader, 2026-12-10).

**Files:**
- Modify: `devices/harness-max/firmware/main/app/max_view.c`. It replaces Task 5's placeholder. `max_view.h` changes
  only if a constant is shared.
- Test: `test/test_max_view.c`, `test/max_render.c`, `test/golden.sh` (the list and its header comment),
  `test/golden.txt`.
- Only if the mockup's notes need a glyph a cut face lacks: `devices/harness-pro/firmware/scripts/gen_fonts.py`
  (`MAX_FACES`) and `main/app/max_fonts.h`.
- Out of the repo: PNGs into the main clone's `devices/harness-max/mockup/m5-goldens/`.

**Consumes:** `MAX_SCREEN_UPDATE`, `screen->update`, `screen->notice` and `screen->notice_bad` (Task 5); the frames and
notes (Task 1).

**Rules:**

*The UPDATE frame*
- `hits->n == 0`; band 0, 0; no drag; no toast. `next` is `UINT32_MAX`: a percent change wakes the render task.

*What each state shows* (the Pro's words exactly; nothing else is drawn, no running version and no `→` line)

| State | Headline | Status | Percent |
|---|---|---|---|
| writing (`pct < 100`) | `Updating to <to>` | `Writing the new firmware · keep the cable in` | the percent, and the bar |
| `pct == 100` and not restarting | `Updating to <to>` | `Checking the new firmware · keep the cable in` | 100 |
| restarting | `Restarting into <to>` | `Almost there` | 100 |

*Long versions*
- A version is cut as `ph_ota.c`'s `%.20s`, so the headline stays on the glass.

*The notices*
- `screen->notice` is drawn over `OVERVIEW`, `EMPTY`, `AGENT`, `TALK` and `CARD`: in `FAIL` when `notice_bad` (the
  failure), else in `INK` ("Updated to <v>"), unless the mockup's notes say otherwise.
- It adds no hit and moves none.

**Red:** the assertions fail on the placeholder.

- [ ] **Step 1:** Add these tests to `test_max_view.c`. Screens are built by hand; `text_run` checks a run's face, text
  and ink.

| Test | Assertions |
|---|---|
| `test_update_writing` | Screen `{UPDATE, to "0.1.4", 42}`. Runs: (`mx_sb_52`, "Updating to 0.1.4") in `INK`; (`mx_sb_112`, "42"); (`mx_sb_52`, "%"); (`mx_sb_32`, "Writing the new firmware \xc2\xb7 keep the cable in"). Exactly these four text runs: none holds "\xe2\x86\x92" or a second version. |
| `test_update_frame_has_no_hits` | `hits.n == 0`, `band_x0 == band_x1 == 0`, `hits.kind == MAX_SCREEN_UPDATE`. |
| `test_update_zero` | pct 0: run "0". |
| `test_update_checking` | pct 100: "Checking the new firmware \xc2\xb7 keep the cable in". |
| `test_update_restarting` | "Restarting into 0.1.4", "Almost there" and "100". |
| `test_update_long_version` | A 31-character `to`: the headline run's `x >= 0 && x + w <= 1920`. |
| `test_failed_notice_over_the_overview` | The page-1 Overview with notice `MAX_UPDATE_FAILED`, `notice_bad`: (`mx_sb_32`, `MAX_UPDATE_FAILED`) in `FAIL`. The hits equal the same screen's without the notice (`n`, and each box). |
| `test_updated_notice_over_the_overview` | The same Overview with notice "Updated to 0.1.4", `!notice_bad`: (`mx_sb_32`, "Updated to 0.1.4") in `INK`, not `FAIL`. The hits are unchanged. |
| `test_notice_over_each_linked_screen` | `EMPTY`, `AGENT`, `TALK` and `CARD` each draw it. |

- [ ] **Step 2:** Run `bash devices/harness-max/firmware/test/run.sh`. Expected: FAIL at the first new check.
- [ ] **Step 3:** Commit (red): `test(max): the update frame and its notices (#5049)`.
- [ ] **Step 4:** Draw the frame and the notices from the mockup.
- [ ] **Step 5:** Run `run.sh`. Expected: exit 0.
- [ ] **Step 6: The goldens.** In `max_render.c`, add four screens built through the feed over the page-1 fixture:
  - `update-0`: `begin`;
  - `update-42`: `pct(42)`;
  - `update-restarting`: `restarting`;
  - `update-failed`: `failed` at `NOW`, the Overview with the notice.

  Add them to `golden.sh`'s list and its header comment. "Updated to" gets no golden: the Pro has none for it either
  (its `golden.sh` lists only `ota:0`, `ota:62`, `ota:100` and `ota:restart`); its view test above covers it.
- [ ] **Step 7:** Record on macOS arm64 with `bash devices/harness-max/firmware/test/golden.sh --record`. Expected:
  `golden: wrote 23 screens`. Then run `--check`: `golden: 23 screens match`. `git diff test/golden.txt` shows exactly
  4 added lines.
- [ ] **Step 8: The PNGs.** Convert `test/out/golden/update-*.ppm` to PNG with Pillow into the main clone's
  `devices/harness-max/mockup/m5-goldens/`, `open` them beside the mockup, and send any difference to the leader.
- [ ] **Step 9:** Commit: `feat(max): the update screen and its notices (#5049)`.

---

### Task 7: `max_app.c` forwards the update to the feed

**Effort:** xhigh. **Depends on:** Task 5.

**Files:**
- Modify: `devices/harness-max/firmware/main/app/max_app.c`
- Modify: `devices/harness-max/firmware/main/CMakeLists.txt:104`, the comment only. `CABLE_HELLO_OTA=0` stays.

**Consumes:** Task 5's functions and its replay order.

**Red:** none can be written. No host build compiles `max_app.c`; its order is Task 5's replay
(`test_max_talk_voice.c`), and the review compares it line by line. One commit. PR CI's `max-firmware-build` compiles
it.

- [ ] **Step 1: The gate.**
  - `pro_app_begin_update_gate`: `lock()`, `max_feed_update_gate(&s_feed, voice_busy)`, `unlock()`, and return its
    result. `voice_busy` is `offer_gate`'s reader from Task 5.
  - `pro_app_end_update_gate`: `lock_feed()`, `max_feed_update_end_gate`, `unlock_redraw()`.
- [ ] **Step 2: The screen hooks.** `fw_update_ui_begin`, `_pct`, `_restarting` and `_failed` each call `lock_feed()`,
  then the matching `max_feed_update_*`, then `unlock_redraw(revision)`.
  - `begin` passes only `to`; `from` goes into its log line.
  - `failed` takes `now_ms()`.
  - Keep each hook's log line.
- [ ] **Step 3: "Updated to".** `pro_app_note_update` reads `fw_was_updated(version, sizeof version)` outside the lock,
  as the Pro does; when true: `lock_feed()`, `max_feed_update_confirmed(&s_feed, version)`, `unlock_redraw(revision)`,
  and keep the `update confirmed` log line. The render task's `max_feed_card_tick` (line 391) shows it on the first
  linked screen.
- [ ] **Step 4: The voice start.** `begin_voice` becomes `feed_begin`'s order exactly, with `s_feed` and `now_ms()`.
- [ ] **Step 5: The chime.** `pro_app_needs` calls `max_feed_chime(&s_feed, rang, s_feed.update.held, now)`.
- [ ] **Step 6: Comments; the hello is not flipped.**
  - Rewrite the "until M5" comments at `max_app.c:201` and `:254`: the Max takes an update behind the gate.
  - The `_Static_assert` at `max_app.c:59` keeps `CABLE_HELLO_OTA == 0`. Only its message changes, to "the Max's hello
    offers no update until its first release (main/CMakeLists.txt)".
  - `main/CMakeLists.txt:104`'s comment says the same: the update screen is in, and the PM's first-release PR flips
    `CABLE_HELLO_OTA` with the first `harness-max` image. The define's value stays `0`.
  - Add one line saying the Pro's "glass lit, activity bumped" (`pro_app.c:937`, `:1010`) has nothing to do here: the
    Max has no sleep, dim or button (`app_main.c`).
- [ ] **Step 7:** Run both, expecting no change:
  - `bash devices/harness-max/firmware/test/run.sh`: exit 0;
  - `golden.sh --check`: `golden: 23 screens match`, or 19 if Task 6 is not in yet.
- [ ] **Step 8:** Commit: `feat(max): take an update over the cable behind the voice gate (#5049)`.

---

### Task 8: `upload-firmware.sh` serves both boards; `make upload-max`

**Effort:** xhigh. It writes the shared release manifest, so a wrong key or folder publishes to the wrong board.
**Depends on:** none.

**Files:**
- Modify: `devices/harness-pro/firmware/scripts/upload-firmware.sh`
- Modify: `devices/harness-pro/firmware/test/test_upload_checks.sh` (rewritten offline: synthetic apps and a fake
  esptool; no build, no network)
- Modify: `devices/harness-pro/firmware/test/run.sh` (runs it beside `test_factory_image.py`)
- Modify: `Makefile` (`upload-max` beside `upload-pro`, and in `.PHONY`)

**Interfaces (Produces):**

*The command*
- `upload-firmware.sh [--board pro|max] [--dry-run | --check-only BIN]`, `pro` by default.
- `--board` may come anywhere in the arguments. Anything else, or no value, prints the usage line and exits 64 before
  any read.

*The table*
- One `case "$BOARD"` sets `OTA_KEY`, `PROJECT`, the app `$PROJECT.bin`, and the bucket folder `harness/esp32-<board>/bin/`.
- The build's folder is built from the board's name, `$(dirname "$0")/../../../harness-<board>/firmware`. Never write a
  quoted `devices/harness-max/...` path: the cross-read scan would count it as a Pro read of the Max.
- No CI job runs the build path, so it needs no `DEPENDS` entry.
- The build folder stays `build-release` (gitignored as `build*/` in both boards).

*The test seams*
- `UPLOAD_FW_ESPTOOL` may be set in the environment, for the tests' fake only (renamed from `ESPTOOL` in review so an exported `ESPTOOL` never reaches a real upload); its default is as now.
- Hidden offline flags beside `--merge-test` and `--verify-test`, all taking the board's key:
  - `--version-test SRC.json` prints the version the real path would build. It is the same function: the key's patch
    + 1, `0.1.0` when absent, and an abort if not X.Y.Z.
  - `--plan-test VERSION BIN` prints the `--dry-run` plan. It is the same function `--dry-run` prints after its build,
    with no manifest read and no build.
  - Spec §5.4's "`--dry-run --board max` prints the Max's folder and key" is tested through `--plan-test`. The real
    `--dry-run` reads the production manifest and runs `idf.py`, so no test runs it.

*The literals*
- Every `harness-pro`, `harness_pro` and `esp32-pro` outside the table becomes the row's value, messages included (for
  example "published harness-max 0.1.0").

*The Makefile*
- `upload-max:` runs `bash devices/harness-pro/firmware/scripts/upload-firmware.sh --board max $(ARGS)`.

**Red:** the rewritten test fails against today's script: it has no `--board`, no esptool override and no test
flags.

- [ ] **Step 1: The helpers.** `test_upload_checks.sh` gets two:
  - `app FILE PROJECT VERSION` writes a 0x100-byte app: bytes `32 54 cd ab` at 0x20, the version at 0x30 and the
    project at 0x50, each NUL-terminated;
  - a fake `$T/esptool` prints `Chip ID: 18 (ESP32-P4)` and `Minimal chip revision: v3.0, (legacy min_rev = 3)`, and
    `export UPLOAD_FW_ESPTOOL=$T/esptool`.

  Each case prints `ok` or `FAIL`, and the script exits 1 on any FAIL.
- [ ] **Step 2: The cases.**
  1. A `harness_pro 0.1.0` app with no `--board`: exit 0, "ok: … is harness_pro 0.1.0".
  2. A `harness_max 0.1.0` app with `--board max`: exit 0, "is harness_max 0.1.0".
  3. `--board max` on a `harness_pro` app: exit 1, "project name is 'harness_pro', want harness_max".
  4. `--board pro`, and no `--board`, on a `harness_max` app: exit 1, "want harness_pro".
  5. `harness_pro 0.0.99-pod`, `harness_max 0.0.99-dev` and `harness_max 0.0.99-ci`: "not plain X.Y.Z".
  6. Merge. With `--board max --merge-test` on
     `{"commander":{"version":"1.0.0"},"flasher":{"version":"2.0.0"},"harness-pro":{"version":"0.1.25"}}`: commander,
     flasher and harness-pro are unchanged, and harness-max is 9.9.9. With no `--board`: harness-pro is set and the
     rest kept, as today's case.
  7. `--board max --verify-test ok.json changed.json`, where harness-pro changed: aborts with "changed or dropped a key
     other than harness-max".
  8. Version:
     - harness-pro 0.1.25 only: `--board max --version-test` prints `0.1.0`, and `--version-test` prints `0.1.26`;
     - harness-max 0.1.0: prints `0.1.1`;
     - harness-max `"0.1"`: aborts with "not X.Y.Z".
  9. Plan:
     - `--board max --plan-test 0.1.0 app.bin` contains `harness/esp32-max/bin/0.1.0.bin` and `data["harness-max"]`,
       and neither `esp32-pro` nor `"harness-pro"`;
     - with no `--board` it contains `harness/esp32-pro/bin/0.1.0.bin` and `data["harness-pro"]`.
  10. A mistyped board: `--board maxx --check-only app`, `--board MAX --check-only app` and `--board`. Each exits 64
      with the usage line and prints no `ok:` or `refused:` line.
  11. Keep today's non-object and unparseable manifest cases.
- [ ] **Step 3:** In the Pro's `run.sh`, add `bash "$here/test_upload_checks.sh"` before `test_factory_image.py`.
- [ ] **Step 4:** Run `bash devices/harness-pro/firmware/test/test_upload_checks.sh`. Expected: FAIL lines, exit 1.
- [ ] **Step 5:** Commit (red): `test(pro): upload checks for both boards, offline (#5049)`.
- [ ] **Step 6:** Implement the Interfaces.
- [ ] **Step 7:** Run `test_upload_checks.sh`: every case `ok`, exit 0. Then the Pro's `run.sh`: exit 0.
- [ ] **Step 8: The Makefile, by hand.** There is no test: the root Makefile is outside the Pro's folder.
  - `make -n upload-max ARGS=--dry-run` prints
    `bash devices/harness-pro/firmware/scripts/upload-firmware.sh --board max --dry-run`.
  - `make -n upload-pro` prints the line it printed before.

  **Never run** `--dry-run` (it reads the production manifest and runs `idf.py`) or a bare run (it uploads).
- [ ] **Step 9:** Commit: `feat(firmware): one upload script for the Pro and the Max (#5049)`.

---

### Task 9: `factory_image.py` serves both boards

**Effort:** high. **Depends on:** Task 8 (`--board` on `--check-only`).

**Files:**
- Modify: `devices/harness-pro/firmware/scripts/factory_image.py`
- Test: `devices/harness-pro/firmware/test/test_factory_image.py`

**Interfaces (Produces):**

*The boards*
- A board table: `pro` is (`harness_pro.bin`, `harness_pro`), `max` is (`harness_max.bin`, `harness_max`).

*`make`*
- Signature: `make(build_dir: Path, check_app=check_app, board: str = "pro") -> Path`.
- `flash_args` must name exactly 0x2000, 0x8000, 0xF000 and the board's app at 0x20000. A Pro build given `max` is
  refused on its `0x20000 harness_pro.bin` line.
- The app's `project_name` (bytes 0x50..0x70) must be the board's:
  `Refused("app project is 'harness_pro', want harness_max")`.
- Then `check_app(app_path, board)` runs.
- It writes `harness-<board>-<version>-factory.bin`.

*`check_app`*
- Signature: `check_app(app: Path, board: str) -> str | None`.
- It runs `upload-firmware.sh --board <board> --check-only <app>`.

*`main`*
- `main(argv)` takes `[--board pro|max] BUILD_DIR`.
- Any other shape or board prints the usage line and returns 2.
- It passes the module's `check_app` at call time, so a test may replace it.

**Red:** the new tests fail on today's script.

- [ ] **Step 1: The tests.** The helpers change first:
  - `app(project=b"harness_pro")` writes the project at 0x50;
  - `build(…, app_name=…, project=…)`;
  - `Check.__call__(path, board)` records `(path, board)`.

  `test_good_build` now expects `check.got == [(d / "harness_pro.bin", "pro")]`.

| Test | Expected |
|---|---|
| `test_max_good_build` | `harness_max.bin` with project `harness_max`, board `max`: `harness-max-0.1.96-factory.bin`, the same layout as the Pro's, `got == [(…, "max")]`. |
| `test_max_refuses_a_pro_build` | A Pro build dir with board `max`: refused on "harness_pro.bin"; nothing written. |
| `test_pro_refuses_a_max_build` | The reverse: refused on "harness_max.bin". |
| `test_max_refuses_a_pro_app_by_its_project` | `harness_max.bin` whose project is `harness_pro`: refused with "want harness_max". |
| `test_pro_refuses_a_max_app_by_its_project` | The reverse. |
| `test_main_board_max` | With `fi.check_app` replaced by `Check()`, `main(["--board", "max", str(d)])` is 0 and writes `harness-max-…`. |
| `test_main_unknown_board` | `main(["--board", "maxx", str(d)])` and `main(["--board"])` are 2; stderr starts with "usage:"; nothing written. |

- [ ] **Step 2:** Run `python3 -I devices/harness-pro/firmware/test/test_factory_image.py`. Expected: an
  AssertionError or a TypeError.
- [ ] **Step 3:** Commit (red): `test(pro): the factory image for both boards (#5049)`.
- [ ] **Step 4:** Implement it, and update the module docstring.
- [ ] **Step 5:** Run it. Expected: `test_factory_image: ok`. Then the Pro's `run.sh`: exit 0.
- [ ] **Step 6:** Commit: `feat(firmware): factory image for the Pro or the Max (#5049)`.

---

### Task 10: The Max's README

**Effort:** medium. **Depends on:** Tasks 3, 4, 6, 7, 8 and 9.

**Files:** Modify `devices/harness-max/firmware/README.md` only.

**Red:** none. It is documentation, in one commit.

- [ ] **Step 1: The milestone prose.** Add an M5 line: the Max takes an update over the cable behind the voice gate,
  on its own screen, and says "Updated to <v>" once after a confirmed one. The hello still offers no update
  (`CABLE_HELLO_OTA=0`, no `ota`): the PM's first-release PR flips it together with the first `harness-max` image.
  The M1 to M3 text that says the hello offers no update stays true; point it at that release.
- [ ] **Step 2: Layout.** Add `bootloader_components/wdt_pc`: the Pro's hook, compiled in place, with no `c5_hold`.
- [ ] **Step 3: Host tests.** Use the lines the runs print now, for example `test_fw_update: ok` and
  `golden: 23 screens match`.
- [ ] **Step 4: Boot log and Log lines.**
  - Drop `max: update offer refused (no update screen until M5)` (line 153) and its warning note (line 181).
  - Add the update's lines as the device prints them: `fw_update.c`'s "accepting … into …", "update … written and
    verified: rebooting", "update failed: …" and "offer declined: busy", Task 7's "update ui …" lines, and
    `update confirmed`.
  - The Hello check (line 229: `board max` with no `ota`, and `not offering firmware` once) stays as it is until the
    release.
- [ ] **Step 5: "Release over the cable"**, written like the Pro's `firmware/README.md` "Release runbook (OTA)":
  - the first release flips the hello first (`CABLE_HELLO_OTA=1`, the `_Static_assert`, `test_pro_hello.py`, the fake
    Max in `cli/e2e/dialMax.e2e.ts`), in the same PR as the first image;
  - run `make upload-max ARGS=--dry-run`, then `make upload-max`;
  - the version rule: `harness-max`'s patch + 1, and `0.1.0` the first time;
  - `0.0.99-dev` and `0.0.99-ci` are never offered, but a Max flashed with a plain X.Y.Z below the published one is;
  - the PM releases, on Diego's go.
- [ ] **Step 6: "Factory image"**, written like `devices/harness-pro/README.md` "Factory image":
  - after a release build, run
    `python3 -I ../../harness-pro/firmware/scripts/factory_image.py --board max build-release`;
  - it gives `harness-max-<version>-factory.bin`, written at 0x0 on an erased chip.

  Nothing in this item runs it against the bucket.
- [ ] **Step 7:** Commit: `docs(max): update over the cable and the factory image (#5049)`.

---

## Dependencies and effort

| Task | Depends on | Effort |
|---|---|---|
| 1 Mockup, five frames (main clone, uncommitted) | none | high |
| 2 cli: no harness-max entry, no offer (test-only) | none | medium |
| 3 fw_update both ways, the Max's run, `PR_READS` | none | high |
| 4 Bootloader `wdt_pc` | 3 (the same `PR_READS` tuple) | high |
| 5 Feed: hold, gate, screen, failure and "Updated to" notices | none | xhigh |
| 6 View, the two notices, 4 goldens | 1, 5 | high |
| 7 `max_app.c` wiring (the hello stays `0`) | 5 | xhigh |
| 8 `upload-firmware.sh --board`, `make upload-max` | none | xhigh |
| 9 `factory_image.py --board` | 8 | high |
| 10 Max README | 3, 4, 6, 7, 8, 9 | medium |

The hello's flip (the old Task 8) is not in this plan: it goes in the PM's first-release PR.

**Longest chain:** 3 tasks: 1 → 6 → 10, 5 → 6 → 10, 5 → 7 → 10, 3 → 4 → 10 and 8 → 9 → 10.

## Verification

### Local, on the final head

| Check | Command | Pass |
|---|---|---|
| The Pro's host tests | `bash devices/harness-pro/firmware/test/run.sh` | exit 0; `test_fw_update: ok`, every `test_upload_checks.sh` case `ok`, `test_factory_image: ok`, and `test_pro_hello` ok, unchanged |
| The Max's host tests | `bash devices/harness-max/firmware/test/run.sh` | exit 0; includes `test_fw_update: ok`, `test_max_feed` and `test_max_talk_voice` passing |
| The Max's goldens (macOS arm64) | `bash devices/harness-max/firmware/test/golden.sh --check` | `golden: 23 screens match` |
| The CI plan | `python3 scripts/tests/test_ci_plan.py` | OK; the full-checkout tests run in a worktree |
| cli specs (Task 2), on arm64 Node 22 | `cd cli && npx vitest run src/cable/fwPush.spec.ts src/cable/cableSession.spec.ts` | pass |
| Make targets | `make -n upload-max ARGS=--dry-run`; `make -n upload-pro` | the lines in Task 8 |
| The hello is not flipped | `git diff origin/main -- devices/harness-max/firmware/main/CMakeLists.txt devices/harness-pro/firmware/test/test_pro_hello.py cli/e2e/dialMax.e2e.ts` | `CABLE_HELLO_OTA=0` unchanged; only the CMake comment differs; the other two files unchanged |
| Mockup and golden PNGs | `open` the files in the main clone's `devices/harness-max/mockup/` | the four golden PNGs match their mockup frames |

**Local gates:** `python3 scripts/local-checks.py --list <path>…` prints `{}` for every planned path, including the
two cli specs. There is no local gate. `cli/src/cable/cableHost.spec.ts` would need `cli-core`, which is why Task 2
leaves it alone.

### PR CI (selected by `scripts/ci-plan.py` for these paths)

- **`firmware`:** `firmware-checks`, the Pro's `run.sh`, now with `test_upload_checks.sh`.
- **`pro`:** `pro-firmware-build`, `pro-golden`.
- **`max`:** `max-host-checks`; `max-firmware-build` with the ota_0 fit (no `nm` step on its bootloader);
  `max-golden` on macos-15.
- **The rest:** `cli`, `cross-read-scan` and the process checks.
- **With Task 2, also:** `companions`, `pty`, `windows-e2e`.

The IDF builds of both boards run only here. They build; they never flash.

### What PR CI does not run, for this branch

None applies:
- **CLI coverage gates:** none is listed for these paths; no file is in `architecture.coreFiles.txt` or a gate's area.
- **CLI serial specs:** Task 2 adds tests to two `src/cable` specs but changes no serial code.
- **The full CLI end to end:** there is no CLI behaviour change, and the Max's hello is unchanged, so
  `dialMax.e2e.ts`'s fake Max (no `ota`, "no image channel") still mirrors it.
- **Desktop, Harness Device, VS Code, browser and OS workflows:** not touched.

### End to end

None runs in this item. Each check needs a Max flashed and a `harness-max` image published, with the hello flipped,
and this item does none of that.

**For the PR body, as checks for the release.** Diego runs them on the board after the PM's first-release PR (the
hello's flip and the first `make upload-max`), on his go. They are not run here.
1. **An update.** Plug in a Max running a plain X.Y.Z below the published `harness-max`, built with the flipped hello.
   - The daemon log shows `cable: offering firmware <v> (<n> B)`.
   - The Max shows "Updating to <v>" with the percent rising, then "Restarting into <v>", and reboots.
   - After the reboot, with the cable up, the Max shows "Updated to <v>" for 3 s, once.
   - Its next greeting reads `on fw <v>`, and the Max log shows `update <v> written and verified: rebooting`, then
     `update confirmed`.
2. **A Pro image is refused.** This needs a daemon whose `CABLE_FW_MANIFEST_URL` points at a manifest served on
   127.0.0.1 that names a plain-version Pro image under `harness-max`. Never the bucket.
   - The Max log shows `update failed: image is for another product`, and the daemon logs the `fw.error`.
   - The Max stays on its version and shows "Update failed · trying again later" for 3 s.
3. **A factory image boots.** Write `harness-max-<v>-factory.bin` at 0x0 on an erased Max. It boots to Not connected,
   then greets with `board max` and `ota v1`.
4. **A dev build is never offered.** A Max on `0.0.99-dev` with the flipped hello greets, and no "offering firmware"
   line follows.

Checks 1 and 2 could also run before the first release, against the local manifest, with images the PM builds and the
hello flipped in a local build. That needs an IDF build and a flash, so it is Diego's call, not this item's.

## Decisions (the leader, 2026-12-10)

All seven draft questions were answered as recommended
(https://github.com/autonomous-ai/openharness/issues/5049). They are on Diego's morning list; his word wins.
1. The hello's flip leaves this PR for the PM's first-release PR, with the first `harness-max` image. No manifest
   polling, no daemon behaviour change here; `test_pro_hello.py` and `dialMax.e2e.ts` unchanged.
2. Task 2 (cli tests only) stays in this PR, as the guard for that flip.
3. The writing state uses the Pro's words exactly ("Updating to <new>" and the percent); no from → to line.
4. "Updated to <v>" is shown once after a confirmed update, with the Pro's copy (Tasks 5, 6 and 7).
5. `PR_READS["max"]` names only what the Max's builds read; `firmware-checks` covers the Pro scripts for both boards.
6. No CI `nm` check on the Max bootloader.
7. Task 6 goes ahead without waiting for Diego's look at the mockup, and is reworked if he changes it.

## Open questions

None.
