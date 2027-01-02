/** What the parts of a talk share: a turn as it is answered, what changes as the talk goes on, and each other. */
import type { CalledOff } from '../callsOff.js'
import type { Becomes, MaybeChanged } from '../changed.js'
import type { MaybeName } from '../nearName.js'
import type { OtherTopic, Topics } from '../topics.js'
import type { Book } from '../../shared/book.js'
import type { Advised } from '../../decide/advice.js'
import type { Modes } from '../../decide/mode.js'
import type { ChiefMessage, Decision, Devices, Log, NewSince, ProState, Reader, Trace } from '../../types.js'
import type { Brief, Exchange, Stands } from '../brief.js'
import type { Theirs } from '../toldChief.js'
import type { Second } from '../second.js'
import type { Decisions } from '../decisions.js'
import { isRefusedOut, LOOKS, looksNoMore, type Again, type Delivery, type Turn } from '../deliver.js'
import type { Feelings } from '../feeling.js'
import type { Tongue } from '../heard.js'
import type { Notes } from '../notes.js'
import type { Moment } from '../moment.js'
import type { Begun, Opening, Raised } from '../opening.js'
import type { OpensNothing, Reports } from '../report.js'
import type { Reason } from '../reason.js'
import type { Begins, Run, Session } from '../session.js'
import { strays, type Behind } from '../speech.js'
import type { Fronted } from '../speech.js'
import type { Clip, Voice } from '../voice.js'
import type { Makes } from './makes.js'
import type { StandsOn } from './stands.js'
import type { Silent } from '../silence.js'
import type { Late } from './late.js'
import type { Order } from '../undone.js'
import type { Says, Unsent } from './says.js'
import type { AsksBack } from './asksBack.js'
import type { ByList } from './byList.js'
import type { ByCode } from './byCode.js'
import type { ByModel } from './byModel.js'
import type { Standing } from './standing.js'
import type { Stretches } from './stretches.js'
import type { AskedEarly, Early } from './early.js'
import type { Lost } from './lost.js'
import type { OwedAnswers } from './owed.js'
import type { Self } from './self.js'
import type { Tooks } from './tooks.js'
import type { Heard, Reading } from '../reads.js'
import type { Stated } from '../borne.js'
import type { Quoted } from '../quotes.js'
import type { Claimed } from '../claims.js'
import type { Ending } from '../done.js'
import type { Ends, MaybeGone } from '../gone.js'
import type { OnQuiet } from '../quietOver.js'
import type { MaybeOrder } from '../orders.js'
import type { TwoInOne } from '../oneOrder.js'
import type { MaybeTells } from '../tellsIt.js'
import type { OtherPart } from '../otherPart.js'
import type { MaybeTouches } from '../touchesIt.js'
import type { Ideas } from '../initiative.js'
import type { HeardThere } from '../line/whose.js'
import type { Paused, Chances } from '../pause.js'
import type { Answers } from './answer.js'
import type { Overheard } from '../toWhom.js'
import type { Missed } from '../saidWhom.js'
import type { Matter } from '../matter.js'

/** The clock of a turn, in ms from the end of their words. What measures whether an answer is right gives it more (talkScore.ts). */
export interface Limits {
  /** With nothing said by then, code says a few words, as the first of the clip that the answer comes in. The model is never
   *  stopped for being slow: asked again it stood at the end of the same line (2026-12-29, a server that others use too). */
  word: number
  /** What code knows of the agent they ask about, or that nothing was found, is said by then. */
  known: number
  /** Nothing more is looked up. */
  looks: number
  /** The answer is over. An order that is still on its way then is told of once it is there. */
  answer: number
  /** What is being judged then is waited for that long, whether it goes or not. */
  judged: number
  /** A few words of the model's that code has its own for. */
  quick: number
  /** While orders go, a clip has nothing to say for no longer than this: then it is over, and what comes after it is said by itself. */
  still: number
}
export const LIMITS: Limits = { word: 4_000, known: 10_000, looks: 8_000, answer: 25_000, judged: 5_000, quick: 2_500, still: 6_000 }
/** What every ask of the model ends in: nothing else of what it writes is spoken. */
export const inSay = (tongue: Tongue): string => `in ${tongue === 'vi' ? 'Vietnamese' : 'English'}, as <say>[feeling] …</say>.`
/** What it writes begins with what they hear, or with a tool. Its thoughts are stopped, and it is told [what] to write instead. */
export const heardFirst = (tongue: Tongue, told?: Begins['told'], what = 'call a tool if they decided or gave an order, else answer'): Begins =>
  ({ strays, else: `They hear none of that, and they are waiting. No more thoughts: ${what} ${inSay(tongue)}`, told })
/** Nor does it go on with what is refused by now. It began one look after the other, for twelve seconds of nothing (2026-12-30), and tried the same order a thousand times (2026-12-31). */
export const goesNoFurther = (turn: Turn, tongue: Tongue): Begins['vain'] => (tool) => {
  const what = isRefusedOut(turn) ? 'Nothing was sent, and nothing will be now: ask them one short question,' : looksNoMore(turn) && LOOKS.some((look) => look === tool)
    ? 'Nothing more can be looked up: answer with what you have, in one sentence. If you did not find it, say so and ask which one they mean,' : undefined
  return what && `They hear none of that, and they are waiting. ${what} ${inSay(tongue)}`
}
/** An option no longer than this is said back as it is. */
export const BACK_LETTERS = 60
/** Whether a decision still waits is asked of a model where something was written since, and for no longer than this. */
export const STILL_MS = 1_000
/** What was just asked is what a "yes" is about, for this long. */
export const TABLE_MS = 10 * 60_000
/** Words of theirs that were cut off by their next ones before anything was said or sent for them. [verdict]: they were found to be theirs. */
export interface Ahead { id: string; heard: string; whole?: string; unsure?: string[]; loud?: number; from: number; isWhose?: true; isByName?: true; isFresh?: boolean; behindOwn?: { at: number; from?: number }; isAfterTouch?: boolean; verdict?: boolean; /** They called something off with it, and nobody had said yet whose words those were. */ off?: Answering['off'] }
/** A turn of theirs, as it is answered. */
export interface Answering extends Turn {
  /** The voice went under the first words to it: what it comes to is kept (self.ts `owes`). */
  isUnheard?: true
  /** It is said that their words are on their way, and what came of them is to follow. */
  outlasts?: true
  /** When the clip that ended before its orders were through was heard: the microphone is open since. */
  opened?: Promise<number>
  /** What came of its orders waits until they are through, and is said or kept then: the turn is not over before. */
  saying?: Promise<void>
  /** They had heard that it goes, could speak, and went on to something else: where it does not get there they are told. */
  isLeftGoing?: true
  /** They call off what they had said in [was], before it went. [waiting]: whom that was for. */
  off?: CalledOff & { was: Answering; waiting: Unsent[] }
  /** The one that asked has been told that another does it: they hear so once. [instead]: that other one did not get it yet. */
  knows?: { sent: Turn['sent']; isSaid?: true }
  instead?: Exchange['instead']
  /** Their words alone, where an order that is written down already is heard once more with them: the record has it once. */
  saidAs?: string
  /** Code has all of the answer to it. */
  codes?: { text: string; stands?: Stands }
  /** Asked right behind the answer, of orders that did not go: until it is said, nobody was asked. [stands]: what a yes to it is to, where it had been read back before. */
  /** [besides]: what they had said beside it and an order for another, and what is asked with that in it: it goes with what went to neither. */
  /** [isNext]: another order of the breath before, that waited for the answer to the first. */
  also?: { text: string; again: Again[]; stands?: Stands; isNext?: true; besides?: { said: string[]; isOver: boolean; before: string; to: string; with: (limit: string) => { text: string; stands: Stands } } }
  /** What was before them, and is once they are through (`lapsed`). */
  lapses?: State['lapsed']
  id: string
  /** They said something of their own beside their answer: the next of what they picked comes after that. */
  goesOn?: true
  /** They asked for an idea, and there was no other. */
  wished?: true
  /** Nothing could be made of their words, and Chief only asks what they meant. */
  asksWhat?: true
  since: number
  /** It was quiet as they spoke: they hear their answer all the same, while they talk. */
  isOnQuiet?: true
  /** The end of their words: its clock runs from there. */
  from: number
  /** When they said it, or began to, where this is the rest of it: a microphone waits twelve seconds behind a half, and `from` is behind those. */
  spokenAt?: number
  /** Told as they were at the pause: whether the last of them are the same. Until that is known no tool does anything. */
  lastWords?: { same: Promise<boolean>; tell(are: boolean): void }
  /** For the log alone: when its words were known to be theirs, when its first sentence stood there whole, and how long the first check of one took. */
  saidAt?: number
  firstAt?: number
  checkMs?: number
  /** Stops the model alone. */
  over: AbortController
  /** It is over, and what it sent has come to its end: only then is that remembered with it. */
  ended?: Promise<void>
  abort: AbortController
  asked?: Advised
  /** Its answer was given, or there is none to give. */
  spoken: boolean
  /** The clip its answer has begun in, while more of it comes, and what of that the model wrote. [taken]: whether the Pro has the first of it. */
  clip?: Clip
  taken?: Promise<boolean>
  words: string
  /** The yes or no that the model answered with, where it is heard. */
  front?: Fronted
  /** How many of [sent] they were told of. */
  told: number
  /** What code did, for whoever watches, and what the model made of it each time it was asked. */
  code: string[]
  runs: Run[]
  /** What Chief said last stands on this. */
  stands: Stands
  /** What code said while nothing else was. It is in the clip, and no part of the answer. */
  held?: string
  /** What Chief had offered to tell an agent, and they said no to in the same breath as this. */
  refused?: Stands['offer']
  /** They are being asked what a second reader was not sure of. */
  asking?: Promise<void>
  /** That question is code's own, made before the model is through. */
  isAsking?: true
  /** They asked something beside an order: what the model answers to that, once it is written, and nothing of the order in it. It is heard before what code asks of the order. */
  answer?: () => Promise<string>
  /** What waits of all that the model ordered in one message: the first is asked about. */
  /** How they want otherwise what was read back for several, each its own: what the model makes of it has that in it. */
  mustHave?: string
  seconds?: { of: Turn['calls']; all: Array<Pick<Second, 'agents' | 'words'>> }
  /** These words are for Chief, as far as code can tell: an answer, an order, or about what it follows. */
  isOurs: boolean
  /** The words themselves make sure of that: they name Chief, an agent or what waits, or answer what was just asked. Else the model is asked. */
  isSure?: boolean
  /** The line to them broke since Chief said what stands: a bare yes or no is to it only once it was said again. */
  broke?: true
  /** Something else came in between since they were asked what is before them: a yes, or a no, is to it no more. */
  isFar?: true
  /** "Ừ." behind what asked them nothing, with a question of before still there: it is to that, or a nod. */
  isNod?: true
  /** They name an agent, or what waits. */
  isNamed?: boolean
  /** Others are about, and this may be to them. Before it asks back or says that nothing went, Chief asks the judge: it has to be sure (much), or not against it (little). */
  vague?: 'little' | 'much'
  /** A stop right behind their own order: alone it goes to that agent, and with others about, in any words, they are asked, whoever said it. */
  isStop?: true
  /** They said it with the name. */
  isByName?: true
  /** It was read back for [all] of these, and their yes named some of them: [ids], the others, wait. */
  others?: { ids: string[]; all: string[] }
  /** It tells how loud they are: nobody else can have said it, or it came from as near as they mostly are. */
  isMeasure?: boolean
  /** Others are about, and that was more likely one of them, or nobody can be sure that it was not: counted where Chief speaks to it (talk.ts `counts`). */
  isOthers?: 'other' | 'unsure'
  /** What the judge gave of whom these words were for, or that it came too late. */
  whomOdds?: number | 'late'
  /** Ours gave it, in place of the model that is asked first: it is less sure of what is for Chief. */
  isByOurs?: true
  /** The first they said after a touch of theirs, whatever that was: who touches the Pro stands at it. */
  isAfterTouch?: true
  /** Nobody can be sure that it was theirs at all: what it would send is asked first. */
  isWhose?: true
  /** They asked whether something got there, and it did not: what is offered with that goes at their yes alone. */
  isOfSent?: true
  /** It cut Chief short while the order before it was still going: it is to that one. */
  isToSending?: true
  /** What was before them has had its answer (Talking.given): these words are to what goes, or went, by that. */
  isGiven?: true
  /** It came from much farther away than they mostly are. */
  isAcross?: true
  /** They are for Chief, and nobody doubts it: they name it, or the model that is asked whose they are says so (toWhom.ts). What is for Chief
   *  never ends in silence. */
  isMine?: true
  /** The first they say after they stopped Chief with a touch. */
  isAfterStop?: boolean
  /** Lunch, the door, the weather: something in them is the room's, whatever else is in them. */
  isOfRoom?: true
  /** They are, and what makes that sure is that nobody else was heard here lately. */
  isHome?: true
  /** How loud their voice was, in dB of full scale. */
  loud?: number
  /** One word right behind Chief's last, as near as theirs are, that the judge has for the room's: made out wrongly, more often than not. */
  isOneWord?: true
  /** Why these words are for somebody else in the room: nothing is said to them, and no model is asked. */
  forRoom?: string
  /** That is a doubt alone: nothing says whom they are for. */
  isDoubt?: boolean
  /** It is a call beside the Pro, whatever is in it. */
  isCall?: true
  /** Another Chief said it beside this one, word for word (room.ts). */
  isChiefs?: true
  /** The model was asked, and took them for the room's (toWhom.ts). */
  isRooms?: true
  /** How sure the model is that they are for Chief (toWhom.ts): asked once. */
  whom?: Promise<number | undefined>
  /** The same, where that was in doubt: without it they are taken for Chief's. */
  odds?: Promise<number | undefined>
  /** What the model was asked for it before all else was known. */
  early?: AskedEarly
  /** That was at their pause, and these were their last words too. */
  isSincePause?: true
  /** What code will most likely say to it: its voice is made since their pause, and none of the model's in its place. */
  likely?: string
  /** The language of the talk before it. */
  tongueWas?: Tongue
  /** The first they say after a tap: for Chief, whatever they are about. */
  isFresh?: boolean
  /** The first they say behind what Chief said by itself, when that was, and from when on their talk was in which it came. */
  behindOwn?: { at: number; from?: number }
  /** What they said after a yes that had a full stop behind it: that is heard after it. */
  rest?: string
  /** Nothing is said to it, and why (silence.ts). */
  silent?: Silent
  /** Code knows that they want no word to it: they took note of it. */
  wantsNone?: true
  /** Something was said in it that is no bridge over the wait. */
  isAnswered?: true
  /** It is for Chief by where it was said, whoever the judge takes it for (silence.ts `isToChief`). */
  isToChief?: true
  /** It came from as near as they are, and nobody else was heard: another thing named right behind their order is for Chief. 'surely': no softer than they mostly are. */
  isByThem?: 'surely' | 'perhaps'
  /** From much farther away than they are: what they hear of it, and nothing else comes of it. */
  asksCloser?: string
  /** To their answer from there to that question: what they hear, and [drops] that the order is gone. What was asked stands on otherwise. */
  fromFar?: { text: string; drops: boolean }
  /** From there it was asked or said while a question of Chief's stood before them: that stands on behind it. */
  keepsOpen?: Before
  /** From there, and nothing came of it: none of it is theirs, and nothing of it stands with their next words. */
  isNoneOfTheirs?: true
  /** From there it says stop, while something of theirs goes on: they are asked whether that is to stop. */
  isFarStop?: true
  /** What they said beside an open question is an order to another agent, and what that one is to do (orderToOne.ts). */
  orderToOne?: { agent: string; words: string }
  /** What they had said right before this and got no answer to, as this came while it was thought about: the first of it first. */
  ahead?: Ahead[]
  /** They went on, and its words are heard again with the next ones: it is no exchange of its own. */
  isWithNext?: true
  /** Whose words these are is known already, and nobody is asked again. */
  verdict?: boolean
  /** They heard that there is no clock for what they want beside an order (ownClock.ts). */
  isClockTold?: true
  /** What they want of Chief itself beside an order was done, or they heard that it cannot (ofChief.ts). */
  isOwnTold?: true
  /** What came of the orders that they took back first, before [heard]. */
  unsent?: string
  /** All they said, where a part of it is done already and [heard] is the rest. */
  whole?: string
  /** What had stood whole at the pauses of the same recording, where more was heard behind it: the longest first. */
  stood?: string[]
  /** Nobody else was heard in this talk, and it names an agent of theirs: the judge's no was not heard for that. */
  isNamedHere?: true
  /** It stopped in the middle, and nothing more came of it. */
  isHalf?: true
  /** They asked something beside a wish for quiet: that is answered, and then it is quiet until this. */
  quietAfter?: number
  /** They want quiet until something that code cannot place, and it is until this where the model sets no time. */
  quietElse?: number
  /** They want quiet until then, behind this: what has to be asked first is asked, and the quiet begins with what they say to it. */
  quietFirst?: number
  /** They have had enough after this: what they answer goes, and nothing comes after it. */
  isLast?: true
  /** What an agent asked was handed to another one in this turn. */
  isHanded?: true
  /** It failed once, and was asked again. */
  isAgain?: boolean
  /** A question that came with an order, and stands to be answered. */
  left?: string
  /** Whom they spoke of beside those who got something, and who got nothing. */
  missed?: Missed[]
  /** Another reader found an order in these words, which alone do not show it (orders.ts). */
  isFound?: true
  /** What that reader makes of these words: it is asked once. */
  orderIn?: { of: string; says: Promise<boolean | undefined> }
  personIn?: { of: string; says: Promise<boolean | undefined> }
  /** [maybe] is only what that reader made of them, or could not say: what the model was asked by is the same. */
  isMaybeRead?: true
  /** They answered what they were asked, or gave an order; or it looks as if they gave one. */
  acting: boolean
  maybe: boolean
  /** The option that words nobody could follow may have been. */
  unclear?: number
  /** An order for many, to be asked about first. */
  crowd?: Stands['crowd']
  /** The model is theirs until they are answered: called at the end. */
  release: Array<() => void>
}
/** What Chief said last. [was]: what it had said before that, while nobody knows yet whether the Pro takes this. */
export interface Before extends Stands { text: string; /** With what Chief would do behind it, where that was said ([advice]). */ full?: string; at: number; step: string; was?: Before; /** The line to them broke since. */ broke?: true }
/** What Chief says, and what it comes from. [keeps]: their next words are to this, said before it, and not to these. */
export interface Words extends Stands { text: string; answers?: string; from: string[]; decision?: string; code?: string[]; ends?: true; quiet?: string; keeps?: Before; /** Nobody waits for it now: said only into a silence. */ isNews?: true }
/** It put something of its own to them: a yes is to that, and not to the question before it. */
export const putsOwn = ({ offer, crowd, things, again, leaves }: Stands = {}): boolean => [offer, crowd, things, again, leaves].some((one) => one !== undefined)
/** What of a line stands for their next words. */
export const standsOf = ({ went, put, asks, advice, took, tookLeft, redo, second, offer, quote, isBack, means, isAgain, later, crowd, things, whose, again, leaves, left, opens, tells, did, cameFor, picks, rest, queue, replyTo, near, which, place, several, isPast, looks, forMe, halfOf, isAllSaid }: Stands): Stands => Object.fromEntries(Object.entries({ went, put, asks, advice, took, tookLeft, redo, second, offer, quote, isBack, means, isAgain, later, crowd, things, whose, again, leaves, left, opens, tells, did, cameFor, picks, rest, queue, replyTo, near, which, place, several, isPast, looks, forMe, halfOf, isAllSaid }).filter(([, one]) => one !== undefined))

/** What Chief said that it would do of what it asked, or read back as theirs. */
export const wouldDo = (last: Before | undefined): number | undefined => last?.put?.option ?? last?.advice?.option
/** Whether [last] left them something to answer. */
export const isAskedBy = (last: Before | undefined): boolean => last !== undefined && (putsOwn(last) || last.second !== undefined || last.put !== undefined || last.opens !== undefined || last.text.includes('?'))

/** They said more in the same breath, and nothing is before them for that. What Chief came for waits still. */
export const onlyCameFor = ({ cameFor }: Stands): Stands => (cameFor ? { cameFor } : {})

/** What a talk is opened with. */
export interface TalkOptions {
  book: Book
  reader: Reader
  decisions: Decisions
  notes: Notes
  delivery: Delivery
  devices: Devices
  session: Session
  /** A call with room to think, for the sentence of what came of an order (report.ts). Left out, code has its own. */
  report?: Reason
  /** The same with no room to think, for whoever waits to hear how it stands (askedFor.ts). */
  standing?: Reason
  /** The model refuses us, as another call has found already (reach.ts). */
  isOut?: () => boolean
  /** One call was refused: whether all are, known once a plain word was asked. */
  checkOut?: () => Promise<boolean>
  /** Our server could not be reached a moment ago (reason.ts). A slow one is there. */
  isCutOff?: () => boolean
  /** All who speak with them refused a moment ago, as too much was asked of them (reason.ts). */
  isLimited?: () => boolean
  /** What their words say to a decision, by a second reader (reads.ts). Left out, what code or the model reads goes alone. */
  reads?: (asked: Heard, signal: AbortSignal) => Promise<Reading | undefined>
  /** The log of the odds that something heard was for Chief, and not somebody else's in the room (toWhom.ts). Left out, code alone tells. */
  whom?: (asked: Overheard, signal: AbortSignal, byOurs?: () => void) => Promise<number | undefined>
  /** How likely it is, from 0 to 1, that they were through as they paused (through.ts). Left out, nobody has an idea. */
  through?: (asked: Paused, signal: AbortSignal) => Promise<Chances | undefined>
  /** The log of the odds that something softer behind their words is theirs (line/whose.ts). Left out, nobody has an idea. */
  aside?: (asked: HeardThere, signal: AbortSignal) => Promise<number | undefined>
  /** Those of its sentences that are so by what it was told (borne.ts). Left out, none is taken for so. Undefined: nobody could say. */
  bears?: (asked: Stated, signal: AbortSignal) => Promise<string[] | undefined>
  /** Whether an agent wrote what Chief is about to say that it said (quotes.ts). Left out, nobody looks. */
  /** Whether what an agent gave back lets nobody in (opens.ts). Left out, a few odd words to a question for words stay on its screen. */
  opensNothing?: OpensNothing
  wroteSo?: (asked: Quoted, signal: AbortSignal) => Promise<boolean>
  /** Whether what they had asked an agent for is done, by its last words (done.ts). Left out, nobody could say. */
  isDone?: (asked: Ending, signal: AbortSignal) => Promise<boolean>
  /** Whether they state that what they were asked is done or not needed, or take their answer back (gone.ts). Left out, the reader's word is enough. */
  ends?: (asked: MaybeGone, signal: AbortSignal) => Promise<Ends | undefined>
  /** Whether the quiet they asked for is over with what they say (quietOver.ts). Left out, nobody could say. */
  isQuietOver?: (said: OnQuiet, signal: AbortSignal) => Promise<boolean>
  /** Those of its sentences that have nobody think that something went, where nothing did (claims.ts). Left out, all are. */
  claims?: (asked: Claimed, signal: AbortSignal) => Promise<string[]>
  /** Whether what they said beside a question bears on it (touchesIt.ts). Left out, or with no answer in time, it does. */
  touches?: (asked: MaybeTouches, signal: AbortSignal) => Promise<boolean | undefined>
  /** Whether what Chief knows is the very thing that they want an agent asked for (tellsIt.ts). Left out, or with no answer in time, it is not. */
  tells?: (asked: MaybeTells, signal: AbortSignal) => Promise<boolean | undefined>
  /** Which part of an order that just went the thing behind their no takes the place of (otherPart.ts), and null for none. Left out, nobody could say. */
  otherPart?: (asked: OtherPart, signal: AbortSignal) => Promise<string | null | undefined>
  /** Whether an order for an agent is in what they said, where nothing in the words shows it (orders.ts). Left out, nobody could say. */
  orders?: (asked: MaybeOrder, signal: AbortSignal) => Promise<boolean | undefined>
  /** Whether what stands where a name does is an agent's, misheard, or a word of its own (nearName.ts). Left out, nobody could say. */
  isMisheard?: (asked: MaybeName, signal: AbortSignal) => Promise<boolean | undefined>
  /** What an order makes of those before it to the same agent (changed.ts). Left out, or undefined of one of them: nobody could say. */
  becomes?: (asked: MaybeChanged, signal: AbortSignal) => Promise<Array<Becomes | undefined>>
  /** An order that was read back and what they leave out of it, as the one order that is left (oneOrder.ts). Undefined: nobody could write it. */
  oneOrder?: (asked: TwoInOne, signal: AbortSignal) => Promise<string | undefined>
  /** A decision as its agent wrote it, where [decisions] has it in the language they talk in (inTheirs.ts). */
  asWritten?: (d: Decision) => Decision
  /** What a question is called in the language they talk in, where its own is another (topics.ts). Left out, nobody could say. */
  topicElse?: (asked: OtherTopic, signal: AbortSignal) => Promise<string | undefined>
  /** Whether they call somebody in the room by name, and say it to that one (toWhom.ts). Left out, nobody could say. */
  called?: (asked: MaybeOrder, signal: AbortSignal) => Promise<boolean | undefined>
  /** How Chief goes about what waits for them (decide/mode.ts). Left out, with the question alone. */
  modes?: Pick<Modes, 'get' | 'set'>
  /** What thinks up ideas of Chief's own (ideas.ts): asked for one, where none is open. Left out, there is none. */
  ideas?: Ideas
  /** The model that answers them is not on our own servers (model.ts): they are told so when they ask where their words go. */
  isElsewhere?: boolean
  /** That model is another than the looks', so these go on while they talk (reason.ts `holdLooks`). */
  isApart?: boolean
  /** The model that talks with them is their own ("Your own model", model.ts): where it fails, they are told it is theirs. */
  isTheirs?: boolean
  /** They touched: it is tried now. */
  tryNow?: () => void
  /** A talk is over. */
  ended?: () => void
  /** They are at LIVE, with their agents themselves (line/line.ts): Chief begins nothing. */
  onLive?: () => boolean
  /** They heard there what that agent wrote: it is told. */
  heardThere?: (agent: string, message: Pick<ChiefMessage, 'at' | 'text'>) => boolean
  /** Whether another app has the computer's microphone: Chief begins nothing by itself while it has (microphone.ts). */
  isMicHeld?: () => Promise<boolean>
  /** Tells that now and at each change, until it is stopped. */
  watchMic?: (told: (isHeld: boolean) => void) => () => void
  log: Log
  now?: () => number
  limits?: Limits
  trace?: Trace
  /** The last step about a decision (steps.ts). */
  about?: (decision: string) => string | undefined
  /** What was not looked at yet: until there is none, "nothing needs you" is not said. */
  behind?: () => Behind
  /** Whether a decision still waits for them, asked for so many ms at most (think.ts). */
  still?: (decision: string, ms: number) => Promise<boolean>
  /** An agent stands still on it, and its time is within the next 24 hours or was up to an hour ago (list.ts). */
  isUrgent?: (d: Decision) => boolean
}

/** That, with what it is where it was left out. */
export interface Given extends Required<Omit<TalkOptions, 'trace'>> {
  /** [trace], before each step is made part of the talk it is in. */
  write: Trace
  topics: Topics
}

/** What changes as a talk goes on. */
export interface State {
  /** The talk that is on, a block of all that happens in it for whoever watches. */
  talking?: { step: string; at: number; /** They were asked whether what was heard behind their tap was for Chief: once is enough. */ hasAskedWhose?: true; /** They were asked back with this, and nobody had made out what they wanted (silence.ts). */ askedBack?: string; /** What was said last to somebody else in the room, as far as the model could tell. */ passedAt?: number; /** What an offer of the model's has in this talk alone (offerMark.ts). */ offerCode: string; isLater?: true; /** An idea of Chief's own came in it: one in a talk. */ hadIdea?: true; /** They heard in it what Chief took for them. */ hasTook?: true; /** They tapped, and have said nothing yet: their first words are for Chief. */ isFresh: boolean; /** They touched it to talk. */ isOpened?: true; /** They stopped it with a touch, mostly to speak themselves. */ isStopped?: boolean; /** They sent what they were saying with a tap, so that is all of it. Until the microphone is open again. */ isSent?: true; /** Its last answer was no more than which, or what, they meant. */ hasAsked?: true; /** What came of orders they took back, not said yet. */ canceled?: string; /** Words that sound like an agent's name, and were asked about (nearName.ts). */ maybeNames?: string[] }
  /** What thinks gives way while they talk, a minute past the last word at most: a talk whose end was never told holds nothing. */
  holding?: { release: () => void; idle: NodeJS.Timeout }
  endedAt: number
  /** That their own model for talking failed was said: once while Chief runs on it. */
  toldTheirs: boolean
  /** The last one ended as nobody said anything more. */
  isFaded?: boolean
  /** Since when a Pro is there. */
  proAt?: number
  readonly trace: Trace
  readonly brief: Brief
  /** The last of what was said, on every computer of theirs. */
  past: Exchange[]
  /** What was heard and got no word of Chief's: judged to be for the room, or to break off. What it says of a part stands with the question all the same (asksBack.ts stoodFor). */
  unanswered: Exchange[]
  /** The exchange that a bare yes with no word to it came behind (anew.ts, isYesPastNod). */
  nodded?: string
  tongue: Tongue
  /** When the newest line was written. Each is written after those it follows, whatever the clock there says, so of two
   *  computers' lines the last is known: by their clocks alone, a yes went to the question before it. */
  lastAt?: string
  /** What came of the orders that went through Chief. */
  readonly reports: Reports
  /** Which decisions were put before them, when Chief last began a talk, and until when they want none. */
  readonly begun: Begun & { raised: Map<string, Raised> }
  /** What Chief last began with, as long as they have said nothing. */
  opened: string[]
  /** Words that an agent did not have yet when they were sent, whenever that was: until their end is known. */
  /** What came of these was told only as a number (brief.ts, Exchange), and when. */
  readonly counted: Map<string, number>
  readonly underWay: Map<string, NonNullable<Exchange['sent']>[number]>
  /** [kept]: put off as they want time for it, and what Chief said to that, '' once it was put to them again. In this talk they may still have it. */
  table?: { id: string; at: number; kept?: string; /** The line to them broke since. */ broke?: true }
  /** What the talk before this one had asked last, or what was put to them since they spoke: a yes is not to that, and it is put to them again. */
  askedLast?: { id: string; at: number; /** What Chief said that it would do. */ would?: number }
  /** What was read back or offered, and is before them no more: they were silent since, or cut it off before its end. A yes is not to that, and it is put to them again, once. */
  lapsed?: Before & { /** They asked something else since. */ isBehind?: true; /** Its agent was asked something of it first: what comes meanwhile leaves it so. */ isAsked?: true }
  /** When a call beside the Pro was last heard. */
  callAt?: number
  before?: Before
  /** What they picked and has not come yet: it goes on with the next by itself. */
  queue: string[]
  /** What else Chief named as it began, where they said yes to that: the next comes once the one before it is through, as long as they stayed with it, [of], since [at]. */
  after?: { ids: string[]; of: string; at: number }
  /** As they came back something waited, [ids]: what they had asked for and was done by then, [at], comes once that is through (owed.ts). */
  then?: { ids: string[]; at: number }
  /** Of more they were asked a minute for so many: that these are done with is said after the last. */
  some?: number
  /** Those the session has not been told of: a new one, what code answered by itself, or what was said at another computer. */
  unheard: Exchange[]
  current?: Answering
  /** The last one that was cut off while something of it was on its way. */
  stillSending?: Answering
  /** The end of the words by which something went last, and when they were heard: what they say behind those is behind the order, however soon it comes. */
  lastOrder?: { t: string; from: number; /** What it answered: "Yes" does not say what it lets happen. */ of: string[] }
  /** When they asked something whose answer was cut off. */
  askedLately?: number
  /** The step of the question whose answer that turn was giving, or had given, as it was cut off: Chief had said nothing since, and it stood on.
   *  It has its answer: one "Yes.", made out a second time, gave an order twice (2026-12-31). */
  given?: string
  readonly feelings: Feelings
  readonly voice: Voice
  /** When what they did not hear to its end was said: that was not told. */
  readonly halfHeard: Set<string>
  /** Which way "sent" is said next: never twice the same in a row. */
  way: number
  /** The step of what they are saying now, there from the moment the microphone opened. */
  listening?: { step: string; at: number }
  pro?: ProState
  /** They wanted quiet until then. It holds from their word on: the devices are set so only once that was said to them (`isTold`: it went out). `isOver`: so with
   *  its end, which holds against the devices' last word on it until they say it too. */
  /** Quiet that begins behind their answer to what Chief has asked first, and until then waits: [of] is the question that is over with that answer. */
  quietNext?: { until: number; of?: string }
  hushed?: { until: number; isTold?: true; isOver?: true }
  isQuiet(): boolean
  isLocked: boolean
  /** What an agent had written was refused by the model server: until then none of it is quoted to Talk. */
  bareUntil: number
  /** What they said is solved, or not wanted, in this talk: no question of Chief's offers it again. */
  readonly lean: Set<string>
  /** Whose question was put to them a second time in this talk: that is once more at most. */
  readonly put: Set<string>
  /** Orders of theirs that nobody had done, and that they were asked about already: once is enough. */
  readonly reminded: Set<string>
  /** The words of [turn], or of what went or goes last, with what those answered. */
  orderOf(turn?: Answering): string
  /** Their orders and answers of the last day that reached an agent, the newest last. */
  ordered(): Order[]
  /** What they had begun to say when a pause cut it. */
  short?: { text: string; said: string; at: number; /** When they said it: `at` is behind the silence the devices waited through. */ spokenAt: number; /** The talk, and Chief's last line in it: behind another question, in another talk or once Chief has answered it, it is over. */ to: string; unsure?: string[]; loud?: number; /** They thought aloud: an answer that comes then stands by itself. */ isAloud?: true }
  /** What was finished while they were away, until they were told. */
  finished: Array<NewSince['finished'][number] & { isDone?: boolean; /** They heard what its agent said of it. */ isTold?: true }>
  /** And what stopped on an error meanwhile. */
  broken: NewSince['broken']
  /** What they told Chief today, for a conversation begun anew (toldChief.ts): of the talk held here at once, of the whole day once read. */
  theirs: Theirs[]
  /** When they last came back after being away. */
  backAt: number
  late: Late
  byes: number
  /** How often in a row every word of theirs was doubted, and the turn that was counted last. */
  garbled: { in: string; times: number }
  closed: boolean
  /** The microphone is open for them, and looks give way. [isStill]: nobody has spoken into it for PAUSE_MS, as far as is known here: that is a pause. */
  speaking?: { release: () => void; late: NodeJS.Timeout; still: NodeJS.Timeout; isStill?: true }
  /** When a clip of Chief's last came to its end. */
  saidAt?: number
  /** When the first sound of a clip was last with the Pro. */
  soundAt?: number
  /** What Chief said last, once that is over: news, and cut by them. */
  saidLast?: { at: number; isNews?: true; isCut: boolean }
  /** Told as they are through, or had said nothing: what came of an order waits for that (says.ts). */
  isThrough?: (() => void) | undefined
  /** They paused in what they say, and it was no lamp, no other Chief and nobody far off. */
  hasBegun?: boolean
  moments: number
  greeted: number
  /** Words of theirs that were held, and never reached their agent: by the row they wait in now, or an id of their own. */
  readonly lost: Map<string, Again>
  readonly opening: Opening
  /** Which moments suit them (moment.ts). */
  readonly moment: Moment
  readonly heldSteps: Map<string, string>
  readonly heldWhy: Map<string, string>
  /** They paused, and this may be all they say (early.ts). Nothing is said, sent or kept on it: "yes" may go on "but not Europe". [tongue]: the
   *  language of the talk before it. */
  guess?: { turn: Answering; tongue: Tongue }
  /** The last pause that had words of theirs in it. That the microphone is open tells of none. */
  newest?: string
  /** What the model was asked, and nobody heard its answer to: it is told so. */
  unsaid: string[]
  readonly unfollow: () => void
}

/** What brings a turn to its answer (talk.ts). */
export interface Turns {
  /** Nothing says that it was somebody else, or that it was heard wrong: not from far, no word in doubt, and nobody else has spoken since Chief did. */
  isOwnVoice(turn: Answering): boolean
  /** What is being talked of as they say this: whose, and which question that is open for it (matter.ts). "That deadline", "it" and "the other one" are of this, and never of what is on the table. */
  /** The last short question that the model wrote for one of theirs: none of its words need be in that. */
  askedShort?: { of: string; said: string }
  /** What they said a bare no to, and Chief has not asked again since: no bare yes is to that. */
  turnedDown: ReadonlySet<string>
  matterOf(turn: Pick<Answering, 'heard' | 'whole'>): Matter | undefined
  /** How a second reader reads their words to that question: once for each. */
  readingOf(turn: Answering, q: Heard['d'] & { id: string }): Promise<Reading | undefined>
  raise(id: string, at: number, isMissed?: true): void
  nameOf(id: string): string
  /** Every agent that an answer to this decision goes to, by name: "Shall I tell Site?" had gone to both that waited on it. */
  whoHas(id: string): string
  /** Its question itself was said to them, and not only that there is one. */
  hasHeard(id: string | undefined): boolean
  /** Which of an agent's open questions a place in a list, or a yes, is to (whichOpen.ts), of these agents or of whom they name: those it may be, where nobody can tell. */
  whichFor(turn: Answering, agents?: string[]): Decision | Decision[] | undefined
  /** Nothing goes, and they are asked which of these. */
  askWhichOpen(turn: Answering, its: Decision[]): Promise<void>
  /** Whom an order has gone to since that was asked, where nothing in their words is of the question: it may change the order. */
  ofOrder(turn: Answering, d: Decision): string[] | undefined
  /** Whom Chief has just told something, where nothing was asked since and these words name nobody: they are of that first, and not of what waits. */
  justTold(turn: Answering): string[] | undefined
  /** [words] only stop, right behind what went and cannot be taken back, and the question of another that came with it is not about a stop: they are to what went. */
  stopsForGood(turn: Answering, words: string): 'goes' | 'asks' | 'which' | undefined
  /** A no in any form right behind an order of theirs, and the last that was said is of that alone: that order stops. `asks`: the no is of a part of it, or may only put it off. */
  /** From when a no counts as right behind the order that went last. */
  behindFrom(): number
  stopsFlat(turn: Answering, words: string): 'goes' | 'asks' | undefined
  /** In so many words something is to stop: a bare no is none. */
  callsStop(words: string): boolean
  /** Whom [words] would stop, of those who got something of theirs in [here]: who works on it still, or was to do what cannot be taken back. */
  wouldStop(words: string, here: readonly Exchange[]): string[]
  /** Something went in [here] that cannot be taken back. */
  hasLasting(here: readonly Exchange[]): boolean
  /** When they last heard that they sound far away. */
  closerAt?: number
  /** "Stop Site?" */
  askToStop(turn: Answering, agents: string[], words?: string): Promise<{ said: string; stands?: Stands }>
  /** The agent whose order of these seconds they put right, naming nobody. */
  rightsWho(turn: Answering): string | undefined
  /** [message], that went to another in these seconds, is for [agent] by what they say now: that other is told to stop. */
  /** They do not want [order] after all. */
  isOff(words: string, order: string): boolean
  /** "No. The telescope.", right behind an order, is all of it: nobody stops in the middle there. 'open': "No, the top of". */
  standsAnew(words: string, /** When they said it. */ at: number): 'whole' | 'open' | undefined
  /** "No. The telescope.", right behind an order: that order with the telescope in it. Undefined where they say no such thing. [goes], once the model did nothing with it and would say [says]: false where that is said. */
  putsOther(turn: Answering): { /** It reads as a thing, whatever it takes the place of. */ isThing: boolean; isSure: () => Promise<boolean>; /** A part of their order, or nobody could say of what. */ isOfIt: () => Promise<boolean>; goes: (says: string) => Promise<boolean> } | undefined
  /** The order of these seconds, where they say that it is for another than the one that has it ([agent]). */
  liesOpen(turn: Answering): { agent: string; order: string; id?: string } | undefined
  movesTo(turn: Answering, agent: string, message: string): ReturnType<NonNullable<Answering['moves']>>
  /** They are asked whether it is for those. */
  askBehind(turn: Answering, agents: string[]): Promise<void>
  stayOn(): void
  iso(at: number): string
  /** What came of this order they were not told, or not when it was said to an empty room: that once more (opening.ts). */
  isNews(order: string): boolean
  /** The agents they name, as they were heard. */
  namesIn(words: string): string[]
  /** Nothing is said to what was heard, and they are listened to on. [renews]: it was for Chief, so for twenty seconds anew, once after each
   *  of its clips: a full office says "yeah" for as long as one listens. */
  /** Nothing is said, and they are listened to. [answers]: the note that ends with it, where that is not of the turn at hand. */
  listenOn(renews?: true, answers?: string): Promise<void>
  /** Nothing is said to [turn]: what comes of that is told at its end, in one place (silence.ts). */
  leave(turn: Answering, silent: Omit<Silent, 'why'> & { why?: string }): Promise<void>
  /** `acting`: these words answer what they were asked, or are an order. `maybe`: they begin as one does, and name an agent or
   *  what waits. */
  /** What the model says of whom [turn]'s words were for: how sure it is that they were for Chief. Undefined: nobody could be asked. */
  whomOf(turn: Answering): Promise<number | undefined>
  /** The same, where code is in doubt whom [turn] is for. */
  oddsOf(turn: Answering): Promise<number | undefined>
  /** With all else that tells whose [turn]'s words were: under 0 they are the room's. */
  weighs(turn: Answering, odds: number): number
  /** Nothing was said to it: said again it is theirs. */
  passesOver(turn: Answering): void
  /** Others speak here, so many that what makes no sense is theirs. */
  isCrowded(): boolean
  /** Others were heard here in the last seven days (toWhom.ts): it weighs whom words are for, and nothing else. */
  mayBeHeard(): boolean
  /** So a talk here had it that ended [at]: others work beside this desk. */
  wasOfMany(at: number): void
  /** Others were heard in this talk: written with each line of it, as Chief may stop before its end. */
  withOthers(): { many?: true }
  looksLike(heard: string, asked: Decision | undefined, earlier: string | undefined): Pick<Answering, 'acting' | 'maybe' | 'isOurs' | 'isSure' | 'isNamed' | 'isOfRoom' | 'isHome' | 'forRoom' | 'isDoubt' | 'isCall' | 'isChiefs' | 'mayBeCall'>
  /** Their order that Chief asked back about, when these words answer that. */
  unfinished(): string | undefined
  /** What answers [heard] from now on. [whole]: what they said, where something only led up to that (lead.ts). */
  turnOf(id: string, heard: string, more?: { ms?: number; unsure?: string[]; loud?: number; whole?: string; isGuess?: true }): Answering
  /** The words of [turn] are all they said: the talk goes on with them, and what a touch or a stop of theirs led up to has come. */
  isSaid(turn: Answering, more: { ms?: number; from?: string; code?: string[] }): void
  /** Brings [turn] to its answer. */
  run(turn: Answering): Promise<void>
  /** The session holds nothing that it can be sure of: it is told all of it again. */
  tellAnew(): void
  go(doing: Promise<unknown>): void
}

/** One talk: what its parts share, and how each reaches the others. */
export interface Talking extends Given, State, Turns, Makes, StandsOn, Answers, Says, AsksBack, ByList, ByCode, Standing, ByModel, Early, Lost, OwedAnswers, Self, Tooks, Stretches {}
