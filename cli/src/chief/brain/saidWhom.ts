/**
 * Whom an order goes to is the model's to tell, as they call an agent whatever they like. Code holds the border: "it" is one, "them" and "both" are those just spoken of,
 * "everyone" is only for words that say all of them, and whom they leave out gets nothing.
 */
import type { ChiefAgent } from '../types.js'
import { leftAlone, partOfEach } from './eachOwn.js'
import { afterYes, content, isQuestion, isYes, isYesOrNo, plain, saysNot, tongueOf } from './heard.js'
import { literal } from './literal.js'
import { apartIn, handles, mentioned, NAMED, nameWords, SURE } from './names.js'
import { questionsIn } from './speech.js'

/** All of them, or several that they do not name. "Đừng sửa gì hết" says nothing of whom. */
const SAYS_ALL = /(?:^| )(?:all|every|each|every(?:one|body)|no ?(?:one|body)|none|the[ym]|the lot|the whole|both|the (?:others?|rest)|agents|you (?:two|three|guys|lot)|tất cả|mọi|cả|toàn bộ|hết (?:tụi|bọn|mấy|cả|các|thảy)|tụi|bọn|chúng|mấy (?:đứa|con|agent|em)|các|đứa nào|agent nào|ai (?:cũng|nấy)|không ai|nhóm|đội)(?= |$)/u
/** Their agents, all of them, as who is to do it: "nobody touches it", "cả nhóm phải …". "All titles" and "tất cả tiêu đề" are what it is about. */
const ALL_DO = /^(?:(?:and|so|okay|ok|vậy|thì|nhớ) )?(?:every(?:one|body)|no ?(?:one|body)|none of (?:you|them)|all of (?:you|them)|they (?:should |must |can |may )?all|you (?:guys|lot|all)|mọi (?:người|agent|đứa)|ai (?:cũng|nấy)|không ai|(?:không )?(?:đứa|agent) nào|mấy đứa|(?:tất )?cả (?:nhóm|đội|đám|bọn|tụi|lũ|mấy đứa)|(?:tụi|bọn) (?:nó|em|mày)|chúng nó|tất cả (?=(?:đều |cùng |hãy |phải |nên |đừng |khỏi |được |không |nghỉ |dừng |ngừng |chờ |đợi |làm )))/u
/** Whether they may give it to all of their agents, and name none. Of "tất cả" at its head only the model can tell whether it is they or what it is about. */
export const saysAllDo = (agents: ChiefAgent[], heard: string): boolean => (ALL_DO.test(plain(heard)) || plain(heard).startsWith('tất cả ')) && !namesIn(agents, heard).named.length
/** [message] without who is to do it: "tất cả nghỉ tay đi" does away with nothing. */
export const withoutAll = (message: string): string => (ALL_DO.test(plain(message)) ? plain(message).replace(ALL_DO, '').trim() : message)
const TELL = '(?:tell|ask|remind|message|notify|(?:bảo|kêu|nhờ|nhắn|nhắc|dặn|hỏi|nói|báo)(?: với| cho)?)', LET = '(?:have|let|get|make|cho|để)', HEAD = '^(?:(?:and|so|okay|ok|then|please|now|also|vậy|thì|rồi|giờ) )*'
/** "Tell it", "bảo nó": one agent, whatever stands behind that. "Tell it to drop all the titles" had gone to eight. "It's late" is none. */
const TOLD_ONE = new RegExp(`(?:(?:^| )${TELL} |${HEAD}${LET} )(?:it|him|her|this one|that one|nó|(?:con|đứa) (?:đó|này|kia))(?= |$)|${HEAD}(?:(?:it|this one|that one) (?:should|must|can|may|needs?|has to|shall)|nó|(?:con|đứa) (?:đó|này|kia))(?= |$)`, 'u')
/** "Tell them", "tụi nó": those just spoken of. With "all" beside it, it is all of them; "tụi mình" are they themselves, and "mấy con số" are numbers. */
const THEM = '(?:them|they|these|those|(?:tụi|bọn|chúng)(?! (?:mình|ta|tôi|tao|tớ|anh|chị|em)(?= |$))(?: (?:nó|kia|đó))?|mấy (?:đứa|con(?! số)|agent)(?: (?:nó|kia|đó))?)'
const NOT_ALL = '(?= |$)(?! (?:nó|kia|đó)(?= |$))(?! (?:(?:should|must|can|may|need to|have to|phải|nên) )?(?:all|both|each|đều|ai (?:cũng|nấy)|tất cả|đứa nào)(?= |$))'
const TOLD_THEM = new RegExp(`(?:(?:^| )${TELL} |${HEAD}(?:${LET} )?)${THEM}${NOT_ALL}`, 'u')
/** Where one alone would get it: "write to the guests and tell them" has others before it, "make them bigger" is of things, and "they did a great job" orders nothing. */
const THEM_ALONE = new RegExp(`${HEAD}(?:${TELL} )?(?!they |these |those )${THEM}${NOT_ALL}`, 'u')
const REST = '(?:đều|cùng|hãy|phải|nên|đừng|khỏi|được|không|nghỉ|dừng|ngừng|chờ|đợi|làm|lưu|chạy|ngưng)', MANY_EN = '(?:two|three|four|five|six|seven|eight|nine|ten)', MANY_VI = '(?:hai|ba|bốn|năm|sáu|bảy|tám|chín|mười)'
/** Their words say all of the agents. "All the titles" and "all clients" say nothing of who. */
const ALL_OF = new RegExp(`(?:^| )(?:${[
  'every(?:one|body)', 'every (?:single )?(?:one|agent)', 'each (?:agent|of (?:you|them))', `${TELL} each one`, 'all (?:of (?:you|them|(?:my |the |your )?agents)|(?:(?:my|the|your) )?(?:\\p{L}+ )?agents)',
  '(?:them|you|they|agents)(?: (?:should|must|can|may|have to|need to))? all', 'they \\p{L}+ all', 'no ?(?:one|body)', 'no agent', 'none of (?:you|them)', 'the lot of (?:you|them)', 'the whole (?:team|lot|bunch|crew)',
  `(?:${TELL}|have) all(?! (?:the|my|your|our|\\p{L}+s|${MANY_EN})(?= |$))`, `${TELL} (?:tất cả|hết)(?! khách(?= |$))`,
  'cả (?:nhóm|đội|đám|bọn|tụi|lũ|team|mấy đứa)', 'mọi (?:người|agent|đứa|con(?! số))', 'ai (?:cũng|nấy)', 'không ai', '(?:đứa|agent|con) nào cũng', 'không (?:đứa|agent|con) nào', 'tất cả (?:(?:các|mấy) )?(?:agent|đứa|con(?! số)|tụi|bọn|mọi người)',
  'hết (?:tụi|bọn|mấy đứa|thảy)', 'toàn bộ (?:agent|nhóm|đội|tụi|bọn)',
  // Who is to give it: "cho anh một câu từ mỗi đứa". "Thêm màu cho mỗi agent" says what it is about.
  '(?:cần|muốn|xin|cho (?:anh|chị|em|tôi|mình|tao)) (?:\\S+ )+từ (?:tất cả(?: (?:đi|nha|nhé|em|với|được không))*$|(?:mỗi|từng) (?:đứa|agent))', `(?:cần|muốn|cho (?:anh|chị|em|tôi|mình|tao)|${TELL}) (?:mỗi|từng) (?:đứa|agent)`,
  `^(?:mỗi|từng) (?:đứa|agent) (?:cho|gửi|đưa|viết|${REST})`,
  '(?:tụi|bọn|chúng|mấy đứa)(?: nó)? (?:đều|tất cả)',
].join('|')})(?= |$)|(?:(?:^| )${TELL} |^(?:cho )?)nguyên (?:cả )?(?:nhóm|đội|đám|bọn|tụi|lũ|team)(?= |$)|^(?:(?:yes|yeah|no|okay|ok|for|to|ừ|dạ|vâng|cho) )*(?:all|tất cả|hết)(?: (?:please|luôn|nha|nhé|đi|em))*$|^(?:please )?(?:stop|pause|hold|wake|call) all(?: please)?$|^all (?:stop|pause|wait|hold|rest|halt|go|continue|save|commit)(?= |$)|^(?:(?:thôi|hôm nay|bây giờ|từ giờ|giờ|tối nay|ngày mai|mai|rồi|ok|vậy|thì|ừ|cho) )+tất cả ${REST}(?= |$)`, 'u')
/** "Tell both", "bảo hai đứa nó": the two just spoken of. "Both files" are things. */
const BOTH = '(?:(?:(?:you|they|them) )?both(?: of (?:you|them))?|(?:the|you) two(?: of (?:you|them))?|(?:cả )?hai đứa(?: (?:nó|đó|kia|này))?|cả hai)'
const TOLD_BOTH = new RegExp(`(?:^| )${TELL} ${BOTH}(?= |$)(?! \\p{L}+s(?= |$))|${HEAD}${BOTH} (?:should|must|can|may|need to|have to|${REST})(?= |$)`, 'u')
/** Or so many of them: "all three" are no six. "All three titles" are none. */
const SO_MANY = new RegExp(`(?:^| )(?:(both|cả hai|the two of (?:you|them)|hai đứa)|(?:you|all) (${MANY_EN}) (?:of (?:you|them)|agents|should|must|can|have to|need to)|(?:${TELL} |${LET} |^)(?:you|all) (${MANY_EN})(?! \\p{L}+s(?= |$))|you (${MANY_EN})|cả (${MANY_VI}) (?:đứa|con(?! số)|agent|tụi|bọn)|(?:(?:${TELL}|cho) |^)cả (${MANY_VI}))(?= |$)`, 'u')
const NUMBERS = [...`${MANY_EN} ${MANY_VI}`.matchAll(/\(\?:([^)]+)\)/gu)].map(([, words]) => words!.split('|'))
/** How many these words say. Undefined: no number of them. */
const soMany = (words: string): number | undefined => {
  const [, both, ...others] = words.match(SO_MANY) ?? [], its = others.find(Boolean)
  return both ? 2 : its ? 2 + Math.max(...NUMBERS.map((all) => all.indexOf(its))) : undefined
}
/** "The first two", "the other one", "hai đứa cuối": whom they mean by where those stood in what was just said. "The first two pictures" are things. */
const PLACE = `(?:the (?:very )?(first|second|third|last|other|remaining) (one|agent|${MANY_EN.slice(3, -1)})(?: of (?:you|them))?|(?:(một|${MANY_VI.slice(3, -1)}) )?(?:đứa|con|agent) (đầu(?: tiên)?|cuối(?: cùng)?|thứ (?:nhất|hai|ba)|còn lại|kia còn lại))(?= |$)`
const TOLD_PLACE = new RegExp(`(?:^| )${TELL} ${PLACE}(?! (?!this |always |us )\\p{L}+s(?= |$))|${HEAD}(?:for |to |cho )?${PLACE}(?= (?:please|đi|nha|nhé|should|must|can|may|needs? to|has to|have to|${REST})(?= |$)|$)`, 'u')
const PLACES: ReadonlyArray<[RegExp, number | 'last' | 'other']> = [[/^(?:first|đầu|thứ nhất)/u, 0], [/^(?:second|thứ hai)/u, 1], [/^(?:third|thứ ba)/u, 2], [/^(?:last|cuối)/u, 'last'], [/^(?:other|remaining|kia|còn)/u, 'other']]
/** Which of a list their words mean, and how many of it. */
const placeIn = (words: string): { at: number | 'last' | 'other'; n: number } | undefined => {
  const its = words.match(TOLD_PLACE)?.slice(1).filter(Boolean) ?? [], at = PLACES.find(([is]) => its.some((one) => is.test(one)))?.[1]
  return at === undefined ? undefined : { at, n: Math.max(1, ...its.flatMap((one) => NUMBERS.map((all) => all.indexOf(one) + 2).filter((n) => n > 1))) }
}
/** "Tell it …": one, and no name. */
export const saysIt = (heard: string): boolean => TOLD_ONE.test(plain(heard))
/** "Tell them …": one or more. */
export const saysThem = (heard: string): boolean => TOLD_THEM.test(plain(heard))
/** Whether their words say whom an order is for, without a name: "it", "them", "both", all of them. */
export const saysWhom = (heard: string): boolean => [TOLD_ONE, TOLD_THEM, TOLD_BOTH, TOLD_PLACE, ALL_OF, ALL_DO].some((one) => one.test(plain(heard)))
/** Said right before a name, the order is not for that one: "not Site", "all but Site", "trừ Site". */
const NOT_IT = /(?:^| )(?:not|except|but|without|trừ|không phải|đâu phải|ngoại trừ)(?: (?:for|to|là|cho|the|con|bên))*$/u

/** [some] as they stand in [said], from where on. -1: they do not. */
const placeOf = (said: string, some: string): number => (some === '' ? -1 : ` ${said} `.indexOf(` ${some} `))

/** Whom their words name, and whom they say it is not for. Of one called as a word is that may be the word alone, so what rests on it is only asked. */
export function namesIn(agents: ChiefAgent[], words: string): { named: string[]; not: string[]; at: number } {
  const said = plain(words), all = mentioned(agents, words, () => true).filter(({ score }) => score >= NAMED), none = leftAlone(agents, words).ids
  const isNot = (heard: string): boolean => { const at = placeOf(said, plain(heard)); return at > 0 && NOT_IT.test(said.slice(0, at).trimEnd()) }
  const isOut = ({ agent, heard }: { agent: ChiefAgent; heard: string }): boolean => none.includes(agent.id) || isNot(heard)
  const named = all.filter((one) => !isOut(one)), places = named.map(({ heard }) => placeOf(said, plain(heard))).filter((at) => at >= 0)
  return { named: [...new Set(named.map(({ agent }) => agent.id))], not: [...new Set(all.filter(isOut).map(({ agent }) => agent.id))], at: places.length ? Math.min(...places) : Infinity }
}

/** Where an order to somebody begins in a breath that has several. */
const NEXT_ONE = /(?:[,;.!?]+\s*|\s+|^)(?=(?:(?:and|then|but|also|please|và|rồi|còn|nhưng)\s+)+(?:tell|ask|have|get|let|nhờ|bảo|nhắn|kêu|nói)\s)|(?:[,;.!?]+\s*)(?=(?:tell|ask|have|get|let|nhờ|bảo|nhắn|kêu|nói)\s)/giu
const TO_ONE = /^(?:(?:and|then|but|also|please|và|rồi|còn|nhưng)\s+)*(?:tell|ask|have|get|let|nhờ|bảo|nhắn|kêu|nói)\s+((?:\S+\s*){1,6})/iu
/** Of [words], what is for [to]: "tell Docs to delete the drafts, and tell Shop to sort the list" has one part for each, and what is said of a part goes for its
 *  own agent alone. What names nobody belongs to the part before it. */
export function partFor(agents: ChiefAgent[], words: string, to: ReadonlyArray<Pick<ChiefAgent, 'id'>>): string {
  const its_ = partOfEach(agents, words, to.map(({ id }) => id), true)
  if (its_) return its_
  let isOthers = false
  const own = words.split(NEXT_ONE).filter((part) => {
    const head = TO_ONE.exec(part)?.[1]?.split(/\s+to\s|:/iu)[0], whom = head ? namesIn(agents, head).named : []
    if (whom.length) isOthers = !to.some(({ id }) => whom.includes(id))
    return !isOthers
  })
  // "And tell Shop to do the same", "tell Shop too": what that is stands in the part of another, so all of it is looked at.
  const its = own.join(', '), names = new Set(mentioned(agents, its, () => true).flatMap(({ heard }) => plain(heard).split(' ')))
  return SAME_AS.test(its) || (tongueOf(its) === 'en' && !SAYS_WHAT.test(its)) || !content(its).some((word) => !names.has(word) && !TELLS.test(word)) ? words : its
}
/** An order in English says what is to be done: "tell Shop the old photos" leaves that to the part before. */
const SAYS_WHAT = /\bto (?!(?:do|follow)\b)\p{L}|\b(?:have|let|get)\s+\p{L}|:\s*\S/iu
const SAME_AS = /\b(?:the same|likewise|as well|instead|do (?:it|that|this|so|both|all)|like (?:that|this))\b|(?<!\p{L})(?:y (?:như|hệt|vậy|chang|thế)|(?:như|cũng|làm|giống|xử lý) (?:vậy|thế|trên|nhau|cùng|nốt|luôn|theo)|tương tự|cả \p{L}+ nữa)(?!\p{L})/iu
const TELLS = /^(?:tell|ask|have|get|let|also|too|please|no|nhờ|bảo|nhắn|kêu|nói|cũng|luôn|nữa|không)$/u

export interface Picked {
  /** What they say now, and the order they gave before where they only answer. */
  heard: string
  earlier?: string
  /** By their ids. [isAll]: the model said everyone. */
  to: string[]
  isAll: boolean
  /** Their own words for whom it is for, as the model copied them. */
  who?: string
  /** What Chief said last, and the talk before: "So both wait?" "Yes." */
  before?: string
  talk?: ReadonlyArray<{ heard: string; said: string; sent?: ReadonlyArray<{ agent: string; ok: boolean }> }>
  /** Whose question it is that Chief said last: "Should the lamps be round?" names nobody. */
  asker?: string
  /** Who got this very order in this turn already, and who got any: told one by one they are as many. */
  also?: string[]
  sent?: string[]
}
/** "Them" are of the last that was said, and of no more than so many exchanges before it. */
const JUST = 3
/** Those just spoken of, back to where they are [n]. Of so many that they named themselves in one breath, what Chief told of others beside it makes no more; and one that has
 *  written nothing has no news, so what Chief told of it counts for nobody, but where Chief only asked them which. */
function spokenOf(agents: ChiefAgent[], { earlier, before = '', talk = [] }: Picked, n: number): string[] {
  const named = (words: string): string[] => [...new Set(mentioned(agents, words, () => true).filter(({ score }) => score >= NAMED).map(({ agent }) => agent.id))], all = new Set<string>(), asked = earlier !== undefined && before.trimEnd().endsWith('?') ? before : undefined, has = new Set(agents.filter(({ last }) => last > 0).map(({ id }) => id))
  for (const { heard, said, sent = [] } of [...talk.slice(-JUST), ...(before !== '' && talk.at(-1)?.said !== before ? [{ heard: '', said: before, sent: [] }] : [])].reverse()) {
    const own = named(heard)
    if (!all.size && own.length === n) return own
    for (const id of [...own, ...named(said).filter((one) => said === asked || has.has(one)), ...sent.flatMap(({ agent, ok }) => (ok ? agent : []))]) all.add(id)
    if (all.size >= n) break
  }
  return [...all]
}
/** The word itself, as they said it. */
const THEM_WORD = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${BOTH}|${THEM})(?![\\p{L}\\p{M}\\p{N}])`, 'iu')
/** Whom their "them" or "both" is, where more than one was just spoken of. */
export function themIn(agents: ChiefAgent[], { heard, before, talk, asker }: Pick<Picked, 'heard' | 'before' | 'talk' | 'asker'>): string[] {
  // Of one alone they say "them" too: that is whom the last that was said is about.
  const said = plain(heard), isOne = !TOLD_BOTH.test(said) && justOf(agents, { heard, before, talk, asker }) !== undefined, spoken = !isOne && (TOLD_THEM.test(said) || TOLD_BOTH.test(said)) ? spokenOf(agents, { heard, before, talk, to: [], isAll: false }, 2) : []
  return spoken.length > 1 ? spoken : []
}
/** "The other one", "both", "everybody": whom that is the talk knows, and no name beside it (whomTheyMean, isToAll). "Them" may be one. */
export const saysMany = (heard: string): boolean => { const said = plain(heard); return OTHER_ONE.test(heard) || /(?:^| )(?:everyone|everybody|every agent|all of (?:them|you)|the others|the rest|tất cả|mọi (?:người|agent|đứa)|mấy (?:đứa|con|agent)|hai đứa|cả hai)(?= |$)/u.test(said) || [TOLD_BOTH, TOLD_ALL, TOLD_PLACE, ALL_OF].some((one) => one.test(said)) }
/** One whom they speak of beside those who got something, and who got nothing. [agent]: where it is known who that is. [heard]: their words, with its name in them. */
export interface Missed { agent?: string; name: string; heard: string; /** What they called it, where that was no name: "the other one". */ as?: string }
/** "The other one", as somebody who is told. "The other page" is a thing. */
const OTHER_ONE = /(?<![\p{L}\p{N}])(?:the other (?:one|agent)|the other(?= (?:to|should|can|must|may|has to|needs to)(?![\p{L}\p{N}]))|(?:đứa|con|agent|bên) (?:kia|còn lại))(?![\p{L}\p{N}])/iu
/** "Both Docs", of two that have that name. */
const SAYS_TWO = /(?:^| )(?:both|cả hai|hai)(?= )/u
/** Whom they speak of in [heard], by a name or as "the other one", beside [got], where [message] is not what speaks of them. Whether they want something of it is not known by that. */
export function missedIn(agents: ChiefAgent[], picked: Pick<Picked, 'heard' | 'before' | 'talk'>, message: string, got: ReadonlySet<string>): Missed[] {
  const { heard } = picked, names = handles(agents), isSaid = (words: string): boolean => placeOf(plain(message), plain(words)) >= 0, all = mentioned(agents, heard).filter(({ score }) => score >= NAMED)
  // A name that two have, said once, is for the one that got it: the report says which that was.
  const isIts = (word: string): boolean => !saysMany(heard) && !SAYS_TWO.test(plain(heard)) && ` ${plain(heard)} `.split(` ${plain(word)} `).length === 2 && all.some((one) => got.has(one.agent.id) && one.heard === word)
  const named = all.filter(({ agent, heard: word }) => !got.has(agent.id) && !isIts(word) && !plain(message).includes(plain(word))).map(({ agent }): Missed => ({ agent: agent.id, name: names.get(agent.id) ?? agent.name, heard }))
  // "Tell them", of two, and one alone was told.
  const them = named.length ? [] : themIn(agents, picked), missing = them.length === 2 && them.some((id) => got.has(id)) ? agents.find(({ id }) => id === them.find((one) => !got.has(one))) : undefined, word = missing && THEM_WORD.exec(heard)?.[0]
  if (missing && word) { const name = names.get(missing.id) ?? missing.name; return isSaid(name) ? [] : [{ agent: missing.id, name, as: word, heard: heard.replace(THEM_WORD, () => name) }] }
  const other = OTHER_ONE.exec(heard)?.[0]
  if (named.length || other === undefined || isSaid(other) || !all.some(({ agent }) => got.has(agent.id))) return named
  // The other of two that they just spoke of. Of three nobody is guessed.
  const spoken = spokenOf(agents, { ...picked, to: [], isAll: false }, 2), rest = spoken.filter((id) => !got.has(id)), its = spoken.length === 2 && rest.length === 1 ? agents.find(({ id }) => id === rest[0]) : undefined
  if (!rest.length && spoken.length > 1) return []
  if (!its) return [{ name: other, heard }]
  const name = names.get(its.id) ?? its.name
  return isSaid(name) ? [] : [{ agent: its.id, name, as: other, heard: heard.replace(OTHER_ONE, () => name) }]
}
/** Of an order of which a part went, the part for one who got nothing: "the other one to go on". [question]: what Chief asked behind it, and only one about whom that is keeps it. */
export function restOf(agents: ChiefAgent[], heard: string, missed: ReadonlyArray<Missed>, got: ReadonlySet<string>, question: string): string | undefined {
  const [its] = missed, isOf = (part: string): boolean => (its?.as !== undefined ? placeOf(plain(part), plain(its.as)) >= 0 : its?.agent !== undefined ? namesIn(agents, part).named.includes(its.agent) : OTHER_ONE.test(part))
  if (!its || missed.length > 1 || !question || namesIn(agents, question).named.some((id) => got.has(id))) return undefined
  const parts = heard.split(PARTS), from = parts.findIndex(isOf)
  if (from < 0) return undefined
  const to = parts.findIndex((part, n) => n > from && namesIn(agents, part).named.some((id) => got.has(id)))
  const part = parts.slice(from, to < 0 ? undefined : to).join(' ').trim()
  return namesIn(agents, part).named.some((id) => got.has(id)) || !asksOnlyWhom(question, `${part} ${wordsOfNames(agents, question).join(' ')}`) ? undefined : part
}
/** The words of their names, as far as [texts] have them for somebody. */
export const wordsOfNames = (agents: ChiefAgent[], ...texts: string[]): string[] => [...agents.map(({ name }) => name), ...nameWords(agents), ...texts.flatMap((text) => apartIn(agents, text))]
/** Chief asks only for whom something is. [known]: what they had said, and the names. */
export const asksOnlyWhom = (question: string, known: string): boolean => { const has = new Set([...ASKS_WHOM, ...content(known)]); return content(question).every((word) => has.has(word)) }
const ASKS_WHOM = content('do did you mean is that this for the one agent right just both of them two other isn t it s which who whom should i tell and what say send either only ý là cho con đó phải không hay chỉ một trong hai cả hả đúng đứa kia rồi chứ nào ai vậy thế nhắn gì đều lẫn gửi bảo')
/** Whom an order is for where no name says it, and what stands before that. What comes behind it is what they are to do. */
const FOR_WHOM = /^(?:(?:and|but|then|also|please|ok|okay|còn|và|rồi|nhưng|vậy)[\s,]+)*(?:(?:can|could) you )?(?:(tell|ask|let|have|get|bảo|kêu|nói với|nói|nhắn|nhờ|hỏi)\s+)?(?:the other (?:one|two|agent)|(?:the )?two of them|both(?: of (?:them|those))?|(?:all of )?them(?: (?:both|all))?|those two|(?:cả |mấy |hai )*(?:đứa|con)(?: (?:kia|nó|còn lại|đó))+|(?:cả |hết )?(?:tụi|bọn) nó|cả hai(?: đứa)?(?: nó)?)\s+(to |should |nên |là |rằng )?(\S.*)$/isu
const NOT_TOLD = /^(?:\S+ ){0,2}(?:don t|do not|never|đừng|khoan|chưa)(?= )|(?:^| )(?:not yet|yet|later|chưa|vội|hẵng|khoan)(?= |$)/u
/** Chief asked for nothing but whom their order is ([question]), and they said a plain yes: whom it names, and what they are to do. Undefined: it asked which of them, or asked for more, or what
 *  they are to do cannot be told by code. */
export function saidYesToWhom(agents: ChiefAgent[], order: string, question: string): { agents: string[]; message: string } | undefined {
  const { named, not } = namesIn(agents, question), asks = plain(question)
  // "Not Site and Docs?" is of neither. "Site and Docs, not Shop?" is of these two.
  if (!named.length || not.includes(inOrderIn(agents, question)[0]!) || order.includes('…') || isQuestion(order) || NOT_TOLD.test(plain(order)) || !asksOnlyWhom(question, `${order} ${wordsOfNames(agents, question).join(' ')}`)) return undefined
  if (named.length > 1 && !/(?:^| )(?:and|both|all|và|với|lẫn|cả)(?= |$)/u.test(asks)) return undefined
  const [, tells, to, does] = FOR_WHOM.exec(order.trim()) ?? []
  if (does === undefined) return undefined
  // "Ask both for a title" is that as it stands: who is asked reads what they are asked for (speech.ts askedOf).
  const isAsked = !to && /^(?:ask|hỏi)$/iu.test(tells ?? ''), what = isAsked ? order.trim() : does
  // "The other one looks nice." orders nothing.
  if (!tells && !to && !/^(?:còn|và|rồi)\s/iu.test(order.trim())) return undefined
  return { agents: named, message: `${what.charAt(0).toUpperCase()}${what.slice(1)}`.replace(/(?<![.!?…])$/u, '.') }
}
const PAIRED = /^\s*(?:,|&|and|và|với|lẫn|cùng)\s*$/iu
/** Two of the agents side by side, each written as a name, and nothing denied: "Site and Docs were quick today." "We painted the kitchen" is of a room, and "Site or Docs" of neither. */
export function namesTwo(agents: ChiefAgent[], words: string): boolean {
  const all = mentioned(agents, words, () => true).filter(({ score }) => score >= NAMED).map(({ agent, heard }) => ({ id: agent.id, from: words.toLowerCase().indexOf(heard.toLowerCase()), size: heard.length })).sort((a, b) => a.from - b.from), [first, then] = all
  return new Set(all.map(({ id }) => id)).size === 2 && all.length === 2 && first!.from >= 0 && !saysNot(words) && all.every(({ from }) => /^\p{Lu}/u.test(words.slice(from))) && PAIRED.test(words.slice(first!.from + first!.size, then!.from))
}
/** What they and Chief said, for whom an order means alone. Two that they named to somebody else just before ([remark]) stand beside what Chief said last: of others than these only they can say which. */
export function talkOfWhom({ before = '', talk: all = [], remark, justFrom = '', asker }: { before?: string | undefined; talk?: ReadonlyArray<NonNullable<Picked['talk']>[number] & { t?: string }> | undefined; remark?: string | undefined; justFrom?: string | undefined; asker?: string | undefined }): { before: string; talk: NonNullable<Picked['talk']>; asker?: string } {
  // What was said the day before is in what the model reads, and nobody of it was just spoken of.
  const talk = all.filter(({ t }) => t === undefined || t >= justFrom)
  if (remark === undefined) return { before, talk, ...(asker && { asker }) }
  const last = talk.at(-1)
  return { before: '', talk: [...talk, { heard: [remark, last?.heard, last?.said, last?.said === before ? '' : before].filter(Boolean).join(' '), said: '' }] }
}
/** Where one part of an order ends and the next begins. */
const PARTS = /(?<=[,;.!?])\s+|\s+(?=(?:and|but|then|còn|và|rồi|nhưng)\s)/iu
/** Whom [words] name, as they come in it. */
const inOrderIn = (agents: ChiefAgent[], words: string): string[] => [...new Set(mentioned(agents, words, () => true).filter(({ score }) => score >= NAMED).map(({ agent, heard }) => ({ id: agent.id, from: placeOf(plain(words), plain(heard)) })).sort((a, b) => a.from - b.from).map(({ id }) => id))]
/** All that the talk was about so far, as they came up in it: "the first one" and "the other" are said of these. */
export const inOrderOf = (agents: ChiefAgent[], { before = '', talk = [] }: Pick<Picked, 'before' | 'talk'>): string[] => [...new Set([...talk.flatMap(({ heard, said }) => [heard, said]), before].flatMap((words) => inOrderIn(agents, words)))]
/** They speak of some of those by where they stood, or as two: "which of the two is further along?", "can the first one go on by itself?" */
const BY_PLACE = /(?:^| )(?:the (?:first|second|third|last|other|former|latter)(?: (?:one|two|agent))?(?= (?:is|has|can|could|should|will|would|does|did|keep|go|go on)(?= |$)|$)|the (?:first|second|third|last|other) (?:one|agent)|(?:of |are |do |can |have |did |will )?the(?:se|m)? two(?: of them)?(?! \p{L}+s(?= |$))|(?:either|neither|both|each|one|which)(?: one)? of (?:them|these|those|the two)|which (?:one|of those|of these)|hai đứa|(?:đứa|con|agent|cái) (?:đầu(?: tiên)?|thứ (?:nhất|hai)|kia|còn lại))(?= |$)/u
export const byPlace = (heard: string): boolean => BY_PLACE.test(plain(heard))
/** Those whom "them", "both" or "the first two" can only be: as many as they say were just spoken of, and no other. None: it says nothing of the kind, or it may be others. */
export function justThose(agents: ChiefAgent[], { heard, before = '', talk = [] }: Pick<Picked, 'heard' | 'before' | 'talk'>): string[] {
  const said = plain(heard), place = placeIn(said)
  if (namesIn(agents, heard).named.length || place?.at === 'other' || TOLD_ALL.test(said) || ALL_OF.test(said)) return []
  if (place) return place.n > 1 ? placed(agents, { before, talk }, place) ?? [] : []
  if (!TOLD_THEM.test(said) && !TOLD_BOTH.test(said) && !/^(?:cả )?hai đứa(?= |$)/u.test(said)) return []
  const its = spokenOf(agents, { heard, before, talk, to: [], isAll: false }, 2)
  return its.length === 2 ? inOrderOf(agents, { before, talk }).filter((id) => its.includes(id)) : []
}
/** Whom a sentence of Chief's is of. It writes an agent as it is called: "Shop has the new docs ready" is of no agent Docs. */
const toldOf = (agents: ChiefAgent[], said: string): string[] => {
  const all = inOrderIn(agents, said), names = handles(agents), isWritten = (id: string): boolean => [names.get(id), agents.find((one) => one.id === id)?.name].some((name) => !!name && new RegExp(`(?<![\\p{L}\\p{N}])${literal(name)}(?![\\p{L}\\p{N}])`, 'u').test(said)), written = all.filter(isWritten)
  return written.length ? written : all
}
/** "Both are at work": others, and no name says which. */
const SEVERAL = /(?:^| )(?:both|neither|either|they|them|their|all of|each|the (?:other )?two|the others?|cả hai|hai đứa|tụi nó|mấy đứa|bọn nó|các agent)(?= |$)/u
/** Whether anybody but [asker] came up in [since], what was said behind its question: then "it" is not that one. */
export const othersCame = (agents: ChiefAgent[], asker: string, since: ReadonlyArray<{ heard: string; said: string }>): boolean =>
  since.some(({ heard, said }) => [heard, said].some((one) => SEVERAL.test(plain(one)) || inOrderIn(agents, one).some((id) => id !== asker)))
/** The one that an order with "it" or "them" is for: the agent of what Chief said last, where that is one. Where it names none, the one of all that was last said and sent. */
export function justOf(agents: ChiefAgent[], { heard, before = '', talk = [], asker }: Pick<Picked, 'heard' | 'before' | 'talk' | 'asker'>): string | undefined {
  const said = plain(heard), last = talk.at(-1)
  if (!TOLD_ONE.test(said) && !TOLD_THEM.test(said)) return undefined
  const told = [...new Set([...toldOf(agents, before || (last?.said ?? '')), ...(asker ? [asker] : [])])]
  // "How are Docs and Shop?" "Docs is done." "Tell them to rest.": they are the two that they named.
  if (told.length && !(TOLD_THEM.test(said) && inOrderIn(agents, last?.heard ?? '').length > 1)) return told.length === 1 ? told[0] : undefined
  const its = [...new Set([...inOrderIn(agents, `${last?.heard ?? ''}. ${last?.said ?? ''}. ${before}`), ...(last?.sent ?? []).flatMap(({ agent, ok }) => (ok ? [agent] : []))])]
  return its.length === 1 ? its[0] : undefined
}
/** "Tell it to stop.", said behind the open question of [passed] once others came up: it is not for that one. [just] is whom it is for, where that is one; [areAll]: for every one of
 *  those they spoke of, "them" and "both"; and [came] are those that it may be for. */
export function notItsAsker(agents: ChiefAgent[], { heard, passed, before = '', talk = [] }: Pick<Picked, 'heard' | 'before' | 'talk'> & { passed?: string | undefined }): { just?: string; areAll?: true; came: string[] } | undefined {
  const are = [TOLD_BOTH, TOLD_ALL].some((one) => one.test(plain(heard)))
  if (passed === undefined || (!saysIt(heard) && !saysThem(heard) && !are) || namesIn(agents, heard).named.length) return undefined
  if (are || themIn(agents, { heard, before, talk }).length > 1) return { areAll: true, came: [] }
  const just = justOf(agents, { heard, before, talk }), last = talk.at(-1)
  return just === passed ? undefined : { ...(just !== undefined && { just }), came: namesIn(agents, `${last?.heard ?? ''}. ${last?.said ?? ''}`).named }
}
/** An order for one by its place, or for "that one", with its name in it: "ask the first one if it can go on" had gone to an agent word for word, and told it nothing. As it was said where nobody can tell which one that is. */
const TO_PLACE = /^((?:(?:and|so|then|now|also|okay|ok|yes|please|can you|could you),? )*(?:ask|tell|remind|get) )(the (?:first|second|third|last|other) (?:one|agent)|that one)(?=,? (?:to|if|whether|that|what|how|when|why|where|who|which|about|for|not) )/iu
const PLACE_FIRST = /^(the (?:first|second|third|last|other) (?:one|agent)|that one)(?: ?[,:;.…–—-]+ ?)((?:please )?(?:ask|tell|remind|get) )(?:it|them|him|her)(?= )/iu
export function byItsName(agents: ChiefAgent[], picked: Pick<Picked, 'heard' | 'before' | 'talk'>, nameOf: (id: string) => string): string | undefined {
  // "The first one — ask it whether it can go on.": the same, with the place said first.
  const [whole, lead, which] = TO_PLACE.exec(picked.heard.trim()) ?? [PLACE_FIRST.exec(picked.heard.trim())].flatMap((said) => (said ? [said[0], said[2]!, said[1]!] : []))
  if (!which) return undefined
  const place = placeIn(`ask ${plain(which)}`), its = plain(which) === 'that one' ? [justOf(agents, { ...picked, heard: 'ask them' })] : place && placed(agents, picked, place)
  return its?.length === 1 && its[0] !== undefined ? `${lead!.charAt(0).toUpperCase()}${lead!.slice(1)}${nameOf(its[0])}${picked.heard.trim().slice(whole!.length)}` : undefined
}
/** "Tell them the second one.": an answer to the one that was just spoken of. */
export const answersThem = (heard: string): boolean => /^(?:(?:ok|okay|yes|no|then|so|and|well|please) )*(?:tell|give|send) (?:them|it|that one|him|her) (?:the )?(?:first|second|third|last|other)(?: one| option)?(?: (?:then|please))*$/u.test(plain(heard))
/** Those who stand at that place in what was said last of more than one of them, and "the other one" is whom they did not speak of last. Undefined: nobody can tell. */
function placed(agents: ChiefAgent[], { before = '', talk = [] }: Pick<Picked, 'before' | 'talk'>, { at, n }: { at: number | 'last' | 'other'; n: number }): string[] | undefined {
  const inOrder = (words: string): string[] => inOrderIn(agents, words)
  const lines = [...talk.slice(-JUST).flatMap(({ heard, said }) => [heard, said]), ...(before !== '' && talk.at(-1)?.said !== before ? [before] : [])].reverse().map(inOrder).filter((ids) => ids.length)
  if (at !== 'other') {
    // Of two that came up one after the other, in turns of their own, the first is the one that came first.
    const inTalk = inOrderOf(agents, { before, talk }), its = lines.find((ids) => ids.length > n) ?? lines.find((ids) => ids.length > 1 && ids.length >= n) ?? (inTalk.length === 2 ? inTalk : undefined), some = its && (at === 'last' ? its.slice(-n) : its.slice(at, at + n))
    return some?.length === n ? some : undefined
  }
  const from = lines.findIndex((ids) => ids.length > n), just = new Set(lines.slice(0, from < 0 ? 1 : from).flat())
  if (!just.size) return undefined
  // What Chief told may have one more in it than they named themselves.
  const groups = from < 0 ? [[...new Set(lines.flat())]] : lines.slice(from).filter((ids) => ids.length > n)
  return groups.map((ids) => ids.filter((id) => !just.has(id))).find((others) => others.length === n)
}
/** One of several, or two of them, that they point at and do not name, however they call an agent. */
const THE_OTHER = '(?:the other(?: (?:one|agent|guy)(?= |$)|(?= (?:to|should|can|must|may|has to|needs to)(?= |$)|$))|(?:cái )?(?:đứa|con|agent|bên|thằng|bạn|em) (?:kia|còn lại))'
const THE_TWO = '(?:both(?: (?:of (?:them|you)|agents))?|(?:the|those|these|you) two(?: (?:of (?:them|you)|agents))?|(?:cả )?(?:hai|2) (?:đứa|con|agent|bạn|thằng|em)(?: (?:nó|đó|kia|này))?|cả (?:hai|2))'
const TO_THEM = `(?:(?:^| )(?:${TELL}|have|let|để|cho|stop|pause|dừng|ngừng) )`
const pointed = (words: string): RegExp => new RegExp(`${TO_THEM}(?:còn )?${words}(?= |$)(?! \\p{L}+s(?= |$))`, 'u'), isWhole = (words: string): RegExp => new RegExp(`^${words}$`, 'u')
const TOLD_OTHER = new RegExp(`${pointed(THE_OTHER).source}|^(?:còn )?(?:cái )?(?:đứa|thằng|bạn|em) (?:kia|còn lại)(?= |$)`, 'u'), TOLD_TWO = pointed(THE_TWO), IS_OTHER = isWhole(THE_OTHER), IS_TWO = isWhole(THE_TWO)
/** "Tell Lamp to rest and the other one to wait": behind a name it is told with it. "Lamp has the old picture, use the other one" tells nobody. */
const AND_OTHER = new RegExp(`(?:(?:^| )(?:${TELL}|and|but|còn|và|với|thì) )${THE_OTHER}(?= |$)`, 'u')
const POINTS = new RegExp(`(?:^| )(?:${THE_OTHER}|${THE_TWO})(?= |$)`, 'u')
const TOLD_IT = new RegExp(`(?:^| )${TELL} (?:it|him|her|that one|nó)(?= |$)`, 'u')
/** It is told to agents, by the word for that: "let both be blue" may be of things. */
const SURELY_TOLD = new RegExp(`(?:^| )${TELL} (?:còn )?(?:${THE_OTHER}|${THE_TWO})(?= |$)`, 'u')
/** "Lamp waits for Ribbon. Should I tell Lamp?" is of the one that it asks about: of no more than [n] only the question counts. */
const offeredIn = (agents: ChiefAgent[], said: string, n: number): string => { const asks = questionsIn(said), its = asks ? namesIn(agents, asks).named.length : 0; return its > 0 && its <= n ? asks : said }
/** "Both should be shorter": of what was made. */
const IS_SAID_OF = /(?: be (?:\S+ )*\S+er(?= |$)| hơn(?= |$))/u
/** To "Which one, Site, Shop or Docs?": "Both.", "All of them.". "Everyone." is all that there are. */
const ONLY_AROUND = (words: string): RegExp => new RegExp(`^(?:(?:yes|yeah|ok|okay|for|to|ừ|dạ|cho) )*${words}(?: (?:please|đi|nha|nhé|luôn|em|ạ))*$`, 'u')
const ONLY_TWO = ONLY_AROUND(THE_TWO), ONLY_ALL = ONLY_AROUND(`(?:all(?: (?:of (?:them|those|these)|${MANY_EN})(?: of them)?)?|tất cả(?: (?:tụi|bọn) nó)?|cả (?:${MANY_VI}|\\d)(?: đứa)?)`)
/** The two that Chief told of together, and no other two: "Ribbon and Otter are. Lamp is done.", "Lamp waits for Ribbon and Otter." In "Ribbon waits for Lamp, Otter is done" and "… for Lamp and Otter is done" they only
 *  stand side by side. */
function togetherIn(agents: ChiefAgent[], told: string): string[] {
  const twos: string[][] = []
  for (const sentence of told.split(/[.;:!?…]+(?:\s+|$)/u)) {
    const said = plain(sentence), all = mentioned(agents, sentence, () => true).filter(({ score }) => score >= NAMED).map(({ agent, heard }) => ({ id: agent.id, from: placeOf(said, plain(heard)), size: plain(heard).length })).filter(({ from }) => from >= 0).sort((a, b) => a.from - b.from)
    const gaps = all.slice(1).map((one, n) => said.slice(all[n]!.from + all[n]!.size, one.from).trim()), at = gaps.findIndex((gap) => /^(?:and|và|với)?$/u.test(gap))
    if (at < 0) continue
    const [first, then] = [all[at]!, all[at + 1]!], isAlone = !/^(?:and|và|với)?$/u.test(gaps[at + 1] ?? '-') && gaps[at] !== ''
    if (!isAlone || !(/^(?:(?:and|but|còn|only|just|chỉ|chỉ có) ?)*$/u.test(said.slice(0, first.from).trim()) || said.slice(then.from + then.size).trim() === '')) return []
    twos.push([first.id, then.id])
  }
  return twos.length === 1 ? twos[0]! : []
}
/** Whom "the other one", "the two" and "both" are of those just spoken of. [n]: how many they want. Where [agents] are more than that only they can say which; as many: it is these and no other. None: it says
 *  nothing of the kind, or nobody was spoken of. [who]: whom it is for in their own words, as the model copied them. */
export function whomTheyMean(agents: ChiefAgent[], { heard, earlier, before = '', talk = [], who }: Pick<Picked, 'heard' | 'earlier' | 'before' | 'talk' | 'who'>): { agents: string[]; n: number } {
  const said = plain(heard), none = { agents: [], n: 0 }, runs = new Set(agents.filter(({ state }) => state !== 'gone' && state !== 'stopped').map(({ id }) => id)), picked = { heard, before, talk }
  const { named, not } = namesIn(agents, heard), running = (ids: string[]): string[] => ids.filter((id) => runs.has(id))
  if (earlier !== undefined) {
    const asked = running(inOrderIn(agents, questionsIn(before)))
    return asked.length < 2 ? none : ONLY_TWO.test(said) ? { agents: asked, n: 2 } : ONLY_ALL.test(said) ? { agents: asked, n: asked.length } : none
  }
  const its = plain(who ?? ''), isIts = its !== '' && placeOf(said, its) >= 0, place = placeIn(said)
  // "Tell it to ask the other one" is told to "it" alone. Of "tell it to go on, and tell the other one to wait" only the first is.
  const pointing = heard.split(PARTS).map(plain).filter((part) => POINTS.test(part))
  if (!named.length && pointing.length && pointing.every((part) => TOLD_IT.test(part))) return none
  const exchanges = [...talk.slice(-JUST), ...(before !== '' && talk.at(-1)?.said !== before ? [{ heard: '', said: before }] : [])].reverse().map((one) => ({ own: inOrderIn(agents, one.heard), told: inOrderIn(agents, one.said), said: one.said }))
  const last = exchanges.find(({ own, told }) => own.length || told.length)
  if (place?.at === 'other' || (isIts && IS_OTHER.test(its)) || (named.length ? AND_OTHER : TOLD_OTHER).test(said)) {
    if (IS_SAID_OF.test(said) && !SURELY_TOLD.test(said)) return none
    const n = place?.at === 'other' ? place.n : 1, there = named.length ? undefined : placed(agents, { before: offeredIn(agents, before, n), talk: talk.map((one) => ({ ...one, said: offeredIn(agents, one.said, n) })) }, { at: 'other', n })
    if (there) return { agents: there, n }
    const two = last && !named.length && n === 1 ? togetherIn(agents, last.said) : [], rest = two.length ? running(last!.told.filter((id) => !two.includes(id))) : []
    if (rest.length === 1 && !(last!.own.length === 1 && last!.own[0] === rest[0])) return { agents: rest, n }
    // Whom they named themselves, spoke of alone since, or were just offered, is not the other. Of so many that they named, what Chief told of others beside it makes no more.
    const alone = new Set([...named, ...not])
    for (const { own, said: one } of exchanges) {
      const told = inOrderIn(agents, offeredIn(agents, one, n))
      const all = own.length > n ? own : [...new Set([...own, ...told])], left = running(all).filter((id) => !alone.has(id) && !(own.length <= n && own.includes(id)))
      if (all.length > n && left.length >= n) return named.length && left.length === n ? { agents: left, n } : left.length > n ? { agents: left, n } : none
      for (const id of own.length <= n ? own : []) alone.add(id)
      if (all.length <= n) for (const id of all) alone.add(id)
    }
    return none
  }
  if (named.length || place || runs.size < 3 || !(TOLD_BOTH.test(said) || TOLD_TWO.test(said) || (isIts && IS_TWO.test(its)))) return none
  // "Let both be blue", behind what one agent made, is of what it made.
  if (!SURELY_TOLD.test(said) && (IS_SAID_OF.test(said) || (last && new Set([...last.own, ...last.told]).size === 1))) return none
  if (last && last.own.length !== 2) {
    const two = togetherIn(agents, last.said)
    if (two.length && running(two).length === 2) return { agents: two, n: 2 }
  }
  const spoken = running(spokenOf(agents, { ...picked, to: [], isAll: false }, 2))
  return spoken.length < 2 ? none : { agents: inOrderOf(agents, picked).filter((id) => spoken.includes(id)), n: 2 }
}
const OTHERS = /(?:^| )(?:the others|the rest|(?:mấy|những) (?:đứa|con|agent) (?:kia|khác|còn lại))(?= |$)/u
/** Whether it may go to all whom the model picked. "ask": only they can say whether all of these shall have it. Else those whom they do mean, and none where that is not known. */
export function isToAll(agents: ChiefAgent[], picked: Picked): true | 'ask' | string[] {
  const { heard, earlier, to, isAll, who, before = '', talk = [], also = [], sent = [] } = picked, text = [earlier, heard].filter(Boolean).join(' '), its = plain(who ?? '')
  // Their yes is to those whom the question named, whatever they had called them before.
  const asked = earlier !== undefined && isYes(heard) && isYesOrNo(heard) ? namesIn(agents, questionsIn(before)).named : []
  if (asked.length) return [...to, ...also].every((id) => asked.includes(id)) ? true : asked
  if (namesIn(agents, text).named.length) {
    const named = new Set(mentioned(agents, text, () => true).map(({ agent }) => agent.id)), runs = agents.filter(({ state }) => state !== 'gone' && state !== 'stopped').map(({ id }) => id)
    // "Tell the others to wait for Shop.": all but Shop.
    if (OTHERS.test(plain(text)) && !to.some((id) => named.has(id)) && to.length === runs.filter((id) => !named.has(id)).length) return true
    return to.length < 3 || to.every((id) => named.has(id)) ? true : 'ask'
  }
  const theirs = [heard, ...(earlier ? [earlier] : [])].map(plain), all = [...theirs, ...(before.trimEnd().endsWith('?') ? [plain(before)] : [])], ids = [...new Set([...to, ...also])], isMany = isAll || ids.length > 1
  const isOne = (one: string): boolean => TOLD_ONE.test(one), isThem = (one: string): boolean => TOLD_THEM.test(one), saysAll = (one: string): boolean => ALL_OF.test(one) || (ALL_DO.test(one) && !/^(?:đứa|agent) nào (?!cũng )/u.test(one)) || one.startsWith('tất cả ')
  // "The painter" is nobody's word for all of them, and "it", as the model copied that, is none for the painter.
  const isNamedSo = placeOf(plain(text), its) >= 0 && !isOne(its) && !isOne(`tell ${its}`) && !isThem(`tell ${its}`)
  /** Where they mean so many of those just spoken of. */
  const only = (n: number, orNone: true | 'ask' | string[], least = n): true | 'ask' | string[] => { const spoken = spokenOf(agents, picked, n); return spoken.length < least ? orNone : ids.every((id) => spoken.includes(id)) || spoken }
  // Where no more than two run there are no others that they could mean.
  const areTwo = agents.filter(({ state }) => state !== 'gone' && state !== 'stopped').length < 3
  // "All of them.", to "Which one?", is what counts, and no longer the "it" before that.
  if (earlier === undefined || !(saysAll(theirs[0]!) || soMany(theirs[0]!) !== undefined) || isOne(theirs[0]!) || isThem(theirs[0]!)) {
    // It goes to the one that Chief spoke of last.
    if (earlier === undefined && !isAll && ids.length === 1 && !sent.length && justOf(agents, picked) === ids[0]) return true
    // In other words it is the same order to one more, unless they called that one something of its own.
    if (theirs.some(isOne)) return new Set([...ids, ...(isNamedSo ? [] : sent)]).size > 1 ? [] : true
    const place = theirs.map(placeIn).find((one) => one !== undefined), there = place && placed(agents, picked, place)
    if (there) return ids.every((id) => there.includes(id)) ? true : there
    // It had gone to the one spoken of last, which was the second.
    if (place && place.at !== 'other') return []
    if (theirs.some((one) => TOLD_BOTH.test(one))) return areTwo || only(2, [])
    if (theirs.some((one) => (isMany ? isThem(one) : THEM_ALONE.test(one)))) return areTwo || only(2, to.length > 1 ? 'ask' : [], 1)
  }
  if (!isMany || all.some(saysAll)) return true
  const many = all.map(soMany).find((one) => one !== undefined)
  if (many !== undefined) return areTwo || only(many, many === 2 ? [] : ids.length > many ? 'ask' : true)
  if (isNamedSo) return ids.length > 2 && (isAll || ids.length >= agents.length) ? 'ask' : true
  const spoken = mentioned(agents, [...talk.map((one) => one.heard), before].join(' '), () => true).map(({ agent }) => agent.id)
  return !isAll && ids.every((id) => spoken.includes(id)) ? true : all.some((one) => SAYS_ALL.test(one)) ? 'ask' : []
}
/** "Tell all of them". "Yes, all of them." and "send it to all of them" are of what it is about. */
const TOLD_ALL = new RegExp(`(?:^| )${TELL} (?:all|every(?:one|body)|every agent|tất cả|cả (?:nhóm|đội|đám|bọn|tụi|lũ)|mọi (?:người|agent|đứa)|hết (?:tụi|bọn))(?= |$)`, 'u')
/** "Tell the other one to wait", "and the other one to wait". */
const OTHER_TOLD = new RegExp(`(?:^|${TO_THEM})(?:(?:and|but|then|còn|và|thì) )*${THE_OTHER}(?= |$)`, 'u')
/** Their order without whom it is for: "tell the first two to stop" is "to stop". */
export const withoutWhom = (heard: string): string => heard.split(/([,.;!?…]+)/).map((one) => [TOLD_PLACE, TOLD_BOTH, TOLD_THEM, OTHER_TOLD].reduce((left, whom) => left.replace(whom, ' '), plain(one) || one)).join('')
/** To what Chief offered for one agent they say more of them: "tell both", "kêu tụi nó …". That is no yes for that one alone. "Them" may be one in English, so it counts where two were just spoken of and no yes stands before it. */
export function isForMore(agents: ChiefAgent[], heard: string, before: string, talk: Picked['talk']): boolean {
  const said = plain(heard), them = TOLD_THEM.exec(said)?.[0]
  if (TOLD_BOTH.test(said) || (placeIn(said)?.n ?? 1) > 1 || (TOLD_ALL.test(said) && ALL_OF.test(said))) return true
  return them !== undefined && (!/(?:^| )(?:them|they|these|those)$/u.test(them) || (afterYes(heard) === heard && spokenOf(agents, { heard, to: [], isAll: false, before, talk }, 2).length > 1))
}
/** Those that they say it is not for: "all but Site". */
export const leftOut = (agents: ChiefAgent[], heard: string): string[] => namesIn(agents, heard).not

/** What stands with a name and says no more than it: "The kitchen, please.", "cho Bếp đi". */
const WITH_NAME: ReadonlySet<string> = new Set(['the', 'one', 'please', 'cho', 'thì', 'đi', 'nhé', 'nha', 'ạ'])
/** Of those that [heard] names in answer to "Which one?": whom it rules out, whom it may, and who of those that [asked] named is left. [picks]: asked only where more is said than the name. */
export async function pickedIn(agents: ChiefAgent[], heard: string, asked: string, picks: (agent: string) => Promise<boolean | undefined>): Promise<{ named: string[]; out: string[]; unsure: string[]; left: string[] }> {
  const { named, not } = namesIn(agents, heard), its = new Set(mentioned(agents, heard, () => true).filter(({ agent }) => named.includes(agent.id)).flatMap(({ agent, heard: word }) => plain(`${word} ${agent.name}`).split(' ')))
  const said = await Promise.all(named.map(async (id) => ({ id, is: plain(heard).split(' ').every((word) => its.has(word) || WITH_NAME.has(word)) || await picks(id) })))
  const out = [...not, ...said.flatMap(({ id, is }) => (is === false ? [id] : []))]
  return { named: named.filter((id) => !out.includes(id)), out, unsure: said.flatMap(({ id, is }) => (is === undefined ? [id] : [])), left: [...new Set(mentioned(agents, asked).filter(({ score }) => score >= NAMED).sort((a, b) => placeOf(plain(asked), plain(a.heard)) - placeOf(plain(asked), plain(b.heard))).map(({ agent }) => agent.id))].filter((id) => !out.includes(id)) }
}

/** What the model is told of names in their words that stand there as any other word may, in small letters or at the head of a sentence: "cau tìm lỗi đi" was asked back as an order for
 *  nobody it knew. Undefined: there is none. */
export function mayName(agents: ChiefAgent[], heard: string): string | undefined {
  const names = handles(agents), all = mentioned(agents, heard).filter(({ score }) => score >= NAMED), some = all.filter(({ agent, heard: word, score }) => score < SURE || (plain(word) === plain(agent.name) && !heard.includes(agent.name)))
  // Told of one alone, the model took the other for nobody it knew: "Mực và Bống …", "Who is Bống?"
  const others = [...new Set(all.filter((one) => !some.some(({ agent }) => agent.id === one.agent.id)).map(({ agent }) => names.get(agent.id)!))]
  // "Ai cũng phải …" was asked back with "for whom?".
  if (saysAllDo(agents, heard) && !heard.trimEnd().endsWith('?')) return 'If this is an order for all of your agents, it goes with tell, to "everyone", and you ask nobody whom it is for.'
  return some.length ? `One of your agents may be meant by a word here: ${some.map(({ agent, heard: word }) => `"${word}" is ${names.get(agent.id)!}`).join(', ')}.${others.map((one) => ` ${one} is one of them too.`).join('')}` : undefined
}
