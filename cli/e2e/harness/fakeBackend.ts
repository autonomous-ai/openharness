/**
 * The Harness backend, faked on 127.0.0.1, for a fleet of isolated daemons signed in to one account:
 * enough of its control plane and relay for two machines to find and reach each other, and nothing
 * that leaves this machine.
 *
 * - `GET /api/machines`: the account's machines, each `running` or `offline` as the test says.
 * - `GET /api/agent-messages`: the account's tabs and who is in each, as the test sets them.
 * - `PATCH /api/agent-messages/tabs/:id`: one tab's old Agent Messages flag turned, as an older window turns it
 *   through its daemon; no daemon reads it now (the account's experiment decides).
 * - `GET /api/desk` and `POST /api/desk/ops`: the account's desk as the test sets it (`desk`). A write takes `pane.add`
 *   alone, applied as the real one applies it (backend lib/desk.ts): an unknown tab, a pane already there or a full tab
 *   changes nothing. Null, both are a 404.
 * - `GET`/`PATCH /api/experimental-settings`: the account's experiments, every one off until turned on, as the test
 *   or a daemon turns them; a change is `desk_changed` to every node, as the real backend publishes it.
 * - `/api/adapter-ws`: each daemon's own socket, as the node of its machine. Frames for it arrive as
 *   `{t:'down', connId, frame}`; what it sends comes back as `{t:'up', targetConnId?, commanderEligible?, frame}`.
 * - `/api/device-ws`: a daemon's lane to its owner's other machines, as a device holding a commander
 *   on every machine of the account (`multi_machine`). A frame tagged with a machine id goes down to
 *   that machine's node, an untagged one to the machine selected; a reply to that commander comes back
 *   up tagged with the machine it is from, which is how the device knows which session opens it. It is
 *   sent the account's machines as it opens, as the real one's connect-time list.
 * - The account's dials (#5597, backend lib/deviceWs.ts): a CLI hello's `dials` (0 to 16, anything else 1) is that
 *   computer's while its socket is open, and an owner row of `GET /api/machines` and every row of a `machines_status`
 *   list say `dial` while one of its sockets says more than 0. `lane=send` is the send-only lane: it says no dial, is
 *   no commander a node counts and hears only what is addressed to it. `oldBackend` is a backend from before them:
 *   no `dial`, `dials` and `lane` ignored.
 * - Who read what: each computer's `GET /api/machines`, the `machines_status` lists its sockets were sent and the
 *   send-only lanes it asked for (`machineReads`, `listsSent`, `sendLaneAsks`), and a computer cut off (`cutOff`) as one
 *   that went away.
 *
 * - `/api/web-ws`: a phone's (or a browser's) socket, as the real hub's web clients: it starts with
 *   `connected {userId}`, `machine_select` binds it to one machine (`connected {machineId}`, then that
 *   machine's `node_status`), and from then on what it sends goes down to the machine's node under its
 *   own connection id. A broadcast from the node reaches every web client of that machine unless it is
 *   `webEligible: false`; a frame targeted at a connection reaches that one only. A daemon's background relay
 *   (`machine_select { relayIsolation: true }`) hears no broadcast, only what is targeted at it. A web client leaving
 *   is `__client_disconnected` to the node, and the node coming and going is `node_status {online}` to
 *   the machine's web clients, as the real backend's node role publishes them.
 *
 * Like the real relay it is blind: the machines seal everything between them end to end, and a frame
 * for a machine whose node is not connected is simply never answered, as the real hub's would not be.
 * - `POST /api/voice/stt`: what `speech` says, for any upload, once a test sets it.
 * - `PUT`/`DELETE /api/harness-links/:id` and `/api/harness-shares/:id`: Share publishing a link or an
 *   invitation, answered 200; what a node sends to one of Share's observers (`observer:` connections) is
 *   kept in `targeted`, so a test can open what Share sealed for it.
 * - Machines of more than one account (`FakeMachine.account`, `email`), and a whole machine shared across
 *   them as the real backend does it (backend routes/machineShares.ts, lib/machineAccess.ts):
 *   `GET`/`PUT /api/machines/:id/share`, `GET /api/machine-shares`, `POST`/`DELETE /api/machine-shares/:id/add`,
 *   `sharedMachines` beside each account's own in `GET /api/machines`, and `machine_select` on the web socket
 *   allowed for a machine shared with the account. A change is `machines_changed` to the nodes it concerns,
 *   and a web socket on a machine no longer shared with its account is closed (4403).
 *
 * - The account's device key log, once a test turns it on (`enableDeviceLog`), as the real backend keeps
 *   it (backend lib/deviceKeyLog.ts): `GET /api/device-keys?since=`, a machine's `devlog_append` over its
 *   own socket (its own key only), and `device_keys_changed` to every node after each change. Beside it,
 *   the acknowledgements ("It's mine", lib/e2ee/deviceAck.ts): `GET`/`POST /api/device-keys/acks`,
 *   checked as the real one checks them — or, with `deviceAcks` off, a backend from before them (404).
 *   Off, every one of these is a 404, as before.
 *
 * Everything else is answered 404. Requests are recorded in `seen`, so a test can say what was asked.
 *
 * And it can misbehave, as a relay under stress does: every socket dropped at once, down for a while,
 * restarted on the same port, seconds of latency on what it relays, garbage or an old sealed frame
 * injected towards a machine or a phone. What each web client sent is kept, sealed, so a test can
 * replay it; so is what reached each one.
 */
import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import { decodeTerminalHop, encodeTerminalHop, parseTerminalBinaryEnvelope, TerminalHopDirection } from '../../src/lib/terminalBinary.js'
import { checkDevAck } from '../../src/lib/e2ee/deviceAck.js'
import { DESK_MAX_PANES } from '../../src/agentClient/deskTab.js'
import { applyDevLogEntries, DevLogError, emptyDevLogState, type DevLogEntry, type DevLogHead, type DevLogState } from '../../src/lib/e2ee/deviceLog.js'
import type { ChiefTrainer } from './chiefTrainer.js'

/** The account every machine and phone of a fake backend belongs to, as its device key log names it. */
export const FAKE_ACCOUNT = 'e2e-user'

export interface FakeMachine {
  machineId: string
  computerId: string
  name: string
  /** The access token this machine's daemon signs in with. */
  token: string
  /** The account it is on, FAKE_ACCOUNT unless a test says, and that account's address. */
  account?: string
  email?: string
  /** Its E2EE identity, as its account's device key log would name it: what sharing hands the other side. */
  pub?: string
}

/** One tab of the account's desk, as `GET /api/desk` serves it. */
export interface FakeDeskTab { id: string; name: string; nameIsCustom?: boolean; panes: Array<{ machineId: string; agentId: string }> }
type PaneAdd = { op: 'pane.add'; tabId: string; machineId: string; agentId: string }
const isPaneAdd = (value: unknown): value is PaneAdd => {
  const op = value as Partial<Record<keyof PaneAdd, unknown>> | null
  return op?.op === 'pane.add' && typeof op.tabId === 'string' && typeof op.machineId === 'string' && typeof op.agentId === 'string'
}

/** A whole machine its owner shares (backend `MachineShare`): addresses, and the owner's domain when on. */
interface FakeShare { emails: string[]; domain: string | null }

const accountOf = (machine: FakeMachine): string => machine.account ?? FAKE_ACCOUNT
const emailOf = (machine: FakeMachine): string => machine.email ?? `${accountOf(machine)}@example.com`
const domainOf = (email: string): string => email.slice(email.lastIndexOf('@') + 1)

type Frame = { type?: string; machineId?: string; agentId?: string; payload?: Record<string, unknown>; [key: string]: unknown }

/** One web socket (a phone, a browser): bound to at most one machine at a time, under one connection id. */
interface WebClient {
  ws: WebSocket
  connId: string
  machineId: string | null
  /** Who opened it: a machine's daemon (its account's), or a phone of FAKE_ACCOUNT. */
  by: FakeMachine
  /** A daemon's background relay (`machine_select { relayIsolation: true }`): as the real hub, it hears only the frames
   *  addressed to it and is no app (backend lib/registry.ts `relayIsolated`). */
  isolated?: boolean
}

/** One device socket: a commander on every machine of the account, one connection id per machine. */
interface Device {
  ws: WebSocket
  selected: string
  conns: Map<string, string>
  /** The computer whose daemon opened it. */
  by: FakeMachine
  /** `lane=send`: no commander, no dial, and nothing but what is addressed to it. */
  sendOnly: boolean
  /** What its last CLI hello said of its dials; null before one. */
  dials: number | null
}

export interface FakeBackendOptions {
  /** A backend from before #5597: rows carry no `dial`, and a hello's `dials` and `lane=send` are ignored. */
  oldBackend?: boolean
}

/** The dials a CLI's hello says, as the real backend reads them (deviceWs.ts helloDials): 0 to 16, else 1, as an older
 *  CLI's open socket is a dial. */
const helloDials = (dials: unknown): number => typeof dials === 'number' && Number.isInteger(dials) && dials >= 0 && dials <= 16 ? dials : 1

const json = (value: unknown): string => JSON.stringify(value)
/** The shape of what a computer's Chief is given to ask its model with. */
const CHIEF_TOKEN = `hnc_${'c'.repeat(43)}`
const bytes = (raw: RawData): Uint8Array => new Uint8Array(Array.isArray(raw) ? Buffer.concat(raw) : raw instanceof ArrayBuffer ? raw : Buffer.from(raw))

/** From here on a number in a sound is that of a text, and not of a word. */
const TEXT = 0x4000

export class FakeBackend {
  /** `POST /api/auth/refresh`: each refresh token the backend takes, and what it renews to. Each is taken once, as the
   *  real one rotates them; one it does not know is a 401 `REFRESH_TOKEN_INVALID`. */
  readonly renewals = new Map<string, { token: string; refreshToken?: string; expiresIn?: number }>()
  /** What `GET /api/auth/me` answers: the signed-in person; null, a 404 as before. */
  me: { id: string; email: string } | null = null
  /** Opt-in fixture: older scenarios keep the endpoint absent, as on an older backend. `answeredAt`: when the last
   *  report was taken and answered. */
  productUsage: { enabled: boolean; revision: number; reports: Record<string, unknown>[]; stallReports?: boolean; busySeconds?: number; answeredAt?: number } | null = null
  /** The paths answered with what reached the backend: its method, path and query, content type and body as sent. For
   *  tests of what the daemon forwards, after the sign-in is checked. */
  echo: RegExp | null = null
  /** What `POST /api/voice/stt` hears in any upload, as the real route answers it (backend routes/voice.ts); null, a 404 as
   *  before. Speech to text runs only on production, so a test that speaks to a dial hears it here. */
  speech: string | null = null
  /** How long it takes to make them out. */
  speechMs = 0
  /** `/api/voice-stream-ws`, where a recording is made out as it is spoken (backend lib/voiceStreamWs.ts): the words of a stretch of
   *  sound [wordMs] after it, sure once it was still for a third of a second, and all of them [finalMs] after the end. It hears
   *  `speech`, a part of it in each stretch where that has ` … ` between them. Null, a 404: the upload hears all of it. */
  speechStream: { wordMs: number; finalMs: number } | null = null
  /** What is said is in another language than this: a stream that was opened for it shows a word of it, and has none in the end. */
  foreignTo: string | null = null
  /** One word more than was made out until then, in the last text of the next recording with words in it. */
  lastWord: string | null = null
  /** The words of somebody whose sound carries the number of each (harness/realPro.ts), from 1 on: a recording that has most of one hears it, whatever `speech` says. */
  readonly numbered: string[] = ['']
  /** How many of those were opened. */
  speechOpened = 0
  /** The size of each upload `speech` answered, with its WAV header and the form around it. */
  readonly spokenBytes: number[] = []
  /** Chief's model and voice for a computer with no key of its own (backend routes/chief.ts): the relay that stands behind, and that relay's key. What Chief is
   *  given for it opens nothing else here; null, a 404. */
  chief: { url: string; key: string } | null = null
  /** `/api/chief/decide/…`, the model that learns from what this account's person decides (backend routes/chiefDecide.ts); null, a 404. */
  decides: ChiefTrainer | null = null
  /** `POST /api/route/jev`, Harness's hosted Jev. Unset answers 503 JEV_BUSY, which callers treat as unavailable. */
  jev: ((body: Record<string, any>) => Record<string, unknown>) | null = null
  readonly seen: string[] = []
  /** What `GET /api/agent-messages` answers: the account's tabs and who is in each; null, a 404. */
  agentMessages: Record<string, unknown> | null = null
  /** The account's desk: its tabs and the panes in each; null, its routes are a 404. */
  desk: { revision: number; tabs: FakeDeskTab[] } | null = null
  /** The account's experiments (backend lib/experimentalSettings.ts): off until turned on. `setExperiment` turns one as
   *  another computer would, telling every node. */
  readonly experiments: Record<string, boolean> = {}
  private experimentsRevision = 0
  private readonly machines = new Map<string, FakeMachine>()
  private readonly online = new Map<string, boolean>()
  private readonly nodes = new Map<string, WebSocket>()
  private readonly devices = new Set<Device>()
  private readonly connOwners = new Map<string, { device: Device; machineId: string }>()
  private readonly webClients = new Set<WebClient>()
  /** The tokens a phone or a browser of this account signs in to the web socket with. */
  private readonly userTokens = new Set<string>()
  private readonly wss = new WebSocketServer({ noServer: true, handleProtocols: (protocols) => [...protocols][0] ?? false })
  private generation = 0
  /** Down: every new connection is refused, as a backend that is not there. */
  private down = false
  /** How long everything relayed between a machine and its web clients is held, ms. */
  latencyMs = 0
  /** How long what each machine sends up to the devices' lanes is held, ms, by machine id: a machine slow to answer
   *  (Diego's, 10-30), not a slow relay. Its handshakes and replies come late alike; what goes down to it does not. */
  readonly slowUp = new Map<string, number>()
  /** What `slowUp` holds, cleared at close so nothing it held fires after the backend is gone. */
  private readonly heldUp = new Set<NodeJS.Timeout>()
  /** What each web client sent towards its machine, as sent (sealed), by connection id. */
  /** The terminal p2p policy a select is answered with, and an ask for it again (`p2p_policy`): what the real hub's
   *  `terminalP2pPolicy` returns at that moment. Null: no peer links, and a hub from before the ask (#6191). */
  p2p: (() => Record<string, unknown>) | null = null
  /** How often a client asked for the policy again. */
  policyAsks = 0
  readonly webSent = new Map<string, Frame[]>()
  /** What reached each web client from its machine, as relayed (sealed), by connection id. */
  readonly webReceived = new Map<string, Frame[]>()
  /** What each device socket (a daemon's lane to its other machines) sent towards a machine, as sent. */
  readonly deviceSent: Frame[] = []
  /** What a node sent to a connection that is neither a device's nor a web client's (Share's observers), by id. */
  readonly targeted = new Map<string, Frame[]>()
  /** The account's device key log and the acknowledgements beside it; null until `enableDeviceLog`. */
  deviceLog: { entries: DevLogEntry[]; state: DevLogState; acks: unknown[] } | null = null
  /** Off: a backend from before acknowledgements — their routes answer 404. */
  deviceAcks = true
  /** Off: the log takes no removal, and goes on naming the device. `removalsRefused` counts them. */
  deviceRemovals = true
  removalsRefused = 0
  /** Machines shared across accounts, by machine id, and who added one shared with their domain. */
  readonly shares = new Map<string, FakeShare>()
  readonly shareAdds = new Set<string>()
  /** Each computer's `GET /api/machines`, by machine id. */
  readonly machineReads = new Map<string, number>()
  /** The `machines_status` lists each computer's device sockets were sent, by machine id. */
  readonly listsSent = new Map<string, number>()
  /** Each computer's sockets that asked to be send-only (`lane=send`), whether this backend reads it or not. */
  readonly sendLaneAsks = new Map<string, number>()
  /** Computers cut off: their sockets refused until `letBack`. */
  private readonly cut = new Set<string>()
  /** Computers let back, online again as their node connects. */
  private readonly returning = new Set<string>()

  private constructor(private readonly server: Server, readonly port: number, readonly old: boolean) {}

  static async start(options: FakeBackendOptions = {}): Promise<FakeBackend> {
    const server = createServer()
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('the fake backend has no port')
    const backend = new FakeBackend(server, address.port, options.oldBackend === true)
    server.on('request', (req, res) => {
      backend.seen.push(`${req.method} ${req.url}`)
      // A renewal carries its refresh token in its body, not a token to sign in with.
      if (req.method === 'POST' && req.url?.split('?')[0] === '/api/auth/refresh') {
        let raw = ''
        req.on('data', chunk => { raw += chunk })
        req.on('end', () => {
          res.setHeader('content-type', 'application/json')
          if (backend.down) { res.statusCode = 503; res.end(json({ success: false, error: { code: 'AUTH_SERVICE_UNAVAILABLE' } })); return }
          let body: { refreshToken?: unknown }
          try { body = JSON.parse(raw || '{}') as { refreshToken?: unknown } } catch { res.statusCode = 400; res.end(json({ success: false, error: { code: 'BAD_JSON' } })); return }
          const asked = String(body.refreshToken ?? '')
          const renewed = backend.renewals.get(asked)
          backend.renewals.delete(asked)
          if (!renewed) { res.statusCode = 401; res.end(json({ success: false, error: { code: 'REFRESH_TOKEN_INVALID' } })); return }
          res.end(json({ success: true, data: renewed }))
        })
        return
      }
      const machine = backend.byToken(req), chief = /^\/api\/chief(\/(?:token|speech|v1\/[\w/]+))$/.exec(req.url?.split('?')[0] ?? '')?.[1]
      if (chief && backend.chief && !backend.down && (chief.startsWith('/v1/') ? req.headers.authorization === `Bearer ${CHIEF_TOKEN}` || req.headers['x-api-key'] === CHIEF_TOKEN : machine)) { void backend.relays(chief, req, res).catch(() => res.destroy()); return }
      res.setHeader('content-type', 'application/json')
      if (backend.down) { res.statusCode = 503; res.end(json({ success: false, error: { code: 'UNAVAILABLE' } })); return }
      if (!machine) { res.statusCode = 401; res.end(json({ success: false, error: { code: 'UNAUTHORIZED' } })); return }
      const decide = /^\/api\/chief\/decide\/(\w+)$/.exec(req.url?.split('?')[0] ?? '')
      if (decide && backend.decides) { void backend.decides.answer(req, res, decide[1]!).catch(() => res.destroy()); return }
      if (backend.echo?.test(req.url?.split('?')[0] ?? '')) {
        let raw = ''
        req.on('data', chunk => { raw += String(chunk) })
        req.on('end', () => res.end(json({ success: true, data: { method: req.method, url: req.url, type: req.headers['content-type'] ?? null, ...(raw ? { body: raw } : {}) } })))
        return
      }
      if (backend.speech !== null && req.method === 'POST' && req.url?.split('?')[0] === '/api/voice/stt') {
        const all: Buffer[] = []
        let transcript = backend.speech.replaceAll(' … ', ' '), bytes = 0
        req.on('data', (chunk: Buffer) => { bytes += chunk.length; all.push(chunk) })
        req.on('end', () => {
          backend.spokenBytes.push(bytes)
          const whole = Buffer.concat(all)
          if (backend.numbered.length > 1) transcript = backend.numbersIn(whole)
          else transcript = (backend.textsIn(whole.subarray(whole.subarray(0, 4).toString('latin1') === 'RIFF' ? 44 : 0)) ?? transcript).replaceAll(' … ', ' ')
          const lang = new URL(req.url!, backend.httpUrl).searchParams.get('lang')
          setTimeout(() => res.end(json({ success: true, data: { transcript, lang } })), backend.speechMs)
        })
        return
      }
      if (backend.me && req.method === 'GET' && req.url?.split('?')[0] === '/api/auth/me') {
        res.end(json({ success: true, data: { user: backend.me } })); return
      }
      const usage = backend.productUsage
      if (usage && req.url === '/api/product-usage/settings' && req.method === 'GET') {
        res.end(json({ success: true, data: { enabled: usage.enabled, revision: usage.revision } })); return
      }
      if (usage && req.method === 'POST' && ['/api/product-usage/settings', '/api/product-usage/report'].includes(req.url ?? '')) {
        if (usage.stallReports && req.url === '/api/product-usage/report') { req.resume(); return }
        if (usage.busySeconds !== undefined && req.url === '/api/product-usage/report') {
          req.resume()
          res.statusCode = 429
          res.setHeader('retry-after', String(usage.busySeconds))
          res.end(json({ success: false, error: { code: 'USAGE_WRITE_CONFLICT', message: 'Usage measurement busy' } }))
          return
        }
        let body = ''
        req.on('data', chunk => { body += String(chunk) })
        req.on('end', () => {
          const parsed = JSON.parse(body) as Record<string, unknown>
          if (req.url === '/api/product-usage/settings') {
            usage.enabled = parsed.enabled === true; usage.revision++
            res.end(json({ success: true, data: { enabled: usage.enabled, revision: usage.revision } }))
          } else if (!usage.enabled || parsed.revision !== usage.revision) {
            res.end(json({ success: true, data: { accepted: false, reason: 'CHOICE_CHANGED' } }))
          } else {
            usage.reports.push(parsed)
            usage.answeredAt = Date.now()
            res.end(json({ success: true, data: { accepted: true } }))
          }
        })
        return
      }
      if (req.method === 'GET' && req.url?.split('?')[0] === '/api/machines') {
        backend.machineReads.set(machine.machineId, (backend.machineReads.get(machine.machineId) ?? 0) + 1)
        res.end(json({ success: true, data: { machines: backend.rows(accountOf(machine)), sharedMachines: backend.sharedRows(machine) } }))
        return
      }
      if (backend.sharesRoute(req, res, machine)) return
      if (req.method === 'GET' && req.url?.split('?')[0] === '/api/agent-messages' && backend.agentMessages) {
        res.end(json({ success: true, data: backend.agentMessages }))
        return
      }
      // A tab's switch, as the window turns it through its daemon: that tab's flag in what the test set.
      const tabSwitch = req.method === 'PATCH' ? /^\/api\/agent-messages\/tabs\/([^/?]+)$/.exec(req.url?.split('?')[0] ?? '') : null
      if (tabSwitch && backend.agentMessages) {
        let raw = ''
        req.on('data', (chunk) => { raw += chunk })
        req.on('end', () => {
          const tab = (backend.agentMessages!.tabs as Array<Record<string, unknown>>).find((t) => t.id === tabSwitch[1])
          const enabled = (JSON.parse(raw || '{}') as { enabled?: unknown }).enabled
          if (!tab || typeof enabled !== 'boolean') { res.statusCode = 404; res.end(json({ success: false, error: { code: 'NOT_FOUND' } })); return }
          tab.enabled = enabled
          res.end(json({ success: true, data: { tabId: tab.id, enabled } }))
        })
        return
      }
      if (backend.desk && req.method === 'GET' && req.url?.split('?')[0] === '/api/desk') {
        res.end(json({ success: true, data: backend.desk }))
        return
      }
      if (backend.desk && req.method === 'POST' && req.url?.split('?')[0] === '/api/desk/ops') {
        let raw = ''
        req.on('data', (chunk) => { raw += chunk })
        req.on('end', () => {
          let ops: unknown
          try { ops = (JSON.parse(raw || '{}') as { ops?: unknown }).ops } catch { ops = null }
          const desk = backend.desk
          if (!desk || !Array.isArray(ops) || !ops.every(isPaneAdd)) { res.statusCode = 400; res.end(json({ success: false, error: { code: 'VALIDATION_ERROR' } })); return }
          let changed = false
          for (const op of ops) changed = backend.addPane(desk, op) || changed
          if (changed) desk.revision++
          res.end(json({ success: true, data: desk }))
        })
        return
      }
      if (req.url?.split('?')[0] === '/api/route/jev' && req.method === 'POST') {
        let raw = ''
        req.on('data', (chunk) => { raw += chunk })
        req.on('end', () => {
          if (!backend.jev) { res.statusCode = 503; res.end(json({ success: false, error: { code: 'JEV_BUSY', message: 'Fixture Jev is off.' } })); return }
          const body = JSON.parse(raw || '{}') as Record<string, any>
          // As the real route validates it (backend routes/jevRoute.ts): `state` is a record of strings, four keys
          // at most. A fixture that took anything let a state of numbers and objects through for two days, while
          // the real route answered every one of them with a 400 (2026-10-21).
          const state = body.state
          const valid = !!state && typeof state === 'object' && !Array.isArray(state) && Object.keys(state).length <= 4
            && Object.values(state).every((value) => typeof value === 'string')
          if (!valid) { res.statusCode = 400; res.end(json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid input: state is a record of at most four strings' } })); return }
          res.end(json({ success: true, data: { answers: backend.jev(body) } }))
        })
        return
      }
      if (req.url?.split('?')[0] === '/api/experimental-settings' && (req.method === 'GET' || req.method === 'PATCH')) {
        if (req.method === 'GET') { res.end(json({ success: true, data: backend.experimentalSettings() })); return }
        let raw = ''
        req.on('data', (chunk) => { raw += chunk })
        req.on('end', () => {
          const body = JSON.parse(raw || '{}') as { accountId?: unknown; feature?: unknown; enabled?: unknown }
          if (body.accountId !== FAKE_ACCOUNT) { res.statusCode = 409; res.end(json({ success: false, error: { code: 'ACCOUNT_CHANGED', message: 'Your account changed.' } })); return }
          if (typeof body.feature !== 'string' || typeof body.enabled !== 'boolean') { res.statusCode = 400; res.end(json({ success: false, error: { code: 'BAD_REQUEST', message: 'bad body' } })); return }
          backend.setExperiment(body.feature, body.enabled)
          res.end(json({ success: true, data: backend.experimentalSettings() }))
        })
        return
      }
      if ((req.method === 'PUT' || req.method === 'DELETE') && /^\/api\/harness-(links|shares)\/[^/?]+$/.test(req.url?.split('?')[0] ?? '')) {
        req.resume()
        res.end(json({ success: true, data: {} }))
        return
      }
      if (backend.deviceLog && backend.deviceKeysRoute(req, res)) return
      res.statusCode = 404
      res.end(json({ success: false, error: { code: 'NOT_FOUND', message: 'not on the fake backend' } }))
    })
    server.on('upgrade', (req, socket, head) => backend.upgrade(req, socket, head))
    return backend
  }

  get httpUrl(): string { return `http://127.0.0.1:${this.port}` }
  get wsUrl(): string { return `ws://127.0.0.1:${this.port}` }

  addMachine(machine: FakeMachine): void {
    this.machines.set(machine.machineId, machine)
    this.online.set(machine.machineId, true)
  }

  /** What the account's machine list and the live status say about a machine — the backend's view,
   *  which lags the machine itself: a node that just went away is still `running` here until this says. */
  setOnline(machineId: string, online: boolean): void {
    this.online.set(machineId, online)
    for (const device of this.devices) this.sendStatuses(device)
  }

  /** Whether this machine's daemon is connected as its node right now. */
  nodeUp(machineId: string): boolean {
    return this.nodes.get(machineId)?.readyState === WebSocket.OPEN
  }

  /** How many device sockets are open: a daemon's lane to the other machines. */
  devicesOpen(): number {
    return [...this.devices].filter((device) => device.ws.readyState === WebSocket.OPEN).length
  }

  /** The device sockets a computer holds open, send-only or full. */
  lanes(machineId: string): Array<{ sendOnly: boolean }> {
    return [...this.devices].filter((device) => device.by.machineId === machineId && device.ws.readyState === WebSocket.OPEN)
      .map(({ sendOnly }) => ({ sendOnly }))
  }

  /** Whether a computer has a dial now, as the real backend reads it: one of its open full sockets says more than 0. */
  dial(machineId: string): boolean {
    return !this.old && [...this.devices].some((device) => device.by.machineId === machineId && !device.sendOnly
      && device.ws.readyState === WebSocket.OPEN && (device.dials ?? 0) > 0)
  }

  /** A computer gone, as the backend sees it: its sockets dropped and refused, and offline on the lists. */
  cutOff(machineId: string): void {
    this.cut.add(machineId)
    this.returning.delete(machineId)
    this.nodes.get(machineId)?.terminate()
    for (const device of this.devices) if (device.by.machineId === machineId) device.ws.terminate()
    for (const client of this.webClients) if (client.by.machineId === machineId) client.ws.terminate()
    this.setOnline(machineId, false)
  }

  /** A computer cut off may connect again: online once its node is back, as its presence says. */
  letBack(machineId: string): void {
    this.cut.delete(machineId)
    this.returning.add(machineId)
  }

  /** A phone or a browser of this account: the token it opens the web socket with. */
  addUser(token: string): void {
    this.userTokens.add(token)
  }

  // ── the device key log ──────────────────────────────────────────────────────────────────────

  /** Serve the account's device key log (and its acknowledgements) from now on, starting empty. */
  enableDeviceLog(): void {
    this.deviceLog = { entries: [], state: emptyDevLogState(FAKE_ACCOUNT), acks: [] }
  }

  /** Append one signed entry as the real backend does — refused when it does not continue the log or
   *  breaks a rule — and tell every node. What a phone's `POST /api/device-keys` does, for a test. */
  appendDeviceEntry(entry: DevLogEntry): { head: DevLogHead } | { error: string; head?: DevLogHead } {
    const log = this.deviceLog
    if (!log) return { error: 'NOT_FOUND' }
    if (entry.seq !== log.state.head.seq + 1 || entry.prev !== log.state.head.hash) return { error: 'STALE_HEAD', head: log.state.head }
    try {
      log.state = applyDevLogEntries(log.state, [entry]).state
    } catch (err) {
      return { error: err instanceof DevLogError ? err.code : 'BAD_ENTRY' }
    }
    log.entries.push(entry)
    this.deviceKeysChanged()
    return { head: log.state.head }
  }

  /** `device_keys_changed` to every node: read the log (and its acknowledgements) again. */
  private deviceKeysChanged(): void {
    const head = this.deviceLog?.state.head
    for (const machineId of this.nodes.keys()) this.sendNode(machineId, '', { type: 'device_keys_changed', payload: { ...head } })
  }

  /** One request of Chief's by the sign-in, as the relay gets it from the Harness server: with the server's key, and none of the caller's headers. */
  private async relays(what: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (what === '/token') { req.resume(); res.writeHead(200, { 'content-type': 'application/json' }).end(json({ success: true, data: { token: CHIEF_TOKEN, expiresIn: 1_800, model: 'qwen/qwen4-35b-a3b' } })); return }
    const parts: Buffer[] = [], { url, key } = this.chief!, left = new AbortController()
    for await (const part of req) parts.push(part as Buffer)
    res.once('close', () => left.abort())
    const answer = await fetch(`${url}${what === '/speech' ? '/elevenlabs/text-to-speech/one/stream' : `/qwen${what}`}`, {
      method: 'POST', signal: left.signal, headers: { 'content-type': 'application/json', ...(what === '/speech' ? { 'xi-api-key': key } : { authorization: `Bearer ${key}` }) }, body: Buffer.concat(parts),
    })
    res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? (what === '/speech' ? 'audio/pcm' : 'application/json') })
    for await (const piece of answer.body ?? []) res.write(piece)
    res.end()
  }

  /** The device key log's routes; false when the request is not one of them. */
  private deviceKeysRoute(req: IncomingMessage, res: import('node:http').ServerResponse): boolean {
    const log = this.deviceLog!
    const url = new URL(req.url ?? '/', this.httpUrl)
    const since = Number(url.searchParams.get('since') ?? 0) || 0
    if (req.method === 'GET' && url.pathname === '/api/device-keys') {
      res.end(json({ success: true, data: { acct: FAKE_ACCOUNT, head: log.state.head, entries: log.entries.filter((e) => e.seq > since) } }))
      return true
    }
    if (url.pathname !== '/api/device-keys/acks' || !this.deviceAcks) return false
    if (req.method === 'GET') {
      const acks = log.acks.filter((a) => (a as { addSeq: number }).addSeq > since)
      res.end(json({ success: true, data: { acks } }))
      return true
    }
    if (req.method !== 'POST') return false
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      let ack: unknown
      try { ack = (JSON.parse(Buffer.concat(chunks).toString()) as { ack?: unknown }).ack } catch { ack = null }
      // Checked as the real backend checks it (backend lib/deviceKeyLog.ts appendDeviceAck).
      const checked = checkDevAck(log.state, ack)
      if (!checked.ok) {
        res.statusCode = 400
        res.end(json({ success: false, error: { code: checked.code } }))
        return
      }
      const fresh = !log.acks.some((a) => (a as { pub: string }).pub === checked.ack.pub && (a as { signer: string }).signer === checked.ack.signer)
      if (fresh) log.acks.push(checked.ack)
      res.end(json({ success: true, data: { created: fresh } }))
      if (fresh) this.deviceKeysChanged()
    })
    return true
  }

  /** A machine's own append to the log, over its socket: only about itself, as the real backend allows. */
  private devlogAppend(machineId: string, payload: Record<string, unknown> | undefined): void {
    const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
    const entry = payload?.entry as DevLogEntry | undefined
    const signer = entry && this.deviceLog?.state.active[entry.signer]
    const own = !!entry && (entry.op === 'add' ? entry.kind === 'machine' && entry.machineId === machineId : signer?.kind === 'machine' && signer.machineId === machineId)
    const refused = entry?.op === 'remove' && !this.deviceRemovals
    if (refused) this.removalsRefused++
    const answer = !entry ? { error: 'BAD_ENTRY' } : refused ? { error: 'UNAVAILABLE' } : !own ? { error: 'WRONG_CHANNEL' } : this.appendDeviceEntry(entry)
    this.sendNode(machineId, '', { type: 'devlog_append_result', payload: { requestId, ...answer } })
  }

  /** The web clients bound to a machine now, by connection id. */
  webConnections(machineId: string): string[] {
    return [...this.webClients].filter((client) => client.machineId === machineId && client.ws.readyState === WebSocket.OPEN).map((client) => client.connId)
  }

  // ── a relay under stress ────────────────────────────────────────────────────────────────────

  /** Every socket dropped at once, with no close frame: what a relay going away looks like to both ends. */
  dropAll(): void {
    for (const client of this.wss.clients) client.terminate()
  }

  /** Down: every socket dropped and every new connection refused, until `comeUp`. */
  goDown(): void {
    this.down = true
    this.dropAll()
  }

  comeUp(): void {
    this.down = false
  }

  /** The backend process restarting: everything it knew about connections goes, nothing answers for
   *  `gapMs`, and it listens again on the same port. */
  async restart(gapMs: number): Promise<void> {
    this.dropAll()
    this.nodes.clear()
    this.devices.clear()
    this.connOwners.clear()
    this.webClients.clear()
    await new Promise<void>((done) => this.server.close(() => done()))
    await new Promise((done) => setTimeout(done, gapMs))
    await new Promise<void>((done, fail) => {
      this.server.once('error', fail)
      this.server.listen(this.port, '127.0.0.1', () => { this.server.off('error', fail); done() })
    })
  }

  /** A frame (or raw bytes) down to a machine's node as if a web client had sent it under `connId`:
   *  what a relay replaying or corrupting traffic does. False when the node is not connected. */
  injectDown(machineId: string, connId: string, frame: Frame | string): boolean {
    const ws = this.nodes.get(machineId)
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(typeof frame === 'string' ? frame : json({ t: 'down', connId, frame }))
    return true
  }

  /** A frame (or raw bytes) to one web client as if its machine had sent it. False when it is gone. */
  injectUp(connId: string, frame: Frame | string): boolean {
    const client = [...this.webClients].find((candidate) => candidate.connId === connId)
    if (client?.ws.readyState !== WebSocket.OPEN) return false
    client.ws.send(typeof frame === 'string' ? frame : json(frame))
    return true
  }

  /** Later by `latencyMs`, in order: equal delays fire in the order they were set. */
  private relay(run: () => void): void {
    if (this.latencyMs > 0) setTimeout(run, this.latencyMs)
    else run()
  }

  async close(): Promise<void> {
    for (const held of this.heldUp) clearTimeout(held)
    this.heldUp.clear()
    for (const client of this.wss.clients) client.terminate()
    await new Promise<void>((done) => this.wss.close(() => done()))
    await new Promise<void>((done) => this.server.close(() => done()))
  }

  private rows(account = FAKE_ACCOUNT): Array<Record<string, unknown>> {
    return [...this.machines.values()].filter((m) => accountOf(m) === account).map((m) => ({
      machineId: m.machineId, computerId: m.computerId, name: m.name, hostname: m.name,
      status: this.online.get(m.machineId) ? 'running' : 'offline', authMode: 'remote',
      ...(this.old ? {} : { dial: this.dial(m.machineId) }),
    }))
  }

  // ── machines shared across accounts ─────────────────────────────────────────────────────────

  /** How `machineId`'s share reaches `who`: named, at the owner's domain, or not at all. */
  private sharedVia(machineId: string, who: FakeMachine): 'email' | 'domain' | null {
    const share = this.shares.get(machineId)
    const owner = this.machines.get(machineId)
    if (!share || !owner || accountOf(owner) === accountOf(who)) return null
    const email = emailOf(who)
    if (share.emails.includes(email)) return 'email'
    return share.domain && domainOf(email) === share.domain ? 'domain' : null
  }

  /** Whether `who` may select `machineId`: its account's own, or shared with it (a domain share once added). */
  mayUse(machineId: string, who: FakeMachine): boolean {
    const target = this.machines.get(machineId)
    if (!target) return false
    if (accountOf(target) === accountOf(who)) return true
    const via = this.sharedVia(machineId, who)
    return via === 'email' || (via === 'domain' && this.shareAdds.has(`${machineId}:${accountOf(who)}`))
  }

  private sharedRows(who: FakeMachine): Array<Record<string, unknown>> {
    return [...this.machines.values()].flatMap((m) => {
      const via = this.sharedVia(m.machineId, who)
      if (!via) return []
      return [{ machineId: m.machineId, name: m.name, hostname: m.name, authMode: 'remote', pub: m.pub ?? null,
        status: this.online.get(m.machineId) ? 'running' : 'offline',
        share: { ownerName: accountOf(m), ownerEmail: emailOf(m), via, added: this.mayUse(m.machineId, who) } }]
    })
  }

  /** The accounts that may use `machineId` now, with their machines' keys: what its daemon trusts. */
  private shareMembers(machineId: string): Array<Record<string, unknown>> {
    const accounts = new Map<string, FakeMachine[]>()
    for (const m of this.machines.values()) {
      if (!this.mayUse(machineId, m) || accountOf(m) === accountOf(this.machines.get(machineId)!)) continue
      accounts.set(accountOf(m), [...accounts.get(accountOf(m)) ?? [], m])
    }
    return [...accounts.values()].map((ms) => ({
      email: emailOf(ms[0]), name: accountOf(ms[0]), via: this.sharedVia(machineId, ms[0]),
      machines: ms.filter((m) => m.pub).map((m) => ({ machineId: m.machineId, name: m.name, pub: m.pub })),
    }))
  }

  /** `machines_changed` to every node of every account, and a web socket that may no longer use its machine closed. */
  private sharesChanged(): void {
    for (const machineId of this.nodes.keys()) this.sendNode(machineId, '', { type: 'machines_changed', payload: { reason: 'updated' } })
    for (const client of this.webClients) if (client.machineId && !this.mayUse(client.machineId, client.by)) client.ws.close(4403, 'Sharing ended')
  }

  /** The share routes; false when the request is not one of them. */
  private sharesRoute(req: IncomingMessage, res: import('node:http').ServerResponse, who: FakeMachine): boolean {
    const path = req.url?.split('?')[0] ?? ''
    const policy = /^\/api\/machines\/([^/]+)\/share$/.exec(path)
    const add = /^\/api\/machine-shares\/([^/]+)\/add$/.exec(path)
    if (req.method === 'GET' && path === '/api/machine-shares') {
      res.end(json({ success: true, data: { machines: this.sharedRows(who) } }))
      return true
    }
    if (policy && (req.method === 'GET' || req.method === 'PUT')) {
      const machineId = policy[1]
      const owned = this.machines.get(machineId)
      if (!owned || accountOf(owned) !== accountOf(who)) { res.statusCode = 404; res.end(json({ success: false, error: { code: 'NOT_FOUND' } })); return true }
      const view = (): Record<string, unknown> => {
        const share = this.shares.get(machineId)
        return { emails: share?.emails ?? [], sameDomain: !!share?.domain, domain: domainOf(emailOf(who)), members: share ? this.shareMembers(machineId) : [] }
      }
      if (req.method === 'GET') { res.end(json({ success: true, data: view() })); return true }
      let raw = ''
      req.on('data', (chunk) => { raw += chunk })
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as { emails?: string[]; sameDomain?: boolean }
        const emails = (body.emails ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e !== emailOf(who))
        if (!emails.length && !body.sameDomain) {
          this.shares.delete(machineId)
          for (const key of [...this.shareAdds]) if (key.startsWith(`${machineId}:`)) this.shareAdds.delete(key)
        } else this.shares.set(machineId, { emails, domain: body.sameDomain ? domainOf(emailOf(who)) : null })
        res.end(json({ success: true, data: view() }))
        this.sharesChanged()
      })
      return true
    }
    if (add && (req.method === 'POST' || req.method === 'DELETE')) {
      const machineId = add[1]
      const key = `${machineId}:${accountOf(who)}`
      if (req.method === 'POST') {
        if (!this.sharedVia(machineId, who)) { res.statusCode = 404; res.end(json({ success: false, error: { code: 'NOT_SHARED', message: 'This machine is not shared with you.' } })); return true }
        this.shareAdds.add(key)
        res.end(json({ success: true, data: { added: true } }))
      } else {
        const removed = this.shareAdds.delete(key)
        res.end(json({ success: true, data: { removed } }))
      }
      this.sharesChanged()
      return true
    }
    return false
  }

  private statuses(): Array<{ machineId: string; online: boolean; dial?: boolean }> {
    return [...this.machines.keys()].map((machineId) => ({
      machineId, online: this.online.get(machineId) === true, ...(this.old ? {} : { dial: this.dial(machineId) }),
    }))
  }

  /** The account's machines to one device socket, as a full list, counted for its computer. */
  private sendStatuses(device: Device): void {
    if (device.ws.readyState !== WebSocket.OPEN) return
    this.listsSent.set(device.by.machineId, (this.listsSent.get(device.by.machineId) ?? 0) + 1)
    this.sendDevice(device, { type: 'machines_status', payload: { full: true, statuses: this.statuses() } })
  }

  private byToken(req: IncomingMessage): FakeMachine | undefined {
    const bearer = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1]
    const offered = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0]?.trim()
    const token = bearer ?? offered
    if (!token) return undefined
    const machine = [...this.machines.values()].find((m) => m.token === token)
    // A phone's token is the account's, not a machine's: it may open the web socket and nothing else.
    if (!machine && this.userTokens.has(token)) return { machineId: '', computerId: '', name: 'phone', token }
    return machine
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // A caller that leaves as it is refused is no error of the test's.
    socket.on('error', () => { /* its close says so */ })
    const url = new URL(req.url ?? '/', this.httpUrl)
    this.seen.push(`WS ${url.pathname}`)
    const machine = this.byToken(req)
    const refuse = (status: number, text: string): void => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    }
    if (this.down) { refuse(503, 'Service Unavailable'); return }
    if (!machine) { refuse(401, 'Unauthorized'); return }
    if (this.cut.has(machine.machineId)) { refuse(503, 'Service Unavailable'); return }
    if (url.pathname === '/api/web-ws') {
      this.wss.handleUpgrade(req, socket, head, (ws) => this.attachWeb(ws, machine))
      return
    }
    if (!machine.machineId) { refuse(403, 'Forbidden'); return }
    if (url.pathname === '/api/adapter-ws') {
      // The node is the machine that signed in, on the computer it says it is.
      if (url.searchParams.get('computer') !== machine.computerId) { refuse(403, 'Forbidden'); return }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.attachNode(machine, ws))
      return
    }
    if (url.pathname === '/api/device-ws') {
      // Only the exact value: anything else is the ordinary socket, as on the real one.
      const asked = url.searchParams.get('lane') === 'send'
      if (asked) this.sendLaneAsks.set(machine.machineId, (this.sendLaneAsks.get(machine.machineId) ?? 0) + 1)
      const sendOnly = !this.old && asked
      this.wss.handleUpgrade(req, socket, head, (ws) => this.attachDevice(ws, machine, sendOnly))
      return
    }
    if (url.pathname === '/api/voice-stream-ws' && this.speechStream) {
      this.wss.handleUpgrade(req, socket, head, (ws) => this.attachSpeech(ws, this.speechStream!, url.searchParams.get('lang')))
      return
    }
    refuse(404, 'Not Found')
  }

  /** The numbered words that a whole recording holds, wherever its sound begins in [body] (a header may stand before it). */
  /** Which of the texts said so far a voice says, for the lowest bits of its sound: a recording that is read late has its own words, and not what was said since. */
  textNumber(): number {
    if (this.speech === null) return 0
    const at = this.texts.lastIndexOf(this.speech)
    return TEXT + (at >= 0 ? at : this.texts.push(this.speech) - 1)
  }
  private readonly texts: string[] = []
  private textIn(pcm: Buffer): string | undefined {
    for (let at = 0; at + 320 <= pcm.length; at += 320) {
      let number = 0
      for (let i = 0; i < 16; i++) number |= (pcm.readInt16LE(at + i * 2) & 1) << i
      if (number >= TEXT && this.texts[number - TEXT] !== undefined) return this.texts[number - TEXT]
    }
    return undefined
  }
  /** All that was said in a whole recording, one text after the other, wherever its blocks begin: where several spoke into it, each has its own. */
  private textsIn(pcm: Buffer): string | undefined {
    const all: Array<{ at: number; text: string }> = []
    for (let begin = 0; begin < 320; begin += 2) {
      let was = 0
      for (let at = begin; at + 320 <= pcm.length; at += 320) {
        let number = 0
        for (let i = 0; i < 16; i++) number |= (pcm.readInt16LE(at + i * 2) & 1) << i
        // Twice in a row: the noise of a room has any number once.
        const text = number === was && number >= TEXT ? this.texts[number - TEXT] : undefined
        if (text !== undefined) all.push({ at, text })
        was = number
      }
    }
    const texts = all.sort((a, b) => a.at - b.at).map(({ text }) => text).filter((text, i, its) => text !== its[i - 1])
    return texts.length ? texts.join(' ') : undefined
  }
  private numbersIn(body: Buffer): string {
    const pcm = body.subarray(body.subarray(0, 4).toString('latin1') === 'RIFF' ? 44 : 0), blocks = new Map<number, number>()
    for (let at = 0; at + 320 <= pcm.length; at += 320) {
      let word = 0
      for (let i = 0; i < 16; i++) word |= (pcm.readInt16LE(at + i * 2) & 1) << i
      if (word && this.numbered[word]) blocks.set(word, (blocks.get(word) ?? 0) + 1)
    }
    return [...blocks].filter(([, n]) => n > 12).map(([word]) => this.numbered[word]).join(' ')
  }

  // ── speech ───────────────────────────────────────────────────────────────────────────────────

  private attachSpeech(ws: WebSocket, { wordMs, finalMs }: NonNullable<FakeBackend['speechStream']>, lang: string | null): void {
    const isForeign = () => this.foreignTo !== null && this.foreignTo === lang
    /** What each stretch of sound says, as it began: by the time it is made out a story may be saying the next thing already. */
    const said: string[] = []
    const later = (ms: number, frame: Record<string, unknown>, then?: () => void) => setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) return
      ws.send(json(frame))
      then?.()
    }, ms)
    /** In ms of what came: all of it, the stretch of sound that is on, and how long it has been still since. */
    let at = 0, part = -1, from = 0, until = 0, still = 0
    let isSounding = false
    /** In how many blocks of 10 ms each numbered word is, and in which stretch. */
    const heard: Array<{ word: number; blocks: number; part: number }> = []
    let rest = Buffer.alloc(0)
    /** A block of [pcm] has the number of a word, where blocks begin as they do in `reads`. */
    const hasWord = (pcm: Buffer): boolean => {
      const all = Buffer.concat([rest, pcm])
      for (let at = 0; at + 320 <= all.length; at += 320) for (let i = 0; i < 16; i++) if (all.readInt16LE(at + i * 2) & 1) return true
      return false
    }
    const reads = (pcm: Buffer): void => {
      if (this.numbered.length === 1) return
      rest = Buffer.concat([rest, pcm])
      for (; rest.length >= 320; rest = rest.subarray(320)) {
        let word = 0
        for (let i = 0; i < 16; i++) word |= (rest.readInt16LE(i * 2) & 1) << i
        if (!word || !this.numbered[word]) continue
        const same = heard.find((one) => one.word === word)
        if (same) same.blocks++
        else heard.push({ word, blocks: 1, part: Math.max(0, part) })
      }
    }
    const wordsOf = (stretch: number): string => this.numbered.length > 1 ? heard.filter((one) => one.part === stretch && one.blocks > 12).map(({ word }) => this.numbered[word]).join(' ') : said[stretch] ?? ''
    const words = (final: boolean) => isForeign() ? undefined : later(wordMs, { type: 'partial', text: wordsOf(part), final, start: from / 1_000, end: until / 1_000 })
    later(0, { type: 'ready', model: 'e2e' }, () => { this.speechOpened++ })
    ws.on('error', () => { /* its close says so */ })
    ws.on('message', (raw, binary) => {
      if (binary) {
        const pcm = raw as Buffer, ms = pcm.length / 32
        // Of somebody whose words are numbered it is their words that it hears, and no hum: how loud that is says nothing.
        let isLoud = this.numbered.length > 1 && hasWord(pcm)
        for (let i = 0; this.numbered.length === 1 && i + 1 < pcm.length && !isLoud; i += 32) isLoud = Math.abs(pcm.readInt16LE(i)) > 600
        if (isLoud) {
          if (isForeign() && !until) later(wordMs, { type: 'partial', text: 'H\u00e0o', final: false, start: 0, end: (at + ms) / 1_000 })
          if (!isSounding) { said[++part] = (this.textIn(pcm) ?? this.speech ?? '').split(' … ')[part] ?? ''; from = at }
          isSounding = true
          still = 0
          until = at + ms
          reads(pcm)
          words(false)
        } else {
          reads(pcm)
          if (isSounding && (still += ms) >= 300) {
            isSounding = false
            words(true)
          }
        }
        at += ms
        return
      }
      const { type } = JSON.parse(String(raw)) as { type?: string }
      if (type === 'close') ws.close(1_000)
      else if (type === 'finalize') {
        let text = isForeign() ? '' : said.map((_, stretch) => wordsOf(stretch)).filter(Boolean).join(' ').trim()
        if (text && this.lastWord) [text, this.lastWord] = [`${text} ${this.lastWord}`, null]
        later(finalMs, { type: 'done', text, ms: at }, () => ws.close(1_000))
      }
    })
  }

  // ── nodes ────────────────────────────────────────────────────────────────────────────────────

  private attachNode(machine: FakeMachine, ws: WebSocket): void {
    this.nodes.get(machine.machineId)?.terminate()
    this.nodes.set(machine.machineId, ws)
    if (this.returning.delete(machine.machineId)) this.setOnline(machine.machineId, true)
    // What the real backend says first: the machine's name, and how many commanders are watching it.
    this.sendNode(machine.machineId, '', { type: 'machine_meta', payload: { name: machine.name } })
    this.sendClients(machine.machineId)
    this.toWebClients(machine.machineId, { type: 'node_status', payload: { online: true } })
    ws.on('message', (raw, binary) => {
      if (binary) this.fromNodeBinary(machine.machineId, raw)
      else this.fromNode(machine.machineId, raw)
    })
    ws.on('close', () => {
      if (this.nodes.get(machine.machineId) !== ws) return
      this.nodes.delete(machine.machineId)
      this.toWebClients(machine.machineId, { type: 'node_status', payload: { online: false, reason: 'node offline' } })
    })
  }

  private fromNode(machineId: string, raw: RawData): void {
    let envelope: { t?: string; targetConnId?: string; commanderEligible?: boolean; webEligible?: boolean; frame?: Frame }
    try { envelope = JSON.parse(raw.toString()) } catch { return }
    if (envelope.t !== 'up' || !envelope.frame) return
    // The backend's own business, answered to this machine alone: never relayed.
    if (envelope.frame.type === 'devlog_append' && this.deviceLog) { this.devlogAppend(machineId, envelope.frame.payload); return }
    const tagged = { ...envelope.frame, machineId }
    if (envelope.targetConnId) {
      const owner = this.connOwners.get(envelope.targetConnId)
      if (owner?.machineId === machineId) this.upToDevice(owner.device, machineId, tagged)
      const web = [...this.webClients].find((client) => client.connId === envelope.targetConnId && client.machineId === machineId)
      if (web) this.toWeb(web, envelope.frame)
      if (!owner && !web) this.targeted.set(envelope.targetConnId, [...(this.targeted.get(envelope.targetConnId) ?? []), envelope.frame])
      return
    }
    // A send-only lane hears only what is addressed to it (backend hub.ts).
    if (envelope.commanderEligible) for (const device of this.devices) if (!device.sendOnly) this.upToDevice(device, machineId, tagged)
    // The real hub: web clients get every broadcast that is not device-only, but a background relay none (lib/hub.ts).
    if (envelope.webEligible !== false) for (const client of this.webClients) if (client.machineId === machineId && !client.isolated) this.toWeb(client, envelope.frame)
  }

  /** The real hub strips only the hop header; the terminal body stays sealed.
   * UUID connection ids matter: the binary hop cannot encode a prefixed test id. */
  private fromNodeBinary(machineId: string, raw: RawData): void {
    const hop = decodeTerminalHop(bytes(raw))
    if (!hop || hop.direction !== TerminalHopDirection.up) return
    const client = [...this.webClients].find(c => c.connId === hop.connId && c.machineId === machineId)
    if (client) this.relay(() => {
      if (client.ws.readyState === WebSocket.OPEN) client.ws.send(hop.clientFrame)
    })
  }

  /** One `pane.add`, as the real desk applies it: whether it changed the desk. */
  private addPane(desk: { tabs: FakeDeskTab[] }, op: PaneAdd): boolean {
    const panes = desk.tabs.find((tab) => tab.id === op.tabId)?.panes
    if (!panes || panes.length >= DESK_MAX_PANES || panes.some((pane) => pane.machineId === op.machineId && pane.agentId === op.agentId)) return false
    panes.push({ machineId: op.machineId, agentId: op.agentId })
    return true
  }

  /** The account's experiments as `GET /api/experimental-settings` answers them. */
  experimentalSettings(): Record<string, unknown> {
    const features = { focus_bar_creature: false, share_button: false, devices_tab: false, agents_start_agents: false, agent_pull_request_line: false, agent_messages: false, ...this.experiments }
    return { accountId: FAKE_ACCOUNT, revision: this.experimentsRevision, features, available: Object.fromEntries(Object.keys(features).map((name) => [name, true])) }
  }

  /** Turns an experiment of the account, as Settings ▸ Experimental on any computer does: every node hears `desk_changed`. */
  setExperiment(feature: string, enabled: boolean): void {
    this.experiments[feature] = enabled
    this.experimentsRevision++
    for (const machineId of this.nodes.keys()) this.sendNode(machineId, '', { type: 'desk_changed', payload: { revision: 0 } })
  }

  /** Renames one of the account's machines, as the Machines list on any computer does: every node hears `machines_changed`. */
  renameMachine(machineId: string, name: string): void {
    const machine = this.machines.get(machineId)
    if (machine) machine.name = name
    for (const node of this.nodes.keys()) this.sendNode(node, '', { type: 'machines_changed', payload: { reason: 'renamed' } })
  }

  private sendNode(machineId: string, connId: string, frame: Frame): boolean {
    const ws = this.nodes.get(machineId)
    if (ws?.readyState !== WebSocket.OPEN) return false
    ws.send(json({ t: 'down', connId, frame }))
    return true
  }

  private sendClients(machineId: string): void {
    const commanders = [...this.devices].filter((device) => !device.sendOnly && device.ws.readyState === WebSocket.OPEN).length
    this.sendNode(machineId, '', {
      type: '__clients',
      payload: { commander: commanders, commanderActive: commanders, commanderJoinGeneration: this.generation },
    })
  }

  // ── web clients (phones, browsers) ───────────────────────────────────────────────────────────

  private attachWeb(ws: WebSocket, by: FakeMachine): void {
    const client: WebClient = { ws, connId: randomUUID(), machineId: null, by }
    this.webClients.add(client)
    ws.send(json({ type: 'connected', payload: { userId: accountOf(by) } }))
    ws.on('message', (raw, binary) => {
      if (binary) this.fromWebBinary(client, raw)
      else this.fromWeb(client, raw)
    })
    ws.on('close', () => {
      this.webClients.delete(client)
      const machineId = client.machineId
      if (machineId) this.relay(() => this.sendNode(machineId, client.connId, { type: '__client_disconnected', payload: {} }))
    })
  }

  private fromWeb(client: WebClient, raw: RawData): void {
    let frame: Frame
    try { frame = JSON.parse(raw.toString()) as Frame } catch { return }
    const type = frame.type ?? ''
    // The backend's own frames are never a client's to send, as the real hub refuses them.
    if (type.startsWith('__')) return
    if (type === 'machine_select') {
      const machineId = String(frame.payload?.machineId ?? '')
      if (!this.mayUse(machineId, client.by)) {
        client.ws.send(json({ type: 'machine_select_error', payload: { machineId, error: 'NOT_YOUR_MACHINE' } }))
        return
      }
      client.machineId = machineId
      client.isolated = frame.payload?.relayIsolation === true
      client.ws.send(json({ type: 'connected', payload: { machineId, p2p: this.p2p?.() ?? null } }))
      client.ws.send(json({ type: 'node_status', payload: { online: this.nodeUp(machineId) } }))
      return
    }
    // The policy again, on the socket (the real hub's webWs.ts): answered by a backend that hands one out, refused
    // as an unknown p2p type by one from before #6191. Never relayed to the machine.
    if (type === 'p2p_policy') {
      this.policyAsks++
      client.ws.send(json(this.p2p && client.machineId
        ? { type: 'p2p_policy', payload: { machineId: client.machineId, p2p: this.p2p() } }
        : { type: 'p2p_transport_error', payload: { code: 'P2P_TYPE_REJECTED' } }))
      return
    }
    const machineId = client.machineId
    if (!machineId) return
    const sent = this.webSent.get(client.connId) ?? []
    sent.push(frame)
    this.webSent.set(client.connId, sent)
    // Never answered when the node is not there, as the real hub's would not be.
    this.relay(() => this.sendNode(machineId, client.connId, frame))
  }

  private fromWebBinary(client: WebClient, raw: RawData): void {
    const frame = bytes(raw)
    if (!client.machineId || !parseTerminalBinaryEnvelope(frame)) return
    const packet = encodeTerminalHop(TerminalHopDirection.down, client.connId, frame)
    const node = this.nodes.get(client.machineId)
    if (packet) this.relay(() => { if (node?.readyState === WebSocket.OPEN) node.send(packet) })
  }

  private toWebClients(machineId: string, frame: Frame): void {
    for (const client of this.webClients) if (client.machineId === machineId) this.toWeb(client, frame)
  }

  private toWeb(client: WebClient, frame: Frame): void {
    const received = this.webReceived.get(client.connId) ?? []
    received.push(frame)
    this.webReceived.set(client.connId, received)
    this.relay(() => { if (client.ws.readyState === WebSocket.OPEN) client.ws.send(json(frame)) })
  }

  // ── devices ──────────────────────────────────────────────────────────────────────────────────

  private attachDevice(ws: WebSocket, by: FakeMachine, sendOnly: boolean): void {
    const device: Device = { ws, selected: '', conns: new Map(), by, sendOnly, dials: null }
    for (const machineId of this.machines.keys()) {
      const connId = `device:${randomUUID()}`
      device.conns.set(machineId, connId)
      this.connOwners.set(connId, { device, machineId })
    }
    this.devices.add(device)
    this.generation++
    for (const machineId of this.machines.keys()) this.sendClients(machineId)
    // The real one's connect-time list: a send-only lane asks for none.
    this.sendStatuses(device)
    ws.on('message', (raw, binary) => { if (!binary) this.fromDevice(device, raw) })
    ws.on('close', () => {
      this.devices.delete(device)
      this.generation++
      for (const [machineId, connId] of device.conns) {
        this.connOwners.delete(connId)
        this.sendNode(machineId, connId, { type: '__client_disconnected', payload: {} })
        this.sendClients(machineId)
      }
    })
  }

  private fromDevice(device: Device, raw: RawData): void {
    let frame: Frame
    try { frame = JSON.parse(raw.toString()) as Frame } catch { return }
    const type = frame.type ?? ''
    if (type === 'device_hello') {
      // Only a CLI's full socket says its computer's dials; a send-only lane's hello gives it none.
      if (!this.old && !device.sendOnly && frame.payload?.chip === 'harness-cli') device.dials = helloDials(frame.payload.dials)
      return
    }
    if (type === 'ping') return
    if (type === 'machines_watch') {
      this.sendStatuses(device)
      return
    }
    if (type === 'machine_select') {
      const machineId = String(frame.payload?.machineId ?? '')
      if (!this.machines.has(machineId)) {
        this.sendDevice(device, { type: 'machine_select_error', payload: { error: 'NOT_YOUR_MACHINE' } })
        return
      }
      device.selected = machineId
      this.sendDevice(device, { type: 'machine_selected', payload: { machineId } })
      return
    }
    if (type === 'machine_deselect') { device.selected = ''; return }
    // Everything else is for a machine: the one it is tagged for, or the one selected. Never answered
    // here: a node that is not connected leaves it unanswered, as the real hub does.
    const machineId = frame.machineId && device.conns.has(frame.machineId) ? frame.machineId : device.selected
    const connId = device.conns.get(machineId)
    this.deviceSent.push(frame)
    if (connId) this.sendNode(machineId, connId, frame)
  }

  /** What a machine sends up to a device, later by `slowUp` if the machine is slow: equal delays fire in order. */
  private upToDevice(device: Device, machineId: string, frame: Frame): void {
    const late = this.slowUp.get(machineId) ?? 0
    if (late <= 0) { this.sendDevice(device, frame); return }
    const held = setTimeout(() => { this.heldUp.delete(held); this.sendDevice(device, frame) }, late)
    this.heldUp.add(held)
  }

  private sendDevice(device: Device, frame: Frame): void {
    if (device.ws.readyState === WebSocket.OPEN) device.ws.send(json(frame))
  }
}
