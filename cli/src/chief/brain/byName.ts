/**
 * Where this Pro has heard somebody else within seven days, a yes or a no by itself may be anybody's: "Yeah.", at the next desk, right behind
 * "Print it?". There it counts with the agent's name, "Yes, Shop.", and without it Chief asks for that once. Six days of made-up talk beside
 * colleagues, with the real judge: 36 of others' words went to an agent without this, and none with it (2026-12-30). At home a yes is a yes.
 */
import type { ChiefAgent, Decision } from '../types.js'
import type { Stands } from './brief.js'
import { afterYes, beginsNo, content, isGladYes, isHum, isNo, isQuestion, isYes, isYesOrNo, plain, saysNot, tongueOf, wantsAsked, type Tongue } from './heard.js'
import { agrees_ } from './letgo.js'
import { handles, mentioned, NAMED } from './names.js'
import { namesSaid } from './second.js'
import { questionsIn } from './speech.js'
import { asksToHear, isWayOfYes, WAY_WORDS } from './wayOfYes.js'

/** The name is for the question it was said to: after 8 s of nothing it is asked for, but where it was already: only what is private is asked for again. It takes them a second to say. */
const NAME_MS = 9_000
/** What ends no later than this behind Chief's own "yes, Shop" is that, heard back by the microphone. */
const ECHO_MS = 400
/** More than so many are called all of them. */
const EACH = 2

/** Chief has asked something in what stands before them, also where it went on after its question: "Got a minute? It's about Poster 10.", or how to
 *  confirm it. The one place that says so where others are about. */
export const hasAsked = (before: string, stands: Pick<Stands, 'opens' | 'byName' | 'reads'>): boolean =>
  questionsIn(before) !== '' || [stands.opens, stands.byName, stands.reads].some((one) => one !== undefined)

export const isBareAnswer = (said: string): boolean => isYesOrNo(said) || agrees_(said) || isGladYes(said) || wantsAsked(said) || isHum(said)
/** Nothing that they say beside their yes or no is of what they were asked: "Yes, it is.", "No, mum.". "Yes, print it." is an answer in words of its own. */
export function needsName(heard: string, asks: string, agents: ChiefAgent[]): boolean {
  if (isBareAnswer(heard)) return true
  const rest = afterYes(heard)
  if (rest === heard && !beginsNo(heard)) return false
  const names = new Set(content([...handles(agents).values()].join(' '))), known = new Set(content(asks).filter((word) => !names.has(word)))
  return !content(rest).some((word) => known.has(word))
}

const WHEN = /(?:^| )(?:tomorrow|tonight|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|once|twice|half|slowly|quietly|mai|mốt|tối nay|chiều nay|sáng mai|một nửa|từ từ)(?= |$)/u
/** "Yes, after lunch.", "Yes, but only the small one.": the yes is not all of it, and never goes without the rest. "Yes, mum." is one to somebody. */
export function hasMore(heard: string): boolean {
  const rest = afterYes(heard)
  return rest !== heard && !/^\s*(?:no|nope|nah|không|thôi|chưa)(?!\p{L})/iu.test(heard) && (plain(rest).includes(' ') ? content(rest).length > 0 || WHEN.test(plain(rest)) : WHEN.test(plain(rest)))
}

const TELLS = /^(?:(?:please|just|ok|okay|hãy) )?(?:tell|bảo|nói với|nói|nhắn) (.+)$/u, MANNERS = /(?:^| )(?:please|thanks|thank you|nhé|nha|ạ|đi|luôn|the|agent|to|cho|với|and|và)(?= |$)/gu
/** They want a private one read aloud. */
const READ_OUT = /(?:(?:please )?read (?:it|that)(?: (?:out|aloud|out loud|to me))?|đọc (?:đi|lên|cho nghe|lên đi))$|^(?:read it(?: (?:aloud|to me|out loud))?|đọc (?:đi|cho nghe))(?= )/u
const ALL = /^(.*?) ?(?:all of them|both of them|all|both|tất cả|cả hai)$/u
/** "Yes, Shop.", "Tell Shop yes.", "Shop, yes.", "Ừ, Shop.": the yes or the no in it, where all else of it is the names of just [whom]. A sentence that goes on
 *  about something, or asks, is none. [isToRead]: to a private one "Shop, read it to me" is a yes too: "Yes, Shop is open till six.", "Shop? Yeah, I'll call them." */
export function answerByName(heard: string, whom: string[], agents: ChiefAgent[], isToRead = false): string | undefined {
  if (!whom.length || heard.includes('?') || /[.!…]\s+\S/u.test(heard.trim().replace(/^[^.!…]+[.!…]\s+(?=\S+\s*[.!…]*$)/u, ''))) return undefined
  const all = plain(heard), said = isToRead ? all.replace(READ_OUT, 'yes').replace(/^((?:yes|yeah|ừ|có) .+) yes$/u, '$1') : all, names = handles(agents), is = (rest: string): string | undefined => { const one = rest.replace(MANNERS, ' ').replace(/\s+/gu, ' ').trim(); return one !== '' && (isYes(one) || isNo(one)) ? one : undefined }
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
function yesAround(heard: string, { whom, text, does, isToRead }: Asked, agents: ChiefAgent[]): boolean {
  // To a private one "what does Shop say?" asks for just that.
  if (!whom.length || ((heard.includes('?') || isQuestion(heard)) && !(isToRead && asksToHear(plain(heard))))) return false
  const said = plain(heard), names = handles(agents), own = whom.map((id) => plain(names.get(id) ?? ''))
  // Its name is made of the very words that a yes is.
  if (own.some((name) => !name || name.split(' ').every((word) => WAY_WORDS.has(word)))) return false
  const isWay = (ways: string[], theirs = said): boolean => isWayOfYes(nameless(theirs, ways), { asked: nameless(plain(text), own), ...(does && { does: nameless(plain(does), own) }), ...(isToRead && { isToRead }) })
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
function fewerOf(heard: string, { whom, text, does, about = '', isBack }: Asked, agents: ChiefAgent[], isAmong: boolean): { only: string[]; rest: string; isBare?: true } | 'thing' | undefined {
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
  if (!named.length || named.some((id) => !whom.includes(id))) return undefined
  const only = new Set<string>(), not = new Set<string>(), isThing = ({ id }: { id?: string }): boolean => id !== undefined && ` ${plain(about)} `.includes(` ${plain(names.get(id) ?? '')} `)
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
  const isBare = isAmong && !HANDS.test(all.map(({ word }) => word).join(' '))
  if (all.some(isThing) || (isBare && !isBack)) return undefined
  const own = whom.map((id) => plain(names.get(id) ?? '')), said = all.map(({ word }) => word).join(' ').replace(/@(?: (?:(?:and|with|và|với) )?@)+/gu, AT)
  return named.length < whom.length && isWayOfYes(said, { asked: nameless(plain(text), own), ...(does && { does: nameless(plain(does), own) }) }) ? { only: whom.filter((id) => named.includes(id)), rest: '', ...(isBare && { isBare }) } : undefined
}

/** "Yes, Chief.", "Chief, yes.": the yes or the no in it, where the name is all else that they say. */
function answerToChief(heard: string): string | undefined {
  const said = ` ${plain(heard)} `, rest = said.replace(' chief ', ' ').trim()
  return rest !== said.trim() && !heard.includes('?') && isYesOrNo(rest) ? rest : undefined
}

/** Behind what is read back, or alone behind a question they have just heard. */
export function nameCue(names: string[], tongue: Tongue, isNo_ = false): string {
  const isVi = tongue === 'vi', says = isNo_ ? (isVi ? 'không' : 'no') : isVi ? 'ừ' : 'yes', who = names.length > EACH ? (isVi ? 'tất cả' : 'all of them') : namesSaid(names, tongue)
  return isVi ? `Để xác nhận, nói “${says}, ${who}”.` : `To confirm, say “${says}, ${who}.”`
}

/** They want to hear something: "read me the one about …", "…, đọc đi em". "He asked what it was" tells of it. */
export const HEARS_THAT = /^(?:(?:please|ok|okay|yes|yeah|sure|chief|ừ|ờ|vâng|rồi) )*(?:(?:let me|let s|i want to|i d like to|i would like to) hear|read|tell me about|đọc|nghe|mở|cho (?:anh|chị|em|tôi|mình) nghe)(?= )| (?:đọc|nghe)(?: (?:đi|lên|luôn|thử|với|cho|anh|chị|em|tôi|mình|nghe|nhé|nha|ạ))*$/u
/** They name what [d] is about, all of it: "Mina's pay", of "Pay for Mina". One word of it may be of anything, and so may a topic that another of
 *  [open] has in its own. */
export function namesTopic(words: string, d: Decision, open: Decision[]): boolean {
  const topic = content(d.topic ?? ''), said = new Set(content(words)), hasAll = (all: Set<string>): boolean => topic.every((word) => all.has(word))
  return new Set(topic).size > 1 && hasAll(said) && !saysNot(words) && !open.some((one) => one.id !== d.id && hasAll(new Set(content(one.topic ?? ''))))
}

export interface Asked {
  /** Whom a yes would go to. */
  whom: string[]
  /** To nobody: it is a question of Chief's own, and the name is Chief's. */
  isChiefs?: boolean
  /** All that a yes would be to. */
  text: string
  /** It was read back to them, as it cannot be taken back. */
  isBack?: boolean
  /** What the order or the question itself is about, without whom it is for. */
  about?: string
  /** What a yes does, in its own words: who repeats them says yes. */
  does?: string
  /** When Chief's last word of it was out. Undefined: it is still being said, or nobody has told. */
  over?: number
  /** Chief said "yes, Shop" in it. */
  hasCue: boolean
  /** It is a private one, and a yes reads it aloud. */
  isToRead?: boolean
}
/** How their words are taken where others are about. [heard]: the yes or the no that they gave by name. [isEcho]: they are Chief's own.
 *  [isLate]: they gave it too long after the question, and are asked for it again. [only]: it is for these alone. [isBare]: they said the names and no more. */
export interface Taken { heard?: string; only?: string[]; isBare?: true; needsName?: true; isEcho?: true; isLate?: true }
/** [isAmong]: others are about. At home the name is only no more than a yes. */
export function takeByName(heard: string, at: number, asked: Asked | undefined, agents: ChiefAgent[], isAmong = true): Taken | undefined {
  const fewer = asked && !asked.isChiefs && !asked.isToRead ? fewerOf(heard, asked, agents, isAmong) : undefined
  if (fewer === 'thing') return isAmong && needsName(heard, asked?.text ?? '', agents) ? { needsName: true } : undefined
  const named = fewer ? 'yes' : asked?.isChiefs ? answerToChief(heard) : asked && (answerByName(heard, asked.whom, agents, asked.isToRead) ?? (yesAround(heard, asked, agents) ? 'yes' : undefined))
  // "No, Docs.", at home, is of another one.
  if (named === undefined || !asked || (!isAmong && isNo(named))) return isAmong && needsName(heard, asked?.text ?? '', agents) ? { needsName: true } : undefined
  if (asked.hasCue && (asked.over === undefined || at - asked.over < ECHO_MS)) return { isEcho: true }
  const isVi = tongueOf(heard) === 'vi', isOver = (!asked.hasCue || asked.isToRead) && asked.over !== undefined && at - asked.over > NAME_MS
  return { heard: isNo(named) ? (isVi ? 'Không.' : 'No.') : `${isVi ? 'Ừ' : 'Yes'}${fewer?.rest ? `, ${fewer.rest}` : '.'}`, ...(fewer && { only: fewer.only, ...(fewer.isBare && { isBare: true as const }) }), ...(isAmong && isOver && { needsName: true as const, isLate: true as const }) }
}
