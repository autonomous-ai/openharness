// node --test daemons/e2e/client.test.mjs
//
// client.mjs against a fake harnessd that answers as cli/src/hookServer.ts and cli/src/localWsServer.ts do since
// audit H1 (#4996): on its loopback TCP port the cut-down status, and every other request without the local credential
// gets 401 LOCAL_CREDENTIAL_REQUIRED, the /api/local-ws upgrade is let in only with the right X-Harness-Local, and a
// window let in there is refused daemon keys with LOCAL_SOCKET_REQUIRED. Over its Unix socket, as #5008's
// cli/src/testing/localDaemon.spec.ts builds its daemon, it answers in full and takes daemon keys.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { connect, http, REPO, until } from './client.mjs'

const { WebSocketServer } = createRequire(join(REPO, 'cli', 'package.json'))('ws')

const HERE = dirname(fileURLToPath(import.meta.url))

// A developer's shell may name a data folder: the first http() sets it to the fake's, as the suite sets it to the
// sandbox's.
delete process.env.ADAPTER_DATA_DIR

const MACHINE = 'm-e2e'

const made = []
const servers = []
const mutes = []

function scratch(prefix) {
  const dir = mkdtempSync(prefix)
  made.push(dir)
  return dir
}

/** A sandbox's data folder as sandbox.mjs lays it out: reached through a link to `<dir>/home/.harness/cli`, short
 *  enough for a socket, holding its own hook-credential. */
function box() {
  const dir = scratch('/tmp/hde2e-t-')
  const cli = join(dir, 'home', '.harness', 'cli')
  mkdirSync(join(cli, 'data'), { recursive: true, mode: 0o700 })
  symlinkSync(cli, join(dir, 'l'))
  const state = { dataLink: join(dir, 'l'), ports: { daemon: 0 } }
  const dataDir = join(state.dataLink, 'data')
  const credential = randomBytes(32).toString('base64url')
  writeFileSync(join(dataDir, 'hook-credential'), `${credential}\n`, { mode: 0o600 })
  return { dir, dataDir, state, credential }
}

/** A link to [target] in a scratch folder of its own. */
function linkTo(target) {
  const link = join(scratch('/tmp/hde2e-k-'), 'e2e')
  symlinkSync(target, link)
  return link
}

function refuse(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

/** A window: its machine_select is taken for MACHINE alone, and its requests get daemon keys only [overSocket]. */
function window(ws, overSocket) {
  ws.on('message', (data) => {
    const frame = JSON.parse(data.toString())
    if (frame.type === 'machine_select') {
      if (frame.payload?.machineId === MACHINE) ws.send(JSON.stringify({ type: 'connected', payload: {} }))
      return
    }
    const requestId = frame.payload?.requestId
    if (!requestId) return
    const payload = overSocket ? { requestId, ok: true } : { requestId, ok: false, error: 'LOCAL_SOCKET_REQUIRED' }
    ws.send(JSON.stringify({ type: `${frame.type}_result`, payload }))
  })
}

/** harnessd as it answers a caller since audit H1: on its loopback TCP port, where [credential] is its hook-credential,
 *  and on its Unix socket in `b.dataDir`, named for that port. */
async function fakeHarnessd(b, { credential }) {
  let heard = 0
  const wss = new WebSocketServer({ noServer: true })
  const tcp = createServer((req, res) => {
    heard += 1
    req.resume()
    if (req.method === 'GET' && req.url === '/api/status') json(res, 200, { credentialRequired: true })
    else json(res, 401, { error: 'LOCAL_CREDENTIAL_REQUIRED' })
  })
  tcp.on('upgrade', (req, socket, head) => {
    heard += 1
    if (req.url !== '/api/local-ws') return refuse(socket, 404, 'Not Found')
    if (req.headers.origin) return refuse(socket, 403, 'Forbidden')
    if (req.headers['x-harness-local'] !== credential) return refuse(socket, 401, 'Unauthorized')
    wss.handleUpgrade(req, socket, head, (ws) => window(ws, false))
  })
  await new Promise((resolveListen) => tcp.listen(0, '127.0.0.1', resolveListen))
  const port = tcp.address().port
  b.state.ports.daemon = port

  const unix = createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-adapter-local'] !== '1') json(res, 403, { error: 'FORBIDDEN' })
      else if (req.method === 'GET' && req.url === '/api/status') json(res, 200, { machineId: MACHINE, discoveryReady: true, daemons: { on: true, server: 'on', killed: false } })
      else if (req.method === 'GET' && req.url === '/api/none') res.writeHead(204).end()
      else if (req.method === 'POST' && req.url === '/api/zoo/ops') {
        json(res, 200, { local: req.headers['x-adapter-local'], type: req.headers['content-type'], got: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
      } else json(res, 404, { error: 'NOT_FOUND' })
    })
  })
  unix.on('upgrade', (req, socket, head) => {
    if (req.url !== '/api/local-ws') return refuse(socket, 404, 'Not Found')
    wss.handleUpgrade(req, socket, head, (ws) => window(ws, true))
  })
  // A client may go before its answer is written: an EPIPE on the server's end, which nobody needs here.
  for (const server of [tcp, unix]) server.on('connection', (socket) => { socket.on('error', () => {}) })
  const socketFile = join(b.dataDir, `daemon-${port}.sock`)
  await new Promise((resolveListen) => unix.listen(socketFile, resolveListen))
  chmodSync(socketFile, 0o600)
  servers.push({ wss, listeners: [tcp, unix] })
  return { port, tcpHeard: () => heard }
}

/**
 * A harnessd on its own loopback TCP port, which `b` is given, and on `b`'s socket, that takes each connection and never
 * answers on it, or, given [head], answers the first bytes it hears with that head alone and never its body: what each
 * took is `overTcp` and `overSocket`.
 */
async function muteHarnessd(b, { head } = {}) {
  const overTcp = []
  const overSocket = []
  const take = (taken) => (socket) => {
    taken.push(socket)
    socket.on('error', () => {})
    if (head) socket.once('data', () => socket.write(head))
  }
  const tcp = createNetServer(take(overTcp))
  await new Promise((resolveListen) => tcp.listen(0, '127.0.0.1', resolveListen))
  b.state.ports.daemon = tcp.address().port
  const unix = createNetServer(take(overSocket))
  const socketFile = join(b.dataDir, `daemon-${b.state.ports.daemon}.sock`)
  await new Promise((resolveListen) => unix.listen(socketFile, resolveListen))
  chmodSync(socketFile, 0o600)
  mutes.push({ servers: [tcp, unix], taken: [overTcp, overSocket] })
  return { overTcp, overSocket }
}

let b
let fake

before(async () => {
  b = box()
  fake = await fakeHarnessd(b, { credential: b.credential })
})

beforeEach(() => {
  process.env.E2E_DIR = b.dir
})

after(async () => {
  for (const { wss, listeners } of servers) {
    for (const ws of wss.clients) ws.terminate()
    wss.close()
    for (const server of listeners) {
      server.closeAllConnections()
      await new Promise((resolveClose) => server.close(resolveClose))
    }
  }
  // Closed here, not in its test: with a bound of client.mjs gone, a request still waiting on one would keep the run from
  // ending.
  for (const { servers: listeners, taken } of mutes) {
    for (const socket of taken.flat()) socket.destroy()
    for (const server of listeners) await new Promise((resolveClose) => server.close(resolveClose))
  }
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

test('a TCP window carries the sandbox\'s own credential, and the daemon refuses daemon_act there', async () => {
  const heard = fake.tcpHeard()
  const tcp = await connect(b.state, { transport: 'tcp', machine: MACHINE })
  assert.equal((await tcp.request('daemon_act', { id: 'need:x', choice: 'y' })).error, 'LOCAL_SOCKET_REQUIRED')
  await tcp.close()
  assert.equal(fake.tcpHeard() - heard, 1)
})

test('E2E_DIR reached through a link still reads the credential inside it', async () => {
  process.env.E2E_DIR = linkTo(b.dir)
  await (await connect(b.state, { transport: 'tcp', machine: MACHINE })).close()
})

test('a hook-credential that links out of E2E_DIR is refused by its path, its content in no error, and TCP hears nothing', async () => {
  const c = box()
  c.state.ports.daemon = fake.port
  const SECRET = randomBytes(32).toString('base64url')
  const secret = join(scratch('/tmp/hde2e-o-'), 'secret')
  writeFileSync(secret, SECRET, { mode: 0o600 })
  unlinkSync(join(c.dataDir, 'hook-credential'))
  symlinkSync(secret, join(c.dataDir, 'hook-credential'))
  process.env.E2E_DIR = c.dir
  const heard = fake.tcpHeard()
  const err = await connect(c.state, { transport: 'tcp', machine: MACHINE }).then(() => null, (e) => e)
  assert.match(err.message, /^Not read: .*hook-credential resolves to .*, outside E2E_DIR /)
  assert.ok(!err.message.includes(SECRET) && !String(err.stack).includes(SECRET))
  assert.equal(fake.tcpHeard() - heard, 0)
})

test('with no E2E_DIR the TCP window reads nothing', async () => {
  delete process.env.E2E_DIR
  await assert.rejects(connect(b.state, { transport: 'tcp', machine: MACHINE }), { message: 'E2E_DIR is not set' })
})

test('a transport other than unix or tcp is refused, and TCP hears nothing', async () => {
  const heard = fake.tcpHeard()
  await assert.rejects(connect(b.state, { transport: 'TCP', machine: MACHINE }), { message: `transport is 'unix' or 'tcp', not "TCP"` })
  assert.equal(fake.tcpHeard(), heard)
})

test('a credential the daemon refuses stays out of the error', async () => {
  const d = box()
  d.state.ports.daemon = fake.port
  process.env.E2E_DIR = d.dir
  const err = await connect(d.state, { transport: 'tcp', machine: MACHINE }).then(() => null, (e) => e)
  assert.ok(err)
  assert.ok(!err.message.includes(d.credential) && !String(err.stack).includes(d.credential))
})

test('http() reads harnessd\'s whole status over its socket', async () => {
  const heard = fake.tcpHeard()
  const r = await http(b.state, 'GET', '/api/status')
  assert.equal(r.status, 200)
  assert.equal(r.body.machineId, MACHINE)
  assert.equal(r.body.discoveryReady, true)
  assert.equal(fake.tcpHeard(), heard)
})

test('a POST over the socket is taken, with x-adapter-local and its JSON body', async () => {
  const heard = fake.tcpHeard()
  const ops = [{ op: 'zoo.habit', key: 'turn' }]
  assert.deepEqual(await http(b.state, 'POST', '/api/zoo/ops', { ops }),
    { status: 200, body: { local: '1', type: 'application/json', got: { ops } } })
  assert.equal(fake.tcpHeard(), heard)
})

test('an answer with no body reads as null', async () => {
  const heard = fake.tcpHeard()
  assert.deepEqual(await http(b.state, 'GET', '/api/none'), { status: 204, body: null })
  assert.equal(fake.tcpHeard(), heard)
})

test('until on the status ends as soon as harnessd is ready', async () => {
  const heard = fake.tcpHeard()
  assert.equal(await until('harnessd ready', async () => (await http(b.state, 'GET', '/api/status')).body?.discoveryReady === true, 2_000), true)
  assert.equal(fake.tcpHeard(), heard)
})

test('a data folder too long for its socket fails http(), connect() and until at once, naming it', { timeout: 10_000 }, async () => {
  const heard = fake.tcpHeard()
  const long = { ...b.state, dataLink: join(b.dir, 'x'.repeat(80)) }
  const refused = { name: 'LocalDaemonRefused', message: new RegExp(`^The data folder ${RegExp.escape(join(long.dataLink, 'data'))} is too long to hold the daemon's socket`) }
  await assert.rejects(http(long, 'GET', '/api/status'), refused)
  await assert.rejects(connect(long), refused)
  await assert.rejects(until('harnessd ready', () => http(long, 'GET', '/api/status'), 60_000), refused)
  assert.equal(fake.tcpHeard(), heard)
})

/** Rejects, as [call] must, within 15 s and no sooner than 14. */
async function rejectsIn15s(call, expected) {
  const started = performance.now()
  await assert.rejects(call, expected)
  const took = performance.now() - started
  assert.ok(took >= 14_000 && took < 20_000, `rejected after ${Math.round(took)} ms`)
}

test('a harnessd that takes the connection and never answers, or sends a head and no body, fails http() within 15 s, naming the request', { timeout: 30_000 }, async () => {
  const c = box()
  const silent = await muteHarnessd(c)
  const d = box()
  const half = await muteHarnessd(d, { head: 'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 64\r\n\r\n' })
  await Promise.all([
    rejectsIn15s(http(c.state, 'GET', '/api/status'), { message: 'harnessd did not answer GET /api/status within 15 s' }),
    rejectsIn15s(http(d.state, 'GET', '/api/status'), { message: 'harnessd did not answer GET /api/status within 15 s' }),
  ])
  assert.deepEqual([silent.overSocket.length, silent.overTcp.length, half.overSocket.length, half.overTcp.length], [1, 0, 1, 0])
})

test('a harnessd that takes the connection and never answers its WebSocket fails connect() within 15 s, over the socket and over TCP', { timeout: 30_000 }, async () => {
  const c = box()
  const mute = await muteHarnessd(c)
  process.env.E2E_DIR = c.dir
  await Promise.all([
    rejectsIn15s(connect(c.state, { machine: MACHINE }), { message: 'harnessd did not open /api/local-ws over unix within 15 s' }),
    rejectsIn15s(connect(c.state, { transport: 'tcp', machine: MACHINE }), { message: 'harnessd did not open /api/local-ws over tcp within 15 s' }),
  ])
  assert.deepEqual([mute.overSocket.length, mute.overTcp.length], [1, 1])
})

test('a socket not there yet, or one nobody answers on, keeps until waiting, and its timeout says why', async () => {
  const heard = fake.tcpHeard()
  // No socket in its data folder, and the fake's TCP port right there.
  const e = box()
  e.state.ports.daemon = fake.port
  const wait = () => until('harnessd ready', async () => (await http(e.state, 'GET', '/api/status')).body?.discoveryReady, 300, 50)
  await assert.rejects(wait(), { message: 'timed out: harnessd ready (fetch failed)' })
  // A file left behind, nobody listening on it.
  writeFileSync(join(e.dataDir, `daemon-${fake.port}.sock`), '')
  await assert.rejects(wait(), { message: 'timed out: harnessd ready (fetch failed)' })
  assert.equal(fake.tcpHeard(), heard)
})

test('the default connect() opens over the socket, selects harnessd\'s machine and is answered there', async () => {
  const heard = fake.tcpHeard()
  const win = await connect(b.state)
  assert.equal(win.machineId, MACHINE)
  assert.equal((await win.request('daemon_act', { id: 'need:x', choice: 'y' })).ok, true)
  await win.close()
  assert.equal(fake.tcpHeard(), heard)
})

test('a process whose ADAPTER_DATA_DIR names another folder is refused at once, before the helper loads', async () => {
  // A child, so this process's own first load is not the one refused; not spawnSync, so the fake goes on answering.
  const heard = fake.tcpHeard()
  const other = join(b.dir, 'elsewhere')
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { http, until } from ${JSON.stringify(pathToFileURL(join(HERE, 'client.mjs')).href)}
     await until('harnessd ready', () => http(${JSON.stringify(b.state)}, 'GET', '/api/status'), 60_000)
       .then(() => console.log('reached'), (e) => { console.log(e.message); process.exitCode = 3 })`],
  { env: { ...process.env, ADAPTER_DATA_DIR: other }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 20_000 })
  let stdout = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  const [code] = await once(child, 'close')
  assert.equal(stdout.trim(), `ADAPTER_DATA_DIR names ${other}, not this sandbox's data folder ${b.dataDir}. Unset it: the suite sets it to the sandbox's.`)
  assert.equal(code, 3)
  assert.equal(fake.tcpHeard(), heard)
})

/** The variables that decide where Harness's files go (cli/src/config/harnessHome.ts): the home, and on Linux the XDG
 *  data and state folders. */
const HOME_VARIABLES = ['HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']

/**
 * [call], an expression of [client]'s `http` and `until`, awaited in a child, as the helper loads once a process and
 * this one's is loaded, with HOME at [person] and the rest of its environment [env], the XDG folders only as [env]
 * names them: what it ended with, the home variables after (one unset is absent), and what a fake helper saw (`seen`).
 */
async function inChild(call, person, env, client = join(HERE, 'client.mjs')) {
  const { ADAPTER_DATA_DIR: _data, E2E_DIR: _dir, XDG_DATA_HOME: _xdgData, XDG_STATE_HOME: _xdgState, ...inherited } = process.env
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { http, until } from ${JSON.stringify(pathToFileURL(client).href)}
     const outcome = await (${call}).then(() => 'reached', (e) => e.message)
     const after = Object.fromEntries(${JSON.stringify(HOME_VARIABLES)}.filter((n) => n in process.env).map((n) => [n, process.env[n]]))
     console.log(JSON.stringify({ outcome, after, seen: globalThis.seen }))`],
  { env: { ...inherited, ...env, HOME: person }, stdio: ['ignore', 'pipe', 'inherit'], timeout: 20_000 })
  let stdout = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  const [code] = await once(child, 'close')
  assert.equal(code, 0)
  return JSON.parse(stdout)
}

const status = (state) => `http(${JSON.stringify(state)}, 'GET', '/api/status')`

/** A sandbox whose data folder holds a computer-id, and a person's home with none: the one case in which the helper's
 *  env.ts adopts the data folder's id into the home it runs in. The sandbox's home holds its own, as sandbox.mjs's
 *  signIn writes it. */
function sandboxWithId() {
  const c = box()
  c.state.ports.daemon = fake.port
  writeFileSync(join(c.dir, 'home', '.harness', 'computer-id'), 'sandbox-id\n')
  writeFileSync(join(c.dataDir, 'computer-id'), 'data-folder-id\n')
  return { c, person: scratch('/tmp/hde2e-p-') }
}

test('loading the helper leaves the person\'s home empty and the sandbox\'s computer-id in place, and gives HOME back', async () => {
  const { c, person } = sandboxWithId()
  // No socket in its data folder: the helper loaded, and found no daemon.
  assert.deepEqual(await inChild(status(c.state), person, { E2E_DIR: c.dir }), { outcome: 'fetch failed', after: { HOME: person } })
  assert.deepEqual(readdirSync(person), [])
  assert.equal(readFileSync(join(c.dataDir, 'computer-id'), 'utf8'), 'data-folder-id\n')
})

test('with no E2E_DIR the helper is not loaded, as it would load in the person\'s home', async () => {
  const { c, person } = sandboxWithId()
  const { outcome, after } = await inChild(status(c.state), person, {})
  assert.match(outcome, /E2E_DIR is not set/)
  assert.deepEqual(after, { HOME: person })
  assert.deepEqual(readdirSync(person), [])
  assert.equal(readFileSync(join(c.dataDir, 'computer-id'), 'utf8'), 'data-folder-id\n')
})

/**
 * client.mjs in a checkout whose cli/node_modules has ws and, for tsx, [tsxApi]: the source of a stand-in for
 * `tsx/esm/api`, or null for none, so the helper cannot load.
 */
function clientWith(tsxApi) {
  const root = scratch('/tmp/hde2e-r-')
  mkdirSync(join(root, 'daemons', 'e2e'), { recursive: true })
  copyFileSync(join(HERE, 'client.mjs'), join(root, 'daemons', 'e2e', 'client.mjs'))
  mkdirSync(join(root, 'cli', 'node_modules'), { recursive: true })
  symlinkSync(join(REPO, 'cli', 'node_modules', 'ws'), join(root, 'cli', 'node_modules', 'ws'))
  if (tsxApi !== null) {
    const tsx = join(root, 'cli', 'node_modules', 'tsx')
    mkdirSync(join(tsx, 'esm'), { recursive: true })
    writeFileSync(join(tsx, 'package.json'), '{}')
    writeFileSync(join(tsx, 'esm', 'api.js'), tsxApi)
  }
  return join(root, 'daemons', 'e2e', 'client.mjs')
}

test('a helper that cannot load ends until at once, naming why, and gives HOME back', async () => {
  const c = box()
  c.state.ports.daemon = fake.port
  const person = scratch('/tmp/hde2e-p-')
  const wait = `until('harnessd ready', () => ${status(c.state)}, 10_000)`
  const { outcome, after } = await inChild(wait, person, { E2E_DIR: c.dir }, clientWith(null))
  assert.doesNotMatch(outcome, /^timed out/)
  assert.match(outcome, /Cannot find module 'tsx\/esm\/api'/)
  assert.deepEqual(after, { HOME: person })
})

/**
 * A stand-in for tsx whose `tsImport` keeps the home variables the import ran under in `globalThis.seen` (one unset is
 * absent), then gives a helper whose every call fails ([loads]) or fails itself.
 */
const recordingTsx = (loads) => `exports.tsImport = async () => {
  globalThis.seen = Object.fromEntries(${JSON.stringify(HOME_VARIABLES)}.filter((n) => n in process.env).map((n) => [n, process.env[n]]))
  ${loads ? `return { localDaemonFetch: () => async () => { throw new Error('no daemon here') }, notYet() {} }` : `throw new Error('no helper here')`}
}
`

for (const [loads, outcome] of [[true, 'no daemon here'], [false, 'cli/src/testing/localDaemon.ts did not load: no helper here']]) {
  test(`the helper's import ${loads ? 'that loads' : 'that fails'} runs with no XDG folder, and each comes back as it was, an unset one unset`, async () => {
    const c = box()
    c.state.ports.daemon = fake.port
    const person = scratch('/tmp/hde2e-p-')
    const client = clientWith(recordingTsx(loads))
    // One set and the other unset, then the other way round.
    for (const name of ['XDG_DATA_HOME', 'XDG_STATE_HOME']) {
      const xdg = { [name]: scratch('/tmp/hde2e-x-') }
      assert.deepEqual(await inChild(status(c.state), person, { E2E_DIR: c.dir, ...xdg }, client),
        { outcome, after: { HOME: person, ...xdg }, seen: { HOME: join(c.dir, 'home') } })
    }
  })
}

// harnessHome.ts reads the XDG folders on Linux alone: elsewhere they name no Harness folder, so nothing could land there.
test('loading the helper puts nothing in the person\'s XDG folders, where their Harness has moved, and gives them back',
  { skip: process.platform !== 'linux' && 'Harness reads XDG_DATA_HOME and XDG_STATE_HOME on Linux only' }, async () => {
    const { c, person } = sandboxWithId()
    const xdg = { XDG_DATA_HOME: scratch('/tmp/hde2e-d-'), XDG_STATE_HOME: scratch('/tmp/hde2e-s-') }
    // Harness moved to the XDG folders: the data root holds the marker, and no computer-id for env.ts to adopt one into.
    const moved = join(xdg.XDG_DATA_HOME, 'harness')
    mkdirSync(moved, { mode: 0o700 })
    writeFileSync(join(moved, '.harness-root'), '1\n', { mode: 0o600 })
    assert.deepEqual(await inChild(status(c.state), person, { E2E_DIR: c.dir, ...xdg }),
      { outcome: 'fetch failed', after: { HOME: person, ...xdg } })
    assert.deepEqual(readdirSync(moved), ['.harness-root'])
    assert.deepEqual(readdirSync(xdg.XDG_STATE_HOME), [])
    assert.deepEqual(readdirSync(person), [])
    assert.equal(readFileSync(join(c.dataDir, 'computer-id'), 'utf8'), 'data-folder-id\n')
  })
