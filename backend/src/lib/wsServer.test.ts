import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { createWss, drainServers, KEEP_ALIVE_MS, RELEASE_UPGRADE_SLOT, type SlotSocket } from './wsServer.js'

describe('createWss upgrade-slot release', () => {
  const release = vi.fn()
  const accepted = vi.fn()
  let server: http.Server
  let port: number
  let hook = true

  beforeEach(async () => {
    release.mockReset()
    accepted.mockReset()
    hook = true
    const wss = createWss(1024)
    server = http.createServer().on('upgrade', (req, socket, head) => {
      if (hook) (socket as SlotSocket)[RELEASE_UPGRADE_SLOT] = release
      wss.handleUpgrade(req, socket, head, (ws) => { accepted(release.mock.calls.length); ws.close(1000) })
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    port = (server.address() as net.AddressInfo).port
  })
  afterEach(async () => { await new Promise((resolve) => { server.close(resolve) }) })

  it('releases once, when the handshake completes', async () => {
    await once(new WebSocket(`ws://127.0.0.1:${port}/`), 'close')
    expect(accepted.mock.calls).toEqual([[1]]) // released by the time its handler has the socket
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('accepts a socket that carries no release (the app proxy)', async () => {
    hook = false
    const [code] = await once(new WebSocket(`ws://127.0.0.1:${port}/`), 'close')
    expect(code).toBe(1000)
    expect(accepted).toHaveBeenCalledTimes(1)
  })

  it('leaves a refused handshake to its socket\'s close', async () => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
    })
    const [answer] = await once(socket, 'data')
    expect(String(answer)).toMatch(/^HTTP\/1\.1 400 /)
    await once(socket.resume(), 'close')
    expect(accepted).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
  })
})

describe('drainServers', () => {
  it('ends the connection of a request each server answered while it closes, however long idle ones are kept', async () => {
    const closing = await Promise.all([1, 2].map(async () => {
      let answer = (): void => {}
      let server!: http.Server
      const asked = new Promise<void>((resolve) => {
        server = http.createServer((_req, res) => { answer = () => res.end('ok'); resolve() })
      })
      server.keepAliveTimeout = KEEP_ALIVE_MS
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      const client = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1')
      const answered = new Promise((resolve) => { client.once('data', resolve) })
      const ended = new Promise((resolve) => { client.once('close', resolve) })
      client.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n')
      await asked
      const closed = new Promise((resolve) => { server.close(resolve) })
      answer()
      await answered
      return { server, over: Promise.all([closed, ended]) }
    }))
    await drainServers(closing.map(({ server }) => server), 0)
    await Promise.all(closing.map(({ over }) => over))
  })
})
