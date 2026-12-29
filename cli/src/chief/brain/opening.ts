/**
 * When Chief begins a talk, and with which words. It begins as a decision opens (20 s are waited for others, then it opens once
 * for all) and as they come back after ten minutes away to something new. It never begins one where they are busy, and never a
 * second time for the same decision: what they gave no answer to stays in the list. The devices have the last word: of the
 * Chiefs on their computers one is let through, and one that is not has said nothing.
 */
import { isHum, isNo, isYes, plain, type Tongue } from './heard.js'
import { COUNTS } from './speech.js'
import { inWords, type Waits } from './picking.js'

/** Others that open within this are told in the same opening. */
export const GATHER_MS = 20_000
/** Not within this of a talk. */
const AFTER_MS = 60_000
/** And not twice within this, but for one that is urgent. */
const APART_MS = 10 * 60_000
/** "Later" is nothing for so long. */
export const BUSY_MS = 60 * 60_000
/** The Pro did not take it, for a reason of its own: asked again after this. */
const AGAIN_MS = 60_000
/** The computer is unlocked, or the Pro awake, a moment before it is known that they came back, and from what. */
const BACK_MS = 2_000

/** What stands in the way of a talk now, for whoever watches, and when that is over where a time is known. */
export interface Hold { why: string; until?: number }
/** What the devices and the talk know. */
export interface Around {
  pro: boolean
  quiet: boolean
  locked: boolean
  /** They are at one of their computers, as far as anyone can tell. */
  there: boolean
  /** A talk is on, or they are speaking. */
  isTalking: boolean
  /** When the last talk ended, 0 for never. */
  endedAt: number
}
/** What was begun before, on any of their computers. */
export interface Begun { asked: ReadonlySet<string>; at: number; busyUntil: number; times: number }

export interface Opening {
  /** What waits has changed. */
  changed(): void
  /** They came back: these opened, and so many things they had asked for were finished, while they were away. */
  back(opened: string[], finished: number): void
  /** Something that stood in the way may not any more. */
  poke(): void
  close(): void
}

export function openOpening({ waits, isUrgent, around, begun, begin, held, now = Date.now }: {
  /** What waits for them, the most pressing first. */
  waits: () => Waits[]
  isUrgent: (id: string) => boolean
  around: () => Around
  begun: () => Begun
  /** Says it, and tells for which of these. Undefined: it was not taken, and nothing was said. */
  begin: (ids: string[], back?: { finished: number }) => Promise<string[] | undefined>
  /** A decision came and began no talk, for this reason. */
  held: (id: string, why: string) => void
  now?: () => number
}): Opening {
  /** Those that were there as Chief started are no news. */
  const known = new Set(waits().map(({ id }) => id))
  /** Those that no talk was begun for yet, since when. */
  const fresh = new Map<string, number>()
  let returned: { finished: number } | undefined
  let timer: NodeJS.Timeout | undefined
  let isBeginning = false, isClosed = false

  const hold = (ids: string[]): Hold | undefined => {
    const { pro, quiet, locked, there, isTalking, endedAt } = around(), before = begun(), at = now()
    if (!pro) return { why: 'no Pro is there' }
    if (quiet) return { why: 'the Pro is set quiet' }
    if (locked) return { why: 'the computer is locked' }
    // Said to an empty room it would count as asked, and they would never hear of it.
    if (!there) return { why: 'they are away' }
    if (isTalking) return { why: 'they are talking' }
    if (at < endedAt + AFTER_MS) return { why: 'a talk ended less than a minute ago', until: endedAt + AFTER_MS }
    if (at < before.busyUntil) return { why: 'they said later: nothing for an hour', until: before.busyUntil }
    if (at < before.at + APART_MS && !ids.some(isUrgent)) return { why: 'Chief began a talk less than ten minutes ago', until: before.at + APART_MS }
    return undefined
  }
  const wait = (ms: number): void => {
    clearTimeout(timer)
    if (!isClosed) timer = setTimeout(() => { void attempt() }, Math.max(0, ms))
  }
  const attempt = async (): Promise<void> => {
    if (isBeginning || isClosed) return
    const open = new Set(waits().map(({ id }) => id)), { asked } = begun()
    for (const id of fresh.keys()) if (!open.has(id) || asked.has(id)) fresh.delete(id)
    // In the order of the list: the first of them is the one that is named.
    const ids = waits().map(({ id }) => id).filter((id) => fresh.has(id))
    if (!ids.length && !returned?.finished) return
    const gathered = Math.min(...ids.map((id) => fresh.get(id)!)) + GATHER_MS
    if (!returned && now() < gathered) return wait(gathered - now())
    const no = hold(ids)
    if (no) {
      for (const id of ids) held(id, no.why)
      return no.until === undefined ? undefined : wait(no.until - now())
    }
    isBeginning = true
    const told = await begin(ids, returned).catch(() => undefined)
    isBeginning = false
    if (!told) {
      for (const id of ids) held(id, 'the Pro did not take it')
      return wait(AGAIN_MS)
    }
    for (const id of told) fresh.delete(id)
    if (told.length === ids.length) returned = undefined
  }

  return {
    changed() {
      const news = waits().filter(({ id }) => !known.has(id))
      for (const { id } of news) { known.add(id); fresh.set(id, now()) }
      if (news.length) void attempt()
    },
    back(opened, finished) {
      for (const id of opened) { known.add(id); if (!begun().asked.has(id)) fresh.set(id, now()) }
      if (!fresh.size && !finished) return
      returned = { finished }
      void attempt()
    },
    poke() { if (fresh.size || returned) wait(BACK_MS) },
    close() { isClosed = true; clearTimeout(timer) },
  }
}

const upper = (text: string): string => text.replace(/^\p{Ll}/u, (first) => first.toUpperCase())
const count = (n: number, tongue: Tongue): string => COUNTS[tongue][n] || String(n)
type Ways = Record<Tongue, Array<(topic: string, n: string) => string>>
const ONE: Ways = {
  en: [(topic) => `Hey, got a minute? It's about ${topic}.`, (topic) => `Quick one on ${topic}. Got a minute?`, (topic) => `${upper(topic)} came up. Good time?`],
  vi: [(topic) => `Rảnh một phút không? Về ${topic}.`, (topic) => `Có chuyện ${topic}. Nghe một chút nhé?`, (topic) => `${upper(topic)} có việc rồi. Rảnh không?`],
}
const MANY: Ways = {
  en: [(topic, n) => `Got a minute? ${upper(n)} things, ${topic} first.`, (topic, n) => `Hey, ${n} things came up, ${topic} first. Got a minute?`, (topic, n) => `${upper(n)} things for you, ${topic} first. Good time?`],
  vi: [(topic, n) => `Rảnh một phút không? Có ${n} việc, ${topic} trước.`, (topic, n) => `Có ${n} việc mới, ${topic} trước. Nghe chút nhé?`, (topic, n) => `${upper(n)} việc nhỏ thôi, ${topic} trước. Rảnh không?`],
}
const BACK: Ways = {
  en: [(topic, n) => n === '1' ? `Welcome back. ${upper(topic)} came up. Got a minute?` : `Welcome back. ${upper(n)} things came up. Got a minute?`, (topic, n) => n === '1' ? `There you are. It's about ${topic}. Got a minute?` : `There you are. ${upper(n)} things came up, ${topic} first. Got a minute?`],
  vi: [(topic, n) => n === '1' ? `Về rồi à! Có chuyện ${topic}. Nghe chút nhé?` : `Về rồi à! Có ${n} việc mới. Nghe chút nhé?`, (topic, n) => n === '1' ? `Mừng về lại. ${upper(topic)} có việc. Rảnh không?` : `Mừng về lại. Có ${n} việc, ${topic} trước. Rảnh không?`],
}
const DONE: Ways = {
  en: [(_, n) => `Welcome back. ${n === '1' ? 'One thing you asked for is' : `${upper(n)} things you asked for are`} done. Want to hear?`],
  vi: [(_, n) => `Về rồi à! ${upper(n === '1' ? 'một' : n)} việc đã nhờ xong rồi. Nghe không?`],
}
/** The words it begins with. [times]: how often it has begun before, so that it is never the same twice in a row. */
export function openingSaid(all: Waits[], { finished, isBack, times, tongue }: { finished?: number; isBack?: boolean; times: number; tongue: Tongue }): string {
  const n = all.length, ways = n ? isBack ? BACK : n === 1 ? ONE : MANY : DONE, total = n || finished || 0
  return ways[tongue][times % ways[tongue].length](n ? inWords(all[0].topic, tongue) : '', total === 1 ? '1' : count(total, tongue))
}

const HI: Record<Tongue, string[]> = { en: ['[happy] Hi!', '[cheerful] Hey!', '[happy] Hello!'], vi: ['[happy] Chào!', '[cheerful] Đây rồi!'] }
/** Back to a greeting, when they began: what waits comes after it. [topic]: of the first. */
export function greetSaid(n: number, topic: string, times: number, tongue: Tongue): string {
  const hi = HI[tongue][times % HI[tongue].length]
  if (n < 2) return hi
  return tongue === 'vi' ? `${hi} Có ${count(n, tongue)} việc đang chờ, ${inWords(topic, tongue)} trước.` : `${hi} ${upper(count(n, tongue))} things wait, ${inWords(topic, tongue)} first.`
}
/** And with nothing that waits. */
export const quietSaid = (times: number, tongue: Tongue): string => { const ways = tongue === 'vi' ? ['Mọi thứ đang yên.', 'Chưa có gì cần tới.'] : ['All quiet here.', 'Nothing needs you right now.']; return `${HI[tongue][times % HI[tongue].length]} ${ways[times % ways.length]}` }

const GO_ON = /^(?:(?:hey |hi |ok |okay |yes |yeah |yep |sure |oh |well |ừ |dạ |vâng |có )*(?:what(?: s| is) (?:it|up|that|going on|new)|what about it|about what|what|go on|go ahead|tell me(?: about it| more)?|(?:i m |im )?(?:listening|all ears)|shoot|let s hear it|i have (?:a|one) (?:minute|second|moment)|i do|bring it on|say it|hit me|(?:có )?(?:gì|chuyện gì|việc gì)(?: vậy| thế| đấy| đó| không)?|nói (?:đi|nghe|luôn)(?: đi)?|nghe (?:nè|đây|đi)|rảnh(?: đây| nè)?|kể đi))(?: (?:chief|please|then|nhé|nào))*$/u
const HELLO = /^(?:(?:oh|well|ok|okay|à|ơ) )*(?:(?:hi|hey|hello|hallo|yo|hiya|howdy|morning|good (?:morning|afternoon|evening|day)|chief|chào|xin chào|alo|a lô|allo|ơi|dạ)(?: (?:hi|hey|hello|chief|there|again|you|em|anh|chị|bạn|ơi|nhé|nha))*)$/u
/** Nothing but a greeting, or its name. */
export const isGreeting = (words: string): boolean => HELLO.test(plain(words))
const HERE = /^(?:(?:oh|well|yes|yeah|ok|okay|ừ|dạ) )*(?:huh|hm|what s up|whats up|sup|wassup|go|i m (?:here|back|ready|all ears)|(?:i am|im) (?:here|back|ready)|(?:right |over )?here|ready|speak|speaking|go for it|gì(?: (?:vậy|thế|đấy|đó|nào))?|(?:anh|em|chị|tôi|mình) (?:đây|nghe|nghe đây|về rồi)|đây|nghe|nói(?: đi| luôn)?)$/u
/** To "Got a minute?": they want to hear it. That is the one question then, so a greeting, a hum or "what is it" is the yes: to
 *  "Hi." it once said "Yes, I'm here.", and never told what it had come for (the first talk it began, 2026-12-29). */
export const wantsIt = (words: string): boolean => isYes(words) || isHum(words) || isGreeting(words) || GO_ON.test(plain(words)) || HERE.test(plain(words))
const BUSY = /(?:^| )(?:later|not now|not right now|busy|in a (?:meeting|call)|on a call|can t talk|cannot talk|no time|give me (?:ten|five|a few|\d+) minutes|another time|tomorrow|bận|đang họp|để sau|lát nữa|khi khác|không rảnh|chưa rảnh|để mai)(?= |$)/u
/** Or not now. */
export const isBusy = (words: string): boolean => isNo(words) || BUSY.test(plain(words))
