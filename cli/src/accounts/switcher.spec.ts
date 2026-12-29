import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { limitMenuAnswer } from '../cable/limitMenu.js'
import { harnessRoot } from '../config/harnessHome.js'
import type { AgentView } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile } from '../lib/codexProfiles.js'
import { answers, silentDisk } from '../testing/silentDisk.js'
import { homeOf } from './choices.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import type { SessionFiles } from './copy.js'
import { createCoreDoor, type Look, type Restarted } from './coreDoor.js'
import { stopIn } from './stops.js'
import { createAccountStore, type AccountStore } from './store.js'
import { moveStoppedToDefault } from './stoppedToDefault.js'
import { createSavedHomeRequest } from '../core/agents/lifecycle.js'
import type { RegisteredSession } from '../lib/registry.js'
import { createSwitcher, LANDS_MS, type SwitchDeps } from './switcher.js'
import { LAUNCH_READ_MS } from '../lib/questionController.js'
import type { Account, AccountEngine, Identity, Stop, SwitchBy, SwitchRecord, UsageWindow } from './types.js'

/** All that was done, in its order; and what happens before each of these, which can fail it. */
const did = vi.hoisted(() => ({
  calls: [] as string[], copying: (_files: unknown): unknown => undefined, preparing: (): unknown => undefined,
  listing: (): unknown => undefined,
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
const MESSAGE = 'Continue where you left off. Use the same models as before, subagents too.'
const stopped = (list: string): string => `The switch stopped your background commands: ${list}. Start again the ones you still need.`
const MAY_HAVE_STOPPED = 'Your background commands may have stopped with the switch; start again the ones you still need.'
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
/** The accounts that are being added, by id. */
let adding: Set<string>
let told: string[]
let changed: string[]
/** How each agent's switch was told to stand as it changed, each once in a row. */
let stands: string[]
let ends: [AccountEngine, SwitchBy, string][]
/** Why each one that its row says was refused was, as it is counted once more. */
let whys: string[]
/** Whether the automatic setting is on, as the account says. */
let automaticOn: boolean
/** How often what is offered was made again, as the accounts that need a sign-in here changed. */
let remade: number
let wentBack: string[]
/** The limit menus that no form knows, as they were counted. */
let menus: number
/** Each record as it was saved. One whose step is in [unsaved] isn't: that disk is full, or fails as it says. */
let saved: SwitchRecord[]
let unsaved: Map<string, Error>
/** What happens once a record is on the disk: the process can end there. */
let dying: (step: string) => Promise<void>
/** The agents there are, as the core has them, and what each does. */
let agents: Map<string, { row: AgentView; doing: Look }>
let heard: Set<() => void>
let watching = 0
let restarts: Parameters<SwitchDeps['door']['restart']>[0][]
let said: { agentId: string; text: string; inputId: string }[]
/** What the core does in place of the restart that was asked, and of the message, the first time, the second time… */
let instead: ((ask: Parameters<SwitchDeps['door']['restart']>[0], as: () => Promise<Restarted>) => Promise<Restarted>)[]
/** Whether a message of the person's is on its way to the new engine, or its turn has begun. */
let held: boolean | 'begun' | Error
/** What can't be asked at the moment. */
let broken: 'rows' | 'env' | null
let saying: ((agentId: string) => Promise<'taken' | 'rejected' | 'unsure'>)[]
/** The Escs pressed, by agent, and what the core does with each, the first time, the second time… Taken by default: the turn
 *  stops, and the agent rests. */
let pressed: string[]
let escaping: ((agentId: string) => Promise<'taken' | 'rejected' | 'possibly'>)[]
/** The waits for an update screen to be gone (#6109), by how long each may wait; and what each comes to. By default: once
 *  the agent's screen shows it no more, as Skip tells it. */
let screenWaits: number[]
let screenGone: SwitchDeps['screenGone']
/** The background commands each agent runs, and how many of them still run once it was restarted. Null: they can't be counted
 *  there, as on Windows. */
let commands: Map<string, number | null>
let surviving: number
/** How many an idle agent's screen alone counts, as Codex's does: a look says them where it is asked for them. */
let screens: Map<string, number>
/** What each agent's commands are, as the reader names them. Unset: `job 1`, `job 2` and on. */
let namedLines: Map<string, (string | null)[]>

const IDLE: Look = { state: 'idle', dialog: null, commands: 0 }
const WORKING: Look = { state: 'working', dialog: null, commands: 0 }
/** As a core that has just started answers, until it reads the agent again. */
const UNREADABLE: Look = { state: 'unreadable', dialog: null, commands: 0 }

/** The folder of an account, by its name. */
const folder = (name: string, engine: AccountEngine = 'claude'): string =>
  join(home, name === 'default' ? (engine === 'codex' ? '.codex' : '.claude') : name)
const nameOf = (account: Account): string => account.home === null ? 'default' : basename(account.home)
const account = (name: string, engine: AccountEngine = 'claude'): Account =>
  store.list(engine).find((each) => nameOf(each) === name)!
const id = (name: string, engine: AccountEngine = 'claude'): string =>
  name === 'default' ? profileId(engine, 'default') : account(name, engine).id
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

/** A turn that Claude Code was refused [at], as the conversation is of an organization that lets no other have it. */
const notAllowed = (at: number): string => line('assistant', 'Nothing was sent.', at, { isApiErrorMessage: true, error: 'oauth_org_not_allowed' })

const CODEX_ID = '01a20001-1111-7222-8333-444455556666'
/** A Codex conversation whose last turn ended [at] in that error, or in none. */
const codexTurn = (at: number, error?: string): string => [
  { type: 'session_meta', payload: { id: CODEX_ID, cwd: '/work/app' } },
  { type: 'event_msg', payload: { type: 'task_started', turn_id: 't' } },
  { type: 'event_msg', payload: { type: 'user_message', message: 'go on' } },
  { type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', ...(error ? { error: { message: error === 'usage_limit_exceeded' ? "You've hit your usage limit." : 'It went wrong.', codex_error_info: error } } : {}) } },
].map((each) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), ...each })}\n`).join('')

const codexStop = (): Stop => stopIn('codex', 'agent-1', codexTurn(NOW - MINUTE, 'usage_limit_exceeded').split('\n'), null)!.stop!

/** An agent under the account of [on], at its limit since a minute ago unless [lines] says what its conversation is. */
function agent(agentId = 'agent-1', { on = 'default', n = 1, lines = limited(NOW - MINUTE) }: { on?: string; n?: number; lines?: string } = {}): AgentView {
  const transcriptPath = join(folder(on), 'projects', '-work-app', `${idOf(n)}.jsonl`)
  mkdirSync(dirname(transcriptPath), { recursive: true })
  writeFileSync(transcriptPath, `${asked('first', NOW - HOUR)}${line('assistant', 'an answer', NOW - HOUR + 1)}${lines}`)
  const row = {
    agentId, engine: 'claude', sessionId: idOf(n), transcriptPath, claudeHome: on === 'default' ? null : folder(on), codexHome: null,
    model: OPUS, registeredAt: 1, active: true,
  } as unknown as AgentView
  agents.set(agentId, { row, doing: IDLE })
  return row
}
/** A Codex agent at its limit, with an account `b` beside System default. Where its conversation is below each. */
async function codex(): Promise<string> {
  await start()
  mkdirSync(folder('b'))
  // As this release makes an account: its conversations are System default's (codexHistory.ts).
  for (const part of CODEX_HISTORY_FOLDERS) {
    mkdirSync(join(folder('default', 'codex'), part), { recursive: true })
    symlinkSync(join(folder('default', 'codex'), part), join(folder('b'), part), 'junction')
  }
  await linkCodexProfile(folder('b'))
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
/** The stop of an agent whose last turn ended by that limit [at]. */
const stopOf = (agentId = 'agent-1', at = NOW - MINUTE): Stop => stopIn('claude', agentId, limited(at).split('\n'), null)!.stop!
const STOP = stopOf().id

/** The core's restart: only the conversation that was copied, of an idle agent, and only with the copy there. */
async function restartAsTheCore({ row: { agentId }, sessionId, home: into, bytes, commandsMayEnd }: Parameters<SwitchDeps['door']['restart']>[0]): Promise<Restarted> {
  const it = agents.get(agentId)
  if (!it) return { refused: 'other' }
  const { row, doing } = it
  if (doing.state !== 'idle') return { refused: doing.state === 'unknown' || doing.state === 'unreadable' ? 'changed' : doing.state }
  if (doing.commands > commandsMayEnd) return { refused: 'commands' }
  if (row.sessionId !== sessionId || statSync(row.transcriptPath!).size !== bytes) return { refused: 'changed' }
  const { engine } = row, codex = engine === 'codex'
  const was = (codex ? row.codexHome : row.claudeHome) ?? homeOf(row)!, to = into ?? folder('default', engine as AccountEngine)
  const transcriptPath = join(to, relative(was, row.transcriptPath!))
  if (!existsSync(transcriptPath) || statSync(transcriptPath).size !== bytes) return { refused: 'changed' }
  it.row = { ...row, transcriptPath, ...(codex ? { codexHome: to } : { claudeHome: into }) }
  it.doing = IDLE
  return { ran: 'new', sessionId }
}

/** What a look says of an agent, [drawn] with what its screen alone counts. One that is gone is `unknown`. */
function lookAt(agentId: string, drawn: boolean): Look {
  const doing = agents.get(agentId)?.doing ?? { state: 'unknown', dialog: null, commands: 0 }
  return drawn && doing.state === 'idle' ? { ...doing, commands: screens.get(agentId) ?? doing.commands } : doing
}

/** The first look of the agent that [is] so, as the door follows it. */
async function follow({ agentId }: AgentView, signal: AbortSignal, is: (look: Look) => boolean, drawn = false): Promise<Look> {
  watching++
  try {
    for (;;) {
      const doing = lookAt(agentId, drawn)
      if (is(doing)) return doing
      // It may have ended as the last change was heard.
      signal.throwIfAborted()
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
}

/** Esc, as Claude Code takes it at work: its turn stops, and it rests. */
async function stopsTurn(agentId: string): Promise<'taken'> {
  write(line('user', '[Request interrupted by user]', now), agentId)
  does(IDLE, agentId)
  return 'taken'
}

const door: SwitchDeps['door'] = {
  look: async ({ agentId }, drawn = true) => {
    // The last one before it is told to go on.
    const isLast = saved.at(-1)?.step === 'saying'
    if (isLast && held instanceof Error) throw held
    if (isLast && held) return held === 'begun' ? WORKING : { ...IDLE, coming: true }
    did.calls.push('look')
    return lookAt(agentId, drawn)
  },
  settled: async (row, signal, drawn) => {
    did.calls.push('settled')
    return follow(row, signal, ({ state }) => !['working', 'unreadable'].includes(state), drawn)
  },
  rested: (row, signal) => follow(row, signal, ({ state }) => state === 'idle' || state === 'draft'),
  closeLimitMenu: async () => { did.calls.push('closeLimitMenu'); return null },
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
  interrupt: async ({ agentId }) => {
    did.calls.push('interrupt')
    pressed.push(agentId)
    return (escaping.shift() ?? stopsTurn)(agentId)
  },
  usage: async (engine, accountId) => {
    const account = store.list(engine).find((each) => each.id === accountId)!
    did.calls.push(`usage ${nameOf(account)}`)
    const windows = await usage.get(nameOf(account))?.() ?? null
    return windows && { key: keyOf(nameOf(account)), windows }
  },
}

const env = async (): Promise<NodeJS.ProcessEnv> => {
  if (broken === 'env') throw failure('EIO')
  return { HOME: home, CODEX_HOME: folder('default', 'codex') }
}
/** Whether the agent's line names the account that was tapped still, once its choice was made again. */
let offers = false
/** The accounts that are being taken off. */
const leaving = new Set<string>()
/** The agents whose conversation an engine has open that no row says, and the folders that were looked in for one. */
const elsewhere = new Set<string>()
/** What the look at who has a conversation open throws, as a home that doesn't answer makes it (services/accounts.ts). */
let elsewhereFails: Error | null
const looked: string[][] = []
/** The switch as the service has it, over the store as it is on the disk. [names]: the accounts added, in their order. */
async function start(...names: string[]): Promise<void> {
  for (const name of names) {
    mkdirSync(folder(name), { recursive: true })
    // As this release makes an account: its history is System default's (claudeHistory.ts).
    for (const part of HISTORY_FOLDERS) {
      mkdirSync(join(folder('default'), part), { recursive: true })
      symlinkSync(join(folder('default'), part), join(folder(name), part), 'junction')
    }
    await linkClaudeProfile(folder(name))
  }
  await open()
  for (const [i, name] of ['default', ...names].entries()) {
    signedIn.set(name, { state: 'in', key: keyOf(name), email: `person${i}@example.invalid`, organization: null, plan: null })
    await store.setKey(id(name), keyOf(name))
  }
}
/** The service as it starts, over what is on the disk. */
async function open(): Promise<void> {
  store = createAccountStore(data, { now: () => now, home, env })
  await store.look().catch(() => {})
  const real = store
  const deps: SwitchDeps = {
    screenGone: (agentId, ms, signal) => { screenWaits.push(ms); return screenGone(agentId, ms, signal) },
    store: { ...real, list: (engine) => real.list(engine).map((each) => adding.has(each.id) ? { ...each, adding: true } : each), saveSwitch: async (record) => {
      did.calls.push(`saved ${record.step}${record.said ? ' said' : ''}`)
      const fails = unsaved.get(record.said ? 'said' : record.step)
      if (fails) throw fails
      saved.push(record)
      await real.saveSwitch(record)
      await dying(record.said ? 'said' : record.step)
    }, handle: async (stop) => {
      const fails = unsaved.get('handle')
      if (fails) throw fails
      return real.handle(stop)
    }, endSwitch: async (agentId) => {
      const fails = unsaved.get('end')
      if (fails) throw fails
      return real.endSwitch(agentId)
    } },
    door,
    identities: { read: async (account, fresh) => {
      if (fresh) did.calls.push(`identity ${nameOf(account)}`)
      const who = signedIn.get(nameOf(account)) ?? { state: 'out' as const }
      if (who instanceof Error) throw who
      // As the service reads it: an account whose login no longer works here is signed out (services/accounts.ts, #6030).
      return who.state === 'in' && real.needsSignIn(account.engine).has(account.id) ? { state: 'out' } : who
    } },
    rows: async () => {
      if (broken === 'rows') throw failure('DISCONNECTED')
      const rows = [...agents.values()].map(({ row }) => row)
      // As the core lists them: after those that run, the saved record of each, one of a running agent too, from before its switch.
      return [...rows, ...rows.map((row) => ({ ...row, active: false, claudeHome: null, codexHome: null, transcriptPath: null }) as AgentView)]
    },
    reading: async (_, key) => readings.get(key) ?? null,
    openElsewhere: async ({ agentId }, homes) => {
      looked.push([...homes])
      if (elsewhereFails) throw elsewhereFails
      return elsewhere.has(agentId)
    },
    leaving: (account) => leaving.has(account),
    offers: async () => offers,
    cooled: (entries) => { told.push(...entries.map(({ key, window }) => `${key} ${window}`)) },
    dataDir: data, home, env, now: () => now,
    log: (text) => { logged.push(text) },
    changed: (agentId) => {
      changed.push(agentId)
      const its = `${agentId} ${switcher.state(agentId)?.show} ${switcher.waits(agentId)}`
      if (its !== stands.at(-1)) stands.push(its)
    },
    ended: (engine, by, end, refused) => {
      ends.push([engine, by, end])
      if (refused) whys.push(refused)
    },
    automatic: async () => automaticOn,
    marked: () => { remade++ },
    wentBack: (reason) => { wentBack.push(reason) },
    unknownMenu: () => { menus++ },
    background: async ({ agentId }) => {
      const count = commands.get(agentId)
      if (count === null) return null
      const lines = namedLines.get(agentId) ?? Array.from({ length: count ?? 0 }, (_, at) => `job ${at + 1}`)
      return { count: lines.length, lines, left: async () => lines.map((_, at) => at < surviving) }
    },
    stays: (from, to, why) => ['draft', 'unsure'].includes(why) ? null : `Still on ${from ? nameOf(from) : 'none'}: ${to ? nameOf(to) : 'gone'} ${why}`,
  }
  switcher = createSwitcher(deps)
}
type SwitchWhyOf = NonNullable<Awaited<ReturnType<typeof switcher.check>>>
type Want = Parameters<typeof switcher.ask>[0]
/** A tap names the first account that isn't the agent's own, as its line does. */
const ask = ({ row = rowOf(), by = 'tap', ...over }: Partial<Want> = {}): ReturnType<typeof switcher.ask> => {
  const engine = row.engine as AccountEngine, on = (engine === 'codex' ? row.codexHome : row.claudeHome) ?? null
  const offered = by === 'tap' ? store.list(engine).find(({ home: its }) => its !== on) ?? null : null
  return switcher.ask({ row, stop: stopOf(row.agentId), to: offered, by, mayEnd: 0, ...over })
}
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
/** What [ended] comes to, with the clock going on: five times as fast, so that no disk is too slow. */
async function passing<T>(ended: Promise<T>): Promise<T> {
  let over = false
  void ended.finally(() => { over = true })
  while (!over) {
    const from = performance.now()
    await until(() => over || performance.now() - from > 5)
    await vi.advanceTimersByTimeAsync(25)
  }
  return ended
}
/** Nothing of the agent's was closed and nothing was sent. */
const untouched = (agentId = 'agent-1', on = 'default'): void => {
  expect(restarts.filter(({ row }) => row.agentId === agentId)).toEqual([])
  expect(said.filter((each) => each.agentId === agentId)).toEqual([])
  expect(rowOf(agentId).transcriptPath).toContain(folder(on))
}
const copies = (): number => did.calls.filter((call) => call === 'copy').length

beforeEach(() => {
  leaving.clear(); elsewhere.clear(); elsewhereFails = null; offers = false; looked.length = 0
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-switch-')))
  home = join(root, 'home'); data = join(root, 'data')
  for (const path of [home, folder('default'), folder('default', 'codex')]) mkdirSync(path, { recursive: true })
  mkdirSync(data, { mode: 0o700 })
  now = NOW
  Object.assign(did, { calls: [], copying: () => undefined, preparing: () => undefined, listing: () => undefined })
  signedIn = new Map(); usage = new Map(); readings = new Map(); adding = new Set(); told = []; changed = []; stands = []; ends = []; whys = []; automaticOn = false; remade = 0; wentBack = []; saved = []; unsaved = new Map()
  agents = new Map(); heard = new Set(); watching = 0; restarts = []; said = []; instead = []; saying = []; logged = []; held = false; broken = null; dying = async () => {}
  screenWaits = []
  screenGone = (agentId, _, signal) => new Promise((resolve) => {
    const stop = (gone: boolean | null): void => { heard.delete(wake); resolve(gone) }
    const wake = (): void => { if (agents.get(agentId)?.doing.dialog !== 'update') stop(true) }
    signal?.addEventListener('abort', () => { stop(null) }, { once: true })
    heard.add(wake)
    wake()
  })
  pressed = []; escaping = []; menus = 0; commands = new Map(); surviving = 0; namedLines = new Map(); screens = new Map()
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
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moving', stop: STOP })
    expect([switcher.by('agent-1'), switcher.by('agent-2')]).toEqual(['tap', null])
    expect(await (taken as { ended: Promise<string> }).ended).toBe('done')
    expect(did.calls).toEqual([
      'saved waiting', 'closeLimitMenu', 'settled', 'identity b', 'usage b', 'setup', 'saved copying', 'copy', 'identity b', 'saved restarting', 'restart',
      'look', 'saved saying', 'look', 'saved saying said', 'say', 'settled',
    ])
    expect(restarts).toEqual([{
      row: expect.objectContaining({ agentId: 'agent-1' }), sessionId: idOf(1), home: folder('b'), bytes: Buffer.byteLength(before),
      commandsMayEnd: 0, creationId: saved.find(({ step }) => step === 'restarting')!.creationId,
    }])
    expect(said).toEqual([{ agentId: 'agent-1', text: MESSAGE, inputId: expect.stringMatching(/^program:[0-9a-f-]{36}$/) }])
    expect(said[0].inputId).toBe(saved.at(-1)!.inputId)
    expect(rowOf().transcriptPath).toBe(join(folder('b'), 'projects', '-work-app', `${idOf(1)}.jsonl`))
    expect(readFileSync(rowOf().transcriptPath!, 'utf8')).toBe(before + asked(MESSAGE, now))
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', stop: STOP, from: id('default'), to: id('b') })
    expect(changed.length).toBeGreaterThan(1)
    expect(ends).toEqual([['claude', 'tap', 'done']])
    // The old stop came along in the copy: it counts no more. And the person has picked.
    expect([store.handled(STOP), store.pickedAt('agent-1')]).toEqual([true, NOW])
    expect(store.switches(now)).toEqual([])
  })

  it('is no pick of the person\'s when an agent or the setting asked', async () => {
    await start('b')
    for (const [i, by] of (['agent', 'auto'] as const).entries()) {
      const row = agent(`agent-${i}`, { n: i + 1 })
      expect(await switched({ row, by })).toBe('done')
      expect([store.handled(stopOf(row.agentId).id), store.pickedAt(row.agentId)]).toEqual([true, 0])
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
    ['background commands', { state: 'idle', dialog: null, commands: 2 }, { why: 'commands', commands: 2, resetsAt: stopOf().resetsAt }],
    ['a question', { state: 'asks', dialog: 'permission', commands: 0 }, { why: 'asks' }],
    // Its screen can't be told: that is no turn at work, and trying again may find it (#5993).
    ['another agent in its place', { state: 'unknown', dialog: null, commands: 0 }, { why: 'not_ready' }],
  ])('with %s is left as it is, and the row says why', async (_, doing, why) => {
    await start('b')
    agent()
    does(doing)
    expect(await passing(switched())).toBe('refused')
    untouched()
    // Text in the box is looked at twice.
    expect([...new Set(did.calls)]).toEqual(['saved waiting', 'closeLimitMenu', 'settled'])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: STOP, from: id('default'), to: id('b'), ...why })
    // The choice stays: nobody answered that stop, and nobody picked.
    expect([store.handled(STOP), store.pickedAt('agent-1'), store.switches(now)]).toEqual([false, 0, []])
    expect(ends).toEqual([['claude', 'tap', 'refused']])
  })

  it('that can\'t be read for 30 s is left as it is, and the row says why', async () => {
    await start('b')
    agent()
    does(UNREADABLE)
    const ended = switched()
    await until(() => watching === 1)
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(await ended).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: STOP, from: id('default'), to: id('b'), why: 'not_ready' })
  })

  it('with background commands goes once the person said that they may end', async () => {
    await start('b')
    agent()
    does({ state: 'idle', dialog: null, commands: 2 })
    commands.set('agent-1', 2)
    expect(await switched({ mayEnd: 2 })).toBe('done')
    expect(restarts).toMatchObject([{ commandsMayEnd: 2 }])
    expect(said.map(({ text }) => text)).toEqual([`${MESSAGE} ${stopped('`job 1`, `job 2`')}`])
  })

  // An automatic switch goes past them: the restart ends those it read, and the agent is told to start them again (#5926).
  describe('made by the automatic switch, with background commands', () => {
    beforeEach(async () => {
      await start('b')
      agent()
      does({ state: 'idle', dialog: null, commands: 2 })
      commands.set('agent-1', 2)
    })

    it('goes, ends those it read, and tells the agent at its limit to go on and which stopped', async () => {
      expect(await switched({ by: 'auto' })).toBe('done')
      expect(restarts).toMatchObject([{ commandsMayEnd: 2 }])
      expect(said.map(({ text }) => text)).toEqual([`${MESSAGE} ${stopped('`job 1`, `job 2`')}`])
      // Its commands only ever go to that agent: no log line has them.
      expect(logged.join('\n')).not.toContain('job 1')
    })

    it('types a follower that stood at no limit the commands alone', async () => {
      agent('agent-1', { lines: '' })
      expect(await switched({ by: 'auto', stop: null })).toBe('done')
      expect(said.map(({ text }) => text)).toEqual([stopped('`job 1`, `job 2`')])
    })

    it('names 5 at most, then how many more, one that still runs, and counts one it could not read', async () => {
      namedLines.set('agent-1', ['a', null, 'c', 'd', 'e', 'f', 'g'])
      surviving = 1
      expect(await switched({ by: 'auto' })).toBe('done')
      expect(said.map(({ text }) => text)).toEqual([`${MESSAGE} ${stopped('`a` (still running), `c`, `d`, `e`, `f`, +2')}`])
    })

    it("says they may have stopped where they can't be counted, as on Windows", async () => {
      // Nor can the core count them there.
      commands.set('agent-1', null)
      does(IDLE)
      expect(await switched({ by: 'auto' })).toBe('done')
      expect(said.map(({ text }) => text)).toEqual([`${MESSAGE} ${MAY_HAVE_STOPPED}`])
    })

    it("types nothing to a follower whose commands can't be counted", async () => {
      agent('agent-1', { lines: '' })
      // Nor can the core count them there.
      commands.set('agent-1', null)
      does(IDLE)
      expect(await switched({ by: 'auto', stop: null })).toBe('done')
      expect(said).toEqual([])
    })
  })

  it('with one more command that began after the last count says the new count too, and ends none', async () => {
    await start('b')
    agent()
    does({ state: 'idle', dialog: null, commands: 2 })
    instead.push((_, as) => {
      does({ state: 'idle', dialog: null, commands: 3 })
      return as()
    })
    expect(await switched({ mayEnd: 2 })).toBe('refused')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'commands', commands: 3 })
    expect([restarts.length, rowOf().claudeHome]).toEqual([1, null])
  })

  it('with one more command than the person was told of says the new count, and ends none', async () => {
    await start('b')
    agent()
    does({ state: 'idle', dialog: null, commands: 3 })
    expect(await switched({ mayEnd: 2 })).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'commands', commands: 3 })
    expect(await switcher.check(rowOf(), account('b'), 2, 'tap')).toEqual({ why: 'commands', commands: 3 })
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

describe('the account an automatic switch goes to', () => {
  const reset = NOW + 3 * HOUR
  /** Who takes the agent, and who `next` said would just before. */
  async function taken(): Promise<string | null> {
    const next = await switcher.next('claude', { key: keyOf('default'), model: OPUS })
    expect([saved, store.cooldowns(now).length, told]).toEqual([[], 0, []])
    const end = await switched({ by: 'auto' })
    expect(end).toBe(next.to ? 'done' : 'no_account')
    const to = next.to && nameOf(next.to)
    if (to) expect(rowOf().transcriptPath).toContain(folder(to))
    else {
      untouched()
      expect(copies()).toBe(0)
      expect([store.handled(STOP), store.pickedAt('agent-1')]).toEqual([false, 0])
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
    // Nothing went there: its history is System default's, so no folder of it tells.
    expect(restarts.map(({ home: into }) => into)).not.toContain(folder('b'))
  })

  it('is never one that is being added, though its sign-in is there by now', async () => {
    await start('b', 'c')
    agent()
    adding.add(id('b'))
    expect(await taken()).toBe('c')
  })

  it('is none when each other is signed out, and the row says when the first limit ends', async () => {
    await start('b')
    agent()
    await store.cool([{ engine: 'claude', key: keyOf('default'), window: 'five_hour', until: reset, hitAt: NOW }], now)
    signedIn.set('b', { state: 'out' })
    expect(await switched({ by: 'auto' })).toBe('no_account')
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'none', stop: STOP, from: id('default'), to: id('default'), resetsAt: reset })
    expect(ends).toEqual([['claude', 'auto', 'no_account']])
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
    // Nothing went there: its history is System default's, so no folder of it tells.
    expect(restarts.map(({ home: into }) => into)).not.toContain(folder('b'))
    expect(store.cooldowns(now)).toEqual([{ engine: 'claude', key: keyOf('b'), window: 'five_hour', ...which, until: reset, hitAt: now }])
    expect(told).toEqual([`${keyOf('b')} ${which.window ?? 'five_hour'}`])
  })

  it('is none when the only other one is spent by its fresh reading: nothing is closed, the first reset is named', async () => {
    await start('b')
    agent()
    usage.set('b', async () => [window(100, { resetsAt: reset })])
    expect(await taken()).toBeNull()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'none', to: id('b'), resetsAt: reset })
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
    expect(await switched({ by: 'auto' })).toBe('done')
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
    const ended = switched({ by: 'auto' })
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
    expect(await switched({ by: 'auto' })).toBe('done')
    expect(store.cooldowns(now)).toEqual([])
  })

  it('is never System default for a list that can\'t be read', async () => {
    await start('b', 'c')
    agent('agent-1', { on: 'b' })
    rmSync(join(data, 'accounts.json'))
    mkdirSync(join(data, 'accounts.json'))
    await open()
    expect(await switched({ by: 'auto' })).toBe('went_back')
    untouched('agent-1', 'b')
    await expect(switcher.next('claude', { key: keyOf('b'), model: null })).rejects.toThrow()
  })
})

describe('the person\'s order and the Pause (#5904)', () => {
  const pause = (name: string) => store.pause('claude', keyOf(name), true)

  it('an automatic move goes to the one after its own, skipping a paused one', async () => {
    await start('b', 'c', 'd')
    agent('agent-1', { on: 'b' })
    await pause('c')
    expect(await switched({ by: 'auto' })).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('d'))
  })

  it('so does a tap', async () => {
    await start('b', 'c', 'd')
    agent('agent-1', { on: 'b' })
    await pause('c')
    expect(await switched({ to: account('d') })).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('d'))
  })

  it('choose goes on in order when the one chosen reads spent', async () => {
    await start('b', 'c', 'd')
    agent('agent-1', { on: 'b' })
    usage.set('c', async () => [window(100, { resetsAt: NOW + 3 * HOUR })])
    expect(await switched({ by: 'auto' })).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('d'))
  })

  /** Room, and a week that resets [at]. */
  const weekly = (at: number): UsageWindow[] => [window(10, { window: 'seven_day', resetsAt: at })]
  const DAY = 24 * HOUR

  it.each<[string, () => Partial<Want>]>([['an automatic move', () => ({ by: 'auto' })], ['a tap on it', () => ({ to: account('c') })]])(
    '%s goes to the one later in order whose week resets soonest', async (_, how) => {
      await start('b', 'c')
      agent()
      readings.set(keyOf('b'), weekly(NOW + 4 * DAY))
      readings.set(keyOf('c'), weekly(NOW + DAY))
      expect(await switched(how())).toBe('done')
      expect(rowOf().transcriptPath).toContain(folder('c'))
    })

  it.each<[string, () => UsageWindow[]]>([['spent', () => [window(100, { resetsAt: NOW + 3 * HOUR })]], ['down to 1%', () => [window(99)]]])(
    'choose reads the soonest again, and %s, goes on to the one whose week resets next', async (_, read) => {
      await start('b', 'c', 'd')
      agent()
      readings.set(keyOf('b'), weekly(NOW + 4 * DAY))
      readings.set(keyOf('c'), weekly(NOW + 2 * DAY))
      readings.set(keyOf('d'), weekly(NOW + DAY))
      usage.set('d', async () => read())
      expect(await switched({ by: 'auto' })).toBe('done')
      expect(rowOf().transcriptPath).toContain(folder('c'))
    })

  it('with only paused ones left, an automatic move ends none, with paused: true on the row', async () => {
    await start('b')
    agent()
    await pause('b')
    expect(await switched({ by: 'auto' })).toBe('no_account')
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'none', stop: STOP, from: id('default'), paused: true })
  })

  it('with only paused ones with room, the row names its own reset and no account, not another\'s that comes first', async () => {
    await start('b', 'c')
    agent()
    await store.cool([{ engine: 'claude', key: keyOf('b'), window: 'five_hour', until: NOW + 30 * MINUTE, hitAt: NOW }], now)
    await pause('c')
    expect(await switched({ by: 'auto' })).toBe('no_account')
    expect(switcher.state('agent-1')).toEqual({ show: 'none', stop: STOP, from: id('default'), resetsAt: NOW + HOUR, paused: true })
  })

  it('check of a paused account: paused for an agent, nothing for the person', async () => {
    await start('b')
    agent()
    await pause('b')
    expect(await switcher.check(rowOf(), account('b'), 0, 'agent')).toEqual({ why: 'paused' })
    expect(await switcher.check(rowOf(), account('b'), 0, 'tap')).toBeNull()
    expect([saved, changed]).toEqual([[], []])
  })

  it('takesNew the same', async () => {
    await start('b')
    await pause('b')
    expect(await switcher.takesNew(account('b'), 'agent')).toEqual({ why: 'paused' })
    expect(await switcher.takesNew(account('b'), 'tap')).toBeNull()
  })

  it('a tap\'s named switch to a paused account goes, one that waited for its turn too', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    await pause('b')
    expect(await switched({ to: account('b'), named: true, stop: null })).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('b'))
    await pause('c')
    does(WORKING)
    const { ended } = take({ to: account('c'), named: true, stop: null })
    await until(() => switcher.state('agent-1')?.show === 'waiting')
    write(line('assistant', 'done', now += MINUTE))
    does(IDLE)
    switcher.turnEnded(rowOf(), false)
    expect(await ended).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('c'))
  })
})

describe('a tap goes to the account its button named, or nowhere', () => {
  const reset = NOW + 3 * HOUR
  const nowhere = (): void => {
    untouched()
    expect([copies(), did.calls.includes('setup')]).toEqual([0, false])
    expect([store.handled(STOP), store.pickedAt('agent-1'), store.switches(now)]).toEqual([false, 0, []])
  }

  it.each<[string, () => unknown]>([
    ['the order was changed', () => store.order('claude', ['c', 'b'].map((name) => id(name)))],
    ['it is spent by its fresh reading', () => usage.set('b', async () => [window(100, { resetsAt: reset })])],
    ['it was signed out', () => signedIn.set('b', { state: 'out' })],
    ['it is being taken off', () => leaving.add(id('b'))],
  ])('%s since: nothing is copied, its row says nothing of that one, and a tap on the new one goes there', async (_, happens) => {
    await start('b', 'c')
    agent()
    await happens()
    expect(await switched({ to: account('b') })).toBe('refused')
    nowhere()
    expect(switcher.state('agent-1')).toBeNull()
    expect(ends).toEqual([['claude', 'tap', 'refused']])
    expect(await switched({ to: account('c') })).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('c'))
  })

  it('it is spent while the agent comes to rest', async () => {
    await start('b', 'c')
    agent()
    does(WORKING)
    const ended = switched({ to: account('b') })
    await until(() => watching === 1)
    usage.set('b', async () => [window(100, { resetsAt: reset })])
    does(IDLE)
    expect(await ended).toBe('refused')
    nowhere()
    expect(switcher.state('agent-1')).toBeNull()
  })

  it('none is left: its choice says so, not the switch', async () => {
    await start('b')
    agent()
    signedIn.set('b', { state: 'out' })
    expect(await switched()).toBe('no_account')
    nowhere()
    expect(switcher.state('agent-1')).toBeNull()
  })

  it('its line names that one still, as it only didn\'t answer just now: the row says that it was not switched', async () => {
    await start('b', 'c')
    agent()
    offers = true
    signedIn.set('b', { state: 'unknown' })
    expect(await switched({ to: account('b') })).toBe('refused')
    nowhere()
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: STOP, from: id('default'), to: id('b'), why: 'not_ready' })
  })
})

// Harness started with CLAUDE_CONFIG_DIR or CODEX_HOME set, then without it: the folder is System default no more, and no account (#6416).
describe('an agent in a folder that is no account now', () => {
  const pick = (to: Account | null): Partial<Want> => ({ to, named: true, stop: null })
  const stays = (row: AgentView): void => { expect([copies(), restarts, rowOf()]).toEqual([0, [], row]) }
  /** Its history leads to System default's, or is [apart]. Its row names the folder, or only its conversation does. */
  async function strayed({ names = false, apart = false } = {}): Promise<AgentView> {
    await start('b')
    const row = agent('agent-1', { lines: '' }), old = folder('old')
    if (apart) {
      const own = join(old, 'projects', '-work-app')
      mkdirSync(own, { recursive: true })
      copyFileSync(row.transcriptPath!, join(own, basename(row.transcriptPath!)))
    } else {
      mkdirSync(old)
      symlinkSync(join(folder('default'), 'projects'), join(old, 'projects'), 'junction')
    }
    const its = { ...row, transcriptPath: join(old, relative(folder('default'), row.transcriptPath!)), claudeHome: names ? old : null }
    agents.get('agent-1')!.row = its
    return its
  }

  it.each([['only its conversation says which', false], ['its row names it', true]])('goes to an account with its conversation, once (%s)', async (_, names) => {
    const row = await strayed({ names })
    expect(await switcher.leaves(row)).toBe(true)
    expect(await switcher.check(row, account('b'), 0, 'tap')).toBeNull()
    expect(await switched(pick(account('b')))).toBe('done')
    expect(restarted()).toEqual(['agent-1 b'])
    expect(rowOf().transcriptPath).toBe(join(folder('b'), 'projects', '-work-app', basename(row.transcriptPath!)))
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', to: id('b') })
    // Nothing of the old folder is read as an account's, set up or written.
    expect(did.calls.filter((call) => call.includes('old'))).toEqual([])
    expect(readdirSync(folder('old'))).toEqual(['projects'])
  })

  it('goes to System default too', async () => {
    const row = await strayed()
    expect(await switcher.check(row, account('default'), 0, 'tap')).toBeNull()
    expect(await switched(pick(account('default')))).toBe('done')
    expect(restarted()).toEqual(['agent-1 default'])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', to: id('default') })
  })

  it('stays, and the reason is told, where its conversation is its own', async () => {
    const row = await strayed({ apart: true })
    expect(await switcher.leaves(row)).toBe(false)
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'home_unknown' })
    expect(await switched(pick(account('b')))).toBe('refused')
    stays(row)
  })

  it('stays where the chosen account does not reach its conversation, asked again just before the stop', async () => {
    const row = await strayed()
    unlinkSync(join(folder('b'), 'projects'))
    mkdirSync(join(folder('b'), 'projects'))
    await store.look()
    rmSync(join(data, 'claude-profiles'), { recursive: true, force: true })
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'history_apart' })
    expect(await switched(pick(account('b')))).toBe('refused')
    stays(row)
  })

  it('is on System default when the start on the chosen account fails, and is told it stays', async () => {
    const row = await strayed()
    instead.push(async (ask) => { agents.get('agent-1')!.row = { ...rowOf(), claudeHome: null, transcriptPath: join(folder('default'), relative(folder('old'), row.transcriptPath!)) }; void ask; return { ran: 'old' } as Restarted })
    expect(await switched(pick(account('b')))).toBe('went_back')
    // Where it runs now.
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', from: id('default'), to: id('b'), why: 'went_back' })
  })

  // The core starts it again in the folder its row names, which is no account.
  it('names no account for one that is back in that folder', async () => {
    await strayed({ names: true })
    instead.push(async () => ({ ran: 'old' } as Restarted))
    expect(await switched(pick(account('b')))).toBe('went_back')
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', to: id('b'), why: 'went_back' })
  })

  it.each(['waiting', 'copying', 'restarting', 'the core has restarted', 'saying'])(
    'goes on where the process ended (%s): one restart, and the account it went to', async (where) => {
      await strayed()
      const ended = new Promise<never>(() => {}), dies = gate()
      const die = async (): Promise<never> => { void dies.wait(); return ended }
      dying = async (step) => { if (step === where) await die() }
      if (where === 'the core has restarted') instead = [async (_, as) => { await as(); return die() }]
      take(pick(account('b')))
      await until(dies.begun)
      dying = async () => {}
      await open()
      await switcher.resume([rowOf()])
      await until(() => !store.switches(now).length)
      expect([restarted(), basename(rowOf().claudeHome ?? 'default')]).toEqual([['agent-1 b'], 'b'])
      expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', to: id('b') })
    })

  it.each([['its folder, which its row names', true], ['System default', false]])('says it went back, by a service that starts again long after the core had it back in %s', async (_, names) => {
    const row = await strayed({ names })
    let isBack = false
    instead = [async () => {
      if (!names) agents.get('agent-1')!.row = { ...rowOf(), transcriptPath: join(folder('default'), relative(folder('old'), row.transcriptPath!)) }
      isBack = true
      return new Promise<never>(() => {})
    }]
    take(pick(account('b')))
    await until(() => isBack)
    now += HOUR
    await open()
    await switcher.resume([rowOf()])
    await until(() => !store.switches(now).length)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', to: id('b'), why: 'went_back', ...names ? {} : { from: id('default') } })
  })

  it('that asked for itself is told that it stays, with no name for where it is', async () => {
    await strayed()
    signedIn.set('b', { state: 'out' })
    expect(await switched({ ...pick(account('b')), by: 'agent', self: true })).toBe('refused')
    expect(said.map(({ text }) => text)).toEqual(['Still on none: b signed_out'])
  })

  it('says so when the login of the account it went to works no longer, and marks that account', async () => {
    await strayed()
    expect(await switched(pick(account('b')))).toBe('done')
    now += 2
    write(asked('go on', now - 1) + line('assistant', 'Login expired', now, { isApiErrorMessage: true, error: 'authentication_failed', apiErrorParams: { login_expired: true } }))
    switcher.turnEnded(rowOf(), true)
    await until(() => switcher.state('agent-1')?.show !== 'moved')
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'login_expired', to: id('b') })
    expect([...store.needsSignIn('claude')]).toEqual([id('b')])
  })

  it('is not moved by itself, and not told of a folder that does not answer', async () => {
    const row = await strayed()
    expect(await switched({ by: 'auto', to: null })).toBe('refused')
    stays(row)
    silentDisk.path = folder('old')
    const asked = switcher.leaves(row)
    await until(() => silentDisk.waiting.length > 0)
    await vi.advanceTimersByTimeAsync(2 * SECOND)
    expect(await asked).toBeNull()
  })

  it('a Codex: the same by the folder its row names, and none of one whose row names none', async () => {
    await codex()
    const old = folder('old', 'codex')
    mkdirSync(old, { recursive: true })
    symlinkSync(join(folder('default', 'codex'), 'sessions'), join(old, 'sessions'), 'junction')
    const row = { ...rowOf(), codexHome: old, transcriptPath: join(old, relative(folder('default', 'codex'), rowOf().transcriptPath!)) }
    agents.get('agent-1')!.row = row
    expect(await switcher.leaves(row)).toBe(true)
    expect(await switcher.leaves({ ...row, codexHome: null })).toBe(false)
    expect(await switcher.leaves({ ...row, transcriptPath: null })).toBe(false)
    // Its row names another folder than the one its conversation is in: the core takes it from neither.
    expect(await switcher.leaves({ ...row, codexHome: folder('b') })).toBe(false)
  })
})

describe('the account it is on', () => {
  // No account lists its folder: trying again changes nothing. One that doesn't answer may later (#5993).
  it.each([['another folder', 'home_unknown'], ['a folder that is gone', 'home_unknown'], ['one that doesn\'t answer', 'not_ready']])('can\'t be told (%s): the agent stays, and nobody is asked', async (what, why) => {
    await start('b')
    const row = agent('agent-1', { on: 'elsewhere' })
    if (what.includes('gone')) rmSync(folder('elsewhere'), { recursive: true })
    if (what.includes('answer')) silentDisk.path = folder('elsewhere')
    const ended = switched({ row })
    if (what.includes('answer')) {
      await until(() => silentDisk.waiting.length > 0)
      await vi.advanceTimersByTimeAsync(2 * SECOND)
    }
    expect(await ended).toBe('refused')
    expect(did.calls.filter((call) => /identity|usage|copy|restart|say/.test(call))).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why })
  })

  it.each<[string, Identity]>([['doesn\'t answer', { state: 'unknown' }], ['was signed out since', { state: 'out' }]])(
    'is the last one read when its folder %s, and no folder of the same account takes it', async (_, who) => {
      await start('b', 'c')
      agent()
      signedIn.set('default', who)
      signedIn.set('b', { state: 'in', key: keyOf('default'), email: null, organization: null, plan: null })
      expect(await switched({ by: 'auto' })).toBe('done')
      expect(rowOf().transcriptPath).toContain(folder('c'))
    })

  // A read that failed just now may tell on another try (#5993). A key there takes no account's agent either, and a folder that
  // is gone has nothing to start in.
  it.each<[Identity, string]>([[{ state: 'unknown' }, 'not_ready'], [{ state: 'apiKey' }, 'home_unknown'], [{ state: 'missing' }, 'home_unknown']])(
    'is nobody\'s that was ever read: the agent stays (%o)', async (who, why) => {
      await start('b')
      agent()
      await store.setKey(id('default'), null)
      signedIn.set('default', who)
      expect(await switched()).toBe('refused')
      untouched()
      expect(switcher.state('agent-1')).toMatchObject({ why })
    })

  // Nobody ever signed in there: no login of its own to leave, so it goes where it is sent. A refusal would say restart it, or
  // sign in to it, and neither changes that (#6005). The switcher takes it however it is asked; of the person's ways, only a
  // pick by name reaches it, as no limit is offered from an account that is signed out.
  it.each<[string, Partial<Want>]>([['picked by name', { named: true }], ['the one offered', {}], ['automatically', { by: 'auto' }]])(
    'is one nobody ever signed in to (%s): the agent goes', async (_, how) => {
      await start('b')
      const row = agent()
      await store.setKey(id('default'), null)
      signedIn.set('default', { state: 'out' })
      expect(await switcher.check(row, account('b'), 0, 'tap')).toBeNull()
      expect(await switched(how)).toBe('done')
      expect(rowOf().transcriptPath).toContain(folder('b'))
    })

  // Its own is left out by its place, not by being read signed out: here it is read signed in by the time the next is chosen.
  it('is one nobody ever signed in to, read signed in since: the next is never the one it is on', async () => {
    await start('b')
    agent()
    await store.setKey(id('default'), null)
    const since = signedIn.get('default')!
    let reads = 0
    signedIn = new (class extends Map<string, Identity | Error> {
      override get(name: string): Identity | Error | undefined { return name === 'default' && reads++ === 0 ? { state: 'out' } : super.get(name) }
    })(signedIn)
    signedIn.set('default', since)
    expect(await switched({ by: 'auto' })).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('b'))
  })

  // A new agent has no folder and no conversation yet: which account it is on is told once it has one (#5993).
  it('is not known yet of a new agent: try again, not a restart', async () => {
    await start('b')
    const row = { ...agent(), transcriptPath: null } as unknown as AgentView
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'not_ready' })
  })
})

describe('an account picked by name', () => {
  const reset = NOW + 3 * HOUR
  const pick = (name: string, over: Partial<Want> = {}): Partial<Want> => ({ to: account(name), named: true, stop: null, ...over })

  // A person's own three: System default, one added, and a folder they linked, all of one sign-in (#6416).
  it('goes from System default to an added account of the same sign-in and back, and never to a linked folder of it with its own history', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    for (const name of ['b', 'c']) signedIn.set(name, signedIn.get('default')!)
    unlinkSync(join(folder('c'), 'projects'))
    mkdirSync(join(folder('c'), 'projects'))
    for (const name of ['b', 'default']) {
      expect(await switcher.check(rowOf(), account(name), 0, 'tap')).toBeNull()
      expect(await switched(pick(name))).toBe('done')
      expect([rowOf().claudeHome, realpathSync(rowOf().transcriptPath!)]).toEqual([name === 'default' ? null : folder(name), realpathSync(join(folder('default'), 'projects', '-work-app', `${idOf(1)}.jsonl`))])
      expect(await switcher.check(rowOf(), account('c'), 0, 'tap')).toEqual({ why: 'history_apart' })
      now += MINUTE
    }
    expect(await switched(pick('c'))).toBe('refused')
    expect([switcher.state('agent-1'), rowOf().claudeHome, readdirSync(join(folder('c'), 'projects'))]).toMatchObject([{ show: 'refused', why: 'history_apart', to: id('c') }, null, []])
  })

  // Two folders of one sign-in are two accounts: the agent leaves the one it is on, which can then be removed (#5893).
  it('takes an idle agent to another folder of the same sign-in, with its conversation', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    signedIn.set('c', signedIn.get('default')!)
    expect(await switcher.check(rowOf(), account('c'), 0, 'tap')).toBeNull()
    expect(await switched(pick('c'))).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('c'))
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('c') })
  })

  it('takes an idle agent that is at no limit, with no message', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    expect(await switcher.check(rowOf(), account('c'), 0, 'tap')).toBeNull()
    expect(await switched(pick('c'))).toBe('done')
    expect(rowOf().transcriptPath).toContain(folder('c'))
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('c') })
  })

  it.each<[string, SwitchWhyOf, () => void | Promise<unknown>]>([
    ['signed out', { why: 'signed_out' }, () => { signedIn.set('b', { state: 'out' }) }],
    ['gone', { why: 'signed_out' }, () => { signedIn.set('b', { state: 'missing' }) }],
    ['removed since', { why: 'signed_out' }, () => store.remove(id('b'))],
    ['in a folder that doesn\'t answer', { why: 'not_ready' }, () => { signedIn.set('b', { state: 'unknown' }) }],
    ['one that can\'t be asked', { why: 'not_ready' }, () => { signedIn.set('b', failure('EIO')) }],
    // A key has no limits to go by: it is signed in with a subscription to be switched to.
    ['on a key', { why: 'signed_out' }, () => { signedIn.set('b', { state: 'apiKey' }) }],
    // The same sign-in in another folder: its limit is the login's (#5893).
    ['of the same sign-in, at its limit', { why: 'no_room', until: reset }, () => {
      signedIn.set('b', signedIn.get('default')!)
      return store.cool([{ engine: 'claude', key: keyOf('default'), window: 'seven_day', until: reset, hitAt: NOW }], now)
    }],
    ['spent by its fresh reading', { why: 'no_room', until: reset }, () => { usage.set('b', async () => [window(100, { resetsAt: reset })]) }],
    ['cooling down', { why: 'no_room', until: reset }, () => store.cool([{ engine: 'claude', key: keyOf('b'), window: 'seven_day', until: reset, hitAt: NOW }], now)],
  ])('that is %s is refused: nothing is copied, and no other is taken', async (_, no, happens) => {
    await start('b', 'c')
    agent()
    const to = account('b')
    await happens()
    const before = [store.cooldowns(now), store.switches(now)]
    expect(await switcher.check(rowOf(), to, 0, 'tap')).toEqual(no)
    expect([store.cooldowns(now), store.switches(now), saved, changed]).toEqual([...before, [], []])
    expect(await switched({ to, named: true })).toBe('refused')
    untouched()
    expect(copies()).toBe(0)
    expect(switcher.state('agent-1')).toEqual({
      show: 'refused', why: no.why, stop: STOP, from: id('default'), to: to.id, ...(no.until ? { resetsAt: no.until } : {}),
    })
  })

  it('is asked of the agent too, with nothing changed', async () => {
    await start('b')
    const row = agent()
    const no = () => switcher.check(row, account('b'), 0, 'tap')
    does({ state: 'draft', dialog: null, commands: 0 })
    expect(await no()).toEqual({ why: 'draft' })
    does({ state: 'idle', dialog: null, commands: 3 })
    expect(await no()).toEqual({ why: 'commands', commands: 3 })
    expect(await switcher.check(row, account('b'), 3, 'tap')).toBeNull()
    does(UNREADABLE)
    expect(await no()).toEqual({ why: 'not_ready' })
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

  it('is asked of an agent on an account that nobody knows, or of a core that is away: it can\'t go now', async () => {
    await start('b')
    const row = agent('agent-1', { on: 'elsewhere' })
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'home_unknown' })
    broken = 'rows'
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'not_ready' })
    expect(logged).toEqual(['[accounts] claude switch not checked · DISCONNECTED'])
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
    expect(await passing(switched())).toBe('done')
    expect([copies(), restarts.length, said.length]).toEqual([2, 2, 1])
    expect(new Set(restarts.map(({ creationId }) => creationId)).size).toBe(2)
    expect(saved.filter(({ step }) => step === 'restarting').map(({ creationId }) => creationId)).toEqual(restarts.map(({ creationId }) => creationId))
    expect(store.list('claude')).toHaveLength(2)
  })

  it('is not tried three times while a message is typed into the agent: its turn comes along', async () => {
    await start('b')
    agent()
    const typed = async (): Promise<Restarted> => ({ refused: 'changed' })
    instead = [async () => {
      setTimeout(() => {
        instead = []
        write(`${asked('do this instead', now)}${line('assistant', 'done', now)}`)
      }, 800)
      return typed()
    }, typed, typed]
    expect(await passing(switched())).toBe('done')
    expect([restarts.length, said]).toEqual([2, []])
    expect(readFileSync(rowOf().transcriptPath!, 'utf8')).toContain('do this instead')
  })

  it('goes ahead when the text in the box was a message on its way, sent a moment later', async () => {
    await start('b')
    agent()
    does({ state: 'draft', dialog: null, commands: 0 })
    setTimeout(() => {
      write(`${asked('do this instead', now)}${line('assistant', 'done', now)}`)
      does(IDLE)
    }, 800)
    expect(await passing(switched())).toBe('done')
    expect([restarts.length, said]).toEqual([1, []])
  })

  it.each<[string, SwitchWhyOf['why']]>([['changed', 'busy'], ['working', 'busy'], ['asks', 'asks'], ['draft', 'draft'], ['commands', 'commands']])(
    'refused three times (%s) is over, with nothing closed', async (answer, why) => {
      await start('b')
      agent()
      instead = Array.from({ length: 4 }, () => async () => ({ refused: answer } as Restarted))
      expect(await passing(switched())).toBe('refused')
      expect([copies(), restarts.length, said.length]).toEqual([3, 3, 0])
      expect(rowOf().transcriptPath).toContain(folder('default'))
      expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why })
      expect([store.handled(STOP), store.pickedAt('agent-1'), store.switches(now)]).toEqual([false, 0, []])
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
    ['the copy fails', () => ({ ok: false, why: 'failed' }), 'went_back', 'went_back'],
    ['the copy rejects', () => { throw failure('EIO') }, 'went_back', 'went_back'],
  ])('when %s, nothing is closed', async (_, copied, end, why) => {
    await start('b')
    agent()
    did.copying = copied
    expect(await switched()).toBe(end)
    untouched()
    expect(copies()).toBe(1)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: STOP, from: id('default'), to: id('b'), why })
  })

  it.each([['ENOSPC', 'disk'], ['EIO', 'went_back']])('a setup that fails with %s is %s', async (code, why) => {
    await start('b')
    agent()
    did.preparing = () => { throw failure(code) }
    await switched()
    untouched()
    expect([copies(), switcher.state('agent-1')?.why]).toEqual([0, why])
  })

  // A Claude Code conversation is copied nowhere (#5844): another copy there is Codex's alone.
  it("a Claude Code conversation is the same file under both accounts: nothing of it is copied", async () => {
    await start('b')
    agent()
    const before = readFileSync(rowOf().transcriptPath!, 'utf8'), inode = statSync(rowOf().transcriptPath!).ino
    expect(await switched()).toBe('done')
    expect(statSync(rowOf().transcriptPath!).ino).toBe(inode)
    expect(realpathSync(rowOf().transcriptPath!)).toBe(realpathSync(join(folder('default'), 'projects', '-work-app', `${idOf(1)}.jsonl`)))
    // What it holds after is what it held, and the message that goes on.
    expect(readFileSync(rowOf().transcriptPath!, 'utf8').startsWith(before)).toBe(true)
    expect(copies()).toBe(1)
  })

  it("one whose history is its own, as on another disk, is no switch: nothing is closed, and the person is told why", async () => {
    await start('b')
    agent()
    // Its own history elsewhere, as the history step leaves one on another disk.
    rmSync(join(folder('b'), 'projects'))
    mkdirSync(join(root, 'elsewhere'))
    symlinkSync(join(root, 'elsewhere'), join(folder('b'), 'projects'), 'junction')
    expect(await switched()).toBe('refused')
    untouched()
    expect([copies(), switcher.state('agent-1')]).toMatchObject([0, { show: 'refused', why: 'history_apart', to: store.list('claude').find(({ home: its }) => its === folder('b'))!.id }])
    expect(logged).toContain('[accounts] claude switch · history apart')
  })

  /** An account Harness made whose history isn't linked yet, as one an earlier release made, or one Windows left with a file
   *  open at the start (claudeHistory.ts): its agent at its limit, its conversation in the account's own `projects`. */
  async function notLinkedYet(): Promise<string> {
    await start('b')
    const made = join(harnessRoot('data', home), 'claude-profiles', 'm')
    mkdirSync(made, { recursive: true })
    await linkClaudeProfile(made)
    await open()
    signedIn.set('m', { state: 'in', key: keyOf('m'), email: 'person9@example.invalid', organization: null, plan: null })
    await store.setKey(id('m'), keyOf('m'))
    const row = agent()
    const transcriptPath = join(made, 'projects', '-work-app', `${idOf(1)}.jsonl`)
    mkdirSync(dirname(transcriptPath), { recursive: true })
    writeFileSync(transcriptPath, readFileSync(row.transcriptPath!))
    rmSync(row.transcriptPath!)
    agents.get('agent-1')!.row = { ...row, transcriptPath, claudeHome: made }
    return made
  }

  it("one whose history isn't linked yet is linked at the switch, which then goes on: there is no other try to wait for", async () => {
    await notLinkedYet()
    expect(await switched()).toBe('done')
    expect(realpathSync(rowOf().transcriptPath!)).toBe(realpathSync(join(folder('default'), 'projects', '-work-app', `${idOf(1)}.jsonl`)))
  })

  // Windows takes no mode that refuses a write.
  it.skipIf(process.platform === 'win32')("one that can't be linked now, on the same disk, isn't ready: nothing is closed, and it isn't said to be on another disk", async () => {
    const made = await notLinkedYet()
    mkdirSync(join(folder('default'), 'projects', '-work-app'), { recursive: true })
    chmodSync(join(folder('default'), 'projects', '-work-app'), 0o500)
    chmodSync(made, 0o500)
    try {
      expect(await switched()).toBe('refused')
    } finally {
      chmodSync(made, 0o700)
      chmodSync(join(folder('default'), 'projects', '-work-app'), 0o700)
    }
    expect(restarts).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'not_ready', to: id('default') })
    expect(logged).toContain('[accounts] claude switch · history not linked yet')
  })

  it('takes the file the conversation is in by then, as of a Codex prompt that was edited', async () => {
    await codex()
    const before = rowOf(), path = `sessions/2026/12/19/rollout-2026-12-19T11-00-00-${CODEX_ID}.jsonl`, now_ = join(folder('default', 'codex'), path)
    // As the switch brings the setups, before its copy: with nothing to copy any more, the copy is too quick to come between.
    let edited = 0
    did.preparing = () => {
      writeFileSync(now_, `${readFileSync(before.transcriptPath!, 'utf8')}${line('system', 'edited', NOW)}`)
      edited = statSync(now_).size
      agents.get('agent-1')!.row = { ...before, transcriptPath: now_ }
    }
    expect(await switched({ stop: codexStop() })).toBe('done')
    // The file is every account's: what the switch said there afterwards is in it too.
    expect(restarts).toMatchObject([{ bytes: edited }])
    expect(rowOf().transcriptPath).toBe(join(folder('b'), path))
    expect(said).toHaveLength(1)
  })

  it('one conversation that another engine has open, with no row that says so, is not switched either', async () => {
    await start('b')
    const row = agent()
    elsewhere.add('agent-1')
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'two_panes' })
    expect(await switched()).toBe('refused')
    untouched()
    expect([copies(), switcher.state('agent-1')?.why]).toEqual([0, 'two_panes'])
    expect(looked).toEqual([[folder('default'), folder('b')], [folder('default'), folder('b')]])
  })

  // A home that doesn't answer can't say who writes the conversation: nothing moves, and another try may go (#5982's review).
  it('one whose homes don\'t answer who has it open is not switched: not ready, before and during the switch', async () => {
    await start('b')
    const row = agent()
    elsewhereFails = Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })
    expect(await switcher.check(row, account('b'), 0, 'tap')).toEqual({ why: 'not_ready' })
    expect(await switched()).toBe('refused')
    untouched()
    expect([copies(), switcher.state('agent-1')?.why]).toEqual([0, 'not_ready'])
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
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: STOP, from: id('default'), to: id('b'), why: 'went_back' })
    expect([store.handled(STOP), store.pickedAt('agent-1'), store.switches(now)]).toEqual([false, 0, []])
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

  it('is of the agents that run: one that stopped has its conversation open nowhere, and is closed itself', async () => {
    await start('b')
    const row = agent()
    agents.set('agent-2', { row: { ...row, agentId: 'agent-2', active: false }, doing: IDLE })
    instead = [async () => { agents.get('agent-1')!.row = { ...row, active: false }; return { ran: 'none' } }]
    expect(await switched()).toBe('went_back')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'stopped' })
    expect(await switched({ row: rowOf() })).toBe('refused')
    expect([restarts.length, said]).toEqual([1, []])
  })

  it('brings no engine back: the agent is stopped, and the row says so', async () => {
    await start('b')
    agent()
    instead = [async () => { agents.delete('agent-1'); return { ran: 'none' } }]
    expect(await switched()).toBe('went_back')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'stopped' })
  })

  // Under load the core's restart can be over before the engine it started has named itself to the row (#5985).
  it('whose end isn\'t known, with the engine still on its way: waits for its row, and it moved once that is there', async () => {
    await start('b')
    agent()
    instead = [async (_, as) => {
      await as()
      agents.get('agent-1')!.row = { ...rowOf(), launch: { state: 'starting', home: { home: folder('b'), transcriptPath: 'x' } } } as unknown as AgentView
      throw failure('RESTART_UNCONFIRMED')
    }]
    const ended = switched()
    await until(() => restarts.length === 1)
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moving' })
    // Its engine names itself: the row's launch is over.
    const { launch: _, ...ready } = rowOf() as AgentView & { launch?: unknown }
    agents.get('agent-1')!.row = ready as AgentView
    switcher.back(rowOf())
    expect(await ended).toBe('done')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', to: id('b') })
    expect(said).toHaveLength(1)
  })

  it('whose end isn\'t known, with the engine on its way, and the agent closed meanwhile: ends at once, not at its time', async () => {
    await start('b')
    agent()
    instead = [async () => {
      agents.get('agent-1')!.row = { ...rowOf(), launch: { state: 'starting', home: { home: folder('b'), transcriptPath: 'x' } } } as unknown as AgentView
      throw failure('RESTART_UNCONFIRMED')
    }]
    const ended = switched()
    await until(() => restarts.length === 1)
    await vi.advanceTimersByTimeAsync(5 * SECOND)
    agents.delete('agent-1')
    switcher.gone('agent-1')
    await ended
    expect(said).toEqual([])
    expect(logged.filter((line) => line.includes('no row of it'))).toEqual([])
  })

  it('whose end isn\'t known, with the engine on its way past its time: it says so, and its record stays', async () => {
    await start('b')
    agent()
    instead = [async () => {
      agents.get('agent-1')!.row = { ...rowOf(), launch: { state: 'starting', home: { home: folder('b'), transcriptPath: 'x' } } } as unknown as AgentView
      throw failure('RESTART_UNCONFIRMED')
    }]
    const ended = switched()
    await until(() => restarts.length === 1)
    await vi.advanceTimersByTimeAsync(LANDS_MS)
    await ended
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'unsure' })
    expect(logged).toContain('[accounts] claude restart · no row of it in 30 s')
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
    expect([store.handled(STOP), store.pickedAt('agent-1'), store.switches(now)]).toEqual([false, 0, []])
  })

  /** The engine comes back in another conversation. */
  const strays: typeof instead[0] = async (_, as) => { const ran = await as(); agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(7) }; return ran }

  it('in another conversation, which Claude Code says only a moment after it runs: the engine is sent back, and nothing is said there', async () => {
    await start('b')
    const there = agent()
    instead = [async (_, as) => {
      const ran = await as(), row = rowOf()
      agents.get('agent-1')!.row = { ...row, launch: { state: 'ready' } } as unknown as AgentView
      setTimeout(() => { agents.get('agent-1')!.row = { ...row, sessionId: idOf(7) } }, 300)
      return ran
    }, async () => {
      agents.get('agent-1')!.row = there
      return { ran: 'new', sessionId: idOf(1) }
    }]
    expect(await passing(switched())).toBe('went_back')
    expect([said, restarts.length]).toEqual([[], 2])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'went_back' })
  })

  it('that can\'t be looked at once it was told to go on has moved all the same', async () => {
    await start('b')
    agent()
    saying = [async () => { vi.spyOn(door, 'settled').mockRejectedValueOnce(failure('DISCONNECTED')); return 'taken' }]
    expect(await switched()).toBe('done')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', to: id('b') })
  })

  it.each<[string, 'taken' | 'unsure', boolean]>([
    ['ends after that', 'taken', false], ['ends after that, though it was not seen to start', 'unsure', false], ['had ended before', 'taken', true],
  ])('in another conversation where it is told to go on: the row says so until the person goes on there, when the turn of that message %s', async (_, answer, early) => {
    await start('b')
    agent()
    instead = [async (_ask, as) => as(), async () => ({ refused: 'other' })]
    saying = [async () => {
      agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(7) }
      if (early) switcher.turnEnded(rowOf(), false)
      return answer
    }]
    await switched()
    const says = { show: 'refused', why: 'unsure' }
    expect(switcher.state('agent-1')).toMatchObject(says)
    if (!early) switcher.turnEnded(rowOf(), false)
    expect(switcher.state('agent-1')).toMatchObject(says)
    switcher.turnEnded(rowOf(), false)
    expect(switcher.state('agent-1')).toBeNull()
  })

  it('in another conversation, which Codex says only at its first turn: the engine is sent back, and nothing is said again', async () => {
    await codex()
    const there = rowOf()
    saying = [async () => { agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(7) }; return 'unsure' }]
    instead = [(_, as) => as(), async () => {
      agents.get('agent-1')!.row = there
      return { ran: 'new', sessionId: CODEX_ID }
    }]
    expect(await switched({ stop: codexStop() })).toBe('went_back')
    expect([said.length, restarts.length]).toEqual([1, 2])
    expect(restarts[1]).toMatchObject({ home: null, sessionId: CODEX_ID })
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'went_back' })
  })

  describe('Codex refuses the conversation on the account it went to (#5900)', () => {
    /** Codex 0.175 at a resume it refuses: the conversation is open in another app, or another ChatGPT account made it. */
    const refuses = (dialog: 'open_elsewhere' | 'other_account'): Look => ({ state: 'asks', dialog, commands: 0 })
    /** The core's restart, and what the new engine shows once it is there. */
    const shows = (look: Look): typeof instead[0] => async (_, as) => { const ran = await as(); does(look); return ran }
    /** A core that brings back an agent from Codex's own screen: nothing is held there, and nothing typed. */
    const leaves = (then?: Look): typeof instead[0] => async (_, as) => { does(IDLE); const ran = await as(); if (then) does(then); return ran }

    // Another account's conversation is the lab's refusal, back where it was (#5982's review): nothing to go back to.
    it.each([
      ['open_elsewhere', 'active_writer', { why: 'went_back' }],
      ['other_account', 'account_check', { why: 'lab_refused', back: true }],
    ] as const)(
      'at its %s screen it goes back to its own account, in the same conversation: nothing is pressed, nothing said', async (dialog, reason, row) => {
        await codex()
        instead = [shows(refuses(dialog)), leaves()]
        expect(await switched({ stop: codexStop() })).toBe('went_back')
        expect([restarts.length, pressed, said]).toEqual([2, [], []])
        expect(restarts[1]).toMatchObject({ home: null, sessionId: CODEX_ID })
        expect(rowOf()).toMatchObject({ codexHome: folder('default', 'codex'), sessionId: CODEX_ID })
        expect(switcher.state('agent-1')).toEqual({ show: 'refused', stop: codexStop().id, from: id('default', 'codex'), to: id('b', 'codex'), ...row })
        expect(logged).toContain(`[accounts] codex switch · tap · went back · ${reason}`)
        expect([ends, wentBack]).toEqual([[['codex', 'tap', 'went_back']], [reason]])
      })

    describe('at Codex\'s update screen after the resume (#6109)', () => {
      const UPDATE: Look = { state: 'asks', dialog: 'update', commands: 0 }
      const told = async (n: number): Promise<void> => { await vi.waitFor(() => { expect(said).toHaveLength(n) }) }
      /** Until nothing is left under way: a read of the transcript holds its own timer meanwhile. */
      const settledDown = async (): Promise<void> => {
        for (let i = 0; i < 20 || vi.getTimerCount() && i < 2_000; i++) await new Promise((resolve) => { setImmediate(resolve) })
      }
      beforeEach(async () => {
        await codex()
        // As the core does: a message is refused while Codex shows its update screen.
        saying = [async () => agents.get('agent-1')!.doing.dialog === 'update' ? 'rejected' : 'taken']
      })

      it('the move ends as moved at once, and its message goes once Skip has taken the screen away, within the launch window', async () => {
        instead = [shows(UPDATE)]
        expect(await switched({ stop: codexStop() })).toBe('done')
        expect([said, switcher.state('agent-1')]).toEqual([[], expect.objectContaining({ show: 'moved' })])
        await vi.waitFor(() => { expect(screenWaits).toEqual([LAUNCH_READ_MS]) })
        does(IDLE)
        await told(1)
        expect(said.map(({ text }) => text)).toEqual([MESSAGE])
        expect(switcher.state('agent-1')).not.toMatchObject({ why: 'unsure' })
      })

      it('one whose screen is gone by the look after its move is told at once, and its wait ends', async () => {
        instead = [shows(UPDATE)]
        // Skip pressed between the move's last look and the wait.
        let looks = 0
        vi.spyOn(door, 'look').mockImplementation(async () => looks++ < 2 ? UPDATE : IDLE)
        expect(await switched({ stop: codexStop() })).toBe('done')
        await told(1)
        expect(screenWaits).toEqual([LAUNCH_READ_MS])
      })

      it('one whose screen goes while the look before its wait answers is told: the wait began before that look', async () => {
        instead = [shows(UPDATE)]
        // As Skip tells it: only a change from now on, never what was before.
        screenGone = (agentId, _, signal) => new Promise((resolve) => {
          const stop = (gone: boolean | null): void => { heard.delete(wake); resolve(gone) }
          const wake = (): void => { if (agents.get(agentId)?.doing.dialog !== 'update') stop(true) }
          signal?.addEventListener('abort', () => { stop(null) }, { once: true })
          heard.add(wake)
        })
        let looks = 0
        vi.spyOn(door, 'look').mockImplementation(async ({ agentId }) => {
          // The move's two looks, then the one before the wait: Skip takes the screen away while it answers.
          if (++looks === 3) { does(IDLE); return UPDATE }
          return agents.get(agentId)!.doing
        })
        expect(await switched({ stop: codexStop() })).toBe('done')
        await told(1)
      })

      it('a wait whose time runs out after another switch of it ended leaves that one\'s row, and says nothing to it', async () => {
        instead = [shows(UPDATE)]
        let first!: (gone: boolean | null) => void
        screenGone = () => new Promise((resolve) => { first = resolve })
        expect(await switched({ stop: codexStop() })).toBe('done')
        await vi.waitFor(() => { expect(screenWaits).toHaveLength(1) })
        // Another switch of it, which lands where no screen is, and is over.
        does(IDLE)
        writeFileSync(rowOf().transcriptPath!, codexTurn(now, 'usage_limit_exceeded'))
        const second = stopIn('codex', 'agent-1', codexTurn(now, 'usage_limit_exceeded').split('\n'), null)!.stop!
        expect(await switched({ stop: second, to: account('default', 'codex') })).toBe('done')
        const theirs = switcher.state('agent-1'), told = said.length
        first(false)
        await settledDown()
        expect([switcher.state('agent-1'), said.length]).toEqual([theirs, told])
      })

      it('a wait another switch took over ends silently: no line, and its row is not touched', async () => {
        instead = [shows(UPDATE)]
        screenGone = async () => null
        expect(await switched({ stop: codexStop() })).toBe('done')
        await settledDown()
        expect([said, switcher.state('agent-1')]).toEqual([[], expect.objectContaining({ show: 'moved' })])
        expect(switcher.state('agent-1')).not.toMatchObject({ why: 'unsure' })
        expect(logged).not.toContain('[accounts] codex agent not told · update screen')
      })

      it('the message is dropped when the person wrote first', async () => {
        instead = [shows(UPDATE)]
        expect(await switched({ stop: codexStop() })).toBe('done')
        await vi.waitFor(() => { expect(screenWaits).toHaveLength(1) })
        // Their message, as Codex writes it once it has taken it.
        write(codexTurn(now).split('\n').slice(0, 3).join('\n') + '\n')
        does(IDLE)
        await settledDown()
        expect(said).toEqual([])
        expect(switcher.state('agent-1')).not.toMatchObject({ why: 'unsure' })
      })

      it('a turn that began first drops it too', async () => {
        instead = [shows(UPDATE)]
        expect(await switched({ stop: codexStop() })).toBe('done')
        await vi.waitFor(() => { expect(screenWaits).toHaveLength(1) })
        does(WORKING)
        await settledDown()
        expect(said).toEqual([])
      })

      it('when the time runs out it is not sent, its row says to check that it went on, and a line says why', async () => {
        instead = [shows(UPDATE)]
        screenGone = async () => false
        expect(await switched({ stop: codexStop() })).toBe('done')
        await vi.waitFor(() => { expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', why: 'unsure' }) })
        expect(said).toEqual([])
        expect(logged).toContain('[accounts] codex agent not told · update screen')
      })

      it('one the core does not take it from says to check that it went on', async () => {
        instead = [shows(UPDATE)]
        saying = [async () => 'rejected']
        expect(await switched({ stop: codexStop() })).toBe('done')
        does(IDLE)
        await told(1)
        await vi.waitFor(() => { expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', why: 'unsure' }) })
      })

      it('one that can\'t be looked at after its move is told nothing, and a line says why', async () => {
        instead = [shows(UPDATE)]
        let looks = 0
        vi.spyOn(door, 'look').mockImplementation(async ({ agentId }) => {
          if (looks++ === 2) throw failure('DAEMON_GONE')
          return agents.get(agentId)!.doing
        })
        expect(await switched({ stop: codexStop() })).toBe('done')
        await vi.waitFor(() => { expect(logged).toContain('[accounts] codex agent not told · DAEMON_GONE') })
        expect(said).toEqual([])
      })

      it('one moved again meanwhile is told nothing of the first move', async () => {
        instead = [shows(UPDATE)]
        expect(await switched({ stop: codexStop() })).toBe('done')
        agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(7) }
        does(IDLE)
        await settledDown()
        expect(said).toEqual([])
      })

      it('one that asked for itself and is back where it was is told that it stays once the screen is gone', async () => {
        writeFileSync(rowOf().transcriptPath!, codexTurn(NOW - MINUTE))
        const refuses: Look = { state: 'asks', dialog: 'other_account', commands: 0 }
        instead = [shows(refuses), async (_, as) => { does(IDLE); const ran = await as(); does(UPDATE); return ran }]
        const asking = ask({ to: account('b', 'codex'), named: true, stop: null, by: 'agent', self: true })
        if ('error' in asking) throw new Error(asking.error)
        switcher.turnEnded(rowOf(), false)
        expect(await asking.ended).toBe('went_back')
        expect(said).toEqual([])
        does(IDLE)
        await told(1)
        expect(said.map(({ text }) => text)).toEqual(['Still on default: b lab_refused'])
      })
    })

    it('the other app holds it on the way back too, as Windows names no holder: it waits there, on its own account', async () => {
      await codex()
      instead = [shows(refuses('open_elsewhere')), leaves(refuses('open_elsewhere'))]
      expect(await switched({ stop: codexStop() })).toBe('went_back')
      expect([restarts.length, pressed]).toEqual([2, []])
      expect(rowOf()).toMatchObject({ codexHome: folder('default', 'codex') })
      expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'two_panes' })
    })

    it.each([['open_elsewhere', 'two_panes'], ['other_account', 'lab_refused']] as const)(
      'a core that restarts no agent at its %s screen leaves it there: the row says why, and nothing is pressed', async (dialog, why) => {
        await codex()
        instead = [shows(refuses(dialog))]
        expect(await switched({ stop: codexStop() })).toBe('went_back')
        expect([restarts.length, pressed, said]).toEqual([2, [], []])
        expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why })
      })

    it('one that asked for itself and is back where it was, as Codex refused it there, is told once that it stays', async () => {
      await codex()
      writeFileSync(rowOf().transcriptPath!, codexTurn(NOW - MINUTE))
      instead = [shows(refuses('other_account')), leaves()]
      const asked = ask({ to: account('b', 'codex'), named: true, stop: null, by: 'agent', self: true })
      if ('error' in asked) throw new Error(asked.error)
      switcher.turnEnded(rowOf(), false)
      expect(await asked.ended).toBe('went_back')
      expect(said.map(({ text }) => text)).toEqual(['Still on default: b lab_refused'])
    })

    it('one Codex refused on the account it went to, and that stays there, is told nothing: it is not where it was', async () => {
      await codex()
      writeFileSync(rowOf().transcriptPath!, codexTurn(NOW - MINUTE))
      instead = [shows(refuses('other_account'))]
      const asked = ask({ to: account('b', 'codex'), named: true, stop: null, by: 'agent', self: true })
      if ('error' in asked) throw new Error(asked.error)
      switcher.turnEnded(rowOf(), false)
      expect(await asked.ended).toBe('went_back')
      expect([switcher.state('agent-1')?.why, said]).toEqual(['lab_refused', []])
    })

    it('a launch that ends is sent back by the core, and counted so', async () => {
      await codex()
      instead = [async () => ({ ran: 'old', sessionId: CODEX_ID })]
      expect(await switched({ stop: codexStop() })).toBe('went_back')
      expect(logged).toContain('[accounts] codex switch · tap · went back · launch')
      expect(wentBack).toEqual(['launch'])
    })
  })

  it('that never says its conversation is taken for the one it was asked for, 5 s later', async () => {
    await start('b')
    agent()
    instead = [async (_, as) => { const ran = await as(); agents.get('agent-1')!.row = { ...rowOf(), launch: { state: 'ready' } } as unknown as AgentView; return ran }]
    // A look at a busy computer takes its time, and is part of the 5 s.
    const { look } = door
    const looks = vi.spyOn(door, 'look').mockImplementation(async (row) => { await new Promise((resolve) => { setTimeout(resolve, SECOND) }); return look(row) })
    expect(await passing(switched())).toBe('done')
    expect(said).toHaveLength(1)
    expect(looks.mock.calls.length).toBeLessThan(8)
  })

  it.each<[string, number, () => void]>([
    ['as the core won\'t', 2, () => {}],
    ['as it runs on where it was', 2, () => { instead.push(async () => ({ ran: 'old', sessionId: idOf(7) })) }],
    ['as its files can\'t be copied back', 1, () => { did.copying = () => copies() === 2 ? { ok: false, why: 'failed' } : undefined }],
    ['as the step can\'t be saved', 1, () => { during(2, () => { unsaved.set('said', failure('ENOSPC')) }) }],
  ])('that can\'t be sent back, %s, is never said to be on the old account', async (_, asks, happens) => {
    await start('b')
    agent()
    instead = [strays]
    happens()
    expect(await switched()).toBe('went_back')
    expect([restarts.length, said, store.switches(now)]).toEqual([asks, [], []])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'unsure' })
  })

  it.each<[string, () => void]>([
    ['in another conversation', () => {}],
  ])('%s, and still on its way back past its time: its record stays until that is known', async (_, happens) => {
    await start('b')
    agent()
    const there = rowOf()
    instead = [strays, async () => {
      agents.get('agent-1')!.row = { ...rowOf(), launch: { state: 'ready', home: { home: null, transcriptPath: 'x' } } } as unknown as AgentView
      throw failure('RESTART_UNCONFIRMED')
    }]
    happens()
    const ended = switched()
    await until(() => restarts.length === 2)
    await vi.advanceTimersByTimeAsync(LANDS_MS)
    expect(await ended).toBe('went_back')
    expect([switcher.state('agent-1')?.why, ends]).toEqual(['unsure', []])
    expect(store.switches(now)).toMatchObject([{ step: 'restarting', said: true, creationId: restarts[1].creationId }])
    agents.set('agent-1', { row: there, doing: IDLE })
    await switcher.resume([there])
    await until(() => ends.length === 1)
    expect([switcher.state('agent-1')?.why, restarts.length, said]).toEqual(['went_back', 2, []])
  })

  it.each<[string, () => void, string]>([
    ['as it came back', () => {}, 'restarting'],
  ])('sent back %s by a core that goes away then is not said to be anywhere: its record stays', async (_, happens, step) => {
    await start('b')
    agent()
    instead = [strays, async () => { broken = 'rows'; throw failure('RESTART_UNCONFIRMED') }]
    happens()
    expect(await switched()).toBe('went_back')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'unsure' })
    expect([store.switches(now), ends]).toMatchObject([[{ step, said: true }], []])
  })

  it('is not told to go on hours later, as an agent that was closed meanwhile is opened', async () => {
    await start('b')
    const row = agent(), to = join(folder('b'), 'projects', '-work-app', basename(row.transcriptPath!))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, readFileSync(row.transcriptPath!))
    agents.get('agent-1')!.row = { ...row, claudeHome: folder('b'), transcriptPath: to }
    await store.saveSwitch({
      agentId: 'agent-1', engine: 'claude', stop: STOP, from: id('default'), to: id('b'), by: 'tap', named: false, self: false, mayEnd: 0,
      step: 'saying', said: false, creationId: 'made-up', inputId: 'program:made-up', at: NOW,
    })
    await open()
    now = NOW + 30 * MINUTE
    switcher.back(rowOf())
    await until(() => ends.length === 1)
    expect([said, switcher.state('agent-1')]).toEqual([[], { show: 'moved', why: 'unsure', stop: STOP, from: id('default'), to: id('b') }])
  })

  it('closed by the person as it came back is over, with nothing on its row', async () => {
    await start('b')
    agent()
    instead = [async (_, as) => { const ran = await as(); agents.delete('agent-1'); return ran }]
    expect(await switched()).toBe('done')
    expect([said, switcher.state('agent-1'), store.switches(now)]).toEqual([[], null, []])
  })

  // Nobody links the history of a folder the person linked, so "Try again" was never true of it (#6416).
  it.each([['Claude Code', 'to it'], ['Claude Code', 'from it'], ['Codex', 'to it'], ['Codex', 'from it']])('%s: a switch asked for %s, a linked folder with its own history, says so: nothing is closed or copied', async (engine, way) => {
    const [part, its] = engine === 'Codex' ? ['sessions', 'codex'] as const : ['projects', 'claude'] as const
    if (engine === 'Codex') await codex()
    else { await start('b'); agent() }
    unlinkSync(join(folder('b'), part))
    mkdirSync(join(folder('b'), part))
    const linked = store.list(its).find(({ home: at }) => at === folder('b'))!.id, standard = store.list(its)[0].id
    if (way === 'from it') {
      const row = rowOf(), transcriptPath = join(folder('b'), row.transcriptPath!.slice(row.transcriptPath!.lastIndexOf(`${sep}${part}${sep}`)))
      mkdirSync(dirname(transcriptPath), { recursive: true })
      writeFileSync(transcriptPath, readFileSync(row.transcriptPath!))
      agents.get('agent-1')!.row = { ...row, transcriptPath, ...(engine === 'Codex' ? { codexHome: folder('b') } : { claudeHome: folder('b') }) }
    }
    const [from, to] = way === 'to it' ? [standard, linked] : [linked, standard], before = readFileSync(rowOf().transcriptPath!, 'utf8')
    const goes = store.list(its).find(({ id: each }) => each === to)!, stop = engine === 'Codex' ? codexStop() : stopOf('agent-1')
    expect(await switcher.check(rowOf(), goes, 0, 'agent')).toEqual({ why: 'history_apart' })
    for (const over of [{ stop }, { stop: null, named: true }]) {
      expect(await switched({ to: goes, ...over })).toBe('refused')
      expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'history_apart', from, to })
    }
    // By itself it goes nowhere, and its row says nothing of a switch.
    expect(await switched({ by: 'auto', stop })).toBe('no_account')
    expect(switcher.state('agent-1')?.show).not.toBe('refused')
    expect([copies(), restarts, readFileSync(rowOf().transcriptPath!, 'utf8')]).toEqual([0, [], before])
    if (way === 'to it') expect(readdirSync(join(folder('b'), part))).toEqual([])
  })

  // Its conversations would not have the agent's until they are System default's (#5900): nothing is copied for it any more.
  it('takes no Codex account whose conversations are its own still: nothing is copied, and none is the next', async () => {
    await codex()
    for (const part of CODEX_HISTORY_FOLDERS) {
      rmSync(join(folder('b'), part))
      mkdirSync(join(folder('b'), part))
    }
    expect(await switched({ stop: codexStop() })).toBe('refused')
    expect(await switched({ by: 'auto', stop: codexStop() })).toBe('no_account')
    expect([copies(), restarts, readdirSync(join(folder('b'), 'sessions'))]).toEqual([0, [], []])
  })

  it('moves a Codex agent the same way', async () => {
    const path = await codex()
    expect(await switched({ stop: codexStop() })).toBe('done')
    expect(rowOf()).toMatchObject({ codexHome: folder('b'), transcriptPath: join(folder('b'), path) })
    expect(said).toHaveLength(1)
    expect(ends).toEqual([['codex', 'tap', 'done']])
  })
})

/** A stopped Codex agent on account `b`, its rollout there: System default's, by the account's links (codexHistory.ts). */
async function stoppedCodex(): Promise<{ row: AgentView; path: string }> {
  await codex()
  agents.clear()
  const path = `sessions/2026/12/19/rollout-2026-12-19T10-00-00-${CODEX_ID}.jsonl`, transcriptPath = join(folder('b'), path)
  writeFileSync(transcriptPath, codexTurn(NOW - MINUTE))
  const row = { agentId: 'agent-1', engine: 'codex', sessionId: CODEX_ID, transcriptPath, codexHome: folder('b'), registeredAt: 1, active: false } as unknown as AgentView
  return { row, path }
}

// An account taken off takes its stopped agents to System default (services/accounts.ts `remove`, #5895).
describe("a stopped agent's conversation, carried to another account", () => {
  it("Codex: its rollout is System default's already, and its place there is said", async () => {
    const { row, path } = await stoppedCodex()
    expect(await switcher.carry(row, account('b', 'codex'), account('default', 'codex'))).toEqual({ path: join(folder('default', 'codex'), path) })
    expect(readFileSync(join(folder('default', 'codex'), path), 'utf8')).toBe(readFileSync(row.transcriptPath!, 'utf8'))
    // Carried again, it is the same: nothing is written twice.
    expect(await switcher.carry(row, account('b', 'codex'), account('default', 'codex'))).toEqual({ path: join(folder('default', 'codex'), path) })
    expect([restarts, said]).toEqual([[], []])
  })

  it("Claude Code: its conversation is System default's already, under System default's own folder", async () => {
    await start('a')
    const row = { ...agent('agent-2', { on: 'a', n: 2 }), active: false }
    agents.delete('agent-2')
    const there = join(folder('default'), 'projects', '-work-app', `${idOf(2)}.jsonl`)
    expect(await switcher.carry(row, account('a'), account('default'))).toEqual({ path: there })
    expect(copies()).toBe(1)
  })

  // An engine writes a conversation's file at its first turn.
  it('one whose conversation was never written: nothing is copied, and its place there is said', async () => {
    const { row, path } = await stoppedCodex()
    rmSync(row.transcriptPath!)
    expect(await switcher.carry(row, account('b', 'codex'), account('default', 'codex'))).toEqual({ path: join(folder('default', 'codex'), path) })
    expect(copies()).toBe(0)
    expect(existsSync(join(folder('default', 'codex'), path))).toBe(false)
  })

  it('with no conversation has none to carry', async () => {
    await start('a')
    const row = { agentId: 'agent-3', engine: 'claude', sessionId: null, transcriptPath: null, claudeHome: folder('a'), active: false } as unknown as AgentView
    expect(await switcher.carry(row, account('a'), account('default'))).toEqual({ path: null })
    expect(copies()).toBe(0)
  })

  it("says why the copy wasn't made, in a switch's words", async () => {
    const { row } = await stoppedCodex()
    did.copying = () => ({ ok: false, why: 'disk' })
    expect(await switcher.carry(row, account('b', 'codex'), account('default', 'codex'))).toEqual({ why: 'disk' })
    did.copying = () => ({ ok: false, why: 'failed' })
    expect(await switcher.carry(row, account('b', 'codex'), account('default', 'codex'))).toEqual({ why: 'unsure' })
    // Its files can't be told, as when its folder doesn't answer.
    did.copying = () => { throw Object.assign(new Error('no answer'), { code: 'EIO' }) }
    expect(await switcher.carry(row, account('b', 'codex'), account('default', 'codex'))).toEqual({ why: 'unsure' })
    expect(logged).toContain('[accounts] codex conversation not carried · EIO')
  })
})

// The one way a stopped agent's record goes to System default: an account's Remove, and #5896's walk before it deletes a
// removed account's folder (stoppedToDefault.ts).
describe("an account's stopped agents, to System default", () => {
  /** What the core was asked, and [rows] as its records, which the core's own `agent_saved_home` moves: where it says a
   *  conversation is on System default is checked against where the copy put it. */
  let asked: [agentId: string, home: string][], rows: AgentView[]
  const core = createSavedHomeRequest({
    live: () => undefined,
    stopped: {
      get: (agentId) => (rows.find((row) => row.agentId === agentId) ?? null) as RegisteredSession | null,
      patch: (agentId, patch) => { rows = rows.map((row) => row.agentId === agentId ? { ...row, ...patch } as AgentView : row); return true },
      resumeReservedAt: () => null,
    },
    standard: async (engine) => folder('default', engine),
  })
  const toDefault = async (agentId: string, home: string) => {
    asked.push([agentId, home])
    const answer = await core({ agentId, home })
    if (answer.ok !== true) throw new Error(String(answer.error))
    return 'done' as const
  }
  const recordOf = (agentId: string) => rows.find((row) => row.agentId === agentId)!
  const move = (on: Account) => moveStoppedToDefault({ carry: switcher.carry, toDefault, now: () => now, log: (line) => logged.push(line) }, on as Account & { home: string }, rows)
  beforeEach(() => { asked = []; rows = [] })

  it('Claude Code and Codex: each record on System default, in its own conversation; twice is once', async () => {
    const { row: codexRow, path } = await stoppedCodex()
    await start('a')
    const claudeRow = { ...agent('agent-2', { on: 'a', n: 2 }), active: false }
    agents.delete('agent-2')
    rows = [claudeRow, codexRow]
    expect(await move(account('a'))).toEqual({ moved: ['agent-2'], stays: [] })
    expect(await move(account('b', 'codex'))).toEqual({ moved: ['agent-1'], stays: [] })
    expect(asked).toEqual([['agent-2', folder('a')], ['agent-1', folder('b', 'codex')]])
    // Each record is at the conversation the copy wrote: Claude Code's is the one file, through the account's links.
    expect([recordOf('agent-2'), recordOf('agent-1')]).toMatchObject([
      { claudeHome: null, transcriptPath: join(folder('default'), 'projects', '-work-app', `${idOf(2)}.jsonl`) },
      { codexHome: null, transcriptPath: join(folder('default', 'codex'), path) },
    ])
    expect(readFileSync(recordOf('agent-2').transcriptPath!, 'utf8')).toBe(readFileSync(claudeRow.transcriptPath!, 'utf8'))
    expect(readFileSync(recordOf('agent-1').transcriptPath!, 'utf8')).toBe(readFileSync(codexRow.transcriptPath!, 'utf8'))
    // Asked again, as #5896's walk may be after a Remove: nothing is on it any more.
    expect([await move(account('a')), await move(account('b', 'codex'))]).toEqual([{ moved: [], stays: [] }, { moved: [], stays: [] }])
    expect(asked).toHaveLength(2)
    expect(logged).toContain('[accounts] claude stopped agents to System default · 1')
  })

  it('one whose conversation was never written: on System default, where it would be', async () => {
    const { row, path } = await stoppedCodex()
    rmSync(row.transcriptPath!)
    rows = [row]
    expect(await move(account('b', 'codex'))).toEqual({ moved: ['agent-1'], stays: [] })
    expect(asked).toEqual([['agent-1', folder('b', 'codex')]])
    expect(recordOf('agent-1')).toMatchObject({ codexHome: null, transcriptPath: join(folder('default', 'codex'), path) })
  })

  it("one that can't be carried stays where it is, its record and files as they were, with why and what to keep", async () => {
    const { row } = await stoppedCodex()
    const before = readFileSync(row.transcriptPath!, 'utf8')
    rows = [row]
    did.copying = () => ({ ok: false, why: 'other_copy' })
    expect(await move(account('b', 'codex'))).toEqual({ moved: [], stays: [{ agentId: 'agent-1', why: 'other_copy', files: [row.transcriptPath] }] })
    expect([asked, rows, readFileSync(row.transcriptPath!, 'utf8')]).toEqual([[], [row], before])
    expect(logged).toContain('[accounts] codex stopped agents to System default · 0 · 1 stays')
  })

  // #5896's walk deletes none of a folder that one runs in: it is named.
  it('takes none that runs, is of another engine, or is on another home; one that runs on it stays', async () => {
    const { row } = await stoppedCodex()
    await start('a')
    rows = [{ ...row, active: true }, { ...row, agentId: 'other', codexHome: folder('a'), transcriptPath: join(folder('a'), 'x.jsonl') }]
    expect(await move(account('b', 'codex'))).toEqual({ moved: [], stays: [{ agentId: 'agent-1', why: 'running', files: [row.transcriptPath] }] })
    expect(await move({ ...account('b', 'codex'), engine: 'claude' })).toEqual({ moved: [], stays: [] })
    expect(asked).toEqual([])
  })

  // Stopped agents never hold Remove: a record the core doesn't move, or refuses to, stays where it is, its files kept.
  it('one the core does not move, or refuses to, stays where it is, and the others go on', async () => {
    const { row } = await stoppedCodex()
    rmSync(row.transcriptPath!)
    rows = [row, { ...row, agentId: 'refused' }, { ...row, agentId: 'agent-3' }]
    const answers: Record<string, () => Promise<'done' | 'elsewhere'>> = {
      'agent-1': async () => 'elsewhere', refused: async () => { throw new Error('UNAVAILABLE') },
    }
    const moving = await moveStoppedToDefault({ carry: switcher.carry, now: () => now, log: (line) => logged.push(line),
      toDefault: (agentId, ...rest) => answers[agentId]?.() ?? toDefault(agentId, ...rest) }, account('b', 'codex') as Account & { home: string }, rows)
    expect(moving).toEqual({ moved: ['agent-3'], stays: [
      { agentId: 'agent-1', why: 'unsure', files: [row.transcriptPath] }, { agentId: 'refused', why: 'unsure', files: [row.transcriptPath] },
    ] })
    expect(logged).toContain('[accounts] codex stopped agents to System default · 1 · 2 stays')
  })

  it('those past 64, or 2 minutes, stay where they are', async () => {
    await start('a')
    rows = Array.from({ length: 66 }, (_, i) => ({ agentId: `s${i}`, engine: 'claude', sessionId: null, transcriptPath: null, claudeHome: folder('a'), active: false }) as unknown as AgentView)
    const moved = await move(account('a'))
    expect([moved.moved.length, moved.stays]).toEqual([64, [{ agentId: 's64', why: 'later', files: [] }, { agentId: 's65', why: 'later', files: [] }]])
    rows = rows.map((row) => row.claudeHome === null ? row : { ...row, transcriptPath: join(folder('a'), 'projects', 'p', `${row.agentId}.jsonl`) } as AgentView)
    const slow = await moveStoppedToDefault({ carry: switcher.carry, now: () => now, log: () => {},
      toDefault: async (...args) => { now += 3 * MINUTE; return toDefault(...args) } }, account('a') as Account & { home: string }, rows)
    expect(slow).toEqual({ moved: ['s64'], stays: [{ agentId: 's65', why: 'later', files: [join(folder('a'), 'projects', 'p', 's65.jsonl')] }] })
  })
})

describe('a limit menu that Claude Code draws after the tap', () => {
  const MENU: Look = { state: 'asks', dialog: null, commands: 0 }

  it('is closed when it is seen, and the switch goes on', async () => {
    await start('b')
    agent()
    const close = vi.spyOn(door, 'closeLimitMenu').mockImplementationOnce(async () => { does(MENU); return null }).mockImplementationOnce(async () => { does(IDLE); return 'closed' })
    expect(await switched()).toBe('done')
    expect(close).toHaveBeenCalledTimes(2)
    expect(restarts).toHaveLength(1)
  })

  it('for a message that met the limit as the conversation was copied, is closed too', async () => {
    await start('b')
    agent()
    instead = [async () => { does(MENU); return { refused: 'asks' } }]
    const close = vi.spyOn(door, 'closeLimitMenu').mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockImplementationOnce(async () => { does(IDLE); return 'closed' })
    expect(await switched()).toBe('done')
    expect(close).toHaveBeenCalledTimes(3)
    expect(restarts).toHaveLength(2)
  })

  it('that is another question stays, and nothing is closed', async () => {
    await start('b')
    agent()
    does(MENU)
    expect(await switched()).toBe('refused')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'asks' })
    expect(restarts).toEqual([])
  })
})

describe("an agent that waits on the person's answer is none at work (#6023)", () => {
  const ASKS: Look = { state: 'asks', dialog: null, commands: 0 }, PERMISSION: Look = { ...ASKS, dialog: 'permission' }
  /** The limit's menu as Claude Code 2.1.357 can draw it: no row of it waits, so no form knows it. */
  const UNKNOWN = ['Stop and wait for limit to reset', "Don't continue automatically", 'Switch to usage credits']
  const KNOWN = ['Stop and wait for limit to reset', 'Wait here, then continue automatically at Dec 17 at 3:50pm', 'Upgrade your plan']
  const LINE = '[accounts] claude limit menu · not known'
  const pick = (over: Partial<Want> = {}): Partial<Want> => ({ to: account('b'), named: true, stop: null, ...over })
  const waits = (): Promise<void> => until(() => switcher.state('agent-1')?.show === 'waiting' && switcher.waits('agent-1') === 'turn')
  const refusedFor = (why: SwitchWhyOf['why']): object => ({ show: 'refused', from: id('default'), to: id('b'), why })
  const menusLogged = (): number => logged.filter((each) => each === LINE).length

  /** It stands at a menu of [rows], which the door closes when it is the limit's. */
  function stands(rows: string[]): void {
    does(ASKS)
    vi.spyOn(door, 'closeLimitMenu').mockImplementation(async () => {
      if (!limitMenuAnswer(rows, 'stop')) return 'unknown'
      does(IDLE)
      return 'closed'
    })
  }
  /** Its switch to `b`, asked by hand as it does [doing], waits; nobody follows its looks any more. */
  async function parked(doing: Look): Promise<{ ended: Promise<string> }> {
    await start('b')
    agent('agent-1', { lines: '' })
    does(doing)
    const { ended } = take(pick())
    await waits()
    await until(() => watching === 1)
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    await until(() => watching === 0)
    return { ended }
  }
  /** Its 30 minutes are over. */
  async function timeIsUp(): Promise<void> {
    now = NOW + 30 * MINUTE
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
  }
  /** Its next look answers once it is let go, or fails. */
  function held(): { asked: () => boolean; go: () => void } {
    let asked = false, go!: () => void
    const gone = new Promise<void>((resolve) => { go = resolve })
    vi.spyOn(door, 'look').mockImplementationOnce(async () => {
      asked = true
      await gone
      return ASKS
    })
    return { asked: () => asked, go }
  }

  it.each(['auto', 'tap'] as const)('at a limit menu that no form knows: a switch at the stop (%s) is refused, as it asks', async (by) => {
    await start('b')
    agent()
    stands(UNKNOWN)
    expect(await switched({ by })).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', stop: STOP, why: 'asks' })
    expect(ends).toEqual([['claude', by, 'refused']])
  })

  it('asked by hand waits, and moves once the question is answered and it rests', async () => {
    const { ended } = await parked(PERMISSION)
    expect(switcher.state('agent-1')).toEqual({ show: 'waiting', from: id('default'), to: id('b') })
    does(IDLE)
    switcher.turnEnded(rowOf(), false)
    expect(await ended).toBe('done')
  })

  // What it did as it began to wait says nothing of now.
  it.each<[string, Look, Look, 'asks' | 'waited']>([
    ['asks still', PERMISSION, PERMISSION, 'asks'], ['asks by then', WORKING, ASKS, 'asks'], ['works by then', PERMISSION, WORKING, 'waited'],
    ['works still', WORKING, WORKING, 'waited'], ['can\'t be read', PERMISSION, UNREADABLE, 'waited'],
  ])('30 minutes later one that %s is told for that', async (_, first, then, why) => {
    const { ended } = await parked(first)
    does(then)
    await timeIsUp()
    expect(await ended).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toEqual(refusedFor(why))
    // The turn it asks in ends once it is answered: the line and its Switch stay for that end, and go at the next.
    switcher.turnEnded(rowOf(), false)
    expect(switcher.state('agent-1')?.why).toBe(why)
    switcher.turnEnded(rowOf(), false)
    expect(switcher.state('agent-1')).toBeNull()
  })

  it('30 minutes later, with no answer about what it does, it waited', async () => {
    const { ended } = await parked(PERMISSION)
    vi.spyOn(door, 'look').mockRejectedValueOnce(failure('DISCONNECTED'))
    await timeIsUp()
    expect(await ended).toBe('refused')
    expect(switcher.state('agent-1')).toEqual(refusedFor('waited'))
  })

  it('cancelled as it is looked at for its end is cancelled, and nothing is said of it after', async () => {
    const { ended } = await parked(PERMISSION), look = held()
    await timeIsUp()
    await until(look.asked)
    expect(switcher.cancel('agent-1')).toBe(true)
    expect(await ended).toBe('refused')
    look.go()
    await until(() => store.switches(now).length === 0)
    expect([switcher.state('agent-1'), ends]).toEqual([null, []])
  })

  it('whose turn ends as it is looked at for its end moves', async () => {
    const { ended } = await parked(PERMISSION), look = held()
    await timeIsUp()
    await until(look.asked)
    does(IDLE)
    switcher.turnEnded(rowOf(), false)
    look.go()
    expect(await ended).toBe('done')
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('b') })
  })

  it('whose Now is being written as it is looked at for its end is switched by that Now', async () => {
    const { ended } = await parked(WORKING), look = held()
    await timeIsUp()
    await until(look.asked)
    let write!: () => void, isWriting = false
    const written = new Promise<void>((resolve) => { write = resolve })
    dying = async () => { isWriting = true; await written }
    const hurried = switcher.hurry('agent-1', 0)
    await until(() => isWriting)
    dying = async () => {}
    look.go()
    await new Promise((resolve) => { setImmediate(resolve) })
    expect(switcher.state('agent-1')?.show).toBe('waiting')
    write()
    expect(await hurried).toBe('ok')
    expect(await ended).toBe('done')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', stoppedTurn: true })
  })

  it('whose Now can\'t be written as it is looked at for its end has its end', async () => {
    const { ended } = await parked(WORKING), look = held()
    await timeIsUp()
    await until(look.asked)
    unsaved.set('waiting', failure('ENOSPC'))
    const hurried = switcher.hurry('agent-1', 0)
    look.go()
    await expect(hurried).rejects.toThrow()
    expect(await ended).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toEqual(refusedFor('asks'))
  })

  it.each<[string, () => void, 'asks' | 'busy', string]>([
    ['asks', () => { does(ASKS) }, 'asks', 'asks'], ['works', () => {}, 'busy', 'still at work'],
    ['can\'t be looked at', () => { does(ASKS); vi.spyOn(door, 'look').mockRejectedValueOnce(failure('DISCONNECTED')) }, 'busy', 'still at work'],
  ])('30 s after a Now whose Esc was taken, one that %s stays for that', async (_, happens, why, said_) => {
    const { ended } = await parked(WORKING)
    escaping = [async () => 'taken']
    await switcher.hurry('agent-1', 0)
    await until(() => watching === 1)
    happens()
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(await ended).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toEqual(refusedFor(why))
    expect(logged).toContain(`[accounts] claude switch · now · ${said_}`)
  })

  describe('a limit menu that no form knows', () => {
    it('is said and counted once a stop, whoever tries and however often', async () => {
      await start('b')
      agent()
      stands(UNKNOWN)
      await switched({ by: 'auto' })
      await switched()
      expect([menusLogged(), menus]).toEqual([1, 1])
      // By hand at that same stop, which its conversation names.
      const { ended } = take(pick())
      await waits()
      expect([menusLogged(), menus]).toEqual([1, 1])
      switcher.cancel('agent-1')
      await ended
      // The next stop is another.
      const at = NOW - SECOND
      write(limited(at))
      await switched({ stop: stopOf('agent-1', at) })
      expect([menusLogged(), menus]).toEqual([2, 2])
    })

    it('by hand is counted for the stop its conversation ends at', async () => {
      await start('b')
      agent()
      stands(UNKNOWN)
      take(pick())
      await waits()
      expect([menusLogged(), menus]).toEqual([1, 1])
      switcher.cancel('agent-1')
    })

    it('is counted too where the person had answered that stop on its row', async () => {
      await start('b')
      agent()
      await store.handle(stopOf())
      stands(UNKNOWN)
      take(pick())
      await waits()
      expect([menusLogged(), menus]).toEqual([1, 1])
      switcher.cancel('agent-1')
    })

    it('is any menu once its conversation went on past the stop its switch was asked at', async () => {
      await start('b')
      agent('agent-1', { lines: `${limited(NOW - MINUTE)}${asked('go on', NOW - SECOND)}` })
      stands(UNKNOWN)
      expect(await switched({ by: 'auto' })).toBe('refused')
      expect([menusLogged(), menus]).toEqual([0, 0])
    })

    it('is any menu once the limit its conversation ends at has reset', async () => {
      await start('b')
      agent()
      now = stopOf().resetsAt!
      stands(UNKNOWN)
      take(pick())
      await waits()
      expect([menusLogged(), menus]).toEqual([0, 0])
      switcher.cancel('agent-1')
    })

    it('away from a limit is any menu: nothing is said or counted', async () => {
      await start('b')
      agent('agent-1', { lines: '' })
      stands(UNKNOWN)
      take(pick())
      await waits()
      expect([menusLogged(), menus]).toEqual([0, 0])
      switcher.cancel('agent-1')
    })

    it('is none that is known, and no question of the agent\'s own', async () => {
      await start('b')
      agent()
      stands(KNOWN)
      expect(await switched()).toBe('done')
      agent('agent-2', { n: 2 })
      does(ASKS, 'agent-2')
      vi.spyOn(door, 'closeLimitMenu').mockResolvedValue(null)
      expect(await switched({ row: rowOf('agent-2') })).toBe('refused')
      expect([menusLogged(), menus]).toEqual([0, 0])
    })

    it('at a stop that can\'t be read counts nothing, and the switch goes on as without it', async () => {
      await start('b')
      const { transcriptPath } = agent()
      stands(UNKNOWN)
      rmSync(transcriptPath!)
      take(pick())
      await waits()
      expect([menusLogged(), menus]).toEqual([0, 0])
      switcher.cancel('agent-1')
    })
  })
})

// #6018: at its limit Claude Code 2.1.357 draws its menu with another last row, and an account's switch was refused `busy`
// behind it. The door closes it as the core's line has it (coreDoor.ts), by its first row alone.
describe("Claude Code's limit menu of usage credits", () => {
  const STOP_ROW = 'Stop and wait for limit to reset'
  const MENUS: Array<[string, string[]]> = [
    ["#6018's pane", [STOP_ROW, 'Wait here, then continue automatically at Dec 26 at 8am', 'Switch to usage credits']],
    ['2.1.357 out of usage credits', [STOP_ROW, 'Wait here, then continue automatically at Dec 26 at 8am',
      'Add funds to continue with usage credits']],
  ]
  /** The answers the core was asked to type into the agent's pane. */
  let typed: unknown[]
  /** The menu of [rows] in the agent's pane, as the core tells a line that opens; its answer closes it. */
  const drawn = (rows: string[]): void => {
    typed = []
    const MENU: Look = { state: 'asks', dialog: null, commands: 0 }
    does(MENU)
    const { closeLimitMenu } = createCoreDoor(async (asked) => {
      const asks = agents.get('agent-1')!.doing === MENU
      if (asks) asked?.('agent-1', { requestId: 'q_1', questions: [{ key: 'What do you want to do?', q: 'What do you want to do?', options: rows, multi: false }] })
      return { machineId: 'm1', close: () => {}, request: async (type: string, payload?: Record<string, unknown>) => {
        if (type === 'agent_close') return { activity: agents.get('agent-1')!.doing === MENU ? 'needs_input' : 'idle' }
        typed.push((payload as { answers?: unknown }).answers)
        does(IDLE)
        return { ok: true }
      } }
    })
    vi.spyOn(door, 'closeLimitMenu').mockImplementation(async (row) => { did.calls.push('closeLimitMenu'); return closeLimitMenu(row) })
  }

  it.each(MENUS)('with automatic switching (%s): it moves by itself, the menu closed by its first row, and is told to go on', async (_, rows) => {
    await start('b')
    agent()
    drawn(rows)
    expect(await switched({ by: 'auto' })).toBe('done')
    expect(typed).toEqual([{ 'What do you want to do?': STOP_ROW }])
    expect(rowOf().transcriptPath).toContain(folder('b'))
    expect(said).toEqual([{ agentId: 'agent-1', text: MESSAGE, inputId: expect.any(String) }])
  })

  it.each(MENUS)('by hand (%s): it moves at once, the menu closed by its first row', async (_, rows) => {
    await start('b')
    agent()
    drawn(rows)
    expect(await switched()).toBe('done')
    expect(typed).toEqual([{ 'What do you want to do?': STOP_ROW }])
    expect(rowOf().transcriptPath).toContain(folder('b'))
    expect(said).toEqual([{ agentId: 'agent-1', text: MESSAGE, inputId: expect.any(String) }])
  })
})

describe('the message', () => {
  const SCREEN: Look = { state: 'asks', dialog: 'account', commands: 0 }
  /** The core's restart, and what is so once the new engine is there. */
  const then = (happens: () => void): typeof instead[0] => async (_, as) => { const ran = await as(); happens(); return ran }

  it.each<[string, () => void]>([
    ['is at work, on what was held meanwhile', () => { instead = [then(() => { does(WORKING) })] }],
    ['has one of the person\'s on its way, which its conversation doesn\'t show yet', () => { held = true }],
    ['began on one of the person\'s as the switch was saved, which its conversation doesn\'t show yet', () => { held = 'begun' }],
    ['went on by itself since the stop', () => { instead = [then(() => { write(line('assistant', 'the tests passed', NOW - SECOND)) })] }],
    ['was written to since the stop', () => { instead = [then(() => { write(asked('do this instead', NOW + 1)) })] }],
  ])('is not sent to an agent that %s', async (_, happens) => {
    await start('b')
    agent()
    happens()
    expect(await switched()).toBe('done')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', stop: STOP, from: id('default'), to: id('b') })
    expect([store.handled(STOP), store.pickedAt('agent-1')]).toEqual([true, NOW])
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
    ['it can\'t be known whether one is on its way', () => { held = failure('DISCONNECTED') }],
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
    expect(await switched({ stop: codexStop() })).toBe('done')
    expect(did.calls.at(-1)).toBe('say')
  })

  it('is sent when the person\'s own was refused at the limit too, as the agent was asked to move: that stop is the one it answers', async () => {
    await start('b')
    agent('agent-1', { lines: `${limited(NOW - MINUTE)}${limited(NOW - SECOND)}` })
    const { id: later } = stopOf('agent-1', NOW - SECOND)
    expect(later).not.toBe(STOP)
    expect(await switched()).toBe('done')
    expect(said).toHaveLength(1)
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moved', stop: later })
    expect(store.handled(later)).toBe(true)
  })

  it('an organization that keeps its conversations to itself refuses the message: the row says so there, and none is sent again', async () => {
    await start('b')
    agent()
    saying = [async () => { write(`${asked(MESSAGE, now)}${notAllowed(now + 1)}`); return 'unsure' }]
    expect(await switched()).toBe('server_refused')
    expect([said.length, restarts.length]).toEqual([1, 1])
    expect(rowOf().transcriptPath).toContain(folder('b'))
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: STOP, from: id('default'), to: id('b') })
  })

  // The core restarts no agent that stands at a question, and nothing answers this one but the person.
  it('Claude Code\'s account screen right after the restart: the row says that it is there, and none is sent', async () => {
    await start('b')
    agent()
    instead = [then(() => { does(SCREEN) })]
    expect(await switched()).toBe('server_refused')
    expect([restarts.length, said]).toEqual([1, []])
    expect(rowOf().transcriptPath).toContain(folder('b'))
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: STOP, from: id('default'), to: id('b') })
    // The stop that came along in the copy is not the new account's.
    expect([store.handled(STOP), store.pickedAt('agent-1'), store.switches(now)]).toEqual([true, 0, []])
    expect(ends).toEqual([['claude', 'tap', 'server_refused']])
  })

  it('Claude Code\'s account screen at the message: the same, and none is sent again', async () => {
    await start('b')
    agent()
    saying = [async () => { does(SCREEN); return 'taken' }]
    expect(await switched()).toBe('server_refused')
    expect([restarts.length, said.length]).toEqual([1, 1])
    expect(rowOf().transcriptPath).toContain(folder('b'))
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'lab_refused' })
    expect(store.switches(now)).toEqual([])
  })
})

describe('the first turn after a switch', () => {
  it('that an organization refuses in Claude Code is named on the row', async () => {
    await start('b')
    agent()
    // The person's own message carries the work on.
    held = true
    await switched()
    write(`${asked('do this instead', now + 1)}${notAllowed(now + 2)}`)
    switcher.turnEnded(rowOf(), true)
    await until(() => ends.length === 2)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: STOP, from: id('default'), to: id('b') })
    expect(ends.at(-1)).toEqual(['claude', 'tap', 'server_refused'])
    expect([restarts.length, said]).toEqual([1, []])
  })

  it('that ends in another error of Claude Code\'s is none of that: the line goes', async () => {
    await start('b')
    agent()
    held = true
    await switched()
    write(`${asked('do this instead', now + 1)}${notAllowed(now + 2).replace('oauth_org_not_allowed', 'server_error')}`)
    switcher.turnEnded(rowOf(), true)
    await until(() => switcher.state('agent-1') === null)
    expect(ends).toHaveLength(1)
  })

  const stop = codexStop()
  /** The turn the message began ends [with] that error, or none. */
  const turn = (with_?: string): void => {
    write(codexTurn(now + 1, with_))
    switcher.turnEnded(rowOf(), with_ !== undefined)
  }

  it('that Codex\'s server refuses is named on the row: no restart, no message, and it counts', async () => {
    await codex()
    expect(await switched({ stop })).toBe('done')
    changed = []
    // Two that end at once are one refusal.
    turn('bad_request')
    switcher.turnEnded(rowOf(), true)
    await until(() => ends.length === 2 && vi.getTimerCount() === 0)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: stop.id, from: id('default', 'codex'), to: id('b', 'codex') })
    expect([restarts.length, said.length, changed]).toEqual([1, 1, ['agent-1']])
    expect(ends).toEqual([['codex', 'tap', 'done'], ['codex', 'tap', 'server_refused']])
    // It stays until a turn goes well.
    turn('bad_request')
    expect(switcher.state('agent-1')).toMatchObject({ why: 'lab_refused' })
    turn()
    expect(switcher.state('agent-1')).toBeNull()
  })

  // #5860: the 0.7.78 run's cli-e2e, where the turn the message to go on began ended in Codex's error 2 ms before the
  // switch did: that turn was counted for the switch, and nobody read it.
  it('that Codex\'s server refuses before the switch has ended is named on the row too', async () => {
    await codex()
    saying = [async () => { turn('bad_request'); return 'taken' }]
    expect(await switched({ stop })).toBe('done')
    await until(() => ends.length === 2)
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'lab_refused', stop: stop.id, from: id('default', 'codex'), to: id('b', 'codex') })
    expect(ends).toEqual([['codex', 'tap', 'done'], ['codex', 'tap', 'server_refused']])
  })

  it('that ends in an error before the switch has ended, in a conversation that can\'t be read, says nothing', async () => {
    await codex()
    saying = [async () => {
      switcher.turnEnded({ ...rowOf(), transcriptPath: join(dirname(rowOf().transcriptPath!), 'gone.jsonl') }, true)
      return 'taken'
    }]
    expect(await switched({ stop })).toBe('done')
    await until(() => logged.some((text) => text.includes('codex turn not read')))
    expect([switcher.state('agent-1')?.show, ends.length]).toEqual(['moved', 1])
  })

  it('that ends well before the switch has ended leaves it moved', async () => {
    await codex()
    saying = [async () => { turn(); return 'taken' }]
    expect(await switched({ stop })).toBe('done')
    expect([switcher.state('agent-1')?.show, ends]).toEqual(['moved', [['codex', 'tap', 'done']]])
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
    await until(() => switcher.state('agent-1') === null)
  })

  it('of an agent that was never switched is nothing', async () => {
    await start('b')
    agent()
    switcher.turnEnded(rowOf(), true)
    expect([switcher.state('agent-1'), changed]).toEqual([null, []])
  })
})

describe('a login that no longer works (#6030)', () => {
  /** The last line of what Claude Code 2.1.357 wrote [at] as its renewal was refused, or as one met a 500 (stops.spec.ts). */
  const captured = (name: string) => (at: number): string => {
    const last = readFileSync(new URL(`./__fixtures__/stops/claude-2.1.357-${name}.jsonl`, import.meta.url), 'utf8').trim().split('\n').at(-1)!
    return `${JSON.stringify({ ...JSON.parse(last), timestamp: new Date(at).toISOString() })}\n`
  }
  const expired = captured('login-expired'), failed = captured('login-401')
  /** An error that ends a turn of Claude Code's [at], with [over] its own. */
  const error = (over: object) => (at: number): string => line('assistant', 'API Error', at, { isApiErrorMessage: true, ...over })
  /** The message to go on was taken there, and its turn ended in [refusal]. */
  const refuses = (refusal = expired) => async (agentId: string): Promise<'unsure'> => {
    write(`${asked(MESSAGE, now)}${refusal(now + 1)}`, agentId)
    // The time goes on: what comes after it is later.
    now += 2
    return 'unsure'
  }
  const on = (agentId = 'agent-1'): string => basename(rowOf(agentId).claudeHome ?? 'default')
  const marked = (): string[] => [...store.needsSignIn('claude')]
  const restartedInto = (agentId = 'agent-1'): string[] => restarts.filter(({ row }) => row.agentId === agentId).map(({ home: into }) => basename(into ?? 'default'))

  it('with the automatic setting on, the agent goes on to the next account, and is told to go on there', async () => {
    await start('b', 'c')
    agent()
    automaticOn = true
    saying = [refuses()]
    expect(await switched({ by: 'auto' })).toBe('refused')
    await until(() => ends.length === 2)
    expect([on(), restartedInto(), said.map(({ text }) => text)]).toEqual(['c', ['b', 'c'], [MESSAGE, MESSAGE]])
    expect(ends).toEqual([['claude', 'auto', 'refused'], ['claude', 'auto', 'done']])
    expect(whys).toEqual(['login_expired'])
    expect(marked()).toEqual([id('b')])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', stop: STOP, from: id('b'), to: id('c') })
    expect(store.switches(now)).toEqual([])
    expect(remade).toBe(1)
    expect(logged).toContain('[accounts] claude switch · auto · refused · login_expired')
  })

  it('the others skip that account: none goes there again', async () => {
    await start('b', 'c')
    agent()
    agent('agent-2', { n: 2 })
    automaticOn = true
    saying = [refuses()]
    await switched({ by: 'auto' })
    await until(() => ends.length === 2)
    expect(await switched({ row: rowOf('agent-2'), by: 'auto' })).toBe('done')
    expect([restartedInto('agent-1'), restartedInto('agent-2')]).toEqual([['b', 'c'], ['c']])
    expect(await switcher.next('claude', { key: keyOf('default'), model: OPUS })).toMatchObject({ to: { id: id('c') } })
  })

  it('with none left it stays, and its row says to sign in there; counted as refused, not done', async () => {
    await start('b')
    agent()
    automaticOn = true
    saying = [refuses()]
    expect(await switched({ by: 'auto' })).toBe('refused')
    expect([on(), restartedInto(), said.length]).toEqual(['b', ['b'], 1])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'login_expired', stop: STOP, from: id('default'), to: id('b') })
    expect([ends, whys, marked()]).toEqual([[['claude', 'auto', 'refused']], ['login_expired'], [id('b')]])
    expect(store.switches(now)).toEqual([])
  })

  it('asked for by a tap, it doesn\'t go on: its row says to sign in there', async () => {
    await start('b', 'c')
    agent()
    automaticOn = true
    saying = [refuses()]
    expect(await switched()).toBe('refused')
    expect([on(), restartedInto()]).toEqual(['b', ['b']])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'login_expired', stop: STOP, from: id('default'), to: id('b') })
    expect([ends, whys, marked()]).toEqual([[['claude', 'tap', 'refused']], ['login_expired'], [id('b')]])
  })

  it('with the automatic setting off, it doesn\'t go on either', async () => {
    await start('b', 'c')
    agent()
    saying = [refuses()]
    expect(await switched({ by: 'agent' })).toBe('refused')
    expect([restartedInto(), switcher.state('agent-1')?.why, marked()]).toEqual([['b'], 'login_expired', [id('b')]])
  })

  it('goes to two more accounts at most, and never to one that stop has been on', async () => {
    await start('b', 'c', 'd', 'e')
    agent()
    automaticOn = true
    saying = [refuses(), refuses(), refuses()]
    await switched({ by: 'auto' })
    await until(() => ends.length === 3)
    await until(() => switcher.state('agent-1')?.show === 'refused')
    expect(restartedInto()).toEqual(['b', 'c', 'd'])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'login_expired', stop: STOP, from: id('c'), to: id('d') })
    expect([ends.map(([, , end]) => end), whys, marked()]).toEqual([['refused', 'refused', 'refused'], ['login_expired', 'login_expired', 'login_expired'], [id('b'), id('c'), id('d')]])
  })

  it('goes to none that stop has been on, though it is signed in and has room', async () => {
    await start('b', 'c')
    agent()
    automaticOn = true
    // System default's week resets before c's, and no limit of it is kept: it would be the next but for that.
    const week = (hours: number): UsageWindow[] => [window(10, { window: 'seven_day', resetsAt: NOW + hours * HOUR })]
    for (const [name, hours] of [['b', 1], ['default', 2], ['c', 5]] as const) readings.set(keyOf(name), week(hours))
    expect(await switcher.next('claude', { key: keyOf('b'), model: OPUS })).toMatchObject({ to: { id: id('default') } })
    saying = [refuses()]
    await switched({ by: 'auto' })
    await until(() => ends.length === 2)
    expect(restartedInto()).toEqual(['b', 'c'])
  })

  // The refusal it stands at is in the conversation it takes along: only one written after its restart there is that account's.
  it.each([['takes none of it', 'rejected'], ['may have taken it', 'unsure']] as const)(
    'the next account, where the message to go on %s, is not marked for the refusal before it', async (_, answer) => {
      await start('b', 'c', 'd')
      agent()
      automaticOn = true
      saying = [refuses(), async () => answer]
      await switched({ by: 'auto' })
      await until(() => ends.length === 2)
      expect([marked(), restartedInto(), ends.map(([, , end]) => end)]).toEqual([[id('b')], ['b', 'c'], ['refused', 'done']])
    })

  it('a Now from an account whose login no longer works is not marked for that refusal where it goes', async () => {
    await start('b', 'c')
    agent('agent-1', { on: 'b', lines: `${asked('go on', NOW - MINUTE)}${expired(NOW - MINUTE + 1)}` })
    saying = [async () => 'rejected']
    expect(await switched({ to: account('c'), named: true, stop: null, now: true })).toBe('done')
    expect([marked(), restartedInto(), whys]).toEqual([[], ['c'], []])
  })

  it('a service that starts again between the message to go on and its refusal: marked all the same', async () => {
    await start('b')
    agent()
    // The message went in, and was refused, as the service ended.
    const ending = new Promise<void>((resolve) => {
      dying = async (step) => {
        if (step !== 'said') return
        write(`${asked(MESSAGE, now + 1)}${expired(now + 2)}`)
        resolve()
        await new Promise(() => {})
      }
    })
    void switched()
    await ending
    dying = async () => {}
    await open()
    await switcher.resume([rowOf()])
    await until(() => switcher.state('agent-1')?.why === 'login_expired')
    expect([marked(), restartedInto(), said, whys]).toEqual([[id('b')], ['b'], [], ['login_expired']])
  })

  // It can't go on as it is there: it waits for the sign-in as where none is left.
  it.each<[string, () => void]>([
    ['as it has unsent text', () => { does({ state: 'draft', dialog: null, commands: 0 }) }],
    ['as a folder doesn\'t answer', () => { elsewhereFails = failure('ETIMEDOUT') }],
  ])('the switch it goes on with, refused %s, leaves its row saying to sign in there, and it goes on after the sign-in', async (_, meanwhile) => {
    await start('b', 'c')
    agent()
    automaticOn = true
    saying = [async (agentId) => { const answer = await refuses()(agentId); meanwhile(); return answer }]
    await switched({ by: 'auto' })
    // Unsent text is waited for.
    await passing(until(() => ends.length === 2))
    expect([on(), restartedInto(), marked()]).toEqual(['b', ['b'], [id('b')]])
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'login_expired', stop: STOP, from: id('default'), to: id('b') })
    does(IDLE)
    elsewhereFails = null
    said = []
    await switcher.signedIn('claude', id('b'))
    expect([said.map(({ text }) => text), switcher.state('agent-1')]).toEqual([[MESSAGE], null])
  })

  // Two accounts may share one login, each in its own folder with its own renewal (#5899): the one refused there is marked.
  it('marks the account it was refused on, not its login: System default on the same login is still chosen', async () => {
    await start('b', 'c')
    agent('agent-1', { on: 'c' })
    automaticOn = true
    signedIn.set('b', signedIn.get('default')!)
    await store.setKey(id('b'), keyOf('default'))
    saying = [refuses()]
    expect(await switched({ by: 'agent', to: account('b'), named: true })).toBe('refused')
    await until(() => ends.length === 2)
    expect([on(), restartedInto(), marked(), ends.at(-1)]).toEqual(['default', ['b', 'default'], [id('b')], ['claude', 'auto', 'done']])
    expect(await switcher.next('claude', { key: keyOf('c'), model: OPUS })).toMatchObject({ to: { id: id('default') } })
  })

  it('the first turn that ends in it after the switch has ended: marked, and it goes on', async () => {
    await start('b', 'c')
    agent()
    automaticOn = true
    held = true
    expect(await switched({ by: 'auto' })).toBe('done')
    write(`${asked('do this instead', now + 1)}${expired(now + 2)}`)
    switcher.turnEnded(rowOf(), true)
    await until(() => ends.length === 3)
    held = false
    expect([on(), restartedInto(), marked()]).toEqual(['c', ['b', 'c'], [id('b')]])
    expect([ends, whys]).toEqual([[['claude', 'auto', 'done'], ['claude', 'auto', 'refused'], ['claude', 'auto', 'done']], ['login_expired']])
  })

  it('a service that starts again on the way neither tries an account again nor loses the mark', async () => {
    await start('b', 'c')
    agent()
    automaticOn = true
    saying = [refuses()]
    let records = 0
    // It ends as the switch it goes on with copies the conversation.
    const ending = new Promise<void>((resolve) => { dying = async (step) => { if (step === 'copying' && ++records === 2) { resolve(); await new Promise(() => {}) } } })
    void switched({ by: 'auto' })
    await ending
    expect(store.switches(now)).toMatchObject([{ agentId: 'agent-1', step: 'copying', from: id('b'), to: id('c'), tried: [id('default'), id('b')], by: 'auto' }])
    dying = async () => {}
    await open()
    expect(marked()).toEqual([id('b')])
    await switcher.resume([rowOf()])
    await until(() => on() === 'c' && !store.switches(now).length)
    expect(restartedInto()).toEqual(['b', 'c'])
    expect(said.map(({ text }) => text)).toEqual([MESSAGE, MESSAGE])
    expect(marked()).toEqual([id('b')])
  })

  it.each<[string, (at: number) => string, string]>([
    ['a network error', error({ error: 'unknown' }), 'done'],
    ['an overload', error({ error: 'server_error', apiErrorStatus: 529 }), 'done'],
    ['a limit', (at) => limited(at).split('\n')[1]! + '\n', 'done'],
    ['an organization\'s refusal', notAllowed, 'server_refused'],
    ['a 401 the server passed on', failed, 'done'],
  ])('%s marks nothing, and the switch ends as it does today', async (_, refusal, end) => {
    await start('b', 'c')
    agent()
    automaticOn = true
    saying = [refuses(refusal)]
    expect(await switched({ by: 'auto' })).toBe(end)
    expect([on(), restartedInto(), said.length, marked(), whys]).toEqual(['b', ['b'], 1, [], end === 'done' ? [] : ['lab_refused']])
  })

  it.each<[string, (at: number) => string]>([['a network error', error({ error: 'unknown' })], ['a 401 the server passed on', failed]])(
    'at the first turn after the switch, %s marks nothing either', async (_, refusal) => {
      await start('b', 'c')
      agent()
      automaticOn = true
      held = true
      await switched({ by: 'auto' })
      write(`${asked('do this instead', now + 1)}${refusal(now + 2)}`)
      switcher.turnEnded(rowOf(), true)
      await until(() => switcher.state('agent-1') === null)
      expect([ends.length, marked(), restartedInto()]).toEqual([1, [], ['b']])
    })

  describe('the mark goes', () => {
    /** Agent 1 stands on `b`, whose login no longer works; the automatic setting can't take it on. */
    async function stands(): Promise<void> {
      await start('b')
      agent()
      saying = [refuses()]
      await switched()
      said = []
    }

    it('as that account is signed in to again: the agent is told to go on, and its row clears', async () => {
      await stands()
      await switcher.signedIn('claude', id('b'))
      expect([said[0].text, switcher.state('agent-1'), marked()]).toEqual([MESSAGE, null, []])
      expect(said[0].inputId).toMatch(/^program:[0-9a-f-]{36}$/)
    })

    it('with no word to an agent that went on by itself meanwhile', async () => {
      await stands()
      write(asked('go on', now + 5))
      await switcher.signedIn('claude', id('b'))
      expect([said, switcher.state('agent-1')]).toEqual([[], null])
    })

    it('nor to one at work', async () => {
      await stands()
      does(WORKING)
      await switcher.signedIn('claude', id('b'))
      expect([said, switcher.state('agent-1')]).toEqual([[], null])
    })

    it('as a turn of the agent there works: its row clears', async () => {
      await stands()
      write(asked('go on', now + 5))
      const rings = remade
      switcher.turnEnded(rowOf(), false)
      await until(() => remade > rings)
      expect([switcher.state('agent-1'), said, marked()]).toEqual([null, [], []])
    })

    it('not as a turn there fails again', async () => {
      await stands()
      switcher.turnEnded(rowOf(), true)
      expect([switcher.state('agent-1')?.why, marked()]).toEqual(['login_expired', [id('b')]])
    })

    it('as a turn works of an agent moved there', async () => {
      await start('b')
      agent()
      await switched()
      // Another agent's turn there failed meanwhile.
      await store.loginExpired('claude', id('b'), 'agent-9', null)
      switcher.turnEnded(rowOf(), false)
      await until(() => remade === 1)
      expect(marked()).toEqual([])
    })

    // As after a /login in its pane: the account works again, whoever was on it and whatever Harness remembers (#6030).
    it.each([['as it runs', false], ['after the service started again', true]])(
      'as a turn works of any agent on that account, one never switched too, %s; that account\'s mark alone', async (_, again) => {
        await start('b', 'c')
        agent('agent-1', { on: 'b' })
        agent('agent-2', { on: 'default', n: 2 })
        await store.loginExpired('claude', id('b'), 'agent-9', null)
        await store.loginExpired('claude', id('c'), 'agent-9', null)
        if (again) await open()
        switcher.turnEnded(rowOf('agent-2'), false)
        switcher.turnEnded(rowOf(), true)
        switcher.turnEnded(rowOf(), false)
        await until(() => remade === 1)
        expect([marked(), said]).toEqual([[id('c')], []])
      })

    it('after the service started again: the row comes back, and the sign-in tells the agent to go on once', async () => {
      await stands()
      const rings = remade
      await open()
      expect(switcher.state('agent-1')).toBeNull()
      await switcher.resume([rowOf()])
      // The dial rang as it was refused: none again.
      expect([switcher.state('agent-1'), remade, ends.length]).toEqual([{ show: 'refused', why: 'login_expired', to: id('b') }, rings, 1])
      await switcher.resume([rowOf()])
      await switcher.signedIn('claude', id('b'))
      await switcher.signedIn('claude', id('b'))
      expect([said.map(({ text }) => text), switcher.state('agent-1'), marked()]).toEqual([[MESSAGE], null, []])
    })

    it('tells each agent on that account that stands at that refusal, one Harness never switched too, once', async () => {
      await stands()
      agent('agent-2', { on: 'b', n: 2, lines: `${asked('go on', now)}${expired(now + 1)}` })
      agent('agent-3', { on: 'default', n: 3, lines: `${asked('go on', now)}${expired(now + 1)}` })
      await switcher.signedIn('claude', id('b'))
      expect(said.map(({ agentId, text }) => [agentId, text]).sort()).toEqual([['agent-1', MESSAGE], ['agent-2', MESSAGE]])
      expect(switcher.state('agent-1')).toBeNull()
    })

    // The PO: Not now holds. The next hook, or opening the agent, changes its row; its sign-in line stays away. The
    // sign-in still tells the agent to go on. A daemon that starts again may show it once more.
    it('a Not now holds as its row changes, and the sign-in still tells the agent to go on', async () => {
      await stands()
      const { stop } = switcher.state('agent-1')!
      expect(switcher.dismiss('agent-1', stop)).toBe(true)
      const changedRow = { ...rowOf(), model: 'another-model' }
      switcher.back(changedRow)
      await switcher.resume([changedRow])
      switcher.back(rowOf())
      await switcher.resume([rowOf()])
      expect(switcher.state('agent-1')).toBeNull()
      await switcher.signedIn('claude', id('b'))
      expect([said.map(({ text }) => text), switcher.state('agent-1'), marked()]).toEqual([[MESSAGE], null, []])
    })

    // After a restart the core finds its agents later, one by one: each that stands at that refusal has its row back then.
    it.each<[string, (row: AgentView) => AgentView[]]>([
      ['as it doesn\'t run yet', (row) => [{ ...row, active: false }]],
      ['as it isn\'t there yet', () => []],
    ])('after the service started again, the row comes back once the core finds the agent, %s at the resume', async (_, listed) => {
      await stands()
      await open()
      await switcher.resume(listed(rowOf()))
      expect(switcher.state('agent-1')).toBeNull()
      switcher.back(rowOf())
      await until(() => switcher.state('agent-1') !== null)
      expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'login_expired', to: id('b') })
    })

    // Only a turn read to have worked shows that login works.
    it('not as a turn ends whose conversation can\'t be read', async () => {
      await start('b', 'c')
      agent('agent-1', { on: 'b' })
      agent('agent-2', { on: 'c', n: 2 })
      for (const name of ['b', 'c']) await store.loginExpired('claude', id(name), 'agent-9', null)
      switcher.turnEnded(rowOf(), null)
      switcher.turnEnded(rowOf('agent-2'), false)
      await until(() => remade === 1)
      expect(marked()).toEqual([id('b')])
    })

    it('not where it wasn\'t marked: nobody is told', async () => {
      await stands()
      await switcher.signedIn('claude', id('default'))
      expect([said, switcher.state('agent-1')?.why]).toEqual([[], 'login_expired'])
    })

    it('a resume gives no row to an agent that went on by itself, nor to one on an account that isn\'t marked', async () => {
      await stands()
      agent('agent-2', { on: 'default', n: 2, lines: `${asked('go on', now)}${expired(now + 1)}` })
      write(asked('go on', now + 5))
      await open()
      await switcher.resume([rowOf(), rowOf('agent-2')])
      expect([switcher.state('agent-1'), switcher.state('agent-2')]).toEqual([null, null])
    })
  })
})

describe('what a switch came to is taken off the row', () => {
  it('once the person has read it, by the stop it was for', async () => {
    await start('b')
    agent()
    does({ state: 'draft', dialog: null, commands: 0 })
    await passing(switched())
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'draft', stop: STOP })
    expect([switcher.dismiss('agent-1', 'another'), switcher.dismiss('agent-2', STOP)]).toEqual([false, false])
    changed = []
    expect(switcher.dismiss('agent-1', STOP)).toBe(true)
    expect([switcher.state('agent-1'), changed]).toEqual([null, ['agent-1']])
    expect(switcher.dismiss('agent-1', STOP)).toBe(false)
  })

  it('but not one that is under way', async () => {
    await start('b')
    agent()
    const { ended } = take()
    expect(switcher.dismiss('agent-1', STOP)).toBe(false)
    expect(await ended).toBe('done')
  })
})

/** A step that waits until it is let go, and whether it has begun. */
function gate(): { wait: () => Promise<void>; go: () => void; begun: () => boolean } {
  let go!: () => void, begun = false
  const open = new Promise<void>((resolve) => { go = resolve })
  return { wait: () => { begun = true; return open }, go: () => { go() }, begun: () => begun }
}
const take = (over: Partial<Want> = {}): { state: string; ended: Promise<string> } => {
  const taken = ask(over)
  if ('error' in taken) throw new Error(taken.error)
  return taken
}
const restarted = (): string[] => restarts.map(({ row, home: into }) => `${row.agentId} ${into === null ? 'default' : basename(into)}`)

describe('two at once', () => {
  /** An agent of its own whose copy holds the queue until it is let go. */
  function busyWith(agentId = 'agent-9'): { first: Promise<string>; held: ReturnType<typeof gate> } {
    const row = agent(agentId, { n: 9 }), held = gate()
    did.copying = async (files) => { if ((files as SessionFiles).transcript.from.includes(idOf(9))) await held.wait() }
    return { first: take({ row }).ended, held }
  }

  it('a tap that comes twice is one switch, at whatever step the second one comes', async () => {
    await start('b')
    agent()
    const copying = gate(), restarting = gate()
    did.copying = copying.wait
    instead = [async (_, as) => { await restarting.wait(); return as() }]
    const { ended } = take()
    expect(ask()).toEqual({ error: 'ALREADY' })
    for (const each of [copying, restarting]) {
      await until(each.begun)
      expect(ask()).toEqual({ error: 'ALREADY' })
      each.go()
    }
    expect(await ended).toBe('done')
    expect([restarts.length, said.length, ends.length]).toEqual([1, 1, 1])
    // Once it is over, another is another.
    expect(ask()).toMatchObject({ state: 'moving' })
    await until(() => ends.length === 2)
  })

  it('go one after another, a tap first, then an agent\'s ask, then an automatic one', async () => {
    await start('b')
    const { first, held } = busyWith()
    await until(held.begun)
    const all = (['auto', 'agent', 'tap', 'auto', 'tap'] as const).map((by, i) => take({ row: agent(`agent-${i}`, { n: i + 1 }), by }).ended)
    held.go()
    await Promise.all([first, ...all])
    expect(restarted()).toEqual(['agent-9 b', 'agent-2 b', 'agent-4 b', 'agent-1 b', 'agent-0 b', 'agent-3 b'])
    expect(said).toHaveLength(6)
  })

  it.each<[SwitchBy, object, 'moving' | 'waiting']>([
    ['tap', {}, 'moving'], ['auto', {}, 'moving'], ['agent', { named: true }, 'moving'], ['agent', { named: true, self: true }, 'waiting'],
  ])('one by %s %o that waits behind another is shown as ever, and has touched nothing until it goes to its account', async (by, over, show) => {
    await start('b')
    const { first, held } = busyWith()
    agent()
    await until(held.begun)
    expect(switcher.waits('agent-9')).toBe(null)
    const copying = gate()
    const { state, ended } = take({ by, ...(by === 'auto' ? {} : { to: account('b') }), ...over })
    expect([state, switcher.state('agent-1')?.show, switcher.waits('agent-1')]).toEqual([show, show, 'queue'])
    did.copying = copying.wait
    changed.length = 0
    held.go()
    await first
    await until(copying.begun)
    expect([switcher.state('agent-1')?.show, switcher.waits('agent-1')]).toEqual(['moving', null])
    // Whoever tells of it is told.
    expect(changed).toContain('agent-1')
    copying.go()
    expect(await ended).toBe('done')
    expect(switcher.waits('agent-1')).toBe(null)
  })

  it('one that waited for its turn\'s end stands in the queue from that very moment, and whoever tells of it is told', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take({ to: account('b'), named: true, stop: null })
    await until(() => switcher.state('agent-1')?.show === 'waiting')
    expect(stands).toEqual(['agent-1 moving queue', 'agent-1 waiting turn'])
    const { first, held } = busyWith()
    await until(held.begun)
    write(line('assistant', 'done', now))
    does(IDLE)
    stands = []
    switcher.turnEnded(rowOf(), false)
    expect(stands).toEqual(['agent-1 waiting queue'])
    held.go()
    await first
    expect(await ended).toBe('done')
    expect(stands.filter((each) => each.startsWith('agent-1'))).toEqual(['agent-1 waiting queue', 'agent-1 moving null', 'agent-1 moved null'])
  })

  it('one that comes to its turn in the queue as its agent works again waits for that turn\'s end', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take({ to: account('b'), named: true, stop: null })
    await until(() => switcher.state('agent-1')?.show === 'waiting')
    stands = []
    switcher.rests('agent-1')
    await until(() => stands.length === 2)
    expect(stands).toEqual(['agent-1 waiting queue', 'agent-1 waiting turn'])
    switcher.cancel('agent-1')
    expect(await ended).toBe('refused')
  })

  /** One picked by name whose agent works again just as the core is to restart it; [then], as that is on the disk. */
  async function worksAgain(then: () => void): Promise<{ ended: Promise<string> }> {
    await start('b')
    agent()
    let records = 0
    dying = async (step) => { if (step === 'waiting' && ++records === 2) then() }
    instead = [async () => { does(WORKING); return { refused: 'working' } }]
    return take({ to: account('b'), named: true, stop: null })
  }

  it('one whose agent works again before it was closed waits for that turn\'s end, as one that moves no more', async () => {
    const { ended } = await worksAgain(() => {})
    await until(() => switcher.state('agent-1')?.show === 'waiting')
    expect(stands).toEqual(['agent-1 moving queue', 'agent-1 moving null', 'agent-1 waiting turn'])
    switcher.cancel('agent-1')
    expect(await ended).toBe('refused')
  })

  it('and stands in the queue again when that turn is over by then, which is told', async () => {
    const { ended } = await worksAgain(() => { does(IDLE); switcher.rests('agent-1') })
    expect(await ended).toBe('done')
    expect(stands).toEqual(['agent-1 moving queue', 'agent-1 moving null', 'agent-1 moving queue', 'agent-1 moving null', 'agent-1 moved null'])
  })

  it('a tap takes the place of an automatic one that waits for its turn', async () => {
    await start('b')
    const { first, held } = busyWith()
    agent()
    const automatic = take({ by: 'auto' })
    const tap = take()
    expect(await automatic.ended).toBe('refused')
    held.go()
    expect(await Promise.all([first, tap.ended])).toEqual(['done', 'done'])
    expect(restarted()).toEqual(['agent-9 b', 'agent-1 b'])
    expect(ends).toEqual([['claude', 'tap', 'done'], ['claude', 'tap', 'done']])
    expect(store.pickedAt('agent-1')).toBe(NOW)
  })

  it('a tap while an automatic one copies: that copy ends first, and one switch comes of both', async () => {
    await start('b')
    agent()
    const copying = gate()
    let under = 0, most = 0
    did.copying = async (files) => {
      most = Math.max(most, ++under)
      if (copies() === 1) await copying.wait()
      under--
      return files && undefined
    }
    const automatic = take({ by: 'auto' })
    await until(copying.begun)
    const tap = take()
    expect(await automatic.ended).toBe('refused')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'moving' })
    copying.go()
    expect(await tap.ended).toBe('done')
    expect([most, copies(), restarts.length, said.length]).toEqual([1, 2, 1, 1])
    expect([ends, store.switches(now)]).toEqual([[['claude', 'tap', 'done']], []])
  })

  it.each<[SwitchBy, SwitchBy, string]>([
    ['auto', 'agent', 'takes it'], ['agent', 'tap', 'takes it'], ['tap', 'agent', 'ALREADY'], ['tap', 'auto', 'ALREADY'], ['agent', 'auto', 'ALREADY'], ['auto', 'auto', 'ALREADY'],
  ])('of one that waits (%s), a later ask (%s): %s', async (first, second, what) => {
    await start('b')
    const { first: other, held } = busyWith()
    agent()
    const one = take({ by: first })
    const two = ask({ by: second })
    held.go()
    if ('error' in two) expect([two.error, await one.ended]).toEqual([what, 'done'])
    else expect(['takes it', await one.ended, await two.ended]).toEqual([what, 'refused', 'done'])
    await other
    expect(restarted()).toEqual(['agent-9 b', 'agent-1 b'])
  })

  it.each<[string, Partial<Want>, () => void, object]>([
    ['the agents can\'t be listed', {}, () => { broken = 'rows' }, { why: 'went_back' }],
    ['it isn\'t known what a session launches with', {}, () => { broken = 'env' }, { why: 'went_back' }],
    ['the core won\'t follow the agent', {}, () => { vi.spyOn(door, 'settled').mockRejectedValueOnce(failure('WATCH_REFUSED')) }, { why: 'went_back' }],
    ['the core won\'t look at the agent', { named: true }, () => { vi.spyOn(door, 'look').mockRejectedValueOnce(failure('DISCONNECTED')) }, { why: 'went_back' }],
    ['its menu can\'t be closed', {}, () => { vi.spyOn(door, 'closeLimitMenu').mockRejectedValueOnce(failure('DISCONNECTED')) }, { why: 'went_back' }],
    ['the conversation is gone', {}, () => { rmSync(rowOf().transcriptPath!) }, { why: 'went_back' }],
  ])('ends as %s: one line by its kind, nothing closed, and the next one goes on', async (_, over, breaks, state) => {
    await start('b')
    agent()
    const first = take({ ...over, ...(over.named ? { to: account('b') } : {}) })
    breaks()
    expect(await first.ended).toBe('went_back')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', ...state })
    untouched()
    broken = null
    expect(await switched({ row: agent('agent-2', { n: 2 }) })).toBe('done')
    expect(logged.filter((text) => /failed at/.test(text))).toEqual([expect.stringMatching(/claude switch failed at (waiting|copying) · (DISCONNECTED|EIO|WATCH_REFUSED|ENOENT)$/)])
    expect(store.switches(now)).toEqual([])
  })

  it('a record that stays on the disk once its switch is over changes nothing: the next start finds it done', async () => {
    await start('b')
    agent()
    unsaved.set('end', failure('EIO'))
    expect(await switched()).toBe('done')
    unsaved.clear()
    expect(store.switches(now)).toHaveLength(1)
    await open()
    await switcher.resume([rowOf()])
    await until(() => !store.switches(now).length)
    expect([restarts.length, said.length, switcher.state('agent-1')]).toEqual([1, 1, { show: 'moved', stop: STOP, from: id('default'), to: id('b') }])
  })

  it('what the rows said last is kept for the last 256 agents', async () => {
    await start('b')
    unsaved.set('waiting', failure('EIO')).set('end', failure('EIO'))
    agent('agent-0')
    for (let i = 0; i <= 256; i++) {
      const row = { ...rowOf('agent-0'), agentId: `agent-${i}` }
      await take({ row }).ended
    }
    expect(['agent-0', 'agent-1', 'agent-256'].map((agentId) => switcher.state(agentId)?.show)).toEqual([undefined, 'refused', 'refused'])
  }, 60_000)

  it('once the agent is about to be closed, its switch is the one', async () => {
    await start('b')
    agent()
    const restarting = gate()
    instead = [async (_, as) => { await restarting.wait(); return as() }]
    const { ended } = take({ by: 'auto' })
    await until(restarting.begun)
    expect([ask(), switcher.cancel('agent-1')]).toEqual([{ error: 'ALREADY' }, false])
    switcher.dropAutomatic()
    restarting.go()
    expect(await ended).toBe('done')
  })

  it('the automatic ones are dropped when the setting goes off, but for the one that is being restarted', async () => {
    await start('b')
    const copying = gate()
    did.copying = copying.wait
    const all = ['agent-1', 'agent-2'].map((agentId, i) => take({ row: agent(agentId, { n: i + 1 }), by: 'auto' }))
    const tap = take({ row: agent('agent-3', { n: 3 }) })
    await until(copying.begun)
    switcher.dropAutomatic()
    expect(await Promise.all(all.map(({ ended }) => ended))).toEqual(['refused', 'refused'])
    copying.go()
    expect(await tap.ended).toBe('done')
    expect(restarted()).toEqual(['agent-3 b'])
    expect(['agent-1', 'agent-2'].map((agentId) => switcher.state(agentId))).toEqual([null, null])
    expect([store.switches(now), ends.length]).toEqual([[], 1])
  })
})

describe('cancelled', () => {
  /** Each step before the restart, as it is under way. */
  const STEPS: [string, (held: ReturnType<typeof gate>) => void][] = [
    ['as it looks at the agent', (held) => { does(WORKING); held.wait = async () => {}; held.begun = () => watching === 1 }],
    ['as the limit\'s menu is closed', (held) => {
      does(WORKING)
      vi.spyOn(door, 'closeLimitMenu').mockImplementationOnce(async () => { await held.wait(); return 'closed' })
    }],
    ['as the account is read', (held) => { usage.set('b', async () => { await held.wait(); return null }) }],
    ['as the setup is brought', (held) => { did.preparing = held.wait }],
    ['as it copies', (held) => { did.copying = held.wait }],
  ]

  it.each(STEPS)('%s: nothing is closed, and it leaves no trace', async (_, hold) => {
    await start('b')
    const other = agent('agent-2', { n: 2 })
    agent()
    const held = gate()
    hold(held)
    const { ended } = take()
    const next = take({ row: other })
    await until(() => held.begun())
    expect(switcher.cancel('agent-1')).toBe(true)
    expect([switcher.state('agent-1'), switcher.cancel('agent-1')]).toEqual([null, false])
    expect(await ended).toBe('refused')
    held.go()
    expect(await next.ended).toBe('done')
    untouched()
    expect(restarted()).toEqual(['agent-2 b'])
    expect(store.switches(now)).toEqual([])
    expect([store.handled(STOP), store.pickedAt('agent-1'), ends.length]).toEqual([false, 0, 1])
    expect(switcher.state('agent-1')).toBeNull()
  })

  it.each(STEPS)('%s, and asked for again at once: the second one is the switch', async (_, hold) => {
    await start('b')
    agent()
    const held = gate()
    hold(held)
    const { ended } = take()
    await until(() => held.begun())
    switcher.cancel('agent-1')
    const again = take()
    does(IDLE)
    held.go()
    expect([await ended, await again.ended]).toEqual(['refused', 'done'])
    expect([restarts.length, said.length, ends.length, store.switches(now)]).toEqual([1, 1, 1, []])
  })

  it.each(STEPS)('not, but the agent is closed %s: the switch is over', async (_, hold) => {
    await start('b')
    const row = agent()
    const held = gate()
    hold(held)
    const { ended } = take()
    await until(() => held.begun())
    agents.delete('agent-1')
    for (const wake of [...heard]) wake()
    held.go()
    expect(await ended).toBe('refused')
    expect([agents.size, said, switcher.state('agent-1'), store.switches(now)]).toEqual([0, [], null, []])
    expect(readFileSync(row.transcriptPath!, 'utf8')).toContain('first')
  })

  it('of an agent that isn\'t switched is nothing', async () => {
    await start('b')
    agent()
    expect([switcher.cancel('agent-1'), changed]).toEqual([false, []])
  })

  it('and its record can\'t be taken off the disk: it is over all the same', async () => {
    await start('b')
    agent()
    const held = gate()
    did.copying = held.wait
    const { ended } = take()
    await until(held.begun)
    unsaved.set('end', failure('ENOSPC'))
    expect(switcher.cancel('agent-1')).toBe(true)
    held.go()
    expect(await ended).toBe('refused')
    await until(() => logged.some((text) => text.includes('ENOSPC')))
    unsaved.clear()
    expect(await take({ row: agent('agent-2', { n: 2 }) }).ended).toBe('done')
    untouched()
  })
})

describe('an agent at work that was picked an account for', () => {
  const pick = (name = 'b', over: Partial<Want> = {}): Partial<Want> => ({ to: account(name), named: true, stop: null, ...over })
  const waits = (agentId = 'agent-1'): Promise<void> => until(() => switcher.state(agentId)?.show === 'waiting')
  /** Its turn ends, at its limit or not. */
  function ends_(lines: string, agentId = 'agent-1'): void {
    write(lines, agentId)
    does(IDLE, agentId)
    switcher.turnEnded(rowOf(agentId), false)
  }

  it('waits for the turn\'s end in no place of the queue, and then moves with no message', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    expect(switcher.state('agent-1')).toEqual({ show: 'waiting', from: id('default'), to: id('b') })
    expect(switcher.waits('agent-1')).toBe('turn')
    expect(store.switches(now)).toMatchObject([{ agentId: 'agent-1', step: 'waiting', named: true, to: id('b') }])
    expect(await take({ row: agent('agent-2', { n: 2 }) }).ended).toBe('done')
    untouched()
    expect(copies()).toBe(1)
    now += MINUTE
    ends_(line('assistant', 'done', now))
    expect(await ended).toBe('done')
    expect(restarted()).toEqual(['agent-2 b', 'agent-1 b'])
    expect(said.map(({ agentId }) => agentId)).toEqual(['agent-2'])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('b') })
  })

  it('that asks the person something waits too', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does({ state: 'asks', dialog: 'permission', commands: 0 })
    const { ended } = take(pick())
    await waits()
    ends_('')
    expect(await ended).toBe('done')
  })

  // The look said it worked, or asked, or couldn't be read, though it was at rest by then, or its screen drew the work a moment
  // longer than any change was pushed: no turn end came, and it waited 30 minutes for nothing (#5849).
  it.each<[string, Look, string]>([
    ['at work', WORKING, 'working'],
    ['at a question', { state: 'asks', dialog: 'permission', commands: 0 }, 'asks'],
    ['that can\'t be read', UNREADABLE, 'unreadable'],
  ])('%s that comes to rest with no turn end heard of moves, as its looks are followed: it says once why it waits', async (_, doing, why) => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(doing)
    const { ended } = take(pick())
    if (doing === UNREADABLE) {
      await until(() => watching === 1)
      await vi.advanceTimersByTimeAsync(30 * SECOND)
    }
    await waits()
    expect(logged.filter((each) => each.includes(' waits'))).toEqual([`[accounts] claude switch · tap · waits · ${why}`])
    does(IDLE)
    await until(() => restarts.length === 1)
    expect(await ended).toBe('done')
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('b') })
  })

  it('still at work once its looks were followed for 30 s waits on with no watch left, and its turn\'s end moves it', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    await until(() => watching === 1)
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    await until(() => watching === 0)
    expect([switcher.waits('agent-1'), vi.getTimerCount(), heard.size]).toEqual(['turn', 1, 0])
    ends_('')
    expect(await ended).toBe('done')
  })

  it('and its turn ends on the limit: it is told to go on, and that stop is answered', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    now += MINUTE
    ends_(limited(now))
    expect(await ended).toBe('done')
    expect(said).toMatchObject([{ agentId: 'agent-1', text: MESSAGE }])
    const stop = switcher.state('agent-1')!.stop!
    expect(stop).toMatch(/^[0-9a-f]{16}$/)
    expect(store.handled(stop)).toBe(true)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['was answered', async () => { await store.handle(stopOf()) }],
    ['was before the person\'s last pick', () => store.pickFor('agent-1', NOW)],
  ])('is not told to go on for a limit that %s', async (_, happens) => {
    await start('b')
    agent()
    await happens()
    expect(await switched(pick())).toBe('done')
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).not.toHaveProperty('stop')
  })

  it.each<[string, Look, object]>([
    ['unsent text', { state: 'draft', dialog: null, commands: 0 }, { why: 'draft' }],
    ['background commands', { state: 'idle', dialog: null, commands: 1 }, { why: 'commands', commands: 1 }],
  ])('with %s at the turn\'s end stays, and the row says why', async (_, doing, why) => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    does(doing)
    switcher.turnEnded(rowOf(), false)
    expect(await passing(ended)).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', from: id('default'), to: id('b'), ...why })
  })

  it.each([['its own model', 'gpt-5.3-codex-spark', 1], ['another model', 'gpt-5.5', 0]])('whose Codex limit bears the name of %s, as its row has it', async (_, model, messages) => {
    await codex()
    const limits = { limit_name: 'GPT-5.3-Codex-Spark', primary: { used_percent: 100, window_minutes: 300, resets_at: (NOW + HOUR) / 1000 } }
    const token = { timestamp: new Date(NOW - MINUTE).toISOString(), type: 'event_msg', payload: { type: 'token_count', rate_limits: limits } }
    const lines = codexTurn(NOW - MINUTE, 'usage_limit_exceeded').trimEnd().split('\n')
    writeFileSync(rowOf().transcriptPath!, `${[...lines.slice(0, -1), JSON.stringify(token), lines.at(-1)].join('\n')}\n`)
    agents.get('agent-1')!.row = { ...rowOf(), model }
    expect(await switched({ to: account('b', 'codex'), named: true, stop: null })).toBe('done')
    // Under another name it isn't known whose limit it was: no stop to go on from.
    expect(said).toHaveLength(messages)
    expect('stop' in switcher.state('agent-1')!).toBe(messages === 1)
  })

  // A Codex agent asks through the same check as a Claude Code one (#5900), so a paused account is no agent's there too (#5904).
  it('a Codex account the person paused: an agent\'s ask is refused paused, the person\'s goes', async () => {
    await codex()
    await store.pause('codex', keyOf('b'), true)
    expect(await switcher.check(rowOf(), account('b', 'codex'), 0, 'agent')).toEqual({ why: 'paused' })
    expect(await switcher.check(rowOf(), account('b', 'codex'), 0, 'tap')).toBeNull()
  })

  it('waits 30 minutes at most, by one timer for all that wait', async () => {
    await start('b')
    for (const n of [1, 2]) {
      agent(`agent-${n}`, { n, lines: '' })
      does(WORKING, `agent-${n}`)
    }
    const first = take({ ...pick(), row: rowOf('agent-1') })
    await waits('agent-1')
    now += 10 * MINUTE
    const second = take({ ...pick(), row: rowOf('agent-2') })
    await waits('agent-2')
    // Once their looks were followed for 30 s.
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    await until(() => watching === 0)
    expect(vi.getTimerCount()).toBe(1)
    now = NOW + 30 * MINUTE
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    expect(await first.ended).toBe('refused')
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', from: id('default'), to: id('b'), why: 'waited' })
    expect([switcher.state('agent-2')?.show, vi.getTimerCount()]).toEqual(['waiting', 1])
    untouched()
    // The row still says it once the turn that took so long is over, and no longer after the next one.
    switcher.turnEnded(rowOf('agent-1'), false)
    expect(switcher.state('agent-1')?.why).toBe('waited')
    switcher.turnEnded(rowOf('agent-1'), false)
    expect(switcher.state('agent-1')).toBeNull()
    now += 10 * MINUTE
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(await second.ended).toBe('refused')
    expect(ends).toEqual([['claude', 'tap', 'refused'], ['claude', 'tap', 'refused']])
    expect(store.switches(now)).toEqual([])
  })

  it('cancelled while it waits never moves, also when its turn ends', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    expect(switcher.cancel('agent-1')).toBe(true)
    expect(await ended).toBe('refused')
    ends_('')
    expect(await take({ row: agent('agent-2', { n: 2 }) }).ended).toBe('done')
    untouched()
    expect([switcher.state('agent-1'), store.switches(now)]).toEqual([null, []])
  })

  it('and then another one: the last pick is the one, picked twice it is one', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const first = take(pick('b'))
    await waits()
    expect(ask(pick('b'))).toEqual({ error: 'ALREADY' })
    const second = take(pick('c'))
    expect(await first.ended).toBe('refused')
    await waits()
    // With its commands allowed to end it is another ask.
    const third = take(pick('c', { mayEnd: 1 }))
    expect(await second.ended).toBe('refused')
    await waits()
    does({ state: 'idle', dialog: null, commands: 1 })
    switcher.turnEnded(rowOf(), false)
    expect(await third.ended).toBe('done')
    expect(restarted()).toEqual(['agent-1 c'])
    expect(store.switches(now)).toEqual([])
  })

  it('by an agent gives way to the person\'s tap', async () => {
    await start('b', 'c')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const asked = take(pick('b', { by: 'agent' }))
    await waits()
    const tap = take(pick('c'))
    expect(await asked.ended).toBe('refused')
    await waits()
    ends_('')
    expect(await tap.ended).toBe('done')
    expect(restarted()).toEqual(['agent-1 c'])
  })

  it('that is on an account nobody knows by then stays', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    agents.get('agent-1')!.row = { ...rowOf(), claudeHome: join(home, 'gone') }
    ends_('')
    expect(await ended).toBe('refused')
    expect([copies(), restarts, switcher.state('agent-1')?.why]).toEqual([0, [], 'home_unknown'])
  })

  it('closed while it waits: over at the next word of it, with nothing on its row', async () => {
    await start('b')
    const row = agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    agents.delete('agent-1')
    switcher.turnEnded(row, true)
    expect(await ended).toBe('refused')
    expect([switcher.state('agent-1'), store.switches(now)]).toEqual([null, []])
  })

  it('whose turn ends as it is looked at is looked at again: that end is not lost', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const look = door.look
    const looking = vi.spyOn(door, 'look').mockImplementationOnce(async (row) => {
      const seen = await look(row)
      ends_('')
      return seen
    })
    expect(await take(pick()).ended).toBe('done')
    expect(looking.mock.calls.length).toBeGreaterThan(1)
    expect(restarts).toHaveLength(1)
  })

  it('that was cancelled stays so when the core is back before its record is gone', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    take(pick())
    await waits()
    expect(switcher.cancel('agent-1')).toBe(true)
    const back = switcher.resume([rowOf()])
    switcher.back(rowOf())
    await back
    await until(() => store.switches(now).length === 0)
    does(IDLE)
    switcher.turnEnded(rowOf(), false)
    expect([switcher.state('agent-1'), ends]).toEqual([null, []])
    untouched()
  })

  // The core has every agent as stopped until it found it again, and tells that each runs as it does.
  it('waits on while the core starts again, and goes on once its agent runs', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    const { row } = agents.get('agent-1')!
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    agents.get('agent-1')!.row = { ...row, active: false }
    does(IDLE)
    switcher.gone('agent-1')
    await switcher.resume([rowOf()])
    switcher.turnEnded(rowOf(), false)
    await until(() => switcher.state('agent-1')?.show === 'waiting' && switcher.waits('agent-1') === 'turn')
    untouched()
    agents.get('agent-1')!.row = row
    switcher.back(row)
    expect(await ended).toBe('done')
    expect(restarts).toHaveLength(1)
  })

  it('whose agent was closed keeps no account in use, and goes on once that is opened again', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    const { row } = agents.get('agent-1')!
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    expect(switcher.goingTo(id('b'))).toEqual(['agent-1'])
    agents.get('agent-1')!.row = { ...row, active: false }
    switcher.gone('agent-1')
    expect(switcher.goingTo(id('b'))).toEqual([])
    agents.get('agent-1')!.row = row
    does(IDLE)
    switcher.back(row)
    expect(await ended).toBe('done')
  })

  it('whose agent is found again as the wait is written goes on', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    const { row } = agents.get('agent-1')!, held = gate()
    instead = [async () => { agents.get('agent-1')!.row = { ...row, active: false }; return { refused: 'changed' } }]
    dying = async (step) => { if (step === 'waiting' && restarts.length === 1) await held.wait() }
    const { ended } = take(pick())
    await passing(until(held.begun))
    agents.get('agent-1')!.row = row
    switcher.back(row)
    held.go()
    expect(await ended).toBe('done')
  })

  it('at a question goes on once that was answered, though no turn ends', async () => {
    await start('b')
    agent()
    instead = [async (_, as) => { const ran = await as(); does({ state: 'asks', dialog: 'account', commands: 0 }); return ran }]
    await switched()
    const { ended } = take(pick('default'))
    await waits()
    const looks = did.calls.filter((call) => call === 'look').length
    switcher.rests('agent-1')
    await until(() => did.calls.at(-1) === 'look' && switcher.waits('agent-1') === 'turn')
    // Its prompt isn't drawn again yet.
    does(UNREADABLE)
    switcher.rests('agent-1')
    await until(() => watching === 1 && did.calls.at(-1) === 'settled')
    expect(did.calls.filter((call) => call === 'look')).toHaveLength(looks + 2)
    does(IDLE)
    switcher.rests('nobody')
    expect(await ended).toBe('done')
    expect(rowOf().claudeHome).toBeNull()
  })

  it('that is at work again once its turn ended waits for that turn too, and no longer for it', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    now += 20 * MINUTE
    switcher.turnEnded(rowOf(), false)
    await until(() => watching === 1 && did.calls.at(-1) === 'settled')
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    // Its looks are followed for 30 s more, as it waits again.
    await until(() => switcher.waits('agent-1') === 'turn')
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    await until(() => watching === 0)
    expect(store.switches(now)).toMatchObject([{ step: 'waiting', at: NOW }])
    now = NOW + 30 * MINUTE
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    expect(await ended).toBe('refused')
    untouched()
  })

  it('whose turn ended while the core was away goes on once it is back', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick())
    await waits()
    await switcher.resume([rowOf()])
    await until(() => switcher.state('agent-1')?.show === 'waiting' && switcher.waits('agent-1') === 'turn')
    does(IDLE)
    await switcher.resume([rowOf()])
    expect(await ended).toBe('done')
    expect(restarts).toHaveLength(1)
  })

  it('that starts a turn between the copy and the restart waits again, three copies in all', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    instead = Array.from({ length: 3 }, () => async () => { does(WORKING); return { refused: 'working' } as Restarted })
    const { ended } = take(pick())
    for (const n of [1, 2, 3]) {
      await until(() => restarts.length === n && (n === 3 || switcher.state('agent-1')?.show === 'waiting'))
      if (n < 3) expect(store.switches(now)).toMatchObject([{ step: 'waiting', at: NOW }])
      ends_('')
    }
    expect(await ended).toBe('refused')
    expect([copies(), switcher.state('agent-1')?.why, rowOf().claudeHome]).toEqual([3, 'busy', null])
  })

  it('that asked for itself waits at once, and is told to go on once it has moved', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const taken = take(pick('b', { by: 'agent', self: true }))
    expect(taken.state).toBe('waiting')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'waiting', to: id('b') })
    await until(() => store.switches(now).length === 1 && switcher.waits('agent-1') === 'turn')
    now += MINUTE
    ends_(asked('a word the person typed during the turn', now - 1) + line('assistant', 'switching', now))
    expect(await taken.ended).toBe('done')
    expect(said).toMatchObject([{ text: MESSAGE }])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', from: id('default'), to: id('b') })
  })

  it('goes back after its lab refused the conversation, though that account is at its limit', async () => {
    await start('b')
    agent()
    await store.cool([{ engine: 'claude', key: keyOf('default'), window: 'five_hour', until: NOW + HOUR, hitAt: NOW }], now)
    instead = [async (_, as) => { const ran = await as(); does({ state: 'asks', dialog: 'account', commands: 0 }); return ran }]
    expect(await switched()).toBe('server_refused')
    does(IDLE)
    expect(await switcher.check(rowOf(), account('default'), 0, 'tap')).toBeNull()
    expect(await switched(pick('default'))).toBe('done')
    expect(rowOf().claudeHome).toBeNull()
    // And to no other account at its limit, and only then.
    expect(await switched(pick('b'))).toBe('done')
    expect(await switched(pick('default'))).toBe('refused')
    expect(switcher.state('agent-1')).toMatchObject({ why: 'no_room' })
  })
})

// Codex says on its screen alone how many commands run, once its turn is over (#6127).
describe('a Codex with two background commands', () => {
  const picked = (over: Partial<Want> = {}): Partial<Want> => ({ to: account('b', 'codex'), named: true, stop: null, ...over })
  beforeEach(async () => {
    await codex()
    screens.set('agent-1', 2)
    commands.set('agent-1', null)
  })
  /** At work, and picked by name: the switch waits for its turn, and its row says that a Now stops its commands. */
  const parked = async (over: Partial<Want> = {}): Promise<{ ended: Promise<string> }> => {
    does(WORKING)
    const { ended } = take(picked(over))
    await until(() => switcher.state('agent-1')?.show === 'waiting' && switcher.waits('agent-1') === 'turn')
    expect(switcher.state('agent-1')).toMatchObject({ uncounted: true })
    return { ended }
  }
  /** Its turn ends, and that is heard before any look sees it at rest. */
  const turnEnds = (): void => {
    agents.get('agent-1')!.doing = IDLE
    switcher.turnEnded(rowOf(), false)
  }

  it('picked by name at work, is held once its turn ends, and goes once two may end', async () => {
    const { ended } = await parked()
    turnEnds()
    expect(await ended).toBe('refused')
    expect([restarts, said]).toEqual([[], []])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'commands', commands: 2 })
    expect(await switched(picked({ mayEnd: 2 }))).toBe('done')
    expect(restarts).toMatchObject([{ commandsMayEnd: 2 }])
  })

  it('tapped on a choice from before its screen said so, is held, and goes once two may end', async () => {
    const stop = codexStop()
    expect(await switched({ stop })).toBe('refused')
    expect([restarts, said]).toEqual([[], []])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'commands', commands: 2, stop: stop.id })
    expect(await switched({ stop, mayEnd: 2 })).toBe('done')
    expect(restarts).toMatchObject([{ commandsMayEnd: 2 }])
  })

  it('by the automatic switch goes without asking, and its restart is asked to end none', async () => {
    expect(await switched({ by: 'auto', stop: codexStop() })).toBe('done')
    expect(restarts).toMatchObject([{ commandsMayEnd: 0 }])
    expect(said.map(({ text }) => text)).toEqual([MESSAGE])
  })

  // The person's yes to a number ended them, and Move all's words say that each agent is told to start them again.
  describe('ended with the person\'s yes to their number', () => {
    it('is told that they may have stopped, at no limit too', async () => {
      write(codexTurn(NOW - SECOND))
      expect(await switched(picked({ mayEnd: 2 }))).toBe('done')
      expect(said.map(({ text }) => text)).toEqual([MAY_HAVE_STOPPED])
    })

    it('is told so with the message to go on, at its limit', async () => {
      expect(await switched({ stop: codexStop(), mayEnd: 2 })).toBe('done')
      expect(said.map(({ text }) => text)).toEqual([`${MESSAGE} ${MAY_HAVE_STOPPED}`])
    })

    it('is told nothing where none ran', async () => {
      screens.set('agent-1', 0)
      write(codexTurn(NOW - SECOND))
      expect(await switched(picked())).toBe('done')
      expect(said).toEqual([])
    })
  })

  // The button said that it stops the commands, with no number: that is the consent, however often the agent is looked at after.
  describe('told Now', () => {
    it('goes, also where its conversation grew as it was copied and it is looked at again', async () => {
      const { ended } = await parked()
      did.copying = () => {
        did.copying = () => undefined
        write(line('system', 'written late', now))
      }
      await switcher.hurry('agent-1', 0)
      expect(await ended).toBe('done')
      expect([copies(), pressed, restarts.map(({ commandsMayEnd }) => commandsMayEnd)]).toEqual([2, ['agent-1'], [0]])
    })

    // The end of its turn is heard while its screen still draws the work, so the look then on its way counts what the screen
    // draws. `harness switch --now` joins the switch that waits by the same Now.
    it.each(['tap', 'agent'] as const)('goes where it came while its agent was looked at already, asked for by %s', async (by) => {
      const { ended } = await parked({ by })
      switcher.turnEnded(rowOf(), false)
      await until(() => did.calls.at(-1) === 'settled' && watching === 1)
      expect(switcher.meets('agent-1', { to: account('b', 'codex'), by: 'agent', named: true, now: true })).toBe('same')
      expect(await switcher.hurry('agent-1', 0)).toBe('ok')
      does(IDLE)
      expect(await ended).toBe('done')
      expect([pressed, restarts.map(({ commandsMayEnd }) => commandsMayEnd)]).toEqual([[], [0]])
    })

    it('stops the turn of one that is at work again by then', async () => {
      const { ended } = await parked()
      switcher.turnEnded(rowOf(), false)
      await until(() => did.calls.at(-1) === 'settled' && watching === 1)
      await switcher.hurry('agent-1', 0)
      // At rest for that look alone.
      const look = door.look
      vi.spyOn(door, 'look').mockImplementationOnce(async (...asked) => { does(WORKING); return look(...asked) })
      does(IDLE)
      expect(await ended).toBe('done')
      expect([pressed, restarts.length]).toEqual([['agent-1'], 1])
    })

    it('goes with a service that starts again after its Esc', async () => {
      await parked()
      escaping = [() => new Promise(() => {})]
      void switcher.hurry('agent-1', 0)
      await until(() => pressed.length === 1)
      await open()
      agents.get('agent-1')!.doing = IDLE
      await switcher.resume([rowOf()])
      await until(() => ['moved', 'refused'].includes(switcher.state('agent-1')?.show ?? ''))
      expect(switcher.state('agent-1')).toMatchObject({ show: 'moved' })
    })

    it('goes at its turn\'s end where the pane did not take the Esc', async () => {
      const { ended } = await parked()
      escaping = [async () => 'rejected']
      await switcher.hurry('agent-1', 0)
      await until(() => pressed.length === 1 && switcher.waits('agent-1') === 'turn')
      turnEnds()
      expect(await ended).toBe('done')
      expect(restarts).toMatchObject([{ commandsMayEnd: 0 }])
    })
  })
})

describe('Now: a switch that waits for a turn stops it', () => {
  const pick = (over: Partial<Want> = {}): Partial<Want> => ({ to: account('b'), named: true, stop: null, ...over })
  const waits = (): Promise<void> => until(() => switcher.state('agent-1')?.show === 'waiting' && switcher.waits('agent-1') === 'turn')
  const MOVED = (): object => ({ show: 'moved', from: id('default'), to: id('b'), stoppedTurn: true })
  /** An agent at work whose switch to `b` waits for its turn. */
  async function parked(over: Partial<Want> = {}): Promise<{ ended: Promise<string> }> {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    const { ended } = take(pick(over))
    await waits()
    return { ended }
  }

  // Told to go on, as at a limit (#5926): a Now no longer leaves it waiting for the person.
  it('presses Esc once, and moves it at its rest: told to go on', async () => {
    const { ended } = await parked()
    expect(await switcher.hurry('agent-1', 0)).toBe('ok')
    expect(await ended).toBe('done')
    expect([pressed, restarted(), said.map(({ text }) => text)]).toEqual([['agent-1'], ['agent-1 b'], [MESSAGE]])
    expect(switcher.state('agent-1')).toEqual(MOVED())
    expect(readFileSync(rowOf().transcriptPath!, 'utf8')).toContain('[Request interrupted by user]')
    expect(store.switches(now)).toEqual([])
  })

  it('is on the disk before Esc is pressed', async () => {
    const { ended } = await parked()
    escaping = [async (agentId) => {
      expect(store.switches(now)).toMatchObject([{ agentId: 'agent-1', now: true, interrupted: true }])
      return stopsTurn(agentId)
    }]
    await switcher.hurry('agent-1', 0)
    expect(await ended).toBe('done')
  })

  it('pressed twice at once, or by a tap and an agent, stops the turn once and switches once', async () => {
    const { ended } = await parked()
    expect(switcher.meets('agent-1', { to: account('b'), by: 'agent', named: true, mayEnd: 0, now: true })).toBe('same')
    expect(await Promise.all([switcher.hurry('agent-1', 0), switcher.hurry('agent-1', 0)])).toEqual(['ok', 'ok'])
    expect(await switcher.hurry('agent-1', 0)).toBe('ok')
    expect(await ended).toBe('done')
    expect([pressed, restarted()]).toEqual([['agent-1'], ['agent-1 b']])
  })

  it('with no switch under way is not found', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    expect(await switcher.hurry('agent-1', 0)).toBe('NOT_FOUND')
    expect(pressed).toEqual([])
  })

  it('asked with the switch itself stops the turn at once', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    does(WORKING)
    expect(await take(pick({ by: 'agent', now: true })).ended).toBe('done')
    expect([pressed, restarted(), said.map(({ text }) => text)]).toEqual([['agent-1'], ['agent-1 b'], [MESSAGE]])
    expect(switcher.state('agent-1')).toEqual(MOVED())
  })

  it('names the background commands the waiting row would stop, and stops them once that many may', async () => {
    commands.set('agent-1', 2)
    const { ended } = await parked()
    expect(switcher.state('agent-1')).toEqual({ show: 'waiting', from: id('default'), to: id('b'), commands: 2 })
    // One more started since the row was read: nothing is pressed, and the row says how many now.
    commands.set('agent-1', 3)
    expect(await switcher.hurry('agent-1', 2)).toBe('ok')
    await until(() => switcher.state('agent-1')?.commands === 3 && switcher.waits('agent-1') === 'turn')
    expect([pressed, restarts, store.switches(now)[0]?.now]).toEqual([[], [], undefined])
    expect(logged).toContain('[accounts] claude switch · now · commands')
    expect(await switcher.hurry('agent-1', 3)).toBe('ok')
    // As the core counts them once the turn stopped.
    escaping = [async (agentId) => {
      write(line('user', '[Request interrupted by user]', now), agentId)
      does({ ...IDLE, commands: 3 }, agentId)
      return 'possibly'
    }]
    expect(await ended).toBe('done')
    expect(restarts.map(({ commandsMayEnd }) => commandsMayEnd)).toEqual([3])
    expect(switcher.state('agent-1')).toEqual({ ...MOVED(), commands: 3 })
    expect(said.map(({ text }) => text)).toEqual([`${MESSAGE} ${stopped('`job 1`, `job 2`, `job 3`')}`])
  })

  it("says where its background commands can't be counted, as on Windows, and its Now stops the turn all the same", async () => {
    commands.set('agent-1', null)
    const { ended } = await parked()
    const waiting = { show: 'waiting', from: id('default'), to: id('b'), uncounted: true }
    expect(switcher.state('agent-1')).toEqual(waiting)
    // An Esc the pane did not take parks it again, still uncounted.
    escaping = [async () => 'rejected']
    await switcher.hurry('agent-1', 0)
    await until(() => pressed.length === 1 && switcher.waits('agent-1') === 'turn')
    expect(switcher.state('agent-1')).toEqual(waiting)
    await switcher.hurry('agent-1', 0)
    expect(await ended).toBe('done')
    expect([pressed, switcher.state('agent-1')]).toEqual([['agent-1', 'agent-1'], MOVED()])
  })

  it('with an Esc the pane did not take waits for the turn again, and a later Now presses it again', async () => {
    const { ended } = await parked()
    escaping = [async () => 'rejected']
    await switcher.hurry('agent-1', 0)
    await until(() => pressed.length === 1 && switcher.waits('agent-1') === 'turn')
    expect([switcher.state('agent-1')?.show, restarts, store.switches(now)[0]]).toMatchObject(['waiting', [], { step: 'waiting' }])
    expect(store.switches(now)[0]).not.toHaveProperty('now')
    expect(store.switches(now)[0]).not.toHaveProperty('interrupted')
    expect(logged).toContain('[accounts] claude switch · now · not taken')
    await switcher.hurry('agent-1', 0)
    expect(await ended).toBe('done')
    expect(pressed).toEqual(['agent-1', 'agent-1'])
  })

  it('with an Esc that may have gone in presses none again, and moves once it rests', async () => {
    const { ended } = await parked()
    escaping = [async () => 'possibly']
    await switcher.hurry('agent-1', 0)
    await until(() => watching === 1)
    does(IDLE)
    expect(await ended).toBe('done')
    expect([pressed, switcher.state('agent-1')]).toEqual([['agent-1'], MOVED()])
  })

  it('still at work 30 s after its Esc was taken stays, and the row says it is busy', async () => {
    const { ended } = await parked()
    escaping = [async () => 'taken']
    await switcher.hurry('agent-1', 0)
    await until(() => watching === 1)
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(await ended).toBe('refused')
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', from: id('default'), to: id('b'), why: 'busy' })
    expect([pressed, ends]).toEqual([['agent-1'], [['claude', 'tap', 'refused']]])
  })

  it('taken up by a service that starts again after Esc was pressed presses none again', async () => {
    await parked()
    escaping = [() => new Promise(() => {})]
    void switcher.hurry('agent-1', 0)
    await until(() => pressed.length === 1)
    await open()
    await switcher.resume([rowOf()])
    await until(() => watching === 1)
    does(IDLE)
    await until(() => switcher.state('agent-1')?.show === 'moved' && said.length === 1)
    expect([pressed, restarted(), said.map(({ text }) => text)]).toEqual([['agent-1'], ['agent-1 b'], [MESSAGE]])
    expect(switcher.state('agent-1')).toEqual(MOVED())
  })

  it("on an agent's own switch tells it to go on too", async () => {
    const { ended } = await parked({ by: 'agent', self: true })
    await switcher.hurry('agent-1', 0)
    expect(await ended).toBe('done')
    expect([pressed, said.map(({ text }) => text)]).toEqual([['agent-1'], [MESSAGE]])
    expect(switcher.state('agent-1')).toEqual(MOVED())
  })

  it("on an agent's own switch that stays tells it nothing either", async () => {
    const { ended } = await parked({ by: 'agent', self: true })
    escaping = [async () => 'taken']
    await switcher.hurry('agent-1', 0)
    await until(() => watching === 1)
    await vi.advanceTimersByTimeAsync(30 * SECOND)
    expect(await ended).toBe('refused')
    expect(said).toEqual([])
  })

  it('says a command that did not stop, by its count alone', async () => {
    commands.set('agent-1', 1)
    surviving = 1
    const { ended } = await parked()
    await switcher.hurry('agent-1', 1)
    expect(await ended).toBe('done')
    expect(switcher.state('agent-1')).toEqual({ ...MOVED(), commands: 1, survivors: 1 })
    expect(logged).toContain('[accounts] claude switch · survivors · 1')
  })

  // Dismissed is only its count: what comes of the first turn there is still told, as its refusal by the lab.
  it('dismissed, it no longer says that command, and a first turn the lab refuses is told all the same', async () => {
    commands.set('agent-1', 1)
    surviving = 1
    const { ended } = await parked()
    await switcher.hurry('agent-1', 1)
    expect(await ended).toBe('done')
    changed = []
    expect(switcher.dismissLeft('agent-1')).toBe(true)
    expect([switcher.state('agent-1'), changed]).toEqual([{ ...MOVED(), commands: 1 }, ['agent-1']])
    expect(switcher.dismissLeft('agent-1')).toBe(false)
    write(`${asked(MESSAGE, now)}${notAllowed(now + 1)}`)
    switcher.turnEnded(rowOf(), true)
    await until(() => switcher.state('agent-1')?.why === 'lab_refused')
  })

  it('dismissed as the lab refuses its first turn, or as the next switch begins, it takes neither away', async () => {
    commands.set('agent-1', 1)
    surviving = 1
    const { ended } = await parked()
    await switcher.hurry('agent-1', 1)
    expect(await ended).toBe('done')
    write(`${asked(MESSAGE, now)}${notAllowed(now + 1)}`)
    switcher.turnEnded(rowOf(), true)
    await until(() => switcher.state('agent-1')?.why === 'lab_refused')
    changed = []
    expect([switcher.dismissLeft('agent-1'), switcher.state('agent-1')?.why, changed]).toEqual([false, 'lab_refused', []])
    does(WORKING)
    const next = take(pick({ to: account('default') }))
    await waits()
    expect([switcher.dismissLeft('agent-1'), switcher.waits('agent-1')]).toEqual([false, 'turn'])
    expect(switcher.cancel('agent-1')).toBe(true)
    await next.ended
  })

  it('keeps its row through the end of the turn it stopped, and takes it off at the next', async () => {
    const { ended } = await parked()
    await switcher.hurry('agent-1', 0)
    expect(await ended).toBe('done')
    switcher.turnEnded(rowOf(), false)
    expect(switcher.state('agent-1')).toEqual(MOVED())
    switcher.turnEnded(rowOf(), false)
    expect(switcher.state('agent-1')).toBeNull()
  })
})

describe('an account that is gone to', () => {
  it('and is removed while the conversation is copied there: nothing is closed', async () => {
    await start('b')
    agent()
    const b = id('b'), held = gate()
    did.copying = held.wait
    const taken = ask()
    if ('error' in taken) throw new Error(taken.error)
    await until(held.begun)
    expect([switcher.goingTo(b), switcher.goingTo(id('default'))]).toEqual([['agent-1'], []])
    await store.remove(b)
    held.go()
    expect(await taken.ended).toBe('refused')
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'signed_out' })
    expect(switcher.goingTo(b)).toEqual([])
    untouched()
  })

  it('one that is being taken off is passed over, and picked by name it is refused before a copy', async () => {
    await start('b', 'c')
    agent()
    leaving.add(id('b'))
    expect(await switched({ stop: null, to: account('b'), named: true } as Partial<Want>)).toBe('refused')
    expect([switcher.state('agent-1')?.why, copies()]).toEqual(['signed_out', 0])
    expect(await switched({ by: 'auto' })).toBe('done')
    expect(rowOf().claudeHome).toBe(folder('c'))
  })

  it('and is being taken off by then, signed out, somebody else\'s, or can\'t be read: nothing is closed', async () => {
    await start('b')
    // A key there takes no agent. Another login, or one that can't be read just now, is the account's as it is by now: another
    // try goes there (#5993).
    for (const [who, why] of [[null, 'signed_out'], [{ state: 'out' }, 'signed_out'], [{ state: 'apiKey' }, 'signed_out'],
      [{ ...signedIn.get('b') as object, key: keyOf('c') }, 'not_ready'], [{ state: 'unknown' }, 'not_ready']] as [Identity | null, string][]) {
      const before = signedIn.get('b')!
      agent()
      const held = gate()
      did.copying = held.wait
      const taken = ask()
      if ('error' in taken) throw new Error(taken.error)
      await until(held.begun)
      if (who) signedIn.set('b', who)
      else leaving.add(id('b'))
      held.go()
      expect([await taken.ended, switcher.state('agent-1')?.why]).toEqual(['refused', why])
      untouched()
      signedIn.set('b', before)
      leaving.clear()
    }
  })

  // Codex's home is kept as it was typed, and the core says the transcript's place in the disk's own letters.
  it.skipIf(!existsSync(tmpdir().toUpperCase()))('in other letters than the disk\'s is the one it came to', async () => {
    await codex()
    rmSync(CODEX_LINKED, { force: true })
    await linkCodexProfile(join(home, 'B'))
    await open()
    signedIn.set('B', { state: 'in', key: keyOf('b'), email: null, organization: null, plan: null })
    instead = [async ({ home: into }, as) => {
      const ran = await as(), it = agents.get('agent-1')!
      it.row = { ...it.row, transcriptPath: join(realpathSync.native(into!), relative(into!, it.row.transcriptPath!)) }
      return ran
    }]
    expect(await switched({ stop: codexStop() })).toBe('done')
    expect(restarts).toHaveLength(1)
  })
})

describe('an agent that ended', () => {
  it('leaves nothing of a switch that is over, nor one that was asked for at a limit', async () => {
    await start('b')
    agent()
    does({ ...IDLE, state: 'draft' })
    await passing(switched())
    changed = []
    switcher.gone('agent-1')
    expect([switcher.state('agent-1'), changed]).toEqual([null, ['agent-1']])
    does(WORKING)
    const taken = ask()
    if ('error' in taken) throw new Error(taken.error)
    await until(() => watching === 1)
    switcher.gone('agent-1')
    expect([await taken.ended, switcher.state('agent-1')]).toEqual(['refused', null])
    switcher.gone('agent-1')
    await until(() => watching === 0)
    untouched()
  })
})

describe('a service that starts again', () => {
  /** A switch was at [step] when the process ended. */
  async function left(step: SwitchRecord['step'], over: Partial<SwitchRecord> = {}): Promise<SwitchRecord> {
    const record = await was(step, over)
    await again()
    return record
  }
  async function was(step: SwitchRecord['step'], { agentId = 'agent-1', stop = stopOf(agentId).id, to = id('b'), ...over }: Partial<SwitchRecord>): Promise<SwitchRecord> {
    const record: SwitchRecord = {
      engine: 'claude', from: id('default'), by: 'tap', named: false, self: false, mayEnd: 0, step, said: false,
      creationId: 'creation-of-before', inputId: 'program:of-before', at: NOW, ...over, agentId, stop, to,
    }
    await store.saveSwitch(record)
    return record
  }
  async function again(): Promise<void> {
    await open()
    Object.assign(did, { calls: [] })
    saved = []
    await switcher.resume([...agents.values()].map(({ row }) => row))
  }
  const over = (): Promise<void> => until(() => !store.switches(now).length)
  /** The agent is on the new account already, with its conversation. */
  async function moves(agentId = 'agent-1'): Promise<void> {
    const { row } = agents.get(agentId)!, to = join(folder('b'), 'projects', '-work-app', basename(row.transcriptPath!))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, readFileSync(row.transcriptPath!))
    agents.get(agentId)!.row = { ...row, claudeHome: folder('b'), transcriptPath: to }
  }

  it.each<SwitchRecord['step']>(['waiting', 'restarting', 'saying'])('as the core does, at %s: the switch is taken up once its agent runs', async (step) => {
    await start('b')
    const row = agent(), to = join(folder('b'), 'projects', '-work-app', basename(row.transcriptPath!))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, readFileSync(row.transcriptPath!))
    const there = step === 'waiting' ? row : { ...row, claudeHome: folder('b'), transcriptPath: to }
    agents.get('agent-1')!.row = { ...there, active: false }
    await store.saveSwitch({
      agentId: 'agent-1', engine: 'claude', stop: STOP, from: id('default'), to: id('b'), by: 'tap', named: true, self: false, mayEnd: 0,
      step, said: false, creationId: 'made-up', inputId: 'program:made-up', at: NOW,
    })
    await open()
    await switcher.resume([rowOf()])
    expect([switcher.state('agent-1'), store.switches(now).length]).toEqual([null, 1])
    agents.get('agent-1')!.row = there
    switcher.back(there)
    switcher.back(there)
    await until(() => ends.length === 1)
    expect([switcher.state('agent-1')?.show, said.length, restarts.length]).toEqual(['moved', 1, step === 'waiting' ? 1 : 0])
  })

  it.each(['restarting', 'saying'] as const)('in the middle of two restarts (%s): neither agent is told as one whose switch waits, the one behind the other no more', async (step) => {
    await start('b')
    agent()
    agent('agent-2', { n: 2 })
    if (step === 'saying') await moves('agent-2')
    await was('restarting', {})
    await was(step, { agentId: 'agent-2' })
    const restarting = gate()
    instead = [async (_, as) => { await restarting.wait(); return as() }]
    await again()
    await until(restarting.begun)
    expect(stands).toEqual(['agent-1 moving null', 'agent-2 moving null'])
    restarting.go()
    await over()
    expect(stands.filter((each) => !each.endsWith(' null'))).toEqual([])
  })

  it.each(['waiting', 'copying'] as const)('before the restart (%s) drops the switch', async (step) => {
    await start('b')
    agent()
    await left(step)
    await over()
    untouched()
    expect([copies(), switcher.state('agent-1'), store.handled(STOP)]).toEqual([0, null, false])
    // It can be asked for again.
    expect(await switched()).toBe('done')
  })

  it.each(['waiting', 'copying'] as const)('lets one picked by name wait again (%s), until its 30 minutes are over', async (step) => {
    await start('b')
    agent('agent-1', { lines: limited(NOW - MINUTE) })
    does(WORKING)
    now += 20 * MINUTE
    await left(step, { named: true, stop: null })
    await until(() => switcher.state('agent-1')?.show === 'waiting' && switcher.waits('agent-1') === 'turn')
    expect(store.switches(now)).toMatchObject([{ step: 'waiting', at: NOW }])
    now = NOW + 30 * MINUTE
    await vi.advanceTimersByTimeAsync(10 * MINUTE)
    await over()
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'waited', from: id('default'), to: id('b') })
    expect(ends).toEqual([['claude', 'tap', 'refused']])
  })

  // Its turn had ended for the copy: it is not busy, and it can be asked for again (#5993).
  it('lets one picked by name that was copying 30 minutes ago go, as not ready', async () => {
    await start('b')
    agent('agent-1', { lines: limited(NOW - MINUTE) })
    now = NOW + 30 * MINUTE
    await left('copying', { named: true, stop: null })
    await over()
    untouched()
    expect(switcher.state('agent-1')).toEqual({ show: 'refused', why: 'not_ready', from: id('default'), to: id('b') })
    expect(ends).toEqual([['claude', 'tap', 'refused']])
  })

  it('moves one picked by name whose turn ended meanwhile', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    agents.get('agent-1')!.row = rowOf()
    write(limited(NOW - MINUTE))
    await left('waiting', { named: true, stop: null })
    await over()
    expect(restarted()).toEqual(['agent-1 b'])
    expect(said).toHaveLength(1)
  })

  it.each<[string, Look, SwitchWhyOf['why']]>([['at work', WORKING, 'waited'], ['at rest', IDLE, 'waited'], ['at a question (#6023)', { ...WORKING, state: 'asks' }, 'asks']])(
    'finds one picked by name whose 30 minutes are over, %s: it is looked at once, and nothing else is asked of anybody', async (_, doing, why) => {
      await start('b')
      agent()
      does(doing)
      now += 30 * MINUTE
      await left('waiting', { named: true })
      await over()
      untouched()
      expect([did.calls, switcher.state('agent-1')?.why]).toEqual([['look'], why])
    })

  it.each<[string, Partial<SwitchRecord>, number]>([
    ['restarting', {}, 1], ['saying', {}, 1], ['saying', { by: 'auto' }, 1], ['saying', { said: true }, 0], ['saying', { stop: null }, 0],
  ])('after the restart (%s, %o) with the agent on the new account: it has moved', async (step, what, messages) => {
    await start('b')
    agent()
    await moves()
    const { stop, inputId, by } = await left(step as SwitchRecord['step'], what)
    now += SECOND
    await over()
    expect(restarts).toEqual([])
    // What its restart ended is not known after it (#5926): the message says they may have stopped.
    expect(said).toEqual(messages ? [{ agentId: 'agent-1', text: `${MESSAGE} ${MAY_HAVE_STOPPED}`, inputId }] : [])
    expect(switcher.state('agent-1')).toEqual({
      show: 'moved', from: id('default'), to: id('b'), ...(stop === null ? {} : { stop }), ...(what.said ? { why: 'unsure' } : {}),
    })
    // As of the restart: a limit the new account met since then is a new one.
    expect([store.handled(STOP), store.pickedAt('agent-1')])
      .toEqual([stop !== null, by === 'tap' ? NOW : 0])
    expect(ends).toEqual([['claude', by, 'done']])
  })

  it.each([false, true])('says nothing to an agent that went on since (message left before: %s)', async (before) => {
    await start('b')
    agent()
    await moves()
    write(asked('go on', NOW + 1) + line('assistant', 'on it', NOW + 2))
    await left('saying', { said: before })
    await over()
    expect(said).toEqual([])
    expect(switcher.state('agent-1')).toEqual({ show: 'moved', stop: STOP, from: id('default'), to: id('b') })
  })

  it.each<[string, () => Promise<Restarted>, string, object]>([
    ['went back', async () => ({ ran: 'old', sessionId: idOf(1) }), 'went_back', { show: 'refused', why: 'went_back' }],
    ['was refused', async () => ({ refused: 'changed' }), 'went_back', { show: 'refused', why: 'went_back' }],
    ['has no known end', async () => { throw failure('RESTART_UNCONFIRMED') }, 'went_back', { show: 'refused', why: 'went_back' }],
    ['went well', () => restartAsTheCore(restarts.at(-1)!), 'done', { show: 'moved' }],
  ])('with the agent on the old account asks the core by the same id, and the restart %s', async (_, answer, end, state) => {
    await start('b')
    agent()
    // The conversation is one file under both accounts: what the restart there writes is in it too.
    const { row } = agents.get('agent-1')!, bytes = statSync(row.transcriptPath!).size
    instead = [answer]
    const { creationId } = await left('restarting')
    await over()
    expect(restarts).toMatchObject([{ creationId, home: folder('b'), bytes }])
    expect(copies()).toBe(0)
    expect(switcher.state('agent-1')).toMatchObject(state)
    expect(ends).toEqual([['claude', 'tap', end]])
  })

  it.each<[SwitchRecord['step'], Partial<SwitchRecord>]>([['restarting', {}], ['waiting', { named: true }]])(
    'as the core does: at %s, %o, it waits until the agent can be read again, and then goes on', async (step, what) => {
      await start('b')
      const row = agent(), to = join(folder('b'), 'projects', '-work-app', basename(row.transcriptPath!))
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, readFileSync(row.transcriptPath!))
      does(UNREADABLE)
      await left(step, what)
      await until(() => watching === 1 || !store.switches(now).length)
      expect(restarts).toEqual([])
      does(IDLE)
      await over()
      expect([switcher.state('agent-1')?.show, restarts.length, said.length]).toEqual(['moved', 1, 1])
    })

  it('whose restart ends in another file of the conversation sends the agent back', async () => {
    await start('b')
    const before = agent(), to = join(folder('b'), 'projects', '-work-app', basename(before.transcriptPath!))
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, readFileSync(before.transcriptPath!))
    instead = [async (_, as) => {
      const ran = await as()
      agents.get('agent-1')!.row = { ...rowOf(), transcriptPath: join(folder('b'), 'projects', 'other', basename(to)) }
      return ran
    }, async () => { agents.get('agent-1')!.row = before; return { ran: 'new', sessionId: idOf(1) } }]
    await left('restarting')
    await over()
    expect(restarts).toMatchObject([{ home: folder('b') }, { home: null }])
    expect([said, switcher.state('agent-1')?.why]).toEqual([[], 'went_back'])
  })

  it('asks for no restart that was asked for more than 30 minutes ago', async () => {
    await start('b')
    agent()
    now += 30 * MINUTE
    await left('restarting')
    await over()
    untouched()
    expect(switcher.state('agent-1')).toMatchObject({ why: 'went_back' })
  })

  it('leaves a restart that is still on its way past its time, and settles it at the next start', async () => {
    await start('b')
    agent()
    const row = rowOf()
    agents.get('agent-1')!.row = { ...row, launch: { state: 'ready', home: { home: folder('b'), transcriptPath: 'x' } } } as unknown as AgentView
    instead = [async () => { throw failure('RESTART_UNCONFIRMED') }]
    await left('restarting')
    await until(() => restarts.length === 1)
    await vi.advanceTimersByTimeAsync(LANDS_MS)
    await until(() => switcher.state('agent-1')?.show === 'refused')
    expect([switcher.state('agent-1')?.why, store.switches(now).length, ends, said]).toEqual(['unsure', 1, [], []])
    agents.get('agent-1')!.row = row
    await moves()
    // The core is back, with the same service.
    await switcher.resume([rowOf()])
    await over()
    expect([restarts.length, said.length, switcher.state('agent-1')?.show]).toEqual([1, 1, 'moved'])
  })

  it.each([['the old', 'went_back'], ['the new', 'unsure']])('as the agent was being sent back, now on %s account', async (where, why) => {
    await start('b')
    agent()
    if (where === 'the new') await moves()
    await left('restarting', { said: true })
    await over()
    expect([restarts, said]).toEqual([[], []])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why })
  })

  it('as the agent was being sent back, and still on its way: the record stays until that is known', async () => {
    await start('b')
    agent()
    const row = rowOf()
    agents.get('agent-1')!.row = { ...row, launch: { state: 'ready', home: { home: null, transcriptPath: 'x' } } } as unknown as AgentView
    await left('restarting', { said: true })
    await until(() => switcher.state('agent-1')?.show === 'refused')
    expect([switcher.state('agent-1')?.why, store.switches(now).length, restarts, ends]).toEqual(['unsure', 1, [], []])
    agents.get('agent-1')!.row = row
    await switcher.resume([row])
    await over()
    expect([switcher.state('agent-1')?.why, restarts, said]).toEqual(['went_back', [], []])
  })

  it('finds the agent back on the old account after the message: it went back', async () => {
    await start('b')
    agent()
    await left('saying', { said: true })
    await over()
    expect([restarts, said, switcher.state('agent-1')?.why]).toEqual([[], [], 'went_back'])
  })

  it('with an account that was removed since says that it isn\'t known', async () => {
    await start('b')
    agent()
    const to = id('b')
    await store.remove(to)
    await left('restarting', { to })
    await over()
    expect([restarts, said, switcher.state('agent-1')?.why]).toEqual([[], [], 'unsure'])
  })

  it('ends the switch of an agent that is gone, or that stopped since', async () => {
    await start('b')
    const row = agent()
    agents.clear()
    const record = await left('restarting')
    expect([store.switches(now), switcher.state('agent-1')]).toEqual([[], null])
    // And one that stops after it was listed.
    agents.set('agent-1', { row, doing: IDLE })
    await store.saveSwitch(record)
    await open()
    const resumed = switcher.resume([row])
    agents.clear()
    await resumed
    await over()
    expect([restarts, said, switcher.state('agent-1')?.why]).toEqual([[], [], 'stopped'])
  })

  it('goes on with each that was under way, a tap\'s first', async () => {
    await start('b')
    for (const n of [1, 2, 3]) agent(`agent-${n}`, { n, ...(n === 2 ? { lines: '' } : {}) })
    await moves('agent-3')
    does(WORKING, 'agent-2')
    await was('restarting', { by: 'auto' })
    await was('waiting', { agentId: 'agent-2', stop: null, named: true })
    await was('saying', { agentId: 'agent-3' })
    await again()
    await until(() => switcher.state('agent-2')?.show === 'waiting' && ends.length === 2)
    // The first's conversation is the one file under both accounts, so it goes on there.
    expect([restarted(), said.map(({ agentId }) => agentId), ends]).toEqual([['agent-1 b'], ['agent-1', 'agent-3'], [['claude', 'auto', 'done'], ['claude', 'tap', 'done']]])
    does(IDLE, 'agent-2')
    switcher.turnEnded(rowOf('agent-2'), false)
    await over()
    expect(restarted()).toEqual(['agent-1 b', 'agent-2 b'])
  })

  it('is asked twice, and by the person meanwhile: one switch', async () => {
    await start('b')
    agent()
    await moves()
    await left('saying')
    await switcher.resume([rowOf()])
    expect(ask()).toEqual({ error: 'ALREADY' })
    await over()
    expect([said.length, ends.length]).toEqual([1, 1])
  })

  it('holds the agent that was being closed: nobody cancels its switch or takes its place', async () => {
    await start('b')
    agent()
    await moves()
    await left('saying', { by: 'auto' })
    expect([ask(), switcher.cancel('agent-1')]).toEqual([{ error: 'ALREADY' }, false])
    switcher.dropAutomatic()
    await over()
    expect([said.length, ends]).toEqual([1, [['claude', 'auto', 'done']]])
  })

  /** Where the process ends: once that record is on the disk, or as the core was asked. */
  it.each<[string, number, number]>([
    ['waiting', 0, 0], ['copying', 0, 0], ['restarting', 1, 1], ['the core restarts', 2, 1], ['the core has restarted', 1, 1],
    ['saying', 1, 1], ['said', 1, 0], ['the message has left', 1, 1],
  ])('wherever the process ended (%s), the agent is asked to restart at most once, and told at most once', async (where, asks, messages) => {
    await start('b')
    agent()
    const ended = new Promise<never>(() => {}), dies = gate()
    const die = async (): Promise<never> => { void dies.wait(); return ended }
    dying = async (step) => { if (step === where) await die() }
    if (where === 'the core restarts') instead = [die]
    if (where === 'the core has restarted') instead = [async (_, as) => { await as(); return die() }]
    if (where === 'the message has left') saying = [async (agentId) => { write(asked(MESSAGE, now), agentId); return die() }]
    take()
    await until(dies.begun)
    dying = async () => {}
    const before = said.length
    await again()
    await over()
    expect([restarts.length, said.length, before <= 1]).toEqual([asks, messages, true])
    const there = messages || where === 'said'
    expect(rowOf().transcriptPath).toContain(folder(there ? 'b' : 'default'))
    expect(new Set(restarts.map(({ creationId }) => creationId)).size).toBe(Math.min(1, asks))
  })

  const OWN = { by: 'agent', named: true, self: true, stop: null } as const
  const told_ = (): string[] => said.map(({ text }) => text)

  it('switches one that asked for itself, whose turn ended meanwhile, and tells it once to go on', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    await left('waiting', OWN)
    await over()
    expect([restarted(), told_()]).toEqual([['agent-1 b'], [MESSAGE]])
  })

  it('tells one that asked for itself that it stays, when the core has it back where it was', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    instead = [async () => ({ ran: 'old', sessionId: idOf(1) })]
    mkdirSync(join(folder('b'), 'projects', '-work-app'), { recursive: true })
    await left('restarting', OWN)
    await over()
    expect(told_()).toEqual(['Still on default: b went_back'])
  })

  it.each(['waiting', 'copying', 'restarting'] as const)('leaves one that was told that it stays (%s): it is not told again, nor switched', async (step) => {
    await start('b')
    agent('agent-1', { lines: '' })
    await left(step, { ...OWN, said: true })
    await over()
    untouched()
  })

  it('as one is told that it stays: that is left once, and the account that has room by then is none to go to any more', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    const signed = signedIn.get('b')!, dies = gate()
    signedIn.set('b', { state: 'out' })
    saying = [async () => { void dies.wait(); return new Promise<never>(() => {}) }]
    take({ ...OWN, to: account('b') })
    await until(dies.begun)
    signedIn.set('b', signed)
    await again()
    await over()
    expect([told_(), restarts, rowOf().claudeHome]).toEqual([['Still on default: b signed_out'], [], null])
  })
})

describe('an agent that asked for itself', () => {
  const own = (name = 'b', over: Partial<Want> = {}): Partial<Want> => ({ to: account(name), named: true, stop: null, by: 'agent', self: true, ...over })
  const texts = (): string[] => said.map(({ text }) => text)
  /** It asked, and its turn goes on for a minute. */
  async function asks(over: Partial<Want> = {}): Promise<{ ended: Promise<string> }> {
    const { ended } = take(own('b', over))
    await until(() => store.switches(now).length === 1 && switcher.waits('agent-1') === 'turn')
    now += MINUTE
    return { ended }
  }
  /** At work, with [names] to go to. */
  async function works(...names: string[]): Promise<void> {
    await start(...names)
    agent('agent-1', { lines: '' })
    does(WORKING)
  }
  /** Its turn ends. The person wrote a word during it, which is none to go on with. */
  function rests(doing: Look = IDLE): void {
    write(asked('a word of the person\'s', now - 1) + line('assistant', 'switching', now))
    does(doing)
    switcher.turnEnded(rowOf(), false)
  }

  it.each<[string, () => unknown, string, string]>([
    ['the account is at its limit by then', () => { usage.set('b', async () => [window(100)]) }, 'no_room', 'refused'],
    ['the account was signed out', () => { signedIn.set('b', { state: 'out' }) }, 'signed_out', 'refused'],
    ['it has background commands', () => { agents.get('agent-1')!.doing = { ...IDLE, commands: 2 } }, 'commands', 'refused'],
    ['the disk is full', () => { did.preparing = () => { throw failure('ENOSPC') } }, 'disk', 'refused'],
    ['the core can\'t restart it', () => { instead = [async () => ({ refused: 'other' })] }, 'went_back', 'went_back'],
    ['it did not start there', () => { instead = [async () => ({ ran: 'old', sessionId: idOf(1) })] }, 'went_back', 'went_back'],
    ['it came back in another conversation, and was sent back', () => {
      instead = [async (_, as) => { const ran = await as(), it = agents.get('agent-1')!; it.row = { ...it.row, sessionId: idOf(7) }; return ran }, async (_, as) => {
        agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(1) }
        return as()
      }]
    }, 'went_back', 'went_back'],
  ])('is told once that it stays when %s, and not to go on', async (_, happens, why, end) => {
    await works('b')
    const { ended } = await asks()
    rests()
    happens()
    expect(await ended).toBe(end)
    expect(said).toEqual([{ agentId: 'agent-1', text: `Still on default: b ${why}`, inputId: saved.at(-1)!.inputId }])
    expect(saved.at(-1)!.said).toBe(true)
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why, from: id('default'), to: id('b') })
    expect([rowOf().claudeHome, store.switches(now), ends]).toEqual([null, [], [['claude', 'agent', end]]])
  })

  it('whose account the person paused while it waited for its turn is refused paused, and told so (#5904)', async () => {
    await works('b')
    const { ended } = await asks()
    await store.pause('claude', keyOf('b'), true)
    rests()
    expect(await ended).toBe('refused')
    expect(texts()).toEqual(['Still on default: b paused'])
    expect(switcher.state('agent-1')).toMatchObject({ show: 'refused', why: 'paused', from: id('default'), to: id('b') })
    expect(copies()).toBe(0)
  })

  it('is told so of an account that is gone by then', async () => {
    await works('b')
    const { ended } = await asks()
    await store.remove(id('b'))
    rests()
    expect(await ended).toBe('refused')
    expect(texts()).toEqual(['Still on default: gone signed_out'])
  })

  // Each comes as the account is found to be at its limit.
  it.each<[string, () => unknown]>([
    ['has unsent text', () => { does({ ...IDLE, state: 'draft' }) }],
    ['is at work again', () => { does(WORKING) }],
    ['asks the person something', () => { does({ ...IDLE, state: 'asks' }) }],
    ['has a message on its way to it', () => { does({ ...IDLE, coming: true }) }],
    ['went on by the person\'s message', () => { now += SECOND; write(asked('go on then', now) + line('assistant', 'done', now)) }],
    ['met its own limit', () => { now += SECOND; write(limited(now)) }],
    ['is in another conversation', () => { agents.get('agent-1')!.row = { ...rowOf(), sessionId: idOf(8) } }],
    ['was closed', () => { agents.get('agent-1')!.row = { ...rowOf(), active: false } }],
    ['was deleted', () => { agents.clear() }],
  ])('is told nothing when it %s', async (_, happens) => {
    await works('b')
    const { ended } = await asks()
    usage.set('b', async () => { happens(); return [window(100)] })
    rests()
    expect(await ended).toBe('refused')
    expect([said, saved.some((record) => record.said), switcher.state('agent-1')?.why]).toEqual([[], false, 'no_room'])
  })

  it('is told nothing for its unsent text, which the row alone says', async () => {
    await works('b')
    const { ended } = await asks()
    rests({ ...IDLE, state: 'draft' })
    expect(await passing(ended)).toBe('refused')
    expect([said, switcher.state('agent-1')?.why]).toEqual([[], 'draft'])
  })

  it('is told nothing while the turn it asked in goes on: not after 30 minutes, nor as it is cancelled', async () => {
    await works('b')
    const { ended } = await asks()
    now = NOW + 30 * MINUTE
    await vi.advanceTimersByTimeAsync(30 * MINUTE)
    expect([await ended, switcher.state('agent-1')?.why]).toEqual(['refused', 'waited'])
    const again = await asks()
    switcher.cancel('agent-1')
    expect(await again.ended).toBe('refused')
    rests()
    expect(said).toEqual([])
  })

  it('and that another asked for is told nothing', async () => {
    await works('b')
    const { ended } = await asks({ self: false })
    signedIn.set('b', { state: 'out' })
    rests()
    expect([await ended, said]).toEqual(['refused', []])
  })

  it('is told once the core can read it again, as just after a restart', async () => {
    await works('b')
    const { ended } = await asks()
    instead = [async () => { does(UNREADABLE); return { ran: 'old', sessionId: idOf(1) } }]
    rests()
    await until(() => restarts.length === 1 && watching === 1)
    expect(said).toEqual([])
    does(IDLE)
    expect(await ended).toBe('went_back')
    expect(texts()).toEqual(['Still on default: b went_back'])
  })

  it('that was told to go on is not told that it stays, also when Codex then shows another conversation', async () => {
    await codex()
    does(WORKING)
    writeFileSync(rowOf().transcriptPath!, codexTurn(NOW - MINUTE))
    const { ended } = take({ ...own(), to: account('b', 'codex') })
    await until(() => store.switches(now).length === 1 && switcher.waits('agent-1') === 'turn')
    const id = rowOf().sessionId
    saying = [async () => { const it = agents.get('agent-1')!; it.row = { ...it.row, sessionId: 'another' }; return 'unsure' }]
    instead = [(_, as) => as(), async (_, as) => { const it = agents.get('agent-1')!; it.row = { ...it.row, sessionId: id }; return as() }]
    does(IDLE)
    switcher.turnEnded(rowOf(), false)
    expect(await ended).toBe('went_back')
    expect([restarts.length, texts()]).toEqual([2, [MESSAGE]])
  })

  it('and can\'t be told: one line by its kind, and the switch is over', async () => {
    await works('b')
    const { ended } = await asks()
    signedIn.set('b', { state: 'out' })
    unsaved.set('said', failure('EIO'))
    rests()
    expect(await ended).toBe('refused')
    expect([said, logged.filter((text) => /not told/.test(text))]).toEqual([[], ['[accounts] claude agent not told · EIO']])
    expect(store.switches(now)).toEqual([])
  })

  it('and is picked another account for just then goes there, and is told to go on alone', async () => {
    await works('b', 'c')
    const { ended } = await asks(), telling = gate()
    signedIn.set('b', { state: 'out' })
    dying = async (step) => { if (step === 'said' && !telling.begun()) await telling.wait() }
    rests()
    await until(telling.begun)
    const tap = take({ to: account('c'), named: true, stop: null })
    expect(await ended).toBe('refused')
    telling.go()
    expect(await tap.ended).toBe('done')
    expect([restarted(), texts(), ends]).toEqual([['agent-1 c'], [MESSAGE], [['claude', 'tap', 'done']]])
  })

  it('goes where the person taps meanwhile, and is told to go on there, as its turn ended for a switch', async () => {
    await works('b', 'c')
    const { ended } = await asks()
    const tap = take({ to: account('c'), named: true, stop: null })
    expect(await ended).toBe('refused')
    rests()
    expect(await tap.ended).toBe('done')
    expect([restarted(), texts()]).toEqual([['agent-1 c'], [MESSAGE]])
    expect(store.pickedAt('agent-1')).toBeGreaterThan(0)
  })

  it('takes the place of another agent\'s ask for it, as it is to be told; and nobody\'s that is as good', async () => {
    await works('b', 'c')
    const { ended } = await asks({ self: false })
    const meets = (over: Partial<Want>) => switcher.meets('agent-1', { to: account('b'), by: 'agent', mayEnd: 0, named: true, self: false, ...over })
    expect([meets({}), meets({ to: account('c') }), meets({ self: true }), meets({ by: 'tap' }), meets({ by: 'auto' })]).toEqual(['same', 'ALREADY', null, null, 'ALREADY'])
    expect([ask(own('b', { self: false })), ask(own('c', { self: false }))]).toEqual([{ error: 'ALREADY' }, { error: 'ALREADY' }])
    const its = take(own())
    expect(await ended).toBe('refused')
    expect([meets({}), meets({ self: true }), meets({ to: account('c'), self: true })]).toEqual(['same', 'same', 'ALREADY'])
    rests()
    expect(await its.ended).toBe('done')
    expect([texts(), meets({})]).toEqual([[MESSAGE], null])
  })
})

describe('an agent that an agent had switched', () => {
  const move = (name: string, over: Partial<Want> = {}): Promise<string> => switched({ to: name === 'default' ? account('default') : account(name), named: true, stop: null, by: 'agent', ...over })
  const held = (agentId = 'agent-1') => switcher.heldUntil(rowOf(agentId))

  it('is held for 10 minutes from its restart on, and no other is', async () => {
    await start('b')
    for (const n of [1, 2]) agent(`agent-${n}`, { n, lines: '' })
    expect(await held()).toBeNull()
    expect(await move('b')).toBe('done')
    now += 4 * MINUTE
    expect([await held(), await held('agent-2')]).toEqual([NOW + 10 * MINUTE, null])
    now = NOW + 10 * MINUTE
    expect(await held()).toBeNull()
    expect(await move('b', { row: rowOf('agent-2') })).toBe('done')
    expect([await held(), await held('agent-2')]).toEqual([null, NOW + 20 * MINUTE])
  })

  it('is held when it went back too, but not when nothing was closed', async () => {
    await start('b')
    for (const n of [1, 2, 3]) agent(`agent-${n}`, { n, lines: '' })
    instead = [async () => ({ ran: 'old', sessionId: idOf(1) }), async () => ({ refused: 'other' })]
    expect(await move('b', { row: rowOf('agent-1') })).toBe('went_back')
    expect(await move('b', { row: rowOf('agent-2') })).toBe('went_back')
    signedIn.set('b', { state: 'out' })
    expect(await move('b', { row: rowOf('agent-3') })).toBe('refused')
    expect(await Promise.all([1, 2, 3].map((n) => held(`agent-${n}`)))).toEqual([NOW + 10 * MINUTE, null, null])
  })

  it.each(['tap', 'auto'] as const)('is not for a switch by %s', async (by) => {
    await start('b')
    agent('agent-1', { lines: '' })
    expect(await move('b', { by })).toBe('done')
    expect(await held()).toBeNull()
  })

  it.each<[string, () => unknown]>([
    ['cools down', () => store.cool([{ engine: 'claude', key: keyOf('b'), window: 'seven_day', until: NOW + HOUR, hitAt: NOW }], now)],
    ['cools down for its model', () => store.cool([{ engine: 'claude', key: keyOf('b'), window: 'model', model: 'Opus', until: NOW + HOUR, hitAt: NOW }], now)],
    ['is spent by its last reading', () => { readings.set(keyOf('b'), [window(100)]) }],
    ['just ended its turn, which nobody has worked yet', () => { write(limited(NOW + 1)) }],
  ])('is not held on an account that %s', async (_, happens) => {
    await start('b')
    agent('agent-1', { lines: '' })
    await move('b')
    await store.cool([{ engine: 'claude', key: keyOf('b'), window: 'model', model: 'Sonnet', until: NOW + HOUR, hitAt: NOW }, { engine: 'claude', key: keyOf('default'), window: 'five_hour', until: NOW + HOUR, hitAt: NOW }], now)
    expect(await held()).toBe(NOW + 10 * MINUTE)
    await happens()
    expect(await held()).toBeNull()
  })

  it('is held on an account that can\'t be told', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    await move('b')
    agents.get('agent-1')!.row = { ...rowOf(), claudeHome: join(home, 'gone') }
    expect(await held()).toBe(NOW + 10 * MINUTE)
  })

  it('is held in memory alone: by a service that starts again it is not', async () => {
    await start('b')
    agent('agent-1', { lines: '' })
    await move('b')
    await open()
    expect(await held()).toBeNull()
  })
})
