/**
 * When Chief begins a talk, and with which words. It begins as a decision opens (20 s are waited for others, then it opens once
 * for all) and as they come back after ten minutes away to something new. It never begins one where they are busy, and never a
 * second time for the same decision: what they gave no answer to stays in the list. The devices have the last word: of the
 * Chiefs on their computers one is let through, and one that is not has said nothing.
 */
import { isHum, isNo, isYes, plain, type Tongue } from './heard.js'
import { COUNTS } from './speech.js'
import { timeIn } from './when.js'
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

/** All of what is said is these, one after the other: "is Shelf busy" is no "busy". */
const only = (...lists: string[]): RegExp => new RegExp(`^(?:(?:${lists.join('|')})(?: |$))+$`, 'u')
/** They answer it, and that says neither. By itself a greeting is an answer too: "Hi." was nothing to Chief (2026-12-29). */
const GREETS = 'hi|hello|hey|yo|hiya|hey there|hi there|hello there|good (?:morning|afternoon|evening)|morning|chief|how are you(?: doing)?|how s it going|oh|ah|well|so|and|alo|a lô|a lo|ơi|chào(?: (?:em|chief|bạn))?|em|chief ơi|em ơi'
const YES_THEN = 'yes|yeah|yep|yup|ya|sure|ok|okay|oke|alright|all right|right|fine|good|m+ ?h+m+|m+|u+h+ ?h+u+h+|dạ|vâng|ừ+m*|ừa|ờ+|được|rồi'
const GOES_ON = [
  'what(?: is it| s up| s that| is that| s it| s going on| s wrong| now| then| about(?: it)?| happened| have you got| do you (?:need|want|have)| did (?:they|it|he|she) do)?(?: this time)?', 'huh', 'hm+', 'about what', 'which one', 'go(?: on| ahead| for it)?', 'shoot', 'tell me(?: about it| more)?', 'talk(?: to me)?', 'speak(?: up)?', 'say it', 'hit me', 'spill(?: it)?', 'bring it(?: on)?', 'let s (?:hear it|go|do it|have it)', 'come on',
  '(?:i m |i am |im |yes i m )?(?:(?:right |over |still )?here(?: now)?|back|listening|all ears|ready|free)', 'speaking', '(?:what s |whats |was)?sup|whats up|what are you up to', '(?:i do|i have|i ve got|i got|got)(?: (?:a|one) (?:minute|second|moment|sec|min))?', '(?:a|one) minute', '(?:now(?: s| is)? )?(?:is )?(?:a )?(?:good|fine)(?: time)?', 'now', '(?:make it |be |real |but )?quick(?:ly)?', 'why not', '(?:but |just )?(?:make|keep) it (?:short|quick|brief|fast)', 'i (?:guess|suppose)(?: so)?', '(?:but )?(?:only )?if it(?: s| is) (?:quick|short|brief|important|urgent)', '(?:nói )?(?:nhanh|ngắn|lẹ)(?: (?:thôi|nhé|nha))*', 'can i help(?: you)?', 'how can i help', 'is it (?:bad|urgent|important)', 'again', 'please',
  '(?:có )?(?:gì|cái gì|chuyện gì|việc gì|vụ gì)(?: (?:đó|vậy|thế|đấy|nữa|hả|không|ta))*', 'về (?:cái gì|gì|chuyện gì|vụ gì)(?: (?:đó|vậy|thế))?', 'sao(?: (?:vậy|thế|đó|rồi))?', 'nói(?: (?:đi|nghe|luôn|lẹ|nhanh|coi|xem|thử|nào))*', 'kể(?: (?:đi|nghe|coi|xem))*', '(?:anh |tôi |mình |chị )?(?:đang )?nghe(?: (?:nè|đây|đi|nói))*', '(?:anh |tôi |mình |chị )?(?:đây|rảnh)(?: (?:nè|đây|mà))?', 'có(?: đây)?', 'hả|hở|hử', '(?:anh |tôi |mình |chị )?(?:về rồi|tới rồi|xong rồi)', 'nhé|nha|nè|ạ|vậy|thì|đi|luôn',
].join('|')
/** They want to hear what Chief has begun to tell. */
const GO_ON = only(GREETS, YES_THEN, GOES_ON)
const RIGHT_NOW = '(?: (?:right now|now|at the moment|today|just now|for now|then|lắm|rồi|quá|lúc này|bây giờ))*', SO = '(?:so |really |very |a bit |a little |kind of |kinda |pretty |too |still )*'
const NOT_NOW = [
  `(?:maybe |perhaps |a bit |much )?later${RIGHT_NOW}`, `not (?:now|right now|today|yet|this minute)`, `(?:it s |this is |now s |now is )?(?:not a (?:good|great)|a bad|bad) (?:time|moment)${RIGHT_NOW}`, `(?:i m |i am |we re )?${SO}busy${RIGHT_NOW}`, `(?:i m |i am |we re )?(?:still )?(?:in|at) (?:a |the |my )?(?:meeting|call|lunch|dinner|class|middle of (?:something|it))${RIGHT_NOW}`, `(?:i m |i am |we re )?(?:on|having) (?:a |the |my )?(?:call|phone|lunch|dinner|break)${RIGHT_NOW}`,
  `(?:i m |i am )?(?:driving|eating|sleeping|asleep|working|talking|cooking)${RIGHT_NOW}`, `(?:i )?(?:can t|cannot|can not)(?: talk| speak| listen)?${RIGHT_NOW}`, `(?:i (?:have|ve got|got) |i (?:don t|do not) (?:really )?have |there s )?(?:no |any |the )?time${RIGHT_NOW}`, 'not really(?: now)?|not at all|rather not|i d rather not', 'no|nope|nah|no no|no thanks|no thank you|sorry|i m sorry', '(?:some |an)?other time', '(?:come|try|ask|check|get) (?:me |back |again |back to me )*(?:later|tomorrow|tonight|in .{3,20})', 'remind me later', 'give me (?:a few|a couple of|\\d+|five|ten|fifteen|twenty|thirty) minutes',
  'in (?:an|half an|one|two|a few|\\d+|five|ten|fifteen|twenty|thirty) (?:hours?|minutes?)', '(?:after|before) (?:lunch|dinner|work|the meeting|this call|this)', 'tomorrow(?: morning| afternoon| evening)?|tonight|this (?:afternoon|evening)|on (?:monday|tuesday|wednesday|thursday|friday)', 'leave me alone|go away|(?:be )?quiet|shut up|sh+|stop(?: it| talking)?|not interested|please|but|i|let me finish(?: this)?',
  '(?:để |tí |chút |lát )?(?:sau|lát nữa|chút nữa|tí nữa|lát|tí)(?: (?:đi|nói))?', '(?:anh |tôi |mình |chị )?(?:đang |hơi |còn |vẫn )*bận(?: (?:lắm|rồi|quá|xíu|chút|việc))*', '(?:anh |tôi |mình |chị )?đang (?:họp|ăn(?: cơm)?|ngủ|lái xe|nghe điện thoại|nói chuyện|gọi điện|làm việc|dở tay|đi đường)(?: rồi)?', '(?:anh |tôi |mình |chị )?(?:không|chưa|hông|ko)(?: (?:rảnh|được|nói được|phải lúc này|phải bây giờ|nghe được))?', 'giờ|bây giờ|lúc này',
  'thôi(?: khỏi)?|khỏi(?: (?:cần|đi))?', '(?:để )?(?:mai|tối|tối nay|chiều|chiều nay|hôm khác|khi khác|lúc khác|bữa khác)(?: (?:đi|nói|tính|hẵng nói))*', 'im(?: (?:đi|lặng))?|đừng (?:làm phiền|nói)(?: nữa)?|trật tự', 'xin lỗi',
].join('|')
const N_OF = '(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|\\d{1,2}|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)', SHORT_WHILE = '(?:sec|secs|second|seconds|moment|tick|bit)'
/** They want a moment first. */
const WAIT = [
  `(?:just |only |give me |gimme |in )*(?:a|one|1|another|two) ${SHORT_WHILE}`, `(?:hold|hang) on(?: (?:a|one) (?:${SHORT_WHILE}|minute|min))?`, `wait(?: (?:up|for me|a (?:${SHORT_WHILE}|minute|min)))?`, 'just a (?:minute|min)', '(?:(?:i ll |i will |will |ll )(?:be )?(?:right |straight )?|be (?:right |straight )?|right |straight )(?:back|there|with you)(?: (?:in a (?:sec|second|moment|minute|bit)|soon|shortly))?', '(?:i m |i am )?back (?:in a (?:sec|second|moment|minute|bit)|soon|shortly)', 'brb', '(?:i m |i am )?(?:almost|nearly) (?:done|there|finished|ready)', 'let me (?:just )?finish(?: this)?(?: first)?', 'not (?:just )?yet', 'soon|shortly',
  '(?:chờ|đợi|khoan)(?: (?:chút|tí|xíu|một chút|một tí|một xíu|anh|em|tôi|mình|chị|đã|nhé|nha))*', '(?:một |1 )?(?:chút|tí|xíu)(?: (?:thôi|nữa|nhé|nha))*', 'từ từ(?: (?:đã|nào))?', '(?:sắp|gần) xong(?: rồi)?', '(?:quay lại|ra|vô|vào) (?:liền|ngay)',
].join('|')
/** Or so many minutes. */
const MINUTES = `(?:just |only |give me |gimme |in |after |maybe |about |like |around |cho anh |cho tôi |chờ |đợi )*(?:(?:${N_OF} (?:more |other )?(?:minutes?|mins?|hours?|phút|tiếng|giờ)|half an hour|nửa tiếng)(?: (?:nữa|please|more|then|đi|nhé|nha))*)`
const WAITS = only(GREETS, YES_THEN, WAIT, MINUTES, 'please|nhé|nha|nè|ạ'), A_WAIT = only(WAIT), IN_MINUTES = only(MINUTES)
/** To "Got a minute?": in a moment, or in so many minutes. "One minute" may be what they have, and is a yes. */
export const isWait = (words: string): boolean => { const said = plain(words); return !/^(?:(?:yes|yeah|sure|ok|okay) )?(?:a|one) (?:minute|min)$/u.test(said) && WAITS.test(said) && said.split(' ').some((_, from, all) => all.slice(from).some((__, more) => { const part = all.slice(from, from + more + 1).join(' '); return (A_WAIT.test(part)) || IN_MINUTES.test(part) })) }
/** "One second" is no more than this. */
const MOMENT_MS = 2 * 60_000
/** Until when they want none of Chief's own talks: their time where they name one, two minutes for "hold on", an hour for "later". */
export function busyUntil(words: string, at: number): number {
  const said = plain(words), some = new RegExp(`(?:${N_OF} (?:minutes?|mins?|hours?)|half an hour)(?= |$)`, 'u').exec(said.replace(/ (?:more|other)(?= )/gu, ''))?.[0], vài = new RegExp(`(?:${N_OF} (?:phút|tiếng|giờ)|nửa tiếng)(?= |$)`, 'u').exec(said)?.[0]
  const time = (some === undefined ? undefined : timeIn(`in ${some}`, at)) ?? (vài === undefined ? undefined : timeIn(`${vài} nữa`, at)) ?? timeIn(words, at)
  return time !== undefined && time > at ? time : at + (isWait(words) ? MOMENT_MS : BUSY_MS)
}
const PUTS_OFF = only(NOT_NOW), NOT_NOW_THEN = only(GREETS, YES_THEN, NOT_NOW, 'nhé|nha|nè|ạ|đi|đã|em|vậy')

const HELLO = /^(?:(?:oh|well|ok|okay|à|ơ) )*(?:(?:hi|hey|hello|hallo|yo|hiya|howdy|morning|good (?:morning|afternoon|evening|day)|chief|chào|xin chào|alo|a lô|allo|ơi|dạ)(?: (?:hi|hey|hello|chief|there|again|you|em|anh|chị|bạn|ơi|nhé|nha))*)$/u
/** Nothing but a greeting, or its name. */
export const isGreeting = (words: string): boolean => HELLO.test(plain(words))
/** To "Got a minute?": they want to hear it. That is the one question then, so a greeting, a hum or "what is it" is the yes: to
 *  "Hi." it once said "Yes, I'm here.", and never told what it had come for (the first talk it began, 2026-12-29). */
export const wantsIt = (words: string): boolean => isYes(words) || isHum(words) || isGreeting(words) || /^(?:hu+h|h+m+) ?\?$/iu.test(words.trim()) || (GO_ON.test(plain(words)) && !isBusy(words) && !/^[hm ]+$/u.test(plain(words)))
/** Or not now. "He is in a meeting" and "is Shelf busy" are none: they would have silenced Chief for an hour. */
export const isBusy = (words: string): boolean => {
  const said = plain(words)
  if (isNo(words) || isWait(words)) return true
  // Something in it has to say so, and not only greet or agree.
  return NOT_NOW_THEN.test(said) && said.split(' ').some((_, from, all) => all.slice(from).some((__, more) => { const part = all.slice(from, from + more + 1).join(' '); return PUTS_OFF.test(part) && !SAYS_NOTHING.test(part) }))
}
/** Of NOT_NOW, by themselves no "not now". */
const SAYS_NOTHING = only('please|but|i|giờ|bây giờ|lúc này|sorry|i m sorry|xin lỗi|đi|time')
