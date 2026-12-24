/**
 * A Codex Harness launched that stops on "Update available" goes on by Skip (#6109): nobody may watch it, and every
 * agent after it on this computer would stop at the same screen. Skip is the screen's option 2, for this launch only,
 * which Codex's own Esc chooses too (update_prompt.rs, rust-v0.178.0); never "Skip until next version", which writes the
 * person's choice into their Codex settings. Only a launch with no task, or a resume (a restore, a restart, an account
 * move), stops there: Codex given its task as an argument shows a line and runs it (0.175-0.179, the #6109 real run).
 * Codex then goes on with the launch it was given, so nothing is typed. Nothing is kept of it. A message Harness sends
 * it after a restart waits for the screen to be gone (`gone`, accounts/switcher.ts `sayLater`).
 *
 * Only a Codex Harness started (harnessCodex). Its screen is read by the daemon as it is now (`agent_close` `inspect`, accounts/coreDoor.ts `look`): once when
 * this service first hears of it, which finds one that waited from before this version, as its launch starts, and each
 * time it asks a question while its launch may still show the screen (the core's launch read, LAUNCH_READ_MS). It is
 * read again right before the key: an answer of the person's, or any other screen meanwhile, gets nothing. The key goes
 * with the engine's name, so the core refuses it for another agent in that pane.
 *
 * Nothing else asks again for one already waiting, its question rung long ago: a read that failed is tried again, and
 * a key is followed by a read a little later, which presses again while both reads still show the screen. Nothing reads
 * it between a key and that read, so no second Esc goes in before Codex has drawn the first away. Both bounded: past
 * them a line says so: left at the screen once its keys are used up, reads stopped once none could be read.
 */
import { errorKind } from '../lib/log.js'
import { LAUNCH_READ_MS } from '../lib/questionController.js'
import type { RegisteredSession } from '../lib/registry.js'
import type { AgentLife } from '../core/api.js'
import type { CoreDoor } from './coreDoor.js'

/** How many agents are read at once: each read is a capture of its pane by the daemon. */
export const SKIP_AT_ONCE = 4
/** The most launches followed at once: a watch names at most 128 (core/toolWatches.ts). More wait their turn. */
export const SKIP_FOLLOW_MAX = 128
/** Keys a launch, whatever became of each. */
export const SKIP_TRIES = 3
/** From a key to the read that says whether it was taken: the core turned it down with nothing gone in, or it went in. */
export const SKIP_CHECK_MS = { rejected: 2_000, taken: 5_000, possibly: 5_000 } as const
/** From a read that failed, or that the daemon could not make, to the next: then it is left. */
export const SKIP_REREAD_MS: readonly number[] = [2_000, 10_000, 60_000]
/** The same while its launch read lasts, at the gaps the core's own launch read takes after its first minute (1, 2, 4,
 *  8, 16, 30 min, lib/questionController.ts BACK_OFF_MIN): a slow start may stay blank past 72 s (#6109, real run). */
export const LAUNCH_REREAD_MS: readonly number[] = [...SKIP_REREAD_MS, 120_000, 240_000, 480_000, 960_000, 1_800_000]

/**
 * A Codex Harness started. Every row is a pane Harness made: discovery keeps only the panes this daemon tagged
 * (lib/tmuxAgentDiscovery.ts `ownedHere`), so a Codex in a terminal of the person's own is never a row. Whatever its
 * launch says (none on rows older than launch records, held, failed past its start timeout), Codex stands there because
 * Harness launched, restored, restarted, resumed or moved it. But not in a terminal Harness opened for the person
 * (`terminalHost`): there the person typed `codex`, and a restore brings back the shell, never Codex. Nor a guest's,
 * whom only that guest drives.
 */
const harnessCodex = (row: RegisteredSession): boolean => row.engine === 'codex' && !row.terminalHost && !row.guest

type Screen = 'update' | 'other' | 'unread'

export function createCodexUpdateSkip({ door, follow, log, launchMs = LAUNCH_READ_MS }: {
  door: Pick<CoreDoor, 'look' | 'interrupt'>
  /** These agents' questions and turns, and no others, are told from now on. */
  follow(agentIds: readonly string[]): void
  log(line: string): void
  launchMs?: number
}): {
  /** What the core told of an agent. */
  heard(event: AgentLife): void
  /** A question of a followed agent opened. */
  asked(agentId: string): void
  /** A turn of a followed agent ended: its launch is past the screen. */
  ended(agentId: string): void
  /** The agents followed since the last of these are followed now: one asked before is read. */
  caughtUp(): void
  /** A question of a followed agent closed, or it rests: whatever it showed is gone. */
  rests(agentId: string): void
  /** True once that agent's update screen is gone, as a read here, its question's close or its end tells; false when
   *  [ms] are over first; null when another wait for it began, or [signal] ended it. Pushed, never polled: a message
   *  Harness sends it after a restart waits for this (#6109). */
  gone(agentId: string, ms: number, signal?: AbortSignal): Promise<boolean | null>
} {
  /** Every Codex of Harness's launch heard of, as last told. */
  const rows = new Map<string, RegisteredSession>()
  /** The launches followed, each until its read would end. */
  const launching = new Map<string, NodeJS.Timeout>()
  /** Launches beyond SKIP_FOLLOW_MAX, in the order they started. */
  const waiting: string[] = []
  /** Keys pressed, and reads failed in a row, in this launch. */
  const keys = new Map<string, number>()
  const failed = new Map<string, number>()
  /** Who waits for each agent's screen to be gone: one wait each, as each is a switch's. */
  const waits = new Map<string, (gone: boolean | null) => void>()
  /** A read due later, after a key or a failed read: no other reads it meanwhile, but a question after a failed read. */
  const due = new Map<string, { timer: NodeJS.Timeout; after: 'key' | 'read' }>()
  /** Left at the screen in this launch: read no more until it launches again, or, left unread, until it asks. */
  const left = new Map<string, 'keys' | 'unread'>()
  const queued: string[] = []
  const reading = new Set<string>()
  /** Told again while it was read: read once more after. Asked: as a question does. */
  const again = new Set<string>()
  const askedAgain = new Set<string>()
  /** Followed since the watch last caught up: a question asked between its read and the watch was not heard. */
  const fresh = new Set<string>()

  function look(agentId: string): void {
    if (!rows.has(agentId) || due.has(agentId) || left.has(agentId)) return
    if (reading.has(agentId)) { again.add(agentId); return }
    if (!queued.includes(agentId)) queued.push(agentId)
    next()
  }

  function next(): void {
    while (reading.size < SKIP_AT_ONCE && queued.length) void skip(queued.shift()!)
  }

  function later(agentId: string, ms: number, after: 'key' | 'read'): void {
    const timer = setTimeout(() => {
      due.delete(agentId)
      look(agentId)
    }, ms)
    timer.unref?.()
    due.set(agentId, { timer, after })
  }

  /** No more reads this launch: its keys used up while two reads still showed the screen, or none could be read. */
  function leave(agentId: string, why: 'keys' | 'unread', pressed = 0): void {
    left.set(agentId, why)
    log(why === 'keys' ? `[codex-update] left at the screen · ${pressed} keys` : '[codex-update] reads stopped · unread')
  }

  async function read(row: RegisteredSession): Promise<Screen> {
    try {
      const { state, dialog } = await door.look(row)
      if (state === 'unreadable' || state === 'unknown') return 'unread'
      return state === 'asks' && dialog === 'update' ? 'update' : 'other'
    } catch (error) {
      log(`[codex-update] read failed · ${errorKind(error)}`)
      return 'unread'
    }
  }

  /**
   * Its question opened: the best sign there is that a screen is drawn, so it wins over reads that failed (a launch not
   * drawn yet reads as unknown) and is read now. Never over the wait after a key, nor once its keys are used up.
   */
  function asked(agentId: string): void {
    if (reading.has(agentId)) { askedAgain.add(agentId); return }
    const wait = due.get(agentId)
    if (wait?.after === 'read') {
      clearTimeout(wait.timer)
      due.delete(agentId)
    }
    if (left.get(agentId) === 'unread') left.delete(agentId)
    failed.delete(agentId)
    look(agentId)
  }

  /** Both reads say the screen, the second right before the key, or what else they say. */
  async function atScreen(agentId: string): Promise<Screen> {
    const row = rows.get(agentId)
    if (!row) return 'other'
    const first = await read(row)
    if (first !== 'update' || !rows.has(agentId)) return first
    // Read again right before the key: the person may have answered, or another screen come up.
    const second = await read(row)
    if (second === 'other') log('[codex-update] skip not sent · the screen changed')
    return second
  }

  async function skip(agentId: string): Promise<void> {
    reading.add(agentId)
    try {
      const screen = await atScreen(agentId)
      if (!rows.has(agentId)) return
      if (screen === 'unread') {
        const n = failed.get(agentId) ?? 0
        const gaps = launching.has(agentId) ? LAUNCH_REREAD_MS : SKIP_REREAD_MS
        if (n >= gaps.length) { leave(agentId, 'unread'); return }
        failed.set(agentId, n + 1)
        later(agentId, gaps[n], 'read')
        return
      }
      failed.delete(agentId)
      if (screen === 'other') { cleared(agentId); return }
      const pressed = keys.get(agentId) ?? 0
      if (pressed >= SKIP_TRIES) { leave(agentId, 'keys', pressed); return }
      keys.set(agentId, pressed + 1)
      again.delete(agentId)
      askedAgain.delete(agentId)
      unfollow(agentId)
      const result = await door.interrupt(rows.get(agentId)!)
      log(`[codex-update] skip · ${result} · ${launching.size + waiting.length} launches followed`)
      // Read once more a little later: still at the screen, Codex did not take it.
      if (rows.has(agentId)) later(agentId, SKIP_CHECK_MS[result], 'key')
    } finally {
      reading.delete(agentId)
      if (askedAgain.delete(agentId)) asked(agentId)
      else if (again.delete(agentId)) look(agentId)
      next()
    }
  }

  function changed(): void { follow([...launching.keys()]) }

  function startFollowing(agentId: string): void {
    if (launching.has(agentId) || waiting.includes(agentId)) return
    if (launching.size >= SKIP_FOLLOW_MAX) { waiting.push(agentId); return }
    const timer = setTimeout(() => { unfollow(agentId) }, launchMs)
    timer.unref?.()
    launching.set(agentId, timer)
    fresh.add(agentId)
    changed()
  }

  function unfollow(agentId: string): void {
    const at = waiting.indexOf(agentId)
    if (at >= 0) waiting.splice(at, 1)
    const timer = launching.get(agentId)
    if (!timer) return
    clearTimeout(timer)
    launching.delete(agentId)
    fresh.delete(agentId)
    // The next waiting launch is followed, and read: what it asked while it waited was not heard.
    const nextUp = waiting.shift()
    if (nextUp) {
      startFollowing(nextUp)
      look(nextUp)
    }
    changed()
  }

  /** A launch's own keys, reads and what is due of them, gone. */
  function newLaunch(agentId: string): void {
    keys.delete(agentId)
    failed.delete(agentId)
    left.delete(agentId)
    clearTimeout(due.get(agentId)?.timer)
    due.delete(agentId)
    askedAgain.delete(agentId)
  }

  function cleared(agentId: string): void {
    waits.get(agentId)?.(true)
  }

  function forget(agentId: string): void {
    cleared(agentId)
    if (!rows.delete(agentId)) return
    newLaunch(agentId)
    again.delete(agentId)
    const at = queued.indexOf(agentId)
    if (at >= 0) queued.splice(at, 1)
    unfollow(agentId)
  }

  return {
    heard(event) {
      if (event.kind !== 'running') {
        forget(event.kind === 'taken' ? event.from : event.agentId)
        return
      }
      const row = event.session
      if (!harnessCodex(row)) { forget(row.agentId); return }
      const was = rows.get(row.agentId)
      rows.set(row.agentId, row)
      if (row.launch?.state === 'starting' && was?.launch?.state !== 'starting') {
        newLaunch(row.agentId)
        startFollowing(row.agentId)
        look(row.agentId)
      } else if (!was) look(row.agentId)
    },
    asked,
    ended: unfollow,
    caughtUp() {
      const ids = [...fresh]
      fresh.clear()
      for (const agentId of ids) look(agentId)
    },
    rests: cleared,
    gone(agentId, ms, signal) {
      waits.get(agentId)?.(null)
      return new Promise((resolve) => {
        const done = (gone: boolean | null): void => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', ended)
          // Each way here is the agent's wait of now: one replaced has its timer and its signal let go already.
          waits.delete(agentId)
          resolve(gone)
        }
        const ended = (): void => { done(null) }
        const timer = setTimeout(() => { done(false) }, ms)
        timer.unref?.()
        waits.set(agentId, done)
        signal?.addEventListener('abort', ended, { once: true })
      })
    },
  }
}
