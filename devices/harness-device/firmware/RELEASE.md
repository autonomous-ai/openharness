# Firmware release runbook

How a new device firmware reaches devices already in the field. Read this before cutting a release.

> TL;DR — you never touch the devices. You publish one build to a **public GCS bucket**; every device
> pulls it itself, straight from GCS, on its next boot or within ~6 h. The backend is not involved.

## 1. How updates reach devices (the pull model)

Nothing is pushed. Each device polls a **public GCS manifest** and self-updates:

```
device boot ─┐                         (also every ~6 h while running)
             ▼
   GET  https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/esp32/ota/metadata.json
             │      → { "commander": { version, url, sha256, size } }
             │
             ├─ metadata.commander.version == running esp_app_desc version ? ──► yes: do nothing (no-op)
             │
             ▼ no (newer version published)
   GET  <metadata.commander.url>   ──►  streamed straight into the INACTIVE OTA slot (ota_0 ⇄ ota_1)
             ▼
   SHA-256(written image) == metadata.commander.sha256 ?  ──►  no: abort, keep running old firmware
             ▼ yes
   set boot slot → reboot → run new firmware
             ▼
   on next healthy commander connect → mark image valid (cancel rollback)
```

The manifest URL + entry key are baked into the firmware: `DEVICE_OTA_METADATA_URL` and
`DEVICE_OTA_KEY` (`"commander"`) in `main/config_store.h`. TLS to `storage.googleapis.com` is verified
against the bundled CA roots (`esp_crt_bundle_attach`), so the download is authenticated end-to-end.

Relevant code: the boot + periodic check is `app_main.c` (`ota_check_and_apply()`, called at boot in
`refresh_task` and every ~6 h); fetch/parse of the manifest is `api_ota_metadata` in `main/http_api.c`;
the download / SHA-256 verify / commit logic is in `main/ota.c`; the "image is healthy, keep it"
confirmation fires on the commander `connected` frame (`commander_client.c`, `ota_mark_valid`). A build
that reboots but can **not** confirm within the boot is automatically rolled back by the bootloader
(`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`), so a broken update cannot brick a device.

Result: **no recall, no per-device action.** Publish once, the harness converges within one boot or ≤6 h.

## 2. Cutting a release

After editing the device code, one command does the rest (bump version → build → upload to GCS). From
the **repo root**:

```bash
make upload-circle ARGS="--dry-run"   # first: build into a fresh build-dryrun/, print the version and sha256, record them
make upload-circle                    # auto-bump the patch (0.1.2 -> 0.1.3), build, upload
make upload-circle ARGS="0.2.0"       # release an explicit version; stops unless it is higher than the published one
make upload-circle ARGS="--no-build"  # upload the existing build-prod/ image; stops unless its app version is the one being published
make upload-circle ARGS="--no-commit" # deprecated no-op: a release never commits version.txt
```

`make upload-circle` just runs `devices/harness-device/firmware/scripts/upload-firmware.sh` (a full pipeline: write the
next version to `version.txt` → `idf.py -C devices/harness-device/firmware build` → upload `.bin` + merge
`metadata.json` to GCS). The upload sends only what its build dry run built (#5524): builds are reproducible
(`CONFIG_APP_REPRODUCIBLE_BUILD`), the dry run, from a tree clean before and after its build (`version.txt` aside),
records the version, sha256 and the commit from before its build in `~/.local/state/harness/firmware-dryrun/circle.json`, and the upload, from a clean tree, rebuilds
and refuses unless that record is of the same version and commit, made since HEAD last moved, with the same sha256 (a
build that changed names both sha256s: dry-run again). No flag skips it; `--dry-run --no-build` records nothing. The published version
lives in `metadata.json`; the script never commits or pushes `version.txt`, and puts it back after every run. When
`metadata.json` cannot be read (a network or HTTP error, invalid
JSON, JSON that is not an object, or a `commander` version that is not X.Y.Z), the upload stops before the build,
whatever the arguments: a stale `version.txt` could otherwise publish below the version already out. Only a readable
`metadata.json` with no `commander` entry yet starts from `version.txt`. A version that is not higher than the
published one (compared as numbers: 1.2.10 is higher than 1.2.9) stops the upload before the build, and no flag
skips that check: to roll back, publish the older code under a higher version. You can call the script directly
too. It builds only with ESP-IDF 5.5.4 from `~/esp/esp-idf-5.5.4` (`IDF_DIR`), as the Pro's script does: with no
`export.sh` there, or another version in its `tools/cmake/version.cmake`, it refuses.

**Publish prerequisites:** `gcloud storage` must be installed and authenticated (`gcloud auth login` /
service account) with write access to the bucket, and the bucket/objects must be **public-read** so
devices can download without credentials.

Notes:

- The version baked **into the binary** (`esp_app_desc.version`) and the version in the **manifest**
  both come from the same `devices/harness-device/firmware/version.txt`, so the device's equality check is exact. Keep them
  in sync by only ever changing the version there. Every upload, built or `--no-build`, reads the image's app
  version and stops before touching the bucket unless it is the version being published.
- If a rebuild doesn't seem to pick up the new version, `touch devices/harness-device/firmware/version.txt` before step 3
  to force the app-descriptor to regenerate. If the upload stops because the built image has another version,
  the message names the cause. Usually a `PROJECT_VER` cached in `build-prod/`'s CMake cache wins over
  `version.txt` (how `0.0.94-habitat` shipped on 2026-09-29): run
  `idf.py -B devices/harness-device/firmware/build-prod fullclean` from the repo root (a bare `build-prod` names a
  folder there, and idf.py finds nothing to clean), or delete that folder, and upload again.
- GCS layout (all overridable via env in `scripts/upload-firmware.sh`): bucket
  `s3-autonomous-upgrade-3`, binary `harness/esp32/bin/<version>.bin`, manifest
  `harness/esp32/ota/metadata.json`, key `commander`.
- The manifest is uploaded with `Cache-Control: no-cache` so devices always see the newest version.
- Devices apply the update on their next boot or within ~6 h — there is no instant push.

## 3. Field-provisioning requirement (for devices "out there")

OTA now targets a **hardcoded public GCS URL**, independent of the backend the device was provisioned
with. So any device with a working internet connection (able to reach `storage.googleapis.com` over
HTTPS) can update — even if it was provisioned with a LAN-only backend URL.

The only requirements for a field device to update are:

- a working WiFi connection with general internet access, and
- the GCS objects staying **public-read** (see §5).

(The provisioned backend URL still matters for pairing / commander / voice — just not for OTA.)

## 4. Halting or rolling back a bad release

- **First: stop more dials from taking it (#5361).** Point the manifest's `commander` entry back at the last good
  image this dial published: `make upload-circle ARGS="--repoint 0.1.2"`, after a preview with
  `ARGS="--repoint 0.1.2 --dry-run"`. It refuses unless `harness/esp32/bin/0.1.2.bin` exists, its size matches the
  bucket's, and its app says `interns_commander` 0.1.2. `--sha256 HEX` also pins the sha256 that release printed. It
  writes only that key, through the same generation-checked write as a release, reads the manifest back, and prints the
  change: version, sha256 and size, old and new. A run that finds the entry already there changes nothing.
  Dials already on the bad version stay on it: the repoint only stops more from taking it. The entry adds the bad
  version to its `withdrawn` list (the daemon and the flashers read only version, url, sha256 and size), which every
  release keeps, so nothing takes it again: not a `--no-build` run with the bad image still in `build-prod/`, not an
  explicit version, not a later repoint. Then:
- **Automatic:** if a shipped build boots but can't confirm itself healthy, the bootloader rolls back
  to the previous slot on the next reboot (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`). No action needed
  for a build that fails to run.
- **Manual (a bad-but-runnable build):** publish the known-good code under a **higher** version — check
  out the good source and run `make upload-circle`, which bumps past the bad version (bad `0.1.3`: the
  good code goes out as `0.1.4`), even after a repoint: it bumps from the highest image in `harness/esp32/bin/`. Devices that took the bad build pick up the good code on their next
  check; devices that haven't updated yet take the same good code.
- Never publish the good code under its old version: the daemon offers a dial only a version strictly
  higher than the one it runs (`cli/src/cable/fwPush.ts`), and the upload stops on any version that is not
  higher than the published one.

## 5. Flashing a published build over USB (operations)

When a board must be brought to a known version by hand — OTA is broken on it, it is being prepared
for someone, or a field unit came back — use the flasher instead of building anything:

```bash
curl -fsSL https://harness.autonomous.ai/flash-circle.sh -o flash-circle.sh
bash flash-circle.sh                 # newest published build
bash flash-circle.sh --detect-only   # just say what board is plugged in
bash flash-circle.sh --version 0.0.21
```

Requires only `curl`, `tar` and `bash`. If esptool is missing it **installs it itself** — a
standalone binary, checked against a sha256 the script carries, from our mirror when reachable and
otherwise straight from the vendor's release. So an operations laptop needs **no Python, no pip, no
ESP-IDF and no repo**. Developers can run the same script from the repo:
`bash website/src/app/flash-circle.sh/flash-circle.sh`.

What it does, and why each step is there:

- **Verifies before writing.** The firmware is checked against the `sha256` published in
  `metadata.json`; a mismatch aborts before the board is touched. `--version X.Y.Z` bypasses the
  manifest and therefore cannot be authenticated — the tool says so out loud.
- **Finds the board and refuses the wrong one.** Every candidate serial port is probed with
  `chip_id`; only an **ESP32-S3** is accepted. That is what stops this image reaching the square board
  (ESP32-P4) or an unrelated USB device. Two boards plugged in ⇒ it asks for `--port` rather than guess.
- **Erases `otadata` first.** A board that has taken an OTA is running from `ota_1`; writing `ota_0`
  alone would change nothing it ever boots — the flash would "succeed" while the old firmware kept
  running. A blank `otadata` sends the bootloader back to `ota_0`, which is what was just written.
- **Keeps NVS.** The pairing token and saved WiFi live at `0x9000` and are never touched, so a flashed
  device does not have to be set up again. `--erase-nvs` opts into wiping them.
- **Confirms afterwards** by reading `App version:` from the boot log — what is *running*, not what we
  believe we sent.

**Scope:** this UPDATES a working board. The published artifact is the app image only (no bootloader,
no partition table), so a virgin board still needs one `idf.py flash` from the repo first.

### Shipping the flasher

The flasher is `website/src/app/flash-circle.sh/flash-circle.sh` in this repository, not under the
firmware: the website serves it at `/flash-circle.sh`, exactly like `/cli/install.sh`. It goes live
with a **website deploy**, with no separate publish step to forget, and `no-cache` so an operator can
never be handed a stale flasher. There is no `make flash-circle` target; run the script directly.

`scripts/upload-flasher.sh` (run from this directory, no make target) is optional: the flasher already installs a **pinned** esptool from the vendor
by itself. Mirroring only helps laptops on networks that block that download, and it prints the
sha256 block to paste back into `esptool_pinned_sha()` when `ESPTOOL_VERSION` is bumped. It does not
touch `metadata.json`.

**Windows.** `flash-circle.ps1` beside it (`website/src/app/flash-circle.ps1/`) is the same flasher for Windows
PowerShell 5.1: same steps, flags, numbers and output, so `harness flash` and the desktop app run it unchanged on
Windows. `flash-circle-ps1.spec.ts` fails if a number differs from the bash script's. Bumping `ESPTOOL_VERSION` means
both pins; `upload-flasher.sh` prints both blocks and mirrors the Windows zip with the rest.

## 6. Production hardening — TODO before public shipment

The OTA path is now HTTPS (CA-verified) + SHA-256 over a public bucket. Remaining items before
shipping to real users:

- **Keep the bucket public-read but write-locked.** Anyone can read the firmware (fine — it's not
  secret and the device verifies the cert + SHA-256), but only the release identity should have write
  access. Never expose write credentials in the firmware or client code.
- **Image signing (Secure Boot v2).** SHA-256 proves integrity, not authenticity: a party who can
  write to the bucket could publish their own valid-SHA image. Add app signing so only your-signed
  firmware boots. (TLS already prevents a network MITM from altering the download in flight.)
- **Staged rollout.** There is a single global "latest" per key — every device updates at once, so a
  bad release hits the whole harness. For large harnesses, add canary / percentage gating before making a
  new version the advertised latest.
