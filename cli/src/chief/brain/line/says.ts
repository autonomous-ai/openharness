/**
 * What an agent says as they press its green key on LIVE (devices/harness-pro/docs/live-talk.md): a message of its in one to three short sentences for the ear. A short and plain
 * one is said as it stands. Of any other the talk's model writes a version, as the message comes, so that a press is answered at once.
 */
import type { ChiefAgent, Over } from '../../types.js'
import { unsayable } from '../check.js'
import { tongueOf, type Tongue } from '../heard.js'
import { CODE_LEFT_OUT, outward } from '../outward.js'
import { veiled } from '../notAloud.js'
import { prompt } from '../prompts.js'
import { BLOCKED } from '../../blocked.js'
import { reason, type LookAccess } from '../reason.js'
import { bareOption, MOST_LETTERS, sayable, sentences } from '../speech.js'

/** Its standing prompt, `prompts/line-says.md`. */
export const LINE_PROMPT = 'line-says'
/** One that is said word for word has no more letters. */
const SHORT = 200
/** Of a long message its beginning and its end are read: there it says what came of it, and what it wants. */
const BEGINS = 1_500, ENDS = 2_500
const SAYS_MS = 8_000, TOKENS = 200

const LIST = /^\s*(?:[-*•]|\d+[.)])\s/mu, HEADING = /^\s*#/mu
/** It can be heard as it stands. */
export const isPlain = (text: string): boolean => text.length <= SHORT && !LIST.test(text) && !HEADING.test(text) && !/\n\s*\n|:$/.test(text.trim()) && unsayable(text) === undefined

/** That it begins to look, and nothing yet: "Let me look at the tests first." What it will do, or leave, is something: "I'll wait for your word." */
const LOOKS = 'look|check|read|start|begin|run|dig|see|find|go|take a look|investigate|explore|fetch|open|search|examine|review|inspect|trace|verify|gather|map|figure', LOOKING = 'looking|checking|reading|starting|running|digging|searching|investigating|exploring|gathering|tracing'
const ANNOUNCES = new RegExp(`^(?:(?:ok(?:ay)?|sure|got it|right|on it|alright|will do|understood|great|good|thanks)[,.! ]+)*(?:(?:(?:now |first,? |next,? )?(?:let me|let['’]s|i['’]ll|i will|i['’]m going to|i am going to|i need to) (?:first |just |now |quickly |start by |begin by )*(?:${LOOKS}|${LOOKING})|(?:i['’]m |i am )?(?:${LOOKING})|(?:để |đang )?(?:em |tôi |mình )?(?:sẽ |đang )?(?:xem|kiểm tra|đọc|tìm|coi|chạy thử))(?=[\\s.!…:,]|$)[^.!?…:]*[.!…:]*\\s*){1,2}$`, 'iu')
const ONLY_OKAY = /^(?:ok(?:ay)?|sure|got it|right|on it|alright|will do|understood|great|good|thanks|được|vâng|dạ|ok em)[.! ]*$/iu
/** It tells them nothing yet: they are not kept with it. */
export const saysNothingYet = (text: string): boolean => { const said = text.trim(); return said === '' || (said.length <= 220 && (ANNOUNCES.test(said) || ONLY_OKAY.test(said))) }

/** What can be said of [text] by code: all of it where a clip has room, else how it begins, and what it asks at its end. */
export function byCode(text: string): string {
  const written = sentences(text.replace(/```[^]*?(?:```|$)/g, ' ').replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')), whole = written.filter((one) => unsayable(one) === undefined && !one.endsWith(':'))
  // "The head is named, `81fe2c0a`." has a hole in it, and "My three days:" has nothing behind it.
  const all = (whole.length ? whole : written).map((one) => sayable(one)).filter((one) => /\p{L}/u.test(one) && unsayable(one) === undefined)
  return sayable(all.join(' '), MOST_LETTERS)
}

/** [text] of an agent, to be heard in [tongue]. [asked]: what they had said to it. [failure]: what it stopped on. '' where it tells nothing yet. */
export async function saysOf({ text, asked, failure, tongue, isSoon }: { text: string; asked?: string; failure?: string; tongue: Tongue; /** Nobody waits for it yet. */ isSoon?: boolean }, access: LookAccess, signal: AbortSignal): Promise<string> {
  if (failure === undefined && saysNothingYet(text)) return ''
  if (failure === undefined && veiled([{ from: 'agent', text }], asked)[0]!.text !== text) return OWN.kept[tongue]
  if (failure === undefined && isPlain(text) && tongueOf(text, tongue) === tongue) return sayable(text, MOST_LETTERS)
  // That model is one of others: no code goes there, and there is none to say.
  const words = outward(text, { most: Infinity }).replaceAll(CODE_LEFT_OUT, '').trim()
  const whole = [words, failure !== undefined && `[Here it stopped on a failure: ${failure || 'nobody knows which'}]`].filter(Boolean).join('\n\n'), some = whole.length > BEGINS + ENDS ? `${whole.slice(0, BEGINS)}\n…\n${whole.slice(-ENDS)}` : whole
  const written = await reason({
    system: prompt(LINE_PROMPT), text: `${asked ? `They said to it: "${asked.slice(0, 600)}"\n\n` : ''}It wrote:\n${some}\n\nSpeak ${tongue === 'vi' ? 'Vietnamese' : 'English'}.`,
    access, thinking: 0, maxTokens: TOKENS, timeoutMs: SAYS_MS, signal, ...(isSoon ? { first: true } : { theirs: true }),
  }).then((found) => found.text.trim(), () => undefined)
  if (written === '-' || written === '–') return ''
  const said = sayable((written ?? '').replace(/^["“]|["”]$/g, '').replace(/\[[a-z]+\]\s*/gi, ''), MOST_LETTERS)
  // A path in it all the same, or nothing at all: how the message begins, and what it asks.
  return said && unsayable(said) === undefined ? said : failure === undefined ? byCode(text) : OWN.failed[tongue]
}

/** What it says of itself, by code. */
export const OWN: Record<'waits' | 'off' | 'resting' | 'offline' | 'unheard' | 'lost' | 'permission' | 'keyboard' | 'kept' | 'screen' | 'failed' | 'prompt' | 'full' | 'unknown' | Over, Record<Tongue, string>> = {
  waits: { en: 'That waits until my prompt is free.', vi: 'Lời đó chờ ô nhập trống rồi mới vào.' },
  off: { en: 'My computer is off.', vi: 'Máy đang tắt.' },
  resting: { en: "I'm not running any more.", vi: 'Không còn chạy nữa.' },
  offline: { en: "That did not reach me. My computer can't be reached right now.", vi: 'Lời đó chưa tới. Giờ không liên lạc được với máy.' },
  unheard: { en: "I didn't get that. Say it once more?", vi: 'Chưa nghe ra. Nói lại giúp nhé?' },
  permission: { en: 'I need your permission first. That waits at the computer.', vi: 'Cần cho phép trước đã, ngay trên máy.' },
  keyboard: { en: 'What I ask on my screen is answered at the computer.', vi: 'Câu hỏi trên màn hình thì trả lời ngay trên máy nhé.' },
  failed: { en: 'I stopped on a failure.', vi: 'Bị lỗi nên dừng lại rồi.' },
  kept: { en: "It's ready, on my screen.", vi: 'Có rồi, ở trên màn hình.' },
  screen: { en: 'That did not reach me. Something is open on my screen.', vi: 'Lời đó chưa tới. Trên màn hình đang mở gì đó.' },
  prompt: { en: 'That did not reach me. Words already wait in my prompt.', vi: 'Lời đó chưa tới. Ô nhập đang có chữ sẵn.' },
  full: { en: 'That did not reach me. Say it once more?', vi: 'Lời đó chưa tới. Nói lại giúp nhé?' },
  /** Before what its app says of it. */
  lost: { en: 'That did not reach me.', vi: 'Lời đó chưa tới.' },
  unknown: { en: 'I cannot tell whether that reached me. Ask me in a moment.', vi: 'Không rõ lời đó tới chưa. Lát nữa hỏi lại giúp nhé.' },
  changed: { en: 'That did not reach me. I ask something else now.', vi: 'Lời đó chưa tới. Đang hỏi chuyện khác rồi.' },
  closed: { en: 'That did not reach me. I wait for that answer no more.', vi: 'Lời đó chưa tới. Câu đó không còn chờ trả lời nữa.' },
  answered: { en: 'I have an answer to that already.', vi: 'Câu đó có trả lời rồi.' },
}
/** Why its words did not arrive (cable/chiefSend.ts `REASONS`), as it says it itself. That they say it again is asked only where that can help. [isApart]: it runs in another
 *  app, which has a sentence of its own for what they can do. */
export function whyNot({ reason = '', unknown, over }: { reason?: string; unknown?: true; over?: Over }, tongue: Tongue, isApart = false): string {
  if (over) return OWN[over][tongue]
  if (unknown || /may have arrived/i.test(reason)) return OWN.unknown[tongue]
  if (/permission/i.test(reason)) return OWN.permission[tongue]
  // As the devices word it now; what stands below is of a computer with an older Harness.
  if (reason === BLOCKED.question.reason) return OWN.keyboard[tongue]
  if (reason === BLOCKED.screen.reason) return OWN.screen[tongue]
  if (reason === BLOCKED.draft.reason) return OWN.prompt[tongue]
  if (/at the keyboard/i.test(reason)) return OWN.keyboard[tongue]
  if (/on its screen/i.test(reason)) return OWN.screen[tongue]
  if (/in its prompt/i.test(reason)) return OWN.prompt[tongue]
  if (/\bis off\.$/i.test(reason)) return OWN.off[tongue]
  if (/not (?:there|running)|\b(?:stopped|closed) before\b/i.test(reason)) return OWN.resting[tongue]
  if (/offline|reach|not linked/i.test(reason)) return OWN.offline[tongue]
  if (isApart && reason.length <= 160 && !/did not take/i.test(reason) && /[.!?]$/.test(reason) && unsayable(reason) === undefined) return `${OWN.lost[tongue]} ${reason}`
  return OWN.full[tongue]
}
/** It wants leave to do something, and is given it at the computer alone. Harness says so of its question; of a computer from before that, what an engine asks then. */
const LEAVE = /^(?:allow|approve [^:?]{1,40}: |do you want to (?:proceed|allow|make|create|run|use)|claude (?:wants|needs)|.{0,80}permission)/iu, LEAVES = /^(?:(?:yes, (?:and |allow|don['’]t)|allow|deny|approve|reject|no, and tell)(?=\W|$)|.*don['’]t ask again)/iu
export const wantsLeave = ({ question }: Pick<ChiefAgent, 'question'>): boolean => question !== undefined && (question.isLeave === true || LEAVE.test(question.text.trim()) || question.options.some((one) => LEAVES.test(one.trim())))
/** What an agent asks on its screen, and the ways to answer it in a few words. */
export function screenSaid({ question }: Pick<ChiefAgent, 'question'>, tongue: Tongue): string {
  if (!question) return ''
  if (wantsLeave({ question })) return OWN.permission[tongue]
  const ways = question.options.map(bareOption).filter((one) => one.length <= 40 && unsayable(one) === undefined), asks = sayable(question.text, 160)
  const isTold = ways.length < 2 || ways.length > 4 || ways.every((one) => asks.toLowerCase().includes(one.toLowerCase()))
  return sayable([asks, isTold ? '' : `${ways.slice(0, -1).join(', ')}, ${tongue === 'vi' ? 'hay' : 'or'} ${ways.at(-1)}?`].filter(Boolean).join(' '), MOST_LETTERS)
}
