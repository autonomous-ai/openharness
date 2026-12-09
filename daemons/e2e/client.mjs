/**
 * What the sandbox tests talk to harnessd with: its local WebSocket (`/api/local-ws`), over the daemon's Unix
 * socket the way a window does (the only way `daemon_*` frames are taken) or over loopback TCP with the sandbox's
 * own credential, only to test that the daemon refuses daemon keys there (A6, A9, A11); and its local HTTP
 * (`/api/zoo`, `/api/status`), over the same socket.
 *
 * The frames are the desktop's own: `machine_select { machineId, localProtocolVersion: 1, tool? }`, then
 * requests `{ type, payload: { requestId, … } }` answered by `<type>_result`.
 *
 * harnessd is reached over its Unix socket only, HTTP and WebSocket both, through cli/src/testing/localDaemon.ts loaded
 * with tsx from cli/node_modules: on its TCP port the daemon answers a caller without its credential with a cut-down
 * status and 401s (#4996). The helper is loaded after ADAPTER_DATA_DIR names the sandbox's data folder, and with HOME at
 * the sandbox's home and no XDG_DATA_HOME or XDG_STATE_HOME, as its import loads cli/src/config/env.ts, which reads them
 * and would otherwise describe, and write into, the person's own. The TCP window is for the daemon's guard alone.
 */
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO = resolve(HERE, '..', '..')
const require = createRequire(join(REPO, 'cli', 'package.json'))
const { WebSocket } = require('ws')

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function sandboxState(dir = process.env.E2E_DIR) {
  if (!dir) throw new Error('E2E_DIR is not set')
  return JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))
}

export function socketPath(state) {
  return join(state.dataLink, 'data', `daemon-${state.ports.daemon}.sock`)
}

/** The sandbox harnessd's data folder: the `ADAPTER_DATA_DIR` sandbox.mjs `harnessdEnv` gives it. */
function dataDir(state) {
  return join(state.dataLink, 'data')
}

/**
 * The sandbox daemon's own hook-credential, read only when its real path lies inside the real path of `$E2E_DIR`:
 * `state` is whatever state.json says, and a credential from anywhere else (the person's own daemon) must never be read
 * or sent. Real paths on both sides, as `dataLink` is a link from /tmp into `$E2E_DIR` and macOS's /tmp is itself one.
 * The error names paths only, never the content.
 */
function sandboxCredential(state) {
  const sandbox = process.env.E2E_DIR
  if (!sandbox) throw new Error('E2E_DIR is not set')
  const root = realpathSync(resolve(sandbox))
  const file = join(dataDir(state), 'hook-credential')
  const real = realpathSync(file)
  const inside = relative(root, real)
  if (inside === '' || inside === '..' || inside.startsWith('../') || isAbsolute(inside)) {
    throw new Error(`Not read: ${file} resolves to ${real}, outside E2E_DIR ${root}`)
  }
  // The path just checked, not the link, so a link swapped after the check reads nothing new.
  return readFileSync(real, 'utf8').trim()
}

/** This process's ADAPTER_DATA_DIR names a folder other than the sandbox's: the helper would describe another daemon. */
class DataFolderRefused extends Error {
  name = 'DataFolderRefused'
}

/** The helper did not load (no tsx in cli/node_modules, no E2E_DIR for its home): no wait will load it. */
class HelperNotLoaded extends Error {
  name = 'HelperNotLoaded'
}

let helperLoad
let helper

/** The sandbox's own home: the `HOME` sandbox.mjs `harnessdEnv` gives harnessd. */
function sandboxHome() {
  const sandbox = process.env.E2E_DIR
  if (!sandbox) throw new Error('E2E_DIR is not set')
  return join(resolve(sandbox), 'home')
}

/**
 * cli/src/testing/localDaemon.ts, imported once for the process. The one import: tsx gives a new module on each
 * `tsImport`, so a second would bring a second `LocalDaemonRefused` class, which `notYet` would not know. A load that
 * failed is `HelperNotLoaded` for the rest of the process.
 *
 * The environment is the sandbox's while it loads, and the person's again once it has, or failed: its env.ts moves a
 * computer-id from the data folder into Harness's own folder when that has none, which would put the sandbox's id in
 * the person's. That folder is decided by HOME and, on Linux, by XDG_DATA_HOME and XDG_STATE_HOME
 * (cli/src/config/harnessHome.ts): HOME names the sandbox's home, where signIn has written an id, so nothing moves, and
 * the XDG variables are unset, as sandbox.mjs `harnessdEnv` gives harnessd neither.
 */
function localDaemon(state) {
  if (!helperLoad) {
    const set = process.env.ADAPTER_DATA_DIR
    if (set && resolve(set) !== resolve(dataDir(state))) {
      return Promise.reject(new DataFolderRefused(`ADAPTER_DATA_DIR names ${set}, not this sandbox's data folder ${dataDir(state)}. Unset it: the suite sets it to the sandbox's.`))
    }
    process.env.ADAPTER_DATA_DIR = dataDir(state)
    const person = { HOME: process.env.HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME }
    helperLoad = (async () => {
      process.env.HOME = sandboxHome()
      delete process.env.XDG_DATA_HOME
      delete process.env.XDG_STATE_HOME
      return require('tsx/esm/api').tsImport(pathToFileURL(join(REPO, 'cli/src/testing/localDaemon.ts')).href, import.meta.url)
    })()
      .finally(() => {
        for (const [name, value] of Object.entries(person)) {
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
        }
      })
      .then((loaded) => { helper = loaded; return loaded }, (err) => {
        throw new HelperNotLoaded(`cli/src/testing/localDaemon.ts did not load: ${err.message}`, { cause: err })
      })
  }
  return helperLoad
}

/**
 * Polls [check] until it gives a truthy value. A failure is "not yet" and the wait goes on, but for a refusal (a data
 * folder the helper must not describe, a helper that did not load, a daemon it cannot reach over its socket), which
 * ends it at once with its reason.
 */
export async function until(label, check, ms = 30_000, every = 100) {
  const deadline = Date.now() + ms
  let last
  while (Date.now() < deadline) {
    try {
      last = await check()
      if (last) return last
    } catch (err) {
      if (err instanceof DataFolderRefused || err instanceof HelperNotLoaded) throw err
      helper?.notYet(err)
      last = err
    }
    await sleep(every)
  }
  throw new Error(`timed out: ${label}${last instanceof Error ? ` (${last.message})` : ''}`)
}

/**
 * How long one request, or a WebSocket's opening, waits for harnessd's whole answer. Neither has a timeout of its own over
 * the socket (the TCP `fetch` before #4996 had undici's 300 s), so a harnessd that takes the connection and never answers,
 * or sends a head and no body, would hold `until` and every scenario with no reason given. A status read answers in well
 * under a second on a busy harnessd: this only ends a hang, and `until` keeps its own overall bound.
 */
const HTTP_TIMEOUT_MS = 15_000

/** harnessd's local HTTP over its socket, as the desktop calls it (the helper sets `x-adapter-local: 1`). */
export async function http(state, method, path, body) {
  const send = (await localDaemon(state)).localDaemonFetch(dataDir(state), state.ports.daemon)
  const signal = AbortSignal.timeout(HTTP_TIMEOUT_MS)
  const unanswered = (err) => new Error(`harnessd did not answer ${method} ${path} within ${HTTP_TIMEOUT_MS / 1000} s`, { cause: err })
  let res
  try {
    res = await send(`http://127.0.0.1:${state.ports.daemon}${path}`, {
      method,
      signal,
      ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
  } catch (err) {
    if (signal.aborted) throw unanswered(err)
    throw err
  }
  let json = null
  // The same signal ends a body that never comes: that is no answer, not an empty one.
  try { json = await res.json() } catch (err) { if (signal.aborted) throw unanswered(err) }
  return { status: res.status, body: json }
}

export async function machineId(state) {
  return (await http(state, 'GET', '/api/status')).body.machineId
}

/**
 * One connection to harnessd, like one window. `transport: 'unix'` (a window on this computer, the default) or
 * `'tcp'` (the daemon guard's tests alone). Every frame received is kept in `frames` with the time it arrived.
 */
export async function connect(state, { transport = 'unix', tool = false, machine } = {}) {
  // Only 'tcp' itself opens the TCP window: a misspelt transport must not read and send the credential.
  if (transport !== 'unix' && transport !== 'tcp') throw new Error(`transport is 'unix' or 'tcp', not ${JSON.stringify(transport)}`)
  // Read before anything is sent: a credential refused here sends the daemon nothing.
  const credential = transport === 'tcp' ? sandboxCredential(state) : undefined
  const id = machine ?? await machineId(state)
  const ws = transport === 'unix'
    ? (await localDaemon(state)).openLocalDaemonWs(dataDir(state), state.ports.daemon)
    // A test of the daemon's guard (A6, A9, A11; PM's answer A on #4996), not a client: since audit H1 the daemon lets
    // a TCP window in only with its credential, and must then refuse it daemon keys. The credential goes in this header
    // alone: never printed, logged or put in a message.
    : new WebSocket(`ws://127.0.0.1:${state.ports.daemon}/api/local-ws`, { headers: { 'X-Harness-Local': credential } })
  const frames = []
  const waiters = new Set()
  ws.on('message', (data, isBinary) => {
    if (isBinary) return
    let frame
    try { frame = JSON.parse(data.toString()) } catch { return }
    frame.at = Date.now()
    frames.push(frame)
    for (const w of [...waiters]) if (w.match(frame)) { waiters.delete(w); w.resolve(frame) }
  })
  const closed = new Promise((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })))
  await new Promise((resolveOpen, reject) => {
    // terminate() then emits ws's own error on the next tick: the listener below takes it, so none goes unhandled.
    const timer = setTimeout(() => {
      reject(new Error(`harnessd did not open /api/local-ws over ${transport} within ${HTTP_TIMEOUT_MS / 1000} s`))
      ws.terminate()
    }, HTTP_TIMEOUT_MS)
    ws.once('open', () => { clearTimeout(timer); resolveOpen() })
    ws.once('error', (err) => { clearTimeout(timer); reject(err) })
  })
  const client = {
    ws, frames, closed, machineId: id,
    send(type, payload = {}) { ws.send(JSON.stringify({ type, payload })) },
    /** The next frame (or one already received after `since`) that matches. */
    waitFor(match, ms = 15_000, since = 0) {
      const seen = frames.find((f) => f.at >= since && match(f))
      if (seen) return Promise.resolve(seen)
      return new Promise((resolveFrame, reject) => {
        const w = { match, resolve: (f) => { clearTimeout(timer); resolveFrame(f) } }
        const timer = setTimeout(() => { waiters.delete(w); reject(new Error('timed out waiting for a frame')) }, ms)
        waiters.add(w)
      })
    },
    async request(type, payload = {}, ms = 20_000) {
      const requestId = randomUUID()
      const answer = client.waitFor((f) => f.type === `${type}_result` && f.payload?.requestId === requestId, ms)
      client.send(type, { ...payload, requestId })
      return (await answer).payload
    },
    of(type, since = 0) { return frames.filter((f) => f.type === type && f.at >= since) },
    close() { try { ws.close() } catch { /* closed */ } return closed },
  }
  client.send('machine_select', { machineId: id, localProtocolVersion: 1, ...(tool ? { tool: true } : {}) })
  await client.waitFor((f) => f.type === 'connected', 10_000)
  return client
}
