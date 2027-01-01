/**
 * A yes that has its agent's name in it, or names whom it is for: "Yes, Shop.", "Yep, that one is for Shop.", "Yes, only for Garden." It needs none (2026-12-31), but nothing
 * that they say beside their yes goes to the agent as a message.
 */
import type { ChiefAgent } from '../types.js'
import type { Stands } from './brief.js'
import { afterYes, beginsNo, isNo, isQuestion, isYes, isYesOrNo, plain, tongueOf } from './heard.js'
import { leftAlone } from './eachOwn.js'
import { handles, mentioned, NAMED } from './names.js'
import { questionsIn } from './speech.js'
import { isWayOfYes, WAY_WORDS } from './wayOfYes.js'

/** More than so many are called all of them. */
const EACH = 2

/** Chief has asked something in what stands before them, also where it went on after its question: "Got a minute? It's about Poster 10.". */
export const hasAsked = (before: string, stands: Pick<Stands, 'opens'>): boolean =>
  questionsIn(before) !== '' || stands.opens !== undefined

const WHEN = /(?:^| )(?:tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|once|twice|half|slowly|quietly|mai|mốt|tối nay|chiều nay|sáng mai|một nửa|từ từ)(?= |$)/u
const TELLS = /^(?:(?:please|just|ok|okay|hãy) )?(?:tell|bảo|nói với|nói|nhắn) (.+)$/u, MANNERS = /(?:^| )(?:please|thanks|thank you|nhé|nha|ạ|đi|luôn|the|agent|to|cho|với|and|và)(?= |$)/gu
const ALL = /^(.*?) ?(?:all of them|both of them|all|both|tất cả|cả hai)$/u
/** "Yes, Shop.", "Tell Shop yes.", "Shop, yes.", "Ừ, Shop.": the yes or the no in it, where all else of it is the names of just [whom]. A sentence that goes on
 *  about something, or asks, is none: "Yes, Shop is open till six.", "Shop? Yeah, I'll call them." */
export function answerByName(heard: string, whom: string[], agents: ChiefAgent[]): string | undefined {
  if (!whom.length || heard.includes('?') || /[.!…]\s+\S/u.test(heard.trim().replace(/^[^.!…]+[.!…]\s+(?=\S+\s*[.!…]*$)/u, ''))) return undefined
  const said = plain(heard), names = handles(agents), is = (rest: string): string | undefined => { const one = rest.replace(MANNERS, ' ').replace(/\s+/gu, ' ').trim(); return one !== '' && (isYes(one) || isNo(one)) ? one : undefined }
  if (whom.length > EACH) { const lead = ALL.exec(said)?.[1]; return lead ? is(lead) : undefined }
  // As it would stand where somebody is told something: "yes, sharp" is heard for one called Shop there.
  const told = TELLS.exec(said)?.[1]
  let rest = ` ${told ?? said} `
  for (const id of whom) {
    const own = plain(names.get(id) ?? ''), agent = agents.find((one) => one.id === id)
    if (!own || !agent) return undefined
    const way = [own, ...mentioned([agent], `tell ${rest.trim()}`).filter(({ score }) => score >= NAMED).map((one) => plain(one.heard))].find((one) => rest.includes(` ${one} `) && !(isYes(one) || isNo(one)))
    if (way === undefined) return undefined
    rest = rest.replace(` ${way} `, ' ')
  }
  return is(rest.trim())
}

const EVERYBODY = /(?:^| )(?:all of them|both of them|all|both|tất cả|cả hai)(?= |$)/u
const nameless = (text: string, ways: string[]): string => ways.reduce((all, way) => all.replaceAll(` ${way} `, ' @ '), ` ${text} `).trim().replace(/@(?: (?:(?:and|with|và|với) )?@)+/gu, '@')
/** "Yep, that one is for Shop.": a yes with the name anywhere in it, and nothing else asked (wayOfYes.ts). It takes the names of all of them. */
function yesAround(heard: string, { whom, text, does }: Asked, agents: ChiefAgent[]): boolean {
  if (!whom.length || heard.includes('?') || isQuestion(heard)) return false
  const said = plain(heard), names = handles(agents), own = whom.map((id) => plain(names.get(id) ?? ''))
  // Its name is made of the very words that a yes is.
  if (own.some((name) => !name || name.split(' ').every((word) => WAY_WORDS.has(word)))) return false
  const isWay = (ways: string[], theirs = said): boolean => isWayOfYes(nameless(theirs, ways), { asked: nameless(plain(text), own), ...(does && { does: nameless(plain(does), own) }) })
  if (whom.length > EACH) return isWay(own, said.replace(EVERYBODY, ' @'))
  const others = new Set([...names].filter(([id]) => !whom.includes(id)).map(([, name]) => plain(name)))
  const ways = whom.map((id, at) => {
    if (` ${said} `.includes(` ${own[at]!} `)) return own[at]
    // Heard a little wrong: a word that belongs to nothing else they may say there.
    const agent = agents.find((one) => one.id === id)
    return agent && said.split(' ').find((word) => !WAY_WORDS.has(word) && !others.has(word) && mentioned([agent], `tell ${word}`).some((one) => one.score >= NAMED && plain(one.heard) === word))
  })
  return ways.every((way): way is string => way !== undefined) && isWay(ways as string[])
}

const AT = '@', PUT_TO = '(?:for|to|with|on|in|the|agent|tell|ask|let|have|give (?:it|that|this) to|send (?:it|that|this) to|cho|với|bảo|nhắn|gửi(?: cho)?|giao(?: cho)?|con|bên)', AND_ = '(?:and|or|nor|và|với|hay|hoặc|cùng)'
const FEW = `(?:${PUT_TO} )*${AT}(?: (?:${AND_} )?(?:${PUT_TO} )*${AT})*`
const ONLY = new RegExp(`(?:^| )(?:(?:but|nhưng|mà) )?(?:only|just|solely|chỉ(?: (?:có|mỗi|riêng))?|mỗi|riêng|một mình) ${FEW}(?: (?:one|agent|alone|only|thôi))*(?= |$)|(?:^| )${FEW}(?: (?:one|agent))? (?:only|alone|thôi)(?= |$)`, 'u')
const BUT = new RegExp(`(?:^| )(?:(?:but|nhưng|mà) )?(?:(?:(?:all|each|both|any|every)(?: ?(?:one|body))?(?: of (?:them|you))?|tất cả|(?:cả|mọi) \\p{L}+) )?(?:not|except(?: for)?|excluding|without|apart from|other than|don t|do not|never|(?:ngoại )?trừ(?: ra)?|không|đừng|khỏi|(?<=(?:all|each|both|any|every|one|body|them|you) )but) ${FEW}(?: (?:one|agent|ra))?(?= |$)`, 'u')
/** Somebody is to have it: "give it to Garden". A name alone says no such thing. */
const HANDS = /(?:^| )(?:for|to|tell|ask|let|have|give|send|cho|bảo|nhắn|gửi|giao)(?: \S+)?(?= @)/u
/** "No, only for Garden." sends nothing by itself. */
const SAYS_NO = /^(?:no|nope|nah|không|thôi)(?= |$)/u
/** What may follow whom it is for. In "not the shop page" that is no agent. */
const GOES_ON = /^(?:needs?|should|must|cần|rồi|nhưng|but|và|first|trước)$/u
/** "Yes, only for Garden.", "Ừ, trừ Bếp.", "Yes, give it to Garden.": a yes that names fewer than would get it is for those alone. [rest]: what else they say, without whom it is for.
 *  'thing': the name is a word of what is to be done, "just the garden drafts", and that limit is not lost. Undefined: it is for all of [whom], or they do not say. Where others are about "Yes, Garden." tells only whose yes it is, and
 *  to what cannot be taken back it is for Garden alone ([isBare]): that goes at once. */
function fewerOf(heard_: string, { whom, text, does, about = '', isBack }: Asked, agents: ChiefAgent[]): { only: string[]; rest: string; isBare?: true } | 'thing' | undefined {
  // "Yes, but leave Bakery out of it."
  const { ids: none, rest: heard } = leftAlone(agents, heard_)
  if (heard.includes('?') || isQuestion(heard) || beginsNo(heard) || SAYS_NO.test(plain(heard))) return undefined
  const names = handles(agents), raw = heard.trim().split(/\s+/u), words = raw.flatMap((one, at) => plain(one).split(' ').filter(Boolean).map((word) => ({ word, at })))
  // Each name stands as one word, with whose it is. The yes before it is none of it, though it was heard with it: "Ừ, Garden".
  const bare = (its: string[]): string[] => its.slice(Math.max(0, its.findIndex((word) => !WAY_WORDS.has(word))))
  const known = mentioned(agents, heard).filter(({ score }) => score >= NAMED).map(({ agent, heard: word }) => ({ id: agent.id, its: bare(plain(word).split(' ')) })), all: Array<{ word: string; at: number; to: number; id?: string }> = []
  for (let i = 0; i < words.length;) {
    const name = [...agents.map(({ id }) => ({ id, its: plain(names.get(id) ?? '').split(' ') })), ...known].filter(({ its }) => its[0] !== '' && its.every((word, k) => words[i + k]?.word === word)).sort((a, b) => b.its.length - a.its.length)[0], n = name?.its.length ?? 1
    all.push(name ? { word: AT, at: words[i]!.at, to: words[i + n - 1]!.at, id: name.id } : { ...words[i]!, to: words[i]!.at })
    i += n
  }
  const named = [...new Set(all.flatMap(({ id }) => id ?? []))]
  if (!(named.length || none.length) || [...named, ...none].some((id) => !whom.includes(id))) return undefined
  const only = new Set<string>(), not = new Set<string>(none), isThing = ({ id }: { id?: string }): boolean => id !== undefined && ` ${plain(about)} `.includes(` ${plain(names.get(id) ?? '')} `)
  let left = all
  for (const [way, its] of [[BUT, not], [ONLY, only]] as const) {
    const said = left.map(({ word }) => word).join(' '), found = way.exec(said)
    if (!found) continue
    const from = said.slice(0, found.index).split(' ').filter(Boolean).length, part = left.slice(from, from + found[0].trim().split(' ').length), last = part.at(-1)!, next = left[from + part.length]
    // A name that is in the question too may be a part of the answer: "only the shop", of the shop's page.
    if (part.some(isThing) && !HANDS.test(found[0])) return 'thing'
    if (next && !/[,.;:!…]$/u.test(raw[last.to]!) && next.word !== AT && !WAY_WORDS.has(next.word) && !GOES_ON.test(next.word) && !WHEN.test(next.word)) return 'thing'
    for (const { id } of part) if (id) its.add(id)
    left = [...left.slice(0, from), ...left.slice(from + part.length)]
  }
  const to = whom.filter((id) => !not.has(id) && (!only.size || only.has(id))), isMarked = only.size > 0 || not.size > 0
  if (!to.length || (isMarked && to.length === whom.length)) return undefined
  if (isMarked) {
    const rest = [...new Set(left.map(({ at }) => at))].map((at) => raw[at]).join(' ').replace(/[\s,;:]+$/u, ''), more = afterYes(rest).replace(/^(?:and|và)\s+/iu, '')
    return { only: to, rest: plain(more) === '' || isYesOrNo(rest) || plain(more).split(' ').every((word) => WAY_WORDS.has(word)) ? '' : more.trim() }
  }
  if (all.some(isThing)) return undefined
  const own = whom.map((id) => plain(names.get(id) ?? '')), said = all.map(({ word }) => word).join(' ').replace(/@(?: (?:(?:and|with|và|với) )?@)+/gu, AT)
  return named.length < whom.length && isWayOfYes(said, { asked: nameless(plain(text), own), ...(does && { does: nameless(plain(does), own) }) }) ? { only: whom.filter((id) => named.includes(id)), rest: '', ...(isBack && !HANDS.test(all.map(({ word }) => word).join(' ')) && { isBare: true as const }) } : undefined
}

export interface Asked {
  /** Whom a yes would go to. */
  whom: string[]
  /** All that a yes would be to. */
  text: string
  /** It was read back to them, as it cannot be taken back, and others are about. */
  isBack?: boolean
  /** What the order or the question itself is about, without whom it is for. */
  about?: string
  /** What a yes does, in its own words: who repeats them says yes. */
  does?: string
}
/** A yes or a no that has its agent's name in it, or whom it is for: [heard] is that yes or no. [only]: it is for these alone. [isBare]: with others about they gave the bare names of these to what was
 *  read back for more, and it goes to them at once. */
export interface Taken { heard: string; only?: string[]; isBare?: true }
export function takeByName(heard: string, asked: Asked | undefined, agents: ChiefAgent[]): Taken | undefined {
  if (!asked) return undefined
  // "Mill, yes.", to what Mill Two asks, is of the one that is called just that.
  const called = mentioned(agents, heard).filter((one) => one.score >= NAMED && plain(one.heard) === plain(one.agent.name)).map(({ agent }) => agent.id)
  if (called.length && !called.some((id) => asked.whom.includes(id) || agents.some((one) => asked.whom.includes(one.id) && plain(one.name) === plain(agents.find((its) => its.id === id)!.name)))) return undefined
  const fewer = fewerOf(heard, asked, agents)
  if (fewer === 'thing') return undefined
  const named = fewer ? 'yes' : answerByName(heard, asked.whom, agents) ?? (yesAround(heard, asked, agents) ? 'yes' : undefined)
  // "No, Docs." is of another one.
  if (named === undefined || isNo(named)) return undefined
  return { heard: `${tongueOf(heard) === 'vi' ? 'Ừ' : 'Yes'}${fewer?.rest ? `, ${fewer.rest}` : '.'}`, ...(fewer && { only: fewer.only, ...(fewer.isBare && { isBare: true as const }) }) }
}
