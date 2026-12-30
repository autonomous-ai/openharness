/**
 * They want Chief quiet for a time, or somebody is there who is not to hear what it tells: "Please stay quiet for the next hour. I have a client
 * here." got a payment read out, as the model answered (2026-12-30). Code knows it, before anything else is made of their words: the talk ends,
 * and nothing is said but for how long.
 */
import { isQuestion, plain, type Tongue } from './heard.js'
import { whenIn } from './opening.js'
import { whenSaid } from './when.js'
import { led } from './words.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE
const LED = led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'])
const QUIET = '(?:quiet|silent|still and quiet|mute|muted)', YOU = '(?:(?:can|could|would|will) you(?: please)? |you (?:should|must|need to|have to) |i (?:need|want|would like|d like) you to |let s )?'
const SPEAK = '(?:talk(?:ing)?|speak(?:ing)?|say(?:ing)? (?:anything|something|a word|a thing|it)|interrupt(?:ing)?|disturb(?:ing)?|bother(?:ing)? (?:me|us)|make a (?:sound|noise))', TO_ME = '(?: (?:to )?(?:me|us|out loud|aloud|loudly|any ?more|again|at all|now))*'
/** What a wish for quiet begins with. "Quiet" of a page or a room begins with something else. */
const WISH = [
  `${YOU}(?:just )?(?:be|stay|keep|remain|go) (?:completely |totally |very |really )?${QUIET}`, `${YOU}(?:don t|do not|not|never|stop|quit) ${SPEAK}${TO_ME}`, '(?:quiet|silence)(?: please)?', `no (?:more )?(?:talking|speaking|interruptions?|sounds?|noise)`, 'not (?:a|one|another) (?:single )?(?:word|sound|peep)',
  '(?:i|we) (?:need|want|would like|d like) (?:some |a bit of |a little |complete )?(?:quiet|silence|peace)(?: and quiet)?', `(?:give me|i need|i want) (?:an?|half an|the next|\\p{N}+|\\p{L}+) (?:hours?|minutes?|while|bit|moment)(?: of)? (?:quiet|silence|peace)`, `${YOU}(?:hold your tongue|hush|shut up|mute(?: yourself)?|zip it)`, `${YOU}leave (?:me|us) (?:alone|in peace)`,
  '(?:(?:em|chief|mày|bạn) )?(?:hãy |làm ơn |cứ )?(?:giữ |ở )?(?:im lặng|yên lặng|im|trật tự)', '(?:(?:em|chief) )?(?:hãy |làm ơn )?(?:đừng|không|ngưng|ngừng|thôi) (?:nói|lên tiếng|làm phiền|làm ồn|ồn|quấy rầy)(?: (?:gì|chuyện|nữa|hết|cả|to|anh|chị|tôi|mình|lúc này))*', '(?:anh|chị|tôi|mình) (?:cần|muốn) (?:yên tĩnh|im lặng|yên lặng)', 'để (?:anh|chị|tôi|mình) yên',
].join('|')
/** And what goes on after it: for how long, until when, why. "Don't say anything about the price" is none. */
const GOES_ON = '(?:please|now|right now|then|today|tonight|thanks|thank you|okay|ok|chief|again|here|this (?:morning|afternoon|evening)|giúp(?: (?:anh|chị|tôi|mình|em))?|nhé|nha|đi|nào|em|với|ạ|chút|một chút|lúc này|bây giờ|hôm nay)'
const UNTIL = '(?:(?:for|in|during) (?:the (?:next|rest)|an?|another|half|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|\\p{N}+|now|today|tonight|this|me|us|some|as long)|until|till|while|because|cause|as|since|when|so|(?:i|we) (?:have|m|am|re|are)|i ve|there s|there is|some(?:one|body)|my|trong|tới|đến|cho (?:tới|đến)|khi|vì|tại|lúc|đang|có|(?:nửa|một|hai|ba|bốn|năm|sáu|mười|vài|\\p{N}+) ?(?:tiếng|giờ|phút|p))(?: .*)?'
const WANTS = new RegExp(`^${LED}(?:${WISH})(?: ${GOES_ON})*(?: ${UNTIL})?$`, 'u')

const WHO = '(?:clients?|customers?|visitors?|guests?|company|some(?:one|body)(?: else)?|people|others|colleagues?|(?:my |the )?(?:boss|manager|investors?|partners?|patients?|students?|family|wife|husband|kids?|parents|mother|father|friends?|neighbou?rs?|team))'
const A = '(?:an? |some |the |my |our |two |three |other |another )*', HERE = '(?:(?:right |sitting |standing |just )?(?:here|in here|in the (?:room|office|shop)|in my (?:room|office|shop)|with (?:me|us)|(?:next to|beside|behind|near|by) (?:me|us)|around|listening|over|on the (?:line|phone|call)|in (?:a|the) (?:meeting|call)(?: with (?:me|us))?))'
const KHÁCH = '(?:khách(?: hàng)?|sếp|đối tác|bạn(?: bè)?|đồng nghiệp|người(?: (?:khác|lạ|ta))?|bệnh nhân|học sinh|gia đình|vợ|chồng|mẹ|bố|ba|con)', ĐÂY = '(?:ở đây|đây|ở (?:trong )?(?:phòng|văn phòng|tiệm|cửa hàng)|trong (?:phòng|văn phòng)|(?:ngồi |đứng |ở )?(?:bên cạnh|cạnh|kế bên|gần)(?: (?:anh|chị|tôi|mình|đây))?|đang nghe|tới|đến(?: rồi)?)'
/** That they are not alone. "The client is happy" and "somebody is here to fix it" say no such thing. */
const THERE = [
  `(?:i|we)(?: ve| have| ve got| have got| got) ${A}${WHO}(?: ${HERE})+`, 'we(?: ve| have| ve got) (?:company|guests|visitors)', `there(?: s| is| are) ${A}${WHO}(?: ${HERE})+`, `(?:i m|i am|we re|we are) (?:sitting |here |in (?:a|the) (?:meeting|room|call) )?with ${A}${WHO}(?: ${HERE})*`, `(?:i m|i am|we re|we are) (?:not|no longer) alone`,
  `${A}${WHO}(?: s| is| are| just| has| have)*(?: (?:just|come|came|walked|sitting|standing))*(?: in)?(?: ${HERE})*(?: with (?:me|us))?`, `not (?:in front of|before|with) ${A}${WHO}(?: ${HERE})*`,
  `(?:(?:anh|chị|tôi|mình|bên này) )?(?:đang )?có ${KHÁCH}(?: ${ĐÂY})+`, `(?:(?:anh|chị|tôi|mình) )?đang (?:có|tiếp|gặp|ngồi với|họp với) ${KHÁCH}(?: ${ĐÂY})*`, `${KHÁCH} (?:(?:đang|vừa|mới) )*${ĐÂY}`, '(?:anh|chị|tôi|mình) (?:đang )?không (?:ở |có )?một mình',
].join('|')
const NOT_ALONE = new RegExp(`^${LED}(?:${THERE})(?: ${GOES_ON})*$`, 'u'), NOBODY_THERE = new RegExp(`^${A}${WHO}$`, 'u')

const pieces = (heard: string): string[] => heard.split(/(?<=[.!?;…])\s+|,\s+|\s+(?=(?:and|but|và|nhưng)\s)/iu).map((one) => one.replace(/^(?:and|but|và|nhưng)\s+/iu, '')).filter((one) => plain(one))
const isWish = (piece: string): boolean => WANTS.test(plain(piece)), isThere = (piece: string): boolean => { const said = plain(piece); return !piece.trim().endsWith('?') && NOT_ALONE.test(said) && !NOBODY_THERE.test(said) }

export interface QuietWish { until: number; /** What else they said, before or after it: an answer, or an order. */ rest: string }
/** Undefined where they want none. With no time of theirs it is an hour. */
export function quietWish(heard: string, now: number): QuietWish | undefined {
  const all = pieces(heard), at = all.findIndex((one, i) => (isWish(one) && !(i > 0 && /^(?:tell|ask|have|bảo|nhắn)\b/iu.test(all[i - 1]!))) || isThere(one))
  if (at < 0) return undefined
  const its = all.filter((one) => isWish(one) || isThere(one)), wish = its.find(isWish)
  if (!wish && all.some((one) => isQuestion(one))) return undefined
  const words = its.join('. '), said = plain(words)
  // "Until four" is a time as "at four" is.
  const at_ = words.replace(/(?:^|(?<= ))(?:until|till)(?= )/giu, 'at').replace(/(?:^|(?<= ))(?:cho )?(?:tới|đến)(?= \p{N})/giu, 'lúc')
  const until = /(?:^| )(?:next|this|coming) hour(?= |$)|(?:^| )một tiếng(?= |$)/u.test(said) ? now + HOUR : whenIn(at_, now) ?? now + HOUR
  return { until, rest: all.filter((one) => !its.includes(one)).join(' ') }
}

/** "Quiet for an hour.": nothing that anybody there may not hear. */
export function hushSaid(until: number, now: number, tongue: Tongue): string {
  const minutes = Math.max(1, Math.round((until - now) / MINUTE)), hours = Math.round(minutes / 60), isVi = tongue === 'vi'
  if (minutes < 50) return isVi ? `Im lặng trong ${minutes} phút.` : `Quiet for ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`
  if (hours <= 4 && Math.abs(minutes - hours * 60) <= 10) return isVi ? `Im lặng trong ${hours === 1 ? 'một' : hours} tiếng.` : `Quiet for ${hours === 1 ? 'an hour' : `${hours} hours`}.`
  return isVi ? `Im lặng tới ${whenSaid(until, now, tongue)}.` : `Quiet until ${whenSaid(until, now, tongue).replace(/^at /, '')}.`
}
