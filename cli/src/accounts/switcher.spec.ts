import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import type { SessionFiles } from './copy.js'
import { createAccountStore, type AccountStore } from './store.js'
import { createSwitcher, type Look, type Restarted, type SwitchDeps } from './switcher.js'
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
  queued: async () => { did.calls.push('queued'); return false },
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
  await store.look()
  const real = store
  const deps: SwitchDeps = {
    store: { ...real, saveSwitch: async (record) => {
      did.calls.push(`saved ${record.step}${record.said ? ' said' : ''}`)
      const fails = unsaved.get(record.said ? 'said' : record.step)
      if (fails) throw fails
      saved.push(record)
      return real.saveSwitch(record)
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
type Want = Parameters<typeof switcher.ask>[0]
const ask = (over: Partial<Want> = {}): ReturnType<typeof switcher.ask> =>
  switcher.ask({ row: rowOf(), stop: stopOf(), to: null, by: 'tap', mayEnd: false, ...over })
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
  agents = new Map(); heard = new Set(); restarts = []; said = []; instead = []; saying = []; logged = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  // The disk keeps its own time: no test waits for the clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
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
      expect(await switched({ row, stop: stopOf(row.agentId), by })).toBe('done')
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
