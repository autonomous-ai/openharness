/**
 * A TURN server of our own, for tests: UDP on loopback, long-term credentials that END.
 *
 * What the real one (Cloudflare's) does at a credential's end is the whole of #6191: the allocation made with it
 * is gone, every request signed with it is answered 401, and the link through it carries nothing more. This
 * server does the same at `endsAt`, and `stop()` is the service going away altogether.
 *
 * Nothing is really relayed to the network. Every allocation is given a made-up public relayed address
 * (203.0.113.1, TEST-NET-3, and a port of its own), and what one client sends to another's relayed address is
 * handed straight to that client, as a TURN server relaying between two of its own allocations would. A public
 * address because the peers drop a relay pair whose far end no TURN server on the internet could reach
 * (terminalP2p.ts `relayCanReach`), which is every address a loopback relay could honestly give.
 */
import { createHash } from 'node:crypto'
import { createSocket, type RemoteInfo, type Socket } from 'node:dgram'
import { classes, Message, methods, parseMessage } from 'werift'

const REALM = 'fake-turn'
const NONCE = 'fake-turn-nonce'
const RELAYED_HOST = '203.0.113.1'
type Address = readonly [string, number]

interface Allocation {
  client: RemoteInfo
  username: string
  relayPort: number
  /** channel number -> the peer's relayed port, and back. */
  channels: Map<number, number>
  channelOf: Map<number, number>
}

export interface FakeTurnCredential { username: string; credential: string }

export class FakeTurn {
  private readonly credentials = new Map<string, { password: string; endsAt: number }>()
  private readonly allocations = new Map<string, Allocation>()
  private readonly byRelayPort = new Map<number, Allocation>()
  private readonly held = new Set<string>()
  private nextRelayPort = 50_000
  private minted = 0
  /** Requests answered 401 because their credential had ended or was never ours. */
  refused = 0
  /** Allocations made, over the server's life. */
  allocated = 0
  /** How long the peers' data is on its way through the server: none, unless a test says so. */
  delayMs = 0
  /** Bytes of the peers' data handed from one allocation to another. */
  relayedBytes = 0

  private constructor(private readonly socket: Socket, readonly port: number) {
    socket.on('message', (data, from) => {
      try { this.receive(data, from) } catch { /* a datagram that is not TURN is dropped, as a server drops it */ }
    })
  }

  static async start(): Promise<FakeTurn> {
    const socket = createSocket('udp4')
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject)
      socket.bind(0, '127.0.0.1', () => resolve())
    })
    return new FakeTurn(socket, socket.address().port)
  }

  get url(): string { return `turn:127.0.0.1:${this.port}?transport=udp` }

  /** A new credential, good for `lifeMs` from now. */
  mint(lifeMs: number): FakeTurnCredential {
    const username = `user-${++this.minted}`
    const credential = `secret-${this.minted}-${createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 12)}`
    this.credentials.set(username, { password: credential, endsAt: Date.now() + lifeMs })
    return { username, credential }
  }

  /** Ends a credential now, and with it what was allocated on it. */
  end(username: string): void {
    const known = this.credentials.get(username)
    if (known) known.endsAt = 0
    this.sweep()
  }

  /** From now on nothing is carried to or from this credential's allocations: what is sent is on its way for good. */
  hold(username: string): void { this.held.add(username) }

  get liveAllocations(): number { this.sweep(); return this.allocations.size }

  /** The service is gone: nothing is answered, nothing is carried. */
  async stop(): Promise<void> {
    this.allocations.clear()
    this.byRelayPort.clear()
    await new Promise<void>((resolve) => { try { this.socket.close(() => resolve()) } catch { resolve() } })
  }

  private good(username: string): string | null {
    const known = this.credentials.get(username)
    return known && Date.now() < known.endsAt ? known.password : null
  }

  private sweep(): void {
    for (const [key, allocation] of this.allocations) {
      if (this.good(allocation.username) !== null) continue
      this.allocations.delete(key)
      this.byRelayPort.delete(allocation.relayPort)
    }
  }

  private send(bytes: Buffer, to: RemoteInfo): void {
    try { this.socket.send(bytes, to.port, to.address) } catch { /* closed under a late datagram */ }
  }

  /** One client's data for a peer's relayed address: handed to the allocation that owns that address. */
  private relay(from: Allocation, peerPort: number, data: Buffer): void {
    const to = this.byRelayPort.get(peerPort)
    if (!to || this.held.has(from.username) || this.held.has(to.username)) return
    this.relayedBytes += data.length
    const channel = to.channelOf.get(from.relayPort)
    if (channel !== undefined) {
      const header = Buffer.alloc(4)
      header.writeUInt16BE(channel, 0)
      header.writeUInt16BE(data.length, 2)
      const bytes = Buffer.concat([header, data])
      if (this.delayMs > 0) setTimeout(() => this.send(bytes, to.client), this.delayMs)
      else this.send(bytes, to.client)
      return
    }
    const indication = new Message(methods.DATA, classes.INDICATION)
      .setAttribute('XOR-PEER-ADDRESS', [RELAYED_HOST, from.relayPort] as unknown as Address)
      .setAttribute('DATA', data)
    this.send(indication.bytes, to.client)
  }

  private receive(data: Buffer, from: RemoteInfo): void {
    this.sweep()
    const key = `${from.address}:${from.port}`
    const allocation = this.allocations.get(key)
    // ChannelData: two bits 01, a channel number, a length.
    if (data.length >= 4 && (data[0]! & 0xc0) === 0x40) {
      const peerPort = allocation?.channels.get(data.readUInt16BE(0))
      if (allocation && peerPort !== undefined) this.relay(allocation, peerPort, data.subarray(4, 4 + data.readUInt16BE(2)))
      return
    }
    const message = parseMessage(data)
    if (!message) return
    if (message.messageClass === classes.INDICATION) {
      if (message.messageMethod !== methods.SEND || !allocation) return
      const peer = message.getAttributeValue('XOR-PEER-ADDRESS') as Address | undefined
      const payload = message.getAttributeValue('DATA') as Buffer | undefined
      if (peer && payload) this.relay(allocation, peer[1], payload)
      return
    }
    if (message.messageClass !== classes.REQUEST) return
    const answer = (cls: classes): Message => new Message(message.messageMethod, cls, message.transactionId)
    if (message.messageMethod === methods.BINDING) {
      this.send(answer(classes.RESPONSE).setAttribute('XOR-MAPPED-ADDRESS', [from.address, from.port] as unknown as Address).bytes, from)
      return
    }
    // The long-term credential: a request with none, with one that has ended or with a wrong signature is
    // answered 401 with the realm and a nonce, unsigned, as the real service answers it.
    const username = message.getAttributeValue('USERNAME') as string | undefined
    const password = username ? this.good(username) : null
    const integrityKey = password === null ? null : createHash('md5').update(`${username}:${REALM}:${password}`).digest()
    if (!integrityKey || !parseMessage(data, integrityKey)) {
      if (username) this.refused++
      this.send(answer(classes.ERROR)
        .setAttribute('ERROR-CODE', [401, 'Unauthorized'] as unknown as Address)
        .setAttribute('REALM', REALM)
        .setAttribute('NONCE', Buffer.from(NONCE)).bytes, from)
      return
    }
    const ok = (fill: (response: Message) => Message = (response) => response): void => {
      this.send(fill(answer(classes.RESPONSE)).addMessageIntegrity(integrityKey).addFingerprint().bytes, from)
    }
    const lifetime = Math.min(Number(message.getAttributeValue('LIFETIME') ?? 600), 600)
    if (message.messageMethod === methods.ALLOCATE) {
      let made = allocation
      if (!made) {
        made = { client: from, username: username!, relayPort: this.nextRelayPort++, channels: new Map(), channelOf: new Map() }
        this.allocations.set(key, made)
        this.byRelayPort.set(made.relayPort, made)
        this.allocated++
      }
      const relayPort = made.relayPort
      ok((response) => response
        .setAttribute('XOR-RELAYED-ADDRESS', [RELAYED_HOST, relayPort] as unknown as Address)
        .setAttribute('XOR-MAPPED-ADDRESS', [from.address, from.port] as unknown as Address)
        .setAttribute('LIFETIME', lifetime))
      return
    }
    if (!allocation) {
      this.send(answer(classes.ERROR).setAttribute('ERROR-CODE', [437, 'Allocation Mismatch'] as unknown as Address)
        .addMessageIntegrity(integrityKey).addFingerprint().bytes, from)
      return
    }
    if (message.messageMethod === methods.REFRESH) {
      if (lifetime === 0) { this.allocations.delete(key); this.byRelayPort.delete(allocation.relayPort) }
      ok((response) => response.setAttribute('LIFETIME', lifetime))
    } else if (message.messageMethod === methods.CREATE_PERMISSION) {
      ok()
    } else if (message.messageMethod === methods.CHANNEL_BIND) {
      const channel = message.getAttributeValue('CHANNEL-NUMBER') as number | undefined
      const peer = message.getAttributeValue('XOR-PEER-ADDRESS') as Address | undefined
      if (channel !== undefined && peer) { allocation.channels.set(channel, peer[1]); allocation.channelOf.set(peer[1], channel) }
      ok()
    }
  }
}
