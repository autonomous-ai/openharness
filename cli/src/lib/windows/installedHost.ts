/**
 * This account's installed terminal host, the one `harness send` (hostReadFile.ts) and callerPane.ts run. Kept out of
 * the daemon core's ptyHost/launch.ts: neither caller is part of the core.
 */
import { userInfo } from 'node:os'
import { harnessPath } from '../../config/harnessHome.js'
import { ptyHostBinary } from '../ptyHost/launch.js'

/**
 * The host this account installed, the one `harness send` and callerPane.ts run. On Windows and macOS nothing in the
 * command's environment chooses it: the home is the user database's, not `HOME`, and `HARNESS_PTY_BIN` is not read, since
 * a host the command chose could answer with any bytes it likes. On Linux the XDG variables still place the runtime folder.
 */
export function installedPtyHost(runtimeDir: string = harnessPath('runtime', userInfo().homedir)): string | null {
  return ptyHostBinary({ env: {}, runtimeDir })
}
