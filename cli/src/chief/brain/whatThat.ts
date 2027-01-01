/**
 * "Did Shop get that?": that is what was just spoken of in this talk, and not whatever Shop was told last. They chose the cloth pouch, got advice, and nothing was sent; asked whether Shop had that,
 * Chief said "Shop has it." of an order from a talk before (2027-01-01).
 */
import type { Decision } from '../types.js'
import type { Exchange } from './brief.js'
import { content, isOrder, isQuestion, plain } from './heard.js'

/** `went`: what was sent last is that. `elsewhere`: it went, and to others than [of]. `unsent`: they said it, and it went nowhere. `older`: nothing went in this talk, and something else was spoken of. */
export interface What { is: 'went' | 'elsewhere' | 'unsent' | 'older'; one?: Exchange }

/** "The trailer should be washed.", "No, I meant Sunday.", "Let's make it blue." */
const WISHES = /(?:^| )(?:should|must|needs? to|ha(?:s|ve) to|ought to|i (?:want|meant|mean|d like|would like|d rather|prefer)|let s(?! (?:see|talk|hear|wait|leave|go|move on|look|say|stop|start|try|begin|do)(?: |$))|make it|instead|(?<!không )(?:phải|nên|cần)(?= )|(?:anh|em|tôi|mình|chị) muốn|ý (?:anh|em|tôi|chị) là)(?= |$)/u
/** "Can you tell Shop to wash it?": by its form a question. */
const HAS_TOLD = /^(?:(?:please|ok|okay|and|so) )*(?:can|could|would|will) you (?:please )?(?:tell|ask|have|let|get) (?!me |us )\S/u
const LETS_SEE = /^(?:(?:ok|okay|well|hm+) )*let (?:s|me|us) (?:see|talk|hear|wait|look|say|think)(?: |$)/u
/** What they have to do themselves: "I have to go now.", "I'd like to think about it." */
const OF_THEMSELVES = /(?:^| )(?:i|we) (?:really |just |think i |guess i )*(?:should|must|need to|needs to|have to|ought to|(?:d|would) like to|want to)(?= )/u
/** What they said there is for somebody to do, and says what. */
export const tellsToDo = (heard: string): boolean => content(heard).length > 0 && !OF_THEMSELVES.test(plain(heard)) && tellsIt(heard)
const tellsIt = (heard: string): boolean => HAS_TOLD.test(plain(heard)) || (!isQuestion(heard) && !LETS_SEE.test(plain(heard)) && (isOrder(heard) || WISHES.test(plain(heard))))
/** "The cloth pouch wins.", "The case is too heavy.", "The cloth pouch?": they speak of one of the options by its own words, for it or against it. */
export function namesOne(d: Pick<Decision, 'options'>, heard: string): boolean {
  const own = d.options.map((option) => new Set(content(option))), said = content(heard), at = new Set(said.map((word) => own.flatMap((words, i) => (words.has(word) ? [i] : []))).filter((all) => all.length === 1).flat())
  return at.size === 1 && (!isQuestion(heard) || said.every((word) => own[[...at][0]!]!.has(word)))
}
/** What "that" is, in the talk that began [since]. [of]: the agent they ask about. [isAsk]: a question of this same kind, which speaks of nothing itself. [tells]: they said something there that an agent could be told. */
export function whatThat(past: readonly Exchange[], since: number, of: string | undefined, { isAsk, tells }: { isAsk: (heard: string) => boolean; tells: (heard: string) => boolean }): What {
  const here = past.filter(({ t, heard }) => heard !== '' && Date.parse(t) >= since && !isAsk(heard))
  for (const one of [...here].reverse()) {
    if (one.sent?.length) return { is: !of || [...one.sent, ...one.knows ?? []].some(({ agent }) => agent === of) ? 'went' : 'elsewhere', one }
    // What Chief gave no word to was not for it.
    if (one.said !== '' && tells(one.heard)) return { is: 'unsent', one }
  }
  return { is: here.length ? 'older' : 'went' }
}
