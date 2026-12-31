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
import { givesTo, ideaText, saysToIdea } from './initiative.js'
import { ideaWith } from './withChange.js'
import { goesAhead } from './choice.js'
import { forYou } from './forYou.js'
import type { Left } from './page.js'
import type { Decisions } from './decisions.js'
import { bringsNothing, isChange, meantSaid, startles } from './change.js'
import { endingIn, endsUnasked } from './ending.js'
import type { Going, Lasts } from './effect.js'
import { isFree, isResting, lastingIn, lastingOf, lastingOfIdea } from './lasting.js'
import { hasMore } from './byName.js'
import { isSameOrder } from './sameOrder.js'
import { keepsSlip, slipOf } from './slip.js'
import { forgets, hasAll, holdsLimit, isNoToIt, isYesAlone, leavesOut, repeatsLimit, stands, keyOf, type ReadBack, type Second, limitOf, limitsIt, limitToIdea, withLimit } from './second.js'
import { afterYes, isLedByAnswer, against, agrees, answersIt, asksAFact, asksIfAny, asksMore, asksOfChief, asksWhy, asksWhyNot, asSpoken, beforeDoubt, beginsNo, chooses, clauses, content, doubts, endsAsking, isAbout, isAllDoubted, isBare, isHalf, isLimitAlone, isNo, isOrder, isQuestion, isRetry, isSameWay, isShaky, isTold as knowsOf, isYes, isYesOrNo, misheard, namesThing, optionOf, plain, type Put, readsAsAnswer, readsAsWish, restates, saidOfIt, saysAll, saysNot, saysThere, saysWhat, saysWhen, shares, takenBack, tellsOfOthers, theirWords, tongueOf, unasked, understood, wantsForMe, within, yesAndWhen, tellsWhatSaid } from './heard.js'
import { asksFirst } from './picking.js'
import { asSaid, bareWords } from './lead.js'
import { findAgent, handles, mentioned, NAMED } from './names.js'
import { alsoCalled, leftOut, notWhom, pickedIn, saysAllDo, withoutAll } from './saidWhom.js'
import { isGiven, isSame, mostly, readingSaid, type Reading } from './reads.js'
import { agrees_, leaving, letsGo, saysDone, saysDoneBySelf } from './letgo.js'
import { figures } from './when.js'
import { namesOther, theirPart, whomTold, answeredLately } from './other.js'
import { bareOption, isUntold, offersToAsk, questionsIn, saidIt, sentences, takesYes } from './speech.js'
import type { Calls } from './session.js'
import { type Needs, shownOf } from './needed.js'
import type { Picks } from './picks.js'
import { untraced } from './steps.js'
import { isAskedAnew, onItsScreen } from './still.js'
import { wantsTime } from './time.js'
import { unsaidOfIdea } from './unsaid.js'
import { holdsBack } from './words.js'

export interface Sent {
  agent: string
  /** Its second try, by itself: there is no third. */
  isAgain?: true
  /** It was read back to them first, and went with their yes. */
  isRead?: true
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
  /** A yes to a fact is only for the agent and plan that were just read back. Recheck after the judge. */
  currentFact?: () => boolean
  /** They were asked about these very words, and said them again. */
  saidTwice?: true
  /** It is answered from what stands before the model, with no tool (door.ts): nothing can be sent. */
  isPlain?: boolean
  /** The model has begun to write: the door says so before the first of it is given on. */
  isWriting?: boolean
  /** Something else came in between since they were asked that: a yes, or a no, is to it no more. */
  isFar?: true
  /** They want quiet until then, or somebody is there (quiet.ts): nothing of Chief's own is said any more. */
  hush?: number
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
  put?: Put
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
  /** No turn of theirs: what never reached its agent goes a second time, and never a third (talk/lost.ts). */
  isResend?: true
  /** They only paused, and may go on: nothing is sent, decided or kept on it. */
  isGuess?: true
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
  onSent?: (words: string) => void
  /** What they and Chief have said in this talk before that, and in their last few exchanges. */
  talk?: ReadonlyArray<{ heard: string; said: string; /** One of its words may be another. */ isDoubted?: true; sent?: ReadonlyArray<{ agent: string; ok: boolean }> }>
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
  /** Told when that reader says something else than what was to go: nothing is sent, and they are asked. */
  onUnread?: (decision: Decision, goes: number | 'own' | 'over', reading: Reading, /** Whom they gave the idea to. */ to?: string) => void
  /** Told when a yes or a no of theirs may be to the question, or to what Chief had said that it would do: nothing is sent, and they are asked which. */
  onEither?: (decision: Decision) => void
  /** Told when their words were no answer that anyone can follow, with the option they may have been. */
  onUnclear?: (decision: Decision, option?: number) => void | Promise<void>
  /** What was read back to them, whole, just now. */
  second?: ReadBack
  /** A yes or a no with no name, where others are about: it sends nothing, and the name is asked for (byName.ts). */
  needsName?: true
  /** Told when it would have sent something to these. */
  onUnnamed?: (agents: string[], own?: { words: string; decision: string }) => void
  /** All that they said themselves in this talk, a line for each time. */
  theirs?: string
  /** What they said to this before their yes, that was more than a yes or a no. */
  last?: string
  /** Told when their yes was to a question that did not hold what would go: that is asked, with it. Nothing: what they had said last was not in it either. */
  onAsked?: (order: { agents: string[]; words: string; decision?: string } | undefined, d?: Decision) => void
  /** Told when what was to go cannot be taken back, and they have not said yes to the whole of it: they are asked. */
  onSecond?: (second: Second) => void
  /** Told when the line does not say which question it is, as one from before an update: they are asked it again. */
  onBroke?: (decision: Decision, why: string) => void
  /** Told when an idea's order holds more than they heard, with whom they gave it to. */
  onUnheard?: (decision: Decision, to?: string) => void
  /** Told when an answer names something else as well: it is asked whether it is to this one. */
  onOther?: (decision: Decision) => boolean | void
  /** Told when an order rests on a word that may have been heard wrong: it goes once they said yes to it. */
  onShaky?: (order: { agents: string[]; message: string; words: string; /** The words are plain: whom the model picked is not whom they named. */ isOfWhom?: true; /** The words are plain, and may be no order. */ isNoOrder?: true }) => boolean | void
  /** Whether another reader finds an order in their words (orders.ts), where these alone do not show one. Undefined: nobody could say. Left out, they do. */
  isOrdered?: () => Promise<boolean | undefined>
  /** Told when their words would end a whole project, and nobody had put that to them: they go once they said yes to it. */
  onEnding?: (order: { agent: string; words: string; decision?: string }) => boolean | void
  /** Told when an order is for many: it goes once they said yes to that. */
  onCrowd?: (order: { agents: string[]; message: string; words: string }) => void
}

/** The words of [message] that mean something, and its numbers, that nobody said in [talk]. */
function unsaidIn(message: string, talk: string): string[] {
  const known = [...new Set(content(talk))], counted = new Set(figures(talk).map(({ is }) => is))
  // "Takes" and "take" are one, whatever their stems are.
  const isKnown = (one: string): boolean => known.some((word) => word === one || (Math.min(word.length, one.length) > 2 && (word.startsWith(one) || one.startsWith(word))))
  return figures(message).filter(({ word, is }) => !(is !== undefined && counted.has(is)) && (/\d/.test(word) || !content(word).every(isKnown))).map(({ word }) => word)
}
/** They ask an agent for something: "ask Docs for a list", "get a list from Docs", "xin Docs bản tóm tắt". */
const ASKS_FOR = [/(?:^| )ask (?:.+? )?for (?<what>.+)$/u, /(?:^| )(?:get|collect|want|need|would like) (?:me |us |to (?:see|have|get) )?(?<what>.+?) from .+$/u, /(?:^| )(?:xin|hỏi|lấy|đòi) (?<what>.+)$/u]
/** How it can only be carried out: "Send a list." */
const GIVES = /^\s*(?:please |hãy )?(?:give|send|write|show|gửi|đưa|viết|cho xem|cho)(?= )(?: (?:me|us|anh|chị|em|tôi|mình)(?= ))?/iu
/** Where what was asked for ends, and what it is about begins. */
const ABOUT = /(?: (?:of|about|on|for|with|in|by|to|về|của|trong|cho) ).*$/u
/** [message] without its own first verb where that is only how what they [asked] for is given: "send" had been refused as said by nobody. All else in it is held against their words. */
function withoutGiving(message: string, asked: string): string {
  const rest = message.normalize('NFC').replace(GIVES, ''), [head] = content(rest), first = rest.split(/[.!?;,…]/u)[0]!
  if (rest === message.normalize('NFC') || head === undefined) return message
  const wants = asked.normalize('NFC').split(/[.!;,…]+/u).filter((one) => !isQuestion(one) || isOrder(one)).flatMap((one) => ASKS_FOR.flatMap((asks) => asks.exec(plain(one))?.groups?.what ?? []))
  return wants.some((what) => content(what.replace(ABOUT, '')).includes(head) && !unsaidIn(first, what).length) ? rest : message
}
const TO_WHOM = new Set('tell ask have get let remind message the my our agent one please to that it him her them bảo nhắn nói hỏi với là cho nó con thằng đứa bên'.split(' '))
/** It says more than whom it is for: "Docs." and "Tell Docs." are no order. */
const tellsMore = (message: string, names: string[]): boolean => { const only = new Set(names.flatMap((name) => plain(name).split(' '))); return plain(message).split(' ').some((word) => word !== '' && !TO_WHOM.has(word) && !only.has(word)) }
/** "Them" are those that so many exchanges before it were about. */
const JUST = 3
/** What a question may have beside a name that only asks whom an order is for. */
const ASKS_WHOM = new Set(content('do you mean is that this for the one agent right ý là cho con đó phải không'))
/** They let somebody go on, in whatever words: "it may start", "the same for Docs". */
const LETS_GO = /(?:^| )(?:yes|yeah|yep|yup|ok|okay|sure|fine|agree\w*|approv\w*|accept\w*|allow\w*|let|may|can (?:go|start|do|begin|run|proceed|continue|have)|go|going|start|begin|proceed|continue|carry|ahead|green light|to do|do (?:it|that|so|the)|right|correct|same|too|as well|good to|(?:sounds|looks|all) good|ừ|vâng|dạ|được|đồng ý|duyệt|cứ|làm|chạy|tiếp|bắt đầu|chốt|vậy)(?= |$)/u
/** Of what they [said] the part that holds [words], from where that begins: "don't tell Docs to deploy", for "tell Docs to deploy". */
function clauseOf(said: string, words: string): string {
  const at = said.indexOf(words)
  return at < 0 ? said : `${said.slice(0, at).split(/[.,;:!?…]+\s*|\s(?:and|but|then|so|và|nhưng|mà|còn|rồi)\s/iu).at(-1)} ${words}`
}

/** What one answer may look up. Asked for the token limit, it searched 45 times in 44 s and never answered (2026-12-29). */
const MOST_LOOKS = 2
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
export type Delivered = { ok: true; sent: Sent[] } | { ok: false; why: string; over?: 'elsewhere' | 'changed'; unsaid?: true; /** The very agent that Chief had asked about is no longer there. */ isClosed?: true }
/** What they were told of [d], and said of it: an idea's order is held against this. */
export const toldOf = (d: Pick<Decision, 'spoken'>, turn: Pick<Turn, 'before' | 'earlier' | 'heard'>): string => [d.spoken, turn.before, turn.earlier, turn.heard].filter(Boolean).join(' ')

export interface Delivery {
  /** Warnings use the same judge as orders. */
  readonly lasts?: Lasts
  /** What their yes to a short question about this would not send yet: it cannot be taken back, or an idea's order says more than they heard. Chief
   *  asks for the whole of it at once then, and they are asked once and not twice. [option] of [decision], or [words] for [agents]. */
  whole(turn: Turn, what: { decision: string; option: number; to?: string } | { agents: string[]; words: string }): Promise<Second | undefined>
  /** What code understood them to choose of what they were just asked: the agent gets that option in full. */
  choose(turn: Turn, option: number): Promise<Delivered>
  /** They hand it to somebody: that is their answer, in their own words (hands.ts). */
  handOver(turn: Turn, decision: string): Promise<Delivered>
  /** An idea of Chief's own, and they give it to [agent]: that is their yes, and that one gets it. */
  entrust(turn: Turn, decision: string, agent: string): Promise<Delivered>
  /** One that Chief took for them goes another way: as [option], or as their own words. It is their answer from then on. */
  change(turn: Turn, decision: string, more: { option?: number; words?: string }): Promise<Delivered>
  /** They let go of what they were asked: its agent has one line that it is not needed. */
  letGo(turn: Turn, decision: string): Promise<Delivered>
  /** What the model says they chose, held to what they said. */
  decide(turn: Turn | undefined, input: { decision: string; option?: string | number; words: string; reason?: string; /** The model's own doubt that it heard them right. */ clear?: boolean }): Promise<Delivered>
  /** Asks now what [tell] asks of an order before it goes: whether it can be taken back, and what the agent has to know of the rest. They may still be speaking, so nothing goes by it. It
   *  counts once, for that very order in this turn; without an answer it is asked again. */
  ahead(turn: Turn | undefined, input: { agents: string[]; message: string; words: string }): void
  /** An order of theirs, to whom the model of the talk says: it holds the whole talk, and code has no opinion on whom they mean. */
  tell(turn: Turn | undefined, input: { agents: string[]; /** [agents] are ids, as code kept them: a name may be another's by now. */ isById?: true; message: string; words: string; /** Their own words for whom it is for. */ who?: string; /** Whom the model tells something in the same breath, by the names it has for them. */ beside?: string[]; /** The plan they just asked the agent to wait on. */ warning?: string; /** They said yes to how many get it. */ isSure?: true }): Promise<Delivered>
  /** The same words once more, to those they did not reach: they said yes to that. */
  again(turn: Turn, all: Again[]): Promise<Delivered>
  /** They take back what [agents] have already: that is their order, and these are told so in [words], Chief's own. */
  takeBack(turn: Turn, agents: string[], words: string): Promise<Delivered>
}
/** What was asked of an order before it goes. Undefined: nobody could say. */
interface Checks { /** What was asked. */ of: string; says: Promise<boolean | 'blind' | undefined>; shown: Promise<string | undefined> }
/** Words that did not reach an agent. */
export interface Again { agent: string; text: string; decision?: string }


const no = (why: string): Delivered => ({ ok: false, why })
/** What puts something to them where it would have gone. */
const ASKS: ReadonlySet<string | symbol> = new Set<keyof Turn>(['onUnread', 'onEither', 'onUnclear', 'onUnnamed', 'onAsked', 'onSecond', 'onBroke', 'onUnheard', 'onOther', 'onShaky', 'onEnding', 'onCrowd'])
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

/** So many orders of one breath are asked about ahead: each is two small questions to the model at once. */
const MOST_AHEAD = 4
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
export function answerText(d: Pick<Decision, 'spoken'> & { options?: string[]; how?: Decision['how'] }, first: string, heard: string, advice?: string): string {
  if (d.options?.includes(first) && /^(?:no|không)\s*[,:–-]\s*["“«]/iu.test(first) && !saysNot(heard) && !isYesOrNo(heard)) first = bareOption(first)
  const isAll = plain(first) === plain(heard), all = heard.trim()
  // In their own words it is all they said, to its last full stop.
  // A yes, or "until Friday", is to what Chief said it would do: whoever reads them has to know that. A yes to a no that was read back is not told of: it would read as the answer.
  return `${isAll && all.startsWith(first) && !d.options?.includes(first) ? all : first}\n\nThat is my answer to "${d.spoken}"${d.how === 'auto' ? ' It stands over what Chief gave you for me.' : ''}${advice ? ` Chief had added: "${advice}"` : ''}${isAll || (saysNot(first) && isBareYes(heard)) ? '' : ` What I said aloud to Chief: "${heard}"`}`
}

/** All they said for it, over two breaths. */
const aloudOf = (earlier: string | undefined, heard: string): string => (earlier ? `${earlier} … ${heard}` : heard)

/** Where every word was doubted (heard.ts `isAllDoubted`). */
const GARBLED = (heard: string): string => `Some words of "${heard}" may be missing. Nothing was sent. Ask them to say it once more.`
/** A question that asks for something to be done as well: "Can you delete it?", "Is it done, and if so, send it?". */
const HAS_DONE = / (?:please|(?:can|could|will|would) (?:you|it)|and|then|if|giúp|giùm|dùm|hãy|làm ơn|được không|nhé|nha|thì|nếu) /u
const SAYS_REST = /and the rest as you said it|và phần còn lại như vừa nói/u
/** Nothing but a yes. */
export const isBareYes = (words: string): boolean => (isYes(words) && isYesOrNo(words)) || agrees_(words)
/** They were asked that a moment ago, and said neither yes nor no. */
const AGAIN = 'they were asked just that, and this is what they said to it. Ask them in other words what is to go to which agent, or do what they said before that.'

/** "Until six", to "Open it tonight?": whether that is a yes nobody has said, and "not in Europe" is no "Keep it closed". To "until when?" it is the answer,
 *  and what an option says itself is that option. */
export const isOnlyLimit = (d: Decision, heard: string): boolean => !isIdea(d) && isLimitAlone(heard) && takesYes(questionsIn(d.spoken) || d.question) && !d.options.some((option) => shares(heard, option))
/** One of them is left out. */
const LIMIT_TO = /(?:^| )(?:not|no|never|except|but|without|trừ|không|đừng|chưa)(?= |$)/u
/** One of them, and not which: "Dollars for the second one.", "only the first one, dollars". "Go for it." is no such thing. */
const FOR_ONE = /(?:^| )(?:(?:only|just) (?:for |to |in |on )?(?:one|(?:the )?(?:first|second|third|last|other|former|latter|that|this) (?:one|agent))(?= |$)|(?:for |to |in |on )?one of (?:them|those|the two)(?= |$)|(?:for|in|on) (?:the )?(?:first|second|third|last|other|former|latter|that|this) (?:one|agent)(?= |$)|for (?:one|(?:the )?(?:first|second|third|last|other|former|latter)|him|her)(?= |$))|(?:^| )(?:cho |chỉ )(?:(?:cái|con|đứa|bên|thằng) (?:đầu|thứ|kia|này|đó|sau|cuối)(?: \p{L}+)?|một|nó)(?= |$)/u
const TO_ONE = /(?:^| )to (?:the )?(?:first|second|third|last|other|former|latter|that|this) (?:one|agent)$/u
export function openDelivery({ reader, decisions, devices, trace = untraced, lasts, needs, picks }: { reader: Reader; decisions: Decisions; devices: Devices; trace?: Trace; /** Asked where the words of it say nothing. Without it, the words alone tell. */ lasts?: Lasts; /** Asked where they said more than the order. Without it, the agent reads all of it. */ needs?: Needs; /** Asked whether one that they name to "Which one?" is the one they pick. Without it, it is. */ picks?: Picks }): Delivery {
  const send = async (turn: Turn, agent: string, text: string, { decision, about }: { decision?: string; about?: About } = {}): Promise<Sent> => {
    const who = handles(reader.agents()).get(agent) ?? 'an agent', since = Date.now()
    const step = trace({ kind: 'sent', title: `Sending to ${who}`, from: [turn.step], agent, ...(decision && { decision }), in: text })
    // Listen will read these words as the person's own; they are, but not typed.
    for (const words of [text, ...(about?.option ? [about.option] : [])]) decisions.sending(agent, words)
    const machine = reader.agent(agent)?.machine
    turn.goes = true
    turn.onSending?.()
    const go = (): ReturnType<Devices['send']> => devices.send({ agentId: agent, text, ...(machine && { machine }), ...(decision && { decision }), ...(about && { about }) }).catch(() => ({ ok: false }))
    const first = await go(), isTwice = !first.ok && first.again === true && !turn.isResend && !turn.signal.aborted, answer = isTwice ? await go() : first
    const sent: Sent = { agent, text, ...(isTwice && { isAgain: true as const }), ...(turn.second && { isRead: true as const }), ...(decision && { decision }), ok: answer.ok === true, ...(answer.ok && answer.held && { held: true }), ...(answer.ok && answer.asks && { asks: true as const }), ...(!answer.ok && answer.unknown && { unknown: true as const }), ...(answer.id && { id: answer.id }), ...(!answer.ok && answer.over && { over: answer.over }), ...(!answer.ok && answer.reason && { reason: answer.reason }) }
    turn.sent.push(sent)
    trace({
      id: step, ms: Date.now() - since, title: sent.asks ? `${who} asks something first, and gets it after that` : sent.held ? `${who} is busy, and gets it when its turn ends` : sent.ok ? `${who} took it` : `${who} did not take it`,
      code: [...(isTwice ? ['it surely did not arrive the first time: the same went once more, by itself'] : []), sent.ok && !sent.held ? 'the agent took it, so "sent" may be said and the light turns green' : sent.held ? 'it is held, so "sent" is not said yet' : `so "sent" is not said${sent.reason ? `: ${sent.reason}` : ''}`],
    })
    return sent
  }
  const quotedIn = ({ heard, earlier }: Turn, words: string): string | undefined => theirWords(heard, words) ?? (earlier ? theirWords(earlier, words) : undefined)
  /** Why nothing may be sent now, or the person's own words for it. */
  const theirs = (turn: Turn | undefined, words: string): { ok: true; turn: Turn; words: string } | { ok: false; why: string } => {
    if (!turn || turn.signal.aborted) return { ok: false, why: 'Nobody is talking to you now, so nothing was sent.' }
    if (turn.isGuess) return { ok: false, why: 'They have not finished speaking, so nothing was sent.' }
    if (takenBack(turn.heard, turn.table === undefined ? undefined : decisions.get(turn.table))) return { ok: false, why: `They took it back: "${turn.heard}". Nothing was sent.` }
    const quoted = quotedIn(turn, words)
    return quoted === undefined ? { ok: false, why: `They did not say that, so nothing was sent. words is a part of what they just said: "${turn.heard}"` } : { ok: true, turn, words: quoted }
  }
  /** They were told once in this turn that the order leaves out one whom the person speaks to as well. */
  const hadAlso = new WeakSet<Turn>()
  const ours = (): string[] => reader.agents().map((agent) => agent.name)
  const isForAnother = (turn: Turn, rest: string): boolean => whomTold(rest, reader.agents()).some((agent) => !turn.second?.agents.includes(agent))
  /** A yes, and in all they said nothing beside it that they were not read: the talk may have taken a part of their words for it. */
  const isPlainly = (turn: Turn): boolean => isBareYes(turn.heard) && (turn.whole === undefined
    || isYesAlone(turn.whole, turn.before ?? '', (rest) => isForAnother(turn, rest))
    || !!(turn.second && turn.isOffered && turn.earlier && hasAll(turn.before ?? '', turn.earlier) && repeatsLimit(turn.whole, turn.earlier)))
  /** Their yes is to a question with a limit of theirs in it, and [goes] has it not: they are asked again, with their own words for it. */
  const forgetsLimit = (turn: Turn, goes: string, d?: Decision, to: string[] = []): boolean => {
    if (turn.last === undefined || !isBareYes(turn.heard) || !forgets(turn.last, turn.before ?? '', goes, `${d ? `${d.question} ${d.options.join(' ')}` : ''} ${[...ours(), ...handles(reader.agents()).values()].join(' ')}`)) return false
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
    if (turn.isChiefs || !isBareYes(turn.heard) || !question.includes('?')) return true
    // What was read back is what goes, word for word: nothing of it is weighed again by the words of their yes.
    const { second } = turn
    if (second && goes.agents.every((agent) => second.agents.includes(agent)) && isSecond(turn, { key: keyOf(second.agents, d && picked !== null ? d.options[picked]! : goes.words, d?.id), agents: second.agents, words: goes.words })) return true
    // An idea that they changed was read back as it is now: "five seconds instead" stands in that as "within five seconds".
    const now = d && isIdea(d) && turn.earlier ? ideaWith(d.order ?? '', limitToIdea(turn.earlier, [''])) : undefined
    if (now && now.beside === undefined && now.order !== d!.order && hasAll(question, now.order)) return true
    const option = d && picked !== null ? d.options[picked]! : undefined
    if (option !== undefined && (picked === d!.no || isResting(option))) return true
    // "Wait, not blue.", and "Shall I tell Docs: white instead?" says all of it.
    if (isChange(goes.words) && !holdsLimit(turn.last ?? '')) return true
    // "Oh no, sorry." says nothing that would have to stand in it.
    if (turn.last !== undefined && !startles(turn.last) && leavesOut(turn.last, question, [...ours(), ...handles(reader.agents()).values()])) { turn.onAsked?.(undefined, d); return false }
    if (forgetsLimit(turn, d && option !== undefined && !isIdea(d) ? option : d ? `${goes.words} ${turn.earlier ?? ''}` : goes.words, d, goes.agents)) return false
    const asks = questionsIn(question) || question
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
    if (turn.last !== undefined && content(asks).every((word) => ASKS_WHOM.has(word) || content(`${turn.last} ${ours().join(' ')}`).includes(word))
      && (plain(turn.last) === plain(goes.words) || (stands(goes.words, turn.last, ours()) && goes.agents.every((id) => mentioned(reader.agents(), asks).some(({ agent }) => agent.id === id))))) return true
    // Of a long order the question says only how it begins, and that the rest is as they said it.
    if (SAYS_REST.test(question) ? saidIt(goes.words, turn.theirs ?? '') : stands(goes.words, question, ours())) return true
    turn.onAsked?.(goes)
    return false
  }
  const NOT_ASKED = 'Their yes was to a question that did not hold all that would go. Nothing was sent: they are asked.'
  const isSecond = (turn: Turn, it: Second): boolean => turn.second?.key === it.key && isPlainly(turn)
  /** What the model offers was read whole as it was made: that is enough for a mere question to an agent, that has nothing done. */
  const onlyAsks = (words: string): boolean => /^[^?]*\?$/u.test(words.trim()) && sentences(words).length === 1 && !HAS_DONE.test(` ${plain(words)} `) && lastingOf(words, ours()) === undefined
  /** "Bakery could call Mia." "Shall I tell Bakery: call Mia?" "Yes.": that is the whole of it already, in their own words, and a fresh yes. */
  const isReadBack = (turn: Turn, it: Second): boolean => !turn.currentFact && (!turn.isChiefs || onlyAsks(it.words)) && turn.isOffered === true && turn.earlier !== undefined && isPlainly(turn) && hasAll(turn.earlier, it.words) && hasAll(turn.before ?? '', it.words)
    && it.agents.every((agent) => hasAll(turn.before ?? '', reader.agent(agent)?.name ?? agent))
  /** A yes or a no with no name, where others are about, sends nothing: what cannot be taken back is read back whole, and else the name alone is asked for. */
  const unnamed = async (turn: Turn, it: Second, isListed: boolean, going?: Goes): Promise<Delivered> => {
    if (isListed) turn.onSecond?.(it)
    else { const why = going && await mayWait(turn, it, going); if (why) return no(why) }
    if (!turn.signal.aborted) turn.onUnnamed?.(it.agents, it.decision !== undefined && hasMore(it.words) ? { words: it.words, decision: it.decision } : undefined)
    return no('Others are about, and that yes or no named no agent. Nothing was sent: they are asked for it with the name.')
  }
  const askLimit = (turn: Turn, d: Decision): Delivered => {
    turn.onAsked?.({ agents: [d.agent], words: turn.heard, decision: d.id }, d)
    return no(`"${turn.heard}" is a limit, and they have not said yes to ${d.id}. Nothing was sent: it is read back to them.`)
  }
  /** Whether [it] waits for a second yes: this one is to something else, or is no plain yes. */
  const waits = (turn: Turn, it: Second): boolean => {
    if (isSecond(turn, it) || (lastingOf(it.words, ours()) !== undefined && isReadBack(turn, it))) return false
    turn.onSecond?.(it)
    return true
  }
  /** What the model said of the last order, asked again of just that one: it is not of two minds between Chief's question and their yes to it. */
  let judged: { of: string; says: boolean | 'blind' } | undefined
  const judge = async (going: Going, signal: AbortSignal, early?: Checks['says']): ReturnType<Lasts> => {
    // "Shall I go ahead?" is asked by many: what they wrote before it is what it is about.
    const of = JSON.stringify([going.d?.question, going.d?.spoken, going.chosen, going.wrote, going.isLeft, going.isNamed])
    if (judged?.of === of) return judged.says
    const says = await early ?? await lasts!(going, signal)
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
  /** An order as it is judged. What it left out of their words goes with it all the same, and is looked at. */
  const orderGoes = (message: string, aloud: string, isAll = false): Goes => {
    const known = new Set(content(`${message} ${ours().join(' ')} tell ask have let bảo nhờ kêu nói`))
    return [{ chosen: isAll || content(aloud).every((word) => known.has(word)) ? message : `${message} ("${aloud}")`, ...(lastingOf(message, ours()) !== undefined && { isNamed: true }) }]
  }
  /** Of all they said, what each who gets it reads. */
  const shownTo = async (order: { message: string; words: string; to: ChiefAgent[] }, [before, heard]: [string | undefined, string], asks: Needs | undefined, signal: AbortSignal): Promise<string> => {
    const names = handles(reader.agents()), shows = (heard: string): Promise<string> => shownOf({ heard, words: order.words, message: order.message, to: order.to.map(({ id }) => names.get(id) ?? 'that agent') }, asks, signal)
    return aloudOf(...await Promise.all([before && shows(before), shows(heard)]))
  }
  const orderKey = (to: ChiefAgent[], message: string, words: string, aloud: string): string => JSON.stringify([to.map(({ id }) => id).sort(), message, words, aloud])
  /** [chosen] of what is asked, with the message each of them asked it in; of an idea its order, and [limit] of theirs with it. */
  const goesOf = async (turn: Turn, d: Decision, chosen: string, { isLeft = false, isNamed = false }: { isLeft?: boolean; isNamed?: boolean } = {}, theirs = ''): Promise<Goes> => {
    if (isIdea(d)) {
      const limit = limitToIdea(theirs, ours()), order = d.order ?? d.question, its = ideaWith(order, limit)
      return [{ chosen: its ? [its.order, its.beside].filter(Boolean).join(' ') : `${order} ${theirs}`, ...(isNamed && { isNamed }) }]
    }
    return await Promise.all(sidesOf(turn, d).map(async ({ agent, message }) => {
      const last = (await reader.read(agent, { before: message + 1, limit: 1 })).at(-1), wrote = last?.n === message ? last.text : undefined
      return { agent, d, chosen, ...(wrote && { wrote }), ...(isLeft && { isLeft }), ...(isNamed && { isNamed }) }
    }))
  }
  const SECOND = 'That is no small thing, so it needs their yes to the whole of it. Nothing was sent: they are asked.'
  const once = (turn: Turn, key: string, run: () => Promise<Delivered>): Promise<Delivered> => {
    const before = turn.done.get(key)
    if (before) return before
    turn.underway = (turn.underway ?? 0) + 1
    const running = run().finally(() => { turn.underway!-- })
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
    const call = isOver ? none : to !== undefined || says === 'yes' || isToBack ? yes : says === 'no' || (says === undefined && isLeft) ? none : undefined, reason = why ? theirWords(turn.heard, why) : undefined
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
    // Their yes is to what they heard, and an order may hold a second job: that is said back, and goes at their next yes.
    // What they changed is held as it is now (withChange.ts): the old one was heard, and does not go.
    const its = ideaWith(d.order ?? '', limitToIdea(said, ['']))
    if (!its) return no(`"${said}" changes your idea, and it is not clear into what. Nothing was sent: ask for the whole of it.`)
    if (!same && unsaidOfIdea({ ...d, order: its.order }, toldOf(d, turn)) !== undefined) {
      turn.onUnheard?.(d, to)
      return { ok: false, unsaid: true, why: `"${d.order}" says more than they were told. Nothing was sent: that is said back to them first.` }
    }
    const all = to !== undefined && givesTo(said, reader.agents())?.isAll ? '' : said, whom = to ?? turn.put?.to ?? same?.[0]?.agent ?? d.agent
    const sent = await send(turn, whom, same?.find((one) => one.agent === whom)?.text ?? ideaText(d, all), { decision: d.id })
    const { text: _, decision: __, id: ___, ...kept } = sent
    decisions.called(d.id, { call, words: said, ...(reason && { reason }), sent: [kept] })
    turn.onSent?.(words)
    return { ok: true, sent: [sent] }
  }
  const saysNoTo = (d: Decision, turn: Turn, words: string): boolean => isNoToIt(words, `${d.question} ${d.spoken} ${turn.before ?? ''}`, d.options[leaving(d) ?? -1])
  const isNoLasting = (d: Decision): boolean => d.no !== undefined && lastingIn(d, d.no, ours()) !== undefined
  /** Whether that answer would have something done that cannot be taken back. A no does not, nor what is neither to an idea. */
  const isLasting = (turn: Turn, d: Decision, picked: number | null, first: string, to?: string): boolean => {
    if (isIdea(d)) return (to !== undefined || picked === (d.yes ?? 0) || (picked === null && !beginsNo(first))) && lastingOfIdea(d, ours()) !== undefined
    // The end of a whole project was read back to them already (ending.ts).
    if (picked === null && turn.isOffered && endingIn(first)) return false
    // "No, don't delete them." names what would be deleted, and is nothing but a no: read back, the next yes would have turned it round.
    if (picked === null && saysNoTo(d, turn, first)) return isNoLasting(d)
    // "No, on Monday" is a yes to it for another day, and "no, just page one" to a part of it.
    if (picked === null && beginsNo(first) && !saysWhen(afterYes(first)) && !/^(?:just|only|the|this|that one|chỉ)(?= )/u.test(plain(afterYes(first)))) return lastingOf(first, ours()) !== undefined
    return (lastingOf(picked === null ? first : '', ours()) ?? lastingIn(d, picked ?? d.yes, ours())) !== undefined
  }
  /** When they heard it: a yes to what was read back is to the question it was read back of, as they had heard that. */
  const heardAtOf = (turn: Turn, d: Decision): number | undefined => (turn.second?.key.startsWith(`${d.id}|`) ? turn.second.at : undefined) ?? (turn.table === d.id ? turn.tableAt : turn.putAt?.(d.id))
  /** "Yes, only for Docs." is for that one, though the question speaks of the docs too. "Yes, only the docs." may be what to shorten. */
  const isOnlyFor = (said: string, name: string): boolean => new RegExp(`(?:^| )(?:(?:for|cho)(?: only| just)? (?:the (?=${name} (?:one|agent)))?|(?:only|just|chỉ) (?:for |on |cho |the (?=${name} (?:one|agent)))?)${name}(?= |$)|(?:^| )${name} (?:one )?(?:only|alone|thôi)(?= |$)`, 'u').test(said)
  /** Whom of the agents that ask it together their words name: "Dollars for Docs." is no answer for Site. Undefined: nobody of them alone. A name
   *  that is in the question or its options is a part of the answer. */
  const namesOf = (turn: Turn, d: Decision): string[] | undefined => {
    if (!d.also?.length || isIdea(d)) return undefined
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
  const give = (turn: Turn, d: Decision, picked: number | null, { first, heard, words, why, same, isOver, to }: { first: string; heard: string; words: string; why?: string; /** What each was sent before, and did not get. */ same?: Again[]; /** It is not needed any more. */ isOver?: true; /** Whom they give an idea to. */ to?: string }): Promise<Delivered> => once(turn, `decide ${d.id}`, async () => {
    if (isAllDoubted(turn.heard, turn.unsure)) return no(GARBLED(turn.heard))
    // "Yes, but only for the team", where Chief had said that it would keep it closed: the agent would read it as the yes to its own question.
    const advice = same || isOver ? undefined : advisedTo(turn, d), its = advice ? { ...d, advice } : d, is = advice && !turn.put && !turn.isBack && !turn.question ? yesTo(its, heard) : undefined
    if (is === 'either') {
      turn.onEither?.(d)
      return no(`"${heard}" may be to ${d.id}, or to what you had said that you would do ("${advice!.said}"). Nothing was sent: they are asked which.`)
    }
    // "Yes, but only after lunch", "yes, tomorrow", to "I'd say Monday": all of it goes as they said it, with what it was to.
    if (is === 'advice') [picked, first] = [null, heard]
    if (!same && !isOver && !isAsked(turn, { agents: [d.agent], words: turn.isOffered && turn.earlier ? turn.earlier : first, decision: d.id }, d, picked)) return no(NOT_ASKED)
    // They may have heard half of it, or none. What they choose by its own words is as clear as ever.
    if (turn.broke && turn.table === d.id && !same && !turn.isOffered && to === undefined && !shares(turn.heard, `${d.question} ${d.spoken} ${d.options.join(' ')} ${d.topic ?? ''}`)) {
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
    if (picked !== null && !same && !isOver && to === undefined && !turn.second && !isPlain(turn, d, picked)) {
      const read = await turn.reading?.(d), is = read && mostly(read)
      if (typeof is === 'number' && is !== picked && isSame(read!, is)) {
        turn.onUnread?.(d, picked, read!)
        return no(`Read once more, "${heard}" says something else to ${d.id}: ${readingSaid(read!, d.options)}. Nothing was sent: they are asked.`)
      }
    }
    const isNamed = !same && !isOver && isLasting(turn, d, picked, first, to), isAgain = !same && !isOver && turn.second?.key.startsWith(`${d.id}|`) === true && isPlainly(turn), needsSecond = isNamed || isAgain
    // A no, a wait and an option that leaves it as it is change nothing that would have to be taken back.
    const isLeft = picked === null ? (beginsNo(first) && isResting(first)) || (saysNoTo(d, turn, first) && !isNoLasting(d)) : isResting(d.options[picked]!) || (picked === d.no && isYesOrNo(d.options[picked]!)), isIdeasNo = isIdea(d) && to === undefined && picked !== (d.yes ?? 0)
    const isUnnamed = turn.needsName === true && !same && !isIdeasNo && !(isIdea(d) && isOver)
    const isNothing = isLeft && isFree(d, picked === null ? first : d.options[picked]!)
    if (isUnnamed || needsSecond || (lasts && !same && !isOver && !isNothing && !isIdeasNo)) {
      const agents = isIdea(d) ? [to ?? turn.put?.to ?? (picked === null ? turn.second?.agents[0] : undefined) ?? d.agent] : sides.map(({ agent }) => agent), beside = afterYes(first), isYesAlone = picked === null && isYes(first.slice(0, first.length - beside.length)) && hasAll(`${d.question} ${d.spoken}`, beside)
      // "Yes, but only after lunch", to "I'd say Monday", is read back with Monday in it.
      const limit = is === 'advice' ? limitOf(heard) : undefined, limited = limit === undefined ? undefined : withLimit(d.options[advice!.option]!, limit)
      const what = limited ?? (picked === null ? (isYesAlone && d.yes !== undefined ? d.options[d.yes]! : first) : d.options[picked]!)
      const option = picked ?? (isYesAlone ? d.yes : undefined)
      // Read back with more in it than the option says, it is known by their words (talk/asksBack.ts askSecond): looked for by the option alone, each yes got the very same
      // question again (2026-12-30).
      const theirs = limited ?? (turn.isOffered && turn.earlier ? turn.earlier : heard), byWords = keyOf(agents, theirs, d.id)
      const it: Second = { key: turn.second?.key === byWords ? byWords : keyOf(agents, what, d.id), agents, words: theirs, decision: d.id, ...(option !== undefined && { option }), ...(to !== undefined && { to }) }
      const isSure = isAgain || (isNamed && (isLeft || !lasts || (isIdea(d) && unsaidOfIdea(d, toldOf(d, turn)) !== undefined))), going = await goesOf(turn, d, what, { isLeft, isNamed }, theirs)
      if (isUnnamed) return await unnamed(turn, it, isSure && !isLeft, lasts && !isOver && !isNothing ? going : undefined)
      if (isSure) { if (waits(turn, it)) return no(SECOND) }
      else { const why = await mayWait(turn, it, going); if (why) return no(why) }
    }
    // Two readers, or none: each wrong send rested on one.
    const goes = isOver ? 'over' : picked ?? 'own', read = same || isPlain(turn, d, picked) || (isOver && saysDoneBySelf(turn.heard)) ? undefined : await turn.reading?.(d)
    // "No, that's not needed." lets go of it, and is the no of the question as well: both leave it.
    const isLeftSo = isOver === true && leaving(d) !== undefined && read !== undefined && isSame(read, leaving(d)!)
    if (read && !isSame(read, goes) && !isLeftSo && !(to !== undefined && isGiven(read, d.yes ?? 0))) {
      turn.onUnread?.(d, goes, read, to)
      return no(`Read once more, "${heard}" says something else to ${d.id}: ${readingSaid(read, d.options)}. Nothing was sent: they are asked.`)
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
      isSending = turn.goes = true
      // A question on a screen is answered by one of its options, word for word. When they said more than that, all of it goes
      // into its free answer.
      const alone = picked !== null && first === d.options[picked] && (isYesOrNo(heard) || within(heard, `${first} ${d.spoken}`))
      // All of it, with what led up to it (lead.ts).
      const said = asSaid({ heard, whole: turn.whole })
      const isNamed = picked !== null && content(said).some((word) => content(d.options[picked!]!).includes(word))
      if (isIdea(d)) return await ideaGoes(turn, d, picked, { said, words, why, same, isOver, to: to ?? (needsSecond && picked === null ? turn.second?.agents[0] : undefined) })
      const sent = await Promise.all(sides.map(async (side) => {
        const { agent, message, saw } = side, question = await onScreen(d, side), isThere = alone && question?.options.some((one) => plain(one) === plain(first)) === true
        // Its own line may name what stood there as it came, which was another: then what it asked is told alone, and not found there.
        const screen = question ? { id: question.id, words: askedDigest(question.text, question.options) } : side === d && d.screen ? { words: d.shows ?? '' } : undefined
        const isOther = !question && await isAskedAnew(reader, reader.agent(agent), message)
        const about = { ...await aboutOf(reader, reader.agent(agent), { ...(saw && { saw }), ...(screen && { screen }), until: heardAt ?? turn.from }), ...(isOther && { isOther }), ...(isThere && { option: first }) }
        return send(turn, agent, same?.find((one) => one.agent === agent)?.text ?? answerText(d, first, picked === null ? heard : said, isNamed ? undefined : advice?.said ?? turn.offeredAt), { decision: d.id, about })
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
  })

  /** What its agent has written of it. */
  const near = async (d: Decision): Promise<string> => (await reader.read(d.agent, { before: d.message + 1, limit: 6 })).map((message) => message.text.slice(0, 2_000)).join(' ')

  const delivery: Omit<Delivery, 'again' | 'takeBack'> = {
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
      // What an idea holds beside what they heard is said with it, whatever the model takes it for.
      const isUnsaid = !isLeft && isIdea(d) && unsaidOfIdea(d, d.spoken) !== undefined
      const isWhole = isLeft ? false : isIdea(d) ? lastingOfIdea(d, ours()) !== undefined : lastingIn(d, option, ours()) !== undefined
      const { says, blind = undefined } = isUnsaid ? { says: true } : await needs(await goesOf(turn, d, chosen, { isLeft }), isWhole)
      if (says === false) return undefined
      const agents = isIdea(d) ? [to ?? turn.put?.to ?? d.agent] : sidesOf(turn, d).map(({ agent }) => agent)
      return { key: keyOf(agents, chosen, d.id), agents, words: tongueOf(chosen) === 'vi' ? 'Có' : 'Yes', decision: d.id, option, ...(to !== undefined && { to }), ...(blind && { blind }) }
    },
    async choose(turn, option) {
      const d = turn.table === undefined ? undefined : decisions.get(turn.table)
      if (turn.signal.aborted || !d || !isOpen(d) || d.options[option] === undefined) return no('It is not open any more. Nothing was sent.')
      if (!turn.isOffered && isOnlyLimit(d, turn.heard)) return askLimit(turn, d)
      return give(turn, d, option, { first: d.options[option], heard: turn.heard, words: turn.heard })
    },
    async handOver(turn, decision) {
      const d = decisions.get(decision)
      if (turn.signal.aborted || !d || !isOpen(d) || isUntold(d)) return no('It is not open any more. Nothing was sent.')
      return give(turn, d, null, { first: turn.heard, heard: turn.heard, words: turn.heard })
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
    async decide(turn, input) {
      const all_ = theirs(turn, input.words)
      if (!all_.ok) return all_
      const id = String(input.decision ?? '').trim()
      const before = all_.turn.done.get(`decide ${id}`)
      if (before) return before
      const d = decisions.get(id)
      if (!d) return no(`No decision is called "${id.slice(0, 20)}". Use an id from <waiting>, or tell for anything else.`)
      // An order for another agent in the same breath is no part of the answer: all below reads what is left without it.
      const heard_ = all_.turn.isOffered ? all_.turn.heard : theirPart(all_.turn.heard, reader.agents(), d.agent)
      if (!heard_) return no(`"${all_.turn.heard}" is an order for another agent, and no answer to ${d.id}. Its agent was sent nothing. Call tell with it.`)
      const said = heard_ === all_.turn.heard ? all_ : { ...all_, words: theirPart(all_.words, reader.agents(), d.agent) || heard_, turn: new Proxy(all_.turn, { get: (of, key): unknown => (key === 'heard' ? heard_ : Reflect.get(of, key)) }) }
      const { words } = said
      if (isAskedOf(said.turn, [d.agent, ...(d.also ?? []).map(({ agent }) => agent)])) return no(WAITS_FOR_THEM)
      if (!isOpen(d)) return no(d.how === 'typed' ? `${d.id} is closed: they answered it at the keyboard.` : `${d.id} is closed: ${d.how === 'said' ? 'they have already decided it' : 'its agent moved on without it'}. Use tell to say something else to the agent.`)
      const name = reader.agent(d.agent)?.name ?? ''
      if (isUntold(d)) return no(`They have not heard what ${d.id} is about: they were only asked whether they want to hear it, so nothing they say is its answer yet. Nothing was sent. Ask them again whether they want to hear it.`)
      if (doubts(words) || doubts(said.turn.heard) || (!said.turn.isOffered && beforeDoubt(said.turn.heard) !== undefined)) return no(`They are not sure yet: "${said.turn.heard}" is no answer. Nothing was sent. Tell them the one fact that matters most for it, or offer to put it off.`)
      if (!said.turn.isOffered && (asksWhy(said.turn.heard) || asksMore(said.turn.heard) || asksAFact(said.turn.heard) || asksWhyNot(said.turn.heard))) return no(`"${said.turn.heard}" is a question of theirs, and no answer to ${d.id}. Nothing was sent. Answer them.`)
      if (!said.turn.isOffered && saysThere(said.turn.heard)) return no(`"${said.turn.heard}" only says that they hear you, and is no answer to ${d.id}. Nothing was sent. Put the question to them again.`)
      if (!said.turn.isOffered && asksFirst(said.turn.heard, d, reader.agents())) return no(`They ask something first: "${said.turn.heard}". Nothing was sent. Answer that, and put the question to them again.`)
      if (!said.turn.isOffered && wantsTime(said.turn.heard, d)) return no(`They want time for ${d.id}: "${said.turn.heard}" is no answer for its agent. Nothing was sent. Put it off, and say that they may take their time.`)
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
      if (!asked && !isNamed) {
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
      const exact = typeof choice === 'object' && choice.sure ? choice.option : optionOf(d.options, words)
      const given = input.option
      // "Không, không dùng dữ liệu mẫu." is the no of the question, and goes as that where the second reader takes it for that too.
      const isItsNo = asked && !said.turn.isOffered && exact === undefined && !given && !limitsIt(words) && leaving(d) !== undefined && saysNot(words) && await said.turn.reading?.(d).then((read) => read !== undefined && isSame(read, leaving(d)!)) === true
      const picked = isItsNo ? leaving(d)! : exact ?? (given === undefined || given === null || given === '' ? null
        : optionOf(d.options, String(given)) ?? (/^\d$/.test(String(given)) && d.options[Number(given) - 1] !== undefined ? Number(given) - 1 : undefined))
      const back = 'In their language, say back the one they most likely mean as one short yes-or-no question.'
      // The model and the second reader take their words for the same: that is what they mean, and no rule of code about words doubts it. "Sure, sort them."
      // had been said back as "Sort the map pins by distance?".
      const isLimited = limitsIt(words), isAgreed = asked && !said.turn.isOffered && picked !== undefined && (picked !== null || readsAsWish(words) || isLimited) && !words.includes('?') && !doubts(words)
        ? await said.turn.reading?.(d).then((read) => read !== undefined && (isSame(read, picked ?? 'own') || (isLimited && [picked, 'own'].includes(mostly(read)) && isSame(read, 'own')))) ?? false : false
      if (!said.turn.isOffered && isOnlyLimit(d, said.turn.heard)) return askLimit(said.turn, d)
      if (asked && !said.turn.isOffered && namesOther(said.turn.heard, d, [...decisions.open(), ...answeredLately(decisions.all(), Date.now())], reader.agents())) {
        return no(`They name something else than ${d.id} in "${said.turn.heard}". Nothing was sent: ${said.turn.onOther?.(d) === false ? AGAIN : 'they are asked whether it is to that.'}`)
      }
      if (!said.turn.isOffered && exact === undefined && endsUnasked(said.turn.heard, d, mentioned(reader.agents(), said.turn.heard).map((one) => one.heard))) {
        return no(`"${said.turn.heard}" may end the whole project, and nobody had put that to them. Nothing was sent: ${said.turn.onEnding?.({ agent: d.agent, words: said.turn.heard, decision: d.id }) === false ? AGAIN : 'they are asked first.'}`)
      }
      if (!said.turn.isOffered && isShaky(said.turn.heard, said.turn.unsure)) {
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
      // What they said of a wish of others went as a yes, by the model, after 7 s (2026-12-29).
      if (asked && !said.turn.isOffered && exact === undefined && tellsOfOthers(said.turn.heard, typeof understood(d, 'yes') === 'object')) return no(`"${said.turn.heard}" tells how it is, or what others want, and not what they want themselves. Nothing was sent. Ask them, in one short question, whether they want that too.`)
      // A yes to what Chief would do, and something of theirs to that.
      if (asked && !said.turn.put && !said.turn.question && !said.turn.isBack && yesTo(heardAs, words) === 'advice') return give(said.turn, d, null, { first: words, heard: said.turn.heard, words, why: input.reason })
      // Their own words, and they say nothing of what was asked: they were for somebody else, or nobody can follow them.
      if (asked && picked === null && !isAgreed && !said.turn.isOffered && !isYesOrNo(words) && answersIt(said.turn.heard, d) === false && !shares(words, await near(d))) {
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
        if (other !== undefined ? !(isAgreed && other === picked) : !isAgreed && (reads === undefined || (reads === 'maybe' && input.clear === false))) {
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
        if (!isAgreed && !chooses(d, picked, words) && !isWhole) return no(`"${words}" does not choose anything, so nothing was sent. Answer what they said. If they did choose, ${back.charAt(0).toLowerCase()}${back.slice(1)}`)
      }
      // "Don't open it tonight" and "open it tomorrow" are no "Open it tonight", whatever the model took them for: then what they
      // said goes as it is, all of it.
      const theirs_ = asSpoken(clauses(said.turn.heard))
      const isTurned = picked !== null && exact === undefined && ((isAgreed && isLimited) || !agrees(d.options[picked], theirs_) || !saysAll(d.options[picked], theirs_, `${d.spoken} ${d.question} ${name}`, [], d.options.filter((_, index) => index !== picked)))
      if (picked !== null && !(isTurned && saysWhat(words)) && against(d.options[picked], words)) return no(`They said "${words}", which is not "${d.options[picked]}". Nothing was sent. If you are not sure what they want, ask.`)
      // An option may say more than they were told ("Yes, and drop the old tables"). Then their own words go, when they say it.
      const option = picked === null || isTurned ? undefined : d.options[picked]
      const heard = `${d.spoken} ${said.turn.before} ${said.turn.heard}`
      // "No" of "no, and tell Shelf to wait" is the option that leaves it, as it is where that is all they say (talk/byCode.ts).
      const isTold = option === undefined || within(option, heard) || (typeof choice === 'object' && choice.sure && isYesOrNo(words) && knowsOf(d, choice, heard))
      const all = { heard: said.turn.isOffered ? said.turn.earlier ?? said.turn.heard : said.turn.heard, words, why: input.reason }
      // What goes is what was read back: their own words, whatever option they come near to, but where that was the option alone.
      if (isWhole && (option === undefined || said.turn.second!.key !== keyOf(said.turn.second!.agents, option, d.id))) return give(said.turn, d, null, { first: words, ...all })
      // What cannot be taken back in it is named to them, though they had not heard of it: read back as they said it, "I'd love that", it would hide that.
      if (picked !== null && isAgreed && !isLimited && agrees(d.options[picked], theirs_) && lastingIn(d, picked, ours()) !== undefined) return give(said.turn, d, picked, { first: d.options[picked]!, ...all })
      if (isTold && option !== undefined) return give(said.turn, d, picked, { first: option, ...all })
      if ((!saysWhat(words) && !isWhole && !isAgreed) || (option !== undefined && await onScreen(d) !== undefined)) return no(`"${option ?? words}" is more than they were told, or tells the agent nothing. Nothing was sent. ${back}`)
      return give(said.turn, d, isTurned ? null : picked, { first: isTurned ? theirs_ : words, ...all })
    },
    ahead(turn, input) {
      if (!turn || turn.signal.aborted || turn.isOffered || turn.currentFact) return
      const found = input.agents.map((one) => findAgent(reader.agents(), one)), to = [...new Set(found.flatMap((one) => (one.ok ? one.agent : [])))], message = input.message.trim(), words = quotedIn(turn, input.words)
      if (found.some(({ ok }) => !ok) || !to.length || !message || words === undefined) return
      const aloud = aloudOf(turn.earlier, turn.heard), key = orderKey(to, message, words, aloud), before = (turn.checks ??= new Map())
      if (before.has(key) || before.size >= MOST_AHEAD) return
      let isLost = false
      const asks: Needs | undefined = needs && ((over, signal) => needs(over, signal).catch((error: unknown) => { isLost = true; throw error }))
      const going = orderGoes(message, aloud)
      before.set(key, {
        of: JSON.stringify(going), says: lasts ? lasts(going[0]!, turn.signal).catch(() => undefined) : Promise.resolve(undefined),
        shown: shownTo({ message, words, to }, [turn.earlier, turn.heard], asks, turn.signal).then((shown) => (isLost ? undefined : shown)),
      })
    },
    async tell(turn, input) {
      const said = theirs(turn, input.words)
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
      const isOffered = said.turn.isOffered === true
      const named = mentioned(reader.agents(), aloudOf(earlier, heard)).map((one) => one.heard)
      // To "Which one?" a name is the one that they pick, or one that they rule out: "Docs is busy" had sent it to Docs.
      const picked = picks && earlier && !input.isById && !isOffered && !input.isSure ? await pickedIn(reader.agents(), heard, before, (id) => picks({ order: earlier, asked: before, heard, name: names.get(id) ?? id }, said.turn.signal)) : undefined
      const theOther = picked?.out.length && picked.left.length === 1 ? picked.left[0] : undefined, goesTo = [...to, ...resting].map(({ id }) => id)
      if (picked?.out.length && goesTo.some((id) => picked.out.includes(id) || (id !== theOther && !picked.named.includes(id)))) {
        const say = (ids: string[], and: string): string => ids.map((id) => names.get(id) ?? id).join(and)
        return no(`They say that it is not for ${say(picked.out, ' or ')}. Nothing was sent. ${theOther !== undefined ? `Of those you asked about ${say([theOther], '')} is left: tell that one now.` : `Ask in one short question which of the others it is for${picked.left.length ? `: ${say(picked.left, ' or ')}` : ''}.`}`)
      }
      const just = (said.turn.talk ?? []).slice(-JUST)
      const isFor = input.isById || isOffered || input.isSure || (theOther !== undefined && goesTo.length === 1 && goesTo[0] === theOther) ? undefined : notWhom(reader.agents(), { heard, earlier, to: [...to, ...resting].map(({ id }) => id), isAll, who: input.who, before, heardPast: said.turn.talk?.map((one) => one.heard).join(' '), past: just.flatMap((one) => [one.heard, one.said]).join(' '), told: just.flatMap((one) => one.sent?.flatMap(({ agent, ok }) => (ok ? agent : [])) ?? []), also: said.turn.sent.flatMap((one) => (one.text && (one.ok || one.unknown) && plain(one.text.split('\n\n')[0]!) === plain(input.message) ? one.agent : [])), sent: said.turn.sent.flatMap((one) => (one.ok || one.unknown ? one.agent : [])) })
      // Of those that run not two are left: then it is which one, or that none of them runs.
      const border: typeof isFor = !isFor?.isMany || to.length > 1 ? isFor : to.length ? { named: [] } : undefined
      // Something for each of two, and only one gets its own: the model hears of the other, once.
      if (!input.isById && !isOffered && !input.isSure && !border && !hadAlso.has(said.turn)) {
        if (to.length < running.length && !isAll && running.length > 1 && !earlier && saysAllDo(reader.agents(), heard)) {
          hadAlso.add(said.turn)
          return no(`"${heard}" may give it to all of your agents, not to ${to.map(nameOf).join(' and ')} alone. Nothing was sent yet. Call tell once more, with "everyone". If they do mean only that one, call this one again as it was.`)
        }
        const told = [...to, ...resting, ...said.turn.sent.flatMap(({ agent }) => reader.agents().find(({ id }) => id === agent) ?? []), ...(input.beside ?? []).flatMap((one) => { const its = findAgent(reader.agents(), one); return its.ok ? its.agent : [] })].map(({ id }) => id)
        const also = alsoCalled(reader.agents(), heard, [...told, ...picked?.out ?? []]).map((id) => names.get(id) ?? id).join(' and ')
        if (also) {
          hadAlso.add(said.turn)
          return no(`They say something to ${also} as well. Nothing was sent yet. Call tell once for each of them now, all in one go, each with its own words. If there is nothing for ${also}, call this one again as it was.`)
        }
      }
      const whom = border ? `They named ${border.named.map((id) => names.get(id) ?? id).join(' and ')}, and it is for nobody else. ` : ''
      if (border && !border.named.length && !border.isMany) return no(`"${heard}" does not say that all of them should have it, nor which one. Nothing was sent. Ask which one they mean.`)
      // "But not before Monday" stood in the question and is not in the order: it is read back with that.
      if (!isOffered && !input.isSure && (!border || border.isMany) && forgetsLimit(said.turn, input.message, undefined, to.map((agent) => agent.id))) return no(NOT_ASKED)
      // A yes takes what code kept as Chief asked, and nothing else: what was just said aloud is no order by it, and neither is what the model makes of that.
      if (!input.isSure && !isOffered && !earlier && isBareYes(heard)) {
        return no(`"${heard}" is a yes, and nothing that you asked was kept as an offer of yours. Nothing was sent. Offer it with the mark, or ask in one short question what they want sent, and to whom.`)
      }
      // A yes alone is to that, or to what Chief had asked back about an order of theirs, and to nothing else.
      if (isBare(words) && !isOffered && !input.isSure && !(earlier && before.includes('?'))) return no(`"${words}" alone is no order. Nothing was sent. To the open question call decide, else ask what they want sent, and to whom.`)
      // They named one that does not run: they are told that, and no other gets it.
      if (!border) for (const agent of resting) {
        said.turn.sent.push({ agent: agent.id, ok: false, resting: true })
        trace({ kind: 'sent', title: `${nameOf(agent)} is not running`, from: [said.turn.step], agent: agent.id, code: ['nothing was sent to it, and they are told that'] })
      }
      if (!border && !to.length && resting.length) {
        said.turn.onSent?.(words)
        return { ok: true, sent: said.turn.sent.slice(-resting.length) }
      }
      if (!border && !to.length) return no('Say which agent. Nothing was sent.')
      if (to.length > MOST_OF_ALL) return no(`At most ${MOST_OF_ALL} agents at a time. Nothing was sent.`)
      // The order is as the model wrote it, and what they said stands beneath: the agent sees where the two are apart. Code changes no word of it, and lets none through
      // that nobody said in this talk ("...and delete the old releases"), nor one that turns theirs round. Then the model hears why, and may say it again.
      const message = input.message.trim(), lines = said.turn.talk ?? []
      const ids = to.map((agent) => agent.id), now = aloudOf(earlier, heard), saysWhom = mentioned(reader.agents(), heard).flatMap(({ agent, score }) => (score >= NAMED ? agent.id : []))
      if (isAskedOf(said.turn, ids)) return no(WAITS_FOR_THEM)
      const isElse = (isQuestion(heard) && !isOrder(heard)) || isNo(heard) || holdsBack(plain(heard)) || (beginsNo(said.turn.whole ?? heard) && !saysWhom.length), isSaidNow = isElse ? !unsaidIn(message, heard).length : !unsaidIn(message, now).length || shares(message, now)
      // "Tell the site one to wait until Friday." "Planner or painter?" "Not the painter.": with none of its words in what they say now, the order is one they gave before. That has to be
      // open still, as Chief has only asked back since and it went to nobody; or they name another now, who has not had it ("the same for Docs"). A model that was wrong had sent it
      // behind "Don't.", and a second time behind "That was quick." (2026-12-30).
      const gaveAt = isOffered || isElse || shares(message, now) ? -1 : lines.findLastIndex((one) => one.heard !== '' && !unsaidIn(message, one.heard).length && isSameWay(message, one.heard)), since = gaveAt < 0 ? [] : lines.slice(gaveAt)
      const wentTo = since.flatMap((one) => one.sent?.flatMap(({ agent, ok }) => (ok ? agent : [])) ?? []), isOpenYet = !isOrder(heard) && !wentTo.length && since.every((one) => /\?\s*$/u.test(one.said))
      const isForAnother = ids.every((id) => !wentTo.includes(id) && saysWhom.includes(id))
      const given = gaveAt >= 0 && (isOpenYet || isForAnother) ? lines[gaveAt]!.heard : undefined
      const aloud = aloudOf(earlier ?? given, heard), asked = said.turn.table ? decisions.get(said.turn.table) : undefined
      if (!isOffered) {
        const said_ = [...lines.flatMap((one) => [one.heard, one.said]), before, earlier, heard, ...(asked ? [asked.spoken, asked.question, ...asked.options, ...asked.facts] : []), ...to.flatMap((agent) => [agent.name, nameOf(agent)])].filter(Boolean).join(' ')
        const strange = unsaidIn(withoutGiving(message, aloud), said_)
        if (strange.length) return no(`${whom}${strange.slice(0, 6).map((word) => `"${word}"`).join(', ')}: nobody said that in this talk. Nothing was sent. Write the order again with what they said, and add nothing.`)
        // What Chief itself had just said is theirs once they take it up.
        if (!isSaidNow && given === undefined && (isElse || unsaidIn(message, before).length)) return no(`"${message}" is nothing that they say now: "${heard}". Nothing was sent. An order from before goes once they answer what you asked about it. Else answer what they say.`)
        if (!tellsMore(message, [...named, ...to.flatMap((agent) => [agent.name, nameOf(agent)]), input.who ?? ''])) return no(`"${message}" says no more than to whom. Nothing was sent. Write what they want it to do, or ask them that.`)
        if (message.length > 2_000) return no('At most 2,000 letters. Nothing was sent.')
        // A yes lets go whoever waits for one, so it is theirs, and to this: "They did a great job." had gone as "Yes, go ahead." (chiefWalk.e2e.ts, seed 2041), and what they
        // said yes to a moment before was another's.
        if ((isBare(message) && isYes(message)) || (isLedByAnswer(message) && !beginsNo(message) && !asksIfAny(message))) {
          if (!LETS_GO.test(plain(aloudOf(earlier ?? (given !== undefined && isOrder(given) ? given : undefined), heard)))) return no(`"${message}" says yes, and they did not: "${aloud}". Nothing was sent. Write what they said, or answer them.`)
          if (saysWhom.length && !saysNot(heard) && !ids.every((id) => saysWhom.includes(id))) return no(`"${message}" lets that agent go on, and they named ${saysWhom.map((id) => names.get(id) ?? id).join(' and ')}: "${heard}". Nothing was sent to it.`)
        }
        // "À không" before what they put in its place says no "not".
        const slip = slipOf(heard), straight = slip?.straight ?? heard
        if (slip && keepsSlip(message, slip)) return no(`${whom}They put themselves right: "${slip.now}" in place of "${slip.was}". Nothing was sent. Write the order with "${slip.now}", and without the other.`)
        // "Docs can't" says no to Docs, and not to the order.
        if (!given && !input.isSure && !(picked?.out.length && isSameWay(message, earlier!)) && !isSameWay(message, straight) && !isSameWay(message, slip ? straight : clauseOf(earlier ? aloud : heard, words))) {
          return no(`${whom}"${message}" turns round what they said: "${words}". Nothing was sent. Write it the way they said it, and copy into words only the part that is this order.`)
        }
      }
      // Nobody could say whether they pick that one or rule it out.
      if (picked && ids.some((id) => picked.unsure.includes(id))) {
        return no(`It may not be that one that they mean. Nothing was sent: ${said.turn.onShaky?.({ agents: ids, message, words: aloud }) === false ? AGAIN : 'they are asked first.'}`)
      }
      // Their words name an agent, and the order was to go to another: it is read back with the one they named.
      if (border && !border.isMany) {
        const only = border.named.length === 1 ? border.named[0] : undefined
        if (border.isBeside) {
          said.turn.onCrowd?.({ agents: ids, message, words: aloud })
          return no(`They named others beside. Nothing was sent: they are asked first whether all ${ids.length} should have it.`)
        }
        if (only === undefined) return no(`${whom}Nothing was sent. Tell whom they named, and no other.`)
        return no(`${whom}Nothing was sent: ${said.turn.onShaky?.({ agents: [only], message, words: aloud, isOfWhom: true }) === false ? AGAIN : 'they are asked first whether it is for that one.'}`)
      }
      // "Mực says the total is wrong" tells of Mực, and had gone to it as an order. It is asked first, however the model puts it.
      if (!input.isById && !isOffered && !input.isSure && said.turn.isOrdered && await said.turn.isOrdered() !== true) {
        const spoken = mentioned(reader.agents(), heard)
        if (spoken.length === 1 && ids.includes(spoken[0]!.agent.id) && tellsWhatSaid(heard, spoken[0]!.heard)) return no('They tell what that one said, and order nothing. Nothing was sent. Say one short sentence to that, or ask whether something should be done about it.')
        return no(`They may only be telling you that. Nothing was sent: ${said.turn.onShaky?.({ agents: ids, message, words: aloud, isNoOrder: true }) === false ? AGAIN : 'they are asked first.'}`)
      }
      // Said to many, or to what Chief had offered: those are asked again by code before this (byCode.ts).
      if ((input.isSure || isOffered) && isAllDoubted(heard, said.turn.unsure)) return no(GARBLED(heard))
      if (!isAsked(said.turn, { agents: ids, words: message })) return no(NOT_ASKED)
      const second: Second = { key: keyOf(ids, message), agents: ids, words: message }, isByWords = lastingOf(message, ours()) !== undefined
      const going = orderGoes(message, aloud, turn?.currentFact !== undefined || Boolean(input.warning))
      const key = orderKey(to, message, words, aloud), early = said.turn.checks?.get(key), asks = input.warning || turn?.currentFact ? undefined : needs
      if (early) said.turn.checks!.set(key, undefined)
      // It counts for the very same question alone, also where what a word of it names has changed since.
      const answered = early?.of === JSON.stringify(going) ? early.says : undefined
      if (said.turn.needsName) return await unnamed(said.turn, second, isByWords && !lasts, going)
      if (isByWords) { if (!lasts && waits(said.turn, second)) return no(SECOND); const why = await mayWait(said.turn, second, going, answered); if (why) return no(why) }
      if (!input.isSure && !isOffered && (isShaky(heard, said.turn.unsure) || said.turn.isEarlierDoubted || (given !== undefined && lines[gaveAt]!.isDoubted))) {
        return no(`One of these words may have been heard wrong: "${aloud}". Nothing was sent: ${said.turn.onShaky?.({ agents: ids, message, words: aloud }) === false ? AGAIN : 'they are asked first.'}`)
      }
      const isEnding = !input.isSure && !isOffered && endsUnasked(withoutAll(message), undefined, named)
      if (isEnding && to.length === 1) {
        return no(`"${message}" ends a whole project. Nothing was sent: ${said.turn.onEnding?.({ agent: to[0]!.id, words: message }) === false ? AGAIN : 'they are asked first.'}`)
      }
      // "Them", with nobody just spoken of, had once reached eight agents (2026-12-29).
      if (isEnding || border?.isMany) {
        said.turn.onCrowd?.({ agents: ids, message, words: aloud })
        return no(`That is for ${to.length} agents. Nothing was sent: they are asked first whether all of them should have it.`)
      }
      const showing = (async () => await early?.shown ?? await shownTo({ message, words, to }, [earlier ?? given, heard], asks, said.turn.signal))()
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
      const textOf = (aloud: string): string => input.warning ? what : turn?.currentFact ? message : plain(message) === plain(aloud) ? aloud : earlier && plain(message) === plain(earlier) && isBare(heard) ? message : `${message}\n\nWhat I said aloud to Chief: "${aloud}"`
      // One order is known by all that they said, not by what of it is quoted: a second call for it may quote more or less.
      const text = textOf(shown), order = plain(textOf(aloud))
      // What goes to the same agent beside this one is waited for, and nothing is waited for between that and this one's own start: of two at the same moment, one is the second.
      const beside = (): Array<Promise<Delivered>> => [...said.turn.done].flatMap(([key, its]) => (!key.startsWith('tell ') || ids.some((id) => key.startsWith(`tell ${id} `)) ? [its] : []))
      for (let seen = 0; seen !== beside().length;) { seen = beside().length; await Promise.allSettled(beside()) }
      if (said.turn.signal.aborted) return no('They went on speaking, so nothing was sent.')
      const first = said.turn.corrects?.first.sent.filter((one) => (one.ok || one.unknown) && one.text) ?? []
      const wentAs = (agent: ChiefAgent): Sent | undefined => first.find((one) => one.agent === agent.id && bringsNothing(message, one.text!.split('\n\n')[0]!)) ?? said.turn.sent.find((one) => one.agent === agent.id && (one.ok || one.unknown) && one.text && isSameOrder(message, { went: one.text.split('\n\n')[0]!, words, heard: aloud, names: [agent.name, nameOf(agent)] }))
      const sent = await Promise.all(to.map(async (agent) => once(said.turn, `tell ${agent.id} ${order}`, async () => ({ ok: true, sent: [wentAs(agent) ?? await send(said.turn, agent.id, first.some((one) => one.agent === agent.id) ? meantSaid(forYou(text, message, agent, reader.agents()), tongueOf(message)) : forYou(text, message, agent, reader.agents()))] }))))
      said.turn.onSent?.(words)
      return { ok: true, sent: sent.flatMap((one) => (one.ok ? one.sent : [])) }
    },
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
  const again: Delivery['again'] = async (turn, all) => {
    if (turn.needsName) return await unnamed(turn, { key: '', agents: [...new Set(all.map(({ agent }) => agent))], words: '' }, false)
    const sent: Sent[] = []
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
  /** Marks a turn whose way out was refused, and ends that after a few times. */
  const marked = async (turn: Turn | undefined, answer: () => Promise<Delivered>): Promise<Delivered> => {
    if (turn && isRefusedOut(turn)) return no('Refused too often. Nothing was sent, and nothing will be now: call no tool. Ask them one short question.')
    const given = await answer()
    if (!given.ok && turn) { turn.isRefused = true; turn.refusals = (turn.refusals ?? 0) + 1 }
    return given
  }
  return { lasts, again, takeBack, ahead: delivery.ahead, whole: delivery.whole, choose: delivery.choose, handOver: delivery.handOver, entrust: delivery.entrust, letGo: delivery.letGo, change: delivery.change, decide: (turn, input) => marked(turn, () => delivery.decide(turn && heeding(turn), input)), tell: (turn, input) => marked(turn, () => delivery.tell(turn && heeding(turn), input)) }
}
