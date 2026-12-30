/**
 * What comes of a yes that cannot be taken back (lasting.ts): "Should I ask Docs to publish the guide? Anyone can read it then." It is said only where the
 * agent itself told it. A model points at the words that tell it, behind the question, and code says those very words where they are a whole clause: with
 * the model's own, "only members can read it" passed as "Anyone can read it". Chief makes no effect up. With none told, the act and the thing stand alone.
 */
import { redact } from '../listen/redact.js'
import type { Decision } from '../types.js'
import { invented, OWN_VIEW } from './check.js'
import { namesIn } from './could.js'
import { quoted } from './describe.js'
import { content, plain, saysNot, tongueOf, wrongTongue, type Tongue } from './heard.js'
import { lastingIn } from './lasting.js'
import { asOf } from './passing.js'
import { jsonIn } from './reason.js'
import { asSaid, COMPUTERS, IN } from './sound.js'
import { sentences } from './speech.js'

/** Of the message it came from: its end, where it asks. */
const WROTE_CHARS = 3_000
/** About four seconds, behind a question they have to keep in their ear. */
const MOST = 80
const DAY_MS = 24 * 60 * 60_000

/** The one option of [d] that cannot be taken back: the yes, or the only one that is so. Undefined where none is, or nobody could tell which. */
export function lastingOption(d: Pick<Decision, 'kind' | 'question' | 'spoken' | 'options' | 'yes'>, agents: string[]): number | undefined {
  const all = d.options.map((_, at) => at).filter((at) => lastingIn(d, at, agents) !== undefined)
  return all.length === 1 ? all[0] : undefined
}

export interface Told { wrote: string; question: string; tongue: Tongue }
/** What the call is told. */
export const comesText = ({ wrote, question, option, tongue }: Told & { option: string }): string =>
  [`What the agent wrote:\n${quoted(wrote.slice(-WROTE_CHARS))}`, `The question: ${question}\nThey choose: ${option}`, `Write "comes" in ${IN[tongue]}.`].join('\n\n')

/** That is what comes of a no. */
const OTHER_WAY = /(?:^| )(?:otherwise|unless|or else|without (?:it|that|this)|(?:if|as long as|until) (?:(?:we|you|i|it|this|that|they|nobody|the \S+) )?(?:don t|do not|doesn t|does not|isn t|is not|aren t|are not|not|never)|nếu (?:\S+ )?(?:không|chưa)|không thì|bằng không|kẻo)(?= |$)/u
const GUESS = /(?:^| )(?:may|might|could|should|perhaps|maybe|probably|possibly|likely|i think|i guess|i believe|not sure|seems?|có thể|có lẽ|chắc là|hình như|không chắc)(?= |$)/u
const NOBODY = /(?:^| )(?:nobody|no one|nothing|none|no|for good|forever|không ai|không còn|hết|mất|vĩnh viễn)(?= |$)/u
const isNone = (words: string): boolean => saysNot(words) || NOBODY.test(plain(words))
/** What stands before a clause that is whole by itself, and what goes on behind it as a part of it: "only members can read it", "anyone can read it if they
 *  have the link". Half of that is something else. */
const BEGINS = /(?:^|[,;:–—(]\s*|(?:^|\s)(?:so|and|then|that|which means|means|(?:with|after) (?:it|that|this)|là|thì|nên|và|rồi))\s*$/iu
const ON = /^(?:but|if|when|while|once|only|unless|except|until|till|with|without|as|for|to|in|on|at|by|from|after|before|provided|though|or|nhưng|nếu|khi|lúc|chỉ|trừ|miễn|với|cho|ở|tới|đến|sau|trước|hoặc|hay)(?= |$)/u
const isWhole = (before: string, behind: string): boolean => {
  const ends = plain(behind) === '' || /^\s*[,;:–—)]|^ (?:and|so|và|nên) /u.test(behind)
  return BEGINS.test(before) && ends && !ON.test(plain(behind))
}
/** The agent speaks of itself there, and it is Chief who says it. */
const ITS_OWN = /(?:^| )(?:i|me|my|we|us|our|em|mình|tôi|tụi em|chúng tôi)(?= |$)/u
/** The clause as it is said behind the question: "Anyone can read it." alone would be so today already. */
function saidOf(from: string, tongue: Tongue): string {
  const words = plain(from), first = (text: string): string => text.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase())
  if (/^(?:it|this|that|these|those|nó|cái này|việc này)(?= )|(?:^| )(?:then|will|once|after|forever|for good|sẽ|sau đó|lúc đó|khi đó|luôn)(?= |$)/u.test(words)) return `${first(from)}.`
  return tongue === 'vi' ? `Lúc đó ${from.replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase())}.` : `${first(from)} then.`
}

/** What it said, held to what the agent wrote; or why not. In the agent's own tongue its own words are said, a whole clause of them, and none of the
 *  model's. [isOther]: in another tongue code can look for no word: one more look has to bear it out. */
export function readComes(text: string, { wrote, question, tongue, now }: Told & { now: number }): { comes: string; isOther: boolean } | { bad: string } {
  const said = jsonIn(text), from = typeof said?.from === 'string' ? said.from.replace(/\s+/g, ' ').replace(/[\s.!…,;]+$/u, '').trim() : undefined
  if (from === undefined || typeof said?.comes !== 'string') return { bad: 'it gave nothing that can be read' }
  const words = plain(from), isOther = words !== '' && tongueOf(from) !== tongue, comes = isOther ? asSaid(said.comes) : saidOf(from, tongue)
  if (!words || !plain(comes)) return { bad: 'its agent does not tell it' }
  const its = sentences(wrote.replace(/\s+/g, ' ')).find((one) => one.toLowerCase().includes(from.toLowerCase())), at = its?.toLowerCase().indexOf(from.toLowerCase()) ?? -1
  if (its === undefined || words.split(' ').length < 2) return { bad: 'what it leans on is not in what its agent wrote' }
  if (its.endsWith('?')) return { bad: 'its agent asks that, and does not tell it' }
  if (OTHER_WAY.test(plain(its))) return { bad: 'that is what comes of a no' }
  if (GUESS.test(plain(its))) return { bad: 'its agent only guesses it' }
  if (!isWhole(its.slice(0, at), its.slice(at + from.length))) return { bad: 'it leaves out a part of what its agent wrote' }
  if (ITS_OWN.test(words)) return { bad: 'its agent speaks of itself there' }
  if (comes.length > MOST || sentences(comes).length !== 1 || /[?:]/.test(comes)) return { bad: `it is not one sentence of ${MOST} letters at most` }
  if (wrongTongue(comes, tongue)) return { bad: `it is not in ${IN[tongue]}` }
  if (COMPUTERS.test(comes) || redact(comes) !== comes) return { bad: 'it holds a mark, a path or a number that only a computer needs' }
  if (OWN_VIEW.test(comes)) return { bad: 'it holds an own view, and they are to decide' }
  if (asOf(comes, now, now + DAY_MS) !== comes) return { bad: 'it names a day that is over when they hear it' }
  const number = invented(tongue === 'vi' ? comes.replace(/(\d)\.(?=\d{3}(?!\d))/g, '$1,') : comes, [from]), stranger = namesIn(comes).find((name) => !words.split(' ').includes(plain(name))), asked = new Set(content(question))
  if (number) return { bad: `it says ${number}, which its agent does not` }
  if (stranger) return { bad: `it names ${stranger}, which its agent does not` }
  // "Thẻ bị trừ 40 đô rồi.": it is so already.
  if (tongue === 'vi' && /(?:^| )rồi$/u.test(plain(comes))) return { bad: 'it says that it is so already' }
  if (isNone(from) !== isNone(comes)) return { bad: 'it says the contrary of what its agent wrote' }
  if (content(comes).every((word) => asked.has(word))) return { bad: 'the question says it already' }
  return { comes: /[.!…]$/u.test(comes) ? comes : `${comes}.`, isOther }
}
