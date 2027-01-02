/**
 * What Chief asks back where their words could be to something else: one of the options, which of them, or whether it is to this.
 */
import { isNoWithAnother, keepsIts, limitsByOther, noAhead, orderToOne, othersThan, hangsOn, hasToDo, looksFirst, saysOfOne, withoutOrders } from '../orderToOne.js'
import { isAgainst } from '../oneOrder.js'
import type { ChiefAgent, Decision } from '../../types.js'
import { isIdea, isOpen } from '../check.js'
import type { Exchange, Stands } from '../brief.js'
import { endSaid } from '../ending.js'
import { anyBut, saysAll, afterYes, beginsNo, breaksOff, content, doubts, forbidden, isAllDoubted, isLedByAnswer, isNo, isOrder, isQuestion, isYes, isYesOrNo, leavesAsIs, ordersIt, plain, saysNot, shares, stopsShort, tongueOf, wishesForWork, within, wrongTongue, reportsOf, type Choice, type PutOf } from '../heard.js'
import { isUnsure, toldOf } from '../deliver.js'
import { giveSaid, ideaBack } from '../initiative.js'
import { agrees_, leaving } from '../letgo.js'
import { isMisheard } from '../misheard.js'
import { mentioned, NAMED, namedIn } from '../names.js'
import { bareWords } from '../lead.js'
import { CHANGE_MS, onlyNames, othersNamed, yesOrNoIn } from '../other.js'
import { isSame, type Way } from '../reads.js'
import { isAsking } from './standing.js'
import type { Marked } from '../offerMark.js'
import { asksRest, asksWhatStays, startsDoing, askWhatSaid, asksWhichOf, itTold, whichSaid } from '../speech.js'
import { isOfSome, needsNone, saysWhose, keptBy, leavesAll, standsWith } from '../standsWith.js'
import { isWait } from '../opening.js'
import { setsLoudness } from '../volume.js'
import { passesOn as isPassedOn, saysStop } from '../heard.js'
import { limitNow } from '../limitNow.js'
import { STANDS } from '../refused.js'
import { narrows, waitsForLook, wantsAll, whoLooked } from '../narrows.js'
import { askedIn, asksNow, asTold, isRemark, yesSaid, yesTo, yesWords } from '../ownOffer.js'
import { lastingIn, lastingOf } from '../lasting.js'
import { asOne, askedLeft, ownWordsFor, eachAsked, eachIn, eachSaid, joined, onlyOf, orderedOf, owedOf, partsLeft, hasNow, sameFor, splitFor } from '../eachOwn.js'
import { saidTo } from '../whichOpen.js'
import { taken } from '../choice.js'
import { putsOff } from '../when.js'
import { besideYes } from '../room.js'
import { isForOther, keepsAll, limitAhead } from '../limitAhead.js'
import { goesToo, lostLimit } from '../lostLimit.js'
import { justOf, saysIt, saysThem, talkOfWhom } from '../saidWhom.js'
import { knowsIt } from '../lacksIt.js'
import { isUnnamed, offersBare, pointsAt, whichThingSaid } from '../thatOne.js'
import { keepsNone, keptOf, namedOnly, saysStays, takesRest, whatStays } from '../someStay.js'
import { behindOrder, lowered, REMOVES, staysOf, withLimit, saysWhatStays, behindAnswer, blindSaid, goesOf, goesSaid, hasAll, isHalfLimit, isHeardWhole, isMore as saysMore, keyOf, limitsIt, limitToIdea, namesSaid, sureSaid, wholeSaid, yesInItsWords, type Second, isOfDay, takesIt } from '../second.js'
import { SessionFailed } from '../session.js'
import { toDo, whatToDoSaid, noThinkingSaid, asksEither, askSaid, asksSaid, backSaid, bareOption, bothSaid, crowdSaid, few, partOf, hasThemDo, heardSaid, MOST_LETTERS, MOST_WHOLE, needlessSaid, notSentSaid, offerSaid, remindedOf, offersToAsk, optionsSaid, passesOn, questionsIn, SAID, sayable, sentences, takesYes, tellAsked, tellSaid, whatSaid, saidBackTo, toWhomSaid } from '../speech.js'
import { asksOwnMind } from '../ownMind.js'
import { unsaidOfIdea } from '../unsaid.js'
import { BACK_LETTERS, heardFirst, inSay, putsOwn, TABLE_MS, type Talking, type Answering } from './talking.js'

/** More than this nobody follows by ear: they are asked for fewer words. */

/** A fact that is said by itself is no longer than this. */
const FACT_LETTERS = 80
/** So many of what they said beside a question the judge is asked about, the newest: what came before those is read back. */
const JUDGED = 6

export interface AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  putIn(d: Decision, text: string): PutOf | undefined
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  isItsQuestion(d: Decision, question: string): boolean
  /** What the model says and hands over ([mark]), as they hear it: the question is code's, with the name and all that goes, and just that is kept for their yes. What
   *  it asks itself whether to tell an agent is not said. [mayAsk]: something else is asked already, or nothing may be. */
  /** What it offers says no more of its thing than "them", and the agent cannot know what that is. */
  isBareMark(turn: Answering, mark: Exclude<Marked, 'broken'>): boolean
  offerOf(turn: Answering, text: string, mark: Marked | undefined, mayAsk: boolean): Promise<Pick<Stands, 'offer' | 'quote' | 'which'> & { text: string; asks?: string }>
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  unseen(heard: string, words?: string, turn?: Answering): { text: string; offer?: Stands['offer'] }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  sayBack(turn: Answering, d: Decision, choice: Choice, isHeard?: boolean): Promise<void>
  /** One option said back as a question, with what it is for and whom it goes to. */
  backOf(d: Decision, option: string): string
  /** Where to what was read back they said something that is no yes to it, and nobody can put it in: they are asked for all of it. */
  askWhole(turn: Answering, d?: Decision): Promise<void> | undefined
  /** What they said cannot be put to them: they are asked for all of it. */
  sayNotIn(turn: Answering, d?: Decision): Promise<void>
  /** [text], what the model asks them back of their answer: their yes to it sends just that. Undefined: it asks for something else. */
  askOwn(turn: Answering, d: Decision, text: string): Promise<void> | undefined
  askHeld(turn: Answering, order: { agents: string[]; words: string; decision?: string }, d?: Decision): Promise<void>
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  askEnding(turn: Answering, more: { agent: string; words: string; decision?: string }, heardBySession?: boolean): Promise<void>
  /** Asks them which: of two, one of them, as the next yes or no then says it; of more, all there is to choose from. [isAll]: whatever the model took it for. */
  askOptions(turn: Answering, d: Decision, isAll?: true): Promise<void>
  askSecond(turn: Answering, second: Second): Promise<void>
  /** What was read back to them of [d] since it was asked, with all that they had said to it: "delete them, but only the ones from May?" Their no to it is an end to that. */
  heldOf(d: Decision): Exchange | undefined
  /** How it is asked instead of [words], where they had said more to it: as it was read back, or for the whole of it, where that has not all of it. */
  asBefore(turn: Answering, d: Decision, words: string): (() => Promise<void>) | undefined
  /** What they said of a part of [d] since it was put, where none of it was read back yet: from then on [heldOf] has it. */
  stoodFor(d: Decision): string | undefined
  /** Before a yes or a limit of theirs is read: what they said beside [d] is put aside where it is surely of something else (touchesIt.ts). */
  sortsOut(turn: Answering, d: Decision): Promise<void>
  /** [d] read back whole, with [words] of theirs as it is to be: "Yes, but only the ones from June". */
  asLimited(turn: Answering, d: Decision, words: string): Promise<void>
  /** With a bare yes the model would have the agent of what waits told [mark], and that has not all that they had said of it: then it is read back whole. "Can you keep the last one?" was gone from it (2027-01-01). */
  /** [d] is about to be put to them, and they have answered it already, as they saw it on the list: what they want left out of it stands in what is read back (limitAhead.ts). Every way to put a question goes through it. */
  answeredAhead(turn: Answering, d: Decision): (() => Promise<void>) | undefined
  /** What is asked of them, or offered, for a delete that is open: with what stays in it, whoever wrote it. Undefined: it has that, or is of nothing that is deleted. */
  withStays(turn: Answering, goes: { agents: readonly string[]; words: string }, decision: string | undefined): (() => Promise<void>) | undefined
  lostIn(turn: Answering, mark: { to: string; words: string }): (() => Promise<void>) | undefined
  /** What it is read back as, and what a yes to that is to. */
  secondOf(turn: Answering, second: Second): { text: string; stands: Stands }
  askUnheard(turn: Answering, d: Decision, to?: string): Promise<boolean>
  /** It sounds solved: whether it is still needed. A yes lets go of it. */
  askNeeded(turn: Answering, d: Decision): Promise<void>
  /** A second reader takes their words for [is], and not for what was to go ([goes]): that is asked, as what would go out. */
  askUnread(turn: Answering, d: Decision, goes: number | 'own' | 'over', is: number | Way, to?: string): Promise<void>
  /** They answered, and named something else as well: is it to the one before them? A yes to that sends what they had said. */
  askWhether(turn: Answering, d: Decision, isBare?: boolean): Promise<void>
  /** Their own words back to them, where they say more than the option that they were taken for: undefined where that says all of it. */
  askTheirs(turn: Answering, d: Decision, option: number): Promise<void> | undefined
  /** Which agent [message] is for: [some] of them, or whoever it is. */
  askWhich(turn: Answering, message: string, some?: { agents: string[]; n: number }): Promise<void>
  /** They were asked a moment ago whether that agent is to be told something, and [words] are neither yes nor no to it, nor an order of
   *  their own: the same once more would get the same. It is the model's then, which has all of the talk: "Shall I tell Site?" came twice
   *  in a row (2026-12-29). */
  isTwice(turn: Answering, agent: string, words: string): boolean
  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  inOwnWords(turn: Answering): Promise<void>
  /** Nothing of what they said went: whose words that is said of. Right behind a sending, a remark that orders nothing is only noted. */
  /** [why]: the model was not reached at all, or refuses for now. Where it answered, and did nothing, they may well say it again. */
  notSent(turn: Answering, why?: 'offline' | 'limited'): string
}

/** That nobody has said it, or that Chief has not seen it. */
const KNOWS_NOT = /(?:^| )(?:nobody|no one|none|nothing|not|never|isn t|hasn t|haven t|hadn t|don t|doesn t|didn t|chưa|không)(?= |$)/u
const LEANS = /^(?:if|when|once|unless|since|as|because|before|until|nếu|khi|hễ|vì|trước|trong|để)(?= |$)/u

/** So many letters of an act are enough to know it by. */
/** What stands around the thing in a limit: that it is not in other words says nothing of what is left out. */
const FRAMED = /^(?:yes|no|but|only|just|the|a|an|and|of|from|in|on|for|to|ones?|it|them|please|có|ừ|nhưng|chỉ|và|của|mấy|các)$/u
const MOST_ACT = 90

/** They speak of what was just said. */
export const OF_THAT = /(?:^| )(?:that|this|it|those|these|đó|này|nó|vậy)(?= |$)/u

export function openAsksBack(talk: Talking): AsksBack {
  /** The one option that what Chief asks names whole: a yes to it is to that. */
  const putIn = (d: Decision, text: string): PutOf | undefined => {
    const asked = new Set(content(questionsIn(text))), question = questionsIn(text), off = leaving(d)
    // "So no sign, then?" is the one of two that leaves it, and a yes to it is that. It had been taken for the question itself.
    if (off !== undefined && isTurned(d, question) && !offersToAsk(question) && !asksEither(question) && within(question, wordsOf(d))) return { of: d.id, option: off, how: 'back' }
    const all = d.options.flatMap((option, index) => { const own = content(option); return own.length && own.every((word) => asked.has(word)) ? [index] : [] })
    return all.length === 1 && !offersToAsk(questionsIn(text)) && isItsQuestion(d, questionsIn(text)) && !asksEither(questionsIn(text)) ? { of: d.id, option: all[0], how: 'back' } : undefined
  }
  /** [question] is the decision's own again, in a few words of it, and nothing more: "Open it for the US only?" is another. */
  const isItsQuestion = (d: Decision, question: string): boolean => content(question).length > 0 && within(question, wordsOf(d)) && !isTurned(d, question) && saysWhatOf(d, question)
  /** It says what is to be done, or what tells the options apart. The one word of "The first page, or the last?" stands in "Open the price page tonight?" too, and "Price page." had
   *  opened it (2026-12-30). */
  const saysWhatOf = (d: Decision, question: string): boolean => {
    const options = d.options.map((one) => content(bareOption(one))), isEither = options.every((own) => own.length > 0) && !d.options.some((one) => isYesOrNo(one.split(/[,:–-]/u)[0]!))
    const acts = [content(questionsIn(d.spoken) || d.question), content(d.question), ...options].flatMap((words) => words.slice(0, 1))
    const apart = isEither ? options.flatMap((own) => own.filter((word) => !options.every((one) => one.includes(word)))) : []
    return content(question).some((word) => acts.includes(word) || apart.includes(word))
  }
  const wordsOf = (d: Decision): string => `${d.spoken} ${d.question} ${d.options.join(' ')}`
  /** It asks for the contrary of what [d] asks. */
  const isTurned = (d: Decision, question: string): boolean => saysNot(question) && !saysNot(questionsIn(d.spoken) || d.question)
  /** What they had said themselves that "that" may mean: [heard], or the newest before it that says anything, and that went to nobody. */
  const ownWords = (heard: string): string | undefined => {
    for (const { heard: said, sent, t } of [{ heard, sent: undefined, t: talk.iso(talk.now()) }, ...talk.past.toReversed()]) {
      if (sent?.length || talk.now() - Date.parse(t) > CHANGE_MS) return undefined
      const one = bareWords(said)
      if (content(one).length >= 2 && !isYesOrNo(one) && afterYes(one) === one) return forbidden(one) || doubts(one) || stopsShort(one) || breaksOff(one) !== undefined ? undefined : one
    }
    return undefined
  }
  /** "Who changed that deadline?", right after what one agent needs by five: only that one can know, and another had been asked (2026-12-31). True: [agent] is none of those just spoken of. */
  const isBesideIt = (turn: Answering, agent: ChiefAgent): boolean => {
    const agents = talk.reader.agents(), last = talk.past.at(-1), matter = talk.matterOf(turn), d = turn.asked ?? (last?.table === undefined ? undefined : talk.decisions.get(last.table))
    if (!OF_THAT.test(plain(turn.heard)) || mentioned(agents, turn.heard).length || !last) return false
    if (matter) return !matter.agents.includes(agent.id)
    const of = new Set([...(d ? [d, ...d.also ?? []].map((one) => one.agent) : []), ...namedIn(agents, `${last.heard} ${last.said}`).map(({ id }) => id)])
    return of.size > 0 && !of.has(agent.id)
  }
  const whoToTell = (message: string): string => SAID[saysStop(message) || saysStop(plain(message).replace(/^.*? (?=(?:stop|dừng|ngừng)(?: |$))/u, '')) ? 'whichStops' : 'whichOne'][talk.tongue]
  const isBareMark: AsksBack['isBareMark'] = (turn, mark) => {
    const to = talk.reader.agents().find(({ id, name }) => [talk.nameOf(id), name].some((one) => plain(one) === plain(mark.to)))
    return offersBare(mark.words) && !(to && knowsIt(to.id, turn))
  }
  const offerOf: AsksBack['offerOf'] = async (turn, text, mark, mayAsk) => {
    const agents = talk.reader.agents().filter(({ state }) => state !== 'gone' && state !== 'stopped'), names = agents.map(({ id }) => talk.nameOf(id)), { asked } = turn
    // "Shall I send the welcome page to Docs instead?", behind "No, the one who does the radio show.": their yes was asked for again, and the first went on with it (2027-01-02). Which order it is code knows.
    const lies = talk.liesOpen(turn), open = turn.sent.length || mark === 'broken' ? undefined : lies, putLast = mark === undefined ? sentences(text).at(-1) ?? '' : ''
    const isFor = !open || mark === 'broken' ? [] : mark === undefined ? (putLast.endsWith('?') && (shares(putLast, open.order) || /^(?:d(?:o|id) )?you mean |^(?:(?:shall|should|can|could|may) )?(?:i )?(?:(?:send|give|pass|move|hand) (?:it|that|this)(?: on| over)? to [\p{L}\d ]+|(?!i )[\p{L}\d ]+ (?:take|do|have|get) (?:it|that|this|over))(?: instead| then| now)*$/u.test(plain(putLast))) ? namedIn(agents, putLast).filter(({ id }) => id !== open.agent) : []) : agents.filter(({ id, name }) => id !== open.agent && plain(mark.words) === plain(open.order) && [talk.nameOf(id), name].some((one) => plain(one) === plain(mark.to)))
    if (open && mayAsk && isFor.length === 1) {
      const asks = offerSaid(talk.nameOf(isFor[0]!.id), open.order, talk.tongue, false)
      return { text: asks, asks, offer: { agent: isFor[0]!.id, words: open.order, isMoved: true, notFor: { agent: open.agent, ...(open.id && { id: open.id }) } } }
    }
    // "Garden or Shop?" of the model's own, to "Tell it to stop.": "Yes." had sent it to both, or had answered what was open before.
    const whichOf = mark === undefined && !turn.sent.length ? sentences(text).at(-1) : undefined
    if (whichOf !== undefined && (saysIt(turn.heard) || saysThem(turn.heard)) && asksWhichOf(whichOf, names)) return { text, which: true }
    // "Should I tell it to stop?" names nobody, and the "Yes." to it went to the one whose question was open (2027-01-01): it is asked with the name, or whom they mean is.
    const bare = mark === undefined && !turn.sent.length && !namedIn(agents, text).length ? sentences(text).findLast((one) => itTold(one) !== undefined && !(asked && isItsQuestion(asked, one))) : undefined
    if (bare !== undefined) {
      const just = justOf(agents, { heard: 'ask it', ...talkOfWhom(turn) })
      if (just === undefined) return { which: true, text: [text.replace(bare, ' ').replace(/\s+/gu, ' ').trim(), whoToTell(turn.heard)].filter(Boolean).join(' ') }
      text = text.replace(bare, itTold(bare)!(talk.nameOf(just)))
    }
    const isLoose = (one: string): boolean => names.some((name) => passesOn(one, name)) || (offersToAsk(one) && !hasThemDo(one) && tellAsked(one, names) === undefined)
    const mine = sentences(text).filter((one) => one.endsWith('?') && (offersToAsk(one) || isLoose(one) || tellAsked(one, names) !== undefined) && !(asked && (isItsQuestion(asked, one) || putIn(asked, one))))
    const left = mine.reduce((all, one) => all.replace(one, ' '), text).replace(/\s+/gu, ' ').trim()
    // Behind what went nothing is held for a yes: "Nobody has said its name, shall Wren repeat it?" "Yes." got "Who should I tell, and what?" (2026-12-31). Who has the
    // order has all that they said. One about anybody else is asked, as is what no yes answers, and an offer to tell that one is held as any.
    const whose = mark === undefined ? mine.map((one) => namedIn(agents, one)) : mark === 'broken' ? [] : [agents.filter(({ id, name }) => [talk.nameOf(id), name].some((one) => plain(one) === plain(mark.to)))]
    const isToOther = whose.length > 0 && whose.every((of) => of.length > 0 && !of.some(({ id }) => turn.sent.some(({ agent }) => agent === id)))
    if (turn.sent.length > 0 && !isToOther) {
      const isOffer = (one: string): boolean => { const of = namedIn(agents, one); return mine.includes(one) || (takesYes(one) && of.length > 0 && of.every(({ id }) => turn.sent.some((its) => its.agent === id)) && !(asked && (isItsQuestion(asked, one) || putIn(asked, one)))) }
      // Of what it says before that only that nobody knows stays: "Wren called it the round one, right?" and "In that case, …" say nothing true by themselves.
      const before = (one: string): string => { const [, says = '', asks = ''] = /^(.*)(?:[,;]|\s[—–-])\s(.*)$/u.exec(one) ?? []; return namedIn(agents, asks).length && says.split(/\s+/).length > 2 && !namedIn(agents, says).length && KNOWS_NOT.test(plain(says)) && !LEANS.test(plain(says)) ? `${says}.` : '' }
      const all = sentences(text), kept = all.map((one) => (one.endsWith('?') && isOffer(one) ? before(one) : one)).filter(Boolean).join(' ')
      return { text: kept || ((mine.length && !lies) || (all.length && !turn.words && turn.left && isQuestion(turn.left)) ? SAID.noAnswer[talk.tongue] : '') }
    }
    if (!mayAsk) return { text: left || (mine.length ? SAID.noAnswer[talk.tongue] : '') }
    const putTo = (agent: ChiefAgent, words: string, more: Partial<NonNullable<Stands['offer']>> = {}): Awaited<ReturnType<AsksBack['offerOf']>> => {
      const asks = offerSaid(talk.nameOf(agent.id), words, talk.tongue, words.endsWith('?') || (!more.isChiefs && isQuestion(words))), first = few(left, { sentences: 2, letters: MOST_LETTERS - asks.length, clip: MOST_LETTERS - asks.length }), room = first.length + asks.length < MOST_LETTERS + 10
      return { text: [room && first, asks].filter(Boolean).join(' '), asks, offer: { agent: agent.id, words, isSaid: true, answered: agent.answered, ...(turn.acting && asked && !isIdea(asked) && !asked.how && asked.agent === agent.id && { decision: asked.id }), ...more } }
    }
    const toNobody = (): { text: string } => {
      turn.code.push('it would ask an agent that has nothing to do with what was just spoken of: nobody is asked')
      return { text: left || SAID.noAnswer[talk.tongue] }
    }
    if (mark !== undefined) {
      const same = (one: string): boolean => mark !== 'broken' && plain(one) === plain(mark.to), to = agents.filter((agent) => same(talk.nameOf(agent.id)) || same(agent.name))
      if (mark !== 'broken' && to.length === 1 && isBesideIt(turn, to[0]!) && content(mark.words).every((word) => content(turn.heard).includes(word))) return toNobody()
      if (mark !== 'broken' && to.length === 1) return putTo(to[0]!, mark.words.replace(/^\p{Ll}/u, (first) => first.toUpperCase()), { isChiefs: true })
      turn.code.push('it offers something in a mark that is not whole, or to no agent there is: nothing is held for a yes, and they are asked')
      return { text: [left, SAID.whom[talk.tongue]].filter(Boolean).join(' ') }
    }
    if (!mine.length) return { text }
    turn.code.push('it asked in words alone whether to tell an agent: that is not said, and no yes can be to it')
    const question = mine.at(-1)!, whom = agents.filter(({ id }) => passesOn(question, talk.nameOf(id))), its = whom.length ? whom : namedIn(agents, question), to = its.length === 1 ? its[0] : undefined
    if (to && isQuestion(turn.heard) && isLoose(question) && isBesideIt(turn, to)) return toNobody()
    // They only thought aloud about what they were asked, and its reader found no answer in it: that is no message to anybody, and nobody asks them for one.
    if (asked && turn.read?.of === turn.heard && turn.read.is === 'else' && !turn.isFound && !isQuestion(turn.heard) && shares(turn.heard, wordsOf(asked))) return { text: left }
    // "Shall I pass that on to Docs?": what they said themselves is what goes, and they hear it whole.
    // Of what they said to another in the same breath it gets nothing: only what they asked last beside it is for it.
    const asked_ = turn.sent.length ? sentences(turn.left ?? '').findLast((one) => one.endsWith('?')) : undefined
    const own = to && isLoose(question) ? (turn.sent.length ? (asked_ !== undefined && !isOrder(asked_) ? asked_ : undefined) : ownWords(turn.heard)) : undefined
    if (to && own !== undefined && own.length <= MOST_WHOLE) return putTo(to, remindedOf(own, talk.nameOf(to.id)) ?? own)
    // What an agent asks is told by code, with its name.
    const about = mentioned(agents, turn.heard).map(({ agent }) => agent), of = new Map((about.length ? about : namedIn(agents, text).filter(({ id }) => id !== to?.id)).map((agent) => [agent.id, agent]))
    const waits = (await Promise.all([...of.values()].map(async (agent) => ({ agent, asks: await asksNow(agent, talk.reader) })))).flatMap(({ agent, asks }) => (asks === undefined ? [] : [{ agent, asks }]))
    if (waits.length === 1 && !talk.decisions.open().some((d) => d.agent === waits[0]!.agent.id)) {
      const { agent, asks: asked_ } = waits[0]!, words = yesTo(question, asked_, talk.tongue), asks = asksSaid(talk.nameOf(agent.id), tongueOf(asked_) === talk.tongue || question.includes(asked_) ? asked_ : question, talk.tongue)
      if (words !== undefined) return { text: asks, asks, quote: { agent: agent.id, words } }
    }
    if (!left && asked && !isIdea(asked) && onlyNames(turn.heard, agents)) return { text: asked.spoken, asks: asked.spoken }
    return { text: left || (to ? whatSaid(talk.nameOf(to.id), talk.tongue) : SAID.whom[talk.tongue]) }
  }
  /** That nobody has said it, and an offer to ask the agent that may know, when there is one. */
  const unseen = (heard: string, words: string = SAID.unseen[talk.tongue], turn?: Answering): { text: string; offer?: Stands['offer'] } => {
    if (asksOwnMind(heard)) return { text: SAID.notToldMe[talk.tongue] }
    const who = talk.brief.near(heard)
    return who && !(turn && isBesideIt(turn, who)) ? { text: `${words} ${askSaid(talk.nameOf(who.id), talk.tongue)}`, offer: { agent: who.id, words: heard } } : { text: words }
  }

  /** A question in at most ten words of theirs, from the model when code has none in their language. Undefined: neither has. */
  const askShort = async (turn: Answering, d: Decision, title: string, what: string): Promise<string | undefined> => {
    const asking = `They were just asked: "${d.spoken}" They said: "${turn.heard}" ${what} At most ten words. Call no tool. Write it ${inSay(talk.tongue)}`
    const step = talk.trace({ kind: 'talk', title, from: [turn.step], prompt: 'talk', in: asking, decision: d.id })
    try {
      const { said = '', run } = talk.hearRun(undefined, (await talk.session.ask(asking, { timeoutMs: talk.limits.quick, signal: turn.signal, begins: heardFirst(talk.tongue, undefined, 'write only the question') })).run)
      const question = questionsIn(sayable(talk.feelings.words(said)))
      const fits = question !== '' && question.length <= 2 * BACK_LETTERS && !wrongTongue(question, talk.tongue)
      talk.trace({ id: step, ...(run && { runs: [run], ms: run.ms }), code: [fits ? 'one short question: it is said' : 'no short question in their language: code says it'] })
      if (fits) talk.askedShort = { of: d.id, said: question }
      return fits ? question : undefined
    } catch (error) {
      if (!(error instanceof SessionFailed)) throw error
      talk.trace({ id: step, ...(error.run && { runs: [error.run] }), code: ['the model did not answer at once: code says it'] })
      if (error.kind === 'cancelled' || error.kind === 'closed') throw error
      return undefined
    }
  }
  /** Says one option back, short and in their language, as a question that their next yes answers. [isHeard]: as what they most
   *  likely said. */
  const backOf = (d: Decision, option: string): string => saidBackTo(option, { topic: talk.topics.of(talk.asWritten(d), talk.tongue) ?? d.topic, who: talk.nameOf(d.agent) }, talk.tongue)
  const askTheirs = (turn: Answering, d: Decision, option: number): Promise<void> | undefined => {
    if (isIdea(d) || isYesOrNo(turn.heard) || (!putsOff(turn.heard, talk.now()) && !anyBut(turn.heard, d.options[option]) && saysAll(d.options[option]!, taken(saidTo(talk.reader.agents(), turn.heard).rest), `${d.spoken} ${d.question} ${talk.nameOf(d.agent)}`, [], d.options.filter((_, at) => at !== option)))) return undefined
    turn.code.push('they said more than that option: it is their own words that are read back')
    return lastingIn(d, option, talk.namesIn(turn.heard)) === undefined ? askWhether(turn, d, false) : askSecond(turn, { key: keyOf([d.agent], turn.heard, d.id), agents: [d.agent], words: turn.heard, decision: d.id })
  }
  const sayBack = async (turn: Answering, d: Decision, choice: Choice, isHeard = false): Promise<void> => {
    const theirs = isAllDoubted(turn.heard, turn.unsure) ? askTheirs(turn, d, choice.option) : undefined
    if (theirs) return theirs
    // "Do you mean yes?", to "the doubles are enough": a yes to that is to all of it.
    const whole = choice.option !== leaving(d) ? askWhole(turn, d) : undefined
    if (whole) return whole
    // They said that it is not needed: it is not offered to them again.
    if (talk.lean.has(d.id) && choice.option !== leaving(d)) return askNeeded(turn, d)
    const more = await talk.delivery.whole(turn, { decision: d.id, option: choice.option })
    if (more) return askSecond(turn, more)
    const option = d.options[choice.option]
    const say = (of: string): string => (!isIdea(d) ? talk.backOf(d, of) : isHeard ? heardSaid(of, talk.tongue) : backSaid(of, talk.tongue))
    const text = tongueOf(option) === talk.tongue && bareOption(option).length <= BACK_LETTERS ? say(option)
      : await askShort(turn, d, 'Saying it back, short and in their language', `They most likely mean this choice: "${option}" Say only that choice back to them as one yes-or-no question, such as ${talk.tongue === 'vi' ? '"Phần mở đầu lên trước, đúng không?"' : '"The primer up front, yes?"'}`)
    talk.trace({ id: turn.step, code: turn.code })
    // The model may have said the other one: a yes is to what they heard.
    const near = (of: string): number => { const known = new Set(content(of)); return content(text ?? '').filter((word) => known.has(word)).length }
    const isIt = text !== undefined && d.options.every((other, index) => index === choice.option || near(other) < Math.max(1, near(option)))
    await talk.finish(turn, isIt ? (isIdea(d) || text.includes(`${talk.nameOf(d.agent)}`) ? text : toWhomSaid(text, talk.nameOf(d.agent), talk.tongue)) : say(bareOption(option).split(/[:;,]/)[0]), { asks: d.id, put: { of: d.id, option: choice.option, how: choice.how ?? 'back' } })
  }
  const askUnread = async (turn: Answering, d: Decision, goes: number | 'own' | 'over', is: number | Way, to?: string): Promise<void> => {
    // Whom they named stays in the question: they had said Shop, and were offered Timer again.
    if (to !== undefined) return talk.finish(turn, giveSaid(talk.nameOf(to), talk.tongue), { asks: d.id, heardBySession: true, put: { of: d.id, option: d.yes ?? 0, how: 'back', to } })
    if (is === 'over' || goes === 'over') return askNeeded(turn, d)
    if (is === 'later') return talk.finish(turn, SAID.wait[talk.tongue], { later: d.id, asks: d.id, heardBySession: true })
    // It is sure of none, and thinks of that one as well.
    if (is === goes && typeof goes === 'number') return sayBack(turn, d, { option: goes, sure: false })
    const isTheirs = d.options.every((one) => tongueOf(one) === talk.tongue), both = typeof is !== 'number' || !isTheirs ? undefined : d.options.length === 2 ? bothSaid(d.options, talk.tongue) : d.options.map(bareOption).join().length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined
    return both ? talk.finish(turn, both, { asks: d.id, isBack: true, heardBySession: true }) : askWhether(turn, d)
  }
  const sayNotIn = (turn: Answering, d?: Decision): Promise<void> => {
    turn.code.push('what they said is not in what was put to them: they are asked for all of it, and no yes sends anything')
    return talk.finish(turn, SAID.notIn[talk.tongue], { ...(d && !isIdea(d) && { asks: d.id }) })
  }
  const beginsWith = (option: string): string => plain(bareOption(option)).split(' ')[0]!
  /** The one option that begins as [act] does, where [act] says nothing that [d] does not: "pay them" is "Pay the two open bills." */
  const meantOf = (d: Decision, act: string): number | undefined => {
    if (saysNot(act) || limitsIt(act) || !(isUnnamed(act) || within(act, wordsOf(d)))) return undefined
    const all = d.options.flatMap((option, index) => (beginsWith(option) === beginsWith(act) ? [index] : []))
    return all.length === 1 ? all[0] : undefined
  }
  /** [text], what the model asks them back of their answer to [d]: their yes to it sends just that. Where it cannot go as it is, or leaves out what they said beside
   *  their yes, their own words are said back. Undefined: it asks for something else. */
  const askOwn = (turn: Answering, d: Decision, text: string): Promise<void> | undefined => {
    const question = questionsIn(text), isLimited = turn.unclear !== undefined && limitsIt(turn.heard)
    const isOwn = sentences(question).length === 1 && !hasAll(turn.before, question) && !hasAll(d.spoken, question) && !isItsQuestion(d, question) && !putIn(d, question) && !offersToAsk(question) && takesYes(question) && shares(question, `${turn.heard} ${wordsOf(d)}`)
    // What Chief says beside it is no message, and "did you mean Walnut should pay them?" is the question that waits: Walnut had got that whole sentence (2027-01-01).
    const names = [d.agent, ...talk.reader.agents().map(({ id }) => id).filter((id) => id !== d.agent)].map(talk.nameOf), its = sentences(question).length === 1 && !asksEither(question) ? askedIn(question, names, d.options.map(beginsWith), talk.tongue) : undefined
    // "Did you mean Walnut, who asked?", behind a yes for somebody else: that yes is to what Walnut asks.
    const isWho = its !== undefined && isRemark(its.act, names.slice(0, 1)) && !isRemark(its.act, names.slice(1)) && plain(its.act).startsWith(plain(names[0]!)) && isYes(yesOrNoIn(turn.heard) ?? '')
    const isToOther = its?.to !== undefined && its.to !== names[0], option = isLimited || !its || isToOther ? undefined : meantOf(d, its.act) ?? (isWho ? d.yes : undefined)
    if (option !== undefined) {
      turn.code.push(`it asks in its own words whether they mean "${d.options[option]}": that is said back by its name`)
      return sayBack(turn, d, { option, sure: false }, true)
    }
    if (!isOwn && !isLimited) return undefined
    const own = isOwn && !isToOther ? asTold(its ? `${its.act}?` : question, talk.tongue) : undefined, words = own !== undefined && isRemark(own, names) ? undefined : own
    if (words === undefined && !isLimited && (isToOther || isRemark(question, names))) {
      turn.code.push('it asks about another one, or beside a remark, and no agent is told that: the question is put again')
      return askWhether(turn, d, true)
    }
    turn.code.push(words === undefined ? 'what they said is said back in their own words: a yes sends that' : 'it asks them back in its own words: a yes sends just that')
    return talk.finish(turn, words === undefined ? tellSaid(talk.whoHas(d.id), turn.heard, talk.tongue) : text, { offer: { agent: d.agent, words: words ?? turn.heard, decision: d.id, ...(words !== undefined && { isChiefs: true as const }) }, heardBySession: true })
  }
  /** Their yes was to a question that does not hold what would go: it is asked with that in it. */
  const askHeld = (turn: Answering, { agents, words, decision }: { agents: string[]; words: string; decision?: string }, d?: Decision): Promise<void> => {
    turn.code.push('what would go was not in the question they said yes to: nothing goes, and it is asked with that in it')
    if (d && !words) return talk.finish(turn, d.spoken, { asks: d.id })
    return agents.length === 1 ? talk.finish(turn, tellSaid(decision ? talk.whoHas(decision) : talk.nameOf(agents[0]!), words, talk.tongue), { offer: { agent: agents[0]!, words, ...(decision && { decision }) } })
      : talk.finish(turn, crowdSaid(agents.length, words, talk.tongue), { crowd: { agents, message: words, words } })
  }
  const askWhole = (turn: Answering, d?: Decision): Promise<void> | undefined => {
    const said = turn.whole ?? turn.heard
    if (turn.second === undefined || agrees_(said) || !saysMore(said) || afterYes(said) !== said || isAllDoubted(said, turn.unsure)) return undefined
    // "Friday.", to "should I tell Ledger: on Friday?": it may be Chief's own voice, heard again, and is no yes. The same long question once more was no talk.
    const goes = goesOf(turn)
    if (goes && yesInItsWords(`Yes, ${said}`, goes, turn.second.agents.map(talk.nameOf))) {
      turn.code.push('they say what would go, and no yes: it is asked in short, and nothing goes by that')
      return talk.finish(turn, goesSaid(goes, talk.tongue), { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(d && { asks: d.id }), isAgain: true, heardBySession: true })
    }
    return (async () => {
      if (await talk.saysYesTo(turn)) {
        turn.code.push('they say yes to what was read back, and a part of it: the same is asked once more, and nothing goes by that')
        return talk.finish(turn, turn.before, { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(d && { asks: d.id }), isAgain: true, heardBySession: true })
      }
      return sayNotIn(turn, d)
    })()
  }

  /** What cannot be taken back, read back whole with whom it goes to. Their yes to that sends it. */
  /** "The brass bell for seven, the small bell": read back with the option before their words, and "The small bell" alone had gone (2027-01-02). */
  const shownBeside = (back: string, option: string, words: string): string | undefined => {
    const said = words.trim().replace(/[\s.!…]+$/u, ''), both = `${bareOption(option)}, ${said.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())}`
    return !isYesOrNo(option) && !hasAll(said, bareOption(option)) && back.toLowerCase().includes(both.toLowerCase()) ? both : undefined
  }
  /** Whatever is read back, and whoever makes it: nothing in it calls another agent by name (eachOwn.ts ownWordsFor). What waited behind a yes had gone round that (2027-01-02). */
  const secondOf: AsksBack['secondOf'] = (turn, second) => {
    const words = second.decision !== undefined && second.option !== undefined ? second.words : ownWordsFor(talk.reader.agents(), second.words, second.agents)
    if (words === undefined) return { text: whatToDoSaid(namesSaid(second.agents.map(talk.nameOf), talk.tongue), talk.tongue), stands: {} }
    return readsBack(turn, words === second.words ? second : { ...second, words, key: keyOf(second.agents, words, second.decision) })
  }
  const readsBack: AsksBack['secondOf'] = (turn, { key: key__, agents, words: theirs, decision, option: option_, to, blind, instead, isHeld }) => {
    const picked = decision === undefined || option_ === undefined ? undefined : talk.decisions.get(decision)?.options[option_], words__ = picked !== undefined && isMisheard(picked, theirs) ? bareOption(picked) : theirs
    // Their "Yes." was English, and what goes is not: one question is in one language, and that is the one of what goes.
    if (decision === undefined && wrongTongue(words__, 'en')) talk.tongue = 'vi'
    const d = decision === undefined ? undefined : talk.decisions.get(decision), who = namesSaid(agents.map(talk.nameOf), talk.tongue)
    // "Not all of them." names nothing that stays: a yes to that would have the agent choose (someStay.ts).
    const of = d ? `${d.question} ${d.spoken} ${d.options.join(' ')}` : words__, { words: words_, isOpen } = d && isIdea(d) ? { words: words__, isOpen: false } : namedOnly(words__, of, d?.options), key_ = words_ === words__ ? key__ : keyOf(agents, words_, decision)
    if (isOpen) return { text: whatStays(of, talk.tongue), stands: { ...(d && { asks: d.id }), ...(agents.length === 1 ? { offer: { agent: agents[0]!, words: words__, ...(d && { decision: d.id }), ...(instead !== undefined && { instead }) } } : { crowd: { agents, message: words__, words: words__ } }) } }
    const isVi = talk.tongue === 'vi', idea = d && isIdea(d) ? d : undefined
    // Given to another, it is asked with that one's name in it.
    const asksIt = d && (questionsIn(d.spoken) || d.question).replaceAll(talk.nameOf(d.agent), idea ? who : talk.nameOf(d.agent))
    const one = (heard: string, option?: number): string => wholeSaid(who, { ...(d && !idea && { d }), ...(option !== undefined && { option }), heard }, talk.tongue)
    // Another one gets what the first told of the money with the order (second.ts insteadOf): both are said.
    const read = (heard: string, option?: number): string => { const all = instead === undefined ? [] : sentences(heard), order = all.pop(); return order === undefined || !all.length ? one(heard, option) : `${all.map((each) => each.trim()).join(' ')} ${one(order.trim(), option)}` }
    // Of an idea they hear once more what it asks, as what they said to it goes with it anyway.
    const quote = turn.stands.quote, isEach = agents.length > 1 && !d && Boolean(splitFor(talk.reader.agents(), words_, agents)), whole_ = idea ? sureSaid(asksIt!, talk.tongue) : isEach ? eachSaid(words_, talk.tongue) : quote && agents.length === 1 && agents[0] === quote.agent && words_ === yesWords(quote.words, talk.tongue) ? yesSaid(who, quote.words, talk.tongue) : read(words_, option_)
    // One short sentence, with what cannot be taken back in it: nobody listens to a page of it, and what goes are their own words.
    const isLong = (text: string): boolean => !isHeardWhole(text), said__ = d && option_ !== undefined ? bareOption(d.options[option_]!) : words_
    const act = isLong(whole_) ? sentences(said__).find((one) => lastingOf(one) !== undefined) ?? sentences(said__)[0] ?? said__ : undefined
    const back = act === undefined ? whole_ : asksIt && !isLong(asksIt) && lastingOf(asksIt) !== undefined ? sureSaid(asksIt, talk.tongue) : wholeSaid(who, { heard: act.split(' ').reduce((some, word) => (`${some} ${word}`.length > MOST_ACT ? some : `${some} ${word}`)) }, talk.tongue)
    // What goes is what was read back. An option says nothing of what stands beside it: "delete the ones from May" had gone as "Yes".
    const isMore = option_ !== undefined && !idea && act === undefined && read(isVi ? 'Có' : 'Yes', option_) !== back, option = isMore ? undefined : idea ? option_ ?? idea.yes ?? 0 : option_
    const text = blind ? blindSaid(namesSaid(blind.who.map(talk.nameOf), talk.tongue), who, !blind.isAll ? undefined : option === undefined ? words_ : bareOption(d!.options[option]!), back, talk.tongue) : isHeld ? back.replace(/^Should I ask/u, 'Should I still ask').replace(/^Bảo/u, 'Vẫn bảo') : back
    // "No, then let it wait" is read back as "wait with it, then let it wait": that goes, without its no.
    const words = isMore && !isYes(yesOrNoIn(words_) ?? '') && !hasAll(text, words_) && hasAll(text, behindAnswer(words_)) ? behindAnswer(words_) : shownBeside(back, isMore ? d!.options[option_!]! : '', words_) ?? words_, key = isMore ? keyOf(agents, words, decision) : key_
    // What Chief took for them stays as it is until then (talk/tooks.ts).
    const isTook = d?.how === 'auto', asks = isTook ? turn.asked : d ?? turn.asked
    const stands: Stands = isTook ? { took: [d.id], redo: { id: d.id, ...(option !== undefined ? { option } : { words }) } } : d && option !== undefined ? { put: { of: d.id, option, how: 'back', ...(to !== undefined && { to }) } } : agents.length === 1 || d ? { offer: { agent: (d && !isIdea(d) ? d.agent : undefined) ?? agents[0]!, words, ...(d && { decision: d.id }), ...(instead !== undefined && { instead }), ...(turn.isChiefs && { isChiefs: true as const }) } } : { crowd: { agents, message: words, words } }
    if (turn.currentFact && stands.offer) stands.offer.fact = turn.stands.offer?.fact
    // With a limit of theirs it may not be so.
    const comes = d?.comes && option === d.comes.option && !isMore && !wrongTongue(d.comes.said, talk.tongue) && text.length + d.comes.said.length < MOST_WHOLE ? d.comes.said : undefined
    const all: Stands = { ...stands, second: { key, agents, ...(comes && { comes }), at: (decision !== undefined && turn.second?.key.startsWith(`${decision}|`) ? turn.second.at : undefined) ?? (decision === undefined || turn.table === decision ? turn.tableAt : turn.putAt?.(decision)) ?? turn.from }, ...(asks && { asks: asks.id }) }
    return { text, stands: all }
  }
  const matterOf_ = (d: Decision): string => `${d.question} ${d.spoken} ${d.options.join(' ')}`
  /** To [d]'s own agent, or for one that is to do it instead, and has not got it: [d] is over once it has. What was read back for another, and went there, had come again at the next yes, and gone twice (2027-01-01). */
  const isToIts = (stands: NonNullable<Exchange['stands']>, d: Decision): boolean => { if (stands.offer?.instead === d.id) return true; const to = stands.second?.agents ?? (stands.offer ? [stands.offer.agent] : stands.crowd?.agents); return to === undefined || to.includes(d.agent) || d.also?.some(({ agent }) => to.includes(agent)) === true }
  /** "Should I tell Otter: Ben has to see them first?" has none of what was asked in it: "Delete them." behind it deleted them all, and Ben had gone unheard (2027-01-01). */
  const hasIts = ({ second }: NonNullable<Exchange['stands']>, d: Decision): boolean => { const words = second?.key.split('|').at(-1); return !words || d.yes === undefined || isLedByAnswer(words) || within(d.options[d.yes]!, words) }
  const isReadBack = ({ stands, said }: Exchange, d: Decision): boolean => stands !== undefined && !asksWhatStays(said) && isToIts(stands, d) && ((stands.asks === d.id || stands.put?.of === d.id || stands.offer?.decision === d.id) && (stands.second ?? stands.offer ?? stands.crowd) !== undefined || (stands.put?.of === d.id && stands.put.how !== 'view'))
  /** Where [d] was first put to them: what they said before that is none of it, and neither is what it was put behind. An order for another agent, minutes before, had counted as a limit (2027-01-01). */
  const askedAt = (d: Decision): number => {
    const at = talk.past.findIndex(({ stands, table }) => table === d.id || stands?.asks === d.id || stands?.put?.of === d.id || stands?.offer?.decision === d.id)
    return at >= 0 ? at : talk.past.findLastIndex((one) => one.t < d.t)
  }
  /** "Keep the wedding photos.", to "Delete the 5 old recipes?": it has a word of the photos, and none of the recipes. */
  const isNearer = (heard: string, d: Decision, other: Decision | undefined): boolean => shares(heard, `${d.question} ${d.spoken}`) && !(other && !isIdea(other) && shares(heard, `${other.question} ${other.spoken}`))
  /** Said while another question was open, it is to that one, but where it names who asks [d], "Lamp should keep the boat pictures.", or the things it is about. */
  const isOfIts = ({ table, heard }: Exchange, d: Decision): boolean => table === undefined || table === d.id || isNearer(heard, d, talk.decisions.get(table)) || mentioned(talk.reader.agents(), heard).some(({ agent, score }) => score >= NAMED && agent.id === d.agent)
  /** Chief asked them for the whole of it there. */
  const asksWhole = ({ said }: Exchange, d: Decision): boolean => [askWhatSaid(talk.nameOf(d.agent), talk.tongue), SAID.shorter[talk.tongue]].some((one) => plain(said.replace(/\[\w+\] ?/gu, '')) === plain(one.replace(/\[\w+\] ?/gu, '')))
  /** What the judge was asked about, and what of it is surely of something else than what was asked (touchesIt.ts). */
  const judged = new WeakSet<Exchange>(), bearsNot = new WeakSet<Exchange>()
  /** What they said of [d] since it was asked, the newest first, until Chief asked them for the whole of it: what they say to that is all of it. */
  const saidOf = (d: Decision): Exchange[] => {
    const at_ = askedAt(d), past = talk.past.slice(at_ >= 0 && isReadBack(talk.past[at_]!, d) ? at_ : at_ + 1).reverse().filter((one) => talk.now() - Date.parse(one.t) <= TABLE_MS && !bearsNot.has(one)), at = past.findIndex((one) => asksWhole(one, d))
    return at < 0 ? past : past.slice(0, at)
  }
  /** "Tell the one with the food to use the short title.": for whomever that is, it is not for the one that asks. "Tell them to keep Dana's" is. */
  const isToAnother = (heard: string, d: Decision): boolean => {
    const own = plain(heard).replace(/^(?:(?:please|and|but|then|ok|okay|yes|no|so|rồi|và) )+/u, ''), named = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED)
    // "Only the ones Lamp wrote." names one, and tells it nothing. "Lamp, use only the first two." is said to it.
    const isTold = isPassedOn(own) || /^hỏi /u.test(own) || named.some((one) => own.startsWith(`${plain(one.heard)} `) && !own.startsWith(`${plain(one.heard)} s `))
    return isTold && (named.length ? !named.some(({ agent }) => agent.id === d.agent) : !/^(?:tell|ask|have|let|bảo|nói|nhắn|kêu) (?:it|them|him|her|that one|nó|tụi nó|họ)(?= |$)/u.test(own))
  }
  /** Whether [one] changes how [d] is to be. An order that went to another is none of it. "Shouldn't Dana's stay?" went to its own agent as a question, and all forty were gone (2027-01-01).
   *  "What about the other one?" only asks: behind it "The cloth pouch, then." got "What should I ask Shop?". */
  const changes = (one: Exchange, d: Decision, before: Exchange | undefined): boolean => one.heard !== '' && isOfIts(one, d) && pointsAt(one.heard) === undefined && whoLooked(one.heard) === undefined && !one.sent?.some(({ ok, agent }) => ok && agent !== d.agent && agent !== talk.nameOf(d.agent)) && !isToAnother(one.heard, d) && narrows(one.heard, matterOf_(d), before !== undefined && isReadBack(before, d))
  const heldOf: AsksBack['heldOf'] = (d) => {
    const all = saidOf(d)
    for (const [at, one] of all.entries()) {
      if (isReadBack(one, d)) {
        const since = all.slice(0, at).filter(({ heard }) => heard !== '')
        return (since.length > 0 && isNo(since.at(-1)!.heard)) || since.some(({ heard }) => isNo(heard) && isYesOrNo(heard)) ? undefined : one
      }
      // They want it otherwise since, or all of it.
      if (wantsAll(one.heard) || whoLooked(one.heard) !== undefined || changes(one, d, all[at + 1])) return undefined
    }
    return undefined
  }
  /** [words] say nothing that [held] does not have: "do it", and the option itself. "All of them" is more. */
  const addsNothing = (words: string, d: Decision, held?: Pick<Exchange, 'said'>): boolean => {
    const its = new Set(content(`${held?.said ?? ''} ${d.question} ${d.spoken} ${d.options.join(' ')}`)), ALL = /(?:^| )(?:all|every|everything|both|tất cả|hết)(?= |$)/u
    return content(words).every((word) => its.has(word)) && (!ALL.test(plain(words)) || ALL.test(plain(held?.said ?? '')))
  }
  /** They said since [d] was asked how it is to be, and neither [held] nor [words] has it: "No, June.", "Can we only take the ones from May?". */
  const leftOut = (d: Decision, held: Exchange | undefined, words: string): boolean => {
    const all = saidOf(d)
    for (const [at, one] of all.entries()) {
      if (wantsAll(one.heard)) return false
      if (changes(one, d, all[at + 1])) {
        // "The May ones.": may is no word of content to code.
        const its = ` ${plain(held?.said ?? words)} `
        if (!addsNothing(one.heard, d, { said: held?.said ?? words })) return true
        // "Can you keep the last one?": keep is a word of the other option, and the whole had gone. What they have now tells.
        const now = madeOf(d)
        return (now !== undefined && plain(now) !== plain(held?.stands?.offer?.words ?? words) && !plain(one.heard).split(' ').every((word) => its.includes(` ${word} `))) || (!content(one.heard).length && !plain(one.heard).split(' ').every((word) => /^(?:yes|no|but|only|just|the|and|i|we|it|of|please|not)$/u.test(word) || its.includes(` ${word} `)))
      }
    }
    return false
  }
  /** All they said of [d] since it was asked, as one: a limit takes the place of the one before it. Undefined where that is not clear: "Can it go on Monday?". */
  const madeOf = (d: Decision): string | undefined => {
    const yes = talk.tongue === 'vi' ? 'Có' : 'Yes', all = saidOf(d)
    // They have heard that their no stands, or were asked once more behind it, and say yes: it is put to them as it was before that no.
    const isAgain = STANDS.test(talk.past.at(-1)?.said ?? '')
    let now: string | undefined, isClear = true, last: string | undefined, isPutOn = false
    for (let at = all.length - 1; at >= 0; at--) {
      const one = all[at]!, isBack = all[at + 1] !== undefined && isReadBack(all[at + 1]!, d)
      if (wantsAll(one.heard) || (isNo(one.heard) && isYesOrNo(one.heard))) { last = now ?? last; now = undefined; isPutOn = one.said.includes('?') }
      else if (changes(one, d, all[at + 1])) {
        now = limitNow(now ?? yes, one.heard, matterOf_(d), isBack)
        // They asked something, and what they say behind that is how it is to be.
        isClear = now !== undefined
      }
      if (isReadBack(one, d)) { now = one.stands?.offer?.words ?? (one.stands?.put && changes(one, d, all[at + 1]) ? now : undefined); isClear = true }
    }
    return isClear ? now ?? (isAgain || isPutOn ? last : undefined) : undefined
  }
  /** "Shouldn't the newest stay?" is in "keep the newest". */
  const isIn = (one: string, words: string): boolean => { const has = new Set(content(words)), its = content(one).filter((word) => !/^(?:stay|keep|remain|leav|shoul|coul|woul|isn$|aren$|giữ|chừa)/u.test(word)); return within(one, words) || (its.length > 0 && its.every((word) => has.has(word))) }
  const asLimited: AsksBack['asLimited'] = (turn, d, words) => {
    // What no rule knows for a limit is in none of [words]: "Sam is still using the boat pictures." "Yes, but keep the wedding ones."
    const more = sinceWhole(d).map((one) => (isLoose(one, d) ? saidWith(d, [one], true) : undefined)).filter((one): one is string => one !== undefined && !isIn(one, words)), all = more.length ? withLimit(words, lowered(more.join(', '))) : words
    if (more.length && isTooLong(d, all)) return askAll(turn, d)
    const { text, stands } = secondOf(turn, { key: keyOf([d.agent], all, d.id), agents: [d.agent], words: all, decision: d.id })
    return talk.finish(turn, text, { ...stands, heardBySession: true })
  }
  const lostIn: AsksBack['lostIn'] = (turn, mark) => {
    if (!isYes(turn.heard) || !isYesOrNo(turn.heard) || turn.sent.length > 0) return undefined
    const d = talk.decisions.open().find((one) => !isIdea(one) && plain(talk.nameOf(one.agent)) === plain(mark.to) && shares(mark.words, matterOf_(one))), now = d && madeOf(d), its = new Set(plain(mark.words).split(' ')), act = plain(mark.words).replace(/^(?:(?:yes|ok|okay|please|just|then|now|go ahead and|go on and|có|ừ|cứ) )+(?=\p{L})/u, '').split(' ')[0]!
    // "Keep them all for now.", "List them.": a yes to that is none to what waits.
    if (!d || now === undefined || !d.options.some((one, n) => n !== leaving(d) && plain(one).replace(/^(?:yes|có|ừ) /u, '').startsWith(`${act} `)) || plain(now).split(' ').every((word) => FRAMED.test(word) || its.has(word))) return undefined
    return () => {
      turn.code.push('what the model would have it told leaves out how they want it: it is read back with that')
      return asLimited(turn, d, now)
    }
  }
  /** "Remove the 12 old drafts from the page?" and "Take down the posters?" can be put back, and are no delete for the rule of what cannot. What they want kept is lost by a yes to them all the same. */
  const TAKES_AWAY = /(?:^| )(?:take|pull) (?:\S+ ){0,6}?(?:down|off|away|out)(?= |$)|(?:^| )(?:get rid of|hạ|vứt)(?= |$)/u
  const SOME = /(?:^| )(?:\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|all|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mấy|những|các|hết)(?= |$)/u
  const takesAway = (d: Decision): boolean => d.yes !== undefined && (REMOVES.test(plain(matterOf_(d))) || TAKES_AWAY.test(plain(matterOf_(d))))
  /** What is to stay of [d], as it was said since it was put to them, and in the words of now. */
  const staysFor = (turn: Answering, d: Decision): string | undefined => {
    const now: Exchange = { t: new Date(talk.now()).toISOString(), heard: turn.whole ?? turn.heard, said: '' }
    return saidWith(d, [...heardSince(Math.max(fromOf(d), 0), d), now].filter((one) => !takesRest(one.heard)), true, true)
  }
  /** What was made with what stays has "the others can all go" in it again, and was made anew without end, until the process was gone (2027-01-02). */
  const hasStays = new WeakSet<Answering>()
  const answeredAhead: AsksBack['answeredAhead'] = (turn, d) => {
    const heard = turn.whole ?? turn.heard, its = plain(talk.nameOf(d.agent)), others = talk.reader.agents().map(({ name }) => name).filter((name) => plain(name) !== its)
    // Of a list, or of which one Chief had asked about, "not the button" says what they do not want to talk about.
    const { picks, rest, which, place, whose, several } = turn.stands
    if (!heard || turn.asked?.id === d.id || turn.sent.length || turn.second || turn.put || putsOwn(turn.stands) || [picks, rest, which, place, whose, several].some((one) => one !== undefined) || isIdea(d) || d.yes === undefined || !isOpen(d) || tongueOf(d.spoken) !== talk.tongue || isQuestion(heard) || isForOther(heard, others)) return undefined
    const { no } = d, limit = limitAhead(heard, d, talk.nameOf(d.agent))
    if (no !== undefined && keepsAll(heard, d)) return async () => {
      turn.code.push('they want all of it kept, and nobody had put that to them: it is the no to it')
      Object.assign(turn, { asked: d, table: d.id })
      await talk.delivery.choose(turn, no)
      await talk.finish(turn, '')
    }
    // "Yes, the coffee is in the kitchen." has words for somebody in the room behind it.
    return limit === undefined || besideYes(limit, talk.reader.agents(), d.spoken) ? undefined : async () => {
      const words = withLimit(d.options[d.yes!]!, lowered(limit))
      turn.code.push('they answer what nobody had put to them, with a limit: it is read back with that, and nothing goes')
      await askSecond(turn, { key: keyOf([d.agent], words, d.id), agents: [d.agent], words, decision: d.id })
    }
  }
  const withStays: AsksBack['withStays'] = (turn, goes, decision) => {
    const made = hasStays.has(turn) ? undefined : madeWithStays(turn, goes, decision)
    return made && (() => { hasStays.add(turn); return made() })
  }
  /** What was just said to stay, where that is of these [agents] or was told to nobody: "Delete the rest." behind "delete the drafts, but keep the map" had them asked what stays. It is read back, so a wrong one is heard. */
  const justKept = (agents: readonly string[]): string | undefined => {
    const late = talk.past.slice(-4).filter(({ t }) => talk.now() - Date.parse(t) < TABLE_MS).reverse()
    for (const { heard, sent } of late) {
      if (sent?.some(({ agent }) => !agents.some((id) => id === agent || talk.nameOf(id) === agent))) continue
      const own = agents.length === 1 ? onlyOf(talk.reader.agents(), heard, agents[0]!) ?? heard : heard
      if (isQuestion(own) || isNo(own) || takesRest(own) || !saysStays(own) || namedIn(talk.reader.agents(), heard).some(({ id }) => !agents.includes(id))) continue
      return /^.+?, .+$/u.test(own) ? own : `that, ${lowered(own.replace(/[\s.!…]+$/u, ''))}`
    }
    return undefined
  }
  const madeWithStays: AsksBack['withStays'] = (turn, { agents, words }, decision) => {
    const d = agents.length === 1 ? talk.decisions.open().find((one) => !isIdea(one) && one.agent === agents[0] && (decision === undefined || one.id === decision) && takesAway(one)) : undefined, isRest = takesRest(words) && !(d && takesRest(d.question))
    const has = d && (isRest || (decision === undefined && !mentioned(talk.reader.agents(), turn.whole ?? turn.heard).some(({ agent }) => agent.id === agents[0]) && (staysOf(words, matterOf_(d)) === 'part' || saysStays(words)))) ? staysFor(turn, d) : undefined
    if (d && has !== undefined) return () => {
      turn.code.push('something of what is deleted is to stay: that is read back with the delete itself, and is no order of its own')
      return asLimited(turn, d, withLimit(d.options[d.yes!]!, lowered(isRest ? `${words.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase()).replace(/[\s.!…]+$/u, '')}, ${lowered(has)}` : has)))
    }
    // "Clean up the rest of the page" takes nothing away.
    if (!isRest || asksWhatStays(turn.before) || (!d && !/(?:^| )(?:delete|remove|erase|wipe|trash|throw|get rid|xóa|xoá|gỡ|bỏ)(?= |$)/u.test(plain(words)))) return undefined
    const was = turn.stands.offer?.words ?? turn.stands.crowd?.message ?? justKept(agents), left = was === undefined || takesRest(was) ? undefined : /^.+?, (.+)$/u.exec(was.replace(/[\s.!…]+$/u, ''))?.[1]
    if (left !== undefined && !takesRest(`${words.replace(/[\s.!…]+$/u, '')}, ${left}`)) return () => {
      const all = withLimit(words, left), { text, stands } = secondOf(turn, { key: keyOf([...agents], all, decision), agents: [...agents], words: all, ...(decision !== undefined && { decision }) })
      return talk.finish(turn, text, { ...stands, heardBySession: true })
    }
    return () => {
      turn.code.push('the others are to be deleted, and nobody has said beside what: they are asked what stays')
      return talk.finish(turn, whatStays(`delete ${words}`, talk.tongue), { ...(d ? { asks: d.id } : agents.length === 1 ? { offer: { agent: agents[0]!, words } } : { crowd: { agents: [...agents], message: words, words } }), heardBySession: true })
    }
  }
  /** Their yes to it cannot be taken back. */
  const isFinal = (d: Decision): boolean => d.yes !== undefined && lastingIn(d, d.yes) !== undefined
  /** "Louder", "Lamp, use only the first two." and "The rest tomorrow." are of something else, and half a limit is none. So is "sorry, white", put to them for the one who got the last answer. */
  /** "Send Ben the ski ones first." is no word for an agent: none is called Ben. */
  const GIVES = /^(?:(?:please|and|but) )*(?:send|give|gửi|đưa) /u
  const saidWith = (d: Decision, past: Exchange[], isAll: boolean, isAway = false): string | undefined => {
    const others = othersThan(talk.reader.agents(), d), isFinal_ = isAway || isFinal(d) || (takesAway(d) && SOME.test(plain(d.question))), isLooked = (heard: string): boolean => looksFirst(heard, others, d.spoken) !== undefined, isOfIt = (heard: string): boolean => (isFinal_ && (hasToDo(heard, others) || (isLedByAnswer(heard) && !isNo(heard) && hangsOn(behindAnswer(heard), others, matterOf_(d))))) || isLooked(heard) || whoLooked(heard) !== undefined, limits = (heard: string): boolean => isFinal_ && (limitsByOther(heard, others, matterOf_(d)) || hasToDo(heard, others))
    // "Docs still needs the boat folder" has another's name, and is of what is asked: only an order to that one is not. And "Ask Docs first." is done once Docs was asked. What stays for it stays.
    const isTold = ({ heard }: Exchange): boolean => !keepsIts(heard, others, matterOf_(d)) && !isOfIt(heard) && (orderToOne(heard, others, matterOf_(d)) !== undefined || isNoWithAnother(heard, others, matterOf_(d)) || (isToAnother(heard, d) && (!GIVES.test(plain(heard)) || mentioned(others, heard).some(({ score }) => score >= NAMED)) && !limits(heard) && !saysOfOne(heard, others, matterOf_(d))))
    const isDone = ({ heard, sent }: Exchange): boolean => sent?.some(({ ok, agent }) => ok && others.some((one) => agent === one.id || agent === talk.nameOf(one.id))) === true && !saysWhatStays(heard, matterOf_(d))
    // With an order for another in it, what was put to them then is of that order, and the rest is of this.
    // "The wedding.", to "Which ones should stay?", keeps that, and "None." takes back that any does.
    const isToWhich = (one: Exchange): boolean => { const at = talk.past.indexOf(one), before = at < 0 ? talk.past.findLast(({ t }) => t < one.t) : talk.past[at - 1]; return before !== undefined && asksWhatStays(before.said) }
    const none = past.findLastIndex((one) => isToWhich(one) && keepsNone(one.heard)), named = (one: Exchange): string => (isToWhich(one) ? keptOf(one.heard, matterOf_(d), talk.tongue) : undefined) ?? one.heard
    // Their no to what Chief said that it keeps: then it is as they had said it themselves.
    const isTurnedDown = (one: Exchange): boolean => { const next = talk.past[talk.past.indexOf(one) + 1]; return next !== undefined && talk.past.includes(one) && isNo(next.heard) }
    const left = past.slice(none + 1).map((of) => ({ of, one: { ...of, heard: named(of) } })).map(({ of, one }) => { const heard = isOfIt(one.heard) ? one.heard : withoutOrders(one.heard, talk.reader.agents(), d); return { ...one, heard, of, isOpen: isLooked(one.heard), ...((heard !== one.heard || isOfIt(one.heard)) && { stands: undefined }) } })
    return standsWith(d, left.filter((one) => (one.stands === undefined || isToIts(one.stands, d) || (one.stands.asks !== undefined && isNearer(one.heard, d, talk.decisions.get(one.stands.asks)))) && isOfIts(one, d) && one.stands?.later === undefined && one.stands?.rest === undefined && !setsLoudness(one.heard) && !asksRest(one.said) && !isTold(one) && !isDone(one.of) && (needsNone(one.heard) || saysWhose(one.heard) || !isHalfLimit(behindAnswer(one.heard), talk.reader.agents().map(({ name }) => name)))).map((one) => ({ ...one, kept: isReadBack(one, d) || isTurnedDown(one.of) ? undefined : keptBy(one.said, d, talk.tongue), isAside: bearsNot.has(one.of) || isOfDay(one.heard, matterOf_(d)) || one.sent?.some(({ ok }) => ok) === true || ((isUnsure(one.heard) || isWait(one.heard)) && content(one.heard).length < 2 && !isOfSome(one.heard)) })), talk.tongue, isAll && isFinal_, limits)
  }
  /** Where it was last read back whole, by code. "Delete them?" of the model's is none: what they had just said is not in it. A no since then ends it. */
  const wholeAt = (d: Decision): number => { const at = talk.past.findLastIndex((one) => isReadBack(one, d) && hasIts(one.stands!, d) && (one.stands?.second ?? one.stands?.offer ?? one.stands?.crowd) !== undefined); return talk.past.slice(at + 1).some((one) => isNo(one.heard)) ? -1 : at }
  /** Where they were last asked for all of it, or [d] was put to them. Asked for it, they have to say it: a bare yes or a question of theirs leaves all as it was. */
  const fromOf = (d: Decision): number => {
    const all = talk.past.findLastIndex((one) => asksWhole(one, d)), hasSaid = talk.past.slice(all + 1).some((one) => !bearsNot.has(one) && (wantsAll(one.heard) || staysOf(one.heard, matterOf_(d)) !== undefined || saidWith(d, [one], true) !== undefined))
    return Math.max(askedAt(d), hasSaid ? all : -1)
  }
  /** All that was heard behind talk.past[at], and what Chief gave no answer to with it. What was said before there was a question is of no part of it. */
  const heardSince = (at: number, d: Decision): Exchange[] => { const last = talk.past[at]?.t ?? d.t, from = last > d.t ? last : d.t; return [...talk.past.slice(at + 1), ...talk.unanswered.filter(({ t }) => t > from)].sort((a, b) => (a.t < b.t ? -1 : 1)) }
  const stoodFor: AsksBack['stoodFor'] = (d) => {
    const at = fromOf(d)
    if (at < 0) return undefined
    // What Chief gave no answer to is there too: "Ben needs Christmas." was taken for half a sentence, and two yeses deleted all nine (2027-01-01). Behind the read-back, which has the rest, only what was said since brings it up once more.
    const since = heardSince(at, d), back = since.findLastIndex((one) => isReadBack(one, d) && hasIts(one.stands!, d))
    return back >= 0 && saidWith(d, since.slice(back + 1), true) === undefined && !since.slice(back + 1).some(({ heard }) => whoLooked(heard) !== undefined) ? undefined : saidWith(d, since, true)
  }
  /** What they said of [d] since it was last read back whole, whatever it is, but for what is surely of something else. */
  const sinceWhole = (d: Decision): Exchange[] => { const at = Math.max(fromOf(d), wholeAt(d)); return at < 0 ? [] : heardSince(at, d) }
  /** No rule knows it for a limit, or only by a word such as "needs": "The dog needs a walk." */
  const isLoose = (one: Exchange, d: Decision): boolean => saidWith(d, [one], true) !== undefined && (saidWith(d, [one], false) === undefined || (!shares(one.heard, matterOf_(d)) && !limitsIt(one.heard) && !limitsIt(`Yes, ${one.heard}`) && !isOrder(one.heard)))
  const sortsOut: AsksBack['sortsOut'] = async (turn, d) => {
    const news = sinceWhole(d).filter((one) => !judged.has(one) && isLoose(one, d) && !isOfDay(one.heard, matterOf_(d))).slice(-JUDGED)
    for (const one of news) judged.add(one)
    await Promise.all(news.map(async (one) => { if (await isOfElse(turn, d, one)) bearsNot.add(one) }))
  }
  /** "The neighbor is waiting for the pie.", to "delete the 12 recipes?": a judge had been sure that it is of something else, and all twelve went (2027-01-02). What they wait for themselves is their own day. */
  const WAITED_FOR = /^(?!(?:i|we|tôi|mình|tớ)(?: |$)).*(?:^| )(?:wait(?:s|ing)? (?:for|on)|needs?|wants?|uses?|using|chờ|đợi|cần|dùng|xài) (?!(?:me|you|us|him|her|it|that|this|to|mình|anh|em|chị|tôi|bạn|nó)(?: |$))\S/u
  const isOfElse = async (turn: Answering, d: Decision, { heard, said }: Pick<Exchange, 'heard' | 'said'>): Promise<boolean> => {
    if (sentences(heard).some((one) => WAITED_FOR.test(plain(one)))) return false
    if (await talk.touches?.({ question: questionsIn(d.spoken) || d.question, options: d.options, heard, said }, turn.signal).catch(() => undefined) !== false) return false
    turn.code.push(`"${heard}" is surely of something else than what is asked: it is left out`)
    return true
  }
  /** "Delete them, my knee still hurts.": the order alone, where the judge is sure that the rest is of something else. */
  const alone = new WeakMap<Answering, Promise<string | undefined>>()
  const withoutElse = (turn: Answering, d: Decision): Promise<string | undefined> => {
    if (!isFinal(d) || turn.second) return Promise.resolve(undefined)
    const had = alone.get(turn) ?? orderAlone(turn, d, turn.whole ?? turn.heard)
    alone.set(turn, had)
    return had
  }
  const orderAlone = async (turn: Answering, d: Decision, said: string): Promise<string | undefined> => {
    const option = d.options[d.yes!]!, behind = behindOrder(option, said), heard = (behind ?? (isLedByAnswer(said) && !isNo(said) ? afterYes(said) : '')).replace(/^[\s,.;!–-]+/u, ''), one: Exchange = { t: new Date(talk.now()).toISOString(), heard, said: '' }
    if (!heard || isOfDay(heard, matterOf_(d)) || !isLoose(one, d) || !await isOfElse(turn, d, one)) return undefined
    return behind === undefined ? (talk.tongue === 'vi' ? 'Ừ.' : 'Yes.') : option
  }
  const allOf = async (turn: Answering, d: Decision): Promise<string | undefined> => {
    await sortsOut(turn, d)
    // "The others can go." "Which ones should stay?" "The wedding ones.": with that the first is said.
    return saidWith(d, asksWhatStays(turn.before) ? sinceWhole(d).filter((one) => !takesRest(one.heard)) : sinceWhole(d), true)
  }
  /** And beside words of their own that say how it is to be: all of them, or what they say where they were asked for it whole, is all there is. */
  const besideThis = async (turn: Answering, d: Decision, said: string): Promise<string | undefined> => {
    const last = talk.past.at(-1)
    return wantsAll(said) || (asksWhatStays(turn.before) && keepsNone(said)) || (last && asksWhole(last, d)) ? undefined : await allOf(turn, d)
  }
  /** What goes is what they heard: with so much in it that it is not read back whole, they are asked for it shorter. */
  const isTooLong = (d: Decision, words: string): boolean => !isHeardWhole(wholeSaid(talk.nameOf(d.agent), { d, heard: words }, talk.tongue))
  const askAll = (turn: Answering, d: Decision): Promise<void> => {
    turn.code.push('with all they said it is too long to be read back whole: they are asked for it shorter, and what they say to that is all of it')
    return talk.finish(turn, SAID.shorter[talk.tongue], { asks: d.id })
  }
  const asBefore: AsksBack['asBefore'] = (turn, d, words) => {
    const held = heldOf(d)
    if (leftOut(d, held, words)) return () => {
      const now = madeOf(d)
      if (now !== undefined) {
        turn.code.push('they had said how it is to be, and that is not in it: it is read back with that')
        return asLimited(turn, d, now)
      }
      turn.code.push('they had said how it is to be, and that is not in it: nothing is sent, and they are asked for all of it')
      return talk.finish(turn, askWhatSaid(talk.nameOf(d.agent), talk.tongue), { asks: d.id })
    }
    // "Ben wanted a copy of the ski trip.", behind what was read back: the next yes had gone without it (2027-01-01).
    const order = held?.stands?.offer?.words ?? (d.yes === undefined ? undefined : d.options[d.yes])
    if (held && order !== undefined && saidWith(d, sinceWhole(d), true) !== undefined) return async () => {
      const since = await allOf(turn, d)
      if (turn.signal.aborted) return
      if (since === undefined || plain(order).includes(plain(since))) return talk.finish(turn, held.said, { ...held.stands, heardBySession: true })
      const words = withLimit(order, lowered(since))
      turn.code.push('they said more since it was read back: it is read back with that')
      return isTooLong(d, words) ? askAll(turn, d) : asLimited(turn, d, words)
    }
    // It comes again in those very words, and a yes is to just that: "do it" had lost "but only the ones from May", and all forty were gone.
    return held && (() => {
      turn.code.push('that was read back before, with more that they had said to it: it is put to them again as it was')
      return talk.finish(turn, held.said, { ...held.stands, heardBySession: true })
    })
  }
  /** [second], where they leave out what stands in the order that was read back to them: the one order that is left. 'unsure': nobody could write it. */
  const inOne = async (turn: Answering, second: Second): Promise<Second | 'unsure'> => {
    const { offer, crowd } = turn.stands, d = second.decision === undefined ? undefined : talk.decisions.get(second.decision), option = d && (turn.put?.option ?? second.option)
    const order = offer?.words ?? crowd?.message ?? (d && !isIdea(d) && option !== undefined && !isYesOrNo(bareOption(d.options[option]!)) ? d.options[option] : undefined), asked = { order: order ?? '', said: turn.whole ?? turn.heard }
    if (!talk.oneOrder || order === undefined || !isAgainst(asked)) return second
    const words = await talk.oneOrder(asked, turn.signal).catch(() => undefined)
    return words === undefined ? 'unsure' : { key: keyOf(second.agents, words, second.decision), agents: second.agents, words, ...(second.decision !== undefined && { decision: second.decision }), ...(second.instead !== undefined && { instead: second.instead }) }
  }
  const withPart = ({ option: _, ...rest }: Second, lead: string, part: string): Second => { const words = withLimit(lead, lowered(part)); return { ...rest, key: keyOf(rest.agents, words, rest.decision), words } }
  /** Two orders of one breath, each for another: both are in one question, each with its name, and one yes is for both (eachOwn.ts). Asked for fewer of them, what is for the others is out of it. */
  const inPairs = (turn: Answering, given: Second): Second => {
    if (given.decision !== undefined || given.instead !== undefined || given.blind) return given
    const agents = talk.reader.agents(), heard = turn.whole ?? turn.heard, asked = eachAsked(agents, heard, talk.nameOf), all_ = [given, ...(turn.seconds?.all ?? []).slice(1)]
    // What the model left out of what each is to do: each by the words for it alone.
    const isNew = !turn.second && turn.earlier === undefined, apart = isNew ? eachIn(agents, heard) : undefined, names = agents.map(({ name }) => name)
    const wordsFor = (one: { agents: string[] }): string | undefined => (!isNew || apart === 'unsure' ? undefined : apart ? apart.each.find(({ agents: of }) => one.agents.every((id) => of.includes(id)))?.words : all_.length === 1 && !turn.sent.length ? heard : undefined)
    const withLeft = <T extends { agents: string[]; words: string }>(one: T): T => { const own = wordsFor(one), left = own === undefined ? undefined : lostLimit(one.words, own, names, apart !== undefined); return left === undefined ? one : { ...one, words: withLimit(one.words, left), left } }
    const its_ = withLeft(given), second = its_ === given ? given : { ...its_, key: keyOf(its_.agents, its_.words) }, its = splitFor(agents, second.words, second.agents)
    if (its?.length === 1) return { ...second, key: keyOf(second.agents, its[0]!.message), words: its[0]!.message }
    if (its || turn.second) return second
    // The model has written of one of them so far, or of one alone: what the other may not get without a yes either is in the same question. It had been lost without a word.
    const at = (one: { agents: string[] }): number => asked?.each.findIndex(({ agents: of }) => of.some((id) => one.agents.includes(id))) ?? 0
    const waits = all_.slice(1).map(withLeft), others = isNew ? owedOf(agents, heard, talk.nameOf, [...[second, ...waits].flatMap((one) => one.agents), ...turn.sent.map(({ agent }) => agent)]) : []
    const isDoing = (one: { agents: string[] }): boolean => asked?.each[at(one)]?.isDoing === true
    const all = [second, ...waits, ...others].map((one) => ({ ...one, ...(isDoing(one) && { isDoing: true as const }) })).sort((a, b) => at(a) - at(b)), to = all.flatMap((one) => one.agents), said = new Set(to).size === to.length ? joined(agents, all, talk.nameOf) : undefined
    return said === undefined || !isHeardWhole(eachSaid(said, talk.tongue)) ? second : { key: keyOf(to, said), agents: to, words: said }
  }
  /** What they said to the question that is open, where the model left it out of what it wanted to send: "Everything but the soups." had "Delete the old dishes." read back, and the yes to that deleted
   *  them all (2027-01-01). Whoever takes it for what, it is read back with the order; and what keeps all of it is read back with none. */
  const withTheirs = async (turn: Answering, second: Second): Promise<Second | 'unsure' | 'long'> => {
    const said = turn.whole ?? turn.heard, all = behindAnswer(said).trim().replace(/[\s.!…]+$/u, ''), isOpen = turn.asked !== undefined && !isIdea(turn.asked), was = turn.stands.offer?.words ?? turn.stands.crowd?.message
    // With no question of an agent's open, another order than the one read back has their words in it already: "make it thirteen".
    const its = turn.second && (isOpen || (was !== undefined && plain(was) === plain(second.words))) ? turn.second.agents : isOpen ? [turn.asked!.agent] : undefined
    const d = second.decision === undefined ? undefined : talk.decisions.get(second.decision), lead = d ? (isIdea(d) || second.option === undefined ? undefined : d.options[second.option]) : second.words
    const order = d && !isIdea(d) && second.agents.every((id) => id === d.agent) ? await withoutElse(turn, d) : undefined
    if (order !== undefined) return withTheirs({ ...turn, whole: undefined, heard: order }, { ...second, key: keyOf(second.agents, d!.options[d!.yes!]!, d!.id), words: d!.options[d!.yes!]!, option: d!.yes! })
    // "Good to know." had stood between, and "Yes, but only after lunch." was read back in their own words, without the copy that Ben wanted (2027-01-01).
    if (d && !isIdea(d) && d.yes !== undefined && lead === undefined && second.agents.every((id) => id === d.agent) && !isNo(said) && staysOf(said, matterOf_(d)) !== 'all') {
      const before = await besideThis(turn, d, said)
      if (before === undefined || isIn(before, second.words)) return second
      // "Not all of them." "Which ones should stay?" "The wedding.": the first is said by the last.
      const { option: _, ...rest } = second, all_ = withLimit(second.words, lowered(before)), words = asksWhatStays(turn.before) ? namedOnly(all_, matterOf_(d), d.options).words : all_
      return isTooLong(d, words) ? 'long' : { ...rest, key: keyOf(rest.agents, words, rest.decision), words }
    }
    if (lead === undefined || !its || !second.agents.every((id) => its.includes(id))) return second
    // "Sure, but Docs should have a copy first.": a yes to that much, and no more.
    if (d && !isIdea(d) && second.option === d.yes && isFinal(d) && !within(all, second.words) && !limitsIt(said) && limitsByOther(all, othersThan(talk.reader.agents(), d), matterOf_(d))) return withPart(second, lead, all.replace(/^(?:but|nhưng)\s+/iu, ''))
    const of = `${lead} ${turn.before} ${turn.asked ? `${turn.asked.question} ${turn.asked.options.join(' ')}` : ''}`, stays = staysOf(d && !isIdea(d) ? withoutOrders(said, talk.reader.agents(), d) : said, of)
    if ((stays === 'all' || (d && !isIdea(d) && noAhead(said, othersThan(talk.reader.agents(), d), matterOf_(d)))) && (!d || second.option === d.yes)) return 'unsure'
    // What they said of a part before stands with the question, until it is settled (standsWith.ts).
    // "Delete them." names the option and no more: it had been read back without the two they need, and the yes to that deleted them all (2027-01-01).
    const stood = d && second.option === d.yes && (isYesOrNo(said) || ((!turn.second || !hasIts({ second: turn.second }, d)) && within(all, of) && !wantsAll(said) && !isQuestion(said))) ? await allOf(turn, d) : undefined
    // "Leave all nine for now?" "Yes." is a yes to no part of the order.
    if (stood !== undefined) {
      const order = talk.past[wholeAt(d!)]?.stands?.offer?.words ?? lead
      if (leavesAll(d!, turn.before)) return 'unsure'
      if (plain(order).includes(plain(stood))) { const { option: _, ...rest } = second; return { ...rest, key: keyOf(rest.agents, order, rest.decision), words: order } }
      return isTooLong(d!, withLimit(order, lowered(stood))) ? 'long' : withPart(second, order, stood)
    }
    // Picked by the model, behind a yes that is said and sent beside it, and "get rid of them" is that very order. "The page has waited a whole week" is why, where nothing is taken away.
    if (!saysMore(all) || within(all, of) || (d ? (isLedByAnswer(said) && stays !== 'part') || second.option !== d.yes || (stays === undefined && !REMOVES.test(plain(of)) && !limitsIt(said)) : isOrder(all)) || (stays === undefined && (startsDoing(plain(all), talk.tongue) || isUnsure(said)))) return second
    // "Ben wanted a copy of the ski trip." "Yes, but only the old ones.": both stand.
    const before = d && second.option === d.yes ? await besideThis(turn, d, said) : undefined, both = before === undefined || isIn(before, all) ? all : `${before}, ${lowered(all)}`
    return d && !isIdea(d) && both !== all && isTooLong(d, withLimit(lead, lowered(both))) ? 'long' : withPart(second, lead, both)
  }
  /** An order that cannot be taken back is read back with the sentence behind it, in one question. Only here it is known that it is read back: put to it before, "close the door" went with one that the judge let go (2027-01-02). */
  const withAlso = (turn: Answering, one: Second): Second => {
    const also = turn.alsoAsks?.find(({ agents, words }) => agents.join() === one.agents.join() && words !== one.words)
    if (!also || one.decision !== undefined || turn.second || lastingOf(one.words, talk.reader.agents().map(({ name }) => name)) === undefined) return one
    turn.alsoAsks = turn.alsoAsks!.filter((its) => its !== also)
    const has = new Set(content(one.words)), words = asOne(`${one.words} ${also.words}`)
    // Their own words are read back, and it stands in them.
    if (content(also.words).every((word) => has.has(word))) return one
    return { ...one, words, key: keyOf(one.agents, words) }
  }
  const askSecond: AsksBack['askSecond'] = async (turn, its_) => {
    const given_ = withAlso(turn, its_)
    // "Yes, all of it, the map too.": what code had put there goes out again.
    const was = turn.second?.left?.split(', ') ?? [], said = turn.whole ?? turn.heard, out = was.filter((one) => goesToo(said, one, given_.words)), words__ = out.reduce((all, one) => all.replace(`, ${one}`, ''), given_.words)
    const given = words__ === given_.words ? given_ : { ...given_, words: words__, key: keyOf(given_.agents, words__, given_.decision) }
    const whole_ = await withTheirs(turn, given)
    if (turn.signal.aborted) return
    if (whole_ === 'unsure') return sayNotIn(turn, given.decision === undefined ? undefined : talk.decisions.get(given.decision))
    if (whole_ === 'long') return askAll(turn, talk.decisions.get(given.decision!)!)
    const second_ = await inOne(turn, whole_)
    if (turn.signal.aborted) return
    if (second_ === 'unsure') return sayNotIn(turn, whole_.decision === undefined ? undefined : talk.decisions.get(whole_.decision))
    // "Yes, but only 40.": it is still done instead of the one that asked.
    const { offer } = turn.stands, second = second_.decision === undefined && offer?.instead && second_.agents.length === 1 && second_.agents[0] === offer.agent ? { instead: offer.instead, ...second_ } : second_
    const act = second.agents.reduce((left, id) => partOf(left, talk.nameOf(id)), second.words)
    if (second.decision === undefined && isUnnamed(act) && lastingOf(act) !== undefined) {
      turn.code.push('what cannot be taken back has no name yet: they are asked what it is, and nothing goes')
      return talk.finish(turn, whichThingSaid(act), { heardBySession: true })
    }
    const { agents, words: words_, decision } = second, d = decision === undefined ? undefined : talk.decisions.get(decision), held = d && !turn.second && !turn.put ? heldOf(d) : undefined
    // "I have checked them all, so delete them." says no more than that either, where nothing of it waited for them: what they need had gone with it (2027-01-01).
    const looked = whoLooked(turn.heard), hasLooked = (back: string): boolean => looked !== undefined && !isYesOrNo(turn.heard) && lastingOf(turn.heard) !== undefined && !back.split(', ').some((part) => waitsForLook(part, looked))
    // "Delete them.", right behind "delete only the ones from May?", had all nine read back, and the next yes was to that (2027-01-01).
    const back_ = turn.stands.offer
    if (d && turn.second && back_?.decision === d.id && !back_.instead && !isQuestion(turn.heard) && !beginsNo(turn.heard) && !wantsAll(turn.heard) && !/(?:^| )(?:only|alone|chỉ|thôi)(?= |$)/u.test(plain(turn.heard)) && !isIdea(d) && (hasLooked(back_.words) || (addsNothing(turn.heard, d, { said: back_.words })
      && content(words_).every((word) => content(back_.words).includes(word)))) && ((hasLooked(back_.words) && plain(back_.words) !== plain(d.options[d.yes ?? 0] ?? '')) || !within(back_.words, `${d.question} ${d.spoken} ${d.options.join(' ')}`))) {
      turn.code.push('their words are to what was read back, and say no more than that: it is read back as it stood')
      return asLimited(turn, d, back_.words)
    }
    // Right behind it their yes is to it, and this is its second. "Yes, Docs." is none to what was read back for Shop instead.
    if (d && !(held?.stands?.offer?.instead && turn.isByName) && !turn.second && !turn.put && (!held || held !== talk.past.at(-1)) && addsNothing(turn.heard, d, held) && addsNothing(words_, d, held)) {
      const again = asBefore(turn, d, words_)
      if (again) return again()
    }
    // An everyday order of the same breath needs no yes: it goes now, by the same door, whether the model calls for it or not. What the door does not let through is in the question.
    const isFirst = !turn.second && turn.earlier === undefined && decision === undefined
    if (isFirst) {
      const light = owedOf(talk.reader.agents(), said, talk.nameOf, [...second.agents, ...(turn.seconds?.all ?? []).flatMap((one) => one.agents), ...turn.sent.map(({ agent }) => agent)]).filter((one) => lastingOf(one.words) === undefined && one.agents.every((id) => orderedOf(talk.reader.agents(), said, id) === 'plain'))
      const asks = turn.answer ? [] : askedLeft(talk.reader.agents(), said, [...second.agents, ...turn.sent.map(({ agent }) => agent)]).filter((one) => !(turn.seconds?.all ?? []).some((its) => its.agents.some((id) => one.agents.includes(id)) && plain(its.words) !== plain(one.words)))
      if (asks.length || (light.length && (turn.sent.length || turn.seconds))) {
        await Promise.all([...light, ...asks].map((one) => talk.delivery.tell(turn, { agents: one.agents, message: one.words, words: said })))
      }
      if (turn.signal.aborted) return
    }
    // Too much for one question: the first of them alone, and the others behind its answer.
    const pairs = inPairs(turn, second), each = pairs.agents.length > 1 && pairs.decision === undefined && !isHeardWhole(eachSaid(pairs.words, talk.tongue)) ? splitFor(talk.reader.agents(), pairs.words, pairs.agents) ?? [] : []
    const all_ = each.length > 1 ? { ...pairs, key: keyOf(each[0]!.agents, each[0]!.message), agents: each[0]!.agents, words: each[0]!.message } : pairs, rest = each.slice(1).map((one) => ({ agents: one.agents, words: one.message }))
    // "Yes, but the menu in blue.", and what the model made of it says nothing of blue.
    if (turn.mustHave !== undefined) { const has = new Set(content([all_.words, ...turn.sent.filter(({ ok }) => ok).flatMap(({ agent, text }) => [talk.nameOf(agent), text ?? ''])].join(' '))); if (content(turn.mustHave).some((word) => !has.has(word))) return sayNotIn(turn) }
    // "Yes, but ..." of a whole page had gone with one short question of it read back (2027-01-01).
    if (d && !isIdea(d) && all_.option === undefined && isTooLong(d, all_.words)) return askAll(turn, d)
    let { text, stands } = secondOf(turn, all_)
    const left = all_.left ?? was.filter((one) => !out.includes(one) && all_.words.includes(`, ${one}`)).join(', ')
    if (left && stands.second) stands.second.left = left
    turn.code.push('that needs a second yes: the whole of it is read back first, and goes with their next yes')
    const whole = plain(text) === plain(turn.before) ? askWhole(turn, decision === undefined ? undefined : talk.decisions.get(decision)) : undefined
    if (whole) return whole
    // Ordered of both, and of one of them once more, it is in what they are asked already.
    const asked = new Set(content(all_.words)), isIn = (one: { agents: string[]; words: string }): boolean => one.agents.every((id) => all_.agents.includes(id)) && content(toDo(one.words)).every((word) => asked.has(word))
    // What is not in that question is asked behind its answer: they had been told to say it again, and where the first was long not even that (2027-01-01).
    const seconds = [...rest, ...[...(turn.seconds?.all ?? []).slice(1), ...(turn.alsoAsks ?? []).filter((one) => !(turn.seconds?.all ?? []).slice(1).some(({ words }) => words === one.words))].filter((one) => !isIn(one) && !rest.some((its) => its.agents.join() === one.agents.join()))]
    const had = [...all_.agents, ...turn.sent.map(({ agent }) => agent), ...seconds.flatMap((one) => one.agents)], beside = isFirst ? askedLeft(talk.reader.agents(), said, had) : []
    let next = isFirst && (isOrder(said) || askedLeft(talk.reader.agents(), said, []).length || sameFor(talk.reader.agents(), said)) ? [...seconds, ...beside, ...partsLeft(talk.reader.agents(), said, [...had, ...beside.flatMap((one) => one.agents)], [all_, ...seconds, ...hasNow(turn.sent)])] : [...seconds, ...(turn.second?.next ?? [])]
    // Where nobody can tell what the first is to do, they are asked that behind the others.
    const canAsk = (one: { agents: string[]; words: string }): boolean => ownWordsFor(talk.reader.agents(), one.words, one.agents) !== undefined, first = stands.second ? undefined : next.find(canAsk)
    if (first) {
      ({ text, stands } = secondOf(turn, { key: keyOf(first.agents, first.words), ...first }))
      next = [...next.filter((one) => one !== first), { agents: all_.agents, words: all_.words }].sort((one, other) => Number(canAsk(other)) - Number(canAsk(one)))
    }
    if (!stands.second) next = []
    else if (next.length) stands.second.next = next
    // What is asked of them goes with their yes: a call of the model's that comes late sends none of it beside that. An everyday one that is asked about next may go with such a call (byCode.ts takes it out then).
    turn.putTo = new Set([...(turn.putTo ?? []), ...all_.agents, ...next.filter((one) => lastingOf(one.words) !== undefined || one.words.endsWith('?')).flatMap((one) => one.agents)])
    return talk.finish(turn, text, { ...stands, heardBySession: true })
  }
  /** An idea with a limit of theirs: the whole order, and the limit in it. */
  const askLimited = (turn: Answering, d: Decision, limit: string, to?: string): Promise<void> => {
    const agents = [to ?? d.agent], words = `${talk.tongue === 'vi' ? 'Có' : 'Yes'}, ${limit}`
    return askSecond(turn, { key: keyOf(agents, words, d.id), agents, words, decision: d.id, ...(to !== undefined && { to }) })
  }
  const askNeeded = (turn: Answering, d: Decision): Promise<void> => {
    const { before, put, isBack, stands } = turn
    const isJustSaid = put !== undefined || isBack === true || [stands.leaves, stands.later, stands.offer?.decision].includes(d.id) || plain(before).includes(plain(questionsIn(d.spoken) || d.spoken))
    return talk.finish(turn, needlessSaid(isJustSaid ? undefined : d.topic, talk.tongue), { leaves: d.id, asks: d.id, heardBySession: true })
  }
  /** What the order of an idea holds beside what they heard, in its very words, and whether there is such. [to]: whom they gave the idea to. */
  const askUnheard = async (turn: Answering, d: Decision, to?: string): Promise<boolean> => {
    const more = unsaidOfIdea(d, toldOf(d, turn))
    if (more === undefined) return false
    const limit = limitToIdea(turn.whole ?? turn.heard, talk.reader.agents().map(({ name }) => name))
    if (limit !== undefined) { await askLimited(turn, d, limit, to); return true }
    turn.code.push('its agent would be asked for more than they heard: that is said back first, and nothing is sent')
    if (more.length > 2 * BACK_LETTERS) await talk.finish(turn, SAID.moreToIt[talk.tongue], { asks: d.id, heardBySession: true })
    else await talk.finish(turn, backSaid(more, talk.tongue), { asks: d.id, heardBySession: true, put: { of: d.id, option: d.yes ?? 0, how: 'back', ...(to !== undefined && { to }) } })
    return true
  }
  /** An idea of Chief's own, and words that are no clear yes and no clear no to it. */
  const askIdea = async (turn: Answering, d: Decision): Promise<void> => {
    const read = isAsking(turn.heard) ? undefined : await turn.reading?.(d), [yes, no] = [d.yes ?? 0, d.no ?? 1]
    // It is not offered once more to who does not want it: the no is said back, and a yes to that leaves it.
    if (read !== undefined && isSame(read, no) && turn.put?.option !== no && !turn.spoken) return talk.finish(turn, backSaid(d.options[no]!, talk.tongue), { asks: d.id, heardBySession: true, put: { of: d.id, option: no, how: 'back' } })
    // The whole order is read back to who wants it, and not to who only asked something, or thought aloud.
    const isWanted = read !== undefined && isSame(read, yes)
    const { text, option, limit } = ideaBack(d, turn.whole ?? turn.heard, talk.tongue, turn.put)
    // What is asked back holds what they said beside their yes: "Do it, yes?" had lost it, and the next yes sent all.
    if (limit !== undefined) return askLimited(turn, d, limit, turn.put?.to)
    turn.code.push("it is an idea of Chief's own: what they may have meant is asked back, and nothing is sent")
    const more = !isWanted ? undefined : await talk.delivery.whole(turn, { decision: d.id, option: d.yes ?? 0, ...(turn.put?.to !== undefined && { to: turn.put.to }) })
    if (more) return askSecond(turn, more)
    await talk.finish(turn, text, { asks: d.id, heardBySession: true, ...(option !== undefined && { put: { of: d.id, option, how: 'back' } }) })
  }
  /** Asks them which. What the model meant, or the way of what they said, is said back; else all there is to choose from is put to
   *  them, and none of it put forward: of two the first one was, and it was the opposite (2026-12-29). */
  const askOptions = async (turn: Answering, d: Decision, isAll?: true): Promise<void> => {
    if (isIdea(d)) return askIdea(turn, d)
    if (talk.lean.has(d.id)) return askNeeded(turn, d)
    // Fewer than two are no choice: it is asked as it stands. ", or undefined?" was heard (2026-12-31).
    if (d.options.length < 2) return await talk.finish(turn, questionsIn(d.spoken) || d.spoken, { asks: d.id, isBack: true })
    if (turn.meant !== undefined && !isAll) return sayBack(turn, d, { option: turn.meant, sure: false })
    // They said not to something, and the thing itself is not offered again: what they said is.
    if (saysNot(turn.heard) && !isYesOrNo(turn.heard) && !isAll) return await askWhether(turn, d)
    // "The soups should stay.", to what would take them away: which of the two would be asked without a word of the soups, and the next "delete them" would take them too.
    const words = turn.whole ?? turn.heard
    if (!isAll && saysWhatStays(withoutOrders(words, talk.reader.agents(), d), wordsOf(d)) && d.options.some((_, at) => lastingIn(d, at, talk.namesIn(words)) !== undefined)) return await askSecond(turn, { key: keyOf([d.agent], words, d.id), agents: [d.agent], words, decision: d.id })
    const isTheirs = d.options.every((one) => tongueOf(one) === talk.tongue), all = d.options.map(bareOption).join()
    const both = !isTheirs ? undefined : d.options.length === 2 ? bothSaid(d.options, talk.tongue) : all.length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined
    const text = both ?? (d.options.length === 2 && tongueOf(d.spoken) === talk.tongue ? undefined
      : await askShort(turn, d, 'Asking which, short and in their language', `Ask them which of these they want, as one question: ${d.options.map((option) => `"${option}"`).join(', ')}.`))
    talk.trace({ id: turn.step, code: turn.code })
    await talk.finish(turn, text ?? (questionsIn(d.spoken) || d.spoken), { asks: d.id, isBack: true })
  }

  /** What code says when the model may not: to one in doubt a fact and an offer to wait; to a question a fact and what they were
   *  asked again; else that with its options. */
  const notSent = (turn: Answering, why?: 'offline' | 'limited'): string => {
    const words = turn.whole ?? turn.heard, last = talk.past.at(-1), hasGone = last?.sent?.some((one) => one.ok) && turn.since - Date.parse(last.t) < CHANGE_MS
    const isOne = turn.acting || isOrder(words) || wishesForWork(words)
    // It is no order, whatever order stands open before it: nobody says a "No." again to have it sent.
    // To one that was read back they hear that nothing went.
    if (isNo(words) && why !== 'offline') return !hasGone && (turn.put || turn.second) ? SAID.unsaid[talk.tongue] : SAID.okay[talk.tongue]
    // Right after a sending "nothing was sent" would sound as if that had not gone: what did not is named.
    if (why === 'offline') return !hasGone ? SAID.offlineUnsent[talk.tongue] : isOne ? notSentSaid(words, talk.tongue, why) : SAID.offline[talk.tongue]
    if (why) return !hasGone ? noThinkingSaid(SAID.unsentAway[talk.tongue], talk.tongue, talk, true) : isOne ? notSentSaid(words, talk.tongue, why) : noThinkingSaid(SAID.down[talk.tongue], talk.tongue, talk)
    return !isOne && (hasGone || reportsOf(words, talk.reader.agents().map(({ id }) => talk.nameOf(id)))) ? SAID.okay[talk.tongue] : notSentSaid(words, talk.tongue)
  }
  const inOwnWords = async (turn: Answering): Promise<void> => {
    const { asked, heard } = turn
    // An order, or words for another agent, that did not go are no answer to what is before them: offered to the one that asked, a yes had sent them to the wrong one.
    if (asked && !isLedByAnswer(heard) && (isOrder(heard) || othersNamed(heard, asked, talk.reader.agents()).some(({ agent, score }) => score >= NAMED && agent.id !== asked.agent))) return await talk.finish(turn, SAID.unsent[talk.tongue], { heardBySession: true })
    if (!asked) {
      if (leavesAsIs(turn.whole ?? heard, false, questionsIn(turn.before))) return await talk.finish(turn, SAID.okay[talk.tongue], { heardBySession: true })
      const { text, offer } = isQuestion(heard) ? unseen(heard, undefined, turn) : { text: notSent(turn), offer: undefined }
      return await talk.finish(turn, text, { offer, heardBySession: true })
    }
    if (turn.isAside) {
      return await talk.leave(turn, { as: 'room', why: 'they say nothing of what was asked, so it is not put to them again' })
    }
    if (!doubts(heard) && !isQuestion(heard)) return await askOptions(turn, asked)
    const fact = asked.facts.find((one) => tongueOf(one, talk.tongue) === talk.tongue && one.length <= FACT_LETTERS)
    const again = doubts(heard) ? SAID.wait[talk.tongue] : questionsIn(asked.spoken) || asked.spoken
    await talk.finish(turn, [fact && `${fact.replace(/[.!]+$/, '')}.`, again].filter(Boolean).join(' '), { heardBySession: true, ...(!doubts(heard) && { asks: asked.id }) })
  }

  /** Is it to the one before them? By what would go out: their own words. A yes or a no alone says nothing by itself, so the question is
   *  put once more, and it is that they answer. "Yes to the lamps?" had come of an "Okay" somewhere in it, and the "Sure" to that sent an
   *  option that nobody had said (2026-12-29). */
  const askWhich: AsksBack['askWhich'] = (turn, message, some) => {
    // A "Yes." to that is to none of them, nor to what was open before: that had sent an older answer.
    return talk.finish(turn, some ? whichSaid(some.agents.map(talk.nameOf), talk.tongue, some.n) : whoToTell(message), { heardBySession: true, which: true })
  }
  const askWhether = async (turn: Answering, d: Decision, isBare = isYesOrNo(turn.heard) || agrees_(turn.heard)): Promise<void> => {
    if (!isBare && await withoutElse(turn, d) !== undefined) return await askSecond(turn, { key: keyOf([d.agent], d.options[d.yes!]!, d.id), agents: [d.agent], words: d.options[d.yes!]!, decision: d.id, option: d.yes! })
    // "Keep the wedding ones.", "Good to know.", "Delete them.": what they had said stands in their own words too (2027-01-01).
    const before = !isBare && isFinal(d) && !isNo(turn.heard) && staysOf(turn.heard, matterOf_(d)) !== 'all' ? await besideThis(turn, d, turn.heard) : undefined, words = before === undefined || isIn(before, turn.heard) ? turn.heard : withLimit(turn.heard, lowered(before))
    if (words !== turn.heard && isTooLong(d, words)) return await askAll(turn, d)
    if (!isBare) return await talk.finish(turn, tellSaid(talk.whoHas(d.id), words, talk.tongue), { offer: { agent: d.agent, words, decision: d.id } })
    // With what they had said to it, where it was read back so, and not the whole of it as if they had said nothing.
    const held = !isNo(turn.heard) && !turn.second && !turn.put ? heldOf(d) : undefined
    if (held && held !== talk.past.at(-1)) return await asBefore(turn, d, '')!()
    const again = tongueOf(d.spoken) === talk.tongue ? undefined : await askShort(turn, d, 'The question once more, in their language', `Ask them this once more, as one question: "${questionsIn(d.spoken) || d.spoken}"`)
    await talk.finish(turn, again ?? d.spoken, { asks: d.id })
  }
  /** What would end a whole project is said back first, with its name: it goes with their yes. */
  const askEnding = (turn: Answering, { agent, words, decision }: { agent: string; words: string; decision?: string }, heardBySession = false): Promise<void> =>
    talk.finish(turn, endSaid(words, talk.nameOf(agent), talk.tongue, talk.namesIn(words)), { offer: { agent, words, ...(decision && { decision }) }, ...(turn.asked && { asks: turn.asked.id }), heardBySession })

  const isTwice = ({ stands: { offer: now }, refused: offer = now }: Answering, agent: string, words: string): boolean => offer?.agent === agent && (plain(offer.words) === plain(words) || !(isOrder(words) || ordersIt(words, [talk.nameOf(agent)]) || ordersIt(words, [])))

  return { stoodFor, sortsOut, isTwice, askWhich, askOwn, askUnread, putIn, isItsQuestion, offerOf, unseen, sayBack, backOf, askWhole, sayNotIn, askHeld, askEnding, askOptions, askUnheard, askSecond, heldOf, asBefore, asLimited, answeredAhead, withStays, lostIn, secondOf, askNeeded, askWhether, askTheirs, inOwnWords, notSent, isBareMark }
}
