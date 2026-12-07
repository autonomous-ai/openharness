# Dial hello on host — Implementation Plan

> **For agentic workers:** REQUIRED: run this plan with **devcrew phase 3**, task by task, each task test-first (a red
> commit, then the code commit). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a dial (round or Pro) greets as soon as a USB host appears and drops only its link when the host goes, so a
replug is live again in under 1 s while the screen holds what it showed.

**Architecture:** each firmware gets its own pure pacing function `hello_pace_due` (a new `hello_pace.c/.h`), which the
hello task calls with the host presence it reads itself and the atomic session flag. On the reader's tick, a host absent
for 300 ms calls a new `link_down` (the link half of today's `session_down`); `session_down` keeps the screen half and
still runs at today's 15 s silence. The reader also records when it saw the host arrive, and the `welcome` that starts
the next session logs `session up <N> ms after host` from it. No host, daemon, frame, protocol, copy or display-state
change.

**Tech Stack:** C11 firmware; host tests with `cc` (Python harnesses that lift functions out of the source on the round,
`test_pro_cable.c` linked against `pro_cable.o` on the Pro).

**Spec:** `docs/plans/2026-12-06-dial-hello-on-host-design.md` (approved). Read it beside this plan.

**Base:** `feat/dial-hello-on-host` at `37e8db9a3a`; line numbers below are of that head. `R` stands for
`devices/harness-device/firmware`, `P` for `devices/harness-pro/firmware`.

**Run commands** (no ESP-IDF build, flash or serial anywhere in this plan; the cJSON source is only read):
- Round, one file: `IDF_PATH=$HOME/esp/esp-idf-5.5.4 python3 R/test/<file>.py` (`test_cable_needs.py` needs `IDF_PATH`).
- Round, all: `IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash R/test/run.sh`.
- Pro, all (the only entry for `test_pro_cable.c`): `bash P/test/run.sh` (plain `python3` with Pillow).

## Global Constraints

- Option A: no change under `cli/`, no frame, field or protocol change, no new copy, no new display state.
- Hello cadence: on a host arrival (false→true as the hello task reads it) a hello on the next wake, then one every
  250 ms while there is no session, until 3 s after the arrival (inclusive: at most 13 hellos); then 2 s alone, 15 s in a
  session. A session ends the burst. Never more than one hello per 250 ms.
- Host gone: the host read absent on every reader tick from a first absent tick to one at least 300 ms later
  (`HOST_GONE_MS 300`); a present tick in between starts the count again. Then `link_down("unplug")`.
- The link half (`link_down`), on both: the session flag false, log framing off, `fw_update_abort("session down")`
  (reason string unchanged). Round also: `pet_forget_transfer()` (a half-received pet pack goes with the firmware
  transfer; the packs already held stay). Pro also: `cable_link_reset_decoder()`, `s_seq_last = -1`, `s_seq_on = false`,
  `s_resync_pending = false`, `fw_confirm_session_down()`, and its in-flight cable bookkeeping (`s_lib_requested`,
  `s_agents_building`, `s_agents_torn`). One log line `session down (<why>)`, why `unplug` or `silence`.
- The screen half stays in `session_down` and runs only at the silence rule (`now - s_last_rx_us > SILENCE_MS`), once,
  whether the link is still up or was dropped earlier: features zeroed, agents/machines/apps/Needs you rows forgotten,
  machine name and id cleared, then `ui_set_connected(false)` (round) / `pro_app_machines(rows, 0, "")` and
  `pro_app_link(false, NULL)` (Pro), in today's order.
- Features stay through the hold: the round UI reads `cable_client_supports()` to draw (`ui_habitat.c:1399` forgets
  the Needs texts when `needsText` goes), and `session_up`'s `had_needs` check needs them to forget rows when an older
  daemon welcomes after the replug.
- Measure (both): the reader keeps `static int64_t s_host_at_us = -1;` (-1: no arrival waiting for a welcome), set to
  `now` on the reader tick that sees the host go false→true (the raw read, before any 300 ms rule; a host already there
  at the first tick after boot is an arrival). In `session_up`, inside the `!was` branch, after log framing is on and
  after the existing `session up: …` line: when `s_host_at_us >= 0`, one
  `ESP_LOGI(TAG, "session up %lld ms after host", (long long)((esp_timer_get_time() - s_host_at_us) / 1000))`, then
  `s_host_at_us = -1`. So: no welcome after an arrival, no line; a keepalive welcome, no line; a session that starts
  with no arrival since the last line (or since boot, which a real host cannot give), no line. No identifier in it.
- Single writer (round and Pro): `session_down`, `link_down`, `s_last_rx_us`, the new `s_shown`, `s_host_at_us` and
  the host-gone clock belong to the reader task (`session_up` runs on it). The hello task reads only the host presence and the atomic session flag.
  `test_cable_session.py`'s ownership asserts stay and grow.
- Pro confirmation: `fw_confirm_session_down()` at the link drop; `fw_confirm_session_up()` only at a `welcome` that
  starts a session; the hello burst calls neither. `sys/fw_update.c` is not changed.
- The two firmwares share no code: each has its own `hello_pace.c/.h`, identical in behavior.
- Pro cable code builds under `-Wframe-larger-than=1024` (run.sh `cable_obj`); `hello_pace.c` joins that list. The
  measure adds no buffer to `session_up`'s frame: one `int64_t` at most, the text goes straight to `ESP_LOGI`.
- Platforms: firmware for the round dial (ESP32-S3) and the Pro (ESP32-P4). Host tests run on macOS locally and on
  Linux (clang-18) in `firmware-checks`. Round CI runs only `R/test/test_*.py`, so the round's new test is a `.py`.

## Review Focus

1. **A welcome inside the hold on the Pro.** Same computer: `pro_app_link(true)` is not called (pro_app would read it as
   another computer on a live link and empty the app ring). Another computer: called once, as today. Task 5 tests both.
2. **Features through the hold.** After `link_down` the round still answers `cable_client_supports(needs)`, and an older
   daemon's welcome after the replug still forgets the rows. Task 2 tests it.
3. **A USB blip.** Absent, present, absent: the 300 ms starts again, so a firmware transfer survives a short misread.
   Tasks 2 and 5 test it.
4. **A flapping host.** Arrivals every 10 ms never give more than one hello per 250 ms. Tasks 1 and 4 test it.
5. **No session, no clear.** A dial that never got a welcome (boot, charge-only cable) never runs the screen half, and
   the hold clears exactly once. Tasks 2 and 5 test it.

Also for the reviewer: the cadence interval is chosen when it is checked, not when the last hello went out, so a dial
whose session just ended greets 2 s after its last hello rather than up to 15 s later. That is the spec's "2 s alone".

## Files and order

| Task | Firmware | Files | Depends on | Effort |
|---|---|---|---|---|
| 1 | round | `R/main/hello_pace.{c,h}` (new), `R/test/test_hello_pace.py` (new), `R/test/run.sh`, `R/main/CMakeLists.txt` | — | high |
| 2 | round | `R/main/cable_client.c`, `R/test/test_cable_session.py`, `R/test/test_cable_needs.py` | — | high |
| 3 | round | `R/main/cable_client.c`, `R/test/test_cable_session.py` | 1 | high |
| 4 | Pro | `P/main/cable/hello_pace.{c,h}` (new), `P/test/test_hello_pace.c` (new), `P/test/run.sh`, `P/main/CMakeLists.txt` | — | high |
| 5 | Pro | `P/main/cable/pro_cable.c`, `P/test/test_pro_cable.c`, `P/test/host_esp/esp_log.h`, `P/test/run.sh` | — | high |
| 6 | Pro | `P/main/cable/pro_cable.c`, `P/test/test_pro_cable.c` | 4 | high |

Tasks 2 and 3 share files, as do 5 and 6, and 4 and 5 share `P/test/run.sh`: devcrew runs each such pair one after
the other, in either order. Round and Pro tasks share nothing and run in parallel.

---

### Task 1: Round pacing function

**Files:** create `R/main/hello_pace.h`, `R/main/hello_pace.c`, `R/test/test_hello_pace.py`; modify `R/test/run.sh`
(add `python3 "$here/test_hello_pace.py"` beside `test_cable_session.py`), `R/main/CMakeLists.txt` (add `"hello_pace.c"`
to `BOARD_SRCS` after `"cable_client.c"`).

**Interfaces — Produces** (`hello_pace.h`, includes only `<stdbool.h>`, `<stdint.h>`):

```c
#define HELLO_ALONE_MS     2000    // no session: the daemon cannot see the dial until it speaks
#define HELLO_SESSION_MS   15000   // session up: a keepalive, and a re-introduction to a restarted daemon
#define HELLO_BURST_MS     250     // after a host arrival, with no session: the hello task's own wake
#define HELLO_BURST_FOR_MS 3000    // ... for this long after the arrival (inclusive)
typedef struct { bool sent, host, burst; int64_t last_us, arrived_us; } hello_pace_t;   // zeroed = boot
bool hello_pace_due(hello_pace_t *p, int64_t now_us, bool host, bool session);
```

Rules, in order: (1) `host && !p->host` starts a burst (`burst = true`, `arrived_us = now_us`); `p->host = host`.
(2) `session`, or `now_us - arrived_us > HELLO_BURST_FOR_MS * 1000`, ends the burst. (3) The interval is
`HELLO_BURST_MS` in a burst, else `HELLO_SESSION_MS` with a session, else `HELLO_ALONE_MS`. (4) Due when `!sent` or
`now_us - last_us >= interval`; when due, `sent = true`, `last_us = now_us`. Move the "why the dial greets on a cadence"
comment from `cable_client.c:33-41` into the header (Task 3 deletes the old copy).

- [ ] **Step 1: Write the failing test** `R/test/test_hello_pace.py`: writes a C `main` that includes `hello_pace.h`,
  compiles it with `main/hello_pace.c` (`cc -std=c11 -Wall -Wextra -Werror -O1 -g -fsanitize=${SANITIZERS:-undefined,bounds}
  -I main`, as `test_cable_session.py` does) and runs it. Calls on a 250 ms grid unless stated; `t` in ms:
  - boot, no host (charge-only cable): due at 0, not at 250…1750, due at 2000; over 0…20000 exactly 11 dues.
  - arrival: last hello at 2000, host from 2250: due at 2250 and every 250 through 5250 (13 dues from the arrival),
    not at 5500…7000, due at 7250.
  - a session ends the burst: arrival at T, due at T and T+250, session from T+500: no due until T+15250, due there.
  - in a session with the host steady: due every 15000.
  - the session ends (host present, no arrival): due 2000 after the last hello.
  - a second arrival (host false at one call, true at the next) after the burst ended restarts it: 13 dues again.
  - a host present at the first call is an arrival: the boot hello, then every 250 for 3 s.
  - flapping: calls every 10 ms for 10 s, host toggling on every call, no session: every two consecutive dues are at
    least 250 ms apart.
  - a host arrival with a session up gives no extra hello: the next due stays 15000 after the last.
  Prints `hello pace: PASS`.
- [ ] **Step 2: Run** `python3 R/test/test_hello_pace.py`. Expected: FAIL (cc: `hello_pace.h` not found).
- [ ] **Step 3: Commit the red test** (`test_hello_pace.py` only).
- [ ] **Step 4: Implement** `hello_pace.h`/`hello_pace.c` per the rules above; add the `run.sh` line and the
  `CMakeLists.txt` entry.
- [ ] **Step 5: Run** `python3 R/test/test_hello_pace.py`. Expected: `hello pace: PASS`, exit 0.
- [ ] **Step 6: Commit** the source, header, `run.sh` and `CMakeLists.txt`.

### Task 2: Round link drop on host gone, screen held until silence

**Files:** modify `R/main/cable_client.c` (statics `:74-84`, `session_up` `:916-956`, `session_down` `:958-1000`,
`session_tick` `:1589-1611`), `R/test/test_cable_session.py`, `R/test/test_cable_needs.py`.

**Interfaces — Produces** (all `static` in `cable_client.c`, reader-owned):
- `#define HOST_GONE_MS 300` beside `SILENCE_MS`.
- `static bool s_shown;` the screen still shows a session's state: set in `session_up` next to `s_session = true`,
  cleared in `session_down`.
- The host-gone clock: the time of the first absent tick of the current absent run (implementer's representation).
- `static void link_down(const char *why)`: returns at once with no session; else the round's link half from Global
  Constraints, `pet_forget_transfer()` included (it moves out of `session_down`, so the silence clear after an unplug
  does not call it again), then `ESP_LOGI(TAG, "session down (%s)", why)`.
- `static int64_t s_host_at_us = -1;` and the `session up <N> ms after host` line, as in Global Constraints (Measure):
  set in `session_tick` beside the existing `host && !s_usb_host` arrival, read and reset in `session_up`.
- `static void session_down(const char *why)`: returns at once when `!s_session && !s_shown`; else `link_down(why)`,
  `s_shown = false`, then today's screen half in today's order (features 0, agents, machines, apps, `ui_needs_forget()`,
  machine name and id, `ui_set_connected(false)`).
- `session_tick`: after the existing `s_alone_since_us`/`s_usb_host` lines, update the host-gone clock from `host`; with a
  session and the host gone `>= HOST_GONE_MS`, `link_down("unplug")`; then the silence check becomes
  `(s_session || s_shown) && now - s_last_rx_us > SILENCE_MS * 1000` → `session_down("silence")`. The hint code is
  unchanged (while the screen holds, `s.connected` stays true and the wordmark hint is not drawn).

- [ ] **Step 1: Write the failing tests.**
  - `test_cable_session.py`: lift `link_down` and `HOST_GONE_MS` as the file already lifts
    `session_down`/`session_tick`/`OPEN_APP_HINT_MS`, and declare the new statics in its prelude (`s_host_at_us = -1`);
    count `ui_set_connected(false)` calls, `fw_update_abort` calls, framing-off calls and `pet_forget_transfer` calls
    (`pet_forgets`) in the stubs. New cases after the hint checks, ticks driven by hand (`now`, `usb_host`):
    - unplug: session up, `s_shown`, `connected`, `s_features = 1023`; absent at t, t+299 ms: still `s_session`;
      absent at t+300 ms: `!s_session`, one abort, framing off, `pet_forgets + 1`, and `connected`,
      `s_features == 1023`, `down_count` and `needs_forgotten` unchanged.
    - blip: absent t, present t+100, absent t+200, absent t+499: session stands; absent t+500: dropped.
    - the hold clears at silence: after the drop, a tick at `s_last_rx_us + 15 s` changes nothing; at `+15 s + 1 µs`:
      `needs_forgotten + 1`, `down_count + 1`, `!connected`, `s_features == 0`, `pet_forgets` unchanged; the next tick
      clears nothing more.
    - the arrival is timed on the raw read: `s_host_at_us = -1`, absent tick at t, present tick at t+100 ms:
      `s_host_at_us == t+100 ms`; a present tick at t+200 ms leaves it; absent at t+300, present at t+350:
      `s_host_at_us == t+350 ms` (no 300 ms rule on the way in).
    - no session, no clear: `s_session = s_shown = false`, host absent, ticks over 16 s: no `ui_set_connected(false)`,
      `needs_forgotten` and `down_count` unchanged.
    - the existing reader trace and silence case keep their asserts (silence with the link up still runs both halves).
  - `test_cable_needs.py`: lift `link_down` too, declare `s_shown`, make `msg()` record its type (`machines.list`,
    `agents.list`) and `ui_set_connected` count `false` calls. New case `hold()`, added to `main`:
    `WELCOME_NEEDS`, `LIST` (one row); `link_down("unplug")`: `!s_session`, `needs.count == 1`, `forgets` unchanged,
    `cable_client_supports(CABLE_FEATURE_NEEDS)`; `WELCOME_NEEDS` again: `s_session`, `needs.count == 1`, `forgets`
    unchanged, `machines.list` and `agents.list` asked once each, no `ui_set_connected(false)`; `link_down`, then
    `WELCOME_OLD`: `forgets + 1` (an older daemon after the replug); `session_down("silence")` then clears once.
    Declare `static int64_t s_host_at_us = -1;` in the prelude and make `ESP_LOGI` (`:41`) record each line it is given
    (`snprintf` into a ring of 8 lines of 96 bytes, with a count) instead of dropping it. New case `timed()`, added to
    `main`, from no session:
    - `s_host_at_us = clock_us - 420000`; `WELCOME_NEEDS`: exactly one recorded line starts with `session up ` and a
      digit, and it reads `session up 420 ms after host`; `s_host_at_us == -1`.
    - `WELCOME_NEEDS` again (a keepalive): no new such line.
    - `link_down("unplug")`, then `WELCOME_NEEDS` with `s_host_at_us == -1` (no arrival since): no new such line.
    - `link_down("unplug")`, `s_host_at_us = clock_us - 75000`, no welcome: no new such line; then `WELCOME_NEEDS`:
      one line, `session up 75 ms after host`.
- [ ] **Step 2: Run** `python3 R/test/test_cable_session.py` and
  `IDF_PATH=$HOME/esp/esp-idf-5.5.4 python3 R/test/test_cable_needs.py`. Expected: FAIL (`link_down` not found in
  `cable_client.c`).
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Implement** the split, `s_shown`, the host-gone clock, `s_host_at_us`, the measure line in
  `session_up` and the tick changes as above.
- [ ] **Step 5: Run** both commands again, then `IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash R/test/run.sh`. Expected: exit 0;
  `USB session: ... PASS`.
- [ ] **Step 6: Commit** `cable_client.c`.

### Task 3: Round hello task greets on host arrival

**Files:** modify `R/main/cable_client.c` (`session_task` `:1613-1630`; remove `HELLO_ALONE_MS`/`HELLO_SESSION_MS` and
the cadence comment `:33-43`, keep `SILENCE_MS` and `OPEN_APP_HINT_MS`; `#include "hello_pace.h"`),
`R/test/test_cable_session.py`.

**Interfaces — Consumes:** `hello_pace_t`, `hello_pace_due()` from Task 1. `session_task` keeps a local
`hello_pace_t` (zeroed) and on each wake calls `hello_pace_due(&pace, esp_timer_get_time(),
usb_serial_jtag_is_connected(), atomic_load(&s_session))`, sending `send_hello()` when due; the 250 ms
`vTaskDelay` stays.

- [ ] **Step 1: Write the failing test** in `test_cable_session.py`: lift the real `session_task` (replacing the stub
  at `session_task(void *arg) { (void)arg; }`), compile `main/hello_pace.c` with `-I main`, stub `ulTaskNotifyTake`,
  `send_hello` (records `now`), and `vTaskDelay` (asserts 250, advances `now` by 250 ms, applies a script of `usb_host`
  and `s_session` by time, `longjmp`s out after the script). Trace, wakes every 250 ms from 0: no host: hellos at 0
  and 2 s; host appears at 3.1 s: hellos at the wakes at 3.25, 3.5 and 3.75 s; `s_session` set before the wake at 4 s:
  no hello until 18.75 s, one there. Grow the ownership asserts: `session_task` contains none of `session_down(`,
  `link_down(`, `s_last_rx_us`, `s_shown`, `s_host_at_us`, `s_session =`.
- [ ] **Step 2: Run** `python3 R/test/test_cable_session.py`. Expected: FAIL (today's task sends its next hello 2 s after
  the last, not at the wake after the arrival; a compile error on `HELLO_ALONE_MS` in the lifted body is also red).
- [ ] **Step 3: Commit the red test.**
- [ ] **Step 4: Implement** the wiring and the removals.
- [ ] **Step 5: Run** `python3 R/test/test_cable_session.py`, then `IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash R/test/run.sh`.
  Expected: exit 0.
- [ ] **Step 6: Commit** `cable_client.c`.

### Task 4: Pro pacing function

**Files:** create `P/main/cable/hello_pace.h`, `P/main/cable/hello_pace.c`, `P/test/test_hello_pace.c`; modify
`P/test/run.sh` (add `"$cable/hello_pace.c"` to the `cable_obj 1024` list, and build and run `test_hello_pace` from
`test_hello_pace.c` plus `$out/cable_hello_pace.o` right after `test_pro_cable`), `P/main/CMakeLists.txt` (add
`"cable/hello_pace.c"` after `"cable/cable_scroll.c"`).

**Interfaces — Produces:** the same header and rules as Task 1 (the Pro's own copy, written here, not shared).

- [ ] **Step 1: Write the failing test** `P/test/test_hello_pace.c` with the same cases and values as Task 1's test,
  using the file's `CHECK` style; prints `test_hello_pace: N checks passed`.
- [ ] **Step 2: Run** `bash P/test/run.sh`. Expected: FAIL (cc: `cable/hello_pace.c` / `hello_pace.h` not found; the
  `run.sh` lines go in this red commit).
- [ ] **Step 3: Commit the red test** (`test_hello_pace.c`, `run.sh`).
- [ ] **Step 4: Implement** `hello_pace.h`/`.c`; add the `CMakeLists.txt` entry.
- [ ] **Step 5: Run** `bash P/test/run.sh`. Expected: exit 0, `test_hello_pace: … checks passed`.
- [ ] **Step 6: Commit** the source, header and `CMakeLists.txt`.

### Task 5: Pro link drop on host gone, screen held until silence

**Files:** modify `P/main/cable/pro_cable.c` (statics `:56-75`, `session_up` `:995-1034`, `session_down` `:1036-1059`,
`pro_cable_tick` `:1218-1233`), `P/test/test_pro_cable.c`, `P/test/host_esp/esp_log.h`, `P/test/run.sh`.

**Interfaces — Produces** (static, reader-owned): `HOST_GONE_MS 300`; `s_shown`; the host-gone clock;
`link_down(const char *why)` (the Pro's link half from Global Constraints); `session_down(const char *why)` (returns
when `!s_session && !s_shown`; else `link_down`, `s_shown = false`, then features 0, `cable_machines_clear`,
`s_agent_count = 0`, machine name and id cleared, `pro_app_machines(s_machines.rows, 0, "")`, `pro_app_link(false, NULL)`).
`pro_cable_tick`: read `cable_link_host_present()`, update the clock, `link_down("unplug")` as on the round, and the
silence check becomes `(s_session || s_shown) && …`. `session_up`: `moved` is judged against `s_shown` instead of `was`
(the held screen's machine id is kept through the hold); after the `was && !moved` early return, the staging reset and
the list requests run as today, but `pro_app_link(true, s_machine_name)` only when `!s_shown || moved`; then
`s_shown = true`. `fw_confirm_session_up` stays under `!was`.
The measure (Global Constraints): `s_host_at_us`, plus the reader's last raw host read (`static bool s_host_seen`,
starts false), both set in `pro_cable_tick` from the same `cable_link_host_present()` read the host-gone clock uses;
the line goes in `session_up`'s `!was` branch after `session up: %s`.
Test support, so the Pro's test can see the line: `host_esp/esp_log.h` gains, under `#ifdef HOST_ESP_LOG_HOOK` only,
`void host_esp_logi(const char *tag, const char *fmt, ...) __attribute__((format(printf, 2, 3)));` and an `ESP_LOGI`
that calls it; without the define the header is as today, so every other Pro host test is unchanged. In `run.sh`,
`cable_obj` and the `test_pro_cable` link add `-DHOST_ESP_LOG_HOOK` (only the cable objects and their one test).

- [ ] **Step 1: Write the failing tests** in `test_pro_cable.c`:
  - The stub `host_present` starts `true` (comment: the host is there unless a test unplugs it). `self_replug` sets
    `host_present = false` before its first tick and, if the earlier tests moved the re-plug backoff, starts from
    `welcome(); end_session();` as `replug_spares_a_frame_in_flight` does; both re-plug tests end with
    `host_present = true`.
  - The recorder keeps `confirm_since` (`fw_confirm_session_up(ms)` sets `ms ? ms : 1`, `fw_confirm_session_down()`
    sets 0) and `static bool session_30s(uint32_t now_ms)` (`confirm_since && now_ms - confirm_since >= 30000`).
  - `unplug_drops_the_link_only`: `welcome()`, `reset()`; absent ticks at t and t+299 ms: connected; at t+300 ms:
    `!pro_cable_connected()`, `nev == 0` (no `EV_LINK`, no `EV_MACHINES`), `confirm_downs + 1`, `fw.aborts + 1` with
    `"session down"`, `decoder_resets + 1`.
  - `a_usb_blip_keeps_the_session`: absent t, present t+100, absent t+200, absent t+499: connected; t+500: dropped.
  - `the_hold_clears_at_silence`: after the drop, a tick at the last frame + 15 s: `nev == 0`; at +16 s: exactly
    `EV_MACHINES` (n1 0) then `EV_LINK` (n1 0); a further tick adds nothing; `confirm_downs` grew by 1 in all.
  - `welcome_inside_the_hold`: drop, host back, `welcome()` (machine m1) 5 s later: connected, no `EV_LINK`,
    `machines.list` and `agents.list` sent, `confirms + 1`; a tick at the old 15 s mark clears nothing. Again with a
    welcome naming machine m2: one `EV_LINK` with n1 1.
  - `unplug_never_brings_confirmation_closer`: `welcome()` at T0, pings every 5 s while plugged; unplug at T0+20 s
    (drop at T0+20.3 s); replug and `welcome()` at T0+25 s; at T0+30 s `!session_30s(now_us / 1000)`; at T0+55 s
    `session_30s(now_us / 1000)`.
  - The recorder defines `host_esp_logi`: `vsnprintf` into a ring of 8 lines of 96 bytes, with a count; a helper
    counts recorded lines that start with `session up ` and a digit.
  - `the_welcome_is_timed_from_the_host` (with `block_us` 0): from no session, host absent on a tick, present on the tick at T;
    `now_us = T + 420 ms`, `welcome()`: one new timed line, `session up 420 ms after host`. A keepalive `welcome()`:
    none. Silence ends the session with the host steady (no arrival), then `welcome()`: none. Host absent then present
    at T2, ticks for 3 s with no welcome: none; `welcome()` at T2 + 3.5 s: one, `session up 3500 ms after host`.
  - Add each to `main` after `replug_spares_a_frame_in_flight`. Existing cases keep their asserts.
- [ ] **Step 2: Run** `bash P/test/run.sh`. Expected: FAIL in `test_pro_cable` at `unplug_drops_the_link_only` (today the
  session stands until silence). The `esp_log.h` hook and the `run.sh` flag go in this red commit (the test defines
  `host_esp_logi`, so it links only with them).
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Implement** the split, `s_shown`, the clock, `s_host_at_us`/`s_host_seen`, the tick and `session_up`
  changes, the measure line included.
- [ ] **Step 5: Run** `bash P/test/run.sh`. Expected: exit 0, `test_pro_cable: N checks passed`.
- [ ] **Step 6: Commit** `pro_cable.c`.

### Task 6: Pro hello task greets on host arrival

**Files:** modify `P/main/cable/pro_cable.c` (`hello_task` `:1235-1249`; remove `HELLO_ALONE_MS`/`HELLO_SESSION_MS`
`:42-43` and fold their comment into `hello_pace.h`'s; `#include "hello_pace.h"`), `P/test/test_pro_cable.c`.

**Interfaces — Consumes:** Task 4's `hello_pace_t`/`hello_pace_due()`. `hello_task` keeps a zeroed local
`hello_pace_t` and calls `hello_pace_due(&pace, esp_timer_get_time(), cable_link_host_present(),
atomic_load(&s_session))` on each 250 ms wake.

- [ ] **Step 1: Write the failing tests** in `test_pro_cable.c`: the `xTaskCreate` stub (`:195`) keeps the task function
  it is given; `vTaskDelay` (`:198`), only while a hello run is active, asserts 250, advances `now_us` by 250 ms, applies
  a script of `host_present` and frames by time, calls `pro_cable_tick(NULL)` and `longjmp`s out at the script's end; a
  hello is recorded by time when `cable_link_send` carries `"t":"hello"` (beside `sent[]`, which holds 16).
  - `hello_greets_on_arrival`: no session, host absent 2.5 s: hellos 2 s apart; host appears: a hello at the next wake
    and at every wake for 3 s (13), then the next one 2 s after the last.
  - `a_welcome_ends_the_burst`: the script feeds `welcome()` after the arrival's 3rd hello: the next hello comes 15 s
    after that 3rd one, none before.
  - `hello_burst_never_confirms`: no welcome ever; three arrivals 4 s apart with pings: `confirms` unchanged and
    `confirm_downs` unchanged.
- [ ] **Step 2: Run** `bash P/test/run.sh`. Expected: FAIL at `hello_greets_on_arrival` (today's task waits 2 s).
- [ ] **Step 3: Commit the red tests.**
- [ ] **Step 4: Implement** the wiring and the removals.
- [ ] **Step 5: Run** `bash P/test/run.sh`, then `python3 P/test/test_tree_isolation.py`. Expected: exit 0 for both.
- [ ] **Step 6: Commit** `pro_cable.c`.

---

## Verification

**1. Host suites, by a tester, locally on the Mac at the final head** (ask the PM for the Mac slot first: no big suite
during a dial eval). No ESP-IDF build; `IDF_PATH` only points the tests at the cJSON source.
- `IDF_PATH=$HOME/esp/esp-idf-5.5.4 bash devices/harness-device/firmware/test/run.sh` → exit 0, including
  `hello pace: PASS` and `USB session: … PASS`.
- `bash devices/harness-pro/firmware/test/run.sh` → exit 0, including `test_hello_pace` and `test_pro_cable`;
  then `python3 devices/harness-pro/firmware/test/test_tree_isolation.py` → exit 0.
- `python3 scripts/local-checks.py --run` from a clean tree → paste its output in the PR body.
- On GitHub the PR's own CI runs `firmware-checks` (round `test_*.py` and the Pro `run.sh`), `pro-firmware-build` and
  `pro-golden`: no workflow to start by hand.

**2. Firmware builds — the PM's.** The PM builds both images from the final head (ESP-IDF 5.5.4) and puts the sizes in
the PR body. OTA release is Diego's.

**3. Hardware, held for the PM or Diego** (needs their own Mac and daemon and the real units; no tester, no flash or
serial in this branch). After the PM flashes dev builds of both:
- Round dial on battery, in a session with agents showing and a Needs you row open: unplug, wait 5 s, plug back. The
  screen never leaves the row while unplugged; from the plug to current state on the dial (a new row, or a busy agent's
  mark) is under 1 s, timed with a 60 fps phone video. The daemon's dial log shows one `session up <N> ms after host`
  line for the replug, with N under 1000 and no identifier in it.
- Same, unplugged 20 s: at 15 s after the last frame the dial shows today's not-connected screen; the replug greets at
  once.
- Harness Pro: in a room opened from an app's ring, unplug 5 s and plug back: the room and the ring stay; live again in
  under 1 s, same timing, and the same `session up <N> ms after host` line with N under 1000.
- Either unit on a charge-only cable or a wall charger: no session, as today.
- Not on hardware: the Pro's fresh-image confirmation across an unplug and the burst's no-confirmation case. Host tests
  (Task 5, Task 6) cover them; forcing a rollback on a Pro risks the board.
