/**
 * The line scripts/local-stack-peer.ts prints once its stack is up, which Desktop's local_stack_e2e_test.dart reads
 * (#4997). It names the daemon's socket because Desktop dials that, not the TCP port: since audit H1 the port wants the
 * daemon's local credential (#4989). The Unix socket is named by the configured port, so it holds when the daemon bound
 * another port and after a restart; a Windows pipe is named anew at each start, so there the line holds until one. Its
 * own module because the script cannot be imported by a spec: it boots Docker, a backend and a daemon at its top level.
 */
import { localSocketPath } from '../lib/localSocket.js'

export interface StackReady { machineId: string; workspace: string; localPort: number; remotePort: number; controlPort: number; logs: string }

/** [ready] and `daemonSocket`, the daemon's Unix socket, or on Windows the pipe it recorded, as one JSON line. */
export function stackReadyLine(ready: StackReady, dataDir: string, cliPort: number, platform: NodeJS.Platform = process.platform): string {
  const daemonSocket = localSocketPath(dataDir, cliPort, platform)
  if (daemonSocket === null) throw new Error(`The daemon of ${dataDir} on port ${cliPort} has no socket or pipe to dial.`)
  return JSON.stringify({ ...ready, daemonSocket })
}
