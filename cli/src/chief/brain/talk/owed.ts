/** What came of what they asked for, an order or a question (report.ts): said by itself at the next pause of a talk. With none on, Chief begins one with it (opening.ts). */
import { errorKind } from '../../../lib/log.js'
import { finishOf } from '../../listen/presence.js'
import { tellable } from '../names.js'
import { reportSaid, type Report } from '../report.js'
import type { Talking } from './talking.js'

export interface OwedAnswers {
  /** Those that they were not told yet. */
  owedNow(): Report[]
  /** How it is said. */
  owedSaid(rows: Report[]): string
  /** Says it, where a talk is on and nobody speaks. */
  tellsOwed(): void
}

export function openOwed(talk: Talking): OwedAnswers {
  /** Of an agent that is closed by now it is told once, and not again as they come back. */
  const isClosed = (id: string): boolean => { const state = talk.reader.agent(id)?.state; return state === undefined || state === 'stopped' || state === 'gone' }
  const owedNow = (): Report[] => talk.reports.rows().filter(({ id, agent }) => talk.isNews(id) && !(talk.begun.raised.has(id) && isClosed(agent)))
  const owedSaid = (rows: Report[]): string => reportSaid(rows, tellable(talk.reader.agents()), talk.tongue)
  let isAtIt = false
  const tells = async (rows: Report[]): Promise<void> => {
    const text = owedSaid(rows)
    if (await talk.speak({ text, tells: true, from: rows.flatMap(({ step }) => step ?? []) }) === undefined) return
    talk.keep({ t: talk.iso(talk.now()), heard: '', said: talk.feelings.words(text), stands: { tells: true }, told: rows.flatMap(({ id, agent, since }) => [id, finishOf(agent, since)]) }, false)
  }
  const tellsOwed = (): void => {
    if (isAtIt || talk.closed || !talk.talking || talk.isQuiet() || talk.current || talk.speaking || talk.guess || talk.voice.under()) return
    // What Chief has just asked them is answered first.
    if (talk.before?.text?.trimEnd().endsWith('?')) return
    // One that Chief has begun a talk with is said, also while nobody has spoken a word to it.
    const rows = owedNow().filter(({ id }) => !talk.begun.raised.has(id))
    if (!rows.length) return
    isAtIt = true
    void tells(rows).catch((error) => talk.log(`talk: the answer to what they had asked was not told: ${errorKind(error)}`)).finally(() => { isAtIt = false })
  }
  return { owedNow, owedSaid, tellsOwed }
}
