/**
 * How the person's word reaches an agent, for the tools and for Talk alike. Two rules live here and no model can pass them:
 * nothing goes to an agent but what the person said in the turn of talk that is open, and what is told about it is what the
 * delivery answered. What an agent is sent is put together here from the choice and the person's own words.
 */
import type { Advised } from '../decide/advice.js'
import { yesTo } from '../decide/yesTo.js'
import type { About, ChiefAgent, Decision, Devices, Over, Reader, Trace } from '../types.js'
import { aboutOf, askedDigest } from '../shared/saw.js'
import { isIdea, isOpen } from './check.js'
import { lacksIt, toldOfAnother } from './lacksIt.js'
import { theSameFor } from './theSame.js'
import { isUnnamed, isBareOrder, isPutRight, justBefore, isInOrder, notThe, putRightOf, putsRight, rightsOrder, namesIt, quotesIt, sameAs, takesOne, whichThingSaid, withWhatBefore, withWhatOf } from './thatOne.js'
import { ideaText, saysToIdea, sinceSaid } from './initiative.js'
import { goesAhead } from './choice.js'
import { isStop, withoutStop, withoutWish } from './confirmFirst.js'
import { forYou } from './forYou.js'
import type { Left } from './page.js'
import type { Decisions } from './decisions.js'
import { bringsNothing, isChange, meantSaid, startles, STOP_MS } from './change.js'
import { endingIn, endsUnasked } from './ending.js'
import type { Going, Lasts } from './effect.js'
import { isFree, isNotAdded, isResting, lastingIn, lastingOf, lastingOfIdea, toAgents } from './lasting.js'
import { isSameOrder } from './sameOrder.js'
import { isCondition, forgets, hasAll, holdsLimit, isHeardWhole, isNoToIt, namesSaid, wholeSaid, isYesAlone, leavesOut, otherAct, repeatsLimit, stands, keyOf, type ReadBack, type Second, limitOf, saysWhatStays, limitsIt, withLimit, yesIn } from './second.js'
import { lastPart } from './frontWords.js'
import { isLedByAnswer, isBareHum, withoutYes, afterYes, against, agrees, ordersToAsk, answersIt, asksAFact, asksMore, asksOfChief, asksWhy, asksWhyNot, asSpoken, beforeDoubt, beginsNo, chooses, clauses, content, handsOver, leavesIt, doubts, endsAsking, isAbout, isAllDoubted, isBare, isHalf, isLimitAlone, isNo, isOrder, isQuestion, isRetry, isShaky, anyBut, isTold as knowsOf, isYes, isYesOrNo, misheard, namesThing, optionOf, plain, type PutOf, readsAsAnswer, readsAsWish, restates, saidOfIt, saysAll, saysNot, saysThere, saysWhat, saysWhen, shares, takenBack, tellsOfOthers, theirWords, tongueOf, unasked, understood, wantsForMe, within, yesAndWhen, saysTheOther } from './heard.js'
import { asksFirst } from './picking.js'
import { asSaid, bareWords } from './lead.js'
import { wantsOf } from './could.js'
import { findAgent, handles, mentioned, NAMED } from './names.js'
import { byEar, doubtsAnswer, doubtsWhom } from './nearName.js'
import { holdsBoth } from './withChange.js'
import { righted } from './withChange.js'
import { withoutClock } from './ownClock.js'
import { waitsInApp } from '../blocked.js'
import { otherMeant } from './behindIt.js'
import { holdsOpen, isOldOne, withoutOpen, type NewOrder } from './newOrder.js'
import { allOfOne, asOne, askedLeft, callsAnother, ownWordsFor, eachAsked, eachIn, filledUp, hasWait, isAnothersToo, partOfEach, splitFor, toThem, withThing, notFor, onlyOf } from './eachOwn.js'
import { isToAll, justOf, wordsOfNames, leftOut, whomTheyMean, type Missed, missedIn, namesIn, pickedIn, saysAllDo, themIn, withoutAll, withoutWhom, partFor, asksOnlyWhom, talkOfWhom, notItsAsker, saysIt, saysMany, saysThem } from './saidWhom.js'
import { isGiven, isSame, mostly, readingSaid, type Reading, type Way } from './reads.js'
import { agrees_, leaving, letsGo, saysDone, saysDoneBySelf } from './letgo.js'
import type { Fit, Written } from './fits.js'
import type { Settled, Wanting } from './settled.js'
import { OTHERS, type Picked } from './which.js'
import { figures } from './when.js'
import { givesItAway, namesOther, tellsOfAnother, theirPart, whomTold, answeredLately } from './other.js'
import { asksOwnMind } from './ownMind.js'
import { placeFor } from './readOut.js'
import { drops } from './words.js'
import { isFor } from './spokenTo.js'
import { answeredBy, hasNameOf, isAnothers, isAskedIn, isBareTo, saidTo, turnsDown } from './whichOpen.js'
import { isOfThemselves } from './quickOne.js'
import { askedOf, partOf, bareOption, isUntold, offersToAsk, questionsIn, saidIt, sentences, takesYes, startsDoing, orderTo } from './speech.js'
import type { Calls } from './session.js'
import { type Needs, shownOf } from './needed.js'
import { refuses, saysInstead, wantsIt } from './instead.js'
import { asksOfPast } from './anew.js'
import type { Picks } from './picks.js'
import { untraced } from './steps.js'
import { asks, asksSame, isAskedAnew, onItsScreen, writtenSince } from './still.js'
import { wantsTime } from './time.js'

export interface Sent {
  agent: string
  /** It surely never got there, for a reason that passes: it may go once more (talk/lost.ts). */
  mayAgain?: true
  /** The very words it was sent, and the decision they answer: sent again as they are when they did not arrive. */
  text?: string
  decision?: string
  ok: boolean
  held?: boolean
  /** That agent asks something on its screen first: it gets this once that is over. */
  asks?: true
  /** Nobody knows whether it arrived. */
  unknown?: true
  /** Its end is still to come, and is told under this. */
  id?: string
  /** The question they answered was not open any more, and nothing was sent. */
  over?: Over
  reason?: string
  /** They named one that does not run: nothing was sent to it. */
  resting?: true
  /** It was to stop what it is at: whether it rests by then or is at work still, and the app in which nothing stops it. */
  stop?: 'over' | 'on'
  inApp?: string
}

/** What the person said, while Chief answers it. */
export interface Turn {
  /** When their words reached Talk, before a tool could be called. */
  since?: number
  /** Their words, whole. */
  heard: string
  /** What Chief said last before that. */
  before: string
  /** The order of theirs that Chief had asked back about: "tell them to stop", "Which one?", and now "Site". */
  earlier?: string
  /** One of its words may have been heard wrong. */
  isEarlierDoubted?: true
  /** They ask whether it is ready and name nobody: whose work that is (whose.ts). */
  means?: string[]
  /** That was a question of theirs which Chief offered to ask an agent, and they said yes. */
  isOffered?: boolean
  /** What Chief had said that it would do, as they said the words that it then offered to pass on. */
  offeredAt?: string
  /** The model thought of that, and not they: what cannot be taken back is read back once more after their yes. */
  isChiefs?: true
  /** A yes to an offer of Chief's own is said from where they talk, was heard well, and nobody else has spoken since Chief asked. */
  isOwnVoice?: boolean
  /** A yes to a fact is only for the agent and plan that were just read back. Recheck after the judge. */
  currentFact?: () => boolean
  /** They were asked about these very words, and said them again. */
  saidTwice?: true
  /** From much farther away than they are, and it may send something: what it would send they are asked first, and told that it was from far away. Where others were heard nothing is said of it. */
  fromAfar?: 'asks' | 'silent'
  /** From so far under where they are nearest: whatever way leads there, no mode, rule or quiet is set by it. */
  isFarVoice?: boolean
  /** From there, and it would change what Chief does by itself (tools.ts): nothing is changed. */
  wouldSet?: true
  /** These words are theirs to stop an agent: whoever gets them now is stopped at what it is at (`Devices.send`). Only code sets it, and no longer than while they go. */
  stopsBy?: string
  /** It is answered from what stands before the model, with no tool (door.ts): nothing can be sent. */
  isPlain?: boolean
  /** The model has begun to write: the door says so before the first of it is given on. */
  isWriting?: boolean
  /** Something else came in between since they were asked that: a yes, or a no, is to it no more. */
  isFar?: true
  /** They only point, and choose nothing (thatOne.ts): at these options of what they were asked, or at what Chief said last. */
  points?: number[] | 'last'
  /** They speak of "the other one", and nothing is before them: of the two that they picked from last in this talk (leftOf in thatOne.ts). */
  ofPick?: { asked: string; took: string; other: string }
  /** "What's the other thing?", and they were told of more than one in this talk: what else waits. */
  isThing?: boolean
  /** What was read back to them before, and still waits for their yes (stillWaits.ts). [isRecalled]: what they say now is to that. */
  waits?: string
  isRecalled?: true
  /** Of those that ask the same they said yes to these alone (byName.ts). */
  only?: string[]
  /** They want quiet until then, or somebody is there (quiet.ts): nothing of Chief's own is said any more. */
  hush?: number
  /** They take the quiet back with this (quietOver.ts): it is a turn like any, and what is said in it ends the quiet at every computer. */
  speaksUp?: true
  /** And beside that they answered, or ordered something: that nothing of it went is told. */
  isOwed?: boolean
  /** That it is quiet was said in it, or is being said: once is enough, also where they open it again meanwhile. */
  isHushTold?: true
  /** The line to them broke since what stands was said. */
  broke?: true
  /** The decision Chief had just put to them. */
  table?: string
  /** That one, with what they heard Chief would do. */
  asked?: Advised
  /** When that was. An agent that joined it later asks something they have not heard. */
  tableAt?: number
  /** When that decision was last put to them in this talk, for one that they answer by its name. */
  putAt?(decision: string): number | undefined
  /** When they began to say it. */
  from?: number
  /** The option of it that Chief put forward last. */
  put?: PutOf
  /** Chief has just asked its two options back. */
  isBack?: boolean
  /** A question of Chief's own that came after it ("For the US only?"): a bare yes or no is to this, and not to the decision. */
  question?: string
  /** What they had said before that question. */
  wish?: string
  /** Aborted by a cut-in: nothing more is sent. */
  /** What they said in all, where [heard] is less of it. */
  whole?: string
  signal: AbortSignal
  /** Their time for an answer is up: they hear what went by then, and nothing goes behind that. */
  over?: Pick<AbortController, 'signal'>
  /** These get nothing in this turn: they called that off before it went, or it went already. */
  notTo?: string[]
  /** Their words name nobody, and may change what [agents] have just got: given to another by the model, nothing goes and they are asked whether it is for those. */
  behind?: { agents: readonly string[]; asks: () => void }
  /** What of theirs is being judged, an answer with no words, and neither goes yet nor is refused: the clock of their answer waits for that a little (says.ts). */
  judged?: Map<Promise<void>, ToGo>
  /** They only paused, and may go on: nothing is sent, decided or kept on it. */
  isGuess?: true
  /** Those they said it is not for, as Chief asked "Garden?" of a name that nobody has. */
  notThem?: string[]
  /** The model was asked as they paused: whether it is the one that answers them. Until that is known what it wants done waits. */
  mayAct?: Promise<boolean>
  /** What was asked about each order that the model called, before it is known that they were through (`Delivery.ahead`). */
  checks?: Map<string, Checks | undefined>
  /** The words of [heard] that the recognizer itself doubts. */
  unsure?: string[]
  /** What the deliveries of this turn answered, in order. */
  sent: Sent[]
  /** The same thing asked for twice in a turn is done once (a session that died and was asked again). */
  done: Map<string, Promise<Delivered>>
  /** How many of those are still on their way. */
  underway?: number
  /** When the newest of them was called, or judged and sent. */
  wentAt?: number
  /** The same recording was answered already, when it was made out otherwise. What that sent has gone, and these words put it right. [rest]: what they
   *  have behind the first, where they begin with that. */
  corrects?: { first: Turn; rest?: string; /** That takes it back. */ isOff?: true }
  /** From here on nothing calls it off: something of it goes to an agent, or went. Before that it is only weighed, and who goes on speaking stops it. */
  goes?: true
  /** Told as words go out to an agent. */
  onSending?: () => void
  /** The step this turn is at: what is sent or kept in it came from that. */
  step: string
  /** The agents the talk was just about: whom "it" and "them" can mean. */
  about?: string[]
  /** Something was done for them that is not a delivery: put off, a rule kept. */
  did?: boolean
  /** They want none of an idea of Chief's: it is closed, and nobody was told anything. */
  declined?: true
  /** The model tried to send what may not be sent: with nothing sent, whatever it says of that is not so. */
  isRefused?: boolean
  /** How often it tried that. */
  refusals?: number
  /** The agents that they were asked about in this turn, where something would have gone: nothing more goes to those until they answer. */
  putTo?: Set<string>
  /** Those of these agents that were asked this very question within the hour: it does not go twice. */
  hadQuestion?(agents: string[], question: string): string[]
  /** They said not to tell that agent yet, and it stands (ownMind.ts). */
  isKept?(agent: string): boolean
  /** What was looked up for the answer, and that it has taken long enough: nothing more is looked up then (looksNoMore). */
  looks?: string[]
  isLate?: boolean
  /** One of those looks found something: then it is never said that nothing was seen. */
  hasFound?: boolean
  /** What they found, word for word. */
  found?: string[]
  /** What they found of the past: whatever is said of it has its day (back.ts). */
  past?: Left[]
  /** An elliptical question, e.g. "And in November?", after one about the past. */
  followsPast?: true
  /** Told as a delivery is over, with the words of theirs it was for. */
  onSent?: (words: string, missed?: Missed[]) => void
  /** What they and Chief have said in this talk before that, and in their last few exchanges. */
  /** What they said of two of their agents since that, and to somebody else: whom "them" is, and nothing more. */
  remark?: string
  /** From when on what was said is what they just spoke of, and whose question Chief's last words are. */
  justFrom?: string
  asker?: string
  /** Whose question is open still, where others came up since: "it" is not that one. */
  passed?: string
  talk?: ReadonlyArray<{ t?: string; heard: string; said: string; /** One of its words may be another, or some are missing. */ isDoubted?: true | 'all'; sent?: ReadonlyArray<{ agent: string; ok: boolean; went?: string; answers?: true }> }>
  /** What the model calls in the message that it writes now. */
  calls?: Calls
  /** Their words say nothing of what was asked: with nothing else to say, Chief says nothing. */
  isAside?: boolean
  /** As long as a call beside the Pro, in another language than they talk in, and right after a question: the model tells which it is. */
  mayBeCall?: true
  /** What the model took their words for and may not send: that is asked back, and never another. */
  meant?: number
  /** What a second reader makes of their words to a decision, asked once (reads.ts). Left out: there is none. */
  reading?: (d: Decision) => Promise<Reading | undefined>
  /** What these words of theirs were read as, to what stands before them (talk/answer.ts): that is done, and no rule of words weighs it again. */
  read?: { of: string; is: number | Way; /** A yes to what was read back, and no doubt about it (isSureYes). */ isSure?: boolean }
  /** What was said since that question was put to them. */
  sinceAsked?: (d: Decision) => ReadonlyArray<{ heard: string; said: string }>
  /** Told when that reader says something else than what was to go: nothing is sent, and they are asked. */
  onUnread?: (decision: Decision, goes: number | 'own' | 'over', reading: Reading, /** Whom they gave the idea to. */ to?: string) => void
  /** Told when a yes or a no of theirs may be to the question, or to what Chief had said that it would do: nothing is sent, and they are asked which. */
  onEither?: (decision: Decision) => void
  /** Told when their words were no answer that anyone can follow, with the option they may have been. */
  onUnclear?: (decision: Decision, option?: number) => void | Promise<void>
  /** What was read back to them, whole, just now. */
  second?: ReadBack
  /** All that they said themselves in this talk, a line for each time. */
  theirs?: string
  /** What they said to this before their yes, that was more than a yes or a no. */
  last?: string
  /** Told when their yes was to a question that did not hold what would go: that is asked, with it. Nothing: what they had said last was not in it either. */
  onAsked?: (order: { agents: string[]; words: string; decision?: string } | undefined, d?: Decision) => void
  /** What they said is an order of its own, and [open] still waits for their yes (newOrder.ts). */
  newOrder?: NewOrder & { open: string }
  /** What waits for their yes as they speak, and whom it is for. */
  open?: { agents: string[]; words: string }
  /** Told when what was to go cannot be taken back, and they have not said yes to the whole of it: they are asked. */
  onSecond?: (second: Second) => void
  /** What may belong to an order that goes: they are asked that behind it, or behind the question about it. */
  alsoAsks?: Array<Pick<Second, 'agents' | 'words'>>
  /** Told of an order that waits as they are being asked about its agent: it is not dropped without a word. */
  onWaits?: (order: Pick<Second, 'agents' | 'words'>) => void
  /** Told when the line does not say which question it is, as one from before an update: they are asked it again. */
  onBroke?: (decision: Decision, why: string) => void
  /** Told when an idea's order holds more than they heard, with whom they gave it to. */
  onUnheard?: (decision: Decision, to?: string) => void
  /** Told when an answer names something else as well: it is asked whether it is to this one. */
  onOther?: (decision: Decision) => boolean | void
  /** Told when an order rests on a word that may have been heard wrong: it goes once they said yes to it. */
  onShaky?: (order: { agents: string[]; message: string; words: string }) => boolean | void
  /** Told when their words would end a whole project, and nobody had put that to them: they go once they said yes to it. */
  onEnding?: (order: { agent: string; words: string; decision?: string }) => boolean | void
  /** Whether each of these is to be told now (settled.ts), asked once for the same words. */
  settled?: Map<string, Promise<Settled>>
  /** That, of what stood before them: what they said to it is not asked of anew in the words that code makes of it. */
  toldNow?: Settled
  /** The model was told that a message of its held what they had put right. */
  putRight?: true
  /** A name that nobody has in what they asked, and the agent it was taken for: the answer says whom it is about. */
  misheard?: { as: string; agent: string }
  /** Their order as the model first wrote it, which said no more than "them" of what another agent had: it is asked for the thing by its name. */
  lacks?: { of: string; to: string[] }
  /** What the reader made of their words to a question of Chief's own, where it had said nothing in time before. */
  readLate?: Reading
  /** Told when an agent is not to hear of it now, or nobody can tell whether it is: nothing is sent. [option]: the way they may have meant. */
  onHeld?: (how: 'hold' | 'later' | 'unsure', held: { agents: string[]; decision?: string; option?: number; message?: string; words: string }) => void
  /** Whether an order for an agent is in their words (orders.ts), asked once for the same words. */
  holdsOrder?: () => Promise<boolean | undefined>
  /** An order that did not go, as the judge took their words for undecided: it is never lost without a word, they are asked for just that. */
  leftOpen?: { agents: string[]; message: string }
  /** They were asked for just that a moment ago: the judge does not hold it a second time. */
  isAskedBack?: (agents: string[], message: string) => boolean
  /** Which of an agent's open questions a place in a list or a yes of theirs is to (whichOpen.ts): those it may be, where nobody can tell. */
  whichFor?: (agents: string[]) => Decision | Decision[] | undefined
  /** Whose matter is being talked of (matter.ts). */
  matter?: () => string[] | undefined
  /** Whose order of these seconds they put right, naming nobody. */
  rights?: () => string | undefined
  /** Whether [message] is the order that went to another in these seconds, and they say that it is for [agent]: tells that other to stop, and whether it is to go to [agent] still. 'asks': it may be for somebody else. */
  moves?: (agent: string, message: string) => Promise<((turn: Turn) => Promise<boolean>) | 'asks' | 'stays' | undefined>
  /** They are asked whether [agent] is to have [message]; [first]: who had it, and has to stop then. */
  onMove?: (agent: string, message: string, first?: true) => void
  /** The short question that Chief had last put for one of theirs. */
  askedShort?: { of: string; said: string }
  /** What they said a bare no to, and Chief has not asked again since. */
  turnedDown?: ReadonlySet<string>
  /** What Chief had read out in the question before the last one, and has asked to send once more. */
  wasSaid?: string
  /** They were asked which, and it is this one. */
  isOf?: string
  /** Told of those: nothing is sent, and they are asked which. */
  onWhichOpen?: (its: Decision[]) => void
  /** Told when they left it open which agent an order is for: they are asked. */
  onWhich?: (message: string, /** Whom their words may mean, and how many of them. */ some?: { agents: string[]; n: number }) => void
  /** Told when an order is for many: it goes once they said yes to that. */
  onCrowd?: (order: { agents: string[]; message: string; words: string }) => void
}

/** The words of [message] that mean something, and its numbers, that nobody said in [talk]. */
function unsaid(message: string, talk: string): ReturnType<typeof figures> {
  const known = [...new Set(content(talk))], counted = new Set(figures(talk).map(({ is }) => is))
  // "Takes" and "take" are one, whatever their stems are.
  const isKnown = (one: string): boolean => known.some((word) => word === one || (Math.min(word.length, one.length) > 2 && (word.startsWith(one) || one.startsWith(word))))
  return figures(message).filter(({ word, is }) => !(is !== undefined && counted.has(is)) && (/\d/.test(word) || !content(word).every(isKnown)))
}
/** What they call the telling itself. */
const TELLING = new Set('tell telling told say send sending sent pass know knows hear hears mention share answer reply yourself us secret quiet nói báo gửi nhắn biết kể trả bảo lộ hé riêng kín mình'.split(' '))
/** What one answer may look up. Asked for the token limit, it searched 45 times in 44 s and never answered (2026-12-29). */
const MOST_LOOKS = 2
/** So many of an agent's messages are looked through for what was said last. */
const LAST_READ = 30
/** So often may a turn try what is refused. The model gave the same two reasons a reason each, 22 times, and they waited for nothing (2026-12-30). */
const MOST_REFUSED = 4
/** The tools that only look something up. */
export const LOOKS = ['read_agent', 'search', 'look_back'] as const
/** Nothing that it tries now is sent. */
export const isRefusedOut = (turn: Turn): boolean => (turn.refusals ?? 0) >= MOST_REFUSED
/** Nothing more is looked up for this answer. */
export const looksNoMore = (turn: Turn): boolean => turn.isLate === true || (turn.looks?.length ?? 0) >= MOST_LOOKS

/** `why` goes back to the model. [over]: they have answered it at another computer of theirs, or one of the agents that asked it together has changed.
 *  [unsaid]: an idea's order holds more than they heard, and that is said back first. */
export type Delivered = { ok: true; sent: Sent[]; /** Whom they named too, and who got nothing. */ left?: string[]; /** What they called that one, where it was no name. */ leftAs?: string } | { ok: false; why: string; over?: 'elsewhere' | 'changed'; unsaid?: true; /** The very agent that Chief had asked about is no longer there. */ isClosed?: true }
/** What they were told of [d], and said of it: an idea's order is held against this. */
export const toldOf = (d: Pick<Decision, 'spoken'>, turn: Pick<Turn, 'before' | 'earlier' | 'heard'>): string => [d.spoken, turn.before, turn.earlier, turn.heard].filter(Boolean).join(' ')

export interface Delivery {
  /** Something goes right now, and nobody knows yet what becomes of it. */
  isSending?(): boolean
  /** They speak of the telling itself, in a word that the question has not, or of who asked it. */
  speaksOfTelling(turn: Turn, d: Decision): boolean
  /** Whether these are to hear now of what they say to [asks], that was put to them. */
  settled(turn: Turn, to: readonly string[], asks: { question: string; options: readonly string[] }): Promise<Settled>
  /** Warnings use the same judge as orders. */
  readonly lasts?: Lasts
  /** What their yes to a short question about this would not send yet: it cannot be taken back, or an idea's order says more than they heard. Chief
   *  asks for the whole of it at once then, and they are asked once and not twice. [option] of [decision], or [words] for [agents]. */
  whole(turn: Turn, what: { decision: string; option: number; to?: string } | { agents: string[]; words: string }): Promise<Second | undefined>
  /** What code understood them to choose of what they were just asked: the agent gets that option in full. */
  choose(turn: Turn, option: number): Promise<Delivered>
  /** An order of theirs that [agent] had and did not do goes once more, as it was. Not where it cannot be taken back, or nobody can say so in time: they are asked. */
  remind(turn: Turn, order: { agent: string; words: string }): Promise<Delivered>
  /** A question of theirs, as they put it, goes to who may know it. Nothing that has anything done goes so. */
  ask(turn: Turn, question: { agents: string[]; words: string; /** They said themselves to ask it: "what about a gold edge?" is a question then. */ isWanted?: true }): Promise<Delivered>
  /** They hand it to somebody: that is their answer, in their own words (hands.ts). */
  handOver(turn: Turn, decision: string): Promise<Delivered>
  /** An idea of Chief's own, and they give it to [agent]: that is their yes, and that one gets it. */
  entrust(turn: Turn, decision: string, agent: string): Promise<Delivered>
  /** One that Chief took for them goes another way: as [option], or as their own words. It is their answer from then on. */
  change(turn: Turn, decision: string, more: { option?: number; words?: string }): Promise<Delivered>
  /** They let go of what they were asked: its agent has one line that it is not needed. */
  letGo(turn: Turn, decision: string): Promise<Delivered>
  /** [agent] does what was asked of them: the one that asked has one plain line of that, and waits no more. */
  handedTo(turn: Turn, decision: string, agent: string): Promise<Delivered>
  /** What the model says they chose, held to what they said. */
  decide(turn: Turn | undefined, input: { decision: string; option?: string | number; words: string; reason?: string; /** The model's own doubt that it heard them right. */ clear?: boolean }): Promise<Delivered>
  /** Asks now what [tell] asks of an order before it goes: whether it can be taken back, and what the agent has to know of the rest. They may still be speaking, so nothing goes by it. It
   *  counts once, for that very order in this turn; without an answer it is asked again. */
  ahead(turn: Turn | undefined, input: { agents: string[]; message: string; words: string }): void
  /** The same of [option] of [d], which is what they seem to choose: whether it can be taken back. */
  aheadOf(turn: Turn, d: Decision, option: number): Promise<void>
  /** An order of theirs, to whom the model of the talk says: it holds the whole talk, and code has no opinion on whom they mean. */
  tell(turn: Turn | undefined, input: { agents: string[]; /** [agents] are ids, as code kept them: a name may be another's by now. */ isById?: true; message: string; words: string; /** Their own words for whom it is for. */ who?: string; /** Their own words that they want to hear it before it goes. */ readBack?: string; /** Those are of a rule of theirs: they said them another time. */ isRule?: true; /** The plan they just asked the agent to wait on. */ warning?: string; /** They said yes to how many get it. */ isSure?: true; /** They ordered it a moment ago, and say only that it is for another: no judge finds an order in that. */ isMoved?: true }): Promise<Delivered>
  /** The same words once more, to those they did not reach: they said yes to that. */
  again(turn: Turn, all: Again[]): Promise<Delivered>
  /** They take back what [agents] have already, or put it right (Turn.corrects): that is their order, and these are told so in [words]. */
  takeBack(turn: Turn, agents: string[], words: string): Promise<Delivered>
  /** What [run] sends is one thing: once it is begun all of it goes, though they speak on. */
  uncut<T extends Turn>(turn: T, run: (turn: T) => Promise<Delivered>): Promise<Delivered>
}
/** What was asked of an order before it goes. Undefined: nobody could say. */
interface Checks { /** What was asked. */ of: string; says: Promise<boolean | 'blind' | undefined>; shown: Promise<string | undefined>; weighed: Weighed }
/** Whether a message is what they want now (fits.ts), and for each it goes to whether it is open which agent they mean (which.ts). Undefined: nobody could say in time, which holds nothing back in the second. */
interface Weighed { /** What was asked. */ of: string; how: Promise<Fit | undefined>; opens?: Promise<boolean[] | undefined> }
/** Words that did not reach an agent. */
export interface Again { agent: string; text: string; decision?: string; /** It surely never got there, and may the next time: no other goes again by itself. */ mayAgain?: true
  /** It never went, and nobody has judged it: with their yes these words of theirs are heard anew, for this agent and none of [notTo]. */ words?: string; notTo?: string[]; /** What of those was doubted. */ unsure?: string[] }


/** An order, or an answer, that has not gone yet: to whom, as the model or code named them, and in what words of theirs. */
export interface ToGo { agents: string[]; words: string; message?: string }

const no = (why: string): Delivered => ({ ok: false, why })
/** "No, the designer can do it tomorrow.", "No, maybe the designer." A wait of its own before whom they mean, or of the first alone ("I don't mean Kite, …"), is none. */
const isNotNow = (heard: string): boolean => /(?:^| )(?:maybe|perhaps|might|may|never|already did|has already|think|guess|wait|hold on|hang on|don t|do not|(?<!who )can t|(?<!who )cannot|not sure|tomorrow|tonight|later|có lẽ|chắc|đợi|khoan|đừng|mai)(?= |$)/u.test(plain(heard.replace(/^((?:no|oh|ah|sorry)?[\s,.!]*)(?:wait|hold on|hang on|đợi|khoan)(?:\s*[,.!…]+\s*|$)/iu, '$1').replace(/(?:^|[\s,.!]+)(?:i )?don['’]t (?:mean|let) (?!(?:the|a|an|my|our|that|this) )[^,.!]*[,.!]/giu, ' ')))
const STAYS = 'That is another thing for the order that just went, and no other agent. Code sends it to the one that has it: call nothing, and write <say></say>.'
const ASKS_WHOM = 'That is for another than the one that got it, and may be said to somebody else. Nothing was sent: they are asked. Call no tool, and say nothing.'
const CALLED_OFF = 'They called that off, or it went already. Nothing was sent, and they know so: say nothing about it.'
/** What puts something to them where it would have gone. */
const WHICH_ONE = (now: string): string => `"${now}" does not say which agent they mean, and nothing before it does. Nothing was sent: they are asked which one.`
const NOT_TO_THEM = (heard: string, names: string[]): string => `"${heard}" is to somebody else, and not to ${names.join(' or ')}. Nothing was sent. Tell the one that they named, in their words.`
const NAMES_ANOTHER = (heard: string, id: string): string => `"${heard}" names an agent, and ${id} is the question of another. Nothing was sent: they are asked which.`
const WHICH_OPEN = (heard: string): string => `"${heard}" says a place or a yes, and that agent has more than one question open. Nothing was sent: they are asked which.`
/** How an agent says that it waits for what it has asked. */
const WAITS_FOR_IT = 'wait waits waiting still need needs pick answer choice call decision reply word hear tell let know want ready go ahead continue once chờ đợi cần câu trả lời chọn quyết định ý kiến cho biết'
const wordsOfOne = (d: Decision): string => `${d.topic ?? ''} ${d.question} ${d.spoken} ${d.options.join(' ')}`
const CHOOSES = 'it s its still your you i m we re for on just so and or which what do want would like prefer pick choice call answer decision a an the one way color colour kind type waiting wait please then vẫn đang còn chờ đợi cần em anh chị mình muốn thích chọn màu kiểu loại cái nào là hay hoặc gì vậy thì ạ nhé'.split(' ')
const TURNS_IT = /(?:^| )(?:go(?! (?:with|for|ahead|on))|throw|toss|skip|drop|remove|delete|leave out|leave off|avoid|cut|stop|lose|reject|cancel|discard|without|not|bỏ|xóa|xoá|loại|hủy|huỷ|không|tránh)(?= |$)/u
/** [text] has them choose between the very same as [d] does, in other words: "It's still your pick: green or white?". No way more, and nothing else that it is for. */
const sameChoice = (d: Decision, text: string): boolean => {
  // To the letter: to "Plan B or plan C?" their "Plan A" is no answer, and "Which should go?" and "Did they run on staging?" ask for something else.
  const ways = d.options.map((one) => plain(bareOption(one)).replace(/^(?:the|an?) /u, '')), words = plain(text).split(' '), known = new Set([...plain(wordsOfOne(d)).split(' '), ...CHOOSES])
  // Asked which to skip, "which do you want?" is the other way round.
  if (TURNS_IT.test(plain(d.question)) !== TURNS_IT.test(plain(text)) && !/(?:^| )(?:still (?:your|needs? your|waiting for your) (?:pick|choice|call|answer|decision)|vẫn (?:chờ|cần) (?:anh|chị|em|mình) (?:chọn|trả lời|quyết))(?= |$)/u.test(plain(text))) return false
  return ways.length > 1 && new Set(ways).size === ways.length && ways.every((way) => way !== '' && !isYesOrNo(way) && ` ${words.join(' ')} `.includes(` ${way} `)) && !/^(?:(?:so|and|ok|okay) )*(?:did|does|do|was|were|is|are|has|have|had|can|could|will) /u.test(words.join(' ')) && words.every((word) => known.has(word))
}
/** "Now the gate.", right before the same two ways: that is of another thing. "The hinges are on." and "A cricket is clearer, rain is softer." are none: with real models 9 of 12 picks were refused for those (2027-01-01). */
const TURNS_TO = /^(?:(?:ok|okay|so|and|well|rồi) )*(?:now|next|then|as for|about|for|on to|another|also|one more|bây giờ|giờ|tiếp|tiếp theo|còn|về|với) |(?:^| )(?:is|are|comes?) next(?= |$)|(?:^| )(?:another|other) (?:question|thing|one|matter)(?= |$)/u
const turnsTo = (d: Decision, text: string): boolean => {
  const said = plain(text), ways = new Set(d.options.flatMap((one) => content(one))), known = new Set(content(wordsOfOne(d)))
  if (!content(text).some((word) => !known.has(word))) return false
  return TURNS_TO.test(`${said} `) || (said.split(' ').length <= 3 && !content(text).some((word) => ways.has(word)))
}
/** It says what it is for, and not only the ways: "the door" of "Should the door be green or white?". */
const saysOfWhat = (d: Decision, text: string): boolean => { const ways = new Set(d.options.flatMap((one) => content(one))), its = new Set(content(`${d.topic ?? ''} ${d.question}`).filter((word) => !ways.has(word))); return its.size === 0 || content(text).some((word) => its.has(word)) }
/** [d] took the place of [was], and asks for the very same: what they pick for the one is for the other. */
export const asksAnew = (was: Decision, d: Decision): boolean => {
  const ways = (one: Decision): string => one.options.map((option) => plain(bareOption(option))).sort().join('|')
  return was.agent === d.agent && was.options.length > 1 && ways(was) === ways(d) && [d.question, d.spoken].every((asks_) => asksSame(was.question, asks_) || asksSame(was.spoken, asks_) || sameChoice(was, asks_))
}
const ASKS: ReadonlySet<string | symbol> = new Set<keyof Turn>(['onUnread', 'onEither', 'onUnclear', 'onAsked', 'onSecond', 'onBroke', 'onUnheard', 'onOther', 'onShaky', 'onEnding', 'onCrowd', 'onWhich', 'onWhichOpen', 'onHeld'])
/** Whom that is about, by what it was told: a decision, an order, or the agents. */
const aboutWhom = (told: unknown[]): string[] => told.flatMap((one) => {
  if (Array.isArray(one)) return one.filter((id) => typeof id === 'string')
  const { agent, agents = [], also = [] } = (one && typeof one === 'object' ? one : {}) as { agent?: string; agents?: string[]; also?: Array<{ agent: string }> }
  return [...(agent === undefined ? [] : [agent]), ...agents, ...also.map((other) => other.agent)]
})
/** [turn], that knows of whom they are asked in it: what was put to them waits for their answer, whichever tool is called after it. */
const heeding = (turn: Turn): Turn => { const its = heeded.get(turn) ?? heedingOf(turn); heeded.set(turn, its); return its }
/** One for each turn: what is remembered of a turn is found again at its next call. */
const heeded = new WeakMap<Turn, Turn>()
/** In these the model has heard that their words may give it to all: once is enough. */
const hadAll = new WeakSet<Turn>()
const heedingOf = (turn: Turn): Turn => new Proxy(turn, { get: (of, key): unknown => {
  const its: unknown = Reflect.get(of, key)
  return typeof its !== 'function' || !ASKS.has(key) ? its : (...told: unknown[]): unknown => {
    const became: unknown = its(...told)
    // They were asked just that before, and are not asked again.
    if (became !== false) of.putTo = new Set([...(of.putTo ?? []), ...aboutWhom(told)])
    return became
  }
} })
const isAskedOf = (turn: Turn, agents: string[]): boolean => agents.some((id) => turn.putTo?.has(id))
const WAITS_FOR_THEM = 'They are being asked about that agent just now, and nothing more goes to it before they answer. Nothing was sent: call no tool for it again.'

/** So many orders of one breath are asked about ahead: each is up to five small questions to the model at once. */
const MOST_AHEAD = 4
/** What the model hears of a message that is not what they want now (fits.ts). */
const NOT_SO: Record<Exclude<Fit, 'so'>, { is: string; then: string }> = {
  more: { is: 'says more than they did, or something else. They said:', then: 'Write the order again with what they said, no more and no less, or ask them.' },
  against: { is: 'is the opposite of what they want, or gives that agent back what they only told of it. They said:', then: 'If they ordered something, write it again with what they said, no more and no less, or ask them. If they only told you something, answer that in one short sentence of your own, and offer to send nothing.' },
  before: { is: 'is an order from before, and nothing that they bring up now:', then: 'Answer what they say now.' },
  empty: { is: 'says no more than to whom:', then: 'Write what they want it to do, or ask them that.' },
}
const areSame = (some: readonly string[], others: readonly string[]): boolean => new Set(some).size === new Set(others).size && some.every((id) => others.includes(id))
/** They order it in these very words now: whatever a reader takes it for, that is none from before. */
const ordersNow = (heard: string, message: string): boolean => {
  const said = ` ${plain(heard)} `, at = said.indexOf(` ${plain(message)} `)
  return at >= 0 && isOrder(heard) && !/ (?:not|never|don t|stop|without|không|đừng|khỏi|chưa)(?: to)?$/u.test(said.slice(0, at))
}
/** "Should I ask Docs to delete that?": their yes was to a thing that nobody had named (2027-01-01). [act]: the order, with no more of the thing than "that". */
const UNNAMED = (act: string, isFinal = true): string => `"${act}" does not say what, and ${isFinal ? 'that cannot be taken back' : 'that agent does not know it'}. Nothing was sent. If the thing is clear from what you two just said, call tell again at once: their own verb, and the name of the thing in place of "that" or "them", and nothing else added. ${isFinal ? 'If it is not clear, guess nothing, and' : 'It is the one that the order fits. Only where two things fit it alike, or nobody named any,'} ask only that: "${whichThingSaid(act).replace(/^\[\w+\] /u, '')}"`
/** All that run, as the tool has it. */
const EVERYONE = 'everyone'
/** And so many get it with their yes to that. */
const MOST_OF_ALL = 100
const PLAN_CHARS = 240

/** The agent's text must stay within Chief's one pair of quotes, on a single line. */
function planQuote(plan: string): string {
  const text = plan.replace(/[\p{Quotation_Mark}\p{Bidi_Control}\p{Cc}`]/gu, ' ').replace(/\s+/gu, ' ').trim()
  const letters = Array.from(text)
  return letters.length <= PLAN_CHARS ? text : letters.slice(0, PLAN_CHARS - 1).join('').trimEnd() + '…'
}

/**
 * What an agent reads as the answer to its question. It heard nothing of the talk, so it gets the choice in full, the question
 * as the person heard it, and all they said, whatever part of that the model took ("only for the US" had lost its "not Europe
 * yet"; "okay do that" told it nothing). [first] is the option, or their own words when those say it. One of two titles that they
 * chose goes without the "No," that Chief's question gave it: "the second one" had reached an agent as 'No, "A bowl for the cold days"' (2026-12-30).
 */
export function answerText(d: Pick<Decision, 'spoken'> & { options?: string[]; how?: Decision['how'] }, first: string, heard: string, advice?: string, /** What was said since the question was put: "Yes." to another question of Chief's tells the agent nothing. */ since: ReadonlyArray<{ heard: string; said: string }> = []): string {
  if (d.options?.includes(first) && /^(?:no|không)\s*[,:–-]\s*["“«]/iu.test(first) && !saysNot(heard) && !isYesOrNo(heard)) first = bareOption(first)
  const isAll = plain(first) === plain(heard), all = heard.trim()
  // In their own words it is all they said, to its last full stop.
  // A yes, or "until Friday", is to what Chief said it would do: whoever reads them has to know that. A yes to a no that was read back is not told of: it would read as the answer.
  return `${isAll && all.startsWith(first) && !d.options?.includes(first) ? all : first}\n\nThat is my answer to "${d.spoken}"${d.how === 'auto' ? ' It stands over what Chief gave you for me.' : ''}${advice ? ` Chief had added: "${advice}"` : ''}${isAll || (saysNot(first) && isBareYes(heard)) ? '' : ` What I said aloud to Chief: "${heard}"`}${since.length ? `\n${sinceSaid(since, MOST_SINCE)}` : ''}`
}

/** So many exchanges since the question an agent reads with their own words. */
const MOST_SINCE = 2

/** All they said for it, over two breaths. */
const aloudOf = (earlier: string | undefined, heard: string): string => (earlier ? `${earlier} … ${heard}` : heard)
/** The same words, by which an early answer counts: the recognizer may close the last sentence only as it is over. A question, or words that trail off, are others. */
const unclosed = (said: string): string => said.replace(/(?<![.!?…])[.!](?=$|"\)$)/u, '')
/** What is about to go, as a key by its words. */
const keyOfGoing = (going: ReadonlyArray<{ chosen: string }>): string => JSON.stringify(going.map((one) => ({ ...one, chosen: unclosed(one.chosen) })))

/** Where every word was doubted (heard.ts `isAllDoubted`). */
const GARBLED = (heard: string): string => `Some words of "${heard}" may be missing. Nothing was sent. Ask them to say it once more.`
/** A question that asks for something to be done as well: "Can you delete it?", "Is it done, and if so, send it?". */
const HAS_DONE = / (?:please|(?:can|could|will|would) (?:you|it)|and|then|if|giúp|giùm|dùm|hãy|làm ơn|được không|nhé|nha|thì|nếu) /u
/** "Chạy lại thì mất bao lâu?", "What happens if it fails?": neither "thì" nor "if" makes an order of these. */
const ASKS_OF_IT = /(?<=^ .*) thì(?= (?:mất|hết|tốn|bao|có (?:sao|gì|mất|ảnh)) )|(?<=^ what (?:happens|would happen|will happen|breaks|changes)) if(?= )/gu
/** "Why not turn the backup off for it?" has something done, and is offered, with all that guards an order. */
const SUGGESTS = /^ (?:(?:and|so|but|okay|ok|then|well|vậy|thế|thì) )*(?:why not|why don t|why doesn t|why can t|how about|what about|what if|(?:should|shall|could|can|may) (?:we|i|you|it|they)|let s|sao (?:\S+ )?không|hay là|hay mình) | thì sao $/u
const SAYS_REST = /and the rest as you said it|và phần còn lại như vừa nói/u
/** Nothing but a yes. */
export const isBareYes = (words: string): boolean => (isYes(words) && isYesOrNo(words)) || agrees_(words)
/** How sure the reader has to be that it is a yes: of 30 real ones all but one were at 0.99 and more, "if you say so" at 0.7, "thôi thì cũng được" at 0.95. Less will do where they say yes, or that act, themselves. */
const SURE = 0.98, SURE_SAID = 0.9
/** "Whatever you think", "sao cũng được", "tùy": they leave it to whoever asks. "Fine, whatever." was read as a yes with no doubt at all. "Yes, whatever it takes." is one. */
const SHRUGS = /(?:^| )(?:whatever(?! (?:it|they|he|she|we|happens|is in))|(?:as|do what|what) you (?:think|like|want|wish|prefer)|if you (?:want|like|must|insist|think so|say so)|your pick|you know best|meh|(?<=^ ?)why not|(?:sao|gì|thế nào|kiểu nào) cũng (?:được|ok|tốt)|(?:tùy|tuỳ)(?! (?:chỉnh|chọn|biến))|theo (?:ý )?(?:em|chief|bạn|cậu))(?= |$)/u
export const isUnsure = (words: string): boolean => doubts(words) || SHRUGS.test(plain(words)) || leavesIt(words) || handsOver(words)
const BESIDE = /(?:^| )(?:and|then|và|rồi) (.+)$|^(.+) (?:too|also|as well|nữa)$/u, NOT_BESIDE = /^(?:then |and )*(?:thanks?(?: you)?|cảm ơn|cám ơn|be quick|hurry(?: up)?|quickly|do it|go ahead|that s (?:it|all)|xong)(?= |$)/u
/** "Make it three tins, not four." puts something in the place of what was read back, and had got "That wasn't a clear yes". "Make it so." is a yes. */
const MAKES_IT = /^(?:(?:no|yes|yeah|ok|okay|oh|wait|sorry|actually|well|then|please|không|à|ờ|thôi) )*(?:(?:make|change) (?:it|that|them|this)(?: to)?|(?:đổi|sửa)(?: lại)?(?: thành)?|(?:let s |we ll )?(?:make|do) (?:only|just)) (?!(?:so|happen|quick|fast|now|snappy)(?: |$))\S/u
const NOT_WHAT = /(?:^| )(?:not|instead of|rather than|không phải|chứ không(?: phải)?|thay vì) (?:the |a |an )?(\S+)/u
/** "Add a wide brush to that too." is one thing more in the same order. */
const ADDS = /^(?:(?:oh|yes|yeah|ok|okay|and|also|then|please|actually|ừ|à|và|rồi) )*(?:(?:add|include) (?!(?:it|that|this|them|nothing)(?: |$))\S.*|(?:put|have) \S.* (?:in|on|to|with) (?:it|that|there)(?: (?:too|as well|also))?|thêm (?:cả |vào )?(?!(?:nó|đó|gì)(?: |$))\S.*|.* (?:and also|also|and) (?:tell|ask) (?:it|them|him|her) \S.*)$/u
export const amends = (words: string, question: string): boolean => MAKES_IT.test(plain(words)) || (ADDS.test(plain(words)) && !isQuestion(words)) || (saysWhat(words) && hasAll(question, NOT_WHAT.exec(plain(words))?.[1] ?? '\u0000'))
/** Their answer to what was read back in [question] is more than a yes or a no: a limit to it, another time, or another act beside it or in its place. */
export const changesIt = (words: string, question = ''): boolean => {
  const rest = limitOf(words) ?? '', [, behind, before] = BESIDE.exec(plain(rest)) ?? [], beside = behind ?? before ?? ''
  return limitsIt(words) || yesIn(words, question)?.is === 'limit' || saysWhatStays(words, question) || amends(words, question) || (saysWhen(words) && !isBareYes(words) && !hasAll(question, afterYes(words))) || otherAct(words, question) || (beside !== '' && !NOT_BESIDE.test(beside) && !hasAll(question, beside))
}
/** "Yes?", "Right?": a yes alone that asks. It may be to anybody, and sends nothing that cannot be taken back, whoever reads it. */
export const asksBack = (words: string): boolean => /\?\s*$/u.test(words) && (isBareYes(words) || /^(?:is )?(?:that|it)(?: s)? (?:right|correct)$|^(?:đúng|phải)(?: (?:rồi|vậy|thế))? (?:không|hả|chưa|à)$/u.test(plain(words)))
/** Whether [words] are a yes that nobody can doubt, to what was read back to them in [question] and cannot be taken back: nothing else sends that. [chance]: how sure the reader is that they are one. "Right?" asks back, and "Mm-hm." may be anybody's: that is one only by the reader's word (2027-01-01). */
export const isSureYes = (words: string, question = '', chance = 0): boolean => !isUnsure(words) && !changesIt(words, question) && !(isLedByAnswer(words) && !isQuestion(words) && yesIn(words, question) === undefined) && (isBareHum(words) ? chance >= SURE_SAID : asksBack(words) ? false : isBareYes(words) || chance >= (isYes(words.split(/[\s,.!]/u)[0]!) || lastingOf(words) !== undefined ? SURE_SAID : SURE))
const POINTS = /(?:^| )(?:it|its|that|this|them|those|these|they|everything|all|both|rest|nó|chúng|đó|đấy|này|kia|hết|tất cả|cả|mọi)(?= |$)/u, ACTS = new Set(content('pay delete remove erase publish post send release launch share give open turn cancel buy order now please today dollar dollars euro euros pound pounds cent cents đô đồng nghìn triệu thanh toán trả xoá xóa đăng gửi mở tắt huỷ hủy mua đi luôn nhé'))
/** An order that nobody takes back says the very thing it is about, by its name and not as "it", and a payment its sum: whoever hears it read once knows all that would go. */
export function saysAllOfIt(words: string, agents: string[] = []): boolean {
  const kind = lastingOf(words, agents)
  return kind !== undefined && !POINTS.test(plain(words)) && content(words).some((word) => !ACTS.has(word) && !/\d/.test(word)) && (kind !== 'pay' || /\d/.test(words))
}
/** They were asked that a moment ago, and said neither yes nor no. */
const AGAIN = 'they were asked just that, and this is what they said to it. Ask them in other words what is to go to which agent, or do what they said before that.'

/** "No, keep it closed.": a no, whatever is ordered behind it. */
const leadsNo = (one: string): boolean => isNo(one) || /^\s*(?:no|nope|nah|không|thôi)\s*(?:[,.!–-]|$)/iu.test(one)
/** Whether the yes or no that [message] begins with is in [heard]: "Open it.", "Tell Site to go ahead." All that stands behind it is theirs then, and neither has a "not" that the other lacks. [name] is what they called its agent. */
export function isTheirYes(message: string, heard: string, name?: string): boolean {
  const behind = afterYes(message), rest = (behind === message ? message.replace(/^\s*(?:no|nope|nah|không|thôi)(?=[\s,.!–-]|$)[\s,.!–-]*/iu, '') : behind).replace(/\p{L}+n['’]t(?=\s)/giu, 'not')
  const part = name === undefined ? plain(heard) : ` ${plain(partOf(heard, name))} `.replace(` ${plain(name)} `, ' ').trim().replace(/^(?:(?:tell|ask|let|have|bảo|nói|nhắn|kêu|cho|that|is|to|là|rằng) )+(?=.)/u, '')
  const theirs = new Set(content(part)), its = content(rest)
  return (isYesOrNo(part) && isNo(part) === leadsNo(message)) || (its.length > 0 && its.every((word) => theirs.has(word)) && saysNot(rest) === saysNot(part))
}

/** "Until six", to "Open it tonight?": whether that is a yes nobody has said, and "not in Europe" is no "Keep it closed". To "until when?" it is the answer,
 *  and what an option says itself is that option. */
export const isOnlyLimit = (d: Decision, heard: string): boolean => !isIdea(d) && isLimitAlone(heard) && takesYes(questionsIn(d.spoken) || d.question) && !d.options.some((option) => shares(heard, option))
/** One of them is left out. */
const LIMIT_TO = /(?:^| )(?:not|no|never|except|but|without|trừ|không|đừng|chưa)(?= |$)/u
/** One of them, and not which: "Dollars for the second one.", "only the first one, dollars". "Go for it." is no such thing. */
const FOR_ONE = /(?:^| )(?:(?:only|just) (?:for |to |in |on )?(?:one|(?:the )?(?:first|second|third|last|other|former|latter|that|this) (?:one|agent))(?= |$)|(?:for |to |in |on )?one of (?:them|those|the two)(?= |$)|(?:for|in|on) (?:the )?(?:first|second|third|last|other|former|latter|that|this) (?:one|agent)(?= |$)|for (?:one|(?:the )?(?:first|second|third|last|other|former|latter)|him|her)(?= |$))|(?:^| )(?:cho |chỉ )(?:(?:cái|con|đứa|bên|thằng) (?:đầu|thứ|kia|này|đó|sau|cuối)(?: \p{L}+)?|một|nó)(?= |$)/u
const TO_ONE = /(?:^| )to (?:the )?(?:first|second|third|last|other|former|latter|that|this) (?:one|agent)$/u
/** "Tell Docs to print the mat. No, the map.": whose order the last of it puts right. */
function rightedIn(agents: ChiefAgent[], heard: string): string | undefined {
  const all = sentences(heard), last = all.at(-1) ?? '', before = all.slice(0, -1).join(' '), named = mentioned(agents, before).filter(({ score }) => score >= NAMED)
  return named.length === 1 && rightsOrder(last, before) && !mentioned(agents, last).length ? named[0]!.agent.id : undefined
}
/** Who had an order so shortly before has it, where they give the same to one more. Later it may be to do once more. */
const JUST_HAD_MS = 2 * 60_000
/** What goes to [agent], a half question of theirs with what it is of, and an order that only points with what Chief had just told them. Of a question before them only where it is that agent's own: nobody
 *  hears of another's. Who only said yes got it as Chief had put it. */
function ofIts(turn: Turn, agent: string, text: string, agents: ChiefAgent[]): string {
  const { asked, heard, before, talk, sent } = turn
  const [first = '', ...more] = text.split('\n\n'), isOwn = asked && !isIdea(asked) && isOpen(asked) && [asked, ...asked.also ?? []].some((one) => one.agent === agent)
  if (isOwn) return first.endsWith('?') && sentences(first).length === 1 ? [withWhatOf(first, asked), ...more].join('\n\n') : text
  const last = talk?.at(-1), has = last?.sent?.some((one) => one.agent === agent), isNew = last?.t !== undefined && Date.now() - Date.parse(last.t) < JUST_HAD_MS
  if (isYes(heard)) return text
  const was = isNew && !asked && !turn.second && !questionsIn(before ?? '') ? putRightOf(first, (last.sent ?? []).flatMap((one) => (one.agent === agent && one.ok && one.went && !one.answers && !isChange(one.went) ? [one.went.split('\n\n')[0]!.trim()] : []))) : undefined
  if (was && !isQuestion(first) && isPutRight(heard) && !isPutRight(last!.heard)) return [first, putsRight(was), ...more].join('\n\n')
  const each = eachIn(agents, heard), names = handles(agents), nameOf = (id: string): string => names.get(id) ?? 'another agent'
  const beside = typeof each === 'object' ? each.each.filter((one) => !one.agents.includes(agent)).map((one) => ({ name: namesSaid(one.agents.map(nameOf), 'en'), words: one.words })) : []
  const same = sameAs(first, beside.length || !isNew ? beside : (last?.sent ?? []).flatMap(({ agent: id, ok, went }) => (ok && went && id !== agent ? [{ name: nameOf(id), words: went }] : [])))
  if (same) return [first, same, ...more].join('\n\n')
  // What is of themselves is no agent's: "Your blood test is fine." went along with "Fix it." (2027-01-01). "Falcon changed the loan page." is this one's own.
  const were = [last?.heard, last?.said, before].filter(Boolean).join(' ')
  if (has || (isOfThemselves(were) && !mentioned(agents, were, () => true).some((one) => one.score >= NAMED && one.agent.id === agent))) return text
  const isOfOther = toldOfAnother(turn, agent, agents)
  // The second sentence of theirs to it in the same breath is of the first.
  const goes = last?.sent?.length || isOfOther || namesIt(first, heard, before) || sent.some((one) => one.agent === agent) ? first : withWhatBefore(first, before)
  const what = goes === first && isNew && !isOfOther ? justBefore(first, last) : undefined
  return [goes, ...(what ? [what] : []), ...more].join('\n\n')
}
export function openDelivery({ reader, decisions, devices, trace = untraced, lasts, needs, picks, asWritten = (d) => d, fits = async () => 'so', settles = async () => 'send', isOpen: isOpenTo = async () => false }: { reader: Reader; decisions: Decisions; devices: Devices; trace?: Trace; /** A decision in its agent's own words, where [decisions] has it in the language they talk in (inTheirs.ts). */ asWritten?: (d: Decision) => Decision; /** Asked where the words of it say nothing. Without it, the words alone tell. */ lasts?: Lasts; /** Asked where they said more than the order. Without it, the agent reads all of it. */ needs?: Needs; /** Asked whether one that they name to "Which one?" is the one they pick. Without it, it is. */ picks?: Picks; /** Whether a message is what they want an agent to get now (fits.ts). Undefined: nobody could say. Left out, each is. */ fits?: (written: Written, signal: AbortSignal) => Promise<Fit | undefined>; /** Whether they want it told now (settled.ts). Left out, they always do. */ settles?: (wanting: Wanting, signal: AbortSignal) => Promise<Settled>; /** Whether they left it open which agent they mean (which.ts). Left out, they never do. */ isOpen?: (picked: Picked, signal: AbortSignal) => Promise<boolean> }): Delivery {
  const send = async (turn: Turn, agent: string, whole: string, { decision, about }: { decision?: string; about?: About } = {}): Promise<Sent> => {
    // "Tell Shop to use the blue cones.": Shop gets what it is to do, and not that somebody is to tell it so.
    const name = reader.agent(agent)?.name, text_ = name === undefined ? whole : orderTo(whole, name)
    const [first = '', ...rest] = text_.split('\n\n'), own = about?.option ? first : ownWordsFor(reader.agents(), first, [agent]), text = own === undefined ? undefined : own === first ? [first, ...rest].join('\n\n') : own
    const who = handles(reader.agents()).get(agent) ?? 'an agent', since = Date.now()
    const step = trace({ kind: 'sent', title: `Sending to ${who}`, from: [turn.step], agent, ...(decision && { decision }), in: text_ })
    // Whoever sends it: nobody gets an order that calls another by its name. What is its own in it goes, or nothing (2027-01-02).
    if (text === undefined) {
      const sent: Sent = { agent, text: text_, ...(decision && { decision }), ok: false }
      trace({ kind: 'sent', title: `Nothing was sent to ${who}`, from: [step], agent, code: ['an order for another agent stood in it, and what is its own could not be told'] })
      turn.sent.push(sent)
      return sent
    }
    // Listen will read these words as the person's own; they are, but not typed.
    for (const words of [text, ...(about?.option ? [about.option] : [])]) decisions.sending(agent, words)
    const machine = reader.agent(agent)?.machine
    turn.goes = true
    turn.onSending?.()
    const came = await devices.send({ agentId: agent, text, ...(machine && { machine }), ...(decision && { decision }), ...(about && { about }), ...(turn.stopsBy !== undefined && turn.stopsBy === whole.split('\n\n')[0] && { stops: true as const }) }).catch((): Awaited<ReturnType<Devices['send']>> => ({ ok: false }))
    // It rests, and that is what they wanted: whether it took the words behind that is nothing to ask them about.
    const answer: typeof came = came.stop === 'over' && !came.ok ? { ok: true, stop: came.stop } : came
    const sent: Sent = { agent, text, ...(decision && { decision }), ok: answer.ok === true, ...(answer.ok && answer.held && { held: true }), ...(answer.ok && answer.asks && { asks: true as const }), ...(!answer.ok && answer.unknown && { unknown: true as const }), ...(!answer.ok && answer.again && { mayAgain: true as const }), ...(answer.id && { id: answer.id }), ...(!answer.ok && answer.over && { over: answer.over }), ...(!answer.ok && answer.reason && { reason: answer.reason }), ...(answer.stop && { stop: answer.stop }), ...(answer.inApp !== undefined && { inApp: answer.inApp }) }
    turn.sent.push(sent)
    trace({
      id: step, ms: Date.now() - since, title: sent.stop ? `${who} ${sent.stop === 'over' ? 'has stopped' : 'did not stop, and is at work still'}` : sent.asks ? `${who} asks something first, and gets it after that` : sent.held ? `${who} is busy, and gets it when its turn ends` : sent.ok ? `${who} took it` : `${who} did not take it`,
      code: [sent.ok && !sent.held ? 'the agent took it, so "sent" may be said and the light turns green' : sent.held ? 'it is held, so "sent" is not said yet' : `so "sent" is not said${sent.reason ? `: ${sent.reason}` : ''}`],
    })
    return sent
  }
  const quotedIn = ({ heard, earlier }: Turn, words: string): string | undefined => theirWords(heard, words) ?? (earlier ? theirWords(earlier, words) : undefined)
  /** Why nothing may be sent now, or the person's own words for it. */
  const theirs = (turn: Turn | undefined, words: string): { ok: true; turn: Turn; words: string } | { ok: false; why: string; /** The words are no part of what they said. */ isUnsaid?: true } => {
    if (!turn || turn.signal.aborted) return { ok: false, why: 'Nobody is talking to you now, so nothing was sent.' }
    if (turn.isGuess) return { ok: false, why: 'They have not finished speaking, so nothing was sent.' }
    if (takenBack(turn.heard, turn.table === undefined ? undefined : decisions.get(turn.table))) return { ok: false, why: `They took it back: "${turn.heard}". Nothing was sent.` }
    const quoted = quotedIn(turn, words)
    return quoted === undefined ? { ok: false, isUnsaid: true, why: `They did not say that, so nothing was sent. words is a part of what they just said: "${turn.heard}"` } : { ok: true, turn, words: quoted }
  }
  const ours = (): string[] => reader.agents().map((agent) => agent.name)
  /** One reader told what they mean by it, and that is done. */
  const isRead = ({ read, heard }: Turn): boolean => read !== undefined && read.of === heard && read.is !== 'else' && read.is !== 'later'
  /** Their yes to what was read back to them. An answer in their own words is none, and neither is one that the reader only took for the likeliest. */
  const isSecondYes = (turn: Turn): boolean => isPlainly(turn) && (turn.read !== undefined && turn.read.of === turn.heard ? turn.read.isSure === true : isSureYes(turn.heard, turn.before))
  const isForAnother = (turn: Turn, rest: string): boolean => whomTold(rest, reader.agents()).some((agent) => !turn.second?.agents.includes(agent))
  /** A yes, and in all they said nothing beside it that they were not read: the talk may have taken a part of their words for it. */
  const isPlainly = (turn: Turn): boolean => (turn.read?.is === 0 && turn.read.of === turn.heard) || isBareYes(turn.heard) && (turn.whole === undefined
    || isYesAlone(turn.whole, turn.before ?? '', (rest) => isForAnother(turn, rest))
    || !!(turn.second && turn.isOffered && turn.earlier && hasAll(turn.before ?? '', turn.earlier) && repeatsLimit(turn.whole, turn.earlier)))
  /** Their yes is to a question with a limit of theirs in it, and [goes] has it not: they are asked again, with their own words for it. */
  const forgetsLimit = (turn: Turn, goes: string, d?: Decision, to: string[] = []): boolean => {
    if (turn.last === undefined || isRead(turn) || !isBareYes(turn.heard) || !forgets(withoutWhom(turn.last), turn.before ?? '', goes, `${d ? `${d.question} ${d.options.join(' ')}` : ''} ${wordsOfNames(reader.agents(), turn.last, turn.before ?? '').join(' ')}`)) return false
    if (!d) {
      const words = [goes.trim().replace(/[.!…]+$/u, ''), limitOf(turn.last) ?? afterYes(turn.last)].join(', ')
      turn.onSecond?.({ key: keyOf(to, words), agents: to, words })
      return true
    }
    const agents = isIdea(d) ? [turn.put?.to ?? d.agent] : sidesOf(turn, d).map(({ agent }) => agent)
    turn.onSecond?.({ key: keyOf(agents, turn.last, d.id), agents, words: turn.last, decision: d.id })
    return true
  }
  /** A yes sends only what the question itself said, whoever wrote it. [isNo_]: it leaves all as it is. */
  const isAsked = (turn: Turn, goes: { agents: string[]; words: string; decision?: string }, d?: Decision, picked: number | null = null): boolean => {
    const question = turn.before ?? ''
    // Of an idea all that was said goes, so nothing can be missing in the question.
    if (turn.isChiefs || isRead(turn) || (d && isIdea(d)) || !isBareYes(turn.heard) || !question.includes('?')) return true
    // What was read back is what goes, word for word: nothing of it is weighed again by the words of their yes.
    const { second } = turn
    if (second && goes.agents.every((agent) => second.agents.includes(agent)) && isSecond(turn, { key: keyOf(second.agents, d && picked !== null ? d.options[picked]! : goes.words, d?.id), agents: second.agents, words: goes.words })) return true
    const option = d && picked !== null ? d.options[picked]! : undefined
    if (option !== undefined && (picked === d!.no || isResting(option))) return true
    // "Not that one, the other one." is all in "Sunny at the gate, yes?".
    if (option !== undefined && turn.put?.option === picked && saysTheOther(turn.last ?? '')) return true
    // "Wait, not blue.", and "Shall I tell Docs: white instead?" says all of it. So does "Stop Docs?".
    if ((isChange(goes.words) || turn.stopsBy === goes.words) && !holdsLimit(turn.last ?? '')) return true
    const asks = questionsIn(question) || question, isWhom = turn.last !== undefined && asksOnlyWhom(asks, `${turn.last} ${ours().join(' ')}`)
    // "Did you mean Site and Docs?", to "tell the first two to keep their notes short": the order is theirs, and "your notes" are the same.
    if (isWhom && !d && goes.agents.length && areSame(goes.agents, namesIn(reader.agents(), asks).named)) {
      const its = withoutWhom(turn.last!), own = (words: string): string => plain(words).replace(/(?:^| )(?:their|they|them|its|it|your|you)(?= |$)/gu, ' ').trim()
      if (stands(own(goes.words), own(its), ours()) && !leavesOut(its, goes.words, ours())) return true
    }
    // "No, the other one.": whom it is for, and that stands in it by its name.
    if (!d && turn.last !== undefined && goes.agents.length === 1 && reader.agents().some(({ id }) => otherMeant(turn.last!, id, reader.agents()) === goes.agents[0])) return true
    // "Oh no, sorry." says nothing that would have to stand in it.
    if (turn.last !== undefined && !startles(turn.last) && leavesOut(turn.last, question, wordsOfNames(reader.agents(), turn.last, question))) { turn.onAsked?.(undefined, d); return false }
    if (forgetsLimit(turn, d && option !== undefined && !isIdea(d) ? option : d ? `${goes.words} ${turn.earlier ?? ''}` : goes.words, d, goes.agents)) return false
    if (d && option !== undefined) {
      // Read back whole just now, and in other words than its own where its agent cannot see what it asks.
      if (turn.second?.key === keyOf(goes.agents, option, d.id)) return true
      // Its own question, or one that says no more than that, and does not turn it round. In another language no word of it can be looked for.
      const known = new Set(content(`${d.question} ${d.spoken} ${option} ${d.order ?? ''} ${ours().join(' ')}`))
      if (isIdea(d) || hasAll(question, d.question) || hasAll(question, questionsIn(d.spoken) || d.spoken) || tongueOf(question) !== tongueOf(d.spoken)) return true
      const bare = (words: string): string => plain(words).replace(/(?:^| )(?:đúng không|phải không|được không|không|chưa|hả)$/u, '')
      if (saysNot(bare(asks)) === saysNot(`${bare(d.question)} ${option}`) && (stands(option, asks) || content(asks).every((word) => known.has(word)))) return true
      turn.onAsked?.({ agents: goes.agents, words: '' }, d)
      return false
    }
    // "Shall I ask Mail?" holds the question they had just asked, and the end of a whole project was put to them by its name (ending.ts).
    if ((isQuestion(goes.words) && offersToAsk(asks)) || endingIn(goes.words)) return true
    // "Is that for Docs?", "The kitchen?": the question adds nothing to what they have just said but whom it is for. That goes, to those it names, whole or as the model wrote it.
    // A yes to "Garden or Shop?" says neither.
    const isEither = goes.agents.length === 1 && namesIn(reader.agents(), asks).named.length > 1
    if (isWhom && !isEither && turn.last !== undefined && (plain(turn.last) === plain(goes.words) || (stands(goes.words, turn.last, ours()) && goes.agents.every((id) => mentioned(reader.agents(), asks).some(({ agent }) => agent.id === id))))) return true
    // Of a long order the question says only how it begins, and that the rest is as they said it.
    if (SAYS_REST.test(question) ? saidIt(goes.words, turn.theirs ?? '') : stands(goes.words, question, ours())) return true
    // "Shall I send it to Docs?", right behind the question that had all of it.
    if (turn.wasSaid !== undefined && plain(turn.wasSaid) === plain(goes.words)) return true
    turn.onAsked?.(goes)
    return false
  }
  const NOT_NOW = 'They do not want that agent to hear of it now. Nothing was sent, and what it asked stays open. Say so, short, and call no tool for it.'
  const NOT_LATER = 'They want that agent told another time, and you cannot do that by yourself. Nothing was sent: they are asked whether it is to go now. Never say that you will send it then.'
  const STILL_OPEN = 'They have not decided: they think aloud, lean to one, or want to know more. Nothing was sent, and it stays open. Talk on with them about just that, short, and call no tool that sends it. Never say that anything was sent.'
  const NOT_ASKED = 'Their yes was to a question that did not hold all that would go. Nothing was sent: they are asked.'
  const isSecond = (turn: Turn, it: Second): boolean => turn.second?.key === it.key && isSecondYes(turn)
  /** What the model offers was read whole as it was made: that is enough for a mere question to an agent, that has nothing done. */
  const onlyAsks = (words: string): boolean => /^[^?]*\?$/u.test(words.trim()) && sentences(words).length === 1 && !HAS_DONE.test(` ${plain(words)} `) && lastingOf(words, ours()) === undefined
  /** "Bakery could call Mia." "Shall I tell Bakery: call Mia?" "Yes.": that is the whole of it already, in their own words, and a fresh yes. */
  const isReadBack = (turn: Turn, it: Second): boolean => !turn.currentFact && (!turn.isChiefs || onlyAsks(it.words) || (turn.isOwnVoice === true && plain(turn.earlier ?? '') === plain(it.words) && saysAllOfIt(it.words, ours()))) && turn.isOffered === true && turn.earlier !== undefined && isSecondYes(turn) && hasAll(turn.earlier, it.words) && hasAll(turn.before ?? '', it.words)
    && it.agents.every((agent) => hasAll(turn.before ?? '', reader.agent(agent)?.name ?? agent))
  const askLimit = (turn: Turn, d: Decision): Delivered => {
    turn.onAsked?.({ agents: [d.agent], words: turn.heard, decision: d.id }, d)
    return no(`"${turn.heard}" is a limit, and they have not said yes to ${d.id}. Nothing was sent: it is read back to them.`)
  }
  /** What they wrote to it last, and what it said last. */
  const lastsOf = async (agent: ChiefAgent): Promise<{ wrote?: string; told?: string }> => {
    const all = await reader.read(agent.id, { limit: LAST_READ }), of = (from: 'person' | 'agent'): string | undefined => all.findLast((one) => one.from === from)?.text
    return { wrote: of('person'), told: of('agent') }
  }
  /** The others that they had to do with last, the newest first. */
  const othersThan = (agent: ChiefAgent): ChiefAgent[] => reader.agents().filter(({ id, state }) => id !== agent.id && state !== 'gone').sort((a, b) => b.personAt.localeCompare(a.personAt)).slice(0, OTHERS)
  /** What a message to [to] is weighed by: all that was said before it, and what went to whom. */
  const writtenOf = (turn: Turn, to: readonly ChiefAgent[], message: string): Written => {
    const names = handles(reader.agents()), lines = turn.talk ?? [], { before } = turn
    return {
      past: [...lines.map((one) => ({ heard: one.heard, said: one.said, went: (one.sent ?? []).flatMap(({ agent, ok, went }) => (ok && went ? [{ to: names.get(agent) ?? agent, message: went }] : [])) })), ...(before && lines.at(-1)?.said !== before ? [{ heard: '', said: before }] : [])],
      said: aloudOf(turn.earlier, turn.heard), to: to.map((agent) => names.get(agent.id) ?? 'that agent').join(', '), message,
    }
  }
  /** Where Chief had asked which one, they stand on that agent's question, or mean those just spoken of, nobody asks them which. */
  const isPointed = (turn: Turn, to: readonly string[]): boolean => {
    if (turn.earlier !== undefined || (turn.asked !== undefined && to.includes(turn.asked.agent))) return true
    if (to.length === 1 && justOf(reader.agents(), { heard: turn.heard, ...talkOfWhom(turn) }) === to[0]) return true
    const them = themIn(reader.agents(), { heard: turn.heard, ...talkOfWhom(turn) })
    return to.length > 0 && to.every((id) => them.includes(id))
  }
  /** All that they said, without what code put to it. */
  const saidIn = (turn: Turn): string => aloudOf(turn.earlier, turn.whole ?? turn.heard)
  const settledIn = (turn: Turn, to: readonly string[], of: Pick<Wanting, 'asks' | 'message'>): Promise<Settled> => {
    const { past, to: names } = writtenOf(turn, to.flatMap((id) => reader.agent(id) ?? []), ''), wanting = { past, said: saidIn(turn), to: names || 'that agent', ...of }, key = JSON.stringify({ ...wanting, said: unclosed(wanting.said) }), all = turn.settled ??= new Map(), known = all.get(key)
    if (known) return known
    const form = of.message === undefined || to.length !== 1 ? undefined : wantsOf(wanting.said, reader.agents())
    const asked = settles({ ...wanting, ...(form?.agent === to[0] && form && { isOrdered: async () => await turn.holdsOrder?.() }) }, turn.signal).catch(() => 'unsure' as const)
    all.set(key, asked)
    // Nobody could tell in time, and there is time still: it is asked once more as that was all they said.
    if (turn.isGuess) void asked.then((how) => { if (how === 'unsure' && turn.isGuess) all.delete(key) })
    return asked
  }
  /** "Dùng lại phông cũ nhé. Phông đó tên gì?": by the question in it the whole was taken for undecided, and the order went to nobody (2026-12-31). */
  const orderIn = (message: string): string => sentences(message).filter((one) => !one.endsWith('?')).join(' ') || message
  const asksOf = ({ question, options }: { question: string; options: readonly string[] }): Pick<Wanting, 'asks'> => ({ asks: { question, options } })
  /** They said one of its options and nothing beside it, or a yes or a no: there is nothing in that about whom to tell. */
  const isAlone = (turn: Turn, options: readonly string[] = []): boolean => { const said = plain(turn.whole ?? turn.heard); return isYesOrNo(said) || isBareYes(said) || options.some((one) => plain(one) === said || plain(bareOption(one)) === said) }
  /** A no, a wait, or that it is not needed is the answer itself, and changes nothing: it is held back only where they speak of the telling, in a word that the question has not. */
  const isOfTelling = (turn: Turn, d: Decision): boolean => { const its = new Set(plain(`${d.question} ${d.spoken}`).split(' ')), said = plain(turn.whole ?? turn.heard); return said.split(' ').some((word) => TELLING.has(word) && !its.has(word)) || [d, ...d.also ?? []].some(({ agent }) => ` ${said} `.includes(` ${plain(reader.agent(agent)?.name ?? '')} `)) }
  const weighedBy = (written: Written, to: readonly ChiefAgent[], isShown: boolean): string => JSON.stringify([{ ...written, said: unclosed(written.said) }, isShown, to.map((agent) => [agent.id, reader.agent(agent.id)?.last, othersThan(agent).map(({ id }) => id)])])
  /** Both are asked in the same moment. */
  const weigh = (turn: Turn, to: readonly ChiefAgent[], message: string, isShown: boolean): Weighed => {
    const written = writtenOf(turn, to, message), { past, said } = written, names = handles(reader.agents()), nameOf = ({ id }: ChiefAgent): string => names.get(id) ?? 'that agent'
    return {
      of: weighedBy(written, to, isShown), how: fits(written, turn.signal).catch(() => undefined),
      ...(!isShown && { opens: Promise.all(to.map(async (agent) => isOpenTo({ past, said, to: nameOf(agent), ...await lastsOf(agent), others: othersThan(agent).map(nameOf) }, turn.signal))).catch(() => undefined) }),
    }
  }
  /** Whether [it] waits for a second yes: this one is to something else, or is no plain yes. */
  const waits = (turn: Turn, it: Second): boolean => {
    if (isSecond(turn, it) || (lastingOf(it.words, ours()) !== undefined && isReadBack(turn, it))) return false
    turn.onSecond?.(it)
    return true
  }
  /** What the model said of the last order, asked again of just that one: it is not of two minds between Chief's question and their yes to it. */
  let judged: { of: string; says: boolean | 'blind' } | undefined
  /** What it was asked as they paused. */
  let foreseen: { of: string; says: ReturnType<Lasts> } | undefined
  // "Shall I go ahead?" is asked by many: what they wrote before it is what it is about.
  const ofGoing = (going: Going): string => JSON.stringify([going.d?.question, going.d?.spoken, going.chosen, going.wrote, going.isLeft, going.isNamed])
  const judge = async (going: Going, signal: AbortSignal, early?: Checks['says']): ReturnType<Lasts> => {
    const of = ofGoing(going)
    if (judged?.of === of) return judged.says
    const says = await early ?? (foreseen?.of === of ? await foreseen.says : undefined) ?? await lasts!(going, signal)
    if (says !== undefined) judged = { of, says }
    return says
  }
  /** The same of what no word of it tells: the model is asked, and where it cannot say in time they are. */
  const mayWait = async (turn: Turn, it: Second, going: Goes, early?: Checks['says']): Promise<string | undefined> => {
    // "Only the ones from May", said back, tells nothing of what is deleted: there the whole is read back all the same.
    const isTheirs = !going.some(({ isNamed }) => isNamed) || lastingOf(it.words, ours()) !== undefined
    if (!lasts || isSecond(turn, it) || (isTheirs && isReadBack(turn, it))) return undefined
    // A no to that very question is one to sending it, and not asked about for ever.
    if (turn.second?.key === it.key && isYesOrNo(turn.heard)) return 'They said no to it. Nothing was sent.'
    const { says, blind } = await judgeAll(going, turn.signal, early)
    if (turn.signal.aborted) return 'They went on speaking, so nothing was sent.'
    if (says === false) return undefined
    turn.onSecond?.({ ...it, ...(blind && { blind }) })
    return says ? SECOND : 'Nobody could tell in time whether it needs a second yes, so it does, to the whole of it. Nothing was sent: they are asked.'
  }
  /** What goes, once for each agent that asked: each wrote something else before the same question. */
  type Goes = Array<Going & { agent?: string }>
  /** The strictest of them, and which of these agents cannot see what they ask. */
  const judgeAll = async (goes: Goes, signal: AbortSignal, early?: Checks['says']): Promise<{ says: boolean | undefined; blind?: Second['blind'] }> => {
    const each = goes.length === 1 ? [await judge(goes[0]!, signal, early)] : await Promise.all(goes.map((one) => lasts!(one, signal)))
    const blind = goes.flatMap(({ agent }, at) => (each[at] === 'blind' && agent !== undefined ? [agent] : []))
    // Where one asks for something else that needs it, all of it is read back behind that.
    return { says: each.some(Boolean) ? true : each.includes(undefined) ? undefined : false, ...(blind.length && { blind: { who: blind, isAll: !goes.some(({ isNamed }) => isNamed) && each.every((one) => one === false || one === 'blind') } }) }
  }
  /** An order as it is judged. What it left out of their words goes with it all the same, and is looked at. Written in other words, "take the drafts out", it is still what they named: [words], theirs
   *  of this order alone. */
  const orderGoes = (message: string, words: string, all: string, to: readonly ChiefAgent[], isAll = false): Goes => {
    // "Tell Bakery to …" in it had a judge take Bakery for a shop outside, and the order was asked back (2027-01-01).
    const aloud = to.reduce((left, { name }) => orderTo(left, name), righted(all))
    const known = new Set(content(`${message} ${ours().join(' ')} tell ask have let them all bảo nhờ kêu nói cả đám`)), said = aloud.split(/[.,;:!?…]+/u).map((part) => toAgents(plain(part))).join(' ')
    return [{ chosen: isAll || content(said).every((word) => known.has(word)) ? message : `${message} ("${aloud}")`, ...((lastingOf(message, ours()) ?? lastingOf(words, ours())) !== undefined && { isNamed: true }) }]
  }
  /** Of all they said, what each who gets it reads. */
  const shownTo = async (order: { message: string; words: string; to: ChiefAgent[] }, [before, heard]: [string | undefined, string], asks: Needs | undefined, signal: AbortSignal): Promise<string> => {
    const names = handles(reader.agents()), shows = (heard: string): Promise<string> => shownOf({ heard, words: order.words, message: order.message, to: order.to.map(({ id }) => names.get(id) ?? 'that agent') }, asks, signal)
    return aloudOf(...await Promise.all([before && shows(before), shows(heard)]))
  }
  const orderKey = (to: ChiefAgent[], message: string, words: string, aloud: string): string => JSON.stringify([to.map(({ id }) => id).sort(), message, unclosed(words), unclosed(aloud)])
  /** [chosen] of what is asked, with the message each of them asked it in; of an idea its order, and [limit] of theirs with it. */
  const goesOf = async (turn: Turn, d: Decision, chosen: string, { isLeft = false, isNamed = false }: { isLeft?: boolean; isNamed?: boolean } = {}, theirs = ''): Promise<Goes> => {
    if (isIdea(d)) {
      return [{ chosen: [heardOf(turn, d), theirs && !isYesOrNo(theirs) ? theirs : ''].filter(Boolean).join(' '), ...(isNamed && { isNamed }) }]
    }
    return await Promise.all(sidesOf(turn, d).map(async ({ agent, message }) => {
      const last = (await reader.read(agent, { before: message + 1, limit: 1 })).at(-1), wrote = last?.n === message ? last.text : undefined
      return { agent, d, chosen, ...(wrote && { wrote }), ...(isLeft && { isLeft }), ...(isNamed && { isNamed }) }
    }))
  }
  /** The agent whose order they put right, where [message] is written for [agent]: not where they say whom they mean ("No, the designer.": none of that is in the order), nor where it may answer what [agent] asks. */
  const rightsOf = (turn: Turn, agent: string, message: string): string | undefined => {
    const inOne = rightedIn(reader.agents(), turn.heard), is = inOne ?? turn.rights?.(), all = sentences(turn.heard)
    // Behind two orders in a row it may be of the first: where that one had the other, it is the model's pick.
    const hadOne = inOne === undefined && !notThe(turn.heard) && turn.talk?.some(({ t, sent }) => t !== undefined && Date.now() - Date.parse(t) < 3 * STOP_MS && sent?.some((one) => one.agent === agent && one.ok))
    if (is === undefined || is === agent || hadOne || decisions.open().some((d) => d.agent === agent && shares(message, `${d.question} ${d.options.join(' ')}`))) return undefined
    const [words, was] = inOne === undefined ? [turn.heard, turn.talk?.findLast(({ sent }) => sent?.some((one) => one.agent === is))?.sent?.find((one) => one.agent === is)?.went ?? ''] : [all.at(-1)!, all.slice(0, -1).join(' ')]
    return isInOrder(words, message, was) ? is : undefined
  }
  /** Right behind an order that went to one, words without a name had gone to the other whose question was open (2027-01-01). */
  const notBehind = ({ behind, isOffered }: Turn, to: readonly string[]): Delivered | undefined => {
    if (!behind || isOffered || to.every((id) => behind.agents.includes(id))) return undefined
    behind.asks()
    return no('They named nobody, and it may be for the one that has just got an order. Nothing was sent: they are asked. Call no tool, and say nothing of it.')
  }
  const SECOND = 'That is no small thing, so it needs their yes to the whole of it. Nothing was sent: they are asked.'
  /** [run] judges first, and calls what it is given as that is done, right before anything goes. */
  const judging = async (turn: Turn | undefined, its: ToGo, run: (isJudged: () => void) => Promise<Delivered>): Promise<Delivered> => {
    let isJudged = (): void => {}
    const one = new Promise<void>((done) => { isJudged = done }), all = turn && (turn.judged ??= new Map())
    all?.set(one, its)
    try { return await run(() => { all?.delete(one); if (turn) turn.wentAt = Date.now(); isJudged() }) } finally { all?.delete(one); isJudged() }
  }
  /** "… and tell Bakery to do the same": with what that is, from the start, so that it is judged and read back by it. Undefined: nobody can say what that is. */
  const asTheSame = <T extends { agents: string[]; message: string; isById?: boolean; isSure?: boolean }>(turn: Turn | undefined, input: T): T | undefined => {
    if (!turn || turn.isOffered || input.isById || input.isSure) return input
    const to = input.agents.flatMap((one) => { const found = findAgent(reader.agents(), one); return found.ok ? [found.agent.id] : [] }), last = turn.talk?.at(-1), isNew = last?.t !== undefined && Date.now() - Date.parse(last.t) < JUST_HAD_MS
    const message = to.length && to.length === input.agents.length ? theSameFor(reader.agents(), aloudOf(turn.earlier, turn.heard), to, input.message, isNew ? last.sent : undefined) : undefined
    return message === 'unknown' ? undefined : message === undefined ? input : { ...input, message }
  }
  /** One after the other, each alone, what an order for several has for each of them. A yes to all of it is the yes to each part. */
  const eachAlone = async (turn: Turn, input: Parameters<Delivery['tell']>[1], to: string[], each: ReadonlyArray<{ agents: string[]; message: string }>, isJudged: () => void): Promise<Delivered> => {
    const { second, earlier, onSecond } = turn, isRead = second?.key === keyOf(to, input.message), all: Delivered[] = [], asks: Second[] = []
    // They are asked for all of it at once, as the last of it is known.
    if (onSecond) turn.onSecond = (one) => { asks.push(one) }
    try {
      for (const [n, { agents, message }] of each.entries()) {
        if (isRead) turn.second = { ...second!, key: keyOf(agents, message), agents }
        if (turn.isOffered || input.isSure) turn.earlier = message
        // What became of it is said as the last of it is done.
        if (n === each.length - 1) isJudged()
        all.push(await delivery.tell(turn, { ...input, agents, message }))
      }
    } finally { Object.assign(turn, { second, earlier, onSecond }) }
    for (const one of asks) onSecond?.(one)
    const went = all.flatMap((one) => (one.ok ? one.sent : [])), not = all.find((one) => !one.ok)
    if (!not || (!went.length && (isRead || turn.isOffered))) return not ?? { ok: true, sent: went }
    // Behind their yes nobody writes it again: they hear of the one that got nothing. Else the model hears why, and the others have theirs.
    if (!isRead && !turn.isOffered && !input.isSure) return not
    if (!asks.length) for (const [n, { agents }] of each.entries()) if (!all[n]!.ok) turn.sent.push(...agents.map((agent) => ({ agent, ok: false })))
    return { ok: true, sent: went }
  }
  /** It was still being judged as they heard that it had not gone: it went behind that, and once more as they said it again (2026-12-31). */
  const TOO_LATE = 'Their time was up, and they heard that this was not sent. Nothing was sent.'
  let sending = 0
  const once = (turn: Turn, key: string, run: () => Promise<Delivered>): Promise<Delivered> => {
    const before = turn.done.get(key)
    if (before) return before
    if (turn.over?.signal.aborted) return Promise.resolve(no(TOO_LATE))
    turn.underway = (turn.underway ?? 0) + 1
    turn.wentAt = Date.now()
    sending++
    const running = run().finally(() => { turn.underway!--; sending-- })
    turn.done.set(key, running)
    return running
  }

  const onScreen = (d: Decision, { agent, message }: { agent: string; message: number } = d) => onItsScreen(reader, reader.agent(agent), d, message)
  /** What Chief had said that it would do, where these words are to that very question. */
  const advisedTo = ({ table, asked, isOffered }: Turn, d: Decision): Advised['advice'] => (table === d.id && asked?.id === d.id && !isOffered ? asked.advice : undefined)
  /** Nobody else need read that: a yes to what was said back to them, the option's own words, or a plain yes or no right after the question. */
  const isPlain = (turn: Turn, d: Decision, picked: number | null): boolean => turn.isOffered === true || turn.saidTwice === true || (picked !== null && (optionOf(d.options, turn.heard) === picked || plain(bareOption(d.options[picked]!)) === plain(turn.heard)
    || (isYesOrNo(turn.heard) && (turn.put?.option !== undefined || plain(turn.before).includes(plain(questionsIn(d.spoken) || d.spoken))))))
  /** An idea of Chief's own: a yes sends the job, whatever more they said with it. A no is told to nobody, and closes it. What is neither goes nowhere. */
  const ideaGoes = async (turn: Turn, d: Decision, picked: number | null, { said, words, why, same, isOver, to }: { said: string; words: string; why?: string; same?: Again[]; isOver?: true; to?: string }): Promise<Delivered> => {
    const [yes, none] = [d.yes ?? 0, d.no ?? 1], says = saysToIdea(bareWords(said), d, turn.put)
    // Only their own clear yes sends it, whatever the model makes of the rest: "yes, mum" and "yes, but nobody needs that" are asked back. "Right." to
    // "Do it, yes?" is one too.
    const isToBack = turn.put?.option === yes && turn.put.how !== 'view' && picked === yes && says === undefined && !isQuestion(said) && said.split(' ').length <= 3
    // "No, the map first." closed it without a word, for good: a no in words that code does not know is asked back as well.
    const isLeft = picked === none && turn.put?.option !== none && ` ${plain(said)} `.includes(` ${plain(bareOption(d.options[none]!))} `)
    const call = isOver ? none : isRead(turn) ? (picked === none ? none : yes) : to !== undefined || says === 'yes' || isToBack ? yes : says === 'no' || (says === undefined && isLeft) ? none : undefined, reason = why ? theirWords(turn.heard, why) : undefined
    if (call === undefined) {
      await turn.onUnclear?.(d)
      return no(`"${said}" is neither a yes nor a no to ${d.id}, which is your own idea. Nothing was sent. ${says === 'later' ? 'They want it another time: put it off.' : 'Answer what they said, or ask whether you shall have it done.'}`)
    }
    if (call !== yes) {
      decisions.called(d.id, { call, words: said, ...(reason && { reason }) })
      turn.declined = turn.did = true
      turn.onSent?.(words)
      return { ok: true, sent: [] }
    }
    const whom = to ?? turn.put?.to ?? same?.[0]?.agent ?? d.agent
    const sent = await send(turn, whom, same?.find((one) => one.agent === whom)?.text ?? ideaText(d, turn.sinceAsked?.(d) ?? [], said), { decision: d.id })
    const { text: _, decision: __, id: ___, ...kept } = sent
    decisions.called(d.id, { call, words: said, ...(reason && { reason }), sent: [kept] })
    turn.onSent?.(words)
    return { ok: true, sent: [sent] }
  }
  const saysNoTo = (d: Decision, turn: Turn, words: string): boolean => isNoToIt(words, `${d.question} ${d.spoken} ${turn.before ?? ''}`, d.options[leaving(d) ?? -1])
  /** Code reads it as that no by itself: a no at its head, an answer in one's own words, or the words of that option. */
  const readsNo = (turn: Turn, d: Decision, picked: number): boolean => { const { heard } = turn, is = understood(d, heard, turn.put, turn.before, turn.isBack); return beginsNo(heard) || saysNoTo(d, turn, heard) || readsAsAnswer(heard, '') === 'plain' || (typeof is === 'object' && is.option === picked) }
  const isNoLasting = (d: Decision): boolean => d.no !== undefined && lastingIn(d, d.no, ours()) !== undefined
  /** What they heard of an idea: what it asks, and what Chief said of it since. */
  const heardOf = (turn: Turn, d: Decision): string => [questionsIn(d.spoken) || d.question, ...(turn.sinceAsked?.(d) ?? []).map(({ said }) => said)].filter(Boolean).join(' ')
  /** Whether that answer would have something done that cannot be taken back. A no does not, nor what is neither to an idea. */
  /** That option leaves it all as it is. */
  const isLeaving = (d: Decision, option: number): boolean => isResting(d.options[option]!) || (option === d.no && isYesOrNo(d.options[option]!))
  /** "No, 60.", straight to "Pay the bill of 80 euros?": a yes to it with something else in it, and no no. It is as weighty as that is, which nothing in those words tells. It went at once (2027-01-01). */
  const isInstead = (d: Decision, picked: number | null, first: string): boolean => picked === null && !isIdea(d) && d.yes !== undefined && saysInstead(first, `${d.question} ${d.spoken} ${d.options.join(' ')}`, d.options[d.yes]!)
  /** "No, I'll call them first.", "Không, công ty trả khoản đó.": who does or did it stands in it, so it is no order to pay or write. */
  const TELLS_WHO = /^no (?:thanks |thank you )?(?:i|we|they|he|she|it|the \p{L}+|my \p{L}+) |^(?:không|đừng) (?:anh|chị|mình|tôi|họ|nó|công ty|cái|khoản|vợ|mẹ) /u
  /** "No, I still need them.": it goes as they said it, and is asked about by nobody (15 of 67 were, 2027-01-01). One that gives it to another agent is no answer to this one. */
  const isRefusal = (d: Decision, heard: string): boolean => !isIdea(d) && d.yes !== undefined && (lastingOf(heard, ours()) === undefined || TELLS_WHO.test(plain(heard))) && (tellsOfAnother(heard, reader.agents()) || !mentioned(reader.agents(), heard).some(({ agent }) => agent.id !== d.agent)) && refuses(heard, `${d.question} ${d.spoken} ${d.options.join(' ')}`, d.options[d.yes]!)
  /** "Không, em trả luôn đi.": the no before it is to something else, and the act is what they want. */
  const isWanted = (d: Decision, heard: string): boolean => !isIdea(d) && d.yes !== undefined && wantsIt(heard, d.options[d.yes]!)
  const LETS_SEE = /^(?:no )?(?:please )?wait(?: (?:(?:a|one) \p{L}+|please|now|up|there))?$|^(?:không )?(?:khoan|đợi|chờ|từ từ)(?: (?:đã|chút|tí|xíu|một chút))*$|(?:^| )(?:let me (?:think|see|look|check|read|listen)|hold on|hang on|(?:one|a|just a) (?:second|minute|moment|sec)$|(?:để|cho) (?:(?:anh|chị|em|tôi|mình) )?(?:\p{L}+ )?(?:nghĩ|xem|coi|đọc|nghe|kiểm tra|tính))(?= |$)/u
  /** "No, let me think.", "No, wait.": a no for now, and nothing to ask them. It stays open, and they hear that nothing goes. */
  const holdsIt = (turn: Turn, d: Decision): Delivered | undefined => {
    // Where "No, wait" is one of the answers it is that answer.
    if (!isRefusal(d, turn.heard) || !LETS_SEE.test(plain(turn.heard)) || optionOf(d.options, turn.heard) !== undefined) return undefined
    turn.onHeld?.('hold', { agents: sidesOf(turn, d).map(({ agent }) => agent), decision: d.id, words: turn.heard })
    return no(NOT_NOW)
  }
  const isLasting = (turn: Turn, d: Decision, picked: number | null, first: string, to?: string): boolean => {
    if (isIdea(d)) return (to !== undefined || picked === (d.yes ?? 0) || (picked === null && !beginsNo(first))) && lastingOfIdea(d, ours()) !== undefined
    // The end of a whole project was read back to them already (ending.ts).
    if (picked === null && turn.isOffered && endingIn(first)) return false
    // "No, don't delete them." names what would be deleted, and is nothing but a no: read back, the next yes would have turned it round.
    if (picked === null && !isInstead(d, picked, first) && (saysNoTo(d, turn, first) || isRefusal(d, first))) return isNoLasting(d)
    // "No, on Monday" is a yes to it for another day, and "no, just page one" to a part of it.
    if (picked === null && beginsNo(first) && !isInstead(d, picked, first) && !isWanted(d, first) && !saysWhen(afterYes(first)) && !/^(?:just|only|the|this|that one|chỉ)(?= )/u.test(plain(afterYes(first)))) return lastingOf(first, ours()) !== undefined
    return (lastingOf(picked === null ? first : '', ours()) ?? lastingIn(d, picked ?? d.yes, ours()) ?? lastingIn(asWritten(d), picked ?? d.yes, ours())) !== undefined
  }
  /** When they heard it: a yes to what was read back is to the question it was read back of, as they had heard that. */
  const heardAtOf = (turn: Turn, d: Decision): number | undefined => (turn.second?.key.startsWith(`${d.id}|`) ? turn.second.at : undefined) ?? (turn.table === d.id ? turn.tableAt : turn.putAt?.(d.id))
  /** "Yes, only for Docs." is for that one, though the question speaks of the docs too. "Yes, only the docs." may be what to shorten. */
  const isOnlyFor = (said: string, name: string): boolean => new RegExp(`(?:^| )(?:(?:for|cho)(?: only| just)? (?:the (?=${name} (?:one|agent)))?|(?:only|just|chỉ) (?:for |on |cho |the (?=${name} (?:one|agent)))?)${name}(?= |$)|(?:^| )${name} (?:one )?(?:only|alone|thôi)(?= |$)`, 'u').test(said)
  /** Whom of the agents that ask it together their words name: "Dollars for Docs." is no answer for Site. Undefined: nobody of them alone. A name
   *  that is in the question or its options is a part of the answer. */
  const namesOf = (turn: Turn, d: Decision): string[] | undefined => {
    if (!d.also?.length || isIdea(d)) return undefined
    if (turn.only && [d, ...d.also].some(({ agent }) => turn.only!.includes(agent))) return turn.only
    const its = plain(`${d.alone ?? d.question} ${d.options.join(' ')}`), ids = [d, ...d.also].map(({ agent }) => agent)
    const named = [...new Set(mentioned(reader.agents(), turn.whole ?? turn.heard).filter((one) => one.score >= NAMED && ids.includes(one.agent.id) && (!` ${its} `.includes(` ${plain(one.heard)} `) || isOnlyFor(plain(turn.whole ?? turn.heard), plain(one.heard)))).map(({ agent }) => agent.id))]
    return named.length ? named : undefined
  }
  /** Whom it was read back for. "Just archive them for Docs.", to what was read back for both, is for the one that they name. */
  const backOf = (turn: Turn, d: Decision): string[] | undefined => (d.also?.length && !isIdea(d) && turn.second?.key.startsWith(`${d.id}|`) ? turn.second.agents : undefined)
  /** They give the answer to one of them, and do not say which. "The first one." by itself is an option. */
  const isForOne = (turn: Turn, d: Decision): boolean => {
    if (!d.also?.length || isIdea(d) || namesOf(turn, d) || backOf(turn, d)?.length === 1) return false
    const said = plain(turn.whole ?? turn.heard), rest = said.replace(FOR_ONE, ' ')
    // "Dollars to the second one." "Change it to the second one" is an option.
    if (TO_ONE.test(said) && d.options.some((option) => content(option).some((word) => content(said.replace(TO_ONE, ' ')).includes(word)))) return true
    return FOR_ONE.test(said) && !d.options.some((option) => FOR_ONE.test(plain(option))) && (content(rest).length > 0 || isYesOrNo(rest.trim()))
  }
  /** Every agent that waits on it, that they heard of, and that their answer is for. */
  const sidesOf = (turn: Turn, d: Decision): Array<Pick<Decision, 'agent' | 'message' | 'saw'>> => {
    const heardAt = heardAtOf(turn, d), heardOf = (side: { since?: string }): boolean => turn.table !== d.id || heardAt === undefined || side.since === undefined || Date.parse(side.since) <= heardAt
    const named = namesOf(turn, d) ?? backOf(turn, d)
    return [d, ...d.also?.filter(heardOf) ?? []].filter(({ agent }) => named === undefined || named.includes(agent))
  }
  /** Gives the answer to every agent that waits on it, once: [first] is the choice, in full or in their words; [words] the part of
   *  what they said that made it. */
  /** "The second one", with two questions of that agent open, and this one not the last that they heard: nothing goes by that. */
  const isOfAnother = (turn: Turn, d: Decision): Delivered | undefined => {
    // "Mill, yes." is heard as "yes", with whom they call in all of it.
    const all = saidTo(reader.agents(), turn.whole ?? turn.heard), of = all.named.length && all.rest === plain(turn.heard) ? all.heard : turn.heard
    // "Yes, when Mill is done.", "open it, and how is Mill?": that name is in a limit, or in a question of its own.
    const limit = isLimitAlone(of) ? of : limitOf(of) ?? '', heard = of.replace(isCondition(limit) ? limit : '', ' ').split(/[,;]\s*(?=(?:and|và) )/iu).filter((one, at) => !at || !isQuestion(one.replace(/^\S+ /u, ''))).join(', ')
    // "Mill.", to "Does it go to Mill, or to Docs?", is an option of it.
    const said = saidTo(reader.agents(), heard), theirs = [d.agent, ...(d.also ?? []).map(({ agent }) => agent)]
    // "Mill can wait. Honey.": what has no name in it says it by itself.
    const saysIts = !isAnothers(d, said) && sentences(turn.heard).some((one) => !namesIn(reader.agents(), one).named.length && shares(one, d.options.join(' ')))
    if (turn.isOf !== d.id && !isIdea(d) && !hasNameOf(d, reader.agents(), heard) && !saysIts && !tellsOfAnother(turn.heard, reader.agents()) && theirs.every((id) => isFor(said.heard, reader.agents(), id) === false)) {
      turn.onWhichOpen?.([...decisions.open().filter((one) => said.named.includes(one.agent) && !isIdea(one) && !isUntold(one)), d])
      return no(NAMES_ANOTHER(turn.heard, d.id))
    }
    // "Open it tonight?" "Thôi." "Ừ.": the no had met silence, and the yes behind it had it opened. Only asking again, or an answer in full, brings it back.
    if (turn.turnedDown?.has(d.id) && isBareTo(d, said.rest) && !beginsNo(said.rest)) {
      turn.onWhichOpen?.([d])
      return no(NAMES_ANOTHER(turn.heard, d.id))
    }
    if (turn.isOf !== d.id && !turn.isOffered && turn.put?.of !== d.id && !turn.second && !turn.isBack && !isIdea(d) && isBareTo(d, said.rest) && turn.before && !advisedTo(turn, d) && !(turn.askedShort?.of === d.id && plain(turn.before).endsWith(plain(turn.askedShort.said))) && !isAskedIn(d, turn.before, turn.matter?.(), turn.talk?.at(-1)?.heard)) {
      turn.onWhichOpen?.([d])
      return no(NAMES_ANOTHER(turn.heard, d.id))
    }
    const is = turn.isOffered || turn.isOf === d.id ? undefined : turn.whichFor?.([d.agent])
    if (!is || (!Array.isArray(is) && is.id === d.id)) return undefined
    turn.onWhichOpen?.(Array.isArray(is) ? is : [is, d])
    return no(WHICH_OPEN(turn.heard))
  }
  const SAYS_YES = /^(?:yes|yeah|yep|sure|ok|okay|ừ|ừm|có|được|dạ|vâng)(?= |$)/u
  /** That option is what a bare no takes: the no itself, beside a yes the other one, what leaves things as they are, or what they said in those very words. */
  const isTheNo = (d: Decision, at: number, heard: string): boolean => { const option = d.options[at] ?? '', other = d.options.length === 2 ? d.options[1 - at]! : ''; return at === d.no || SAYS_YES.test(plain(other)) || at === leaving(d) || isResting(option) || beginsNo(option) || saysNot(option) || shares(option, heard) }
  const give = (turn: Turn, d: Decision, picked: number | null, { first, heard, words, why, same, isOver, to }: { first: string; heard: string; words: string; why?: string; /** What each was sent before, and did not get. */ same?: Again[]; /** It is not needed any more. */ isOver?: true; /** Whom they give an idea to. */ to?: string }): Promise<Delivered> => once(turn, `decide ${d.id}`, () => judging(turn, { agents: [to ?? d.agent], words: '' }, async (isJudged) => {
    if (turn.notTo?.includes(to ?? d.agent)) return no(CALLED_OFF)
    if (isAllDoubted(turn.heard, turn.unsure)) return no(GARBLED(turn.heard))
    const another = same || isOver ? undefined : isOfAnother(turn, d)
    if (another) return another
    // "Thôi.", "No thanks.": a no by itself chooses nothing but the no, whatever a reader makes of it.
    if (!same && !isOver && picked !== null && !turn.isOffered && turnsDown(d, turn.heard) && !(turn.put?.of === d.id && turn.put.option !== picked) && !isTheNo(d, picked, turn.heard)) {
      turn.onWhichOpen?.([d])
      return no(`"${turn.heard}" is a no, and "${d.options[picked]!}" is none. Nothing was sent.`)
    }
    // It was read as no answer: nothing goes by it, whatever the model takes it for.
    if (!same && !isOver && turn.table === d.id && turn.read?.of === turn.heard && turn.read.is === 'else') return no(`"${turn.heard}" is no answer to ${d.id}. Nothing was sent. Answer what they say.`)
    // "Yes, but only for the team", where Chief had said that it would keep it closed: the agent would read it as the yes to its own question.
    const advice = same || isOver ? undefined : advisedTo(turn, d), its = advice ? { ...d, advice } : d, is = advice && !isRead(turn) && !turn.put && !turn.isBack && !turn.question ? yesTo(its, heard) : undefined
    if (is === 'either') {
      turn.onEither?.(d)
      return no(`"${heard}" may be to ${d.id}, or to what you had said that you would do ("${advice!.said}"). Nothing was sent: they are asked which.`)
    }
    // "Yes, but only after lunch", "yes, tomorrow", to "I'd say Monday": all of it goes as they said it, with what it was to.
    if (is === 'advice') [picked, first] = [null, heard]
    if (!same && !isOver && !isRead(turn) && !isAsked(turn, { agents: [d.agent], words: turn.isOffered && turn.earlier ? turn.earlier : first, decision: d.id }, d, picked)) return no(NOT_ASKED)
    // They may have heard half of it, or none. What they choose by its own words is as clear as ever.
    if (turn.broke && turn.table === d.id && !same && !isRead(turn) && !turn.isOffered && to === undefined && !shares(turn.heard, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`)) {
      turn.onBroke?.(d, 'the line broke since they were asked, and their words do not say what they answer')
      return no(`The line to them broke since they were asked ${d.id}, and "${turn.heard}" may be to anything. Nothing was sent: they are asked it again.`)
    }
    // Its yes is to what they heard: one that joined since then waits on, and is asked for in one breath (decisions.ts).
    const asked = turn.table === d.id, heardAt = heardAtOf(turn, d), sides = sidesOf(turn, d)
    // "Dollars, but not for Docs.", "Dollars for Docs, euros for Site.": which of it is whose is not for code to tell.
    if (!same && !isOver && (isForOne(turn, d) || (namesOf(turn, d) && (LIMIT_TO.test(plain(turn.heard)) || d.options.filter((option, at) => at !== picked && content(option).some((word) => content(turn.heard).includes(word) && !content(d.options[picked ?? -1] ?? '').includes(word))).length > (picked === null ? 1 : 0))))) return no(`${d.id} is asked by more than one agent, and "${turn.heard}" does not say one answer for one of them. Nothing was sent. Ask which answer is for whom.`)
    // Nothing goes on trust: from now on it is the question that they are asked again.
    if (!isIdea(d) && decisions.marked(d.id)) {
      if (isOver) return no(`${d.id} is from before, and does not say which question of its agent's it is. Nothing was sent.`)
      turn.onBroke?.(d, 'its line is from before, and does not say which question of its agent\'s it is')
      return no(`${d.id} is from before, and does not say which question of its agent's it is. Nothing was sent: they are asked it again.`)
    }
    // A plain yes to what was read back sends that, and nothing else, be it ever so harmless.
    // They chose another one, says the second reader: that one is not read back to them as theirs.
    if (picked !== null && !same && !isOver && to === undefined && !turn.second && !isRead(turn) && !isPlain(turn, d, picked)) {
      const read = await turn.reading?.(d), is = read && mostly(read)
      if (typeof is === 'number' && is !== picked && isSame(read!, is)) {
        turn.onUnread?.(d, picked, read!)
        return no(`Read once more, "${heard}" says something else to ${d.id}: ${readingSaid(read!, d.options)}. Nothing was sent: they are asked.`)
      }
    }
    // What cannot be taken back was said to them once, aloud, and they answered that: they are not asked a third time.
    const isHeard = isSecondYes(turn) && turn.second?.key.startsWith(`${d.id}|`) === true
    const isNamed = !same && !isOver && isLasting(turn, d, picked, first, to), isAgain = !same && !isOver && turn.second?.key.startsWith(`${d.id}|`) === true && isPlainly(turn), needsSecond = (isNamed || isAgain) && !isHeard
    const isWeighty = isNamed
    // A no, a wait and an option that leaves it as it is change nothing that would have to be taken back.
    const isChanged = !same && !isOver && (isInstead(d, picked, first) || (picked === null && isWanted(d, first))), isLeft = isChanged ? false : picked === null ? (beginsNo(first) && isResting(first)) || ((saysNoTo(d, turn, first) || isRefusal(d, first)) && !isNoLasting(d)) : isLeaving(d, picked), isIdeasNo = isIdea(d) && to === undefined && picked !== null && picked !== (d.yes ?? 0)
    const isOnlyNo = !isIdea(d) && isNotAdded(d, picked, heard), isNothing = isOnlyNo || (isLeft && isFree(d, picked === null ? first : d.options[picked]!))
    if (needsSecond || (lasts && !same && !isOver && !isNothing && !isIdeasNo && !isHeard)) {
      const agents = isIdea(d) ? [to ?? turn.put?.to ?? (picked === null ? turn.second?.agents[0] : undefined) ?? d.agent] : sides.map(({ agent }) => agent), beside = afterYes(first), isYesAlone = picked === null && isYes(first.slice(0, first.length - beside.length)) && hasAll(`${d.question} ${d.spoken}`, beside)
      // "Yes, but only after lunch", to "I'd say Monday", is read back with Monday in it.
      const limit = is === 'advice' ? limitOf(heard) : undefined, limited = limit === undefined ? undefined : withLimit(d.options[advice!.option]!, limit)
      const what = limited ?? (picked === null ? (isYesAlone && d.yes !== undefined ? d.options[d.yes]! : first) : d.options[picked]!)
      const option = picked ?? (isYesAlone ? d.yes : undefined)
      // Read back with more in it than the option says, it is known by their words (talk/asksBack.ts askSecond): looked for by the option alone, each yes got the very same
      // question again (2026-12-30).
      const theirs = limited ?? (turn.isOffered && turn.earlier ? turn.earlier : heard), byWords = keyOf(agents, theirs, d.id)
      const it: Second = { key: turn.second?.key === byWords ? byWords : keyOf(agents, what, d.id), agents, words: theirs, decision: d.id, ...(option !== undefined && { option }), ...(to !== undefined && { to }) }
      const isSure = isAgain || (isNamed && (isLeft || !lasts)), going = await goesOf(turn, d, isChanged ? `${d.options[d.yes!]!} ("${what}")` : what, { isLeft, isNamed }, theirs)
      if (isSure) { if (waits(turn, it)) return no(SECOND) }
      else { const why = await mayWait(turn, it, going); if (why) return no(why) }
    }
    // Two readers, or none: each wrong send rested on one.
    const goes = isOver ? 'over' : picked ?? 'own', read = same || isRead(turn) || isOnlyNo || isPlain(turn, d, picked) || (isOver && saysDoneBySelf(turn.heard)) ? undefined : await turn.reading?.(d)
    if (read && !isSame(read, goes) && !(to !== undefined && isGiven(read, d.yes ?? 0))) {
      turn.onUnread?.(d, goes, read, to)
      return no(`Read once more, "${heard}" says something else to ${d.id}: ${readingSaid(read, d.options)}. Nothing was sent: they are asked.`)
    }
    // "Circles, but don't tell Shop yet." chooses, and is not to be sent; "I'm leaning towards circles." chooses nothing yet. Neither goes, whoever read it as what.
    // Nor does a no that code sees nothing of, and the reader alone does: "That was my phone, sorry." had gone as "No, wait with it" (2026-12-31).
    const isReadersNo = isLeft && picked !== null && isRead(turn) && !isPlain(turn, d, picked) && !readsNo(turn, d, picked)
    if (!same && !isIdeasNo && !isAlone(turn, d.options) && (!(isOver || isLeft) || isReadersNo || isOfTelling(turn, d))) {
      const judged = (turn.isOffered || turn.table === d.id ? turn.toldNow : undefined) ?? await settledIn(turn, [to ?? d.agent], asksOf(d))
      // To wait with it is that no too. What the judge sees no answer in is asked back, short: "That is far too late."
      const how = !isReadersNo || isOfTelling(turn, d) ? judged : judged === 'open' || judged === 'unsure' ? 'unsure' : 'send'
      if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
      if (how !== 'send') {
        if (how !== 'open') turn.onHeld?.(how, { agents: sides.map(({ agent }) => agent), decision: d.id, ...(picked !== null && { option: picked }), words: saidIn(turn) })
        return no(how === 'hold' || how === 'later' ? NOT_NOW : how === 'open' ? STILL_OPEN : 'Nobody could tell whether they want that sent now. Nothing was sent: they are asked.')
      }
    }
    if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
    let isSending = false
    // Until it is sent they may call it off: "yes", "no wait, keep it closed" had been met with "It is on its way", and nothing went.
    const release = decisions.answering(d.id, () => !isSending && turn.signal.aborted)
    try {
      if (!await devices.take(d.id)) return { ok: false, over: 'elsewhere', why: `They have answered ${d.id} at another computer of theirs. Nothing was sent. Tell them so.` }
      if (await decisions.parted(d.id)) return { ok: false, over: 'changed', why: `One of the agents that asked ${d.id} together has changed. Nothing was sent: each that still waits is asked anew. Tell them so.` }
      // Asking the other computers takes most of a second: "yes, no wait" is said in less.
      if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
      if (turn.over?.signal.aborted) return no(TOO_LATE)
      isSending = turn.goes = true
      isJudged()
      // A question on a screen is answered by one of its options, word for word. When they said more than that, all of it goes
      // into its free answer.
      const alone = picked !== null && first === d.options[picked] && (isYesOrNo(heard) || within(heard, `${first} ${d.spoken}`))
      // All of it, with what led up to it (lead.ts).
      const said = asSaid({ heard, whole: turn.whole })
      const isNamed = picked !== null && content(said).some((word) => content(d.options[picked!]!).includes(word))
      if (isIdea(d)) return await ideaGoes(turn, d, picked, { said, words, why, same, isOver, to: to ?? (needsSecond && picked === null ? turn.second?.agents[0] : undefined) })
      // Its agent reads its own question, and the option as it wrote it.
      const own = asWritten(d), gives = picked !== null && first === d.options[picked] ? own.options[picked]! : first
      const sent = await Promise.all(sides.map(async (side) => {
        const { agent, message, saw } = side, question = await onScreen(d, side), isThere = alone && question?.options.some((one) => plain(one) === plain(gives)) === true
        // Its own line may name what stood there as it came, which was another: then what it asked is told alone, and not found there.
        const screen = question ? { id: question.id, words: askedDigest(question.text, question.options) } : side === d && d.screen ? { words: d.shows ?? '' } : undefined
        const isOther = !question && await isAskedAnew(reader, reader.agent(agent), message)
        const about = { ...await aboutOf(reader, reader.agent(agent), { ...(saw && { saw }), ...(screen && { screen }), until: await knownUntil(d, side, heardAt ?? turn.from, isWeighty) }), ...(isOther && { isOther }), ...(isThere && { option: gives }) }
        return send(turn, agent, same?.find((one) => one.agent === agent)?.text ?? answerText(own, gives, picked === null ? heard : said, isNamed ? undefined : advice?.said ?? turn.offeredAt, picked === null && isRead(turn) ? turn.sinceAsked?.(d) : undefined), { decision: d.id, about })
      }))
      const reason = why ? theirWords(turn.heard, why) : undefined
      // "Yes, but not on Friday" goes in their own words, and is the yes all the same to who counts what they chose.
      const led = picked === null && asked && !turn.question ? [/^[^,.;!?…]+/u.exec(heard)?.[0] ?? '', /^\s*(\p{L}+)(?=[\s,.!–-])/u.exec(heard)?.[1] ?? ''] : []
      const call = picked ?? led.flatMap((words, at) => { const choice = words && (at === 0 || isYesOrNo(words)) ? understood(its, words, turn.put, turn.before, turn.isBack) : undefined; return typeof choice === 'object' && choice.sure ? [choice.option] : [] })[0] ?? null
      decisions.called(d.id, { call, words: said, ...(reason && { reason }), sent: sent.map(({ text: _, decision: __, id: ___, ...one }) => one) })
      // It is in another conversation now: nobody waits for that answer any more.
      for (const one of sent) if (one.over === 'closed' && ![undefined, '', reader.agent(one.agent)?.conversation].includes([d, ...d.also ?? []].find(({ agent }) => agent === one.agent)?.saw?.conversation)) decisions.settled(d.id, one.agent, 'moved_on')
      turn.onSent?.(words)
      return { ok: true, sent }
    } finally { release() }
  }))

  /** Until when Chief knows of what stands there. What was written after they had heard the question counts as well, one after the other, as long as none asks for something
   *  else: "Done: the logo is in.", of what they had answered just before, had the answer to its other question refused, as often as they said it (2026-12-31).
   *  What they typed there themselves, and any word before what [isLasting], counts only once it was read and the question found to wait still (waits.ts). */
  const knownUntil = async (d: Decision, side: { agent: string; message: number }, heardAt: number | undefined, isLasting: boolean): Promise<number | undefined> => {
    if (heardAt === undefined || !side.message) return heardAt
    const still = Date.parse(decisions.get(d.id)?.still ?? '')
    // "I wait for your pick on the tickets." asks for this very one. Any other question of its own, or a word that is not of this one, is another.
    const isOfIt = (text: string): boolean => !asks(text) || asksSame(d.question, text) || sameChoice(d, text) || (!text.includes('?') && text.split(/[,;:–—]\s+|\s+(?:and|but|so|và|nhưng)\s+/u).every((part) => !asks(part) || within(part, `${wordsOfOne(d)} ${WAITS_FOR_IT}`)))
    const isStillIts = (text: string): boolean => {
      const all = sentences(text)
      return all.every((one) => isOfIt(one) && (!asks(one) || asksSame(d.question, one) || !sameChoice(d, one) || all.every((other) => other === one || !turnsTo(d, other))))
    }
    let until = heardAt, isElse = false
    for (const one of await writtenSince(reader, side.agent, side.message, true)) {
      const at = Date.parse(one.at)
      if (!(at > until)) continue
      if (!(at <= still) && !one.program && !decisions.sentByUs(side.agent, one) && (isLasting || one.from !== 'agent')) break
      // "Now the gate.", and "Green or white?" in a message of its own behind it: that is of the gate.
      if (one.from === 'agent' && (!isStillIts(one.text) || (isElse && asks(one.text) && !saysOfWhat(d, one.text)))) break
      if (one.from === 'agent') for (const each of sentences(one.text)) if (!asks(each)) isElse = (TURNS_TO.test(`${plain(each)} `) && turnsTo(d, each)) || (isElse && !saysOfWhat(d, each))
      until = at
    }
    return until
  }
  /** What its agent has written of it. */
  const near = async (d: Decision): Promise<string> => (await reader.read(d.agent, { before: d.message + 1, limit: 6 })).map((message) => message.text.slice(0, 2_000)).join(' ')

  const delivery: Omit<Delivery, 'again' | 'takeBack' | 'uncut' | 'remind' | 'ask'> = {
    speaksOfTelling: isOfTelling,
    async aheadOf(turn, d, option) {
      const chosen = d.options[option]
      if (!lasts || chosen === undefined || isIdea(d) || turn.second || turn.isOffered || turn.signal.aborted) return
      const isLeft = isLeaving(d, option), isNamed = isLasting(turn, d, option, chosen)
      if (isNotAdded(d, option, turn.heard) || (isLeft && isFree(d, chosen))) return
      const goes = await goesOf(turn, d, chosen, { isLeft, isNamed }), of = ofGoing(goes[0]!)
      // Several that asked it together are judged as it goes.
      if (goes.length > 1 || judged?.of === of || foreseen?.of === of || turn.signal.aborted) return
      const its = foreseen = { of, says: lasts(goes[0]!, turn.signal).catch(() => undefined) }
      if (await its.says === undefined && foreseen === its) foreseen = undefined
    },
    async settled(turn, to, asks) { return isAlone(turn, asks.options) ? 'send' : await settledIn(turn, to, asksOf(asks)) },
    async whole(turn, what) {
      const needs = async (going: Goes, isNamed = false) => (lasts ? await judgeAll(isNamed ? going.map((one) => ({ ...one, isNamed })) : going, turn.signal) : { says: isNamed })
      if ('agents' in what) {
        const { agents, words } = what
        return (await needs([{ chosen: words }], lastingOf(words, ours()) !== undefined)).says !== false ? { key: keyOf(agents, words), agents, words } : undefined
      }
      const { option, to } = what, d = decisions.get(what.decision), chosen = d?.options[option]
      if (!d || chosen === undefined || (isIdea(d) && option !== (d.yes ?? 0))) return undefined
      const isLeft = option === leaving(d) || isResting(chosen) || (option === d.no && isYesOrNo(chosen))
      if (isLeft && isFree(d, chosen)) return undefined
      const isWhole = isLeft ? false : isIdea(d) ? lastingOfIdea(d, ours()) !== undefined : (lastingIn(d, option, ours()) ?? lastingIn(asWritten(d), option, ours())) !== undefined
      const { says, blind = undefined } = await needs(await goesOf(turn, d, chosen, { isLeft }), isWhole)
      if (says === false) return undefined
      const agents = isIdea(d) ? [to ?? turn.put?.to ?? d.agent] : sidesOf(turn, d).map(({ agent }) => agent)
      return { key: keyOf(agents, chosen, d.id), agents, words: tongueOf(chosen) === 'vi' ? 'Có' : 'Yes', decision: d.id, option, ...(to !== undefined && { to }), ...(blind && { blind }) }
    },
    async choose(turn, option) {
      const d = turn.table === undefined ? undefined : decisions.get(turn.table)
      if (turn.signal.aborted || !d || !isOpen(d) || d.options[option] === undefined) return no('It is not open any more. Nothing was sent.')
      if (!turn.isOffered && isOnlyLimit(d, turn.heard)) return askLimit(turn, d)
      const held = turn.isOffered ? undefined : holdsIt(turn, d)
      if (held) return held
      // "Tell Shop to use the paper cones." says no more than that option: read back with it, they heard it twice.
      const isJust = !turn.isOffered && !isIdea(d) && takesOne(d.options, turn.heard, reader.agent(d.agent)?.name ?? '') === option
      return give(turn, d, option, { first: d.options[option], heard: isJust ? d.options[option] : turn.heard, words: turn.heard })
    },
    async handOver(turn, decision) {
      const d = decisions.get(decision)
      if (turn.signal.aborted || !d || !isOpen(d) || isUntold(d)) return no('It is not open any more. Nothing was sent.')
      // "Tell Shop to take the lighthouse.", to "The lighthouse, or the harbor?", is that option, and not words of theirs to be read back.
      const takes = turn.isOffered || isIdea(d) ? undefined : takesOne(d.options, turn.heard, reader.agent(d.agent)?.name ?? '')
      const its = takes === undefined ? turn.heard : d.options[takes]!
      return give(turn, d, takes ?? null, { first: its, heard: its, words: turn.heard })
    },
    async entrust(turn, decision, agent) {
      const d = decisions.get(decision)
      if (turn.signal.aborted || !d || !isOpen(d) || !isIdea(d)) return no('It is not open any more. Nothing was sent.')
      return give(turn, d, d.yes ?? 0, { first: turn.heard, heard: turn.heard, words: turn.heard, to: agent })
    },
    async change(turn, decision, { option, words = turn.heard }) {
      const d = decisions.get(decision)
      if (turn.signal.aborted || !d || d.how !== 'auto' || (option !== undefined && d.options[option] === undefined)) return no('It is not one that you took. Nothing was sent.')
      return give(turn, d, option ?? null, { first: option === undefined ? words : d.options[option]!, heard: turn.heard, words: turn.heard })
    },
    async letGo(turn, decision) {
      const d = decisions.get(decision)
      if (turn.signal.aborted || !d || !isOpen(d)) return no('It is not open any more. Nothing was sent.')
      // What would delete or publish is no way to let go of it: "never mind", to "Keep the old photos?", keeps them.
      const undoes = (at: number): boolean => lastingIn(d, at, ours()) === undefined, no_ = leaving(d), off = no_ === undefined || undoes(no_) ? no_ : undoes(1 - no_) && isResting(d.options[1 - no_]!) ? 1 - no_ : undefined, isVi = tongueOf(d.spoken) === 'vi'
      // A question on its screen takes one of its own answers: that may be a no to what protects, which is read back.
      if (off !== undefined && lasts && !isFree(d, d.options[off]!) && await onScreen(d) !== undefined) {
        const agents = sidesOf(turn, d).map(({ agent }) => agent), why = await mayWait(turn, { key: keyOf(agents, d.options[off]!, d.id), agents, words: d.options[off]!, decision: d.id, option: off }, await goesOf(turn, d, d.options[off]!, { isLeft: true }))
        if (why) return no(why)
      }
      return give(turn, d, off ?? null, { first: off !== undefined && await onScreen(d) !== undefined ? d.options[off]! : saysDone(turn.heard) ? (isVi ? 'Việc này giải quyết xong rồi.' : 'This is settled already.') : isVi ? 'Việc này không cần nữa.' : 'This is not needed any more.', heard: turn.heard, words: turn.heard, isOver: true })
    },
    async handedTo(turn, decision, agent) {
      const d = decisions.get(decision), name = reader.agent(agent)?.name ?? ''
      if (turn.signal.aborted || !d || !isOpen(d) || !name) return no('It is not open any more. Nothing was sent.')
      const line = tongueOf(d.spoken) === 'vi' ? `${name} lo việc này.` : `${name} takes care of it.`
      // Their words were weighed as the other one got its order: nobody is asked whether this one needs it still.
      return give(turn, d, null, { first: line, heard: line, words: line, isOver: true, same: [] })
    },
    async decide(turn, input) {
      const all_ = theirs(turn, input.words)
      if (!all_.ok) return all_
      const id = String(input.decision ?? '').trim()
      const before = all_.turn.done.get(`decide ${id}`)
      if (before) return before
      const d = decisions.get(id)
      if (!d) return no(`No decision is called "${id.slice(0, 20)}". Use an id from <waiting>, or tell for anything else.`)
      const other = notBehind(all_.turn, sidesOf(all_.turn, d).map(({ agent }) => agent))
      if (other) return other
      if (isOpen(d) && !isUntold(d) && !all_.turn.isOffered && !isRead(all_.turn) && givesItAway(all_.turn.heard, reader.agents(), d.agent)) {
        const agents = sidesOf(all_.turn, d).map(({ agent }) => agent), it: Second = { key: keyOf(agents, all_.turn.heard, d.id), agents, words: all_.turn.heard, decision: d.id }
        if (!isSecondYes(all_.turn) && waits(all_.turn, it)) return no(SECOND)
      }
      // An order for another agent in the same breath is no part of the answer: all below reads what is left without it.
      const heard_ = all_.turn.isOffered ? all_.turn.heard : theirPart(all_.turn.heard, reader.agents(), d.agent)
      if (!heard_) return no(`"${all_.turn.heard}" is an order for another agent, and no answer to ${d.id}. Its agent was sent nothing. Call tell with it.`)
      const said = heard_ === all_.turn.heard ? all_ : { ...all_, words: theirPart(all_.words, reader.agents(), d.agent) || heard_, turn: new Proxy(all_.turn, { get: (of, key): unknown => (key === 'heard' ? heard_ : Reflect.get(of, key)) }) }
      const { words } = said
      if (isAskedOf(said.turn, [d.agent, ...(d.also ?? []).map(({ agent }) => agent)])) return no(WAITS_FOR_THEM)
      if (!isOpen(d)) return no(d.how === 'typed' ? `${d.id} is closed: they answered it at the keyboard.` : `${d.id} is closed: ${d.how === 'said' ? 'they have already decided it' : 'its agent moved on without it'}. Use tell to say something else to the agent.`)
      const name = reader.agent(d.agent)?.name ?? '', another = isOfAnother(said.turn, d)
      if (another) return another
      // "Tell Shop to use squares for the guest passes." names the agent and what it is told: it goes, whatever came in between, and also where they were not asked. What was said last is for a yes and a bare answer.
      const whole_ = said.turn.heard, called_ = isOrder(whole_) && !saysMany(whole_) ? mentioned(reader.agents(), whole_).filter(({ agent }) => namesIn(reader.agents(), whole_).named.includes(agent.id)) : []
      const ordered = !said.turn.isOffered && called_.length === 1 && called_[0]!.agent.id === d.agent ? partOf(whole_, called_[0]!.heard) : undefined
      if (!said.turn.isOffered && !isUntold(d) && !isIdea(d) && takesOne(d.options, whole_, name) !== undefined) return delivery.handOver(said.turn, d.id)
      const order = ordered === undefined || ordered === whole_ || !saysWhat(ordered) ? undefined : (): Promise<Delivered> => delivery.tell(said.turn, { agents: [d.agent], message: ordered.replace(/^\p{Ll}/u, (first) => first.toUpperCase()), words: whole_ })
      if (isUntold(d) && order) return order()
      if (isUntold(d)) return no(`They have not heard what ${d.id} is about: they were only asked whether they want to hear it, so nothing they say is its answer yet. Nothing was sent. Ask them again whether they want to hear it.`)
      const isRefused = !said.turn.isOffered && isRefusal(d, said.turn.heard)
      const held = isRefused ? holdsIt(said.turn, d) : undefined
      if (held) return held
      if (!isRefused && (doubts(words) || doubts(said.turn.heard) || (!said.turn.isOffered && beforeDoubt(said.turn.heard) !== undefined))) return no(`They are not sure yet: "${said.turn.heard}" is no answer. Nothing was sent. Tell them the one fact that matters most for it, or offer to put it off.`)
      if (!said.turn.isOffered && !isRefused && (said.turn.points !== undefined || asksWhy(said.turn.heard) || asksMore(said.turn.heard) || asksAFact(said.turn.heard) || asksWhyNot(said.turn.heard))) return no(`"${said.turn.heard}" is a question of theirs, and no answer to ${d.id}. Nothing was sent. Answer them.`)
      if (!said.turn.isOffered && saysThere(said.turn.heard)) return no(`"${said.turn.heard}" only says that they hear you, and is no answer to ${d.id}. Nothing was sent. Put the question to them again.`)
      if (!said.turn.isOffered && asksFirst(said.turn.heard, d, reader.agents())) return no(`They ask something first: "${said.turn.heard}". Nothing was sent. Answer that, and put the question to them again.`)
      if (!said.turn.isOffered && wantsTime(said.turn.heard, d)) return no(`They want time for ${d.id}: "${said.turn.heard}" is no answer for its agent. Nothing was sent. Put it off, and say that they may take their time.`)
      // What one in another app asks is answered there alone, whatever they say to it here. It was put to them again, for a yes that could go nowhere (2027-01-01).
      const { app, state } = reader.agent(d.agent) ?? {}
      if (d.isAtKeyboard && app !== undefined && state === 'asking') {
        const sent: Sent = { agent: d.agent, text: words, decision: d.id, ok: false, reason: waitsInApp(name, app) }
        said.turn.sent.push(sent)
        return { ok: true, sent: [sent] }
      }
      // "Yes" is about what they were just asked. For any other decision their words have to say which.
      const about = `${d.question} ${d.options.join(' ')} ${d.spoken} ${name}`
      const asked = said.turn.table === d.id && !said.turn.isFar
      const how = (one: Decision): number => { const known = new Set(content(`${one.question} ${one.options.join(' ')} ${one.spoken} ${one.topic ?? ''} ${reader.agent(one.agent)?.name ?? ''}`)); return new Set(content(said.turn.heard).filter((word) => known.has(word))).size }
      // Of its own words, and not only its agent's name: "no, Docs is fine" and 26 like it went to Docs as the answer to what it
      // asked. Or they said yes to what Chief offered to tell its agent, in the words they had for it.
      const called = new Set(content(`${name} ${d.topic ?? ''}`)), own = said.turn.heard.split(/\s+/).filter((word) => !content(word).some((one) => called.has(one))).join(' ')
      // And of a thing in it: "No, leave it" went to one that nobody had put to them, for the "leave" in its options.
      // The topic is a name for it as well, and its agent's is none.
      const ofIt = new Set(content(name)), unnamed = said.turn.heard.split(/\s+/).filter((word) => !content(word).some((one) => ofIt.has(one))).join(' ')
      const its = `${d.question} ${d.options.join(' ')}`, speaksOfIt = isAbout(own, its) && namesThing(unnamed, `${its} ${d.topic ?? ''}`)
      // Who says the one, or its topic, and then something, answers that question: "the docs one, use topics".
      const names = handles(reader.agents()), isIt = (one: Decision): boolean => saidOfIt(said.turn.heard, { topic: one.topic ?? '', agent: names.get(one.agent) ?? '', asks: `${one.question} ${one.options.join(' ')}` })?.isIt === true
      const isNamed = said.turn.isOffered === true || (isIt(d) && decisions.open().every((one) => one.id === d.id || !isIt(one))) || speaksOfIt && how(d) > 0 && decisions.open().every((one) => one.id === d.id || how(one) < how(d))
      // One that is on its way is not sent a second time: a slow agent took six seconds, and they had said it again.
      if (decisions.isAnswering(d.id)) return no(`${d.id} is being given to its agent now. It is not sent twice. Say that it is on its way.`)
      const isOfIt = order !== undefined && typeof input.option === 'string' && shares(input.option, unnamed) && decisions.open().every((one) => one.id === d.id || one.agent !== d.agent || how(one) <= how(d))
      if (!asked && !isNamed && order && !isOfIt) return order()
      if (!asked && !isNamed && !isOfIt) {
        return no(`${said.turn.isFar ? `Something else came in between since they were asked ${d.id}` : `They have not been asked ${d.id} yet`}, and "${words}" does not say it is about that. Nothing was sent. Put it to them first, in its own words.`)
      }
      const wanted = input.option === undefined || input.option === null || input.option === '' ? undefined : optionOf(d.options, String(input.option)) ?? (/^\d$/.test(String(input.option)) && d.options[Number(input.option) - 1] !== undefined ? Number(input.option) - 1 : undefined)
      if (isAllDoubted(said.turn.heard, said.turn.unsure)) {
        await said.turn.onUnclear?.(d, isNo(words) ? undefined : wanted)
        return no(GARBLED(said.turn.heard))
      }
      // "Try again" is about what they answered before, when no agent took it.
      if (asked && isRetry(words) && d.words !== undefined && d.sent !== undefined) return give(said.turn, d, d.call ?? null, { first: firstOf(d, d.words), heard: d.words, words })
      // "Yes" to a question of Chief's own is that, whatever option the model takes it for: the agent gets both.
      const { question } = said.turn, off = leaving(d)
      if (asked && !said.turn.isOffered && wanted !== undefined && wanted !== off && forgetsLimit(said.turn, d.options[wanted]!, d)) return no(NOT_ASKED)
      if (asked && wanted !== undefined && !against(d.options[wanted], words)) said.turn.meant = wanted
      if (said.turn.mayBeCall && !said.turn.isOffered) {
        await said.turn.onUnclear?.(d, wanted)
        return no('That may have been a call beside the Pro. Nothing was sent. If it was said to you, say back in one short question, in their language, what they want; else say nothing.')
      }
      if (asked && question && (isYesOrNo(words) || agrees_(words))) {
        // "So no note is needed?" is the option that leaves it, in other words. The agent reads both: that cannot turn round.
        const isOff = wanted !== undefined && wanted === off && ((saysNot(question) && shares(question, `${about} ${d.facts.join(' ')} ${d.topic ?? ''}`)) || letsGo(question.replace(/\?\s*$/, ''), d) !== undefined)
        if (!isNo(words) && takesYes(question) && (isOff || (restates(question, `${about} ${said.turn.wish ?? ''}`) && !(saysNot(question) && wanted !== undefined && wanted !== off)))) {
          return give(said.turn, d, isOff ? wanted : null, { first: `"${question}" ${words}`, heard: said.turn.heard, words, why: input.reason })
        }
        await said.turn.onUnclear?.(d, isNo(words) ? undefined : wanted)
        return no(`"${words}" to "${question}" is no choice that the agent could carry out. Nothing was sent. Ask them which they want, with the options.`)
      }
      // "Do that", to its own view in words that code could not place, as in another language than the option's: what it says it had
      // meant goes where that is the view it was given (brief.ts). Another one is said back.
      if (asked && said.turn.put?.how === 'view' && said.turn.put.option === undefined && isYes(words) && wanted === d.pick && !isShaky(said.turn.heard, said.turn.unsure) && knowsOf(d, { option: wanted, sure: true }, `${d.spoken} ${said.turn.before} ${said.turn.heard}`)) {
        return give(said.turn, d, wanted, { first: d.options[wanted]!, heard: said.turn.heard, words, why: input.reason })
      }
      // Their very words for one of the options stand over what the model made of them.
      const heardAs = { ...d, advice: advisedTo(said.turn, d) }, choice = asked ? (said.turn.put ? undefined : goesAhead(heardAs, words)) ?? understood(heardAs, words, said.turn.put, said.turn.before, said.turn.isBack) : undefined
      // "Shop, option two." is a place in its list and nothing more, however they say it.
      const place = placeFor(said.turn.heard, reader.agents(), d.agent), placed = place === undefined ? undefined : understood(d, place)
      const exact_ = typeof choice === 'object' && choice.sure ? choice.option : typeof placed === 'object' && placed.sure ? placed.option : optionOf(d.options, words)
      // "Delete the drafts of May." was offered, and with their yes "Delete the 40 old drafts." went: what they heard goes as they heard it, where the option has not all of it (2027-01-01).
      const exact = exact_ !== undefined && said.turn.isOffered && !isBareYes(words) && !plain(words).split(' ').every((word) => plain(d.options[exact_]!).split(' ').includes(word)) ? undefined : exact_
      const given = input.option
      const taken = exact ?? (given === undefined || given === null || given === '' ? null
        : optionOf(d.options, String(given)) ?? (/^\d$/.test(String(given)) && d.options[Number(given) - 1] !== undefined ? Number(given) - 1 : undefined))
      // "No, tomorrow." had gone as "No, leave it": the no that was picked for them leaves out what they want.
      const picked = typeof taken === 'number' && ((taken === d.no && (isInstead(d, null, said.turn.heard) || isWanted(d, said.turn.heard))) || (taken === d.yes && asked && isRefused)) ? null : taken
      const back = 'In their language, say back the one they most likely mean as one short yes-or-no question.'
      if (!said.turn.isOffered && isOnlyLimit(d, said.turn.heard)) return askLimit(said.turn, d)
      if (asked && !said.turn.isOffered && namesOther(said.turn.heard, d, [...decisions.open(), ...answeredLately(decisions.all(), Date.now())], reader.agents())) {
        return no(`They name something else than ${d.id} in "${said.turn.heard}". Nothing was sent: ${said.turn.onOther?.(d) === false ? AGAIN : 'they are asked whether it is to that.'}`)
      }
      // Read back before any doubt of what it may mean: they hear the whole of it, and say so.
      if (asked && picked === null && !said.turn.isOffered && !isRead(said.turn) && isInstead(d, null, said.turn.heard) && isLasting(said.turn, d, null, said.turn.heard)) {
        const agents = sidesOf(said.turn, d).map(({ agent }) => agent), it: Second = { key: keyOf(agents, said.turn.heard, d.id), agents, words: said.turn.heard, decision: d.id }
        if (!isSecondYes(said.turn) && waits(said.turn, it)) return no(SECOND)
      }
      if (!said.turn.isOffered && exact === undefined && !(isRefused && TELLS_WHO.test(plain(said.turn.heard))) && endsUnasked(said.turn.heard, d, mentioned(reader.agents(), said.turn.heard).map((one) => one.heard))) {
        return no(`"${said.turn.heard}" may end the whole project, and nobody had put that to them. Nothing was sent: ${said.turn.onEnding?.({ agent: d.agent, words: said.turn.heard, decision: d.id }) === false ? AGAIN : 'they are asked first.'}`)
      }
      // "Navy, sent to Shop." says the very pick, so that they can put it right. What cannot be taken back is asked for any doubt.
      if (!said.turn.isOffered && isShaky(said.turn.heard, said.turn.unsure) && (doubtsAnswer(reader.agents(), d, said.turn.heard, said.turn.unsure, picked) || isLasting(said.turn, d, picked ?? null, said.turn.heard))) {
        await said.turn.onUnclear?.(d, picked ?? undefined)
        return no(`One of these words may have been heard wrong: "${said.turn.heard}". Nothing was sent. ${back}`)
      }
      // "Dark green?" and "Yes?" may be asked rather than said: where that is all they said, and it was not said back to them yet.
      if (asked && !said.turn.isOffered && endsAsking(said.turn.heard) && plain(words) === plain(said.turn.heard) && (exact !== undefined || isYesOrNo(unasked(words)) || optionOf(d.options.map(bareOption), words) !== undefined) && (picked === null || said.turn.put?.option !== picked)) {
        await said.turn.onUnclear?.(d, picked ?? undefined)
        return no(`"${said.turn.heard}" ends as a question does, so it may be no answer. Nothing was sent. ${back}`)
      }
      // "Put it", cut off before its "up": the model was sure of it, and it went (2026-12-30).
      const half = asked && !said.turn.isOffered ? d.options.findIndex((option, index) => said.turn.put?.option !== index && isHalf(option, said.turn.heard)) : -1
      if (half >= 0) {
        await said.turn.onUnclear?.(d, half)
        return no(`"${said.turn.heard}" is half of "${d.options[half]}": they may not have ended. Nothing was sent. ${back}`)
      }
      // By code it is none, and by the model neither: "tell me more" was a "Yes, tell them" to one of them too.
      if (!said.turn.isOffered && exact === undefined && wantsForMe(words, d.options) && (picked !== null || asksOfChief(words))) {
        return no(`"${words}" asks for something, and chooses none of these. Nothing was sent. ${asksOfChief(words) ? 'Answer it.' : 'Answer it, or, where only the agent can do it, call decide with no option.'}`)
      }
      if (picked === undefined) return no(`option is one of: ${d.options.map((option) => `"${option}"`).join(', ')}. Leave it out when they want something else. Nothing was sent.`)
      // "No, I still need them." in their words: which option that is, or whether it says enough, is no question any more.
      if (asked && isRefused && (picked === null || exact === undefined)) return give(said.turn, d, null, { first: said.turn.heard.trim().replace(/[.!…]+$/u, ''), heard: said.turn.heard, words, why: input.reason })
      // What they said of a wish of others went as a yes, by the model, after 7 s (2026-12-29).
      if (asked && !said.turn.isOffered && exact === undefined && tellsOfOthers(said.turn.heard, typeof understood(d, 'yes') === 'object')) return no(`"${said.turn.heard}" tells how it is, or what others want, and not what they want themselves. Nothing was sent. Ask them, in one short question, whether they want that too.`)
      // A yes to what Chief would do, and something of theirs to that.
      if (asked && !said.turn.put && !said.turn.question && !said.turn.isBack && yesTo(heardAs, words) === 'advice') return give(said.turn, d, null, { first: words, heard: said.turn.heard, words, why: input.reason })
      // Their own words, and they say nothing of what was asked: they were for somebody else, or nobody can follow them.
      if (asked && picked === null && !said.turn.isOffered && !isYesOrNo(words) && answersIt(said.turn.heard, d) === false && !shares(words, await near(d))) {
        // Another thing instead may be what they want: that is asked. What does not even begin as an answer gets nothing.
        if (readsAsWish(words)) said.turn.onOther?.(d)
        else said.turn.isAside = true
        return no(`"${said.turn.heard}" says nothing of what ${d.id} asks. Nothing was sent. If it was for somebody else, say nothing.`)
      }
      if (exact === undefined && !isYesOrNo(words) && !said.turn.isOffered) {
        // An order was heard as other words that made no sense, and those went to the agent (2026-12-29).
        const other = saysWhen(words) ? undefined : misheard(d.options, words)
        // A clear choice with a limit of theirs is clear, whatever the model doubts: "open it, but not in Europe".
        const reads = saysWhen(words) || yesAndWhen(words) ? 'plain' : readsAsAnswer(words, `${about} ${d.facts.join(' ')}`) ?? (shares(words, await near(d)) ? 'maybe' : undefined)
        if (other !== undefined || reads === undefined || (reads === 'maybe' && input.clear === false)) {
          // What the model took it for, or what it sounds like: never one that only code thinks of.
          const option = picked ?? other
          await said.turn.onUnclear?.(d, option)
          return no(`"${words}" is no answer that anyone can follow: it may have been heard wrong. Nothing was sent. ${option === undefined ? 'Ask them which they want.' : `Ask whether they mean "${d.options[option]}"${limitsIt(words) ? ', with what they said beside it' : ''}, as one short yes-or-no question in their language.`}`)
        }
      }
      // A plain yes to all of it, read back: "but not the ones from May" is made of common words alone.
      const isWhole = said.turn.second !== undefined && said.turn.isOffered === true && isPlainly(said.turn)
      if (exact === undefined) {
        // A yes to "this, or that?" could be to either. Which one the model thinks it was is a guess.
        if (isYesOrNo(words)) return no(`"${words}" does not say which, so nothing was sent. ${back}`)
        if (!chooses(d, picked, words) && !isWhole) return no(`"${words}" does not choose anything, so nothing was sent. Answer what they said. If they did choose, ${back.charAt(0).toLowerCase()}${back.slice(1)}`)
      }
      // "Don't open it tonight" and "open it tomorrow" are no "Open it tonight", whatever the model took them for: then what they
      // said goes as it is, all of it.
      const theirs_ = asSpoken(clauses(said.turn.heard))
      const isTurned = picked !== null && exact === undefined && (anyBut(theirs_, d.options[picked]) || !agrees(d.options[picked], theirs_) || !saysAll(d.options[picked], theirs_, `${d.spoken} ${d.question} ${name}`, [], d.options.filter((_, index) => index !== picked)))
      if (picked !== null && !(isTurned && saysWhat(words)) && against(d.options[picked], words)) return no(`They said "${words}", which is not "${d.options[picked]}". Nothing was sent. If you are not sure what they want, ask.`)
      // An option may say more than they were told ("Yes, and drop the old tables"). Then their own words go, when they say it.
      const option = picked === null || isTurned ? undefined : d.options[picked]
      const heard = `${d.spoken} ${said.turn.before} ${said.turn.heard}`
      // "No" of "no, and tell Shelf to wait" is the option that leaves it, as it is where that is all they say (talk/byCode.ts).
      const isTold = option === undefined || within(option, heard) || (typeof choice === 'object' && choice.sure && isYesOrNo(words) && knowsOf(d, choice, heard))
      const all = { heard: said.turn.isOffered ? said.turn.earlier ?? said.turn.heard : said.turn.heard, words, why: input.reason }
      // What goes is what was read back: their own words, whatever option they come near to, but where that was the option alone.
      if (isWhole && (option === undefined || said.turn.second!.key !== keyOf(said.turn.second!.agents, option, d.id))) return give(said.turn, d, null, { first: words, ...all })
      if (isTold && option !== undefined) return give(said.turn, d, picked, { first: option, ...all })
      if ((!saysWhat(words) && !isWhole) || (option !== undefined && await onScreen(d) !== undefined)) return no(`"${option ?? words}" is more than they were told, or tells the agent nothing. Nothing was sent. ${back}`)
      return give(said.turn, d, isTurned ? null : picked, { first: isTurned ? theirs_ : words, ...all })
    },
    ahead(turn, input_) {
      if (!turn || turn.signal.aborted || turn.isOffered || turn.currentFact) return
      const input = asTheSame(turn, input_)
      if (!input) return
      const found = input.agents.map((one) => findAgent(reader.agents(), one)), to = [...new Set(found.flatMap((one) => (one.ok ? one.agent : [])))], message = righted(input.message.trim()), words = quotedIn(turn, input.words)
      if (found.some(({ ok }) => !ok) || !to.length || !message || words === undefined) return
      const aloud = aloudOf(turn.earlier, turn.heard), key = orderKey(to, message, words, aloud), before = (turn.checks ??= new Map())
      if (before.has(key) || before.size >= MOST_AHEAD) return
      let isLost = false
      const asks: Needs | undefined = needs && ((over, signal) => needs(over, signal).catch((error: unknown) => { isLost = true; throw error }))
      const going = orderGoes(message, partFor(reader.agents(), words, to), partFor(reader.agents(), aloud, to), to)
      const its: Checks = {
        of: keyOfGoing(going), says: lasts ? lasts(going[0]!, turn.signal).catch(() => undefined) : Promise.resolve(undefined),
        shown: shownTo({ message, words, to }, [turn.earlier, turn.heard], asks, turn.signal).then((shown) => (isLost ? undefined : shown)),
        weighed: weigh(turn, to, message, isPointed(turn, to.map(({ id }) => id))),
      }
      before.set(key, its)
      // Nobody could tell, and there is time still: it is asked once more as it goes, and they are not asked for that.
      if (turn.isGuess) void its.weighed.how.then((how) => { if (how === undefined && turn.isGuess && before.get(key) === its) before.delete(key) })
      // Kept with the turn by what is asked: the same question is not asked again, and another is.
      if (!isAlone(turn)) void settledIn(turn, to.map(({ id }) => id), { message: orderIn(message) })
    },
    tell: async (turn, input_) => {
      const filled = asTheSame(turn, input_)
      if (!filled) { if (turn) turn.lacks ??= { of: input_.message, to: [] }; return no('What the same is this agent cannot know: they said it of another one. Nothing was sent. Ask in one short question what it is to do, by the name of the thing.') }
      return judging(turn, filled, async (isJudged) => {
      let input = filled
      // What is judged is known by this, whatever its words become below.
      const judgedAs = input
      // Copied wrongly, all that they just said counts.
      const quoted = theirs(turn, input.words), said = !quoted.ok && quoted.isUnsaid ? theirs(turn, turn!.heard) : quoted
      if (!said.ok) return said
      const { words } = said
      const { heard, before, earlier } = said.turn
      if (said.turn.mayBeCall) return no('That may have been a call beside the Pro. Nothing was sent. If it was said to you, say back in one short question, in their language, what they want; else say nothing.')
      const names = handles(reader.agents())
      const nameOf = (agent: ChiefAgent): string => names.get(agent.id) ?? 'that agent'
      const running = reader.agents().filter(({ state }) => state !== 'gone' && state !== 'stopped'), to: ChiefAgent[] = [], resting: ChiefAgent[] = []
      const isAll = !input.isById && input.agents.some((one) => one.trim().toLowerCase() === EVERYONE)
      if (isAll) { const not = leftOut(running, aloudOf(earlier, heard)); to.push(...running.filter(({ id }) => !not.includes(id))) }
      else for (const one of input.agents) {
        const its = input.isById ? reader.agents().find(({ id }) => id === one) : undefined
        if (input.isById && !its) return { ok: false, isClosed: true, why: 'The agent that was asked about is no longer there. Nothing was sent, and no other gets it.' }
        const found = its ? { ok: true as const, agent: its } : findAgent(reader.agents(), one)
        if (!found.ok) return no(`${found.why} Nothing was sent.`)
        const all = running.includes(found.agent) ? to : resting
        if (!all.includes(found.agent)) all.push(found.agent)
      }
      // "Tell Docs to print the mat." "No, the map.": garden has a map, and it was to have that order (2027-01-02). It is Docs that had it.
      const one_ = input.isById || input.isSure || said.turn.isOffered || isAll || to.length + resting.length !== 1 ? undefined : (to[0] ?? resting[0])!.id, rights = one_ === undefined ? undefined : rightsOf(said.turn, one_, input.message)
      if (rights !== undefined) return delivery.tell(said.turn, { ...input, agents: [rights] })
      // "No, the one who does the radio show.": the model made out whom they mean, and that order was taken for a bare no (2027-01-02). Who had it first is told to stop.
      const stopsFirst = one_ !== undefined && !isBare(words) ? await said.turn.moves?.(one_, input.message) : undefined
      // "No, the chairs.": a thing of that order, and nobody who would have it.
      if (stopsFirst === 'stays') return no(STAYS)
      // "No, the designer can do it tomorrow.", "No, maybe the designer.": that is not now, or not sure.
      const isLater = typeof stopsFirst === 'function' && isNotNow(heard)
      if (stopsFirst === 'asks' || isLater) { said.turn.onMove?.(one_!, input.message, true); return no(ASKS_WHOM) }
      if (stopsFirst) return await uncut(said.turn, async (whole) => {
        // Who stops to judge it may be spoken over: "Thanks." is no reason to let go of it.
        if (['hold', 'later'].includes(await settledIn(whole, [one_!], { message: orderIn(input.message) }))) { delete said.turn.goes; said.turn.onMove?.(one_!, input.message, true); return no(ASKS_WHOM) }
        if (!await stopsFirst(whole)) return no(CALLED_OFF)
        const given = await delivery.tell(whole, { ...input, agents: [one_!], isById: true, isMoved: true })
        if (!given.ok) said.turn.onMove?.(one_!, input.message)
        return given
      })
      // Whom they leave out gets nothing, whoever the model wrote it for: "Ask everybody except Garden" had gone to Garden too (2027-01-01).
      const none = input.isById || input.isSure ? [] : notFor(reader.agents(), aloudOf(earlier, heard))
      if ([...to, ...resting].some(({ id }) => none.includes(id))) {
        for (const some of [to, resting]) some.splice(0, some.length, ...some.filter(({ id }) => !none.includes(id)))
        if (!to.length && !resting.length) return no(`They left ${none.map((id) => names.get(id) ?? id).join(' and ')} out of it. Nothing was sent there, and nothing is to be.`)
      }
      const { newOrder } = said.turn
      // The model may write what was open and what they order now in one. What was open is for whom it was asked of alone, and goes by their yes alone. Only to the one that is to delete both stay one, and are read back: the other may be a limit of it.
      const { open } = said.turn, isBoth = open !== undefined && !input.isById && !input.isSure && !said.turn.isOffered && holdsOpen(input.message, open.words)
      if (isBoth && ([...to, ...resting].some(({ id }) => !open.agents.includes(id)) || (newOrder && (newOrder.isInstead || lastingOf(open.words, ours()) === undefined)))) input = { ...input, message: withoutOpen(input.message, open.words) }
      if (newOrder && !input.isById && isOldOne(input.message, newOrder, newOrder.open)) return no(`That is what you had asked them, and no order of now: they said "${heard}". Nothing was sent. Call tell with what they said now: "${newOrder.words}". The other is asked again behind it.`)
      const other = input.isById || input.isSure ? undefined : notBehind(said.turn, [...to, ...resting].map(({ id }) => id))
      if (other) return other
      // "Ask Garden to publish the map and Bakery to publish the menu.": both had got both (2027-01-01). No agent gets words that stand with the name of another: what says itself who gets what
      // goes to each alone, and what does not is the model's to write again.
      const whose = [...to, ...resting].map(({ id }) => id), isAgreed = said.turn.isOffered === true || input.isSure === true
      if (!isAgreed && !input.isById) input = { ...input, message: toThem(reader.agents(), input.message, whose) }
      const each = splitFor(reader.agents(), input.message, whose), apart = isAgreed || each ? undefined : isAnothersToo(reader.agents(), { heard, asked: earlier ?? questionsIn(before) }, whose, input.message)
      if (each) return await eachAlone(turn!, input, whose, each, isJudged)
      if (apart === 'unsure' || (each === null && whose.length > 1 && !apart)) return no(`Nobody can tell which of that is for whom: "${heard}". Nothing was sent. Ask in one short question who is to do what, with their names.`)
      if (apart) return no(`Each of them has an order of its own: ${apart.each.map(({ agents, words }) => `${agents.map((id) => names.get(id) ?? id).join(' and ')}: "${words}"`).join('; ')}. Nothing was sent. Call tell once for each order now, with that one alone, as a whole sentence, and nothing of what is for another.`)
      // "Tell Shop to take the lighthouse." is Shop's own question answered, also where the model tells it on.
      const [one] = [...to, ...resting], chosen = said.turn.isOffered || !one || to.length + resting.length > 1 ? [] : decisions.open().filter((d) => d.agent === one.id && !isIdea(d) && !isUntold(d) && takesOne(d.options, heard, one.name) !== undefined)
      if (chosen.length === 1) return delivery.handOver(said.turn, chosen[0]!.id)
      // A no with its reason, told on as an order, is their answer to what was asked. "Không, để Shop in đi." is surely Shop's: taken for that answer, the question came again, and the yes to it went to the one left out.
      const on = said.turn.table === undefined ? undefined : decisions.get(said.turn.table)
      if (on && isOpen(on) && !isAgreed && plain(input.words) === plain(heard) && (isRefusal(on, heard) || isWanted(on, heard))) return delivery.decide(said.turn, { decision: on.id, words: input.words })
      const { notTo } = said.turn
      if (notTo?.length) {
        for (const some of [to, resting]) some.splice(0, some.length, ...some.filter(({ id }) => !notTo.includes(id)))
        if (!to.length && !resting.length) return no(CALLED_OFF)
      }
      // "Shall I tell Bakery: ask her about it?" "Yes.": it is Bakery that asks her, though "ask her about it" is all that was kept of theirs.
      const forThem = askedOf(input.message, !isBareYes(heard) ? aloudOf(earlier, heard) : hasAll(before, input.message) ? before : `${aloudOf(earlier, heard)} ${before}`, [...to, ...resting].flatMap((agent) => [nameOf(agent), agent.name]))
      if (forThem !== undefined) input = { ...input, message: forThem }
      // "Yes, pay the two bills." for one that asked nothing: "Should I ask Harbor to yes, pay …?". To one that waits for an answer the yes is that answer.
      const unled = input.isById || input.isSure || decisions.open().some((d) => sidesOf(said.turn, d).some(({ agent }) => to.some(({ id }) => id === agent))) ? undefined : withoutYes(input.message)
      if (unled !== undefined) input = { ...input, message: unled }
      const isOffered = said.turn.isOffered === true
      // "Garden, when you are done, tell Bakery to start.": told Bakery at once, it started too early (2027-01-02). All of it is Garden's, and goes there.
      const isOf = input.isById || input.isSure || isOffered ? undefined : allOfOne(reader.agents(), heard)
      if (isOf && (isOf.isMore || (hasWait(isOf.words) && !hasWait(input.message))) && whose.some((id) => id !== isOf.agent) && !mentioned(reader.agents(), isOf.rest).some(({ agent }) => whose.includes(agent.id))) return delivery.tell(said.turn, { ...input, agents: [isOf.agent], message: isOf.words })
      // Whatever was made of it: nobody gets an order that calls another by its name. They are asked what this one is to do (talk/says.ts).
      if (!input.isById) {
        input = { ...input, message: ownWordsFor(reader.agents(), input.message, whose) ?? input.message }
        const isOnes = (agent: ChiefAgent): boolean => !callsAnother(reader.agents(), input.message, [agent.id])
        if (!to.some(isOnes) && !resting.some(isOnes)) {
          said.turn.onSecond?.({ key: keyOf(whose, input.message), agents: whose, words: input.message })
          return no('An order for another agent stands in that message. Nothing was sent: they are asked. Say nothing of it.')
        }
        for (const some of [to, resting]) some.splice(0, some.length, ...some.filter(isOnes))
      }
      // They only ask, and order nothing: the model would send that question by itself. "Can Shop stop?" is written as an order, and goes.
      const its = !isOffered && !input.isById && !input.isSure && !earlier && sentences(input.message).every((one) => one.endsWith('?')) && isQuestion(heard) && !isOrder(heard) ? notForIt(said.turn, [...to, ...resting].map(({ id }) => id), whomTold(heard, reader.agents()).length ? '' : heard) : undefined
      if (its) return its
      // The same as an order: "A toy boat", for "the second one", is an answer to one of two.
      if (!isOffered && !input.isSure) for (const { id } of to) {
        const is = said.turn.whichFor?.([id]), its = Array.isArray(is) ? is : is && [is, ...decisions.open().filter((d) => d.id !== is.id && d.agent === id)], of = its && answeredBy(its, input.message)
        if (!its || !of || (!Array.isArray(is) && (of === 'some' || of.id === is!.id))) continue
        said.turn.onWhichOpen?.(its)
        return no(WHICH_OPEN(heard))
      }
      // "Gordon" is no Garden before they say so: no order goes by the sound of a name, whoever picked it. A question of Chief's that names it has said it for them.
      const isGiven = input.isById || isOffered || input.isSure, asksOf = before.trimEnd().endsWith('?') ? mentioned(reader.agents(), before).filter(({ score }) => score >= NAMED).map(({ agent }) => agent) : []
      const doubted = isGiven ? [] : byEar(reader.agents(), aloudOf(earlier, heard)).filter(({ agent }) => to.includes(agent) && (said.turn.notThem?.includes(agent.id) || !asksOf.includes(agent)))
      if (doubted.length) {
        const is = doubted.map(({ agent }) => nameOf(agent)).join(' and ')
        return no(`Nobody is called "${doubted[0]!.heard}". Nothing was sent. ${doubted.some(({ agent }) => said.turn.notThem?.includes(agent.id)) ? `They said that they do not mean ${is}. Ask in one short question who should have it.` : `Ask in one short question whether they mean ${is}, and nothing else.`}`)
      }
      const named = mentioned(reader.agents(), aloudOf(earlier, heard)).map((one) => one.heard)
      // To "Which one?" a name is the one that they pick, or one that they rule out: "Docs is busy" had sent it to Docs.
      const picked = picks && earlier && !input.isById && !isOffered && !input.isSure ? await pickedIn(reader.agents(), heard, before, (id) => picks({ order: earlier, asked: before, heard, name: names.get(id) ?? id }, said.turn.signal)) : undefined
      const theOther = picked?.out.length && picked.left.length === 1 ? picked.left[0] : undefined, goesTo = [...to, ...resting].map(({ id }) => id)
      if (picked?.out.length && goesTo.some((id) => picked.out.includes(id) || (id !== theOther && !picked.named.includes(id)))) {
        const say = (ids: string[], and: string): string => ids.map((id) => names.get(id) ?? id).join(and)
        return no(`They say that it is not for ${say(picked.out, ' or ')}. Nothing was sent. ${theOther !== undefined ? `Of those you asked about ${say([theOther], '')} is left: tell that one now.` : `Ask in one short question which of the others it is for${picked.left.length ? `: ${say(picked.left, ' or ')}` : ''}.`}`)
      }
      // "Never mind.", "no, Mill": a no sends no order, whatever the model takes up again.
      const only = saidTo(reader.agents(), heard).rest
      if (!isOffered && !input.isById && !input.isSure && !earlier && (isNo(only) || drops(only)) && !plain(input.message).startsWith(only)) return no(`"${heard}" is a no. Nothing was sent.`)
      // "Yes, Oven.", to what is offered for Mill. "Yes. And tell Oven to wait." is a yes, and an order behind it.
      // Without a name it is for the agent of what Chief said last, and only then for whoever the talk is of.
      const just = isAll || isGiven || earlier ? undefined : justOf(reader.agents(), { heard, ...talkOfWhom(said.turn) }), matter = said.turn.matter && (said.turn.matter() ?? [])
      // "How are Site and Docs?" "Both are at work." "Tell it to stop.": that had gone to Shop, whose question was open still (2027-01-01).
      const over = isAll || isGiven || earlier ? undefined : notItsAsker(reader.agents(), { heard, passed: said.turn.passed, ...talkOfWhom(said.turn) })
      if (over && !over.areAll && over.just === undefined && goesTo.includes(said.turn.passed!)) {
        said.turn.onWhich?.(input.message, over.came.length > 1 ? { agents: over.came, n: 1 } : undefined)
        return no(NOT_TO_THEM(heard, goesTo.map((id) => names.get(id) ?? id)))
      }
      // "Them" may be more than that one.
      const of = just === undefined || (saysThem(heard) && !matter?.length) ? matter : saysThem(heard) ? [...matter!, just] : [just]
      const whole = said.turn.whole ?? heard, names_ = isOffered && isYesOrNo(saidTo(reader.agents(), whole).rest) ? whole : heard
      const wrong = isAll || ((input.isById || input.isSure) && !isOffered) ? [] : goesTo.filter((id) => id !== theOther && isFor(names_, reader.agents(), id, earlier || isOffered ? [] : of) === false)
      if (wrong.length) {
        // "For Shop, or for Docs?": whom they named, or are talking of, and whom it was to go to.
        const { named } = namesIn(reader.agents(), names_), its = named.length ? named : said.turn.matter?.() ?? []
        // "Actually, Docs it is.": Docs is being told, and Shop was to be told in the same breath that it is not. Whom they named has got it, so there is nothing to ask.
        const others = [...said.turn.judged?.values() ?? []].filter((one) => one !== judgedAs).flatMap(({ agents }) => agents.flatMap((one) => { const found = findAgent(reader.agents(), one); return found.ok ? found.agent.id : [] }))
        const hasIt = named.length > 0 && named.every((id) => others.includes(id) || said.turn.sent.some(({ agent, ok }) => ok && agent === id))
        if (!hasIt) said.turn.onWhich?.(input.message, { agents: [...new Set([...its, ...wrong])], n: 1 })
        return no(NOT_TO_THEM(heard, wrong.map((id) => names.get(id) ?? id)))
      }
      // "Tell the other one to wait.", after three: it had gone to the one that the model picked.
      const are = isGiven || theOther !== undefined ? undefined : whomTheyMean(reader.agents(), { heard, earlier, ...talkOfWhom(said.turn), who: input.who })
      if (are?.agents.length) {
        const say = (ids: string[], and: string): string => ids.map((id) => names.get(id) ?? id).join(and), named = namesIn(reader.agents(), heard).named
        // "Yes, and tell the other one too": the yes is for the one that was offered.
        const offered = namesIn(reader.agents(), questionsIn(before)).named, isLedByYes = afterYes(heard) !== heard && isYes(heard.slice(0, heard.length - afterYes(heard).length))
        const spared = new Set([...named, ...(isLedByYes && offered.length <= are.n ? offered : [])]), its = say(goesTo.filter((id) => spared.has(id)), ' and '), count = are.n === 1 ? 'one' : are.n === 2 ? 'two' : String(are.n)
        if (are.agents.length > are.n && goesTo.some((id) => !spared.has(id))) {
          // With one named in the same breath the model asks, behind what it says of that one.
          if (!spared.size) said.turn.onWhich?.(input.message, are)
          return no(`"${heard}" fits more than ${count} of those you two just spoke of: ${say(are.agents, ', ')}. Nothing was sent. ${its ? `Tell ${its} now, and no other. Then ask` : 'Ask'} which ${count}, with these names.`)
        }
        if (are.agents.length === are.n && goesTo.some((id) => !spared.has(id) && !are.agents.includes(id))) return no(`"${heard}" is for ${say(are.agents, ' and ')}, whom you two just spoke of, and for nobody else. Nothing was sent. Tell those, and no other.`)
      }
      const whom = input.isById || isOffered || input.isSure || theOther !== undefined || isToAll(reader.agents(), {
        heard, earlier, to: goesTo, isAll, who: input.who, ...talkOfWhom(said.turn), sent: said.turn.sent.flatMap(({ agent, ok, unknown }) => (ok || unknown ? agent : [])),
        also: said.turn.sent.flatMap(({ agent, ok, unknown, text }) => ((ok || unknown) && text && plain(text.split('\n\n')[0]!) === plain(input.message) ? agent : [])),
      })
      if (Array.isArray(whom) && whom.length) return no(`"${heard}" is for ${whom.map((id) => names.get(id) ?? id).join(' and ')}, whom you two just spoke of, and for nobody else. Nothing was sent. Tell those, and no other.`)
      const isShown = isAll || isPointed(said.turn, goesTo)
      // "Tell them to stop.", with nobody just spoken of: it goes to no one that was picked, and no model is asked first.
      if (Array.isArray(whom) && goesTo.length === 1 && !isShown && said.turn.onWhich) {
        said.turn.onWhich(input.message)
        return no(WHICH_ONE(heard))
      }
      // "Bảo nó nghỉ tay đi.", with nobody spoken of: it went to one that the model picked, as its judge had found something in it that shows whom (2027-01-01). The judge is asked where
      // something may: the talk names somebody, or the order is of what that one wrote or was told last.
      if (goesTo.length === 1 && !isShown && !isGiven && !earlier && !input.isById && !input.isSure && !isOffered && theOther === undefined && said.turn.onWhich && saysIt(heard) && !matter?.length && !namesIn(reader.agents(), heard).named.length) {
        const { before, talk } = talkOfWhom(said.turn), isTalkOfOne = namesIn(reader.agents(), [...talk.flatMap((one) => [one.heard, one.said]), before].join('. ')).named.length > 0 || talk.some(({ sent }) => sent?.length)
        const { wrote = '', told = '' } = isTalkOfOne ? {} : await lastsOf([...to, ...resting][0]!)
        if (!isTalkOfOne && !shares(`${wrote} ${told}`, heard)) {
          said.turn.onWhich(input.message)
          return no(WHICH_ONE(heard))
        }
      }
      // Of those that run not two are left: then it is which one.
      if (Array.isArray(whom) || (whom === 'ask' && to.length === 1)) return no(`"${heard}" does not say that all of them should have it, nor which one. Nothing was sent. Ask which one they mean, with the names of those you think of in the question: a yes to that is enough.`)
      // "Nobody touches the map" had gone to the one that draws maps, and to nobody else.
      if (whom === true && !input.isById && !isOffered && !input.isSure && !earlier && !isAll && to.length < running.length - leftOut(running, heard).length && !hadAll.has(said.turn) && saysAllDo(reader.agents(), heard)) {
        hadAll.add(said.turn)
        return no(`"${heard}" may give it to all of your agents, not to ${goesTo.map((id) => names.get(id) ?? id).join(' and ')} alone. Nothing was sent yet. Call tell once more, with "everyone". If they do mean only that one, call this one again as it was.`)
      }
      // "But not before Monday" stood in the question and is not in the order: it is read back with that.
      if (!isOffered && !input.isSure && forgetsLimit(said.turn, input.message, undefined, to.map((agent) => agent.id))) return no(NOT_ASKED)
      // A yes takes what code kept as Chief asked, and nothing else: what was just said aloud is no order by it, and neither is what the model makes of that.
      if (!input.isSure && !isOffered && !earlier && isBareYes(heard)) {
        return no(`"${heard}" is a yes, and nothing that you asked was kept as an offer of yours. Nothing was sent. Offer it with the mark, or ask in one short question what they want sent, and to whom.`)
      }
      // A yes alone is to that, or to what Chief had asked back about an order of theirs, and to nothing else.
      if (isBare(words) && !isOffered && !input.isSure && !(earlier && before.includes('?'))) return no(`"${words}" alone is no order. Nothing was sent. To the open question call decide, else ask what they want sent, and to whom.`)
      // They named one that does not run: they are told that, and no other gets it.
      for (const agent of resting) {
        said.turn.sent.push({ agent: agent.id, ok: false, resting: true })
        trace({ kind: 'sent', title: `${nameOf(agent)} is not running`, from: [said.turn.step], agent: agent.id, code: ['nothing was sent to it, and they are told that'] })
      }
      if (!to.length && resting.length) {
        isJudged()
        said.turn.onSent?.(words)
        return { ok: true, sent: said.turn.sent.slice(-resting.length) }
      }
      if (!to.length) return no('Say which agent. Nothing was sent.')
      if (to.length > MOST_OF_ALL) return no(`At most ${MOST_OF_ALL} agents at a time. Nothing was sent.`)
      // The order is as the model wrote it, and what they said stands beneath: the agent sees where the two are apart. Code changes no word of it, and another reader says first
      // whether it is what they want now. Where it is not the model hears why, and may say it again.
      const isToHear = !isOffered && !input.isSure && input.readBack !== undefined && (input.isRule === true || quotedIn(said.turn, input.readBack) !== undefined)
      // "Tell Shop to add a clock to the list. Stop.": the "Stop." had gone with it, as a part of the message (2027-01-02). It is to Chief, and holds the order back: they are asked whether it still is one.
      const held = isOffered || input.isSure || input.isById || earlier ? undefined : withoutStop(said.turn.whole ?? heard, reader.agents().map(({ name }) => name))
      if (held !== undefined) input = { ...input, message: withoutStop(input.message, []) ?? (isStop(input.message) ? onlyOf(reader.agents(), held, whose[0]!) ?? held : input.message) }
      // All that they gave it in that breath goes, or is asked: of "ask Shop how many pages there are, then close the window" the model had told it one, and nobody heard of the other (2027-01-02).
      // Only where it is known what else the model does in that message, and that is telling alone: "… and go with the blue one" was the answer to Bakery, by a call of its own, and Garden had it too.
      if (!isAgreed && !input.isById && !isToHear && !earlier && said.turn.calls?.all.every(({ name }) => name === 'tell') && !said.turn.sent.some(({ decision }) => decision !== undefined)) {
        const its = said.turn.calls.all.flatMap(({ name, input: of }) => { const { agents: whom, message: what } = (name === 'tell' ? of : {}) as { agents?: unknown; message?: unknown }; return Array.isArray(whom) && typeof what === 'string' && whom.some((one) => { const found = findAgent(reader.agents(), String(one)); return found.ok && to.includes(found.agent) }) ? what : [] })
        const all = filledUp(reader.agents(), held ?? heard, to.map(({ id }) => id), input.message, [...its.filter((one) => one !== input.message), ...said.turn.sent.flatMap(({ agent, text }) => (text && to.some(({ id }) => id === agent) ? text.split('\n\n')[0]! : []))], decisions.open().map(wordsOfOne))
        if (all && 'asks' in all) {
          said.turn.onSecond?.({ key: keyOf(to.map(({ id }) => id), all.asks), agents: to.map(({ id }) => id), words: all.asks })
          return no(`"${input.message}" leaves out a part of "${heard}". Nothing was sent: their own words are read back to them. Say nothing of it.`)
        }
        // What cannot be taken back is read back below, in their own words.
        if (all && (held !== undefined || lastingOf(all.message, ours()) === undefined || lastingOf(input.message, ours()) !== undefined)) {
          // A sentence of its own behind the order may be for Chief or for the room: it goes with nothing unasked.
          const { more } = all
          input = { ...input, message: all.message }
          if (more !== undefined && held !== undefined) input = { ...input, message: `${all.message} ${more}` }
          else if (more !== undefined) (said.turn.alsoAsks ??= []).push({ agents: to.map(({ id }) => id), words: more })
        }
      }
      const message = isToHear ? withoutWish(input.message.trim(), input.readBack!) : righted(input.message.trim()), lines = said.turn.talk ?? [], ids = to.map((agent) => agent.id), now = aloudOf(earlier, heard)
      if (isAskedOf(said.turn, ids)) { said.turn.onWaits?.({ agents: ids, words: message }); return no(WAITS_FOR_THEM) }
      const had = isQuestion(heard) && !isOrder(heard) && !isOffered ? said.turn.hadQuestion?.(ids, message) ?? [] : []
      if (had.length) return no(`${had.map((id) => names.get(id) ?? id).join(' and ')} was asked just that within the hour, and has not answered yet. Nothing was sent. Say that, and call no tool for it again.`)
      // "The second one.", after "Which one?": the line in which they gave the order stands before what they say now.
      const gave = isOffered || shares(message, now) ? undefined : lines.findLast((one) => one.heard !== '' && shares(message, one.heard)), given = gave?.heard
      const aloud = aloudOf(earlier ?? given, heard), asked = said.turn.table ? decisions.get(said.turn.table) : undefined
      const key = orderKey(to, message, words, aloud), early = said.turn.checks?.get(key), asks = input.warning || turn?.currentFact ? undefined : needs
      if (early) said.turn.checks!.set(key, undefined)
      if (!isOffered) {
        const said_ = [...lines.flatMap((one) => [one.heard, one.said]), before, earlier, heard, ...(asked ? [asked.spoken, asked.question, ...asked.options, ...asked.facts] : []), ...to.flatMap((agent) => [agent.name, nameOf(agent)])].filter(Boolean).join(' ')
        // A number that nobody said is one too many. All else is read.
        const strange = unsaid(message, said_).filter(({ word, is }) => is !== undefined || /\d/.test(word))
        if (strange.length) return no(`${strange.slice(0, 6).map(({ word }) => `"${word}"`).join(', ')}: nobody said that in this talk. Nothing was sent. Write the order again with what they said, and add nothing.`)
        if (plain(message) === '') return no('That message has no words. Nothing was sent. Write what they want it to do, or ask them that.')
        if (message.length > 2_000) return no('At most 2,000 letters. Nothing was sent.')
        if (!input.isSure && !input.isById && isUnnamed(message) && lastingOf(message, ours()) !== undefined) return no(UNNAMED(message))
        // "Harbor found two broken links.", "Tell Falcon to fix them.": Falcon is told which links, and nothing else of Harbor's.
        const { lacks } = said.turn, waits = decisions.open().flatMap((d) => (isIdea(d) ? [] : sidesOf(said.turn, d).map(({ agent }) => agent)))
        const isBare = lacks?.to.some((id) => ids.includes(id)) ? isBareOrder(message, heard, before) || quotesIt(message, before)
          : ids.some((id) => !said.turn.sent.some(({ agent }) => agent === id) && lacksIt(said.turn, id, message, reader.agents(), waits))
        if (!input.isSure && !input.isById && isBare) {
          said.turn.lacks = { of: lacks?.of ?? sentences(message).find(isUnnamed) ?? message, to: [...lacks?.to ?? [], ...ids] }
          return no(UNNAMED(said.turn.lacks.of, false))
        }
        // Said once: what is written so again is meant so.
        if (holdsBoth(message) && holdsBoth(heard) && !said.turn.putRight) { said.turn.putRight = true; return no('They put a word of it right in the same breath, and both stand in that message. Nothing was sent. Write it again as they want it now, with the last of the two alone, and send that.') }
      }
      // Before any judge of whether it is to go: that one had it for a "not yet", and nobody asked them anything.
      if (held !== undefined) {
        said.turn.onSecond?.({ key: keyOf(ids, message), agents: ids, words: message, isHeld: true })
        return no('They held it back in the same breath. Nothing was sent: they are asked whether it still is to go. Say nothing of it.')
      }
      if (isToHear) {
        said.turn.onSecond?.({ key: keyOf(ids, message), agents: ids, words: message })
        return no('They want to hear it before it goes. Nothing was sent: it is read back to them, and goes with their yes. Say nothing of it.')
      }
      if (!isOffered && !input.isSure && !input.isById && !earlier) {
        // "Delete the old photos." had reached the agent as "Yes, open it.", to what it had asked, and the one reader beside it found that so (2026-12-31). A yes or a no is an answer, and is
        // held to their words as every answer is.
        const leads = (one: string): boolean => afterYes(one) !== one || leadsNo(one), its = to.length === 1 ? decisions.open().filter((one) => sidesOf(said.turn, one).some(({ agent }) => agent === to[0]!.id)) : []
        if (its.length && leads(message) && !leads(heard) && !isTheirYes(message, heard, mentioned(reader.agents(), heard).find(({ agent }) => agent.id === ids[0])?.heard)) {
          const d = its.find(({ id }) => id === said.turn.table) ?? (its.length === 1 ? its[0] : undefined)
          if (d) return delivery.decide(said.turn, { decision: d.id, option: d.options[leadsNo(message) ? d.no ?? -1 : d.yes ?? -1] ?? message, words })
        }
        // "No, 60." told on as an order is their answer to what that agent asked all the same.
        const of = its.find(({ id }) => id === said.turn.table)
        if (of && isInstead(of, null, heard)) return delivery.decide(said.turn, { decision: of.id, words })
        // What cannot be taken back is theirs to hear, also where the message says nothing of it.
        // "We should delete the old photos. Tell Kite to print the menu.", and it may be a colleague who said the first: of that they are asked nothing, as it names no agent.
        const own = isAllDoubted(heard, said.turn.unsure) ? lastPart(heard, reader.agents())?.own : undefined, front = own === undefined ? '' : heard.slice(0, heard.lastIndexOf(own)), isOwn = own !== undefined && !mentioned(reader.agents(), front).length && !sentences(front).some((one) => isOrder(one) || startsDoing(one, tongueOf(one)))
        const theirs_ = partFor(reader.agents(), isOwn ? own : heard, to), isFinal = (one: string): boolean => {
          const its = withoutAll(isAll ? one.replace(/^\s*(?:have|let|get|cho|để)\s/iu, '') : one)
          return lastingOf(its, ours()) !== undefined || endsUnasked(its, undefined, named)
        }
        if (!isFinal(message) && sentences(theirs_).flatMap(clauses).some((one) => isFinal(one) && (isOrder(one) || startsDoing(one, tongueOf(one)) || readsAsWish(one))) && !lines.at(-1)?.sent?.length) {
          const bare = sentences(theirs_).flatMap(clauses).map((one) => to.reduce((left, agent) => partOf(left, nameOf(agent)), one)).find((one) => isFinal(one) && isUnnamed(one))
          if (bare) {
            // The same act with the thing by its name, "Delete the old imports.", says all of it: that is what they hear, and what goes.
            if (isUnnamed(message) || !` ${plain(message)} `.includes(` ${plain(bare).split(' ')[0]} `)) return no(UNNAMED(bare))
            said.turn.onSecond?.({ key: keyOf(ids, message), agents: ids, words: message })
            return no(`"${heard}" cannot be taken back. Nothing was sent: "${message}" is read back to them. Say nothing of it.`)
          }
          said.turn.onSecond?.({ key: keyOf(ids, asOne(theirs_)), agents: ids, words: asOne(theirs_) })
          return no(`"${message}" leaves out what cannot be taken back in "${heard}". Nothing was sent: their own words are read back to them. Say nothing of it.`)
        }
      }
      // What the agent reads of their words is asked at the same time: nobody waits for one after the other.
      const showing = (async () => await early?.shown ?? await shownTo({ message, words, to }, [earlier ?? given, heard], asks, said.turn.signal))()
      showing.catch(() => {})
      // One of several orders in that breath: whichever judge is late or not sure of it, it stands in the one question with the others (asksBack.ts inPairs). It had been lost without a word.
      const isOfSeveral = !isOffered && !input.isSure && !input.isById && (eachAsked(reader.agents(), heard, (id) => names.get(id) ?? 'that agent')?.each ?? askedLeft(reader.agents(), heard, [])).some(({ agents }) => ids.every((id) => agents.includes(id)))
      const asksWithOthers = (): Delivered => { said.turn.onSecond?.({ key: keyOf(ids, message), agents: ids, words: message }); return no('Nobody could tell in time whether that is to go now. Nothing was sent: it is read back to them with the other orders. Say nothing of it.') }
      const heldBy = async (how: Settled): Promise<Delivered | undefined> => {
        if (how === 'send') return undefined
        if (isOfSeveral) return asksWithOthers()
        if (how === 'open' && said.turn.isAskedBack?.(ids, message)) return undefined
        // "Ask Docs when the show starts." is an everyday thing, and decided by its words: "Shall I tell Docs …?" had them say it twice (2027-01-02).
        if ((how === 'open' || how === 'unsure') && ids.length === 1 && ordersToAsk(heard, mentioned(reader.agents(), heard).filter(({ agent }) => agent.id === ids[0]).map((one) => one.heard))) return undefined
        // One judge finds an order in it, the other nothing decided: they alone can tell.
        if (how === 'open' && (isOffered || isOrder(heard) || await said.turn.holdsOrder?.())) {
          said.turn.leftOpen = { agents: ids, message: orderIn(message).replace(/,? (?:nhé|nha|nhá)(?=[.!]*$)/iu, '') }
          return no('Nobody could tell whether that is decided. Nothing was sent: they are asked for just that order, by itself. Call no tool. To what else they asked, answer in one short sentence, and ask nothing.')
        }
        if (how !== 'open') said.turn.onHeld?.(how, { agents: ids, message, words: now })
        return no(how === 'hold' ? NOT_NOW : how === 'later' ? NOT_LATER : how === 'open' ? STILL_OPEN : 'Nobody could tell whether they want that sent now. Nothing was sent: they are asked.')
      }
      // "Yes, but don't tell Shop yet.", to what Chief offered.
      if ((isOffered || input.isSure) && turn && !isAlone(said.turn)) {
        const why = await heldBy(said.turn.toldNow ?? await settledIn(said.turn, ids, { message: orderIn(message) }))
        if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
        if (why) return why
      }
      if (!isOffered && !input.isSure && !input.isMoved) {
        // Asked beside the others, so nobody waits for one after the other.
        const wants = isAlone(said.turn) ? 'send' : settledIn(said.turn, ids, { message: orderIn(message) })
        // It counts for the very same question alone.
        const isSame = early?.weighed.of === weighedBy(writtenOf(said.turn, to, message), to, isShown), weighed = isSame ? early.weighed : weigh(said.turn, to, message, isShown), how = await weighed.how
        if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
        // Neither asked once more nor left to the model: both take seconds, and what that one asks is judged by who is silent now.
        if (how === undefined) {
          if (isOfSeveral) return asksWithOthers()
          // Of two orders in one breath only one would be asked for, and of a long one only a part is read: their yes would be to more than they heard.
          const isOne = (said.turn.calls?.all.filter(({ name }) => name === 'tell').length ?? 1) < 2 && !missedIn(reader.agents(), { heard, ...talkOfWhom({ before, talk: lines, remark: said.turn.remark }) }, message, new Set([...ids, ...said.turn.sent.map(({ agent }) => agent)])).length
          if (!isOne || (holdsLimit(heard) && !holdsLimit(message)) || !isHeardWhole(wholeSaid(namesSaid(to.map(nameOf), tongueOf(message)), { heard: message }, tongueOf(message)))) return no('Nobody could tell in time whether that is what they want. Nothing was sent. Ask them in one short question.')
          said.turn.onSecond?.({ key: keyOf(ids, message), agents: ids, words: message })
          return no('Nobody could tell in time whether that is what they want. Nothing was sent: the whole of it is read back to them, and they are asked.')
        }
        if (how !== 'so' && !(how === 'before' && ordersNow(heard, message))) return no(`"${message}" ${NOT_SO[how].is} "${now}". Nothing was sent. ${NOT_SO[how].then}`)
        const settled = await wants
        // "By the way, the pictures from 2022 are still needed.": two times of ten it was taken for settled, and the agent that removes pictures was told unasked (2026-12-31). Nobody was named or had
        // asked, and no reader finds an order in it: they are asked, where it is of what that agent does, and else it stays a remark.
        const isRemark = settled === 'send' && !input.isById && !earlier && !isAlone(said.turn) && !before.trimEnd().endsWith('?') && !isOrder(heard) && !(asked && ids.includes(asked.agent))
          // "It is needed by Friday.", right behind an order to that agent, belongs to it.
          && !lines.at(-1)?.sent?.some(({ agent, ok }) => ok && ids.includes(agent))
          // "Everybody, save your work.", "Looks good, go on.": what is plainly to be done is an order, though its reader finds none, or is late.
          && !isAll && !saysAllDo(reader.agents(), heard) && !sentences(heard).flatMap(clauses).map((one) => one.replace(/^(?:don['’]?t|do not|never|đừng)\s+/iu, '')).some((one) => startsDoing(one, tongueOf(one)))
          && !mentioned(reader.agents(), heard).some(({ score }) => score >= NAMED) && await said.turn.holdsOrder?.() === false
        if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
        if (isRemark) {
          const does = await Promise.all(to.map(async (agent) => (await lastsOf(agent)).told ?? ''))
          if (!does.some((one) => shares(heard, one)) && !said.turn.matter?.()?.some((id) => ids.includes(id))) return no(`"${heard}" only tells you something, and nothing of what ${to.map(nameOf).join(' or ')} does. Nothing was sent, and nobody is to be told. Say a few words to it, and ask nothing.`)
          said.turn.onHeld?.('unsure', { agents: ids, message, words: now })
          return no('They only told you that, and ordered nothing. Nothing was sent: they are asked whether it is to be told. Call no tool, and say nothing more.')
        }
        const why = await heldBy(settled)
        if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
        if (why) return why
        if ((await weighed.opens)?.every(Boolean)) {
          if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
          said.turn.onWhich?.(message)
          return no(WHICH_ONE(now))
        }
      }
      // Nobody could say whether they pick that one or rule it out.
      if (picked && ids.some((id) => picked.unsure.includes(id))) {
        return no(`It may not be that one that they mean. Nothing was sent: ${said.turn.onShaky?.({ agents: ids, message, words: aloud }) === false ? AGAIN : 'they are asked first.'}`)
      }
      // Said to many, or to what Chief had offered: those are asked again by code before this (byCode.ts).
      if ((input.isSure || isOffered) && isAllDoubted(heard, said.turn.unsure)) return no(GARBLED(heard))
      if (!input.isMoved && !isAsked(said.turn, { agents: ids, words: message })) return no(NOT_ASKED)
      const second: Second = { key: keyOf(ids, message), agents: ids, words: message }, isByWords = lastingOf(message, ours()) !== undefined
      const going = orderGoes(message, partFor(reader.agents(), words, to), partFor(reader.agents(), aloud, to), to, turn?.currentFact !== undefined || Boolean(input.warning))
      // It counts for the very same question alone, also where what a word of it names has changed since.
      const answered = early?.of === keyOfGoing(going) ? early.says : undefined
      if (isByWords) { if (!lasts && waits(said.turn, second)) return no(SECOND); const why = await mayWait(said.turn, second, going, answered); if (why) return no(why) }
      // Asked back only for a doubt about whom it is for, or where words may be missing. "Ask garden for a four word sign" was read back for the "four" (2027-01-02): what can be taken back goes,
      // and "Told garden: …" says the words that went. What cannot was read back above, with that word in it.
      if (!input.isSure && !isOffered && (isAllDoubted(heard, said.turn.unsure) || doubtsWhom(reader.agents(), to, { heard, message, unsure: said.turn.unsure }) || said.turn.isEarlierDoubted || gave?.isDoubted === 'all')) {
        return no(`One of these words may have been heard wrong: "${aloud}". Nothing was sent: ${said.turn.onShaky?.({ agents: ids, message, words: aloud }) === false ? AGAIN : 'they are asked first.'}`)
      }
      const isEnding = !input.isSure && !isOffered && endsUnasked(withoutAll(message), undefined, named)
      if (isEnding && to.length === 1) {
        return no(`"${message}" ends a whole project. Nothing was sent: ${said.turn.onEnding?.({ agent: to[0]!.id, words: message }) === false ? AGAIN : 'they are asked first.'}`)
      }
      // "Them", with nobody just spoken of, had once reached eight agents (2026-12-29).
      if (isEnding || whom === 'ask') {
        said.turn.onCrowd?.({ agents: ids, message, words: aloud })
        return no(`That is for ${to.length} agents. Nothing was sent: they are asked first whether all of them should have it.`)
      }
      if (!isByWords) { const why = await mayWait(said.turn, second, going, answered); if (why) return no(why) }
      if (turn?.currentFact && !turn.currentFact()) return no('The plan changed. Nothing was sent.')
      // A yes to "Shall I ask Site?" adds nothing to what is asked.
      let what = message
      if (input.warning) {
        // The yes is to Wait alone. Keep the agent's words separate from the person's instruction.
        const d = decisions.get(input.warning)
        if (!isOffered || !d || d.how || !d.warning?.plan || d.warning.did || to.length !== 1 || to[0]!.id !== d.agent
          || (what !== 'Wait' && what !== 'Chờ') || (d.due && Date.parse(d.due) <= Date.now())) return no('The plan changed. Nothing was sent.')
        const plan = planQuote(d.warning.plan)
        if (!plan) return no('The plan is missing. Nothing was sent.')
        const wait = what === 'Chờ' ? 'Chờ việc này' : 'Wait on this plan'
        what = `${wait}: “${plan}” ${d.warning.against}`
      }
      const shown = await showing
      // Of what they said to several each reads its own part, and nothing where that cannot be told.
      const withTheirs = (message: string, all: string): string => { const aloud = withoutClock(reader.agents(), all); const part = partOfEach(reader.agents(), aloud, ids); return part === null || callsAnother(reader.agents(), part ?? aloud, ids) ? message : `${message}\n\nWhat I said aloud to Chief: "${withThing(reader.agents(), aloud, ids, part ?? aloud, message)}"` }
      const textOf = (aloud: string): string => input.warning ? what : turn?.currentFact ? message : plain(message) === plain(aloud) ? aloud : earlier && plain(message) === plain(earlier) && isBare(heard) ? message : withTheirs(message, aloud)
      // One order is known by all that they said, not by what of it is quoted: a second call for it may quote more or less.
      const text = textOf(shown), order = plain(textOf(aloud))
      // What goes to the same agent beside this one is waited for, and nothing is waited for between that and this one's own start: of two at the same moment, one is the second.
      // 'uncut' is what this one itself is a part of.
      const beside = (): Array<Promise<Delivered>> => [...said.turn.done].flatMap(([key, its]) => (!key.startsWith('uncut') && (!key.startsWith('tell ') || ids.some((id) => key.startsWith(`tell ${id} `))) ? [its] : []))
      for (let seen = 0; seen !== beside().length;) { seen = beside().length; await Promise.allSettled(beside()) }
      if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
      if (said.turn.over?.signal.aborted) return no(TOO_LATE)
      // Its judge was slower than the question to them, which has this order in it by now.
      if (isOfSeveral && isAskedOf(said.turn, ids)) return no(WAITS_FOR_THEM)
      const first = said.turn.corrects?.first.sent.filter((one) => (one.ok || one.unknown) && one.text) ?? []
      const wentAs = (agent: ChiefAgent): Sent | undefined => first.find((one) => one.agent === agent.id && bringsNothing(message, one.text!.split('\n\n')[0]!)) ?? said.turn.sent.find((one) => one.agent === agent.id && (one.ok || one.unknown) && one.text && isSameOrder(message, { went: one.text.split('\n\n')[0]!, words, heard: aloud, names: [agent.name, nameOf(agent)] }))
      isJudged()
      const sent = await Promise.all(to.map(async (agent) => once(said.turn, `tell ${agent.id} ${order}`, async () => ({ ok: true, sent: [wentAs(agent) ?? await send(said.turn, agent.id, first.some((one) => one.agent === agent.id) ? meantSaid(forYou(text, message, agent, reader.agents()), tongueOf(message)) : ofIts(said.turn, agent.id, forYou(text, message, agent, reader.agents()), reader.agents()))] }))))
      // Another of theirs that got nothing, and that this message does not speak of: whether they want something of it is the model's to tell.
      // Who has just this order, by the same recording or a turn ago, got it: "Tell Docs to wait.", and then "Tell Docs and Site to wait."
      const last = said.turn.talk?.at(-1), lately = last?.t !== undefined && Date.now() - Date.parse(last.t) < JUST_HAD_MS ? last : undefined
      const hadIt = [...first.map(({ agent, text }) => ({ agent, went: text!.split('\n\n')[0]! })), ...(lately?.sent ?? []).filter(({ ok }) => ok)].filter(({ went }) => went !== undefined && bringsNothing(message, went))
      const got = new Set([...said.turn.sent, ...hadIt].map(({ agent }) => agent)), missed = isOffered || input.isById || input.isSure ? [] : missedIn(reader.agents(), { heard, ...talkOfWhom(said.turn) }, message, got), left = missed.map(({ name }) => name)
      for (const one of said.turn.alsoAsks ?? []) if (one.agents.join() === ids.join()) said.turn.onSecond?.({ key: keyOf(one.agents, one.words), ...one })
      said.turn.onSent?.(words, missed)
      return { ok: true, sent: sent.flatMap((one) => (one.ok ? one.sent : [])), ...(left.length && { left: [...new Set(left)] }), ...(missed[0]?.as && { leftAs: missed[0].as }) }
    }) },
  }
  /** What went first of an answer they gave before, in [words]. */
  const firstOf = (d: Decision, words: string): string => { const option = typeof d.call === 'number' ? d.options[d.call] : undefined; return option !== undefined && (isYesOrNo(words) || (agrees(option, words) && saysAll(option, words, `${d.spoken} ${d.question}`))) ? option : words }
  /** Those that they said yes to: a second yes while it is on its way sends nothing more. */
  const resent = new WeakMap<Again, Promise<Sent>>()
  const resend = async (turn: Turn, one: Again): Promise<Sent> => {
    const had = resent.get(one), going = had ?? send(turn, one.agent, one.text)
    resent.set(one, going)
    const sent = await going
    if (had) turn.sent.push(sent)
    // Refused once more, it goes at the next yes.
    if (!sent.ok) resent.delete(one)
    return sent
  }
  const again: Delivery['again'] = async (turn, some) => {
    // What was never judged goes by their own words alone (talk.ts `goesAnew`).
    const sent: Sent[] = [], all = some.filter(({ words }) => words === undefined)
    for (const id of new Set(all.map((one) => one.decision))) {
      const d = id === undefined ? undefined : decisions.get(id), its = all.filter((one) => one.decision === id)
      if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
      if (id === undefined) for (const given of await Promise.all(its.map((one) => once(turn, `again ${one.agent} ${plain(one.text)}`, async () => ({ ok: true, sent: [await resend(turn, one)] }))))) { if (given.ok) sent.push(...given.sent) }
      else if (d && isOpen(d) && d.words !== undefined && !decisions.isAnswering(id)) {
        const given = await give(turn, d, d.call ?? null, { first: firstOf(d, d.words), heard: d.words, words: d.words, same: its })
        if (!given.ok) return given
        sent.push(...given.sent)
      }
    }
    return sent.length ? { ok: true, sent } : no('Nobody waits for that any more. Nothing was sent.')
  }
  const takeBack: Delivery['takeBack'] = async (turn, agents, words) => {
    if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
    const all = await Promise.all(agents.map((agent) => once(turn, `back ${agent}`, async () => ({ ok: true, sent: [await send(turn, agent, words)] }))))
    return { ok: true, sent: all.flatMap((one) => (one.ok ? one.sent : [])) }
  }
  const uncut: Delivery['uncut'] = async (turn, run) => {
    if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
    turn.goes = true
    return await once(turn, `uncut ${turn.done.size}`, () => run(new Proxy(turn, { get: (its, key) => (key === 'signal' ? new AbortController().signal : Reflect.get(its, key) as unknown) })))
  }
  const remind: Delivery['remind'] = async (turn, { agent, words }) => await once(turn, `remind ${agent} ${plain(words)}`, async () => {
    if (lastingOf(words, ours()) !== undefined || (lasts && await lasts({ chosen: words }, turn.signal) !== false)) return no('That cannot be taken back, so it does not go again by itself. Nothing was sent.')
    if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
    const sent = await send(turn, agent, words)
    return sent.ok ? { ok: true, sent: [sent] } : no('It did not arrive.')
  })
  /** What Chief would ask an agent by itself, and may not: what only they know, and one that they do not want told yet. */
  const notForIt = (turn: Turn, agents: readonly string[], words: string): Delivered | undefined => asksOwnMind(words) ? no('That is about what they think, want or said themselves, and no agent knows it. Nothing was sent: say what you know of it from the talk, or that they have not told you.')
    : agents.some((agent) => turn.isKept?.(agent)) ? no('They said not to tell that agent yet, and that stands. Nothing was sent: say what you know, or that nobody has said it.') : undefined
  const ask: Delivery['ask'] = async (turn, { agents, words, isWanted }) => {
    if (isAskedOf(turn, agents) || !sentences(words).every((one) => one.endsWith('?')) || (!isWanted && SUGGESTS.test(` ${plain(words)} `)) || HAS_DONE.test(` ${plain(words)} `.replace(ASKS_OF_IT, ' ')) || (!asksOfPast(words) && lastingOf(words, ours()) !== undefined)) return no('That is no mere question. Nothing was sent.')
    const kept = notForIt(turn, agents, words)
    if (kept) return kept
    if (turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
    const all = await Promise.all(agents.map((agent) => once(turn, `ask ${agent} ${plain(words)}`, async () => ({ ok: true, sent: [await send(turn, agent, ofIts(turn, agent, words, reader.agents()))] }))))
    return { ok: true, sent: all.flatMap((one) => (one.ok ? one.sent : [])) }
  }
  /** Marks a turn whose way out was refused, and ends that after a few times. */
  const marked = async (turn: Turn | undefined, answer: () => Promise<Delivered>): Promise<Delivered> => {
    if (turn && isRefusedOut(turn)) return no('Refused too often. Nothing was sent, and nothing will be now: call no tool. Ask them one short question.')
    const given = await answer()
    if (!given.ok && turn) { turn.isRefused = true; turn.refusals = (turn.refusals ?? 0) + 1 }
    return given
  }
  return { isSending: () => sending > 0, lasts, again, takeBack, uncut, remind, ask, settled: delivery.settled, speaksOfTelling: delivery.speaksOfTelling, ahead: delivery.ahead, aheadOf: delivery.aheadOf, whole: delivery.whole, choose: delivery.choose, handOver: delivery.handOver, entrust: delivery.entrust, letGo: delivery.letGo, handedTo: delivery.handedTo, change: delivery.change, decide: (turn, input) => marked(turn, () => delivery.decide(turn && heeding(turn), input)), tell: (turn, input) => marked(turn, () => delivery.tell(turn && heeding(turn), input)) }
}
