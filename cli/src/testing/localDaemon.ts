/**
 * How a script or an end-to-end spec reaches the daemon it started: over the daemon's socket, as the CLI does
 * (lib/localTransport.ts). Since audit H1 the daemon's TCP port wants its local credential, and answers a request without
 * it with a cut-down status (no `connected`) or a 401 `LOCAL_CREDENTIAL_REQUIRED`: the scripts' wait loops then waited
 * to their deadline and said only that they timed out (#4989). The socket needs no credential, and none is read here.
 *
 * Two mistakes are refused at once, with their reason, as `LocalDaemonRefused`. A data folder too long to hold the
 * socket: the daemon then puts it under its own home, which a script that gives its daemon another `HOME` cannot find,
 * and `daemonFetch` would fall back to TCP. And an answer that came over TCP all the same (a port or folder that names
 * no daemon's socket): waiting on it again only hears the same refusal. `notYet` lets every other failure, a daemon
 * still starting, keep its wait going.
 *
 * Importing this loads config/env.ts (lib/localTransport.ts, through lib/unreachable.ts), which reads the script's own
 * environment and moves a default data folder's legacy files, as every CLI command does: a script that must not do
 * that before its opt-in imports this after it (scripts/remote-viewer-peer.ts).
 */
import { join } from 'node:path'
import { WebSocket, type ClientOptions } from 'ws'
import { LOCAL_CREDENTIAL_REQUIRED } from '../lib/localCredential.js'
import { localSocketName } from '../lib/localSocket.js'
import { daemonFetch, openLocalWs } from '../lib/localTransport.js'
import { SOCKET_PATH_ROOM } from './socketPathRoom.js'

/** The daemon cannot be reached as asked: retrying will not change that. */
export class LocalDaemonRefused extends Error {
  override name = 'LocalDaemonRefused'
}

/** Refuses a data folder whose socket would not fit. Windows has a pipe instead, whose name is not the folder's. */
function checkFolder(dataDir: string, configuredPort: number, platform: NodeJS.Platform): void {
  if (platform === 'win32') return
  const path = join(dataDir, localSocketName(configuredPort))
  const bytes = Buffer.byteLength(path)
  if (bytes > SOCKET_PATH_ROOM) {
    throw new LocalDaemonRefused(`The data folder ${dataDir} is too long to hold the daemon's socket: ${path} would be ${bytes} bytes; a socket path has room for ${SOCKET_PATH_ROOM}. Give the daemon a shorter data folder.`)
  }
}

/** Whether [answer] is the daemon's TCP port asking for its credential: a 401 that says so, or the cut-down status. */
async function overTcp(answer: Response, method: string, url: URL): Promise<boolean> {
  const status = answer.status === 200 && method === 'GET' && url.pathname === '/api/status'
  if (answer.status !== 401 && !status) return false
  // A clone: the caller reads the body of the answer it gets.
  const said = await answer.clone().json().catch(() => null) as { error?: unknown; credentialRequired?: unknown } | null
  return answer.status === 401 ? said?.error === LOCAL_CREDENTIAL_REQUIRED : said?.credentialRequired === true
}

/**
 * `fetch` for the daemon of [dataDir] started on [configuredPort]: a request to its loopback address, on that port or the
 * one its record names, goes over its socket. A daemon not there yet fails as `fetch` does.
 */
export function localDaemonFetch(dataDir: string, configuredPort: number, platform: NodeJS.Platform = process.platform): typeof fetch {
  checkFolder(dataDir, configuredPort, platform)
  const send = daemonFetch(dataDir, configuredPort, fetch, platform)
  return async (input, init) => {
    // The local API's CSRF gate: the daemon refuses a write without it with a 403, over its socket too, as
    // localDaemonCall (lib/daemonEndpoint.ts) knows. Set on the headers the request would carry: init's, else the Request's.
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
    headers.set('x-adapter-local', '1')
    const answer = await send(input, { ...init, headers })
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = (input instanceof Request ? input.method : init?.method ?? 'GET').toUpperCase()
    if (await overTcp(answer, method, url)) {
      throw new LocalDaemonRefused(`The daemon on port ${url.port} answered over TCP, where it wants its local credential: it was not reached over its socket in ${dataDir}. Pass the data folder and configured port the daemon was started with.`)
    }
    return answer
  }
}

/** The daemon's local WebSocket (`/api/local-ws`) over its socket, with [options] for the `ws` client. */
export function openLocalDaemonWs(dataDir: string, configuredPort: number, options: ClientOptions = {}, platform: NodeJS.Platform = process.platform): WebSocket {
  checkFolder(dataDir, configuredPort, platform)
  return openLocalWs(dataDir, configuredPort, (url, headers) => new WebSocket(url, { ...options, headers }), platform)
}

/** A wait loop's catch: a daemon not there yet is `false`, so the wait goes on; a refusal ends it, with its reason. */
export function notYet(error: unknown): false {
  if (error instanceof LocalDaemonRefused) throw error
  return false
}
