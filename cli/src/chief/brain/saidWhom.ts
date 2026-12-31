/**
 * Whom an order goes to is the model's to tell, as they call an agent whatever they like. Two things are code's: "everyone", or several, is only for words that say so, and whom
 * they leave out gets nothing.
 */
import type { ChiefAgent } from '../types.js'
import { plain } from './heard.js'
import { handles, mentioned, NAMED, SURE } from './names.js'

/** All of them, or several that they do not name. "Đừng sửa gì hết" says nothing of whom. */
const SAYS_ALL = /(?:^| )(?:all|every|each|every(?:one|body)|no ?(?:one|body)|none|the[ym]|the lot|the whole|both|the (?:others?|rest)|agents|you (?:two|three|guys|lot)|tất cả|mọi|cả|toàn bộ|hết (?:tụi|bọn|mấy|cả|các|thảy)|tụi|bọn|chúng|mấy (?:đứa|con|agent|em)|các|đứa nào|agent nào|ai (?:cũng|nấy)|không ai|nhóm|đội)(?= |$)/u
/** Said right before a name, the order is not for that one: "not Site", "all but Site", "trừ Site". */
const NOT_IT = /(?:^| )(?:not|except|but|without|trừ|không phải|đâu phải|ngoại trừ)(?: (?:for|to|là|cho|the|con|bên))*$/u

/** [some] as they stand in [said], from where on. -1: they do not. */
const placeOf = (said: string, some: string): number => (some === '' ? -1 : ` ${said} `.indexOf(` ${some} `))

/** Whom their words name, and whom they say it is not for. Of one called as a word is that may be the word alone, so what rests on it is only asked. */
function namesIn(agents: ChiefAgent[], words: string): { named: string[]; not: string[]; at: number } {
  const said = plain(words), all = mentioned(agents, words, () => true).filter(({ score }) => score >= NAMED)
  const isNot = (heard: string): boolean => { const at = placeOf(said, plain(heard)); return at > 0 && NOT_IT.test(said.slice(0, at).trimEnd()) }
  const named = all.filter(({ heard }) => !isNot(heard)), places = named.map(({ heard }) => placeOf(said, plain(heard))).filter((at) => at >= 0)
  return { named: [...new Set(named.map(({ agent }) => agent.id))], not: [...new Set(all.filter(({ heard }) => isNot(heard)).map(({ agent }) => agent.id))], at: places.length ? Math.min(...places) : Infinity }
}

export interface Picked {
  /** What they say now, and the order they gave before where they only answer. */
  heard: string
  earlier?: string
  /** By their ids. [isAll]: the model said everyone. */
  to: string[]
  isAll: boolean
  /** Their own words for whom it is for, as the model copied them. */
  who?: string
  /** What Chief said last, and what the two said before: "So both wait?" "Yes." */
  before?: string
  past?: string
}
/** Where it goes to everyone or to several, whether they said so: in words for all of them, by whom they call it, or by the name of one of them, now or in this talk. */
export function isToAll(agents: ChiefAgent[], { heard, earlier, to, isAll, who, before = '', past = '' }: Picked): boolean {
  if (!isAll && to.length < 2) return true
  const text = [earlier, heard].filter(Boolean).join(' '), its = plain(who ?? '')
  if (namesIn(agents, text).named.length || SAYS_ALL.test(plain(`${before} ${text}`)) || placeOf(plain(text), its) >= 0) return true
  const spoken = mentioned(agents, `${past} ${before}`, () => true).map(({ agent }) => agent.id)
  return !isAll && to.every((id) => spoken.includes(id))
}
/** Those that they say it is not for: "all but Site". */
export const leftOut = (agents: ChiefAgent[], heard: string): string[] => namesIn(agents, heard).not

/** Of those that [heard] names in answer to "Which one?": whom it rules out, whom it may, and who of those that [asked] named is left. [picks]: asked only where more is said than the name. */
export async function pickedIn(agents: ChiefAgent[], heard: string, asked: string, picks: (agent: string) => Promise<boolean | undefined>): Promise<{ named: string[]; out: string[]; unsure: string[]; left: string[] }> {
  const { named, not } = namesIn(agents, heard), its = new Set(mentioned(agents, heard, () => true).filter(({ agent }) => named.includes(agent.id)).flatMap(({ agent, heard: word }) => plain(`${word} ${agent.name}`).split(' ')))
  const said = await Promise.all(named.map(async (id) => ({ id, is: plain(heard).split(' ').every((word) => its.has(word)) || await picks(id) })))
  const out = [...not, ...said.flatMap(({ id, is }) => (is === false ? [id] : []))]
  return { named: named.filter((id) => !out.includes(id)), out, unsure: said.flatMap(({ id, is }) => (is === undefined ? [id] : [])), left: [...new Set(mentioned(agents, asked).filter(({ score }) => score >= NAMED).sort((a, b) => placeOf(plain(asked), plain(a.heard)) - placeOf(plain(asked), plain(b.heard))).map(({ agent }) => agent.id))].filter((id) => !out.includes(id)) }
}

/** What the model is told of names in their words that stand there as any other word may, in small letters or at the head of a sentence: "cau tìm lỗi đi" was asked back as an order for
 *  nobody it knew. Undefined: there is none. */
export function mayName(agents: ChiefAgent[], heard: string): string | undefined {
  const names = handles(agents), all = mentioned(agents, heard).filter(({ score }) => score >= NAMED), some = all.filter(({ agent, heard: word, score }) => score < SURE || (plain(word) === plain(agent.name) && !heard.includes(agent.name)))
  // Told of one alone, the model took the other for nobody it knew: "Mực và Bống …", "Who is Bống?"
  const others = [...new Set(all.filter((one) => !some.some(({ agent }) => agent.id === one.agent.id)).map(({ agent }) => names.get(agent.id)!))]
  return some.length ? `One of your agents may be meant by a word here: ${some.map(({ agent, heard: word }) => `"${word}" is ${names.get(agent.id)!}`).join(', ')}.${others.map((one) => ` ${one} is one of them too.`).join('')}` : undefined
}
