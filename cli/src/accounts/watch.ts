/**
 * When an agent's transcript is read for a stop at a limit (stops.ts): as its file changes, and at each row the core tells
 * of its agent. Neither is trusted alone. An append, a cut and a rename over it are told differently on macOS, Linux and
 * Windows, and one can be lost, so a look asks whether it is the same file and has the same size, and reads only then.
 *
 * A look that fails may be the last one anything brings, as the core tells no row after a refused turn. So it is made
 * again by itself, after 1.2 s and then four times later each time, six times in 27 minutes, also while events and rows
 * bring others. Once all six have failed, only the file's next change or a row brings one. It has its six again once its
 * watch has stood for a minute and a look was fine. A file that isn't there waits for a row, which comes when its agent
 * goes on. An agent whose last look was fine, and whose watch stands, has no timer.
 *
 * Each has one watch, on the file: closing a folder's can hold the event loop for seconds on macOS (lib/pathToWatch.ts).
 * 200 of them are 200 file descriptors on macOS, and on Linux 200 watches of the process's one inotify, of which a user has
 * 8192 or more. Where the system has no more to give, or one ends by an error, one line says so and it is started again by
 * such a look, within the same six. After them a row's look starts it, once each. A look that finds no change takes 0.1 ms
 * (200 rows: 22 ms, on macOS and Linux, 2026-12-19) and opens nothing, but where it starts a watch.
 *
 * An error that nothing catches would end the fifteen services beside this one, on Windows the core too: every look and
 * every watch catches its own, and says its kind.
 */
import { watch, type FSWatcher } from 'node:fs'
import type { AgentView } from '../core/api.js'
import { openTranscript, transcriptStat } from '../engines/kit/transcriptOpen.js'
import { errorKind } from '../lib/log.js'
import { pathToWatch } from '../lib/pathToWatch.js'
import { answeredAt, leadsTo } from './answered.js'
import { FRESH_MS } from './events.js'
import { counts } from './rules.js'
import { lastAsked, stopIn, whichStop, type FoundStop } from './stops.js'
import type { AccountEngine } from './types.js'

/** How long a file has been left alone before it is looked at: a turn's end is several writes. */
export const QUIET_MS = 300
/** The most one read takes, from the file's end. */
export const TAIL_BYTES = 256 * 1024
/** How often a look that failed is made again by itself: 1.2 s later, then 4.8 s, and at last 20 minutes. */
const TRIES_MAX = 6
/** How many stops of an agent are remembered as told: its transcript can be put back to before the last one. */
const TOLD_MAX = 8
const MINUTE = 60_000
const LINE_END = 0x0a

/** One agent's transcript, as long as its row names it. */
interface Transcript {
  readonly engine: AccountEngine
  readonly path: string
  /** When it was first followed: a stop from before is an old one. */
  readonly since: number
  watcher?: FSWatcher
  /** When that was started, and whether all has been well since the last look: it was fine, and the watch stands. */
  started: number
  well: boolean
  /** The look once the file is quiet, and the one made again by itself: neither puts the other off. */
  timer?: NodeJS.Timeout
  retry?: NodeJS.Timeout
  /** How many were made again by themselves since all was well, and whether the next look may start an ended watch again. */
  tries: number
  again?: boolean
  /** Which file was at the path at the last look. */
  file?: string
  /** The size it was read to, and where the first line not read whole begins. */
  size: number
  next: number
  /** Not looked at yet, or its last look failed. A file that isn't there has nothing to read. */
  unread: boolean
  /** The last line logged of it, which is said once until all is well again. */
  said?: string
}

interface Followed {
  row: AgentView
  transcript?: Transcript
  /** Which stops were told (`whichStop`), the newest first. */
  told: number[]
  /** When the last of them was. */
  stoppedAt?: number
}

export function createStopWatch({ onRead, onStop, onAsked, log: write }: {
  /** What a look read, before any stop in it is told, with the one that the agent's last turn ended at: also one that is told already, or
   *  too old to tell. Null where those lines end in none: they may say nothing of a turn. */
  onRead(row: AgentView, lines: readonly string[], last: FoundStop | null): void
  /** Each stop once. Of a guest's agent `stop` is null: the account is the owner's to change. Its reset may have passed, as
   *  when the computer slept: the agent is still stopped and rings, and `counts` (rules.ts) says whether more follows. Not
   *  waited for, and one that fails is not told again: how far it got isn't known here. */
  onStop(found: FoundStop, row: AgentView): void | Promise<void>
  /** The person wrote to an agent after the last stop told of it: their newest message is of [at]. Its refusal can have been
   *  written by now. */
  onAsked(agentId: string, at: number): void
  log(line: string): void
}): {
  row(row: AgentView): void
  /** Looks at those agents now, though their files are not quiet yet. Resolves once it has, whatever others are due after them, to
   *  whether each was read, and never rejects. One that isn't followed has nothing to read. */
  lookNow(agentIds: readonly string[]): Promise<boolean>
  ended(agentId: string): void
  close(): void
} {
  const agents = new Map<string, Followed>()
  /** To be looked at, one at a time: so one read is in memory at once, and hundreds of rows told together ask the disk one
   *  question at a time. One that doesn't answer is given up (answered.ts), and the next has its turn. Each with who is told once
   *  it was looked at. */
  const due = new Map<Followed, (() => void)[]>()
  let looking: Promise<void> | null = null
  /** What the look under way waits for, and since when. */
  let step: { name: 'links' | 'stat' | 'read'; since: number }
  let closed = false
  // One that cannot be written stops no look.
  const log = (line: string): void => { try { write(line) } catch { /* Nowhere to say it. */ } }

  /** Looks at [agent] once its file has been quiet. */
  function soon(agent: Followed, transcript: Transcript): void {
    // A watch can tell once more as it is closed.
    if (agent.transcript !== transcript) return
    clearTimeout(transcript.timer)
    transcript.timer = setTimeout(() => {
      transcript.timer = undefined
      void lookAt(agent)
    }, QUIET_MS)
  }

  /** The look that failed, made again by itself, while its agent is followed. */
  function later(agent: Followed, transcript: Transcript): void {
    if (agent.transcript !== transcript || transcript.tries === TRIES_MAX || transcript.retry) return
    transcript.retry = setTimeout(() => {
      transcript.retry = undefined
      transcript.tries++
      transcript.again = true
      void lookAt(agent)
    }, QUIET_MS * 4 ** (transcript.tries + 1))
  }

  function noRetry(transcript: Transcript): void {
    clearTimeout(transcript.retry)
    transcript.retry = undefined
  }

  /** Resolves once [agent] was looked at, from now on. */
  function lookAt(agent: Followed): Promise<void> {
    // Begun after it is set, as it can end at once.
    looking ??= Promise.resolve().then(lookAtDue)
    return new Promise((over) => { due.set(agent, [...due.get(agent) ?? [], over]) })
  }

  async function lookAtDue(): Promise<void> {
    try {
      for (const [agent, waiting] of due) {
        due.delete(agent)
        const { transcript } = agent
        if (transcript) {
          try {
            await look(agent, transcript)
            transcript.unread = false
          } catch (error) { failed(agent, transcript, error) }
        }
        for (const over of waiting) over()
      }
    } finally { looking = null }
  }

  async function look(agent: Followed, transcript: Transcript): Promise<void> {
    const { engine, again } = transcript, { agentId } = agent.row
    transcript.again = false
    // Each time: a link on its way, as a moved `.claude` is, can be given another folder.
    step = { name: 'links', since: Date.now() }
    const path = await leadsTo(transcript.path)
    step = { name: 'stat', since: Date.now() }
    const there = await answeredAt(path, () => transcriptStat(path, process.platform, { bigint: true }))
    if (agent.transcript !== transcript) return
    // With its birth: ext4 gives a new file the number of one just deleted.
    const file = `${there.dev}:${there.ino}:${there.birthtimeNs}`, same = file === transcript.file
    const starts = !same || again && !transcript.watcher
    if (!same) {
      // By the old watch, which the new one's start takes the place of.
      rested(transcript)
      // Once for that watch, also where none can take its place.
      transcript.well = false
      // A watch follows the file it was given, not the one that took its name.
      unwatch(transcript)
      transcript.file = file
      transcript.size = transcript.next = 0
    }
    // Before the read, so that what is written after it is told. And it is read then whatever its size: it may have been
    // written to since it was asked.
    if (starts) start(agent, transcript, path)
    if (starts || Number(there.size) !== transcript.size) {
      step = { name: 'read', since: Date.now() }
      let read = await answeredAt(path, () => tail(path, transcript.next))
      // What the turn wrote before its stop names its model and, for Codex, its window.
      if (read.start > 0 && stopIn(engine, agentId, read.lines, agent.row.model)) read = await answeredAt(path, () => tail(path, 0))
      if (agent.transcript !== transcript) return
      transcript.size = read.size
      transcript.next = read.next
      const found = stopIn(engine, agentId, read.lines, agent.row.model)
      onRead(agent.row, read.lines, found && !isSources(agent.row, found) ? found : null)
      if (found) tell(agent, transcript, found)
      else if (agent.stoppedAt !== undefined) {
        const asked = lastAsked(engine, read.lines)
        if (asked > agent.stoppedAt) onAsked(agentId, asked)
      }
    }
    if (!transcript.watcher) return later(agent, transcript)
    transcript.well = true
    noRetry(transcript)
  }

  function tell(agent: Followed, { engine, since }: Transcript, found: FoundStop): void {
    const { at, quota, stop } = found, which = whichStop(engine, at), { registeredAt, boundAt } = agent.row
    if (agent.told.includes(which) || isSources(agent.row, found)) return
    // A new conversation's first prompt can be refused before the core says which file is its own, also in an agent opened
    // long ago. One that comes back has its old conversation, with no time until its engine has started.
    const grace = (boundAt ?? registeredAt) > since - MINUTE ? MINUTE : 0
    if (at < since - grace && !(stop ? counts(stop, { pickedAt: 0, handled: false, now: Date.now() }) : (quota.resets ?? 0) > Date.now())) return
    agent.told = [which, ...agent.told].slice(0, TOLD_MAX)
    agent.stoppedAt = at
    if (!stop && quota.kind === 'usage') log('limit type not known')
    const its = async () => onStop(agent.row.guest ? { ...found, stop: null } : found, agent.row)
    its().catch((error: unknown) => log(`telling a stop failed · ${errorKind(error)}`))
  }

  /** It asks the disk on this thread, so only for a file that has just answered. */
  function start(agent: Followed, transcript: Transcript, path: string): void {
    try {
      const its = pathToWatch(path)
      if (its === undefined) return
      const watcher = watch(its, { persistent: false }, () => soon(agent, transcript))
      transcript.watcher = watcher
      transcript.started = Date.now()
      watcher.on('error', (error) => {
        if (transcript.watcher !== watcher) return
        unwatch(transcript)
        trouble(agent, transcript, `transcript watch ended · ${errorKind(error)}`)
      })
    } catch (error) { trouble(agent, transcript, `transcript watch ended · ${errorKind(error)}`) }
  }

  function unwatch(transcript: Transcript): void {
    transcript.watcher?.close()
    transcript.watcher = undefined
  }

  function failed(agent: Followed, transcript: Transcript, error: unknown): void {
    if (agent.transcript !== transcript) return
    transcript.unread = !['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException | undefined)?.code ?? '')
    // Not there yet, or deleted: a row comes when its agent goes on.
    if (!transcript.unread) {
      unwatch(transcript)
      transcript.file = undefined
      transcript.tries = 0
      noRetry(transcript)
      return
    }
    trouble(agent, transcript, `transcript look failed · ${errorKind(error)}`)
  }

  function trouble(agent: Followed, transcript: Transcript, line: string): void {
    rested(transcript)
    transcript.well = false
    if (line !== transcript.said) log(line)
    transcript.said = line
    later(agent, transcript)
  }

  /** Gives its tries back once its watch stood for a minute and all was well. Asked as that ends, not as a look finds a
   *  watch that stands: one that ends after each event would be started for ever. */
  function rested(transcript: Transcript): void {
    if (!transcript.well || Date.now() - transcript.started < MINUTE) return
    transcript.tries = 0
    transcript.said = undefined
  }

  function drop(agent: Followed): void {
    if (!agent.transcript) return
    clearTimeout(agent.transcript.timer)
    noRetry(agent.transcript)
    unwatch(agent.transcript)
    agent.transcript = undefined
  }

  return {
    /** Every row of every agent here, as the core tells it. */
    row(row) {
      if (closed) return
      const { agentId, engine, transcriptPath: path } = row
      // On a grid, an API connection or OpenRouter it is at no account's limit.
      const its = (engine === 'claude' || engine === 'codex') && !row.grid && !row.gateway && path ? { engine, path } : null
      let agent = agents.get(agentId)
      if (!agent) {
        if (!its) return
        agents.set(agentId, agent = { row, told: [] })
      }
      agent.row = row
      if (agent.transcript?.path !== its?.path) {
        drop(agent)
        if (its) agent.transcript = { ...its, since: Date.now(), started: 0, well: false, tries: 0, size: 0, next: 0, unread: true }
      }
      const { transcript } = agent
      if (!transcript) return
      if (transcript.tries === TRIES_MAX) transcript.again = true
      // Rows can come faster than the quiet is long, so one doesn't begin it again.
      if (!transcript.timer) soon(agent, transcript)
    },
    async lookNow(agentIds) {
      const its = agentIds.flatMap((agentId) => agents.get(agentId) ?? []).filter(({ transcript }) => transcript)
      const looks = its.map((agent) => lookAt(agent))
      const slow = setTimeout(() => {
        log(`transcripts not read in time · ${due.size} waiting · ${step.name} for ${Date.now() - step.since} ms`)
      }, FRESH_MS)
      await Promise.all(looks)
      clearTimeout(slow)
      return its.every(({ transcript }) => !transcript?.unread)
    },
    ended(agentId) {
      const agent = agents.get(agentId)
      if (agent) drop(agent)
      agents.delete(agentId)
    },
    close() {
      closed = true
      for (const agent of agents.values()) drop(agent)
      agents.clear()
    },
  }
}

/** What a fork's file holds from before the fork is its source's, as for its tokens (lib/agentTokenUsage.ts). */
const isSources = ({ forkedFrom, registeredAt }: AgentView, { at }: FoundStop): boolean => !!forkedFrom && at < registeredAt

/** The whole lines of the file from [from] on, where a line begins, TAIL_BYTES of it at most, and where it was read to. The
 *  first may be cut. A file that is shorter by now, or has no line end before [from] any more, was cut, and is read from its
 *  end. To its size as it was opened: one that is written meanwhile is never chased. */
async function tail(path: string, from: number): Promise<{ start: number; size: number; next: number; lines: string[] }> {
  const handle = await openTranscript(path)
  try {
    const { size } = await handle.stat()
    const last = Math.max(0, size - TAIL_BYTES)
    const readFrom = async (at: number): Promise<Buffer> => {
      const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(size - at), 0, size - at, at)
      return buffer.subarray(0, bytesRead)
    }
    let start = from > size ? last : Math.max(last, from - 1), read = await readFrom(start)
    if (start > last && read[0] !== LINE_END) read = await readFrom(start = last)
    const whole = read.lastIndexOf('\n') + 1
    return { start, size: start + read.length, next: start + whole, lines: read.toString('utf8', 0, whole).split('\n') }
  } finally { await handle.close() }
}
