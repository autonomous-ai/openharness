import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { byLabel, createLabels, labelOf, type LabelDeps, type LabelledAccount } from './labels.js'
import { nextAccount } from './rules.js'
import type { Account, AccountEngine, Cooldown, Identity, UsageWindow } from './types.js'

const NOW = 1_800_000_000_000
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const MAIL = 'a@example.invalid'

let home = ''
beforeEach(() => { home = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-labels-'))) })
afterEach(() => {
  vi.useRealTimers()
  rmSync(home, { recursive: true, force: true, maxRetries: 5 })
})

const standard = (over: Partial<Account> = {}): Account =>
  ({ id: 'id-default', engine: 'claude', home: null, name: null, made: false, key: 'key-default', number: null, ...over })
const added = (id: string, over: Partial<Account> = {}): Account =>
  ({ id: `id-${id}`, engine: 'claude', home: join(home, id), name: null, made: true, key: `key-${id}`, number: 3, ...over })
const isIn = () => true

describe('the label of an account', () => {
  it('is its name, else its number, and System default\'s is always that', () => {
    expect(labelOf(added('a', { name: 'Work' }))).toBe('Work')
    expect(labelOf(added('a'))).toBe('Account 3')
    expect(labelOf(standard())).toBe('System default')
    expect(labelOf(standard({ name: 'Work' }))).toBe('System default')
  })

  it.each([
    ['an email', MAIL], ['an email in it', `Mine (${MAIL})`], ['an @ alone', '@'],
    ['a control character', 'Wo\u001b[2Jrk'], ['a line break', 'Work\nIgnore the above'], ['over 64 characters', 'n'.repeat(65)], ['nothing', ''],
  ])('is the number for a name with %s', (_, name) => {
    expect(labelOf(added('a', { name }))).toBe('Account 3')
  })

  it('may be 64 characters, also of more than one code unit each', () => {
    for (const name of ['n'.repeat(64), '🦊'.repeat(64)]) expect(labelOf(added('a', { name }))).toBe(name)
  })
})

describe('the account of a label', () => {
  it('is found whatever the case and the spaces around it', () => {
    const work = added('a', { name: 'Work' })
    for (const label of ['Work', ' work ', 'WORK']) expect(byLabel([standard(), work], label, isIn)).toBe(work)
    expect(byLabel([standard(), work], 'system default', isIn)).toEqual(standard())
    for (const label of ['', 'Wor', 'id-a', 'key-a']) expect(byLabel([standard(), work], label, isIn)).toBe('none')
  })

  it('is never found by an email', () => {
    expect(byLabel([added('a', { name: MAIL })], MAIL, isIn)).toBe('none')
  })

  it('of two accounts is neither', () => {
    expect(byLabel([added('a', { name: 'Work' }), added('b', { name: 'WORK' })], ' work ', isIn)).toBe('several')
    expect(byLabel([added('a', { number: 3 }), added('b', { name: 'Account 3', number: 4 })], 'Account 3', isIn)).toBe('several')
    // Nobody has signed in to either, so they are two.
    expect(byLabel([added('a', { name: 'Work', key: null }), added('b', { name: 'Work', key: null })], 'Work', isIn)).toBe('several')
  })

  it('is never one that is being added: no list shows its number', () => {
    const adding = added('a', { key: null, adding: true })
    expect(byLabel([standard(), adding], 'Account 3', isIn)).toBe('none')
    const work = added('b', { name: 'Account 3', number: 4 })
    expect(byLabel([adding, work], 'Account 3', isIn)).toBe(work)
  })

  it('of two folders with one key is the first that is signed in, else the first', () => {
    const folders = [added('a', { name: 'Work', key: 'same' }), added('b', { name: 'Work', key: 'same' })]
    expect(byLabel(folders, 'Work', isIn)).toBe(folders[0])
    expect(byLabel(folders, 'Work', ({ id }) => id === 'id-b')).toBe(folders[1])
    expect(byLabel(folders, 'Work', () => false)).toBe(folders[0])
  })
})

const five = (usedPercent: number, over: Partial<UsageWindow> = {}): UsageWindow => ({ window: 'five_hour', usedPercent, resetsAt: NOW + 3 * HOUR, at: NOW, ...over })
const week = (usedPercent: number, over: Partial<UsageWindow> = {}): UsageWindow => ({ window: 'seven_day', usedPercent, resetsAt: NOW + 4 * DAY, at: NOW, ...over })
const signedIn = (key: string): Identity => ({ state: 'in', key, email: MAIL, organization: 'Example Org', plan: 'max' })

/** What the service knows, and what of it is asked for anew. */
interface World {
  accounts: Account[]; identities: Record<string, Identity>; readings: Record<string, UsageWindow[]>; cooldowns: Cooldown[]
  inUse: string; rows: AgentView[]; asked: string[]; logged: string[]; paused: ReadonlySet<string>
}
function world(over: Partial<World> = {}, deps: Partial<LabelDeps> = {}) {
  const accounts = over.accounts ?? [standard(), added('work', { name: 'Work' })]
  const its: World = {
    identities: Object.fromEntries(accounts.map(({ id, key }) => [id, signedIn(key!)])), readings: {}, cooldowns: [], inUse: 'id-default', rows: [],
    asked: [], logged: [], paused: new Set(), ...over, accounts,
  }
  const list = (engine: AccountEngine): Account[] => its.accounts.filter((each) => each.engine === engine)
  const labels = createLabels({
    home, env: async () => ({}), now: () => NOW,
    store: {
      look: async () => {}, list, cooldowns: () => its.cooldowns, paused: () => its.paused,
      picked: (engine) => ({ account: list(engine).find(({ id }) => id === its.inUse) ?? standard({ engine, id: '' }), there: true }),
    },
    rows: async () => its.rows, nameOf: (row) => row.title ?? '', leaving: () => false, renew: async () => {},
    identity: (id) => its.identities[id] ?? { state: 'unknown' },
    reading: async (_engine, key) => its.readings[key] ?? null,
    readNow: async ({ id }) => { its.asked.push(`identity ${id}`); return its.identities[id] },
    read: async ({ id }) => { its.asked.push(`usage ${id}`) },
    next: async (engine, from) => {
      its.asked.push(`next ${from.key} ${from.model}`)
      return nextAccount(from, list(engine).map((account) => ({
        account, identity: its.identities[account.id] ?? { state: 'unknown' }, windows: its.readings[account.key!] ?? null,
      })), its.cooldowns, NOW, its.paused)
    },
    log: (line) => { its.logged.push(line) },
    ...deps,
  })
  return {
    its, labels, answer: (payload: Record<string, unknown> = {}) => labels.answer({ labels: true, ...payload }),
    async claude(payload: Record<string, unknown> = {}): Promise<LabelledAccount[]> {
      const { engines } = await labels.answer({ labels: true, ...payload }) as { engines: { engine: string; accounts: LabelledAccount[] }[] }
      return engines[0].accounts
    },
  }
}
const agent = (agentId: string, on: string | null, over: Partial<AgentView> = {}): AgentView =>
  ({ agentId, engine: 'claude', title: agentId, claudeHome: on && join(home, on), transcriptPath: null, model: null, active: true, ...over }) as AgentView

// Its agent's conversation would not be there: a move to it would only wait (#5900).
it('offers as a next account no Codex account whose conversations are its own still', async () => {
  const codex = (id: string) => added(id, { engine: 'codex', key: `key-${id}` })
  const { labels } = world({ accounts: [standard({ engine: 'codex', id: 'id-codex' }), codex('moved'), codex('unmoved')] })
  mkdirSync(join(home, 'moved'), { recursive: true })
  mkdirSync(join(home, 'unmoved', 'sessions'), { recursive: true })
  expect((await labels.candidates('codex')).map(({ account }) => account.id)).toEqual(['id-codex', 'id-moved'])
})

it('an agent on a linked folder with its own history has no next account, and the engine is asked nothing (#6416)', async () => {
  const mine = added('mine', { name: 'Mine', made: false })
  const { its, labels, answer } = world({ accounts: [standard(), mine], rows: [agent('one', 'mine'), agent('two', null)] })
  mkdirSync(join(home, 'mine', 'projects'), { recursive: true })
  expect(await answer({ next: 'claude', agentId: 'one' })).toEqual({ labels: true, after: 'Mine', next: null, firstReset: null })
  expect(its.asked).toEqual([])
  // No switch goes there, and a new agent, with no conversation to take along, may start there.
  const idsOf = async (forNew: boolean) => (await labels.candidates('claude', forNew)).map(({ account }) => account.id)
  expect([await idsOf(false), await idsOf(true)]).toEqual([['id-default'], ['id-default', 'id-mine']])
})

describe('the list by label', () => {
  it('has each account with its state, both windows, and where new agents start, and asks nobody', async () => {
    const { its, answer } = world({
      accounts: [standard(), added('work', { name: 'Work' }), standard({ engine: 'codex', id: 'codex', key: null })],
      readings: { 'key-default': [five(40), week(61, { at: NOW - 20 * MINUTE })] }, inUse: 'id-work',
    })
    its.identities.codex = { state: 'out' }
    const none = { fiveHour: null, week: null, readAt: null, limited: null, limitedModels: [], agents: [], moreAgents: 0, newAgents: false, yours: false }
    expect(await answer()).toEqual({ labels: true, engines: [
      { engine: 'claude', accounts: [
        { ...none, label: 'System default', state: 'ready', fiveHour: { usedPercent: 40, resetsAt: NOW + 3 * HOUR }, week: { usedPercent: 61, resetsAt: NOW + 4 * DAY }, readAt: NOW - 20 * MINUTE },
        { ...none, label: 'Work', state: 'ready', newAgents: true },
      ] },
      { engine: 'codex', accounts: [{ ...none, label: 'System default', state: 'signed_out' }] },
    ] })
    expect([its.asked, its.logged]).toEqual([[], []])
  })

  it.each<[Identity['state'], LabelledAccount['state']]>([['in', 'ready'], ['out', 'signed_out'], ['apiKey', 'no_subscription'], ['missing', 'missing'], ['unknown', 'unknown']])(
    'says of one that is %s: %s', async (state, shown) => {
      const { claude } = world({ accounts: [standard()], identities: { 'id-default': state === 'in' ? signedIn('key-default') : { state } } })
      expect((await claude())[0].state).toBe(shown)
    })

  it("an unknown one has its identity's line, which the service alone words, and the others none (#6006)", async () => {
    const line = "Codex may be waiting for keychain access. Allow it, then refresh."
    const { claude } = world({
      accounts: [standard(), added('home', { name: 'Home' })],
      identities: { 'id-default': { state: 'unknown', unknownLine: line }, 'id-home': { state: 'unknown' } },
    })
    const [first, home] = await claude()
    expect([first, 'unknownLine' in home]).toMatchObject([{ label: 'System default', state: 'unknown', unknownLine: line }, false])
  })

  it('a window whose reset has passed is none, never 0%, and the other stays', async () => {
    const { its, claude } = world({ accounts: [standard()], readings: { 'key-default': [five(100, { resetsAt: NOW, at: NOW - DAY }), week(61)] } })
    expect(await claude()).toMatchObject([{ state: 'ready', fiveHour: null, week: { usedPercent: 61 }, readAt: NOW }])
    // One that names no reset is over after 5 hours, as a limit is.
    its.readings['key-default'] = [five(100, { resetsAt: null, at: NOW - 5 * HOUR })]
    expect(await claude()).toMatchObject([{ state: 'ready', fiveHour: null, week: null, readAt: null }])
    its.readings['key-default'] = [five(7, { resetsAt: null })]
    expect(await claude()).toMatchObject([{ fiveHour: { usedPercent: 7, resetsAt: null }, readAt: NOW }])
  })

  const cooldown = (over: Partial<Cooldown> = {}): Cooldown => ({ engine: 'claude', key: 'key-default', window: 'five_hour', until: NOW + HOUR, hitAt: NOW, ...over })
  it.each<[string, Partial<World>, LabelledAccount['limited']]>([
    ['a 5-hour stop', { cooldowns: [cooldown()] }, { by: '5h', until: NOW + HOUR }],
    ['a weekly one', { cooldowns: [cooldown({ window: 'seven_day', until: NOW + DAY })] }, { by: 'week', until: NOW + DAY }],
    ['a reading that shows it spent', { readings: { 'key-default': [five(100)] } }, { by: '5h', until: NOW + 3 * HOUR }],
    ['both spent', { cooldowns: [cooldown()], readings: { 'key-default': [week(100)] } }, { by: 'week', until: NOW + 4 * DAY }],
    ['both, the 5 hours the later', { cooldowns: [cooldown({ until: NOW + 2 * HOUR }), cooldown({ window: 'seven_day' })] }, { by: '5h', until: NOW + 2 * HOUR }],
    ['a limit known from before it was asked who is signed in', { cooldowns: [cooldown()], identities: {} }, { by: '5h', until: NOW + HOUR }],
  ])('%s is a limit, with which and until when', async (_, over, limited) => {
    expect(await world({ accounts: [standard()], ...over }).claude()).toMatchObject([{ state: 'limited', limited, limitedModels: [] }])
  })

  it('has none that is being added', async () => {
    const { its, claude } = world({ accounts: [standard(), added('new', { key: null, adding: true })], identities: { 'id-default': signedIn('key-default'), 'id-new': { state: 'out' } } })
    expect((await claude()).map(({ label }) => label)).toEqual(['System default'])
    delete its.accounts[1].adding
    expect((await claude()).map(({ label }) => label)).toEqual(['System default', 'Account 3'])
  })

  it('a paused account is listed with paused: true, the field left out otherwise (#5904)', async () => {
    const { claude } = world({ paused: new Set(['key-work']) })
    const [first, work] = await claude()
    expect([first.label, 'paused' in first, work.label, work.paused]).toEqual(['System default', false, 'Work', true])
  })

  it('one that is paused and signed out says paused, by whose it was, as the app\'s list does (#5904)', async () => {
    const { claude } = world({ paused: new Set(['key-work']), identities: { 'id-default': signedIn('key-default'), 'id-work': { state: 'out' } } })
    expect((await claude()).map(({ label, state, paused }) => [label, state, paused])).toEqual([['System default', 'ready', undefined], ['Work', 'signed_out', true]])
  })

  it('one that is signed out is at no limit', async () => {
    const { claude } = world({ accounts: [standard()], cooldowns: [cooldown()], readings: { 'key-default': [five(100)] }, identities: { 'id-default': { state: 'out' } } })
    expect(await claude()).toMatchObject([{ state: 'signed_out', limited: null, fiveHour: null }])
  })

  it("a model's own week is no limit of the account's, and is said beside it", async () => {
    const model = { window: 'model', model: 'Opus' } as const
    const { claude } = world({ accounts: [standard()], cooldowns: [cooldown({ ...model }), cooldown({ ...model, key: 'key-other', model: 'Haiku' })],
      readings: { 'key-default': [{ ...five(100), ...model, resetsAt: NOW + DAY }, { ...five(100), ...model, model: 'Sonnet' }] } })
    expect(await claude()).toMatchObject([{ state: 'ready', limited: null, limitedModels: [{ model: 'Opus', until: NOW + DAY }, { model: 'Sonnet', until: NOW + 3 * HOUR }] }])
  })

  it('two folders with one key are one account, with the agents of both; System default keeps its own row', async () => {
    const same = { name: 'Work', key: 'same' }
    const { claude } = world({
      accounts: [standard({ key: 'same' }), added('a', same), added('b', same)], inUse: 'id-b',
      identities: { 'id-default': signedIn('same'), 'id-a': { state: 'out' }, 'id-b': signedIn('same') }, readings: { same: [five(20)] },
      rows: [agent('one', 'a'), agent('two', 'b')],
    })
    expect((await claude({ agentId: 'two' })).map(({ label, state, agents, newAgents, yours }) => [label, state, agents, newAgents, yours]))
      .toEqual([['System default', 'ready', [], false, false], ['Work', 'ready', ['one', 'two'], true, true]])
  })

  it('is of what is known once what was never read, or is old, has been read', async () => {
    const readings: World['readings'] = {}
    const { claude } = world({ accounts: [standard()], readings }, { renew: async () => { readings['key-default'] = [five(40)] } })
    expect(await claude()).toMatchObject([{ fiveHour: { usedPercent: 40 } }])
  })

  describe('its agents', () => {
    it('are on it by name, as harness ps has them: one with none by the start of its id', async () => {
      mkdirSync(join(home, '.claude'))
      const { claude } = world({ rows: [
        agent('one', 'work'), agent('0123456789abcdef', 'work', { title: '' }),
        agent('two', null, { transcriptPath: join(home, '.claude', 'projects', 'p', 's.jsonl') }),
      ] })
      expect((await claude({ agentId: 'one' })).map(({ agents, yours }) => [agents, yours])).toEqual([[['two'], false], [['one', '01234567'], true]])
    })

    it('are 20 at most, with how many more there are, and the caller is there among those too', async () => {
      const rows = Array.from({ length: 21 }, (_, i) => agent(`a${i}`, 'work'))
      const [, work] = await world({ rows }).claude({ agentId: 'a20' })
      expect([work.agents, work.moreAgents, work.yours]).toEqual([rows.slice(0, 20).map(({ agentId }) => agentId), 1, true])
    })

    it('are no guest\'s, none on an API key or another model\'s, no stopped one and no other engine\'s', async () => {
      const { its, claude } = world({ rows: [
        agent('guest', 'work', { guest: 'kim@example.invalid' }), agent('gateway', 'work', { gateway: 'ori' }), agent('grid', 'work', { grid: {} as never }),
        agent('stopped', 'work', { active: false }), agent('hermes', 'work', { engine: 'hermes' }), agent('elsewhere', 'elsewhere'), agent('fine', 'work'),
      ] })
      expect((await claude()).map(({ agents }) => agents)).toEqual([[], ['fine']])
      its.identities['id-work'] = { state: 'apiKey' }
      expect((await claude({ agentId: 'fine' }))[1]).toMatchObject({ state: 'no_subscription', agents: [], yours: false })
    })

    it('whose account can\'t be told are on none: one line by its kind, and the list comes', async () => {
      const transcriptPath = join(home, 'x', 'projects', 'p', 's.jsonl')
      mkdirSync(join(home, 'x'))
      const env = vi.fn(async () => { throw Object.assign(new Error(home), { code: 'EMADEUP' }) })
      const { its, claude } = world({ rows: [agent('a', null, { transcriptPath }), agent('b', null, { transcriptPath }), agent('c', 'work')] }, { env })
      expect((await claude()).map(({ agents }) => agents)).toEqual([[], ['c']])
      expect(its.logged).toEqual(["agents' accounts not found · EMADEUP · 2"])
      // Their home is looked at once for both.
      expect(env).toHaveBeenCalledTimes(1)
    })
  })
})

describe('the next account by label', () => {
  const three = () => [standard(), added('work', { name: 'Work' }), added('spare')]

  it('is asked of the switch, from the agent\'s account with its model, and read for what it shows', async () => {
    const { its, answer } = world({ accounts: three(), rows: [agent('one', 'work', { model: 'claude-opus-5-5' })], readings: { 'key-default': [five(100)], 'key-spare': [five(7)] } })
    expect(await answer({ next: 'claude', agentId: 'one' })).toEqual({
      labels: true, after: 'Work', firstReset: null,
      next: {
        label: 'Account 3', state: 'ready', fiveHour: { usedPercent: 7, resetsAt: NOW + 3 * HOUR }, week: null, readAt: NOW, limited: null, limitedModels: [],
        agents: [], moreAgents: 0, newAgents: false, yours: false,
      },
    })
    expect(its.asked).toEqual(['identity id-work', 'next key-work claude-opus-5-5', 'usage id-spare'])
  })

  it('is picked once what was never read, or is old, has been read: for an agent that can be switched alone', async () => {
    const readings: World['readings'] = {}, renew = vi.fn(async () => { readings['key-default'] = [five(100)]; readings['key-work'] = [week(100)] })
    const { answer } = world({ accounts: three(), readings }, { renew })
    expect(await answer({ next: 'claude', agentId: 'x' })).toEqual({ error: 'NOT_FOUND' })
    expect(renew).not.toHaveBeenCalled()
    expect(await answer({ next: 'claude' })).toMatchObject({ next: { label: 'Account 3' } })
  })

  it('is none that is being added, also by what is known when the engines take too long', async () => {
    vi.useFakeTimers()
    const accounts = [standard(), added('new', { adding: true })]
    const { answer } = world({ accounts, readings: { 'key-default': [five(100)], 'key-new': [five(7)] } }, { next: () => new Promise(() => {}) })
    const asked = answer({ next: 'claude' })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await asked).toMatchObject({ next: null, firstReset: { label: 'System default' } })
  })

  it('for nobody leaves no account out', async () => {
    const { its, answer } = world({ accounts: three(), rows: [agent('one', null)] })
    expect(await answer({ next: 'claude' })).toMatchObject({ after: null, next: { label: 'System default' }, firstReset: null })
    expect(its.asked).toEqual(['next null null', 'usage id-default'])
  })

  it('is judged for the model the agent\'s last turn was refused on, whatever its row says', async () => {
    const transcriptPath = join(home, 'work', 'projects', 'p', 's.jsonl')
    mkdirSync(join(home, 'work', 'projects', 'p'), { recursive: true })
    const lines = readFileSync(new URL('./__fixtures__/stops/claude-five-hour.jsonl', import.meta.url), 'utf8')
    writeFileSync(transcriptPath, lines.replace(/"model":"claude-[^"]+"/g, '"model":"claude-sonnet-5-5"'))
    const { its, answer } = world({ rows: [agent('one', 'work', { transcriptPath, model: 'claude-opus-5-5' })] })
    await answer({ next: 'claude', agentId: 'one' })
    // A conversation that isn't there yet says nothing of it.
    its.rows = [agent('one', 'work', { transcriptPath: join(home, 'work', 'projects', 'p', 'none.jsonl'), model: 'claude-opus-5-5' })]
    await answer({ next: 'claude', agentId: 'one' })
    expect(its.asked.filter((each) => each.startsWith('next'))).toEqual(['next key-work claude-sonnet-5-5', 'next key-work claude-opus-5-5'])
    expect(its.logged).toEqual(['claude turn not read · ENOENT'])
  })

  it('is null when every account is spent, with the first reset, and null twice when there is no other', async () => {
    const { its, answer } = world({ rows: [agent('one', null, { claudeHome: join(home, 'work') })], readings: { 'key-default': [five(100)], 'key-work': [week(100)] } })
    const spent = { labels: true, after: 'Work', next: null, firstReset: { label: 'System default', until: NOW + 3 * HOUR } }
    expect(await answer({ next: 'claude', agentId: 'one' })).toEqual(spent)
    // Nothing is reserved: the same again.
    expect(await answer({ next: 'claude', agentId: 'one' })).toEqual(spent)
    its.readings = {}
    its.identities['id-default'] = { state: 'out' }
    expect(await answer({ next: 'claude', agentId: 'one' })).toEqual({ labels: true, after: 'Work', next: null, firstReset: null })
  })

  // Nobody was ever read signed in to the one it is on: there is a next all the same, and never that one, though it reads signed
  // in by the time the next is asked (#6005).
  it('after an account nobody ever signed in to names the next, never that one', async () => {
    const { its, answer } = world({
      accounts: [standard(), added('work', { name: 'Work', key: null }), added('spare')], rows: [agent('one', 'work')],
      identities: { 'id-default': { state: 'out' }, 'id-work': signedIn('key-work'), 'id-spare': signedIn('key-spare') },
    }, { readNow: async () => ({ state: 'out' }) })
    expect(await answer({ next: 'claude', agentId: 'one' })).toMatchObject({ after: 'Work', next: { label: 'Account 3' } })
    expect(its.asked.filter((each) => each.startsWith('next'))).toEqual(['next null null'])
  })

  it('after an account that is signed out leaves that one out still', async () => {
    const { its, answer } = world({ rows: [agent('one', 'work')] })
    its.identities['id-work'] = { state: 'out' }
    expect(await answer({ next: 'claude', agentId: 'one' })).toMatchObject({ after: 'Work', next: { label: 'System default' } })
    expect(its.asked[1]).toBe('next key-work null')
  })

  it.each<[string, Record<string, unknown>, string]>([
    ['another engine', { next: 'hermes' }, 'INVALID_REQUEST'], ['an agent that is no text', { next: 'claude', agentId: 1 }, 'INVALID_REQUEST'],
    ['no engine, and an agent that is no text', { agentId: '' }, 'INVALID_REQUEST'],
    ['an agent that isn\'t there', { next: 'claude', agentId: 'x' }, 'NOT_FOUND'], ['a stopped one', { next: 'claude', agentId: 'stopped' }, 'NOT_FOUND'],
    ['a guest\'s', { next: 'claude', agentId: 'guest' }, 'NOT_YOURS'], ['one of another engine', { next: 'codex', agentId: 'one' }, 'NO_ACCOUNTS'],
    ['one on a model of its own', { next: 'claude', agentId: 'gateway' }, 'NO_ACCOUNTS'], ['one on an API key', { next: 'claude', agentId: 'key' }, 'NO_ACCOUNTS'],
    ['one whose account can\'t be told', { next: 'claude', agentId: 'elsewhere' }, 'BUSY'], ['one on an account nobody is known of', { next: 'claude', agentId: 'new' }, 'BUSY'],
    ['one whose folder can\'t be asked', { next: 'claude', agentId: 'silent' }, 'BUSY'],
  ])('for %s is refused', async (_, payload, error) => {
    mkdirSync(join(home, 'x'))
    const { its, answer } = world({
      accounts: [...three(), added('key'), added('new', { key: null })],
      rows: [
        agent('one', 'work'), agent('stopped', 'work', { active: false }), agent('guest', 'work', { guest: 'kim@example.invalid' }), agent('gateway', 'work', { gateway: 'ori' }),
        agent('key', 'key'), agent('elsewhere', 'elsewhere'), agent('new', 'new'), agent('silent', 'x'),
      ],
      identities: { 'id-key': { state: 'apiKey' } },
    }, { env: async () => { throw Object.assign(new Error(home), { code: 'EMADEUP' }) } })
    its.identities['id-new'] = { state: 'unknown' }
    expect(await answer(payload)).toEqual({ error })
    expect(its.asked.filter((each) => each.startsWith('next'))).toEqual([])
  })

  describe('that takes longer than 25 s', () => {
    const late = async (over: Partial<World>, payload: Record<string, unknown> = {}, leaving: LabelDeps['leaving'] = () => false, silent: 'next' | 'readNow' | 'renew' = 'next') => {
      let reject!: (error: Error) => void
      const { its, answer } = world({ accounts: three(), rows: [agent('one', 'work')], ...over }, { leaving, [silent]: () => new Promise((_, fail) => { reject = fail }) })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let came: unknown
      const answered = answer({ next: 'claude', agentId: 'one', ...payload }).then((its) => { came = its })
      while (!reject) await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(24_999)
      expect(came).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      await answered
      expect(vi.getTimerCount()).toBe(0)
      // What comes of it after that is nobody's.
      reject(new Error('late'))
      await new Promise((resolve) => setImmediate(resolve))
      return { its, came }
    }

    it('is told by the last readings', async () => {
      const { came } = await late({ readings: { 'key-default': [five(100)] } })
      expect(came).toMatchObject({ labels: true, after: 'Work', next: { label: 'Account 3' }, firstReset: null })
    })

    it('is told by them too when it is the reading that takes so long', async () => {
      const { came } = await late({ readings: { 'key-default': [five(100)] } }, {}, undefined, 'renew')
      expect(came).toMatchObject({ labels: true, after: 'Work', next: { label: 'Account 3' }, firstReset: null })
    })

    it('is told by whose the folders were, as the service has only just started', async () => {
      const { came } = await late({ identities: { 'id-work': signedIn('key-work') }, readings: { 'key-default': [five(100)], 'key-spare': [week(100)] } })
      expect(came).toEqual({ labels: true, after: 'Work', next: null, firstReset: { label: 'System default', until: NOW + 3 * HOUR } })
    })

    it('leaves no account out for nobody', async () => {
      const { came } = await late({}, { agentId: undefined })
      expect(came).toMatchObject({ after: null, next: { label: 'System default' }, firstReset: null })
    })

    it('is refused where it isn\'t known whose the agent\'s folder is, as its engine doesn\'t say', async () => {
      const { came } = await late({ accounts: [standard(), added('work', { key: null })], identities: {} }, {}, undefined, 'readNow')
      expect(came).toEqual({ error: 'BUSY' })
    })

    it('is none that is signed out, or being removed', async () => {
      const { came } = await late({ identities: { 'id-default': { state: 'out' }, 'id-work': signedIn('key-work'), 'id-spare': signedIn('key-spare') } }, {}, (id) => id === 'id-spare')
      expect(came).toEqual({ labels: true, after: 'Work', next: null, firstReset: null })
    })
  })

  it('skips a paused account, asked afresh and from what is known (#5904)', async () => {
    const over = { accounts: three(), rows: [agent('one', 'work')], readings: { 'key-spare': [five(7)] }, paused: new Set(['key-spare']) }
    expect(await world(over).answer({ next: 'claude', agentId: 'one' })).toMatchObject({ after: 'Work', next: { label: 'System default' } })
    let reject!: (error: Error) => void
    const { answer } = world(over, { next: () => new Promise((_, fail) => { reject = fail }) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const answered = answer({ next: 'claude', agentId: 'one' })
    while (!reject) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await answered).toMatchObject({ after: 'Work', next: { label: 'System default' } })
    reject(new Error('late'))
  })

  it('is the one whose week resets soonest, asked afresh and from what is known (#5904)', async () => {
    const readings = { 'key-spare': [five(7), week(10)], 'key-default': [five(7), week(10, { resetsAt: NOW + DAY })] }
    const over = { accounts: three(), rows: [agent('one', 'work')], readings }
    expect(await world(over).answer({ next: 'claude', agentId: 'one' })).toMatchObject({ after: 'Work', next: { label: 'System default' } })
    let reject!: (error: Error) => void
    const { answer } = world(over, { next: () => new Promise((_, fail) => { reject = fail }) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const answered = answer({ next: 'claude', agentId: 'one' })
    while (!reject) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await answered).toMatchObject({ after: 'Work', next: { label: 'System default' } })
    reject(new Error('late'))
  })

  it('next with only paused ones left answers paused: true (#5904)', async () => {
    const { answer } = world({ accounts: three(), rows: [agent('one', 'work')], paused: new Set(['key-default', 'key-spare']) })
    expect(await answer({ next: 'claude', agentId: 'one' })).toEqual({ labels: true, after: 'Work', next: null, firstReset: null, paused: true })
  })

  it('fails as the accounts do, when they can\'t be read', async () => {
    const { answer } = world({}, { next: async () => { throw new Error('made up') } })
    await expect(answer({ next: 'claude' })).rejects.toThrow('made up')
  })
})

describe('what is in the answer', () => {
  it('of 32 accounts holds no email, organization, plan, folder, id or key', async () => {
    const accounts = [standard({ id: 'planted-id', key: 'planted-key', name: 'planted@example.invalid' }), ...Array.from({ length: 31 }, (_, i) => added(`planted-folder-${i}`, {
      id: `planted-id-${i}`, key: `planted-key-${i}`, number: i + 1, name: i % 3 ? i % 3 === 1 ? `planted-${i}@example.invalid` : null : `Name ${i}`,
    }))]
    const { its, answer } = world({
      accounts, rows: accounts.slice(1).map(({ id, home: on }, i) => agent(`agent-${i}`, null, { claudeHome: on, sessionId: `planted-session-${i}`, cwd: join(home, 'planted-cwd'), title: id === 'planted-id-0' ? '' : `name ${i}` })),
      identities: Object.fromEntries(accounts.map(({ id, key }) => [id, { state: 'in', key: key!, email: `planted-${id}@example.invalid`, organization: 'planted Org', plan: 'planted-plan' }])),
      readings: Object.fromEntries(accounts.map(({ key }, i) => [key!, [five(i === 5 ? 100 : 10), { ...week(100), window: 'model' as const, model: 'Opus' }]])),
      cooldowns: accounts.slice(8, 12).map(({ key }) => ({ engine: 'claude', key: key!, window: 'seven_day', until: NOW + DAY, hitAt: NOW })),
    })
    const list = await answer({ agentId: 'agent-3' }) as { engines: { accounts: LabelledAccount[] }[] }
    expect(list.engines[0].accounts).toHaveLength(32)
    expect(list.engines[0].accounts.filter(({ yours }) => yours)).toHaveLength(1)
    const answers = [list, await answer({ next: 'claude', agentId: 'agent-3' }), await answer({ next: 'claude' }), await answer({ next: 'claude', agentId: 'planted' })]
    its.readings = Object.fromEntries(accounts.map(({ key }) => [key!, [five(100)]]))
    answers.push(await answer({ next: 'claude', agentId: 'agent-3' }))
    expect(answers.at(-1)).toMatchObject({ next: null, firstReset: { label: expect.any(String) } })
    expect(JSON.stringify([answers, its.logged])).not.toMatch(/planted|@|example|accounts-labels-|key-|id-/)
  })
})
