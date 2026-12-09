/** Disposable backend + daemon for Desktop's local_stack_e2e_test.dart.
 * Real Mongo/Redis, SSO validation boundary, WebSockets, E2EE and tmux. Only the
 * identity provider and model CLI are deterministic fixtures; no real account.
 */
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as netServer, createConnection } from 'node:net'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { newIdentity, b64e } from '../src/lib/e2ee/core.js'
import { RelaySessionCrypto } from '../src/lib/e2ee/relayClient.js'
import { decodeTerminalLocal, encodeTerminalLocal } from '../src/lib/terminalBinary.js'
import { readDaemonRecord } from '../src/lib/daemonRecord.js'
import { LAUNCH_LOCATION_VARIABLES } from '../src/engines/kit/nativeLocations.js'
import { backendListeningPortIn } from '../src/testing/backendListeningPort.js'
import { localDaemonFetch, notYet, openLocalDaemonWs } from '../src/testing/localDaemon.js'
import { stackDaemonEnv } from '../src/testing/stackDaemonEnv.js'
import { stackReadyLine } from '../src/testing/stackReadyLine.js'

if (process.env.HARNESS_STACK_E2E !== '1') throw new Error('Opt in with HARNESS_STACK_E2E=1')
const exec = promisify(execFile)
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
// tsx by its path: the daemon passes its flags on to the processes it starts from its own folder, where a bare
// `--import tsx` would not resolve.
const loader = fileURLToPath(import.meta.resolve('tsx'))
const root = await mkdtemp(join(tmpdir(), 'harness-stack-'))
const socket = join(root, 'tmux.sock')
const docker = process.env.HARNESS_E2E_DOCKER_CONTEXT
  ? ['--context', process.env.HARNESS_E2E_DOCKER_CONTEXT] : []
const containers: string[] = []
const children: ChildProcess[] = []
const token = `fixture-${randomUUID()}`
const computerId = randomUUID().replaceAll('-', '')
const clientIdentity = newIdentity()
const machineIdentity = newIdentity()
let daemon: ChildProcess | undefined
let stopping = false
/** The daemon reached the developer's own (assertNothingOutside): the root goes whatever the outcome. */
let leaked = false
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function until(label: string, check: () => Promise<boolean>, ms = 30_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await check().catch(notYet)) return
    await delay(150)
  }
  throw new Error(`Timed out: ${label}; logs: ${root}`)
}
// Only the daemon's configured PORT, which names its socket and record: a port picked here and bound later can be
// taken in between (cli-e2e run 43568618113, shard 2), so every TCP port this script talks to is one a process bound.
async function freePort() {
  const server = netServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  await new Promise<void>(resolve => server.close(() => resolve()))
  return port
}
function run(name: string, cwd: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const log = createWriteStream(join(root, `${name}.log`), { flags: 'a' })
  child.stdout!.pipe(log)
  child.stderr!.pipe(log)
  children.push(child)
  return child
}
async function stop(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode != null) return
  try { process.kill(-child.pid, 'SIGTERM') } catch { return }
  await until('child exit', async () => child.exitCode != null || child.signalCode != null, 5000)
    .catch(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch { /* exited */ } })
}
async function cleanup(code: number) {
  if (stopping) return
  stopping = true
  for (const child of children.reverse()) await stop(child)
  await exec('tmux', ['-S', socket, 'kill-server']).catch(() => {})
  for (const name of containers) await exec('docker', [...docker, 'rm', '-f', name]).catch(() => {})
  // A leak's root holds the session index of the developer's conversations: never kept.
  if (leaked || (code === 0 && process.env.HARNESS_STACK_KEEP !== '1')) await rm(root, { recursive: true, force: true })
  else console.error(`Stack fixture logs retained at ${root}`)
  process.exit(code)
}
process.on('SIGTERM', () => { void cleanup(0) })
process.on('SIGINT', () => { void cleanup(0) })
process.stdin.resume()
process.stdin.on('end', () => { void cleanup(0) })
process.on('uncaughtException', error => { console.error(error); void cleanup(1) })
process.on('unhandledRejection', error => { console.error(error); void cleanup(1) })

try {
  const cliPort = await freePort()
  const sso = createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401); res.end('{}'); return }
    res.end(JSON.stringify({ status: 1, data: { id: computerId, email: `${computerId}@local.invalid` } }))
  })
  await new Promise<void>(resolve => sso.listen(0, '127.0.0.1', resolve))
  const ssoPort = (sso.address() as { port: number }).port
  const published: number[] = []
  for (const [kind, port, image, args] of [
    ['mongo', 27017, 'mongo:7', ['--replSet', 'rs0', '--bind_ip_all']],
    ['redis', 6379, 'redis:7-alpine', []],
  ] as const) {
    const name = `harness-stack-${kind}-${process.pid}`
    containers.push(name)
    // Docker picks the host port as it binds it, and says which.
    await exec('docker', [...docker, 'run', '--rm', '-d', '--name', name,
      '-p', `127.0.0.1::${port}`, image, ...args], { timeout: 120_000 })
    const { stdout } = await exec('docker', [...docker, 'port', name, `${port}/tcp`], { timeout: 30_000 })
    const bound = /:(\d+)\s*$/m.exec(stdout)?.[1]
    if (!bound) throw new Error(`docker port ${name} ${port}/tcp said no port: ${stdout.trim()}`)
    published.push(Number(bound))
  }
  const [mongoPort, redisPort] = published
  await until('Mongo replica set', async () => {
    await exec('docker', [...docker, 'exec', containers[0]!, 'mongosh', '--quiet', '--eval',
      'try { if (rs.status().ok === 1) quit(0) } catch (_) { try { rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]}) } catch (_) {} } quit(1)'])
    return true
  }, 60_000)
  await until('Redis published port', () => new Promise<boolean>(resolve => {
    const client = createConnection({ host: '127.0.0.1', port: redisPort })
    const finish = (ok: boolean) => { client.destroy(); resolve(ok) }
    client.setTimeout(1000)
    client.on('connect', () => client.write('PING\r\n'))
    client.on('data', data => finish(data.toString().includes('PONG')))
    client.on('error', () => finish(false))
    client.on('timeout', () => finish(false))
  }))
  const backendEnv = { ...process.env, NODE_ENV: 'test', PORT: '0', PORT_APP_PROXY: '0',
    DATABASE_URL: `mongodb://127.0.0.1:${mongoPort}/harness?replicaSet=rs0&directConnection=true`,
    REDIS_URL: `redis://127.0.0.1:${redisPort}`, HARNESS_BILLING_ENABLED: 'false', MESH_ENABLED: 'false',
    SSO_PROFILE_URL: `http://127.0.0.1:${ssoPort}/profile`, SSO_IDENTITY_URL: '', TERMINAL_P2P_ROLLOUT_PERCENT: '0',
    HARNESS_CREDENTIAL_ENCRYPTION_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' }
  await exec(join(repo, 'backend/node_modules/.bin/prisma'), ['db', 'push', '--skip-generate'],
    { cwd: join(repo, 'backend'), env: backendEnv, timeout: 60_000 })
  run('backend', join(repo, 'backend'), ['--import', 'tsx', 'src/server.ts'], backendEnv)
  let backendPort: number | null = null
  // Ready, not only alive: /api/health answers before its Redis is connected (cli/e2e/harness/realBackend.ts).
  await until('backend readiness', async () => {
    backendPort = backendListeningPortIn(join(root, 'backend.log'))
    return backendPort !== null && (await fetch(`http://127.0.0.1:${backendPort}/api/ready`, { signal: AbortSignal.timeout(5_000) })).ok
  })
  const backendUrl = `http://127.0.0.1:${backendPort}`
  const resolved = await fetch(`${backendUrl}/api/machines/resolve-computer`, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-autonomous-env': 'prod' },
    body: JSON.stringify({ computerId, label: 'E2E fixture' }) })
  const body = await resolved.json() as { data?: { machine?: { machineId?: string } } }
  const machineId = body.data?.machine?.machineId
  if (!resolved.ok || !machineId) throw new Error(`Fixture machine registration failed (${resolved.status})`)
  const dataDir = join(root, 'data'), authDir = join(root, 'auth'), workspace = join(root, 'project')
  for (const path of [join(dataDir, 'e2e'), authDir, workspace, join(root, 'bin')]) await mkdir(path, { recursive: true })
  await writeFile(join(authDir, 'session.json'), JSON.stringify({ version: 1, accessToken: token,
    refreshToken: 'fixture-refresh', expiresAt: Date.now() + 3_600_000, autonomousEnv: 'prod', computerId, machineId, updatedAt: Date.now() }), { mode: 0o600 })
  await writeFile(join(dataDir, 'e2e/identity.json'), JSON.stringify({ priv: b64e(machineIdentity.priv), pub: b64e(machineIdentity.pub) }), { mode: 0o600 })
  await writeFile(join(dataDir, 'e2e/paired.json'), JSON.stringify([{ identityPub: b64e(clientIdentity.pub), label: 'E2E client', pairedAt: Date.now(), role: 'web' }]), { mode: 0o600 })
  const engine = join(root, 'bin/codex')
  await writeFile(engine, `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('codex-cli 1.0.0'); process.exit(0) }
// Its sign-in status, which nothing of Harness's ends (lib/engineAccount.ts).
if (process.argv.includes('status')) process.exit(0)
// Its help, which Harness reads for the permission flag before a create (lib/engineLaunch.ts
// refusePermissionFlagIfUnsupported): an agent_create with no mode launches with --approve-for-me, refused CODEX_CLI_TOO_OLD
// when the help does not name it.
if (process.argv.includes('--help')) { console.log('  --approve-for-me  Approve every action'); process.exit(0) }
process.title = 'codex';
process.stdin.setRawMode?.(true);
console.log('STACK_READY pid=' + process.pid);
process.stdin.on('data', chunk => process.stdout.write('ECHO:' + chunk.toString() + '\\r\\n'));
setInterval(() => {}, 1000);
// Asked for its rate limits, which nothing of Harness's ends (lib/codexRateLimits.ts).
process.stdin.on('end', () => process.exit(0));
`, { mode: 0o700 })
  const daemonEnv = await stackDaemonEnv(root, { NODE_ENV: 'test', TMUX: `${socket},0,0`, PORT: String(cliPort),
    HARNESS_AUTH_DIR: authDir, ADAPTER_COMPUTER_ID: computerId, ADAPTER_COMPUTER_ID_FILE: join(root, 'computer-id'),
    ADAPTER_DATA_DIR: dataDir, DSH_DIR: join(root, 'dsh'), CODEX_PATH: engine,
    BACKEND_WS_URL: `ws://127.0.0.1:${backendPort}`, WEB_URL: backendUrl,
    DISABLE_HOOK_INSTALL: 'true', ADAPTER_UPDATE_DISABLE: 'true', ANALYTICS_ENABLED: 'false', RECAP_FORCE: 'false',
    RECAP_WITHOUT_DEVICE: 'false', CABLE_DISABLE: 'true', CABLE_FW_DISABLE: 'true',
    TMUX_REAP_INTERVAL_MS: '5000', TERMINAL_RECONCILE_INTERVAL_MS: '5000', TERMINAL_BACKENDS: 'tmux', CLAUDE_PROJECTS_DIR: join(root, 'claude-projects') })
  // A tmux server keeps the environment it started with and gives it to every pane: the daemon's, so its agents have
  // the stack's home too.
  await exec('tmux', ['-S', socket, '-f', '/dev/null', 'new-session', '-d', '-s', 'fixture-keeper'], { env: daemonEnv })
  const dshSource = join(root, 'harness-source')
  await mkdir(join(dshSource, 'template'), { recursive: true })
  await mkdir(join(dshSource, 'skills/example'), { recursive: true })
  await writeFile(join(dshSource, 'harness.json'), JSON.stringify({
    spec: 1, id: 'fixture/example', name: 'Example', engine: 'codex',
    workspace: { template: 'template', marker: 'example.txt' },
    agent: { instructions: 'AGENTS.md', skills: ['skills'] },
    viewer: { command: './viewer.mjs', url: 'http://127.0.0.1:${port}/' },
    verdict: '.harness/verdict.json',
  }))
  await writeFile(join(dshSource, 'AGENTS.md'), 'Fixture instructions.\n')
  await writeFile(join(dshSource, 'skills/example/SKILL.md'), '---\nname: example\ndescription: Fixture skill.\n---\nFixture.\n')
  await writeFile(join(dshSource, 'template/example.txt'), 'Fixture artifact\n')
  await writeFile(join(dshSource, 'viewer.mjs'), `#!${process.execPath}
import { createServer } from 'node:http';
createServer((_, res) => res.end('Fixture viewer')).listen(Number(process.env.HARNESS_VIEWER_PORT), '127.0.0.1');
`, { mode: 0o700 })
  await exec(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'dsh', 'install', dshSource, '--link'],
    { cwd: join(repo, 'cli'), env: daemonEnv, timeout: 30_000 })
  // Over the daemon's socket: its TCP port wants the local credential since audit H1, and answered a cut-down status
  // this wait never saw as connected (#4989).
  const api = localDaemonFetch(dataDir, cliPort)
  async function bootDaemon() {
    daemon = run('daemon', join(repo, 'cli'), ['--import', loader, 'src/cli.ts', '__run'], daemonEnv)
    let port: number | undefined
    // Read on every attempt: a first start has no record yet, and a daemon started again may bind another port.
    await until('daemon connection', async () => {
      port = readDaemonRecord(dataDir, cliPort)?.port
      if (port === undefined) return false
      const status = await api(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(5_000) }).then(r => r.json()) as { connected?: boolean }
      return status.connected === true
    })
    return port!
  }
  // The daemon reads nothing of the developer's (#5022): started with their environment, its search indexed their
  // sessions, its Codex agents took their ~/.codex and reached their live Codex app-server, and its devices read their
  // Orca accounts. Said in counts and names only, never a path or a session. Before the ready line, so Desktop's test
  // fails on it.
  async function assertNothingOutside(port: number) {
    const inRoot = (path: string) => { const from = relative(root, path); return from !== '' && !from.startsWith('..') && !isAbsolute(from) }
    const found: string[] = []
    // Where its engines' homes are: no status field or log line says, so the core's environment is read by its pid, a
    // process this script started, and only the launch locations are taken from it (engines/kit/nativeLocations.ts).
    const { corePid } = await api(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(5_000) }).then(r => r.json()) as { corePid: number }
    const { stdout } = await exec('ps', ['eww', '-o', 'command=', '-p', String(corePid)], { timeout: 10_000 })
    // HOME is always set (stackDaemonEnv.ts): with none shown, ps showed no environment, and the check would pass unseen.
    if (!/(?:^|\s)HOME=/.test(stdout)) throw new Error("ps showed no environment for the stack's core: its engine homes cannot be checked")
    for (const name of LAUNCH_LOCATION_VARIABLES) {
      // Lists and a program, not a place: the stub-first PATH and the pinned shell.
      if (name === 'PATH' || name === 'SHELL') continue
      const value = new RegExp(`(?:^|\\s)${name}=(\\S*)`).exec(stdout)?.[1]
      if (value && !inRoot(value)) found.push(`${name} outside the root`)
    }
    // Its search's first pass: the stack holds no conversation yet, so every session indexed or waiting is one from
    // outside the root. Asked until it is ready or holds one: a developer's own sessions would take minutes to index.
    const ws = openLocalDaemonWs(dataDir, cliPort)
    try {
      const frames: Array<{ type?: string; payload?: { requestId?: string; indexed?: number; pending?: number; ready?: boolean } }> = []
      // Only what this waits for: the connection and its answers, not every frame for up to a minute.
      ws.on('message', (raw, binary) => {
        if (binary) return
        const frame = JSON.parse(raw.toString()) as (typeof frames)[number]
        if (frame.type === 'connected' || frame.payload?.requestId) frames.push(frame)
      })
      await once(ws, 'open', { signal: AbortSignal.timeout(10_000) })
      ws.send(JSON.stringify({ type: 'machine_select', payload: { machineId, localProtocolVersion: 1 } }))
      await until('local connection', async () => frames.some(f => f.type === 'connected'))
      let sessions = 0
      await until("the session search's first pass", async () => {
        const requestId = randomUUID()
        ws.send(JSON.stringify({ type: 'session_search', payload: { requestId, query: '' } }))
        await until('a session search answer', async () => frames.some(f => f.payload?.requestId === requestId), 10_000)
        const answer = frames.find(f => f.payload?.requestId === requestId)!.payload!
        sessions = (answer.indexed ?? 0) + (answer.pending ?? 0)
        return answer.ready === true || sessions > 0
      }, 60_000)
      if (sessions > 0) found.push(`${sessions} sessions from outside the root in its search`)
    } finally { ws.terminate() }
    // Orca's accounts, as its devices read them (devices/orcaHomes.ts), when they have by now: with the serial ports
    // left alone they may not run at all. A refused Orca says `not read`.
    for (const [, claude, codex] of (await readFile(join(root, 'daemon.log'), 'utf8')).matchAll(/\[observed\] orca homes · (\d+) claude · (\d+) codex/g)) {
      if (Number(claude) + Number(codex) > 0) found.push(`${Number(claude) + Number(codex)} Orca account homes`)
    }
    if (found.length) {
      leaked = true
      throw new Error(`The stack's daemon reached the developer's own: ${found.join('; ')}`)
    }
  }
  const localPort = await bootDaemon()
  await assertNothingOutside(localPort)

  // Desktop sees its normal loopback protocol; the other leg uses the real
  // backend plus the production signed handshake and encrypted terminal codec.
  const bridge = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>(resolve => bridge.once('listening', resolve))
  let encryptedFrames = 0
  bridge.on('connection', local => {
    const crypto = new RelaySessionCrypto({ machineId, selfIdentity: clientIdentity, peerPub: machineIdentity.pub })
    const remote = new WebSocket(`ws://127.0.0.1:${backendPort}/api/web-ws`, [token])
    remote.on('open', () => remote.send(JSON.stringify({ type: 'machine_select', payload: { machineId } })))
    remote.on('error', () => local.close())
    remote.on('close', () => local.close())
    local.on('close', () => remote.close())
    remote.on('message', (raw, binary) => {
      if (local.readyState !== WebSocket.OPEN) return
      if (binary) {
        const clear = crypto.decryptTerminal(new Uint8Array(raw as Buffer))
        if (!clear) return
        encryptedFrames++
        // A frame too big for the local protocol is dropped, as the daemon's own socket drops it (backendSocket.ts),
        // not sent: ws sends a null as an empty binary frame, which is no frame of that protocol.
        const bytes = encodeTerminalLocal(clear)
        if (bytes) local.send(bytes)
        return
      }
      const frame = JSON.parse(raw.toString())
      if (frame.type === 'connected') { remote.send(JSON.stringify(crypto.helloFrame())); return }
      if (frame.type === 'e2e_welcome') {
        if (!crypto.handleWelcome(frame.payload)) throw new Error('E2EE welcome authentication failed')
        local.send(JSON.stringify({ type: 'connected', payload: { machineId } }))
        return
      }
      const decoded = crypto.unwrapIncoming(frame)
      if (decoded) local.send(JSON.stringify(decoded))
    })
    local.on('message', (raw, binary) => {
      if (binary) {
        const clear = decodeTerminalLocal(new Uint8Array(raw as Buffer))
        const sealed = clear && crypto.encryptTerminal(clear)
        if (sealed) { encryptedFrames++; remote.send(sealed) }
      } else {
        const frame = JSON.parse(raw.toString())
        if (frame.type !== 'machine_select') remote.send(JSON.stringify(crypto.wrapOutgoing(frame)))
      }
    })
  })
  const control = createServer((req, res) => {
    void (async () => {
      if (req.url === '/restart') { await stop(daemon); await bootDaemon() }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ encryptedFrames }))
    })().catch(error => { res.writeHead(500); res.end(String(error)) })
  })
  await new Promise<void>(resolve => control.listen(0, '127.0.0.1', resolve))
  // Printed once: after a /restart the daemon's socket keeps its path, which the configured port names.
  console.log(stackReadyLine({ machineId, workspace, localPort,
    remotePort: (bridge.address() as { port: number }).port,
    controlPort: (control.address() as { port: number }).port, logs: root }, dataDir, cliPort))
} catch (error) { console.error(error); await cleanup(1) }
