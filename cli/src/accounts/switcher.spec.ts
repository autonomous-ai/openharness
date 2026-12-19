import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import type { SessionFiles } from './copy.js'
import { createAccountStore, type AccountStore } from './store.js'
import { accountOf, createSwitcher, type Look, type Restarted, type SwitchDeps } from './switcher.js'
import type { Account, AccountEngine, Identity, Stop, SwitchBy, SwitchRecord, UsageWindow } from './types.js'

/** All that was done, in its order; and what happens before a copy and before the setup is brought, which can fail it. */
const did = vi.hoisted(() => ({
  calls: [] as string[], copying: (_files: unknown): unknown => undefined, preparing: (): unknown => undefined,
}))
vi.mock('./copy.js', async (real) => {
  const actual = await real<typeof import('./copy.js')>()
  return { ...actual, copySession: async (files: SessionFiles) => {
    did.calls.push('copy')
    return await did.copying(files) ?? actual.copySession(files)
  } }
})
vi.mock('./setup.js', async (real) => {
  const actual = await real<typeof import('./setup.js')>()
  return { ...actual, prepareSetup: async (...args: Parameters<typeof actual.prepareSetup>) => {
    did.calls.push('setup')
    await did.preparing()
    return actual.prepareSetup(...args)
  } }
})

vi.mock('node:fs/promises', async (real) => {
  const fs = (await import('../testing/silentDisk.js')).withSilentDisk(await real())
  // A flush takes the time of the disk, and a switch makes a dozen.
  const open = async (...args: Parameters<typeof fs.open>) => Object.assign(await fs.open(...args), { sync: async () => {} })
  return { ...fs, open }
})

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const NOW = 1_790_000_000_000
const MACHINE = 'machine-1'
const MESSAGE = 'Continue where you left off. Use the same models as before, subagents too.'
const OPUS = 'claude-opus-5-5'
/** An account's key, by its folder's name. */
const keyOf = (name: string): string => Buffer.from(name.padEnd(8, '-')).toString('hex').slice(0, 16)
const idOf = (n: number): string => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
const failure = (code: string): Error => Object.assign(new Error(`${code}: a folder's name`), { code })

let root = '', home = '', data = '', now = NOW
let logged: string[]
let store: AccountStore
let switcher: ReturnType<typeof createSwitcher>
/** What each account's folder answers, by name: who is signed in, and the usage read afresh. */
let signedIn: Map<string, Identity | Error>
let usage: Map<string, (() => Promise<UsageWindow[] | null>) | undefined>
/** The last readings, by key, and the limits other computers were told of. */
let readings: Map<string, UsageWindow[]>
let told: string[]
let changed: string[]
let ends: [AccountEngine, SwitchBy, string][]
/** Each record as it was saved. One whose step is in [unsaved] isn't: that disk is full, or fails as it says. */
let saved: SwitchRecord[]
let unsaved: Map<string, Error>
/** The agents there are, as the core has them, and what each does. */
let agents: Map<string, { row: AgentView; doing: Look }>
let heard: Set<() => void>
let watching = 0
let restarts: Parameters<SwitchDeps['door']['restart']>[0][]
let said: { agentId: string; text: string; inputId: string }[]
/** What the core does in place of the restart that was asked, and of the message, the first time, the second time… */
let instead: ((ask: Parameters<SwitchDeps['door']['restart']>[0], as: () => Promise<Restarted>) => Promise<Restarted>)[]
/** Whether a message of the person's waits for the new engine. */
let held: boolean | Error
let saying: ((agentId: string) => Promise<'taken' | 'rejected' | 'unsure'>)[]

const IDLE: Look = { state: 'idle', dialog: null, commands: 0 }
const WORKING: Look = { state: 'working', dialog: null, commands: 0 }

/** The folder of an account, by its name. */
const folder = (name: string, engine: AccountEngine = 'claude'): string =>
  join(home, name === 'default' ? (engine === 'codex' ? '.codex' : '.claude') : name)
const nameOf = (account: Account): string => account.home === null ? 'default' : basename(account.home)
const account = (name: string, engine: AccountEngine = 'claude'): Account =>
  store.list(engine).find((each) => nameOf(each) === name)!
const id = (name: string, engine: AccountEngine = 'claude'): string =>
  name === 'default' ? profileId(MACHINE, engine, 'default') : account(name, engine).id
const named = (accountId: string): string =>
  (['claude', 'codex'] as const).flatMap((engine) => store.list(engine)).find((each) => each.id === accountId)!.home?.split('/').at(-1) ?? 'default'

const window = (usedPercent: number, over: Partial<UsageWindow> = {}): UsageWindow =>
  ({ window: 'five_hour', usedPercent, resetsAt: NOW + 2 * HOUR, at: now, ...over })

/** One line of a Claude Code conversation. */
const line = (type: string, text: string, at: number, over: object = {}): string => `${JSON.stringify({
  type, uuid: `line-${at}`, isSidechain: false, timestamp: new Date(at).toISOString(), message: { role: type, content: [{ type: 'text', text }] }, ...over,
})}\n`
const asked = (text: string, at: number): string => line('user', text, at, { message: { role: 'user', content: text }, origin: { kind: 'human' } })
/** Its last turn, ended by the five-hour limit [at]. */
const limited = (at: number): string => `${asked('go on', at - 1)}${line('assistant', "You've hit your 5-hour limit", at, {
  isApiErrorMessage: true, apiError: 'usage_limit_reached', apiErrorParams: { rate_limit_info: { rateLimitType: 'five_hour', resetsAt: (NOW + HOUR) / 1000 } },
  message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: "You've hit your 5-hour limit" }] },
})}`

const CODEX_ID = '01a20001-1111-7222-8333-444455556666'
/** A Codex conversation whose last turn ended [at] in that error, or in none. */
const codexTurn = (at: number, error?: string): string => [
  { type: 'session_meta', payload: { id: CODEX_ID, cwd: '/work/app' } },
  { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
  { type: 'event_msg', payload: { type: 'user_message', message: 'go on' } },
  { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', ...(error ? { error: { message: error === 'usage_limit_exceeded' ? "You've hit your usage limit." : 'It went wrong.', codex_error_info: error } } : {}) } },
].map((each) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), ...each })}\n`).join('')

/** An agent under the account of [on], at its limit since a minute ago unless [lines] says what its conversation is. */
function agent(agentId = 'agent-1', { on = 'default', n = 1, lines = limited(NOW - MINUTE) }: { on?: string; n?: number; lines?: string } = {}): AgentView {
  const transcriptPath = join(folder(on), 'projects', '-work-app', `${idOf(n)}.jsonl`)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  writeFileSync(transcriptPath, `${asked('first', NOW - HOUR)}${line('assistant', 'an answer', NOW - HOUR + 1)}${lines}`)
  const row = {
    agentId, engine: 'claude', sessionId: idOf(n), transcriptPath, claudeHome: on === 'default' ? null : folder(on), codexHome: null,
    model: OPUS, registeredAt: 1, active: true, launch: { state: 'ready' },
  } as unknown as AgentView
  agents.set(agentId, { row, doing: IDLE })
  return row
}
/** A Codex agent at its limit, with an account `b` beside System default. Where its conversation is below each. */
async function codex(): Promise<string> {
  await start()
  mkdirSync(folder('b'))
  linkCodexProfile(folder('b'))
  await open()
  for (const name of ['default', 'b']) signedIn.set(name, { state: 'in', key: keyOf(name), email: null, organization: null, plan: null })
  const path = `sessions/2026/12/19/rollout-2026-12-19T10-00-00-${CODEX_ID}.jsonl`, transcriptPath = join(folder('default', 'codex'), path)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  writeFileSync(transcriptPath, codexTurn(NOW - MINUTE, 'usage_limit_exceeded'))
  agents.set('agent-1', { doing: IDLE, row: {
    agentId: 'agent-1', engine: 'codex', sessionId: CODEX_ID, transcriptPath, claudeHome: null, codexHome: null, model: 'gpt-5.5', registeredAt: 1, active: true,
  } as unknown as AgentView })
  return path
}
const rowOf = (agentId = 'agent-1'): AgentView => agents.get(agentId)!.row
/** What an agent does from now on, as its screen shows it. */
function does(doing: Look, agentId = 'agent-1'): void {
  agents.get(agentId)!.doing = doing
  for (const wake of [...heard]) wake()
}
const write = (text: string, agentId = 'agent-1'): void => { appendFileSync(rowOf(agentId).transcriptPath!, text) }
const stopOf = (agentId = 'agent-1', at = NOW - MINUTE): Stop => ({
  id: `stop-${agentId}`, agentId, engine: 'claude', window: 'five_hour', model: null, resetsAt: NOW + HOUR, at,
})

/** The core's restart: only the conversation that was copied, of an idle agent, and only with the copy there. */
async function restartAsTheCore({ row: { agentId }, sessionId, home: into, bytes, commandsMayEnd }: Parameters<SwitchDeps['door']['restart']>[0]): Promise<Restarted> {
  const it = agents.get(agentId)
  if (!it) return { refused: 'other' }
  const { row, doing } = it
  if (doing.state !== 'idle') return { refused: doing.state === 'unknown' ? 'changed' : doing.state }
  if (doing.commands && !commandsMayEnd) return { refused: 'commands' }
  if (row.sessionId !== sessionId || statSync(row.transcriptPath!).size !== bytes) return { refused: 'changed' }
  const { engine } = row, codex = engine === 'codex'
  const was = (codex ? row.codexHome : row.claudeHome) ?? folder('default', engine as AccountEngine), to = into ?? folder('default', engine as AccountEngine)
  const transcriptPath = join(to, relative(was, row.transcriptPath!))
  if (!existsSync(transcriptPath) || statSync(transcriptPath).size !== bytes) return { refused: 'changed' }
  it.row = { ...row, transcriptPath, ...(codex ? { codexHome: to } : { claudeHome: into }) }
  it.doing = IDLE
  return { ran: 'new', sessionId }
}

const door: SwitchDeps['door'] = {
  look: async ({ agentId }) => {
    did.calls.push('look')
    return agents.get(agentId)?.doing ?? { state: 'unknown', dialog: null, commands: 0 }
  },
  settled: async ({ agentId }, signal) => {
    did.calls.push('settled')
    watching++
    try {
      for (;;) {
        const doing = agents.get(agentId)?.doing
        if (doing?.state !== 'working') return doing ?? { state: 'unknown', dialog: null, commands: 0 }
        let wake!: () => void, stop!: () => void
        try {
          await new Promise<void>((resolve, reject) => {
            wake = resolve
            stop = () => { reject(signal.reason) }
            heard.add(wake)
            signal.addEventListener('abort', stop)
          })
        } finally {
          heard.delete(wake)
          signal.removeEventListener('abort', stop)
        }
      }
    } finally { watching-- }
  },
  closeLimitMenu: async () => { did.calls.push('closeLimitMenu'); return false },
  restart: async (ask) => {
    did.calls.push('restart')
    restarts.push(ask)
    const as = () => restartAsTheCore(ask)
    return await (instead.shift() ?? as)(ask, as)
  },
  say: async (agentId, text, inputId) => {
    did.calls.push('say')
    said.push({ agentId, text, inputId })
    const answer = await saying.shift()?.(agentId) ?? 'taken'
    if (answer === 'taken') write(asked(text, now), agentId)
    return answer
  },
  queued: async () => {
    did.calls.push('queued')
    if (held instanceof Error) throw held
    return held
  },
  usage: async (engine, accountId) => {
    const account = store.list(engine).find((each) => each.id === accountId)!
    did.calls.push(`usage ${nameOf(account)}`)
    const windows = await usage.get(nameOf(account))?.() ?? null
    return windows && { key: keyOf(nameOf(account)), windows }
  },
}

const env = async (): Promise<NodeJS.ProcessEnv> => ({ HOME: home, CODEX_HOME: folder('default', 'codex') })
/** The switch as the service has it, over the store as it is on the disk. [names]: the accounts added, in their order. */
async function start(...names: string[]): Promise<void> {
  for (const name of names) {
    mkdirSync(folder(name), { recursive: true })
    linkClaudeProfile(folder(name), MACHINE)
  }
  await open()
  for (const [i, name] of ['default', ...names].entries()) {
    signedIn.set(name, { state: 'in', key: keyOf(name), email: `person${i}@example.invalid`, organization: null, plan: null })
    await store.setKey(id(name), keyOf(name))
  }
}
/** The service as it starts, over what is on the disk. */
async function open(): Promise<void> {
  store = createAccountStore(data, { machineId: MACHINE, now: () => now, home, env })
  await store.look().catch(() => {})
  const real = store
  const deps: SwitchDeps = {
    store: { ...real, saveSwitch: async (record) => {
      did.calls.push(`saved ${record.step}${record.said ? ' said' : ''}`)
      const fails = unsaved.get(record.said ? 'said' : record.step)
      if (fails) throw fails
      saved.push(record)
      return real.saveSwitch(record)
    }, handle: async (stop) => {
      const fails = unsaved.get('handle')
      if (fails) throw fails
      return real.handle(stop)
    } },
    door,
    identities: { read: async (account, fresh) => {
      if (fresh) did.calls.push(`identity ${nameOf(account)}`)
      const who = signedIn.get(nameOf(account)) ?? { state: 'out' as const }
      if (who instanceof Error) throw who
      return who
    } },
    live: async () => [...agents.values()].map(({ row }) => row),
    reading: (_, key) => readings.get(key) ?? null,
    cooled: (entries) => { told.push(...entries.map(({ key, window }) => `${key} ${window}`)) },
    dataDir: data, env, now: () => now,
    log: (text) => { logged.push(text) },
    changed: (agentId) => { changed.push(agentId) },
    ended: (...end) => { ends.push(end) },
  }
  switcher = createSwitcher(deps)
}
type SwitchWhyOf = NonNullable<Awaited<ReturnType<typeof switcher.check>>>
type Want = Parameters<typeof switcher.ask>[0]
const ask = ({ row = rowOf(), ...over }: Partial<Want> = {}): ReturnType<typeof switcher.ask> =>
  switcher.ask({ row, stop: stopOf(row.agentId), to: null, by: 'tap', mayEnd: false, ...over })
/** How a switch that was taken ends. */
const switched = async (over: Partial<Want> = {}): Promise<string> => {
  const asked = ask(over)
  if ('error' in asked) throw new Error(asked.error)
  return asked.ended
}
/** Waits until [is] so, with the disk's own time and none of the clock's. */
async function until(is: () => boolean): Promise<void> {
  for (const began = performance.now(); !is();) {
    if (performance.now() - began > 10_000) throw new Error(`never · ${did.calls.join(', ')}`)
    await new Promise((resolve) => { setImmediate(resolve) })
  }
}
/** Nothing of the agent's was closed and nothing was sent. */
const untouched = (agentId = 'agent-1', on = 'default'): void => {
  expect(restarts.filter(({ row }) => row.agentId === agentId)).toEqual([])
  expect(said.filter((each) => each.agentId === agentId)).toEqual([])
  expect(rowOf(agentId).transcriptPath).toContain(folder(on))
}
const copies = (): number => did.calls.filter((call) => call === 'copy').length

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-switch-')))
  home = join(root, 'home'); data = join(root, 'data')
  for (const path of [home, folder('default'), folder('default', 'codex')]) mkdirSync(path, { recursive: true })
  mkdirSync(data, { mode: 0o700 })
  now = NOW
  Object.assign(did, { calls: [], copying: () => undefined, preparing: () => undefined })
  signedIn = new Map(); usage = new Map(); readings = new Map(); told = []; changed = []; ends = []; saved = []; unsaved = new Map()
  agents = new Map(); heard = new Set(); watching = 0; restarts = []; said = []; instead = []; saying = []; logged = []; held = false
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  // The disk keeps its own time: no test waits for the clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  await answers()
  // Every end leaves no timer and no watch behind, and no line names an account, an agent or a folder.
  const left = { timers: vi.getTimerCount(), watching, listening: heard.size }
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const name of [root, CLAUDE_LINKED, CODEX_LINKED]) rmSync(name, { recursive: true, force: true })
  expect(left).toEqual({ timers: 0, watching: 0, listening: 0 })
  expect(logged.join('\n')).not.toMatch(/example\.invalid|agent-\d|[0-9a-f]{12}|\/|a folder's name/)
})

describe('an agent at its limit', () => {
  it('goes on under the next account: each step in its order, the message once', async () => {
    await start('b')
    const row = agent(), before = readFileSync(row.transcriptPath!, 'utf8')
    const taken = ask()
    expect(taken).toEqual({ state: 'moving', ended: expect.any(Promise) })
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moving', stop: 'stop-agent-1' })
    expect(await (taken as { ended: Promise<string> }).ended).toBe('done')
    expect(did.calls).toEqual([
      'saved waiting', 'closeLimitMenu', 'settled', 'identity b', 'usage b', 'setup', 'saved copying', 'copy', 'saved restarting', 'restart',
      'look', 'saved saying', 'queued', 'saved saying said', 'say', 'settled',
    ])
    expect(restarts).toEqual([{
      row: expect.objectContaining({ agentId: 'agent-1' }), sessionId: idOf(1), home: folder('b'), bytes: Buffer.byteLength(before),
      commandsMayEnd: false, creationId: saved.find(({ step }) => step === 'restarting')!.creationId,
    }])
    expect(said).toEqual([{ agentId: 'agent-1', text: MESSAGE, inputId: expect.stringMatching(/^program:[0-9a-f-]{36}$/) }])
    expect(said[0].inputId).toBe(saved.at(-1)!.inputId)
    expect(rowOf().transcriptPath).toBe(join(folder('b'), 'projects', '-work-app', `${idOf(1)}.jsonl`))
    expect(readFileSync(rowOf().transcriptPath!, 'utf8')).toBe(before + asked(MESSAGE, now))
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', stop: 'stop-agent-1', from: id('default'), to: id('b') })
    expect(changed.length).toBeGreaterThan(1)
    expect(ends).toEqual([['claude', 'tap', 'done']])
    // The old stop came along in the copy: it counts no more. And the person has picked.
    expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1')]).toEqual([true, NOW])
    expect(store.switches(now)).toEqual([])
  })

  it('is no pick of the person\'s when an agent or the setting asked', async () => {
    await start('b')
    for (const [i, by] of (['agent', 'auto'] as const).entries()) {
      const row = agent(`agent-${i}`, { n: i + 1 })
      expect(await switched({ row, by })).toBe('done')
      expect([store.handled(`stop-${row.agentId}`), store.pickedAt('claude', row.agentId)]).toEqual([true, 0])
    }
  })

  it('moves with no message when it stands at no limit', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    expect(await switched({ stop: null, by: 'auto' })).toBe('done')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('b') })
  })

  it.each<[string, Look, object]>([
    ['unsent text', { state: 'draft', dialog: null, commands: 0 }, { why: 'draft' }],
    ['background commands', { state: 'idle', dialog: null, commands: 2 }, { why: 'commands', commands: 2 }],
    ['a question', { state: 'asks', dialog: 'permission', commands: 0 }, { why: 'busy' }],
    ['a screen that can\'t be read', { state: 'unknown', dialog: null, commands: 0 }, { why: 'busy' }],
  ])('with %s is left as it is, and the row says why', async (_, doing, why) => {
    await start('b')
    agent()
    does(doing)
    expect(await switched()).toBe('refused')
    untouched()
    expect(did.calls).toEqual(['saved waiting', 'closeLimitMenu', 'settled'])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: 'stop-agent-1', from: id('default'), ...why })
    // The choice stays: nobody answered that stop, and nobody picked.
    expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1'), store.switches(now)]).toEqual([false, 0, []])
    expect(ends).toEqual([['claude', 'tap', 'refused']])
  })

  it('with background commands goes once the person said that they may end', async () => {
    await start('b')
    agent()
    does({ state: 'idle', dialog: null, commands: 2 })
    expect(await switched({ mayEnd: true })).toBe('done')
    expect(restarts).toMatchObject([{ commandsMayEnd: true }])
  })

  it('still at work 30 s later is busy, and nobody watches it any more', async () => {
    await start('b')
    agent()
    does(WORKING)
    const ended = switched()
    await until(() => watching === 1)
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(await ended).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'busy' })
  })

  it.each([
    ['waiting', 'ENOSPC', 'refused', 'disk'], ['copying', 'EDQUOT', 'refused', 'disk'], ['restarting', 'ENOSPC', 'refused', 'disk'],
    ['waiting', 'EIO', 'went_back', 'went_back'], ['restarting', 'EIO', 'went_back', 'went_back'],
  ])('ends before %s when that can\'t be saved (%s), with nothing closed', async (step, code, end, why) => {
    await start('b')
    agent()
    unsaved.set(step, failure(code))
    expect(await switched()).toBe(end)
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why })
    expect(logged.filter((text) => text.includes(code))).toHaveLength(1)
  })
})

describe('the account it goes to', () => {
  const reset = NOW + 3 * HOUR
  /** Who takes the agent, and who `next` said would just before. */
  async function taken(): Promise<string | null> {
    const next = await switcher.next('claude', { key: keyOf('default'), model: OPUS })
    expect([saved, store.cooldowns(now).length, told]).toEqual([[], 0, []])
    const end = await switched()
    expect(end).toBe(next.to ? 'done' : 'no_account')
    const to = next.to && nameOf(next.to)
    if (to) expect(rowOf().transcriptPath).toContain(folder(to))
    else {
      untouched()
      expect(copies()).toBe(0)
      expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1')]).toEqual([false, 0])
    }
    return to
  }

  it.each<[string, Identity | Error]>([
    ['signed out', { state: 'out' }], ['gone', { state: 'missing' }], ['on a key', { state: 'apiKey' }],
    ['in a folder that doesn\'t answer', { state: 'unknown' }], ['one that can\'t be asked', failure('EIO')],
    ['the same account', { state: 'in', key: keyOf('default'), email: null, organization: null, plan: null }],
  ])('is the next one when the first is %s', async (_, who) => {
    await start('b', 'c')
    agent()
    signedIn.set('b', who)
    expect(await taken()).toBe('c')
    expect(existsSync(join(folder('b'), 'projects'))).toBe(false)
  })

  it('is none when each other is signed out, and the row says when the first limit ends', async () => {
    await start('b')
    agent()
    await store.cool([{ engine: 'claude', key: keyOf('default'), window: 'five_hour', until: reset, hitAt: NOW }], now)
    signedIn.set('b', { state: 'out' })
    expect(await switched()).toBe('no_account')
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'none', stop: 'stop-agent-1', from: id('default'), resetsAt: reset })
    expect(ends).toEqual([['claude', 'tap', 'no_account']])
  })

  it.each<[string, Partial<UsageWindow>]>([
    ['five-hour', {}], ['weekly', { window: 'seven_day' }], ['the week of the agent\'s model', { window: 'model', model: 'Opus' }],
  ])('at its limit by its fresh reading (%s), though the last one showed room, takes nothing and cools down', async (_, which) => {
    await start('b', 'c')
    agent()
    readings.set(keyOf('b'), [window(40, which)])
    now += 1
    usage.set('b', async () => [window(100, { ...which, resetsAt: reset })])
    expect(await taken()).toBe('c')
    expect(existsSync(join(folder('b'), 'projects'))).toBe(false)
    expect(store.cooldowns(now)).toEqual([{ engine: 'claude', key: keyOf('b'), window: 'five_hour', ...which, until: reset, hitAt: now }])
    expect(told).toEqual([`${keyOf('b')} ${which.window ?? 'five_hour'}`])
  })

  it('is none when the only other one is spent by its fresh reading: nothing is closed, the first reset is named', async () => {
    await start('b')
    agent()
    usage.set('b', async () => [window(100, { resetsAt: reset })])
    expect(await taken()).toBeNull()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'none', resetsAt: reset })
  })

  it('may have spent another model\'s week', async () => {
    await start('b')
    agent()
    usage.set('b', async () => [window(20), window(100, { window: 'model', model: 'Sonnet' })])
    expect(await taken()).toBe('b')
  })

  it('is judged for the model the agent\'s last turn ran, whatever its row says', async () => {
    await start('b', 'c')
    const row = agent('agent-1', { lines: line('assistant', 'more', NOW - HOUR + 2, { message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'more' }] } }) })
    write(limited(NOW - MINUTE).replace('\n', `\n${JSON.stringify({ type: 'api-request', params: { model: 'claude-sonnet-5-5' } })}\n`))
    usage.set('b', async () => [window(20), window(100, { window: 'model', model: 'Sonnet' })])
    expect(row.model).toBe(OPUS)
    expect(await switched()).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('c'))
  })

  it.each<[string, () => Promise<UsageWindow[] | null>]>([
    ['no answer in 5 s', () => new Promise(() => {})], ['an error', async () => { throw failure('DISCONNECTED') }], ['no report yet', async () => null],
  ])('is as its last reading has it, with %s to the fresh one', async (what, read) => {
    await start('b', 'c')
    agent()
    readings.set(keyOf('b'), [window(40)])
    readings.set(keyOf('c'), [window(100, { resetsAt: reset })])
    usage.set('b', read)
    const ended = switched()
    if (what.startsWith('no answer')) {
      await until(() => did.calls.includes('usage b'))
      await vi.advanceTimersByTimeAsync(5 * SECOND)
    }
    expect(await ended).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('b'))
  })

  it('is not judged by a reading of whoever was signed in there before', async () => {
    await start('b')
    agent()
    signedIn.set('b', { state: 'in', key: keyOf('b2'), email: null, organization: null, plan: null })
    usage.set('b', async () => [window(100, { resetsAt: reset })])
    expect(await switched()).toBe('done')
    expect(store.cooldowns(now)).toEqual([])
  })

  it('is never System default for a list that can\'t be read', async () => {
    await start('b', 'c')
    agent('agent-1', { on: 'b' })
    rmSync(join(data, 'accounts.json'))
    mkdirSync(join(data, 'accounts.json'))
    await open()
    expect(await switched()).toBe('went_back')
    untouched('agent-1', 'b')
    await expect(switcher.next('claude', { key: keyOf('b'), model: null })).rejects.toThrow()
  })
})

describe('the account it is on', () => {
  it('is told from its folder, and from its conversation where the row names none', async () => {
    await start('b')
    const row = agent('agent-1', { on: 'b' })
    const accounts = store.list('claude'), launch = await env()
    expect(await accountOf(row, accounts, launch)).toEqual(account('b'))
    expect(await accountOf({ ...row, claudeHome: null }, accounts, launch)).toEqual(account('b'))
    expect(await accountOf({ ...row, claudeHome: folder('default') }, accounts, launch)).toEqual(account('default'))
    expect(await accountOf({ ...row, claudeHome: null, transcriptPath: null }, accounts, launch)).toBeNull()
    symlinkSync(folder('b'), join(home, 'link'), 'junction')
    expect(await accountOf({ ...row, claudeHome: join(home, 'link') }, accounts, launch)).toEqual(account('b'))
  })

  it.each(['another folder', 'a folder that is gone', 'one that doesn\'t answer'])('can\'t be told (%s): the agent stays, and nobody is asked', async (what) => {
    await start('b')
    const row = agent('agent-1', { on: 'elsewhere' })
    if (what.includes('gone')) rmSync(folder('elsewhere'), { recursive: true })
    if (what.includes('answer')) silentDisk.path = folder('elsewhere')
    const ended = switched({ row })
    if (what.includes('answer')) {
      await until(() => silentDisk.waiting.length > 0)
      await vi.advanceTimersByTimeAsync(2 * SECOND)
    }
    expect(await ended).toMatch(/refused|went_back/)
    expect(did.calls.filter((call) => /identity|usage|copy|restart|say/.test(call))).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused' })
  })

  it.each<[string, Identity]>([['doesn\'t answer', { state: 'unknown' }], ['was signed out since', { state: 'out' }]])(
    'is the last one read when its folder %s, and no folder of the same account takes it', async (_, who) => {
      await start('b', 'c')
      agent()
      signedIn.set('default', who)
      signedIn.set('b', { state: 'in', key: keyOf('default'), email: null, organization: null, plan: null })
      expect(await switched()).toBe('done')
      expect(rowOf().transcriptPath).toContain(folder('c'))
    })

  it('is nobody\'s that was ever read: the agent stays', async () => {
    await start('b')
    agent()
    await store.setKey(id('default'), null)
    signedIn.set('default', { state: 'unknown' })
    expect(await switched()).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ why: 'busy' })
  })
})

describe('an account picked by name', () => {
  const reset = NOW + 3 * HOUR
  const pick = (name: string, over: Partial<Want> = {}): Partial<Want> => ({ to: account(name), named: true, stop: null, ...over })

  it('takes an idle agent that is at no limit, with no message', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    expect(await switcher.check(rowOf(), account('c'), false)).toBeNull()
    expect(await switched(pick('c'))).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('c'))
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('c') })
  })

  it.each<[string, SwitchWhyOf, () => void | Promise<unknown>]>([
    ['signed out', { why: 'signed_out' }, () => { signedIn.set('b', { state: 'out' }) }],
    ['gone', { why: 'signed_out' }, () => { signedIn.set('b', { state: 'missing' }) }],
    ['removed since', { why: 'signed_out' }, () => store.remove(id('b'))],
    ['in a folder that doesn\'t answer', { why: 'busy' }, () => { signedIn.set('b', { state: 'unknown' }) }],
    ['one that can\'t be asked', { why: 'busy' }, () => { signedIn.set('b', failure('EIO')) }],
    ['on a key', { why: 'busy' }, () => { signedIn.set('b', { state: 'apiKey' }) }],
    ['the one it is on', { why: 'busy' }, () => { signedIn.set('b', signedIn.get('default')!) }],
    ['spent by its fresh reading', { why: 'no_room', until: reset }, () => { usage.set('b', async () => [window(100, { resetsAt: reset })]) }],
    ['cooling down', { why: 'no_room', until: reset }, () => store.cool([{ engine: 'claude', key: keyOf('b'), window: 'seven_day', until: reset, hitAt: NOW }], now)],
  ])('that is %s is refused: nothing is copied, and no other is taken', async (_, no, happens) => {
    await start('b', 'c')
    agent()
    const to = account('b')
    await happens()
    const before = [store.cooldowns(now), store.switches(now)]
    expect(await switcher.check(rowOf(), to, false)).toEqual(no)
    expect([store.cooldowns(now), store.switches(now), saved, changed]).toEqual([...before, [], []])
    expect(await switched({ to, named: true })).toBe('refused')
    untouched()
    expect(copies()).toBe(0)
    expect(switcher.state('agent-1')).toEqual({
      show: 'refused', why: no.why, stop: 'stop-agent-1', from: id('default'), to: to.id, ...(no.until ? { resetsAt: no.until } : {}),
    })
  })

  it('is asked of the agent too, with nothing changed', async () => {
    await start('b')
    const row = agent()
    const no = () => switcher.check(row, account('b'), false)
    does({ state: 'draft', dialog: null, commands: 0 })
    expect(await no()).toEqual({ why: 'draft' })
    does({ state: 'idle', dialog: null, commands: 3 })
    expect(await no()).toEqual({ why: 'commands', commands: 3 })
    expect(await switcher.check(row, account('b'), true)).toBeNull()
    does({ state: 'unknown', dialog: null, commands: 0 })
    expect(await no()).toEqual({ why: 'busy' })
    // It can wait for these to end.
    for (const state of ['working', 'asks'] as const) {
      does({ state, dialog: null, commands: 0 })
      expect(await no()).toBeNull()
    }
    does(IDLE)
    agents.set('agent-2', { row: { ...row, agentId: 'agent-2' }, doing: IDLE })
    expect(await no()).toEqual({ why: 'two_panes' })
    expect([saved, changed, restarts, did.calls.includes('closeLimitMenu')]).toEqual([[], [], [], false])
  })
})

describe('the copy and the restart', () => {
  const during = (n: number, happens: () => void) => { did.copying = () => { if (copies() === n) happens() } }

  it('is made again for what was written while it ran, after another look', async () => {
    await start('b')
    agent()
    during(1, () => { write(line('system', 'one more', NOW)) })
    expect(await switched()).toBe('done')
    expect(did.calls.filter((call) => /^(settled|copy|restart)$/.test(call))).toEqual(['settled', 'copy', 'settled', 'copy', 'restart', 'settled'])
    expect(restarts).toHaveLength(1)
    expect(readFileSync(rowOf().transcriptPath!, 'utf8')).toContain('one more')
  })

  it('is made again when the core finds the agent used since: one switch, and each try has an id of its own', async () => {
    await start('b')
    agent()
    instead = [async () => ({ refused: 'changed' })]
    expect(await switched()).toBe('done')
    expect([copies(), restarts.length, said.length]).toEqual([2, 2, 1])
    expect(new Set(restarts.map(({ creationId }) => creationId)).size).toBe(2)
    expect(saved.filter(({ step }) => step === 'restarting').map(({ creationId }) => creationId)).toEqual(restarts.map(({ creationId }) => creationId))
    expect(store.list('claude')).toHaveLength(2)
  })

  it.each<[string, SwitchWhyOf['why']]>([['changed', 'busy'], ['working', 'busy'], ['asks', 'busy'], ['draft', 'draft'], ['commands', 'commands']])(
    'refused three times (%s) is over, with nothing closed', async (answer, why) => {
      await start('b')
      agent()
      instead = Array.from({ length: 4 }, () => async () => ({ refused: answer } as Restarted))
      expect(await switched()).toBe('refused')
      expect([copies(), restarts.length, said.length]).toEqual([3, 3, 0])
      expect(rowOf().transcriptPath).toContain(folder('default'))
      expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why })
      expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1'), store.switches(now)]).toEqual([false, 0, []])
    })

  it('three copies that were each too late are over, and nothing was asked of the core', async () => {
    await start('b')
    agent()
    did.copying = () => { write(asked('again', NOW)) }
    expect(await switched()).toBe('refused')
    untouched()
    expect(copies()).toBe(3)
    expect(switcher.state('agent-1')).toMatchObject({ why: 'busy' })
  })

  it.each<[string, () => void]>([
    ['another conversation', () => { agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(9) } }],
    ['no engine, as it was closed', () => { agents.delete('agent-1') }],
  ])('with %s by then: no second copy, and the switch is over', async (_, happens) => {
    await start('b')
    agent()
    during(1, () => { write(asked('x', NOW)); happens() })
    expect(await switched()).toBe('refused')
    expect([copies(), restarts, said]).toEqual([1, [], []])
    expect([switcher.state('agent-1'), store.switches(now)]).toEqual([null, []])
  })

  it.each<[string, () => unknown, string, string]>([
    ['another copy of the conversation is there', () => ({ ok: false, why: 'other_copy' }), 'refused', 'other_copy'],
    ['the disk is full', () => ({ ok: false, why: 'disk' }), 'refused', 'disk'],
    ['the copy fails', () => ({ ok: false, why: 'failed' }), 'went_back', 'went_back'],
    ['the copy rejects', () => { throw failure('EIO') }, 'went_back', 'went_back'],
  ])('when %s, nothing is closed', async (_, copied, end, why) => {
    await start('b')
    agent()
    did.copying = copied
    expect(await switched()).toBe(end)
    untouched()
    expect(copies()).toBe(1)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: 'stop-agent-1', from: id('default'), to: id('b'), why })
  })

  it.each([['ENOSPC', 'disk'], ['OTHER_COPY', 'other_copy'], ['EIO', 'went_back']])('a setup or a list of files that fails with %s is %s', async (code, why) => {
    await start('b')
    agent()
    did.preparing = () => { throw failure(code) }
    await switched()
    untouched()
    expect([copies(), switcher.state('agent-1')?.why]).toEqual([0, why])
  })

  it('one conversation in two panes is not switched', async () => {
    await start('b')
    const row = agent()
    agents.set('agent-2', { row: { ...row, agentId: 'agent-2' }, doing: WORKING })
    expect(await switched()).toBe('refused')
    untouched()
    expect([copies(), switcher.state('agent-1')?.why]).toEqual([0, 'two_panes'])
  })

  it.each<[string, () => Promise<Restarted>]>([
    ['the old account again', async () => ({ ran: 'old', sessionId: idOf(1) })],
    ['a daemon that can\'t', async () => ({ refused: 'unsupported' })],
    ['a refusal with no name', async () => ({ refused: 'other' })],
    ['no line to the daemon', async () => { throw failure('ECONNREFUSED') }],
    ['no known end, and the row on the old account', async () => { throw failure('RESTART_UNCONFIRMED') }],
    ['no engine as last seen, and then the old one', async () => ({ ran: 'none' })],
  ])('%s: the agent went back, and is told nothing', async (_, answer) => {
    await start('b')
    agent()
    instead = [answer]
    expect(await switched()).toBe('went_back')
    expect([restarts.length, said]).toEqual([1, []])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: 'stop-agent-1', from: id('default'), to: id('b'), why: 'went_back' })
    expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1'), store.switches(now)]).toEqual([false, 0, []])
  })

  it.each<[string, Restarted | Error]>([['no known end', failure('RESTART_UNCONFIRMED')], ['no engine as last seen', { ran: 'none' }]])(
    '%s, and the row on the new account: it moved', async (_, answer) => {
      await start('b')
      agent()
      instead = [async (_, as) => {
        await as()
        if (answer instanceof Error) throw answer
        return answer
      }]
      expect(await switched()).toBe('done')
      expect(said).toHaveLength(1)
      expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', to: id('b') })
    })

  it('brings no engine back: the agent is stopped, and the row says so', async () => {
    await start('b')
    agent()
    instead = [async () => { agents.delete('agent-1'); return { ran: 'none' } }]
    expect(await switched()).toBe('went_back')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'stopped' })
  })

  it('whose end isn\'t known, with the engine still on its way, is not called over: its record stays', async () => {
    await start('b')
    agent()
    instead = [async () => {
      agents.get('agent-1')!.row = { ...rowOf(), launch: { state: 'starting', home: { home: folder('b'), transcriptPath: 'x' } } } as unknown as AgentView
      throw failure('RESTART_UNCONFIRMED')
    }]
    await switched()
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'unsure' })
    expect(store.switches(now)).toMatchObject([{ step: 'restarting', creationId: restarts[0].creationId }])
    expect(ends).toEqual([])
  })

  it.each<[string, () => void]>([
    ['in another conversation', () => { agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(7) } }],
    ['in another file of it', () => { agents.get('agent-1')!.row = { ...rowOf(), transcriptPath: join(folder('b'), 'projects', 'other', `${idOf(1)}.jsonl`) } }],
  ])('%s, the engine is sent back to the old account once', async (_, happens) => {
    await start('b')
    agent()
    const there = rowOf()
    instead = [async (_, as) => { const ran = await as(); happens(); return ran }, async () => {
      agents.get('agent-1')!.row = there
      return { ran: 'new', sessionId: idOf(1) }
    }]
    expect(await switched()).toBe('went_back')
    expect(restarts).toMatchObject([{ home: folder('b') }, { home: null, sessionId: idOf(1), bytes: restarts[0].bytes }])
    expect(restarts[1].creationId).not.toBe(restarts[0].creationId)
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'went_back' })
    expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1'), store.switches(now)]).toEqual([false, 0, []])
  })

  it('that can\'t be sent back is never said to be on the old account', async () => {
    await start('b')
    agent()
    instead = [async (_, as) => { const ran = await as(); agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(7) }; return ran }]
    expect(await switched()).toBe('went_back')
    expect(restarts).toHaveLength(2)
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'unsure' })
  })

  it('closed by the person as it came back is over, with nothing on its row', async () => {
    await start('b')
    agent()
    instead = [async (_, as) => { const ran = await as(); agents.delete('agent-1'); return ran }]
    expect(await switched()).toBe('done')
    expect([said, switcher.state('agent-1'), store.switches(now)]).toEqual([[], null, []])
  })

  it('moves a Codex agent the same way', async () => {
    const path = await codex()
    expect(await switched({ stop: { ...stopOf(), engine: 'codex' } })).toBe('done')
    expect(rowOf()).toMatchObject({ codexHome: folder('b'), transcriptPath: join(folder('b'), path) })
    expect(said).toHaveLength(1)
    expect(ends).toEqual([['codex', 'tap', 'done']])
  })
})

describe('the message', () => {
  const SCREEN: Look = { state: 'asks', dialog: 'account', commands: 0 }
  /** The core's restart, and what is so once the new engine is there. */
  const then = (happens: () => void): typeof instead[0] => async (_, as) => { const ran = await as(); happens(); return ran }

  it.each<[string, () => void]>([
    ['is at work, on what was held meanwhile', () => { instead = [then(() => { does(WORKING) })] }],
    ['has one of the person\'s waiting', () => { held = true }],
    ['was written to since the stop', () => { instead = [then(() => { write(asked('do this instead', NOW + 1)) })] }],
  ])('is not sent to an agent that %s', async (_, happens) => {
    await start('b')
    agent()
    happens()
    expect(await switched()).toBe('done')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', stop: 'stop-agent-1', from: id('default'), to: id('b') })
    expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1')]).toEqual([true, NOW])
  })

  it.each<[string, () => Promise<'rejected' | 'unsure'>]>([
    ['not known to be taken', async () => 'unsure'], ['refused', async () => 'rejected'], ['not sent, as no line opened', async () => { throw failure('ECONNREFUSED') }],
  ])('%s is never sent again, and the row says so', async (_, answer) => {
    await start('b')
    agent()
    saying = [answer]
    expect(await switched()).toBe('done')
    expect(said).toHaveLength(1)
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', why: 'unsure', to: id('b') })
    expect([saved.at(-1), store.switches(now)]).toMatchObject([{ said: true }, []])
  })

  it.each<[string, () => void]>([
    ['it can\'t be known whether one waits', () => { held = failure('DISCONNECTED') }],
    ['its record can\'t be saved', () => { unsaved.set('said', failure('ENOSPC')) }],
    ['the step before it can\'t be saved', () => { unsaved.set('saying', failure('ENOSPC')) }],
    ['the stop can\'t be marked', () => { unsaved.set('handle', failure('ENOSPC')) }],
  ])('does not leave when %s: the agent has moved all the same', async (_, happens) => {
    await start('b')
    agent()
    happens()
    expect(await switched()).toBe('done')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', why: 'unsure', to: id('b') })
    expect(logged.filter((text) => /failed/.test(text))).toHaveLength(1)
  })

  it('is followed for 5 s of work at most', async () => {
    await start('b')
    agent()
    saying = [async () => { does(WORKING); return 'taken' }]
    const ended = switched()
    await until(() => said.length === 1 && watching === 1)
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(await ended).toBe('done')
    expect(switcher.state('agent-1')).not.toHaveProperty('why')
  })

  it('is followed by nothing for Codex, which has no such screen', async () => {
    await codex()
    saying = [async () => { does(WORKING); return 'taken' }]
    expect(await switched({ stop: { ...stopOf(), engine: 'codex' } })).toBe('done')
    expect(did.calls.at(-1)).toBe('say')
  })

  it('Claude Code\'s account screen right after the restart: back to the old account, and none is sent', async () => {
    await start('b')
    const before = agent()
    instead = [then(() => { does(SCREEN) }), async ({ row }, as) => { does(IDLE); expect(row.transcriptPath).toContain(folder('b')); return as() }]
    expect(await switched()).toBe('server_refused')
    expect(said).toEqual([])
    expect(rowOf()).toMatchObject({ transcriptPath: before.transcriptPath, sessionId: before.sessionId })
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: 'stop-agent-1', from: id('default'), to: id('b') })
    expect([store.handled('stop-agent-1'), store.pickedAt('claude', 'agent-1'), store.switches(now)]).toEqual([false, 0, []])
    expect(ends).toEqual([['claude', 'tap', 'server_refused']])
  })

  it('Claude Code\'s account screen at the message: back to the old account with all that was said, and none is sent again', async () => {
    await start('b')
    const before = agent()
    saying = [async () => { does(SCREEN); return 'taken' }]
    instead = [(_, as) => as(), async (_, as) => { does(IDLE); return as() }]
    expect(await switched()).toBe('server_refused')
    expect(said).toHaveLength(1)
    expect(rowOf().transcriptPath).toBe(before.transcriptPath)
    expect(readFileSync(before.transcriptPath!, 'utf8')).toContain(MESSAGE)
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'lab_refused' })
  })

  it('an account screen the core won\'t restart behind: one try, the same words on the row, and nothing more sent', async () => {
    await start('b')
    agent()
    instead = [then(() => { does(SCREEN) })]
    expect(await switched()).toBe('server_refused')
    expect([restarts.length, said]).toEqual([2, []])
    expect(rowOf().transcriptPath).toContain(folder('b'))
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'lab_refused' })
    expect(store.switches(now)).toEqual([])
  })

  it('an account screen, and then no engine: the agent is stopped', async () => {
    await start('b')
    agent()
    instead = [then(() => { does(SCREEN) }), async () => { agents.delete('agent-1'); return { ran: 'none' } }]
    expect(await switched()).toBe('went_back')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'stopped' })
  })
})

describe('the first turn after a switch', () => {
  const stop = { ...stopOf(), engine: 'codex' as const }
  /** The turn the message began ends [with] that error, or none. */
  const turn = (with_?: string): void => {
    write(codexTurn(now + 1, with_))
    switcher.turnEnded(rowOf(), with_ !== undefined)
  }

  it('that Codex\'s server refuses is named on the row: no restart, no message, and it counts', async () => {
    await codex()
    expect(await switched({ stop })).toBe('done')
    changed = []
    turn('bad_request')
    await until(() => ends.length === 2)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: stop.id, from: id('default', 'codex'), to: id('b', 'codex') })
    expect([restarts.length, said.length, changed]).toEqual([1, 1, ['agent-1']])
    expect(ends).toEqual([['codex', 'tap', 'done'], ['codex', 'tap', 'server_refused']])
    // It stays until a turn goes well.
    turn('bad_request')
    expect(switcher.state('agent-1')).toMatchObject({ why: 'lab_refused' })
    turn()
    expect(switcher.state('agent-1')).toBeNull()
  })

  it.each([['a limit', 'usage_limit_exceeded'], ['an overload', 'server_overloaded'], ['no error', undefined]])('that ends with %s is none of that: the line goes', async (_, error) => {
    await codex()
    await switched({ stop })
    turn(error)
    await until(() => switcher.state('agent-1') === null)
    expect(ends).toHaveLength(1)
  })

  it('whose conversation can\'t be read says nothing', async () => {
    await codex()
    await switched({ stop })
    rmSync(rowOf().transcriptPath!)
    switcher.turnEnded(rowOf(), true)
    await until(() => logged.some((text) => text.includes('ENOENT')))
    expect([switcher.state('agent-1')?.show, ends.length]).toEqual(['moved', 1])
  })

  it('of Claude Code ends the line, whatever it came to', async () => {
    await start('b')
    agent()
    await switched()
    switcher.turnEnded(rowOf(), true)
    expect(switcher.state('agent-1')).toBeNull()
  })

  it('of an agent that was never switched is nothing', async () => {
    await start('b')
    agent()
    switcher.turnEnded(rowOf(), true)
    expect([switcher.state('agent-1'), changed]).toEqual([null, []])
  })
})
