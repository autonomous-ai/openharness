/**
 * Picking from DECISIONS by voice: "what's waiting?", "just the phone and the button", "not the button", "the rest tomorrow".
 * All of it is code, in both languages: a model is not asked which of them they mean.
 *
 * A pick is known by what is left of it. The ways to ask for one are taken off ("let's do … first"), and every word that is
 * left has to name something that waits; so "the button is broken" and "tell the button to stop" are none. And nothing is a pick
 * that may answer the question they were just asked: "the first one", with two options open, is the option.
 */
import { asksOnly } from './deadline.js'
import { LATER_MS } from './decisions.js'
import { isIdea } from './check.js'
import { askedBehindYes, asksBackground, asksDecided, asksElse, asksOptions, asksPicture, asksStatus, content, doubts, isNo, isPlainYes, misheard, plain, shortOf, understood, tongueOf, type Tongue, isOtherTopic } from './heard.js'
import { mentioned, NAMED as NAMES_ONE, soundsNear } from './names.js'
import { eachOnce } from './speech.js'
import { thenSaid, timeIn, whenSaid } from './when.js'
import type { ChiefAgent, Decision } from '../types.js'

/** One that waits, as DECISIONS has it, in its order. */
export interface Waits { id: string; topic: string; /** The same in the language they talk to Chief in, where its own is another (topics.ts). */ said?: string; /** The question as its agent wrote it, which tells the language of the topic, where [question] is in theirs (inTheirs.ts). */ wrote?: string; agent: string; question?: string; options?: string[]; /** Its agent only told something, and asked nothing: that it is theirs to decide Chief found. */ isTold?: true }
export interface Before {
  /** Those that were just named to them (`whatWaits`): a plain yes takes them, and "the first one" is the first of these. */
  offered?: string[]
  /** What they were just asked, unless something was offered since. */
  asked?: Pick<Decision, 'id' | 'options' | 'spoken'>
  /** What they picked and has not come yet. */
  queue: string[]
  /** What they were just asked a minute for, or whether it may wait [until] then: a time by itself is for these. */
  about?: { ids: string[]; until?: number }
}
/** `all`: they ask what waits. `next`: the one after this. `later` beside `take`: "the phone now, the rest tomorrow". `rest`:
 *  they said "the rest", not which. */
export type Picked =
  | { all: true }
  | { next: true }
  | { take: string[]; later?: string[]; until?: number; rest?: true }
  | { skip: string[] }
  | { later: string[]; until: number; rest?: true }
  | { which: string[] }

/** So many are named; of more, these matter most. */
const NAMED = 3
/** A longer sentence tells something. */
const LONGEST = 30

// ── Words ─────────────────────────────────────────────────────────────────────────────────────────────

/** One of [words] or more, at the start of a text made `plain`, or at its end. */
const start = (words: string): RegExp => new RegExp(`^(?:${words})(?: |$)`, 'u')
const end = (words: string): RegExp => new RegExp(`(?:^| )(?:${words})$`, 'u')
const whole = (words: string): RegExp => new RegExp(`^(?:${words})$`, 'u')
const inside = (words: string): RegExp => new RegExp(`(?:^| )(?:${words})(?= |$)`, 'u')

const YOU = 'anh|em|chị|tôi|mình|chúng ta|chúng mình'
/** What comes before a pick, and says only that it is one. */
const LEAD = start([
  'ok|okay|oke|yes|yeah|yep|sure|alright|all right|right|fine|good|great|well|so|then|and|and then|now|um+|uh+|hmm+|oh|please|hey|hi|chief|actually|maybe|let me (?:see|hear|have)|how about|what about|just|only|to',
  '(?:let s|let us|can we|could we|shall we|we can|we could|we should|can you|could you|i want|i want to|i wanna|i d like|i would like|i d like to|i would like to|i d rather|i d rather do|you can)(?: (?:just|only|first|now|quickly))*',
  '(?:do|take|talk about|talk|discuss|go to|go with|go for|go through|go over|start with|start from|start on|begin with|look at|handle|tackle|cover|see|hear|bring up|bring me|bring|give me|open|pick|choose|back to|go back to|jump to|move to|move on to|move on with|switch to|continue with|i ll take|i pick|i choose)',
  'ừ+m*|ờ|à|dạ|vâng|được|được rồi|rồi|vậy|vậy thì|thì|thế|thế thì|này|em ơi|chief ơi|làm ơn|chỉ|chỉ cần|mỗi',
  `(?:cho )?(?:${YOU})(?: (?:muốn|chọn|lấy|cần))?|muốn|cho`,
  '(?:lấy|làm|xem|coi|nghe|chọn|mở|bàn|bàn về|nói|nói về|nói tới|nói đến|hỏi về|xử lý|giải quyết|bắt đầu với|bắt đầu từ|bắt đầu bằng|tới|qua|sang|quay lại|trở lại|còn(?! lại)|đến|đưa|tiếp tục với|chuyển qua|chuyển sang)',
].join('|'))
const TAIL = end([
  'first|first please|please|then|now|right now|only|thanks|thank you|today|for now|to start|to start with|instead|next|too|also|as well|and that s it|and that s all|that s it|that s all|nothing else|chief|okay|ok|if (?:you|we) can|i guess|i think|i d say|would be good|would be nice|one by one|quickly|real quick',
  'trước|trước đi|trước nhé|trước tiên|đầu tiên|đi|nhé|nha|ạ|luôn|thôi|là đủ|là được|được rồi|đã|nữa|cũng được|hôm nay|bây giờ|em|nhé em|đi em|vậy|thế|rồi',
].join('|'))
/** Of each that is named: what stands before it and after it, and says nothing of which. */
const BEFORE = start('the|a|an|that|this|those|these|my|our|your|all the|all|both|just|only|about|of|with|from|on|for|one about|ones about|one with|one from|one for|one of|one on|question about|question of|question from|decision about|decision on|decisions about|thing about|thing with|things about|cái|những cái|mấy cái|các|những|mấy|việc|mấy việc|vụ|mấy vụ|chuyện|phần|bên|con|của|về|câu|câu hỏi|câu hỏi của|quyết định|quyết định về|cả|cả hai|cả ba|hai|ba')
const AFTER = end('one|ones|thing|things|stuff|question|questions|decision|decisions|topic|issue|matter|s|part|asks|asked|is asking|is asking about|wants|kia|đó|này|ấy|đấy|hỏi|đang hỏi')
const AND = /(?<= )(?:(?<!(?:of|about|for|from|on|with|in|to|at|by|is|are|all|both) )the|and then|and also|and after that|after that|and|then|plus|also|or|but|và|với|cùng với|cùng|rồi tới|rồi đến|rồi|xong tới|sau đó|nhưng|cả)(?= )/gu
/** Said to pick, and not only to name. */
const WAYS = inside('one|ones|first|let s|do|take|start with|start from|go to|go with|back to|bring|how about|what about|next|question|thing|cái|việc|vụ|trước|làm|lấy|xem|nói về|chọn|bắt đầu với|tới|qua')
/** "The one about Europe", "the Europe one": it may be known by what is asked in it. */
const ABOUT = inside('one|question|thing|decision|about|cái|việc|vụ|câu|chuyện')
/** Between the words of a name, and in none. */
const SMALL = new Set('the a an of for in on at to s của cho ở'.split(' '))
/** Several of one kind, and all of them are meant: "both button ones", "mấy cái nút". */
const MANY = inside('ones|both|all the|all|those|these|mấy cái|mấy việc|mấy vụ|những cái|những|các|cả hai|cả ba')

const REST = '(?:all |all of )?(?:the )?(?:rest|others|other ones|remaining ones|remaining)(?: of (?:them|it|the list))?|everything else|anything else|all the others|(?:tất cả )?(?:những|mấy|các) (?:cái|việc|vụ) (?:khác|kia|còn lại)|(?:(?:cái|việc|phần|mấy) )?còn lại|phần còn lại'
const EVERY = 'all|all of (?:them|it|those|these)|them all|everything|every one|every one of them|each of them|every single one|the whole list|the list|all the decisions|all \\p{L}+ of them|all (?:of )?the ones|tất cả|tất cả luôn|tất cả các cái|tất tần tật|hết|hết luôn|hết tất cả|toàn bộ|từng cái|từng cái một|cái nào cũng (?:làm|được)|cả danh sách'
const TOGETHER = 'both|both of them|all three|all three of them|the three|those three|those two|the two|cả hai|cả ba|cả hai cái|cả ba cái'
/** All but one: "everything except the button", "tất cả trừ nút". */
const BUT = /^(.*?)(?:^| )(but not|and not|except for|except|excluding|apart from|other than|without|but|minus|ngoại trừ|ngoài|trừ ra|trừ|nhưng không|mà không|không có|chứ không(?: phải)?|not)(?: )(.+)$/u
const LEAVE = start('(?:let s |we can |you can |i want to |please |just )*(?:not|don t do|do not do|don t bring|no need for|skip|skip over|leave out|leave|forget|forget about|pass on|ignore|never mind|i (?:don t|do not) (?:want|need)|no(?! (?:the|that|this|it)(?: |$)))|(?:(?:anh|em|chị|tôi|mình) )?(?:không lấy|không làm|không cần|không phải|không|chưa cần|đừng|bỏ qua|bỏ|khỏi|khỏi cần|trừ|miễn)')
const KEEP = start('keep|hold on to|giữ|giữ lại|để lại'), RATHER = start('no|nope|nah|yes|yeah|make it|make that|rather|better|say|let s say|không|ừ|thôi')
const CAN_WAIT = end('can wait|can stay|not now|is not urgent|isn t urgent|not (?:that |so )?urgent|not important|out|out of it|off|alone|for now|chưa cần|chưa gấp|không gấp|không cần|khỏi|bỏ|bỏ đi|từ từ')
/** The one they were just asked: leave it where it is, and go on. */
const THIS_ONE = whole('(?:(?:ok|okay|no|well|uh|um|let s|can we|just|please|then) )*(?:skip (?:it|this|that)(?: one)?|pass on (?:it|this|that)(?: one)?|not (?:this|that)(?: one)?|not (?:this|that) one now|leave (?:this|that) one)(?: (?:please|for now|then|now|chief|thanks))*'
  + '|(?:(?:ừ|thôi|ờ|à|rồi|vậy|khoan) )*(?:bỏ qua đi|bỏ qua (?:cái|câu|việc|vụ) (?:này|đó)|bỏ (?:cái|câu|việc|vụ) (?:này|đó)|không phải (?:cái|việc|vụ) (?:này|đó)|khỏi (?:cái|việc|vụ) (?:này|đó))(?: (?:đi|nhé|nha|ạ|em))*')
const NEXT_ONE = whole('(?:(?:ok|okay|no|well|uh|um|let s|can we|just|please|then) )*(?:skip to the next(?: one)?|move on|next|next one|next please|the next one|next question|go to the next(?: one)?|on to the next(?: one)?)(?: (?:please|for now|then|now|chief|thanks))*'
  + '|(?:(?:ừ|thôi|ờ|à|rồi|vậy|khoan) )*(?:(?:cái|câu|việc|vụ) (?:tiếp|tiếp theo|kế|kế tiếp)|tiếp theo|(?:qua|sang|chuyển qua|chuyển sang|tới) (?:cái|câu|việc|vụ) (?:khác|tiếp|tiếp theo|kế|sau))(?: (?:đi|nhé|nha|ạ|em))*')

const COUNTED = ['zero không', 'one một', 'two hai', 'three ba', 'four bốn', 'five năm', 'six sáu', 'seven bảy', 'eight tám', 'nine chín', 'ten mười', 'eleven', 'twelve']
const NUMBERS = new Map(COUNTED.flatMap((words, n) => words.split(' ').map((word): [string, number] => [word, n])))
const numberIn = (word: string): number | undefined => (/^\d+$/.test(word) ? Number(word) : NUMBERS.get(word))
const N = `(?:\\d+|${[...NUMBERS.keys()].join('|')})`
const NTH = ['first|1st|top|(?:most|more) (?:urgent|important|pressing)|gấp nhất|quan trọng nhất|đầu tiên|thứ nhất|đầu', 'second|2nd|thứ hai|thứ nhì|thứ 2', 'third|3rd|thứ ba|thứ 3', 'fourth|4th|thứ tư|thứ 4', 'fifth|5th|thứ năm|thứ 5']
const ON_LIST = end('on the list|in the list|of the list|on my list|from the list|on the screen|trong danh sách|ở trên cùng|trên màn hình')

/** Said to Chief itself, whatever it sounds like: "stop" is no "shop". */
const COMMAND = whole('(?:(?:please|chief|ok|okay|no|hey) )*(?:stop|start|wait|go|go on|quit|end|close|exit|pause|play|continue|hello|hi|bye|goodbye|good night|help|again|repeat|louder|quieter|dừng|dừng lại|chờ|đợi|bắt đầu|tiếp|tiếp tục|nói lại|chào|tạm biệt|to lên|nhỏ lại)(?: (?:please|now|chief|it|talking|đi|nhé))*')

// ── What waits ────────────────────────────────────────────────────────────────────────────────────────

const WAITING = whole([
  '(?:so |and |okay |ok )*what(?: all| else)?(?: s| is| are)?(?: (?:still|else|all|everything))*(?: that s| that is)? (?:waiting|pending|open|left|left for me|on the list|on my list|in the list|in the queue|on my plate|for me|there for me)(?: (?:for me|on me|now|today|right now|to decide))*',
  '(?:so |and |okay |ok )*(?:(?:is|are|does|do) (?:there )?)?(?:what|which|any|anything|something)(?: (?:ones?|things?|decisions?|questions?|other|others|else|of (?:it|them|these|those)))*(?: (?:is|are|s|still|now))*(?: that)? (?:waits?|waiting|pending)(?: (?:(?:for|on)(?: (?:me|us|my (?:answer|word|decision|call|go)|an answer|a decision))?|now|there|here|today|still|right now))*',
  `(?:(?:còn|những|mấy|các) )*(?:việc|cái|câu|vụ|chuyện|quyết định) (?:nào|gì) (?:(?:đang|còn) )*(?:chờ|đợi|cần)(?: (?:${YOU}|quyết|quyết định|trả lời|duyệt|không|vậy|thế|nữa))*`,
  'what (?:do|did) you (?:still )?(?:have|need|got|want)(?: (?:for|from) me)?(?: (?:today|now))?', 'what (?:have|ve) you got(?: for me)?', 'what do i (?:still )?(?:have|need)(?: to)? (?:decide|do|answer|approve|look at|sign off)(?: (?:on|today|now))*',
  '(?:is there |do you have |have you got |got |do i have )?(?:anything|something)(?: else)?(?: (?:waiting|pending|open))?(?: for me| to decide| i (?:need|have) to decide)', '(?:is there )?(?:anything|something)(?: else)? (?:waiting|pending)',
  'how many(?: (?:things|decisions|questions|of them|items))?(?: (?:are|do i have|are there|have i got))?(?: (?:waiting|left|open|pending|there|on the list|for me|to decide))+', 'how many (?:do i have|are there|are left)', 'how long is (?:the|my) list',
  '(?:read|show|give|tell)(?: me)? (?:the|my) (?:list|decisions|queue)', 'what(?: s| is| are) (?:the|my) (?:decisions|open decisions|open questions|list)', '(?:let s )?go (?:through|over) (?:the|my) list',
  `(?:(?:còn|đang|giờ|hôm nay|hiện tại) )*(?:có )?(?:gì|cái gì|việc gì|chuyện gì|những gì|những việc gì) (?:(?:đang|còn|nào) )*(?:chờ|đợi|cần)(?: (?:${YOU}))?(?: (?:không|vậy|thế|quyết|quyết định|duyệt|trả lời|làm|nữa))*`,
  `(?:(?:còn|đang) )*có (?:gì|việc gì|cái gì|chuyện gì) cho (?:${YOU})(?: (?:không|vậy|nữa))*`, `(?:em|chief) (?:(?:đang|còn) )*(?:có|cần) gì(?: (?:cho|ở|từ))?(?: (?:${YOU}))?(?: (?:không|vậy|nữa))*`,
  `(?:còn|có|đang có)(?: tất cả)? (?:bao nhiêu|mấy) (?:việc|cái|vụ|câu|thứ|quyết định)(?: (?:đang|còn|cần|chờ|đợi|nữa|vậy|không|${YOU}))*`, '(?:đọc|cho xem|xem) danh sách(?: (?:đi|coi|xem|nào))*', 'danh sách (?:có|gồm|còn) (?:gì|những gì)', `đang (?:chờ|đợi) (?:${YOU} )?(?:gì|cái gì|những gì)(?: vậy)?`,
  // "What do you need me for?", of Chief and of the agents alike.
  `what(?: (?:answers?|decisions?|input))? (?:do|does) (?:you|they|(?:(?:the|my|our|all the|all my) )?(?:team|agents|others|everybody|everyone)) (?:still )?(?:need|want)(?: from)? me(?: (?:for|to (?:do|decide|answer|approve|say|look at|sign off)))?(?: (?:right now|now|today|tonight|first|next))*`,
  `(?:(?:em|chief|cả đội|cả nhóm|tụi nó|mấy đứa|(?:các |mấy )?agent) )?(?:(?:đang|còn) )*cần (?:${YOU}) (?:(?:quyết định|quyết|duyệt|làm|trả lời) )?(?:gì|cái gì|việc gì)(?: (?:vậy|thế|không|nữa|bây giờ|hôm nay))*`,
].join('|'))
const isWhatWaits = (said: string): boolean => shortOf(said) === 'needs' || WAITING.test(plain(said).replace(/(?<=^| )(\S+)(?: \1)+(?= |$)/gu, '$1').replace(/^(?:(?:hey|hi|ok|okay|chief|em ơi|chief ơi|so|well|um|uh) )+/u, '').replace(/(?: (?:please|chief|ạ|nhỉ|em|nhé))+$/u, ''))
/** They ask what waits for them, once, or in two ways in one breath, with a word said twice (2026-12-30). */
export const asksWhatWaits = (said: string): boolean => { const all = said.split(/(?<=[.!?…])\s+/u).filter((one) => plain(one) !== ''); return all.length > 0 && all.every(isWhatWaits) }

// ── Naming ────────────────────────────────────────────────────────────────────────────────────────────

/** One thing in the two languages, and what else people call it: a list is in the words of its agents, and they speak both. */
const SAME = [
  'lamp light đèn', 'camera cam máy_ảnh', 'price pricing cost giá', 'arm tay cánh_tay', 'voice sound audio giọng tiếng âm_thanh', 'music song nhạc', 'page trang', 'site website web trang_web', 'button nút', 'colour color màu', 'mail email thư', 'menu thực_đơn', 'photo picture image ảnh hình',
  'text wording copy chữ', 'name tên', 'number số', 'shop store cửa_hàng tiệm', 'order đơn đơn_hàng', 'customer client khách khách_hàng', 'payment pay thanh_toán', 'invoice bill hoá_đơn hóa_đơn', 'plan kế_hoạch', 'launch release ra_mắt phát_hành', 'test thử kiểm_tra', 'server máy_chủ',
  'computer machine mac máy máy_tính', 'disk storage drive ổ_đĩa ổ_cứng', 'phone điện_thoại', 'app ứng_dụng', 'screen display màn_hình', 'battery pin', 'key khoá khóa', 'login signin đăng_nhập', 'account tài_khoản', 'report báo_cáo', 'contract hợp_đồng', 'delivery shipping giao_hàng',
  'stock kho hàng_tồn', 'data dữ_liệu', 'backup sao_lưu', 'message tin_nhắn', 'docs document documents tài_liệu', 'budget ngân_sách', 'limit giới_hạn hạn_mức', 'update cập_nhật', 'meeting họp', 'schedule calendar lịch', 'speaker loa', 'mic microphone micro mi_cờ_rô', 'video phim clip', 'table bảng', 'form biểu_mẫu', 'network wifi mạng', 'noise tiếng_ồn', 'file files tệp',
].map((line) => new Set(line.split(' ')))
const PHRASES = SAME.flatMap((words) => [...words]).filter((word) => word.includes('_')).map((word) => word.replace(/_/g, ' ')).sort((a, b) => b.length - a.length)

const stem = (word: string): string => word.replace(/(?<=[a-z]{3})(?:ing|ed|es|s|e)$/, '')
const bare = (word: string): string => word.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'd')
/** The words of [text] that can name something: numbers as digits, and a phrase of two words that is one thing as one. */
const words = (text: string): string[] => PHRASES.reduce((said, phrase) => said.replaceAll(` ${phrase} `, ` ${phrase.replace(/ /g, '_')} `), ` ${plain(text)} `)
  .trim().split(' ').filter(Boolean).map((word) => { const n = NUMBERS.get(word); return n === undefined ? word : String(n) })
/** Which of them a word is, by what it begins with. */
const THINGS = new Map<string, number[]>()
for (const [i, same] of SAME.entries()) for (const word of same) for (const form of new Set([word, stem(word)])) THINGS.set(form, [...THINGS.get(form) ?? [], i])
const thingsOf = (word: string): number[] => [...THINGS.get(word) ?? [], ...THINGS.get(stem(word)) ?? []]

/** Words of their own, one letter from many others: "ship" is no "shop", and "text" no "test". */
const NOT_HEARD = new Set('ship stop send sell call hold keep drop text some come make take more move here there them then than than what when with that this work wait want need good best last lost late'.split(' '))
/** Of these alone nobody can tell which: "the old one". */
const VAGUE = new Set('old new other same big small good bad best long short more less next last right wrong only some any every no not it cũ mới khác to nhỏ đó này'.split(' '))
/** So near in letters or in sound a word was heard as another: "bottom" is "button", and "send" is no "Site". */
const HEARD = 0.74
/** How well [word] is one of [known]: 3 as it is, 2 in the other language or as a transcriber writes it, 0 not at all. */
function fits(word: string, known: readonly string[]): number {
  if (known.some((one) => one === word || (word.length > 2 && stem(one) === stem(word)))) return 3
  if (/\d/.test(word)) return 0
  const things = thingsOf(word)
  return known.some((one) => (things.length > 0 && thingsOf(one).some((thing) => things.includes(thing))) || (word.length >= 3 && bare(one) === bare(word))
    || (word.length >= 4 && one.length >= 4 && Math.abs(word.length - one.length) <= 2 && !NOT_HEARD.has(word) && common(word, one) >= 0.7 && soundsNear(word, one) >= HEARD)) ? 2 : 0
}
/** How many of their letters two words share: "pushed" sounds like "budget" by its consonants alone. */
function common(a: string, b: string): number {
  const left = [...b]
  for (const letter of a) { const at = left.indexOf(letter); if (at >= 0) left.splice(at, 1) }
  return (b.length - left.length) / Math.max(a.length, b.length)
}

/** The rows as they may be named. A word is looked up in all of them once, however a sentence is cut. */
class Names {
  private readonly all: Array<{ row: Waits; topic: string[]; agent: string[]; about: string[] }>
  private readonly known = new Map<string, Array<{ by: number; isAsked: boolean }>>()

  constructor(rows: readonly Waits[]) {
    this.all = rows.map((row) => ({ row, topic: words(row.topic).filter((word) => !SMALL.has(word)), agent: words(row.agent), about: words(`${row.said ?? ''} ${row.question ?? ''} ${(row.options ?? []).join(' ')}`).filter((word) => word.length > 3 && content(word).length > 0).map(stem) }))
  }

  private of(word: string): Array<{ by: number; isAsked: boolean }> {
    const had = this.known.get(word)
    if (had) return had
    const found = this.all.map(({ topic, agent, about }) => ({ by: fits(word, topic) * 100 || fits(word, agent) * 10, isAsked: about.includes(stem(word)) }))
    this.known.set(word, found)
    return found
  }

  /** Those that [phrase] names best, all of its words: by topic before by agent, and in "the one about Europe" by what is
   *  asked. With a word that names nothing, only what sounds like the whole of it: "bottom edge" is the button edge. */
  find(phrase: readonly string[], isAbout: boolean): { rows: string[]; byAgent?: true } {
    const by = phrase.map((word) => this.of(word))
    const scored = this.all.map(({ row }, i) => ({ row, each: by.map((of) => of[i].by || (isAbout && of[i].isAsked ? 1 : 0)) })).filter(({ each }) => each.every((score) => score > 0)).map(({ row, each }) => ({ row, score: each.reduce((sum, score) => sum + score, 0) }))
    const best = Math.max(0, ...scored.map(({ score }) => score))
    if (best) return { rows: scored.filter(({ score }) => score === best).map(({ row }) => row.id), ...(best < 100 && best >= 10 && { byAgent: true as const }) }
    const said = phrase.join(' '), size = phrase.join('').length
    const nearTo = (name: string, its: readonly string[]): number => (size >= 7 && Math.abs(size - its.join('').length) <= size * 0.2 && Math.abs(phrase.length - its.length) <= 1 && common(phrase.join(''), its.join('')) >= 0.7 ? soundsNear(said, name) : 0)
    const near = this.all.map(({ row, topic, agent }) => ({ row, near: Math.max(nearTo(row.topic, topic), nearTo(row.agent, agent)) })).sort((a, b) => b.near - a.near)
    return { rows: near.length && near[0].near >= HEARD && near[0].near - (near[1]?.near ?? 0) >= 0.1 ? [near[0].row.id] : [] }
  }

  /** Several said in a row with nothing between them, each by its whole topic: "radio photo ladder price". Else none: "the phone
   *  shop" is no phone and no shop. */
  inARow(phrase: readonly string[]): string[] {
    const ids: string[] = []
    for (let at = 0; at < phrase.length;) {
      const size = [4, 3, 2, 1].find((many) => {
        const { rows, byAgent } = at + many <= phrase.length ? this.find(phrase.slice(at, at + many), false) : { rows: [], byAgent: undefined }
        if (rows.length !== 1 || byAgent || this.all.find(({ row }) => row.id === rows[0])!.topic.length !== many) return false
        ids.push(rows[0])
        return true
      })
      if (!size) return []
      at += size
    }
    return ids
  }
}

const peel = (text: string, ...ways: RegExp[]): string => {
  for (let left = text; ; text = left) {
    for (const way of ways) left = left.replace(way, ' ').replace(/ +/g, ' ').trim()
    if (left === text) return left
  }
}

/** The row, or the rows, at a place: "the second one", "the first two", "number three", "cái cuối". [from]: in what order. */
function placed(from: readonly string[], text: string): string[] | undefined {
  const said = peel(text, start('the|cái|việc|vụ|câu|mấy cái|number|no|số|numbers'), end('one|ones|of them|please|cái|việc'))
  const at = (n: number): string[] => (n >= 1 && n <= from.length ? [from[n - 1]] : [])
  const nth = NTH.findIndex((one) => whole(one).test(said))
  if (nth >= 0) return at(nth + 1)
  if (whole('last|very last|bottom|cuối|cuối cùng|chót').test(said)) return from.length ? [from.at(-1)!] : []
  const few = new RegExp(`^(?:(?:first|top) (${N})|(${N}) (?:cái |việc |vụ )?(?:đầu|đầu tiên))$`, 'u').exec(said)
  if (few) return from.slice(0, numberIn(few[1] ?? few[2]))
  const last = new RegExp(`^(?:last (${N})|(${N}) (?:cái |việc |vụ )?(?:cuối|cuối cùng))$`, 'u').exec(said)
  if (last) return from.slice(-(numberIn(last[1] ?? last[2]) ?? 1))
  return new RegExp(`(?:^| )(?:number ${N}|no \\d+|số ${N})$`, 'u').test(text) ? at(numberIn(text.split(' ').at(-1)!) ?? 0) : undefined
}

/** What a list of names comes to. `which`: one of them fits several. Null: a word in it names nothing. */
type Found = { ids: string[]; rest?: true; isByAgent?: true } | { which: string[]; isByAgent?: true } | null

/** Those that are named in [text], in the order they are said; one said to be first, first. */
function namesIn(text: string, names: Names, { from, others, unasked, canPlace }: { from: readonly string[]; others: readonly string[]; unasked: readonly string[]; canPlace: boolean }): Found {
  const ids: string[] = []
  let rest: true | undefined, isByAgent: true | undefined, which: string[] | undefined
  const flat = peel(text.split(/[,;.!?…]+/).map(plain).filter(Boolean).join(' | '), LEAD)
  // "The button before the phone", "the phone after the button".
  const before = /^(.+?) (?:before|trước khi|rồi mới tới) (.+)$/u.exec(flat), after = /^(.+?) (?:after|sau khi) (.+)$/u.exec(flat)
  const parts = before ? [before[1], before[2]] : after ? [after[2], after[1]] : flat.replace(AND, ' | ').split('|').map((part) => part.trim())
  // "One and three": places, where each of them is a number.
  const areNumbers = parts.length > 1 && parts.every((part) => numberIn(part) !== undefined)
  for (const part of parts) {
    const isFirst = parts.length > 1 && end('first|trước|trước tiên|trước đi|đầu tiên').test(part)
    const said = peel(part, LEAD, TAIL)
    const add = (some: readonly string[]): void => { const more = some.filter((id) => !ids.includes(id)); if (isFirst) ids.unshift(...more); else ids.push(...more) }
    const place = canPlace ? (areNumbers ? placed(from, `number ${part}`) : placed(from, part) ?? placed(from, said)) : undefined
    if (place) { if (!place.length) return null; add(place); continue }
    if (!said) continue
    // Of those that were not named here, where some were; "the other two" only where there are two.
    const few = new RegExp(`^(?:the )?other (${N})(?: ones)?$|^(${N}) (?:cái|việc|vụ) (?:kia|còn lại|khác)$`, 'u').exec(said), more = [ids.length ? from.filter((id) => !ids.includes(id)) : [], ids.length ? unasked.filter((id) => !ids.includes(id)) : others]
    if (few) { const some = more.find((one) => one.length === numberIn(few[1] ?? few[2])); if (!some) return null; add(some); continue }
    if (whole(REST).test(said)) { rest = true; add(more[1]); continue }
    const isMany = MANY.test(part), isAbout = ABOUT.test(part), tokens = words(peel(said, BEFORE, AFTER)).filter((word) => !SMALL.has(word))
    if (!tokens.length || tokens.every((word) => VAGUE.has(word))) return null
    const found = names.find(tokens, isAbout)
    if (!found.rows.length) {
      const each = names.inARow(tokens)
      if (!each.length) return null
      add(each)
      continue
    }
    if (found.byAgent) isByAgent = true
    if (found.rows.length > 1 && !isMany) { which ??= found.rows; continue }
    add(found.rows)
  }
  if (which) return { which, ...(isByAgent && { isByAgent }) }
  return ids.length ? { ids, ...(rest && { rest }), ...(isByAgent && { isByAgent }) } : null
}

// ── When ──────────────────────────────────────────────────────────────────────────────────────────────

const DAYS = ['sunday chủ_nhật', 'monday thứ_hai', 'tuesday thứ_ba', 'wednesday thứ_tư', 'thursday thứ_năm', 'friday thứ_sáu', 'saturday thứ_bảy'].map((names) => names.replaceAll('_', '\u00a0').split(' ').map((name) => name.replace('\u00a0', ' ')))
const WHEN = new RegExp(`(?:^| )(?:(?:until|till|for|to|on|at|by|đến|tới|cho đến|vào|lúc|để|qua|sang|dời qua|dời sang|dời đến|hoãn đến|hoãn tới) )*(?:${[
  `(?:(?:the )?day after tomorrow|tomorrow|tonight|(?:this|next|in the) (?:morning|afternoon|evening|week|weekend|month)|the weekend|(?:next |this )?(?:${DAYS.map(([en]) => en).join('|')})|(?:in|after) (?:a|an|half an|a few|a couple of|${N}) (?:minutes?|hours?|days?|weeks?)|(?:sáng|trưa|chiều|tối) (?:mai|nay|mốt)|ngày (?:mai|mốt|kia)|mai|tuần sau|tuần tới|cuối tuần|tháng sau|(?:${DAYS.map(([, vi]) => vi).join('|')})(?: tuần (?:sau|tới))?|${N} (?:phút|tiếng|giờ|ngày|tuần) nữa)(?: (?:morning|afternoon|evening|night|sáng|trưa|chiều|tối))?(?: (?:at|lúc|vào lúc))?(?: ${N}(?: \\d\\d)?(?: (?:am|pm|a m|p m|o clock|giờ))?(?: (?:sáng|chiều|tối))?)?`,
  `at ${N}(?: (?:am|pm|a m|p m|o clock))?|lúc ${N} giờ(?: (?:sáng|chiều|tối))?`, 'later(?: today| on)?|another time|some other time|để sau|lát nữa|chút nữa|khi khác|lúc khác|sau',
].join('|')})(?= |$)`, 'u')
const LATER = whole('(?:(?:until|to|để) )?(?:later(?: today| on)?|another time|some other time|để sau|lát nữa|chút nữa|khi khác|lúc khác|sau)')
/** Until when, and [text] without it. Undefined: they name no time. `isDay`: they said when, and not only "later". */
function untilIn(text: string, now: number): { until: number; left: string; isDay?: true } | undefined {
  const found = WHEN.exec(text)
  if (!found) return undefined
  const said = found[0].trim(), left = text.replace(WHEN, ' ').replace(/ +/g, ' ').trim()
  if (LATER.test(said)) return { until: now + LATER_MS, left }
  const until = timeIn(said, now)
  return until === undefined ? undefined : { until, left, isDay: true }
}
/** Said of the work itself: "launch the beta on Friday" is no word on when to ask about it, and was answered as if it were set. */
const WORK = 'launch|ship|send|move|push|publish|deploy|release|start|stop|pause|hold|delay|postpone|cancel|delete|remove|finish|build|make|fix|test|run|change|update|write|schedule|merge|close|cut|add|replace|reset|restart|share|sign|print|order|buy|pay|turn|set|raise|lower'
const OF_IT = '(?:the|a|an|my|our|this|that|it|them)', KINDLY = '(?:(?:let s|let us|please|can you|could you|can we|could we|we can|we could|we should|we ll|i ll|just|and|then|but|so|ok|okay|i want to|i d like to|i would like to|we want to) )*'
const OF_THE_WORK = start(`${KINDLY}(?:${WORK}) ${OF_IT}`), WORK_WITH_A_DAY = start(`${KINDLY}(?:${WORK}|do|open|take|handle) ${OF_IT}`)
/** In Vietnamese a verb of the work and its name are the same words, so what is put off has to be said to be. */
const LEAVES_IT = inside('để|gác|nhắc|hỏi lại|hỏi')
const PUT_OFF = start('(?:(?:let s|please|can you|could you|can we|we can|we ll|i ll|just|and|then|but|i want to|i d like to|để|cho|thì|nhưng) )*(?:do|put off|put|postpone|push|push back|move|save|keep|leave|hold|delay|remind me of|remind me about|ask me about|ask me|bring me|bring back|bring up|bring|come back to|get to|deal with|handle|take|see|để|dời|hoãn|gác|giữ|làm|xem|nhắc|nhắc lại|hỏi lại|tính)')
const OFF = end('can wait|can be done|have to wait|has to wait|off|back|over|aside|again|đi|nhé|nha|ạ|(?<!còn )lại|hãy|hẵng|làm|tính|xem|hỏi|please|then|thanks|okay|ok')

// ── A pick ────────────────────────────────────────────────────────────────────────────────────────────

/** Whether [text] can answer what they were [asked]: then it is that, whatever it names in the list. */
function answers(asked: NonNullable<Before['asked']>, text: string): boolean {
  if (understood(asked, text) !== undefined || misheard(asked.options, text) !== undefined) return true
  const said = plain(text)
  if (/^(?:yes|yeah|yep|no|nope|nah|ok|okay|sure|có|không|ừ|được|đồng ý|duyệt|đừng)(?= )/u.test(said) && !LEAVE.test(said)) return true
  // A word of an option decides, also where they say more than it.
  const options = new Set(content(asked.options.join(' ')))
  return content(text).some((word) => options.has(word))
}

/** Which of [rows], as they are in DECISIONS, they pick with [said], or what they want of them. Null: something else was said. */
export function pick(said: string, rows: readonly Waits[], before: Before, now: number): Picked | null {
  if (asksWhatWaits(said)) return { all: true }
  // "Cái thứ hai" is the second one, and "thứ hai" is Monday.
  said = said.normalize('NFC').replace(/(cái|việc|vụ|câu) thứ (hai|ba|tư|năm|sáu|bảy)/giu, (_, what: string, nth: string) => `${what} số ${nth.toLowerCase() === 'tư' ? 'bốn' : nth}`)
  const text = plain(said)
  if (!text || text.split(' ').length > LONGEST || !rows.length || COMMAND.test(text)) return null
  if ([doubts, asksBackground, asksPicture, asksOptions, asksDecided, asksStatus].some((asks) => asks(said)) && !/^(?:what|how) about /.test(text)) return null
  const ids = rows.map(({ id }) => id), here = (some: readonly string[]): string[] => some.filter((id) => ids.includes(id))
  const offered = here(before.offered ?? []), queue = here(before.queue)
  // The list, or whether some can wait, was said last: what was asked before that is not what they answer.
  const asked = offered.length || before.about ? undefined : before.asked
  if (asked && answers(asked, said)) return null
  if (NEXT_ONE.test(text)) return { next: true }
  if (shortOf(said) === 'skip' || THIS_ONE.test(text)) return asked ? { skip: [asked.id] } : null

  const known = new Names(rows), isListed = ON_LIST.test(text), from = offered.length && !isListed ? offered : ids
  /** "The rest": what was not named to them, is not asked and not picked; or, with nothing else left, what they picked. */
  const unasked = ids.filter((id) => id !== before.asked?.id), left = unasked.filter((id) => !offered.includes(id) && !queue.includes(id))
  const others = left.length ? left : queue.length ? queue : unasked
  const canPlace = !asked || isListed
  const names = (phrase: string): Found => {
    const found = namesIn(phrase.replace(/\s+(?:on|in|of|from) (?:the|my) (?:list|screen)|\s+(?:trong danh sách|trên màn hình)/giu, ''), known, { from, others, unasked, canPlace })
    // What they were asked is not picked again; and a name that is a word of the question may be its answer.
    if (!found || !asked || 'which' in found) return found
    const about = new Set(content(asked.spoken)), isApart = found.ids.every((id) => { const row = rows.find((one) => one.id === id)!; return content(`${row.topic} ${row.agent}`).some((word) => !about.has(word)) })
    return isApart && !(found.ids.length === 1 && found.ids[0] === asked.id) ? found : null
  }
  const every = (phrase: string): string[] | undefined => {
    const what = peel(phrase, LEAD, TAIL)
    if (offered.length && whole(TOGETHER).test(what)) return offered.length === (/two|both|hai/.test(what) ? 2 : 3) ? offered : undefined
    // By itself, "all of them" is all of whatever was spoken of last.
    return whole(EVERY).test(what) && (offered.length || (!asked && /(?:^| )(?:list|decisions|danh sách)(?= |$)/u.test(what)) || (!asked && what !== phrase && LEAD.test(phrase))) ? ids : undefined
  }

  const about = here(before.about?.ids ?? [])
  if (about.length) {
    const when = untilIn(text, now), until = before.about!.until
    if (when?.isDay && !peel(when.left, PUT_OFF, OFF, RATHER)) return { later: about, until: when.until }
    if (until !== undefined) {
      if (isPlainYes(said)) return { later: about, until }
      // "Yes, but not the button", "keep the button".
      const out = BUT.exec(text)?.[3] ?? (LEAVE.test(text) || KEEP.test(text) ? peel(text, LEAVE, KEEP) : undefined), found = out ? names(out) : null
      if (found) { if ('which' in found) return { which: found.which }; const later = about.filter((id) => !found.ids.includes(id)); return later.length ? { later, until } : null }
    }
  }
  if (offered.length && isPlainYes(said)) return { take: offered }
  if (isNo(said)) return null
  const all = every(text)
  if (all) return { take: [...all] }

  // "The phone now, and the rest tomorrow": what a time is said with is put off, and what is before it is for now.
  const clauses = said.normalize('NFC').split(/[,;.!?…]+|(?<= )(?:and|but|then|và|còn(?! lại)|nhưng|rồi)(?= )/iu).map((clause) => plain(clause)).filter(Boolean)
  const timed = clauses.length > 1 && !untilIn(clauses.slice(0, -1).join(' '), now) ? untilIn(clauses.at(-1)!, now) : undefined
  if (timed && whole(REST).test(peel(timed.left, PUT_OFF, OFF, LEAD, TAIL))) {
    const take = names(clauses.slice(0, -1).join(', '))
    if (take && 'which' in take) return { which: take.which }
    if (take) { const later = unasked.filter((id) => !take.ids.includes(id)); return { take: take.ids, ...(later.length && { later, until: timed.until, rest: true as const }) } }
  }
  const when = untilIn(text, now)
  // "Tonight?", right after what waits was told, put all of it off.
  if (when && asksOnly(said)) return null
  if (when) {
    const what = peel(when.left, PUT_OFF, OFF)
    // By itself "later" is of the talk, and not of the list.
    if (offered.length && (what ? every(what) ?? whole('them|it|these|those|all').test(what) : when.isDay)) return { later: ids, until: when.until }
    const them = every(what)
    if (them) return { later: [...them], until: when.until }
    const found = what ? names(what) : null
    if (found && !('rest' in found) && (tongueOf(said) === 'vi' ? !LEAVES_IT.test(text) : WORK_WITH_A_DAY.test(text))) return null
    if (found) return 'which' in found ? { which: found.which } : { later: found.ids, until: when.until, ...(found.rest && { rest: true as const }) }
    return null
  }

  if (OF_THE_WORK.test(text)) return null
  const but = BUT.exec(text)
  const kept = but ? peel(but[1], LEAD, TAIL) : '', isAllBut = !kept || whole(EVERY).test(kept) || whole('anything|any of them|cái gì|gì cũng').test(kept)
  // "The phone, but the button first" leaves none out.
  if (but && (but[2] !== 'but' || (kept && isAllBut)) && !LEAVE.test(text)) {
    const out = names(but[3])
    if (out) {
      if ('which' in out) return { which: out.which }
      const some = isAllBut ? { ids } : names(but[1])
      if (some && 'which' in some) return { which: some.which }
      if (some) { const take = some.ids.filter((id) => !out.ids.includes(id)); return take.length ? { take } : null }
    }
    return null
  }
  if (LEAVE.test(text) || CAN_WAIT.test(text)) {
    const found = names(peel(text, LEAVE, CAN_WAIT))
    if (found) return 'which' in found ? { which: found.which } : { skip: found.ids }
    if (LEAVE.test(text)) return null
  }
  const found = names(said)
  // An agent's bare name, or a bare "the rest", is a pick only where they were asked which.
  if (!found || (!offered.length && ((found.isByAgent && !WAYS.test(text)) || ('rest' in found && found.ids.length === others.length)))) return null
  if ('which' in found) return { which: found.which }
  return { take: found.ids, ...(found.rest && { rest: true as const }) }
}

/** The one of [rows] that they name, and want to talk about now: "let's do the button edge", "what about the phone prices?" */
export function wantsTopic(rows: readonly Waits[], said: string): string | undefined {
  const got = pick(said, rows, { queue: [] }, 0)
  return got && 'take' in got && got.take.length === 1 && !got.later ? got.take[0] : undefined
}

// ── What is said ──────────────────────────────────────────────────────────────────────────────────────

const upper = (text: string): string => text.replace(/^\p{Ll}/u, (first) => first.toUpperCase())
const list = (names: readonly string[], and: string): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`)
const TEENS = ['thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'], TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']
/** A number as it is said, up to 99. */
export function countSaid(n: number, tongue: Tongue): string {
  if (n > 99) return String(n)
  const unit = n % 10, ten = Math.floor(n / 10)
  if (tongue === 'en') return n <= 12 ? COUNTED[n].split(' ')[0] : n < 20 ? TEENS[n - 13] : `${TENS[ten]}${unit ? `-${COUNTED[unit].split(' ')[0]}` : ''}`
  const one = (digit: number): string => COUNTED[digit].split(' ')[1]
  return n <= 10 ? one(n) : `${ten === 1 ? 'mười' : `${one(ten)} mươi`}${unit ? ` ${unit === 1 && ten > 1 ? 'mốt' : unit === 5 ? 'lăm' : one(unit)}` : ''}`
}

const BIGGER = 'more|less|fewer|better|worse|shorter|longer|faster|slower|cheaper|larger|bigger|smaller|higher|lower|newer|older|quicker|brighter|darker|lighter|warmer|colder|clearer|simpler|safer|easier|earlier|later|closer|wider|narrower|stronger|weaker|harder|softer|louder|quieter|deeper|tighter|smarter|plainer|thinner|thicker|nicer'
/** Words before which no "the" can stand, or that say no thing but what is done or asked: "how to pay", "two buttons", "moving the shop". */
const NO_THE = new RegExp(`^(?:the|a|an|my|your|our|his|her|its|their|this|that|these|those|how|what|when|where|who|why|which|whether|if|no|not|all|both|every|each|any|some|one|two|three|four|five|six|seven|eight|nine|ten|\\d+|to|in|on|at|with|without|for|after|before|by|from|yes|${BIGGER}) |^\\p{L}{2,}ing(?:$| (?:the|a|an|my|your|our|his|her|its|their|this|that|to|in|on|at|with|without|for|from|by|up|out|off|over|again)(?: |$))`, 'iu')
/** More than one: "phone prices", "prices of the button". A "lens" and a "status" are one. */
export const isMany = (topic: string): boolean => { const head = topic.split(/ (?:of|for|in|on|with|to|from|at|by|after|before|and|or) /)[0]; return /(?<![sui])s$/.test(head) && !/(?:^| )(?:gas|lens|canvas|atlas|bias|alias|series)$/i.test(head) }
/** A topic as it stands in a sentence: "the button edge", "phone prices", "shorter answers", "Mac 5", "Site's question". */
export function inWords(topic: string, tongue: Tongue): string {
  // As it is said: "shorter-answers" is two words, and "UTF-8" is one.
  const said = topic.replace(/(?<=\p{Ll})-(?=\p{Ll})/gu, ' ')
  if (tongue === 'vi') return said.replace(/^(.+)['’]s question$/u, 'câu hỏi của $1').replace(/^(.+)['’]s news$/u, 'tin của $1')
  if (/['’]s /.test(said) || /\d$/.test(said)) return said
  const inside = said.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (first) => first.toLowerCase())
  return NO_THE.test(said) || isMany(said) ? inside : `the ${inside}`
}

/** The topic of [row] where that is in the language that is spoken, and else whose question it is: no sentence of theirs is in two languages (2026-12-31). */
export const topicIn = ({ topic, said, agent, question, wrote = question, isTold }: Waits, tongue: Tongue): string => (!isOtherTopic(topic, wrote, tongue) ? topic : said !== undefined && !isOtherTopic(said, undefined, tongue) ? said : `${agent}'s ${isTold ? 'news' : 'question'}`)
/** Of each of [rows], as it stands in a sentence. */
export const topicsSaid = (rows: readonly Waits[], tongue: Tongue): string[] => rows.map((row) => inWords(topicIn(row, tongue), tongue))

/** "Twenty. The phone prices, the button edge and Mac 5 matter most. Which ones?" Up to three are all named. */
export function whatWaits(rows: readonly Waits[], tongue: Tongue): string {
  const names = list(eachOnce(topicsSaid(rows.slice(0, NAMED), tongue)), tongue === 'vi' ? 'và' : 'and'), n = countSaid(rows.length, tongue)
  if (tongue === 'vi') return rows.length <= NAMED ? `Có ${n} việc: ${names}. Cái nào trước?` : `Có ${n} việc. Gấp nhất là ${names}. Cái nào trước?`
  return rows.length <= NAMED ? `${upper(n)}: ${names}. Which one first?` : `${upper(n)}. ${upper(names)} matter most. Which ones?`
}

/** "Three more: the opening speech, the menu layout and the garden image." */
export function moreWaits(rows: readonly Waits[], tongue: Tongue): string {
  const names = list(eachOnce(topicsSaid(rows.slice(0, NAMED), tongue)), tongue === 'vi' ? 'và' : 'and'), n = countSaid(rows.length, tongue)
  if (tongue === 'vi') return rows.length <= NAMED ? `Còn ${n} việc: ${names}.` : `Còn ${n} việc. Gấp nhất là ${names}.`
  return rows.length <= NAMED ? `${upper(n)} more: ${names}.` : `${upper(n)} more. ${upper(names)} matter most.`
}

/** "Site and Docs wait for your word.", and with [isAll] that nobody else is stuck. */
export function stuckSaid(names: readonly string[], isAll: boolean, tongue: Tongue): string {
  const vi = tongue === 'vi', more = names.length - NAMED
  if (!names.length) return vi ? 'Không ai bị kẹt.' : 'Nobody is stuck.'
  const who = list(more > 0 ? [...names.slice(0, NAMED), vi ? `${countSaid(more, 'vi')} agent nữa` : `${countSaid(more, 'en')} more`] : names, vi ? 'và' : 'and')
  if (vi) return `${who} đang chờ quyết.${isAll ? ' Ngoài ra không ai kẹt.' : ''}`
  return `${who} ${names.length === 1 ? 'waits' : 'wait'} for your word.${isAll ? ' Nobody else is stuck.' : ''}`
}

/** Of more they were asked a minute for so many, and those are done with. [left]: how many wait still, and the next is offered. */
export function thoseSaid(some: number, left: number, tongue: Tongue): string {
  if (tongue === 'vi') return `Đã nói xong ${countSaid(some, 'vi')} việc đó.${left ? ` Còn ${countSaid(left, 'vi')} việc nữa. Nghe tiếp nhé?` : ''}`
  return `That covers those ${countSaid(some, 'en')}.${left ? ` ${upper(countSaid(left, 'en'))} more ${left === 1 ? 'is' : 'are'} waiting. Want the next one?` : ''}`
}
/** What is left as it is, where they have had enough. [isIt]: the one that was before them, alone. */
export function leftSaid(n: number, isIt: boolean, tongue: Tongue): string {
  if (n === 1 && isIt) return tongue === 'vi' ? 'Việc đó vẫn để ngỏ nhé.' : "I'll keep that one open."
  return tongue === 'vi' ? `Còn ${countSaid(n, 'vi')} việc đang chờ.` : `${upper(countSaid(n, 'en'))} more ${n === 1 ? 'is' : 'are'} waiting.`
}
/** They stop at the question of [who]: whose it is, as it may have been meant for another agent, and how many [others] wait. [hasSent]: something of
 *  theirs went a moment ago, so only what is open is said. */
export function stillOpenSaid(who: readonly string[], others: number, hasSent: boolean, tongue: Tongue): string {
  const vi = tongue === 'vi', names = list(who, vi ? 'và' : 'and')
  return [hasSent ? '' : vi ? 'Chưa gửi gì.' : 'Nothing sent.', vi ? `${names} vẫn chờ câu trả lời.` : `${names}${/s$/iu.test(names) ? "'" : "'s"} question is still open.`,
    others ? (vi ? `Còn ${countSaid(others, 'vi')} việc khác đang chờ.` : leftSaid(others, false, tongue)) : ''].filter(Boolean).join(' ')
}

/** "Ask you about the other seventeen tomorrow at 9?": said back before many are put off at once. It is the asking that is put
 *  off, and these sentences say so: "the beta launch on Friday at 9" sounded as if the launch were set. */
export function restSaid(n: number, until: number, now: number, tongue: Tongue): string {
  const when = whenSaid(until, now, tongue)
  if (tongue === 'vi') return `${n === 1 ? 'Cái còn lại' : `${upper(countSaid(n, 'vi'))} việc còn lại`}, ${when} hỏi lại nhé?`
  return `Ask you about the other ${n === 1 ? 'one' : countSaid(n, 'en')} ${when}?`
}
/** By name up to three, else with how many. */
function theseSaid(ids: readonly string[], rows: readonly Waits[], tongue: Tongue): string {
  const names = topicsSaid(rows.filter(({ id }) => ids.includes(id)), tongue)
  return names.length <= NAMED ? list(eachOnce(names), tongue === 'vi' ? 'và' : 'and') : tongue === 'vi' ? `cả ${countSaid(names.length, 'vi')} việc` : `all ${countSaid(names.length, 'en')}`
}
/** The same of those they spoke of as all. */
export function laterSaid(later: readonly string[], until: number, rows: readonly Waits[], now: number, tongue: Tongue): string {
  const when = whenSaid(until, now, tongue), these = theseSaid(later, rows, tongue)
  return tongue === 'vi' ? `${upper(these)}, ${when} hỏi lại nhé?` : `Ask you about ${these} ${when}?`
}
/** That it is done, by name, so that one heard wrong is heard. Of none: the time alone. */
export function offSaid(later: readonly string[], until: number, rows: readonly Waits[], now: number, tongue: Tongue): string {
  return thenSaid(until, now, tongue, theseSaid(later, rows, tongue))
}
/** Of those that their words fit alike: "The button edge, or the button voice?" */
export function whichTopicSaid(topics: readonly string[], tongue: Tongue): string {
  const some = topics.slice(0, NAMED).map((topic) => inWords(topic, tongue)), or = tongue === 'vi' ? 'hay' : 'or'
  if (topics.length > NAMED) return tongue === 'vi' ? `Có ${countSaid(topics.length, 'vi')} cái như vậy: ${list(some, 'và')}… Cái nào?` : `${upper(countSaid(topics.length, 'en'))} fit that: ${list(some, 'and')} among them. Which one?`
  return `${upper(some.slice(0, -1).join(', '))}, ${or} ${some.at(-1)}?`
}

/** Their yes to [d] asks something first, "yes, but is it tested?": that is answered, and [d] put to them again. The yes had gone before they knew. What names another
 *  agent, or asks what else waits, is of something else. To an idea of Chief's own it is not: "yes, what does Docs say?" gave it away (2026-12-30). */
export function asksFirst(heard: string, d: Pick<Decision, 'agent' | 'order'>, agents: ChiefAgent[]): boolean {
  const then = askedBehindYes(heard)
  if (then !== undefined && isIdea(d)) return !asksElse(then)
  return then !== undefined && !asksElse(then) && !(asksWhatWaits(then) && !/(?:^| )you(?= |$)/u.test(plain(then))) && !mentioned(agents, then).some((one) => one.score >= NAMES_ONE && one.agent.id !== d.agent)
}
