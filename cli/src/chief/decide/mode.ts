/**
 * How Chief goes about what waits for the person (devices/harness-pro/docs/decision-model.md): with its advice behind the question, by itself where it is
 * sure, or with the question alone. One for the person, on every computer and Pro of theirs: a line of `settings.jsonl` each time they change it, and the
 * newest stands. Everybody begins with advice.
 *
 * They change it by a tap on the Pro or by saying so, and no model is asked which they mean. Where others are about, saying so counts once the judge of
 * whose words they are says that they were to Chief, and else with their yes (brain/talk/byCode.ts).
 */
import { led } from '../brain/words.js'
import { plain, type Tongue } from '../brain/heard.js'
import type { Book, Line } from '../shared/book.js'
import { MODES, type Mode } from '../types.js'

export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode)

export interface Modes {
  get(): Mode
  /** They went to it. */
  set(mode: Mode): void
  /** Another computer's lines are in the file. */
  shared(): void
  /** Told each time it is another. */
  follow(changed: (mode: Mode) => void): () => void
}

export function openMode(book: Book): Modes {
  let now: { mode: Mode; w: string; on: string } | undefined
  const followers = new Set<(mode: Mode) => void>(), get = (): Mode => now?.mode ?? 'advice'
  const is = ({ mode, w, on }: { mode: Mode; w: string; on: string }): void => {
    if (now && (now.w > w || (now.w === w && now.on > on))) return
    const before = get()
    now = { mode, w, on }
    if (mode !== before) for (const changed of followers) changed(mode)
  }
  const read = (): void => book.news('settings', (line: Line) => { if (isMode(line.mode)) is({ mode: line.mode, w: line.w, on: line.on }) })
  read()
  return {
    get,
    set(mode) {
      read()
      if (mode !== get()) is(book.write('settings', { mode }, now?.w))
    },
    shared: read,
    follow(changed) {
      followers.add(changed)
      return () => { followers.delete(changed) }
    },
  }
}

const LEADS = led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no'], 'from now on|i want you to|i d like you to|i want|i d like|let s|you can|you should|từ giờ|từ nay|thôi')
const all = (...some: string[]): RegExp => new RegExp(`^${LEADS}(?:${some.join('|')})(?: (?:please|thanks|now|again|then|chief|mode|from now on|instead|for now|today|nhé|nha|đi|em|ạ|luôn|lại|vậy|từ giờ|từ nay))*$`, 'u')
const GO = '(?:(?:go|switch|change|turn|set|put|move|be)(?: (?:it|you|yourself|back|over|this))*(?: (?:to|on|in|into|onto))?|use|back to|chuyển(?: (?:sang|qua|về|lại))+|bật|sang|qua|để|về)', THE = '(?:the |your |chế độ |mode )?'
/** "Otto" and "ô tô" are what a transcriber makes of it, where nothing else could be meant. */
const AUTO = `(?:auto(?:matic|pilot)?|tự động)`, HEARD_AUTO = `(?:${AUTO}|otto|oto|ô tô|ôtô)`
const SAYS: ReadonlyArray<[Mode | 'mine', RegExp]> = [
  ['auto', all(`${GO} ${THE}${HEARD_AUTO}`, `${THE}${AUTO}(?: mode)?(?: on)?`, '(?:decide|answer|handle|take care of|do) (?:it|them|that|things|everything|this|all of it|all that)? ?(?:for me|by yourself|yourself|on your own) from now on', '(?:em |chief )?(?:cứ )?tự (?:quyết|trả lời|lo)(?: (?:hết|giúp|cho (?:anh|chị|tôi|mình)))* từ (?:giờ|nay)')],
  ['ask', all(`${GO} ${THE}ask(?:ing)?`, 'ask(?: mode)?', '(?:just|only|simply) ask(?: me)?(?: (?:the question|questions))?', '(?:just|only) the questions?', '(?:no|without|skip|stop|drop) (?:the |your |giving (?:me )?)?(?:advice|advising(?: me)?)', '(?:keep|leave out) (?:your|the) advice(?: to yourself)?', '(?:don t|do not|stop) (?:tell|telling) me what you (?:would|d) do', '(?:chỉ |cứ )?hỏi (?:anh |chị |tôi |mình )?thôi', 'chỉ (?:cần )?hỏi(?: (?:anh|chị|tôi|mình))?', '(?:khỏi|đừng|không cần) (?:khuyên|góp ý|gợi ý)', `${GO} ${THE}hỏi`)],
  ['advice', all(`${GO} ${THE}advi[cs]e`, `${THE}advice(?: mode)?`, '(?:give|tell) me (?:your|some) advice', '(?:always )?(?:tell|say) (?:me )?what you (?:would|d) do from now on', 'advise me', `${GO} ${THE}(?:tư vấn|khuyên|góp ý|gợi ý)`, '(?:cho|xin) (?:(?:anh|chị|tôi|mình) )?(?:lời khuyên|ý kiến)(?: của em)?', '(?:góp ý|tư vấn|khuyên)(?: (?:cho|giúp))?(?: (?:anh|chị|tôi|mình))')],
  // Out of Auto, and they have said nothing against its advice.
  ['mine', all('(?:don t|do not|stop|never) (?:decide|deciding|answer|answering)(?: (?:anything|things|it|them|that))?(?: (?:for me|by yourself|yourself|on your own|without me|any ?more|alone))+', 'always ask(?: me)?', '(?:always )?ask me (?:first|everything|every time|always|about everything)', '(?:turn|switch) (?:off )?auto(?: (?:off|mode off))?', 'auto off', 'no (?:more )?auto', 'tắt (?:auto|tự động)', '(?:đừng|không được|thôi) (?:có )?tự (?:quyết|trả lời)(?: nữa)?', '(?:luôn |cứ )?hỏi (?:anh|chị|tôi|mình) trước', 'đừng quyết (?:thay|giùm|giúp|hộ)(?: (?:anh|chị|tôi|mình))?(?: nữa)?')],
]
const WHICH = new RegExp(`^${LEADS}(?:(?:which|what) mode(?: (?:are you|is (?:it|this|that)|am i|do i have|you re|it s))?(?: (?:in|on|at|now|right now|currently))*|what(?: s| is) (?:the|your) mode(?: (?:now|right now))?|(?:are you|is it|am i) (?:still )?(?:in|on) (?:the )?(?:${HEARD_AUTO}|advice|ask)(?: mode)?(?: (?:now|right now))?|is auto (?:still )?on|(?:(?:em|chief|mình|đang|nó) )*(?:ở |là |bật )?(?:chế độ|mode) (?:nào|gì)(?: (?:vậy|thế|đó|rồi|đây))?|(?:(?:em|chief) )?đang (?:ở |bật )?(?:chế độ )?(?:auto|tự động|advice|ask)(?: (?:hả|à|không|phải không))?)$`, 'u')

/** Nothing but the word for it: in an office that may be a car. */
const ALONE = /^(?:(?:ok|okay|yes|ừ|thôi) )?(?:auto(?:matic)?|advi[cs]e|ask|tự động|tư vấn)$/u
/** They want another mode, or to know which it is. Undefined for all else. [mode]: as it is now. [before]: what Chief said last, as one word is enough where that
 *  was about just this. */
export function asksMode(words: string, mode: Mode, before = ''): Mode | 'which' | undefined {
  const said = plain(words)
  if (ALONE.test(said) && !IS_SAID.some((one) => plain(before).includes(one))) return undefined
  if (WHICH.test(said)) return 'which'
  // "Your advice?" is of what stands before them, and "can you go to auto?" is none of that.
  if (/\?\s*$/.test(words) && !/^(?:\S+ ){0,2}(?:can|could|would) you /u.test(said)) return undefined
  const to = SAYS.find(([, one]) => one.test(said))?.[0]
  return to === 'mine' ? (mode === 'auto' ? 'advice' : mode) : to
}

/** What they hear: nothing but how it goes from now on. */
export const MODE_SAID: Record<Mode, Record<Tongue, string>> = {
  auto: { en: "[cheerful] Auto. I ask only where I'm not sure.", vi: '[cheerful] Auto nhé. Chỗ nào chưa chắc mới hỏi.' },
  advice: { en: "[cheerful] Advice. I ask, and say what I'd do.", vi: '[cheerful] Có hỏi, và nói luôn Chief thấy sao.' },
  ask: { en: '[cheerful] Just the question, then.', vi: '[cheerful] Vậy chỉ hỏi thôi.' },
}
/** Said where nobody can tell that it was theirs: only their yes changes it. */
export const MODE_ASKED: Record<Mode, Record<Tongue, string>> = {
  auto: { en: '[curious] Switch to Auto?', vi: '[curious] Chuyển sang Auto nhé?' },
  advice: { en: '[curious] Switch to Advice?', vi: '[curious] Chuyển sang Advice nhé?' },
  ask: { en: '[curious] Switch to Ask?', vi: '[curious] Chuyển sang Ask nhé?' },
}
const IS_SAID = [MODE_SAID, MODE_ASKED].flatMap((all) => Object.values(all)).flatMap((one) => Object.values(one)).map((said) => plain(said.replace(/\[\w+\] /, '')))
