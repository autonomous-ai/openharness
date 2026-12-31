/**
 * Whether the person is there, for Chief to begin a talk or to keep still: by what they write to any agent of theirs, by what
 * the devices say they did on a Pro, and by the lock of this computer. Each is told as it happens: nothing is asked for or
 * looked at, and one timer runs while they are there. And what is new since they went.
 */
import { quotaStop } from '../../cable/quotaStop.js'
import type { ChiefMessage, Decision, NewSince, Presence, Reader } from '../types.js'

/** So long after the last thing they did they are there, and so long away makes their return a coming back. */
export const THERE_MS = 10 * 60_000
/** A timer stands still while the computer sleeps, so while they are there the clock is looked at as often as this. */
const LOOK_MS = 60_000
/** What they did longer ago is read late, of a computer that was away or at the start: they are there, and did not come just
 *  now. */
const JUST_NOW_MS = 60_000

/** What of it outlives a restart. `didAt`: the last thing they did that was no word to an agent. */
export interface Seen { there: boolean; since: number; seenAt: number; wentAt?: number; didAt?: number }

export interface PresenceWatch {
  now(): Presence
  /** They did something at a Pro. */
  seen(): void
  /** They last wrote to an agent at [at], which is only read of now. */
  wrote(at: number): void
  /** What was taken for their word to an agent at [was] was a program's: they last wrote at [at], 0 for never. */
  tookBack(was: number, at: number): void
  locked(isLocked: boolean): void
  known(): Seen
  close(): void
}

const iso = (at: number): string => (at ? new Date(at).toISOString() : '')

/** [changed] is told as they come and as they go. */
export function openPresence(changed: (presence: Presence) => void, before?: Seen, clock: () => number = Date.now): PresenceWatch {
  let { there, since, seenAt, wentAt, didAt = 0 }: Seen = before ?? { there: false, since: 0, seenAt: 0 }
  /** Null until the devices have said. */
  let isLocked: boolean | null = null
  let timer: NodeJS.Timeout | undefined
  let isTold = false, isClosed = false
  const openedAt = clock()
  /** Whether it is known what they did in the ten minutes before now. */
  const knowsBefore = (): boolean => !!before || clock() - openedAt >= THERE_MS

  const known = (): Presence => ({ there, since: iso(since), lastWord: iso(seenAt), ...(wentAt ? { wentAt: iso(wentAt) } : {}) })
  /** [lastAt]: when they had done something before what they do now, at this computer or another. */
  const look = (lastAt = seenAt): void => {
    clearTimeout(timer)
    // The clock may have been set back.
    seenAt = Math.min(seenAt, clock())
    const left = seenAt + THERE_MS - clock(), isThere = !isLocked && seenAt > 0 && left > 0
    if (isThere && !isClosed) timer = setTimeout(() => look(), Math.min(left, LOOK_MS))
    if (isThere === there) {
      if (!there && !isLocked) since = Math.max(since, seenAt)
      return
    }
    there = isThere
    // Gone since the last of it, not since the lock: they may have been at another computer all along.
    const gone = Math.max(since, lastAt)
    wentAt = there && gone && seenAt - gone >= THERE_MS && clock() - seenAt < JUST_NOW_MS && knowsBefore() ? gone : undefined
    since = isLocked ? clock() : seenAt
    if (isTold) changed(known())
  }
  look()
  isTold = true
  const wrote = (at: number): void => {
    look()
    const lastAt = seenAt
    if (!isTold || Math.min(at, clock()) <= lastAt) return
    seenAt = at
    look(lastAt)
  }

  return {
    // By the clock, whatever the timer did.
    now: () => { look(); return known() },
    seen() { didAt = clock(); wrote(didAt) },
    wrote,
    tookBack(was, at) {
      // They did something else since.
      if (!isTold || seenAt > was) return
      seenAt = Math.max(at, didAt)
      if (!there && !isLocked) since = seenAt
      look()
    },
    locked(locked) {
      look()
      const lastAt = seenAt
      if (!isTold || locked === isLocked) return
      // Unlocked is something they did; that it is not locked, as the devices are first heard, is none.
      if (isLocked && !locked) seenAt = didAt = clock()
      isLocked = locked
      look(lastAt)
    },
    known: () => ({ there, since, seenAt, ...(wentAt ? { wentAt } : {}), ...(didAt ? { didAt } : {}) }),
    close() { clearTimeout(timer); isTold = false; isClosed = true },
  }
}

/** Where the newest words of an agent that is done are: a few calls and notices may have come after them. */
const NEWEST = 10

/** What is new since [since], ISO: of [decisions], and of what the agents of [reader] finished that the person had asked for. */
/** What an agent has finished, by an id that is the same on every computer and after a restart: a line of the talk that tells of it keeps this. */
export const finishOf = (agent: string, at: string): string => `done ${at} ${agent}`

export async function newSince(reader: Pick<Reader, 'agents' | 'read'>, decisions: readonly Decision[], since: string): Promise<NewSince> {
  const finished: NewSince['finished'] = [], broken: NewSince['broken'] = []
  for (const agent of [...reader.agents()]) {
    if (agent.state === 'failed' && agent.person && agent.answered === agent.person && agent.last > agent.person && agent.at > since) {
      const last = (await reader.read(agent.id, { limit: 1 })).at(-1)
      if (last?.from === 'harness' && !quotaStop(last.text, Date.parse(last.at))) broken.push({ agent })
    }
    // Done, and its newest order is the person's own: what an agent or a program asked it for is no news of theirs.
    if (agent.state !== 'idle' && agent.state !== 'stopped' || !agent.person || agent.answered !== agent.person || agent.last <= agent.person) continue
    const said = (await reader.read(agent.id, { limit: NEWEST })).findLast((message: ChiefMessage) => message.from === 'agent' && message.n > agent.person)
    if (!said || said.at <= since) continue
    const [asked] = await reader.read(agent.id, { after: agent.person - 1, limit: 1 })
    if (asked) finished.push({ agent, asked, said })
  }
  return {
    opened: decisions.filter(({ t, how }) => t > since && !how).sort((a, b) => a.t.localeCompare(b.t)),
    decided: decisions.filter(({ how, called }) => how === 'moved_on' && !!called && called > since),
    finished: finished.sort((a, b) => b.said.at.localeCompare(a.said.at)),
    broken: broken.sort((a, b) => b.agent.at.localeCompare(a.agent.at)),
  }
}
