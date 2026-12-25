/**
 * The backend as a service process reaches it, all on this computer: by a made-up name the test's own system lookup
 * finds or not, over TLS with certificates made here (no openssl: not every machine has one). Nothing asks the real
 * resolver, and nothing leaves 127.0.0.1.
 */
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import dns, { type LookupAddress } from 'node:dns'
import { createServer, type Server } from 'node:https'
import { isIP, type AddressInfo, type Socket } from 'node:net'
import tls from 'node:tls'
import { WebSocketServer } from 'ws'
import { env } from '../config/env.js'
import { startServiceProcess } from '../serviceProcess.js'

export const BACKEND = 'backend.test'
export const LOOPBACK: LookupAddress = { address: '127.0.0.1', family: 4 }

export interface Certificate { key: string; cert: string }

/** One DER value: its tag, its length, its content. */
function der(tag: number, ...parts: Array<Buffer | string>): Buffer {
  const body = Buffer.concat(parts.map((part) => typeof part === 'string' ? Buffer.from(part, 'hex') : part))
  const length = body.length < 0x80 ? [body.length] : body.length < 0x100 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}

/** A certificate for [host] that signs itself, valid from 2020 to the end of 2049 whatever the test's clock says. */
export function certificateFor(host: string): Certificate {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const ecdsaWithSha256 = der(0x30, '06082a8648ce3d040302')
  const name = der(0x30, der(0x31, der(0x30, '0603550403', der(0x0c, Buffer.from(host)))))
  const subjectAltName = der(0x30, '0603551d11', der(0x04, der(0x30, der(0x82, Buffer.from(host)))))
  const content = der(0x30,
    der(0xa0, '020102'), der(0x02, '01', randomBytes(8)), ecdsaWithSha256, name,
    der(0x30, der(0x17, Buffer.from('200101000000Z')), der(0x17, Buffer.from('491231235959Z'))), name,
    publicKey.export({ type: 'spki', format: 'der' }), der(0xa3, der(0x30, subjectAltName)))
  const signed = der(0x30, content, ecdsaWithSha256, der(0x03, '00', sign('sha256', content, privateKey)))
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${signed.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`,
  }
}

/** This process trusts [certificates] beside its own list, until what this returns is called. */
export function trust(...certificates: Certificate[]): () => void {
  const own = tls.getCACertificates('default')
  tls.setDefaultCACertificates([...own, ...certificates.map(({ cert }) => cert)])
  return () => tls.setDefaultCACertificates(own)
}

type Answer = (error: Error | null, address?: string | LookupAddress[], family?: number) => void

/** The system's lookup: what each made-up name answers now, a list or the code it fails with, and what was asked. */
export class SystemLookup {
  readonly names = new Map<string, LookupAddress[] | string>()
  readonly asked: Array<{ name: string; at: number }> = []
  /** Every failure it answered, as the object it was. */
  readonly failures: Error[] = []
  private readonly own = dns.lookup

  /** In place of the system's own, and of anything a test before put over it. */
  use(): this {
    dns.lookup = ((name: string, ...rest: unknown[]) => {
      // An address is its own answer: a server's listen asks for its own, and nothing goes out for one.
      if (isIP(name)) return (this.own as (name: string, ...rest: unknown[]) => unknown)(name, ...rest)
      const answer = rest.pop() as Answer
      const options = typeof rest[0] === 'object' && rest[0] !== null ? rest[0] as { all?: boolean; family?: number } : { family: rest[0] as number }
      this.asked.push({ name, at: Date.now() })
      const known = this.names.get(name) ?? 'ENOTFOUND'
      if (typeof known === 'string') {
        const failure = Object.assign(new Error(`getaddrinfo ${known} ${name}`), { code: known, syscall: 'getaddrinfo', hostname: name })
        this.failures.push(failure)
        return setImmediate(answer, failure)
      }
      const found = known.filter(({ family }) => !options.family || family === options.family)
      return options.all ? setImmediate(answer, null, found) : setImmediate(answer, null, found[0].address, found[0].family)
    }) as unknown as typeof dns.lookup
    return this
  }

  restore(): void { dns.lookup = this.own }
}

/** The backend itself: every request it got, each TLS name asked for, and a network that can be cut before its door. */
export interface FakeBackend {
  port: number
  server: Server
  sockets: WebSocketServer
  /** Paths of the requests and upgrades that reached it, in order. */
  reached: string[]
  /** The host name each full TLS hello asked for, one whose certificate was then refused too. A resumed one is not here. */
  hellos: string[]
  /** What a request is answered with; a renewed sign-in when unset. */
  answer: { status: number; body: unknown }
  /** Off: open connections end, and a new one is cut before TLS, as on a computer with no network. */
  network(on: boolean): void
  /** The line away: a new connection is taken and never answered, until `back`. `taken`: how many were. */
  silent(): { taken(): number; back(): void }
  /** Ends every open connection; a new one is taken. */
  cut(): void
  close(): Promise<void>
}

export async function fakeBackend(certificate: Certificate): Promise<FakeBackend> {
  let on = true
  const sockets = new WebSocketServer({ noServer: true })
  const heard = (name: string, done: (error: null) => void): void => { backend.hellos.push(name); done(null) }
  const server = createServer({ ...certificate, SNICallback: heard }, (request, response) => {
    backend.reached.push(request.url!)
    request.resume()
    // One connection for each request, so each asks the system for the name again.
    response.writeHead(backend.answer.status, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify(backend.answer.body))
  })
  server.on('connection', (socket) => { if (!on) socket.destroy() })
  server.on('upgrade', (request, socket, head) => {
    backend.reached.push(request.url!.split('?')[0])
    sockets.handleUpgrade(request, socket, head, (ws) => sockets.emit('connection', ws, request))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const cut = (): void => { for (const ws of sockets.clients) ws.terminate(); server.closeAllConnections() }
  const backend: FakeBackend = {
    port: (server.address() as AddressInfo).port, server, sockets, reached: [], hellos: [],
    answer: { status: 200, body: { success: true, data: { token: 'renewed', expiresIn: 3_600 } } },
    network: (now) => { on = now; if (!now) cut() }, cut,
    silent: () => {
      let taken = 0
      const heard = server.listeners('connection') as Array<(socket: Socket) => void>
      server.removeAllListeners('connection')
      server.on('connection', (socket) => { taken++; socket.on('error', () => {}).on('end', () => socket.destroy()).resume() })
      return { taken: () => taken, back: () => { server.removeAllListeners('connection'); for (const listener of heard) server.on('connection', listener) } }
    },
    close: () => new Promise((resolve) => { cut(); server.close(() => resolve()) }),
  }
  return backend
}

/** Starts the process that runs [service] as the master does, with a service that does nothing, against [url]. What it
 *  returns stops it. */
export async function startProcessOf(service: string, url: string): Promise<() => void | Promise<void>> {
  env.BACKEND_WS_URL = url
  const started = await startServiceProcess(service, {
    runners: new Map([[service, async () => () => ({ stop: () => {} })]]),
    host: () => ({ add: () => {}, leave: () => {} }),
    fatal: () => {},
    exit: (code) => { throw new Error(`exit ${code}`) },
  })
  return started.stop
}
