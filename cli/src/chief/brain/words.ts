/**
 * The words that say nothing by themselves and only stand before what counts: "oh", "so", "hey Chief", "please", "okay". A list that reads a
 * sentence says which kinds of them may stand before its own words, and never which words: there had been sixty-one versions of that, no two alike,
 * and "well, another time" was no later, as that list did not know "well". As in plain() (heard.ts): lower case, one space between.
 */
const KINDS = {
  sounds: 'u+h*m+|u+h+|e+r+m*|e+h+|h+m+|a+h+|o+h+|wow|well|à|ờ+m*|ừm+|ơ|ồ|ủa|ê|này',
  joins: 'and|so|then|but|or|also|now|và|thì|mà|rồi|nên|còn|nhưng|vậy|thế',
  calls: 'chief|hey|hi|yo|chief ơi|em ơi',
  kind: 'please|just|can you|could you|cứ|hãy',
  okays: 'ok|okay|oke|right|alright|all right|good|great|fine|cool|perfect',
  yes: 'yes|yeah|yep|yup|sure|ừ|vâng|dạ|có|được',
  no: 'no|nope|nah|không|thôi',
  /** They stop themselves, or correct it. */
  stops: 'wait|sorry|actually|khoan|đã|nhầm',
  thinks: 'i think|i guess|i say|i said|i d say|i would say|i mean|anyway|honestly',
  /** Before "later" it says why; before anything else it says that they do not know. */
  doubts: 'maybe|i m not sure|not sure|i don t know(?: yet)?|chưa biết',
}
export type Kind = keyof typeof KINDS

/** Any number of these, each with the space behind it. [more]: what only that list lets pass. */
export const led = (kinds: Kind[], more?: string): string => `(?:(?:${[...kinds.map((kind) => KINDS[kind]), ...(more ? [more] : [])].join('|')}) )*`

const IT = '(?:it|that|this|them|those|these|that one|this one)', DAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|tonight|later|next (?:week|month)'
/** They turn down what was just said, and name nothing: "never mind", "no, leave it", "don't bother". "It's not needed any more" is none of these:
 *  that tells something of a thing. "Stop it" may be the very order that was said back to them. */
const DROPS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'stops'], 'you know what|it s fine|that s fine|let s|let us|we can|i d')}(?:${[
  `never ?mind`, `forget (?:about )?${IT}`, '(?:(?:it|that) )?(?:doesn t|does not|didn t) matter', 'no matter', '(?:(?:it|that) (?:s|is|was) )?(?:nothing|not (?:that )?important)', 'no need',
  `(?:leave|skip|drop|scrap|scratch|cancel|undo) ${IT}`, `let ${IT} be`, 'cancel', 'don t bother(?: (?:him|her|them))?', `don t(?: (?:do|send|tell|ask|say)(?: (?:${IT}|him|her))?)?`,
  'bỏ(?: qua)?', 'quên', 'khỏi', 'thôi(?: (?:khỏi|bỏ))?', 'để đó', 'huỷ', 'hủy', 'không cần', 'không có gì', 'không quan trọng',
].join('|')})(?: (?:it|that|then|please|now|for now|for later|for today|alone|as it is|there|really|anyway|any more|chief|thanks|đi|đâu|đã|nữa|nhé|nha|ạ))*$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const drops = (said: string): boolean => DROPS.test(said)

/** A question that puts something forward, or doubts: "should we wait with it?", "what if we skip it?", "isn't it too early?". A yes to what is said to
 *  that is to that. "Can you tell me more" asks. */
const PROPOSES = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'stops'])}(?:(?:can|could|would|will) you (?!(?:please )?(?:tell|say|explain|describe|repeat|remind)(?= ))|(?:can|could|should|shall|would|will|may|might|must) (?!you )|what if|how about|what about|why (?:not|don t|can t|shouldn t|wait)|do (?:we|i|you) (?:have|need|want)|does (?:it|that) (?:have|need) to|sao không|hay (?:là|để)|có nên)`
  + '|(?:^| )(?:wait|hold|later|skip|leave|stop|postpone|delay|cancel|instead|rather|better|worse|too|enough|early|late|not|n t|isn t|aren t|doesn t|won t|don t|wrong|problem|bad|breaks?|broken|risky?|danger(?:ous)?|okay|ok|all right|fine|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|được không|luôn không|nhé|để mai|chờ|đợi|hoãn|khoan|dừng|bỏ)(?= |$)', 'u')
/** "Print it?", "Send it to the shop?": a question by its mark alone. "It is tested?" asks. */
const PUTS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'stops'], 'and|then')}(?!(?:is|are|was|were|am|be|does|did|do|has|have|had|can|could|will|would|shall|should|may|might|must|what|which|who|whom|whose|when|where|why|how|and|or|but|so|if|in|on|at|for|with|from|to|of|by|about|after|before|until|than|as|like|not|also|even|only|just|still|all|both|you|we|i|they|he|she|it|this|that|there|here|s) )\\p{L}+ (?:it|this|that|them|these|those|the|a|an|my|our|all|both|one)(?= |$)`, 'u')
/** [said] as plain() has it (heard.ts). */
export const proposes = (said: string): boolean => PROPOSES.test(said) || PUTS.test(said)

/** They only hold it back, and name nothing: "not yet", "wait with that", "I'd wait until Monday", "don't do it yet", "khoan đã". "Wait" alone is none:
 *  it may be only for Chief. Nor is what they take back with it ("wait, no", "actually, hold that"). */
const HOLDS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'no', 'thinks'], 'wait|sorry|khoan')}(?:${[
  'not (?:just |quite |right )?(?:yet|now)', 'not (?:today|tonight|this (?:week|time))',
  `(?:(?:i d|i would|we should|you should|let s|better|rather) )*(?:(?:wait|hold off|hold on|hold)(?: a (?:bit|moment|while))? (?:(?:with|on) )?${IT}|hold off)(?: (?:until|till) (?:${DAY}))?`,
  `(?:(?:i d|i would|we should|you should|let s|better|rather) )+wait(?: (?:until|till) (?:${DAY}))?`, `wait (?:until|till) (?:${DAY})`,
  `don t(?: (?:do ${IT}|\\p{L}+ ${IT} (?:(?:just|right) )?(?:yet|now)))?`,
  'chưa(?: (?:đâu|vội|nên|phải lúc))?', 'khoan(?: (?:đã|làm|vội))?', 'từ từ(?: đã)?', '(?:đợi|chờ)(?: (?:đã|chút|tí|một chút))?', 'đừng(?: (?:làm(?: vội)?|vội))?', 'để đó(?: đã)?',
].join('|')})(?: (?:for (?:now|the moment|a (?:bit|moment|while))|a (?:bit|moment|while)|yet|then|please|chief|thanks|nhé|nha|đi|đã|ạ))*$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const holdsBack = (said: string): boolean => HOLDS.test(said)

const REST = '(?:(?:the )?(?:rest|others|other (?:ones?|two|three|four|five|things|questions)|remaining (?:ones|things))(?: of (?:it|them|those|these))?)', WHO = '(?:anh|chị|tôi|mình|em)'
/** They have had enough for now, and answer nothing with it: "enough for now", "I have to go", "the rest later". Nothing else is in it: "that's enough
 *  tests, ship it" and "stop the old one" are for an agent. */
const ENDS = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays', 'yes', 'no', 'stops', 'thinks'])}(?:${[
  '(?:(?:that|this|it)(?: s| is) |i(?: ve| have)? had )?(?:quite )?enough(?: (?:already|of (?:that|this|these|those)|for one (?:day|morning|evening)))?',
  `let s (?:(?:stop|pause|end|finish|leave)(?: (?:it|this))? (?:here|there|at that)|(?:stop|pause|finish)(?= (?:for )?(?:now|today|tonight))|take a break|wrap (?:(?:it|this) )?up|call it a day)`,
  '(?:(?:we|i) (?:should|could|can|d better) |i d (?:rather )?)?stop here|stop', '(?:i m|i am|we re|we are) (?:all )?(?:done|finished|through)(?: here)?(?= (?:for )?(?:now|today|tonight))', 'no more(?: (?:questions|decisions|of (?:these|those|this|that)))?(?= (?:for )?(?:now|today|tonight|the moment))',
  '(?:(?:(?:i|we)(?: (?:ve|d|really|just|have|had))* )?(?:have to|got to|gotta|need to|must|should|better) )(?:go|run|leave|head out|dash|get going|be going|be off|be somewhere|get back to work)', '(?:i m|i am) (?:off|leaving|heading out|on my way(?: out)?)',
  '(?:i|we)(?: have| ve got| got| ve) (?:a|an|another|my|this) (?:meeting|call|appointment|interview|class|train|flight)',
  `(?:(?:(?:i|we)(?: (?:ll|will|can|d rather))?|let s|let me) (?:do|look at|see|check|handle|take|finish|answer|get to) )?${REST} (?:can wait|later(?: on)?|(?:an|some )other time|(?:on|from) (?:the|my) (?:screen|pro|list)|myself)`, `(?:let s )?leave ${REST} for (?:later|now|another time)`,
  '(?:let s )?talk (?:to you )?later', '(?:catch|see|talk to) (?:you|ya) later',
  '(?:(?:vậy|thế|nhiêu đó|bấy nhiêu|hôm nay|bây giờ|giờ|tạm)(?: (?:là|vậy|thế))* )*đủ rồi', '(?:(?:hôm nay|vậy) )?(?:tới|đến) đây(?: (?:thôi|là đủ|đủ rồi|là được|đã))+', '(?:(?:mình|ta) )?(?:tạm )?(?:dừng|ngừng|nghỉ)(?: (?:(?:ở|tại) (?:đây|đó)|lại|chút|tay))*',
  '(?:để )?(?:(?:mấy|những|các) (?:cái|việc|chuyện|câu)|phần|việc|cái) (?:kia|còn lại|khác)(?: (?:để|thì|tính|làm|nói|trả lời))* (?:sau|lát nữa|khi khác|lúc khác|bữa khác|hôm khác)', '(?:để )?(?:(?:bữa|hôm|khi|lúc|lần) (?:khác|sau)|(?:lát|chút|tí)(?: nữa)?|(?:sáng |chiều |tối )?mai) (?:mình )?(?:nói |làm |tính )?tiếp',
  `(?:${WHO} )?(?:(?:phải|cần|sắp) )+(?:đi|chạy|về)(?: (?:họp|làm|ăn|đây|có việc|công chuyện))*`, `(?:${WHO} )?đi (?:đây|họp|ăn|làm)`, `(?:${WHO} )?(?:đang |sắp )?có (?:cuộc )?(?:họp|hẹn)`,
].join('|')})(?: (?:(?:for|until) (?:now|today|tonight|the moment|later)|today|tonight|now|right now|soon|already|then|please|chief|thanks|thank you|bye|anyway|guys|everyone|nhé|nha|đã|em|ạ|rồi|thôi|đi|đây|cảm ơn))*$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const saysEnough = (said: string): boolean => ENDS.test(said)
/** Of those words, what a question may be about as well: "Is one lamp enough?" */
export const OF_AN_END: ReadonlySet<string> = new Set('enough stop pause done finished finish end rest others đủ dừng ngừng nghỉ'.split(' '))

/** What they want said to the one that asks, with nobody named: "no" of "tell him no", "yes" of "just say yes". */
const PASSED = new RegExp(`^${led(['sounds', 'joins', 'calls', 'kind', 'okays'])}(?:(?:tell|give|answer|reply|say)(?: (?:to )?(?:him|her|them|it|that one))?(?: (?:that|with|to|a))?|(?:bảo|nói|nhắn|trả lời|đáp)(?: (?:với|cho))?(?: (?:nó|họ|bên đó|bên kia))?(?: (?:là|rằng))?) (.+)$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const passedOn = (said: string): string | undefined => PASSED.exec(said)?.[1]

/** They have time, and want nothing: to "Give me a minute." */
const HAS_TIME = new RegExp(`^${led(['sounds', 'joins', 'calls', 'okays', 'yes', 'no'])}(?:${KINDS.okays}|take (?:your|all the) time(?: you need)?|(?:there s )?no (?:rush|hurry|problem|worries|stress)|not a problem|all good|(?:i ll|i can|i will) wait|i(?: ve| have)? (?:got |have )?time|(?:cứ )?(?:từ từ|thong thả)|không (?:sao|vội|gấp|cần vội)|cứ (?:đọc|làm) đi)(?: (?:chief|then|thanks|please|thôi|nhé|nha|đi|em|mà|đâu))*$`, 'u')
/** [said] as plain() has it (heard.ts). */
export const hasTime = (said: string): boolean => HAS_TIME.test(said)

/** The ways of saying yes and no to what was just asked, as the whole of what they say: each place that asks something knows all of them. */
export const SAYS_YES = 'yes|yeah|yep|yup|ya|sure|sure thing|for sure|of course|certainly|totally|absolutely|definitely|surely|naturally|by all means|ok|okay|oke|alright|all right|fine|(?:that|it) (?:s|is) fine|fine (?:by|with) me|agreed|sounds good|good idea|great idea|có|có chứ|vâng|được|được rồi|được chứ|đồng ý|ok em|nhất trí|tất nhiên(?: rồi)?|dĩ nhiên(?: rồi)?|đương nhiên(?: rồi)?'
export const YES_WORDS = `${SAYS_YES}|please do|do it|do that|go|go ahead|go for it|approve|approved|approve it|let s do it|let s go|i do|duyệt|duyệt đi|chốt|làm đi|làm luôn(?: đi)?|ok đi`
export const NO_WORDS = 'no|nope|nah|no no|no thanks|no thank you|no way|never|not at all|don t|do not|don t do it|please don t|please no|(?:absolutely|definitely|certainly|totally|of course|surely|please) not|(?:i d |i would )?rather not|better not|hold off|not yet'
  + '|không|không không|không nhé|không được|không đâu|dạ không|đừng|đừng làm|chưa|chưa được|chưa(?: được)? đâu|(?:tất nhiên|dĩ nhiên|đương nhiên|tuyệt đối)(?: là)? không'
/** Right after a question a yes, and else no more than "heard". */
export const MERE_OKAYS = 'ok|okay|oke|alright|all right|fine'
/** They like what they hear: a yes to what was put forward, and to a question perhaps one. */
export const GLAD_WORDS = 'perfect|great|good|cool|nice|excellent|awesome|lovely|wonderful|brilliant|fantastic|tốt|tốt lắm|hay|hay đó|tuyệt|tuyệt vời|ngon'
/** Yes or no, and they are not sure of it. */
export const MAYBE_YES = 'i think so|i guess so|i suppose so|i guess|i suppose|probably|probably yes|most likely|chắc vậy|chắc có|chắc được', MAYBE_NO = 'not really|i don t think so|i guess not|i suppose not|probably not|i think not|chắc không|chắc là không'

/** Before the name of a thing. What stands before these is what is done with it: "hang the lamp up?" */
export const BEFORE_A_THING: ReadonlySet<string> = new Set('the a an my our your their his her its this that these those more some any all both another cái con các những mấy chiếc'.split(' '))
/** And what comes after its name: where, when, or that it is asked. */
export const AFTER_A_THING: ReadonlySet<string> = new Set(('inside outside under without about between through onto into than per via during against near next first last again too also up down it them everyone everybody '
  + 'không nhé chưa luôn hôm nay mai lên xuống sang vào ra cho với ở tại trong trên hay hoặc rồi đi nha').split(' '))
/** What an agent, or Chief, is told to do. */
export const DOES_EN: ReadonlySet<string> = new Set(('stop wait hold pause start restart resume continue go keep carry finish complete end close open run rerun build rebuild test check recheck verify fix repair change update upgrade use try make write rewrite read send resend ship merge push pull commit deploy publish post release launch roll revert undo redo delete remove drop clean clear add '
  + 'create move copy rename replace set reset turn switch put take leave look find search show give get bring call answer reply respond wrap slow speed hurry rest sleep quit cancel skip ignore remember save download upload install print order buy pay review refactor split join link cut shorten translate draft design draw play record watch follow focus work '
  + 'prepare plan schedule postpone delay double increase decrease lower raise limit block allow disable enable explain describe summarize list count measure compare pick choose stay avoid').split(' '))
/** What is done with a thing, in Vietnamese: it stands right before the name. */
export const DOES_VI: ReadonlySet<string> = new Set('gửi in đăng đổi sửa xoá xóa mở đóng chạy thêm bớt giữ bỏ dùng làm viết tạo chọn lấy đặt gộp đẩy cài tải thử dừng treo mua bán duyệt có nên cần được phải muốn để'.split(' '))

/** What only a talk has, and hardly a thing that an agent makes: with one of these "is this recorded?" is of what they say here. */
const OF_A_TALK = /(?:^| )(say|said|voice|words|conversation|talk|chat|recorded|recordings?|records?|hears?|listens?|listening|audio|sound|private|confidential|ghi âm|thu âm|giọng|lời|tiếng|riêng tư|bảo mật|nghe)(?= |$)/gu
/** Those of them in [said], which is as plain() has it (heard.ts). */
export const ofATalk = (said: string): string[] => [...said.matchAll(OF_A_TALK)].map(([, word]) => word!)

/** What people say all day. An agent may be called so: "Later", "fix", "1". */
const EVERYDAY = new Set(('yes yeah yep yup no nope nah ok okay sure right good great fine cool perfect thanks hi hello hey now later soon today tonight tomorrow yesterday morning evening night week month next last first second third then again back more less '
  + 'stop go start wait hold pause resume restart open close fix test try run build make do done finish help please new old this that it all none both other another up down on off in out here there work call send show tell ask say talk look see read write check '
  + 'change move add remove delete cut drop keep leave take give get set put use let play merge deploy ship launch update clean '
  + 'có không ừ vâng dạ được rồi thôi đi mở đóng dừng chờ đợi sửa thử chạy làm gửi xong sau mai nay tiếp xem đọc viết').split(' '))
/** [name], in small letters and with numbers as digits, is a word like any other. */
export const isEveryday = (name: string): boolean => EVERYDAY.has(name) || /^\d{1,3}$/.test(name)
