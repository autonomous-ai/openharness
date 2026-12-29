# Small Windows fixes, 2026-12-01: design and tasks

Two fixes on one branch (`fix/windows-small-1201`). A third item (Codex hooks after a Windows reboot) is measured
first and gets its own branch and design once its numbers are in.

## 1. `hn.exe` follows the payload

`bin\hn.exe` is a byte copy of the payload's `harness.exe` (`pty/src/command.rs` `hn_args`: by that name it is
`harness tui`). `install.ps1` writes it; the updater's list, `BIN_FILES` (`cli/src/lib/windows/ptyInstall.ts`), does not
name it, so a computer that updates itself keeps the `hn.exe` it was installed with (Dell, 2026-12-01: 0.7.3's after the
update to 0.7.7).

- Each bin file has a source in the payload: its own name, but `harness.exe` for `hn.exe`. `PTY_PAYLOAD_FILES` and the
  zip do not change, so an older CLI takes the same payload, and leaves `hn.exe` as it was, as today.
- `installPreparedPty` and `restorePty` use the source; the aside file, undo, put-back and sweep follow from the list
  (`ptyUpdate.ts` `putBackAside`, `sweepAsideFiles`). A failed update puts the old `hn.exe` back with the other two.
- A computer with no `hn.exe` (installed before 2026-11-05) gets one at its next update, as from `install.ps1`.
- The uninstall removes `bin` whole, and install.ps1's own sweep matches any name: checked, no change.
- Not done: no repair of a stale `hn.exe` before the next payload update.

## 2. `harness device codex` finds `codex.cmd` and `codex.exe`

`harness device codex status` and `enable` ask `installedEngineBin('codex')` (`cli/src/cli.ts`), which looks for a file
spelled exactly `codex`. On Windows a Codex with only `codex.cmd` (or only `codex.exe`) on PATH is therefore "not on this
computer", though the plugin's own commands find it: `codexRunIn` asks `engineNearby` there, as Claude Code's do.

- One lookup in `cli/src/devices/codexPlugin.ts`, `codexInstalled()`, as `claudePlugin.ts`'s `claudeInstalled()`:
  `engineNearby('codex')` on Windows, `installedEngineBin('codex')` elsewhere. `codexRunIn` and `cli.ts` both ask it.
- The resolver itself does not change, so nothing about how a pane starts Codex does. What else shares it on Windows
  goes in the pull request.

## Tasks

Both run at once; they share no file.

**T1, `hn.exe` (effort high).** Files: `cli/src/lib/windows/ptyInstall.ts`, `ptyInstall.spec.ts`,
`ptyInstall.windows.real.spec.ts`, `ptyUpdate.spec.ts`, `cli/src/lib/windows/installLayout.ts` (its layout comment
alone). Red first: after `installPreparedPty`, `bin\hn.exe` holds the new `harness.exe`; after `restorePty`, the previous
one's; a failure after it was replaced puts the old one back; a missing `hn.exe` with an aside file is put back.

**T2, Codex found (effort medium).** Files: `cli/src/devices/codexPlugin.ts`, `codexPlugin.spec.ts`, `cli/src/cli.ts`.
Red first: on Windows, with a PATH folder that holds only `codex.cmd`, `codexInstalled()` names it.

## Verification

- `test:core`: neither file is a core file; coverage of `src/devices` and `src/lib` is CI's.
- `ptyInstall.windows.real.spec.ts` runs in `windows.yml` on the pull request.
- On the Dell (x64), a temporary standard user: the released install, then the branch's `cli.js` in its place; with only
  `codex.cmd` on PATH `harness device codex status` says `"installed": true`; the branch's `installPreparedPty` and
  `restorePty`, run on that root with the branch's code, move `hn.exe` with the other two (hashes before, after and
  rolled back). Never the DELL account's own Harness, never a reboot.
