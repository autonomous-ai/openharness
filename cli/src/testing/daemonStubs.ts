/**
 * What a daemon under test finds in place of the computer's own programs and shell setup: the end-to-end harness's
 * (e2e/harness/daemon.ts) and a stack script's (stackDaemonEnv.ts). A throwaway home hides none of these: each reaches
 * the developer's own account, apps or sessions whatever the home.
 */
import { existsSync } from 'node:fs'
import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { writeExecutable } from './executableFixture.js'
import { GH_FORBIDDEN_STUB } from './ghStub.js'
import { SYSTEM_FOLDERS } from './testPath.js'

/** The shell of every tile, the same on every machine and never the developer's choice: under theirs, a bash, fish or
 *  tcsh user ran every tile in it, and bash and fish run path_helper too. CI installs zsh and macOS ships it. No second
 *  shell to fall back to: that would be a second rule to keep true. */
export const TILE_SHELL = '/bin/zsh'

/**
 * A tile's login zsh gets back the PATH it was handed. macOS's /etc/zprofile runs path_helper, which puts /etc/paths
 * (/usr/local/bin first) and /etc/paths.d ahead of it, so `claude` or `codex` typed into a tile was the developer's real
 * engine, under their login (audit of 2026-11-15; seven cases of enginehomes.e2e.ts on a developer's Mac). .zshenv is
 * read before /etc/zprofile and notes the PATH; .zprofile is read right after it and sets it again, before any .zshrc
 * and any later .zprofile line a test writes, which keep the last word. Not exported, so no child sees it. A test that
 * types an engine's name appends to these two files and never truncates them. Only zsh is covered: a test that types one
 * under bash or tcsh sets its PATH back itself.
 */
export async function keepLoginPath(home: string): Promise<void> {
  await writeFile(join(home, '.zshenv'), 'HARNESS_E2E_PATH=$PATH\n', { flag: 'a' })
  await writeFile(join(home, '.zprofile'), '[[ -n $HARNESS_E2E_PATH ]] && PATH=$HARNESS_E2E_PATH\n', { flag: 'a' })
}

/**
 * Writes the stubs into [bin], which goes first on the daemon's PATH, and Orca's launcher under [own]; returns that
 * launcher, for HARNESS_ORCA_APP_BIN. [root] is the folder whose open files the daemon's open scan may see, by its real
 * path, as lsof names them.
 */
export async function writeDaemonStubs(bin: string, root: string, own: string): Promise<string> {
  // A daemon never finds the developer's own gh (shared tabs' tasks run it): a stub that refuses, until a test writes its own.
  await writeFile(join(bin, 'gh'), GH_FORBIDDEN_STUB, { mode: 0o755 })
  // Engine probes and usage readers must not consult the person's macOS
  // Keychain merely because the fixture itself runs on a Mac.
  await writeFile(join(bin, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 })
  // Nor does it run anything as root or as another account: a guest's harness goes through `sudo -n` and the guest
  // helper (lib/guestAccounts.ts), which may be installed on the Mac the tests run on. Refused, as for an owner who
  // never turned guest access on.
  await writeFile(join(bin, 'sudo'), '#!/bin/sh\necho "sudo: a password is required" >&2\nexit 1\n', { mode: 0o755 })
  // Nor does it ask this computer's scheme handlers: on Linux a link opens only once xdg-mime names the scheme's app
  // (cable/hosts/appLink.ts), and one that prints nothing names none, so no link reaches the developer's own apps,
  // until a test names the apps of its own (e2e/harness/schemeApps.ts).
  await writeFile(join(bin, 'xdg-mime'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  // Nor does a tap raise a window on the developer's own X display. A daemon with no DISPLAY finds the lowest X server
  // socket of root's or this account's in /tmp/.X11-unix (cable/hosts/linuxDesktop.ts), whatever its home, and
  // /usr/bin's wmctrl is on its PATH: a wmctrl that refuses, until an X11 desk of the test's own links the real one
  // (e2e/harness/x11Desk.ts).
  await writeFile(join(bin, 'wmctrl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  // Nor does its open scan see a file held outside its root. The scan reads every `codex` on the computer
  // (sessionSearch/externals/support.ts) and the devices write the dial skill into each Codex home whose rollout one
  // holds: every daemon with a dial attached wrote it into another test's Codex homes, and deviceDialSkill.e2e.ts
  // failed whenever the other dial files ran beside it, and into the developer's real ones too (2026-11-19). Found by
  // name, first on its PATH. Only the open files the scan reads (-Fpn) lose the names outside the root. A process's
  // folder (-d cwd) is kept: adoption reads it to place an engine process with no record, and one it cannot read may
  // hold any conversation. lsof's other callers (process images, held files) see the computer as it is. A computer
  // with no lsof has no scan to hide. Admitted before the daemon runs it: the scan gives lsof 3 s, and macOS checks a
  // new executable on its first exec. It exits with lsof's status, never awk's: the scan tells lsof's empty match (1,
  // nothing said) from a failure.
  const lsof = SYSTEM_FOLDERS.map((folder) => join(folder, 'lsof')).find((file) => existsSync(file))
  if (lsof) writeExecutable(join(bin, 'lsof'), `#!/bin/sh
case " $* " in
  *" -d cwd "*) exec '${lsof}' "$@" ;;
  *" -Fpn "*)
    exec 4>&1
    status=$({ { '${lsof}' "$@" 3>&- 4>&-; echo $? >&3; } | awk -v root='${root}/' 'substr($0, 1, 1) != "n" || index($0, "n" root) == 1' >&4 3>&- 4>&-; } 3>&1)
    exit "$status" ;;
  *) exec '${lsof}' "$@" ;;
esac
`)
  // Nor does it ever reach the real Orca app on the Mac the tests run on, which every session here may be running
  // inside: a listed Orca agent asks Orca for a list. A launcher is an `orca` whose real path is in Orca's install
  // (devices/orcaHomes.ts), so the stub sits in one, linked from bin, and it is the Orca app's own too
  // (HARNESS_ORCA_APP_BIN), which a daemon on a Mac runs with no launcher on its PATH: never /Applications'. Linked as
  // `orca-ide` too: Orca's Linux .deb links /usr/bin/orca-ide, which a daemon on Linux takes before any `orca`. One file
  // for both names, so a fake written through the link answers to both. Refused, out loud, until a test writes its own
  // through the link (e2e/harness/fakeOrca.ts).
  const orcaLauncher = join(own, 'orca-app', 'resources', 'bin', 'orca')
  await mkdir(dirname(orcaLauncher), { recursive: true })
  await writeFile(orcaLauncher, '#!/bin/sh\necho "orca: the real Orca is refused in tests" >&2\nexit 1\n', { mode: 0o755 })
  await symlink(orcaLauncher, join(bin, 'orca'))
  await symlink(orcaLauncher, join(bin, 'orca-ide'))
  return orcaLauncher
}
