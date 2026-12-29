/**
 * What an agent still runs once its turn is over: how many commands, on its row as `background`
 * (docs/plans/2026-12-24-background-state-design.md). The daemon pushes a turn's start and end, and no engine says when one
 * of its commands is over, so this looks 2 s after a turn's end, and each minute from then on while some run. An Antigravity
 * at work is looked at too, as its open turn may only wait on them, and 2 s after a prompt, which joins that turn and
 * starts none.
 *
 * In the edge host, and on Windows in the core's process. It holds a small record of each live agent, in memory alone, and
 * one timer, only while a look is due. Of what it reads, a process table or the answer to an `inspect`, it keeps the number:
 * no log line has a command, a path or a name.
 */
import { openInTime } from '../accounts/coreDoor.js'
import { createTurnWatch } from '../accounts/turns.js'
import { openDaemon, whereFor, type Daemon } from '../agentClient/daemon.js'
import type { AgentView, CoreApi, ServiceRequests } from '../core/api.js'
import { claudeCommandsIn, type Background } from '../lib/backgroundCommands.js'
import { errorKind } from '../lib/log.js'
import { processRows, type ProcessRow } from '../lib/processTable.js'
import { sameProcessIdentity } from '../lib/terminalRuntime.js'

/** After a turn's end, for the process table and Antigravity's screen, and so that turns in quick succession are looked at
 *  once; and after an Antigravity is told at work, or is given a prompt there. Codex needs none of it: the redraw that ends
 *  its turn has its line of what still runs (20 ms, 0.180.0). */
export const LOOK_AFTER_MS = 2_000
export const LOOK_EVERY_MS = 60_000
/** Measured in a Linux container with stand-in engines: a look costs the daemon 10 ms at the median, and 49 ms at most with
 *  this many at once. */
export const LOOKS_AT_ONCE = 8
/** Between the starts of two looks, when many are due. */
export const START_GAP_MS = 250
/** The most agents one watch may name (core/toolWatches.ts, whose number the spec holds this to). */
export const WATCH_MAX = 128
export const FOLLOWED_MAX = 2 * WATCH_MAX

const ENGINES: ReadonlySet<string> = new Set(['claude', 'codex', 'agy'])

export interface BackgroundDeps {
  /** A line to this computer's own daemon. */
  open(): Promise<Daemon>
  rows(): Promise<ProcessRow[] | null>
  platform: NodeJS.Platform
  /** Each time the daemon is back. */
  reconnected(listener: () => void): void
  log(line: string): void
}

interface Agent {
  row: AgentView
  /** Goes up at a turn's start and end, at a prompt in an Antigravity's open turn, at another conversation and as the agent
   *  ends: what a look says of it counts only while this is the number it was asked at. */
  run: number
  /** Null: not known, so the daemon's list is asked. */
  at: 'work' | 'rest' | null
  /** Its turns are told. */
  followed: boolean
  /** What its row was given last; undefined until something is known of it, as an earlier run of this may have been right. */
  shown?: { background?: Background }
  /** The last look did not say how many. */
  missed: boolean
  /** When it is looked at next. */
  due?: number
  /** A look is under way, and a second would only make a person's Close wait longer. */
  looking: boolean
}

const failure = (code: string): Error => Object.assign(new Error('look failed'), { code })
/** A step of the clock moves no look. */
const now = (): number => performance.now()

export function startBackground(core: CoreApi, {
  open = () => openDaemon(whereFor(undefined)), rows = processRows, platform = process.platform, reconnected = () => {},
  log = (line) => console.warn(line),
}: Partial<BackgroundDeps> = {}): ServiceRequests {
  const agents = new Map<string, Agent>()
  let line: Promise<Daemon> | undefined
  let timer: NodeJS.Timeout | undefined
  let busy = 0, lastStart = -Infinity, failed = '', saidTooMany = false

  function show(a: Agent, background: Background | null): void {
    a.shown = background ? { background } : {}
    core.agents.publishFrame?.(a.row, a.shown)
  }

  /** What was known of it no longer holds. */
  function turned(a: Agent, at: Agent['at'], inMs?: number): void {
    a.run++
    a.missed = false
    a.at = at
    a.due = inMs === undefined ? undefined : now() + inMs
  }

  /** Only an Antigravity's open turn may be one that waits on its commands, and the daemon doesn't tell when that begins or
   *  is over: it is looked at soon, then each minute, and soon after each prompt (`prompted` below). What is shown stays until
   *  that look, also as a turn starts: its start is told 5 s in, when a look may have seen it wait already. A count the turn
   *  before left has no `waits`, so beside a turn at work every app reads it as Working. */
  function working(a: Agent): void {
    a.at = 'work'
    if (a.row.engine === 'agy') a.due = now() + LOOK_AFTER_MS
    else show(a, null)
  }

  /** What the daemon's list says of it. */
  function place(a: Agent, state: unknown): void {
    a.missed = false
    if (state === 'working') working(a)
    else if (state === 'idle') { a.at = 'rest'; a.due = now() + LOOK_AFTER_MS }
    // Its turn is open and nobody can tell what it does: the next thing told of it says.
    else show(a, null)
  }

  /** What a look said. One that doesn't say how many is made once more, and what is shown stays until then, unless it says
   *  that the agent works or asks. */
  function hear(a: Agent, { activity, background }: { activity?: unknown; background?: Background }): void {
    const again = a.at === 'work' || (background ? background.count > 0 : !a.missed)
    if (background) show(a, background.count > 0 ? background : null)
    else if (a.missed || activity === 'working' || activity === 'needs_input') show(a, null)
    a.missed = !background
    if (again) a.due = now() + LOOK_EVERY_MS
  }

  /** Closes the line the looks share, and with it whatever still waits on it. */
  function hangUp(mine = line): void {
    if (line === mine) line = undefined
    mine?.then((daemon) => { daemon.close() }, () => {})
  }

  async function ask(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const mine = line ??= openInTime(open)
    let answer: Record<string, unknown>
    try { answer = await (await mine).request(type, payload) } catch (error) {
      hangUp(mine)
      throw error
    }
    if (typeof answer.error === 'string') throw failure(answer.error)
    return answer
  }

  const isDue = (a: Agent): a is Agent & { due: number } => a.due !== undefined && !a.looking
  const waiting = () => [...agents.values()].filter(isDue).sort((a, b) => a.due - b.due)

  function arm(): void {
    clearTimeout(timer)
    const [next] = waiting()
    if (!busy && !(next && next.due <= now())) hangUp()
    if (!next || busy === LOOKS_AT_ONCE) return
    timer = setTimeout(look, Math.max(next.due, lastStart + START_GAP_MS) - now())
    timer.unref()
  }

  /** The look that is due first, with those that the same read answers for. */
  function look(): void {
    const all = waiting(), [first] = all, when = Math.max(first.due, now())
    const inTable = ({ row: { engine } }: Agent) => engine === 'claude' && platform !== 'win32'
    if (!first.at) {
      read(all.filter((a) => !a.at && a.due <= when), async () => {
        const { agents: listed } = await ask('agents_list', {})
        const states = new Map((listed as { id: string; activity?: { state?: unknown } | null }[]).map(({ id, activity }) => [id, activity?.state]))
        return (a) => place(a, states.get(a.row.agentId))
      })
    } else if (inTable(first)) {
      // Those in Background are read with it, so that however many there are, they share one table a minute.
      read(all.filter((a) => a.at && inTable(a) && (a.due <= when || (!a.missed && a.shown?.background))), async () => {
        const table = await rows()
        if (!table) throw failure('TABLE_UNREAD')
        return (a) => {
          const count = claudeCommandsIn(table, a.row.processIdentity)
          hear(a, count === null ? {} : { background: { count } })
        }
      })
    } else {
      const { agentId, sessionId, registeredAt } = first.row
      read([first], async () => {
        const answer = await ask('agent_close', { agentId, sessionId, createdAt: new Date(registeredAt).toISOString(), mode: 'inspect' })
        return (a) => hear(a, answer)
      })
    }
  }

  function read(group: Agent[], asked: () => Promise<(a: Agent) => void>): void {
    const runs = group.map(({ run }) => run)
    busy++
    lastStart = now()
    for (const a of group) { a.looking = true; a.due = undefined }
    void asked().then((tell) => { failed = ''; return tell }, (error) => {
      const kind = errorKind(error)
      if (kind !== failed) log(`[background] look failed · ${kind}`)
      failed = kind
      return (a: Agent) => hear(a, {})
    }).then((tell) => {
      busy--
      group.forEach((a, i) => {
        a.looking = false
        if (a.run === runs[i]) tell(a)
      })
      arm()
    })
    arm()
  }

  const about = (agentIds: string[], heard: (a: Agent) => void): void => {
    for (const id of agentIds) {
      // A line may still tell of one that is gone.
      const a = agents.get(id)
      if (a) heard(a)
    }
    arm()
  }
  const watches = [0, WATCH_MAX].map((from) => ({ from, turns: createTurnWatch({
    name: 'background', turnsOnly: true, open, log,
    // Told again of one at work already once others are followed too: no new turn.
    works: (id) => about([id], (a) => {
      if (a.at === 'work') return
      turned(a, 'work')
      working(a)
    }),
    // It joins the open turn, so no start is told. A look under way read the screen before it: its answer is dropped, or the
    // next look would be a minute later.
    prompted: (id) => about([id], (a) => {
      if (a.row.engine === 'agy' && a.at === 'work') turned(a, 'work', LOOK_AFTER_MS)
    }),
    // A turn's start is told at its first beat, 5 s in, so of a shorter one only the end is: a look meanwhile counted what
    // that turn ran itself.
    ended: (id) => about([id], (a) => {
      turned(a, 'rest', LOOK_AFTER_MS)
      show(a, null)
    }),
    // Or it was asked something, and goes on: the list says which.
    rests: (id) => about([id], (a) => turned(a, null, 0)),
    caughtUp: (ids) => about(ids, (a) => {
      a.followed = true
      turned(a, null, 0)
    }),
  }) }))
  const follow = (): void => {
    const ids = [...agents.keys()]
    for (const { from, turns } of watches) turns.follow(ids.slice(from, from + WATCH_MAX))
  }
  reconnected(() => { for (const { turns } of watches) turns.again() })

  function left(a: Agent): void {
    a.run++
    agents.delete(a.row.agentId)
    follow()
  }

  function told(row: AgentView): void {
    const a = agents.get(row.agentId)
    if (!ENGINES.has(row.engine)) {
      if (!a) return
      a.row = row
      show(a, null)
      left(a)
      arm()
    } else if (!a) {
      const added: Agent = { row, run: 0, at: null, followed: false, missed: false, looking: false }
      agents.set(row.agentId, added)
      follow()
      if (agents.size <= FOLLOWED_MAX) return
      show(added, null)
      if (!saidTooMany) log(`[background] more than ${FOLLOWED_MAX} agents: the rest read Idle`)
      saidTooMany = true
    } else {
      const was = a.row
      a.row = row
      if (isSame(was, row)) {
        // This may be a new run of the core, or a new connection to it, which has nothing of what was shown.
        if (a.shown) core.agents.publishFrame?.(row, a.shown)
        return
      }
      turned(a, null, a.followed ? 0 : undefined)
      show(a, null)
      arm()
    }
  }

  core.agents.follow?.((event) => {
    if (event.kind === 'running') told(event.session)
    else if (event.kind === 'ended') about([event.agentId], left)
  }, { each: true, frames: true })
  return {}
}

/** The same conversation of the same engine's process. */
const isSame = (a: AgentView, b: AgentView): boolean => a.engine === b.engine && a.sessionId === b.sessionId
  && (a.processIdentity === b.processIdentity || sameProcessIdentity(a.processIdentity, b.processIdentity))
