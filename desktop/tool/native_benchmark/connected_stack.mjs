/** Own a private, source-built daemon and tmux server for connected resource measurements.
 * No account, model CLI, existing terminal or installed daemon is used. The daemon's environment
 * is the stack scripts' (cli/src/testing/stackDaemonEnv.ts, #5022): a throwaway home inside this
 * run, whose login files keep macOS's path_helper from handing a pane the developer's PATH, and
 * stubs for what reaches the developer's own whatever the home. The macOS sandbox additionally
 * rejects writes outside this run and network connections outside loopback.
 * Keep stdin open while the desktop fixture runs; EOF cleans up only these owned processes.
 */
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { get } from 'node:http'
import { createServer, createConnection } from 'node:net'
import { createWriteStream } from 'node:fs'
import { mkdir, writeFile, readFile, realpath } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { userInfo } from 'node:os'
import { createRequire } from 'node:module'
import { randomUUID, randomBytes, createHash } from 'node:crypto'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const require = createRequire(join(repo, 'cli/package.json'))
const { WebSocket } = require('ws')
const { tsImport } = require('tsx/esm/api')
const exec = promisify(execFile)
const options = Object.fromEntries(process.argv.slice(2).map(value => {
  const equal = value.indexOf('=')
  assert(equal > 2, 'Use --root=NEW_DIRECTORY --tmux=ABSOLUTE_BINARY [--terminals=10] [--typing-trace=1] [--core-perf=1]')
  return [value.slice(2, equal), value.slice(equal + 1)]
}))
assert(Object.keys(options).every(key => ['root', 'tmux', 'terminals', 'bundle', 'typing-trace', 'core-perf'].includes(key)), 'Unknown option')
assert([undefined, '1'].includes(options['typing-trace']), 'Use --typing-trace=1 or leave it out')
const typingTrace = options['typing-trace'] === '1'
assert([undefined, '1'].includes(options['core-perf']), 'Use --core-perf=1 or leave it out')
// The core's CPU and event loop, through the test-only preload the E2E suites use (cli/e2e/harness/corePerf.cjs):
// it runs only in the process started with `__run` and answers on a loopback port with this run's token.
// The policy below lets the sandboxed core read it where it is and listen on loopback.
const corePerf = options['core-perf'] === '1'
const corePerfPreload = join(repo, 'cli/e2e/harness/corePerf.cjs')
assert(!corePerf || !/[\s"'\\]/.test(corePerfPreload), 'NODE_OPTIONS loads the core probe: use a checkout path without spaces or quotes')
assert(process.platform === 'darwin', 'This fixture requires the macOS isolation policy')
const root = resolve(options.root ?? '')
assert(root.startsWith('/private/tmp/harness-connected-') && dirname(root) === '/private/tmp', 'Use a fresh /private/tmp/harness-connected-NAME root')
// The daemon opens its socket only at a path of at most 96 bytes (macOS caps one at 104, and the
// daemon stages it under a longer name; cli/src/lib/localSocket.ts), and a port has at most 5 digits.
const longestSocket = join(root, 'data', 'daemon-65535.sock')
assert(Buffer.byteLength(longestSocket) <= 96, `Use a shorter root: its daemon socket path ${longestSocket} would exceed 96 bytes`)
const tmux = await realpath(options.tmux ?? '')
assert(tmux.startsWith('/') && !tmux.includes('\n'), 'An absolute tmux binary is required')
const bundle = await realpath(options.bundle ?? join(repo, 'cli/dist/cli.js'))
const count = Number(options.terminals ?? 10)
assert(Number.isInteger(count) && count >= 1 && count <= 48, 'Use 1–48 terminals')
await mkdir(root, { mode: 0o700 }) // Refuse an existing run; never erase another run's evidence.
const bin = join(root, 'bin')
for (const path of [bin, join(root, 'workspace'), join(root, 'data'), join(root, 'auth')]) {
  await mkdir(path, { recursive: true, mode: 0o700 })
}
const shellQuote = text => `'${text.replaceAll("'", "'\\''")}'`
const socket = join(root, 'tmux.sock')
await writeFile(join(bin, 'tmux'), `#!/bin/sh\nexec ${shellQuote(tmux)} -S ${shellQuote(socket)} "$@"\n`, { mode: 0o700 })
const policy = join(root, 'isolation.sb')
// macOS refuses to launch setuid /bin/ps inside an inherited sandbox. Production
// discovery needs this fixed, read-only program; grant it the same narrow exec
// exception used by Apple's sandbox profiles for system inspection tools.
// A pane may run the person's own Claude Code (connected_interaction.py), and macOS applies no
// sandbox inside this one, so this is claude_pty.py's isolation_policy: whatever HOME says (the home
// is the user database's), never the person's ~/.harness (the installed daemon's credentials and
// socket) or ~/.claude, the installed daemon's port 18473 or the Keychain tool. The sandbox matches a
// rule against the path a lookup resolves to, so each path is resolved.
const realHome = await realpath(userInfo().homedir)
const personal = async name => JSON.stringify(await realpath(join(realHome, name)).catch(() => join(realHome, name)))
await writeFile(policy, `(version 1)\n(allow default)\n(deny file-write*)\n(allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null") (regex #"^/dev/(ptmx|ttys[0-9]+|tty|fd/[0-9]+)$"))\n(deny network-outbound)\n(allow network-outbound (remote ip "localhost:*") (remote unix-socket (subpath ${JSON.stringify(root)})))\n(deny network-outbound (remote ip "localhost:18473"))\n(allow process-exec (with no-sandbox) (literal "/bin/ps"))\n(deny file-read* file-write* (subpath ${await personal('.claude')}) (literal ${await personal('.claude.json')}) (subpath ${await personal('.harness')}))\n(deny process-exec (literal "/usr/bin/security"))\n`, { mode: 0o600 })
const listener = createServer()
await new Promise((done, reject) => listener.once('error', reject).listen(0, '127.0.0.1', done))
const port = listener.address().port
await new Promise(done => listener.close(done))
const machineId = randomUUID().replaceAll('-', '')
// The daemon's private socket, as Desktop reaches it (desktop/lib/ws/local_daemon_transport.dart). Its
// 0600 file in this run's folder is the credential (cli/src/lib/localSocket.ts). The loopback port would
// need the credential, sent before anything proves who listens, and a per-connection owner lookup that
// refuses with 503 when a busy Mac takes over 3 s (cli/src/lib/peerAccount.ts).
const daemonSocket = join(root, 'data', `daemon-${port}.sock`)
const own = {
  LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8',
  // The helper's home, which Foundation takes from here, not HOME: the app checks both (ConnectedResourceHost.swift).
  CFFIXED_USER_HOME: join(root, 'home'),
  USER: 'harness-benchmark', LOGNAME: 'harness-benchmark', TERM: 'xterm-256color',
  NODE_ENV: 'production', PORT: String(port), TMUX: `${socket},0,0`,
  ADAPTER_COMPUTER_ID: machineId, ADAPTER_COMPUTER_ID_FILE: join(root, 'computer-id'),
  ADAPTER_DATA_DIR: join(root, 'data'), HARNESS_AUTH_DIR: join(root, 'auth'),
  ADAPTER_CLI_DIR: join(root, 'cli'), ADAPTER_RUNTIME_DIR: join(root, 'runtime'),
  HARNESS_BIN_DIR: bin, HARNESS_LOGS_DIR: join(root, 'logs'),
  HARNESS_LESSONS_DIR: join(root, 'lessons'), DSH_DIR: join(root, 'dsh'),
  XDG_CONFIG_HOME: join(root, 'config'), XDG_DATA_HOME: join(root, 'share'),
  XDG_CACHE_HOME: join(root, 'cache'),
  BACKEND_WS_URL: 'ws://127.0.0.1:1', WEB_URL: 'http://127.0.0.1:1',
  DISABLE_HOOK_INSTALL: 'true', DISABLE_GRID_INSTALL: 'true',
  ADAPTER_UPDATE_DISABLE: 'true', ANALYTICS_ENABLED: 'false',
  CABLE_DISABLE: 'true', CABLE_FW_DISABLE: 'true',
  RECAP_WITHOUT_DEVICE: 'true', SUMMARY_MODE: 'local',
  TERMINAL_BACKENDS: 'tmux',
}
// The engines' homes are the helper's: each is its home's default, or the XDG folders' above, all in this run.
const { stackDaemonEnv } = await tsImport(join(repo, 'cli/src/testing/stackDaemonEnv.ts'), import.meta.url)
const env = await stackDaemonEnv(root, own)
// Its tmux wrapper ahead of the helper's stubs and tools: a `tmux` the daemon or a pane runs is this run's server.
env.PATH = `${bin}:${env.PATH}`
// The daemon's per-keystroke lines in daemon.log (cli/src/config/env.ts), for the interaction scenario.
if (typingTrace) env.TYPING_TRACE = 'true'
await writeFile(join(root, 'environment.json'), JSON.stringify(env, null, 2), { mode: 0o600 })
// The probe's settings are the core's alone, never the app's or a pane's: environment.json goes without them.
const perfDir = join(root, 'core-perf')
const perfToken = randomBytes(24).toString('hex')
if (corePerf) await mkdir(perfDir, { mode: 0o700 })
const daemonEnv = corePerf ? { ...env, NODE_OPTIONS: `--require=${corePerfPreload}`,
  HARNESS_E2E_PERF_DIR: perfDir, HARNESS_E2E_PERF_TOKEN: perfToken } : env
let daemon, connection, tmuxStart, stopping, shuttingDown = false
const pending = new Map()
const delay = ms => new Promise(done => setTimeout(done, ms))
const daemonStatus = () => new Promise((done, reject) => {
  const asked = get({ socketPath: daemonSocket, path: '/api/status', timeout: 1000 }, response => {
    let body = ''
    response.setEncoding('utf8').on('data', part => { body += part }).on('error', reject)
      .on('end', () => { try { done(JSON.parse(body)) } catch (error) { reject(error) } })
  })
  asked.once('timeout', () => asked.destroy(new Error('Private daemon status timed out')))
  asked.once('error', reject)
})
function socketListening() {
  return new Promise((done, reject) => {
    const probe = createConnection(socket)
    probe.once('connect', () => { probe.destroy(); done(true) })
    probe.once('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) done(false)
      else reject(error)
    })
    probe.setTimeout(1000, () => { probe.destroy(); reject(new Error('Private tmux socket probe timed out')) })
  })
}
async function cleanup(code) {
  if (stopping) return stopping
  shuttingDown = true
  stopping = (async () => {
    const errors = []
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error('Fixture shutting down')) }
    pending.clear()
    connection?.terminate()
    if (daemon?.pid && daemon.exitCode === null && daemon.signalCode === null) {
      try { process.kill(-daemon.pid, 'SIGTERM') } catch {}
      for (let i = 0; i < 50 && daemon.exitCode === null && daemon.signalCode === null; i++) await delay(100)
      if (daemon.exitCode === null && daemon.signalCode === null) {
        try { process.kill(-daemon.pid, 'SIGKILL') } catch {}
        for (let i = 0; i < 50 && daemon.exitCode === null && daemon.signalCode === null; i++) await delay(100)
      }
      if (daemon.exitCode === null && daemon.signalCode === null) errors.push('Owned daemon did not exit')
    }
    // If EOF arrived during creation, wait for that one owned operation before
    // checking its socket. Startup checks shuttingDown before any further spawn.
    await tmuxStart?.catch(() => {})
    try {
      if (await socketListening()) {
        await exec(tmux, ['-S', socket, 'kill-server'], { env, timeout: 5000 })
        for (let i = 0; i < 50 && await socketListening(); i++) await delay(100)
        if (await socketListening()) errors.push('Owned tmux server is still listening')
      }
    } catch (error) { errors.push(String(error)) }
    try {
      await writeFile(join(root, 'cleanup.json'), JSON.stringify({
        success: errors.length === 0, errors, daemonExit: daemon?.exitCode, daemonSignal: daemon?.signalCode,
        isolatedSocket: socket, finishedAt: new Date().toISOString(),
      }, null, 2), { mode: 0o600 })
    } catch (error) {
      errors.push(`Could not record cleanup: ${error}`)
      console.error(errors.at(-1))
    }
    process.exit(errors.length ? 1 : code)
  })()
  return stopping
}
process.stdin.resume()
process.stdin.on('end', () => { void cleanup(0) })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void cleanup(0) })
process.on('uncaughtException', error => { console.error(error); void cleanup(1) })
process.on('unhandledRejection', error => { console.error(error); void cleanup(1) })
const request = (type, payload = {}) => new Promise((done, reject) => {
  const requestId = randomUUID()
  const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`${type} timed out`)) }, 30_000)
  pending.set(requestId, { done, reject, timer })
  connection.send(JSON.stringify({ type, payload: { ...payload, requestId } }))
})

try {
  tmuxStart = exec('/usr/bin/sandbox-exec', ['-f', policy, tmux, '-S', socket, '-f', '/dev/null',
    'new-session', '-d', '-s', 'fixture-keeper', '-x', '120', '-y', '40', '/bin/sh'], { env })
  await tmuxStart
  assert(!shuttingDown, 'Fixture stopped during startup')
  daemon = spawn('/usr/bin/sandbox-exec', ['-f', policy, process.execPath, bundle, '__run'], {
    env: daemonEnv, cwd: join(root, 'workspace'), detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = createWriteStream(join(root, 'daemon.log'), { flags: 'wx', mode: 0o600 })
  daemon.stdout.pipe(log); daemon.stderr.pipe(log)
  const deadline = Date.now() + 30_000
  let status
  while (Date.now() < deadline) {
    assert(!shuttingDown, 'Fixture stopped during startup')
    assert(daemon.exitCode === null && daemon.signalCode === null, 'Fixture daemon exited during startup')
    // No socket yet, or no answer, is a daemon still starting.
    try { status = await daemonStatus() } catch { status = undefined }
    assert(status?.credentialRequired !== true, `The private daemon gave only its public status over ${daemonSocket}`)
    if (status?.discoveryReady === true) break
    await delay(200)
  }
  assert(status?.discoveryReady === true && status.machineId === machineId, 'Private daemon did not become ready with its own identity')
  assert(!shuttingDown, 'Fixture stopped during startup')
  // The process serving the socket is the core; `pid` is its master's when one supervises it.
  assert(status.corePid === daemon.pid, 'Daemon socket belongs to another process')
  let probe = null
  if (corePerf) {
    // The probe writes its port once it listens, in the core's first moments.
    const ready = join(perfDir, `core-${daemon.pid}.json`)
    for (let i = 0; i < 100 && !probe; i++) {
      try { probe = JSON.parse(await readFile(ready, 'utf8')) } catch { await delay(100) }
    }
    assert(probe?.pid === daemon.pid && Number.isInteger(probe.port), 'The daemon core probe did not start')
  }
  connection = new WebSocket(`ws+unix://${daemonSocket}:/api/local-ws`)
  connection.on('message', (raw, binary) => {
    if (binary) return
    const frame = JSON.parse(raw.toString()), reply = pending.get(frame.payload?.requestId)
    if (!reply) return
    clearTimeout(reply.timer); pending.delete(frame.payload.requestId)
    reply.done(frame.payload)
  })
  await new Promise((done, reject) => { connection.once('open', done); connection.once('error', reject) })
  const selected = new Promise((done, reject) => {
    const timeout = setTimeout(() => reject(new Error('Private machine selection timed out')), 5000)
    connection.on('message', function selected(raw, binary) {
      if (!binary && JSON.parse(raw.toString()).type === 'connected') {
        clearTimeout(timeout); connection.off('message', selected); done()
      }
    })
  })
  connection.send(JSON.stringify({ type: 'machine_select', payload: { machineId, localProtocolVersion: 1, tool: true } }))
  await selected
  const agents = []
  for (let i = 0; i < count; i++) {
    assert(!shuttingDown, 'Fixture stopped during terminal creation')
    const result = await request('agent_create', { engine: 'terminal', cwd: join(root, 'workspace'),
      creationId: randomUUID(), name: `Resource fixture ${i + 1}`, bypassPermission: false })
    assert(result.state === 'created' && result.agent?.id, `Private terminal creation failed: ${JSON.stringify(result)}`)
    agents.push(result.agent)
  }
  const observed = await request('agents_list')
  assert.equal(observed.agents?.length, count, 'The isolated inventory contains unexpected agents')
  const { stdout } = await exec(tmux, ['-S', socket, 'display-message', '-p', '#{pid}'], { env })
  const manifest = { schema: 1, ready: true, root, machineId, port, socket: daemonSocket, agents,
    daemonPid: daemon.pid, corePid: status.corePid, typingTrace, tmuxPid: Number(stdout.trim()),
    // stack.json is 0600 in this run's folder; run.json never copies it.
    corePerf: probe && { port: probe.port, token: perfToken },
    bundleSha256: createHash('sha256').update(await readFile(bundle)).digest('hex'),
    sourceRevision: (await exec('git', ['rev-parse', 'HEAD'], { cwd: dirname(bundle) })).stdout.trim(),
    sourceDiffSha256: createHash('sha256').update((await exec('git',
      ['diff', '--binary', 'HEAD', '--', '../src', '../package.json', '../package-lock.json', '../build-bundle.mjs'],
      { cwd: dirname(bundle), maxBuffer: 10 * 1024 * 1024 })).stdout).digest('hex'),
    startedAt: new Date().toISOString(), boundary: 'Full local daemon and tmux; private terminal shells; no cloud account or model inference.' }
  await writeFile(join(root, 'stack.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })
  connection.close()
  console.log(JSON.stringify({ ready: true, root, daemonPid: daemon.pid, tmuxPid: manifest.tmuxPid, port, terminals: count }))
} catch (error) {
  console.error(error)
  await cleanup(1)
}
