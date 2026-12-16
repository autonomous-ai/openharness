# The update pair: Harness becomes Tim in place

An install from before Tim reads only the old `desktop-*` keys and installs only Harness's shape; the bridge release
moves it to Tim from inside (`../../RELEASE.md`, "Tim: the bridge release"). This check proves that on macOS, Windows
and Linux, with the real old updater: N-1 is a released Harness, N is the bridge built from this branch.

Run it by hand: Actions ▸ **Desktop update pair** ▸ Run workflow (`.github/workflows/desktop-update-pair.yml`). It
holds no secret and changes nothing but its runners. `old_tag` picks N-1 (default: the newest `v*_desktop` tag the
branch contains); N is the next patch. Each job uploads `update-pair-<os>`: its lines, the build and test logs and the
apps' own logs.

## What each job does

| | N-1 | N (the bridge, Harness-shaped) | Installed as |
|---|---|---|---|
| macOS | the tag's `Harness.app` | this branch's `Harness.app`, zipped with `Harness.app` at the top | `/Applications/Harness.app`, added to the Dock |
| Windows | the tag's launcher, app and `package-windows.ps1` zip | this branch's, with `Tim.exe`/`Tim.ico` renamed `Harness.exe`/`Harness.ico` as `upload-desktop-windows.sh --bridge` does | the zip's `Harness.exe --install` into `Programs\Harness`, a Desktop and a pinned taskbar `Harness.lnk`, and `Notepad.lnk` |
| Linux | the tag's `package-desktop-linux.sh` | this branch's `--bridge` AppImage, signed by `sign-desktop-linux.sh --bridge` with a key made for the run | `~/.local/opt/Harness.AppImage` and the `harness.desktop` the website wrote before Tim |

Both are release builds, unsigned (macOS ad hoc), as a release version (`--build-name`). `pair.py manifest` serves N on
the old keys from `http://127.0.0.1:8899`. The run then:

1. puts a marker among the app's settings (`desktop-app-v2/state.json` in Harness's data folder) and opens N-1;
2. runs N-1's own `DesktopUpdater`, from N-1's checkout (`drive_old_updater.dart`, as a `flutter test` there): check,
   download, verify, stage, and hand over to its swap with the running app's pid; then ends N-1 as its `exit(0)` would;
3. waits (each wait polls its condition, with a deadline) for Tim to run from its new place, then checks.

What it checks:

- **macOS**: Tim runs from `/Applications/Tim.app`, which is N; no `Harness.app` or `Harness.app.prev` is left; N logged
  `install move: moving Harness.app to Tim.app`; with Tim quit and the Dock restarted, the Dock's one item for the app
  leads to `Tim.app` (the running Dock's item where the runner lets the check read the Dock, else the bookmark the Dock
  follows); the settings kept the marker and every setting N-1 had.
- **Windows**: Tim N runs from `Programs\Tim\app\<N>`; `Programs\Tim` has `Tim.exe`, `Tim.ico` and `current`;
  `Programs\Harness` and the Start Menu's `Harness.lnk` are gone and `Tim.lnk` starts `Tim.exe`; the Desktop and pinned
  `Harness.lnk` now start `Programs\Tim\Tim.exe` (icon and folder too); `Notepad.lnk` is byte for byte as it was; the
  uninstall entry is Tim's (name, version, folder, icon, uninstall command) and no other names `Programs\Harness`;
  `harness://` opens `Tim.exe`; N logged the hand-over and the launcher `moved from`; the settings carried over.
- **Linux**: Tim runs from `~/.local/opt/Tim.AppImage`, byte for byte N; no `Harness.AppImage` or `.prev` is left; N
  logged `install move: moving Harness.AppImage to Tim.AppImage`; `harness.desktop` starts `Tim.AppImage` and is
  named Tim; the settings carried over.

## What it does not prove, and why

- **The Update press.** A fresh runner never shows N-1's Update band: its first start installs the CLI, shows the tour
  and asks to sign in. The driver calls what the band's Update calls, in N-1's own code; only the press is not N-1's.
  The swap's helper (macOS, Linux) or launcher (Windows) starts as N-1 starts it, with the environment N-1 was opened
  with rather than `flutter test`'s, whose `FLUTTER_TEST` would tell the relaunched app it is a test.
- **Signatures.** An unsigned running app checks the sha256 alone, so the Developer ID and Authenticode checks of the
  update do not run here. Linux checks the Tauri signature with N-1's own code, but against the run's key, passed to
  N-1's updater in place of the one it pins. The signed path is the release candidate's, by hand (below).
- **Gatekeeper and notarization.** Nothing here is downloaded with a quarantine mark.
- **Linux N asks the public manifest.** `package-desktop-linux.sh` takes no `--dart-define`; N finds nothing there
  that is pressed. The macOS and Windows builds ask only 127.0.0.1.

## By hand on the signed release candidate

On a Mac with the last released Harness, signed in, from `/Applications` and kept in the Dock:

1. In Harness, before the update, grant what it asks for and note each:
   - **Notifications**: send yourself one (a finished agent); System Settings ▸ Notifications ▸ Harness: Allow on.
   - **Local Network**: open Devices so it looks for robots; System Settings ▸ Privacy & Security ▸ Local Network:
     Harness on.
   - **Files and Folders**: start an agent in a project under Documents or Desktop and allow the folder;
     Privacy & Security ▸ Files and Folders: Harness and the folder on.
   - Any other Privacy & Security entry Harness has on this Mac (Full Disk Access, Accessibility, Automation): note it.
2. Quit Harness and put the candidate's Harness-shaped bundle in its place, as its updater would: unzip the candidate's
   `Harness-macos.zip` (the old keys' file) and replace `/Applications/Harness.app` with its `Harness.app`, keeping the
   Dock item. Then open it from the Dock. (A signed release reads only the live manifest, so it can't be pointed at a
   candidate: the updater's own path is what this workflow's run proves, unsigned; this step proves the signed move.)
3. After it restarts, check:
   - `/Applications` has `Tim.app` and no `Harness.app` (Trash: at most the old copy); Tim's About shows the RC version.
   - The Dock item is Tim, in the same place, and opens Tim; a login item, if one was set, opens Tim.
   - Each grant from step 1 is still on, now under Tim, and nothing asks again: send a notification, open Devices,
     open a file in the same folder from an agent.
   - Still signed in as the same account, with no sign-in screen and no Keychain password prompt; the agents and tabs
     are as they were.
   - Gatekeeper: quit Tim and open it from the Dock and from Finder: no "downloaded from the internet" prompt.
