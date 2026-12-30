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
 *  [isLate]: they gave it too long after the question, and are asked for it again. */
export interface Taken { heard?: string; needsName?: true; isEcho?: true; isLate?: true }
/** [isAmong]: others are about. At home the name is only no more than a yes. */
export function takeByName(heard: string, at: number, asked: Asked | undefined, agents: ChiefAgent[], isAmong = true): Taken | undefined {
  const named = asked?.isChiefs ? answerToChief(heard) : asked && (answerByName(heard, asked.whom, agents, asked.isToRead) ?? (yesAround(heard, asked, agents) ? 'yes' : undefined))
  // "No, Docs.", at home, is of another one.
  if (named === undefined || !asked || (!isAmong && isNo(named))) return isAmong && needsName(heard, asked?.text ?? '', agents) ? { needsName: true } : undefined
  if (asked.hasCue && (asked.over === undefined || at - asked.over < ECHO_MS)) return { isEcho: true }
  const isVi = tongueOf(heard) === 'vi', isOver = (!asked.hasCue || asked.isToRead) && asked.over !== undefined && at - asked.over > NAME_MS
  return { heard: isNo(named) ? (isVi ? 'Không.' : 'No.') : isVi ? 'Ừ.' : 'Yes.', ...(isAmong && isOver && { needsName: true as const, isLate: true as const }) }
}
