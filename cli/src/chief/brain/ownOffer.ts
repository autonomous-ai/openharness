/**
 * Whose a question is that Chief has just put to them: its own, or an agent's that it only told. Only its own is an offer, and code keeps that as it is asked: the
 * agent by its id, and the very words that go. A question that stands in what an agent wrote lately, or behind "Docs asks:", takes no yes for anybody but that
 * agent, and then as the answer to its question. The words of the agents tell it, and the lead only where they do not: a list of leads is never whole.
 */
import type { Reader } from '../types.js'
import { content, plain, tongueOf, type Tongue } from './heard.js'
import { lastingOf } from './lasting.js'
import { sentences, takesYes } from './speech.js'

/** An agent's own question, before them: a yes to it is read back as the answer to that agent. [words]: what the answer says yes to. */
export interface Quote { agent: string; words: string }
/** 'unsure': an agent wrote much the same, and asked nothing: Chief's own, and read back by code before it goes. 'nobody': told, and nobody knows of whom. */
export type Whose = 'own' | 'unsure' | 'nobody' | { agent: string; /** Its own words for it. */ asked?: string }

/** So many of an agent's last messages are lately, and so much of each. */
const LATELY = 14, LONGEST = 8_000
/** So long a question can be read back. */
const MOST = 160
const SAYS = '(?:asks?|asked|asking|says?|said|saying|writes?|wrote|written|wants? to know|wonders?|question|report|note|message|hỏi|nói|viết|ghi|báo)'
/** "Docs asks: ...", "it last said: ...", and what stands between marks of speech. */
const LED = new RegExp(`(?:^|[^\\p{L}])${SAYS}(?!\\p{L})[^.!?]*$|[“"«][^”"»]*$`, 'iu')
/** "Docs asks you something. Shall I ...?" */
const LED_BEFORE = /(?:^|[^\p{L}])(?:asks?|asked|wants? to know|hỏi)(?: (?:you|this|that|it|again|something|one thing|a question|cha|anh|chị|em|bạn|là|rằng|vầy|thế này|một câu))*\s*[.:…]*$/iu
const LED_BEHIND = new RegExp(`[,”"»—–-]\\s*(?:as |that['’]s what )?[^,]{0,40}${SAYS}(?!\\p{L})[^,]{0,20}\\?$`, 'iu')
/** Where the question itself begins. */
const BEGINS = /(?:\b(?:shall|should|can|could|may|must) I|\b(?:do you |would you |you )?(?:want|like) (?:me|\p{Lu}[\p{L}\p{N}]*) to|(?:^|[^\p{L}])(?:(?:em|mình|tôi|con|để em|có nên) )?(?:bảo|nói với|nhắn)) /iu

const named = (words: string, name: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu').test(words)
/** How much of [words] stands in [other]. */
const share = (words: string, other: string): number => {
  const all = [...new Set(content(words))], has = new Set(content(other))
  return all.length ? all.filter((word) => has.has(word)).length / all.length : 0
}

/** Whose [question] is, the last one of [text]. [of]: whom it is to tell, by its id, and [words], what; without it, it tells nobody. */
export async function whoseIs(text: string, question: string, words: string, of: string | undefined, reader: Pick<Reader, 'agents' | 'read'>, nameOf: (id: string) => string): Promise<Whose> {
  const agents = reader.agents(), others = agents.filter(({ id }) => id !== of), tongue = tongueOf(question)
  const whom = of === undefined ? agents.filter(({ id }) => named(question, nameOf(id))) : agents.filter(({ id }) => id === of)
  const wrote = await Promise.all(others.map(async ({ id }) => ({ id, all: await reader.read(id, { limit: LATELY, by: 'agent' }).catch(() => []) })))
  const near: Array<{ agent: string; share: number; asked?: string }> = [], alike = new Set<string>()
  for (const { id, all } of wrote) for (const [n, message] of all.entries()) {
    const said = sentences(message.text.slice(-LONGEST).replace(/\s+/gu, ' '))
    for (const [at, one] of said.entries()) {
      const isAsking = one.endsWith('?'), its = share(words, one), isOther = tongueOf(one) !== tongue, isLast = n === all.length - 1
      const tells = whom.some((agent) => agent.id !== id && named(one, nameOf(agent.id)))
      // Its last word asks to tell that very agent something: whatever words Chief has for it, and in whatever language, that is what was told.
      if (isAsking && (its >= 0.6 || (tells && (its > 0 || isLast || isOther)))) near.push({ agent: id, share: its, asked: one })
      else if (tells && its >= 0.5) near.push({ agent: id, share: its })
      else if (its >= 0.8 || share(words, said.slice(at, at + 3).join(' ')) >= 0.8 || (tells && isLast && isOther)) alike.add(id)
    }
  }
  if (near.length) {
    const most = Math.max(...near.map((one) => one.share)), best = near.filter((one) => one.share === most), by = [...new Set(best.map(({ agent }) => agent))]
    const agent = by.length === 1 ? by[0]! : by.filter((id) => named(text, nameOf(id)))[0]
    if (agent === undefined) return 'nobody'
    const asked = best.findLast((one) => one.agent === agent)?.asked
    return { agent, ...(asked !== undefined && { asked }) }
  }
  const begins = BEGINS.exec(question)?.index ?? 0, before = text.slice(0, Math.max(0, text.lastIndexOf(question))).trim(), led = question.slice(0, begins)
  if (LED.test(led) || /[:“"«]\s*$/u.test(led) || LED_BEHIND.test(question) || LED_BEFORE.test(before)) {
    const lead = `${before.slice(-200)} ${led}`, by = others.filter(({ id }) => named(lead, nameOf(id)))
    return by.length === 1 ? { agent: by[0]!.id } : 'nobody'
  }
  // What cannot be taken back, and an agent had written it: it goes to nobody but that one.
  return alike.size === 0 ? 'own' : lastingOf(words, agents.map(({ id }) => nameOf(id))) === undefined ? 'unsure' : alike.size === 1 ? { agent: [...alike][0]! } : 'nobody'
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
