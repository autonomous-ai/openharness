// node --test daemons/e2e/client.test.mjs
//
// client.mjs against a fake harnessd that answers as cli/src/hookServer.ts and cli/src/localWsServer.ts do since
// audit H1 (#4996): on its loopback TCP port every request without the local credential gets 401
// LOCAL_CREDENTIAL_REQUIRED, the /api/local-ws upgrade is let in only with the right X-Harness-Local, and a window let
// in there is refused daemon keys with LOCAL_SOCKET_REQUIRED.
import test, { after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect, REPO } from './client.mjs'

const { WebSocketServer } = createRequire(join(REPO, 'cli', 'package.json'))('ws')

const MACHINE = 'm-e2e'

const made = []
const servers = []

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

/** harnessd's loopback TCP port as the daemon answers a caller since audit H1; [credential] is its hook-credential. */
async function fakeHarnessd(b, { credential }) {
  let heard = 0
  const wss = new WebSocketServer({ noServer: true })
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      const frame = JSON.parse(data.toString())
      if (frame.type === 'machine_select') {
        if (frame.payload?.machineId === MACHINE) ws.send(JSON.stringify({ type: 'connected', payload: {} }))
        return
      }
      const requestId = frame.payload?.requestId
      if (requestId) ws.send(JSON.stringify({ type: `${frame.type}_result`, payload: { requestId, ok: false, error: 'LOCAL_SOCKET_REQUIRED' } }))
    })
  })
  const tcp = createServer((req, res) => {
    heard += 1
    res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'LOCAL_CREDENTIAL_REQUIRED' }))
  })
  tcp.on('upgrade', (req, socket, head) => {
    heard += 1
    if (req.url !== '/api/local-ws') return refuse(socket, 404, 'Not Found')
    if (req.headers.origin) return refuse(socket, 403, 'Forbidden')
    if (req.headers['x-harness-local'] !== credential) return refuse(socket, 401, 'Unauthorized')
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
  })
  await new Promise((resolveListen) => tcp.listen(0, '127.0.0.1', resolveListen))
  servers.push({ wss, tcp })
  const port = tcp.address().port
  b.state.ports.daemon = port
  return { port, tcpHeard: () => heard }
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
  for (const { wss, tcp } of servers) {
    for (const ws of wss.clients) ws.terminate()
    wss.close()
    tcp.closeAllConnections()
    await new Promise((resolveClose) => tcp.close(resolveClose))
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

test('a credential the daemon refuses stays out of the error', async () => {
  const d = box()
  d.state.ports.daemon = fake.port
  process.env.E2E_DIR = d.dir
  const err = await connect(d.state, { transport: 'tcp', machine: MACHINE }).then(() => null, (e) => e)
  assert.ok(err)
  assert.ok(!err.message.includes(d.credential) && !String(err.stack).includes(d.credential))
})
