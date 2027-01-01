/**
 * Whether the person is there, for Chief to begin a talk or to keep still: by this computer's keyboard and mouse (desk.ts), by what
 * the devices say they did on a Pro, and by the lock of this computer. Where nobody can tell when the keyboard was touched, by what
 * they write to any agent of theirs, which says that they are about and not where: written on a phone it has Chief speak to an empty
 * desk. Each is told as it happens: nothing is asked for or looked at, and one timer runs while they are there. And what is new
 * since they went.
 */
import { quotaStop } from '../../cable/quotaStop.js'
import type { ChiefLine, ChiefMessage, Decision, NewSince, Presence, Reader } from '../types.js'

/** So long after the last thing they did they are there, and so long away makes their return a coming back. */
export const THERE_MS = 10 * 60_000
/** So long after the last touch of the keyboard, the mouse or a Pro somebody is at the desk, and hears Chief. Who sits there and reads for longer is told at
 *  their next touch; who left is not spoken to. */
export const AT_DESK_MS = 60_000
/** A timer stands still while the computer sleeps, so while they are there the clock is looked at as often as this. */
const LOOK_MS = 60_000
/** What they did longer ago is read late, of a computer that was away or at the start: they are there, and did not come just
 *  now. */
const JUST_NOW_MS = 60_000

/** What of it outlives a restart. `didAt`: the last thing they did that was no word to an agent. `deskAt`: the last touch at the desk, the keyboard's and the
 *  mouse's too, where that is known. */
export interface Seen { there: boolean; since: number; seenAt: number; wentAt?: number; didAt?: number; deskAt?: number }

export interface PresenceWatch {
  now(): Presence
  /** They did something at a Pro, or said something to it, at [at]: now, where that is left out. */
  seen(at?: number): void
  /** This computer's keyboard or mouse was last touched at [at]. From then on that says whether they are there, and what they write to an agent does not. */
  touched(at: number): void
  /** Nobody can tell any more when it was. */
  untold(): void
  /** They last wrote to an agent at [at], which is only read of now. */
  wrote(at: number): void
  /** What was taken for their word to an agent at [was] was a program's: they last wrote at [at], 0 for never. */
  tookBack(was: number, at: number): void
  locked(isLocked: boolean): void
  known(): Seen
  close(): void
}

/** They did something at a Pro. `speaking` tells of the microphone, which opens by itself after whatever Chief says, and words that were heard may be anybody's in the room: a stranger who
 *  talked on had kept the desk taken (2027-01-01). Talk says whose they are (`Reader.spoke`). A note for an agent is recorded with a finger on its key. */
export const isSign = (line: ChiefLine): boolean => 'seen' in line || 'touch' in line || ('heard' in line && line.heard.to !== undefined)

const iso = (at: number): string => (at ? new Date(at).toISOString() : '')

/** [changed] is told as they come and as they go, [atDesk] as they touch something at the desk after a minute without. */
export function openPresence(changed: (presence: Presence) => void, before?: Seen, clock: () => number = Date.now, atDesk: () => void = () => {}): PresenceWatch {
  let { there, since, seenAt, wentAt, didAt = 0, deskAt = didAt }: Seen = before ?? { there: false, since: 0, seenAt: 0 }
  /** Null until the devices have said. */
  let isLocked: boolean | null = null
  /** It is known when the keyboard and the mouse are touched. */
  let tells = false
  let timer: NodeJS.Timeout | undefined
  let isTold = false, isClosed = false
  const openedAt = clock()
  /** Whether it is known what they did in the ten minutes before now. */
  const knowsBefore = (): boolean => !!before || clock() - openedAt >= THERE_MS

  const known = (): Presence => ({ there, since: iso(since), lastWord: iso(seenAt), ...(wentAt ? { wentAt: iso(wentAt) } : {}), ...(tells && { deskAt: iso(deskAt) }) })
  /** The last sign of them that says where they are. */
  const sign = (): number => (tells ? deskAt : seenAt)
  /** [lastAt]: when they had done something before what they do now, at this computer or another. */
  const look = (lastAt = sign()): void => {
    clearTimeout(timer)
    // The clock may have been set back.
    seenAt = Math.min(seenAt, clock())
    deskAt = Math.min(deskAt, clock())
    const left = sign() + THERE_MS - clock(), isThere = !isLocked && sign() > 0 && left > 0
    if (isThere && !isClosed) timer = setTimeout(() => look(), Math.min(left, LOOK_MS))
    if (isThere === there) {
      if (!there && !isLocked) since = Math.max(since, sign())
      return
    }
    there = isThere
    // Gone since the last of it, not since the lock: they may have been at another computer all along.
    const gone = Math.max(since, lastAt)
    wentAt = there && gone && sign() - gone >= THERE_MS && clock() - sign() < JUST_NOW_MS && knowsBefore() ? gone : undefined
    since = isLocked ? clock() : sign()
    if (isTold) changed(known())
  }
  look()
  isTold = true
  const wrote = (at: number): void => {
    look()
    const lastAt = sign()
    if (!isTold || Math.min(at, clock()) <= seenAt) return
    seenAt = at
    look(lastAt)
  }
  /** They did something at the desk at [at]. */
  const did = (at: number): void => {
    look()
    const lastAt = sign(), was = deskAt
    if (!isTold || Math.min(at, clock()) <= was) return
    deskAt = at
    look(lastAt)
    if (tells && at - was >= AT_DESK_MS) atDesk()
  }

  return {
    // By the clock, whatever the timer did.
    now: () => { look(); return known() },
    seen(at = clock()) {
      didAt = Math.max(didAt, at)
      if (!tells) { deskAt = Math.max(deskAt, at); return wrote(at) }
      seenAt = Math.max(seenAt, at)
      did(at)
    },
    touched(at) {
      if (!tells) {
        // What they did before is known where it was kept. Else they were there all along, for all that anybody knows.
        const lastAt = before?.deskAt
        deskAt = Math.max(deskAt, at)
        tells = true
        return look(lastAt)
      }
      did(at)
    },
    untold() { tells = false; look() },
    wrote,
    tookBack(was, at) {
      // They did something else since.
      if (!isTold || seenAt > was) return
      seenAt = Math.max(at, didAt)
      if (!there && !isLocked) since = sign()
      look()
    },
    locked(locked) {
      look()
      const lastAt = sign()
      if (!isTold || locked === isLocked) return
      // Unlocked is something they did; that it is not locked, as the devices are first heard, is none.
      if (isLocked && !locked) seenAt = didAt = deskAt = clock()
      isLocked = locked
      look(lastAt)
    },
    known: () => ({ there, since, seenAt, ...(wentAt ? { wentAt } : {}), ...(didAt ? { didAt } : {}), ...(tells && { deskAt }) }),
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
