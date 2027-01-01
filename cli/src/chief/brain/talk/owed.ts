/** What came of what they asked for, an order or a question (report.ts): said by itself at the next pause of a talk. With none on, Chief begins one with it (opening.ts). */
import { errorKind } from '../../../lib/log.js'
import { finishOf } from '../../listen/presence.js'
import { isOpen } from '../check.js'
import { tellable } from '../names.js'
import { ownReport, reportSaid, type Report } from '../report.js'
import type { Exchange } from '../brief.js'
import type { Clip } from '../voice.js'
import { standsOf, type Talking } from './talking.js'

export interface OwedAnswers {
  /** Those that they were not told yet. What is done comes behind what waits for them, and is there with [isAll] only before that is through. */
  owedNow(isAll?: boolean): Report[]
  /** They are back anew: what was done the time before and is still news, which comes behind what waits, or is in the welcome where that is through by now. */
  stillDone(): Talking['finished']
  /** How it is said. */
  owedSaid(rows: Report[]): string
  /** It was done hours ago, or by an agent that is closed by now: behind what waits it is told only as they ask. */
  isOldNews(one: Pick<Report, 'agent' | 'since'>, at?: number): boolean
  /** Says it, where a talk is on and nobody speaks. The Pro takes none while somebody does, as they have asked something and that is answered first. It holds a clip that comes as they begin to,
   *  and drops it at a word of theirs. */
  tellsOwed(): void
  /** Whether [clip], which is over, told one and no sound of it was made: they answer what they had heard before it. It is said at the next pause, unless they spoke over it. */
  dropped(clip: Clip): boolean
  /** Words of theirs came. One that was dropped for them is not begun again: five times in a row it had met their next question (2027-01-01). It is owed still as they ask. */
  spokenOver(): void
  /** It was the voice that went under clip [id]. */
  voiceless(id: number): void
}

/** So long after it was done it is no news that they wait for. */
const OLD_MS = 2 * 60 * 60_000

/** The microphone is theirs behind every clip, for 20 s: with nobody speaking for so long it is a pause. Of 76 times that they spoke into it 72 had begun by then; news that came as it
 *  opened took it from them (2027-01-01). */
export const PAUSE_MS = 3_000

export function openOwed(talk: Talking): OwedAnswers {
  /** Of an agent that is closed by now it is told once, and not again as they come back. */
  const isClosed = (id: string): boolean => { const state = talk.reader.agent(id)?.state; return state === undefined || state === 'stopped' || state === 'gone' }
  const isOldNews = ({ agent, since }: Pick<Report, 'agent' | 'since'>, at = talk.now()): boolean => isClosed(agent) || at - Date.parse(since) > OLD_MS
  /** What waited as they came back is through: each was answered, or is open no more. One that they put off is not, nor one that its agent has put anew. */
  const isThrough = (ids: string[]): boolean => {
    const all = ids.flatMap((id) => talk.decisions.get(id) ?? []), asking = new Set(talk.waits().map(({ id }) => talk.decisions.get(id)?.agent))
    return all.every((d) => !isOpen(d) && d.how !== 'later' && !(d.how === 'moved_on' && asking.has(d.agent)))
  }
  /** What they had typed to an agent themselves, and was done while they were away: not where it was given anything since. Where it wrote more since, its words are old and only that it is
   *  done is told. Of one that is not clearly done, and has no words that can be said, nothing is told. What went through Chief is told as that. */
  const finishedThen = (reports: Report[]): Report[] => talk.finished.flatMap(({ agent, asked, said, isDone }) => {
    const now = talk.reader.agent(agent.id)
    if (now?.person !== agent.person || now.state === 'working' || reports.some((one) => one.agent === agent.id && one.since >= said.at)) return []
    const news = (now.last === agent.last ? ownReport({ order: asked.text.split('\n')[0]!, words: said.text, tongue: talk.tongue }) : undefined) ?? (isDone ? { how: 'done' as const, what: '' } : undefined)
    return news ? [{ id: finishOf(agent.id, said.at), agent: agent.id, order: asked.text, news, since: said.at }] : []
  })
  const owedNow = (isAll = false): Report[] => {
    const { then } = talk, rows = talk.reports.rows(), isLeft = ({ id, agent }: Report): boolean => talk.isNews(id) && !(talk.begun.raised.has(id) && isClosed(agent))
    if (!then) return rows.filter(isLeft)
    const wasThere = (one: Report): boolean => Date.parse(one.since) <= then.at, isOver = (one: Report): boolean => isOldNews(one, then.at) || talk.now() - then.at > OLD_MS
    // It comes behind what waits, so none of it is there before that is through.
    if (!isAll && !isThrough(then.ids)) return rows.filter((one) => !wasThere(one) && isLeft(one))
    return [...finishedThen(rows), ...rows].filter((one) => isLeft(one) && (isAll || !wasThere(one) || !isOver(one))).sort((a, b) => a.since.localeCompare(b.since))
  }
  const stillDone = (): Talking['finished'] => {
    if (!talk.then) return []
    if (isThrough(talk.then.ids)) talk.then = undefined
    return talk.finished.filter(({ agent, said }) => talk.reader.agent(agent.id)?.person === agent.person && !talk.begun.raised.has(finishOf(agent.id, said.at)) && !isOldNews({ agent: agent.id, since: said.at }))
  }
  const owedSaid = (rows: Report[]): string => reportSaid(rows, tellable(talk.reader.agents()), talk.tongue)
  let isAtIt = false, later: NodeJS.Timeout | undefined
  /** The clip that told one last, what was kept of it, and what they had heard before. */
  let last: { id: number; one: Exchange; was: Talking['before']; rows: string[] } | undefined
  /** What the one that was dropped last told, and the microphone that was open then. */
  let over: { id: number; rows: string[]; speaking: Talking['speaking'] } | undefined
  /** What was so as one was dropped: until something of it is new they are at their words, or there is no voice. */
  let since: Pick<Talking, 'speaking' | 'newest'> | undefined
  const tells = async (rows: Report[]): Promise<void> => {
    const text = owedSaid(rows)
    const was = talk.before, id = await talk.speak({ text, tells: true, isNews: true, from: rows.flatMap(({ step }) => step ?? []) })
    if (id === undefined) return
    const one: Exchange = { t: talk.iso(talk.now()), heard: '', said: talk.feelings.words(text), stands: { tells: true }, told: rows.flatMap(({ id, agent, since }) => [id, finishOf(agent, since)]) }
    talk.keep(one, false)
    last = { id, one, was, rows: rows.map((row) => row.id) }
  }
  const tellsOwed = (): void => {
    if (isAtIt || talk.closed || !talk.talking || talk.isQuiet() || talk.current || (talk.speaking && !talk.speaking.isStill) || talk.guess || talk.voice.under()) return
    if (since && since.speaking === talk.speaking && since.newest === talk.newest) return
    // What Chief has just asked them is answered first. A riddle that it told them is no question of its own.
    if ((talk.before?.opens || talk.before?.text?.trimEnd().endsWith('?')) && Object.keys(standsOf(talk.before)).join() !== 'tells') return
    // One that Chief has begun a talk with is said, also while nobody has spoken a word to it.
    const rows = owedNow().filter(({ id }) => !talk.begun.raised.has(id))
    if (!rows.length) return
    // The microphone opens a moment behind the clip.
    const left = (talk.saidAt ?? 0) + PAUSE_MS - talk.now()
    clearTimeout(later)
    if (left > 0) { later = setTimeout(tellsOwed, left); later.unref(); return }
    isAtIt = true
    void tells(rows).catch((error) => talk.log(`talk: the answer to what they had asked was not told: ${errorKind(error)}`)).finally(() => { isAtIt = false })
  }
  const dropped = ({ id, step, hasSound }: Clip): boolean => {
    if (hasSound || last?.id !== id) return false
    const { one, was, rows } = last
    for (const its of one.told!) talk.begun.raised.delete(its)
    over = { id, rows, speaking: talk.speaking }
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.filter((its) => its !== one)) as [Exchange[], Exchange[]]
    if (talk.before?.step === step) talk.before = was
    since = { speaking: talk.speaking, newest: talk.newest }
    return true
  }
  const spokenOver = (): void => {
    // A microphone that opened since is another silence.
    if (over && over.speaking === talk.speaking) for (const id of over.rows) if (!talk.begun.raised.has(id)) talk.raise(id, talk.now(), true)
    over = undefined
  }
  const voiceless = (id: number): void => { if (over?.id === id) over = undefined }
  return { owedNow, stillDone, owedSaid, isOldNews, tellsOwed, dropped, spokenOver, voiceless }
}
