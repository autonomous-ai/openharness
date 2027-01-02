/**
 * What cannot be taken back (lasting.ts) goes at a second, fresh yes: to the whole of it, read back with whom it goes to. A change begins that again.
 */
import type { Decision } from '../types.js'
import { figures } from './when.js'
import { within, afterYes, NO_LIMIT, content, isNo, isQuestion, isYes, isYesOrNo, plain, saysNot, saysWhen, stopsShort, type Tongue, isLedByAnswer, shares } from './heard.js'
import { saysInstead } from './instead.js'
import { lastingOf } from './lasting.js'
import { ALL_OF_IT, otherThing } from './otherThing.js'
import { namesTwoWays, startOf } from './sound.js'
import { A_NUMBER } from './withChange.js'
import { ASKS_IT, bareOption, INSIDE, MOST_LETTERS, MOST_WHOLE, ORDERS, sayable, sentences, SAID, sendingSaid, startsDoing, partOf, toDo } from './speech.js'

/** What waits for that yes. [key]: just this, to just these. */
export interface Second { key: string; agents: string[]; /** In their words, or Chief's own order. */ words: string; /** What code put into it, as the model had left it out (lostLimit.ts). */ left?: string; decision?: string; option?: number; /** Whom they gave an idea to. */ to?: string; /** The question of another that this one does it for: it is over once this has gone. */ instead?: string; /** A word behind the order held it back (confirmFirst.ts). */ isHeld?: true; /** Those of [agents] that say themselves that they cannot see what the yes is to. [isAll]: nothing else has to be said of it. */ blind?: { who: string[]; isAll: boolean }; }
/** What was read back to them, with whom it goes to. [at]: when they had heard the question it answers. */
export interface ReadBack { key: string; agents: string[]; at?: number; /** What else they ordered in that breath, and did not fit into the question: it is asked right behind their answer. */ next?: Array<{ agents: string[]; words: string }>; /** What comes of it, said behind the question (comes.ts): what they answer is the question. */ comes?: string; /** Of more whom it was read back for some have it, and these wait still. Chief asked nothing with that. */ isRest?: true; /** What code put into the order: with a word of theirs it goes out again. What the model wrote never does. */ left?: string }
export interface Whole { d?: Pick<Decision, 'question' | 'spoken' | 'options' | 'yes'>; option?: number; heard: string }

const LEADS = /^(?:(?:so|and|then|now|please|vậy|thế),? )*(?:(?:shall|should|may|can|do|must) (?:i|we)|(?:do you )?want me to|(?:do|would) you (?:want|like) (?:me |us )?to|is it (?:ok|okay|all right|alright|fine) (?:if (?:i|we)|to)|(?:(?:em|mình|tôi|anh|chị|bạn) )?(?:có )?(?:nên|cần|muốn)(?: (?:em|mình|tôi))?|(?:(?:em|mình|tôi) )?có(?= (?:trả|đóng|chuyển|thanh toán|mua|đặt|xóa|xoá|gửi|đăng|xuất bản|tắt) )|(?:em|mình|tôi)(?: (?:có|nên|sẽ|muốn))*)(?= )\s*/iu
const TURNED = /^(?:should|shall|does|will|can|may) (.+?) (?:be |get )(\p{L}+(?:ed|en|id|t|wn))(?= |$)(.*)$/iu, LETS = /^(?:should|shall|does|will|can|may) (.+?) (go (?:live|public|online).*)$/iu
const ENDS_VI = /(?:,? (?:luôn|được))?(?: (?:không|nhé|nha|chứ|đúng không|chưa|hả))+$/iu
export const inside = (text: string): string => text.trim().replace(/[.!?…]+$/, '').replace(INSIDE, (first) => first.toLowerCase())
/** "The guide is ready to publish, okay?", "which photos should I delete?": no order stands in it. */
const NO_ORDER = /^(?:the|a|an|my|our|your|all|some|is|are|was|were|which|what|who|whom|whose|when|where|how|why|it|this|that|these|those|there|he|she|they|we|you|i|ok|okay|if|does|do|did|would|has|have|had|mind)(?= |$)/u
const AFTER_IT = /,? (?:before|until|when|once|while|so|trước khi|để|khi) (?:i|we|em|mình|tôi) .+$/iu, NOT_ITS = /^(?:don t|don['’]?t|not|never|already) | (?:yourself|on your own)$/u
/** What the question asks for, as an order: "publish the guide" of "Shall I publish the guide, or wait?" */
function actOf(d: Pick<Decision, 'question' | 'spoken'>): string | undefined {
  const short = sentences(d.question), heard = sentences(d.spoken), asked = heard.filter((one) => one.trim().endsWith('?'))
  const kinds = (some: string[]) => some.flatMap((one) => one.split(/ (?:and|và) /u)).map((one) => lastingOf(one)).filter(Boolean), its = kinds(short), [theirs] = kinds(asked)
  // The short question may be of another thing than the one they heard: theirs is what their yes goes with.
  const isOrder = (one: string): boolean => /\?\s*$/u.test(one) || startsDoing(one.trim(), 'en') || (startsDoing(one.trim(), 'vi') && !/ là /iu.test(one))
  const all = its.length && theirs && !its.includes(theirs) ? [...asked, ...short] : [...short, ...heard], byWords = all.filter((one) => lastingOf(one) && isOrder(one))
  // Where no word tells it (effect.ts), the question itself: "Shall I let them go?", "Clear the attic list?"
  for (const one of byWords.length ? byWords : all.filter((each) => each.trim().endsWith('?') && (LEADS.test(each.trim()) || ORDERS.test(each.trim()))).slice(-1)) {
    const asks = one.trim().replace(/[.!?…]+$/, '').replace(/, (?:or|hay|hoặc) .*$| (?:or|hay|hoặc) (?:not|wait|leave|keep|hold|skip|later|no|không|thôi|để|chờ|đợi)(?: .*)?$/iu, ''), turned = TURNED.exec(asks), lets = LETS.exec(asks)
    if (turned) return `have ${turned[1]} ${turned[2]}${turned[3]}`
    const act = asks.replace(LEADS, '').replace(ENDS_VI, ''), first = act.replace(AFTER_IT, '')
    // "Do you want to see the photos before I delete them?", "do you want to pay it yourself?": the order is no more than what comes later, or not the agent's.
    if ((first !== act && !lastingOf(first)) || NOT_ITS.test(plain(act))) return undefined
    if (!lets && (NO_ORDER.test(plain(act)) || / (?:or|hay|hoặc) /iu.test(act))) return undefined
    if (lets) return `let ${lets[1]} ${lets[2]}`
    const order = inside(act.replace(/^\p{Ll}/u, (first) => first.toUpperCase())), before = beforeAsks(act), pays = before ? inside(act.slice(act.indexOf(before) + before.length).replace(/^\s*[,:—–-]\s+/u, '')) : ''
    // "Flower shop: send the 120 euros?" says whom it is for before the order: that is said before it, once (paymentOf).
    return content(before).length > 0 && isBarePay(pays) ? pays : order
  }
  return undefined
}
/** [text] has [words] just as they are, one after the other: "but not the ones from May" is nothing but common words, and was taken for a plain yes. */
export const hasAll = (text: string, words: string): boolean => ` ${plain(text)} `.includes(` ${plain(words)} `)
/** Beside a yes these say nothing of what is to be done: "yes, mum", "yes, she is here", "yes, that is right". */
const CHATTER = /^(?:(?:go for it|go (?:right )?ahead|go on|make it happen|let s (?:do|try|have) (?:it|that)|(?:give )?it a try|try it|why not|sounds (?:good|great|like a plan)|làm|luôn|đi|đó|thử|xem|triển|triển khai|duyệt|chốt|(?:that|it) (?:would|d|will|ll) (?:really |also |surely )?(?:help(?: (?:me|us))?(?: a lot)?|be (?:great|good|nice|lovely|perfect|wonderful|fine|a (?:great |big )?help)|do|work)|that helps|(?:thanks|thank you|cheers) (?:a lot|so much|very much)|i d (?:like|love|appreciate) (?:that|it)|vậy (?:thì )?tốt quá|thế (?:thì )?tốt quá|right now|right away|at once|for sure|mum|mom|mama|dad|papa|honey|darling|dear|love|chief|thanks|thank you|cheers|please|of course|sure|exactly|right|correct|absolutely|definitely|good|great|fine|perfect|do that|do it|do so|that s (?:right|it|fine|good|all)|that is (?:right|it|fine|good|all)|i (?:said|did|do|am|heard|know|mean it)|i m \S+|(?:he|she) (?:is|s|was) (?:here|coming|back|home|asleep|calling|ready|in|out|at \S+|on the (?:phone|way))|mẹ|ba|cha|anh|em|cảm ơn|đúng|đúng rồi|nhé|nha)(?: |$))+$/u
const LIMITS = /^(?:but |nhưng |mà )?(?:only|except|without|minus|with|not|if|once|when|after|before|until|from|in|on|at|for|by|just (?:the|in|on|for|to|those|this)|chỉ|trừ|đừng|không|nếu|khi|sau|trước|với|vào|miễn|provided|as long as|unless)(?= )/u
/** With no yes before it only these are one: "not now" is none. */
const ALONE = /^(?:(?:but|nhưng|mà) \S+|only|except|without|minus|chỉ|trừ)(?= )/u
/** The limit in what they say to a question: "without the video" of "yes, but without the video", "No, on Monday". Undefined: "yes, mum" has none. */
export function limitOf(heard: string): string | undefined {
  const all = heard.replace(NO_LIMIT, ' ').trim().replace(/[\s,]*[.!?…]*$/, ''), after = afterYes(all).replace(/^[\s,.;–-]+/u, '')
  // "Ừ, không phải ảnh xanh, chỉ ảnh đỏ": its "không" is no no beside the yes, but the first word of what they want.
  const [, lead = '', own = ''] = /^([^,.;!…]+)[,.;!…]+\s+((?:không|chẳng) \p{L}[^]*)$/iu.exec(all) ?? [], then = own !== '' && isYes(lead) && own.length > after.length ? own : after, said = plain(then)
  if (then === all) return ALONE.test(said) ? inside(all) : undefined
  const head = all.slice(0, all.length - then.length)
  // Behind a yes, whatever is no mere chatter is part of it: what was not understood is read back to them, and never left out.
  if (isYes(head)) return said === '' || CHATTER.test(said) || (stopsShort(all) && !/ only$/u.test(said)) ? undefined : inside(then)
  return isNo(head) && (LIMITS.test(said) || saysWhen(then)) && !/^(?:but |nhưng )?(?:not|đừng|không)(?= )/u.test(said) ? inside(then) : undefined
}
/** What an answer is: a yes and nothing else, or a yes with a limit, in their own words and without what leads it: "but keep the third one" of "Yes, go ahead, but keep the third one." */
export type YesIn = { is: 'yes' } | { is: 'limit'; limit: string }
/** A yes as any, where it begins what they say. */
const GOES = /^(?:(?:please|just|then|so|oh|okay|ok|yes|yeah|sure|cứ|ừ|thì) )*(?:go|go (?:right )?ahead|go for it|go on|do (?:it|that|so)|make it so|please do|send (?:it|that)(?: off)?|làm|gửi|cứ thế|right|correct|exactly|perfect|great|good|fine|absolutely|of course|sure thing|all ?right|sounds (?:good|great|fine)|đúng(?: rồi)?|chuẩn(?: rồi)?)(?: (?:please|then|now|it|too|luôn|đi|nhé|nha|mà))*$/u
/** All that may stand beside a yes and leave it one: the whole list, and it is closed. What is not in it is a limit, whatever it is of, and whoever's name it sounds like. */
const NO_MORE = new RegExp(`^(?:(?:and|but|so|then|oh|well|really|và|thì|mà) )*(?:${[
  '(?:just |only )?(?:go (?:right )?ahead|go for it|go on|do (?:it|that|so)|send (?:it|that)|build (?:it|that)|get it done|make it (?:so|happen)|please do|like (?:that|this)|now|right (?:now|away)|at once|today)',
  '(?:that s |it s )?(?:all|all (?:\\d+|two|three|four|five|six|seven|eight|nine|ten)|everything|every one|each one|both|the lot|the whole lot|all (?:of )?(?:it|them|that|those|these)|everyone|everybody|tell them(?: all)?)(?: of (?:it|them))?', '(?:those|these) ones', '(?:just )?get (?:rid of (?:it|them|those|that)|on with it)', 'i (?:really )?(?:do )?(?:want|need|mean|like|love) (?:it|that|them|this)(?: gone)?', 'i m (?:very |quite |really )?sure', '(?:it s |they re )?(?:not|no longer) (?:needed|used|wanted)(?: any ?more)?', '(?:leave|để) (?:it|that|them) (?:to|for) \\S+', '(?:cứ )?để (?:em|nó|anh|chị|họ)(?: ấy)? làm',
  'if you (?:like|want|wish|can|could|would|please|think so|say so|don t mind|must)(?: to)?', 'if (?:possible|necessary|needed|so)', 'if that s (?:ok|okay|fine|all right)', 'if it helps', 'when(?:ever)? you (?:can|re ready|are ready|have time|like|want)', 'as soon as (?:possible|you can)', 'as you (?:like|wish|said|say|read it)', 'as it (?:is|was|stands)', 'whatever it takes', 'why not', 'of course', 'by all means',
  'no (?:problem|worries|doubt|question|rush|hurry|objections?)(?: at all)?', 'not a problem', 'without (?:a |any )?(?:doubt|question)', '(?:don t|do not) (?:worry|wait)', 'keep going', 'not at all', 'that s (?:what i (?:want|meant|said)|the one|the plan|it)', 'sounds (?:good|great|fine|right)', '(?:tell me|let me know) when it s (?:done|ready)|if that s (?:ok|okay|fine|all right) with you|(?:you can|let s) (?:start|begin)|do both', 'looks? (?:good|great|fine|right)(?: to me)?|good to go|deal|understood|(?:i m |we re )?happy with (?:it|that|this|them)|of course you can|as (?:fast|quickly) as (?:you can|possible)|as (?:usual|always)|(?:the )?same as (?:always|usual|ever)|(?:as|like) we (?:said|discussed|agreed)|the whole thing|for (?:heaven|god|goodness) ?s? sake|my (?:dear|friend)|about time', 'ổn(?: đó| rồi)?|làm ngay|chắc chắn rồi', 'finally|wonderful|awesome|obviously|coming|good morning|as planned|as soon as possible|asap|i (?:want|d like) you to|if you re sure', 'không cần nữa(?: đâu)?|bảo (?:nó|họ|em ấy)(?: làm)?', 'nice|cool|lovely|confirmed|proceed|approved|got it|all good|like i said|as i said|that works|(?:go )?ahead with (?:it|that)|(?:carry|go) on', 'immediately|straight ?away|as you think|it s fine', 'sir|madam|ma am|sweetie|guys|buddy|mate|man', '(?:be )?quick(?:ly)?', 'hurry(?: up)?', 'again', 'i (?:think|guess|suppose) so', 'thanks(?: .*you)?', 'okay', 'ok', 'yes', 'yeah', 'yep', 'too', 'indeed', 'certainly',
  'làm(?: luôn)?(?: đi)?', 'gửi(?: luôn)?(?: đi)?', 'hết', 'tất cả', 'cả (?:hai|ba|hết)', 'được', 'nếu (?:được|em (?:muốn|thích|rảnh)|có thể|tiện)', 'không (?:sao|có gì|vấn đề gì)(?: đâu)?', 'đừng (?:lo|ngại)', 'chắc(?: chắn)?', 'vậy(?: thôi| đi)?', 'thế(?: thôi| đi)?', 'ngay(?: đi| bây giờ| lập tức)?', 'nhanh(?: lên| đi)?(?: lên)?', 'tốt(?: lắm| quá)?', 'hay(?: đó| đấy| lắm)?', 'đồng ý', '(?:vậy |thế )?cũng được', 'giúp (?:anh|em|tôi|chị|mình)(?: với)?', '(?:mẹ|ba|bố|con|em|anh|chị)(?: ơi| à)?', 'nhờ em', 'luôn(?: đi)?', 'rồi', 'ừ', 'dạ', 'vâng',
].join('|')})(?: (?:please|then|now|thanks|thank you|chief|mum|mom|dad|đi|nhé|nha|ạ|em))*$`, 'u')
/** A part of what is asked about, whatever they tell of it: "the third one is my favourite". */
export const POINTS_AT = /(?:^| )(?:(?<!no )ones?|first|second|third|fourth|fifth|last|(?<!(?:re|are|is|s|so|too|very|quite) )(?:old|new)|rest|others?|(?:cái|con|bản|mấy cái) (?:này|kia|đầu|cuối|cũ|mới|thứ|còn lại))(?= |$)/u
/** They name what is to stay, or when. */
/** In a sentence of their own: "it's only May", "they can go if there is a copy", "you can do it tomorrow". "They only take up space" is why. */
const IN_THEIRS = /(?:^| )(?:only (?!(?:takes?|uses?|costs?|gets?|wastes?|fills?|makes?|needs?|wants?|has|have|sits?)(?: |$))(?!(?<=(?:they re|they are|it s|that s|these are|those are) only )(?:copies|a copy|old|junk|tests?|drafts?|duplicates)(?: |$))|(?:if|when|once|skip|spare|rather|(?<!can t )wait|myself|tomorrow|tonight|later|not ready|no copy|(?:on |next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|chỉ|nếu|khi|mai|đợi|chờ)(?= |$))/u
/** "I'll be back tomorrow.", "We have guests tonight.", "I checked them myself.": no time for what was asked, and nobody else to do it. */
const OF_THEIR_DAY = /^(?:i ll be (?:back|home|away|out|late|there|here|in|at)|i m (?:back|home|away|out|off)|we (?:re|ll be) (?:away|out|off|back|home)|we have (?:guests|visitors|company|people|friends)|i(?: ve)? (?:checked|looked|saw|seen|read))(?= |$)(?!.* (?:if|when|once|only|rather|skip|spare|wait) )/u
/** What leads to the thing itself: "you can delete May", "I mean May". The rest says what it is. */
const LEADS_TO = /^(?:i mean|i meant|i want you to|i d like you to|(?:this|that|it) (?:is|s) for|(?:you|we|they) (?:can|could|may|should)) (?=(?:delete|remove|pay|send|buy|clear|erase|drop) \S|(?!(?:it|that|them|this|yes|now|do|go|so|be|have|see|get|talk|use)(?: |$))\S+$)/u
export const A_LIMIT = /(?:^| )(?:but|except|unless|until|before|after|nhưng|trừ|đừng|trước khi|sau khi)(?= |$)|(?:^| )(?:we re|we are|i m|i am|you can|you could|you should|please) (?:keeping|keep|skip|skipping|leave|leaving) (?!it |now|going)\S/u
/** ONE rule for every answer, and no look at names: what begins with a yes is a yes where nothing stands behind it but [NO_MORE], the words of what was asked ([of]), a question, or a sentence of their own that holds nothing back ("Yes, they only take up space."); with anything
 *  else it is a limit, and goes along. Taken for a plain yes, all of it had gone (2027-01-02). Undefined: no yes at all, a no, or one that breaks off. [leads]: what is a yes to that question beside: "Delete them, but …". */
const countOf = (word: string): number | undefined => figures(word).find(({ is }) => is !== undefined)?.is
/** "may", "june" of "pay the bills for May and June", and each of "the photos, the videos and the notes". One thing alone is no list. */
const thingsOf = (of: string): string[] => {
  const [, before = '', last = ''] = /^(.*[\p{L}\d]) (?:and|và) ((?:(?:the|my|our|your|for|in|to|of|mấy|cái) )*[\p{L}\d]+)/u.exec(of.toLowerCase().replace(/,(?= (?:and|và) )/gu, '')) ?? []
  const all = [...before.split(/, /u).slice(/, /u.test(before) ? 0 : -1), last].map((one) => plain(one).split(' ').at(-1)!)
  return last === '' || all.some((one) => one === '' || ITSELF.test(one)) ? [] : all
}
export function yesIn(heard: string, of = '', leads: (first: string) => boolean = () => false): YesIn | undefined {
  const all = heard.replace(NO_LIMIT, ' ').replace(FILLER, ' ').trim(), asked = plain(of).split(' '), isOneOfTwo = / (?:or|hay|hoặc) /u.test(plain(of))
  // "Delete them", to "should I ask Garden to delete the photos?": what was asked, once more. Of two ways it may be the other one.
  const isHeld = (said: string): boolean => A_LIMIT.test(said) || saysWhatStays(said, of) || (POINTS_AT.test(said) && !said.split(' ').every((word) => asked.includes(word) || /^ones?$/u.test(word)))
  // "Yes, the videos.", to "delete the photos and the videos?", and "all three" of nine: a part of it, and the rest had gone with it.
  const counts = new Set(asked.filter(isCount).map(countOf)), things = thingsOf(of)
  const isPart = (said: string): boolean => { const its = said.split(' '); return !/^(?:and|và) |(?:^| )(?:both|too|also|as well|hết|cả)(?= |$)/u.test(said) && ((counts.size > 0 && its.some((word) => isCount(word) && !counts.has(countOf(word)))) || (things.some((one) => its.includes(one)) && !things.every((one) => its.includes(one)))) }
  const repeats = (said: string): boolean => of !== '' && !isPart(said) && !(isOneOfTwo && isHeld(said)) && (` ${plain(of)} `.includes(` ${said} `) || (!isHeld(said) && said.split(' ').every((word) => asked.includes(word) || ITSELF.test(word) || /^ones?$/u.test(word) || (isCount(word) && counts.has(countOf(word))))) && !/^(?:this|that) ones?$/u.test(said))
  // "Just delete them.", and "Xoá đi." to a question in English. "Just the photos" leaves some out.
  const doesIt = (said: string): boolean => { const act = said.replace(/^(?:just|really|cứ) /u, '').replace(/ giúp (?:anh|em|tôi|chị|mình)(?: với)?$/u, ''), [, verb = '', rest = ''] = /^(\S+) ?(.*)$/u.exec(act) ?? []
    return !ITSELF.test(verb) && !isPart(act) && rest.split(' ').every((word) => word === '' || ITSELF.test(word)) && (asked.includes(verb) || (REMOVES.test(plain(of)) ? REMOVES.test(verb) || verb === 'bỏ' : rest !== '' && !HOLDS_OFF.test(verb))) }
  const isYesToo = (one: string): boolean => { const bare = one.replace(/^[\s,.;:!…–-]*(?:(?:go ahead and|and|please) )*/iu, '').replace(/[\s,.;:!…–-]+$/u, ''); return bare !== '' && ((isYes(bare) && isYesOrNo(bare) && !isPart(plain(bare))) || GOES.test(plain(one)) || GOES.test(plain(bare)) || leads(bare) || repeats(plain(bare)) || doesIt(plain(bare)) || (CHATTER.test(plain(bare)) && !isPart(plain(bare)))) }
  if (isNo(all.split(/[,.;!?…]/u)[0]!) || /^\s*(?:no|không) /iu.test(all) || (stopsShort(all) && !/ only[\s.!]*$/iu.test(all)) || /(?:^| )(?:(?<!why )not|for|with|from|keep|but|except|the|an?|my|your|of|and|or|đừng|trừ|nhưng)$/u.test(plain(all))) return undefined
  // "Yes, but not now." puts it off.
  if (PUTS_OFF.test(plain(all))) return undefined
  // Each part with the mark before it: a full stop begins a new sentence, a "but" a new part.
  const parts = [...all.matchAll(/[^,.;:!?…–]+[,.;:!?…–]*/gu)].flatMap(({ 0: part, index }) => [...part.matchAll(/.+?(?=(?<!(?:^|\s)(?:all|all of (?:it|them)|everything|everyone|any|tất cả|hết))\s(?:but|except|unless|without|nhưng|trừ)\s|(?<=\b(?:ahead|it|that|please|okay|ok|sure|fine))\sonly\s)|.+$/gsiu)].map((one) => ({ at: index + one.index, text: one[0] }))).filter(({ text }) => plain(text) !== '')
  const first = parts[0]?.text ?? '', behind = afterYes(first).replace(/^\s*(?:go ahead|do it|go on)(?: and)? (?=\S)/iu, '')
  if (!isYesToo(first) && (behind === first || beginsWithNo(first))) return undefined
  // "Yes. No, wait." and "Yes, actually no." take it back, and "Yes, but is it ready?" asks before it is one.
  if (parts.some(({ at, text }, i) => i > 0 && (isNo(text) || TAKES_BACK.test(plain(text)) || (/\?\s*$/u.test(text) && !asksToKeep(text, of) && (/^(?:but|nhưng) /u.test(plain(text)) || !/[.!…]\s*$/u.test(all.slice(0, at)))))) || (parts.length === 1 && /\?\s*$/u.test(all))) return undefined
  const held = parts.flatMap(({ at, text }, i) => {
    const rest = i === 0 ? (isYesToo(text) ? '' : behind) : text, said = plain(rest), isNew = OWN_SENTENCE.test(said) && !isHeld(said) && (!IN_THEIRS.test(said) || OF_THEIR_DAY.test(said)) && (!LEADS_TO.test(said) || isYesToo(said.replace(LEADS_TO, '')) || NO_MORE.test(said.replace(LEADS_TO, '')))
    return said === '' || (/^(?:and|và) /u.test(said) && hasAll(of, said)) || (!isPart(said) && (NO_MORE.test(said) || CHATTER.test(said))) || isYesToo(rest) || isNew || (/\?\s*$/u.test(text) && !isHeld(said.replace(ASKS_FOR_IT, ''))) ? [] : [{ from: at + text.length - rest.trimStart().length, to: at + text.length }]
  })
  return held.length ? { is: 'limit', limit: all.slice(held[0]!.from, held.at(-1)!.to).replace(/^[\s,.;:–-]+/u, '').replace(/^(?:can|could|would|will) you (?:please )?/iu, '').replace(/[\s,.;:!?…–]+$/u, '') } : { is: 'yes' }
}
/** "Yes, the videos.", of the photos and the videos: the rest stays, and that is said with it. Said again to just that, it is there already. */
export const onlyThat = (limit: string, order: string, isVi: boolean): string => (plain(limit).split(' ').every((word) => plain(order).split(' ').includes(word)) ? `${isVi ? 'nhưng chỉ' : 'but only'} ${lowered(limit).replace(/^(?:just|only|chỉ) /iu, '')}` : lowered(limit))
/** "Can you keep May?" behind a yes: a part stays, and no question is asked. */
export const asksToKeep = (words: string, question: string): boolean => { const all = words.trim(), bare = all.replace(/^(?:can|could|would|will) (?:you|we) (?:please )?/iu, ''); return bare !== all && saysWhatStays(bare, question) }
/** "Yes, but not now.", "Yes, later.": it waits, and nothing of it goes now. */
export const isPutOff = (heard: string): boolean => PUTS_OFF.test(plain(heard))
const PUTS_OFF = /(?:^| )(?:but|nhưng|yes|yeah|ok|okay|sure|ừ) (?:just )?(?:not (?:right )?now|not (?:just )?yet|later|(?:a (?:bit|little) )later|để sau|chưa|khoan)(?: (?:please|đã|nhé|nha|em))*$/u
/** What a voice fills a pause with. */
const FILLER = /(?<=^|[\s,.])(?:u+m+|u+h+|e+r+m?|hm+|ờm|ừm)[\s,.…]+(?=\S)/giu
const TAKES_BACK = /^(?:(?:oh|and|or|well) )*(?:stop|wait|hold on|hang on|cancel(?: it| that)?|never ?mind|actually(?: no)?|scratch that|khoan(?: đã)?|dừng(?: lại)?|thôi(?: khỏi)?)$/u
const ASKS_FOR_IT = /^(?:(?:can|could|would|will) you (?:please )?|please )/u
const ITSELF = /^(?:it|them|everything|him|her|both|that|those|these|all|now|please|then|the|out|away|up|off|of|too|nó|chúng|hết|đi|luôn|nhé|nha|mấy|cái)$/u
/** What begins a sentence of their own: why, or what somebody told them. */
const OWN_SENTENCE = /^(?:i|we|you|he|she|it|they|there|here|this|that|what|how|nobody|no one|everybody|everyone|muốn|mẹ|ba|bố|mấy|có|tôi|mình|anh|chị|em|nó|họ|không ai)(?= |$)|(?:^| )(?:told me|asked me|already asked|as \S+ said|không ai (?:cần|dùng|xài)|nói (?:với )?(?:tôi|anh|em) rồi)(?= |$)/u
/** "Keep it", "leave them": no yes, whatever was asked. */
const HOLDS_OFF = /^(?:archive|hide|postpone|delay|pause|schedule|reschedule|edit|fix|undo|keep|leave|skip|hold|stop|cancel|wait|drop|forget|change|make|move|save|spare|check|read|show|giữ|để|bỏ|dừng|khoan|đợi|đổi|đọc)$/u
const beginsWithNo = (words: string): boolean => isNo(words.trim().split(/\s/u)[0] ?? '')
/** What [limitsIt] does not take for one: "if it is dry", "just the left one", "all but the fifth". To a question of an agent's own, where "Yes, the first one." chooses and "Of course, every month." says why. */
export const leadsLimit = (limit: string): boolean => /^(?:if|provided|as long as|nếu|apart from|other than|besides|save|just (?:the|that|this|those|these|not)|(?:all|everything) (?:but|except))(?= )/u.test(plain(limit))
/** What closes a limit and says nothing of it: "without seeds then", "only the kitchen, please". */
const CLOSES = /(?:[\s,]+(?:then|please|thanks|thank you|chief|i guess|i think|vậy|thế|đi|nhé|nha|ạ|em))+$/iu, ARTICLES = /(?<= )(?:the|a|an|any) /gu
/** [limit] is what [option] says itself, and no limit to it: "Without the seeds then.", to "With seeds, or without seeds?" The agent was told "bake them without seeds, without the seeds" (2027-01-01).
 *  "Without one" is so of the option that goes without. */
export function isInOption(option: string, limit: string): boolean {
  const bare = (text: string): string => ` ${plain(text)} `.replace(ARTICLES, ''), its = bare(option), said = bare(limit.replace(CLOSES, '')), [, leads] = /^ (without|except|only|just) (?:one|it|them|that|those|these) $/u.exec(said) ?? []
  return its.includes(said) || (leads !== undefined && its.includes(` ${leads} `))
}
const LEADS_IN = /^(?:(?:and|but|only|just|yes|no|và|nhưng|mà|chỉ)(?: |$))*/u
/** Behind these a whole sentence comes, or one of [SHORTLY]: "if possible". Behind [OF_TIME] a time or a thing may come as well: "after lunch". */
const OF_SENTENCE = /^(?:when|whenever|if|once|unless|while|as long as|as soon as|provided|chừng nào|khi nào|khi|nếu|miễn là|miễn)(?= |$) ?/u
const OF_TIME = /^(?:not )?(?:until|till|after|before|except|without|cho đến khi|đến khi|cho đến|tới khi|sau khi|trước khi|sau|trước|trừ khi|trừ)(?= |$) ?/u
/** "when Shop is done", "if Docs agrees": until when it waits, or on what. */
export const isCondition = (limit: string): boolean => { const said = plain(limit).replace(/^(?:but|only|nhưng|chỉ) /u, ''); return OF_SENTENCE.test(said) || OF_TIME.test(said) }
const SHORTLY = /^(?:possible|needed|necessary|ready|done|finished|free|able|asked|quiet|safe|open|closed|approved|tested|so|not|xong|rảnh|được|cần|tiện|kịp|ổn)$/u
const A_THING = /^(?:(?:the|a|an|my|your|our|their|his|her|its|this|that|these|those|all|cái|con|mấy|những|các) )?\S+$/u
/** It breaks off: "when shop" of "when Shop is done", which nobody can keep to. It had been read back, and garden did it at once (2026-12-30). [names]: the agents'. */
export function isHalfLimit(limit: string, names: string[]): boolean {
  const said = plain(limit).replace(LEADS_IN, ''), isName = (words: string): boolean => names.some((name) => plain(name) === words.replace(/^the /u, ''))
  // "Only once" is how often, and whole.
  if (/(?:^| )(?:only|just) once$/u.test(plain(limit))) return false
  if (said === '' || /(?:^| )(?:not|for|with|from|until|till|(?<!\p{L} thì )(?:đừng|không)|cho|với|đến)$/u.test(said) || stopsShort(limit.replace(/[\s.!…,;]+$/u, ''), names)) return true
  const rest = [OF_SENTENCE, OF_TIME].map((one) => (one.test(said) ? said.replace(one, '') : undefined))
  if (rest[0] !== undefined) return rest[0] === '' || isName(rest[0]) || (A_THING.test(rest[0]) && !SHORTLY.test(rest[0]))
  // "Except Docs" leaves one out, and is whole.
  if (rest[1] !== undefined) return rest[1] === '' || (isName(rest[1]) && !/^(?:except|without|trừ) /u.test(said))
  return /^(?:but|nhưng) /u.test(plain(limit)) && isName(said)
}
/** Nothing stands beside the yes in all they said ([heard]) but talk, a question, an order for another, or what they were just asked ([before]). Whoever takes
 *  a part of their words for the yes answers for the rest of them here: "Yes. The ones from Shop." was a yes and something else, and all was deleted (2026-12-30). */
export function isYesAlone(heard: string, before: string, isForAnother: (rest: string) => boolean): boolean {
  const limit = limitOf(heard)
  return limit === undefined || hasAll(before, limit) || isQuestion(limit) || /\?\s*$/u.test(heard) || isForAnother(limit.replace(/^(?:(?:and|but|then|và|nhưng|rồi)[ ,]+)+/iu, ''))
}
/** "No, never", "no, leave them", "no, thank you": nothing but a no. */
const ONLY_NO = /^(?:(?:no|stop|never|nothing|please|leave|keep|it|them|that|this|as|is|are|they|don t|do not|do|bother|thanks|thank you|very much|forget|never mind|not at all|absolutely not|i will|i ll|myself|đừng|thôi|để đó|giữ lại|cảm ơn)(?: |$))+$/u
export function isOnlyNo(heard: string): boolean {
  const all = heard.trim().replace(/[.!?…]+$/, ''), then = afterYes(all)
  return then !== all && isNo(all.slice(0, all.length - then.length)) && ONLY_NO.test(plain(then))
}
const NOES = /^(?:(?:no|nope|nah|never|không|thôi|please|just|oh|hey|ấy|ơi)(?: |$))*/u, NOT_IT = /^(?:(?:please|just) )?(?:don t|do not|dont|never|not|đừng(?: có)?)(?= |$) ?/u
const THAT = /^(?:anything|any|nào|cái|it|them|that|this|those|these|do|touch|ever|even|dare|please|you|now|all|at|any|of|yet|the|a|chief|nó|cái đó|nữa|nha|nhé|đi|em|mà|đó|hết|gì|làm|vậy)$/u
/** They say no to what they were asked, in more words than one: "No, don't.", "Don't delete them.", "Đừng xoá nữa." It is a no, and nothing else is read into it:
 *  behind the order, as "delete the old pages, don't?", the next yes would have turned it round (2026-12-30). [other]: the way that is not what was asked. */
export function isNoToIt(heard: string, before: string, other = ''): boolean {
  const all = heard.trim().replace(/[.!…]+$/, '')
  if (/\?/.test(all) || saysWhen(all)) return false
  if (isOnlyNo(all) && !/(?:^| )(?:stop|nothing|forget)(?: |$)/u.test(plain(all))) return true
  const rest = plain(all).replace(NOES, ''), said = rest.replace(NOT_IT, ''), known = new Set(plain(before).split(' '))
  // "Don't keep them", to "Delete them, or keep them?", is the other way.
  if (said === rest || NOT_IT.test(plain(before).replace(/^.*(?:[.?] )/u, ''))) return false
  const words = said.split(' ').filter((word) => word !== '' && !THAT.test(word)), elses = new Set(plain(other).split(' '))
  return words.every((word) => known.has(word)) && !words.some((word) => elses.has(word))
}
/** The no that [heard] begins with, and whether it is said of something that [of], the question, has no word of. "Not the right time." and "Don't delete anything." name nothing. */
function negated(heard: string, of: string): { no: string; said: string; names: boolean } {
  const all = plain(heard).replace(/^(?:(?:but|and|nhưng|mà) )+/u, ''), said = all.replace(NOES, '').replace(NOT_IT, ''), no = all.slice(0, all.length - said.length), known = new Set(plain(of).split(' '))
  const isNo_ = !/\?/.test(heard) && (/(?:^| )(?:don t|do not|dont|never|not|đừng)(?= |$)/u.test(no) || (/(?:^| )không /u.test(no) && REMOVES.test(said)))
  return { no: isNo_ ? no : '', said, names: (/^(?:all|every|tất cả|hết)(?= |$)/u.test(said) && !REMOVES.test(all)) || (!/^(?:(?:the|a|my) )?(?:right |best |good )?(?:time|moment|day|point|problem|case|mind|worry|rush|chance|single one|lo|vội)(?= |$)/u.test(said) && said.split(' ').some((word) => word !== '' && !THAT.test(word) && !known.has(word) && !REMOVES.test(word))) }
}
/** "Not the ski trip.", "Don't delete Christmas.", to "Delete the 9 old photo folders?": a no with words of its own in it is none to the whole, and names what stays. Behind a bare "not" stands a thing, or a name as it is written:
 *  "Not bad at all." is for the judge. */
export function notThose(heard: string, of: string): boolean {
  // "Mấy tấm đám cưới thì đừng.": the no stands behind it. "Giờ thì không." puts off all of it.
  const behind = /^(?!(?:bây giờ|giờ|nay|hôm nay|tối nay|lúc này|vậy|thế) )(.+?) thì (?:đừng|không|khỏi)(?: (?:xóa|xoá|bỏ|gỡ|dọn))?(?: (?:nhé|nha|ạ|em|đi))*$/u.exec(plain(heard))?.[1]
  if (behind !== undefined) return notThose(`đừng xóa ${behind}`, of)
  const { no, said, names } = negated(heard, of)
  return no !== '' && names && (!/(?:^| )not $/u.test(no) || /(?:^| )do not $/u.test(no) || /^(?:the|those|these|my|her|his|our|their|all|every) |^(?:mine|yours|hers|his|ours|theirs)$/u.test(said) || /\b[Nn]ot\s+\p{Lu}/u.test(heard))
}
/** "Never mind.", "Don't delete anything.", "Not a chance.": a no that names nothing. */
export const isBareNot = (heard: string, of: string): boolean => { const { no, names } = negated(heard, of); return no !== '' && !names }
/** What they say to an idea beside giving it on: "on Monday" of "do it on Monday", "but only the big ones" of "give it to Docs, but only the big ones". */
export function limitToIdea(heard: string, names: string[]): string | undefined {
  const limit = limitOf(heard)
  if (limit !== undefined && !GIVES.test(plain(limit))) return limit
  const said = afterYes(heard.trim().replace(/[.!?…]+$/, '')), gives = /^(?:(?:please|just|ok|okay) )*(?:do (?:it|that|so)|go ahead(?: with it)?|(?:give|hand|pass) (?:it|that|this) to (\p{L}+)|(?:let|have) (\p{L}+) do (?:it|that))(?=$|[ ,;])[\s,;]*/iu.exec(said)
  if (!gives || (gives[1] ?? gives[2] ?? names[0]) === undefined) return undefined
  const rest = said.slice(gives[0].length), plainly = plain(rest)
  return rest && !CHATTER.test(plainly) && !/^(?:then|now|please|instead|too|right away|at once)$/u.test(plainly) ? inside(rest) : undefined
}
const GIVES = /^(?:do (?:it|that|so)|go ahead|(?:give|hand|pass) (?:it|that|this) to|(?:let|have) \S+ do (?:it|that))(?= |$)/u
/** They say yes with the very thing that was read back: "Yes, publish the guide." A part of it is no yes: "yes, the ones from May" may be the contrary. */
export function saysWhole(heard: string, before: string, who: string): boolean {
  const all = heard.trim().replace(/[.!?…]+$/, ''), then = afterYes(all), said = plain(then), whole = plain(before), name = plain(who)
  if (then === all || !isYes(all.slice(0, all.length - then.length))) return false
  const it = /^(\S+) (?:it|them|that|this|nó)$/u.exec(said)?.[1], isOne = !/[,;]| (?:and|then|but|và|rồi|nhưng) /iu.test(before.replace(who, ''))
  return whole.endsWith(` ask ${name} to ${said}`) || whole.endsWith(` ask ${name} ${said}`) || whole.endsWith(`bảo ${name} ${said} đúng không`) || (it !== undefined && isOne && whole.includes(` ask ${name} to ${it} `))
}
/** A limit as it stands behind an order: no capital, but of a name. */
export const lowered = (limit: string): string => limit.replace(/^(?:Not|All|Only|Just|Except|Keep|Leave|Skip|The|My|We|But|Everything|Giữ|Chừa|Trừ|Chỉ|Đừng|Cái|Mấy|Vợ|Anh|Em|Mình|Vẫn|Để|Nhưng)(?=\s)/u, (one) => one.toLowerCase())
/** [was], and with it what they said beside their yes, as one. */
export const withLimit = (was: string, more: string): string => { const limit = behindOrder(was, more) ?? more; return `${was.replace(/[.!…]+$/u, '')}${/^(?:and|và) /iu.test(limit) ? ' ' : ', '}${limit}` }
/** "but let Lamp keep the wedding" of "Delete them, but let Lamp keep the wedding.", where [order] is "Delete them": with the order in it once more, "Delete them, Delete them, but …" went (2027-01-01). */
export function behindOrder(order: string, said: string): string | undefined {
  const first = plain(behindAnswer(sentences(order).at(-1) ?? '')).split(' ').filter(Boolean), all = behindAnswer(said.trim()).replace(/^[\s,.;–-]+/u, ''), words = all.split(/\s+/u)
  if (!first.length || words.length <= first.length || plain(words.slice(0, first.length).join(' ')) !== first.join(' ')) return undefined
  return words.slice(first.length).join(' ').replace(/^[\s,.;–-]+/u, '').replace(/[\s.!…]+$/u, '') || undefined
}
/** [words] without the yes or the no before them. In "no more steps" and "không thêm nữa" that is no answer: without it they say the contrary. */
export const behindAnswer = (words: string): string => (isLedByAnswer(words) ? afterYes(words) : words)
/** What they say beside their yes. */
function beside(heard: string, known: string): string {
  const all = heard.trim().replace(/[.!?…]+$/, ''), rest = isYesOrNo(all) ? '' : inside(behindAnswer(all).replace(/^[\s,.;–-]+/u, ''))
  return rest && !hasAll(known, rest) ? rest : ''
}
/** [more] without what says again what is read back anyway, "run it again" and "mua đi", or says nothing: "by it". Word for word: "from May" and "now" are
 *  words that carry no meaning elsewhere (heard.ts), and limit it here. */
function unsaidIn(more: string, known: string[]): string {
  const has = new Set(known.flatMap((one) => plain(one).split(' '))), isAgain = (one: string): boolean => {
    const said = plain(one).replace(/^(?:(?:just|please|ừ|yeah) )+|(?: (?:one|please|yeah|then|đi|em|anh|nhé|nha|ạ|luôn))+$/gu, '')
    return isYes(one) || CHATTER.test(plain(one)) || /^(?:by|at|for|to) (?:it|that|this|them)$/u.test(said) || known.some((all) => hasAll(all, said)) || (IT.test(said) && said.split(' ').every((word) => IT.test(word) || has.has(word)))
  }
  const parts = more.split(/,\s+/u), left = parts.filter((one) => !isAgain(one))
  return left.length === parts.length ? more : left.join(', ')
}
/** All of what was asked, and why: "xóa hết cho gọn". It names nothing by itself. */
const OF_ALL = /^\S+ (?:(?:it|them|this|that)(?: all)?|all of (?:it|them)|hết|sạch) \S/iu
const JOINS = /^(?:and|but|then|so|và|nhưng|rồi) /iu
const IT = /(?<=^| )(?:it|them|they|these|that|this|nó|chúng|họ|cái đó|cái này)(?=[ ,]|$)/iu
/** Whether they hear all of it, and no first part alone. */
export const isHeardWhole = (text: string): boolean => text.length <= MOST_WHOLE && sayable(text, MOST_WHOLE) === sayable(text)
export const namesSaid = (names: string[], tongue: Tongue): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} ${tongue === 'vi' ? 'và' : 'and'} ${names.at(-1)}` : names[0]!)
/** A complete instruction with a boundary of its own replaces the proposed action. */
function instruction(heard: string): string | undefined {
  const [first, ...more] = sentences(heard)
  if (!first || !/^(?:just|only|chỉ) \S+/u.test(plain(first)) || !more.some(saysNot)) return undefined
  return first
}

/** "Yes, draft only" repeats the action in "Just draft the email. Don't send it." */
export function repeatsLimit(heard: string, words: string): boolean {
  const first = instruction(words)
  const tail = afterYes(heard)
  if (!first || !isYes(heard.slice(0, heard.length - tail.length)) || isQuestion(heard)) return false
  const rest = plain(tail), action = rest.replace(/^(?:only|just|chỉ) | (?:only|thôi)$/gu, '')
  const original = plain(first).replace(/^(?:just|only|chỉ) /u, '')
  // "Draft only" is all of "draft the letter for me". Of "archive the May photos and the June ones", "archive the May photos only" is less: with
  // a plain yes the June ones would go too.
  const isLess = original !== action && (action.includes(' ') || /,|(?:^| )(?:and|or|plus|then|và|với|hoặc|rồi|cùng)(?= )/iu.test(first))
  return action !== rest && action !== '' && !isLess && (original === action || original.startsWith(action + ' '))
}

/** "The front page looks too dark.", "Trang đầu tối quá.": a thing that is so. Nobody can be asked "to" that: it is told. An order that is taken for one is
 *  told too, which says the same. */
const IS_SO = /^(?:the|an?|it|he|she|we|they|there|that|this|those|these|my|our|your|his|her|their|its|some|every|all) |^(?!(?:see|check|find|ask|tell|show|say|know) )(?:(?!(?:what|which|who|whether|if|that|where|how|when) )\p{L}+(?:['’]s)? ){1,3}(?:is|are|was|were|isn['’]t|aren['’]t|has|have|had|needs?|looks?|seems?|feels?|should|would|could|will|must|(?<!the |a )can) |^\p{L}+ (?:says|said|wants|wanted|asks|asked|thinks)(?=[ ,:])|^(?:\p{L}+ )+(?:quá|lắm)$|^(?:\p{L}+ ){1,5}(?:bị|vẫn|đang|cần|nên|hơi|chưa) /iu
const isSo = (words: string, who: string): boolean => IS_SO.test(words.replace(/[.!?…]+$/u, '')) || words.toLowerCase().startsWith(`${who.toLowerCase()} `)
/** "Đăng luôn đi": what is done, and nothing of what it is done to. Read back alone it says too little for what cannot be taken back. */
const isBareAct = (words: string): boolean => { const rest = plain(words).split(' ').slice(1).join(' '); return rest === '' || CHATTER.test(rest) }
/** "Xóa đi", "trả luôn đi", "xóa chúng đi": as bare as "delete them". */
const onlyDoes = (words: string): boolean => /^\S+(?: (?:nó|chúng nó|chúng|hết|luôn|ngay|giúp|đi|nhé|nha|ạ|(?:cái|mấy cái|những cái) (?:đó|này)))+$/u.test(plain(words))
/** A time, a limit, a choice or a second act: the agent is given the option alone, and never hears it. */
const HAS_MORE = / (?:khi|lúc|sau|trước|đến|tới|nếu|trừ|chừa|ngoại trừ|chỉ|rồi|và|hay|hoặc|nhưng|mà|and|then|or|when|once|after|before|until|if|except|only|but) /u
/** The first word, however its tone is put: "xoá" and "xóa" are one. */
const doesWhat = (words: string): string => plain(words).split(' ')[0]!.normalize('NFD').replace(/[\u0300\u0301\u0303\u0309\u0323]/gu, '')
/** What a question read back may take of what is said in one breath: behind it may stand how to confirm it, with the name, and what is longer loses its end, the question itself. */
const ROOM = MOST_LETTERS - 45
/** The same question once more, before what cannot be taken back. */
export const sureSaid = (question: string, tongue: Tongue): string => (tongue === 'vi' ? `Cho chắc nhé: ${question.replace(/[.!?…]+$/u, '')}?` : `Just to be sure: ${question.replace(/[.!?…]+$/u, '')}?`)
/** What an agent told before its question that says what their answer does: from the last sentence that a word names as grave, else all of them, since nobody can say which it is; and
 *  what they speak of. Undefined: that is too long to be heard in one breath. */
function tellsOf(told: string[], room: number): string | undefined {
  const grave = told.findLastIndex((one) => lastingOf(one) !== undefined)
  const all = told.slice(grave < 0 ? 0 : startOf(told, grave), grave < 0 ? undefined : grave + 1).map((one) => one.trim()).join(' ')
  return all.length <= room ? all : undefined
}
/** "Could you shorten it?" is nothing they can do about an agent's words: they hear that [asked] is long, and how it ends. */
function endOf(asked: string, words: string, who: string, tongue: Tongue): string | undefined {
  const ends = (question: string): string => (tongue === 'vi' ? `Câu hỏi dài, đoạn cuối là: "${question}" Bảo ${who}: ${words}, đúng không?` : `The question is long, and ends: "${question}" Should I tell ${who}: ${words}?`)
  const its = sentences(asked).slice(1)
  while (its.length > 1 && ends(its.join(' ')).length > ROOM) its.shift()
  return its.length ? ends(its.join(' ')) : undefined
}
/** That a sum of money is in it. None is ever picked out of it: "2,400 dollars left on the card" was read back as the price of the rent (2027-01-01). */
const HAS_SUM = new RegExp(`[$€£₫] ?\\d|\\d ?(?:[$€£₫]|[đk](?!\\p{L}))|(?<!\\p{L})(?:usd|eur|vnd|gbp) ?\\d|\\d (?:a|per|mỗi|một) (?:day|week|month|year|ngày|tuần|tháng|năm)(?!\\p{L})|(?<!\\p{L})(?:\\d[\\d.,]*|\\p{L}+(?:teen|ty)|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|half|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mươi|mốt|tư|lăm|trăm|nghìn|ngàn|triệu|rưỡi)[ -]?(?:dollars?|euros?|pounds?|francs?|bucks|quid|usd|eur|vnd|dong|cents|đồng|đô|nghìn|ngàn|triệu|tỷ|tỉ)(?!\\p{L})`, 'iu')
const PAYS = /^(?:pay|tip|settle|buy|book|order|purchase|renew|transfer|đóng|trả(?! lời)|thanh toán|mua|đặt|cọc|chuyển|nạp|ứng|gia hạn)(?= |$)/u
/** So much stands before the question at most, in letters: 260 were 17 seconds of voice. */
const MOST_BEFORE = 140
/** One sum as it stands in a question: "120 euros" of "Send the 120 euros?". Two are none. */
function sumIn(asks: string): string | undefined {
  const all = new Set(asks.match(/[$€£₫] ?\d[\d.,]*(?<![.,])|\d[\d.,]*(?<![.,]) ?(?:(?:nghìn|ngàn|triệu|tỷ|trăm)(?!\p{L}) ?)*(?:dollars?|euros?|pounds?|bucks|usd|eur|vnd|đồng|đô|[$€£₫]|[đk])(?!\p{L})/giu) ?? [])
  return all.size === 1 ? [...all][0]!.trim() : undefined
}
/** It pays so much, and does not say to whom. */
const isBarePay = (does: string): boolean => HAS_SUM.test(does) && plain(does).replace(PAYS, '').replace(/^(?:send|wire|gửi) /u, '').split(' ').every((word) => /^(?:\d+|the|all|of|it|that|this|them|nó|hết|đi|luôn|tiền|usd|eur|vnd|dollars?|euros?|pounds?|bucks|đồng|đô|nghìn|ngàn|triệu|tỷ|trăm|k|đ|)$/u.test(word))
/** What stands before the order in the question itself: "Flower shop" of "Flower shop — pay the 120 euros?". */
const beforeAsks = (asks: string): string => /^(.*\S)(?:,|\s[—–-]|:)\s+(?=\S)/u.exec(asks.replace(ENDS_VI, ''))?.[1]?.trim() ?? ''
/** The payment that [option] of [d] is: [does] as the option has it, [all] as the question does where the sum or the receiver is in that, and [told], what the agent said of the money, all of it:
 *  of two sums the one that fits may be the wrong one. */
function paymentOf(d: Pick<Decision, 'question' | 'spoken' | 'options' | 'yes'>, option: number): { does: string; all?: string; told?: string } | undefined {
  const said = inside(bareOption(d.options[option]!)), act = actOf(d), asks = sentences(d.spoken).filter((one) => /\?\s*$/u.test(one)).at(-1)?.trim().replace(/\?+$/u, '') ?? '', does = isYesOrNo(said) ? act ?? inside(asks.replace(ENDS_VI, '')) : said
  if (option !== (d.yes ?? option) || !does || saysNot(does) || !(PAYS.test(plain(does)) || lastingOf(does) === 'pay' || (act !== undefined && (IT.test(does) || onlyDoes(does)) && doesWhat(does) === doesWhat(act) && lastingOf(act) === 'pay'))) return undefined
  const tells = sentences(d.spoken).filter((one) => !/\?\s*$/u.test(one)).map((one) => one.trim())
  // "Send the 120 euros?" with "Yes, pay it": the sum is in what they were asked, in other words than the option's (2027-01-01).
  const sum = HAS_SUM.test(does) || (act !== undefined && HAS_SUM.test(act) && isAllOf(does, act)) || !(IT.test(does) || onlyDoes(does)) ? undefined : sumIn(asks) ?? (HAS_SUM.test(tells.join(' ')) ? undefined : sumIn(d.question))
  // "Trả 120 euro", to "Trả tiệm hoa 120 euro nhé?": to whom stands in the question.
  const all = sum !== undefined ? `${plain(does).split(' ')[0]!} ${/^[$€£₫]|[đồô]/u.test(sum) ? '' : 'the '}${sum}` : act !== undefined && HAS_SUM.test(act) && (!HAS_SUM.test(does) || (content(act).length > content(does).length && isAllOf(does, act))) ? act : undefined, whole = all ?? does
  if (HAS_SUM.test(whole)) {
    const before = isBarePay(whole) ? [...tells, ...[beforeAsks(asks)].filter((one) => one !== '' && content(one).length > 0).map((one) => `${one}.`)].join(' ') : ''
    return { does, ...(all !== undefined && { all }), ...(before !== '' && before.length <= MOST_BEFORE && { told: before }) }
  }
  // With no word for the money a number is it: "Rent is 900 and due today."
  const sums = tells.filter((one) => HAS_SUM.test(one)), money = sums.length ? sums : tells.filter((one) => /\d{2}/u.test(one))
  const told = money.join(' ')
  return { does, ...(told !== '' && told.length <= MOST_BEFORE && { told }) }
}
const isAllOf = (does: string, all: string): boolean => { const had = content(all); return !HAS_MORE.test(` ${plain(all)} `) && content(does.replace(/ (?:money|sum|amount|payment|tiền|khoản(?: tiền)?)(?= |$)/giu, '')).every((word) => had.includes(word)) }
/** What another agent is given of that instead of [who], in the words that are read back: the sum is in both, and so is the thing where the option has none ("Có, trả đi", "Yes"). */
export function insteadOf(d: Pick<Decision, 'question' | 'spoken' | 'options' | 'yes'>, option: number, who: string, tongue: Tongue): string {
  const pays = paymentOf(d, option), said = inside(bareOption(d.options[option]!)), its = sentences(d.spoken), does = !isYesOrNo(said) ? said : actOf(d) ?? inside((its.at(-1) ?? '').replace(ENDS_VI, '')), order = (words: string): string => `${words.replace(/^\p{Ll}/u, (one) => one.toUpperCase())}.`
  const isAll = pays?.all !== undefined && isAllOf(pays.does, pays.all), goes = isAll ? pays!.all! : does
  // "Delete the 9 old folders?", "Delete them": what is meant stands in the question alone. Without it nobody else could be told, and the one they named never was (2027-01-01).
  // "Sửa lỗi chữ nhé?", "Sửa đi": the question begins with that very act.
  const asks = inside(its.at(-1) ?? '').replace(ENDS_VI, ''), isIts = plain(asks).split(' ')[0] === plain(does).split(' ')[0]
  // "Put a frame around the cover photo?", "Put a frame": where the question says more of that very act, it is the question that says it. Nobody else could tell which photo (2027-01-01).
  const act_ = actOf(d) ?? (isIts && !/ (?:or|hay|hoặc) /iu.test(asks) ? asks : undefined), act = !pays && act_ !== undefined && plain(act_).startsWith(`${plain(does)} `) ? act_ : undefined
  // "The branch is green. Merge it into main?": nor what "it" is, without the sentence before.
  const all = its.filter((one) => !/\?\s*$/u.test(one)).join(' ').trim(), told = pays?.told ?? (!isAll && (IT.test(act ?? does) || (act === undefined && onlyDoes(does))) && all.length <= MOST_BEFORE ? all : '')
  if (!told && !isAll && (IT.test(does) || onlyDoes(does))) return order(actOf(d) ?? (isIts ? asks : does))
  if (!told) return order(act ?? goes)
  // To the other one "I" is the person.
  return `${/(?<!\p{L})(?:I|my|mine|we|our|em|mình|tôi|tụi em)(?!\p{L})/iu.test(told) ? `${who} ${tongue === 'vi' ? 'nói' : 'says'}: ` : ''}${told} ${order(act ?? goes)}`
}
/** That order with another sum ("No, Harbor pays 60."), or with the limit they had said to it. */
export function insteadWith(words: string, more: string | undefined, tongue: Tongue): string {
  if (more === undefined) return words
  const all = sentences(words), order = all.pop()!.trim(), has = order.match(/\d[\d.,]*(?<![.,])/gu) ?? [], sum = /^(\d+)(?: (?:euros?|dollars?|đô|đồng))?$/u.exec(more)?.[1], isMuch = /^(?:\d|half|một nửa|phân nửa)/u.test(more)
  return [...all.map((one) => one.trim()), sum !== undefined && has.length === 1 ? order.replace(has[0]!, sum) : `${withLimit(order, isMuch ? (tongue === 'vi' ? `nhưng chỉ ${more} thôi` : `but only ${more}`) : more)}.`].join(' ')
}
/** All of it, as they are asked once more. A payment has its sum in that: "Bảo Mực đóng cọc, đúng không?" said nothing of the 200 euro (2027-01-01). */
export function wholeSaid(who: string, whole: Whole, tongue: Tongue): string {
  const back = allSaid(who, whole, tongue), { d, option } = whole, pays = d && option !== undefined ? paymentOf(d, option) : undefined
  if (!pays) return back
  const isVi = tongue === 'vi', { all, does, told } = pays, asks = (words: string): string => (isVi ? `Bảo ${who} ${words}, đúng không?` : `Should I ask ${who} to ${words}?`)
  const last = sentences(back).at(-1)!.trim(), before = back.slice(0, back.length - last.length).trim()
  // So much, and nothing of whom it is for, or the sum in other words of the question: both are said.
  if (told !== undefined && (all === undefined ? HAS_SUM.test(does) : isAllOf(does, all)) && !/^(?:The question is long|Câu hỏi dài)/u.test(back)) {
    // "Send the 120 euros: should I ask Lamp to pay it?" is one payment in two words.
    const [first = '', behind = ''] = last.split(/: (?=\S)/u), isOne = last === asks(does) || (isBarePay(first) && behind.toLowerCase() === asks(does).toLowerCase())
    const question = isOne ? asks(all ?? does) : last
    return before.length > MOST_BEFORE ? question : ` ${plain(before)} `.includes(` ${plain(told)} `) ? `${before} ${question}` : `${told} ${question}`
  }
  if (all && back === asks(does)) return isAllOf(does, all) ? asks(all) : `${all.replace(/^\p{Ll}/u, (one) => one.toUpperCase())}: ${back.replace(/^\p{Lu}/u, (one) => one.toLowerCase())}`
  // "The question is long, and ends: …" says less than the money and the question. What they add to their yes stays in it.
  const isEnd = /^(?:The question is long|Câu hỏi dài)/u.test(back)
  if (isEnd && !isYesOrNo(whole.heard)) return back
  if (before.length <= MOST_BEFORE && !isEnd && (all || HAS_SUM.test(back))) return back
  const question = /^(?:Should I ask|Bảo) /u.test(last) ? last : asks(does)
  return told === undefined || HAS_SUM.test(question) ? (before.length > MOST_BEFORE && !isEnd ? question : back) : `${told} ${question}`
}
/** All that would be done, and by whom, as one question. Where that names nothing grave, only what the agent told before it says what their answer does, and that stands before it:
 *  "Should I ask Docs to start?" had written to 240 people (2026-12-31). */
function allSaid(who: string, whole: Whole, tongue: Tongue): string {
  const { d, option } = whole, back = backSaid(who, whole, tongue), its = d ? sentences(d.spoken) : [], told = its.filter((one) => !/\?\s*$/u.test(one)), asks = its.filter((one) => /\?\s*$/u.test(one)).at(-1)?.trim()
  if (!d || !asks || !told.length) return back
  const heard = partOf(whole.heard, who), said = option === undefined ? '' : inside(bareOption(d.options[option]!)), more = unsaidIn(beside(heard, said), [said, asks]), words = content(said), known = content(asks), hasTold = hasAll(back, told.at(-1)!)
  // It says it already, whatever they add, or their option does in words of its own: "start, which sends the cards to all 90 guests".
  if (lastingOf(asks) !== undefined || (lastingOf(more ? backSaid(who, { ...whole, heard: 'Yes' }, tongue) : back) !== undefined && !hasTold) || words.filter((word) => !known.includes(word)).length > 2) return back
  // They only say yes to it: the question is put again, just as it was. A no, or one of two ways, has to be said.
  const isYesToIt = !namesTwoWays(asks) && more === '' && (said === '' ? !isNo(heard) : isYes(said) || (!isNo(said) && !saysNot(said) && option === (d.yes ?? option) && words.length > 0 && words.every((word) => known.includes(word))))
  if (!isYesToIt && hasTold) return back
  const tells = tellsOf(told, ROOM - (isYesToIt ? who.length + asks.length : back.length))
  if (tells === undefined) return endOf(d.spoken, said && !isYesOrNo(said) ? [said, more].filter(Boolean).join(', ') : inside(heard), who, tongue) ?? back
  return isYesToIt ? `${who}: ${inside(tells)}. ${asks}` : `${tells} ${back}`
}
/** What somebody is asked, and not what it is to do: "how many pages there are", "có mấy trang". "If it rains, close the window" and "kiểm tra xem cửa đóng chưa" are orders. */
export function asksToKnow(words: string, tongue: Tongue): boolean {
  if (tongue === 'vi') { const first = words.split(/[,.;]|\s(?:rồi|và)\s/u)[0]!; return !/^(?:kiểm tra|xem|coi|tìm|check)(?= )/iu.test(first) && (/^(?:có )?(?:mấy|bao nhiêu) /iu.test(first) || isQuestion(first)) }
  return ASKS_IT.test(words) && !(/^(?:when|if) /iu.test(words) && startsDoing(/, (?:then )?(\S.*)$/u.exec(words)?.[1] ?? '', tongue))
}
/** "Should I ask Docs to print it?", and "Should I ask Docs how many pages there are?": what it is asked has no "to" before it. "If it rains, close the window" is an order. */
function asksTo(who: string, what: string, tongue: Tongue): string {
  const isAsked = asksToKnow(what, tongue)
  return tongue === 'vi' ? `${isAsked ? 'Hỏi' : 'Bảo'} ${who} ${what}, đúng không?` : `Should I ask ${who}${isAsked ? ` ${what}` : ASKS_IT.test(what) || /^(?:after|before|once|until|while|unless|whenever|as soon as) /iu.test(what) ? `: ${what}` : ` ${toDo(what)}`}?`
}
function backSaid(who: string, { d, option, heard: all }: Whole, tongue: Tongue): string {
  const heard = partOf(all, who)
  if (d && option === undefined && instruction(heard)) {
    const order = inside(heard)
    return tongue === 'vi' ? `Bảo ${who} ${order}, đúng không?` : `Should I ask ${who} ${toDo(order)}?`
  }
  // What they want to know is asked, and nobody is asked "to" it: "When is the soup page ready?"
  if (!d && /\?\s*$/u.test(heard)) return tongue === 'vi' ? `Hỏi ${who}: ${inside(heard)}, đúng không?` : `Should I ask ${who}: ${inside(heard)}?`
  if (!d && isSo(heard, who)) {
    // Its name keeps its capital at the beginning.
    const so = heard.startsWith(`${who} `) ? `${who}${inside(heard).slice(who.length)}` : inside(heard)
    return tongue === 'vi' ? `Nói ${who}: ${so}, đúng không?` : `Should I tell ${who}: ${so}?`
  }
  const said = option === undefined || !d ? '' : inside(bareOption(d.options[option]!)), act = d && actOf(d)
  // What cannot be put as one order stands behind the question it answers: "Ask Mia", "Mia" of "who should get access?", "yes, but delete the old one first".
  const answers = (words: string): string => {
    const all = tongue === 'vi' ? `Với câu "${d!.question}", nói ${who}: ${words}, đúng không?` : `To "${d!.question}" should I tell ${who}: ${words}?`
    if (all.length <= ROOM) return all
    return endOf(d!.question, words, who, tongue) ?? all
  }
  if (d && option === undefined && !lastingOf(heard) && limitOf(heard) === undefined && afterYes(heard) === heard) return answers(inside(heard))
  // "Nói Shop: không, 60, đúng không?" is a question nobody can say yes to: what they want instead is said without that no.
  if (d?.yes !== undefined && option === undefined && saysInstead(heard, `${d.question} ${d.spoken} ${d.options.join(' ')}`, d.options[d.yes]!)) return answers(inside(heard.replace(/^\s*(?:no|nope|nah|không)(?:\s*[,.–-]\s*|\s+)(?:(?:uh|um|er|wait|sorry|ờ|ừm)[,\s]+)*(?:I said |tôi nói )?(?=\S)/iu, '')))
  // "No, not today.", "No, wait with it.": what goes with a no never stands behind the order.
  if (d && option === undefined && /^(?:no|nope|nah|không|thôi)(?!\p{L})/iu.test(heard.trim())) return answers(inside(heard))
  // An option of its own words is what is done; one that says no more than the question is that. "Delete them, pay Sam back first" does both: with the second alone read back the first had gone unheard (2027-01-01).
  const isIt = act !== undefined && (hasAll(act, said) || (onlyDoes(said) && doesWhat(said) === doesWhat(act) && !HAS_MORE.test(` ${plain(act)} `)) || (/^\S+ (?:it|them|this|that|these|nó)(?: (?:away|out|off|up|down|back|in|on|over))?$/iu.test(said) && plain(said).split(' ').every((word, at) => at === 1 || ` ${plain(act)} `.includes(` ${word} `)) && plain(said).split(' ')[0] === plain(act).split(' ')[0]))
  // It says all of the question and more: "go on with step three, which wipes the old list" is read back alone, never behind "go on with step three".
  const inSaid = new Set(content(said)), asked = content(act ?? d?.question.split(/(?<=[.!?])\s+/u).at(-1) ?? ''), isWhole = asked.length > 0 && !isIt && !isYesOrNo(said) && inSaid.size > 1 && asked.every((word) => inSaid.has(word))
  const own = (lastingOf(said) || isWhole) && !isIt ? said : undefined, unsaid = d ? unsaidIn(beside(heard, `${act ?? ''} ${said}`), [act ?? '', said]) : '', more = said && onlyPoints(unsaid, said, placeOf(unsaid, d!.options.length) === option) ? '' : unsaid, isMoreIt = more !== '' && lastingOf(more) !== undefined && !JOINS.test(more) && !isBareAct(more) && !OF_ALL.test(more) && !(act && d?.yes !== undefined && behindOrder(d.options[d.yes]!, heard) !== undefined && !plain(more).includes(plain(act)))
  if (d && !act && !own && !isMoreIt) return answers(option === undefined || (more && isYesOrNo(said)) ? inside(heard) : [said, more].filter(Boolean).join(', '))
  // The other way of two: "on Monday", of "publish it tonight, or on Monday?", and "the long title" to "Use the short title?".
  if (d && act && said && !own && !isYesOrNo(said) && !hasAll(act, said) && (hasAll(d.question, said) || (d.yes !== undefined && option !== d.yes))) return answers([said, more].filter(Boolean).join(', '))
  // "Keep the old photos?" "No."
  if (d && act && !own && isNo(said) && isYesOrNo(said)) return answers([said, more].filter(Boolean).join(', '))
  const base = own ?? (isMoreIt ? more : act ?? (said || inside(heard)))
  const extra = [own || !said || !act || isIt || isYesOrNo(said) || /^(?:do it|go ahead|làm đi)$/iu.test(said) ? '' : said, more && more !== base ? more : ''].filter(Boolean)
  const say = tongue === 'vi' ? 'và nhắn' : 'and say'
  const what = [d ? base : inside(heard), ...extra].reduce((before, one) => (/^(?:and|then|và|rồi) /iu.test(one) ? `${before} ${one}` : d && one === more && !saysWhen(one) && (isSo(one, who) || OF_ALL.test(one) || startsDoing(one, tongue) || / đi$/iu.test(one)) ? `${before}, ${say}: ${one}` : `${before}, ${one}`))
  const whole = d ? (tongue === 'vi' ? `Bảo ${who} ${what}, đúng không?` : `Should I ask ${who} ${toDo(what)}?`) : asksTo(who, what, tongue)
  // "It" is what the option has just named: "merge the two drafts into one and publish it". "Publish and drop the old tables" does not say what it publishes.
  if (isWhole && base === own && !/^\S+ (?:and|or|then|và|hay|rồi)(?= )/iu.test(base) && content(base.slice(0, IT.exec(base)?.index)).length > 1) return whole
  const isBare = (base === act && isBareAct(base)) || onlyDoes(base)
  if (!d || !(IT.test(base) || isBare || (own && act && (IT.test(act) || !act.includes(' '))))) return whole
  // "It" is what stands before the question.
  const before = sentences(d.spoken).filter((one) => !one.trim().endsWith('?')).join(' ').trim(), about = /^(?:what|how) about (.+?)\?*$/iu.exec(d.question.trim())?.[1]
  const first = whole.replace(/^\p{Lu}/u, (one) => one.toLowerCase())
  // All of a long message is not said before "start": how it ends is ([wholeSaid]).
  if (isBare && before.length + whole.length >= ROOM) return whole
  return before ? `${before} ${whole}` : own && act && !IT.test(act) ? `${act.replace(/^\p{Ll}/u, (one) => one.toUpperCase())}: ${first}` : about ? `About ${about}: ${first}` : whole
}
/** "Give that one away.", for "Give them away", says nothing beside it: "should I tell Library: give them away, give that one away?" Nor does "the second one", where it is
 *  the second [isIts]: "on Monday, the second one?" is hard to say yes to. */
const onlyPoints = (words: string, option: string, isIts: boolean): boolean => plain(words).replace(/ after all$/, '').split(' ').every((word) => POINTS.has(word) || (isIts && PLACES.has(word)) || plain(option).split(' ').includes(word))
const PLACES = new Set('the first second third last other actually thứ nhất hai ba đầu cuối'.split(' '))
/** Which of so many options a place in [words] stands for. "The other one" is the second of two, as the first is what Chief had put forward or they had before. */
function placeOf(words: string, many: number): number | undefined {
  const place = /(?:^| )(first|second|third|last|other|thứ nhất|đầu|thứ hai|thứ ba|cuối)(?= |$)/u.exec(plain(words))?.[1]
  const at = place === undefined ? -1 : ({ first: 0, 'thứ nhất': 0, đầu: 0, second: 1, 'thứ hai': 1, third: 2, 'thứ ba': 2, last: many - 1, cuối: many - 1, other: many === 2 ? 1 : -1 } as Record<string, number>)[place]!
  return at < 0 ? undefined : at
}
const POINTS = new Set('it them that this those these one ones then instead please đó này kia cái nó nhé nha đi'.split(' '))
/** [blind] cannot see what they ask, and say so: what a yes would do nobody knows, and they are told just that. [goes]: what goes to [who]; without it [back], all of it as ever, and that alone where both are
 *  too long. */
export const blindSaid = (blind: string, who: string, goes: string | undefined, back: string, tongue: Tongue): string => {
  const said = goes === undefined ? '' : inside(goes), isVi = tongue === 'vi'
  const asks = !said ? back : isYes(said) && isYesOrNo(said) ? (isVi ? 'Vẫn nói có nhé?' : 'Say yes anyway?') : isVi ? `Vẫn bảo ${who}: ${said}, đúng không?` : `Should I still tell ${who}: ${said}?`
  const all = `${blind} ${isVi ? 'không thấy rõ mình đang đồng ý với cái gì.' : "can't see what it is saying yes to."} ${asks}`
  return !said && all.length > ROOM ? back : all
}
/** What they said behind the yes, where it is something and no mere chatter. */
export const isMore = (rest: string): boolean => rest !== '' && !CHATTER.test(plain(rest)) && !isYesOrNo(rest) && !isQuestion(rest) && !stopsShort(rest)
/** They say no to it with something else than a limit, and nobody can tell what instead. */
export const insteadSaid = (who: string, tongue: Tongue): string => `${sendingSaid('not gone', who, tongue)} ${SAID.instead[tongue]}`
// A yes sends only what the question itself said: "All except the Saturday people." "Should I ask Docs to send the letter to all guests?" "Yes." had sent it
// to all of them, and "So the price page waits until the baby's up?" "Yes." had put it up (2026-12-30).
// "Sáu giờ thì dừng nhé" is all in "dừng lúc sáu giờ?", and "you can stop at six" in "should they stop at six?": these words say nothing of what is to be done.
const FRAME = new Set('yes có ừ please tell ask have to with it that a the and you can bảo hỏi nói với cho và nhờ thì nhé nha nhá'.split(' '))
/** Word for word, but for what frames it: [goes] stands in [question]. */
export function stands(goes: string, question: string, names: string[] = []): boolean {
  const has = new Set(plain(question).split(' ')), frame = new Set(names.flatMap((name) => plain(name).split(' ')))
  return hasAll(question, goes) || plain(goes).split(' ').every((word) => has.has(word) || FRAME.has(word) || frame.has(word))
}
const HOLDS_BACK = /(?:^| )(?:no|nope|nah|not|never|don t|doesn t|didn t|won t|except|only the|just the|just one|unless|until|till|once|when|if|wait|hold|leave|instead|scrap|later|sleep on|second thoughts|enough|before i|không|đừng|thôi|khỏi|chỉ|trừ|miễn|khoan|chờ|để đó|chưa)(?= |$)/u
const IS_FINE = /(?:^| )(?:why not|not a problem|no problem|no reason|no doubt|if you (?:think|like|want|say)(?: so)?|(?:i|we) (?:won t|don t|can t) (?:cry|mind|care|see why)|(?:i|we) (?:d|would) never have|không sao|không chừa|khỏi phân bì|chứ còn)(?= |$)/u
/** [last], what they said before that question was put to them, held something back that stands nowhere in it. A yes in it speaks for itself: what stands
 *  beside that is looked at where it is said. */
export function leavesOut(last: string, question: string, names: string[] = []): boolean {
  const parts = last.split(/[,.;!?…]+/).filter((one) => plain(one)), has = new Set(content(`${question} ${names.join(' ')}`))
  // "Sorry, I really do not understand" holds nothing back: they were told, and their yes comes after that.
  if (parts.some((one) => LOST.test(plain(one))) || isQuestion(last)) return false
  if (parts.some((one) => isYes(one) || takesIt(one))) {
    // "Yes, but let it finish first.": the limit is what has to stand in it.
    const limit = limitOf(last)
    if (isWrongOne(last)) return true
    return limit !== undefined && LEADS_LIMIT.test(plain(limit)) && !hasAll(question, limit) && content(limit).some((word) => !has.has(word) && !MARKS.has(word))
  }
  // "Đừng kèm ảnh" stands in "mà không kèm ảnh": both say not to, whichever word does.
  const asks = plain(question).replace(/ (?:đúng|phải|được) không$/u, ''), isNotToo = SAYS_NOT.test(asks), counts = (word: string): boolean => !MARKS.has(word) && !(isNotToo && SAYS_NOT.test(word))
  const all = content(last).filter(counts)
  if (all.length && all.every((word) => has.has(word))) return false
  return parts.some((one) => {
    const its = content(one).filter(counts)
    return HOLDS_BACK.test(plain(one)) && !IS_FINE.test(plain(one)) && (its.length ? its.some((word) => !has.has(word)) : !HOLDS_BACK.test(asks) && !CALLS_OFF.test(asks))
  })
}
/** A limit of theirs stood in [question], which they said yes to, and not in what [goes]: "Up with it, but hide the discount line." "So up it goes, with the
 *  discount line hidden?" "Yes." had sent "Yes, put it up" (2026-12-30). [known]: what was asked before they had said it. */
export function forgets(last: string, question: string, goes: string, known: string): boolean {
  if (limitOf(last) === undefined && !holdsLimit(last) && !last.split(/[,.;!?…]+/).some((one) => HOLDS_BACK.test(plain(one)) && !IS_FINE.test(plain(one)))) return false
  const asked = new Set(content(question)), has = new Set(content(`${goes} ${known}`))
  return content(last).some((word) => asked.has(word) && !has.has(word) && !MARKS.has(word))
}
const AGREES = /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|ừ|ừa|dạ|vâng|được|có)[\s,.!–-]+)*(?:(?:(?:(?:that['’]?s|that is) )?(?:right|correct|exactly|perfect|good|great|fine)|đúng(?: rồi| vậy)?|phải rồi|chuẩn(?: rồi)?|chính xác)\s*[,.!;–-]+\s*)+(?=\S)/iu
/** "Right, send it to thirteen.", "Đúng rồi, gửi cho mười ba khách", to what was read back: the yes said as a yes, for it stood in the order (2026-12-30).
 *  Undefined where nothing of an order comes behind it: "Right, thanks.", or it only points there: "right, just those two". */
export function yesFirst(heard: string, was: string, tongue: Tongue): string | undefined {
  const rest = heard.replace(AGREES, ''), words = `${tongue === 'vi' ? 'Ừ' : 'Yes'}, ${rest}`, said = plain(rest).replace(/^(?:(?:and|but|please|just|only|và|nhưng|chỉ) )+/u, ''), first = said.split(' ')[0]!
  const isOfIt = first === plain(was).split(' ')[0] || ORDERS.test(said) || ACTS_VI.test(said) || saysWhen(rest) || otherThing(was, rest, tongue) !== undefined || /^(?:\d+|to|for|at|on|by|in|before|after|until|except|without|not|cho|lúc|vào|trừ|đừng|để|đổi)(?= )/u.test(said)
  return rest === heard || isQuestion(heard) || !isOfIt || isNo(rest) || /^let s /u.test(said) || limitOf(words) === undefined ? undefined : words
}
const MORE_THAN_YES = /^(\s*(?:yes|yeah|yep|yup|sure|ok|okay)[\s,.!–—-]+)((?:please )?(?:send it|go ahead|do it|do that)[\s,.;!–—-]+)?((?:(?:and|then|also) )+((?:ask|tell) (?:it|them|him|her)|add|include) ([^,;]+?)[\s.!]*)$/iu
/** Of "how long it takes" and "How long does it take?" the words that say what is asked. */
const saying = (words: string): string[] => plain(words).split(' ').filter((word) => !/^(?:do|does|did|is|are|a|an|the|it|them|to|that|if|whether|too|also)$/u.test(word))
/** "Yes, send it — and ask them how long it takes.", to what was read back: a plain yes where that is in there already, for it had been read back
 *  for ever, with more in it each time. Where it is not, only the "send it" goes: it had stood in the order. Undefined: neither, and it is left as said. */
export function yesWithMore(heard: string, was: string): string | undefined {
  const [, yes, sends, more, , what] = MORE_THAN_YES.exec(heard) ?? []
  if (!yes || !more || !what) return undefined
  const has = plain(was).split(' '), all = saying(what)
  if (all.length > 0 && all.every((word) => has.some((one) => one === word || `${one}s` === word || `${word}s` === one))) return 'Yes.'
  return sends ? `${yes}${more}` : undefined
}
const SENDS_IT = /^(?:(?:yes|yeah|yep|yup|sure|ok|okay|right)[\s,.!–—-]+)*(?:please )?(?:go ahead(?: and|,)? )?(?:send|pass) (?:it|that|this)(?: on| off| over)?(?: now| then)?(?:,? please)?[\s.!]*$|^(?:(?:ừ|ừa|ok|oke|okay|được|có|rồi)[\s,.!–—-]+)*gửi(?: (?:nó|cái đó|luôn))*(?: (?:đi|nha|nhé|luôn))+[\s.!]*$/iu
/** "Yes, send it.", "Send it.", to what was read back: a yes, and "send it" is no more of the order. It was read back once more as that (2026-12-31). */
export const sendsIt = (heard: string): boolean => SENDS_IT.test(heard.trim())
/** "Yes, three tins, not four.", to "should I ask Painter to order three tins, not four?": it says no more than what goes, and is a plain yes. It was asked
 *  back in the same words, three times in a row (2026-12-31). [goes]: only what would go, never the question it is the answer to, as that names the other
 *  choice too. Each part of theirs stands in it in one piece: "three lists" is not in "two lists at three". What stands behind "not" or "except" is the other
 *  way round. Where more than one thing goes, or one in place of another, a part of it may be all that they want. */
export function yesInItsWords(heard: string, goes: string, whom: readonly string[]): boolean {
  const rest = afterYes(heard), names = new Set(whom.flatMap((name) => plain(name).split(' ')))
  if (rest === heard || isNo(heard) || isQuestion(heard) || !isYes(heard.split(/[\s,.!]/u)[0]!)) return false
  // "Yes, keep the map.", to "…, but keep the map?": the limit that stands there, once more.
  const bare = (words: string): string => plain(words).replace(/^(?:(?:but|and|nhưng|và|mà) )+/u, '').replace(/(?: (?:please|though|nhé|nha|ạ))+$/u, '')
  if (goes.split(/[,;]\s+|\s(?=(?:but|nhưng)\s)/u).slice(1).some((one) => bare(one) !== '' && bare(one) === bare(rest))) return true
  // "Not the ones from May": all of that, to the end of it, is what does not go.
  const pieces = (text: string): Array<{ isNot: boolean; words: string[] }> => text.split(/[,;.!?…]+(?=\s|$)/u).flatMap((part) => {
    const all = plain(part).split(' ').filter(Boolean), at = all.findIndex((word) => LEAVES_OUT.test(word)), kept = (words: string[]): string[] => words.filter((word) => !LEAVES_OUT.test(word) && !SMALL_WORDS.test(word) && !names.has(word))
    return [{ isNot: false, words: kept(at < 0 ? all : all.slice(0, at)) }, { isNot: true, words: at < 0 ? [] : kept(all.slice(at)) }].filter(({ words }) => words.length > 0)
  })
  const its = pieces(goes), said = pieces(rest), counts = its.filter((one) => !one.isNot).flatMap(({ words }) => words.filter(isCount))
  if (!said.some((one) => !one.isNot)) return false
  if (!said.every(({ isNot, words }) => (counts.length < 2 || !words.every(isCount)) && its.some((one) => one.isNot === isNot && ` ${one.words.join(' ')} `.includes(` ${words.join(' ')} `)))) return false
  return !IN_PARTS.test(plain(goes)) || content(goes).every((word) => names.has(word) || content(rest).includes(word))
}
/** What the yes to what was read back would send, word for word. */
export const goesOf = (turn: { second?: ReadBack; stands: { offer?: { words: string }; crowd?: { message: string } }; put?: { option?: number }; asked?: Decision }): string | undefined =>
  turn.second && (turn.stands.offer?.words ?? turn.stands.crowd?.message ?? (turn.put?.option === undefined ? undefined : turn.asked?.options[turn.put.option]))
/** It in short, right behind the whole question. */
export const goesSaid = (goes: string, tongue: Tongue): string => `${bareOption(goes).replace(/[\s.!?…]+$/u, '')}, ${tongue === 'vi' ? 'đúng không' : 'yes'}?`
const isCount = (word: string): boolean => figures(word).some(({ is }) => is !== undefined)
const IN_PARTS = /(?:^| )(?:and|both|also|then|from|instead|rather|than|before|after|until|unless|if|or|và|rồi|cả|từ|thay|trước|sau|nếu|hoặc|hay)(?= |$)/u
const LEAVES_OUT = /^(?:not|never|no|without|except|but|don|doesn|isn|không|chưa|đừng|trừ|nhưng|ngoài)$/u
const SMALL_WORDS = /^(?:a|an|the|it|them|him|her|that|this|to|of|for|on|at|in|please|tell|ask|send|just|cái|cho|nó|nhé|nha|đi|bảo|nhắn|gửi)$/u
/** Another act in place of the one that was read back: "Yes, actually only archive them." to "delete the old drafts". The two together would be done one after
 *  the other, and which of them they want is theirs to say (2026-12-30). */
export function otherAct(heard: string, question: string): boolean {
  const all = plain(afterYes(heard)), said = all.replace(OPENS_ANEW, ''), isLed = said !== all, asked = plain(question).split(' ')
  const is = (act: string): boolean => !asked.includes(act.split(' ')[0]!) && !ACTS.some((alike) => alike.test(act) && asked.some((word) => alike.test(word)))
  const [, only, act = '', instead] = /^(only |just )?(\p{L}+) (?:it|them|that|those|these)( instead)?$/u.exec(said) ?? []
  if (act !== '') return (isLed || only !== undefined || instead !== undefined) && !/^(?:do|let|keep|leave|have|get)$/u.test(act) && is(act)
  const acts = /^chỉ (.+?)(?: (?:nó|chúng))?(?: ra)?(?: thôi)?$/u.exec(said)?.[1]
  return acts !== undefined && ACTS_VI.test(acts) && is(acts)
}
const OPENS_ANEW = /^(?:(?:no|nope|wait|hold on|hang on|actually|oh|uh|um|hm+|sorry|well|à|ơ|khoan|không|mà|thôi|nhầm)(?= |$) ?)+/u
const ACTS_VI = /^(?:lưu trữ|lưu|cất|ẩn|in|gửi|đăng|xoá|xóa|bỏ|sửa|đổi|chép|sao lưu|đọc|xem)(?= |$)/u
/** These say the same: "just send it", to "email the newsletter". */
const ACTS = [/^(?:send|email|mail|post|share|publish|put|release|ship|launch|gửi|đăng|chuyển)(?= |$)/u, /^(?:delete|remove|clear|wipe|erase|drop|clean|xoá|xóa|bỏ|dọn)(?= |$)/u]
/** "Good idea, wrong one though": it is for somebody else, and nobody can tell for whom. */
export const isWrongOne = (words: string): boolean => /(?:^| )(?:(?:the )?wrong (?:one|agent|person)|not the right (?:one|agent|person)|nhầm người|sai người)(?= |$)/u.test(plain(words))
/** A limit stands somewhere in [words]. */
export const holdsLimit = (words: string): boolean => /(?:^| )(?:but|only|except|unless|until|nhưng|chỉ|trừ|miễn)(?= )/u.test(plain(words))
const SAYS_NOT = /(?:^| )(?:not|no|never|without|don|doesn|don t|doesn t|không|đừng|khỏi)(?= |$)/u
/** "Shall I tell Docs to cancel it and keep it in drafts?" is what their "No." was for. */
const CALLS_OFF = /(?:^| )(?:cancel|call (?:it )?off|stop|keep|drop|hủy|huỷ|giữ|dừng|bỏ)(?= |$)/u
const LEADS_LIMIT = /^(?:but|only|except|unless|until|nhưng|chỉ|trừ|miễn)(?= )/u
/** What is not to be, behind a yes: "no videos", "not the big ones", "không kèm video". */
const LEADS_NOT = /^(?:(?:just|only|but|and|with|definitely|really|please|i said|i mean|go ahead|do it|mà|nhưng|thì|là) )*(?:without|except|no(?! one )|not(?! (?:needed|used|wanted) )|none|nothing|never|don t|do not|không(?! (?:ai|còn) )|đừng|chưa|chẳng(?! ai )|khỏi)(?= )/u
/** What is to stay: "the videos stay", "keep the May ones", "ảnh tháng Năm thì để lại". */
const STAYS = /(?:^| )(?:stays?(?: out(?: of it)?)?|remains?|để lại|giữ lại|ở lại)$|^(?:but |nhưng |mà )?(?:(?:keep|leave|spare) (?!(?:me|us|up|on|in|going|an eye|at it)(?: |$)|(?:it|that|this|them|all) (?:to|with|up)(?: |$))|(?:giữ|chừa|để lại|để dành) (?!nguyên$))\S/u
/** And somebody wants it kept: "my wife wants to keep the soups", "anh muốn giữ món bánh", "let Lamp keep the wedding". "We don't need to keep them" is a reason. */
const WANTS_KEPT = /(?:^| )(?:(?:wants?|needs?|like|ought|have|has|prefers?) to|must|should|(?:let|have|ask|tell) \S+(?: to)?|muốn|cần|phải|nên|(?:để|cho|nhờ|bảo|nói) \S+) (?:(?:keep|leave|spare) (?!(?:me|us|up|on|in|going|an eye|at it|it|that|this|them|all|these|those|now|soon|early|by|for|today|tomorrow|tonight)(?: |$))|(?:giữ|chừa|để lại|để dành) (?!(?:nó|chúng)(?: |$)|(?:nguyên|hết|lại)$))\S/u
/** And somebody needs it: of what is taken away that is a limit, "they need the space" a reason. */
const NEEDS = /(?:^| )(?:needs?|wants?|uses?|cần|dùng|xài) (?!(?:(?:it|them|that|this|these|those|nó|chúng)(?: |$)|(?:to|more|the|some|thêm) ?(?:space|room|chỗ)|space|room|chỗ|to ))\S/u, NO_NEED = /(?:^| )(?:don t|do not|doesn t|does not|not|nobody|no one|never|không|chẳng|chả|hết)(?= )/u
export const REMOVES = /(?:^| )(?:delete|remove|erase|clear|drop|throw|wipe|trash|clean|xóa|xoá|gỡ|bỏ|dọn)(?= |$)/u
/** Behind a yes to what was read back in [question], what is to be left out of it. */
export const saysWhatStays = (words: string, question: string): boolean => (limitOf(words) ?? words).split(/[,.;!?…]+/u).some((one) => { const said = plain(one); return STAYS.test(said) || (WANTS_KEPT.test(said) && !NO_NEED.test(said)) || (REMOVES.test(plain(question)) && ((NEEDS.test(said) && !NO_NEED.test(said) && needsIts(said, question)) || isToHave(said, question) || (HAS_USE.test(said) && !NO_NEED.test(said) && !/ (?:gone|away|deleted|out)$/u.test(said)))) })
/** "The girl still needs the beach folder", "Nora wants a copy first", "Ben needs Christmas": of what is there, as far as anybody can tell, and it is read back. Only what is plainly of their own day is not: "The dog needs a walk", "We need milk". */
const needsIts = (said: string, question: string): boolean => {
  const at = NEEDS.exec(said)!, all = said.slice(at.index).trim().split(' ').slice(1).join(' ')
  return OF_THINGS.test(all) || shares(all, question) || !OWN_DAY.test(all)
}
/** "I need a coffee.", "The dog needs a walk.": of their own day for sure, and nobody has to be asked about it. */
export const isOfDay = (words: string, question: string): boolean => words.split(/[.;!?…]+/u).filter((one) => one.trim() !== '').every((one) => { const said = plain(one); return NEEDS.test(said) && !needsIts(said, question) })
/** What one eats, drinks or does, and what they carry. A closed list: by any other word it may be what is there, and a silly word too many is heard in the read-back, where a part that is missing is not. */
const OWN_DAY = new RegExp(String.raw`^(?:(?:(?:an?|some|more|another|one more) )?(?:(?:hot|cold|warm|little|quick|short|glass of|cup of|bit of|bottle of) )*(?:walk|nap|rest|sleep|break|bath|shower|ride|lift|hug|haircut|doctor|dentist|vet|hand|help|time|minute|moment|second|air|milk|coffee|tea|water|juice|beer|wine|bread|food|sugar|ice cream|snack|breakfast|lunch|dinner|supper|pizza|money|gas|petrol|(?:new )?(?:shoes|clothes)|operation|surgery)|(?:my|his|her|their) (?:glasses|keys|pills|medicine|phone|coat|jacket|shoes|breakfast|lunch|dinner))(?: (?:now|too|today|tonight|soon|again|(?:and|for|before|after) .+|at (?:noon|home|work|night|\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)))?$|^(?:phải )?(?:đi (?:dạo|chợ|ngủ|tắm|vệ sinh|làm|học|về|khám|nha sĩ|bác sĩ)|uống|ăn|ngủ|nghỉ|tắm|mổ|đổ xăng|tiền|xăng|(?:giày|quần áo)(?: mới)?$|(?:(?:một|ít|chút) )*(?:sữa|cà phê|trà|cơm|thuốc|ly|cốc|chai|phút|lát))(?= |$)`, 'u')
/** "I need to print a few first", "Anna wants to see them first", "we need them for the calendar", "mẹ muốn in ảnh cưới": something is still to be done with it. */
const HAS_USE = /(?:^| )(?:(?:needs?|wants?) to (?:print|copy|save|scan|show|see|look at|look through|go through|check|sort|use|pick|choose|send|share|finish)|(?:cần|muốn) (?:in|chép|lưu|gửi|xem|chọn|lọc|dùng|chia sẻ)) \S|(?:^| )(?:needs?|wants?|uses?) (?:it|them|these|those|this|that) (?:for|first|before|until|till|when|in|on|at|tomorrow|tonight|today|again|later)(?= |$)/u
/** "Docs should have a copy first", "she must not lose the boat folder". */
const isToHave = (said: string, question: string): boolean => { const all = /(?:^| )(?:must|should|ought to|let \S+|phải|nên|để \S+) (?:not |never |không |đừng )?(?:have|see|get|lose|có|xem|mất) (\S.*)$/u.exec(said)?.[1]; return all !== undefined && (OF_THINGS.test(all) || shares(all, question)) }
/** What is taken away is most often one of these, by whatever word it was asked. */
const OF_THINGS = /(?:^| )(?:cop(?:y|ies)|backups?|originals?|pictures?|photos?|pics?|images?|shots?|albums?|folders?|files?|drafts?|notes?|versions?|pages?|videos?|first|them|january|february|march|april|may|june|july|august|september|october|november|december|ảnh|hình|album|bản|tháng|thư mục|video|trong đó)(?= |$)/u
/** Words that keep something, and name nothing that is kept. */
const KEEPING = 'yes no oh well actually just then please now rather still i we my it them that those these all want wants like need needs have has should must keep leave spare stay stays remain ừ không thôi cứ đi nhé nha anh em mình nó chúng hết lại muốn cần phải nên vẫn giữ chừa để'
/** And what stays is a part of it, or something that [of], all that they were asked, has no word for: "I want to keep the soups.", to "Delete the old dishes, or keep them?", is none of the two. */
export const keepsPart = (words: string, of: string): boolean => words.split(/[,.;!?…]+/u).some((one) => saysWhatStays(one, of) && !within(one, `${of} ${KEEPING}`))
/** A sentence for the room, or a reason: "leave the door open", "Nora needs a minute". */
const OF_ROOM = /^(?:please )?(?:leave|keep) .* (?:open|shut|closed|on|off|down|running)(?: please)?$|^(?:để|giữ) .* (?:mở|bật|tắt|đóng)(?: nhé| nha)?$|(?:^| )(?:needs?|wants?|cần) (?:(?:a|one|another|some|more|a few) )*(?:minutes?|moments?|seconds?|hours?|breaks?|time|help|hand|nap|phút|lúc|chút)(?= |$)(?!.* (?:them|these|those|nó|chúng)(?= |$))/u
/** All of it stays, by "it" and "them" and whatever stands behind: "leave them where they are", "giữ lại để sau". */
const KEEPS_IT = /(?:^| )(?:keep|leave|spare) (?:it|them|(?:this|that|these|those|all|everything)(?= (?:alone|as|where|there|here|in|on|for|until|till|a|to|of|please|now|then|too)(?: |$)|$))(?= |$)|(?:^| )(?:giữ|để|chừa)(?: lại| nguyên)* (?:nó|chúng|hết|tất cả|toàn bộ)(?= |$)|^(?:(?:cứ|thôi|không|ừ|anh|em|mình|hãy|muốn|cần|phải|nên|vẫn|nó|chúng|tất cả|hết) )*(?:giữ lại|để lại|giữ nguyên|để nguyên)(?: (?:để|đến|tới|trong|ở|cho|đã|đó|đấy|đi|nhé|nha|thôi|như)(?: |$)|$)|^(?:they|these|those|it|that|all|everything) (?:\S+ ){0,3}(?:stays?|remains?)(?= |$)/u
/** Behind a yes only these do: "yes, keep it simple" and "yes, leave it to Shop" are yeses. */
const LEFT_ALONE = /(?:^| )(?:keep|leave) (?:it|them|those|these|that|this|all of (?:it|them)|everything) (?:alone|where (?:it|they)|as (?:it|they)|for (?:now|later)|(?:a (?:while|bit|little) )?longer|until|till)(?= |$)|(?:^| )(?:cứ )?(?:giữ nguyên|để nguyên|để đó|để yên)(?= |$)/u
/** "The May ones": no word that means something elsewhere, and a name here. */
const namesOnes = (said: string, of: string): boolean => { const one = /(?:^| )(?:the|those|these|my|our) (\S+) ones?(?= |$)/u.exec(said)?.[1]; return one !== undefined && !A_NUMBER.test(one) && !ALL_OF_IT.test(one) && !` ${plain(of)} `.includes(` ${one} `) }
/** What [words] keep of what [of] takes away: a part that they name, all of it, or nobody can tell which of the two. Undefined where they keep nothing. */
export function staysOf(words: string, of: string): 'part' | 'all' | 'unsure' | undefined {
  if (isLedByAnswer(words) && !isNo(words)) {
    if (!REMOVES.test(plain(of))) return undefined
    // "Yes, but Lamp should keep the Christmas ones.": the yes in front takes nothing from what is to stay.
    const limit = limitOf(words)
    return LEFT_ALONE.test(plain(words)) ? 'all' : limit !== undefined && limit !== words && !isLedByAnswer(limit) && staysOf(limit, of) === 'part' ? 'part' : undefined
  }
  const count = (text: string): number[] => figures(text).flatMap(({ is }) => (is === undefined ? [] : [is])), nums = new Set(count(of))
  const kinds = new Set(words.split(/[,.;!?…]+/u).flatMap((all): Array<'part' | 'all' | 'unsure'> => {
    const one = all.trim().replace(/^(?:(?:just|please|oh|well|actually|no|then)\s+)+/iu, ''), said = plain(one)
    if (OF_ROOM.test(said)) return []
    if (KEEPS_IT.test(said) && !NO_NEED.test(said)) return ['all']
    if (!saysWhatStays(one, of)) return []
    if (namesOnes(said, of)) return ['part']
    const isNamed = !within(said.split(' ').filter((word) => !ALL_OF_IT.test(word) && !A_NUMBER.test(word) && !/^(?:cái|con|tấm|bản|món|ones?|last|first|whole|entire|cuối|đầu)$/u.test(word)).join(' '), `${of} ${KEEPING}`)
    const isAll = ALL_OF_IT.test(said) || count(said).some((n) => nums.has(n))
    return [isAll ? (isNamed ? 'unsure' : 'all') : keepsPart(one, of) || /(?:^| )(?:last|first|cuối|đầu)(?= |$)/u.test(said) ? 'part' : 'all']
  }))
  // "Publish them, or keep them private?": to keep is no contrary of that, and may be one of its own answers.
  return !REMOVES.test(plain(of)) ? (kinds.has('part') ? 'part' : undefined) : kinds.size > 1 ? 'unsure' : [...kinds][0]
}
/** A part of what the question takes away is to stay: that answers it, whatever else is read into it. Only the words that say so count: "Sure, delete it. Actually, keep it." keeps all. */
export const sparesPart = (words: string, of: string): boolean => REMOVES.test(plain(of)) && !isQuestion(words) && (limitOf(words) ?? words).split(/[,.;!?…]+/u).some((one) => { const said = plain(one); return (STAYS.test(said) || (WANTS_KEPT.test(said) && !NO_NEED.test(said))) && keepsPart(one, of) })
/** They said a yes, and a limit beside it that no option says: it has to stand in what they are asked back. "They only take up space" is none. */
const someOf = (all: string, leads: RegExp): boolean => all.split(/[,.;!?…]+|\s(?=(?:but|nhưng)\s)/iu).some((one) => leads.test(plain(one)))
export const limitsNot = (words: string): boolean => someOf(limitOf(words) ?? '', LEADS_NOT)
export const limitsIt = (words: string): boolean => limitOf(words) !== undefined && (someOf(words, LEADS_LIMIT) || limitsNot(words))
const LOST = /(?:^| )(?:(?:do not|don t|didn t|did not|can t|cannot) (?:really |quite )?(?:understand|get it|get that|follow|hear)|not sure i (?:understand|follow)|không hiểu|chưa hiểu|không nghe)(?: |$)/u
const MARKS = new Set(content('never instead scrap except only wait hold leave later enough yet give tell cancel meant changed everyone everybody all them trừ chỉ khoan bảo nhắn tất cả nhưng'))
export const takesIt = (words: string): boolean => /^(?:(?:yes|yeah|ok|okay|ừ|please|just) )*(?:do it|go ahead|go on|làm đi|ừa)$/u.test(plain(words))
export const keyOf = (agents: string[], words: string, decision?: string): string => `${decision ?? ''}|${[...agents].sort().join()}|${plain(words)}`
