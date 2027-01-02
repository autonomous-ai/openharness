/** What only the model can answer, held to what was done: nothing of it is said that code did not see happen. */
import { allOfOne, askedLeft, eachAsked, eachIn, joined, looksTold, onlyOf, orderedOf, owedOf, partsLeft, hasNow, sameFor, wasTold, withWait } from '../eachOwn.js'
import { isUntold, heardOpenSaid } from '../speech.js'
import { callsSomebody } from '../room.js'
import { standsWith } from '../standsWith.js'
import { lastingIn, lastingOf } from '../lasting.js'
import { saysOnlyIt } from '../lacksIt.js'
import { isAllTold, isUnnamed, whichThingSaid } from '../thatOne.js'
import { mayNotBeAlone } from '../quiet.js'
import { codeLine, markIn, newCode, withoutCode, withoutOffers, withoutTags, type Marked } from '../offerMark.js'
import { leaving } from '../letgo.js'
import { asksIn, OTHERS_LETTERS, outward } from '../outward.js'
import type { Decision } from '../../types.js'
import { stamp } from '../page.js'
import { EVERYDAY, EXCHANGES, LAST_WORDS, LATELY_MS, oneLine, took, type Exchange, type Since, type Stands, type Talked } from '../brief.js'
import { alike, isBreach, isIdea } from '../check.js'
import { asksOfSending, mayClaim, needsNoJudge, onlyAsks, onlyTells } from '../claims.js'
import { orderToOne } from '../orderToOne.js'
import { isAllDoubted, isToAskOf, asksTheQuestion, asksNamed, clauses, asksFact, asksOfAll, asksWhatFirst, asksHowMuch, answersIt, asksToHear, asksForIt, asksBackground, asksDecided, asksMore, asksPicture, asksStatus, asksStuck, asksTaste, asksView, asksWhatFor, asksWhy, content, doubts, echoes, hasMoreParts, isAnswer, isForChief, isNote, isOrder, isQuestion, isYesOrNo, ordersIt, passesOn, plain, promisesEach, type PutOf, readsAsAnswer, saysNot, saysWhen, shares, tongueOf, turnsAway, viewOf, wantsAnswer, asksAgain, asksOfIt, asksOptions, wantsMore, wantsFrom, wishesForWork, within, wrongTongue, afterYes, isYes, optionOf, namesAThing, asksHowOneIs, asksWhether, asksNicely, saysTheOther } from '../heard.js'
import { asksJustSo } from '../heard.js'
import { callsChief, asSaid, withJoin } from '../lead.js'
import { hasLeftOut, saysKept, veiled, VEILED_BY } from '../notAloud.js'
import { handles, mentioned, NAMED } from '../names.js'
import { proposes } from '../words.js'
import { nearAsked } from '../nearName.js'
import { asksPast, dated, followsPast, missingTime, tellsOfNone, namesPast } from '../back.js'
import { askedBy, beside, further, lastOf } from '../beside.js'
import { leavesUntold } from '../untold.js'
import { asksOwnMind } from '../ownMind.js'
import { asksForHands, byVoice } from '../byVoice.js'
import { saysPair, withoutPair } from '../pronouns.js'
import { bringsUp, nearTo } from '../near.js'
import { quotedIn } from '../quotes.js'
import { isTold } from '../toldChief.js'
import { isSame, mostly } from '../reads.js'
import { isAsking } from './standing.js'
import { isGreeting } from '../opening.js'
import { remindsOf } from '../when.js'
import { asksForIdea } from '../initiative.js'
import { asksFirst, asksWhatWaits, stuckSaid, topicsSaid, wantsTopic } from '../picking.js'
import { newOrderIn } from '../newOrder.js'
import { onlyNames, othersNamed, whomTold } from '../other.js'
import { SessionFailed, type Run } from '../session.js'
import { limitAhead } from '../limitAhead.js'
import { keyOf, limitsIt, lowered, withLimit } from '../second.js'
import { namesTwoWays, questionOf } from '../sound.js'
import { ADVISES } from './says.js'
import { wantsAll, wantsRead } from '../readOut.js'
import { leftOutSaid, namedOf } from '../whichOpen.js'
import { asksOnlyWhom, withoutTheirs, aloud, askingSaid, asksMeaning, askSaid, nothingWentSaid, untoldSaid, offerSaid, partOf, saysUntold, tellsItsState, bareOption, bothSaid, countSaid, crowdSaid, FEW, few, heardSaid, inTongue, isAnswerAlone, isBareNoted, MORE, MOST_LETTERS, noQuestionSaid, notPlain, notSentSaid, endsUntold, offersToAsk, offersToDo, once, optionsSaid, promisesReminder, questionsIn, SAID, sayable, saysAgain, saysUnseen, sentences, takesYes, tellSaid, tellsNothingNew, wholeSoFar, withoutAnswer, whatSaid, promisedAsk, yesInFront } from '../speech.js'
import { speaksOfIt } from '../could.js'
import { inTime, ORDER_WAIT_MS } from '../orders.js'
import type { Missed } from '../saidWhom.js'
import { picksOne } from '../choice.js'
import { type Fell, type Went, everTold, fellOf, leftToJudge, givesView, gotOfLate, hasItNow, isBack, isWrittenThere, mayBeUntold, mayTell, mayTellOfOrder, saysAsTold, standsInOrder, tellsNotWent, tellsWhatWent, standsIn, tellsOfOrder, toldIn, wentTo, withoutTold, settlesOn } from '../trueWords.js'
import { undoneIn, undoneSaid } from '../undone.js'
import { loudness } from '../volume.js'
import type { Unheard } from './early.js'
import { BACK_LETTERS, heardFirst, goesNoFurther, inSay, STILL_MS, type Talking, type Answering, putsOwn } from './talking.js'

/** Past the devices' own bound on a delivery: an agent that is slow to take it is waited for. */
const DELIVERY_MS = 130_000
/** "Tell me how long it takes." is a question in the shape of an order. */
const WANTS_TOLD = /(?:^| )(?:ask|tell me|let me know|show me|find out|(?:want|need|like) to (?:know|hear|see)|(?:hỏi|cho \S+ biết|muốn biết|nói \S+ (?:nghe|biết)))(?= |$)/u
/** They speak themselves of who knows a thing. */
const OF_TELLING = /\b(?:knows?|tell|told|hears?|heard|aware|informed|let|pass)\b|(?:^|[^\p{L}])(?:biết|báo|nói|nghe|nhắn|kể|dặn)(?=$|[^\p{L}])/iu
/** A question of Chief's that would have something passed on: "Shall I let Docs know that the demo moved?" */
const OFFERS = /\b(?:tell|let|pass|mention|inform|update|send|share|remind|warn)\b|\b(?:should|shall)\b[^?]*\b(?:know|hear)\b|(?:^|[^\p{L}])(?:nhắn|báo|nói|chuyển|kể|dặn|cho [^?]* biết)(?=$|[^\p{L}])/iu
/** A confirmation refers to the sentence immediately before it. Keep the two
 * together after what sounds as if something went has been taken out. */
/** So long they still have a question in their head that was put to them. */
const HEARD_MS = 10 * 60_000
/** "Which is taller?", right behind two: of these. "Which market is that for?" names a thing of its own. */
const WHICH_OF_THEM = /(?:^| )(?:which(?: one| of (?:them|those|these|the two))? (?:is|are|was|were|has|have|had|does|will|would|can|costs?|takes?|needs?|gets?|looks?|lasts?)|(?:cái|bên|loại) nào)(?= |$)/u
const CONFIRMS = /^(?:is (?:that|this) (?:right|correct|what you mean)|did i get that right|đúng không|phải không|đúng vậy không)$/u
function onlyQuestions(text: string): string {
  const all = sentences(text)
  return all.filter((one, i) => {
    if (!one.endsWith('?')) return CONFIRMS.test(plain(all[i + 1] ?? ''))
    return !CONFIRMS.test(plain(one)) || i > 0 && !all[i - 1]!.endsWith('?')
  }).join(' ')
}

/** An answer that is there is asked for in plainer words for so long, while they wait. */
const AGAIN_MS = 4_000
/** What an agent is held to where Chief has it say something: so many of its last messages and questions, each with so many letters; and the model is shown the last of them. */
/** Of what they ordered lately so many stand beside a question that is looked up further. */
const ORDERED = 4
const QUOTED_MESSAGES = 12, QUOTED_ASKS = 3, QUOTED_LETTERS = 600, QUOTED_LINES = 40, QUOTED_AGAIN = 8
const STILL = /^(?:(?:so|and|well|but|okay|ok)[ ,]+)*(?:the|my) (?:open )?question (?:is )?(?:still )?(?:is )?(?:whether )?:?|^câu hỏi (?:vẫn )?(?:là|còn)(?: là)?:?/iu
/** Words of small talk: Chief itself, a joke, the day. It is known by these and never by what is missing: "tell me about it" speaks of
 *  what they were asked, and so does whatever says "it" with a question before them. */
const OF_THE_DAY = /(?:^| )(?:you|yourself|jokes?|songs?|sing|dance|story|weather|weekend|holiday|birthday|coffee|beer|lunch|dinner|tired|exhausted|bored|hungry|(?:what a|long|rough|bad|good|great|busy|hell of a) (?:day|night|week|evening)|i am (?:so )?done|i m (?:so )?done|em|chief|hát|bài hát|chuyện cười|thời tiết|cà phê|mệt|đói|chán|cuối tuần)(?= |$)/u
const ASKS_FUN = /^(?:(?:hey|ok|okay|so|and|chief|please|now|can|could|will|would|do|you|i|want|need|let s|just|quick|come on) )*(?:(?:sing|dance|play)(?: (?:me|us|something|a|the|little|short|song|for|another|one))*|(?:tell|give|know|hear|have|got) (?:me |us |to hear )?(?:an?|any|another|one more|some|your best)? ?(?:(?:good|short|funny|quick|little|bad|silly) )*(?:jokes?|songs?))(?: (?:please|now|then|chief|for me|for us|again))*$/u
const OF_IT = /(?:^| )(?:it|its|that|this|they|them|these|those|more|nó|cái đó|cái này|vụ này|vụ đó|thêm)(?= |$)/u
/** "Did you update the page?" is said to Chief, and may be of their work all the same. */
/** They may ask what became of something that went out: then "I told Site at ten" is news. To "is it raining there?" it is none. */
const OF_DONE = /(?:^| )(?:sent|send|told|tell|said|say|asked|ask|pass|passed|gone|went|go|get|got|reach|reached|know|knows|hear|heard|answer|answered|reply|replied|did|done|has|have|had|news|happened|happening|gửi|nhắn|nói|bảo|báo|hỏi|nhận|xong|chưa|biết|tới|rồi)(?= |$)/u
const DID_YOU = /(?:^| )(?:did|have) (?:you|we)(?= |$)/u
/** A nod or a hum at the end does not turn a mention into a question. */
const TAG = /(?:^|[\s,]+)(?:(?:h+m+|uh+|okay|ok|à|ờ|ừ)[\s,]+)*(?:right|correct|yeah|okay|ok|(?:ừ )?nhỉ)[.?!…\s]*$/iu
/** Something still waits for them. */
const WAITING = /\b(?:still|all|patiently)? ?(?:waits?|waiting|pending)\b|(?:^|\s)(?:đang|còn|vẫn) (?:chờ|đợi)(?=[\s,.!?]|$)/iu
/** From here on an answer is what they had just heard. */
const SAME_AGAIN = 0.7

/** What is known of one sentence of its: nothing before the word is there. */
interface Read { isSo?: boolean; word: Promise<boolean> }
/** A question that asks one thing and no more. "I've told Shop, anything else?" says something as well. */
/** "And tell Garden to …" is an order, as "Tell Garden to …" is. */
const withoutAnd = (words: string): string => words.replace(/^(?:(?:and|but|also|so|oh|và|với lại|còn|mà|à)(?:\s*,\s*|\s+))+/iu, '')
/** What is left of "Could you ask Docs to …?" once the order is out of it asks nothing: "I have not seen anything about that." came behind "Told Docs: …" (2027-01-01). */
const ONLY_BIDS = /^(?:(?:hey|hi|so|and|ok|okay|please|chief|em|ơi|à|này) )*(?:(?:can|could|would|will) (?:you|u|we|i)(?: (?:please|just|maybe|quickly|also|mind|like to))*|do you mind|(?:em )?(?:có thể|làm ơn|giúp|nhờ em)|(?:được|có được) (?:không|hông|ko)(?: (?:em|vậy|nhỉ))?)(?: please)?$/u
const ONLY_ASKS = /^(?:(?![,;:] | [–—-] ).)*\?$/u
/** So many letters take a second and a half to say, and the voice of what comes behind them is there by then. */
const BEGINS_LETTERS = 24
/** The first of [text] that is long enough to begin with: what is offered or asked at its end may still be left out. */
const beginningOf = (text: string): string => {
  let first = ''
  for (const one of sentences(text)) {
    first = [first, one].filter(Boolean).join(' ')
    if (first.length >= BEGINS_LETTERS) break
  }
  return first
}
const IS_SO: Read = { isSo: true, word: Promise.resolve(true) }
const NOT_SO: Read = { isSo: false, word: Promise.resolve(false) }
/** What one answer of its has written by now. */
interface Written { soFar: string; besideTool: boolean; /** The sentence that would begin it, and is read. */ waitsFor?: Read; waitsForOrder?: true; waitsForWho?: true; isOver?: true }

export interface ByModel {
  /** The model looked something up for [turn], or wrote something. */
  wasAtIt(turn: Answering): boolean
  hasLooked(turn: Answering): boolean
  /** One turn of the model for [turn]: what of it is meant to be heard, and the rest for whoever watches. */
  hearRun(turn: Pick<Answering, 'runs'> | undefined, run: Run | undefined): { said?: string; run?: Run }
  /** The model failed, or wrote nothing to be heard: they hear that it takes a moment, and it is asked once more. */
  onceMore(turn: Answering): Promise<void>
  /** What the model answers, held to what was done. [early]: nobody hears it before it is known that it answers them. */
  byModel(turn: Answering, early?: Unheard): Promise<void>
}

/** Of each agent with news since the page, its newest messages: they ask how it stands, not for its whole day. */
const SINCE_MESSAGES = 3
/** How far back it is read what an answer is of: with the order cut off, a code that is never said aloud stood there bare (2027-01-01). */
/** "How many are red? Also, tell Site …": what joins the two is none of the question. "How many are red? Since when?" is. */
const JOINS = /\?[\s\p{P}]+(?:(?:oh|ok|okay|and|also|then|but|plus|so|well|one more thing|another thing|với lại|và|rồi|còn|à|ờ|mà|thêm nữa|ngoài ra|tiện thể|sẵn)[\s\p{P}]*)+$/iu

/** It is of what was said right before it. */
const LEANS = /^(?:\[\w+\] )?(?:but|and|so|then|after that|it|its|that|this|they|these|those|both|nhưng|và|vậy|nên|rồi|sau đó|nó|họ|cái (?:đó|này))(?![\p{L}])/iu
/** That it will be done, in front of a promise. */
const AGREES = /^(?:\[\w+\] )?(?:will do|got it|sure|okay|ok|of course|done|no problem|rõ rồi|được rồi|dạ|vâng|ừ)(?![\p{L}])/iu
/** [one] without that word, or nothing where only what they said themselves comes behind it: "Will do, nine it is." */
const behindAgreeing = (one: string, heard: string): string => {
  const rest = one.replace(AGREES, '').replace(/^[\s,.:!-]+/u, ''), theirs = content(heard)
  const news = content(rest).filter((word) => !theirs.includes(word))
  // Nor is anything set: "Okay, set for nine."
  if (news.length > 0 && news.every((word) => /^(?:set|đặt)$/u.test(word))) return ''
  return rest === one ? one : news.length ? rest.charAt(0).toUpperCase() + rest.slice(1) : ''
}
/** What is said of a thing they had wanted, and names nothing else. */
const STILL_WANTED = new Set(content('want wanted need needed still again now matter worth follow'))
/** They ask about [d] itself, and of nothing beside it that only has a word in common with it. */
/** They ask what they are to choose from, or what it was that they were asked: that is the question once more. */
const ASKS_IT = new RegExp(['(?:^| )which (?:two|three|ones)$', '(?:^| )what (?:(?:am i|are we) (?:\\S+ )?(?:choosing|picking|deciding|asked)|(?:is|was) there to (?:choose|pick|decide)|(?:is|was) (?:that|it) (?:about|you)|(?:is|was|were|are) (?:the|my|our)(?: \\S+){0,2} (?:question|choices?|options?))(?= |$)', '(?:^| )(?:chọn|câu hỏi)(?: \\S+){0,3} (?:gì|nào)(?= |$)'].join('|'), 'u')
/** Between two ways to go. */
const EITHER = /(?:^|\s)(?:or|hay|hoặc)\s/iu
/** What it asks to know what they mean. "Which one, the fish or the crab?" is the question itself. */
const asksOwn = (one: string): boolean => asksMeaning(one) && (!namesTwoWays(one) || /\bmean\b|(?:^|[^\p{L}])ý (?:là|bạn|anh|chị|em)(?=$|[^\p{L}])/iu.test(one))
/** It was done before they ordered it. */
const IS_DONE = /(?:^| )already(?= |$)|(?:^| )(?:đã|vừa) .* rồi(?= |$)/u
const asksOfQuestion = (heard: string, d: Decision): boolean => { const its = new Set(content(`${d.question} ${d.topic ?? ''} ${d.options.join(' ')}`)), said = content(heard); return isQuestion(heard) && said.length > 0 && said.every((word) => its.has(word)) }
/** What only hands an order on: none of it is a part that did not go. */
const ORDERS_IT = /^(?:tell|ask|have|let|get|want|need|like|please|thanks|thank|should|can|could|would|will|you|yes|i|we|the|a|an|to|that|it|its|this|my|our|your|of|out|bảo|nhờ|kêu|nói|nhắn|muốn|cần|giúp|cho|với|mình|tôi|anh|em|chị|bạn|nhé|nha|đi|hãy|ừ|có|cái|là|thì|d|ll|m)$/u
/** "Could you ask Otter to print it?" is an order. */
const ASKS_TO_TELL = /^(?:(?:no|yes|and|please) )*(?:can|could|would|will) you (?:please )?(?:tell|ask|have|get|let) /u

/** They want to know how an agent's work stands, and Chief may know. */
const ASKS_HOW_IT_STANDS = /(?:^| )(?:how|what|where|when|if|whether) (?:it|they|things|everything)(?= |$)|(?:^| )(?:updates?|status|news|sao rồi|tới đâu|đến đâu|xong|đang làm|tình hình)(?= |$)/u
/** "Show me the two for the calendar.": that is asked of Chief, for themselves. */
const TO_THEM = /^\S+ (?:me|us)(?= )|(?:^| )cho (?:tôi|mình|anh|em|xem)(?= |$)/u
export function openByModel(talk: Talking): ByModel {
  /** One turn of the model for [turn]: what of it is meant to be heard, and the rest for whoever watches. */
  const hearRun = (turn: Pick<Answering, 'runs'> | undefined, run: Run | undefined): { said?: string; run?: Run } => {
    if (!run) return {}
    const { said, aside } = aloud(run.out), code = talk.talking?.offerCode, kept = (text: string): string => { const its = withoutOffers(text); return code === undefined ? its : withoutCode(its, code) }
    const whole: Run = { ...run, out: kept(run.out), ...(run.thought && { thought: kept(run.thought) }), ...(run.tools && { tools: run.tools.map((one) => ({ ...one, in: kept(one.in), out: kept(one.out) })) }), ...(aside && { thought: kept([run.thought, aside].filter(Boolean).join('\n\n')) }) }
    turn?.runs.push(whole)
    return { said, run: whole }
  }

  const byModel = async (turn: Answering, early?: Unheard): Promise<void> => {
    const { asked, heard, signal, code } = turn
    if (followsPast(withJoin(turn), talk.past.at(-1)?.heard)) turn.followsPast = true
    const pastQuestion = asksPast(heard) || turn.followsPast
    const from = turn.step
    /** [doing], as soon as it is known that the model answers them. */
    const onceTheirs = (doing: () => void): void => { if (early) void early.isTheirs.then((is) => { if (is) doing() }); else doing() }
    /** What they said beside [words], which were the order. */
    const besideIt = (words: string): string => {
      const at = heard.indexOf(words), after = heard.slice(at + words.length), other = (after.length >= at ? after : heard.slice(0, at)).replace(/^[\s,.;–-]*(?:and|then|also|và|rồi|còn)?\s+/iu, '').replace(/[\s,.;–-]+(?:(?:and|then|và|rồi)\s*)?$/iu, '')
      return /[\p{L}\p{N}]/u.test(other) && !ONLY_BIDS.test(plain(other)) ? other : ''
    }
    /** The question that stands in a sentence of its own beside an order, where the words that were copied for the order took it in, or something is left between: "How many are red? Also, tell Site …" */
    const asksWith = (): string | undefined => {
      const all = sentences(heard), its = all.filter((one) => one.endsWith('?') && isQuestion(one) && !isOrder(withoutAnd(one)))
      return its.length && its.length < all.length ? its.join(' ') : undefined
    }
    /** With the "nhé" at its end: "bảo Otter sơn cổng rồi nhé" is an order, and "bảo Otter sơn cổng rồi" tells that it was told. */
    const asIs = (): string => asSaid({ heard, whole: turn.whole })
    /** "Anh bảo Otter sơn cổng rồi. Xong chưa?": beside the question they only tell that it was told, whatever a reader takes it for. */
    const isReported = (): boolean => { const asks = asksWith(), its = asks === undefined ? '' : sentences(asIs()).filter((one) => !asks.includes(one)).join(' '), agents = talk.reader.agents(), named = its ? mentioned(agents, its) : []; return named.length > 0 && named.every(({ agent }) => wasTold(agents, its, agent.id)) }
    /** "When does the shop close? And tell Garden to publish the map.": what stands beside the question. All of it is no order, by how it begins. */
    const besideAsk = (): string => { const asks = asksWith(); return asks === undefined || isYesOrNo(heard) || (isOrder(heard) && whomTold(heard, talk.reader.agents()).length && !isReported()) ? '' : withoutAnd(sentences(asIs()).filter((one) => !asks.includes(one)).join(' ')) }
    /** Whom that is an order for. Where a reader found one in it, by the name alone; where nobody could say, by how it is told (looksTold). */
    const toldBeside = (isMaybe: boolean): string[] => { const its = besideAsk(), agents = talk.reader.agents(); return (isOrder(its) ? whomTold(its, agents) : isMaybe ? [...new Set(mentioned(agents, its).map(({ agent }) => agent.id))].filter((id) => verdict || looksTold(agents, its, id)) : []).filter((id) => orderedOf(agents, its, id) !== undefined) }
    /** Whether what stands beside an order that went is for somebody in the room: "Otter, wait, and Felix, the door please." */
    let besideWho: Promise<boolean | undefined> | undefined
    /** Those who got nothing beside one that did, and for whom an order is in their words: another reader (orders.ts) is asked of each by itself while the model goes on. */
    let wantsMissed: Promise<Missed[]> | undefined
    const findMissed = async (missed: Missed[]): Promise<Missed[]> => {
      const are = await Promise.all(missed.map(({ name, heard: words }) => talk.orders?.({ agents: [name], heard: words, isBeside: true }, signal).catch(() => undefined)))
      return missed.filter((_, n) => are[n])
    }
    /** What is for those of several that were not told yet. */
    const owes = (): Array<{ agents: string[]; words: string }> => {
      const agents = talk.reader.agents(), had = turn.sent.map(({ agent }) => agent)
      if (turn.orderToOne || turn.seconds || turn.earlier !== undefined) return []
      return eachAsked(agents, heard, talk.nameOf) ? owedOf(agents, heard, talk.nameOf, had) : (isOrder(heard) && !isQuestion(heard)) || askedLeft(agents, heard, []).length || sameFor(agents, heard) ? partsLeft(agents, heard, had, hasNow(turn.sent)) : []
    }
    onceTheirs(() => {
      // Said as soon as it is known, when that was all they said: what the model would add is only that it was sent.
      turn.onSent = (words, missed = []) => {
        turn.missed = missed
        // What an agent did against their word is answered by what they have it do now.
        const report = turn.stands.replyTo ? talk.decisions.get(turn.stands.replyTo) : undefined
        if (report && isBreach(report) && turn.sent.some((one) => one.ok && one.agent === report.agent)) talk.decisions.close(report.id, 'typed', { words: heard })
        // "…, and is the price page live": what they said beside it, when that is a question, or an order for another.
        // "How many are red? Also, tell Site …": the word that joins the two is none of the question.
        const other = besideIt(words).replace(JOINS, '?')
        besideWho = other ? talk.forPerson(turn, other) : undefined
        if (isQuestion(other) || isForChief(other)) turn.left = other
        else turn.left ??= asksWith()
        // "Yes, and tell Shelf to wait": what became of all of it is said as the last of it is done.
        if ((turn.calls && turn.calls.begun < turn.calls.all.length) || turn.judged?.size || owes().length) return
        code.push('what became of it is said at once')
        if (missed.length && !turn.left) wantsMissed = findMissed(missed)
        // What the model would add is only that it was sent.
        // Another order of this breath needs their yes: what went is said, and that is asked behind it. It had been lost without a word (2027-01-01).
        if (!turn.left && !missed.length && !turn.seconds && !ordersIt(other, mentioned(talk.reader.agents(), other).map((one) => one.heard))) return void talk.finish(turn, '', { heardBySession: true })
        if (talk.isClosed(turn)) return
        const became = talk.outcome(turn)
        turn.told = turn.sent.length
        talk.begin(turn, became)
      }
      // Words nobody can follow are not sent, and what they may have been is asked at once: the model is not waited for.
      turn.onUnclear = async (d, option) => {
        if (turn.spoken) return
        code.push(option === undefined ? 'nobody can follow these words, so they are not sent' : `nobody can follow these words, so they are not sent: they may have been "${d.options[option]}"`)
        if (isIdea(d)) return await talk.askOptions(turn, d)
        const whole = (option !== undefined && isAllDoubted(heard, turn.unsure) ? talk.askTheirs(turn, d, option) : undefined) ?? (option !== leaving(d) ? talk.askWhole(turn, d) : undefined)
        if (whole) return await whole
        // The option says nothing of what they said beside it: the model's own question does, or theirs is said back (askOwn).
        const leans = option ?? (isYes(heard.slice(0, heard.length - afterYes(heard).length)) ? d.yes : undefined)
        if (leans !== undefined && d.id === asked?.id && leans !== leaving(d) && limitsIt(heard)) { turn.unclear = leans; return }
        const more = option !== undefined ? await talk.delivery.whole(turn, { decision: d.id, option }) : undefined
        if (more) return await talk.askSecond(turn, more)
        if (option !== undefined && tongueOf(d.options[option]) === talk.tongue && bareOption(d.options[option]).length <= BACK_LETTERS) return void talk.finish(turn, talk.backOf(d, d.options[option]), { asks: d.id, put: { of: d.id, option, how: 'back' }, heardBySession: true })
        const both = option === undefined && d.options.every((one) => tongueOf(one) === talk.tongue) ? d.options.length === 2 ? bothSaid(d.options, talk.tongue) : d.options.map(bareOption).join().length <= 2 * BACK_LETTERS ? optionsSaid(d.options, talk.tongue) : undefined : undefined
        if (both) return void talk.finish(turn, both, { asks: d.id, isBack: true, heardBySession: true })
        // In their language only the model can ask it: their yes is to the option all the same.
        turn.unclear = option
      }
      turn.onUnheard = (d, to) => { if (!turn.spoken) void talk.askUnheard(turn, d, to) }
      turn.onOther = (d) => {
        if (turn.spoken) return
        if (talk.isTwice(turn, d.agent, heard)) return false
        code.push('they name something else as well, so it may not be to what was put to them: they are asked, and nothing is sent')
        void talk.askWhether(turn, d)
      }
      turn.onEnding = (order) => {
        if (turn.spoken) return
        if (talk.isTwice(turn, order.agent, order.words)) return false
        code.push('that ends a whole project, and nobody had put it to them: it is said back first, and nothing is sent')
        void talk.askEnding(turn, order, true)
      }
      turn.onShaky = ({ agents, message, words }) => {
        if (turn.spoken) return
        if (agents.length === 1 && talk.isTwice(turn, agents[0], message)) return false
        code.push('one of these words may have been heard wrong: they are asked first, and nothing is sent')
        const besides = message.trimEnd().endsWith('?') ? undefined : asksWith()
        void talk.finish(turn, agents.length === 1 ? tellSaid(talk.nameOf(agents[0]), message, talk.tongue) : crowdSaid(agents.length, message, talk.tongue), { ...(agents.length === 1 ? { offer: { agent: agents[0], words: message, ...(besides && { besides }) } } : { crowd: { agents, message, words } }), heardBySession: true })
      }
      const told = talk.justTold(turn)
      if (told && !(told.length === 1 && talk.isTwice(turn, told[0]!, heard))) turn.behind = { agents: told, asks: () => {
        if (turn.spoken) return
        code.push('they name nobody, and the model gives it to another than the one that has just got an order: they are asked, and nothing is sent')
        void talk.askBehind(turn, told)
      } }
      turn.onWhich = (message, some) => {
        if (turn.spoken) return
        code.push('they left it open which agent they mean: nothing is sent, and they are asked which one')
        // Their order stands until they say: the name alone finishes it.
        void talk.askWhich(turn, message, some)
      }
      turn.onCrowd = (order) => {
        if (turn.spoken) return
        code.push(`that is for ${order.agents.length} agents at once: they are asked first, with how many`)
        void talk.finish(turn, crowdSaid(order.agents.length, order.message, talk.tongue), { crowd: order, heardBySession: true })
      }
    })
    // They answered what they were asked, or gave an order. With no tool called for it, nothing was done.
    const acting = turn.acting && !isReported()
    let { maybe } = turn
    // With a decision before them, whatever is no question may be taken for an answer: "Okay, opening it now" is a claim then.
    /** "Yes, but is it tested?": that is answered, and the question put again behind it. */
    const isFirst = asked !== undefined && turn.points === undefined && asksFirst(heard, asked, talk.reader.agents())
    let strict = acting || maybe || (asked !== undefined && (!isQuestion(heard) || isFirst))
    // What an agent will do is only so once it was sent something. "Docs will add the overview" was said to "the docs one, use
    // topics", and nothing went. To who asks what comes next it may be news.
    const isStated = !isQuestion(heard) && !isForChief(heard) && !asksStatus(heard) && !asksPicture(heard) && !wantsMore(heard) && !asksBackground(heard)
    let isFact = isStated && !asked && !acting && !maybe && !wishesForWork(heard)
    /** An agent that they name may be the one that is to remind somebody. */
    const ofReminding = mentioned(talk.reader.agents(), heard).length ? '' : heard
    /** They want something passed on themselves. */
    let isOwnWish = acting || maybe || (isOrder(heard) && !isReported()) || wishesForWork(heard) || passesOn(heard)
    const isNamed = mentioned(talk.reader.agents(), heard).some(({ score }) => score >= NAMED)
    // None of their words shows an order, and there may be one all the same: "Otter, no more emojis." Another reader (orders.ts) is asked while the model answers, and waited for
    // where that called no tool and is about to state something, and where its tool would send: "Got it, no more emojis." was heard of an order that nobody got.
    // A question behind an order asks nothing of the order: "Otter paints the gate first, and has Ribbon anything new?" went nowhere, and they heard that Otter was at it (2026-12-31).
    // Only its mark makes a question sure: "ai" is "who" and "everybody", and "tất cả" is "tell me all" and "all of you".
    // "Can I have a summary from Otter?" asks for the thing, and heard how Otter stands (2026-12-31).
    const isFrom = wantsFrom(heard, mentioned(talk.reader.agents(), heard).map((one) => one.heard))
    const endsAsking = heard.trimEnd().endsWith('?'), hasBoth = endsAsking && isNamed && hasMoreParts(heard)
    /** "Cho Bống dùng lại phông cũ. Phông đó tên gì nhỉ?": a sentence of its own that names one, and asks nothing, or is an order as it stands. */
    const tellsFirst = (): boolean => hasBoth && sentences(heard).some((one) => isOrder(one) || (!isQuestion(one) && mentioned(talk.reader.agents(), one).length > 0))
    /** An order for an agent stands beside their question, or may. */
    const isBeside = (): boolean => hasBoth && (verdict ?? maybe)
    let isRead = !talk.orders || acting || maybe || turn.mayBeCall === true || isYesOrNo(heard) || (!isFrom && ((endsAsking && !hasBoth) || isForChief(heard) || (!isNamed && (asksStatus(heard) || asksPicture(heard) || asksBackground(heard))))), verdict: boolean | undefined
    const takeFor = (read_: boolean | undefined): void => {
      if (isRead) return
      const is = read_ !== false && isReported() ? false : read_
      isRead = true
      verdict = is
      // Nobody could say: an agent's name in it is enough to ask the model once more, and nothing sounds as if it was done. With a question mark it stays the question it was.
      if (!(is ?? (isNamed && (!endsAsking || tellsFirst()) && (besideAsk() === '' || toldBeside(true).length > 0)))) return
      maybe = strict = isOwnWish = turn.maybe = turn.isMaybeRead = true
      isFact = false
      if (is) turn.isFound = true
      code.push(is ? 'an order for an agent is in it: what sounds as if it was done is not said, unless a tool did it' : 'nobody could say whether an order is in it, and it names an agent: what sounds as if it was done is not said')
    }
    const reading = isRead ? undefined : talk.hasOrder(turn).then(takeFor)
    let waited: Promise<void> | undefined
    const read = (): Promise<void> => waited ??= isRead ? Promise.resolve() : new Promise((done) => {
      const timer = setTimeout(() => { takeFor(undefined); done() }, ORDER_WAIT_MS)
      void reading!.then(() => { clearTimeout(timer); done() })
    })
    /** Whether it is for somebody in the room whom they call by name. It had told them whom it reaches, and asked who that was. */
    const called = talk.forPerson(turn)
    let isCalling = called !== undefined, isToPerson = false, calling: Promise<void> | undefined
    const heardWho = (): Promise<void> => calling ??= inTime(called).then((is) => { isCalling = false; isToPerson = is === true && turn.isFound !== true })
    /** What they told Chief goes to an agent only where they were asked at once: a question about that, to an agent, is none that Chief asks later. */
    const offersAgain = (said: string): boolean => {
      // "Shall I ask Site how the demo pages are?" passes nothing on, and "Does Site know that?" is of theirs.
      const theirs = OF_TELLING.test(heard.normalize('NFC')) ? mentioned(talk.reader.agents(), heard).map(({ agent }) => agent.id) : []
      const to = said.endsWith('?') && OFFERS.test(said) ? mentioned(talk.reader.agents(), said).map(({ agent }) => agent.id).filter((id) => !theirs.includes(id)) : [], its = new Set(content(said))
      return to.length > 0 && talk.past.some((one) => {
        const offer = one.stands?.offer
        if (offer?.fact !== undefined) return to.includes(offer.agent) && content(offer.words).some((word) => its.has(word))
        return Date.parse(one.t) < talk.endedAt && isTold(one) && !isOrder(one.heard) && content(one.heard).filter((word) => its.has(word)).length > 1
      })
    }
    const sentBefore = isQuestion(heard) && (OF_DONE.test(plain(heard)) || asksStatus(heard) || asksPicture(heard) || mentioned(talk.reader.agents(), heard).length > 0) && talk.past.some((one) => took(one).length && turn.since - Date.parse(one.t) < LATELY_MS)
    // Of two orders in one breath the first has gone by then, and is none of this.
    const did = (): boolean => turn.sent.length > 0 || turn.did === true
    /** What they ordered of one agent beside their answer to another went to that one: the answer alone is not it. */
    const carried = (): boolean => (turn.orderToOne ? turn.sent.some(({ agent }) => agent === turn.orderToOne!.agent) || turn.did === true : did())
    /** All that stood beside their answer was the order that went: nothing is left to be answered. Asked for a word to it, the model told how that agent had stood before, right behind "Told Garden: print the trail map." (2027-01-01). */
    const isLeftSent = (): boolean => {
      const went = turn.sent.filter(({ ok }) => ok).map(({ agent, text }) => ({ agent, all: plain(text?.split('\n')[0] ?? '').split(' '), words: content(text?.split('\n')[0] ?? '') })).filter(({ words }) => words.length > 0)
      return turn.left !== undefined && sentences(turn.left).every((one) => {
        // By Friday, the price list too, or Lamp as well, which got their answer and not this: what did not go is left, and they hear of it.
        const its = content(one), its_ = went.filter(({ words }) => words.every((word) => its.includes(word))), known = new Set(its_.flatMap(({ agent, all }) => [...all, ...plain(talk.nameOf(agent)).split(' ')]))
        // Every word of it: "not", "now" and "first" are none of content's.
        return (!isQuestion(one) || ASKS_TO_TELL.test(plain(one))) && its_.length > 0 && plain(one).split(' ').every((word) => known.has(word) || ORDERS_IT.test(word))
      })
    }
    /** "Garden, print the map. Bakery, is the menu ready?": what is left beside the order is a question to Bakery, and Bakery got it. It had been offered once more, and a yes asked it twice (2027-01-02). */
    const isLeftAsked = (): boolean => {
      const asks = turn.left === undefined || turn.orderToOne ? [] : askedLeft(talk.reader.agents(), heard, []), said = sentences(turn.left ?? '')
      return asks.length > 0 && said.every((one) => asks.some(({ agents, words }) => plain(one).includes(plain(words)) && agents.every((id) => turn.sent.some(({ agent, ok, text }) => { const went = text?.split('\n')[0] ?? ''; return ok && agent === id && (shares(went, words) || isQuestion(went)) }))))
    }
    /** It asks for a yes to their own order, and adds nothing: not one of two agents, no time and no number. */
    const asksTheirs = (text: string): boolean => {
      const all = talk.reader.agents().filter(({ state }) => state !== 'gone' && state !== 'stopped'), named = mentioned(all, text), asks = sentences(text).filter((one) => one.endsWith('?'))
      const known = `Shall I? ${heard} ${crowdSaid(all.length, heard, talk.tongue)} ${named.length === all.length ? named.map((one) => one.heard).join(' ') : ''}`
      return asks.length > 0 && asks.every((one) => takesYes(one) && shares(one, heard) && within(one, known))
    }
    /** "We bought a clover green sofa": the only name in it is a word for a thing, and they wanted nothing. */
    const isOfAThing = (): boolean => { const names = mentioned(talk.reader.agents(), heard); return names.length > 0 && isStated && !isOrder(heard) && names.every((one) => namesAThing(heard, one.heard)) }
    const passesOver = (mark?: Marked): Promise<void> => {
      code.push(`they only told that, and wanted nothing sent${mark ? ': what it offers is asked' : ''}`)
      if (mark) return talk.finish(turn, '', { heardBySession: true, isModels: true, mark })
      talk.keep({ t: talk.iso(turn.since), heard, said: '' }, true)
      return talk.leave(turn, { as: 'room' })
    }
    /** The model had nothing to say: whether they are for Chief all the same. The judge's own word counts here, and not what else
     *  spoke for Chief: an agent may be called as a shelf is, and two people may talk of that. */
    const isMeant = async (): Promise<boolean> => {
      if (isGreeting(heard)) return false
      // With no verdict, a question about the very work just put to them still deserves an answer.
      const follows = asked && turn.isOurs && !turn.isOfRoom && !turn.isWhose && isQuestion(heard.replace(TAG, ''))
        && shares(heard, `${asked.question} ${asked.spoken} ${asked.topic ?? ''}`)
      if (!turn.isMine && (turn.isSure || follows || turn.isToChief)) {
        const odds = await talk.oddsOf(turn)
        if (odds === undefined ? turn.isNamed || follows || turn.isToChief : odds >= 0) turn.isMine = true
      }
      return turn.isMine === true
    }
    const background = asked && asksWhatFor(heard) ? await backgroundOf(asked) : undefined
    /** They ask why Chief would do that, and code had no reason that they have not heard. */
    const would: PutOf | undefined = turn.put?.how === 'view' ? turn.put : !turn.put && asked?.advice ? { of: asked.id, option: asked.advice.option, how: 'view' } : undefined, isWhy = asked !== undefined && would !== undefined && asksWhy(heard)
    /** They speak of none of their work: a song, the day, how Chief is. What waits is not brought up in a moment like that: they had asked
     *  for a song, and heard that a note was still waiting (2026-12-29). */
    const isChat = !acting && !maybe && !asksPicture(heard) && !asksStatus(heard) && !asksView(heard) && !asksDecided(heard) && !asksBackground(heard) && !wantsMore(heard) && !turn.isRefused
      && !mentioned(talk.reader.agents(), heard).length && wantsTopic(talk.waits(), heard) === undefined && talk.brief.near(heard, 2) === undefined
      && !(asked && shares(heard.replace(/\b(?:now|today|tonight|tomorrow)\b/giu, ' '), `${asked.question} ${asked.spoken} ${asked.options.join(' ')} ${asked.facts.join(' ')} ${asked.topic ?? ''}`)) && OF_THE_DAY.test(plain(heard)) && !(asked && OF_IT.test(plain(heard)))
    const isOfWork = !isChat || DID_YOU.test(plain(heard))
    /** Something to laugh at, and not a word beside it: "I'm tired, you decide." and "A joke on the page would be nice." are of what they were asked. */
    const isAside = isChat && ASKS_FUN.test(plain(heard))
    const its = talk.stretchOf(heard), stretch = its && await talk.stretchGiven(its)
    if (stretch) (turn.found ??= []).push(...stretch.lines)
    const namedNow = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
    // Of whom they name, or else of whom the two are talking, all that it wrote last: its line in the news ends in the middle of it.
    const ofWhom = !isQuestion(heard) || acting || !isOfWork || stretch ? [] : namedNow.length ? namedNow : talk.matterOf(turn)?.agents ?? []
    const nameOf_ = (agent: { id: string }): string => talk.nameOf(agent.id)
    // They want to hear the question of an agent that has no card: what it asked is given, whatever its last word was of.
    const whose = wantsRead(heard, talk.reader.agents(), false)?.of, isCarded = talk.decisions.open().some((d) => !isIdea(d) && (d.agent === whose || d.also?.some(({ agent }) => agent === whose)))
    const [written, last, asks] = await Promise.all([
      stretch || isStated || (strict && !isFirst) || !isOfWork || background || isWhy || asksPicture(heard) || asksStuck(heard) ? ([] as string[]) : beside(talk.reader, heard, { nameOf: nameOf_, now: talk.now(), before: turn.before }),
      lastOf(talk.reader, ofWhom, heard, { nameOf: nameOf_, shown: LAST_WORDS }),
      whose === undefined || isCarded ? ([] as string[]) : askedBy(talk.reader, whose, { nameOf: nameOf_ }),
    ])
    const wrote = last.filter((line) => !written.includes(line) && !asks.includes(line))
    if (wrote.length || asks.length) (turn.found ??= []).push(...wrote, ...asks)
    // What the page has not taken in of what they ask how it stands: the newest messages of those agents (part 6).
    const fresh = talk.freshOf(heard)
    const since: Since | undefined = fresh?.news.length || fresh?.unread.length ? {
      news: await Promise.all(fresh.news.map(async (agent) => ({ agent, messages: veiled(await talk.reader.read(agent.id, { limit: VEILED_BY })).slice(-SINCE_MESSAGES) }))),
      unread: fresh.unread.map((agent) => talk.nameOf(agent.id)),
    } : undefined
    const today = talk.brief.isFresh() ? talk.theirs : []
    // What is being talked of, where they name nobody: only an order leaves open which agent it is for.
    const matter = isQuestion(heard) && !acting && turn.points === undefined && !namedNow.length ? talk.matterOf(turn)?.agents.map(talk.nameOf) : undefined
    const talked = (): Talked => ({ asked: talk.onTable(), ...(matter && { matter }), past: talk.past, unheard: talk.unheard, theirs: today, unsaid: talk.unsaid, tongue: talk.tongue, behind: talk.behind(), background, isWhy, isAside, isBare: talk.now() < talk.bareUntil, written, wrote, asks, since, stretch, ...(talk.isQuiet() && { quietUntil: Math.max(talk.hushed?.until ?? 0, talk.begun.hush) }) })
    // One that is thought about ahead of the end of their words; any other has done so by now.
    const typed = early && talk.typedFirst(turn)
    if (typed) await typed
    // They went on meanwhile: the session is told nothing that it would take for said.
    if (signal.aborted || early?.signal.aborted) throw new SessionFailed('cancelled', true)
    const told = talk.brief.compose(turn, talked())
    if (early) early.isAsked = true
    if (turn.mayBeCall) told.text += `\nThis may be a call beside the Pro, or somebody else in the room, as it is in another language than they talk to you in: then write <say></say> and nothing more. Only where it answers what you had just asked, or speaks to you, is it yours.`
    talk.unheard = []
    talk.unsaid = []
    const isPicture = !stretch && asksPicture(heard), isOwners = !acting && !background && !told.view && (isPicture || asksStatus(heard))
    /** Its own view, once it has said it: what a "do that" is to. */
    const itsView = (said: string): PutOf | undefined => (isWhy ? would : told.view && asked ? { of: asked.id, option: viewOf(asked, said), how: 'view' } : undefined)
    /** It had nothing to say to words that nothing says were for it: "A ladder. No." It gave the room back to itself, and heard it for longer. */
    const isEcho = (one: string): boolean => !turn.isOurs && !did() && echoes(one, heard)
    /** Right behind Chief's open question, and nobody else is heard here: that is said to Chief, whatever the model makes of it, and is never met with silence. Who calls somebody by name,
     *  is further away than the person, or is the room's by the judge and all else that is known of it, speaks to somebody else. */
    const isToOpen = async (): Promise<boolean> => {
      if (!asked || turn.stands.asks !== asked.id || turn.forRoom || (turn.isOfRoom && !turn.isMine) || turn.isWhose || turn.isAcross || turn.mayBeCall || talk.mayBeHeard() || talk.isCrowded() || isGreeting(heard) || callsSomebody(heard, talk.reader.agents())) return false
      const odds = await talk.oddsOf(turn)
      return odds !== undefined && (turn.isMine === true || talk.weighs(turn, odds) >= 0)
    }
    /** With a word that asks: "The kettle is on?" only says it back. */
    const asksWith_ = (said: string): boolean => said.endsWith('?') && (isQuestion(said.replace(/\?+$/u, '')) || /(?:^| )(?:nào|gì|mấy|ai|đâu|bao nhiêu|which|what|who|when|where|how)(?= |$)/u.test(plain(said)))
    /** "Keep two for the calendar." is no order that did not go: it is said of the question. */
    const ofPart = asked && !isIdea(asked) && !isQuestion(heard) ? standsWith(asked, [{ heard, said: '' }], talk.tongue) : undefined
    const isToDo = ofPart === undefined && (isQuestion(heard) || isOrder(heard) || asksForIt(heard))
    /** "Save the wedding.", to "Delete the 9 old photo folders?", has the form of an order, and names a part of them: the judge says whether it does (touchesIt.ts). */
    let isOfIt_: Promise<boolean> | undefined
    const isOfIt = (d: Decision): Promise<boolean> => (isOfIt_ ??= isQuestion(heard) || asksToHear(heard) || TO_THEM.test(plain(heard)) || !talk.touches || lastingIn(d, d.yes) === undefined || whomTold(heard, talk.reader.agents()).length ? Promise.resolve(false)
      : talk.touches({ question: questionOf(d.spoken), options: d.options, heard, said: '' }, turn.signal).then((it) => it === true, () => false))
    /** They hear that it was heard, and what is still open: the question itself once, and no more than that it is. */
    const saysOpen = async (d: Decision): Promise<void> => {
      // "Got it." is no answer to a question, nor to an order.
      if ((isToDo && !await isOfIt(d)) || isIdea(d) || !await talk.still(d.id, STILL_MS)) return await talk.finish(turn, await lastWord(turn, isChat, unseen), { heardBySession: true })
      const isKnown_ = talk.put.has(d.id)
      code.push('they said that to the question that is open: they hear that it was heard, and that the question still is')
      talk.put.add(d.id)
      await talk.finish(turn, heardOpenSaid(d.spoken, isKnown_, talk.tongue), { heardBySession: true, asks: d.id })
    }
    /** They have heard the question that is before them, know what it is about, and do not ask to hear it. */
    const isKnown = asked !== undefined && !background && !talk.table?.broke && !asksToHear(heard) && !ASKS_IT.test(plain(heard)) && !asksTheQuestion(heard, talk.nameOf(asked.agent)) && talk.hasHeard(asked.id)
    /** It puts the question again that is before them, or brings up in small talk what waits. */
    const isIts = (one: string): boolean => asked !== undefined
      && ((one.endsWith('?') && !asksOwn(one) && within(one.replace(STILL, ''), `${asked.spoken} ${asked.question} ${asked.options.join(' ')}`)) || ((STILL.test(one) || isChat) && nearTo([asked], one, 2).length > 0) || (isChat && WAITING.test(one)))
    /** They were asked [d] a moment ago, or told all that it asks, in whatever words: one told in Chief's own had counted as never put to them, and its whole question was read out in place of a right answer (2027-01-01). */
    const knows = (d: Decision): boolean => talk.past.some((one) => talk.now() - Date.parse(one.t) < HEARD_MS && (one.stands?.asks === d.id || one.stands?.several?.includes(d.id) === true || (one.said !== '' && isAllTold(d, one.said, talk.nameOf(d.agent)))))
    /** They ask something about [d], and not for its question, nor what Chief would do. */
    const asksAbout = (d: Decision): boolean => isQuestion(heard) && (asksOfIt(heard, d) || (asksFact(heard) && WHICH_OF_THEM.test(plain(heard)))) && !asksToHear(heard) && !ASKS_IT.test(plain(heard)) && !asksTheQuestion(heard, talk.nameOf(d.agent)) && !asksWhatWaits(heard) && !asksAgain(heard) && !asksMore(heard) && !asksOptions(heard) && !asksView(heard) && !asksForIdea(heard)
      && !asksTaste(heard) && !asksOwnMind(heard) && !asksStatus(heard) && !namesTwoWays(heard) && wantsRead(heard, talk.reader.agents(), true) === undefined
    /** All that the model says to that is the question, which they know: whose it is. That answers nothing. */
    // "What do you mean?" has no word of it, and "So, flat?" is of one way alone.
    const puts = (one: string, d: Decision, words: string): boolean => one.endsWith('?') && content(one).length > 0 && within(one.replace(STILL, ''), words) && (namesTwoWays(one) || !namesTwoWays(d.spoken))
    const onlyReads = (text: string): Decision | undefined => {
      const all = sentences(text)
      if (!all.some((one) => one.endsWith('?')) || acting || maybe || background) return undefined
      return (asked ? [asked] : talk.decisions.open()).find((d) => {
        const its = sentences(d.spoken).map(plain), words = `${d.spoken} ${d.question} ${d.options.join(' ')} ${talk.nameOf(d.agent)}`
        return !isIdea(d) && !isUntold(d) && all.every((one) => its.includes(plain(one)) || puts(one, d, words)) && asksAbout(d) && knows(d)
      })
    }
    /** What it says of the past, with its day. */
    const ofThen = (one: string): string | undefined => {
      const found = talk.brief.journal(turn.past)
      if (!found.length) return one
      const page = talk.notes.page()
      const sources = [...talk.brief.sources(asked).filter(line => line !== page), ...written, ...turn.found ?? []]
      return dated(one, { found, sources, page, now: talk.now(), tongue: talk.tongue, said: turn.words, asked: heard, followUp: !turn.past })
    }
    /** "Em" and "anh": Chief has no such words of its own (pronouns.ts). */
    const hasPair = (one: string): boolean => talk.tongue === 'vi' && saysPair(one)
    /** It tells of a question that waits, and that nobody has put to them: code reads it to them in its own words, and it was heard twice (2026-12-31). */
    const isOfOpen = (one: string): boolean => !asked && !did() && nearTo(talk.decisions.open(), one, 3).length > 0
    /** [one] may be said before the rest is there: it passes all that the whole would have to. A question is said last. */
    /** It says that somebody has not told it: code looks in what they wrote before that is said. "Bakery hasn't said." was untrue in 3 of 4 (2026-12-31). */
    const isUnsaid = (one: string): boolean => ofWhom.length > 0 && !one.endsWith('?') && leavesUntold(one, names_())
    const mayBegin = (one: string): boolean => !isEcho(one) && !isOfOpen(one) && talk.withoutOthers(turn, one) === one && !isIts(one) && !one.endsWith('?') && !saysUnseen(one) && !isUnsaid(one) && one.length <= MOST_LETTERS && !hasPair(one) && (talk.tongue === 'en' ? !wrongTongue(one, 'en') : tongueOf(one) === 'vi') && !(isOwners && notPlain(one, heard)) && (!turn.past || ofThen(one) === one)
      && !(background && [asked!.spoken, turn.before].some((said) => said !== '' && saysAgain(one, said, alike, SAME_AGAIN)))
    /** Whether each sentence that it writes is so, as far as it is known: none may have them think that something went which did not (claims.ts). */
    const reads = new Map<string, Read>()
    /** It was told that it sent nothing just now: what it says of a sending then is of one before, where there was one. "I've asked Stock." had passed for that at once, on every day on
     *  which something had gone to anybody, and Stock was not asked. */
    let isToldSo = false
    /** How an agent that they ask about stands is no claim of Chief's. Where the last that went there waits still, or did not reach it, it is read: "Docs has the new time." would be untrue. */
    const isItsState = (said: string, one: string): boolean => {
      const nameOf = nameIn(), its = acting || maybe ? undefined : talk.reader.agents().find(({ id }) => tellsItsState(said, one, nameOf(id)))
      const last = its && talk.past.findLast(({ sent }) => sent?.some(({ agent }) => agent === its.id))?.sent!.filter(({ agent }) => agent === its.id)
      return its !== undefined && (last ? last.every(({ ok, held, asks }) => ok && !held && !asks) : !/(?:^| )(?:get|got|receive|received|have|has|using)(?= |$)/u.test(plain(said)))
    }
    /** What it has an agent say, that this agent did not write (quotes.ts). */
    const misquoted = new Map<string, { who: string[]; wrote: string[] }>()
    const quotes = new Map<string, Read>()
    /** What those agents wrote of late and what was noted of them, with all that the model itself was shown: an older message is known to it, and was held against it as made up. */
    const wroteOf = async (who: string[]): Promise<string[]> => {
      const its = talk.reader.agents().filter(({ id }) => who.includes(talk.nameOf(id)))
      const names = who.map(plain), isOf = (line: string): boolean => names.some((name) => ` ${plain(line)} `.includes(` ${name} `)), isTheirs = (line: string): boolean => /(?:^|· |  )(?:\S+ )*?they wrote to /u.test(line.split('"')[0]!)
      const shown = [...talk.notes.page().split('\n').filter(isOf), ...[...written, ...wrote, ...turn.found ?? []].flatMap((one) => one.split('\n'))].filter((line) => line.trim() !== '' && !isTheirs(line))
      const wrote_ = await Promise.all(its.map(async ({ id }) => {
        const from = its.length > 1 ? `${talk.nameOf(id)}: ` : ''
        // With what they asked it: that tells what of its words is never said aloud.
        const all = await talk.reader.read(id, { limit: QUOTED_MESSAGES * 3 }).catch(() => [])
        return [...talk.decisions.all().filter((d) => d.agent === id).slice(-QUOTED_ASKS).flatMap((d) => [d.spoken, ...d.facts]), ...veiled(all).filter(({ from }) => from === 'agent').slice(-QUOTED_MESSAGES).map(({ text }) => text)].map((one) => `${from}${outward(one, { most: QUOTED_LETTERS, asks: asksIn(one), flat: true })}`)
      }))
      return [...new Set([...shown.slice(-QUOTED_LINES).map((one) => outward(one, { most: QUOTED_LETTERS, flat: true })), ...wrote_.flat()])]
    }
    /** They asked for it word for word, and so it stands in what the model was shown or Chief has just said: true words were struck for what they tell of (2027-01-01). "I told Ribbon: …" says more
     *  than that, and is read as ever. */
    const isJustSo = (sentence: string): boolean => {
      if (acting || maybe || turn.sent.length || !asksJustSo(heard)) return false
      const said = plain(sentence.replace(/\[\w+\]\s*/g, '')), lead = names_().map((name) => new RegExp(`^${plain(name)} (?:wrote|said|says|viết|nói) `, 'u').exec(said)?.[0]).find(Boolean) ?? '', one = said.slice(lead.length)
      return one.split(' ').length >= 2 && [...written, ...wrote, ...turn.found ?? [], ...talk.past.slice(-3).map(({ said }) => said)].some((its) => ` ${plain(its.replace(/\[\w+\]\s*/g, ''))} `.includes(` ${one} `))
    }
    const nameIn = (): ((id: string) => string) => { const own = handles(talk.reader.agents()); return (id) => own.get(id) ?? 'it' }
    /** What went to whom before this turn: what came of it may come while the answer is written. */
    const went_ = (): Went[] => wentTo(talk.past, nameIn(), talk.now())
    /** [one] without a word of an order that never went. */
    const asGone = (one: string): string => (!saysAsTold(one) || (did() && !turn.words) ? one : withoutTold(one, went_(), names_()))
    /** What an agent wrote, as the model was shown it, and what Chief said last: none that asks, or tells of a sending. */
    const lastKnown = (): string[] => [...[...written, ...wrote].flatMap((one) => [...one.matchAll(/ · said: "([^"\n]+)"/gu)].map(([, its]) => its!)), ...talk.past.slice(talk.past.findLastIndex(({ sent }) => sent?.length) + 1).slice(-3).map(({ said }) => said)].flatMap((text) => sentences(text)).filter((text) => !text.endsWith('?') && onlyTells(talk.feelings.words(text)) && !/(?:^| )(?:not|n t|(?:is|are|was|were|do|does|did)n t|maybe|perhaps|would|should|could|might|if|không|chưa|có thể|nếu)(?= |$)/u.test(plain(text)))
    /** Who was ever told anything, and the orders of which nothing went to somebody: once for all the pieces that an answer comes in, as long as nothing was added to the talk. */
    const recordOf = (): NonNullable<typeof record> => {
      if (record?.past === talk.past) return record
      const { past } = talk, agents = talk.reader.agents(), nameOf = nameIn(), at = talk.now()
      let fell: Fell[] | undefined
      return record = { past, ever: everTold(past, nameOf), fell: () => fell ??= fellOf(past, nameOf, names_(), at, (who) => agents.find(({ id }) => nameOf(id) === who)?.personAt) }
    }
    let record: { past: readonly Exchange[]; ever: string[]; fell: () => Fell[] } | undefined
    /** Whether each sentence is so: of what went, and of what it has an agent say. */
    const readOf = (sentence: string): Read => {
      const one = sentence.replace(/\[\w+\]\s*/g, '').trim(), left = did() || talk.delivery.isSending?.() ? one : leftToJudge(one, (part) => { if (!mayBeUntold(part)) return false; const { ever, fell } = recordOf(); return tellsNotWent(part, turn.left ?? heard, went_(), names_(), ever, { near: one, fell }) }, (part) => quotedIn(part, names_()).length > 0)
      const its = left === '' || isJustSo(sentence) ? IS_SO : claimOf(left === one ? sentence : left), who = talk.wroteSo === undefined || did() ? [] : quotedIn(left, names_())
      if (!who.length) return its
      const had = quotes.get(one)
      if (had) return had
      const both: Read = { word: Promise.all([its.word, wroteOf(who).then(async (wrote) => {
        // That it is there, and where, is so: what it is the judge does not see.
        const isIts = (saysKept(one) && wrote.some(hasLeftOut)) || await talk.wroteSo!({ asked: heard, sentence: left, who, wrote }, signal)
        if (!isIts) misquoted.set(one, { who, wrote })
        return isIts
      })]).then(([isSo, isIts]) => both.isSo = isSo && isIts) }
      quotes.set(one, both)
      return both
    }
    /** It settles a question that still waits, in the words that they picked it with, and nothing went. */
    const isUnsent = (one: string): boolean => asked?.options.some((option) => ` ${plain(one)} `.includes(` ${plain(bareOption(option))} it is `)) === true
      || (!isQuestion(heard) && ((asked !== undefined && (isYes(heard) || saysTheOther(heard)) && settlesOn(one, asked.options)) || (shares(heard, one) && [...(asked ? [asked] : []), ...talk.decisions.open()].some((d) => settlesOn(one, d.options)))))
    /** They only want to know something, and nothing of Chief's waits for their yes. To "Did Kite get the new time?" the agent's own deed says that word went there, and "How about Docs paints it red?" is an order. Nor while an agent's question is before them or an order waits for their yes: "The sale opens tonight." sounds as if that had its answer. */
    const isPlainAsk = asked === undefined && wantsAnswer(heard) && !asksWhether(heard) && !isOrder(heard) && !asksNicely(heard) && !proposes(plain(heard)) && !asksOfSending(heard) && !acting && !turn.mayBeCall && turn.waits === undefined && talk.lapsed === undefined && !turn.second && !turn.put && !turn.stands.offer && !turn.stands.crowd && !putsOwn(turn.stands)
    /** They want nothing done, and nothing waits for their word that [one] would sound like: where nobody could say in time whether it claims a sending, it is heard (claims.ts). So is what it says to a question
     *  beside an order that went. */
    const isOnlyAsked = (one: string): boolean => (did() ? turn.left !== undefined && onlyAsks(turn.left) && wantsAnswer(turn.left) : (onlyAsks(heard) || onlyAsks(turn.whole ?? heard)) && (wantsAnswer(heard) || wantsAnswer(turn.whole ?? heard)) && !proposes(plain(heard)) && !acting && !maybe && !turn.mayBeCall && turn.waits === undefined && talk.lapsed === undefined && !turn.second && !turn.put && !turn.stands.offer && !turn.stands.crowd && !putsOwn(turn.stands))
      && !(asked && nearTo([asked], one, 1).length)
    /** Asked once for each. What became of something that was sent now is said by code alone. */
    const claimOf = (written: string): Read => {
      const none = did() || talk.delivery.isSending?.() ? [] : noneWentTo(written)
      if (!none.length) return judged(written)
      const key = `none\n${written}`, had = reads.get(key)
      if (had) return had
      const its: Read = { word: Promise.all(none.map(async ({ id, of }) => isWrittenThere(of, (await Promise.all((['person', 'other'] as const).map((by) => talk.reader.read(id, { limit: QUOTED_MESSAGES, by }).catch(() => [])))).flat(), talk.now()))).then(async (all) => its.isSo = all.every(Boolean) && await judged(written).word) }
      reads.set(key, its)
      return its
    }
    /** Those that [written] says were told something, and got nothing of late. The judge has only the words, and let it through where Chief was offline and nothing had gone (2027-01-02). */
    const noneWentTo = (written: string): Array<{ id: string; of: string }> => {
      const one = written.replace(/\[\w+\]\s*/g, '').trim()
      if (!mayTell(one)) return []
      const all = names_(), isNamed = all.some((name) => ` ${plain(one)} `.includes(` ${plain(name)} `))
      // "How are Kite and Site?" "Both were told to hold on."
      const told = toldIn(isNamed ? one : `${all.filter((name) => ` ${plain(heard)} `.includes(` ${plain(name)} `)).join(' and ')}: ${one}`, all, asksOfSending(heard) || /(?:^| )(?:reach|went|gone|go)(?= |$)/u.test(plain(heard)))
      // "Site says Kite was told to paint it." is Site's word, and read as such.
      if (!told.length || quotedIn(one.slice(0, /(?<!\p{L})(?:told|asked|was to|nhắn|bảo)(?!\p{L})/iu.exec(one)?.index), names_()).length) return []
      const got = gotOfLate(talk.past, talk.decisions.all(), talk.now())
      return !got ? [] : told.flatMap(({ who, of }) => { const its = talk.reader.agents().find(({ id }) => talk.nameOf(id) === who); return its && !got.has(its.id) ? [{ id: its.id, of }] : [] })
    }
    const judged = (written: string): Read => {
      const one = written.replace(/\[\w+\]\s*/g, '').trim(), said = turn.left ?? heard, key = `${said}\n${one}`
      if (!did() && !isQuestion(heard) && promisesEach(one)) return NOT_SO
      // "Folded it is, and did you want the gold edge too?", "Going with the dice.", and nothing had gone: the reader took the one for a question, and let the other through (2026-12-31, 2027-01-01).
      if (!did() && isUnsent(one)) return NOT_SO
      if (!talk.claims || ONLY_ASKS.test(one) || (sentBefore && isToldSo) || (did() && !turn.left)) return IS_SO
      // What code did, or knows that it did not: "Back on, and listening." was struck as done by nobody, and of an order that fell they never heard (2027-01-01).
      if (turn.speaksUp && isBack(one, names_())) return IS_SO
      // What the record of what went bears out, and the pick that they ask for: true words had been thrown away as a claim.
      const went = acting || maybe ? [] : went_(), isNoneOpen = !turn.second && !turn.stands.offer && !turn.stands.crowd
      if (isNoneOpen && hasItNow(one, said, went, (who) => { const its = talk.reader.agents().find(({ id, state }) => state === 'working' && talk.nameOf(id) === who); return its && talk.brief.line(its) })) return IS_SO
      if (!acting && !maybe && (tellsWhatWent(one, said, went) || (asked !== undefined && givesView(one, said, asked.options, names_())))) return IS_SO
      // "Docs hasn't said how many pages it has.", to who asked just that, says of nothing that it was done: it was taken out, twice, and they heard "I have no answer to that." (2026-12-31)
      if (asksFact(said) && !/[,;:–—]|\bI\b/u.test(one) && saysUntold(one, names_())) return IS_SO
      if (isItsState(said, one)) return IS_SO
      // Nor does "Nobody has said anything about the flat one.", to who asked just of that one.
      if (typeof turn.points === 'object' && /^(?:nobody|no one|nothing|chưa (?:có )?ai) (?!.*[,;:–—])/iu.test(one)) return IS_SO
      if (isPlainAsk && !maybe && said === heard && (!mayClaim(one) || needsNoJudge(heard, one))) return IS_SO
      // To "Who are they for?": nothing in it is new to them, and nothing of it sounds sent.
      if (isQuestion(heard) && mayTellOfOrder(one) && tellsOfOrder(one, went, names_())) return IS_SO
      if (isOnlyAsked(one) && onlyTells(one) && standsIn(one, lastKnown())) return IS_SO
      const had = reads.get(key)
      if (had) return had
      const from = talk.now(), its: Read = { word: talk.claims({ said, sentences: [one], ...(isOnlyAsked(one) && { onlyAsked: true as const }) }, signal).then((open) => { turn.checkMs ??= talk.now() - from; return its.isSo = open.length > 0 }) }
      reads.set(key, its)
      return its
    }
    /** What the voice makes already, and nobody has heard. */
    let made: string | undefined
    const unmake = (): void => {
      if (made !== undefined) talk.voice.make()
      made = undefined
    }
    const names_ = (): string[] => { const agents = talk.reader.agents(), own = handles(agents); return agents.map(({ id }) => own.get(id)!) }
    // A word before a sentence is an answer only to who asked whether it is so. With others near none is said: their Chief takes it for theirs.
    const hearsYes = asksWhether(heard) && !talk.mayBeHeard() && !talk.isCrowded()
    /** The first sentence that may be said, as soon as it stands there whole and is known to be so: the rest can take seconds more. */
    /** What it is asked for is an offer alone: nothing that it writes is said. */
    let onlyOffers = false
    const begins = (written: Written): void => {
      if (onlyOffers) return
      const { soFar, besideTool } = written
      if (anew) return
      // Beside a tool, or with a decision before them, also one they have not heard yet, it may say what its tool then refuses: those are heard whole first.
      // While it is quiet it is read to its end first: what it offers behind it is left out.
      if (turn.hush !== undefined || talk.isQuiet() || (!isQuestion(heard) && (turn.second || turn.put || putsOwn(turn.stands))) || (!turn.isPlain && !isQuestion(heard) && mayNotBeAlone(heard)) || pastQuestion || namesPast(heard) || talk.brief.journal().length || turn.spoken || turn.words || besideTool || (((asked && !turn.isPlain) || acting || maybe || turn.isRefused) && !did()) || (turn.sent.length > 0 && !turn.left)) return
      if (hearsYes) turn.front = yesInFront(wholeSoFar(soFar).map((one) => talk.feelings.words(one)).join(' '))
      const first = wholeSoFar(soFar).map((one) => asGone(withoutAnswer(talk.feelings.words(one)))).find((one) => /\p{L}/u.test(one) && !isAnswerAlone(one) && !asksForHands(one) && !isBareNoted(one) && !promisesReminder(one, ofReminding) && !promisedAsk(one, names_()) && !asksOnlyWhom(one, names_()) && readOf(one).isSo !== false)
      if (!first || !mayBegin(first)) return
      turn.firstAt ??= talk.now()
      const its = readOf(first)
      // Its voice takes about as long as the word on it: one after the other, an answer began half a second later (measured with the real model, 2026-12-31).
      if (made !== first && turn.likely === undefined && !(its.isSo && isTheirs)) {
        made = first
        talk.voice.make(first, turn.clip, turn.front)
      }
      // Nor before it is known whether an order is in their words, which nothing was done with.
      if (!isRead) {
        if (!written.waitsForOrder) void read().then(() => {
          if (maybe && made === first) unmake()
          if (!written.isOver) begins(written)
        })
        written.waitsForOrder = true
        return
      }
      // Nor before it is known whether they spoke to somebody in the room.
      if (isCalling) {
        if (!written.waitsForWho) void heardWho().then(() => {
          if (isToPerson && made === first) unmake()
          if (!written.isOver) begins(written)
        })
        written.waitsForWho = true
        return
      }
      if (isToPerson) return
      if (!its.isSo) {
        // Where it is not, nobody ever hears it, and the next one gets its chance.
        if (written.waitsFor !== its) void its.word.then((isSo) => {
          if (!isSo && made === first) unmake()
          if (!written.isOver) begins(written)
        })
        written.waitsFor = its
        return
      }
      if (!isTheirs) return
      made = undefined
      turn.words = first
      talk.begin(turn, first, { put: itsView(first) })
    }
    /** What it says to "No. The telescope." nobody hears before it is known that it does nothing with it. */
    const anew = asked ? undefined : talk.putsOther(turn)
    /** They may hear what it writes, and what there is of it before that. */
    let isTheirs = !early, written_: Written | undefined
    /** That nobody has said it, and code's own offer to ask who would know: kept as it is made. */
    let offers: Stands['offer']
    /** [what] they asked. Beside an order of theirs that went it is the rest of what they said: a yes to it had sent the agent both. */
    /** Of what stood beside the order only what they ask: an order for nobody went to the one that is asked, by the yes to that. */
    const asksOnly = (left: string): string => sentences(left).filter((one) => one.endsWith('?') || isQuestion(one)).join(' ') || left
    const unseen = (what: string, words?: string): string => { const left = turn.left !== undefined && did() && (what === heard || what === turn.left) ? turn.left : undefined, its = talk.unseen(left === undefined ? what : asksOnly(left), words, turn); offers = its.offer; return its.text }
    /** Only a mark with this is an offer of its own. It stands at the end of each request, so that all before it stays as it was, and is shown to nobody. */
    const offerCode = talk.talking?.offerCode ?? newCode(), show = talk.trace.words
    const ask = async (words: string, timeoutMs = DELIVERY_MS): Promise<{ text: string; claimed: boolean; /** What was taken out as it had them think that something went. */ struck: string; isReminder?: boolean; isMarked: boolean; /** Nothing but that it has heard. */ isNoted?: boolean; isLost?: boolean; isUndated?: boolean; mark?: Marked }> => {
      const how = { ...heardFirst(talk.tongue, (why) => {
        turn.isWriting = false
        code.push(`${why === 'vain' ? 'it went on with a tool that was of no more use' : 'it wrote what it thought instead of an answer'}: it was stopped, and told to answer`)
      }), vain: goesNoFurther(turn, talk.tongue) }
      const live = show?.(step), written: Written = { soFar: '', besideTool: false }
      try {
        const reply = await talk.session.ask(`${withoutTags(words)}\n${codeLine(offerCode)}`, {
          begins: how, timeoutMs, signal: AbortSignal.any([signal, turn.over.signal, ...(early ? [early.signal] : [])]), ...(live && { onWords: (soFar: string) => live(withoutCode(withoutOffers(soFar), offerCode)) }), onCalls(calls) {
            turn.calls = calls
            // Asked anew: what this one wants done need not wait. A call of the one that was dropped may still come until now.
            if (!early) turn.mayAct = turn.lastWords?.same
            else if (calls.all.length) early.comes()
          },
          onText(...soFar) {
            turn.isWriting ||= soFar[0].trim() !== ''
            early?.writes(soFar[0])
            ;[written.soFar, written.besideTool] = soFar
            for (const one of wholeSoFar(soFar[0])) readOf(asGone(withoutAnswer(talk.feelings.words(one))))
            if (!isTheirs) written_ = written
            begins(written)
          },
        })
        if (did() || turn.isRefused) isRead = true
        await read()
        const heardOf = reply.run ? hearRun(turn, reply.run).said : aloud(reply.text).said
        if (hearsYes) turn.front = yesInFront(talk.feelings.words(heardOf ?? ''))
        const { text: whole, out } = byVoice(sayable(withoutAnswer(talk.feelings.words(heardOf ?? '')), 1_000))
        const all = sentences(whole).map(asGone), areSo = await Promise.all(all.map((one) => readOf(one).word)), isQuote = (one: string): boolean => misquoted.has(one.replace(/\[\w+\]\s*/g, '').trim()), claimed = all.some((one, i) => !areSo[i] && !isQuote(one)), said = all.filter((_, i) => areSo[i]).join(' ')
        for (const one of out) code.push(`took out "${one}": Chief is always voice, and sends nobody to a tap or a screen`)
        for (const [i, one] of all.entries()) if (!areSo[i]) code.push(`took out "${one}": ${isQuote(one) ? 'that agent did not write so' : 'nothing was sent or done'}`)
        // A question of the model's own cannot turn news into an instruction.
        const line = isFact && !did() ? sentences(said).filter((one) => !offersToAsk(one)).join(' ') : said
        const once_ = isOwnWish ? line : sentences(line).filter((one) => !offersAgain(one)).join(' ')
        if (once_ !== line) code.push('it offers once more to tell an agent what they had told Chief: that was asked in its talk, and never again by Chief itself')
        const bare = /^[\s.–—-]*$/.test(once_) ? '' : once_, then = bare ? ofThen(bare) : bare, text = then ?? ''
        if (then !== bare) code.push(then === undefined ? 'it told what was with no day, or as if it were so now: none of that is said' : 'it told what was: the day is said with it, by code')
        let mark = markIn(reply.text, offerCode)
        if (mark && mark !== 'broken' && !isOwnWish && offersAgain(`Tell ${mark.to}: ${mark.words}?`)) {
          code.push('it offers once more to tell an agent what they had told Chief: that was asked in its talk, and never again by Chief itself')
          mark = undefined
        }
        // Only an empty mark says that it means to be silent: a path, a link or a thought of its own that is left out is an answer that failed.
        return { claimed, struck: all.filter((_, i) => !areSo[i]).join(' '), isReminder: promisesReminder(whole, ofReminding), isNoted: isBareNoted(whole), text, isUndated: then === undefined, isMarked: heardOf !== undefined && (text !== '' || then === undefined || claimed || line !== said || talk.feelings.words(heardOf).trim() === ''), isLost: reply.run?.strayed, mark }
      } catch (error) {
        if (error instanceof SessionFailed) hearRun(turn, error.run)
        if (turn.over.signal.aborted && !signal.aborted && error instanceof SessionFailed && error.kind === 'cancelled') throw new SessionFailed('timeout', error.given, error.run)
        throw error
      } finally {
        written.isOver = true
        turn.isWriting = written_ = undefined
      }
    }
    if (background) code.push('they do not know what it is about: the model was given what the agent was asked, and what it wrote')
    const step = talk.trace({ kind: 'talk', title: turn.isGuess ? `They paused: ${heard}` : `Answering: ${heard}`, ...(from && { from: [from] }), prompt: 'talk', in: told.text, ...(asked && { decision: asked.id }), ...(early && { early: 'begun' as const }) })
    void early?.isTheirs.then((is) => talk.trace(is ? { id: step, from: [turn.step], early: 'stood' } : { id: step, title: `Dropped: ${heard}`, early: 'dropped' }))
    onceTheirs(() => { turn.step = step })
    if (told.view) code.push('they ask what Chief would do, so the model was told its own pick')
    if (isWhy) code.push('they ask why Chief would do that, and have heard its reason: the model finds what is behind it')
    if (acting) code.push('they gave an answer or an order: only a tool can carry it out')
    else if (maybe) code.push('that looks like an order: what sounds as if it was done is not said, unless a tool did it')
    // How many wait for them comes first, and from what is there: the model spoke of other things with five waiting.
    if (isPicture && !acting) onceTheirs(() => {
      code.push('they ask for the whole picture: how many decisions wait is said first, counted by code')
      talk.begin(turn, countSaid(topicsSaid(talk.waits(), talk.tongue), talk.behind(), talk.tongue))
    })
    const { theirs } = talk.brief.cannot()
    if (asksStuck(heard) && theirs.length && !acting) onceTheirs(() => {
      code.push('they ask who is stuck: those that wait for them are named first, by code')
      talk.begin(turn, stuckSaid(theirs.map(talk.nameOf), false, talk.tongue))
    })
    for (const one of [signal, early?.signal]) one?.addEventListener('abort', unmake, { once: true })
    onceTheirs(() => {
      isTheirs = true
      if (written_) begins(written_)
    })

    /** A word more on the same answer. A conversation that was begun anew meanwhile has neither the question nor their words: it is told all of it first. */
    const askMore = (more: string, timeoutMs?: number): ReturnType<typeof ask> => {
      if (!talk.brief.isFresh()) return ask(more, timeoutMs)
      code.push('the conversation was begun anew meanwhile: it is told all of it again')
      const { text } = talk.brief.compose(turn, { ...talked(), unheard: talk.past.slice(-EXCHANGES) })
      talk.unheard = []
      return ask(`${text}\n\n${more}`, timeoutMs)
    }
    /** The same with no tool to choose: nothing is sent or looked up by it. */
    const askPlain = async (more: string, timeoutMs?: number): ReturnType<typeof ask> => {
      turn.isPlain = true
      try { return await askMore(more, timeoutMs) } finally { turn.isPlain = false }
    }
    /** They have heard nothing yet, or no more than that it takes a moment. */
    const isBare = (): boolean => !turn.words && !turn.spoken && !did() && (!turn.clip || turn.clip.text === turn.held)
    /** They spoke to somebody else. That gets no answer, and what is left of the time to speak goes on. */
    const leaves = async (why: string): Promise<void> => {
      await talk.leave(turn, { as: 'room', why: `${why}: ${turn.clip ? 'the clip ends, and the talk with it' : 'nothing is said, and they are not listened to for longer'}`, ends: true })
    }
    /** Those of [says] that are so by what it was told. */
    const bearsOut = async (says: string[], unsaid: string[] = []): Promise<string[]> => (says.length && talk.bears ? await talk.bears({ asked: heard, told: [...talk.brief.sources(asked), written.join('\n'), ...turn.found ?? []], sentences: says }, signal) ?? unsaid : [])
    let isWritten: (text: string) => void = () => {}
    const asksToo = asksWith(), writes = new Promise<string>((done) => { isWritten = done })
    if (asksToo !== undefined) turn.answer = async () => {
      const its = mentioned(talk.reader.agents(), heard).reduce((words, one) => words.replaceAll(one.heard, ' '), plain(sentences(heard).filter((one) => !asksToo.includes(one)).join(' ')))
      const says = sentences(await writes).filter((one) => !one.endsWith('?') && !shares(one, its))
      // Where nobody could judge it, what speaks of what they asked is said, as to a question by itself ("closes" to "close"). "Sent." speaks of the order.
      const theirs = new Set(content(asksToo).map((word) => word.slice(0, 4)))
      return (await bearsOut(says, says.filter((one) => content(one).some((word) => theirs.has(word.slice(0, 4)))))).join(' ')
    }
    let reply: Awaited<ReturnType<typeof ask>>
    // Who wants to know something is answered from what stands before the model, with no tool: the first sentence is there within a second.
    turn.isPlain = turn.points !== undefined || wantsAnswer(heard, asked !== undefined) && !acting && !maybe && !turn.mayBeCall && !turn.earlier && !pastQuestion
    try {
      reply = await ask(told.text)
    } catch (error) {
      // It died in the middle: a new one is told everything and asked again, but nothing is sent twice (Turn.done).
      if (!(error instanceof SessionFailed) || error.kind !== 'crashed' || signal.aborted) throw error
      code.push('Claude Code ended in the middle: a new one was told everything, and asked again')
      reply = await ask(talk.brief.compose(turn, { ...talked(), unheard: talk.past.slice(-EXCHANGES) }).text)
    }
    isWritten(reply.text)
    // A question that code is making comes first: what the model wrote had gone out in its place, where an order of the same breath was sent on the way.
    await turn.asking
    // What is not for Chief, or has its answer from code, has none here.
    early?.comes(!turn.calls?.all.length)
    // What is said only once it is whole has its voice made as well: they wait for the microphone, and not for that behind it.
    if (early && !isTheirs && made === undefined && turn.likely === undefined && turn.hush === undefined && !talk.isQuiet()) {
      const first = beginningOf(reply.text)
      if (first && !isOfOpen(first)) {
        made = first
        talk.voice.make(first, undefined, turn.front)
      }
    }
    if (early && !await early.isTheirs) return
    if (called && isBare()) {
      await read()
      await heardWho()
      // Also the first behind their tap, which code had for Chief.
      if (isToPerson && isBare()) { turn.isToChief = turn.isMine = undefined; return await leaves('they call somebody in the room by name, and that was for them') }
    }
    // An empty look back cannot support an answer about those days, even if today has news. One that says itself that there is nothing is heard as it is.
    const missing = pastQuestion && !acting && !maybe && !did() && !turn.spoken && !turn.hasFound && !turn.past?.length && !written.length
      && !(reply.text && sentences(reply.text).some(tellsOfNone) && sentences(reply.text).every((one) => one.endsWith('?') || tellsOfNone(one)))
      ? missingTime(heard, talk.tongue) : undefined
    if (missing) {
      code.push('there is no record of the time they asked about')
      // Behind a yes to an agent, "did we not pay that last week?" is that one's to tell.
      return talk.finish(turn, missing, { heardBySession: true, asks: asked?.id, ...(turn.also?.stands && { isModels: true as const }) })
    }
    /** The question again for an answer: that its agent has not said it, which has code look for it, and then ask (`whoKnows`). */
    const isNoAnswer = (): boolean => {
      const its = did() || turn.spoken || turn.words || reply.mark ? undefined : onlyReads(reply.text)
      if (!its) return false
      code.push('it only read them the question again, which they know: that is no answer to what they ask of it')
      if (!asked) talk.table = { id: its.id, at: talk.now() }
      reply.text = untoldSaid(talk.nameOf(its.agent), talk.tongue)
      return true
    }
    const readsAgain = isNoAnswer()
    if (turn.isPlain) {
      turn.isPlain = false
      // Only where nothing it was given tells that does it look, and they hear at once that it does.
      if (!turn.spoken && !turn.words && isOfWork && (saysUnseen(sentences(reply.text)[0] ?? '') || sentences(reply.text).some(isUnsaid))) {
        const isOfIts = !saysUnseen(sentences(reply.text)[0] ?? '')
        const isOver = namesPast(heard), more = isOver ? undefined : await further(talk.reader, heard, { nameOf: (agent) => talk.nameOf(agent.id), now: talk.now(), before: turn.before, given: readsAgain ? [] : [...written, ...wrote, ...asks], of: ofWhom })
        // Agents write in English, whatever is spoken here: the model has the other words for it.
        const isAll = isOfIts || (more?.isAll === true && talk.tongue === 'en')
        // What they ordered of late tells it as well: "start the show at seven thirty", to "When are we going on air?". And it is asked that very question again: it had answered the one before.
        const ordered = talk.past.flatMap(({ t, sent }) => (talk.now() - Date.parse(t) < LATELY_MS ? (sent ?? []).filter(({ ok, went, held, asks, unknown, unwanted }) => ok && went && !held && !asks && !unknown && !unwanted).map(({ agent, went }) => `${stamp(t)} · they had Chief tell ${talk.nameOf(agent)}: "${outward(went!, { flat: true })}"`) : [])).slice(-ORDERED)
        if (more?.lines.length) {
          code.push('nothing that it was given tells that: code looks further, and it answers from that')
          talk.hold(turn, true)
          turn.hasFound = true
          ;(turn.found ??= []).push(...more.lines, ...ordered)
          reply = await (isAll ? askPlain : askMore)(`They asked: "${heard}" They have not heard that, and what you say now is to that question and to none before it. This is what else was written of it, the newest last:\n${[...more.lines, ...ordered].map((line) => `- ${line}`).join('\n')}\nAnswer from it at once, with no tool. ${isAll ? 'Where none of it tells that, say that nobody has said.' : 'Only where none of it tells that, look once more with other words.'} Answer ${inSay(talk.tongue)}`)
          // That nobody has said it stands only where a search of its own found nothing: it was said of what stood there in other words (2027-01-02). One that offers to ask its agent
          // is an answer by itself: they would wait a round of the model's for it.
          if (!isAll && !did() && !turn.words && !reply.mark && !reply.text.includes('?') && !talk.hasLooked(turn) && saysUnseen(sentences(reply.text)[0] ?? '')) {
            code.push('it says that nobody has said it, and has looked for nothing itself: it looks')
            const before = reply
            reply = await askMore(`They asked: "${heard}" They have not heard that nobody has said it, as you have not looked. Look now: call search with other words for it, or read_agent. Then answer ${inSay(talk.tongue)}`)
            if (!reply.text && !reply.mark && !did()) reply = before
          }
        } else if (standsInOrder(heard, went_(), names_())) code.push('nobody has written of it, and it stands in an order of theirs: no more is looked up')
        else if (isAll) code.push('nothing that it was given tells that, and nothing else was written of it')
        else {
          code.push('nothing that it was given tells that: it looks further')
          talk.hold(turn, true)
          reply = await askMore(`They asked: "${heard}" They have not heard that.${ordered.length ? ` What they ordered of late may tell it: ${ordered.join(' ')}` : ''} Look now: call search, or read_agent${isOver ? ', or look_back for what is over' : ''}. Then answer ${inSay(talk.tongue)}`)
        }
      }
    }
    isNoAnswer()
    const quote = [...misquoted.values()][0]
    if (quote && !reply.text && !reply.claimed && !did() && !turn.spoken && !turn.words) {
      const who = quote.who.join(' and ')
      code.push(`it had ${who} say what is in no word of theirs: it is asked for what they wrote`)
      reply = await askMore(`That is not what ${who} wrote. What you think follows from an agent's words is no word of its. This is what was written of late:\n${quote.wrote.slice(-QUOTED_AGAIN).map((one) => `- ${one}`).join('\n')}\nAnswer "${heard}" from that alone, in one short sentence: what was said of it, and where it was not said, that it was not. Answer ${inSay(talk.tongue)}`)
      if (!reply.text && !reply.claimed && !did()) reply.text = untoldSaid(who, talk.tongue)
    }
    if (reply.isUndated && !turn.spoken && !turn.words) {
      reply = await askPlain(`They heard none of that. Say it again, each thing with its day as look_back has it, and nothing of it as if it were so now. Answer ${inSay(talk.tongue)}`)
      reply.text ||= SAID.noAnswer[talk.tongue]
    }
    // "Yes Omar, I'm coming down.", with a question before them: it did nothing with that, and nothing in it is of the question or names an agent. Before it is
    // read back as an order somebody is asked whose it is: code had been sure by the yes alone, or as nobody else was heard here.
    // Said a second time they are for Chief, whoever they sound to be for.
    if (asked && !did() && !turn.spoken && !turn.words && !turn.clip && !turn.isRefused && !turn.isMine && !isQuestion(heard) && !isYesOrNo(heard) && !callsChief(heard, turn.whole)
      && optionOf(asked.options, heard) === undefined && !mentioned(talk.reader.agents(), heard).length && !shares(heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')} ${asked.topic ?? ''}`) && talk.weighs(turn, await talk.oddsOf(turn) ?? 0) < 0) {
      return await talk.leave(turn, { as: 'room', why: 'it did nothing with that, and the words are for somebody in the room: nothing is said, and they are not listened to for longer' })
    }
    // "One of those nights was quicker.", and "Should I ask which?": that is a question of Chief's own, and what waits for them is still their answer.
    if (reply.mark && reply.mark !== 'broken' && asked && !isIdea(asked) && !did() && isQuestion(reply.mark.words) && /[.…]\s*$/.test(heard) && !isQuestion(heard) && !acting && !maybe && !isOrder(heard) && !passesOn(heard) && !wishesForWork(heard) && !WANTS_TOLD.test(plain(heard)) && !mentioned(talk.reader.agents(), heard).length) {
      code.push('they asked nothing, and it would have an agent asked: that is not offered')
      reply.mark = undefined
      // What waits for them is put again: they said something, and hear something.
      const before = !reply.text && !turn.spoken && !turn.words && isYes(heard) ? talk.asBefore(turn, asked, '') : undefined
      if (before) return await before()
      if (!reply.text && !turn.spoken && !turn.words) return await talk.bring([asked], '', { answers: turn.id, from: turn.step, heard })
    }
    /** Whom they told something by name: that goes, whatever question stands. */
    const told_ = !isYesOrNo(heard) && isOrder(heard) && !isReported() ? whomTold(heard, talk.reader.agents()) : []
    /** "Hỏi Sóng mở két thế nào." has a question's form, and is an order: with nothing from the model it was lost (2027-01-01). */
    // "Shop, close the window.": by its name alone.
    // "Tell Garden twenty menus, not twelve." says no doing, and is a word to Garden all the same.
    const plain__ = turn.newOrder ?? newOrderIn(talk.reader.agents(), heard, ''), plainly_ = plain__?.to.length === 1 ? { agent: plain__.to[0]!, words: plain__.words } : undefined
    const byName_ = turn.orderToOne ?? (isQuestion(heard) ? undefined : orderToOne(heard, talk.reader.agents(), '')), isToAsk = !told_.length && (byName_ !== undefined || plainly_ !== undefined || asksNamed(heard, mentioned(talk.reader.agents(), heard).map((one) => one.heard)))
    /** [text] only tells how things are. "The window is open.", to "Tell Shop to close the window.", has a word of the order, and says as little of it as any other (2027-01-02). To "ask Shop how it is going" that is the answer, and so is "Shop already closed the window." */
    const isBesideIt = (text: string): boolean => !questionsIn(text) && !ASKS_HOW_IT_STANDS.test(plain(heard)) && !(IS_DONE.test(plain(text)) && shares(text, mentioned(talk.reader.agents(), heard).reduce((words, one) => words.replaceAll(one.heard, ' '), plain(heard))))
    /** What of its words is so, by what it was told, and whether that is all that they wanted an agent asked for: "Ask Docs when the show starts." "Docs says it starts at seven thirty." Then nothing is left
     *  to go (2027-01-02). Not surely so, and it is asked for. */
    const ofIt = new Map<string, { says: Promise<string[]>; isAll: Promise<boolean> }>()
    const toldOfIt = (text: string): { says: Promise<string[]>; isAll: Promise<boolean> } => {
      const had = ofIt.get(text)
      if (had) return had
      const all = sentences(text), isToAskOne = all.length > 0 && isToAskOf(heard, mentioned(talk.reader.agents(), heard).map((one) => one.heard)), says = bearsOut(all)
      const tells = isToAskOne ? talk.tells?.({ heard, said: text }, signal).catch(() => false) : undefined
      const is = { says, isAll: (async () => {
        if (await tells !== true || (await says).length !== all.length) return false
        code.push('what they wanted asked was just said, as it was told: nobody is asked for it')
        return true
      })() }
      says.catch(() => {}); is.isAll.catch(() => {})
      ofIt.set(text, is)
      return is
    }
    /** [text] asks about that order. What waits for them is no answer to it: they gave one to Shop, heard the question of Bakery once more, and Shop got nothing (2026-12-31). */
    const asksOfOrder = (text: string): boolean => { const asks = questionsIn(text); return asks !== '' && !asksTheirs(text) && talk.decisions.open().every((d) => !talk.isItsQuestion(d, asks) && !nearTo([d], asks, 2).length) && asks !== questionsIn(turn.before) }
    /** What they ordered beside their question: all they said, without a plain question at its end. One that names an agent, or asks for something to be done, stays. */
    const ordered = (): string => {
      const all = sentences(heard), isPlain = (one: string): boolean => one.endsWith('?') && !isOrder(one) && !asksNicely(one) && !mentioned(talk.reader.agents(), one).length
      return all.length > 1 && isPlain(all.at(-1)!) ? all.slice(0, -1).join(' ') : heard
    }
    /** [answer], and [line] that something did not go, in one clip: it is the answer that gives way. */
    const behind = (answer: string, line: string): string => {
      const letters = MOST_LETTERS - line.length - (turn.clip?.text.length ?? 0) - 2, said = answer && letters > 0 ? few(answer, { sentences: MORE.sentences, letters, clip: letters }) : ''
      return said && said.length <= letters ? `${said} ${line}` : line
    }
    /** One of several has got its own, and the model lets the other lie, or asks of all in words of its own, which no yes is to: they are asked for what is left, each by its name. */
    const asksOwed = async (isNone = false): Promise<boolean> => {
      if (turn.spoken || turn.mayBeCall || !(isNone || did() || turn.isRefused || questionsIn(reply.text))) return false
      // An everyday one that the model let lie needs no yes: it goes by the same door, as they said it.
      const light = did() && !turn.isRefused ? owes().filter((one) => lastingOf(one.words) === undefined && one.agents.every((id) => orderedOf(talk.reader.agents(), heard, id) === 'plain')) : []
      if (light.length) {
        code.push('one of several has not got what is for it, and that needs no yes: it goes as they said it')
        await Promise.all(light.map((one) => talk.delivery.tell(turn, { agents: one.agents, message: one.words, words: heard })))
        await turn.asking
        if (turn.spoken || signal.aborted) return true
      }
      const left = owes(), all = left.length > 1 ? joined(talk.reader.agents(), left, talk.nameOf) : undefined, words_ = all ?? left[0]?.words
      if (words_ === undefined) return false
      code.push('one of several has not got what is for it: they are asked for that')
      // What cannot be read back as one is asked one after the other (askSecond).
      const agents = all === undefined ? left[0]!.agents : left.flatMap((one) => one.agents)
      turn.isAsking = true
      await talk.askSecond(turn, { key: keyOf(agents, words_), agents, words: words_ })
      return true
    }
    /** Nothing carried it, or it was refused: they hear so, and are asked for just that order. False: whom it is for is not plain, or they were asked for it already.
     *  [answer]: to what they asked in the same breath. */
    const asksOrder = async (answer = ''): Promise<boolean> => {
      if (await asksOwed()) return true
      if (carried() || turn.spoken || turn.mayBeCall) return false
      const ofBeside = told_.length ? [] : toldBeside(maybe)
      if (turn.lacks) {
        code.push('what they mean by "it" was of another agent, and it was given no name: they are asked what')
        await talk.finish(turn, behind(answer.endsWith('?') ? '' : answer, whichThingSaid(turn.lacks.of)), { heardBySession: true })
        return true
      }
      // Each has its own: all of it had been offered for the first alone.
      if (await asksOwed(true)) return true
      // It stands before the order once.
      if (answer) turn.answer = undefined
      answer = withoutTheirs(answer, talk.reader.agents().flatMap((one) => [talk.nameOf(one.id), one.name]))
      const all = ofBeside.length || turn.orderToOne ? undefined : allOfOne(talk.reader.agents(), answer ? ordered() : heard)
      if (eachIn(talk.reader.agents(), heard) || (!told_.length && !ofBeside.length && !isToAsk && !all)) return false
      // A question that was answered is no part of it, and neither is one that the model answers.
      if (ofBeside.length) turn.isAsking = true
      const said = answer ? ordered() : ofBeside.length ? besideAsk() : heard, from = clauses(said).find((one) => said.includes(one) && whomTold(one, talk.reader.agents()).length), whole = from === undefined ? said : said.slice(said.indexOf(from))
      // "Tell Shop to send the sign to Docs" is for Shop, though it names both.
      const whom = mentioned(talk.reader.agents(), whole).map((one) => ({ agent: one.agent.id, heard: one.heard, words: partOf(whole, one.heard) })).filter(({ words }) => words !== whole), besideTo = ofBeside.length === 1 ? onlyOf(talk.reader.agents(), besideAsk(), ofBeside[0]!) : undefined
      const [one] = all ? [{ ...all, heard: talk.nameOf(all.agent) }] : besideTo !== undefined ? [{ agent: ofBeside[0]!, heard: talk.nameOf(ofBeside[0]!), words: withWait(talk.reader.agents(), besideAsk(), ofBeside[0]!, besideTo) }] : whom.length ? whom : [byName_ ?? plainly_].flatMap((one) => (one ? [{ ...one, heard: talk.nameOf(one.agent) }] : []))
      if (!one || (!all && besideTo === undefined && whom.length > 1) || talk.isTwice(turn, one.agent, one.words)) return false
      code.push('they told an agent something by its name, and nothing went: they are asked for just that')
      // What cannot be taken back is read back by the name of the thing, or they are asked what it is.
      if (isUnnamed(one.words) && lastingOf(one.words) !== undefined) { await talk.finish(turn, behind(answer.endsWith('?') ? '' : answer, whichThingSaid(one.words)), { heardBySession: true }); return true }
      const name = talk.nameOf(one.agent), isTo = plain(whole).includes(`${plain(one.heard)} to `)
      await talk.finish(turn, behind(answer, `${nothingWentSaid(name, talk.tongue)} ${offerSaid(name, isTo ? `Tell ${name} to ${one.words}` : one.words, talk.tongue, false).replace(/^\[\p{L}+\] /u, '')}`), { offer: { agent: one.agent, words: one.words, isLeft: true }, heardBySession: true })
      return true
    }
    /** What it would have sent, and the judge took for undecided, is asked for: true once it is. */
    const asksLeft = async (): Promise<boolean> => {
      const { leftOpen } = turn
      if (!leftOpen || turn.spoken || turn.mayBeCall || turn.sent.some(({ agent }) => leftOpen.agents.includes(agent))) return false
      code.push('it would send that, and one judge took it for undecided: they are asked for just that order')
      const { agents, message } = leftOpen, asks = questionsIn(heard), names = agents.map(talk.nameOf), says = sentences(reply.text).filter((one) => !one.endsWith('?'))
      // What they asked beside it goes to that agent, where nobody has said it; else its answer is heard.
      const isTheirs = asks !== '' && agents.length === 1 && isQuestion(asks) && !asksTaste(asks) && !asksStatus(asks) && mentioned(talk.reader.agents(), asks).every(({ agent }) => agent.id === agents[0]) && (!says.length || reply.mark !== undefined || says.some((one) => saysUntold(one, names)))
      const isAsked = isTheirs && (await talk.delivery.ask(turn, { agents, words: asks })).ok
      if (isAsked) turn.told = turn.sent.length
      const borne = asks !== '' && !isAsked ? await bearsOut(says) : []
      const said = [...(isAsked ? [askingSaid(names, talk.tongue)] : borne), agents.length === 1 ? offerSaid(names[0]!, message, talk.tongue) : crowdSaid(agents.length, message, talk.tongue)].join(' ')
      await talk.finish(turn, said, { ...(agents.length === 1 ? { offer: { agent: agents[0]!, words: message, isLeft: true as const } } : { crowd: { agents, message, words: heard } }), heardBySession: true })
      return true
    }
    // "The telescope — what about it?", and nothing went to the one that puts the compass away (2027-01-02).
    if (anew && !did() && !turn.spoken && !turn.mayBeCall && await anew.goes(reply.text)) return
    if (await asksOwed() || await asksLeft()) return
    // Nobody could judge in time whether that is an order, and by its form it is one: the answer to their question was all they heard (2027-01-01).
    if (toldBeside(false).length && verdict === undefined && !acting && !maybe && !turn.isRefused && await asksOrder()) return
    // "Should I tell Falcon to fix them?": the thing stands in it by its name, or it is not asked. That agent gets these words and no others.
    const { mark } = reply, isBareOffer = mark !== undefined && mark !== 'broken' && !turn.spoken && talk.isBareMark(turn, mark)
    if (isBareOffer) {
      onlyOffers = true
      code.push('its offer does not say what it is about: it is asked for the same with the name of the thing')
      const named = await askPlain(`Your offer to ${mark.to}, "${mark.words}", does not say what. ${mark.to} reads that alone, and they say yes to that alone. Write the offer again, the mark and nothing else, with the name of the thing in place of "it", "them" or "that", and nothing else added. If it is not clear which thing, write no offer.`, AGAIN_MS).catch((error) => {
        if (!(error instanceof SessionFailed) || error.kind !== 'timeout' || signal.aborted || turn.over.signal.aborted) throw error
        return undefined
      }).finally(() => { onlyOffers = false })
      reply.mark = named?.mark && named.mark !== 'broken' && plain(named.mark.to) === plain(mark.to) && !talk.isBareMark(turn, named.mark) ? named.mark : undefined
      // It had nothing else for them. "It has to be checked.": what has to be is theirs to say.
      if (!reply.mark && !reply.text && saysOnlyIt(heard) && (acting || maybe || wishesForWork(heard)) && !did()) return await talk.finish(turn, whichThingSaid(mark.words), { heardBySession: true })
      if (!reply.mark && !reply.text) reply.isMarked = false
    }
    // It hands over what it would have an agent told: code asks that. To an answer or an order of theirs that nothing was done with nothing else is said.
    // Beside an order that is found in their words it is of their question: it is asked for the order once more first, below.
    if (reply.mark && !did() && !turn.spoken && !isBeside() && (turn.isRefused || acting || maybe || !reply.text)) {
      code.push('it offers to tell an agent something: code asks that')
      return await talk.finish(turn, '', { heardBySession: true, isModels: true, mark: reply.mark })
    }
    // Told so already, it only thought on: what code knows comes sooner.
    if (!reply.isMarked && !reply.isLost && !turn.spoken && !did() && !acting && !turn.mayBeCall) {
      talk.log('talk: the model marked nothing to be heard')
      code.push('it marked nothing to be heard, so nothing of it is: it is asked once more')
      reply = await askMore(`They heard nothing: only what is written as <say>[feeling] …</say> is spoken. Write your answer again${isBareOffer ? ', and offer nothing' : ''} ${inSay(talk.tongue)}`)
    }
    // It thinks on, told so or not: with no tool to choose it begins with its answer (door.ts). What is to be done needs one.
    if (!reply.isMarked && !turn.spoken && !did() && !acting && !maybe && !turn.mayBeCall) {
      code.push('it only thought: it is asked once more, with no tool to choose')
      reply = await askPlain(`They heard nothing of that, and they are waiting. Answer what they said now, in one short sentence. Where you do not know it, say so. Answer ${inSay(talk.tongue)}`)
    }
    if (isToAsk && !carried() && !reply.claimed && !turn.isRefused && !turn.words && isBesideIt(reply.text)) {
      const { says, isAll } = toldOfIt(reply.text)
      if (!await isAll && await asksOrder((await says).join(' '))) return
    }
    if (did() && !turn.spoken && reply.text && isLeftAsked()) {
      const all = sentences(reply.text), isOffer = (one: string): boolean => offersToAsk(one) || asksTheirs(one)
      // "I have not seen that. Shall I ask Bakery?": with the offer goes what only led up to it. "Bakery had it this morning." stays.
      const kept = all.filter((one) => !saysUnseen(one) && !isOffer(one) && (!all.some(isOffer) || (shares(one, turn.left!) && !endsUntold(one, names_()))))
      if (kept.length < all.length) {
        code.push('it offered to ask what that agent was asked already: that is left out')
        reply = { ...reply, text: kept.join(' '), mark: undefined }
      }
    }
    if (turn.left && !isLeftSent() && !isLeftAsked() && did() && !turn.spoken && !turn.words && !reply.text) {
      code.push('it did what they ordered, and said nothing to what they asked with it: it is asked for that')
      reply = await askMore(`They also said: "${turn.left}" Answer that now, from what you know, in one short sentence. Answer ${inSay(talk.tongue)}`)
      if (!reply.text && isQuestion(turn.left) && !turn.spoken && !turn.words) {
        code.push('it says nothing to that again: they hear what code knows of it')
        reply.text = await talk.known({ ...turn, heard: turn.left, asked: undefined }) ?? unseen(turn.left)
      }
    }
    if (background && !turn.spoken && !turn.words && tellsNothingNew(reply.text, `${asked!.spoken} ${turn.before}`, alike, SAME_AGAIN)) {
      code.push('it said again what they had not understood, and is asked for what is behind it')
      reply = await askMore(`That is what they have just heard, and it told them nothing. Say who asks: ${background.who}, and what it works on for them. Say why it needs them now. Then the question, in words a friend would use. Answer ${inSay(talk.tongue)}`)
    }
    if (turn.isRefused && !asksOfOrder(reply.text) && await asksOrder()) return
    // "Why?" is no order, whatever it wanted to send for that: its reason is heard. So is what it says to words that were read as no answer.
    if (!did() && turn.isRefused && !turn.spoken && !(turn.read?.is === 'else' && reply.text) && !((isWhy || (asked && asksMore(heard))) && reply.text && !reply.claimed)) {
      // It was told no, and may say all the same that it was done: only what it asks is said, else code's own words. They asked something, and its answer to that is
      // heard as well, where what it was told bears it out.
      const states = isQuestion(heard) && !acting && !maybe && !turn.earlier ? sentences(reply.text).filter((one) => !one.endsWith('?')) : []
      const borne = await bearsOut(states)
      if (states.length) code.push(borne.length ? `it wanted to send that, which was refused. What it says to their question is so by what it was told: "${borne.join(' ')}"` : 'it wanted to send that, which was refused, and nothing it was told bears out what it says')
      reply.text = [...borne, questionsIn(reply.text) || (isFirst && borne.length ? questionOf(asked!.spoken) : '')].filter(Boolean).join(' ')
      if (!reply.text && !turn.mayBeCall) {
        code.push('what it wanted to send was refused, and it asked nothing: code answers')
        return await talk.inOwnWords(turn)
      }
    } else if (!did() && reply.claimed && !acting && !maybe && !turn.spoken && isNote(heard)) {
      // "Noted." to "keep in mind that Ben is away" claims nothing: there is nothing to send.
      reply.text ||= SAID.okay[talk.tongue]
    } else if (!did() && (reply.claimed || acting || maybe) && !turn.spoken) {
      // Nothing goes to an agent because the model did nothing with it: they are asked whether it is for that one.
      const isPick = asked !== undefined && picksOne(asked, heard)
      if (asked && !turn.question && (isPick || !isOrder(heard)) && !turnsAway(heard, talk.nameOf(asked.agent)) && othersNamed(heard, asked, talk.reader.agents()).every((one) => one.agent.id === asked.agent) && !turn.isRefused && !questionsIn(reply.text) && (isPick || ((readsAsAnswer(heard, '') === 'plain' || saysWhen(heard)) && answersIt(heard, asked) === true)) && !loudness(heard, asked) && !talk.isTwice(turn, asked.agent, heard)) {
        code.push('the model did nothing with what reads as their answer: they are asked, and nothing is sent')
        return await talk.askWhether(turn, asked)
      }
      // What it wrote may be all that they wanted to know. To ask it once more first was a second in which they heard nothing.
      const wrote = reply.text, isTold = !reply.claimed && !reply.mark && wrote !== '' && isBesideIt(wrote) && isToAskOf(heard, mentioned(talk.reader.agents(), heard).map((one) => one.heard)) && await toldOfIt(wrote).isAll
      const answered = hasBoth || (!told_.length && toldBeside(true).length) ? sentences(reply.text).filter((one) => !one.endsWith('?')) : []
      // Nothing but a question is said to an answer or an order that nothing was done with.
      if (acting || maybe) reply.text = onlyQuestions(reply.text)
      if (told_.length && reply.text && !asksOfOrder(reply.text)) { code.push('it read what waits, or asked for what they had just ordered: that is no answer to the order'); reply.text = '' }
      // They ordered and asked in one breath, and it only asked back about the question: "Shall I ask Walnut?" was all they heard of an order to Beacon.
      if ((acting || maybe) && (hasBoth || (!told_.length && toldBeside(true).length))) reply.text = ''
      // "Ask all of them for a short summary." needs no "Shall I ask all six?": what would only have them say it twice is not asked.
      if (isOrder(heard) && !asked && !reply.mark && asksTheirs(reply.text)) { code.push('it asked whether to do what they had just ordered'); reply.text = '' }
      // They spoke of one that waits, and nothing went: no sentence that states anything is said. They are asked whether it goes.
      const one = maybe && !reply.text ? talk.saidOfOne(heard, asked) : undefined
      if (one && !talk.isTwice(turn, one.d.agent, one.words)) {
        code.push('it called no tool, so nothing went: they are asked whether that is for the agent')
        return await talk.finish(turn, tellSaid(talk.whoHas(one.d.id), one.words, talk.tongue), { offer: { agent: one.d.agent, words: one.words, decision: one.d.id }, heardBySession: true })
      }
      if (isTold) reply.text = wrote
      // What it says was done has to be done, whatever else it says beside it.
      if (!reply.text || reply.claimed) {
        talk.log('talk: the model did nothing with an answer or an order, or said it had done what it had not')
        code.push('it called no tool, so nothing was done, and it is asked once more')
        isToldSo = true
        const isSo = reply.text, { claimed, struck } = reply, isOfReminder = reply.isReminder
        reply = await askMore((verdict && hasBoth ? 'There is an order for an agent in what they said, beside their question: it goes with tell now, and then you answer the question. ' : isFrom && (verdict || acting) ? 'They want to have something from that agent, or from each of them: it is an order to make it and send it, and how it stands is no answer. Call tell now. Only where that very thing stands in what you were given, say it whole. ' : '') + 'You sent nothing just now: you called no tool. If they decided or gave one of their agents an order, call decide or tell now, also where it seems done already. If they asked about something that went before, say that again, and when it was. If it is for somebody you cannot reach, say so. If you cannot tell what they want, ask them one short question. If it was neither, answer it, and say nothing of sending or doing. Whatever they are to hear is written as <say>…</say>.')
        if (await asksLeft()) return
        // It answered the question once more: that was all they heard, and the order was lost without a word (2027-01-01).
        if (!did() && verdict !== false && toldBeside(true).length) {
          const says = (await bearsOut(reply.text && !reply.text.trimEnd().endsWith('?') ? sentences(reply.text) : answered)).filter((one) => !one.endsWith('?') && !echoes(one, heard)).join(' ')
          if (await asksOrder(says)) return
        }
        const isLeft = told_.length > 0 && questionsIn(reply.text) !== '' && !asksOfOrder(reply.text)
        if (!did() && isLeft) reply.text = sentences(reply.text).filter((one) => !one.endsWith('?')).join(' ')
        if (!did()) {
          // Of an order they would never hear that it did not go, behind the answer to their question: both are said.
          let answer = ''
          if (hasBoth && (verdict ?? sentences(heard).some(isOrder)) && !reply.text.trimEnd().endsWith('?')) {
            answer = (await bearsOut(reply.text ? sentences(reply.text) : answered)).filter((one) => !echoes(one, heard)).join(' ')
            if (answer) code.push(`what it says to their question is so by what it was told, and is said before what did not go: "${answer}"`)
            reply.text = ''
          }
          // How things are is no answer to an order that an agent is named in: that it did not go is said behind what of it is so, and they are asked for it (2027-01-01).
          if (told_.length && verdict !== false && !answer && reply.text && (isLeft || isBesideIt(reply.text))) {
            const { says, isAll } = toldOfIt(reply.text)
            if (!await isAll) {
              code.push('it only told how things are, and the order did not go: they hear that')
              answer = (await says).filter((one) => !echoes(one, heard)).join(' ')
              reply.text = ''
            }
          }
          // "So Shop starts at nine." to "Shop starts at eight, I mean nine." only gives their order back, and sounds as if it was done.
          if (verdict) reply.text = sentences(reply.text).filter((one) => one.endsWith('?') || !echoes(one, heard)).join(' ')
          // "Docs says the total is wrong.": the reader finds no order in it, so nothing is there that did not go.
          const isOnlyTold = verdict === false && isNamed && isStated && !isOwnWish && !isSo && !turn.words
          // "Shop asks whether the sign should say eight." is of a question that waits: they hear that itself, in its own words.
          const [toldOf] = !reply.text && !isSo && !isOwnWish && !verdict && !turn.words && (struck || reply.struck) ? nearTo([...(asked ? [asked] : []), ...talk.decisions.open().filter((d) => !isIdea(d))], `${struck} ${reply.struck}`, 2) : []
          if (toldOf && await talk.still(toldOf.id, STILL_MS)) {
            code.push(`what it said of "${toldOf.topic ?? toldOf.question}" was taken out: the question itself is read out`)
            turn.spoken = true
            return await talk.bring([toldOf], SAID.settled[talk.tongue], { answers: turn.id, from: turn.step, heard })
          }
          // What they told behind "Got a minute?" is no order that did not go: what Chief came for comes.
          if (!reply.text && !isSo && !verdict && !turn.words && !did() && turn.stands.opens && isStated && !isOrder(heard) && !wishesForWork(heard) && !reply.mark) {
            code.push('they only told something, and wanted nothing sent: what Chief came for is read out')
            turn.spoken = true
            return await talk.bring(talk.openOf(turn.stands.opens), SAID.settled[talk.tongue], { answers: turn.id, from: turn.step, heard })
          }
          const wants = wantsRead(heard, talk.reader.agents(), false)
          if (!reply.text && !isSo && !turn.words && wants) {
            code.push('they want to hear a question, and none is open: they are told so')
            return await talk.finish(turn, noQuestionSaid(wants.of && talk.nameOf(wants.of), talk.tongue), { heardBySession: true })
          }
          if (!reply.text && !verdict && !asked && (isOnlyTold || isOfAThing())) return await passesOver(reply.mark)
          if (!reply.text && await asksOrder(answer)) return
          // "Could you say the whole message again?" "Yes." "A yes won't do here.": theirs had said nothing that is lost, and a question waits.
          if (!reply.text && !answer && asked && !isIdea(asked) && onlyNames(heard, talk.reader.agents())) {
            code.push('nothing is left of what it said, and they had only named somebody: the question that waits is put again')
            return await talk.askWhether(turn, asked, true)
          }
          // "I didn't send 'I need two of those'.": they had not asked for that, and were to say it all again.
          if (!reply.text && !answer && !verdict && !isYesOrNo(heard) && await isToOpen() && (!isToDo || await isOfIt(asked!))) return await saysOpen(asked!)
          if (!reply.text) code.push('still nothing was done, so they are told that')
          if (answer && !reply.text) return await talk.finish(turn, behind(answer, notSentSaid(ordered(), talk.tongue)), { heardBySession: true })
          // Who wanted nothing sent hears what was so of its first answer. What is neither an order nor an answer, and names no agent, is something that Chief cannot do;
          // of a yes to nothing, after which the model said that something went, they are asked who is to hear what.
          // It had written one, and that was taken out: that there is none would be untrue.
          if (!isOwnWish && (isSo || turn.words || isQuestion(heard))) reply.text ||= isSo || (turn.words ? '' : SAID[typeof turn.points === 'object' ? 'nothingOfIt' : struck || reply.struck ? 'notSure' : 'noAnswer'][talk.tongue])
          // What they only told of an agent was no order that did not go.
          else reply.text ||= acting || maybe || asked || mentioned(talk.reader.agents(), heard).length ? talk.notSent(turn) : SAID[isOfReminder || reply.isReminder ? 'noReminders' : (claimed || reply.claimed) && !reply.isNoted && (isYesOrNo(heard) || afterYes(heard) !== heard) ? 'whom' : !reply.isNoted ? 'cannot' : isQuestion(heard) ? 'noAnswer' : asksForIt(heard) ? 'notDone' : 'okay'][talk.tongue]
        }
      }
    }
    // "Sent to Pumps! Pumps has it and will wait until tomorrow." After the first of that they know.
    if (turn.sent.length && (!turn.left || isLeftSent()) && !turn.spoken) reply.text = questionsIn(reply.text)
    let isMissed = false
    // What stands there of the other may be the question to Chief.
    if (turn.missed?.length && !turn.left && turn.sent.length && !turn.spoken && !questionsIn(reply.text)) {
      const out = (await (wantsMissed ??= findMissed(turn.missed))).filter(({ agent }) => !turn.sent.some((one) => one.agent === agent))
      isMissed = out.length > 0
      if (isMissed) {
        code.push('one of those they gave an order got nothing: they are asked for that')
        reply.text = out[0]!.agent === undefined ? SAID.whom[talk.tongue] : whatSaid(out.map(({ name }) => name).join(talk.tongue === 'vi' ? ' và ' : ' and '), talk.tongue)
      }
    }
    if (turn.sent.length && !turn.spoken && reply.text && !isMissed && await inTime(besideWho)) {
      code.push('what stood beside the order was for somebody in the room: nothing is said to that')
      reply.text = ''
    }
    // Where not all of it is heard, what is plain comes first.
    if (isOwners && !turn.spoken && !turn.words && reply.text) {
      const isPlain = (one: string): boolean => !notPlain(one, heard), told = (text: string): string[] => sentences(text).filter((one) => !one.endsWith('?')), all = told(reply.text)
      if (all.some(isPlain) && !told(few(reply.text, FEW)).some(isPlain)) {
        // "After that it can go live." says nothing without what it waits for.
        const first = all.filter((one, i) => isPlain(one) || (all[i + 1] !== undefined && isPlain(all[i + 1]!) && LEANS.test(all[i + 1]!)))
        const laid = (first: string[]): string => [...first, ...all.filter((one) => !first.includes(one)), questionsIn(reply.text)].filter(Boolean).join(' ')
        // Beside its question there may be room for one alone: that is the plain one.
        reply.text = told(few(laid(first), FEW)).some(isPlain) ? laid(first) : laid(all.filter(isPlain))
      }
    }
    // What was not begun is asked for again when it cannot be said as it is: it is too long, or there is no plain sentence in it. What was is over, but for what comes after it.
    const why = turn.spoken || turn.words || !reply.text ? undefined : isOwners && sentences(reply.text).every((one) => notPlain(one, heard)) ? notPlain(reply.text, heard) : undefined
    if (why || (!turn.spoken && !turn.words && few(reply.text, FEW).length > MOST_LETTERS)) {
      code.push(`${why ?? 'That is too long to listen to.'} It is asked for once more, shorter`)
      // They wait, and have an answer: over the same in other words it looked up more, for as long as they listened (2026-12-30).
      const shorter = await askMore(`${why ?? 'That is too long to listen to.'} Call no tool. Say it again in one short sentence, two at most, 20 words in all${isOwners ? `: what they can use or see now, then what comes next or is stuck. ${EVERYDAY}` : ', the answer first. A question you asked them stays, at the end.'} Answer ${inSay(talk.tongue)}`, AGAIN_MS).catch((error) => {
        if (!(error instanceof SessionFailed) || error.kind !== 'timeout' || signal.aborted || turn.over.signal.aborted) throw error
        code.push('that took too long: its first answer is said')
        return undefined
      })
      if (shorter?.text) reply = shorter
    }
    // "Noted." is too short to tell a tongue by (heard.ts `wrongTongue`), and is said without asking again.
    if (isBareNoted(reply.text) && !turn.spoken && !turn.words && tongueOf(reply.text, 'en') !== talk.tongue) reply.text = SAID.okay[talk.tongue]
    if (reply.text && !turn.spoken && !turn.words && wrongTongue(reply.text, talk.tongue)) {
      talk.log('talk: the answer was in the other language')
      code.push(`it answered in the other language, and is asked for it in ${talk.tongue === 'vi' ? 'Vietnamese' : 'English'}`)
      reply = await askMore(talk.tongue === 'vi' ? 'Nói lại đúng câu đó bằng tiếng Việt: <say>…</say>' : 'Say exactly that again, in English: <say>…</say>')
    }
    if ((matter || turn.points !== undefined) && !turn.spoken && !did() && sentences(reply.text).some((one) => asksOnlyWhom(one, names_()))) {
      code.push('it asked which agent they mean, while a matter is talked of: it is asked once more, of that')
      reply = await askMore(`They mean no agent: they speak of ${matter ? `${matter.join(' and ')}'s matter, that you two are talking of` : 'what you said last'}. Answer "${heard}" of that, in one short sentence, and where nobody has said it say so. Answer ${inSay(talk.tongue)}`)
      reply.text = sentences(reply.text).filter((one) => !asksOnlyWhom(one, names_())).join(' ')
    }
    // They asked what there is to one of them, and are not asked back whether they choose it. An offer to ask its agent stays.
    if (typeof turn.points === 'object' && reply.text && !did()) {
      const all = sentences(reply.text), kept = all.filter((one) => !one.endsWith('?') || offersToAsk(one))
      if (kept.length < all.length) {
        code.push('it asked back whether they choose what they only asked of: that is left out')
        reply.text = kept.join(' ') || (turn.spoken || turn.words ? '' : SAID.nothingOfIt[talk.tongue])
      }
    }
    if (reply.text && !turn.spoken && !turn.words && hasPair(reply.text)) {
      code.push('it had a word for "I" or "you" in it, and is asked for the same without')
      // They wait, and have an answer: where nothing better comes in time, code leaves those words out.
      const without = await askMore('Nói lại đúng câu đó, bỏ hết em, anh, chị, bạn, mình, tôi; cần gọi thì gọi là Chief. Không dùng công cụ nào: <say>…</say>', AGAIN_MS).catch((error) => {
        if (!(error instanceof SessionFailed) || error.kind !== 'timeout' || signal.aborted || turn.over.signal.aborted) throw error
        return undefined
      })
      if (without?.text && !without.claimed) reply = without
    }
    if (hasPair(reply.text)) reply.text = withoutPair(reply.text)
    if (turn.words) reply.text = inTongue(reply.text, talk.tongue)
    // An agent that did not do what they had ordered: that is Chief's own open work, and no issue to report.
    const undone = did() || turn.spoken || !reply.text ? undefined : sentences(reply.text).map((one) => undoneIn(one, talk.ordered())).find(Boolean)
    if (undone) {
      // Told once more, it stands in what went since: also after a new start.
      const key = `${undone.agent} ${plain(undone.words)}`, isToldAlready = talk.reminded.has(key) || talk.ordered().filter(({ agent, words }) => `${agent} ${plain(words)}` === key).length > 1
      talk.reminded.add(key)
      const isTold = !isToldAlready && (await talk.delivery.remind(turn, undone)).ok
      if (signal.aborted) return
      const how = isTold ? 'told' : isToldAlready ? 'stands' : 'asks'
      code.push(`it told them that ${undone.who} did not do what they had ordered: that is no news of an agent's${{ told: ', so it was told again', asks: ', and it does not go again by itself: they are asked', stands: ', and it was told again already' }[how]}`)
      // Only that sentence gives way, with what it asks about it. Another question stays last, but where they are asked about the order: a yes is to one thing.
      const others = sentences(reply.text).filter((one) => !undoneIn(one, talk.ordered()) && !sentences(turn.words).includes(one)).join(' '), own = how === 'asks' ? '' : sentences(others).filter((one) => one.endsWith('?') && !offersToDo(one) && !shares(one, `${undone.who} ${undone.words}`) && content(one).some((word) => !STILL_WANTED.has(word))).join(' ')
      const all = behind(sentences(others).filter((one) => !one.endsWith('?')).join(' '), [undoneSaid(undone, how, talk.tongue), own].filter(Boolean).join(' '))
      // That tells what became of it, and nothing is said of a sending beside it.
      turn.told = turn.sent.length
      return await talk.finish(turn, all, { heardBySession: true, ...(how === 'asks' ? { offer: { agent: undone.agent, words: undone.words } } : own ? { isModels: true } : { tells: true }) })
    }
    // It speaks as if that were done, or only puts the question again, and nothing went: what the second reader takes for their answer is said back.
    // Where an order for another stood in it, the question comes behind that as it has to be by now: "Leave them?" had taken the place of "Which ones should stay?" (2027-01-01).
    if (asked && turn.points === undefined && !turn.spoken && !did() && (reply.text || acting) && !told.view && !isAsking(heard) && !doubts(heard) && talk.isAt(turn, asked) !== undefined && !turn.stands.offer && !turn.stands.crowd && !turn.also) {
      // What they only thought aloud is no message to its agent: "Shall I tell Docs: the attic, who even goes up there?".
      const isNone = turn.read?.of === heard && turn.read.is === 'else', own = !isNone && (acting || turn.unclear !== undefined) && !isIdea(asked) && !asked.how ? talk.askOwn(turn, asked, reply.text) : undefined
      if (own) return await own
      const read = await turn.reading?.(asked), is = read && mostly(read)
      if (typeof is === 'number' && isSame(read!, is)) {
        code.push(`a second reader takes their words for "${asked.options[is]}", and nothing went: that is said back`)
        return isIdea(asked) && is !== asked.no ? await talk.askOptions(turn, asked) : await talk.sayBack(turn, asked, { option: is, sure: false }, true)
      }
    }
    // Its own view is what a "do that" is to: no question comes after it that a "yes" could be to instead.
    const put = turn.sent.length ? undefined : itsView(reply.text.replace(questionsIn(reply.text), '').trim() || reply.text || turn.words)
    if (put) {
      reply.text = reply.text.replace(questionsIn(reply.text), '').trim() || reply.text
      code.push(put.option === undefined ? 'its view is none of the options that code can tell: what a "do that" is to, only the model can say' : `its view is "${asked!.options[put.option]}": a "do that" now means this`)
    }
    // The model never puts a decision in its own words: one that its answer comes near is put whole, by code, and is before them
    // from then on. "Can you add it tonight?" had told them nothing of what for. A question of theirs is answered, and never met
    // with one they did not bring up: "How many days are in May" got "Add the key tonight, or leave it?".
    // Nor one that they have just said they do not need.
    // And what it asks back about an order of theirs is of that, whatever it shares with one that waits: agents and what they ask have the same words.
    // After "Got a minute?" it is what Chief came for.
    // Of one agent that they ask about, all that it asks was told: that is their answer, as it stands. It had been cut to one of the two, and "the second option" behind that went to it (2026-12-31).
    if (!did() && !acting && !maybe && !turn.spoken && !background && reply.text && !reply.mark && !turn.second && (isQuestion(heard) || asksToHear(heard))) {
      const [whose, ...more] = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED), its = whose && !more.length ? talk.decisions.open().filter((d) => d.agent === whose.agent.id && !isIdea(d) && !isUntold(d)) : []
      const all = `${turn.words} ${reply.text}`, told = its.length > 1 ? nearTo(its, all, 2) : [], left = its.filter((d) => !told.includes(d))
      if (told.length && (!left.length || (wantsAll(heard) && namedOf(its, heard).length === 0))) {
        code.push(left.length ? `of what that agent asks its answer left out ${left.length}: that is said behind it` : 'it told all that this agent asks: that is their answer')
        return await talk.finish(turn, [reply.text, leftOutSaid(left, talk.tongue)].filter(Boolean).join(' '), { heardBySession: true, isModels: true, several: its.map(({ id }) => id) })
      }
    }
    // They saw it on the list and answer before Chief has read it out: "Yes, but keep the third one." It was only put to them then, and the yes to that cleared out the third one too (2027-01-02).
    if (!asked && !did() && !background && !turn.spoken && !turn.second && !turn.put && !putsOwn(turn.stands) && reply.text && !reply.mark && !isQuestion(heard)) {
      const named = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED), near = nearTo(talk.decisions.open().filter((d) => !isIdea(d) && d.yes !== undefined && tongueOf(d.spoken) === talk.tongue), questionsIn(reply.text), 2)
      // Two that ask the same: the read-back says whose it is.
      const its = near.find((d) => named.every(({ agent }) => agent.id === d.agent)), limit = its && limitAhead(heard, its)
      if (its && limit !== undefined && await talk.still(its.id, STILL_MS)) {
        const words = withLimit(its.options[its.yes!]!, lowered(limit))
        code.push('they answer what nobody had put to them, with a limit: it is read back with that, and nothing goes')
        return await talk.askSecond(turn, { key: keyOf([its.agent], words, its.id), agents: [its.agent], words, decision: its.id })
      }
    }
    const { opens } = turn.stands
    if (!asked && !did() && !background && !turn.spoken && reply.text && !reply.mark && !saysNot(heard) && !isOrder(heard) && !offersToAsk(questionsIn(reply.text))) {
      const open = opens ? talk.openOf(opens) : talk.decisions.open(), asks = questionsIn(reply.text), [d] = asks && nearTo(open, asks, 2).length ? nearTo(open, asks, 2) : opens ? [] : nearTo(open, `${turn.words} ${reply.text}`, 3)
      // "What is it about?" behind "Got a minute?" is of that. "How is Garden doing?" is not.
      const isTheirs = d !== undefined && !isChat && ((opens !== undefined && !content(heard).length) || !(isQuestion(heard) || isForChief(heard)) || asksToHear(heard) || bringsUp(heard, d) || shares(heard, talk.nameOf(d.agent)) || mentioned(talk.reader.agents(), heard).some(({ agent, score }) => agent.id === d.agent && score >= NAMED))
      const without = (of: Decision): string => sentences(reply.text).filter((one) => !one.endsWith('?') && !nearTo([of], one, 2).length).join(' ')
      // They asked what an agent wants of them, and were told, choices and all: that is their answer, also where it knows of one that is not on the list yet. It had been cut to what code knew.
      // Not where it asks something itself: a yes to "Shall I tell it to hold them?" had sent "Send them tonight".
      const answered = `${turn.words} ${reply.text}`.trim(), isWhole = d !== undefined && isAllTold(d, answered, talk.nameOf(d.agent))
      if (d && isTheirs && isQuestion(heard) && !answered.includes('?') && EITHER.test(answered) && (isWhole || talk.late.expired(d)) && await talk.still(d.id, STILL_MS)) {
        // "The second one" is of it only where nothing else was told: "and whether to paint the gate" is another matter.
        const isOne = isWhole && d.yes === undefined && !/[,;]|\.\s|\s(?:and|or|và|hay|hoặc)\s.*\s(?:and|or|và|hay|hoặc)\s/iu.test(answered)
        code.push('it told them what they can choose from: that is their answer')
        if (isOne) talk.table = { id: d.id, at: talk.now() }
        return await talk.finish(turn, reply.text, { heardBySession: true, isModels: true, ...(isOne ? { asks: d.id } : { several: isWhole ? [d.id] : [] }) })
      }
      if (d && isTheirs && await talk.still(d.id, STILL_MS)) {
        code.push(`its answer came near "${d.topic ?? d.question}", which nobody had put to them: that is put in its own words, by code`)
        const own = few(without(d), FEW, turn.words), told = new Set(content(`${turn.words} ${own}`)), its = content(sentences(d.spoken).filter((one) => !one.endsWith('?')).join(' '))
        // They heard it a moment ago, maybe in the talk before this or in Chief's own words, and ask something of it: the answer ends there. All of it was read to them again (2026-12-31).
        const answer = few(sentences(reply.text).filter((one) => !one.endsWith('?')).join(' '), FEW, turn.words)
        if (answer && isQuestion(heard) && !asksToHear(heard) && knows(d)) {
          code.push('they know that one: it is before them again, and is not read to them again')
          talk.table = { id: d.id, at: talk.now() }
          return await talk.finish(turn, answer, { heardBySession: true, isModels: true, asks: d.id })
        }
        // It has told how that stands: only what is asked comes after it. In another language than the talk's nothing does.
        if (tongueOf(d.spoken) !== talk.tongue) return await talk.finish(turn, own, { heardBySession: true })
        talk.queue = [d.id, ...talk.queue.filter((id) => id !== d.id)]
        return await talk.finish(turn, own, { heardBySession: true, goesOn: true, isTold: its.filter((word) => told.has(word)).length * 2 >= its.length })
      }
      if (d && !isTheirs && !asksWhatFirst(heard) && !asksOfAll(heard)) {
        code.push(`it met their question with "${d.topic ?? d.question}", which they had not brought up: that is left out`)
        reply.text = talk.withoutOthers(turn, reply.text, { isAll: true })
        if (!reply.text && !turn.words) {
          reply = await askMore(`Answer only what they asked: "${heard}" Nothing of what waits for them. Answer ${inSay(talk.tongue)}`)
          reply.text = sentences(reply.text).filter((one) => !nearTo(open, one, 2).length).join(' ')
        }
      }
    }
    // It answered of another one that waits, and told all there is to choose: that is before them now, and "why that one?" is of it (2026-12-31).
    if (asked && !did() && !turn.spoken && !acting && !maybe && !reply.mark && reply.text && isQuestion(heard)) {
      const others = nearTo(talk.decisions.open().filter((d) => d.id !== asked.id && !isUntold(d)), reply.text, 3).filter((d) => isAllTold(d, reply.text, talk.nameOf(d.agent)) && shares(heard, `${d.topic ?? ''} ${d.question} ${talk.nameOf(d.agent)}`))
      if (others.length === 1 && !nearTo([asked], reply.text, 2).length && await talk.still(others[0]!.id, STILL_MS)) {
        code.push(`it told them of "${others[0]!.topic ?? others[0]!.question}": that is before them now`)
        talk.table = { id: others[0]!.id, at: talk.now() }
        return await talk.finish(turn, reply.text, { heardBySession: true, isModels: true, asks: others[0]!.id })
      }
    }
    // Nor does the model read all of it again behind an answer.
    if (asked && reply.text && !turn.spoken && !told.view) {
      const all = sentences(reply.text), of = sentences(asked.spoken).map(plain), at = all.findIndex((one) => plain(one) === of[0])
      if ((at > 0 || (at === 0 && turn.words)) && of.every((one) => all.some((its) => plain(its) === one))) {
        code.push('it read all of the question again behind its answer: the answer ends there')
        reply.text = all.slice(0, at).join(' ')
      }
    }
    // The question before them that they have heard is not read again behind an answer, with what Chief would take: the answer is the end, and their next words are still to that question
    // ("Circle or square? I'd say circle.", behind what they had asked of circles, 2026-12-31). It is where they do not know what it is about, or ask for it. Where it is all that the model
    // says, that is its answer to them: a "yes" to "this, or that?" had met silence.
    if (asked && reply.text && !did() && !turn.spoken && !told.view) {
      const all = sentences(reply.text), isAgain = isKnown && !isFirst
      // "Circle, then?" to "Circle or square?" is no question read again: it asks them of the one.
      const isRead = (one: string): boolean => isIts(one) && !(isAgain && one.endsWith('?') && !namesTwoWays(one) && namesTwoWays(questionOf(asked.spoken))), at = isAgain ? all.findIndex((one) => isRead(one) && one.endsWith('?')) : -1
      const rest = all.filter((one, i) => (i > 0 && CONFIRMS.test(plain(one))) || !(isRead(one) || (at > 0 && i > at && ADVISES.test(plain(one))))).join(' ')
      if (rest && rest.length < reply.text.length && (isAgain || (talk.put.has(asked.id) && !asksOfQuestion(heard, asked)) || isChat)) {
        code.push(isChat ? 'they just talk: what waits is not brought up' : 'the question was put to them again already: it is left out')
        reply.text = rest
      } else if (!rest && !turn.words && !turn.clip && !turn.isMine && ((await talk.oddsOf(turn)) ?? 0) < 0 && (talk.put.has(asked.id) || !await isToOpen())) {
        // With nobody else heard here lately the judge was not asked yet: people spoke to each other beside the Pro, and heard three times what the question was (2026-12-29).
        return await talk.leave(turn, { as: 'room', why: 'these words were for somebody else: the question is not put again' })
      } else if (rest.length < reply.text.length) talk.put.add(asked.id)
    }
    // "Which two do you need for the calendar?" has only their words in it, and asks what is to be known: no echo (2027-01-01).
    if (!turn.words && isEcho(reply.text) && !(asksWith_(reply.text) && await isToOpen())) {
      code.push('it only said back what it had heard: that is no answer')
      reply.text = ''
    }
    // What is for Chief gets an answer, whatever the model takes it for: a question of theirs had met silence (2026-12-29). It is that where the
    // judge says so, and with a name out of what Chief has just said. A greeting in the middle of a talk may be for whoever came in.
    const speaks = speaksOfIt(turn.before, heard, talk.reader.agents())
    const isMute = !reply.text && reply.isMarked && isBare() && !acting && !turn.isRefused && !turn.mayBeCall
    if (isMute && (await isMeant() || (speaks && !turn.clip))) {
      code.push(speaks ? 'they speak of what Chief has just said, with a name out of it: that is for Chief, so the model is asked for an answer' : 'that was for Chief, and the model had nothing to say to it: it is asked for an answer')
      reply = await askPlain(`They speak to you${speaks ? `, of what you have just said: "${turn.before}"` : `: "${asSaid(turn)}"`} If an agent is to do something, offer that, with the mark. Else say one short sentence to what they said${speaks ? '' : ', and where you do not know it, say so'}. Answer ${inSay(talk.tongue)}`)
      if (!reply.text && !isYesOrNo(heard) && await isToOpen() && (!isToDo || await isOfIt(asked!))) return await saysOpen(asked!)
      // Its offer was all that came of it: "Noted." in its place lost that, and a yes to "Noted." met silence (2027-01-01).
      if (!reply.text && isBareOffer && (!reply.mark || reply.mark === 'broken' || talk.isBareMark(turn, reply.mark))) {
        code.push('it has nothing but an offer that does not say what it is about: they are asked what')
        return await talk.finish(turn, whichThingSaid(mark.words), { heardBySession: true })
      }
      if (!reply.text) code.push('and nothing again: they hear what code knows of it')
      reply.text ||= await lastWord(turn, isChat, unseen)
    }
    // Before it is cut: "Want to hear it?" had stayed of what is not said, and the end of the answer had made room for it.
    const whole = once(talk.withoutOthers(turn, reply.text, { isOffer: reply.mark !== undefined }))
    const room = wantsMore(heard) ? MORE : background ? { sentences: 3, letters: 170 } : FEW
    reply.text = few(whole, room, turn.words)
    // That nobody has said what they ask is never what goes: its agent is asked behind it.
    const untold = sentences(whole).find((one) => !one.endsWith('?') && endsUntold(one, names_()))
    if (untold !== undefined && !sentences(reply.text).includes(untold)) reply.text = few([untold, ...sentences(whole).filter((one) => one !== untold)].join(' '), room, turn.words)
    if (reply.text.length + turn.words.length < whole.length - 1) code.push('shortened to what they listen to')
    if (turn.spoken && reply.text) code.push('what it wrote after that is not said')
    // It meant nothing to be heard, and there was nothing to do.
    if (!whole && (reply.isMarked || turn.mayBeCall) && (!turn.clip || turn.clip.text === turn.held) && !turn.spoken && !did() && !acting && (!turn.isRefused || turn.mayBeCall)) {
      if (turn.mayBeCall) { talk.callAt = talk.now(); talk.tongue = turn.tongueWas ?? talk.tongue }
      if (await isToOpen()) return await saysOpen(asked!)
      return await leaves('the model means that this was not for Chief')
    }
    // It read something and has seen nothing of how one stands, or wrote its thinking alone: code knows more than that. That nobody has said a fact is an answer, and is heard in its own words.
    if (!acting && !reply.mark && isBare() && ((!asked && saysUnseen(whole) && turn.hasFound && asksHowOneIs(heard)) || (!whole && !reply.isMarked))) {
      const untold = whole ? undefined : untoldBy(turn), own = untold ?? await talk.known(turn)
      if (own) return await talk.finish(turn, own, { heardBySession: true, isModels: untold !== undefined })
      if (!whole && !asked && !turn.isAgain) return await onceMore(turn)
      if (!whole) reply.text = await lastWord(turn, isChat, unseen)
    }
    if (!acting && !isChat && !reply.mark && saysUnseen(whole)) reply.text = unseen(heard, turn.words ? '' : reply.text).trim()
    // It made nothing of them, and only asks what they meant. Where others speak to each other there is always more of that, and each question
    // opens the microphone anew: one is enough there, and they lead from then on. What was an order or a question of theirs is asked
    // back as ever, and so is which agent they mean. What it offers to do is no such question: "The site still has the old price." is
    // an order as many give one, and it was lost with the offer.
    if (!asked && !acting && !maybe && !did() && !turn.clip && !isQuestion(heard) && !isOrder(heard) && asksMeaning(questionsIn(reply.text)) && !mentioned(talk.reader.agents(), questionsIn(reply.text)).length) {
      if (talk.talking?.hasAsked && talk.isCrowded()) {
        code.push('nothing could be made of this either, and others speak here: they lead from now on')
        return await talk.finish(turn, SAID.loud[talk.tongue], { heardBySession: true, ends: true })
      }
      turn.asksWhat = true
    }
    // They know now what it is about, have what they asked behind their "yes", which has not been taken, or more of what they have not heard yet: the question comes, so that their next one is to that.
    const again = asked && !turn.spoken && (background || (isFirst && !did()) || (!isKnown && asksMore(heard))) && (turn.words || reply.text) && !`${turn.words} ${reply.text}`.includes('?') ? questionOf(asked.spoken) : ''
    if (again && tongueOf(again, talk.tongue) === talk.tongue) return await talk.finish(turn, `${reply.text} ${again}`.trim(), { heardBySession: true, isModels: true, mark: reply.mark, asks: asked!.id })
    // Only code brings a question again: what the model promises of a reminder never comes.
    if (!did() && !turn.words && (promisesReminder(whole, ofReminding) || (reply.text && !reply.text.endsWith('?') && remindsOf(heard) !== undefined))) {
      talk.log('talk: a reminder was asked for, and there is none')
      code.push('it promised a reminder, and there is no clock for that')
      // Only the promise goes, where there is one, with a "will do" before it. Its question stays last.
      const kept = sentences(whole).filter((one) => !promisesReminder(one, ofReminding)), isPromised = kept.length < sentences(whole).length
      const rest = isPromised ? few(kept.filter((one) => !one.endsWith('?') && !isBareNoted(one)).map((one) => behindAgreeing(one, heard)).filter(Boolean).join(' '), FEW) : ''
      reply.text = [rest, SAID.noReminders[talk.tongue], isPromised ? questionsIn(kept.join(' ')) : ''].filter(Boolean).join(' ')
    }
    // One behind what they hear already is taken back in its place.
    if (!did() && turn.words && sentences(whole).some((one) => promisesReminder(one, ofReminding))) {
      code.push('it promised a reminder, and there is no clock for that')
      const all = sentences(reply.text)
      reply.text = [...all.filter((one) => !one.endsWith('?') && !promisesReminder(one, ofReminding)), SAID.noReminders[talk.tongue], ...all.filter((one) => one.endsWith('?'))].join(' ')
    }
    // "Noted." to who asked for something is taken for done, whoever wrote it.
    if (!did() && !turn.sent.length && !turn.words && isBareNoted(reply.text) && (isQuestion(heard) || asksForIt(heard))) {
      code.push('they asked for something, and nothing came of it: "noted" would sound as if it had')
      reply.text = await lastWord(turn, isChat, unseen)
    }
    // Nothing says that it was for Chief, and others are about.
    if (!did() && !turn.words && !turn.clip && !turn.spoken && asksForIt(heard) && [SAID.notDone, SAID.noAnswer, SAID.notSure].some((one) => one[talk.tongue] === reply.text) && talk.isCrowded() && !await isMeant()) {
      talk.passesOver(turn)
      return await talk.leave(turn, { as: 'room', why: 'nothing came of it, and others are about who may have been meant: nothing is said' })
    }
    const offer = offers && reply.text.endsWith(askSaid(talk.nameOf(offers.agent), talk.tongue)) ? offers : undefined
    // "Do you mean Garden?", to a name that nobody has: what they said is kept with it, and their yes takes that along.
    const near = offer || did() || turn.sent.length ? undefined : nearAsked(talk.reader.agents(), heard, `${turn.words} ${reply.text}`)
    if (near) code.push('it asked whether one is meant that sounds like the name they said: what they said is kept with that')
    await talk.finish(turn, reply.text || (turn.clip || turn.sent.length ? '' : turn.did ? SAID.okay[talk.tongue] : SAID.sorry[talk.tongue]), { heardBySession: true, isModels: true, mark: reply.mark, ...(offer && { offer }), ...(near && { near }), put: !reply.text && !turn.words ? undefined : turn.unclear !== undefined && asked && reply.text.endsWith('?') ? { of: asked.id, option: turn.unclear, how: 'back' } : put, view: told.view, ...(background && { asks: asked!.id }) })
  }

  /** What is behind a decision: what its agent was asked last before it, and its own message that needs them. */
  const backgroundOf = async (d: Decision): Promise<NonNullable<Talked['background']>> => {
    const near = await talk.reader.read(d.agent, { before: d.message + 1, limit: 60 })
    const order = near.findLast((one) => one.from === 'person') ?? near.findLast((one) => one.from === 'other')
    const wrote = near.find((one) => one.n === d.message)
    return { who: talk.nameOf(d.agent), ...(order && { order: oneLine(order.text, 400) }), ...(wrote && { wrote: outward(wrote.text, { most: OTHERS_LETTERS, asks: asksIn(wrote.text), flat: true }) }) }
  }

  /** When Shop last changed the prices is no question of how it stands: "Shop finished at nine." answers nothing. That Shop has not said it, and Shop is asked (`whoKnows`). */
  const untoldBy = ({ heard, asked }: Answering): string | undefined => {
    if (!asked && asksOwnMind(heard)) return SAID.notToldMe[talk.tongue]
    const [of, ...more] = !asked && asksFact(heard) ? mentioned(talk.reader.agents(), heard) : []
    return of && !more.length ? untoldSaid(talk.nameOf(of.agent.id), talk.tongue) : undefined
  }
  /** The model had nothing for them, however often it was asked: what code knows of the one they ask about, that Chief has seen nothing of it, or
   *  that it has no answer. "I couldn't make that out. Once more?" had them say again what was heard well (2026-12-30). What only tells something
   *  gets "Noted."; with a question before them that could be taken for its answer, and they are asked to say it once more. */
  const lastWord = async (turn: Answering, isChat: boolean, unseen: (heard: string) => string): Promise<string> => {
    const { heard, asked } = turn
    return untoldBy(turn) ?? await talk.known(turn) ?? (isQuestion(heard) && !isChat && !asked ? unseen(heard) : SAID[isQuestion(heard) ? 'noAnswer' : asksForIt(heard) ? 'notDone' : asked && !isNote(heard) ? 'sorry' : 'okay'][talk.tongue])
  }

  /** The model looked something up for [turn], or wrote something. */
  const wasAtIt = (turn: Answering): boolean => hasLooked(turn) || turn.runs.some((run) => run.out.trim() !== '')
  /** It looked something up: only then can it be said that nothing was seen of it. What it had begun to write before it was gone tells nothing of that. */
  const hasLooked = (turn: Answering): boolean => (turn.looks?.length ?? 0) > 0 || turn.runs.some((run) => (run.tools?.length ?? 0) > 0)
  /** The model failed, or wrote nothing to be heard: they hear that it takes a moment, and it is asked once more. */
  const onceMore = async (turn: Answering): Promise<void> => {
    turn.code.push('no answer came of that, and code knows none: it is asked once more')
    Object.assign(turn, { isAgain: true, looks: [] })
    talk.hold(turn, true)
    await byModel(turn)
  }

  return { wasAtIt, hasLooked, hearRun, onceMore, byModel }
}
