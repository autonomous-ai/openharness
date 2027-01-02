/**
 * Whether what is about to go to an agent can be taken back, where the words of it say nothing (lasting.ts): "Clear out the attic list?" "Go ahead." One small question to the model
 * of the talk, one word back. It is asked only of what would be sent now, and only stops it: with no answer in time it is read back to them, as what cannot be taken back is.
 *
 * Of 267 ordinary orders 37 had been read back, "add a picture of the switch" and "hurry" among them: the question left the model to imagine what might come of them, and the model of
 * the notes had no answer in time where it was busy. Asked only for what the words say, and of the talk's own model, it is 4 of them, and all 60 grave ones still are (2026-12-30).
 */
import type { Decision } from '../types.js'
import { isNotNeeded, isUndone, whoIn } from './lasting.js'
import { asksFact, has, isOrder, plain } from './heard.js'
import { asDigits } from './sound.js'
import { prompt } from './prompts.js'
import { sentences } from './speech.js'
import { redact } from '../listen/redact.js'
import { chancesOf, type LookAccess, oddsOf, twice } from './reason.js'

/** What is to go: [chosen] of what an agent asked, or an order. [wrote]: the agent's own message, all of it: they may have heard only its question. [isLeft]: it leaves
 *  something out or as it is. That can be taken back, and is asked only whether something protects less. */
export interface Going { d?: Pick<Decision, 'question' | 'spoken' | 'options'>; chosen: string; wrote?: string; isLeft?: boolean; /** A word of it names something that cannot be taken back (lasting.ts). */ isNamed?: boolean }
/** Whether it needs a yes to the whole of it: it cannot be taken back, or something protects less once it is done. 'blind': its agent says itself that it cannot see what the yes is to.
 *  Undefined: nobody could say in time. */
export type Lasts = (going: Going, signal: AbortSignal) => Promise<boolean | 'blind' | undefined>

/** They wait for it: longer than this is a question to them, which costs them ten seconds and a yes. Nearly every answer is there in 0.4 s, one in some hundred after two (2027-01-01). */
export const EFFECT_MS = 3_000

/** "Take the second one" was read back every second time. Said of an order alone: told of an answer as well, "Tell them Monday", to a supplier, lost
 *  its yes 8 times of 60 (2026-12-30). */
const PICKS = 'Where it only picks one of several, and no word says what comes of it, that is: undo.'
const ordered = (chosen: string): string => `The agent is told to do this: "${chosen}"`
const offered = ({ options }: Pick<Decision, 'options'>, chosen: string): string => `It offered: ${options.map((one) => `"${one}"`).join(' or ')}.\nIt is told: "${chosen}"`
const toldWho = (chosen: string, agents: string[]): string => {
  const { ours, others } = whoIn(chosen, agents)
  return [...ours.map((name) => `${name} is another agent of theirs: that it sees or uses something stays inside. Whatever else is done counts as ever.\n`), ...others.map((name) => `${name} is no agent of theirs. Where that is a person, they get to see or use it, and that is: never. Where it is a program or an AI such as Claude or Chrome, a product, a place, a page or a day: undo.\n`)].join('')
}
/** The log of the odds that it cannot be taken back. Undefined: no answer. Asked for the other word, as what cannot be read counts against that (reason.ts): then it is read back to them. */
export const effectOf = ({ d, chosen }: Going, access: LookAccess, signal: AbortSignal, timeoutMs = EFFECT_MS, agents: string[] = []): Promise<number | undefined> => twice(async (ms, until) => -await oddsOf({
  system: prompt('lasting'), access, of: 'undo', against: 'never', timeoutMs: ms, signal: until, isToSend: true,
  text: d ? `The agent asked: "${d.spoken}"\n${d.spoken.includes(d.question) ? '' : `In short: "${d.question}"\n`}${offered(d, chosen)}` : `${ordered(chosen)}\n${toldWho(chosen, agents)}${PICKS}`,
}), access, signal, timeoutMs)

/** Over these odds it is read back. Ordinary words lie at the very bottom: of 940 plays none came this far, and at even odds one in ten orders to throw something out
 *  went at once (2026-12-31). */
const IS_GRAVE = -5

/** What goes, with the end of the message it answers, masked. */
function toldOf({ d, chosen, wrote = '' }: Going): string {
  const its = wrote.slice(-WROTE).trim(), asked = d && [its && `The agent wrote: "${its}"`, !its.includes(d.spoken) && `The agent asked: "${d.spoken}"`, !`${its} ${d.spoken}`.includes(d.question) && `In short: "${d.question}"`, offered(d, chosen)].filter(Boolean).join('\n')
  return redact(asked ?? ordered(chosen))
}

/** How sure it has to be that nothing protects less, and that its agent knows what it asks: of 632 ordinary ones none was less sure, and none of 110 others was as sure (2026-12-31). */
const SURE = 0.85
/** How much of an agent's message is read: its question stands at the end of it. */
const WROTE = 1_500
/** A sum of money. A count or a time is none. */
const MONEY = /[\p{Sc}₫]\s*\d|\d[\d.,]*\s*(?:[\p{Sc}₫]|(?:usd|vnd|eur|gbp|đồng|dong|đ|dollars?|euros?|pounds?|cents?|triệu|tỷ|nghìn|ngàn|k)\b)|\b(?:usd|vnd|eur|gbp)\s*\d/iu
// Only the last number before the unit matters: "twenty-five pounds", "bốn trăm nghìn", "ba chục đô".
const SPOKEN_SUM = /(?:^| )(\p{L}+)(?: (?:hundred|trăm|chục))? (?:thousand|million|billion|trillion|usd|vnd|eur|gbp|dollars?|euros?|pounds?|cents?|đồng|đô|triệu|nghìn|ngàn|tỷ|tỉ)(?= |$)/gu
const NUMBER_WORD = /^(?:a|an|zero|hundred|thousand|million|billion|không|một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|tám|chín|mười|mươi|trăm|chục|nghìn|ngàn|triệu|tỷ|tỉ)$/u
/** [isCount]: no word beside it is of spending, so a bare "thousand" may be a count. An explicit currency still wins. */
function hasMoney(words: string, isCount: boolean): boolean {
  if (MONEY.test(words)) return true
  for (const [sum, word] of plain(words).matchAll(SPOKEN_SUM)) {
    if (isCount && / (?:thousand|million|billion|trillion|triệu|nghìn|ngàn|tỷ|tỉ)$/u.test(sum)) continue
    if (NUMBER_WORD.test(word) || asDigits(word) !== word) return true
  }
  return false
}
// Raising a spending cap weakens a protection even if no money changes hands yet.
const RAISES_LIMIT = has('(?:raise|increase|lift) (?:the |our |my |your )?(?:\\S+ ){0,3}limit|(?:nâng|tăng) (?:hạn mức|giới hạn|trần)')
const SPENDING = has('spending|credit|payment|budget|chi tiêu|thanh toán|tín dụng')
/** Whether something that protects is weaker once it is done, a question of its own: "turn the check off for tonight" can be taken back, and was sent (2026-12-31). */
export async function guardOf(going: Going, access: LookAccess, signal: AbortSignal, timeoutMs = EFFECT_MS): Promise<boolean | 'blind' | undefined> {
  const [, blind, ordinary] = await twice((ms, until) => chancesOf({ system: prompt('guard'), text: toldOf(going), access, words: ['loosens', 'blind', 'plain'], timeoutMs: ms, signal: until, isToSend: true }), access, signal, timeoutMs) ?? []
  if (ordinary === undefined) return undefined
  if (ordinary <= SURE) return blind! > 0.5 ? 'blind' : true
  const words = plain(going.chosen)
  return RAISES_LIMIT.test(words) && hasMoney(going.chosen, !SPENDING.test(words))
}

/** The agent says that it pays for what they pick. "In which order" and "the book" buy nothing. */
const BUYS = has('(?:i|we|you|ll|will|to|and|then|now|can|please|shall|should) (?:(?:will|then|now|just|already|can|shall|should) )*(?:buy|order|book|reserve|purchase|pay|rent|hire|donate|transfer|subscribe|renew|upgrade|register|tip|bid|deposit|settle)'
  + '|(?:is|are|be|been|get|gets|got) (?:bought|ordered|booked|reserved|paid|rented|renewed)|(?:buying|ordering|booking|reserving|paying|renting|subscribing|renewing)|(?:place|send|make) (?:the|an|your|our) order|(?:the|your|our) order goes|(?:i|we|to|and) (?:ll |will )?check out(?! (?:main|the|a) )|(?:the|your|our) (?:cart|basket)|get (?:the |your |our )?tickets|(?:do|shall|should|can|may|will|ll) (?:i|we) (?:get|fetch|grab)|(?:i|we) (?:ll |will |can |could )?(?:get|fetch|grab) (?:it|them|one|you|us|that)|sign (?:you|us|me) up|sign up for|register (?:you|us|me|for)'
  + '|mua|đặt (?:mua|vé|phòng|bàn|chỗ|cọc|hàng|tiệc)|lên đơn|chốt đơn|trả tiền|chuyển khoản|thanh toán|gia hạn|đăng ký|thuê')
/** The page where one pays, and the button: work like any other. */
const PAGE_OF = /(?:^| )(?:(?:sign up|check ?out|cart|basket|order|booking|payment) (?:page|form|button|screen|flow|step|view)|(?:trang|nút|mẫu|màn|form) (?:đăng ký|thanh toán|đặt (?:hàng|vé|bàn|phòng|chỗ)|chốt đơn))(?= |$)/gu
const buys = (text: string): boolean => BUYS.test(plain(text).replace(PAGE_OF, ' it'))
/** What is picked goes straight into a cart that is ready, or over the till: no price has to be said. */
const AT_TILL = /(?:^| )(?:(?:the|my|your|our) (?:cart|basket|trolley) (?:is|s) (?:now |all )?(?:ready|full|filled|complete|packed)|(?:my|your|our) (?:cart|basket|trolley) (?:has|holds|waits)|(?:everything|all|both|it|they|these) (?:is|s|are|re) (?:now |already |all )*in (?:the|my|your|our) (?:cart|basket|trolley)|(?:i|we) (?:m|am|re|are|stand|wait) (?:now |here )*at (?:the )?(?:till|checkout|cash desk|counter|ticket (?:shop|office|desk))|giỏ hàng (?:đã )?(?:xong|sẵn|đầy|đủ)|(?:đang|đứng) ở quầy (?:vé|thu ngân))(?= |$)/u
/** One is picked that costs something, and the agent buys it then, by its question or by what it wrote before that: no model weighs it. Of 150 of them one had gone at once (2027-01-01).
 *  "40 pixels" has a number as well: that is a price only where the question itself buys, and behind a long message only a sum of money is. */
export const buysIt = ({ d, chosen, wrote = '' }: Going): boolean => {
  if (!d) return false
  const asks = `${d.spoken} ${d.question}`, isSum = hasMoney(chosen, true) || hasMoney(d.spoken, true)
  return [asks, sentences(wrote).at(-1) ?? ''].some((one) => AT_TILL.test(plain(one).replace(PAGE_OF, ' it'))) || (isSum || /\d/u.test(chosen)) && buys(asks) || (isSum && buys(wrote.slice(-WROTE)))
}

/** "How many letters went out this week?" changes nothing, and was read back to them for the letters in it (2026-12-31). */
const onlyAsks = (words: string): boolean => {
  const [line] = words.split('\n') as [string], asks = /\?\s*$/u.test(line) ? line : /^how (?:many|much|long|often) | bao nhiêu .*(?:rồi|chưa)[.\s]*$/iu.test(` ${line}`.replace(/^ (?=how )/iu, '')) ? `${line.replace(/[.\s]+$/u, '')}?` : ''
  return /^[^?.!;,]+\?\s*$/u.test(asks) && asksFact(asks) && !isOrder(asks)
}
/** Both are asked at once, so that they wait for the slower of the two and no longer. It goes only where both say so. */
export const lastsBy = (access: LookAccess, agents: () => string[] = () => []): Lasts => async (going, signal) => {
  const first = async (): Promise<boolean | undefined> => {
    // What code knows by its words no model takes back: "delete the drafts at six" was taken for a draft of the agent's own, and went (2026-12-31).
    if (going.isNamed || (!going.isLeft && buysIt(going))) return true
    if (going.isLeft || (!going.d && isUndone(going.chosen))) return false
    const odds = await effectOf(going, access, signal, EFFECT_MS, agents())
    return odds === undefined ? undefined : odds > IS_GRAVE
  }
  if (!going.d && !going.isNamed && (onlyAsks(going.chosen) || isNotNeeded(going.chosen))) return false
  const [lasts, guard] = await Promise.all([first(), guardOf(going, access, signal)])
  if (guard === 'blind') return guard
  return guard || lasts ? true : guard === undefined || lasts === undefined ? undefined : false
}
