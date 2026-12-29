/**
 * What the accounts service asks of the daemon, as any tool of this computer's owner would: over its local line
 * (agentClient/daemon.ts), opened for one request and closed after it.
 */
import { isDeepStrictEqual } from 'node:util'
import { AgentClientError, DEFAULT_TIMEOUT_MS, openDaemon, whereFor, type Asked, type Daemon } from '../agentClient/daemon.js'
import { limitMenuAnswer } from '../cable/limitMenu.js'
import type { AgentView } from '../core/api.js'
import type { SignInStands } from '../lib/engineSignIn.js'
import type { AccountEngine, UsageWindow } from './types.js'

/** What an agent does now. `asks`: it waits on the person, at the dialog of that code when it has one. `unreadable`: the core
 *  can't read it, as for a second after its own start. `unknown`: it is no longer the agent of that row. `commands`: how many
 *  background commands an idle one runs, as far as that look counts them. `coming`: a message is on its way to it, and may not
 *  show in its conversation yet. */
export interface Look { state: 'idle' | 'working' | 'asks' | 'draft' | 'unreadable' | 'unknown'; dialog: string | null; commands: number; coming?: true }

/** What runs after a restart was asked for. `none`: no engine, as last seen; the core may start the old one again by itself.
 *  `refused`: nothing was closed. `changed`: the conversation is not the one that was copied, or the agent was used or
 *  couldn't be read just then, so it is looked at and copied again. `unsupported`: this daemon can't. */
export type Restarted =
  | { ran: 'new' | 'old'; sessionId: string | null } | { ran: 'none' }
  | { refused: 'working' | 'asks' | 'draft' | 'commands' | 'changed' | 'unsupported' | 'other' }

/** Each rejects when the daemon can't be asked. */
export type UsageAsked = 'fresh' | 'known'

export interface CoreDoor {
  /** What it does now. [drawn]: its `commands` are also those that its screen alone counts, as Codex's, unless that is false;
   *  without them they are those the core's restart counts itself. */
  look(row: AgentView, drawn?: boolean): Promise<Look>
  /** The first look that is neither `working` nor `unreadable`. It ends with [signal]. WATCHES at once: one more waits its turn.
   *  [drawn]: as [look] has it, and only when it is true. */
  settled(row: AgentView, signal: AbortSignal, drawn?: boolean): Promise<Look>
  /** The first look that is `idle` or `draft`, as [settled]. */
  rested(row: AgentView, signal: AbortSignal): Promise<Look>
  /** Closes Claude Code's usage-limit menu, and waits until the core has let go of its question, MENU_MS at most. One that the
   *  core hasn't read yet is waited for as long. Null when it wasn't there, or is still. `unknown`: a menu is open that isn't
   *  that one by all its rows, and such a one is never answered. */
  closeLimitMenu(row: AgentView): Promise<'closed' | 'unknown' | null>
  /** Has Claude Code wait at that menu, and go on by itself once the limit resets. [rows]: the menu's, as the person saw them.
   *  False: the question that is open now isn't the menu with those very rows, and nothing was pressed. Rejects when the
   *  answer wasn't taken. */
  waitAtLimitMenu(row: AgentView, rows: readonly string[]): Promise<boolean>
  /** Brings the agent back in [home] (null: the machine's default) with the conversation [sessionId], whose transcript was
   *  [bytes] long as it was copied there. It is sent once: with no answer, its end is asked for by its [creationId], a new one
   *  for each try, as the core answers one it knows with that one's end. It refuses when more background commands run than
   *  [commandsMayEnd]. Rejects with RESTART_UNCONFIRMED when the end is not known either: the agent's row then says where it runs. */
  restart(ask: { row: AgentView; sessionId: string; home: string | null; bytes: number; commandsMayEnd: number
    creationId: string }): Promise<Restarted>
  /** Restarts the agent where it is, as a person does from its menu: at once, whatever it does (#6398). It is sent once too. */
  restartHere(row: AgentView, creationId: string): Promise<Restarted>
  /** What came of a restart that was asked for before this service started again, once it is over. Refused: it was never asked. */
  restartEnd(row: AgentView, creationId: string): Promise<Restarted>
  /** Whether this daemon can do that. */
  moves(): Promise<boolean>
  /** Presses Esc once in the agent's pane, as the person stops a turn, through the core's key door. `rejected`: nothing went
   *  in. `possibly`: it may have, so it is never pressed again. */
  interrupt(row: AgentView): Promise<'taken' | 'rejected' | 'possibly'>
  /** [inputId]: `program:` and a UUID. `rejected`: the agent has none of it. `unsure`: it may have, so it is never sent
   *  again. Rejects only when nothing was sent. */
  say(agentId: string, text: string, inputId: string): Promise<'taken' | 'rejected' | 'unsure'>
  /** The last report's windows, and whose they are: null when there is none, or nobody is known. It starts no Claude Code. */
  /** [asked]: `fresh`, not what was read of it minutes ago (a Refresh of that account); `known`, what is known now, with no
   *  Claude Code asked (a stop at a limit, which must not wait for its /usage). */
  usage(engine: AccountEngine, id: string, asked?: UsageAsked): Promise<{ key: string; windows: UsageWindow[] } | null>
  /** Ends every sign-in into an added account's folder, whoever began it. Once it resolves their processes are gone. */
  endSignIn(id: string): Promise<void>
  /** How the last sign-in into the account [id]'s folder stands. Rejects when that can't be told. */
  signInStands(id: string): Promise<SignInStands>
  /** Closes the agent now, whatever it does: its conversation is kept with its stopped record. False: it may be open yet. */
  close(row: AgentView): Promise<boolean>
  /** Puts the stopped agent [agentId]'s record on System default, off the account folder [home], in its conversation there,
   *  which has to be in System default's folder already: the core says where (core/agents/lifecycle.ts). `running`: it runs, or
   *  is coming back, now. `gone`: there is no such record. `elsewhere`: it isn't on [home]. Rejects when the daemon can't be
   *  asked, or refused for another reason, as `CONVERSATION_NOT_COPIED` where its conversation is not there. */
  toDefault(agentId: string, home: string): Promise<'done' | 'running' | 'gone' | 'elsewhere'>
}

/** How long after it was not up yet the usage service is asked again: at a start it is up a moment after this one. */
export const AGAIN_MS = 1_000
/** How many agents are followed at once: each is a line of its own to the core. */
export const WATCHES = 8
/** What ends by itself on the screen is pushed by nothing: the pane still draws the work while the person's own Stop hooks
 *  run. So a change is followed by these looks, and then by none until the next one. */
const LOOK_AGAIN_MS = [1_000, 5_000, 25_000]
/** The core checks first, then has 88 s for both homes (core/agents/restartHome.ts). */
export const RESTART_MS = 120_000
/** How long the core has to see the menu come, and go: it reads the pane every 1.5 s, and keeps a question until it missed it
 *  twice (lib/questionController.ts). */
const MENU_MS = 10_000
/** When a restart that gave no answer is asked about. A daemon that went down takes seconds to be back. */
const STATUS_MS = [0, 1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000]
/** How long the core waits for the words to be typed, and again for their turn to begin (core/deliveries.ts). An engine that
 *  just started takes its time. */
const SAY_MS = 60_000
/** How long the key door may wait for the pane: it waits 8 s at most (core/input.ts), and a key pressed later would stop
 *  whatever the agent does by then. */
const KEY_MS = 5_000

/** What every close is given: it saves the screen, and an engine that hangs is waited for, then killed. */
const CLOSE_MS = 60_000

const STATES = new Map<unknown, Look['state']>([
  ['idle', 'idle'], ['working', 'working'], ['needs_input', 'asks'], ['draft', 'draft'], ['unknown', 'unreadable'],
])
type Refused = Extract<Restarted, { refused: string }>['refused']
const REFUSALS = new Map<unknown, Refused>([['AGENT_CHANGED', 'changed'], ['CONVERSATION_NOT_COPIED', 'changed']])
const NOT_IDLE = new Map<unknown, Refused>([
  ['working', 'working'], ['needs_input', 'asks'], ['draft', 'draft'], ['background', 'commands'], ['used', 'changed'], ['unknown', 'changed'],
])
/** Rejected, and yet the words may be in the agent's box. */
const IN_ITS_BOX = new Set<unknown>(['enter_withheld', 'paste_failed'])
/** The core's refusals of an input before it looks at the agent. */
const NOT_TAKEN = new Set<unknown>(['INVALID_INPUT', 'LOCAL_ONLY', 'UNSUPPORTED'])

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })
const STANDS: ReadonlySet<SignInStands> = new Set(['none', 'running', 'done', 'ended', 'left'])
/** What the core answers of a record it didn't move (core/agents/lifecycle.ts `createSavedHomeRequest`). */
const NOT_MOVED = new Map<unknown, 'running' | 'gone' | 'elsewhere'>([
  ['AGENT_BUSY', 'running'], ['DELETE_IN_PROGRESS', 'running'], ['AGENT_NOT_FOUND', 'gone'], ['INVALID_HOME', 'elsewhere'],
])
const refusal = (error: unknown, message: string) => new AgentClientError(typeof error === 'string' ? error : 'INVALID_REPLY', message)

/** [work], or the end of [signal] if that comes first. Nothing is left on the signal. */
async function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  let stop!: () => void
  const ended = new Promise<never>((_, reject) => {
    stop = () => { reject(signal.reason) }
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
  })
  try { return await Promise.race([ended, work]) } finally { signal.removeEventListener('abort', stop) }
}

/** It asks something with no dialog's name, as the limit menu has none. */
const asksUnnamed = ({ state, dialog }: Look): boolean => state === 'asks' && dialog === null

/** The rows of the one question that [payload] asks. None when an answer to it can be any text, as to an agent's own. */
function rowsOf({ questions }: Record<string, unknown>): string[] {
  const [first, ...more] = Array.isArray(questions) ? questions as Array<{ options?: unknown; multi?: unknown; canText?: unknown } | null> : []
  const { options, multi, canText } = first ?? {}
  return more.length || multi || canText || !Array.isArray(options) ? [] : options.filter((each): each is string => typeof each === 'string')
}

/** What names the agent of a row, as it is in that conversation, to `agent_close`. */
const closing = ({ agentId, sessionId, registeredAt }: AgentView) => ({ agentId, sessionId, createdAt: new Date(registeredAt).toISOString() })

/** [drawn]: with the commands that its screen alone counts. */
async function lookOn(line: Daemon, row: AgentView, drawn: boolean): Promise<Look> {
  const { activity, dialog, backgroundCommands, background, inputUnderWay } = await line.request('agent_close', { ...closing(row), mode: 'inspect' })
  const state = STATES.get(activity) ?? 'unknown'
  // An agent whose turn is held open has the count as well, and is at work.
  const shown = drawn && state === 'idle' ? (background as { count?: unknown } | undefined)?.count : undefined
  const commands = shown ?? backgroundCommands
  return {
    state, dialog: state === 'asks' && typeof dialog === 'string' ? dialog : null,
    // Null: the engine can't say. The restart then goes ahead too.
    commands: typeof commands === 'number' ? commands : 0,
    ...(inputUnderWay === true ? { coming: true as const } : {}),
  }
}

function unconfirmed(): never {
  throw new AgentClientError('RESTART_UNCONFIRMED', 'It is not known how the restart ended.')
}

/** What a restart's [answer] says of its end. Null: none yet, or none that is known here. */
function endOf(answer: Record<string, unknown>, sessionId: string): Restarted | null {
  switch (answer.state) {
    case 'created': {
      const bound = (answer.agent as { sessionId?: unknown } | undefined)?.sessionId
      return { ran: 'new', sessionId: typeof bound === 'string' && bound ? bound : null }
    }
    // It came back, and has been closed since.
    case 'unavailable': return { ran: 'none' }
    case 'unconfirmed': return answer.reason === 'none' ? { ran: 'none' } : unconfirmed()
    case 'missing': case 'cancelled': return { refused: 'other' }
    case 'failed': {
      const { code, reason } = (answer.failure ?? {}) as { code?: unknown; reason?: unknown }
      // The core starts the old home with this conversation or not at all.
      if (code === 'RESTART_FAILED') return reason === 'old_home' ? { ran: 'old', sessionId } : unconfirmed()
      return { refused: (code === 'SESSION_NOT_IDLE' ? NOT_IDLE : REFUSALS).get(code === 'SESSION_NOT_IDLE' ? reason : code) ?? 'other' }
    }
    default: return null
  }
}

const canMove = (line: Daemon): boolean => line.features?.includes('restart-home') === true

/** The line [connect] opens, given up after as long as a request is waited for. A core can take it and never say that it has
 *  (on Windows, while its list of the computer's processes does not end): an add or a switch would stand there for good. */
export async function openInTime(connect: () => Promise<Daemon>): Promise<Daemon> {
  const opening = connect()
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([opening, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new AgentClientError('TIMEOUT', 'Harness did not open a line in time. Try again.')) }, DEFAULT_TIMEOUT_MS)
    })])
  } catch (error) {
    // It may open yet, with nobody left to close it.
    opening.then((late) => { late.close() }, () => {})
    throw error
  } finally { clearTimeout(timer) }
}

export function createCoreDoor(connect: (asked?: Asked) => Promise<Daemon> = (asked) => openDaemon(whereFor(undefined), undefined, undefined, asked)): CoreDoor {
  const open = (asked?: Asked): Promise<Daemon> => openInTime(() => connect(asked))
  async function ask(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const line = await open()
    try { return await line.request(type, payload) } finally { line.close() }
  }

  let places = WATCHES
  const queue: (() => void)[] = []
  function leave(): void {
    const next = queue.shift()
    if (next) next()
    else places++
  }
  async function enter(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (places > 0) { places--; return }
    await new Promise<void>((resolve, reject) => {
      const go = () => { signal.removeEventListener('abort', off); resolve() }
      // Out of the line at once, so that no place is given to one that has gone.
      const off = () => { queue.splice(queue.indexOf(go), 1); reject(signal.reason) }
      signal.addEventListener('abort', off, { once: true })
      queue.push(go)
    })
  }

  /** The first look that [is] so. */
  async function follow(line: Daemon, row: AgentView, signal: AbortSignal, is: (look: Look) => boolean | Promise<boolean>, drawn: boolean): Promise<Look> {
    let changed = false, broken: AgentClientError | null = null, wake = () => {}
    const heard = (agentId: string) => { if (agentId === row.agentId) { changed = true; wake() } }
    const lost = (error: AgentClientError) => { broken = error; wake() }
    /** The next change, or [ms] gone by. */
    const next = async (ms: number | undefined): Promise<void> => {
      let timer: NodeJS.Timeout | undefined
      try {
        await until(signal, new Promise<void>((resolve) => {
          wake = resolve
          if (changed || broken) resolve()
          else if (ms !== undefined) timer = setTimeout(resolve, ms)
        }))
      } finally { clearTimeout(timer) }
      if (broken) throw broken
    }
    // Followed before the first look, so that no change falls between the two.
    if (!await until(signal, line.watch?.([row.agentId], heard, lost) ?? Promise.resolve(false))) {
      throw new AgentClientError('WATCH_REFUSED', 'Harness did not follow the agent.')
    }
    for (let again = 0; ; again++) {
      if (changed) again = 0
      changed = false
      const seen = await until(signal, lookOn(line, row, drawn))
      if (await until(signal, Promise.resolve(is(seen)))) return seen
      await next(LOOK_AGAIN_MS[again])
    }
  }

  async function watched(row: AgentView, signal: AbortSignal, is: (look: Look) => boolean | Promise<boolean>, drawn = false): Promise<Look> {
    await enter(signal)
    try {
      const opening = open()
      let line: Daemon
      try { line = await until(signal, opening) } catch (error) {
        // It may open yet, with nobody left to close it.
        opening.then((late) => { late.close() }, () => {})
        throw error
      }
      try { return await follow(line, row, signal, is, drawn) } finally { line.close() }
    } finally { leave() }
  }

  /** [watched], for MENU_MS at most. Null: not in that time. */
  async function watchedMenu(row: AgentView, is: (look: Look) => boolean | Promise<boolean>): Promise<Look | null> {
    const over = new AbortController(), timer = setTimeout(() => { over.abort() }, MENU_MS)
    try { return await watched(row, over.signal, is) } catch (error) {
      if (over.signal.aborted) return null
      throw error
    } finally { clearTimeout(timer) }
  }

  /** The rows of the question that the agent stands at, as a line is told them as it opens. `untold`: it asks, and the core
   *  hasn't read what yet. Null: it asks nothing, or at a dialog that has a name. */
  async function asking(row: AgentView): Promise<readonly string[] | 'untold' | null> {
    let rows: readonly string[] | 'untold' = 'untold'
    const line = await open((agentId, payload) => { if (agentId === row.agentId) rows = rowsOf(payload) })
    try { return asksUnnamed(await lookOn(line, row, false)) ? rows : null } finally { line.close() }
  }

  /** The rows of the question that is open, waited for while the core hasn't read it yet. Null: none that could be the menu. */
  async function openRows(row: AgentView): Promise<readonly string[] | null> {
    // Another engine's question of the same words would be an agent's own.
    if (row.engine !== 'claude') return null
    let rows = await asking(row)
    // Followed first, so that one the core reads from now on is told of.
    if (rows === 'untold') await watchedMenu(row, async () => (rows = await asking(row)) !== 'untold')
    return rows === 'untold' ? null : rows
  }

  /** The end of the restart that [payload] asks for, of the agent in [sessionId]. */
  async function restarted(sessionId: string, payload: Record<string, unknown> & { creationId: string }): Promise<Restarted> {
    const line = await open()
    let answer: Record<string, unknown> | null
    try {
      // An older one takes no notice of `home`: it would restart the agent where it is, and say that it did.
      if (!canMove(line)) return { refused: 'unsupported' }
      answer = await line.request('agent_restart', payload, RESTART_MS).catch(() => null)
    } finally { line.close() }
    // INTERNAL can come after the restart ran. Any other code comes before it.
    if (typeof answer?.error === 'string' && answer.error !== 'INTERNAL') return { refused: REFUSALS.get(answer.error) ?? 'other' }
    return (answer && endOf(answer, sessionId)) ?? endBy(payload.creationId, sessionId)
  }
  async function endBy(creationId: string, sessionId: string): Promise<Restarted> {
    for (const ms of STATUS_MS) {
      await wait(ms)
      const status = await ask('agent_create_status', { creationId }).catch(() => null), end = status && endOf(status, sessionId)
      if (end) return end
    }
    return unconfirmed()
  }

  return {
    async look(row, drawn = true) {
      const line = await open()
      try { return await lookOn(line, row, drawn) } finally { line.close() }
    },
    settled: (row, signal, drawn) => watched(row, signal, ({ state }) => state !== 'working' && state !== 'unreadable', drawn),
    rested: (row, signal) => watched(row, signal, ({ state }) => state === 'idle' || state === 'draft'),
    async closeLimitMenu(row) {
      const rows = await openRows(row), stop = rows && limitMenuAnswer(rows, 'stop')
      // One of the agent's own questions has no rows (rowsOf).
      if (!stop) return rows?.length ? 'unknown' : null
      const { ok } = await ask('question_response', { agentId: row.agentId, ...stop, requestId: '' })
      if (ok !== true) return null
      // When that can't be seen, the next look says what there is.
      await watchedMenu(row, (look) => !asksUnnamed(look)).catch(() => {})
      return 'closed'
    },
    async waitAtLimitMenu(row, rows) {
      const wait = limitMenuAnswer(rows, 'wait')
      // The rows a client sends don't say whether the question takes any text, as each of an agent's own does.
      if (!wait || !isDeepStrictEqual(await openRows(row), rows)) return false
      const { ok, error } = await ask('question_response', { agentId: row.agentId, ...wait, requestId: '' })
      if (ok === true) return true
      if (error === 'STALE_QUESTION') return false
      throw refusal(error, 'Harness did not answer the limit menu.')
    },
    restart: ({ row: { agentId }, sessionId, home, bytes, commandsMayEnd, creationId }) => restarted(sessionId, {
      agentId, home, sessionId, creationId, transcriptBytes: bytes, ...(commandsMayEnd ? { endBackground: commandsMayEnd } : {}),
    }),
    restartHere: ({ agentId, sessionId }, creationId) => restarted(sessionId!, { agentId, creationId }),
    restartEnd: ({ sessionId }, creationId) => endBy(creationId, sessionId!),
    async moves() {
      const line = await open()
      try { return canMove(line) } finally { line.close() }
    },
    async interrupt({ agentId, engine }) {
      const line = await open().catch(() => null)
      if (!line) return 'rejected'
      try {
        const { ok, possibly } = await line.request('agent_keys', { agentId, keys: ['Escape'], engine, deadlineMs: Date.now() + KEY_MS }, 2 * KEY_MS)
        return ok === true ? 'taken' : possibly === true ? 'possibly' : 'rejected'
      } catch { return 'possibly' } finally { line.close() }
    },
    async say(agentId, text, inputId) {
      const line = await open()
      try {
        const { state, reason, error, cancelled } = await line.request('input_ack', { agentId, text, inputId, ackMs: SAY_MS, takenMs: SAY_MS }, 2 * SAY_MS + 10_000)
        if (state === 'taken') return 'taken'
        // Called off: it waited for words the person has in the box, and none of it was typed.
        return NOT_TAKEN.has(error) || cancelled === true || (state === 'rejected' && !IN_ITS_BOX.has(reason)) ? 'rejected' : 'unsure'
      } catch { return 'unsure' } finally { line.close() }
    },
    async usage(engine, id, asked) {
      const askUsage = () => ask('usage_read', { profile: { engine, id }, ...asked ? { [asked]: true } : {} })
      let answer = await askUsage()
      if (answer.error === 'SERVICE_UNAVAILABLE') {
        await wait(AGAIN_MS)
        answer = await askUsage()
      }
      const { error, providers } = answer
      if (error === 'SERVICE_UNAVAILABLE') throw new AgentClientError(error, 'Harness did not read the usage.')
      const [read] = (providers ?? []) as Array<{ account: string | null; windows?: UsageWindow[] }>
      return read?.account && read.windows ? { key: read.account, windows: read.windows } : null
    },
    async endSignIn(id) {
      const { error, state } = await ask('engine_sign_in', { account: id, cancel: true })
      if (state !== 'cancelled') throw refusal(error, 'Harness did not end the sign-in.')
    },
    async signInStands(id) {
      const { error, state } = await ask('engine_sign_in', { account: id })
      // Its folder is gone, and nothing signs in there.
      if (error === 'ACCOUNT_NOT_FOUND') return 'none'
      if (!STANDS.has(state as SignInStands)) throw refusal(error, 'Harness did not say how the sign-in stands.')
      return state as SignInStands
    },
    async close(row) {
      const line = await open()
      try { return (await line.request('agent_close', { ...closing(row), mode: 'now' }, CLOSE_MS)).closed === true } finally { line.close() }
    },
    async toDefault(agentId, home) {
      const { ok, error } = await ask('agent_saved_home', { agentId, home })
      if (ok === true) return 'done'
      const not = NOT_MOVED.get(error)
      if (!not) throw refusal(error, 'Harness did not move the stopped agent.')
      return not
    },
  }
}
