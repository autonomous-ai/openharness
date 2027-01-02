/**
 * What needs no model: a choice, their own words for it, an order, whether it was done, why, and what they decided. In the time speech
 * takes.
 */
import { newOrderIn } from '../newOrder.js'
import { modeIn } from '../ofChief.js'
import { askedLeft, joined, limitEach, onlyOf, partOfEach, someOf, splitFor } from '../eachOwn.js'
import { orderAskedWhy, theirReasonSaid, type TheirOrder } from '../whyTheirs.js'
import { askedWith, openParts, inPlaceOf, isInIt, makeThat, partsOf, whoIsSaid } from '../otherPart.js'
import { saysOnlyNot, beginsAnew, openEnd, isOfKind, takesOne, namedAnew, thingIn, inItsPlace, soundsIn, isPutRight, isWhomAlone, notThe, saysMore, putsRight, rightsOrder, saysNotOne, answerAskedWhy } from '../thatOne.js'
import { asksOfOne, isAllNamed, otherWay, asksWhatOther, askedForSaid, otherSaid, isAllTold, isOfLast, meantOf, pickedSaid, picksOf, pointedAt, pointsAt, whichOneSaid, twoIn } from '../thatOne.js'
import type { Decision, Mode } from '../../types.js'
import { asHeard, takes } from '../../decide/advice.js'
import { argues, isForNow, leavesAsIs, leavesThat, isWithAnother, isYesPastNod, isPlainYes, isYesTo } from '../anew.js'
import { isGrave } from '../../decide/final.js'
import { yesTo } from '../../decide/yesTo.js'
import { asksMode, MODE_SAID } from '../../decide/mode.js'
import { REST } from './self.js'
import { asSaid, bareWords, callsChief, withJoin } from '../lead.js'
import { SURELY, wasForMe } from '../toWhom.js'
import { type Exchange, LATELY_MS, type Stands, took } from '../brief.js'
import { answersOpen, dontOf, dontTell, flatNo, holdsStill, isOfNo, NO_STOP, undoing, isPolite, otherCount, callsSaid, changeOf, meantSaid, isChange, isDismay, isForNext, isNoAfterAll, isStopping, lastOf, mayLeave, needless, neverMinds, notForIt, onlyNo, saysWait, startles, STOP_MS, stopping, stopsThat, stopsWhatWent, stopsWhom, stopWork, wantsBack, wantsNone, isOnlyHowMany } from '../change.js'
import { asBehind, behindOf, forOther, goesOn, otherMeant, turnsRound } from '../behindIt.js'
import { isBreach, isIdea, isOpen } from '../check.js'
import { choiceOf, goesAhead } from '../choice.js'
import { LATER_MS } from '../decisions.js'
import { asksAnew, isBareYes, asksBack, amends, isOnlyLimit, changesIt, isSureYes, isUnsure, type Again, type Delivered } from '../deliver.js'
import { endingIn, endsBy, endsUnasked } from '../ending.js'
import { freshFor, type Fresh, unknownStates } from '../fresh.js'
import { everything, project, projectAsked, troubles } from '../going.js'
import { ruleWords, anyBut, within, asksTheQuestion, NO_LIMIT, asksIfAny, asksThem, isYesAnew, sendsOff, thinksAloud, afterYes, EN_JUST, answersIt, isAllDoubted, isHum, hasMoreParts, asksAgain, asksWhatAsked, wantsItReadBack, asksAsWritten, asksBackground, asksTold, asksBeside, asksByNo, asksDecided, asksElse, asksMore, asksOfIt, asksOptions, asksPicture, asksSent, asksStuck, asksTrouble, asksView, asksViewOf, asksViewOn, asksWhatFor, asksWhatItWas, asksWhichOne, asksWhy, beforeDoubt, beforeEnough, beginsNo, breaksOff, chosenOf, content, doubts, endsAsking, forbidden, hadEnough, isAnswer, isBareHum, isForChief, isGlad, isGladYes, isNo, isNoRetry, isOneAsked, isOrder, isOwnAnswer, isQuestion, isRetry, isShaky, isYesInDoubt, isTold, isYes, isYesOrNo, letsItBe, maybeOfIt, misheard, namesElse, namesThing, optionOf, ordersIt, piecesOf, plain, readsAsAnswer, readsAsWish, saidOfIt, saysBye, saysNot, saysStop, saysThanks, saysThere, saysTheRest, saysWhat, saysWhen, shares, shortOf, stopsShort, takenBack, tongueOf, turnsAway, unasked, understood, wantsAsked, wantsQuiet, wrongTongue, yesAndWhen, askedBehindYes, handsOver, leavesIt, passesOn, isLedByAnswer, takesBackBefore } from '../heard.js'
import { asksElsewhere, sharesByChance } from '../heard.js'
import { asksWhatEach } from '../heard.js'
import { firstOf, gotOfLate, lastForSeveral } from '../trueWords.js'
import { isBareNoted, list, whichStopsSaid } from '../speech.js'
import { handedSaid, handsTo } from '../hands.js'
import { asksForIdea, asksWhose, dropsForNow, giveSaid, givesTo, IDEA_SAID, ideaLater, ideaView, likesIdea, saysOfIdea, saysToIdea, seasonIn, waitBehind, wantsIdea, wantsNew } from '../initiative.js'
import { refuses, saysInstead } from '../instead.js'
import { isNotAdded, isResting, lastingIn, lastingOf, lastingOfIdea } from '../lasting.js'
import { agrees_, agreesTo, leaving, letsGo, saysDone } from '../letgo.js'
import { asksLimits, limitsSaid } from '../limits.js'
import { asksWhereWas, whereWasSaid } from '../whereWas.js'
import { namedBeside } from '../matter.js'
import { isLeftOut, veiled, wantsKept, whoHasKept } from '../notAloud.js'
import { keptSaid } from '../report.js'
import { handles, type Mention, mentioned, NAMED, named, namedIn, whichOf } from '../names.js'
import { doubtsAnswer } from '../nearName.js'
import { stamp } from '../page.js'
import { readRule, type Clarification } from '../rules.js'
import { nearTo } from '../near.js'
import { afterPutOff, asksForRest, asksWhatSaid, asksOfItself, asksWhatsNew, BUSY_MS, busyUntil, enoughFor, enoughUntil, greetSaid, hasNoTime, isAtIt, isBackAgain, isGreeting, isOfItsVoice, isOfTheTalk, isWait, leadsWithYes, ofItselfSaid, quietSaid, setsTime, saysItself, wantsIt, whenIn, type OfItself } from '../opening.js'
import { couldDo, wantsOf } from '../could.js'
import { inTime } from '../orders.js'
import { answersThem, justOf, isForMore, notItsAsker, saidYesToWhom, saysAllDo, talkOfWhom } from '../saidWhom.js'
import { heardOpenSaid, noneWentSaid, noYesSaid } from '../speech.js'
import { givenWith, quietBehind } from '../handedWith.js'
import { givesPlainly, isGraveVerb, CHANGE_MS, namesOther, othersNamed, yesOrNoIn, ordersOther, whomTold, takesYesBack, isLimit, isMoreOfIt, isOfTheYes, isToOther, limitNaming, yesAnd, onlyOther, yesForOther, answeredLately, whoSaid } from '../other.js'
import { hangsOn, limitsByOther, limitThen, lookAt, looksFirst, matterOf, noAhead, orderToOne, othersThan, saysKept, withoutOrders } from '../orderToOne.js'
import { givesNothing } from '../reads.js'
import { keepsAll, keepsNone, keptOf, namedOnly, takesRest } from '../someStay.js'
import { asksWhatWaits, inWords, leftSaid, moreWaits, offSaid, stillOpenSaid, stuckSaid, topicIn, wantsTopic } from '../picking.js'
import { asksOfWork, asksWhether, openAskedFor, standsSaid } from '../askedFor.js'
import { asksOwn, asksReady, sinceSaid, whetherDone } from '../plain.js'
import { namesOne, tellsToDo, whatThat } from '../whatThat.js'
import { asksWhichOf, hasThatSaid, notYetThat, wentElsewhereSaid } from '../speech.js'
import { placeChosen, placeFor, wantsRead } from '../readOut.js'
import { hasNameOf, isAnothers, isPlaceOnly, namedOf, optionAt, saidTo, toldOf } from '../whichOpen.js'
import { besideYes } from '../room.js'
import { limitNow } from '../limitNow.js'
import { isNone, wantsAll } from '../narrows.js'
import { refused } from '../refused.js'
import { orderedOf, startsDoing, noStandsSaid, nothingWentSaid } from '../speech.js'
import { butWaits, whatToDoSaid, throughSaid, asksSaid, whoDoesSaid, askedSaid, askingSaid, areThereSaid, leaveSaid, askWhatSaid, hoursSaid, isThereSaid, toldThen, notToldSaid, asksRest, backSaid, MOST_LETTERS, asksHalf, awaySaid, anotherSaid, halfHeard, sentences, arrivedSaid, canceledSaid, notSentSaid, offerSaid, sendingSaid, stoppedSaid, toldSaid, neverWentSaid, asksUnsent, saysUnsent, type Went, asksThemAgain, asksWhole, asksWhatStays, bareOption, crowdSaid, decidedSaid, glanceSaid, isBehind, isUntold, knowsSaid, nothingSaid, onlyThisSaid, optionsSaid, questionsIn, SAID, sayable, saysWaits, takesYes, tellSaid, thatOneSaid, viewSaid, waitsSaid, waitsYet, whichSaid, whySaid, hadNoAnswer, saysUnknown } from '../speech.js'
import { BYES } from '../../standby.js'
import { noneOr, otherThing, thingChosen, twoSaid } from '../otherThing.js'
import { goesOrStays, keptBy, leavesAll, speaksOf } from '../standsWith.js'
import { withChange } from '../withChange.js'
import { yesWords } from '../ownOffer.js'
import { tellsOfThemselves } from '../settled.js'
import { isNoToIt, notThose, REMOVES, lowered, behindAnswer, behindOrder, staysOf, sparesPart, keepsPart, insteadOf, insteadWith, goesOf, hasAll, insteadSaid, isHalfLimit, isInOption, isWrongOne, isOnlyNo, keyOf, limitOf, limitsIt, limitsNot, saysWhatStays, limitToIdea, namesSaid, repeatsLimit, saysWhole, withLimit, otherAct, yesFirst, yesInItsWords, yesWithMore, sendsIt, yesIn, leadsLimit, POINTS_AT, isPutOff, onlyThat, asksToKeep } from '../second.js'
import { dueSaid, asksDeadline, asksOnly, asksWho, deadlineSaid, namesDue, saidTimeOf, spokeOfTime, tooLateSaid } from '../deadline.js'
import { againAt, offersToKeep, wantsTime } from '../time.js'
import { namesTwoWays, questionOf } from '../sound.js'
import { asksChief, onlyEndsQuiet, type QuietWish, quietWish, takesBack, withoutQuiet } from '../quiet.js'
import { takenFor } from '../unlike.js'
import { loudness, setLoudness, type Loudness } from '../volume.js'
import { drops, hasTime, holdsBack, passedOn, proposes } from '../words.js'
import { onlyLater, onlyLaterAt, wasSaid, asksLater, beforeDeadline, isOnlyOf, laterAt, putsOff, atSaid, clockSaid, remindsAbout, remindsOf, thenSaid, timeIn } from '../when.js'
import { whoseWork } from '../whose.js'
import { isOfAnswer } from './byList.js'
import { BACK_LETTERS, STILL_MS, TABLE_MS, type Talking, type Answering, onlyCameFor, putsOwn } from './talking.js'
import { repeatsDrop, soundsGone, yesToDrop } from '../gone.js'
import { namesAnother, optionSaid, type Said, type Standing } from './answer.js'

/** Two times this near are the same: "tonight at ten" to "tonight?". */
const SAME_TIME_MS = 3 * 60 * 60_000
/** What went so shortly before they opened the talk again has just gone. */
const JUST_MS = 2 * 60_000
// A pause leaves the report on the screen.
const DISMISS_REPORT = /^(?:please )?(?:(?:let|leave) (?:it|that|this) (?:be|alone)|(?:skip|drop) (?:it|that|this)|bỏ qua(?: đi)?|cứ để vậy)$/u
/** What limits a yes, wherever it stands behind it, and what does only right behind it: "yes, but only until ten", "yes. Not today". */
const LIMIT = 'but|only|except|unless|until|till|as long as|nhưng|chỉ|trừ|miễn', LIMITS = new RegExp(`^(?:${LIMIT}|just|not|đừng|không|đến|tới)(?= |$)`, 'u')
/** What a yes hangs on, right behind it. "When Shop is done" reads as a question, and is one with its mark or turned round. "If you like" and "when you're ready" are only manners. */
const HANGS = /^(?:(?:if|when|once|after|before|without|nếu|khi|sau khi|sau|trước khi|trước)(?= ))(?! (?:you (?:like|want|can|think so|wish|say so|are ready|re ready|have time)|that s (?:ok|okay|fine|all right)|possible|em (?:muốn|thích|rảnh)|được|có thể)(?: |$))/u
/** Less of it than was asked for. */
const RIGHT_BEHIND_MS = 30_000
/** What Chief reads back ends so, whatever stands in it: 'To "All 12, or only the 2 oldest?" should I tell Lamp: only the 2 oldest?' names two ways and asks for a yes all the same (2027-01-01). */
const READS_BACK = /(?:^|[\s"])(?:should|shall) i (?:tell|ask|have) [^?]*\?$|, đúng không\?$/iu, IT_IS = /^(?:(?:ừ|vâng|dạ) )?đúng(?: (?:rồi|vậy|thế))?$/u
/** How long, how many, when, where, who: what is told then is a fact, and argues for nothing. */
const ASKS_A_FACT = /^(?!.*(?: |^)(?:should|was|were|did|nên)(?: |$))(?:(?:and|so|okay|ok|but|và|thế) )*(?:how (?:long|much|many|big|old|far|often|soon|wide|high|heavy)|when|where|who|by when|what (?:does|would|will) (?:it|that|this) cost|mất bao lâu|bao lâu|bao nhiêu|mấy|khi nào|ở đâu|ai)(?= |$)/u
/** A yes, with no more than "okay" before it: "okay" alone may be a nod. */
const OKAY_YES = /^(?:(?:okay|ok|oh|well|all ?right|great|good|cool|à|rồi)[,.!]? )?(?:yes|yeah|yep|yup|ừ+|vâng|dạ)(?:,? (?:please|nhé|ạ))?[.!]?$/iu
const NARROWS = /(?:^| )(?:only|just|chỉ|mấy|những) | thôi$/u
/** Its own words of itself: "I will write it", "my branch". */
const OF_ITSELF = /(?:^| )(?:i|my|me|myself|mine|we|our|us|ourselves|tôi|tao|mình)(?= |$)/u
const hangs = (rest: string): boolean => HANGS.test(plain(rest)) && !/\?\s*$/u.test(rest) && !/^when (?:is|are|was|were|will|would|can|could|should|do|does|did|s|has|have) /u.test(plain(rest))
const HAS_LIMIT = new RegExp(`(?<!\\p{L})(?:${LIMIT})(?!\\p{L})`, 'giu'), LIMIT_WORDS = new RegExp(`(?<=^| )(?:${LIMIT})(?= |$)`, 'gu')
/** The limit that they put to a yes, in their words, whether it stands apart from it, and '' where it is no whole one: nothing, a yes again, or
 *  one word that names no thing and no time. "Yes. But Yes." is what a recognizer
 *  made of "yes, but not today", and the yes went alone (2026-12-30): code cannot tell which words are missing, so each is asked back.
 *  Of what cannot be taken back whatever stands beside a yes is asked back (second.ts). */
interface Limit { said: string; isApart: boolean; before: string }
const limitOnYes = (words: string, isIts: (before: string) => boolean = () => false, options: string[] = []): Limit | undefined => {
  const heard = words.replace(NO_LIMIT, (one) => ' '.repeat(one.length)), rest = afterYes(heard)
  // An option's own words are never a limit: "pictures only", to "Keep the old video, or use pictures only?".
  const isOptions = (at: number): boolean => { const from = Math.max(0, ...[...heard.slice(0, at).matchAll(/[,.;:!?…]/gu)].map(({ index }) => index + 1)), clause = plain(afterYes(heard.slice(from).replace(/[,.;:!?…][^]*$/u, ''))); return clause !== '' && options.some((one) => hasAll(one, clause)) }
  const isBehind = rest !== heard && ((LIMITS.test(plain(rest)) && !/^just /u.test(plain(rest))) || hangs(rest)) && !isYes(rest) && !isOptions(heard.length - rest.length)
  const first = [...heard.matchAll(HAS_LIMIT)].find(({ index }) => !isOptions(index))?.index
  // "Yes, the May photos only.": at the end it limits what stands before it.
  const isTail = first !== undefined && rest !== heard && /^only$/u.test(plain(heard.slice(first))) && !/^(?:(?:just|the|this|that|those|these|it|them|one) )*only$/u.test(plain(rest))
  const at = isTail ? heard.length - rest.length : first ?? (isBehind ? heard.length - rest.length : -1)
  if (at < 0 || !(piecesOf(heard.slice(0, at)).some((one) => agrees_(one) || isGladYes(one)) || (/[,.;:!…–-]\s*$/u.test(heard.slice(0, at)) && isIts(heard.slice(0, at))))) return undefined
  const said = heard.slice(at).replace(/[\s.!…,;]+$/u, ''), what = plain(said).replace(LIMIT_WORDS, ' ').trim()
  const isNone = what === '' || isYes(what) || (!what.includes(' ') && !/\d/.test(what) && !content(what).length && !saysWhen(what))
  return { said: isNone ? '' : said, isApart: /[.!?…]\s*$/u.test(heard.slice(0, at)), before: heard.slice(0, at) }
}
/** Who or what begins a sentence of its own: "I'm off for lunch" is no part of the order before it. */
const OWN_SENTENCE = /^(?:coming|next|right now|right away|now|at once|for sure|ngay|i|we|you|he|she|it|they|that|this|there|here|let|tôi|mình|anh|chị|em|nó|họ|đó|đây|để)(?= |$)/u
/** Six words at most, and none that gives an order: "make it five minutes" is about when. */
const ONLY_WHEN = /^(?!(?:please )?(?:tell|ask|have|send|remind|message|order|let|bảo|nhắn|nhắc|nhờ|gửi|báo) )(?:\S+ ?){1,6}$/u
/** How a question begins that the recognizer gave no mark. "When Shop is done" and "should be fine" ask nothing. */
const BEGINS_ASKING = /^(?:(?:how|what|who|why|which ones?)(?: \S+){0,2} )?(?:(?:how|what|who|why|when|where) )?(?:(?:is|are|was|were|does|did|has|had)(?:n t)?|haven t|have(?= (?:we|you|they|i) )|do(?=n t (?:we|you|they|i) )n t|will|would|can|could|should|many|much|long|old) (?!(?:be|do|work|have|not|fine|good|great|ok|okay)(?= |$))/u
/** A yes, and nothing of what or whom it is for. */
const BARE_YES = /^(?:(?:oh|ah|well|ok|okay|yes|yeah|yep|yup|sure|right|fine|good|great|exactly|do it|go ahead|please do|có|ừ|vâng|dạ|được|rồi|đồng ý)(?: |$))+$/u
/** Asked, and no question: they mean yes, or want it done. */
const ONLY_URGES = /^(?:why not|what the (?:heck|hell)|what are you waiting for|(?:can|could|will|would) you(?: (?:please|just))*(?: (?:do|send|start|get|go)(?: |$).*)?)$/u
/** Words that say nothing new behind what was asked. */
const FILLS = new Set('thing yes ok okay right please now then will you can đi nhé nha được không hả à ạ luôn'.split(' '))
/** "Make them round.", "draw them round": "them" is what is asked about, and what stands behind it is the answer, whatever the verb. "Photograph them." has nothing behind it. */
const MAKES_IT = /^\p{L}+ (?:it|them|this|that|these|those|nó|chúng|tụi nó|mấy cái đó|cái đó) (?=\S)/u
/** "Tell Shop to go with the cloth one." */
const PICKS_ONE = /^(?:take|use|pick|choose|keep|go (?:with|for)|make it|do the|lấy|dùng|chọn|xài|giữ|làm cái) /u
/** "Who asks that?": its name is what they want. */
const ASKS_WHO = /(?:^| )(?:who|whom|which agent|ai|đứa nào|con nào)(?= |$)/u
/** "Remove them, but keep the last three.": the order stands there already. */
const SAYS_IT_OVER = /^(?:(?:delete|remove|erase|clear|drop|wipe|trash)(?: (?:it|them|all|everything|the rest))+|(?:xóa|xoá|gỡ|bỏ|dọn)(?: (?:nó|chúng|hết|đi|tất cả))+)[,\s]+(?=(?:but|and|nhưng|mà|và) )/iu
/** How sure the reader has to be that it is a no, or "later", to all of it, and how sure at most where a part may stay. */
const SURE_NO = 0.8, PART_NO = 0.45
/** How much is to stay, behind what was read back and cannot be taken back (second.ts staysOf). */
const staysHere = (turn: Answering): ReturnType<typeof staysOf> => {
  const { second, before, asked } = turn, all = turn.whole ?? turn.heard
  // "Mấy món canh phải để lại." asks for no number.
  return second && !isQuestion(all.replace(/^mấy /iu, '')) && !hasAll(before, all) ? staysOf(all, `${before} ${asked ? `${asked.question} ${asked.spoken} ${asked.options.join(' ')}` : ''}`) : undefined
}
/** What is not to be, or is to stay, behind a yes to what was read back: "no videos" of "yes, no videos". Nobody has to read that as an answer: taken for an order of its own it went without what it limits. "To Mina, not Maya." puts one in the place of the other. */
const notIn = (heard: string, { second, before, stands: { offer, crowd } }: Answering): string | undefined => {
  const limit = second && !(offer?.words ?? crowd?.message)?.includes(', ') && isLedByAnswer(heard) && !beginsNo(heard) && !isQuestion(heard) ? limitOf(heard) : undefined
  return limit !== undefined && (limitsNot(heard) || saysWhatStays(heard, before)) && staysOf(heard, before) !== 'all' && !hasAll(before, limit) && !amends(heard, before) ? limit : undefined
}
/** The question behind a yes to [before], without what joins it: "but which ones are they?" "Có ai dùng không?" has no yes in it, "yes, delete them?" asks nothing new. With a limit or a choice beside it, it is more than a question. */
const questionBehind = (heard: string, before: string): string | undefined => {
  const parts = /^\s*([^.,;!?…]+)[.,;!…]+\s+(\S[^]*)$/u.exec(heard), behind = afterYes(heard), first = parts && BARE_YES.test(plain(parts[1]!)) ? parts[1]! : behind === heard ? '' : heard.slice(0, heard.length - behind.length)
  if (!first || !BARE_YES.test(plain(first))) return undefined
  if (parts?.[1] !== first && /^\s*có\s*$/iu.test(first)) return undefined
  const then = heard.slice(heard.indexOf(first) + first.length).replace(/^[\s,.;!…–-]*(?:(?:and|but|so|oh|wait|mà|và|nhưng|thế|ờ|à)[\s,]+)*/iu, ''), words = plain(then), its = new Set(plain(before).split(' '))
  if (sentences(then).length > 1 || ONLY_URGES.test(words) || agrees_(then.replace(/[?\s]+$/u, ''))) return undefined
  const isAsking = BEGINS_ASKING.test(words) || asksIfAny(then) || (/\?\s*$/u.test(then) && !HOLDS_IT.test(words) && words.split(' ').some((word) => !its.has(word) && !FILLS.has(word)))
  return isAsking ? `${then.charAt(0).toUpperCase()}${then.slice(1)}` : undefined
}
/** What may stand for the thing in a yes that says the act: "Delete them." */
const THEM = new Set('it that this them those these all please now then yes ok okay nó chúng đi luôn hết nhé'.split(' '))
/** What only leads up to an answer: "Actually, yes." */
const LEADS_UP = new Set('actually alright listen look know what honestly chief thật ra này'.split(' '))
/** What stands before a yes to [before] that does not begin their words: "How is the map going?" of "How is the map going? Delete them." In one recording nobody can tell whether the end is theirs: a loudspeaker right behind them had deleted it (2027-01-02).
 *  [isOther]: it is of another matter. Undefined where the yes begins it, only words that lead up to it stand before it, or a limit does. [isNo]: a no, a doubt or a word to wait, which has readers of its own: a yes behind it is none. A comma parts them only behind a question: "Garden checked them, go ahead." is one breath. */
const aheadOfYes = (heard: string, before: string): { ahead: string; isOther: boolean; isNo?: true } | undefined => {
  const parts = heard.match(/[^.!?…,;]+[.!?…,;]*/gu)?.map((one) => one.trim()).filter(Boolean) ?? [], its = new Set(content(before)), own = new Set(plain(before).split(' '))
  const isYesTo = (words: string): boolean => isBareYes(words) || BARE_YES.test(plain(words)) || (lastingOf(words) !== undefined && plain(words).split(' ').every((word) => own.has(word) || THEM.has(word)))
  const at = parts.findIndex((_, i) => isYesTo(parts.slice(i).join(' ')))
  if (at < 1) return undefined
  const ahead = parts.slice(0, at).join(' ').replace(/[\s,;]+$/u, ''), bare = plain(ahead)
  if (/[,;]$/u.test(parts[at - 1]!) && !(isQuestion(ahead) || BEGINS_ASKING.test(bare))) return undefined
  if (limitsIt(ahead) || limitOf(ahead) !== undefined || ONLY_URGES.test(bare)) return undefined
  if (isUnsure(ahead) || beginsNo(ahead) || neverMinds(bare) || wantsNone(ahead) || takenBack(ahead, undefined, before)) return { ahead, isOther: false, isNo: true }
  // "Sorry. Delete them." says what it is to, and "Sorry. Yes." may be to somebody else.
  const leads = new Set(content([...LEADS_UP, ...(lastingOf(parts.slice(at).join(' ')) !== undefined ? ['sorry'] : [])].join(' '))), isOther = !isWait(ahead) && content(ahead).some((word) => !its.has(word) && !leads.has(word))
  return isOther || isWait(ahead) || (isQuestion(ahead) && !plain(ahead).split(' ').every((word) => LEADS_UP.has(word) || word === 'you')) ? { ahead, isOther } : undefined
}
const GIVES_TO = /^(?:(?:but|and|then|just|only|nhưng|mà|và|chỉ) )*(?:(?:to|for|with|cho|để) )?(?:the )?@(?: (?:and|và) (?:to )?@)*(?: (?:(?:can|could|should|will|must|does|would) (?:do|have|take|get) (?:it|that|this)|(?:does|has) (?:it|that|this)|as well|too|instead|please|then|làm(?: đi)?|đi|nhé|nha|luôn|cũng được))*$/u
/** What comes right behind an answer, and holds it back. */
const HOLDS_IT = /^(?:(?:oh|and|so|well|um|uh|ờ|à) )*(?:but|though|although|only|except|unless|if|when|once|after|before|wait|hold|hang on|stop|no|not|actually|hm+|sorry|just|first|nhưng|mà|khoan|đợi|chờ|nếu|khi|trước|dừng|đừng|khỏi|thôi)(?= |$)/u
/** A yes, and no word that only takes note: "okay, how is Docs?" */
const PLAIN_YES = /^(?:(?:oh|ah|well|ok|okay) )*(?:yes|yeah|yep|yup|có|ừ|vâng|đồng ý|do it|go ahead|please do)(?: (?:please|do it|go ahead|chief|đi|nhé))*$/u
/** Whom, or what, instead of what was said back. A reason is none: "no, it is fine as it is". */
const INSTEAD = /^(?:(?:it s|that s|this is) )?(?:to|for|with) (?!me(?= |$)|us(?= |$)|now(?= |$)|today)\S|^(?:the other|i (?:mean|meant|said)|not (?:that|this) one)(?= )|^(?:cho|với|bên|ý (?:anh|em|tôi|mình) là) \S/u
/** What is said to the one that asks: "no" of "tell him no", and "go ahead" of "yes, tell them to go ahead", which says one thing twice. "Yes, tell him no"
 *  does not. */
function passes(heard: string): string | undefined {
  const then = afterYes(heard), first = heard.slice(0, heard.length - then.length), said = passedOn(plain(then))
  return passedOn(plain(heard)) ?? (said !== undefined && ((isYes(first) && isYes(said)) || (isNo(first) && (isNo(said) || holdsBack(said)))) ? said : undefined)
}
/** An agent has an order of Chief's as the person's own words within this. */
const TAKEN_MS = 60_000
const AFTER_NO = /^\s*(?:no|nope|nah|không|thôi)\s*[,.!–-]\s*(?=\S)/iu

/** "Don't tell Docs.", with its name left out, and nothing that is kept from it: "… about the party" is not of what went. */
/** "But don't tell Shop yet." */
const NOT_YET = /(?:^| )(?:yet|now|just now|chưa|vội|bây giờ)(?= |$)/u
/** "Send that to both Garden and Kitchen, or only one of them?": a yes is to both. */
const OR_ONE = /,? (?:or|hay|hoặc) (?:just|only|chỉ) (?:one|một)[^?]*\?/iu
const TELLS_NONE = /^(?:(?:no|oh|wait|actually|please|không|khoan|thôi) )*(?:don t|do not|never|đừng)(?: (?:tell|send|ask|say|bảo|nhắn|gửi|nói))?(?: (?:it|that|this|to|cho|với|nữa|nhé|nha|please|anyone|anybody|ai))*$/u
export interface ByCode {
  ofOrder: Talking['ofOrder']
  justTold: Talking['justTold']
  stopsForGood: Talking['stopsForGood']
  behindFrom: Talking['behindFrom']
  stopsFlat: Talking['stopsFlat']
  /** They say how Chief is to be from then on: its mode, a rule, that it decides by itself or asks no more, quiet, or that something is brought back later. */
  setsIt(words: string, before: string): boolean
  /** Chief asked how long a rule holds, and [before] ends with that. */
  asksOfRule(before: string): boolean
  callsStop: Talking['callsStop']
  wouldStop: Talking['wouldStop']
  hasLasting: Talking['hasLasting']
  askToStop: Talking['askToStop']
  rightsWho: Talking['rightsWho']
  movesTo: Talking['movesTo']
  liesOpen: Talking['liesOpen']
  putsOther: Talking['putsOther']
  standsAnew: Talking['standsAnew']
  askBehind: Talking['askBehind']
  /** What of Chief's last words they point at (thatOne.ts). */
  pointsOf(turn: Answering): number[] | 'last' | 'which' | 'went' | undefined
  /** Of two recordings: whether what they said in the [first] of them counts by itself, whatever the other asks. */
  apart(first: string, then: string, d: Decision | undefined): boolean
  answersBehind(heard: string, d: Decision | undefined): boolean
  /** What code can say of what they asked, when the model is late, fails, or wrote nothing to be heard: what the agent they ask
   *  about does, or did last. */
  known(turn: Answering): Promise<string | undefined>
  /** They answer [asked] in words of their own, which go as they are. */
  isTheirAnswer(turn: Answering, asked: Decision): boolean
  /** Whether what [d] asks is what the talk is at. Undefined: something else came in between. */
  isAt(turn: Answering, d: Decision): 'said' | 'near' | undefined
  /** The one decision they name, just put to them or not, and what they say of it. Not a question, nor an order for an agent. */
  saidOfOne(heard: string, asked: Decision | undefined): { d: Decision; words: string; isIt: boolean } | undefined
  /** What they say to the question before them, and something of its own right behind it. */
  thenElse(heard: string, d: Decision): { first: string; then: string } | undefined
  /** How everything goes, whether anything is broken, or how one project stands: from the page and what is open, where that has words for it (going.ts),
   *  and nothing of it is newer in Listen than on the page (fresh.ts). */
  pageSays(heard: string, asked: Decision | undefined): ReturnType<typeof everything>
  /** What is new since the page of what they ask how it stands; undefined where they ask no such thing. */
  freshOf(heard: string): Fresh | undefined
  /** Who is stuck, where nobody is but those that wait for them. */
  whoWaits(heard: string): string | undefined
  /** What they decided, where they ask that and it stands there. */
  whatDecided(heard: string): { is: string; text: string } | undefined
  /** The mode they want, or that they ask which it is (decide/mode.ts); undefined where their words are the answer to what they were asked. */
  wantsMode(turn: Answering): Mode | 'which' | undefined
  /** Whose it is that wants something of Chief itself changed, where nothing goes to an agent. It is theirs once the judge has said that it was to Chief;
   *  with no verdict, or a doubtful one, it is unknown, and they are asked. At home, where nobody else was heard, it is theirs at once and no judge is asked. */
  whoseWish(turn: Answering): Promise<'theirs' | 'unknown' | 'others'>
  /** What needs no model. True once the turn is answered. */
  byCode(turn: Answering): Promise<boolean>
  /** What code will most likely say first to [turn], at their pause: its voice is made meanwhile. Nothing is said or done by it, and where it is wrong nobody hears of it. */
  likely(turn: Answering): { text: string } | undefined
}

/** They heard it, and say so. */
/** With the name of who was to get it these call no message off: "Stop Site." is an order of its own, and "Leave it to Site." has it done. */
const NOT_OF_IT = /(?:^| )(?:leave|let|matter|để)(?= |$)|(?:^| )(?:stop|halt|dừng|ngừng|ngưng)(?: (?:please|now|lại|ngay|đi))*$/u
const TAKES_NOTE = /^(?:(?:oh|ah|well|that s|very|sounds|yes|yeah|ok|okay|à|ồ) )*(?:ok|okay|yes|yeah|yep|yup|sure|right|alright|all right|good|great|fine|cool|nice|perfect|lovely|excellent|awesome|got it|i see|understood|noted|makes sense|i know|i understand|i get it|i heard(?: you| that| it)?|(?:nghe|hiểu|biết|rõ) rồi|m+ ?h+m+|u+h+ ?h+u+h+|ừ+m*|vâng|dạ|được(?: rồi)?|rồi|tốt|hay)(?: (?:then|thanks|chief|good|great|rồi|nhé|lắm|quá))*$/u
/** So soon after Chief's words "okay" is to them. */
const BEHIND_MS = 4_000
/** "Stop." so soon behind a sentence of Chief's may be to that. */
const HUSH_MS = 1_500
/** So long a stop waits to hear whether that agent is through. */
const THROUGH_MS = 1_500
/** So often in a row something of what they said is missing, and they are asked no more. */
const GARBLED_TIMES = 3
/** So many letters of an order in what Chief had asked are that order, said back. */
const SAID_OF_IT = 40
/** To which of them, or to all of them. */
const NONE = /^(?:none|neither|nobody|no one|không cái nào|không ai)(?: |$)/u
/** A yes and no word beside it: "Okay." takes note. */
const YES_ALONE = /^(?:(?:oh|well) )?(?:yes|yeah|yep|yup|ừ|vâng|có)(?: (?:please|sure))?$/u, AGAIN_THEN = /\bask (?:again|you)\b|hỏi lại/iu
/** And of these, what is a yes all the same. */
const SAYS_YES = /^(?:yes|yeah|yep|yup|ừ|có)(?= |$)/u
/** Chief said that something waits (speech.ts), and not whose it is. */
const WAITS_FOR_YOU = /(?<!\p{L})waits? for you(?!\p{L})|việc (?:đang chờ|cần quyết)/iu
/** Something else begins with it, and is not there yet. */
const BEGINS_ANEW = /^(?:(?:and|so|oh|also|well|hey|wait|but|listen|look|okay|ok|rồi|à|mà) ?)*(?:(?:you know what|guess what|one more thing|another thing|by the way|còn nữa|à mà)?)$/u

/** "Send the letter?" "Send it.": that is its answer. */
const speaksOfSending = (d: Decision): boolean => /(?:^| )(?:send|sent|gửi)(?= |$)/u.test(plain([d.spoken, ...d.options].join(' ')))
/** "Don't send that." "Cancel my message." With the agent's name off: "Don't send it to Docs." [what]: the word for it, which may be of a question too.
 *  [rest]: what the order says. "Never tell Docs" is a rule. */
const UNSENT = /^(?:(?:no|oh|actually|please|wait|hold on|stop|ok|okay|thôi|à) )*(?:(?:do not|don t|no need to|(?:you )?(?:don t|do not) (?:need|have) to) (?:send|tell|pass|ask|message|notify)(?: (?:it|that|them|this|him|her|on|about it|anyone|anything|my message|the message|the order))*(?: to(?: (?<rest>.+))?)?|(?:cancel|drop|forget|scrap|undo|take back|hold back|never ?mind)(?: about)? (?:(?<my>my message)|(?:my|the|that|this) (?:message|order|words))|(?:đừng|khỏi|không cần|chưa cần) (?:gửi|nhắn|chuyển|bảo|(?<speak>báo|nói))(?: (?:nữa|lời|tin|đó|nó|cho nó))*|(?:hủy|huỷ|bỏ) (?:(?:lời|tin) (?:nhắn )?|nhắn )(?:(?:đó|đi|này) ?)*)(?: (?:please|then|thanks|any more|after all|now|đi|nữa|nhé|nha))*$/u
/** What an order is taken back by, and what a question may be about as well: "Send the newsletter?" "Don't send it." */
const OF_SENDING = new Set(['send', 'tell', 'pass', 'ask', 'message', 'notify', 'cancel', 'drop', 'forget', 'scrap', 'undo', 'order', 'words', 'gửi', 'nhắn', 'chuyển', 'bảo', 'báo', 'hủy', 'huỷ', 'bỏ'])
/** "Forget about Docs." */
const NOT_IT = /^(?:(?:no|oh|actually|please|wait|hold on|ok|okay|thôi|à) )*(?:forget|never ?mind)(?: about)?$/u
/** Said right after the order: of that. "No, leave it" is a no to the question. */
/** What Chief says so offers something. */
const OFFERS = /(?:^| )(?:if you (?:like|want|wish|need)|let me know|say so|could|can|would|might|nếu (?:anh|chị) (?:muốn|cần))(?= |$)/u
const LET_GO = /^(?:(?:oh|actually|please|wait|ok|okay|thôi|à) )*(?:(?:cancel|drop|forget|scrap|undo) (?:it|that|this)|take (?:it|that|this) back|i (?:(?:ve|have) )?changed my mind|never ?mind(?: (?:it|that|this))?|(?:hủy|huỷ)(?: (?:đi|nó|nhé|nha))*)(?: (?:please|then|thanks|now))*$/u

/** An option was read out of it: from the first on it is none all the same, and up to the second it is that. Between them they are asked. */
const SURELY_GONE = 0.99, HARDLY = 0.1

/** What stands around the agent they name, here as @, where they say whom it is for and no more. */
const ONLY_FOR = /^(?:(?:please|ok|okay|yes|um|just|ừ|dạ|vâng) )*(?:(?:tell|ask|for|to|(?:give|send) (?:it|that|this|them) to|(?:it|that|this)(?: s| is) for|they re for|they are for|nhắn|bảo|nói|hỏi|gửi|cho|(?:nhắn|nói|gửi)(?: (?:nó|cái đó))? (?:cho|với)) )?@(?: (?:please|then|thanks|thank you|đi|nhé|nha|ạ|em|thôi))*$/u

/** So much of what went is told at once, by code. */
const EACH = 4
const GIVES_LEAVE = /^(?:go (?:on|ahead)|carry on|continue|proceed|start)(?: (?:now|then|with (?:it|that)))?$/u
/** That Chief is to decide or answer without them, or to ask them no more, or each time; and that a rule goes. */
const SETS = new RegExp(['(?:from now on|always|never again|every time|each time|from today(?: on)?|từ (?:nay|giờ|bây giờ)|luôn luôn|lần nào cũng|mỗi lần)', '(?:don t|do not|stop|never|no need to|quit) ask(?:ing)?(?: me)?', 'you (?:can |may |should |just )?(?:decide|choose|pick)(?: (?:it|that|them|everything|all|yourself|for me|now|then))*$',
  '(?:decide|choose|pick|answer|handle|do)(?: \\S+){0,5} (?:yourself|by yourself|on your own|without (?:me|asking)|for me)', '(?:go ahead|go on|carry on) without (?:me|asking)', '(?:forget|drop|remove|cancel|delete|change) (?:that|the|this|my|all|every)(?: \\S+){0,2} rules?', '(?:bỏ|xoá|xóa|huỷ|hủy) (?:\\S+ )?quy tắc', 'đừng hỏi', 'tự (?:quyết|chọn|trả lời|làm)'].map((one) => `(?:^| )${one}(?= |$)`).join('|').replaceAll('$(?= |$)', '$'), 'u')
/** With an agent's name that is an order to it. */
const SAYS_STOP = /(?:^| )(?:stop|cancel|halt|pause|dừng|ngừng|huỷ|hủy)(?= |$)/u
export function openByCode(talk: Talking): ByCode {
  /** Whether the judge (orders.ts) says that what they said is an order, in time. */
  const isPlainOrder = async (turn: Answering): Promise<boolean> => await inTime(talk.hasOrder(turn)) === true
  const askedFor = openAskedFor({ reader: talk.reader, waits: () => talk.decisions.open().filter((d) => !isIdea(d)), ...(talk.standing && { reason: talk.standing }), ...(talk.opensNothing && { opensNothing: talk.opensNothing }), log: talk.log, trace: talk.trace, now: talk.now })
  /** They ask what an agent was told, and that is the answer. */
  const toldIn = (whole: string): { isHalfHeard?: true; says: () => string } | undefined => {
    const named = mentioned(talk.reader.agents(), whole), told = asksTold(whole, named.map((one) => one.heard))
    if (!told || (told.isHalfHeard && !talk.past.some((one) => one.sent?.length && talk.now() - Date.parse(one.t) < LATELY_MS))) return undefined
    // Where nothing went there lately, or they have written there themselves since, its conversation has the last one: the model looks there.
    if (told.isLast) {
      const of = named.find((one) => one.heard === told.of)!.agent, last = talk.past.findLast(({ sent }) => sent?.some(({ agent }) => agent === of.id))
      if (!last || talk.now() - Date.parse(last.t) >= LATELY_MS || (!last.sent!.some(({ held }) => held) && (of.personAt ?? '') > new Date(Date.parse(last.t) + TAKEN_MS).toISOString())) return undefined
    }
    return { ...(told.isHalfHeard && { isHalfHeard: true as const }), says: () => arrived(told.of === undefined ? undefined : named.find((one) => one.heard === told.of)!.agent.id, true, /(?:^| )ask(?:ed)?(?= )/u.test(plain(whole)), /(?:^| )(?:just|vừa|mới)(?= |$)/u.test(plain(whole))) }
  }
  /** They ask what each of them got: the record says it, and who got nothing is named. Shop was told of as asked, where nothing had gone to it (2027-01-01). */
  const eachIn = (whole: string): string | undefined => {
    const all = talk.reader.agents().filter(({ state }) => state !== 'stopped').map(({ id }) => id), told = asksWhatEach(whole) ? lastForSeveral(talk.past, [...new Set(all.map(talk.nameOf))], talk.now()) : undefined
    // "Garden, print the map. Bakery, is the menu ready?", and Chief knew that it was: Bakery was told of as asked (2027-01-02).
    const ofLate = asksWhatEach(whole) ? talk.past.findLast(({ t, sent }) => sent?.length && talk.now() - Date.parse(t) < LATELY_MS) : undefined, beside = ofLate ? askedLeft(talk.reader.agents(), ofLate.heard, []).flatMap(({ agents }) => agents.map(talk.nameOf)) : []
    const last = ofLate && beside.length && !(told && told.t > ofLate.t) ? { t: ofLate.t, who: [...new Set([...(told?.t === ofLate.t ? told.who : []), ...ofLate.sent!.map(({ agent }) => talk.nameOf(agent)), ...beside])] } : told
    if (talk.delivery.isSending?.()) return undefined
    // Nothing went to anybody, and the last that they spoke of was for agents: the model told them what was to go as if it had (2027-01-02).
    const before = talk.past.at(-1)
    if (!last) return asksWhatEach(whole) && before && !isQuestion(before.heard) && talk.now() - Date.parse(before.t) < TABLE_MS && mentioned(talk.reader.agents(), before.heard).length > 1 && gotOfLate(talk.past, talk.decisions.all(), talk.now())?.size === 0
      && !talk.reader.agents().some(({ personAt }) => Date.parse(personAt) >= Date.parse(before.t)) ? arrived(undefined, true) : undefined
    const since = talk.past.filter(({ t }) => t >= last.t).flatMap(({ sent }) => sent ?? []), none: string[] = [], groups: Went[] = []
    // Something went to another one since: whom they mean by that the model tells from the talk.
    if (since.length > EACH || since.some(({ agent, unwanted }) => unwanted || !last.who.includes(talk.nameOf(agent)))) return undefined
    for (const who of last.who) {
      const to = since.filter(({ agent }) => talk.nameOf(agent) === who)
      // That nothing went there is said only of who got nothing at all: an order may have been for another than it seems, or they wrote there themselves.
      if (!to.length && (talk.past.some(({ sent, knows }) => [...(sent ?? []), ...(knows ?? [])].some(({ agent }) => talk.nameOf(agent) === who)) || (talk.reader.agents().find(({ id }) => talk.nameOf(id) === who)?.personAt ?? '') > last.t)) return undefined
      if (!to.length) none.push(who)
      for (const one of to) {
        if (!one.went) return undefined
        groups.push({ state: one.unknown ? 'unknown' : !one.ok ? 'failed' : one.asks ? 'waits' : 'gone', who: [who], went: one.went })
      }
    }
    return [groups.length ? toldSaid(groups, talk.tongue) : '', none.length ? nothingWentSaid(list(none, talk.tongue === 'vi' ? 'và' : 'and'), talk.tongue).replace(/^\[\w+\] /u, '') : ''].filter(Boolean).join(' ')
  }
  /** What they ask of Chief itself. */
  const ofItselfIn = (turn: Answering, heard: string, asked: Decision | undefined): OfItself | undefined => {
    // They may be slow, and tap for it: it is another talk then, and nothing was said since.
    const latest = talk.past.at(-1), lastSaid = turn.before || (latest && talk.now() - Date.parse(latest.t) < TABLE_MS ? asHeard(latest.said, latest.stands?.advice).text : '')
    const itself = asked && (asksBackground(heard) || asksWhatFor(heard)) ? undefined : asksOfItself(heard) ?? (asksWhatsNew(heard, asked !== undefined, lastSaid) ? 'new' : undefined)
    const itsWords = asked && [asked.question, asked.spoken, asked.topic ?? '', ...asked.options, ...asked.facts].join(' ')
    return ((itself === 'near' || itself === 'kept') && !isOfTheTalk(heard, itsWords, turn.before)) || ((itself === 'voice' || itself === 'voices') && !isOfItsVoice(heard, itsWords, turn.before)) ? undefined : itself
  }
  /** That is what it says to it: not where it says hello first, or a test may be the answer to what stands before them. */
  const saysOfItself = (of: OfItself | undefined, turn: Answering, asked: Decision | undefined): of is OfItself => {
    const isTest = of === 'hearsMe' || of === 'there' || of === 'test'
    return of !== undefined && !(isTest && (turn.stands.opens || talk.intro())) && !(asked && (of === 'test' || of === 'this'))
  }
  const itselfSaid = (of: OfItself): string => ofItselfSaid(of === 'kept' && talk.isElsewhere ? 'out' : of, talk.tongue)
  let pending: Clarification | { said: string; words: string } | undefined
  /** The option they pointed at in the last exchange: behind an answer that compares the two, "and the other one?" is still the other of that one (2026-12-31). */
  let pointed: { heard: string; talking: unknown; of: string; option: number } | undefined
  /** Asked which of these two they mean, which no open question of an agent's has, and the one they were talking of. */
  let ofTwo: { said: string; talking: unknown; two: string[]; agent?: string; /** Picked, and asked about since. */ option?: number } | undefined
  const isAble = (): boolean => !talk.isOut() && !talk.isLimited() && !talk.isCutOff()
  /** What became of the last words that went to an agent, or to [of]. */
  const arrived = (of?: string, isWhat = false, isAsk = false, isJust = false, isOlder = false): string => {
    // What the one that asked was told beside an order is its own, and no word of theirs: asked about that one, they hear what it was told (2027-01-01).
    const last = talk.past.findLast((one) => (one.sent?.some((to) => !of || to.agent === of) || one.knows?.some(({ agent }) => agent === of)) && talk.now() - Date.parse(one.t) < LATELY_MS), isTold = last !== undefined && !last.sent?.some((to) => !of || to.agent === of)
    // What did not go is none of what was told, and nothing older is told in its place.
    // Words that named nobody are not taken for this one's where it has got something: a delete that went had not gone, as they heard it (2027-01-02).
    const forWhom = (one: { heard: string }): string[] => mentioned(talk.reader.agents(), one.heard).map(({ agent }) => agent.id), isIts = (ids: string[]): boolean => !of || (ids.length ? ids.includes(of) : !last)
    const unsent = isWhat ? talk.past.findLast((one) => one.heard !== '' && !one.sent?.length && (saysUnsent(one.said) || asksUnsent(one.said)) && talk.now() - Date.parse(one.t) < LATELY_MS && isIts(forWhom(one))) : undefined, to_ = unsent && forWhom(unsent)
    if (unsent && (!last || unsent.t > last.t)) return neverWentSaid(of ? talk.nameOf(of) : to_!.length === 1 ? talk.nameOf(to_![0]!) : undefined, isAble(), talk.tongue)
    if (!last && talk.delivery.isSending?.()) return SAID.underway[talk.tongue]
    if (!last) return of && talk.past.some(({ t, sent }) => sent?.length && talk.now() - Date.parse(t) < LATELY_MS) ? noneWentSaid(talk.nameOf(of), talk.tongue, talk.past.some((one) => one.sent?.some(({ agent }) => agent === of))) : arrivedSaid(undefined, talk.tongue)
    const to = (isTold ? last.knows! : last.sent!).filter((one) => !of || one.agent === of)
    // Held then, it may have been taken since: the person's words are in the agent's conversation.
    const how = (one: { agent: string; ok: boolean; held?: boolean; asks?: true; unknown?: true; unwanted?: true }): 'has' | 'held' | 'asks' | 'not' | 'unknown' => one.unwanted || one.unknown ? 'unknown' : !one.ok ? 'not' : one.asks ? 'asks' : one.held && !((talk.reader.agent(one.agent)?.personAt ?? '') > last.t) ? 'held' : 'has'
    const worst = (['not', 'unknown', 'asks', 'held', 'has'] as const).find((state) => to.some((one) => how(one) === state))!
    // Whoever is about has heard it, as they said it aloud themselves: "garden has it." was no answer to who asked for the words (2026-12-31).
    // "Shop has it.", of an order from another talk, had them think that what they had just said was there (2027-01-01).
    if ((isWhat || isTold || (isOlder && worst !== 'held' && worst !== 'asks' && Date.parse(last.t) < (talk.talking?.at ?? 0))) && to.every((one) => one.went)) {
      const states = { has: 'gone', held: 'busy', asks: 'waits', unknown: 'unknown', not: 'failed' } as const, groups = new Map<string, Went>()
      for (const one of to) {
        const state = states[how(one)], key = `${state} ${one.went}`, group = groups.get(key) ?? { state, who: [], went: one.went! }, name = talk.nameOf(one.agent)
        if (!group.who.includes(name)) group.who.push(name)
        groups.set(key, group)
      }
      const told = toldSaid([...groups.values()], talk.tongue, isAsk), at = Date.parse(last.t)
      // What went an hour ago was told as if it had just gone, to who had seen their new order lost (2026-12-31).
      const isOfThis = at >= (talk.talking?.at ?? 0)
      return !isOlder && talk.now() - at < (isOfThis ? TABLE_MS : JUST_MS) ? told : toldThen(told, wasSaid(at, talk.now(), talk.tongue), (isJust || !isWhat) && !isOfThis ? { who: of && talk.nameOf(of) } : undefined, talk.tongue)
    }
    const who = [...new Set(to.filter((one) => how(one) === worst).map((one) => talk.nameOf(one.agent)))]
    return worst === 'has' && new Set(to.map(({ went }) => went)).size === 1 ? hasThatSaid(who, to[0]!.went ?? '', talk.tongue) : arrivedSaid({ how: worst, who }, talk.tongue)
  }

  /** They ask whether [of], or whoever it was for, has "that", and it has not: what they say to that. Undefined: what went last is that. */
  const notThere = (turn: Answering, of: string | undefined): (() => Promise<unknown>) | undefined => {
    const { asked, stands } = turn, put = stands.put && talk.openOf([stands.put.of])[0], asks = questionsIn(turn.before), agents = talk.reader.agents()
    const named = (heard: string): string[] => mentioned(agents, heard).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
    const ofIts = talk.decisions.open().filter((d) => !isIdea(d) && !isUntold(d) && (d.id === asked?.id || (of !== undefined && d.agent === of))), d = ofIts.find(({ id, agent }) => id === asked?.id && (!of || agent === of)) ?? (ofIts.length === 1 && (!of || ofIts[0]!.agent === of) ? ofIts[0] : undefined)
    const option = (heard: string): number | undefined => d && (pointed?.of === d.id && pointed.heard === heard && pointed.talking === talk.talking ? pointed.option : chosenOf(d, heard, `${d.topic ?? ''} ${talk.nameOf(d.agent)}`))
    // "Later." and "Good morning." are nothing that it could have: they had been offered to have that sent.
    const leans = (heard: string): boolean => d !== undefined && d.options.length === 2 && namesOne(d, heard)
    const tells = (heard: string): boolean => option(heard) !== undefined || leans(heard) || (!isForChief(heard) && !loudness(heard, asked) && (tellsToDo(heard) || wantsOf(heard, agents) !== undefined))
    const isAsk = (heard: string): boolean => { const names = mentioned(agents, heard).map((one) => one.heard); return asksSent(heard, names) !== undefined || asksTold(heard, names) !== undefined || whetherDone(heard, agents, [])?.isHaving !== undefined }
    const that = whatThat(talk.past, talk.talking?.at ?? 0, of, { isAsk, tells })
    // What was read back to them or offered waits for their yes still. "Stop Shop?", behind a "Never mind.", is Chief's own word and not "that".
    const last = talk.past.findLast(({ heard }) => heard !== '' && !isAsk(heard)), isTheirs = stands.offer !== undefined && last !== undefined && !last.sent?.length && content(stands.offer.words).length > 0 && content(stands.offer.words).every((word) => content(last.heard).includes(word))
    if (asks && ((isTheirs && (!of || stands.offer!.agent === of)) || (put && !isIdea(put) && (!of || put.agent === of)))) return () => talk.finish(turn, notYetThat(talk.nameOf(isTheirs ? stands.offer!.agent : put!.agent), asks, talk.tongue), stands)
    if (that.is === 'elsewhere') return () => talk.finish(turn, wentElsewhereSaid([...new Set(that.one!.sent!.map(({ agent }) => talk.nameOf(agent)))], talk.nameOf(of!), talk.tongue), { asks: asked?.id })
    if (that.is === 'older') return () => talk.finish(turn, arrived(of, false, false, false, true), { asks: asked?.id })
    if (that.is !== 'unsent') return undefined
    const { heard } = that.one!, picked = option(heard), agent = of ?? d?.agent ?? (named(heard).length === 1 ? named(heard)[0] : undefined)
    if (d && picked !== undefined) return () => talk.finish(turn, notYetThat(talk.nameOf(d.agent), talk.backOf(d, d.options[picked]!), talk.tongue), { asks: d.id, put: { of: d.id, option: picked, how: 'back' } })
    // "The case is too heavy." is of one of them as "The cloth pouch wins." is: which of them goes is theirs to say.
    if (d && leans(heard)) return () => talk.finish(turn, notYetThat(talk.nameOf(d.agent), whichOneSaid(d.options, talk.tongue), talk.tongue), { asks: d.id, means: true, isBack: true })
    // What names another agent alone is for that one, and is not offered to this one.
    if (agent === undefined || (named(heard).length && !named(heard).includes(agent))) return () => talk.finish(turn, neverWentSaid(agent && talk.nameOf(agent), isAble(), talk.tongue), { asks: asked?.id })
    const words = wantsOf(heard, agents)?.words ?? heard
    // "Shop should know that.", "Does Shop know that?": every word of it is in their question, and it went as that.
    turn.isOfSent = true
    return () => talk.finish(turn, notYetThat(talk.nameOf(agent), offerSaid(talk.nameOf(agent), words, talk.tongue, false), talk.tongue), { offer: { agent, words, ...(d && shares(words, `${d.question} ${d.options.join(' ')} ${d.topic ?? ''}`) && { decision: d.id }) } })
  }

  /** "Wait with that", to what was asked just now. */
  const holdsIt = (turn: Answering, asked: Decision): boolean => holdsBack(plain(turn.heard)) && readsAsAnswer(turn.heard, '') === 'plain' && isAt(turn, asked) === 'said'
  /** Their words say by themselves what they want of [asked], and speak of no other agent. */
  const isTheirAnswer = (turn: Answering, asked: Decision): boolean => !turn.question && answersIt(turn.heard, asked) === true && (holdsIt(turn, asked) || isOwnAnswer(turn.heard, `${asked.question} ${asked.options.join(' ')} ${asked.spoken}`)) && !asksBeside(turn.heard) && !isOrder(turn.heard) && !turnsAway(turn.heard, talk.nameOf(asked.agent)) && misheard(asked.options, turn.heard) === undefined
    && !loudness(turn.heard, asked) && othersNamed(turn.heard, asked, talk.reader.agents()).every((one) => one.agent.id === asked.agent)

  /** "Yes, tomorrow at ten." to "Open it tonight?": a yes, and another time than the question's. It may have been to somebody else in the room,
   *  and it went as the answer (chief-brain.md, open 3): in doubt it is said back first (chief.md, 2). To a question with no time, "yes, in five
   *  minutes" is the answer, and goes. */
  const strays = (heard: string, asked: Decision): boolean => {
    const rest = afterYes(heard), asks = timeIn(questionOf(asked.spoken) || asked.question, talk.now())
    if (rest === heard || asks === undefined || !saysWhen(rest) || LIMITS.test(plain(rest))) return false
    const theirs = timeIn(rest, talk.now())
    return theirs === undefined || Math.abs(theirs - asks) > SAME_TIME_MS
  }

  /** The decision they name, though another or none was put to them, and what they choose of it: "for the docs page, use the
   *  pictures" sent nothing, and they were told that Docs would. */
  const chosenElsewhere = (turn: Answering, named: Mention[]): { d: Decision; option: number } | undefined => {
    const { heard, asked } = turn, topic = wantsTopic(talk.waits(), heard)
    const found = talk.decisions.open().filter((d) => d.id !== asked?.id && !isUntold(d) && (d.id === topic || named.some((one) => one.agent.id === d.agent))).flatMap((d) => {
      const option = chosenOf(d, heard, `${d.topic ?? ''} ${talk.nameOf(d.agent)} ${named.map((one) => one.heard).join(' ')}`)
      return option === undefined ? [] : [{ d, option }]
    })
    if (found.length) return found.length === 1 ? found[0] : undefined
    // "Shop, go with the second option.": of the one question that Shop has, and they have heard. Asked back, it was the third time that they heard it (2026-12-31).
    const askers = [...new Set(named.map(({ agent }) => agent.id))], its = askers.length === 1 ? talk.decisions.open().filter((d) => !isIdea(d) && [d, ...d.also ?? []].some(({ agent }) => agent === askers[0])) : [], [d] = its
    if (its.length !== 1 || !d || d.also?.length || isUntold(d) || !talk.hasHeard(d.id)) return undefined
    const place = placeFor(heard, talk.reader.agents(), d.agent), is = place === undefined ? undefined : understood(d, place)
    return typeof is === 'object' && is.sure ? { d, option: is.option } : undefined
  }

  /** The one decision they name, just put to them or not, and what they say of it. Not a question, nor an order for an agent. */
  const saidOfOne = (heard: string, asked: Decision | undefined): { d: Decision; words: string; isIt: boolean } | undefined => {
    if (isQuestion(heard) || isForChief(heard) || isOrder(heard) || doubts(heard) || asksBeside(heard)) return undefined
    const all = talk.decisions.open().filter((d) => !isUntold(d)).flatMap((d) => { const said = saidOfIt(heard, { topic: d.topic ?? '', agent: talk.nameOf(d.agent), asks: `${d.question} ${d.options.join(' ')}` }); return said ? [{ d, ...said }] : [] })
    // Of two that its agent asks, the one before them is meant.
    const found = all.some(({ d }) => d.id === asked?.id) ? all.filter(({ d }) => d.id === asked?.id) : all
    return found.length === 1 && saysWhat(found[0].words) && !isOrder(found[0].words) ? found[0] : undefined
  }
  /** What code can say of what they asked, when the model is late, fails, or wrote nothing to be heard: what the agent they ask
   *  about does, or did last. */
  const known = async (turn: Answering): Promise<string | undefined> => {
    const { one, either } = named(talk.reader.agents(), turn.heard), agent = turn.means?.length === 1 ? talk.reader.agent(turn.means[0]!) : one.length === 1 ? one[0]!.agent : undefined
    // Of the one whose question is before them its question is what there is to say.
    if (!agent || either.length || turn.asked?.agent === agent.id) return undefined
    const said = veiled(await talk.reader.read(agent.id, { limit: 14 })).findLast((one) => one.from === 'agent')?.text ?? ''
    turn.code.push(`code says what it knows of ${talk.nameOf(agent.id)}`)
    if (isLeftOut(said)) return keptSaid('says', talk.nameOf(agent.id), talk.tongue)
    return glanceSaid({ name: talk.nameOf(agent.id), state: agent.state, at: agent.at, words: said }, talk.tongue, talk.now())
  }

  /** It went. [besides], what they said beside it, is answered by itself, and the order is no part of that any more. */
  const sentThen = async (turn: Answering, line: string, besides: string | undefined, did: (line: string, doing: () => Promise<unknown>) => Promise<true>, isDoubted = false): Promise<boolean> => {
    if (!besides) return did(line, () => talk.finish(turn, ''))
    turn.code.push(`${line}, and what they said beside it comes next`)
    if (!talk.isClosed(turn)) {
      const became = talk.outcome(turn)
      turn.told = turn.sent.length
      talk.begin(turn, became)
    }
    turn.whole = turn.orderToOne ? besides : turn.whole ?? turn.heard
    // What they have just answered is before them no more: "Print it. What else?" had it asked again.
    const asked = turn.asked && isOpen(talk.decisions.get(turn.asked.id) ?? turn.asked) ? turn.asked : undefined
    if (turn.rest || (turn.asked && !asked)) turn.goesOn = true
    Object.assign(turn, { heard: besides, left: besides, rest: '', asked, stands: onlyCameFor(turn.stands), earlier: undefined, isOffered: undefined, second: undefined, ...(isDoubted && { unsure: besides.split(/\s+/) }) }, talk.looksLike(besides, asked, undefined))
    return await byCode(turn)
  }

  /** After a yes they say [then], and that is about the same thing: a no, a doubt, later, a limit. Something to tell another may be: the model has all of that. */
  const turnsYes = (heard: string, then: string, asked: Decision | undefined, before = ''): boolean => takenBack(heard, asked, before) || (otherAct(heard, before) && !isOneAsked(heard, asked?.options ?? [], before)) || beforeDoubt(heard) !== undefined || isNo(then) || asksLater(then) || asksAgain(then)
    || (asked !== undefined && (wantsTime(then, asked) || letsGo(then, asked) !== undefined)) || (readsAsWish(then) && !isYes(then))
  /** A yes and nothing else, or one of the options in its own words. */
  const isPlainly = (d: Decision, heard: string): boolean => PLAIN_YES.test(plain(heard)) || (optionOf(d.options, heard) ?? optionOf(d.options.map(bareOption), heard)) !== undefined
  /** What an agent asked comes once more. What cannot be taken back is read back as their yes to it: the next one sends it, and no third is needed. */
  // What Chief would not do is never what it asks for: the question comes again, with what it would do.
  const putAnew = (turn: Answering, d: Decision, would = (d as Decision & { advice?: { option: number } }).advice?.option): Promise<unknown> => {
    const { heard } = turn, choice = understood({ ...d, advice: undefined } as Decision, heard), option = typeof choice === 'object' && choice.sure ? choice.option : isYesAnew(heard) ? d.yes : undefined, isWhole = option !== undefined && (isYesAnew(heard) || isYesTo({ text: `${d.spoken} ${d.options[option]}` }, heard) || optionOf(d.options, heard) === option)
    if (option !== undefined && isWhole && !d.also?.length && option !== d.no && (would === undefined || would === option) && !isIdea(d) && lastingIn(d, option, talk.namesIn(heard)) !== undefined) return talk.askSecond(turn, { key: keyOf([d.agent], d.options[option]!, d.id), agents: [d.agent], words: d.options[option]!, decision: d.id, option })
    turn.spoken = true
    return talk.bring([d], SAID.settled[talk.tongue], { turn, answers: turn.id, from: turn.step })
  }
  // A no may be to what Chief has misheard: "No, what waits?"
  const thenElse = (heard: string, d: Decision): { first: string; then: string } | undefined => {
    for (const parts of [/^\s*([^.;!?…]+)[.;!…]+\s+(\S[^]*)$/u, /^\s*([^.,;!?…]+),\s+(\S[^]*)$/u]) {
      const [, first = '', then = ''] = parts.exec(heard) ?? []
      if (!first || !then || !isQuestion(then) || turnsYes(heard, then, d) || saysWhen(then) || laterAt(then, talk.now(), LATER_MS) !== undefined || stopsShort(then)) continue
      if (isBusyNow(first) || shortOf(first) === 'later' || laterAt(first, talk.now(), LATER_MS) !== undefined) return { first, then }
      // It is sent with no more ado only where what comes after it is surely for Chief, and of something else. "Yes. What do you need?" is said to
      // somebody in the room, "yes. Really?" and "yes. Tell Site to stop", to Site's question, are of the same thing, and "yes, but …?" holds it back.
      const its = mentioned(talk.reader.agents(), then).some((one) => one.score >= NAMED && one.agent.id === d.agent), looks = talk.looksLike(then, undefined, undefined)
      if (its || !(looks.isNamed || (asksWhatWaits(then) && !/(?:^| )you(?= |$)/u.test(plain(then))) || asksElse(then)) || looks.forRoom || HOLDS_IT.test(plain(then)) || maybeOfIt(then, d) || proposes(plain(then)) || asksView(then) || endingIn(then, talk.namesIn(then))) continue
      // Chief's own idea can wait for what they ask first, whomever that names.
      if (isIdea(d) && isQuestion(then) && !asksElse(then) && !isNo(first)) continue
      if (isPlainly(d, first)) return { first, then }
    }
    return undefined
  }
  /** Of two recordings: whether what they said in the [first] of them counts by itself, whatever the other asks. */
  const apart = (first: string, then: string, d: Decision | undefined): boolean => {
    if (!d || HOLDS_IT.test(plain(then)) || maybeOfIt(then, d) || turnsYes(`${first} ${then}`, then, d)) return false
    const choice = understood(d, first)
    return (typeof choice === 'object' && choice.sure) || isBusyNow(first) || shortOf(first) === 'later' || laterAt(first, talk.now(), LATER_MS) !== undefined
  }
  /** They answer [d] behind a question of their own that has no answer yet: "yes", and no "okay", which may be to "Let me look that up." */
  const answersBehind = (heard: string, d: Decision | undefined): boolean => d !== undefined && isPlainly(d, heard) && apart(heard, '', d)
  /** What they said beside their answer, by itself: nothing is before them by then. */
  const restThen = async (turn: Answering): Promise<boolean> => {
    const rest = turn.rest ?? ''
    Object.assign(turn, { heard: rest, left: rest, rest: '', ...(turn.orderToOne && { whole: rest }), asked: undefined, stands: onlyCameFor(turn.stands), earlier: undefined }, talk.looksLike(rest, undefined, undefined))
    return await byCode(turn)
  }
  /** It is put off, and [text] says so. What they said beside it is heard by itself then. */
  const offThen = async (turn: Answering, text: string, more: Parameters<Talking['finish']>[2], line: string, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    if (!turn.rest) return did(line, () => talk.finish(turn, text, more))
    turn.code.push(`${line}, and what they said beside it comes next`)
    talk.table = undefined
    // "Hold on" is only that something else comes first.
    if (text !== SAID.sure[talk.tongue]) talk.begin(turn, text)
    if (more?.goesOn) turn.goesOn = true
    return await restThen(turn)
  }
  /** All that they said since what is before them was put to them.  */
  const sinceAsked = (turn: Answering): Exchange[] => talk.past.filter((one) => one.heard !== '' && Date.parse(one.t) >= (turn.tableAt ?? 0))
  /** What [d] asks is what the talk is at: 'said', Chief said it last; 'near', they asked something, and nothing else came in between: an
   *  order to its very agent is about itself too ("Sent." "Correct." deleted the banner). */
  const isAt = (turn: Answering, d: Decision): 'said' | 'near' | undefined => {
    const { before, stands } = turn
    if (!before || talk.table?.kept === before || turn.put || turn.isBack || stands.offer || stands.crowd || stands.again || stands.leaves || stands.later || stands.opens || (before.endsWith('?') && plain(before).includes(plain(questionsIn(d.spoken) || d.spoken)))) return 'said'
    // All they said since, and not the last of it alone: an order for another agent, "what time is it", and "yes, do that" had sent the yes.
    const since = sinceAsked(turn)
    if (!since.length) return 'said'
    // Chief itself had asked something else since, and has answered what they said to that.
    const isAskedElse = since.slice(0, -1).some((last) => /\?\s*$/.test(asHeard(last.said, last.stands?.advice).text) && last.stands?.asks !== d.id)
    return isAskedElse || since.some((one) => talk.isElse(one, d)) || namedBeside(d, talk.reader.agents(), before).length ? undefined : before.endsWith('?') ? 'said' : 'near'
  }
  /** Chief ended in a question that code knows nothing of: none of a decision, no offer, nothing read back, and not "Once more?". What an agent wrote that is like it
   *  (`quote`) takes a yes, and nothing else they say to it. */
  const isOwnQuestion = ({ before, stands }: Answering): boolean => /\?\s*$/u.test(before) && !asksThemAgain(before) && Object.keys(stands).every((key) => key === 'queue' || key === 'tells' || key === 'quote' || key === 'which')
  /** What they asked since was not all about [d], or Chief had no answer to it: a bare word may be to that. "What time is it?" "I have no
   *  answer to that." "Forget it." had told the agent that its question is not needed any more. */
  const isAside = (turn: Answering, d: Decision): boolean => isAt(turn, d) === 'near' && !sinceAsked(turn).every((one) => one.said === '' || (asksOfIt(one.heard, d) && !sharesByChance(one.heard, asHeard(one.said, one.stands?.advice).text, d, talk.nameOf(d.agent)) && !saysItself(one.said) && !hadNoAnswer(one.said)))
  /** A yes or a no alone, and what Chief said last was the answer to something small they had asked meanwhile, with nothing in it that either could be to: the question before
   *  them still stands. "Make them round?" "What time is it?" "Just past eight." "Yes." had met silence (2027-01-01). Right after something went it is a nod to that. */
  const behindSmall = (turn: Answering, d: Decision): 'yes' | 'no' | undefined => {
    const { heard, before, stands } = turn, said = plain(heard), goes = goesAhead(d, heard) !== undefined || sendsOff(heard), is = /^(?:yes|yeah|yep|yup|ừ+|có|vâng|dạ)$/u.test(said) || (goes && !isNo(heard) && talk.heldOf(d)) ? 'yes' : /^(?:no|nope|không)$/u.test(said) ? 'no' : undefined
    if (is === undefined || endsAsking(heard) || isIdea(d) || isUntold(d) || d.how === 'later' || turn.question || turn.second || turn.put || turn.isBack || !before || before.includes('?')) return undefined
    if (putsOwn(stands) || stands.opens || stands.cameFor || stands.tells || stands.near || stands.later || (talk.past.at(-1)?.sent?.some(({ ok }) => ok) && !talk.heldOf(d))) return undefined
    return !isAt(turn, d) || isAside(turn, d) ? is : undefined
  }
  /** What was read back for another agent goes to the one that asks [d] after all, with the limit they had said to it: "Yes, Docs.". */
  const backToIts = (turn: Answering, d: Decision, was: string): Promise<void> => {
    const words = d.options[d.yes!]!, agents = [d.agent]
    if (was === insteadOf(d, d.yes!, talk.nameOf(d.agent), tongueOf(d.spoken))) return talk.askSecond(turn, { key: keyOf(agents, words, d.id), agents, words, decision: d.id, option: d.yes! })
    return talk.asLimited(turn, d, sentences(was).at(-1)!.trim())
  }
  /** [d] read back with the part that they named since it was last, when they did. */
  const withPart = (turn: Answering, d: Decision): (() => Promise<void>) | undefined => {
    const part = d.yes === undefined ? undefined : talk.stoodFor(d)
    if (part === undefined) return undefined
    const agents = [d.agent], words = withLimit(d.options[d.yes!]!, lowered(part))
    return () => talk.askSecond(turn, { key: keyOf(agents, words, d.id), agents, words, decision: d.id })
  }
  /** A yes to [d] behind something else, and what it takes cannot be taken back: it is read back as their yes to it, so the next one sends it and no third is needed. */
  const readBackOf = (turn: Answering, d: Decision, takes: ReturnType<typeof understood>): (() => Promise<void>) | undefined => {
    const held = talk.heldOf(d), offer = held?.stands?.offer
    if (offer?.instead && turn.isByName) return () => backToIts(turn, d, offer.words)
    // What they named since it was read back goes with it: as it was, all would go.
    const again = held && withPart(turn, d); if (again) return again
    if (held) return talk.asBefore(turn, d, '')
    if (typeof takes !== 'object' || !takes.sure || lastingIn(d, takes.option, talk.namesIn(turn.heard)) === undefined) return undefined
    const { option } = takes, words = d.options[option]!
    return () => talk.askSecond(turn, { key: keyOf([d.agent], words, d.id), agents: [d.agent], words, decision: d.id, option })
  }
  /** The question closes, whether or not its agent could be told: they want nothing of it any more. */
  const letGo = async (turn: Answering, id: string): Promise<void> => {
    const told = await talk.delivery.letGo(turn, id)
    if (turn.asking) return await turn.asking
    if (!told.ok && told.over) return await talk.finish(turn, SAID[told.over][talk.tongue])
    // "Ignore it. No wait, put it up": they went on, and what they say next is the answer.
    if (turn.signal.aborted && !told.ok) return
    if (!told.ok || !turn.sent.some((one) => one.ok)) talk.decisions.close(id, 'moved_on', {}, 'they said that it is not needed any more')
    turn.sent = turn.sent.filter((one) => one.ok)
    turn.told = turn.sent.length
    if (turn.declined) return void (talk.lean.delete(id), talk.table = undefined, await talk.finish(turn, '', { goesOn: true }))
    talk.lean.delete(id)
    talk.table = undefined
    await talk.finish(turn, saysDone(turn.heard) && turn.sent.length ? knowsSaid(talk.nameOf(turn.sent[0]!.agent), talk.tongue) : SAID.leave[talk.tongue], { goesOn: true })
  }

  /** They named that time themselves. "One moment" is none. */
  const theirTime = ({ heard }: Answering, theirs: number | undefined): { isSet?: true } => (theirs !== undefined && setsTime(heard, talk.now()) ? { isSet: true } : {})
  /** Chief asks it again then, or before the time its agent has for it: that is said instead, where it is sooner. */
  const askThen = (turn: Answering, d: Decision, theirs: number | undefined, why: string, said: (until: number) => string): string => {
    const now = talk.now(), { until, due } = againAt(d, theirs, now, LATER_MS)
    talk.decisions.close(d.id, 'later', { until: talk.iso(until), ...(due === undefined && theirTime(turn, theirs)) }, why)
    return due === undefined ? said(until) : beforeIt(turn, d, theirs, until, due)
  }
  const beforeIt = (turn: Answering, d: Decision, theirs: number | undefined, until: number, due: number): string =>
    theirs !== undefined && theirs >= due && whenIn(turn.heard, talk.now()) !== undefined ? tooLateSaid({ theirs, due, until }, talk.nameOf(d.agent), talk.now(), talk.tongue) : dueSaid(due, talk.nameOf(d.agent), talk.now(), talk.tongue)
  /** It is put off, for as long as they said or an hour, and stays before them: they may have it in a moment. */
  const takeTime = async (turn: Answering, d: Decision): Promise<void> => {
    const now = talk.now(), theirs = timeIn(turn.heard, now), { until, due } = againAt(d, theirs, now)
    talk.decisions.close(d.id, 'later', { until: talk.iso(until), ...(due === undefined && theirTime(turn, theirs)) }, 'they want time for it')
    await talk.finish(turn, due === undefined ? SAID.time[talk.tongue] : beforeIt(turn, d, theirs, until, due), { asks: d.id })
    talk.table = { id: d.id, at: now, kept: talk.before?.text ?? '' }
  }

  /** Busy now, or in so many minutes. A no is one, and a time alone ("tomorrow") may be the answer. */
  const isBusyNow = (heard: string): boolean => hasNoTime(heard) && !asksOnly(heard) && !beginsNo(heard) && lastOf(heard) === undefined && !letsItBe(heard) && !asksLater(heard) && !saysWhen(heard) && !yesAndWhen(heard)
  const holdOff = async (turn: Answering, d: Decision, line: string, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const now = talk.now(), isMoment = isWait(turn.heard), isAlone = !turn.rest
    const said = askThen(turn, d, busyUntil(turn.heard, now) ?? now + BUSY_MS, 'they are busy, or want a moment', (until) => (whenIn(turn.heard, now) === undefined ? hoursSaid(until, now, talk.tongue) : thenSaid(until, now, talk.tongue)))
    const isDone = await offThen(turn, isMoment ? SAID.sure[talk.tongue] : said, { asks: d.id }, line, did)
    // It is theirs to come back to, once what they said beside that is answered.
    const keep = (): void => { if (isAlone || !talk.table) talk.table = { id: d.id, at: now, kept: talk.before?.text ?? '' } }
    if (isDone) keep()
    else turn.release.push(() => { if (!turn.signal.aborted) keep() })
    return isDone
  }

  const freshOf = (heard: string): Fresh | undefined => {
    const own = afterPutOff(heard), isAll = asksPicture(heard) || asksTrouble(own) || talk.stretchOf(heard) !== undefined, its = isAll ? undefined : projectAsked(talk.notes.page(), own, talk.now())
    return isAll || its ? freshFor({ agents: talk.reader.agents(), machines: talk.reader.machines(), marks: talk.notes.marks(), past: talk.past, me: talk.book.me, ...(its && { project: its }) }) : undefined
  }
  const pageSays = (heard: string, asked: Decision | undefined): ReturnType<typeof everything> => {
    // What an agent wrote that the page has not taken in is told by the model, with the page and those messages (part 6).
    const fresh = freshOf(heard)
    if (fresh && (fresh.news.length || !fresh.known || fresh.said)) return undefined
    const around = { page: talk.notes.page(), open: talk.decisions.open().filter((d) => !isIdea(d)), agentOf: (id: string) => talk.reader.agent(id), tongue: talk.tongue, now: talk.now() }, own = afterPutOff(heard)
    const said = asksPicture(heard) ? everything({ ...around, heard, behind: talk.behind(), before: talk.past.filter((one) => !talk.halfHeard.has(one.t)) })
      : asked ? undefined : asksTrouble(own) ? troubles({ ...around, behind: talk.behind() }) : project({ ...around, heard: own })
    // That all is well is never told from the page alone: an agent that failed by now, or asks, where the page does not tell of it, is
    // for the model, which has its state. Where nothing says otherwise the page's answer stands (part 6).
    const isPicture = asksPicture(heard)
    if (said && (isPicture || asksTrouble(own)) && unknownStates({ agents: talk.reader.agents(), page: around.page, marks: talk.notes.marks(), open: around.open, now: around.now, asking: isPicture }).length) return undefined
    // A computer it does not hear from: what is there is as it last was.
    return said && fresh?.away.length ? { ...said, text: `${said.text} ${awaySaid(fresh.away, talk.tongue)}`, code: [...said.code, `Not heard from: ${fresh.away.map(({ name }) => name).join(', ')}.`] } : said
  }
  const whatDecided = (heard: string): { is: string; text: string } | undefined => {
    const all = talk.decisions.all(), text = callsSaid(heard, [...all, ...talk.decisions.past().filter(({ call }) => call !== null)], talk.tongue, talk.past, talk.now())
    if (text) return { is: 'they ask what they decided on this subject', text }
    if (!asksDecided(heard) || content(heard.replace(/[\p{L}]*(?:decid|quyết|answer|order)\p{L}*/giu, '')).length) return undefined
    const last = all.filter((d) => (d.how === 'said' || d.how === 'typed') && d.words && d.called).sort((a, b) => (a.called! < b.called! ? -1 : 1)).at(-1)
    return last && { is: 'they ask what they decided: their last call, and what it was to', text: decidedSaid(inWords(topicIn(talk.row(last), talk.tongue), talk.tongue), last.words!, talk.tongue) }
  }
  const whoWaits = (heard: string): string | undefined => {
    const { theirs, asking, failed } = talk.brief.cannot()
    // "Tell Docs to use the small photos, and does anybody wait for me?": there is more in it than that.
    const isBeside = hasMoreParts(heard) && mentioned(talk.reader.agents(), heard).some(({ score }) => score >= NAMED)
    return !asksStuck(heard) || isBeside || asking.length || failed.length ? undefined : stuckSaid(theirs.map(talk.nameOf), true, talk.tongue)
  }
  /** No quiet by a voice from too far away to be theirs. */
  const wishOf = (turn: Answering, ...words: Parameters<typeof quietWish>): ReturnType<typeof quietWish> => {
    const wish = turn.isFarVoice ? undefined : quietWish(...words)
    // "Tell Site to print it, and no updates until Monday." may be all of it for Site.
    return wish?.isNews && wish.rest && (isOrder(wish.rest) || talk.namesIn(wish.rest).length > 0) ? undefined : wish
  }
  /** Nor a mode or a rule: they are asked to say it from nearer. What was open stays so. */
  const refusesFar = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    Object.assign(turn, { wouldSet: true, keepsOpen: talk.before })
    return did('from much farther away than they are, and it would change what Chief does by itself: nothing is set', () => talk.finish(turn, '', { heardBySession: true }))
  }
  /** They want it another way from now on, or to know how it is (decide/mode.ts). What they were asked stays before them. */
  const goTo = (turn: Answering, to: Mode | 'which', did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    const { asked } = turn, mode = to === 'which' ? talk.modes.get() : to
    if (to !== 'which' && turn.isFarVoice) return refusesFar(turn, did)
    if (to !== 'which') talk.modes.set(to)
    const view = to === 'advice' && asked && !isIdea(asked) && asked.options[asked.pick] !== undefined ? viewSaid(asked, talk.tongue) : undefined, line = to === 'which' ? `they ask how it goes about what waits: ${mode}` : `from now on: ${mode}`
    if (view) return did(`${line}, and what it would do of the one before them`, () => talk.finish(turn, view, { view: true, put: { of: asked!.id, option: asked!.pick, how: 'view' }, asks: asked!.id }))
    // With the question alone from now on, it is put so: a yes is to nothing else.
    const question = to === 'ask' && asked && tongueOf(asked.spoken) === talk.tongue ? questionsIn(asked.spoken) : ''
    return did(line, () => talk.finish(turn, [MODE_SAID[mode][talk.tongue], question].filter(Boolean).join(' '), { asks: asked?.id }))
  }
  const wantsMode: ByCode['wantsMode'] = (turn) => {
    const { asked, heard } = turn, mode = turn.mayBeCall || (turn.forRoom && !turn.isFresh) ? undefined : asksMode(heard, talk.modes.get(), turn.before) ?? modeIn(heard, talk.modes.get())
    // "Which one, auto or by hand?" "Auto.": that is what they were asked.
    return mode && asked && (optionOf(asked.options, heard) !== undefined || typeof understood({ ...asked, advice: undefined }, heard, turn.put, turn.before, turn.isBack) === 'object') ? undefined : mode
  }
  const whoseWish: ByCode['whoseWish'] = async (turn) => {
    if (!turn.isWhose && turn.odds === undefined) return 'theirs'
    const odds = await talk.oddsOf(turn)
    if (odds === undefined) return 'unknown'
    // At home a mode that code knows is theirs, also where the judge leans a little away.
    const isHeard = odds >= 0 || talk.weighs(turn, odds) >= 0
    return !isHeard ? 'others' : odds >= 0 || (turn.isSure && !turn.isWhose && !talk.mayBeHeard()) ? 'theirs' : 'unknown'
  }
  /** Whoever is in the room can say "go to auto", and in Auto Chief answers agents by itself. */
  const goesTo = async (turn: Answering, mode: Mode, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    const whose = await whoseWish(turn)
    if (turn.signal.aborted) return true
    if (whose === 'theirs') return goTo(turn, mode, did)
    talk.passesOver(turn)
    turn.isToChief = undefined
    return did(`unclear who asked for ${mode}: nothing changes, and nothing is said`, () => talk.leave(turn, { as: 'room' }))
  }
  /** "Yes, tell Docs as well", said to what is for others. */
  const tellsAnother = (heard: string, agents: string[]): boolean => /^(?:(?:and|but|và|nhưng) )?(?:tell|ask|have|let|bảo|nhắn|nhắc|kêu|dặn) /u.test(plain(afterYes(heard))) && mentioned(talk.reader.agents(), heard).some(({ agent, score }) => score >= NAMED && !agents.includes(agent.id))
  /** "but Docs should do it", "to Docs", "and Tower as well": the name of another, just as it is, and nothing but words that give it to that one. */
  const givesToNamed = (limit: string, agents: string[]): boolean => {
    const said = plain(limit), its = talk.reader.agents().filter(({ id }) => !agents.includes(id) && hasAll(limit, talk.nameOf(id)))
    return its.length > 0 && GIVES_TO.test(its.map(({ id }) => plain(talk.nameOf(id))).sort((a, b) => b.length - a.length).reduce((left, name) => left.replace(` ${name} `, ' @ '), ` ${said} `).trim())
  }
  /** "But not Shop", "except Docs and Shop", "but only Docs", of an order for [agents]: who has it then, and what else limits it. Undefined where it names none. */
  const whomIn = (held: string, before: string, agents: string[]): { agents: string[]; rest: string } | undefined => {
    const all = talk.reader.agents(), same = (words: string, name: string): boolean => plain(words) === plain(name) || (content(words).length > 0 && content(words).join(' ') === content(name).join(' '))
    const not = new Set<string>(), only = new Set<string>(), rest: string[] = []
    let way: Set<string> | undefined
    for (const [at, piece] of held.split(/\s*,\s*|\s+(?:and|or|nor|và|hoặc)\s+/iu).entries()) {
      const [, says = '', bare = ''] = /^\s*(?:(?:but|nhưng)\s+)?((?:not|except|without|only|just|trừ|không|đừng|chỉ)(?=\s))?\s*(?:(?:for|to|cho)\s+)?([^]*)$/iu.exec(piece) ?? []
      const its = says ? (/^(?:only|just|chỉ)$/iu.test(says) ? only : not) : at === 0 && /(?:^|\s)(?:all|every\w*|each|tất cả)\s*$/iu.test(before) ? not : way
      const named_ = all.filter(({ id }) => same(bare, talk.nameOf(id)))
      way = its && named_.length ? its : undefined
      if (way) for (const { id } of named_) way.add(id)
      else rest.push(piece.trim())
    }
    if (!not.size && !only.size) return undefined
    return { agents: agents.filter((id) => !not.has(id) && (!only.size || only.has(id))), rest: rest.join(', ') }
  }
  /** "Yes. The front.", "Yes. Tomorrow.", to what was said back: words behind a full stop that are no sentence, question or order of their own belong to it. */
  const partBehind = (heard: string, before: string, asked: Decision | undefined): Limit | undefined => {
    const [, first, then] = /^\s*([^.!?…]+)[.!…]+\s+(\S[^]*)$/u.exec(heard) ?? []
    if (!first || !then || !agrees_(first) || limitOf(heard) === undefined || OWN_SENTENCE.test(plain(then)) || BEGINS_ANEW.test(plain(then)) || isQuestion(then) || isYes(then) || agrees_(then) || isGladYes(then) || saysThanks(then) || saysBye(then)
      || isOrder(then) || stopsShort(then) || (asked && wantsTime(then, asked)) || hasAll(before, then)) return undefined
    return { said: then.replace(/[\s.!…,;]+$/u, ''), isApart: true, before: first }
  }
  /** "Yes, have Shelf wait until tomorrow": what stands right behind the yes is an order for another, and its "until" is that one's. */
  const ordersNext = (heard: string): boolean => {
    const next = afterYes(heard).replace(/^(?:(?:but|and|nhưng|và)\s+)+/iu, '')
    return !LIMITS.test(plain(next)) && whomTold(next, talk.reader.agents()).length > 0
  }
  /** Their orders that wait, and those of them that they spoke of just now: said in the last exchange, or asked about in it. None where something of another is before them. */
  const waitingNow = ({ asked, stands, before }: Answering): { waiting: Array<[string, NonNullable<Exchange['sent']>[number]]>; now: string[]; isOther: boolean } => {
    const waiting = [...talk.underWay].filter(([, one]) => one.asks), isOther = Boolean(stands.offer || stands.crowd || stands.things || stands.again)
    const now = waiting.filter(([id, { agent }]) => talk.past.at(-1)?.sent?.some((one) => one.id === id) || saysWaits(before, talk.nameOf(agent), talk.reader.agents().map(({ id }) => talk.nameOf(id))))
    return { waiting, now: !isOther && now.some(([, one]) => asked === undefined || asked.agent === one.agent) ? now.map(([id]) => id) : [], isOther }
  }
  /** Those that [heard] takes back. By the agent's name, or as their message, at any time; else only those of just now: "Don't send it." is of what is before
   *  them. A no or one of the options is of the question. */
  const unsentBy = (turn: Answering, heard: string, isPart = false): string[] => {
    const { asked, stands, before } = turn, { waiting, now, isOther } = waitingNow(turn), said = plain(heard), agents = talk.reader.agents()
    if (!waiting.length || asked?.options.some((option) => plain(option) === said)) return []
    const named = mentioned(agents, heard), ofIt = plain(`${asked?.question ?? ''} ${asked?.spoken ?? ''} ${asked?.options.join(' ') ?? ''}`).split(' ')
    if (!named.length && said.split(' ').some((word) => OF_SENDING.has(word) && ofIt.includes(word))) return []
    const bare = named.reduce((text, { heard: name }) => text.replace(new RegExp(`(?:^| )(?:(?:to|for|cho|với) )?${plain(name).replace(/[^\p{L}\p{N} ]/gu, '')}(?= |$)`, 'gu'), ''), said).trim()
    const theirs = (some: typeof waiting): typeof waiting => some.filter(([, one]) => named.some(({ agent }) => agent.id === one.agent)), latest = waiting.filter(([id]) => now.includes(id))
    const isAny = UNSENT.exec(bare), { my, rest, speak } = isAny?.groups ?? {}
    if (isAny && (speak === undefined || named.length)) {
      const own = !named.length ? (my && !stands.again ? waiting : latest)
        // What another asks, or Chief offers, may speak of that agent too.
        : theirs(waiting).filter(([, one]) => !(isOther || (asked !== undefined && asked.agent !== one.agent)) || !mentioned(agents, before).some(({ agent }) => agent.id === one.agent))
      return own.filter(([, { text = '' }]) => { const its = plain(text).split(' '); return rest === undefined || rest.split(' ').every((word) => its.includes(word)) }).map(([id]) => id)
    }
    if (named.length) return NOT_IT.test(bare) ? theirs(latest).map(([id]) => id) : []
    return LET_GO.test(said) || (!isPart && asked === undefined && (wantsNone(heard) || needless(heard))) || (!isPart && (shortOf(said) === 'nothing' || takenBack(heard, asked))) ? now : []
  }
  /** "Don't tell Docs, tell Site to stop." "Forget it, keep them.": what they take back first, and the rest, which is heard by itself. */
  const unsentFirst = (turn: Answering, heard: string): { ids: string[]; rest: string } | undefined => {
    for (const { index, 0: { length } } of heard.matchAll(/[,.;!–-]+\s+/gu)) {
      const ids = unsentBy(turn, heard.slice(0, index), true), rest = heard.slice(index + length).trim()
      if (ids.length && rest) return { ids, rest }
    }
    return undefined
  }
  const unsend = async (ids: string[]): Promise<Array<{ id: string; agent: string; isOff: boolean | undefined }>> => {
    const all = await Promise.all(ids.map(async (id) => { const { agent } = talk.underWay.get(id)!; return { id, agent, isOff: await talk.devices.drop(id).catch(() => undefined) } }))
    for (const { id, isOff } of all) if (isOff) talk.forgo(id)
    // Written before anything is said: they may speak on, and another computer has to hear of it all the same.
    const lost = all.filter(({ isOff }) => isOff === undefined)
    if (lost.length) talk.unwant(lost.map(({ id }) => id))
    return all
  }
  /** "Stop." is for Chief and what it is saying, and no agent gets anything of it: it was told to stop where they had wanted no more of its news (2027-01-02). "Stop that." is for the agent, but
   *  where it cut Chief off. 'sending': what Chief had said last is that something went, and then they are asked whether that is to stop. */
  const hushes = (turn: Answering, words: string): 'sending' | 'said' | 'waits' | undefined => {
    const last = talk.saidLast, { offer, crowd, opens, later, leaves } = turn.stands
    if (turn.asked !== undefined || turn.second || offer || crowd || opens || later || leaves) return undefined
    const isBehind = last !== undefined && turn.since - last.at < STOP_MS
    if (saysWait(words)) return isBehind ? 'waits' : undefined
    if (!saysStop(words) && !(last?.isCut && isBehind && stopsThat(words))) return undefined
    if (last?.isNews || !lastBut()?.sent?.length) return 'said'
    // Heard to its end, and a silence behind it: it is their order that they stop.
    if (last && !last.isCut && isBehind && turn.from - last.at >= HUSH_MS) return undefined
    // Before a sound of that it takes their order back, as Chief was saying nothing.
    return talk.soundAt !== undefined && talk.soundAt > orderedAt() && talk.soundAt <= turn.from ? 'sending' : undefined
  }
  /** A delete, a payment or something published ran on for as long as they were asked whether it is to stop (2027-01-02): of what cannot be taken back nobody is asked. */
  const lasts = ({ t, sent = [] }: Exchange): boolean => {
    const words = sent.map(({ went = '' }) => went), of = talk.lastOrder?.t === t ? talk.lastOrder.of : []
    return words.some((one) => lastingOf(one, talk.namesIn(one)) !== undefined) || of.some((id) => {
      const d = talk.decisions.get(id), at = d ? d.options.findIndex((one) => words.some((its) => plain(its) === plain(one))) : -1
      // "Keep them until Friday." to "Delete them?" lets nothing happen.
      const isLeft = at < 0 && words.every((its) => isNo(plain(its).split(' ')[0]!) || isResting(its))
      return d !== undefined && !isLeft && lastingIn(d, at < 0 ? d.yes : at) !== undefined
    })
  }
  const asksToStop = (d: Decision): boolean => [d.question, d.spoken, ...d.options].some((one) => /(?:^| )(?:stop|halt|pause|dừng|ngừng|ngưng)/u.test(plain(one)))
  /** What went by the last that they said themselves: a question that Chief puts behind it is an exchange of its own. */
  const wentLast = (): Exchange | undefined => byTime().findLast(({ heard }) => heard !== '')
  /** The words that the last went in, and those of the question that it answered. */
  const wordsGone = (): string[] => {
    const last = byTime().findLast(({ heard, sent }) => heard !== '' && sent?.length), of = talk.lastOrder?.t === last?.t ? talk.lastOrder?.of ?? [] : []
    return [...(last?.sent ?? []).map(({ went = '' }) => went), ...of.flatMap((id) => { const d = talk.decisions.get(id); return d ? [d.question, d.options[d.yes ?? -1] ?? ''] : [] })]
  }
  const stopsFlat: Talking['stopsFlat'] = (turn, words) => {
    const stillSending = (talk.stillSending?.from ?? 0) > (orderedAt() || 0) ? talk.stillSending : undefined, last = stillSending ? undefined : talk.past.at(-1), went = stillSending ? [talk.orderOf(stillSending)] : (last?.sent ?? []).map(({ went: one = '' }) => one)
    const from = stillSending?.from ?? orderedAt(), isAnswer_ = stillSending ? stillSending.asked !== undefined : talk.lastOrder?.t === last?.t && (talk.lastOrder?.of.length ?? 0) > 0
    // In so many words ("Don't send it.") it goes as it did.
    if (!went.length || wantsBack(words) || turn.from - (stillSending || isPolite(words) ? from : behindFrom()) >= STOP_MS || (talk.askedLately ?? 0) > from) return undefined
    const of = went.map((one) => dontOf(words, one)), isFlat = flatNo(words), before_ = stillSending?.heard ?? last!.heard, told = went.flatMap((one) => sentences(one)).map(plain).filter(Boolean)
    if (of.every((one) => one === 'all')) return 'goes'
    // "Publish it?" "No." "No.": the first went, and the second is that once more.
    if (went.some((one) => isOfNo(one)) || (isNo(plain(before_).split(' ')[0]!) && (isAnswer_ || !mentioned(talk.reader.agents(), before_).length))) return undefined
    // "The painters come on Monday. I can tell Site too, if you like." "No, thanks.": what was offered behind it, and not the order.
    const names = (last?.sent ?? []).map(({ agent }) => plain(talk.nameOf(agent)))
    if (last && sentences(butWaits(last.said)).filter((one) => !told.some((its) => plain(one).includes(its))).some((one) => OFFERS.test(plain(one)) || (content(one).length > 0 && !/^(?:it|they|nó|họ)(?= |$)/u.test(plain(one)) && !names.some((name) => plain(one).includes(name))))) return undefined
    return isFlat && !went.some((one) => holdsStill(one)) ? 'goes' : isFlat || onlyNo(words) || of.some(Boolean) || dontTell(words, names) ? 'asks' : undefined
  }
  /** "No, twenty.", right behind "Told Shop: print twelve menus.": whom it is for. */
  const changesOne = (turn: Answering, words: string): { agent: string; order: string } | undefined => {
    const last = talk.past.at(-1), [one, ...more] = last?.sent ?? []
    if (!one?.ok || !one.went || more.length || isChange(one.went) || turn.from - behindFrom() >= STOP_MS || (talk.askedLately ?? 0) > orderedAt() || lasts(last!) || talk.before?.went !== true || mentioned(talk.reader.agents(), words).length) return undefined
    const order = firstOf(one.went)
    return !isQuestion(order) && otherCount(words, order) ? { agent: one.agent, order } : undefined
  }
  /** Whose order "No, the map." puts right, in the seconds behind "Told Docs: print the mat.". */
  const rightsWho: Talking['rightsWho'] = (turn) => {
    const words = turn.whole ?? turn.heard, not = notThe(words), isNew = ({ t }: Exchange): boolean => turn.from - Date.parse(t) < 3 * STOP_MS
    // Behind two orders "not the mat" says which.
    const [one, ...more] = (not ? talk.past.findLast((its) => isNew(its) && its.sent?.some(({ went = '' }) => shares(not, went))) : talk.past.at(-1))?.sent ?? []
    if (!one?.ok || !one.went || more.length || turn.asked || turn.from - behindFrom() >= STOP_MS || (talk.askedLately ?? 0) > orderedAt() || talk.before?.went !== true) return undefined
    return rightsOrder(words, firstOf(one.went)) && !mentioned(talk.reader.agents(), words).some(({ score }) => score >= NAMED) ? one.agent : undefined
  }
  const thing = (words: string): string | undefined => thingIn(words, [...handles(talk.reader.agents()).values()])
  /** "No, the map.", where another has a map as well: the model gave it to that one, or only told of it, and it is of the order that went (2027-01-02). Behind two it is of the one with a word like it. */
  const putsThing = async (turn: Answering, words: string): Promise<{ agent: string; order: string; what: string } | undefined> => {
    const what = thing(words), all = what === undefined ? [] : talk.past.filter(({ t }) => turn.from - Date.parse(t) < 3 * STOP_MS).flatMap((one) => (one.sent ?? []).map((its) => ({ ...its, isLast: one === talk.past.at(-1), isGrave: lasts(one) }))).filter(({ went = '' }) => went && !isChange(went))
    if (what === undefined || !rightsWho(turn)) return undefined
    const not = notThe(words), one = all.findLast(({ went = '' }) => (not ? shares(not, went) : soundsIn(firstOf(went), what))) 
    if (!one?.ok || one.answers || one.isGrave || (all.length === 1 && !one.isLast)) return undefined
    const order = firstOf(one.went!), known = new Set(content(order)), its = content(what)
    if (isQuestion(order) || !its.length || its.every((word) => known.has(word))) return undefined
    // It may be the answer to what another asks.
    if (talk.decisions.open().some((d) => d.agent !== one.agent && shares(what, `${d.question} ${d.options.join(' ')}`))) return undefined
    const others = talk.reader.agents().filter(({ id, state }) => id !== one.agent && state !== 'gone')
    const has = await Promise.all(others.map(async ({ id }) => (await talk.reader.read(id, { limit: 6 })).some(({ text }) => shares(what, text))))
    return has.some(Boolean) ? { agent: one.agent, order, what } : undefined
  }
  /** The one order that went in these seconds, all of it, and who has it. */
  const justWent = (turn: Answering): { first: string; order: string; id?: string } | undefined => {
    const last = talk.past.at(-1), [one, ...more] = last?.sent ?? [], order = one?.text?.split('\n\n')[0]!.trim() ?? (one?.went && one.went.length < 200 ? one.went : '')
    if (!one?.ok || one.answers || !order || more.length || talk.delivery.isSending?.() || isChange(order) || turn.from - behindFrom() >= STOP_MS || (talk.askedLately ?? 0) > orderedAt() || talk.before?.went !== true) return undefined
    return { first: one.agent, order, ...(one.id && { id: one.id }) }
  }
  /** "No, Site.", in the seconds behind "Told Kite: print the mat.": who had it, whom they mean, and all of the order. Of "No, Kite." both are Kite. */
  const meantWhom = (turn: Answering, words: string): { first: string; agent: string; order: string; id?: string } | undefined => {
    const went = justWent(turn), named = mentioned(talk.reader.agents(), words).filter(({ score }) => score >= NAMED), others = named.filter(({ agent }) => agent.id !== went?.first)
    if (!went || !named.length || others.length > 1 || !isWhomAlone(words, named.map(({ heard }) => heard))) return undefined
    if (others.length ? saysNotOne(words, others[0]!.heard) || (named.length > 1 && !named.some(({ agent, heard }) => agent.id === went.first && saysNotOne(words, heard))) : saysNotOne(words, named[0]!.heard)) return undefined
    return { ...went, agent: others[0]?.agent.id ?? went.first }
  }
  /** They were asked which should stop: what had gone to these, or what the open question ([asks]) is about. */
  let whichStops: { talking: unknown; asks: string; agents: string[]; ids: Array<string | undefined> } | undefined
  const stopsForGood: Talking['stopsForGood'] = (turn, words) => {
    const { asked, stands: { offer, crowd, opens, later, leaves } } = turn, last = wentLast()
    if (turn.second || offer || crowd || opens || later || leaves || talk.saidLast?.isNews || !last?.sent?.length || !lasts(last)) return undefined
    const isOfIt = stopsWhatWent(words, wordsGone(), asked ? [asked.question, ...asked.options] : []), ago = turn.from - orderedAt()
    const isRightBehind = turn.from - behindFrom() < STOP_MS && ago < 3 * STOP_MS
    // "Should I stop the press?" is answered by a bare one. Right behind a delete it may be to that as well, which ran on (2027-01-02).
    if (!isOfIt && asked && stopsThat(words) && asksToStop(asked) && !last.sent.some(({ agent }) => agent === asked.agent)) return isRightBehind ? 'which' : undefined
    // "Should I send it?" "Don't send it.", "Cancel the meeting?" "Cancel it.": that is its answer.
    if (asked && (asked.options.some((one) => plain(one) === plain(words)) || (!isOfIt && answersOpen(words, [asked.question, ...asked.options])))) return undefined
    if (!isOfIt && (!(wantsBack(words) || (asked && stopsThat(words))) || neverMinds(words) || (asked && (asksToStop(asked) || optionOf(asked.options, words) !== undefined)))) return undefined
    // The question may take a while to be heard out. Put to them later, by itself, it is the one they stop.
    if (isRightBehind) return 'goes'
    // While it is at that still, it is never the other one that they stop (2027-01-02).
    return ago < CHANGE_MS && last.sent.some(({ agent }) => talk.reader.agent(agent)?.state === 'working') ? isOfIt || !asked ? 'goes' : 'asks' : undefined
  }
  const asksOfRule: ByCode['asksOfRule'] = (before) => pending !== undefined && 'question' in pending && before.endsWith(pending.question)
  const setsIt: ByCode['setsIt'] = (words, before) => asksMode(words, talk.modes.get(), before) !== undefined || (!isQuestion(words) && (ruleWords(words) !== undefined || SETS.test(plain(words)) || (pending !== undefined && 'said' in pending && takenBack(words))))
    || wantsQuiet(words) || quietWish(words, talk.now(), before) !== undefined || withoutQuiet(words, before) !== undefined || (!isQuestion(words) && (asksLater(words) || remindsOf(words) !== undefined))
  const theyName = (words: string): string[] => mentioned(talk.reader.agents(), words).flatMap(({ agent, score }) => (score >= NAMED ? [agent.id] : []))
  const callsStop: Talking['callsStop'] = (words) => stopsThat(words) || wantsBack(words) || needless(words, talk.orderOf()) || stopsWhatWent(words, wordsGone(), []) || (wantsNone(words) && /(?:^| )(?:don t|do not|đừng)(?= |$)/u.test(plain(words))) || (SAYS_STOP.test(plain(words)) && !(isQuestion(words) && !isOrder(words)) && theyName(words).length > 0)
  const wouldStop: Talking['wouldStop'] = (words, here) => {
    const named = theyName(words)
    // It may not show yet that it works on what it has just got.
    const isTold = new Set<string>(), isNew = ({ t }: Exchange): boolean => talk.now() - Date.parse(t) < 3 * STOP_MS
    for (const one of [...here].reverse()) {
      const gone = (one.sent ?? []).filter(({ agent, ok, held, unknown }) => (ok || held || unknown) && !isTold.has(agent) && (!named.length || named.includes(agent)))
      for (const { agent, went } of gone) if (isStopping(went)) isTold.add(agent)
      const on = gone.filter(({ agent }) => !isTold.has(agent) && !['stopped', 'gone', undefined].includes(talk.reader.agent(agent)?.state) && (talk.reader.agent(agent)?.state === 'working' || isNew(one) || lasts(one)))
      if (on.length) return [...new Set(on.map(({ agent }) => agent))]
    }
    return []
  }
  /** Whom they stop by name: with "Should I stop the press?" before them that may be its answer. */
  const stopsByName = (turn: Answering, whole: string, heard: string): string[] => {
    const names = new Map([...handles(talk.reader.agents())].filter(([id]) => !['stopped', 'gone'].includes(talk.reader.agent(id)?.state ?? 'gone')))
    return !(turn.asked && asksToStop(turn.asked)) && stopsWhom(whole, names).length ? stopsWhom(heard, names) : []
  }
  /** What they were asked is "Stop Falcon?". */
  const isToStop = (asks: { words: string } | undefined): boolean => isStopping(asks?.words)
  /** "Stop.", "Yes, stop it." or "Stop Falcon." to "Stop Falcon?" is a yes to it: taken for "enough", it left Falcon at work (2027-01-02). */
  const saysToStop = ({ stands: { offer, crowd } }: Answering, heard: string): boolean => {
    if (!isToStop(offer ?? crowd)) return false
    const who = (offer ? [offer.agent] : crowd!.agents).map((id) => ` ${plain(talk.nameOf(id))}`), words = plain(heard).replace(/^(?:(?:yes|yeah|yep|i said|có|ừ|vâng) )+/u, '')
    const named = who.find((one) => words.includes(one)), said = named === undefined || who.length > 1 ? words : words.replace(named, '')
    // "No, stop." is a stop, and "No." alone is the no.
    if (isNo(words.split(' ')[0]!)) return stopsThat(heard) && !NO_STOP.test(heard.normalize('NFC'))
    // "Cancel that." is what had it asked, as often as not.
    return (saysStop(said) || stopsThat(said) || stopsWhatWent(heard, wordsGone(), []) || (wantsBack(said) && !neverMinds(said))) && !/\?\s*$/.test(heard)
  }
  /** The end of the words by which something went last. Of a talk from before a restart: when they were heard. */
  const orderedAt = (): number => { const t = talk.past.findLast((one) => one.sent?.length)?.t; return t !== undefined && talk.lastOrder?.t === t ? talk.lastOrder.from : Date.parse(t ?? '') }
  /** The order is told first, and only then can they say no to it: of 14 s from their last word 9 were gone by the time the microphone was open again (2027-01-02). */
  const behindFrom = (): number => Math.max(orderedAt(), talk.saidLast && !talk.saidLast.isNews ? talk.saidLast.at : 0)
  /** It came from across the room, a word of it may have been heard wrong, or it was made out late and said before that went: nothing goes by that alone. */
  const mayBeOthers = (turn: Answering): boolean => turn.isAcross === true || turn.from < orderedAt() || isShaky(turn.heard, turn.unsure) || isAllDoubted(turn.heard, turn.unsure)
  /** Whether what they take back is stopped at once: the last that Chief said is of that sending and of nothing else, and the judge is sure that it is said
   *  to Chief. Else they are asked, or it is for somebody in the room. */
  const howToStop = async (turn: Answering): Promise<'goes' | 'asks' | 'others'> => {
    const isCalled = turn.isNamed === true || callsChief(turn.heard, turn.whole), isOfIt = turn.isToSending === true || talk.before?.went === true
    // "Stop." by itself the judge takes for the room's, wherever it is said. With nobody else heard, right behind their own order, it is to that.
    const isBehind = turn.isStop === true || (isOfIt && stopsThat(turn.whole ?? turn.heard) && turn.from - behindFrom() < STOP_MS)
    // A no is said on the phone as well: where the judge is sure that it is not to Chief, they are asked.
    if (flatNo(turn.whole ?? turn.heard) && !isCalled && ((await talk.oddsOf(turn)) ?? 0) <= -SURELY) return 'asks'
    if (isBehind && !talk.mayBeHeard() && !talk.isCrowded() && !mayBeOthers(turn)) return 'goes'
    const odds = isCalled ? SURELY : await talk.oddsOf(turn)
    // With others about they are asked: in silence that agent had worked on, and they thought that it had stopped.
    if (odds !== undefined && odds < 0 && talk.weighs(turn, odds) < 0) return turn.isToChief || (isBehind && !turn.isAcross) ? 'asks' : 'others'
    return isOfIt && odds !== undefined && odds >= SURELY && !(turn.isStop && talk.mayBeHeard()) && !mayBeOthers(turn) ? 'goes' : 'asks'
  }
  /** Words to somebody in the room, right after something went. */
  const isRooms = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    talk.passesOver(turn)
    return did('right after something went, and said to somebody in the room: nothing goes, and nothing is said', () => talk.leave(turn, { as: 'room' }))
  }
  /** [words] go to whom they want stopped, which interrupts it: it had them only as it was through with the delete (2027-01-02). */
  const interrupting = async <T>(turn: Answering, words: string, goes: () => Promise<T>): Promise<T> => {
    turn.stopsBy = words
    try { return await goes() } finally { turn.stopsBy = undefined }
  }
  /** These have it, and they want it no more: that is an order to stop, and it goes. [isBeside]: it was meant for another, who gets it now. [isNow]: they are interrupted. */
  const stops = async (turn: Answering, agents: string[], ids: Array<string | undefined>, { isSure = false, isBeside = false, isNow = false, words = isBeside ? notForIt(talk.tongue) : stopping('', talk.tongue).words }: { isSure?: boolean; isBeside?: boolean; isNow?: boolean; words?: string } = {}): Promise<{ said: string; stands?: Stands }> => {
    const through = isBeside || isSure ? [] : await throughWith(agents)
    if (through.length) {
      const others = agents.filter((agent) => !through.some((one) => one.agent === agent)), first = others.length ? await stops(turn, others, ids, { isNow }) : undefined
      return first?.stands || turn.signal.aborted ? first ?? { said: '' } : await askToUndo(turn, through, first?.said)
    }
    if (!isSure && await howToStop(turn) !== 'goes') return await askToStop(turn, agents)
    if (turn.signal.aborted) return { said: '' }
    // These ([ids]) go no more, should they be lost: whatever becomes of the word to stop. What was said before them is wanted still.
    const waits = ids.filter((id): id is string => { const one = id === undefined ? undefined : talk.underWay.get(id); return one !== undefined && !one.unwanted && !isChange(one.went ?? one.text ?? '') })
    if (waits.length) talk.unwant(waits)
    const goes = () => talk.delivery.takeBack(turn, agents, words), given = isNow ? await interrupting(turn, words, goes) : await goes()
    if (!given.ok) return { said: '' }
    // All of it is said here: what became of their first words, and of these.
    turn.told = turn.sent.length
    return { said: stoppedSaid(given.sent.map((one) => ({ ...one, who: talk.nameOf(one.agent) })), talk.tongue, isBeside) }
  }
  /** [first] had it by mistake: it does not get it, is told to stop, or is through with it. */
  const notForFirst = async (turn: Answering, { first, id }: { first: string; id?: string }): Promise<{ said: string; over?: Awaited<ReturnType<typeof throughWith>> }> => {
    const off = id !== undefined && talk.underWay.has(id) ? await unsend([id]) : []
    if (off[0]?.isOff) return { said: canceledSaid([talk.nameOf(first)], [], talk.tongue) }
    const over = await throughWith([first])
    // Cut off is only what cannot be undone: what it was at before that order is its own.
    const had = byTime().findLast(({ sent }) => sent?.some((one) => one.agent === first && one.ok && !isChange(one.went ?? '')))
    return over.length ? { said: '', over } : { said: (await stops(turn, [first], [id], { isSure: true, isBeside: true, isNow: had !== undefined && lasts(had) })).said }
  }
  /** What they say from now on, while [turn] is at its sending: whether [order] is not to go to [agent] any more. They want it no more, or for another, who is asked about then; or it goes there by those words. */
  const calledOff = (turn: Answering, { first, agent, order }: { first: string; agent: string; order: string }): (() => boolean) => {
    const last = talk.past.at(-1)
    const isOff = (heard: string): boolean => {
      if (talk.isOff(heard, order) || stopsWhatWent(heard, [order], []) || stopsWhom(heard, handles(talk.reader.agents())).includes(agent)) return true
      const named = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED), [other, ...more] = named.filter((one) => one.agent.id !== agent && !saysNotOne(heard, one.heard))
      if (named.some((one) => one.agent.id === agent) ? !named.some((one) => one.agent.id === agent && saysNotOne(heard, one.heard)) : !other || !isWhomAlone(heard, named.map((one) => one.heard))) return false
      if (other && !more.length && other.agent.id !== first) talk.loses(`unsent:${turn.id}:${other.agent.id}`, { agent: other.agent.id, text: order, words: order, notTo: [first, agent] }, turn.since)
      return true
    }
    return () => {
      const now = talk.current !== turn ? talk.current : undefined, since = talk.past.slice(talk.past.lastIndexOf(last!) + 1).filter(({ heard }) => heard !== (turn.whole ?? turn.heard))
      return [...now?.done.keys() ?? []].some((key) => `${key} `.startsWith(`tell ${agent} ${plain(order)} `)) || since.some(({ sent }) => sent?.some((one) => one.agent === agent && one.ok && plain(one.went ?? '').includes(plain(order)))) || [...since.map(({ heard }) => heard), ...(now ? [now.whole ?? now.heard] : [])].some(isOff)
    }
  }
  /** Who had it before they were asked about another is told to stop, as that one gets it. */
  const freesFirst = async (turn: Answering, { notFor: first }: NonNullable<Stands['offer']>): Promise<void> => {
    if (!first) return
    const { said, over } = await notForFirst(turn, { first: first.agent, ...(first.id && { id: first.id }) })
    turn.unsent = over ? throughSaid([talk.nameOf(first.agent)], false, talk.tongue) : said
  }
  /** Their yes gives [agent] what another had: the one is stopped and the other gets it, as one sending. "Thanks." over it had the first stopped, and nobody at it. */
  const movedBy = async (turn: Answering, offer: NonNullable<Stands['offer']>, agent: string, goes: (whole: Answering) => Promise<Delivered>): Promise<Delivered> => {
    const first = offer.notFor, order = offer.words
    if (!first) return await goes(turn)
    const isOff = calledOff(turn, { first: first.agent, agent, order }), given = await talk.delivery.uncut(turn, async (whole) => {
      await freesFirst(whole, offer)
      return isOff() ? { ok: false, why: '' } : await goes(whole)
    })
    if (turn.signal.aborted && !given.ok && !isOff()) talk.loses(`unsent:${turn.id}:${agent}`, { agent, text: order, words: order, notTo: [first.agent] }, turn.since)
    return given
  }
  /** The orders of these seconds that what they name now may be of, the newest first: one agent each, and nothing else was talked of since. That it is done was no talk of theirs. */
  const justOrdered = (turn: Pick<Answering, 'from' | 'spokenAt' | 'asked'>): Array<{ agent: string; order: string }> => {
    const at = turn.spokenAt ?? turn.from, isNew = ({ t }: Exchange): boolean => at - Date.parse(t) < 6 * STOP_MS, all: Array<{ agent: string; order: string }> = []
    if (turn.asked || at - behindFrom() >= STOP_MS || (talk.askedLately ?? 0) > orderedAt() || (talk.before?.went !== true && talk.before?.text.includes('?') && !asksRest(talk.before.text))) return []
    for (const one of talk.past.toReversed()) {
      if (!isNew(one) || all.length > 1) break
      // "No, the top of" "The top of… what?": the order is that one still.
      if (!one.sent?.length && (asksRest(one.said) || (!one.heard && !one.said.includes('?')))) continue
      const [its, ...more] = one.sent ?? [], order = its?.text?.split('\n\n')[0]!.trim() ?? (its?.went && its.went.length < 200 ? its.went : '')
      if (!its?.ok || its.answers || more.length || !order || isChange(order) || isQuestion(order) || (all.length && at - Date.parse(one.t) >= 3 * STOP_MS)) break
      all.push({ agent: its.agent, order })
    }
    return all
  }
  /** "No, the top of": they are not through, whoever wrote a full stop there. "No, the blue." is all of it where the order, or what an agent asks, has such a word. */
  const isOpenEnd = (words: string, all: Array<{ order: string }>): boolean => {
    const end = openEnd(words)
    return end ? !end.isKind || !isOfKind([...all.map(({ order }) => order), ...talk.decisions.open().flatMap((d) => d.options)], end.isEnded) : !/[à-ỹđ].* to[.!]?\s*$/iu.test(words) && stopsShort(words.replace(/[.!]\s*$/u, ''))
  }
  /** What Chief asks them whether to send: "Shall I tell Garden: hang up the lantern?" */
  const openOrder = (its: Stands | undefined): Array<{ agent: string; order: string }> => {
    const { offer, crowd } = its?.halfOf ?? its ?? {}, words = offer && [offer.decision, offer.fact, offer.instead, offer.notFor].every((one) => one === undefined) ? offer.words : crowd?.message, agent = offer?.agent ?? crowd?.agents[0]
    return words === undefined || agent === undefined || its?.opens || its?.later || its?.leaves || isQuestion(words) ? [] : [{ agent, order: words }]
  }
  const standsAnew: Talking['standsAnew'] = (words, at) => {
    const open = openOrder(talk.before), all = open.length ? open : justOrdered({ from: at }), names = all.length ? [...handles(talk.reader.agents()).values()] : []
    const what = all.length ? [words, ...openEnd(words)?.bases ?? []].map((one) => namedAnew(one, names)).find((one) => one?.isAlone) : undefined
    if (all.length && beginsAnew(words)) return 'open'
    return !what || all.some(({ order }) => isInIt(order, what.thing)) ? undefined : isOpenEnd(words, all) ? 'open' : 'whole'
  }
  /** All that a line has beside the thing itself, where it only says that it is that now. */
  const SAYS_NO_MORE = /^(?:ok|okay|right|alright|sure|got|it|s|is|it's|that|then|so|now|instead|i|ll|ve|have|will|make|made|change|changed|switch|switched|swap|swapped|tell|told|them|to|the|a|an|not|of|for|and|vậy|thì|là|rồi|đổi|nhé|sang|thành)$/u
  /** Asked once a turn, whoever wants to know. */
  const putsOther: Talking['putsOther'] = (turn) => {
    if (!others.has(turn)) others.set(turn, otherOf(turn))
    return others.get(turn)
  }
  const others = new WeakMap<Answering, ReturnType<Talking['putsOther']>>()
  const otherOf: Talking['putsOther'] = (turn) => {
    const words = turn.whole ?? turn.heard, { stands } = turn, open = openOrder(stands), first = stands.offer?.notFor, what = !open.length && !first && (turn.second || stands.offer || stands.crowd || stands.opens || stands.later || stands.leaves) ? undefined : namedAnew(words, [...handles(talk.reader.agents()).values()]), all = !what ? [] : open.length ? open : /** Asked whether another gets it: what they name is still of the one that has it. */ first ? [{ agent: first.agent, order: stands.offer!.words }] : justOrdered(turn)
    if (!what || !all.length || !saysOnlyNot(words, all.map(({ order }) => order)) || isOpenEnd(words, all) || all.some(({ order }) => isInIt(order, what.thing))) return undefined
    if (talk.decisions.open().some((d) => shares(what.thing, `${d.question} ${d.options.join(' ')}`))) return undefined
    const reads = Promise.all(all.map(async (one) => { const parts = partsOf(open.length ? openParts(one.order).own : one.order); return { ...one, part: parts.length ? await talk.otherPart?.({ order: one.order, heard: words, parts }, turn.signal).catch(() => undefined) : undefined } }))
    const ofWhich = async () => { const its = await reads, sure = its.filter(({ part }) => typeof part === 'string'); return { its: sure.length === 1 ? sure[0]! : its[0]!, isSure: sure.length === 1 } }
    return {
      isThing: what.isAlone,
      isSure: async () => (await ofWhich()).isSure,
      isOfIt: async () => { const { its, isSure } = await ofWhich(); return isSure || its.part === undefined },
      goes: async (says) => {
        const { its, isSure } = await ofWhich(), { agent, order, part } = its
        // Where nobody else was heard, a part of their own order says enough, whatever the judge makes of two words. From softer than they are, or of what may be a whole sentence ("my phone rang"), they are asked.
        const how = isSure && turn.isByThem === 'surely' && !mayBeOthers(turn) && ((what.isAlone && !what.isTwo) || ((await talk.oddsOf(turn)) ?? 0) >= 0) ? 'goes' : await howToStop(turn).then((is) => (is === 'others' && turn.isByThem ? 'asks' : is))
        if (how === 'others' || turn.signal.aborted) return turn.signal.aborted
        const isPart = typeof part === 'string', { thing, isWho, isPerhaps, isAlone } = what, text = talk.feelings.words(says).trim()
        // "Okay, the telescope it is.", and nothing went: that is no more than "Noted.". "The volume is at forty." says something.
        const known = new Set(plain(`${thing} ${order} ${talk.nameOf(agent)}`).split(' ')), isNoted = !text || isBareNoted(text) || (!text.includes('?') && !isPerhaps && plain(text).split(' ').every((word) => known.has(word) || SAYS_NO_MORE.test(word)))
        // "No, my phone rang." is nothing for anybody, "No, the calendar." may be for Chief, and who somebody is the model may ask: what it says to those is heard.
        // To "No. The trail map." it told how that one is, and the order stood as it was (2027-01-02): that is never the end of it.
        if (!isPart && (!isAlone || (!isNoted && (isWho || isPerhaps) && !(what.mayBeWhom && part === undefined)))) return false
        // To a question of Chief's that is an answer in some other way.
        if (part === null && (isWho || isPerhaps) && (open.length || first)) return false
        if (part === null && isWho) {
          await talk.finish(turn, whoIsSaid(thing, talk.tongue), { heardBySession: true })
          return true
        }
        // With one part alone it can only be that one, and they are asked.
        const [only, ...others] = partsOf(open.length ? openParts(order).own : order), at = isPart ? part : others.length || isWho ? undefined : only
        // "No, the bell.", to "Shall I tell Garden: hang up the lantern?": with that in it they are asked again, for Garden. The model had asked about Shop, and with the lantern (2027-01-02).
        if (open.length) {
          const isGrave = (turn.second ?? stands.halfOf?.second) !== undefined || lastingOf(order) !== undefined, its = askedWith(order, at, thing, talk.tongue), words = its ?? `${order.trim().replace(/[.!…]+$/u, '')}. ${makeThat(thing, talk.tongue)}`, { offer, crowd } = stands.halfOf ?? stands, { isDoubted: _, isSaid: __, warning: ___, ...rest } = offer ?? { agent, words }, agents = crowd?.agents ?? [agent]
          turn.early?.drop()
          turn.code.push('to what they were asked whether it goes they name another thing: it is asked again with that, for the same agent')
          // "Delete the drafts of the week. Make that the recipes.": of what cannot be taken back that may be both.
          if (isGrave && !its) await talk.finish(turn, whatToDoSaid(namesSaid(agents.map(talk.nameOf), talk.tongue), talk.tongue), { heardBySession: true })
          else if (turn.second || stands.halfOf?.second) await talk.askSecond(turn, { key: keyOf(agents, words), agents, words })
          else await talk.finish(turn, crowd ? crowdSaid(agents.length, words, talk.tongue) : tellSaid(talk.nameOf(agent), words, talk.tongue), { ...(crowd ? { crowd: { ...crowd, message: words, words } } : { offer: { ...rest, words } }), isAllSaid: true, heardBySession: true })
          return true
        }
        const anew = at === undefined ? undefined : inPlaceOf(order, at, thing, talk.tongue), message = anew ?? makeThat(thing, talk.tongue)
        // "Clear the table.", "No, the database.": what goes is as grave as both together.
        const whole = await talk.delivery.whole(turn, { agents: [agent], words: anew ?? `${order} ${message}` })
        if (turn.signal.aborted) return true
        if (whole || how === 'asks' || isPerhaps || what.mayBeWhom || !isSure) {
          turn.code.push('right behind an order they name another thing, and it is not sure, or cannot be undone: they are asked whether it goes so')
          await talk.finish(turn, tellSaid(talk.nameOf(agent), message, talk.tongue), { offer: { agent, words: message, isMoved: true }, heardBySession: true })
          return true
        }
        turn.code.push('right behind an order they name another thing: it goes to the agent of that order, in the place of what it had')
        await talk.delivery.takeBack(turn, [agent], `${message}\n\n${putsRight(order)}`)
        await talk.finish(turn, '')
        return true
      },
    }
  }
  const liesOpen: Talking['liesOpen'] = (turn) => {
    const words = turn.whole ?? turn.heard, went = turn.asked || !isPutRight(words) || saysMore(words) || isQuestion(words) ? undefined : justWent(turn)
    return went && { agent: went.first, order: went.order, ...(went.id && { id: went.id }) }
  }
  const movesTo: Talking['movesTo'] = async (turn, agent, message) => {
    const open = liesOpen(turn)
    if (!open || open.agent === agent || plain(open.order) !== plain(message)) return undefined
    // "No, the chairs.", given to who has chairs: that may be the thing, or whom they mean.
    const isThing = thing(turn.whole ?? turn.heard) !== undefined
    // Where nobody could say what it is instead of, they are asked about that thing, and not whether another gets the old one.
    if (isThing && await putsOther(turn)?.isOfIt()) return 'stays'
    const its = await howToStop(turn), how = isThing && its === 'goes' ? 'asks' : its, went = { first: open.agent, order: open.order, ...(open.id && { id: open.id }) }
    if (how !== 'goes') return how === 'asks' ? 'asks' : undefined
    const isOff = calledOff(turn, { ...went, agent })
    return async (whole) => {
      if (isOff()) return false
      const { said, over } = await notForFirst(whole as Answering, went)
      turn.unsent = over ? throughSaid([talk.nameOf(went.first)], false, talk.tongue) : said
      return !isOff()
    }
  }
  /** "No, Site.": Site gets the order that went to [first]. What cannot be undone is read back for Site first, and what [first] is through with may be undone. */
  const goesToMeant = async (turn: Answering, { first, agent, order, id }: NonNullable<ReturnType<typeof meantWhom>>, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    if (agent === first) return did('they name the agent that has it: nothing new goes', () => talk.finish(turn, arrivedSaid({ who: [talk.nameOf(first)], how: 'has' }, talk.tongue), { went: true }))
    const how = await howToStop(turn), back = tellSaid(talk.nameOf(agent), order, talk.tongue)
    if (how === 'others') return isRooms(turn, did)
    if (how === 'asks') return did('what went was for another, or it seems so: they are asked whether that one is told', () => talk.finish(turn, back, { offer: { agent, words: order, notFor: { agent: first, ...(id && { id }) } } }))
    // Judged before anything goes: cut by a word more of theirs, one would be stopped with nobody at it.
    const isGrave = lasts(talk.past.at(-1)!) || (talk.delivery.lasts !== undefined && !isQuestion(order) && await talk.delivery.lasts({ chosen: order }, turn.signal).catch(() => undefined) !== false)
    if (turn.signal.aborted) return true
    const isOff = calledOff(turn, { first, agent, order })
    let first_: Awaited<ReturnType<typeof notForFirst>> | undefined
    // An agent takes seconds to take a word: "Thanks." meanwhile had Kite stopped, and nobody at it.
    const given = await talk.delivery.uncut(turn, async (whole) => {
      first_ = await notForFirst(whole, { first, ...(id && { id }) })
      return isGrave || isOff() ? { ok: false, why: '' } : await talk.delivery.tell(whole, { agents: [agent], isById: true, isMoved: true, message: order, words: turn.heard })
    })
    const { said = '', over } = first_ ?? {}
    // They spoke on before they could be asked: it is asked about as what never went.
    if (turn.signal.aborted && !given.ok && !isOff()) talk.loses(`unsent:${turn.id}:${agent}`, { agent, text: order, words: order, notTo: [first] }, turn.since)
    if (turn.signal.aborted) return true
    if (!given.ok) return did('what went was for another, and cannot be undone: the first is stopped, and it is read back for that one', () => talk.finish(turn, [over ? throughSaid([talk.nameOf(first)], false, talk.tongue) : said, back].filter(Boolean).join(' '), { offer: { agent, words: order } }))
    if (!over) turn.unsent = said
    const undo = over ? await askToUndo(turn, over) : undefined
    return did('what went was for another: that one gets it, and the first is told to stop, or may undo it', () => talk.finish(turn, undo?.said ?? '', undo?.stands))
  }
  /** What went to [first] was for [agent], who has the same name: it gets those very words, and the first is told that they were not for it. */
  const goesToOther = async (turn: Answering, { agent, first, words, id }: { agent: string; first: string; words: string; id?: string }, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    const how = await howToStop(turn)
    if (how === 'others') return isRooms(turn, did)
    const asks = (): Promise<true> => did('what went was for another of that name, or it seems so: they are asked whether that one is told', () => talk.finish(turn, tellSaid(talk.nameOf(agent), words, talk.tongue), { offer: { agent, words } }))
    if (how === 'asks') return asks()
    const off = id !== undefined && talk.underWay.has(id) ? await unsend([id]) : []
    turn.unsent = off[0]?.isOff ? canceledSaid([talk.nameOf(first)], [], talk.tongue) : (await stops(turn, [first], [id], { isSure: true, isBeside: true })).said
    if (turn.signal.aborted) return true
    const given = await talk.delivery.tell(turn, { agents: [agent], isById: true, message: words, words: turn.heard })
    return given.ok ? did('what went was for another of that name: that one gets it, and the first is told so', () => talk.finish(turn, '')) : asks()
  }
  /** The same recording, made out otherwise once the first of it had gone. Behind the first, it goes to whoever has that, in full. True once it is answered:
   *  what begins otherwise is an order of its own, and only its words say that it puts one right (deliver.ts). */
  const corrects = async (turn: Answering, { first, rest, isOff }: NonNullable<Answering['corrects']>, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    await Promise.allSettled(first.done.values())
    if (turn.signal.aborted) return true
    const went = first.sent.filter((one) => (one.ok || one.unknown) && one.text), agents = [...new Set(went.map(({ agent }) => agent))]
    if (!went.length) return false
    const ids = went.map(({ id }) => id)
    const named = rest === undefined || isOff ? [] : mentioned(talk.reader.agents(), rest).filter(({ agent, score }) => score >= NAMED && !agents.includes(agent.id))
    const other = named.length === 1 ? named[0] : undefined, its = went[0]!.text!.split('\n\n')[0]!.replace(/[\s.!…,;]+$/u, '')
    const reading = rest === undefined || isOff ? undefined : await talk.reads?.(asBehind(namesSaid(agents.map(talk.nameOf), talk.tongue), its, rest, talk.tongue, other && talk.nameOf(other.agent.id)), turn.signal).catch(() => undefined)
    if (turn.signal.aborted) return true
    // Nobody read it: what is an order of its own by its words goes as that.
    if (rest !== undefined && !isOff && !reading && turnsRound(rest) && (isOrder(rest) || isQuestion(rest) || isForChief(rest))) {
      Object.assign(turn, { heard: rest, whole: undefined, corrects: undefined })
      return await byCode(turn)
    }
    const is = rest === undefined ? 'more' : behindOf(reading, rest, other !== undefined)
    if (is === 'other' && other) {
      const was = mentioned(talk.reader.agents(), first.heard).find(({ agent }) => agents.includes(agent.id)), words = was && forOther(first.heard, was.heard, rest!, talk.nameOf(other.agent.id))
      if (words) {
        turn.unsent = (await stops(turn, agents, ids, { isSure: true })).said
        Object.assign(turn, { heard: words, whole: undefined, corrects: undefined })
        return await byCode(turn)
      }
    }
    if (isOff || is === 'stops') return await did('they took it back in the same breath, and the first of it had gone: that agent is told to stop', async () => talk.finish(turn, (await stops(turn, agents, ids, { isSure: true })).said))
    if (rest === undefined) {
      const others = mentioned(talk.reader.agents(), turn.heard).flatMap(({ agent, score }) => (score >= NAMED ? agent.id : []))
      if (others.length && !others.some((id) => agents.includes(id))) turn.unsent = (await stops(turn, agents, ids, { isSure: true })).said
      return false
    }
    // Nobody read it in time: it may take that order back, and nothing is added to what went. What goes on from it does not ("but not in Europe").
    const isUnread = !reading && !goesOn(rest)
    const words = meantSaid(`${its}, ${rest.replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase())}`, talk.tongue)
    if (!isUnread && !turn.unsure?.length && await talk.delivery.whole(turn, { agents, words }) === undefined) {
      await talk.delivery.takeBack(turn, agents, words)
      return await did('the same recording has more behind what went: that agent is told in full, once', () => talk.finish(turn, ''))
    }
    return await did('the same recording has more behind what went: it is read back to them first', () => talk.finish(turn, tellSaid(namesSaid(agents.map(talk.nameOf), talk.tongue), words, talk.tongue, true), agents.length === 1 ? { offer: { agent: agents[0]!, words } } : { crowd: { agents, message: words, words } }))
  }
  /** What the question says is all there is to hear of it: with a word in doubt, their yes had it said back a second time (2027-01-02). */
  /** Those of [agents] that have finished with the last they were told, and that order: to stop is nothing to them any more. It is in their conversation with an answer behind it that asks nothing,
   *  and nothing of it runs on. Where that is not known in time they are told to stop. */
  const throughWith = async (agents: string[]): Promise<Array<{ agent: string; order: string; t: string }>> => {
    const all = agents.map(async (agent) => {
      const one = byTime().findLast(({ sent }) => sent?.some((its) => its.agent === agent && its.ok && !isChange(its.went ?? ''))), order = firstOf(one?.sent!.findLast((its) => its.agent === agent)!.went ?? '')
      if (!one || !order || talk.reader.agent(agent)?.state !== 'idle') return []
      const [lately, runs] = await Promise.all([talk.reader.read(agent, { limit: 20 }), talk.reader.runs(agent)])
      const at = lately.findLastIndex(({ from, text, at: then }) => from === 'person' && text.startsWith(order) && Date.parse(then) > Date.parse(one.t) - CHANGE_MS), last = at < 0 ? undefined : lately.slice(at + 1).findLast(({ text }) => text.trim())
      return runs === 0 && last?.from === 'agent' && !questionsIn(last.text) ? [{ agent, order, t: one.t }] : []
    })
    let clock: NodeJS.Timeout | undefined
    const late = new Promise<[]>((done) => { clock = setTimeout(() => done([]), THROUGH_MS) })
    try { return (await Promise.all(all.map((one) => Promise.race([one.catch(() => []), late])))).flat() } finally { clearTimeout(clock) }
  }
  /** What cannot be undone, by code or by the reader that says so before a sending, is only said to be finished, and a question has nothing to undo. */
  const askToUndo = async (turn: Answering, all: Awaited<ReturnType<typeof throughWith>>, before = ''): Promise<{ said: string; stands?: Stands }> => {
    const [{ order, t }] = all as [(typeof all)[number]], words = undoing(order, talk.tongue)
    const may = all.every((one) => one.order === order) && !isQuestion(order) && !lasts(talk.past.find((one) => one.t === t)!) && (!talk.delivery.lasts || await talk.delivery.lasts({ chosen: order }, turn.signal).catch(() => undefined) === false)
    const said = [before, throughSaid(all.map(({ agent }) => talk.nameOf(agent)), may, talk.tongue)].filter(Boolean).join(' ')
    return { said, ...(may && { stands: all.length === 1 ? { offer: { agent: all[0]!.agent, words, isSaid: true } } : { crowd: { agents: all.map(({ agent }) => agent), message: words, words } } }) }
  }
  /** Of an order of these minutes, or of what cannot be taken back: "that", of anything older, is not it. */
  const overWith = async (agents: string[]): ReturnType<typeof throughWith> => (await throughWith(agents)).filter(({ t }) => talk.now() - Date.parse(t) < CHANGE_MS || lasts(talk.past.find((one) => one.t === t)!))
  /** Whether these stop is asked only of who is at it still: among others garden had drawn the bridge, "Stop garden?" had their yes, and they thought that it was undone (2027-01-02). */
  const askToStop: Talking['askToStop'] = async (turn, agents, words = stopping('', talk.tongue).words) => {
    const over = await overWith(agents), at = agents.filter((agent) => !over.some((one) => one.agent === agent))
    if (!at.length) return await askToUndo(turn, over)
    const said = [over.length ? throughSaid(over.map(({ agent }) => talk.nameOf(agent)), false, talk.tongue) : '', stopping(namesSaid(at.map(talk.nameOf), talk.tongue), talk.tongue).said].filter(Boolean).join(' ')
    return { said, stands: at.length === 1 ? { offer: { agent: at[0]!, words, isSaid: true } } : { crowd: { agents: at, message: words, words } } }
  }
  /** Their yes to "Stop garden?", where it got through with it in the meantime: who is at it still is stopped, and of the others they hear that. Nothing where all are at it. */
  const overAtYes = async (turn: Answering, agents: string[], words: string): Promise<{ said: string; stands?: Stands } | undefined> => {
    const over = await overWith(agents), at = agents.filter((agent) => !over.some((one) => one.agent === agent))
    if (!over.length || turn.signal.aborted) return undefined
    return await askToUndo(turn, over, at.length ? (await stops(turn, at, [], { isSure: true, isNow: true, words })).said : '')
  }
  /** "Later.", "Not yet.": may only put it off. Right behind what went they are asked whether it stops, and further from it they hear where it stands. */
  const isUnsureNo = (turn: Answering): boolean => !turn.isStop && stopsFlat(turn, turn.whole ?? turn.heard) !== undefined
  const staysPut = (turn: Answering): boolean => !turn.isStop && !isUnsureNo(turn) && onlyNo(turn.whole ?? turn.heard)
  /** Drops them, and says what came of it. [isRest]: they said more than that, and what its agent still asks is not told here. */
  const dropped = async (turn: Answering, ids: string[], isRest: boolean): Promise<{ said: string; stands?: Stands }> => {
    const all = (await unsend(ids)).map((one) => ({ ...one, who: talk.nameOf(one.agent) }))
    const off = all.filter(({ isOff }) => isOff), lost = all.filter(({ isOff }) => isOff === undefined)
    // Of what was told to several, the others have it.
    const has = [...all.filter(({ isOff }) => isOff === false).map(({ agent }) => agent), ...talk.past.flatMap(({ sent = [] }) => (sent.some(({ id }) => id !== undefined && ids.includes(id)) ? sent.filter((one) => one.ok && !one.held && !(one.id !== undefined && ids.includes(one.id))).map((one) => one.agent) : []))]
    const isOnlyNo = staysPut(turn), to = [...new Set(has)], stop = has.length && !isRest && !isOnlyNo ? (isUnsureNo(turn) ? await askToStop(turn, to) : await stops(turn, to, ids)) : undefined
    const said = [
      off.length ? canceledSaid([...new Set(off.map(({ who }) => who))], isRest ? [] : off.filter(({ agent }) => talk.reader.agent(agent)?.state === 'asking').map(({ who }) => who), talk.tongue) : '',
      lost.length ? sendingSaid('unknown', lost.map(({ who }) => who), talk.tongue) : '',
      // Behind it the rest of what they said is answered: no question of Chief's own comes between.
      has.length && (isRest || isOnlyNo) ? sendingSaid('gone', has.map(talk.nameOf), talk.tongue) : '', stop?.said,
    ].filter(Boolean).join(' ')
    // They may speak on before they hear it: then it comes first in the next answer of this talk.
    if (talk.talking) talk.talking.canceled = said
    return { said, ...(stop?.stands && { stands: stop.stands }) }
  }
  /** One that was cut off is kept as its sending ends, behind what was said since: it is as old as it was. */
  const byTime = (): Exchange[] => talk.past.toSorted((a, b) => Date.parse(a.t) - Date.parse(b.t))
  /** What was said last, but for a no or a wait that nothing came of: "Wait." "Cancel that." is about what went before it. */
  const lastBut = (): Exchange | undefined => byTime().findLast((one) => !(one.heard && !one.sent?.length && !one.said.includes('?') && onlyNo(one.heard)))
  /** The sending that [words] take back, though something was said since: "cancel that" is of one, and "never mind" only behind a thanks. */
  const sentBefore = (turn: Answering, words: string): Exchange | undefined => {
    if (questionsIn(turn.before) || !takesBack(words) || stopsThat(words)) return undefined
    const one = byTime().findLast(({ heard, sent }) => (neverMinds(words) ? !(saysThanks(heard) || agrees_(heard) || isHum(heard) || onlyNo(heard)) || sent?.length : heard && sent?.length))
    return one?.sent?.length ? one : undefined
  }
  /** What closes a question for good is only what they state: who wonders whether it was done settles nothing, "Có rồi, khỏi cần." is no yes, and "Sure. Hmm, scrap that." is no no (gone.ts). */
  const stated = async (turn: Answering, q: Standing['q'], said: Said): Promise<Said | 'back'> => {
    const { heard } = turn, { is } = said, isOver = is === 'over'
    // "Only for the ones who… what?" "Yes." has the rest of nothing in it.
    if (is === 'own' && isYesOrNo(heard) && asksRest(turn.before)) return { is: 'else' }
    if (!talk.ends || !(isOver || ((typeof is === 'number' || is === 'own') && soundsGone(heard)))) return said
    const isYesTo = yesToDrop(heard, q.question)
    if (!isYesTo && letsGo(heard, q) === 'now') return { is: 'over' }
    const ends = await talk.ends({ d: q, heard }, turn.signal)
    if (ends && ends.back >= 0.5) return 'back'
    // It is the answer, and never the end of the matter. What cannot be taken back is read back behind it, as any yes to that is.
    if (isYesTo && is !== 'own' && (isYesTo === 'yes' || isOver || (ends && ends.gone >= 0.5))) {
      // "Drop it.", to what Chief would tell an agent, may be of the telling: with no yes at its head that is asked.
      const d = turn.asked?.id === q.id ? turn.asked : undefined, yes = d?.yes ?? 0
      // One of more than two is what they chose.
      if (typeof is === 'number' && is !== yes && is !== leaving(q)) return said
      return { is: yes, ...((isYesTo === 'maybe' || (typeof is === 'number' && is !== yes) || (!d && !isYes(yesOrNoIn(heard) ?? ''))) && { asks: true as const }) }
    }
    // Where nobody could say nothing is closed on it, and an option is asked once.
    if (isOver) return ends && ends.gone >= 0.5 ? said : { is: 'else' }
    if (is === 'own') return said
    if (ends && ends.gone >= SURELY_GONE) return { is: 'over' }
    if (is === leaving(q)) return said
    return (ends && ends.gone + ends.back <= HARDLY) || turn.put?.how === 'back' ? said : { is, asks: true }
  }
  /** That leaves what they were asked where it is. */
  const setAside = (turn: Answering, text: string, asked = turn.asked): Promise<void> => { const left = asked?.id; talk.table = turn.asked = undefined; return talk.finish(turn, text, { left }) }
  /** They want it another time: until then it waits. */
  const putOff = (turn: Answering, d: Decision, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    const { heard } = turn, now = talk.now(), until = seasonIn(heard, now) ?? laterAt(heard, now, LATER_MS, true) ?? enoughUntil(heard, now), isNamed = whenIn(heard, now) !== undefined || until - now > 2 * 60 * 60_000
    const said = askThen(turn, d, until, 'they want it another time', () => (isNamed ? thenSaid : hoursSaid)(until, now, talk.tongue))
    talk.table = undefined
    return did('they want it another time: it is put off', () => talk.finish(turn, said, { goesOn: true }))
  }
  /** A later and nothing beside it. "Not yet." that was heard well is their no to it, and goes as that. */
  const isOnlyLater = ({ heard, unsure, second, put, stands }: Answering, d: Decision): boolean => !isIdea(d) && !second && !put && !stands.offer && onlyLater(heard, d.options) && (asksLater(heard) || isAllDoubted(heard, unsure))
  const offUntil = (turn: Answering, d: Decision, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const now = talk.now(), until = onlyLaterAt(turn.heard, now, LATER_MS)
    return offThen(turn, askThen(turn, d, until, 'they want it another time', (at) => (until - now > LATER_MS ? thenSaid : hoursSaid)(at, now, talk.tongue)), { goesOn: true }, 'they want it another time, and say nothing else: it is put off', did)
  }
  /** What they call off, without [names] of whom it was for, and by no other name than "it": "cancel that request to Shop". */
  const withoutWhom = (heard: string, names: string[]): string => names.reduce((words, name) => words.replace(new RegExp(` (?:(?:to|for|cho|tới|đến|với) )?${plain(name)}(?= |$)`, 'u'), ''), ` ${plain(heard)}`).replace(/ (?:that|this|the) (?:request|message|order|note)(?= |$)/u, ' that').replace(/ (?:yêu cầu|lời nhắn|tin|lệnh) (?:đó|này|ấy)(?= |$)/u, ' nó').trim()
  /** What they said to [agents] by name, without the name. */
  const unnamed = (words: string, agents: readonly string[]): string => { const names = new Set(agents.flatMap((id) => plain(talk.nameOf(id)).split(' '))); return words.split(/\s+/u).filter((word) => !names.has(plain(word))).join(' ') }
  /** "Khoan, Thông, để mai.", to what was read back to them. No yes, and nothing for its agent. */
  const waitsWithIt = (words: string, before: string): boolean => !isYes(yesOrNoIn(words) ?? '') && !isNo(words) && !asksOnly(words) && (isWait(words) || hasNoTime(words) || wantsTime(words, { options: [], spoken: before }))
  /** Nothing goes. Their question waits, and an order stays before them: the yes to either reads it back anew. */
  const heldBack = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const { asked: d, heard } = turn, { offer, crowd } = turn.stands
    turn.code.push('they want to wait with what was read back: nothing goes')
    if (!d) return did('it stays before them', () => talk.finish(turn, SAID.unsaid[talk.tongue], { ...(offer && { offer }), ...(crowd && { crowd }) }))
    if (isWait(heard)) return holdOff(turn, d, 'they want a moment', did)
    return wantsTime(heard, d) ? did('they want time for it', () => takeTime(turn, d)) : putOff(turn, d, did)
  }
  /** "Shop, the second one.", of two questions that Shop has open: which of them it is to is asked, unless Chief has just read one of them alone (whichOpen.ts). */
  const placedIn = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>, isOver: (over: 'elsewhere' | 'changed') => Promise<true>): Promise<boolean> => {
    const { heard, stands: { place } } = turn, said = saidTo(talk.reader.agents(), heard), { rest } = said
    // "Yeah, Sam is still using the boat pictures.", taken for the room right behind what was read back: it is said before the yes to that deletes them.
    const isLate = !turn.stands.isPast && turn.second !== undefined && talk.unanswered.length > 0
    if (turn.stands.isPast || isLate) {
      const { isPast: _, ...stood } = turn.stands
      // What was said since names a part of it: it is read back with that, and not as it was.
      const second_ = turn.second ?? turn.stands.second, of_ = stood.put?.of ?? stood.offer?.decision ?? stood.asks, d = second_ && of_ !== undefined ? talk.decisions.get(of_) : undefined, part = d && !isIdea(d) && d.yes !== undefined && isYes(rest) && !second_!.key.endsWith(`|${plain(talk.stoodFor(d) ?? '\n')}`) ? talk.stoodFor(d) : undefined
      if (d && part !== undefined) {
        const { agents } = second_!, words = withLimit(d.options[d.yes!]!, lowered(part))
        Object.assign(turn, { second: undefined, put: undefined })
        return did('they named a part of it since it was read back: it is read back with that', () => talk.askSecond(turn, { key: keyOf(agents, words, d.id), agents, words, decision: d.id }))
      }
      if (!isLate && (isYes(rest) || leadsWithYes(rest) || sendsOff(rest))) return did('something else was said since Chief had asked that: nothing goes, and it is asked once more', () => talk.finish(turn, turn.before, { ...stood, ...(turn.second && { second: turn.second }), ...(turn.put && { put: turn.put, asks: turn.put.of }) }))
    }
    const goes = async (d: Decision, option: number | undefined, words: string): Promise<boolean> => {
      if (option === undefined) return did('that is the one they mean, and which way is not said: it is put to them', () => talk.finish(turn, d.spoken, { asks: d.id }))
      Object.assign(turn, { asked: d, table: d.id, isOf: d.id, whole: place ? words : turn.whole ?? heard, heard: words, read: { of: words, is: option } })
      const given = await talk.delivery.choose(turn, option)
      if (turn.asking) { await turn.asking; return true }
      if (given.ok) return sentThen(turn, `it is to the question they mean, and is "${d.options[option]}"`, turn.rest || undefined, did)
      if (given.over) return isOver(given.over)
      return did('it could not go: it is put to them', () => talk.finish(turn, d.spoken, { asks: d.id }))
    }
    if (place) {
      // "The first one" is of the two questions there, and no option of either.
      const all = talk.openOf(place.ids), d = toldOf(all, said), says = d && namedOf(all, rest).length ? understood(d, rest) : undefined
      // What they had said to the question before them, with another agent's name in it, was to that one all the same: it has it in their words.
      if (d && d.id === place.asked && !isPlaceOnly(saidTo(talk.reader.agents(), place.words)) && !(typeof says === 'object' && says.sure)) {
        Object.assign(turn, { asked: d, table: d.id, isOf: d.id, whole: `${place.words.replace(/[\s.!…]+$/u, '')}. ${heard}`, heard: place.words, read: { of: place.words, is: 'own' } })
        const given = await talk.delivery.handOver(turn, d.id)
        if (turn.asking) { await turn.asking; return true }
        if (given.ok) return sentThen(turn, 'it is to the one that asked, in their own words', undefined, did)
        if (given.over) return isOver(given.over)
        return did('it could not go: it is put to them', () => talk.finish(turn, d.spoken, { asks: d.id }))
      }
      if (d) return goes(d, typeof says === 'object' && says.sure ? says.option : optionAt(d, place.rest), `${place.words.replace(/[\s.!…]+$/u, '')}. ${heard}`)
      if (isNo(rest)) return did('they mean none of them: nothing goes', () => talk.finish(turn, SAID.okay[talk.tongue], {}))
    }
    const is = talk.whichFor(turn)
    if (Array.isArray(is)) return did('it is not clear what that is to', () => talk.askWhichOpen(turn, is))
    // "Mill, the second one.", with the question of another before them: it is of the one thing that Mill asks.
    const theirs = said.named.length === 1 && turn.asked && !turn.second && !turn.put && !turn.stands.offer && !isYesOrNo(rest) && isPlaceOnly(said) && isAnothers(turn.asked, said) && !hasNameOf(turn.asked, talk.reader.agents(), heard) ? talk.decisions.open().filter((d) => d.agent === said.named[0] && !isIdea(d) && !isUntold(d)) : []
    if (theirs.length === 1) return goes(theirs[0]!, optionAt(theirs[0]!, rest), heard)
    return is && is.id !== turn.table ? goes(is, optionAt(is, rest), heard) : false
  }
  /** What they say to a question of Chief's is read, and what it reads is done (answer.ts). Undefined: nobody has to read it, or it is no answer. */
  /** The thing is to wait for some work, or for something to be there: "finish the text first". A wait of their own ("remind me at four", "let me look first") is none, whoever reads it so. */
  const waitsForWork = (words: string): boolean => /(?:^| )(?:first|until|till|cho xong|xong đã|xong hãy)(?= |$)/u.test(plain(words)) && !/(?:^| )(?:i|me|my|we|us|our|anh|chị|tôi|mình|tao|remind|nhắc)(?= |$)/u.test(plain(words))
    && !isQuestion(words) && !isWait(words) && !hasNoTime(words) && !asksLater(words) && !wantsTime(words, { options: [], spoken: '' }) && timeIn(words, talk.now()) === undefined
  /** "Leave that.", "skip it": as much of what Chief has just offered as of an option that is called so. */
  const MAY_BE_EITHER = /(?:^| )(?:it|that|this|them|those|these|one of them|nó|đó|đi|vậy|cái này|cái đó|chúng)(?= |$)/u
  /** "Let's take the cricket out.", "Anything but the cricket.", "Cricket? Out.": they name [option] and turn it down (2027-01-02). A word that is the option's own says nothing of that. */
  const TURNS_DOWN = /(?:^| )(?:(?:any|every)(?:thing|one)? but|all but|except(?: for)?|other than|besides|not|no|never|without|lose|drop|skip|remove|delete|cut|ditch|scrap|hate|no to|no more|(?:take|leave|throw|cut) out|trừ|ngoài|bỏ|loại|xóa|xoá|không|đừng|khỏi|ghét|(?:không|đừng) (?:lấy|chọn|dùng))$/u, IS_OUT = /(?:^| )(?:out|off|(?<!right )away|down|back|apart|gone|no more|(?:has|have|needs?) to go|(?:must|can|should) go|ra|đi chỗ khác)$/u
  const rejects = (option: string, heard: string): boolean => {
    const own = new Set(plain(option).split(' ')), words = plain(heard.replace(/^\s*(?:no|nope|nah|không|thôi)\s*[,.]\s*/iu, '')).replace(/^(?:no|nope|nah|không|thôi) (?=(?:the|an?|cái|con) )/u, '').replace(/(?: (?:please|then|again|now|thanks|đi|nhé|nha|em))+$/u, '').split(' '), at = words.findIndex((word) => content(word).length > 0 && own.has(word))
    const last = (words: string[]): string => words.join(' ').replace(/(?: (?:the|an?|that|this|cái|con))+$/u, '')
    return at >= 0 && [TURNS_DOWN.exec(last(words.slice(0, at))), IS_OUT.exec(words.slice(at + 1).join(' '))].some((one) => one !== null && !one[0].trim().split(' ').some((word) => own.has(word)))
  }
  /** "Okay, folded then.", behind "Folded or flat?" and an offer about something else since: they had heard both, and said an option of the one. The offer had taken it for its yes,
   *  or no answer (2026-12-31). What the offer speaks of itself is to that, and what is read back to be sent has its own yes. */
  const ownOption = async (turn: Answering): Promise<{ d: Decision; option: number } | undefined> => {
    const { heard, whole, stands: { offer, crowd } } = turn, words = offer?.words ?? crowd?.message
    if (words === undefined || turn.second || turn.forRoom || turn.isWhose || turn.mayBeCall || offer?.decision !== undefined || isQuestion(heard) || isYesOrNo(heard) || isShaky(heard, turn.unsure) || isUnsure(whole ?? heard) || /(?:[?…]|\.{2,})\s*$/u.test(heard) || mentioned(talk.reader.agents(), heard).length) return undefined
    // The newest question of an agent that was put to them in this talk.
    const of = turn.asked?.id ?? talk.past.findLast((line) => Date.parse(line.t) >= (talk.talking?.at ?? 0) && line.stands?.asks !== undefined)?.stands?.asks, was = of === undefined ? undefined : talk.openOf([of])[0], old = of === undefined || was ? undefined : talk.decisions.get(of)
    // "It's still your pick: a cricket, or rain?" had taken the place of what they had heard: "The cricket, then." was for nothing that they had been asked, and garden got what Chief had offered (2027-01-01).
    const anew = old ? talk.decisions.open().filter((one) => one.agent === old.agent && !isIdea(one)) : [], d = was ?? (anew.length === 1 && asksAnew(old!, anew[0]!) ? anew[0] : undefined)
    if (!d || isIdea(d) || (was && isUntold(d)) || d.options.length < 2) return undefined
    const its = (option: number): boolean => { const theirs = content(heard), offers = offer?.agent === d.agent && afterYes(heard) === heard ? [] : content(words); return content(bareOption(d.options[option]!)).some((word) => theirs.includes(word) && !offers.includes(word)) }
    if (!d.options.some((_, option) => its(option))) return undefined
    if (isNo(heard) || letsItBe(heard) || d.options.some((one, option) => its(option) && MAY_BE_EITHER.test(plain(one)))) return undefined
    const plainly = [heard, afterYes(heard), heard.replace(/^(?:no|nope|nah|actually|không|thôi),\s*/iu, ''), heard.replace(/^(?:(?:okay|ok|then|well),?\s+)*(?:let['’]s|i['’]ll|i['’]d|we['’]ll)\s+(?:take|have|use|choose|pick)\s+/iu, '')].map((one) => understood(d, one)).find((one) => typeof one === 'object' && one.sure && one.how !== 'other')
    // "Make it flat." is no form that code knows: who reads what they say to a question reads it to that one.
    const read = typeof plainly === 'object' ? undefined : await talk.said({ ...turn, asked: d, table: d.id, stands: { ...onlyCameFor(turn.stands), asks: d.id } }, { q: d })
    const option = typeof plainly === 'object' ? plainly.option : read && !read.asks && typeof read.is === 'number' ? read.is : undefined
    return option !== undefined && its(option) && !rejects(bareOption(d.options[option]!), heard) ? { d, option } : undefined
  }
  /** "Tell Almanac to write the morning texts too." "Actually, make it all the towns on the coast.", with a question of Radar's open: Radar got that as its answer, and Almanac kept the old
   *  order (2027-01-01). Since something else went, only what is of the question is an answer to it: a word of it that the order has not, its agent's name, or one of its options by its place. */
  const ofOrder: Talking['ofOrder'] = ({ heard }, d) => {
    // Put to them again since, it is what Chief asked last.
    const asks_ = plain(questionsIn(d.spoken) || d.spoken), last = talk.past.findLast((line) => Date.parse(line.t) >= (talk.talking?.at ?? 0) && (line.sent?.some(({ ok }) => ok) || plain(line.said ?? '').includes(asks_))), sent = last?.sent?.filter(({ ok, decision }) => ok && decision !== d.id) ?? []
    if (!sent.length || isYesOrNo(heard) || mentioned(talk.reader.agents(), heard).some(({ agent, score }) => score >= NAMED && agent.id === d.agent)) return undefined
    const option = understood(d, heard), went = new Set(sent.flatMap((one) => content(one.went ?? ''))), its = new Set(content([d.topic ?? '', d.question, d.spoken, ...d.options].join(' ')).filter((word) => !went.has(word)))
    return (typeof option === 'object' && option.sure) || content(heard).some((word) => its.has(word)) ? undefined : [...new Set(sent.map(({ agent }) => agent))]
  }
  const justTold: Talking['justTold'] = (turn) => {
    const last = talk.past.at(-1), sent = last?.sent?.filter(({ ok, decision }) => ok && decision !== turn.asked?.id) ?? []
    if (!sent.length || turn.before.includes('?') || turn.since - Date.parse(last!.t) > 60_000 || isYesOrNo(turn.heard) || mentioned(talk.reader.agents(), turn.heard).some(({ score }) => score >= NAMED)) return undefined
    return turn.asked ? ofOrder(turn, turn.asked) : [...new Set(sent.map(({ agent }) => agent))]
  }
  const askBehind: Talking['askBehind'] = (turn, agents) =>
    talk.finish(turn, tellSaid(namesSaid(agents.map(talk.nameOf), talk.tongue), turn.heard, talk.tongue), { ...(agents.length === 1 ? { offer: { agent: agents[0]!, words: turn.heard, goesOn: true } } : { crowd: { agents, message: turn.heard, words: turn.heard } }), ...(turn.asked && { asks: turn.asked.id }) })
  /** "Stop the press, please." of the two: the press. */
  const whichNamed = (heard: string): string => plain(heard).replace(/^(?:(?:stop|just|only|i mean|i meant|it s|that s|the|dừng|cái của) )+/u, '').replace(/(?: (?:one|please|nhé|nha|đi))+$/u, '')
  /** They were asked which of the two should stop, and that is what they answer now. */
  const whichAsked = (turn: Answering): typeof whichStops => (turn.stands.which && whichStops?.talking === talk.talking && whichStops?.asks === turn.asked?.id ? whichStops : undefined)
  /** What they say to which of the two should stop. */
  const whichToStop = async (turn: Answering, which: NonNullable<typeof whichStops>, did: (line: string, doing: () => Promise<unknown>) => Promise<true>, isOver: (over: 'elsewhere' | 'changed') => Promise<true>): Promise<boolean | undefined> => {
    const d = turn.asked, { heard } = turn
    if (!d || turn.isGuess || turn.forRoom || turn.isWhose || turn.spoken || turn.signal.aborted || isQuestion(heard)) return undefined
    const asksAnew = (): Promise<true> => did('they say not plainly which should stop: they are asked once more', () => talk.finish(turn, whichStopsSaid(which.agents.map(talk.nameOf), talk.nameOf(d.agent), talk.tongue), { asks: d.id, which: true }))
    // Only what says nothing but the one or the other: "Harbor, not Falcon." and "Don't stop Falcon." name one too.
    const words = whichNamed(heard), named = (ids: string[]): boolean => ids.some((id) => words === plain(talk.nameOf(id))), isOf = (its: string[]): boolean => !/(?:^| )(?:not|don t|never|đừng|không)(?= )/u.test(plain(heard)) && stopsWhatWent(`Stop ${words}`, its, [])
    const isFirst = named(which.agents) || stopsThat(heard) || isOf(wordsGone()) || stopsWhatWent(heard, wordsGone(), [d.question, ...d.options]) || (wantsBack(heard) && !neverMinds(heard)) || /^(?:both(?: of them)?|all|everything|all of (?:it|them)|first|former|cả hai|tất cả|cái đầu|cái thứ nhất)$/u.test(words)
    const isBoth = [...which.agents, d.agent].every((id) => words.split(/ (?:and|và) /u).includes(plain(talk.nameOf(id))))
    // "Stop." once more says not which: the one that cannot be taken back, and the other is asked again.
    if (isFirst || isBoth) {
      const { said, stands } = mayBeOthers(turn) ? await askToStop(turn, which.agents) : await stops(turn, which.agents, which.ids, { isSure: true, isNow: true })
      whichStops = undefined
      if (!stands) talk.queue = [d.id, ...talk.queue.filter((id) => id !== d.id)]
      return did('it is what had just gone that they stop, and the open question is asked again', () => talk.finish(turn, said, { ...stands, ...(stands && { asks: d.id }), goesOn: true }))
    }
    if (/^(?:neither|none)(?= |$)|^không cái nào/u.test(plain(heard))) return did('neither of the two: nothing is sent', () => talk.finish(turn, SAID.okay[talk.tongue], { asks: d.id }))
    const its = d.options.findIndex((one) => plain(one) === plain(heard)), option = its >= 0 ? its : d.options.findIndex((one) => /(?:^| )(?:stop|halt|pause|dừng|ngừng|ngưng)/u.test(plain(one)) && !/(?:^| )(?:no|not|don t|never|without|đừng|không) /u.test(plain(one)))
    if (option < 0 || !(its >= 0 || named([d.agent]) || isOf([d.question, d.options[option]!]) || /^(?:second|latter|last|cái sau|cái thứ hai)$/u.test(words))) {
      return /(?:^| )(?:first|second|other|last|kia)(?= |$)/u.test(words) || mentioned(talk.reader.agents(), heard).some(({ agent, score }) => score >= NAMED && [...which.agents, d.agent].includes(agent.id)) ? await asksAnew() : undefined
    }
    if (mayBeOthers(turn)) return await asksAnew()
    whichStops = undefined
    Object.assign(turn, { whole: turn.whole ?? heard, heard: d.options[option]!, read: { of: d.options[option]!, is: option, isSure: true } })
    const given = await talk.delivery.choose(turn, option)
    if (turn.asking) { await turn.asking; return true }
    if (given.ok) return sentThen(turn, `of the two it is what they were asked: that is "${d.options[option]}"`, undefined, did)
    if (given.over) return isOver(given.over)
    return did('it could not go: it is put to them', () => talk.finish(turn, d.spoken, { asks: d.id }))
  }
  const answered = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>, isOver: (over: 'elsewhere' | 'changed') => Promise<true>): Promise<boolean | undefined> => {
    // "No?" may ask: the reader took it for the no, and it went. It is asked back below, as "Circles?" is.
    if (turn.read?.of === turn.heard || (endsAsking(turn.heard) && isYesOrNo(unasked(turn.heard)) && !asksByNo(turn.heard))) return undefined
    // Nothing is waited for where nothing was offered: an agent that was gone in that moment had them hear the model, and not that it has changed.
    const which = whichAsked(turn), stopped = which && await whichToStop(turn, which, did, isOver)
    if (stopped !== undefined) return stopped
    const ofIts = talk.isOut() || (turn.stands.offer ?? turn.stands.crowd) === undefined ? undefined : await ownOption(turn)
    if (turn.signal.aborted) return true
    if (ofIts) {
      turn.code.push('those are the words of an option of the open question: they answer that, and what Chief had offered since falls away')
      Object.assign(turn, { asked: ofIts.d, table: ofIts.d.id, isOf: ofIts.d.id, stands: { ...onlyCameFor(turn.stands), asks: ofIts.d.id }, whole: turn.whole ?? turn.heard, heard: ofIts.d.options[ofIts.option]!, read: { of: ofIts.d.options[ofIts.option]!, is: ofIts.option, isSure: true } })
      const given = await talk.delivery.choose(turn, ofIts.option)
      if (turn.asking) { await turn.asking; return true }
      if (given.ok) return sentThen(turn, `that is "${ofIts.d.options[ofIts.option]}"`, turn.rest || undefined, did)
      if (given.over) return isOver(given.over)
      return did('it could not go: it is put to them', () => talk.finish(turn, ofIts.d.spoken, { asks: ofIts.d.id }))
    }
    const it = talk.isOut() ? undefined : talk.putTo(turn)
    if (!it) return undefined
    // "Stop!" behind a delete that went, and "Stop." to "Stop Garden?", are no answers to read: read as a no, or as none, the delete ran on (2027-01-02).
    if (saysToStop(turn, turn.heard) || (turn.heard === 'Yes.' && saysToStop(turn, turn.whole ?? '')) || stopsForGood(turn, turn.whole ?? turn.heard) || stopsByName(turn, turn.whole ?? turn.heard, turn.heard).length) return undefined
    // What was before them no more is asked anew at their yes, whatever a reader makes of it: taken for no answer, the order was gone from what was asked, and the next yes sent nothing.
    if (turn.broke && it.own && isYesTo({ ...turn.stands, text: turn.before }, turn.heard)) return undefined
    // Read as no answer, the open question was gone from before them, and every yes behind it met silence.
    if (!it.own && turn.asked && isYesPastNod(turn.asked, turn.heard, talk)) return undefined
    // Whatever a reader makes of it: what was asked has just gone to another agent, and a yes to that is none to this.
    if (turn.asked && !turn.second && !turn.put && isPlainYes(turn.heard) && isWithAnother(turn.asked, talk)) return undefined
    // "Kêu tụi nó …", to what Chief offered for one of them, had gone to that one alone (2026-12-31). It is an order of its own.
    if (it.own?.agents.length === 1 && isForMore(talk.reader.agents(), turn.heard, turn.before, turn.talk)) {
      turn.code.push('that is for more of them than it was offered for: it is no yes to that')
      Object.assign(turn, { second: undefined, stands: { ...turn.stands, offer: undefined, crowd: undefined, again: undefined } })
      return undefined
    }
    let { asked } = turn
    const all = turn.heard, parted = talk.parted(turn, it), parts = parted && it.own && asksToKeep(parted.then, turn.before) ? undefined : parted, looks = (words: string): void => { Object.assign(turn, { heard: words }, talk.looksLike(words, asked, undefined)) }
    if (parts) {
      looks(parts.first)
      Object.assign(turn, { whole: turn.whole ?? all, rest: parts.then })
      // "No. I want Lamp to print the map.": whoever weighs the no has that alone. The whole was neither surely an answer nor surely to be sent, and was put to the one that asked (2027-01-01).
      if (parts.order) Object.assign(turn, { saidAs: turn.saidAs ?? turn.whole, whole: parts.first, orderToOne: parts.order })
    }
    // "Not now. Lamp, draw the map.", to what was read back for Otter: that is off, and Lamp's order comes next. It had been lost with the other (2027-01-01).
    if (it.own && parts?.order) {
      turn.second = turn.put = undefined
      return offThen(turn, SAID.sure[talk.tongue], { left: asked?.id }, 'a no to what was read back: nothing of that goes', did)
    }
    // "Don't delete anything.", and nobody could read it: the model had asked "So, delete all nine?" once more.
    if (it.own && turn.second && REMOVES.test(plain(turn.heard)) && REMOVES.test(plain(turn.before)) && isNoToIt(turn.heard, `${turn.before} ${asked ? matterOf(asked) : ''}`)) {
      return did('a no to what was read back: nothing of it goes', () => talk.finish(turn, SAID.unsaid[talk.tongue], { asks: asked?.id }))
    }
    // A no to what would be added needs no reader: one of ten took it for no answer (2026-12-31).
    const added: Said | undefined = !it.own && asked && !isIdea(asked) && asked.no !== undefined && isNotAdded(asked, asked.no, turn.heard) ? { is: asked.no } : undefined
    // "Ừ." to "Bảo Thông xoá mấy bản nháp cũ, đúng không?" was read as no answer eight times of nine, and they heard it once more (2027-01-01).
    // Nor does a bare yes or no to the one thing Chief offers: taken for no answer, the same offer was all they got for it, again (2026-12-31).
    // To what cannot be taken back that is a yes and its full stop, said right behind it and surely to Chief: all else is the reader's.
    const isYesToIt = (isPlainYes(turn.heard) || IT_IS.test(plain(turn.heard))) && /^[\p{L}\s]+(?:, [\p{L}\s]+)?[.!]?$/u.test(turn.heard.trim()) && talk.now() - (talk.before?.at ?? 0) <= RIGHT_BEHIND_MS && ((await talk.oddsOf(turn)) ?? 0) > 0
    const offers = it.own && (turn.second ? isYesToIt : turn.stands.offer) ? questionsIn(turn.before) : '', isBare = offers !== '' && (takesYes(offers) || (turn.second !== undefined && READS_BACK.test(turn.before.trim()))) && (isYesOrNo(turn.heard) || /^(?:thôi|khỏi)(?: (?:khỏi|đi|nhé|nha))*$/u.test(plain(turn.heard))) && !isShaky(turn.heard, turn.unsure) && !isBareHum(turn.heard) && !/(?:…|\.{2,})\s*$/u.test(turn.heard)
    // "Print the poster tonight?" "How long would that take?" "Three hours." "Okay, yes.": read as no answer two times of three, it was asked again (2027-01-01). What cannot be taken back is the reader's.
    const isBehindIts = !it.own && asked && !isIdea(asked) && asked.yes !== undefined && OKAY_YES.test(turn.heard.trim()) && isAt(turn, asked) === 'near' && !isAside(turn, asked) && sinceAsked(turn).every((one) => one.said !== '' && ASKS_A_FACT.test(plain(one.heard)) && !argues(one.said))
      && takesYes(questionsIn(asked.spoken) || asked.question) && !isResting(asked.options[asked.yes] ?? '') && !isResting(asked.question) && lastingIn(asked, asked.yes, talk.namesIn(turn.heard)) === undefined && talk.now() - (talk.before?.at ?? 0) <= RIGHT_BEHIND_MS && ((await talk.oddsOf(turn)) ?? 0) > 0
    // Nor do an option's own words, all of them and nothing beside: they were read by the model all the same, and waited for that (2026-12-31).
    const pick = turn.stands.means && !it.own && asked && !isShaky(turn.heard, turn.unsure) ? picksOf(asked, { heard: turn.heard, all: asSaid(turn) }, talk.nameOf(asked.agent)) : undefined
    const word = optionSaid(turn, it) ?? (pick?.isSure ? pick.option : undefined)
    // "Actually, all of them." right behind "Told Baker: bake the three loaves." had brought what Attic would delete, or a question of Chief's own about that (2027-01-01).
    const told = !it.own && asked && !added && word === undefined && isOnlyHowMany(turn.heard) && !turn.signal.aborted ? justTold(turn) : undefined
    if (told && !(told.length === 1 && talk.isTwice(turn, told[0]!, turn.heard))) return did('how many, and not of what, right behind something that went: they are asked whether it is for that one, and nothing older is touched', () => askBehind(turn, told))
    // "Lamp, draw all of them but the last one.", to "Delete the 9 old photo folders?" of Otter's: read as an answer to that, all nine were gone, and Lamp heard nothing (2027-01-01). Where the question itself has that name, it may be one.
    const spoken = turn.whole ?? turn.heard, others = !it.own && !parts?.order && asked !== undefined && !isIdea(asked) && !isLedByAnswer(spoken) ? othersThan(talk.reader.agents(), asked) : []
    const put = others.length ? orderToOne(spoken, others, matterOf(asked!)) : undefined, isOfOther = put !== undefined || (others.length > 0 && ordersOther(spoken, others, asked!.agent))
    if (put) turn.orderToOne = put
    if (isOfOther) turn.code.push('it is an order to another agent: no answer to what was asked')
    const plainly: Said | undefined = isOfOther ? { is: 'else' } : added ?? (isBehindIts ? { is: asked!.yes! } : undefined) ?? (word !== undefined ? { is: word } : undefined) ?? (isBare && isYes(turn.heard) ? { is: 0 } : isBare ? { is: 1 } : undefined)
    const telling = turn.toldNow === undefined && !plainly ? talk.delivery.settled(turn, it.own?.agents ?? [asked!.agent], it.q) : undefined
    const read = plainly ?? await talk.said(turn, it)
    let said = plainly ?? (read && await stated(turn, it.q, read))
    // Nor does the order wait for a no that nobody is sure of.
    if (parts?.order && !turn.signal.aborted && said !== 'back' && (!said || said.asks || (typeof said.is !== 'number' && said.is !== 'over'))) return offThen(turn, SAID.sure[talk.tongue], { left: asked?.id }, 'that leaves what was asked open', did)
    // "Yes, but let Lamp keep the Christmas ones." is heard in two, and what goes is all of it: "yes" alone had gone as their own words (2027-01-01).
    const ofWhole = (): Said => { if (turn.whole !== undefined) Object.assign(turn, { heard: turn.whole, rest: undefined, read: { ...turn.read, of: turn.whole, is: 'own' } }); return { is: 'own' } }
    // "The soups should stay.", read as no answer: the model asked in its own words what they meant, and their yes to that was asked about once more (2027-01-01).
    if (!it.own && asked && !isIdea(asked) && said !== 'back' && (!said || said.is === 'else') && !isOfOther && sparesPart(withoutOrders(turn.whole ?? turn.heard, talk.reader.agents(), asked), matterOf(asked))) { said = ofWhole(); turn.code.push('they want a part of it kept: that is their answer, in their own words') }
    // "Don't delete anything.", and nobody could read it: that is their no, and the next yes had brought it back.
    if (!it.own && asked?.no !== undefined && !isIdea(asked) && !plainly && said !== 'back' && (!said || said.is === 'else') && REMOVES.test(plain(spoken)) && REMOVES.test(plain(matterOf(asked))) && isNoToIt(spoken, matterOf(asked), asked.options[asked.no]) && givesNothing(await talk.readingOf(turn, it.q))) { said = { is: asked.no }; turn.code.push('nobody could read it, and it is a no to the whole') }
    // And where the reader gives nothing for it, a part that a rule knows is theirs too: "My wife wants the beach ones." was left to the model, which took it for the room, and two yeses deleted them all (2027-01-01).
    if (!it.own && asked && !isIdea(asked) && !plainly && said !== 'back' && (!said || said.is === 'else') && lastingIn(asked, asked.yes) !== undefined && withoutOrders(spoken, talk.reader.agents(), asked) === spoken && (keepsPart(spoken, matterOf(asked)) || (REMOVES.test(plain(asked.question)) && notThose(spoken, matterOf(asked)))) && !isQuestion(spoken) && !passesOn(plain(spoken)) && givesNothing(await talk.readingOf(turn, it.q))) { said = ofWhole(); turn.code.push('nobody could read it, and they name a part of it: that is their answer, in their own words') }
    // "Keep them?" "Yes.": read as no answer, that was asked for ever. Nothing is taken away by it, so no reader is waited for.
    if (!it.own && asked?.no !== undefined && !isIdea(asked) && !turn.second && turn.put?.of === asked.id && turn.put.how === 'back' && turn.put.option === asked.no && (!said || (said !== 'back' && said.is === 'else')) && isPlainYes(spoken) && !isShaky(spoken, turn.unsure) && plain(turn.before).startsWith(plain(asked.options[asked.no]!))) { said = { is: asked.no }; turn.code.push('a plain yes to leaving it as it is: that is their no') }
    if (turn.signal.aborted) return true
    // "Yes." is never words of their own for what cannot be taken back: read as such, the agent had been told "yes", and nobody of what goes (2027-01-01).
    if (!it.own && asked?.yes !== undefined && !isIdea(asked) && said !== 'back' && said?.is === 'own' && isPlainYes(spoken) && lastingIn(asked, asked.yes, talk.namesIn(spoken)) !== undefined) { said = { is: asked.yes }; turn.code.push('a bare yes, read as words of their own: it is a yes') }
    // "Correct." behind "Told Docs" had answered what Docs had asked two orders before: a yes or a no alone is none to that, whoever reads it (2027-01-01). A nod is for what they
    // heard and gets no word, as the older question had come again at each of those; a yes or a no has it put again.
    if (!it.own && asked && !turn.signal.aborted && !turn.before.includes('?') && talk.past.at(-1)?.sent?.some(({ ok, decision }) => ok && decision !== asked!.id)) {
      if (/^(?:(?:yes|yeah|ừ|vâng) )?(?:correct|right|exactly|precisely|(?:that|this) (?:is|s) (?:right|correct|it)|đúng(?: (?:rồi|vậy|thế))*|chính xác)(?: (?:em|ạ|nhé|nha))*$/u.test(plain(turn.heard))) return did('a nod behind something else that went: nothing older is answered', () => talk.leave(turn, { as: 'heard' }))
      // "Forget it." there had told site that its question is not needed any more: of what just went it may be, and code knows that by itself (walk 2212).
      if (read && read.is !== 'else' && (drops(plain(turn.heard)) || (onlyNo(turn.heard) && !isYesOrNo(turn.heard)))) { turn.code.push('they turn down what Chief said last: nothing older is let go of by that'); return undefined }
      if (read && read.is !== 'else' && isYesOrNo(turn.heard)) return did('a yes or a no behind something else that went: what was asked before is put again', () => talk.askWhether(turn, asked!, true))
    }
    // Whoever reads it has that question alone, and not the order: the model knows of both.
    if (!it.own && asked && word === undefined && read && (typeof read.is === 'number' || read.is === 'own') && !turn.signal.aborted && ofOrder(turn, asked)) {
      turn.code.push('an order has gone since that was asked, and nothing in this is of the question: it may change the order, and is no answer')
      return undefined
    }
    // "Are Site and Docs still working?" "Both are." "Tell it to stop.", read as an answer, had gone to Shop, whose question was open still, and closed that (2027-01-01).
    const over = !it.own && asked && turn.passed === asked.agent && !/^(?:it|nó|this one|that one) /u.test(plain(turn.heard)) ? notItsAsker(talk.reader.agents(), { heard: turn.heard, passed: turn.passed, ...talkOfWhom(turn) }) : undefined
    if (over && !turn.signal.aborted) {
      if (!over.areAll && over.just === undefined) return did('others came up since that question, and no name says who "it" is: nothing is sent, and they are asked which', () => talk.askWhich(turn, turn.heard, over.came.length > 1 ? { agents: over.came, n: 1 } : undefined))
      turn.code.push('others came up since that question, and it is for those: that is no answer')
      return undefined
    }
    if (telling && !turn.signal.aborted && said !== 'back') {
      const how = await telling, to = it.own?.agents ?? [asked!.agent]
      if (turn.signal.aborted) return true
      // Their own noon is a part of what is told, and no time to tell it (settled.ts): that is an order to it, and no answer.
      if (!it.own && (how === 'hold' || how === 'later') && tellsOfThemselves(turn.heard)) { turn.code.push('they tell of themselves, and when that is: that goes as it is, and answers nothing'); return undefined }
      // A no to an offer sends nothing anyway, and a plain no or wait to a question is its answer (deliver.ts).
      if ((how === 'hold' || how === 'later') && (it.own ? said?.is !== 1 && said?.is !== 'over' : said?.is === 'own' || said?.asks || talk.delivery.speaksOfTelling(turn, asked!))) return did('they do not want it told now: nothing is sent, and it stays open', () => talk.finish(turn, notToldSaid(to.map(talk.nameOf), talk.tongue), {}))
      // Nobody can tell, and they speak of the telling: what was offered is asked once more.
      if (it.own && how === 'unsure' && said?.is === 0) said.asks = true
      else if (it.own && how === 'unsure' && said?.is !== 1) turn.toldNow = 'open'
      // They were asked for just that as the judge had said "open": it does not eat their yes with the same word.
      else if (it.own && how === 'open' && said?.is === 0 && !said.asks && turn.stands.offer && turn.isAskedBack?.(it.own.agents, turn.stands.offer.words)) turn.toldNow = 'send'
      else if (how !== 'unsure') turn.toldNow = how
    }
    // Only named to them so far, and answered at once: it was not before them until it was read back whole. Now it is.
    const { asks: of } = turn.stands
    if (it.own && !asked && of !== undefined && turn.second?.key.startsWith(`${of}|`)) { turn.asked = asked = talk.openOf([of])[0]; turn.table = asked?.id; turn.put ??= turn.stands.put }
    // The reader first: a sure no is one, and "leave them alone" is, whoever reads it. Only then a part that they name goes into what is asked, as "The soups should stay." did not: the same was read back
    // without it, and went. Where the two speak against each other, one short question says both, and a bare yes to that sends nothing (2027-01-01).
    const stays = it.own && turn.second && !turn.signal.aborted && said !== 'back' && !namesAnother(talk, turn.heard, turn.second.agents) ? staysHere(turn) : undefined
    // On what was read back the reader knows a no to all of it (0.86 and more) from a part that stays (0.35 at most), and "later" as well; on the question itself it does not.
    const odds = stays && !plainly ? await talk.readingOf(turn, it.q) : undefined, no = odds ? Math.max(odds.options[1] ?? 0, odds.ways.later) : 0
    if (turn.signal.aborted) return true
    if (stays === 'all' || (stays && no >= SURE_NO)) { said = { is: 1 }; turn.code.push('all of it is to stay: that is a no') }
    else if (stays) {
      const { offer, crowd } = turn.stands, agents = turn.second!.agents, decision = offer ? offer.decision : crowd ? undefined : asked?.id, lead = (crowd?.message ?? offer?.words)?.replace(/[.!…]+$/u, '') ?? asked?.options[turn.put?.option ?? asked.yes ?? -1]
      if (lead) {
        const limit = lowered(behindAnswer(turn.whole ?? turn.heard).trim().replace(/[\s.!…]+$/u, '').replace(SAYS_IT_OVER, '')), words = withLimit(lead, limit), its = decision !== undefined && { decision }
        if (no > PART_NO || stays === 'unsure') { const two = noneOr(words, talk.tongue); return did('a part is to stay, or all of it: which of the two is asked', () => talk.finish(turn, twoSaid(two.names, talk.tongue), { things: { agents, ...two, ...its }, ...(decision !== undefined && { asks: decision }) })) }
        return did('a part of it is to stay: it is read back with that', () => talk.askSecond(turn, { key: keyOf(agents, words, decision), agents, words, ...its }))
      }
    }
    if (it.own && turn.second && !turn.signal.aborted && said !== 'back' && typeof said?.is !== 'number') {
      const words = unnamed(turn.heard, it.own.agents)
      if (waitsWithIt(words, turn.before) || (said?.is === 'later' && !isUnsure(words))) return heldBack(Object.assign(turn, { whole: turn.whole ?? turn.heard, heard: words }), did)
    }
    if (turn.signal.aborted) return true
    // Nor is the first of it an answer: the model has it whole.
    if (parts && (!said || (said !== 'back' && (said.is === 'else' || said.is === 'later')))) {
      looks(all); turn.rest = undefined
    }
    if (!said && turn.second && it.own && isBareHum(turn.heard)) return await askAnew(turn, did)
    // "No, not yet.", read as the no, had its agent told "leave it", and with each word doubted they were asked whether to tell it "no, not yet". Nothing goes by it, so nothing is asked.
    if (!it.own && isOnlyLater(turn, asked!)) return offUntil(turn, asked!, did)
    if (!said) return undefined
    if (said === 'back') return did('they took it back in the same breath: nothing is sent', () => setAside(turn, SAID.unsaid[talk.tongue]))
    // "Don't cut it yet, finish the text first." wants time for the thing and not for themselves: that is a word to its agent, and had been put off here.
    if (said.is === 'later' && !it.own && !isIdea(asked!) && turn.toldNow === 'send' && waitsForWork(turn.heard)) { said.is = 'own'; turn.code.push('they want time for it, and its agent to know that') }
    // "I want to keep the soups.", read as "Keep them": all of it would be kept, and nobody had said so.
    if (!it.own && !isIdea(asked!) && typeof said.is === 'number' && said.is !== asked!.yes && keepsPart(withoutOrders(turn.whole ?? turn.heard, talk.reader.agents(), asked!), matterOf(asked!))) { said.is = 'own'; delete said.asks; turn.code.push('they want a part of it kept, which that option does not say: their own words go') }
    // "Anything but navy." is never navy, however sure the reader is.
    if (!it.own && !isIdea(asked!) && typeof said.is === 'number' && anyBut(turn.heard, asked!.options[said.is])) { said.is = 'own'; delete said.asks; turn.code.push('they want any but that one: their own words go') }
    // The reader is not told which words are doubted: "Chop, navy." may be for another, and "Navy and dark green" is for two of the options.
    if (!plainly && !it.own && !isIdea(asked!) && !said.asks && (typeof said.is === 'number' || said.is === 'own') && turn.put?.how !== 'back' && doubtsAnswer(talk.reader.agents(), asked!, turn.heard, turn.unsure, said.is)) { said.asks = true; turn.code.push('a word of it may have been heard wrong, and whom it is for, or which option it is, cannot be told') }
    const { is, asks } = said, { heard } = turn, { q, own } = it, rest = turn.rest || undefined
    turn.code.push(`to what they were asked, that is ${typeof is === 'number' ? `"${q.options[is]}"` : { own: 'an answer in their own words', later: 'that they want time for it', over: 'that it is not needed any more', else: 'no answer' }[is]}${asks ? ', and nobody is sure of it' : ''}`)
    const all_ = parts ? heard : turn.whole ?? heard, answer = yesIn(heard, turn.before)
    // "Yes, mum is here." tells somebody in the room something: no part of it holds anything back, and it is read back in no order.
    const limits = answer?.is === 'limit' && (POINTS_AT.test(plain(answer.limit)) || hasAll(turn.before, answer.limit) || !besideYes(answer.limit, talk.reader.agents(), turn.before)) ? answer.limit : undefined, isToRoom = answer?.is === 'limit' && limits === undefined, its = isToRoom ? heard.slice(0, heard.length - afterYes(heard).length) : heard
    const isSure = is === 0 && !isUnsure(all_) && !changesIt(isToRoom ? its : all_, turn.before) && (repeatsDrop(heard, turn.before) || isSureYes(its, turn.before, plainly ? 0 : (await talk.readingOf(turn, q))?.options[0]))
    turn.read = { of: heard, is, ...(isSure && { isSure }) }
    if (own) {
      const says = is === 0 ? 'yes' : is === 1 || is === 'over' ? 'no' : undefined
      // "No, keep them after all.", to "should I ask Docs to delete them?", is the other option, and takes nothing away.
      const instead = asked && turn.second?.key.startsWith(`${asked.id}|`) && !turn.stands.offer && !isIdea(asked) && !isUnsure(all_) && !isYesOrNo(heard) && /^(?:no|nope|nah|actually|wait|oh|không|thôi|à)(?= )/u.test(plain(heard)) ? understood(asked, afterYes(heard).replace(/[\s,]+(?:after all|instead|rather|then|please)[\s.!]*$/iu, '').replace(/^actually[\s,]+/iu, '')) : undefined
      if (typeof instead === 'object' && instead.sure && !hasAll(turn.before, bareOption(asked!.options[instead.option]!)) && lastingIn(asked!, instead.option, talk.namesIn(heard)) === undefined) {
        const given = await talk.delivery.choose(turn, instead.option)
        if (turn.asking) { await turn.asking; return true }
        if (given.ok) return sentThen(turn, 'another option than the one read back: that goes', rest, did)
        if (given.over) return isOver(given.over)
      }
      // Such a yes may be somebody else's, behind theirs: what was read back is asked once more, and stays open.
      const isInDoubt = turn.second !== undefined && is === 0 && (isYesInDoubt(turn.whole ?? heard, turn.unsure) || (isSure && aheadOfYes(turn.whole ?? heard, `${turn.before} ${namesSaid(own.agents.map(talk.nameOf), talk.tongue)}`) !== undefined))
      // A limit may sound like a name: "not the left one" had been taken for Loft's, and the yes went alone. Only an order to another is that one's.
      const limit = isUnsure(heard) ? undefined : limits, isForOther = limit === undefined ? namesAnother(talk, heard, own.agents) : tellsAnother(heard, own.agents) || givesToNamed(limit, own.agents)
      if (says === 'yes' && isPutOff(heard)) return did('they want it later: nothing goes, and they hear that', () => talk.finish(turn, notToldSaid(own.agents.map(talk.nameOf), talk.tongue), {}))
      // What holds their yes back stands in what is read back next, in one short question: asked with no word of it, the next yes had sent all.
      const wanted = turn.stands.offer?.words ?? turn.stands.crowd?.message, kept = wanted === undefined || limit === undefined || isForOther ? undefined : onlyThat(limit, wanted, talk.tongue === 'vi'), limited = kept === undefined || hasAll(wanted!, kept) ? undefined : withLimit(wanted!, kept)
      if (limited !== undefined && turn.second && turn.stands.offer?.decision === undefined && !turn.put && is !== 1 && !amends(heard, turn.before)) return did('a yes with a limit to what was read back: it is read back with that', () => talk.askSecond(turn, { key: keyOf(turn.second!.agents, limited), agents: turn.second!.agents, words: limited }))
      // What was read back to them cannot be taken back: only a sure yes sends it, and they are not asked a third time.
      if (turn.second && !isSure && !isInDoubt && !isForOther && (is === 0 || is === 'own' || (!says && isUnsure(all_) && !isQuestion(heard) && !asksLater(heard)))) {
        // A limit, or another order, is another thing: that is read back, as any is.
        if (!isUnsure(all_) && (beginsNo(heard) ? is === 'own' : changesIt(heard, turn.before) || (is === 'own' && (limitOf(heard) !== undefined || lastingOf(heard) !== undefined || NARROWS.test(plain(heard)) || /^(?:and|also|plus|và|keep|leave|giữ|để)(?= )/u.test(plain(withJoin(turn))))))) { turn.read = undefined; return undefined }
        return did('that is no sure yes to what cannot be taken back: nothing goes', () => talk.finish(turn, SAID.unsure[talk.tongue], {}))
      }
      if (asks || isInDoubt) return did('they are asked that once more, short', () => talk.finish(turn, questionsIn(turn.before) || turn.before, { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(asked && { asks: asked.id }) }))
      // The second yes to an option of a decision: that goes.
      if (says === 'yes' && turn.second && turn.put?.option !== undefined && asked && !turn.stands.offer) {
        const given = turn.put.to !== undefined ? await talk.delivery.entrust(turn, asked.id, turn.put.to) : await talk.delivery.choose(turn, turn.put.option)
        if (turn.asking) { await turn.asking; return true }
        if (given.ok) return sentThen(turn, 'their yes to what was read back: it goes', rest, did)
        if (given.over) return isOver(given.over)
      }
      // It goes as it was asked, with what they said to it beneath: "send it, but leave the last line out" may be read as a plain yes.
      // And what limits it stands in the order itself: beneath it, "not the third one" had been left out as words that say nothing.
      const { offer, crowd } = turn.stands, words = offer?.words ?? crowd?.message
      if ((is === 'own' || (says === 'yes' && !isYesOrNo(heard) && !offer?.decision && !offer?.goesOn && words !== undefined)) && !isForOther) {
        const of = offer?.decision ?? (turn.put || !words ? asked?.id : undefined)
        if (of !== undefined && words !== undefined) { turn.whole = undefined; turn.heard = `${words.replace(/[\s.!…]+$/u, '')}. ${heard}`; turn.read = { ...turn.read, of: turn.heard, is } }
        else if (words !== undefined) turn.earlier = words
        turn.isOffered = true
        const given = of !== undefined ? await talk.delivery.handOver(turn, of) : words === undefined ? undefined : await talk.delivery.tell(turn, { agents: own.agents, isById: true, message: limited ?? words, words: heard, ...((turn.second || crowd) && { isSure: true as const }) })
        if (turn.asking) { await turn.asking; return true }
        if (given?.ok) return sentThen(turn, 'it goes, with what they said to it', rest || offer?.besides, did)
        if (given?.over) return isOver(given.over)
        turn.isOffered = undefined
        // "Yes, keep the left one." may be Loft's as well: nobody had heard of it again, and the next yes sent all.
        if (limited !== undefined) return did('what limits their yes may be for another: it is read back with that', () => talk.askSecond(turn, { key: keyOf(own.agents, limited), agents: own.agents, words: limited }))
      }
      if (says && !(says === 'yes' && limit !== undefined)) {
        const plain_ = talk.tongue === 'vi' ? (says === 'yes' ? 'ừ' : 'không') : says
        turn.whole ??= heard
        looks(plain_)
        turn.read = { ...turn.read, of: plain_, is }
        return undefined
      }
      // The model has the order, and what they said to it.
      if (is === 'own' && words !== undefined) turn.earlier = words
      return undefined
    }
    const d = asked!
    // "Tell Shop to pay five dollars for the pouch sample.", to "cloth pouch at five, or wooden case?", is more than a choice: it had been made the option, and the paying was gone (2027-01-01).
    const name = talk.nameOf(d.agent), order = orderedOf(all_, name)
    if (!isIdea(d) && typeof is === 'number' && order !== all_ && takesOne(d.options, all_, name) === undefined) {
      if (lastingOf(order) !== undefined && !within(order, d.options[is]!)) return did('an order to the one that asks, which does more than choose: it is read back as they said it', () => talk.askSecond(turn, { key: keyOf([d.agent], order), agents: [d.agent], words: order }))
      // "Tell Shop to draw the cloth pouch." chooses nothing either: no option goes for it, and the order does.
      if (startsDoing(plain(order), talk.tongue) && !PICKS_ONE.test(plain(order)) && !within(plain(order).replace(MAKES_IT, ''), `${d.question} ${d.spoken} ${d.options.join(' ')}`)) { turn.read = undefined; turn.code.push('an order to the one that asks, to do another thing than it asks: that is no answer'); return undefined }
    }
    if (asks) {
      if (is === 'own') return did('nobody is sure of it: what they said is said back once', () => (isAllDoubted(heard, turn.unsure) && afterYes(heard) !== heard && d.yes !== undefined ? talk.askTheirs(turn, d, d.yes) : undefined) ?? talk.askWhether(turn, d, false))
      const theirs = (): Promise<unknown> | undefined => (isAllDoubted(heard, turn.unsure) ? talk.askTheirs(turn, d, is as number) : undefined)
      return did('nobody is sure of it: it is asked once, short', () => theirs() ?? askShort(turn, d, is as number))
    }
    if (is === 'over') return did('they need it no more', () => letGo(turn, d.id))
    if (typeof is === 'number' || is === 'own') {
      // Somebody else may have it: an idea is nobody's yet.
      const to = isIdea(d) && is !== (d.no ?? 1) ? givesTo(heard, talk.reader.agents())?.agent ?? turn.put?.to : undefined
      // "No, tomorrow." had gone as "No, leave it": the reader took it for the no, which leaves out what they want.
      const isElse = !isIdea(d) && d.no !== undefined && is === d.no && d.yes !== undefined && to === undefined && saysInstead(heard, `${d.question} ${d.spoken} ${d.options.join(' ')}`, d.options[d.yes]!)
      // "Yes, but put the tax on its own line.": the option goes with that behind it. "Yes, the first one." chooses, and "Of course, every month." says why: their words go beneath.
      const answer = !isElse && typeof is === 'number' && !isIdea(d) && !isUnsure(heard) ? yesIn(heard, `${talk.nameOf(d.agent)}. ${d.question} ${d.options[is]!}`) : undefined, but = isElse || typeof is !== 'number' || isIdea(d) || isUnsure(heard) ? undefined : limitsIt(heard) ? limitOf(heard) : answer?.is === 'limit' && leadsLimit(answer.limit) ? lowered(answer.limit) : undefined, isOwn = is === 'own' || (but !== undefined && !isInOption(d.options[is as number]!, but)) || isElse
      if (isElse) turn.read = { ...turn.read, of: turn.heard, is: 'own' }
      if (isOwn && but !== undefined) { turn.whole ??= heard; turn.heard = withLimit(d.options[is as number]!, but); turn.read = { ...turn.read, of: turn.heard, is: 'own' } }
      const given = to !== undefined ? await talk.delivery.entrust(turn, d.id, to) : isOwn ? await talk.delivery.handOver(turn, d.id) : await talk.delivery.choose(turn, is)
      if (turn.asking) { await turn.asking; return true }
      if (given.ok) return sentThen(turn, isIdea(d) && is === (d.no ?? 1) ? "they want none of Chief's idea: it is closed, and nobody is told" : 'it goes at once', rest, did)
      if (given.over) return isOver(given.over)
      turn.code.push(`it could not go, so the model is asked (${given.why})`)
      return undefined
    }
    // "Let me think." is a wait, and what stands before them stays there.
    if (is === 'later' && !isWait(heard) && !wantsTime(heard, d) && !doubts(heard)) return putOff(turn, d, did)
    return undefined
  }
  /** How long they have for it, by its agent's own time: of what is being talked of (matter.ts), and only where that is nothing of what is before them or was just put off. Of a matter with no
   *  question open code knows no time: the one on the table is another's. */
  const ofDeadline = (turn: Answering): { d: Decision; said: string } | undefined => {
    const { heard } = turn, isShort = asksWho(heard), of = asksDeadline(heard) ?? (isShort ? 'who' : undefined), now = talk.now()
    if (of === undefined) return undefined
    const matter = talk.matterOf(turn), lately = talk.decisions.all().filter((d) => isOpen(d) && !isIdea(d) && d.how === 'later' && now - Date.parse(d.called ?? d.t) < TABLE_MS)
    const near = [...(turn.asked && !isIdea(turn.asked) ? [turn.asked] : []), ...lately.reverse()], isHeard = (one: Decision): boolean => matter!.agents.includes(one.agent) && saidTimeOf(one, talk.nameOf(one.agent), now, talk.tongue, turn.before)
    const d = matter ? talk.decisions.get(matter.decision ?? '') ?? near.find(isHeard) : near[0]
    if (!d || (isShort && !spokeOfTime(turn.before) && !namesDue(d, talk.nameOf(d.agent), now, talk.tongue, turn.before))) return undefined
    return { d, said: deadlineSaid(of, d, talk.nameOf(d.agent), now, talk.tongue, turn.before) }
  }
  /** What needs no model. True once the turn is answered. */
  /** The order of theirs in this talk that they ask the reason of. */
  const whyTheirs = (turn: Answering): TheirOrder | undefined => orderAskedWhy(turn.whole ?? turn.heard, talk.past.filter((one) => Date.parse(one.t) >= (talk.talking?.at ?? 0)), talk.nameOf)
  /** "Why that one?" "And the other one?" "Why?": what of Chief's last words they point at (thatOne.ts). 'which': it may be either. 'went': an order of theirs. */
  const pointsOf = (turn: Answering): number[] | 'last' | 'which' | 'went' | undefined => {
    if (whyTheirs(turn)) return 'went'
    // "And the other one", with no question mark, asks on: without its "And" it chose.
    const { before, stands } = turn, heard = withJoin(turn), last = talk.past.at(-1)
    // Known since their pause: this turn's own is no exchange before it.
    if (typeof turn.points === 'object') return turn.points
    if (turn.ofPick) return undefined
    const chain = pointed && pointed.talking === talk.talking && pointed.heard === last?.heard ? pointed : undefined
    const asked = turn.asked && (chain?.of === turn.asked.id || isAt(turn, turn.asked) !== undefined || talk.matterOf(turn)?.decision === turn.asked.id) ? turn.asked : undefined
    // Asked which they mean, the name of one is their pick: with only advice to it they thought that it had gone (2027-01-01).
    if (stands.means && asked && picksOf(asked, { heard: turn.heard, all: asSaid(turn) }, talk.nameOf(asked.agent))) return undefined
    const isThat = stands.means && asked ? meantOf(asked, turn.heard, talk.nameOf(asked.agent)) : undefined
    if (isThat !== undefined) return [isThat]
    // The reader took "And the flat one?" for a choice, and the model asked back "so is that your pick?" (2026-12-31).
    const of = turn.asked && !isIdea(turn.asked) && !isUntold(turn.asked) && turn.asked.options.length > 1 && !turn.second && !stands.picks && !stands.took ? asksOfOne(turn.asked, turn.whole ?? heard, talk.nameOf(turn.asked.agent)) : undefined
    if (of !== undefined) return [of]
    // Of what Chief took for them it knows itself why (tooks.ts).
    if (!isOfLast(heard) || !before || stands.picks || stands.took) return undefined
    const points = pointsAt(heard), went = last?.sent?.filter((one) => one.ok) ?? []
    // With others still to come, only what was just told of the one before them is pointed at.
    const isMore = talk.queue.length > 0
    if (points === undefined) {
      if (isMore) return undefined
      // "Okay, and why?", behind "A wristband, since nobody has to count heads.", had got why the question was theirs, and the question again (2027-01-01).
      if (asked && !went.length && !turn.put && !(asked.advice && before.includes(asked.advice.said)) && answerAskedWhy(heard, talk.past.filter((one) => Date.parse(one.t) >= (talk.talking?.at ?? 0)))) return 'last'
      // "Why?", behind "Sent to Shop!", had got why an old question of Shop's was still theirs (2026-12-31).
      if (asked && (!went.length || before.includes('?'))) return undefined
      return stands.went && went.length === 1 && went[0]!.decision === undefined && talk.reader.agent(went[0]!.agent) ? 'went' : 'last'
    }
    if (!asked) return isMore ? undefined : 'last'
    // Asked which they mean, they only point again: they hear of each.
    if (stands.means) return asked.options.map((_, i) => i)
    const then = chain?.of === asked.id && asked.options.length === 2 ? chain.option : undefined
    if (then !== undefined && points === 'other') return [1 - then]
    const told = pointedAt(asked, points, { said: before, heard: last?.heard ?? '' }, talk.nameOf(asked.agent), asked.advice), one = typeof told === 'number' ? told : then ?? told
    // "Which tea should it have?" has not said what there is to choose: they hear of each. Behind one question after another the other one is the next of those.
    const isOneOfMany = isMore || talk.past.some((line) => Date.parse(line.t) >= (talk.talking?.at ?? 0) && line.stands?.asks !== undefined && line.stands.asks !== asked.id)
    if (one === undefined && points === 'other' && before.endsWith('?') && asked.yes === undefined && asked.options.length === 2 && !isOneOfMany) return [0, 1]
    // Behind "Shall we take them?" there is no other choice: the other is what else waits.
    return typeof one === 'number' ? [one] : one ?? (isMore || (points === 'other' && before.endsWith('?')) ? undefined : 'last')
  }
  /** "The cloth pouch for the kite kit, to Shop?" */
  /** No plain yes to what cannot be taken back, as a hum that no reader has a word for, or "Yes?": it is asked once more, and a second time of that nothing goes. */
  const askAnew = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    turn.early?.drop()
    if (talk.past.at(-2)?.said === talk.past.at(-1)?.said) return did('that is no plain yes, once more: nothing goes', () => talk.finish(turn, SAID.unsure[talk.tongue], {}))
    return did('that is no plain yes: what was read back is asked once more', () => talk.finish(turn, turn.before, { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(turn.asked && { asks: turn.asked.id }) }))
  }
  const askShort = (turn: Answering, d: Decision, at: number): Promise<unknown> => {
    const option = d.options[at]!, agents = [d.agent]
    // What cannot be taken back is read back whole at once: short first, and whole at their yes, they were asked twice (2027-01-01).
    if (!isIdea(d) && turn.put?.to === undefined && lastingIn(d, at, talk.namesIn(turn.heard)) !== undefined) return talk.askSecond(turn, { key: keyOf(agents, option, d.id), agents, words: option, decision: d.id, option: at })
    const isShort = tongueOf(option) === talk.tongue && bareOption(option).length <= BACK_LETTERS
    return talk.finish(turn, isShort ? (isIdea(d) ? backSaid(option, talk.tongue) : talk.backOf(d, option)) : questionsIn(d.spoken) || d.spoken, { asks: d.id, put: { of: d.id, option: at, how: 'back', ...(turn.put?.to !== undefined && { to: turn.put.to }) } })
  }
  /** "Garden.", "Tell Garden.", "It's for Garden.", to "Who should I tell?": whom they name, with nothing beside it. */
  const onlyFor = (turn: Answering): string | undefined => {
    const heard = asSaid(turn)
    const named = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED), [its] = named
    if (!its || named.length !== 1 || isQuestion(heard) || isShaky(heard, turn.unsure) || /[…,-]\s*$/u.test(heard)) return undefined
    // Whole as it stands: of "Tell garden to" and "Ask garden for it" nobody knows the rest.
    return ONLY_FOR.test(plain(heard).replace(plain(its.heard), '@')) ? its.agent.id : undefined
  }
  /** False: the model answers, and is told what they point at. */
  const pointsBack = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean | undefined> => {
    const points = pointsOf(turn), { asked } = turn
    if (points === undefined) return undefined
    const theirs = points === 'went' ? whyTheirs(turn) : undefined
    if (theirs) return await did('they ask why they wanted that themselves: no agent knows it, and none is asked', () => talk.finish(turn, theirReasonSaid(theirs, talk.tongue)))
    if (points === 'went') { const { agent } = talk.past.at(-1)!.sent!.find((one) => one.ok)!; return await did('they ask why that went: they had asked for it', () => talk.finish(turn, askedForSaid(talk.nameOf(agent), talk.tongue))) }
    if (points === 'which') return await did('it may be either of what Chief has just spoken of: they are asked which, and nothing is chosen by that', () => talk.finish(turn, whichOneSaid(asked!.options, talk.tongue), { asks: asked!.id, means: true, isBack: true }))
    // No card says which two: the model went back to a sign that was settled for the other one (2026-12-31).
    const two = points === 'last' && pointsAt(withJoin(turn)) === 'other' ? twoIn(turn.before) : undefined
    if (two) {
      const said = whichOneSaid(two, talk.tongue), named = [...new Set(mentioned(talk.reader.agents(), `${talk.past.at(-1)?.heard ?? ''}. ${turn.before}`, () => true).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id))]
      ofTwo = { said, talking: talk.talking, two, ...(named.length === 1 && { agent: named[0]! }) }
      return await did('it may be either of the two that Chief has just told: they are asked which', () => talk.finish(turn, said))
    }
    pointed = asked && typeof points === 'object' && points.length === 1 ? { heard: turn.whole ?? turn.heard, talking: talk.talking, of: asked.id, option: points[0]! } : undefined
    Object.assign(turn, { points, acting: false, maybe: false })
    turn.code.push(points === 'last' ? 'they point at what Chief said last: the model is told that, and of no other question' : `they point at ${points.map((one) => `"${asked!.options[one]}"`).join(' and ')}, of which Chief has just spoken: they hear of that, and nothing is chosen`)
    return false
  }
  /** What another agent has got instead of the one that asked: that question is over, and the one that asked is told who does it. What more than one had asked stays for the others. */
  const closeInstead = async (turn: Answering, to: Exchange['instead']): Promise<void> => {
    const d = to && talk.decisions.get(to.of)
    if (!to || !d || !isOpen(d) || d.also?.length) return
    // Where it did not get there, that is kept for when it goes once more.
    if (!turn.sent.some(({ agent, ok, unknown }) => agent === to.agent && ok && !unknown)) { turn.instead = to; return }
    turn.instead = undefined
    const had = new Set(turn.sent), told = await talk.delivery.handedTo(turn, d.id, to.agent), its = turn.sent.filter((one) => !had.has(one))
    // It is no order of theirs: "that one", said next, is the one that does it.
    turn.sent = turn.sent.filter((one) => had.has(one))
    if (told.ok && its.some(({ ok, unknown }) => ok && !unknown)) turn.knows = { sent: its }
    else talk.decisions.close(d.id, 'moved_on', {}, 'they had another agent do it')
  }
  /** Only the name of another, to what was offered for [isFor]. Where it was to settle what another had asked, that one is meant or nobody: its question would stay open beside a new order. */
  const thatOne = ({ heard, whole, stands: { offer } }: Answering, isFor: readonly string[]): ReturnType<typeof onlyOther> => {
    const named = offer && offer.decision === undefined ? onlyOther(whole ?? heard, talk.reader.agents(), isFor) : undefined
    if (!named || !offer?.instead) return named
    return talk.decisions.get(offer.instead)?.agent === named.agents[0] ? { ...named, isPlain: true } : undefined
  }
  /** Their yes to what was asked or offered for one agent, with the name of another behind it (yesForOther), or that name alone (onlyOther). */
  const forAnother = (turn: Answering): ReturnType<typeof yesForOther> => {
    const { heard, stands, asked } = turn
    const isFor = stands.crowd?.agents ?? (stands.offer ? turn.second?.agents ?? [stands.offer.agent] : turn.second?.agents ?? (turn.put?.how === 'back' && asked ? [turn.put.to ?? asked.agent, ...asked.also?.map(({ agent }) => agent) ?? []] : undefined))
    return isFor && !turn.isWhose && !isShaky(heard, turn.unsure) ? yesForOther((turn.rest || agrees_(heard)) && turn.whole || heard, talk.reader.agents(), isFor, agrees_) ?? thatOne(turn, isFor) : undefined
  }
  /** "Which ones should stay?", and "not all of them", which has it asked: only what they name goes into the order, and that is read back (someStay.ts). "All of them." is a no, and goes on as one. */
  const asksWhich = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> | undefined => {
    const { asked, heard, second, stands: { offer, crowd } } = turn, isToWhich = asksWhatStays(turn.before) && !(asked && asksWhatStays(asked.spoken))
    const isAsked = asked !== undefined && !isIdea(asked) && asked.yes !== undefined && !putsOwn(turn.stands) && isAt(turn, asked) === 'said' && lastingIn(asked, asked.yes, talk.namesIn(heard)) !== undefined
    if (!(isToWhich || second || isAsked) || turn.forRoom || turn.isWhose || turn.mayBeCall || turn.also || turn.rest !== undefined || isShaky(heard, turn.unsure) || (asked && isIdea(asked))) return undefined
    const all = turn.whole ?? heard, decision = offer ? offer.decision : crowd ? undefined : asked?.id, agents = second?.agents ?? crowd?.agents ?? (offer ? [offer.agent] : asked ? [asked.agent] : [])
    const order = (crowd?.message ?? offer?.words)?.replace(/[.!…]+$/u, '') ?? asked?.options[(isToWhich ? undefined : turn.put?.option) ?? asked.yes ?? -1]
    if (order === undefined || !agents.length) return undefined
    // "Giữ lại cái nào?" has the words of an option, and puts none.
    if (isToWhich) turn.put = undefined
    const of = asked && decision !== undefined ? matterOf(asked) : order, lead = namedOnly(order, of).words, some = withLimit(lead, lowered(behindAnswer(all).trim().replace(/[\s.!…]+$/u, '')))
    const back = (words: string): Promise<void> => talk.askSecond(turn, { key: keyOf(agents, words, decision), agents, words, ...(decision !== undefined && { decision }), ...(offer?.instead !== undefined && { instead: offer.instead }) })
    if (namedOnly(some, of).words === lead && !isQuestion(all)) return did('some of it is to stay, and nobody said which: they are asked', () => back(some))
    if (!isToWhich) return undefined
    const kept = namesAnother(talk, all, agents) ? undefined : keptOf(all, of, talk.tongue)
    if (kept !== undefined) return did('they name what stays: it is read back with that', () => back(withLimit(lead, kept)))
    if (keepsNone(all) || (wantsAll(all) && !keepsAll(all) && /(?:^| )(?:all|every(?:thing)?|hết|cả|tất cả)(?= |$)/u.test(plain(all)))) return did('nothing of it is to stay: it is read back whole', () => back(lead))
    // "Delete them." says no more than a yes.
    if ((isYesOrNo(all) && !isNo(all)) || (!isNo(all) && !isQuestion(all) && !keepsAll(all) && within(behindAnswer(all), of) && staysOf(all, of) === undefined)) return did('a yes says not which ones stay: they are asked once more', () => talk.finish(turn, sentences(turn.before).at(-1)!, { ...(offer && { offer }), ...(crowd && { crowd }), ...(asked && { asks: asked.id }) }))
    if (keepsAll(all)) { turn.code.push('all of it is to stay: that is a no'); Object.assign(turn, { ...(asked && { stands: { asks: asked.id } }), whole: undefined, heard: talk.tongue === 'vi' ? 'Không.' : 'No.' }); return byCode(turn) }
    return undefined
  }
  /** "Yes, and keep quiet for an hour.", to a read-back: their answer, and the quiet behind it. It had been no sure yes, for the words about the quiet, and those were read back as a limit of the act (2027-01-02).
   *  quiet.ts leaves a bare "be quiet" beside anything else, as it may be of that: behind a plain yes or no it is Chief's. */
  const quietToo = (turn: Answering): QuietWish | undefined => {
    const { asked, second } = turn, said = turn.whole ?? turn.heard
    if (!second || turn.forRoom || turn.hush !== undefined || turn.quietAfter !== undefined || turn.isLast || (asked && optionOf(asked.options, turn.heard) !== undefined)) return undefined
    const wish = wishOf(turn, said, talk.now(), `${turn.before} ${asked ? `${asked.question} ${asked.options.join(' ')}` : ''}`), bare = wish ? undefined : quietBehind(said, asked ? matterOf(asked) : '')
    if (wish && !wish.rest) return undefined
    if (wish) return isYesOrNo(wish.rest) || (isLedByAnswer(wish.rest) && !wish.isThere && !isQuestion(wish.rest)) ? wish : undefined
    return bare && isYesOrNo(bare) ? { until: talk.now() + TABLE_MS, rest: bare } : undefined
  }
  const bare = (text: string): string => plain(text.replace(/\[\w+\] ?/gu, ''))
  /** The two that Chief named, where what they answer is to just that. */
  const twoNamed = (turn: Answering): typeof ofTwo => (ofTwo && ofTwo.talking === talk.talking && bare(ofTwo.said) === bare(turn.before) ? ofTwo : undefined)
  const byCode = async (turn: Answering): Promise<boolean> => {
    // "Actually, you can talk.": the quiet that was to come is off, and what was asked first still is.
    const talks = talk.quietNext === undefined || turn.forRoom ? undefined : withoutQuiet(turn.whole ?? turn.heard, turn.before)
    if (talks !== undefined) {
      turn.code.push('they want no quiet after all')
      talk.quietNext = undefined
      if (!talks) { await talk.finish(turn, turn.before, turn.stands); return true }
      Object.assign(turn, { whole: undefined, heard: talks }, talk.looksLike(talks, turn.asked, undefined), { forRoom: undefined })
    }
    // "Keep quiet for two hours.", and no more, to a read-back: that "keep" was taken for a part that is to stay.
    const onlyQuiet = !turn.second || turn.forRoom || turn.hush !== undefined || wantsQuiet(turn.whole ?? turn.heard) ? undefined : wishOf(turn, turn.whole ?? turn.heard, talk.now(), turn.before)
    if (onlyQuiet && !onlyQuiet.rest) {
      turn.code.push('they want quiet: what was read back is not done')
      Object.assign(turn, { hush: onlyQuiet.until, isOwed: true })
      talk.hushed = { until: onlyQuiet.until }
      await talk.finish(turn, '')
      return true
    }
    const too = quietToo(turn)
    if (too) {
      turn.code.push('they want quiet too: that begins behind this')
      const { offer, put } = turn.stands, of = offer?.instead ?? offer?.decision ?? put?.of
      talk.quietNext = { until: too.until, ...(of !== undefined && { of }) }
      Object.assign(turn, { whole: undefined, heard: too.rest }, talk.looksLike(too.rest, turn.asked, undefined), { forRoom: undefined })
    }
    // Told that something did not arrive, and asked nothing: "okay" is no order to send it again, and "try again" is. So is a plain yes where nobody knows whether it did.
    const isYesToUnknown = isYes(turn.heard) && SAYS_YES.test(plain(turn.heard)) && !endsAsking(turn.heard) && !isShaky(turn.heard, turn.unsure) && saysUnknown(turn.before)
    if (turn.stands.again && !questionsIn(turn.before) && !isYesToUnknown && !isRetry(turn.heard) && !isNoRetry(turn.heard)) turn.stands = { ...turn.stands, again: undefined }
    // The next order of that breath comes right behind what they say to the first, a yes or a no.
    const wentLate = talk.past.at(-1)?.sent ?? [], [nextOne, ...afterIt] = (turn.second?.next ?? []).filter((one) => lastingOf(one.words) !== undefined || !wentLate.some(({ agent }) => one.agents.includes(agent)))
    if (nextOne && !turn.also && (isYesOrNo(turn.heard) || agrees_(turn.heard))) {
      const { text, stands } = talk.secondOf({ ...turn, second: undefined, put: undefined, asked: undefined, stands: {} }, { key: keyOf(nextOne.agents, nextOne.words), ...nextOne })
      if (stands.second && afterIt.length) stands.second.next = afterIt
      turn.also = { text, stands, again: [], isNext: true }
    }
    // "Tell Garden twenty menus, not twelve.", to "Shall I tell Garden: wash nine towels?", was read as an answer in their own words, and the towels went (2027-01-02). It goes by itself, and the other is asked again behind it.
    const open = turn.stands.offer?.words ?? turn.stands.crowd?.message ?? (turn.second ? turn.before : undefined)
    if (open !== undefined) turn.open = { agents: turn.stands.offer ? [turn.stands.offer.agent] : turn.stands.crowd?.agents ?? turn.second?.agents ?? [], words: open }
    const own = open === undefined || turn.forRoom || turn.isWhose || turn.mayBeCall ? undefined : newOrderIn(talk.reader.agents(), turn.whole ?? turn.heard, `${open} ${turn.before}`, turn.open!.agents)
    if (!own && open !== undefined && !twoNamed(turn) && !(turn.isGuess || turn.isWhose || turn.spoken || (turn.forRoom && !turn.isDoubt)) && await talk.putsOther(turn)?.goes('')) return true
    if (own?.isLimit) {
      const agents = own.to, words = withLimit(turn.stands.offer?.words ?? open!, own.words.replace(/^\p{Lu}(?=\p{Ll})/u, (one) => one.toLowerCase())), second = { key: keyOf(agents, words), agents, words }
      turn.early?.drop()
      turn.code.push('told to the one that is to delete, and of what it deletes: both are one order, and read back as one')
      await talk.askSecond(turn, second)
      return true
    }
    if (own) {
      const { offer, crowd, again, ...stands } = turn.stands
      turn.code.push(`an order of its own, and no answer to what was asked: ${own.isInstead ? 'that is off' : 'that is asked again behind it'}`)
      if (!own.isInstead && !offer?.isChiefs) turn.also = { text: questionsIn(turn.before) || turn.before, stands: { ...turn.stands, ...(turn.second && { second: turn.second }), ...(turn.put && { put: turn.put }) }, again: [], isNext: true }
      Object.assign(turn, { newOrder: { ...own, open: `${open} ${turn.before}` }, second: undefined, put: undefined, isBack: undefined, earlier: undefined, before: '', stands })
    }
    // "Yes, but not before six.", "Only the map.", to what two are asked for, each its own: which of the two it changes the model tells, and that is read back anew. It had been put to the last of them.
    const { crowd: own_ } = turn.stands
    if (own_ && !wantsItReadBack(turn.whole ?? turn.heard) && !isYesOrNo(turn.heard) && !agrees_(turn.heard) && !turn.only && !isQuestion(turn.heard) && splitFor(talk.reader.agents(), own_.message, own_.agents)) {
      const some = isShaky(turn.heard, turn.unsure) ? undefined : someOf(talk.reader.agents(), own_.message, own_.agents, turn.whole ?? turn.heard)
      if (some) {
        turn.early?.drop()
        const all = some.each.map((one) => ({ ...one, words: one.message })), agents = all.flatMap((one) => one.agents), words = all.length > 1 ? joined(talk.reader.agents(), all, talk.nameOf)! : all[0]!.words, second = { key: keyOf(agents, words), agents, words }
        // It was read back to them with its name, and their yes is to that part of it alone.
        if (!some.isSaid) {
          Object.assign(turn, { second: undefined, stands: { ...turn.stands, crowd: undefined } })
          turn.code.push('one of them is left out, and no yes is said to the rest: that is asked by itself')
          await talk.askSecond(turn, second)
          return true
        }
        turn.code.push('a yes to a part of what was read back: that goes, and nothing of the rest')
        const { crowd: _, ...stands } = turn.stands, yes = talk.tongue === 'vi' ? 'Ừ.' : 'Yes.'
        Object.assign(turn, { whole: undefined, heard: yes, second: { ...turn.second, key: second.key, agents }, stands: { ...stands, ...(agents.length > 1 ? { crowd: { agents, message: words, words } } : { offer: { agent: agents[0]!, words } }) } }, talk.looksLike(yes, turn.asked, undefined))
        return await byCode(turn)
      }
      const { agents, message } = own_, limit = isShaky(turn.heard, turn.unsure) || afterYes(turn.heard) === turn.heard ? undefined : limitOf(turn.heard), words = limit === undefined ? undefined : limitEach(talk.reader.agents(), message, agents, limit, talk.nameOf)
      Object.assign(turn, { second: undefined, stands: { ...turn.stands, crowd: undefined } })
      if (words !== undefined) {
        turn.early?.drop()
        turn.code.push('what limits their yes: each that it is for has it in its order, and all of it is read back')
        await talk.askSecond(turn, { key: keyOf(agents, words), agents, words })
        return true
      }
      turn.code.push('each has an order of its own there, and this is more than a yes or a no: nothing goes by code')
      turn.mustHave = limit
    }
    if (turn.second) turn.heard = yesWithMore(turn.heard, turn.before) ?? turn.heard
    if (turn.second && sendsIt(turn.heard) && !isShaky(turn.heard, turn.unsure)) Object.assign(turn, { whole: undefined, heard: talk.tongue === 'vi' ? 'Ừ.' : 'Yes.' })
    const justAsked = (): string => { const last = talk.past.findLast((line) => line.heard !== ''); return last && Date.parse(last.t) >= (talk.talking?.at ?? 0) ? questionsIn(bareWords(last.heard)) : '' }
    // To "Should I tell Docs to add a gold edge?", where they had only asked about one, that is no order to add it: it is asked (2027-01-01).
    if (turn.stands.offer && turn.stands.offer.agent === turn.asked?.agent && !turn.stands.offer.words.trimEnd().endsWith('?') && asksThem(turn.whole ?? turn.heard) && justAsked()) turn.stands = { ...turn.stands, offer: undefined }
    // "Ask them.", to "Shall I ask Docs?": with two spoken of it was taken for an order to both, and "ask them" went to Docs.
    if (turn.stands.offer && !turn.second && asksThem(turn.heard) && !isShaky(turn.heard, turn.unsure)) Object.assign(turn, { whole: undefined, heard: talk.tongue === 'vi' ? 'Ừ.' : 'Yes.' })
    const itsWords = goesOf(turn)
    // "Yes, Docs.", to what was read back for Shop instead of Docs, with Docs in it: it had been a yes for Shop.
    if (itsWords && !isShaky(turn.heard, turn.unsure) && !(turn.stands.offer?.instead && forAnother(turn)) && yesInItsWords(turn.heard, itsWords, turn.second!.agents.map(talk.nameOf))) Object.assign(turn, { whole: undefined, heard: talk.tongue === 'vi' ? 'Ừ.' : 'Yes.' })
    const agreed = turn.second && yesFirst(turn.heard, turn.stands.crowd?.message ?? turn.stands.offer?.words ?? '', talk.tongue)
    if (agreed) Object.assign(turn, { whole: turn.whole ?? turn.heard, heard: agreed })
    const { asked, heard } = turn
    const previous = pending
    pending = undefined
    const did = async (line: string, doing: () => Promise<unknown>): Promise<true> => {
      turn.early?.drop()
      turn.code.push(line)
      talk.trace({ id: turn.step, code: [...turn.code, turn.early ? 'what the model had begun to write is left' : 'no model was asked'] })
      await doing()
      return true
    }
    // "Which one, Garden or Shop?" "Yes." had answered what Docs had asked before that, or went to both.
    if (turn.stands.which && isYesOrNo(heard)) return isNo(heard) ? did('a no to which one that is: none, and nothing is sent', () => talk.finish(turn, SAID.okay[talk.tongue], asked && { asks: asked.id })) : did('a yes says not which one that is: they are asked once more', () => talk.finish(turn, turn.before, { which: true }))
    // Nothing is waited for where it is neither: what they said yes to may go in that moment.
    const which = asksWhich(turn, did)
    if (which) return await which
    // "Tell them the second one.", with Shop just spoken of and a question of Docs' before them: that had been taken for the answer to Docs. Shop's is put, and an answer to that goes.
    const them = answersThem(heard) && !turn.second ? justOf(talk.reader.agents(), { heard: 'ask them', before: turn.before, talk: turn.talk ?? [] }) : undefined
    const theirs_ = them !== undefined && (asked?.agent !== them || !talk.put.has(asked.id)) ? talk.decisions.open().find((d) => !isIdea(d) && d.agent === them) : undefined
    if (theirs_) { turn.spoken = true; return did('an answer to the one just spoken of, whose question was not put to them yet: it is', () => talk.bring([theirs_], '', { turn, answers: turn.id, from: turn.step, heard })) }
    /** Their answer goes nowhere: what they were asked is over, or is no longer what they heard. */
    const isOver = (over: 'elsewhere' | 'changed'): Promise<true> => did(over === 'elsewhere' ? 'they have answered it at another computer: nothing is sent' : 'one of the agents that asked it together has changed: nothing is sent, and what still waits is asked anew', () => talk.finish(turn, SAID[over][talk.tongue]))
    // "Delete all 12, right?", "Only the two oldest.": that takes the place of it, and was hung onto it, "delete all 12, only the two oldest". So behind "all 12, or only the two oldest?" itself: it is that way, and no limit to the first (2027-01-01).
    const waysOf = turn.forRoom || turn.isWhose || turn.mayBeCall || isShaky(turn.heard, turn.unsure) ? undefined : turn.asked ?? (turn.second && turn.stands.offer?.decision !== undefined ? talk.decisions.get(turn.stands.offer.decision) : undefined)
    const wayOf = waysOf && !isIdea(waysOf) && isOpen(waysOf) ? otherWay(waysOf, asSaid(turn), turn.before, talk.nameOf(waysOf.agent)) : undefined
    if (wayOf !== undefined) {
      turn.early?.drop()
      const was = { heard: turn.heard, whole: turn.whole, second: turn.second, put: turn.put, asked: turn.asked, table: turn.table, isOf: turn.isOf, read: turn.read }, way = waysOf!.options[wayOf]!
      Object.assign(turn, { second: undefined, put: undefined, asked: waysOf, table: waysOf!.id, isOf: waysOf!.id, whole: turn.whole ?? turn.heard, heard: way, read: { of: way, is: wayOf, isSure: true } })
      const given = await talk.delivery.choose(turn, wayOf)
      if (turn.asking) { turn.code.push('they name one of the ways themselves: it takes the place of any other, and is read back'); await turn.asking; return true }
      if (given.ok) return did('they name one of the ways themselves: it goes', () => talk.finish(turn, ''))
      if (given.over) return isOver(given.over)
      Object.assign(turn, was)
    }
    // The model tells whose that is, and code sends nothing for it.
    if (turn.mayBeCall) return false
    if (turn.second && asksBack(turn.whole ?? turn.heard)) return await askAnew(turn, did)
    if (!turn.isCall && !turn.isRooms) {
      // Before any reader, and before what stands behind their yes is taken apart: "Yes, but Garden has to see them first." too.
      // Read as "later", it was put off for an hour, nobody was told to look, and two yeses behind that met silence (2027-01-01).
      const looks_ = !putsOwn(turn.stands) && turn.asked && !isIdea(turn.asked) && !turn.forRoom && !turn.isWhose && !turn.signal.aborted ? looksFirst(turn.whole ?? turn.heard, othersThan(talk.reader.agents(), turn.asked), turn.asked.spoken) : undefined
      if (looks_ && turn.asked && ((await talk.oddsOf(turn)) ?? 0) >= 0) {
        const its = turn.asked, words = lookAt(questionsIn(its.spoken) || its.question)
        if (!words) return did('another one is to look at it first, and the question does not say at what: they hear that it is open', () => talk.finish(turn, heardOpenSaid(its.spoken, false, talk.tongue), { asks: its.id }))
        return did('another one is to look at it first: they are asked whether it is told to, and the question waits', async () => {
          await talk.askSecond(turn, { key: keyOf([looks_], words), agents: [looks_], words })
          if (talk.before) talk.before = { ...talk.before, looks: its.id }
        })
      }
      // What cannot be taken back was read back for more of them than they say yes for: it is read back for these. With the bare names of these it goes to them, and the others wait.
      if (turn.only && turn.second && isYesOrNo(heard)) {
        const { put, offer, crowd } = turn.stands, { only: agents, second, others } = turn, decision = offer ? offer.decision : crowd ? undefined : asked?.id, words = offer?.words ?? crowd?.message ?? heard
        const option = put?.option, what = option === undefined ? words : asked?.options[option] ?? words
        if (!others) {
          turn.code.push('their yes is for fewer of them than it was read back for: nothing goes')
          await talk.askSecond(turn, { key: keyOf(agents, what, decision), agents, words, ...(decision !== undefined && { decision }), ...(option !== undefined && { option }), ...(put?.to !== undefined && { to: put.to }) })
          return true
        }
        if (second.key !== keyOf(agents, what, decision)) {
          turn.second = { ...second, key: keyOf(agents, what, decision) }
          turn.code.push('they named these alone: it goes to them, and the others wait')
          const isDone = await byCode(turn)
          // A question of theirs stays open by itself. An order stands before them for the others, as it was read back.
          if (decision === undefined && talk.before && turn.sent.some(({ ok }) => ok)) {
            const who = (ids: string[]): string => namesSaid(ids.map(talk.nameOf), talk.tongue), { ids, all } = others, [one, ...more] = ids
            talk.before = { ...talk.before, text: turn.before.replace(who(all), who(ids)), ...(more.length ? { crowd: { agents: ids, message: words, words } } : { offer: { agent: one!, words } }), second: { ...second, key: keyOf(ids, words), agents: ids, isRest: true } }
          }
          return isDone
        }
      }
      // Chief had just said that these still wait, and asked nothing: a bare yes may be to that. It is read back for them, and goes with the next one.
      if (turn.second?.isRest && !turn.isByName && isYes(yesOrNoIn(heard) ?? '')) {
        const { offer, crowd } = turn.stands
        turn.code.push('a bare yes, as Chief had said who still waits: it is read back for these first')
        await talk.askSecond(turn, { key: turn.second.key, agents: turn.second.agents, words: offer?.words ?? crowd?.message ?? heard })
        return true
      }
      // "Docs in iTerm needs you. Open it to answer.": a yes to that is to the opening, and there is nothing of it to choose or to send from here.
      if (asked?.isAtKeyboard && !isIdea(asked) && asked.options.length < 2 && !turn.second && !turn.put && !putsOwn(turn.stands) && isYesOrNo(heard) && isYes(yesOrNoIn(heard) ?? heard)) {
        const { app } = talk.reader.agent(asked.agent) ?? {}
        return did('a yes to what is answered in its app: nothing is sent', () => talk.finish(turn, app ? isThereSaid(app, talk.tongue) : SAID.okay[talk.tongue]))
      }
      // "Read it as written.": to who hears it in their own language, that is its agent's (inTheirs.ts). No reader is asked: one took it for a wish of theirs beside a yes.
      const { asked: put } = turn
      if (put && asksAsWritten(turn.heard)) return did('they ask for it as its agent wrote it', () => talk.finish(turn, talk.asWritten(put).spoken, { asks: put.id }))
      // "Yes, are they backed up?", to what cannot be taken back, had deleted it, or went to its agent as their answer (2027-01-01). It is a question first, before any reader takes all of it for their answer: that is heard by itself, and the order is read back without it behind the answer.
      const isItsOwn = asked !== undefined && !turn.second && !isIdea(asked) && !putsOwn(turn.stands) && !turn.isBack && isAt(turn, asked) === 'said'
      // "Yes, and could you ask Garden how far it is?" is an order beside it.
      const asksAnother = (one: string): boolean => /^(?:(?:and|then|also) )*(?:could|can|would|will) you (?:please |also )?(?:ask|tell|have|get|let|remind) /u.test(plain(one)) && namesAnother(talk, one, asked ? [asked.agent] : [])
      // "Yes, and tell Garden to stop." is an order for Garden beside the yes. Where what cannot be taken back has not been read back yet, or only a comma stands behind the yes, that goes first, and the other is asked once more behind it: one of the two was lost (2027-01-01).
      const its = turn.second?.agents ?? turn.stands.crowd?.agents ?? (turn.stands.offer ? [turn.stands.offer.agent] : isItsOwn ? [asked!.agent] : []), isHeld = isItsOwn && lastingIn(asked!, asked!.yes) !== undefined && [limitsByOther, hangsOn].some((is) => is(behindAnswer(heard), othersThan(talk.reader.agents(), asked!), matterOf(asked!))), both_ = its.length && !isHeld && !turn.also && turn.rest === undefined && !turn.isWhose && !turn.forRoom && !forAnother(turn)?.isPlain && !takenBack(heard, asked, turn.before) ? yesAnd(heard, talk.reader.agents(), its, isItsOwn ? `${asked!.spoken} ${asked!.options.join(' ')}` : questionsIn(turn.before) || turn.before) : undefined
      // [isHeld]: "Sure, but Garden should have a copy first." orders Garden nothing: their yes hangs on it.
      // "Yes, but Lamp should keep the Christmas ones." limits the yes: taken for Lamp's order, the bare delete was asked once more, and went (2027-01-01).
      const both = both_ && isItsOwn && both_.orders.length > 0 && both_.orders.every((one) => saysKept(one, othersThan(talk.reader.agents(), asked!), matterOf(asked!))) ? undefined : both_
      // "When you're done, tell Garden to fix the footer." asks nothing, whatever it begins with.
      const isAsked = !both || heard.includes('?') || both.besides.some(isQuestion)
      const behindYes = (turn.second || isItsOwn) && !turn.also && turn.rest === undefined && !turn.isWhose && !turn.forRoom && !takenBack(heard, asked, turn.before) && !asksAnother(afterYes(heard)) && isAsked ? questionBehind(heard, turn.before) : undefined
      // "No, not all of them. Let Lamp print the map.": Lamp's order goes, and what was asked comes once more with what stays in it.
      const stays = !both && !behindYes && (turn.second || isItsOwn) && asked && !isIdea(asked) && !turn.also && turn.rest === undefined && !turn.isWhose && !turn.forRoom ? limitThen(heard, othersThan(talk.reader.agents(), asked), asked, talk.tongue) : undefined
      const two = behindYes ? undefined : both ?? (stays && { then: stays.then, isDoubted: true, isLoose: true, besides: [], ahead: [], orders: [stays.then], isOver: true })
      const was = `${asked?.spoken ?? turn.before} ${asked?.options.join(' ') ?? ''}`
      const putsOff = behindYes !== undefined && (asksLater(behindYes) || laterAt(behindYes, talk.now(), LATER_MS) !== undefined || remindsAbout(behindYes) !== undefined || (whenIn(behindYes, talk.now()) !== undefined && !BEGINS_ASKING.test(plain(behindYes))))
      const lasts = (option: number | undefined): option is number => option !== undefined && lastingIn(asked!, option, talk.namesIn(heard)) !== undefined
      const isForGood = turn.second !== undefined || (isItsOwn && asked!.options.some((_, at) => lasts(at))) || lastingOf(turn.stands.offer?.words ?? turn.stands.crowd?.message ?? '') !== undefined
      const ahead_ = isForGood && !turn.also && turn.rest === undefined && !turn.isWhose && !turn.forRoom ? aheadOfYes(turn.whole ?? heard, `${was} ${turn.before} ${its.map(talk.nameOf).join(' ')}`) : undefined, before_ = ahead_?.isNo ? undefined : ahead_
      if (before_ && !before_.isOther) return did('a yes that does not begin what they said, to what cannot be taken back: they are asked that once more, and nothing goes', () => talk.finish(turn, questionsIn(turn.before) || turn.before, { ...turn.stands, second: turn.second, ...(turn.put && { put: turn.put }), ...(asked && { asks: asked.id }) }))
      const isQuestionFirst = before_ !== undefined || (behindYes !== undefined && !putsOff && (turn.second || asked!.options.some((_, at) => lasts(at)))), first = before_ ? before_.ahead : isQuestionFirst ? behindYes : two && (two.isDoubted || isQuestion(heard) || two.besides.some((one) => takesYesBack(one, was, namesSaid(its.map(talk.nameOf), talk.tongue)) || (!isLimit(one) && (two.ahead.includes(one) || isOfTheYes(one, { before: was, isOver: two.isOver, isOthers: (it) => isToOther(it, talk.reader.agents(), its) })))) || (turn.second || lastingOf(turn.stands.offer?.words ?? turn.stands.crowd?.message ?? '') !== undefined ? two.isLoose : isItsOwn && lasts(asked!.yes))) ? two.then : undefined
      if (first) {
        const { second, put } = turn, { offer, crowd } = turn.stands, option = asked?.yes
        turn.code.push(before_ ? 'a yes behind other words, to what cannot be taken back: those are heard first, and nothing goes' : isQuestionFirst ? 'a yes with a question behind it: that is a question first, and nothing goes' : 'a yes with an order for another behind it: that goes, and what the yes was to is asked once more')
        turn.whole ??= heard
        const also = second || offer || crowd ? { text: questionsIn(turn.before) || turn.before, stands: { ...(offer && { offer }), ...(crowd && { crowd }), ...(second && { second }), ...(put && { put }), ...(asked && { asks: asked.id }) } }
          : lasts(option) ? talk.secondOf(turn, { key: keyOf([asked!.agent], asked!.options[option]!, asked!.id), agents: [asked!.agent], words: asked!.options[option]!, decision: asked!.id, option }) : isQuestionFirst ? undefined : { text: questionsIn(asked!.spoken) || asked!.spoken, stands: { asks: asked!.id } }
        // What they said beside the order is of the one or of the other: what did not go with the order is said with what is asked once more, as that had gone whole with the next yes.
        const agents = second?.agents ?? crowd?.agents ?? [offer?.agent ?? asked!.agent], lead = (crowd?.message ?? offer?.words)?.replace(/[.!…]+$/u, '') ?? asked?.options[put?.option ?? option ?? -1] ?? '', decision = offer ? offer.decision : crowd ? undefined : asked?.id
        const besides = isQuestionFirst || !also || !lead ? undefined : { said: two!.besides, isOver: two!.isOver, before: `${lead} ${also.text}`, to: namesSaid(agents.map(talk.nameOf), talk.tongue), with: (limit: string) => { const words = withLimit(lead, limit); return talk.secondOf({ ...turn, asked, stands: {} }, { key: keyOf(agents, words, decision), agents, words, ...(decision !== undefined && { decision }) }) } }
        // Behind "tell Garden to stop" nothing more is Garden's: read with "only the ones from May", it was asked about whom that is, again and again, and nothing went (2027-01-01).
        const order = !isQuestionFirst && two!.isOver ? [...two!.orders, ...two!.besides.filter((one) => isMoreOfIt(one) || isToOther(one, talk.reader.agents(), its))].join(' ') : first
        // What they had ordered before is no part of an order for another: it was doubted whom they mean.
        Object.assign(turn, { heard: order.replace(/^\p{Ll}/u, (one) => one.toUpperCase()), ...(!isQuestionFirst && { earlier: undefined }), second: undefined, put: undefined, isBack: undefined, stands: onlyCameFor(turn.stands), ...(stays && { orderToOne: stays.order }), ...(also && { also: { ...also, again: [], ...(besides && (stays ? besides.with(lowered(stays.limit)) : { besides })) }}) })
        // No reader of answers or of what waits has it: "How many are there?" is of what they were asked.
        return false
      }
      // What they said of a part before stands with the question. Their yes to a sentence of the model's own settles that part, and sends nothing: code reads the whole back once, and the yes to that does.
      const d_ = asked && !isIdea(asked) && asked.yes !== undefined && !turn.second && !turn.put && !putsOwn(turn.stands) && !turn.stands.later && !turn.stands.rest && !turn.forRoom && !turn.isWhose && !turn.also && turn.rest === undefined && isPlainYes(heard) && !isShaky(heard, turn.unsure) && turn.before.includes('?') && !leavesAll(asked, turn.before) && !goesOrStays(questionsIn(turn.before), asked) ? asked : undefined, part = d_ && talk.stoodFor(d_)
      if (d_ && part !== undefined && speaksOf(d_, part, turn.before)) {
        const words = withLimit(d_.options[d_.yes!]!, lowered(part))
        return did('a yes, and what they had said of a part stands with it: it is read back with that', () => talk.askSecond(turn, { key: keyOf([d_.agent], words, d_.id), agents: [d_.agent], words, decision: d_.id }))
      }
      // "Delete them, but let Lamp keep the wedding.": the option in its own words, and a part that stays. Lamp's name in it had the bare question put to them again (2027-01-01).
      const sparedBehind = (said: string): string | undefined => { const behind = isItsOwn && asked!.yes !== undefined ? behindOrder(asked!.options[asked!.yes]!, said) : undefined; return behind !== undefined && staysOf(behind, matterOf(asked!)) === 'part' ? behind : undefined }
      const isLastingYes = turn.second !== undefined || (isItsOwn && !turn.put && lasts(asked!.yes))
      const limit = isLastingYes && !behindYes && !turn.also && turn.rest === undefined && !turn.isWhose && !turn.forRoom && !takenBack(heard, asked, turn.before) ? limitNaming(heard, talk.reader.agents(), its) ?? (both_ && !both ? limitOf(heard) : undefined) ?? sparedBehind(heard) ?? notIn(heard, turn) : undefined
      // "Okay, the one of Docs." to a question of its own may choose, and limits nothing.
      if (limit !== undefined && (turn.second || !/^(?:the ones?|cái|mấy cái) (?:of|from|của) \S+$/u.test(plain(limit)))) {
        const { offer, crowd } = turn.stands, agents = turn.second?.agents ?? [asked!.agent], lead = (crowd?.message ?? offer?.words)?.replace(/[.!…]+$/u, '') ?? asked?.options[turn.put?.option ?? asked.yes ?? -1], decision = offer ? offer.decision : crowd ? undefined : asked?.id
        if (lead) return did('what limits their yes: it is read back with that', () => { const words = withLimit(lead, lowered(limit)); return talk.askSecond(turn, { key: keyOf(agents, words, decision), agents, words, ...(decision !== undefined && { decision }) }) })
      }
      const time = turn.forRoom || turn.isWhose ? undefined : ofDeadline(turn)
      if (time) return did("they ask how long they have, or who moved that: the time is its agent's, and nothing is put off", () => talk.finish(turn, time.said, turn.asked?.id === time.d.id ? { asks: time.d.id } : {}))
      // Nothing is waited for where neither is asked: what they said yes to may go in that moment, and they are to hear that it changed.
      // Read as an answer it had put off the one before them, and not the one they named.
      if (!turn.forRoom && !turn.isWhose && !turn.isGuess && !isShaky(turn.heard, turn.unsure) && remindsAbout(turn.heard) !== undefined && await remindedOf(turn, did)) return true
      // What cannot be taken back goes only at a yes right behind the whole of it. And with nothing read back, "send it" does not say which.
      if (turn.isRecalled && turn.second) return did('what was read back still waits, and they want it to go: it cannot be taken back, so it is asked once more', () => talk.finish(turn, turn.before, { ...turn.stands, isAgain: true }))
      if (asked && !turn.forRoom && !turn.isWhose && !turn.isRecalled && !turn.second && !turn.put && !putsOwn(turn.stands) && !isIdea(asked) && sendsOff(turn.whole ?? turn.heard) && !speaksOfSending(asked)) return did('they want it to go, and have not said which: they are asked', () => talk.askOptions(turn, asked, true))
      const placed = turn.forRoom || turn.isWhose ? undefined : await placedIn(turn, did, isOver)
      if (placed) return true
      if (turn.ofPick && !turn.forRoom && !turn.isWhose && asksWhatOther(turn.whole ?? turn.heard)) return did('they ask what the other one was, of the two they have just picked from', () => talk.finish(turn, otherSaid(turn.ofPick!, talk.tongue)))
      // What they name to "do you mean this one, or that one?" is their pick, and never passed over: what nobody can send is asked about.
      const ofThese = turn.forRoom || turn.isWhose ? undefined : twoNamed(turn)
      // "No, the other one.", "Not the marigolds, the sweet peas.", to the one offered.
      const corrected = ofThese?.option === undefined ? '' : asSaid(turn).replace(/^\s*(?:no|not|không|thôi)(?= |[,.])[^,.]*[,.]\s*/iu, ''), isTheOther = /^(?:(?:the|i mean(?:t)? the|take the|cái|con|loại) )?(?:other(?: one)?|kia|còn lại)(?: (?:please|then|cơ|nhé|đi))*$/u.test(plain(corrected))
      const pickedOf = ofThese && (isTheOther ? { option: 1 - ofThese.option! } : picksOf({ options: ofThese.two }, { heard: turn.heard, all: asSaid(turn) }, '') ?? (corrected && corrected !== asSaid(turn) ? picksOf({ options: ofThese.two }, { heard: corrected, all: corrected }, '') : undefined))
      const forIts = ofThese?.option !== undefined && ofThese.agent === undefined ? onlyFor(turn) : undefined
      if (ofThese && forIts) {
        const { words } = pickedSaid(ofThese.two[ofThese.option!]!, undefined, talk.tongue)
        ofTwo = undefined; turn.earlier = words; turn.isOffered = true
        const given = await talk.delivery.tell(turn, { agents: [forIts], isById: true, message: words, words: turn.heard })
        if (turn.asking) { await turn.asking; return true }
        if (given.ok) return sentThen(turn, 'they say whom the one they picked is for: it goes there', undefined, did)
        turn.isOffered = undefined
      }
      if (ofThese && pickedOf && pickedOf.option !== ofThese.option) {
        const { agent } = ofThese, { text, words } = pickedSaid(ofThese.two[pickedOf.option]!, agent && talk.nameOf(agent), talk.tongue)
        ofTwo = { ...ofThese, said: text, option: pickedOf.option }
        return did('they pick one of the two, and no open question has it: they are asked whom it is for, and nothing is sent', () => talk.finish(turn, text, agent ? { offer: { agent, words } } : {}))
      }
      const picks = turn.stands.means && asked && !turn.forRoom && !turn.isWhose ? picksOf(asked, { heard: turn.heard, all: asSaid(turn) }, talk.nameOf(asked.agent)) : undefined
      if (picks && !picks.isSure) return did('they say which one they mean, and that may be their pick: it is asked once, short', () => askShort(turn, asked!, picks.option))
      const pointed = turn.forRoom || turn.isWhose || pointsOf(turn) === undefined ? undefined : await pointsBack(turn, did)
      if (pointed !== undefined) return pointed
      // "Actually, hang on with Shop.", "Nothing went to Shop yet.", "Yes.": a yes they took back is not had again by a bare one, which may be a nod to that.
      if (asked && !isIdea(asked) && !turn.second && !turn.put && !turn.forRoom && !turn.isWhose && isPlainYes(heard) && (['en', 'vi'] as const).some((tongue) => turn.before.endsWith(nothingWentSaid(talk.nameOf(asked.agent), tongue).replace(/^\[\w+\] /u, '')))) {
        return did('they had taken that yes back: the question is put again', () => talk.askWhether(turn, asked, true))
      }
      // "All 12, or only the 2 oldest?", "Yes.": that is neither, before a reader takes it for the first. So to one that the model put in its own words.
      const ways = questionsIn(turn.before), isBareYes = isYes(heard) && isYesOrNo(heard) && !isNo(heard) && !turn.forRoom && !turn.isWhose && !turn.second && !turn.put && turn.before.trimEnd().endsWith('?') && namesTwoWays(ways) && !asksWhichOf(ways, talk.reader.agents().map(({ id }) => talk.nameOf(id)))
      // "Do it.", to "Fix it, or leave it?", is to fix it. And two ways that are none of what an agent asked, as how far a limit goes or whom an order is for, are the model's.
      const isIts = asked !== undefined && (isAllNamed(asked, ways, talk.nameOf(asked.agent)) || goesOrStays(ways, asked)), doesIt = /(?:^| )(?:do|làm)(?= |$)/u.test(plain(heard)) && asked?.options.filter(isResting).length === 1
      // A second "Yes." to it means the doing, most likely: the whole of it is read back, and only the yes to that counts. The same question had come three times (2027-01-02).
      const last_ = talk.past.at(-1), isAgain = last_ !== undefined && isPlainYes(last_.heard) && plain(last_.said.replace(/\[\w+\] ?/gu, '')) === plain(turn.before.replace(/\[\w+\] ?/gu, ''))
      if (isBareYes && isIts && !doesIt && !isIdea(asked) && isAgain && asked.yes !== undefined && goesOrStays(ways, asked)) {
        const part = talk.stoodFor(asked), option = asked.options[asked.yes]!, words = part === undefined ? option : withLimit(option, lowered(part))
        return did('a second yes to two ways: the whole of the first is read back', () => talk.askSecond(turn, { key: keyOf([asked.agent], words, asked.id), agents: [asked.agent], words, decision: asked.id, ...(part === undefined && { option: asked.yes! }) }))
      }
      if (isBareYes && isIts && !doesIt && !asked.advice && !isIdea(asked)) return did('they said yes to two ways: they are asked which, and nothing goes', () => (goesOrStays(ways, asked) && asked.options.some(isYesOrNo) ? talk.finish(turn, ways, { asks: asked.id }) : talk.askOptions(turn, asked, true)))
      // "My boss has to say that… what?" "Yes.": before a reader takes it for no answer.
      if (asked && !isIdea(asked) && asksRest(turn.before) && isPlainYes(heard) && !turn.forRoom && !turn.isWhose) {
        talk.short = undefined
        return did('they were asked for the rest of what they said, and say yes alone: the question that waits is put again', () => talk.askWhether(turn, asked, true))
      }
      // "Pay them?" of Walnut's, "Yes, ask Harbor.": that went round in circles (2027-01-01). Harbor is to do it, and they hear just that. Where the question speaks of Harbor itself it is the answer.
      // So it is behind what was read back for the one that asks: "No, Harbor should pay that.".
      const ofIts = asked && turn.second?.agents.every((id) => id === asked.agent) && (turn.stands.offer === undefined || turn.stands.offer.decision === asked.id) && !turn.stands.crowd
      // "Delete the 12 old recipes?" "The neighbor is waiting for the pie." "Then the recipes stay for now." "Yes.": that brought the delete, six of eight times (2027-01-02). It is a yes to what Chief said last.
      if (asked?.yes !== undefined && !isIdea(asked) && !turn.forRoom && !turn.isWhose && isYes(heard) && isYesOrNo(heard) && !isNo(heard) && isYesOrNo(turn.whole ?? heard) && !turn.before.includes('?')) {
        const isLeft = leavesAsIs(turn.before, asked), isNow = isForNow(turn.before)
        if (isLeft && (isNow || asked.no === undefined)) { turn.code.push('a yes to what Chief said last, that it stays for now: that is none to the question'); return putOff(turn, asked, did) }
        // "Okay, that stays.", to what they said of a part: with that the rest is read back. "No" had gone for it (2027-01-02).
        const part = isLeft && !isNow && leavesThat(turn.before) ? talk.stoodFor(asked) : undefined, { yes } = asked
        if (part !== undefined) return did('a yes to what Chief said last, that a part stays: the rest is read back with that', () => { const words = withLimit(asked.options[yes]!, lowered(part)); return talk.askSecond(turn, { key: keyOf([asked.agent], words, asked.id), agents: [asked.agent], words, decision: asked.id }) })
        if (isLeft && !isNow && !leavesThat(turn.before) && keptBy(turn.before, asked, talk.tongue) === undefined) {
          Object.assign(turn, { isOf: asked.id, read: { of: heard, is: asked.no!, isSure: true } })
          const given = await talk.delivery.choose(turn, asked.no!)
          if (turn.asking) { await turn.asking; return true }
          if (given.ok) return sentThen(turn, 'a yes to what Chief said last, that it stays: that is their no, and it goes', undefined, did)
          if (given.over) return isOver(given.over)
        }
      }
      const isWho = /^(?:who should do it|ai làm việc đó) /u.test(plain(turn.before))
      // "Let Lamp do it, and keep quiet for an hour.": a reader took that for no answer, and the act was left to the model, which did it in two of four (2027-01-01). It is seen here without the quiet, which begins with it.
      const quiet_ = asked && turn.hush === undefined && turn.quietAfter === undefined && !turn.isLast ? wishOf(turn, turn.whole ?? heard, talk.now(), `${turn.before} ${asked.question} ${asked.options.join(' ')}`) : undefined
      // "Docs, be quiet" is to Docs.
      const bare_ = quiet_ || !asked || turn.hush !== undefined || turn.quietAfter !== undefined || turn.isLast ? undefined : quietBehind(turn.whole ?? heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')}`)
      const hushes_ = quiet_?.rest && (quiet_.isThere || !/^\S+(?: \S+)?$/u.test(quiet_.rest)) ? quiet_ : bare_ === undefined ? undefined : { rest: bare_, until: talk.now() + TABLE_MS }
      const all_ = hushes_?.rest ?? (turn.hush !== undefined && turn.isLast ? heard : turn.whole ?? heard)
      const canGive = asked && !turn.isHanded && !isIdea(asked) && (ofIts || (!turn.second && !turn.put && !putsOwn(turn.stands) && (isWho || isAt(turn, asked) === 'said'))) && !turn.forRoom && !turn.isWhose && !isShaky(heard, turn.unsure) && asked.yes !== undefined && !noAhead(all_, othersThan(talk.reader.agents(), asked), matterOf(asked))
      const whole_s = canGive ? insteadOf(asked, asked.yes!, talk.nameOf(asked.agent), tongueOf(asked.spoken)) : '', order = sentences(whole_s).at(-1) ?? '', gives = canGive ? givenWith(isWho ? whoSaid(all_, turn.before, asked!.agent, talk.reader.agents()) : all_, order, `${asked.question} ${asked.spoken} ${asked.options[asked.yes!]}`, talk.reader.agents(), talk.nameOf(asked.agent)) : undefined, other = gives?.id
      if (isWho && asked && isYesOrNo(heard) && !isNo(heard)) return did('a yes to who is to do it names nobody: they are asked once more', () => talk.finish(turn, turn.before, turn.stands))
      if (isWho && asked && gives && !gives.isNotClear && other === asked.agent) return did('asked who is to do it, they name the one that asks: it is read back for that one', () => gives.more ? talk.asLimited(turn, asked, insteadWith(order, gives.more, talk.tongue).replace(/\.$/u, '')) : talk.askSecond(turn, { key: keyOf([asked.agent], asked.options[asked.yes!]!, asked.id), agents: [asked.agent], words: asked.options[asked.yes!]!, decision: asked.id, option: asked.yes! }))
      // "I'll write it myself." and "Let Walnut open it." are for the one that asks.
      const isForAnother = other && other !== asked!.agent && !(gives!.isFirst && asked!.also?.length) && !OF_ITSELF.test(plain(order)) && !namedIn(talk.reader.agents(), order).length && !namedIn(talk.reader.agents(), `${asked!.spoken} ${asked!.question} ${asked!.options.join(' ')}`).some(({ id }) => id === other)
      if (isForAnother && hushes_) {
        Object.assign(turn, { whole: turn.whole ?? heard, heard: all_, isLast: true, isOwed: true })
        // With somebody there nothing is asked aloud. Else what has to be asked comes first: with real models the read-back was lost in the quiet, and Lamp got nothing (2027-01-01).
        if (quiet_?.isThere) { turn.hush = hushes_.until; talk.hushed = { until: hushes_.until } } else turn.quietFirst = hushes_.until
        turn.code.push('they want quiet too: that begins behind this')
      }
      // "No, let Harbor pay half.": the same question had come again as if they had said nothing (2027-01-01).
      if (isForAnother && gives!.isNotClear) return did('they want another one to do something of it, and not plainly all of it: they are asked who is to do it', () => talk.finish(turn, whoDoesSaid(talk.nameOf(asked!.agent), talk.nameOf(other), talk.tongue), { asks: asked!.id }))
      if (isForAnother && content(whole_s).length > 1) {
        const had = ofIts && turn.stands.offer ? limitOf(turn.stands.offer.words) : undefined, isBoth = had !== undefined && gives!.behind !== undefined
        const words = insteadWith(isBoth ? insteadWith(whole_s, had, talk.tongue) : whole_s, gives!.more ?? had, talk.tongue)
        // "Fix the typo?" "Let Lamp take care of it.": everyday, that goes at once. What cannot be taken back is said back first, and so is all that does not plainly hand it over: "no Docs" had sent it to Docs.
        if (gives!.behind !== 'loose' && !isBoth && givesPlainly(all_, talk.reader.agents()) && !isGraveVerb(order) && lastingOf(words) === undefined && lastingIn(asked!, asked!.yes, talk.namesIn(heard)) === undefined && await talk.delivery.whole(turn, { agents: [other], words }) === undefined) {
          turn.instead = { agent: other, words, of: asked!.id }
          // Once in a turn: what they say behind it is heard by itself, and where that one could not be reached it had been sent without end.
          turn.isHanded = true
          // Whoever reads whether it is settled has the act alone, and no "keep quiet". An everyday act, handed over with nothing behind it, is settled by that.
          const { whole: whole_, toldNow: now_ } = turn
          if (hushes_) turn.whole = all_
          if (gives!.more === undefined && (hushes_ || gives!.then || gives!.isLast)) turn.toldNow = 'send'
          const given = turn.signal.aborted ? undefined : await talk.delivery.tell(turn, { agents: [other], isById: true, message: words, words: all_, isSure: true })
          turn.toldNow = now_
          if (turn.asking) { await turn.asking; return true }
          if (given?.ok) {
            turn.whole = whole_
            await closeInstead(turn, turn.instead)
            // Where it did not plainly get there that is what they hear, and are asked: nothing comes behind it.
            const isThere = turn.sent.some(({ agent, ok, unknown }) => agent === other && ok && !unknown), then = isThere ? gives!.then : undefined
            if (isThere && gives!.isLast) turn.isLast = true
            if (then) turn.whole = then
            return sentThen(turn, 'they want it done by another one than the one that asks: it goes to that one', turn.rest || then, did)
          }
        }
        if (hushes_) turn.whole = all_
        return did('they want it done by another one than the one that asks: that is read back for the one they named', () => talk.askSecond(turn, { key: keyOf([other], words), agents: [other], words, instead: asked!.id }))
      }
      // "Yes, ask them.", and Chief had offered it in words of its own, or not at all: "ask them" went to Docs as the answer (2026-12-31).
      if (asked && !isIdea(asked) && !turn.second && !turn.put && !putsOwn(turn.stands) && !turn.forRoom && !turn.isWhose && !isShaky(heard, turn.unsure) && asksThem(turn.whole ?? heard)) {
        const { agent } = asked, words = justAsked(), name = talk.nameOf(agent)
        if (words && talk.hadQuestion([agent], words).length) return did('they want that asked, and it was already', () => talk.finish(turn, askedSaid([name], talk.tongue), { asks: asked.id }))
        if (words && (await talk.delivery.ask(turn, { agents: [agent], words, isWanted: true })).ok) return did('they want asked what they had just asked: it goes in their own words', () => { turn.told = turn.sent.length; return talk.finish(turn, askingSaid([name], talk.tongue), { asks: asked.id }) })
        if (turn.signal.aborted) return true
        return did('they want its agent asked, and have not said what', () => talk.finish(turn, askWhatSaid(name, talk.tongue), { asks: asked.id }))
      }
      // Nor is it all of their answer where that can be taken back: its agent had got "Yes, are they on?".
      const no_ = refused(heard, turn.before, talk.past, talk.now()), weighed = no_ && (!asked || asked.id === no_.decision) ? await talk.oddsOf(turn) : undefined
      if (no_ && (!asked || asked.id === no_.decision) && !turn.question && !turn.second && !turn.put && !(weighed !== undefined && weighed < 0 && talk.weighs(turn, weighed) < 0)) return did('a yes, and what they said no to is over: they hear that it stands, and nothing is sent', () => talk.finish(turn, noStandsSaid(talk.nameOf(no_.agent), no_.isNo, talk.tongue)))
      const small = asked && behindSmall(turn, asked), odds = small && await talk.oddsOf(turn)
      // A choice of two has neither a yes nor a no: whatever its options are kept as, a bare word takes none of them.
      const means = small ? understood({ ...asked!, advice: undefined }, heard) : undefined, takes = typeof means === 'object' && means.sure ? means.option : undefined
      // What was read back before something small: a no is to that, and where it was for another agent than the one that asks a limit is for that agent.
      const held__ = asked && !isIdea(asked) && !turn.question && !turn.second && !turn.put && !putsOwn(turn.stands) ? talk.heldOf(asked) : undefined, instead_ = held__?.stands?.offer
      if (held__ && small === 'no') return did('a no to what was read back: nothing goes', () => talk.finish(turn, SAID.unsaid[talk.tongue]))
      const but_ = instead_?.instead && !isQuestion(heard) && !isShaky(heard, turn.unsure) && !namedIn(talk.reader.agents(), turn.whole ?? heard).length ? limitOf(turn.whole ?? heard) : undefined
      if (but_ !== undefined) {
        const its = sentences(instead_!.words), order = its.pop()!, all = `${asked!.question} ${asked!.spoken} ${asked!.options.join(' ')}`, now = /, /u.test(order) ? limitNow(order, withJoin(turn), all, true) : withLimit(order, but_), words = now === undefined ? undefined : [...its.map((one) => one.trim()), now].join(' ')
        return did('a limit to what was read back for another one: it is read back with that, for the same one', () => words === undefined ? talk.sayNotIn(turn, asked!) : talk.askSecond(turn, { key: keyOf([instead_!.agent], words), agents: [instead_!.agent], words, instead: asked!.id }))
      }
      const noIs = small === 'no' && !/^(?:no|not|nope|nothing|không|chưa)(?= |$)/u.test(plain(turn.before)) && sinceAsked(turn).every((one) => asksElsewhere(one.heard, asked!)) ? takes : undefined
      if (small && !(odds !== undefined && odds < 0 && talk.weighs(turn, odds) < 0)) {
        // It sends nothing by itself: they may have meant what they just heard.
        if (small === 'yes') {
          const readsBack = readBackOf(turn, asked!, means)
          if (readsBack) return did('a yes behind something small they had asked, and that cannot be taken back: it is read back', readsBack)
          return did('a yes behind something small they had asked: the question before them is put again', () => talk.askWhether(turn, asked!, true))
        }
        if (noIs !== undefined) {
          Object.assign(turn, { isFar: undefined, isOf: asked!.id, read: { of: heard, is: noIs, isSure: true } })
          const given = await talk.delivery.choose(turn, noIs)
          if (turn.asking) { await turn.asking; return true }
          if (given.ok) return sentThen(turn, 'a no behind something small they had asked: it is to the question before them, and closes it', undefined, did)
          if (given.over) return isOver(given.over)
        }
        if (small === 'no' && means === 'neither') return did('a no behind something small they had asked, and the question is a choice: it is put again', () => talk.askWhether(turn, asked!, true))
      }
      // "What should I ask Magnet?" "All but Dana's.": that is all of it, and is read back.
      const toWhole = asked && !isIdea(asked) && !turn.question && !turn.second && !turn.put && plain(turn.before.replace(/\[\w+\] ?/gu, '')) === plain(askWhatSaid(talk.nameOf(asked.agent), talk.tongue).replace(/\[\w+\] ?/gu, '')) && lastingIn(asked, asked.yes ?? 0, talk.namesIn(heard)) !== undefined ? limitNow(talk.tongue === 'vi' ? 'Có' : 'Yes', withJoin(turn), `${asked.question} ${asked.spoken} ${asked.options.join(' ')}`) : undefined
      if (toWhole !== undefined) return did('asked for the whole of it they say how it is to be: that is read back', () => talk.asLimited(turn, asked!, toWhole))
      // "The others can all go.", behind what is to stay: that stands in the same read-back, or they are asked what it is.
      const rest_ = asked && !isIdea(asked) && (turn.stands.offer?.agent ?? asked.agent) === asked.agent && !turn.stands.crowd && !turn.forRoom && !isQuestion(turn.whole ?? heard) && !namedIn(talk.reader.agents(), turn.whole ?? heard).some(({ id }) => id !== asked.agent) ? onlyOf(talk.reader.agents(), turn.whole ?? heard, asked.agent) ?? turn.whole ?? heard : undefined
      const isRest = rest_ !== undefined && takesRest(rest_) ? talk.withStays(turn, { agents: [asked!.agent], words: rest_ }, asked!.id) : undefined
      if (isRest) return did('the others are to go, beside what stays: both are read back as one', isRest)
      // "Keep the last one.", to "delete the forty?", had gone as "Keep them.".
      // "No, June.", with something small in between: May was read back, and June by itself had gone.
      const held_ = asked && !isIdea(asked) && !turn.question && (turn.second || !turn.put) ? talk.heldOf(asked)?.stands : undefined, whole_ = turn.second && held_?.put?.of === asked?.id && held_?.put?.option !== undefined ? asked!.options[held_.put.option]?.replace(/[.!…]+$/u, '') : undefined
      const was_ = held_?.offer?.instead ? undefined : held_?.offer?.words ?? whole_, instead = was_ !== undefined && staysHere(turn) !== 'all' && (turn.second ? /^(?:(?:no|yes|but|and|please|well|sorry|wait|actually|just|(?:i|we|you) (?:think|guess|should|must|(?:want|need|have|d like|would like) to|d rather|ll)|we|let s|(?:can|could) (?:you|we|i)) )*(?:(?:\p{L}+ ){1,3}(?:wants?|needs?|would like) to )?(?:keep|save|spare|not|without|except|leave|skip) /u.test(plain(heard)) || isNone(heard) : /, /u.test(was_)) ? limitNow(was_, withJoin(turn), `${asked!.question} ${asked!.spoken} ${asked!.options.join(' ')}`, true) : undefined
      if (instead !== undefined) return did('another limit than the one that was read back before: it takes the place of that one, and is read back', () => talk.asLimited(turn, asked!, instead))
      // They were asked for the whole of it, and say yes: the whole of what was asked is read back, and not the same words once more.
      const isWhole = asked && !turn.question && SAYS_YES.test(plain(heard)) && isYesOrNo(heard) && plain(turn.before.replace(/\[\w+\] ?/gu, '')) === plain(askWhatSaid(talk.nameOf(asked.agent), talk.tongue).replace(/\[\w+\] ?/gu, '')) ? readBackOf(turn, asked, understood({ ...asked, advice: undefined }, heard)) : undefined
      if (isWhole) return did('asked for the whole of it they say yes: what was asked is read back', isWhole)
      if (turn.isNod) return did('they heard it, and were asked nothing: nothing is answered', () => talk.leave(turn, { as: 'heard' }))
      // "Shall I tell Harbor: …?" "What did you just ask me?" In the model's own words it was no offer any more, and their yes to that met silence (2027-01-01).
      if (questionsIn(turn.before) && !turn.forRoom && (turn.second !== undefined || putsOwn(turn.stands)) && (asksWhatAsked(heard) || wantsItReadBack(turn.whole ?? heard))) {
        turn.spoken = true
        return did('they ask what Chief had just asked: it is said again whole, and stands', () => talk.speak({ ...talk.before, text: turn.before, answers: turn.id, from: [turn.step] }))
      }
      // Before any reader: one that took "What did it ask?" for an answer, or a model that handed it on, had it sent to the agent, and the yes behind it was to nothing (2027-01-01).
      if (asked && !isIdea(asked) && !turn.question && !turn.second && !turn.put && !turn.forRoom && !asksAgain(heard) && asksTheQuestion(heard, talk.nameOf(asked.agent))) return did('they ask for the question itself: it is read to them, and nothing goes', () => (ASKS_WHO.test(plain(heard)) ? talk.finish(turn, asksSaid(talk.nameOf(asked.agent), questionsIn(asked.spoken) || asked.spoken, talk.tongue), { asks: asked.id }) : talk.askWhether(turn, asked, true)))
      // "What was the question?" is no answer either, whatever a reader takes it for: what was said last is said again below.
      const is = (behindYes && !putsOff && !thenElse(heard, asked!)) || asksAgain(heard) ? undefined : await answered(turn, did, isOver)
      if (is !== undefined) return is
      // A yes or a no that was read is heard as one.
      if (turn.heard !== heard) return await byCode(turn)
      // It is no answer: code answers as if nothing had been asked, and the model knows what was.
      const { stands, second } = turn, isOwn = [stands.offer, stands.crowd, stands.again, second].some((one) => one !== undefined)
      // "Yes, Shop should do it.", to what is for Cleaner, is no answer of a reader's either, and what was offered stays: it is for Shop.
      if (turn.read?.of === heard && typeof turn.read.is !== 'number' && turn.read.is !== 'over' && !forAnother(turn) && (isOwn || (asked && turn.read.is === 'else' && !isQuestion(heard)))) {
        const were = { asked, stands, second }
        Object.assign(turn, { asked: undefined, second: undefined, stands: { ...stands, offer: undefined, crowd: undefined, again: undefined } })
        const isDone = await byCode(turn)
        if (!isDone) Object.assign(turn, were)
        return isDone
      }
    }
    if (turn.isCall || turn.isRooms) {
      if (turn.isCall) talk.callAt = talk.now()
      talk.tongue = turn.tongueWas ?? talk.tongue
      return did(`${turn.forRoom}: nothing is said, and they are not listened to for longer`, () => talk.leave(turn, { as: 'room' }))
    }
    if (turn.corrects && await corrects(turn, turn.corrects, did)) return true
    // Before all else: somebody may be there who is not to hear what waits, or what the model would tell.
    const wish = turn.hush !== undefined || turn.quietAfter !== undefined || turn.isLast || (asked && optionOf(asked.options, heard) !== undefined) ? undefined : wishOf(turn, turn.whole ?? heard, talk.now(), `${turn.before} ${asked ? `${asked.question} ${asked.options.join(' ')}` : ''}`)
    // Quiet that was cut off before they heard of it holds here. Said once more it is the new one that counts, with its own time: it had gone to the model as an order, and nothing was said (2027-01-02).
    if (!wish && talk.hushed && !talk.hushed.isTold && talk.isQuiet() && turn.quietAfter === undefined) {
      turn.hush ??= talk.hushed.until
      // "Send it.", once more of what is on its way, is none.
      turn.isOwed ??= whomTold(heard, talk.reader.agents()).length > 0
    }
    const isVague = wish?.isOpen === true, hush = turn.hush === undefined && !isVague ? wish : undefined
    // "Until the ferry lands.": the model may know when that is. It had said "Noted.", and nothing was quiet (2027-01-02).
    if (isVague && turn.hush === undefined) {
      turn.code.push('they want quiet until something that no rule can place: the model sets the time, or it is an hour')
      // With an order in it the model alone says what is whose.
      if (!whomTold(turn.whole ?? heard, talk.reader.agents()).length) turn.quietElse = wish.until
      return false
    }
    if (turn.speaksUp && onlyEndsQuiet(turn.whole ?? heard)) return did('the quiet is over, and that is all they said', () => talk.finish(turn, SAID.talksAgain[talk.tongue]))
    // A bare "be quiet" is for ten minutes, below; "Docs, be quiet" is to Docs.
    if (hush && !(!hush.rest && !hush.isThere && wantsQuiet(turn.whole ?? heard)) && !(!hush.isThere && /^\S+(?: \S+)?$/u.test(hush.rest) && talk.namesIn(hush.rest).length)) {
      const { rest, until } = hush, isAsked = asked !== undefined || questionsIn(turn.before) !== ''
      const isOrder_ = isOrder(rest) || whomTold(rest, talk.reader.agents()).length > 0 || takesBack(rest), goes = rest !== '' && (isOrder_ || (!isQuestion(rest) && (isAsked || (!asksChief(rest) && !isHum(rest)))))
      turn.isOwed = goes && !asksChief(rest) && (isOrder_ || (isAsked && !turn.stands.opens))
      // What they asked is answered as while it is quiet, and the quiet comes behind it.
      if (rest && !isOrder_ && (isQuestion(rest) || asksChief(rest))) {
        turn.code.push('they asked something, and want quiet: that is answered, and then it is quiet')
        turn.quietAfter = until
        turn.isOnQuiet = true
        talk.hushed = { until }
        // The model hears nothing of the quiet: that is done.
        Object.assign(turn, { whole: undefined, heard: rest }, talk.looksLike(rest, asked, undefined), { forRoom: undefined })
        return await byCode(turn)
      }
      // From here on finish and speak (says.ts) let nothing through but what became of their word, and the quiet.
      turn.hush = until
      talk.hushed = { until }
      turn.code.push(`they want quiet, or somebody is there: the talk is over, and Chief begins none for ${Math.round((until - talk.now()) / 60_000)} minutes`)
      if (goes) {
        Object.assign(turn, { whole: turn.whole ?? heard, isLast: true, heard: rest }, talk.looksLike(rest, asked, undefined), { forRoom: undefined })
        return await byCode(turn)
      }
      return did(rest ? 'what else they said waits: it is no answer, and no order' : 'nothing else is said', () => talk.finish(turn, ''))
    }
    const mode = wantsMode(turn)
    if (mode) return mode === 'which' ? goTo(turn, mode, did) : goesTo(turn, mode, did)
    const isGarbled = isAllDoubted(heard, turn.unsure), { stands } = turn, asksIt = questionsIn(turn.before)
    const report = stands.replyTo && talk.decisions.get(stands.replyTo)
    // Right after their own touch it is theirs, also where others are about: a doubt of whose words they are is there for what would be sent, and this sends nothing.
    if (report && isBreach(report) && !turn.broke && !turn.question && (!isShaky(heard, turn.unsure) || (turn.isWhose && turn.isAfterTouch)) && DISMISS_REPORT.test(plain(heard))) {
      talk.decisions.close(report.id, 'moved_on', { outcome: 'They left it alone.' })
      return did('they want the report left alone', () => talk.finish(turn, SAID.okay[talk.tongue]))
    }
    if (stands.replyTo && !turn.question && (isYesOrNo(heard) || agrees_(heard) || isGlad(heard) || isHum(heard))) {
      return did('the report offered no order to approve', () => { turn.wantsNone = true; return talk.finish(turn, '') })
    }
    const wasBack = turn.put?.how === 'back' || turn.isBack === true || putsOwn(stands)
    // They may have heard half of it, or none, and it may be minutes ago. What they choose by its own words is as clear as ever.
    if (turn.broke && !stands.opens && !stands.tells && (asked || wasBack || turn.second || asksIt) && (isYesOrNo(heard) || isHum(heard) || agrees_(heard) || isGladYes(heard) || wantsAsked(heard) || isRetry(heard) || (putsOwn(stands) && isYesTo({ ...stands, text: turn.before }, heard)) || (leadsWithYes(heard) && !shares(heard, `${turn.before} ${asked ? `${asked.question} ${asked.options.join(' ')}` : ''}`)))) {
      return did('the line broke since they were asked: it is put to them once more, and nothing is sent', () => asked && !wasBack && !turn.second && !turn.put ? putAnew(turn, asked) : talk.finish(turn, asksIt || turn.before, stands))
    }
    /** "Open it. But Yes.", "the bakery one, but not today": what they choose is as good as a yes. */
    const chosen = (before: string): number | undefined => {
      const choice = asked && !isIdea(asked) && !turn.question && isAt(turn, asked) === 'said' ? understood(asked, before.replace(/[\s,;–-]+$/u, ''), turn.put, turn.before, turn.isBack) : undefined
      return typeof choice === 'object' && choice.sure ? choice.option : undefined
    }
    const itsLimit = limitOnYes(heard, (before) => chosen(before) !== undefined, asked && !stands.offer && !stands.crowd && !stands.again ? asked.options : []) ?? (wasBack || (asked && isIdea(asked)) ? partBehind(heard, turn.before, asked) : undefined)
    // Something of what they said is missing. Where that happens a third time the same question had come back for ever: it stays on the screen.
    // Words that may be somebody else's are all doubted as well, and are asked about each time: a third "Yes." from the next desk had ended the asking.
    const isMissing = isGarbled || itsLimit?.said === ''
    if (talk.garbled.in !== turn.id && !turn.isWhose) talk.garbled = { in: turn.id, times: isMissing ? talk.garbled.times + 1 : 0 }
    if (isMissing && !turn.isWhose && talk.garbled.times >= GARBLED_TIMES && (asked || wasBack || stands.later)) {
      return did('a third time some of their words are missing: what waits stays on the screen, and they lead from now on', () => talk.finish(turn, SAID.loud[talk.tongue], { ends: true }))
    }
    const whole = turn.whole ?? heard, isForUs = !(turn.isGuess || turn.isWhose || turn.spoken || (turn.forRoom && !turn.isDoubt)), { stillSending } = talk
    const isYesAgain = turn.isGiven === true && ((isYes(whole) && isYesOrNo(whole)) || agrees_(whole))
    // To a question of Chief's own these are its answer.
    const isNoNeed = !asksIt && (needless(whole, talk.orderOf()) || mayLeave(whole))
    // What they said before that is still on its way: whether it goes, or went, is known at its end alone.
    if (stillSending && isForUs && !asked && (isYesAgain || turn.isStop || wantsNone(whole) || isNoNeed || asksSent(whole, []) || asksTold(whole, []) || mentioned(talk.reader.agents(), whole).some((one) => asksSent(whole, [one.heard]) || asksTold(whole, [one.heard])))) {
      let clock: NodeJS.Timeout | undefined
      // They hear of it as the answer to this.
      const wasLeft = stillSending.isLeftGoing
      delete stillSending.isLeftGoing
      const isKnown = await Promise.race([stillSending.ended!.then(() => true), new Promise<false>((done) => { clock = setTimeout(() => done(false), talk.limits.known) })])
      clearTimeout(clock)
      if (!isKnown && wasLeft) stillSending.isLeftGoing = wasLeft
      // Where something was said since, their words may be to that.
      if (isKnown && byTime().at(-1)?.t === talk.iso(stillSending.since)) turn.isToSending = true
      if (!isKnown && !turn.spoken && !turn.signal.aborted) return did('what they said before that is still on its way, and nobody knows yet: they are told so', () => talk.finish(turn, sendingSaid('going', '', talk.tongue)))
      if (isYesAgain && !turn.spoken && !turn.signal.aborted) {
        const again = talk.missed(stillSending)
        return did('a yes to what has its answer already: nothing goes twice, and they hear what became of it', () => talk.finish(turn, talk.outcome(stillSending), { again: again.length ? again : undefined }))
      }
    }
    const isTheirs = isForUs && !turn.spoken && !turn.signal.aborted
    const isNew = isTheirs && turn.unsent === undefined, alone = isNew ? unsentBy(turn, whole) : [], part = isNew && !alone.length ? unsentFirst(turn, whole) : undefined
    // "Never mind, okay.": that is no yes to what its agent asks.
    const isNoWork = (one: string): boolean => agrees_(one) || isYes(one) || isGladYes(one) || saysThanks(one)
    const isNoMore = part !== undefined && piecesOf(part.rest).every(isNoWork), unsent = isNoMore ? part.ids : alone, unsentBefore = isNoMore ? undefined : part
    if (unsentBefore) {
      turn.early?.drop()
      turn.early = undefined
      turn.unsent = (await dropped(turn, unsentBefore.ids, true)).said
      turn.code.push('they want no more of the order that waited behind a question: it goes nowhere, and the rest is heard by itself')
      turn.whole = whole
      turn.heard = unsentBefore.rest
      // What is left is the wish for quiet itself: nothing of theirs is undone.
      if (turn.hush !== undefined && piecesOf(wishOf(turn, turn.heard, talk.now())?.rest ?? turn.heard).every((one) => saysThanks(one) || (asked === undefined && isNoWork(one)))) turn.isOwed = false
      return await byCode(turn)
    }
    if (unsent.length) return did('they want no more of the order that waited behind a question: it goes nowhere, and the question waits on', async () => {
      const { said, stands: its } = await dropped(turn, unsent, false)
      // What came of it is told: nothing else of theirs is left undone.
      turn.isOwed = false
      await talk.finish(turn, talk.talking ? '' : said, { asks: turn.asked?.id, ...its })
    })
    // A no with nothing before them, right after a sending: what became of that one is looked up first, and only then said.
    // Whose it is, and how sure the words are, is asked as of any yes.
    if (!turn.isGuess && !turn.spoken && !turn.signal.aborted && saysToStop(turn, heard)) {
      if (turn.unsure?.length) turn.unsure = ['Yes.']
      turn.code.push('they say stop to whether it is to stop: that is a yes')
      turn.whole = whole
      turn.heard = 'Yes.'
      return await byCode(turn)
    }
    const stopped = isTheirs ? stopsByName(turn, whole, heard) : []
    if (stopped.length) {
      // A clear order by name: nobody is asked about it, but where the words or whose they are is in doubt.
      const isSure = !turn.forRoom && !mayBeOthers(turn), ids = [...talk.underWay].filter(([, one]) => stopped.includes(one.agent)).map(([id]) => id), isNext = asked !== undefined && !stopped.includes(asked.agent)
      const { said, stands: its } = isSure ? await stops(turn, stopped, ids, { isSure: true, isBeside: true, isNow: true, words: stopWork(talk.tongue) }) : await askToStop(turn, stopped, stopWork(talk.tongue))
      if (isNext && !its) talk.queue = [asked!.id, ...talk.queue.filter((id) => id !== asked!.id)]
      return did('they stop an agent by its name: it is told at once, or they are asked where that may not be their word', () => talk.finish(turn, said, { ...(its ?? { went: true }), ...(isNext && { goesOn: true, ...(its && { asks: asked!.id, ...(its.offer && { offer: { ...its.offer, goesOn: true as const } }) }) }) }))
    }
    const ofWhatWent = isTheirs ? stopsForGood(turn, whole) : undefined
    if (ofWhatWent) {
      const { sent } = wentLast()!, gone = [...new Set(sent!.filter((one) => one.ok).map(({ agent }) => agent))]
      // A bare "Stop." the judge cannot place. What says more may be to somebody in the room: the judge hears that, and they are asked, as in silence the delete had run on.
      turn.isStop = stopsThat(whole) || ((await talk.oddsOf(turn)) ?? 0) >= 0 || undefined
      const how = await howToStop(turn)
      if (how === 'others' && turn.isStop) return isRooms(turn, did)
      if (ofWhatWent === 'which' && asked && gone.length) {
        whichStops = { talking: talk.talking, asks: asked.id, agents: gone, ids: sent!.map(({ id }) => id) }
        return did('they stop what cannot be taken back, or that is the answer to the open question: they are asked which', () => talk.finish(turn, whichStopsSaid(gone.map(talk.nameOf), talk.nameOf(asked.agent), talk.tongue), { asks: asked.id, which: true }))
      }
      const stop = !gone.length ? undefined : ofWhatWent === 'asks' || how === 'others' ? await askToStop(turn, gone) : await stops(turn, gone, sent!.map(({ id }) => id), { isNow: true })
      if (stop && !asked) return did('they stop what cannot be taken back', () => talk.finish(turn, stop.said, stop.stands ?? { went: true }))
      if (stop && asked) {
        if (!stop.stands) talk.queue = [asked.id, ...talk.queue.filter((id) => id !== asked.id)]
        return did('they stop what cannot be taken back, and the question behind it is asked again', () => talk.finish(turn, stop.said, { ...stop.stands, ...(stop.stands && { asks: asked.id }), ...(stop.stands?.offer && { offer: { ...stop.stands.offer, goesOn: true as const } }), goesOn: true }))
      }
    }
    const hushed = isTheirs ? hushes(turn, whole) : undefined
    // "Wait." to what Chief is saying: the model had it, and might have passed it on.
    if (isTheirs && hushed === 'waits') return did('they say wait: Chief holds its tongue and listens, and nothing goes', () => talk.leave(turn, { as: 'heard' }))
    const forOne = isTheirs && asked === undefined && !turn.second && !stands.offer && !stands.crowd && !stands.opens && !stands.later && !stands.leaves ? meantWhom(turn, whole) : undefined
    if (forOne) return await goesToMeant(turn, forOne, did)
    const instead = isTheirs && asked === undefined && !turn.second && !stands.offer && !stands.crowd && !stands.opens && !stands.later && !stands.leaves ? changesOne(turn, whole) : undefined
    if (instead) {
      const { agent, order } = instead, how = await howToStop(turn), words = whole.trim()
      if (how === 'others') return isRooms(turn, did)
      if (how === 'goes' && await talk.delivery.whole(turn, { agents: [agent], words }) === undefined) {
        await talk.delivery.takeBack(turn, [agent], isPutRight(talk.past.at(-1)!.heard) ? words : `${words}\n\n${putsRight(order)}`)
        return did('right after something went they say another number or time: that agent is told at once', () => talk.finish(turn, ''))
      }
      if (!turn.signal.aborted) return did('right after something went they say another number or time: they are asked whether that agent is told', () => talk.finish(turn, tellSaid(talk.nameOf(agent), words, talk.tongue), { offer: { agent, words } }))
    }
    const right = isTheirs && asked === undefined && !turn.second && !stands.offer && !stands.crowd && !stands.opens && !stands.later && !stands.leaves ? await putsThing(turn, whole) : undefined
    const anew = right && (inItsPlace(right.order, right.what) ?? whole.trim())
    if (right && anew && await howToStop(turn) === 'goes' && await talk.delivery.whole(turn, { agents: [right.agent], words: inItsPlace(right.order, right.what) ?? `${right.order} ${anew}` }) === undefined && !turn.signal.aborted) {
      await talk.delivery.takeBack(turn, [right.agent], `${anew}\n\n${putsRight(right.order)}`)
      return did('right after something went they say another thing, which more than one has: it is of that order', () => talk.finish(turn, ''))
    }
    const after = isTheirs && hushed !== 'said' && asked === undefined && !turn.second && !stands.offer && !stands.crowd && !stands.opens && !stands.later && !stands.leaves && (turn.isStop || hushed || wantsNone(whole) || isNoNeed || isUnsureNo(turn)) ? sentBefore(turn, whole) ?? lastBut() : undefined
    if (after?.heard && after.sent?.some(({ went }) => !isChange(went ?? '')) && turn.since - Date.parse(after.t) < CHANGE_MS) {
      const of = (is: (one: NonNullable<Exchange['sent']>[number]) => boolean | undefined): string[] => [...new Set(after.sent!.filter(is).map(({ agent }) => agent))]
      if (saysWait(whole)) return did('they say wait, right after something went: nothing goes, and Chief listens for what comes', () => talk.leave(turn, { as: 'heard' }))
      if (await howToStop(turn) === 'others') return isRooms(turn, did)
      // "Don't add the logo.", of two orders in one breath: who has the other goes on.
      const named = flatNo(whole) ? [] : after.sent!.filter(({ agent, went = '' }) => dontOf(whole, went) !== undefined || dontTell(whole, [plain(talk.nameOf(agent))])).map(({ agent }) => agent)
      const gone = of((one) => one.ok).filter((one) => !named.length || named.includes(one)), lost = of((one) => one.unknown || one.unwanted), isOnlyNo = staysPut(turn), stop = gone.length && !isOnlyNo ? mayLeave(whole) || isUnsureNo(turn) || (hushed && !lasts(after)) ? await askToStop(turn, gone) : await stops(turn, gone, after.sent!.map(({ id }) => id), { isNow: lasts(after) }) : undefined
      const said = [lost.length ? sendingSaid('unknown', lost.map(talk.nameOf), talk.tongue) : '', stop?.said, isOnlyNo && gone.length ? arrivedSaid({ who: gone.map(talk.nameOf), how: after.sent!.every((one) => one.held) ? 'held' : 'has' }, talk.tongue) : ''].filter(Boolean).join(' ') || sendingSaid('not gone', '', talk.tongue)
      return did(isOnlyNo ? 'a no, right after something went: nothing goes by it, and they hear where that stands' : 'they want no more of what was just sent: who has it is told to stop, or they are asked', () => talk.finish(turn, said, stop?.stands ?? { went: true }))
    }
    const rest = asksForRest(whole), isSaid = asksWhatSaid(whole)
    if (isTheirs && !turn.isGuess && (rest || isSaid)) {
      const of = mentioned(talk.reader.agents(), whole).map(({ agent }) => agent.id), owed = talk.askedNow(of.length ? 'all' : rest, isSaid).filter(({ agent }) => !of.length || of.includes(agent))
      if (owed.length) {
        const { said, ...its } = talk.eachOwed(owed)
        return did(`they ask ${!isSaid ? 'for the rest of what was done' : 'what an agent said, and Chief had asked it for them'}: that, each by its name`, () => talk.finish(turn, said, { ...its, isWhole: true, asks: asked?.id }))
      }
    }
    const each = isTheirs ? eachIn(whole) : undefined
    if (each) return did('they ask what each of them got: that, from the record, and who got nothing', () => talk.finish(turn, each, { ...turn.stands, asks: asked?.id }))
    if (isTheirs) {
      const told = toldIn(whole)
      if (told?.isHalfHeard && EN_JUST.test(plain(whole))) talk.tongue = 'en'
      if (told) return did('they ask what an agent was told: the words that went, and what became of them', () => talk.finish(turn, told.says(), { asks: asked?.id }))
    }
    // A reply belongs only to the question just asked. Nothing is left to answer later.
    if (!turn.isGuess && !turn.isWhose && (!turn.forRoom || turn.isDoubt) && !turn.spoken && !turn.signal.aborted) {
      const words = turn.whole ?? heard
      const { tongue } = talk
      if (!isShaky(words, turn.unsure)) {
        const said = plain(words), now = talk.now()
        const past = /^(?:weren t|were|were not) you going to (?:ask|remind) me\b|^(?:lúc|hồi) .+ (?:định|hẹn) (?:hỏi|nhắc)/u.test(said)
        const aboutTime = /^(?:what time|when) (?:will|are) you (?:going to )?(?:ask|remind) me\b|^(?:mấy giờ|khi nào) (?:sẽ )?(?:nhắc|hỏi lại)/u.test(said)
        if (past || aboutTime) {
          const reminders = talk.decisions.all().filter((d) => d.until && (d.how === 'later' || (d.brought === 'them' && !d.how)))
          const d = reminders.length === 1 ? reminders[0] : reminders.find((one) => one.id === asked?.id)
          if (d?.until) {
            const at = Date.parse(d.until), clock = atSaid(clockSaid(at, now, tongue), tongue), topic = inWords(d.topic === undefined ? d.question : topicIn(talk.row(d), tongue), tongue)
            const text = tongue === 'vi' ? `${at <= now ? 'Đã hẹn' : 'Sẽ'} nhắc về ${topic} ${clock}.`
              : `${at <= now ? 'I promised to ask' : 'I’ll ask'} about ${topic} ${clock}.`
            return did('they ask about the reminder on record', () => talk.finish(turn, text))
          }
        }
        const remind = /^(?:(?:don t|do not) send anything )?(?:just )?(?:remind me|nhắc(?: lại)?(?: tôi| anh| chị| mình)?)(?= |$)/u.test(said)
        if (remind && !isQuestion(words)) {
          const choices = talk.decisions.open().filter((one) => !!one.due)
          const d = asked ?? (choices.length === 1 ? choices[0] : undefined)
          const relative = /\bbefore (?:the )?deadline\b|trước hạn/u.test(said)
          const at = beforeDeadline(words, d?.due, now)
          if (relative && at === undefined) {
            return did('the time before the deadline is unclear', () => talk.finish(turn, tongue === 'vi' ? 'Nhắc lúc mấy giờ?' : 'What time should I remind you?'))
          }
          if (d && at !== undefined) {
            talk.decisions.close(d.id, 'later', { until: talk.iso(at), isSet: true }, 'they asked for a reminder before the deadline')
            const clock = atSaid(clockSaid(at, now, tongue), tongue)
            return did('they name how long before the deadline to ask again', () => talk.finish(turn, tongue === 'vi' ? `Sẽ nhắc lại ${clock}.` : `I’ll remind you ${clock}.`))
          }
        }
        // Of something of their own there is no clock. It put off the question that was before them, and sounded as if it were set.
        const of = remindsOf(words), waits = asked ? [asked] : talk.decisions.open()
        // With an agent in it there may be an order beside: that is the model's to read.
        if (of !== undefined && !mentioned(talk.reader.agents(), words).length && !(of ? waits.some((one) => namesThing(of, `${one.topic ?? ''} ${one.question} ${one.spoken} ${talk.nameOf(one.agent)}`)) : waits.length)) {
          talk.log('talk: a reminder was asked for, and there is none')
          return did('they want to be reminded of something of their own: there is no clock for that, and nothing is promised', () => talk.finish(turn, SAID.noReminders[tongue]))
        }
      }
      if (previous && 'said' in previous && previous.said === turn.before && !isShaky(words, turn.unsure) &&
          /^(?:(?:no|không) )?(?:i was (?:just )?(?:joking|kidding)|just kidding|that was a joke|(?:anh |em |tôi |mình )?(?:chỉ )?(?:đùa|nói đùa|nói chơi)(?: thôi)?)$/u.test(plain(words))) {
        const number = talk.notes.rules().indexOf(previous.words) + 1
        if (number && turn.isFarVoice) return refusesFar(turn, did)
        if (number && talk.notes.dropRule(number)) {
          turn.did = true
          return did('they take back the rule just said to them', () => talk.finish(turn, SAID.ruleDropped[tongue]))
        }
      }
      if (/^(?:(?:what|which) rules (?:have )?expired|(?:những )?quy tắc nào (?:đã )?hết hạn)$/u.test(plain(words))) {
        const expired = talk.notes.expired().map(({ rule, until }) => {
          const day = tongue === 'vi' ? new Date(until).toLocaleDateString('vi-VN', { day: 'numeric', month: 'long' }) : stamp(until).slice(0, -6)
          return rule + ' — ' + day
        })
        return did('they ask about rules that ended', () => talk.finish(turn, expired.join('. ') || SAID.ruleNoExpiry[tongue]))
      }
      const clarification = previous && 'question' in previous ? previous : undefined
      // Behind "You sound far away." it is asked once more.
      const reply = clarification && turn.before.endsWith(clarification.question)
      if (reply || (!turn.forRoom && !asked && (turn.isOurs || turn.isMine || !talk.past.length))) {
        const rule = reply && clarification
          ? !isShaky(words, turn.unsure) && !words.includes('?') ? clarification.answer(words) : undefined
          : readRule(words, turn.since, talk.reader.agents(), turn.unsure)
        if (!rule && reply) return did('no clear answer to the question about the rule', () => talk.finish(turn, SAID.ruleNone[tongue]))
        if (rule && 'question' in rule) {
          pending = rule
          return did('they have not said how long it holds', () => talk.finish(turn, rule.question))
        }
        // "Không ai được đổi tên tệp hôm nay" is for them, and was kept here with none of them told.
        if (rule && !(!reply && saysAllDo(talk.reader.agents(), words) && await isPlainOrder(turn))) {
          if (turn.isFarVoice) return refusesFar(turn, did)
          if (!talk.notes.addRule(rule.words, rule.until)) return did('no new rule', () => talk.finish(turn, SAID.ruleSame[tongue]))
          pending = rule
          turn.did = true
          return did('they give a rule in their own words', () => talk.finish(turn, rule.said))
        }
      }
    }
    /** A second reader said something else than code: they are being asked, and that is the answer. */
    const asks = async (): Promise<true> => {
      talk.trace({ id: turn.step, code: [...turn.code, 'no model was asked for an answer'] })
      await turn.asking
      return true
    }
    // A fact offered in this talk is for one fresh yes. An ordinary offer can be
    // revised or repeated, so never let a stale fact fall through to that path.
    const fact = stands.offer
    if (fact?.fact !== undefined) {
      const before = talk.before, words = turn.whole ?? heard
      const current = (): boolean => {
        if (!before?.step || talk.before !== before || before.text !== turn.before || talk.isQuiet() || turn.signal.aborted) return false
        const plan = talk.brief.plan(fact.words, talk.tongue)
        return plan?.offer.agent === fact.agent && plan.offer.fact === fact.fact && plan.offer.words === fact.words
      }
      if (!asked && !turn.isGuess && !turn.isWhose && !turn.forRoom && !turn.isAfterTouch && !isShaky(words, turn.unsure) &&
          !words.includes('?') && PLAIN_YES.test(plain(words)) && current()) {
        turn.early?.drop()
        turn.earlier = fact.words
        turn.isOffered = true
        turn.currentFact = current
        const given = await talk.delivery.tell(turn, { agents: [fact.agent], isById: true, message: fact.words, words: heard })
        if (turn.asking) return asks()
        return did('their yes is for this offer alone', () => talk.finish(turn, given.ok ? '' : notSentSaid(fact.words, talk.tongue)))
      }
      stands.offer = turn.second = stands.second = undefined
      if (isYesOrNo(words) || beginsNo(words) || doubts(words) || PLAIN_YES.test(plain(words))) {
        return did('nothing goes to the agent', () => talk.finish(turn, beginsNo(words) ? SAID.okay[talk.tongue] : notSentSaid(fact.words, talk.tongue)))
      }
    }
    if (!asked && !turn.isGuess && !turn.isWhose && !turn.forRoom && !turn.spoken && !turn.earlier && !talk.isQuiet() &&
        !isShaky(heard, turn.unsure) && !isOrder(heard) && !isQuestion(heard) && !isYesOrNo(heard) && !turn.acting && !turn.maybe) {
      const plan = talk.brief.plan(turn.whole ?? heard, talk.tongue)
      if (plan && !talk.past.some((one) => Date.parse(one.t) >= talk.endedAt && one.stands?.offer?.agent === plan.offer.agent &&
        one.stands.offer.fact === plan.offer.fact && plain(one.stands.offer.words) === plain(plan.offer.words))) {
        return did('one agent has a different plan: ask once about their words', () => talk.finish(turn, plan.text, { offer: plan.offer }))
      }
    }
    // They were asked about these very words, and say them again: that is what they mean, whoever else reads it. A question said again is no yes. But somebody else says "No, wait." too.
    const before = talk.past.at(-1)
    if (before?.heard && questionsIn(turn.before) && plain(before.heard) === plain(heard) && !(turn.stands.offer?.notFor && thing(heard) !== undefined) && !isYesOrNo(heard) && !isQuestion(heard) && !turn.isWhose && !isGarbled && asksWhether(heard) === undefined) {
      turn.saidTwice = true
      turn.stands = { ...turn.stands, later: undefined }
    }
    // "Yes, not a problem.", and "Yes, but not today." to "Stop, but not today?": a plain yes.
    const manners = heard.replace(NO_LIMIT, ' ').replace(/[\s,.!…–-]+$/u, ''), endsSo = plain(asksIt || turn.before).replace(/ (?:nhé|đúng không|không)$/u, '')
    const isSaidBack = Boolean(itsLimit?.said) && ` ${plain(turn.before)} `.includes(` ${plain(itsLimit!.said)} `), isToThat = isSaidBack && (wasBack || turn.second !== undefined) && ` ${endsSo}`.endsWith(` ${plain(itsLimit!.said)}`)
    const repeated = turn.second && stands.offer?.decision && repeatsLimit(heard, stands.offer.words)
    // "Yes. Tell Docs.", to what is for Shop: it is for Docs, before a full stop makes two of it, and nothing goes to Shop. They named who gets it, so it goes at once;
    // what cannot be taken back is read back for Docs first.
    const forOther = forAnother(turn)
    if (forOther) {
      // "Yes, Site and Kite.": who has it keeps it.
      const has = forOther.agents.length > 1 ? stands.offer?.notFor?.agent : undefined, instead = forOther.agents.filter((agent) => agent !== has), first = forOther.agents.length === instead.length ? stands.offer?.notFor : undefined
      const words = stands.offer?.words ?? stands.crowd?.message
      const its = stands.offer?.instead ? talk.decisions.get(stands.offer.instead) : undefined
      if (its && !its.how && forOther.isPlain && instead.length === 1 && instead[0] === its.agent) return did('it is for the one that asked, after all: it is read back for that one', () => backToIts(turn, its, words!))
      // An answer to a question of that agent's own says nothing to another.
      if (words === undefined || stands.offer?.decision !== undefined) return did('a yes, and the name of another behind it: nothing is sent, and they are asked the same once more', () => talk.finish(turn, questionsIn(turn.before) || turn.before, { ...stands, ...(turn.put && { put: turn.put }), ...(turn.second && { second: turn.second }), ...(asked && { asks: asked.id }) }))
      if (first && instead.length === 1 && instead[0] === first.agent) return did('it is for the one that has it: nothing new goes', () => talk.finish(turn, arrivedSaid({ who: [talk.nameOf(first.agent)], how: 'has' }, talk.tongue), { went: true }))
      // What cannot be undone was put to them for another.
      const isGrave = first !== undefined && talk.delivery.lasts !== undefined && !isQuestion(words) && await talk.delivery.lasts({ chosen: words }, turn.signal).catch(() => undefined) !== false
      if (turn.signal.aborted) return true
      if (!turn.second && forOther.isPlain && !isGrave) {
        const was = { earlier: turn.earlier, isOffered: turn.isOffered, heard: turn.heard, whole: turn.whole }
        // Nothing but whom it is for is said, so to that one it is a yes alone, and no reader weighs it again.
        Object.assign(turn, { earlier: words, whole: undefined, heard: talk.tongue === 'vi' ? 'Ừ.' : 'Yes.', ...(instead.length === 1 && { isOffered: true }), ...(stands.offer?.isChiefs && { isChiefs: true, isOwnVoice: talk.isOwnVoice(turn) }) })
        const tells = (to: Answering): Promise<Delivered> => talk.delivery.tell(to, { agents: instead, isById: true, message: words, words: heard, ...(instead.length > 1 && { isSure: true as const }) }), given = stands.offer && first ? await movedBy(turn, stands.offer, instead[0]!, tells) : await tells(turn)
        Object.assign(turn, { heard: was.heard, whole: was.whole })
        if (given.ok) return sentThen(turn, 'their yes is for another than it was asked for: it goes to that one', undefined, did)
        if (turn.asking) return await asks()
        Object.assign(turn, was)
      }
      return did('it is for another than it was asked for: it is read back for that one, and nothing is sent', () => turn.second ? talk.askSecond(turn, { key: keyOf(instead, words), agents: instead, words })
        : instead.length > 1 ? talk.finish(turn, crowdSaid(instead.length, words, talk.tongue), { crowd: { agents: instead, message: words, words: heard } }) : talk.finish(turn, tellSaid(talk.nameOf(instead[0]!), words, talk.tongue), { offer: { agent: instead[0]!, words, ...(first && { isMoved: true, notFor: first }) } }))
    }
    // "Yes, but ask Site to check first" puts a different job before the one read back.
    // The next yes can authorize only that first job.
    if (turn.second && stands.offer && !turn.isWhose && !isShaky(heard, turn.unsure) && !isQuestion(heard)) {
      const rest = afterYes(heard), first = heard.slice(0, heard.length - rest.length)
      const next = rest.replace(/^(?:but|nhưng) /iu, '')
      if (isYes(first) && /(?:^| )(?:first|trước)(?: |$)/u.test(plain(next))) {
        const [agent, ...more] = whomTold(next, talk.reader.agents())
        if (agent !== undefined && !more.length && agent !== stands.offer.agent) {
          const words = talk.tongue === 'vi' ? rest : next
          const phrase = rest.replace(/[.!…]+$/u, '')
          const question = talk.tongue === 'vi' ? `${phrase[0]!.toUpperCase()}${phrase.slice(1)}, đúng không?` : `Should I ${next.replace(/[.!…]+$/u, '')}?`
          return did('they want a different agent to act first: only that request is put back to them', () =>
            talk.finish(turn, question, { offer: { agent, words } }))
        }
      }
    }
    if (!isGarbled && !turn.isWhose && !/\?\s*$/u.test(heard) && (repeated || isToThat || (manners !== heard.replace(/[\s,.!…–-]+$/u, '') && isYes(manners) && isYesOrNo(manners)))) {
      turn.whole ??= heard
      const yes = tongueOf(heard, talk.tongue) === 'vi' ? 'ừ' : 'yes'
      Object.assign(turn, { heard: yes }, talk.looksLike(yes, asked, undefined))
      return await byCode(turn)
    }
    const its = stands.offer?.agent ?? turn.second?.agents[0] ?? (asked && isIdea(asked) && isAt(turn, asked) === 'said' ? turn.put?.to ?? asked.agent : undefined)
    if (its !== undefined && isWrongOne(heard) && !isGarbled && !isQuestion(heard) && !givesTo(heard, talk.reader.agents())) return did('it is for somebody else, and they did not say for whom: nothing is sent, and they are asked', () => talk.finish(turn, insteadSaid(talk.nameOf(its), talk.tongue)))
    // In one breath; behind a full stop the yes stands alone: "Yes. I'm off for lunch."
    const behind = afterYes(heard).replace(/^[\s,.;!–-]+/u, '')
    if ((turn.second || stands.offer || stands.crowd) && afterYes(heard) !== heard && !/[.!?…]\s/u.test(heard.slice(0, heard.lastIndexOf(behind))) && !isNo(heard) && !beginsNo(heard) && !isGarbled && !isQuestion(heard) && !saysWhatStays(behind, turn.before) && besideYes(behind, talk.reader.agents(), turn.before)) {
      return did('a yes, and words for somebody in the room behind it: they are asked the same once more, and nothing goes', () => talk.finish(turn, questionsIn(turn.before) || turn.before, { ...stands, second: turn.second, ...(asked && { asks: asked.id }) }))
    }
    const limited = isSaidBack && !turn.second && (turn.saidTwice || (stands.offer && agreesTo(heard, stands.offer.words))) ? undefined : itsLimit, held = limited?.said
    // "Yes, publish the guide.", to just that read back to them, is the yes.
    if (turn.second !== undefined && !isGarbled && !isYes(heard) && !isQuestion(heard) && saysWhole(heard, turn.before, namesSaid(turn.second.agents.map(talk.nameOf), talk.tongue))) {
      turn.whole ??= heard
      const yes = talk.tongue === 'vi' ? 'ừ' : 'yes'
      Object.assign(turn, { heard: yes }, talk.looksLike(yes, asked, undefined))
      return await byCode(turn)
    }
    // "Yes, but not the ones from May", to what was read back: it is another one now, with all they said before, and is read back again. So is a limit to
    // an idea that cannot be taken back.
    const ours = talk.reader.agents().map((agent) => agent.name)
    const beginsNo_ = /^\s*(?:no|nope|nah|không|thôi)(?!\p{L})/iu.test(heard), limit = held === '' ? undefined : asked && isIdea(asked) ? limitToIdea(heard, ours) : limitOf(heard)
    // "Yes, and delete the drafts.", to a question: the two are read back as one.
    // An idea with a limit that code does not know, or behind a full stop, is read back with it too: "Do it, yes?" had lost it.
    const isIdeaLimited = asked !== undefined && isIdea(asked) && Boolean(held) && !givesTo(heard, talk.reader.agents()) && !['no', 'later'].includes(saysToIdea(heard, asked, turn.put) ?? '') && (limited!.isApart || saysToIdea(heard, asked, turn.put) !== 'yes')
    const isLasting = asked !== undefined && (isIdea(asked) ? isIdeaLimited || lastingOfIdea(asked, ours) !== undefined : limit !== undefined && (/^(?:and|but|và|nhưng) /iu.test(limit) || limited?.isApart === true) && !turn.question && (lastingOf(limit, ours) ?? lastingIn(asked, asked.yes, ours)) !== undefined)
    const isPlainly = isYes(heard) || isYesOrNo(heard) || agrees_(heard) || isQuestion(heard) || stopsShort(heard) && !/ only$/u.test(plain(heard)) || takenBack(heard, asked, turn.before) || asksLater(heard) || isBusyNow(heard) || ((turn.second || isIdeaLimited) && !beginsNo_ ? ordersNext(heard) || tellsAnother(heard, turn.second?.agents ?? []) || turn.second?.agents.some((id) => plain(afterYes(heard)) === plain(talk.nameOf(id))) : mentioned(talk.reader.agents(), heard).some((one) => one.score >= NAMED))
    // A yes behind "I'd say Monday" may be to that, or to the question (decide/yesTo.ts).
    const yesIs = asked?.advice && !turn.question && !turn.put && !turn.isBack && isAt(turn, asked) === 'said' ? yesTo(asked, heard) : undefined
    const isLimited = isLasting && yesIs !== 'either' && isAt(turn, asked!) === 'said' && !turn.stands.offer && !turn.stands.crowd && (isIdea(asked!) ? afterYes(heard) !== heard || limit !== undefined : !turn.put && afterYes(heard) !== heard) && !beginsNo_
    const other = beginsNo_ && asked && !isIdea(asked) ? understood(asked, afterYes(heard)) : undefined, isOther = typeof other === 'object' && other.sure && lastingIn(asked!, other.option, ours) === undefined
    // "No, never.", "no, leave them.": that is a no.
    if (turn.second && !(isOther && !isYesOrNo(bareOption(asked!.options[other.option]!))) && !isYesOrNo(heard) && isOnlyNo(heard)) {
      turn.whole ??= heard
      const no = talk.tongue === 'vi' ? 'không' : 'no'
      Object.assign(turn, { heard: no }, talk.looksLike(no, asked, undefined))
      return await byCode(turn)
    }
    // "Delete just the doubles.", to "Should I ask Docs to delete the old list?": that is the order now, and it is read back as they said it.
    if (turn.second && !isGarbled && limited === undefined && !isPlainly && lastingOf(heard) && !isQuestion(heard) && afterYes(heard) === heard && !beginsNo_ && !ordersNext(heard) && !talk.reader.agents().some(({ id }) => hasAll(heard, talk.nameOf(id))) && (NARROWS.test(plain(heard)) || content(heard).some((word) => !content(turn.before).includes(word)))) {
      const { agents } = turn.second, decision = stands.offer ? stands.offer.decision : stands.crowd ? undefined : asked?.id
      await talk.askSecond(turn, { key: keyOf(agents, heard, decision), agents, words: heard, ...(decision !== undefined && { decision }) })
      return true
    }
    const { crowd: many_ } = stands, whom_ = many_ && held && !isGarbled && !isQuestion(heard) ? whomIn(held, limited!.before, many_.agents) : undefined
    if (many_ && whom_?.agents.length) {
      const { agents, rest } = whom_, message = rest ? `${many_.message.replace(/[\s.!…]+$/u, '')}, ${rest}` : many_.message
      // Who is named has it no more: that is a yes to what was said back.
      if (agents.length === many_.agents.length && !rest) {
        turn.whole ??= heard
        Object.assign(turn, { heard: 'yes' }, talk.looksLike('yes', asked, undefined))
        turn.stands = { ...turn.stands }
        return await byCode(turn)
      }
      turn.code.push('not for all of them: it is said back for those it is for, and nothing goes')
      if (turn.second) { await talk.askSecond(turn, { key: keyOf(agents, message), agents, words: message }); return true }
      return did('an order for fewer of them', () => agents.length === 1 ? talk.finish(turn, tellSaid(talk.nameOf(agents[0]!), message, talk.tongue), { offer: { agent: agents[0]!, words: message } })
        : talk.finish(turn, crowdSaid(agents.length, message, talk.tongue), { ...stands, second: undefined, crowd: { agents, message, words: message } }))
    }
    if (turn.second && !isGarbled && !isQuestion(heard) && otherAct(heard, turn.before) && !isOneAsked(heard, asked?.options ?? [], turn.before)) return did('another act than what was read back: nothing goes, and they are asked what instead', () => talk.finish(turn, insteadSaid(namesSaid(turn.second!.agents.map(talk.nameOf), talk.tongue), talk.tongue), { ...(asked && !isIdea(asked) && { asks: asked.id }) }))
    // "The photos, or the videos?": only their answer goes, and it is read back whole before that.
    const { things } = stands
    if (things && !isGarbled && !isQuestion(heard)) {
      const { agents, decision } = things, words = thingChosen(things, heard), its = decision === undefined ? undefined : { asks: decision }
      if (things.isNone && words === '') return did('none of it: nothing is sent', () => talk.finish(turn, sendingSaid('not gone', namesSaid(agents.map(talk.nameOf), talk.tongue), talk.tongue), its))
      if (words !== undefined) {
        await talk.askSecond(turn, { key: keyOf(agents, words, decision), agents, words, ...(decision !== undefined && { decision }) })
        return true
      }
      if (isYes(heard) || agrees_(heard)) return did('a yes to two things is none to either: they are named once more', () => talk.finish(turn, twoSaid(things.names, talk.tongue), { things, ...its }))
      if (isNo(heard) || isYesOrNo(heard)) return did('neither of the two: nothing is sent', () => talk.finish(turn, sendingSaid('not gone', namesSaid(agents.map(talk.nameOf), talk.tongue), talk.tongue), its))
      if (shares(heard, things.names.join(' '))) return did('more than which of the two: they are asked for the whole of it', () => talk.sayNotIn(turn, asked))
    }
    if (!isPlainly && (turn.second || isLimited)) {
      const { offer, crowd } = turn.stands, its = turn.put?.option ?? (yesIs === 'advice' ? asked!.advice!.option : undefined)
      const was = (crowd?.message ?? offer?.words)?.replace(/[.!…]+$/u, '') ?? (its !== undefined && !asked?.order && !isYesOrNo(bareOption(asked?.options[its] ?? 'yes')) ? asked!.options[its]!.replace(/[.!…]+$/u, '') : talk.tongue === 'vi' ? 'Có' : 'Yes')
      // "No, June.", to "but only the ones from May?": June takes the place of May, and it is read back so.
      const now = turn.second && offer && asked && !isIdea(asked) && offer.decision === asked.id ? limitNow(offer.words, withJoin(turn), `${asked.question} ${asked.spoken} ${asked.options.join(' ')}`, true) : undefined
      if (now !== undefined && /, /u.test(offer!.words)) return did('another limit than the one that was read back: it takes the place of that one, and is read back', () => talk.asLimited(turn, asked!, now))
      const rest = afterYes(heard)
      const agents = turn.second?.agents ?? [turn.put?.to ?? asked!.agent]
      // "No, with the video", to "without the video": the two together would say both.
      if (limit !== undefined && !(beginsNo_ && limitOf(was) !== undefined) && !(beginsNo_ && was.includes(', '))) {
        const two = turn.second && !beginsNo_ && lastingOf(was) && !saysWhatStays(heard, was) ? otherThing(was, limit, talk.tongue) : undefined, of = offer?.decision
        if (two) return did('another thing than what was read back, and it cannot be taken back: which of the two is asked', () => talk.finish(turn, twoSaid(two.names, talk.tongue), { things: { agents, ...two, ...(of !== undefined && { decision: of }) }, ...(of !== undefined && { asks: of }) }))
        const decision = offer ? offer.decision : crowd ? undefined : asked?.id, words = isYesOrNo(was) ? withLimit(was, limit) : withChange(was, limit)
        // Their words alone give no order, and the old one is not what they want.
        if (words === undefined) return did('they change what was read back, and what it is now is not clear: they are asked for the whole of it', () => talk.sayNotIn(turn, asked))
        // "Yep, send it.": it says no more than what stands there.
        if (words !== was) {
          await talk.askSecond(turn, { key: keyOf(agents, words, decision), agents, words, ...(decision !== undefined && { decision }) })
          return true
        }
      }
      // "No, the ones from May.": it is not that, and what it is nobody can tell.
      if (turn.second && beginsNo_ && !isOther && !amends(heard, turn.before)) return did('a no to what was read back, with something else: nothing is sent, and they are asked what instead', () => talk.finish(turn, insteadSaid(talk.nameOf(agents[0]!), talk.tongue), { ...(asked && !isIdea(asked) && { asks: asked.id }) }))
      // "Yes, mum.": to somebody else, or to nobody can tell what. It is asked as it was.
      if (turn.second && !beginsNo_ && rest !== heard) return did('a yes with something else beside it, to what cannot be taken back: it is asked once more', () => talk.finish(turn, turn.before, { ...turn.stands, ...(turn.put && { put: turn.put }) }))
    }
    const sentLast = talk.past.findLast((one) => one.heard !== ''), hasSent = sentLast?.sent !== undefined && turn.since - Date.parse(sentLast.t) < CHANGE_MS
    // "Tell him no.", to what one has just asked, is that no: it had gone there in these very words, and "say yes" was asked back. Right after something
    // went to another, "him" may be that one.
    const relayed = asked && !hasSent && !turn.question && !turn.put && !turn.isBack && isAt(turn, asked) === 'said' && !turn.stands.offer && !turn.stands.crowd && !turn.stands.again && !turn.stands.opens ? passes(heard) : undefined
    if (relayed !== undefined && (isYesOrNo(relayed) || holdsBack(relayed))) {
      turn.whole ??= heard
      turn.code.push('they have a yes or a no said to the one that asks: that is their answer')
      // "Tell him yes?" is no clear yes either, and its mark goes with it. Of "tell him okay?" the "okay" is the answer, and no wish for their nod as in
      // "tell him yes, okay?".
      const words = unasked(heard) !== heard && endsAsking(`say ${relayed}?`) ? `${relayed}?` : relayed
      // It is said to the one that asks, and so to its question, whatever Chief would do. "Tell him yes", where that is to do what Chief would not, is said back.
      const its = asked!.advice && takes(asked!)
      if (its !== undefined && its !== asked!.advice!.option && isYes(relayed)) return did('that is what Chief had said it would not do: it is said back first', () => talk.sayBack(turn, asked!, { option: its, sure: false }))
      Object.assign(turn, { heard: words, ...(asked!.advice && { asked: { ...asked!, advice: undefined } }) }, talk.looksLike(words, asked, undefined))
      return await byCode(turn)
    }
    // An idea of Chief's own: nobody waits for it, so a no to it is told to nobody, and whoever they give it to has it.
    // A question about the idea can leave it near, without putting the pitch to them again.
    const atIdea = asked && isIdea(asked) ? isAt(turn, asked) : undefined
    // "So you don't need that one any more?" "Yes." is to that, and no yes to the idea.
    const isToNeeded = turn.stands.leaves !== undefined && (agrees_(heard) || isNo(heard))
    const idea = asked && !isToNeeded && !turn.question && !turn.isBack && (atIdea === 'said' || (atIdea === 'near' && dropsForNow(heard))) && !turn.stands.offer && !turn.stands.crowd && !turn.stands.again && !turn.stands.opens && !isQuestion(heard) && !isShaky(heard, turn.unsure) && !saysBye(heard) && !saysBye(turn.whole ?? '') && !hadEnough(heard, asked) && !wantsQuiet(heard) ? asked : undefined
    if (idea) {
      // "Yes. But Yes.": of the limit nothing was heard but that there is one.
      if (held === '') return did('a yes to an idea, and a limit nobody heard: it is asked back, and nothing goes', () => talk.askOptions(turn, idea))
      const given = givesTo(heard, talk.reader.agents()), says = given ? undefined : saysToIdea(heard, idea, turn.put)
      // "Docs could do it" is a remark, and no order yet.
      if (given?.isRemark) return did(`Chief's own idea, and ${talk.nameOf(given.agent)} could have it: that is asked back`, () => talk.finish(turn, giveSaid(talk.nameOf(given.agent), talk.tongue), { asks: idea.id, put: { of: idea.id, option: idea.yes ?? 0, how: 'back', to: given.agent } }))
      if (!given && !says && turn.put?.option === (idea.no ?? 1) && isYesOrNo(heard)) return did('they were asked whether it is left, and this is no plain yes to that', () => talk.askOptions(turn, idea))
      // "Sounds good but wait" is a wait, as "hold on" is.
      const wait = says === 'later' ? waitBehind(heard) : undefined
      if (wait !== undefined) {
        Object.assign(turn, { heard: wait }, talk.looksLike(wait, asked, undefined))
        return await byCode(turn)
      }
      if (turn.put?.to !== undefined && says === 'no') return did('not that one: the idea itself is put again', () => talk.finish(turn, questionsIn(idea.spoken) || idea.spoken, { asks: idea.id }))
      const whom = given ?? (says === 'yes' && turn.put?.to !== undefined ? { agent: turn.put.to } : undefined)
      if (!whom && !says && !turn.put && likesIdea(heard) && !isYesOrNo(heard)) return did("Chief's own idea, and they like it, or leave it to Chief: it is said back once", () => talk.sayBack(turn, idea, { option: idea.yes ?? 0, sure: false }))
      // "Just a moment" is for whatever stands before them (below), and "not yet" no moment.
      if (says === 'later' && (!isWait(heard) || /(?:^| )yet(?= |$)/u.test(plain(heard)))) {
        const now = talk.now(), until = seasonIn(heard, now) ?? enoughUntil(heard, now), isNamed = whenIn(heard, now) !== undefined || until - now > 2 * 60 * 60_000
        talk.decisions.close(idea.id, 'later', { until: talk.iso(until), ...theirTime(turn, until) }, 'they want it another time')
        talk.table = undefined
        return did("Chief's own idea, and they want it another time: it is put off", () => talk.finish(turn, (isNamed ? thenSaid : hoursSaid)(until, now, talk.tongue), { goesOn: true }))
      }
      const gone = whom ? await talk.delivery.entrust(turn, idea.id, whom.agent) : says === 'yes' || says === 'no' ? await talk.delivery.choose(turn, says === 'yes' ? idea.yes ?? 0 : idea.no ?? 1) : undefined
      if (turn.asking) return await asks()
      if (gone?.ok) return sentThen(turn, whom ? `Chief's own idea, and they give it to ${talk.nameOf(whom.agent)}` : says === 'yes' ? "Chief's own idea, and they want it done" : "they want none of Chief's idea: it is closed, and nobody is told", turn.rest || undefined, did)
      if (gone?.over) return isOver(gone.over)
      if (gone && !gone.ok && gone.unsaid && await talk.askUnheard(turn, idea, whom?.agent)) return true
    }
    // "Sure. Just": they broke off behind their answer. It is said back in one go, and nothing goes on the half of it: to a question of an agent's that had been "And
    // just?" after nine seconds, and "yes, but only" was sent as it stands (2026-12-30).
    const half = breaksOff(heard, asked && [...asked.options, ...asked.options.map(bareOption)])
    if (half !== undefined && turn.stands.opens) {
      Object.assign(turn, { heard: half }, talk.looksLike(half, asked, undefined))
      return await byCode(turn)
    }
    if (half !== undefined && asked && !turn.question && !turn.stands.offer && isAt(turn, asked) === 'said') {
      const choice = understood(asked, half, turn.put, turn.before, turn.isBack)
      // "Yes, but only", "okay, and": what they want less of it, or more, is missing, and a yes to the whole would leave it out.
      const rest = heard.slice(heard.toLowerCase().indexOf(half.split(' ').at(-1)!) + half.split(' ').at(-1)!.length).replace(/^[\s,.;:!…–-]+/u, '')
      if (typeof choice === 'object' && new RegExp(`^(?:and|và|${LIMIT}|if|when|khi|nếu)(?= |$)`, 'u').test(plain(rest))) return did('half of a limit: they are asked for all of it, and no yes sends anything', () => talk.finish(turn, halfHeard(rest, talk.tongue), { asks: asked.id }))
      if (typeof choice === 'object') return did('they broke off behind their answer: it is said back, and nothing goes', () => talk.sayBack(turn, asked, { ...choice, sure: false }))
    }
    if (half !== undefined && turn.stands.offer && turn.before.endsWith('?')) return did('they broke off behind their answer: they are asked again, and nothing goes', () => talk.finish(turn, questionsIn(turn.before), turn.stands))
    // A yes with a limit never goes as a yes alone. To what Chief had said back it is said back once more, with the limit in it. To an agent's own
    // question it goes whole, in their own words, where they said it in one breath: behind a full stop there was a pause, and there words get lost.
    // "Yes. But is Shop done?": to what Chief had asked, that is no yes either.
    const isAsk = isQuestion(heard) && !(limited && hangs(limited.said))
    if (limited && isAsk && asksIt && (turn.second || stands.offer || stands.crowd || stands.again || stands.leaves) && !ordersNext(heard)) return did('a yes, and a "but" that asks: they are asked again, and nothing goes', () => talk.finish(turn, turn.second ? turn.before : asksIt, stands))
    const isElsewhere = isAsk || isBusyNow(heard) || asksLater(afterYes(heard)) || takenBack(heard, asked, turn.before) || beforeDoubt(heard) !== undefined || isNo(piecesOf(heard).at(-1) ?? '') || ordersNext(heard)
    if (limited && held && !turn.question && !isElsewhere && isHalfLimit(held, ours)) return did('half of a limit: they are asked for all of it, and no yes sends anything', () => talk.finish(turn, halfHeard(held, talk.tongue), { ...(asked && !isIdea(asked) && { asks: asked.id }) }))
    // A yes to "Could you say the whole message again?" says nothing of it: what was asked is put again.
    if (asked && !isIdea(asked) && asksHalf(turn.before) && isYesOrNo(heard) && !isNo(heard)) return did('a yes to half of their limit: nothing goes, and it is put again', () => talk.finish(turn, asked.spoken, { asks: asked.id }))
    // "When Shop is done.", to "I only heard: when shop. Could you say the whole message again?": the yes is the one they said before it.
    if (asked && !isIdea(asked) && !turn.question && asksHalf(turn.before) && afterYes(heard) === heard && !/\?\s*$/u.test(heard) && (LIMITS.test(plain(heard)) || hangs(heard)) && !isHalfLimit(heard, ours)) {
      const isVi = talk.tongue === 'vi', but = /^(?:not|đừng|không) /u.test(plain(heard)) ? (isVi ? 'nhưng ' : 'but ') : ''
      const words = `${isVi ? 'Ừ' : 'Yes'}, ${but}${heard.charAt(0).toLowerCase()}${heard.slice(1)}`
      return did('the rest of their limit: it is said back whole, and nothing goes', () => talk.finish(turn, tellSaid(talk.whoHas(asked.id), words, talk.tongue), { offer: { agent: asked.agent, words, decision: asked.id } }))
    }
    if (limited && held !== undefined && yesIs !== 'either' && (wasBack || asksHalf(turn.before) || limited.isApart || held === '') && !turn.question && !isElsewhere) {
      const why = 'a yes with a limit: it is said back once, and nothing goes', join = (words: string): string => `${words.replace(/[\s.!…,;]+$/u, '')}, ${held.charAt(0).toLowerCase()}${held.slice(1)}`
      if (stands.offer && held) return did(why, () => talk.finish(turn, tellSaid(stands.offer!.decision ? talk.whoHas(stands.offer!.decision) : talk.nameOf(stands.offer!.agent), join(stands.offer!.words), talk.tongue), { ...stands, second: undefined, offer: { ...stands.offer!, words: join(stands.offer!.words) } }))
      if (stands.crowd && held) return did(why, () => talk.finish(turn, crowdSaid(stands.crowd!.agents.length, join(stands.crowd!.message), talk.tongue), { ...stands, second: undefined, crowd: { agents: stands.crowd!.agents, message: join(stands.crowd!.message), words: join(stands.crowd!.message) } }))
      const less = stands.again && stands.again.length > 1 && held ? whomIn(held, limited.before, stands.again.map(({ agent }) => agent)) : undefined
      if (less?.agents.length && !less.rest) return did('not again for all of them', () => talk.finish(turn, asksIt, { ...stands, again: stands.again!.filter(({ agent }) => less.agents.includes(agent)) }))
      if (stands.again && stands.again.length > 1 && held) return did('a yes with a limit to words for several agents: nothing is sent', () => talk.finish(turn, SAID.unsaid[talk.tongue], { goesOn: true }))
      if (stands.again?.length === 1 && held) {
        const [{ agent, text, decision }] = stands.again as [Again], were = (decision && talk.decisions.get(decision)?.words) || text.split('\n')[0]!
        return did(why, () => talk.finish(turn, tellSaid(talk.nameOf(agent), join(were), talk.tongue), { offer: { agent, words: join(were), ...(decision && { decision }) } }))
      }
      if (asksIt && (stands.offer || stands.crowd || stands.again || stands.leaves)) return did(why, () => talk.finish(turn, asksIt, stands))
      // "Yes. But it for me.": no agent could make anything of that, so it was read back and then refused at their yes to it (2026-12-30).
      if (asked && !isIdea(asked) && held && !saysWhat(heard)) return did('a yes with a limit that says nothing', () => talk.sayNotIn(turn, asked))
      if (asked && !isIdea(asked) && held) return did(why, () => talk.finish(turn, tellSaid(talk.whoHas(asked.id), heard, talk.tongue), { offer: { agent: asked.agent, words: heard, decision: asked.id } }))
      if (asked && !isIdea(asked)) return did('half of a limit: they are asked for all of it, and no yes sends anything', () => talk.finish(turn, halfHeard(heard.slice(limited.before.length), talk.tongue), { asks: asked.id }))
    }
    // To "Got a minute? I have an idea about the reminders." they want to hear it, in whatever words: "what idea?", "which reminders?", "really?".
    const [brought] = turn.stands.opens?.length === 1 ? talk.openOf(turn.stands.opens).filter(isIdea) : []
    // "Give it to Docs" and "yes, do it tonight" are to what they have not heard yet: it is put, and nothing goes.
    if (brought && (wantsIdea(heard, brought.topic) || asksForIdea(heard) || givesTo(heard, talk.reader.agents()) !== undefined || saysOfIdea(heard) === 'yes')) {
      return did('they want to hear the idea that Chief had come for', async () => { turn.spoken = true; await talk.bring([brought], SAID.settled[talk.tongue], { turn, answers: turn.id, from: turn.step }) })
    }
    // "Any ideas?": the one that is open is put, or the next that was checked. With a question of an agent's before them, or talked of, it is what Chief thinks of that.
    const isOfAsked = asked !== undefined && !isIdea(asked) && !wantsNew(heard) && (isAt(turn, asked) === 'said' || talk.matterOf(turn)?.decision === asked.id)
    if (asksForIdea(heard) && !isOfAsked && !turn.stands.opens) {
      const others = talk.decisions.open().filter((d) => isIdea(d) && d.id !== asked?.id)
      return did('they ask for an idea: the one that is open, or the next that Chief has thought up and checked', async () => {
        const one = others[0] ?? await talk.ideas?.next().catch(() => undefined)
        if (turn.signal.aborted) return
        if (!one || one.id === asked?.id) {
          const at = one ? undefined : talk.ideas?.when?.()
          turn.wished = true
          return await talk.finish(turn, at === undefined ? IDEA_SAID.none[talk.tongue] : ideaLater(at, talk.now(), talk.tongue), asked ? { asks: asked.id } : {})
        }
        turn.spoken = true
        await talk.bring([one], IDEA_SAID.none[talk.tongue], { turn, answers: turn.id, from: turn.step })
      })
    }
    // "Yes. Enough for now.": the answer is heard by itself, and nothing comes after it. "Enough for now" alone, to the first of several, came back as
    // "So keep separate builds?", and "let's leave it there" was sent as that no (2026-12-30). Right after "Sent!" a "stop" may be to that.
    const answer = turn.isLast ? undefined : beforeEnough(heard)
    if (answer !== undefined && hadEnough(heard.slice(answer.length), asked)) {
      const choice = asked && understood(asked, answer, turn.put, turn.before, turn.isBack)
      if ((asked && isYesOrNo(answer)) || isOrder(answer) || (typeof choice === 'object' && choice.sure)) {
        turn.isLast = true
        turn.whole ??= heard
        turn.code.push('they answer, and have had enough after that')
        Object.assign(turn, { heard: answer }, talk.looksLike(answer, asked, undefined))
        return await byCode(turn)
      }
    }
    const isToSent = hasSent && saysStop(heard) && hushed !== 'said'
    const isEnough = hushed === 'said' || hadEnough(heard, asked) || (answer !== undefined && hadEnough(heard.slice(answer.length), asked) && (saysThanks(answer) || isGlad(answer) || isYesOrNo(answer)))
    // "Give me a minute." "Not now."
    const isPut = turn.stands.opens !== undefined || (turn.stands.tells === true && talk.owesRest())
    if (!turn.isLast && !turn.isAfterStop && !isToSent && !wantsQuiet(heard) && (isEnough || (isPut && !turn.stands.opens && (isAtIt(heard) || shortOf(heard) === 'later')) || (asked && talk.queue.length && isAtIt(heard) && whenIn(heard, talk.now()) === undefined && optionOf(asked.options, heard) === undefined))) {
      const { offer, crowd, again } = turn.stands, n = talk.waits().length, isUnsent = (offer ?? crowd ?? again) !== undefined
      talk.queue = []
      // "Not now. How is Docs?" is to all of what waits, and they are there still.
      if (turn.rest) {
        turn.code.push('they want none of what waits now, and what they said after that is heard by itself')
        talk.table = undefined
        return await restThen(turn)
      }
      if (talk.talking) talk.talking.isLater = true
      // A no to "Got a minute?" is until their next break. Of the introduction they want no more: what waits comes by itself then.
      const until = enoughFor(heard, talk.now()), off = !isPut || until !== undefined ? { busy: until ?? talk.now() + BUSY_MS } : { notNow: true as const, ...(!turn.stands.opens && { told: [REST] }) }
      return did('they have had enough for now: the talk is over, and what waits stays as it is', () => talk.finish(turn, isPut ? SAID.busy[talk.tongue] : [isUnsent ? SAID.unsaid[talk.tongue] : '', asked && !isIdea(asked) ? stillOpenSaid([...new Set([asked, ...asked.also ?? []].map(({ agent }) => talk.nameOf(agent)))], talk.waits().filter(({ id }) => id !== asked.id).length, hasSent || isUnsent, talk.tongue) : n ? leftSaid(n, asked !== undefined, talk.tongue) : isUnsent ? '' : BYES[talk.tongue][talk.byes++ % BYES[talk.tongue].length]].filter(Boolean).join(' '), { ends: true, ...off, asks: asked?.id }))
    }
    if (!turn.put && !turn.isBack && await talk.ofTooks(turn, did)) return true
    // "Yes. You know what?", to what was just said back: the yes is to that, and what comes after it is heard by itself.
    const [, first, then] = turn.rest === undefined ? /^\s*([^.!?…]+)[.!?…]+\s+(\S[^]*)$/u.exec(heard) ?? [] : [], isBack = turn.stands.offer ?? turn.stands.crowd ?? turn.stands.again ?? turn.stands.leaves ?? (turn.put?.how === 'back' || undefined)
    // "Yes. Wait, no.", "go ahead. I'm not sure", "yes. Only for the US": what comes after it turns it, or belongs to it.
    if (first && then && isBack && agrees_(first) && !turnsYes(heard, then, asked, turn.before)) {
      turn.whole ??= heard
      turn.rest = BEGINS_ANEW.test(plain(then)) || stopsShort(then) ? '' : then
      turn.code.push(turn.rest ? 'a yes to what was said back, and more after it' : 'a yes to what was said back, and the beginning of something else')
      turn.heard = first
      return await byCode(turn)
    }
    // "Uh-huh" is a yes right after a question of Chief's, the first time and the second. After anything else nobody has spoken.
    if (isBareHum(heard) && !turn.stands.opens && !questionsIn(turn.before)) return did('a hum, and nothing was asked: as if nobody had spoken', () => talk.leave(turn, { as: 'heard' }))
    // "Was that a yes?", "Should I ask Gusto which one it was?": they had asked nobody (2026-12-31).
    if (thinksAloud(heard) && !isOrder(heard) && !turn.second && !turn.earlier && afterYes(heard) === heard && !asked?.options.some((one) => content(one).length > 0 && hasAll(heard, one))) return did('they think aloud, and ask nobody: as if nobody had spoken', () => talk.leave(turn, { as: 'heard' }))
    // "Later. How many orders came in?": only the first of it was answered (2026-12-30).
    const two = asked && turn.rest === undefined && !turn.question && !turn.put && !turn.isBack && isAt(turn, asked) === 'said' && !isBack && !isShaky(heard, turn.unsure) ? thenElse(heard, asked) : undefined
    if (two) {
      turn.whole ??= heard
      Object.assign(turn, { heard: two.first, rest: two.then }, talk.looksLike(two.first, asked, undefined))
      turn.code.push('what they say to that, and what they say after it, are heard each by itself')
      if (await byCode(turn)) return true
      // The first of it is done, and the model has the rest.
      if (turn.rest === '') return false
      // Nor was that for code: the model has it whole.
      Object.assign(turn, { heard, rest: '' }, talk.looksLike(heard, asked, undefined))
      return false
    }
    // "Yes, but only for the team.", where Chief had said that it would keep it closed: to opening it, or to that? No model is asked which.
    if (yesIs === 'either' && !isBack && !isQuestion(heard) && askedBehindYes(heard) === undefined) {
      return did('that may be to the question, or to what Chief had said that it would do: nothing is sent, and they are asked which', () => talk.askOptions(turn, asked!, true))
    }
    const elsewhere = (): Promise<true> => did('they have answered it at another computer: nothing is sent', () => talk.finish(turn, SAID.elsewhere[talk.tongue]))
    /** Chief says that it is done with this. What they had been asked before it is not before them any more: a yes to that was one to the question. */
    const aside = (text: string): Promise<void> => setAside(turn, text, asked)
    // What they turn down is what Chief asked last, whatever that was, and what stood before it waits on and hears nothing. "Shall I tell Docs: …?"
    // "Never mind.", and the agent of the question before that was told that it is not needed any more (chiefWalk.e2e.ts, seed 214, 2026-12-29).
    const { offer: offered, crowd: many, whose: ofTheirs, again: lost, rest: others_, later: off, leaves: needed } = turn.stands, back = offered ?? many ?? ofTheirs ?? lost ?? others_ ?? off ?? needed
    const isExact = asked !== undefined && optionOf(asked.options, heard) !== undefined, namesIt = asked !== undefined && namesThing(heard, `${asked.question} ${asked.options.join(' ')} ${asked.topic ?? ''}`)
    // "Don't send that to Shop.", "Cancel that request to Shop.": with the name of who was to get it, it is that no as well. Of another agent it is not.
    const whose_ = [offered?.agent, ...many?.agents ?? []], toThem = mentioned(talk.reader.agents(), heard).filter(({ agent }) => whose_.includes(agent.id)), offWords = withoutWhom(heard, toThem.map((one) => one.heard)), isOffForIt = toThem.length > 0 && !NOT_OF_IT.test(offWords) && (drops(offWords) || wantsNone(offWords))
    const isDropped = drops(plain(heard)) || isOffForIt || (asked !== undefined && !namesIt && letsGo(heard, asked) !== undefined)
    if (back && !needed && (!isNo(heard) || drops(plain(heard))) && isDropped && !(offered && agreesTo(heard, offered.words)) && !(isExact && offered?.decision === asked?.id)) {
      turn.whole ??= heard
      turn.code.push('they turn down what Chief asked last: that is a no to it')
      const no = talk.tongue === 'vi' ? 'không' : 'no'
      Object.assign(turn, { heard: no }, talk.looksLike(no, asked, undefined))
      return await byCode(turn)
    }
    // Of what it asked otherwise, as "Say that once more?", nothing is asked again: a yes has the question of before put to them.
    // With nothing else before them it is no other question's either: "No." to "Say it once more?" had that very sentence again (chief-check, 2026-12-30).
    const isAgain = (!asksHalf(turn.before) && asksThemAgain(turn.question ?? (asked && !turn.before.endsWith(SAID.instead[talk.tongue]) ? '' : turn.before))) || (!turn.question && (!asked || isIdea(asked)) && asksHalf(turn.before))
    if ((isAgain && isNo(heard)) || ((turn.question || (turn.put && turn.put.how !== 'view')) && !back && drops(plain(heard)) && !isExact)) {
      return did('they turn down what Chief asked last: nothing is before them any more, and what stood before that waits on', () => aside(SAID.okay[talk.tongue]))
    }
    const stood = asked || !turn.stands.left ? undefined : talk.decisions.get(turn.stands.left)
    if (stood && isOpen(stood) && stood.how !== 'later' && namesThing(heard, `${stood.question} ${stood.options.join(' ')} ${stood.topic ?? ''}`)) {
      turn.code.push('they name what stood before them: it is before them again')
      talk.table = { id: stood.id, at: talk.now() }
      Object.assign(turn, { asked: stood, table: stood.id }, talk.looksLike(heard, stood, undefined))
      return await byCode(turn)
    }
    if (stood && isOpen(stood) && stood.how !== 'later' && (isYesOrNo(heard) ? !TAKES_NOTE.test(plain(heard)) || SAYS_YES.test(plain(heard)) : typeof understood(stood, heard) === 'object')) {
      turn.spoken = true
      return did('that would answer what stood before them until they turned down what Chief asked last: it is put to them again', () => talk.bring([stood], SAID.settled[talk.tongue], { turn, answers: turn.id, from: turn.step }))
    }
    // They let go of what they were asked. It is no order, no end of a project, and nothing to be asked about.
    if (turn.stands.leaves && agrees_(heard) && !isShaky(heard, turn.unsure)) {
      // A yes to what they were asked is that, whoever else reads it: the same question had come back for ever.
      turn.isOffered = true
      return did('it is not needed any more: it closes, and its agent is told so', () => letGo(turn, turn.stands.leaves!))
    }
    if (turn.stands.leaves && isNo(heard) && asked) {
      talk.lean.delete(asked.id)
      return did('it is still needed: it is put to them again', () => talk.finish(turn, asked.spoken, { asks: asked.id }))
    }
    // "No, I meant white", as what comes next is before them already: that is for the one they had just answered.
    const newest = lastBut(), last = newest?.heard ? newest : byTime().findLast((one) => one.heard !== '' && !onlyNo(one.heard)), ago = turn.since - Date.parse(last?.t ?? ''), to = last?.sent && ago < CHANGE_MS && !turn.stands.again ? took({ ...last, sent: last.sent.filter((one) => !one.asks && !isChange(one.went ?? '')) }) : []
    // They have said nothing since it was sent: what was put to them in that minute may not be what they speak of.
    const isFirst = asked !== undefined && to.length > 0 && ago < 60_000
    if (to.length && (asked && isAt(turn, asked) ? isFirst && startles(heard) && (saysWait(heard) || last?.stands?.asks === asked.id) : saysWait(heard))) return did('they say wait, right after something went: nothing goes, and Chief listens for what comes', () => talk.leave(turn, { as: 'heard' }))
    // [heard] is without its first "oh".
    if (asked && isAt(turn, asked) && isNoAfterAll(heard) && !isDismay(whole)) { Object.assign(turn, { whole, heard: 'No.' }); return await byCode(turn) }
    if (asked && isAt(turn, asked) && isFirst && isDismay(whole)) return did('something is wrong, of what went or of what they were asked: that is no answer, and they are asked again', () => talk.finish(turn, asked.spoken, { asks: asked.id }))
    const twin = to.length === 1 && !(asked && isAt(turn, asked)) && !turn.second && !turn.question ? otherMeant(heard, to[0]!, talk.reader.agents()) : undefined, wrong = twin && last!.sent!.find((one) => one.agent === to[0] && one.went && !isChange(one.went))
    if (wrong) return await goesToOther(turn, { agent: twin!, first: to[0]!, words: wrong.went!, id: wrong.id }, did)
    const change = changeOf(heard, { agents: to, decision: talk.decisions.all().findLast((d) => d.how === 'said' && to.includes(d.agent) && (d.called ?? '') >= last!.t) }, asked && isAt(turn, asked) ? asked : undefined, isFirst, talk.nameOf, talk.tongue)
    if (change) {
      const { agents, words, said } = change
      // Taking back what went is an order, and so is what they want in its place: what cannot be undone is read back all the same.
      const how = await howToStop(turn)
      if (how === 'others') return isRooms(turn, did)
      if (how === 'goes' && (change.isStop || (change.isSure && await talk.delivery.whole(turn, change.of ?? { agents, words }) === undefined))) {
        const stop = change.isStop ? await stops(turn, agents, last!.sent!.map(({ id }) => id), { isNow: lasts(last!) }) : undefined
        if (!change.isStop) await talk.delivery.takeBack(turn, agents, words)
        if (asked) talk.queue = [asked.id, ...talk.queue.filter((id) => id !== asked.id)]
        return did('they change what was just sent: that agent is told at once', () => talk.finish(turn, stop?.said ?? '', { ...stop?.stands, ...(asked && { goesOn: true }) }))
      }
      return did('they change what was just sent: they are asked, by name, whether that agent is told', () => talk.finish(turn, said, { ...(agents.length === 1 ? { offer: { agent: agents[0], words, ...(asked && { goesOn: true }) } } : { crowd: { agents, message: words, words: heard } }), ...(asked && { asks: asked.id }) }))
    }
    const isTwice = (agent: string, words: string): boolean => {
      if (!talk.isTwice(turn, agent, words)) return false
      turn.code.push('they were asked whether to tell that agent, and said neither yes nor no: code does not ask it again, and the model has all of the talk')
      return true
    }
    // They hand it to somebody: the agent that asks settles it with them, and has that in their own words.
    const handed = asked && !isIdea(asked) && (!turn.stands.offer || turn.stands.offer.agent === asked.agent) ? handsTo(heard, asked, (name) => { const all = mentioned(talk.reader.agents(), name); return all.length ? all.some((one) => one.agent.id === asked.agent) ? 'asker' : 'other' : undefined }) : undefined
    if (asked && handed) {
      const why = isShaky(heard, turn.unsure) ? 'one of these words may have been heard wrong' : isAt(turn, asked) ? undefined : 'it may be to what Chief had asked before something else came in between'
      if (why && isTwice(asked.agent, heard)) return false
      if (why) return did(`${why}: they are asked, and nothing is sent`, () => talk.finish(turn, tellSaid(talk.nameOf(asked.agent), heard, talk.tongue), { offer: { agent: asked.agent, words: heard, decision: asked.id }, asks: asked.id }))
      const went = await talk.delivery.handOver(turn, asked.id)
      if (turn.asking) return await asks()
      if (went.ok) return did('they hand it to somebody: that is their answer, and the agent that asks settles it', () => talk.finish(turn, turn.sent.some((one) => one.ok) ? handedSaid(talk.nameOf(asked.agent), handed, talk.tongue) : '', { goesOn: true }))
      if (went.over) return isOver(went.over)
    }
    // With nothing before them it is the one they name, where only one of those that wait has that. Right after "sent" it may be to that.
    const over = asked ? [asked] : talk.decisions.open().filter((d) => shares(heard, d.topic ?? '') && letsGo(heard, d) === 'now'), left = over.length === 1 ? over[0] : undefined
    const isAgreed = left !== undefined && ((turn.put?.option !== undefined && turn.put.option === leaving(left)) || (turn.question !== undefined && saysNot(turn.question)))
    const goes = left && optionOf(left.options, heard) === undefined && (!isFirst || shares(heard, left.topic ?? '')) ? letsGo(heard, left, isAgreed) : undefined
    // "It's not needed any more, wait, no" takes it back, and "…, never mind" says it twice.
    const end = piecesOf(heard).at(-1) ?? ''
    if (left && goes && yesToDrop(heard, left.question) !== 'yes' && !(takenBack(heard, left) && letsGo(end, left) === undefined)) {
      const isTold = talk.lean.has(left.id), another = !isTold && saysDone(heard) && takenFor({ ...left, topic: left.topic ?? left.question }, left.agent, talk.decisions.all(), talk.now()) ? anotherSaid(left.spoken, talk.tongue) : undefined
      // "Not needed any more, but ask me later": they end in something else than that.
      const endsElse = beforeDoubt(heard) !== undefined || (end !== plain(heard) && (asksLater(end) || asksAgain(end) || wantsTime(end, left)))
      // Something else came in between, and they name nothing: they are asked by its name.
      const isFar = asked !== undefined && !isTold && (isAt(turn, asked) === undefined || isAside(turn, asked)) && !shares(heard, `${left.topic ?? ''} ${left.question}`)
      if (!another && !isFar && !endsElse && !isShaky(heard, turn.unsure) && (goes === 'now' || isTold || isIdea(left))) return did('they let go of it: it closes, and its agent is told that it is not needed, or settled already', () => letGo(turn, left.id))
      talk.lean.add(left.id)
      if (another) return did('they take it for the one like it that they settled: what this one is comes once more', () => talk.finish(turn, another, { asks: left.id }))
      return did(isFar ? 'they let go of something, and it was asked a while ago: they are asked about it by name' : 'it sounds solved: they are asked once whether it is still needed', () => talk.askNeeded(turn, left))
    }
    // One waits for them in its app, and they were told so in no words of code's, or not yet: a yes is to that, and met silence (2027-01-01).
    if ((!asked || asked.isAtKeyboard) && !turn.question && !turn.put && !turn.second && !putsOwn(turn.stands) && !turn.before.includes('?') && SAYS_YES.test(plain(heard)) && isYesOrNo(heard) && isYes(yesOrNoIn(heard) ?? heard) && !talk.past.at(-1)?.sent?.some(({ ok }) => ok)) {
      const waiting = talk.decisions.open().filter((d) => d.isAtKeyboard && !isIdea(d)).flatMap((d) => talk.reader.agent(d.agent) ?? []), told = mentioned(waiting, turn.before).map(({ agent }) => agent)
      const there = (turn.before ? told : waiting).flatMap(({ id, app }) => (app === undefined ? [] : [{ name: talk.nameOf(id), app }]))
      if (there.length) return did('a yes, and what waits is answered in its app: nothing is sent, and they hear where', () => talk.finish(turn, areThereSaid(there, talk.tongue)))
      // "One thing waits for you." names nobody: they hear who that is.
      const apps = waiting.flatMap(({ id, app }) => (app === undefined ? [] : [{ who: [talk.nameOf(id)], app }]))
      if (apps.length && !told.length && WAITS_FOR_YOU.test(turn.before) && talk.decisions.open().every((d) => d.isAtKeyboard || isIdea(d))) return did('a yes to what waits, and that is answered in its app: they hear who it is and where', () => talk.finish(turn, leaveSaid(apps, talk.tongue)))
      // Several in Harness, each at its own screen: as to one of them.
      if (told.length) return did('a yes to what is answered at its own screen: nothing is sent', () => talk.finish(turn, SAID.okay[talk.tongue]))
    }
    // "Okay", "great", with nothing asked: they heard it.
    // "I'll ask again in an hour." "Yes." "Yes.": two had met silence, and they thought that something had gone (2027-01-01). Only right behind that, and with nothing else open.
    const isYesToNone = !asked && YES_ALONE.test(plain(heard)) && !turn.stands.offer && !turn.second && !turn.sent.length && !turn.before.includes('?') && AGAIN_THEN.test(turn.before) && !talk.decisions.open().length
    const putOff_ = isYesToNone ? talk.decisions.all().findLast((d) => isOpen(d) && !isIdea(d) && d.how === 'later' && d.until !== undefined && talk.now() - Date.parse(d.called ?? d.t) < TABLE_MS) : undefined
    if (putOff_ && ((await talk.oddsOf(turn)) ?? 0) >= 0) return did('a yes, and what it could be to was put off: they hear that nothing waits for it, and when that is asked again', () => talk.finish(turn, noYesSaid(hoursSaid(Date.parse(putOff_.until!), talk.now(), talk.tongue), talk.tongue)))
    const isNote = TAKES_NOTE.test(plain(heard)), at = asked && isAt(turn, asked)
    // "Yes, go ahead." behind "Sent!" is to "Got a minute?" as well: there is nothing else to go on with.
    const goesOnWith = isNote || (SAYS_YES.test(plain(heard)) && wantsIt(heard) && talk.past.at(-1)?.sent?.some(({ ok }) => ok) === true)
    if (!asked && goesOnWith && turn.stands.cameFor && talk.comesNow(turn.stands.cameFor).length && !turn.before.includes('?')) return did('they have heard that, and what Chief came for comes now', () => talk.finish(turn, ''))
    // "Yes." behind "Crane or lynx for the pin, and linen or wool for the coat." chooses neither: it is asked which, and had met silence. "Okay" is a note.
    if (!asked && isNote && /^(?:oh |well )?(?:yes|yeah|yep|yup)(?= |$)/u.test(plain(heard)) && !turn.stands.offer && !turn.stands.again && !turn.sent.length && !turn.before.includes('?')) {
      const [d] = !/ or /iu.test(turn.before) ? [] : talk.decisions.open().filter((one) => !isIdea(one) && !isUntold(one) && isAllTold(one, turn.before, talk.nameOf(one.agent)))
      // Where a yes means one of them it is to its own question, and to nothing that names two ways.
      const odds = d || turn.stands.asks !== undefined ? await talk.oddsOf(turn) : undefined
      if (d && !(odds !== undefined && odds < 0 && talk.weighs(turn, odds) < 0)) return did('they said yes to two ways: they are asked which', () => talk.finish(turn, d.yes === undefined ? optionsSaid(d.options, tongueOf(d.spoken)) : talk.late.expired(d) ? talk.asPut(d, heard) : questionsIn(d.spoken) || d.spoken, { asks: d.id }))
      // And the question that stands behind what Chief just told of it is never met with silence.
      const left = d || turn.stands.opens || turn.stands.cameFor ? undefined : talk.decisions.open().find((one) => one.id === turn.stands.asks && !isUntold(one) && !isWithAnother(one, talk))
      if (left && !(odds !== undefined && odds < 0 && talk.weighs(turn, odds) < 0)) return did('they said yes behind what they were told of a question that still waits: it is put again', () => talk.finish(turn, talk.asPut(left, heard), { asks: left.id }))
    }
    if (!asked && isNote && !(turn.stands.offer && SAYS_YES.test(plain(heard))) && turn.before && !turn.before.includes('?') && !turn.stands.opens && !turn.stands.tells && !turn.stands.again) return did('they take note of what Chief said: nothing is said to it', () => talk.leave(turn, { as: 'heard' }))
    // They want time for it, or take Chief up on its offer to keep it: that is nothing for its agent.
    const isKept = asked?.how === 'later' && turn.before !== '' && talk.table?.kept === turn.before
    // "Hold on." "I'm here when you're ready." An "Okay." right behind that is to it. After a while it is that they are ready, as "I'm back.", "go ahead" and "what
    // was it?" are at any time: it is put to them again. Nothing had been said to any of these, however long they took (2026-12-30).
    const isSoon = talk.now() - (talk.before?.at ?? 0) < BEHIND_MS, isOwn = asked && (optionOf(asked.options, heard) ?? optionOf(asked.options.map(bareOption), heard)) !== undefined
    const isReady = (asked?.how === 'later' && !isOwn && isBackAgain(heard)) || (isKept && !isOwn && (asksWhatItWas(heard) || (!isSoon && (isNote || asksAgain(heard))) || (!isNote && !asksAgain(heard) && wantsIt(heard) && !isGreeting(heard))))
    if (asked && isReady) return did('they are back to it: it is put to them again', () => talk.askWhether(turn, asked, true))
    if (isKept && isNote) return did('they have their time for it: nothing is said to that', () => talk.leave(turn, { as: 'heard' }))
    // "Let us look at Docs" is to go on to that one, and no time for this.
    const goesOnTo = asked && /^(?:(?:ok|okay|so|then) )*let (?:us|s) (?:look at|talk about|do|see) /u.test(plain(heard)) && (othersNamed(heard, asked, talk.reader.agents()).some((one) => one.agent.id !== asked.agent) || (wantsTopic(talk.waits(), heard) ?? asked.id) !== asked.id)
    if (asked && !goesOnTo && !turn.stands.offer && !(turn.stands.later && isYes(heard))) {
      // "Should I ask Site to open it?", read back whole (second.ts), is no offer to keep it open for them.
      const isOffered = turn.stands.later !== undefined || (!turn.second && offersToKeep(turn.before)), isTime = wantsTime(heard, asked, isOffered), mayBeTime = !isTime && isKept && !isYesOrNo(heard) && wantsTime(heard, asked, true)
      // "Let me ask the others." "Take your time." "Keep it.": the question, for them, or the option of that name.
      const own = mayBeTime ? understood(asked, heard) ?? choiceOf(asked, heard) : undefined
      if (typeof own === 'object') return did('it may be the option of that name, or that the question is kept for them: the option is said back', () => talk.sayBack(turn, asked, { ...own, sure: false }))
      if (isTime || mayBeTime) return did('they want time for it: it is put off, and nothing goes to its agent', () => takeTime(turn, asked))
    }
    // "Hold on", "I'm in a meeting", "in five minutes": what is no answer to "got a minute?" is none to a question either.
    // "Not just yet" is the answer to it, and after an order for somebody else "not right now" is for that.
    const isHeld = holdsBack(plain(heard)) && readsAsAnswer(heard, '') === 'plain'
    if (asked && !turn.question && !turn.put && !turn.stands.offer && isBusyNow(heard) && !isHeld && isAt(turn, asked) && typeof understood(asked, heard, undefined, turn.before) !== 'object') return holdOff(turn, asked, 'they are busy, or want a moment: it is put off, and nothing goes to its agent', did)
    // A bare yes or no answers a question only where that was the last thing Chief said: "Okay." to "Sent" deleted the banner that had been
    // asked about before it. What only takes note gets nothing, and the rest is asked back by name.
    // Nor does it after what they had said of themselves: "my boss has to say", "take your time", "yes", and the beta was open. It does where they had
    // asked about it, and were told: "is this private?" is about the talk, and "I have no answer to that." tells them nothing. What got no word was for the room.
    // "Yes?" is a yes or no with a question mark: it is to the same thing, and is no clear one.
    const rises = endsAsking(heard), answer_ = rises && ((isYesOrNo(unasked(heard)) && !asksByNo(heard)) || (asked && optionOf(asked.options.map(bareOption), heard) !== undefined)) ? unasked(heard) : heard
    const isBare = isYesOrNo(answer_) || agrees_(heard), saysYes = SAYS_YES.test(plain(heard)), isBeside = asked !== undefined && isAside(turn, asked)
    if (asked && !turn.question && isPlainYes(heard) && isWithAnother(asked, talk)) return did('what was asked has just gone to another agent: a yes to that gives it to no second one', () => talk.leave(turn, { as: 'heard' }))
    if (asked && !turn.question && (((isBare || isNote) && (!at || (at === 'near' && isNote && !saysYes))) || (isBeside && (isBare || goesAhead(asked, heard) !== undefined)))) {
      // Behind "I'm asking Shop." a yes is to the question they had asked about, or to nothing: it is asked back. "Okay" only takes note.
      const toIts = /^(?:yes|yeah|yep|sure|có|ừ)(?: |$)/u.test(plain(heard)) && talk.past.at(-1)?.sent?.some(({ ok, went }) => ok && went?.endsWith('?')) === true
      if (isNote && !toIts && !isYesPastNod(asked, heard, talk) && (!at || (isBeside && !saysYes))) return did('they take note of what Chief said last: that is no answer to what it had asked before', () => talk.leave(turn, { as: 'heard' }))
      const readsBack = rises ? undefined : readBackOf(turn, asked, goesAhead(asked, heard) ?? understood({ ...asked, advice: undefined }, heard))
      if (readsBack) return did('a yes behind something else, and what it takes cannot be taken back: it is read back', readsBack)
      return did('it may be to what Chief had asked before something else came in between: they are asked, by name', () => talk.askWhether(turn, asked, true))
    }
    // "Could you say it shorter?" "Yes." says nothing yet.
    if (asked && isYesOrNo(heard) && SAYS_YES.test(plain(heard)) && turn.before.endsWith(SAID.shorter[talk.tongue])) return did('they were asked to say it shorter, and said yes alone: that is asked once more', () => talk.finish(turn, SAID.shorter[talk.tongue], { asks: asked.id }))
    // "Say that once more?" "Okay.": they are about to say it. It is to nothing that was asked before, also not once that came again: "Sure."
    // brought the question back, and the "Okay." to that was a release nobody wanted (reviewPuts.spec.ts, the walk).
    if (isAgain && (isYesOrNo(heard) || agrees_(heard) || isNote)) {
      // A yes waits for something to happen, and an "Okay." is about to say it.
      if (SAYS_YES.test(plain(heard)) && asksWhole(turn.before) && !Object.values(SAID.whole).some((one) => turn.before.endsWith(questionsIn(one)))) return did('they were asked for the whole of it, and said yes alone: they hear what is needed, once', () => talk.finish(turn, SAID.whole[talk.tongue]))
      return did('they were asked to say something once more, and will: nothing is said, and they are listened to', () => talk.leave(turn, { as: 'heard' }))
    }
    // "Yes, I can hear you." went to the agent, which read a yes.
    if (asked && !turn.question && !turn.stands.offer && saysThere(heard)) return did('they hear Chief, and have not answered: it is put to them again', () => talk.askWhether(turn, asked, true))
    if (asked && isIdea(asked) && (asksWhose(heard) || asksWhichOne(heard))) return did("they ask whose that is: nobody's, as it is an idea of Chief's own", () => talk.finish(turn, `${IDEA_SAID.nobodys[talk.tongue]} ${asksWhichOne(heard) ? asked.spoken : questionsIn(asked.spoken)}`.trim(), { asks: asked.id }))
    if (asked && asksWhichOne(heard)) return did('they ask which one that is: whose it is, and the question', () => talk.finish(turn, thatOneSaid([asked, ...asked.also ?? []].map(({ agent }) => talk.nameOf(agent)), asked.spoken, talk.tongue), { asks: asked.id }))
    // A tap said the question alone (sound.ts, tappedSaid): asked for more, they hear the agent's words whole, before anything else of it.
    const unheard = asked && sentences(asked.spoken).filter((one) => one !== questionOf(asked.spoken))
    if (asked && unheard?.length && asksMore(heard) && !asksElse(heard) && !unheard.some((one) => talk.past.some(({ said }) => plain(said).includes(plain(one))))) {
      return did('they want more of what a tap said: the words it left out', () => talk.finish(turn, asked.tone ? `[${asked.tone}] ${asked.spoken}` : asked.spoken, { asks: asked.id }))
    }
    // What it is about was written down as it opened (about.ts). Asked for it once more, they did not get that: the model says it in other words,
    // or what else is known where they want more.
    if (asked?.about && (asksWhatFor(heard) || (asksMore(heard) && !asksElse(heard))) && !wrongTongue(asked.about, talk.tongue) && !talk.past.some(({ said }) => plain(said).includes(plain(asked.about!)))) {
      return did('they ask what it is about, or for more of it: that was written down as it opened', () => talk.finish(turn, `[calm] ${asked.about} ${asksWhatFor(heard) || !talk.hasHeard(asked.id) ? questionOf(asked.spoken) : ''}`.trim(), { asks: asked.id }))
    }
    // Yes and no in one breath: they are asked about the last.
    const turned = isYesOrNo(heard) ? undefined : lastOf(heard)
    if (turned && turn.before) {
      const choice = asked && !turn.question && !turn.stands.offer ? understood(asked, turned, turn.put, turn.before, turn.isBack) : undefined
      if (asked && typeof choice === 'object') return did('both yes and no: the last of them is said back', () => talk.sayBack(turn, asked, { ...choice, sure: false }))
      if (questionsIn(turn.before)) return did('both yes and no: they are asked again', () => talk.finish(turn, questionsIn(turn.before), turn.stands))
    }
    const { again } = turn.stands, shaky = isShaky(heard, turn.unsure)
    /** They are asked whether these words go to [agent], as the answer to [decision] where they are one. */
    const askFirst = (agent: string, words: string, decision?: string, why = 'one of these words may have been heard wrong'): Promise<boolean> => isTwice(agent, words) ? Promise.resolve(false) : did(`${why}: they are asked, and nothing is sent`, () => talk.finish(turn, tellSaid(decision ? talk.whoHas(decision) : talk.nameOf(agent), words, talk.tongue), { offer: { agent, words, ...(decision && { decision }) } }))
    // A yes that the recognizer doubts is no yes yet, and nor is "Yes?": what it was to is asked again.
    if ((shaky || rises) && (isYesOrNo(answer_) || (again && isRetry(heard))) && (again || turn.stands.rest || turn.stands.crowd || turn.stands.offer || turn.stands.later) && questionsIn(turn.before)) return did('that yes or no may have been heard wrong: they are asked again', () => talk.finish(turn, questionsIn(turn.before), turn.stands))
    if (again && (isYes(heard) || isRetry(heard))) {
      const sent = await talk.delivery.again(turn, again)
      await closeInstead(turn, talk.past.findLast(({ instead }) => instead !== undefined && again.some(({ agent, text }) => agent === instead.agent && text.startsWith(instead.words)))?.instead)
      return did('they want it sent again: the very same words go', () => talk.finish(turn, sent.ok ? '' : SAID.settled[talk.tongue]))
    }
    if (again && isNoRetry(heard)) return did('they do not want it sent again', () => aside(SAID.unsaid[talk.tongue]))
    /** "Don't tell Docs.", right behind that very order: it is there, and "nothing sent" would not be so. [to]: these agents alone. */
    const hadGone = (to: string[] = []): string => {
      const { sent = [], t = '' } = asked === undefined && !turn.second && !putsOwn(stands) ? lastBut() ?? {} : {}
      const has = turn.since - Date.parse(t) < CHANGE_MS ? sent.filter(({ agent, ok, went }) => ok && !isChange(went ?? '') && (!to.length || to.includes(agent))) : []
      return has.length ? arrivedSaid({ who: [...new Set(has.map(({ agent }) => talk.nameOf(agent)))], how: has.every((one) => one.held) ? 'held' : 'has' }, talk.tongue) : ''
    }
    if (takenBack(heard, asked, turn.before) && !(asked && yesToDrop(heard, asked.question) === 'yes')) {
      const has = piecesOf(heard).every((one) => agrees_(one) || wantsNone(one) || takesBackBefore(one)) ? hadGone() : ''
      if (has) return did('they want none of it, and it had gone already: they hear where that stands', () => aside(has))
      return did('they took it back in the same breath: nothing is sent', () => aside(SAID.unsaid[talk.tongue]))
    }
    const bar = forbidden(heard)
    /** "Never tell Docs without asking me." is no word to drop what waits for Docs, and that goes: they hear so. */
    const saidOfNone = (): string => {
      const { waiting, now } = waitingNow(turn), to = mentioned(talk.reader.agents(), bar!.not).map(({ agent }) => agent.id)
      const still = [...new Set(waiting.filter(([id, { agent }]) => (to.length ? to.includes(agent) : now.includes(id))).map(([, { agent }]) => talk.nameOf(agent)))]
      return still.length ? waitsSaid(still, talk.tongue) : (TELLS_NONE.test(mentioned(talk.reader.agents(), bar!.not).reduce((all, one) => all.replace(plain(one.heard), ' '), plain(bar!.not)).replace(/ +/gu, ' ').trim()) && hadGone(to)) || SAID.unsaid[talk.tongue]
    }
    if (bar && !ordersIt(bar.rest, mentioned(talk.reader.agents(), bar.rest).map((one) => one.heard))) return did('they want it told to nobody: nothing is sent', () => aside(saidOfNone()))
    // "Chào" is both: a hello at the beginning, and a goodbye once they have talked.
    if (wantsQuiet(heard) && turn.isFarVoice) return refusesFar(turn, did)
    if (wantsQuiet(heard) && !(asked && optionOf(asked.options, heard) !== undefined)) return did('they tell Chief to stop: the talk is over, and it begins none for ten minutes', () => talk.finish(turn, SAID.okay[talk.tongue], { ends: true, quiet: talk.now() + TABLE_MS }))
    // Of "cảm ơn, chào nhé" the end is taken off as a courtesy, and is what makes it one.
    // "Yes, and tell Garden to stop. That's all for now.": the order goes first.
    if (saysBye(heard) || (saysBye(turn.whole ?? '') && !isOrder(heard)) || (!turn.isFresh && turn.before && !turn.stands.opens && /^(?:(?:thôi|em|rồi|ừ) )*chào(?: (?:nhé|nha|em|chief|bạn))*$/u.test(plain(heard)))) return did('they end the talk', () => talk.finish(turn, BYES[talk.tongue][talk.byes++ % BYES[talk.tongue].length], { ends: true }))
    const ofItself = ofItselfIn(turn, heard, asked)
    if (ofItself === 'hearsMe' && (asked || turn.stands.opens || !talk.intro())) return did('they ask whether it hears them: it says so, and what was asked before is asked again', () => hearsThem(turn))
    const isTest = ofItself === 'hearsMe' || ofItself === 'there' || ofItself === 'test'
    if (saysOfItself(ofItself, turn, asked)) return did('they ask of Chief itself: what it is, how to use it, when it listens, how fast it is, or what is new', () => talk.finish(turn, itselfSaid(ofItself), { asks: asked?.id }))
    const intro = (isGreeting(heard) || (isTest && !asked)) && !turn.stands.opens ? talk.intro() : undefined
    if (intro) return did('they greet, and have never spoken with Chief: it says who it is and how many things wait', () => talk.finish(turn, intro, { tells: true, told: talk.toldFirst('who') }))
    if (isGreeting(heard) && !(asked && isYesOrNo(heard)) && !turn.stands.opens && (turn.isFresh || talk.owesRest() || /(?:^| )chief(?= |$)/u.test(plain(heard)))) {
      const open = talk.decisions.open(), rows = talk.waits()
      if (asked) return did('they greet: what they were asked is said again', () => talk.finish(turn, `${greetSaid(1, '', talk.greeted++, talk.tongue)} ${questionsIn(asked.spoken) || asked.spoken}`, { asks: asked.id }))
      if (!open.length) return did('they greet, and nothing waits', () => talk.finish(turn, isBehind(talk.behind()) ? `${greetSaid(1, '', talk.greeted++, talk.tongue)} ${nothingSaid(talk.behind(), talk.tongue)}` : quietSaid(talk.greeted++, talk.tongue)))
      // "Hey Chief." in the middle of a talk only calls it: another agent's question had come.
      if (!turn.isFresh && !talk.owesRest()) return did('they call Chief: it says that it hears them', () => hearsThem(turn))
      turn.spoken = true
      return did('they greet: what waits comes', () => talk.bring(open, '', { turn, answers: turn.id, from: turn.step, first: greetSaid(open.length, topicIn(rows[0], talk.tongue), talk.greeted++, talk.tongue) }))
    }
    // "Scrap the project" is an answer only where the question was just that (ending.ts).
    if (!passesOn(heard) && endingIn(heard, talk.namesIn(heard)) === 'all') {
      const names = namedIn(talk.reader.agents(), heard), whom = names.length ? names.map((agent) => agent.id) : asked ? [asked.agent] : turn.about ?? [], isTheirs = asked?.agent === whom[0]
      if (whom.length === 1 && !lastingOf(heard, ours) && endsUnasked(heard, isTheirs ? asked : undefined, talk.namesIn(heard))) return isTwice(whom[0], heard) ? false : did('that ends a whole project, and nobody had put it to them: it is said back first, and nothing is sent', () => talk.askEnding(turn, { agent: whom[0], words: heard, ...(isTheirs && { decision: asked!.id }) }))
    }
    if (saysThanks(heard)) return did('they thank', () => talk.finish(turn, SAID.welcome[talk.tongue], { asks: asked?.id }))
    // An answer to what the talk before this one had asked is to nothing now, and may be about something else: it is put again.
    const old = asked || (turn.before && (turn.before.includes('?') || !isYesTo({ isBehind: true, text: '' }, heard, turn.before))) || !talk.askedLast || talk.now() - talk.askedLast.at > TABLE_MS ? undefined : talk.decisions.get(talk.askedLast.id)
    if (old && isOpen(old) && old.how !== 'later' && !isWithAnother(old, talk)) {
      const choice = understood(old, heard)
      if (isYesOrNo(heard) || isYesAnew(heard) || (typeof choice === 'object' && choice.sure)) {
        const { would } = talk.askedLast!
        talk.askedLast = undefined
        return did('that would answer what was asked in the talk before this one, or what Chief has said since they spoke: it is put to them again', () => putAnew(turn, old, would))
      }
    }
    // "Not now", where that is one of the options, is the answer: it was taken for later, and the agent heard nothing.
    // "Leave it", to "Fix it, or leave it?", is what they choose too, and no wish to have it wait.
    const isOption = asked !== undefined && (optionOf(asked.options, heard) !== undefined || (letsItBe(heard) && shares(heard, `${asked.spoken} ${asked.options.join(' ')}`)))
    if (saysTheRest(heard) && putsOff(heard, talk.now()) && !isOrder(heard) && talk.waits().every(({ id }) => id === asked?.id)) {
      return did('they put off the rest, and there is none', () => talk.finish(turn, asked ? onlyThisSaid(questionsIn(asked.spoken) || asked.spoken, talk.tongue) : SAID.noneLeft[talk.tongue], { asks: asked?.id }))
    }
    // "The key, tonight" answers "Add it tonight?"; of one that asks for no time it puts the asking off (picking.ts).
    const named_ = saidOfOne(heard, asked), isItsTime = named_?.isIt === true && shares(named_.words, `${named_.d.question} ${named_.d.options.join(' ')}`)
    // "Hm, hard to say. Skip that one for now.": the model had an opinion of its own on that.
    if (!isOption && asked && letsItBe(heard)) return talk.leaveIt(turn, did)
    if (!isOption && !isItsTime && await talk.byList(turn, did)) return true
    const { later, crowd, offer } = turn.stands, isInstead = (rest: string): boolean => INSTEAD.test(plain(rest)) || mentioned(talk.reader.agents(), rest).some((one) => one.agent.id !== offer?.agent)
    const takesIt = offer !== undefined && (wantsAsked(heard) || agrees_(heard) || isGladYes(heard) || (turn.saidTwice === true && !isNo(heard)) || agreesTo(heard, offer.words))
    if (isGarbled && ((crowd && agrees_(heard)) || takesIt) && questionsIn(turn.before)) return did('some words of that yes may be missing: they are asked again', () => talk.finish(turn, questionsIn(turn.before), turn.stands))
    // What an agent asked, and Chief told: their yes is the answer to that agent, and to nobody else, once it was read back as that.
    const { quote } = turn.stands
    if (quote && !offer && (wantsAsked(heard) || agrees_(heard) || isGladYes(heard) || turn.saidTwice === true)) {
      const words = yesWords(quote.words, talk.tongue)
      if (!talk.reader.agent(quote.agent)) return did('the agent that asked it is no longer there: nothing is sent', () => aside(SAID.closed[talk.tongue]))
      return did('their yes is to what that agent asked: it is read back as the answer to it, and nothing is sent', () => talk.askSecond(turn, { key: keyOf([quote.agent], words), agents: [quote.agent], words }))
    } else if (quote && !offer && isNo(heard)) return did('a no to what an agent asked, which nobody waits for: it is told to nobody', () => aside(SAID.okay[talk.tongue]))
    // It got another word since Chief asked: what was offered may be over by now, so it is asked anew.
    if (offer?.answered !== undefined && takesIt && !turn.second) {
      const answered = talk.reader.agent(offer.agent)?.answered ?? offer.answered
      if (answered > offer.answered) return did('that agent has gone on since it was offered: they are asked anew, and nothing is sent', () => talk.finish(turn, offerSaid(talk.nameOf(offer.agent), offer.words, talk.tongue, offer.words.endsWith('?') || (!offer.isChiefs && isQuestion(offer.words))), { offer: { ...offer, answered } }))
    }
    // Where words may be missing it goes to nobody before it was said back, as a clear yes, or a clear name, says nothing of those; nor does an answer with a doubted word. An order with one goes.
    if (offer?.isDoubted && (offer.isDoubted === 'all' || offer.decision !== undefined) && !turn.second && takesIt && !offer.isSaid && !plain(turn.before).includes(plain(offer.words).slice(0, SAID_OF_IT))) {
      return did('what they had said may have been heard wrong: it is said back before it goes', () => talk.finish(turn, tellSaid(offer.decision ? talk.whoHas(offer.decision) : talk.nameOf(offer.agent), offer.words, talk.tongue), { offer: { ...offer, isSaid: true } }))
    }
    if (later && isYes(heard)) {
      const off = talk.decisions.get(later), said = off ? askThen(turn, off, undefined, 'they said yes to that', (until) => hoursSaid(until, talk.now(), talk.tongue)) : SAID.sure[talk.tongue]
      return did('they want it put off, as Chief had offered', () => talk.finish(turn, said, { goesOn: true }))
    }
    if (stands.forMe !== undefined && (isNo(heard) || (wasForMe(heard) === false && !mentioned(talk.reader.agents(), heard).some(({ score }) => score >= NAMED)))) return did('that was not for Chief: nothing is done with it', () => talk.finish(turn, SAID.okay[talk.tongue]))
    // Not later: "no, wait with it" had been sent for that no.
    if (later && asked && (isNo(heard) || (AFTER_NO.test(heard) && !content(heard.replace(AFTER_NO, '')).length))) return did('they do not want it put off: it is put to them again', () => talk.finish(turn, questionsIn(asked.spoken) || asked.spoken, { asks: asked.id }))
    // "The other one is Shop, right?" "Yes.": what was asked is known, and it goes also where no model answers (2026-12-31).
    const isStood = [turn.second, turn.put, offer, crowd, quote, later, stands.again, stands.leaves, stands.opens, stands.whose, stands.near?.agents.length ? undefined : stands.near].some((one) => one !== undefined)
    const toWhom = !isStood && turn.earlier !== undefined && isBareYes(heard) && takesYes(asksIt.replace(OR_ONE, '?')) ? saidYesToWhom(talk.reader.agents(), turn.earlier, asksIt) : undefined
    if (toWhom) {
      const { agents, message } = toWhom, was = { earlier: turn.earlier, isOffered: turn.isOffered }
      Object.assign(turn, { earlier: message, isOffered: true })
      const given = await talk.delivery.tell(turn, { agents, isById: true, message, words: heard, ...(agents.length > 1 && { isSure: true as const }) })
      if (given.ok) return sentThen(turn, 'they said yes to whom it is for: it goes there', undefined, did)
      if (turn.asking) return await asks()
      Object.assign(turn, was)
    }
    if ((takesIt || (crowd && agrees_(heard))) && !turn.rest && !offer?.besides && !offer?.decision && isToStop(offer ?? crowd)) {
      const over = await overAtYes(turn, offer ? [offer.agent] : crowd!.agents, (offer ?? crowd)!.words), isNext = asked !== undefined && offer?.goesOn === true
      if (over && isNext && !over.stands) talk.queue = [asked.id, ...talk.queue.filter((id) => id !== asked.id)]
      if (over) return did('it got through with that before their yes: nothing is stopped, and they hear that', () => talk.finish(turn, over.said, { ...over.stands, ...(isNext && { goesOn: true, ...(over.stands && { asks: asked.id, ...(over.stands.offer && { offer: { ...over.stands.offer, goesOn: true as const } }) }) }) }))
    }
    if (crowd && agrees_(heard)) {
      const { agents, message } = crowd
      // What the question said goes, and not what they had said around it.
      turn.earlier = message
      const goes = () => talk.delivery.tell(turn, { agents, isById: true, message, words: heard, isSure: true })
      if ((isToStop(crowd) ? await interrupting(turn, message, goes) : await goes()).ok) return sentThen(turn, `they said yes to all ${agents.length}: it goes to each`, turn.rest || undefined, did)
      if (turn.asking) return await asks()
    } else if (crowd && (isNo(heard) || NONE.test(plain(heard)))) return did('they do not want it sent to all of them', () => aside(SAID.okay[talk.tongue]))
    // Whose work they meant. A name says only that, and is no order, whatever they had been asked back about before.
    // One that runs is meant before a closed one of its name.
    const allOf = (all = talk.reader.agents()): string[][] => [all.filter(({ state }) => state !== 'gone' && state !== 'stopped'), all].map((some) => some.map(({ id }) => id))
    const { whose } = turn.stands, meant = whose && !asksOwn(talk.reader.agents(), turn.whole ?? heard, true) && (whichOf(talk.reader.agents(), whose.agents, heard) ?? allOf().map((some) => whichOf(talk.reader.agents(), some, heard.replace(AFTER_NO, ''))).find(Boolean))
    if (whose && meant) {
      Object.assign(turn, { heard: whose.words, whole: heard, before: '', stands: onlyCameFor(turn.stands), earlier: undefined, acting: false, maybe: false, means: meant === 'each' ? whose.agents : [meant] })
      turn.code.push('they say whose work they had asked about: that is answered')
      return await byCode(turn)
    } else if (whose && (isNo(heard) || NONE.test(plain(heard)))) return did('they mean none of those', () => aside(SAID.okay[talk.tongue]))
    if (offer && isBusyNow(heard)) return did('not now: it is told to nobody', () => aside(SAID.okay[talk.tongue]))
    if (offer?.warning && takesIt) {
      const d = talk.decisions.open().find((one) => one.id === offer.warning)
      if (!d || (d.due && Date.parse(d.due) <= talk.now())) return did('the warning is no longer current', () => talk.finish(turn, notSentSaid(offer.words, talk.tongue)))
    }
    if (offer && takesIt) {
      turn.earlier = offer.words
      turn.isOffered = true
      turn.offeredAt = offer.advice
      if (offer.isChiefs) Object.assign(turn, { isChiefs: true, isOwnVoice: talk.isOwnVoice(turn) })
      const goes = (its = turn) => (offer.decision ? talk.delivery.decide(its, { decision: offer.decision, words: offer.words }) : talk.delivery.tell(its, { agents: [offer.agent], isById: true, ...(offer.isMoved && { isMoved: true as const }), message: offer.words, words: heard, warning: offer.warning })), given = isToStop(offer) ? await interrupting(turn, offer.words, () => goes()) : await movedBy(turn, offer, offer.agent, goes)
      if (offer.notFor && turn.signal.aborted) return true
      if (given.ok && offer.warning) talk.decisions.close(offer.warning, 'typed', { words: offer.words })
      // Left open, it came back, and a yes had both do it. What more than one had asked stays for the others.
      await closeInstead(turn, offer.instead === undefined ? undefined : { agent: offer.agent, words: offer.words, of: offer.instead })
      if (given.ok && asked && offer.goesOn && !turn.rest) {
        talk.queue = [asked.id, ...talk.queue.filter((id) => id !== asked.id)]
        return did('they want it told: it goes to that agent, and what they were asked comes again', () => talk.finish(turn, '', { goesOn: true }))
      }
      if (given.ok) return sentThen(turn, 'they want it asked, or told: it goes to that agent in their own words', turn.rest || offer.besides, did, offer.isDoubted === 'all')
      if (turn.asking) return await asks()
      if (given.over) return isOver(given.over)
      if (!given.ok && given.isClosed) return did('the agent that was asked about is no longer there: nothing is sent, and to no other', () => aside(SAID.closed[talk.tongue]))
      return did(`they said yes to that, and it cannot go: nothing is sent, and it is no yes to anything else (${given.why})`, () => aside(notSentSaid(offer.words, talk.tongue)))
    // "No, to Mia." says whom instead: it goes on below.
    } else if (offer && beginsNo(heard) && !isInstead(heard.replace(AFTER_NO, ''))) {
      // An order of theirs is let go of; to "Shall I ask Docs?" they only turn down what Chief offers.
      // Nor is "nothing sent" so of what they had asked whether to stop.
      const said = isQuestion(offer.words) || isToStop(offer) || isChange(offer.words) ? SAID.okay[talk.tongue] : sendingSaid('not gone', talk.nameOf(offer.agent), talk.tongue)
      // Was it their answer to what they were asked, that one is still being talked over, and is put to them again. Any other question they have heard: it waits,
      // and is read again as they ask for it, or as its time is nearly up.
      if (asked && offer.decision === asked.id && sinceAsked(turn).length <= 1) return did('they do not want that as their answer: they are asked again', () => talk.finish(turn, `${said} ${questionsIn(asked.spoken) || asked.spoken}`, { asks: asked.id }))
      return did('they do not want it asked, or told', () => (asked ? aside(said) : talk.finish(turn, said, { goesOn: true })))
    }
    // "No, remove the old photos": the no is to what was said back, and what comes after it is their answer.
    else if (offer && asked && AFTER_NO.test(heard)) {
      turn.whole ??= heard
      turn.code.push('their no is to what was said back, and what comes after it is the answer')
      const rest = heard.replace(AFTER_NO, '')
      Object.assign(turn, { heard: rest, refused: offer, stands: { ...turn.stands, offer: undefined } }, talk.looksLike(rest, asked, undefined))
      return await byCode(turn)
    }
    // A no to "Which one did you mean?" ends it. The model had it to read, and could send the order to one of them (2026-12-31).
    if (!asked && (isOwnQuestion(turn) || stands.near?.agents.length === 0) && !turn.notThem && !takesYes(asksIt) && (isNo(heard) || NONE.test(plain(heard)))) return did('a no to which one that is: none, and nothing is sent', () => aside(SAID.okay[talk.tongue]))
    // What they answer is what Chief asked last. Where that is a question of the model's own, their words are the model's to read, and are looked for in nothing that was asked before
    // it: agents and what they ask share their words. "Price page.", to "The price page, or the front page?", was "Yes, open the price page" (2026-12-30).
    if (asked && isOwnQuestion(turn) && !isYesOrNo(heard)) {
      turn.code.push('Chief asked them something else since, in the model\'s words: what they say to that is the model\'s to read')
      return false
    }
    // Chief asked last whether to tell another agent, or many, or which, and they say neither yes nor no to that: "yes, but not in Europe" went to the
    // question before it, and so did "why not", as its yes. That one is answered by what names it.
    if (asked && talk.isOfOthers(turn.stands, asked) && !isExact && !namesIt) {
      Object.assign(turn, { asked: undefined, table: undefined })
      return await byCode(turn)
    }
    // A yes is no answer to "What would you like instead?": they are asked again, with what there is to choose from.
    if (asked && turn.question && isYesOrNo(heard) && !takesYes(turn.question)) {
      turn.code.push('a yes or a no does not answer what they were asked: they are asked with the options')
      await talk.askOptions(turn, asked)
      return true
    }
    if (asked && talk.decisions.isAnswering(asked.id) && (isYesOrNo(heard) || isAnswer(asked, heard))) return did('their answer to that is on its way: it is not sent twice', () => talk.finish(turn, SAID.underway[talk.tongue]))
    if (!asked && await comesBack(turn, did)) return true
    // An order with a clear name for another agent is no answer to what is before them, whatever is in it: "tell Docs to stop" was asked back as
    // the end of what Site had asked about.
    const others = othersNamed(heard, asked, talk.reader.agents())
    const isForOther = asked !== undefined && others.length > 0 && others.every((one) => one.score >= NAMED && one.agent.id !== asked.agent) && ordersIt(heard, others.map((one) => one.heard))
    if (asked && !isForOther) {
      /** For a doubted word it is asked back: whom it is for or what it picks cannot be told, or it cannot be taken back. */
      const isInDoubt = (picked?: number): boolean => shaky && (doubtsAnswer(talk.reader.agents(), asked, heard, turn.unsure, picked) || (lastingOf(heard, ours) ?? lastingIn(asked, picked ?? asked.yes, ours)) !== undefined)
      const at = laterAt(heard, talk.now(), LATER_MS, turn.stands.later !== undefined)
      if (at !== undefined && !isOption) {
        const asksToRemind = /^(?:remind me|nhắc)(?= |$)/u.test(plain(heard))
        return offThen(turn, askThen(turn, asked, at, 'they said when', () => (!asksToRemind && whenIn(heard, talk.now()) === undefined ? hoursSaid : thenSaid)(at, talk.now(), talk.tongue)), { goesOn: true }, 'they want it brought again then', did)
      }
      if (isOnlyLater(turn, asked)) return offUntil(turn, asked, did)
      if (!turn.question && !turn.forRoom && !turn.stands.offer && !shaky && isOnlyLimit(asked, heard)) {
        await talk.delivery.decide(turn, { decision: asked.id, words: heard })
        if (turn.asking) return await asks()
      }
      if (asked.sent && isRetry(heard)) {
        const again = await talk.delivery.decide(turn, { decision: asked.id, words: heard })
        if (again.ok) return did('what they answered before is tried again', () => talk.finish(turn, ''))
        if (again.over) return isOver(again.over)
      }
      if (isFirst && to.length === 1 && to[0] !== asked.agent && !named_ && !mentioned(talk.reader.agents(), heard).length && !isForNext(heard, asked) && !(holdsBack(plain(heard)) && isAt(turn, asked))) {
        if (isTwice(to[0], heard)) return false
        // It changes what has just gone, and the model knows of both: they are asked only behind what cannot be taken back.
        // "Not right now." changes nothing: it puts off the one or the other, and only they know which.
        if (ofOrder(turn, asked) && !hasNoTime(heard) && !last?.sent?.some(({ went }) => went !== undefined && lastingOf(went, ours) !== undefined) && lastingOf(heard, ours) === undefined) {
          turn.code.push('it may change the order that has just gone, and that can be taken back: the model has both, and nobody is asked')
          return false
        }
        return did('it says nothing of what was put to them in the same breath as "sent": they are asked whether it is for the one before', () => talk.finish(turn, tellSaid(talk.nameOf(to[0]), heard, talk.tongue), { offer: { agent: to[0], words: heard, goesOn: true }, asks: asked.id }))
      }
      if (!named_?.isIt && yesOrNoIn(heard) !== undefined && !isYesOrNo(heard) && !isQuestion(heard) && namesOther(heard, asked, [...talk.decisions.open(), ...answeredLately(talk.decisions.all(), talk.now())], talk.reader.agents())) {
        if (isTwice(asked.agent, heard)) return false
        if (isLedByAnswer(heard)) return did('they name something else as well, so it may not be to what was put to them: they are asked, and nothing is sent', () => talk.askWhether(turn, asked))
        turn.code.push('they name something else, and answer nothing: the model reads it')
        return false
      }
      const isToAdvice = asked.advice !== undefined && !turn.put && !turn.question && !turn.isBack && isAt(turn, asked) === 'said'
      // "You decide.", once Chief has said what it would do, is a yes to that, and what cannot be taken back is read back at any yes (second.ts).
      if (isToAdvice && handsOver(heard) && !asked.advice!.isCut && lastingIn(asked, asked.advice!.option, ours) !== undefined) {
        turn.whole ??= heard
        const yes = talk.tongue === 'vi' ? 'ừ' : 'yes'
        Object.assign(turn, { heard: yes }, talk.looksLike(yes, asked, undefined))
        return await byCode(turn)
      }
      // Where it is nearly as grave, or they only do not mind, it is said back.
      // Its own voice, back from the room: nobody else says it in these very words.
      const isOwnVoice = !turn.put && !turn.saidTwice && turn.before !== '' && asked.advice !== undefined && plain(heard).endsWith(plain(asked.advice.said)) && plain(talk.recent()?.full ?? '').endsWith(plain(heard))
      const theirs_ = isOwnVoice ? { option: asked.advice!.option, sure: false } : isToAdvice && (handsOver(heard) || leavesIt(heard)) ? { option: asked.advice!.option, sure: handsOver(heard) && !asked.advice!.isCut && !isGrave(asked) } : undefined
      // "Không, anh trả rồi." had been asked back as "trả đi": a no with its reason is never the yes.
      const isNoTo = (one: number): boolean => one === asked.yes && refuses(heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')}`, asked.options[one]!)
      const read_ = turn.question && isYesOrNo(answer_) ? undefined : theirs_ ?? (turn.put || turn.question ? undefined : goesAhead(asked, heard)) ?? understood(asked, answer_, turn.put, turn.before, turn.isBack) ?? endsBy(asked, heard, talk.namesIn(heard)) ?? choiceOf(asked, answer_)
      const choice = typeof read_ === 'object' && isNoTo(read_.option) ? undefined : read_
      // Something else came in between, and they name nothing of it: "why not" and "not tonight" may be about that.
      if (turn.isFar && (typeof choice === 'object' || isTheirAnswer(turn, asked)) && !asked.options.some((one) => plain(bareOption(one)) === plain(bareOption(heard))) && !namesThing(heard, `${asked.question} ${asked.options.join(' ')} ${asked.topic ?? ''}`)) {
        if (isTwice(asked.agent, heard)) return false
        return did('it may be to what Chief had asked before something else came in between: they are asked, by name', () => talk.askWhether(turn, asked, typeof choice === 'object' || undefined))
      }
      if (choice === 'either' && !turn.isBack) {
        turn.code.push('a yes to "this, or that?" could be to either: both are said, and none is put forward')
        await talk.askOptions(turn, asked)
        return true
      }
      if (choice === 'neither') return did('they want none of what was put to them, and did not say what instead', () => talk.finish(turn, SAID.neither[talk.tongue]))
      if (typeof choice === 'object') {
        const option = asked.options[choice.option]
        const wasBack = turn.put !== undefined && turn.put.how !== 'view' && turn.put.option === choice.option
        // "No, Shop.", to what was said back of it, is a no to that, and no "No" for its agent.
        if ((turn.second || (turn.put && turn.put.how !== 'view')) && !wasBack && isNo(saidTo(talk.reader.agents(), heard).rest)) return did('that is a no to what was said back: nothing goes', () => talk.finish(turn, SAID.unsaid[talk.tongue], { asks: asked.id }))
        const isAdvice = !turn.put && asked.advice?.option === choice.option
        const knows = wasBack || lastingIn(asked, choice.option, ours) !== undefined || isTold(asked, choice, `${asked.spoken} ${turn.before} ${isAdvice ? asked.advice!.said : ''} ${heard}`)
        turn.code.push(`that is the option "${option}" of what they were just asked${turn.put?.option === choice.option ? turn.put.how === 'view' ? ': it was Chief\'s own view' : ': it was just said back to them' : isAdvice ? ', and what Chief had said that it would do' : ''}`)
        // "Open it, but I'm not sure."
        const isUnsure = beforeDoubt(heard) !== undefined
        // "Dark green?" may ask which that is. Said back once, and what they say to that counts.
        const isRaised = rises && !wasBack, isDoubted = isInDoubt(choice.option)
        // It holds more than they were told: then what they said goes, and not the option.
        if (choice.sure && !knows && !isDoubted && !isUnsure && !isRaised && !isYesOrNo(heard)) {
          const own = await talk.delivery.decide(turn, { decision: asked.id, words: heard })
          if (turn.asking) return await asks()
          if (own.ok) return did('it says more than they were told: what they said goes as it is', () => talk.finish(turn, ''))
          if (own.over) return isOver(own.over)
        }
        if (!choice.sure || !knows || isDoubted || isUnsure || isRaised) {
          if (isDoubted) turn.code.push('a word it rests on may have been heard wrong')
          turn.code.push(isUnsure ? 'they end in doubt of it: it is said back first' : isRaised ? 'they ask it, or are not sure of it: it is said back first' : choice.sure ? 'it says more than they were told, and cannot be taken back: it is said back first' : 'it could be another: it is said back first')
          await talk.sayBack(turn, asked, choice)
          return true
        }
        // Sent before a model could have read it.
        const chosen = await talk.delivery.choose(turn, choice.option)
        if (turn.asking) return await asks()
        if (chosen.ok) return sentThen(turn, 'sent at once', turn.rest || undefined, did)
        if (chosen.over) return isOver(chosen.over)
        turn.code.push('it is not open any more, so the model is asked')
      }
      // Where they only have a word like that in them, and speak of nothing that was asked, they may be the room's: the model has them, and what it
      // would send of them is asked back all the same (deliver.ts).
      if (!isOrder(heard) && endingIn(heard, talk.namesIn(heard)) && endsUnasked(heard, asked, talk.namesIn(heard))) return isTwice(asked.agent, heard) ? false : did('that may end the whole project, and nobody had put it to them: it is said back first, and nothing is sent', () => talk.askEnding(turn, { agent: asked.agent, words: heard, decision: asked.id }))
      const out = isIdea(asked) || turn.question || turn.forRoom ? -1 : asked.options.findIndex((one) => anyBut(heard, one)), back_ = out >= 0 ? talk.askTheirs(turn, asked, out) : undefined
      if (back_) return did('they want any but one of these: what they said is said back, and nothing is sent', () => back_)
      const isYesTo = asked.advice && !turn.put && !turn.question && !turn.isBack ? yesTo(asked, heard) === 'advice' : false
      if (isYesTo || isTheirAnswer(turn, asked)) {
        const sure = beforeDoubt(heard)
        if (isInDoubt() || sure !== undefined) return askFirst(asked.agent, sure ?? heard, asked.id, sure === undefined ? undefined : 'they end in doubt of it')
        if (strays(heard, asked)) return askFirst(asked.agent, heard, asked.id, 'a yes, and another time than the question\'s: it may have been to somebody else')
        const own = await talk.delivery.decide(turn, { decision: asked.id, words: heard })
        if (turn.asking) return await asks()
        if (own.ok) return did('they say in their own words what they want: that goes as it is', () => talk.finish(turn, ''))
        if (own.over) return isOver(own.over)
      }
      const other = isQuestion(heard) || isOrder(heard) || saysWhen(heard) ? undefined : misheard(asked.options, heard)
      if (other !== undefined) {
        turn.code.push(`none of these words is an answer, and they sound like the option "${asked.options[other]}": they are asked whether they said that, and nothing is sent`)
        await talk.sayBack(turn, asked, { option: other, sure: false }, true)
        return true
      }
    }
    const named = mentioned(talk.reader.agents(), heard)
    // The list is long to listen to: it is read only when they ask for it, and then all of it, of the one that they name. "What are the
    // choices for Shop?" had got those of the one before them, and "Here only, or wider?" for three.
    // "Tell Docs to read me both pages." is an order, whatever words it has.
    if ([heard, turn.whole ?? heard].some((one) => asksOptions(one) && !whomTold(one, talk.reader.agents()).length)) {
      const waits = talk.decisions.open().filter((d) => !isIdea(d)), topic = wantsTopic(talk.waits().filter(({ id }) => waits.some((d) => d.id === id)), heard) ?? nearTo(waits, heard, 2)[0]?.id, isOf = (d: Decision): boolean => named.some(({ agent }) => agent.id === d.agent || d.also?.some((other) => other.agent === agent.id)), theirs = waits.filter(isOf)
      const of = theirs.length ? (theirs.length === 1 ? theirs[0] : theirs.find((d) => d.id === asked?.id || d.id === topic)) : waits.find((d) => d.id === topic) ?? (named.some(({ score }) => score >= NAMED) ? undefined : asked)
      const all = of && of.options.length > 1 && !isUntold(of) && tongueOf(of.options.map(bareOption).join()) === talk.tongue ? optionsSaid(of.options, talk.tongue) : ''
      const text = all && of && of.id !== asked?.id ? thatOneSaid([of, ...of.also ?? []].map(({ agent }) => talk.nameOf(agent)), all, talk.tongue) : all
      if (of && text && text.length <= MOST_LETTERS) {
        // What they choose next is of those that they heard.
        talk.table = { id: of.id, at: talk.now() }
        return did('they ask what they can choose from', () => talk.finish(turn, text, { asks: of.id }))
      }
    }
    // "Mill can go on." gives it leave, and is told to it. "The Bakery one could ask Mia": nobody was told to, and it is what they would like.
    const could_ = couldDo(heard, talk.reader.agents()), could = could_ && (GIVES_LEAVE.test(plain(could_.words)) || partOfEach(talk.reader.agents(), heard, [could_.agent]) !== undefined) ? undefined : could_
    // "Garden can publish the map, and Bakery should wait." has something for each, and no one gets all of it (eachOwn.ts).
    // "Harbor can update the packages, except the database one." is an order, and goes as one.
    const isPlain = could && !shaky && await isPlainOrder(turn)
    if (turn.signal.aborted) return true
    if (could && !isPlain && !isTwice(could.agent, could.words)) {
      const { agent, words } = could
      return did('they say what an agent could do: they are asked whether it is told that', () => talk.finish(turn, tellSaid(talk.nameOf(agent), words, talk.tongue), { offer: { agent, words, ...(asked?.agent === agent && { decision: asked.id }) }, ...(asked && { asks: asked.id }) }))
    }
    const wants = could_ ? undefined : wantsOf(heard, talk.reader.agents())
    // A rule may have Chief ask them before that one is told anything: the model has the rules.
    const isRuled = wants !== undefined && talk.notes.rules().some((rule) => mentioned(talk.reader.agents(), rule).some(({ agent, score }) => score >= NAMED && agent.id === wants.agent))
    if (wants && !shaky && !isRuled && await isPlainOrder(turn)) {
      if (turn.signal.aborted) return true
      const own = await talk.delivery.tell(turn, { agents: [wants.agent], isById: true, message: wants.words, words: heard })
      if (turn.asking) return await asks()
      if (own.ok) return did('they want something of an agent, by its name: that goes to it', () => talk.finish(turn, ''))
    }
    const theirs = chosenElsewhere(turn, named)
    if (theirs) {
      if (shaky && (doubtsAnswer(talk.reader.agents(), theirs.d, heard, turn.unsure, theirs.option) || lastingIn(theirs.d, theirs.option, ours) !== undefined)) {
        const own = isAllDoubted(heard, turn.unsure) ? talk.askTheirs(turn, theirs.d, theirs.option) : undefined
        return own ? did('one of these words may have been heard wrong: they are asked, and nothing is sent', () => own) : askFirst(theirs.d.agent, bareOption(theirs.d.options[theirs.option]), theirs.d.id)
      }
      const own = await talk.delivery.decide(turn, { decision: theirs.d.id, option: theirs.d.options[theirs.option], words: heard })
      if (turn.asking) return await asks()
      if (own.ok) return did(`they named that one, and chose "${theirs.d.options[theirs.option]}"`, () => talk.finish(turn, ''))
      if (own.over) return isOver(own.over)
    }
    // "The docs one, use topics": none of its options, and the answer all the same, as they said the one, or its topic. By its
    // agent's name alone it goes only where it is about that very question; else they are asked.
    // What two ask together, and is for the one they name, is for the delivery to share out: said back without the name it had gone to both.
    const one_ = saidOfOne(heard, asked), one = one_?.d.also?.length ? undefined : one_, read_ = one && readsAsAnswer(one.words, '')
    // To a question that they have not heard only what says outright what they want is an answer.
    const reads = read_ === 'maybe' && turn.stands.opens?.includes(one!.d.id) && optionOf(one!.d.options, one!.words) === undefined ? undefined : read_
    if (one && (one.isIt ? reads !== undefined : reads === 'plain')) {
      if (!shaky && one.isIt) {
        const own = await talk.delivery.decide(turn, { decision: one.d.id, words: heard })
        if (turn.asking) return await asks()
        if (own.ok) return did('they named that one, and say what they want of it: it goes in their own words', () => talk.finish(turn, ''))
        if (own.over) return isOver(own.over)
      }
      return askFirst(one.d.agent, one.words, one.d.id, 'they named that one, and it may be what they want of it')
    }
    // Nothing was put to them but what Chief has just named or proposed: the first of that is put, whole.
    const isOpen_ = !asked && !turn.earlier && Object.keys(turn.stands).every((key) => key === 'queue' || key === 'picks')
    const [near] = isOpen_ && isYes(heard) ? nearTo(talk.decisions.open(), turn.before, 2) : isOpen_ && asksViewOf(heard, '') ? talk.decisions.open() : []
    const askers = mentioned(talk.reader.agents(), heard).map(({ agent }) => agent.id), byPlace_ = isOpen_ ? talk.decisions.open().filter((d) => !isIdea(d) && !isUntold(d) && placeChosen(heard, d.options.length) !== undefined && (!askers.length || askers.includes(d.agent))) : []
    if (byPlace_.length === 1) {
      turn.spoken = true
      return did('they chose by place among options that they have not heard: those are read out, and what they chose', () => talk.bring(byPlace_, SAID.settled[talk.tongue], { turn, answers: turn.id, from: turn.step, heard }))
    }
    if (near) {
      turn.spoken = true
      return did('nothing is before them yet but what Chief had named: the first of that is put, in its own words', () => talk.bring([near], SAID.settled[talk.tongue], { turn, answers: turn.id, from: turn.step }))
    }
    if (asked && asksWhy(heard)) {
      const put = turn.put?.how === 'view' ? turn.put : !turn.put && asked.advice ? { of: asked.id, option: asked.advice.option, how: 'view' as const } : undefined, ofView = put !== undefined, why = whySaid(asked, ofView, talk.tongue, asked.advice && ofView ? `${asked.advice.said} ${turn.before}` : turn.before)
      if (why) return did(`they ask why: ${ofView ? 'why Chief would do that' : 'why it is theirs to decide'}, as it was written when it was opened`, () => talk.finish(turn, why, { asks: asked.id, ...(put && { put }) }))
    }
    if (asked && (asksViewOn(heard, asked, talk.nameOf(asked.agent)) || (asksForIdea(heard) && !isIdea(asked)))) {
      const view = isIdea(asked) ? ideaView(asked, talk.tongue) : viewSaid(asked, talk.tongue)
      if (view && !isIdea(asked) && asked.options[asked.pick] === undefined) return did('they ask what Chief would do, and nobody picked one: so it is said', () => talk.finish(turn, view, { asks: asked.id }))
      if (view) return did(`they ask what Chief would do: its pick and why, written as it was opened. A "do that" now means "${asked.options[asked.pick]}"`, () => talk.finish(turn, view, { view: true, put: { of: asked.id, option: asked.pick, how: 'view' }, asks: asked.id }))
    }
    if (asksWhereWas(heard)) return did('they ask where they were before Chief broke in: from where their words were then, and how that stands now', async () => talk.finish(turn, await whereWasSaid({ reader: talk.reader, past: talk.past, open: talk.decisions.open(), now: talk.now(), tongue: talk.tongue, nameOf: talk.nameOf }), { asks: asked?.id }))
    if (asksLimits(heard)) return did('they ask whether their accounts last: from what each computer tells of them', () => talk.finish(turn, limitsSaid(talk.reader.accounts(), talk.now(), talk.tongue), { asks: asked?.id }))
    const stretch = talk.stretchOf(heard)
    if (stretch) {
      const its = await talk.stretchTold(stretch, freshOf(heard))
      if (turn.signal.aborted) return true
      if (!its) return false
      turn.code.push(...its.code)
      return did(`they ask what there was ${stretch.said}`, () => talk.finish(turn, its.text, { asks: asked?.id }))
    }
    if ((asksElse(heard) || turn.isThing) && !isOfAnswer(turn, talk.queue)) {
      const others = talk.waits().filter(({ id }) => id !== asked?.id)
      if (others.length > 1) return did('they ask what else waits: by topic', () => talk.finish(turn, moreWaits(others, talk.tongue), { picks: others.map(({ id }) => id), asks: asked?.id }))
      if (!others.length) return asked ? did('they ask what else waits: only what is before them', () => talk.finish(turn, onlyThisSaid(questionsIn(asked.spoken) || asked.spoken, talk.tongue), { asks: asked.id })) : did('they ask what else waits: nothing', () => talk.finish(turn, nothingSaid(talk.behind(), talk.tongue)))
      const [{ id }] = others
      return did('they ask what else waits: that is one, and it is brought where it still waits', async () => {
        // More may have come in the meantime: those are next then. Three of them gone in a row, and it is said that no more waits.
        const seen = new Set<string>()
        for (let one: string | undefined = id; one !== undefined && seen.size < 3; one = talk.waits().find((other) => other.id !== asked?.id && !seen.has(other.id))?.id) {
          if (await talk.still(one, STILL_MS)) { turn.spoken = true; return talk.bring(talk.openOf([one]), SAID.allForNow[talk.tongue], { turn, answers: turn.id, from: turn.step }) }
          seen.add(one)
        }
        const before = asked && talk.openOf([asked.id])[0]
        const isKnown = talk.begun.raised.has(id) || [...talk.queue, ...turn.stands.queue ?? [], ...turn.stands.picks ?? [], ...turn.stands.opens ?? []].includes(id)
        return talk.finish(turn, [isKnown && SAID.otherClosed[talk.tongue], before ? onlyThisSaid(questionsIn(before.spoken) || before.spoken, talk.tongue) : SAID.allForNow[talk.tongue]].filter(Boolean).join(' '), { asks: before?.id })
      })
    }
    const decided = whatDecided(heard)
    if (decided) return did(decided.is, () => talk.finish(turn, decided.text, { asks: asked?.id }))
    if (isQuestion(heard) && !turn.acting && !turn.maybe) {
      const said = ` ${plain(heard)} `
      const away = talk.reader.machines().filter(({ name, reachable }) => !reachable && name && said.includes(` ${plain(name)} `))
      if (away.length) return did('they ask about a computer Listen cannot reach', () => talk.finish(turn, awaySaid(away, talk.tongue), { asks: asked?.id }))
    }
    const stuck = whoWaits(heard)
    if (stuck !== undefined) return did('they ask who is stuck: nobody but those that wait for them', () => talk.finish(turn, stuck, { asks: asked?.id }))
    const going = pageSays(heard, asked), isAll = asksPicture(heard)
    if (going) {
      turn.code.push(...going.code)
      const late = isAll ? talk.late.notes() : []
      const text = [...late.map((one) => one.text), going.text].join(' ')
      return did(isAll ? 'they ask how everything goes' : asksTrouble(afterPutOff(heard)) ? 'they ask whether anything is broken' : `they ask how ${going.projects[0]} stands`, () => talk.finish(turn, text, { asks: asked?.id, ...(isAll && { told: [...talk.toldFirst('found'), ...late.map((one) => one.id)] }) }))
    }
    const loud = loudness(heard, asked, named.length > 0 || isOrder(heard))
    if (loud) return did('they speak of how loud Chief is: it is set, then said', () => turnUp(turn, loud))
    const sent = asksSent(heard, named.map((one) => one.heard))
    const sentTo = sent?.of === undefined ? undefined : named.find((one) => one.heard === sent.of)!.agent.id, notSent = sent && notThere(turn, sentTo)
    if (notSent) return did('they ask whether their words arrived: what they spoke of went nowhere, or to another', notSent)
    if (sent) return did('they ask whether their words arrived: answered from what the delivery said', () => talk.finish(turn, arrived(sentTo)))
    // Whether an agent has their word, or did what they ordered: from what was sent, and what it wrote since.
    const gone = talk.past.flatMap((one) => (one.sent ?? []).map((to) => ({ agent: to.agent, at: one.t, words: one.heard, ok: to.ok, held: to.held === true && (to.asks === true || !((talk.reader.agent(to.agent)?.personAt ?? '') > one.t)), ...(to.asks && { asks: to.asks }), ...(to.unwanted && { unwanted: to.unwanted }) })))
    const since = async (whom: string[], isDid: boolean): Promise<void> => {
      const all = await Promise.all(whom.map(async (id) => {
        const last = gone.findLast((one) => one.agent === id), wrote = last && veiled(await talk.reader.read(id, { limit: 14 })).findLast((one) => one.from === 'agent' && one.at > last.at)?.text
        return { who: talk.nameOf(id), state: talk.reader.agent(id)?.state ?? 'gone' as const, ...(last && { sent: { ok: last.ok, held: last.held, ...(last.asks && { asks: last.asks }), ...(last.unwanted && { unwanted: last.unwanted }) } }), ...(wrote && { wrote }) }
      })), isKept = ({ wrote }: { wrote?: string }): boolean => isLeftOut(wrote), rest = all.filter((one) => !isKept(one))
      return talk.finish(turn, [...all.filter(isKept).map(({ who }) => keptSaid('says', who, talk.tongue)), ...(rest.length ? [sinceSaid(rest, talk.tongue, isDid)] : [])].join(' '))
    }
    // "What is the wifi password?": it is there, and nobody says it aloud.
    const kept = wantsKept(heard, turn.before) ? await whoHasKept(talk.reader, named.filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id), talk.now()) : undefined
    if (kept) return did('they want to hear a password, a key or a code: only where it is, is said', () => talk.finish(turn, keptSaid('says', talk.nameOf(kept.id), talk.tongue), { knows: true }))
    // "Is the demo ready?": what they asked each agent for, against what it has said since. Where that is what is before them, the model has all of it.
    const what = turn.means ? undefined : asksOfWork(heard, talk.reader.agents())
    if (what !== undefined && !(asked && shares(what, `${asked.topic ?? ''} ${asked.question} ${asked.spoken}`))) {
      const parts = await askedFor.parts(what, { signal: turn.signal, tongue: talk.tongue })
      if (turn.signal.aborted) return true
      if (parts.length) {
        const { text, ask, asks } = standsSaid(parts, handles(talk.reader.agents()), talk.tongue, talk.now(), MOST_LETTERS - (turn.clip?.text.length ?? 0))
        return did(`they ask how it stands with "${what}": ${parts.length} asked for it, each held against what it has said since`, () => talk.finish(turn, text, { knows: true, ...(asks && { asks }), ...(ask.length === 1 ? { offer: { agent: ask[0]!, words: heard } } : ask.length ? { crowd: { agents: ask, message: heard, words: heard } } : {}) }))
      }
    }
    // "Is it ready?": first of all whose work that is. With a decision before them it is of that, and the model has all that is known of it.
    const isMany = turn.means ? 'many' : asksReady(heard)
    if (isMany && asked) return false
    const whom = turn.means ?? (isMany ? whoseWork(talk.reader.agents(), { about: turn.about ?? [], sent: gone, now: talk.now() }) : [])
    if (whom.length > 1 && isMany === 'one') return did('they ask whether it is ready, and it could be the work of each of these: they are asked whose', () => talk.finish(turn, whichSaid(whom.map(talk.nameOf), talk.tongue), { whose: { agents: whom, words: heard } }))
    if (whom.length) {
      // What they typed to it since is what they ask about, and only the model can tell that. Its own order it has a moment after it was sent.
      const isOurs = whom.every((id) => { const last = gone.findLast((one) => one.agent === id); return last !== undefined && !(Date.parse(talk.reader.agent(id)?.personAt ?? '') > Date.parse(last.at) + TAKEN_MS) })
      if (isOurs) return did('they ask whether it is ready: of the one they mean, from what was sent and what it wrote since', () => since(whom, true))
      turn.means = whom
      turn.code.push(`they ask whether it is ready, and mean ${whom.map(talk.nameOf).join(' and ')}: who was just spoken of, or what they asked for in the last hour`)
      return false
    }
    const done = whetherDone(heard, talk.reader.agents(), gone)
    const notHad = done?.isHaving && notThere(turn, done.isHaving.of)
    if (notHad) return did('they ask whether it has that: what they spoke of went nowhere, or to another', notHad)
    // "Docs wasn't told." was said of one that had just been told who does it instead.
    const hadOnlyThat = done?.whom.length === 1 && !gone.some(({ agent }) => agent === done.whom[0]) && talk.past.some(({ knows }) => knows?.some(({ agent }) => agent === done.whom[0]))
    if (hadOnlyThat || (done?.isHaving && done.whom.length === 1 && gone.some(({ agent }) => agent === done.whom[0]))) return did('they ask whether it has that: answered from what the delivery said', () => talk.finish(turn, arrived(done.whom[0]), { asks: asked?.id }))
    if (done) return did('they ask whether it has their word, or did it: from what was sent and what it wrote since', () => since(done.whom, done.isDid))
    // "Good", to news: they heard it. What they want done now they say.
    if (turn.stands.tells && talk.owesRest() && (isYes(heard) || isGlad(heard) || hasTime(plain(heard)))) {
      const rest = talk.toldFirst('found').length ? talk.own() : undefined
      return did(rest ? 'they have time for it, and all is read: that comes now' : 'they have time for it, and it still reads', () => talk.finish(turn, rest?.text ?? SAID.reads[talk.tongue], rest ? { ...rest.stands, told: [rest.id, ...rest.ids] } : { tells: true }))
    }
    if (turn.stands.tells && (isYes(heard) || isGlad(heard) || hasTime(plain(heard)))) return did('they have heard the news, and want nothing: nothing is said', () => { turn.wantsNone = true; return talk.finish(turn, '') })
    const short = shortOf(heard)
    if (short === 'next') { turn.spoken = true; return did('they ask for the next one', () => talk.next(turn)) }
    if (short === 'later' && asked) {
      return offThen(turn, askThen(turn, asked, undefined, 'they said so', (until) => hoursSaid(until, talk.now(), talk.tongue)), { goesOn: true }, 'what they were just asked is put off', did)
    }
    // In a new talk too: only what it asked is over with the one before.
    const saidLast = talk.before?.full ?? talk.before?.text ?? talk.past.at(-1)?.said
    // That an order waits is said again only while it does.
    const said_ = saidLast && waitsYet(saidLast, [...talk.underWay.values()].filter(({ asks }) => asks).map(({ agent }) => talk.nameOf(agent)), talk.tongue, turn.unsent ?? talk.talking?.canceled)
    // "Later." "I'll ask again in an hour." "What was it?" is of what was put off.
    const theirLast = asksWhatItWas(heard) && !said_?.includes('?') ? talk.past.findLast((one) => one.heard !== '') : undefined
    const hadPutOff = theirLast && talk.decisions.all().findLast((d) => d.how === 'later' && isOpen(d) && Date.parse(d.called ?? d.t) >= Date.parse(theirLast.t))
    if (hadPutOff) return did('they ask what it was that they had put off: it is put to them again', () => talk.askWhether(turn, hadPutOff, true))
    if (asksAgain(heard) && saidLast && !said_) return did('they want it said again: that is over by now', () => talk.finish(turn, talk.talking?.canceled ? '' : arrived()))
    if (asksAgain(heard) && said_) {
      turn.spoken = true
      // A question that Chief had begun with, and that was cut: as they hear it now it is before them (cutOff in says.ts).
      const { opens = [], ...left } = talk.before ?? {}, put = opens[0] === undefined ? undefined : talk.decisions.get(opens[0]), isPut = put !== undefined && plain(said_).endsWith(plain(questionsIn(put.spoken) || put.spoken))
      return did('they want it said again', async () => {
        if (isPut) talk.table = { id: put.id, at: talk.now() }
        const clip = await talk.speak({ ...(isPut ? { ...left, asks: put.id, ...(opens.length > 1 && { cameFor: opens.slice(1) }) } : talk.before), text: said_, answers: turn.id, from: [turn.step] })
        if (isPut && clip === undefined) talk.table = undefined
      })
    }
    if (short === 'nothing' || (turn.earlier !== undefined && drops(plain(heard)))) {
      // "Thôi." to what was just asked is a no. It may be to all of it, so that no is said back.
      const isNever = asked !== undefined && isAt(turn, asked) === 'said' && /^(?:thôi|bỏ đi|cancel(?: that)?)$/u.test(plain(heard)), never = isNever ? understood(asked, 'no', turn.put, turn.before, turn.isBack) : undefined
      if (asked && typeof never === 'object') return did('that is a no to what was just asked, or to all of it: the no is said back', () => talk.sayBack(turn, asked, { ...never, sure: false }))
      // Of two colours no such thing is a no: it met silence, and the question stood there.
      if (isNever && !turn.put) return did('they want nothing of what was just asked: they are asked whether it is still needed', () => talk.askNeeded(turn, asked!))
      // An order waited for whom it is, or for what: in silence it waited on, and the next name they said sent it.
      if (turn.earlier !== undefined) return did('they call off the order that Chief had asked back about: they hear that nothing is sent', () => talk.finish(turn, SAID.unsaid[talk.tongue], { asks: asked?.id }))
      return did('they want nothing: nothing is said', () => talk.leave(turn, { as: 'heard' }))
    }
    if (turn.forRoom && !turn.isFresh) {
      // What the room says does not change the language of the talk.
      talk.tongue = turn.tongueWas ?? talk.tongue
      return did(`for somebody else in the room (${turn.forRoom}): nothing is said, and they are not listened to for longer`, () => talk.leave(turn, { as: 'room' }))
    }
    return false
  }

  /** "Remind me about Docs's question at six": what waits of the one agent, or on the one thing, that they name, whatever else is before them. They had heard that Chief can't set reminders, and
   *  "remind me at six" was set (2026-12-31). */
  const remindedOf = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const { heard } = turn, of = remindsAbout(heard), now = talk.now(), at = whenIn(heard, now)
    if (of === undefined || at === undefined || at <= now) return false
    const waits = talk.decisions.all().filter((d) => isOpen(d) && !isIdea(d)), named = [...new Set(mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id))]
    if (named.length > 1) return false
    const its = named.length ? waits.filter((d) => [d.agent, ...(d.also ?? []).map(({ agent }) => agent)].includes(named[0]!)) : waits, onIt = its.filter((d) => namesThing(of, d.topic ?? d.question))
    // Of one agent all that waits, where they don't say which.
    const all = onIt.length ? onIt : named.length ? its : []
    if (!all.length || (!named.length && all.length > 1)) return false
    if (!isOnlyOf(of, all.map((d) => [talk.nameOf(d.agent), d.topic ?? '', d.question, d.spoken, ...d.options].join(' ')).join(' '))) return false
    const rows = talk.waits(), said = all.map((d) => askThen(turn, d, at, 'they said when, and of what', () => offSaid(all.map(({ id }) => id), at, rows, now, talk.tongue)))
    return did('they want what they named brought again then', () => talk.finish(turn, said.at(-1)!))
  }

  /** "Get back to me in five minutes", with nothing before them: what was just put off comes then, else what waits first. To what was just
   *  put off, a time and little else says it as well. No model: one had put it off by two hours, and then it was "not sent". */
  const comesBack = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const { heard } = turn, now = talk.now(), at = whenIn(heard, now), asks = asksLater(heard)
    if (at === undefined || isQuestion(heard) || mentioned(talk.reader.agents(), heard).length) return false
    const off = talk.decisions.all().findLast((d) => d.how === 'later' && now - Date.parse(d.called ?? d.t) < TABLE_MS)
    // Since an order went, a time is that order's: "at nine tonight" had moved what they had put off before it.
    const last = talk.past.findLast((one) => one.heard !== ''), isSince = off !== undefined && last !== undefined && took(last).length > 0 && last.t > (off.called ?? off.t)
    if (!asks && !(off && !isSince && ONLY_WHEN.test(plain(heard)))) return false
    const d = off ?? talk.decisions.open()[0]
    // "Ask me about the beta on Friday" is that one: the page order was put off for it, as it was the first that waited.
    if (d && (!off || /(?:^| )(?:about|of|for|về|cho)(?= )/u.test(plain(heard))) && namesElse(heard, `${d.topic ?? ''} ${d.question} ${d.spoken} ${talk.nameOf(d.agent)}`)) return false
    // Of their pills there is no clock: "Nothing waits. I speak up when something does." sounded as if there were.
    if (!d && remindsOf(heard)) return did('they want to be reminded of something of their own: there is no clock for that, and nothing is promised', () => talk.finish(turn, SAID.noReminders[talk.tongue]))
    if (!d) return did('they want Chief back then, and nothing waits', () => talk.finish(turn, `${nothingSaid(talk.behind(), talk.tongue)} ${SAID.speaksUp[talk.tongue]}`))
    const rows = talk.waits()
    const said = askThen(turn, d, at, 'they said when', () => (off ? thenSaid(at, now, talk.tongue) : offSaid([d.id], at, rows, now, talk.tongue)))
    return did('they want it brought again then', () => talk.finish(turn, said))
  }

  /** As loud as they want it. What they were asked stays before them, and what they could not hear is said again. */
  /** As with "Louder.", what stood before them stands: another at the next desk may have asked it, in the middle of their order. */
  const hearsThem = async (turn: Answering): Promise<void> => {
    if (turn.spoken || turn.signal.aborted) return
    const last = talk.recent(), hears = ofItselfSaid('hearsMe', talk.tongue)
    turn.spoken = true
    // While it is quiet the question may not be said again, and a "yes" would be to what they did not hear.
    const stood = talk.isQuiet() ? undefined : last, asks = questionsIn(stood?.text ?? '')
    const text = sayable([hears, asks, asks && stood?.second?.comes].filter(Boolean).join(' '))
    talk.keep({ ...talk.exchange(turn, text), ms: talk.now() - turn.since }, false)
    await talk.speak({ text, answers: turn.id, ...(stood && { keeps: stood }), from: [turn.step], decision: turn.asked?.id })
  }
  const turnUp = async (turn: Answering, wanted: Loudness): Promise<void> => {
    const last = talk.recent()
    const { said, clear, level } = await setLoudness(talk.devices, wanted, talk.tongue)
    if (turn.spoken || turn.signal.aborted) return
    turn.spoken = true
    const again = wanted === 'unheard' && level !== undefined && last ? last.full ?? last.text : undefined
    // What was asked is said again at that loudness, so that a yes is to it, and not to that.
    const text = sayable(again === undefined ? [said, questionsIn(last?.text ?? '')].filter(Boolean).join(' ') : clear ? again : `${said} ${again}`)
    talk.keep({ ...talk.exchange(turn, text), ms: talk.now() - turn.since }, false)
    await talk.speak({ text, answers: turn.id, keeps: last, from: [turn.step], decision: turn.asked?.id, code: [level === undefined ? 'the Pro did not say how loud it is' : `the volume is ${level} of 10`] })
  }

  const likely: ByCode['likely'] = (turn) => {
    const { heard, asked, stands } = turn, [came] = talk.openOf(stands.opens ?? [])
    if (talk.isQuiet()) return undefined
    const isRead = came !== undefined && wantsRead(heard, talk.reader.agents(), true) !== undefined
    if (came && (isYes(heard) || wantsIt(heard) || isRead)) return isUntold(came) || came.warning ? undefined : { text: talk.asPut(came, heard, isRead) }
    const of = ofItselfIn(turn, heard, asked), isAny = !turn.forRoom && !turn.isWhose
    /** "But don't tell Shop yet.", of the one that asks, and with no answer and no order beside it. */
    const isNotYet = (): boolean => {
      const bar = asked && !isIdea(asked) && NOT_YET.test(plain(heard)) ? forbidden(heard) : undefined
      return bar !== undefined && !mentioned(talk.reader.agents(), heard).some(({ agent, score }) => score >= NAMED && agent.id !== asked!.agent) && !isYes(bar.rest) && !leadsWithYes(bar.rest) && !isOrder(bar.rest)
    }
    const text = (isAny ? ofDeadline(turn)?.said : undefined) ?? toldIn(turn.whole ?? heard)?.says() ?? (saysOfItself(of, turn, asked) && !(of === 'hearsMe' && asked) ? itselfSaid(of) : undefined)
      ?? (isNotYet() ? notToldSaid([talk.nameOf(asked!.agent)], talk.tongue) : undefined)
    return text === undefined ? undefined : { text }
  }

  return { likely, isTheirAnswer, apart, answersBehind, known, isAt, pointsOf, saidOfOne, thenElse, pageSays, freshOf, whoWaits, whatDecided, wantsMode, setsIt, asksOfRule, whoseWish, ofOrder, justTold, stopsForGood, behindFrom, stopsFlat, callsStop, wouldStop, hasLasting: (here) => here.some(lasts), askToStop: (turn, agents) => askToStop(turn, agents, stopWork(talk.tongue)), rightsWho, liesOpen, putsOther, standsAnew, movesTo, askBehind, byCode }
}
