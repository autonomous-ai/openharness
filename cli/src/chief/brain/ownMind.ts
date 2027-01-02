/** What they lean to, want, chose or said themselves: they know it, or the talk does, and no agent. "Which shape am I leaning toward now?" had gone to Shop, whom they had twice said not
 *  to tell yet (2026-12-31). And whom they do not want told yet: that one gets no question of Chief's own either. */
import type { Exchange } from './brief.js'
import { isQuestion, plain, shares } from './heard.js'
import { literal } from './literal.js'

/** What stands between two marks: "Never mind, tell Shop." says nothing of not telling. Marks are kept. */
const parts = (text: string): string[] => text.split(/(?<=[,.;:!?…–—])\s+|\s+(?:but|nhưng|mà)\s+/iu).filter((one) => /\p{L}/u.test(one))
const all = (...some: string[]): RegExp => new RegExp(some.map((one) => `(?:${one})(?= |$)`).join('|'), 'u')

const ADVERBS = '(?:(?:really|actually|still|just|now|currently|ever|already|even|last|finally|first|again|not|been|always|earlier|mostly) ){0,3}'
const SAME = '(?:choice|preference|favou?rite|opinion|pick|mind|view|decision|wish|idea)(?= (?:now|again|of|for|on|about|there|then|with)|$)'
const BASE = '(?:lean|prefer|want|like|think|say|tell|mention|mean|decide|choose|pick(?! up)|settle|go for|have in mind|make up my mind|change my mind)'
const PAST = '(?:leaned|leant|leaning|preferred|wanted|liked|thought|thinking|said|saying|told|mentioned|meant|decided|chosen|chose|picked(?! up)|settled|gone for|went for|had in mind|made up my mind|changed my mind)'
const ASKED = '(?:what|which|whether|how|where)(?: \\S+){0,3}'
const EN = all(
  `(?:^| )(?:am|was) i ${ADVERBS}(?:leaning|thinking|saying)`, `(?:^| )(?:are|were) we ${ADVERBS}leaning`, `(?:^| )do (?:i|we) ${ADVERBS}(?:lean|prefer)`, `(?:^| )do i ${ADVERBS}(?:want|like|favou?r|think|mean|feel)`,
  `(?:^| )did i ${ADVERBS}${BASE}`, `(?:^| )(?:have|had) i ${ADVERBS}${PAST}`, `(?:^| )would i (?:(?:really|rather|actually) )?(?:lean|prefer|like|want|choose|pick)`, `(?:^| )(?:what|which)(?: \\S+)? ?(?:s|is|was|are|were) my (?:own |last |latest |first |current )?${SAME}`,
  // "Do you remember which one I wanted?", "remind me what I said", and in few words "which one I was leaning to".
  `^(?:(?:chief|so|and|but|okay|ok|please) )*(?:(?:do|can|could|would) you )?(?:still |please )?(?:remember|know|recall|remind me|tell me|say)(?: again)? ${ASKED} i (?:(?:m|am|was|have|ve|had) )?${ADVERBS}(?:${PAST}|want|prefer|like)`,
  `^(?:what|which)(?: \\S+){0,2} i (?:m|am|was) ${ADVERBS}(?:leaning|thinking)`,
)
const I_VI = '(?:tao|tôi|tui|tớ|anh|chị|mình)', OWN = `(?<!(?:của|cái|điều|việc|như|vụ) )${I_VI}`
const BEFORE = '(?:(?:đang|đã|vừa|mới|từng|còn|vẫn|cũng|định|tính|lỡ|thật ra|thực ra|lúc nãy|hồi nãy|lúc trước|bữa trước|hôm qua|hôm trước) ){0,3}', LIKES = '(?:nghiêng|thiên|ưng|thích|khoái|muốn(?! (?:biết|hỏi|xem|coi|nghe))|nghĩ)', DOES = '(?:chọn|quyết|chốt|nói|bảo|dặn|kể|nhắn)', WHICH = '(?:nào|gì|sao|ai|mấy|bao nhiêu)'
const VI = all(
  `(?:^| )${OWN} ${BEFORE}${LIKES}(?: \\S+){0,7}? (?:${WHICH}|hay)`, `(?:^| )${OWN} ${BEFORE}${DOES}(?: \\S+){0,6}? (?:nào|gì|hay)`, `(?:^| )${OWN} ${BEFORE}${DOES}(?: \\S+){0,2}? chưa`, `(?:^| )${OWN} (?:đã )?có ${BEFORE}(?:${LIKES}|${DOES})(?: \\S+){0,6}? (?:không|chưa)`,
  `(?:^| )ý (?:của )?${I_VI} (?:(?:là|về|cái|con|hình|màu|loại|bên|thế) ){0,3}(?:nào|gì|sao)`, `(?:^| )(?:nào|gì) (?:mà )?${I_VI} ${BEFORE}(?:nghiêng|ưng|thích|khoái|muốn|chọn|chốt)(?: (?:nhất|hơn|nhỉ|ấy|vậy|thế)){0,3}$`,
)
/** An agent thinks or knows it there: "Falcon nghĩ tao muốn gì?" is of its mind. "Em biết anh thích hình nào không?" asks Chief. */
const OF_ANOTHER = new RegExp(`(?<!(?:^| )(?:em|chief|mày|có|còn) )(?<=^| )(?:nghĩ|biết|tưởng|hiểu|đoán|nói|báo|bảo) (?:là |rằng )?${I_VI}(?= |$)`, 'u')
/** Whether something can be had, is done, or comes of it, is asked of that: "Mình muốn Falcon dừng lại được không?", "mình chọn cái nào thì nhanh hơn?" */
const OF_THAT = /(?:^| )(?:được không|được chưa|xong chưa|kịp không|thì)(?= |$)/u
/** "If I want squares, how long does it take?" asks for that. */
const LEADS = /^(?:(?:and|so|but) )*(?:if|when|once|since|as|because|nếu|khi|vì|lúc(?! (?:nãy|trước|nào))) /u

/** They ask what they themselves lean to, want, think, chose or said. */
export const asksOwnMind = (text: string): boolean => (isQuestion(text) || /^(?:remind|tell) me\b/iu.test(text.trim())) && parts(text).some((one) => {
  const said = plain(one)
  return !LEADS.test(said) && (EN.test(said) || (!OF_ANOTHER.test(said) && !OF_THAT.test(said.replace(/^(?:thế thì|vậy thì|thì) /u, '')) && VI.test(said)))
})

const escaped = (name: string): string => literal(plain(name))
/** By [said] they themselves have not told [names] something: that is no gap in an answer. "You have not told Shop how many." is one. */
export const saysTheyKeptIt = (said: string, names: readonly string[]): boolean => {
  const who = names.map(escaped).filter(Boolean), whom = [...who, 'it', 'them', 'nobody', 'anybody', 'anyone', 'nó', 'ai'].join('|'), agent = who.length ? `(?<!(?:^| )(?:${who.join('|')}) )` : ''
  const its = new RegExp([
    `(?:^| )you (?:(?:have|had|did|ve|still|just) )*(?:not|never|haven t|hadn t|didn t)(?: (?:yet|really|actually|even))? (?:told|tell|said|say|mentioned|mention)(?: (?:it|that|this|anything|so))?(?: to)? (?:${whom})(?= |$)`,
    `(?:^| )(?:${whom}) (?:hasn t|has not|haven t|have not|wasn t|was not) (?:yet )?been told(?= |$)`,
    `(?:^| )${agent}(?:chưa|không) (?:hề |có )?(?:nói|báo|kể|nhắc)(?: (?:gì|điều đó|chuyện đó|chuyện này))? (?:với|cho|gì với) (?:${whom})(?= |$)`,
  ].join('|'), 'u').exec(plain(said))
  return its !== null && !/(?:^| )(?:how|when|which|what|why|where|who|bao nhiêu|mấy|(?:khi|hôm|ngày|lúc|cái) nào|vì sao)(?= |$)/u.test(its.input.slice(its.index + its[0].length))
}

const ANYONE = '(?:anyone|anybody|any of them|everyone)(?! else)|(?:ai|đứa nào)(?! (?:nữa|khác))'
/** [said] is one part of theirs, plain: it says that [name], or nobody at all, is to hear of it. */
function holds(said: string, name: string): boolean {
  const them = `(?:(?:the|con|thằng|bên|either) )?(?:(?:\\S+ ){1,3}(?:or|and|nor|hay|hoặc|và) )?(?:${name}|${ANYONE})(?! (?:to (?!know)|again))`, THIS = '(?:it|this|that|anything|a word|so)', END = '(?: (?:for now|yet|for today|please|vội|nhé|nha))*$'
  const not = `(?:(?:don t|do not|never|not to|no need to|(?:let s|rather|better|should|must|(?:can|could|would) (?:you|we)(?: please)?) not)(?: (?:you|even|ever|go|and|need to|have to|want to|want you to))*|hold off(?: on)?|wait (?:before(?: you)?|with))`
  return all(
    `(?:^| )${not} (?:tell|telling|ask|asking|message|inform|notify|involve) ${them}`, `(?:^| )${not} (?:tell|mention|say|share|bring|discuss|show|breathe|send|pass)(?: ${THIS})?(?: (?:up|on))? (?:to|with) ${them}`, `(?:^| )${not} (?:send ${them} ${THIS}|write to ${them}${END})`, `(?:^| )${not} let ${them} (?:know|hear|see)`,
    `(?:^| )(?:don t|do not) want ${them} (?:to (?:know|hear|see|be told)|told|asked)`, `(?:^|(?<=^(?:please|just|and|so|let s|can we|could we|can you|could you|can we please|can you please) ))(?:keep|hide) (?:it|this|that|them|all of (?:it|this|that)) (?:away )?from ${them}`, `(?:^| )(?:not a word|nothing)(?: (?:of|about) \\S+)? to ${them}`,
    `(?:^| )leave ${them} out(?: of (?:it|this|that))?${END}`, `(?:^| )${name} (?:(?:does not|doesn t|need not) (?:need to |have to )|should not |shouldn t |must not |mustn t )know`, '(?:^| )(?:tell|ask) (?:nobody|no one)', `(?:^| )(?:keep (?:it|this|that)|(?:it|this|that) stays)(?: \\S+)? (?:between us|to yourself|secret)${END}`,
    `(?:^| )(?:đừng|khoan|khỏi|chớ|không cần|chưa cần|không muốn|chưa muốn)(?: (?:hãy|có|vội|đi))* (?:nói|báo|kể|nhắn|hỏi|nhắc|gửi)(?: (?:gì|hết|(?:chuyện|điều|cái|vụ|việc) (?:này|đó|kia|ấy)))*(?: (?:với|cho))? ${them}`, `(?:^| )(?:đừng|khoan|khỏi|chớ|không muốn|chưa muốn)(?: hãy)?(?: (?:để|cho))+ ${them} (?:biết|hay|nghe|thấy)`,
    `(?:^| )${name} (?:chưa|không) cần (?:biết|hay)`, `(?:^| )giấu (?:chuyện (?:này|đó) với )?${them}`, '(?:^| )giữ (?:kín|bí mật)',
  ).test(said)
}
/** "Do not tell Shop yet" has the form of a question where the ear writes no mark, and "can you not tell Shop yet?" asks for just that. "Why don't you ask Shop?" sets nothing. */
const FORBIDS = /(?:^| )do not (?:tell|ask|mention|say|share|let|send|pass|want)(?= |$)|^(?:(?:please|just|and|so|well|okay|ok|no) )*(?:don t (?!you )|never |đừng |khoan |(?:can|could|would) (?:you|we) (?:please )?(?:not|keep|hide)(?= ))/u
const isAsking = (one: string): boolean => one.trim().endsWith('?') || isQuestion(one)
const LATER = '(?! (?:later|tomorrow|when|once|after|until|sau|mai|khi))'
const REFUSES = /(?:^| )(?:not|never|don t|can t|cannot|đừng|khoan|chưa|không)(?= |$)/u
/** That one may hear of it now, or does already. */
const lifts = (said: string, name: string): boolean => {
  const its = `(?:(?:the|con|bên) )?${name}`, them = `(?:${its}|(?:it|them|everyone|nó|tụi nó)(?=$| now$))`
  return !REFUSES.test(said) && all(
    `(?:^| )(?:you|we) (?:can|may|could|should) (?:now |just |go ahead and )*(?:tell|ask|let) ${them}${LATER}`, `(?:^| )(?:can|may|could|free to) share (?:it|this|that) with ${its}${LATER}`, `(?:^| )feel free to (?:tell|ask) ${them}${LATER}`, `(?:^| )${its} (?:can|may|should) (?:now )?(?:know|hear|be told|be asked)`,
    `(?:^| )go ahead (?:and )?(?:tell|ask|with) ${its}`, `(?:^| )(?:ok|okay|fine|all right|alright) (?:to|if you) (?:tell|ask) ${them}${LATER}`, `(?:^| )(?:tell|let) ${its} (?:now|know|(?:about )?(?:it|that)(?: now)?)`, `^(?:(?:ok|okay|now|so|and|then|please|yes) )*tell ${its}$`,
    `(?:^| )${its} (?:already )?knows(?: (?:now|it|already|about it))?$`, `(?:^| )i (?:ve |have )?(?:already |just )?told ${its}(?! (?:to|about|how|when|what)(?: |$))`,
    `(?:^| )(?:cứ|giờ|được rồi|ok|okay) (?:thì )?(?:cứ )?(?:nói|bảo|báo|hỏi|kể)(?: (?:với|cho))? ${them}`, `(?:^| )(?:nói|báo|hỏi|kể)(?: (?:với|cho))? ${its} (?:đi|được rồi|rồi|luôn)`, `(?:^| )cho ${its} biết (?:đi|được rồi|luôn)`, `(?:^| )${its} biết rồi`,
  ).test(said)
}
/** "Tell Shop I want squares.": what it is told, where that is a thing and no work. */
const toldIt = (said: string, name: string): string => (REFUSES.test(said) ? '' : new RegExp(`(?:^| )(?:tell|let|nói|báo)(?: (?:với|cho))? (?:the |con |bên )?${name} (?!to )(.+)$`, 'u').exec(said)?.[1] ?? '')

/** They want one of these names asked just now, though they order nothing: "Why don't you ask Shop how long it needs?" Not where they ask of the telling itself: "When should we tell Shop?" */
export const wantsItAsked = (said: string, names: readonly string[]): boolean => names.map(escaped).filter(Boolean).some((name) => parts(said).some((one) => {
  const its = plain(one)
  return !((FORBIDS.test(its) || !isAsking(one)) && holds(its, name)) && new RegExp(`${isAsking(one) ? '(?:^| )(?:why don t (?:you|we)|why not|(?:can|could|would|will) you|(?:can|could) we|sao (?:em |mình )?(?:không|chưa))' : '^(?:(?:please|just|and|so|then|okay|ok|let s|i want you to|i d like you to) )*'}(?: (?:please|just|quickly|thử))? ?(?:ask|check with|find out from|${isAsking(one) ? 'tell|' : ''}hỏi)(?: (?:thử|lại))? (?:the |con |bên )?${name}(?= |$)`, 'u').test(its)
}))

/** They said not to tell the agent of these names yet, and have not lifted it since: the last word on it counts, and one of Chief's that it will not. An order that they give it goes all the
 *  same, and lifts nothing unless it tells it the very thing, as an answer of theirs to it may. [others]: what the rest are called, as "Shop Two" is not Shop. [agent]: its id. */
export function isKeptFrom(past: ReadonlyArray<Pick<Exchange, 'heard' | 'said' | 'sent'>>, names: readonly string[], { others = [], agent }: { others?: readonly string[]; agent?: string } = {}): boolean {
  const own = [...new Set(names.map(escaped).filter(Boolean))], longer = others.map(plain).filter((other) => own.some((name) => other !== name && ` ${other} `.includes(` ${name} `)))
  const bare = (text: string): string => longer.reduce((left, one) => ` ${left} `.replaceAll(` ${one} `, ' @ ').trim(), plain(text)), told: string[] = []
  for (const { heard, said, sent } of past.toReversed()) {
    const theirs = parts(heard), says = theirs.map(bare)
    const bars = theirs.some((one, i) => (FORBIDS.test(says[i]!) || !isAsking(one)) && own.some((name) => holds(says[i]!, name))) || said.split(/[.!?…]+/u).map(bare).some((one) => own.some((name) => new RegExp(`(?:^| )(?:i won t tell|chưa nói gì với) (?:\\S+ ){0,9}?${name}(?= |$)`, 'u').test(one)))
    if (bars) { const it = own.reduce((left, name) => ` ${left} `.replaceAll(` ${name} `, ' '), bare(heard)); return !told.some((one) => shares(one, it)) }
    if (theirs.some((one, i) => !isAsking(one) && own.some((name) => lifts(says[i]!, name)))) return false
    told.push(...own.flatMap((name) => says.map((one, i) => (isAsking(theirs[i]!) ? '' : toldIt(one, name)))).filter(Boolean), ...(sent ?? []).flatMap((one) => (one.ok && one.agent === agent && one.decision !== undefined ? one.text?.split('\n')[0] ?? heard : [])))
  }
  return false
}
