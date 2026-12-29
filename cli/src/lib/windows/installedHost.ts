/**
 * This account's installed terminal host, the one a command runs on Windows: `harness send`'s read (hostReadFile.ts),
 * and every process table a command reads, to prove its pane (callerPane.ts), the daemon or the devices behind a pipe,
 * or a daemon it starts or stops. Kept out of the daemon core's ptyHost/launch.ts: none of these callers is the core's.
 */
import { userInfo } from 'node:os'
import { harnessPath } from '../../config/harnessHome.js'
import { pidAlive, type HostLiveness } from '../processProof.js'
import type { ProcessRow } from '../processTable.js'
import { ptyHostBinary } from '../ptyHost/launch.js'
import { daemonPipe } from './daemonPipe.js'
import type { PipeTarget } from './pipeClient.js'
import { windowsProcessRows } from './processTable.js'

/**
 * The host this account installed, the one a command runs. On Windows and macOS nothing in the command's environment
 * chooses it: the home is the user database's, not `HOME`, and `HARNESS_PTY_BIN` is not read, since a host the command
 * chose could answer with any bytes it likes. On Linux the XDG variables still place the runtime folder.
 */
/** The account's runtime folder: the home the user database gives, never `HOME` or `USERPROFILE`. */
export const accountRuntime = (home: string = userInfo().homedir): string => harnessPath('runtime', home)

export function installedPtyHost(runtimeDir: string = accountRuntime()): string | null {
  return ptyHostBinary({ env: {}, runtimeDir })
}

/** The process table as a command reads it on Windows (./processTable.ts): the installed host's. */
export const installedProcessRows = (): Promise<ProcessRow[] | null> => windowsProcessRows(null, { binary: () => installedPtyHost() })

/** A recorded process as a command proves it (processProof.ts): its pid, and the installed host's process table. */
export const INSTALLED_LIVENESS: HostLiveness = { alive: pidAlive, rows: installedProcessRows }

/**
 * The daemon's pipe as its clients find it (./daemonPipe.ts), the recorded daemon proven by the installed host's table.
 * The core's own start-up ask (localSocket.ts `servedFolderDeps`) keeps daemonPipe's, the table of the core's host.
 */
export const clientDaemonPipe = (dataDir: string, port: number): Promise<PipeTarget | null> => daemonPipe(dataDir, port, INSTALLED_LIVENESS)
