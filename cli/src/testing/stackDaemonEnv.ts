/**
 * The environment of a stack script's daemon (each script in scripts/ that starts one: stackDaemonEnvGuard.spec.ts),
 * of what it runs (`dsh install`, `harness start` and `login` too) and of the tmux server its agents' panes are on.
 * Those scripts started theirs with the developer's environment, and the daemon took their HOME and every place their
 * shell names: its search indexed their sessions, its Codex agents took their ~/.codex and reached their live Codex
 * app-server, and its devices read their Orca accounts (#5022). So it follows the end-to-end harness's rule
 * (e2e/harness/daemon.ts): it inherits only what a daemon needs to run (daemonEnvironment.ts), its home is a fresh one
 * inside the stack's root and goes with it, its engines' homes are under that home, and what reaches the developer's own
 * whatever the home is stubbed (daemonStubs.ts), and its ports and tmux server are its own. [own] is the script's settings,
 * and wins.
 *
 * Refused, never fallen back from: a root that is not absolute, a home there already, and a home, engine home or
 * other launch place outside the root or at the developer's real home. POSIX only, as tmux is.
 */
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { LAUNCH_LOCATION_VARIABLES } from '../engines/kit/nativeLocations.js'
import { daemonEnvironment } from './daemonEnvironment.js'
import { keepLoginPath, TILE_SHELL, writeDaemonStubs } from './daemonStubs.js'
import { testPath } from './testPath.js'

/** Whether [path] is [folder] or under it. */
const within = (folder: string, path: string) => {
  const from = relative(folder, path)
  return from === '' || (!from.startsWith('..') && !isAbsolute(from))
}

/** A port free when asked, as the harness picks one (e2e/harness/daemon.ts). */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  await new Promise<void>((done) => server.close(() => done()))
  return port
}

export async function stackDaemonEnv(root: string, own: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> {
  if (!isAbsolute(root)) throw new Error(`stackDaemonEnv: the root must be absolute: ${root}`)
  if (!existsSync(TILE_SHELL)) throw new Error(`stackDaemonEnv: ${TILE_SHELL} is required: a stack's daemon runs its panes under zsh`)
  const home = join(root, 'home'), stubs = join(root, 'stubs')
  const places: NodeJS.ProcessEnv = {
    HOME: home,
    // Windows' os.homedir() follows USERPROFILE, not HOME, and its defaults sit under these two.
    USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
    // A pane's login shell, and the one the daemon reads its engines' launch places from (engines/kit/launchExecutable.ts
    // `launchEnvironment`), loads nobody's zsh setup.
    ZDOTDIR: home,
    // Named, as the harness names them: the daemon, a launch's login shell and a pane then hold the same one, never
    // each its own default (engines/kit/nativeLocations.ts).
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    // Its temporary folder, and its agents': what they leave there goes with the root.
    TMPDIR: join(root, 't'),
  }
  const real = realpathSync(homedir())
  // Its own places, and every place an engine's launch reads that the script gives (engines/kit/nativeLocations.ts):
  // PATH and SHELL are a list and a program, set below.
  const given = LAUNCH_LOCATION_VARIABLES.filter((name) => name !== 'PATH' && name !== 'SHELL' && own[name] !== undefined)
  for (const name of new Set([...Object.keys(places), ...given])) {
    const value = own[name] ?? places[name]!
    if (!within(root, value) || value === root) throw new Error(`stackDaemonEnv: ${name} is outside the stack's root ${root}`)
    // The root may be a link (macOS's /var is /private/var), and the real home could sit under the root.
    if (within(join(realpathSync(root), relative(root, value)), real)) throw new Error(`stackDaemonEnv: ${name} is or holds the real home`)
  }
  // Fresh: one there already holds what another run left.
  await mkdir(home)
  // With none, the zsh of Debian, Ubuntu and Fedora opens its new-user menu in every pane (isolatedTmux.ts).
  await writeFile(join(home, '.zshrc'), '')
  await keepLoginPath(home)
  await mkdir(places.TMPDIR!)
  await mkdir(stubs)
  // The open scan's filter by the root's real path, as lsof names files: through a link, it hid every one.
  const orca = await writeDaemonStubs(stubs, realpathSync(root), root)
  return daemonEnvironment(process.env, {
    ...places,
    SHELL: TILE_SHELL,
    // Its stubs, then the root's links to the tools a stack runs by name and the system's folders (testPath.ts): never
    // the developer's PATH, whose folders hold their real engines.
    PATH: `${stubs}:${testPath(root)}`,
    HARNESS_ORCA_APP_BIN: orca,
    // /Applications is the computer's, whatever the home: the devices would bring the developer's VS Code and Cursor
    // extension current with this build's (cable/vscodeExtensionSetup.ts). They look for VS Code's `code` and Cursor's
    // `cursor` here alone, where there is none.
    HARNESS_VSCODE_BIN: join(root, 'no-vscode', 'code'), HARNESS_CURSOR_BIN: join(root, 'no-cursor', 'cursor'),
    // What a daemon binds or claims on the whole computer, whatever the home, as the harness pins them. A bridge port
    // of its own: on 51793, the developer's daemon's, one daemon under test left running took the port from it, and
    // another asked `lsof` every 5.5 s which account held it (2026-11-11).
    HARNESS_CONNECTIONS_PORT: '0',
    // A port of its own: unset, it is 18473, the developer's daemon's (config/env.ts).
    PORT: String(await freePort()),
    // Its bare tmux calls reach a server in the root, never the developer's default one in /tmp, when the script gives
    // no TMUX (isolatedTmux.ts). A TMUX the script gives outranks it.
    TMUX_TMPDIR: root,
    ...own,
  })
}
