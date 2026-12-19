import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExchangeDeps } from '../accounts/exchange.js'
import type { Account, AccountEngine, Heard, Identity, SharedAccount, UsageWindow } from '../accounts/types.js'
import type { AgentLife, AgentView, Asker, ServiceRequests } from '../core/api.js'
import { LINKED_FILE, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { fakeCore } from '../testing/fakeCore.js'
import { ACCOUNTS_REQUESTS, startAccounts, type AccountsDeps } from './accounts.js'

/** What the service starts with when it is given no parts: no engine is run here, no shell, and no daemon is asked. */
const real = vi.hoisted(() => ({ shell: {} as Record<string, string>, asked: [] as string[], status: 0 }))
vi.mock('../lib/engineAccount.js', async (original) => ({
  ...await original<typeof import('../lib/engineAccount.js')>(),
  claudeStatus: async () => { real.status++; return { loggedIn: false } },
  codexSignedIn: async () => { throw new Error('no Codex is asked here') },
}))
vi.mock('../lib/loginShellEnv.js', async (original) => ({
  ...await original<typeof import('../lib/loginShellEnv.js')>(), warmLoginShellEnvironment: async () => real.shell,
}))
vi.mock('../agentClient/daemon.js', async (original) => ({
  ...await original<typeof import('../agentClient/daemon.js')>(),
  openDaemon: async (_where: unknown, machineId: string) => ({
    request: async (type: string) => { real.asked.push(`${machineId} ${type}`); return { error: 'UNSUPPORTED' } }, close: () => {},
  }),
}))

vi.mock('../accounts/computers.js', () => ({
  accountMachines: async () => [{ machineId: 'studio', name: 'Studio', state: 'ready', authMode: 'self', local: false }], isLinked: () => true,
}))

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const MINUTE = 60_000, HOUR = 60 * MINUTE
const NOW = 1_790_000_000_000
const W = 'd'.repeat(16), X = 'b'.repeat(16), Y = 'a'.repeat(16)
const HERE: Asker = { local: true, owner: true }
/** The person, from another computer of theirs. */
const AWAY: Asker = { local: false, owner: true, accountOwner: true }

let root = '', home = '', now = NOW
let logged: string[] = []
/** Who each folder is signed in as, and what the daemon last heard of its usage, by the folder's name. */
let people: Record<string, Identity>, usage: Record<string, { key: string; windows: UsageWindow[] } | null>
/** The identities asked for, by the folder's name, with whether afresh. */
let asked: [string, boolean][]
/** The person's other computer: what it was sent, and what it answers. Null: it is off. */
let other: { sent: Json[]; answer: (() => Promise<Json>) | null }

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-service-')))
  home = join(root, 'home')
  mkdirSync(home); mkdirSync(join(root, 'data'), { mode: 0o700 })
  now = NOW; logged = []; people = {}; usage = {}; asked = []
  other = { sent: [], answer: null }
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  // A choice still being made as its case ends may write once more.
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  rmSync(LINKED_FILE, { force: true })
})

const nameOf = (account: Account): string => account.home === null ? `${account.engine} default` : basename(account.home)
const signedIn = (key: string, over: Partial<Extract<Identity, { state: 'in' }>> = {}): Identity =>
  ({ state: 'in', key, email: 'ada@example.invalid', organization: 'Example Org', plan: 'max', ...over })
const read = (usedPercent: number, at = NOW, over: Partial<UsageWindow> = {}): UsageWindow =>
  ({ window: 'five_hour', usedPercent, resetsAt: NOW + 5 * HOUR, at, ...over })
const record = (key: string, name: string | null, over: Partial<SharedAccount> = {}): SharedAccount =>
  ({ engine: 'claude', key, name: { value: name, at: 1 }, place: { value: 100, at: 0 }, number: { value: 2, at: 100 }, ...over })
/** What the other computer holds. */
const holds = (accounts: Heard['accounts'], ...shared: SharedAccount[]) => async () => ({ at: now, cooldowns: [], shared, accounts })
const there = (key: string, ...windows: UsageWindow[]): Heard['accounts'][number] => ({ engine: 'claude', key, windows })

const folder = (name: string): string => { const path = join(home, name); mkdirSync(path, { recursive: true }); return path }
const link = (name: string): void => { linkClaudeProfile(folder(name), '') }

interface Service {
  ask(type: string, payload?: Json, asker?: Asker): Promise<Json>
  /** What the core tells of its agents. */
  tell(event: AgentLife): void
  /** What each agent's frame was given, in order. */
  published: [agentId: string, fields: Json][]
}
function started(over: Partial<AccountsDeps> = {}, machineId = ''): Service {
  let tell: (event: AgentLife) => void = () => {}
  const published: Service['published'] = []
  const requests: ServiceRequests = startAccounts(
    fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => machineId }, agents: {
      follow: (listener, options) => { expect(options).toEqual({ each: true, frames: true }); tell = listener; return () => {} },
      publishFrame: ({ agentId }, fields) => { published.push([agentId, JSON.parse(JSON.stringify(fields)) as Json]) },
    } }),
    {
      home, now: () => now, env: async () => ({ PATH: '' }), shellAnswers: async () => true,
      identities: { read: async (account, fresh = false) => {
        asked.push([nameOf(account), fresh])
        return people[nameOf(account)] ?? { state: 'out' }
      } },
      door: {
        link: async (_engine, path) => { linkClaudeProfile(path, machineId); return { path } },
        usage: async (_engine, id) => usage[Object.keys(usage).find((name) => idOf(name, machineId) === id) ?? ''] ?? null,
        endSignIn: async () => {},
        moves: async () => true,
        look: async () => ({ state: 'asks', dialog: null, commands: 0 }),
      },
      machines: async () => [{ machineId: 'studio', name: 'Studio', state: other.answer ? 'ready' : 'offline', authMode: 'self', local: false }],
      linked: () => true,
      open: (async () => ({
        request: async (_type: string, payload: Json) => { other.sent.push(JSON.parse(JSON.stringify(payload))); return JSON.parse(JSON.stringify(await other.answer!())) },
        close: () => {},
      })) as unknown as ExchangeDeps['open'],
      ...over,
    })
  return { ask: async (type, payload = {}, asker = HERE) => await requests[type]!(payload, asker) as Json, tell: (event) => tell(event), published }
}
const idOf = (name: string, machineId = ''): string => name.endsWith(' default')
  ? profileId(machineId, name.split(' ')[0] as AccountEngine, 'default') : profileId(machineId, 'claude', join(home, name))
const claude = (list: Json): Json => list.engines[0]
const list = async (service: Service, payload: Json = {}): Promise<Json> => claude(await service.ask('accounts_list', payload))
const rows = (engine: Json, ...fields: string[]) => engine.accounts.map((row: Json) => fields.map((field) => row[field]))
/** Once it has started: a change waits for the look it starts with, and takes longer than what follows that. */
const isUp = (service: Service) => service.ask('accounts_update', { engine: 'claude', action: 'dismiss' })
const settled = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('the list', () => {
  it('has System default and each added account with who is signed in there, its usage and whether it is in use', async () => {
    link('work'); folder('.claude-old'); writeFileSync(join(home, '.claude-old', 'settings.json'), '{}')
    people = { 'claude default': signedIn(W), work: signedIn(X, { email: 'grace@example.invalid', plan: 'pro' }) }
    usage = { 'claude default': { key: W, windows: [read(10)] }, work: { key: X, windows: [read(40)] } }
    const answer = await started().ask('accounts_list')
    expect(answer).toEqual({ engines: [{
      engine: 'claude',
      accounts: [
        { id: idOf('claude default'), key: W, number: null, name: null, email: 'ada@example.invalid', organization: 'Example Org', plan: 'max', state: 'in', inUse: true, limitedUntil: null, usage: [read(10)] },
        { id: idOf('work'), key: X, number: 1, name: null, email: 'grace@example.invalid', organization: 'Example Org', plan: 'pro', state: 'in', inUse: false, limitedUntil: null, usage: [read(40)] },
      ],
      newAgents: idOf('claude default'), offered: [{ path: join(home, '.claude-old'), label: '.claude-old' }], notHere: [],
    }, {
      engine: 'codex',
      accounts: [{ id: idOf('codex default'), key: null, number: null, name: null, email: null, organization: null, plan: null, state: 'out', inUse: true, limitedUntil: null, usage: [] }],
      newAgents: idOf('codex default'), offered: [], notHere: [],
    }] })
  })

  it("names the accounts by the core's own machine id, as usage_read knows them", async () => {
    link('work')
    expect(rows(await list(started({}, 'windows-1')), 'id')).toEqual([[idOf('claude default', 'windows-1')], [idOf('work', 'windows-1')]])
  })

  it("takes no reading for an account's that is another's", async () => {
    link('work')
    people = { work: signedIn(X) }
    usage = { work: { key: W, windows: [read(100)] } }
    expect(rows(await list(started()), 'usage', 'limitedUntil')).toEqual([[[], null], [[], null]])
  })

  it('asks for an account afresh, and for its usage, when told to', async () => {
    link('work')
    const service = started()
    await list(service, { refresh: idOf('work') })
    expect(asked).toEqual(expect.arrayContaining([['claude default', false], ['work', true], ['codex default', false]]))
  })

  it('keeps the key of one signed out, shows it no usage, and changes nothing for one it could not ask', async () => {
    link('work'); link('home')
    people = { work: signedIn(X), home: signedIn(Y) }
    usage = { work: { key: X, windows: [read(40)] }, home: { key: Y, windows: [read(50)] } }
    const service = started()
    await list(service)
    people = { work: { state: 'out' }, home: { state: 'unknown' } }
    expect(rows(await list(service), 'key', 'state', 'usage')).toEqual([[null, 'out', []], [X, 'out', []], [Y, 'unknown', [read(50)]]])
  })

  it('says which account one is the same as, and once that System default is an added one too', async () => {
    link('work'); link('again')
    people = { 'claude default': signedIn(X), work: signedIn(X), again: signedIn(X) }
    usage = { again: { key: X, windows: [read(40)] } }
    const service = started()
    const before = await list(service)
    expect(before.accounts.map((row: Json) => [row.sameAs, row.usage])).toEqual([[undefined, [read(40)]], [idOf('claude default'), [read(40)]], [idOf('claude default'), [read(40)]]])
    expect(before.sameAsDefault).toBe(before.accounts[1].id)
    const after = claude(await service.ask('accounts_update', { engine: 'claude', action: 'dismiss' }))
    expect(after).not.toHaveProperty('sameAsDefault')
    expect(await list(started())).not.toHaveProperty('sameAsDefault')
  })

  it("says until when an account is at its limit, and not for one model's week alone", async () => {
    link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    usage = {
      'claude default': { key: W, windows: [read(100, NOW, { window: 'model', model: 'Opus' })] },
      work: { key: X, windows: [read(100), read(100, NOW, { window: 'seven_day', resetsAt: NOW + 50 * HOUR })] },
    }
    expect(rows(await list(started()), 'limitedUntil')).toEqual([[null], [NOW + 50 * HOUR]])
  })

  it('of 32 accounts with long names and their usage stays under 20 KB', async () => {
    for (let i = 10; i < 42; i++) {
      link(`a${i}`)
      people[`a${i}`] = signedIn(`${i}`.repeat(8), { email: `somebody.with.a.long.name.${i}@example.invalid`, organization: 'An Organization With A Long Name' })
      usage[`a${i}`] = { key: `${i}`.repeat(8), windows: [read(40), read(40, NOW, { window: 'seven_day' })] }
    }
    const service = started()
    for (const { id } of (await list(service)).accounts.slice(1)) await service.ask('accounts_update', { engine: 'claude', action: 'rename', id, name: 'n'.repeat(64) })
    const answer = await service.ask('accounts_list')
    expect(claude(answer).accounts).toHaveLength(33)
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThan(20 * 1024)
  })

  it('comes after 20 s with what is known when an engine does not answer, and has the rest the next time', async () => {
    link('work')
    people = { work: signedIn(X) }
    let answer: ((identity: Identity) => void) | undefined
    const service = started({ identities: { read: (account) => nameOf(account) === 'work' ? new Promise((resolve) => { answer = resolve }) : Promise.resolve({ state: 'out' }) } })
    await settled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const late = list(service)
    while (!answer) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(rows(await late, 'state')).toEqual([['out'], ['unknown']])
    vi.useRealTimers()
    answer!(people.work)
    await settled()
    expect(rows(claude(await service.ask('accounts_update', { engine: 'claude', action: 'use', id: idOf('work') })), 'state')).toEqual([['out'], ['in']])
  })
})

describe('what the other computers hold', () => {
  it('an account signed in there alone is a row of its own, over a restart with that computer off, until it says otherwise', async () => {
    other.answer = holds([there(X), there(Y)], record(X, 'Work'), record(Y, null, { number: { value: 3, at: 200 } }))
    const rowsThere = [{ key: X, number: 2, name: 'Work', computers: ['studio'] }, { key: Y, number: 3, name: null, computers: ['studio'] }]
    expect((await list(started())).notHere).toEqual(rowsThere)
    other.answer = null
    const service = started()
    expect((await list(service)).notHere).toEqual(rowsThere)
    other.answer = holds([there(Y)], record(X, 'Work'))
    now += 2 * MINUTE
    expect((await list(service)).notHere.map((row: Json) => row.key)).toEqual([Y])
  })

  it('once the person signs in to it here it is one row, with its name and number, also signed out again', async () => {
    link('new')
    other.answer = holds([there(X)], record(X, 'Work'))
    const service = started()
    expect((await list(service)).notHere).toHaveLength(1)
    for (const identity of [signedIn(X), { state: 'out' } as const]) {
      people = { new: identity }
      const engine = await list(service, { refresh: idOf('new') })
      expect([rows(engine, 'key', 'name', 'number')[1], engine.notHere]).toEqual([[X, 'Work', 2], []])
    }
  })

  it('one that was never added anywhere has no name to ask for, so no row', async () => {
    other.answer = holds([there(W)])
    expect((await list(started())).notHere).toEqual([])
  })

  it("shows each window's newest reading, whichever computer took it, and a limit read there", async () => {
    link('work')
    people = { work: signedIn(X) }
    usage = { work: { key: X, windows: [read(40, NOW - 5 * MINUTE), read(61, NOW, { window: 'seven_day' })] } }
    other.answer = holds([there(X, read(100, NOW), read(60, NOW - MINUTE, { window: 'seven_day' }))])
    const service = started()
    expect(rows(await list(service), 'usage', 'limitedUntil')[1]).toEqual([[read(100), read(61, NOW, { window: 'seven_day' })], NOW + 5 * HOUR])
    now += 2 * MINUTE
    usage = { work: { key: X, windows: [read(3, now)] } }
    expect(rows(await list(service), 'limitedUntil')[1]).toEqual([null])
    await vi.waitFor(() => expect(other.sent.at(-1)?.cooldowns).toEqual([expect.objectContaining({ key: X, ended: now })]))
  })

  it('is asked for by a list that is over a minute old alone, also where no account is added', async () => {
    other.answer = holds([])
    const service = started()
    await isUp(service)
    expect(other.sent).toEqual([])
    await list(service)
    now += MINUTE - 1
    await list(service)
    expect(other.sent).toHaveLength(1)
    now += 1
    await list(service)
    expect(other.sent).toEqual([{}, {}])
  })

  it('is asked for as the service starts where an account is added', async () => {
    link('work')
    other.answer = holds([], record(X, 'Work'))
    started()
    await vi.waitFor(() => expect(other.sent).toEqual([{}]))
  })

  it('is asked for at the start no sooner than the core takes requests', async () => {
    link('work')
    other.answer = holds([])
    let connect = (): void => {}
    await isUp(started({ connected: new Promise((resolve) => { connect = resolve }) }))
    expect(other.sent).toEqual([])
    connect()
    await vi.waitFor(() => expect(other.sent).toEqual([{}]))
  })

  it('has the name changed there since in a list 2 minutes later, and waits 1 s at most for one that does not answer', async () => {
    link('work')
    people = { work: signedIn(X) }
    other.answer = holds([], record(X, 'Work'))
    const service = started()
    expect(rows(await list(service), 'name')[1]).toEqual(['Work'])
    now += 2 * MINUTE
    other.answer = holds([], record(X, 'Office', { name: { value: 'Office', at: 2 } }))
    expect(rows(await list(service), 'name')[1]).toEqual(['Office'])
    now += 2 * MINUTE
    other.answer = () => new Promise(() => {})
    const before = performance.now()
    expect(rows(await list(service), 'name')[1]).toEqual(['Office'])
    expect(performance.now() - before).toBeGreaterThan(900)
    expect(performance.now() - before).toBeLessThan(3_000)
  })

  it('is answered from what is known here, with no engine asked', async () => {
    link('work')
    people = { 'claude default': signedIn(W), work: signedIn(X) }
    usage = { work: { key: X, windows: [read(40)] } }
    await list(started())
    asked = []
    const service = started()
    // Not read since it started: whose the folders were is kept, and what was read of them is not.
    expect((await service.ask('accounts_sync', {}, AWAY)).accounts).toEqual([there(W), there(X)])
    expect(asked).toEqual([])
    people = { work: signedIn(X) }
    await list(service)
    expect((await service.ask('accounts_sync', {}, AWAY)).accounts).toEqual([there(X, read(40))])
  })
})

describe('its own parts', () => {
  it("read an account's settings with the shell's environment, where there are any, and ask a linked computer over the daemon's line", async () => {
    link('key'); link('none')
    writeFileSync(join(home, 'key', 'settings.json'), '\uFEFF{"apiKeyHelper":"/made/up"}')
    writeFileSync(join(folder('shell'), 'settings.json'), '{"apiKeyHelper":"/made/up"}')
    writeFileSync(join(folder('codex'), 'config.toml'), 'model_provider = "made-up"')
    real.shell = { CLAUDE_CONFIG_DIR: join(home, 'shell'), CODEX_HOME: join(home, 'codex') }
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), {
      home, now: () => now,
    })
    const answer = await requests.accounts_list!({}, HERE) as Json
    expect(answer.engines.map((engine: Json) => rows(engine, 'state').flat())).toEqual([['apiKey', 'apiKey', 'out'], ['apiKey']])
    expect(real.status).toBe(1)
    expect(real.asked).toContain('studio accounts_sync')
  })

  it("take System default's folder from the shell's environment: one linked too is listed once", async () => {
    link('work'); link('mine')
    real.shell = { CLAUDE_CONFIG_DIR: join(home, 'work') }
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { home, identities: { read: async () => ({ state: 'out' }) } })
    expect(rows(claude(await requests.accounts_list!({}, HERE) as Json), 'id')).toEqual([[idOf('claude default')], [idOf('mine')]])
  })

  it('that has settings no one can read is unknown, and no engine is asked', async () => {
    link('broken')
    for (const name of ['broken', 'shell']) writeFileSync(join(folder(name), 'settings.json'), Buffer.from([0xff, 0xfe, 0x7b]))
    real.shell = { CLAUDE_CONFIG_DIR: join(home, 'shell'), CODEX_HOME: join(home, 'codex') }
    real.status = 0
    mkdirSync(join(home, 'codex')); writeFileSync(join(home, 'codex', 'config.toml'), 'model_provider = "made-up"')
    const requests = startAccounts(fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' } }), { home })
    expect(rows(claude(await requests.accounts_list!({}, HERE) as Json), 'state')).toEqual([['unknown'], ['unknown']])
    expect(real.status).toBe(0)
  })
})

describe('a change', () => {
  const update = (service: Service, payload: Json, asker?: Asker) => service.ask('accounts_update', { engine: 'claude', ...payload }, asker)

  it.each([['here', HERE], ['from another computer', AWAY]])('of a name or the order asked %s answers the list and goes to the others, and one heard does not', async (_, asker) => {
    link('a'); link('b')
    people = { a: signedIn(X), b: signedIn(Y) }
    other.answer = holds([], record(W, 'Heard'))
    const service = started()
    await list(service)
    await vi.waitFor(() => expect(other.sent.flatMap((each) => each.shared ?? []).map((each) => each.key)).toEqual([X, Y]))
    other.sent = []; asked = []
    const named = await update(service, { action: 'rename', id: idOf('a'), name: ' Work ' }, asker)
    expect(rows(claude(named), 'name', 'email')).toEqual([[null, null], ['Work', 'ada@example.invalid'], [null, 'ada@example.invalid']])
    const moved = await update(service, { action: 'order', ids: [idOf('b'), idOf('a')] }, asker)
    expect(rows(claude(moved), 'id')).toEqual([[idOf('claude default')], [idOf('b')], [idOf('a')]])
    expect(asked).toEqual([])
    await vi.waitFor(() => expect(new Set(other.sent.flatMap((each) => each.shared ?? []).map((each) => each.key))).toEqual(new Set([X, Y])))
    expect(other.sent[0].shared).toEqual([expect.objectContaining({ key: X, name: { value: 'Work', at: expect.any(Number) } })])
  })

  it('of the account in use is where new agents start', async () => {
    link('a')
    const answer = claude(await update(started(), { action: 'use', id: idOf('a') }))
    expect([answer.newAgents, ...rows(answer, 'inUse')]).toEqual([idOf('a'), [false], [true]])
  })

  it.each([
    [{ engine: 'gemini', action: 'dismiss' }, 'INVALID_REQUEST'], [{ action: 'paint' }, 'INVALID_REQUEST'], [{ action: 'order' }, 'INVALID_REQUEST'],
    [{ action: 'order', ids: [1] }, 'INVALID_REQUEST'], [{ action: 'order', ids: ['x', 'x'] }, 'INVALID_REQUEST'], [{ action: 'order', ids: ['x'] }, 'NOT_FOUND'],
    [{ action: 'rename', name: 'Work' }, 'INVALID_REQUEST'], [{ action: 'rename', id: 'x' }, 'INVALID_REQUEST'], [{ action: 'rename', id: 'x', name: 'n'.repeat(400) }, 'INVALID_REQUEST'],
    [{ action: 'rename', id: 'x', name: null }, 'NOT_FOUND'], [{ action: 'use' }, 'INVALID_REQUEST'], [{ action: 'use', id: 'x' }, 'NOT_FOUND'],
  ])('%j is %s', async (payload, error) => {
    expect(await update(started(), payload)).toEqual({ error })
  })
})

describe('an account', () => {
  const agent = (agentId: string, over: Partial<AgentView> = {}) => ({ agentId, engine: 'claude', ...over }) as AgentView

  it.each([['here', HERE], ['from another computer', AWAY]])('is added, listed and removed %s', async (_, asker) => {
    const path = folder('work')
    const service = started()
    const { account } = await service.ask('accounts_add', { engine: 'claude', path }, asker)
    expect(account).toMatchObject({ id: idOf('work'), home: path, made: false })
    expect(rows(claude(await service.ask('accounts_list', {}, asker)), 'id')).toHaveLength(2)
    expect(await service.ask('accounts_remove', { id: account.id }, asker)).toEqual({ ok: true })
    expect(rows(claude(await service.ask('accounts_list', {}, asker)), 'id')).toHaveLength(1)
  })

  it('in a new folder is the same one when asked for twice', async () => {
    const service = started()
    const [first, second] = [await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' }), await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })]
    expect(first.account).toMatchObject({ made: true, engine: 'claude' })
    expect(second).toEqual(first)
  })

  it('that an agent uses stays, a stopped one too, and one that is none is not found', async () => {
    link('work')
    const service = started({ rows: async () => [agent('a1'), agent('a2', { claudeHome: join(home, 'work') })] })
    expect(await service.ask('accounts_remove', { id: idOf('work') })).toEqual({ error: 'IN_USE', agents: ['a2'] })
    expect(await service.ask('accounts_remove', { id: 'x' })).toEqual({ error: 'NOT_FOUND' })
  })

  it("is in use by what the core lists, in the core's own process", async () => {
    link('work')
    const core = fakeCore({ dataDir: join(root, 'data'), daemon: { machineId: () => '' }, agents: { all: () => [agent('a3', { claudeHome: join(home, 'work') })] } })
    const requests = startAccounts(core, { home, now: () => now, env: async () => ({}), machines: async () => [], identities: { read: async () => ({ state: 'out' }) } })
    expect(await requests.accounts_remove!({ id: idOf('work') }, HERE)).toEqual({ error: 'IN_USE', agents: ['a3'] })
  })

  it.each([
    ['accounts_add', { engine: 'claude' }], ['accounts_add', { engine: 'gemini', creationId: 'c' }], ['accounts_add', { engine: 'claude', creationId: 'c', path: '/x' }],
    ['accounts_add', { engine: 'claude', creationId: '' }], ['accounts_remove', {}],
  ])('%s of %j is no request', async (type, payload) => {
    expect(await started().ask(type, payload)).toEqual({ error: 'INVALID_REQUEST' })
  })
})

describe("the account's own people alone", () => {
  it.each(ACCOUNTS_REQUESTS.flatMap((type) => [
    [type, 'a guest', { local: false, owner: false, guest: 'kim@example.invalid' }],
    [type, 'another account this computer is shared with', { local: false, owner: true }],
  ] as [string, string, Asker][]))('%s from %s is refused', async (type, _, asker) => {
    link('work')
    other.answer = holds([])
    const service = started()
    expect(await service.ask(type, { engine: 'claude', action: 'dismiss', path: folder('x'), id: idOf('work') }, asker)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(asked).toEqual([])
  })
})

/** A turn Claude Code refused at the 5-hour limit, as it wrote it, [at] that time and with three hours to its reset. */
function refused(at: number): string {
  const lines = readFileSync(new URL('../accounts/__fixtures__/stops/claude-five-hour.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean)
  return lines.map((line) => {
    const row = JSON.parse(line)
    if (row.timestamp) row.timestamp = new Date(at).toISOString()
    if (row.apiErrorParams) row.apiErrorParams.rate_limit_info.resetsAt = Math.round((at + 3 * HOUR) / 1000)
    return `${JSON.stringify(row)}\n`
  }).join('')
}

describe('an agent that stops at its limit', () => {
  let path = '', at = 0
  /** A stop is looked for once its file is quiet, and then every account is read. */
  const soon = (check: () => unknown) => vi.waitFor(check, { timeout: 10_000 })
  const resets = () => Math.round((at + 3 * HOUR) / 1000) * 1000
  const row = (over: Partial<AgentView> = {}): AgentView =>
    ({ agentId: 'one', engine: 'claude', claudeHome: join(home, 'work'), model: null, transcriptPath: path, frameEpoch: 'core:1', ...over }) as AgentView
  const room = (usedPercent: number): UsageWindow => ({ window: 'five_hour', usedPercent, resetsAt: resets(), at: Date.now() })
  beforeEach(() => {
    at = Date.now()
    link('work'); link('spare')
    path = join(folder('work/projects/p'), 'one.jsonl')
    people = { work: signedIn(X), spare: signedIn(Y) }
    usage = { work: { key: X, windows: [room(100)] }, spare: { key: Y, windows: [room(20)] } }
  })
  const up = (over: Partial<AccountsDeps> = {}): Service => started({ now: Date.now, ...over })
  const stop = (service: Service, over: Partial<AgentView> = {}) => {
    writeFileSync(path, refused(at))
    service.tell({ kind: 'running', session: row(over) })
  }
  const choices = async (service: Service): Promise<Json[]> => (await service.ask('accounts_choices')).choices
  const offered = () => ({ show: 'choice', stop: expect.stringMatching(/^[0-9a-f]{16}$/), from: idOf('work'), to: idOf('spare'), resetsAt: resets() })

  it('its row has the next account, by ids alone, and a list names them', async () => {
    const service = up()
    await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('spare'), name: 'Spare' })
    stop(service)
    await soon(() => expect(service.published).toEqual([['one', { accountState: offered() }]]))
    expect(await choices(service)).toEqual([{ agentId: 'one', state: offered(), from: 'Account 1', to: 'Spare', codex: false }])
    for (const said of [JSON.stringify(service.published), logged.join('\n')]) expect(said).not.toMatch(/example|Spare|accounts-service-/i)
    // The next look at the same agent has nothing new.
    service.tell({ kind: 'running', session: row({ model: 'claude-opus-5-5' }) })
    expect(service.published.slice(1)).toEqual([['one', { accountState: offered() }]])
  })

  it('reads what is left of each account before it chooses', async () => {
    link('third')
    people.third = signedIn(W)
    usage.spare = { key: Y, windows: [room(100)] }; usage.third = { key: W, windows: [room(10)] }
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    expect(service.published[0][1].accountState).toMatchObject({ show: 'choice', to: idOf('third') })
  })

  it('tells the other computers of the limit, and chooses by what they tell', async () => {
    link('third')
    people.third = signedIn(W)
    other.answer = async () => ({ at: Date.now(), cooldowns: [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: at }], shared: [], accounts: [] })
    const service = up()
    usage.spare = null
    stop(service)
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toMatchObject({ show: 'choice', to: idOf('third') }))
    await soon(() => expect(other.sent.flatMap((each) => each.cooldowns ?? [])).toContainEqual(expect.objectContaining({ key: X, window: 'five_hour', until: resets() })))
  })

  it('a limit another computer tells of changes a choice that is open', async () => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    await service.ask('accounts_sync', { at: Date.now(), cooldowns: [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: Date.now() }] }, AWAY)
    await soon(() => expect(service.published.at(-1)).toEqual(['one', { accountState: expect.objectContaining({ show: 'none', to: idOf('spare') }) }]))
    expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: 'Account 2' })])
  })

  it('a sign-in seen by a list changes it too', async () => {
    people.spare = { state: 'out' }
    const service = up()
    stop(service)
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toMatchObject({ show: 'choice', why: 'signed_out', to: idOf('spare') }))
    people.spare = signedIn(Y)
    await service.ask('accounts_list', { refresh: idOf('spare') })
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toEqual(offered()))
  })

  it('names one that only another computer is signed in to', async () => {
    rmSync(LINKED_FILE); link('work')
    other.answer = holds([there(Y)], record(Y, 'Elsewhere'))
    const service = up()
    stop(service)
    await soon(() => expect(service.published.at(-1)?.[1].accountState).toEqual({ show: 'choice', why: 'signed_out', stop: expect.any(String), from: idOf('work'), resetsAt: resets() }))
    expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: 'Elsewhere' })])
    expect(JSON.stringify(service.published)).not.toContain(Y)
  })

  it.each<[string, (service: Service) => void]>([
    ['the person writes to it', () => {
      const prompt = JSON.parse(refused(at).split('\n').find((line) => line.includes('"type":"user"'))!)
      appendFileSync(path, `${JSON.stringify({ ...prompt, timestamp: new Date(at + 1_000).toISOString() })}\n`)
    }],
    ['it has ended', (service) => service.tell({ kind: 'ended', agentId: 'one' })],
  ])('the choice goes when %s', async (_, happens) => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    happens(service)
    await soon(async () => expect(await choices(service)).toEqual([]))
  })

  it('a row whose choice is gone is cleared', async () => {
    const service = up()
    stop(service)
    await soon(() => expect(service.published).toHaveLength(1))
    people.work = { state: 'out' }
    await list(service)
    await soon(() => expect(service.published.slice(1)).toEqual([['one', {}]]))
  })

  it('a core that brings no agent back on another account: no choice, and nothing is read for one', async () => {
    const service = up({ door: {
      link: async (_engine, at) => ({ path: at }), usage: async () => null, endSignIn: async () => {}, look: async () => ({ state: 'idle', dialog: null, commands: 0 }),
      moves: async () => { core++; return false },
    } })
    let core = 0
    stop(service)
    await soon(() => expect(core).toBe(1))
    await settled()
    expect([service.published, await choices(service), asked]).toEqual([[], [], []])
  })

  it('a core that does not say whether it can: the choice is made, and the switch asks again', async () => {
    const service = up()
    const silent = up({ door: {
      link: async (_engine, at) => ({ path: at }), usage: async () => null, endSignIn: async () => {}, look: async () => { throw Object.assign(new Error('x'), { code: 'EMADEUP' }) },
      moves: async () => { throw Object.assign(new Error('x'), { code: 'EMADEUP' }) },
    } })
    expect(service.published).toEqual([])
    stop(silent)
    await soon(() => expect(silent.published).toEqual([['one', { accountState: offered() }]]))
    expect(logged.filter((line) => line.includes('EMADEUP'))).toHaveLength(2)
  })

  it('has the background commands a switch would end', async () => {
    const service = up({ door: {
      link: async (_engine, at) => ({ path: at }), usage: async () => null, endSignIn: async () => {}, moves: async () => true,
      look: async () => ({ state: 'idle', dialog: null, commands: 2 }),
    } })
    stop(service)
    await soon(() => expect(service.published[0]?.[1].accountState).toMatchObject({ commands: 2 }))
  })

  it('a guest\'s agent, another engine\'s, one with no stop and one whose limit has reset are shown nothing', async () => {
    // As when the computer slept.
    const service = up({ now: () => at + 3 * HOUR + MINUTE })
    const tell = (agentId: string, text: string, over: Partial<AgentView> = {}): void => {
      const transcriptPath = join(folder('work/projects/p'), `${agentId}.jsonl`)
      writeFileSync(transcriptPath, text)
      service.tell({ kind: 'running', session: row({ agentId, transcriptPath, ...over }) })
    }
    const later = refused(at + 10 * MINUTE)
    tell('reset', refused(at))
    tell('guest', later, { guest: 'guest@example.invalid' })
    tell('hermes', later, { engine: 'hermes' })
    tell('fine', '')
    // Looked at one after another, so those before it have been.
    tell('last', later)
    service.tell({ kind: 'purged', agentId: 'gone', sessionIds: [] })
    await soon(() => expect(service.published).toHaveLength(1))
    expect(service.published[0][0]).toBe('last')
    expect((await choices(service)).map(({ agentId }) => agentId)).toEqual(['last'])
  })

  it('agents that can\'t be read as it starts lose nothing that is kept for them', async () => {
    const file = join(root, 'data', 'accounts-state.json'), kept = JSON.stringify({ v: 1, picks: [{ agentId: 'one', at: 1 }] })
    writeFileSync(file, kept, { mode: 0o600 })
    up({ rows: async () => { throw Object.assign(new Error('x'), { code: 'AGENTS_UNREAD' }) } })
    await soon(() => expect(logged).toContain('[accounts] agents not looked at · AGENTS_UNREAD'))
    expect(readFileSync(file, 'utf8')).toBe(kept)
  })

  it('names System default as that, where its account has no name', async () => {
    people['claude default'] = signedIn(W)
    const service = up()
    stop(service, { claudeHome: null, transcriptPath: path = join(folder('.claude/projects/p'), 'one.jsonl') })
    await soon(async () => expect(await choices(service)).toEqual([expect.objectContaining({ from: 'System default', to: 'Account 2' })]))
  })

  it('names no account to go to when none is known to come back', async () => {
    const service = up()
    await list(service)
    people.spare = { state: 'out' }
    await service.ask('accounts_sync', { at: Date.now(), cooldowns: [{ engine: 'claude', key: Y, window: 'five_hour', until: at + HOUR, hitAt: Date.now() }] }, AWAY)
    stop(service)
    await soon(async () => expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: 'Account 1' })]))
    // Its own folder can't be read any more, so not even that one is known to.
    people.work = { state: 'unknown' }
    await list(service)
    await soon(async () => expect(await choices(service)).toEqual([expect.objectContaining({ from: 'Account 1', to: null })]))
  })

  it('what was kept for agents that are no more goes as it starts', async () => {
    const file = join(root, 'data', 'accounts-state.json')
    const picked = (agentId: string) => ({ agentId, at: 1 })
    writeFileSync(file, JSON.stringify({ v: 1, picks: [picked('gone'), picked('one')] }), { mode: 0o600 })
    const before = readFileSync(file, 'utf8')
    up({ rows: async () => [row()] })
    await soon(() => expect(readFileSync(file, 'utf8')).not.toBe(before))
    expect(readFileSync(file, 'utf8')).not.toContain('gone')
    expect(readFileSync(file, 'utf8')).toContain('one')
  })
})

describe('a part that fails', () => {
  const SECRET = 'ada@example.invalid in /Users/ada'
  const failing = async (): Promise<never> => { throw Object.assign(new Error(SECRET), { code: 'EMADEUP' }) }
  const lines = () => logged.filter((line) => line.includes('EMADEUP'))

  it.each<[string, Partial<AccountsDeps>]>([
    ['door', { door: { link: failing, usage: failing, endSignIn: failing, moves: failing, look: failing } }],
    ['identity', { identities: { read: failing } }],
    ['exchange', { machines: failing }],
    ['environment', { env: failing }],
  ])('%s: one line by its kind, and the list comes all the same', async (_, over) => {
    link('a'); link('b')
    people = { a: signedIn(X), b: signedIn(Y) }
    const service = started(over)
    // The first one also sends the new accounts to the others.
    await list(service)
    await settled()
    logged = []; now += 2 * MINUTE
    expect((await list(service)).accounts).toHaveLength(3)
    expect(lines()).toHaveLength(1)
    expect(logged.join('\n')).not.toContain('ada')
  })

  it('store: the same, and a change that could not be kept is an error', async () => {
    link('a')
    const service = started()
    await list(service)
    rmSync(join(root, 'data'), { recursive: true })
    writeFileSync(join(root, 'data'), 'a file in the place of the folder')
    logged = []
    link('b')
    people = { a: signedIn(X) }
    expect(rows(await list(service), 'key', 'state')).toEqual([[null, 'out'], [X, 'in']])
    expect(logged.filter((line) => line.startsWith('[accounts] key not kept'))).toHaveLength(1)
    expect(logged.filter((line) => line.startsWith('[accounts] folders not looked at'))).toHaveLength(1)
    expect(await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: idOf('a'), name: 'Work' })).toEqual({ error: 'INTERNAL' })
  })

  it('store, whose file cannot be read now: the others are told nothing of who is signed in here, so they keep what they heard', async () => {
    link('a')
    people = { a: signedIn(X) }
    await list(started())
    const file = join(root, 'data', 'accounts.json')
    renameSync(file, `${file}.kept`)
    mkdirSync(file)
    const service = started()
    const answer = await service.ask('accounts_sync')
    expect(answer).toEqual({ at: now, cooldowns: [], shared: [] })
    rmSync(file, { recursive: true })
    renameSync(`${file}.kept`, file)
    expect((await service.ask('accounts_sync')).accounts).toEqual([there(X)])
  })

  it('store, as it starts: one line, and it answers', async () => {
    rmSync(join(root, 'data'), { recursive: true })
    writeFileSync(join(root, 'data'), 'a file in the place of the folder')
    link('a')
    const service = started()
    await vi.waitFor(() => expect(logged.filter((line) => line.startsWith('[accounts] folders not looked at'))).toHaveLength(1))
    expect((await service.ask('accounts_sync')).accounts).toEqual([])
  })

  it('no email, organization, name or folder is in a line of any request', async () => {
    const service = started()
    const { account } = await service.ask('accounts_add', { engine: 'claude', creationId: 'c1' })
    people = { [basename(account.home)]: signedIn(X) }
    await list(service)
    await service.ask('accounts_update', { engine: 'claude', action: 'rename', id: account.id, name: 'Secretname' })
    expect(logged.join('\n')).not.toMatch(/example|Secretname|accounts-service-/i)
  })
})
