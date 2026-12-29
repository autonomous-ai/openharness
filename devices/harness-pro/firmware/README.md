# Harness Pro firmware

## Release runbook (OTA)

Maintainer only; needs ESP-IDF 5.5.4 at `~/esp/esp-idf-5.5.4` (`IDF_DIR`; a build refuses any other version, read
from its `tools/cmake/version.cmake`) and an authenticated `gcloud`.

1. Preview: `make upload-pro ARGS="--dry-run"`, from a clean tree. It reads the `harness-pro` key of the shared
   manifest (`harness/esp32/ota/metadata.json`), picks one patch above the higher of it and the highest image in
   `harness/esp32-pro/bin/` (0.1.0 if there is neither), builds
   into `build-release/` with a throwaway sdkconfig, checks the image, prints the gcloud commands, and, when the tree is
   still clean after the build, records the build (board, version, commit, sha256) in
   `~/.local/state/harness/firmware-dryrun/pro.json` (#5524).
2. Publish: `make upload-pro`, from a clean tree. It rebuilds (builds are reproducible, `CONFIG_APP_REPRODUCIBLE_BUILD`)
   and refuses unless the dry run's record is of this version and commit, made since HEAD last moved, with the same
   sha256: a build that changed says so, with both sha256s; dry-run again. No flag skips it.
   Uploads `harness/esp32-pro/bin/X.Y.Z.bin` (never overwriting a published .bin), then merges only
   `data["harness-pro"]` = `{version,url,sha256,size}` into the manifest (the round dial's key is untouched). It aborts if the manifest cannot be read, is not an object, or any other key would change, and uploads with a generation precondition (concurrent publish aborts).
   An existing .bin with the same size and sha256 is accepted; different bytes abort. After an abort that leaves the
   image uploaded, re-run with `make upload-pro ARGS=--no-build`: it publishes
   `build-release/`'s image as it is, once it is the next version. Build nothing in between: a plain `--dry-run`
   rebuilds `build-release/` as the version above the uploaded image, which then stays in `bin/` unpublished. Preview
   the re-run with `ARGS="--dry-run --no-build"`.
3. Vet any image by hand: `scripts/upload-firmware.sh --check-only BIN`.
4. A bad release, first of all (#5361): point the manifest's `harness-pro` entry back at the last good image this board
   published, `make upload-pro ARGS="--repoint 0.1.35"`, after a preview with `ARGS="--repoint 0.1.35 --dry-run"`.
   It refuses unless `harness/esp32-pro/bin/0.1.35.bin` exists, its size matches the bucket's, and its app says
   `harness_pro` 0.1.35. `--sha256 HEX` also pins the sha256 that release printed. It writes only that key, through the
   same generation-checked write, reads the manifest back, and prints the change: version, sha256 and size, old and
   new. A run that finds the entry already there changes nothing. Boards already on the bad version stay on it: it only
   stops more from taking it. The entry adds the bad version to its `withdrawn` list (the daemon reads only version,
   url, sha256 and size), which every release keeps: no run publishes it again (a `--no-build` run with the bad image
   still in `build-release/` stops at the version check), and no later repoint goes back to it. Then fix the code and release as usual. The next version is one above the highest
   image in `harness/esp32-pro/bin/`, so the bad version is never rebuilt (bad 0.1.36: the fix ships as 0.1.37).
   The helper, `devices/firmware-release/repoint.py`, is the dial's and the Max's too. Test: the dial's `firmware/test/test_repoint.py`, which runs both tools.

An image is refused unless it is chip esp32p4, minimum revision v3.0, project `harness_pro`, and a plain
`X.Y.Z` version (dev builds such as `0.0.99-pod` never publish). Test: `bash test/test_upload_checks.sh`.

## Log lines

```
pro: frames screen=<name> n=<n> s=<s.t> fps=<f.t> raster_avg_us=<us> raster_max_us=<us> frame_avg_us=<us> frame_max_us=<us> px_avg=<px> gap_max_ms=<ms> touch_n=<n> touch_avg_ms=<ms> touch_max_ms=<ms> touch_wait_avg_us=<us> touch_wait_max_us=<us> touch_lock_avg_us=<us> touch_lock_max_us=<us> touch_build_avg_us=<us> touch_build_max_us=<us>
```

- `frames` is one screen's window of painted frames (a scene that paints no pixel is no frame), kept by
  `main/app/frame_stats.h`. A window goes out when the screen changes (the line is the screen just left), at each `alive`
  heartbeat (every 60 s) and when the glass goes dark; a window with no frames prints nothing. Dark time is in no
  window.
- `screen` is a fixed name, never content (`pod_ui_screen_name`): `chief`, or `listen` with its microphone open, `off` with no
  Chief there, `decisions`, `live`, `agent` (a closer look), `waiting` (the computer is locked), `ota`.
- `s` is the window's length and `fps` is `n` over it, both to a tenth. `raster` is the scene's raster time and `frame`
  the whole present (raster and push); `px_avg` is the pixels pushed per frame. Averages round down.
- `gap_max_ms` is the longest time between two frames of the window: the jank on an animated screen, idle time on a still
  one.
- `touch_*`: touch to glass, from a touch that changed the scene to the end of the first frame drawn after it. Its
  split before the paint (#5491): `touch_wait` from the touch to the render task asking for the scene (the touch
  task's own work after the touch, and the tick), `touch_lock` the wait for the app's lock, `touch_build` the scene's
  build. The rest is the frame itself.
- `touch: i2c stuck, <error>, 8 failed reads`: eight touch reads in a row failed, each bounded at 5 ms; logged once.
  The controller is closed and reopened after 100 ms, then every 5 s until a read works, each time after a bus clear and
  the INT strap; `touch: i2c back, <n> failed reads over <ms> ms` when a read works again
  (`main/display/touch_health.c`).
- `touch: task silent, <ms> ms`: the touch task has not turned for over 2 s; logged once, and `touch: task back,
  silent <ms> ms` when it turns again.
- `reads touch_reads=<n> touch_read_timeouts=<n> touch_read_max_ms=<ms> touch_press_n=<n> touch_press_avg_us=<us>
  touch_press_max_us=<us> touch_held_reads_per_s=<n>`, beside the `alive` and `sends` lines: touch reads since boot, the
  failed ones, and the longest. `touch_press_*` (#5491): press to read, from the GT911's INT edge for a finger's first
  report to the read that saw it, since boot. `touch_held_reads_per_s`: how often the controller is read while a
  finger is down, since boot.
- `a frame lost some of it: type=<n> has=<B> of=<B>`: the computer's frame stopped short for 300 ms and was given up; short by 64 B,
  one packet of the USB wire is missing.
- `chief plays volume=<n> peak=<n> rms=<n> ms=<ms>` as a clip begins, and `chief played=<n> total=<n> ok=<0|1> ... dry_ms=<ms>
  vbus_mv=<mV> vbus_min_mv=<mV> ... mic_before=<n> mic=<n>` as it ends: samples played of those that came, how long it waited for
  more, the supply at its start and at its lowest, and the mean amplitude at the microphone just before it and during it: a clip
  that sounded is several times the room. `chief supply ...` and `chief turned down to 45` when the supply fell under it.
- `voice_ms=<ms> ... heard=<0|1> loud=<0|1> hum_ms=<ms> room=<n> bang_ms=<ms>-<ms> forgot_ms=<ms> clipped=<n> ...` after each
  recording (`main/audio/voice_buffer.c`). `heard`: a voice was in it, by its hum, of which `hum_ms` is the longest. `loud`: it
  was loud for 320 ms, as an office is too. `room` is how loud it is with nobody speaking, in units of mean amplitude, as the
  threshold for a voice follows it. `bang_ms` is when the codec's own start was at full scale, `forgot_ms` what of the
  recording went with it, and `clipped` how many samples were at full scale after that.
