/**
 * What Chief says in a talk: an answer once, in one clip however many pieces it comes in, a decision in its own words, and the clock that
 * keeps a slow model from being a silence.
 */
import { holdsOpen } from '../newOrder.js'
import type { Raised } from '../opening.js'
import { errorKind } from '../../../lib/log.js'
import { adviceSaid, asHeard, heedful, pickOf, takes, tookSaid } from '../../decide/advice.js'
import { yesTo } from '../../decide/yesTo.js'
import { finishOf } from '../../listen/presence.js'
import type { ChiefAgent, Decision } from '../../types.js'
import type { Exchange, Stands } from '../brief.js'
import { limitsIt } from '../behindIt.js'
import { shorter } from '../bring.js'
import { isStopping } from '../change.js'
import { isInApp } from '../../blocked.js'
import { onItsScreen } from '../still.js'
import { leavesUntold } from '../untold.js'
import { asksOwnMind } from '../ownMind.js'
import { isIdea, isOpen, unsayable, unspeakable } from '../check.js'
import { dropsForNow, IDEA_SAID, ideaBack, ideaLead } from '../initiative.js'
import type { Again, Sent, ToGo } from '../deliver.js'
import { lacksIt } from '../lacksIt.js'
import { foundNothing, isOfIt, isOfNone, isTheirDoubt } from '../anew.js'
import { missingTime } from '../back.js'
import { afterYes, asksToWeigh, asksTheQuestion, within, asksOfAll, asksWhatFirst, asksFact, onlyWhen, asksStatus, asksTaste, asksHowMuch, asksPicture, asksToHear, clauses, content, isAllDoubted, isOrder, isQuestion, isShaky, plain, saysNot, shares, tongueOf, type Advice, saysThanks, asksView, isForChief, isNo, beginsNo, leavesIt, doubts } from '../heard.js'
import { enoughUntil, putOffBefore } from '../opening.js'
import { isOfTheYes, isToOther, takesYesBack, toldTo, whomTold } from '../other.js'
import { narrows } from '../narrows.js'
import { behindAnswer, insteadSaid, inside, keyOf, isMore, limitsIt as limitsYes, type Second } from '../second.js'
import { asksChief, hushSaid, unsentSaid } from '../quiet.js'
import { givesIt, standsInOrder, tookItBack, tellsWhatWent, wentTo } from '../trueWords.js'
import { ownWordsFor } from '../eachOwn.js'
import { asksClock } from '../ownClock.js'
import { MODE_SAID } from '../../decide/mode.js'
import { modeIn, ofChief } from '../ofChief.js'
import { loudness, setLoudness } from '../volume.js'
import { isOfLast, isUnnamed, wentAlong, whichThingSaid, withoutWhatBefore, withoutWhatOf } from '../thatOne.js'
import { asksWhatWaits, leftSaid, thoseSaid } from '../picking.js'
import { bringsUp, nearTo } from '../near.js'
import { findAgent, handles, mentioned, NAMED, namedIn } from '../names.js'
import { asksToLeave, namesTwoWays, tappedSaid, unheard } from '../sound.js'
import { hasAll } from '../second.js'
import type { Marked } from '../offerMark.js'
import { bareWords } from '../lead.js'
import { LIKELY } from '../toWhom.js'
import { placeChosen } from '../readOut.js'
import { restOf } from '../saidWhom.js'
import { namesNoPart } from '../someStay.js'
import { asksWhatStays, cannotSaid, withoutAgain, namesSaid, whatToDoSaid, andKnowsSaid, INSIDE, bareOption, askSaid, hasThemDo, offersToAsk, passesOn, saysUntold, endsUntold, answerSaid, alongSaid, besideSaid, wentSaid, orderedSaid, chosenSaid, isBareNoted, waitsSaid, asksThemAgain, behindSaid, askedSaid, offersToDo, askingSaid, bothSaid, few, FEW, MOST_WHOLE, hardToSay, isUntold, MORE, MOST_LETTERS, nothingSaid, notSentSaid, offersLater, once, optionsSaid, othersWaitSaid, outcomeSaid, questionsIn, SAID, sayable, sentences, takesYes, promisedAsk, untoldWhat, withYes, sendItSaid, nothingWentSaid, list, stoppedSaid } from '../speech.js'
import { OF_THAT } from './asksBack.js'
import { GOT, MOMENTS } from '../../standby.js'
import type { Clip } from '../voice.js'
import { type Answering, type Before, standsOf, STILL_MS, wouldDo, type Talking, type Words } from './talking.js'

/** The model has begun to write: what it writes may be said in a moment. */
const WRITING_MS = 1_500
/** What an answer begins with, and need not once "I'm passing that on." was said. */
const OKAY = /^((?:\[\w+\] )?)(?:okay|got it|all right|ừ|được|oke)[,.!] (?=\p{L})(\p{L})/iu
/** A send that is over by then is told as it is: only a longer one gets a word before. */
const GOT_MS = 250
/** An order that has not gone: [message] is what the model would have sent. */
export interface Unsent { agent: string; words: string; message?: string }
/** What stands between two orders and says nothing of either. */
const JOINS_ONLY = /^(?:(?:and|then|also|please|okay|ok|oh|hey|chief|và|rồi|còn|với|nhé|nha|em|ơi)(?: |$))*$/u
/** What is said by what stood before it. */
const LEANS = /(?:^| )(?:it|its|them|they|their|those|these|that one|this one|the other|the same|too|as well|also|instead|nó|chúng|họ|cái đó|cái này|vậy|cũng|luôn)(?= |$)/u
/** So long after the last word of a clip the Pro has said that it is over, or never will. */
const HEARD_MS = 3_000

/** Something is wanted of them. */
const WISHES = 'needs?|wants?|waits?|waiting|asks?|asked|asking|questions?|cần|muốn|chờ|đợi|hỏi|câu hỏi', ASKED_FOR = new RegExp(`(?:^| )(?:${WISHES}|open|pending|your|pick|choose|choice|decide|decision|answer|chọn|quyết)(?= |$)`, 'u')
/** What stands right behind the name of who wants it. In "Garden asked Bakery for the size" that is not Bakery. */
const ITS_WISH = new RegExp(`^(?:(?:is|s|has|a|one|still|also|now|just|really|vẫn|còn|đang|cũng|có|một) )*(?:${WISHES})(?= |$)`, 'u'), OF_YOU = /(?:^| )(?:you|your|anh|chị|bạn)(?= |$)/u
/** What it would take of a question that it has just said: "Bakery asks: a fish or a crab? I'd say the fish." */
export const ADVISES = /^(?:so |and |but )?(?:i d|i would|i ll|i)(?: (?:just|rather|still))? (?:say|go|take|pick|choose|lean)(?: |$)|^my (?:pick|choice|vote)(?: |$)|(?:^| )(?:is|be) my (?:pick|choice|vote)$|^(?:theo (?:tôi|mình|em) )?(?:thì )?(?:tôi|mình|em)(?: (?:sẽ|thì|xin))? (?:chọn|lấy|nghiêng|nói là)(?: |$)/u
/** It is of what was said right before it. */
const GOES_ON = /^(?:(?:and|but|so|và|nhưng) )?(?:it|its|that|this|they|nó|họ|cái (?:đó|này))(?= |$)/u
/** Asked before a matter of its own, and never of what they had asked about. */
const A_MINUTE = /(?:^| )(?:(?:got|have) a (?:minute|moment)|có (?:một |ít )?phút|rảnh không)(?= |$)/u
/** Where a second thing is told in the same sentence. */
const JOINED = /[,;–—]\s+(?:and|but|while|và|còn|nhưng|mà)\s+/u
const NOT_THEIRS = 'what it added of another agent is not said: they had not asked about that, and it comes in its own time'
/** The same question goes to the same agent once in so long, and to so many at once. */
const ASKED_MS = 60 * 60_000, MOST_ASKED = 3
/** What went, as an exchange keeps it. [isFact]: a fact that they had told Chief, whose words are kept with it. */
export const sentOf = (sent: readonly Sent[], isFact = false): NonNullable<Exchange['sent']> => sent.map(({ agent, ok, unknown, held, asks, id, text: words, decision }) => ({
  agent, ok, ...(unknown && { unknown }), ...(held && { held }), ...(asks && { asks }), ...(id && { id, text: words, ...(decision && { decision }) }), ...(isFact && ok && { text: words }), ...(words && { went: words.split('\n')[0]!.slice(0, 200) }), ...(decision && { answers: true as const }),
}))

export interface Says {
  /** What was begun in this turn, and waits for its rest. */
  openClip(): Clip | undefined
  /** The clip it was said in, once the Pro took it. [on]: the clip it ends. */
  speak(words: Words, on?: Clip): Promise<number | undefined>
  /** What of [turn] never got there while it is quiet is asked about as the quiet ends. */
  keepsMissed(turn: Answering): void
  /** What no agent took of it, to be offered once more. */
  missed(turn: Answering): Again[]
  /** Gives a turn its answer, once: what became of what was sent, then [said]. [goesOn]: with the next of what they picked after it. */
  finish(turn: Answering, said_: string, more?: { knows?: true; heardBySession?: boolean; /** The model wrote it, and may hand over an offer with it (offerMark.ts). Code says itself what it offers. */ isModels?: boolean; mark?: Marked; view?: boolean; goesOn?: true; /** They are not told these by themselves any more. */ told?: string[]; /** Of those, what is said only as a number. */ counted?: string[]; /** They asked for all of it: none of it is cut for its length. */ isWhole?: true; /** How what comes next stands was told already: only what is asked is said. */ isTold?: boolean; ends?: true; /** They want no talk of Chief's own before this. */ busy?: number; /** They want none now, and named no time: it waits for their next break. */ notNow?: true; /** They told it to be quiet until then, at every computer of theirs. */ quiet?: number } & Stands): Promise<void>
  /** [d] as it is put to who says [heard]: in its own words, with whose it is where they cannot know. */
  asPut(d: Decision, heard: string, isRead?: boolean): string
  /** Puts the first of [all] to them that still waits, in its own words; [none] when none does. */
  /** [first]: said before it. [heard]: their words that it answers, where nothing else writes them down. [began]: what of its own Chief says with it. */
  bring(all: Decision[], none: string, more: { /** Whose words have this put to them. */ turn?: Answering; answers?: string; from: string; first?: string; heard?: string; began?: string[]; told?: string[]; isAsked?: true; isTapped?: true; isRead?: true; /** What Chief had come for, and they did not take up: it waits behind this. */ cameFor?: string[]; /** They said yes to these too: each comes once the one before it is through. */ after?: string[] }): Promise<void>
  /** What waits after the one before them: first what they picked. */
  next(turn: Answering): Promise<void>
  /** What they were not told of yet. */
  outcome(turn: Answering): string
  hadQuestion(agents: string[], question: string): string[]
  /** Says the first of [turn]'s answer, or what comes after it, while the rest is still being written. */
  begin(turn: Answering, text: string, stands?: Stands): boolean
  /** Its clip has its last piece, or is over, and the turn goes on. */
  isClosed(turn: Answering): boolean
  /** What of its orders has neither gone nor been refused, as they said it; '' where it cannot go by itself, undefined where there is none. */
  ordersLeft(turn: Answering): string | undefined
  /** All of its orders that nobody got yet: called off by code (callsOff.ts), or asked about where the talk was taken from them. */
  toGo(turn: Answering): Unsent[]
  /** What they said in [turn] for these agents alone; '' where one of them got a part of it already. */
  wordsFor(turn: Answering, agents: string[]): string
  /** Who got something of [turn], or gets it now. */
  gotOf(turn: Answering): string[]
  exchange(turn: Answering, said: string): Exchange
  /** [said] without what the model adds behind an answer of what another agent asks, and they had not asked about: it waits, and comes in its own time (oneThing.spec.ts). [isOffer]: what it asks them is Chief's own offer. [isAll]: also where nothing is left then. */
  withoutOthers(turn: Answering, said: string, more?: { asks?: string; isOffer?: boolean; isAll?: true }): string
  /** Nothing was said yet: a few words by code, and the answer goes on in the same clip. No microphone opens in between. */
  hold(turn: Answering, isLast?: boolean): void
  /** The clock of [turn], until it is answered. */
  watch(turn: Answering): void
  /** This clip was cut off, once they had heard so many letters of it. */
  cutOff(clip: Clip, heard: number): void
  /** The voice went under that clip, and they had no hand in it: from the sentence it broke off in, it is said again. */
  failed(clip: { id: number; isSilent?: true }): void
}

/** What the devices tell is here by then. */
const TOLD_MS = 300
/** "I took two for you: Site …" */
const TOOK_LETTERS = 30
/** So many letters a second (voice.ts): as well as it is known how much of a clip they heard. */
const A_SECOND = 15
/** Nobody says these aloud. */
const A_PATH = /\S*(?:https?:|[\\/]\w|\w_\w)\S*/gu

/** Of the time a clip stays open with nothing to say: so long the microphone is theirs behind it, whatever is there to be told. Who has begun by then is heard by the Pro, which takes no clip. */
const MAY_BEGIN = 1 / 4
/** What comes of an order that has gone for less than this is told in the same clip: it had come 0.9 s after the microphone opened. */
const YOUNG_MS = 4_000

/** That there is no clock is said already, or asked about. */
/** What the model calls to look something up, or to tell an agent: none of it is for the person themselves. */
const ONLY_SENDS = new Set(['tell', 'read_agent', 'search', 'look_back'])
const OF_A_CLOCK = /(?:^| )(?:reminders?|remind|timers?|alarms?|nhắc|báo thức|hẹn giờ)(?= |$)/u
export function openSays(talk: Talking): Says {
  /** What Chief had said before the clip of this step. */
  const heardBefore = (step: string): Before | undefined => { const last = talk.before; return last?.step === step ? last.was : last && { ...last, was: undefined } }
  /** The questions that are before them with a clip that is not over, by its step; and what was kept of it as said. */
  const asking = new Map<string, { clip: Clip; laid: Talking['table']; put?: { one?: Exchange; was?: Raised } }>()
  const notPut = (id: string, was: Raised | undefined): void => { if (was) talk.begun.raised.set(id, was); else talk.begun.raised.delete(id) }
  /** They never heard it: it is not before them, whatever was said since, and nobody is told that it was said. */
  const takeOff = (step: string): boolean => {
    const { laid, put } = asking.get(step) ?? {}, kept = put?.one
    asking.delete(step)
    const would = wouldDo(talk.before)
    if (talk.before?.step === step) { talk.lapse(); talk.before = undefined }
    if (laid && talk.table === laid) { talk.table = undefined; talk.askedLast = { id: laid.id, at: talk.now(), would } }
    if (!put || !laid) return false
    // Nor was it put to them, for when Chief brings it up by itself.
    notPut(laid.id, put.was)
    if (!kept) return false
    // What they said themselves stays.
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.flatMap((one) => (one !== kept ? [one] : kept.heard ? [{ ...kept, said: '' }] : []))) as [Exchange[], Exchange[]]
    return true
  }
  /** A read-back must be heard in full. The part cut off may be the limit on what they are agreeing to. */
  /** What of [text], said just now, they did not hear counts as told to nobody. */
  const unsays = (text: string, heard = ''): void => {
    const one = talk.past.at(-1)
    if (!one?.said.includes(text)) return
    const said = one.said.replace(text, () => heard).trim(), now = said || one.heard ? [{ ...one, said }] : []
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.flatMap((its) => (its === one ? now : [its]))) as [Exchange[], Exchange[]]
  }
  let broke: { id: number; text: string; heard: number; stands: Stands; /** Its line is gone already. */ isOff?: true } | undefined
  const failed = ({ id, isSilent }: { id: number; isSilent?: true }): void => {
    const turn = talk.current
    // A few words by code before the answer: that is still to come, and is what they are to hear.
    if (turn?.clip?.id === id && !turn.spoken) { turn.isUnheard = true; return }
    if (broke?.id !== id) return
    const { text, stands, isOff } = broke, heard = isSilent ? 0 : broke.heard, all = sentences(text)
    broke = undefined
    let at = 0
    // What they are to answer is said whole: the half of it may be without what they would agree to.
    const isTold = Object.keys(stands).every((one) => one === 'tells'), from = isTold ? all.findIndex((one) => { at = text.indexOf(one, at) + one.length; return heard < at }) : 0
    if (from < 0) return
    if (!isOff) unsays(text, all.slice(0, from).join(' '))
    talk.owes(all.slice(from).join(' '), stands)
  }
  const cutOff = ({ id, step, text, hasSound }: Clip, heard: number): void => {
    // No sound of it was made: what it told of an order is owed still.
    const last = hasSound ? undefined : talk.past.at(-1)
    if (last?.told && last.said && untagged(text).includes(untagged(last.said))) for (const its of last.told) talk.begun.raised.delete(its)
    broke = { id, text, heard, stands: talk.before?.step === step ? standsOf(talk.before) : { tells: true } }
    const news = talk.before?.step === step ? talk.before.took : undefined
    // They heard no name of it.
    if (news && !talk.before?.tookLeft && heard < Math.min(text.length, TOOK_LETTERS)) talk.untold(news)
    const question = questionsIn(text), at = question ? text.lastIndexOf(question) : -1
    const before = talk.before?.step === step ? talk.before : undefined
    // One that Chief began a talk with has words before it that are none of the question: all of it is to be heard.
    const isPut = !asking.has(step) && before?.asks !== undefined && before.asks === talk.table?.id
    const needsWhole = isPut || before?.second !== undefined || before?.offer?.fact !== undefined
    if (at < 0 || heard >= at + question.length / (needsWhole ? 1 : 2)) {
      // What Chief would do counts where they heard it. How many letters that was is known to a second.
      const last = talk.before, { advice } = last?.step === step && last.full ? last : {}, from = advice ? text.length - advice.said.length : 0
      if (last && advice && heard < from - A_SECOND) last.advice = undefined
      else if (last && advice && heard < text.length - advice.said.length / 3) last.advice = { ...advice, isCut: true }
      return
    }
    if (asking.has(step)) { if (takeOff(step)) broke.isOff = true }
    else if (talk.before?.step === step) {
      const { asks, cameFor = [], text: said, at: then } = talk.before
      talk.lapse()
      // A question that Chief began a talk with, and that they did not hear, is not before them: a yes had gone to its agent (2027-01-01). They were only asked for a minute.
      if (isPut) talk.table = undefined
      talk.before = isPut ? { opens: [asks!, ...cameFor], text: said, at: then, step } : undefined
    }
  }
  /** What was begun in this turn, and waits for its rest: what waits had come in a clip of its own behind "Sent!", and the Pro took none (2026-12-30). */
  const openClip = (): Clip | undefined => { const { clip, signal } = talk.current ?? {}; return clip && !signal!.aborted && !clip.isOver && !clip.isWhole ? clip : undefined }
  /** The clip it was said in, once the Pro took it. [on]: the clip it ends. [laid]: the question that is before them with it. */
  const speak = async (words: Words, on: Clip | undefined = openClip(), laid?: Talking['table'], /** What it puts to them, as that stood before: where they do not hear it, it stands so again. [one]: all that was said with it. */ kept?: { one?: Exchange; was?: Raised }): Promise<number | undefined> => {
    // What came of an order they took back is said first, whatever answers the rest; and once more where the Pro did not take that.
    const canceled = words.answers !== undefined && words.text ? talk.talking?.canceled : undefined
    if (canceled) {
      if (!untagged(`${on?.text ?? ''} ${words.text}`).includes(untagged(canceled))) words = { ...words, text: `${canceled} ${words.text}` }
      delete talk.talking!.canceled
    }
    const under = on || words.answers === undefined ? undefined : talk.voice.under(), turn = talk.current, { newest } = talk
    // The one door of all that is said in a turn. Quiet was asked for in it: whatever this is, they hear that alone.
    const hush = turn?.hush
    if (hush !== undefined) turn!.isHushTold = true
    if (hush !== undefined && words.quiet === undefined) words = { text: hushSaid(hush, talk.now(), talk.tongue), answers: words.answers, from: words.from, ends: true, quiet: talk.iso(hush) }
    // They took it back with this: every clip carries the end, whichever of them is the first that the Pro takes.
    if (turn?.speaksUp && words.quiet === undefined) words = { ...words, quiet: talk.iso(talk.now()) }
    if (words.quiet !== undefined) {
      const until = Date.parse(words.quiet), isOver = until <= talk.now()
      talk.hushed = isOver && !talk.pro?.quiet ? undefined : { until, isTold: true, ...(isOver && { isOver }) }
    }
    if (laid && hush !== undefined) laid = talk.table = undefined
    if (turn?.keepsOpen && words.answers === turn.id && !words.keeps && !words.ends && ![words.offer, words.crowd, words.second, words.put].some((one) => one !== undefined) && (turn.wouldSet || !words.text.includes('?'))) words = { ...words, keeps: turn.keepsOpen }
    const { clip, taken } = talk.voice.say({ ...words, ...(turn?.front && words.answers === turn.id && { front: turn.front }) }, on), was = heardBefore(clip.step)
    if (laid) {
      for (const [step, one] of asking) if (one.clip.isOver) asking.delete(step)
      asking.set(clip.step, { clip, laid, ...(kept && { put: kept }) })
    }
    talk.stayOn()
    if (turn && untagged(words.text).trim()) turn.isAnswered = true
    // Chief went on to something of its own: a yes is to that.
    if (!turn && !talk.lapsed?.isAsked) talk.lapsed = undefined
    const comes = words.second?.comes, text = comes && clip.text.endsWith(` ${comes}`) ? clip.text.slice(0, -comes.length - 1) : clip.text
    // Asked again: a yes is to that once more.
    const again = text.includes('?') ? [words.asks, words.put?.of, laid?.id] : []
    if (again.some((id) => id !== undefined && talk.turnedDown.has(id))) talk.turnedDown = new Set([...talk.turnedDown].filter((id) => !again.includes(id)))
    talk.before = words.keeps ? { ...words.keeps, at: talk.now() } : { ...standsOf(heardOf(words)), ...asHeard(text, words.advice), at: talk.now(), step: clip.step }
    if (await taken) return clip.id
    if (canceled && talk.talking) talk.talking.canceled ??= canceled
    // They never heard it: a "yes" that comes next is not about this, but to what they had heard before it.
    if (talk.before?.step === clip.step) {
      talk.before = was
      if (laid) talk.table = undefined
      const isStill = (): boolean => talk.before === was && talk.current === turn && talk.newest === newest && talk.talking !== undefined && !talk.closed
      // Two things in a row, and the words of the second were there first: with the answer to the one the Pro waited for none any more, and nobody said the
      // other again. By itself it takes it, as long as they have said no more. `speaking` tells no more than that the
      // microphone is open, as it is right behind the first (2026-12-31).
      if (words.answers !== undefined && !on && !talk.pro?.isMute) {
        await under?.ended
        // That they speak on is told on another way than this no: said into that, the light would think about their next words no more.
        await new Promise<void>((go) => { setTimeout(go, TOLD_MS) })
      }
      if (words.answers !== undefined && !on && !talk.pro?.isMute && isStill()) {
        asking.delete(clip.step)
        if (laid) talk.table = laid
        const id = await speak({ ...words, answers: undefined, code: [...words.code ?? [], 'the Pro did not wait for it any more: it is said by itself'] }, undefined, laid, kept)
        if (id !== undefined && talk.talking?.canceled === canceled) delete talk.talking?.canceled
        return id
      }
    }
    // Nor is the quiet over by it, unless the devices say so.
    if (talk.hushed?.isOver) talk.hushed = undefined
    talk.log(`talk: the Pro did not take what Chief had to say (${clip.text.length} letters)`)
    const isOff = takeOff(clip.step)
    if (talk.pro?.isMute || turn?.isUnheard) {
      if (turn) turn.isUnheard = true
      if (!isOff) unsays(clip.text)
      // Nor that it is on its way: what came of it is said.
      if (!words.ends && words.quiet === undefined && !talk.isQuiet() && !words.keeps) talk.owes(clip.text, standsOf(heardOf(words)))
      await talk.devices.end(undefined, words.answers)
    }
    return undefined
  }
  const untagged = (text: string): string => text.replace(/\[\w+\] ?/g, '')
  const asks = (text = ''): boolean => text.trim().endsWith('?')
  /** Of one that they were not told of, all that they were asked is whether they want to hear it. */
  const heardOf = <T extends Stands>(stands: T): T => {
    const { asks, put, ...rest } = stands, d = asks === undefined ? undefined : talk.decisions.get(asks)
    return d && isUntold(d) ? { ...rest, opens: [d.id] } as unknown as T : stands
  }
  /** It in its agent's own words from now on, as no look had any that can be said. Undefined: nor has the agent. */
  const inItsWords = async (d: Decision): Promise<Decision | undefined> => {
    const wrote = (await talk.reader.read(d.agent, { before: d.message + 1, limit: 1 })).at(-1)?.text ?? ''
    // A link has full stops in it: half of one is no question of theirs.
    const said = shorter(wrote.replace(A_PATH, (all) => `|${/[?.!]$/.exec(all)?.[0] ?? ''}`)).replace(/\s+/g, ' '), asks = questionsIn(said), tongue = tongueOf(said), yes = d.options.find((option) => /^(?:yes|có)(?=[\s,.:;–-])/iu.test(option))
    // An option that begins with a yes is for a question put its way: "Should I hold it?" is none for "Yes, order it".
    const isIts = yes === undefined || (shares(asks, yes) && saysNot(asks) === saysNot(yes) && !asksToLeave(asks))
    const both = bothSaid(d.options, tongue) ?? optionsSaid(d.options, tongue), who = `${talk.nameOf(d.agent)} ${tongue === 'vi' ? 'hỏi' : 'asks'}:`
    const spoken = said && !unspeakable(said) ? (isIts ? [said] : [`${said} ${both}`, `${said.slice(0, said.length - asks.length)}${both}`]).map((one) => `${who} ${one}`).find((one) => !unspeakable(one)) : undefined
    return spoken === undefined ? undefined : talk.decisions.better(d.id, { spoken }) ?? { ...d, spoken }
  }
  /** Says the first of [turn]'s answer, or what comes after it, while the rest is still being written. */
  /** It became quiet after they spoke, by their word: what is still to come of [turn] is for the screen. */
  const isShutSince = (turn: Answering): boolean => turn.hush !== undefined || (talk.isQuiet() && (!turn.isOnQuiet || !talk.talking))
  const begin = (turn: Answering, text: string, stands: Stands = {}, isLast = false): boolean => {
    if (turn.hush === undefined && isShutSince(turn)) return false
    // Of a clip that is over the rest comes by itself, once all of it is there.
    if (turn.spoken || turn.signal.aborted || (!text && !isLast) || (turn.hush !== undefined && !turn.sent.length) || isClosed(turn)) return false
    const { clip, taken } = talk.voice.say({ text, front: turn.front, more: !isLast, answers: turn.id, from: [turn.step], decision: turn.asked?.id }, turn.clip), was = heardBefore(clip.step)
    turn.clip = clip
    turn.taken ??= taken
    // The Pro did not take the first of it: nothing of it was said.
    void taken.then((ok) => { if (!ok && talk.before?.step === clip.step) talk.before = was })
    // They may speak into it, and the rest of it is never said: what Chief came for waits all the same.
    const stood = asks(saidIn(turn)) ? undefined : turn.asked?.advice, came = turn.stands.opens ?? turn.stands.cameFor
    talk.before = { text: saidIn(turn), at: talk.now(), step: turn.clip.step, asks: turn.asked?.id, ...(stood && { advice: stood }), ...(came && { cameFor: came }), ...stands, was }
    if (!isLast) staysOpen(turn)
    return true
  }
  /** The microphone is shut as long as a clip is open. Orders may take half a minute, one behind the other: they had sat before a light that did nothing, and what was
   *  through by then was not told either (2026-12-31). */
  const staysOpen = (turn: Answering, letters = turn.clip!.text.length, more?: number): void => {
    const clip = turn.clip!, { text } = clip
    turn.release.push(clearing(setTimeout(() => {
      if (turn.clip !== clip || clip.text !== text || turn.hush !== undefined || turn.spoken || turn.signal.aborted) return
      // No order goes yet, and one may a moment later.
      if (!(turn.underway || turn.judged?.size || turn.sent.length)) return staysOpen(turn, 0)
      // Once: one behind the other they might go on for half a minute.
      const young = turn.underway && more === undefined ? YOUNG_MS - (Date.now() - (turn.wentAt ?? 0)) : 0
      if (young > 0) return staysOpen(turn, 0, young)
      // What did not get there is asked about with all the rest.
      const told = turn.sent.slice(turn.told), isThrough = told.length > 0 && told.every((one) => one.ok && !one.asks)
      if (!begin(turn, isThrough ? outcome(turn) : '', {}, true)) return
      if (isThrough) turn.told = turn.sent.length
      void opens(turn)
      turn.code.push('the rest is not there yet: this clip is over, and what comes of the rest is said by itself')
    }, more ?? talk.limits.still + letters / A_SECOND * 1_000)))
  }
  /** Its clip has its last piece, or is over, and the turn goes on. */
  const isClosed = ({ clip }: Answering): boolean => clip !== undefined && (clip.isWhole || clip.isOver)
  const ordersLeft = (turn: Answering): string | undefined => {
    const { calls, judged } = turn, heard = turn.whole ?? turn.heard, wordsOf = ({ input }: { input: unknown }): string => String((input as { words?: unknown }).words ?? '')
    // Claude Code runs what the model calls one after another: the last may not have begun.
    const left = [...new Set([...[...judged?.values() ?? []].map((one) => one.words), ...calls?.all.slice(calls.begun).filter(({ name }) => name === 'tell' || name === 'decide').map((one) => (one.name === 'tell' ? wordsOf(one) : '')) ?? []])]
    if (!left.length) return undefined
    // What went stays out, so whatever stands in none of these orders would be lost: "but not before six", or whom "it" is.
    let rest = heard
    for (const one of new Set([...left, ...calls?.all.map(wordsOf) ?? []])) {
      if (!one || !rest.includes(one)) return ''
      rest = rest.replace(one, () => ' ')
    }
    const words = left.join(' ')
    return !JOINS_ONLY.test(plain(rest)) || LEANS.test(plain(words)) || mentioned(talk.reader.agents(), words).some(({ agent }) => hasGone(turn, agent.id)) ? '' : words
  }
  const hasGone = ({ sent, done }: Answering, id: string): boolean => sent.some(({ agent }) => agent === id) || [...done.keys()].some((key) => key.startsWith(`tell ${id} `))
  const gotOf = (turn: Answering): string[] => [...new Set([...turn.sent.map(({ agent }) => agent), ...talk.reader.agents().filter(({ id }) => hasGone(turn, id)).map(({ id }) => id)])]
  const toGo = (turn: Answering): Unsent[] => {
    if (turn.isGuess || turn.spoken || turn.signal.aborted || turn.hush !== undefined || turn.isRooms || turn.isCall) return []
    const agents = talk.reader.agents(), idsOf = (names: readonly string[]): string[] => names.flatMap((one) => {
      if (one.trim().toLowerCase() === 'everyone') return agents.filter(({ state }) => state !== 'gone' && state !== 'stopped').map(({ id }) => id)
      const found = agents.some(({ id }) => id === one) ? { ok: true as const, agent: { id: one } } : findAgent(agents, one)
      return found.ok ? [found.agent.id] : []
    })
    const called = (turn.calls?.all.slice(turn.calls.begun) ?? []).flatMap(({ name, input }): ToGo[] => {
      const its = input as { agents?: string[]; words?: string; message?: string; decision?: string }, d = its.decision === undefined ? undefined : talk.decisions.get(its.decision)
      return name === 'tell' && its.agents ? [{ agents: its.agents, words: its.words ?? '', message: its.message }] : name === 'decide' && d ? [{ agents: [d.agent], words: '' }] : []
    })
    const all = [...turn.judged?.values() ?? [], ...called].flatMap(({ agents: names, words, message }) => idsOf(names).map((agent): Unsent => ({ agent, words, ...(message && { message }) })))
    // The model may not have called it yet, or not all of them.
    for (const words of sentences(turn.whole ?? turn.heard)) for (const agent of isOrder(words) ? toldTo(words, agents) : []) if (!all.some((one) => one.agent === agent) && !hasGone(turn, agent)) all.push({ agent, words })
    return all.filter((one, i) => all.findIndex(({ agent }) => agent === one.agent) === i)
  }
  const wordsFor = (turn: Answering, only: string[]): string => {
    if (only.some((id) => hasGone(turn, id))) return ''
    const heard = turn.whole ?? turn.heard
    let isOthers = false
    // "Use the blue can." belongs to the order before it, and goes to nobody else. A limit may be to all of them.
    const left = sentences(heard).filter((one) => {
      const to = toldTo(one, talk.reader.agents())
      if (to.length) isOthers = !to.some((id) => only.includes(id))
      return !isOthers || (!to.length && (limitsIt(one) || isQuestion(one) || isForChief(one)))
    }).join(' ')
    // "Tell Site to hang it up." is of what stood before it: all of it is heard then, and the others get nothing by code (`Turn.notTo`).
    return LEANS.test(plain(left)) ? heard : left
  }
  /** The Pro takes no other clip before that one is heard. */
  const untilHeard = async ({ clip }: Answering): Promise<void> => {
    if (!clip || clip.isOver) return
    let late: NodeJS.Timeout | undefined
    await Promise.race([clip.ended, new Promise<void>((done) => { late = setTimeout(done, clip.text.length / A_SECOND * 1_000 + HEARD_MS) })])
    clearTimeout(late)
  }
  /** The clip of [turn] ends and its orders do not: from then on the microphone is open. */
  const opens = (turn: Answering): Promise<number> => turn.opened ??= untilHeard(turn).then(() => talk.now())
  /** What came of an order took the microphone back after 0.9 s, and what they had begun to say was lost (2026-12-31). It waits for as long as they mostly begin in, and where they
   *  did, until they are through. What they said ends the turn: then it is told with the next answer. */
  const untilTheyAreThrough = async (turn: Answering): Promise<void> => {
    const left = await opens(turn) + talk.limits.still * MAY_BEGIN - talk.now(), { signal } = turn
    if (signal.aborted || (left <= 0 && !talk.hasBegun)) return
    let late: NodeJS.Timeout | undefined, isOver = (): void => {}
    const over = new Promise<void>((done) => { isOver = done })
    signal.addEventListener('abort', isOver, { once: true })
    talk.isThrough = isOver
    await Promise.race([over, new Promise<void>((done) => { late = setTimeout(done, Math.max(0, left)) })])
    if (talk.hasBegun) await over
    clearTimeout(late)
    signal.removeEventListener('abort', isOver)
    if (talk.isThrough === isOver) talk.isThrough = undefined
  }
  /** What of its answer is in the clip. */
  const saidIn = (turn: Answering): string => (turn.clip?.text ?? '').slice(turn.held?.length ?? 0).trim()
  /** A bare yes took what Chief would do, and to the question alone it would have been another, or none: they hear which went. */
  const tookIt = ({ asked, whole, heard }: Answering, told: Sent[]): string => {
    const d = asked?.advice && talk.decisions.get(asked.id), option = asked?.advice?.option
    if (!d || !told.length || d.call !== option || takes(d) === option || !told.every((one) => one.ok && one.decision === d.id)) return ''
    // They named it themselves, or said more than a yes: "yes, tomorrow" is no "Monday it is".
    const its = new Set(content(d.options[option!]!)), said = whole ?? heard
    return content(said).some((word) => its.has(word)) || yesTo({ ...d, advice: asked!.advice }, said) !== undefined ? '' : tookSaid(d, option!) ?? ''
  }
  /** What Chief would do of [d], behind its own question where [text] ends in that, and there is room beside the [letters] of the clip. */
  const adviceTo = (of: Decision | undefined, text: string, letters = text.length): Advice | undefined => {
    const d = of && heedful(of), question = d && (questionsIn(d.spoken) || d.spoken)
    if (!d || isUntold(d) || !question?.endsWith('?') || !['', ` ${SAID.worksOn[tongueOf(d.spoken)]}`].some((end) => text.endsWith(question + end))) return undefined
    const option = pickOf(d, talk.modes.get(), talk.now()), said = option === undefined ? undefined : adviceSaid(unheard(d), option)
    return said !== undefined && letters + 1 + said.length <= MOST_LETTERS && !unsayable(said) ? { option: option!, said } : undefined
  }
  /** What they were not told of yet. */
  const outcome = (turn: Answering, isBrought = false): string => {
    const names = handles(talk.reader.agents()), told = turn.sent.slice(turn.told), took = tookIt(turn, told)
    const first = turn.unsent ?? talk.talking?.canceled
    // The model had an agent asked what they asked Chief: no order of theirs went.
    const isTheirQuestion = told.length > 0 && onlyAsks(turn) && told.every((one) => one.ok && !one.asks && one.decision === undefined && one.text?.split('\n')[0]!.endsWith('?'))
    // Both in one breath, so that a wrong one can be taken back. An order they said themselves, with all that it is.
    const its = told[0]?.decision === undefined ? undefined : talk.decisions.get(told[0].decision), sent = told[0]?.text?.split('\n')[0] ?? '', went = withoutWhatBefore(turn.asked ? withoutWhatOf(sent, turn.asked) : sent, turn.before)
    const isOneAnswer = its !== undefined && !isIdea(its) && told.every((one) => one.ok && !one.held && !one.asks && one.decision === its.id && one.text?.split('\n')[0] === sent)
    // "On the thick paper, sent to Shop." leaves out their yes: where that is doubted, and no option says it, they hear it too.
    const isYesInDoubt = its !== undefined && !its.options.some((one) => plain(one) === plain(went)) && afterYes(went) !== went && isShaky(went.slice(0, went.length - afterYes(went).length), turn.unsure)
    const answer = isOneAnswer && !took && !isYesInDoubt ? answerSaid(went, told.map((one) => names.get(one.agent) ?? 'it'), talk.tongue) : undefined, isForAloud = answer !== undefined && !unsayable(answer)
    // "Told Shop: use navy.": whom, and what, so that a wrong one is heard and can be taken back.
    const order = !answer && !took && told.length > 0 && went !== '' && told.every((one) => one.ok && one.held === told[0]!.held && !one.asks && one.text?.split('\n')[0] === sent) ? wentSaid(went, told.map((one) => names.get(one.agent) ?? 'it'), talk.tongue, told[0]!.held) : undefined
    const withMore = (line: string, isAnswer = false): string => { const all = besideSaid(line, told[0]?.text ?? '', went, talk.tongue, isAnswer); return unsayable(all) ? line : all }
    const along = [...new Set(told.flatMap(({ ok, text = '' }) => (ok && wentAlong(text, turn.before)) || []))].join(' ')
    const withAlong = (line: string, isOrder: boolean): string => (along ? alongSaid(line, along, talk.tongue, { isOrder, isAloud: !unsayable(along) }) : line)
    const became = told.some((one) => one.stop || one.inApp !== undefined) || (told.length > 0 && told.every((one) => isStopping(one.text?.split('\n\n')[0]))) ? stoppedSaid(told.map((one) => ({ ...one, who: names.get(one.agent) ?? 'it' })), talk.tongue, true)
      : isTheirQuestion ? askingSaid(told.map((one) => names.get(one.agent) ?? 'it'), talk.tongue)
      : took && told.every((one) => !one.held) ? took
      : turn.others && told.length && told.every((one) => one.ok && !one.held) ? othersWaitSaid(told.map((one) => names.get(one.agent) ?? 'it'), turn.others.ids.map(talk.nameOf), talk.tongue)
      : isForAloud ? withMore(answer, true)
      : order !== undefined && !unsayable(order) ? withAlong(withMore(order), true)
      : told.length ? withAlong((took && `${took} `) + outcomeSaid(told.map((one) => ({ ...one, who: names.get(one.agent) ?? 'it' })), talk.tongue, talk.way++, isBrought, first), false)
      // An idea they want none of: nobody was told, and they hear no more of it.
      : turn.declined ? (dropsForNow(turn.heard) ? IDEA_SAID.dropped : SAID.leave)[talk.tongue] : ''
    // Told once in a turn; it is off the talk once a clip with it is taken.
    if (first) turn.unsent = ''
    const all = became && turn.knows && !turn.knows.isSaid && !became.includes('?') ? andKnowsSaid(became, talk.nameOf(turn.knows.sent[0]!.agent), talk.tongue) : became
    if (became && turn.knows) turn.knows.isSaid = true
    return [first, all].filter(Boolean).join(' ')
  }
  /** What the one agent asks that their order waits behind: it is put to them with that. */
  const asksFirst = async (turn: Answering): Promise<Decision | undefined> => {
    const [agent, ...more] = new Set(turn.sent.slice(turn.told).filter((one) => one.asks).map((one) => one.agent))
    if (agent === undefined || more.length) return undefined
    for (const d of talk.decisions.open()) for (const side of [d, ...d.also ?? []]) if (!isIdea(d) && side.agent === agent && await onItsScreen(talk.reader, talk.reader.agent(agent), d, side.message)) return d
    return undefined
  }
  /** One of their words may be another. Where the doubt is whose they are, that is asked by itself (talk.ts). */
  const doubtOf = ({ heard, unsure, isWhose }: Answering): { isDoubted: true | 'all' } | undefined => (isWhose || !isShaky(heard, unsure) ? undefined : { isDoubted: isAllDoubted(heard, unsure) ? 'all' : true })
  const exchange = (turn: Answering, said: string): Exchange => {
    const rest = turn.missed?.length && turn.sent.length ? restOf(talk.reader.agents(), turn.whole ?? turn.heard, turn.missed, new Set(turn.sent.map(({ agent }) => agent)), questionsIn(said)) : undefined
    if (turn.sent.length) talk.lastOrder = { t: talk.iso(turn.since), from: turn.from, of: turn.sent.flatMap(({ decision }) => decision ?? []) }
    return {
      t: talk.iso(turn.since), heard: turn.saidAs ?? turn.whole ?? turn.heard, said, ...(turn.isMeasure && turn.loud !== undefined && { loud: turn.loud }), ...(turn.asked && { table: turn.asked.id }), ...(turn.wished && { wished: true }), ...doubtOf(turn), ...(turn.isFound && { isOrder: true }), ...(rest !== undefined && { rest }),
      ...(turn.sent.length && { sent: sentOf(turn.sent, turn.currentFact !== undefined) }), ...(turn.knows && { knows: sentOf(turn.knows.sent) }), ...(turn.instead && { instead: turn.instead }),
    }
  }

  /** The decision that still waits for what [one] did not take: with others that did, it is one of its own now. */
  const waitingOf = (one: Sent): string => talk.decisions.open().find((d) => d.id !== one.decision && d.agent === one.agent && d.sent?.some((sent) => sent.agent === one.agent && !sent.ok))?.id ?? one.decision!
  /** What of [turn] did not reach its agent, to be sent again as it is. */
  const missed = (turn: Answering): Again[] => turn.sent.flatMap((one) => (turn.currentFact || one.ok || one.unknown || one.resting || one.over || !one.text || isInApp(one.reason) ? [] : [{ agent: one.agent, text: one.text, ...(one.mayAgain && { mayAgain: true as const }), ...(one.decision && { decision: waitingOf(one) }) }]))
  const withName = (d: Decision, text: string): string => {
    const [, feeling = '', its = text] = /^(\[\w+\] )?([^]*)$/u.exec(text) ?? [], all = [d.agent, ...(d.also ?? []).map(({ agent }) => agent)].map((id) => talk.nameOf(id)), isVi = tongueOf(d.spoken) === 'vi', who = all.join(isVi ? ' và ' : ' and ')
    return `${feeling}${isVi ? `${who} hỏi:` : `${who} ${all.length > 1 ? 'ask' : 'asks'}:`} ${its}`
  }
  /** What [d] asks, with all that they can choose from. */
  const withChoices = ({ question, options, spoken }: Decision): string =>
    options.length < 2 || takesYes(question) || options.every((option) => hasAll(question, option)) ? question : `${question} ${optionsSaid(options, tongueOf(spoken))}`
  /** The same past its deadline. A yes was to Chief's own words of it: where the question names two ways, it is asked for the one that a yes means. */
  const asAsked = (d: Decision): string => {
    const asks = withChoices(d), text = d.yes !== undefined && namesTwoWays(asks) ? `${asks} ${bareOption(d.options[d.yes]!)}?` : asks
    return isIdea(d) ? text : withName(d, text)
  }
  /** [text] of [d], with whose it is first where they speak of another agent, or of none: a yes was to a question whose agent they had not heard. */
  const ofAgent = (d: Decision, text: string, before: string | undefined, heard: string): string => {
    const who = talk.nameOf(d.agent)
    return isIdea(d) || d.also?.length || before === d.agent || hasAll(text, who) || hasAll(heard, who) ? text : withName(d, text)
  }
  /** A decision in its own words, for the voice with its feeling, and that its agent does not stand still where it does not. */
  const words = (d: Decision, isTapped = false, isRead = false): string => {
    // Past its deadline it is the question as it was asked, for Chief's own words of it may promise what has passed.
    if (talk.late.expired(d)) return (isRead ? undefined : talk.late.say(d)) ?? asAsked(d)
    // A yes to one that two ask goes to both, so both are named, whatever they tapped.
    if (isTapped && !d.also?.length) { const asks = tappedSaid(d.spoken, d.topic, d.options[d.yes ?? 0]); return d.tone ? `[${d.tone}] ${asks}` : asks }
    const all = sentences(d.spoken), works = !isIdea(d) && talk.reader.agent(d.agent)?.state === 'working' ? SAID.worksOn[tongueOf(d.spoken)] : ''
    // What they are asked is what they hear last.
    const said = !works ? d.spoken : all.length > 1 ? [...all.slice(0, -1), works, all.at(-1)].join(' ') : `${d.spoken} ${works}`
    return d.tone ? `[${d.tone}] ${said}` : said
  }

  /** The next of several that they said yes to, in the same breath: "And Docs asks: the torch, or the sleeping bag?" */
  const andAsks = (d: Decision): string => {
    const [, feeling = '', all = ''] = /^(\[\w+\] )?([^]*)$/u.exec(words(d)) ?? [], isNamed = d.also?.length || all.includes(talk.nameOf(d.agent)), and = tongueOf(d.spoken) === 'vi' ? 'Còn' : 'And'
    const isName = mentioned(talk.reader.agents(), all.split(/[\s,:]/u)[0]!).some(({ score }) => score >= NAMED), its = isName ? all : all.replace(INSIDE, (first) => first.toLowerCase())
    return `${feeling}${and} ${isNamed ? its : withName(d, its)}`
  }
  /** The same for an idea of Chief's own: that it is one, unless they were asked for a minute for just that. */
  const asIdea = (d: Decision, isAfter = talk.before !== undefined): string => (talk.recent()?.opens?.includes(d.id) ? words(d) : `${ideaLead(isAfter, tongueOf(d.spoken, talk.tongue))} ${words(d)}`)

  /** The idea of Chief's own that [offer] would pass their words on for. An order of its own, that names whom it is for, is none of it. */
  const ideaOf = (turn: Answering, offer: Stands['offer']): Decision | undefined => {
    const d = offer && talk.decisions.get(offer.decision ?? turn.asked?.id ?? '')
    if (!d || !isIdea(d) || !isOpen(d) || (offer.decision !== d.id && offer.agent !== d.agent)) return undefined
    // "Yes, if there is time" names no Timer.
    return ideaBack(d, offer.words, talk.tongue).option !== undefined || !mentioned(talk.reader.agents(), offer.words).some((one) => one.agent.id === offer.agent) ? d : undefined
  }

  /** Their words may be to what Chief would do ("until Friday"): whoever gets them has to know that. */
  const withAdvice = ({ asked }: Answering, offer: Stands['offer']): Stands['offer'] => (offer?.decision !== undefined && offer.decision === asked?.id && asked.advice ? { ...offer, advice: asked.advice.said } : offer)
  /** Gives a turn its answer, once: what became of what was sent, then [said]. [goesOn]: with the next of what they picked after it. */
  /** Those of [agents] that took this very question of theirs within the hour. */
  const hadQuestion = (agents: string[], question: string): string[] => {
    const its = talk.past.filter((one) => talk.now() - Date.parse(one.t) < ASKED_MS).flatMap((one) => (one.sent ?? []).filter(({ ok, went }) => ok && plain(went ?? '').endsWith(plain(question.slice(0, 200)))).map(({ agent }) => agent))
    return agents.filter((id) => its.includes(id))
  }
  /** The last that went to one of [agents] waits behind a question of its own that is open still. */
  const isHeldBack = (agents: string[]): boolean => agents.some((id) => talk.past.flatMap((one) => one.sent ?? []).findLast(({ agent }) => agent === id)?.asks === true && talk.decisions.open().some((d) => d.agent === id))
  /** They asked, and ordered nothing. */
  const ordersNothing = ({ heard, earlier, isOffered }: Answering): boolean => !isOrder(heard) && earlier === undefined && !isOffered && !whomTold(heard, talk.reader.agents()).length
  const onlyAsks = (turn: Answering): boolean => isQuestion(turn.heard) && ordersNothing(turn)
  /** "Good question." is no view of it. */
  const FILLS = /^(?:(?:that s |that is |it s |well )*(?:a )?(?:good|great|fair|nice|interesting|hard|tricky) (?:question|one|to say|to tell)|(?:let me|i ll) (?:see|check|look|think|ask)(?: .*)?|i can (?:find out|ask|check|look)(?: .*)?|(?:that s |that is )?a good one to ask(?: .*)?|i m not sure|i am not sure|i don t know|hard to say|câu (?:này |hỏi )?hay(?: (?:đấy|đó|quá))?|hay đấy|khó nói|để em (?:xem|hỏi|nghĩ)(?: .*)?|em (?:không|chưa) (?:biết|rõ|chắc)(?: .*)?)$/u
  /** They ask which of them would be better, and by [said] Chief told them what it makes of it. Only an agent has measured "Which build works best on the old phone?": there it has nothing to say but that. */
  const gaveView = (heard: string, said: string): boolean => {
    const agents = talk.reader.agents(), names = agents.map(({ id }) => talk.nameOf(id))
    return asksToWeigh(heard) && !namedIn(agents, heard).length && sentences(untagged(said)).filter((one) => !one.endsWith('?')).flatMap((one) => one.split(/[,;]\s+/u)).some((one) => content(one).length > 0 && !FILLS.test(plain(one)) && !saysUntold(one, names) && !leavesUntold(one, names))
  }
  /** They ask for a fact, and by [said] nobody has told it, or it asks in words alone whether to ask: the agent that it names there, or the one whose question that is of.
   *  That hangs on no mark of the model's: as its marks did not count for an hour, 0 of 12 such questions went to anybody (2026-12-31). */
  const whoKnows = (turn: Answering, said: string, isIts = false, whose?: string): ChiefAgent | undefined => {
    const { heard } = turn, d = turn.asked && !isIdea(turn.asked) && !turn.asked.also?.length ? turn.asked : undefined
    if (turn.sent.length || !ordersNothing(turn) || !(isQuestion(heard) || asksHowMuch(heard)) || asksTaste(heard) || gaveView(heard, said) || asksStatus(heard) || asksOwnMind(heard) || (d && asksTheQuestion(heard, talk.nameOf(d.agent)))) return undefined
    const agents = talk.reader.agents().filter(({ state }) => state !== 'gone' && state !== 'stopped'), all = sentences(said)
    const isOfThis = isIts && isOfIt(heard, `${turn.also?.text ?? ''} ${d ? `${d.question} ${d.spoken}` : ''}`)
    const unsaid = all.find((one) => !one.endsWith('?') && ((asksFact(heard) ? leavesUntold : saysUntold)(one, agents.map(({ id }) => talk.nameOf(id))) || (isOfThis && foundNothing(one)))), offers = all.find((one) => one.endsWith('?') && !hasThemDo(one) && (offersToAsk(one) || agents.some(({ id }) => passesOn(one, talk.nameOf(id)))))
    // What the model claimed was taken out as nobody wrote it: what is left tells nothing, and that is no answer either. Not where they have heard the answer, as it was said before the rest was written.
    const isNothing = isOfThis && !saidIn(turn) && (all.every((one) => one.endsWith('?') || isTheirDoubt(heard, one)) || said === missingTime(heard, talk.tongue) || [SAID.noAnswer, SAID.notSure].some((none) => plain(untagged(said)) === plain(untagged(none[talk.tongue])))) && namedIn(agents, said).every(({ id }) => id === whose)
    const one = unsaid ?? offers ?? (isNothing ? '' : undefined)
    if (one === undefined || (isIts && isOfNone(heard)) || (isIts && namedIn(agents, heard).some(({ id }) => id !== whose))) return undefined
    const its = namedIn(agents, one), named = its.length || !asksFact(heard) ? its : namedIn(agents, heard)
    if (named.length) return named.length === 1 ? named[0] : undefined
    if (isIts) return agents.find(({ id }) => id === whose)
    return d && (offers !== undefined || OF_THAT.test(plain(heard)) || shares(heard, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`)) ? agents.find(({ id }) => id === d.agent) : undefined
  }
  /** The order of theirs that tells what they ask. */
  const ownOrder = (turn: Answering): ReturnType<typeof standsInOrder> => (ordersNothing(turn) && !turn.sent.length ? standsInOrder(turn.heard, wentTo(talk.past, talk.nameOf, talk.now()), [...handles(talk.reader.agents()).values()], (at) => talk.past.flatMap(({ t, heard }) => (Date.parse(t) > at ? [heard] : []))) : undefined)
  const isTakenBack = (turn: Answering): boolean => ordersNothing(turn) && !turn.sent.length && tookItBack(turn.heard, wentTo(talk.past, talk.nameOf, talk.now()), [...handles(talk.reader.agents()).values()])
  /** What Chief would offer to ask is what they have just asked themselves: it goes at once, to three at most, and they hear so. Undefined: it stays an offer. */
  /** [offers]: the sentence of the model's that offers it. Else code took one for who may know: "Where do swallows go in winter?" is none for the winter catalogue. */
  const asksIt = async (turn: Answering, said: string, { offer, crowd }: Stands, { offers, knows }: { offers?: string; knows?: true }): Promise<string | undefined> => {
    // "Can you ask Garden to print the map?" is an order that code asks them about: it had gone to Garden as a question, "Print the map?".
    if (turn.isAsking && offer?.isLeft) return undefined
    if (ownOrder(turn) || isTakenBack(turn)) return undefined
    // Of a question that waits only its own agent knows more, and that knows what "it" is: their own words go, whatever the model makes of them.
    const isIts = offers !== undefined && offer !== undefined && turn.asked !== undefined && !isIdea(turn.asked) && [turn.asked, ...turn.asked.also ?? []].some(({ agent }) => agent === offer.agent) && isQuestion(offer.words) && !/[,;:–—]\s/u.test(questionsIn(turn.heard).replace(/^(?:so|and|but|okay|ok|hmm?|well|oh|right|chief)[,\s]+/iu, '')) && !sentences(turn.heard).some((one) => !one.endsWith('?') && sentences(turn.heard).length > 1 && content(one).length > 0)
      && (isQuestion(turn.heard.replace(/[?\s]+$/u, '')) || asksHowMuch(turn.heard.replace(/[?\s]+$/u, '')))
    // Nor are they asked for a yes because the model put their question in other words.
    const isOwn = !isIts && offers !== undefined && offer !== undefined && offer.decision === undefined && asksFact(turn.heard) && isQuestion(offer.words) && shares(offer.words, turn.heard) && sentences(turn.heard).length === 1 && namedIn(talk.reader.agents(), turn.heard).every(({ id }) => id === offer.agent)
    const known = new Set(content(turn.heard)), isSame = (offer?.words ?? crowd?.words) !== undefined && content(offer?.words ?? crowd!.words).every((word) => known.has(word))
    const words = isIts || (isOwn && !isSame) ? questionsIn(turn.heard) || turn.heard : offer?.words ?? crowd?.words, agents = offer ? [offer.agent] : crowd?.agents ?? [], sentence = offers ?? sentences(said).at(-1) ?? ''
    // Asked for its own view Chief gives it, and nothing goes: what its agent then asks anew had their choice refused (2027-01-01).
    if (words === undefined || gaveView(turn.heard, `${turn.words} ${said}`.trim()) || !agents.length || agents.length > MOST_ASKED || (offer?.decision !== undefined && !isIts) || !ordersNothing(turn) || !(turn.heard.trimEnd().endsWith('?') || (isIts && (isQuestion(turn.heard) || asksHowMuch(turn.heard))))
      || !(knows || offers !== undefined || mentioned(talk.reader.agents(), turn.heard).some(({ agent }) => agents.includes(agent.id)) || agents.includes(talk.brief.near(turn.heard, 2)?.id ?? '')) || !content(words).every((word) => known.has(word)) || (!content(words).length && !plain(turn.heard).includes(plain(words))) || !sentence.endsWith('?') || !said.endsWith(sentence)
      || turn.sent.length || turn.isWhose || turn.isOfSent || turn.vague || isOfLast(turn.heard) || isShaky(turn.heard, turn.unsure)) return undefined
    const question = `${words[0]!.toUpperCase()}${words.slice(1).replace(/[\s.!?…]+$/u, '')}?`, had = hadQuestion(agents, question), next = agents.filter((id) => !had.includes(id)), before = said.slice(0, -sentence.length).trim(), rest = isIts ? sentences(before).filter((one) => !one.endsWith('?')).join(' ') : before
    if (!next.length && isHeldBack(agents)) return [rest, waitsSaid(agents.map(talk.nameOf), talk.tongue)].filter(Boolean).join(' ')
    if (!next.length) return [rest, askedSaid(agents.map(talk.nameOf), talk.tongue)].filter(Boolean).join(' ')
    // Where the judge leans to the room it stays an offer: no agent gets what may have been to somebody beside them.
    if ((await talk.oddsOf(turn) ?? 0) < 0 || turn.signal.aborted) return undefined
    if (!(await talk.delivery.ask(turn, { agents: next, words: question })).ok) return undefined
    turn.code.push('one of their agents may know what they asked: it is asked in their own words, and they hear that')
    // Where one did not take it they hear that, as of any other.
    if (turn.sent.some((one) => !one.ok || one.asks)) return rest
    turn.told = turn.sent.length
    return [rest, askingSaid(next.map(talk.nameOf), talk.tongue)].filter(Boolean).join(' ')
  }
  /** Who may know what they asked in one breath with an order: whom the model names for it ([untold]), whom they name, or who has the order that it is of. */
  const knowsBeside = (turn: Answering, agents: ChiefAgent[], untold: string): string | undefined => {
    const orders = turn.sent.filter(({ ok, decision }) => ok && decision === undefined), asks = questionsIn(turn.whole ?? turn.heard)
    if (!orders.length || !asks || turn.sent.some(({ text }) => text?.split('\n\n')[0]!.includes('?'))) return undefined
    for (const named of [namedIn(agents, untold), namedIn(agents, asks)]) if (named.length) return named.length === 1 ? named[0]!.id : undefined
    return orders.length === 1 && (OF_THAT.test(plain(asks)) || shares(asks, orders[0]!.text?.split('\n')[0] ?? '')) ? orders[0]!.agent : undefined
  }
  /** What they asked beside something else goes to that agent, in their own words. False: it is nothing for an agent, or it did not get there. */
  const asksBeside = async (turn: Answering, id: string): Promise<boolean> => {
    const asks = questionsIn(turn.whole ?? turn.heard)
    if (!asks || !isQuestion(asks) || asksTaste(asks) || asksStatus(asks) || asksView(asks) || isForChief(asks) || turn.isWhose || turn.vague || isShaky(turn.heard, turn.unsure) || mentioned(talk.reader.agents(), asks).some(({ agent, score }) => score >= NAMED && agent.id !== id)) return false
    if (hadQuestion([id], asks).length || (await talk.oddsOf(turn) ?? 0) < 0 || turn.signal.aborted) return false
    const isAsked = (await talk.delivery.ask(turn, { agents: [id], words: asks })).ok
    if (isAsked) turn.told = turn.sent.length
    return isAsked
  }
  /** Quiet was asked for in it: what became of their word, for how long, and nothing else. What it was asked waits. */
  const hushes = async (turn: Answering, wouldAsk: boolean): Promise<void> => {
    turn.spoken = true
    talk.queue = []
    talk.some = talk.after = undefined
    // Words that were to go, and did not: they would take them for sent.
    const d = turn.asked && talk.decisions.get(turn.asked.id)
    const orders = clauses(turn.whole ?? turn.heard).filter((one) => whomTold(one, talk.reader.agents()).length).length
    const isLeft = (turn.isOwed || wouldAsk) && !turn.did && !turn.declined && d?.how === undefined && turn.sent.length < Math.max(1, orders)
    const quiet = turn.hush!, text = [turn.sent.length || turn.declined ? outcome(turn) : '', isLeft ? unsentSaid(turn.sent.length > 0 || turn.unsent !== undefined, talk.tongue) : '', hushSaid(quiet, talk.now(), talk.tongue)].filter(Boolean).join(' ')
    talk.keep({ ...exchange(turn, [saidIn(turn), text].filter(Boolean).join(' ')), ms: talk.now() - turn.since, busy: talk.iso(quiet), hush: true, stands: {} }, true)
    // The Pro did not take what was begun: all of it is said.
    const on = turn.clip && (!turn.taken || await turn.taken) ? turn.clip : undefined, isApart = on !== undefined && isClosed(turn)
    if (isApart) await untilHeard(turn)
    await speak({ text, ...(!isApart && { answers: turn.id }), from: [turn.step], ends: true, quiet: talk.iso(quiet) }, isApart ? undefined : on)
  }
  const withoutQuestions = (text: string): string => { const asks = questionsIn(text), left = asks && text.endsWith(asks) ? text.slice(0, -asks.length).trim() : text; return left || text }
  /** What was finished while they were away and is in this answer is no news for the welcome. The whole picture names no agent as a rule, so there half the words of
   *  their order, or of what its agent wrote, are enough. What is not known again comes in the welcome: twice is better than never. */
  const forget = ({ heard, stands }: Answering, text: string): string[] => {
    if (stands?.did || !(talk.finished.length + talk.broken.length)) return []
    const named = new Set(namedIn(talk.reader.agents(), text).map(({ id }) => id)), words = new Set(asksPicture(heard) ? content(text) : [])
    const isIn = (one: string): boolean => { const own = [...new Set(content(one))], shared = own.filter((word) => words.has(word)).length; return shared > 0 && shared * 2 >= own.length }
    const all = talk.finished
    talk.finished = talk.finished.filter(({ agent, asked, said }) => !named.has(agent.id) && !isIn(asked.text) && !isIn(said.text))
    talk.broken = talk.broken.filter(({ agent }) => !named.has(agent.id))
    return all.filter((one) => !talk.finished.includes(one)).map(({ agent, said }) => finishOf(agent.id, said.at))
  }
  const withoutOthers: Says['withoutOthers'] = (turn, said, { asks, isOffer, isAll } = {}) => {
    const words = turn.whole ?? turn.heard, agents = talk.reader.agents(), begun = saidIn(turn), all = sentences(said)
    if (!all.length || sentences(words).some((one) => asksPicture(one) || asksWhatWaits(one) || asksWhatFirst(one) || asksOfAll(one))) return said
    // As it was heard: "How is Bakary doing?"
    const named = mentioned(agents, words).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id)
    // Behind "Got a minute? It's about the market sign." they have not turned to it yet, and with "And how is Garden doing?" they went on from it.
    const before = turn.stands.opens || named.length ? '' : turn.before, theirs = new Set([...named, ...namedIn(agents, `${before} ${begun || (isAll ? '' : all[0]!.split(JOINED)[0]!)}`).map(({ id }) => id), ...turn.sent.map(({ agent }) => agent), ...(turn.asked ? [turn.asked.agent] : [])])
    const others = talk.decisions.open().filter((d) => (isAll || (!isIdea(d) && d.warning === undefined)) && d.id !== asks && !theirs.has(d.agent) && !bringsUp(words, d) && !nearTo([d], before, 2).length)
    const isOf = (one: string): boolean => !offersToAsk(one) && others.some((d) => {
      const its = plain(one), [, behind = ''] = ` ${its} `.split(` ${plain(talk.nameOf(d.agent))} `)
      // That it waits for another agent, or for what they ask about, belongs to the answer.
      if (ITS_WISH.test(behind) && !shares(words, one) && (OF_YOU.test(its) || !namedIn(agents, one).some(({ id }) => id !== d.agent))) return true
      // Two words of a question are soon in a sentence about something else.
      return (one.endsWith('?') && A_MINUTE.test(its)) || ((one.endsWith('?') || ASKED_FOR.test(its)) && nearTo([d], one, 2).length > 0) || nearTo([{ ...d, topic: undefined }], one, 3).length > 0
    })
    let isOff = false
    const kept = all.flatMap((one, i) => {
      if (isOffer && one.endsWith('?')) return [one]
      // What stands right behind that is of it as well: "Bakery has a question. Want to hear it?"
      const isIts = isOf(one) || (isOff && !namedIn(agents, one).length && !offersToAsk(one) && (one.endsWith('?') || GOES_ON.test(plain(one)) || (ADVISES.test(plain(one)) && !shares(words, one)))), [head] = one.split(JOINED)
      isOff = isIts && (i > 0 || begun !== '' || isAll === true)
      // "The fourth comes at noon, and Bakery needs your pick."
      if (isIts && head !== one && isOf(one) && !isOf(head!)) return [`${head}.`]
      return isOff ? [] : [one]
    }).join(' ')
    if (kept === all.join(' ')) return said
    if (!turn.code.includes(NOT_THEIRS)) turn.code.push(NOT_THEIRS)
    return kept
  }
  /** "On it." was all of it, and is left out as nothing went: what is open is their yes, and no words that got lost. Who said more than was in that, "Yes, have Shop do it instead.", is not asked for the old one again. */
  const saysOnlyThat = (turn: Answering, text: string): boolean => !turn.isRefused && (turn.stands.offer ?? turn.stands.crowd ?? turn.second) !== undefined && !isNo(turn.heard) && !beginsNo(turn.heard) && !isQuestion(turn.heard) && !isOrder(turn.heard) && sentences(turn.heard).some((one) => content(one).every((word) => content(turn.before).includes(word))) && talk.feelings.words(text) === talk.feelings.words(notSentSaid(turn.whole ?? turn.heard, talk.tongue))
  /** What Chief had asked to send is open, and [text] would have them think that it went, or says of it only what it is. To who said no, or wants time, it may say so. */
  const soundsGone = async (turn: Answering, text: string): Promise<boolean> => {
    const { heard, stands: { offer, crowd } } = turn, words = offer?.words ?? crowd?.message ?? (turn.second ? turn.before : turn.put && turn.asked ? turn.asked.spoken : undefined)
    if (words === undefined || isNo(heard) || beginsNo(heard) || saysNot(heard) || leavesIt(heard) || doubts(heard)) return false
    // Another order is no word on the one that is open: "Shall I send it to Docs?" behind "make the title green" would have sent the blue.
    if (isOrder(heard) && !plain(heard).endsWith(plain(words))) return false
    const whom = offer ? [offer.agent] : crowd?.agents ?? turn.second?.agents ?? []
    let says = sentences(text)
    if (!isQuestion(heard) && !isForChief(heard) && says.some((one) => !saysNot(one) && (shares(one, words) || namedIn(talk.reader.agents(), one).some(({ id }) => whom.includes(id))))) return true
    const record = wentTo(talk.past, talk.nameOf, talk.now())
    says = says.filter((one) => !tellsWhatWent(one, heard, record))
    const so = await talk.claims?.({ said: heard, sentences: says }, turn.signal).catch(() => [])
    return so !== undefined && so.length < says.length
  }
  /** What [says] says, or nothing once that takes too long. */
  const inQuick = (turn: Answering, says: Promise<string>): Promise<string> => new Promise((done) => {
    const late = setTimeout(() => done(''), talk.limits.quick)
    turn.release.push(() => clearTimeout(late))
    void says.catch(() => '').then((its) => { clearTimeout(late); done(its) })
  })
  /** What stands before the question in [said], without that nothing went to [agents]. */
  const besideAsk = (said: string, agents: string[]): string[] => {
    const all = sentences(said), at = all.findIndex((one) => one.endsWith('?') || /[‘:]/u.test(one)), nothing = agents.map((id) => plain(nothingWentSaid(talk.nameOf(id), talk.tongue).replace(/^\[\w+\] /u, '')))
    return all.slice(0, Math.max(at, 0)).filter((one) => !nothing.includes(plain(one.replace(/^\[\w+\] /u, ''))))
  }
  /** What would put a question of an agent's to them again, that they have answered with more than a yes: their answer, in its place. */
  const puts = (turn: Answering, said: string, goesOn: true | undefined, { asks, offer, crowd, second, put, place, things }: Stands): (() => Promise<void>) | undefined => {
    if ([offer, crowd, second, put, place, things].some(Boolean)) return undefined
    const next = goesOn && !said.includes('?') && (!turn.asked || turn.asked.id === talk.queue[0]) ? talk.queue[0] : undefined, its = questionsIn(said)
    const open = next ?? asks, near = open !== undefined ? talk.openOf([open]).filter((d) => next !== undefined || (its && nearTo([d], its, 2).length)) : its ? nearTo(talk.decisions.open(), its, 2) : []
    const named = near.filter((d) => hasAll(turn.heard, talk.nameOf(d.agent)))
    return [...named, ...near].map((d) => talk.answeredAhead(turn, d)).find(Boolean)
  }
  const finish = async (turn: Answering, said_: string, { heardBySession = false, isModels = false, mark, view, goesOn, told: gone = [], counted, isWhole, isTold = false, ends, busy, notNow, quiet, knows, ...stands }: { /** Whom it offers to ask had been asked for that very thing. */ knows?: true; heardBySession?: boolean; isModels?: boolean; mark?: Marked; view?: boolean; goesOn?: true; told?: string[]; counted?: string[]; isWhole?: true; isTold?: boolean; ends?: true; /** They want no talk of Chief's own before this. */ busy?: number; /** They want none now, and named no time. */ notNow?: true; quiet?: number } & Stands = {}): Promise<void> => {
    if (turn.spoken || turn.signal.aborted) return
    // The model named no time for the quiet that they want, whatever it says of it.
    if (turn.quietElse !== undefined && turn.hush === undefined) turn.hush = turn.quietElse
    if ((turn.isFarVoice && turn.wouldSet) || (turn.fromAfar && (turn.wouldSet || stands.offer || stands.crowd || stands.second || stands.put))) {
      if (turn.fromAfar === 'silent') {
        Object.assign(turn, { isRooms: true, isNoneOfTheirs: true, isToChief: undefined })
        return await talk.leave(turn, { as: 'room', why: 'it came from much farther away than they are, and others are about: nothing of it is asked' })
      }
      talk.closerAt = talk.now()
      said_ = SAID.closer[talk.tongue].replace('{question}', () => (turn.wouldSet ? SAID.sayCloser[talk.tongue] : said_.replace(/^\[\w+\] ?/u, '')))
    }
    // "Yes, but keep the third one.", to what had not been read out: the bare question was put, and the yes to that cleared out the third one too (2027-01-02).
    const answered = puts(turn, said_, goesOn, stands)
    if (answered) return await answered()
    // Nor is an order read back that says no more than "them" of what another agent had: they are asked what.
    const { offer: one, crowd: many } = stands, back_ = one ? { agents: [one.agent], words: one.words } : many && { agents: many.agents, words: many.message }
    const waits = talk.decisions.open().flatMap((d) => (isIdea(d) ? [] : [d, ...d.also ?? []].map(({ agent }) => agent)))
    if (back_ && one?.decision === undefined && back_.agents.some((id) => lacksIt(turn, id, back_.words, talk.reader.agents(), waits))) {
      turn.code.push('what would be read back does not say what it is about, and that agent cannot know it: they are asked what')
      const { offer: _, crowd: __, second: ___, ...rest } = stands
      // What it answered beside that is heard all the same, and not that nothing went: the question says so.
      said_ = [...besideAsk(said_, back_.agents), whichThingSaid(sentences(back_.words).find(isUnnamed) ?? back_.words)].join(' ')
      stands = rest
      isModels = false
      mark = undefined
    }
    // Nor is an order offered to one that calls another by its name: a yes had sent it all of that (2027-01-02).
    const made = mark && mark !== 'broken' ? mark : undefined, offered = made && talk.reader.agents().find(({ id, name }) => [talk.nameOf(id), name].some((one) => plain(one) === plain(made.to)))
    const goesTo = stands.offer ? { agents: [stands.offer.agent], words: stands.offer.words } : stands.crowd ? { agents: stands.crowd.agents, words: stands.crowd.message } : offered && { agents: [offered.id], words: made!.words }
    const own = goesTo && ownWordsFor(talk.reader.agents(), goesTo.words, goesTo.agents)
    if (goesTo && own !== goesTo.words) {
      turn.code.push('what would be read back has an order for another agent in it: it is asked for what is its own, or they are asked what that is')
      const { offer, crowd: _, second: __, ...rest } = stands, back = own === undefined ? { text: whatToDoSaid(namesSaid(goesTo.agents.map(talk.nameOf), talk.tongue), talk.tongue), stands: {} } : talk.secondOf(turn, { key: keyOf(goesTo.agents, own, offer?.decision), agents: goesTo.agents, words: own, ...(offer?.decision !== undefined && { decision: offer.decision }) })
      said_ = [...besideAsk(said_, goesTo.agents), back.text].join(' ')
      stands = { ...rest, ...back.stands }
      isModels = false
      mark = undefined
    }
    // What stays of a delete stands in what they say yes to: offered as an order of its own it was gone with the next words, and all nine were deleted (2027-01-02).
    const stays = goesTo && own === goesTo.words && !asksWhatStays(said_) && !(made && talk.lostIn(turn, made)) ? talk.withStays(turn, goesTo, stands.offer?.decision) : undefined
    if (stays) return await stays()
    // "Garden, water the plants, and set a timer for ten minutes.": Garden gets its own, and they hear that Chief has no clock. Nobody had said so (2027-01-02).
    if (!turn.isClockTold && asksClock(talk.reader.agents(), turn.whole ?? turn.heard) && !OF_A_CLOCK.test(plain(`${turn.words} ${said_}`))) {
      const all = sentences(said_)
      turn.isClockTold = true
      turn.code.push('they want a clock beside that, and there is none: they hear it')
      said_ = [...all.filter((one) => !one.endsWith('?')), SAID.noReminders[talk.tongue], ...all.filter((one) => one.endsWith('?'))].join(' ')
    }
    // "Garden, water the plants. Skip the next question.": the same of what else is for Chief alone. What a tool did it has said, or says now.
    const forChief = turn.isOwnTold || (!turn.sent.length && (isModels || ![stands.second, stands.offer, stands.crowd].some(Boolean))) || turn.calls?.all.some(({ name }) => !ONLY_SENDS.has(name)) ? [] : ofChief(talk.reader.agents(), turn.whole ?? turn.heard).filter((one) => !shares(one, `${turn.words} ${questionsIn(said_)}`) && !turn.sent.some(({ text }) => plain(text?.split('\n\n')[0] ?? '').includes(plain(one))))
    if (forChief.length) {
      turn.isOwnTold = true
      // As it is said alone: where others are about, only what is surely theirs changes how it answers.
      const wanted = loudness(forChief[0]!), mode = wanted === undefined ? modeIn(forChief[0]!, talk.modes.get()) : undefined, isTheirs = mode === undefined || (!turn.isFarVoice && await talk.whoseWish(turn) === 'theirs')
      const does = wanted !== undefined ? (await setLoudness(talk.devices, wanted, talk.tongue)).said : mode === undefined ? cannotSaid(forChief[0]!, talk.tongue) : isTheirs ? MODE_SAID[mode][talk.tongue] : '', all = sentences(said_)
      if (turn.spoken || turn.signal.aborted) return
      if (mode !== undefined && isTheirs) talk.modes.set(mode)
      turn.code.push(wanted !== undefined ? 'they want it louder or quieter beside that: code does it' : mode === undefined ? 'they want something of Chief beside that, and no tool did it: they hear that it cannot' : isTheirs ? `from now on, said beside that: ${mode}` : `unclear who asked for ${mode}: nothing changes`)
      said_ = [...all.filter((one) => !one.endsWith('?')), does, ...all.filter((one) => one.endsWith('?'))].filter(Boolean).join(' ')
    }
    // "Shall I send it again?", and nothing had gone.
    if (isModels && !turn.sent.length && !stands.again && !/(?:^| )(?:again|lại)(?= |$)/u.test(plain(turn.heard)) && !talk.past.some((one) => one.sent?.some(({ ok, unknown }) => ok || unknown) && shares(`${one.heard} ${one.sent.map(({ went }) => went ?? '').join(' ')}`, turn.heard))) said_ = sentences(said_).map((one) => (one.endsWith('?') ? withoutAgain(one) : one)).join(' ')
    // Whatever was asked of the model in between: no yes can be to such an offer.
    if (mark && mark !== 'broken' && talk.isBareMark(turn, mark)) {
      turn.code.push('what it offers does not say what it is about: it is not asked')
      // "Noted." was all that came of it, and a yes to that met silence: with nothing else for them they are asked what (2027-01-01).
      if (!said_ && !turn.words && !turn.sent.length) { said_ = whichThingSaid(mark.words); isModels = false }
      mark = undefined
    }
    // "When does the shop close? And tell Garden to publish the map.": the answer, where it is there in time, and then the question. It had been lost without a word (2027-01-01).
    const { answer } = turn
    if (answer && turn.isAsking && !isModels && said_.endsWith('?')) {
      turn.answer = undefined
      const letters = (stands.second ? MOST_WHOLE : MOST_LETTERS) - said_.length - 1, its = letters > 0 ? few(await inQuick(turn, answer()), { ...FEW, letters, clip: letters }) : ''
      if (turn.spoken || turn.signal.aborted) return
      if (its && its.length <= letters) said_ = `${its} ${said_}`
    }
    const whole = mark && mark !== 'broken' ? talk.lostIn(turn, mark) : undefined
    if (whole) return await whole()
    // Asked whether that is to go to the other one now: with their yes the one that asked is told all the same (byCode.ts closeInstead).
    if (stands.offer && stands.offer.decision === undefined && turn.instead?.agent === stands.offer.agent) stands = { ...stands, offer: { ...stands.offer, instead: turn.instead.of } }
    if (isModels) said_ = withoutOthers(turn, said_, { asks: stands.asks, isOffer: mark !== undefined })
    // Asked which would be better it has said so: it does not offer to ask the one that asked them (2027-01-01).
    // What the agent found is no view of Chief's, and another one may still be asked.
    // Also where its question is open and not before them: "Which sound would work better after dark?" is of it all the same.
    const open_ = turn.asked ? [turn.asked] : talk.decisions.open().filter((d) => shares(turn.heard, `${d.question} ${d.spoken} ${d.options.join(' ')}`))
    const itsAsker = open_.length === 1 && !isIdea(open_[0]!) ? open_[0]!.agent : undefined
    // Its first sentence may be out already, and then the offer stands here alone.
    const all_ = `${turn.words} ${said_}`.trim()
    const ofWays = new Set(itsAsker === undefined ? [] : open_[0]!.options.flatMap((one) => content(one)))
    const asksToo = isModels && itsAsker !== undefined && gaveView(turn.heard, all_) && sentences(untagged(all_)).some((one) => !one.endsWith('?') && (content(one).some((word) => ofWays.has(word)) || /(?:^| )(?:the (?:first|second|former|latter)|cái (?:đầu|sau|thứ))(?= |$)/u.test(plain(one)))) && !namedIn(talk.reader.agents(), sentences(untagged(all_)).filter((one) => !one.endsWith('?') && !saysUntold(one, [talk.nameOf(itsAsker)]) && !leavesUntold(one, [talk.nameOf(itsAsker)])).join(' ')).length ? questionsIn(said_) : ''
    if (asksToo && said_.endsWith(asksToo) && sentences(asksToo).every((one) => (offersToAsk(one) || /^(?:để em )?hỏi /u.test(plain(one))) && namedIn(talk.reader.agents(), one).every(({ id }) => id === itsAsker))) {
      said_ = said_.slice(0, -asksToo.length).trim(); mark = undefined; stands = { ...stands, offer: undefined, crowd: undefined }
    }
    // "Then put it up in the kitchen.", to a colleague, right after a question of Chief's: "What should I tell Shop?" (2026-12-31)
    if (turn.vague && !turn.sent.length && ![stands.leaves, stands.later, stands.again].some((one) => one !== undefined) && (!isQuestion(turn.heard) || (isModels && withoutQuestions(said_) === said_))
      && (said_.includes('?') || [notSentSaid(turn.whole ?? turn.heard, talk.tongue), SAID.cannot[talk.tongue]].includes(said_))) {
      const odds = await talk.oddsOf(turn)
      if (turn.spoken || turn.signal.aborted) return
      if (turn.vague === 'much' ? odds === undefined || odds < LIKELY : odds !== undefined && odds < 0) {
        talk.passesOver(turn)
        return await talk.leave(turn, { as: 'room', why: `others are about, and it may well be to them (${odds === undefined ? 'no verdict' : odds.toFixed(1)}): nothing is asked back` })
      }
    }
    // A question of theirs in between, or "Say that again.", is no answer to what was read back: with the quiet begun there they heard "Quiet for an hour." in place of theirs, and not that nothing was done (2027-01-02).
    const pending = turn.forRoom ? undefined : talk.quietNext, until = turn.quietFirst ?? pending?.until
    if (until !== undefined && turn.hush === undefined && turn.quietAfter === undefined) {
      const asksFirst = said_.trimEnd().endsWith('?') && [stands.offer, stands.crowd, stands.second, stands.asks].some((one) => one !== undefined)
      const its = pending?.of, isSettled = (isNo(turn.heard) && (turn.second !== undefined || !questionsIn(turn.before))) || (turn.sent.length > 0 && (its === undefined ? turn.isOffered === true : !talk.openOf([its]).length)) || (its !== undefined && (stands.left === its || (talk.decisions.get(its)?.how === 'later' && stands.asks !== its)))
      const of = stands.offer?.instead ?? stands.offer?.decision ?? stands.asks
      const begins = turn.quietFirst !== undefined || isSettled
      if (begins && asksFirst) talk.quietNext = { until, ...(of !== undefined && { of }) }
      else if (begins) {
        turn.hush = until
        talk.hushed = { until }
        if (turn.quietFirst === undefined && !turn.sent.length && !isNo(turn.heard)) turn.isOwed = true
      }
    }
    if (turn.hush !== undefined || turn.quietAfter !== undefined) talk.quietNext = undefined
    if (turn.hush !== undefined) return await hushes(turn, [stands.offer, stands.crowd, stands.second, stands.again].some((one) => one !== undefined))
    const isQuiet = talk.isQuiet(), after = turn.quietAfter, bye = after === undefined ? '' : hushSaid(after, talk.now(), talk.tongue)
    if (after !== undefined) {
      turn.isHushTold = ends = true
      busy = quiet = after
      goesOn = undefined
      stands = {}
      talk.queue = []
    }
    // "Yes, are they backed up?", and nobody has told it: the agent that wants to delete them is asked that alone, and what it asked stays open until they have heard it.
    // So is the one that an order of theirs is for: "Yes, isn't that already paid?" had the payment asked for once more, and a yes paid. The order waits until they come back to it.
    const readBack = turn.also?.stands?.second, itsAgent = turn.asked?.agent ?? (readBack?.agents.length === 1 ? readBack.agents[0] : undefined)
    // "Yes, and could you ask Garden how far it is?" is for that one, and no question to this.
    if (isModels && turn.also?.stands && itsAgent !== undefined && !namedIn(talk.reader.agents(), turn.heard).some(({ id }) => id !== itsAgent) && whoKnows(turn, said_, true, itsAgent)?.id === itsAgent) {
      const agent = itsAgent, { ok } = await talk.delivery.ask(turn, { agents: [agent], words: `${turn.heard.replace(/[\s.!?…]+$/u, '')}?` })
      if (turn.signal.aborted) return
      if (ok) {
        turn.code.push('nobody has told what they asked behind their yes: its agent is asked, and nothing else goes')
        turn.told = turn.sent.length
        if (!turn.asked) talk.lapsed = { ...turn.also.stands, text: turn.also.text, at: talk.now(), step: '', broke: true, isBehind: true, isAsked: true }
        said_ = [...sentences(said_).filter((one) => !one.endsWith('?')), askingSaid([talk.nameOf(agent)], talk.tongue)].join(' ')
        mark = undefined
      }
    }
    // What they ordered behind a question of Chief's is asked itself: that question comes with their answer to this.
    // It went, or is asked, with what they ordered now: "delete the old lists, skip the invoices" had gone, and "delete the old lists" alone came behind it, with nothing spared (2027-01-02).
    if (turn.also?.stands && turn.open) {
      const { words } = turn.open, { offer, crowd } = stands === turn.also.stands ? {} as Stands : stands, asks = offer ? { to: [offer.agent], text: offer.words } : crowd && { to: crowd.agents, text: crowd.message }
      const { offer: one, crowd: some } = turn.also.stands, next = one ? { to: [one.agent], text: one.words } : some && { to: some.agents, text: some.message }
      const isIn = (id: string): boolean => turn.sent.some(({ agent, ok, unknown, text }) => agent === id && (ok || unknown) && holdsOpen((text ?? '').split('\n\n')[0]!, words)) || (asks !== undefined && asks.to.includes(id) && holdsOpen(asks.text, words))
      if (next && holdsOpen(next.text, words) && next.to.every(isIn)) turn.also = undefined
    }
    const open = turn.newOrder && turn.also?.isNext ? turn.also.stands : undefined
    if (open && stands !== open) {
      const wordsOf = ({ offer, crowd }: Stands): Pick<Second, 'agents' | 'words'> | undefined => (offer ? { agents: [offer.agent], words: offer.words } : crowd && { agents: crowd.agents, words: crowd.message }), was = wordsOf(open), now = wordsOf(stands)
      if (was && (now || stands.second)) {
        stands.second ??= { key: keyOf(now!.agents, now!.words, stands.offer?.decision), agents: now!.agents }
        stands.second.next = [...(stands.second.next ?? []), was]
        turn.also = undefined
      }
    }
    // Not into the quiet that they want, nor over a question of code's own, which is of another order, or one that is all the answer: then it is asked later (talk.ts).
    const tells = sentences(said_).filter((one) => !one.endsWith('?')), isOwnAsk = stands.second !== undefined && stands !== turn.also?.stands && !(turn.also?.stands?.second?.agents ?? []).some((id) => stands.second!.agents.includes(id)), toOther = (isOwnAsk || !tells.length) && namedIn(talk.reader.agents(), said_).some(({ id }) => !(turn.also?.stands?.second?.agents ?? []).includes(id))
    let also = after !== undefined ? undefined : turn.also?.isNext ? turn.also : turn.also?.stands ? (mark || toOther || turn.sent.some(({ ok, agent }) => ok && agent === itsAgent) ? undefined : turn.also) : !questionsIn(said_) || (isModels && tells.length > 0) ? turn.also : undefined
    const beside = turn.also?.besides, isUnsent = beside !== undefined && !turn.sent.some(({ ok, agent }) => ok && agent === itsAgent)
    if (also && beside) {
      const went = new Set(turn.sent.flatMap(({ ok, text }) => (ok ? content((text ?? '').split('\n\n')[0]!) : [])))
      const isOthers = (one: string): boolean => isToOther(one, talk.reader.agents(), itsAgent === undefined ? [] : [itsAgent]), isBack = (one: string): boolean => !isOthers(one) && !namesNoPart(inside(one), beside.before) && takesYesBack(one, beside.before, beside.to)
      const left = beside.said.filter((one) => isBack(one) || isOfTheYes(one, { ...beside, isOthers, isLeft: (it) => content(it).length === 0 || !content(it).every((word) => went.has(word)) }))
      if (left.some(isBack)) { also = undefined; said_ = [...tells, nothingWentSaid(beside.to, talk.tongue)].join(' '); stands = {} }
      else if (left.length) also = { ...also, ...beside.with(left.map(inside).join(', ')) }
    } else if (toOther && isUnsent) said_ = `${nothingWentSaid(beside.to, talk.tongue)} ${said_}`
    if (also) {
      // That is the one question then: nothing else is asked, offered or brought, and they are listened to.
      said_ = [...(also.stands && !tells.length && said_ ? [SAID.noAnswer[talk.tongue]] : tells), also.text].join(' ')
      stands = also.stands ?? { again: also.again }
      mark = goesOn = ends = busy = quiet = undefined
      heardBySession = isModels = false
    }
    const bare = stands.second === undefined ? ideaOf(turn, stands.offer) : undefined, back = bare && ideaBack(bare, turn.whole ?? turn.heard, talk.tongue, turn.put)
    if (bare && back?.limit !== undefined) return talk.askOptions(turn, bare)
    turn.spoken = true
    if (talk.talking) talk.talking.hasAsked = turn.asksWhat
    if (bare && back) {
      const { offer: _, ...rest } = stands
      turn.code.push("it is an idea of Chief's own, and no agent waits for their words: the idea itself is asked back")
      said_ = back.text
      stands = { ...rest, asks: bare.id, ...(back.option !== undefined && { put: { of: bare.id, option: back.option, how: 'back' } }) }
    }
    // "I'm passing that on." was said a moment ago: an "Okay" after it says nothing.
    if (turn.held) said_ = said_.replace(OKAY, (_, mark: string, first: string) => `${mark}${first.toUpperCase()}`)
    // "To ask Bống", said beside an order, and Bống was asked nothing: what is not so by now is left out, and it is asked below where it can be.
    const agents_ = talk.reader.agents().filter(({ state }) => state !== 'gone' && state !== 'stopped'), promised = isModels ? promisedAsk(said_, agents_.map(({ id }) => talk.nameOf(id))) : undefined
    const promisedTo = promised && (promised.name !== undefined ? agents_.find(({ id }) => talk.nameOf(id) === promised.name)?.id : turn.sent.at(-1)?.agent ?? turn.asked?.agent)
    const isKept = promised !== undefined && turn.sent.some((one) => one.ok && one.agent === promisedTo && one.text?.split('\n')[0]!.endsWith('?'))
    if (promised && !isKept) said_ = promised.rest
    const first = also ? undefined : await asksFirst(turn), isPlainQuiet = isQuiet && heardBySession && (isQuestion(turn.heard) || asksChief(turn.heard))
    // What the model offers is asked by code, and kept as it is asked.
    const mayAsk = first === undefined && !isPlainQuiet && !(turn.asked && ordersNothing(turn) && asksTaste(turn.heard)) && !asksOwnMind(turn.heard), isOwn = isModels && !stands.offer && !stands.quote && stands.second === undefined
    // What it asks them itself comes behind that their own question was asked: "The short one, or the long one?" That which waits comes again by itself.
    const ownQuestion = isOwn ? sentences(said_).findLast((one) => one.endsWith('?') && !offersToDo(one) && !offersToAsk(one) && !(turn.asked && talk.isItsQuestion(turn.asked, one))) : undefined
    const kept: Awaited<ReturnType<Talking['offerOf']>> = isOwn ? await talk.offerOf(turn, said_, mark, mayAsk) : { text: said_ }
    if (turn.signal.aborted) return
    // What went ahead while the rest was written counts too: "Docs hasn't said which day." was all they heard, and Docs was asked nothing (2026-12-31).
    const ahead = turn.words.replace(/\[\w+\]\s*/gu, ''), isByCode = isModels && !isOwn && !stands.quote && stands.second === undefined && turn.asked !== undefined && stands.offer?.agent === turn.asked.agent && stands.offer.decision === undefined && within(stands.offer.words, turn.heard)
    // Of what code offers only that nobody has said it counts: its "Should I ask Falcon?" may be for one word that Falcon wrote, and what they asked of another matter waits for their yes.
    const knowsIt = (isOwn || isByCode) && mayAsk && !kept.quote && !stands.crowd && mark === undefined ? whoKnows(turn, `${withoutQuestions(ahead)} ${isByCode ? sentences(said_).filter((one) => !one.endsWith('?')).join(' ') : said_}`.trim()) : undefined
    // "How many did we put aside?", right behind "set aside eighteen whistles": they gave that themselves, and it had gone to Shop as a question (2027-01-02).
    const ordered = isOwn || isByCode ? ownOrder(turn) : undefined, isOpen_ = (one: string): boolean => leavesUntold(one, agents_.map(({ id }) => talk.nameOf(id)))
    const isOpenNow = ordered !== undefined && (knowsIt !== undefined || sentences(said_).some((one) => !one.endsWith('?') && isOpen_(one)))
    let tellsOwn: string | undefined
    if (ordered && isOpenNow) {
      // "The porter. Shop hasn't said it's done yet." has told it: it is not said a second time.
      if (sentences(`${ahead} ${said_}`).some((one) => !one.endsWith('?') && !isOpen_(one) && givesIt(one, turn.heard, ordered))) tellsOwn = sentences(said_).filter((one) => !one.endsWith('?')).join(' ')
      else {
        const to = agents_.find(({ id }) => talk.nameOf(id) === ordered.who), wrote = to ? await talk.reader.read(to.id, { limit: 4 }) : []
        if (turn.signal.aborted) return
        tellsOwn = orderedSaid(ordered.went, ordered.who, talk.tongue, !wrote.some(({ from, at }) => from === 'agent' && Date.parse(at) > ordered.at))
      }
    }
    if (tellsOwn) {
      turn.code.push('nobody has said what they ask, and it stands in an order of theirs: that is told, and no agent is asked')
      if (isByCode) { const { offer: _, ...rest } = stands; stands = rest }
      for (const key of ['offer', 'asks', 'crowd'] as const) delete (kept as Record<string, unknown>)[key]
      kept.text = tellsOwn
    } else if (knowsIt && !isTakenBack(turn) && (kept.offer?.agent ?? (isByCode ? turn.asked!.agent : knowsIt.id)) === knowsIt.id) {
      turn.code.push('nobody has said what they ask, and it offers nobody: code knows whose matter that is')
      const asks = askSaid(talk.nameOf(knowsIt.id), talk.tongue)
      // "Hỏi Falcon nhé?", which code put behind "Chưa ai nói.": of the question before them its own agent is asked at once.
      if (isByCode) { const { offer: _, ...rest } = stands; stands = rest }
      Object.assign(kept, { text: [...sentences(kept.text).filter((one) => !one.endsWith('?')), asks].join(' '), asks, offer: { agent: knowsIt.id, words: `${(questionsIn(turn.heard) || turn.heard).replace(/[\s.!?…]+$/u, '')}?` } })
    }
    said_ = kept.text
    // "Shop hasn't said.", to which shape they lean toward themselves: it is they who have not.
    if (isOwn && !turn.words && !turn.sent.length && !turn.asked && asksOwnMind(turn.heard) && sentences(said_).every((one) => leavesUntold(one, agents_.map(({ id }) => talk.nameOf(id))))) said_ = SAID.notToldMe[talk.tongue]
    const asking = await asksIt(turn, said_, { offer: stands.offer ?? kept.offer, crowd: stands.crowd }, { offers: kept.asks, knows })
    if (turn.signal.aborted) return
    if (asking !== undefined) {
      said_ = [asking, knowsIt && ownQuestion && !asking.includes('?') ? ownQuestion : ''].filter(Boolean).join(' ')
      const { offer: _, crowd: __, ...rest } = stands
      stands = rest
      delete kept.offer
      delete kept.asks
    }
    const on = turn.clip, became = outcome(turn, first !== undefined)
    // Nor does a question fall that they asked in one breath with an order: "Nobody has said what it is called, Shop would know.", and Shop was not asked (2026-12-31).
    const untold = isModels && asking === undefined && !isKept ? sentences(said_).find((one) => !one.endsWith('?') && endsUntold(one, agents_.map(({ id }) => talk.nameOf(id)))) : undefined, to = promisedTo ?? (untold === undefined ? undefined : knowsBeside(turn, agents_, untold))
    if (asking === undefined && !isKept && (promised || to !== undefined)) {
      const isAsked = to !== undefined && !kept.offer && await asksBeside(turn, to)
      if (turn.signal.aborted) return
      if (isAsked || promised) turn.code.push(isAsked ? 'what they asked beside it nobody has told: who may know is asked, in their own words' : 'it says that an agent is asked, and none is: that is not said')
      const what = isAsked && untold !== undefined ? untoldWhat(untold, talk.tongue) : ''
      if (isAsked) said_ = [...sentences(said_).filter((one) => !what || one !== untold), askingSaid([talk.nameOf(to!)], talk.tongue, what)].join(' ')
      else if (!said_ && !became && !saidIn(turn)) said_ = SAID.noAnswer[talk.tongue]
    }
    // It may have come to its end while that was asked.
    const isApart = isClosed(turn)
    // Its own question to send is open, and nothing went: "Docs it is: a lunch invitation for noon." sounded as if it had (2026-12-31). It is asked again, and the second time they hear how it is.
    if (isModels && !first && asking === undefined && !kept.offer && said_ && !turn.sent.length && !turn.stands.isPast && (saysOnlyThat(turn, said_) || (!said_.includes('?') && await soundsGone(turn, said_)))) {
      const { offer, crowd } = turn.stands, whom = turn.second?.agents ?? (offer ? [offer.agent] : crowd?.agents ?? (turn.asked ? [turn.asked.agent] : [])), who = whom.map(talk.nameOf), isShort = (offer ?? crowd) !== undefined && !turn.second
      const again = isShort ? sendItSaid(who, talk.tongue) : turn.before, isTwice = turn.stands.isAgain === true || plain(talk.feelings.words(again)) === plain(turn.before) && isShort
      if (turn.signal.aborted) return
      // "Nora still needs the bread one.", to what cannot be taken back: the old question came back without the bread, and the yes to that deleted it too (2027-01-01).
      const all = turn.whole ?? turn.heard, isOther = turn.second !== undefined && isMore(behindAnswer(all)) && !within(all, turn.before), names = list(who, talk.tongue === 'vi' ? 'và' : 'and')
      turn.code.push(`nothing went, and that sounds as if it had: ${isOther ? 'they said more than a yes, so the old question does not come back, and they are asked what instead' : isTwice ? 'they are told so' : 'they are asked once more'}`)
      said_ = isOther ? insteadSaid(names, talk.tongue) : isTwice ? nothingWentSaid(names, talk.tongue) : again
      stands = isOther || isTwice ? {} : { ...(offer && { offer: { ...offer, isSaid: true as const } }), ...(crowd && { crowd }), ...(turn.second && { second: turn.second }), ...(turn.put && { put: turn.put, asks: turn.put.of }), ...(turn.second && turn.asked && { asks: turn.asked.id }), isAgain: true }
    }
    // "Yes. Enough for now.": what did not arrive, and what Chief has to ask, still comes first.
    if (turn.isLast && !said_.includes('?') && !missed(turn).length) {
      const n = talk.waits().length
      talk.queue = []
      goesOn = undefined
      ends = true
      busy ??= enoughUntil(turn.whole ?? turn.heard, talk.now())
      if (n) said_ = [said_, leftSaid(n, false, talk.tongue)].filter(Boolean).join(' ')
    }
    // They answered, and said something of their own in the same breath: what they picked goes on after that, or after their next word where it is too much for one clip.
    if (turn.goesOn && !goesOn && !ends && talk.queue.length && !said_.includes('?')) {
      const [next] = talk.openOf(talk.queue)
      if (next && [saidIn(turn), became, said_, next.spoken].join(' ').length <= MOST_LETTERS) goesOn = true
      else if (next) stands.cameFor = [...talk.queue]
    }
    // Decided, and more was picked: that comes by itself.
    const isDecided = said_ === '' && turn.asked !== undefined && (turn.declined || turn.sent.some((one) => one.ok)) && !isOpen(talk.decisions.get(turn.asked.id) ?? turn.asked)
    // Chief had asked for a minute, and they had something of their own: that is done, and what it came for comes after it.
    // They set it quiet, tapped and asked one thing: that alone is answered, or what they picked. Chief adds nothing of its own.
    const for_ = isQuiet ? undefined : turn.stands.opens ?? turn.stands.cameFor
    // A "No" is to that minute only right behind it: "No, squares." is to what they were asked since.
    const isOff = turn.stands.opens && for_ && !busy ? putOffBefore(turn.whole ?? turn.heard, talk.now()) : undefined
    if (isOff) { busy = isOff.until; if (busy === undefined) notNow = true }
    const came = for_ && !stands.opens && !ends && !busy && !notNow ? talk.openOf(for_) : [], cameFor = came.map((d) => d.id)
    // Not while Chief asks something else first. Nor is what they asked for cut for its sake: it comes after their next word.
    // Nor on the end of an answer, or of an order: they are at something, and may go on with it, however urgent this is. It comes once they said no to an idea of Chief's own, take note of what
    // they heard, or thank for it. An order that did not go is asked about first. Only that an agent goes against their own word cannot wait for that.
    // Of all of the answer: what they heard as it was written is no less one with nothing left to add at its end.
    const whole_ = [saidIn(turn), said_].filter(Boolean).join(' ')
    // And never of another agent than the one it began with: an old question of Docs had come behind "Told Shop ..." (2027-01-01).
    const now = talk.comesNow(cameFor)
    const isDone = now[0]?.warning !== undefined || (!turn.sent.length && (isDecided || whole_ === '' || isBareNoted(talk.feelings.words(whole_)) || saysThanks(turn.whole ?? turn.heard)))
    const isTurn = now.length > 0 && isDone && !said_.includes('?') && [saidIn(turn), became, said_, now[0]!.spoken].join(' ').length <= MOST_LETTERS
    const then = isTurn ? cameFor.filter((id) => !now.some((d) => d.id === id)) : cameFor
    if (isTurn) talk.queue = [...talk.queue, ...now.map(({ id }) => id).filter((id) => !talk.queue.includes(id))]
    if (then.length) stands.cameFor = then
    let up = first ?? (goesOn || (isDecided && !ends) || isTurn ? await talk.nextUp() : undefined)
    // "Two things need your attention." "Yes.": the next one, once the order for this one is with its agent. "Later" and "that is all" end that for this talk.
    const isThrough = isDecided && !busy && !notNow && !isQuiet && !turn.isLast && turn.sent.length > 0 && turn.sent.every((one) => one.ok && !one.held && !one.asks && one.decision === turn.asked!.id)
    // Answered or put off with this, and not at some time before.
    const asked_ = turn.asked && talk.decisions.get(turn.asked.id), isSettled = asked_?.how !== undefined && Date.parse(asked_.called ?? '') >= turn.since
    let isNext = false
    if (ends || busy || notNow || isQuiet || turn.isLast || (!isThrough && isSettled)) talk.after = undefined
    else if (isThrough && up && talk.after) {
      // What else the same agent asks comes first.
      talk.staysAfter(turn.asked!, turn.whole ?? turn.heard, up)
    } else if (isThrough && !up && talk.after) {
      up = await talk.nextAfter(turn.asked!, turn.whole ?? turn.heard)
      // With no room for all of it, it waits for their asking: half of a question is none.
      if (up && [saidIn(turn), became, andAsks(up)].join(' ').length > MOST_LETTERS) up = talk.after = undefined
      isNext = up !== undefined
      if (up) { const left = stands.cameFor?.filter((id) => id !== up!.id); stands.cameFor = left?.length ? left : undefined }
    }
    // Nothing else waits: an idea of Chief's own may come now, where there is room for it. Not behind what went: "sent to Shop." is the end, and it has a pause of its own later.
    const bright = !isQuiet && !up && !ends && !busy && !notNow && !turn.isLast && (goesOn || isDecided) && !said_.includes('?') && !missed(turn).length && !turn.sent.length ? talk.nextIdea() : undefined
    if (bright && [saidIn(turn), became, said_, asIdea(bright)].join(' ').length <= MOST_LETTERS) up = bright
    if (turn.signal.aborted) return
    if ((goesOn || isDecided) && !up && !ends && talk.some && !said_.includes('?') && !missed(turn).length) {
      const left = talk.waits()
      said_ = [said_, thoseSaid(talk.some, left.length, talk.tongue)].filter(Boolean).join(' ')
      // A yes to "Want the next one?" brings it, and a no ends the talk.
      if (left.length) stands.opens = [left[0]!.id]
      talk.some = undefined
    }
    // What the model answered them is not cut for another one that waits: where there is no room for both that one comes after their next word. What they asked to hear is no other one,
    // nor is what the agent waits for that they ask about.
    const isAskedOf = (agent: string): boolean => mentioned(talk.reader.agents(), turn.whole ?? turn.heard).some((one) => one.agent.id === agent)
    if (up && goesOn && heardBySession && !first && !isTold && said_ && !asksToHear(turn.whole ?? turn.heard) && !isAskedOf(up.agent) && [saidIn(turn), became, said_, words(up)].join(' ').length > MOST_LETTERS) {
      turn.code.push(`"${up.topic ?? up.question}" has no room behind the answer: it comes after their next word`)
      talk.queue = [up.id, ...talk.queue.filter((id) => id !== up!.id)]
      // What else Chief had come for waits with it.
      stands.cameFor = [...new Set([...talk.queue, ...stands.cameFor ?? []])]
      up = undefined
    }
    const its_ = up && (isNext ? andAsks(up) : isIdea(up) && !isTold ? asIdea(up) : ofAgent(up, isTold ? questionsIn(up.spoken) || up.spoken : words(up), turn.asked?.agent, turn.whole ?? turn.heard))
    // What is put to them is said whole: their own answer gives way to it.
    // Of what went, and of nothing else: what they take back next is that.
    if (became && !said_ && !its_ && turn.sent.some((one) => one.ok)) stands.went = true
    const mine = also ? [sayable(few(said_.slice(0, -also.text.length), { sentences: 3, letters: MOST_LETTERS }), Math.max(40, MOST_LETTERS - also.text.length - became.length - saidIn(turn).length - 2)), also.text].filter(Boolean).join(' ')
      : its_ && [saidIn(turn), became, said_, its_].join(' ').length > MOST_LETTERS ? few(said_, { sentences: MORE.sentences, letters: Math.max(40, MOST_LETTERS - its_.length - became.length - saidIn(turn).length) }) : said_
    // Asked whether to send it again, their yes is to that: a yes to the question itself could be the other answer.
    const again = up || said_.includes('?') ? [] : missed(turn)
    const all = once(talk.feelings.words([became, mine, its_, again.length ? SAID.again[talk.tongue] : ''].filter(Boolean).join(' ')), `${saidIn(turn)} ${turn.words}`)
    const rest = sayable(all, isWhole ? Infinity : Math.max(60, MOST_LETTERS - (isApart ? 0 : on?.text.length ?? 0)))
    let text = [saidIn(turn), saidIn(turn) ? rest : withYes(rest, turn.front)].filter(Boolean).join(' ')
    if (isQuiet) {
      // Nor does the model offer anything behind it.
      const only = heardBySession && (isQuestion(turn.heard) || asksChief(turn.heard)) && stands.asks === undefined && stands.second === undefined && !(turn.asked && talk.isItsQuestion(turn.asked, questionsIn(text))) ? withoutQuestions(text) : text
      if (only !== text) { text = only; stands = {} }
    }
    if (up) turn.code.push(`${first ? 'its agent asks this first, and their order waits behind it' : isTurn ? 'Chief had come for this' : 'they had picked more'}: "${up.topic ?? up.question}" comes by itself`)
    // What was put to them is what they answer next.
    const named_ = stands.asks !== undefined && text.endsWith('?') ? talk.decisions.get(stands.asks) : undefined
    // One that they had put off waits for its time, and is before them all the same once it is put to them.
    const brought = up ?? (stands.several ? undefined : talk.decisions.open().find((d) => plain(text).includes(plain(d.spoken))) ?? (named_?.how === 'later' ? named_ : undefined))
    // A yes is to what is asked now, and not to what stood before them until then: one had gone to another agent (2026-12-31).
    const of_ = stands.asks ?? stands.put?.of, now_ = !brought && of_ !== undefined && of_ !== talk.table?.id && text.endsWith('?') && !stands.offer && !stands.crowd ? talk.decisions.get(of_) : undefined
    if (now_ && isOpen(now_)) talk.lay(now_)
    // More than one is before them, and none of them alone.
    if (stands.several || (stands.place && !stands.place.ids.includes(talk.table?.id ?? ''))) talk.table = undefined
    for (const id of stands.several ?? []) talk.decisions.put(id)
    if (brought) talk.lay(brought)
    const laid = brought && talk.table
    const put = stands.put ?? (turn.asked && !stands.several && !stands.isBack && !brought && text.endsWith('?') ? talk.putIn(turn.asked, text) : undefined)
    const asks = asksThemAgain(text) || stands.several ? undefined : of_ ?? brought?.id ?? (turn.asked && (!text.endsWith('?') || put || stands.isBack || talk.isItsQuestion(turn.asked, questionsIn(text))) ? turn.asked.id : undefined)
    // Its question was said again, if not what comes before it.
    const mends = talk.table?.broke && asks === talk.table.id && text.endsWith('?') ? talk.table : undefined
    if (mends) talk.table = { ...mends, broke: undefined }
    // "So I leave it off?" is the option that they were told, and no offer to wait: their yes to it had put it off.
    // Held only where they hear all of it.
    const isHeard = !brought && kept.asks !== undefined && text.includes(talk.feelings.words(kept.asks).replace(/^\[\w+\] /, ''))
    if (kept.quote) turn.code.push(`that is what ${talk.nameOf(kept.quote.agent)} asks, and no offer of Chief's: a yes is read back as the answer to it`)
    const offer = withAdvice(turn, stands.offer) ?? (isHeard ? kept.offer : undefined), quote = stands.quote ?? (isHeard ? kept.quote : undefined), doubt = doubtOf(turn)
    const its: Stands = standsOf(heardOf({ ...stands, put, asks, ...(!brought && kept.which && text.trimEnd().endsWith('?') && { which: kept.which }), ...(again.length && { again }), ...(turn.asked && !brought && !put && !offer && !quote && !stands.crowd && offersLater(questionsIn(text)) && { later: turn.asked.id }), offer: offer && { ...offer, ...doubt }, ...(quote && { quote }), ...(talk.queue.length && { queue: talk.queue }) }))
    // It is put to them in its own words, and nothing else is asked: what Chief would do comes behind it. That stands as long as the question does: put
    // again without it, a yes is to the question alone.
    // What Chief took for them comes behind the first thing they asked or ordered in a talk, where nothing is asked back.
    const took = !up && !ends && !busy && !notNow && !turn.isLast && !its.asks && !its.took && !its.redo && text && !text.includes('?') && !again.length ? talk.tookFirst((on?.text.length ?? 0) + rest.length) : undefined
    if (took) Object.assign(its, { took: took.ids, tells: true })
    const isAlone = its.asks !== undefined && !ends && [its.put, its.offer, its.again, its.isBack, its.later, its.leaves, its.crowd, its.opens].every((one) => !one)
    const advice = isAlone && !asksToHear(turn.whole ?? turn.heard) ? adviceTo(talk.decisions.get(its.asks!), text, (on?.text.length ?? 0) + rest.length) : undefined
    // What Chief would do stands with the words that said it, and is not laid on anew with every answer behind them: a yes to "It is nine." had taken it (2026-12-31).
    const stands_ = advice, comes = text.endsWith('?') ? stands.second?.comes : undefined
    // What Chief took, what it would do and what comes of it are said behind the question, and what they answer is that question.
    const behind = (said: string): string => [said, took?.said, advice?.said, comes, bye].filter(Boolean).join(' ')
    if (stands_) its.advice = stands_
    // They asked about an agent, and hear of it: what came of their order to it is no news any more, though its sentence is not there yet.
    const was = up && talk.begun.raised.get(up.id), isNew = up !== undefined && !first, put_ = isNew ? { was } : undefined
    const told = text.includes('?') ? gone : [...gone, ...took?.told ?? [], ...namedIn(talk.reader.agents(), text).flatMap((agent) => talk.reports.ended(agent.id) ?? []).filter(talk.isNews)]
    if (!text.includes('?')) told.push(...forget(turn, text))
    // What an agent answered is told where it is said, and not where its name is.
    told.push(...talk.toldIn({ heard: turn.whole ?? turn.heard, text, at: turn.since }).map(({ id }) => id))
    told.push(...talk.reports.rows().filter(({ id }) => told.includes(id)).map(({ agent, since }) => finishOf(agent, since)))
    talk.keep({ ...exchange(turn, behind(text)), ms: talk.now() - turn.since, ...(view && { view: true }), ...(busy ? { busy: talk.iso(busy) } : notNow && { notNow }), ...(after !== undefined && { hush: true }), ...(told.length && { told }), ...(counted?.length && { counted }), stands: its }, heardBySession)
    // It was for Chief, and there is nothing to say to it: they are listened to anew.
    if (!text && !bye && !on) return await talk.leave(turn, { as: turn.wantsNone ? 'heard' : 'nothing', why: 'there is nothing to say to it' })
    if (also) turn.also = undefined
    const more = { ...its, from: [turn.step], decision: brought?.id ?? turn.asked?.id, ...(ends && { ends }), ...(quiet !== undefined && { quiet: talk.iso(quiet) }) }
    // A clip that ran dry while the model wrote is over: what comes after it is said by itself.
    // The Pro did not take the first of it: all of it is said, and none of it counts as heard.
    // What the Pro did not take for its silence is owed already (speak).
    const notTaken = (): void => { if (!turn.isUnheard) turn.also ??= also }
    if (on && turn.taken && !await turn.taken) {
      if (await speak({ text: behind(text), answers: turn.id, ...more }, undefined, laid, put_) === undefined) notTaken()
      return
    }
    // Another one that came with it was not put to them then: what went is told all the same, without that one or what Chief would do about it.
    const wasNotHeard = (): void => {
      if (!isNew) return notHeard(turn, behind(rest), its)
      const { asks: _, advice: __, ...left } = its
      notPut(up!.id, was)
      notHeard(turn, rest.replace(talk.feelings.words(its_!), '').trim(), left)
    }
    const saysRest = async (): Promise<void> => {
      const clip = isApart && (rest || on?.isWhole) ? await speak({ text: behind(turn.isUnheard ? text : rest), ...more }, undefined, laid, put_) : await speak({ text: behind(on ? rest : text), answers: turn.id, ...more }, on, laid, put_)
      if (clip === undefined) notTaken()
      if (clip === undefined && isApart && on?.isWhole) wasNotHeard()
      if (clip === undefined && mends && talk.table?.id === mends.id) talk.table = { ...talk.table, broke: true }
    }
    if (on?.isWhole && isApart) {
      // All of it was told in that clip.
      if (!behind(rest) && !laid) return
      // The clock may have ended the turn's own work: it is theirs to end until this is said, and what is not is kept with it.
      let isSaidNow = (): void => {}
      turn.saying = new Promise((done) => { isSaidNow = done })
      try {
        // It is before them once it is said: a yes of who speaks by now is to none that they have not heard.
        const isLaid = laid !== undefined && talk.table === laid && laid.id !== turn.table
        if (isLaid) talk.table = undefined
        await untilTheyAreThrough(turn)
        if (turn.signal.aborted) { turn.also ??= also; return wasNotHeard() }
        if (isLaid) talk.table ??= laid
        return await saysRest()
      } finally { isSaidNow() }
    }
    await saysRest()
  }
  /** A few words by code before the answer, which goes on in the same clip. No microphone opens in between. */
  const early = (turn: Answering, text: string, why: string): void => {
    turn.code.push(why)
    const { clip, taken } = talk.voice.say({ text: talk.feelings.words(text), more: true, answers: turn.id, from: [turn.step], decision: turn.asked?.id }, turn.clip)
    turn.clip = clip
    turn.taken ??= taken
    turn.held = turn.clip.text
    staysOpen(turn)
    // It asks nothing: what they were asked still is.
    if (talk.before) talk.before = { ...talk.before, at: talk.now() }
  }
  /** An agent takes three seconds to take their word (the middle of 2026-12-29, 1.1 to 6.8): they hear at once that Chief has it. */
  const got = (turn: Answering): void => {
    if (turn.spoken || turn.clip || turn.signal.aborted || !turn.underway) return
    early(turn, GOT[talk.tongue][talk.moments++ % GOT[talk.tongue].length]!, 'their word goes to the agent: they hear at once that Chief has it')
  }
  /** Nothing was said yet: a few words by code. One line is enough while their word goes: they had heard of one order three times (2026-12-31). */
  const hold = (turn: Answering, isLast = false): void => {
    // What may be for somebody else in the room gets no word before the model has said that it is for Chief.
    if (turn.spoken || turn.signal.aborted || (!turn.isOurs && !turn.isMine && !turn.underway)) return
    if (turn.clip) return
    if (turn.isWriting && !turn.underway && !isLast) return void turn.release.push(clearing(setTimeout(() => hold(turn, true), WRITING_MS)))
    if (turn.underway && !turn.judged?.size) return early(turn, SAID.underway[talk.tongue], 'it is on its way to the agent: they are told that')
    const ways = MOMENTS[talk.tongue][turn.acting || turn.maybe ? 'told' : 'asked']
    early(turn, ways[talk.moments++ % ways.length]!, 'nothing to say yet: they hear that it takes a moment, and the answer comes in the same clip')
  }
  const clearing = (timer: NodeJS.Timeout) => (): void => clearTimeout(timer)
  /** What Chief came for, and they have not heard since [turn] began. */
  const stillFor = ({ stands, since }: Answering): string[] | undefined => {
    const all = talk.openOf(stands.opens ?? stands.cameFor ?? []).map(({ id }) => id).filter((id) => (talk.begun.raised.get(id)?.at ?? 0) < since)
    return all.length ? all : undefined
  }
  /**
   * An agent can take forty seconds to take their word. They hear that it goes, and what came of it once that is known: they
   * were asked to say it again, it landed a moment later, and the agent had it twice (chiefFailures.e2e.ts).
   */
  const outlast = async (turn: Answering): Promise<void> => {
    turn.spoken = turn.outlasts = true
    turn.code.push('it is still on its way to the agent: they are told what came of it once that is known')
    if (turn.clip?.isWhole && turn.hush === undefined) { /* they heard that it goes, and are listened to */ }
    else if (turn.hush !== undefined) await speak({ text: [turn.clip ? '' : SAID.underway[talk.tongue], hushSaid(turn.hush, talk.now(), talk.tongue)].filter(Boolean).join(' '), answers: turn.id, from: [turn.step], ends: true, quiet: talk.iso(turn.hush) }, turn.clip)
    else if (!isShutSince(turn)) await speak({ text: turn.clip ? '' : SAID.underway[talk.tongue], answers: turn.id, keeps: talk.before, from: [turn.step] }, turn.clip)
    void opens(turn)
    await Promise.allSettled(turn.done.values())
    turn.over.abort()
    const isShut = isShutSince(turn), again = missed(turn), became = [outcome(turn), again.length ? SAID.again[talk.tongue] : ''].filter(Boolean).join(' '), its = standsOf({ again: again.length && !isShut ? again : undefined, cameFor: stillFor(turn) })
    talk.keep({ ...exchange(turn, talk.feelings.words([turn.clip?.text ?? SAID.underway[talk.tongue], became].filter(Boolean).join(' '))), stands: its }, !turn.signal.aborted)
    // It is quiet by now: that it got there is seen on the screen, and what did not is asked once Chief may speak.
    if (isShut) keepsMissed(turn)
    else if (became && !talk.closed) {
      if (!turn.signal.aborted) await untilTheyAreThrough(turn)
      // They went on: only what did not get there is still to be told.
      if (turn.signal.aborted ? again.length > 0 : await speak({ text: became, ...its, from: [turn.step] }) === undefined) notHeard(turn, became, its)
    }
  }
  /** [text], what came of the orders of [turn], was to be said in a clip of its own, and they spoke by then: the Pro takes none, and they had gone on without a word of it. It begins the
   *  next answer of this talk. A question of it was never before them, so no yes is to that. */
  const notHeard = (turn: Answering, text: string, stands: Stands): void => {
    // The Pro is mute or its voice went: that is owed already (speak).
    if (talk.pro?.isMute || turn.isUnheard || !text) return
    const its = talk.iso(turn.since), hasMissed = missed(turn).length > 0
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.map((one) => (one.t === its && one.heard ? { ...one, stands: {} } : one))) as [Exchange[], Exchange[]]
    // Not where they took it back: that is no order any more.
    if (hasMissed) { if (!turn.signal.aborted || turn.isLeftGoing || !talk.talking) keepsMissed(turn) }
    else if (talk.talking) talk.talking.canceled = text.includes('?') ? unsentSaid(turn.sent.length > 0, talk.tongue) : text
    else if (!turn.signal.aborted) talk.owes(text, stands)
  }
  /** What an agent did not take after they had asked for quiet, and they never heard so: they are asked about it as the quiet ends. */
  const keepsMissed = (turn: Answering): void => {
    const all = missed(turn)
    for (const [i, one] of all.entries()) {
      const id = one.decision ?? `lost:${turn.id}:${i}`, was = talk.begun.raised.get(id)
      talk.loses(id, one, turn.since)
      // They were asked it a moment ago, and took it for answered: it rests no longer.
      if (was) talk.begun.raised.set(id, { ...was, due: talk.now() })
    }
    if (all.length) talk.sendsLost()
    if (all.length) talk.opening.changed()
  }
  /** The clock of [turn], until it is answered. */
  const watch = (turn: Answering): void => {
    const at = (ms: number, doing: () => unknown): void => {
      const run = async (): Promise<void> => { if (!turn.spoken && !turn.signal.aborted) await doing() }
      turn.release.push(clearing(setTimeout(() => { void run().catch((error) => talk.log(`talk: the clock of a turn failed: ${errorKind(error)}`)) }, Math.max(1, turn.from + ms - talk.now()))))
    }
    turn.onSending = () => void turn.release.push(clearing(setTimeout(() => got(turn), GOT_MS)))
    at(talk.limits.word, () => hold(turn))
    // Nothing of the model's is said after a wish for quiet: they do not wait for it in the light either, and nothing goes after they heard that none did.
    at(talk.limits.known, async () => { if (turn.hush !== undefined && !turn.underway) { await finish(turn, ''); turn.abort.abort() } })
    at(talk.limits.looks, () => { turn.isLate = true })
    at(talk.limits.known, async () => {
      if (turn.acting || turn.maybe || turn.words || turn.underway || turn.judged?.size || turn.sent.length) return
      const own = talk.hasLooked(turn) && !turn.hasFound ? undefined : await talk.known(turn)
      // A question it looked for all that time, and found nothing: that is the answer. So is what code knows of whom they ask about.
      if (own === undefined && (!talk.hasLooked(turn) || turn.hasFound)) return
      const said = own === undefined ? talk.unseen(turn.heard, undefined, turn) : { text: own }
      turn.code.push('the model has no answer yet, and code has one: it is not waited for')
      await finish(turn, said.text, { offer: said.offer })
      turn.over.abort()
    })
    at(talk.limits.answer, async () => {
      // It goes, or is asked back, a moment later: they had heard that it did not go, or that it was on its way.
      if (turn.judged?.size) await Promise.race([Promise.all(turn.judged.keys()), new Promise<void>((done) => turn.release.push(clearing(setTimeout(done, talk.limits.judged))))])
      if (turn.spoken || turn.signal.aborted) return
      // They are listened to since, and nobody waits in silence: what has not gone yet may still go.
      if (isClosed(turn) && ordersLeft(turn) !== undefined) return
      await (turn.underway && !turn.judged?.size ? outlast(turn) : turn.over.abort())
    })
  }

  /** What is before them, or what they went on from just now. */
  const wasAt = (): string | undefined => talk.onTable()?.id ?? talk.recent()?.left
  const asPut: Says['asPut'] = (d, heard, isRead) => {
    const before = talk.decisions.get(wasAt() ?? '')?.agent
    const text = words(d, false, isRead)
    return before === undefined ? text : ofAgent(d, text, before, heard)
  }
  /** Puts the first of [all] to them that still waits, in its own words; [none] when none does. */
  const bring: Says['bring'] = async (all, none, { turn, answers, from, first, heard = '', began, told, isAsked, isTapped, isRead, cameFor, after }) => {
    let d: Decision | undefined
    for (const one of all) if (!d && await talk.still(one.id, STILL_MS)) d = one
    const ahead = turn && d && !isRead ? talk.answeredAhead(turn, d) : undefined
    if (ahead) { turn!.spoken = false; return await ahead() }
    // They want to hear it.
    const untold = d && isUntold(d) && talk.recent()?.opens?.includes(d.id) ? d : undefined
    if (untold) d = await inItsWords(untold)
    // "Nothing needs you right now. And I had an idea.": both are so.
    const isAlone = isAsked && d !== undefined && isIdea(d) && !first, own = d && (isIdea(d) ? asIdea(d, isAlone || undefined) : isTapped ? words(d, true) : asPut(d, heard, isRead))
    // Another one is put to them, and what they said yes to does not go on behind that.
    const others = after?.filter((id) => id !== d?.id)
    if (after || d?.id !== wasAt()) talk.after = d && others?.length ? { ids: others, of: d.id, at: talk.now() } : undefined
    if (d) talk.lay(d)
    const laid = d && talk.table
    const last = own ?? (untold ? hardToSay(talk.nameOf(untold.agent), talk.tongue) : none), took = talk.tookFirst([first ?? (isAlone ? none : ''), last].filter(Boolean).join(' ').length)
    const text = talk.feelings.words([first, took?.said, first === undefined && isAlone ? none : '', last].filter(Boolean).join(' '))
    // "That was all.": they went on from what was before them, and a yes is not to that any more.
    const left = d ? undefined : wasAt()
    if (left) talk.table = undefined
    // They chose by place before they had heard it: they hear what that is, and never what Chief would do in its place. Their yes is to that.
    const at = own !== undefined && !isIdea(d!) && !isUntold(d!) && d!.options.length <= 3 ? placeChosen(heard, d!.options.length) : undefined
    const advice = own === undefined ? undefined : at === undefined ? adviceTo(d, text) : { option: at, said: chosenSaid(d!.options[at]!, at, talk.nameOf(d!.agent), talk.tongue) }, full = [text, advice?.said].filter(Boolean).join(' ')
    const behind = talk.openOf(cameFor ?? []).map(({ id }) => id).filter((id) => id !== d?.id && !talk.queue.includes(id))
    const its: Stands = standsOf(heardOf({ ...(began && { tells: true as const }), asks: d?.id, advice, ...(took && { took: took.ids, ...(!d && { tells: true as const }) }), ...(left && { left }), ...(behind.length && { cameFor: behind }), ...(talk.queue.length && { queue: talk.queue }) }))
    const one: Exchange = { t: talk.iso(talk.now()), heard, said: full, ...(d && !isUntold(d) && { table: d.id }), ...(began && { began }), ...((told?.length || took) && { told: [...told ?? [], ...took?.told ?? []] }), stands: its }
    if (after && talk.after) talk.after.at = Date.parse(one.t)
    const was = d && talk.begun.raised.get(d.id)
    talk.keep(one, false)
    const opened = d && talk.about(d.id)
    await speak({ text: full, answers, ...its, from: opened ? [from, opened] : [from], decision: d?.id, code: d ? ['its own words, written when it was opened', ...(advice ? [`${at === undefined ? 'what Chief would do' : 'what they chose by its place'}: "${d.options[advice.option]}"`] : [])] : [] }, undefined, laid, { one, was })
  }
  /** What waits after the one before them: first what they picked. */
  const next = async (turn: Answering): Promise<void> => {
    const open = talk.decisions.open(), at = open.findIndex((d) => d.id === wasAt()), left = talk.behind()
    const mine = talk.queue.flatMap((id) => open.filter((d) => d.id === id))
    // Of what Chief named as it began they take the next one, and what is left of that comes behind it as with a yes to all.
    const cameFor = turn.stands.opens ?? turn.stands.cameFor
    await bring([...mine, ...open.slice(at + 1).filter((d) => !mine.includes(d))], at >= 0 ? [SAID.noMore[talk.tongue], behindSaid(left, talk.tongue)].filter(Boolean).join(' ') : nothingSaid(left, talk.tongue), { turn, answers: turn.id, from: turn.step, cameFor, after: cameFor })
  }

  return { speak, openClip, keepsMissed, finish, asPut, bring, next, outcome, missed, hadQuestion, begin, isClosed, ordersLeft, toGo, wordsFor, gotOf, exchange, withoutOthers, hold, watch, cutOff, failed }
}
