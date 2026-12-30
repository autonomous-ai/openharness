import { createHash } from 'node:crypto'
import type { ChiefAgent, Decision } from '../types.js'
import { namesIn } from './could.js'
import { COMMON, has, isClauseOpener, plain, type Tongue } from './heard.js'
import { project } from './names.js'
import { asDigits } from './sound.js'
import { stamp } from './page.js'
import type { News } from './report.js'

/** A sum can be private even when a look marked the rest public. A count or a time is not a sum. */
const MONEY = /[\p{Sc}₫]\s*\d|\d[\d.,]*\s*(?:[\p{Sc}₫]|(?:usd|vnd|eur|gbp|đồng|dong|đ|dollars?|euros?|pounds?|cents?|triệu|tỷ|nghìn|ngàn|k)\b)|\b(?:usd|vnd|eur|gbp)\s*\d/iu
// Only the last number before the unit matters: "twenty-five pounds", "bốn trăm nghìn", "ba chục đô".
const SPOKEN_SUM = /(?:^| )(\p{L}+)(?: (?:hundred|trăm|chục))? (?:thousand|million|billion|trillion|usd|vnd|eur|gbp|dollars?|euros?|pounds?|cents?|đồng|đô|triệu|nghìn|ngàn|tỷ|tỉ)(?= |$)/gu
const NUMBER_WORD = /^(?:a|an|zero|hundred|thousand|million|billion|không|một|mốt|hai|ba|bốn|tư|năm|lăm|sáu|bảy|tám|chín|mười|mươi|trăm|chục|nghìn|ngàn|triệu|tỷ|tỉ)$/u
export function hasMoney(words: string): boolean {
  if (MONEY.test(words)) return true
  for (const [, word] of plain(words).matchAll(SPOKEN_SUM)) {
    if (NUMBER_WORD.test(word) || asDigits(word) !== word) return true
  }
  return false
}

const SUBJECT = has('pay(?:s|ing|roll|ment|ments|check|slip)?|salar(?:y|ies)|wages?|bonus(?:es)?|'
  + 'health|medical|doctors?|clinics?|hospitals?|diagnos(?:is|es)|surgery|medicine|medication|prescriptions?|lab results?|passwords?|passcodes?|home address|'
  + 'lương|thưởng|tiền công|sức khỏe|sức khoẻ|bệnh|bác sĩ|khám|chẩn đoán|phẫu thuật|xét nghiệm|thuốc|mật khẩu|địa chỉ nhà')
const FILE = /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}_-]+\.)+[a-z\d]{1,8}(?![\p{L}\p{N}])/giu
const PARTY = has('customers?|clients?|contracts?|deals?|agreements?|khách hàng|hợp đồng|thỏa thuận|thoả thuận')
// A heading keeps its capital inside the question: "Use Blue cover?".
const LABEL = new Set(('blue green red white black button menu map poster new old draft photo edit open print save page layout time '
  + 'tựa bố giao màu nút ảnh trang tiêu bản hình đổi mở in lưu').split(' '))

function namesSomeone(text: string, known: Set<string>): string[] {
  const words = text.normalize('NFC').replace(FILE, '')
  // A capital after a break can begin an action or name its subject.
  const names = words.split(/[:.?]\s+/u).flatMap((clause, index) => {
    const inside = namesIn(clause)
    const first = index > 0 ? /^(\p{Lu}[\p{L}\p{N}]+)/u.exec(clause)?.[1] : undefined
    if (!first) return inside
    const word = plain(first)
    return isClauseOpener(word) || NUMBER_WORD.test(word) || asDigits(word) !== word ? inside : [first, ...inside]
  })
  const owner = /^\s*(\p{Lu}\p{L}+)[’']s\b/u.exec(words)?.[1]
  if (owner) names.push(owner)
  return names.filter(name => {
    const word = plain(name)
    return !COMMON.has(word) && !LABEL.has(word) && !known.has(word)
  })
}

type Matter = Pick<Decision, 'agent' | 'message' | 'topic' | 'question' | 'spoken' | 'order' | 'warning' | 'facts' | 'options' | 'isPrivate' | 'checkedNames'>

/** Only a doubtful name can be cleared. A change of words needs a new judgment, also on another computer. */
function privacy(d: Matter, agents: ChiefAgent[], reviewing = false, disagree = false): boolean | { names: string[]; key: string; words: string[]; particular: boolean } {
  if (d.isPrivate === true && !disagree) return true
  const w = d.warning
  const words = [d.topic, d.question, d.spoken, d.order, w?.action, w?.did, w?.against, w?.plan, ...d.options, ...d.facts]
    .filter((s): s is string => !!s)
  if (words.some(s => hasMoney(s) || SUBJECT.test(plain(s)))) return true
  // Old public choices predate the extra question. Do not start a new check every time a row is read.
  if (!reviewing && d.isPrivate === false && !d.checkedNames) return false
  const known = new Set(agents.flatMap(a => plain(a.name + (a.id === d.agent ? ' ' + project(a) : '')).split(' ')))
  const topic = d.topic && !/[’']s\b/u.test(d.topic) ? d.topic.replace(/^\s*\S+\s*/u, '') : d.topic
  const names = [...new Set([topic, d.question, d.spoken].flatMap(s => s ? namesSomeone(s, known) : []))]
  const particular = d.isPrivate !== undefined && words.some(s => PARTY.test(plain(s)))
  const disputed = disagree && words.some(s => s.match(FILE) || /\p{N}/u.test(s))
  if (d.isPrivate === true && !disputed) return true
  if (!names.length && !particular && !disputed) return false
  // Message numbers are local. Facts can be added later, and the money and subject checks above still apply to them.
  const key = createHash('sha256').update(JSON.stringify([d.agent, d.topic, d.question, d.spoken, d.order, w, d.options, names])).digest('hex')
  return d.checkedNames === key ? false : { names, key, words, particular }
}

export function privateRow(d: Decision, agents: ChiefAgent[]): boolean {
  return privacy(d, agents) !== false
}

export async function checkNames(d: Matter, agents: ChiefAgent[], ask: ((question: string) => Promise<string>) | undefined, disagree: boolean): Promise<Pick<Matter, 'isPrivate' | 'checkedNames'>> {
  const check = privacy(d, agents, true, disagree)
  if (typeof check === 'boolean') return { isPrivate: check }
  if (!ask || check.names.length > 8) return { isPrivate: true }
  const names = check.names.map(n => JSON.stringify(n)).join(' or ')
  const question = check.particular || !names ? 'Is this about one particular customer, client, deal or contract, or a person? yes / no / unsure'
    : `Is ${names} a person, a customer, a company or a deal here? yes / no / unsure`
  const text = [question, ...check.words].join('\n')
  const end = Date.now() + 10_000
  let answer = await ask(text).catch(() => '')
  if (!answer.trim() && Date.now() < end) answer = await ask(text).catch(() => '')
  return answer.trim().toLowerCase() === 'no' ? { isPrivate: false, checkedNames: check.key } : { isPrivate: true }
}

/** Never "check the screen": what is private is offered aloud, and a yes hears it (anh Dee, 2026-12-30: always voice, never UI). */
const HEAR: Record<Tongue, string> = { en: 'Want to hear it?', vi: 'Nghe luôn nhé?' }, DETAILS: Record<Tongue, string> = { en: 'Want the details?', vi: 'Nghe chi tiết nhé?' }
export const screenQuestion = (who: string, tongue: Tongue): string => tongue === 'vi'
  ? who + ' có câu hỏi. ' + HEAR.vi
  : who + ' has a question for you. ' + HEAR.en
/** Several of them in one breath, with one question behind them. */
export const screenAll = (notices: string[], tongue: Tongue): string => notices.length < 2 ? notices.join('')
  : [...notices.map(one => [HEAR[tongue], DETAILS[tongue]].reduce((said, ask) => said.endsWith(ask) ? said.slice(0, -ask.length).trim() : said, one)), HEAR[tongue]].join(' ')

export const tappedPrivate = (tongue: Tongue): string => tongue === 'vi'
  ? "Đã hiện trên màn hình. Muốn Chief đọc to thì nói 'đọc đi'."
  : "It's on screen. To hear it out loud, say 'read it to me.'"

export function screenWarning(d: Decision, who: string, tongue: Tongue): string {
  const did = d.warning?.did
  const time = did ? did.match(/\b\d{1,2}:\d{2}\b/u)?.[0] : d.due ? stamp(d.due).slice(-5) : undefined
  const when = tongue === 'vi' ? time?.replace(':', ' giờ ') : time
  const text = did
    ? tongue === 'vi' ? (when ? 'Lúc ' + when + ', ' : '') + who + ' đã làm trái lời dặn.'
      : (when ? 'At ' + when + ', ' : '') + who + ' went against your instructions.'
    : tongue === 'vi' ? 'Việc ' + who + ' định làm' + (when ? ' lúc ' + when : '') + ' trái với lời dặn trước đó.'
      : who + "'s plan" + (when ? ' for ' + when : '') + ' goes against your instructions.'
  return text + ' ' + HEAR[tongue]
}

export function screenNews(who: string, news: News, tongue: Tongue): string {
  if (news.how !== 'done') return who + (tongue === 'vi' ? ' có tin mới. ' : ' has news. ') + HEAR[tongue]
  return who + (tongue === 'vi' ? ' làm xong rồi. ' : ' finished. ') + DETAILS[tongue]
}
