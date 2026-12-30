/**
 * An idea of Chief's own, once it is open (ideas.ts thinks them up, and opens them as a decision with an `order`): nobody asked for it, and nobody
 * waits. What a yes sends and to whom, what is a no to it, how Chief brings it, and what they say to have one.
 */
import type { ChiefAgent, Decision } from '../types.js'
import { isNo, isYes, isYesOrNo, plain, saysWhen, type Tongue, tongueOf } from './heard.js'
import { bareWords } from './lead.js'
import { inWords } from './picking.js'
import { mentioned, NAMED } from './names.js'
import { holdsBack, led } from './words.js'

/** What thinks them up. */
export interface Ideas {
  /** The next that was checked, opened now; undefined where there is none. */
  next(): Promise<Decision | undefined>
}

const whole = (some: string[], isYes = false): RegExp => new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', ...(isYes ? ['yes' as const] : [])])}(?:${some.join('|')})(?: (?:chief|then|now|today|please|thanks|thank you|really|nhé|nha|ạ|em|đi|vậy|hả|không))*$`, 'u')

/** They ask for one: "any ideas?", "what should we do next?". */
const ASKS_FOR = whole([
  '(?:(?:do you |have you )?(?:have|got) |are there |is there )?(?:any|some|an|a new|another|more|new)(?: (?:good|new|other|fresh|more))* (?:ideas?|suggestions?)(?: (?:for (?:me|us|today|the team)|of yours|left|yet))*', '(?:give|tell|show) (?:me|us) (?:an|some|another|your|a new)(?: (?:new|good|other))* (?:ideas?|suggestions?)(?: for (?:me|us|today|the team))?',
  '(?:so )?what (?:would|do|can) you (?:suggest|propose|recommend)(?: (?:we do|i do|next|now|for (?:me|us|today|the team)))*', '(?:so )?what (?:should|could|can|shall) (?:we|i|they|the team) (?:do|work on|build|start|begin|try|take up)(?: (?:next|now|today|with|then))*', '(?:so )?what(?: s| is) your (?:idea|suggestion|plan)', 'what (?:else )?(?:is|s) worth doing(?: next| now)?', 'surprise me',
  '(?:em |chief )?(?:có |còn )?(?:ý (?:tưởng |kiến )?(?:gì|nào)|đề xuất (?:gì|nào)|gợi ý (?:gì|nào))(?: (?:hay|mới|khác|hay ho|thêm|nữa|cho (?:anh|chị|tôi|mình|team)))*', '(?:em |chief )?(?:có |còn )?ý (?:tưởng )?(?:mới|hay|khác)(?: (?:gì|nào))?', '(?:em |chief )?(?:thấy |nghĩ )?(?:mình|anh|chị|tôi|team|tụi mình|cả đội) (?:nên |có thể )?làm gì(?: (?:tiếp|tiếp theo|bây giờ|hôm nay|nữa))*', '(?:giờ |tiếp theo )?(?:nên )?làm gì (?:tiếp|tiếp theo|bây giờ)', '(?:em |chief )?(?:đề xuất|gợi ý) (?:gì )?(?:đi|xem|cho (?:anh|chị|tôi|mình)(?: đi)?)',
])
export const asksForIdea = (words: string): boolean => ASKS_FOR.test(plain(words))

/** They want none of it, in other words than a no: it is there already, somebody has it, it is not worth it. */
const DECLINES = whole([
  '(?:no )?(?:that(?: s| is)|it(?: s| is)) (?:not (?:needed|necessary|worth it|a good idea|important|for us|a problem)|a bad idea|too (?:much|expensive|early|late|risky|complicated)|a waste(?: of time)?|(?:done|fixed|solved|settled)(?: already)?|already (?:done|fixed|solved|there|in hand))', '(?:no )?(?:we|i|they)(?: have| ve)? (?:already )?(?:have|got|did|done|fixed|solved|tried)(?: (?:that|it|this|one|something like (?:that|it)))(?: already)?', '(?:no )?(?:somebody|someone|\\p{L}+)(?: s| is) (?:already )?(?:on it|doing (?:that|it)|working on (?:that|it))(?: already)?',
  '(?:no )?not (?:interested|needed|necessary|worth it|a good idea|for us|important)', '(?:no )?(?:bad idea|no need|never ?mind|forget (?:it|that|about it)|drop (?:it|that)|skip (?:it|that)|leave (?:it|that)(?: be| alone| as it is)?|pass|i d rather not|rather not|let it be|don t bother)', '(?:no )?i (?:don t|do not) (?:want|need|like) (?:it|that|this)', '(?:no )?(?:we|i) (?:don t|do not) need (?:it|that|this)',
  '(?:cái đó|cái này|việc đó|việc này|vụ đó|vụ này) (?:có rồi|làm rồi|xong rồi|không cần|khỏi|không quan trọng)', '(?:có|làm|xong|sửa) rồi', '(?:có |đang có )?(?:người|ai đó|\\p{L}+) (?:đang )?làm (?:rồi|cái đó rồi)', '(?:không|chưa) (?:cần|đáng|quan trọng|hay lắm|thích|ổn)(?: (?:đâu|lắm|thiết))*', 'thôi(?: (?:khỏi|bỏ|không cần|bỏ qua))?', 'khỏi(?: cần)?', 'bỏ (?:đi|qua)', 'kệ(?: đi| nó)?', 'để (?:đó|nguyên)', 'quên đi', 'dở',
])
const declines = (words: string): boolean => DECLINES.test(plain(words))
/** They want it, in other words than a yes. */
const TAKES_IT = whole(['(?:let s |lets )?(?:give it a (?:try|go|shot)|try (?:it|that)(?: out)?|make it (?:so|happen)|get (?:it|that|them) (?:done|going|started)|get (?:on|to) it)', '(?:that s |it s |is )?worth (?:a try|it|doing)', 'why not', '(?:thử|làm thử|triển|triển khai|chạy|quất|chơi|tiến hành|bắt đầu)(?: (?:đi|xem|luôn|thử|nhé))*', '(?:cho|để) (?:nó )?(?:làm|chạy)(?: (?:đi|luôn|thử))*'], true)
const takesIt = (words: string): boolean => TAKES_IT.test(plain(words))

/** Whom they give it to: "give it to Docs instead", "let Docs do it", "giao cho Docs". Undefined where they name nobody, or more than one, or say more in that
 *  breath: "tell Docs to do what we discussed" is an order of its own. [isAll]: that is all they say. */
export function givesTo(words: string, agents: ChiefAgent[]): { agent: string; isAll: boolean } | undefined {
  const named = mentioned(agents, words).filter(({ score }) => score >= NAMED), ids = [...new Set(named.map(({ agent }) => agent.id))]
  if (ids.length !== 1) return undefined
  const it = '(?:it|that|this|that one|this one)', cai = '(?:nó|cái đó|cái này|việc đó|việc này|vụ đó|vụ này)', head = led(['sounds', 'joins', 'calls', 'okays', 'yes', 'no', 'kind'], 'i d|i would|rather|better|maybe')
  const ways = new RegExp(`^${head}(?:${[
    `(?:give|hand|pass|assign|send|move) (?:${it} )?(?:over )?to (?:the )?x`, `(?:let|have|make|get|ask|tell) (?:the )?x (?:to )?(?:do|take|handle|look at|look into|fix|get on)(?: care of)? ${it}`, `(?:let|have) (?:the )?x`, `(?:the )?x (?:can|could|should|shall|will|would|is to) (?:do|take|handle|look at|look into|fix)(?: care of)? ${it}`, `(?:with |to |by |ask |take |use )?(?:the )?x instead`, `(?:the )?x (?:is|s|would be) (?:better|the better one|the right one)(?: (?:for|at) ${it})?`,
    `(?:giao|đưa|chuyển|gửi)(?: ${cai})? (?:cho|qua|sang) x`, `(?:để|cho|nhờ|bảo|kêu|nói) x (?:làm|lo|xử lý)(?: ${cai})?`, `x (?:làm|lo|xử lý)(?: ${cai})?`, `x (?:thì hơn|hợp hơn|tốt hơn)`,
  ].join('|')})(?: (?:instead|please|then|better|thay|đi|nhé|nha|luôn|giúp|vậy|em|ạ|thì hơn|cũng được|được|hợp hơn))*$`, 'u')
  const all = words.split(/[,.;!?…]+\s*/u).map((one) => plain(one).replace(named[0]!.heard, 'x')).filter(Boolean), at = all.findIndex((one) => ways.test(one))
  return at < 0 ? undefined : { agent: ids[0]!, isAll: all.every((one, index) => index === at || isYesOrNo(one)) }
}

/** A reason against it, behind a no: "too expensive", "we have one", "nobody needs that". "No, the page order first" and "no, on Friday" have none. */
const REASON = /^(?:(?:because|since|as|cause|vì|tại|bởi vì|do) )?(?:it|that|this|these|those|we|they|he|she|there|nobody|nothing|too|not|never|already|(?:nó|cái đó|cái này|việc đó|việc này|mình|họ|quá|tốn|có rồi|đang)|i (?:don t|do not|won t|like|think|know|have|had))(?= |$)/u
/** What they say to it: to have it done, that they want none of it, or another time. Undefined where that is neither, and the model has to tell. */
export function saysOfIdea(words: string): 'yes' | 'no' | 'later' | undefined {
  const said = plain(words), [first = '', ...more] = words.split(/[,.;!?…–]+\s+/u), rest = more.join(', '), isLate = (some: string): boolean => holdsBack(plain(some)) || /(?:^| )(?:not (?:today|tonight|now|yet|right now|this (?:week|month|time)|before|until|till)|for (?:now|today)|(?:chưa|đừng) vội|để (?:sau|mai))(?= |$)/u.test(plain(some))
  if (takesIt(words)) return 'yes'
  if (declines(words)) return 'no'
  if (isLate(words) || (isNo(first) && rest && isLate(rest)) || (saysWhen(words) && !isYes(first) && !/^(?:but )?(?:only|just|chỉ)(?= )/u.test(said))) return 'later'
  if (isNo(words)) return 'no'
  if (isNo(first) && rest && !isYes(rest) && !takesIt(rest) && (declines(rest) || REASON.test(plain(rest)))) return 'no'
  // "Only for the shop" is a yes with its limit.
  return /^(?:but )?(?:only|just|except|chỉ|trừ)(?= )(?! if you)/u.test(said) ? 'yes' : undefined
}

/** What [d]'s agent reads: the job, as the person would give it, and that the idea was Chief's. [heard]: what they said beside their yes, '' for nothing. */
export function ideaText(d: Pick<Decision, 'spoken' | 'order'>, heard: string): string {
  const bare = bareWords(heard), more = bare && !isYesOrNo(bare) && !takesIt(bare) ? ` What I said aloud to Chief: "${heard.trim()}"` : ''
  return `${d.order}\n\nThat is Chief's idea, and I said yes to it: "${d.spoken}"${more}`
}

const OPENS: Record<Tongue, Array<(topic: string) => string>> = {
  en: [(topic) => `Got a minute? I have an idea about ${topic}.`, (topic) => `I had an idea about ${topic}. Got a minute?`, (topic) => `Something came to me about ${topic}. Good time?`],
  vi: [(topic) => `Rảnh một phút không? Chief có ý này về ${topic}.`, (topic) => `Chief vừa nghĩ ra một ý về ${topic}. Nghe chút nhé?`, (topic) => `Có một ý nhỏ về ${topic}. Rảnh không?`],
}
/** Where nothing else waits, Chief begins with this. [isBack]: they were away. */
export const ideaOpening = (topic: string, { times, isBack, tongue }: { times: number; isBack?: boolean; tongue: Tongue }): string =>
  `${isBack ? (tongue === 'vi' ? 'Về rồi à! ' : 'Welcome back. ') : ''}${OPENS[tongue][times % OPENS[tongue].length]!(inWords(topic, tongue))}`
/** Before its own words, where they were not told yet that it is one. [isAfter]: something else was spoken of. */
export const ideaLead = (isAfter: boolean, tongue: Tongue): string => (tongue === 'vi' ? (isAfter ? '[cheerful] Mà Chief có một ý.' : '[cheerful] Chief có một ý.') : isAfter ? '[cheerful] And I had an idea.' : '[cheerful] I had an idea.')
export const IDEA_SAID = {
  none: { en: '[calm] Nothing I would bring you right now. I tell you when I have one.', vi: '[calm] Giờ chưa có ý nào đáng nói. Có là nói ngay.' },
  /** Who has it, or who asked for it. */
  nobodys: { en: "[calm] Nobody has it yet: it's my own idea.", vi: '[calm] Chưa ai làm việc đó: đây là ý của Chief.' },
} as const satisfies Record<string, Record<Tongue, string>>
/** Who has it now, or who asked for it. */
const WHOSE = whole(['who (?:has|is on|is doing|s on|s doing|does|asked for|asks for|wants|needs|thought of|came up with) (?:it|that|this)(?: now| already| up)?', 'whose (?:idea|question)(?: (?:is|was) (?:it|that|this))?', '(?:is|does) (?:any(?:one|body)|some(?:one|body)) (?:already )?(?:on it|do(?:ing)? (?:it|that)|working on (?:it|that))(?: already| now)?', '(?:ai|agent nào) (?:đang |đã )?(?:làm|lo|hỏi|cần|nghĩ ra|yêu cầu)(?: (?:cái đó|cái này|việc đó|việc này|vậy|thế|chưa|rồi))*', '(?:có )?ai (?:đang )?làm (?:chưa|cái đó chưa|việc đó chưa)', 'ý (?:của )?ai(?: (?:vậy|thế|đó))?'])
export const asksWhose = (words: string): boolean => WHOSE.test(plain(words))
/** What Chief would do, of its own idea: that it is one, and why. */
export const ideaView = (d: Pick<Decision, 'why'>, tongue: Tongue): string => `[calm] ${tongue === 'vi' ? 'Đây là ý của Chief, nên sẽ làm.' : "It's my own idea, so I'd do it."}${d.why.trim() && tongueOf(d.why, tongue) === tongue ? ` ${d.why.trim().replace(/([^.!?…])$/, '$1.')}` : ''}`

