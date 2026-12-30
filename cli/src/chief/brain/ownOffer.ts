/**
 * What an agent asks, told by Chief with its name: a yes to it is for that agent alone, and is read back as the answer to its question before it goes. It is taken from
 * the agent's own last message, by code, and only where that asks and nobody has answered it.
 */
import type { ChiefAgent, Reader } from '../types.js'
import { plain, tongueOf, type Tongue } from './heard.js'
import { sentences, takesYes } from './speech.js'

/** An agent's own question, before them: a yes to it is read back as the answer to that agent. [words]: what the answer says yes to. */
export interface Quote { agent: string; words: string }

/** So long a question can be read back. */
const MOST = 160
/** What [agent] asks in its last word, where that waits for an answer. */
export async function asksNow(agent: ChiefAgent, reader: Pick<Reader, 'read'>): Promise<string | undefined> {
  const last = (await reader.read(agent.id, { limit: 1, by: 'agent' }).catch(() => [])).at(-1)
  return !last || last.n <= agent.answered ? undefined : sentences(last.text.replace(/\s+/gu, ' ')).findLast((one) => one.endsWith('?') && one.length <= MOST)
}

const ASKS: Record<Tongue, RegExp> = {
  en: /^.*?\b(?:shall|should|can|could|may|must) I (?:please )?|^.*?\b(?:do you |would you |you )?(?:want|like) me to /iu,
  vi: /^(?:.*?[:“"«]\s*)?(?:(?:vậy|có muốn|muốn|thế|có nên|để|em|mình|tôi|con|có|nên) )*/iu,
}
/** What a yes to [question] says yes to: "tell Shop to wait", of "Docs asks: shall I tell Shop to wait?". Undefined: it asks for nothing to be done. */
const toDo = (question: string, tongue: Tongue): string | undefined => {
  if (!takesYes(question) || tongueOf(question) !== tongue) return undefined
  const bare = question.replace(/[\s?”"»]+$/u, ''), words = bare.replace(ASKS[tongue], '')
  if (tongue === 'en' && words === bare) return undefined
  const its = words.replace(tongue === 'vi' ? /,?(?: (?:được|đúng|phải|thật) không| luôn nhé| nhé| nha| không| chứ| hả| à)$/iu : /$^/u, '').trim().replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())
  return plain(its).split(' ').length < 2 ? undefined : its
}
/** The same of what [asked] is in that agent's own words, else of [question] as Chief told it. Undefined: a yes is no answer to it. */
export function yesTo(question: string, asked: string | undefined, tongue: Tongue): string | undefined {
  const own = asked !== undefined && asked.length <= MOST ? asked : undefined, its = (own && toDo(own, tongue)) ?? toDo(question, tongue)
  if (its !== undefined) return its
  const whole = own ?? question
  return takesYes(whole) && whole.length <= MOST ? whole : undefined
}
/** The answer as it goes to that agent, and how it is read back before that: with its question whole where that asks for nothing to be done. */
export const yesWords = (words: string, tongue: Tongue): string => {
  const isVi = tongue === 'vi'
  return words.endsWith('?') ? `${isVi ? 'Có, trả lời câu' : 'Yes, to the question'}: ${words}` : `${isVi ? 'Có' : 'Yes'}: ${words}.`
}
export const yesSaid = (who: string, words: string, tongue: Tongue): string => {
  const isVi = tongue === 'vi'
  return words.endsWith('?') ? `${isVi ? `Trả lời ${who} là có, câu` : `Tell ${who} yes, to the question`}: ${words}` : isVi ? `Trả lời ${who} là có: ${words} nhé?` : `Tell ${who} yes: ${words}?`
}
