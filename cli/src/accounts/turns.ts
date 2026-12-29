/**
 * When a turn of an agent ends, as the daemon pushes it to any tool that follows the agent (core/toolWatches.ts): by one
 * line for all that are followed, and none while there are none. What ended while nobody was told, before an agent was
 * followed or while the line was cut, is for the caller to look at: `caughtUp`.
 */
import type { Daemon } from '../agentClient/daemon.js'
import { TOOL_WATCH_MAX_AGENTS } from '../core/toolWatches.js'
import { errorKind } from '../lib/log.js'
import { openInTime } from './coreDoor.js'

/** How often a line that was cut or didn't open is tried again by itself: 1 s later, then twice as long each time. */
const TRIES_MAX = 6

export function createTurnWatch({ name = 'accounts', turnsOnly, works, prompted, open, ended, rests, caughtUp, asked, log }: {
  /** Whose line it is, in the log. */
  name?: string
  /** No question of theirs is looked for on this line's account (agentClient/daemon.ts `watch`). */
  turnsOnly?: true
  /** It started to work. */
  works?(agentId: string): void
  /** It was given a prompt, which may have joined its open turn: told only on a line with `turnsOnly`, never its words. */
  prompted?(agentId: string): void
  open(): Promise<Daemon>
  ended(agentId: string): void
  /** A question of its opened: its words are not told here, only that it asks. */
  asked?(agentId: string): void
  /** It waits for nobody, or a question of its was answered, with no turn that ended: one that was asked between two. */
  rests(agentId: string): void
  /** [added] are followed and were not just before: all of them after a line that was cut. */
  caughtUp(added: string[]): void
  log(line: string): void
}): {
  /** These and no others from now on, the first ones where they are too many. */
  follow(agentIds: readonly string[]): void
  /** The daemon is back. */
  again(): void
} {
  let wanted: string[] = []
  /** Whom the line follows, but for those not wanted since. */
  let told = new Set<string>()
  let line: Daemon | null = null
  let running = false, changed = false, tries = 0
  let timer: NodeJS.Timeout | undefined

  async function sync(): Promise<void> {
    changed = true
    if (running) return
    running = true
    clearTimeout(timer)
    while (changed) {
      changed = false
      try { await tellDaemon() } catch (error) { failed(error) }
    }
    running = false
  }

  async function tellDaemon(): Promise<void> {
    if (wanted.length) line ??= await openInTime(open)
    // What was asked for while it opened is in this one.
    changed = false
    const ids = wanted, mine = line
    if (!mine) return
    if (!ids.length) return drop()
    const follows = await mine.watch?.(ids, (agentId, { type, payload }) => {
      if (type === 'turn_ended') ended(agentId)
      else if (type === 'agent_activity' && payload.state === 'working') works?.(agentId)
      else if (type === 'user_message') prompted?.(agentId)
      else if (type === 'commander_question') asked?.(agentId)
      else if (type === 'commander_question_close' || type === 'agent_activity' && payload.state === 'idle') rests(agentId)
    }, (error) => {
      if (line === mine) failed(error)
    }, turnsOnly && { turnsOnly })
    if (!follows) throw Object.assign(new Error('not followed'), { code: 'WATCH_REFUSED' })
    // It was cut just after its answer.
    if (line !== mine) return
    tries = 0
    const added = ids.filter((id) => !told.has(id))
    told = new Set(ids)
    if (added.length) caughtUp(added)
  }

  function drop(): void {
    line?.close()
    line = null
    told = new Set()
  }

  function failed(error: unknown): void {
    drop()
    if (!tries) log(`[${name}] turns not followed · ${errorKind(error)}`)
    clearTimeout(timer)
    if (!wanted.length || tries === TRIES_MAX) return
    timer = setTimeout(() => { void sync() }, 1_000 * 2 ** tries++)
    timer.unref()
  }

  return {
    follow(agentIds) {
      const next = agentIds.slice(0, TOOL_WATCH_MAX_AGENTS).sort()
      if (next.length === wanted.length && next.every((id, i) => id === wanted[i])) return
      wanted = next
      // One that is wanted again before the line is told of this is another run of its agent, which nobody has looked at.
      for (const id of told) if (!next.includes(id)) told.delete(id)
      if (!wanted.length) clearTimeout(timer)
      void sync()
    },
    again() {
      tries = 0
      if (wanted.length && !line) void sync()
    },
  }
}
