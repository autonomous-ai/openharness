/**
 * They want Chief quiet for a time, or somebody is there who is not to hear what it tells: "Please stay quiet for the next hour. I have a client
 * here." got a payment read out, as the model answered (2026-12-30). Code knows it, before anything else is made of their words: the talk ends,
 * and nothing is said but what became of an answer in the same breath, and for how long. What code does not know the model tells by its tool
 * (`quiet`, tools.ts). While it is quiet, who taps and asks is answered that alone.
 */
import { isYesOrNo, plain, type Tongue } from './heard.js'
import { whenIn } from './opening.js'
import { sentences } from './speech.js'
import { figures, whenSaid } from './when.js'
import { led } from './words.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const LED = led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'])
const QUIET = '(?:quiet|silent|still and quiet|mute|muted)', YOU = '(?:(?:can|could|would|will) you(?: please)? |you (?:should|must|need to|have to) |(?:is it|would it be|it would be) (?:ok|okay|all right|alright|fine|possible|good|nice|great) if you |i (?:need|want|would like|d like) you to |let s )?'
const ALOUD = '(?:out loud|aloud|loudly)', SPEAK = `(?:(?:talk|speak)(?:ing)?|say(?:ing)? (?:anything|something|a word|a thing)|read(?:ing)?(?: (?:anything|it|that|this|things|them))?(?: out)?(?: loud| aloud)|interrupt(?:ing)?|disturb(?:ing)?|bother(?:ing)? (?:me|us)|make a (?:sound|noise))`, TO_ME = `(?: (?:(?:to )?(?:me|us)|${ALOUD}|any ?more|again|at all|now))*`
/** What a wish for quiet begins with. "Quiet" of a page or a room begins with something else. */
const WISH = [
  `${YOU}(?:just )?(?:be|stay|keep|remain|go) (?:completely |totally |very |really )?${QUIET}`, `${YOU}(?:don t|do not|not|stop|quit) ${SPEAK}${TO_ME}`, `${YOU}say nothing${TO_ME}`, '(?:quiet|silence)', `no (?:more )?(?:talking|speaking|interruptions?|sounds?|noise|reading)${TO_ME}`, 'not (?:a|one|another) (?:single )?(?:word|sound|peep)',
  '(?:i|we) (?:need|want|would like|d like) (?:some |a bit of |a little |complete )?(?:quiet|silence|peace)(?: and quiet)?', '(?:give me|i need|i want) (?:an?|half an|the next|\\p{N}+|\\p{L}+) (?:hours?|minutes?|while|bit|moment)(?: of)? (?:quiet|silence|peace)', `${YOU}(?:hold your tongue|hush|shut up|mute(?: yourself)?|zip it|keep your voice down|lower your voice|whisper)`, `${YOU}leave (?:me|us) (?:alone|in peace)`, '(?:give (?:me|us)|i need|we need|i want) (?:some |a little |a bit of )?privacy', '(?:thôi )?không nói (?:gì )?nữa',
  '(?:(?:em|chief|mày|bạn) )?(?:hãy |làm ơn |cứ )?(?:giữ |ở )?(?:im lặng|yên lặng|im|trật tự)', '(?:(?:em|chief) )?(?:hãy |làm ơn )?(?:đừng|ngưng|ngừng|thôi) (?:nói|lên tiếng|làm phiền|làm ồn|ồn|quấy rầy|đọc (?:to|lớn|lên|thành tiếng|ra))(?: (?:gì|chuyện|nữa|hết|cả|to|lên|ra|anh|chị|tôi|mình|lúc này))*', '(?:(?:em|chief) )?nói (?:nhỏ|khẽ)(?: (?:lại|thôi|tiếng))*', '(?:anh|chị|tôi|mình) (?:cần|muốn) (?:yên tĩnh|im lặng|yên lặng)', 'để (?:anh|chị|tôi|mình) yên', '(?:suỵt|xuỵt)',
].join('|')
const WHO = '(?:clients?|customers?|visitors?|guests?|company|some(?:one|body)(?: else)?|people|others|colleagues?|(?:my |the )?(?:boss|manager|investors?|partners?|patients?|students?|family|wife|husband|kids?|parents|mother|father|friends?|neighbou?rs?|team))'
const NUMBER = '(?:an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\p{N}+)', KHÁCH = '(?:(?:mấy |các |một |ông |bà )?(?:khách(?: hàng)?|sếp|đối tác|bạn(?: bè)?|đồng nghiệp|người(?: (?:khác|lạ|ta))?|bệnh nhân|học sinh))'
/** And what goes on after it: for how long, until when, why. "Don't say anything about the price" and "stop talking when it fails" are none. */
const GOES_ON = '(?:please|now|right now|then|today|tonight|thanks|thank you|okay|ok|chief|again|here|this (?:morning|afternoon|evening)|(?:all|the whole) (?:day|night|week|morning|afternoon|evening)(?: long)?|overnight|this weekend|hết ngày|đêm nay|qua đêm|cả đêm|giúp(?: (?:anh|chị|tôi|mình|em))?|nhé|nha|đi|nào|em|với|ạ|chút|(?:một |1 )?(?:chút|lát|lúc|xíu|tí)|lúc này|bây giờ|hôm nay|cả ngày|(?:sáng|chiều|tối) nay)'
const TIME = `(?:for|in|during|over) (?:(?:the|my|our|this) (?:next|rest|whole|call|meeting|visit|day|night|week|weekend|morning|afternoon|evening)|half|another|now|today|tonight|this|me|us|some|as long|a (?:while|bit|moment|minute|little)|${NUMBER})(?: .*)?|(?:until|till) (?:i|he|she|they|we|you|my|then|later|tonight|tomorrow|midnight|noon|lunch|dinner|(?:about |around )?(?:half past |(?:a )?quarter (?:past|to) )?${NUMBER}(?: .*)?|(?:the|this) (?:end|client|customer|visitor|guest|meeting|call|evening|morning|afternoon|weekend)|morning|after .+|further notice|next week|(?:next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)(?: .*)?`
const WHY = `(?:while|as|because|cause|since|so) (?:i|we|he|she|they|there|my|the ${WHO}|some(?:one|body))(?: .*)?|(?:i|we) (?:have|m|am|re|are) .*|i ve .*|there (?:s|is|are) .*|(?:my |an? |the )?${WHO} (?:is|are|s) .*`
const UNTIL = `(?:${TIME}|${WHY}|(?:trong|tới|đến|cho (?:tới|đến)|khi|vì|tại) .*|(?:đang )?có ${KHÁCH}.*|(?:nửa|một|hai|ba|bốn|năm|sáu|mười|vài|\\p{N}+) ?(?:tiếng|giờ|phút|p|ngày|tuần)(?: .*)?)`
const WANTS = new RegExp(`^${LED}(?:${WISH})(?: ${GOES_ON})*(?: ${UNTIL})?(?: ${GOES_ON})*$`, 'u')
/** Until something that no rule here can place: "until the ferry lands". */
const WANTS_OPEN = new RegExp(`^${LED}${YOU}(?:just )?(?:be|stay|keep|remain) (?:completely |totally |very |really )?${QUIET}(?: ${GOES_ON})* (?:until|till|for) .+$`, 'u')

/** And none of Chief's news, for a time or for now: "No news until three." Kept as a rule it stood on behind "You can talk again." (2027-01-02). Of what the news or the updates are of ("to the page", "for the meeting") it is none. */
const NO_NEWS = '(?:(?:(?:i|we) (?:want|need) |give (?:me|us) )?no (?:more )?(?:news|updates?)|(?:i|we) (?:don t|do not) (?:want|need) any (?:more )?(?:news|updates?)|(?:đừng|khỏi|thôi|không) (?:báo|đưa|đọc) (?:tin(?: tức| mới)?|cập nhật)(?: (?:gì|nữa|hết|cả))*|không (?:tin tức|tin mới|cập nhật) gì(?: nữa)?)', FOR_ITS = `(?!for (?:me|us|this|some|as|(?:the|my|our|this) (?:call|meeting|visit))(?= |$))(?:${TIME}|(?:trong|tới|đến|cho (?:tới|đến)) .*)`
const WANTS_NO_NEWS = new RegExp(`^${LED}(?:${NO_NEWS}(?: ${GOES_ON})*(?: ${FOR_ITS})?|nothing new(?: ${GOES_ON})* ${FOR_ITS})(?: ${GOES_ON})*$`, 'u'), OF_NEWS = /(?:^| )(?:news|updates?|tin|cập nhật)(?= |$)/u

const ONE = '(?:an? |some |the |my |our )?'
const A = '(?:an? |some |the |my |our |two |three |other |another |new )*', BY = '(?:here|in here|over here|with (?:me|us)|(?:next to|beside|behind|near|by|in front of|opposite|across from) (?:me|us))', AROUND = `(?:${BY}|around|listening|on (?:the|my) (?:other )?(?:line|phone|call)|in (?:the|this) room|in (?:my|our|this) (?:office|shop|house|car))`, HERE = `(?: (?:(?:right|sitting|standing|just|still|already) )*${AROUND})`
const ĐÂY = '(?:ở đây|đây|ở (?:trong )?(?:phòng|văn phòng|tiệm|cửa hàng|nhà)|trong (?:phòng|văn phòng)|(?:ở |ngồi |đứng )?(?:bên cạnh|cạnh|kế bên|gần)(?: (?:anh|chị|tôi|mình|đây))?|(?:ngồi|đứng) (?:ở )?đây|đang nghe)'
/** That they are not alone. "The client is happy" and "somebody is here to fix it" say no such thing. */
const THERE = [
  `(?:i|we)(?: ve| have| ve got| have got| got)(?: just)? ${A}${WHO}${HERE}+`, `(?:i|we)(?: ve| have| ve got| have got| got) (?:company|an? (?:visitor|guest)|guests|visitors)`, `there(?: s| is| are) ${A}${WHO}${HERE}+`, `(?:i m|i am|we re|we are) (?:sitting |here |in (?:a|the) (?:meeting|room|call) )?(?:with|in front of) ${A}${WHO}${HERE}*`, '(?:i m|i am|we re|we are) (?:not|no longer) alone',
  `${A}${WHO}(?: s| is| are)${HERE}+`, `${A}${WHO}(?: s| is| are) (?:about to|going to|just about to) (?:walk|come) in`, `${A}${WHO}(?: s| is| are) (?:asleep|sleeping)`, `${ONE}${WHO} (?:just|have just|has just) (?:came|come|walked|arrived|stepped)(?: in)?${HERE}*`, `${ONE}${WHO} (?:have|has) (?:arrived|come in)${HERE}*`, `${A}${WHO} can hear (?:you|us|me|this|it|that|everything)`, `not (?:in front of|before|with) ${A}${WHO}${HERE}*`,
  `(?:(?:anh|chị|tôi|mình|bên này|nhà|phòng|ở đây|đây) )?(?:đang )?có ${KHÁCH}(?: (?:${ĐÂY}|tới|đến|rồi))*`, `(?:(?:anh|chị|tôi|mình) )?đang (?:có|tiếp|gặp|ngồi với|họp với) ${KHÁCH}(?: ${ĐÂY})*`, `${KHÁCH} (?:(?:đang|còn) )+${ĐÂY}`, `${KHÁCH}(?: (?:anh|chị|tôi|mình))? (?:vừa|mới) (?:tới|đến|vào)(?: rồi)?`, `${KHÁCH} (?:tới|đến) rồi`, `(?:bên cạnh|cạnh|gần) (?:anh|chị|tôi|mình|đây) (?:đang )?có ${KHÁCH}`, '(?:anh|chị|tôi|mình) (?:đang )?không (?:ở |có )?một mình',
].join('|')
const NOT_ALONE = new RegExp(`^${LED}(?:${THERE})(?: ${GOES_ON})*(?: ${TIME})?$`, 'u')
/** What Chief asked about may be this, and their words are the answer: "No sound." But not where they say it of themselves, or for a time. */
const ABOUT = /(?:^| )(?:clients?|customers?|visitors?|guests?|people|somebody|someone|boss|manager|team|family|friends?|quiet|silent|silence|sounds?|noise|talk\p{L}*|speak\p{L}*|say|read\p{L}*|interrupt\p{L}*|disturb\p{L}*|khách|sếp|người|im lặng|yên lặng|nói|đọc)(?= |$)/gu
const OF_THEMSELVES = new RegExp(`(?:^| )(?:me|us|i|we|please|chief|giúp|em|anh|chị|tôi|mình|suỵt)(?= |$)|(?:^| )${TIME}$|(?:^| )(?:trong )?(?:nửa|một|hai|ba|\\p{N}+) ?(?:tiếng|phút)`, 'u')
/** These are answers to nearly anything they are asked: "What should play at the start?" "Silence." And a song sings them: they are a wish only where they are all
 *  that was said. */
const BARE = /^(?:(?:the )?(?:silence|quiet|whisper|mute)|no (?:noise|sounds?|talking|speaking|news|updates?)|say nothing|(?:be|keep|stay|remain) (?:quiet|silent)(?: (?:for now|then|about it))?|không nói (?:gì )?nữa|(?:giữ )?(?:im lặng|yên lặng))$/u
/** "I'm with the boss." answers only who they are with, or side with. To "for the client or the team?" it may as well mean that the client is there. */
const isWay = (said: string, asked: string): boolean => /(?:^| )(?:(?:are )?you with|(?:you|whose|which|your) side|(?:do )?you agree)(?= |$)/u.test(asked) && [...said.matchAll(ABOUT)].some(([one]) => ` ${asked} `.includes(` ${stem(one!)}`))
const WITH_THEM = /^(?:i m|i am|we re|we are) with the .+$/u
const stem = (word: string): string => word.trim().replace(/(?:s|ing)$/u, '')
/** What is no yes or no. To "Shall we take them?" "I'm with the boss." is no answer. */
const OPEN = /(?:^| )(?:what|which|who|whom|whose|where|when|how|why|or|ai|gì|nào|đâu|hay|sao|mấy)(?= |$)/u
const isOfWork = (said: string, before: string, isAlone: boolean): boolean => {
  const asked = plain(before)
  if (WITH_THEM.test(said)) return isAlone && isWay(said, asked)
  // "I have a client here." chooses nothing, whatever they were asked.
  if (NOT_ALONE.test(said)) return false
  if (isAlone && OPEN.test(asked) && BARE.test(said)) return true
  return asked !== '' && !OF_THEMSELVES.test(said) && [...said.matchAll(ABOUT)].some(([one]) => ` ${asked} `.includes(stem(one!)))
}

const BREAK = /[.!?;…]+(?:\s+|$)|,\s+|\s+(?=(?:and(?! a half)|but|và|nhưng)\s)/giu, JOINS = /^(?:and|but|và|nhưng)\s+/iu
interface Piece { text: string; behind: string }
function pieces(heard: string): Piece[] {
  const all: Piece[] = []
  let from = 0
  for (const cut of heard.matchAll(BREAK)) { all.push({ text: heard.slice(from, cut.index), behind: cut[0] }); from = cut.index + cut[0].length }
  if (from < heard.length) all.push({ text: heard.slice(from), behind: '' })
  return all.filter(({ text }) => plain(text))
}
const COUNTED: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, một: 1, hai: 2, ba: 3, bốn: 4, năm: 5, sáu: 6, bảy: 7, tám: 8, chín: 9, mười: 10 }
const counted = (word: string): number => COUNTED[word] ?? Number(word)
/** "Forty minutes" was an hour (2027-01-02): numbers past twelve are read as figures. */
const inFigures = (words: string): string => figures(words).map(({ word }) => word).join(' ')
const at_ = (now: number, hour: number, minute = 0): number => new Date(now).setHours(hour, minute, 0, 0)
const DAY = 24 * HOUR
/** The time of what everybody says of a day or a week. "Until" a part of the day is its beginning (`whenIn`), and anything else its end. What only they know the end of is until the day ends, and at night until the morning. */
function everyday(said: string, now: number): number | undefined {
  const has = (words: string): boolean => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u').test(said), today = new Date(now), hour = today.getHours(), day = today.getDay()
  const next = (of: number, minute = 0): number => [of, of + 24].map((one) => at_(now, one, minute)).find((one) => one > now)!, monday = at_(now, 24 * ((8 - day) % 7 || 7) + 9), isUntil = has('until|till|tới|đến')
  if (has('midnight|nửa đêm')) return at_(now, 24)
  if (has('next week|(?:the |this )(?:end|rest) of (?:the|this) week|(?:all|this|the whole) week|tuần (?:sau|tới|này)|hết tuần')) return monday
  if (has('weekend|cuối tuần')) return isUntil && day % 6 !== 0 && !has('after|end of|over|sau|hết') ? at_(now, 24 * (6 - day) + 9) : monday
  const [, n, of] = /(?:^| )(a (?:couple of|few)|few|next|vài|\p{L}+|\p{N}+) (days?|weeks?|ngày|tuần)(?= |$)/u.exec(said) ?? [], many = n === undefined ? NaN : { 'a couple of': 2, 'couple of': 2, 'a few': 3, few: 3, next: 1, vài: 3 }[n] ?? counted(n)
  if (many > 0) return at_(now + Math.min(many * (/^(?:week|tuần)/u.test(of!) ? 7 : 1), 31) * DAY, hour, today.getMinutes())
  if (has('(?:a )?few (?:minutes|mins)|vài phút')) return now + 5 * MINUTE
  if (has('(?:until|till) i (?:say|tell|call|ask|come|get|need|tap|return|m back|am back|let you)|until (?:you hear from me|further notice)|(?:tới|đến)(?: khi| lúc)? (?:anh|chị|tôi|mình) (?:gọi|bảo|nói|cần|về|quay lại)')) return at_(now, hour < 6 ? 9 : hour < 18 ? 24 : 33)
  const isTimed = has('(?:hours?|minutes?|mins?|tiếng|phút|giờ(?! (?:ăn|làm|trưa)))') || (isUntil && has(`(?:until|till) (?:about |around )?${NUMBER}`))
  if (isTimed || has('tomorrow|mai')) return undefined
  if (has('after lunch|sau (?:(?:bữa|giờ|khi) )?(?:ăn )?trưa')) return next(13, 30)
  if (has('until lunch(?:time)?|till lunch(?:time)?')) return next(12)
  if (has('after (?:dinner|supper)|sau (?:(?:bữa|giờ|khi) )?(?:ăn )?tối')) return next(20)
  if (has('(?:until|till) (?:dinner|supper)(?:time)?')) return next(18)
  if (has('(?:the )?end of (?:the )?day|for the day|hết ngày')) return at_(now, 24)
  if (isUntil) return undefined
  if (has('overnight|all night|(?:the|whole) night|đêm nay|qua đêm|cả đêm')) return at_(now, hour < 6 ? 9 : 33)
  if (has('(?:this|the|all|whole) evening|tonight|tối nay')) return at_(now, 24)
  if (has('(?:this|the|all|whole) afternoon|chiều nay') && hour < 18) return at_(now, 18)
  if (has('(?:this|the|all|whole) morning|sáng nay') && hour < 12) return at_(now, 12)
  // That part of the day is over: an hour, as where they name no time.
  return has('(?:this|the|all|whole) (?:afternoon|morning)|chiều nay|sáng nay') ? now + HOUR : undefined
}
/** Until when: their time where they name one, and an hour. "Thứ 6" is how speech is often written down. */
function untilWhen(heard: string, now: number): number {
  const words = inFigures(heard).replace(/(?<=thứ )[2-7](?!\p{N})/giu, (one) => ['hai', 'ba', 'tư', 'năm', 'sáu', 'bảy'][Number(one) - 2]!)
  const said = plain(words), half = /(?:^| )(\p{L}+|\p{N}+) hours? and a half(?= |$)|(?:^| )(\p{L}+|\p{N}+) and a half hours?(?= |$)|(?:^| )(\p{L}+|\p{N}+) (?:tiếng|giờ) rưỡi(?= |$)/u.exec(said)
  const n = half && counted((half[1] ?? half[2] ?? half[3])!)
  if (n && Number.isFinite(n)) return now + (n + 1 / 2) * HOUR
  if (/(?:^| )(?:a )?couple of hours(?= |$)/u.test(said)) return now + 2 * HOUR
  if (/(?:^| )(?:a )?few hours(?= |$)/u.test(said)) return now + 3 * HOUR
  if (/(?:^| )(?:next|this|coming) hour(?= |$)|(?:^| )một tiếng(?= |$)/u.test(said)) return now + HOUR
  const its = everyday(said, now)
  if (its !== undefined) return its
  const by = /(?:^| )(?:tới|đến) (\p{N}+) ?(?:giờ|h)(?: ?(\p{N}+))?(?: (sáng|trưa|chiều|tối))?(?: (?:ngày )?(mai))?(?= |$)/u.exec(said)
  if (by?.[4]) return at_(now + 24 * HOUR, by[3] && by[3] !== 'sáng' && Number(by[1]) < 12 ? Number(by[1]) + 12 : Number(by[1]), Number(by[2] ?? 0))
  // "Tới 3 giờ chiều thứ hai" is no time of today.
  if (by && !/(?:^| )(?:thứ (?:hai|ba|tư|năm|sáu|bảy)|chủ nhật|ngày (?:kia|mốt|\p{N}+)|tuần (?:sau|tới))(?= |$)/u.test(said)) {
    const hour = Number(by[1]), part = by[3], minute = Number(by[2] ?? 0)
    const time = [part && part !== 'sáng' && hour < 12 ? hour + 12 : hour, ...(part || hour >= 12 ? [] : [hour + 12])].map((one) => at_(now, one, minute)).find((one) => one > now)
    if (time !== undefined) return time
  }
  const time = whenIn(words.replace(/(?:^|(?<= ))(?:until|till)(?= )/giu, 'at'), now)
  if (time !== undefined) return time
  return Math.max(now + HOUR, /(?:^| )(?:rest of the day|all day|the whole day|today|until you (?:call|say|ask|tell|tap|come|need) .+|hôm nay|cả ngày)(?= |$)/u.test(said) ? at_(now, 24) : 0)
}

const OKAY = /^(?:ok|okay|được|rồi)$/u, CALLS = /^(?:(?:hey|ok|okay|please|now|thanks|thank you|sorry|ơi|này|em|nhé|nha|đi|chief(?: (?:ơi|à|này))?)(?: |$))+$/u
export interface QuietWish { until: number; /** What else they said, before or after it, as they said it: an answer, or an order. */ rest: string; /** Somebody is said to be there. */ isThere?: true; /** Until something that no rule can place: the model says for how long, and it is this where it does not. */ isOpen?: true; /** That they want no news: in a room with others it may be said of something else, and so beside an order. */ isNews?: true }
/** Undefined where they want none, or where only the model can tell (`quiet`, tools.ts). [before]: what they were asked, which their words may answer. */
export function quietWish(heard: string, now: number, before = ''): QuietWish | undefined {
  const all = pieces(heard), its = new Set<Piece>(), calls = new Set<Piece>()
  let isThere = false, isOurs = false, isOpen = false, isNews = true
  for (const piece of all) {
    const said = plain(piece.text.replace(JOINS, ''))
    // "Chief, …": that is to whom.
    if (CALLS.test(said) && !(before.trim() && OKAY.test(said))) { calls.add(piece); continue }
    const isQuestion = piece.behind.includes('?'), is = !isQuestion && NOT_ALONE.test(said)
    const isQuiet = is || WANTS.test(inFigures(said)), isWish = isQuiet || (!isQuestion && WANTS_NO_NEWS.test(inFigures(said)) && !OF_NEWS.test(plain(before)))
    if (!isWish && (isQuestion || !WANTS_OPEN.test(said))) continue
    isOpen ||= !isWish
    isNews &&= isWish && !isQuiet
    isOurs ||= !isOfWork(said, before, all.length === 1)
    its.add(piece)
    isThere ||= is
  }
  // "How many boats came in? whisper": that was the song's, and they got quiet for an hour in place of an answer (2026-12-31).
  if ([...its].every(({ text }) => BARE.test(plain(text.replace(JOINS, '')))) && all.some((one) => !its.has(one) && !calls.has(one))) return undefined
  // All of it may be their answer; beside "be quiet for an hour" none of it is.
  if (!isOurs) return undefined
  const rest = all.filter((one) => !its.has(one) && !calls.has(one)).map(({ text, behind }) => text + behind).join('').replace(/(?:[,;\s]+|\s(?:and|but|và|nhưng))+$/iu, '').replace(JOINS, '').trim()
  // "Let Shop do it, and be quiet until the song starts." may be all of it what Shop is to do.
  if (isOpen && rest) return undefined
  return { until: untilWhen([...its].map(({ text }) => text).join('. '), now), rest, ...(isThere && { isThere }), ...(isOpen && { isOpen: true as const }), ...(isNews && { isNews: true as const }) }
}

/** "Quiet for an hour.": that it is, and how long. */
export function hushSaid(until: number, now: number, tongue: Tongue): string {
  const minutes = Math.max(1, Math.round((until - now) / MINUTE)), hours = Math.round(minutes / 60), isVi = tongue === 'vi'
  if (until === at_(now, 24)) return isVi ? 'Im lặng tới nửa đêm.' : 'Quiet until midnight.'
  if (minutes < 50) return isVi ? `Im lặng trong ${minutes} phút.` : `Quiet for ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`
  if (hours <= 4 && Math.abs(minutes - hours * 60) <= 10) return isVi ? `Im lặng trong ${hours === 1 ? 'một' : hours} tiếng.` : `Quiet for ${hours === 1 ? 'an hour' : `${hours} hours`}.`
  if (Math.abs(minutes - hours * 60) > 10 && hours <= 4 && minutes % 30 === 0) return isVi ? `Im lặng trong ${Math.floor(minutes / 60) === 1 ? 'một' : Math.floor(minutes / 60)} tiếng rưỡi.` : `Quiet for ${minutes === 90 ? 'an hour and a half' : `${Math.floor(minutes / 60)} and a half hours`}.`
  return isVi ? `Im lặng tới ${whenSaid(until, now, tongue)}.` : `Quiet until ${whenSaid(until, now, tongue).replace(/^(?:at|on) /, '')}.`
}

/** It may say that somebody is there, in words that nothing here knows: what the model writes is read to its end, as it may tell so by its tool. */
export const mayNotBeAlone = (words: string): boolean => /(?:^| )(?:here|room|next to|beside|behind me|sits?|sitting|came|come|coming|walk\p{L}*|arriv\p{L}*|asleep|sleep\p{L}*|hears?|listen\p{L}*|over my shoulder|alone|ở đây|trong phòng|cạnh|ngồi|vừa|mới (?:tới|đến|vào)|đang (?:ngủ|nghe))(?= |$)/u.test(plain(words))
/** They want none after all: "Actually, you can talk.", "and no need to be quiet". */
const TALKS = new RegExp(`^${LED}(?:(?:you|chief) (?:can|may) (?:talk|speak)(?: (?:again|now|aloud|out loud))*|(?:there s )?(?:no|not) need (?:to (?:be|stay|keep) (?:quiet|silent)|for (?:the )?(?:quiet|silence))|(?:you )?(?:don t|do not) (?:(?:need|have) to )?(?:be|stay|keep) (?:quiet|silent)|(?:forget|cancel|never ?mind) (?:about )?(?:the |being )?(?:quiet|silence)|(?:i|we) (?:don t|do not) need (?:the |any )?(?:quiet|silence)(?: after all)?|(?:em |chief )?(?:cứ )?(?:nói được rồi|nói đi|nói bình thường)|(?:em |chief )?(?:khỏi|không cần|đừng) (?:phải )?(?:giữ )?(?:im lặng|yên lặng|im)(?: nữa)?)(?: ${GOES_ON})*$`, 'u')
const LEADS = /^(?:(?:actually|well|oh|wait|sorry|ok|okay|chief|thật ra|thôi|à) ?)+$/u
/**
 * What is left of [heard] without that, or undefined where they say no such thing, or where [before] asks about just that: then it is their answer. A yes beside it is to the talking, as far as anybody
 * can tell: "Sure, you can talk." had sent the delete that was read back (2027-01-02).
 */
export function withoutQuiet(heard: string, before: string): string | undefined {
  if (/(?:^| )(?:quiet|silent|silence|im lặng|yên lặng)(?= |$)/u.test(plain(before))) return undefined
  const all = pieces(heard), rest = all.filter(({ text }) => !TALKS.test(plain(text.replace(JOINS, ''))))
  if (rest.length === all.length) return undefined
  if (rest.every(({ text }) => LEADS.test(plain(text)) || isYesOrNo(text))) return ''
  return rest.map(({ text, behind }) => text + behind).join('').replace(/(?:[,;\s]+|\s(?:and|but|và|nhưng))+$/iu, '').replace(JOINS, '').trim()
}
const BACK = new RegExp(`^${LED}(?:(?:i m|i am|we re|we are) back(?: (?:from .+|at (?:my|the|our) (?:desk|office)))?|(?:start )?(?:talk(?:ing)?|speak(?:ing)?)(?: up)? again|(?:the )?quiet (?:is|s) over|(?:end|stop|no more) (?:the |being |this )?quiet|unmute(?: yourself)?|(?:anh|chị|tôi|mình) (?:về|quay lại)(?: đây)? rồi|(?:em |chief )?nói (?:lại )?được rồi(?: đó)?|hết (?:giờ )?im lặng(?: rồi)?)(?: ${GOES_ON})*$`, 'u')
const isOver = ({ text, behind }: Piece): boolean => { const said = plain(text.replace(JOINS, '')); return !behind.includes('?') && (BACK.test(said) || TALKS.test(said)) }
/** They say by words that everybody uses that the quiet is over: "You can talk again.", "I'm back, how is Docs?" Anything else the model is asked about (quietOver.ts). */
export const endsQuiet = (heard: string): boolean => pieces(heard).some(isOver)
/** And nothing else. */
export const onlyEndsQuiet = (heard: string): boolean => endsQuiet(heard) && pieces(heard).every((one) => isOver(one) || CALLS.test(plain(one.text)) || LEADS.test(plain(one.text)))
/** They ask Chief to tell them something: no order for an agent. */
const ASKS_CHIEF = /^(?:(?:and|so|now|please|chief) )*(?:(?:tell|show|read) me|give me (?:an? |the )?(?:quick |short )?(?:update|status|news|overview|summary)|let me (?:hear|know)|(?:nói|kể|đọc) (?:anh|chị|tôi|mình)|cho (?:anh|chị|tôi|mình) (?:biết|nghe))(?= |$)/u
/** They take something back: that it stands all the same is told. */
const TAKES_BACK = /^(?:(?:no|please|actually|and|ừ|à|em) )*(?:never ?mind|forget|cancel|don t|do not|stop|scrap|undo|drop|leave it|skip|thôi|đừng|huỷ|hủy|bỏ|khỏi)(?= |$)/u
export const takesBack = (words: string): boolean => TAKES_BACK.test(plain(words))
export const asksChief = (words: string): boolean => ASKS_CHIEF.test(plain(words))
/** What they said beside it was an answer or an order, and none of it, or not all, is done: to send it, or to take one back, Chief would have had to
 * ask first. */
export const unsentSaid = (isRest: boolean, tongue: Tongue): string => (tongue === 'vi' ? (isRest ? 'Phần còn lại chưa làm.' : 'Việc đó chưa làm.') : isRest ? "The rest isn't done yet." : "That isn't done yet.")
/** What a wish for quiet may have in it, however it is said: of talk and sound, of who is there or asleep, and of an end to it. */
const OF_QUIET = new RegExp(String.raw`(?:^| )(?:quiet\p{L}*|silen\p{L}*|mute\p{L}*|hush|sh+|whisper\p{L}*|nois\p{L}*|loud\p{L}*|aloud|sounds?|voice|volume|talk\p{L}*|speak\p{L}*|say|read\p{L}* (?:\S+ )?(?:out|aloud|loud)|interrupt\p{L}*|disturb\p{L}*|bother\p{L}*|priva\p{L}*|peace|alone|listen\p{L}*|(?:over)?hear|meetings?|(?:on|in|have|got|taking) (?:a|an|the|another) call|on the phone|asleep|sleep\p{L}*|nap\p{L}*|enough|good ?night|yourself|go away|not now|later|busy`
  + String.raw`|(?:walked|came|come|coming|walks|comes) in|(?:s|is|are|m|am|re) (?:\S+ )?(?:here|in the room)|with me|next to me|beside me|${WHO}|(?:switch|turn|power) off(?: (?:now|please|chief|for .+|until .+))?$`
  + String.raw`|im|yên|lặng|nói|ồn|nhỏ|khẽ|tiếng|ngủ|họp|phiền|nghỉ|để sau|${KHÁCH}|suỵt|xuỵt)(?= |$)`, 'u')
/** An order to do something to a thing: "turn off the lights", "print ten menus", "tắt đèn". "Take a break.", "Stop the questions." and "Give me an hour." are none. */
const TO_IT = new RegExp(String.raw`^${LED}(?:(?:can|could|would|will) you )?(?:please )?(?:(?!(?:i|we|you|he|she|it|they|that|this|there|my|the|our|not|no|is|are|on|in|at|to|for|with|from|by|of|after|before|until|only|just|what|who|how|all)(?= ))\p{L}+ (?:(?:on|off|up|down|out|away) )?(?:the|my|our|your|all|both|his|her|their|this|that|these|those) (?!(?:\S+ ){0,2}(?:rest|break|hour|day|time|moment|questions?|news|updates?|reports?|messages?|reminders?|chatter|notifications?|announcements?|phone|mic|microphone|speaker)(?= |$))\p{L}+|(?:add|print|build|buy|copy|delete|deploy|publish|pay|order|remove|rename|replace|send|ship|sign|write|clean|cut|fix|merge|water|paint|lock|unlock|dim|heat) \S+)|^(?:(?:em|chief) )?(?:hãy |làm ơn )?(?:tắt|bật|mở|đóng|khoá|khóa|hạ|tăng|giảm|lau|dọn|in|thêm|xoá|xóa|gửi|tưới|sơn) (?!(?:đi|nhé|nha|giúp|với|máy|loa|em|mic|hết|lên|ra)(?= |$))\p{L}+`, 'u')
/** "It" is a thing where an agent was just told of one: "Tell Docs to add a page. Turn it off." */
const TO_THAT = /^(?:(?:and|then|please|now) )*(?:turn|switch|put|open|close|shut|lock|print|delete|send|move|clean|take) (?:it|them) (?:on|off|up|down|out|away)?/u
/** Whether what they said may be a wish for quiet: all but orders to do something to a thing, and to an agent. "Turn off the lights." behind an order had the talk over and an hour of silence, as the model took its tool for that
 *  (2027-01-02); and a list of the words that such a wish has missed two of three. */
export const maySayQuiet = (heard: string, now: number, isOrder: (one: string) => boolean): boolean => {
  const all = sentences(heard), own = all.filter((one) => !isOrder(one))
  return quietWish(heard, now) !== undefined || own.some((one) => { const said = plain(one); return OF_QUIET.test(said) || !(TO_IT.test(said) || (own.length < all.length && TO_THAT.test(said))) })
}
