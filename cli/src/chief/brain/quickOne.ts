/**
 * One question alone is put to them at once, as a colleague would ("Quick one from Shop: keep the old prices, or raise them?"): "Got a minute?" first cost a turn (the product owner,
 * 2027-01-01). Only what fits one sentence with every way to answer it, and what anybody near may hear. Whether somebody is near is the moment's and the room's to tell (talk.ts).
 */
import { cannotBeUndone } from '../decide/final.js'
import type { Decision } from '../types.js'
import { content, plain, tongueOf, type Tongue } from './heard.js'
import { isNotAloud } from './notAloud.js'
import { bareOption, INSIDE, isUntold, sentences, TOLD } from './speech.js'

/** So many words at most. Vietnamese writes a word in two. */
const WORDS: Record<Tongue, number> = { en: 15, vi: 25 }
/** Their own money, their health and those near to them: no agent is told of it with an order that only points. */
const OF_THEMSELVES = [
  'salar(?:y|ies)|wages?|payroll|debts?|loans?|mortgages?|overdraft|lương|lương hưu|nợ|vay|thế chấp',
  'medicines?|medication|doctors?|dentists?|clinics?|hospitals?|therap(?:y|ist|ists)|diagnos(?:is|es)|sickness|illness|surgery|pregnan(?:t|cy)|symptoms?|blood|cancer|hiv|surgeons?|depress(?:ion|ed)|anxiety|diabetes',
  'trầm cảm|lo âu|xét nghiệm|thuốc|bác sĩ|nha sĩ|phòng khám|bệnh|bệnh viện|ốm|phẫu thuật|mang thai|có thai',
  'wife|husband|girlfriend|boyfriend|divorce|lawyers?|lawsuits?|laid off|lay ?offs?|affair|confidential|vợ|chồng|chia tay|ly hôn|luật sư|sa thải|đuổi việc|riêng tư|bí mật',
].join('|')
/** These are as often of the work, "the health check", "the insurance page": of themselves only where "my" or "your" stands right before. */
const OWN_ONLY = 'health|medical|insurance|savings|pensions?|allerg(?:y|ies)|bank|accounts?|balances?|rent|tax(?:es)?|income|weight|tests? results?'
const OWN = new RegExp(`(?:^| )(?:${OF_THEMSELVES}|(?:my|your) (?:\\p{L}+ )?(?:${OWN_ONLY}))(?= |$)`, 'u')
export const isOfThemselves = (text: string): boolean => OWN.test(plain(text))
/** Money of their own, their health, and what is between them and others: nobody near is to hear of it. In doubt it is private, as they are only asked for a minute then. */
const PRIVATE = new RegExp(`(?:^| )(?:${[
  'salar(?:y|ies)|wages?|payroll|bonus(?:es)?|raises? for|debts?|loans?|mortgages?|rent|tax(?:es)?|bank|accounts?|balances?|savings|invest(?:ment|ments|ors?)|insurance|credit cards?|income|invoices?|budgets?',
  'money|cash|dollars?|euros?|pounds|bucks|wir(?:e|ing)|order(?:ing)?|renew(?:al)?|upgrade|subscri(?:be|ption)|bid|lend|borrow|overdraft|credit|pensions?|paid|cheaper|sell(?:ing)?|book(?:ing)?|donat(?:e|ion|ions)|tiền|đô|bán|đặt (?:vé|phòng|chỗ)|lương hưu',
  // What goes out to others, or takes the place of something.
  'go(?:es|ing)? live|live (?:now|today|tonight)|roll(?:s|ed|ing)? out|rollout|submit|apply|accept|tweet|text (?:him|her|them|mom|mum|dad|the)|call (?:him|her|them|mom|mum|dad|the)|reply|replies|answer (?:him|her|them)|customers?|clients?|replac(?:e|es|ing)|swap(?:s|ping)?|thay|trả lời|khách|nộp|lên sóng',
  'health|medical|medicines?|medication|doctors?|dentists?|clinics?|hospitals?|therap(?:y|ist|ists)|diagnos(?:is|es)|sick|sickness|ill|illness|pills?|surgery|pregnan(?:t|cy)|symptoms?|blood|cancer|hiv|surgeons?|nurses?|depress(?:ion|ed)|anxiety|anxious|weight|diet|diabetes|allerg(?:y|ies)|tests? results?',
  'hir(?:e|es|ing)|quit|resign|fired?|ex|wife|husband|girlfriend|boyfriend|dump|break up|fire (?:him|her|them)|firing|lay ?offs?|laid off|divorce|lawyers?|lawsuits?|police|court|affair|personal|private|confidential|secrets?',
  'lương|thưởng|nợ|vay|thế chấp|tiền thuê|thuế|ngân hàng|tài khoản|số dư|tiết kiệm|đầu tư|bảo hiểm|thẻ tín dụng|thu nhập|hoá đơn|hóa đơn|ngân sách',
  'sức khỏe|sức khoẻ|trầm cảm|lo âu|cân nặng|giảm cân|y tá|xét nghiệm|tuyển|nghỉ việc|vợ|chồng|chia tay|y tế|thuốc|bác sĩ|nha sĩ|phòng khám|bệnh|bệnh viện|ốm|phẫu thuật|mang thai|có thai|sa thải|đuổi việc|ly hôn|luật sư|kiện|công an|riêng tư|bí mật',
].join('|')})(?= |$)`, 'u')
/** What a plain no says of itself. */
const NOTHING_DONE = new Set(content('leave keep wait skip take do'))

/** Its question as they would hear it at once, in [tongue]: undefined where it is more than that, or not for everybody's ears. */
export function aloudOf(d: Decision, tongue: Tongue): string | undefined {
  if (d.warning || d.isAtKeyboard || d.isPlan || d.also?.length || d.kind === 'idea' || isUntold(d)) return undefined
  const text = d.spoken.replace(TOLD, '').trim()
  if (sentences(text).length !== 1 || !text.endsWith('?') || text.split(/\s+/u).length > WORDS[tongue] || tongueOf(text, tongue) !== tongue) return undefined
  const known = new Set(content(text))
  // A bare yes or no to it says nothing that it has not asked.
  const isIn = (option: string, at: number): boolean => { const own = content(bareOption(option)); return at === d.yes || at === d.no ? own.every((word) => known.has(word) || NOTHING_DONE.has(word)) : own.length > 0 && own.every((word) => known.has(word)) }
  if (!d.options.length || !d.options.every(isIn)) return undefined
  const all = [d.question, d.spoken, d.topic ?? '', ...d.options]
  return cannotBeUndone(d) || isNotAloud(...all) || all.some((one) => PRIVATE.test(plain(one))) ? undefined : text
}

/** How it is put to them: the first words let them turn to it. [isAgain]: they know that it waits. */
export function quickSaid(who: string, asks: string, isAgain: boolean, tongue: Tongue): string {
  const whole = asks.replace(/^\p{Ll}/u, (first) => first.toUpperCase())
  if (isAgain) return `${who} ${tongue === 'vi' ? 'vẫn cần câu trả lời' : 'still needs an answer'}. ${whole}`
  const lead = tongue === 'vi' ? `${who} hỏi nhanh` : `Quick one from ${who}`
  return asks.includes(':') ? `${lead}. ${whole}` : `${lead}: ${asks.replace(INSIDE, (first) => first.toLowerCase())}`
}
