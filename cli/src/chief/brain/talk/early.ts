/**
 * What only the model can answer is asked of it as early as it can be: as they pause, when that may be all they say, and beside the question whose
 * words they are. One after the other they waited two seconds longer for the first sound. Nothing is heard, sent or changed by it: whether they are
 * done, whether they spoke to Chief and whether code has an answer of its own is found out as if it were not there, and only then what the model
 * wrote is the answer.
 */
import { errorKind } from '../../../lib/log.js'
import type { Decision } from '../../types.js'
import { answerByName } from '../byName.js'
import { couldDo, wantsOf } from '../could.js'
import { asksAgain, asksElse, asksMore, asksOptions, asksSent, asksToHear, asksViewOn, asksWhy, hadEnough, isHum, isNoise, isOrder, isQuestion, isYes, isYesOrNo, optionOf, plain, saysBye, saysThanks, shortOf, stopsShort, understood, wantsAnswer } from '../heard.js'
import { isIdea } from '../check.js'
import { asksForIdea, asksWhose, wantsIdea } from '../initiative.js'
import { asSaid, callsChief } from '../lead.js'
import { asksLimits } from '../limits.js'
import { mentioned, NAMED } from '../names.js'
import { yesOrNoIn } from '../other.js'
import { asksOfItself, asksWhatsNew, isGreeting, isWait, wantsIt } from '../opening.js'
import { pick } from '../picking.js'
import { plainOrder } from '../plainOrder.js'
import { asksOfWork } from '../askedFor.js'
import { mostly } from '../reads.js'
import { asksDone, asksReady } from '../plain.js'
import { wantsRead } from '../readOut.js'
import { saysAllDo } from '../saidWhom.js'
import { wantsTime } from '../time.js'
import { SessionFailed } from '../session.js'
import { calledOf, isForPerson } from '../toWhom.js'
import { loudness } from '../volume.js'
import { hasWord, wholeSoFar } from '../speech.js'
import { holdsBack, passedOn } from '../words.js'
import type { Answering, Talking } from './talking.js'

/** What the model is asked before it is known that it answers them. */
export interface Unheard {
  /** Whether it does. */
  isTheirs: Promise<boolean>
  /** It does not: it need not go on. */
  signal: AbortSignal
  /** It calls a tool, or has nothing to say. [isSaid]: it is words. */
  comes(isSaid?: boolean): void
  /** What it has written so far: it has come with the first sentence that is whole, and for a question with the first word. */
  writes(soFar: string): void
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
  /** Whether an order for an agent is in what they said (orders.ts), asked once for the same words: at their pause, where that is known to be needed. */
  hasOrder(turn: Answering): Promise<boolean | undefined>
  /** Whether [turn], or [part] of it, is for somebody in the room whom they call by name: one answer of both that tell of it (toWhom.ts), asked once for the same words, at their pause.
   *  Undefined where nobody has to be asked. */
  forPerson(turn: Answering, part?: string): Promise<boolean | undefined> | undefined
  /** Asks the model for [turn], where something else has to be known first. [comes]: its answer does. */
  askEarly(turn: Answering, comes?: (isSaid?: boolean) => void): AskedEarly | undefined
  /** They paused, and [heard] may be all they say. [whole]: as they said it, where something only led up to it or ended it (lead.ts). [isLate]: only these words
   *  hold the talk open: whether they are the room's is told. */
  guessAt(id: string, heard: string, more?: { whole?: string; loud?: number; isLate?: boolean; spokenAt?: number }): void
  /** What was guessed at pause [id] only tells something, and nothing more came for a while: as the first behind a tap it is thought about too. */
  toldAt(id: string): void
  /** Whether [heard] is what they had said at their pause. */
  isGuessed(id: string, heard: string): boolean
  /** It was all they said. */
  stand(heard: string, how: { ms?: number; unsure?: string[]; loud?: number; whole?: string }): void
  /** They went on. */
  drop(): void
}

/** All that the model is asked about [turn] by: code may change it while it finds out whether it has the answer itself. */
const askedOf = ({ heard, whole, before, question, earlier, wish, means, put, stands, points, asked, acting, maybe, isMaybeRead, mayBeCall, rest, left, hush }: Answering): string => JSON.stringify(
  [plain(heard), plain(whole ?? heard), before, question, earlier, wish, means, put, stands, points, asked?.id, asked?.advice?.said, acting, maybe && !isMaybeRead, mayBeCall, rest || undefined, left, hush])

export function openEarly(talk: Talking): Early {
  /** They want something, and only the model can tell what comes of it. What code answers it answers all the same: this spares the model most of that. */
  const asksModel = (heard: string, asked: Decision | undefined, { acting, maybe, isOurs, forRoom, mayBeCall }: Pick<Answering, 'acting' | 'maybe' | 'isOurs' | 'forRoom' | 'mayBeCall'>, onlyTells = false): boolean => {
    if ((forRoom && !onlyTells) || mayBeCall || talk.isOut() || !(onlyTells || acting || maybe || isOurs || wantsAnswer(heard, asked !== undefined)) || stopsShort(heard) || isYesOrNo(heard) || isHum(heard) || isNoise(heard)) return false
    const names = talk.reader.agents(), named = mentioned(names, heard), stretch = talk.stretchOf(heard)
    if (stretch) return talk.isStretchFresh(stretch, talk.freshOf(heard))
    if (shortOf(heard) || saysBye(heard) || hadEnough(heard) || saysThanks(heard) || talk.whatDecided(heard) || asksElse(heard) || asksLimits(heard) || asksDone(heard, names, []) || asksReady(heard) || asksOfWork(heard, names) !== undefined) return false
    if (asksSent(heard, named.map((one) => one.heard)) || loudness(heard, asked, named.length > 0) || pick(heard, talk.waits(), { asked, queue: talk.queue }, talk.now())) return false
    if (isGreeting(heard) || asksOfItself(heard) || asksWhatsNew(heard, asked !== undefined, talk.past.at(-1)?.said ?? '')) return false
    // "Tell him no" is the answer, which code has (byCode.ts), as it has "Tell me more" and "Give me a minute": the microphone would stay open for a model that
    // nobody needs. "Tell Site to draft a slogan", while Site asks, is an order as any other: taken for one of these too, it was thought about only once the
    // microphone was shut, one to two seconds later (2027-01-01).
    const passed = passedOn(plain(heard)), isPassed = passed !== undefined && (isYesOrNo(passed) || holdsBack(passed) || passed.startsWith('lại ')
      || asksMore(heard) || asksAgain(heard) || asksToHear(heard) || isWait(heard) || (asked !== undefined && wantsTime(heard, asked)))
    // What has its answer from code alone, whatever stands before the model.
    const [came] = talk.recent()?.opens?.length === 1 ? talk.openOf(talk.recent()!.opens!).filter(isIdea) : []
    if (asksForIdea(heard) || (came && wantsIdea(heard, came.topic)) || (asked && isIdea(asked) && asksWhose(heard))) return false
    if (asked && (asksWhy(heard) || asksOptions(heard) || asksViewOn(heard, asked, talk.nameOf(asked.agent)) || isPassed || talk.thenElse(heard, asked))) return false
    // "Read me the question from Garden.": the microphone stayed open for a model for a second, and code reads it out (byList.ts, 2027-01-01).
    const read = wantsRead(heard, names, false)
    if (read && talk.decisions.open().some((d) => !isIdea(d) && (read.of === undefined || d.agent === read.of || d.also?.some(({ agent }) => agent === read.of)))) return false
    return talk.whoWaits(heard) === undefined && talk.pageSays(heard, asked) === undefined
  }
  const hasOrder: Early['hasOrder'] = (turn) => {
    const of = plain(turn.heard)
    if (turn.orderIn?.of !== of) turn.orderIn = { of, says: (talk.orders?.({ agents: talk.reader.agents().map(({ id }) => talk.nameOf(id)), heard: turn.heard }, turn.signal) ?? Promise.resolve(undefined)).catch(() => undefined) }
    return turn.orderIn.says
  }
  const forPerson: Early['forPerson'] = (turn, part) => {
    const { heard } = turn, agents = talk.reader.agents()
    if (!talk.called || (part === undefined && (turn.asked || turn.isNamed || isYesOrNo(heard) || callsChief(heard, turn.whole) || mentioned(agents, heard).some(({ score }) => score >= NAMED)))) return undefined
    const words = part ?? heard, of = plain(words), names = calledOf(agents)
    if (turn.personIn?.of !== of) turn.personIn = { of, says: Promise.all([talk.called({ agents: names, heard: words }, turn.signal), part === undefined ? talk.whomOf(turn) : talk.whom({ heard: words, past: [], agents: names }, turn.signal)]).then(([called, odds]) => isForPerson(called, odds)).catch(() => undefined) }
    return turn.personIn.says
  }
  const askEarly = (turn: Answering, comes: (isSaid?: boolean) => void = () => {}, onlyTells = false): AskedEarly | undefined => {
    // Beside the question whose words they are only a question is asked: what else they want has been thought about since their pause.
    if (!turn.isGuess && (turn.isSure || turn.acting || turn.maybe || !wantsAnswer(turn.heard, turn.asked !== undefined))) return undefined
    // What they point at it is told now: "and the other one?" was thought about with no word of which that is, and that answer was taken (2026-12-31).
    const points = turn.forRoom || turn.isWhose ? undefined : talk.pointsOf(turn)
    // That one also reads as a wish for what else waits, which code tells: it was thought about only once they were through, a second later.
    if (!(points !== undefined && !turn.mayBeCall && !talk.isOut() && !stopsShort(turn.heard)) && !asksModel(turn.heard, turn.asked, turn, onlyTells)) return undefined
    if (points === 'which' || points === 'went') return undefined
    if (points !== undefined) Object.assign(turn, { points, acting: false, maybe: false })
    // First, as the other has to look for what was written of what they ask.
    void talk.oddsOf(turn)
    const stop = new AbortController(), said = asSaid(turn), was = askedOf(turn), at = talk.onTable()?.id
    let tell!: (isTheirs: boolean) => void, isKnown = false
    const isAsking = isQuestion(turn.heard) && !isOrder(turn.heard) && !wantsOf(turn.heard, talk.reader.agents())
    const its: Unheard = { isTheirs: new Promise((done) => { tell = done }), signal: stop.signal, comes, writes(soFar) { if (wholeSoFar(soFar).length || (isAsking && hasWord(soFar))) comes(true) } }
    turn.mayAct = its.isTheirs.then((is) => is && turn.lastWords ? turn.lastWords.same : is)
    const doing = talk.byModel(turn, its)
    doing.catch((error) => {
      comes()
      if (!stop.signal.aborted) return
      if (!(error instanceof SessionFailed)) talk.log(`talk: what was asked early failed: ${errorKind(error)}`)
      // Cut off before it was read: what it would have told the session is told again.
      else if (!error.given) talk.tellAnew()
    })
    return {
      fits: () => !isKnown && askedOf(turn) === was && talk.onTable()?.id === at,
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

  /** "Yes.", "Just the doubles.", "The second one.", to what Chief has just asked, and "Yes, Shop." to what was just read back for Shop: that is all of it, and code knows it. */
  const isPlainAnswer = (heard: string, asked: Decision | undefined): boolean => {
    const last = talk.recent()
    if (last?.means && !isYesOrNo(heard)) return false
    if (!last || !(last.text.endsWith('?') || last.opens)) return false
    if (isYesOrNo(heard) || isHum(heard) || (last.opens !== undefined && wantsIt(heard))) return true
    if (last.second && isYes(answerByName(heard, last.second.agents, talk.reader.agents()) ?? '')) return true
    const is = asked && !isIdea(asked) ? understood(asked, heard, last.put, last.text, last.isBack) : undefined
    return asked !== undefined && (optionOf(asked.options, heard) !== undefined || (typeof is === 'object' && is.sure))
  }
  const guessAt: Early['guessAt'] = (id, heard, { whole, loud, isLate, spokenAt } = {}) => {
    const asked = talk.onTable(), looks = talk.looksLike(heard, asked, isQuestion(heard) ? undefined : talk.unfinished()), isPlain = isPlainAnswer(heard, asked)
    if (isLate && looks.isChiefs) void talk.devices.room(id)
    // Code has the answer, or nobody will need one.
    if (!heard || talk.current || talk.isOut() || looks.isChiefs || isHum(heard) || isNoise(heard)) return void talk.devices.ready(id, isPlain || undefined)
    const { tongue } = talk, turn = Object.assign(talk.turnOf(id, heard, { whole, loud, isGuess: true }), spokenAt !== undefined && { spokenAt })
    talk.guess = { turn, tongue }
    /** A question, with no order and no yes in it. */
    const isAsking = isQuestion(heard) && !isPlain && !isOrder(heard) && !wantsOf(heard, talk.reader.agents()) && yesOrNoIn(heard) === undefined
    let hasCome = false, asks = false
    /** [isSaid]: it is words, and no tool: where the question turns out to be another one nothing has gone by this one. */
    const comes = (isSaid = false): void => {
      if ((hasCome && (isSaid || !asks)) || talk.guess?.turn !== turn) return
      const was = asks
      hasCome = true
      asks = isSaid && isAsking
      void talk.devices.ready(id, undefined, asks || (was ? false : undefined))
    }
    // Its voice takes a third of a second, and more now and then: made once the microphone was shut, they waited for that too.
    const odds = talk.oddsOf(turn), likely = talk.likely(turn)
    turn.likely = likely?.text
    if (likely) {
      talk.voice.make(likely.text)
      // The microphone waits for no model then: code has it.
      comes(true)
    }
    if (isLate) void odds.then((is) => { if (is !== undefined && talk.guess?.turn === turn && talk.weighs(turn, is) < 0) void talk.devices.room(id) }, () => {})
    // So is what an answer waits for before it goes: asked only once they were through, it took them another second (2026-12-31).
    const { asked: of } = turn, choice = of && !isIdea(of) && !isQuestion(heard) ? understood(of, heard, turn.put, turn.before, turn.isBack) : undefined
    if (of && typeof choice === 'object') void talk.delivery.aheadOf(turn, of, choice.option)
    if (isPlain) return void talk.devices.ready(id, true)
    // Code waits for that before it does anything (byCode.ts). Asked only once they were through, it came too late for every other one (2026-12-31).
    if (couldDo(heard, talk.reader.agents()) || wantsOf(heard, talk.reader.agents()) || saysAllDo(talk.reader.agents(), heard)) void hasOrder(turn)
    void forPerson(turn)
    // And what is asked of a plain order before it goes, for no message of the model's to be waited for first.
    const order = plainOrder(heard, talk.reader.agents())
    if (order) talk.delivery.ahead(turn, { ...order, words: turn.whole ?? heard })
    // Whether it answers what stands before them is asked of a question too, before code does anything: asked only once they were through, it took 0.4 s more (2026-12-31).
    const stands = talk.putTo(turn)
    if (stands && talk.isToRead(turn, stands)) {
      void talk.readingOf(turn, stands.q).then((read) => { const is = read && mostly(read); if (of && !stands.own && typeof is === 'number') void talk.delivery.aheadOf(turn, of, is) })
    }
    // Code waits for that whatever they say to it, an order for another too, which nobody reads as an answer (byCode.ts).
    if (stands && !isYesOrNo(heard)) void talk.delivery.settled(turn, stands.own?.agents ?? [of!.agent], stands.q)
    // What they want in their own words goes as it is, once a second reader has said that it answers.
    const reading = turn.asked && !isQuestion(heard) ? turn.reading?.(turn.asked) : undefined
    if (turn.asked && talk.isTheirAnswer(turn, turn.asked)) return void (reading ?? Promise.resolve()).then(() => comes())
    turn.early = askEarly(turn, comes)
    // What code says itself needs no tool.
    if (!turn.early && !likely) comes()
  }
  const toldAt: Early['toldAt'] = (id) => {
    const turn = talk.guess?.turn
    // The first behind a tap is for Chief, be it on the weather. Later in a talk, or with a question of Chief's open, such words may be for the room.
    if (!turn || turn.id !== id || !turn.isFresh || turn.before.endsWith('?') || turn.early || (talk.current && talk.current !== turn)) return
    void hasOrder(turn)
    turn.early = askEarly(turn, undefined, true)
  }
  const isGuessed = (id: string, heard: string): boolean => talk.guess?.turn.id === id && plain(talk.guess.turn.heard) === plain(heard)
  const stand: Early['stand'] = (heard, { ms, unsure, loud, whole }) => {
    const { turn } = talk.guess!
    talk.guess = talk.short = undefined
    // What the end of the note doubts is doubted, whatever its pause said.
    Object.assign(turn, { isGuess: undefined, ...(turn.early && { isSincePause: true as const }), heard, ...(whole && { whole }), ...(unsure?.length && { unsure }), ...(loud !== undefined && { loud }) })
    talk.isSaid(turn, { ms, code: ['thought about since they paused, and it was all they said'] })
    talk.go(talk.run(turn))
  }
  const drop = (): void => {
    if (!talk.guess) return
    const { turn, tongue } = talk.guess
    talk.guess = undefined
    turn.early?.drop()
    if (turn.likely !== undefined) talk.voice.make()
    turn.abort.abort()
    if (talk.current === turn) talk.current = undefined
    talk.tongue = tongue
    talk.turnOver()
  }

  return { hasOrder, forPerson, askEarly, guessAt, toldAt, isGuessed, stand, drop }
}
