# The update pair: Tim updates itself in place

This check proves on macOS, Windows and Linux that an installed Tim updates to this branch's Tim with its own old
updater: N-1 is a released Tim, N is this branch.

Run it by hand: Actions ▸ **Desktop update pair** ▸ Run workflow (`.github/workflows/desktop-update-pair.yml`). It
holds no secret and changes nothing but its runners. `old_tag` picks N-1 (default: the newest `v*_desktop` tag the
branch contains), `v1.4.77_desktop` or newer: the bridge was the first Tim, and the plan job refuses an older tag. N is
the next patch. Each job uploads `update-pair-<os>`: its lines, the build and test logs and the
apps' own logs.

## What each job does

| | N-1 | N | Installed as |
|---|---|---|---|
| macOS | the tag's app, as `Tim.app` | this branch's, zipped with `Tim.app` at the top as `upload-desktop.sh` packages it | `/Applications/Tim.app`, added to the Dock |
| Windows | the tag's launcher, app and `package-windows.ps1` zip | this branch's, checked by `check-windows-zip.py` | the zip's `Tim.exe --install` into `Programs\Tim`, a Desktop and a pinned taskbar `Tim.lnk`, and `Notepad.lnk` |
| Linux | the tag's `package-desktop-linux.sh` | this branch's AppImage, signed by `sign-desktop-linux.sh` with a key made for the run | `~/.local/opt/Tim.AppImage` and the `harness.desktop` the website writes |

Both are release builds, unsigned (macOS ad hoc), as a release version (`--build-name`). `pair.py manifest` serves N on
Tim's `tim-*` keys from `http://127.0.0.1:8899`. The run then:

1. puts a marker among the app's settings (`desktop-app-v2/state.json` in Harness's data folder) and opens N-1;
2. runs N-1's own `DesktopUpdater`, from N-1's checkout (`drive_old_updater.dart`, as a `flutter test` there, as said
   below): check, download, verify, stage, and hand over to its swap with the running app's pid; then ends N-1 as its
   `exit(0)` would;
3. waits (each wait polls its condition, with a deadline) for N to run from the same place, then checks.

The driver runs from `desktop/update_pair/` in N-1's checkout, beside `test/`: it changes the installed app, which is in
the runner's real home on purpose, as a person's is, and the guard every test under `test/` gets rightly refuses that
(#6473). So no guard protects a home there. Instead the driver gets its own home, `driver-home` in the run's folder,
and refuses to start in any other. N-1's swap still starts Tim with the real one.

What it checks:

- **macOS**: Tim N runs from `/Applications/Tim.app`; no `Tim.app.prev` is left; with Tim quit and the Dock restarted,
  the Dock's one item for the app leads to `Tim.app` (the running Dock's item where the runner lets the check read the
  Dock, else the bookmark the Dock follows); the settings kept the marker and every setting N-1 had.
- **Windows**: Tim N runs from `Programs\Tim\app\<N>`; `Programs\Tim` has `Tim.exe`, `Tim.ico` and `current`, and
  `previous` names N-1; the Start Menu's, the Desktop's and the pinned `Tim.lnk` start `Programs\Tim\Tim.exe`;
  `Notepad.lnk` is byte for byte as it was; the uninstall entry is Tim's (name, version, folder, icon, uninstall
  command) and no other names `Programs\Tim`; `harness://` opens `Tim.exe`; the settings carried over.
- **Linux**: Tim runs from `~/.local/opt/Tim.AppImage`, byte for byte N; no `Tim.AppImage.prev` is left;
  `harness.desktop` starts `Tim.AppImage` and is named Tim; the settings carried over.

## What it does not prove, and why

- **The Update press.** A fresh runner never shows N-1's Update band: its first start installs the CLI, shows the tour
  and asks to sign in. The driver calls what the band's Update calls, in N-1's own code; only the press is not N-1's.
  The swap's helper (macOS, Linux) or launcher (Windows) starts as N-1 starts it, with the environment N-1 was opened
  with rather than `flutter test`'s, whose `FLUTTER_TEST` would tell the relaunched app it is a test.
- **Signatures.** An unsigned running app checks the sha256 alone, so the Developer ID and Authenticode checks of the
  update do not run here. Linux checks the Tauri signature with N-1's own code, but against the run's key, passed to
  N-1's updater in place of the one it pins. The signed path is the release candidate's.
- **Gatekeeper and notarization.** Nothing here is downloaded with a quarantine mark.
- **Linux N asks the public manifest.** `package-desktop-linux.sh` takes no `--dart-define`; N finds nothing there
  that is pressed. The macOS and Windows builds ask only 127.0.0.1.
