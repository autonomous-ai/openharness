import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { SPELLINGS, spelled } from '../testing/otherSpelling.js'
import { createChoices, type ChoiceDeps, type Choices } from './choices.js'
import { createIdentities } from './identity.js'
import type { FoundStop } from './stops.js'
import { createAccountStore, readAccountKeys, type AccountStore } from './store.js'
import type { Account, AccountEngine, Cooldown, Identity, Stop, UsageWindow } from './types.js'

/** Folders that don't answer, as on a network volume whose computer is off. */
const silent = vi.hoisted(() => new Set<string>())
vi.mock('./store.js', async (original) => {
  const actual = await original<typeof import('./store.js')>()
  return { ...actual, see: async (path: string) => {
    if (silent.has(path)) throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
    return actual.see(path)
  } }
})

const NOW = 1_790_000_000_000
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const D = 'd'.repeat(16), A = 'a'.repeat(16), B = 'b'.repeat(16), C = 'c'.repeat(16), E = 'e'.repeat(16)

let root = '', home = '', data = '', now = NOW
let store: AccountStore, choices: Choices
/** By folder name, or `default` and `codex default`. */
let people: Record<string, Identity | Error>
let readings: Record<string, UsageWindow[] | Error>
let running: number | Error
let changed: string[], cooled: Cooldown[][], allLimited: AccountEngine[], logged: string[]
/** Holds who is signed in to the folder of that name until it is called. */
let hold: { name: string; until: Promise<void> } | null

const nameOf = (account: Account): string => account.home === null ? account.engine === 'codex' ? 'codex default' : 'default' : basename(account.home)
const given = <T>(value: T | Error): T => { if (value instanceof Error) throw value; return value }
const deps = (over: Partial<ChoiceDeps> = {}): ChoiceDeps => ({
  store, home, env: async () => ({}), now: () => now,
  keys: () => readAccountKeys(data),
  identity: async (account) => {
    if (hold?.name === nameOf(account)) await hold.until
    return given(people[nameOf(account)] ?? { state: 'out' })
  },
  reading: async (_engine, key) => given(readings[key] ?? null as unknown as UsageWindow[]),
  commands: async () => given(running),
  changed: (agentId) => { changed.push(agentId) },
  cooled: (entries) => { cooled.push([...entries]) },
  allLimited: ({ engine }) => { allLimited.push(engine) },
  ...over,
})
const opened = (over: Partial<ChoiceDeps> = {}): Choices => choices = createChoices(deps(over))

beforeEach(async () => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'choices-')))
  home = join(root, 'home'); data = join(root, 'data')
  mkdirSync(join(home, '.claude'), { recursive: true }); mkdirSync(join(home, '.codex')); mkdirSync(data, { mode: 0o700 })
  now = NOW
  people = {}; readings = {}; running = 0; hold = null
  changed = []; cooled = []; allLimited = []; logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => { logged.push(String(line)) })
  store = createAccountStore(data, { now: () => now, home, env: async () => ({}) })
  await store.look()
  opened()
})
afterEach(() => {
  choices.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
  silent.clear()
  rmSync(root, { recursive: true, force: true })
  for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { force: true })
})

const engineOf = (name: string): AccountEngine => name.startsWith('codex') ? 'codex' : 'claude'
const account = (name: string): Account => store.list(engineOf(name)).find((each) => nameOf(each) === name)!
const idOf = (name: string): string => account(name).id
const signedIn = (key: string): Identity => ({ state: 'in', key, email: 'ada@example.invalid', organization: 'Example Org', plan: 'max' })
/** The folder [name], linked, with the account [key] signed in to it; null: nobody. */
async function signIn(name: string, key: string | null): Promise<void> {
  if (!name.endsWith('default') && !account(name)) {
    const path = join(home, name)
    mkdirSync(path, { recursive: true })
    // Its conversations are System default's, as a switch needs them.
    const [own, part] = engineOf(name) === 'codex' ? ['.codex', 'sessions'] : ['.claude', 'projects']
    mkdirSync(join(home, own, part), { recursive: true })
    symlinkSync(join(home, own, part), join(path, part), 'junction')
    if (engineOf(name) === 'codex') await linkCodexProfile(path); else await linkClaudeProfile(path)
    // Each later than the one before, so they are in the order they are added in.
    now++
    await store.look()
  }
  people[name] = key === null ? { state: 'out' } : signedIn(key)
  if (key !== null) await store.setKey(idOf(name), key)
}
/** Signed in on another computer, which says so, and added there. */
async function elsewhere(key: string, place: number, named: boolean | string = true): Promise<void> {
  await store.heard({ machineId: 'studio', at: now, accounts: [...store.elsewhere().flatMap(({ accounts }) => accounts), { engine: 'claude', key, windows: [] }] })
  if (named) await store.hear([{ engine: 'claude', key, place: { value: place, at: 1 }, number: { value: 9, at: 1 }, ...(typeof named === 'string' ? { name: { value: named, at: 1 } } : {}) }], now)
}
const five = (usedPercent: number, over: Partial<UsageWindow> = {}): UsageWindow => ({ window: 'five_hour', usedPercent, resetsAt: NOW + 3 * HOUR, at: now, ...over })
const cooling = (key: string, over: Partial<Cooldown> = {}): Cooldown => ({ engine: 'claude', key, window: 'five_hour', until: NOW + 2 * HOUR, hitAt: now, ...over })

/** Its conversation is in the home it names, or else in [a]'s. */
const row = (agentId: string, over: Partial<AgentView> = {}): AgentView => {
  const its = { agentId, engine: 'claude', claudeHome: join(home, 'a'), codexHome: null, model: 'claude-opus-5-5', ...over }
  const [at, folder] = its.engine === 'codex' ? [its.codexHome, 'sessions'] : [its.claudeHome, 'projects']
  return { transcriptPath: join(at ?? join(home, 'a'), folder, 'p', `${agentId}.jsonl`), ...its } as AgentView
}
const found = (agentId: string, over: Partial<Stop> = {}, model: string | null = 'claude-opus-5-5'): FoundStop => {
  const at = over.at ?? now
  return {
    quota: { kind: 'session' }, at, model,
    stop: { id: `${agentId}-${at}`, agentId, engine: 'claude', window: 'five_hour', model: null, resetsAt: NOW + 3 * HOUR, at, ...over },
  }
}
const stopped = (agentId: string, over: Partial<Stop> = {}, where: Partial<AgentView> = {}): Promise<void> =>
  choices.stopped(found(agentId, over), row(agentId, where))
/** Something new was read or heard, and the open choices are made again. */
const again = async (): Promise<void> => {
  choices.again()
  await settled()
}
/** Once all that was asked before is worked: a stop of an agent on no account, which leaves nothing, has its turn after it. */
const settled = async (): Promise<void> => {
  const nowhere = join(home, 'nowhere')
  await Promise.all((['claude', 'codex'] as const).map((engine) =>
    stopped(`nobody-${engine}`, { engine, at: now + 1, resetsAt: now + HOUR }, { engine, claudeHome: nowhere, codexHome: nowhere })))
}
const state = (agentId: string) => choices.at(agentId)?.state
const cooldowns = () => store.cooldowns(now).map(({ key, window }) => [key, window])

// Its agent's conversation would not be there: a move to it would only wait (#5900).
it('chooses no Codex account whose conversations are its own still', async () => {
  for (const [name, key] of [['codex default', D], ['codex-a', A], ['codex-b', B]] as const) await signIn(name, key)
  readings = { [D]: [five(100)], [B]: [five(20)] }
  const where = { engine: 'codex', codexHome: join(home, 'codex-a') } as const
  await stopped('cx', { engine: 'codex' }, where)
  expect(choices.at('cx')?.state).toMatchObject({ to: idOf('codex-b') })
  unlinkSync(join(home, 'codex-b', 'sessions'))
  mkdirSync(join(home, 'codex-b', 'sessions'))
  await stopped('cx', { engine: 'codex', at: now + 1 }, where)
  // None now, codex-b least of all, which has room: so not all are at their limit (#6416).
  expect(choices.at('cx')?.state).toMatchObject({ show: 'choice' })
  expect(choices.at('cx')?.state).not.toHaveProperty('to')
})

it.each(['claude', 'codex'] as const)("%s: a linked folder with its own history is offered to nobody, and an agent there is offered no other (#6416)", async (engine) => {
  const [standard, a, b, part] = engine === 'codex' ? ['codex default', 'codex-a', 'codex-b', 'sessions'] : ['default', 'a', 'b', 'projects']
  for (const [name, key] of [[standard, D], [a, A], [b, B]] as const) await signIn(name, key)
  readings = { [D]: [five(100)], [B]: [five(20)] }
  const where = engine === 'codex' ? { engine, codexHome: join(home, a) } : {}
  unlinkSync(join(home, b, part)); mkdirSync(join(home, b, part))
  await stopped('one', { engine }, where)
  // It has room, so not every account is at its limit.
  expect(choices.at('one')?.state).toMatchObject({ show: 'choice' })
  expect(choices.at('one')?.state).not.toHaveProperty('to')
  expect(allLimited).toEqual([])
  // Its own, and there is room elsewhere: the stop alone, with nothing to go to.
  rmSync(join(home, b, part), { recursive: true }); symlinkSync(join(home, engine === 'codex' ? '.codex' : '.claude', part), join(home, b, part), 'junction')
  unlinkSync(join(home, a, part)); mkdirSync(join(home, a, part))
  await stopped('two', { engine, at: now + 1 }, where)
  expect(choices.at('two')?.state).toMatchObject({ show: 'choice' })
  expect(choices.at('two')?.state).not.toHaveProperty('to')
})

it('a linked folder with its own history is signed in here all the same: nobody is asked to sign in to it as to one elsewhere (#6416)', async () => {
  await signIn('default', D); await signIn('a', A); await signIn('b', B)
  readings = { [D]: [five(100)], [B]: [five(20)] }
  unlinkSync(join(home, 'b', 'projects')); mkdirSync(join(home, 'b', 'projects'))
  await elsewhere(B, 100)
  await stopped('one')
  expect(choices.at('one')?.state).toMatchObject({ show: 'choice' })
  expect([choices.at('one')?.state.why, choices.at('one')?.elsewhere]).toEqual([undefined, undefined])
})

describe('a stop that counts', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A); await signIn('b', B) })

  it('makes one limit and one choice, with the next account', async () => {
    readings = { [D]: [five(100)], [B]: [five(20)] }
    await stopped('one')
    expect(store.cooldowns(now)).toEqual([cooling(A, { until: NOW + 3 * HOUR })])
    expect(cooled).toEqual([[cooling(A, { until: NOW + 3 * HOUR })]])
    expect(choices.all()).toEqual([{
      agentId: 'one', stop: found('one').stop, model: 'claude-opus-5-5', codex: false,
      state: { show: 'choice', stop: `one-${now}`, from: idOf('a'), to: idOf('b'), resetsAt: NOW + 3 * HOUR },
    }])
    expect(choices.at('one')).toEqual(choices.all()[0])
    expect(changed).toEqual(['one'])
    expect(allLimited).toEqual([])
  })

  it('holds no key, email or folder in what a guest may see', async () => {
    await stopped('one')
    const said = JSON.stringify(state('one'))
    for (const each of [A, B, D, 'example', home]) expect(said).not.toContain(each)
  })

  it('of two agents on one account: one limit, two choices', async () => {
    await Promise.all([stopped('one'), stopped('two', { at: now + 1 })])
    expect(cooldowns()).toEqual([[A, 'five_hour']])
    expect(choices.all().map(({ agentId, state: its }) => [agentId, its.from, its.to])).toEqual([
      ['one', idOf('a'), idOf('b')], ['two', idOf('a'), idOf('b')],
    ])
  })

  it('is of the account in the home of its agent, not of the one in use', async () => {
    await store.use('claude', idOf('b'))
    now += MINUTE
    await stopped('one')
    expect(cooldowns()).toEqual([[A, 'five_hour']])
    expect(state('one')).toMatchObject({ from: idOf('a'), to: idOf('b') })
  })

  it('says how many background commands a switch would end', async () => {
    running = 2
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', commands: 2 })
  })

  it('names no reset when the stop names none, and lasts 5 hours', async () => {
    await stopped('one', { resetsAt: null })
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf('a'), to: idOf('b') })
    now += 5 * HOUR
    expect(choices.at('one')).toBeNull()
  })

  it('takes the model of the row when the lines don\'t say it, and a model\'s week keeps only its agents off an account', async () => {
    await store.cool([cooling(B, { window: 'model', model: 'Opus' })], now)
    await choices.stopped(found('one', {}, null), row('one'))
    await choices.stopped(found('two', {}, null), row('two', { model: 'claude-sonnet-5-5' }))
    expect(choices.at('one')).toMatchObject({ model: 'claude-opus-5-5', state: { to: idOf('default') } })
    expect(choices.at('two')).toMatchObject({ model: 'claude-sonnet-5-5', state: { to: idOf('b') } })
  })

  it('never goes to the same account in another folder', async () => {
    await signIn('again', A)
    people.default = { state: 'apiKey' }; people.b = { state: 'missing' }
    await stopped('one')
    expect(state('one')).toEqual({ show: 'none', stop: `one-${now}`, from: idOf('a'), to: idOf('a'), resetsAt: NOW + 3 * HOUR })
  })
})

describe('a stop that does not count makes no limit and no choice', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A) })
  const nothing = () => {
    expect(choices.all()).toEqual([])
    expect(store.held(now)).toEqual([])
    expect([changed, cooled, allLimited]).toEqual([[], [], []])
  }

  it('credits, spend, a team\'s or a guest\'s: one with no typed stop', async () => {
    await choices.stopped({ ...found('one'), stop: null }, row('one'))
    nothing()
  })

  it('before the person\'s last pick for that agent', async () => {
    const at = now
    now += MINUTE
    await store.pickFor('one', now)
    await stopped('one', { at })
    nothing()
  })

  it('its reset is past', async () => {
    await stopped('one', { at: now - 4 * HOUR, resetsAt: now })
    nothing()
  })

  it('it was answered before: the copy of a conversation and a restart of the service bring it along', async () => {
    await store.handle(found('one').stop!)
    await stopped('one')
    nothing()
  })
})

describe('whose account it is', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A); await signIn('b', B) })
  const nothing = () => {
    expect(choices.all()).toEqual([])
    expect(store.held(now)).toEqual([])
  }

  it.each(['apiKey', 'out', 'missing'] as const)('%s: no limit and no choice, and not later either', async (its) => {
    people.a = { state: its }
    await stopped('one')
    nothing()
    people.a = signedIn(A)
    await again()
    nothing()
  })

  it('an API key in the environment, and in the folder\'s own settings', async () => {
    const run = async () => ({ code: 0, stdout: JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.invalid', orgId: 'o' }) })
    for (const [environment, settings] of [[{ ANTHROPIC_API_KEY: 'made-up' }, '{}'], [{}, JSON.stringify({ env: { ANTHROPIC_API_KEY: 'made-up' } })]] as const) {
      const identities = createIdentities({
        readText: async (path) => path === join(home, 'a', 'settings.json') ? settings : null,
        run: run as never, env: async () => environment,
      })
      opened({ identity: (its) => identities.read(its) })
      await stopped('one')
      nothing()
    }
  })

  it('a home that is no known account: none, and never another\'s', async () => {
    mkdirSync(join(home, 'stranger'))
    for (const claudeHome of [join(home, 'stranger'), join(home, 'gone')]) await stopped('one', {}, { claudeHome })
    nothing()
  })

  it('one reached by another path is the same account', async () => {
    symlinkSync(join(home, 'a'), join(home, 'link'))
    await stopped('one', {}, { claudeHome: join(home, 'link') })
    expect(state('one')).toMatchObject({ from: idOf('a') })
  })

  it.each(['link', 'a'])('a folder that doesn\'t answer is none of the others, and is asked again: %s', async (name) => {
    symlinkSync(join(home, 'a'), join(home, 'link'))
    silent.add(join(home, name))
    await stopped('one', {}, { claudeHome: join(home, 'link') })
    nothing()
    silent.clear()
    await again()
    expect(state('one')).toMatchObject({ from: idOf('a') })
  })

  it('no home: System default, whose folder Codex\'s row may name', async () => {
    await signIn('codex default', C); await signIn('codex work', B)
    await stopped('one', {}, { claudeHome: null, transcriptPath: join(home, '.claude', 'projects', 'p', 'one.jsonl') })
    await stopped('two', { engine: 'codex' }, { engine: 'codex', claudeHome: null, codexHome: join(home, '.codex'), transcriptPath: null })
    expect(choices.all().map((each) => each.state.from)).toEqual([idOf('default'), idOf('codex default')])
  })

  it('no home, as of an agent started by hand: the account whose folder its conversation is in, or none', async () => {
    await stopped('one', {}, { claudeHome: null })
    expect(state('one')).toMatchObject({ from: idOf('a') })
    await stopped('two', {}, { claudeHome: null, transcriptPath: join(home, 'stranger', 'projects', 'p', 'two.jsonl') })
    await stopped('three', {}, { claudeHome: null, transcriptPath: null })
    expect(choices.all().map(({ agentId }) => agentId)).toEqual(['one'])
  })

  // The core takes no agent to another account from any of these, so nothing is offered.
  it('a conversation in a home inside an account\'s folder is none of that account\'s', async () => {
    mkdirSync(join(home, 'a', 'nested', 'projects', 'p'), { recursive: true })
    await stopped('one', {}, { claudeHome: null, transcriptPath: join(home, 'a', 'nested', 'projects', 'p', 'one.jsonl') })
    nothing()
  })

  it('a conversation in another home than its row names: none', async () => {
    for (const at of [join(home, 'b', 'projects', 'p'), join(home, 'gone', 'projects', 'p'), home]) await stopped('one', {}, { transcriptPath: join(at, 'one.jsonl') })
    nothing()
  })

  it('Codex with no home in its row: its conversation says it for System default alone', async () => {
    await signIn('codex default', C); await signIn('codex work', B)
    const at = (folder: string, its: string) => stopped(its, { engine: 'codex' }, { engine: 'codex', claudeHome: null, transcriptPath: join(home, folder, 'sessions', '2026', `${its}.jsonl`) })
    await at('codex work', 'one')
    nothing()
    await at('.codex', 'two')
    expect(state('two')).toMatchObject({ from: idOf('codex default') })
  })

  it('a conversation that Codex put away: none', async () => {
    await signIn('codex default', C); await signIn('codex work', B)
    await stopped('one', { engine: 'codex' }, { engine: 'codex', claudeHome: null, codexHome: join(home, 'codex work'), transcriptPath: join(home, 'codex work', 'archived_sessions', 'one.jsonl') })
    nothing()
  })

  it.for(SPELLINGS)('no home, and its conversation is named by %s of the folder: the same account', async (way, { skip }) => {
    const [own, standard] = [spelled(join(home, 'a'), way), spelled(join(home, '.claude'), way)]
    if (own === null || standard === null) return skip('this disk has no such name')
    for (const [agentId, folder] of [['one', own], ['two', standard]] as const) {
      await stopped(agentId, {}, { claudeHome: null, transcriptPath: join(folder, 'projects', 'p', `${agentId}.jsonl`) })
    }
    expect(choices.all().map((each) => each.state.from)).toEqual([idOf('a'), idOf('default')])
  })

  it('who is signed in there can\'t be told: that it stopped, and no limit or offer until something new comes', async () => {
    people.a = { state: 'unknown' }
    await stopped('one')
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf('a'), resetsAt: NOW + 3 * HOUR })
    expect(store.held(now)).toEqual([])
    people.a = signedIn(A)
    await again()
    expect(state('one')).toMatchObject({ show: 'choice', from: idOf('a') })
    expect(cooldowns()).toEqual([[A, 'five_hour']])
  })

  it('once known, it stays while nobody can tell who is signed in', async () => {
    await stopped('one')
    people.a = { state: 'unknown' }
    readings[B] = [five(10)]
    await again()
    expect(state('one')).toMatchObject({ show: 'choice', from: idOf('a'), to: idOf('b') })
  })

  it('another account has signed in there since the stop: neither it nor the one before has a limit by it', async () => {
    const at = now
    now += MINUTE
    await signIn('a', C)
    await stopped('one', { at })
    nothing()
    now += MINUTE
    await stopped('one')
    expect(cooldowns()).toEqual([[C, 'five_hour']])
  })

  it('a sign-in from ahead of the clock, which was set back since, says nothing of the stop', async () => {
    now += DAY
    await signIn('a', C)
    now -= DAY
    await stopped('one')
    expect(cooldowns()).toEqual([[C, 'five_hour']])
  })

  it('it signs in while the choice is open: the choice is gone', async () => {
    await stopped('one')
    now += MINUTE
    await signIn('a', C)
    await again()
    expect(choices.all()).toEqual([])
    expect(changed).toEqual(['one', 'one'])
  })

  it('it has signed in and the store has not heard it yet: not known', async () => {
    people.a = signedIn(C)
    await stopped('one')
    nothing()
  })
})

describe('a later reading', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A); await signIn('b', B) })

  it('that ended an account\'s limit gives an open choice that account', async () => {
    await store.cool([cooling(D), cooling(B)], now)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none' })
    const hitAt = now
    now += MINUTE
    await store.cool([cooling(B, { hitAt, ended: now })], now)
    await again()
    expect(state('one')).toEqual({ show: 'choice', stop: expect.any(String), from: idOf('a'), to: idOf('b'), resetsAt: NOW + 3 * HOUR })
    expect(changed).toEqual(['one', 'one'])
  })

  it('that is spent takes an open choice to the account after', async () => {
    await stopped('one')
    expect(state('one')).toMatchObject({ to: idOf('b') })
    await store.cool([cooling(B)], now)
    await again()
    expect(state('one')).toMatchObject({ to: idOf('default') })
  })

  it('that changes nothing tells nobody', async () => {
    await stopped('one')
    readings[B] = [five(30, { at: now - 2 * HOUR })]
    await again()
    expect(changed).toEqual(['one'])
  })

  it('that ended the limit of the agent\'s own account: it has reset early, and the choice is gone', async () => {
    await stopped('one')
    const hitAt = now
    now += MINUTE
    await store.cool([cooling(A, { hitAt, until: NOW + 3 * HOUR, ended: now })], now)
    await again()
    expect(choices.all()).toEqual([])
    expect(changed).toEqual(['one', 'one'])
  })
})

describe('a person with one account', () => {
  it.each<[AccountEngine, string]>([['claude', 'default'], ['codex', 'codex default']])('of %s is told of the limit and its reset, and offered nothing', async (engine, name) => {
    await signIn(name, A)
    const where = { engine, claudeHome: null, codexHome: null, transcriptPath: join(home, `.${engine}`, engine === 'codex' ? 'sessions' : 'projects', 'one.jsonl') }
    await stopped('one', { engine }, where)
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf(name), resetsAt: NOW + 3 * HOUR })
    expect([choices.at('one')!.codex, allLimited, changed]).toEqual([false, [], ['one']])
    expect(cooled).toEqual([[cooling(A, { engine, until: NOW + 3 * HOUR })]])
    // With no reset known, none is named.
    now += MINUTE
    await stopped('one', { engine, resetsAt: null }, where)
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf(name) })
  })

  it('and a folder that nobody has ever signed in to is told the same', async () => {
    await signIn('a', A); await signIn('b', null)
    await stopped('one')
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf('a'), resetsAt: NOW + 3 * HOUR })
    expect(allLimited).toEqual([])
  })

  it('is told until the limit resets, the person writes or taps Wait', async () => {
    await signIn('a', A)
    await stopped('one')
    expect(choices.wait('one', state('one')!.stop!)).toBe(true)
    now += MINUTE
    await stopped('one')
    choices.asked('one')
    now += MINUTE
    await stopped('one')
    expect(changed).toEqual(['one', 'one', 'one', 'one', 'one'])
    now = NOW + 3 * HOUR
    expect(choices.all()).toEqual([])
  })

  it('who signs in to another one is offered it at that same stop, and it is told alone again once that one is gone', async () => {
    await signIn('a', A); await signIn('b', null)
    await stopped('one')
    const alone = state('one')
    await signIn('b', B)
    await again()
    expect(state('one')).toEqual({ ...alone, to: idOf('b') })
    await store.remove(idOf('b'))
    await again()
    expect(state('one')).toEqual(alone)
  })

  // Another computer's own System default is an account of nobody's list: that it is there is no second account to wait for.
  it('whose other computer is on one never added anywhere is told the same, at a second limit too', async () => {
    await signIn('a', A)
    await elsewhere(B, 100, false)
    await stopped('one')
    const alone = { show: 'choice', from: idOf('a'), resetsAt: NOW + 3 * HOUR }
    expect(state('one')).toEqual({ ...alone, stop: `one-${now}` })
    now += MINUTE
    await stopped('one', { window: 'seven_day' })
    expect(state('one')).toEqual({ ...alone, stop: `one-${now}` })
    expect(allLimited).toEqual([])
  })

  it('whose other computer is on an added one that is known to be at its limit: none is left', async () => {
    await signIn('a', A)
    await elsewhere(B, 100)
    await store.cool([cooling(B)], now)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none' })
    expect(allLimited).toEqual(['claude'])
  })

  it('who removed another one here while its limit stands is told the same', async () => {
    await signIn('a', A); await signIn('b', B)
    await store.cool([cooling(B)], now)
    await store.remove(idOf('b'))
    await stopped('one')
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf('a'), resetsAt: NOW + 3 * HOUR })
    expect(allLimited).toEqual([])
  })
})

describe('no account is left', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A) })
  const defaultLimited = (until = NOW + 2 * HOUR) => store.cool([cooling(D, { until })], now)

  it('none, with the first reset, and that is counted once a stop', async () => {
    await defaultLimited()
    await stopped('one')
    expect(choices.at('one')).toMatchObject({
      codex: false, state: { show: 'none', stop: `one-${now}`, from: idOf('a'), to: idOf('default'), resetsAt: NOW + 2 * HOUR },
    })
    await again()
    expect(allLimited).toEqual(['claude'])
  })

  it.each<[string, string | null, () => UsageWindow[] | null, boolean]>([
    ['signed in with room', C, () => [five(10)], true],
    ['at its limit', C, () => [five(100)], false],
    ['with no reading', C, () => null, false],
    ['with an old reading', C, () => [five(10, { at: now - 2 * HOUR })], false],
    ['signed out', null, () => [five(10)], false],
  ])('Codex %s', async (_what, key, windows, codex) => {
    await defaultLimited()
    await signIn('codex default', key)
    const its = windows()
    if (its) readings[C] = its
    await stopped('one')
    expect(choices.at('one')).toMatchObject({ codex, state: { show: 'none' } })
  })

  it('Codex is offered once it has room, and never where another account of the agent\'s own engine is left', async () => {
    await signIn('codex default', C)
    readings[C] = [five(10)]
    await stopped('one')
    expect(choices.at('one')).toMatchObject({ codex: false, state: { show: 'choice' } })
    await defaultLimited()
    readings[C] = [five(100)]
    await again()
    expect(choices.at('one')).toMatchObject({ codex: false, state: { show: 'none' } })
    now += MINUTE
    readings[C] = [five(1)]
    await again()
    expect(choices.at('one')).toMatchObject({ codex: true, state: { show: 'none' } })
  })

  it('a Codex agent is offered no Codex', async () => {
    await signIn('codex default', C); await signIn('codex work', B)
    readings = { [C]: [five(10)], [B]: [five(100)] }
    await stopped('one', { engine: 'codex' }, { engine: 'codex', claudeHome: null, codexHome: join(home, '.codex') })
    expect(choices.at('one')).toMatchObject({ codex: false, state: { show: 'none', from: idOf('codex default') } })
    expect(allLimited).toEqual(['codex'])
  })

  it('the first of them to reset is offered then', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await defaultLimited()
    await stopped('one')
    now = NOW + 2 * HOUR
    vi.advanceTimersByTime(2 * HOUR)
    await settled()
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
  })

  it('who is signed in to one can\'t be told: not that all are at their limit, only that it stopped at its own', async () => {
    people.default = new Error('no answer')
    await stopped('one')
    expect(state('one')).toEqual({ show: 'choice', stop: `one-${now}`, from: idOf('a'), resetsAt: NOW + 3 * HOUR })
    expect(allLimited).toEqual([])
    expect(cooldowns()).toEqual([[A, 'five_hour']])
    people.default = signedIn(D)
    await again()
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
    // The next ask fails: what is offered stays.
    people.default = { state: 'unknown' }
    await again()
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
  })

  it('one that can\'t be told, known to be at its limit: none', async () => {
    await defaultLimited()
    people.default = { state: 'unknown' }
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none', to: idOf('a'), resetsAt: NOW + 3 * HOUR })
  })
})

describe('the person\'s order and the Pause (#5904)', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A); await signIn('b', B) })
  const pause = (key: string, engine: AccountEngine = 'claude') => store.pause(engine, key, true)

  it('the row offers the one after the agent\'s own, not the one with a fresh reading', async () => {
    readings = { [D]: [five(10)] }
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('b') })
  })

  it('the row offers the one later in order whose week resets soonest', async () => {
    const week = (resetsAt: number): UsageWindow => ({ window: 'seven_day', usedPercent: 10, resetsAt, at: now })
    readings = { [D]: [five(10), week(NOW + DAY)], [B]: [five(10), week(NOW + 4 * DAY)] }
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
  })

  it('the row skips one with 1% left', async () => {
    readings = { [B]: [five(99)] }
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
  })

  it('a paused account is not offered', async () => {
    readings = { [B]: [five(10)] }
    await pause(B)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
  })

  it('nor offered to sign in to, in a folder here or on another computer', async () => {
    await store.cool([cooling(D)], now)
    people.b = { state: 'out' }
    await pause(B)
    await elsewhere(C, 100)
    await pause(C)
    await stopped('one')
    expect(choices.at('one')).not.toHaveProperty('elsewhere')
    expect(state('one')).toMatchObject({ show: 'none', paused: true })
    await again()
    expect(allLimited).toEqual([])
  })

  it('nor waited on as one that may have room', async () => {
    await store.cool([cooling(D)], now)
    people.b = { state: 'unknown' }
    await pause(B)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none', paused: true })
    await again()
    expect(allLimited).toEqual([])
  })

  it('with only paused ones left: none with paused: true and its own reset, and allLimited is not called', async () => {
    await pause(D); await pause(B)
    await stopped('one')
    expect(state('one')).toEqual({ show: 'none', stop: `one-${now}`, from: idOf('a'), resetsAt: NOW + 3 * HOUR, paused: true })
    await again()
    expect(allLimited).toEqual([])
  })

  it('names its own reset, not that of another at its limit that comes first: the line says the paused ones are the others', async () => {
    await store.cool([cooling(D, { until: NOW + 2 * HOUR })], now)
    readings = { [B]: [five(10)] }
    await pause(B)
    await stopped('one')
    expect(state('one')).toEqual({ show: 'none', stop: `one-${now}`, from: idOf('a'), resetsAt: NOW + 3 * HOUR, paused: true })
  })

  it('names no reset where its stop names none', async () => {
    await pause(D); await pause(B)
    await stopped('one', { resetsAt: null })
    expect(state('one')).toEqual({ show: 'none', stop: `one-${now}`, from: idOf('a'), paused: true })
  })

  it('Codex has room leaves out a paused Codex account', async () => {
    await store.cool([cooling(D), cooling(B)], now)
    await signIn('codex default', C)
    readings[C] = [five(10)]
    await pause(C, 'codex')
    await stopped('one')
    expect(choices.at('one')).toMatchObject({ codex: false, state: { show: 'none' } })
  })

  it('Codex has room by any free account, not only the first', async () => {
    await store.cool([cooling(D), cooling(B)], now)
    await signIn('codex default', C); await signIn('codex work', E)
    readings[E] = [five(10)]
    await stopped('one')
    expect(choices.at('one')).toMatchObject({ codex: true, state: { show: 'none' } })
  })

  it('pausing the offered account offers the next one at again()', async () => {
    readings = { [B]: [five(10)] }
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('b') })
    await pause(B)
    await again()
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('default') })
  })
})

describe('an account that is not signed in here', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A); await store.cool([cooling(D)], now) })

  it('in a folder here: its sign-in, and the switch once the person has signed in', async () => {
    await signIn('b', B)
    people.b = { state: 'out' }
    await stopped('one')
    expect(choices.at('one')).toMatchObject({ state: { show: 'choice', why: 'signed_out', from: idOf('a'), to: idOf('b'), resetsAt: NOW + 3 * HOUR } })
    expect(allLimited).toEqual([])
    await signIn('b', B)
    await again()
    expect(state('one')).toEqual({ show: 'choice', stop: expect.any(String), from: idOf('a'), to: idOf('b'), resetsAt: NOW + 3 * HOUR })
  })

  it('on another computer alone: by its key, which is not in what a guest may see', async () => {
    await elsewhere(C, 200); await elsewhere(B, 100)
    await stopped('one')
    expect(choices.at('one')).toMatchObject({ elsewhere: B, state: { show: 'choice', why: 'signed_out', from: idOf('a') } })
    expect(state('one')).not.toHaveProperty('to')
    expect(JSON.stringify(state('one'))).not.toContain(B)
  })

  it('a folder that nobody has ever signed in to, as a cancelled sign-in leaves one, is as if it weren\'t there', async () => {
    await signIn('b', null)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none', to: idOf('default') })
    expect(allLimited).toEqual(['claude'])
    await elsewhere(C, 100)
    await again()
    expect(choices.at('one')).toMatchObject({ elsewhere: C, state: { show: 'choice', why: 'signed_out', from: idOf('a') } })
    expect(state('one')).not.toHaveProperty('to')
  })

  it('known to be at its limit, wherever: none', async () => {
    await elsewhere(B, 100)
    await store.cool([cooling(B)], now)
    await signIn('c', C)
    people.c = { state: 'out' }
    await store.cool([cooling(C)], now)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none' })
  })

  it('System default signed out is no account the person added: none', async () => {
    people.default = { state: 'out' }
    // Its limit is over, so that isn't what leaves it out.
    now = NOW + 2 * HOUR
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none' })
  })

  it('the agent\'s own account on another computer, and one never added anywhere, are none to sign in to', async () => {
    await elsewhere(A, 100); await elsewhere(B, 100, false)
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'none' })
  })

  it('another account here that is free goes before it', async () => {
    await elsewhere(B, 1)
    await signIn('c', C)
    await stopped('one')
    expect(state('one')).toEqual({ show: 'choice', stop: expect.any(String), from: idOf('a'), to: idOf('c'), resetsAt: NOW + 3 * HOUR })
  })

  describe('whose name is the one of another account here', () => {
    beforeEach(async () => { await store.rename(idOf('a'), 'Work') })

    it('is not offered: none, with Codex where it has room', async () => {
      await signIn('b', B); await signIn('codex default', C)
      await store.cool([cooling(B, { window: 'seven_day', until: NOW + 2 * DAY })], now)
      readings[C] = [five(10)]
      await elsewhere(E, 100, 'Work')
      await stopped('one')
      expect(choices.at('one')).toMatchObject({ codex: true, state: { show: 'none', to: idOf('default') } })
      expect(choices.at('one')).not.toHaveProperty('elsewhere')
      expect(allLimited).toEqual(['claude'])
    })

    it('leaves the next one whose name is free, and is offered itself once one of the two is renamed', async () => {
      await elsewhere(B, 100, 'Work'); await elsewhere(C, 200, 'Lab')
      await stopped('one')
      expect(choices.at('one')).toMatchObject({ elsewhere: C, state: { why: 'signed_out' } })
      await store.rename(idOf('a'), 'Home')
      await again()
      expect(choices.at('one')).toMatchObject({ elsewhere: B, state: { why: 'signed_out' } })
    })

    it('is not offered where the one here shows its number or is System default, nor where it is signed out', async () => {
      await store.rename(idOf('a'), null)
      await signIn('b', B)
      await store.rename(idOf('b'), 'Lab')
      people.b = { state: 'out' }
      await store.cool([cooling(B)], now)
      await elsewhere(C, 100, 'Account 1'); await elsewhere(E, 200, 'System default'); await elsewhere('f'.repeat(16), 300, 'Lab')
      await stopped('one')
      expect(state('one')).toMatchObject({ show: 'none' })
    })

    it('is offered where that one was removed, is of the other engine or is a folder nobody has signed in to', async () => {
      await signIn('b', B); await signIn('c', null); await signIn('codex work', C)
      for (const name of ['b', 'c', 'codex work']) await store.rename(idOf(name), 'Lab')
      await store.remove(idOf('b'))
      await elsewhere(E, 100, 'Lab')
      await stopped('one')
      expect(choices.at('one')).toMatchObject({ elsewhere: E, state: { why: 'signed_out' } })
    })

    it('is offered where that one is the same account, signed out: System default', async () => {
      await elsewhere(B, 100, 'Lab')
      await signIn('default', B)
      people.default = { state: 'out' }
      await stopped('one')
      expect(choices.at('one')).toMatchObject({ elsewhere: B, state: { why: 'signed_out' } })
    })
  })
})

describe('a choice is gone', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A) })

  it('by Wait, which asks nothing of the engine, and the same stop makes none again, after a restart neither', async () => {
    await stopped('one')
    const id = choices.at('one')!.stop.id
    running = new Error('asked'); people = { default: new Error('asked'), a: new Error('asked') }
    expect(choices.wait('one', 'another')).toBe(false)
    expect(choices.wait('one', id)).toBe(true)
    expect(choices.wait('one', id)).toBe(false)
    expect(choices.at('one')).toBeNull()
    expect(changed).toEqual(['one', 'one'])
    people = { default: signedIn(D), a: signedIn(A) }; running = 0
    await stopped('one')
    expect(choices.at('one')).toBeNull()
    await vi.waitFor(() => expect(store.handled(id)).toBe(true))
    store = createAccountStore(data, { now: () => now, home, env: async () => ({}) })
    choices.close()
    opened()
    await stopped('one')
    expect(choices.all()).toEqual([])
    expect(logged).toEqual([])
  })

  it('by a switch that took it, and by that of another stop not', async () => {
    await stopped('one')
    const id = choices.at('one')!.stop.id
    choices.answered('one', 'another')
    expect(choices.at('one')).not.toBeNull()
    choices.answered('one', id)
    expect(choices.at('one')).toBeNull()
    await vi.waitFor(() => expect(store.handled(id)).toBe(true))
  })

  it('by the person\'s next message, also one written just before the stop was told', async () => {
    await stopped('one')
    choices.asked('one')
    expect(choices.all()).toEqual([])
    const at = now
    now += 200
    choices.asked('two')
    await stopped('two', { at })
    expect(choices.all()).toEqual([])
    now += 200
    await stopped('two')
    expect(choices.all()).toHaveLength(1)
  })

  it('not by a message that came before the stop, however late it is heard, and whichever is told first', async () => {
    const at = now
    for (const agentId of ['one', 'two', 'three']) await stopped(agentId)
    now += 5_000
    changed = []
    choices.asked('one', at + 1_000)
    await stopped('one', { at: at + 3_000 })
    await stopped('two', { at: at + 3_000 })
    choices.asked('two', at + 1_000)
    // Both lines of one millisecond.
    choices.asked('three', at + 3_000)
    await stopped('three', { at: at + 3_000 })
    choices.asked('three', at + 3_000)
    expect(choices.all().map(({ agentId, stop }) => [agentId, stop.at - at])).toEqual([['one', 3_000], ['two', 3_000], ['three', 3_000]])
    expect(changed).toEqual(['one', 'one', 'two', 'two', 'three', 'three'])
  })

  it('by a message heard minutes late, also where the stop before it is told after that', async () => {
    const at = now
    await stopped('one')
    now += 5 * MINUTE
    for (const agentId of ['one', 'two']) {
      choices.asked(agentId, at + 1_000)
      await stopped(agentId, { at })
    }
    expect(choices.all()).toEqual([])
  })

  it('by a message from ahead of the clock, which was set back since: a stop from before it was heard stays away, and a later one does not', async () => {
    const at = now
    await stopped('one')
    now += 200
    choices.asked('one', at + HOUR)
    await stopped('one', { at: at + 100 })
    expect(choices.all()).toEqual([])
    now += 200
    await stopped('one')
    expect(choices.at('one')?.stop.at).toBe(now)
  })

  it('by a message while it is being made', async () => {
    let go = (): void => {}
    hold = { name: 'a', until: new Promise((resolve) => { go = resolve }) }
    const made = stopped('one')
    choices.asked('one')
    go()
    await made
    expect(choices.all()).toEqual([])
    expect(changed).toEqual([])
    expect(cooldowns()).toEqual([[A, 'five_hour']])
  })

  it('by a later turn that ended in no stop of an account', async () => {
    await stopped('one')
    now += MINUTE
    await choices.stopped({ ...found('one'), stop: null }, row('one'))
    expect(choices.all()).toEqual([])
  })

  it('not by a restart: one nobody answered is made again from the transcript', async () => {
    await stopped('one')
    const before = choices.at('one')
    choices.close()
    store = createAccountStore(data, { now: () => now, home, env: async () => ({}) })
    opened()
    await choices.stopped(found('one'), row('one'))
    expect(choices.at('one')).toEqual(before)
  })

  it('at the reset, by one timer for the first, which keeps no process up; without a choice there is none', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await stopped('one', { resetsAt: NOW + 3 * HOUR })
    await stopped('two', { resetsAt: NOW + HOUR })
    expect(vi.getTimerCount()).toBe(1)
    expect((timers.mock.results.at(-1)!.value as NodeJS.Timeout).hasRef()).toBe(false)
    now = NOW + HOUR
    vi.advanceTimersByTime(HOUR)
    expect(changed).toEqual(['one', 'two', 'two'])
    expect(vi.getTimerCount()).toBe(1)
    now = NOW + 3 * HOUR
    vi.advanceTimersByTime(2 * HOUR)
    expect(changed).toEqual(['one', 'two', 'two', 'one'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a reset further ahead than a timer can run is not taken for now', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    await stopped('one', { window: 'seven_day', resetsAt: NOW + 30 * DAY })
    expect(timers.mock.lastCall![1]).toBeLessThan(2 ** 31)
    vi.advanceTimersByTime(HOUR)
    expect(changed).toEqual(['one'])
    now = NOW + 25 * DAY
    vi.advanceTimersByTime(25 * DAY)
    expect(vi.getTimerCount()).toBe(1)
    expect(choices.all()).toHaveLength(1)
  })

  it.each([
    ['at', () => choices.at('one')],
    ['all', () => choices.all()[0] ?? null],
    ['wait', () => choices.wait('one', `one-${NOW + 1}`) || null],
  ])('at the first call after the computer slept past it: %s', async (_what, call) => {
    await stopped('one', { id: `one-${NOW + 1}` })
    now = NOW + 4 * HOUR
    expect(call()).toBeNull()
    expect(changed).toEqual(['one', 'one'])
  })

  it('close leaves no choice and no timer, and nothing under way is told', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await stopped('one')
    now += MINUTE
    const made = stopped('two')
    choices.close()
    await made
    expect(cooled).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(choices.all()).toEqual([])
    expect(changed).toEqual(['one'])
  })
})

describe('at once for one agent', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A) })

  it('two stops: both limits, and the later one\'s choice, whichever is told first', async () => {
    const weekly = { window: 'seven_day', resetsAt: NOW + 4 * DAY, at: now + 1000 } as const
    now += 1000
    for (const [agentId, order] of [['one', [{ at: now - 1000 }, weekly]], ['two', [weekly, { at: now - 1000 }]]] as const) {
      await Promise.all(order.map((each) => stopped(agentId, each)))
      expect(choices.at(agentId)?.stop).toMatchObject({ window: 'seven_day', at: now })
    }
    expect(cooldowns().sort()).toEqual([[A, 'five_hour'], [A, 'seven_day']])
    expect(changed).toEqual(['one', 'two'])
  })

  it('a stop and the Wait of the one before: the later stop\'s choice', async () => {
    await stopped('one')
    const { id } = choices.at('one')!.stop
    now += MINUTE
    const made = stopped('one')
    expect(choices.wait('one', id)).toBe(false)
    await made
    expect(choices.at('one')?.stop.at).toBe(now)
  })

  it('a Wait, then a later stop', async () => {
    await stopped('one')
    expect(choices.wait('one', choices.at('one')!.stop.id)).toBe(true)
    now += 1
    await stopped('one')
    expect(choices.at('one')?.stop.at).toBe(now)
  })

  it.each<[string, (id: string) => unknown]>([
    ['Wait', (id) => choices.wait('one', id)],
    ['switch', (id) => choices.answered('one', id)],
  ])('a later stop that is told after the %s of the one before', async (_what, answer) => {
    const at = now
    await stopped('one')
    now += 5_000
    answer(choices.at('one')!.stop.id)
    await stopped('one', { at })
    expect(choices.all()).toEqual([])
    await stopped('one', { at: at + 3_000 })
    expect(choices.at('one')?.stop.at).toBe(at + 3_000)
  })
})

describe('something given fails: one line by its kind, and the choices go on', () => {
  beforeEach(async () => { await signIn('default', D); await signIn('a', A); await signIn('b', B) })
  const failure = () => Object.assign(new Error('ada@example.invalid'), { code: 'EIO' })

  it('the identity of others, and the readings', async () => {
    people.default = failure(); readings = { [B]: failure() }
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('b') })
    expect(logged).toEqual(['[accounts] identity not read · EIO', '[accounts] usage not read · EIO'])
  })

  it('the background commands', async () => {
    running = failure()
    await stopped('one')
    expect(state('one')).toEqual({ show: 'choice', stop: expect.any(String), from: idOf('a'), to: idOf('b'), resetsAt: NOW + 3 * HOUR })
    expect(logged).toEqual(['[accounts] commands not counted · EIO'])
  })

  it('whose the folders are, and the environment', async () => {
    opened({ keys: () => { throw failure() } })
    await stopped('one')
    opened({ env: async () => { throw failure() } })
    await stopped('one', {}, { claudeHome: null, transcriptPath: join(home, '.claude', 'projects', 'p', 'one.jsonl') })
    expect(choices.all()).toEqual([])
    expect(store.held(now)).toEqual([])
    expect(logged).toEqual(['[accounts] keys not read · EIO', '[accounts] account not found · EIO'])
  })

  it('the store, which still has the end of an earlier limit', async () => {
    await store.cool([cooling(A, { until: NOW + 3 * HOUR, ended: now })], now)
    now += MINUTE
    for (const name of ['look', 'cool', 'handle'] as const) vi.spyOn(store, name).mockRejectedValue(failure())
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice', to: idOf('b') })
    expect(logged).toEqual(['[accounts] folders not looked at · EIO', '[accounts] limit not kept · EIO'])
    expect(choices.wait('one', choices.at('one')!.stop.id)).toBe(true)
    await vi.waitFor(() => expect(logged.filter((line) => line.startsWith('[accounts] answer not kept'))).toHaveLength(1))
    expect(choices.at('one')).toBeNull()
  })

  it('who is told', async () => {
    opened({ changed: () => { throw failure() }, cooled: (async () => { throw failure() }) as () => void })
    await stopped('one')
    expect(state('one')).toMatchObject({ show: 'choice' })
    await vi.waitFor(() => expect(logged).toEqual(Array(2).fill('[accounts] choice not told · EIO')))
  })

  it('and no line holds an email, a key or a folder', async () => {
    people.default = failure(); running = failure()
    await stopped('one')
    expect(logged.length).toBeGreaterThan(0)
    for (const each of ['example', A, B, D, home]) expect(logged.join('\n')).not.toContain(each)
  })
})

it('many readings at once ask who is signed in a few times, not once for each', async () => {
  await signIn('default', D); await signIn('a', A)
  let asks = 0
  opened({ identity: async (its) => { asks++; return given(people[nameOf(its)]) } })
  for (let i = 0; i < 20; i++) await stopped(`agent-${i}`)
  asks = 0
  for (let i = 0; i < 32; i++) choices.again()
  await settled()
  expect(asks).toBeLessThanOrEqual(4)
})
