/**
 * How often the person had to look for themselves: an agent they opened, where they typed nothing and answered nothing on its screen
 * (chief.md, "Counting it"). Which agent, when and for how long, on this computer alone (shared/dayLines.ts), and no word of it.
 */
import { dayLines, readDayLines } from './shared/dayLines.js'
import type { ChiefAgent, ChiefLine, Log, Reader } from './types.js'

const NAME = 'opened'
/** Listen reads what they typed a moment after they did. */
const READ_MS = 30_000

/** `unknown`: Chief does not know that agent, or no more. With [there] it is no visit: from then on they were there, or not, and Chief watched. */
export interface Opened { at: string; agent?: string; ms?: number; did?: 'looked' | 'typed' | 'answered' | 'unknown'; there?: boolean }
export const readOpened = async (folder: string): Promise<Opened[]> => (await readDayLines(folder, NAME)) as unknown as Opened[]

export function openOpened({ folder, reader, log, now = Date.now }: { folder: string; reader: Pick<Reader, 'agent' | 'follow' | 'presence' | 'followPresence'>; log: Log; now?: () => number }): { line(line: ChiefLine): void; close(): void } {
  const write = dayLines(folder, NAME, log, now)
  interface Visit { at: number; agent: string; person?: number; asked: Set<string>; ms?: number; timer?: NodeJS.Timeout }
  /** The one they are at is the last, with no [ms] yet. */
  const visits = new Set<Visit>()
  let here: Visit | undefined
  let day = ''
  const is = (there: boolean, at = now()): void => { day = new Date(now()).toDateString(); write({ at: new Date(at).toISOString(), there }) }
  is(reader.presence().there)
  // They were gone since they were last seen.
  const unwatch = reader.followPresence(({ there, since }) => { is(there, there ? now() : Date.parse(since) || now()) })

  const keep = (visit: Visit): void => {
    clearTimeout(visit.timer)
    if (!visits.delete(visit)) return
    const agent = reader.agent(visit.agent), { person, asked } = visit
    const did = !agent || person === undefined ? 'unknown' : agent.person > person ? 'typed' : asked.size > (agent.question && asked.has(agent.question.id) ? 1 : 0) ? 'answered' : 'looked'
    write({ at: new Date(visit.at).toISOString(), agent: visit.agent, ms: visit.ms ?? now() - visit.at, did })
  }
  const leave = (): void => {
    if (!here) return
    const visit = here
    here = undefined
    visit.ms = now() - visit.at
    visit.timer = setTimeout(() => keep(visit), READ_MS)
    visit.timer.unref?.()
  }
  const sees = (visit: Visit, agent: ChiefAgent | undefined): void => { if (agent?.question) visit.asked.add(agent.question.id) }
  // A question that comes while they are there is one they may answer there.
  const unfollow = reader.follow(({ agent }) => { if (here?.agent === agent.id) sees(here, agent) })
  return {
    line(line) {
      // A day with nothing to tell is told from one that nobody watched.
      if (new Date(now()).toDateString() !== day) is(reader.presence().there)
      if ('locked' in line) { if (line.locked) leave(); return }
      if (!('opened' in line)) return
      leave()
      const agent = reader.agent(line.opened)
      here = { at: now(), agent: line.opened, person: agent?.person, asked: new Set() }
      visits.add(here)
      sees(here, agent)
    },
    close() { unfollow(); unwatch(); for (const visit of [...visits]) keep(visit); here = undefined; is(false) },
  }
}
