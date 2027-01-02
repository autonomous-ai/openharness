/**
 * What came of an order that went through Chief: once the agent has done it, one short sentence of news ("Shelf is done: the new
 * photo is up."), so that nobody goes from terminal to terminal to see.
 *
 * It follows from what is there already and is kept nowhere: the talk's lines have what was sent to whom, on every computer the
 * same, and the reader has what the agent did with it. When it is told, and that it is told once, is the talk's (opening.ts). A
 * failure and a question of the agent's own are decisions, never a report; what they typed themselves they are looking at.
 */
import { errorKind } from '../../lib/log.js'
import type { ChiefAgent, ChiefMessage, Decision, Log, Reader, Trace } from '../types.js'
import type { Exchange } from './brief.js'
import { factHolds, invented, unsayable, unspeakable } from './check.js'
import { quoted, withoutOrders } from './describe.js'
import { content, isBare, plain, shares, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { handles } from './names.js'
import { givesKey, isJustDone, isOdd, mayHold, ordersKey, wantsKey, wordsAsked } from './notAloud.js'
import type { Opens } from './opens.js'
import { countSaid } from './picking.js'
import { prompt } from './prompts.js'
import { jsonIn, LookFailed, type Reason } from './reason.js'
import { notPlain, sayable, sentences, withoutHoles } from './speech.js'
import { untraced } from './steps.js'
import { asks, isQuiet } from './still.js'

/** After an agent's turn: whether it goes on by itself, and whether a command of its own still runs, is known by then. */
const SETTLE_MS = 5_000
/** While something of it still runs it is looked at again this often. A server that is left on never ends: past the last of
 *  these its turn's end is the end. */
const LOOK_MS = 60_000
const RUNS_MS = 10 * 60_000
/** News of a day at most: it is told in the morning, and not next week. */
const LATELY_MS = 24 * 60 * 60_000
/** With no sentence of the model's by then, the agent's own is said. */
const SENTENCE_MS = 20_000
/** So often the model is asked for it, where the agent's own words cannot be said either. */
const TRIES = 3
/** What it may think and write for one sentence. It is what they asked for: it is asked at once, also while they talk. */
/** Whether what an agent gave back lets nobody in, so that it may be said aloud (opens.ts). */
export type OpensNothing = (asked: Opens, signal: AbortSignal) => Promise<boolean>
export const REPORT = { thinking: 1_024, maxTokens: 1_500, timeoutMs: SENTENCE_MS, theirs: true } as const
/** Words that quote nothing of theirs ("yes", an option on its screen) are found by when they came. The clocks of two
 *  computers may differ by a little, and an agent can take a minute to take them. */
const NEAR_MS = { before: 30_000, after: 3 * 60_000 }
/** What was asked for them is owed for so long: an answer after that is news like any. */
const OWED_MS = 60 * 60_000
/** The last of what an agent writes in one turn is its answer. */
const ANSWER_MS = 500
const SAID_LETTERS = 110
/** A sentence of the agent's own may be a little longer: it is said as it stands. */
const OWN_LETTERS = 130
const WORDS_LETTERS = 6_000
/** A name, a line or a joke that they asked for is said whole, where its agent's name still has room before it. */
const ASKED_LETTERS = 180
const MESSAGES = 6

/** A line of the talk, as far as this follows from it. */
export type Line = Pick<Exchange, 't' | 'heard' | 'sent' | 'landed'>

/** How it ended, and what came of it, as it stands after that. Whether something is done only the model says: code knows that a turn
 *  is over, and has the agent's own sentence for it, `says`, which is true whatever stands there. It once said "is done" to "I did
 *  not touch the photo" (chief-review). */
export interface News {
  how: 'done' | 'part' | 'cannot' | 'says'
  what: string
  /** They asked for words. `whole`: these are they, as the agent wrote them. `heart`: what they are about, and there is more of them. `written`: so too, and something at their end may
   *  be the agent's word that not all is done: that the text is there is all that is said. */
  words?: 'whole' | 'heart' | 'written'
  /** A password, a key or a code is in it, or may be (notAloud.ts): only that it is there is said, and [what] is empty. */
  isKept?: true | /** An order to change one, and that is done: no more stands there to read. */ 'done'
}
export const HOW: Record<News['how'], Record<Tongue, string>> = {
  done: { en: 'is done', vi: 'xong rồi' }, part: { en: 'is partly done', vi: 'xong một phần' }, cannot: { en: 'could not do it', vi: 'không làm được' },
  says: { en: 'says', vi: 'báo' },
}

/** Of an agent whose name says nothing to them: the thing alone. */
const NAMELESS: Record<News['how'], Record<Tongue, string>> = {
  done: { en: 'Done: ', vi: 'Xong rồi: ' }, part: { en: 'Partly done: ', vi: 'Xong một phần: ' }, cannot: { en: 'It could not be done: ', vi: 'Không làm được: ' }, says: { en: '', vi: '' },
}
/** Of a long text that is there, where code cannot tell whether that was all of the order. */
const WRITTEN: Record<Tongue, string> = { en: 'has written it', vi: 'viết xong rồi' }, NAMELESS_WRITTEN: Record<Tongue, string> = { en: 'It is written: ', vi: 'Viết xong rồi: ' }

export interface Report {
  /** The same on every computer and after a restart: the line of the talk that tells it keeps this. */
  id: string
  agent: string
  /** What they had said to Chief. */
  order: string
  /** What came of it. */
  news: News
  /** The step its sentence was made in, for whoever watches. */
  step?: string
  /** When it was done, ISO. */
  since: string
}

export interface Reports {
  /** Each line of the talk, oldest first: those of before, this computer's own and those of another. */
  line(line: Line): void
  /** Those that are done, told or not, the first that was done first. */
  rows(): Report[]
  /** The order of theirs that this agent has ended, by the id that what comes of it has, or will have once its sentence is there. */
  ended(agent: string): string | undefined
  close(): void
}

/** Behind the heart of what is too long to be said. */
const MORE: Record<Tongue, string> = { en: 'More on its screen.', vi: 'Phần còn lại ở trên màn hình.' }

/** "Tell Lamp to change the wifi password." "Done." */
const doneSaid = (who: string | undefined, tongue: Tongue): string => (tongue === 'vi' ? (who === undefined ? 'Xong rồi.' : `${who} làm xong rồi.`) : who === undefined ? 'It is done.' : `${who} has done it.`)
/** Of what is never said aloud: that it is there, and where. */
export function keptSaid(how: News['how'], who: string | undefined, tongue: Tongue, isKept: News['isKept'] = true): string {
  if (isKept === 'done') return doneSaid(who, tongue)
  if (how === 'part' || how === 'cannot') return `${who === undefined ? NAMELESS[how][tongue].replace(/: $/, '') : `${who} ${HOW[how][tongue]}`}. ${MORE[tongue]}`
  return tongue === 'vi' ? (who === undefined ? 'Nó ở trên màn hình của agent đó.' : `Nó ở trên màn hình của ${who}.`) : `${who === undefined ? 'It is ready' : `${who} has it ready`}, on its screen.`
}

/** It says itself that more is to come. That it waits for them is no such thing. */
const WAITS = /\b(?:(?:is|are|still|now) running(?: in the background)?|in the background|in progress|kicked off|(?:I|we)(?:['’]ll| will) (?:report|update|let you know|check|continue|follow up|come back|keep|wait|be back)|waiting (?:for|on)(?! you)|still (?:building|testing|uploading|going)|(?:once|when|after|until) (?:it|they|that|this|the [\w ]{2,30}) (?:is|are|has|have|finish(?:es)?|completes?|ends?|comes?)\b[^.]{0,40}(?:I|we)(?:['’]ll| will)?)\b|(?:đang chạy|đang (?:đợi|chờ)(?! (?:anh|chị|bạn|em)(?!\p{L}))|còn chạy|sẽ báo|xong sẽ|chờ kết quả)/iu
/** Or that something was left undone. */
const LEFT = /\b(?:could ?n['’]?o?t|can ?n['’]?o?t|unable to|did ?n['’]?o?t (?:manage|work|finish|get|find|reach|fit|include)|not (?:yet )?(?:done|finished|able|possible|included|covered)|still (?:missing|open|broken|fails?|failing)|only part(?:ly|ially)?|partially|partly|left out|no way to)\b|(?:chưa (?:được|xong|làm)|không (?:được|thể|làm được)|còn thiếu|mới xong một phần)/iu
/** What asks nothing: "let me know if you would like it bigger". */
const COURTESY = /(?<![^.!?\n])[^.!?\n]*\b(?:let me know if|happy to|feel free|if you(?:['’]d| would)? (?:like|want|prefer|need)|just say (?:so|the word)|nếu (?:cần|muốn)|cứ (?:nói|bảo))\b[^.!?\n]*[.!]?(?=\s|$)/giu
/** Beside those that check.ts knows: files that people hear of too, and that say nothing aloud. */
const FILE = /\b[\w-]+\.(?:jpe?g|png|webp|gif|svg|pdf|csv|xlsx?|docx?|pptx?|html?|css|mp[34]|mov|zip|txt|log|sql|xml|env)\b/i
const unsaid = (text: string, order: string): string | undefined => unspeakable(`${text}?`) ?? (FILE.test(text) ? 'it holds the name of a file' : notPlain(text, order))
/** All they wanted was that it stops or waits: "it has stopped" is no news. "Stop showing the old prices" is work. */
export const HALTS = /^(?:please )?(?:(?:stop|wait|pause|hold(?: on| off)?)(?: (?:it|everything|that|this|there|working|now|please|for (?:now|today|me|a (?:bit|while|moment|minute))|the \p{L}+|(?:until|till) .+))*|(?:tạm )?(?:dừng|ngưng|chờ|đợi|nghỉ)(?: (?:lại|đi|hết|làm|nhé|(?:cho )?(?:tới|đến) .+))*)$/u
/** It has only understood, and done nothing yet. */
const HEARD = /^(?:got it|understood|noted|ok(?:ay)?|sure|will do|on it|right|đã hiểu|rõ rồi|vâng|dạ)\b/iu
const HEARD_LETTERS = 160
/** Words that say only that it is done. */
const DONE = new Set('done finished finish complete completed ready everything asked order task work all set now has been is are it that what you for wanted requested successfully xong rồi hoàn thành việc hết đã làm'.split(' '))
export const NOT = /\b(?:not|no|but|except|still|only|without|\w+n['’]t)\b|(?:chưa|không|nhưng|trừ|còn)/iu
/** "What did Docs come up with?", and no more: of one thing, of a day or of somebody else they ask more than that. */
const CAME = /^(?:(?:and|so|ok|okay|chief|well|then|hey|thế|vậy) )*(?:what (?:(?:did|does|has|have) @ (?:come up with|say|said|find|found|find out|found out|write|written|answer|answered|got|report|reported|think of|decide|decided)|(?:was|is|s) @(?: s)? answer)(?: (?:then|so far|again|now|in the end|for (?:me|us)))*|@ (?:(?:đã|vừa) )?(?:nói|báo|tìm (?:được|ra|thấy)|viết|trả lời|nghĩ ra|làm ra)(?: (?:được|ra|là))* (?:gì|sao|thế nào)(?: (?:rồi|vậy|thế|đấy|đó))*)$/u
/** Or it is still at it, and there is nothing yet. */
const NOT_YET = /\b(?:nothing|none|yet|waiting|working|(?:is|are|'s) (?:still |now |just )*\w+ing)\b|(?:đang|vẫn)(?= )/iu
/** They ask what came of it, by the [name] they gave its agent, and [text] tells them: not that it is not known, or not there yet. */
export const isCame = (heard: string, name: string, text: string): boolean => CAME.test(plain(heard).replace(plain(name), '@')) && !NOT_YET.test(text) && !NOT.test(text.replace(/\bno (?:more|less|fewer)\b/giu, ''))

const ENDED: Partial<Record<string, News['how']>> = { yes: 'done', part: 'part', cannot: 'cannot' }
const inside = (text: string): string => text.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())

/** Marks and little pictures, which nobody hears. */
const SILENT = /(?:[*`#>|~\p{Extended_Pictographic}\u{FE0F}\u{200D}]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}]))+/gu
/** [words] as they are heard: without the marks around them, the lines of a verse with a rest between them. */
const aloud = (words: string): string => words.replace(SILENT, '').replace(/(?<![\p{P}\s])\s*\n\s*/gu, ', ').replace(/\s+/g, ' ').trim().replace(/^["“”]+|["“”]+$/gu, '').replace(/^['‘](.*)['’]$/u, '$1')
/** One of several. "Hay" is "nice" too, but right beside the words. */
const EITHER = /(?<![\p{L}\p{N}])(?:or|nor|hoặc)(?![\p{L}\p{N}])|(?:^|\s)hay\s*¦|¦[\s,]*hay\s/iu, ROW = /^[^\S\n]*(?:\d+[.)]|[-*•])\s/gmu
/** [words], which they asked for, as they can be said, and what the agent wrote beside them. Undefined where its own sentence around them is no giving of them ("Early Heron or Low Tide", "not
 *  Early Heron", "Early Heron?"), where they are one row of several and not [isRow], and where nobody could listen to them or something of them would not be heard. */
function wholeWords(words: string, its: string, isRow = false): { said: string; rest: string } | undefined {
  const bare = (text: string): string => text.replaceAll(/[‘’]/gu, "'").replaceAll('|', ' ').replace(SILENT, '').replace(/["“”]+/gu, ''), said = aloud(words)
  const all = bare(its), one = bare(words).trim().replace(/(?:\.|…)+$/u, ''), isEnded = /[!?]$/u.test(one)
  const found = one && new RegExp(`(?<![\\p{L}\\p{N}])${one.split(/\s+/u).map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join('\\s+')}${isEnded ? '' : "(?![\\p{L}\\p{N}]|-\\p{L}|'\\p{L}|[^\\S\\n]+\\p{Lu})"}`, 'u').exec(all)
  if (!found || said.length > ASKED_LETTERS || sayable(said, Infinity) !== said || withoutHoles(said) !== said || unsayable(said) || FILE.test(said)) return undefined
  const end = found.index + found[0].length, ahead = all.slice(0, found.index), before = ahead.slice(Math.max(...[...'.!?…:\n'].map((mark) => ahead.lastIndexOf(mark))) + 1), behind = isEnded ? '' : /^[^.!?…:\n]*[?]?/u.exec(all.slice(end))![0], rest = `${ahead} ${all.slice(end)}`, rows = [...its.matchAll(ROW)].map(({ index, 0: mark }) => bare(its.slice(index + mark.length)).trimStart())
  const around = `${before}¦${behind}`
  return NOT.test(around) || LEFT.test(around) || EITHER.test(around) || around.includes('?') || (!isRow && rows.length > 1 && rows.some((row) => row.startsWith(found[0]))) ? undefined : { said, rest }
}
const piecesOf = (words: string): string[] => words.split(/\n|[,;]| (?:and|và) /u).map((one) => one.trim()).filter(Boolean)
/** As wholeWords, of several that the agent wrote apart, each in a row of its own. */
function eachOf(words: string, its: string): { said: string; rest: string } | undefined {
  const said = aloud(words), pieces = piecesOf(words)
  let rest = its
  for (const one of pieces) {
    const found = wholeWords(one, rest, true)
    if (!found) return undefined
    rest = found.rest
  }
  return pieces.length > 1 && said.length <= ASKED_LETTERS ? { said, rest } : undefined
}
/** [news] of a part of what they asked for, with the names or lines that are there before it, where it leaves them out: "one title is ready, but the second is not" tells them nothing of the one. */
function withThose(news: string, words: string, its: string): string {
  const those = (wholeWords(words, its, true) ?? eachOf(words, its))?.said.replace(/[.\s]+$/, '')
  if (!those || those.length + news.length > ASKED_LETTERS || piecesOf(words).every((one) => ` ${plain(news)} `.includes(` ${plain(one)} `))) return news
  return `${those}${/[!?…]$/u.test(those) ? '' : '.'} ${news.replace(/^./u, (first) => first.toUpperCase())}`
}
const linesOf = (text: string): string[] => text.split('\n').filter((line) => line.trim())
/** Whether a line is an agent's word that its own work is not through, as it begins with that: "Not sent: could not reach the server", "I could not send it". "The van cannot come" is a letter's. */
const OPENS = /(?:^|[:;–—]\s*)(?:(?:I|em|tôi)\s+)?$/iu
const isOwnLeft = (line: string): boolean => [LEFT, WAITS].some((of) => { const found = of.exec(line); return !!found && !/^we /iu.test(found[0]) && OPENS.test(line.slice(0, found.index)) })
/** Whether a long text has such a line first or at its end. Not at the end where it is signed: that is the letter's to the last. */
const isLeft = (text: string): boolean => { const all = linesOf(text); return [all[0] ?? '', ...(/[.!?…]["”’)*_]*\s*$/u.test(text) ? all.slice(-2) : [])].some(isOwnLeft) }
/** Whether an agent's answer ends there, with nothing that it asks or still does: a question before that is of a text that they asked for, or a decision's (isAsking). */
const isEnd = (words: string, after: string): boolean => { const last = linesOf(words).at(-1) ?? ''; return !asks(last.replace(COURTESY, ' ')) && !WAITS.test(last) && !after.includes('?') && !WAITS.test(after) }

/** What the model wrote, or why that is not said. [words]: the agent's own since the order. */
export function readReport(written: string, { order, words, after = '', all: every = `${words}\n${after}`, only, tongue }: { order: string; words: string; /** What it wrote behind them as its own app sent it on. */ after?: string; /** With what it wrote before them. */ all?: string; /** Why nothing but words that they asked for may be told of it. */ only?: string; tongue: Tongue }): News | { not: 'not done' | 'nothing' | 'unreadable'; why: string } | { not: 'unsayable'; why: string; is: News['how'] } {
  const found = jsonIn(written)
  if (!found) return { not: 'unreadable', why: 'what it wrote is not in the form it was asked for' }
  if (found.done === 'no') return { not: 'not done', why: 'by the agent\'s words it is not done' }
  if (found.done === 'nothing') return { not: 'nothing', why: 'none of the agent\'s words are of that' }
  const how = ENDED[String(found.done)]
  if (!how) return { not: 'unreadable', why: 'it did not say whether it is done' }
  const no = (why: string): { not: 'unsayable'; why: string; is: News['how'] } => ({ not: 'unsayable', why, is: how })
  const wanted = typeof found.words === 'string' ? found.words.replace(ROW, '').trim() : '', asked = how === 'done' ? wanted : '', whole = asked && asked !== 'long' ? wholeWords(asked, every) ?? (only ? undefined : eachOf(asked, every)) : undefined
  // What a joke says cannot be done is nothing that was left undone.
  if (whole && !LEFT.test(whole.rest)) return { how, what: whole.said, words: 'whole' }
  const isLong = (asked === 'long' || asked.length > ASKED_LETTERS) && words.length > ASKED_LETTERS && !after.includes('?')
  // What they ordered and what failed of it is told, whatever the letter asks that it did write.
  if (only && !isLong && (how === 'done' || !isEnd(words, after))) return no(only)
  const all = typeof found.said === 'string' ? found.said.replace(/\s+/g, ' ').trim() : '', heard = withoutHoles(all), own = heard.replace(/^[^:.!?]{0,60}?(?: is (?:partly )?done| could not do it| xong(?: rồi| một phần)?| không làm được):\s*/iu, '')
  const what = inside(sayable(own, SAID_LETTERS)).replace(/[.!\s]+$/, ''), source = `${every}\n${order}`
  if (all && !heard) return no('it would be heard with a hole where a value it cannot say stood')
  if (!what) return no('it gave no sentence')
  if (own.length > SAID_LETTERS || what.endsWith('…')) return no('too long to say in one breath')
  if (what.includes('?')) return no('it asks instead of telling')
  if (what.split(' ').every((word) => DONE.has(plain(word)))) return no('it says only that it is done')
  if (wrongTongue(what, tongue)) return no('it is in the other language')
  const bad = unsaid(own, order)
  if (bad) return no(bad)
  const number = invented(what, [source])
  if (number) return no(`it says ${number}, which is in none of the agent's words`)
  const name = (what.match(/(?<=\S\s)\p{Lu}[\p{L}\p{N}]+/gu) ?? []).find((one) => !plain(source).split(' ').includes(plain(one)))
  if (name) return no(`it names ${name}, which is in none of the agent's words`)
  // In another language than the agent's no program can hold them side by side.
  // What a letter is about is said in words of the model's own.
  if (!isLong && !wrongTongue(words, tongue) && !factHolds(what, { text: source, at: new Date(0).toISOString() })) return no('the agent has not said that')
  if (how === 'done' && !isLong && LEFT.test(`${words}\n${after}`) && !NOT.test(what)) return no('it hides that something was left undone')
  return { how, what: how === 'part' && wanted !== 'long' ? withThose(what, wanted, every) : what, ...(isLong && { words: isLeft(words) || LEFT.test(after) ? 'written' as const : 'heart' as const }) }
}

/** The first of the agent's words that is about what they asked for and that a person can listen to. */
export function ownReport({ order, words, tongue }: { order: string; words: string; tongue: Tongue }): News | undefined {
  if ((HEARD.test(words.trim()) && words.length <= HEARD_LETTERS) || givesKey(order ?? '', false, words) || mayHold(order ?? '', words)) return undefined
  const all = words.split(/\n+/).filter((line) => !/^\s*(?:#|\||```|[-*•]\s|\*\*[^*]+\*\*:?\s*$)/.test(line)).flatMap((line) => sentences(sayable(withoutHoles(line.replace(/ ?\([^()]*\)/g, '')), WORDS_LETTERS)))
  const first = all.find((one) => one.length <= OWN_LETTERS && content(one).length > 1 && shares(one, order) && !wrongTongue(one, tongue) && !unsaid(one, order) && !/[…,:]$/u.test(one))
  return first === undefined ? undefined : { how: 'says', what: first.replace(/[.!\s]+$/, '') }
}

/** An answer that is short enough is said as it stands, whole: "It has 40 pages." */
export function ownAnswer({ order, words, tongue }: { order: string; words: string; tongue: Tongue }): News | undefined {
  const all = words.trim()
  if (HEARD.test(all) || givesKey(order, false, all) || /[\n`|*#]/.test(all) || all.includes('?') || all.length > OWN_LETTERS || sentences(all).length > 2 || withoutHoles(all) !== all || sayable(all, OWN_LETTERS) !== all || wrongTongue(all, tongue) || unsaid(all, order)) return undefined
  return { how: 'says', what: all.replace(/[.!\s]+$/, '') }
}

/** Without the questions in what it was given, where it says them once more: "Shall I have Timer end that?" was Chief's, and they have said yes to it. */
const unquoted = (text: string, given: string): string => (given.match(/[^.!?\n"]+\?/g) ?? []).map((one) => one.trim()).filter((one) => one.includes(' ')).reduce((left, one) => left.split(one).join(''), text)

/** What an agent wrote of an order. */
export interface Wrote { words: string; /** What it wrote behind them as Harness sent it on. */ after: string; /** Why nothing but words that they asked for may be told of it: it asks them something, or more is to come. Code only guesses, and a joke may
 *  hold both. */ only?: string }
/** What stands behind an order, in which the last that its agent wrote is its answer. Not where Harness had sent it on, to ask whether its question needs them: "No question is waiting on you" stood behind a
 *  joke then, and the joke was told to nobody (2027-01-01). Any other note may have had it mend what it had left. */
export function answerIn(behind: ReadonlyArray<Pick<ChiefMessage, 'from' | 'text'>>, clean = (text: string): string => text): Wrote {
  const note = behind.findLastIndex(({ from, text }) => from === 'harness' && text.startsWith('Continuing: Harness: ')), its = (all: typeof behind): string[] => all.filter(({ from }) => from === 'agent').map(({ text }) => clean(text))
  const later = its(behind.slice(note + 1)), isSentOn = note > 0 && behind[note - 1]!.from === 'agent' && later.length > 0
  const words = isSentOn ? clean(behind[note - 1]!.text) : its(behind).at(-1) ?? '', after = isSentOn ? later.join('\n') : ''
  const only = asks(words.replace(COURTESY, ' ')) || after.replace(COURTESY, ' ').includes('?') ? 'it asks something too, and that is a decision\'s' : WAITS.test(words) || WAITS.test(after) ? 'more is to come of it' : undefined
  return { words, after, ...(only && { only }) }
}

/** An order, and what its agent wrote since, the newest last. [given]: the order as the agent got it. */
export interface Ended { who: string; heard: string; given: string; since: string[]; /** What of it is read: left out, the last of it. */ wrote?: Wrote; /** The order goes on from one of what is never said aloud (notAloud.ts). */ /** What they asked for, where that is words that somebody says (notAloud.ts). */ asksWords?: string; isOfKey?: boolean; tongue: Tongue; /** The other agents that the same words went to: each is judged by its own part. */ others?: string[] }
const KEPT = 'a password, a key or a code may be in it: only that it is there is said'
/** With no model to say how it went: the agent has answered, and not that it could not. */
const keptNews = (words: string): News | undefined => (words.trim() && !HEARD.test(words.trim()) && !LEFT.test(words) ? { how: 'says', what: '', isKept: true } : undefined)
/** Whether any of [words] to a question for words ([asked], notAloud.ts) has to stay on the screen: only the model can tell, and in doubt it does. */
const mayOpen = async (asked: string | undefined, words: readonly string[], opensNothing: OpensNothing | undefined, signal: AbortSignal): Promise<boolean> => {
  const odd = asked === undefined ? [] : [...new Set(words)].filter(isOdd)
  return (await Promise.all(odd.map((one) => opensNothing?.({ asked: asked!, words: one }, signal).catch(() => false) ?? false))).includes(false)
}
/** What came of it, by the model or in the agent's own words. [isLater]: neither has any, and the model may have some later. */
export async function writeReport({ who, heard, given, since, wrote, isOfKey = false, asksWords, tongue, others = [] }: Ended, { reason, opensNothing, signal, log, agent, trace = untraced, isAsked }: { reason?: Reason; /** Whether a few odd words may be said aloud. Left out, they stay on the screen. */ opensNothing?: OpensNothing; signal: AbortSignal; log: Log; agent?: string; trace?: Trace; /** They ask for it now, and what it wrote may be of something else (askedFor.ts). */ isAsked?: true }): Promise<{ news?: News; step?: string; isLater?: boolean; /** What it said where there is no sentence that can be said. */ not?: 'not done' | 'nothing' | News['how'] }> {
  const last = since.at(-1) ?? '', about: Parameters<typeof readReport>[1] = { order: /^I said yes to this idea of Chief's: "(.*)"$/u.exec(given.split('\n')[0]!)?.[1] ?? given.split('\n')[0], ...(wrote ?? { words: last }), ...(isAsked && { all: since.join('\n') }), tongue }, name = isAsked ? 'asked-for' : 'report'
  const text = [`They said to ${who}, through you: "${heard}"`, `It was given:\n${quoted(given.slice(0, 1_200))}`, ...(others.length ? [`It went to ${others.join(', ')} too, which ${others.length > 1 ? 'do their' : 'does its'} own part. Only what ${who} was given is judged here.`] : []), `It wrote since:\n\n${since.map((one) => quoted(one.slice(one === last ? -WORDS_LETTERS : -WORDS_LETTERS / MESSAGES))).join('\n\n')}`, `Write "said" in ${tongue === 'vi' ? 'Vietnamese' : 'English'}.`].join('\n\n')
  const isKept = [given.split('\n')[0]!, heard].some((order) => givesKey(order, isOfKey || ordersKey(heard), ...since, about.words, about.after ?? '')) || await mayOpen(asksWords, [...since, about.words], opensNothing, signal)
  if (!about.only && (isOfKey || ordersKey(heard) || ordersKey(given.split('\n')[0]!)) && isJustDone(about.words)) return { news: { how: 'done', what: '', isKept: 'done' } }
  const ownOf = (): News | undefined => (about.only ? undefined : isKept ? keptNews(about.words) : ownReport(about))
  if (!reason) return { news: ownOf() }
  const from = Date.now(), step = trace({ kind: 'check', title: `What came of it: ${heard}`, ...(agent && { agent }), prompt: name, in: text })
  /** Its end, for whoever watches. */
  const over = (news: News | undefined, code: string, run: { out: string; thought?: string; tokens?: number; failed?: string }): { news?: News; step?: string; isLater?: boolean } => {
    trace({ id: step, title: news ? `What came of it: ${reportSaid([{ agent: who, news }], new Map([[who, who]]), tongue)}` : `Nothing is told of it: ${heard}`, ms: Date.now() - from, code: [code], runs: [{ ms: Date.now() - from, ...run }] })
    return { news, step }
  }
  const slow = new AbortController(), late = setTimeout(() => slow.abort(), SENTENCE_MS)
  try {
    const written = await Promise.race([reason({ system: prompt(name), text, signal: AbortSignal.any([signal, slow.signal]) }), new Promise<never>((_, no) => { slow.signal.addEventListener('abort', () => no(new LookFailed('timeout')), { once: true }) })])
    const read = readReport(written.text, about)
    const run = { out: written.text, ...(written.thought && { thought: written.thought }), ...(written.tokens && { tokens: written.tokens }) }
    if ('how' in read) return isKept ? over({ how: read.how, what: '', isKept }, KEPT, run) : over(read, 'held to the agent\'s own words', run)
    log(`report: ${read.not}`)
    if (isKept && read.not === 'unsayable') return over({ how: read.is, what: '', isKept }, KEPT, run)
    if (read.not === 'not done' || read.not === 'nothing') return { ...over(undefined, read.why, run), not: read.not }
    if (isAsked) return { ...over(undefined, `${read.why}: its own words may be of something else, so none are said`, run), ...(read.not === 'unsayable' && { not: read.is }) }
    const own = ownOf()
    return { ...over(own, `${read.why}: ${own ? 'so the agent\'s own are said' : 'nor can the agent\'s own be said'}`, run), isLater: !own && !about.only }
  } catch (error) {
    const failed = error instanceof LookFailed ? error.kind : errorKind(error)
    if (!signal.aborted) log(`report: no sentence of the model's: ${failed}`)
    if (signal.aborted || isAsked) return over(undefined, 'the agent went on, so this is not told', { out: '', failed })
    const own = ownOf()
    return { ...over(own, `the model gave none (${failed}): ${own ? 'so the agent\'s own words are said' : 'nor can the agent\'s own words be said'}`, { out: '', failed }), isLater: !own }
  } finally { clearTimeout(late) }
}

/** What came of the newest of [rows], in words, and of how many more something came. [names]: those that a person can be told by. */
export function reportSaid(rows: ReadonlyArray<Pick<Report, 'agent' | 'news'>>, names: ReadonlyMap<string, string>, tongue: Tongue): string {
  const { agent, news: { how, what, words, isKept } } = rows.at(-1)!, end = `${words === 'whole' && /[.!?…]["”’)]?$/u.test(what) ? '' : '.'}${words === 'heart' || words === 'written' ? ` ${MORE[tongue]}` : ''}`, who = names.get(agent)
  const said = isKept ? keptSaid(how, who, tongue, isKept) : who === undefined ? `${words === 'written' ? NAMELESS_WRITTEN[tongue] : what ? NAMELESS[how][tongue] : NAMELESS[how][tongue].replace(/: $/u, '')}${how === 'says' ? what.replace(/^./u, (first) => first.toUpperCase()) : what}${end}` : `${who} ${words === 'written' ? WRITTEN[tongue] : HOW[how][tongue]}${what && `: ${what}`}${end}`
  return rows.length > 1 ? `${said} ${moreSaid(rows.length - 1, tongue)}` : said
}
const moreSaid = (n: number, tongue: Tongue): string => (tongue === 'vi' ? `Và ${countSaid(n, tongue)} việc nữa.` : `And ${countSaid(n, tongue)} more.`)
/** So many in one answer. */
export const MOST_SAID = 3
/** They ask for what came of [rows]: each in words, the oldest first, and of more than three how many are left. */
export const eachSaid = (rows: Parameters<typeof reportSaid>[0], names: ReadonlyMap<string, string>, tongue: Tongue): string =>
  [...rows.slice(0, MOST_SAID).map((row) => reportSaid([row], names, tongue)), ...(rows.length > MOST_SAID ? [moreSaid(rows.length - MOST_SAID, tongue)] : [])].join(' ')

/** Words of theirs that went to an agent. */
interface Order { id: string; t: number; heard: string; text?: string; held?: string; tongue: Tongue; /** The other agents that the same words went to. */ others: string[]; /** The question in it, where it is one. */ asks?: string }
/** A question of theirs that an agent was asked, until its answer is there. */
interface Owed { order: Order; agent: string; stop: AbortController; timer?: NodeJS.Timeout; row?: Report; tries: number; /** The last message of the agent that was looked at. */ n: number }

export function openReports({ reader, waits, reason, opensNothing, log, now = Date.now, trace, changed }: {
  reader: Reader
  /** The decisions that wait for them. */
  waits: () => Decision[]
  /** The model's sentence. Left out, each is in code's own words. */
  reason?: Reason
  opensNothing?: OpensNothing
  log: Log
  now?: () => number
  trace?: Trace
  /** There is one more. */
  changed: () => void
}): Reports {
  /** By agent, oldest first. */
  const orders = new Map<string, Order[]>()
  let tongue: Tongue = 'en'
  /** What is known of an agent's newest order. [n]: the last message it is looked at with. [isOver]: that look gave
   *  nothing. [isWaiting]: something of it still runs, and it is looked at again. */
  interface Known { stop: AbortController; timer?: NodeJS.Timeout; row?: Report; n: number; isOver?: true; isWaiting?: boolean; tries: number }
  const known = new Map<string, Known>()

  /** By the id of the question. */
  const owed = new Map<string, Owed>()
  const forget = (id: string): void => { const was = owed.get(id); owed.delete(id); was?.stop.abort(); clearTimeout(was?.timer) }

  const drop = (id: string): void => {
    const was = known.get(id)
    known.delete(id)
    was?.stop.abort()
    clearTimeout(was?.timer)
  }

  /** Which of theirs message [m] is, when it went through Chief: by its text, by what they said aloud, which it quotes, or, where
   *  it can quote nothing, as the first of theirs after that. [earlier]: what was written before it. */
  const orderIn = (id: string, m: ChiefMessage, earlier: ChiefMessage[]): Order | undefined => {
    const at = Date.parse(m.at), text = plain(m.text)
    return orders.get(id)?.findLast((one) => {
      if (one.text !== undefined) return plain(one.text) === text
      const heard = plain(one.heard), from = one.t - NEAR_MS.before
      if (at < from) return false
      return (heard.includes(' ') && text.includes(heard)) || (at <= one.t + NEAR_MS.after && !earlier.some((other) => other.from === 'person' && Date.parse(other.at) >= from))
    })
  }

  /** The agent, where its turn is over and the newest that was said to it are the person's own words. */
  const over = (id: string): ChiefAgent | undefined => {
    const agent = reader.agent(id)
    return agent && (agent.state === 'idle' || agent.state === 'stopped') && agent.person > 0 && agent.answered === agent.person && agent.last > agent.person ? agent : undefined
  }
  /** An agent that it started is still at it. */
  const helps = ({ name, machine }: ChiefAgent): boolean => reader.agents().some((one) => one.startedBy === name && one.machine === machine && one.state === 'working')

  /** The answer to a question is what its agent wrote behind it and before the next of theirs: a newer order takes nothing from it. */
  const lookFor = async (mine: Owed): Promise<void> => {
    const { order, agent, stop: { signal } } = mine
    const all = await reader.read(agent, { limit: MESSAGES * 8 }), at = all.findLastIndex((m) => m.from === 'person' && Date.parse(m.at) >= order.t - NEAR_MS.before && plain(m.text.split('\n')[0]!) === plain(order.asks!))
    if (signal.aborted || at < 0) return
    const behind = all.slice(at + 1), next = behind.findIndex(({ from }) => from === 'person'), its = next < 0 ? behind : behind.slice(0, next), since = its.filter(({ from }) => from === 'agent').slice(-MESSAGES), last = since.at(-1)
    if (!last || last.n === mine.n || (next < 0 && !over(agent))) return
    mine.n = last.n
    const wrote = answerIn(its, (text) => unquoted(withoutOrders(text), all[at]!.text))
    const isOfKey = wantsKey(all.slice(0, at + 1)), asksWords = wordsAsked(all.slice(0, at + 1)), isKept = givesKey(order.asks!, isOfKey || ordersKey(order.heard), wrote.words), opens = !isKept && await mayOpen(asksWords, [...since.map(({ text }) => withoutOrders(text)), wrote.words], opensNothing, signal), own: News | undefined = opens ? { how: 'says', what: '', isKept: true } : wrote.only ? undefined : isKept ? keptNews(wrote.words) : ownAnswer({ order: order.asks!, words: wrote.words, tongue: order.tongue })
    const { news, step, isLater } = own ? { news: own, step: undefined, isLater: false } : await writeReport({ who: handles(reader.agents()).get(agent) ?? 'It', heard: order.heard, given: all[at]!.text, since: since.map(({ text }) => withoutOrders(text)), wrote, isOfKey, tongue: order.tongue }, { reason, signal, log, agent, trace })
    if (signal.aborted) return
    if (!news) {
      if (isLater && ++mine.tries < TRIES) { mine.n = 0; mine.timer = setTimeout(() => { answered(mine) }, LOOK_MS) }
      return
    }
    // It was asked something, and says it: nothing was to be done.
    mine.row = { id: order.id, agent, order: order.heard, news: news.isKept ? news : { ...news, how: 'says' }, since: last.at, ...(step && { step }) }
    changed()
  }
  const answered = (mine: Owed): void => { void lookFor(mine).catch((error) => log(`report: an answer could not be looked at: ${errorKind(error)}`)) }
  /** [agent] wrote something: it may be what is owed. */
  const watchOwed = (agent: string): void => {
    for (const [id, mine] of [...owed]) {
      if (mine.agent !== agent || mine.row) continue
      if (now() - mine.order.t > OWED_MS) { forget(id); continue }
      clearTimeout(mine.timer)
      mine.timer = setTimeout(() => { answered(mine) }, ANSWER_MS)
    }
  }

  const look = async (id: string, mine: Known): Promise<void> => {
    const { signal } = mine.stop, again = (ms: number): void => { mine.isWaiting = !signal.aborted; if (mine.isWaiting) mine.timer = setTimeout(() => { mine.isWaiting = false; void run(id, mine) }, ms) }
    const agent = over(id)
    if (!agent) return
    const earlier = await reader.read(id, { before: agent.person + 1, limit: MESSAGES * 4 }), asked = earlier.pop()
    const order = asked && orderIn(id, asked, earlier)
    if (!order || owed.has(order.id) || HALTS.test(plain(asked.text.split('\n')[0]))) return
    const behind = (await reader.read(id, { before: agent.last + 1, limit: 4 * MESSAGES })).filter(({ n }) => n > agent.person), since = behind.filter(({ from }) => from === 'agent').slice(-MESSAGES), last = since.at(-1)
    if (signal.aborted || !last || now() - Date.parse(last.at) > LATELY_MS) return
    const wrote = answerIn(behind, (text) => unquoted(withoutOrders(text), asked.text))
    /** Its own question is a decision's. */
    const isAsking = (): boolean => waits().some((d) => d.agent === id && d.message > agent.person)
    if (isAsking()) return
    const isNew = now() - Date.parse(last.at) < RUNS_MS
    if (isNew && (helps(agent) || !await isQuiet(reader, agent))) return again(LOOK_MS)
    if (signal.aborted) return
    const given = asked.text.split('\n')[0]
    const names = handles(reader.agents()), { news, step, isLater } = await writeReport({ who: names.get(id) ?? 'It', others: order.others.flatMap((one) => names.get(one) ?? []), heard: order.heard, given: asked.text, since: since.map(({ text }) => withoutOrders(text)), wrote, isOfKey: wantsKey([...earlier, asked]), asksWords: wordsAsked([...earlier, asked]), tongue: order.tongue }, { reason, opensNothing, signal, log, agent: id, trace })
    if (signal.aborted || isAsking()) return
    if (!news) return isLater && ++mine.tries < TRIES ? again(LOOK_MS) : undefined
    // "Yes" is no order: what it stood for is.
    mine.row = { id: order.id, agent: id, order: isBare(order.heard) ? given : order.heard, news, since: last.at, ...(step && { step }) }
    changed()
  }

  const run = (id: string, mine: Known): Promise<void> => look(id, mine).then(() => { if (!mine.row && !mine.isWaiting) mine.isOver = true }, (error) => {
    log(`report: an agent could not be looked at: ${errorKind(error)}`)
    if (!mine.stop.signal.aborted) mine.timer = setTimeout(() => { void run(id, mine) }, LOOK_MS)
  })

  /** From now on what it says is looked at anew: once it is still for a moment. */
  const watch = (id: string): void => {
    const agent = over(id), had = known.get(id)
    if (!agent || !orders.has(id)) return drop(id)
    // Nothing was said since: a row that is there stands, and a look that is under way goes on.
    if (had && had.n === agent.last && !had.isOver) return
    drop(id)
    const mine: Known = { stop: new AbortController(), n: agent.last, tries: 0 }
    known.set(id, mine)
    mine.timer = setTimeout(() => { void run(id, mine) }, SETTLE_MS)
  }

  const unfollow = reader.follow(({ agent }) => {
    if (orders.has(agent.id)) watch(agent.id)
    if (owed.size) watchOwed(agent.id)
    // One that another had started is over: that one may be done with it.
    if (agent.startedBy) for (const [id, mine] of [...known]) { const starter = reader.agent(id); if (starter && mine.isWaiting && starter.name === agent.startedBy) { drop(id); watch(id) } }
  })

  return {
    line({ t, heard, sent, landed }) {
      const at = Date.parse(t)
      if (heard) tongue = tongueOf(heard, tongue)
      if (now() - at > LATELY_MS) return
      if (landed && !landed.ok) for (const [id, all] of orders) {
        for (const one of all) if (one.held === landed.id) forget(one.id)
        orders.set(id, all.filter(({ held }) => held !== landed.id))
      }
      const went = [...new Set((sent ?? []).flatMap(({ agent, ok }) => (ok ? [agent] : [])))]
      for (const { agent, ok, id: held, text, went: first, decision } of sent ?? []) {
        if (!ok) continue
        const isAsk = first?.trimEnd().endsWith('?') === true && decision === undefined
        orders.set(agent, [...(orders.get(agent) ?? []).filter((one) => now() - one.t <= LATELY_MS), { id: `${t} ${agent}`, t: at, heard, tongue, others: went.filter((one) => one !== agent), ...(text !== undefined && { text }), ...(held && { held }), ...(isAsk && { asks: first }) }])
        if (isAsk && now() - at <= OWED_MS) {
          const order = orders.get(agent)!.at(-1)!
          forget(order.id)
          owed.set(order.id, { order, agent, stop: new AbortController(), tries: 0, n: 0 })
          watchOwed(agent)
        }
        watch(agent)
      }
    },
    rows: () => [...[...owed.values()].flatMap(({ row }) => (row && now() - Date.parse(row.since) <= OWED_MS ? [row] : [])), ...[...known.entries()].flatMap(([id, { row, n }]) => (row && over(id)?.last === n ? [row] : []))].sort((a, b) => a.since.localeCompare(b.since)),
    ended(id) {
      const agent = over(id)
      const order = agent && orders.get(id)?.findLast(({ t }) => t - NEAR_MS.before <= Date.parse(agent.personAt))
      // That Chief spoke of its agent is no answer to what they had asked it.
      return order && !owed.has(order.id) ? order.id : undefined
    },
    close() {
      unfollow()
      for (const id of [...known.keys()]) drop(id)
      for (const id of [...owed.keys()]) forget(id)
    },
  }
}
