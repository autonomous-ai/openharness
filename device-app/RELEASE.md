# Releasing Harness Device

One release carries, under one version:

| Platform | Files | Signed |
|---|---|---|
| macOS 13 or later, universal | `Harness-Device.dmg`, the update `Harness-Device.app.tar.gz` and its `.sig` | Developer ID, notarized |
| Windows 10 or 11, x64 and arm64 | `Harness-Device-windows-<arch>-setup.exe` (NSIS, per user) and its `.sig` | Authenticode, the app's exe, the installer, its uninstaller and NSIS's plugin DLLs |
| Linux, x64 and arm64 | `Harness-Device-linux-<arch>.AppImage` and its `.sig` | the update signature only |

Each `.sig` is the updater's signature. The page is `https://harness.autonomous.ai/device`, which lists every
installer the manifest names and offers the one for the visitor's computer. The links `/device/download-macos`,
`/device/download-windows` and `/device/download-linux` follow the manifest too. The last two pick x64 or arm64 from
the browser's Client Hints (Linux also from its user agent), x64 when it cannot tell, and answer 503 until a release
carries their keys. An installed app finds a newer release and installs it on its own.

Windows and Linux ship only when a release asks for them: `platforms` is `macos` by default, and `all` builds and
publishes the three. Once Windows and Linux are live, `publish` refuses a macOS-only release: the manifest has one
version, so their apps would take the new one with the last release's files, signed for another version, and fail
every update. The input is temporary: the first Windows and Linux release makes `all` the only behavior and removes
it.

## Cutting a release

From the repository root, on a clean checkout of `origin/main`:

1. `make release-device ARGS="--dry-run"`: lists the commits since the last tag that touch `device-app/`, at most 100
   (20 when there is no tag). They are what to write the notes from, not the notes.
2. Write the notes in a file outside the repository, so the tree stays clean. Good notes say what a person gets, one
   line each, with no issue numbers, tests or internal work. The `/device` page shows the first 6 lines that start with
   `- `, so the most useful come first.
3. `make release-device ARGS="--notes-file f.md --dry-run"`: checks the notes and prints them, the version and what it
   would run.
4. `make release-device ARGS="--notes-file f.md"`: bump the patch, tag this commit `vX.Y.Z_device` with the notes as
   its message, push the tag and start `release-device.yml` on it with `publish=true`.

The flags:

- `--notes-file f.md`: the notes. A release without it stops; `--dry-run` and `--prepare` need none.
- `--dry-run`: tag, push and start nothing.
- `--prepare`: build, sign and check `origin/main`'s tip with `publish=false`; tag and publish nothing.
- `--minor`: `X.(Y+1).1` instead of the patch bump.
- `X.Y.Z`: an explicit version.
- `--wait`: follow the run it started to its end (`gh run watch`).
- `--allow-older`: a rollback, older code under a higher version.
- `--allow-no-manifest`: the first release only, while the bucket holds no manifest; refused once any
  `v*_device` tag exists.
- `--platforms all`: Windows and Linux too (the workflow's `platforms` input); `macos` by default. Temporary,
  as above.

The next version is the patch bump of max(highest `v*_device` tag, the live manifest's `version`); `.99` rolls to the
next minor at `.1`. The tag is the version; `_device` only keeps it apart from the other products' tags. The script
refuses a dirty tree, a commit not on `origin/main`, a tag that exists, a version not above the live one, and a commit
that does not contain the last release's tag (unless `--allow-older`). It also refuses notes with a line that has an
issue or pull request number or link, has a commit title's form (`fix: …`, `Revert "…`, `Merge branch …`), starts with
the app's own name as its area (`Device app: …`, `Harness Device on Windows: …`) or is the title of a commit in the
release, and names every such line at once. The rules live in `scripts/device-manifest.py`;
`python3 -m unittest discover -s scripts -p 'test_*.py'` tests them.

The first release, with Diego's go. The bucket holds no manifest yet, so both name the version and pass the flag:

1. `make release-device ARGS="--prepare 0.1.0 --allow-no-manifest"`: proves the signing and both notarizations,
   publishes nothing.
2. `make release-device ARGS="0.1.0 --allow-no-manifest --notes-file f.md"`: the release.

The first Windows and Linux release:

1. `make release-device ARGS="--prepare --platforms all"`: the first run of `sign-windows`, whose bundle takes the exe
   and the Tauri CLI from other jobs, and of Azure's signing in this workflow; no test runs either. Then the real-PC
   checks of [Windows code signing](../docs/windows-code-signing.md#first-run-and-rollout) on its installers.
2. `make release-device ARGS="--platforms all --notes-file f.md"`: the release. From then on `publish` refuses a
   macOS-only one.

## What CI does

`.github/workflows/release-device.yml` runs only when started (`workflow_dispatch`), with the inputs `version`,
`publish` and `platforms`. Its jobs:

| Job | Runs on | Does |
|---|---|---|
| `version` | ubuntu | Checks the version, the run's ref, and that the run's commit is on `main`; with `publish=true`, that the tag is annotated and its message (the notes) is not empty. |
| `tauri-cli-macos` | macos-15 | Installs the Tauri CLI `sign-macos` runs, with no app code checked out; no secret, no identity. |
| `build-macos` | macos-15 | Compiles the universal `harness-device`; no secret, no identity. |
| `sign-macos` | macos-15 | Bundles that program with that Tauri CLI, signs and notarizes the app and the dmg, writes the update signature and records the sums; keeps the three files for 7 days. Compiles and installs nothing. |
| `check-macos` | macos-15 | Checks the files `sign-macos` recorded; hands nothing on. What it refuses is never published. |
| `tauri-cli-windows` | windows, with `all` | Installs the Tauri CLI `sign-windows` runs, with no app code checked out; no secret, no identity. |
| `build-windows` | windows, x64 and arm64, with `all` | Compiles `harness-device.exe` for its arch; no secret, no identity. |
| `sign-windows` | windows, with `all` | Signs both exes, then bundles each installer with that Tauri CLI, whose sign command (`scripts/windows-sign.ps1`) signs the plugin DLLs, the uninstaller and the installer; then writes their update signatures and records their sums; keeps them for 7 days. Compiles and installs nothing. |
| `check-windows` | windows, with `all` | Checks the installers `sign-windows` recorded; hands nothing on. What it refuses is never published. |
| `build-linux` | ubuntu-22.04 x64 and ubuntu-22.04-arm, with `all` | Compiles and bundles its arch's AppImage; no secret, no identity. |
| `sign-linux` | ubuntu, with `all` | Writes the update signature of both AppImages with the pinned minisign, checks them and records their sums; keeps them for 7 days. |
| `publish` | ubuntu, only with `publish=true` | Checks that each artifact brings only its own files, with the sums its signing job recorded, uploads to GCS, writes the manifest, verifies the public downloads. With `all` it waits for every platform, and uploads the one-line Linux installer after the version checks, before the manifest. |

- **Every run's commit is on `main`.** With `publish=true` the run's ref must be `refs/tags/v<version>_device`; without
  it, `refs/heads/main`. Only `main` may be prepared: the repository is public, so anyone can download a run's
  artifact, and a signed, notarized build of unreviewed branch code must not exist.
- **Each platform is compiled in one job and signed in another.** `build-macos`, `build-windows` and `build-linux` run
  the crates' build scripts, the UI's npm packages and, on Linux, the tools Tauri's AppImage bundler downloads; they hold
  no secret, and `Compile` refuses a signing secret in its environment. `sign-macos` and `sign-windows` run only the
  Tauri CLI, from `tauri-cli-macos` and `tauri-cli-windows`, which check out no app code; `sign-linux` runs only the
  minisign `release-setup.sh` pins.
- **Windows signs in order** (`sign-windows`): the app's exe with Authenticode through Azure Artifact Signing
  ([Windows code signing](../docs/windows-code-signing.md)), always, since Smart App Control blocks an unsigned
  program; then NSIS packs it, with `--no-binary-patching`, so Tauri writes nothing into the signed exe and it keeps
  its signature. Inside the bundle Tauri's sign command (`scripts/windows-sign.ps1`) signs NSIS's five plugin DLLs,
  and beside them `LangDLL.dll`, which only the uninstaller carries and Tauri does not sign; then the uninstaller
  makensis writes and the installer, and the script refuses any other file. Then the update
  signature, last, over the bytes that ship. The sums `publish` checks are recorded here too, as the files are made.
- **Each job takes only the files the job before it recorded.** The sha256 of each Tauri CLI, of each unsigned program
  and AppImage and of each part's sums (macOS, Windows, each Linux) travel as job outputs, which only the job that made
  them can set: a signing job runs the CLI and signs a file, a check job checks a part, and `publish` takes it, only when
  they match. When one is missing or differs, the job says which job owed it; `Re-run all jobs` makes them again.
- **Each AppImage builds on its own arch**, on the oldest Ubuntu the desktop app supports: an AppImage carries the
  libraries of the machine that bundled it.
- **Two notarizations.** Tauri notarizes and staples the app; it signs the dmg but does not notarize it, so the
  workflow submits the dmg itself (`notarytool submit --wait`) and staples it.
- **Checks before anything is published** (`scripts/release-check.sh`). On macOS (`--notarized`): the three files; the
  app is universal (`lipo`) and at the release version; `codesign --verify --deep --strict`; the update archive's signature
  against the public key (`minisign`), and its trusted comment's `version:X.Y.Z`, which the app requires
  (`requireSignedVersion`); the dmg holds the app and an `Applications` link; `spctl` and `stapler validate` accept
  the app and the dmg. On Windows (`--signed`): each installer's update signature and its version, its Authenticode
  signature, and the `harness-device.exe` it packs (read out with 7-Zip): its Authenticode signature, kept through
  NSIS, and its version; then the `uninstall.exe` it packs and every DLL in the installer and in that uninstaller,
  each Valid, with at least one DLL in each. This is the uninstaller's gate, since makensis ignores a failed
  signature there. On Linux, for each AppImage: its arch, its static runtime, and its update signature and version.
  Each prints `ok: <check>`, or `FAILED: <check>` and stops.
- **Nothing reaches GCS without `publish`.** Only it and `sign-windows` hold `id-token: write`, and only `publish`
  authenticates to GCP; that `sign-windows`'s token (subject `…:environment:release`) gets no GCS credential is GCP's
  workload identity provider's condition to hold.
  `publish` uploads the files to `gs://s3-autonomous-upgrade-3/harness/device/<version>/` with no-clobber and a
  year-long cache, writes `metadata.json` only over the generation it read (`no-cache`), then reads the manifest back
  and downloads each file it names from the CDN, comparing it with the build's.

The scripts the jobs run: `scripts/release-setup.sh` (the runner's tools), `scripts/release-build.sh` (`compile`, then
`bundle` under the fixed names above; on Windows, after Authenticode, and on Linux `sign-update`),
`scripts/check-recorded.sh` at the repository's root (`sign-linux`'s AppImages are the recorded ones),
`scripts/windows-sign.ps1` (Tauri's sign command in `sign-windows`), `scripts/release-check.sh` and
`scripts/device-manifest.py`.

## The manifest

`https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/device/metadata.json`, read from the bucket, never
through the CDN. Tauri's static update format, plus entries for the archive and the dmg in the shape of Desktop's
manifest:

```json
{
  "version": "0.1.0",
  "notes": "<the tag message>",
  "pub_date": "2026-11-20T10:00:00Z",
  "platforms": {
    "darwin-aarch64": { "url": "https://cdn.autonomous.ai/harness/device/0.1.0/Harness-Device.app.tar.gz", "signature": "<.sig contents>" },
    "darwin-x86_64": { "url": "https://cdn.autonomous.ai/harness/device/0.1.0/Harness-Device.app.tar.gz", "signature": "<.sig contents>" }
  },
  "device-macos": { "version": "0.1.0", "url": "https://cdn.autonomous.ai/harness/device/0.1.0/Harness-Device.app.tar.gz", "sha256": "<64 hex>", "size": 12000000 },
  "device-macos-dmg": { "version": "0.1.0", "url": "https://cdn.autonomous.ai/harness/device/0.1.0/Harness-Device.dmg", "sha256": "<64 hex>", "size": 12345678 },
  "device-macos-arm64": { "version": "0.1.0", "url": "https://cdn.autonomous.ai/harness/device/0.1.0/Harness-Device.app.tar.gz", "sha256": "<64 hex>", "size": 12000000 },
  "device-macos-arm64-dmg": { "version": "0.1.0", "url": "https://cdn.autonomous.ai/harness/device/0.1.0/Harness-Device.dmg", "sha256": "<64 hex>", "size": 12345678 }
}
```

The app is universal, so the arm64 pair names the same files as the other pair. A release with `all` adds, each with
its own file:

| Updater key (`platforms`) | Installer key | File |
|---|---|---|
| `windows-x86_64` | `device-windows-x64-exe` | `Harness-Device-windows-x64-setup.exe` |
| `windows-aarch64` | `device-windows-arm64-exe` | `Harness-Device-windows-arm64-setup.exe` |
| `linux-x86_64` | `device-linux-x64-appimage` | `Harness-Device-linux-x64.AppImage` |
| `linux-aarch64` | `device-linux-arm64-appimage` | `Harness-Device-linux-arm64.AppImage` |

The app reads `platforms` (its updater ignores the rest). The website reads only installer keys,
`device-<os>[-<arch>]-<package>`: `device-macos-dmg`, `device-macos-arm64-dmg` and the installer keys above. Desktop
reads `device-macos-arm64`/`device-macos` and the installer keys above; on Windows it runs the installer with `/S`, and
on Linux it puts the AppImage at `~/.local/opt/Harness-Device.AppImage` and lists it in the app list as
`harness-device.desktop`, removed at Desktop's next launch once the AppImage is gone. A Linux Desktop also reads
`platforms.linux-<x86_64|aarch64>`'s `signature`, but only when its `url` equals the `device-linux-<arch>-appimage`
entry's `url` exactly and that entry's `version` is X.Y.Z, and checks it names
`file:Harness-Device-linux-<arch>.AppImage` and `version:<that version>`: keep the two urls equal and the `version`,
or Desktop refuses the install.

## Linux

**No `libfuse2`.** The AppImage starts on the static type2 runtime Tauri's bundler puts in front of it: `file -L`
reads `static-pie linked`. The bundler takes that runtime from upstream unpinned, so `release-check.sh` refuses one that
names a program interpreter, as a runtime linked to `libfuse2` does. Desktop's AppImage, from `appimagetool`, is the
same. `scripts/e2e/appimage-starts.sh` proves an AppImage starts from its FUSE mount on a computer without `libfuse2`.

**The one line:** `curl -fsSL https://harness.autonomous.ai/device/install.sh | bash`. Its source is
`website/scripts/device-install.sh`; `/device/install.sh` redirects for good to
`https://cdn.autonomous.ai/harness/device/install.sh`. `device-manifest.py publish` uploads it with every release
that carries Linux, after its version checks, so a rerun of an older release never rolls it back, and before the
manifest, so the line never names a missing script; nobody uploads it by hand. `/device` shows the line to
Linux visitors only when the manifest has a Linux AppImage. It puts the AppImage of the computer's arch at
`~/.local/opt/Harness-Device.AppImage` after checking its size and sha256, lists it in the app list when no entry is
there, and starts it.

**The app-list entry**, `harness-device.desktop` and its icon, has three writers: Desktop, the one line and the app
itself, which checks it at every launch from an AppImage. One rule for all three:
`tests/fixtures/app-list-entry-vectors.json`, which each writer's tests read. The app logs `app list: entry written`,
`app list: entry kept` or `app list: entry not written (<why>)`.

## Keys

Repository secrets, by name:

- Apple signing and notarization: `APPLE_CERTIFICATE_BASE64`, `APPLE_CERTIFICATE_PASSWORD`, `KEYCHAIN_PASSWORD`,
  `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_PASSWORD`, `APPLE_SIGNING_IDENTITY`.
- Windows signing, in `sign-windows` only, by its OIDC token in the `release` environment: the variables
  `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `SIGNING_ENDPOINT`, `SIGNING_ACCOUNT`,
  `SIGNING_PROFILE`; no secret.
- GCS, in `publish` only, by Workload Identity Federation: `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_SERVICE_ACCOUNT`.
- The updater key: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

The updater key pair is made with `cargo tauri signer generate -w ~/.tauri/harness-device.key`. Its public half is
`plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. Keep the private key safe beyond the secret too: losing it
means installed apps can never update again. The same key signs Desktop's Linux AppImages (`release-desktop.yml`'s
`sign-linux`), and Desktop pins its public half too (`desktop/lib/update/tauri_signature.dart`, held equal to
`tauri.conf.json` by its test), so a new key is a release of both apps. Each app's release that pins the new key must
itself be signed with the old one, or installed apps (Linux Desktop and Harness Device) refuse it.

## When it fails

A red run names its step.

- **Before `Publish`, nothing changes**, and `Publish` uploads the release's files (three for `macos`, eleven for `all`)
  to the version's own folder before it writes the manifest. A transient failure (Apple's notary service or stapler, the
  network, the runner) gets **Re-run failed jobs** on the same run: the same commit, and `publish` takes the same
  artifact. The dmg's staple already tries six times over about 8 minutes first.
- **A fix that needs a new commit:** cut a higher version; the bump passes the failed tag. A pushed tag is never moved
  or deleted.
- **A failed `Verify`** comes after `Publish` wrote the manifest: it already names the new release. **Re-run failed
  jobs**: `publish` finds this build live under its version, writes nothing and goes on to `Verify` again (other files
  under that version are refused). Still failing: download the dmg it names from the CDN and compare its sha256 with
  the manifest's; a wrong one is fixed forward with a higher version.
- A second run for the same version finishes only if the files already in the bucket equal its own; otherwise it
  stops before the manifest.
- If the dispatch fails after the tag was pushed, the script prints the `gh workflow run` line: start the run by hand
  with it.
- A bad release is fixed by a higher version; the updater never moves back. For older code, pass `--allow-older`.

## How an installed app updates

A build the release stamped with its version checks the manifest on its first tick after launch, then every minute,
as the CLI does, but never while the CLI installs or a sign-in runs: on macOS, on Windows, and on Linux when it runs
as an AppImage, the one Linux form the updater replaces. A local `cargo tauri build` is version 0.0.0 and never
checks. A newer version is downloaded, its signature checked against the public key and the version signed into it
against the manifest's, installed over the running bundle or AppImage, and the app relaunches. The relaunch waits
while `harness start` runs, or the CLI installs or a sign-in runs, each within its deadline; never for the window, as
the relaunched app shows its Sign in screen again. While it updates, the menu's row reads
`Updating Harness Device…`. Timeouts: check 30 s, download 5 min. A failure changes nothing on disk; the next
check tries again, but a version whose download, signature or install failed waits 2 minutes, then 4, 8, up to an hour,
and a newer version is tried at once.

On Windows the installer ends the app the moment it starts, so the app downloads and checks the update at once, then
holds the install until nothing a relaunch waits for runs. The installer (NSIS, quiet: `/S`, no window) replaces the app
in its folder and starts it again; the login item's Run value stays, since the installer in update mode (`/UPDATE`) does
not run the old uninstaller, so nothing deletes it. The app also sets it again at every launch when it is missing, after
an uninstall and a reinstall or a hand deletion; one turned off, in Startup Apps or the menu, stays off. On macOS and
Linux an update leaves the login item as it is.

Its log has one line per step, never a URL. The folder: `~/Library/Logs/ai.autonomous.harness.device/` on macOS,
`%LOCALAPPDATA%\ai.autonomous.harness.device\logs\` on Windows, `~/.local/share/ai.autonomous.harness.device/logs/`
on Linux.

- `update: found 0.1.3`, once per version
- `update: installing 0.1.3`, on Windows, as the installer starts
- `update: installed 0.1.3`, elsewhere
- `update: failed check|download|signature|install`
- `update: skipped not-writable`

Before it downloads, the app checks it can replace its own bundle, install folder or AppImage. If it cannot (a
standard user's `/Applications`, the app run from the mounted dmg, a Windows copy an administrator installed, an
AppImage in a folder the person cannot write), it installs nothing and never asks for a password: it logs
`update: skipped not-writable` once per version, and the menu shows `Update 0.1.3…`, which opens
`https://harness.autonomous.ai/device`.
