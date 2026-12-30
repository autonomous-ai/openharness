import type { ChiefAgent, Decision } from '../types.js'
import { namesIn } from './could.js'
import { COMMON, has, plain, type Tongue } from './heard.js'
import { project } from './names.js'
import { stamp } from './page.js'
import type { News } from './report.js'

/** A sum can be private even when a look marked the rest public. A count or a time is not a sum. */
const MONEY = /[\p{Sc}₫]\s*\d|\d[\d.,]*\s*(?:[\p{Sc}₫]|(?:usd|vnd|eur|gbp|đồng|dong|đ|dollars?|euros?|pounds?|cents?|triệu|tỷ|nghìn|ngàn|k)\b)|\b(?:usd|vnd|eur|gbp)\s*\d/iu
export const hasMoney = (words: string): boolean => MONEY.test(words)

const SUBJECT = has('pay(?:s|ing|roll|ment|ments|check|slip)?|salar(?:y|ies)|wages?|bonus(?:es)?|'
  + 'health|medical|doctors?|clinics?|hospitals?|diagnos(?:is|es)|surgery|medicine|medication|prescriptions?|lab results?|passwords?|passcodes?|home address|'
  + 'lương|thưởng|tiền công|sức khỏe|sức khoẻ|bệnh|bác sĩ|khám|chẩn đoán|phẫu thuật|xét nghiệm|thuốc|mật khẩu|địa chỉ nhà')
const FILE = /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}_-]+\.)+[a-z\d]{1,8}(?![\p{L}\p{N}])/giu
// A heading keeps its capital inside the question: "Use Blue cover?".
const LABEL = new Set(('blue green red white black button menu map poster new old draft photo edit open print save page layout time '
  + 'tựa bố giao màu nút ảnh trang tiêu bản hình đổi mở in lưu').split(' '))

function namesSomeone(text: string, known: Set<string>): boolean {
  const words = text.normalize('NFC').replace(FILE, '')
  const names = namesIn(words)
  const owner = /^\s*(\p{Lu}\p{L}+)[’']s\b/u.exec(words)?.[1]
  if (owner) names.push(owner)
  return names.some(name => {
    const word = plain(name)
    return !COMMON.has(word) && !LABEL.has(word) && !known.has(word)
  })
}

export function privateRow(d: Decision, agents: ChiefAgent[]): boolean {
  if (d.isPrivate === true) return true
  const w = d.warning
  const words = [d.topic, d.question, d.spoken, d.order, w?.action, w?.did, w?.against, w?.plan, ...d.options, ...d.facts]
  if (words.some(s => s && (hasMoney(s) || SUBJECT.test(plain(s))))) return true
  // A look has read it: names alone do not overrule that. A topic's first word has its capital from standing first.
  if (d.isPrivate === false) return false
  const known = new Set(agents.flatMap(a => plain(a.name + (a.id === d.agent ? ' ' + project(a) : '')).split(' ')))
  const topic = d.topic && !/[’']s\b/u.test(d.topic) ? d.topic.replace(/^\s*\S+\s*/u, '') : d.topic
  return [topic, ...words.slice(1)].some(s => s && namesSomeone(s, known))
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
