/**
 * A Codex Harness launched that stops on "Update available" goes on by Skip (#6109): nobody may watch it, and every
 * agent after it on this computer would stop at the same screen. Skip is the screen's option 2, for this launch only,
 * which Codex's own Esc chooses too (update_prompt.rs, rust-v0.178.0); never "Skip until next version", which writes the
 * person's choice into their Codex settings. Only a launch with no task, or a resume (a restore, a restart, an account
 * move), stops there: Codex given its task as an argument shows a line and runs it (0.175-0.179, the #6109 real run).
 * Codex then goes on with the launch it was given, so nothing is typed. Nothing is kept of it. A message Harness sends
 * it after a restart waits for the screen to be gone (`gone`, accounts/switcher.ts `sayLater`).
 *
 * Only a Codex Harness started (harnessCodex). Its screen is read by the daemon as it is now (`agent_close` `inspect`,
 * accounts/coreDoor.ts `look`): once when this service first hears of it, which finds one that waited from before this
 * version, as its launch starts, and each time it asks a question. Its questions are heard until it is past the screen
 * (its prompt or a draft): one that waited from before is followed as a launch is, or its question, rung long
 * ago, is never heard again (#6109: an old companion's own Codex, at 0.7.89's start on a busy computer). It is read
 * again right before the key: an answer of the person's, or any other screen meanwhile, gets nothing. The key goes with
 * the engine's name, so the core refuses it for another agent in that pane.
 *
 * A read that failed, or says neither the screen nor past it (unknown while the core holds the row, another question,
 * at work: what the core says of a screen it cannot read while the last turn is open), is tried again, ever more slowly, never given up: a busy start may hold every row past a minute. A key is followed by
 * a read a little later, which presses again while both reads still show the screen. Nothing reads it between a key and
 * that read, so no second Esc goes in before Codex has drawn the first away. Keys are bounded: past them a line says so.
 */
import { errorKind } from '../lib/log.js'
import { LAUNCH_READ_MS } from '../lib/questionController.js'
import type { RegisteredSession } from '../lib/registry.js'
import type { AgentLife } from '../core/api.js'
import type { CoreDoor } from './coreDoor.js'

/** How many agents are read at once: each read is a capture of its pane by the daemon. */
export const SKIP_AT_ONCE = 4
/** The most followed at once: a watch names at most 128 (core/toolWatches.ts). More wait their turn. */
export const SKIP_FOLLOW_MAX = 128
/** Keys a launch, whatever became of each. */
export const SKIP_TRIES = 3
/** From a key to the read that says whether it was taken: the core turned it down with nothing gone in, or it went in. */
export const SKIP_CHECK_MS = { rejected: 2_000, taken: 5_000, possibly: 5_000 } as const
/** From a read that says neither the screen nor past it to the next, the last again from then on: after its first
 *  minute at the gaps the core's own launch read takes (1, 2, 4, 8, 16, 30 min, lib/questionController.ts BACK_OFF_MIN).
 *  A slow start may stay blank past 72 s, and a busy daemon's start hold rows for minutes (#6109, real runs). */
export const SKIP_REREAD_MS: readonly number[] = [2_000, 10_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000]

/**
 * A Codex Harness started. Every row is a pane Harness made: discovery keeps only the panes this daemon tagged
 * (lib/tmuxAgentDiscovery.ts `ownedHere`), so a Codex in a terminal of the person's own is never a row. Whatever its
 * launch says (none on rows older than launch records, held, failed past its start timeout), Codex stands there because
 * Harness launched, restored, restarted, resumed or moved it. But not in a terminal Harness opened for the person
 * (`terminalHost`): there the person typed `codex`, and a restore brings back the shell, never Codex. Nor a guest's,
 * whom only that guest drives.
 */
const harnessCodex = (row: RegisteredSession): boolean => row.engine === 'codex' && !row.terminalHost && !row.guest

/** At the update screen, past it (its prompt, a draft), at work as far as the core can tell, or none of these. */
type Screen = 'update' | 'past' | 'working' | 'unread'
/** How one found at the start ended: past the screen by a key of ours or by itself, left at it with its keys used up,
 *  still unread when its reads slowed to every 30 min, or no longer running. */
type End = 'skipped' | 'past' | 'left' | 'unread' | 'ended'

export function createCodexUpdateSkip({ door, follow, log, skipped = () => {}, launchMs = LAUNCH_READ_MS }: {
  door: Pick<CoreDoor, 'look' | 'interrupt'>
  /** Skip took Codex's own update screen, which only Codex shows, away: the program may be updated behind it (codexUpdate.ts). */
  skipped?(): void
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
  /** The followed: a launch until its read would end (its timer), any other until it is past the screen. */
  const following = new Map<string, NodeJS.Timeout | null>()
  /** Beyond SKIP_FOLLOW_MAX, in the order they came. */
  const waiting: string[] = []
  /** Keys pressed, and reads failed in a row, in this launch. */
  const keys = new Map<string, number>()
  const failed = new Map<string, number>()
  /** Who waits for each agent's screen to be gone: one wait each, as each is a switch's. */
  const waits = new Map<string, (gone: boolean | null) => void>()
  /** A read due later, after a key or a failed read: no other reads it meanwhile, but a question after a failed read. */
  const due = new Map<string, { timer: NodeJS.Timeout; after: 'key' | 'read' }>()
  /** Left at the screen in this launch, its keys used up: read no more until it launches again. */
  const left = new Set<string>()
  const queued: string[] = []
  const reading = new Set<string>()
  /** Told again while it was read: read once more after. Asked: as a question does. */
  const again = new Set<string>()
  const askedAgain = new Set<string>()
  /** Followed since the watch last caught up: a question asked between its read and the watch was not heard. */
  const fresh = new Set<string>()
  /** The Codex heard of as this service first heard of agents, each until its first read: then they are counted. */
  let atStart: Map<string, Screen | null> | null = null
  let starting = true
  /** The same, each until it has an end: then one line says how they all ended, so a stuck one is told from a fine one. */
  let settling: Map<string, End | null> | null = null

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

  /** No more reads this launch: its keys used up while two reads still showed the screen. */
  function leave(agentId: string, pressed: number): void {
    left.add(agentId)
    log(`[codex-update] left at the screen · ${pressed} keys`)
  }

  /** Its first read, for the count of those found at the start. */
  function first(agentId: string, screen: Screen): void {
    if (!atStart?.has(agentId) || atStart.get(agentId) !== null) return
    atStart.set(agentId, screen)
    tally()
  }

  /** Those found at the start, counted once all were read: counts only. */
  function tally(): void {
    if (!atStart || starting) return
    const seen = [...atStart.values()]
    if (seen.includes(null)) return
    const count = (of: Screen) => seen.filter((s) => s === of).length
    log(`[codex-update] at the start · ${seen.length} Codex · ${count('update')} at the screen · ${count('unread')} unread · ${count('working')} working · ${count('past')} past`)
    atStart = null
  }

  async function read(row: RegisteredSession): Promise<Screen> {
    try {
      const { state, dialog } = await door.look(row)
      if (state === 'asks') return dialog === 'update' ? 'update' : 'unread'
      if (state === 'working') return 'working'
      return state === 'unreadable' || state === 'unknown' ? 'unread' : 'past'
    } catch (error) {
      log(`[codex-update] read failed · ${errorKind(error)}`)
      return 'unread'
    }
  }

  /**
   * Its question opened: the best sign there is that a screen is drawn, so it wins over the wait after reads that failed
   * (a launch not drawn yet reads as unknown) and is read now. Never over the wait after a key, nor once its keys are
   * used up.
   */
  function asked(agentId: string): void {
    if (reading.has(agentId)) { askedAgain.add(agentId); return }
    const wait = due.get(agentId)
    if (wait?.after === 'read') {
      clearTimeout(wait.timer)
      due.delete(agentId)
    }
    failed.delete(agentId)
    look(agentId)
  }

  /** Both reads say the screen, the second right before the key, or what else they say. */
  async function atScreen(agentId: string): Promise<Screen> {
    const row = rows.get(agentId)
    if (!row) return 'past'
    const first = await read(row)
    if (first !== 'update' || !rows.has(agentId)) return first
    // Read again right before the key: the person may have answered, or another screen come up.
    const second = await read(row)
    if (second !== 'update') log('[codex-update] skip not sent · the screen changed')
    return second
  }

  /** Its end, for the line once all found at the start have one: counts only. */
  function end(agentId: string, how: End): void {
    if (!settling?.has(agentId) || settling.get(agentId) !== null) return
    settling.set(agentId, how)
    settled()
  }

  function settled(): void {
    if (!settling || starting) return
    const ends = [...settling.values()]
    if (ends.includes(null)) return
    const count = (of: End) => ends.filter((e) => e === of).length
    log(`[codex-update] start settled · ${ends.length} Codex · ${count('skipped')} skipped · ${count('past')} past · ${count('left')} left at the screen · ${count('unread')} still unread · ${count('ended')} ended`)
    settling = null
  }

  async function skip(agentId: string): Promise<void> {
    reading.add(agentId)
    try {
      const screen = await atScreen(agentId)
      if (!rows.has(agentId)) return
      first(agentId, screen)
      // At work: its screen is not the update's now, but the core says so of one it cannot read, too.
      if (screen === 'working') cleared(agentId)
      if (screen === 'unread' || screen === 'working') {
        const n = failed.get(agentId) ?? 0
        if (n === SKIP_REREAD_MS.length - 1) {
          log(`[codex-update] reads slowed · ${screen}`)
          end(agentId, 'unread')
        }
        failed.set(agentId, n + 1)
        later(agentId, SKIP_REREAD_MS[Math.min(n, SKIP_REREAD_MS.length - 1)], 'read')
        return
      }
      failed.delete(agentId)
      if (screen === 'past') {
        // In its launch, whose screen may still come, it has no end yet: its read once that is over says it.
        if (!following.get(agentId)) end(agentId, keys.has(agentId) ? 'skipped' : 'past')
        cleared(agentId)
        // Past it for good, but in a launch, whose screen may still come: its read lasts until its time is over.
        if (following.get(agentId) === null) unfollow(agentId)
        return
      }
      const pressed = keys.get(agentId) ?? 0
      if (pressed >= SKIP_TRIES) { leave(agentId, pressed); end(agentId, 'left'); return }
      keys.set(agentId, pressed + 1)
      again.delete(agentId)
      askedAgain.delete(agentId)
      unfollow(agentId)
      const result = await door.interrupt(rows.get(agentId)!)
      log(`[codex-update] skip · ${result} · ${following.size + waiting.length} followed`)
      if (result !== 'rejected') skipped()
      // Read once more a little later: still at the screen, Codex did not take it.
      if (rows.has(agentId)) later(agentId, SKIP_CHECK_MS[result], 'key')
    } finally {
      reading.delete(agentId)
      if (askedAgain.delete(agentId)) asked(agentId)
      else if (again.delete(agentId)) look(agentId)
      next()
    }
  }

  function changed(): void { follow([...following.keys()]) }

  /** Followed: in its launch until its read is over, else until it is past the screen. */
  function startFollowing(agentId: string, launch: boolean): void {
    if (waiting.includes(agentId)) return
    const was = following.get(agentId)
    if (was !== undefined) {
      if (!launch || was) return
      // Followed already, now in a launch of its own: until that read is over.
    } else if (following.size >= SKIP_FOLLOW_MAX) { waiting.push(agentId); return }
    let timer: NodeJS.Timeout | null = null
    if (launch) {
      // Its launch read over: followed on as any other, until a read says it is past the screen.
      timer = setTimeout(() => {
        if (left.has(agentId)) { unfollow(agentId); return }
        following.set(agentId, null)
        look(agentId)
      }, launchMs)
      timer.unref?.()
    }
    following.set(agentId, timer)
    if (was !== undefined) return
    fresh.add(agentId)
    changed()
  }

  function unfollow(agentId: string): void {
    const at = waiting.indexOf(agentId)
    if (at >= 0) waiting.splice(at, 1)
    const timer = following.get(agentId)
    if (timer === undefined) return
    if (timer) clearTimeout(timer)
    following.delete(agentId)
    fresh.delete(agentId)
    // The next waiting is followed, and read: what it asked while it waited was not heard.
    const nextUp = waiting.shift()
    if (nextUp) {
      startFollowing(nextUp, rows.get(nextUp)?.launch?.state === 'starting')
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
    // Ended before its first read: counted as past it.
    if (atStart?.get(agentId) === null) first(agentId, 'past')
    end(agentId, 'ended')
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
      // Those heard of in the first turn: the agents the core had running as this service started.
      if (starting && !atStart) {
        atStart = new Map()
        settling = new Map()
        queueMicrotask(() => { starting = false; tally(); settled() })
      }
      const row = event.session
      if (!harnessCodex(row)) { forget(row.agentId); return }
      const was = rows.get(row.agentId)
      rows.set(row.agentId, row)
      if (starting && !was) {
        atStart?.set(row.agentId, null)
        settling?.set(row.agentId, null)
      }
      if (row.launch?.state === 'starting' && was?.launch?.state !== 'starting') {
        newLaunch(row.agentId)
        startFollowing(row.agentId, true)
        look(row.agentId)
      } else if (!was) {
        startFollowing(row.agentId, false)
        look(row.agentId)
      }
    },
    asked,
    ended(agentId) {
      // A turn ended: it is past the screen, in its launch too, and is read no more: that is its end.
      end(agentId, keys.has(agentId) ? 'skipped' : 'past')
      unfollow(agentId)
    },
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
