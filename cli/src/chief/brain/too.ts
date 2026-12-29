/**
 * One more agent that asks what the person has just answered: it gets that answer, and they are not asked the same twice.
 * It is the one thing that goes out with no turn of theirs behind it, so what it may be is code's: the same choice by the
 * check and by likeness, answered within [LATELY_MS], one of the agent's own options, nothing that cannot be taken back, and
 * never a permission. "Nine dollars" is the same for both. "Yes, run the cleanup" was for the one agent they said it to.
 */
import type { Decision } from '../types.js'
import { alike } from './check.js'
import { tongueOf } from './heard.js'

/** So long an answer is fresh in their mind. */
export const LATELY_MS = 10 * 60_000
/** The same choice, whoever puts it. */
const SAME = 0.6
/** What is lost, paid or out in the world with it. */
const NO_WAY_BACK = /(?<![\p{L}])(?:delet|drop|remov|eras|wip|purg|clear|destroy|discard|overwrit|reset|revert|roll|cancel|terminat|stop|disabl|uninstall|pay|buy|spend|order|charg|refund|transfer|publish|ship|releas|deploy|launch|live|merg|push|send|post|mail|invit|announc|grant|revok|shar|sign|open|give|xoá|xóa|huỷ|hủy|mua|trả|chuyển|thanh|phát|triển|công bố|gửi|đăng|cấp|dừng|mở)/iu

/** They answered it, to Chief or at a keyboard, within that time, with one of its options. */
export const wasAnswered = (d: Decision, now: number): boolean =>
  (d.how === 'said' || d.how === 'typed') && typeof d.call === 'number' && d.options[d.call] !== undefined && now - Date.parse(d.called ?? d.t) < LATELY_MS

const choice = (d: { question: string; options: string[] }): string => `${d.question} ${d.options.join(' ')}`

/** Which of [its] options is the one they chose for [d]: undefined when the two are not the same choice, or none is plainly it. */
export function sameOption(d: Decision, its: { question: string; options: string[] }): number | undefined {
  const chosen = d.options[d.call!]!
  if (alike(choice(d), choice(its)) < SAME) return undefined
  const isYes = (option: string) => /^(?:yes|có|ừ)(?![\p{L}])/iu.test(option), isNo = (option: string) => /^(?:no|không)(?![\p{L}])/iu.test(option)
  // How much more [option] is like the one they chose than like any other they could have.
  const scores = its.options.map((option) => {
    if ((isYes(option) && isNo(chosen)) || (isNo(option) && isYes(chosen))) return -1
    return alike(option, chosen) + Number(isYes(option) && isYes(chosen)) + Number(isNo(option) && isNo(chosen)) - Math.max(0, ...d.options.filter((one) => one !== chosen).map((one) => alike(option, one)))
  })
  const best = Math.max(...scores)
  return best >= 0.3 && scores.filter((score) => score > best - 0.2).length === 1 ? scores.indexOf(best) : undefined
}

const ALLOWS = /^(?:yes|yeah|yep|no|ok(?:ay)?|sure|go|do|don['’]t|allow|approve|run|có|không|ừ|được|đồng ý|cho|làm|chạy)(?![\p{L}])/iu

/** It may be given without asking: it names a way or a value, allows nothing, and nothing is deleted, paid for or let out. */
export const canBeGiven = (d: Decision, option: string): boolean =>
  !['delete', 'spend', 'ship', 'access'].includes(d.kind) && ![d.options[d.call!]!, option].some((text) => ALLOWS.test(text.trim()) || NO_WAY_BACK.test(text))

/** What is said of one that has to be asked all the same. */
export const askedAgain = (name: string, other: string, spoken: string): string =>
  (tongueOf(spoken) === 'vi' ? `${name} hỏi y như ${other} lúc nãy. Trả lời như vậy luôn nhé?` : `${name} asks the same as ${other} just did. The same answer there?`)
