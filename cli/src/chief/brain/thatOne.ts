/**
 * "Why that one?" "And the other one?" "Why?": they point, and name nothing. It is always at what Chief said last. "Why that one?" behind the two
 * pictures that Garden asks about had got the reason for a tea, as Bakery's question was still the last that was put to them; "And the other
 * one?" had got the list of all that waits, and once more where others were still to come behind that question (2026-12-31).
 */
import { literal } from './literal.js'
import { namesTwoWays, withDigits } from './sound.js'
import { isOfThemselves } from './quickOne.js'
import { bareOption, INSIDE, saysUntold, sentences, startsDoing } from './speech.js'
import { hasAll } from './second.js'
import { asksWhy, content, isOrder, isQuestion, isYesOrNo, plain, shares, tongueOf, within, type Tongue } from './heard.js'
import { soundsLike } from './names.js'
import type { Decision } from '../types.js'

const FIRST = '(?:(?:and|so|ok|okay|but|well|then|hmm|thế|vậy|mà|ủa|ơ|rồi) )*', LAST = '(?: (?:then|though|chief|vậy|thế|nhỉ|hả))*'
const THAT = new RegExp(`^${FIRST}(?:why (?:(?:is it|not) )?(?:that|this) one|(?:tại |vì )?sao (?:lại )?(?:là |chọn )?(?:cái|tấm|con|bản|loại|ảnh) (?:đó|này|ấy|kia))${LAST}$`, 'u')
const OTHER = new RegExp(`^${FIRST}(?:(?:what about|what of|how about|why not|còn|sao không(?: chọn)?) )?(?:the other(?: one)?|other one|(?:cái|tấm|con|bản|loại|ảnh) (?:kia|còn lại)(?: (?:thì sao|sao|thế nào))?)${LAST}$`, 'u')
/** They point at one of two that were just spoken of, and ask of it. "The other one.", with no question in it, chooses. */
export const pointsAt = (heard: string): 'that' | 'other' | undefined => {
  const said = plain(heard)
  return THAT.test(said) ? 'that' : OTHER.test(said) && (/\?\s*$/.test(heard) || isQuestion(heard) || /^(?:and|what|how|why|còn) /u.test(said)) ? 'other' : undefined
}
/** They point at what was said last, or ask why of it, and say no more. */
export const isOfLast = (heard: string): boolean => pointsAt(heard) !== undefined || asksWhy(heard)

/** "Okay, and why?" asks the reason of whatever was said last. "Why now?", "Why me?" and "Why do you ask?" are of the question that was put to them. */
const WHY_THAT = new RegExp(`^${FIRST}(?:chief )?(?:why(?: (?:is (?:that|this|it)(?: so)?|that|this|so))?|how come|what s the reason|(?:tại |vì )?sao(?: (?:vậy|thế|lại))*)${LAST}$`, 'u')
/** What of [past], the talk so far, they ask the reason of: an answer of Chief's to a question of theirs. They may ask so more than once. Undefined: Chief asked them something, or told what it would do. */
export function answerAskedWhy(heard: string, past: readonly { heard: string; said: string; stands?: { put?: unknown } }[]): string | undefined {
  if (!WHY_THAT.test(plain(heard))) return undefined
  const of = past.findLast((one) => !WHY_THAT.test(plain(one.heard))), last = past.at(-1)
  return of && last && isQuestion(of.heard) && !of.stands?.put && ![of, last].some(({ said }) => said.includes('?')) ? of.said : undefined
}

/** What an option is told by: its words that no other has. The name of who asks it, [name], says nothing of it: Garden asked about a wide garden view. */
function ownWords(options: readonly string[], name: string): string[][] {
  const words = options.map((one) => content(one)), its = content(name)
  return words.map((all, i) => { const own = all.filter((word) => !words.some((other, at) => at !== i && other.includes(word))), rest = own.filter((word) => !its.includes(word)); return rest.length ? rest : own })
}
/** Those options that [text] speaks of. */
function toldIn(options: readonly string[], text: string, name: string): number[] {
  const said = new Set(content(text))
  return ownWords(options, name).flatMap((own, i) => (own.some((word) => said.has(word)) ? [i] : []))
}
/** An answer has told them each option of [d], in the order that they stand in: "the second one" is then the same to them and to its agent. */
export function isAllTold(d: Pick<Decision, 'options'>, text: string, name: string): boolean {
  const said = content(text), at = ownWords(d.options, name).map((own) => said.findIndex((word) => own.includes(word)))
  return at.length > 1 && at.every((one, i) => one >= 0 && (i === 0 || one > at[i - 1]!))
}

/** Each way of [d] is named in [text], in whatever order. */
export const isAllNamed = (d: Pick<Decision, 'options'>, text: string, name: string): boolean => toldIn(d.options, text, name).length === d.options.length

/** Chief says itself which it would take: "I'd say the close-up." */
const PICKS = /^(?:(?:and|so|but|then|well|to me|for me) )*(?:i (?:d|would)(?: (?:say|go|pick|take|choose|use|suggest|recommend|lean|keep|have))|i (?:suggest|recommend|prefer|like|lean)|my (?:pick|choice|vote)|(?:chief|em|mình) (?:chọn|nghiêng|thích)|nên)(?= )/u
/** "I'd load them after the rain.", of "Load them after the rain": put forward in the option's own verb, which no list has. */
const WOULD = /^(?:(?:and|so|but|then|well|to me|for me|honestly|personally) )*(?:i (?:d|would|ll)|(?:chief|em|mình)(?: (?:thì|sẽ))*)(?: (?:just|rather|probably|simply|still|first|cứ))* (\S+)(?= |$)/u
const putsForward = (one: string, options: readonly string[]): boolean => { const said = plain(one), verb = WOULD.exec(said)?.[1]; return PICKS.test(said) || (verb !== undefined && options.some((its) => plain(bareOption(its)).split(' ')[0] === verb)) }
/** Which option they point at. [last]: what Chief said last, and what they had said before that. 'which': it may be either. Undefined: none was spoken of. */
export function pointedAt(d: Pick<Decision, 'options'>, points: 'that' | 'other', last: { said: string; heard: string }, name: string, advice?: { option: number; said: string }): number | 'which' | undefined {
  // "I'd say the close-up", behind the question: that is the one.
  if (advice && last.said.includes(advice.said)) return ofTwo(d, points, advice.option)
  // "The wide view shows all four, which the close-up does not", to what they asked of the wide view: the other one is the close-up.
  const said = toldIn(d.options, last.said, name), heard = toldIn(d.options, last.heard, name)
  const own = sentences(last.said).map((one) => one.replace(/^\[\w+\]\s*/u, '')).findLast((one) => putsForward(one, d.options)), put = own ? toldIn(d.options, own, name) : []
  if (put.length === 1 && (points === 'that' || heard.length !== 1)) return ofTwo(d, points, put[0]!)
  const [first, then] = points === 'other' ? [heard, said] : [said, heard], some = first.length === 1 ? first : then.length === 1 ? then : [...first, ...then]
  if (points === 'that' && said.length === 1 && heard.length === 1 && said[0] !== heard[0]) return 'which'
  return some.length === 0 ? undefined : some.length > 1 ? 'which' : ofTwo(d, points, some[0]!)
}
const ofTwo = (d: Pick<Decision, 'options'>, points: 'that' | 'other', one: number): number | 'which' => (points === 'that' ? one : d.options.length === 2 ? 1 - one : 'which')

/** They name one of them, and nothing beside it. */
export function meantOf(d: Pick<Decision, 'options'>, heard: string, name: string): number | undefined {
  const told = toldIn(d.options, heard, name)
  return told.length === 1 && within(heard, `${d.options[told[0]!]} one mean meant please sorry actually cái ý mình là`) ? told[0] : undefined
}
/** The same with each number as digits: "only the two oldest", of "Delete only the 2 oldest". */
export const meantInDigits = (d: Pick<Decision, 'options'>, heard: string, name: string): number | undefined => meantOf({ options: d.options.map(withDigits) }, withDigits(heard), name)
const NOT_THAT = /^\s*(?:(?:no|nope|sorry|actually|wait|không|thôi|à|khoan)(?:[,.]\s*| (?=(?:just|only|chỉ)(?= ))))+/iu, ONLY = /^(?:just|only|chỉ)(?= )/u
/** "Only the two oldest.", as "Delete all 12 old recipes" was just read back to them, [before], or as both were put to them: it is that way, and no limit to another. Which of the ways of [d], and undefined where it is none of them by name. */
export function otherWay(d: Pick<Decision, 'options'>, heard: string, before: string, name: string): number | undefined {
  const said = heard.replace(NOT_THAT, ''), stood = withDigits(before), at = isQuestion(heard) ? undefined : meantInDigits(d, plain(said).replace(PICKED, ''), name)
  // "Keep the last one." is less than "Keep them": every word of theirs stands in that option.
  const its = at === undefined ? [] : withDigits(d.options[at]!).split(' ')
  if (at === undefined || !before.trimEnd().endsWith('?') || !withDigits(plain(said).replace(PICKED, '')).split(' ').every((word) => its.includes(word) || /^(?:the|just|only|chỉ|cái)$/u.test(word))) return undefined
  if (isAllNamed(d, before, name)) return namesTwoWays(before) && ONLY.test(plain(said)) ? at : undefined
  const was = d.options.findIndex((one) => stood.includes(withDigits(bareOption(one))))
  return was >= 0 && at !== was && !stood.includes(withDigits(d.options[at]!)) ? at : undefined
}
/** What leads up to the name of the one they pick, and what ends it. All else stays beside the name: "Let the cloth pouch go." and "Just one cloth pouch." are not plainly that one. */
const TO_PICK = /^(?:(?:um|oh|well|actually|so|then|and|ok|okay|oke|alright|all right|right|fine|sure|great|good|perfect|yes|yeah|yep|chief|sorry|please|just|ừm?|vâng|dạ|rồi|vậy|thế|thì|cứ) )*(?:(?:i ll|i will|we ll|we will|i d|i would|let s|lets|let us|i|we|em|mình) )?(?:just )?(?:(?:go (?:with|for)|take|pick|choose|use|do|want|chọn|lấy|dùng|chốt|theo) )?(?:(?:cái|con|tấm) )?/u
const PICKED = /(?: (?:ones?|it is|then|please|sorry|chief|ok|okay|thanks|thank you|đi|nhé|nha|ạ|em|vậy|thôi|luôn))+$/u
/** They want none of it, hear more of it first, ask, or tell how it is. */
const NO_PICK = /(?:^| )(?:no|not|never|don|nor|wait|hold|see|hear|look|talk|tell|show|about|explain|know|more|understand|is|are|was|were|không|chưa|đừng|khoan|chờ|đợi|xem|nghe|kể|về|biết|hiểu)(?= |$)|^(?:will|would|can|could|should) /u
const DENIES = /(?:^| )(?:no|not|never|without|don t|do not|won t|skip|stop|không|chưa|đừng|khỏi|bỏ)(?= |$)/u
/** "Wait.", to "Wait until Friday, or ship it now?", may be to Chief. */
const MAY_HALT = /^(?:(?:wait|hold|stop|khoan|chờ|đợi|thôi|it|on|a|second|moment|minute|đã)(?: |$))+$/u
/** Asked "Do you mean the pouch, or the case?", "The pouch, then." is their pick. "The pouch?" only asks of it, and "The pouch is nice." tells. "I mean the pouch.", "maybe the pouch" or "no, the pouch"
 *  may be one: that is no sure one. */
export function picksOf(d: Pick<Decision, 'options'>, { heard, all }: { heard: string; all: string }, name: string): { option: number; isSure: boolean } | undefined {
  const option = isQuestion(all) || /\?\s*$/u.test(all) ? undefined : meantOf(d, heard, name)
  if (option === undefined) return undefined
  const bare = (text: string): string => ` ${text} `.replace(/ (?:the|an?)(?= )/gu, '').trim(), own = bare(plain(d.options[option]!)), isNo = /^\s*(?:no|không|thôi)\s*[,.]/iu.test(all), said = plain(isNo ? all.replace(/^[^,.]*[,.]/u, '') : all)
  // First as it stands: what an option begins with may be what leads up to it, "Do it now".
  const core = [said, said.replace(PICKED, ''), said.replace(TO_PICK, ''), said.replace(PICKED, '').replace(TO_PICK, '')].map(bare).find((one) => one !== '' && ` ${own} `.includes(` ${one} `))
  // "Too sweet.", of "Mint, not too sweet", is its opposite: what stands behind a "not" in it is no name of it.
  if (core !== undefined) return { option, isSure: !isNo && !MAY_HALT.test(core) && (core === own || !DENIES.test(` ${own} `.split(` ${core} `)[0]!)) }
  return NO_PICK.test(said.replace(PICKED, '').replace(TO_PICK, '')) ? undefined : { option, isSure: false }
}
/** "Tell Shop to take the lighthouse, please.", said to what [name] asked: which option that is. Undefined where more is in it. */
export function takesOne(options: string[], heard: string, name: string): number | undefined {
  const takes = new RegExp(`^(?:(?:ok|okay|yes|so|please|ừ) )*(?:(?:tell|ask|have|get|let|bảo|nhờ|nói|nhắn|kêu|để)(?: (?:với|cho))? )?${literal(plain(name))} (?:(?:to|should|please|nên|cứ) )*(?:take|use|pick|choose|go (?:with|for)|lấy|dùng|chọn|xài) `, 'u')
  const all = plain(heard), words = all.replace(takes, '').replace(/ (?:please|then|đi|nhé|nha)$/u, ''), bare = (text: string): string => text.replace(/^(?:the|a|an) /u, '')
  // "The family ticket", of "A: one family ticket covering five guests": what stands behind it, or behind a comma, is told of it. Of "Skip the harbor" and "The harbor goes" nobody takes the harbor.
  const own = (one: string): string => plain(one.replace(/^(?:\p{Lu}|\d{1,2})[.:)]\s+/u, '')).replace(/^(?:take|use|pick|choose|go (?:with|for)|lấy|dùng|chọn) /u, '').replace(/^(?:the|an?|one|một) /u, ''), told = /^ (?:for|with|of|at|from|in|on|that|which|covering|including|costing|cho|với|có|gồm|giá) /u
  const its = options.flatMap((one, n) => { const has = own(one), is = bare(words); return has === is || own(one.replace(/^(?:\p{Lu}|\d{1,2})[.:)]\s+/u, '').split(/[,;:(–—]/u)[0]!) === is || (is !== '' && has.startsWith(is) && told.test(`${has.slice(is.length)} `)) ? [n] : [] })
  return takes.test(all) && !isQuestion(heard) && its.length === 1 ? its[0] : undefined
}
/** "And the flat one?", "What about flat?", to "Folded or flat?": they ask of that option, and choose nothing. "Flat?" alone may choose. */
export function asksOfOne(d: Pick<Decision, 'options'>, heard: string, name: string): number | undefined {
  const of = /^(?:(?:and|so|but|then|well|ok|okay) )*(?:(?:what|how) about |what of |and |so |but |then )(.+)$/u.exec(plain(heard))?.[1] ?? /^(?:(?:và|thế|vậy|mà) )*còn (.+?)(?: (?:thì sao|sao|thì thế nào|thế nào))?$/u.exec(plain(heard))?.[1]
  return of === undefined || !/\?\s*$/u.test(heard) ? undefined : meantOf(d, of.replace(/^the /u, '').replace(/ then$/u, ''), name)
}
/** The two that Chief has just told them to choose from, "sweet peas or marigolds for the seed packet", where no question of an agent's is open that says so. */
export function twoIn(said: string): [string, string] | undefined {
  // One of them is picked: the other one is no riddle.
  if (/(?:^| )(?:(?:picked|chose|chosen|settled|went with|took)|(?:đã|vừa) chọn|chọn .* rồi)(?= |$)/u.test(plain(said))) return undefined
  const all = said.replace(/^\[\w+\]\s*/u, '').replace(/,\s+(?=(?:or|hay|hoặc) )/giu, ' ').split(/[,.;:?!…–—]+/u).flatMap((part): Array<[string, string]> => {
    const [one, two, ...more] = part.trim().split(/ (?:or|hay|hoặc) /iu)
    const its = [one?.split(/ (?:is|was|are|were|be|between|either|needs?|wants?|pick|choose|là|giữa|cần|chọn) /iu).at(-1), two?.split(/ (?:for|in|on|at|to|by|from|with|as|and|before|cho|để|của|ở|và|trước) /iu)[0]].map((side) => side?.replace(/^(?:either|the|a|an) /iu, '').trim() ?? '')
    return more.length || its.some((side) => side === '' || side.split(' ').length > MOST_SIDE) || /^(?:whether|if|liệu|nếu) /iu.test(its[0]!) || /^(?:not|no|không|chưa)(?= |$)/iu.test(its[1]!) ? [] : [[its[0]!, its[1]!]]
  })
  return all.length === 1 ? all[0] : undefined
}
/** So many words each of them has: more is no name of a thing. */
const MOST_SIDE = 4
/** "Do you mean the shrink the tiles?" (2027-01-01): what is done takes no "the". */
const isDone = (one: string): boolean => /^\S+ (?:.* )?(?:the|a|an|it|them|this|that|these|those|my|our|your) /u.test(`${plain(one)} `)
/** "Which animal was the other one?", "What's the other option?": what it is, and no more. Of an agent, or of what "the other one is doing", it is not. */
const WHAT_OTHER = new RegExp(`^${FIRST}(?:(?:what|which)(?: (?!(?:agent|one of|computer|machine)(?= ))\\S+){0,2} (?:was|is|s|were) the other(?: (?:one|option|choice|way|possibility))?(?: again)?|(?:còn )?(?:cái|con|tấm|hình|màu|loại|bản|cách|lựa chọn|phương án) (?:kia|còn lại) là (?:cái |con |hình |màu |loại |cách )?(?:gì|nào))${LAST}$`, 'u')
const OTHER_ONE = /(?:^| )(?:the other (?:one|option|choice|way)|(?:cái|con|tấm|hình|màu|loại|bản|cách|lựa chọn|phương án) (?:kia|còn lại))(?= |$)/u
/** "It", "that", "which": of what was handled a moment ago. */
const REFERS = /(?:^| )(?:it|its|that|this|which|one|nó|cái (?:đó|này|ấy|nào)|vậy)(?= |$)/u
/** "What's the other one?", "What's the other thing?": with more that waits it is of that as well as of what they picked from. */
export const asksOtherThing = (heard: string): boolean => new RegExp(`^${FIRST}(?:what|which)(?: one)? (?:was|is|s|were) the other(?: (?:one|thing))?(?: again)?${LAST}$`, 'u').test(plain(heard))
export const asksWhatOther = (heard: string): boolean => WHAT_OTHER.test(plain(heard))
/** The two that they picked from last in this talk, [since] its beginning, where they speak of "the other one", or right behind it of "it" or "that", and Chief has told of no other two, and asked them nothing else: "Which animal was the
 *  other one?" had got the turtle of an older question (2027-01-01). */
export function leftOf(heard: string, since: readonly { heard: string; said: string; sent?: Array<{ ok: boolean; decision?: string }>; stands?: { asks?: string; put?: { of: string } } }[], get: (id: string) => Decision | undefined, nameOf: (id: string) => string): { asked: string; took: string; other: string } | undefined {
  const at = since.findLastIndex((one) => one.sent?.some(({ ok }) => ok)), words = plain(heard)
  if (!(asksWhatOther(heard) || (isQuestion(heard) && (OTHER_ONE.test(words) || (at === since.length - 1 && REFERS.test(words)))))) return undefined
  const d = at < 0 ? undefined : get(since[at]!.sent!.find(({ ok }) => ok)!.decision ?? since[at]!.stands?.asks ?? '')
  // "Did Shop get that?" in between is of it still. Of trams, or of another agent, they ask for another "other one".
  const isOfIt = ({ heard: asks, said, stands }: (typeof since)[number]): boolean => { const of = stands?.asks ?? stands?.put?.of; return of !== undefined ? of === d?.id : d !== undefined && shares(`${asks} ${said}`, `${nameOf(d.agent)} ${d.options.join(' ')}`) }
  if (!d || d.options.length !== 2 || typeof d.call !== 'number' || since.slice(at).some((one, i) => twoIn(one.said) !== undefined || (i > 0 && !isOfIt(one)))) return undefined
  return { asked: d.spoken, took: d.options[d.call]!, other: d.options[1 - d.call]! }
}
/** "Fox. You picked hare." */
export const otherSaid = ({ took, other }: { took: string; other: string }, tongue: Tongue): string => { const its = bareOption(took).replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase()); return tongue === 'vi' ? `[calm] ${bareOption(other)}. Vừa chọn ${its}.` : `[calm] ${bareOption(other)}. You picked ${its}.` }
/** They picked [one] of two that no open question of an agent's has: it is asked whom that is for, and [words] go with their yes. */
export function pickedSaid(one: string, who: string | undefined, tongue: Tongue): { text: string; words: string } {
  const words = tongue === 'vi' || isDone(one) ? one.replace(/^\p{Ll}/u, (first) => first.toUpperCase()) : `The ${one.replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())}`
  return { words, text: `[curious] ${words}: ${tongue === 'vi' ? (who ? `nhắn ${who} nhé?` : 'nhắn cho ai đây?') : who ? `should I tell ${who}?` : 'who should I tell?'}` }
}
/** Two are possible, and both are named. */
export function whichOneSaid(options: readonly string[], tongue: Tongue): string {
  const each = options.map((one) => bareOption(one).replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase()))
  if (tongue !== 'vi' && options.some(isDone)) return `[curious] Do you mean ${each.slice(0, -1).join(', ')}, or ${each.at(-1)}?`
  return tongue === 'vi' ? `[curious] Ý là ${each.slice(0, -1).join(', ')}, hay ${each.at(-1)}?` : `[curious] Do you mean the ${each.slice(0, -1).join(', the ')}, or the ${each.at(-1)}?`
}
/** "Why?", behind an order that went: nobody but they wanted it. */
export const askedForSaid = (name: string, tongue: Tongue): string => (tongue === 'vi' ? `[calm] Vì vừa được nhờ nói với ${name} như vậy.` : `[calm] Because you asked me to tell ${name} that.`)

/** What makes a question whole: "does it take", "is it", "bao lâu". */
const WHOLE_EN = /(?:^| )(?:is|are|was|were|am|do|does|did|can|could|will|would|shall|should|may|might|must|has|have|had|s|re|ll|isn|aren|don|doesn|didn|won|hasn)(?= |$)/u
const WHOLE_VI = /(?:^| )(?:không|chưa|gì|ai|đâu|nào|mấy|bao|sao)(?= |$)/u
/** "The flat one?", "A gold edge too?", "What about the flat one?", "How much?": whole only behind what was said before it. */
function isHalf(question: string): boolean {
  const said = plain(question)
  if (tongueOf(question) === 'vi') return !WHOLE_VI.test(said.replace(/ (?:thì )?sao$/u, ''))
  return /^(?:what|how) about /u.test(said) || (!WHOLE_EN.test(said) && (!/^(?:what|who|whom|whose|which|when|where|why|how)(?= |$)/u.test(said) || content(question).length === 0))
}
type OfWhat = Pick<Decision, 'question' | 'spoken' | 'options' | 'topic'>
/** So many letters its ways may take, to be said in front of it. */
const WAYS_LETTERS = 60
/** Their question as [d]'s agent gets it: a half one with what it hangs on. Docs got "The flat one?", and nobody there knew of what (2026-12-31). */
export function withWhatOf(question: string, d: OfWhat): string {
  if (!isHalf(question) || (d.topic !== undefined && hasAll(question, d.topic))) return question
  return `${whatOf(question, d)}${question.replace(INSIDE, (first) => first.toLowerCase())}`
}
/** [went] as they hear it back: without that again. */
export function withoutWhatOf(went: string, d: OfWhat): string {
  const of = whatOf(went, d)
  return went.startsWith(of) ? went.slice(of.length).replace(/^\p{Ll}/u, (first) => first.toUpperCase()) : went
}
function whatOf(question: string, d: OfWhat): string {
  const isVi = tongueOf(question) === 'vi', inside = (one: string): string => one.replace(INSIDE, (first) => first.toLowerCase()), { topic } = d
  const ways = d.options.map((one) => inside(bareOption(one))).join(isVi ? ' hay ' : ' or '), has = d.options.length > 1 && ways.length <= WAYS_LETTERS && !d.options.some(isYesOrNo)
  const of = topic === undefined ? `"${d.spoken}"` : `${isVi || /^(?:the|a|an|my|our|your) |['’]s /iu.test(topic) ? '' : 'the '}${topic}${has ? `, ${ways}` : ''}`
  return `${isVi ? 'Về' : 'About'} ${of}: `
}

/** An order whose "that" or "it" is all it says of what: "Add that.", "Put it on the page.". "Say that we open at six." has it in itself, and "Make it shorter." is of what that agent works on. */
const POINTED = /(?:^| )(?:(?:that|this|those|these|it|them)(?= (?:to|on|in|into|at|with|for|by|from|now|too|please|as well|today|tonight|first|there|over|all)(?= |$)|$)|(?:nó|chúng(?! (?:ta|tôi|mình|em|con)(?= |$)))(?= |$)|(?:cái|điều|chuyện|việc|mấy cái|những cái) (?:đó|này|ấy|kia|nãy)(?= |$)|như vậy$)/u
/** It says what is to be done, and of the thing no more than "that": "Delete it.". "Take the old menu and delete it." has named it. */
export function isUnnamed(order: string): boolean {
  const said = plain(order), at = POINTED.exec(said)?.index, does = said.slice(0, at).replace(/ (?:all|every one|both|hết|sạch|cả|luôn)(?= |$)/gu, '').trim()
  return at !== undefined && (content(does).length < 2 || (tongueOf(order) === 'vi' ? TWO_ACTS_VI : TWO_ACTS).test(does))
}
/** "Check and fix", "double check": more than one thing to do, and still none to do it to. */
const TWO_ACTS = /^(?:double )?\S+(?: (?:and|then|and then) (?:double )?\S+)*$/u, TWO_ACTS_VI = /^\S+(?: \S+)?(?: (?:và|rồi) \S+(?: \S+)?)+$/u
/** "Delete what?": asked in their own verb, where [order] is unnamed. */
export function whichThingSaid(order: string): string {
  const said = plain(order), does = said.slice(0, POINTED.exec(said)?.index).trim()
  return `[curious] ${does.charAt(0).toUpperCase()}${does.slice(1)} ${tongueOf(order) === 'vi' ? 'cái gì' : 'what'}?`
}
/** So many letters of what Chief said go with it, the last of them. */
const TOLD_LETTERS = 240
/** What Chief had told them in [before]: what it asked is none of it, nor is a nod, or that nobody has said it. */
export function toldLast(before: string): string {
  const told = sentences(before.replace(/\[\w+\]\s*/gu, '')).filter((one) => !one.endsWith('?') && content(one).length > 1 && !saysUntold(one, []))
  while (told.join(' ').length > TOLD_LETTERS) told.shift()
  return told.join(' ').replace(/["“”]/gu, "'")
}
const whatBefore = (order: string, before: string): string => { const told = toldLast(before); return told && `${tongueOf(order) === 'vi' ? 'Về' : 'About'} "${told}": ` }
/** Where another part of what they say begins: "a flyer | with a map in it", "rename the page | so people find it". "Start with that" is one. */
const PARTS = /(?<=[.!?…,;])\s+|\s+(?=(?:and|but|then|so|because|since|until|when|if|while|before|after|và|nhưng|rồi|vì|để|nên|trước khi|sau khi|with(?:out)?(?! (?:it|them|that|this|these|those)(?![\p{L}\p{N}])))\s)/iu
/** It says nothing of what "it" is: "go ahead and add that", "on the menu page, add that", "if Anna agrees, add it", "that's good news, so add it", "thanks for the update". */
const NO_THING = /^(?:(?:go ahead|go on)$|(?:thanks|thank you|great|good|nice|perfect|cảm ơn|hay quá|tốt)(?= |$)|(?:on|in|at|for|from|under|if|when|once|trên|trong|ở|cho|với|nếu|khi) |(?:(?:wow|oh|okay|yes|well|so|and) )*(?:it|that|this|those|they|nó|cái đó) )/u
/** What its "it" is stands in their own words before it: "Put the street name on the flyer. Draw a tree beside it." went behind what Chief had last said, which was of another agent (2027-01-01). "That" is of what Chief
 *  told, but behind a whole sentence of theirs. [heard]: all that they said, also to Chief or another agent, "The flyer is too dark. Tell Falcon to fix it."; what shares a word with [before] only remarks on that. */
export function namesIt(order: string, heard: string, before: string): boolean {
  const earlierIn = (text: string): { earlier: string[]; what: string } | undefined => {
    const parts = text.split(PARTS), at = parts.findIndex((one) => POINTED.test(plain(one)))
    return at < 0 ? undefined : { earlier: parts.slice(0, at), what: POINTED.exec(plain(parts[at]!))![0].trim() }
  }
  const its = earlierIn(order)
  if (!its) return false
  const isIt = /^(?:it|them|nó|chúng)$/u.test(its.what), own = isIt ? its.earlier : its.earlier.slice(0, its.earlier.findLastIndex((one) => /[.!?…]$/u.test(one)) + 1)
  if (content(own.map(plain).filter((one) => !NO_THING.test(one)).join(' ')).length > 1) return true
  return isIt && (earlierIn(heard)?.earlier ?? []).some((one) => {
    const said = plain(one).replace(/^(?:bảo|nhắn|nhờ|kêu|nói với) \S+ ?/u, '')
    return !NO_THING.test(said) && !shares(said, before) && (tongueOf(one) === 'vi' ? content(said).length > 1 : /(?:^| )(?:a|an|the|my|our|your|his|her|their) \S/u.test(said))
  })
}
/** "I love it.", "Thanks for that.": nothing is to be done to a thing. */
const TELLS_ONLY = /^(?:i|we|he|she|they|it|that|this|thanks|thank you|sorry|well done|tôi|mình|cảm ơn|xin lỗi)(?= |$)/u
/** "Get on with it.", "Go for it.", "Leave it for now.", "Cho nó to lên." (make it bigger): what that is its agent knows. */
const AT_WORK = /(?:^| )(?:get|go|carry|keep|crack) (?:on with|at) it$|^(?:go|hurry)(?= )|^(?:leave|stop|finish|pause|drop|hold|continue|skip|forget) (?:it|that)(?= |$)|^(?:cho|để|làm|giữ|dừng|ngưng|bỏ) (?:nó|chúng)(?= |$)/u
const lacks = (one: string, heard: string, before: string): boolean => isUnnamed(one) && !/ (?:it|them) all (?!of |in |on |at |to |now|today|too|please)/u.test(plain(one)) && !isQuestion(one) && !AT_WORK.test(plain(one)) && !TELLS_ONLY.test(plain(one)) && !namesIt(one, heard, before)
/** What Chief would have an agent told by itself, and that says of its thing no more than "them": a yes to "Should I tell Falcon to fix them?" sent Falcon just that (2027-01-01). */
export const offersBare = (words: string): boolean => lacks(words, '', '')
/** "that", of "Put that on the page.". */
export const pointerIn = (order: string): string | undefined => POINTED.exec(plain(order))?.[0].trim()
/** An order that says of its thing no more than "them": "Fix them.". With a whole sentence of that beside it, it has no name either: "Harbor found two broken links. Fix them." */
export function isBareOrder(order: string, heard: string, before: string): boolean {
  return lacks(order, heard, before) || (quotesIt(order, before) && sentences(order).some((one) => lacks(one, heard, before)))
}
/** [message] has a whole sentence of what Chief told, and no name of a thing out of it. */
export const quotesIt = (message: string, before: string): boolean => sentences(toldLast(before)).some((one) => content(one).length > 2 && ` ${plain(message)} `.includes(` ${plain(one)} `))
/** An order that only points, with what Chief had just told them. Docs got "Add that.", and nobody there knew of what (2027-01-01). */
export const withWhatBefore = (order: string, before: string): string => {
  const what = POINTED.test(plain(order)) && !isQuestion(order) ? whatBefore(order, before) : ''
  return what && `${what}${order.replace(INSIDE, (first) => first.toLowerCase())}` || order
}
/** [went] as they hear it back: without that again. */
export const withoutWhatBefore = (went: string, before: string): string => {
  const what = whatBefore(went, before)
  return what && went.startsWith(what) ? went.slice(what.length).replace(/^\p{Ll}/u, (first) => first.toUpperCase()) : went
}

/** What of the talk went along with an order that only points, in [text] as it went: they hear that too, as they had not said it. */
export function wentAlong(text: string, before: string): string | undefined {
  const [first = ''] = text.split('\n'), what = whatBefore(first, before)
  return what && first.startsWith(what) ? toldLast(before) : new RegExp(`\\n\\n(?:${JUST_BEFORE}[^"]*" It said: |${SAME_AS}[^"\\n]*: )"([^"]*)"`, 'u').exec(text)?.[1]
}

/** It points at a thing and does not say which, wherever that stands: "Make it six.", "Use the same green.". "Take the old menu and delete it." has named it. */
const POINTS = /(?:^| )(?:(?:it|them|those|these)(?= |$)|(?:that|this) one(?= |$)|(?:the same(?! time(?: |$))|nó|giống vậy|y vậy|(?:cái|điều|chuyện|việc) (?:đó|này|ấy|kia))(?= |$))/u
/** What is put in the place of the same kind: a sum behind a sum, a day behind a day, a colour behind a colour. */
const KINDS = [
  /(?<= )(?:\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\p{L}+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|hai|bốn|năm|sáu|bảy|tám|chín|mười|trăm|nghìn|ngàn|triệu|đồng|euros?|dollars?|pounds?|cents?)(?= )/gu,
  /(?<= )(?:(?:mon|tues|wednes|thurs|fri|satur|sun)days?|today|tomorrow|tonight|thứ \S+|chủ nhật|hôm nay|ngày mai)(?= )/gu,
  /(?<= )(?:red|green|blue|yellow|orange|purple|pink|brown|black|white|gr[ae]y|gold|silver|dark|light|đỏ|xanh(?: lá| dương)?|vàng|cam|tím|hồng|nâu|đen|trắng|xám)(?= )/gu,
]
/** Of anything: that both have one says nothing. */
const ANYWHERE = new Set(['today', 'tomorrow', 'now', 'done', 'work', 'works', 'ready', 'time', 'new', 'good', 'right'])
const SAID_LETTERS = 160
/** What begins so below a message is no part of their order. */
export const JUST_BEFORE = 'Just before that I said to Chief: "'
/** And so does this: "Không, mấy cái ghế." had gone as "Đếm mấy cái ghế." alone, and that agent went on with the lamps as well (2027-01-02). */
export const PUTS_RIGHT = 'This puts right what I said just before: '
export const putsRight = (order: string): string => `${PUTS_RIGHT}"${order.replace(/["“”]/gu, "'")}"`
/** They begin by saying that it was not so, and what they say then is no more beside it. "No problem. Tell Kite to …" begins otherwise. */
export const isPutRight = (heard: string): boolean => /^(?:(?:oh|sorry|wait|hold on|hang on|actually|à|ơ|ấy) )*(?:no|nope|nah|not|i (?:meant|mean|said)|không|nhầm|ý (?:là|mình|tôi|em|anh|chị))(?= )/u.test(plain(heard)) && !/^(?:no|not|không) (?:problem|worries|rush|idea|need|thanks|thank|way|hurry|bad|sure|now|yet|sao|có gì|vội|cần|biết)(?= |$)|(?:^| )(?:fine|good|okay|ok|all|also|too|as well|and|but|besides|more|after|then|next|later|cũng|nữa|thêm|và|sau|rồi|xong)(?= |$)/u.test(plain(heard))
const NOT_THE = /(?:^|[\s,.;])(?:not|không phải)\s+((?:the|a|my|your|cái|con|bản)\s+[^,.;!?…]+)(?:[,.;!?…]+\s*|$)/iu
/** "Not the mat, the map.": what it is not. */
export const notThe = (words: string): string => NOT_THE.exec(words)?.[1] ?? ''
/** What they say behind their no: "the map" of "No, I said the map.", and of "Not the mat, the map.". */
const putFor = (words: string): string => words.replace(NOT_THE, ' ').replace(/^[\s\p{P}]*(?:(?:oh|sorry|wait|hold on|hang on|actually|no|nope|nah|not|i (?:meant|mean|said)|à|ơ|không|nhầm|ý (?:là|(?:mình|tôi|em|anh|chị)(?: là)?))(?!\p{L})[\s,.!…]*)+/iu, '')
/** How, and not what. */
const HOW = new Set(content('instead quickly quick fast now please again actually right away nhanh ngay giùm giúp'))
/** Every word of that is in the order that came of it, and that is another one: "No, the map designer.", "No, the one with the mat." say whom they mean. */
export const isInOrder = (words: string, message: string, was: string): boolean => {
  const known = new Set(content(message)), its = content(putFor(words)).filter((word) => !HOW.has(word))
  return its.length > 0 && its.every((word) => known.has(word)) && !` ${plain(was)} `.includes(` ${plain(message)} `)
}
const A_THING = /^(?:the|a|an|my|your|our|those|these) (?:[\p{L}\d]+ ){0,2}[\p{L}\d]+$/u
/** Who somebody is, or where an agent runs, and no thing: "the designer", "the one with the map", "the laptop". */
const IS_WHO = /(?:^| )(?:one|ones|guy|guys|man|men|woman|women|person|people|team|crew|chef|cook|nurse|clerk|pilot|coach|guide|boss|chief|artist|laptop|computer|desktop|studio|machine|mac|[\p{L}]{3,}(?:ist|ian|keeper|man|woman))s?(?= |$)/u
const DOES_IT = /(?:^| )(?!(?:poster|paper|letter|number|order|folder|flower|water|sticker|banner|cover|corner|color|mirror|calendar|answer|timer|river|tower|counter|drawer|container|header|footer|filter|server|router|floor|door|dinner|butter|ladder|layer|power|shower|summer|winter|weather|paper|ruler|marker|speaker|charger|trailer|center|chapter|character|error|motor|sensor|monitor|tractor|elevator|projector|brochure)s?(?: |$))\p{L}{3,}(?:er|or)s?$/u
/** What only tells which of a name it is, and what joins its words: "the other old Kite", "number 6 of old Site", "Salt and Pepper". */
const TELLS_WHICH = /^(?:the|an?|my|our|old|new|other|second|third|fourth|fifth|number|\d+|of|and|or|on|in|at|to|for|with|agent|của|và|cái|con)$/u
/** Whether a thing, [all] in plain words, is the name of an agent. 'it': it is, said whole. 'name': by a word made of it ("the website", of Site) it says whom they mean. 'part': a name is in it ("the site map"), or it is a word of one ("the map", of Trail Map Studio): it may be either.
 *  A colour or a "the" of a name says nothing: where "the old Kite" was among them every "the kettle" was refused, and by Blue Ledger every "the blue cup" (2027-01-02). */
const namesWhom = (all: string, names: readonly string[]): 'it' | 'name' | 'part' | undefined => {
  const own = (text: string): string[] => plain(text).split(' ').filter((word) => word.length > 1 && !TELLS_WHICH.test(word)), said = own(all), [only = '', ...more] = said
  const each = [...new Set(names.map((name) => own(name).join(' ')))].filter(Boolean).map((name) => name.split(' ')), isOne = only !== '' && !more.length && !ENDS_IN_KIND.test(only)
  if (each.some((name) => name.join(' ') === said.join(' '))) return 'it'
  if (isOne && each.some((name) => name.length === 1 && name[0]!.length > 3 && (only.startsWith(name[0]!) || only.endsWith(name[0]!)))) return 'name'
  return each.some((name) => (said.some((word) => !ENDS_IN_KIND.test(word)) && said.every((word) => name.includes(word))) || (name.every((word) => said.includes(word)) && !name.every((word) => ENDS_IN_KIND.test(word)))) ? 'part' : undefined
}
/** "the map" of "No, the map.": a thing, and nobody. What has the name of an agent in it says whom they mean ("the gardener", "the website"). */
export const thingIn = (words: string, names: readonly string[]): string | undefined => {
  const what = putFor(words).replace(/[\s,]+(?:instead|please|now|again|thanks|thank you)(?=[\s,.!]*$)/iu, '').replace(/[\s\p{P}]+$/u, '').replace(/\s+/gu, ' ').trim(), all = plain(what)
  return A_THING.test(all) && !IS_WHO.test(all) && !DOES_IT.test(all) && !['it', 'name'].includes(namesWhom(all, names) ?? '') ? what : undefined
}
const A_THING_VI = /^(?:cái|con|chiếc|bản|quyển|cuốn|tấm|bức|cây|quả|trái|tờ|bộ|món|hộp|chai|bó|chậu) (?:[\p{L}\d]+ ){0,3}[\p{L}\d]+$/u, IS_WHO_VI = /(?:^| )(?:máy|máy tính|laptop|người|bạn|anh|chị|em|bên|đội|nhóm)(?= |$)/u
/** What Chief has itself, and no agent: "No, the volume." */
const OF_CHIEF = /(?:^| )(?:volume|news|time|date|day|weather|question|answer|message|messages|quiet|sound|voice|microphone|mic|brightness|light|screen|calendar|first|second|last|next|rest|same|other|status|detail|details|summary|reminder|reminders|timer|agent|agents|order|orders|wrong|whole|end|way|mistake|âm lượng|tin|giờ|câu hỏi|màn hình)(?= |$)/u
/** A word that stands in no name of a thing: "the door is open", "you too", "on the vase". */
const IN_NO_THING_VI = /(?:^| )(?:đang|bị|đã|sẽ|là|thì|tôi|mình|nó|gì|nào|sao|trên|trong|đó|này|kia|ấy|vậy|thế|không)(?= |$)/u
const IN_NO_THING = new RegExp(`${IN_NO_THING_VI.source}|(?:^| )(?:i|you|he|she|it|we|they|this|that|is|are|was|were|am|be|has|have|had|do|does|did|can|will|would|should|yes|no|not|what|who|why|when|where|how|in|on|at|to|for|from|with|by|(?:a|one) (?:minute|moment|sec|second|while)|ở)(?= |$)`, 'u')
/** "No, not page number two.": only what it is not. That was read as page number two (2027-01-02). */
const ONLY_NOT = /^[\s\p{P}]*(?:(?:oh|sorry|wait|hold on|hang on|actually|no|nope|nah|i (?:meant|mean|said)|à|ơ|không)(?!\p{L})[\s,.!…]*)*(?:not|never|không phải|đừng|chưa)(?!\p{L})[^,.;!?…]*[\s\p{P}]*(?:please|thanks|thank you|nhé)?[\s\p{P}]*$/iu
/** "Hang up the bell.", "print the card": an article behind the first word, and that says what is to be done. "Both the lamps" is a thing. */
const DOES_TO = /^(?!both |all |only |just |half |the |an? |my |your |our |his |her |their |these |those )\S+ (?:\S+ )?(?:the|an?|my|your|our|his|her|their|these|those) /u
/** "No, never mind.", "No, both.", "No, him.", "No, later.": none of those is a thing. "Her letter", "both lamps" and "today's menu" are. */
const NAMES_NONE = /^(?:(?:both|all|her|hers|him|them|me|us|mine|yours|ours|theirs|today|tomorrow|tonight|here|there|someone|somebody|everyone|everybody|stop|enough|some|whatever|cả hai|tất cả|(?:mon|tues|wednes|thurs|fri|satur|sun)day(?: morning| afternoon| evening| night)?)$|(?:before|after|until|till|without|if|unless|once|during|by|when|while|except|trước|sau|đến|nếu|khi|never mind|forget|nothing|none|neither|nobody|no one|everything|anything|something|(?:all|both) of (?:it|them|those|these|that|this)|later|now|yet|soon|anyway|maybe|perhaps|sorry|thôi|bỏ đi)(?= |$))/u
/** "The top of the kettle", "the steps behind the gate", "the kettle and teapot": two things in one. */
const TWO_THINGS = /^((?:the|a|an|my|your|our|those|these) (?:\S+ )??\S+) (?:(?:of|and|or) |(?:with|without|in|on|at|from|for|by|behind|under|above|below|beneath|beside|near|between|next to|in front of|on top of) (?=(?:the|a|an|my|your|our|those|these) ))((?:the |a |an |my |your |our |those |these )?\S+(?: \S+)?)$/u
const NO_LAST = '(?:rang|rings|broke|came|comes|fell|went|goes|left|stopped|stops|hurts|works|looks|got|ran|runs|said|says|won|want|wants|need|needs)$|\\S+(?:ed|ing)$', THE_THING = new RegExp(`^(?:the|these|those) \\S+(?: (?!${NO_LAST})\\S+)?$`, 'u')
/** What a thing is told by, and is none itself: "No, the blue". */
const TOLD_BY = '(?:big|bigger|biggest|small|little|large|long|short|tall|old|new|cheap|dark|round)(?:er|est|r|st)?|red|blue|green|yellow|black|white|grey|gray|brown|pink|purple|square|wooden|empty|broken|dirty|clean|heavy|nice|good|bad|other|next|spare|back|main|front|left|right', HAS_KIND = new RegExp(`(?:^| )(?:${TOLD_BY})(?= |$)`, 'u'), ENDS_IN_KIND = new RegExp(`(?:^| )(?:${TOLD_BY})$`, 'u')
const JOINS = 'of|and|or|but|with|without|for|from|by|as|which|because|before|after|into|onto|against|around|about|behind|under|above|below|beneath|beside|near|next to|between|in front of|on top of|the|an?|my|your|our|very|really|uhm?|um|erm?|à|ờ|ừm|cái|của|với|và|màu|ở', JOINS_LAST = new RegExp(`[\\s,]+(?:${JOINS})$`, 'iu'), MAY_JOIN_LAST = new RegExp(`[\\s,]+(?:${JOINS}|on|in|at|to|that)$`, 'iu')
/** "No, the top of", "No, the blue": they are not through. Undefined: nothing is open there. [bases]: their words without what hangs at the end. [isKind]: it may be all of it, where such a word told the thing before.
 *  "On" and "to" may end a name ("the light on", "cái bàn to"): they hang where the recognizer wrote no full stop. */
export const openEnd = (words: string): { bases: string[]; isKind: boolean; isEnded: boolean } | undefined => {
  const text = words.replace(/[\s.!…]+$/u, ''), isTrailing = /(?:…|\.{2,})\s*$/u.test(words), isEnded = !isTrailing && /[.!]\s*$/u.test(words), last = isEnded || /[à-ỹđ]/iu.test(text) ? JOINS_LAST : MAY_JOIN_LAST, bases = [text]
  while (last.test(bases.at(-1)!)) bases.push(bases.at(-1)!.replace(last, ''))
  const isKind = bases.length === 1 && !isTrailing && ENDS_IN_KIND.test(plain(text))
  return bases.length > 1 || isKind || isTrailing ? { bases, isKind, isEnded } : undefined
}
/** "No, the blue." is all of it behind "Take the red pen", and without a full stop only where that ends so itself. */
export const isOfKind = (of: readonly string[], isEnded: boolean): boolean => of.some((one) => (isEnded ? HAS_KIND : ENDS_IN_KIND).test(plain(one)))
const LEFT_OPEN = new RegExp(`(?:^|(?<=[\\s,]))(?:the|an?|my|your|our|cái|con|chiếc|bản)(?:\\s+(?:very|really|uhm?|um|erm?|${TOLD_BY}))*$`, 'iu')
/** "The fence green" ends in how it is to be, and is no one thing. */
export const isToldBy = (text: string): boolean => ENDS_IN_KIND.test(plain(text))
/** "The bell, not the lantern." says what it is not, and no more: one word, "the small one", or what stands in an order of [orders]. "Not the lantern on Friday" and "not the lantern tonight" may be a limit, and that went nowhere (2027-01-02). */
export const saysOnlyNot = (words: string, orders: readonly string[]): boolean => { const its = plain(notThe(words)); return its.split(' ').length < 3 || /^\S+ \S+(?: \S+)? ones?$/u.test(its) || orders.some((one) => ` ${plain(one)} `.includes(` ${its} `)) }
/** They only began to name it: "No, the", "No, not my". */
export const beginsAnew = (words: string): boolean => /^(?:(?:oh|sorry|wait|actually|no|nope|not|i (?:meant|mean|said)|không|nhầm|à) )+(?:the|an?|my|your|our|cái|con|chiếc|bản)$/u.test(plain(words))
/** The half and its rest as one: "No, the top of." "The kettle.", and "No, the big" "The big kettle.", which says the thing once more. */
export const withRest = (half: string, rest: string): string => {
  const end = openEnd(half), isAnew = end !== undefined && /^(?:just )?(?:the|an?|my|your|our|cái|con|chiếc|bản) /iu.test(rest)
  // "Sell the old." "The new stays." are two sentences: read as one, the order was turned round.
  if (!end || (end.isKind && !namedAnew(half, []) && (isAnew || plain(rest).split(' ').length > 2))) return `${half} ${rest}`
  const text = end.bases[0]!, twice = / (\S+)$/u.exec(text)
  if (twice && plain(twice[1]!) === plain(rest).split(' ')[0]) return `${text.slice(0, twice.index)} ${twice[1]!}${rest.trimStart().slice(twice[1]!.length)}`
  const left = isAnew && LEFT_OPEN.test(text) ? text.replace(LEFT_OPEN, '').trimEnd() : text
  return `${left} ${isAnew ? `${rest.charAt(0).toLowerCase()}${rest.slice(1)}` : rest}`.trim()
}
/** The thing that they name behind their no, as it was said. [isAlone]: it is one also where nobody can tell what it is instead of: not "my phone rang", nor "Oh, the phone.", which may be said to the room. [isPerhaps]: it may be somebody, no thing, or is Chief's own. [isWho]: it reads as somebody ("the designer"), as "the hammer" does too. */
export const namedAnew = (words: string, names: readonly string[]): { thing: string; /** "The dog and the cat fight." reads as two things too. */ isTwo?: true; /** A word of it is in the name of an agent: they are asked. */ mayBeWhom?: true; isAlone: boolean; isPerhaps: boolean; isWho: boolean } | undefined => {
  // "Actually, the telescope.", "The telescope, not the compass.": right behind an order that is as much as a no.
  if (!(isPutRight(words.replace(/ and (?=\S+(?: \S+){0,2}$)/iu, ' ')) || notThe(words) || /^(?:(?:oh|sorry|wait|hold on|hang on|actually|à|ơ|ý (?:là|mình|tôi|em|anh|chị)(?: là)?) )+(?:the|a|an|cái|con|chiếc|bản|quyển|cuốn|tấm|bức) /u.test(plain(words))) || /\?\s*$/u.test(words)) return undefined
  const what = putFor(words).replace(/[\s,]+(?:instead|please|now|again|thanks|thank you|nhé|cơ)(?=[\s,.!]*$)/iu, '').replace(/[\s\p{P}]+$/u, '').replace(/\s+/gu, ' ').trim(), all = plain(what), whom = namesWhom(all, names), count = all.split(' ').length, two = A_THING_VI.test(all) ? undefined : TWO_THINGS.exec(all)?.slice(1)
  if (!all || (two ? two.some((one) => one.split(' ').length > 3) : count > 4) || /[.!?…,;]/u.test(what) || (A_THING_VI.test(all) ? IN_NO_THING_VI : IN_NO_THING).test(two ? two.join(' ') : all) || whom === 'it') return undefined
  if (ONLY_NOT.test(words) || NAMES_NONE.test(all) || (!two && DOES_TO.test(all))) return undefined
  // "No, print the card." says what is to be done: as a thing it was "print print the card".
  if (count > 1 && !A_THING.test(all) && !A_THING_VI.test(all) && (isOrder(what) || startsDoing(what, tongueOf(words)))) return undefined
  const isVi = A_THING_VI.test(all), isWho = isVi ? IS_WHO_VI.test(all) : IS_WHO.test(all) || DOES_IT.test(all), isPerhaps = isWho || whom === 'name' || OF_CHIEF.test(all) || !(isVi || (two ? A_THING.test(two[0]!) : count <= 3 && A_THING.test(all)))
  return { ...(two && { isTwo: true as const }), ...(whom && { mayBeWhom: true as const }), thing: what.replace(/^\p{Lu}(?!\p{Lu})/u, (first) => first.toLowerCase()), isAlone: (notThe(words) !== '' || !/^(?:(?:oh|wait|hold on|hang on|à|ơ) )+(?:the|a|an|these|those|cái|con|chiếc|bản|quyển|cuốn|tấm|bức) /u.test(plain(words))) && (isVi ? count <= 3 && !isPerhaps : two ? THE_THING.test(two[0]!) && THE_THING.test(`the ${two[1]!.replace(/^(?:the|an?|my|your|our|those|these) /u, '')}`) : THE_THING.test(all)), isPerhaps, isWho }
}
/** One letter apart, or taken for each other by the ear: "map" and "mat". */
const isNear = (a: string, b: string): boolean => {
  if (soundsLike(a, b)) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a], at = [...long].findIndex((letter, i) => letter !== short[i])
  return short.length > 2 && long.length - short.length < 2 && long.slice(at + 1) === short.slice(long.length === short.length ? at + 1 : at)
}
/** [order] with [thing] in the place of its own: "Print the mat." and "the map" are "Print the map.". Undefined: nobody can tell which is its own. */
export const inItsPlace = (order: string, thing: string): string | undefined => {
  const [, head, tail] = /^(.*?\s)((?:the|a|an|my|your|our|this|that|those|these)\s[^.!?]+)[.!]*$/iu.exec(order.trim()) ?? []
  return head && tail && isNear(plain(tail).split(' ').at(-1)!, plain(thing).split(' ').at(-1)!) && !/\s(?:the|a|an|my|your|our|this|that|those|these|and|or|for|to|of|on|in|at|by|from|with|into|before|after|about|until)\s/iu.test(tail) ? `${head}${thing}.` : undefined
}
/** What the thing is, its last word, and no word before that. */
export const soundsIn = (order: string, thing: string): boolean => content(thing).slice(-1).some((word) => plain(thing).endsWith(word) && content(order).some((one) => one !== word && isNear(one, word)))
/** "No, both.", "No, not only Kite.": another has it as well, and nobody gives it up. "Không, chỉ Site." has a comma between, and is for Site alone. */
export const saysMore = (words: string): boolean => /(?:^| )(?:both|all|everybody|everyone|either|plus|cả|mọi người|tất cả)(?= |$)/u.test(plain(words)) || /(?<!\p{L})(?:not|không(?: phải)?) (?:only|just|chỉ)(?!\p{L})/iu.test(words)
/** "No, Site.", "No, not Kite, Site.", "Không, Site cơ.": they say whom they meant and nothing else, or ("No, Kite.") the one that has it. [names]: what they call each. */
const WHOM_ALONE = /^(?:no|nope|nah|not|sorry|oh|wait|actually|i|meant|mean|said|it|s|was|is|for|to|tell|ask|give|that|one|only|just|please|instead|không|phải|chỉ|nhầm|ý|là|mà|mình|tôi|em|anh|chị|bảo|nhắn|nói|cho|đưa|cơ|nhé|nha|chứ|à|ơ)$/u
export const isWhomAlone = (words: string, names: readonly string[]): boolean => {
  const all = plain(words), rest = names.reduce((text, name) => text.replaceAll(` ${plain(name)} `, ' '), ` ${all} `).split(' ').filter(Boolean)
  return !isQuestion(words) && rest.length > 0 && rest.every((word) => WHOM_ALONE.test(word)) && /(?:^| )(?:no|nope|nah|not|sorry|i (?:said|meant|mean)|instead|không|nhầm|ý)(?= |$)/u.test(all) && !saysMore(words)
}
/** Not that one: "Not Kite, Site." */
export const saysNotOne = (words: string, name: string): boolean => new RegExp(`(?:^| )(?:not|không phải) (?:for |to |cho )?${plain(name)}(?= |$)`, 'u').test(plain(words))
/** "No, the map." puts "Print the mat." right, and so does "No, print the map.". An order of something else, another agent, a question or what only tells of something does not. */
export const rightsOrder = (words: string, order: string): boolean => {
  const what = putFor(words)
  return isPutRight(words) && !isQuestion(words) && sentences(what).length < 2 && !/(?:^| )(?:other|others|another|else|agent|one on|someone|somebody|everybody|everyone|both|them|is|are|was|were|has|have|had|needs?|looks?|khác|kia|cả hai|họ|ai|bị|đang|vẫn)(?= |$)/u.test(plain(what)) && (!(isOrder(what) || startsDoing(what, tongueOf(words))) || shares(what, order))
}
/** Which of [orders] to one agent [message] puts right: the newest that has a word of it. Of none it says nothing, as that agent might drop what is still wanted. */
export const putRightOf = (message: string, orders: readonly string[]): string | undefined => orders.findLast((one) => plain(one) !== plain(message) && shares(one, message))
const SAME = /(?:^| )the same(?: (\p{L}+))?(?= |$)(?! as(?: |$))/u
/** What goes below "Use the same green.", to who was told it beside another: whose that is. */
export const SAME_AS = 'The same as I told '
/** "Tell Stage to paint the doors green, and Poster to use the same green.": Poster got "Use the same green." alone, and may not be told to paint doors (2027-01-01). [others]: what they told each of the
 *  others, in the same breath or just before. */
export function sameAs(order: string, others: ReadonlyArray<{ name: string; words: string }>): string | undefined {
  const at = SAME.exec(plain(order)), of = at?.[1] === undefined ? undefined : others.find(({ words }) => content(words).includes(at[1]!))
  return of && !isOfThemselves(of.words) && !/(?:^| )the same [^.]* as /u.test(plain(order)) ? `${SAME_AS}${of.name}: "${of.words.replace(/["“”]/gu, "'").replace(/[\s.!]+$/u, '')}."` : undefined
}
/** What they and Chief had said just before an order that points: it stands below the order, for whoever gets it. "How much is a ticket for a child?", "Five euros.", "Have Tickets make it six.": Tickets got
 *  "Make it six." and no word of what, one time in three (2027-01-01). Only where the two are surely of one thing, a sum behind a sum or a word in both: "Run it again.", behind the weather, is of that
 *  agent's own work, and nobody's blood test goes with "Make it shorter.". What Chief had asked is left out, and an answer that went to another agent: that is that one's. */
export function justBefore(order: string, last: { heard: string; said: string; isDoubted?: true | 'all'; sent?: ReadonlyArray<unknown> } | undefined): string | undefined {
  const said = plain(order), at = POINTS.exec(said)?.index
  if (at === undefined || isQuestion(order) || content(said.slice(0, at)).length > 1 || !last || last.isDoubted || (isOrder(last.heard) ? !/(?:^| )(?:the same|giống vậy|y vậy)(?= |$)/u.test(said) : last.sent?.length || !(isQuestion(last.heard) || /^(?:please |so |and )*tell me (?:what|how|when|where|who|which)(?= )/u.test(plain(last.heard))))) return undefined
  const told = sentences(last.said.replace(/\[\w+\]\s*/gu, '')).filter((one) => !one.endsWith('?') && plain(one) !== '').join(' '), quoted = (text: string): string => `"${text.replace(/["“”]/gu, "'")}"`
  const theirs = new Set(content(`${last.heard} ${told}`).filter((word) => !ANYWHERE.has(word))), behind = said.slice(at).replace(POINTS, '')
  // "Make it ten pages." has a thing of its own, and is of no "six degrees".
  const isInPlace = KINDS.some((kind) => { const left = ` ${behind} `.replace(kind, ''); return left !== ` ${behind} ` && ` ${plain(told)} `.search(kind) >= 0 && content(left).every((word) => theirs.has(word)) })
  const isOfIt = isInPlace || content(said).some((word) => theirs.has(word))
  if (!told || !isOfIt || last.heard.length > SAID_LETTERS || told.length > TOLD_LETTERS) return undefined
  return `${JUST_BEFORE.slice(0, -1)}${quoted(last.heard)} It said: ${quoted(told)}`
}
