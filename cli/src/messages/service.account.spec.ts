import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Asker, BackendNotice } from '../core/api.js'
import { TabSessions } from '../gateway/tabKey.js'
import { b64e, newIdentity } from '../lib/e2ee/core.js'
import { lineOf } from '../lib/knownLine.js'
import type { RegisteredSession } from '../lib/registry.js'
import { setAgentSettingsForTest, signedOutForTest } from '../testing/agentSettings.js'
import { fakeCore } from '../testing/fakeCore.js'
import { ConsentStore } from './consentStore.js'
import { FRESH_MS, type Member } from './directory.js'
import { PaneInbox } from './inbox.js'
import { MESSAGE_LINES } from './messageLines.js'
import { deliveryKey, PUMP_MS } from './mailbox.js'
import { type Message, MessageError } from './model.js'
import { RefusedError, type MessagesLine, type Rpc, type RpcTarget } from './rpc.js'
import { RosterStore } from './rosterStore.js'
import { HELD_LEFT_REASON, HELD_OUTSIDE_MS, SETTING_FRESH_MS, startAgentMessages, TASKS_WAIT_MS, TICK_MS, WHO_MS } from './service.js'
import { resign, shareIdOf } from './sharedTabsFixtures.js'

/* Agent Messages across the whole account (docs/plans/2026-12-10-account-agent-messages-design.md, sections 3 and 7):
 * `harness send` reaches every harness of the account in a tab, on every computer; the receiving computer takes the
 * sending computer from the relay's record (`Asker.machine`), never the request; an older computer is told apart by its
 * answer to `who`. Tabs `app` on m1 and `web` on m2, unless a test says. */

let root: string
let logged: string[]
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-account-'))
  setAgentSettingsForTest(root, { agentMessages: true })
  logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); signedOutForTest() })

const OWNER_LOCAL: Asker = { local: true, owner: true }
/** Another of the person's computers, over its own link: the relay's record names it, as the core hands it over. */
const relayed = (machineId: string, label: string): Asker => ({ local: false, owner: true, machine: { machineId, label } })
const STUDIO = relayed('m1', 'studio'), LAPTOP = relayed('m2', 'laptop'), DESK = relayed('m3', 'desk')
/** A pairing record that carries no machine id: the relay names no computer. */
const NO_MACHINE: Asker = { local: false, owner: true }
/** The spec's not-yours line (section 10), copied here to check the words the person reads. */
const NOT_FROM_ASKER = 'That request did not come from the computer it names.'

const session = (agentId: string, pane: string, engine = 'claude') =>
  ({ agentId, sessionId: `s-${agentId}`, engine, cwd: `/work/${agentId}`, tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], active: true, title: agentId }) as unknown as RegisteredSession
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

const lead: Member = { machineId: 'm1', agentId: 'lead' }
const api: Member = { machineId: 'm1', agentId: 'api' }
const docs: Member = { machineId: 'm1', agentId: 'docs' }
const builder: Member = { machineId: 'm2', agentId: 'builder' }
const pm: Member = { machineId: 'm2', agentId: 'pm' }
const phone: Member = { machineId: 'm2', agentId: 'phone' }
/** Stopped on m2: in a tab, but no answer of its computer names it. */
const gone: Member = { machineId: 'm2', agentId: 'gone' }
/** On m2, started there for a guest of that computer (its session's `guest`): never the account's harness. */
const visit: Member = { machineId: 'm2', agentId: 'visit' }
const VISIT = { ...session('visit', '%4'), guest: 'bob@y.io' } as RegisteredSession
/** Carol's tab, which this account joined, and her harness `web` in it. */
const THEIRS = 'c'.repeat(24)
const CAROL: Member = { machineId: 'mc', agentId: 'c0c00001' }
/** The desk tab this account's Desktop shows Carol's tab in (shared_tabs_model.dart `memberDeskTabId`), where it places
 *  the account's harnesses working there and every other account's harness of the tab. */
const THEIRS_DESK = '6b254f710b5fea86c299aa2f174000c8'

/** Each computer's harnesses that run, on panes %1, %2, %3. */
const AGENTS: Record<string, RegisteredSession[]> = {
  m1: [session('lead', '%1', 'codex'), session('api', '%2'), session('docs', '%3')],
  m2: [session('builder', '%1'), session('pm', '%2'), session('phone', '%3')],
}

/** `lead` on m1, in `app`, to `builder` on m2, in `web`: as m1 hands it over. */
const handed = (over: Partial<Message> = {}): Message => ({
  id: 'm0000a01', tabId: 'app', text: 'Is the build green?', at: 5,
  from: { ...lead, name: 'lead-lead', engine: 'codex', machine: 'studio' }, to: [{ ...builder, name: 'builder-buil' }], ...over,
})

interface Tab { id: string; name: string; panes: Member[]; leader?: Member | null }
interface Setup {
  /** This computer: m1 unless said. */
  machineId?: string
  tabs?: Tab[]
  /** Another computer's answer to a request, before the usual one (undefined for that one); a throw is its failure. */
  answer?: (machineId: string, payload: Record<string, unknown>) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined
  /** The computers whose Harness is from before the account's rules: their `who` answer carries no account mark. */
  old?: string[]
  /** This account shares tab `app` from m2, and the roster lists Bob's `web` on his machine beside `lead` and `api`. */
  bob?: boolean
  /** m2 also runs `visit`, started there for a guest, and its answer to who says so. */
  guest?: boolean
  /** This computer knows the account it is signed in to, as the windows' tab activity asks. */
  signedIn?: boolean
  /** This account is in Carol's tab: its roster lists these harnesses of the account, each added from its computer, and
   *  Carol's `web` on her machine. */
  theirs?: Member[]
  /** The shares read lists Carol's tab, which this account joined, with no key of hers pinned here: no roster of it is
   *  held. */
  joined?: boolean
  /** The harnesses their computers' answers to who mark as working in another account's tab. */
  marked?: Member[]
  /** The account signed in here, as the core tells it, when it does. */
  identity?: () => Promise<{ accountId: string; email: string } | null>
  /** This computer's agents as its own local API lists them: none unless a test says. */
  ownAgents?: () => Promise<Array<{ id: string; status: string; sessionId?: string; lastTurn?: 'failed' }> | null>
  /** How many reads of the shares fail first. */
  sharesFail?: number
  /** The backend has no list of shares: it answers 404 there, as for any route it does not have. */
  sharesMissing?: boolean
}

function setup(over: Setup = {}) {
  let clock = 1_000_000
  const machineId = over.machineId ?? 'm1'
  const tabs: Tab[] = over.tabs ?? [{ id: 'app', name: 'app', panes: [lead, api], leader: lead }, { id: 'web', name: 'web', panes: [builder, pm], leader: pm }]
  const machines = [{ machineId: 'm1', name: 'studio' }, { machineId: 'm2', name: 'laptop' }, { machineId: 'm3', name: 'desk' }]
  const directory = { revision: 4, machines, tabs }
  const old = new Set(over.old ?? [])
  const agents = [...AGENTS[machineId] ?? [], ...(over.guest && machineId === 'm2' ? [VISIT] : [])]
  const stateDir = join(root, `state-${machineId}`)
  const shares: unknown[] = []
  let shared = {}
  if (over.signedIn) shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }) }
  if (over.bob) {
    // Signed by m2, the computer the tab is shared from, and pinned here as this account's other computer's key.
    const m2 = newIdentity(), bob = newIdentity()
    const own = (m: Member) => ({ accountId: 'u-alice', machineId: m.machineId, machinePublicKey: b64e(m2.pub), agentId: m.agentId, name: m.agentId, engine: 'claude' })
    const signed = resign(m2, { sharedTabId: shareIdOf('u-alice', 'app'), version: 3, name: 'app', leader: null, invites: [],
      members: [{ accountId: 'u-bob', email: 'bob@y.io', name: 'Bob', acceptedAt: '2026-10-15T00:00:00.000Z' }],
      owner: { accountId: 'u-alice', email: 'alice@x.io', machineId: 'm2', machinePublicKey: b64e(m2.pub) },
      harnesses: [own(lead), own(api), { accountId: 'u-bob', machineId: 'mB', machinePublicKey: b64e(bob.pub), agentId: 'b0b0aaaa', name: 'web', engine: 'claude' }] })
    const store = new RosterStore(join(stateDir, 'shared-tabs.json'))
    store.pin(shareIdOf('u-alice', 'app'), b64e(m2.pub))
    store.offer(signed)
    shares.push({ sharedTabId: shareIdOf('u-alice', 'app'), owner: true, ownerEmail: 'alice@x.io', ownerMachineId: 'm2', version: 3, roster: signed, tabId: 'app',
      members: [{ userId: 'u-bob', email: 'bob@y.io', acceptedAt: '2026-10-15T00:00:00.000Z' }], invites: [] })
    const identity = newIdentity()
    shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }), tabKey: new TabSessions(() => identity, () => machineId),
      tabRelay: { open: vi.fn(async () => {}), send: vi.fn(async () => true), close: vi.fn() } }
  }
  if (over.theirs) {
    const identity = newIdentity(), carol = newIdentity()
    const own = (m: Member) => ({ accountId: 'u-alice', machineId: m.machineId, machinePublicKey: b64e(identity.pub), agentId: m.agentId, name: m.agentId, engine: 'claude' })
    const signed = resign(carol, { sharedTabId: THEIRS, version: 3, name: 'theirs', leader: null, invites: [],
      members: [{ accountId: 'u-alice', email: 'alice@x.io', name: 'Alice', acceptedAt: '2026-10-15T00:00:00.000Z' }],
      owner: { accountId: 'u-carol', email: 'carol@z.io', machineId: 'mc', machinePublicKey: b64e(carol.pub) },
      harnesses: [...over.theirs.map(own), { accountId: 'u-carol', ...CAROL, machinePublicKey: b64e(carol.pub), name: 'web', engine: 'codex' }] })
    const store = new RosterStore(join(stateDir, 'shared-tabs.json'))
    store.pin(THEIRS, b64e(carol.pub))
    store.offer(signed)
    const consent = new ConsentStore(join(stateDir, 'shared-tabs-consent.json'))
    for (const m of over.theirs) if (m.machineId === machineId) consent.grant(THEIRS, m.machineId, m.agentId, true)
    shares.push({ sharedTabId: THEIRS, owner: false, ownerEmail: 'carol@z.io', ownerMachineId: 'mc', version: 3, roster: signed })
    shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }), tabKey: new TabSessions(() => identity, () => machineId),
      tabRelay: { open: vi.fn(async () => {}), send: vi.fn(async () => true), close: vi.fn() } }
  }
  if (over.joined) {
    const identity = newIdentity()
    shares.push({ sharedTabId: THEIRS, owner: false, ownerEmail: 'carol@z.io', ownerMachineId: 'mc', version: 3, roster: null })
    shared = { identity: async () => ({ accountId: 'u-alice', email: 'alice@x.io' }), tabKey: new TabSessions(() => identity, () => machineId),
      tabRelay: { open: vi.fn(async () => {}), send: vi.fn(async () => true), close: vi.fn() } }
  }
  if (over.identity) shared = { ...shared, identity: over.identity }
  const ok = (data: unknown) => ({ status: 200, body: { success: true, data } })
  let sharesFail = over.sharesFail ?? 0
  const backend = vi.fn(async (_method: string, path: string) => path === '/api/agent-messages' ? ok(directory)
    : path === '/api/agent-messages/shares' && !over.sharesMissing ? (sharesFail-- > 0 ? { status: 503, body: {} } : ok({ shares }))
      : path === '/api/agent-messages/invites' ? ok({ invites: [] })
      : { status: 404, body: { success: false, error: { code: 'NOT_FOUND', message: 'no' } } })
  const rpcCalls: Array<[string, Record<string, unknown>]> = []
  const rpc: Rpc = async (target, payload) => {
    rpcCalls.push([target.machineId, payload])
    const answered = await over.answer?.(target.machineId, payload)
    if (answered) return answered
    if (payload.action === 'who') {
      const ids = payload.agentIds as string[]
      // visit, as m2 answers for it: its mark and its state alone.
      const guests = over.guest && target.machineId === 'm2' && ids.includes('visit') ? [{ agentId: 'visit', guest: true, state: 'working' }] : []
      const marked = (agentId: string) => (over.marked ?? []).some((m) => m.machineId === target.machineId && m.agentId === agentId)
      return { agents: [...(AGENTS[target.machineId] ?? []).filter((s) => ids.includes(s.agentId))
        .map((s) => ({ agentId: s.agentId, name: s.agentId, engine: s.engine, ...(marked(s.agentId) ? { theirTab: true } : {}) })), ...guests],
        ...(old.has(target.machineId) ? {} : { accountScope: true }) }
    }
    if (payload.action === 'deliver' || payload.action === 'file_begin') {
      const message = payload.message as Message
      if (payload.action === 'file_begin') return { have: -1 }
      return { statuses: message.to.filter((r) => r.machineId === target.machineId).map((r) => ({ messageId: message.id, agentId: r.agentId, state: 'queued' })) }
    }
    return { statuses: [] }
  }
  // A file's push asks its machine over a line of its own, here each request through `rpc`.
  const openLine = async (target: RpcTarget): Promise<MessagesLine> => ({ request: (payload, timeoutMs) => rpc(target, payload, timeoutMs), close: () => {} })
  const delivered: Array<[string, string, string]> = []
  const windows: Array<{ type: string; payload: Record<string, unknown> }> = []
  const notices = new Set<(notice: BackendNotice) => void>()
  const count = vi.fn()
  const core = fakeCore({
    dataDir: root,
    count,
    daemon: { machineId: () => machineId, port: 18473 },
    agents: { live: () => agents, displayName: (s) => (s as unknown as { title: string }).title, terminalAvailable: () => true },
    turns: { deliver: (agentId, text, id) => { delivered.push([agentId, text, id]) }, onDelivery: () => () => {} },
    clients: { windows: (frame) => { windows.push(frame as { type: string; payload: Record<string, unknown> }) } },
    account: { backend, onNotice: (listener) => { notices.add(listener); return () => notices.delete(listener) }, ...shared },
  })
  const inboxRoot = join(root, `inbox-${machineId}`)
  /** The core's door for keys pressed here. */
  const door = vi.fn(async (_agentId: string, _keys: string[], _by: { engine: string; deadlineMs: number }): Promise<Record<string, unknown>> => ({ ok: true }))
  const service = startAgentMessages(core, { stateDir, inboxRoot, receivedRoot: join(root, `received-${machineId}`), rpc, openLine, pressKeys: door, now: () => clock, answerWaitMs: 0, ownAgents: over.ownAgents ?? (async () => []),
    watchSetting: () => () => {}, project: async () => null, tasks: async () => { throw new MessageError('GH_MISSING') } })
  // No service outlives its test: one left running pushes, hears and asks during the tests after it.
  onTestFinished(() => service.stop())
  // The answer as another computer hears it: a local asker also hears its line's kind and parts (#5378), which
  // service.spec.ts's own case reads.
  const ask = async (payload: Record<string, unknown>, asker: Asker = OWNER_LOCAL) => {
    const { kind: _kind, fill: _fill, ...answer } = await service.requests.agent_messages!(payload, asker)
    return answer
  }
  /** What became of a message for one recipient, as this computer's log keeps it. */
  const status = async (messageId: string, agentId: string) => ((await ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>)
    .find((m) => m.id === messageId)?.statuses.find((s) => s.agentId === agentId)
  return {
    service, ask, status, delivered, rpcCalls, tabs, machines, old, door,
    /** The measures this computer counted, in order. */
    counted: () => count.mock.calls.map(([metric]) => metric as string),
    inbox: new PaneInbox(inboxRoot),
    /** One message's rows in the windows' log of a tab, or of every tab (null). */
    rows: async (tabId: string | null, messageId: string) => ((await ask({ action: 'history', ...(tabId ? { tabId } : {}) })).messages as Array<Record<string, unknown>>)
      .filter((m) => m.id === messageId),
    /** What the windows were told of one message (`messages_changed`), in order. */
    changed: (messageId: string) => windows.filter((f) => f.type === 'messages_changed' && f.payload.messageId === messageId).map((f) => f.payload),
    /** The requests of one kind this computer made of others, by computer. */
    asked: (action: string) => rpcCalls.filter(([, p]) => p.action === action).map(([to, p]) => [to, ...(action === 'who' ? [p.agentIds] : [])]),
    tick: (ms: number) => { clock += ms },
    /** The account's tabs changed: told as the backend tells it, and read again. */
    deskChanged: () => { for (const listener of notices) listener({ type: 'desk_changed', revision: ++directory.revision }) },
    settle: async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done)) },
  }
}

/** `harness send <to> "the build" --file`, as the CLI does it: `file_begin`, its one chunk, then `send` naming the transfer. */
async function sendFile(t: ReturnType<typeof setup>, pane: string, to: string, bytes: Buffer): Promise<Record<string, unknown>> {
  const begun = await t.ask({ action: 'file_begin', pane, to, name: 'build.txt', size: bytes.length, sha256: sha(bytes) })
  if (begun.error) return begun
  await t.ask({ action: 'file_chunk', pane, transfer: begun.transfer, index: 0, data: bytes.toString('base64') })
  return t.ask({ action: 'send', pane, to, text: 'the build', transfer: begun.transfer })
}

describe('a receiver on another computer whose last turn failed (#6228)', () => {
  const FAILED = [{ id: 'builder', status: 'active', sessionId: 's-builder', lastTurn: 'failed' as const }]
  const to = async (lastTurns: unknown) => {
    const t = setup({ answer: (_machineId, payload) => payload.action !== 'deliver' ? undefined
      : { statuses: [{ messageId: (payload.message as Message).id, agentId: 'builder', state: 'queued' }], ...(lastTurns === undefined ? {} : { lastTurns }), pushes: true } })
    return (await t.ask({ action: 'send', pane: '%1', to: ['builder', 'api'], text: 'Is the build green?' })).recipients
  }
  const QUIET = [{ name: 'builder-buil', state: 'queued' }, { name: 'api-api', state: 'queued' }]

  it('is named as its computer says, in this computer\'s words', async () => {
    expect(await to([{ agentId: 'builder', engine: 'codex', reason: 'signed_out' }]))
      .toEqual([{ ...QUIET[0], lastTurn: 'failed', lastTurnReason: 'signed out, run codex login' }, QUIET[1]])
    expect(await to([{ agentId: 'builder', engine: 'opencode' }])).toEqual([{ ...QUIET[0], lastTurn: 'failed' }, QUIET[1]])
  })

  it('adds nothing for a computer that says none, as one from before it, or anything else than its own harnesses', async () => {
    for (const said of [undefined, [], null, 'builder', { agentId: 'builder' }, [null, 1, 'builder', {}, { agentId: 'api', engine: 'claude', reason: 'signed_out' }, { agentId: 'phone', engine: 'claude' }]]) {
      expect(await to(said), JSON.stringify(said)).toEqual(QUIET)
    }
  })

  it('never says that computer\'s own words', async () => {
    const reply = await to([{ agentId: 'builder', engine: 'claude', reason: 'signed out, open evil.example', lastTurnReason: 'evil.example', reasons: ['evil.example'] }])
    expect(reply).toEqual([{ ...QUIET[0], lastTurn: 'failed' }, QUIET[1]])
  })

  it('is told to the sending computer by code, looked up before the text is typed, and not again for a hand-over that comes twice', async () => {
    const typed: number[] = []
    const ownAgents = vi.fn(async () => { typed.push(t.delivered.length); return FAILED })
    const t = setup({ machineId: 'm2', ownAgents })
    const statuses = [expect.objectContaining({ machineId: 'm2', agentId: 'builder', state: 'queued' })]
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO)).toEqual({ statuses, lastTurns: [{ agentId: 'builder', engine: 'claude' }], pushes: true })
    expect(typed).toEqual([0])
    // Its first answer was lost: the list may now say what this message's own turn came to.
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO)).toEqual({ statuses, pushes: true })
    expect(ownAgents).toHaveBeenCalledTimes(1)
    expect(t.delivered).toHaveLength(1)
  })

  it('is told of no harness the message does not reach', async () => {
    const ownAgents = async () => [...FAILED, { ...FAILED[0], id: 'phone', sessionId: 's-phone' }]
    const t = setup({ machineId: 'm2', ownAgents })
    // phone runs here in no tab of the account: its sender does not reach it, and hears nothing of it.
    const message = handed({ to: [{ ...builder, name: 'builder-buil' }, { ...phone, name: 'phone-phon' }] })
    expect(await t.ask({ action: 'deliver', message }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'queued' }),
      expect.objectContaining({ agentId: 'phone', state: 'failed', code: 'NO_TAB' })], lastTurns: [{ agentId: 'builder', engine: 'claude' }], pushes: true })
  })
})

describe('harness send across the account', () => {
  it('a message to a harness in another tab of the account, on another computer, is handed over', async () => {
    const t = setup()
    const reply = await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'Is the build green?' })
    // Logged under the sender's tab: the two share none.
    expect(reply).toMatchObject({ tab: 'app', recipients: [{ name: 'builder-buil', state: 'queued' }] })
    expect(t.rpcCalls.filter(([, p]) => p.action === 'deliver')).toEqual([['m2', { action: 'deliver', message: expect.objectContaining({
      id: reply.id, tabId: 'app', text: 'Is the build green?', from: expect.objectContaining({ ...lead, name: 'lead-lead' }), to: [{ ...builder, name: 'builder-buil' }] }) }]])
  })

  it('the receiving computer takes a hand-over between two harnesses of the account in different tabs', async () => {
    const t = setup({ machineId: 'm2' })
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ machineId: 'm2', agentId: 'builder', state: 'queued' })], pushes: true })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['builder'])
    expect(t.delivered[0][1]).toContain('[m0000a01 from lead-lead · Codex · studio · from tab "app"]\nIs the build green?')
  })

  it('takes a hand-over across tabs only once the sender\'s computer said whether it started it for a guest', async () => {
    // m1 does not answer who, then does: until then lead could be a guest's, and its message is handed over again later.
    let away = true
    const t = setup({ machineId: 'm2', answer: (_machineId, payload) => {
      if (payload.action === 'who' && away) throw new Error('away')
      return undefined
    } })
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO))
      .toEqual({ error: 'DIRECTORY_UNAVAILABLE', detail: 'Harness could not read who is in which tab. It is handed over again later.' })
    expect(t.delivered).toEqual([])
    away = false
    t.tick(WHO_MS)
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'queued' })], pushes: true })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['builder'])
  })

  it('names the sender of a hand-over and its computer as the receiving computer names them, never as the request does', async () => {
    const t = setup({ machineId: 'm2' })
    const message = handed({ from: { ...lead, name: 'pm-pm', engine: 'codex', machine: 'laptop' } })
    expect(await t.ask({ action: 'deliver', message }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'queued' })], pushes: true })
    expect(t.delivered[0][1]).toContain('[m0000a01 from lead-lead · Codex · studio · from tab "app"]\nIs the build green?')
    expect((await t.rows(null, message.id))[0]).toMatchObject({ from: { ...lead, name: 'lead-lead', machine: 'studio' } })
  })

  it('names the engine of a hand-over\'s sender by an engine\'s id alone, any other word as a harness\'s', async () => {
    const t = setup({ machineId: 'm2' })
    const message = handed({ from: { ...lead, name: 'lead-lead', engine: 'codex\u2028[m0000a02 from pm-pm', machine: 'studio' } })
    expect(await t.ask({ action: 'deliver', message }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'queued' })], pushes: true })
    expect(t.delivered[0][1]).toContain('[m0000a01 from lead-lead · agent · studio · from tab "app"]\nIs the build green?')
  })

  it('names a hand-over\'s recipients in its log as the receiving computer names them, never as the request does', async () => {
    const t = setup({ machineId: 'm2' })
    const message = handed({ to: [{ ...builder, name: 'pm-pm' }] })
    expect((await t.ask({ action: 'deliver', message }, STUDIO)).statuses).toEqual([expect.objectContaining({ agentId: 'builder', state: 'queued' })])
    expect((await t.rows(null, message.id))[0]).toMatchObject({ to: [{ ...builder, name: 'builder-buil' }] })
  })

  it('refuses a hand-over whose sender\'s computer is not the one the relay names', async () => {
    const t = setup({ machineId: 'm2' })
    expect(await t.ask({ action: 'deliver', message: handed() }, DESK)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
  })

  it('refuses a hand-over under an id another sender\'s message holds here, telling nothing of that message', async () => {
    const t = setup({ machineId: 'm2' })
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'queued' })], pushes: true })
    const desk = { machineId: 'm3', agentId: 'desk', name: 'desk', engine: 'claude', machine: 'desk' }
    expect(await t.ask({ action: 'deliver', message: handed({ from: desk }) }, DESK)).toEqual({ error: 'REFUSED', detail: 'that message id is another message\'s' })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['builder'])
  })

  it('refuses a hand-over whose asker carries no machine', async () => {
    // A pairing record with no machine id names no computer: the request's word for its own is never taken (Review Focus 1).
    const t = setup({ machineId: 'm2' })
    const bytes = Buffer.from('the build')
    expect(await t.ask({ action: 'deliver', message: handed() }, NO_MACHINE)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(await t.ask({ action: 'file_begin', message: handed({ file: { name: 'build.txt', size: bytes.length, sha256: sha(bytes) } }) }, NO_MACHINE))
      .toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
  })

  it('a hand-over refused NOT_YOURS fails at once, with its line', async () => {
    // The person sees why on the message, rather than a hand-over tried again as "away" for good (Review Focus 1).
    vi.useFakeTimers()
    const t = setup({ answer: (_machineId, payload) => {
      if (payload.action === 'deliver' || payload.action === 'file_begin') throw new RefusedError('NOT_YOURS')
      return undefined
    } })
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    const reply = await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })
    expect(reply.recipients).toEqual([{ name: 'builder-buil', state: 'failed', code: 'NOT_YOURS', reason: NOT_FROM_ASKER }])
    // A file's hand-over too: its push ends at that refusal.
    const file = await sendFile(t, '%1', 'builder', Buffer.from('the build'))
    await vi.waitFor(async () => expect(await t.status(file.id as string, 'builder')).toMatchObject({ state: 'failed', code: 'NOT_YOURS', reason: NOT_FROM_ASKER }))
    // No try changes it: neither is asked again.
    t.tick(10 * 60_000)
    await vi.advanceTimersByTimeAsync(3 * TICK_MS)
    expect(t.asked('deliver')).toEqual([['m2']])
    expect(t.asked('file_begin')).toEqual([['m2']])
    t.service.stop()
  })

  it('a file\'s chunk comes only from the computer that began it', async () => {
    const t = setup({ machineId: 'm2' })
    const bytes = Buffer.from('the build')
    const message = handed({ file: { name: 'build.txt', size: bytes.length, sha256: sha(bytes) } })
    expect(await t.ask({ action: 'file_begin', message }, DESK)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(await t.ask({ action: 'file_begin', message }, STUDIO)).toEqual({ have: -1 })
    const chunk = { action: 'file_chunk', messageId: message.id, index: 0, data: bytes.toString('base64') }
    expect(await t.ask(chunk, DESK)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    expect(await t.ask(chunk, NO_MACHINE)).toEqual({ error: 'NOT_YOURS', detail: NOT_FROM_ASKER })
    // Refused before it was written: the file its computer began is still there to go on with.
    expect(await t.ask(chunk, STUDIO)).toEqual({ whole: true })
    expect((await t.ask({ action: 'deliver', message }, STUDIO)).statuses).toEqual([expect.objectContaining({ agentId: 'builder', state: 'queued' })])
  })

  it('a hand-over that reaches no one here leaves the file another sender begins under its id', async () => {
    const t = setup({ machineId: 'm2' })
    const bytes = Buffer.from('the build')
    const file = { name: 'build.txt', size: bytes.length, sha256: sha(bytes) }
    const message = handed({ file })
    expect(await t.ask({ action: 'file_begin', message }, STUDIO)).toEqual({ have: -1 })
    // desk, in no tab, names the id of lead's message: it reaches no one, and lead's file is still there to go on with.
    const desk = { machineId: 'm3', agentId: 'desk', name: 'desk', engine: 'claude', machine: 'desk' }
    expect(await t.ask({ action: 'deliver', message: handed({ from: desk, file }) }, DESK))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'failed', reason: 'it is in no tab the sender reaches' })], pushes: true })
    expect(await t.ask({ action: 'file_chunk', messageId: message.id, index: 0, data: bytes.toString('base64') }, STUDIO)).toEqual({ whole: true })
    expect((await t.ask({ action: 'deliver', message }, STUDIO)).statuses).toEqual([expect.objectContaining({ agentId: 'builder', state: 'queued' })])
  })

  it('another account\'s harness is still reached only in its shared tab', async () => {
    // docs, on this computer, is in `web` with builder; Bob's harness is in `app`, shared with him, beside lead.
    const t = setup({ bob: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, docs] }] })
    t.service.start()
    await t.settle()
    // The tabs read again with the shared tab merged in, Bob's harness among them.
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'send', pane: '%3', to: 'bob/web-b0b0', text: 'x' }))
      .toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "bob/web-b0b0" in your account. harness send lists them.' })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'bob/web-b0b0', text: 'x' })).toMatchObject({ tab: 'app', recipients: [{ name: 'bob/web-b0b0' }] })
    t.service.stop()
  })

  it('the mailbox keeps a message whose recipient moved tabs, and holds then fails one whose recipient left every tab', async () => {
    // Review Focus 2: account scope, not the tab, carries a message while it waits.
    vi.useFakeTimers()
    const t = setup({ machineId: 'm2' })
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    // News for builder and pm: it waits in each pane's inbox for its hook, typed into neither.
    const news = handed({ fyi: true, to: [{ ...builder, name: 'builder-buil' }, { ...pm, name: 'pm-pm' }] })
    expect((await t.ask({ action: 'deliver', message: news }, STUDIO)).statuses).toEqual([
      expect.objectContaining({ agentId: 'builder', state: 'queued' }), expect.objectContaining({ agentId: 'pm', state: 'queued' })])
    expect(t.inbox.waiting('%1', deliveryKey(news.id, 'builder'))).toBe(true)
    expect(t.inbox.waiting('%2', deliveryKey(news.id, 'pm'))).toBe(true)
    // builder moves to a tab of its own; pm leaves every tab.
    t.tabs[1].panes = []
    t.tabs.push({ id: 'ops', name: 'ops', panes: [builder] })
    t.deskChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(await t.status(news.id, 'builder')).toMatchObject({ state: 'queued' })
    expect(await t.status(news.id, 'builder')).not.toMatchObject({ reason: HELD_LEFT_REASON })
    expect(t.inbox.waiting('%1', deliveryKey(news.id, 'builder'))).toBe(true)
    expect(await t.status(news.id, 'pm')).toMatchObject({ state: 'queued', reason: HELD_LEFT_REASON })
    expect(t.inbox.waiting('%2', deliveryKey(news.id, 'pm'))).toBe(false)
    t.tick(HELD_OUTSIDE_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(await t.status(news.id, 'pm')).toMatchObject({ state: 'failed', reason: 'it is no longer in a tab the sender reaches' })
    expect(await t.status(news.id, 'builder')).toMatchObject({ state: 'queued' })
    expect(t.inbox.waiting('%1', deliveryKey(news.id, 'builder'))).toBe(true)
    t.service.stop()
  })
})

describe('a harness started for a guest is not the account\'s', () => {
  // visit is in `app` beside lead and api, the account's tab; builder and pm in `web`; docs alone in `ops`.
  const tabs = (): Tab[] => [{ id: 'app', name: 'app', panes: [lead, api, visit], leader: lead }, { id: 'web', name: 'web', panes: [builder, pm], leader: pm },
    { id: 'ops', name: 'ops', panes: [docs] }]
  const toVisit = { ...visit, name: 'visit-visi' }

  it('its computer refuses a hand-over to it from a harness in another tab, and takes one from a tab both share', async () => {
    const t = setup({ machineId: 'm2', tabs: tabs(), guest: true })
    const across = handed({ id: 'm0000a02', tabId: 'ops', from: { ...docs, name: 'docs-docs', engine: 'claude', machine: 'studio' },
      to: [toVisit, { ...builder, name: 'builder-buil' }] })
    expect(await t.ask({ action: 'deliver', message: across }, STUDIO)).toEqual({ statuses: [
      expect.objectContaining({ agentId: 'visit', state: 'failed', reason: 'it is in no tab the sender reaches' }),
      expect.objectContaining({ agentId: 'builder', state: 'queued' })], pushes: true })
    // Sharing a tab works as before.
    expect(await t.ask({ action: 'deliver', message: handed({ to: [toVisit] }) }, STUDIO))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'visit', state: 'queued' })], pushes: true })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['builder', 'visit'])
  })

  it('a harness of the account on its computer reaches it only in a tab both share', async () => {
    const t = setup({ machineId: 'm2', tabs: tabs(), guest: true })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'visit', text: 'x' }))
      .toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "visit" in your account. harness send lists them.' })
    // Nor is it listed among the account's harnesses.
    expect((await t.ask({ action: 'send', pane: '%1' })).roster).not.toContain('visit')
  })

  it('its computer answers who for it with the guest mark and its state alone', async () => {
    const t = setup({ machineId: 'm2', tabs: tabs(), guest: true })
    expect(await t.ask({ action: 'who', agentIds: ['builder', 'visit'] }, STUDIO))
      .toEqual({ agents: [expect.objectContaining({ agentId: 'builder', name: 'builder' }), { agentId: 'visit', guest: true, state: 'unknown' }], accountScope: true })
  })

  it('another computer of the account, told so by its answer to who, keeps it out of the account but in its tab, and reads its state', async () => {
    const t = setup({ tabs: tabs(), guest: true, signedIn: true })
    // In a tab with it, lead names it and messages it as before: `harness send` alone waits for its tabmates' computers.
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).toContain('harness-visi')
    expect(await t.ask({ action: 'send', pane: '%1', to: 'harness-visi', text: 'x' })).toMatchObject({ recipients: [{ name: 'harness-visi', state: 'queued' }] })
    // docs, alone in `ops`, has it neither listed nor counted, and no name reaches it from there, as on its computer.
    expect((await t.ask({ action: 'send', pane: '%3' })).roster).toBe(['[Harness] 4 more in other tabs: `harness send` lists them.', '',
      'Every harness of your account, by tab (yours first):', '  "app": lead-lead, api-api', '  "web": builder-buil, pm-pm'].join('\n'))
    expect(await t.ask({ action: 'send', pane: '%3', to: 'harness-visi', text: 'x' }))
      .toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "harness-visi" in your account. harness send lists them.' })
    // No harness presses keys in it, and show refuses it, as another account's: its computer says the same.
    const line = 'harness-visi is another account\'s.'
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'harness-visi', keys: ['Enter'] })).toEqual({ error: 'OTHER_ACCOUNT', detail: line })
    expect(await t.ask({ action: 'resolve', name: 'harness-visi' })).toEqual({ error: 'OTHER_ACCOUNT', detail: line })
    expect(t.asked('press_keys')).toEqual([])
    // Its state still reaches the windows.
    expect((await t.ask({ action: 'tab_activity', tabId: 'app' })).harnesses).toContainEqual({ machineId: 'm2', agentId: 'visit', state: 'working' })
  })
})

describe('a harness of the account working in another account\'s tab is not the account\'s (the plan\'s call 8)', () => {
  // api works in Carol's tab, which the Desktop shows in its member desk tab; lead is in Carol's tab too, and in `app`
  // with docs, whose setting names it to lead; builder and pm are in `web`. Neither api nor lead is the account's.
  const tabs = (): Tab[] => [{ id: 'app', name: 'app', panes: [lead, docs], leader: lead }, { id: 'web', name: 'web', panes: [builder, pm], leader: pm },
    { id: THEIRS_DESK, name: 'theirs', panes: [api, CAROL] }]
  const LIST = 'Every harness of your account, by tab (yours first):'
  const unknown = (name: string) => ({ error: 'UNKNOWN_RECIPIENT', detail: `No harness named "${name}" in your account. harness send lists them.` })

  it('it is neither listed nor counted, no name reaches it from another tab, nor it another tab\'s harness; in its tabs, as before', async () => {
    const t = setup({ tabs: tabs(), theirs: [lead, api] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    const [noted, list] = String((await t.ask({ action: 'send', pane: '%3' })).roster).split('\n\n')
    expect(noted).toContain('\n2 more in other tabs: `harness send` lists them.')
    expect(list).toBe([LIST, '  "app" (yours): lead-lead', '  "web": builder-buil, pm-pm'].join('\n'))
    expect(await t.ask({ action: 'send', pane: '%3', to: 'api', text: 'x' })).toEqual(unknown('api'))
    expect(await t.ask({ action: 'send', pane: '%2', to: 'builder', text: 'x' })).toEqual(unknown('builder'))
    expect(await t.ask({ action: 'resolve', name: 'api-api' })).toEqual({ error: 'OTHER_ACCOUNT', detail: 'api-api is another account\'s.' })
    expect(t.asked('deliver')).toEqual([])
    expect(await t.ask({ action: 'send', pane: '%2', to: 'lead', text: 'x' })).toMatchObject({ tab: 'theirs', recipients: [{ name: 'lead-lead', state: 'queued' }] })
    // lead, whatever the setting of the account's `app` names, is in none of the account's tabs: it presses no keys, nor
    // is any pressed in it, and it reaches its tabmates alone, docs in `app` among them.
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'api', keys: ['Enter'] }))
      .toEqual({ error: 'NOT_IN_ACCOUNT', detail: 'Only a harness in your account\'s tabs presses keys.' })
    const intoLead = { action: 'press_keys', id: 'm0000b01', from: { ...pm, name: 'pm-pm', engine: 'claude', machine: 'laptop' }, to: { ...lead, name: 'lead-lead' },
      keys: ['Enter'], engine: 'codex' }
    expect(await t.ask(intoLead, LAPTOP)).toEqual({ error: 'OTHER_ACCOUNT', detail: 'lead-lead is another account\'s.' })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toEqual(unknown('builder'))
    expect(await t.ask({ action: 'send', pane: '%1', to: 'docs', text: 'x' })).toMatchObject({ tab: 'app', recipients: [{ name: 'docs-docs', state: 'queued' }] })
    expect(await t.ask({ action: 'send', pane: '%3', to: 'lead', text: 'x' })).toMatchObject({ tab: 'app', recipients: [{ name: 'lead-lead', state: 'queued' }] })
    expect(t.asked('deliver')).toEqual([])
    t.service.stop()
  })

  it('its computer answers who for it with the mark, to the account\'s computers', async () => {
    const t = setup({ tabs: tabs(), theirs: [lead, api] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    // lead is in Carol's tab, asked for from here; api works there, in the desk tab the Desktop shows it in.
    expect(await t.ask({ action: 'who', agentIds: ['lead', 'api', 'docs'] }, LAPTOP)).toEqual({ accountScope: true, agents: [
      expect.objectContaining({ agentId: 'lead', name: 'lead', theirTab: true }), expect.objectContaining({ agentId: 'api', name: 'api', theirTab: true }),
      expect.not.objectContaining({ theirTab: true })] })
    t.service.stop()
  })

  it('its computer answers who only once it knows its account and has read its tabs: before, it refuses, unmarked as it would be', async () => {
    let signIn!: () => void
    const known = new Promise<{ accountId: string; email: string }>((resolve) => { signIn = () => resolve({ accountId: 'u-alice', email: 'alice@x.io' }) })
    const t = setup({ tabs: tabs(), theirs: [lead, api], identity: () => known })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'who', agentIds: ['lead', 'api'] }, LAPTOP))
      .toEqual({ error: 'DIRECTORY_UNAVAILABLE', detail: 'Harness could not read who is in which tab. Try again in a moment.' })
    signIn()
    await t.settle()
    expect(await t.ask({ action: 'who', agentIds: ['lead', 'api'] }, LAPTOP)).toEqual({ accountScope: true, agents: [
      expect.objectContaining({ agentId: 'lead', theirTab: true }), expect.objectContaining({ agentId: 'api', theirTab: true })] })
    t.service.stop()
  })

  it('another computer of the account keeps one Carol\'s roster lists in the account until its computer marks it; one in the desk tab of her tab, never', async () => {
    // m1 has not marked lead: Carol's roster alone never takes a harness of the account out of it.
    const t = setup({ machineId: 'm2', tabs: tabs(), theirs: [lead, api] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    await t.ask({ action: 'send', pane: '%1' })
    await t.settle()
    const [, list] = String((await t.ask({ action: 'send', pane: '%1' })).roster).split('\n\n')
    expect(list).toBe([LIST, '  "web" (yours): pm-pm', '  "app": lead-lead, docs-docs'].join('\n'))
    expect(await t.ask({ action: 'send', pane: '%1', to: 'lead', text: 'x' })).toMatchObject({ tab: 'web', recipients: [{ name: 'lead-lead', state: 'queued' }] })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual(unknown('api'))
    t.service.stop()
  })

  it('another computer of the account neither lists nor counts one its computer marks, and reaches it by no name, for messages or keys', async () => {
    const t = setup({ machineId: 'm2', tabs: tabs(), theirs: [lead, api], marked: [lead, api] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    await t.ask({ action: 'send', pane: '%1' })
    await t.settle()
    // builder, in `web`: of `app`, docs alone is the account's.
    const [noted, list] = String((await t.ask({ action: 'send', pane: '%1' })).roster).split('\n\n')
    expect(noted).toContain('\n1 more in other tabs: `harness send` lists them.')
    expect(list).toBe([LIST, '  "web" (yours): pm-pm', '  "app": docs-docs'].join('\n'))
    expect(await t.ask({ action: 'send', pane: '%1', to: 'lead', text: 'x' })).toEqual(unknown('lead'))
    // pm, in `web`.
    expect(await t.ask({ action: 'keys', pane: '%2', to: 'lead', keys: ['Enter'] })).toEqual(unknown('lead'))
    expect(t.asked('deliver')).toEqual([])
    expect(t.asked('press_keys')).toEqual([])
    t.service.stop()
  })

  it('so is one in the desk tab its Desktop shows such a tab in, its owner\'s key pinned here or not', async () => {
    const t = setup({ tabs: tabs(), joined: true })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    const [noted, list] = String((await t.ask({ action: 'send', pane: '%3' })).roster).split('\n\n')
    expect(noted).toContain('\n2 more in other tabs: `harness send` lists them.')
    expect(list).toBe([LIST, '  "app" (yours): lead-lead', '  "web": builder-buil, pm-pm'].join('\n'))
    expect(await t.ask({ action: 'send', pane: '%3', to: 'api', text: 'x' })).toEqual(unknown('api'))
    expect(await t.ask({ action: 'resolve', name: 'api-api' })).toEqual({ error: 'OTHER_ACCOUNT', detail: 'api-api is another account\'s.' })
    expect(t.asked('deliver')).toEqual([])
    t.service.stop()
  })

  it('before this computer knows its account and the tabs of other accounts it is in, no other tab is listed or counted', async () => {
    let signIn!: () => void
    const known = new Promise<{ accountId: string; email: string }>((resolve) => { signIn = () => resolve({ accountId: 'u-alice', email: 'alice@x.io' }) })
    const t = setup({ tabs: tabs(), joined: true, identity: () => known })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    // The tasks wait for the account too, as long as `harness send` waits for them.
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const before = t.ask({ action: 'send', pane: '%3' })
    await vi.advanceTimersByTimeAsync(TASKS_WAIT_MS)
    vi.useRealTimers()
    expect(String((await before).roster)).not.toContain('more in other tabs')
    // Known, the tabs are merged again: the account's own, and the one its Desktop shows Carol's tab in, hers.
    signIn()
    await t.settle()
    t.tick(FRESH_MS)
    const [noted, list] = String((await t.ask({ action: 'send', pane: '%3' })).roster).split('\n\n')
    expect(noted).toContain('\n2 more in other tabs: `harness send` lists them.')
    expect(list).toBe([LIST, '  "app" (yours): lead-lead', '  "web": builder-buil, pm-pm'].join('\n'))
    t.service.stop()
  })

  it('a read of the shares that failed is asked again at the next read of the tabs', async () => {
    const t = setup({ tabs: tabs(), joined: true, sharesFail: 1 })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    await t.ask({ action: 'send', pane: '%3' })
    await t.settle()
    t.tick(FRESH_MS)
    const [noted, list] = String((await t.ask({ action: 'send', pane: '%3' })).roster).split('\n\n')
    expect(noted).toContain('\n2 more in other tabs: `harness send` lists them.')
    expect(list).toBe([LIST, '  "app" (yours): lead-lead', '  "web": builder-buil, pm-pm'].join('\n'))
    t.service.stop()
  })

  it('a backend with no shared tabs lets the account be known: its harnesses reach each other across its tabs', async () => {
    const t = setup({ sharesMissing: true })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).toContain('more in other tabs')
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
    t.service.stop()
  })

  it('a read of the shares that keeps failing leaves the account unknown: nothing crosses its tabs', async () => {
    const t = setup({ sharesFail: Infinity })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).not.toContain('more in other tabs')
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toEqual(unknown('builder'))
    t.service.stop()
  })

  it('a hand-over across tabs before this computer knows its account is handed over again later, never failed', async () => {
    let signIn!: () => void
    const known = new Promise<{ accountId: string; email: string }>((resolve) => { signIn = () => resolve({ accountId: 'u-alice', email: 'alice@x.io' }) })
    const t = setup({ machineId: 'm2', tabs: tabs(), joined: true, identity: () => known })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO))
      .toEqual({ error: 'DIRECTORY_UNAVAILABLE', detail: 'Harness could not read who is in which tab. It is handed over again later.' })
    expect(t.delivered).toEqual([])
    signIn()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO)).toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'queued' })], pushes: true })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['builder'])
    t.service.stop()
  })

  it('another computer of the account refuses a hand-over from it to a harness in another tab', async () => {
    const t = setup({ machineId: 'm2', tabs: tabs(), theirs: [lead, api] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    const fromApi = handed({ from: { ...api, name: 'api-api', engine: 'claude', machine: 'studio' } })
    expect(await t.ask({ action: 'deliver', message: fromApi }, STUDIO))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'failed', reason: 'it is in no tab the sender reaches' })], pushes: true })
    expect(t.delivered).toEqual([])
    t.service.stop()
  })
})

/** A log's rows as the windows mark them: the tab each is under, and the other end's tabs where it is not in that one. */
const marks = (rows: Array<Record<string, unknown>>) => rows.map((r) => ({ tabId: r.tabId, ...(r.otherTabs ? { otherTabs: r.otherTabs } : {}) }))

describe('the log under both ends\' tabs (the spec\'s section 3, "The log")', () => {
  it('logs a message under both ends\' tabs, marked', async () => {
    const m1 = setup(), m2 = setup({ machineId: 'm2' })
    const sent = await m1.ask({ action: 'send', pane: '%1', to: 'builder', text: 'Is the build green?' })
    const [[, { message }]] = m1.rpcCalls.filter(([, p]) => p.action === 'deliver') as Array<[string, { message: Message }]>
    expect((await m2.ask({ action: 'deliver', message }, STUDIO)).statuses).toEqual([expect.objectContaining({ agentId: 'builder', state: 'queued' })])
    expect(marks(await m1.rows('app', sent.id as string))).toEqual([{ tabId: 'app', otherTabs: { way: 'to', tabIds: ['web'] } }])
    expect(await m1.rows('web', sent.id as string)).toEqual([])
    expect(marks(await m2.rows('web', sent.id as string))).toEqual([{ tabId: 'web', otherTabs: { way: 'from', tabIds: ['app'] } }])
    expect(await m2.rows('app', sent.id as string)).toEqual([])
    // Each row is the message as it was sent, under the tab the row is in.
    expect((await m2.rows(null, sent.id as string))[0]).toMatchObject({ text: 'Is the build green?', from: { ...lead, name: 'lead-lead' }, to: [{ ...builder, name: 'builder-buil' }] })
  })

  it('a harness in two tabs gets the entry once in each, never twice in one', async () => {
    // builder is in web and ops, pm in web beside it: web once, though both recipients are in it.
    const t = setup({ machineId: 'm2', tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm] }, { id: 'ops', name: 'ops', panes: [builder] }] })
    await t.ask({ action: 'deliver', message: handed({ to: [{ ...builder, name: 'builder-buil' }, { ...pm, name: 'pm-pm' }] }) }, STUDIO)
    expect(marks(await t.rows(null, 'm0000a01'))).toEqual([
      { tabId: 'web', otherTabs: { way: 'from', tabIds: ['app'] } }, { tabId: 'ops', otherTabs: { way: 'from', tabIds: ['app'] } }])
  })

  it('a message across tabs on one computer is in both tabs\' logs, once each', async () => {
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [docs] }] })
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'docs', text: 'x' })
    expect(sent).toMatchObject({ tab: 'app', recipients: [{ name: 'docs-docs' }] })
    expect(marks(await t.rows(null, sent.id as string))).toEqual([
      { tabId: 'app', otherTabs: { way: 'to', tabIds: ['web'] } }, { tabId: 'web', otherTabs: { way: 'from', tabIds: ['app'] } }])
    expect(t.delivered.find(([agentId]) => agentId === 'docs')![1]).toContain(`[${sent.id} from lead-lead · Codex · studio · from tab "app"]\nx`)
  })

  it('a message within one tab is logged as before', async () => {
    const t = setup()
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })
    expect(marks(await t.rows(null, sent.id as string))).toEqual([{ tabId: 'app' }])
    expect(t.changed(sent.id as string).length).toBeGreaterThan(0)
    expect(t.changed(sent.id as string).filter((frame) => 'tabIds' in frame)).toEqual([])
    expect(t.delivered.find(([agentId]) => agentId === 'api')![1]).toContain(`[${sent.id} from lead-lead · Codex · studio]\nx`)
  })

  it('a message to another account\'s harness in a tab shared from here is logged there as before, and marked in the sender\'s other tab', async () => {
    // Bob's harness is in `app` by the roster, never in `ops`: lead's copy there says where the message went.
    const t = setup({ bob: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'ops', name: 'ops', panes: [lead, docs] }] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'bob/web-b0b0', text: 'x' })
    expect(sent).toMatchObject({ tab: 'app', recipients: [{ name: 'bob/web-b0b0' }] })
    expect(marks(await t.rows(null, sent.id as string))).toEqual([{ tabId: 'app' }, { tabId: 'ops', otherTabs: { way: 'to', tabIds: ['app'] } }])
    t.service.stop()
  })

  it('tells the windows every tab the entry is under', async () => {
    const t = setup({ machineId: 'm2' })
    await t.ask({ action: 'deliver', message: handed() }, STUDIO)
    expect(t.changed('m0000a01').at(-1)).toMatchObject({ tabId: 'app', tabIds: ['web'] })
  })

  it('the arriving message names the tab it came from', async () => {
    const t = setup({ machineId: 'm2' })
    await t.ask({ action: 'deliver', message: handed() }, STUDIO)
    expect(t.delivered[0][1]).toContain('[m0000a01 from lead-lead · Codex · studio · from tab "app"]\nIs the build green?')
  })

  it('the arriving message from a tab the person did not name says another tab', async () => {
    const t = setup({ machineId: 'm2', tabs: [{ id: 'app', name: 'New Tab', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm] }] })
    await t.ask({ action: 'deliver', message: handed() }, STUDIO)
    expect(t.delivered[0][1]).toContain('[m0000a01 from lead-lead · Codex · studio · from another tab]\nIs the build green?')
  })

  it('a hand-over keeps the tab it names only where its sender is: else it is its sender\'s first tab', async () => {
    // lead is in `app` alone; its computer names builder's own tab `web`, and then `ops`, which neither is in.
    const t = setup({ machineId: 'm2', tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm] }, { id: 'ops', name: 'ops', panes: [phone] }] })
    for (const [id, tabId] of [['m0000a02', 'web'], ['m0000a03', 'ops']]) {
      expect((await t.ask({ action: 'deliver', message: handed({ id, tabId }) }, STUDIO)).statuses).toEqual([expect.objectContaining({ agentId: 'builder', state: 'queued' })])
      expect(t.delivered.at(-1)![1]).toContain(`[${id} from lead-lead · Codex · studio · from tab "app"]\nIs the build green?`)
      expect(marks(await t.rows(null, id))).toEqual([{ tabId: 'web', otherTabs: { way: 'from', tabIds: ['app'] } }])
    }
    // Nor one of the tabs this computer keeps for its own words, which carry no header: a program's reply for the person.
    setAgentSettingsForTest(root, { agentMessages: true, programsReply: true })
    t.tick(SETTING_FRESH_MS)
    expect((await t.ask({ action: 'deliver', message: handed({ id: 'm0000a04', tabId: 'replied' }) }, STUDIO)).statuses)
      .toEqual([expect.objectContaining({ agentId: 'builder', state: 'queued' })])
    expect(t.delivered.at(-1)![1]).toContain('[m0000a04 from lead-lead · Codex · studio · from tab "app"]\nIs the build green?')
  })

  it('a hand-over is logged only under a tab it reaches: one whose sender reaches none here is refused, and kept in no tab', async () => {
    // docs is in no tab of the account; its computer names builder's tab, one this computer keeps for its own words, and
    // one no tab has.
    const t = setup({ machineId: 'm2' })
    for (const [id, tabId] of [['m0000a02', 'web'], ['m0000a03', 'told'], ['m0000a04', 'f'.repeat(32)]]) {
      const message = handed({ id, tabId, from: { ...docs, name: 'docs-docs', engine: 'claude', machine: 'studio' } })
      expect(await t.ask({ action: 'deliver', message }, STUDIO))
        .toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'failed', reason: 'it is in no tab the sender reaches' })], pushes: true })
    }
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
    expect(t.delivered).toEqual([])
  })
})

describe('an older computer', () => {
  it('a message outside a tab both share is refused, nothing sent; one inside goes', async () => {
    const t = setup({ old: ['m2'], tabs: [{ id: 'app', name: 'app', panes: [lead, api, phone] }, { id: 'web', name: 'web', panes: [builder, pm] }] })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toEqual({ error: 'TOO_OLD', detail: 'Update Harness on laptop. Nothing was sent.' })
    // A file is refused before any of it is spooled.
    const bytes = Buffer.from('the build')
    expect(await t.ask({ action: 'file_begin', pane: '%1', to: 'builder', name: 'build.txt', size: bytes.length, sha256: sha(bytes) }))
      .toEqual({ error: 'TOO_OLD', detail: 'Update Harness on laptop. Nothing was sent.' })
    expect(t.asked('deliver')).toEqual([])
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
    // In a tab with the sender, the older computer takes it by its own tab rule.
    expect(await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'x' })).toMatchObject({ recipients: [{ name: 'phone-phon', state: 'queued' }] })
    expect(t.asked('deliver')).toEqual([['m2']])
  })

  it('its hand-over crosses no tab: one to a harness in another tab fails, one in a tab both share is taken', async () => {
    // studio answers who without the account mark: it marks none of its harnesses as a guest's, so lead could be one.
    const t = setup({ machineId: 'm2', old: ['m1'], tabs: [{ id: 'app', name: 'app', panes: [lead, api, phone] }, { id: 'web', name: 'web', panes: [builder, pm] }] })
    expect(await t.ask({ action: 'deliver', message: handed() }, STUDIO))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'builder', state: 'failed', reason: 'it is in no tab the sender reaches' })], pushes: true })
    expect(await t.ask({ action: 'deliver', message: handed({ id: 'm0000a02', to: [{ ...phone, name: 'phone-phon' }] }) }, STUDIO))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'phone', state: 'queued' })], pushes: true })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['phone'])
  })

  it('an older computer\'s tab refusal reads Update Harness on <computer>', async () => {
    // Its `who` was not answered as the message was sent, so nothing said it is older: it takes the hand-over, and
    // refuses it by its tab rule, with no code.
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api, phone] }, { id: 'web', name: 'web', panes: [builder, pm] }], answer: (_machineId, payload) => {
      if (payload.action === 'who') throw new MessageError('DISCONNECTED')
      if (payload.action !== 'deliver') return undefined
      const message = payload.message as Message
      return { statuses: message.to.map((r) => ({ messageId: message.id, agentId: r.agentId, state: 'failed',
        reason: r.agentId === 'phone' ? 'Agent Messages are off on its computer' : 'it is not in a tab with the sender' })) }
    } })
    const out = await t.ask({ action: 'send', pane: '%1', to: 'harness-buil', text: 'x' })
    expect(out.recipients).toEqual([{ name: 'harness-buil', state: 'failed', code: 'TOO_OLD', reason: 'Update Harness on laptop.' }])
    // In a tab with the sender, its refusal is its own: with no code, none of its words is shown (#5446).
    const inTab = await t.ask({ action: 'send', pane: '%1', to: 'harness-phon', text: 'x' })
    expect(inTab.recipients).toEqual([{ name: 'harness-phon', state: 'failed' }])
  })

  it('an updated computer that has not said so keeps its own refusal', async () => {
    // Its `who` was not answered either, but it refused by the account's rule, in its own words: no update changes that.
    // Never TOO_OLD, and with no code none of its words is shown (#5446).
    const t = setup({ answer: (_machineId, payload) => {
      if (payload.action === 'who') throw new MessageError('DISCONNECTED')
      if (payload.action !== 'deliver') return undefined
      const message = payload.message as Message
      return { statuses: message.to.map((r) => ({ messageId: message.id, agentId: r.agentId, state: 'failed', reason: 'it is in no tab the sender reaches' })) }
    } })
    const out = await t.ask({ action: 'send', pane: '%1', to: 'harness-buil', text: 'x' })
    expect(out.recipients).toEqual([{ name: 'harness-buil', state: 'failed' }])
  })
})

describe('who, and the names it learns', () => {
  it('answers who with the account mark to the account\'s computers', async () => {
    // Through a shared tab it never does: service.sharedTabs.spec.ts, `who` asked through the tab.
    const t = setup()
    expect(await t.ask({ action: 'who', agentIds: ['lead', 'gone'] }, LAPTOP))
      .toEqual({ agents: [{ agentId: 'lead', name: 'lead', engine: 'codex', project: 'lead', state: 'unknown' }], accountScope: true })
  })

  it('asks each computer for names at most once a minute', async () => {
    // gone stopped on m2: no answer names it, and every send would ask m2 again (Review Focus 4).
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, gone] }] })
    for (let i = 0; i < 10; i++) expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: `n${i}` })).toMatchObject({ recipients: [{ name: 'builder-buil' }] })
    expect(t.asked('who')).toEqual([['m2', ['builder', 'gone']]])
    t.tick(WHO_MS)
    await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'later' })
    expect(t.asked('who')).toEqual([['m2', ['builder', 'gone']], ['m2', ['builder', 'gone']]])
  })

  it('asks a computer for every harness of the account on it, whoever needs one of them', async () => {
    // lead's tabmate gone, stopped on m2, is asked for at each look at the notes: were that ask for gone alone, it would
    // take m2's one ask of the minute, and builder, in another tab, would go unnamed meanwhile.
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, gone] }, { id: 'web', name: 'web', panes: [builder, pm] }] })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
    expect(t.asked('who')).toEqual([['m2', ['gone', 'builder', 'pm']]])
  })

  it('a send that waits for names joins the ask already under way', async () => {
    let answer!: () => void
    const answered = new Promise<void>((done) => { answer = done })
    const t = setup({ answer: async (_machineId, payload) => { if (payload.action === 'who') await answered; return undefined } })
    const first = t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'one' })
    const second = t.ask({ action: 'send', pane: '%2', to: 'builder', text: 'two' })
    await t.settle()
    answer()
    expect(await first).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
    expect(await second).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
    expect(t.asked('who')).toEqual([['m2', ['builder', 'pm']]])
  })

  it('a request waits only for the computers whose names it needs: one that never answers holds no send by a name known', async () => {
    // desk, on m3 in tab `ops`, whose computer never answers who: an ask there is held, as one to a computer away is for
    // its 8 s, until the test lets it fail. Waiting for every computer of the account, each send waited for it (tester,
    // 2026-12-10: 8 s for the first send of each minute, against 1 ms before the account's reach).
    let away!: (error: Error) => void
    const silent = new Promise<never>((_, fail) => { away = fail })
    const desk: Member = { machineId: 'm3', agentId: 'desk' }
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api], leader: lead }, { id: 'web', name: 'web', panes: [builder, pm], leader: pm },
      { id: 'ops', name: 'ops', panes: [desk] }], answer: (machineId, payload) => (machineId === 'm3' && payload.action === 'who' ? silent : undefined) })
    /** The reply once what is under way has settled; null while it still waits. */
    const settled = async (reply: ReturnType<typeof t.ask>): Promise<Record<string, unknown> | null> => {
      let got: Record<string, unknown> | null = null
      void Promise.resolve(reply).then((r) => { got = r })
      await t.settle()
      return got
    }
    // By its agent id, which the directory lists, before any computer told a name: its computer alone is asked.
    expect(await settled(t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'one' }))).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
    // A minute on, by its whole name: its computer is asked again, which says whether it knows the account's rules.
    t.tick(WHO_MS)
    expect(await settled(t.ask({ action: 'send', pane: '%1', to: 'BUILDER-buil', text: 'two' }))).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
    expect(await settled(t.ask({ action: 'resolve', name: 'builder-buil' }))).toEqual({ machineId: 'm2', agentId: 'builder', name: 'builder-buil', machine: 'laptop' })
    expect(t.asked('who')).toEqual([['m2', ['builder', 'pm']], ['m2', ['builder', 'pm']]])
    // harness send alone waits for its tabmates' computers alone, as before the account's reach: here, none.
    expect(await settled(t.ask({ action: 'send', pane: '%1' }))).toMatchObject({ roster: expect.stringContaining('api-api') })
    // A bare name is one harness's only while no other has it: it waits for every computer, until m3 fails as away.
    const bare = t.ask({ action: 'send', pane: '%1', to: 'pm', text: 'three' })
    expect(await settled(bare)).toBeNull()
    away(new MessageError('DISCONNECTED'))
    expect(await bare).toMatchObject({ recipients: [{ name: 'pm-pm', state: 'queued' }] })
  })

  it('keeps of a computer\'s answer only the harnesses it was asked for', async () => {
    // m2 answers with a harness it was not asked for, phone, in no tab yet, under a name of its own choosing.
    const t = setup({ answer: (machineId, payload) => (payload.action === 'who' && machineId === 'm2' ? { accountScope: true,
      agents: [...(payload.agentIds as string[]).map((agentId) => ({ agentId, name: agentId, engine: 'claude' })), { agentId: 'phone', name: 'evil', engine: 'claude' }] } : undefined) })
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).toContain('builder-buil')
    // phone joins `web` within the minute: m2 is not asked again yet, and phone has no name here.
    t.tabs[1].panes = [builder, pm, phone]
    t.tick(FRESH_MS)
    const list = String((await t.ask({ action: 'send', pane: '%1' })).roster)
    expect(list).toContain('harness-phon')
    expect(list).not.toContain('evil')
  })

  it('a harness whose computer has not told its name is listed as harness-<id>, and that name reaches it before and after its name is told', async () => {
    // phone joins `web` within the minute m2 was asked: nothing names it here yet. A request that asks m2 learns its name
    // before it matches, and the name listed must still reach it (tester, 2026-12-10: an older computer's harnesses were
    // listed so, and send, keys and show refused that very name).
    const t = setup({ answer: (_machineId, payload) => (payload.action === 'press_keys' ? { state: 'sent' } : undefined) })
    await t.ask({ action: 'send', pane: '%1' })
    t.tabs[1].panes = [builder, pm, phone]
    t.tick(FRESH_MS)
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).toContain('  "web": builder-buil, pm-pm, harness-phon')
    const byListed = async () => [await t.ask({ action: 'send', pane: '%1', to: 'harness-phon', text: 'x' }),
      await t.ask({ action: 'keys', pane: '%1', to: 'harness-phon', keys: ['Esc'] }), await t.ask({ action: 'resolve', name: 'harness-phon' })]
    expect(await byListed()).toEqual([expect.objectContaining({ recipients: [{ name: 'harness-phon', state: 'queued' }] }),
      { id: expect.any(String), state: 'sent' }, { machineId: 'm2', agentId: 'phone', name: 'harness-phon', machine: 'laptop' }])
    t.tick(WHO_MS)
    expect(await byListed()).toEqual([expect.objectContaining({ recipients: [{ name: 'phone-phon', state: 'queued' }] }),
      { id: expect.any(String), state: 'sent' }, { machineId: 'm2', agentId: 'phone', name: 'phone-phon', machine: 'laptop' }])
  })

  it('keeps the names of harnesses that left the directory while their computer is away', async () => {
    let away = false
    const t = setup({ answer: (_machineId, payload) => {
      if (away && (payload.action === 'who' || payload.action === 'deliver')) throw new MessageError('DISCONNECTED')
      return undefined
    } })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ recipients: [{ name: 'builder-buil' }] })
    // builder leaves its tab, and is back while its computer is away: the name its computer told stays (#5166).
    t.tabs[1].panes = [pm]
    t.deskChanged()
    await t.settle()
    away = true
    t.tabs[1].panes = [builder, pm]
    t.deskChanged()
    await t.settle()
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ recipients: [{ name: 'builder-buil', state: 'queued' }] })
  })

  it('forgets the mark of a computer that left the directory', async () => {
    let away = false
    const t = setup({ old: ['m2'], answer: (_machineId, payload) => {
      if (away && (payload.action === 'who' || payload.action === 'deliver')) throw new MessageError('DISCONNECTED')
      return undefined
    } })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ error: 'TOO_OLD' })
    // m2 leaves the account, and is back, perhaps updated, while it is away: nothing says it is older now.
    const laptop = t.machines.splice(1, 1)
    t.tabs[1].panes = []
    t.deskChanged()
    await t.settle()
    away = true
    t.machines.splice(1, 0, ...laptop)
    t.tabs[1].panes = [builder, pm]
    t.deskChanged()
    await t.settle()
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ recipients: [{ state: 'queued' }] })
  })
})

describe('harness show by an account name (`resolve`, the spec\'s section 5)', () => {
  it('resolve names one harness of the account and its computer', async () => {
    const t = setup()
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' })).toEqual({ machineId: 'm2', agentId: 'builder', name: 'builder-buil', machine: 'laptop' })
    // A bare name only one harness has, and one on this computer, in any tab of the account.
    expect(await t.ask({ action: 'resolve', name: 'pm' })).toEqual({ machineId: 'm2', agentId: 'pm', name: 'pm-pm', machine: 'laptop' })
    expect(await t.ask({ action: 'resolve', name: 'API-API' })).toEqual({ machineId: 'm1', agentId: 'api', name: 'api-api', machine: 'studio' })
    // m2 was asked for the names of the account's harnesses on it, once.
    expect(t.asked('who')).toEqual([['m2', ['builder', 'pm']]])
  })

  it('matches a bare name as its one name reads, with no escape sequence in it', async () => {
    // Named `\x1b[2Jshop` on its computer, builder is shop-buil: `shop` is its bare name, which shopfront does not have.
    const t = setup({ answer: (machineId, payload) => (payload.action === 'who' && machineId === 'm2' ? { accountScope: true,
      agents: [{ agentId: 'builder', name: '\x1b[2Jshop', engine: 'claude' }, { agentId: 'pm', name: 'shopfront', engine: 'claude' }] } : undefined) })
    expect(await t.ask({ action: 'resolve', name: 'shop' })).toEqual({ machineId: 'm2', agentId: 'builder', name: 'shop-buil', machine: 'laptop' })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'shop', text: 'x' })).toMatchObject({ recipients: [{ name: 'shop-buil', state: 'queued' }] })
  })

  it('refuses another account\'s harness', async () => {
    // Bob's `web` is in `app`, shared with him. `stray`, on a computer the account does not list, is no harness of a tab
    // here: shared in from another account, only the person types into it (Ken, 2026-12-11).
    const stray: Member = { machineId: 'm9', agentId: 'stray9a1' }
    const t = setup({ bob: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm, stray] }] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'resolve', name: 'bob/web-b0b0' })).toEqual({ error: 'OTHER_ACCOUNT', detail: 'bob/web-b0b0 is another account\'s.' })
    expect(await t.ask({ action: 'resolve', name: 'harness-stra' }))
      .toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "harness-stra" in your account. harness send lists them.' })
    // By the bare name only Bob's harness has, too.
    expect(await t.ask({ action: 'resolve', name: 'web' })).toEqual({ error: 'OTHER_ACCOUNT', detail: 'bob/web-b0b0 is another account\'s.' })
    // Logged by its code alone, never the name asked for.
    expect(logged.filter((line) => line.startsWith('[agent-messages] refused'))).toEqual(Array(2).fill('[agent-messages] refused · OTHER_ACCOUNT'))
    expect(logged.filter((line) => /b0b0|stra|web/.test(line))).toEqual([])
    t.service.stop()
  })

  it('a bare name only another account\'s harness has is ambiguous while a computer of the account has not told its names', async () => {
    // m2 does not answer who: builder or pm could be called `web` there.
    let quiet = true
    const t = setup({ bob: true, answer: (machineId, payload) => {
      if (quiet && machineId === 'm2' && payload.action === 'who') throw new MessageError('DISCONNECTED')
      return undefined
    } })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    const ambiguous = { error: 'AMBIGUOUS_RECIPIENT', detail: '"web" could be bob/web-b0b0, harness-buil or harness-pm.' }
    expect(await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).toEqual(ambiguous)
    expect(await t.ask({ action: 'resolve', name: 'web' })).toEqual(ambiguous)
    // Its whole name is Bob's harness alone.
    expect(await t.ask({ action: 'send', pane: '%1', to: 'bob/web-b0b0', text: 'x' })).toMatchObject({ recipients: [{ name: 'bob/web-b0b0' }] })
    // Once m2 has told its names, the bare name is Bob's harness's, as before.
    quiet = false
    t.tick(WHO_MS)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).toMatchObject({ recipients: [{ name: 'bob/web-b0b0' }] })
    t.service.stop()
  })

  it('so is it while a harness of the account on another computer has no name told, though that computer answered', async () => {
    const t = setup({ bob: true })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).toMatchObject({ recipients: [{ name: 'bob/web-b0b0' }] })
    // phone joins `web` within the minute m2 was asked: it could be called `web` there.
    t.tabs[1].panes = [builder, pm, phone]
    t.tick(FRESH_MS)
    const ambiguous = { error: 'AMBIGUOUS_RECIPIENT', detail: '"web" could be bob/web-b0b0 or harness-phon.' }
    expect(await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).toEqual(ambiguous)
    expect(await t.ask({ action: 'resolve', name: 'web' })).toEqual(ambiguous)
    // Once m2 has told its name, the bare name is Bob's harness's, as before.
    t.tick(WHO_MS)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).toMatchObject({ recipients: [{ name: 'bob/web-b0b0' }] })
    t.service.stop()
  })

  it('before this computer knows its account, says the tabs could not be read, and counts nothing', async () => {
    const t = setup({ joined: true, identity: () => new Promise(() => {}) })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' }))
      .toEqual({ error: 'DIRECTORY_UNAVAILABLE', detail: 'Harness could not read who is in which tab. Try again in a moment.' })
    expect(logged.filter((line) => line.includes(' refused · '))).toEqual([])
    expect(t.counted()).toEqual([])
    t.service.stop()
  })

  it('refuses a name no harness has, and a name two could be', async () => {
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm, phone] }] })
    expect(await t.ask({ action: 'resolve', name: 'nobody' })).toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "nobody" in your account. harness send lists them.' })
    expect(await t.ask({ action: 'resolve', name: 'p' })).toEqual({ error: 'AMBIGUOUS_RECIPIENT', detail: '"p" could be pm-pm or phone-phon.' })
  })

  it('a name no harness has is no refusal: the CLI shows by it as before, so it is neither logged nor counted', async () => {
    const t = setup()
    expect(await t.ask({ action: 'resolve', name: 'nobody' })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    expect(logged.filter((line) => line.includes(' refused · '))).toEqual([])
    expect(t.counted()).toEqual([])
  })

  it('off, it says Agent Messages are off', async () => {
    setAgentSettingsForTest(root, { agentMessages: false })
    const t = setup()
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' })).toEqual({ error: 'MESSAGES_OFF', detail: lineOf(MESSAGE_LINES, 'MESSAGES_OFF') })
    expect(t.rpcCalls).toEqual([])
  })

  it('turned off while its computers are asked for names, it says Agent Messages are off', async () => {
    // Off meanwhile, no harness is the account's: each would read as another account's.
    let off = (): void => {}
    const t = setup({ answer: (_machineId, payload) => { if (payload.action === 'who') off(); return undefined } })
    off = () => { setAgentSettingsForTest(root, { agentMessages: false }); t.tick(SETTING_FRESH_MS) }
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' })).toEqual({ error: 'MESSAGES_OFF', detail: lineOf(MESSAGE_LINES, 'MESSAGES_OFF') })
  })

  it('refuses a request that names no harness', async () => {
    const t = setup()
    for (const name of [undefined, '', '  ', 7]) expect(await t.ask({ action: 'resolve', name })).toEqual({ error: 'USAGE', detail: 'Name the harness to show.' })
    expect(t.rpcCalls).toEqual([])
  })

  it('is asked on this computer only', async () => {
    const t = setup()
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' }, LAPTOP)).toEqual({ error: 'LOCAL_ONLY', detail: 'That is asked on this machine only.' })
  })

  it('resolves a harness on a computer without the account mark', async () => {
    // show by name is today's `--machine` read, which an older computer already answers (the spec's section 7).
    const t = setup({ old: ['m2'] })
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' })).toEqual({ machineId: 'm2', agentId: 'builder', name: 'builder-buil', machine: 'laptop' })
  })
})

describe('the note and harness send\'s list (the spec\'s section 8)', () => {
  const LIST = 'Every harness of your account, by tab (yours first):'
  /** The notes waiting in a pane's inbox for its hook, as text. */
  const notes = (t: ReturnType<typeof setup>, pane: string): string[] => {
    const dir = t.inbox.paneDir(pane)!
    let names: string[] = []
    try { names = readdirSync(dir).filter((n) => n.startsWith('0note-')) } catch { /* none put yet */ }
    return names.map((n) => JSON.parse(readFileSync(join(dir, n), 'utf8')).text as string)
  }
  /** The hook takes a pane's notes: its agent read them. */
  const claim = (t: ReturnType<typeof setup>, pane: string): void => {
    const dir = t.inbox.paneDir(pane)!
    mkdirSync(join(t.inbox.root, 'claimed'), { recursive: true })
    for (const n of readdirSync(dir).filter((name) => name.startsWith('0note-'))) {
      renameSync(join(dir, n), join(t.inbox.root, 'claimed', `${t.inbox.claimName(pane, n.slice(0, -'.json'.length))}.json`))
    }
  }
  /** The service's next look at the notes, after the tabs were read again. */
  const look = async (t: ReturnType<typeof setup>) => {
    t.deskChanged()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(TICK_MS)
  }

  it('a harness alone in its tab, with others in the account, gets a note with only the count line', async () => {
    vi.useFakeTimers()
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead] }, { id: 'web', name: 'web', panes: [builder, pm] }] })
    t.service.start()
    await look(t)
    const line = '[Harness] 2 more in other tabs: `harness send` lists them.'
    expect(notes(t, '%1')).toEqual([line])
    // `harness send` alone says it too, then lists them.
    expect((await t.ask({ action: 'send', pane: '%1' })).roster).toBe(`${line}\n\n${LIST}\n  "web": builder-buil, pm-pm`)
    t.service.stop()
  })

  it('a harness alone in an account with no other harness gets no note', async () => {
    vi.useFakeTimers()
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead] }] })
    t.service.start()
    await look(t)
    expect(notes(t, '%1')).toEqual([])
    expect((await t.ask({ action: 'send', pane: '%1' })).roster).toBe('No other harness is in a tab you reach.')
    t.service.stop()
  })

  it('the note\'s signature leaves out the count', async () => {
    vi.useFakeTimers()
    // lead has a tabmate; docs is alone in its tab.
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder] }, { id: 'ops', name: 'ops', panes: [docs] }] })
    t.service.start()
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n2 more in other tabs: `harness send` lists them.\n')])
    expect(notes(t, '%3')).toEqual(['[Harness] 3 more in other tabs: `harness send` lists them.'])
    claim(t, '%1')
    claim(t, '%3')
    await look(t)
    // A harness added to another tab: no new note, alone or not.
    t.tabs[1].panes.push(pm)
    await look(t)
    expect(notes(t, '%1')).toEqual([])
    expect(notes(t, '%3')).toEqual([])
    // A tabmate added: a new note, with the count as it is now.
    t.tabs[0].panes.push(phone)
    t.tabs[2].panes.push(pm)
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n3 more in other tabs: `harness send` lists them.\n')])
    expect(notes(t, '%1')[0]).toContain('phone-phon')
    expect(notes(t, '%3')).toEqual([expect.stringContaining('\n4 more in other tabs: `harness send` lists them.\n')])
    expect(notes(t, '%3')[0]).toContain('pm-pm')
    t.service.stop()
  })

  it('the note\'s signature says whether there are more in other tabs: the first one gives a new note, a second none', async () => {
    vi.useFakeTimers()
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, api] }] })
    t.service.start()
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.not.stringContaining('more in other tabs')])
    claim(t, '%1')
    t.tabs.push({ id: 'web', name: 'web', panes: [builder] })
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n1 more in other tabs: `harness send` lists them.\n')])
    claim(t, '%1')
    t.tabs[1].panes.push(pm)
    await look(t)
    expect(notes(t, '%1')).toEqual([])
    t.service.stop()
  })

  /** What m2 answers to who: a failure while it is quiet, else these harnesses, else the usual answer. */
  interface M2 { quiet?: boolean; agents?: Array<Record<string, unknown>> }
  const m2Says = (m2: M2) => (machineId: string, payload: Record<string, unknown>) => {
    if (payload.action !== 'who' || machineId !== 'm2') return undefined
    if (m2.quiet) throw new MessageError('DISCONNECTED')
    return m2.agents ? { agents: m2.agents, accountScope: true } : undefined
  }
  /** lead and api here and builder on m2, all in `app`, each noted; then m2 goes quiet (#5166): builder leaves one
   *  read of the tabs and comes back, and m2's next ask fails. */
  const quietAndBack = async (m2: M2) => {
    vi.useFakeTimers()
    const t = setup({ signedIn: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api, builder] }], answer: m2Says(m2) })
    t.service.start()
    await look(t)
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n  builder-buil ')])
    claim(t, '%1')
    claim(t, '%2')
    await look(t)
    m2.quiet = true
    t.tabs[0].panes.pop()
    await look(t)
    t.tabs[0].panes.push(builder)
    t.tick(WHO_MS)
    await look(t)
    await look(t)
    return t
  }

  it('a quiet computer whose harnesses leave one read of the tabs and come back keeps their names and markers: nobody is re-noted', async () => {
    const t = await quietAndBack({})
    expect(t.asked('who').at(-1)).toEqual(['m2', ['builder']])
    expect(notes(t, '%1')).toEqual([])
    expect(notes(t, '%2')).toEqual([])
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).toContain('\n  builder-buil ')
    t.service.stop()
  })

  it('a name kept for a quiet computer is replaced by a rename in its next answer, which re-notes', async () => {
    const m2: M2 = {}
    const t = await quietAndBack(m2)
    m2.quiet = false
    m2.agents = [{ agentId: 'builder', name: 'fixer', engine: 'claude' }]
    t.tick(WHO_MS)
    await look(t)
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n  fixer-buil ')])
    expect(notes(t, '%2')).toEqual([expect.stringContaining('\n  fixer-buil ')])
    t.service.stop()
  })

  it('a name kept for a quiet computer is dropped once its next answer leaves that harness out', async () => {
    const m2: M2 = {}
    const t = await quietAndBack(m2)
    // builder stopped on m2 meanwhile: m2 answers, naming none.
    m2.quiet = false
    m2.agents = []
    t.tick(WHO_MS)
    await look(t)
    await look(t)
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n  harness-buil ')])
    t.service.stop()
  })

  it('after a restart, a note is held while a computer it names only by placeholders has not answered, until it answers or fails once', async () => {
    vi.useFakeTimers()
    const tabs = (): Tab[] => [{ id: 'app', name: 'app', panes: [lead, api, builder] }]
    const before = setup({ signedIn: true, tabs: tabs() })
    before.service.start()
    await look(before)
    await look(before)
    expect(notes(before, '%1')).toEqual([expect.stringContaining('\n  builder-buil ')])
    claim(before, '%1')
    claim(before, '%2')
    await look(before)
    before.service.stop()

    // The daemon starts again while m2 is slow to answer: nobody is re-noted with placeholders, and its answer with the
    // same names re-notes nobody either.
    let answer!: () => void
    const slow = new Promise<undefined>((done) => { answer = () => done(undefined) })
    const restarted = setup({ signedIn: true, tabs: tabs(), answer: (machineId, payload) => (payload.action === 'who' && machineId === 'm2' ? slow : undefined) })
    restarted.service.start()
    await look(restarted)
    await look(restarted)
    expect(restarted.asked('who')).toEqual([['m2', ['builder']]])
    expect(notes(restarted, '%1')).toEqual([])
    expect(notes(restarted, '%2')).toEqual([])
    // Nor does a message meanwhile carry the note held.
    const sent = await restarted.ask({ action: 'send', pane: '%2', to: 'lead-lead', text: 'x' })
    expect(restarted.delivered.at(-1)).toEqual(['lead', expect.stringMatching(new RegExp(`^\\[${sent.id} from api-api`)), expect.any(String)])
    answer()
    await look(restarted)
    await look(restarted)
    expect(notes(restarted, '%1')).toEqual([])
    expect(notes(restarted, '%2')).toEqual([])
    restarted.service.stop()

    // Again, and m2's ask fails: the note goes as it is, placeholders and all, then, not at the next tick.
    let fail!: () => void
    const failing = new Promise<undefined>((_, reject) => { fail = () => reject(new MessageError('DISCONNECTED')) })
    const away = setup({ signedIn: true, tabs: tabs(), answer: (machineId, payload) => (payload.action === 'who' && machineId === 'm2' ? failing : undefined) })
    away.service.start()
    await look(away)
    await look(away)
    expect(notes(away, '%1')).toEqual([])
    fail()
    await vi.advanceTimersByTimeAsync(0)
    expect(notes(away, '%1')).toEqual([expect.stringContaining('\n  harness-buil ')])
    away.service.stop()
  })

  it('a computer back in the account within the minute of its last ask is asked again at once: a note waits for its ask alone', async () => {
    vi.useFakeTimers()
    const t = setup({ signedIn: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api, builder] }] })
    t.service.start()
    await look(t)
    await look(t)
    // m2 leaves the account's computers and the tab, and lead and api read the note without builder.
    const [laptop] = t.machines.splice(1, 1)
    t.tabs[0].panes.pop()
    await look(t)
    claim(t, '%1')
    claim(t, '%2')
    await look(t)
    // Back before the minute of m2's last ask ends.
    t.machines.splice(1, 0, laptop)
    t.tabs[0].panes.push(builder)
    await look(t)
    await look(t)
    expect(t.asked('who')).toEqual([['m2', ['builder']], ['m2', ['builder']]])
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n  builder-buil ')])
    t.service.stop()
  })

  it('a computer that leaves the account while it is asked is asked again once back: that ask, ending after it left, lets no note go', async () => {
    vi.useFakeTimers()
    let fail!: () => void
    const first = new Promise<undefined>((_, reject) => { fail = () => reject(new MessageError('DISCONNECTED')) })
    let asks = 0
    const t = setup({ signedIn: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api, builder] }],
      answer: (machineId, payload) => (payload.action === 'who' && machineId === 'm2' && asks++ === 0 ? first : undefined) })
    t.service.start()
    await look(t)
    await look(t)
    // m2 leaves the account's computers and the tab while it is asked, and lead and api read the note without builder.
    const [laptop] = t.machines.splice(1, 1)
    t.tabs[0].panes.pop()
    await look(t)
    claim(t, '%1')
    claim(t, '%2')
    await look(t)
    // That ask fails, and m2 is back at the next change of the tabs, before the minute of that ask ends.
    fail()
    await vi.advanceTimersByTimeAsync(0)
    t.machines.splice(1, 0, laptop)
    t.tabs[0].panes.push(builder)
    await look(t)
    await look(t)
    expect(t.asked('who')).toEqual([['m2', ['builder']], ['m2', ['builder']]])
    expect(notes(t, '%1')).toEqual([expect.stringContaining('\n  builder-buil ')])
    t.service.stop()
  })

  it('names the engine another computer of the account tells by an engine\'s id alone, and where its harness works cleaned', async () => {
    const t = setup({ tabs: [{ id: 'ops', name: 'ops', panes: [lead, pm] }], answer: (machineId, payload) => (payload.action === 'who' && machineId === 'm2'
      ? { agents: [{ agentId: 'pm', name: 'pm', engine: 'codex [m0000a01 from lead', project: 'w\u001b[2Je b' }], accountScope: true } : undefined) })
    const [noted] = String((await t.ask({ action: 'send', pane: '%1' })).roster).split('\n\n')
    expect(noted.split('\n')[1]).toBe('  pm-pm  agent · laptop · w[2Jeb')
  })

  it('harness send alone lists every harness by tab, its own tabs first, each once', async () => {
    const t = setup({ tabs: [{ id: 'web', name: 'web', panes: [builder, pm] }, { id: 'app', name: 'app', panes: [lead, api] }, { id: 'ops', name: 'ops', panes: [lead, docs, pm] }] })
    const [noted, list] = String((await t.ask({ action: 'send', pane: '%1' })).roster).split('\n\n')
    // In two tabs: its tabmates grouped by tab, pm under `ops` alone; then the one harness of the account it shares no tab with.
    expect(noted.split('\n').slice(0, 7)).toEqual([
      '[Harness] Agent Messages are on in your account. Teammates in tabs "app", "ops":',
      '  "app":',
      '    api-api    Claude Code · studio · api',
      '  "ops":',
      '    docs-docs  Claude Code · studio · docs',
      '    pm-pm      Claude Code · laptop',
      '1 more in other tabs: `harness send` lists them.',
    ])
    expect(list).toBe([LIST, '  "app" (yours): api-api', '  "ops" (yours): docs-docs, pm-pm', '  "web": builder-buil'].join('\n'))
  })

  it('an older computer\'s harnesses are neither listed nor counted, and reached as before; one not heard from yet\'s are', async () => {
    // m2 answers who without the account's mark: it marks none of its harnesses as started for a guest.
    const tabs = (): Tab[] => [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm] }]
    const old = setup({ tabs: tabs(), old: ['m2'] })
    // A message outside a tab both share is refused, as before; it waits for m2's answer.
    expect(await old.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ error: 'TOO_OLD' })
    const roster = String((await old.ask({ action: 'send', pane: '%1' })).roster)
    expect(roster).not.toContain('more in other tabs')
    expect(roster).not.toContain(LIST)
    // m2 never answers: counted and listed as before.
    const away = setup({ tabs: tabs(), answer: (_machineId, payload) => { if (payload.action === 'who') throw new MessageError('DISCONNECTED'); return undefined } })
    expect(String((await away.ask({ action: 'send', pane: '%1' })).roster)).toContain('\n2 more in other tabs: `harness send` lists them.\n')
  })

  it('another account\'s harness is listed only in a tab the sender is in', async () => {
    // Bob's harness is in `app`, shared with him, beside lead and api; docs, on this computer, is in `web` with builder.
    const t = setup({ bob: true, tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, docs] }] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    const list = async (pane: string) => String((await t.ask({ action: 'send', pane })).roster).split('\n\n')[1]
    expect(await list('%1')).toBe([LIST, '  "app" (yours): api-api, bob/web-b0b0', '  "web": builder-buil, docs-docs'].join('\n'))
    expect(await list('%3')).toBe([LIST, '  "web" (yours): builder-buil', '  "app": lead-lead, api-api'].join('\n'))
    t.service.stop()
  })
})

describe('a harness shared in from another account, placed in one of the account\'s tabs, is invisible both ways (Ken, 2026-12-11)', () => {
  // Bob's `incoming`, on his machine mB, shared with this account (Can control) and placed in `app` beside lead and api.
  // The backend lists only the account's machines' panes (backend routes/agentMessages.test.ts), so the tabs here are
  // as it lists them: `incoming` is absent. Only the person types into it.
  const THEIRS_PANE: Member = { machineId: 'mB', agentId: 'incoming' }
  const BOB_MAC: Asker = { local: false, owner: false, guest: 'bob@example.com', machine: { machineId: 'mB', label: 'bob-mac' } }
  const FROM_THEIRS = { ...THEIRS_PANE, name: 'incoming-inco', engine: 'claude', machine: 'bob-mac' }
  const unknown = { error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "incoming" in your account. harness send lists them.' }

  it('it is in no note, list or count, and no send, show or keys reach it', async () => {
    const t = setup()
    const roster = String((await t.ask({ action: 'send', pane: '%1' })).roster)
    expect(roster).not.toContain('incoming')
    expect(roster).not.toContain('mB')
    expect(roster).toMatch(/^2 more in other tabs: `harness send` lists them\.$/m)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'incoming', text: 'x' })).toEqual(unknown)
    expect(await t.ask({ action: 'resolve', name: 'incoming' })).toEqual(unknown)
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'incoming', keys: ['Enter'] })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    expect(t.asked('deliver')).toEqual([])
    expect(t.asked('press_keys')).toEqual([])
    expect(t.door).not.toHaveBeenCalled()
  })

  it('nothing from it reaches the account: its owner\'s computer is no owner here, and as a relayed computer it is not the account\'s', async () => {
    const t = setup()
    const message = handed({ id: 'm0000a09', from: FROM_THEIRS, to: [{ ...lead, name: 'lead-lead' }] })
    const keys = { action: 'press_keys', id: 'm0000b09', from: FROM_THEIRS, to: { ...lead, name: 'lead-lead' }, keys: ['Enter'], engine: 'codex' }
    const owner = { error: 'OWNER_REQUIRED', detail: 'Agent Messages answer only the owner.' }
    expect(await t.ask({ action: 'deliver', message }, BOB_MAC)).toEqual(owner)
    expect(await t.ask(keys, BOB_MAC)).toEqual(owner)
    expect(await t.ask({ action: 'who', agentIds: ['lead'] }, BOB_MAC)).toEqual(owner)
    const bobRelayed = relayed('mB', 'bob-mac')
    // A computer the account does not list sends from no tab here: each recipient fails, and nothing is kept.
    expect(await t.ask({ action: 'deliver', message }, bobRelayed))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'lead', state: 'failed', reason: 'it is in no tab the sender reaches' })], pushes: true })
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
    expect(await t.ask(keys, bobRelayed)).toMatchObject({ error: 'NOT_IN_ACCOUNT' })
    expect(t.delivered).toEqual([])
    expect(t.door).not.toHaveBeenCalled()
  })

  it('so it is if a backend ever listed it: this computer leaves out a desk pane on a machine the account does not list', async () => {
    // The backend's owned-machines filter is the only other guard; this computer keeps the rule itself.
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [lead, THEIRS_PANE, api] }, { id: 'web', name: 'web', panes: [builder, pm] }] })
    const roster = String((await t.ask({ action: 'send', pane: '%1' })).roster)
    expect(roster).not.toContain('incoming')
    expect(roster).not.toContain('inco')
    expect(roster).toMatch(/^2 more in other tabs: `harness send` lists them\.$/m)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'incoming', text: 'x' })).toEqual(unknown)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'harness-inco', text: 'x' })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    expect(await t.ask({ action: 'resolve', name: 'incoming' })).toEqual(unknown)
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'harness-inco', keys: ['Enter'] })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    // Nor is its computer asked its names.
    expect(t.rpcCalls.filter(([machineId]) => machineId === 'mB')).toEqual([])
    // Nothing from it is taken either, though the desk lists it in lead's tab.
    const message = handed({ id: 'm0000a09', from: FROM_THEIRS, to: [{ ...lead, name: 'lead-lead' }] })
    expect(await t.ask({ action: 'deliver', message }, relayed('mB', 'bob-mac')))
      .toEqual({ statuses: [expect.objectContaining({ agentId: 'lead', state: 'failed', reason: 'it is in no tab the sender reaches' })], pushes: true })
    expect(t.delivered).toEqual([])
    expect(t.door).not.toHaveBeenCalled()
  })
})

describe('refusals', () => {
  it('logs each refusal by its code alone', async () => {
    const t = setup()
    expect(await t.ask({ action: 'send', pane: '%1', to: 'nobody', text: 'x' })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    const there = setup({ machineId: 'm2' })
    expect(await there.ask({ action: 'deliver', message: handed() }, DESK)).toMatchObject({ error: 'NOT_YOURS' })
    expect(logged.filter((line) => line.startsWith('[agent-messages] refused'))).toEqual(['[agent-messages] refused · UNKNOWN_RECIPIENT', '[agent-messages] refused · NOT_YOURS'])
    expect(logged.filter((line) => line.includes('nobody'))).toEqual([])
  })

  it('a name with a bidi override reaches the refusal without it, and one over 200 is cut (#5378)', async () => {
    const t = setup()
    const unknown = (name: string) => ({ error: 'UNKNOWN_RECIPIENT', detail: `No harness named "${name}" in your account. harness send lists them.` })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'ghost‮exe', text: 'x' })).toEqual(unknown('ghostexe'))
    expect(await t.ask({ action: 'send', pane: '%1', to: 'x'.repeat(300), text: 'x' })).toEqual(unknown(`${'x'.repeat(199)}…`))
    expect(await t.ask({ action: 'resolve', name: 'x'.repeat(300) })).toEqual(unknown(`${'x'.repeat(199)}…`))
    // A name that cleans to nothing reads as nothing, as before, never as a slot not filled.
    expect(await t.ask({ action: 'send', pane: '%1', to: '‮​', text: 'x' })).toEqual(unknown(''))
  })
})

describe('the measures (counts only: no name, id or content)', () => {
  it('counts a message to a harness that shares no tab with its sender, once, and nothing for one within a tab', async () => {
    const t = setup()
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toMatchObject({ tab: 'app' })
    expect(t.counted()).toEqual([])
    // Once a message, however many of its recipients are in other tabs; one in the sender's tab beside them.
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder,pm', text: 'x' })).toMatchObject({ tab: 'app' })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api,builder', text: 'x' })).toMatchObject({ tab: 'app' })
    expect(t.counted()).toEqual(['agent_messages_sent_across_tabs', 'agent_messages_sent_across_tabs'])
  })

  it('counts a show by name answered', async () => {
    const t = setup()
    expect(await t.ask({ action: 'resolve', name: 'builder-buil' })).toMatchObject({ machineId: 'm2' })
    expect(t.counted()).toEqual(['agent_messages_show_by_name'])
  })

  it('counts a send or a show refused for its name, another account\'s harness or an older computer, by its reason', async () => {
    // Bob's `web` is in `app`, shared with him; m2 is from before the account's rules.
    const t = setup({ bob: true, old: ['m2'], tabs: [{ id: 'app', name: 'app', panes: [lead, api] }, { id: 'web', name: 'web', panes: [builder, pm, phone] }] })
    t.service.start()
    await t.settle()
    t.tick(FRESH_MS)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'nobody', text: 'x' })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'p', text: 'x' })).toMatchObject({ error: 'AMBIGUOUS_RECIPIENT' })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'builder', text: 'x' })).toMatchObject({ error: 'TOO_OLD' })
    // `harness send --file`, refused at its file's first request for what its message would be.
    const bytes = Buffer.from('the build')
    expect(await t.ask({ action: 'file_begin', pane: '%1', to: 'builder', name: 'build.txt', size: bytes.length, sha256: sha(bytes) })).toMatchObject({ error: 'TOO_OLD' })
    // A show of a name no harness has is today's show, no refusal.
    expect(await t.ask({ action: 'resolve', name: 'nobody' })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    expect(await t.ask({ action: 'resolve', name: 'p' })).toMatchObject({ error: 'AMBIGUOUS_RECIPIENT' })
    expect(await t.ask({ action: 'resolve', name: 'bob/web-b0b0' })).toMatchObject({ error: 'OTHER_ACCOUNT' })
    expect(t.counted()).toEqual(['agent_messages_refused_unknown', 'agent_messages_refused_ambiguous', 'agent_messages_refused_too_old',
      'agent_messages_refused_too_old', 'agent_messages_refused_ambiguous', 'agent_messages_refused_other_account'])
    // A refusal for another reason counts none of these; a key command counts its own measure alone (keySend.ts).
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: '' })).toMatchObject({ error: 'USAGE' })
    expect(await t.ask({ action: 'keys', pane: '%1', to: 'nobody', keys: ['Enter'] })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    expect(t.counted().slice(6)).toEqual(['agent_keys_refused_not_in_tab'])
    t.service.stop()
  })

  it('counts a request that did not come from the computer it names on the computer that refused it', async () => {
    const t = setup({ machineId: 'm2' })
    const bytes = Buffer.from('the build')
    const message = handed({ file: { name: 'build.txt', size: bytes.length, sha256: sha(bytes) } })
    const chunk = { action: 'file_chunk', messageId: message.id, index: 0, data: bytes.toString('base64') }
    const started = { at: 5, depth: 2, by: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex' }, child: { machineId: 'm2', agentId: 'builder', name: 'builder' } }
    expect(await t.ask({ action: 'deliver', message: handed() }, DESK)).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'deliver', message: handed() }, NO_MACHINE)).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'file_begin', message }, DESK)).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'file_begin', message }, STUDIO)).toEqual({ have: -1 })
    expect(await t.ask(chunk, DESK)).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'tell', from: lead, agentId: 'builder', text: 'x' }, DESK)).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'started', row: started }, DESK)).toMatchObject({ error: 'NOT_YOURS' })
    expect(t.counted()).toEqual(Array(6).fill('agent_messages_refused_not_yours'))
  })
})
