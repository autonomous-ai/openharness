/**
 * An idea of Chief's own, once it is open (ideas.ts thinks them up, and opens them as a decision with an `order`): nobody asked for it, and nobody
 * waits. What a yes sends and to whom, what is a no to it, how Chief brings it, and what they say to have one.
 */
import type { ChiefAgent, Decision } from '../types.js'
import { content, has, isGladYes, isNo, isQuestion, isYes, isYesOrNo, NOT_THEN, plain, type Put, saysDo, saysWhen, type Tongue, tongueOf, yesAndWhen } from './heard.js'
import { inWords } from './picking.js'
import { mentioned, NAMED } from './names.js'
import { hasNoTime, isWait } from './opening.js'
import { isMore, limitToIdea } from './second.js'
import { backSaid, questionsIn } from './speech.js'
import { dateIn, onlyDate, whenSaid } from './when.js'
import { holdsBack, led } from './words.js'

/** What thinks them up. */
export interface Ideas {
  /** The next that was checked, opened now; undefined where there is none. */
  next(): Promise<Decision | undefined>
  /** Where that gave none, and it does not think at once: when it does (ms). */
  when?(): number | undefined
  /** They asked for one at [at] (ms) and had none, at this computer or another: whichever thinks comes with one. */
  wish?(at: number): void
}

const whole = (some: string[], isYes = false): RegExp => new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', ...(isYes ? ['yes' as const] : [])])}(?:${some.join('|')})(?: (?:chief|then|now|today|please|thanks|thank you|really|nhé|nha|ạ|em|đi|vậy|hả|không|mà|đó))*$`, 'u')

/** They ask for one: "any ideas?", "what should we do next?". */
const ASKS_FOR = whole([
  '(?:(?:do you |have you )?(?:have|got) |are there |is there )?(?:any|some|an|a new|another|more|new)(?: (?:good|new|other|fresh|more))* (?:ideas?|suggestions?)(?: (?:for (?:me|us|today|the team)|of yours|left|yet))*', '(?:give|tell|show) (?:me|us) (?:an|some|another|your|a new)(?: (?:new|good|other))* (?:ideas?|suggestions?)(?: for (?:me|us|today|the team))?',
  '(?:so )?what (?:would|do|can) you (?:suggest|propose|recommend)(?: (?:we do|i do|next|now|for (?:me|us|today|the team)))*', '(?:so )?what (?:should|could|can|shall) (?:we|i|they|the team) (?:do|work on|build|start|begin|try|take up)(?: (?:next|now|today|with|then))*', '(?:so )?what(?: s| is| was) (?:your (?:idea|suggestion|plan)|(?:the|that) idea)(?: (?:about|for|with) .{2,40})?', '(?:so )?what idea (?:did|do) you have(?: (?:about|for) .{2,40})?', '(?:do|did) you have (?:an|any) (?:idea|ideas|suggestions?)(?: (?:about|for) .{2,40})', 'what (?:else )?(?:is|s) worth doing(?: next| now)?', 'surprise me',
  '(?:(?:lúc|hồi|vừa|khi) (?:nãy|rồi) )?(?:em |chief )?(?:có |còn )?(?:ý (?:tưởng |kiến )?(?:gì|nào)|đề xuất (?:gì|nào)|gợi ý (?:gì|nào))(?: (?:hay|mới|khác|hay ho|thêm|nữa|cho (?:anh|chị|tôi|mình|team)))*', '(?:em |chief )?(?:có |còn )?ý (?:tưởng )?(?:mới|hay|khác)(?: (?:gì|nào))?', '(?:em |chief )?(?:thấy |nghĩ )?(?:mình|anh|chị|tôi|team|tụi mình|cả đội) (?:nên |có thể )?làm gì(?: (?:tiếp|tiếp theo|bây giờ|hôm nay|nữa))*', '(?:giờ |tiếp theo )?(?:nên )?làm gì (?:tiếp|tiếp theo|bây giờ)', '(?:em |chief )?(?:đề xuất|gợi ý) (?:gì )?(?:đi|xem|cho (?:anh|chị|tôi|mình)(?: đi)?)',
])
export const asksForIdea = (words: string): boolean => ASKS_FOR.test(plain(words))
const NEW = /(?:^| )(?:next|new|else|other|another|more|fresh|today|surprise|work on|build|start|begin|take up|tiếp|mới|khác|thêm|nữa|hôm nay)(?= |$)/u
/** "Any other ideas?", "What should we do next?": of something new, whatever is being talked of. "So what do you suggest?" in the middle of a question is of that one. */
export const wantsNew = (words: string): boolean => asksForIdea(words) && NEW.test(plain(words))

/** To "Got a minute? I have an idea about the reminders.": they want to hear it, beside all that says so to any opening (opening.ts, wantsIt). */
const HEARS = whole([
  '(?:so )?(?:what|which)(?:(?: s| is| was| kind of| sort of| about))?(?: (?:your|the|that|this|an|a))?(?: (?:new|big|great|bright))? (?:idea|one|thing|suggestion)(?: (?:is|was) (?:it|that|this))?', '(?:an |another |a new )?idea', '(?:do |did )?you (?:have|had|got) (?:an idea|ideas|one)', 'what about (?:it|them|that|those|this)', 'what(?: s| is) wrong(?: with (?:it|them|that|this|those))?',
  '(?:oh )?(?:really|nice|cool|great|good|interesting|wow|finally|do you|you do|always|lovely|exciting|sounds (?:good|great|interesting))', '(?:always|anytime|any time)', '(?:come )?out with it', '(?:just |whatever (?:it is|you want) |anything )?do it', 'is it (?:a )?(?:good|big|new|important|urgent)(?: (?:one|idea))?', 'i m (?:curious|all ears)', 'surprise me',
  '(?:lại |lại có |có |em có )?ý (?:tưởng )?(?:gì|nào|hay|mới)(?: (?:hay|mới|vậy|đó|thế|nữa|ho|gì|không))*', '(?:có )?(?:quan trọng|gấp|hay|cần)(?: lắm)? không', '(?:thật|thiệt)(?: (?:hả|à|sao|không))*', 'hay (?:vậy|đó|quá|thế)', '(?:tò mò|thú vị)(?: (?:đó|đấy|quá|ghê|vậy))*',
])
/** Their words name what it is about, and nothing beside it: "which reminders?", "lời nhắc sao?". */
const ofTopic = (words: string, topic: string): boolean => { const all = content(words), its = new Set(content(topic)); return all.length > 0 && all.every((word) => its.has(word)) && !/(?:^| )(?:not|no|never|stop|enough|again|without|không|đừng|thôi|khỏi|chưa)(?= |$)/u.test(plain(words)) }
export const wantsIdea = (words: string, topic = ''): boolean => HEARS.test(plain(words)) || ofTopic(words, topic)

/** They want none of it, in other words than a no: it is there already, somebody has it, it is not worth it. */
const DECLINES = whole([
  '(?:no )?(?:that(?: s| is)|it(?: s| is)) (?:not (?:needed|necessary|worth it|a good idea|important|for us|a problem)|a bad idea|too (?:much|expensive|early|late|risky|complicated)|a waste(?: of time)?|(?:done|fixed|solved|settled)(?: already)?|already (?:done|fixed|solved|there|in hand))', '(?:no )?(?:we|i|they)(?: have| ve)? (?:already )?(?:have|got|did|done|fixed|solved|tried)(?: (?:that|it|this|one|something like (?:that|it)))(?: already)?', '(?:no )?(?:somebody|someone|\\p{L}+) (?:already )?(?:has|does|did) (?:it|that)(?: already)?', '(?:no )?(?:somebody|someone|\\p{L}+)(?: s| is) (?:already )?(?:on it|doing (?:that|it)|working on (?:that|it))(?: already)?',
  '(?:no )?(?:please )?(?:don t|do not)(?: do (?:it|that|this))?', '(?:that s |it s )?(?:not a|no|low|not a high) priority', '(?:no )?(?:i|we) (?:have |ve )?(?:already )?(?:asked|told|talked to|spoke to|gave it to) \\p{L}+(?: (?:about (?:it|that)|yesterday|today|already|this morning|last week))*', '(?:anh|tôi|mình|chị) (?:đã )?(?:nói|bảo|nhắn|hỏi|giao)(?: (?:cho|với))? \\p{L}+ rồi', '(?:no )?not (?:interested|needed|necessary|worth it|a good idea|for us|important)', '(?:no )?(?:bad idea|no need|never ?mind|forget (?:it|that|about it)|drop (?:it|that)|skip (?:it|that)|leave (?:it|that)(?: be| alone| as it is)?|pass|i d rather not|rather not|let it be|don t bother)', '(?:no )?i (?:don t|do not) (?:want|need|like) (?:it|that|this)', '(?:no )?(?:we|i) (?:don t|do not) need (?:it|that|this)',
  '(?:cái đó|cái này|việc đó|việc này|vụ đó|vụ này) (?:có rồi|làm rồi|xong rồi|không cần|khỏi|không quan trọng)', '(?:có|làm|xong|sửa) rồi', '(?:có |đang có )?(?:người|ai đó|\\p{L}+) (?:đang )?làm (?:rồi|cái đó rồi)', '(?:không|chưa) (?:cần|đáng|quan trọng|hay lắm|thích|ổn)(?: (?:đâu|lắm|thiết))*', 'thôi(?: (?:khỏi|bỏ|không cần|bỏ qua))?', 'khỏi(?: cần)?', 'bỏ (?:đi|qua)', 'kệ(?: đi| nó)?', 'để (?:đó|nguyên)', 'quên đi', 'dở', 'đừng(?: làm(?: (?:cái đó|việc đó|nữa))?)?',
])
export const dropsForNow = (words: string): boolean => /^(?:(?:let s |lets |just )?drop (?:that|this|the) idea for now|(?:mình )?tạm (?:bỏ|gác) ý (?:kiến |tưởng )?(?:đó|này)(?: đi| nhé)?)$/u.test(plain(words))
const declines = (words: string): boolean => DECLINES.test(plain(words)) || dropsForNow(words)
/** They want it, in other words than a yes. */
const TAKES_IT = whole(['(?:let s |lets )?(?:give it a (?:try|go|shot)|try (?:it|that)(?: out)?|make it (?:so|happen)|get (?:it|that|them) (?:done|going|started)|get (?:on|to) it)', '(?:that s |it s |is )?worth (?:a try|it|doing)', 'why not', '(?:that|it) would (?:be (?:so |really |very )?(?:great|nice|good|lovely|perfect|helpful|awesome|wonderful)|help(?: a lot)?)', '(?:i d|i would) (?:love|like) (?:that|it)', '(?:that )?sounds like a plan', 'be my guest', 'go right ahead', '(?:được|ok|okay) (?:đó|đấy)(?: làm)?', '(?:thử|làm thử|triển|triển khai|chạy|quất|chơi|tiến hành|bắt đầu)(?: (?:đi|xem|luôn|thử|nhé))*', '(?:cho|để) (?:nó )?(?:làm|chạy)(?: (?:đi|luôn|thử))*'], true)
const takesIt = (words: string): boolean => TAKES_IT.test(plain(words))
/** They like it, or leave it to Chief, and have not said that it is to be done: it is said back once. */
const WARM = whole(['(?:i |really )?(?:like|love) (?:it|that|this|the idea|that idea)(?: a lot)?', '(?:very |oh )?(?:nice|cool|clever|smart|lovely|interesting|fun|neat) ?(?:idea|one|thought)?', '(?:good|nice|clever) (?:thinking|thought|point|one|catch)', '(?:that )?sounds (?:interesting|nice|cool|fun|right|useful|helpful)', 'finally', '(?:if you (?:want|like|think so)(?: to)?|(?:it s |that s )?up to you|you (?:decide|choose|pick)|your call|as you (?:like|wish))', '(?:cũng )?(?:được|hay|ổn|ngon)(?: (?:thôi|mà|đó|đấy))?', '(?:ý |nghe )(?:này |đó )?(?:hay|được|ổn|thú vị)(?: (?:đó|đấy|quá|ghê))?', '(?:tùy|tuỳ)(?: (?:em|chief))?', '(?:em |chief )?(?:quyết|tự quyết|chọn)(?: (?:đi|giúp|luôn))*'])
export const likesIdea = (words: string): boolean => WARM.test(plain(words))
/** What belongs to a yes, and goes with it: its limit ("but only for the shop"), or what its agent is to mind ("but ask me before it goes live"). Only what is surely
 *  one: "but not now", "but it is too expensive" and "only if it is cheap" had sent the job (chief-check, 2026-12-30). */
const A_LIMIT = new RegExp(`^(?:(?:but|and|nhưng|mà|và) )*(?:${[
  '(?:only|just|except|not|chỉ|trừ) (?:for|on|in|at|with|to|during|between|cho|ở|trong|với|vào) \\S.*', 'without (?:the|my|our|a|an|any|that|this|\\p{L}+ing) \\S.*', 'use (?:the|my|our|a|an|that|this) \\S.*', '(?:keep|leave) (?:the|my|our|its|those|these) \\S.*', '(?:make sure|no more than|at most|start with) \\S.*', 'be careful(?: .*)?', '(?:don t|do not|never) (?!(?:do|bother|need|want|know|think|like|mind|have|care|send|start|begin|run|try|go|tell|ask|say) )\\p{L}+ \\S.*',
  '(?:ask|check with) me (?:before|first)(?: .*)?', '(?:tell me|let me know) (?:when|once) (?:it|that|they)(?: s| is| are) (?:done|ready|finished|there|live|up)', '(?:đừng|nhớ|dùng|giữ) (?!(?:làm|cần|vội) )\\p{L}+ \\S.*', 'cẩn thận(?: .*)?', '(?:báo|nói) (?:anh|tôi|chị|mình) (?:khi|lúc|biết khi) .*', '(?:hỏi|báo) (?:anh|tôi|chị|mình)(?: (?:trước|một tiếng))? (?:trước|khi) .*', 'xong (?:thì )?báo (?:anh|tôi|chị|mình)(?: .*)?',
].join('|')})$`, 'u')
/** And what makes none of it: another time, a doubt, a reason against it, a condition that nobody has looked at. */
const NO_LIMIT = has('now|yet|today|tonight|tomorrow|later|soon|another|again|ever|day|moment|maybe|perhaps|if|unless|why|already|nobody|nothing|too|mind|forget|stop|wait|hold|money|time|bây giờ|hôm nay|tối nay|mai|vội|để|chưa|nếu|rồi|thôi|khỏi|không')
const isLimit = (some: string): boolean => { const said = plain(some).replace(/^((?:(?:nhưng|mà) )*chỉ .*) thôi(?: (?:nhé|nha|em))*$/u, '$1'); return A_LIMIT.test(said) && !NO_LIMIT.test(said.replace(/^(?:(?:but|and) )*not (?=(?:for|on|in|at|with|to) )/u, '')) && !isQuestion(some) }

/** Whom they give it to: "give it to Docs instead", "let Docs do it", "giao cho Docs". Undefined where they name nobody, or more than one, or say more in that
 *  breath: "tell Docs to do what we discussed" is an order of its own. [isAll]: that is all they say. [isRemark]: "Docs could do it" is no order yet. */
export function givesTo(words: string, agents: ChiefAgent[]): { agent: string; isAll: boolean; isRemark?: true } | undefined {
  const named = mentioned(agents, words).filter(({ score }) => score >= NAMED), ids = [...new Set(named.map(({ agent }) => agent.id))]
  if (ids.length !== 1) return undefined
  const it = '(?:it|that|this|that one|this one)', cai = '(?:nó|cái đó|cái này|việc đó|việc này|vụ đó|vụ này)', head = led(['sounds', 'joins', 'calls', 'okays', 'yes', 'no', 'kind'], 'i d|i would|rather|better|maybe')
  const ways = new RegExp(`^${head}(?:${[
    `(?:give|hand|pass|assign|send|move) (?:${it} )?(?:over )?to (?:the )?x`, `(?:let|have|make|get|ask|tell) (?:the )?x (?:to )?(?:do|take|handle|look at|look into|fix|get on)(?: care of)? ${it}`, `(?:let|have) (?:the )?x`, `(?:the )?x (?:can|could|should|shall|will|would|is to) (?:do|take|handle|look at|look into|fix)(?: care of)? ${it}`, `(?:with |to |by |ask |take |use )?(?:the )?x instead`, `(?:the )?x (?:is|s|would be) (?:better|the better one|the right one)(?: (?:for|at) ${it})?`, `(?:that|this) (?:is |s |would be )(?:one |something |a job )?for x`, `only (?:the )?x`,
    `(?:giao|đưa|chuyển)(?: ${cai})?(?: (?:cho|qua|sang))? x(?: (?:làm|lo|xử lý|giúp))*(?: ${cai})?`, `gửi(?: ${cai})? (?:cho|qua|sang) x`, `(?:để|cho|nhờ|bảo|kêu|nói) x (?:làm|lo|xử lý|giúp)(?: ${cai})?`, `x (?:làm|lo|xử lý)(?: ${cai})?`, `x (?:thì hơn|hợp hơn|tốt hơn)`,
  ].join('|')})(?: (?:instead|please|then|better|thay|đi|nhé|nha|luôn|giúp|vậy|em|ạ|thì hơn|cũng được|được|hợp hơn))*$`, 'u')
  const all = words.split(/[,.;!?…]+\s*/u).map((one) => plain(one).replace(named[0]!.heard, 'x')).filter(Boolean), at = all.findIndex((one) => ways.test(one))
  if (at < 0) return undefined
  // "Okay, Docs can do it" gives it to Docs.
  const isRemark = /(?:^| )(?:for|only) (?:the )?x(?= |$)/u.test(all[at]!)
    || (/(?:^| )x (?:can|could|would|is|s|thì hơn|hợp hơn|tốt hơn)(?= |$)|(?:^| )x (?:làm|lo|xử lý)(?: .*)? (?:được|thì hơn|hợp hơn|tốt hơn)(?= |$)/u.test(all[at]!) && !(at > 0 && isYes(all[0]!)) && !new RegExp(`^${led(['sounds', 'joins', 'calls'])}(?:yes|yeah|sure|ok|okay|ừ|được) `, 'u').test(all[at]!))
  return { agent: ids[0]!, isAll: all.every((one, index) => index === at || isYesOrNo(one)), ...(isRemark && { isRemark }) }
}

/** A reason against it, behind a no: "too expensive", "we have one", "nobody needs that". "No, the page order first" and "no, on Friday" have none, and "no, that
 *  is for Docs" may give it to that one. */
const REASON = /^(?:(?:because|since|as|cause|vì|tại|bởi vì|do) )?(?:it|(?:that|this)(?! (?:is |s )?for )|these|those|we|they|he|she|there|nobody|nothing|too|not (?!\p{Lu}|\p{L}+$)|never|already|(?:nó|cái đó|cái này|việc đó|việc này|mình|họ|quá|tốn|có rồi|đang)|i (?:don t|do not|won t|like|think|know|have|had))(?= |$)/u
/** Another time, at the beginning of what they say: "not today", "no, not yet", "let's leave it for now", "để mai". */
const ANOTHER_TIME = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'no'], 'maybe|perhaps|please|chắc')}(?:not (?:today|tonight|now|yet|right now|just yet|this (?:week|month|time|weekend)|before \\p{L}+|until \\p{L}+|till \\p{L}+|on (?:the )?\\p{L}+)|(?:let s |just )?(?:leave|keep|save) (?:it|that|this|that one|this one) (?:for (?:now|today|later|tomorrow|another (?:day|time)|next \\p{L}+)|in mind|until \\p{L}+|till \\p{L}+)|(?:some(?: other)?|another|one|a different) (?:day|time)|someday|some day|later|(?:chưa|đừng|không) (?:vội|gấp)|để (?:sau|mai|hôm khác|khi khác|lúc khác))(?: (?:please|thanks|then|nhé|nha|em|ạ|đi))*$`, 'u')
/** A yes, or "do it", with a time behind it: "do it tonight", "okay, tomorrow". */
const WITH_A_TIME = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind'])}(?:${led(['yes', 'okays'])}(?:do|make|start|begin|run|try|get|làm|chạy|bắt đầu|triển)|yes|yeah|yep|yup|sure|ok|okay|ừ|vâng|được|có)(?= )`, 'u')
/** Weeks away, and more. */
const FAR_OFF = has('(?:next|in an?|in (?:two|three|four|five|six|\\d+)) (?:weeks?|months?|years?)|(?:tuần|tháng|năm) (?:sau|tới)|sang năm')
/** What they say, piece by piece, without the "but" that joins one to the last. */
const pieces = (words: string): string[] => words.split(/[,.;!?…–]+\s+|\s+(?=(?:but|nhưng|though)\s)/iu).map((one) => one.replace(/^(?:but|nhưng|though)\s+/iu, '')).filter((one) => plain(one) !== '')
/** Nothing but that they like it, want it, or do not. */
const isOnlyThat = (one: string): boolean => isYesOrNo(one) || takesIt(one) || likesIdea(one) || isGladYes(one)
const SEASONS = { spring: 2, xuân: 2, summer: 5, hè: 5, hạ: 5, autumn: 8, fall: 8, thu: 8, winter: 11, đông: 11 } as const
const IN_SEASON = new RegExp(`^${led(['okays', 'yes', 'no'], 'maybe|perhaps|please|only|just|better|rather|not')}(?:(?:do|make|start|begin|run|try) (?:it|that|this) )?(?:(in|over|during|around|until|till|before|after)(?: the)?(?: (next|this|early|late))?|(?:the )?(next|this)) (spring|summer|autumn|fall|winter)(?: (?:please|then|maybe|instead))*$`, 'u')
const MÙA = /^(?:(?:ừ|ờ|ok|được|có|không|thôi|chắc|để|đợi|chờ|làm|vào|tới|đến|sang) )*(?:(qua|sau|hết) )?(?:mùa (xuân|hè|hạ|thu|đông)|(?<=(?:qua|sau|hết|sang|tới|đến|vào) )(hè))(?: (?:sau|tới|này|năm sau|sang năm|hãy làm|hẵng làm|rồi làm|làm|đi|nhé|nha|em|ạ))*$/u
/** The first day of the season they name, "in spring", "not before the summer", where that is all they say beside a yes or a no: months away, as an agent
 *  that gets the job does it now. Of one that has begun, "this winter", a week from now. */
export function seasonIn(words: string, now: number): number | undefined {
  const all = pieces(words), at = all.findIndex((one) => IN_SEASON.test(plain(one)) || MÙA.test(plain(one)))
  if (at < 0 || isQuestion(words) || !all.every((one, index) => index === at || isOnlyThat(one))) return undefined
  const said = plain(all[at]!), en = IN_SEASON.exec(said), vi = MÙA.exec(said), today = new Date(now)
  const isAfter = en ? en[1] === 'after' : vi![1] !== undefined, month = SEASONS[(en?.[4] ?? vi?.[2] ?? vi?.[3]) as keyof typeof SEASONS]
  if (!isAfter && (en?.[2] ?? en?.[3]) !== 'next' && (today.getMonth() - month + 12) % 12 < 3) return now + 7 * 24 * 60 * 60_000
  const first = (year: number): number => new Date(year, (month + (isAfter ? 3 : 0)) % 12, 1, 9).getTime()
  return first(today.getFullYear()) > now ? first(today.getFullYear()) : first(today.getFullYear() + 1)
}
/** "Sounds good but wait": the "wait" of it, where all else is that they like it. */
export function waitBehind(words: string): string | undefined {
  const all = pieces(words), last = all.at(-1)
  return all.length > 1 && isWait(last!) && all.slice(0, -1).every(isOnlyThat) ? last : undefined
}
const LIMITS = /^(?:but )?(?:only|except)(?= )(?! if you) (?:for|on|in|at|the|during|between|with|this|that|these|those|my|our)(?= )|^(?:chỉ|trừ) \S+ \S/u
/** What they say to it: to have it done, that they want none of it, or another time. Undefined where that is neither: then nothing goes by code, and what the model makes
 *  of it is asked back. Whatever stands behind a yes counts more than the yes. */
export function saysOfIdea(words: string): 'yes' | 'no' | 'later' | undefined {
  const said = plain(words), [first = '', ...more] = words.split(/[,.;!?…–]+\s+|\s+(?=(?:but|nhưng|though)\s)/iu), rest = more.join(', ')
  const isLate = (some: string): boolean => ANOTHER_TIME.test(plain(some)) || holdsBack(plain(some)) || saysWhen(some) || (!isNo(some) && hasNoTime(some))
  if (seasonIn(words, Date.now()) !== undefined || (!isQuestion(words) && onlyDate(words, Date.now()))) return 'later'
  // "Yes, tonight", "do it tonight": a yes, and when.
  const isTimed = yesAndWhen(words) || (saysWhen(words) && WITH_A_TIME.test(said) && !NOT_THEN.test(said))
  if (isQuestion(words) && said !== 'why not') return undefined
  // An agent that gets the job does it now: what is weeks away is asked about again by then.
  if (isTimed) return FAR_OFF.test(said) || (dateIn(words, Date.now())?.day.getTime() ?? 0) > Date.now() + 6 * 24 * 60 * 60_000 ? 'later' : 'yes'
  if (waitBehind(words) !== undefined) return 'later'
  if (declines(words)) return 'no'
  if (LIMITS.test(said) && !NO_LIMIT.test(said)) return 'yes'
  if (isLate(words)) return 'later'
  if (isNo(words)) return 'no'
  if (isYes(words) || takesIt(words)) return 'yes'
  if (!rest) return undefined
  if (isYes(first) || takesIt(first) || likesIdea(first)) {
    if (isLate(rest)) return 'later'
    if (declines(rest)) return 'no'
    if (isYes(rest) || takesIt(rest) || (!likesIdea(first) && isLimit(rest))) return 'yes'
    return undefined
  }
  if ((isNo(first) || isLate(first)) && isLate(rest)) return 'later'
  if (isLate(first) && REASON.test(plain(rest))) return 'later'
  if (isNo(first) && !isYes(rest) && !takesIt(rest) && (declines(rest) || REASON.test(plain(rest)))) return 'no'
  return undefined
}

const RIGHT = whole(['(?:(?:yes|yeah|ok|okay|oh) )*(?:that s )?right'])
/** The same, with what was put to them last: a bare yes to "Leave it, yes?" leaves it, and sent the idea before (2026-12-30). A bare no to that, and "do it", are
 *  asked about once more. */
export function saysToIdea(words: string, d: Pick<Decision, 'no'>, put?: Put): ReturnType<typeof saysOfIdea> {
  const says = saysOfIdea(words)
  if (put?.option !== (d.no ?? 1) || put.how === 'view') return says
  const isPlainly = isYes(words) || isGladYes(words) || RIGHT.test(plain(words))
  if (says === 'yes' || isPlainly) return isPlainly && !saysDo(words) && !takesIt(words) ? 'no' : undefined
  return says === 'no' && isNo(words) && !declines(words) ? undefined : says
}

/** What an idea's agent reads: what they heard of it, and what they said to it, word for word. Nothing stands in it that they did not hear, so nothing has to be read back, and what
 *  they want otherwise is in it by itself. [since]: what was said between the two. */
export const ideaText = (d: Pick<Decision, 'spoken'>, since: ReadonlyArray<{ heard: string; said: string }>, heard: string): string =>
  [`I said yes to this idea of Chief's: "${d.spoken.replace(/\[\w+\]\s*/gu, '')}"`, sinceSaid(since, MOST_SINCE), `I said: "${heard.trim() || 'Yes.'}"`].filter(Boolean).join('\n')
/** What the two said since, an exchange a line, the last [most] of them. */
export const sinceSaid = (since: ReadonlyArray<{ heard: string; said: string }>, most: number): string => since.filter((one) => one.heard || one.said).slice(-most)
  .map((one) => [one.heard && `I ${isQuestion(one.heard) ? 'asked' : 'said'}: "${one.heard}"`, one.said && `Chief said: "${one.said.replace(/\[\w+\]\s*/gu, '')}"`].filter(Boolean).join(' ')).join('\n')
/** So many exchanges about an idea its agent is told, the newest. */
const MOST_SINCE = 4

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
  dropped: { en: 'We can leave it for now.', vi: 'Tạm gác ý đó nhé.' },
  /** Asked for one, what thinks them up begins at once where none is ready. */
  none: { en: "[calm] Nothing good enough yet. Let me think, I'll come to you when I have one.", vi: '[calm] Chưa có ý nào đủ hay. Để Chief nghĩ, có là báo ngay.' },
  /** Who has it, or who asked for it. */
  nobodys: { en: "[calm] Nobody has it yet: it's my own idea.", vi: '[calm] Chưa ai làm việc đó: đây là ý của Chief.' },
} as const satisfies Record<string, Record<Tongue, string>>
/** The same where it has only just thought: [at], when it thinks again. */
export const ideaLater = (at: number, now: number, tongue: Tongue): string => {
  const when = whenSaid(at, now, tongue)
  return tongue === 'vi' ? `[calm] Chưa có ý nào đủ hay. ${when.charAt(0).toUpperCase()}${when.slice(1)} Chief nghĩ tiếp, có là báo ngay.` : `[calm] Nothing good enough yet. I'll think again ${when}, and come to you when I have one.`
}
/** To what is no clear yes and no clear no: "Do it, yes?" where it began as one, and else the idea's own question once more: also where "Leave it, yes?" was
 *  asked already, and got one more no. */
export function ideaBack(d: Pick<Decision, 'spoken' | 'options' | 'yes' | 'no'>, words: string, tongue: Tongue, put?: Put): { text: string; option?: number; /** What they said beside their yes. */ limit?: string } {
  const [first = ''] = words.split(/[,.;!?…–]+\s+|\s+(?=(?:but|nhưng|though)\s)/iu), option = isYes(first) || takesIt(first) || likesIdea(first) ? d.yes ?? 0 : isNo(first) ? d.no ?? 1 : undefined
  const rest = words.slice(first.length).replace(/^[\s,.;:!?…–-]+|[\s.!…]+$/gu, ''), limit = option === (d.yes ?? 0) ? limitToIdea(words, ['']) ?? (isMore(rest) ? rest : undefined) : undefined
  return option === undefined || (option === (d.no ?? 1) && put?.option === option) ? { text: questionsIn(d.spoken) || d.spoken } : { text: backSaid(d.options[option]!, tongue), option, ...(limit !== undefined && { limit }) }
}
/** "Docs could do it." */
export const giveSaid = (who: string, tongue: Tongue): string => (tongue === 'vi' ? `[curious] Giao cho ${who} nhé?` : `[curious] Shall I give it to ${who}?`)
/** Who has it now, or who asked for it. */
const WHOSE = whole(['who (?:has|is on|is doing|s on|s doing|does|asked for|asks for|wants|needs|thought of|came up with) (?:it|that|this)(?: now| already| up)?', 'whose (?:idea|question)(?: (?:is|was) (?:it|that|this))?', '(?:is|does) (?:any(?:one|body)|some(?:one|body)) (?:already )?(?:on it|do(?:ing)? (?:it|that)|working on (?:it|that))(?: already| now)?', '(?:ai|agent nào) (?:đang |đã )?(?:làm|lo|hỏi|cần|nghĩ ra|yêu cầu)(?: (?:cái đó|cái này|việc đó|việc này|vậy|thế|chưa|rồi))*', '(?:có )?ai (?:đang )?làm (?:chưa|cái đó chưa|việc đó chưa)', 'ý (?:của )?ai(?: (?:vậy|thế|đó))?'])
export const asksWhose = (words: string): boolean => WHOSE.test(plain(words))
/** What Chief would do, of its own idea: that it is one, and why. */
export const ideaView = (d: Pick<Decision, 'why'>, tongue: Tongue): string => `[calm] ${tongue === 'vi' ? 'Đây là ý của Chief, nên sẽ làm.' : "It's my own idea, so I'd do it."}${d.why.trim() && tongueOf(d.why, tongue) === tongue ? ` ${d.why.trim().replace(/([^.!?…])$/, '$1.')}` : ''}`

