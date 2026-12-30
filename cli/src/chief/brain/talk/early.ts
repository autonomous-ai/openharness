/**
 * What only the model can answer is asked of it as early as it can be: as they pause, when that may be all they say, and beside the question whose
 * words they are. One after the other they waited two seconds longer for the first sound. Nothing is heard, sent or changed by it: whether they are
 * done, whether they spoke to Chief and whether code has an answer of its own is found out as if it were not there, and only then what the model
 * wrote is the answer.
 */
import { errorKind } from '../../../lib/log.js'
import type { Decision } from '../../types.js'
import { asksApproval, asksChanged } from '../change.js'
import { asksDecided, asksElse, asksOptions, asksSent, asksView, asksWhy, hadEnough, isQuestion, plain, saysBye, saysThanks, shortOf, stopsShort, wantsAnswer } from '../heard.js'
import { isIdea } from '../check.js'
import { asksForIdea, asksWhose, wantsIdea } from '../initiative.js'
import { asSaid } from '../lead.js'
import { asksLimits } from '../limits.js'
import { mentioned } from '../names.js'
import { asksOfItself, asksWhatsNew, isGreeting } from '../opening.js'
import { pick } from '../picking.js'
import { asksWhether } from '../askedFor.js'
import { asksDone, asksReady, order } from '../plain.js'
import { SessionFailed } from '../session.js'
import { loudness } from '../volume.js'
import { passedOn } from '../words.js'
import type { Answering, Talking } from './talking.js'

/** What the model is asked before it is known that it answers them. */
export interface Unheard {
  /** Whether it does. */
  isTheirs: Promise<boolean>
  /** It does not: it need not go on. */
  signal: AbortSignal
  /** The session was told of it. */
  isAsked?: true
}
/** What the model was asked for a turn, and nobody heard yet. */
export interface AskedEarly {
  /** Whether that is still what it is to answer. */
  fits(): boolean
  /** It answers them: what it has written is said, and what it still writes. */
  stand(): Promise<void>
  /** It does not. */
  drop(): void
}
export interface Early {
  /** Asks the model for [turn], where something else has to be known first. */
  askEarly(turn: Answering): AskedEarly | undefined
  /** They paused, and [heard] may be all they say. [whole]: as they said it, where something only led up to it or ended it (lead.ts). */
  guessAt(id: string, heard: string, whole?: string): void
  /** Whether [heard] is what they had said at their pause. */
  isGuessed(id: string, heard: string): boolean
  /** It was all they said. */
  stand(heard: string, ms?: number, unsure?: string[], loud?: number, whole?: string): void
  /** They went on. */
  drop(): void
}

export function openEarly(talk: Talking): Early {
  /** They want to know something, and only the model can tell. What code answers it answers all the same: this spares the model most of that. */
  const asksModel = (heard: string, asked: Decision | undefined, { acting, maybe, forRoom, mayBeCall }: Pick<Answering, 'acting' | 'maybe' | 'forRoom' | 'mayBeCall'>): boolean => {
    if (acting || maybe || forRoom || mayBeCall || talk.isOut() || !wantsAnswer(heard, asked !== undefined) || stopsShort(heard)) return false
    const names = talk.reader.agents(), named = mentioned(names, heard)
    if (shortOf(heard) || saysBye(heard) || hadEnough(heard) || saysThanks(heard) || asksDecided(heard) || asksChanged(heard) || asksApproval(heard) || asksElse(heard) || asksLimits(heard) || order(heard, names) || asksDone(heard, names, []) || asksReady(heard) || asksWhether(heard) !== undefined) return false
    if (asksSent(heard, named.map((one) => one.heard)) || loudness(heard, asked, named.length > 0) || pick(heard, talk.waits(), { asked, queue: talk.queue }, talk.now())) return false
    if (isGreeting(heard) || asksOfItself(heard) || asksWhatsNew(heard, asked !== undefined, talk.past.at(-1)?.said ?? '')) return false
    // What has its answer from code alone, whatever stands before the model.
    const [came] = talk.recent()?.opens?.length === 1 ? talk.openOf(talk.recent()!.opens!).filter(isIdea) : []
    if (asksForIdea(heard) || (came && wantsIdea(heard, came.topic)) || (asked && isIdea(asked) && asksWhose(heard))) return false
    if (asked && (asksWhy(heard) || asksOptions(heard) || asksView(heard) || passedOn(plain(heard)) !== undefined || talk.thenElse(heard, asked))) return false
    return talk.whoWaits(heard) === undefined && talk.pageSays(heard, asked) === undefined
  }
  const askEarly = (turn: Answering): AskedEarly | undefined => {
    if ((turn.isSure && !turn.isGuess) || !asksModel(turn.heard, turn.asked, turn)) return undefined
    // First, as the other has to look for what was written of what they ask.
    if (!turn.isSure) void talk.oddsOf(turn)
    const stop = new AbortController(), { heard, put } = turn, said = asSaid(turn), at = talk.onTable()?.id
    let tell!: (isTheirs: boolean) => void, isKnown = false
    const its: Unheard = { isTheirs: new Promise((done) => { tell = done }), signal: stop.signal }, doing = talk.byModel(turn, its)
    doing.catch((error) => {
      if (!stop.signal.aborted) return
      if (!(error instanceof SessionFailed)) talk.log(`talk: what was asked early failed: ${errorKind(error)}`)
      // Cut off before it was read: what it would have told the session is told again.
      else if (!error.given) talk.tellAnew()
    })
    return {
      fits: () => !isKnown && plain(turn.heard) === plain(heard) && turn.put === put && talk.onTable()?.id === at && !turn.acting && !turn.maybe,
      stand() { isKnown = true; tell(true); return doing },
      drop() {
        if (isKnown) return
        isKnown = true
        tell(false)
        stop.abort()
        if (its.isAsked) talk.unsaid.push(said)
      },
    }
  }

  const guessAt = (id: string, heard: string, whole?: string): void => {
    const asked = talk.onTable()
    if (talk.current || !asksModel(heard, asked, talk.looksLike(heard, asked, isQuestion(heard) ? undefined : talk.unfinished()))) return
    const { tongue } = talk, turn = talk.turnOf(id, heard, { whole, isGuess: true })
    talk.guess = { turn, tongue }
    turn.early = askEarly(turn)
  }
  const isGuessed = (id: string, heard: string): boolean => talk.guess?.turn.id === id && plain(talk.guess.turn.heard) === plain(heard)
  const stand = (heard: string, ms?: number, unsure?: string[], loud?: number, whole?: string): void => {
    const { turn } = talk.guess!
    talk.guess = talk.short = undefined
    // What the end of the note doubts is doubted, whatever its pause said.
    Object.assign(turn, { isGuess: undefined, heard, ...(whole && { whole }), ...(unsure?.length && { unsure }), ...(loud !== undefined && { loud }) })
    talk.isSaid(turn, { ms, code: ['thought about since they paused, and it was all they said'] })
    talk.go(talk.run(turn))
  }
  const drop = (): void => {
    if (!talk.guess) return
    const { turn, tongue } = talk.guess
    talk.guess = undefined
    turn.early?.drop()
    turn.abort.abort()
    if (talk.current === turn) talk.current = undefined
    talk.tongue = tongue
    talk.turnOver()
  }

  return { askEarly, guessAt, isGuessed, stand, drop }
}
