/**
 * "Yep, that one is for Shop.", "Đúng rồi, gửi cho Cau đi.": a yes with the agent's name anywhere in it. Beside the yes and the name, written as @, it has
 * only words that say nothing of their own. One that does, a day, another agent, "but", "already", makes it an order, or somebody else's talk.
 */
const YES = 'yes|yeah|yea|yep|yup|aye|sure(?: thing)?|for sure|by all means|let s do it|let s go|go on|that works|(?:ok|okay|oke|okie)(?: rồi)?|absolutely|definitely|certainly|of course|agreed|i agree|i approve|approved?|i confirm|confirmed|correct|exactly|indeed|alright|all right|please do|do it|do that|go ahead|go for it|good to go|sounds (?:good|great|fine|right)|works for me|fine by me|why not|no problem'
  + '|(?:that|it) (?:s|is) (?:right|correct|true|a yes|fine|ok|okay|good|it)|i m (?:fine|ok|okay|good|happy) with (?:it|that|this)|m+ ?h+m+|u+h+ h+u+h+'
  + '|ừ+m*|ừa|vâng|dạ|có|được(?: rồi)?|đúng(?: rồi| vậy| thế)?|phải rồi|chuẩn(?: rồi)?|chính xác|đồng ý|nhất trí|duyệt|chốt|xác nhận|hợp lý|không sao|ổn(?: rồi)?|làm đi|làm luôn'
/** Taken for a yes where they begin with it: "Shop is good" is none. */
const GLAD = /^(?:(?:oh|ah|à|ồ) )?(?:perfect|great|good|fine|excellent|lovely|tốt|tuyệt|tuyệt vời|hay)(?= )/u
const EMPTY = 'please|thanks|thank|you|then|now|just|only|so|and|chief|oh|ah|well|uh|um|right|it|that|this|them|one|s|is|m|d|the|a|an|for|to|with|by|of|from|i|we|me|my|can|may|should|could|would|will|go|goes|going|gets|do|does|be|want|mean|meant|say|what|very|much|good|fine|great'
  + '|em|anh|chị|tôi|mình|nhé|nha|nhá|đi|ạ|luôn|đó|đấy|này|ấy|thì|vậy|thế|nào|nghen|hen|liền|ngay|cảm|ơn|giúp|giùm|hộ|ờ|à|phải|cứ|là|cái|việc|tin|câu|nó|của|cho|với|theo|để|nói|muốn|làm|lo|bên|phía|như'
const IT = '(?:it|that|this|them|one|the|along|on|over|off|through|out|please|now|right|away)', GO = '(?:go(?: ahead)?(?: (?:for|with|on with))?|do|have|get|take|start|proceed|know|be)(?: (?:it|that|this|one|so|then|now|please))*'
const IT_VI = '(?:nó|cái|đó|này|ấy|việc|tin|câu|đi|luôn|giúp|giùm|hộ|dùm)', DO_VI = '(?:cứ |được )?(?:làm|lo|tiến hành|triển khai)(?: (?:đi|luôn|vậy|thế|như|việc|cái|đó|này|nó|nha|nhé))*'
/** They have it passed on. Behind Chief's offer to do so that is a yes by itself. */
const PASS = `(?:send|pass|hand|forward|give)(?: ${IT})* to @|(?:send|give|hand) @ (?:it|that|this|that one|this one)|(?:tell|ask|message|ping|let) @(?: (?:so|that|yes|ok|okay|(?:to )?${GO}|i (?:said|say) (?:yes|ok|okay|so)|it (?:s|is) (?:a yes|fine|ok|okay)))?`
  + `|(?:gửi|nhắn|chuyển|đưa|báo|nói|bảo|kêu|hỏi|trả lời|giao|nhờ)(?: ${IT_VI})*(?: (?:cho|với|tới|đến|qua|sang))? @(?: (?:${DO_VI}|biết|vậy|thế|(?:là )?(?:được|có|ừ|ok|đồng ý)))?`
/** These have the yes in them. */
const GIVEN = `@ (?:has|gets) (?:my|a|the) (?:yes|ok|okay|go ahead)|tell @ (?:yes|ok|okay|i (?:said|say) yes|it (?:s|is) (?:a yes|fine|ok|okay))|give @ (?:the go(?: ahead)?|my (?:yes|ok|okay)|a yes)|(?:let|have) @ ${GO}|get @ to ${GO}|i (?:want|d like) @ to ${GO}`
  + `|(?:bảo|nói với|nhắn|báo) @ (?:là )?(?:được|có|ừ|ok|đồng ý)|(?:để|cho) @ ${DO_VI}`
/** What the agent may do is no yes of theirs by itself: "Shop can do it". */
const MAY = `@ (?:can|may|should|could|will|to|please) ${GO}|@ làm được|@ ${DO_VI}`
/** They do it themselves, or somebody else does: "I'll tell Shop." */
const SELF = /(?:^| )(?:let me|let s|let us|(?:i|we|he|she|they)(?: just)? (?:ll|will|can|could|should|may|might|must|have to|need to)|để (?:anh|em|chị|tôi|mình))(?= )/u
/** Cut off in the middle, a word of their own to that agent, or the thing that it is called after, or a question with no mark: "tell Shop to", "tell Shop thanks", "I want to shop", "can Shop do it". */
const ELSE = /(?: (?:to|for|the|a|and|with|of|from|là|nói với|cho|của|để|nói))$|(?:^| )(?:(?:tell|bảo|nhắn|nói với) @ (?:thanks|thank you|cảm ơn)|(?:want|like|going) to @)(?= |$)|^(?:can|could|may|should|will|would|is|does|did) @/u
/** To a private one: the words that open it. */
const READ = '(?:go on|(?:let me|i want to|i d like to) hear (?:it|that|@|the @ one|the one from @)|let s hear(?: (?:it|that|from|@|s|one|the))*|(?:tell me )?what(?: (?:s|is|does|did|do|was|it|that|the|one|for|from|about|to|@|say|says|saying|said|ask|asks|asking|asked|want|wants|wanted|need|needs|have|has|got|question|message))+|tell me(?: (?:it|about|@|s|the|one|that|from))*|read(?: (?:me|it|that|this|one|the|message|question|from|of|s|@|out|loud|aloud|to|for))*|(?:đọc|mở)(?: (?:nó|cái|đó|này|ấy|tin|câu|của|@|đi|lên|ra|to|nghe|xem|thử|cho|tôi|anh|em|chị|mình))*|cho (?:tôi|anh|chị|mình|em) nghe|cho nghe|nghe(?: (?:đi|thử|xem|luôn|của|cái|tin|@))*|(?:là )?(?:@ )?(?:nói|hỏi|cần|muốn|nhắn|có|kêu|báo) (?:cái )?(?:gì|chi)|(?:có )?(?:chuyện|việc|cái) gì|gì)'
const among = (ways: string): RegExp => new RegExp(`(?:^| )(?:${ways})(?= |$)`, 'gu'), has = (ways: string): RegExp => new RegExp(`(?:^| )(?:${ways})(?= |$)`, 'u')
const [YESES, PASSES, GIVENS, MAYS, READS] = [YES, PASS, GIVEN, MAY, READ].map(among) as [RegExp, RegExp, RegExp, RegExp, RegExp]
const [HAS_YES, HAS_PASS, HAS_GIVEN, HAS_READ] = [YES, PASS, GIVEN, READ].map(has) as [RegExp, RegExp, RegExp, RegExp]
export const asksToHear = (said: string): boolean => HAS_READ.test(said)
/** "Ờ" and "cứ" are a yes where they go on to say whom for; before a name alone "ờ" is a pause for thought. */
const HAS_LOW = /^(?:ờ|cứ)(?= )/u, IS_ROUND = /(?:^| )(?:cho|của|với) @(?= |$)/u
const OFFERS = /(?:^| )(?:tell|ask|send|pass|let) |(?:^| )(?:gửi|nhắn|chuyển|báo|bảo|nói|hỏi) (?:cho |với )?@/u
const SAYS_NOTHING = new Set(EMPTY.split('|'))
/** The words of those ways: none of them is a name that was heard wrong. */
export const WAY_WORDS: ReadonlySet<string> = new Set([YES, EMPTY, PASS, GIVEN, READ].join('|').match(/\p{L}+/gu))

const JOINS = /(?:^| )(?:and|or|then|but|và|hoặc|hay|rồi|nhưng)(?= |$)/u, NOT = /(?:^| )(?:no|not|don t|never|không|đừng|chưa|khỏi|thôi)(?= |$)/u
/** What only repeats what was asked says nothing new: "print it", to "Print it?". Of two things in one question they may want the one that they say. */
const repeats = (does: string | undefined): Set<string> => new Set(does && !JOINS.test(does) && !NOT.test(does) ? does.split(' ').filter((word) => word !== '@') : [])

/** [said]: their words, plain, with @ for the name. [asked]: Chief's, the same way. [does]: what a yes to it does, in its words. */
export function isWayOfYes(said: string, { asked, does, isToRead }: { asked: string; does?: string; isToRead?: boolean }): boolean {
  if (!said.split(' ').includes('@')) return false
  const theirs = isToRead ? said.replace(READS, ' @') : said, own = repeats(does)
  if (SELF.test(theirs) || ELSE.test(theirs)) return false
  // Their yes is what is left of the sentence without what the agent may do, or is to be told.
  const round = theirs.replace(GIVENS, ' @').replace(PASSES, ' @').replace(MAYS, ' @').trim(), isYes = HAS_YES.test(round) || GLAD.test(round) || HAS_GIVEN.test(theirs)
  // "Ờ, Cau cắt đi.", to "Cắt ngắn nhé?".
  const isLow = HAS_LOW.test(theirs) && round.split(' ').some((word) => own.has(word) && !SAYS_NOTHING.has(word))
  if (!isYes && !isLow && !(isToRead ? HAS_READ.test(said) : HAS_PASS.test(theirs) ? HAS_LOW.test(theirs) || OFFERS.test(asked) : HAS_LOW.test(theirs) && IS_ROUND.test(theirs))) return false
  // With no yes of theirs, the same order once more is an order.
  return round.replace(YESES, ' ').replace(GLAD, ' ').split(' ').every((word) => word === '' || word === '@' || SAYS_NOTHING.has(word) || ((isYes || isLow) && own.has(word)))
}
