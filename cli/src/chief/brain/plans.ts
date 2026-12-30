/** A fact of theirs is news for the page. Only a clear change to one agent's current plan calls for asking. */
import { content, doubts, isOrder, isQuestion, plain, takenBack, type Tongue, wishesForWork } from './heard.js'
import { redact } from '../listen/redact.js'
import { MOST_LETTERS, sayable } from './speech.js'
import { weekdayOf } from './when.js'

interface Line { agent: string; name: string; n: number; text: string }
export interface Plan { offer: { agent: string; words: string; fact: number }; text: string }

const UNCLEAR = /(?:^| )(?:if|maybe|perhaps|might|could|probably|not|never|was|were|had|last|yesterday|joking|kidding|joke|haha|lol|nếu|có lẽ|hình như|không|chưa|hôm qua|tuần trước|đùa|giỡn|nói chơi)(?: |$)/u
const WHEN = /(?:^| )(?:is|are|planning|scheduled|set|moved|moves|changed|shifted|will|vào|sang|chuyển|dời|lịch)(?: |$)/u
const LEAVE = /(?:^| )(?:still needed|needed|keep|stays|staying|giữ|vẫn cần)(?: |$)/u
const REMOVE = /(?:^| )(?:cutting|removing|dropping|taking out|bỏ|gỡ|cắt)(?: |$)/u
const COMMON = new Set(content('plan planning set schedule scheduled move moved change shift date day time work need needed keep stays staying remove cut cutting drop taking lịch chuyển dời sang giữ cần bỏ gỡ cắt'))

/** A quoted day, a guess, a report of the past or two clauses could be about something else. */
function one(text: string): string | undefined {
  const words = text.trim().replace(/^(?:by the way|nhân tiện)[ ,]+/iu, '')
  if (!words || /[,:;?!\n]|\.\s/u.test(words) || UNCLEAR.test(plain(words)) || isQuestion(words) || doubts(words) || takenBack(words)) return undefined
  return words
}

function contrary(words: string, text: string): boolean {
  const a = plain(words), b = plain(text)
  const day = weekdayOf(a), other = weekdayOf(b)
  const dates = day !== undefined && other !== undefined && day !== other && WHEN.test(a) && WHEN.test(b)
  if (!dates && !(LEAVE.test(a) && REMOVE.test(b))) return false
  // "Planning for Wednesday" and "planning for Friday" need a common subject too.
  const subjects = new Set(content(a).filter((word) => !COMMON.has(word)))
  return content(b).some((word) => subjects.has(word))
}

export function clash(heard: string, plans: Line[], tongue: Tongue): Plan | undefined {
  const words = one(heard)
  if (!words || isOrder(words) || wishesForWork(words) || redact(words) !== words || sayable(words) !== words) return undefined
  const matches = plans.filter(({ text }) => one(text) && contrary(words, text))
  const [line] = matches
  if (!line || matches.length !== 1) return undefined
  const what = words.replace(/\.+$/u, '').replace(/^(?:The|A|An|Buổi|Ngày|Bản|Lịch|Dự án)(?= )/u, (first) => first.toLowerCase())
  const before = line.text.replace(/\.+$/u, '').replace(/^(?:I am|I['’]m|We are|We['’]re) /iu, 'is ').replace(/^(?:Tôi|Chúng tôi) đang /iu, 'đang ')
  const name = line.name
  const doing = /^(?:is |đang )/u.test(before) ? before : tongue === 'vi' ? 'nói ' + before : 'said ' + before
  const text = tongue === 'vi' ? name + ' ' + doing + '. Nói ' + name + ' ' + what + ' nhé?' : name + ' ' + doing + '. Tell ' + name + ' ' + what + '?'
  if (text.length > MOST_LETTERS || sayable(text) !== text) return undefined
  return { offer: { agent: line.agent, words, fact: line.n }, text }
}
