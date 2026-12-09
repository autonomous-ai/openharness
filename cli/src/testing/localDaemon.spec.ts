/**
 * The scripts read their daemon over its TCP port with no credential, and since audit H1 the daemon answers there only a
 * cut-down status and a 401 (#4989). The helper reaches it over its socket, and says at once when it was not reached
 * there. A fake daemon answers as hookServer.ts and localWsServer.ts do: the whole status over its socket, the cut-down
 * one and 401s over TCP, and a 403 to a write without the local API's CSRF header, which the socket asks for too.
 */
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { writeDaemonRecord } from '../lib/daemonRecord.js'
import { localSocketName } from '../lib/localSocket.js'
import { LocalDaemonRefused, localDaemonFetch, notYet, openLocalDaemonWs } from './localDaemon.js'

const cleanup: Array<() => unknown> = []
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step() })

/** A data folder short enough to hold a socket. */
function folder(): string {
  const data = mkdtempSync('/tmp/hld-')
  cleanup.push(() => rmSync(data, { recursive: true, force: true }))
  return data
}

async function listen(server: Server, at: number | string): Promise<void> {
  // A client may go before its answer is written: on Linux that is an EPIPE on the server's end, which nobody needs here.
  server.on('connection', (socket) => { socket.on('error', () => {}) })
  cleanup.push(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }))
  await new Promise<void>((resolve) => { typeof at === 'number' ? server.listen(at, '127.0.0.1', resolve) : server.listen(at, resolve) })
}

function json(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** The daemon's TCP port since audit H1: the cut-down status, a 401 for the rest. It counts what it hears. */
async function tcpPort(): Promise<{ port: number; heard: () => number }> {
  let heard = 0
  const server = createServer((req, res) => {
    heard++
    req.resume()
    if (req.method === 'GET' && req.url === '/api/status') json(res, 200, { credentialRequired: true, version: '9.9.9', pid: 1 })
    else json(res, 401, { error: 'LOCAL_CREDENTIAL_REQUIRED' })
  })
  server.on('upgrade', (_req, socket) => { heard++; socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy() })
  await listen(server, 0)
  return { port: (server.address() as AddressInfo).port, heard: () => heard }
}

/** A daemon with its TCP port and, in [data], its socket, which answers in full. */
async function daemon(): Promise<{ data: string; port: number; tcpHeard: () => number }> {
  const data = folder()
  const tcp = await tcpPort()
  const wss = new WebSocketServer({ noServer: true })
  cleanup.push(() => { for (const client of wss.clients) client.terminate(); wss.close() })
  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      if ((JSON.parse(String(raw)) as { type?: string }).type === 'machine_select') ws.send(JSON.stringify({ type: 'connected' }))
    })
  })
  const socket = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-adapter-local'] !== '1') json(res, 403, { error: 'FORBIDDEN' })
      else if (req.method === 'GET' && req.url === '/api/status') json(res, 200, { connected: true, discoveryReady: true, machineId: 'm1', version: '9.9.9', pid: 1 })
      else if (req.method === 'POST' && req.url === '/api/revoke' && req.headers['content-type'] === 'application/json') json(res, 200, JSON.parse(Buffer.concat(chunks).toString('utf8')))
      else json(res, 404, { error: 'NOT_FOUND' })
    })
  })
  socket.on('upgrade', (req, stream, head) => {
    if (req.url === '/api/local-ws') wss.handleUpgrade(req, stream, head, (ws) => wss.emit('connection', ws, req))
    else stream.destroy()
  })
  await listen(socket, join(data, localSocketName(tcp.port)))
  return { data, port: tcp.port, tcpHeard: tcp.heard }
}

/** What [act] throws. */
function thrown(act: () => unknown): unknown {
  try { act() } catch (error) { return error }
  throw new Error('it did not throw')
}

describe.skipIf(process.platform === 'win32')('localDaemon: scripts reach their daemon over its socket (#4989)', () => {
  it('the scripts\' read today gets a status with no connected, and a 401 on the upgrade', async () => {
    const { port } = await daemon()
    const status = await (await fetch(`http://127.0.0.1:${port}/api/status`, { headers: { 'x-adapter-local': '1' } })).json() as Record<string, unknown>
    expect(status.credentialRequired).toBe(true)
    expect(status).not.toHaveProperty('connected')

    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/local-ws`)
    ws.on('error', () => {})
    const [, response] = await once(ws, 'unexpected-response') as [unknown, import('node:http').IncomingMessage]
    response.resume()
    expect(response.statusCode).toBe(401)
  })

  it('reads the whole status over the socket', async () => {
    const { data, port, tcpHeard } = await daemon()
    const status = await (await localDaemonFetch(data, port)(`http://127.0.0.1:${port}/api/status`)).json()
    expect(status).toMatchObject({ connected: true, discoveryReady: true })
    expect(tcpHeard()).toBe(0)
  })

  it('its POST reaches the daemon, past the CSRF gate, with the caller\'s headers', async () => {
    const { data, port } = await daemon()
    const api = localDaemonFetch(data, port)
    const url = `http://127.0.0.1:${port}/api/revoke`
    const body = JSON.stringify({ id: 'f1' })
    const type = 'application/json'
    const asked = [
      () => api(url, { method: 'POST', headers: { 'content-type': type }, body }),
      () => api(url, { method: 'POST', headers: [['content-type', type]], body }),
      () => api(url, { method: 'POST', headers: new Headers({ 'content-type': type }), body }),
      () => api(new Request(url, { method: 'POST', headers: { 'content-type': type }, body })),
    ]
    for (const ask of asked) {
      const answer = await ask()
      expect(answer.status).toBe(200)
      expect(await answer.json()).toEqual({ id: 'f1' })
    }
  })

  it('its WebSocket opens and takes the first frame', async () => {
    const { data, port, tcpHeard } = await daemon()
    const ws = openLocalDaemonWs(data, port)
    cleanup.push(() => ws.terminate())
    await once(ws, 'open')
    ws.send(JSON.stringify({ type: 'machine_select', machineId: 'm1' }))
    const [frame] = await once(ws, 'message') as [Buffer]
    expect(JSON.parse(String(frame))).toEqual({ type: 'connected' })
    expect(tcpHeard()).toBe(0)
  })

  it('a daemon on the port its record names is reached over the socket too', async () => {
    const { data, port, tcpHeard } = await daemon()
    writeDaemonRecord(data, port, port + 1)
    const status = await (await localDaemonFetch(data, port)(`http://127.0.0.1:${port + 1}/api/status`)).json()
    expect(status).toMatchObject({ connected: true, discoveryReady: true })
    expect(tcpHeard()).toBe(0)
  })

  it('other answers pass untouched', async () => {
    const { data, port } = await daemon()
    const answer = await localDaemonFetch(data, port)(`http://127.0.0.1:${port}/api/nothing`)
    expect(answer.status).toBe(404)
    expect(await answer.json()).toEqual({ error: 'NOT_FOUND' })
  })

  it('a data folder too long for a socket is refused at once, naming it', () => {
    const tooLong = (dataDir: string): string => {
      const path = join(dataDir, 'daemon-65535.sock')
      return `The data folder ${dataDir} is too long to hold the daemon's socket: ${path} would be ${Buffer.byteLength(path)} bytes; a socket path has room for 96. Give the daemon a shorter data folder.`
    }
    const long = join(folder(), 'a'.repeat(80))
    for (const make of [() => localDaemonFetch(long, 65535), () => openLocalDaemonWs(long, 65535)]) {
      const error = thrown(make)
      expect(error).toBeInstanceOf(LocalDaemonRefused)
      expect((error as Error).message).toBe(tooLong(long))
    }
    // Counted in bytes: 58 characters, 97 bytes.
    const multibyte = '/' + 'é'.repeat(39)
    expect(join(multibyte, 'daemon-65535.sock')).toHaveLength(58)
    const error = thrown(() => localDaemonFetch(multibyte, 65535))
    expect(error).toBeInstanceOf(LocalDaemonRefused)
    expect((error as Error).message).toBe(tooLong(multibyte))
  })

  it('an answer over TCP is refused and never retried', async () => {
    const { data, port } = await daemon()
    const tcpOnly = await tcpPort()
    const said = `The daemon on port ${tcpOnly.port} answered over TCP, where it wants its local credential: it was not reached over its socket in ${data}. Pass the data folder and configured port the daemon was started with.`
    const api = localDaemonFetch(data, port)
    for (const path of ['/api/status', '/api/harness-shares']) {
      const error = await api(`http://127.0.0.1:${tcpOnly.port}${path}`).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(LocalDaemonRefused)
      expect((error as Error).message).toBe(said)
    }
    expect(tcpOnly.heard()).toBe(2)
  })

  it('a daemon still starting fails as fetch does, and the wait goes on', async () => {
    const data = folder(), port = 65535
    const error = await localDaemonFetch(data, port)(`http://127.0.0.1:${port}/api/status`).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TypeError)
    expect(error).not.toBeInstanceOf(LocalDaemonRefused)
    expect(notYet(error)).toBe(false)
    expect(() => notYet(new LocalDaemonRefused('x'))).toThrow('x')
  })
})

describe('localDaemon on Windows', () => {
  it('Windows adds no folder check', () => {
    expect(() => localDaemonFetch(join('/tmp', 'a'.repeat(120)), 65535, 'win32')).not.toThrow()
  })
})
