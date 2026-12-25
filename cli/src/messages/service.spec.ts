import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { tailOf } from '../accounts/switcher.js'
import type { Asker, BackendNotice, TurnDelivery } from '../core/api.js'
import type { RegisteredSession } from '../lib/registry.js'
import { HOUR_MS, HourlyCounts } from '../lib/hourlyCounts.js'
import { fakeCore } from '../testing/fakeCore.js'
import { PaneInbox } from './inbox.js'
import { deliveryKey, HOOKLESS_MS, MAX_BACKOFF_MS, PUMP_MS, TURN_FRESH_MS } from './mailbox.js'
import { deliveryLine, header, LIMITS, LONG_TEXT, longAdvice, MessageError, parseMessage, RULES, SEND_TIMEOUT_MS, typedHash, type Message } from './model.js'
import { RefusedError, type Rpc } from './rpc.js'
import { HELD_OUTSIDE_MS, SEND_ANSWER_MS, SETTING_FRESH_MS, startAgentMessages, SWEEP_AFTER_MS, TICK_MS, WHO_MS } from './service.js'
import { REMOTE_SAFETY_MS, REMOTE_STATUS_MS } from './statusAsks.js'
import { MessageStore } from './store.js'
import { PUSH_BATCH_MS, PUSH_LIMIT, PUSH_MAX, PUSH_REFUSED_MS } from './statusPush.js'
import { Ledger, ledgerPath, type Starter } from '../agentClient/ledger.js'
import { readStarterStops, starterStopsPath } from '../lib/starterStops.js'
import { readKeptStarters } from '../lib/keptStarters.js'
import { agentSettingsPath, type AgentSettings } from '../lib/agentSettings.js'
import { setAgentSettingsForTest, signedOutForTest } from '../testing/agentSettings.js'
import { lineOf } from '../lib/knownLine.js'
import { TERMINAL_LEASE_REFUSED } from '../lib/terminalTypes.js'
import { MESSAGE_LINES, type MessageLineKind } from './messageLines.js'
import { TELL_OFF_TEXT, tellRefusal, type TellCheck } from './tell.js'
import { PERSON_AGENT_ID, REPLY_OFF_TEXT, replyRefusal } from './replyLocal.js'

// The real one, but where a test has a disk that never answers.
vi.mock('../accounts/switcher.js', async (original) => {
  const actual = await original<typeof import('../accounts/switcher.js')>()
  return { ...actual, tailOf: vi.fn(actual.tailOf) }
})

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-messages-'))
  // The account has turned Agent Messages on: off by default (lib/agentSettings.ts), and these are about what they do
  // once on. A test of the default removes the file.
  setAgentSettingsForTest(root, { agentMessages: true })
})
afterEach(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); signedOutForTest() })

const OWNER_LOCAL = { local: true, owner: true }
const OWNER_REMOTE = { local: false, owner: true }
/** Another of the owner's computers, m2, over its own link: the relay's record names it, as the core hands it over. */
const OWNER_LAPTOP: Asker = { local: false, owner: true, machine: { machineId: 'm2', label: 'laptop' } }
/** The spec's not-yours line (section 10), copied here to check the words the person reads. */
const NOT_FROM_ASKER = { error: 'NOT_YOURS', detail: 'That request did not come from the computer it names.' }
/** This machine's (m1's) answer to a `status` ask about an id it does not hold from the asker: the same whether it holds
 *  another sender's message by that id or none, with no recipient and no reason. */
const unheld = (messageId: string) => ({ messageId, machineId: 'm1', state: 'failed', code: 'EXPIRED', at: expect.any(Number) })
/** What the person reads of another computer's status by a code this computer has no line for (#5446). */
const REFUSED_LINE = lineOf(MESSAGE_LINES, 'REFUSED')
/** Why news waits, and why a delivery waits held while Agent Messages are off here: the receiving computer's words. */
const FYI_REASON = deliveryLine('NEWS_WAITS')
const HELD_OFF_REASON = deliveryLine('OFF_HELD')
/** m2's phone's status of message [id], still waiting there by [code]: a waiting status's code this computer has no line
 *  for reads no reason, never as refused (#5446). */
const waitingBy = (id: string, code: string) => ({ messageId: id, machineId: 'm2', agentId: 'phone', state: 'queued', code, at: expect.any(Number) })
/** A code of its own for each [i]: another computer's status is told apart by its code, never its words (#5446). */
const mark = (i: number): string => `MARK_${[...i.toString(26)].map((digit) => String.fromCharCode(65 + parseInt(digit, 26))).join('')}`
const session =(agentId: string, pane: string, engine = 'claude', cwd = `/work/${agentId}`) =>
  ({ agentId, sessionId: `s-${agentId}`, engine, cwd, tmuxPane: pane, runtimes: [{ backend: 'tmux', paneId: pane }], active: true, title: agentId }) as unknown as RegisteredSession
/** A harness in a pty host pane: its `tmuxPane` is that pane's id, which a tmux pane may also have. */
const ptySession = (agentId: string, pane: string, engine = 'claude', instance = 'p1') =>
  ({ ...session(agentId, pane, engine), runtimes: [{ backend: 'ptyhost', instance, paneId: pane }] }) as unknown as RegisteredSession

/** An agent's row in the list this computer's own local API gives. */
type Listed = { id: string; status: string; sessionId?: string; lastTurn?: 'failed' }

interface Setup {
  tabs?: Array<{ id: string; name: string; panes: Array<{ machineId: string; agentId: string }>; leader?: { machineId: string; agentId: string } | null }>
  agents?: RegisteredSession[]
  rpc?: Rpc
  backendStatus?: number
  signedIn?: () => boolean
  /** What each harness is doing, as `core.agents.activity` says: idle when not named. Not given, it knows none. */
  activity?: Record<string, 'working' | 'idle' | 'unknown'>
  /** The core cannot say what any harness is doing: `core.agents.activity` fails, as out of process a failed ask does
   *  (services/processCoreApi.ts). */
  activityDown?: boolean
  /** The core's counter: none unless a test gives one, as only a core that offers it has one. */
  count?: (metric: string) => void
  /** This computer's agents as its own local API lists them: none unless a test says. */
  ownAgents?: (includeStopped: boolean) => Promise<Listed[] | null>
  /** The account's machines by id and name, as a close's warning names them. */
  machines?: () => Promise<Array<{ machineId: string; name: string }> | null>
  /** How long `send` waits for each recipient's first word: none unless a test of that wait gives it (#5747). */
  answerWaitMs?: number
}

/** The service's clock as a test's setup starts it. */
const NOW = 1_000_000

function setup(over: Setup = {}) {
  let clock = NOW
  const agents = over.agents ?? [session('lead', '%1', 'codex'), session('api', '%2'), session('web', '%3')]
  const tabs = over.tabs ?? [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }, { machineId: 'm2', agentId: 'phone' }] }]
  const directory = { revision: 4, machines: [{ machineId: 'm1', name: 'studio' }, { machineId: 'm2', name: 'laptop' }], tabs }
  const delivered: Array<[string, string, string]> = []
  const windows: Array<Record<string, unknown>> = []
  const deliveryListeners = new Set<(event: TurnDelivery) => void>()
  const noticeListeners = new Set<(notice: BackendNotice) => void>()
  // The shares as the backend lists them for an account in no shared tab; every other route, the account's tabs.
  const backend = vi.fn(async (_method: string, path: string, _body?: unknown) => ({ status: over.backendStatus ?? 200,
    body: { success: true, data: path === '/api/agent-messages/shares' ? { shares: [] } : directory } }))
  const rpcCalls: Array<[string, Record<string, unknown>]> = []
  const rpc: Rpc = over.rpc ?? (async (target, payload) => {
    rpcCalls.push([target.machineId, payload])
    if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude', project: 'app' }] }
    if (payload.action === 'deliver') return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'queued' }] }
    return { statuses: [] }
  })
  const changed = vi.fn()
  /** The watches on the setting's file, armed while Agent Messages are off (settingWatch.ts): heard at a write. */
  const watchers = new Set<() => void>()
  const core = fakeCore({
    dataDir: root,
    daemon: { machineId: () => 'm1', port: 18473 },
    agents: {
      live: () => agents,
      displayName: (s) => (s as unknown as { title: string }).title,
      terminalAvailable: () => true,
      ...(over.activity ? { activity: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, over.activity?.[id] ?? 'idle'])) } : {}),
      ...(over.activityDown ? { activity: async () => { throw Object.assign(new Error('the core gave no activity'), { code: 'NO_ACTIVITY' }) } } : {}),
    },
    turns: {
      deliver: (agentId, text, id) => { delivered.push([agentId, text, id]) },
      onDelivery: (listener) => { deliveryListeners.add(listener); return () => deliveryListeners.delete(listener) },
    },
    account: {
      backend,
      onNotice: (listener) => { noticeListeners.add(listener); return () => noticeListeners.delete(listener) },
      ...(over.signedIn ? { signedIn: over.signedIn } : {}),
    },
    clients: { windows: (frame) => { windows.push(frame) } },
    ...(over.count ? { count: over.count } : {}),
  })
  const service = startAgentMessages(core, { stateDir: join(root, 'state'), inboxRoot: join(root, 'inbox-root'), rpc: over.rpc ? over.rpc : rpc, now: () => clock, changed,
    ownAgents: over.ownAgents ?? (async () => []), machines: over.machines, answerWaitMs: over.answerWaitMs ?? 0,
    watchSetting: (_path, heard) => { watchers.add(heard); return () => { watchers.delete(heard) } } })
  // No service outlives its test: one left running pushes, hears and asks during the tests after it.
  onTestFinished(() => service.stop())
  // The answer as another computer hears it: a local asker also hears its line's kind and parts (#5378), which
  // service.spec.ts's own case reads.
  const ask = async (payload: Record<string, unknown>, asker: Asker = OWNER_LOCAL) => {
    const { kind: _kind, fill: _fill, ...answer } = await service.requests.agent_messages!(payload, asker)
    return answer
  }
  return {
    service, ask, delivered, windows, backend, rpcCalls, agents, tabs, directory, changed, watchers,
    inbox: new PaneInbox(join(root, 'inbox-root')),
    tick: (ms: number) => { clock += ms },
    /** The account's switch as this computer keeps it, as the person turns Agent Messages on or off: read at the
     *  service's next look, once what it read last is no longer fresh, and heard by the watch on its file while off. */
    setting: (on: boolean) => {
      setAgentSettingsForTest(root, { agentMessages: on })
      clock += SETTING_FRESH_MS
      for (const heard of [...watchers]) heard()
    },
    deliveryEvent: (event: TurnDelivery) => { for (const l of deliveryListeners) l(event) },
    notice: (notice: BackendNotice) => { for (const l of noticeListeners) l(notice) },
    /** How many of the core's delivery events the service still hears: none once it stopped. */
    hearing: () => deliveryListeners.size,
  }
}

describe('harness send', () => {
  it('sends from the pane\'s harness to a teammate on this machine, typed into it when idle, with the roster note first', async () => {
    const t = setup()
    const reply = await t.ask({ action: 'send', pane: '%1', to: ['api'], text: 'Is the cleanup fix in?' })
    expect(reply).toMatchObject({ tab: 'app', recipients: [{ name: 'api-api', state: 'queued' }] })
    const id = reply.id as string
    expect(id).toMatch(/^m[0-9a-z]{7}$/)
    expect(t.delivered).toHaveLength(1)
    const [agentId, text, deliveryId] = t.delivered[0]
    expect(agentId).toBe('api')
    expect(deliveryId).toBe(`team:msg:${deliveryKey(id, 'api')}:1`)
    expect(text).toContain('[Harness] Agent Messages are on in your account. Teammates in tab "app":')
    expect(text).toContain('lead')
    expect(text).toContain('phone')
    expect(text).toContain(`[${id} from lead-lead · Codex · studio]\nIs the cleanup fix in?`)
    expect(t.service.canWrite(deliveryId)).toBe(true)
    // The core typed it: delivered, and the windows hear of it.
    t.deliveryEvent({ deliveryId, sessionId: 'api', state: 'started' })
    const history = await t.ask({ action: 'history', tabId: 'app' })
    expect(history.messages).toEqual([expect.objectContaining({ id, statuses: expect.arrayContaining([
      expect.objectContaining({ machineId: 'm1', agentId: 'api', state: 'delivered', via: 'prompt' }),
    ]) })])
    expect(t.windows.at(-1)).toMatchObject({ type: 'messages_changed', payload: { tabId: 'app', messageId: id, to: [{ agentId: 'api', state: 'delivered' }] } })
    // The note rode with the message: the next one comes without it.
    const second = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'thanks' })
    expect(t.delivered.at(-1)![1]).toBe(`[${second.id} from lead-lead · Codex · studio]\nthanks`)
  })

  it('hands a teammate on another machine to that machine, and asks later what became of it', async () => {
    const t = setup()
    const reply = await t.ask({ action: 'send', pane: '%1', to: ['phone'], text: 'ping' })
    expect(reply.recipients).toEqual([{ name: 'phone-phon', state: 'queued' }])
    expect(t.rpcCalls.map(([machine, p]) => [machine, p.action])).toEqual([['m2', 'who'], ['m2', 'deliver']])
    expect(t.rpcCalls[1][1].message).toMatchObject({ id: reply.id, from: { agentId: 'lead', machine: 'studio' }, to: [{ machineId: 'm2', agentId: 'phone', name: 'phone-phon' }] })
    t.tick(REMOTE_STATUS_MS)
  })

  it('without a recipient lists who is here; and says plainly what is wrong with a send', async () => {
    const t = setup()
    const roster = await t.ask({ action: 'send', pane: '%1' })
    expect(roster.roster).toContain('Teammates in tab "app":')
    expect(roster.roster).toMatch(/api-api\s+Claude Code · studio · api/)
    expect(roster.roster).toMatch(/phone-phon\s+Claude Code · laptop · app/)
    // A tab no other account shares: the note as it was before shared tabs, to the byte (no account, branch or GitHub lines).
    expect(roster.roster).toBe(['[Harness] Agent Messages are on in your account. Teammates in tab "app":', '  api-api     Claude Code · studio · api', '  phone-phon  Claude Code · laptop · app', RULES].join('\n'))
    const fail = async (payload: Record<string, unknown>, asker = OWNER_LOCAL) => (await t.ask(payload, asker)).error
    expect(await fail({ action: 'send', pane: 'nope', to: 'api', text: 'x' })).toBe('NOT_A_HARNESS')
    expect(await fail({ action: 'send', pane: '%99', to: 'api', text: 'x' })).toBe('NOT_A_HARNESS')
    expect(await fail({ action: 'send', pane: '%1', text: 'x' })).toBe('USAGE')
    expect(await fail({ action: 'send', pane: '%1', to: 'api', text: '  ' })).toBe('USAGE')
    expect(await fail({ action: 'send', pane: '%1', to: 'api', text: 'x'.repeat(LIMITS.text + 1) })).toBe('TOO_LONG')
    expect(await fail({ action: 'send', pane: '%1', to: 'nobody', text: 'x' })).toBe('UNKNOWN_RECIPIENT')
    // A unique start of a name is enough.
    expect((await t.ask({ action: 'send', pane: '%1', to: 'ph', text: 'x' })).recipients).toEqual([{ name: 'phone-phon', state: 'queued' }])
    expect(await fail({ action: 'send', pane: '%1', to: 'api', text: 'x' }, OWNER_REMOTE)).toBe('LOCAL_ONLY')
    expect(await fail({ action: 'send', pane: '%1', to: 'api', text: 'x' }, { local: true, owner: false })).toBe('OWNER_REQUIRED')
    expect(await fail({ action: 'nonsense' })).toBe('UNKNOWN_ACTION')
    // Sent to the same teammate twice in one message: once.
    const twice = await t.ask({ action: 'send', pane: '%1', to: 'api,API', text: 'once' })
    expect(twice.recipients).toHaveLength(1)
    // Its last messages come back with the roster, as the sender and as the recipient see them.
    const lead = await t.ask({ action: 'send', pane: '%1' })
    expect((lead.recent as Array<Record<string, unknown>>).at(-1)).toMatchObject({ id: twice.id, to: ['api-api'], text: 'once', state: 'queued' })
    const api = await t.ask({ action: 'send', pane: '%2' })
    expect((api.recent as Array<Record<string, unknown>>).at(-1)).toMatchObject({ id: twice.id, from: 'lead-lead', state: 'queued' })
  })

  it('only this computer\'s own clients hear a refusal\'s kind and parts (#5378)', async () => {
    const t = setup()
    // Asked of the service itself: the spec's `ask` drops both, so the other cases read the answer as another computer does.
    const ask = (payload: Record<string, unknown>, asker: Asker) => t.service.requests.agent_messages!(payload, asker)
    expect(await ask({ action: 'send', pane: '%1', to: 'api', text: '  ' }, OWNER_LOCAL))
      .toEqual({ error: 'USAGE', detail: MESSAGE_LINES.send_no_text, kind: 'send_no_text', fill: {} })
    expect(await ask({ action: 'send', pane: '%1', to: 'nob‮ody', text: 'x' }, OWNER_LOCAL))
      .toMatchObject({ error: 'UNKNOWN_RECIPIENT', kind: 'unknown_recipient', fill: { name: 'nobody' } })
    for (const asker of [OWNER_REMOTE, OWNER_LAPTOP]) {
      expect(await ask({ action: 'send', pane: '%1', to: 'api', text: 'x' }, asker)).toEqual({ error: 'LOCAL_ONLY', detail: MESSAGE_LINES.LOCAL_ONLY })
      expect(await ask({ action: 'tell' }, asker)).not.toHaveProperty('kind')
      expect(await ask({ action: 'tell' }, asker)).not.toHaveProperty('fill')
    }
  })

  it('gives an agent that reads its messages itself every one still waiting, whole and once, then its last few', async () => {
    // A Codex lead running since before Agent Messages never ran the hook and, always working, was never typed to: it
    // read `harness send` alone, which gave only its last five, each still "queued" (2026-10-12).
    const t = setup()
    const ids: string[] = []
    for (let i = 1; i <= 7; i++) {
      const sent = await t.ask({ action: 'send', pane: '%1', to: 'api', text: `finding ${i}\nwith its details` })
      ids.push(String(sent.id))
      // api is working: each typed attempt goes back to the hook, which never runs.
      t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    }
    const first = (await t.ask({ action: 'send', pane: '%2' })).recent as Array<Record<string, unknown>>
    const unread = first.filter((m) => m.unread === true)
    expect(unread.map((m) => m.id)).toEqual(ids)
    expect(unread.every((m) => m.state === 'delivered' && m.text === `finding ${ids.indexOf(String(m.id)) + 1}\nwith its details`)).toBe(true)
    const history = await t.ask({ action: 'history', tabId: 'app' }) as { messages: Array<{ statuses: Array<Record<string, unknown>> }> }
    expect(history.messages.flatMap((m) => m.statuses).filter((s) => s.agentId === 'api').every((s) => s.state === 'delivered' && s.via === 'read')).toBe(true)
    // Read once: the next look gives nothing new, and its last five as before.
    const again = (await t.ask({ action: 'send', pane: '%2' })).recent as Array<Record<string, unknown>>
    expect(again.filter((m) => m.unread)).toEqual([])
    expect(again.map((m) => m.id)).toEqual(ids.slice(-5))
    // The sender sees them delivered.
    const lead = (await t.ask({ action: 'send', pane: '%1' })).recent as Array<Record<string, unknown>>
    expect(lead.every((m) => m.state === 'delivered')).toBe(true)
  })

  it('sends news that never starts a turn of an idle teammate, marked as news where it is read', async () => {
    const t = setup()
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'quiet window 04:19–04:22Z', fyi: true })
    expect(sent.recipients).toEqual([{ name: 'api-api', state: 'queued', reason: FYI_REASON, code: 'NEWS_WAITS' }])
    expect(t.delivered).toEqual([])
    const read = (await t.ask({ action: 'send', pane: '%2' })).recent as Array<Record<string, unknown>>
    expect(read.find((m) => m.id === sent.id)).toMatchObject({ unread: true, state: 'delivered', text: 'quiet window 04:19–04:22Z' })
    const history = await t.ask({ action: 'history', tabId: 'app' }) as { messages: Array<Record<string, unknown>> }
    expect(history.messages.find((m) => m.id === sent.id)).toMatchObject({ fyi: true })
    expect(header({ ...(history.messages[0] as unknown as Message), fyi: true })).toMatch(/ · FYI\]$/)
    expect(header({ ...(history.messages[0] as unknown as Message), fyi: undefined })).not.toMatch(/FYI/)
    // Only `true` is news on the wire.
    expect(parseMessage({ ...history.messages[0], fyi: 'yes' })).not.toHaveProperty('fyi')
  })

  it('sends a long message, and tells its sender what it costs the teammates who read it', async () => {
    const t = setup()
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x'.repeat(LONG_TEXT) })).not.toHaveProperty('advice')
    const long = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x'.repeat(LONG_TEXT + 1) })
    expect(long.recipients).toHaveLength(1)
    expect(long.advice).toBe(longAdvice(LONG_TEXT + 1))
    expect(long.advice).toMatch(/leave the rest in the repo/)
  })

  it('tells two teammates with the same start apart only by more of the name', async () => {
    const t = setup({
      agents: [session('lead', '%1'), session('api-a', '%2'), session('api-b', '%3')],
      tabs: [{ id: 'app', name: 'app', panes: ['lead', 'api-a', 'api-b'].map((agentId) => ({ machineId: 'm1', agentId })) }],
    })
    expect((await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).error).toBe('AMBIGUOUS_RECIPIENT')
    expect((await t.ask({ action: 'send', pane: '%1', to: 'api-b', text: 'x' })).recipients).toEqual([{ name: 'api-b-api-', state: 'queued' }])
  })

  it('tells apart teammates that share a title, the sender included, by the start of their ids', async () => {
    // Two Codex agents titled themselves after the same task, and the roster named the teammate as the agent itself
    // (a fresh Mac, 2026-10-12).
    const titled = (agentId: string, pane: string) => ({ ...session(agentId, pane, 'codex'), title: 'Ask teammate to create notes' }) as unknown as RegisteredSession
    const t = setup({
      agents: [titled('efedc3c7-lead', '%1'), titled('07934321-one', '%2'), titled('11112222-two', '%3')],
      tabs: [{ id: 'app', name: 'app', panes: ['efedc3c7-lead', '07934321-one', '11112222-two'].map((agentId) => ({ machineId: 'm1', agentId })) }],
    })
    const roster = String((await t.ask({ action: 'send', pane: '%1' })).roster)
    expect(roster).toContain('Ask teammate to create notes-0793')
    expect(roster).toContain('Ask teammate to create notes-1111')
    expect((await t.ask({ action: 'send', pane: '%1', to: 'Ask teammate to create notes', text: 'x' })).error).toBe('AMBIGUOUS_RECIPIENT')
    expect((await t.ask({ action: 'send', pane: '%1', to: 'Ask teammate to create notes-0793', text: 'x' })).recipients)
      .toEqual([{ name: 'Ask teammate to create notes-0793', state: 'queued' }])
    expect((await t.ask({ action: 'send', pane: '%1', to: '11112222', text: 'x' })).recipients)
      .toEqual([{ name: 'Ask teammate to create notes-1111', state: 'queued' }])
    // Its header names the sender as its teammates' roster does, so a reply finds it.
    const history = await t.ask({ action: 'history' }) as { messages: Array<{ from: { name: string } }> }
    expect(history.messages.map((m) => m.from.name)).toEqual(['Ask teammate to create notes-efed', 'Ask teammate to create notes-efed'])
    // A title no one else has stays as it is.
    const plain = setup()
    expect(String((await plain.ask({ action: 'send', pane: '%1' })).roster)).toMatch(/^ {2}api-api {2}/m)
  })

  describe('one name per harness, Name-xxxx', () => {
    // Two harnesses titled `api`, one here and one on m2, beside this computer's `lead` and `web`.
    const titled = (agentId: string, pane: string, title: string, engine = 'claude') => ({ ...session(agentId, pane, engine), title }) as unknown as RegisteredSession
    const twoApis = () => setup({
      agents: [titled('c0de0001', '%1', 'lead', 'codex'), titled('1a2b3c4d', '%2', 'api'), titled('77aa0000', '%3', 'web')],
      tabs: [{ id: 'app', name: 'app', panes: [...['c0de0001', '1a2b3c4d', '77aa0000'].map((agentId) => ({ machineId: 'm1', agentId })), { machineId: 'm2', agentId: '9f3c0000' }] }],
      rpc: async (_target, payload) => {
        if (payload.action === 'who') return { agents: [{ agentId: '9f3c0000', name: 'api', engine: 'claude', project: 'app' }] }
        if (payload.action === 'deliver') return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: '9f3c0000', state: 'queued' }] }
        return { statuses: [] }
      },
    })

    it('names each teammate Name-xxxx in the note, the sender line and the answer', async () => {
      const t = twoApis()
      const roster = String((await t.ask({ action: 'send', pane: '%1' })).roster)
      for (const name of ['api-1a2b', 'api-9f3c', 'web-77aa']) expect(roster).toMatch(new RegExp(`^ {2}${name} {2}`, 'm'))
      const reply = await t.ask({ action: 'send', pane: '%1', to: 'api-1a2b', text: 'Is the cleanup fix in?' })
      expect(reply.recipients).toEqual([{ name: 'api-1a2b', state: 'queued' }])
      expect(t.delivered.at(-1)![1]).toContain(`[${reply.id as string} from lead-c0de · Codex · studio]\nIs the cleanup fix in?`)
    })

    it('refuses a name two teammates have', async () => {
      const t = twoApis()
      expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual({ error: 'AMBIGUOUS_RECIPIENT', detail: '"api" could be api-1a2b or api-9f3c.' })
    })

    it('a bare name one teammate has still works', async () => {
      const t = twoApis()
      expect((await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).recipients).toEqual([{ name: 'web-77aa', state: 'queued' }])
    })
  })

  it('takes the whole name of a teammate whose engine cut its title short', async () => {
    // Codex titles its terminal with the folder cut to fit; an agent wrote the folder out and was told no one had
    // that name (a fresh Mac, 2026-10-12).
    const t = setup({
      agents: [session('lead', '%1'), { ...session('cx', '%2', 'codex'), title: 'claude-code-2026-10-1...' } as unknown as RegisteredSession,
        { ...session('dots', '%3', 'codex'), title: '...' } as unknown as RegisteredSession],
      tabs: [{ id: 'app', name: 'app', panes: ['lead', 'cx', 'dots'].map((agentId) => ({ machineId: 'm1', agentId })) }],
    })
    expect((await t.ask({ action: 'send', pane: '%1', to: 'claude-code-2026-10-12-02-15', text: 'x' })).recipients)
      .toEqual([{ name: 'claude-code-2026-10-1...-cx', state: 'queued' }])
    expect((await t.ask({ action: 'send', pane: '%1', to: 'claude-code-2026-10-1…', text: 'x' })).recipients)
      .toEqual([{ name: 'claude-code-2026-10-1...-cx', state: 'queued' }])
    // A title that is nothing but an ellipsis is no stem for every name.
    expect((await t.ask({ action: 'send', pane: '%1', to: 'zzz', text: 'x' })).error).toBe('UNKNOWN_RECIPIENT')
  })

  it('names in the note only a tab the person named; the windows label any other themselves', async () => {
    // The note said tab "New Tab" for a tab the window showed as "code" (a fresh Mac, 2026-10-12).
    const pair = [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }]
    const roster = async (tabs: Array<Record<string, unknown>>) =>
      String((await setup({ tabs: tabs as unknown as Setup['tabs'] }).ask({ action: 'send', pane: '%1' })).roster).split('\n')[0]
    expect(await roster([{ id: 'a', name: 'claude-code-2026-10-12-02-15', named: false, panes: pair }]))
      .toBe('[Harness] Agent Messages are on in your account. Teammates in this tab:')
    expect(await roster([{ id: 'a', name: 'app', named: true, panes: pair }])).toBe('[Harness] Agent Messages are on in your account. Teammates in tab "app":')
    expect(await roster([{ id: 'a', name: 'app', named: true, panes: pair }, { id: 'b', name: 'web', named: true, panes: pair }]))
      .toBe('[Harness] Agent Messages are on in your account. Teammates in tabs "app", "web":')
    expect(await roster([{ id: 'a', name: 'app', named: true, panes: pair }, { id: 'b', name: 'New Tab', named: false, panes: pair }]))
      .toBe('[Harness] Agent Messages are on in your account. Teammates in tab "app" and this one:')
    // A backend from before `named`: only the window's own default name is no name.
    expect(await roster([{ id: 'a', name: 'New Tab', panes: pair }])).toBe('[Harness] Agent Messages are on in your account. Teammates in this tab:')
    expect(await roster([{ id: 'a', name: 'app', panes: pair }])).toBe('[Harness] Agent Messages are on in your account. Teammates in tab "app":')
  })

  it('refuses while Agent Messages are off on this computer, saying where to turn them on, and when the directory cannot be read', async () => {
    // One switch of the account replaced each tab's chat icon, which the owner hit by mistake (2026-10-12).
    // The agent asks the person, and turns it on only after their yes (lib/agentSettings.ts `askThePersonFirst`).
    const refused = { error: 'MESSAGES_OFF', detail: lineOf(MESSAGE_LINES, 'MESSAGES_OFF') }
    expect(lineOf(MESSAGE_LINES, 'MESSAGES_OFF')).toMatch(/^Agent Messages are off\. agent-messages is off\. Ask the person, .*"May agents in your account message each other\?" Only if they say yes, run `harness settings agent-messages on --person-said-yes`.* If they say no: work on without messaging your teammates\.$/)
    // An account that never said: off by default, so nothing is sent and no one is told of teammates.
    rmSync(agentSettingsPath(root))
    const fresh = setup()
    expect(await fresh.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual(refused)
    expect(await fresh.ask({ action: 'send', pane: '%1' })).toEqual(refused)
    expect(fresh.delivered).toEqual([])
    const off = setup()
    off.setting(true)
    off.setting(false)
    expect(await off.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual(refused)
    expect(lineOf(MESSAGE_LINES, 'MESSAGES_OFF')).toBe(refused.detail)
    // Nor does `harness send` alone list anyone.
    expect(await off.ask({ action: 'send', pane: '%1' })).toEqual(refused)
    expect(off.delivered).toEqual([])
    // Off is the person's word: said so even when the tabs cannot be read.
    const offAndDown = setup({ backendStatus: 500 })
    expect(await offAndDown.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual(refused)
    // On again: it sends at the next look.
    off.setting(true)
    expect((await off.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).recipients).toEqual([{ name: 'api-api', state: 'queued' }])
    const down = setup({ backendStatus: 500 })
    expect(await down.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toMatchObject({ error: 'DIRECTORY_UNAVAILABLE' })
  })

  it('says a harness alone in the account\'s tabs, or in none, has no teammates, and still lists its last messages', async () => {
    // api and web are in no tab: a harness in another tab of the account would be reached (service.account.spec.ts).
    const alone = setup({ tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }] }] })
    const none = { error: 'NO_TEAMMATES', detail: 'No other harness is in a tab you reach. The person puts harnesses in tabs for them to message each other.' }
    expect(await alone.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual(none)
    expect(await alone.ask({ action: 'send', pane: '%1', text: 'x' })).toEqual(none)
    // web is in no tab at all.
    expect(await alone.ask({ action: 'send', pane: '%3', to: 'lead', text: 'x' })).toEqual(none)
    expect(await alone.ask({ action: 'send', pane: '%1' })).toEqual({ roster: 'No other harness is in a tab you reach.', recent: [] })
    expect(await alone.ask({ action: 'send', pane: '%3' })).toEqual({ roster: 'No other harness is in a tab you reach.', recent: [] })
    expect(alone.delivered).toEqual([])
  })

  /** A send that asks another machine for names, with [meanwhile] done while that machine is asked: the directory is
   *  read and every name learned first, then the names grow old, so only the send asks again. */
  const whileAsking = async (meanwhile: (t: ReturnType<typeof setup>) => Promise<void> | void) => {
    let t: ReturnType<typeof setup>
    let armed = false
    t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') {
        if (armed) await meanwhile(t)
        return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      }
      return { statuses: [] }
    } })
    expect(String((await t.ask({ action: 'send', pane: '%1' })).roster)).toContain('phone')
    t.tick(WHO_MS)
    armed = true
    return t
  }

  it('sends nothing when Agent Messages are turned off while it asks another machine for names', async () => {
    const t = await whileAsking((t) => t.setting(false))
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual({ error: 'MESSAGES_OFF', detail: `${lineOf(MESSAGE_LINES, 'MESSAGES_OFF')} Nothing was sent.` })
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
  })

  it('sends nothing when the teammate leaves the tab while it asks another machine for names', async () => {
    const t = await whileAsking(async (t) => {
      t.tabs[0].panes = t.tabs[0].panes.filter((p) => p.agentId !== 'api')
      t.notice({ type: 'desk_changed', revision: 5 })
      await new Promise((settle) => setTimeout(settle, 0))
    })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })).toEqual({ error: 'NOT_IN_TAB', detail: 'api-api is no longer in a tab you reach. Nothing was sent.' })
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history' })).messages).toEqual([])
  })

  it('limits how often one harness sends, and tells the windows', async () => {
    const t = setup()
    for (let i = 0; i < LIMITS.perSender; i++) await t.ask({ action: 'send', pane: '%1', to: 'api', text: `n${i}` })
    expect(await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'one more' })).toMatchObject({ error: 'RATE_LIMITED' })
    expect(t.windows.some((w) => (w.payload as Record<string, unknown>).limited)).toBe(true)
    t.tick(LIMITS.window)
    expect((await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'later' })).recipients).toBeDefined()
  })

  it('keeps a message for a machine that is away, and hands it over once it is back', async () => {
    vi.useFakeTimers()
    let away = true
    const calls: string[] = []
    const t = setup({ rpc: async (target, payload) => {
      calls.push(String(payload.action))
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (away) throw new MessageError(payload.action === 'deliver' && calls.length > 4 ? 'NO_PEER_LINK' : 'DISCONNECTED')
      if (payload.action === 'deliver') return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'delivered', via: 'hook' }] }
      return { statuses: [] }
    } })
    t.service.start()
    const reply = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'when you are back' })
    expect(reply.recipients).toEqual([{ name: 'phone-phon', state: 'queued', reason: 'that machine is away: it is handed over once it is back' }])
    away = false
    t.tick(60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const history = await t.ask({ action: 'history' })
    expect((history.messages as Array<{ statuses: unknown[] }>)[0].statuses).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'delivered', via: 'hook' })])
    t.service.stop()
  })

  it('keeps how another machine\'s agent got a message, read with `harness send` too, and nothing else', async () => {
    vi.useFakeTimers()
    let via: unknown = 'read'
    const t = setup({ rpc: async (target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'queued' }] }
      return { statuses: (payload.ids as string[]).map((messageId) => ({ messageId, agentId: 'phone', state: 'delivered', via })) }
    } })
    t.service.start()
    await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'when you have a minute' })
    t.tick(60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const statuses = async () => ((await t.ask({ action: 'history' })).messages as Array<{ statuses: unknown[] }>).at(-1)!.statuses
    expect(await statuses()).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'delivered', via: 'read' })])
    via = 'typed'
    await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'and another' })
    t.tick(60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(await statuses()).toEqual([expect.not.objectContaining({ via: expect.anything() })])
    t.service.stop()
  })
})

describe('a harness and the harnesses it started', () => {
  // Agent Messages off means off (owner, 2026-10-11): being started by a harness is no way to message it. Since #1180
  // the two messaged each other with no tab at all, and the owner found agents talking before turning any tab on.
  const start = (by: string, child: string, childMachine = 'm1') => new Ledger(ledgerPath(root)).append({
    at: 1, depth: 1, by: { machineId: 'm1', agentId: by, name: by, engine: 'codex' }, child: { machineId: childMachine, agentId: child, name: child },
  })

  it('may not message each other while Agent Messages are off, nor without a tab they share, either way', async () => {
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'web' }] }] })
    start('lead', 'web')
    t.setting(false)
    expect(await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'Also check the footer.' })).toMatchObject({ error: 'MESSAGES_OFF' })
    expect(await t.ask({ action: 'send', pane: '%3', to: 'lead', text: 'Done: 3 fixes.' })).toMatchObject({ error: 'MESSAGES_OFF' })
    // Nor does `harness send` alone list them.
    expect(await t.ask({ action: 'send', pane: '%1' })).toMatchObject({ error: 'MESSAGES_OFF' })
    t.setting(true)
    const none = setup({ tabs: [] })
    expect(await none.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })).toMatchObject({ error: 'NO_TEAMMATES' })
    expect(await none.ask({ action: 'send', pane: '%3', to: 'lead', text: 'x' })).toMatchObject({ error: 'NO_TEAMMATES' })
    expect(String((await none.ask({ action: 'send', pane: '%1' })).roster)).not.toMatch(/\bweb\b/)
    expect(t.delivered).toEqual([])
    expect(none.delivered).toEqual([])
  })

  it('are refused as any other recipient in none of the account\'s tabs, and listed only as tab teammates', async () => {
    // lead and api share a tab; web, which lead started, is in none.
    const t = setup()
    start('lead', 'web')
    start('lead', 'api')
    const refused = await t.ask({ action: 'send', pane: '%1', to: 'web', text: 'x' })
    expect(refused).toEqual({ error: 'UNKNOWN_RECIPIENT', detail: 'No harness named "web" in your account. harness send lists them.' })
    expect(await t.ask({ action: 'send', pane: '%3', to: 'lead', text: 'x' })).toMatchObject({ error: 'NO_TEAMMATES' })
    const roster = await t.ask({ action: 'send', pane: '%1' })
    expect(roster.roster).toContain('Teammates in tab "app":')
    expect(roster.roster).not.toMatch(/\bweb\b/)
    expect(roster.roster).not.toContain('started you')
    // A child in the tab is a teammate like any other: reached through the tab, and logged there.
    const both = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'sync' })
    expect(both).toMatchObject({ tab: 'app', recipients: [{ name: 'api-api', state: 'queued' }] })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['api'])
  })

  // Queued by 0.3.75 under its `started` log, by an older release under `relayed`, or under Hachi's `hachi` (#5466): one
  // waiting in web's inbox for its hook, and one to api, which shares a tab with lead now.
  it.each(['started', 'relayed', 'hachi'])('a message an older version queued between them under no tab (%s) is never delivered, read directory or not', async (tab) => {
    vi.useFakeTimers()
    const store = new MessageStore(join(root, 'state'))
    const old = (id: string, to: string) => ({ id, tabId: tab, at: 1, text: 'Also check the footer.',
      from: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex', machine: 'studio' }, to: [{ machineId: 'm1', agentId: to, name: to }] })
    const queue = (id: string, to: string, pane: string) => {
      store.record(old(id, to))
      store.status({ messageId: id, machineId: 'm1', agentId: to, state: 'queued', at: 1 })
      store.state.local.push({ key: deliveryKey(id, to), messageId: id, agentId: to, pane, session: `s-${to}`, state: 'queued', tries: 0, nextTryAt: 0, at: 1 })
      new PaneInbox(join(root, 'inbox-root')).put(pane, deliveryKey(id, to), { session: `s-${to}`, text: 'Also check the footer.' })
    }
    queue('m0000old', 'web', '%3')
    queue('m0000ol2', 'api', '%2')
    store.save()
    start('lead', 'web')
    // The directory cannot be read: they are failed all the same, before a hook can take them.
    const t = setup({ backendStatus: 500 })
    expect(t.inbox.waiting('%3', deliveryKey('m0000old', 'web'))).toBe(true)
    t.service.start()
    expect(t.inbox.waiting('%3', deliveryKey('m0000old', 'web'))).toBe(false)
    expect(t.inbox.waiting('%2', deliveryKey('m0000ol2', 'api'))).toBe(false)
    await vi.advanceTimersByTimeAsync(TICK_MS * 2)
    expect(t.delivered).toEqual([])
    const history = await t.ask({ action: 'history', tabId: tab })
    expect((history.messages as Array<{ statuses: unknown[] }>).map((m) => m.statuses)).toEqual([
      [expect.objectContaining({ machineId: 'm1', agentId: 'web', state: 'failed', reason: 'it was sent outside any tab' })],
      [expect.objectContaining({ machineId: 'm1', agentId: 'api', state: 'failed', reason: 'it was sent outside any tab' })],
    ])
    t.service.stop()
  })

  // An older CLI kept Hachi's wakes under `hachi`, from the person with no engine, which no load keeps (model.ts
  // `parseMessage`): m00000dd as it wrote one. m00000de is one a load keeps, under that tab all the same.
  it('a wake an older CLI left for Hachi is never typed, and fails once, whatever the account\'s old hachi says', async () => {
    vi.useFakeTimers()
    setAgentSettingsForTest(root, { hachi: true } as Partial<AgentSettings>)
    const store = new MessageStore(join(root, 'state'))
    for (const [id, engine] of [['m00000dd', ''], ['m00000de', 'harness']]) {
      store.record({ id, tabId: 'hachi', text: '[harness] api-fix @studio: done.', at: 5,
        from: { machineId: 'm1', agentId: PERSON_AGENT_ID, name: 'Harness', engine, machine: 'studio' },
        to: [{ machineId: 'm1', agentId: 'hachi', name: 'Hachi' }] })
      store.status({ messageId: id, machineId: 'm1', agentId: 'hachi', state: 'queued', at: 5 })
      store.state.local.push({ key: deliveryKey(id, 'hachi'), messageId: id, agentId: 'hachi', pane: '%1', session: 's-hachi', state: 'queued', tries: 0, nextTryAt: 0, at: 5 })
    }
    store.save()
    const agents = [{ ...session('hachi', '%1'), dsh: 'autonomous/hachi' } as RegisteredSession, session('api', '%2')]
    const history = async (s: ReturnType<typeof setup>) => (await s.ask({ action: 'history', tabId: 'hachi' })).messages
    const t = setup({ tabs: [], agents })
    t.service.start()
    await vi.advanceTimersByTimeAsync(TICK_MS * 2)
    expect(t.delivered).toEqual([])
    const failed = await history(t)
    expect(failed).toEqual([expect.objectContaining({ id: 'm00000de',
      statuses: [expect.objectContaining({ machineId: 'm1', agentId: 'hachi', state: 'failed', reason: 'it was sent outside any tab' })] })])
    t.service.stop()
    // A later start says nothing of it: its status stays as it was stored, and logs no line but its read of the tabs.
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
    const again = setup({ tabs: [], agents })
    again.service.start()
    await vi.advanceTimersByTimeAsync(TICK_MS * 2)
    expect(again.delivered).toEqual([])
    expect(await history(again)).toEqual(failed)
    expect(logged).toEqual(['[agent-messages] directory · 0 panes · 0 tabs'])
    again.service.stop()
  })

  it('a hand-over an older machine logged under `started` is failed even between two in one tab', async () => {
    const t = setup()
    const answer = await t.ask({ action: 'deliver', message: { id: 'm00000cc', tabId: 'started', text: 'hi', at: 5,
      from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' }, to: [{ machineId: 'm1', agentId: 'api', name: 'api' }] } }, OWNER_LAPTOP)
    expect(answer.statuses).toEqual([expect.objectContaining({ agentId: 'api', state: 'failed', reason: 'it was sent outside any tab' })])
    expect(t.delivered).toEqual([])
  })

  it('reach a tab teammate by the start of its id, for a harness whose name is a sentence', async () => {
    const titled = { ...session('abcdef99-1', '%3'), title: 'so we have built it, then' } as unknown as RegisteredSession
    const t = setup({ agents: [session('lead', '%1', 'codex'), titled],
      tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'abcdef99-1' }] }] })
    expect((await t.ask({ action: 'send', pane: '%1', to: 'abcdef', text: 'x' })).recipients).toEqual([{ name: 'so we have built it, then-abcd', state: 'queued' }])
    // Too short to be an id's start.
    expect((await t.ask({ action: 'send', pane: '%1', to: 'abcde', text: 'x' })).error).toBe('UNKNOWN_RECIPIENT')
  })

  it('logs how a start went by its word, and nothing else (#5656)', async () => {
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
    onTestFinished(() => log.mockRestore())
    const t = setup()
    expect(await t.ask({ action: 'start_outcome', word: 'TAB_FULL' })).toEqual({ ok: true })
    expect(logged).toContain('[agent-start] TAB_FULL')
    expect(await t.ask({ action: 'start_outcome', word: 'openharness-01' })).toMatchObject({ error: 'UNKNOWN_ACTION' })
    expect(await t.ask({ action: 'start_outcome' })).toMatchObject({ error: 'UNKNOWN_ACTION' })
    expect(await t.ask({ action: 'start_outcome', word: 'TAB_FULL' }, OWNER_REMOTE)).toMatchObject({ error: 'LOCAL_ONLY' })
    expect(logged.filter((line) => line.startsWith('[agent-start]'))).toEqual(['[agent-start] TAB_FULL'])
    expect(logged.join('\n')).not.toContain('openharness-01')
    // A start needs no Agent Messages: off, its word is logged all the same.
    setAgentSettingsForTest(root, { agentMessages: false })
    expect(await setup().ask({ action: 'start_outcome', word: 'PANE_ADDED' })).toEqual({ ok: true })
    expect(logged.at(-1)).toBe('[agent-start] PANE_ADDED')
  })

  it('keep the record of a harness another machine started here, from that machine only', async () => {
    const t = setup()
    const row = { at: 5, depth: 2, by: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude' }, child: { machineId: 'm1', agentId: 'web', name: 'web' } }
    expect(await t.ask({ action: 'started', row }, OWNER_LAPTOP)).toEqual({ recorded: true })
    expect(new Ledger(ledgerPath(root)).parentOf({ machineId: 'm1', agentId: 'web' })).toMatchObject({ depth: 2, by: { machineId: 'm2' } })
    expect((await t.ask({ action: 'started', row }, OWNER_LOCAL)).error).toBe('REMOTE_ONLY')
    expect((await t.ask({ action: 'started', row: { ...row, child: { ...row.child, machineId: 'm3' } } }, OWNER_LAPTOP)).error).toBe('INVALID_RECORD')
    expect((await t.ask({ action: 'started', row: { ...row, by: { ...row.by, machineId: 'm1' } } }, OWNER_LAPTOP)).error).toBe('INVALID_RECORD')
    expect((await t.ask({ action: 'started' }, OWNER_LAPTOP)).error).toBe('INVALID_RECORD')
    expect((await t.ask({ action: 'started', row: { ...row, child: { ...row.child, agentId: 'nobody' } } }, OWNER_LAPTOP)).error).toBe('UNKNOWN_HARNESS')
    // The record lets neither message the other: phone is no teammate of web's.
    const delivered = await t.ask({ action: 'deliver', message: { id: 'm00000bb', tabId: 'started', text: 'hi', at: 5,
      from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' }, to: [{ machineId: 'm1', agentId: 'web', name: 'web' }] } }, OWNER_LAPTOP)
    expect(delivered.statuses).toEqual([expect.objectContaining({ agentId: 'web', state: 'failed' })])
    expect(t.delivered).toEqual([])
  })

  // The sending computer is the relay's record (`Asker.machine`), never the record's word for itself.
  it('started: refuses a record whose starter\'s computer is not the one the relay names', async () => {
    const t = setup()
    const row = { at: 5, depth: 2, by: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude' }, child: { machineId: 'm1', agentId: 'web', name: 'web' } }
    expect(await t.ask({ action: 'started', row }, { local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } })).toEqual(NOT_FROM_ASKER)
    // A pairing record that names no computer names none of them.
    expect(await t.ask({ action: 'started', row }, OWNER_REMOTE)).toEqual(NOT_FROM_ASKER)
    expect(new Ledger(ledgerPath(root)).parentOf({ machineId: 'm1', agentId: 'web' })).toBeNull()
  })

  it('stay apart across machines: another machine checks against its own tabs', async () => {
    const t = setup({ tabs: [] })
    start('lead', 'phone', 'm2')
    expect((await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'x' })).error).toBe('NO_TEAMMATES')
    // And while Agent Messages are off here, whatever the tabs say.
    t.tabs.push({ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm2', agentId: 'phone' }] })
    t.notice({ type: 'desk_changed', revision: 5 })
    t.setting(false)
    expect((await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'x' })).error).toBe('MESSAGES_OFF')
    expect(t.rpcCalls.filter(([, p]) => p.action === 'deliver')).toEqual([])
  })
})

describe('harness tell: more work from the harness that started it', () => {
  // One way, from the starter, behind `agents-tell-agents` (tell.ts): not Agent Messages, which stay off means off.
  const start = (by: string, child: string, byMachine = 'm1', engine = 'codex') => new Ledger(ledgerPath(root)).append({
    at: 1, depth: 1, by: { machineId: byMachine, agentId: by, name: by, engine }, child: { machineId: 'm1', agentId: child, name: child },
  })
  /** Agent Messages off, as by default, and the person's say on telling. */
  const allow = (t: ReturnType<typeof setup>, on = true) => { t.setting(false); setAgentSettingsForTest(root, { agentsTellAgents: on }) }
  /** A start by the Hachi harness as older CLIs wrote it, marked `hachi` (#5466). */
  const hachiStarted = (by: string, child: string, byMachine = 'm1') => new Ledger(ledgerPath(root)).append({
    at: 1, depth: 1, by: { machineId: byMachine, agentId: by, name: 'Hachi', engine: 'claude', hachi: true } as Starter, child: { machineId: 'm1', agentId: child, name: child },
  })
  /** The person's say on telling, with the settings as an older CLI's sync left them: Hachi's key still on (#5466). */
  const switchOn = (agentsTellAgents: boolean) => setAgentSettingsForTest(root, { agentsTellAgents, hachi: true } as Partial<AgentSettings>)

  it('types more work into a harness it started, with Agent Messages off and no tab, saying who it is from', async () => {
    const t = setup({ tabs: [] })
    start('lead', 'web')
    allow(t)
    const reply = await t.ask({ action: 'tell', pane: '%1', machine: 'Mac Auto', agentId: 'web', text: 'Now add tests for the footer.' })
    expect(reply).toMatchObject({ state: 'queued' })
    const id = reply.id as string
    expect(t.delivered).toHaveLength(1)
    const [agentId, text, deliveryId] = t.delivered[0]
    expect(agentId).toBe('web')
    expect(deliveryId).toBe(`team:msg:${deliveryKey(id, 'web')}:1`)
    // Named as the starter's CLI names its machine, not by the host: Agent Messages' directory is not read while off.
    expect(text).toBe('[from lead · Codex · Mac Auto, the harness that started you: more work. It reads your answer itself.]\n\nNow add tests for the footer.')
    // No roster note: it has no teammates to message.
    expect(text).not.toContain('Agent Messages are on')
    t.deliveryEvent({ deliveryId, sessionId: 'web', state: 'started' })
    const history = await t.ask({ action: 'history', tabId: 'told' })
    expect(history.messages).toEqual([expect.objectContaining({ id, statuses: [expect.objectContaining({ agentId: 'web', state: 'delivered', via: 'prompt' })] })])
  })

  it('is refused until the person turns it on, and for any harness its caller did not start, either way', async () => {
    const t = setup({ tabs: [] })
    start('lead', 'web')
    start('lead', 'gone')
    t.setting(false)
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: 'x' })).toMatchObject({ error: 'TELL_OFF', detail: expect.stringContaining('agents-tell-agents') })
    allow(t)
    // api was the person's; the started one may not tell its starter; a harness no longer running is said so.
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'api', text: 'x' })).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'tell', pane: '%3', agentId: 'lead', text: 'x' })).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'gone', text: 'x' })).toMatchObject({ error: 'NOT_RUNNING' })
    expect(await t.ask({ action: 'tell', pane: '%9', agentId: 'web', text: 'x' })).toMatchObject({ error: 'NOT_A_HARNESS' })
    expect(await t.ask({ action: 'tell', agentId: 'web', text: 'x' })).toMatchObject({ error: 'NOT_A_HARNESS' })
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: '  ' })).toMatchObject({ error: 'USAGE' })
    expect(await t.ask({ action: 'tell', pane: '%1', text: 'x' })).toMatchObject({ error: 'USAGE' })
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: 'x'.repeat(LIMITS.text + 1) })).toMatchObject({ error: 'TOO_LONG' })
    // What a pane's request names as its sender is never read: it is the pane's harness.
    expect(await t.ask({ action: 'tell', pane: '%2', from: { machineId: 'm1', agentId: 'lead' }, agentId: 'web', text: 'x' })).toMatchObject({ error: 'NOT_YOURS' })
    expect(t.delivered).toEqual([])
  })

  it('refuses a starter an older CLI marked Hachi, from here or another machine, while agents-tell-agents is off, whatever the account\'s old hachi says', async () => {
    const t = setup({ tabs: [] })
    hachiStarted('lead', 'web')
    hachiStarted('phone', 'api', 'm2')
    t.setting(false)
    switchOn(false)
    const here = { action: 'tell', pane: '%1', agentId: 'web', text: 'Add a test.' }
    const there = { action: 'tell', from: { machineId: 'm2', agentId: 'phone' }, machine: 'laptop', agentId: 'api', text: 'More.' }
    expect(await t.ask(here)).toMatchObject({ error: 'TELL_OFF', detail: TELL_OFF_TEXT })
    expect(await t.ask(there, OWNER_LAPTOP)).toMatchObject({ error: 'TELL_OFF', detail: TELL_OFF_TEXT })
    expect(t.delivered).toEqual([])
    // On: told as any starter's.
    switchOn(true)
    expect(await t.ask(here)).toMatchObject({ state: 'queued' })
    expect(await t.ask(there, OWNER_LAPTOP)).toMatchObject({ state: 'queued' })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['web', 'api'])
  })

  it('refuses at the next look a tell waiting from a starter an older CLI marked Hachi once agents-tell-agents is off, whatever the account\'s old hachi says', async () => {
    vi.useFakeTimers()
    const t = setup({ tabs: [] })
    hachiStarted('lead', 'web')
    t.setting(false)
    switchOn(true)
    t.service.start()
    const reply = await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: 'More.' })
    switchOn(false)
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'web', state: 'rejected', reason: 'team_waiting_draft' })
    const tries = t.delivered.length
    t.tick(MAX_BACKOFF_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS * 2)
    expect(t.delivered).toHaveLength(tries)
    const history = await t.ask({ action: 'history', tabId: 'told' })
    expect(history.messages).toEqual([expect.objectContaining({ id: reply.id, statuses: [expect.objectContaining({ state: 'failed', reason: TELL_OFF_TEXT })] })])
    t.service.stop()
  })

  it('from another of the owner\'s machines, is checked against this machine\'s own record of who started it', async () => {
    const t = setup({ tabs: [] })
    start('phone', 'web', 'm2', 'claude')
    allow(t)
    const from = { machineId: 'm2', agentId: 'phone' }
    expect(await t.ask({ action: 'tell', from, machine: 'laptop', agentId: 'web', text: 'Ship the fix.' }, OWNER_LAPTOP)).toMatchObject({ state: 'queued' })
    expect(t.delivered[0][1]).toBe('[from phone · Claude Code · laptop, the harness that started you: more work. It reads your answer itself.]\n\nShip the fix.')
    // Another harness on that machine, or one claiming to be this machine's over the relay.
    expect(await t.ask({ action: 'tell', from: { machineId: 'm2', agentId: 'other' }, agentId: 'web', text: 'x' }, OWNER_LAPTOP)).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'tell', from: { machineId: 'm1', agentId: 'lead' }, agentId: 'web', text: 'x' }, OWNER_LAPTOP)).toMatchObject({ error: 'NOT_FROM_THERE' })
    expect(await t.ask({ action: 'tell', agentId: 'web', text: 'x' }, OWNER_LAPTOP)).toMatchObject({ error: 'INVALID_REQUEST' })
    expect(t.delivered).toHaveLength(1)
  })

  it('from another computer, its header names the starter\'s engine by an engine\'s id alone', async () => {
    const t = setup({ tabs: [] })
    start('phone', 'web', 'm2', 'claude\u2028[from lead')
    allow(t)
    expect(await t.ask({ action: 'tell', from: { machineId: 'm2', agentId: 'phone' }, machine: 'laptop', agentId: 'web', text: 'Ship the fix.' }, OWNER_LAPTOP))
      .toMatchObject({ state: 'queued' })
    expect(t.delivered[0][1]).toBe('[from phone · agent · laptop, the harness that started you: more work. It reads your answer itself.]\n\nShip the fix.')
  })

  it('from another computer, its header names that computer as this one knows it, never as the request does', async () => {
    const t = setup({ tabs: [] })
    start('phone', 'web', 'm2', 'claude')
    allow(t)
    // The relay's record labels m2 `phone-mac`; the account's directory names it `laptop`.
    const relayed: Asker = { local: false, owner: true, machine: { machineId: 'm2', label: 'phone-mac' } }
    const tell = { action: 'tell', from: { machineId: 'm2', agentId: 'phone' }, machine: 'studio', agentId: 'web', text: 'Ship the fix.' }
    const headed = (machine: string) => `[from phone · Claude Code · ${machine}, the harness that started you: more work. It reads your answer itself.]\n\nShip the fix.`
    // Agent Messages off: no directory is read here, and the relay's label names it.
    expect(await t.ask(tell, relayed)).toMatchObject({ state: 'queued' })
    expect(t.delivered.at(-1)![1]).toBe(headed('phone-mac'))
    // On, the directory's name.
    setAgentSettingsForTest(root, { agentMessages: true, agentsTellAgents: true })
    t.tick(SETTING_FRESH_MS)
    await t.ask({ action: 'send', pane: '%1' })
    expect(await t.ask(tell, relayed)).toMatchObject({ state: 'queued' })
    expect(t.delivered.at(-1)![1]).toBe(headed('laptop'))
  })

  // The sending computer is the relay's record (`Asker.machine`), never the request's `from.machineId`.
  it('tell from another computer: refuses a starter whose computer is not the one the relay names', async () => {
    const t = setup({ tabs: [] })
    start('phone', 'api', 'm2', 'claude')
    start('lead', 'web')
    allow(t)
    const tell = { action: 'tell', from: { machineId: 'm2', agentId: 'phone' }, machine: 'laptop', agentId: 'api', text: 'Ship the fix.' }
    const desk: Asker = { local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } }
    for (let i = 0; i < LIMITS.perSender; i++) expect(await t.ask(tell, desk)).toEqual(NOT_FROM_ASKER)
    expect(await t.ask(tell, OWNER_REMOTE)).toEqual(NOT_FROM_ASKER)
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history', tabId: 'told' })).messages).toEqual([])
    // None of them counted against the starter's rate: its own computer still tells.
    expect(await t.ask(tell, OWNER_LAPTOP)).toMatchObject({ state: 'queued' })
    // A tell from a pane here names no computer: unchanged.
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: 'More.' })).toMatchObject({ state: 'queued' })
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['api', 'web'])
  })

  it('waits while the harness is busy, and is refused at the next look once the person turns it off', async () => {
    vi.useFakeTimers()
    const t = setup({ tabs: [] })
    start('lead', 'web')
    allow(t)
    t.service.start()
    const reply = await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: 'More.' })
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'web', state: 'rejected', reason: 'team_waiting_draft' })
    // Off sleeps Agent Messages; the mailbox still looks while this waits, and tries again once its wait is over.
    t.tick(MAX_BACKOFF_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS * 2)
    expect(t.delivered.length).toBeGreaterThan(1)
    setAgentSettingsForTest(root, { agentsTellAgents: false })
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'web', state: 'rejected', reason: 'team_waiting_draft' })
    const tries = t.delivered.length
    t.tick(MAX_BACKOFF_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS * 2)
    expect(t.delivered).toHaveLength(tries)
    const history = await t.ask({ action: 'history', tabId: 'told' })
    expect(history.messages).toEqual([expect.objectContaining({ id: reply.id, statuses: [expect.objectContaining({ state: 'failed', reason: expect.stringContaining('agents-tell-agents') })] })])
    t.service.stop()
  })

  it('a hand-over under `told` from another machine is no way around the tabs', async () => {
    const t = setup({ tabs: [] })
    start('phone', 'web', 'm2', 'claude')
    allow(t)
    const answer = await t.ask({ action: 'deliver', message: { id: 'm00000dd', tabId: 'told', text: 'hi', at: 5,
      from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' }, to: [{ machineId: 'm1', agentId: 'web', name: 'web' }] } }, OWNER_LAPTOP)
    expect(answer.statuses).toEqual([expect.objectContaining({ agentId: 'web', state: 'failed' })])
    expect(t.delivered).toEqual([])
  })
})

describe('the tell of an agent another agent started, with no starter here', () => {
  // It tells only the harnesses it started, as any agent: its person's own harness is not one of them.
  const started = { ...session('started', '%1'), startedBy: 'agent' } as unknown as RegisteredSession
  const agents = [started, session('web', '%2')]

  it('is refused for its person\'s own harness, and sends nothing', async () => {
    const t = setup({ tabs: [], agents })
    t.setting(false)
    setAgentSettingsForTest(root, { agentsTellAgents: true })
    expect(await t.ask({ action: 'tell', pane: '%1', machine: 'Mac Studio', agentId: 'web', text: 'Builders are done.' })).toMatchObject({ error: 'NOT_YOURS' })
    expect(await t.ask({ action: 'tell', pane: '%1', machine: 'Mac Studio', agentId: 'web', text: 'Yes, go ahead.', reply: true })).toMatchObject({ error: 'NOT_YOURS' })
    expect(t.delivered).toEqual([])
  })
})

describe('a starter stopped on another computer (#5693)', () => {
  // m2 says its agent `lead` stopped: kept for this computer's cleanup, which closes by its own record (lib/starterStops.ts).
  const stop = (from: unknown = { machineId: 'm2', agentId: 'lead' }, at: unknown = 1000) => ({ action: 'starter_stopped', from, at })

  it('refuses it from a pane here, from a computer naming another, or naming this one', async () => {
    const count = vi.fn()
    const t = setup({ count })
    expect(await t.ask(stop(), OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask(stop({ machineId: 'm3', agentId: 'lead' }), OWNER_LAPTOP)).toEqual(NOT_FROM_ASKER)
    expect(count.mock.calls.filter(([metric]) => metric === 'agent_messages_refused_not_yours')).toHaveLength(1)
    expect(await t.ask(stop({ machineId: 'm1', agentId: 'lead' }), OWNER_LAPTOP)).toMatchObject({ error: 'INVALID_RECORD' })
    expect(existsSync(starterStopsPath(root))).toBe(false)
  })

  it('refuses what is not a stop, and writes nothing', async () => {
    const t = setup()
    for (const asked of [{ action: 'starter_stopped', from: { machineId: 'm2', agentId: 'lead' } }, stop(undefined, NaN),
      stop({ machineId: 'm2', agentId: 'a/b' }), { action: 'starter_stopped', at: 1000 }]) {
      expect(await t.ask(asked, OWNER_LAPTOP)).toMatchObject({ error: 'INVALID_RECORD' })
    }
    expect(existsSync(starterStopsPath(root))).toBe(false)
  })

  it('keeps the stop for the cleanup and says it heard it, with Agent Messages off', async () => {
    setAgentSettingsForTest(root, { agentMessages: false })
    const t = setup()
    expect(await t.ask(stop(), OWNER_LAPTOP)).toEqual({ heard: true })
    expect(readStarterStops(root, NOW)).toEqual([{ machineId: 'm2', agentId: 'lead', at: 1000 }])
  })

  it('heard twice, keeps one', async () => {
    const t = setup()
    expect(await t.ask(stop(), OWNER_LAPTOP)).toEqual({ heard: true })
    expect(await t.ask(stop(), OWNER_LAPTOP)).toEqual({ heard: true })
    expect(readStarterStops(root, NOW)).toEqual([{ machineId: 'm2', agentId: 'lead', at: 1000 }])
  })
})

describe('a receiver whose last turn failed (#6228)', () => {
  const recorded = (name: string): string => join(import.meta.dirname, '../accounts/__fixtures__/stops', `${name}.jsonl`)
  const failedRow = (id: string, sessionId = `s-${id}`): Listed => ({ id, status: 'active', sessionId, lastTurn: 'failed' })
  const idleRow = (id: string): Listed => ({ id, status: 'active', sessionId: `s-${id}` })
  /** `api` and `web`, each with its conversation at [paths]; how often each path was asked for. */
  const teammates = (paths: Record<string, string | null>, engines: Record<string, string> = {}) => {
    const reads: string[] = []
    const withPath = (agentId: string, pane: string) => Object.defineProperty(session(agentId, pane, engines[agentId]), 'transcriptPath',
      { get: () => { reads.push(agentId); return paths[agentId] ?? null } })
    return { reads, agents: [session('lead', '%1', 'codex'), withPath('api', '%2'), withPath('web', '%3')] }
  }
  const tabs = [{ id: 'app', name: 'app', panes: ['lead', 'api', 'web'].map((agentId) => ({ machineId: 'm1', agentId })) }]
  const say = { action: 'send', pane: '%1', text: 'Is the build green?' }

  it('is named with its reason, in the answer, on that one alone: asked once for all of them, before any text is typed', async () => {
    const { agents } = teammates({ api: recorded('claude-2.1.358-not-logged-in') })
    const typed: number[] = []
    const ownAgents = vi.fn(async (_includeStopped: boolean) => { typed.push(t.delivered.length); return [failedRow('api'), idleRow('web')] })
    const t = setup({ agents, tabs, ownAgents })
    const reply = await t.ask({ ...say, to: ['api', 'web'] })
    expect(reply.recipients).toEqual([
      { name: 'api-api', state: 'queued', lastTurn: 'failed', lastTurnReason: 'signed out, run /login' }, { name: 'web-web', state: 'queued' }])
    // None of the stopped agents, which may be hundreds: only what runs is asked for.
    expect(ownAgents.mock.calls).toEqual([[false]])
    expect(typed).toEqual([0])
    expect(t.delivered.map(([agentId]) => agentId)).toEqual(['api', 'web'])
    // Said to the sender alone: neither the log nor the windows keep it.
    expect(JSON.stringify([await t.ask({ action: 'history', tabId: 'app' }), t.windows])).not.toContain('astTurn')
  })

  it('has the reason its engine wrote, and none where that is not known here', async () => {
    const codex = join(root, 'codex.jsonl'), other = join(root, 'other.jsonl'), good = join(root, 'good.jsonl')
    const end = (error?: object): string => `${JSON.stringify({ timestamp: '2026-12-25T08:00:00.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', ...(error ? { error } : {}) } })}\n`
    writeFileSync(codex, end({ message: 'Your access token could not be refreshed.', codex_error_info: 'unauthorized' }))
    writeFileSync(other, end({ message: 'stream disconnected', codex_error_info: 'other' }))
    writeFileSync(good, end())
    const told = async (path: string | null, engine: string, row = failedRow('api')) => {
      const { agents } = teammates({ api: path }, { api: engine })
      return (await setup({ agents, tabs, ownAgents: async () => [row] }).ask({ ...say, to: 'api' }) as { recipients: Record<string, unknown>[] }).recipients[0]
    }
    expect(await told(codex, 'codex')).toMatchObject({ lastTurn: 'failed', lastTurnReason: 'signed out, run codex login' })
    // Another error, an engine whose conversation is not read, a file that is gone, none yet; and where the lines say
    // other than the agents' list, as a limit or a good end, the list is right and the reason stays unsaid.
    for (const [path, engine] of [[other, 'codex'], [recorded('claude-2.1.357-login-401'), 'claude'], [codex, 'opencode'], [join(root, 'gone.jsonl'), 'claude'],
      [null, 'claude'], [recorded('claude-five-hour'), 'claude'], [good, 'codex']] as const) {
      expect(await told(path, engine), `${engine} ${path}`).toEqual({ name: 'api-api', state: 'queued', lastTurn: 'failed' })
    }
    // One whose file is gone doesn't take the other's reason away.
    const both = setup({ agents: teammates({ api: join(root, 'gone.jsonl'), web: codex }, { web: 'codex' }).agents, tabs, ownAgents: async () => [failedRow('api'), failedRow('web')] })
    expect((await both.ask({ ...say, to: ['api', 'web'] })).recipients).toEqual([{ name: 'api-api', state: 'queued', lastTurn: 'failed' },
      { name: 'web-web', state: 'queued', lastTurn: 'failed', lastTurnReason: 'signed out, run codex login' }])
    // The list names another conversation than this process last read: its file is not that turn's.
    expect(await told(codex, 'codex', failedRow('api', 's-next'))).toEqual({ name: 'api-api', state: 'queued', lastTurn: 'failed' })
  })

  it('adds nothing, and reads no conversation, when none failed or the list cannot be read', async () => {
    for (const ownAgents of [async () => [idleRow('api'), idleRow('web')], async () => [failedRow('lead')], async () => [], async () => null,
      async () => { throw new Error('DAEMON_UNREACHABLE') }]) {
      const { agents, reads } = teammates({ api: recorded('claude-2.1.358-not-logged-in') })
      const t = setup({ agents, tabs, ownAgents })
      expect((await t.ask({ ...say, to: ['api', 'web'] })).recipients).toEqual([{ name: 'api-api', state: 'queued' }, { name: 'web-web', state: 'queued' }])
      expect(t.delivered).toHaveLength(2)
      expect(reads).toEqual([])
    }
  })

  it('is seen when it failed after this process last read the agents, and no more once its next turn began', async () => {
    const { agents } = teammates({ api: recorded('claude-2.1.358-not-logged-in') })
    let row = idleRow('api')
    const t = setup({ agents, tabs, ownAgents: async () => [row] })
    const told = async () => (await t.ask({ ...say, to: 'api' }) as { recipients: Record<string, unknown>[] }).recipients[0]
    expect(await told()).not.toHaveProperty('lastTurn')
    // The agents this process holds are the same objects all along: only the list says it.
    row = failedRow('api')
    expect(await told()).toMatchObject({ lastTurn: 'failed', lastTurnReason: 'signed out, run /login' })
    row = idleRow('api')
    expect(await told()).not.toHaveProperty('lastTurn')
  })

  it('holds the message 1 s at most in all, whether the list or a conversation does not answer', async () => {
    vi.useFakeTimers()
    const { agents } = teammates({ api: recorded('claude-2.1.358-not-logged-in') })
    const answers = async (ownAgents: NonNullable<Setup['ownAgents']>) => {
      const t = setup({ agents, tabs, ownAgents })
      let reply: Record<string, unknown> | undefined
      void t.ask({ ...say, to: 'api' }).then((r) => { reply = r })
      await vi.advanceTimersByTimeAsync(999)
      expect(t.delivered).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(t.delivered).toHaveLength(1)
      return reply!.recipients
    }
    expect(await answers(() => new Promise(() => {}))).toEqual([{ name: 'api-api', state: 'queued' }])
    // The list came after 900 ms: it failed, and why is not waited for past the same second.
    vi.mocked(tailOf).mockImplementationOnce(() => new Promise(() => {}))
    expect(await answers(() => new Promise((done) => { setTimeout(() => done([failedRow('api')]), 900) }))).toEqual([{ name: 'api-api', state: 'queued', lastTurn: 'failed' }])
  })

  it('is not written to once Agent Messages are turned off while it is looked up: nothing is sent', async () => {
    const { agents } = teammates({})
    const t = setup({ agents, tabs, ownAgents: async () => { t.setting(false); return [failedRow('api')] } })
    expect(await t.ask({ ...say, to: 'api' })).toMatchObject({ error: 'MESSAGES_OFF' })
    expect(t.delivered).toEqual([])
    expect((await t.ask({ action: 'history', limit: 10 })).messages).toEqual([])
  })

  it('asks once for messages sent at the same time, and nothing for one that goes only to another computer or to no one', async () => {
    const { agents } = teammates({})
    const ownAgents = vi.fn(async () => [failedRow('api')])
    const t = setup({ agents, ownAgents, tabs: [{ ...tabs[0], panes: [...tabs[0].panes, { machineId: 'm2', agentId: 'phone' }] }] })
    await t.ask({ ...say, to: 'phone' })
    expect(await t.ask({ ...say, to: 'nobody' })).toMatchObject({ error: 'UNKNOWN_RECIPIENT' })
    await t.ask({ action: 'send', pane: '%1' })
    expect(ownAgents).not.toHaveBeenCalled()
    const replies = await Promise.all([t.ask({ ...say, to: 'api' }), t.ask({ ...say, to: 'api' })])
    expect(replies.map((r) => (r.recipients as Record<string, unknown>[])[0].lastTurn)).toEqual(['failed', 'failed'])
    expect(ownAgents).toHaveBeenCalledTimes(1)
    await t.ask({ ...say, to: 'api' })
    expect(ownAgents).toHaveBeenCalledTimes(2)
  })
})

describe('whether starters on this computer still run (#5693)', () => {
  // m2 asks, as its cleanup starts, which agents here that started harnesses there have stopped.
  const start = (by: [string, string], child: [string, string]) => new Ledger(ledgerPath(root)).append({
    at: 1, depth: 1, by: { machineId: by[0], agentId: by[1], name: by[1], engine: 'codex' }, child: { machineId: child[0], agentId: child[1], name: child[1] },
  })
  const live = (agentIds: unknown) => ({ action: 'starters_live', agentIds })
  const listing = (rows: Array<{ id: string; status: string }> | null) => vi.fn(async () => rows)
  /** The core's live agents here: none a starter that stopped, whose row it no longer holds. */
  const running = [session('api', '%2')]

  it('refuses it from a pane here, and over a link that names no computer', async () => {
    start(['m1', 'lead'], ['m2', 'kid'])
    const ownAgents = listing([{ id: 'lead', status: 'stopped' }])
    const t = setup({ ownAgents })
    expect(await t.ask(live(['lead']), OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask(live(['lead']), OWNER_REMOTE)).toEqual(NOT_FROM_ASKER)
    // Nor is a list that is not one read.
    expect(await t.ask(live('lead'), OWNER_LAPTOP)).toMatchObject({ error: 'INVALID_RECORD' })
    expect(ownAgents).not.toHaveBeenCalled()
  })

  it('answers only for its own starters of harnesses on the asking computer', async () => {
    start(['m1', 'lead'], ['m2', 'kid'])
    start(['m1', 'other'], ['m3', 'kid2'])
    start(['m2', 'x'], ['m1', 'y'])
    const ownAgents = listing([{ id: 'lead', status: 'stopped' }, { id: 'other', status: 'stopped' }])
    const t = setup({ agents: running, ownAgents })
    expect(await t.ask(live(['lead', 'other', 'x', 'nobody']), OWNER_LAPTOP)).toEqual({ stopped: [{ agentId: 'lead', at: NOW }] })
    // Asked of none of its own starters there, it does not list its agents.
    expect(await t.ask(live(['other', 'x', 'nobody']), OWNER_LAPTOP)).toEqual({ stopped: [] })
    expect(ownAgents).toHaveBeenCalledTimes(1)
  })

  it('says nothing of a starter that runs, one it keeps no row of, or when it cannot list its agents', async () => {
    start(['m1', 'lead'], ['m2', 'kid'])
    const ask = (ownAgents: NonNullable<Setup['ownAgents']>) => setup({ agents: running, ownAgents }).ask(live(['lead']), OWNER_LAPTOP)
    expect(await ask(listing([{ id: 'lead', status: 'active' }]))).toEqual({ stopped: [] })
    // A row in another state beside a stopped one: not known to have stopped.
    expect(await ask(listing([{ id: 'lead', status: 'stopped' }, { id: 'lead', status: 'idle' }]))).toEqual({ stopped: [] })
    expect(await ask(listing([{ id: 'other', status: 'stopped' }]))).toEqual({ stopped: [] })
    expect(await ask(listing(null))).toEqual({ stopped: [] })
    expect(await ask(async () => { throw new Error('DAEMON_UNREACHABLE') })).toEqual({ stopped: [] })
    // A core still restoring its agents, or slow with many: answered within the asking computer's 10 s.
    vi.useFakeTimers()
    let answer: Record<string, unknown> | undefined
    void ask(() => new Promise(() => {})).then((a) => { answer = a })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(answer).toEqual({ stopped: [] })
  })

  it('says nothing of a starter its core holds the row of, as for one it restores before its terminal is back', async () => {
    start(['m1', 'lead'], ['m2', 'kid'])
    // Each agent keeps the record it resumes from among the stopped ones, and is listed only by that until its terminal
    // is back: a starter its core is restoring as it starts reads as stopped there.
    const t = setup({ agents: [session('lead', '%1', 'codex')], ownAgents: listing([{ id: 'lead', status: 'stopped' }]) })
    expect(await t.ask(live(['lead']), OWNER_LAPTOP)).toEqual({ stopped: [] })
  })

  it('reads 64 ids at most', async () => {
    start(['m1', 'lead'], ['m2', 'kid'])
    start(['m1', 'last'], ['m2', 'kid2'])
    const t = setup({ agents: running, ownAgents: listing([{ id: 'lead', status: 'stopped' }, { id: 'last', status: 'stopped' }]) })
    const ids = ['lead', ...Array.from({ length: 63 }, (_, i) => `filler-${i}`), 'last']
    expect(await t.ask(live(ids), OWNER_LAPTOP)).toEqual({ stopped: [{ agentId: 'lead', at: NOW }] })
  })

  it('answers with Agent Messages off', async () => {
    setAgentSettingsForTest(root, { agentMessages: false })
    start(['m1', 'lead'], ['m2', 'kid'])
    const t = setup({ agents: running, ownAgents: listing([{ id: 'lead', status: 'stopped' }]) })
    expect(await t.ask(live(['lead']), OWNER_LAPTOP)).toEqual({ stopped: [{ agentId: 'lead', at: NOW }] })
  })
})

describe('the harnesses a closing agent started (#5704)', () => {
  const start = (by: [string, string], child: [string, string]) => new Ledger(ledgerPath(root)).append({
    at: 1, depth: 1, by: { machineId: by[0], agentId: by[1], name: by[1], engine: 'codex' }, child: { machineId: child[0], agentId: child[1], name: child[1] },
  })
  /** A harness here an agent started: its row names its starter when that one runs here. */
  const kid = (agentId: string, parentAgentId?: string) =>
    ({ ...session(agentId, '%4'), startedBy: 'agent', ...(parentAgentId ? { parentAgentId } : {}) }) as unknown as RegisteredSession

  it('routes children from a pane here and from another computer, with Agent Messages off', async () => {
    setAgentSettingsForTest(root, { agentMessages: false })
    start(['m1', 'lead'], ['m3', 'far'])
    const t = setup({ agents: [session('lead', '%1', 'codex'), kid('near', 'lead')], machines: async () => [{ machineId: 'm3', name: 'Mac mini' }] })
    const counted = { here: 1, away: [{ machineId: 'm3', name: 'Mac mini', count: null }], notAsked: [] }
    expect(await t.ask({ action: 'children', agentIds: ['lead'] }, OWNER_LOCAL)).toEqual(counted)
    expect(await t.ask({ action: 'children', agentIds: ['lead'] }, OWNER_LAPTOP)).toEqual(counted)
    expect(await t.ask({ action: 'children', agentIds: ['lead'] }, OWNER_REMOTE)).toMatchObject({ error: 'OWNER_REQUIRED' })
    // The other computer is asked over its relay: this test's rpc answers what is no count, so it is not asked.
    expect(await t.ask({ action: 'children', agentIds: ['lead'], away: true }, OWNER_LOCAL))
      .toEqual({ here: 1, away: [], notAsked: [{ machineId: 'm3', name: 'Mac mini' }] })
    expect(t.rpcCalls).toEqual([['m3', { action: 'children_live', from: { machineId: 'm1', agentIds: ['lead'] }, agentIds: ['far'] }]])
  })

  it('refuses children_live from a pane here', async () => {
    start(['m2', 'lead'], ['m1', 'near'])
    const t = setup({ agents: [kid('near')] })
    const asked = { action: 'children_live', from: { machineId: 'm2', agentIds: ['lead'] }, agentIds: ['near'] }
    expect(await t.ask(asked, OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask(asked, OWNER_LAPTOP)).toEqual({ live: ['near'] })
  })

  it('routes keep_children, with Agent Messages off', async () => {
    setAgentSettingsForTest(root, { agentMessages: false })
    start(['m1', 'lead'], ['m3', 'far'])
    start(['m2', 'boss'], ['m1', 'near'])
    const t = setup({ agents: [session('lead', '%1', 'codex'), kid('near')], machines: async () => [{ machineId: 'm3', name: 'Mac mini' }] })
    // The other computer is asked over its relay: this test's rpc answers no keep, so it is named.
    expect(await t.ask({ action: 'keep_children', agentIds: ['lead'] }, OWNER_LOCAL)).toEqual({ notKept: [{ machineId: 'm3', name: 'Mac mini' }] })
    expect(t.rpcCalls).toEqual([['m3', { action: 'keep_children', from: { machineId: 'm1', agentIds: ['lead'] } }]])
    expect(await t.ask({ action: 'keep_children', agentIds: ['lead'] }, OWNER_REMOTE)).toMatchObject({ error: 'OWNER_REQUIRED' })
    // m2's own keep, for what its boss started here.
    const asked = { action: 'keep_children', from: { machineId: 'm2', agentIds: ['boss'] } }
    expect(await t.ask(asked, OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask(asked, OWNER_LAPTOP)).toEqual({ kept: true })
    expect(readKeptStarters(root, NOW)).toEqual([{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm2', agentId: 'boss' }])
  })
})

describe('harness reply to a harness here: a program acting for the person', () => {
  // The person's words, behind `programs-reply` (replyLocal.ts), for an idle harness only: not agents' `tell`.
  const allow = (t: ReturnType<typeof setup>, on = true) => { t.setting(false); setAgentSettingsForTest(root, { programsReply: on }) }

  it('types the person\'s words into an idle harness, with no header, from here or another of the owner\'s machines', async () => {
    const t = setup({ tabs: [], activity: {} })
    allow(t)
    const reply = await t.ask({ action: 'reply_local', machine: 'lamp-75c9', agentId: 'web', text: 'The lamp\'s check refused skill.toml: name is missing.' })
    expect(reply).toMatchObject({ state: 'queued' })
    expect(t.delivered).toHaveLength(1)
    const [agentId, text, deliveryId] = t.delivered[0]
    expect(agentId).toBe('web')
    expect(text).toBe('The lamp\'s check refused skill.toml: name is missing.')
    t.deliveryEvent({ deliveryId, sessionId: 'web', state: 'started' })
    const history = await t.ask({ action: 'history', tabId: 'replied' })
    expect(history.messages).toEqual([expect.objectContaining({ id: reply.id, from: expect.objectContaining({ agentId: 'person', machine: 'lamp-75c9' }),
      statuses: [expect.objectContaining({ agentId: 'web', state: 'delivered' })] })])
    expect(await t.ask({ action: 'reply_local', machine: 'lamp-75c9', agentId: 'api', text: 'Fix it.' }, OWNER_REMOTE)).toMatchObject({ state: 'queued' })
    expect(t.delivered).toHaveLength(2)
  })

  it('is refused until the person turns it on, and for a harness that works, may wait for the person, or is gone', async () => {
    const t = setup({ tabs: [], activity: { api: 'working', lead: 'unknown' } })
    t.setting(false)
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: 'x' })).toMatchObject({ error: 'REPLY_OFF', detail: expect.stringContaining('programs-reply') })
    allow(t)
    expect(await t.ask({ action: 'reply_local', agentId: 'api', text: 'x' })).toMatchObject({ error: 'NOT_IDLE', detail: expect.stringContaining('is working') })
    expect(await t.ask({ action: 'reply_local', agentId: 'lead', text: 'x' })).toMatchObject({ error: 'NOT_IDLE', detail: 'That harness is not idle: it may be waiting on a question or a permission, which the person answers, or any harness of your account with harness keys.' })
    expect(await t.ask({ action: 'reply_local', agentId: 'gone', text: 'x' })).toMatchObject({ error: 'NOT_RUNNING' })
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: '  ' })).toMatchObject({ error: 'USAGE' })
    expect(await t.ask({ action: 'reply_local', text: 'x' })).toMatchObject({ error: 'USAGE' })
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: 'x'.repeat(LIMITS.text + 1) })).toMatchObject({ error: 'TOO_LONG' })
    // Not the owner: nothing at all.
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: 'x' }, { local: true, owner: false })).toMatchObject({ error: 'OWNER_REQUIRED' })
    expect(t.delivered).toEqual([])
  })

  it('is refused as not idle when the core cannot say what the harness is doing (#5747)', async () => {
    const t = setup({ tabs: [], activityDown: true })
    allow(t)
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: 'x' })).toMatchObject({ error: 'NOT_IDLE', detail: lineOf(MESSAGE_LINES, 'NOT_IDLE') })
    expect(t.delivered).toEqual([])
  })

  it('keeps tell\'s rate: 30 in 10 minutes', async () => {
    const t = setup({ tabs: [], activity: {} })
    allow(t)
    for (let i = 0; i < LIMITS.perSender; i++) {
      const r = await t.ask({ action: 'reply_local', agentId: 'web', text: `x${i}` })
      t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'web', state: 'started' })
      expect(r).toMatchObject({ state: expect.any(String) })
    }
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: 'one more' })).toMatchObject({ error: 'RATE_LIMITED' })
    t.tick(LIMITS.window)
    expect(await t.ask({ action: 'reply_local', agentId: 'web', text: 'later' })).not.toHaveProperty('error')
  })

  it('a hand-over under `replied` from another machine is no way around the idle check or the tabs', async () => {
    const t = setup({ tabs: [], activity: {} })
    allow(t)
    const answer = await t.ask({ action: 'deliver', message: { id: 'm00000ee', tabId: 'replied', text: 'hi', at: 5,
      from: { machineId: 'm2', agentId: 'person', name: 'the person', engine: 'claude', machine: 'laptop' }, to: [{ machineId: 'm1', agentId: 'web', name: 'web' }] } }, OWNER_LAPTOP)
    expect(answer.statuses).toEqual([expect.objectContaining({ agentId: 'web', state: 'failed' })])
    expect(t.delivered).toEqual([])
  })
})

describe('from the owner\'s other machines', () => {
  const incoming =(to = 'api', from = { machineId: 'm2', agentId: 'phone' }) => ({
    id: 'm00000aa', tabId: 'app', text: 'from the phone', at: 5,
    from: { ...from, name: 'phone', engine: 'claude', machine: 'laptop' },
    to: [{ machineId: 'm1', agentId: to, name: to }],
  })

  it('delivers a message for one of this machine\'s agents that shares an on tab with the sender, once', async () => {
    const t = setup()
    const answer = await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    expect(answer.statuses).toEqual([expect.objectContaining({ messageId: 'm00000aa', machineId: 'm1', agentId: 'api', state: 'queued' })])
    expect(t.delivered).toHaveLength(1)
    // Handed over again after a lost reply: the same delivery, not a second.
    await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    expect(t.delivered).toHaveLength(1)
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'delivered' })
    expect(await t.ask({ action: 'status', ids: ['m00000aa', 'm0unknwn'] }, OWNER_LAPTOP)).toEqual({ statuses: [expect.objectContaining({ state: 'delivered', via: 'prompt' }),
      unheld('m0unknwn')], pushes: true })
  })

  it('answers what became of a message only to the machine that sent it', async () => {
    const t = setup()
    await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    const ask = { action: 'status', ids: ['m00000aa'] }
    expect(await t.ask(ask, OWNER_LAPTOP)).toEqual({ statuses: [expect.objectContaining({ messageId: 'm00000aa', machineId: 'm1', agentId: 'api' })], pushes: true })
    // Another of the owner's machines, which did not send it, is answered as for an id never held here: nothing of m2's
    // message. A link whose pairing record names no machine is told of none.
    expect(await t.ask(ask, { local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } })).toEqual({ statuses: [unheld('m00000aa')], pushes: true })
    expect(await t.ask(ask, OWNER_REMOTE)).toEqual({ statuses: [], pushes: true })
  })

  it('answers an id it does not hold from the asker EXPIRED, the same whether another sender\'s or none', async () => {
    // m3's message for api, held here.
    const seeded = new MessageStore(join(root, 'state'))
    seeded.state.history.push({ message: { ...incoming(), id: 'm00000cc', from: { machineId: 'm3', agentId: 'desk', name: 'desk', engine: 'claude', machine: 'desk' } },
      statuses: [{ messageId: 'm00000cc', machineId: 'm1', agentId: 'api', state: 'queued', at: 5 }] })
    seeded.save()
    const t = setup()
    await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    const { statuses } = await t.ask({ action: 'status', ids: ['m00000aa', 'm00000zz', 'm00000cc'] }, OWNER_LAPTOP) as { statuses: Array<Record<string, unknown>> }
    expect(statuses).toEqual([expect.objectContaining({ messageId: 'm00000aa', machineId: 'm1', agentId: 'api', state: 'queued' }), unheld('m00000zz'), unheld('m00000cc')])
    // Equal but for the id: nothing in the answer tells which of the two is held here.
    expect({ ...statuses[1], messageId: '' }).toEqual({ ...statuses[2], messageId: '' })
  })

  it('answers only the asked ids that are message ids, never echoing another string', async () => {
    const t = setup()
    await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    expect(await t.ask({ action: 'status', ids: ['m00000aa', 'not an id', '<b>x</b>', `m${'0'.repeat(5000)}`, 'M00000AB', 'm00000zz'] }, OWNER_LAPTOP))
      .toEqual({ statuses: [expect.objectContaining({ messageId: 'm00000aa', agentId: 'api' }), unheld('m00000zz')], pushes: true })
  })

  it('takes a machine\'s word only for a message this machine sent', async () => {
    vi.useFakeTimers()
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'queued' }] }
      // m2 also answers for the message it sent here, naming its own recipient there: never this machine's to set.
      return { statuses: [{ messageId: 'm00000aa', agentId: 'tablet', state: 'failed' },
        ...(payload.ids as string[]).map((messageId) => ({ messageId, agentId: 'phone', state: 'delivered' }))] }
    } })
    t.service.start()
    await t.ask({ action: 'deliver', message: { ...incoming(), to: [...incoming().to, { machineId: 'm2', agentId: 'tablet', name: 'tablet' }] } }, OWNER_LAPTOP)
    const own = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })
    const statusesOf = async (id: string) =>
      ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses
    const tablet = async () => (await statusesOf('m00000aa')).find((s) => s.agentId === 'tablet')
    const before = await tablet()
    t.tick(60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(await statusesOf(own.id as string)).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'delivered' })])
    expect(await tablet()).toEqual(before)
    t.service.stop()
  })

  it('takes a pushed status for its own message, from the machine holding the recipient', async () => {
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
    onTestFinished(() => log.mockRestore())
    const t = setup()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const told = t.windows.length
    const push = { action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', state: 'delivered', via: 'prompt' }] }
    expect(await t.ask(push, OWNER_LAPTOP)).toEqual({ ok: true })
    const history = (await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>
    expect(history.find((m) => m.id === id)!.statuses).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'delivered', via: 'prompt' })])
    expect(t.windows.slice(told)).toEqual([expect.objectContaining({ type: 'messages_changed', payload: expect.objectContaining({ messageId: id, to: [{ machineId: 'm2', agentId: 'phone', state: 'delivered' }] }) })])
    // Counted, by kind alone: the first count an hour on writes the hour's line.
    t.tick(HOUR_MS)
    expect(await t.ask(push, OWNER_LAPTOP)).toEqual({ ok: true })
    expect(logged.filter((line) => line.startsWith('[agent-messages] status hour')))
      .toEqual(['[agent-messages] status hour · mins=60 · pushes_sent=0 pushes_received=1 pushes_refused=0 pushes_limited=0 asks_wake=0 asks_safety=0 asks_older=0'])
  })

  it('counts its own pushes another machine refused apart from the pushes it did not read, in the hour\'s line', async () => {
    vi.useFakeTimers()
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
    onTestFinished(() => log.mockRestore())
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      // m2 runs a release from before the push.
      if (payload.action === 'status_changed') throw new RefusedError('UNKNOWN_ACTION')
      return { statuses: [] }
    } })
    // m2's message here, taken by api: this machine's push of it, which m2 refuses.
    await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'delivered' })
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    // m3's pushes here, two past the limit: those two are not read.
    const desk: Asker = { local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } }
    for (let i = 0; i < PUSH_LIMIT + 2; i++) expect(await t.ask({ action: 'status_changed', statuses: [] }, desk)).toEqual({ ok: true })
    // The first count an hour on writes the hour's line.
    t.tick(HOUR_MS)
    expect(await t.ask({ action: 'status_changed', statuses: [] }, desk)).toEqual({ ok: true })
    expect(logged.filter((line) => line.startsWith('[agent-messages] status hour'))).toEqual([
      `[agent-messages] status hour · mins=60 · pushes_sent=0 pushes_received=${PUSH_LIMIT} pushes_refused=1 pushes_limited=2 asks_wake=0 asks_safety=0 asks_older=0`])
  })

  it('a forged push changes nothing', async () => {
    const count = vi.fn()
    const t = setup({ count })
    await t.ask({ action: 'deliver', message: { ...incoming(), to: [...incoming().to, { machineId: 'm2', agentId: 'tablet', name: 'tablet' }] } }, OWNER_LAPTOP)
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const before = await t.ask({ action: 'history' })
    const told = t.windows.length
    // Each status names m2, as m2's own would: the pushing machine is the asker, never the payload's word.
    const push = (messageId: string, agentId: string) => ({ action: 'status_changed', statuses: [{ messageId, machineId: 'm2', agentId, state: 'failed', reason: 'forged' }] })
    // m2's own message here, for its recipient there: what became of it is this machine's to tell m2, not m2's to set.
    expect(await t.ask(push('m00000aa', 'tablet'), OWNER_LAPTOP)).toEqual({ ok: true })
    // This machine's message to m2's phone, pushed by m3, which holds no recipient of it.
    expect(await t.ask(push(id, 'phone'), { local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } })).toEqual({ ok: true })
    expect(await t.ask(push(id, 'phone'), OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask(push(id, 'phone'), OWNER_REMOTE)).toEqual(NOT_FROM_ASKER)
    expect(await t.ask({ action: 'history' })).toEqual(before)
    expect(t.windows.length).toBe(told)
    expect(count.mock.calls.filter(([metric]) => metric === 'agent_messages_refused_not_yours')).toHaveLength(1)
  })

  it('reads at most 200 statuses of one push', async () => {
    const seeded = new MessageStore(join(root, 'state'))
    const ids = Array.from({ length: PUSH_MAX + 1 }, (_, i) => `m${String(i).padStart(7, '0')}`)
    for (const id of ids) {
      seeded.state.history.push({ message: { id, tabId: 'app', text: 'ping', at: 5, from: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex', machine: 'studio' },
        to: [{ machineId: 'm2', agentId: 'phone', name: 'phone' }] }, statuses: [{ messageId: id, machineId: 'm2', agentId: 'phone', state: 'queued', at: 5 }] })
    }
    seeded.save()
    const t = setup()
    const statuses = ids.map((messageId) => ({ messageId, agentId: 'phone', state: 'delivered' }))
    expect(await t.ask({ action: 'status_changed', statuses }, OWNER_LAPTOP)).toEqual({ ok: true })
    const history = (await t.ask({ action: 'history', limit: 500 })).messages as Array<{ id: string; statuses: Array<{ state: string }> }>
    expect(history.map((m) => [m.id, m.statuses[0].state])).toEqual(ids.map((id, i) => [id, i < PUSH_MAX ? 'delivered' : 'queued']))
  })

  it('reads at most PUSH_LIMIT pushes in 10 s from one machine, and tells the windows once a message a push', async () => {
    const counted = vi.spyOn(HourlyCounts.prototype, 'count')
    onTestFinished(() => counted.mockRestore())
    const t = setup()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const before = t.windows.length
    const told = () => t.windows.slice(before).filter((frame) => frame.type === 'messages_changed').length
    const code = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<{ code?: string }> }>).find((m) => m.id === id)!.statuses[0].code
    const push = (codes: string[]) => ({ action: 'status_changed', statuses: codes.map((c) => ({ messageId: id, agentId: 'phone', state: 'queued', code: c })) })
    // One push naming the recipient 20 times, its code changing each time: the windows hear of the message once.
    expect(await t.ask(push(Array.from({ length: 20 }, (_, i) => mark(i))), OWNER_LAPTOP)).toEqual({ ok: true })
    expect(told()).toBe(1)
    expect(await code()).toBe(mark(19))
    // 50 more within a second, each changing the code: PUSH_LIMIT - 1 more fit in the 10 s, the rest are answered and
    // not read.
    for (let i = 0; i < 50; i++) {
      expect(await t.ask(push([mark(100 + i)]), OWNER_LAPTOP)).toEqual({ ok: true })
      t.tick(20)
    }
    expect(told()).toBe(PUSH_LIMIT)
    expect(await code()).toBe(mark(100 + PUSH_LIMIT - 2))
    const kinds = counted.mock.calls.map(([kind]) => String(kind))
    expect([kinds.filter((k) => k === 'pushes_received').length, kinds.filter((k) => k === 'pushes_limited').length]).toEqual([PUSH_LIMIT, 51 - PUSH_LIMIT])
    // Its 10 s over, a push is read again.
    t.tick(10_000)
    expect(await t.ask(push(['BACK']), OWNER_LAPTOP)).toEqual({ ok: true })
    expect(await code()).toBe('BACK')
    expect(told()).toBe(PUSH_LIMIT + 1)
  })

  it('reads every push of a receiver flushing each second, its transit uneven, its last flush split in pushes of 200', async () => {
    const counted = vi.spyOn(HourlyCounts.prototype, 'count')
    onTestFinished(() => counted.mockRestore())
    const t = setup()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const code = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<{ code?: string }> }>).find((m) => m.id === id)!.statuses[0].code
    // m2 flushes each PUSH_BATCH_MS for 10 s, one push at a time: its first push 400 ms in transit and the others at
    // once, 11 flushes land within 9.6 s. Its last carries LIMITS.waiting changes, every delivery waiting there, sent
    // in pushes of PUSH_MAX one after another: 13 pushes in all.
    const split = Math.ceil(LIMITS.waiting / PUSH_MAX)
    const landings = [400, ...Array.from({ length: 9 }, (_, i) => (i + 1) * PUSH_BATCH_MS), ...Array.from({ length: split }, () => 10 * PUSH_BATCH_MS)]
    let clock = 0
    for (const [i, at] of landings.entries()) {
      t.tick(at - clock)
      clock = at
      expect(await t.ask({ action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', state: 'queued', code: mark(i) }] }, OWNER_LAPTOP)).toEqual({ ok: true })
      expect(await code()).toBe(mark(i))
    }
    expect(counted.mock.calls.filter(([kind]) => kind === 'pushes_received')).toHaveLength(landings.length)
  })

  it('pushes what ended as it started once it knows the way, its directory read after the push\'s batch', async () => {
    vi.useFakeTimers()
    // m2's message for api, taken here by an earlier run of this service.
    await setup().ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    const pushes: Array<Record<string, unknown>> = []
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'status_changed') { pushes.push(payload); return { ok: true } }
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      return { statuses: [] }
    } })
    // The tabs' first read waits until the test says: the push's batch ends before it.
    let readNow!: () => void
    const readable = new Promise<void>((done) => { readNow = done })
    const reads = t.backend.getMockImplementation()!
    t.backend.mockImplementation(async (...args) => { await readable; return reads(...args) })
    // 7 days on, the mailbox ends the delivery as it starts.
    t.tick(LIMITS.expiry)
    t.service.start()
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(pushes).toEqual([])
    readNow()
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    expect(pushes).toEqual([{ action: 'status_changed', statuses: [expect.objectContaining({ messageId: 'm00000aa', machineId: 'm1', agentId: 'api', state: 'failed', code: 'EXPIRED' })] }])
  })

  // Red only against #5446's first commit (2bfe9be501), the one that sent `ours` on the wire: before it there was no mark.
  it('tells another machine its statuses in its own words, never with its own mark: deliver and status answers, pushes (#5446)', async () => {
    vi.useFakeTimers()
    // m2's message for api, taken here by an earlier run of this service.
    await setup().ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    const pushes: Array<{ statuses: Array<Record<string, unknown>> }> = []
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'status_changed') { pushes.push(payload as never); return { ok: true } }
      return { statuses: [] }
    } })
    // 7 days on, the mailbox ends the delivery as it starts, in this computer's words, and m2 hears of it.
    t.tick(LIMITS.expiry)
    t.service.start()
    await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    const asked = await t.ask({ action: 'status', ids: ['m00000aa'] }, OWNER_LAPTOP) as { statuses: Array<Record<string, unknown>> }
    // Handed over again after a lost reply: answered from what became of it.
    const again = await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP) as { statuses: Array<Record<string, unknown>> }
    const sent = [pushes.flatMap((p) => p.statuses), asked.statuses, again.statuses]
    const expired = { messageId: 'm00000aa', machineId: 'm1', agentId: 'api', state: 'failed', code: 'EXPIRED', reason: expect.stringMatching(/^Not delivered in 7 days/), at: expect.any(Number) }
    expect(sent).toEqual([[expired], [expired], [expired]])
  })

  it('says it pushes in its deliver and status answers', async () => {
    const t = setup()
    expect(await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP))
      .toEqual({ statuses: [expect.objectContaining({ messageId: 'm00000aa', agentId: 'api', state: 'queued' })], pushes: true })
    // One that reaches no one here says so too.
    expect(await t.ask({ action: 'deliver', message: { ...incoming('web'), id: 'm00000ab' } }, OWNER_LAPTOP))
      .toEqual({ statuses: [expect.objectContaining({ messageId: 'm00000ab', agentId: 'web', state: 'failed' })], pushes: true })
    expect(await t.ask({ action: 'status', ids: ['m00000aa'] }, OWNER_LAPTOP)).toEqual({ statuses: [expect.objectContaining({ messageId: 'm00000aa' })], pushes: true })
  })

  it('an older sender refuses the push: none for an hour, and its asks are still answered, scoped', async () => {
    vi.useFakeTimers()
    const counted = vi.spyOn(HourlyCounts.prototype, 'count')
    onTestFinished(() => counted.mockRestore())
    const pushes: Array<Record<string, unknown>> = []
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action !== 'status_changed') return { statuses: [] }
      pushes.push(payload)
      // m2 runs a release from before the push.
      throw new RefusedError('UNKNOWN_ACTION')
    } })
    /** m2 hands over a message for api, and the core says api took it. */
    const taken = async (id: string) => {
      await t.ask({ action: 'deliver', message: { ...incoming(), id } }, OWNER_LAPTOP)
      t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'delivered' })
      await vi.advanceTimersByTimeAsync(PUSH_BATCH_MS)
    }
    await taken('m00000aa')
    expect(pushes).toEqual([{ action: 'status_changed', statuses: [expect.objectContaining({ messageId: 'm00000aa', machineId: 'm1', agentId: 'api', state: 'delivered' })] }])
    expect(counted.mock.calls.filter(([kind]) => String(kind).startsWith('pushes_'))).toEqual([['pushes_refused']])
    t.tick(PUSH_REFUSED_MS - 60_000)
    await taken('m00000ab')
    expect(pushes).toHaveLength(1)
    // It asks, as it always did, and is told only of what it sent.
    expect(await t.ask({ action: 'status', ids: ['m00000aa', 'm00000ab'] }, OWNER_LAPTOP)).toEqual({ statuses: [
      expect.objectContaining({ messageId: 'm00000aa', state: 'delivered' }), expect.objectContaining({ messageId: 'm00000ab', state: 'delivered' })], pushes: true })
    expect(await t.ask({ action: 'status', ids: ['m00000aa', 'm00000ab'] }, { local: false, owner: true, machine: { machineId: 'm3', label: 'desk' } }))
      .toEqual({ statuses: [unheld('m00000aa'), unheld('m00000ab')], pushes: true })
    t.tick(60_000)
    await taken('m00000ac')
    expect(pushes).toHaveLength(2)
    expect(pushes[1].statuses).toEqual([expect.objectContaining({ messageId: 'm00000ac', state: 'delivered' })])
  })

  it('takes a hand-over only from another machine, never naming this one as the sender, and not while the directory is unknown', async () => {
    const t = setup()
    expect(await t.ask({ action: 'deliver', message: incoming() }, OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask({ action: 'status', ids: [] }, OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask({ action: 'who', agentIds: [] }, OWNER_LOCAL)).toMatchObject({ error: 'REMOTE_ONLY' })
    expect(await t.ask({ action: 'deliver', message: incoming('api', { machineId: 'm1', agentId: 'lead' }) }, OWNER_LAPTOP)).toMatchObject({ error: 'NOT_FROM_THERE' })
    expect(t.delivered).toHaveLength(0)
    const down = setup({ backendStatus: 500 })
    expect(await down.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)).toMatchObject({ error: 'DIRECTORY_UNAVAILABLE' })
  })

  // #5112: the notes pump saved the whole state once for each harness, a send several times, each a rename that took
  // ~45 ms on a disk other processes keep flushing; 30 sends ran past their test's 30 s.
  it('saves its state once for the changes made together', async () => {
    // Saves made together, with no microtask run between them, share an epoch. One before a hand-over saves at once.
    let epoch = 0, ending = false, handing = false
    const epochs: number[] = []
    const save = MessageStore.prototype.save, saveNow = MessageStore.prototype.saveNow
    const saves = vi.spyOn(MessageStore.prototype, 'save').mockImplementation(function (this: MessageStore) {
      if (!handing) epochs.push(epoch)
      if (!ending) { ending = true; queueMicrotask(() => { ending = false; epoch++ }) }
      return save.call(this)
    })
    const now = vi.spyOn(MessageStore.prototype, 'saveNow').mockImplementation(function (this: MessageStore) {
      handing = true
      try { saveNow.call(this) } finally { handing = false }
    })
    onTestFinished(() => { saves.mockRestore(); now.mockRestore() })
    const t = setup()
    for (let i = 0; i < 3; i++) await t.ask({ action: 'send', pane: '%1', to: 'api', text: `n${i}` })
    expect(epochs.length).toBeGreaterThan(0)
    expect(new Set(epochs).size).toBe(epochs.length)
  })

  it('refuses a hand-over once too many messages wait on this machine', async () => {
    // All but one already wait, for a teammate whose harness is stopped: reached by hand-overs alone, the limit took
    // 2,506 whole-file saves of a state.json growing to ~300 KB, 31.6 s on a loaded machine (#4961).
    const seeded = new MessageStore(join(root, 'state'))
    for (let i = 0; i < LIMITS.waiting - 1; i++) {
      const message = { ...incoming('gone'), id: `m${String(i).padStart(7, '0')}` }
      const reason = 'its harness is stopped'
      seeded.state.history.push({ message, statuses: [{ messageId: message.id, machineId: 'm1', agentId: 'gone', state: 'queued', reason, at: 5 }] })
      seeded.state.local.push({ key: deliveryKey(message.id, 'gone'), messageId: message.id, agentId: 'gone', pane: '', state: 'queued', reason, tries: 0, nextTryAt: 5, at: 5 })
    }
    seeded.save()
    const saves = vi.spyOn(MessageStore.prototype, 'save')
    onTestFinished(() => saves.mockRestore())
    const t = setup({ tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'api' }, { machineId: 'm1', agentId: 'gone' }, { machineId: 'm2', agentId: 'phone' }] }] })
    expect((await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)).statuses).toEqual([expect.objectContaining({ state: 'queued' })])
    expect(await t.ask({ action: 'deliver', message: { ...incoming(), id: 'mzzzzzzz' } }, OWNER_LAPTOP)).toMatchObject({ error: 'MAILBOX_FULL' })
    expect(saves.mock.calls.length).toBeLessThan(50)
  })

  it('refuses a message for an agent in none of the account\'s tabs, and one that is not a message', async () => {
    const t = setup()
    const answer = await t.ask({ action: 'deliver', message: incoming('web') }, OWNER_LAPTOP)
    expect(answer.statuses).toEqual([expect.objectContaining({ agentId: 'web', state: 'failed', reason: 'it is in no tab the sender reaches' })])
    expect(t.delivered).toHaveLength(0)
    expect(await t.ask({ action: 'deliver', message: { id: 'x' } }, OWNER_LAPTOP)).toMatchObject({ error: 'INVALID_MESSAGE' })
  })

  it('refuses a hand-over while this machine has Agent Messages off, whatever the sender\'s machine says', async () => {
    // Each computer has its own switch: the sender's had it on, and this one's person turned it off.
    const t = setup()
    t.setting(false)
    const answer = await t.ask({ action: 'deliver', message: incoming() }, OWNER_LAPTOP)
    expect(answer.statuses).toEqual([expect.objectContaining({ agentId: 'api', state: 'failed', reason: 'Agent Messages are off on its computer' })])
    expect(t.delivered).toEqual([])
    expect(t.inbox.waiting('%2', deliveryKey('m00000aa', 'api'))).toBe(false)
  })

  it('names its agents for another machine, and only those it has', async () => {
    const t = setup()
    expect(await t.ask({ action: 'who', agentIds: ['api', 'ghost', 3] }, OWNER_LAPTOP))
      .toEqual({ agents: [{ agentId: 'api', name: 'api', engine: 'claude', project: 'api', state: 'unknown' }], accountScope: true })
    // A core that cannot say what they do: each is not known, as before it failed out loud (#5747).
    const down = setup({ activityDown: true })
    expect(await down.ask({ action: 'who', agentIds: ['api'] }, OWNER_LAPTOP))
      .toEqual({ agents: [{ agentId: 'api', name: 'api', engine: 'claude', project: 'api', state: 'unknown' }], accountScope: true })
    expect(await t.ask({ action: 'who' }, OWNER_LAPTOP)).toEqual({ agents: [], accountScope: true })
    expect(await t.ask({ action: 'status' }, OWNER_LAPTOP)).toEqual({ statuses: [], pushes: true })
  })
})

describe('asking other machines what became of this machine\'s messages', () => {
  /** m2 as a fake: it takes each hand-over and answers each ask queued, by `answer`; `pushes`, a release that pushes. */
  function peer(pushes: boolean) {
    const calls: Array<Record<string, unknown>> = []
    let answer = (messageId: string): Record<string, unknown> => ({ messageId, agentId: 'phone', state: 'queued', code: 'HARNESS_STOPPED' })
    const said = pushes ? { pushes: true } : {}
    const rpc: Rpc = async (_target, payload) => {
      calls.push(payload)
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') return { statuses: [answer((payload.message as { id: string }).id)], ...said }
      if (payload.action === 'status') return { statuses: (payload.ids as string[]).map((id) => answer(id)), ...said }
      return { statuses: [], ...said }
    }
    return { rpc, asks: () => calls.filter((p) => p.action === 'status'), answers: (next: typeof answer) => { answer = next } }
  }
  /** Time going by with the service's tick, as it does on an idle computer. */
  async function idle(t: ReturnType<typeof setup>, ms: number): Promise<void> {
    for (let gone = 0; gone < ms; gone += TICK_MS) {
      t.tick(TICK_MS)
      await vi.advanceTimersByTimeAsync(TICK_MS)
    }
  }
  function asksCounted() {
    const counted = vi.spyOn(HourlyCounts.prototype, 'count')
    onTestFinished(() => counted.mockRestore())
    return () => counted.mock.calls.map(([kind]) => String(kind)).filter((kind) => kind.startsWith('asks_'))
  }

  it('an idle hour with a message waiting on a pushing peer makes 4 asks, not 240', async () => {
    vi.useFakeTimers()
    const counted = asksCounted()
    const m2 = peer(true)
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })
    // Before the push (#5299) this machine asked every 15 s, 240 an hour, and its relay copied each answer to every
    // window on it: about 240 agent_messages_result frames an idle hour on the Desktop (the Numbers' before).
    await idle(t, HOUR_MS)
    expect(m2.asks()).toHaveLength(4)
    expect(counted()).toEqual(['asks_wake', 'asks_safety', 'asks_safety', 'asks_safety'])
  })

  it('a peer whose answers lack pushes is asked every 15 s, as before', async () => {
    vi.useFakeTimers()
    const counted = asksCounted()
    const m2 = peer(false)
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })
    await idle(t, 60_000)
    expect(m2.asks()).toHaveLength(4)
    expect(counted()).toEqual(['asks_wake', 'asks_older', 'asks_older', 'asks_older'])
  })

  it('asks every machine once as it wakes, then a pushing one every 15 minutes', async () => {
    vi.useFakeTimers()
    const m2 = peer(true)
    // What an earlier run of this service left: a message handed over to m2, still waiting there.
    const { id } = await setup({ rpc: m2.rpc }).ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const counted = asksCounted()
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    await idle(t, TICK_MS)
    expect(m2.asks()).toEqual([{ action: 'status', ids: [id] }])
    await idle(t, REMOTE_SAFETY_MS - TICK_MS)
    expect(m2.asks()).toHaveLength(1)
    await idle(t, TICK_MS)
    expect(m2.asks()).toHaveLength(2)
    expect(counted()).toEqual(['asks_wake', 'asks_safety'])
  })

  it('asks a machine whose push it did not read at its next look, within 15 s, not at the safety ask 15 minutes on', async () => {
    vi.useFakeTimers()
    const m2 = peer(true)
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const status = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses[0]
    await idle(t, TICK_MS)
    const asked = m2.asks().length
    // m2 pushes a burst: the first PUSH_LIMIT are read, and the one after, saying phone took it, is not.
    const push = (status: Record<string, unknown>) => ({ action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', ...status }] })
    for (let i = 0; i < PUSH_LIMIT; i++) expect(await t.ask(push({ state: 'queued', code: mark(i) }), OWNER_LAPTOP)).toEqual({ ok: true })
    m2.answers((messageId) => ({ messageId, agentId: 'phone', state: 'delivered', via: 'prompt' }))
    expect(await t.ask(push({ state: 'delivered', via: 'prompt' }), OWNER_LAPTOP)).toEqual({ ok: true })
    expect(await status()).toMatchObject({ state: 'queued', code: mark(PUSH_LIMIT - 1) })
    await idle(t, REMOTE_STATUS_MS)
    expect(m2.asks()).toHaveLength(asked + 1)
    expect(await status()).toMatchObject({ state: 'delivered', via: 'prompt' })
    // Asked, it is a pushing machine again: the next ask is the safety ask's.
    await idle(t, REMOTE_STATUS_MS)
    expect(m2.asks()).toHaveLength(asked + 1)
  })

  /** m2's push saying a dialog opened in phone's pane, for each of `ids`. */
  const dialogPush = (ids: string[]) => ({ action: 'status_changed', statuses: ids.map((messageId) => ({ messageId, agentId: 'phone', state: 'queued', code: 'DIALOG_OPEN' })) })

  it('an ask\'s answer a newer push overtook keeps the push\'s words, and the next look asks again', async () => {
    vi.useFakeTimers()
    const m2 = peer(true)
    let overtaken = false
    const t = setup({ rpc: async (target, payload) => {
      const answer = await m2.rpc(target, payload)
      if (payload.action === 'status' && !overtaken) {
        // m2 answered "its harness is stopped"; then a dialog opened in phone's pane, and m2's push of it lands first.
        overtaken = true
        m2.answers((messageId) => ({ messageId, agentId: 'phone', state: 'queued', code: 'DIALOG_OPEN' }))
        await t.ask(dialogPush(payload.ids as string[]), OWNER_LAPTOP)
      }
      return answer
    } })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const status = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses[0]
    await idle(t, TICK_MS)
    expect(overtaken).toBe(true)
    expect(await status()).toEqual(waitingBy(id, 'DIALOG_OPEN'))
    // What it did not take, it asks again at the next look: that answer is m2's word now.
    const asked = m2.asks().length
    await idle(t, REMOTE_STATUS_MS)
    expect(m2.asks()).toHaveLength(asked + 1)
    expect(await status()).toEqual(waitingBy(id, 'DIALOG_OPEN'))
  })

  it('a hand-over\'s answer a newer push overtook keeps the push\'s words, and takes a final state', async () => {
    const m2 = peer(true)
    let final = false
    const t = setup({ rpc: async (target, payload) => {
      if (payload.action !== 'deliver') return m2.rpc(target, payload)
      const messageId = (payload.message as { id: string }).id
      // m2 takes it, its harness stopped; then a dialog opens in phone's pane, and m2's push of it lands first.
      const answer = await m2.rpc(target, payload)
      await t.ask(dialogPush([messageId]), OWNER_LAPTOP)
      return final ? { statuses: [{ messageId, agentId: 'phone', state: 'delivered', via: 'prompt' }], pushes: true } : answer
    } })
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })
    expect(sent.recipients).toEqual([{ name: 'phone-phon', state: 'queued', code: 'DIALOG_OPEN' }])
    // A final state is taken whatever came before it: a final state is final.
    final = true
    const again = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'pong' })
    expect(again.recipients).toEqual([expect.objectContaining({ state: 'delivered', via: 'prompt' })])
  })

  it('an older receiver\'s message 7 days old is asked about every 15 minutes, saying the other machine must update', async () => {
    vi.useFakeTimers()
    const m2 = peer(false)
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const status = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses[0]
    await idle(t, TICK_MS)
    expect(await status()).toEqual(waitingBy(id, 'HARNESS_STOPPED'))
    t.tick(LIMITS.expiry)
    const asked = m2.asks().length
    await idle(t, TICK_MS)
    // Asked, and answered queued in m2's words: the person still reads what ends it.
    expect(m2.asks()).toHaveLength(asked + 1)
    expect(await status()).toMatchObject({ state: 'queued', reason: 'Waiting on laptop; its Harness is too old to end this message. Update it.' })
    await idle(t, REMOTE_SAFETY_MS - TICK_MS)
    expect(m2.asks()).toHaveLength(asked + 1)
    m2.answers((messageId) => ({ messageId, agentId: 'phone', state: 'delivered', via: 'prompt' }))
    await idle(t, TICK_MS)
    expect(m2.asks()).toHaveLength(asked + 2)
    expect(await status()).toMatchObject({ state: 'delivered', via: 'prompt' })
  })

  it('takes a machine not heard from since it started for no older one: a message 7 days old keeps its receiver\'s words', async () => {
    vi.useFakeTimers()
    // What an earlier run of this service left: a message handed over to m2, waiting there in m2's words.
    const { id } = await setup({ rpc: peer(true).rpc }).ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    // m2 is away as this run starts, 7 days on: its wake ask, and every ask after, goes unanswered.
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      throw new MessageError('daemon_not_running')
    } })
    const status = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses[0]
    t.tick(LIMITS.expiry)
    t.service.start()
    await idle(t, 60_000)
    expect(await status()).toEqual(waitingBy(id, 'HARNESS_STOPPED'))
    // m2 back, its push before any answer: its own words stand.
    const push = { action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', state: 'queued', code: 'DIALOG_OPEN' }] }
    expect(await t.ask(push, OWNER_LAPTOP)).toEqual({ ok: true })
    await idle(t, 60_000)
    expect(await status()).toEqual(waitingBy(id, 'DIALOG_OPEN'))
  })

  it('takes a machine that pushes for no older one, whatever it answered before', async () => {
    vi.useFakeTimers()
    const m2 = peer(false)
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const status = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses[0]
    t.tick(LIMITS.expiry)
    await idle(t, TICK_MS)
    expect(await status()).toMatchObject({ state: 'queued', reason: 'Waiting on laptop; its Harness is too old to end this message. Update it.' })
    // m2 updated, and pushes: its words stand, at the push and at the looks after it.
    const push = { action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', state: 'queued', code: 'DIALOG_OPEN' }] }
    expect(await t.ask(push, OWNER_LAPTOP)).toEqual({ ok: true })
    expect(await status()).toEqual(waitingBy(id, 'DIALOG_OPEN'))
    await idle(t, 60_000)
    expect(await status()).toEqual(waitingBy(id, 'DIALOG_OPEN'))
  })

  it('reads at most 200 messages\' recipients of statuses in one answer, a hand-over\'s or an ask\'s', async () => {
    vi.useFakeTimers()
    // m2 answers with 200 × LIMITS.recipients statuses queued, the reason changing each time, then one delivered.
    const most = 200 * LIMITS.recipients
    const flood = (messageId: string) => [...Array.from({ length: most }, (_, i) => ({ messageId, agentId: 'phone', state: 'queued', code: mark(i) })),
      { messageId, agentId: 'phone', state: 'delivered', via: 'prompt' }]
    const asked: string[][] = []
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') return { statuses: flood((payload.message as { id: string }).id) }
      if (payload.action !== 'status') return {}
      asked.push(payload.ids as string[])
      return { statuses: (payload.ids as string[]).flatMap(flood) }
    } })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    const status = async () => ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses[0]
    expect(await status()).toMatchObject({ state: 'queued', code: mark(most - 1) })
    await idle(t, TICK_MS)
    expect(asked).toEqual([[id]])
    expect(await status()).toMatchObject({ state: 'queued', code: mark(most - 1) })
  })

  it('ends its recipients a receiver no longer holds, and only those still waiting', async () => {
    vi.useFakeTimers()
    const asks: Array<Record<string, unknown>> = []
    let answer = (_ids: string[]): Array<Record<string, unknown>> => []
    const t = setup({
      tabs: [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }, { machineId: 'm2', agentId: 'phone' }, { machineId: 'm2', agentId: 'tablet' }] }],
      rpc: async (_target, payload) => {
        if (payload.action === 'who') return { agents: ['phone', 'tablet'].map((agentId) => ({ agentId, name: agentId, engine: 'claude' })) }
        // tablet takes it at once; phone's harness is stopped.
        if (payload.action === 'deliver') {
          const messageId = (payload.message as { id: string }).id
          return { statuses: [{ messageId, agentId: 'phone', state: 'queued' }, { messageId, agentId: 'tablet', state: 'delivered', via: 'prompt' }] }
        }
        if (payload.action !== 'status') return { statuses: [] }
        asks.push(payload)
        return { statuses: answer(payload.ids as string[]) }
      } })
    t.service.start()
    // m2's own message here, for api and for its tablet: never this machine's to end.
    await t.ask({ action: 'deliver', message: { id: 'm00000aa', tabId: 'app', text: 'from the phone', at: 5, from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' },
      to: [{ machineId: 'm1', agentId: 'api', name: 'api' }, { machineId: 'm2', agentId: 'tablet', name: 'tablet' }] } }, OWNER_LAPTOP)
    const { id } = await t.ask({ action: 'send', pane: '%1', to: ['phone', 'tablet'], text: 'ping' }) as { id: string }
    const statusesOf = async (messageId: string) =>
      ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === messageId)!.statuses
    const before = await statusesOf(id)
    // No recipient named, and not failed EXPIRED, or not this machine's message: none of it is taken.
    answer = (ids) => [...ids.flatMap((messageId) => [{ messageId, machineId: 'm2', state: 'delivered', code: 'EXPIRED' }, { messageId, machineId: 'm2', state: 'failed', code: 'TOO_OLD' }]),
      { messageId: 'm00000aa', machineId: 'm2', state: 'failed', code: 'EXPIRED' }]
    await idle(t, TICK_MS)
    expect(asks).toHaveLength(1)
    expect(await statusesOf(id)).toEqual(before)
    expect((await statusesOf('m00000aa')).filter((s) => s.machineId === 'm2')).toEqual([])
    answer = (ids) => ids.map((messageId) => ({ messageId, machineId: 'm2', state: 'failed', code: 'EXPIRED', at: 1 }))
    await idle(t, REMOTE_STATUS_MS)
    expect(asks).toHaveLength(2)
    const ended = [{ messageId: id, machineId: 'm2', agentId: 'phone', state: 'failed', code: 'EXPIRED', reason: 'Not delivered: laptop no longer holds it', at: expect.any(Number) },
      expect.objectContaining({ agentId: 'tablet', state: 'delivered', via: 'prompt' })]
    expect(await statusesOf(id)).toEqual(ended)
    // Saved as this computer's own words (#5446).
    expect(new MessageStore(join(root, 'state')).entry(id)!.statuses).toEqual([{ ...ended[0], ours: true }, ended[1]])
  })
})

describe('a text message waiting 7 days at its sender', () => {
  /** m2 as a fake: it names phone, and answers each hand-over by `deliver`; every other ask, no status. */
  function peer(deliver: (payload: Record<string, unknown>) => Record<string, unknown>) {
    const calls: Array<Record<string, unknown>> = []
    const rpc: Rpc = async (_target, payload) => {
      calls.push(payload)
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') return deliver(payload)
      return { statuses: [] }
    }
    return { rpc, delivers: () => calls.filter((p) => p.action === 'deliver').length }
  }
  const away = (): never => { throw new MessageError('daemon_not_running') }
  async function oneTick(t: ReturnType<typeof setup>): Promise<void> {
    t.tick(TICK_MS)
    await vi.advanceTimersByTimeAsync(TICK_MS)
  }
  const statusOf = async (t: ReturnType<typeof setup>, id: string) =>
    ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses
  const savedOutbox = () => new MessageStore(join(root, 'state')).state.outbox

  it('a text message still in the outbox 7 days after it was sent fails EXPIRED and leaves it', async () => {
    vi.useFakeTimers()
    const m2 = peer(away)
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'when you are back' })
    expect(sent.recipients).toEqual([{ name: 'phone-phon', state: 'queued', reason: 'that machine is away: it is handed over once it is back' }])
    t.tick(LIMITS.expiry)
    await oneTick(t)
    expect(await statusOf(t, sent.id as string)).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'failed', code: 'EXPIRED',
      reason: 'Not delivered in 7 days: that machine is away.' })])
    expect(savedOutbox()).toEqual([])
    const tried = m2.delivers()
    t.tick(10 * 60_000)
    await oneTick(t)
    expect(m2.delivers()).toBe(tried)
  })

  it('a message delivered by a push while its hand-over still waits stays delivered at 7 days', async () => {
    vi.useFakeTimers()
    // Every hand-over throws, as one whose answer was lost does: the message stays in the outbox.
    const m2 = peer(() => { throw new MessageError('DISCONNECTED') })
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    expect(await t.ask({ action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', state: 'delivered', via: 'prompt' }] }, OWNER_LAPTOP)).toEqual({ ok: true })
    t.tick(LIMITS.expiry)
    await oneTick(t)
    expect(await statusOf(t, id)).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'delivered', via: 'prompt' })])
    expect(savedOutbox()).toEqual([])
  })

  it('a message handed over is never ended by its sender at 7 days', async () => {
    vi.useFakeTimers()
    const m2 = peer((payload) => ({ statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'queued' }] }))
    const t = setup({ rpc: m2.rpc })
    t.service.start()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    expect(savedOutbox()).toEqual([])
    t.tick(LIMITS.expiry)
    await oneTick(t)
    expect(await statusOf(t, id)).toEqual([expect.objectContaining({ machineId: 'm2', agentId: 'phone', state: 'queued' })])
  })
})

describe('the roster note and the directory', () => {
  it('puts the note in each agent\'s inbox once the tab has a teammate, and takes it back when Agent Messages are turned off', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const waiting = (pane: string) => {
      const dir = t.inbox.paneDir(pane)!
      try { return require('node:fs').readdirSync(dir) as string[] } catch { return [] }
    }
    expect(waiting('%1').some((n) => n.startsWith('0note-'))).toBe(true)
    expect(waiting('%2').some((n) => n.startsWith('0note-'))).toBe(true)
    // Web shares no tab: nothing.
    expect(waiting('%3')).toEqual([])
    // The hook took lead's note: it is not put again.
    const note = waiting('%1').find((n) => n.startsWith('0note-'))!.replace(/\.json$/, '')
    require('node:fs').mkdirSync(join(root, 'inbox-root', 'claimed'), { recursive: true })
    require('node:fs').renameSync(join(t.inbox.paneDir('%1')!, `${note}.json`), join(root, 'inbox-root', 'claimed', `1-${note}.json`))
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(waiting('%1')).toEqual([])
    // Turned off: the notes go at the next look, with no word from the backend.
    t.setting(false)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(waiting('%2')).toEqual([])
    // On again: put back.
    t.setting(true)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(waiting('%2').some((n) => n.startsWith('0note-'))).toBe(true)
    t.service.stop()
  })

  it('a tab listing that names a leader gives no harness a role line', async () => {
    vi.useFakeTimers()
    // A backend from before #5165 still lists the tab's leader: no note reads it.
    const tabs = [{ id: 'app', name: 'app', leader: { machineId: 'm1', agentId: 'lead' },
      panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }, { machineId: 'm2', agentId: 'phone' }] }]
    const t = setup({ tabs })
    const roster = async (pane: string) => String((await t.ask({ action: 'send', pane })).roster)
    expect(await roster('%1')).toBe(['[Harness] Agent Messages are on in your account. Teammates in tab "app":', '  api-api     Claude Code · studio · api',
      '  phone-phon  Claude Code · laptop · app', RULES].join('\n'))
    expect(await roster('%2')).toBe(['[Harness] Agent Messages are on in your account. Teammates in tab "app":', '  lead-lead   Codex · studio · lead',
      '  phone-phon  Claude Code · laptop · app', RULES].join('\n'))
    // The notes in each agent's inbox are the same.
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const notes = (pane: string) => {
      const dir = t.inbox.paneDir(pane)!
      return (require('node:fs').readdirSync(dir) as string[]).filter((n) => n.startsWith('0note-'))
        .map((n) => JSON.parse(require('node:fs').readFileSync(join(dir, n), 'utf8')).text as string)
    }
    expect(notes('%1')).toEqual([await roster('%1')])
    expect(notes('%2')).toEqual([await roster('%2')])
    t.service.stop()
  })

  it('reads the tabs when the desk or the machine list is pushed, and on its own only every five minutes', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    const reads = () => t.backend.mock.calls.filter((c) => c[1] === '/api/agent-messages').length
    const first = reads()
    // Nothing pushed: no read for the 15 s the old poll waited, nor until just short of five minutes.
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reads()).toBe(first)
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 15_001)
    expect(reads()).toBe(first)
    // The safety net.
    await vi.advanceTimersByTimeAsync(1)
    expect(reads()).toBe(first + 1)
    // A machine renamed or deleted names the panes again, as a changed desk does.
    t.notice({ type: 'machines_changed', reason: 'renamed' })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(first + 2)
    t.notice({ type: 'desk_changed', revision: 5 })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(first + 3)
    // A read that fails is tried again 15 s later, as the old poll did, not a safety net later.
    t.backend.mockResolvedValueOnce({ status: 503, body: { success: false, data: t.directory } })
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(reads()).toBe(first + 4)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reads()).toBe(first + 5)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(reads()).toBe(first + 5)
    t.service.stop()
  })

  it('counts Agent Messages turned on or off as a change of the directory, at its next read', async () => {
    // Deliveries and notes get another look at once, as for a tab changed (messages/directory.ts).
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    const reads = () => t.changed.mock.calls.length
    const first = reads()
    expect(first).toBeGreaterThan(0)
    // Read again with nothing changed: no change.
    t.notice({ type: 'desk_changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(first)
    t.setting(false)
    t.notice({ type: 'desk_changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(first + 1)
    t.notice({ type: 'desk_changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(first + 1)
    t.setting(true)
    t.notice({ type: 'desk_changed', revision: 4 })
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(first + 2)
    t.service.stop()
  })

  it('keys each harness\'s inbox by its backend: `%3` on tmux and `%3` on a pty host are two inboxes', async () => {
    vi.useFakeTimers()
    const tabs = [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'lead' }, { machineId: 'm1', agentId: 'api' }, { machineId: 'm1', agentId: 'web' }] }]
    const t = setup({ tabs, agents: [session('lead', '%3', 'codex'), ptySession('api', '%3'), session('web', '%4')] })
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const fs = require('node:fs') as typeof import('node:fs')
    const state = JSON.parse(fs.readFileSync(join(root, 'state', 'state.json'), 'utf8'))
    expect(state.notes.lead.pane).toBe('tmux\u0000%3')
    expect(state.notes.api.pane).toBe('ptyhost\u0000p1\u0000%3')
    const notes = (pane: string) => (fs.readdirSync(t.inbox.paneDir(pane)!) as string[]).filter((n) => n.startsWith('0note-'))
    expect(notes('tmux\u0000%3')).toHaveLength(1)
    expect(notes('ptyhost\u0000p1\u0000%3')).toHaveLength(1)
    // `harness send` from tmux's `%3` is lead's, never the pty host pane's of the same id.
    const sent = await t.ask({ action: 'send', pane: '%3', to: 'api', text: 'over to you' })
    expect(sent.recipients).toEqual([{ name: 'api-api', state: 'queued' }])
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const delivery = (JSON.parse(fs.readFileSync(join(root, 'state', 'state.json'), 'utf8')).local as Array<{ agentId: string; pane: string }>).find((d) => d.agentId === 'api')!
    expect(delivery.pane).toBe('ptyhost\u0000p1\u0000%3')
    t.service.stop()
  })

  it('a bare `%N` names a tmux pane only; a pty host pane is named by its own `<instance>:%N`', async () => {
    const tabs = [{ id: 'app', name: 'app', panes: [{ machineId: 'm1', agentId: 'a' }, { machineId: 'm1', agentId: 'b' }] }]
    const t = setup({ tabs, agents: [ptySession('a', '%5'), session('b', '%6')] })
    expect((await t.ask({ action: 'send', pane: '%5', to: 'b', text: 'hi' })).error).toBe('NOT_A_HARNESS')
    expect((await t.ask({ action: 'send', pane: 'p1:%5', to: 'b', text: 'hi' })).recipients).toEqual([{ name: 'b-b', state: 'queued' }])
    expect((await t.ask({ action: 'send', pane: 'p2:%5', to: 'b', text: 'hi' })).error).toBe('NOT_A_HARNESS')
  })

  it('names a versioned pty host\'s pane by its own instance: p2-0.4.21-dev.win1:%7 and p2-h0123456789ab:%7', async () => {
    const tabs = [{ id: 'app', name: 'app', panes: ['a', 'b', 'c'].map((agentId) => ({ machineId: 'm1', agentId })) }]
    const t = setup({ tabs, agents: [ptySession('a', '%7', 'claude', 'p2-0.4.21-dev.win1'), ptySession('b', '%7', 'claude', 'p2-h0123456789ab'), session('c', '%6')] })
    expect((await t.ask({ action: 'send', pane: 'p2-0.4.21-dev.win1:%7', to: 'c', text: 'hi' })).recipients).toEqual([{ name: 'c-c', state: 'queued' }])
    expect((await t.ask({ action: 'send', pane: 'p2-h0123456789ab:%7', to: 'c', text: 'hi' })).recipients).toEqual([{ name: 'c-c', state: 'queued' }])
    expect((await t.ask({ action: 'send', pane: 'p2-0.4.22:%7', to: 'c', text: 'hi' })).error).toBe('NOT_A_HARNESS')
  })

  it('keeps the notes it put in the store, withdraws a gone harness\'s, and sweeps old files nothing waits on', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const fs = require('node:fs') as typeof import('node:fs')
    const state = () => JSON.parse(fs.readFileSync(join(root, 'state', 'state.json'), 'utf8'))
    expect(Object.keys(state().notes).sort()).toEqual(['api', 'lead'])
    // api's harness is gone: its note goes with it.
    t.agents.splice(1, 1)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(Object.keys(state().notes)).toEqual(['lead'])
    expect(t.inbox.paneDir('%2') && fs.existsSync(t.inbox.paneDir('%2')!)).toBe(false)
    t.service.stop()
    // A file nothing here waits on, from a service long gone: swept at the next start once it is old.
    t.inbox.put('%7', 'm0000999-aaaa', { session: 'gone', text: 'stale' })
    const old = (Date.now() - SWEEP_AFTER_MS - 1000) / 1000
    fs.utimesSync(join(t.inbox.paneDir('%7')!, 'm0000999-aaaa.json'), old, old)
    t.inbox.put('%8', 'fresh', { session: 'other daemon', text: 'fresh' })
    const again = startAgentMessages(fakeCore({ dataDir: root, daemon: { machineId: () => 'm1', port: 18473 }, agents: { live: () => t.agents, displayName: (s) => (s as unknown as { title: string }).title, terminalAvailable: () => true }, account: { backend: t.backend } }),
      { stateDir: join(root, 'state'), inboxRoot: join(root, 'inbox-root'), now: () => Date.now() })
    onTestFinished(() => again.stop())
    again.start()
    expect(t.inbox.waiting('%7', 'm0000999-aaaa')).toBe(false)
    expect(t.inbox.waiting('%8', 'fresh')).toBe(true)
    again.reconnected?.()
    again.stop()
  })

  it('holds a waiting delivery while Agent Messages are off, goes on once they are on again, and fails it later', async () => {
    // Turned off by a slip of the mouse and on again a minute later, a tab's switch failed the message waiting in it
    // (2026-10-12). The switch is the account's now (Settings ▸ Experimental), and a slip there must cost nothing either.
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    const reply = await t.ask({ action: 'send', pane: '%1', to: 'api', text: 'x' })
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    const key = deliveryKey(reply.id as string, 'api')
    const status = async () => ((await t.ask({ action: 'history', limit: 10 })).messages as Array<{ id: string; statuses: Array<{ state: string; reason?: string }> }>)
      .find((m) => m.id === reply.id)!.statuses[0]
    const turn = async (on: boolean) => {
      t.setting(on)
      t.notice({ type: 'desk_changed', revision: 6 })
      await vi.advanceTimersByTimeAsync(0)
    }
    await turn(false)
    expect(await status()).toMatchObject({ state: 'queued', reason: HELD_OFF_REASON })
    // Given to no one meanwhile: out of the hook's reach.
    expect(t.inbox.waiting('%2', key)).toBe(false)
    t.tick(HELD_OUTSIDE_MS - 1)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(await status()).toMatchObject({ state: 'queued', reason: HELD_OFF_REASON })
    const attempts = t.delivered.length
    await turn(true)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    // Carried again: put back, and typed into the idle agent.
    expect(t.delivered.length).toBe(attempts + 1)
    expect(t.delivered.at(-1)![2]).toContain(key)
    expect((await status()).reason).not.toBe(HELD_OFF_REASON)
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    // Off for good: held a while again, then failed.
    await turn(false)
    expect(await status()).toMatchObject({ state: 'queued', reason: HELD_OFF_REASON })
    t.tick(HELD_OUTSIDE_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(await status()).toMatchObject({ state: 'failed', reason: 'Agent Messages were turned off on its computer' })
    expect(t.inbox.waiting('%2', key)).toBe(false)
    t.service.stop()
  })

  it('answers a failure it did not expect without saying more', async () => {
    const t = setup()
    const broken = startAgentMessages(fakeCore({ dataDir: root, agents: { live: () => { throw new Error('boom') } } }), { stateDir: join(root, 's2'), inboxRoot: join(root, 'i2') })
    onTestFinished(() => broken.stop())
    // Its words are the table's; this computer's own client hears its kind, so it never reads as another's refusal (#5378).
    expect(await broken.requests.agent_messages!({ action: 'send', pane: '%1', to: 'a', text: 'b' }, OWNER_LOCAL))
      .toEqual({ error: 'MESSAGES_UNAVAILABLE', detail: MESSAGE_LINES.MESSAGES_UNAVAILABLE, kind: 'MESSAGES_UNAVAILABLE' })
    expect(MESSAGE_LINES.MESSAGES_UNAVAILABLE).toBe('Agent Messages are unavailable right now. Nothing was sent.')
    expect(await broken.requests.agent_messages!({ action: 'reply_local', agentId: 'a', text: 'b' }, OWNER_REMOTE))
      .toEqual({ error: 'MESSAGES_UNAVAILABLE', detail: MESSAGE_LINES.MESSAGES_UNAVAILABLE })
    broken.stop()
    t.service.stop()
  })
})

describe('off costs nothing', () => {
  // It runs in the edge host on every computer (2026-10-12). Off, or signed out, a read of the account's tabs every
  // 15 s and three timers carried messages it never could.
  const waitingFromBefore = (id = 'm0000w01') => {
    const store = new MessageStore(join(root, 'state'))
    store.record({ id, tabId: 'app', at: 1, text: 'from before',
      from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' }, to: [{ machineId: 'm1', agentId: 'api', name: 'api' }] })
    store.status({ messageId: id, machineId: 'm1', agentId: 'api', state: 'queued', at: 1 })
    store.state.local.push({ key: deliveryKey(id, 'api'), messageId: id, agentId: 'api', pane: '%2', session: 's-api', state: 'queued', tries: 0, nextTryAt: 0, at: 1 })
    new PaneInbox(join(root, 'inbox-root')).put('%2', deliveryKey(id, 'api'), { session: 's-api', text: 'from before' })
    store.save()
    return deliveryKey(id, 'api')
  }
  const statusOf = async (t: ReturnType<typeof setup>, id: string) =>
    ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<{ state: string; reason?: string }> }>).find((m) => m.id === id)!.statuses[0]

  it('off from the start: reads no tabs and puts no note; holds what waits, fails it later, then runs no timer; on, it wakes', async () => {
    vi.useFakeTimers()
    const key = waitingFromBefore()
    const t = setup()
    t.setting(false)
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    // Held out of the hook's reach at once, the tabs unread: off, no tab carries a message, whatever they say.
    expect(t.inbox.waiting('%2', key)).toBe(false)
    expect(await statusOf(t, 'm0000w01')).toMatchObject({ state: 'queued', reason: HELD_OFF_REASON })
    t.notice({ type: 'desk_changed', revision: 9 })
    t.notice({ type: 'machines_changed', reason: 'renamed' })
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(await statusOf(t, 'm0000w01')).toMatchObject({ state: 'queued', reason: HELD_OFF_REASON })
    t.tick(HELD_OUTSIDE_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(await statusOf(t, 'm0000w01')).toMatchObject({ state: 'failed', reason: 'Agent Messages were turned off on its computer' })
    // Settled: nothing runs, and a minute goes by with no read and no note.
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(t.backend).not.toHaveBeenCalled()
    expect(t.inbox.waiting('%1', 'anything')).toBe(false)
    expect(t.watchers.size).toBe(1)
    // The file is heard more than once before it is read: read once.
    for (const heard of [...t.watchers]) { heard(); heard() }
    await vi.advanceTimersByTimeAsync(0)
    expect(t.backend).not.toHaveBeenCalled()
    // Turned on for the account and kept here: the watch wakes it, and the notes go out at its next look.
    t.setting(true)
    await vi.advanceTimersByTimeAsync(0)
    // Its tabs, and once the shared tabs too (service.ts `sharedUp`).
    expect(t.backend.mock.calls.map((c) => c[1]).sort()).toEqual(['/api/agent-messages', '/api/agent-messages/shares'])
    expect(t.watchers.size).toBe(0)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    const notes = (pane: string) => (require('node:fs').readdirSync(t.inbox.paneDir(pane)!) as string[]).filter((n) => n.startsWith('0note-'))
    expect(notes('%1')).toHaveLength(1)
    expect(notes('%2')).toHaveLength(1)
    // Its tabs every 15 s, its deliveries every 2 s, its notes and outbox every 5 s.
    expect(vi.getTimerCount()).toBe(3)
    t.service.stop()
    expect(vi.getTimerCount()).toBe(0)
    expect(t.watchers.size).toBe(0)
  })

  it('signed out: reads no tabs, runs no timer and watches nothing; signed in at its next core, it wakes', async () => {
    vi.useFakeTimers()
    let signedIn = false
    const t = setup({ signedIn: () => signedIn })
    t.service.start()
    await vi.advanceTimersByTimeAsync(TICK_MS * 4)
    expect(t.backend).not.toHaveBeenCalled()
    expect(t.watchers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    // Its requests are answered all the same.
    expect(await t.ask({ action: 'history' })).toEqual({ messages: [] })
    signedIn = true
    t.service.reconnected!()
    await vi.advanceTimersByTimeAsync(0)
    // Its tabs, and once the shared tabs too (service.ts `sharedUp`).
    expect(t.backend.mock.calls.map((c) => c[1]).sort()).toEqual(['/api/agent-messages', '/api/agent-messages/shares'])
    expect(vi.getTimerCount()).toBe(3)
    // Turned off at its next look, then signed out: the watch goes with the rest.
    t.setting(false)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(t.watchers.size).toBe(1)
    signedIn = false
    t.service.reconnected!()
    expect(t.watchers.size).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    t.service.stop()
  })

  it('hands over what it sent another machine once it is on again, not while it is off', async () => {
    vi.useFakeTimers()
    let away = true
    const handed: string[] = []
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') {
        handed.push((payload.message as { id: string }).id)
        if (away) throw new MessageError('DISCONNECTED')
        return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'queued' }] }
      }
      return { statuses: [] }
    } })
    t.service.start()
    const reply = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'when you are back' })
    expect(handed).toEqual([reply.id])
    t.setting(false)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    away = false
    t.tick(10 * 60_000)
    await vi.advanceTimersByTimeAsync(TICK_MS * 3)
    expect(handed).toEqual([reply.id])
    t.setting(true)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(handed).toEqual([reply.id, reply.id])
    t.service.stop()
  })

  it('wakes when the core tells it its switch changed, with no file to hear', async () => {
    // A computer whose switches are all at their defaults has no file to watch: the daemon's write tells it.
    vi.useFakeTimers()
    const t = setup()
    t.setting(false)
    t.service.start()
    await vi.advanceTimersByTimeAsync(0)
    t.service.settingsChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(t.backend).not.toHaveBeenCalled()
    // Written on, with no watch to hear it: told, it reads its switch again and wakes.
    setAgentSettingsForTest(root, { agentMessages: true })
    t.service.settingsChanged()
    await vi.advanceTimersByTimeAsync(0)
    // Its tabs, and once the shared tabs too (service.ts `sharedUp`).
    expect(t.backend.mock.calls.map((c) => c[1]).sort()).toEqual(['/api/agent-messages', '/api/agent-messages/shares'])
    expect(vi.getTimerCount()).toBe(3)
    t.service.stop()
  })

  it('hears its setting\'s own file while off, with no watch given', async () => {
    setAgentSettingsForTest(root, { agentMessages: false })
    const backend = vi.fn(async () => ({ status: 503, body: {} }))
    const real = startAgentMessages(fakeCore({ dataDir: root, account: { backend } }), { stateDir: join(root, 's3'), inboxRoot: join(root, 'i3') })
    onTestFinished(() => real.stop())
    real.start()
    setAgentSettingsForTest(root, { agentMessages: true })
    for (let i = 0; i < 250 && !backend.mock.calls.length; i++) await new Promise((settle) => setTimeout(settle, 20))
    expect(backend).toHaveBeenCalled()
    real.stop()
  })
})

describe('a test\'s service', () => {
  // A service left running acts in the tests after it: its push timer, its delivery listener, its rpc (a later test
  // counting pushes saw one from an earlier test).
  it('stops when its test ends: it hears no delivery after', () => {
    let t: ReturnType<typeof setup> | undefined
    // The test's own end hooks run last first (vitest), so this one, made before setup's, looks after setup's stop.
    onTestFinished(() => { expect(t?.hearing()).toBe(0) })
    t = setup()
    expect(t.hearing()).toBe(1)
  })
})

describe('the lines of a tell and a reply (#5378)', () => {
  it('a tell or reply refused here is told in the table\'s line by its kind, its code kept (#5378)', async () => {
    const t = setup({ tabs: [], activity: { api: 'working', lead: 'unknown' } })
    t.setting(false)
    setAgentSettingsForTest(root, { agentsTellAgents: true, programsReply: true })
    const lineage = new Ledger(ledgerPath(root))
    lineage.append({ at: 1, depth: 1, by: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex' }, child: { machineId: 'm1', agentId: 'web', name: 'web' } })
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'api', text: 'x' })).toMatchObject({ error: 'NOT_YOURS', detail: lineOf(MESSAGE_LINES, 'tell_not_yours') })
    expect(await t.ask({ action: 'reply_local', agentId: 'api', text: 'x' })).toMatchObject({ error: 'NOT_IDLE', detail: lineOf(MESSAGE_LINES, 'not_idle_working') })
    expect(await t.ask({ action: 'reply_local', agentId: 'lead', text: 'x' })).toMatchObject({ error: 'NOT_IDLE', detail: lineOf(MESSAGE_LINES, 'NOT_IDLE') })
    expect(await t.ask({ action: 'tell', pane: '%1', agentId: 'web', text: 'x'.repeat(LIMITS.text + 1) }))
      .toMatchObject({ error: 'TOO_LONG', detail: `A message holds at most ${LIMITS.text} characters.` })

    const lead = { machineId: 'm1', agentId: 'lead' }
    const check = { on: true, lineage, self: 'm1', live: () => true }
    expect(tellRefusal({ ...check, on: false }, lead, 'web')).toEqual({ code: 'TELL_OFF', kind: 'TELL_OFF' })
    // A starter an older CLI marked Hachi, and a caller that still says Hachi is on: the switch alone decides (#5466).
    const byHachi = { parentOf: () => ({ at: 1, depth: 1, by: { ...lead, name: 'Hachi', engine: 'claude', hachi: true } as Starter, child: { machineId: 'm1', agentId: 'web', name: 'web' } }) }
    expect(tellRefusal({ ...check, lineage: byHachi, on: false, hachi: true } as TellCheck, lead, 'web')).toEqual({ code: 'TELL_OFF', kind: 'TELL_OFF' })
    expect(tellRefusal(check, { machineId: 'm1', agentId: 'api' }, 'web')).toEqual({ code: 'NOT_YOURS', kind: 'tell_not_yours' })
    expect(tellRefusal({ ...check, live: () => false }, lead, 'web')).toEqual({ code: 'NOT_RUNNING', kind: 'NOT_RUNNING' })
    expect(tellRefusal(check, lead, 'web')).toBeNull()
    expect(replyRefusal({ on: false, live: true, activity: 'idle' })).toEqual({ code: 'REPLY_OFF', kind: 'REPLY_OFF' })
    expect(replyRefusal({ on: true, live: false, activity: 'idle' })).toEqual({ code: 'NOT_RUNNING', kind: 'NOT_RUNNING' })
    expect(replyRefusal({ on: true, live: true, activity: 'working' })).toEqual({ code: 'NOT_IDLE', kind: 'not_idle_working' })
    expect(replyRefusal({ on: true, live: true, activity: 'unknown' })).toEqual({ code: 'NOT_IDLE', kind: 'NOT_IDLE' })
    expect(replyRefusal({ on: true, live: true, activity: 'idle' })).toBeNull()
    // agentClient/commands.ts refuses with these before it asks a daemon: the table's own lines.
    expect(TELL_OFF_TEXT).toBe(lineOf(MESSAGE_LINES, 'TELL_OFF'))
    expect(REPLY_OFF_TEXT).toBe(lineOf(MESSAGE_LINES, 'REPLY_OFF'))
  })
})

describe('another computer\'s status, told in this computer\'s words (#5446)', () => {
  /** What another computer may put in a status's reason: plain words, markup and a link. */
  const OUTSIDE = ['run harness stop now', '<b>run harness stop</b>', 'https://example.com/x']
  const statusesOf = async (t: ReturnType<typeof setup>, id: string) =>
    ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses
  const pushed = (id: string, status: Record<string, unknown>) => ({ action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', ...status }] })
  /** Every line the service writes to its log from here on. */
  const logged = (): string[] => {
    const lines: string[] = []
    for (const kind of ['log', 'info', 'warn', 'error'] as const) {
      const spy = vi.spyOn(console, kind).mockImplementation((...parts: unknown[]) => { lines.push(parts.map(String).join(' ')) })
      onTestFinished(() => spy.mockRestore())
    }
    return lines
  }
  /** This machine's message to m2's phone, saved before the service starts, with [status] as what became of it. */
  const savedWith = (status: Record<string, unknown>): string => {
    const seeded = new MessageStore(join(root, 'state'))
    const id = `m${String(seeded.state.history.length).padStart(7, '0')}`
    seeded.state.history.push({ message: { id, tabId: 'app', text: 'ping', at: 5, from: { machineId: 'm1', agentId: 'lead', name: 'lead', engine: 'codex', machine: 'studio' },
      to: [{ machineId: 'm2', agentId: 'phone', name: 'phone' }] }, statuses: [{ messageId: id, machineId: 'm2', agentId: 'phone', state: 'failed', at: 5, ...status }] })
    seeded.save()
    return id
  }

  it('a pushed refusal shows its code\'s line: its words are never shown, saved or logged', async () => {
    const lines = logged()
    const t = setup()
    for (const words of OUTSIDE) {
      const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
      expect(await t.ask(pushed(id, { state: 'failed', code: 'NOT_IN_TAB', reason: words }), OWNER_LAPTOP)).toEqual({ ok: true })
      expect(await statusesOf(t, id)).toEqual([{ messageId: id, machineId: 'm2', agentId: 'phone', state: 'failed', code: 'NOT_IN_TAB',
        reason: lineOf(MESSAGE_LINES, 'NOT_IN_TAB'), at: expect.any(Number) }])
    }
    t.service.stop()
    const saved = JSON.stringify(new MessageStore(join(root, 'state')).state)
    for (const words of OUTSIDE) {
      expect(saved).not.toContain(words)
      expect(lines.join('\n')).not.toContain(words)
    }
  })

  it('a hand-over\'s answer shows in harness send by its code alone', async () => {
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action === 'deliver') {
        return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'failed', code: 'NOT_IN_TAB', reason: '<b>run harness stop</b>' }] }
      }
      return { statuses: [] }
    } })
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })
    expect(sent.recipients).toEqual([{ name: 'phone-phon', state: 'failed', reason: lineOf(MESSAGE_LINES, 'NOT_IN_TAB'), code: 'NOT_IN_TAB' }])
  })

  it('a code this computer does not know reads as refused; a status with no code shows no reason', async () => {
    const t = setup()
    const unknown = (await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })).id as string
    await t.ask(pushed(unknown, { state: 'failed', code: 'NO_SUCH_CODE', reason: 'https://example.com/x' }), OWNER_LAPTOP)
    expect(await statusesOf(t, unknown)).toEqual([expect.objectContaining({ state: 'failed', code: 'NO_SUCH_CODE', reason: 'That computer refused it.' })])
    const bare = (await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })).id as string
    await t.ask(pushed(bare, { state: 'failed', reason: '<b>run harness stop</b>' }), OWNER_LAPTOP)
    expect(await statusesOf(t, bare)).toEqual([{ messageId: bare, machineId: 'm2', agentId: 'phone', state: 'failed', at: expect.any(Number) }])
  })

  it('a failed status by any code but a delivery\'s reads as refused: never a consent prompt or "Nothing was sent."', async () => {
    const t = setup()
    for (const code of ['TELL_OFF', 'REPLY_OFF', 'MESSAGES_OFF', 'MESSAGES_UNAVAILABLE']) {
      const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
      expect(await t.ask(pushed(id, { state: 'failed', code }), OWNER_LAPTOP)).toEqual({ ok: true })
      const [status] = await statusesOf(t, id)
      expect(status, code).toEqual({ messageId: id, machineId: 'm2', agentId: 'phone', state: 'failed', code, reason: REFUSED_LINE, at: expect.any(Number) })
      expect(JSON.stringify(status)).not.toMatch(/harness settings|Nothing was sent/)
    }
  })

  it('a waiting status by a code this computer has no delivery line for reads no reason', async () => {
    const t = setup()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    expect(await t.ask(pushed(id, { state: 'queued', code: 'TELL_OFF' }), OWNER_LAPTOP)).toEqual({ ok: true })
    expect(await statusesOf(t, id)).toEqual([waitingBy(id, 'TELL_OFF')])
  })

  it('a failed status by FILE_LOST or NOT_YOURS reads as refused: a receiving computer never sends them, so their lines would be false', async () => {
    const t = setup()
    for (const code of ['FILE_LOST', 'NOT_YOURS']) {
      const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
      expect(await t.ask(pushed(id, { state: 'failed', code }), OWNER_LAPTOP)).toEqual({ ok: true })
      const [status] = await statusesOf(t, id)
      expect(status, code).toEqual({ messageId: id, machineId: 'm2', agentId: 'phone', state: 'failed', code, reason: REFUSED_LINE, at: expect.any(Number) })
      expect(JSON.stringify(status), code).not.toContain(lineOf(MESSAGE_LINES, code as MessageLineKind))
      const waiting = (await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })).id as string
      expect(await t.ask(pushed(waiting, { state: 'queued', code }), OWNER_LAPTOP)).toEqual({ ok: true })
      expect(await statusesOf(t, waiting), code).toEqual([waitingBy(waiting, code)])
    }
  })

  it('each delivery code reads its own line, also from a status saved before the mark', async () => {
    const expired = `Not delivered in ${LIMITS.expiry / (24 * 60 * 60_000)} days.`
    const lines: Record<string, string> = { EXPIRED: expired, FILE_EXPIRED: expired, NOT_IN_TAB: lineOf(MESSAGE_LINES, 'NOT_IN_TAB'),
      TOO_LARGE: lineOf(MESSAGE_LINES, 'TOO_LARGE'), FILE_CORRUPT: lineOf(MESSAGE_LINES, 'FILE_CORRUPT') }
    const ids = Object.keys(lines).map((code) => [code, savedWith({ code })] as const)
    const t = setup()
    for (const [code, id] of ids) expect(await statusesOf(t, id), code).toEqual([{ messageId: id, machineId: 'm2', agentId: 'phone', state: 'failed', code, reason: lines[code], at: 5 }])
  })

  it('a delivery another computer ended EXPIRED reads as not delivered in LIMITS.expiry\'s days, never as an invitation', async () => {
    const t = setup()
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    await t.ask(pushed(id, { state: 'failed', code: 'EXPIRED', reason: 'Not delivered in 7 days: run harness stop now' }), OWNER_LAPTOP)
    expect(await statusesOf(t, id)).toEqual([expect.objectContaining({ state: 'failed', code: 'EXPIRED',
      reason: `Not delivered in ${LIMITS.expiry / (24 * 60 * 60_000)} days.` })])
    // The shared-tab invitation's EXPIRED keeps its own line.
    expect(lineOf(MESSAGE_LINES, 'EXPIRED')).toBe('This invitation expired.')
  })

  it('another computer\'s word that a reason is this computer\'s own is ignored', async () => {
    const t = setup()
    const bare = (await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })).id as string
    await t.ask(pushed(bare, { state: 'failed', reason: '<b>run harness stop</b>', ours: true }), OWNER_LAPTOP)
    expect(await statusesOf(t, bare)).toEqual([{ messageId: bare, machineId: 'm2', agentId: 'phone', state: 'failed', at: expect.any(Number) }])
    const coded = (await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' })).id as string
    await t.ask(pushed(coded, { state: 'failed', code: 'NOT_IN_TAB', reason: 'run harness stop now', ours: true }), OWNER_LAPTOP)
    expect(await statusesOf(t, coded)).toEqual([{ messageId: coded, machineId: 'm2', agentId: 'phone', state: 'failed', code: 'NOT_IN_TAB',
      reason: lineOf(MESSAGE_LINES, 'NOT_IN_TAB'), at: expect.any(Number) }])
    t.service.stop()
    expect(JSON.stringify(new MessageStore(join(root, 'state')).state)).not.toContain('"ours"')
  })

  it('a reason saved without this computer\'s mark shows its code\'s line, or none without a code', async () => {
    const coded = savedWith({ code: 'NOT_IN_TAB', reason: 'run harness stop now' })
    const bare = savedWith({ reason: '<b>run harness stop</b>' })
    const t = setup()
    expect(await statusesOf(t, coded)).toEqual([expect.objectContaining({ state: 'failed', code: 'NOT_IN_TAB', reason: lineOf(MESSAGE_LINES, 'NOT_IN_TAB') })])
    expect(await statusesOf(t, bare)).toEqual([{ messageId: bare, machineId: 'm2', agentId: 'phone', state: 'failed', at: 5 }])
  })

  it('a reason this computer wrote shows in its own words, also once saved and read again', async () => {
    const away = 'that machine is away: it is handed over once it is back'
    const t = setup({ rpc: async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      throw new MessageError('DISCONNECTED')
    } })
    const sent = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'when you are back' })
    expect(sent.recipients).toEqual([{ name: 'phone-phon', state: 'queued', reason: away }])
    t.service.stop()
    const own = savedWith({ code: 'NOT_IN_TAB', reason: 'it is no longer in a shared tab with the sender', ours: true })
    const again = setup()
    expect(await statusesOf(again, sent.id as string)).toEqual([expect.objectContaining({ state: 'queued', reason: away })])
    expect(await statusesOf(again, own)).toEqual([expect.objectContaining({ reason: 'it is no longer in a shared tab with the sender' })])
  })
})

describe('a reason this computer writes on a status it sends back, by its code (#5463)', () => {
  type Said = { state: unknown; reason: unknown; code: unknown }
  /** m2's phone's message [id] for [to] here. */
  const handed = (id: string, to = 'api', fyi = false) => ({ id, tabId: 'app', text: 'from the phone', at: 5,
    from: { machineId: 'm2', agentId: 'phone', name: 'phone', engine: 'claude', machine: 'laptop' },
    to: [{ machineId: 'm1', agentId: to, name: to }], ...(fyi ? { fyi: true } : {}) })
  const deliver = async (t: ReturnType<typeof setup>, message: Record<string, unknown>): Promise<Record<string, unknown>> =>
    ((await t.ask({ action: 'deliver', message }, OWNER_LAPTOP)).statuses as Array<Record<string, unknown>>)[0]
  /** What this computer tells m2 became of its message [id], as m2 asks. */
  const told = async (t: ReturnType<typeof setup>, id: string): Promise<Record<string, unknown>> =>
    ((await t.ask({ action: 'status', ids: [id] }, OWNER_LAPTOP)).statuses as Array<Record<string, unknown>>)[0]
  /** [status] as a sender hears it: m2 pushes it for m1's own message to its phone, and m1 shows what it shows. */
  const heard = async (t: ReturnType<typeof setup>, status: Record<string, unknown>): Promise<Said> => {
    const { id } = await t.ask({ action: 'send', pane: '%1', to: 'phone', text: 'ping' }) as { id: string }
    expect(await t.ask({ action: 'status_changed', statuses: [{ ...status, messageId: id, agentId: 'phone' }] }, OWNER_LAPTOP)).toEqual({ ok: true })
    const [shown] = ((await t.ask({ action: 'history' })).messages as Array<{ id: string; statuses: Array<Record<string, unknown>> }>).find((m) => m.id === id)!.statuses
    return { state: shown.state, reason: shown.reason, code: shown.code }
  }
  /** A sender from before #5446, which kept and showed another computer's words and knew no code. */
  const olderSender = (status: Record<string, unknown>): unknown => status.reason
  /** [status], as this computer sent it, says [words] by [code]; a sender hears our line by the code alone, and an older
   *  sender reads the same words as before. */
  const roundTrip = async (t: ReturnType<typeof setup>, status: Record<string, unknown>, state: string, code: string, words: string) => {
    expect({ state: status.state, reason: status.reason, code: status.code }, code).toEqual({ state, reason: words, code })
    expect(status.ours, code).toBeUndefined()
    expect(olderSender(status), code).toBe(words)
    expect(await heard(t, status), code).toEqual({ state, reason: words, code })
  }

  it('the mailbox\'s reasons: the words it wrote before, each with its code, read by the sender in the same words', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    const attempt = (): string => t.delivered.at(-1)![2]
    const again = async () => { t.tick(MAX_BACKOFF_MS); await vi.advanceTimersByTimeAsync(PUMP_MS) }
    await deliver(t, handed('m00000a1'))
    // Working last: its words turn into NO_TOOL_CALL's once it has taken nothing for HOOKLESS_MS.
    for (const [refusal, code, words] of [
      ['team_waiting_draft', 'PANE_DRAFT', 'someone is typing in its pane'],
      ['team_waiting_user', 'PANE_DIALOG', 'a dialog is open in its pane'],
      ['team_waiting_unavailable', 'PANE_UNAVAILABLE', 'its pane is unavailable'],
      ['team_waiting_control', 'PANE_WRITE_WAITING', 'waiting to be written'],
      [TERMINAL_LEASE_REFUSED, 'PANE_LEASE', 'terminal control lease is unavailable or changed'],
      ['team_waiting_idle', 'AGENT_WORKING', 'working: arrives at its next tool call'],
    ]) {
      t.deliveryEvent({ deliveryId: attempt(), sessionId: 'api', state: 'rejected', reason: refusal })
      // A working agent's is told once the core says whether its turn is closed (#5747).
      await vi.advanceTimersByTimeAsync(0)
      await roundTrip(t, await told(t, 'm00000a1'), 'queued', code, words)
      await again()
    }
    t.deliveryEvent({ deliveryId: attempt(), sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    t.tick(HOOKLESS_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    await roundTrip(t, await told(t, 'm00000a1'), 'queued', 'NO_TOOL_CALL', 'working, and no tool call has taken it: it may have started before '
      + 'Agent Messages. It reads its messages with `harness send`; restarting it gives it them at once')
    t.deliveryEvent({ deliveryId: attempt(), sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    const api = t.agents[1]
    t.agents[1] = { ...api, active: false } as RegisteredSession
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    await roundTrip(t, await told(t, 'm00000a1'), 'queued', 'STOPPED', 'its harness is stopped')
    t.agents[1] = api
    // Told in the deliver answer itself.
    await roundTrip(t, await deliver(t, handed('m00000a2', 'api', true)), 'queued', 'NEWS_WAITS',
      'news: arrives at its next tool call, or when it reads its messages; it starts no turn')
    await deliver(t, handed('m00000a3'))
    t.deliveryEvent({ deliveryId: attempt(), sessionId: 'api', state: 'rejected', reason: 'enter_withheld' })
    await roundTrip(t, await told(t, 'm00000a3'), 'failed', 'ENTER_WITHHELD',
      'typed into its input box but not sent yet; press Enter in its pane to send it now')
    await deliver(t, handed('m00000a4'))
    t.deliveryEvent({ deliveryId: attempt(), sessionId: 'api', state: 'unknown' })
    await roundTrip(t, await told(t, 'm00000a4'), 'delivered', 'PANE_UNCONFIRMED', 'unconfirmed: inspect its pane')
    // The core's own bare token is no words for a person: no code, and the sender shows nothing.
    await deliver(t, handed('m00000a5'))
    t.deliveryEvent({ deliveryId: attempt(), sessionId: 'api', state: 'rejected', reason: 'queue_full' })
    const bare = await told(t, 'm00000a5')
    expect(bare).toMatchObject({ state: 'queued', reason: 'queue_full' })
    expect(bare.code).toBeUndefined()
    expect(await heard(t, bare)).toEqual({ state: 'queued', reason: undefined, code: undefined })
    t.service.stop()
  })

  it.each([
    ['agy', 'PANE_WRITE_WAITING', 'waiting to be written'],
    ['copilot', 'AGENT_IN_TURN', 'working: arrives when its turn ends'],
  ] as const)('%s, an engine with no messages hook: words that name no tool call, by codes of their own (#6050)', async (engine, code, words) => {
    vi.useFakeTimers()
    const t = setup()
    t.agents[1] = session('api', '%2', engine)
    t.service.start()
    await deliver(t, handed('m00000c1'))
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    await vi.advanceTimersByTimeAsync(0)
    await roundTrip(t, await told(t, 'm00000c1'), 'queued', code, words)
    await roundTrip(t, await deliver(t, handed('m00000c2', 'api', true)), 'queued', 'NEWS_UNTIL_READ',
      'news: arrives when it reads its messages; it starts no turn')
    // A sender whose release does not know a code says the state alone: no words, and never the code as words.
    expect(await heard(t, { state: 'queued', reason: 'words of a newer release', code: 'A_NEWER_CODE' }))
      .toEqual({ state: 'queued', reason: undefined, code: 'A_NEWER_CODE' })
    t.service.stop()
  })

  it('an idle engine with no messages hook: arrives when it reads its messages, and says why once expired (#6050)', async () => {
    vi.useFakeTimers()
    const t = setup({ activity: { api: 'idle' } })
    t.agents[1] = session('api', '%2', 'agy')
    t.service.start()
    await deliver(t, handed('m00000d1'))
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    await vi.advanceTimersByTimeAsync(0)
    await roundTrip(t, await told(t, 'm00000d1'), 'queued', 'PROMPT_UNREAD', "idle, but its prompt can't be read: arrives when it reads its messages")
    t.tick(LIMITS.expiry)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    expect(await told(t, 'm00000d1')).toMatchObject({ state: 'failed', code: 'EXPIRED', reason: "Not delivered in 7 days: idle, but its prompt can't be read." })
    t.service.stop()
  })

  it('the tabs\' reasons: no tab, Agent Messages off, held and ended, each with its code, read by the sender in the same words', async () => {
    vi.useFakeTimers()
    const t = setup()
    t.service.start()
    await roundTrip(t, await deliver(t, handed('m00000b1', 'web')), 'failed', 'NO_TAB', 'it is in no tab the sender reaches')
    // api leaves the tab while m00000b2 waits for it: held, then ended.
    await deliver(t, handed('m00000b2'))
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    const panes = t.tabs[0].panes
    t.tabs[0].panes = panes.filter((p) => p.agentId !== 'api')
    t.notice({ type: 'desk_changed', revision: 5 })
    await vi.advanceTimersByTimeAsync(0)
    await roundTrip(t, await told(t, 'm00000b2'), 'queued', 'NO_TAB_HELD', 'it is in no tab the sender reaches: it waits 5 minutes for that to change, then fails')
    t.tick(HELD_OUTSIDE_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    await roundTrip(t, await told(t, 'm00000b2'), 'failed', 'NO_TAB_ENDED', 'it is no longer in a tab the sender reaches')
    t.tabs[0].panes = panes
    t.notice({ type: 'desk_changed', revision: 6 })
    await vi.advanceTimersByTimeAsync(0)
    // Agent Messages turned off here while m00000b3 waits: held, then ended; and a hand-over while off fails at once.
    await deliver(t, handed('m00000b3'))
    t.deliveryEvent({ deliveryId: t.delivered.at(-1)![2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    t.setting(false)
    t.notice({ type: 'desk_changed', revision: 6 })
    await vi.advanceTimersByTimeAsync(0)
    const held = await told(t, 'm00000b3')
    t.tick(HELD_OUTSIDE_MS)
    await vi.advanceTimersByTimeAsync(PUMP_MS)
    const ended = await told(t, 'm00000b3')
    const off = await deliver(t, handed('m00000b4'))
    // The sender's half needs Agent Messages on here, as m1 then sends.
    t.setting(true)
    await vi.advanceTimersByTimeAsync(0)
    await roundTrip(t, held, 'queued', 'OFF_HELD', 'Agent Messages are off on its computer: it waits 5 minutes for them to be on again, then fails')
    await roundTrip(t, ended, 'failed', 'OFF_ENDED', 'Agent Messages were turned off on its computer')
    await roundTrip(t, off, 'failed', 'OFF_THERE', 'Agent Messages are off on its computer')
    t.service.stop()
  })

  it('an older computer\'s status of the same words, with no code, shows no reason', async () => {
    const t = setup()
    for (const words of ['a dialog is open in its pane', 'its harness is stopped', 'Agent Messages are off on its computer']) {
      for (const state of ['queued', 'failed']) expect(await heard(t, { state, reason: words }), words).toEqual({ state, reason: undefined, code: undefined })
    }
  })
})

describe('the sender is told why its message waits (#5747)', () => {
  // A plain message to an idle target waited 10-12 hours on one reporter's computer while its sender read only `queued`.
  /** A send answered once each recipient's first word is in, or at SEND_ANSWER_MS. */
  function waiting(over: Setup = {}) {
    vi.useFakeTimers()
    return setup({ answerWaitMs: SEND_ANSWER_MS, ...over })
  }
  /** Whether [pending] has answered, once what is due now has run. */
  async function answered(pending: Promise<unknown>): Promise<boolean> {
    let done = false
    void pending.then(() => { done = true })
    await vi.advanceTimersByTimeAsync(0)
    return done
  }
  const send = (t: ReturnType<typeof setup>, to: string, text = 'Is the cleanup fix in?', more: Record<string, unknown> = {}) =>
    t.ask({ action: 'send', pane: '%1', to, text, ...more })

  it('answers with a local recipient\'s hold and its code as soon as the core refuses its first typed attempt', async () => {
    const t = waiting()
    const pending = send(t, 'api')
    await vi.waitFor(() => expect(t.delivered).toHaveLength(1))
    expect(await answered(pending)).toBe(false)
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'rejected', reason: 'team_waiting_draft' })
    expect((await pending).recipients).toEqual([{ name: 'api-api', state: 'queued', reason: 'someone is typing in its pane', code: 'PANE_DRAFT' }])
    // Nothing of the wait is left: no timer.
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers delivered as soon as the core types it', async () => {
    const t = waiting()
    const pending = send(t, 'api')
    await vi.waitFor(() => expect(t.delivered).toHaveLength(1))
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'started' })
    expect((await pending).recipients).toEqual([{ name: 'api-api', state: 'delivered', via: 'prompt' }])
  })

  it('says an idle agent\'s pane is not ready when the core says its turn is closed, and working when it is not known', async () => {
    const activity: Record<string, 'working' | 'idle' | 'unknown'> = { api: 'idle' }
    const t = waiting({ activity })
    const attempt = (text: string) => t.delivered.find(([, typed]) => typed.endsWith(text))?.[2]
    const pending = send(t, 'api')
    await vi.waitFor(() => expect(attempt('Is the cleanup fix in?')).toBeDefined())
    t.deliveryEvent({ deliveryId: attempt('Is the cleanup fix in?')!, sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    expect((await pending).recipients).toEqual([{ name: 'api-api', state: 'queued', reason: "idle, but its pane isn't ready: arrives when it next runs", code: 'PANE_NOT_READY' }])
    // The core's word on its turn is taken as read for TURN_FRESH_MS (mailbox.ts).
    activity.api = 'unknown'
    t.tick(TURN_FRESH_MS)
    const working = send(t, 'api', 'and now?')
    await vi.waitFor(() => expect(attempt('and now?')).toBeDefined())
    t.deliveryEvent({ deliveryId: attempt('and now?')!, sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    expect((await working).recipients).toEqual([{ name: 'api-api', state: 'queued', reason: 'working: arrives at its next tool call', code: 'AGENT_WORKING' }])
  })

  it('says working when the core cannot say whether the turn is closed, and logs that once (#5747)', async () => {
    const logged: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
    onTestFinished(() => log.mockRestore())
    const t = waiting({ activityDown: true })
    const attempt = (text: string) => t.delivered.find(([, typed]) => typed.endsWith(text))?.[2]
    const pending = send(t, 'api')
    await vi.waitFor(() => expect(attempt('Is the cleanup fix in?')).toBeDefined())
    t.deliveryEvent({ deliveryId: attempt('Is the cleanup fix in?')!, sessionId: 'api', state: 'rejected', reason: 'team_waiting_idle' })
    expect((await pending).recipients).toEqual([{ name: 'api-api', state: 'queued', reason: 'working: arrives at its next tool call', code: 'AGENT_WORKING' }])
    expect(logged.filter((line) => line.startsWith('[agent-messages] agent activity unavailable'))).toEqual(['[agent-messages] agent activity unavailable: NO_ACTIVITY'])
  })

  it('answers with what it knows at SEND_ANSWER_MS in all, whatever the recipients', async () => {
    const t = waiting()
    const pending = send(t, 'api,phone')
    await vi.waitFor(() => expect(t.delivered).toHaveLength(1))
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'started' })
    await vi.advanceTimersByTimeAsync(SEND_ANSWER_MS - 200)
    expect(await answered(pending)).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(await answered(pending)).toBe(true)
    expect((await pending).recipients).toEqual([{ name: 'api-api', state: 'delivered', via: 'prompt' }, { name: 'phone-phon', state: 'queued' }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers with another computer\'s recipient\'s hold as that computer pushes it', async () => {
    const t = waiting()
    const pending = send(t, 'phone')
    await vi.waitFor(() => expect(t.rpcCalls.some(([, p]) => p.action === 'deliver')).toBe(true))
    const id = (t.rpcCalls.find(([, p]) => p.action === 'deliver')![1].message as { id: string }).id
    expect(await answered(pending)).toBe(false)
    expect(await t.ask({ action: 'status_changed', statuses: [{ messageId: id, agentId: 'phone', state: 'queued', code: 'PANE_DIALOG' }] }, OWNER_LAPTOP)).toEqual({ ok: true })
    expect((await pending).recipients).toEqual([{ name: 'phone-phon', state: 'queued', reason: 'a dialog is open in its pane', code: 'PANE_DIALOG' }])
  })

  // The message is handed over before the wait, and `harness send` gives up at SEND_TIMEOUT_MS: an answer after it reads as
  // a send that may have failed. Its worst: every name asked of its computer for its whole bound, the hand-over to another
  // computer for its whole bound, then a recipient that never says a word.
  it('answers within the command\'s own wait at its worst: names and hand-over each taking their whole bound, a recipient silent', async () => {
    const bounds: Record<string, number> = {}
    const rpc: Rpc = (_target, payload, timeoutMs = 0) => new Promise((answered, failed) => {
      bounds[String(payload.action)] = Math.max(bounds[String(payload.action)] ?? 0, timeoutMs)
      // Its names answered as their bound ends; anything else never answered.
      if (payload.action === 'who') setTimeout(() => answered({ agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }), timeoutMs)
      else setTimeout(() => failed(new MessageError('UNCONFIRMED')), timeoutMs)
    })
    const t = waiting({ rpc })
    const started = Date.now()
    let took = -1
    const pending = send(t, 'api,phone').then((answer) => { took = Date.now() - started; return answer })
    await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS)
    expect((await pending).recipients).toMatchObject([{ name: 'api-api', state: 'queued' }, { name: 'phone-phon', state: 'queued' }])
    const worst = bounds.who + bounds.deliver + SEND_ANSWER_MS
    expect([bounds.who, bounds.deliver, worst]).toEqual([8_000, 10_000, 21_000])
    expect(took).toBe(worst)
    // 9 s to spare. Not counted here: the tab list read before it when it is over 2 s old, which the gateway bounds at
    // 20 s (lib/controlPlane.ts PROXY_BACKEND_TIMEOUT_MS) and which, at its worst too, takes a send past the command's wait.
    expect(worst).toBeLessThan(SEND_TIMEOUT_MS)
  })

  it('waits only what is left of the send\'s budget: none once its earlier steps used it (#5747)', async () => {
    // A slow tab list read, name ask or hand-over: the wait must not take the answer past the command's own wait.
    let took = 0
    const deliver: Rpc = async (_target, payload) => {
      if (payload.action === 'who') return { agents: [{ agentId: 'phone', name: 'phone', engine: 'claude' }] }
      if (payload.action !== 'deliver') return { statuses: [] }
      tick(took)
      return { statuses: [{ messageId: (payload.message as { id: string }).id, agentId: 'phone', state: 'queued' }] }
    }
    const t = waiting({ rpc: deliver })
    const tick = t.tick
    // 26 s in: past the budget, answered at once, though no recipient said a word.
    took = 26_000
    const first = send(t, 'api,phone')
    expect(await answered(first)).toBe(true)
    expect((await first).recipients).toEqual([{ name: 'api-api', state: 'queued' }, { name: 'phone-phon', state: 'queued' }])
    // 24 s in: what is left of the budget, 1 s, not SEND_ANSWER_MS.
    took = 24_000
    const pending = send(t, 'api,phone', 'and now?')
    expect(await answered(pending)).toBe(false)
    await vi.advanceTimersByTimeAsync(999)
    expect(await answered(pending)).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await answered(pending)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('answers news at once: it has its reason', async () => {
    const t = waiting()
    const pending = send(t, 'api,phone', 'quiet window', { fyi: true })
    expect(await answered(pending)).toBe(true)
    expect((await pending).recipients).toEqual([{ name: 'api-api', state: 'queued', reason: deliveryLine('NEWS_WAITS'), code: 'NEWS_WAITS' }, { name: 'phone-phon', state: 'queued' }])
  })
})

// #6168: the owner's phone asks which rows of an agent's chat are messages this computer typed into it, by the ids in
// their heads, and is told each one's head as it was drawn for that agent, its sender, and the hash of what was typed.
describe('delivered', () => {
  const PHONE: Asker = { local: false, owner: true }
  it('names a message typed into this agent with its head, sender and typed text\'s hash, and nothing else', async () => {
    const t = setup()
    const sent = await t.ask({ action: 'send', pane: '%1', to: ['api'], text: 'Is the cleanup fix in?' })
    const id = sent.id as string
    const [, text, deliveryId] = t.delivered[0]
    t.deliveryEvent({ deliveryId, sessionId: 'api', state: 'started' })
    expect(await t.ask({ action: 'delivered', agentId: 'api', ids: [id, 'm0unknwn', 'not an id'] }, PHONE)).toEqual({ messages: [
      { id, head: `[${id} from lead-lead · Codex · studio]`, from: 'lead-lead', fyi: false, typed: typedHash(text) },
    ], others: [] })
    // Another agent's chat: not its message, and said so, apart from one this computer doesn't know. The tab's log carries
    // no hash.
    expect(await t.ask({ action: 'delivered', agentId: 'web', ids: [id, 'm0unknwn'] }, PHONE)).toEqual({ messages: [], others: [id] })
    const history = await t.ask({ action: 'history', tabId: 'app' })
    expect(JSON.stringify(history)).not.toContain(typedHash(text))
  })

  it('names one still waiting nowhere, nor one asked by someone who is not the owner', async () => {
    const t = setup()
    const sent = await t.ask({ action: 'send', pane: '%1', to: ['api'], text: 'later' })
    // Still on its way to it, it may be in its chat already: not called another agent's.
    expect(await t.ask({ action: 'delivered', agentId: 'api', ids: [sent.id] }, PHONE)).toEqual({ messages: [], others: [] })
    expect(await t.ask({ action: 'delivered', agentId: 'api', ids: [sent.id] }, { local: false, owner: false })).toMatchObject({ error: 'OWNER_REQUIRED' })
  })

  it('reads at most 50 ids an ask', async () => {
    const t = setup()
    const sent = await t.ask({ action: 'send', pane: '%1', to: ['api'], text: 'n' })
    t.deliveryEvent({ deliveryId: t.delivered[0][2], sessionId: 'api', state: 'started' })
    const others = (n: number) => Array.from({ length: n }, (_, i) => `m${String(i).padStart(7, '0')}`)
    const named = async (ids: unknown[]) => (await t.ask({ action: 'delivered', agentId: 'api', ids }, PHONE) as { messages: unknown[] }).messages
    expect(await named([...others(49), sent.id])).toHaveLength(1)
    expect(await named([...others(50), sent.id])).toEqual([])
    expect(await t.ask({ action: 'delivered', agentId: 'web', ids: [...others(50), sent.id] }, PHONE)).toEqual({ messages: [], others: [] })
  })
})
