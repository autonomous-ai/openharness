/**
 * They paused, and it may be all they say: what only the model can answer is begun at once, and nothing else is done on it.
 */
import { asksBackground, asksDecided, asksElse, asksOptions, asksPicture, asksSent, asksStatus, asksView, asksWhy, hadEnough, isForChief, isHum, isNoise, isQuestion, saysBye, saysThanks, shortOf, stopsShort, wantsMore } from '../heard.js'
import { callsChief } from '../lead.js'
import { asksLimits } from '../limits.js'
import { mentioned } from '../names.js'
import { pick } from '../picking.js'
import { asksDone, order } from '../plain.js'
import { loudness } from '../volume.js'
import type { Talking } from './talking.js'

export interface Early {
  /** They went on: it was never said. */
  drop(): void
  /** [whole]: as they said it, where something only led up to it or ended it (lead.ts). */
  guessAt(id: string, heard: string, whole?: string): void
  /** It was all they said: what was begun stands. */
  stand(heard: string, ms?: number, unsure?: string[], loud?: number, whole?: string): void
}

export function openEarly(talk: Talking): Early {
  /** Only the model can answer it, and it asks something of what Chief follows. */
  const mayGuess = (heard: string, whole?: string): boolean => {
    const asked = talk.onTable(), names = talk.reader.agents(), named_ = mentioned(names, heard)
    if (talk.current || talk.isOut() || stopsShort(heard) || isHum(heard) || isNoise(heard) || !(isQuestion(heard) || isForChief(heard) || asksStatus(heard) || asksPicture(heard) || wantsMore(heard) || asksBackground(heard))) return false
    const { acting, maybe, isSure } = talk.looksLike(heard, asked, isQuestion(heard) ? undefined : talk.unfinished())
    if (acting || maybe || !(isSure || callsChief(heard, whole)) || shortOf(heard) || saysBye(heard) || hadEnough(heard) || saysThanks(heard) || asksDecided(heard) || asksElse(heard) || asksLimits(heard) || order(heard, names) || asksDone(heard, names, [])) return false
    if (asksSent(heard, named_.map((one) => one.heard)) || loudness(heard, asked, named_.length > 0) || pick(heard, talk.waits(), { asked, queue: talk.queue }, talk.now())) return false
    return !asked || !(asksWhy(heard) || asksOptions(heard) || asksView(heard))
  }
  const guessAt = (id: string, heard: string, whole?: string): void => {
    if (!mayGuess(heard, whole)) return
    const was = { before: talk.before, table: talk.table, queue: [...talk.queue], unheard: [...talk.unheard], finished: talk.finished, way: talk.way, moments: talk.moments, tongue: talk.tongue }
    const { turn, done } = talk.open(id, heard, undefined, undefined, true, undefined, whole)
    talk.guess = { id, turn, then: [], putBack: () => { ({ before: talk.before, table: talk.table, queue: talk.queue, unheard: talk.unheard, finished: talk.finished, way: talk.way, moments: talk.moments, tongue: talk.tongue } = was) } }
    talk.go(done)
  }
  /** It was all they said: what was begun stands. */
  const stand = (heard: string, ms?: number, unsure?: string[], loud?: number, whole?: string): void => {
    const { turn, then } = talk.guess!
    talk.guess = talk.short = undefined
    // What the end of the note doubts is doubted, whatever its pause said.
    Object.assign(turn, { isGuess: undefined, heard, ...(whole && { whole }), ...(unsure?.length && { unsure }), ...(loud !== undefined && { loud }) })
    talk.talkBegins('person', 'they spoke')
    if (talk.talking) talk.talking.isFresh = false
    talk.stayOn()
    talk.spoke()?.()
    const from = talk.heardStep({ title: `They said: ${heard}`, in: heard, ...(turn.asked && { decision: turn.asked.id }), code: ['thought about since they paused, and it was all they said'] }, ms)
    talk.trace({ id: turn.step, from: [from], early: 'stood' })
    for (const doing of then) doing()
  }
  /** They went on: it was never said. */
  const drop = (): void => {
    if (!talk.guess) return
    const { turn, putBack } = talk.guess
    talk.guess = undefined
    turn.abort.abort()
    if (talk.current === turn) talk.current = undefined
    putBack()
    talk.trace({ id: turn.step, early: 'dropped' })
  }

  return { drop, guessAt, stand }
}
