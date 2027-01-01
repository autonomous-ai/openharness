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
  /** Those that they were not told yet. */
  owedNow(): Report[]
  /** How it is said. */
  owedSaid(rows: Report[]): string
  /** It was done hours ago, or by an agent that is closed by now: behind what waits it is told only as they ask. */
  isOldNews(one: Pick<Report, 'agent' | 'since'>): boolean
  /** Says it, where a talk is on and nobody speaks. The Pro holds a clip that comes as they begin to, and drops it at a word of theirs. */
  tellsOwed(): void
  /** Whether [clip], which is over, told one and no sound of it was made: that one is owed still, and they answer what they had heard before it. */
  dropped(clip: Clip): boolean
}

/** So long after it was done it is no news that they wait for. */
const OLD_MS = 2 * 60 * 60_000

export function openOwed(talk: Talking): OwedAnswers {
  /** Of an agent that is closed by now it is told once, and not again as they come back. */
  const isClosed = (id: string): boolean => { const state = talk.reader.agent(id)?.state; return state === undefined || state === 'stopped' || state === 'gone' }
  const isOldNews = ({ agent, since }: Pick<Report, 'agent' | 'since'>): boolean => isClosed(agent) || talk.now() - Date.parse(since) > OLD_MS
  /** What waited as they came back is through: each was answered, or is open no more. One that they put off is not. */
  const isThrough = (): boolean => talk.then!.ids.every((id) => { const d = talk.decisions.get(id); return !d || (!isOpen(d) && d.how !== 'later') })
  /** What they had typed to an agent themselves, and was done while they were away: not where they have written to it since. Of one that is not clearly done, and has no words that can be said, nothing is told. */
  const finishedThen = (): Report[] => talk.then!.finished.flatMap(({ agent, asked, said, isDone }) => {
    const news = ownReport({ order: asked.text.split('\n')[0]!, words: said.text, tongue: talk.tongue }) ?? (isDone ? { how: 'done' as const, what: '' } : undefined)
    return news && talk.reader.agent(agent.id)?.person === agent.person ? [{ id: finishOf(agent.id, said.at), agent: agent.id, order: asked.text, news, since: said.at }] : []
  })
  const owedNow = (): Report[] => {
    const { then } = talk, isLeft = ({ id, agent }: Report): boolean => talk.isNews(id) && !(talk.begun.raised.has(id) && isClosed(agent))
    if (!then) return talk.reports.rows().filter(isLeft)
    // It comes behind what waits, so none of it is there before that is through.
    const isHeld = !isThrough()
    return [...(isHeld ? [] : finishedThen().filter((one) => !isOldNews(one))), ...talk.reports.rows().filter((one) => !then.reports.includes(one.id) || !(isHeld || isOldNews(one)))].filter(isLeft)
  }
  const owedSaid = (rows: Report[]): string => reportSaid(rows, tellable(talk.reader.agents()), talk.tongue)
  let isAtIt = false
  /** The clip that told one last, what was kept of it, and what they had heard before. */
  let last: { id: number; one: Exchange; was: Talking['before'] } | undefined
  /** What was so as one was dropped: until something of it is new they are at their words, or there is no voice. */
  let since: Pick<Talking, 'speaking' | 'newest'> | undefined
  const tells = async (rows: Report[]): Promise<void> => {
    const text = owedSaid(rows)
    const was = talk.before, id = await talk.speak({ text, tells: true, from: rows.flatMap(({ step }) => step ?? []) })
    if (id === undefined) return
    const one: Exchange = { t: talk.iso(talk.now()), heard: '', said: talk.feelings.words(text), stands: { tells: true }, told: rows.flatMap(({ id, agent, since }) => [id, finishOf(agent, since)]) }
    talk.keep(one, false)
    last = { id, one, was }
  }
  const tellsOwed = (): void => {
    if (isAtIt || talk.closed || !talk.talking || talk.isQuiet() || talk.current || (talk.speaking && !talk.speaking.isStill) || talk.guess || talk.voice.under()) return
    if (since && since.speaking === talk.speaking && since.newest === talk.newest) return
    // What Chief has just asked them is answered first. A riddle that it told them is no question of its own.
    if ((talk.before?.opens || talk.before?.text?.trimEnd().endsWith('?')) && Object.keys(standsOf(talk.before)).join() !== 'tells') return
    // One that Chief has begun a talk with is said, also while nobody has spoken a word to it.
    const rows = owedNow().filter(({ id }) => !talk.begun.raised.has(id))
    if (!rows.length) return
    isAtIt = true
    void tells(rows).catch((error) => talk.log(`talk: the answer to what they had asked was not told: ${errorKind(error)}`)).finally(() => { isAtIt = false })
  }
  const dropped = ({ id, step, hasSound }: Clip): boolean => {
    if (hasSound || last?.id !== id) return false
    const { one, was } = last
    for (const its of one.told!) talk.begun.raised.delete(its)
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.filter((its) => its !== one)) as [Exchange[], Exchange[]]
    if (talk.before?.step === step) talk.before = was
    since = { speaking: talk.speaking, newest: talk.newest }
    return true
  }
  return { owedNow, owedSaid, isOldNews, tellsOwed, dropped }
}
