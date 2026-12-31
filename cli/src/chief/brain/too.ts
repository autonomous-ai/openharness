/**
 * One more agent that asks what the person has just answered. Nothing goes to it by itself: it is said as its own question, in
 * one breath, "Shop asks the same: green too?", and one yes settles it.
 */
import type { Decision } from '../types.js'
import { alike, unspeakable, words } from './check.js'
import { content, plain, tongueOf } from './heard.js'
import { stiff } from './sound.js'

/** So long an answer is fresh in their mind. */
export const LATELY_MS = 10 * 60_000
/** The same choice, whoever puts it. */
const SAME = 0.6

/** They answered it, to Chief or at a keyboard, within that time, with one of its options. */
export const wasAnswered = (d: Decision, now: number): boolean =>
  (d.how === 'said' || d.how === 'typed') && typeof d.call === 'number' && d.options[d.call] !== undefined && now - Date.parse(d.called ?? d.t) < LATELY_MS

const choice = (d: { question: string; options: string[] }): string => `${d.question} ${d.options.join(' ')}`
const YES = /^(?:yes|có|ừ)(?![\p{L}])[\s,:–-]*/iu, NO = /^(?:no|không)(?![\p{L}])[\s,:–-]*/iu

/** Which of [its] options is the one they chose for [d]: undefined when the two are not the same choice, or none is plainly it. */
export function sameOption(d: Decision, its: { question: string; options: string[] }): number | undefined {
  const chosen = d.options[d.call!]!
  // Two that have the same ways may ask of two things: "which color for the button", "which color for the box".
  if (alike(choice(d), choice(its)) < SAME || alike(d.question, its.question) < SAME) return undefined
  // How much more [option] is like the one they chose than like any other they could have.
  const scores = its.options.map((option) => {
    if ((YES.test(option) && NO.test(chosen)) || (NO.test(option) && YES.test(chosen))) return -1
    return alike(option, chosen) + Number(YES.test(option) && YES.test(chosen)) + Number(NO.test(option) && NO.test(chosen)) - Math.max(0, ...d.options.filter((one) => one !== chosen).map((one) => alike(option, one)))
  })
  const best = Math.max(...scores)
  return best >= 0.3 && scores.filter((score) => score > best - 0.2).length === 1 ? scores.indexOf(best) : undefined
}

/** Words two people would differ in though they ask the same. */
const SMALL_TALK = words('which what should would is are was it this that found find says said see saw have has need know right valid correct choose pick use using take want prefer between either option options way ways question answer decide decision tell please now still here there both look looks like thing one')

/** What the second agent asks: as the look puts it, and in the agent's own words. */
export interface Asks { question: string; options: string[]; spoken: string; message: string }

/**
 * Whether the few words tell them all there is: nothing hangs on [option] there that did not where they answered, [first] being
 * the message that was from. "Green or blue? Green also deletes the old site" is another question (chief-review, 2026-12-29),
 * and is asked in its own words. A list of what is dangerous is never whole, so it is anything new that the second agent says
 * of its question or of that option.
 */
export function isNoMore(d: Decision, its: Asks, option: string, first: string): boolean {
  const known = words([d.question, ...d.options, d.spoken, ...d.facts, d.words ?? '', first].join('\n')), names = [...words(option)]
  const isNew = (text: string) => [...words(text)].some((word) => !known.has(word) && !SMALL_TALK.has(word))
  // Its sentences that speak of what they chose, or of "it".
  const said = its.message.split(/(?<=[.!?;:])\s+|\n+/).filter((one) => { const has = words(one); return names.some((word) => has.has(word)) || /\b(?:it|this|that|then|with|also)\b/i.test(one) })
  return ![its.question, ...its.options, its.spoken, ...said].some(isNew)
}

/** What [text] says, sentence by sentence and word for word: "before" is not "after", and "plan A" is not "plan B". */
export const saysOf = (text: string): string[] => text.normalize('NFC').toLowerCase().replace(/\*\*|`/g, '').split(/(?<=[.!?…:;])\s+|\n+/).map((one) => one.replace(/,(?=\s)/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean)

/** Words that say nothing of what a choice is about: a look may put them in, and a question of these alone is of something said before it. */
const LITTLE = /^(?:yes|no|the|an?|i|we|you|it|this|that|these|those|them|one|ones|or|and|is|are|be|shall|should|can|could|do|to|for|of|on|go|ahead|leave|keep|ok|okay|fine|có|không|em|anh|chị|mình|nhé|ạ|nha|luôn|làm|để|được|vậy|thế|này|đó|nó|hay|hoặc|là|thì)$/u

/**
 * Two that both still wait are one question only where both agents wrote the very same, with one question in it, and all that the looks made of it stands in
 * that: "Shall I do it?" is of the left there, and on the right here (chief-review, 2026-12-30). No list of the words that turn a question into another
 * is ever whole. Else each is asked by itself: once too often costs a moment, an answer that does something else there costs the work. [first]: the
 * message that [d] was from.
 */
export function isOne(d: Decision, its: Asks, first: string): boolean {
  const all = saysOf(first), asked = all.filter((one) => one.endsWith('?')), has = new Set(plain(first).split(' '))
  const ways = [d, its].map(({ options }) => options.flatMap(saysOf).sort().join('\n'))
  return all.join('\n') === saysOf(its.message).join('\n') && ways[0] === ways[1] && asked.length === 1
    && plain(asked[0]!).split(' ').filter((word) => !LITTLE.test(word)).length >= 2
    && plain([d, its].flatMap(({ question, options, spoken }) => [question, ...options, spoken]).join(' ')).split(' ').every((word) => has.has(word) || LITTLE.test(word))
}

/** The numbers of [text], and the words in it that mean something. */
const marksOf = (text: string): Set<string> => new Set([...(text.match(/\d+(?:[.,:]\d+)*/g) ?? []), ...content(text)])
/** What sets each of [options] apart from the others. */
const ownMarks = (options: string[]): Array<Set<string>> => { const all = options.map(marksOf); return all.map((marks, n) => new Set([...marks].filter((mark) => !all.some((other, at) => at !== n && other.has(mark))))) }
/** So many words more than there are ways two messages have in common where they ask: "Blue or green?" of a button and of a door share only the colors. */
const IN_COMMON = 2
/** So much the same beside the ways themselves, they are written after one pattern, and the word that differs is what each is of: "the kitchen wall", "the hall wall". Two that found the
 *  same thing out by themselves had none to 0.30 of it in common, and such copies 0.43 and more (2026-12-31). */
const COPIED = 0.4

/**
 * The same of two that ask in words of their own: each way of the one is known by a number or a word that is of that way alone, there and here and in both
 * messages, and what else they write of it is much the same ("9 in the plan document and 12 on the old site"). A yes and a no are never that: they are of
 * what stands around them. Whether something sets the two apart all the same ("for the month", "for the year") is the check's to say (`apart`),
 * and as it may err too, no answer goes to both: the second is asked with it. Which of [its] options each of [d]'s is, or undefined.
 */
export function sameWays(d: { options: string[] }, its: { options: string[]; message: string }, first: string): number[] | undefined {
  const [ours, theirs] = [ownMarks(d.options), ownMarks(its.options)], [here, there] = [marksOf(first), marksOf(its.message)]
  if (ours.length < 2 || ours.length !== theirs.length || [...d.options, ...its.options].some((option) => YES.test(option) || NO.test(option))) return undefined
  const isNumber = (mark: string): boolean => /^\d/.test(mark), numbers = (marks: Set<string>): string => [...marks].filter(isNumber).sort().join(' ')
  const pairs = ours.map((marks) => theirs.flatMap((other, at) => ([...marks].some((mark) => other.has(mark) && here.has(mark) && there.has(mark)) && numbers(marks) === numbers(other) && [...marks].filter(isNumber).every((mark) => here.has(mark) && there.has(mark)) ? [at] : [])))
  if (!pairs.every((found) => found.length === 1) || new Set(pairs.flat()).size !== ours.length) return undefined
  const ways = new Set([...ours, ...theirs].flatMap((marks) => [...marks]))
  const asked = [first, its.message].map((text) => { const all = saysOf(text); return { count: all.filter((one) => one.endsWith('?')).length, marks: new Set(all.filter((one) => one.endsWith('?') || [...marksOf(one)].some((mark) => ways.has(mark))).flatMap((one) => [...marksOf(one)])) } })
  const [a, b] = asked.map(({ marks }) => [...marks].filter((mark) => !ways.has(mark))) as [string[], string[]], shared = a.filter((mark) => b.includes(mark)).length
  if (shared && shared / new Set([...a, ...b]).size >= COPIED) return undefined
  return asked.every(({ count }) => count === 1) && [...asked[0]!.marks].filter((mark) => asked[1]!.marks.has(mark)).length >= ours.length + IN_COMMON ? pairs.flat() : undefined
}

/** The second of two that name the same ways, once the first is answered: "Billing, the subscription price: 9 too?" It says whose it is and of what, as only they can tell where it is
 *  another matter after all. All of that way is said, as a yes sends all of it, but for whose word it is by ("as the plan document says") where [answered], the way they took of the
 *  first, says the same. Undefined where that does not fit in one breath. */
export function askedWith(name: string, d: { topic?: string; options: string[]; question: string; spoken: string }, option: number, answered: string): string | undefined {
  const isVi = tongueOf(d.spoken) === 'vi', has = words(answered), topic = d.topic?.trim(), whole = d.options[option]?.trim().replace(/[.!?]+$/u, '')
  if (!whole || !topic) return undefined
  const [, way, by] = /^(\S+(?: \S+){0,2}?),? ((?:as|like|from|by|on|in|theo) .+)$/iu.exec(whole) ?? [], tail = [...words(by ?? '')].filter((word) => !SMALL_TALK.has(word))
  const isBy = way && tail.length && !/\b(?:not|no|only|but|and|except)\b|(?<!\p{L})(?:không|chỉ|nhưng|và|trừ)(?!\p{L})/iu.test(whole) && tail.every((word) => has.has(word))
    && !d.options.some((one, n) => n !== option && ` ${plain(one)} `.startsWith(` ${plain(way)} `))
  const said = isBy ? way.replace(/,$/u, '') : whole
  // "Subscription price" is said small and with "the", "Hue opening time" is not: inside a sentence too it is written large.
  const [first = ''] = topic.split(' '), isName = /\p{Lu}.*\p{Lu}/u.test(first) || `${d.question}\n${d.spoken}`.split(/[.!?:]\s+|\n/).some((one) => ` ${one} `.indexOf(` ${first}`) > 0 && first !== first.toLowerCase()), what = isName ? topic : topic.charAt(0).toLowerCase() + topic.slice(1)
  const full = isVi ? `${name}, ${what}: cũng ${said} nhé?` : `${name}, ${isName ? '' : 'the '}${what}: ${said} too?`
  return full.length <= BREATH && !unspeakable(full) ? full : undefined
}

const DENIES = /\b(?:not|no|never|without|except|instead|but|rather|neither|nor|if|unless)\b|n['’]t\b|(?:^|\s)(?:không|đừng|chưa|trừ|thay|nhưng|nếu)(?=[\s,.!?]|$)/iu
/** Which of [options] they took by [said], what they told another agent: by a word or a number that is of that way alone. Undefined where they name none or two, or say "not" beside it. */
export function optionSaid(options: string[], said: string): number | undefined {
  const own = ownMarks(options), named = saysOf(said).flatMap((one) => { const has = marksOf(one); return own.flatMap((marks, n) => ([...marks].some((mark) => has.has(mark)) ? [{ n, one }] : [])) })
  return new Set(named.map(({ n }) => n)).size === 1 && !named.some(({ one }) => one.endsWith('?') || DENIES.test(one.replace(NO, ''))) ? named[0]!.n : undefined
}
/** In what is said of a way: it is that way only with this. */
const LIMITS = /\b(?:not|no|only|but|and|except|without|with|if|unless|until|after|before|then|also|plus)\b|\d|(?<!\p{L})(?:không|chỉ|nhưng|và|trừ|nếu|sau|trước|kèm|rồi)(?!\p{L})/iu
/** Until when it is asked for, which is new each time, and changes nothing of what is chosen. */
const UNTIL = /(?<![\p{L}\d])(?:(?:by|before|until|on|at|trước|lúc|ngày) )?(?:\d{1,2}(?::\d\d)? ?[ap]\.?m\b\.?|\d{1,2}:\d\d|\d{1,2} giờ(?: (?:sáng|trưa|chiều|tối|đêm))?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2}\b|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?<=(?:by|before) )(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)|today|tonight|tomorrow|noon|midnight|hôm nay|tối nay|ngày mai)(?![\p{L}\d])/giu
/** Whether nothing more hangs on [option] here than there: [known] is what was said there, and what they told this agent themselves. */
export const isNoMoreHere = (its: Asks, option: string, known: string): boolean => {
  // What it quotes may end with a mark of its own: the question behind that is a sentence by itself.
  const bare = (text: string): string => text.replace(UNTIL, ' ').replace(/([.!?])["”’']+(?=\s)/gu, '$1')
  return isNoMore({ question: '', options: [], spoken: '', facts: [] } as unknown as Decision, { question: bare(its.question), options: its.options, spoken: bare(its.spoken), message: bare(its.message) }, option, known)
}
/** An agent waits for what they told another one before: "Bakery asks walnut or lemon again. You chose walnut before. Same?" Undefined where that does not fit in one breath. */
export function askedAgain(name: string, d: { topic?: string; options: string[]; spoken: string }, option: number): string | undefined {
  const isVi = tongueOf(d.spoken) === 'vi', isYesNo = d.options.some((one) => YES.test(one) || NO.test(one)), topic = d.topic?.trim()
  const whole = d.options.map((one) => { const way = one.replace(YES, '').replace(NO, '').replace(/[\s.!?]+$/u, '') || one.replace(/[\s.!?]+$/u, ''); return way.charAt(0).toLowerCase() + way.slice(1) })
  // "Walnut (travels well)": why is left out, a condition never.
  const short = whole.map((one) => { const [, way = one, tail = ''] = /^([^(,;:–—]+?)\s*[(,;:–—]\s*(.+)$/u.exec(one) ?? []; return LIMITS.test(tail) ? one : way })
  const ways = new Set(short).size === short.length ? short : whole, way = ways[option]
  if (!way) return undefined
  const took = isVi ? `Lần trước đã chọn ${way}. Vẫn vậy nhé?` : `You ${isYesNo ? 'said' : 'chose'} ${way} before. Same?`
  const asked = [...(!isYesNo && ways.length === 2 ? [ways.join(isVi ? ' hay ' : ' or ')] : []), ...(topic ? [isVi ? `về ${topic}` : `about ${topic}`] : [])]
  return asked.map((what) => (isVi ? `${name} lại hỏi ${what}. ${took}` : `${name} asks ${what} again. ${took}`)).find((full) => full.length <= BREATH && !unspeakable(full) && !stiff(full))
}

/** [spoken], which each of [names] asks, by all their names: a yes is to those they heard. Undefined where there is no room for that. */
export function askedOfAll(names: string[], spoken: string): string | undefined {
  const isVi = tongueOf(spoken) === 'vi', said = `${names.slice(0, -1).join(', ')} ${isVi ? 'và' : 'and'} ${names.at(-1)} ${isVi ? 'hỏi cùng một câu' : 'ask the same'}. ${spoken}`
  return unspeakable(said) || stiff(said) ? undefined : said
}

/** Longer than this it is no breath. */
const BREATH = 80

/** The question in one breath: whether [option], which they have just chosen, goes for the agent [name] too. */
export function askedToo(name: string, option: string, spoken: string): string {
  const isVi = tongueOf(spoken) === 'vi', way = option.replace(YES, '').replace(NO, '').replace(/[\s.!?]+$/u, '')
  const said = way.charAt(0).toLowerCase() + way.slice(1)
  const full = isVi ? `${name} cũng hỏi vậy: ${said} luôn nhé?` : `${name} asks the same: ${said} too?`
  if (said && full.length <= BREATH) return full
  return isVi ? `${name} cũng hỏi vậy. Trả lời như lúc nãy nhé?` : `${name} asks the same. The same answer there?`
}
