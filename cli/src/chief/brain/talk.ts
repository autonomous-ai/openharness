/**
 * One talk with the person, begun by either side the same way: they tap and lead, or Chief asks for a minute (opening.ts). It
 * goes on by itself, from one thing that waits to the next they picked (picking.ts), until nobody speaks or one says goodbye.
 *
 * Code answers what needs no model, in the time speech takes: a decision is told in its own words, one of its options said back
 * is sent, "later" and "again" are done. The model gets the rest (brief.ts). What became of words for an agent is said by code
 * alone (speech.ts): never by the model, which says "sent" whether it sent or not.
 *
 * What the talk stands on is written with each line of it, so that a yes at another Pro, or to a Chief that has just started
 * again, is to what was asked here.
 *
 * Each step is written down for whoever watches (steps.ts), and nothing waits for that.
 */
import { byItsName, inOrderOf, namesTwo, othersCame } from './saidWhom.js'
import { refused } from './refused.js'
import { actOf, besideName, isOfWhatWent, isOnlyAsked, isOther, isOwnWord, meantBy, nearIn, ofTalk, toStranger, withName } from './nearName.js'
import { openTopics } from './topics.js'
import { ALONE_MS, openMoment } from './moment.js'
import { asksMode } from '../decide/mode.js'
import { errorKind } from '../../lib/log.js'
import { placeOf } from './placeOf.js'
import { finishOf, newSince } from '../listen/presence.js'
import { redact } from '../listen/redact.js'
import { moreIn, othersIn } from '../shared/toldAgain.js'
import type { ChiefAgent, ChiefLine, Decision, Trace } from '../types.js'
import { asHeard } from '../decide/advice.js'
import { waitingFor } from './stillWaits.js'
import { EXCHANGES, openBrief, took, type Exchange, type Stands } from './brief.js'
import { callsOff, placeIn } from './callsOff.js'
import { bringsNothing, halts, isStopping, mayLeave, needless, STOP_MS, maybeStops, stopsThat, onlyStops, wantsNone } from './change.js'
import { limitsIt, turnsRound } from './behindIt.js'
import { isBreach, isIdea, isOpen } from './check.js'
import { heardOpenSaid, saysStillOpen } from './speech.js'
import { isToLook } from './orderToOne.js'
import { ideaOpening, asksForIdea, wantsNew } from './initiative.js'
import { hasAsked, takeByName } from './byName.js'
import { isToChief, maySaySoLittle } from './silence.js'
import { isPlainYes, isYesPastNod, isYesTo, leavesIt, onlyNotes } from './anew.js'
import { newCode } from './offerMark.js'
import { isBareYes, isUnsure, type Again, type Turn } from './deliver.js'
import { openFeelings } from './feeling.js'
import { handsTo } from './hands.js'
import { asksWhether, addsToIt, asksThem, passesOn, afterYes, clauses, isShaky, sendsOff, thinksAloud, asksAgain, asksAPerson, asksBackground, asksDecided, asksIfSo, asksPicture, asksStatus, asksView, asksWhatFor, asksWhy, beginsNo, breaksOff, content, doubts, hadEnough, isAnswer, isBegun, isForChief, isBareHum, isHum, isNo, isNoRetry, isNoise, isNote, isOrder, isQuestion, isRetry, isYes, isYesOrNo, letsItBe, namesThing, onlyAnswers, ordersIt, plain, readsAsAnswer, saysBye, shares, shortOf, type Tongue, tongueOf, wantsMore, wantsQuiet, namesAThing, asksForIt, stopsShort, saysStop, leavesAsIs, takesUp } from './heard.js'
import { withLoose, asSaid, bareWords, callsChief, callsEm, withJoin } from './lead.js'
import { agrees_, letsGo } from './letgo.js'
import { unlooped } from './unlooped.js'
import { EXACT, handles, mentioned, NAMED, named, namedIn, onlyNames as isOnlyOf, yourComputer } from './names.js'
import { picksOne } from './choice.js'
import { matterOf } from './matter.js'
import { withRest, asksOtherThing, leftOf, pointsAt } from './thatOne.js'
import { asksOwn } from './plain.js'
import { CHANGE_MS, toldTo, yesOrNoIn } from './other.js'
import { aloudOf, quickSaid } from './quickOne.js'
import { againMs, asksOfItself, isWait, hasNoTime, isBusy, isNear, isPassed, newsAndSaid, JUST_BACK_MS, meanwhileSaid, openingSaid, openOpening, quietOverSaid, restMs, wantsIt } from './opening.js'
import { whenTaken } from './microphone.js'
import { openPause, type Paused, type Stood } from './pause.js'
import { reportQuestion, warningOf } from './talk/warning.js'
import { wantsTopic } from './picking.js'
import { holdLooks } from './reason.js'
import { openReports } from './report.js'
import { callsSomebody, forWhom, isCall, doubtedBeside, isChiefs, recognizerDoubts, orderBehind, orderBeside, withoutChiefs, withoutMachines, namesSomebody } from './room.js'
import { SessionFailed } from './session.js'
import { limitsIt as limitsOrder, saysWhatStays, goesOf, keyOf, takesIt } from './second.js'
import { limitNow } from './limitNow.js'
import { lastPart } from './frontWords.js'
import { ownOf } from './stoodWhole.js'
import { asksThemAgain, noThinkingSaid, aloud, asksHalf, calledOffSaid, notYetSaid, sendingSaid, asksWhole, leaveSaid, questionsIn, restSaid, SAID, whatSaid, sentences, bareOption, crowdSaid, notToldSaid, sendsSaid, tellNowSaid, tellSaid } from './speech.js'
import { untraced } from './steps.js'
import { openVoice, type Clip } from './voice.js'
import { asksOnly } from './deadline.js'
import { wantsTime } from './time.js'
import { steers } from './steers.js'
import { lastingIn, lastingOf } from './lasting.js'
import { KNOWN, calledOf, isFarBelow, isNoneOf, isNotThem, nearer, openRoom, SURELY, usualOf, wasForMe, type Overheard } from './toWhom.js'
import { setsLoudness } from './volume.js'
import { loudness } from './volume.js'
import { speaksOfIt } from './could.js'
import { mostly, readingSaid, type Reading } from './reads.js'
import { asksLater } from './when.js'
import { openMakes } from './talk/makes.js'
import { openStandsOn } from './talk/stands.js'
import { openSays, type Unsent } from './talk/says.js'
import { openAsksBack } from './talk/asksBack.js'
import { openByList } from './talk/byList.js'
import { openAnswers, sinceOwn } from './talk/answer.js'
import { openByCode } from './talk/byCode.js'
import { openByModel } from './talk/byModel.js'
import { openStanding } from './talk/standing.js'
import { openEarly } from './talk/early.js'
import { FIRST, HELLO, isWaited, openSelf, REST, SETUP } from './talk/self.js'
import { openTooks } from './talk/tooks.js'
import { openStretches } from './talk/stretches.js'
import { openLost } from './talk/lost.js'
import { openOwed, PAUSE_MS } from './talk/owed.js'
import { endsQuiet, quietWish, unsentSaid } from './quiet.js'
import { DONE_HOLDS_MS } from './done.js'
import { asks as mayAsk } from './still.js'
import { withoutTags } from './offerMark.js'
import { TABLE_MS, BACK_LETTERS, isAskedBy, onlyCameFor, putsOwn, LIMITS, standsOf, type Ahead, type Answering, type Before, type Talking, type TalkOptions } from './talk/talking.js'
import { type Theirs, theirWords, toldSince, toldToday } from './toldChief.js'
import { openLate } from './talk/late.js'
import { isKeptFrom, wantsItAsked } from './ownMind.js'
import { sentByChief, wasNow, type Was } from './whereWas.js'
import { turnsDown } from './whichOpen.js'

export { LIMITS, type Limits } from './talk/talking.js'

export interface Talk {
  line(line: ChiefLine): void
  /** What was said at another computer of theirs is in the file: it is one talk. */
  shared(): void
  /** What the person said, while it is being answered. */
  turn(): Turn | undefined
  /** The step of the talk that is on. */
  talking(): string | undefined
  /** The agent that they are talking with themselves, where there is one. */
  talkingWith(): string | undefined
  /** What waits for them has changed: Chief may begin a talk with it. */
  changed(): void
  /** The one that the talk is in. */
  tongue(): Tongue
  /** The languages they lately spoke with Chief in. */
  tongues(): Tongue[]
  /** The session is a new one: it is told everything again. */
  fresh(): void
  /** The model refuses us from now on, or answers again (reach.ts). [until]: its day is used up, and it can from then on. */
  model(isOut: boolean, until?: number): void
  /** This version runs for the first time, and can think: Chief says so by itself. [done]: it was said. */
  isNew(version: string, done: () => void): void
  /** All of what was said is read: where that is nothing, Chief says who it is. */
  meets(): void
  close(): Promise<void>
}
/** Past this many tokens its session is a new one. Up to here a longer conversation is no slower to its first word, as the server keeps what it
 *  has read: 0.7 s at 5,000 to 10,000 and at 25,000 to 30,000 alike, over six talks of 119 turns (measured 2026-12-30); at 60,000 it was 3.7 s. */
export const TALK_HOLDS = 30_000
/** And past this many a short one is made ready beside it, also within a talk: nine in ten first words came within 1.4 s below it, and within 2.1 and 3.9 s above (349 turns, 2026-12-31), as
 *  a server that has lost a long one reads all of it anew. It begins with some 8,500, and a turn is about 450. */
export const TALK_RENEWS = 15_000
/** What may stand of what Chief said last with nothing asked by it. */
const LEAVES_NOTHING: ReadonlySet<string> = new Set(['went', 'tells', 'did'])
/** A talk in which nothing is heard or said for so long holds the looks no longer. */
/** So many of what got no answer are kept. */
const UNANSWERED = 8
const TALK_IDLE_MS = 60_000
/** How long what an agent in another app asks is left to them alone, where it is the one they wrote to last. */
const WITH_APP_MS = 2 * 60_000
/** Who shuts the light so soon after it opened had not meant to open it. */
const UNMEANT_MS = 1_000
/** So long after that tap the end of its recording may still come. */
const UNMEANT_TOLD_MS = 2_000
/** A call beside the Pro goes on for so long after what was last heard of it. */
const CALL_MS = 60_000
/** Someone who began to speak has said something by then, or never will. */
const SPEAKING_MS = 60_000
/** So long nothing of an agent's is quoted, once one of their messages was refused. */
const BARE_MS = 10 * 60_000
/** A word more on what was just sent is no longer than this. */
const A_FEW_WORDS = 6
/** This far under how loud they mostly are (toWhom.ts `nearer`), it is more often somebody else. */
const FAR = -1.5
/** For what cannot be taken back it is so from 4 dB under that on: of 35 sentences of theirs in a day none was more than 1.5 dB under it, and the room's were 6 and more (2026-12-31). */
const FAR_FOR_GOOD = 0
/** Who speaks from one place is as loud, to so many dB. */
const SAME_PLACE = 4
/** From here on nobody can be sure that they are not. */
const FARTHER = -1
/** The judge's word counts for no more than this: a bare "Yes." behind Chief's question is 7 whoever says it, so there the voice and the room have to count. */
const MOST = 3
/** So much has to speak for Chief before it answers: beside two people who talk with each other a word too many is worse than one too few. */
const ENOUGH = 0.5
/** And from here on clearly quieter: about six dB under what they mostly are (silence.ts). */
const QUIETER = -0.5
/** What they say to stop or change what has just gone: it never waits for the judge to be sure. */
const STOPS = /^(?:(?:oh|please|actually|sorry|wait|ok|okay|ê|à|ơ|thật ra|xin lỗi) )*(?:no|not|don t|do not|never|cancel|stop|wait|hold on|undo|scratch|(?:i )?(?:have |ve )?changed my mind|take (?:it|that) back|forget|hủy|huỷ|đừng|dừng|khoan|thôi|bỏ|không|rút lại|đổi ý)(?= |$)/
/** Before the name of whom they call. */
const CALLS = /^(?:hey|hi|hello|ok|okay|and|ê|này|nè|alo) /
/** So many words that were asked about as a name are kept for a talk. */
const MOST_MAYBE = 20
/** Another Chief beside this one has answered what this one said by then. */
const BESIDE_MS = 30_000
/** What another Chief says beside this one, word for word: in an office with more Pros than one it is the room's, whatever was asked. */
const ANOTHER_CHIEF = { acting: false, maybe: false, isOurs: false, isSure: false, forRoom: 'another Chief beside this one', isCall: true, isChiefs: true } as const
/** As the recognizer wrote it: "Nothing needs you right now." has the words of a question, and is none. */
const asksSomething = (heard: string): boolean => heard.includes('?') || (!/[.!…]\s*$/u.test(heard) && isQuestion(heard))
/** Who got silence says it again within this. */
const AGAIN_MS = 45_000
/** How many of the last say how loud they mostly are. */
const OF_LATE = 10
/** And how many say where they are nearest, for what cannot be taken back. */
const MEASURED = 50
/** Somebody who calls "Stop." again and again from far away is asked no more often. */
const STOP_ASKED_MS = 10 * 60_000, LASTING_ASKED_MS = 10_000
/** "You sound far away." is said once in so long, over all talks, until somebody near takes it up: a loudspeaker that talks all day had it 18 times in 40 (2027-01-02). */
const CLOSER_MS = 60 * 60_000
/** Words can be made out so long after they were said. */
const LATE_MS = 5_000
/** "The pinwheel. Or": they are not sure of it, and are asked for the rest. */
const DOUBTS_IT = /^(?:or|if|unless|hay|hoặc|nếu)(?![\p{L}\p{N}])/iu
/** Who tells Chief something goes on within this, and had told it something among so many of their last. */
const TELLS_ON_MS = 20_000, TELLS_IN = 3
/** The judge is clearly against it: of nineteen that they said again themselves in 18 made-up days, none was to send anything. */
const AGAINST = -2
/** And under this it is sure enough to leave a question unanswered in a talk with nobody else heard. The one that is asked first gives what people ask each other -3.3 to -6. Ours, which answers in a slow
 *  minute of the other, gave one that was for Chief down to -3.9, and seven that people ask each other -4.9 or -5.0, 33 times of 35 (2027-01-02). */
const SURELY_ROOMS = -3, OURS_SURELY_ROOMS = -4.3
/** Behind what Chief said by itself the usual judge has to be surer still: the person's own question had -3.5 there, and a colleague's to the next desk -5 (2027-01-02). */
const NEWS_SURELY_ROOMS = -4
/** What they did themselves is asked of who was there: Chief. What "you" have, or how a thing is, may be asked of anybody at the desk. */
const WE_DID = /(?:^| )(?:(?:did|have|had) (?:we|i)(?! got(?= |$))|mình|chúng ta)(?= |$)/u
/** So long what was spoken of with Chief is what they ask about, where their question takes it up. */
const TAKES_UP_MS = 60 * 60_000
const WENT_ON = 'they went on, so this is not answered any more'
/** What they ordered is Chief's to see to for a day. */
const ORDERED_MS = 24 * 60 * 60_000
/** The rest of a sentence comes within this. */
const JOIN_MS = 12_000
/** "Actually, the sandals" without a full stop is all of it once they are silent for so long: "No, the big" goes on within that. It had waited for twelve seconds. */
const UNENDED_MS = 3_000
/** No microphone waits longer behind a pause: the same words later are another time of saying them. */
const SAME_PAUSE_MS = 20_000
/** So many pauses of a recording are kept. */
const MOST_STOOD = 12
/** Of two recordings the first ended so much before the other at least. What was known of one at its pause, and all of it a moment later, have nearly the same end. */
const EARLIER_MS = 200
/** The last words of a recording are there within this, or never come: nothing goes by the others then. */
const LAST_WORDS_MS = 5_000
/** "Just the Garden one.", "Gửi cho Site thôi.": what may stand beside a name that picks one. */
const PICKS = new Set(['just', 'only', 'send', 'still', 'go', 'one', 'order', 'chỉ', 'gửi', 'vẫn', 'thôi', 'cái', 'cho', 'của', 'bên'])
/** "Tell them to plant tulips instead." */
const POINTS_BACK = /(?:^| )(?:them|they|it|him|her|instead|nó|họ|thay)(?= |$)/u
/** "Neither." */
const NONE_OF = /^(?:(?:no|oh|thôi) )*(?:none|neither|nothing|không (?:cái|bên|đứa|ai) nào)(?: of (?:them|those|it))?(?: (?:please|thanks|cả|hết))*$/u
const BOTH = /^(?:(?:yes|just|send|ừ|gửi) )*(?:(?:them )?both|all(?: of them)?|(?:cho )?(?:cả hai|cả|tất cả|hết))(?: (?:of them|please|bên|nhé|đi|luôn))*$/u
/** An answer that was cut off so soon by words said before what it answers is given once more, with those. */
const OVERTAKEN_MS = 4_000
/** An order Chief asked back about is still meant for this long. */
const ORDER_MS = 2 * 60_000

/** So many of what was finished while they were away are read for whether it is done; the others have stopped. */
const MOST_JUDGED = 12
/** While it is put together. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] }

export function openTalk({ book, reader, decisions, notes, delivery, devices, session, report, standing, log, now = Date.now, limits = LIMITS, trace: write = untraced, about = () => undefined, behind = () => ({ agents: 0, starting: false }), still = async () => true, isUrgent = () => false, isOut = () => false, checkOut = async () => isOut(), isCutOff = () => false, isLimited = () => false, whom = async () => undefined, through = async () => undefined, aside = async () => undefined, reads, bears, touches, tells, otherPart, opensNothing, wroteSo, isDone, ends, isQuietOver, claims, orders, called, isMisheard, becomes, oneOrder, topicElse, asWritten = (d) => d, ideas, isElsewhere = false, isApart = false, isTheirs, tryNow = () => {}, ended = () => {}, onLive = () => false, heardThere = () => false, modes = { get: () => 'ask', set: () => {} }, isMicHeld, watchMic = () => () => {} }: TalkOptions): Talk {
  const talk = {
    book, reader, decisions, notes, delivery, devices, session, report, standing, log, now, limits, write, about, behind, still, isUrgent, isOut, checkOut, isCutOff, isLimited, whom, through, aside, reads, bears, touches, tells, otherPart, opensNothing, wroteSo, isDone, ends, isQuietOver, claims, orders, called, isMisheard, becomes, oneOrder, asWritten, ideas, isElsewhere, isTheirs, tryNow, ended, onLive, heardThere, modes,
    topics: openTopics(topicElse),
    moment: openMoment(now),
    endedAt: 0,
    isQuiet: (): boolean => !talk.current?.speaksUp && !talk.hushed?.isOver && (talk.pro?.quiet === true || (talk.hushed !== undefined && now() < talk.hushed.until)),
    toldTheirs: false,
    past: [],
    unanswered: [],
    tongue: 'en',
    opened: [],
    underWay: new Map<string, NonNullable<Exchange['sent']>[number]>(),
    counted: new Map<string, number>(),
    queue: [],
    unheard: [],
    unsaid: [], turnedDown: new Set(),
    feelings: openFeelings(),
    halfHeard: new Set<string>(),
    way: 0,
    isLocked: false,
    bareUntil: 0,
    lean: new Set<string>(),
    put: new Set<string>(),
    reminded: new Set<string>(),
    finished: [],
    broken: [],
    theirs: [],
    backAt: Infinity,
    byes: 0,
    garbled: { in: '', times: 0 },
    closed: false,
    moments: 0,
    greeted: 0,
    lost: new Map<string, Again>(),
    heldSteps: new Map<string, string>(),
    heldWhy: new Map<string, string>(),
  } as unknown as Mutable<Talking>

  const letGo = (): void => {
    clearTimeout(talk.holding?.idle)
    talk.holding?.release()
    talk.holding = undefined
  }
  const stayOn = (): void => {
    if (!talk.talking) return
    // Chief reads while the introduction is open, and gives way only while it answers them.
    if (talk.owesRest()) return letGo()
    clearTimeout(talk.holding?.idle)
    talk.holding = { release: talk.holding?.release ?? holdLooks(isApart), idle: setTimeout(letGo, TALK_IDLE_MS) }
  }
  const raise = (id: string, at: number, isMissed?: true): void => {
    const { times = 0, heard = 0 } = talk.begun.raised.get(id) ?? {}
    // What was only announced comes again at a better moment, less often each time. What they heard, and left open, rests.
    talk.begun.raised.set(id, { times: times + (isMissed ? 1 : 0), at, due: at + (isMissed ? againMs(times + 1 - heard) : restMs(heard)), ...(heard && { heard }), ...(isMissed && { isMissed }) })
  }
  const spoke = (): (() => void) | undefined => {
    const was = talk.speaking
    talk.speaking = undefined
    clearTimeout(was?.late)
    clearTimeout(was?.still)
    return was?.release
  }

  const iso = (at: number): string => new Date(at).toISOString()
  const nameOf = (id: string): string => handles(talk.reader.agents()).get(id) ?? 'it'
  const whoHas = (id: string): string => {
    const d = talk.decisions.get(id), all = d ? [d.agent, ...d.also?.map(({ agent }) => agent) ?? []].map(nameOf) : []
    return all.length > 1 ? `${all.slice(0, -1).join(', ')} ${talk.tongue === 'vi' ? 'và' : 'and'} ${all.at(-1)}` : all[0] ?? 'it'
  }

  /** They ended it, and began none since: words that are made out now belong to that one. */
  let isOver = false
  /** The talk that ended last: when it began, and when it was over. */
  let lastTalk: { from: number; at: number } | undefined
  /** The watch of the computer's microphone while a talk is on, and whether another app took it in this one. */
  let unwatchMic: (() => void) | undefined, isMicTaken = false
  /** A call, or they dictate: the talk is over the way quiet ends one. */
  const watchesMic = (began: 'person' | 'chief'): void => {
    unwatchMic ??= whenTaken(watchMic, began === 'chief', () => {
      isMicTaken = true
      devices.over().catch((error: unknown) => talk.log(`talk: not ended for another app's microphone: ${errorKind(error)}`))
    })
  }

  /** What Chief said last by itself, and when: no answer to them, and they have said nothing behind it yet. [from]: it was in their talk, or on its way as that ended, and when that one began. */
  let ownSaid: { step: string; at: number; from?: number } | undefined
  /** What the last end took from before them, where they had only been silent. */
  let endedOn: { before?: Talking['before']; table?: Talking['table'] } | undefined
  const talkBegins = (began: 'person' | 'chief', why: string, from: string[] = [], isFresh = false, at = talk.now(), more: string[] = []): void => {
    isOver = false
    // A new talk of Chief's: what a lost one had left before them is no more, and a yes to its opening is none to that.
    if (began === 'chief' && !talk.talking) { const d = talk.onTable(); talk.forget(d ? { id: d.id, at: talk.now() } : talk.askedLast) }
    if (!talk.talking) { isChiefsTalk = began === 'chief'; ownSaid = undefined }
    talk.talking ??= { isFresh, offerCode: newCode(), step: talk.write({ kind: 'conversation', title: began === 'person' ? 'They began to talk' : 'Chief began to talk', began, code: [why, ...more], ...(from.length && { from }) }), at }
    watchesMic(began)
    stayOn()
  }
  /** The Pro speaks: a talk is on there, also where the last one ended while this was on its way. News had been said so, and the question behind it was in no talk, and had silence (2027-01-02).
   *  What it puts to them stands before them, though the end had cleared that. */
  const speaksIn = ({ step, answers }: Clip): void => {
    if (!talk.talking) {
      // Theirs goes on: what was said in it is said here. "Quiet, please." was the room's where that was not known (2027-01-02).
      const goesOn = lastTalk && talk.now() - lastTalk.at < LATE_MS ? lastTalk.from : undefined
      const its = [talk, endedOn].find((one) => one?.before?.step === step), { before, table } = its ?? {}
      talkBegins(answers === undefined ? 'chief' : 'person', answers === undefined ? 'what Chief had to say was on its way as the last talk ended' : 'their words were made out after the end, and are answered', [], false, goesOn ?? (newest !== undefined && newest.turn.id === answers ? newest.turn.since : talk.now()))
      if (its) Object.assign(talk, { before, table })
    }
    const from = saidHere().some((one) => one.heard !== '') ? talk.talking!.at : undefined
    if (answers === undefined && ownSaid?.step !== step) ownSaid = { step, at: talk.now(), ...(from !== undefined && { from }) }
  }
  /** What they said last, what stood before them then, and whether they heard its answer to the end. */
  let newest: { turn: Answering; before: Talking['before']; table: Talking['table']; isHeard?: true } | undefined
  /** [goesOn]: at another Pro, or here once the cable is back. After any other end nothing it asked is before them any more. */
  const talkEnds = (how: 'silence' | 'touch' | 'goodbye' | 'lost' | 'elsewhere', code: string[] = []): void => {
    const goesOn = how === 'lost' || how === 'elsewhere', isTaken = how === 'lost' && isMicTaken, cameFor = talk.before?.cameFor ?? []
    newest = undefined
    endedOn = how === 'silence' ? { before: talk.before, table: talk.table } : undefined
    unwatchMic?.()
    unwatchMic = undefined
    isMicTaken = false
    if (isTaken) code = [...code, "another app took the computer's microphone"]
    if (goesOn && talk.before?.offer?.fact !== undefined) talk.before = undefined
    if (how === 'lost' && (talk.before || talk.table)) {
      if (talk.before) talk.breaks()
      else talk.forget({ id: talk.table!.id, at: talk.table!.at })
      try { talk.lastAt = talk.book.write('talk', { t: iso(talk.now()), heard: '', said: '', lost: true, ...talk.withOthers() }, talk.lastAt).w } catch (error) { talk.log(`talk: that its line broke was not kept: ${errorKind(error)}`) }
    }
    if (!goesOn && (talk.before || talk.table)) {
      const d = talk.onTable()
      talk.forget(d && { id: d.id, at: talk.now() })
      talk.letGoBy(how === 'touch')
      try { talk.lastAt = talk.book.write('talk', { t: iso(talk.now()), heard: '', said: '', over: true, ...(how === 'touch' && { by: 'tap' }), ...talk.withOthers(), ...(d && { table: d.id }) }, talk.lastAt).w } catch (error) { talk.log(`talk: its end was not kept: ${errorKind(error)}`) }
    }
    if (talk.talking) talk.write({ id: talk.talking.step, ended: talk.talking.isLater && how === 'goodbye' ? 'later' : how === 'elsewhere' ? 'lost' : how, ms: talk.now() - talk.talking.at, ...(code.length && { code }) })
    if (talk.talking) lastTalk = { from: talk.talking.at, at: talk.now() }
    // They talked of something else until they were silent, and never heard what Chief had come for: it does not rest as what they heard does.
    if (how === 'silence') for (const [id, was] of talk.begun.raised) {
      if (cameFor.includes(id) || (isPassed(was) && was.at >= (talk.talking?.at ?? Infinity))) talk.begun.raised.set(id, { ...was, due: talk.now() })
    }
    // Asked something before the quiet that they want, they said nothing more: it is quiet all the same.
    if (talk.quietNext !== undefined) { talk.hushed = { until: talk.quietNext.until, isTold: true }; talk.quietNext = undefined }
    talk.talking = undefined
    talk.garbled = { in: '', times: 0 }
    if (!goesOn) talk.tongue = talk.lastTongue(talk.pro?.device)
    talk.lean.clear()
    talk.put.clear()
    letGo()
    talk.endedAt = talk.now()
    talk.isFaded = how === 'silence'
    if (!goesOn) {
      // Not in its middle: a new conversation is slow to its first word (part 6).
      talk.session.between?.()
      talk.begun.shutAt = how === 'touch' ? talk.endedAt : 0
      talk.queue = []
      talk.after = undefined
      talk.decisions.put()
    }
    if (isTaken) talk.opening.taken()
    talk.opening.poke()
    talk.ended()
  }

  talk.ordered = () => {
    const agents = new Map(talk.reader.agents().map((agent) => [agent.id, agent]))
    return talk.past.filter((one) => talk.now() - Date.parse(one.t) < ORDERED_MS).flatMap((one) => (one.sent ?? []).flatMap((to) => {
      const agent = agents.get(to.agent), words = to.text?.split('\n')[0]
      return agent && to.ok && words ? [{ agent: agent.id, who: nameOf(agent.id), words, isAtWork: agent.state === 'working' }] : []
    }))
  }
  /** What came of this order they were not told, or not when it was said to an empty room: that once more (opening.ts). */
  const isNews = (order: string): boolean => { const was = talk.begun.raised.get(order); return !was || (was.isMissed === true && was.times < 2) }
  /** Chief has begun with each of these before. */
  const isAgain = (ids: string[]): boolean => ids.length > 0 && ids.every((id) => talk.begun.raised.get(id)?.times)
  /** Its question itself was said to them, and not only that there is one. */
  const hasHeard = (id: string | undefined): boolean => { const d = id === undefined ? undefined : talk.decisions.get(id); return d !== undefined && talk.past.some(({ said }) => plain(said).includes(plain(questionsIn(d.spoken) || d.spoken))) }
  /** The agents they name, as they were heard. */
  const namesIn = (words: string): string[] => mentioned(talk.reader.agents(), words).map((one) => one.heard)

  /** `acting`: these words answer what they were asked, or are an order. `maybe`: they begin as one does, and name an agent or
   *  what waits. */
  const looksLike = (heard: string, asked: Decision | undefined, earlier: string | undefined): Pick<Answering, 'acting' | 'maybe' | 'isOurs' | 'isSure' | 'isNamed' | 'isOfRoom' | 'isHome' | 'forRoom' | 'isDoubt' | 'isCall' | 'isChiefs' | 'mayBeCall'> => {
    const does = doesWhat(heard, asked, earlier)
    // "Got a minute?" is no question that the weather could be the answer to.
    const stood = { agents: talk.reader.agents(), waits: talk.waits(), asked, before: talk.before?.opens ? undefined : talk.before?.text, isNear: talk.brief.near(heard) !== undefined }
    const hasSpoken = talk.talking !== undefined && talk.past.some((one) => one.heard !== '' && Date.parse(one.t) >= talk.talking!.at)
    // A "right" in the language of that call is still the call's: it would have been the yes to what Chief had asked (2026-12-29).
    const isOther = hasSpoken && tongueOf(heard, talk.tongue) !== talk.tongue, isLong = isOther && isCall(heard, { ...stood, isNear: talk.brief.near(heard, 3) !== undefined }), goesOn = talk.callAt !== undefined && talk.now() - talk.callAt < CALL_MS
    // Nobody who speaks two languages tells first which one comes: four sentences of theirs were thrown away by code as a call, two of them alone were answered (2026-12-30).
    // So whose the first long one is the model tells, as of any other. Once that was a call the rest of it is too.
    const mayBe = isLong && !goesOn
    if (mayBe) return { acting: false, maybe: false, isOurs: true, isSure: false, mayBeCall: true }
    if (isLong || (isOther && goesOn && isYesOrNo(heard))) return { acting: false, maybe: false, isOurs: false, isSure: false, forRoom: 'a call beside the Pro, in another language than they talk to Chief in', isCall: true }
    const whom = forWhom(heard, stood)
    // A question that nothing marks as the room's is for the one who has just answered: with a model that hung, "Did the bank call
    // back?" got twenty-four seconds of silence.
    const names = mentioned(talk.reader.agents(), heard)
    const latest = talk.past.findLast((one) => one.heard !== ''), hasSent = latest?.sent !== undefined && talk.now() - Date.parse(latest.t) < CHANGE_MS
    const isAsked_ = talk.before?.text.endsWith('?') === true, answers_ = asked !== undefined && isAnswer(asked, heard)
    const wish = quietWish(heard, talk.now())
    /** For nobody else, whoever is in the room. */
    const isPlain = (whom.to === 'chief' && !whom.isLoose) || (answers_ && onlyAnswers(heard, `${asked!.question} ${asked!.spoken} ${asked!.options.join(' ')} ${asked!.topic ?? ''} ${asked!.facts.join(' ')}`)) || (talk.before?.opens !== undefined && (isYesOrNo(heard) || wantsIt(heard)))
      || /(?:^| )chief(?= |$)/.test(plain(heard)) || wantsQuiet(heard) || (wish !== undefined && !wish.isNews) || (hasSent && (halts(heard) || (stopsThat(heard) && talk.now() - (talk.lastOrder ? talk.behindFrom() : 0) < STOP_MS))) || (isAsked_ && (asksAgain(heard) || asksWhy(heard) || asksWhatFor(heard) || agrees_(heard)))
    const isKnown = isPlain || whom.to === 'chief' || answers_ || (talk.before?.opens !== undefined && (isBusy(heard) || letsItBe(heard))) || isForChief(heard) || asksPicture(heard) || asksStatus(heard) || asksView(heard) || wantsMore(heard) || asksBackground(heard) || asksDecided(heard) || asksLater(heard) || asksMode(heard, talk.modes.get(), talk.before?.text) !== undefined || shortOf(heard) !== undefined || saysBye(heard) || hadEnough(heard, asked) || asksAgain(heard) || loudness(heard, asked, names.length > 0 || isOrder(heard)) !== undefined
    // One word that a topic has too makes nothing sure either: "close the window please".
    const topic = wantsTopic(talk.waits(), heard), isNamed = names.some(({ score }) => score >= EXACT) || (topic !== undefined && namesThing(heard, talk.waits().find(({ id }) => id === topic)?.topic ?? heard))
    // What people say in another language than the talk's has the same words in it, and is mostly theirs among each other; but a bare yes
    // or no to what was just asked is that in any.
    // What only sounds like a name may be any word: "is this seat free", with an agent called Site.
    const reads = isKnown || names.some(({ score }) => score >= NAMED) || (asked !== undefined && (handsTo(heard, asked, () => undefined) !== undefined || wantsTime(heard, asked) || letsGo(heard, asked) !== undefined))
    // Where nobody else was heard lately, whatever Chief knows how to answer is for it, and so is what they say in a few words right after
    // "Sent!": "no, yellow".
    const isMore = hasSent && whom.to !== 'room' && plain(heard).split(' ').length <= A_FEW_WORDS
    // A question is the model's to tell: "Will it rain?" is asked of Chief as well, and it says that it does not know.
    const isAsked = isQuestion(heard) && !asksAPerson(heard)
    // So is whether a first word is somebody's name, at home as well: "Đúng, mở đi." was silence, however often they said it (2026-12-30).
    const isNameOnly = whom.to === 'room' && whom.isLoose === true && !isAsked
    const isHome = !isNameOnly && (reads || isMore) && room.lean() > 0, isSure = isNamed || (isPlain && (!isOther || (isAsked_ && (isYesOrNo(heard) || agrees_(heard) || asksWhatFor(heard)))))
    const isOurs = whom.to !== 'room' && (isKnown || isNamed || speaksOfIt(talk.before?.text ?? '', heard, talk.reader.agents()) || (isQuestion(heard) && !asksAPerson(heard)) || does.acting || does.maybe || names.length > 0 || talk.brief.near(heard) !== undefined || (asked !== undefined && shares(heard, `${asked.question} ${asked.spoken} ${asked.options.join(' ')} ${asked.facts.join(' ')}`)))
    // In a loud office nothing but the words tells who speaks. Another language than they talk to Chief in is somebody else's, where it
    // speaks of nothing of theirs and does not begin as an answer. Before they have said a word in this talk it is in none of theirs yet:
    // "Got a minute?" "Đang bận." Whatever else is in doubt is for the model to tell, however long it is.
    const answers = (talk.before?.text.endsWith('?') === true || talk.before?.opens !== undefined) && (yesOrNoIn(heard) !== undefined || doubts(heard) || readsAsAnswer(heard, '') === 'plain' || asksIfSo(heard))
    const isDoubt = !isSure && (isNameOnly || (!isHome && whom.to === 'unsure' && !whom.isTheirs && !isForChief(heard) && !answers && hasSpoken && tongueOf(heard, talk.tongue) !== talk.tongue))
    const forRoom = (does.acting || does.maybe) && !isNameOnly ? undefined : whom.to === 'room' && !isAsked && !(isNameOnly && isSure) ? whom.why : isDoubt ? 'nothing in it says that it is for Chief' : undefined
    return { ...does, isOurs, isSure: isSure || isHome, ...(isHome && !isSure && { isHome: true as const }), ...(whom.isOfRoom && { isOfRoom: true as const }), ...(isNamed && { isNamed }), ...(forRoom && { forRoom, ...(isDoubt && { isDoubt }) }) }
  }
  /** Something in it says that it is somebody else's in the room. */
  const isRooms = (heard: string): boolean => { const looks = looksLike(heard, talk.onTable(), undefined); return looks.forRoom !== undefined && !looks.isDoubt }
  const doesWhat = (heard: string, asked: Decision | undefined, earlier: string | undefined): Pick<Answering, 'acting' | 'maybe'> => {
    const acting = (!isNote(heard) && ((asked !== undefined && isAnswer(asked, heard) && !doubts(heard)) || isOrder(heard))) || earlier !== undefined
    if (acting || isQuestion(heard) || isForChief(heard)) return { acting, maybe: false }
    const names = mentioned(talk.reader.agents(), heard).map((one) => one.heard)
    return { acting, maybe: ((names.length > 0 || wantsTopic(talk.waits(), heard) !== undefined) && ordersIt(heard, names)) || talk.saidOfOne(heard, asked) !== undefined }
  }
  /** To what Chief asked back with [last]: "Which one, Docs or Site?" is of agents, whoever asked it. */
  const isOwnAsk = (heard: string, last: Exchange | undefined): boolean => {
    const agents = talk.reader.agents()
    return asksOwn(agents, heard, namedIn(agents, questionsIn(last?.said ?? '')).length > 1)
  }
  /** What they said last to what is before them now, [asked] or an order of theirs, where it was more than a yes or a no. */
  const lastReply = (asked: Decision | undefined): string | undefined => {
    // The plain yeses since say nothing of it: "leave it", "Shall I have Timer end that?" "Yes." "Make each reminder come at once, yes?" "Yes."
    for (let at = talk.past.length - 1; at >= 0; at--) {
      const one = talk.past[at]!, stood = talk.past[at - 1]?.stands
      if (one.rest !== undefined && !asked && talk.now() - Date.parse(one.t) <= ORDER_MS) return one.rest
      if (!one.heard || one.sent?.length || talk.now() - Date.parse(one.t) > ORDER_MS) return undefined
      // They were told that something was not in it, or their yes was to nothing asked, and the question was put to them again since.
      if (at < talk.past.length - 1 && (asksHalf(one.said) || !one.said.includes('?'))) return undefined
      if (isBareYes(one.heard) && !takesIt(one.heard)) continue
      if (isYesOrNo(one.heard) || agrees_(one.heard)) return undefined
      // "Hold on." is over as they speak again.
      if (isQuestion(one.heard) || isWait(one.heard) || hasNoTime(one.heard)) return undefined
      return asked && ((stood?.asks ?? talk.past[at - 1]?.table ?? one.table) !== asked.id || Boolean(stood?.offer ?? stood?.crowd ?? stood?.later)) ? undefined : one.heard
    }
    return undefined
  }
  /** Their order that Chief asked back about, when these words may answer that. */
  const unfinished = (): string | undefined => {
    const said: string[] = []
    let from = talk.now()
    for (const one of talk.past.toReversed()) {
      const at = Date.parse(one.t)
      // "Can you hear me?" is for Chief, and no part of it.
      if (asksOfItself(one.heard) === 'hearsMe') { from = at; continue }
      // "Say it once more?" asks for all of it: what comes after that is an order by itself, or none. An "Okay" to it was the rest of the
      // order, and so was every word that the room said after that (2026-12-29).
      if (!one.heard || (one.sent?.length && one.rest === undefined) || !one.said.includes('?') || asksWhole(one.said) || from - at > ORDER_MS) return undefined
      // "Tell Site to rest and the other one to go on." "Sent to Site! The other one is Shop, right?": the first part went, and only the second waits.
      if (one.rest !== undefined) return [one.rest, ...said].join(' … ')
      said.unshift(one.heard)
      if (one.isOrder || isOrder(one.heard)) return said.join(' … ')
      // Chief's "?" since is about that: "Want to see it?" "Yes." sent the "Stop." (2026-12-30).
      if (isOwnAsk(one.heard, talk.past[talk.past.indexOf(one) - 1])) return undefined
      from = at
    }
    return undefined
  }

  /** One of what Chief has just asked about, and no yes, no or order: "The pinwheel", to "A pinwheel, or a sunburst?". */
  const isChoice = (heard: string): boolean => {
    const last = talk.before, d = talk.onTable(), its = content(heard)
    if (last && questionsIn(last.text) && /^(?:the )?(?:first|second|third|last|other|former|latter)(?: one)?$|^(?:cái|con|đứa) (?:đầu(?: tiên)?|thứ \S+|cuối|kia|sau)$/u.test(plain(heard))) return true
    if (!last || !its.length || isYesOrNo(heard) || isOrder(heard)) return false
    const of = new Set(content(`${questionsIn(last.text)} ${d && !isIdea(d) ? d.options.join(' ') : ''}`))
    return its.every((word) => of.has(word))
  }
  /** To "Which one?" a name alone is all of it: "cho Docs" reads as half of something. */
  const isPickAlone = (heard: string): boolean => {
    const its = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED), known = new Set(its.flatMap(({ agent, heard: word }) => content(`${word} ${agent.name}`)))
    return its.length > 0 && content(heard).every((word) => known.has(word)) && unfinished() !== undefined
  }

  /** Whether words of what they had begun may be missing. */
  const earlierDoubted = (earlier: string): boolean => talk.past.slice(-earlier.split(' … ').length).some((one) => one.isDoubted === 'all')

  /** The agents that "it" or "them" can mean: those Chief just spoke of, else the one whose question is before them, else whom
   *  their own last words were for or about. */
  const spokenOf = (last: Before | undefined, asked: Decision | undefined): string[] => {
    const said = last ? namedIn(talk.reader.agents(), last.text).map((agent) => agent.id) : []
    if (said.length) return said
    if (asked) return [asked.agent]
    const before = last && talk.past.at(-1)
    return before ? [...new Set([...took(before), ...named(talk.reader.agents(), before.heard).one.map((one) => one.agent.id)])] : []
  }

  /** What they told Chief today: of the talk held here at once, so that no turn waits for it, and of the whole day once it is read. */
  function readTheirs(): void {
    const at = talk.now()
    talk.theirs = theirWords(talk.past, toldSince(at))
    toldToday(talk.book, at).then((all) => { talk.theirs = all }, (error) => talk.log(`talk: what they told today was not read: ${errorKind(error)}`))
  }
  /** The same with what they said since that was read. */
  const theirsUntilNow = (): Theirs[] => { const from = talk.past[0]?.t ?? ''; return [...talk.theirs.filter(({ t }) => t < from), ...theirWords(talk.past, toldSince(talk.now()))] }
  /** The session holds nothing that it can be sure of: it is told all of it again. */
  const tellAnew = (): void => {
    talk.brief.fresh()
    talk.unheard = talk.past.slice(-EXCHANGES)
    readTheirs()
  }
  /** So many turns are not over yet, with all that they send: one that was cut off may still have an order on its way. */
  let atWork = 0
  /** Nobody is being answered, no order is on its way, and nothing waits for their word: no read-back, also behind a question of theirs, no offer, no question. */
  const isAtRest = (): boolean => !talk.closed && !talk.current && atWork === 0 && !(talk.lapsed && talk.now() - talk.lapsed.at < TABLE_MS) && waitingFor(talk.past, talk.now()) === undefined && talk.talking !== undefined && !talk.isQuiet() && !talk.isLimited() && talk.onTable() === undefined && !talk.queue.length
    && !talk.before?.text.includes('?') && Object.keys(standsOf(talk.before ?? {})).every((one) => LEAVES_NOTHING.has(one))
  /** A long conversation is slow to its first word once a server has lost it: a short one takes its place while nothing is open, with what was said last word for word and the older from the notes. */
  const shortens = (): void => {
    if (!isAtRest()) return
    talk.session.ahead?.(() => {
      const last = talk.past.at(-1), { text, taken } = talk.brief.anew({ past: talk.past, unheard: [...talk.past.slice(-EXCHANGES), ...saidHere().slice(0, -EXCHANGES)].sort((a, b) => (a.t < b.t ? -1 : 1)), theirs: theirsUntilNow(), tongue: talk.tongue, behind: talk.behind(), isBare: talk.now() < talk.bareUntil })
      return {
        text: withoutTags(`${text}They have said nothing yet: this is only for you to know. Write <say>Ready.</say> and nothing more.`),
        // What was said since is told with their next words.
        taken() { taken(); talk.unheard = talk.past.filter(({ t }) => last === undefined || t > last.t); talk.unsaid = [] },
      }
    }, isAtRest)
  }
  /** The model gave no answer to [turn]: what code can say, or it is asked once more. */
  const failed = async (turn: Answering, error: unknown): Promise<void> => {
    if (!(error instanceof SessionFailed)) throw error
    // Cut off before it was read: what it would have told the session is told again.
    if (!error.given) tellAnew()
    if (error.kind === 'cancelled' || error.kind === 'closed') return void turn.code.push(WENT_ON)
    // Said by code meanwhile, or told of once it is there.
    if (turn.spoken) return
    if (turn.hush !== undefined) return await talk.finish(turn, '')
    const isActing = turn.acting || turn.maybe, isMissing = error.kind === 'missing'
    const own = turn.sent.length || turn.words || isActing ? undefined : await talk.known(turn)
    talk.trace({ kind: 'fault', title: { timeout: 'The model did not answer in time', model: 'The model answered with an error', refused: 'The model server refused us', crashed: 'The session ended in the middle, twice', missing: 'Chief is still getting ready' }[error.kind], from: [turn.step], code: turn.sent.length ? ['what was sent is told, and nothing else'] : [] })
    // One text may be refused, where all else is answered: that has failed as any other. A refusal of their own model says nothing of ours.
    // Where its day is used up Claude Code ends with an error of the model's: another look, or an own answer by code, would only say less.
    if (error.kind === 'model' && talk.isTheirs !== true && await talk.checkOut()) return await talk.toldOut(turn)
    if (error.kind === 'refused' && !own && talk.isTheirs !== true) {
      if (await talk.checkOut()) return await talk.toldOut(turn)
      talk.bareUntil = talk.now() + BARE_MS
      talk.brief.fresh()
    }
    // Too much was asked of all who could answer: asked anew it would only be later.
    const isLimited = talk.isTheirs !== true && talk.isLimited()
    if (!own && !turn.sent.length && !turn.words && !isMissing && error.kind !== 'timeout' && !turn.isAgain && !isLimited) {
      return await talk.onceMore(turn).catch((again: unknown) => failed(turn, again))
    }
    // Words that may be for somebody else, and nobody has said that they are for Chief: nothing is said to them.
    if (!turn.isOurs && !turn.isMine && !own && !turn.sent.length && !turn.words && !isMissing && !talk.wasAtIt(turn) && (error.kind === 'timeout' || !isQuestion(turn.heard))) {
      return await talk.leave(turn, { as: 'room', why: 'no answer came, and they may not have spoken to Chief: nothing is said' })
    }
    // What is still being judged does not go behind what they hear now.
    turn.over.abort()
    // It looked all that time and found nothing: that is the answer. An order that was not carried out is told as that.
    // That it is their own model is said once; after it, as any model that does not answer.
    const isTheirsDown = talk.isTheirs === true && !talk.toldTheirs
    if (isMissing && !turn.sent.length && !turn.words && !own) return await talk.preparing(turn, error.setup, !!isActing || isOrder(turn.heard))
    const said = turn.sent.length || turn.words ? '' : own ?? (isActing ? talk.notSent(turn, talk.isCutOff() ? 'offline' : isLimited ? 'limited' : undefined) : isLimited ? noThinkingSaid(SAID.down[talk.tongue], talk.tongue, talk) : (talk.isCutOff() && !isTheirsDown ? SAID.offline : error.kind === 'timeout' && talk.hasLooked(turn) ? SAID.which : isTheirsDown ? SAID.theirsDown : SAID.down)[talk.tongue])
    if (said === SAID.theirsDown[talk.tongue]) talk.toldTheirs = true
    // What was sent is told, whatever became of the rest. Where the answer had begun, it ends there.
    await talk.finish(turn, said)
  }

  /** Chief's own code failed in [turn]. Their words are there, and silence said that nobody had heard them (2027-01-02): they are asked for them once more. Not where any of it went to an agent, as
   *  they would send that twice, nor where they were not for Chief. Quiet that they wanted in it begins all the same, and they hear so: it had been neither said nor kept. */
  const brokeDown = async (turn: Answering, error: unknown): Promise<void> => {
    // What has not gone yet does not go any more, and what was on its way is waited for: "on its way" was said of what never went (2027-01-02).
    turn.over.abort()
    const settled = Promise.allSettled(turn.done.values()).then((all) => (all.some(({ status }) => status === 'rejected') ? 'lost' : 'known') as 'lost' | 'known' | 'going')
    const became = await Promise.race([settled, new Promise<'going'>((done) => { const late = setTimeout(() => done('going'), talk.limits.judged); turn.release.push(() => clearTimeout(late)) })])
    const isGone = turn.sent.length > 0 || became !== 'known', isOthers = turn.isRooms || turn.isCall || turn.isChiefs || turn.forRoom !== undefined || (!turn.verdict && nearer(turn.loud, louds(turn.loud)) <= FAR)
    // What they asked beside it has no answer, and they hear that too.
    const after = turn.quietAfter ?? turn.quietElse
    if (turn.hush === undefined && after !== undefined && !turn.isHushTold) Object.assign(turn, { hush: after, isOwed: !turn.isAnswered })
    const isHushed = turn.hush !== undefined && !turn.isHushTold && !isOthers
    // Who taps and asks while it is quiet is answered.
    const isShut = turn.hush !== undefined || (talk.isQuiet() && (!turn.isOnQuiet || !talk.talking)), isAsked = !isGone && !isOthers && !turn.words && !turn.isAnswered && !isShut
    const at = placeOf(error)
    talk.log(`talk: a turn failed: ${errorKind(error)}`)
    talk.trace({ kind: 'fault', title: 'Something of Chief\'s own broke in this turn', from: [turn.step], code: [`${errorKind(error)}${at && ` at ${at}`}`, isHushed ? 'they wanted quiet: it is, and they hear so' : isAsked ? 'they are asked to say it again' : 'nothing more is said of it'] })
    if (turn.signal.aborted || talk.closed) return
    if (isHushed) {
      // What broke may stand in the way of this as well: then they hear of the quiet alone.
      if (!turn.spoken) await talk.finish(turn, '').catch((again: unknown) => talk.log(`talk: its quiet was not told whole: ${errorKind(again)}`))
      if (!turn.isHushTold) await talk.speak({ text: '', answers: turn.id, from: [turn.step] })
      return
    }
    if (!isAsked && !isGone) return await talk.listenOn(isOthers ? undefined : true)
    const text = isAsked ? SAID.sorry[talk.tongue] : turn.clip && turn.clip.text !== turn.held ? '' : talk.outcome(turn) || (became === 'lost' ? SAID.maybeWent : turn.clip ? { en: '', vi: '' } : SAID.underway)[talk.tongue]
    if (await talk.speak({ text, answers: turn.id, from: [turn.step], ...(talk.before && { keeps: talk.before }) }) === undefined || !isAsked) return
    talk.keep(talk.exchange(turn, talk.feelings.words(text)), false)
    turn.spoken = true
  }

  let renewedAfter: Before | undefined
  talk.listenOn = async (renews, answers = talk.current?.id) => {
    // What was begun is said to its end, and they are listened to after it.
    const begun = answers === talk.current?.id ? talk.openClip() : undefined
    if (begun) return void await talk.speak({ text: '', answers, from: [talk.current!.step], ...(talk.before && { keeps: talk.before }) }, begun)
    const isFirst = renewedAfter === undefined || renewedAfter !== talk.before
    if (renews) renewedAfter = talk.before
    await talk.devices.end((renews && isFirst) || undefined, answers)
  }
  /** Whether [turn] is for Chief, where code is not sure: the model is asked first, for one word (toWhom.ts). Nothing was said or done yet. */
  const room = openRoom(() => talk.now())
  /** What the model took for the room's last. Who says it again had meant Chief. */
  let passed: { heard: string; at: number; /** Nothing was said to a mode that they may have asked for: said again it is theirs. */ isMaybe?: boolean; /** The judge was clearly against it. */ isAgainst?: boolean } | undefined
  /** What was said last to somebody else of two of their agents: "tell both of them" is of these (deliver.ts). */
  let remark: { heard: string; at: number } | undefined
  const REMARK_MS = 60_000
  /** Chief has neither heard nor said anything since. */
  const remarkNow = (): string | undefined => (remark && talk.now() - remark.at < REMARK_MS && remark.at >= Math.max(talk.before?.at ?? 0, Date.parse(talk.past.at(-1)?.t ?? '') || 0) ? remark.heard : undefined)
  /** What Chief had said last as somebody else in the room asked something. */
  let askedAfter: Before | undefined
  /** What Chief had said last as a question came ([by]), from whoever it was and whatever the judge makes of it. It holds from the moment that is heard: "Do you want a coffee?", and "Yes."
   *  before anything was said to it, had sent "Delete them" right behind its read-back (2027-01-02). Chief's [next] words end it, and before what cannot be taken back only once they were heard out. */
  let between: { before: Before; by: Answering; /** By its sign or its words, whatever stop was written behind it. */ isSure: boolean; /** The judge has it for the room's: their own "Is it tested?", and "Yes." right behind it, is the yes to what Chief had asked. */ isRooms?: boolean; next?: Before } | undefined
  const isBetween_ = (turn: Answering): boolean => {
    // A no sends nothing that could not be taken back.
    if (!between || between.by === turn || !talk.before || isNo(turn.heard)) return false
    const { second, offer } = between.before, isLasting = second !== undefined || (offer !== undefined && lastingOf(offer.words) !== undefined) || (turn.asked !== undefined && lastingIn(turn.asked, turn.asked.yes) !== undefined)
    // "Yes.", and at once a question that was made out before it: which of them was first is not sure enough for what cannot be taken back.
    if (between.before === talk.before) return isLasting || (between.isSure && between.isRooms === true && turn.from >= between.by.from)
    between.next ??= talk.before
    // "Can you keep the last one?" "Should I ask Bakery to delete them, but keep the last one?": what Chief says takes that question up with a word of it, and the yes is to this.
    const all = between.by.whole ?? between.by.heard, had = new Set(content(between.before.text)), says = new Set(content(talk.before.text))
    if (content(all).some((word) => says.has(word) && !had.has(word))) return false
    return isLasting && between.next === talk.before && (endedAt < talk.before.at || turn.from < endedAt)
  }
  /** "Do you want a coffee.", as the recognizer writes some. */
  const mayAskSomething = (all: string): boolean => asksSomething(all) || isQuestion(all.replace(/[.!…\s]+$/u, ''))
  /** The recording that was told as it was at the pause, its last words still to come. */
  let mayChange: string | undefined
  /** Why words of that recording are doubted. */
  let whyDoubted: { id: string; why: string } | undefined
  /** Nobody has touched it: Chief began this talk. */
  let isChiefsTalk = false
  /** They who talk with Chief are heard however softly: by its name or an agent's, by one word, or by what steers it. */
  const isMeant_ = (heard: string, whole?: string): boolean => callsChief(heard, whole) || steers(heard) || mentioned(talk.reader.agents(), heard).some(({ score }) => score >= NAMED)
  /** It names an agent of theirs, and no thing that is called the same ("the kettle is still hot"), or steers Chief. */
  const namesTheirs = ({ heard }: Answering): boolean => steers(heard) || mentioned(talk.reader.agents(), heard).some(({ score, heard: name }) => score >= NAMED && !namesAThing(heard, name) && (name.includes(' ') || !new RegExp(`(?:^| )(?:the|a|an|my|your|our) ${plain(name)}(?= |$)`, 'u').test(plain(heard))))
  /** So it is with a tap that sent it, after a touch, and as the answer to what Chief has asked. */
  const isTheirsAnyway = (turn: Answering): boolean => talk.talking?.isSent === true || turn.isNamed === true || turn.isAfterTouch === true || turn.isAfterStop === true || /^(?:\S+ )?chief$/.test(plain(turn.heard)) || isMeant_(turn.heard, turn.whole)
    || (hasAsked(turn.before, turn.stands) && (turn.acting === true || yesOrNoIn(turn.heard) !== undefined))
  /** Right behind what they said to Chief, and much softer than that and than they mostly are: five such words were answered, as the judge had them for Chief's (2026-12-31).
   *  Who has touched it since may speak lower than who had it before, and a yes or a no is asked back rather than dropped. */
  const isMuchSofter = (turn: Answering): boolean => {
    const just = talk.past.flatMap(({ t, loud, on }) => (loud === undefined || Date.parse(t) < Math.max(touchedAt, talk.now() - BESIDE_MS) || (on !== undefined && on !== talk.book.me) ? [] : [loud]))
    return isFarBelow(turn.loud, just) && isFarBelow(turn.loud, louds(turn.loud)) && yesOrNoIn(turn.heard) === undefined && !isTheirsAnyway(turn)
  }
  /** Their last words were asked back, as nobody could be sure that they were theirs. */
  let isDoubted = false
  /** And these came from much farther away than theirs mostly do. */
  let wasFar = false
  /** And these were an order from somebody who may not have been heard before. */
  let wasNew = false
  /** How loud they were in this talk as they said yes to what was asked back for that alone: they stand farther away themselves, and are not asked again. */
  let fromThere: { of: unknown; loud: number } | undefined
  /** Whether the last of theirs, said to what it was asked back as, was enough. */
  let wasEnough = false
  /** They have touched the Pro, and said nothing since. */
  let isTouched = false, touchedAt = 0
  /** As Chief's last clip was heard to its end: the microphone opened then, and not by their finger. */
  let endedAt = 0
  /** They opened the light and shut it at once, as one who had not meant to: what was recorded between the two is for nobody. [isWord]: words count too, as it
   *  was they who had opened it. Where Chief had, a short yes and a tap are an answer, and only what cannot be made out is let be. */
  let unmeant: { from: number; to: number; isWord: boolean } | undefined
  /** The same thing said again, in the same words or nearly. */
  const isSame = (a: string, b: string): boolean => { const [few, many] = [content(a), content(b)].sort((x, y) => x.length - y.length) as [string[], string[]]; return few.length > 0 && few.length * 2 >= many.length && few.every((word) => many.includes(word)) }
  /** What they said in this talk. Words made out just after its end are still of it, and later ones of none. */
  const saidHere = (): Exchange[] => {
    const from = talk.talking?.at ?? (isOver && lastTalk ? (talk.now() - lastTalk.at < LATE_MS ? lastTalk.from : lastTalk.at) : 0)
    return talk.past.filter((one) => Date.parse(one.t) >= from)
  }
  /** Whose question is before them: "it" is that one until others come up. */
  const askerOf = (last: { asks?: string; text: string } | undefined): { asker?: string; passed?: string } => {
    const d = last?.asks === undefined ? undefined : talk.decisions.get(last.asks)
    if (!d) return {}
    const here = saidHere(), put = here.findLastIndex(({ said }) => said.includes(d.spoken)), isLast = last!.text.trimEnd().endsWith('?')
    const since = put < 0 ? (isLast ? [] : here.slice(-1)) : [{ heard: here[put]!.heard, said: '' }, ...here.slice(put + 1)]
    return othersCame(talk.reader.agents(), d.agent, since) ? { passed: d.agent } : { asker: d.agent }
  }
  talk.matterOf = ({ heard, whole }) => matterOf({ heard: whole ?? heard, past: saidHere(), agents: talk.reader.agents(), open: talk.decisions.all().filter((d) => isOpen(d) && !isIdea(d)) })
  /** Whom they name, or else of whom the two are talking: what was left unread of it is read as they speak. */
  const readOf = (heard: string): void => {
    if (!talk.reader.asksAbout) return
    const all = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
    const ids = all.length ? all : talk.matterOf({ heard })?.agents ?? []
    if (ids.length) talk.reader.asksAbout(ids)
  }
  const isWordForWord = (a: string, b: string): boolean => plain(a) === plain(b)
  /** They say again what had got silence: also "No, to the right.", none of whose words is one of its own. Not what only agrees. */
  const isSaidAgain = (heard: string): boolean => passed !== undefined && talk.now() - passed.at < AGAIN_MS && (isSame(heard, passed.heard) || (isWordForWord(heard, passed.heard) && heard.trim().split(/\s+/).length > 2 && (isQuestion(heard) || !isYes(yesOrNoIn(heard) ?? ''))))
  /** What was said in it until now, and by Chief last. */
  const saidBefore = (): Pick<Overheard, 'past' | 'before'> => { const { before } = talk; return { past: saidHere(), ...(before && { before: { text: before.full ?? before.text, ago: talk.now() - before.at } }) } }
  /** What waits for their answer. Chief said what it would do and why, and "The other one." read as the half of something: they waited 12 s, and were asked "The other one... what?" (2026-12-31). */
  const stillOpen = (): Paused['talk']['open'] => {
    const d = talk.onTable(), asked = plain(questionsIn(talk.before?.full ?? talk.before?.text ?? '')), own = plain(questionsIn(d?.spoken ?? ''))
    // Asked just now, with its topic before it or in part.
    const isAsked = asked !== '' && own !== '' && (own.includes(asked) || asked.includes(own))
    return d && !isAsked ? { question: d.spoken, options: d.options } : undefined
  }
  /** The first they say after a touch that was to talk, and not to stop Chief. */
  const isWoken = (turn: Answering): boolean => turn.isAfterTouch === true && !turn.isAfterStop
  talk.whomOf = (turn) => {
    const others = room.said().filter((one) => !isSame(turn.heard, one) && !isWordForWord(turn.heard, one)), isAlone = !others.length && !room.isOfMany() && !room.hasOthers()
    return turn.whom ??= talk.whom({ heard: turn.whole ?? turn.heard, ...saidBefore(), ...(others.length && { room: others }), agents: calledOf(talk.reader.agents()), ...(isWoken(turn) && { isTouched: true as const }), ...(isAlone && { isAlone }), ...(room.isOfMany() && { isMany: true as const }) }, turn.signal, () => { turn.isByOurs = true })
  }
  talk.oddsOf = (turn) => turn.odds ??= talk.whomOf(turn)
  const pause = openPause(talk.through, talk.devices, talk.aside, (words) => sendsForGood(words), (id) => talk.toldAt(id), (words, silentMs) => (/[.!]\s*$/u.test(words) || silentMs >= UNENDED_MS) && talk.standsAnew(words, begunHere(talk.now() - silentMs)?.spokenAt ?? talk.now() - silentMs) === 'whole')
  /** Half a sentence belongs to the question and the talk that it was said in: "yes, but" to one, and "until six" to the next, was "yes, but until six". */
  const saidTo = (): string => `${talk.talking?.step} ${talk.before?.step}`
  /** [at]: when they said what comes now. */
  const begunHere = (at: number): Talking['short'] => (talk.short && at - talk.short.at < JOIN_MS && talk.short.to === saidTo() ? talk.short : undefined)
  /** What they had begun a moment ago, and [said] behind it. */
  const withBegun = (said: string, at: number): string => { const begun = begunHere(at); return begun ? withRest(begun.said, said) : said }
  talk.passesOver = (turn) => { passed = { heard: turn.heard, at: talk.now(), isMaybe: true } }
  talk.isCrowded = () => room.lean() <= 0
  talk.wasOfMany = room.wasOfMany
  talk.withOthers = () => talk.talking && room.isOfMany() && room.saidSince(talk.talking.at) ? { many: true } : {}
  talk.mayBeHeard = room.isOfMany
  /** Of what is open, the ids whose agent asked nothing in the message that it is about: Chief found that it is theirs to decide. Read once for each message. */
  let wrote = new Map<string, { message: number; isTold: Promise<boolean> }>()
  const onlyTold = new Set<string>()
  const readAsks = async (): Promise<void> => {
    const were = wrote
    wrote = new Map(talk.decisions.open().filter((d) => !d.screen && d.message > 0).map((d) => {
      const had = were.get(d.id)
      return [d.id, had?.message === d.message ? had : { message: d.message, isTold: talk.reader.read(d.agent, { before: d.message + 1, limit: 1 }).then(([one]) => one?.n === d.message && !mayAsk(one.text), () => false) }]
    }))
    for (const id of onlyTold) if (!wrote.has(id)) onlyTold.delete(id)
    await Promise.all([...wrote].map(async ([id, { isTold }]) => { if (await isTold) onlyTold.add(id); else onlyTold.delete(id) }))
  }

  /** When another voice than theirs was heard last, as far as loudness tells: who is as near as they mostly are said it to somebody in the room themselves ("Do you want some tea?"). */
  let strangerAt = -Infinity
  /** And as somebody was who may sit beside them: no soft stray word from across the room. */
  let besideAt = -Infinity
  const notesVoice = ({ loud }: Answering): void => {
    const voice = loud === undefined || !louds().length ? undefined : nearer(loud, louds(loud))
    if (voice === undefined || voice < 0) strangerAt = talk.now()
    if (voice === undefined || (voice < 0 && voice > FAR)) besideAt = talk.now()
  }
  /** Somebody else is here. What Chief has just said, heard back by its own microphone, is nobody. */
  const notesOther = (turn: Answering): void => {
    const { heard, loud } = turn
    notesVoice(turn)
    if (heard.trim().split(/\s+/).length < 3 || !isWordForWord(heard, (talk.before?.text ?? '').replace(/\[[^\]]*\]\s*/g, ''))) room.others(heard)
    // Of a voice from across the room nobody knows whose it is.
    if (nearer(loud, louds(loud)) > FAR && namesTwo(talk.reader.agents(), heard)) remark = { heard, at: talk.now() }
  }
  /** How loud they are from farther away than they mostly are, where they sit back or the Pro was moved: what they say right behind a touch teaches it, or their yes from near to "You sound far away." Of every day only. */
  let place: number | undefined
  const isNeverNear = (loud: number | undefined): boolean => { const all = allLouds(); return all.length >= KNOWN && isNotThem(loud, all) }
  const isAtPlace = (loud: number | undefined): boolean => place !== undefined && loud !== undefined && loud > place - SAME_PLACE
  /** How loud they were known to be at this desk: another Pro of theirs hears them from elsewhere. */
  const allLouds = (): number[] => {
    for (const { t, loud, on } of talk.past) if (loud !== undefined && t >= movedAt && (on === undefined || on === talk.book.me)) measured.set(t, loud)
    return [...measured.values()].slice(-MEASURED)
  }
  /** By when it was said. What was said since without a measure pushes none of it out: sixty questions of a loudspeaker left nobody known, and a "Yes." from there counted. */
  const measured = new Map<string, number>()
  /** What came from too far away right behind a touch of theirs, with nobody heard since, and nothing of theirs from near in between: a loudspeaker touches nothing. */
  let byTouch: Array<{ t: string; loud: number; of: Talking['talking'] }> = [], movedAt = ''
  /** From where they spoke right behind their touch in this talk, whatever that was. */
  let seat: { of: Talking['talking']; loud: number } | undefined
  /** Enough of that, in more than one talk, and it is where they sit now: near is near to that. Without it who had moved the Pro never had a yes to a delete again (2027-01-02). */
  const movesBy = (t: string, loud: number): void => {
    if (!byTouch.some((one) => one.t === t)) byTouch.push({ t, loud, of: talk.talking })
    if (byTouch.length < KNOWN || new Set(byTouch.map(({ of }) => of)).size < 2) return
    measured.clear()
    for (const one of byTouch) measured.set(one.t, one.loud)
    movedAt = t; byTouch = []; place = undefined
  }
  /** Of late: who moved is not measured for a day by where they had been. [loud]: of who speaks now, who may be at their other place. */
  const louds = (loud?: number): number[] => { const all = allLouds().slice(-OF_LATE); return isAtPlace(loud) && isNotThem(loud, all) ? all.map(() => place!) : all }
  /** Somebody else has asked something since, and theirs begins with a yes or a no to it: "Yes, I am coming." has nothing of what Chief had asked. */
  const answersOther = (turn: Answering): boolean => askedAfter !== undefined && askedAfter === talk.before && isOfElse(turn)
  /** Behind its yes or no it says something, and nothing of what Chief had asked. */
  const isOfElse = (turn: Answering): boolean => yesOrNoIn(turn.heard) !== undefined && !isYesOrNo(turn.heard) && !isQuestion(turn.heard)
    && ![turn.before, turn.asked?.question, ...turn.asked?.options ?? []].some((words) => words && shares(turn.heard, words))
  /** From further away than the person, after others have spoken: one of them to another, whatever the judge makes of it. "Yes, and the key is on the hook." was for Chief to it, 3 times of 3 (2027-01-01).
   *  A bare one only where one of them has asked. What names Chief or an agent of theirs, or stops what has just gone, is not. */
  const answersFromAfar = (turn: Answering): boolean => nearer(turn.loud, louds(turn.loud)) <= FAR && room.saidSince(Math.max(talk.before?.at ?? 0, touchedAt)) && turn.isNamed !== true && !turn.isAfterTouch && !callsChief(turn.heard, turn.whole) && (isYesOrNo(turn.heard) || !isMeant_(turn.heard))
    && !((saidHere().at(-1)?.sent?.length ?? 0) > 0 && STOPS.test(plain(turn.heard))) && !isSaidAgain(turn.heard) && (isOfElse(turn) || (isYesOrNo(turn.heard) && askedAfter !== undefined && askedAfter === talk.before))
  /** "I deleted it, Mum, the photo's gone" was put into Chief's question, and a yes to that sent it (2026-12-30). */
  const callsAnother = (turn: Answering): boolean => !(turn.isNamed === true || callsChief(turn.heard, turn.whole)) && (turn.before.endsWith('?') || (room.isOfMany() && hasAsked(turn.before, turn.stands))) && callsSomebody(turn.heard, talk.reader.agents())
  /** The first behind their tap, as near as they mostly are and with nobody else heard since: whoever tapped speaks, and to Chief, also in a room of many. "I talked to my sister about the summer." was for the
   *  room to the judge, at -5, 3 times of 3 (2027-01-01). Somebody called by name, a voice from further away and a call are somebody else all the same. */
  const isBehindTap = (turn: Answering): boolean => turn.isFresh === true && nearer(turn.loud, louds(turn.loud)) > FAR && !room.saidSince(touchedAt) && callsNobody(turn)
  const callsNobody = (turn: Answering): boolean => !turn.isChiefs && !turn.isCall && !turn.mayBeCall && !callsSomebody(turn.whole ?? turn.heard, talk.reader.agents()) && namesSomebody(turn.whole ?? turn.heard, talk.reader.agents()) === undefined
  /** The first behind what Chief said by itself, in a voice as near as theirs, with nobody else heard since. Nobody has touched it there: a colleague at the same desk was answered 7 times of 8 (2027-01-02), so the
   *  judge is heard, and it is for Chief but where that is sure that it is not (NEWS_SURELY_ROOMS). In their talk nobody else was heard in that one. Where Chief began to talk with it they may not be there
   *  at all, and with others about the judge alone decides: 48 of 66 sayings of others had an answer (2027-01-02). */
  const isBehindOwn = (turn: Answering): boolean => turn.behindOwn !== undefined && nearer(turn.loud, louds(turn.loud)) >= 0 && !room.saidSince(turn.behindOwn.at) && !room.hasChief() && (turn.behindOwn.from !== undefined ? strangerAt < turn.behindOwn.from : !room.isOfMany() && !room.hasOthers()) && callsNobody(turn) && !asksAPerson(turn.whole ?? turn.heard)
  /** What plainly asks or orders there is said to Chief whatever a judge says: none is waited for. "So what would you take along for a whole week?" was taken for somebody else's, with its answer written (2027-01-02).
   *  But a mode they ask for with others about: in Auto Chief answers agents by itself, so that waits for the judge, and with no word of it nothing changes. */
  const asksBehindTap = (turn: Answering): boolean => { const words = turn.whole ?? turn.heard; return isBehindTap(turn) && (isQuestion(words) || isOrder(words) || asksForIt(words)) && !((room.isOfMany() || room.hasOthers()) && asksMode(words, talk.modes.get(), turn.before) !== undefined) }
  /** They talk with Chief, and nobody else was heard in this talk: what they ask in the same voice, as near as before, is for Chief, but where a judge is sure that it is not (SURELY_ROOMS). "How much is a ticket for a child?" had silence
   *  in the seventh turn, as in a slow minute of the server another judge gave it -2.4 (2027-01-02). What a judge was not sure of and Chief has answered was nobody else.
   *  Where a question of an agent's stands before them the judge is heard: a yes to who asked beside it had gone to that agent. What Chief has read back of theirs is no such question: it stays open, and after the answer a
   *  yes has it read back once more. "How much is a ticket for a child?" behind "Should I ask Poster to make a small version?" had silence twice over (2027-01-02). */
  const asksInTalk = (turn: Answering, othersAt = strangerAt): boolean => {
    const { talking } = talk, words = turn.whole ?? turn.heard, agents = talk.reader.agents()
    return talking !== undefined && saidHere().some((one) => one.heard !== '') && turn.asked === undefined && !(turn.stood ?? []).some((one) => ownOf(words, one)) && isQuestion(words) && !isYesOrNo(words) && !stopsShort(words) && nearer(turn.loud, louds(turn.loud)) >= 0
      && !room.hasChief() && othersAt < talking.at
      && !turn.isCall && !turn.mayBeCall && !callsSomebody(words, agents) && namesSomebody(words, agents) === undefined
  }
  /** They ask what they did with something that was spoken of with Chief in the last hour, in whatever talk: what it told them, or an order of theirs. "Where did we put the brass cloth?", four seconds behind "the brass clock is on the windowsill", had silence, as its
   *  "we" is the room's to every judge, and so had "How many plum pies did we set aside?", ordered in the talk before (2027-01-02). Not by the sound: "train" is as near to "trail" as "cloth" is to "clock".
   *  A soft stray word from across the room in this talk says nothing against it (besideAt). */
  const asksOfHere = (turn: Answering): boolean => {
    if (!WE_DID.test(plain(turn.whole ?? turn.heard))) return false
    const spoken = talk.past.filter((one) => Date.parse(one.t) >= turn.from - TAKES_UP_MS).flatMap(({ heard, said, sent }) => [said.replace(/\[\w+\] ?/g, ''), sent?.length ? heard : ''])
    return takesUp(turn.whole ?? turn.heard, spoken.join('\n'), talk.reader.agents().flatMap(({ id, name }) => [name, talk.nameOf(id)]))
  }
  /** They tell something, and ask or order nothing: "She wants to rent a house by the lake.", "I might go with them.". */
  const isStory = (heard: string): boolean => plain(heard).split(' ').length > 2 && !asksSomething(heard) && !isOrder(heard) && !isForChief(heard) && !isYesOrNo(heard) && !isHum(heard) && !saysBye(heard)
  /** "Two weeks.", to "How long will she stay?". */
  const isShort = (heard: string): boolean => plain(heard).split(' ').length <= 2 && !asksSomething(heard) && !isOrder(heard) && !isForChief(heard) && !isHum(heard) && !isNoise(heard) && !saysBye(heard)
  /** "Hi Chief.": what they tell behind it is for Chief as well. */
  const isGreeting = (heard: string): boolean => /^(?:hi|hey|hello|good (?:morning|afternoon|evening)|(?:xin )?chào)(?: (?:there|chief|em))?$/u.test(plain(heard))
  /** And go on with what they told Chief, in the same voice, right behind its answer, with nobody else heard in this talk: the judge had each next sentence for the room (2027-01-01). */
  const goesOnTelling = (turn: Answering): boolean => {
    const { before, talking } = talk, last = saidHere().at(-1), words = turn.whole ?? turn.heard
    // With something of an agent's before them, or read back, the judge says whose it is.
    return !isChiefsTalk && turn.asked === undefined && turn.second === undefined && before?.second === undefined && talking !== undefined && before !== undefined && before.at >= talking.at && turn.from - before.at < TELLS_ON_MS && last !== undefined && !last.sent?.length && (isStory(last.heard) || (!isOrder(last.heard) && namesIn(last.heard).length === 0))
      && saidHere().slice(-TELLS_IN).some((one) => one.said !== '' && (isStory(one.heard) || isGreeting(one.heard))) && (isStory(turn.heard) || (isShort(turn.heard) && before.text.trim().endsWith('?'))) && nearer(turn.loud, louds(turn.loud)) >= 0 && !room.isOfMany() && !room.hasOthers() && !room.saidSince(talking.at) && (talking.passedAt ?? 0) < talking.at
      && !turn.isCall && !turn.mayBeCall && !callsSomebody(words, talk.reader.agents()) && namesSomebody(words, talk.reader.agents()) === undefined
  }
  /** What speaks for Chief beside the judge's word: they say again what had got silence, or it is the first after a touch that was to talk, with nobody else heard since; the
   *  voice; and what else was heard here. */
  const weighed = (turn: Answering, wasPassed: boolean): { voice: number; seen: number; near: number; lean: number; isSofter?: true } => {
    const voice = nearer(turn.loud, louds(turn.loud)), seen = wasPassed ? 3 : isWoken(turn) && voice > FAR && !room.saidSince(touchedAt) ? 2 : 0, lean = room.lean()
    // It weighs as much as words can, and a quiet room says nothing for it.
    if (isMuchSofter(turn)) return { voice, seen, near: -MOST, lean: Math.min(0, lean), isSofter: true }
    // Whoever touched it stands beside it: from far away it is somebody else, or another Chief.
    // Where nobody else is, a near voice says who speaks and not to whom: "are we going for lunch?" to a colleague is as loud.
    return { voice, seen, near: lean > 0 ? Math.min(0, voice) : voice, lean }
  }
  const sureOf = (odds: number, { seen, near, lean }: ReturnType<typeof weighed>): number => Math.min(odds, MOST) + seen + near + lean - ENOUGH
  talk.weighs = (turn, odds) => sureOf(odds, weighed(turn, isSaidAgain(turn.heard)))
  /** Chief has spoken to what may have been somebody else's: one line, with no word of theirs. One line alone proves nothing, as many are the
   *  person's own; their number a day is about that of the times Chief spoke to others on made-up days: 35, 25 and 40 for 32, 25 and 43, and in a full run 37 for 32 (2026-12-31). */
  const counts = (turn: Answering): void => {
    if (!turn.isOthers || !talk.before || talk.before.at < turn.since) return
    talk.log(`talk: spoke among others · ${turn.isOthers} · ${isQuestion(turn.heard) ? 'answer' : 'other'}`)
    if (turn.forRoom === undefined) tellsWhose(turn, 'chief')
  }
  /** What whose words they were was told by: numbers, and no word of theirs. For each that was left to somebody else, and each that had an answer and may have been. */
  const tellsWhose = (turn: Answering, by: 'another' | 'chief'): void => {
    const known = louds(), count = (words: string): number => plain(words).split(' ').filter(Boolean).length, all = count(turn.whole ?? turn.heard), kept = by === 'chief' ? count(turn.heard) : 0
    const near = turn.loud === undefined || !known.length ? '-' : nearer(turn.loud, known) <= FAR ? 'far' : 'near', under = turn.loud === undefined || !known.length ? '-' : Math.round(usualOf(known) - turn.loud)
    talk.log(`talk: whose words · for=${by} near=${near} under=${under} odds=${typeof turn.whomOdds === 'number' ? turn.whomOdds.toFixed(1) : turn.whomOdds ?? '-'} judge=${turn.whomOdds === undefined || turn.whomOdds === 'late' ? '-' : turn.isByOurs ? 'ours' : 'first'} tap=${turn.isFresh || turn.isAfterTouch ? 'yes' : 'no'} in=${kept} out=${Math.max(0, all - kept)}`)
  }
  /** Behind Chief's last word in a running talk, with nobody else heard since: they are asked back once, and not for ever. However long ago: a pause behind one word is
   *  waited out for up to 12 s, as more may come. */
  const isBehind = (): boolean => talk.talking !== undefined && talk.before !== undefined && talk.before.at >= talk.talking.at
    && !room.saidSince(talk.before.at) && talk.talking.askedBack !== talk.before.step && !asksThemAgain(talk.before.text)
  /** Said straight to Chief (silence.ts), as far as code can tell without the judge. */
  const wasSaidToChief = (turn: Answering): boolean => {
    const { before, talking } = talk, words = turn.whole ?? turn.heard, agents = talk.reader.agents(), known = louds(turn.loud), voice = nearer(turn.loud, known)
    // What stood there from a talk that is over asks nobody any more.
    if (!talking || !before || (lastTalk !== undefined && before.at < lastTalk.at) || turn.before === '') return false
    // Whoever stopped Chief with a finger wanted none of its words: where others are about, what comes then is as much theirs, and the judge says whose it is.
    if (turn.isAfterStop && room.hasOthers()) return false
    // As loud as whoever talks with Chief, right behind its last word: who else was heard in this talk before that says nothing against it.
    const isNear = known.length > 0 && turn.loud !== undefined && voice >= 0
    // The model gave what was said before to somebody in the room: that was somebody else too.
    const wereOthers = (since: number): boolean => room.saidSince(since) || (talking.passedAt ?? -Infinity) > since
    // What Chief has just said itself, another Chief beside it says too, and the two would go on for ever.
    const isOwn = sentences(`${turn.before} ${(talk.past.at(-1)?.said ?? '').replace(/\[[^\]]*\]\s*/g, '')}`).some((one) => !one.endsWith('?') && plain(one) === plain(words))
    const isOfOthers = isOwn || (turn.forRoom !== undefined && !turn.isDoubt) || turn.isOfRoom === true || turn.mayBeCall === true || callsSomebody(words, agents) || (namesSomebody(words, agents) !== undefined && !nearIn(agents, words))
    return isToChief({
      // What it had asked some answers ago still stands, and is not what they have just heard.
      hasAsked: hasAsked(turn.before, { ...turn.stands, opens: undefined }), asks: isQuestion(turn.heard) || isOrder(turn.heard) || asksForIt(turn.heard) || ((saidHere().at(-1)?.sent?.length ?? 0) > 0 && STOPS.test(plain(turn.heard))), ago: turn.from - Math.max(before.at, endedAt), isAskedBack: talking.askedBack === before.step,
      hasOthers: isOfOthers || voice <= QUIETER || (room.hasChief() && !isNear) || wereOthers(isNear ? before.at : talking.at),
    })
  }
  talk.isOwnVoice = (turn) => {
    const known = louds()
    return !turn.isWhose && !turn.unsure?.length && !turn.isAcross && !(known.length && nearer(turn.loud, known) <= FAR) && !room.saidSince(talk.before?.at ?? 0)
  }
  talk.leave = async (turn, { as, why, ends }) => {
    turn.spoken = true
    if (why) turn.code.push(why)
    turn.silent = { as, why: why ?? turn.code.at(-1) ?? '', ...(ends && { ends }) }
  }
  /** So loud they were as they ordered what cannot be taken back, in this talk. */
  let gaveOrder: { of: Talking['talking']; loud: number } | undefined
  /** What was heard in this talk from too far away to be theirs ([isNotThem]), and when last they were asked whether an agent is to stop by such a voice. */
  let fromFar: { of: Talking['talking']; said: Set<string>; loud?: number | undefined; isTheirs?: boolean } | undefined, stopAt = -Infinity
  /** Behind which "You sound far away." (`closerAt`) they were told to come closer. */
  let toldCloser: number | undefined
  /** What waits for their answer can't be taken back. */
  const isForGood = ({ second, offer, crowd, again }: Stands, asked: Decision | undefined): boolean => {
    const names = talk.reader.agents().map(({ name }) => name)
    return second !== undefined || isStopping((offer ?? crowd)?.words) || [offer?.words, crowd?.message, ...(again ?? []).map(({ text }) => text)].some((one) => one && lastingOf(one, names) !== undefined) || (asked !== undefined && lastingIn(asked, undefined, names) !== undefined)
  }
  /** [words] alone send something that can't be taken back, or set the mode. What holds something back is none of that. */
  const sendsForGood = (words: string): boolean => !limitsOrder(words) && !(isQuestion(words) && !isOrder(words)) && ((isForGood(talk.before ?? {}, talk.onTable()) && (isYes(yesOrNoIn(words) ?? '') || takesIt(words) || isOrder(words)))
    || lastingOf(words, talk.reader.agents().map(({ name }) => name)) !== undefined || talk.setsIt(words, talk.before?.text ?? ''))
  /** An order of this talk is on its way, and nobody knows yet whether it arrived. */
  const isSending = (): boolean => talk.stillSending !== undefined && talk.stillSending.since >= (talk.talking?.at ?? Infinity) && Date.parse(talk.past.findLast(({ sent }) => sent?.length)?.t ?? '1970') < talk.stillSending.since
  const isSaidFar = (text: string): boolean => plain(text).startsWith(plain(SAID.closer[talk.tongue].replace(/^\[\w+\] |\{question\}/gu, '')))
  /** What their words would do that only they may: answer what Chief asked, order something of an agent, stop one, or say how Chief is to be from then on. 'beside': an order, or how Chief is to be, while a question of Chief's is open, and whatever else where that is of what cannot be taken back: the question would be lost behind it. */
  const wouldDoOf = (turn: Answering): 'running' | 'open' | 'beside' | 'order' | 'stop' | 'sets' | undefined => {
    const all = turn.whole ?? turn.heard, agents = talk.reader.agents(), names = agents.map(({ name }) => name), isNamed = mentioned(agents, all).some(({ score }) => score >= NAMED), isAsking = isQuestion(all) && !isOrder(all), { offer, crowd, again } = turn.stands
    if (talk.callsStop(all) && (isSending() || talk.wouldStop(all, saidHere()).length)) return 'running'
    const isAnswer = yesOrNoIn(all) !== undefined || takesIt(all) || stopsThat(all)
    const isPick = !isNamed && shares(all, [questionsIn(turn.before), ...(turn.asked ? [turn.asked.question, ...turn.asked.options] : [])].join(' '))
    if (isForGood({ ...turn.stands, second: turn.second }, turn.asked) && (isAnswer || !isAsking)) return isAnswer || isPick ? 'open' : 'beside'
    if (talk.asksOfRule(turn.before) && !isAsking) return 'open'
    const isOrdering = passesOn(all) && !isAnswer
    if ((turn.asked ?? offer ?? crowd ?? again?.length) && !isAsking && !isOrdering && (isAnswer || isPick)) return 'open'
    const isOpen = (turn.asked ?? offer ?? crowd ?? again?.length) !== undefined && questionsIn(turn.before) !== '', setsIt = talk.wantsMode(turn) !== undefined || talk.setsIt(all, turn.before)
    // What was asked about there is an order from there too: the last of them is the one that is asked, and that their yes sends.
    const isOfFar = turn.asked === undefined && isSaidFar(turn.before)
    if (!isAsking && (lastingOf(all, names) !== undefined || passesOn(all) || (isNamed && isOrder(all)))) return isOpen && !isOfFar ? 'beside' : 'order'
    const here = saidHere(), wasAsked = fromFar?.of === talk.talking && fromFar?.said.has(plain(all))
    if (!isAsking && (((here.at(-1)?.sent?.length || wasAsked) && STOPS.test(plain(all))) || ((isNamed || here.some(({ sent }) => sent?.length)) && talk.callsStop(all)))) return 'stop'
    return !setsIt ? undefined : isOpen && !isAsking ? 'beside' : 'sets'
  }
  /** From much farther away than they are it does none of that, whatever the judge says, and what is open stays so. With nobody else heard they are asked to come closer, once to a question, and hear an order back: who
   *  stepped back is not left in silence. Where others are about nothing is said. Only a stop to what goes on of theirs is asked about then too, as they think that it stopped. Undefined: it is heard as any. 'judge': that rests on what the judge says, which is [judged]: a television gets no word either where that is sure. */
  const isFromFar = (turn: Answering, judged?: { odds: number | undefined }): boolean | undefined | 'judge' => {
    const all = turn.whole ?? turn.heard, does = talk.talking?.isSent ? undefined : wouldDoOf(turn)
    const ordered = gaveOrder && gaveOrder.of === talk.talking ? gaveOrder.loud : undefined, isOpenForGood = isForGood({ ...turn.stands, second: turn.second }, turn.asked)
    // Right behind their touch, with nobody heard since, it is them, wherever they sit. What only tells something teaches nothing: a television goes on right behind a touch too.
    const isTouched = turn.isAfterTouch === true && !room.saidSince(touchedAt) && touchedAt > (talk.before?.at ?? 0), teaches = does !== undefined || (isQuestion(all) && mentioned(talk.reader.agents(), all).some(({ score }) => score >= NAMED))
    if (turn.loud !== undefined && isNeverNear(turn.loud)) {
      if (isTouched) seat = { of: talk.talking, loud: turn.loud }
      if (isTouched && teaches) movesBy(talk.iso(turn.since), turn.loud)
    } else if (turn.loud !== undefined && !isYesOrNo(all)) byTouch = []
    const known = allLouds(), isSeat = seat?.of === talk.talking && turn.loud !== undefined && turn.loud > (seat?.loud ?? 0) - SAME_PLACE
    // Silence to one's own name is the worst of all: who calls it is asked each time.
    const isCalled = callsChief(turn.heard, turn.whole) || /(?:^| )chief(?= |$)/.test(plain(all)), isAnyway = isCalled || isSeat || isAtPlace(turn.loud)
    // What cannot be taken back, and what Chief does by itself, goes by where they were nearest.
    const isGrave = isOpenForGood || does === 'sets' || lastingOf(all, talk.reader.agents().map(({ name }) => name)) !== undefined, isBelow = isNotThem(turn.loud, known, ordered)
    turn.isFarVoice = isBelow
    const isByHand = !isGrave && isTouched
    if (isByHand && isBelow && known.length >= KNOWN && teaches) place = turn.loud
    if (isGrave ? !isBelow : isByHand || known.length < KNOWN || isAtPlace(turn.loud) || !isNotThem(turn.loud, louds(), ordered)) {
      if (does === 'order' && turn.loud !== undefined) gaveOrder = { of: talk.talking, loud: turn.loud }
      // Somebody near took it up: it was theirs.
      const isAgain = fromFar?.of === talk.talking && fromFar?.said.has(plain(all)), isTaken = isSaidFar(talk.before?.text ?? '') && (isAgain || isYes(yesOrNoIn(all) ?? ''))
      if (!isBelow && (isTaken || isAgain)) {
        // From as near as ever, right behind that question, and to an order from there: a colleague who leans in would teach their own, and a yes to what was open before may be to that alone, as a loudspeaker said it too.
        if (fromFar?.of === talk.talking && known.length >= KNOWN && turn.loud !== undefined && turn.loud > usualOf(known) - SAME_PLACE && isTaken && fromFar?.isTheirs) place = fromFar?.loud
        talk.closerAt = undefined; stopAt = -Infinity
      }
      return undefined
    }
    // What is said from there never stands between a question of Chief's and their answer.
    if (!does && !talk.talking?.isSent && questionsIn(talk.before?.text ?? '')) turn.keepsOpen = talk.before
    if (talk.talking?.isSent || (!does && isQuestion(all) && !isOrder(all))) return undefined
    if (fromFar?.of !== talk.talking) fromFar = { of: talk.talking, said: new Set() }
    const was = talk.before?.text ?? ''
    fromFar!.said.add(plain(all))
    // What answers that question is of the order that it was about.
    if (!(does === 'open' && isSaidFar(was))) { fromFar!.loud = turn.loud; fromFar!.isTheirs = !isGrave && does === 'order' }
    const isOfIt = does === 'open' || does === 'beside', question = isOfIt ? questionsIn(was) : '', isToldSo = isOfIt && isSaidFar(was) && !isAnyway, isOthers = !isCalled && ((!isAnyway && talk.now() - (talk.closerAt ?? -Infinity) < CLOSER_MS) || (room.saidSince(talk.talking?.at ?? 0) && (isGrave || (does !== 'order' && !isOfIt))))
    // Where the judge is sure that it is the room, only what fits what is open, and is no more than that, may be theirs all the same. Their name for Chief counts too.
    const isBare = does === 'running' || does === 'stop' || (does === 'open' && (isYesOrNo(all) || takesIt(all) || stopsThat(all) || (yesOrNoIn(all) === undefined && plain(all).split(' ').length <= 4)))
    if (does && !isBare && !isCalled && !judged) return 'judge'
    const isRooms = judged !== undefined && !isCalled && (judged.odds === undefined ? does === 'sets' : judged.odds < (turn.isByOurs ? OURS_SURELY_ROOMS : NEWS_SURELY_ROOMS))
    // They answer it from where they sit, and nobody near has spoken since: a no drops an order of every day, and for anything else they have to come nearer, which they hear once.
    if (!isRooms && does === 'open' && isSaidFar(was) && !talk.talking?.isSent && besideAt <= (talk.before?.at ?? 0)) {
      const drops = turn.stands.offer !== undefined && !turn.asked && !isOpenForGood && isYesOrNo(all) && !isYes(yesOrNoIn(all) ?? '')
      if (drops || isAnyway || toldCloser !== talk.closerAt) {
        turn.code.push(drops ? 'a no to their order, from much farther away than they are: nothing goes' : 'they answer from much farther away than they are: nothing goes, and they hear that they must come closer')
        turn.isMeasure = false; turn.vague = turn.forRoom = turn.isDoubt = undefined; turn.saidAs = ''; toldCloser = talk.closerAt
        if (!drops) turn.keepsOpen = talk.before
        // Who said no, or named another, is not to be told to say yes.
        turn.fromFar = { text: SAID[drops ? 'noneFromFar' : isYes(yesOrNoIn(all) ?? '') ? 'comeCloser' : 'againCloser'][talk.tongue], drops }
        return true
      }
    }
    const isHeard = does === 'running' ? isCalled || talk.now() - stopAt >= (talk.hasLasting(saidHere()) ? LASTING_ASKED_MS : STOP_ASKED_MS) : !does || (!isToldSo && !isOthers && !isRooms)
    turn.isMeasure = false
    if (isHeard && (!does || does === 'order')) {
      // Whose it is the judge says, as of any; what it would send is asked first.
      turn.code.push('from much farther away than they are: nothing goes by it, and what it would send is asked first')
      Object.assign(turn, { unsure: turn.heard.split(/\s+/), isWhose: true, fromAfar: isOthers ? 'silent' : 'asks' })
      // The one that was asked about before it is over: this is asked in its place.
      if (!isOthers && turn.asked === undefined && isSaidFar(was)) Object.assign(turn, { stands: {}, before: '' })
      return undefined
    }
    // It was written down as turned down as it came, before anybody knew whose no it is.
    const its = turn.asked?.id
    if (its !== undefined && !turn.turnedDown?.has(its)) talk.turnedDown = new Set([...talk.turnedDown].filter((id) => id !== its))
    turn.code.push(`from much farther away than they are, and ${{ running: 'it would stop what goes on', open: 'it would answer what is open', beside: 'what cannot be taken back waits for their yes', order: 'it orders something', stop: 'it would stop an agent', sets: 'it would change what Chief does by itself' }[does!]}: ${!isHeard ? 'nothing goes, and nothing is said' : does === 'running' ? 'they are asked whether that is to stop' : 'they are asked to come closer'}`)
    if (!isHeard) { turn.isNoneOfTheirs = true; return false }
    turn.vague = turn.forRoom = turn.isDoubt = undefined
    // Not kept as theirs: their next yes, from near, was read with the "No, keep them." from far away as half of a limit.
    turn.saidAs = ''
    if (does === 'running') { stopAt = talk.now(); turn.isFarStop = true; return true }
    talk.closerAt = talk.now()
    turn.asksCloser = SAID.closer[talk.tongue].replace('{question}', () => question || SAID.sayCloser[talk.tongue])
    return true
  }
  /** They are asked whether what goes on is to stop, and what an agent asks stays before them. What is on its way still is known first. */
  const asksFarStop = async (turn: Answering): Promise<void> => {
    const still = isSending() ? talk.stillSending : undefined
    let clock: NodeJS.Timeout | undefined
    if (still) await Promise.race([still.ended, new Promise<void>((done) => { clock = setTimeout(done, talk.limits.known) })])
    clearTimeout(clock)
    if (turn.signal.aborted) return void turn.code.push(WENT_ON)
    const agents = talk.wouldStop(turn.whole ?? turn.heard, saidHere())
    if (!agents.length) return await talk.finish(turn, still ? talk.outcome(still) : '', { ...standsOf(turn.stands), ...(turn.asked && { asks: turn.asked.id }), heardBySession: true })
    const { said, stands } = await talk.askToStop(turn, agents)
    await talk.finish(turn, said, { ...stands, ...(turn.asked && { asks: turn.asked.id, goesOn: true, ...(stands?.offer && { offer: { ...stands.offer, goesOn: true as const } }) }), heardBySession: true })
  }
  /** Judged to be for somebody else, and from further away than the person speaks: others, who talk with each other. */
  const isBetweenOthers = (turn: Answering): boolean => (turn.isRooms === true || (turn.forRoom !== undefined && !turn.isDoubt)) && (turn.isNoneOfTheirs === true || nearer(turn.loud, louds(turn.loud)) <= FAR)
  /** What they said was theirs, as far as that is known by the end of the turn: they are there. Nobody is by what was said to somebody else, nor while it is asked whose it was. */
  const seesThem = (turn: Answering): void => {
    if (turn.verdict && !turn.isRooms && !turn.isCall && !turn.mayBeCall && !turn.isWhose && turn.forRoom === undefined && turn.silent?.as !== 'room' && !turn.signal.aborted) talk.reader.spoke(turn.since)
  }
  /** The end of every turn (silence.ts). */
  const leavesNobody = async (turn: Answering, its: Talking['talking']): Promise<void> => {
    const { silent, signal } = turn, isBegun = stopsShort(turn.whole ?? turn.heard), may = maySaySoLittle({
      isAnswered: turn.isAnswered === true || turn.words !== '', ...(silent && { silent }), isCut: signal.aborted || turn.isWithNext === true, isOver: talk.closed || !talk.talking || talk.talking !== its || talk.isQuiet() || talk.isOut(),
      isUnderway: turn.sent.length > 0 || !!turn.underway || turn.outlasts === true, isNobody: turn.isCall === true || turn.isChiefs === true, isBegun, isTheirs: turn.isToChief === true || (turn.isMine === true && !turn.isRooms),
      isPromised: turn.clip !== undefined && turn.clip.text === turn.held,
    })
    if (may === undefined) return await saysSo(turn)
    if (!silent) return
    // Its offer is over with the next other thing that is said, though Chief says nothing to it: "It is cold today.", and "Yes." sent it (2026-12-31).
    // Not with what others say who are further away than the person, and whom the judge took for that: of them it is known that they said nothing to it (2027-01-01).
    const { before } = talk, isOfOthers = turn.keepsOpen !== undefined || (silent.as === 'room' && (before?.second !== undefined || isBetweenOthers(turn)))
    if (before && !signal.aborted && !turn.isGuess && (putsOwn(before) || before.second || before.put) && !isOfOthers && content(turn.heard).length > 0 && !isHum(turn.heard) && !isWait(turn.heard) && !thinksAloud(turn.heard)) talk.before = { ...before, isPast: true }
    if (!signal.aborted && !turn.isWithNext && !isBetweenOthers(turn) && turn.keepsOpen === undefined && content(turn.heard).length > 0) talk.unanswered = [...talk.unanswered, { t: new Date(talk.now()).toISOString(), heard: turn.whole ?? turn.heard, said: '' }].slice(-UNANSWERED)
    // Words made out after the end are in no talk.
    if (silent.as === 'room' && !signal.aborted) { if (its) its.passedAt = talk.now(); notesVoice(turn) }
    if (silent.as === 'heard' && !signal.aborted && isPlainYes(turn.heard)) talk.nodded = talk.past.at(-1)?.t
    talk.trace({ id: turn.step, code: [...turn.code, `nothing was said: ${may}`] })
    if (signal.aborted) return
    if (silent.ends && turn.clip) await talk.speak({ text: '', ends: true, keeps: talk.before, from: [turn.step] }, turn.clip)
    else await talk.listenOn(silent.as === 'room' ? undefined : true)
  }
  /** They are owed a word: one short question back, or that there is no answer. */
  const saysSo = async (turn: Answering): Promise<void> => {
    const { heard, stands } = turn
    turn.spoken = false
    turn.vague = turn.silent = undefined
    // What was left to the room had not changed the language of the talk.
    talk.tongue = tongueOf(turn.whole ?? heard, talk.tongue)
    const isAsking = hasAsked(turn.before, stands) || turn.asked !== undefined || isOrder(heard) || turn.acting || turn.maybe
    turn.code.push('nothing had been said to it, and nothing allows that: they hear a word')
    const names = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED)
    if (hasAsked(turn.before, stands) && names.length === 1 && !namesAThing(heard, names[0]!.heard)) await talk.finish(turn, whatSaid(talk.nameOf(names[0]!.agent.id), talk.tongue), { heardBySession: true, ...(stands.opens && { opens: stands.opens }) })
    else await talk.finish(turn, SAID[isAsking || turn.isOneWord ? 'sorry' : isQuestion(heard) ? 'noAnswer' : asksForIt(heard) ? 'sorry' : 'okay'][talk.tongue], { heardBySession: true, ...(stands.opens && { opens: stands.opens }) })
    if (talk.talking && talk.before) talk.talking.askedBack = talk.before.step
    talk.trace({ id: turn.step, code: turn.code })
  }
  /** It says how what was just read back to them is to be: that has another limit with it. */
  const limitsReadBack = (turn: Answering): boolean => {
    const { asked, second, stands } = turn
    return second !== undefined && !isYesOrNo(turn.heard) && (saysWhatStays(turn.whole ?? turn.heard, turn.before) || limitNow(goesOf(turn) ?? 'Yes', withJoin(turn), `${turn.before} ${stands.offer?.words ?? ''} ${asked ? `${asked.question} ${asked.spoken} ${asked.options.join(' ')}` : ''}`, true) !== undefined)
  }
  /** What read as whole at a pause of the recording under way. */
  /** What they had said at their last pause, and when: the same words told at the end of the recording are as old as that. */
  let paused: { said: string; at: number } | undefined
  let stoodBefore: Array<{ heard: string; at: number; stood: Stood }> = []
  const isForUs = async (turn: Answering): Promise<boolean> => {
    turn.isFarVoice = isNotThem(turn.loud, allLouds())
    // What ends the quiet they asked for is for Chief, and no judge is asked: "She has gone, we can go on." reads as said to somebody else.
    if (turn.isOnQuiet) await speaksUp(turn)
    if (turn.speaksUp) { turn.forRoom = turn.isDoubt = undefined; return true }
    if ((callsChief(turn.heard, turn.whole) || /(?:^| )chief(?= |$)/.test(plain(turn.heard))) && turn.isSure && turn.forRoom === undefined && !turn.isCall) turn.isMine = true
    if (talk.isOut()) return true
    // What another Chief says word for word needs no judge.
    if (turn.isChiefs) { room.heardChief(); return true }
    const far = isFromFar(turn), fromFar_ = far === 'judge' ? isFromFar(turn, { odds: await talk.oddsOf(turn) }) : far
    if (fromFar_ !== undefined) return fromFar_ === true
    const known = louds(turn.loud), voice = nearer(turn.loud, known)
    // Their own agent by its name, or the first after a touch, or one that came from as near as theirs do. Learned from whatever was taken for
    // theirs, "how loud they mostly are" sank to the next desk's loudness, and nothing from there was far any more (2026-12-30).
    turn.isMeasure = turn.isNamed === true || ((turn.isFresh === true || turn.isAfterTouch === true) && voice > FAR) || (turn.isSure && known.length > 0 && voice >= 0)
    // Nor does anything from too far away to be theirs, a place that they taught too: by twenty everyday words from there what cannot be taken back went by a "Yes." from there (2027-01-02).
    if (isNeverNear(turn.loud)) turn.isMeasure = false
    const isBetween = room.saidSince(Math.max(talk.before?.at ?? 0, touchedAt)), isMany = room.isOfMany()
    const isOthers = (odds: number | undefined): Answering['isOthers'] => (!isMany ? undefined : voice <= FAR || (odds ?? 0) < 0 ? 'other' : odds === undefined || odds < SURELY || voice <= FARTHER ? 'unsure' : undefined)
    // Without the judge its loudness alone tells.
    turn.isOthers = isOthers(SURELY)
    const last = talk.past.at(-1), justSaid = last && talk.now() - Date.parse(last.t) < BESIDE_MS ? last.said : ''
    if (!turn.isChiefs && setsLoudness(turn.heard, justSaid)) { turn.forRoom = turn.isDoubt = undefined; return true }
    // "Chief?" is all of it: nothing was taken off.
    const isForIt = callsChief(turn.heard, turn.whole) || /^(?:\S+ )?chief$/.test(plain(turn.heard)), isNamed = turn.isNamed === true || isForIt
    const isAsked = hasAsked(turn.before, turn.stands), isAfterSent = (saidHere().at(-1)?.sent?.length ?? 0) > 0, isToSent = isAfterSent && STOPS.test(plain(turn.heard))
    const names = isMany ? mentioned(talk.reader.agents(), turn.heard).filter(({ score }) => score >= NAMED) : []
    // "Docs, stop the tests." calls it; "Right, shop, and the curtains in white." may not.
    const all = turn.whole ?? turn.heard, head = /[,:]/.test(all) ? plain(all.split(/[,:]/)[0]!).replace(CALLS, '') : ''
    const isCalled = isNamed || names.some((one) => head === plain(one.heard))
    // Sent with a tap, it was meant for Chief as much as after one: only the judge says that it was not.
    const isSent = talk.talking?.isSent === true
    const isTold = isCalled || ((turn.isFresh === true || turn.isAfterTouch === true) && !isBetween)
    const takesUp = (turn.asked ? [turn.asked.question, turn.asked.spoken, ...turn.asked.options] : [turn.before]).some((words) => shares(turn.heard, words))
    // "Yes, twice." has its limit said back. And a name is a word, too: "Yeah, a little pepper and it is perfect."
    if (isMany && !turn.isToChief && !callsChief(turn.heard, turn.whole) && !(passed?.isMaybe && isSaidAgain(turn.heard))) {
      if (names.length || turn.isNamed || isToSent || (isAsked && yesOrNoIn(turn.heard) !== undefined)) turn.vague = isCalled && !turn.isNamed ? undefined : 'little'
      else if (!isNamed && !isSent && !(isTold && (takesUp || !isAsked))) turn.vague = 'much'
    }
    /** Somebody else has just asked them something: a yes, a no or a "No need." is most likely to that one, and the judge says. */
    const isAskedByOther = (): boolean => (askedAfter !== undefined && askedAfter === talk.before) || isBetween_(turn)
    /** "Yeah", at the next table, right after "Open it to everyone tonight?": what they would send is said back first, as soon as anybody else
     *  was heard here lately. So is, in a full office, the first of somebody new, whose voice nothing tells from the others yet. What they say
     *  to that is theirs from wherever they stand: who is farther away themselves would be asked for ever. But a yes that does not say what it
     *  is to is not, from there: "Not yet." and "Yes.", both to the other Chief, were one order (2026-12-30). And so is a bare yes or no after
     *  somebody else has asked something: it is to whoever asked last. */
    const doubtsWhose = (isUnjudged = false): void => {
      const isToThem = (isAskedByOther() && isYesOrNo(turn.heard)) || (agrees_(turn.heard) && isBetween_(turn)), isFar = known.length > 0 && (turn.second && room.hasOthers() ? voice < FAR_FOR_GOOD : voice <= FAR)
      // It was asked back: a doubt of a question, for which nothing is sent, says nothing of what comes after that. So it was where the model asked whom an order of
      // theirs is for: "Docs, or site?" "Docs." was asked a second time (2026-12-30).
      const { offer, crowd, again, later, leaves } = turn.stands, isBack = turn.put?.how === 'back' || [offer, crowd, again, later, leaves].some((one) => one !== undefined) || (turn.earlier !== undefined && /\?\s*$/u.test(turn.before))
      // "Right." to what was read back is a yes to it, and to nothing else.
      const isBare = isYesOrNo(turn.heard) || (isBack && agrees_(turn.heard))
      const others = room.hasOthers(), isSaidOut = turn.isByName === true || shares(turn.heard, turn.before), isEnough = ((isDoubted && !(wasNew && turn.second !== undefined)) || wasEnough || (turn.second !== undefined && isSaidOut)) && isBack && !(isFar && others && isYes(yesOrNoIn(turn.heard) ?? '') && !isSaidOut)
        && !(isMany && (isBetween || (!isBare && !shares(turn.heard, turn.before))))
      // Nobody else was heard yet, and what Chief asked back came from far away as this does: it may have been the first of somebody else.
      const isPair = isBack && wasFar
      /** An agent that Chief has not just asked about: the answer names none but its own. */
      const namesMore = (): boolean => { const asked = mentioned(talk.reader.agents(), turn.before); return mentioned(talk.reader.agents(), turn.heard).some(({ agent, score }) => score >= NAMED && agent.id !== turn.asked?.agent && !asked.some((one) => one.agent.id === agent.id)) }
      // "Tell Harbor to start the build, will you?", 12 dB softer than they are, went at once, as nobody else had been heard yet (2027-01-01).
      const isNew = !steers(turn.heard) && !isForIt && namesTheirs(turn) && (!(isBack || isAsked) || (yesOrNoIn(turn.heard) === undefined && namesMore())) && isNoneOf(turn.loud, known) && !(fromThere && fromThere.of === talk.talking && turn.loud! > fromThere.loud - SAME_PLACE)
      if (isBack && isDoubted && wasFar && isNoneOf(turn.loud, known) && isYes(yesOrNoIn(turn.heard) ?? '')) fromThere = { of: talk.talking, loud: turn.loud! }
      isDoubted = isToThem || isUnjudged || isNew || (turn.loud !== undefined && ((isFar && (others || isPair)) || (!known.length && room.lean() <= 0)) && !isEnough)
      wasFar = isFar
      wasNew = isNew
      if (isFar) turn.isAcross = true
      // What cannot be taken back is read back right behind that yes, and the next one is as good as it was.
      wasEnough = isEnough && !isDoubted && !(isFar && yesOrNoIn(turn.heard) === undefined)
      // With nothing known, what they say to that is the first to learn from.
      if (!isDoubted) return void (turn.isMeasure ||= isEnough && !known.length)
      Object.assign(turn, { unsure: turn.heard.split(/\s+/), isWhose: true, isMeasure: (turn.isNamed === true && !isNeverNear(turn.loud)) || (turn.isMeasure === true && !known.length) })
      turn.code.push(`${isToThem ? 'somebody else has just asked something, and that may be the answer to them' : known.length ? (isUnjudged && !isFar && !isNew ? 'the judge is not sure that it is for Chief' : 'they were heard from much farther away than they mostly are, and that may be somebody else') : 'their voice is not known yet, in a full office'}: what that would send is asked first`)
    }
    const isAcross = voice <= FAR
    // "Stop." or "Actually, no need.", right behind their own order, the judge takes for the room's wherever it is said. Alone it is to that order. With others about, whoever it is from, that agent is
    // asked about (`howToStop`), and it says nothing of the room. The order may still be on its way.
    const ordered = Math.max(isAfterSent && talk.lastOrder ? talk.behindFrom() : 0, talk.stillSending?.from ?? 0)
    if (!isAcross && !names.length && (talk.stopsForGood(turn, all) || (turn.stands.which && turn.asked && stopsThat(all)))) { turn.vague = undefined; if (stopsThat(all)) turn.isStop = true; return true }
    if (!isAsked && !isAcross && !names.length && ((isMany ? maybeStops(all) : stopsThat(all)) || ((needless(all, talk.orderOf()) || (!isMany && talk.stopsFlat(turn, all) === 'goes')) && !isAskedByOther())) && turn.from - ordered < STOP_MS) { turn.vague = undefined; turn.isStop = true; return true }
    if (answersFromAfar(turn)) {
      turn.code.push('from further away than they are, and it answers what somebody else has said: somebody else in the room')
      room.heard(-Infinity); notesOther(turn)
      passed = { heard: turn.heard, at: talk.now(), isMaybe: true, isAgainst: false }
      return false
    }
    // Nor is it sure where it may answer somebody else. A bare one is asked back.
    const isToThem = answersOther(turn), isToAnother = callsAnother(turn)
    // Who is on the phone asks three times whether they are heard.
    const wasPassed = !isToThem && isSaidAgain(turn.heard), isAsWas = (one: string): boolean => isSame(turn.heard, one) || isWordForWord(turn.heard, one)
    // A colleague says an order twice as well: what would go is said back first.
    const isAgainst = isMany && wasPassed && passed?.isAgainst === true && !isNamed
    if (!isToAnother && !isToThem && asksBehindTap(turn)) {
      turn.code.push('the first behind their tap, and it asks or orders something: it is for Chief, and no judge is waited for')
      turn.isToChief = turn.isMine = true
      turn.vague = turn.forRoom = turn.isDoubt = passed = undefined
      // Whose wish a mode is asks the judge (`whoseWish`): with nobody else about it is theirs who tapped.
      if (!isMany) turn.odds = undefined
      doubtsWhose()
      return true
    }
    const weights = weighed(turn, wasPassed), judged = talk.oddsOf(turn)
    // "No. The kettle.", right behind their order: what it takes the place of is asked beside the judge.
    const anew = !isToAnother && !isToThem && voice > FAR ? talk.putsOther(turn) : undefined
    // "No, the top of": with nobody else heard they are asked for the rest, whatever its words alone say.
    const isBegunAnew = !isToAnother && !isToThem && voice > FAR && turn.isHalf === true && !isMany && !room.hasOthers() && talk.standsAnew(turn.whole ?? turn.heard, turn.spokenAt ?? turn.from) === 'open'
    if (anew && !isMany && !room.hasOthers()) turn.isByThem = voice >= 0 ? 'surely' : 'perhaps'
    passed = undefined
    const odds = await judged
    turn.whomOdds = odds ?? 'late'
    if (between?.by === turn && (odds ?? 0) < 0) between.isRooms = true
    if (turn.signal.aborted) return true
    turn.isOthers = isOthers(odds)
    // Where it is sure the judge is heard, wherever they said it. Else what was said right to Chief is not dropped for it.
    if (odds !== undefined && odds <= AGAINST) turn.isToChief = undefined
    // "Why?" was made out as "Wong.", "Wow." and "Mom.": of one word nobody is sure whose it is, and they are asked for it once more, with others about too (2026-12-31).
    if (odds !== undefined && odds < 0 && voice > FAR && plain(turn.heard).split(' ').length === 1 && !isHum(turn.heard) && !isNoise(turn.heard) && !saysBye(turn.heard) && isBehind()) turn.isToChief = turn.isOneWord = true
    const isTheirsAgain = (): void => { if (wasPassed) { room.theirs(isAsWas); turn.vague = undefined; turn.isMine = true } }
    const isRooms = (): boolean => {
      if (turn.isToChief) {
        // What they said was taken for somebody else in the room, and the next was dropped for that (2026-12-31).
        turn.code.push('it was said right to Chief, and the judge is not sure that it was to somebody else: it is for Chief, and what it would send is asked first')
        // Nor does code take it for the room's after that: "Em xong chưa?" was, and they heard that nothing could be made out (2026-12-31).
        turn.vague = turn.forRoom = turn.isDoubt = undefined
        doubtsWhose(true)
        return true
      }
      notesOther(turn); passed = { heard: turn.heard, at: talk.now(), isAgainst: odds !== undefined && odds <= AGAINST }
      return false
    }
    // No verdict in time. With others about there is silence, but for who touched it, called Chief or says it again. Anywhere else they get an answer, as silence says that
    // Chief is gone, and what code alone knows tells.
    if (odds === undefined) {
      // "Vé trẻ em bao nhiêu tiền?", in a talk in English: code had another language for somebody else's (2027-01-02).
      if ((turn.isDoubt || isMany) && !isToAnother && !isToThem && ((asksInTalk(turn) && !asksAPerson(all)) || (isQuestion(all) && isBehindOwn(turn)))) {
        turn.code.push('no judge in time, and they ask it in the middle of their talk with Chief, or behind what it said by itself, with nobody else heard: it is for Chief')
        turn.forRoom = turn.isDoubt = undefined
      }
      if (anew && !turn.isByThem && await anew.isSure()) {
        if (turn.signal.aborted) return true
        turn.code.push('no judge in time, and right behind an order they name another thing for it: it is for Chief, and asked first')
        turn.isToChief = turn.isMine = true
        turn.vague = turn.forRoom = turn.isDoubt = turn.isCall = turn.mayBeCall = undefined
        doubtsWhose(true)
        return true
      }
      if (isMany && !isForIt && !wasPassed && !((turn.isFresh || turn.isAfterTouch) && !isBetween)) return isRooms()
      if (turn.forRoom !== undefined && !turn.isDoubt && !turn.isFresh) { room.heard(-Infinity); notesOther(turn); return true }
      isTheirsAgain()
      // At home a judge that is late holds up nothing that code is sure of: it is as if nobody had to be asked.
      if (!isMany && turn.isSure && !isToAnother && !isToThem && !(isAcross && (turn.isHome || turn.isFresh) && !turn.isNamed)) { turn.odds = undefined; doubtsWhose(); return true }
      // The mode has its own check.
      if (talk.wantsMode(turn)) { turn.vague = undefined; return true }
      doubtsWhose(isToAnother && !isMany)
      return true
    }
    const { seen, near, lean, isSofter } = weights, sure = sureOf(odds, weights)
    // Its name is for nobody else, but where another Chief stands. What that would send is asked first.
    if (sure < 0 && callsChief(turn.heard, turn.whole) && !room.hasChief()) {
      turn.code.push('they call Chief by its name: it is for Chief, whatever the model says')
      turn.forRoom = turn.isDoubt = turn.isCall = turn.mayBeCall = undefined
      turn.isMine = true
      doubtsWhose(true)
      return true
    }
    // "No. The kettle." had silence for its words alone, 4 s behind "Tell Shop to polish the telescope.", with nobody else heard (2027-01-02). With others about it is theirs only where it is surely a part of that order, and then it is asked: a question at times is better than that silence.
    if (sure < 0 && (isBegunAnew || (anew && (turn.isByThem ? anew.isThing || await anew.isSure() : odds > NEWS_SURELY_ROOMS && await anew.isSure())))) {
      if (turn.signal.aborted) return true
      turn.code.push(`its words alone speak against it (${odds.toFixed(1)}), and right behind an order they name another thing for it: it is for Chief`)
      turn.isToChief = turn.isMine = true
      turn.vague = turn.forRoom = turn.isDoubt = turn.isCall = turn.mayBeCall = undefined
      if (!turn.isByThem && !isBegunAnew) doubtsWhose(true)
      return true
    }
    // "Shall I ask bakery to draft a caption?" had silence for its words alone, in a talk with nobody else heard (2026-12-31).
    if (sure < 0 && voice > FAR && !isMany && !room.hasOthers() && saidHere().length > 0 && !isToAnother && !isToThem && !callsSomebody(turn.heard, talk.reader.agents()) && namesTheirs(turn)) {
      turn.code.push(`its words alone speak against it (${odds.toFixed(1)}), and in a talk with nobody else heard it names an agent of theirs or steers Chief: it is for Chief, and what it would send is asked first`)
      turn.isToChief = turn.isNamedHere = true
      turn.vague = turn.forRoom = turn.isDoubt = undefined
      doubtsWhose(true)
      return true
    }
    const isOn = sure < 0 && !turn.isToChief && !isToAnother && !isToThem && goesOnTelling(turn), asksHere = sure < 0 && !turn.isToChief && !isToAnother && !isToThem && asksInTalk(turn), isRoomsSurely = odds < (turn.isByOurs ? OURS_SURELY_ROOMS : SURELY_ROOMS), isInTalk = asksHere && !isRoomsSurely && !asksAPerson(all)
    const isOwns = sure < 0 && !turn.isToChief && !isToAnother && !isToThem && odds >= (turn.isByOurs ? OURS_SURELY_ROOMS : NEWS_SURELY_ROOMS) && isBehindOwn(turn)
    const isOfHere = sure < 0 && !turn.isToChief && !isToAnother && !isToThem && (asksInTalk(turn, besideAt) || (isQuestion(all) && isBehindOwn(turn))) && !asksAPerson(all) && asksOfHere(turn)
    if (isOn || isInTalk || isOwns || isOfHere || (sure < 0 && !turn.isToChief && !isToAnother && !isToThem && isBehindTap(turn))) {
      turn.code.push(`its words alone speak against it (${odds.toFixed(1)}), and ${isOn ? 'they go on with what they told Chief' : isOfHere ? 'they ask what they did with something spoken of with Chief in the last hour' : isInTalk ? 'they ask it in the middle of their talk with Chief' : isOwns ? 'it is the first behind what Chief said by itself' : 'it is the first behind their touch'}, with nobody else heard: it is for Chief, and what it would send is asked first`)
      turn.isToChief = true
      turn.vague = turn.forRoom = turn.isDoubt = undefined
      doubtsWhose(true)
      return true
    }
    // "My wife wants to keep the first two.", right behind "Should I ask Docs to delete them?": dropped, the next yes had gone without it (2027-01-01). It can only hold something back.
    if (sure < 0 && voice > (isMany ? FARTHER : FAR) && !isToAnother && !isToThem && !callsSomebody(all, talk.reader.agents()) && namesSomebody(all, talk.reader.agents()) === undefined && limitsReadBack(turn)) {
      turn.code.push(`its words alone speak against it (${odds.toFixed(1)}), and it says how what was just read back is to be: it is for Chief`)
      turn.isToChief = turn.isMine = true
      turn.vague = turn.forRoom = turn.isDoubt = turn.isCall = turn.mayBeCall = undefined
      return true
    }
    // "Ben wanted a copy of the ski trip.", right behind "Delete the 9 old photo folders?": Chief was silent, and two yeses deleted all nine (2027-01-01). With nobody else heard it is said to Chief, where a yes would delete, pay or publish. Elsewhere the judge is heard: people do talk beside a question.
    // Where their own words had stood whole at a pause before that, those are heard by themselves: "Delete them. Do you want a coffee?" had lost the order (standsAlone).
    if (sure < 0 && !(turn.stood ?? []).some((one) => ownOf(all, one)) && voice > FAR && !isMany && !room.hasOthers() && !isToAnother && !isToThem && turn.asked !== undefined && lastingIn(turn.asked, turn.asked.yes) !== undefined && hasAsked(turn.before, turn.stands) && !asksThemAgain(turn.before) && talk.before !== undefined && !room.saidSince(talk.before.at) && (!isYes(yesOrNoIn(turn.heard) ?? '') || limitsOrder(turn.heard)) && !callsSomebody(all, talk.reader.agents()) && namesSomebody(all, talk.reader.agents()) === undefined) {
      turn.code.push(`its words alone speak against it (${odds.toFixed(1)}), and nobody else was heard right behind what Chief asked: it is for Chief`)
      turn.isToChief = turn.isMine = true
      turn.vague = turn.forRoom = turn.isDoubt = turn.isCall = turn.mayBeCall = undefined
      return true
    }
    // They say again what had got silence, and it is theirs: so it was the first time.
    if (sure >= 0 && wasPassed) room.forget()
    room.heard(odds + voice)
    const signed = (is: number): string => `${is < 0 ? '' : '+'}${is.toFixed(1)}`
    turn.code.push(`for ${sure >= 0 ? 'Chief' : 'the room'}, the model says: its words ${signed(odds)}, what code saw ${signed(seen)}, the voice ${signed(near)}${isSofter ? ' (much softer than who Chief had just talked with)' : ''}, what else was heard here ${signed(lean)}`)
    // How often a sure judge is wrong is counted by this: a number, and no word of theirs.
    if (asksHere && isRoomsSurely) turn.code.push(`a question in a running talk with nobody else heard is left unanswered, as the judge is sure (${odds.toFixed(1)})`)
    if (sure < 0) return isRooms()
    // Nothing behind it goes by what code had made of the words.
    turn.forRoom = turn.isDoubt = turn.isCall = turn.mayBeCall = undefined
    // What code was sure of it asks anew only where the model has nothing to say (byModel.ts): "They did a great job." gets no "Let me look that up."
    if (odds >= 0 && !turn.isSure) turn.isMine = true
    isTheirsAgain()
    doubtsWhose(isAgainst)
    return true
  }

  const readByCode = (turn: Answering): Promise<boolean> => {
    const { asked, heard } = turn
    if (!(asked && !turn.forRoom && lastingIn(asked, asked.yes) !== undefined && (isYes(yesOrNoIn(heard) ?? '') || takesIt(heard) || limitsOrder(heard) || saysWhatStays(heard, asked.question)))) return talk.byCode(turn)
    return talk.sortsOut(turn, asked).then(() => turn.signal.aborted || talk.byCode(turn))
  }
  const afterWhat = (): 'question' | undefined => talk.recent()?.text.endsWith('?') ? 'question' : undefined
  const isSaid: Talking['isSaid'] = (turn, { ms, from, code }) => {
    talk.lapsed = turn.lapses
    if (turn.asked && !turn.forRoom && turnsDown(turn.asked, turn.heard)) talk.turnedDown = new Set([...talk.turnedDown, turn.asked.id])
    const { before, table } = talk
    // A Chief that started in the middle of a talk goes on with it. One that is over is not begun again: nobody would tell of its end.
    // With these words, and not a millisecond after them: they are the first of it (saidHere).
    if (!isOver) talkBegins('person', 'they spoke', [], false, turn.since)
    stayOn()
    ownSaid = undefined
    if (talk.talking) talk.talking.isFresh = talk.talking.isStopped = false
    isTouched = false
    const release = spoke()
    if (release) turn.release.push(release)
    // All of it, and how much was put aside for the rules: with less written down, what only a rule had left out looked lost (2026-12-31).
    const said = turn.whole ?? turn.heard, around = asSaid(turn).length - turn.heard.length, why = [...code ?? [], ...(around > 0 ? [`${around} letters around it only lead up to it, or end it: the rules read it without them, and the model all of it`] : [])]
    turn.step = heardStep({ title: `They said: ${said}`, in: said, ...(from && { from: [from] }), ...(turn.asked && { decision: turn.asked.id }), ...(why.length && { code: why }) }, ms)
    newest = { turn, before, table }
    turn.saidAt = talk.now()
    if (mayChange === turn.id) {
      let tell = (_: boolean): void => {}
      const same = new Promise<boolean>((done) => { tell = done }), late = setTimeout(() => tell(false), LAST_WORDS_MS), ends = (): void => clearTimeout(late)
      turn.lastWords = { same, tell(are) { ends(); tell(are) } }
      turn.release.push(ends)
      turn.signal.addEventListener('abort', () => tell(false), { once: true })
      if (!turn.early) turn.mayAct = same
    }
  }
  /** Whom a yes to what is before them would go to. */
  const whomTo = (last: Before, asked: Decision | undefined): string[] => last.near ? last.near.agents : last.second?.agents ?? last.crowd?.agents ?? (last.again?.length ? [...new Set(last.again.map(({ agent }) => agent))] : undefined)
    ?? (last.offer && !last.offer.decision ? [last.offer.agent] : last.quote ? [last.quote.agent] : last.put?.to ? [last.put.to] : asked ? [asked, ...asked.also ?? []].map(({ agent }) => agent) : last.offer ? [last.offer.agent] : [])
  /** What a yes to it does, in its words; none where it is a choice of theirs. */
  const doesOf = (last: Before, asked: Decision | undefined): string | undefined => {
    if (last.second || last.offer || last.quote || last.crowd || last.put) return questionsIn(last.text)
    if (!asked || asked.yes === undefined) return undefined
    const yes = asked.options[asked.yes] ?? '', no = plain(asked.options[asked.no ?? -1] ?? '').split(' '), its = plain(yes).split(' ')
    return `${yes} ${plain(questionsIn(asked.question) || asked.question).split(' ').filter((word) => its.includes(word) || !no.includes(word)).join(' ')}`
  }
  /** What stands before them, for these of its agents alone. What was read back for more is another thing: it is read back once more. */
  const forOnly = (last: Before, only: string[]): Before => {
    const { crowd, again, second } = last
    return { ...last, ...(crowd && (only.length > 1 ? { crowd: { ...crowd, agents: only } } : { crowd: undefined, offer: { agent: only[0]!, words: crowd.message } })), ...(again && { again: again.filter(({ agent }) => only.includes(agent)) }), ...(second && { second: { ...second, agents: only } }) }
  }
  const readings = new WeakMap<Answering, Map<string, Promise<Reading | undefined>>>()
  talk.readingOf = (turn, q) => {
    if (!talk.reads || turn.readLate) return Promise.resolve(turn.readLate)
    const all = readings.get(turn) ?? new Map<string, Promise<Reading | undefined>>(), key = `${q.id} ${plain(turn.heard)}`, known = all.get(key)
    readings.set(turn, all)
    if (known) return known
    const advice = turn.asked?.id === q.id ? turn.asked.advice?.said : undefined, bare = (words: string): string => words.replace(/\[\w+\]\s*/gu, '')
    const since = talk.since(turn, q).flatMap(({ heard, said }) => [...(heard ? [{ who: 'They' as const, words: heard }] : []), ...(said ? [{ who: 'Chief' as const, words: bare(said) }] : [])])
    // What Chief said last may not be written yet, as they spoke right into it.
    if (turn.before && !turn.before.includes(q.spoken) && since.at(-1)?.words !== bare(turn.before)) since.push({ who: 'Chief', words: bare(turn.before) })
    const read = async (): Promise<Reading | undefined> => await talk.reads!({ d: q, since, heard: withJoin(turn), ...(advice && { advice }) }, turn.signal).catch(() => undefined)
    // No answer in time is asked for once more by itself.
    const reading = read().then((one) => one ?? (turn.signal.aborted ? undefined : read()))
      // A question puts nothing off: "How long do I have to decide?" was read as a wish to wait, and moved it by an hour (2026-12-31).
      .then((one) => (one && one.ways.later > 0 && asksOnly(turn.heard, turn.before) ? { ...one, ways: { ...one.ways, later: 0, else: one.ways.else + one.ways.later } } : one))
    all.set(key, reading)
    return reading
  }
  /** An order to a name that nobody has, and that is near to none of theirs for sure: whom it is for is asked, and the name alone finishes it. Where an agent waits for an answer, "Ask Mia about it." is one. */
  const asksWhom = async (turn: Answering): Promise<boolean> => {
    const near = turn.forRoom || turn.asked ? undefined : toStranger(talk.reader.agents(), turn.heard), { talking } = talk
    if (!near || !talking || talking.maybeNames?.includes(plain(near.word))) return false
    talking.maybeNames = [...talking.maybeNames ?? [], plain(near.word)].slice(-MOST_MAYBE)
    turn.code.push('an order to a name that nobody has: they are asked whom to tell, and what they said is kept')
    await talk.finish(turn, SAID[saysStop(actOf(near)!) ? 'whichStops' : 'whichOne'][talk.tongue], { near })
    return true
  }
  /** Of whom the talk was, but for what was said to [word]: Chief's own "Docs?" to it, and their no, make it none about Docs. */
  const spokenBeside = (word: string, lines: ReadonlyArray<{ heard: string; said: string }>, before: string): string[] => {
    const all = lines.filter(({ heard }) => !` ${plain(heard)} `.includes(` ${word} `))
    return inOrderOf(talk.reader.agents(), { talk: all, before: all.at(-1) === lines.at(-1) ? before : '' })
  }
  /** What they said is [heard]: what was begun with it as it stood is dropped. */
  const hears = (turn: Answering, heard: string): void => {
    turn.early?.drop()
    turn.early = undefined
    turn.heard = heard
    turn.whole = turn.earlier = undefined
    Object.assign(turn, talk.looksLike(heard, turn.asked, undefined))
  }
  /** They told or asked somebody whose name nobody has, and that sounds like one of theirs: that one is asked for in a word, before anybody looks for an answer. */
  const asksNear = async (turn: Answering): Promise<boolean> => {
    const near = turn.forRoom ? undefined : nearIn(talk.reader.agents(), turn.heard)
    if (!near) return await asksWhom(turn)
    // Once in a talk for each word: said again it is what they said.
    const { talking } = talk, word = plain(near.word)
    if (!talking || talking.maybeNames?.includes(word)) return false
    // Somebody of whom they spoke is that one, and no agent that sounds like it.
    if (isOwnWord(talk.reader.agents(), near, [...talk.past, ...(turn.before ? [{ heard: '', said: turn.before }] : [])])) return await asksWhom(turn)
    // Of the talk it is that one, and an order to it goes at once.
    const inTalk = [...spokenBeside(word, turn.talk ?? [], turn.before), ...(turn.asked ? [turn.asked.agent] : [])], here = near.agents.filter((id) => inTalk.includes(id)), meant = here.length === 1 ? here[0] : undefined
    // A question sends nothing: the one it is near to is taken for it, and the answer says its name.
    const isAsked = isOnlyAsked(near), takes = (id: string): void => { hears(turn, withName(near, talk.nameOf(id))); turn.misheard = { as: near.word, agent: id } }
    if (near.agents.length === 1 && isOfWhatWent(near)) {
      turn.code.push('they ask what went to one whose name nobody has, and it sounds like one of theirs: that one is meant')
      takes(near.agents[0]!)
      return false
    }
    // "Đọc xong chưa?" is no question about Docs. Where nobody could say in time, nobody is asked for.
    const act = near.agents.length === 1 ? actOf(near) : undefined, all = act ?? (near.agents.length === 1 ? actOf(near, true) : undefined), { asked } = turn, { lasts } = talk.delivery
    // "Two is fine. Let me ask Khoi first, don't send it.", to a question of an agent's: that is no word for one who sounds like it.
    if (asked && turn.table === asked.id && talk.delivery.speaksOfTelling(turn, asked) && await talk.delivery.settled(turn, [asked.agent], asked) === 'hold') return false
    const [is, isWeighty] = await Promise.all([near.isTold ?? talk.isMisheard?.({ ...near, names: near.agents.map(talk.nameOf) }, turn.signal), all !== undefined && meant === undefined && lasts !== undefined && lasts({ chosen: all }, turn.signal).catch(() => undefined)])
    if (turn.signal.aborted) return false
    if (!is) return await asksWhom(turn)
    if (meant !== undefined) {
      turn.code.push('a name that nobody has sounds like one of theirs, of whom they speak: that one is meant')
      if (isAsked) takes(meant)
      else hears(turn, withName(near, talk.nameOf(meant)))
      return false
    }
    if (isAsked) {
      turn.code.push('a name that nobody has sounds like one of theirs, and they only ask of it: that one is meant')
      takes(near.agents[0]!)
      return false
    }
    talking.maybeNames = [...talking.maybeNames ?? [], word].slice(-MOST_MAYBE)
    // What cannot be taken back is read back anyway: with the name in it that is one question, and a yes is to both. So is one of which nobody could say in time.
    if (all !== undefined && isWeighty !== false && (act !== undefined || isWeighty)) {
      turn.code.push('a name that nobody has sounds like one of theirs, and what it is to do cannot be taken back: both are asked in one')
      await talk.askSecond(turn, { key: keyOf(near.agents, all), agents: near.agents, words: all })
      return true
    }
    const was = talk.before
    turn.code.push('a name that nobody has sounds like one of theirs: that one is asked for, and what they said is kept')
    await talk.finish(turn, `[curious] ${near.agents.map(talk.nameOf).join(talk.tongue === 'vi' ? ' hay ' : ' or ')}?`, { near: act === undefined ? near : { ...near, act } })
    // A no to it has what they had said go on, to what stood before them then.
    if (talk.before?.near?.heard === near.heard) talk.before = { ...talk.before, was: was && { ...was, was: undefined } }
    return true
  }
  const turnOf: Talking['turnOf'] = (id, heard, { ms, unsure, loud, whole, isGuess } = {}) => {
    const abort = new AbortController()
    // Before them is what stood there when they spoke, and never what Chief has said since: words can be made out a second late, and a "yes" to
    // nothing was the answer to what Chief had brought meanwhile (2026-12-29). That is put to them again.
    const spokeAt = talk.now() - (ms ?? 0), isSince = Math.max(talk.before?.at ?? 0, talk.table?.at ?? 0) > spokeAt
    if (isSince && talk.table) talk.askedLast = { id: talk.table.id, at: talk.now() }
    const stood = talk.recent(), isGiven = !!stood?.step && stood.step === given()
    let asked = isSince ? undefined : talk.onTable()
    let last = isSince || isGiven ? undefined : stood
    // "Should I ask Garden to look at the folders first?": "Yes, delete them." and "Leave them." behind that are to what Attic asked, as if nothing had come in between.
    const looksAt = last?.looks === undefined ? undefined : talk.openOf([last.looks])[0]
    const isLook = last?.offer === undefined || looksAt === undefined ? undefined : isToLook(whole ?? heard, nameOf(last.offer.agent), talk.reader.agents(), looksAt)
    // "Yes, ask Garden.", read anew, had Garden do what Attic asked about.
    if (isLook === 'alone' && !isYesOrNo(whole ?? heard)) { heard = talk.tongue === 'vi' ? 'Có.' : 'Yes.'; whole = unsure = undefined }
    if (last && looksAt && !isLook) {
      talk.table = { id: looksAt.id, at: talk.now() }
      asked = looksAt
      last = { text: heardOpenSaid(looksAt.spoken, false, talk.tongue), at: last.at, step: last.step, asks: looksAt.id }
    }
    // A yes to what was read back a minute ago, or was cut off before its last word: that is asked anew, once, and the yes to that counts.
    const { lapsed } = talk
    // How something else stands may be asked in between. All that they say else ends it (anew.ts), once these are their words and no guess at a pause (isSaid).
    const between = lapsed?.isBehind && !isAskedBy(last) && onlyNotes(whole ?? heard) ? lapsed : !leavesIt(whole ?? heard) ? undefined : last?.text.includes('?') && (last.second || last.offer || last.crowd) ? { ...last, broke: true as const } : lapsed, lapses = between && { ...between, isBehind: true as const }
    const of = lapsed?.asks ?? (lapsed?.second?.key.split('|')[0] || undefined), stillOpen = of === undefined ? undefined : talk.openOf([of])[0]
    // Closed meanwhile, it is asked no more.
    if (lapsed && !isAskedBy(last) && !asked && !isSince && talk.now() - lapsed.at < TABLE_MS && isYesTo(lapsed, whole ?? heard, last?.text) && (of === undefined || stillOpen)) {
      last = lapsed
      asked = lapsed.asks === undefined ? undefined : stillOpen
    }
    // "The other one?" is of what is being talked of: another question that Chief had put in behind its answer lies there no more (matter.ts).
    const words_ = whole ?? heard, points = pointsAt(words_) !== undefined, asksPick = (asksView(words_) || asksForIdea(words_)) && !wantsNew(words_), mayBe = points || (!last?.second && (asksPick || !isQuestion(words_))), its_ = !isSince && mayBe ? talk.matterOf({ heard, whole })?.decision : undefined
    // So is what they pick of it, or would have Chief pick: told only in Chief's own words it was never the one asked, and "The dice then." went nowhere (2027-01-01). By its name: of what was told beside it "the second one" and "the other one" may be as well.
    const open_ = its_ === undefined || points || asksPick ? undefined : talk.decisions.get(its_), ofIts = open_ && (!picksOne(open_, words_) || (asked !== undefined && picksOne(asked, words_))) ? undefined : its_
    if (ofIts !== undefined && ofIts !== asked?.id && !putsOwn(last)) {
      talk.table = { id: ofIts, at: talk.now() }
      asked = talk.onTable()
      if (last) last = { ...last, asks: ofIts, advice: undefined }
    }
    // A yes to "Was that for me?": those words are theirs, and answered. What they would send is asked first.
    const isForMe = last?.forMe !== undefined && nearer(loud, louds(loud)) > FAR && (wasForMe(whole ?? heard) ?? (isYesOrNo(whole ?? heard) && isYes(yesOrNoIn(whole ?? heard) ?? '')))
    if (isForMe) {
      heard = last!.forMe!
      unsure = heard.split(/\s+/)
      whole = last = undefined
    }
    // "Ừ", to "Docs?": what they had said, with that name in it.
    const isNoName = last?.near !== undefined && isOther(last.near, talk.reader.agents(), whole ?? heard), meant = last?.near && !isNoName ? meantBy(last.near, talk.reader.agents(), whole ?? heard) : undefined
    if (meant !== undefined) {
      const near = last!.near!, word = plain(near.word), { talking } = talk, limit = besideName(whole ?? heard, talk.nameOf(meant))
      // From here on that word is that one, and it is asked for no more.
      if (talking?.maybeNames) talking.maybeNames = talking.maybeNames.filter((one) => one !== word)
      // The order is known, and can be taken back: their yes sends it, and no reader is asked anew.
      if (near.act !== undefined) {
        last = { ...last!, near: undefined, text: tellSaid(talk.nameOf(meant), near.act, talk.tongue), offer: { agent: meant, words: near.act } }
        heard = `${talk.tongue === 'vi' ? 'Ừ' : 'Yes'}${limit ? `, ${limit}` : ''}.`
        whole = unsure = undefined
      } else {
        heard = `${withName(near, talk.nameOf(meant))}${limit ? ` ${limit[0]!.toUpperCase()}${limit.slice(1)}.` : ''}`
        whole = unsure = last = undefined
      }
    }
    const inTalk = meant === undefined && !last?.near ? ofTalk(talk.reader.agents(), whole ?? heard, inOrderOf(talk.reader.agents(), { before: last?.text ?? '', talk: saidHere() })) : undefined
    const its = inTalk && !talk.talking?.maybeNames?.includes(plain(inTalk.word)) && spokenBeside(plain(inTalk.word), saidHere(), last?.text ?? '').includes(inTalk.agents[0]!) && !isOwnWord(talk.reader.agents(), inTalk, [...saidHere(), { heard: '', said: last?.text ?? '' }]) ? inTalk : undefined
    if (its) {
      heard = withName(its, talk.nameOf(its.agents[0]!))
      unsure = unsure?.filter((one) => plain(one) !== plain(its.word)); whole = undefined
    }
    const named = meant === undefined && !last?.near ? byItsName(talk.reader.agents(), { heard: whole ?? heard, before: last?.text ?? '', talk: saidHere() }, talk.nameOf) : undefined
    if (named) { heard = named; whole = undefined }
    // "No", to "Menu?", is to nothing else: it had gone to the agent whose question was before them, and what they had said was lost (2026-12-31).
    const notThem = isNoName ? last!.near!.agents : undefined
    if (isNoName) {
      heard = last!.near!.heard
      last = last!.was
      whole = unsure = undefined
    }
    // What was read back waits on behind what they only asked since: "send it through" is to that.
    const waited = isSince || isGiven || (looksAt && !isLook) || last?.second || putsOwn(last) || last?.near ? undefined : waitingFor(talk.past, talk.now()), ofIt = waited?.stands?.asks, itsOne = ofIt === undefined ? undefined : talk.openOf([ofIt])[0]
    const waits = waited && (ofIt === undefined || itsOne) ? asHeard(waited.said, waited.stands?.advice).text : undefined, isRecalled = waits !== undefined && sendsOff(whole ?? heard)
    if (isRecalled) {
      last = { ...waited!.stands, text: waits, at: last?.at ?? talk.now(), step: last?.step ?? '' }
      asked = itsOne ?? asked
    }
    // A new order, or a question, leaves the one before it.
    const earlier = isOrder(heard) || isQuestion(heard) || isOwnAsk(whole ?? heard, talk.past.at(-1)) || isGiven ? undefined : unfinished()
    const own = last?.text.endsWith('?') && last.asks !== asked?.id ? questionsIn(last.text) : undefined
    const isFresh = talk.talking?.isFresh === true, isCalled = callsChief(heard, whole), isToEm = callsEm(heard, whole), looks = isChiefs(whole ?? heard, room.hasChief()) ? ANOTHER_CHIEF : looksLike(heard, asked, earlier)
    const tongueWas = talk.tongue
    const by = takeByName(whole ?? heard, last && { whom: whomTo(last, asked), text: `${last.text} ${asked?.options.join(' ') ?? ''}`, isBack: last.second !== undefined && room.isOfMany(), about: last.crowd?.message ?? last.offer?.words ?? (asked && !putsOwn(last) ? `${asked.alone ?? asked.question} ${asked.options.join(' ')}` : ''), does: doesOf(last, asked) }, talk.reader.agents())
    if (by?.heard) { heard = by.heard; whole = unsure = undefined }
    const behind = orderBehind(whole ?? heard, talk.reader.agents())
    if (behind) { heard = behind; whole = undefined }
    const all = by?.only && by.isBare && last ? whomTo(last, asked) : undefined, others = all && { all, ids: all.filter((id) => !by!.only!.includes(id)) }
    if (by?.only && last) last = forOnly(last, by.only)
    // A name alone is of no language: "Ribbon nhé.", kept as "Ribbon", had turned the talk to English (2027-01-01).
    talk.tongue = tongueOf(isOnlyOf(talk.reader.agents(), talk.reader.agents().map(({ id }) => id), heard) ? '' : heard, talk.tongue)
    const isAfterStop = talk.talking?.isStopped, isAfterTouch = isTouched
    // "And the other one?" alone is of what else waits, as long as something does.
    const isNext = pointsAt(whole ?? heard) === 'other' && !/(?:^| )(?:why|sao)(?= )/u.test(plain(whole ?? heard)) && talk.waits().length > 0
    // "Two things need your attention." and the first is through: the other thing is the second.
    const isThing = asksOtherThing(whole ?? heard) && talk.waits().some(({ id }) => saidHere().some(({ began }) => began?.includes(id)))
    const ofPick = asked || isNext || isThing ? undefined : leftOf(whole ?? heard, saidHere(), (of) => talk.decisions.get(of), nameOf)
    const turn: Answering = {
      ...(its && { misheard: { as: its.word, agent: its.agents[0]! } }),
      id, heard, ...(ofPick && { ofPick }), ...(isThing && { isThing }), ...(talk.isQuiet() && { isOnQuiet: true }), theirs: [...talk.past.slice(-EXCHANGES).map((one) => one.heard), whole ?? heard].filter(Boolean).join('\n'), ...((last?.broke || (asked && talk.table?.broke && !own && !last?.second && !putsOwn(last))) && { broke: last?.broke ?? true }), ...(whole && { whole }), ...(unsure?.length && { unsure }), since: talk.now(), from: talk.now() - (ms ?? 0), over: new AbortController(), tongueWas, ...looks, isOurs: looks.isOurs || isFresh || isCalled, isSure: (looks.isSure && (!isToEm || looks.isNamed)) || isFresh || isCalled, ...(isCalled && { isHome: undefined }), ...(loud !== undefined && { loud }), ...(isFresh && { isFresh }), ...(ownSaid && ownSaid.at <= spokeAt && { behindOwn: ownSaid }), ...(isAfterTouch && { isAfterTouch }), ...(isAfterStop && { isAfterStop }), ...(isRecalled ? { isRecalled } : (last?.second || waits !== undefined) && { waits: waits ?? last!.text }), ...(isGiven && { isGiven }), before: last?.text ?? '', ...(own && { question: own }), ...(asked && last?.isBack && { isBack: true }), stands: last ? standsOf(last) : onlyCameFor(stood ?? {}), ...(own && talk.past.at(-1)?.heard && { wish: talk.past.at(-1)!.heard }), about: spokenOf(last, asked), ...(isBareYes(heard) && !last?.isAllSaid && { last: lastReply(asked) }), ...(earlier && { earlier, ...(earlierDoubted(earlier) && { isEarlierDoubted: true as const }) }), ...(asked && { asked, table: asked.id, tableAt: talk.table?.at ?? last?.at ?? talk.now() }), putAt: (id) => { const put = talk.past.findLast((one) => one.stands?.asks === id); return put && Date.parse(put.t) }, ...(asked && last?.put && { put: last.put }), ...(last?.second && { second: last.second }),
      // As much of it as the model has before it: they may tap again to answer what was asked a moment ago.
      // An order that waits on whom Chief asked for is of those in that question.
      ...(earlier === undefined && remarkNow() !== undefined && { remark: remarkNow()! }),
      talk: talk.past.filter((one, i, all) => i >= all.length - EXCHANGES || saidHere().includes(one)),
      justFrom: [saidHere()[0]?.t, talk.iso(talk.now() - TABLE_MS)].filter((one) => one !== undefined).sort()[0]!, ...askerOf(last),
      isKept: (agent) => { const names = [talk.nameOf(agent), talk.reader.agent(agent)?.name ?? ''], now = whole ?? heard; return !wantsItAsked(now, names) && isKeptFrom([...talk.past, { heard: now, said: '' }], names, { others: talk.reader.agents().map(({ id }) => talk.nameOf(id)), agent }) },
      hadQuestion: talk.hadQuestion, signal: abort.signal, abort, sent: [], done: new Map(), spoken: false, words: '', told: 0, code: whyDoubted?.id === id && unsure?.length ? [whyDoubted.why] : [], runs: [], release: [], ...(isGuess && { isGuess }), ...(isForMe && { verdict: true, isWhose: true as const }), ...(lapses && { lapses }), ...(notThem && { notThem }),
      ...(by && { isByName: true as const }), ...(by?.only && { only: by.only }), ...(others && { others }),
      step: talk.listening?.step ?? '',
    }
    // As it was before these words.
    turn.turnedDown = talk.turnedDown
    if (!isGuess) isSaid(turn, { ms, from: last?.step })
    // Their words, or the rest of them, to a question: each is read once.
    if (reads) turn.reading = (d) => talk.readingOf(turn, d)
    turn.rights = () => talk.rightsWho(turn)
    turn.moves = (agent, message) => talk.movesTo(turn, agent, message)
    turn.sinceAsked = (d) => sinceOwn(talk.since(turn, d), d.agent)
    // While the model still writes: one question, and before it what they asked beside their order (says.ts finish).
    const asks = (doing: () => Promise<void>): void => {
      turn.isAsking = true
      turn.asking = doing()
      turn.asking.catch(() => { /* told where it is waited for */ })
    }
    turn.onUnread = (d, goes, reading, to) => {
      if (turn.spoken || turn.asking) return
      turn.code.push(`a second reader takes their words for ${readingSaid(reading, d.options)}: nothing is sent, and they are asked`)
      asks(() => talk.askUnread(turn, d, goes, mostly(reading), to))
    }
    turn.onMove = (agent, message, first) => {
      if (turn.spoken || turn.asking) return
      turn.code.push('the order of a moment ago is for another: they are asked whether that one gets it')
      asks(() => talk.finish(turn, tellSaid(talk.nameOf(agent), message, talk.tongue), { offer: { agent, words: message, isMoved: true, ...(first && { notFor: talk.liesOpen(turn) }) }, heardBySession: true }))
    }
    turn.onHeld = (how, { agents, decision, option, message, words }) => {
      if (turn.spoken || turn.asking) return
      const d = decision === undefined ? undefined : talk.decisions.get(decision), who = agents.map(talk.nameOf)
      turn.code.push(how === 'hold' ? 'they do not want it told now: nothing is sent, and it stays open' : how === 'later' ? 'they want it told another time: nothing is sent, and they are asked whether it is to go now' : 'nobody can tell whether they want that sent now: nothing is sent, and they are asked')
      const isShort = d && option !== undefined && tongueOf(d.options[option]!) === talk.tongue && bareOption(d.options[option]!).length <= BACK_LETTERS
      const order = message === undefined ? undefined : agents.length === 1 ? { offer: { agent: agents[0]!, words: message } } : { crowd: { agents, message, words } }
      asks(() => how === 'later' && order ? talk.finish(turn, tellNowSaid(who, message!, talk.tongue), { ...order, heardBySession: true })
        : how !== 'unsure' ? talk.finish(turn, notToldSaid(who, talk.tongue), { heardBySession: true })
          : isShort ? talk.finish(turn, sendsSaid(d.options[option]!, who, talk.tongue), { asks: d.id, put: { of: d.id, option, how: 'back' }, heardBySession: true })
            : agents.length === 1 ? talk.finish(turn, tellSaid(who[0]!, message ?? words, talk.tongue), { offer: { agent: agents[0]!, words: message ?? words, ...(d && { decision: d.id }) }, heardBySession: true })
              : talk.finish(turn, crowdSaid(agents.length, message ?? words, talk.tongue), { crowd: { agents, message: message ?? words, words }, heardBySession: true }))
    }
    turn.holdsOrder = () => talk.hasOrder(turn)
    turn.isAskedBack = (ids, message) => {
      const { offer } = turn.stands
      if (!offer?.isLeft || ids.length !== 1 || ids[0] !== offer.agent) return false
      // "Yes, at some point." says more than yes, and is weighed.
      const its = new Set(content(`${offer.words} ${talk.nameOf(offer.agent)} tell ask do go bảo hỏi nhắn nói làm gửi`)), { heard } = turn
      return [message, heard].every((text) => content(text).every((word) => its.has(word))) && !isNo(heard) && !beginsNo(heard) && !isQuestion(heard) && !isUnsure(heard)
    }
    turn.whichFor = (agents) => talk.whichFor(turn, agents)
    turn.matter = () => talk.matterOf({ heard: '' })?.agents
    turn.askedShort = talk.askedShort
    turn.wasSaid = turn.stands.isAgain && turn.stands.offer?.isSaid ? turn.stands.offer.words : undefined
    turn.onWhichOpen = (its) => {
      if (turn.spoken || turn.asking) return
      // What is left of their words is an order to another: what waits is not put again for that, and the order had been gone.
      if (turn.orderToOne && its.every(({ agent }) => agent !== turn.orderToOne!.agent)) { turn.code.push('that is an order to another agent, and no answer: nothing is sent for it'); return }
      asks(() => talk.askWhichOpen(turn, its))
    }
    turn.onEither = (d) => {
      if (turn.spoken || turn.asking) return
      turn.code.push('that may be to the question, or to what Chief had said that it would do: nothing is sent, and they are asked which')
      asks(() => talk.askOptions(turn, d, true))
    }
    turn.onAsked = (order, d) => {
      if (turn.spoken || turn.asking) return
      // "Ben has not paid yet." "Got it. Still open: …?" "Yes.": it was heard, so they need not say it all again: it is read back with that.
      const option = !order && d?.yes !== undefined && !isIdea(d) && turn.last && saysStillOpen(turn.before) ? d.yes : undefined, words = option === undefined ? undefined : d!.options[option]!
      asks(() => words !== undefined ? talk.askSecond(turn, { key: keyOf([d!.agent], words, d!.id), agents: [d!.agent], words, decision: d!.id, option }) : order ? talk.askHeld(turn, order, d) : talk.sayNotIn(turn, d))
    }
    turn.onBroke = (d, why) => {
      if (turn.spoken || turn.asking) return
      turn.code.push(`${why}: nothing is sent, and they are asked it again`)
      asks(() => talk.finish(turn, d.spoken, { asks: d.id, heardBySession: true }))
    }
    /** What else they ordered in that breath goes meanwhile, and they hear of it before the question: behind that, nothing was said of it any more. */
    const othersFirst = async (): Promise<void> => {
      const { calls } = turn
      if (!calls || calls.all.filter(({ name }) => name === 'tell').length < 2) return
      await new Promise<void>((done) => {
        const late = setTimeout(done, talk.limits.quick)
        turn.release.push(() => clearTimeout(late))
        turn.signal.addEventListener('abort', () => done(), { once: true })
        calls.onOver = () => { if ((calls.over ?? 0) >= calls.all.length) done() }
        calls.onOver()
      })
    }
    // Called in a later message, it is what waits already, in other words.
    turn.onWaits = ({ agents, words }) => { if (turn.seconds && turn.seconds.of === turn.calls && !turn.seconds.all.some((one) => one.words === words && one.agents.join() === agents.join())) turn.seconds.all.push({ agents, words }) }
    turn.onSecond = (second) => {
      if (turn.spoken) return
      // One question at a time: that there is another is said with it, or it would be lost without a word.
      if (turn.asking) return void turn.onWaits?.(second)
      turn.seconds = { of: turn.calls, all: [second] }
      asks(() => othersFirst().then(() => talk.askSecond(turn, second)))
    }
    talk.current = turn
    talk.letBe()
    return turn
  }
  /** Whether what stops in the middle is an order, or an answer to what they were asked: by who reads those anyway. The rest is somebody who thinks aloud, or wants time ('later'). */
  const isBroken = async (turn: Answering): Promise<boolean | 'later'> => {
    const { heard, asked, reading } = turn, [order, read] = await Promise.all([talk.hasOrder(turn), asked && reading?.(asked)]), what = read && mostly(read)
    return (order ?? isOrder(heard)) || typeof what === 'number' || what === 'own' || (what === 'later' && what)
  }
  /** What they broke off behind a whole sentence: "And", of "The pinwheel. And". */
  const behindWhole = (words: string): string | undefined => { const [, head, rest] = /^([^]*\S[.!?])\s+(\S[^.!?]*)$/u.exec(words) ?? []; return head !== undefined && content(head).length > 0 && !isHum(head) && !stopsShort(head) && !isWait(head) ? rest : undefined }
  /** "Tell the cook to… what?", as anybody would ask. What they say to that is put behind it. False: it is no half of anything, and is answered as it stands. */
  const asksRest = async (turn: Answering): Promise<boolean> => {
    // One word that nobody could make out is asked for again as it is.
    if (turn.isOneWord) return false
    // "Ask them." is whole where Chief offered it, or where they have just said what.
    if (asksThem(turn.heard) && !/(?:…|\.{2,})\s*$/u.test(turn.whole ?? turn.heard) && (turn.stands.offer || questionsIn(saidHere().findLast((one) => one.heard)?.heard ?? ''))) { talk.short = undefined; return false }
    const is = await isBroken(turn), words = turn.whole ?? turn.heard
    if (turn.signal.aborted) return turn.code.push(WENT_ON) > 0
    // Answered as it stands, what comes next is no rest of it: a clear yes behind it was read as one with it, and asked back.
    const stands = (): false => { talk.short = undefined; return false }, hasWait = clauses(words).some((one) => isWait(one)), anew = hasWait ? undefined : talk.standsAnew(words, turn.spokenAt ?? turn.from)
    // The reader of pauses alone has it for a half: "Let me look at them first." was met with silence (2026-12-31).
    if ((is === 'later' || (is !== true && turn.asked && wantsTime(words, turn.asked))) && !stopsShort(words) && !thinksAloud(words) && !hasWait) return stands()
    // "Let me go through Site and Docs." read as half of something, and met silence: "the first two" were nobody then (2026-12-31).
    if (is !== true && anew !== 'open' && /[.!?]\s*$/u.test(words) && namesIn(words).length > 0 && !leavesAsIs(words) && !leavesAsIs(words, true) && !thinksAloud(words) && !stopsShort(words) && !hasWait) return stands()
    // "And how?" is whole, and nothing more came: it met silence too (2026-12-31).
    if (is !== true && /\?\s*$/u.test(words) && !hasWait && !(words.includes(' ') && stopsShort(words.replace(/\?\s*$/u, '')))) return stands()
    // "No. The muffin menu.", right behind an order, met silence (2027-01-02).
    if (is !== true && anew === 'whole') return stands()
    // "And for the evening texts as well.", right behind an order that went, met silence (2027-01-01).
    if (is !== true && /[.!]\s*$/u.test(words) && addsToIt(words) && saidHere().at(-1)?.sent?.some(({ ok }) => ok) && !wantsTime(words.replace(/^(?:and|also|plus|và)[\s,]+/iu, ''), { options: [], spoken: '', yes: 0, no: 0 }) && !thinksAloud(words) && !stopsShort(words) && !hasWait) return stands()
    // Nothing more came behind what stands whole, or they had been told that it takes a moment: that is answered as it stands. It was dropped without a word (2027-01-01).
    const isAloud = is === 'later' || hasWait || thinksAloud(words) || (turn.asked !== undefined && wantsTime(words, turn.asked)), behind = isAloud ? undefined : behindWhole(words)
    if (is !== true && (turn.clip !== undefined || (behind !== undefined && !DOUBTS_IT.test(behind)))) return stands()
    // "Give me a moment… what?" was heard by who only wanted that (2026-12-31).
    if (is !== true && behind === undefined && anew !== 'open') {
      talk.short = is === 'later' || !talk.short ? undefined : { ...talk.short, at: talk.now(), to: saidTo(), isAloud: true }
      await talk.leave(turn, { as: 'heard', why: 'it stops in the middle, and is no order and no answer: they think aloud, or want time, and are listened to' })
      return true
    }
    turn.code.push('it stops in the middle, and nothing more came: they are asked for the rest, and what they say next belongs to it')
    const { short } = talk
    // Once: who trails off a second time is thinking, or it is a room that hums.
    if (asksHalf(turn.before)) { await talk.leave(turn, { as: 'heard' }); return true }
    const { offer, crowd } = turn.stands, halfOf = anew === 'open' && (offer || crowd) ? { ...(offer && { offer }), ...(crowd && { crowd }), ...(turn.second && { second: turn.second }) } : undefined
    await talk.finish(turn, restSaid(turn.heard, talk.tongue), { ...(turn.asked && { asks: turn.asked.id }), ...(halfOf && { halfOf }) })
    if (short && !turn.signal.aborted) talk.short = { ...short, at: talk.now(), to: saidTo() }
    return true
  }
  /** An order of theirs, and what strangers said behind it, were judged as one, for the room: the order went with that, and nothing was said (2027-01-01). What had stood whole
   *  before the rest came is judged by itself, the longest and then the first, and answered. Nobody knows whose the rest was: what it would send is asked first. What names
   *  none of theirs has to be surely for Chief: who talks with somebody beside them says whole sentences too. */
  const standsAlone = async (turn: Answering): Promise<Answering | undefined> => {
    const all = turn.whole ?? turn.heard, owns = (turn.stood ?? []).flatMap((one) => ownOf(all, one) ?? []), { tongue } = talk
    if (!owns.length || turn.isCall || turn.signal.aborted) return undefined
    // It is no second time that they say it.
    if (!turn.isNamedHere) passed = undefined
    for (const { own: heard, whole, rest } of new Set([owns[0]!, owns.at(-1)!])) {
      // "Yes, Greta, I am coming.": that yes was none of Chief's.
      if (isYesOrNo(heard) && !/[.!?…]$/u.test(heard)) continue
      const its = Object.assign(turnOf(turn.id, heard, { ms: talk.now() - turn.from, loud: turn.loud, isGuess: true }), { isFresh: turn.isFresh, behindOwn: turn.behindOwn, isAfterTouch: turn.isAfterTouch })
      talk.current = turn
      talk.tongue = tongue
      const isNamed = callsChief(its.heard, its.whole) || namesTheirs(its)
      if (its.forRoom || its.isCall || (turn.isNamedHere && !isNamed)) continue
      const odds = turn.isNamedHere ? SURELY : await talk.oddsOf(its)
      if (turn.signal.aborted) return undefined
      if (odds === undefined || (!turn.isNamedHere && talk.weighs(its, odds) < 0) || (!isNamed && odds < SURELY)) continue
      // Nobody else was heard here: what stands behind it is theirs too ("And put the pizza on top."), but where that alone is for the room.
      if (turn.isNamedHere && rest) {
        const more = await talk.oddsOf(turnOf(turn.id, rest, { ms: talk.now() - turn.from, loud: turn.loud, isGuess: true }))
        talk.current = turn
        talk.tongue = tongue
        if (turn.signal.aborted || more === undefined || more >= 0) return undefined
      }
      turn.verdict = false
      const one = await together(turn, [{ id: turn.id, heard: whole, from: turn.from, verdict: true, unsure: whole.split(/\s+/), ...(turn.loud !== undefined && { loud: turn.loud }) }])
      if (!one || one === turn) return undefined
      turn.early?.drop()
      return Object.assign(one, { ended: turn.ended })
    }
    return undefined
  }
  /** Somebody else's words, or a radio's, stand in front of theirs in one recording, and all of it was for the room: an order to an agent of theirs, whole at its end, had silence (2027-01-02).
   *  In a talk that they opened with a touch, from as near as they are, that part is heard by itself. What it would send is asked first, whoever said it; a question is answered where it names an
   *  agent of theirs, or is for Chief to the judge by itself. */
  const behindFront = async (turn: Answering): Promise<Answering | undefined> => {
    const { talking, tongue } = talk, all = turn.whole ?? turn.heard
    if (!talking?.isOpened || turn.isChiefs || turn.signal.aborted || talk.isQuiet() || room.hasChief() || nearer(turn.loud, louds(turn.loud)) <= FAR) return undefined
    const part = lastPart(all, talk.reader.agents())
    if (!part || (part.isAsked && turn.isCall)) return undefined
    if (part.isAsked) {
      const its = turnOf(turn.id, part.own, { ms: talk.now() - turn.from, loud: turn.loud, isGuess: true })
      talk.current = turn
      talk.tongue = tongue
      if (!namesTheirs(its)) {
        const odds = await talk.oddsOf(its)
        if (turn.signal.aborted || odds === undefined || odds < 0) return undefined
      }
    }
    passed = undefined
    const one = await together(turn, [{ id: turn.id, heard: part.own, from: turn.from, verdict: true, isWhose: true, unsure: part.own.split(/\s+/), ...(turn.loud !== undefined && { loud: turn.loud }) }])
    if (!one || one === turn) return undefined
    turn.early?.drop()
    one.code.push(`the judge has all of it for the room, and it ends in ${part.isAsked ? 'a question to Chief' : 'an order to an agent of theirs'}: that part is heard by itself, and what it would send is asked first`)
    return Object.assign(one, { ended: turn.ended })
  }
  const run = async (said: Answering): Promise<void> => {
    const one = said.ahead?.length || said.off ? await together(said, said.ahead ?? []).catch((fault: unknown) => brokeDown(said, fault)) : said
    if (!one) { for (const release of said.release) release(); return }
    let turn: Answering = one
    const { step: first } = turn, its = talk.talking
    let { heard } = turn, end = (): void => {}
    turn.ended = new Promise((done) => { end = done })
    turn.early ??= talk.askEarly(turn)
    atWork++
    try {
      // Beside the judge, and not after it: it is there before anything is to go.
      const stands = talk.isOut() ? undefined : talk.putTo(turn)
      if (stands && talk.isToRead(turn, stands)) void talk.readingOf(turn, stands.q)
      if (wasSaidToChief(turn)) turn.isToChief = true
      // Their yes may come as one with the question before it: that was the first.
      if (talk.before && between?.before !== talk.before && !turn.isCall && mayAskSomething(turn.whole ?? heard)) between = { before: talk.before, by: turn, isSure: asksSomething(turn.whole ?? heard) }
      turn.verdict ??= await isForUs(turn)
      const alone = turn.verdict && turn.forRoom === undefined && !turn.isNamedHere ? undefined : await standsAlone(turn) ?? (turn.verdict ? undefined : await behindFront(turn))
      if (alone) {
        turn = alone
        heard = turn.heard
      }
      if (!turn.verdict) Object.assign(turn, { acting: false, maybe: false, isOurs: false, forRoom: 'somebody else in the room', mayBeCall: undefined, ...(turn.mayBeCall ? { isCall: true } : { isRooms: true }) })
      else {
        if (turn.forRoom === undefined) turn.verdict = true
        const own = orderBeside(turn.whole ?? heard, talk.reader.agents())
        if (own) {
          // Neither the tool nor its quotation of the whole turn may carry the other person's words.
          heard = own
          hears(turn, own)
        }
      }
      if (turn.forRoom && !turn.signal.aborted) tellsWhose(turn, 'another')
      // From far away, and no yes answers it: "What time is it?" of a loudspeaker had "Yes." to a read-back asked once more (2027-01-02).
      if (turn.keepsOpen && isQuestion(turn.whole ?? heard) && !asksWhether(turn.whole ?? heard)) { if (between?.by === turn) between = undefined }
      else if (turn.forRoom && asksSomething(turn.whole ?? heard)) askedAfter = talk.before
      // Another of them has answered that: no yes of the person's is to it. Before what cannot be taken back they are asked all the same.
      else if (isBetweenOthers(turn) && talk.before?.second === undefined) askedAfter = between = undefined
      // What they say after their touch is still to come.
      if (turn.forRoom && turn.isAfterTouch) isTouched = true
      // They tapped, and nobody took these words: they are asked, once. What waits is brought only where nothing at all was heard: a yes that was to this went to a question of an agent's (2027-01-02). What
      // another Chief says is no question to them, nor is what comes from far away: whoever tapped stands beside it. Their first words are still to come. A second tap is the end.
      if (turn.isFresh && (turn.isRooms || turn.isCall) && talk.talking && !talk.talking.isSent && !turn.signal.aborted) {
        turn.code.push(`${turn.forRoom}: they have said nothing yet`)
        const its = talk.talking
        if (!turn.isChiefs && !its.hasAskedWhose && !talk.isQuiet() && nearer(turn.loud, louds(turn.loud)) > FAR) {
          its.hasAskedWhose = true
          talk.tongue = turn.tongueWas ?? talk.tongue
          turn.isMeasure = false
          turn.vague = undefined
          await talk.finish(turn, SAID.forMe[talk.tongue], { heardBySession: true, forMe: turn.whole ?? turn.heard })
          its.isFresh = true
          return
        }
        its.isFresh = true
      }
      // Its clock speaks from then on: "Let me look." had been said to the room, while the model was still asked whose words those were.
      if (!turn.isRooms && !turn.signal.aborted) talk.watch(turn)
      if (turn.asked && talk.isAt(turn, turn.asked) === undefined) turn.isFar = true
      if (turn.verdict && !turn.codes) goesAnew(turn)
      const typed = turn.forRoom || turn.signal.aborted ? undefined : talk.typedFirst(turn)
      if (typed) await typed
      if (turn.signal.aborted) turn.code.push(WENT_ON)
      else if (turn.codes) await talk.finish(turn, turn.codes.text, turn.codes.stands)
      else if (turn.isFarStop) await asksFarStop(turn)
      else if (turn.fromFar) await talk.finish(turn, turn.fromFar.text, { heardBySession: true })
      else if (turn.asksCloser) await talk.finish(turn, turn.asksCloser, { ...standsOf(turn.stands), ...(turn.second && { second: turn.second }), ...(turn.asked && { asks: turn.asked.id }), heardBySession: true })
      else if (turn.isHalf && !turn.forRoom && !(turn.asked && breaksOff(turn.heard) !== undefined) && await asksRest(turn)) { /* they are asked for the rest, or listened to */ }
      else if (!await asksNear(turn) && !await readByCode(turn)) {
        if (talk.isOut()) await talk.toldOut(turn)
        else if (await talk.toStanding(turn)) { /* it is answered, and no model is asked for an answer */ }
        else if (turn.early?.fits()) {
          if (turn.isSincePause) saysReady('stood', turn.heard, turn.heard)
          await turn.early.stand()
        }
        else {
          if (turn.isSincePause) saysReady('dropped', turn.heard, turn.heard)
          turn.early?.drop()
          await talk.byModel(turn)
        }
      }
      // Whatever way it went, they hear that it is quiet.
      turn.hush ??= turn.isHushTold ? undefined : turn.quietAfter ?? turn.quietElse
      if (turn.hush !== undefined && !turn.isHushTold && !turn.signal.aborted) {
        turn.spoken = false
        await talk.finish(turn, '')
      }
      await leavesNobody(turn, its)
    } catch (error) {
      await failed(turn, error).then(() => leavesNobody(turn, its)).catch((fault: unknown) => brokeDown(turn, fault))
    } finally {
      await turn.saying
      seesThem(turn)
      turn.early?.drop()
      // Never asked, as they went on or nothing was answered: that is with what never got there. Of all of them at once, and not over what they were asked instead.
      if (turn.also) {
        for (const one of turn.also.again) talk.loses(`unsent:${turn.id}:${one.agent}`, one, turn.since, { isAsked: true })
        talk.opening.changed()
      }
      if (turn.step !== first) {
        const text = aloud(turn.runs.at(-1)?.out ?? '').said || 'nothing that is to be heard'
        talk.trace({ id: turn.step, title: turn.signal.aborted ? `Cut off while answering: ${heard}` : `Answered: ${text}`, ms: talk.now() - turn.since, runs: turn.runs, ...(turn.code.length && { code: turn.code }) })
      }
      if (!turn.signal.aborted) counts(turn)
      // They heard the first of it: the next turn knows.
      const partly = !turn.spoken && turn.clip && !turn.isWithNext ? talk.exchange(turn, turn.clip.text) : undefined, isGoing = !!turn.underway, isUntold = !turn.spoken
      if (partly && !isGoing) talk.keep(partly, true)
      // Cut off while it was on its way: the next turn knows what became of it, as soon as that is known. "I'm passing that on." alone was remembered,
      // and the sending never: "Don't." a second later heard "Noted.", and the agent had it.
      if (partly && isGoing) talk.past = [...talk.past, partly]
      void Promise.allSettled(turn.done.values()).then(() => {
        if (partly) { if (isGoing) talk.keep(Object.assign(partly, talk.exchange(turn, partly.said)), true) }
        else if (!turn.spoken && turn.done.size && turn.sent.length) talk.keep(talk.exchange(turn, talk.feelings.words(talk.outcome(turn))), false)
        if (turn.done.size) talk.took(turn.sent, turn.since)
        // Cut off by the quiet, asked for in it or by the light, or the talk is over: nobody told them. After what is written of it, which says that they were just asked.
        if (isUntold && (turn.isLeftGoing || turn.hush !== undefined || talk.isQuiet() || !talk.talking || talk.talking !== its)) talk.keepsMissed(turn)
      }).finally(end)
      if (talk.current === turn) talk.current = undefined
      for (const release of turn.release) release()
      talk.turnOver()
      talk.sendsLost()
      talk.tellsOwed()
      // What it sends is on its way no more.
      void Promise.allSettled(turn.done.values()).then(() => { atWork--; shortens() }).catch((error) => talk.log(`talk: no shorter conversation was made: ${errorKind(error)}`))
    }
  }

  /** While it is quiet their words are asked first whether that is over with them: from then on this turn is one like any. */
  const speaksUp = async (turn: Answering): Promise<void> => {
    const heard = turn.whole ?? turn.heard
    if (!turn.isOnQuiet || turn.isHalf || turn.isCall || turn.signal.aborted || quietWish(heard, talk.now()) !== undefined) return
    const wish = talk.past.findLast((one) => one.hush)?.heard
    if (!(endsQuiet(heard) && !turn.isFarVoice) && !await talk.isQuietOver?.({ ...(wish && { wish }), heard }, turn.signal).catch(() => false) || turn.signal.aborted) return
    turn.code.push('they take the quiet back: it is over')
    turn.speaksUp = turn.isMine = true
    delete turn.isOnQuiet
    // What the model had begun to write it wrote as one that is quiet.
    turn.early?.drop()
    turn.early = undefined
  }
  /** One they touched on the list: that one, though they had put it off. */
  const touched = async (id: string): Promise<void> => {
    const d = talk.decisions.get(id)
    talkBegins('person', 'they tapped one on the list')
    const from = talk.trace({ kind: 'touch', title: d ? `Tapped on the list: ${d.topic ?? d.question}` : 'Tapped one on the list that is not there any more', ...(d && { decision: d.id }) })
    if (d && isBreach(d)) {
      const text = reportQuestion(talk.nameOf(d.agent), talk.tongue)
      const stands: Stands = { tells: true, replyTo: d.id }
      talk.table = undefined
      if (await talk.speak({ ...stands, text, from: [from], decision: d.id }) !== undefined) {
        talk.keep({ t: iso(talk.now()), heard: '', said: text, stands, told: [`deadline:${d.id}`] }, false)
      }
      return
    }
    await talk.bring(d && isOpen(d) ? [d] : [], SAID.settled[talk.tongue], { from, isTapped: true })
  }
  /** They tapped, and nothing at all was heard: what waits first is brought, if anything does. */
  const lead = async (): Promise<boolean> => {
    await talk.findTongue()
    const open = talk.decisions.open(), intro = talk.intro()
    // They set it quiet: what waits is on the screen, and said only where they ask for it.
    if ((!open.length && !intro && !talk.hasTooks()) || talk.isQuiet()) return false
    // Once: each sentence from the next desk had the same question put to them again (2026-12-30). What they say now is to that, or to somebody else.
    if (talk.talking) talk.talking.isFresh = false
    await talk.bring(intro ? [] : open, intro ?? '', { from: talk.trace({ kind: 'touch', title: `They began, and said nothing: ${intro ? 'who has never spoken with Chief hears who it is' : 'the first that waits is brought'}` }), ...(intro && { began: talk.toldFirst('who') }) })
    return true
  }

  /** What they asked last, where words come now that they had said before it ([ms] ago): with two recordings in a row those of the second may be there first,
   *  and what it had asked was lost with the first word of the other. What stood before them then stands again. */
  /** Of one that was cut off as it went nothing is written down yet. */
  const orderOf: Talking['orderOf'] = (turn) => {
    const last = talk.past.findLast(({ sent }) => sent?.length), still = turn ?? (talk.stillSending && !(last && Date.parse(last.t) >= talk.stillSending.since) ? talk.stillSending : undefined)
    return still ? `${still.whole ?? still.heard} ${still.asked?.question ?? ''}` : [last?.heard, ...last?.sent?.map(({ went }) => went) ?? []].join(' ')
  }
  /** What became of the answer that was begun at their pause, as the last words came: in numbers alone. None other and dropped: something else had changed by then. */
  const saysReady = (how: 'stood' | 'dropped', heard: string, known: string): void => {
    const { words, others, isLastAlone } = othersIn(heard, known)
    talk.log(`talk: begun at their pause · ${how} words=${words} other=${others}${isLastAlone ? ' the last' : ''}`)
  }
  /** The last recording that was told, as it was made out then. */
  let answered: { id: string; heard: string } | undefined
  /** Behind an order, in the same breath: they do not want it after all. */
  const isOff: Talking['isOff'] = (words, order) => isNo(words) || wantsNone(words) || onlyStops(words) || needless(words, order) || (turnsRound(words) && mayLeave(words))
  /** One recording has one answer, whatever it is made out as later. Undefined where all is done with it: it brings nothing more, or what went is put
   *  right. What did not go is as if it had never been said. */
  const anew = (its: Extract<ChiefLine, { heard: unknown }>['heard']): typeof its | undefined => {
    const text = withoutMachines(redact(its.text.trim())), left = withoutChiefs(text, room.hasChief()), heard = left === '' ? '' : bareWords(left || text, afterWhat()), was = answered
    answered = { id: its.id, heard }
    if (!was?.heard || was.id !== its.id) return its
    const first = newest?.turn.id === its.id ? newest.turn : undefined
    if (bringsNothing(heard, was.heard)) {
      answered = was
      spoke()?.()
      heardStep({ title: `They said: ${heard}`, in: heard, code: ['the same recording as before, which was answered, and it brings nothing more: nothing is done'] }, its.ms)
      if (!talk.current) go(talk.listenOn(undefined, its.id))
      return undefined
    }
    talk.short = undefined
    if (!first) return its
    if (!hasGone(first)) {
      if (first.isSincePause) saysReady('dropped', heard, first.whole ?? first.heard)
      first.isWithNext = true
      cut()
      forgetTurn(first)
      ;[talk.before, talk.table] = [newest!.before, newest!.table]
      return its
    }
    const rest = moreIn(heard, was.heard), isBack = rest !== undefined && isOff(rest, talk.orderOf(first))
    if (rest && !isBack && (isYesOrNo(rest) || (!turnsRound(rest) && (isOrder(rest) || (isQuestion(rest) && !limitsIt(rest)) || isForChief(rest))))) return { ...its, text: rest }
    cut()
    const turn = turnOf(its.id, rest ?? heard, { ms: its.ms, unsure: its.unsure, loud: its.loud, ...(rest && { whole: heard }) })
    Object.assign(turn, { corrects: { first, ...(rest && { rest, ...(isBack && { isOff: true as const }) }) }, verdict: true, isMine: true })
    go(run(turn))
    return undefined
  }
  const forgetTurn = (turn: Answering): void => {
    const its = iso(turn.since)
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.filter((one) => one.t !== its || one.heard === '')) as [Exchange[], Exchange[]]
  }
  const overtaken = (heard: string, ms: number | undefined): Answering | undefined => {
    const { turn, before, table, isHeard } = newest ?? {}
    if (!turn || ms === undefined || turn.isGuess || isHeard || talk.now() - ms >= turn.from - EARLIER_MS || isSame(heard, turn.whole ?? turn.heard) || turn.sent.length || turn.goes || !isQuestion(turn.whole ?? turn.heard)) return undefined
    if (talk.current !== turn && talk.now() - turn.since > OVERTAKEN_MS) return undefined
    forgetTurn(turn)
    ;[talk.before, talk.table] = [before, table]
    return turn
  }
  /** [heard] as one with what they had begun, where it belongs to that. What stands by itself does not: "tell Docs to", "tell Shop to stop" was an order for Docs. No list of words
   *  tells which is half: "bảo Docs đếm bốn con" had got no answer. */
  const joined = (heard: string, said: string, at: number, isAnother = false): { cutOff: Talking['short']; whole: string; all: string } => {
    const isWhole = (talk.short !== undefined && ((stopsThat(heard) && !/(?:^| )to$|^(?:tell|ask|bảo|nhắn|kêu|nhờ|nói với) \S+$/u.test(plain(talk.short.text))) || (isWait(heard) && !/(?:^| )to$/u.test(plain(talk.short.text))))) || isYesOrNo(heard) || isOrder(heard) || isQuestion(heard) || isForChief(heard) || shortOf(heard) === 'nothing' || isRooms(heard) || isAnother
      // "Yes, but", and then "okay, and": they begin their answer anew.
      || breaksOff(heard) !== undefined
      // "The short title, how did that one go. Yes, use it."
      || (talk.short?.isAloud === true && talk.onTable() !== undefined && isAnswer(talk.onTable()!, heard))
    const cutOff = isWhole ? undefined : begunHere(at)
    return { cutOff, whole: cutOff ? withRest(cutOff.text, bareWords(said, 'half')) : heard, all: cutOff ? withRest(cutOff.said, said) : said }
  }
  /** They were told what is through, the microphone is open, and an order of theirs has not gone yet: "Thanks." had called it off without a word. It goes with what they say next. */
  const orderLeft = (turn = talk.current): string | undefined => (!turn || turn.isGuess || turn.spoken || turn.signal.aborted || turn.hush !== undefined || !talk.isClosed(turn) ? undefined : talk.ordersLeft(turn))
  /** What is being thought about as they go on, where nothing was heard beside "One moment." and nothing goes: "Yes.", and a second later "How many orders came in?". That yes was with
   *  nobody any more (chiefTalk.e2e.ts, 2026-12-31). Not where [next] is the same recording, made out whole, or the same words once more: that takes its place. */
  const unanswered = (next: string, ms = 0): Ahead[] => {
    const turn = talk.current, left = turn && (turn.goes || turn.sent.length || turn.did) && !takesBack(next, talk.orderOf(turn)) && !isSame(next, turn.whole ?? turn.heard) ? orderLeft(turn) : undefined
    if (turn && left) return [{ id: turn.id, heard: left, from: turn.from, verdict: true, ...(turn.unsure && { unsure: turn.unsure }) }]
    if (!turn || turn.isGuess || turn.spoken || (turn.clip?.hasSound && turn.clip.text !== turn.held) || turn.asking || turn.sent.length || turn.goes || turn.isRooms || turn.isCall || turn.isHalf || turn.hush !== undefined
      || talk.now() - ms < turn.from + EARLIER_MS || isWordForWord(next, turn.whole ?? turn.heard) || isSame(next, turn.whole ?? turn.heard)) return []
    const { id, heard, whole, unsure, loud, from, isWhose, isFresh, behindOwn, isAfterTouch, isByName, verdict, off } = turn, isPending = off !== undefined && verdict === undefined
    // Once that is done the orders that they called off stand in `whole`, and what is left of it all in `heard`.
    return [...turn.ahead ?? [], { id, heard, from, isFresh, behindOwn, isAfterTouch, ...(whole && (!off || isPending) && { whole }), ...(isPending && { off }), ...(unsure && { unsure }), ...(loud !== undefined && { loud }), ...(isWhose && { isWhose }), ...(isByName && { isByName }), ...(verdict !== undefined && { verdict }) }]
  }
  /** What had not gone as they tapped to speak: they may call it off now. */
  let tapped: { was: Answering; waiting: Unsent[] } | undefined
  const namesOf = (agents: string[]): string[] => agents.map(talk.nameOf)
  /** Whom the orders in [words] were for, the first of them first; none where two of them stand in one sentence. */
  const inTurn = (words: string): string[] => {
    const each = sentences(words).map((one) => toldTo(one, talk.reader.agents()))
    return each.some((all) => all.length > 1) ? [] : [...new Set(each.flat())]
  }
  /** Whom [words] name. */
  const whomNamed = (words: string): string[] => mentioned(talk.reader.agents(), words).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
  /** Whom they want something of in [words]: "How is Site doing?" gives Site nothing. */
  const whomWanted = (words: string): string[] => sentences(words).flatMap((one) => (isQuestion(one) && !isOrder(one) ? [] : whomNamed(one)))
  /** [all], as a yes sends them: their own words are heard anew then, and judged as any order. */
  const stillToSend = (was: Answering, all: Unsent[]): Again[] => all.flatMap(({ agent, message, words: own }) => {
    // It had another order of the same breath: this one goes by its own words.
    const words = talk.wordsFor(was, [agent]) || own
    return words ? [{ agent, text: message ?? words, words, notTo: talk.gotOf(was).filter((id) => id !== agent), ...(was.unsure && { unsure: was.unsure }) }] : []
  })
  /** They called off what had not gone: code stops it, and what else they said goes on. A model was to stop it before, and sent it all the same (2026-12-31). */
  const withoutIt = (turn: Answering, { was, waiting, agents: off, isBare, rest }: NonNullable<Answering['off']>): Answering => {
    // It is to their own words, and no answer to what Chief had asked before those.
    // What they called off stands before nothing that they say next.
    turn.ahead = undefined
    Object.assign(turn, { asked: undefined, stands: onlyCameFor(turn.stands), before: '', earlier: undefined, ...(!was.goes && { whole: `${was.whole ?? was.heard} ${turn.whole ?? turn.heard}` }) })
    // Said as they tapped: they hear now what goes and what does not.
    if (talk.talking) delete talk.talking.canceled
    if (!off.length) {
      const again = stillToSend(was, waiting)
      turn.code.push('they call something off that had not gone, and code can\'t tell which: none goes, and they are asked')
      // What they said beside it is answered, and they are asked right behind that.
      if (again.length && rest) {
        // The order is written down with it, and nothing of it is heard again.
        const saidAs = turn.whole ?? turn.heard
        hears(turn, rest)
        Object.assign(turn, { saidAs, also: { text: notYetSaid(namesOf(again.map(({ agent }) => agent)), talk.tongue, true), again }, notTo: [...waiting.map(({ agent }) => agent), ...talk.gotOf(was)].filter((id) => !whomWanted(rest).includes(id)) })
        return turn
      }
      turn.codes = again.length ? { text: notYetSaid(namesOf(again.map(({ agent }) => agent)), talk.tongue, true), stands: { again } } : { text: unsentSaid(was.goes === true, talk.tongue) }
      return turn
    }
    const left = waiting.map(({ agent }) => agent).filter((id) => !off.includes(id)), has = was.sent.filter(({ ok }) => ok).map(({ agent }) => agent), words = left.length ? talk.wordsFor(was, left) : ''
    turn.code.push(`they call off what had not gone to ${namesOf(off).join(', ')}: code stops it`)
    const said = [calledOffSaid(namesOf(off), talk.tongue), isBare && has.length ? sendingSaid('gone', namesOf(has), talk.tongue) : '', left.length && !words ? unsentSaid(true, talk.tongue) : ''].filter(Boolean).join(' '), next = [words, rest].filter(Boolean).join(' ')
    if (!next) { turn.codes = { text: said }; return turn }
    if (talk.talking) talk.talking.canceled = said
    // What they said before is written down with what went of it.
    if (was.goes) turn.saidAs = turn.whole ?? turn.heard
    const whole = was.goes ? [words, turn.whole ?? turn.heard].filter(Boolean).join(' ') : turn.whole
    hears(turn, next)
    // What they want of one of them now is an order of its own: "tell them to plant tulips instead" is for whom they have just named.
    const isOfThem = POINTS_BACK.test(plain(rest)) && !whomNamed(rest).length && !isQuestion(rest)
    Object.assign(turn, { whole, ...(words && was.unsure && { unsure: was.unsure }), notTo: [...isOfThem ? [] : off, ...talk.gotOf(was)].filter((id) => !whomWanted(rest).includes(id)) })
    return turn
  }
  /** Asked whether an order that never went is to go, or which of several: their own words are heard anew for those they want. */
  const goesAnew = (turn: Answering): void => {
    const all = turn.stands.again?.filter(({ words }) => words !== undefined) ?? []
    // A yes that may have been heard wrong is asked for again (byCode.ts).
    if (!all.length || isShaky(turn.heard, turn.unsure)) return
    const { heard } = turn, its = all.map(({ agent, words }) => ({ agent, words: words! })), ids = its.map(({ agent }) => agent), off = callsOff(heard, its, ids, talk.reader.agents())?.agents ?? []
    const isWhich = ids.length > 1 && (['en', 'vi'] as const).some((tongue) => turn.before.endsWith(questionsIn(notYetSaid(namesOf(ids), tongue, true)))), behind = afterYes(heard).replace(/^(?:(?:and|then|và|rồi)\s+)+/iu, ''), more = heard.endsWith(behind) && behind !== heard && (isOrder(behind) || isQuestion(behind)) ? behind : ''
    const said = more ? heard.slice(0, heard.length - more.length).replace(/[\s,]+(?:and|then|và|rồi)\s+$/iu, '') : heard, isAYes = isYes(said) && isYesOrNo(said)
    if (isNo(heard) || isNoRetry(heard)) return
    if (off.length === ids.length || NONE_OF.test(plain(heard))) { turn.codes = { text: SAID.unsaid[talk.tongue] }; return }
    // They had called one of them off: a yes says of none that it goes.
    if (isWhich && isAYes) { turn.codes = { text: notYetSaid(namesOf(ids), talk.tongue, true), stands: { again: all } }; return }
    const at = placeIn(plain(heard), ids.length), known = new Set(ids.flatMap((id) => content(talk.nameOf(id)))), named = whomNamed(heard).filter((id) => ids.includes(id))
    const picked = off.length ? ids.filter((id) => !off.includes(id)) : at !== undefined && ids[at] !== undefined ? [ids[at]!] : named.length && !isQuestion(heard) && content(heard).every((word) => PICKS.has(word) || known.has(word) || whomNamed(word).length > 0) ? named : isAYes || isRetry(heard) || BOTH.test(plain(heard)) ? ids : []
    if (!picked.length) return
    const goes = all.filter(({ agent }) => picked.includes(agent)), words = [...new Set(goes.map((one) => one.words!))].join(' '), unsure = goes.flatMap((one) => one.unsure ?? [])
    Object.assign(turn, { asked: undefined, stands: onlyCameFor(turn.stands), before: '', earlier: undefined })
    hears(turn, [words, more].filter(Boolean).join(' '))
    Object.assign(turn, { whole: `${words} ${heard}`, unsure: unsure.length ? unsure : undefined, notTo: [...new Set([...all.flatMap(({ notTo = [] }) => notTo), ...ids])].filter((id) => !picked.includes(id) && !whomWanted(more).includes(id)) })
    if (goes.every((one) => talk.past.some((line) => line.heard.includes(one.words!)))) turn.saidAs = heard
    turn.code.push(`they want what had not gone sent to ${namesOf(picked).join(', ')}: their own words are heard anew`)
  }
  /** It takes back what they said before it, and is nothing beside that: "Tell Docs to wait." "No, leave it." */
  const takesBack = (heard: string, order = ''): boolean => isNo(heard) || beginsNo(heard) || halts(heard) || onlyStops(heard) || needless(heard, order) || letsItBe(heard) || wantsQuiet(heard)
  /** [turn] with what they had said before it: each is theirs or somebody else's by itself, and what is theirs is one turn, in the order they said it. Undefined
   *  where they went on meanwhile. */
  const together = async (turn: Answering, ahead: Ahead[]): Promise<Answering | undefined> => {
    const { tongue } = talk
    turn.verdict ??= await isForUs(turn)
    if (turn.signal.aborted) return undefined
    const isTheirs = turn.verdict && turn.forRoom === undefined && !turn.isCall
    if (turn.off && isTheirs) return withoutIt(turn, turn.off)
    let called: Answering | undefined
    const isBack = isTheirs && takesBack(turn.heard, ahead.map((one) => one.whole ?? one.heard).join(' ')), kept: Ahead[] = []
    if (isBack) {
      turn.code.push('they take back what they had said right before it: that is with nobody')
      // It is to their own words, and no answer to what Chief had asked before those.
      if (ahead.some(({ heard }) => isOrder(heard))) Object.assign(turn, { asked: undefined, stands: onlyCameFor(turn.stands), before: '', earlier: undefined })
      return turn
    }
    for (const one of ahead) {
      let is = one.verdict
      if (is === undefined) {
        const its = turnOf(one.id, one.heard, { ms: talk.now() - one.from, unsure: one.unsure, loud: one.loud, whole: one.whole, isGuess: true })
        Object.assign(its, { isFresh: one.isFresh, behindOwn: one.behindOwn, isAfterTouch: one.isAfterTouch })
        talk.current = turn
        is = await isForUs(its) && its.forRoom === undefined && !its.isCall
        if (turn.signal.aborted) return undefined
        if (is) Object.assign(one, { verdict: true, ...(its.unsure && { unsure: its.unsure }), ...(its.isWhose && { isWhose: true }) })
        if (is && one.off) {
          // The orders that stand before it are those: only what it leaves of them is heard with the rest.
          called = withoutIt(its, one.off)
          kept.length = 0
          Object.assign(one, { heard: its.heard, whole: undefined })
          if (its.codes?.stands?.again) its.also = { text: its.codes.text, again: its.codes.stands.again }
          else if (its.codes && talk.talking) talk.talking.canceled = its.codes.text
          is = !its.codes
        }
      }
      if (is) kept.push(one)
    }
    talk.tongue = tongue
    if (called) Object.assign(turn, { also: called.also, notTo: called.notTo?.filter((id) => !whomWanted(turn.heard).includes(id)) })
    if (!kept.length) return turn
    // "How many checks?", and "yes" while that is looked up: no answer to their own question, so it is to what Chief had asked, as it is by itself. With the question before it
    // the yes was the model's to find, and code let it send nothing (2026-12-31).
    if (isTheirs && kept.every((one) => isQuestion(one.whole ?? one.heard)) && !turn.unsure?.length && talk.answersBehind(turn.heard, turn.asked)) {
      turn.rest = kept.map((one) => one.whole ?? one.heard).join(' ')
      turn.code.push('they answer what Chief had asked, behind a question that had no answer yet: that comes next')
      return turn
    }
    const { id, heard, whole, unsure, loud, from, isWhose } = turn, all: Ahead[] = isTheirs ? [...kept, { id, heard, from, ...(whole && { whole }), ...(unsure && { unsure }), ...(loud !== undefined && { loud }), ...(isWhose && { isWhose }), ...(turn.isByName && { isByName: true as const }) }] : kept
    const join = (some: Ahead[]): string => some.map((one, i) => { const words = one.whole ?? one.heard; return i < some.length - 1 && !/[.!?…]$/u.test(words) ? `${words}.` : words }).join(' ')
    const [first, ...more] = all as [Ahead, ...Ahead[]], doubted = all.flatMap((one) => one.unsure ?? []), rest = join(more), louds = all.flatMap((one) => one.loud ?? [])
    const isApart = more.length > 0 && !doubted.length && (isQuestion(rest) || isOrder(rest)) && talk.apart(first.heard, rest, talk.onTable()), both = join(all), words = isApart ? first.heard : bareWords(both, afterWhat())
    const one = turnOf(isTheirs ? id : first.id, words, { ms: talk.now() - first.from, unsure: doubted, loud: louds.length ? Math.max(...louds) : undefined, whole: words === both ? undefined : both })
    if (isApart) one.rest = rest
    if (all.some((its) => its.isWhose)) one.isWhose = true
    // The yes in it was said with its agent's name, which is out of the words since (byName.ts).
    if (all.some((its) => its.isByName)) one.isByName = true
    one.verdict = one.isMine = true
    Object.assign(one, { also: turn.also, notTo: turn.off ? talk.gotOf(turn.off.was) : turn.notTo })
    one.release.push(...turn.release)
    one.code.push(isTheirs ? 'they went on before that had an answer: all of it is heard, in the order they said it' : `"${heard}" was somebody else's: what they had said before it is answered`)
    return one
  }
  const hasGone = (turn: Answering): boolean => turn.goes === true && (!!turn.underway || turn.sent.some(({ ok, unknown }) => ok || unknown))
  /** Something of it goes, or went, and Chief has not said what became of that. */
  const gives = (turn: Answering): boolean => !turn.spoken && hasGone(turn)
  /** The question of Chief's own that has its answer by now. One of an agent's is held by itself (Decisions.isAnswering). */
  const given = (): string | undefined => {
    const { current, before } = talk
    return current && gives(current) && (!current.asked || putsOwn(before)) ? before?.step : talk.given
  }
  const leavesGoing = (): void => { if (talk.current?.goes && talk.isClosed(talk.current)) talk.current.isLeftGoing = true }
  const cut = (): void => {
    // They wanted quiet in what is cut off here: that holds, and the next that is said says so.
    if (talk.current?.hush !== undefined && !talk.current.spoken) talk.hushed = { until: talk.current.hush }
    talk.drop()
    if (talk.current && !gives(talk.current) && isQuestion(talk.current.whole ?? talk.current.heard)) talk.askedLately = talk.current.from
    talk.current?.early?.drop()
    if (talk.current && gives(talk.current)) {
      talk.stillSending = talk.current
      talk.given = given()
    }
    talk.current?.abort.abort()
    talk.current = undefined
  }
  const go = (doing: Promise<unknown>): void => {
    void doing.catch(async (error) => {
      talk.log(`talk: something of Chief's own failed: ${errorKind(error)}`)
      talk.trace({ kind: 'fault', title: 'Something of Chief\'s own broke in this turn', code: [`${errorKind(error)}${placeOf(error) && ` at ${placeOf(error)}`}`, 'nothing is said, and the light stops thinking'] })
      await talk.listenOn(true).catch(() => { /* no Pro */ })
    })
  }
  const heardNothing = (): void => {
    if (talk.listening) talk.trace({ id: talk.listening.step, title: 'Heard nothing', ms: Date.now() - talk.listening.at })
    talk.listening = undefined
  }
  /** Their words, in the step that listened to them where there is one. */
  const heardStep = (step: { title: string; in: string; from?: string[]; decision?: string; code?: string[] }, ms?: number): string => {
    const heard = talk.listening
    talk.listening = undefined
    if (!heard) return talk.trace({ kind: 'heard', ...step, ...(ms !== undefined && { ms, spent: [{ what: 'Their words made out', ms }] }) })
    const all = Date.now() - heard.at, made = Math.min(ms ?? 0, all)
    return talk.trace({ id: heard.step, ...step, ms: all, spent: [{ what: 'They spoke', ms: all - made }, { what: 'Their words made out', ms: made }] })
  }

  Object.assign(talk, openMakes(talk), openStandsOn(talk), openAnswers(talk), openSays(talk), openAsksBack(talk), openByList(talk), openByCode(talk), openStanding(talk), openByModel(talk), openEarly(talk), openLost(talk), openOwed(talk), openSelf(talk), openTooks(talk), openStretches(talk), { isOff, raise, nameOf, whoHas, hasHeard, stayOn, iso, isNews, namesIn, looksLike, unfinished, turnOf, isSaid, run, tellAnew, go, orderOf })
  talk.trace = Object.assign((step: Parameters<Trace>[0]) => talk.write({ ...(talk.talking && step.kind !== 'conversation' && { talk: talk.talking.step }), ...step }), { words: talk.write.words })
  talk.brief = openBrief({ reader: talk.reader, decisions: talk.decisions, notes: talk.notes, log: talk.log, now: talk.now })
  talk.reports = openReports({
    reader: talk.reader, waits: () => talk.decisions.open().filter((d) => !isIdea(d)),
    ...(talk.report && { reason: talk.report }), ...(talk.opensNothing && { opensNothing: talk.opensNothing }), log: talk.log, now: talk.now, trace: talk.trace,
    changed: () => { talk.heardAlready(); talk.opening.changed(); talk.tellsOwed() },
  })
  talk.begun = { raised: new Map(), at: 0, times: 0, until: 0, noAt: 0, hush: 0, shutAt: 0 }
  talk.voice = openVoice({ devices: talk.devices, trace: talk.trace, feelings: talk.feelings })

  talk.readOn()
  talk.knowsApps()
  void readAsks()
  readTheirs()
  // Harness started again in between: that broke it as well.
  if (talk.before) talk.breaks()
  talk.unheard = talk.past.slice(-EXCHANGES)
  const isAnIdea = (id: string): boolean => { const d = talk.decisions.get(id); return d !== undefined && isIdea(d) }
  const isLeave = (id: string): boolean => talk.decisions.get(id)?.isAtKeyboard === true
  /** What leave to run a command [ids] ask, a sentence for each computer and one for other apps, and nothing asked. */
  const leavesSaid = (ids: string[]): string => {
    const where = new Map<string, { who: string[]; machine?: string; app?: string }>()
    for (const id of ids) {
      const d = talk.decisions.get(id)!, agent = talk.reader.agent(d.agent), app = agent?.app, machine = agent && app === undefined ? yourComputer(agent, talk.reader.agents()) : undefined
      const at = `${app ?? ''}\n${machine ?? ''}`
      where.set(at, { who: [...where.get(at)?.who ?? [], nameOf(d.agent)], machine, app })
    }
    return leaveSaid([...where.values()], talk.tongue)
  }
  /** Part 13a: the agent that asks it does nothing until it is answered: its turn is over and nothing of it runs beside. Not known:
   *  it stands still. Of one that works on Chief begins nothing by itself. */
  const isStill = async (id: string): Promise<number> => {
    const d = talk.decisions.get(id)
    if (!d || isIdea(d)) return 1
    let count = 0
    for (const agent of new Set([d, ...d.also ?? []].map((side) => side.agent))) {
      if (talk.reader.agent(agent)?.state === 'working') continue
      if ((await talk.reader.runs(agent).catch(() => null) ?? 0) > 0) continue
      count++
    }
    return count
  }
  const deadline = (id: string): number | undefined => {
    const d = talk.decisions.get(id)
    if (!d?.due || isIdea(d) || d.isAtKeyboard) return undefined
    const end = Date.parse(d.due)
    return Number.isFinite(end) ? end : undefined
  }
  /** Whether their desk is empty, and when they last did something Chief sees, for a break in what they do. */
  const hereNow = (): { isGone: boolean; didAt: number } => {
    const { there, lastWord, deskAt } = talk.reader.presence()
    return { isGone: deskAt !== undefined && !there, didAt: Date.parse(lastWord) || 0 }
  }
  /** Part 5: the agent they are talking with: the one they wrote to last, while they have been here since. Another prompt, going
   *  away, a talk with Chief or its closing is leaving it. What Chief typed for them is their word to Chief, not to the agent. */
  const talkingWith = (): string | undefined => {
    const { there, since } = talk.reader.presence()
    if (!there || talk.isLocked) return undefined
    const last = talk.reader.agents().reduce<ChiefAgent | undefined>((one, other) => Date.parse(other.personAt) > (one ? Date.parse(one.personAt) : 0) ? other : one, undefined)
    const wrote = last ? Date.parse(last.personAt) : 0, talked = talk.past.at(-1)
    if (!last || last.state === 'gone' || wrote < Date.parse(since) || (talked && Date.parse(talked.t) >= wrote)) return undefined
    return sentByChief(talk.past, last.id, wrote) ? undefined : last.id
  }
  /** Until when [id] is of the agent they are talking with. In another app nobody sees whether they still look at it: what it asks there is
   *  theirs alone for two minutes, and then they are told where it is. They had gone to a browser, and it waited in silence for good (2027-01-01). */
  const withUntil = (id: string): number => {
    const agent = talkingWith()
    if (agent === undefined) return 0
    const d = talk.decisions.get(id)
    if (!(d ? [d, ...d.also ?? []].some((side) => side.agent === agent) : talk.reports.rows().some((one) => one.id === id && one.agent === agent))) return 0
    return d && !isIdea(d) && talk.reader.agent(agent)?.app !== undefined ? Date.parse(d.t) + WITH_APP_MS : Infinity
  }
  talk.late = openLate(talk)
  const isLate = (id: string): boolean => id.startsWith('deadline:')
  const reminder = (id: string): number | undefined => {
    const d = talk.decisions.get(id)
    if (d?.brought !== 'them' || !d.until || d.how) return undefined
    const time = Date.parse(d.until)
    return Number.isFinite(time) ? time : undefined
  }
  talk.opening = openOpening({
    deadline, reminder, isSet: (id) => talk.decisions.get(id)?.isSet === true,
    isWarning: (id) => {
      if (isLate(id)) return talk.late.breach(id)
      const d = talk.decisions.get(id)
      return !!d?.warning
    },
    waits: () => {
      talk.late.check()
      const own = talk.own(), first = [...talk.late.questions(), ...talk.lostRows()], then = [...talk.owedNow().map(({ id, agent }) => ({ id, topic: nameOf(agent), agent: nameOf(agent) })), ...talk.waits().filter(({ id }) => !talk.isGoingAgain(id)), ...(talk.waits().length ? [] : talk.ideaRows())]
      const isOwn = own !== undefined && !(own.isLast && [...first, ...then].some(({ id }) => !talk.begun.raised.has(id)))
      return [...first, ...(isOwn ? [{ id: own.id, topic: '', agent: '' }] : []), ...then]
    },
    now: talk.now, isIdea: isAnIdea, isStill, withUntil, toldOf: talk.toldOf, isNews: (id) => isLate(id) || isAnIdea(id) || isLeave(id) || id === talk.own()?.id || talk.reports.rows().some((one) => one.id === id) || talk.owedNow().some((one) => one.id === id), isLeave, isOwed: (id) => talk.owedNow().some((one) => one.id === id), isFirst: (id) => [FIRST, HELLO, REST, SETUP].includes(id) || isWaited(id) || (isLate(id) && talk.late.breach(id)), isBack: (id) => talk.decisions.get(id)?.brought === 'them', isUrgent: (id) => { if (isLate(id) || id === talk.own()?.id) return true; const d = talk.decisions.get(id); return talk.lost.has(id) || (d !== undefined && talk.isUrgent(d)) },
    around: () => ({ pro: talk.pro?.pro === true, quiet: talk.isQuiet(), locked: talk.isLocked, there: isNear(talk.reader.presence(), talk.now()), ...hereNow(), isTalking: talk.talking !== undefined || talk.speaking !== undefined || talk.current !== undefined, onLive: talk.onLive(),
      // They heard the introduction and are waiting for the count.
      endedAt: talk.isFaded && talk.owesRest() ? 0 : talk.endedAt, notYet: talk.notYet() }),
    begun: () => talk.begun,
    moment: talk.moment,
    isMicHeld,
    async begin(every, back, things, isMicFree) {
      const { didAt } = hereNow(), moment = talk.moment.numbers(didAt), suits = [talk.moment.told(things, didAt)]
      // Where they were before Chief speaks up: a line of the talk keeps where their words are (part 13 e2).
      const was = wasNow(talk.reader, talk.past, talk.now()).catch((error: unknown) => { talk.log(`talk: where they were could not be read: ${errorKind(error)}`); return undefined })
      const brokeIn = async (): Promise<{ was?: Was }> => { const it = await was; return it ? { was: it } : {} }
      // An idea of Chief's own comes by itself, and after all else: what an agent waits for is not told of in one breath with it.
      const ideas = every.filter(isAnIdea), all = ideas.length < every.length ? every.filter((id) => !isAnIdea(id)) : ideas.slice(0, 1)
      // What it has to say of itself comes first, by itself.
      await talk.findTongue()
      // A question can be answered or run out of time while the language is being found.
      const waiting = new Set(talk.decisions.open().map((d) => d.id))
      const n = talk.now()
      for (const id of all.slice()) {
        const end = deadline(id)
        if (end !== undefined && (!waiting.has(id) || end <= n)) all.splice(all.indexOf(id), 1)
      }
      if (!all.length && !back?.finished) return []
      const own = talk.own(), owes = talk.owedNow().some(({ id }) => all.includes(id))
      const warns = all.some((id) => isLate(id) ? talk.late.breach(id) : !!talk.decisions.get(id)?.warning)
      if (own && !warns && (own.isFirst || (all.includes(own.id) && !owes))) {
        const { clip, taken } = talk.voice.say({ text: own.text, from: [] })
        if (!await taken) return undefined
        talkBegins('chief', 'it has something to say of itself', [], false, talk.now(), suits)
        talk.write({ id: clip.step, talk: talk.talking!.step })
        const its = own.stands.asks === undefined ? undefined : talk.decisions.get(own.stands.asks)
        if (its) talk.lay(its)
        talk.before = { ...own.stands, text: clip.text, at: talk.now(), step: clip.step }
        // A count is no warning. Keep the clock of every timed or conflicting plan even after the introduction.
        const began = [own.id, ...own.ids.filter((id) => !talk.decisions.get(id)?.warning && deadline(id) === undefined)]
        talk.keep({ t: iso(talk.now()), heard: '', said: clip.text, stands: own.stands, began, moment, ...await brokeIn() }, false)
        talk.ownTold(own.id)
        stayOn()
        return began
      }
      // What they asked for goes before what Chief has to say of itself, which comes by itself after it.
      if (own && all.includes(own.id)) all.splice(all.indexOf(own.id), 1)
      const late = all.find(isLate)
      const warning = all.map((id) => talk.decisions.get(id)).find((d) => d?.warning)
      if (late || warning) {
        const waiting = late ? await talk.late.ask(late) : { d: warning!, text: '' }
        if (!waiting) return []
        const { d } = waiting
        const who = talk.nameOf(d.agent), tongue = talk.tongue
        const notice = d.warning ? await warningOf(d, who, tongue, delivery.lasts, new AbortController().signal, talk.now()) : undefined
        if (notice && (talk.closed || talk.isLocked || talk.isQuiet() || !talk.pro?.pro || talk.talking || talk.speaking || talk.current || talk.onLive() ||
          talk.decisions.get(d.id)?.w !== d.w || (!d.warning?.did && d.due && Date.parse(d.due) <= talk.now()))) return []
        const text = notice?.text ?? waiting.text
        const { clip, taken } = talk.voice.say({ text, from: [], decision: d.id })
        if (!await taken) return undefined
        const done = d.warning?.did !== undefined
        talkBegins('chief', done ? 'an agent acted against an instruction' : late ? 'an agent still waits after its deadline' : 'an agent plans to act against an instruction', [], false, talk.now(), suits)
        talk.write({ id: clip.step, talk: talk.talking!.step })
        // A warning names one act. Its yes can never answer the agent's own question or a second row.
        if (d.warning) talk.table = undefined
        else talk.lay(d)
        const stands: Stands = notice?.stands ?? { asks: d.id }
        talk.before = { ...stands, text: clip.text, at: talk.now(), step: clip.step }
        talk.keep({ t: iso(talk.now()), heard: '', said: clip.text, stands, began: [late ?? d.id], moment, ...(d.warning && { warned: true as const }), ...await brokeIn() }, false)
        return [late ?? d.id]
      }
      // What did not arrive comes first, by itself.
      const never = all.filter((id) => talk.lost.has(id)), again = never.length ? await talk.askAgain(never) : undefined, gone = again?.ids ?? [], ids = again ? gone : all
      const owed = gone.length ? [] : talk.owedNow().filter(({ id }) => ids.includes(id)), leaves = gone.length ? [] : ids.filter(isLeave)
      const asks = ids.filter((id) => !owed.some((one) => one.id === id) && !leaves.includes(id))
      // Who talked with Chief since they came back has been met: no welcome then.
      const isFresh = talk.now() - cameAt < JUST_BACK_MS, isBack = back !== undefined && !back.isQuiet && isFresh && !talk.past.some((one) => one.heard && Date.parse(one.t) >= talk.backAt)
      const rows = talk.waits(), needs = asks.flatMap((id) => rows.filter((one) => one.id === id))
      // The first topic and the question heard after a yes must use the same order.
      if (needs.length && deadline(needs[0].id) !== undefined) {
        needs.sort((a, b) => (deadline(a.id) ?? Infinity) - (deadline(b.id) ?? Infinity))
        asks.splice(0, asks.length, ...needs.map((row) => row.id))
      }
      const by = needs.length ? deadline(needs[0].id) : undefined
      const askedAt = needs.length ? reminder(needs[0].id) : undefined
      const promised = askedAt !== undefined && (talk.toldOf(needs[0].id)?.at ?? 0) < askedAt
      const [bright] = ideas.length === every.length ? talk.ideaRows().filter(({ id }) => id === all[0]) : []
      // What waits for them comes first: several, or anything as they come back. What is done by then is told once that is through.
      const isThen = !again && needs.length > 0 && (needs.length > 1 || back !== undefined), told = talk.firstOf(owed, isThen), isOver = isThen ? owed.filter((one) => talk.isOldNews(one) && !told.includes(one)) : []
      const isQuietOver = !again && back?.isQuiet === true && !told.length && (needs.length > 0 || leaves.length > 0)
      // A promised question or a retry has its own opening. Keep news for the next welcome.
      const lateNews = isBack && !again && !promised && !isQuietOver && !(bright && !back?.finished) ? talk.late.notes() : []
      const leaveText = [...lateNews.map(one => one.text), ...(leaves.length ? [leavesSaid(leaves)] : [])].join(' ')
      // As quiet ends, its sentence asks the first question itself: what they say to it is to that question.
      const first = isQuietOver && needs[0] ? talk.decisions.get(needs[0].id)?.spoken : undefined
      // The agent may have resumed while the welcome waited for a pause or the microphone.
      if (needs.length) await readAsks()
      if (needs[0] && onlyTold.has(needs[0].id)) needs[0] = { ...needs[0], isTold: true }
      if (back?.finished) {
        // Asked as they came, it is there by now or a moment later; who speaks up meanwhile is not spoken over.
        await Promise.race([judging, new Promise((done) => { setTimeout(done, DONE_HOLDS_MS).unref() })])
        if (talk.talking || talk.speaking || talk.current) return undefined
        for (const row of talk.finished) row.isDone ??= false
        const isSame = (agent: ChiefAgent): ChiefAgent | undefined => { const now = talk.reader.agent(agent.id); return (isFresh || isThen) && now?.person === agent.person && now.answered === agent.person && now.last === agent.last ? now : undefined }
        // Who asks them something is not done, and what it has to ask says why it stopped.
        const asking = new Set(talk.decisions.open().filter((d) => !isIdea(d)).map(({ agent }) => agent))
        talk.finished = talk.finished.filter(({ agent }) => { const now = isSame(agent); return (now?.state === 'idle' || now?.state === 'stopped') && !asking.has(agent.id) })
        talk.broken = talk.broken.filter(({ agent }) => isSame(agent)?.state === 'failed' && (!asking.has(agent.id) || needs[0]?.agent === talk.nameOf(agent.id)))
        if (!ids.length && !talk.finished.length && !talk.broken.length && !lateNews.length) return []
      }
      const names = (all: Array<{ agent: ChiefAgent }>): string[] => (back?.finished ? [...new Set(all.map(({ agent }) => talk.nameOf(agent.id)))] : []), ended = isThen ? [] : talk.finished.filter(({ agent, said }) => !told.some(({ id }) => id === finishOf(agent.id, said.at))), became = { done: names(ended.filter(({ isDone }) => isDone)), stopped: names(ended.filter(({ isDone }) => !isDone)), broken: names(talk.broken) }
      const meanwhile = meanwhileSaid(became, talk.tongue)
      // With a question beside it that alone is what they hear next, and what was said comes once that is through.
      const answers = meanwhile && !needs.length && !leaves.length ? talk.answersNow() : undefined
      // One question alone that they can hear the whole of is put at once, where nobody else can: in any doubt they are asked for a minute.
      const isAlone = isMicFree && talk.moment.isAlone() && talk.now() - (talk.proAt ?? Infinity) >= ALONE_MS && !room.hasOthers() && !room.isOfMany() && !room.saidSince(talk.now() - ALONE_MS)
      // What they were told of before does not count: something old always waits, and with it none was ever put so (2027-01-01).
      const fresh = rows.length === 1 ? rows : rows.filter(({ id }) => talk.toldOf(id) === undefined && !hasHeard(id)), only = fresh.length === 1 && every.every((id) => needs.some((row) => row.id === id)) ? needs.find(({ id }) => id === fresh[0]!.id) : undefined
      const one = isAlone && only && !only.isTold && by === undefined && !again && !promised && !isQuietOver && !isBack && !meanwhile && !talk.speaking ? talk.decisions.get(only.id) : undefined
      const asksNow = one && !talk.late.expired(one) ? aloudOf(one, talk.tongue) : undefined
      if (asksNow !== undefined) for (const all of [needs, asks] as Array<Array<string | { id: string }>>) all.sort((a, b) => Number((typeof b === 'string' ? b : b.id) === one!.id) - Number((typeof a === 'string' ? a : a.id) === one!.id))
      const said = again?.text ?? (asksNow !== undefined ? quickSaid(talk.nameOf(one!.agent), asksNow, isAgain([one!.id]), talk.tongue) : promised ? talk.decisions.get(needs[0].id)!.spoken : isQuietOver ? quietOverSaid({ asks: needs.length, first, leave: leaveText, leaves: leaves.length, tongue: talk.tongue }) : bright && !back?.finished ? ideaOpening(bright.topic, { times: talk.begun.times, isBack, tongue: tongueOf(talk.decisions.get(bright.id)?.spoken ?? bright.topic, talk.tongue) }) : told.length || leaves.length || lateNews.length ? newsAndSaid([meanwhile, answers?.text, told.length ? talk.owedSaid(told) : '', leaveText].filter(Boolean).join(' '), needs, { isBack, tongue: talk.tongue }) : [openingSaid(needs, { isBack, isAgain: isAgain(ids), isHeard: hasHeard(needs[0]?.id), before: talk.past.findLast(({ began }) => needs[0] && began?.includes(needs[0].id))?.said, ...became, times: talk.begun.times, tongue: talk.tongue, by, now: n }), answers?.text].filter(Boolean).join(' '))
      const from = [...told.map(({ step }) => step), ...ids.map((id) => talk.about(id))].filter((one) => one !== undefined)
      const { clip, taken } = talk.voice.say({ text: said, from, decision: asks.length === 1 ? talk.decisions.get(asks[0])?.id : undefined })
      // One that was not taken has said nothing: what they were asked before still stands.
      if (!await taken) return undefined
      talkBegins('chief', again ? 'words of theirs never reached their agent' : leaves.length && !told.length && !asks.length ? `${leaves.length === 1 ? 'an agent waits' : `${leaves.length} agents wait`} for leave to run a command` : told.length ? `${told.length === 1 ? 'an order' : `${told.length} orders`} of theirs ${told.length === 1 ? 'has' : 'have'} ended${asks.length ? ', and something needs them' : ''}` : back ? 'they came back, and something waits for them' : `${ids.length === 1 ? 'a decision' : `${ids.length} decisions`} ${isAgain(ids) ? 'still waited' : 'opened'}`, from, false, talk.now(), suits)
      talk.write({ id: clip.step, talk: talk.talking!.step })
      // What else that agent asks comes after the first by itself, as after a yes to "Got a minute?"; of another, as they ask, or in a talk of its own.
      const isPut = !!first || promised || asksNow !== undefined, ofIt = isPut ? talk.ofOne(asks, needs[0]!.id) : [], others = isPut ? asks.filter((id) => !ofIt.includes(id)) : []
      const its: Stands = { ...(again?.stands ?? (isPut ? { asks: needs[0]!.id, ...(others.length && { cameFor: others }) } : (told.length || leaves.length) && !asks.length ? { tells: true, ...(leaves.length === 1 && !told.length && { asks: leaves[0]! }) } : asks.length ? { opens: asks } : { tells: true })), ...(meanwhile && said.includes(meanwhile) && { did: true }) }
      // A promised question is said in the place of all that. What an agent said of its order is told by itself where only "is done" was said here.
      const finishes = promised ? [] : [...isOver.map(({ id }) => id), ...told.map(({ agent, since }) => finishOf(agent, since)), ...(meanwhile && said.includes(meanwhile) ? [...ended.map(({ agent, said: { at } }) => finishOf(agent.id, at)), ...talk.broken.map(({ agent }) => finishOf(agent.id, agent.at))] : []), ...(answers?.told ?? []).flatMap(({ agent }) => talk.reports.ended(agent.id) ?? [])]
      if (its.asks) talk.table = { id: its.asks, at: talk.now() }
      if (isThen && (owed.length || talk.finished.length || talk.then)) {
        const isLeft = (id: string): boolean => talk.decisions.open().some((d) => d.id === id) || talk.decisions.get(id)?.how === 'later'
        talk.then = { ids: [...new Set([...talk.then?.ids.filter(isLeft) ?? [], ...needs.map(({ id }) => id)])], at: talk.now() }
      }
      if (isPut) talk.queue = ofIt.filter((id) => id !== needs[0]!.id)
      for (const id of gone) talk.lost.delete(id)
      for (const row of answers?.told ?? []) row.isTold = true
      talk.before = { ...its, text: clip.text, at: talk.now(), step: clip.step }
      const kept: Exchange = { t: iso(talk.now()), heard: '', said: clip.text, stands: its, began: [...ids.filter((id) => !owed.some((one) => one.id === id) || told.some((one) => one.id === id)), ...lateNews.map((one) => one.id)], moment, ...(finishes.length && { told: finishes }), ...(told.length > 1 && said.includes(talk.owedSaid(told)) && { counted: told.slice(0, -1).map(({ id }) => id) }), ...await brokeIn() }
      talk.keep(kept, false)
      if (told.length) talk.opensWith(clip.id, told, kept)
      return ids
    },
    held(id, why) {
      const d = talk.decisions.get(id), one = d ? undefined : talk.owedNow().find((row) => row.id === id), step = talk.heldSteps.get(id), agent = d?.agent ?? one?.agent
      if (!agent || talk.heldWhy.get(id) === why) return
      talk.heldWhy.set(id, why)
      talk.heldSteps.set(id, talk.write({ ...(step && { id: step }), kind: 'held', title: d ? `Chief began no talk with this yet: ${d.topic ?? d.question}` : `Chief has not told this yet: ${talk.owedSaid([one!])}`, agent, ...(d && { decision: id }), code: [why] }))
    },
  })
  // A prompt they send to an agent is a pause in what they do: what waits for one is looked at again.
  // An agent whose turn is over may stand still now on what it asked.
  const unfollowPrompts = talk.reader.follow(({ agent, messages, ended, older }) => {
    if (older) return
    const theirs = messages.findLast((one) => one.from === 'person')
    if (theirs) { talk.moment.sent(Date.parse(theirs.at)); talk.opening.poke() }
    else if (ended && talk.decisions.open().some((d) => [d, ...d.also ?? []].some((side) => side.agent === agent.id))) talk.opening.changed()
  })
  let cameAt = 0, judging: Promise<unknown> = Promise.resolve(), judges = new AbortController()
  /** Whether what they had asked for is done, for each of the newest: code knows only that a turn is over. */
  const judge = (): void => {
    judges.abort()
    const { signal } = judges = new AbortController()
    judging = Promise.all(talk.finished.slice(0, MOST_JUDGED).map(async (row) => { const is = await talk.isDone?.({ asked: row.asked.text, said: row.said.text }, signal).catch(() => false); row.isDone ??= is === true }))
  }
  const unfollowPresence = talk.reader.followPresence(({ there, since, wentAt }) => {
    if (!there) return
    if (!wentAt) return talk.opening.poke()
    talk.backAt = Date.parse(since)
    cameAt = talk.now()
    // Where they spoke with Chief after it was told they had heard it, though they said no word to it: "timer is done" came again with "Welcome back" (2026-12-31).
    const spokeAt = Date.parse(talk.past.findLast(({ heard, on }) => heard && (on === undefined || on === talk.book.me))?.t ?? '')
    for (const [id, one] of talk.begun.raised) if (one.isMissed && one.at < spokeAt && !talk.decisions.get(id)) talk.begun.raised.set(id, { ...one, isMissed: undefined })
    void newSince(talk.reader, talk.decisions.all(), wentAt).then((since) => {
      // What went through Chief is told with what came of it.
      const told = talk.reports.rows(), before = talk.stillDone()
      // Nor is what Chief has told already, by itself or as what came of an order: as Harness starts anew, when they went is of a while ago, and "Welcome back. Docs is done." came a
      // second time (2026-12-31).
      talk.finished = [...since.finished, ...before.filter((one) => !since.finished.some(({ agent }) => agent.id === one.agent.id))].filter((one) => !told.some(({ agent }) => agent === one.agent.id) && !talk.begun.raised.has(finishOf(one.agent.id, one.said.at)) && !talk.heardThere(one.agent.id, one.said))
      talk.broken = since.broken.filter(({ agent }) => !talk.begun.raised.has(finishOf(agent.id, agent.at)))
      judge()
      // Chief has begun a talk since they came, before Harness started anew: that was their welcome.
      if (talk.begun.at > talk.backAt && !talk.finished.length && !talk.broken.length) return talk.opening.poke()
      talk.opening.back(talk.finished.length + talk.broken.length)
    }).catch((error) => talk.log(`talk: what is new since they went was not read: ${errorKind(error)}`))
  })
  // Held as nobody was at the desk: somebody is.
  const unfollowDesk = talk.reader.followDesk?.(() => talk.opening.poke())
  const unfollowHands = talk.reader.followHands?.((one) => { talk.moment.hands(one); talk.opening.moved() })
  talk.unfollow = () => { unfollowPrompts(); unfollowPresence(); unfollowDesk?.(); unfollowHands?.(); judges.abort() }

  /** What came in could not be taken, and no turn had begun. With nobody to catch it the words were gone without a sound. In a talk of theirs they are asked for them once more, and what was still
   *  thought about does not go: they may have called it off. */
  const notTaken = async (line: ChiefLine, error: unknown): Promise<void> => {
    const at = placeOf(error), its = 'heard' in line && line.heard.text.trim() ? line.heard : undefined, isAsked = its !== undefined && talk.talking !== undefined && (!talk.isQuiet() || talk.talking.isFresh === true) && nearer(its.loud, louds(its.loud)) > FAR
    talk.log(`talk: what came in could not be taken: ${errorKind(error)}`)
    talk.trace({ kind: 'fault', title: 'Something of Chief\'s own broke as it took what came in', code: [`${errorKind(error)}${at && ` at ${at}`}`, isAsked ? 'they are asked to say it again' : 'nothing is said of it'] })
    if (!isAsked) return 'heard' in line ? await talk.listenOn(undefined, line.heard.id) : undefined
    talk.listening = undefined
    cut()
    const text = SAID.sorry[talk.tongue = tongueOf(its.text, talk.tongue)]
    if (await talk.speak({ text, answers: its.id, from: [], ...(talk.before && { keeps: talk.before }) }) !== undefined) talk.keep({ t: iso(talk.now()), heard: '', said: text }, false)
  }
  const taking: Talk = {
    line(line) {
      if (talk.closed) return
      if ('speaking' in line || 'heard' in line || 'over' in line) pause.over()
      // What they said has ended the turn before it by then, or was nothing.
      if ('heard' in line || 'over' in line || ('speaking' in line && !line.speaking)) {
        talk.hasBegun = false
        queueMicrotask(() => talk.isThrough?.())
      }
      if ('sure' in line) return newest?.turn.id === line.sure.id ? newest.turn.lastWords?.tell(true) : undefined
      if ('heard' in line) {
        mayChange = line.heard.mayChange && line.heard.id
        const was = newest?.turn.id === line.heard.id ? newest.turn.lastWords : undefined, heard = anew(line.heard)
        // The same with a word more or less that says nothing is the same.
        was?.tell(!heard && line.heard.text !== '')
        if (!heard) return
        line = { heard }
      }
      if ('said' in line || 'speaks' in line) {
        if ('said' in line) {
          const last = talk.past.at(-1)
          if (!line.said.ok && last) talk.halfHeard.add(last.t)
          talk.heardIt()
          if (line.said.ok && newest) newest.isHeard = true
          if (line.said.ok) endedAt = talk.saidAt = talk.now()
        }
        if ('speaks' in line) {
          talk.soundAt = talk.now()
          const its = newest?.turn, clip = talk.voice.under()
          if (clip?.id === line.speaks.id) speaksIn(clip)
          // What they wait for behind the shut microphone: in numbers alone.
          if (its?.saidAt !== undefined && clip?.id === line.speaks.id && clip.answers === its.id) talk.log(`talk: first sound ${talk.soundAt - its.saidAt} ms after their words · sentence=${its.firstAt === undefined ? '-' : its.firstAt - its.saidAt} check=${its.checkMs ?? '-'} voice=${line.speaks.voice} ahead=${clip.isAhead ? 'yes' : 'no'}`)
        }
        const over = talk.voice.line(line)
        if (over) talk.saidLast = { at: talk.now(), ...(over.clip.isNews && { isNews: true }), isCut: over.heard !== Infinity }
        if (over?.heard === Infinity) { talk.heardWhole(over.clip.text); talk.saidWhole(talk.feelings.words(over.clip.text)) }
        else if (over) {
          if (!talk.dropped(over.clip, over.heard)) talk.cutOff(over.clip, over.heard)
          talk.cutShort(over.clip.text)
          if (!talk.talking) talk.opening.changed()
        }
      }
      else if ('failed' in line) { talk.voiceless(line.failed.id); talk.failed(line.failed) }
      else if ('pro' in line) {
        if (line.pro !== talk.pro?.pro) talk.trace({ kind: 'touch', title: line.pro ? 'A Pro is there' : line.isMute ? 'The Pro has no voice: its port gives too little' : 'No Pro is there', ...(line.quiet && { code: ['it is set quiet'] }) })
        else if (line.quiet !== talk.pro?.quiet) talk.trace({ kind: 'touch', title: line.quiet ? 'Set the Pro quiet' : 'Took quiet off' })
        if (line.pro && !talk.pro?.pro) talk.proAt = talk.now()
        // Opened again, here or at another computer: the time their wish for quiet set is over with it, also for what Chief had asked
        // as they wished it (that line comes to every computer). A time they named themselves stands.
        if (talk.pro?.quiet && !line.quiet) {
          talk.hushed = undefined
          const hush = talk.begun.hush, at = talk.now()
          talk.begun.hush = 0
          if (hush > at) for (const [id, one] of talk.begun.raised) if (one.isTheirs && one.due === hush) talk.begun.raised.set(id, { ...one, due: at })
        }
        // Its end was said, and nobody is there to take it: it is as the devices have it.
        if (!line.pro && talk.hushed?.isOver) talk.hushed = undefined
        if (!talk.talking && line.device !== talk.pro?.device) talk.tongue = talk.lastTongue(line.device)
        talk.pro = line
        // Nobody hears them any more, and it tells anew once it is back.
        if (!line.pro) talk.moment.voices(false)
        if (!line.pro || line.quiet) {
          // A yes after quiet cannot confirm what was read back before it.
          if (talk.before?.second || talk.before?.offer?.fact !== undefined) talk.before = undefined
        }
        talk.opening.poke()
      } else if ('voices' in line) {
        talk.moment.voices(line.voices)
        talk.opening.moved()
      } else if ('seen' in line) {
        // They touched a Pro that shows no Chief: it is tried now.
        if (talk.isOut()) { talk.seenOut(); talk.tryNow() }
      } else if ('out' in line) {
        talk.trace({ kind: 'fault', title: 'Chief is out: the voice or the model is not there' })
      } else if ('back' in line) {
        talk.trace({ kind: 'touch', title: 'Chief is there again, the voice and the model' })
        talk.cameBack(line.back)
      } else if ('locked' in line) {
        talk.isLocked = line.locked
        talk.opening.poke()
      } else if ('over' in line) {
        tapped = undefined
        // What is on its way to an agent goes on. So does what they said last, where the voice went under the first words to it: nobody told them more.
        // Nor do they call off by their silence what Chief had told them was on its way.
        const isWaiting = line.over === 'silence' && talk.current !== undefined && (talk.current.outlasts === true || (!talk.current.spoken && talk.isClosed(talk.current) && (!!talk.current.underway || talk.ordersLeft(talk.current) !== undefined)))
        if (!isWaiting && (line.over !== 'lost' || !talk.current?.isUnheard || (talk.current.spoken && !talk.current.outlasts))) {
          // They never stopped it: they are asked as they talk again.
          const was = line.over === 'lost' || line.over === 'elsewhere' ? talk.current : undefined, left = was ? stillToSend(was, talk.toGo(was)) : []
          cut()
          for (const one of left) talk.loses(`unsent:${was!.id}:${one.agent}`, one, was!.since)
        }
        // They may have hung up in the middle of a word: Chief thinks, and Auto answers, from here on.
        spoke()?.()
        isOver = line.over !== 'lost' && line.over !== 'elsewhere'
        if (line.over === 'tap') talk.shutOver()
        talk.endsBy(line.over)
        if (line.over === 'elsewhere') talkEnds('elsewhere', ['they took it over at another Pro, where it goes on'])
        else talkEnds(({ silence: 'silence', tap: 'touch', end: 'goodbye', lost: 'lost' } as const)[line.over])
      } else if ('sent' in line) {
        go(talk.landed(line.sent))
      } else if ('nothing' in line) {
        tapped = undefined
        go(lead())
      } else if ('perhaps' in line) {
        const its = withLoose(redact(line.perhaps.text.trim()), isChoice), said = withoutMachines(its), heard = bareWords(said, afterWhat()), open = stillOpen()
        paused = { said: plain(its), at: paused?.said === plain(its) && talk.now() - paused.at < SAME_PAUSE_MS ? paused.at : talk.now() - (line.perhaps.silentMs ?? 0) }
        const stood = talk.isOut() ? undefined : pause.at(line.perhaps.id, { said: withBegun(its, paused.at), talk: { ...saidBefore(), ...(open && { open }) } }, line.perhaps.silentMs)
        talk.drop()
        // A lamp, a sound or another Chief: nobody will need an answer.
        if (!heard || withoutChiefs(said, room.hasChief()) !== undefined) return void talk.devices.ready(line.perhaps.id)
        talk.newest = line.perhaps.id
        readOf(heard)
        const { cutOff, whole, all } = joined(heard, said, paused.at)
        if (stood) stoodBefore = [...stoodBefore, { heard: whole, at: talk.now(), stood }].slice(-MOST_STOOD)
        talk.hasBegun = true
        talk.spokenOver()
        talk.guessAt(line.perhaps.id, whole, { spokenAt: cutOff?.spokenAt ?? paused.at, ...(all !== whole && { whole: all }), ...(line.perhaps.loud !== undefined && { loud: line.perhaps.loud }), ...(line.perhaps.late && { isLate: true }) })
      } else if ('aside' in line) {
        if (!talk.isOut()) pause.aside(line.aside)
      } else if ('heard' in line) {
        // What another Chief said in the same breath is none of theirs, and whose the rest of it is nobody can be sure of.
        const its = withLoose(redact(line.heard.text.trim()), isChoice), text = withoutMachines(its), left = withoutChiefs(text, room.hasChief()), isAnother = left === '', said = left || text, heard = bareWords(said, afterWhat())
        // "No, the top of" had gone to the agent as it stood (2027-01-02).
        const recorded = talk.now() - (line.heard.ms ?? 0), spokenAt = paused?.said === plain(its) && talk.now() - paused.at < SAME_PAUSE_MS ? Math.min(paused.at, recorded) : recorded
        paused = undefined
        const isHalf = pause.isHalf(withBegun(its, spokenAt)) || talk.standsAnew(said, spokenAt) === 'open'
        const beside = left ? doubtedBeside(text, left, line.heard.unsure, talk.reader.agents()) : undefined, unsure = beside ? beside.unsure : line.heard.unsure
        whyDoubted = unsure?.length ? { id: line.heard.id, why: beside?.why ?? recognizerDoubts(unsure) } : undefined
        const stoodThen = stoodBefore.filter(({ at, stood }) => at >= recorded && stood.isWhole).map((one) => one.heard).reverse(), isLonger = stoodThen.length > 0 && { stood: stoodThen }
        stoodBefore = []
        if (unmeant && recorded >= unmeant.from && recorded <= unmeant.to + UNMEANT_TOLD_MS && (unmeant.isWord || !heard)) {
          talk.drop()
          heardNothing()
          spoke()?.()
          return go(talk.listenOn(undefined, line.heard.id))
        }
        if (left) room.heardChief()
        if (heard) { readOf(heard); talk.spokenOver(heard) }
        // What they say now may be that again, or its opposite.
        if (heard) talk.owes()
        const { cutOff, whole, all } = joined(heard, said, spokenAt, isAnother), stops = isHalf && !isPickAlone(heard), since = { spokenAt: cutOff?.spokenAt ?? spokenAt }
        // What was thought about since they paused is what they said, and all of it. Else nothing of that is left.
        const isStill = heard !== '' && !stops && !isAnother && talk.isGuessed(line.heard.id, whole)
        if (!isStill) {
          if (heard && talk.guess?.turn.early) saysReady('dropped', whole, talk.guess.turn.heard)
          talk.drop()
        }
        if (its && !text) {
          // "Got a minute?" was answered by the lamp beside it, and that by Chief. What is being answered to them goes on.
          spoke()?.()
          heardStep({ title: `Heard: ${its}`, in: its, code: ['a lamp or a speaker that has no answer: it is nobody, and they are not listened to for longer'] }, line.heard.ms)
          return talk.current ? undefined : go(talk.listenOn(undefined, line.heard.id))
        }
        // Nothing made out of it: the devices have told the Pro so. A microphone that closed on silence is no new talk.
        if (!heard) {
          heardNothing()
          spoke()?.()
          if (!line.heard.tooMany) return
          // Right behind Chief's last word they are never left without one, with others about too. Asked for it once already, they are only listened to.
          if ((talk.before && talk.talking && asksThemAgain(talk.before.text)) || (!isBehind() && !(touchedAt > (talk.before?.at ?? 0) && !room.saidSince(touchedAt)) && (room.hasOthers() || room.saidSince(talk.now() - 60_000)))) return go(talk.listenOn(true, line.heard.id))
          // The recognizer's words never reach a turn. A reply to the request to repeat cannot answer the old question.
          talkBegins('person', 'the words could not be made out')
          talk.forget(talk.askedLast)
          const text = questionsIn(SAID.unsent[talk.tongue])
          return go(talk.speak({ text, answers: line.heard.id, from: [] }).then((clip) => {
            if (clip !== undefined) talk.keep({ t: iso(talk.now()), heard: '', said: text }, false)
          }))
        }
        const later = overtaken(heard, line.heard.ms)
        if (later) {
          // A hum, or somebody else's words, add nothing to it. An answer counts by itself, as it would have if it had come in time.
          const isTheirs = !isHum(heard) && !isNoise(heard) && !isRooms(heard) && !isAnother, theirs = later.whole ?? later.heard, isApart = isTheirs && !line.heard.unsure?.length && talk.apart(heard, theirs, talk.onTable())
          const both = isTheirs ? `${said}${/[.!?…]$/u.test(said) || isHalf ? '' : '.'} ${theirs}` : theirs, all = isApart ? heard : bareWords(both, afterWhat())
          const doubted = [...(isTheirs ? unsure ?? [] : []), ...(isApart ? [] : later.unsure ?? [])], louds = [isTheirs ? line.heard.loud : undefined, later.loud].filter((one) => one !== undefined)
          cut()
          talk.short = undefined
          const turn = turnOf(line.heard.id, all, { ms: line.heard.ms, unsure: doubted, loud: louds.length ? Math.max(...louds) : undefined, whole: all === both ? undefined : both })
          if (isApart) turn.rest = theirs
          turn.code.push(`"${heard}" was made out only now, and said before that: both are heard, in the order they were said`)
          return go(run(turn))
        }
        // A hum is an answer after a question, and after anything else it says that they heard.
        const last = talk.recent()
        const open = talk.onTable(), isYesToOpen = open !== undefined && !isIdea(open) && isYesPastNod(open, heard, talk)
        const isAnswering = isYesToOpen || (talk.lapsed !== undefined && !isAskedBy(last) && isYesTo(talk.lapsed, heard, last?.text)) || (talk.askedLast !== undefined && !isAskedBy(last) && isYesTo({ text: '', ...(last && { isBehind: true }) }, heard, last?.text)) || last !== undefined && ((isHum(heard) && (last.put !== undefined || last.text.endsWith('?'))) || (last.opens !== undefined && wantsIt(heard)))
        const ahead = isStill ? [] : unanswered(all, line.heard.ms)
        // Words that call off what has not gone: that never hangs on what a model makes of them.
        const was = talk.current ?? tapped?.was, waiting = isStill || stops || isAnother || !was ? [] : talk.current ? talk.toGo(was) : tapped!.waiting, off = waiting.length ? callsOff(heard, waiting, inTurn(was!.whole ?? was!.heard), talk.reader.agents()) : undefined
        tapped = undefined
        if (was && off) {
          // What went goes on, and where it does not get there they are asked. Not where they want none of it.
          if (!was.goes) was.isWithNext = true
          else if (!off.isBare) was.isLeftGoing = true
          const words = talk.wordsFor(was, waiting.map(({ agent }) => agent))
          // Nor is it lost without a word where somebody else said it, and the order can't go by itself any more.
          if (!words && !ahead.length && talk.talking) talk.talking.canceled = unsentSaid(was.goes === true, talk.tongue)
          cut()
          talk.short = undefined
          return go(run(Object.assign(turnOf(line.heard.id, whole, { ms: line.heard.ms, unsure, loud: line.heard.loud, whole: all === whole ? undefined : all }), { off: { ...off, was, waiting, ...(unsure?.length && { agents: [] }) }, // Somebody else may have said it.
            ahead: ahead.length || !words ? ahead : [{ id: was.id, heard: words, from: was.from, verdict: true, ...(was.unsure && { unsure: was.unsure }) }] })))
        }
        // Behind words that are being answered a hum adds nothing, nor does another Chief, nor a sentence that they only began: those have their answer as if nothing had come.
        // Not where that is a no, or begins to put their order right: "Actually, make it the".
        const isTurned = stops && turnsRound(heard) && ahead.some((one) => isOrder(one.heard))
        if (ahead.length && !isTurned && ((isHum(heard) && !isNo(heard)) || isNoise(heard) || isAnother || stops)) {
          spoke()?.()
          return void heardStep({ title: `They said: ${heard}`, in: heard, code: ['nothing to answer, while what they said before it is thought about: that goes on'] }, line.heard.ms)
        }
        // Something of it went: that is written down as any other.
        if (ahead.length && talk.current && !talk.current.goes) talk.current.isWithNext = true
        // Taken back, or not to be told from what went: they hear that it did not go.
        if (!isStill && talk.talking && (isTurned || (!ahead.length && orderLeft() !== undefined && !isSame(heard, talk.current!.whole ?? talk.current!.heard)))) talk.talking.canceled = unsentSaid(talk.current?.goes === true, tongueOf(heard, talk.tongue))
        if (!isStill) {
          if (!takesBack(heard, talk.orderOf(talk.current))) leavesGoing()
          cut()
        }
        const to = saidTo()
        // What they had begun waits for its rest while another Chief speaks.
        if (!isAnother) talk.short = undefined
        // It read as half a sentence, and they have found no more of it for as long as the devices waited: Chief asks for the rest. What they say then belongs to it.
        if (stops && !isHum(heard) && !isNoise(heard) && !isRooms(whole) && !isAnother) {
          // "But" adds nothing to what comes next, and with it that would be no answer in their very words.
          if (!isBegun(whole)) talk.short = { text: whole, said: all, at: talk.now(), ...since, to, ...(unsure && { unsure }), ...(line.heard.loud !== undefined && { loud: line.heard.loud }) }
          if (talk.short) return go(run(Object.assign(turnOf(line.heard.id, whole, { ms: line.heard.ms, unsure, loud: line.heard.loud, whole: all === whole ? undefined : all }), { isHalf: true as const, ...since, ...isLonger })))
          spoke()?.()
          heardStep({ title: `They said: ${whole}`, in: whole, code: ['they had only begun: nothing is answered'] }, line.heard.ms)
          return go(talk.listenOn(true, line.heard.id))
        }
        if (isAnswering || !(isHum(heard) || isNoise(heard))) {
          // Put together from two recordings it is doubted as a whole: what would be sent of it is asked first.
          const how = {
            ms: line.heard.ms, unsure: cutOff ? whole.split(/\s+/) : unsure, whole: all === whole ? undefined : all,
            loud: cutOff?.loud !== undefined && line.heard.loud !== undefined ? Math.max(cutOff.loud, line.heard.loud) : line.heard.loud ?? cutOff?.loud,
          }
          if (cutOff) whyDoubted = { id: line.heard.id, why: 'it was put together from two recordings: every word of it is doubted' }
          if (isStill && whyDoubted) talk.guess!.turn.code.push(whyDoubted.why)
          if (isStill) Object.assign(talk.guess!.turn, since, isLonger)
          return isStill ? talk.stand(whole, how) : go(run(Object.assign(turnOf(line.heard.id, whole, how), ahead.length && { ahead }, since, isLonger)))
        }
        spoke()?.()
        const stood = isStill || last?.tells || !isHum(heard) || isBareHum(heard) ? undefined : talk.onTable()
        if ((stood && !isIdea(stood)) || (!stood && !isStill && refused(heard, talk.past.at(-1)?.said ?? '', talk.past, talk.now()))) return go(run(Object.assign(turnOf(line.heard.id, whole, { ms: line.heard.ms, unsure, loud: line.heard.loud, whole: all === whole ? undefined : all }), { isNod: true as const })))
        if (isHum(heard)) {
          heardStep({ title: `They said: ${heard}`, in: heard, code: ['they heard it, and were asked nothing: nothing is answered'] }, line.heard.ms)
          // Written down, as news that nobody heard is told once more.
          if (last?.tells) talk.keep({ t: iso(talk.now()), heard, said: '' }, false)
          return go(talk.listenOn(true, line.heard.id))
        }
        heardStep({ title: `They said: ${heard}`, in: heard, code: ['a sound and no word: nothing is answered, and they are not listened to for longer'] }, line.heard.ms)
        go(talk.listenOn(undefined, line.heard.id))
      } else if ('speaking' in line) {
        talk.drop()
        spoke()?.()
        if (line.speaking && talk.talking) talk.talking.isSent = undefined
        if (line.speaking) talk.listening ??= { step: talk.trace({ kind: 'heard', title: 'Listening' }), at: Date.now() }
        else heardNothing()
        // An open microphone says so too: while it reads for somebody new, only what they have said holds that up.
        if (line.speaking) talk.speaking = { release: talk.owesRest() ? () => {} : holdLooks(isApart), late: setTimeout(() => spoke()?.(), SPEAKING_MS), still: setTimeout(() => { if (talk.speaking) talk.speaking.isStill = true; talk.tellsOwed() }, PAUSE_MS) }
      } else if ('touch' in line && line.touch === 'shut') {
        // What they had said is being thought about, or comes in a moment.
        if (talk.talking) talk.talking.isSent = true
        pause.sent()
        const from = Math.max(touchedAt, endedAt), to = talk.now(), { current } = talk
        unmeant = to - from <= UNMEANT_MS ? { from, to, isWord: from === touchedAt } : undefined
        talk.trace({ kind: 'touch', title: 'Tapped to send', code: [unmeant?.isWord ? 'they had only just opened it: nothing is said to what it heard, and nothing goes' : 'what they have said is answered, and they are listened to again; where it gets no answer the talk is over'] })
        // A pause had ended their words a moment before. What is on its way to an agent is told.
        if (unmeant?.isWord && current && current.since >= from && !current.underway && !current.sent.length) {
          cut()
          go(talk.listenOn(undefined, current.id))
        }
      } else if ('touch' in line) {
        isTouched = true
        touchedAt = talk.now()
        unmeant = undefined
        const was = line.touch === 'talk' ? talk.current : undefined
        tapped = was && { was, waiting: talk.toGo(was) }
        const left = line.touch !== 'stop' && orderLeft() !== undefined ? unsentSaid(talk.current?.goes === true, talk.tongue) : undefined
        leavesGoing()
        cut()
        // They hear that one now.
        if (line.touch === 'next') talk.owes()
        if ('decision' in line) go(touched(line.decision))
        else if (line.touch === 'talk') {
          talkBegins('person', 'they tapped the light', [], true)
          // Also where Chief was still in the talk before.
          talk.talking!.isFresh = talk.talking!.isOpened = true
          talk.trace({ kind: 'touch', title: 'Tapped the light: they lead', code: [`${talk.decisions.open().length} wait`] })
        } else {
          if (talk.talking) talk.talking.isStopped = true
          talk.shutOver()
          talk.trace({ kind: 'touch', title: 'Touched to stop', ...(talk.before?.step && { from: [talk.before.step] }), code: ['whatever was being said or thought ends here'] })
        }
        if (left && talk.talking) talk.talking.canceled = left
      }
      talk.sendsLost()
      talk.tellsOwed()
    },
    turn: () => talk.current,
    talking: () => talk.talking?.step,
    talkingWith,
    // What waits in the other language than they talk in gets a name in theirs before it is needed.
    changed() { talk.waits(); void readAsks(); talk.opening.changed() },
    model: talk.model,
    isNew: talk.isNew,
    meets: talk.meets,
    tongue: () => talk.tongue,
    tongues: () => [...new Set(talk.past.filter((one) => one.heard).map((one) => tongueOf(one.heard)))],
    shared() { talk.unheard = [...talk.unheard, ...talk.readOn()].sort((a, b) => (a.t < b.t ? -1 : 1)).slice(-EXCHANGES); talk.knowsApps() },
    fresh: tellAnew,
    async close() {
      talk.closed = true
      talk.letBe()
      pause.over()
      cut()
      letGo()
      unwatchMic?.()
      talk.endMakes()
      talk.topics.close()
      talk.unfollow()
      talk.opening.close()
      talk.reports.close()
      spoke()?.()
      talk.brief.close()
    },
  }
  const { line: takes } = taking
  return Object.assign(taking, { line(told: ChiefLine) { let line = told; try { takes(line = unlooped(told)) } catch (error) { go(notTaken(line, error)) } } })
}


/** The last month of talk; what is older is taken out of the file. */
