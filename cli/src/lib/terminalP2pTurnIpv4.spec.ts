import dgram from 'node:dgram'
import dns from 'node:dns'
import net, { type AddressInfo } from 'node:net'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { TerminalP2pInitiator, TerminalP2pResponderPool, type TerminalP2pSignal } from './terminalP2p.js'

/**
 * On a network with IPv6 a TURN server's name resolves to IPv6 first, and the peer library asked it there from an
 * IPv4 socket: no answer, 6.35 s, then TCP (#6338). `localhost` stands for that name: IPv4 when asked for, IPv6 when not.
 */
const MAGIC = 0x2112a442
const QUICK_MS = 3_000

/** The success of a STUN binding or an Allocate: relayed and mapped address 203.0.113.7:4000, ten minutes. */
function success(request: Buffer): Buffer {
  const address = Buffer.alloc(8)
  address.writeUInt8(1, 1)
  address.writeUInt16BE(4000 ^ (MAGIC >>> 16), 2)
  address.writeUInt32BE((0xcb007107 ^ MAGIC) >>> 0, 4)
  const attribute = (type: number, value: Buffer): Buffer => {
    const head = Buffer.alloc(4)
    head.writeUInt16BE(type, 0)
    head.writeUInt16BE(value.length, 2)
    return Buffer.concat([head, value])
  }
  const lifetime = Buffer.alloc(4)
  lifetime.writeUInt32BE(600)
  const body = Buffer.concat([attribute(0x16, address), attribute(0x20, address), attribute(0x0d, lifetime)])
  const head = Buffer.from(request.subarray(0, 20))
  head.writeUInt16BE(request.readUInt16BE(0) | 0x0100, 0)
  head.writeUInt16BE(body.length, 2)
  return Buffer.concat([head, body])
}

const closing: Array<() => Promise<unknown> | void> = []

interface Server {
  turn: { urls: string[]; username: string; credential: string }
  /** The ways TURN was asked. */
  asked: string[]
  stun: () => Promise<{ urls: string[]; udpReachable: boolean }>
}

/** A STUN and TURN server on this computer, UDP and TCP on one port. `udp: false` leaves TURN over UDP unanswered. */
async function turnServer(opts: { udp: boolean }): Promise<Server> {
  const asked: string[] = []
  const tcp = net.createServer((socket) => {
    socket.on('error', () => {})
    socket.on('data', (data) => { asked.push('tcp'); socket.write(success(data)) })
    closing.push(() => { socket.destroy() })
  })
  await new Promise<void>((resolve) => tcp.listen(0, resolve))
  const { port } = tcp.address() as AddressInfo
  const udp = dgram.createSocket('udp4')
  udp.on('message', (data, from) => {
    const binding = data.readUInt16BE(0) === 1
    if (!binding) asked.push('udp')
    if (binding || opts.udp) udp.send(success(data), from.port, from.address)
  })
  await new Promise<void>((resolve, reject) => {
    udp.once('error', reject)
    udp.bind(port, '127.0.0.1', resolve)
  })
  closing.push(() => { udp.close(); tcp.close() })
  return {
    turn: { urls: [`turn:localhost:${port}?transport=udp`, `turn:localhost:${port}?transport=tcp`], username: 'user', credential: 'secret' },
    asked,
    stun: async () => ({ urls: [`stun:127.0.0.1:${port}`], udpReachable: true }),
  }
}

/** The peer library's own lookup names no family: on a network with IPv6 it gets the IPv6 address. */
function ipv6First(): void {
  const real = dns.promises.lookup
  vi.spyOn(dns.promises, 'lookup').mockImplementation((async (host: string, options: { family?: number }) =>
    host === 'localhost' && !options?.family ? { address: '::1', family: 6 } : real(host, options as never)) as never)
}

async function offer({ turn, stun }: Pick<Server, 'stun'> & { turn: object }, deps: object = {}): Promise<{ sdp: string; ms: number; steps: string[] }> {
  const steps: string[] = []
  const startedAt = performance.now()
  const signal = await new Promise<TerminalP2pSignal>((resolve) => {
    const initiator = new TerminalP2pInitiator({
      policy: { enabled: true, protocolVersion: 1, stunUrls: [], openWaitMs: 1_500, turn } as never,
      selectStunUrls: stun,
      sendSignal: (type, payload) => { if (type === 'p2p_offer') resolve(payload) },
      onData: () => {},
      onStep: (step) => { steps.push(step) },
      ...deps,
    })
    closing.push(() => initiator.stop('test_complete', false))
    initiator.start()
  })
  return { sdp: signal.sdp!, ms: performance.now() - startedAt, steps }
}

// Its first load is not a gather's time.
beforeAll(async () => { await import('werift') })

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) await close()
  vi.restoreAllMocks()
})

describe('a TURN server whose name resolves to IPv6 first', () => {
  it('gives the offer its relay address over UDP at once, and the log its time', async () => {
    ipv6First()
    const server = await turnServer({ udp: true })
    const { sdp, ms, steps } = await offer(server)
    expect(sdp).toContain('typ relay')
    expect(ms).toBeLessThan(QUICK_MS)
    expect(new Set(server.asked)).toEqual(new Set(['udp']))
    expect(steps.find((step) => step.startsWith('gathered'))).toMatch(/^gathered \(local \d+ms, STUN \d+ms, TURN \d+ms\)$/)
  }, 20_000)

  it('gives the answer its relay address as fast, and its line names each step', async () => {
    ipv6First()
    const server = await turnServer({ udp: true })
    const plain = await offer({ stun: server.stun, turn: { urls: [] } })
    const line = vi.spyOn(console, 'log').mockImplementation(() => {})
    const startedAt = performance.now()
    const sdp = await new Promise<string>((resolve) => {
      const responder = new TerminalP2pResponderPool({
        selectStunUrls: server.stun,
        sendSignal: (_id, type, payload) => { if (type === 'p2p_answer') resolve(payload.sdp!) },
        onData: () => {},
      })
      closing.push(() => responder.stop())
      void responder.handleSignal('source-1', 'p2p_offer', {
        sessionId: '11111111-1111-4111-8111-111111111111', protocolVersion: 1, sdp: plain.sdp, stunUrls: [], turn: server.turn,
      })
    })
    expect(sdp).toContain('typ relay')
    expect(performance.now() - startedAt).toBeLessThan(QUICK_MS)
    expect(new Set(server.asked)).toEqual(new Set(['udp']))
    await vi.waitFor(() => expect(line.mock.calls.flat().join('\n')).toMatch(/answered \+\d+ms .*local \d+ms, STUN \d+ms, TURN \d+ms/))
  }, 20_000)

  it('is asked over TCP by its name at once on a computer with no IPv4 path', async () => {
    const server = await turnServer({ udp: true })
    const { sdp, ms } = await offer(server, { turnIpv4: async () => null })
    expect(sdp).toContain('typ relay')
    expect(ms).toBeLessThan(QUICK_MS)
    expect(new Set(server.asked)).toEqual(new Set(['tcp']))
  }, 20_000)

  it('is still asked over TCP when an IPv4 network lets no UDP through to it', async () => {
    ipv6First()
    const server = await turnServer({ udp: false })
    const { sdp } = await offer(server)
    expect(sdp).toContain('typ relay')
    expect(new Set(server.asked)).toEqual(new Set(['udp', 'tcp']))
  }, 20_000)
})
