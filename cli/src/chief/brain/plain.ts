/**
 * Whether an agent has their word, or did what they ordered: what they ask is so plain that no model is needed for it, and the answer is made from what was
 * sent and what the agent wrote since.
 */
import type { ChiefAgent, ChiefState } from '../types.js'
import { content, plain, tongueOf, type Tongue } from './heard.js'
import { mentioned, NAMED } from './names.js'
import { arrivedSaid, sayable, sentences } from './speech.js'

const either = (words: string): string => `(?:${words})`
/** One of [words] stands in a text, as a word of its own. */
const has = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{M}'])${either(words)}(?![\\p{L}\\p{M}'])`, 'iu')

const HESITATES = /(?<![\p{L}\p{M}'])(?:u+h+|u+m+|e+r+m*|h+m+|ừm+|ờm*|ơ+)(?![\p{L}\p{M}'])[,.…]*/giu
const clean = (heard: string): string => heard.normalize('NFC').replace(/[‘’]/g, '\'').replace(/[“”]/g, '"').replace(HESITATES, ' ').replace(/\s+/g, ' ').trim()

/** Words of theirs that went to an agent. */
export interface SentTo { agent: string; at: string; words: string; ok: boolean; held?: boolean }

const whole = (words: string): RegExp => new RegExp(`^${either(words)}$`, 'u')
const IT = '(?:it|they|he|she|them|him|her)', NÓ = '(?:nó|tụi nó|bọn nó|bên đó|đứa đó|con đó)'
const YET = '(?: (?:yet|already|now|then|right|by now|so far|back))*', CHƯA = '(?:chưa|không|rồi hả|rồi à|rồi phải không|rồi đúng không|hả)'
/** They ask whether it has their words, or what it wrote. */
const HAS_IT = whole([
  `(?:does|do|did|has|have) ${IT} (?:have|get|got|gotten|receive|received|hear|heard|know|see|seen|read|understand|understood)(?: (?:it|that|this|them|me|about it|(?:the|my) (?:message|order|words|note)))?${YET}`, `did (?:it|that|this|(?:the|my) (?:message|order|note)) (?:get|go|come|make it)(?: (?:through|there|over))*(?: to ${IT})?${YET}`, `${IT} (?:has|got) it right`,
  `(?:was|were|has|have|is) ${IT} (?:been )?told(?: (?:it|that|about it))?${YET}`, `(?:has|have|did|does) ${IT} (?:answer|answered|reply|replied|respond|responded|react|reacted|write|written|say|said|come|got|get)(?: (?:anything|something|back|to (?:me|it|that)|about it))*${YET}`,
  `(?:(?:is|was) there |do we have |(?:(?:did|have) you )?(?:get|got|hear|heard) )?(?:(?:(?:any|an|a|no) (?:answer|reply|response|word|news|reaction)|anything|something|nothing|back)${YET} )?from ${IT}${YET}`, `what (?:did|does|has|is) ${IT} (?:say|said|saying|answer|answered|reply|replied|write|written)(?: (?:to (?:me|it|that)|about it))?${YET}`,
  `${NÓ} (?:đã |có )?(?:nhận|nhận được|biết|nghe|nghe được|hiểu|thấy|đọc)(?: (?:tin|được|nó|tin nhắn|cái đó|chuyện đó))* ${CHƯA}`, `(?:${NÓ} (?:đã |có )?(?:nhắn|viết|nói|báo)|(?:${NÓ} )?(?:đã |có )?(?:trả lời|phản hồi))(?: (?:gì|lại|được|cho anh|anh))* ${CHƯA}`, `${NÓ} (?:vẫn )?(?:chưa|không) (?:nhận|nhận được|trả lời|phản hồi|nghe)(?: (?:gì|lại|được))* (?:hả|à|sao)`, `${NÓ} (?:trả lời|viết|nói|nhắn)(?: lại)? (?:gì|sao|thế nào)`,
].join('|'))
/** Of these, what it says by itself, whether or not it was told anything. */
const WROTE_IT = whole([
  `what (?:did|does|has|is) ${IT} (?:say|said|saying|write|written)(?: (?:to (?:me|it|that)|about it))?${YET}`, `(?:has|have|did|does) ${IT} (?:write|written|say|said)(?: (?:anything|something|back|to (?:me|it|that)|about it))*${YET}`,
  `(?:(?:is|was) there |do we have |(?:(?:did|have) you )?(?:get|got|hear|heard) )?(?:(?:any|a|no) (?:word|news)|anything|something|nothing)${YET} from ${IT}${YET}`, `${NÓ} (?:viết|nói|nhắn)(?: lại)? (?:gì|sao|thế nào)`,
].join('|'))
/** They ask whether it was told, and the last of it is what. */
const TOLD_IT = new RegExp(`^(?:(?:did|have) you (?:tell|told|ask|asked|message|messaged|write|written)(?: to)? ${IT}(?: (?:not )?(?:to|that) (?<en>.+?))?${YET}|(?:em |đã |em đã )?(?:bảo|nhắn|nói|báo|kêu|dặn)(?: cho| với)? ${NÓ}(?: (?:là )?(?<vi>.+?))? ${CHƯA})$`, 'u')
/** They ask whether it did something, the last of it being what. */
const DID_IT = new RegExp(`^(?:(?:did|has|have|is|are|was|were) ${IT} (?:all )?(?<en>.+?)${YET}|${NÓ} (?:đã |có )?(?<vi>.+?) ${CHƯA}|${NÓ} (?:vẫn )?(?:chưa|không) (?<no>.+?) (?:hả|à|sao)|(?<done>(?:${IT} |all )?(?:done|finished|ready) yet|(?:làm )?xong ${CHƯA}))$`, 'u')
/** Done or being done, whatever it was. */
const DONE = whole('do it|done it|done|finished|finish|ready|complete|completed|work|worked|working|running|going|busy|at work|on it|at it|manage|managed|xong|xong việc|làm|làm xong|làm được|làm theo|hoàn thành')
const HALT = '(?:stop|stopped|wait|waited|waiting|pause|paused|hold|dừng|dừng lại|ngưng|ngưng lại|nghỉ|chờ|đợi)', HALTS = whole(HALT), TO_HALT = has(HALT)
/** Words that change nothing of what is asked. */
const REALLY = / (?:really|actually|even|ever|finally|just|still|thật|thiệt|hẳn|thật sự)(?= )/gu

const near = (a: string, b: string): boolean => { const least = Math.min(a.length, b.length), same = least >= 5 ? least - 1 : least; return a === b || (least >= 3 && Math.abs(a.length - b.length) <= 4 && a.slice(0, same) === b.slice(0, same)) }
/** [what] says something, and each word of it that does is in [words]. */
const isOf = (what: string, words: string): boolean => { const known = content(words), said = content(what); return said.length > 0 && said.every((word) => known.some((one) => near(word, one))) }

/** The agents whose doing they ask about: whether they have it, answered it or did it. Those they name, or else those that the
 *  last of [sent] went to. Nothing: they ask something else, or of something else than what was sent. */
export const asksDone = (heard: string, agents: ChiefAgent[], sent: readonly SentTo[]): string[] | undefined => whetherDone(heard, agents, sent)?.whom
/** The same, and whether they ask if it was done, and not only if it has their word. */
export function whetherDone(heard: string, agents: ChiefAgent[], sent: readonly SentTo[]): { whom: string[]; isDid: boolean } | undefined {
  let said = ` ${plain(clean(heard)).replace(/(?<=^| )(did|has|have|is|are|was|were|does)n t(?= )/g, '$1')} `.replace(REALLY, '')
  // Where a name stands nothing else could: what is around it has to be the question.
  const names = mentioned(agents, said).filter((one) => one.score >= NAMED), ids: string[] = []
  const isVi = tongueOf(said) === 'vi', it = isVi ? 'nó' : 'it'
  for (const { heard: name } of names) {
    const same = names.filter((one) => one.heard === name)
    if (same.length > 1) return undefined
    if (!said.includes(` ${name} `)) continue
    said = said.replace(` ${name} `, ` ${it} `)
    ids.push(same[0].agent.id)
  }
  const one = said.trim().replace(/(?:^|(?<= ))(?:the|my|our|con|thằng|đứa|bên|cái) (?=(?:it|nó)(?: |$))/gu, '').replace(/(?<=(?:^| )(?:it|nó)) (?:agent|one|guy|session|bot)(?= |$)/gu, '').replace(/(?:it|nó)(?: (?:and|và|với) (?:it|nó))+/gu, it)
    .replace(/^(?:(?:and|so|ok|okay|hey|chief|well|but|then|vậy|thế|à|ờ|rồi|chief ơi|em ơi) )+/u, '').replace(/(?: (?:em|vậy|thế|nhỉ|ạ|chief|please|do you know))+$/u, '')
  const last = sent.at(-1)
  // "It" beside a name is what was said to it.
  const whom = ids.length ? ids : last ? sent.filter(({ at }) => at === last.at).map(({ agent }) => agent) : []
  if (!whom.length) return undefined
  // What it wrote is no answer of an order that it never had: "what did Docs say?" "Docs wasn't told."
  if (HAS_IT.test(one)) return WROTE_IT.test(one) && whom.some((id) => !sent.some(({ agent }) => agent === id)) ? undefined : { whom, isDid: false }
  const told = TOLD_IT.exec(one)?.groups, did = told ? undefined : DID_IT.exec(one)?.groups
  if (!told && !did) return undefined
  const what = told ? told.en ?? told.vi ?? '' : did!.en ?? did!.vi ?? did!.no ?? 'done'
  if (told && !what) return { whom, isDid: false }
  // One that was never told anything has only that for an answer, and it is none to "is Site done".
  return whom.every((id) => {
    const its = sent.findLast(({ agent }) => agent === id)?.words
    return its === undefined ? told !== undefined || HALTS.test(what) : (!told && DONE.test(what)) || (HALTS.test(what) && TO_HALT.test(its)) || isOf(what, its)
  }) ? { whom, isDid: !told } : undefined
}

/** What is known of an agent that they ask about. */
export interface Since {
  /** As it is called. */
  who: string
  state: ChiefState
  /** What became of the last words to it. Left out: none were sent. */
  sent?: { ok: boolean; held?: boolean }
  /** The last thing it wrote since. */
  wrote?: string
}

const WROTE = 110
const IS: Record<ChiefState, Record<Tongue, string>> = {
  working: { en: 'It is at work.', vi: 'Nó đang làm.' }, idle: { en: 'It is not at work.', vi: 'Nó đang nghỉ.' }, asking: { en: 'It asks you something now.', vi: 'Nó đang hỏi.' },
  failed: { en: 'It stopped on a failure.', vi: 'Nó dừng vì lỗi.' }, stopped: { en: 'It is closed.', vi: 'Nó đã đóng.' }, gone: { en: 'It is closed.', vi: 'Nó đã đóng.' },
}

/** Whether each has it, and what it wrote since: made from what is known, with nothing guessed. [isDid]: they ask whether it did it, and
 *  hear that first. "Did Cleaner stop?" got "Cleaner has it, and is at work." (2026-12-29). */
export function sinceSaid(all: readonly Since[], tongue: Tongue, isDid = false): string {
  const isVi = tongue === 'vi', join = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${isVi ? 'và' : 'and'} ${names.at(-1)}`)
  const same = new Map<string, Since[]>()
  for (const one of all) { const key = JSON.stringify([one.sent, one.state, one.wrote]); same.set(key, [...same.get(key) ?? [], one]) }
  return [...same.values()].map((some) => {
    const [{ sent, state, wrote }] = some, names = some.map(({ who }) => who), who = join(names), isOne = names.length === 1
    if (!sent) return isVi ? `Chưa nhắn gì cho ${who}. ${IS[state].vi}` : `${who} ${isOne ? 'wasn\'t' : 'weren\'t'} told. ${isOne ? IS[state].en : IS[state].en.replace(/^It is/, 'They are').replace(/^It asks/, 'They ask').replace(/^It/, 'They')}`
    if (!sent.ok || sent.held) return arrivedSaid({ who: names, how: sent.ok ? 'held' : 'not' }, tongue)
    const first = sentences(sayable(wrote ?? '', 400))[0] ?? '', short = first.length <= WROTE ? first : `${first.slice(0, WROTE - 1).replace(/\s+\S*$/, '')}…`
    const has = isVi ? `${who} nhận rồi` : `${who} ${isOne ? 'has' : 'have'} it`
    if (short) return `${has}, ${isVi ? 'và viết' : 'and wrote'}: ${/[.!?…]$/.test(short) ? short : `${short}.`}`
    if (state === 'asking') return isVi ? `${has}, và đang hỏi lại.` : `${has}, and ${isOne ? 'asks' : 'ask'} you something now.`
    if (isDid) {
      const isAtIt = state === 'working', your = isVi ? '' : `${who} ${isOne ? 'has' : 'have'} your word`
      return isVi ? `${isAtIt ? '' : 'Chưa thấy. '}${has}, ${isAtIt ? 'vẫn đang làm' : 'chưa viết gì thêm'}.` : isAtIt ? `${your}, and ${isOne ? 'is' : 'are'} still at work.` : `Not that I know. ${your}, and ${isOne ? 'hasn\'t' : 'haven\'t'} written since.`
    }
    if (state === 'working') return isVi ? `${has}, đang làm.` : `${has}, and ${isOne ? 'is' : 'are'} at work.`
    return isVi ? `${has}, chưa viết gì thêm.` : `${has}, and ${isOne ? 'hasn\'t' : 'haven\'t'} written since.`
  }).join(' ')
}
