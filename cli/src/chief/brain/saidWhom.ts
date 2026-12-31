/**
 * Whether an order may go to whom the model picked. Whom they mean is the model's to tell, as they call an agent whatever they like; but where an agent's own name stands
 * in their words the order is for no other, and "everyone" is only for words that say all of them.
 */
import type { ChiefAgent } from '../types.js'
import { plain } from './heard.js'
import { handles, mentioned, NAMED, SURE } from './names.js'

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
  'hết (?:tụi|bọn|mấy đứa|thảy)', 'toàn bộ (?:agent|nhóm|đội|tụi|bọn)', '(?:tụi|bọn|chúng|mấy đứa)(?: nó)? (?:đều|tất cả)',
].join('|')})(?= |$)|(?:(?:^| )${TELL} |^(?:cho )?)nguyên (?:cả )?(?:nhóm|đội|đám|bọn|tụi|lũ|team)(?= |$)|^(?:(?:yes|yeah|no|okay|ok|for|to|ừ|dạ|vâng|cho) )*(?:all|tất cả|hết)(?: (?:please|luôn|nha|nhé|đi|em))*$|^(?:please )?(?:stop|pause|hold|wake|call) all(?: please)?$|^all (?:stop|pause|wait|hold|rest|halt|go|continue|save|commit)(?= |$)|^(?:(?:thôi|hôm nay|bây giờ|từ giờ|giờ|tối nay|ngày mai|mai|rồi|ok|vậy|thì|ừ|cho) )+tất cả ${REST}(?= |$)`, 'u')
/** Or so many of them: "both" are no six. "All three titles" are none. */
const SO_MANY = new RegExp(`(?:^| )(?:(both|cả hai)|(?:you|all) (${MANY_EN}) (?:of (?:you|them)|agents|should|must|can|have to|need to)|(?:${TELL} |${LET} |^)(?:you|all) (${MANY_EN})(?! \\p{L}+s(?= |$))|you (${MANY_EN})|cả (${MANY_VI}) (?:đứa|con(?! số)|agent|tụi|bọn)|(?:(?:${TELL}|cho) |^)cả (${MANY_VI}))(?= |$)`, 'u')
const NUMBERS = [...`${MANY_EN} ${MANY_VI}`.matchAll(/\(\?:([^)]+)\)/gu)].map(([, words]) => words!.split('|'))
/** How many these words say. Undefined: no number of them. */
const soMany = (words: string): number | undefined => {
  const [, both, ...others] = words.match(SO_MANY) ?? [], its = others.find(Boolean)
  return both ? 2 : its ? 2 + Math.max(...NUMBERS.map((all) => all.indexOf(its))) : undefined
}
/** Said right before a name, the order is not for that one: "not Site", "all but Site", "trừ Site". */
const NOT_IT = /(?:^| )(?:not|except|but|without|trừ|không phải|đâu phải|ngoại trừ)(?: (?:for|to|là|cho|the|con|bên))*$/u
/** And before whoever is told something. */
const IS_TOLD = /(?:^| )(?:tell|ask|have|get|let|make|remind|message|notify|bảo|kêu|nhờ|nhắn|nhắc|dặn|cho|hỏi|(?:nói|báo)(?: với| cho)?)(?: (?:the|con|bên|đứa))*$/u

/** [some] as they stand in [said], from where on. -1: they do not. */
const placeOf = (said: string, some: string): number => (some === '' ? -1 : ` ${said} `.indexOf(` ${some} `))

/** Whom their words name, and whom they say it is not for. Of one called as a word is that may be the word alone, so what rests on it is only asked. */
function namesIn(agents: ChiefAgent[], words: string): { named: string[]; not: string[]; at: number } {
  const said = plain(words), all = mentioned(agents, words, () => true).filter(({ score }) => score >= NAMED)
  const isNot = (heard: string): boolean => { const at = placeOf(said, plain(heard)); return at > 0 && NOT_IT.test(said.slice(0, at).trimEnd()) }
  const named = all.filter(({ heard }) => !isNot(heard)), places = named.map(({ heard }) => placeOf(said, plain(heard))).filter((at) => at >= 0)
  return { named: [...new Set(named.map(({ agent }) => agent.id))], not: [...new Set(all.filter(({ heard }) => isNot(heard)).map(({ agent }) => agent.id))], at: places.length ? Math.min(...places) : Infinity }
}

export interface Picked {
  /** What they say now, and the order they gave before where they only answer. */
  heard: string
  earlier?: string
  /** By their ids. [isAll]: the model said everyone. */
  to: string[]
  isAll: boolean
  /** Their own words for whom it is for, as the model copied them. */
  who?: string
  /** What Chief said last: "So both wait?" "Yes." [heardPast]: what they said before it; [past]: what the two said right before it, and [told] who got something then. */
  before?: string
  heardPast?: string
  past?: string
  told?: string[]
  /** Who got this very order in this turn already, and who got any: told one by one they are as many. */
  also?: string[]
  sent?: string[]
}
/** Undefined: it may go to them. [named]: those that they named, none of whom it may go past. [isBeside]: they name one of them and call the others something else. [isMany]: only they can say whether all of these shall. */
export function notWhom(agents: ChiefAgent[], { heard, earlier, to, isAll, who, before = '', heardPast = '', past = '', told = [], also = [], sent = [] }: Picked): { named: string[]; isBeside?: true; isMany?: true } | undefined {
  const now = namesIn(agents, heard), isNow = now.named.length > 0 || now.not.length > 0 || !earlier, text = isNow ? heard : earlier, { named, at } = isNow ? now : namesIn(agents, text)
  const said = plain(text), its = plain(who ?? ''), whoAt = placeOf(said, its), isOther = whoAt >= 0 && !namesIn(agents, `tell ${its}`).named.length
  // "It", "the painter": told themselves, or before any name. The name behind that is what it is about.
  const isCalled = (isOther && (whoAt <= at || IS_TOLD.test(said.slice(0, whoAt).trimEnd()))) || (!isNow && placeOf(plain(heard), its) >= 0)
  if (!named.length) {
    const theirs = [heard, ...(earlier ? [earlier] : [])].map(plain), all = [...theirs, ...(before.trimEnd().endsWith('?') ? [plain(before)] : [])]
    const isOne = (one: string): boolean => TOLD_ONE.test(one), isThem = (one: string): boolean => TOLD_THEM.test(one), saysAll = (one: string): boolean => ALL_OF.test(one) || (ALL_DO.test(one) && !/^(?:đứa|agent) nào (?!cũng )/u.test(one)) || one.startsWith('tất cả ')
    const isIt = isOne(its) || isOne(`tell ${its}`) || isThem(`tell ${its}`), isNamedSo = isCalled && !isIt, ids = [...new Set([...to, ...also])], isMany = isAll || ids.length > 1
    // "All of them.", to "Which one?", is what counts, and no longer the "it" before that.
    const isNowAll = earlier !== undefined && (saysAll(theirs[0]!) || soMany(theirs[0]!) !== undefined) && !isOne(theirs[0]!) && !isThem(theirs[0]!)
    // In other words it is the same order to one more, unless they called that one something of its own.
    if (!isNowAll && theirs.some(isOne)) return new Set([...ids, ...(isNamedSo ? [] : sent)]).size > 1 ? { named } : undefined
    if (!isNowAll && theirs.some((one) => (isMany ? isThem(one) : THEM_ALONE.test(one)))) {
      const spoken = new Set([...mentioned(agents, `${past} ${before}`, () => true).map(({ agent }) => agent.id), ...told])
      // Where no more than two run there are no others that they could mean.
      if (agents.filter(({ state }) => state !== 'gone' && state !== 'stopped').length < 3 || ids.every((id) => spoken.has(id))) return undefined
      return spoken.size ? { named: [...spoken] } : to.length > 1 ? { named, isMany: true } : { named }
    }
    if (!isMany || all.some(saysAll)) return undefined
    const many = all.map(soMany).find((one) => one !== undefined), asksAll = to.length > 1 ? { named, isMany: true as const } : { named }
    if (many !== undefined) return ids.length > many ? asksAll : undefined
    // "The painter" is nobody's word for all of them.
    if (isNamedSo) return ids.length > 2 && (isAll || ids.length >= agents.length) ? asksAll : undefined
    const spoken = new Set(mentioned(agents, `${heardPast} ${before}`, () => true).map(({ agent }) => agent.id))
    return !isAll && ids.every((id) => spoken.has(id)) ? undefined : all.some((one) => SAYS_ALL.test(one)) ? asksAll : { named }
  }
  if (isCalled) return undefined
  const known = new Set([...named, ...mentioned(agents, text, () => true).map(({ agent }) => agent.id)]), others = to.filter((id) => !known.has(id))
  if (!others.length) return undefined
  // "Docs and the others", "Site and the painter".
  return SAYS_ALL.test(said) || (others.length < to.length && whoAt >= 0 && its.split(' ').length > 2) ? { named, isBeside: true } : { named }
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

/** Behind a name: it tells of that one, and has nothing for it to do. */
const OF_IT = /^(?:is|was|s|has|had|did|does|says?|said|and|or|đang|đã|vừa|mới|bị|xong|nói|báo|hay|và|với)(?= |$)/u
/** Those whose name begins words of its own that no order went with: "Bống làm chân trang, Cau nghỉ hôm nay" had gone to the first alone. [to]: who gets one. */
export function alsoCalled(agents: ChiefAgent[], heard: string, to: string[]): string[] {
  const clauses = (heard.match(/[^.!?…]+[.!?…]*/gu) ?? []).filter((one) => !one.trim().endsWith('?')).flatMap((one) => one.split(/[,;:–—]|(?<= )(?:and|then|còn|rồi) /iu).map(plain))
  const all = mentioned(agents, heard), its = all.filter(({ agent }) => to.includes(agent.id)).map(({ heard: word }) => plain(word))
  // Of two that are called alike the model tells which; and "ask Site to tell Docs" has nothing for Docs.
  return all.filter(({ agent, heard: word, score }) => score >= NAMED && !to.includes(agent.id) && !its.includes(plain(word))
    && clauses.some((one) => { const at = placeOf(one, plain(word)), rest = one.slice(at + plain(word).length).trim(); return at >= 0 && !its.some((other) => { const before = placeOf(one, other); return before >= 0 && before < at }) && (at === 0 || IS_TOLD.test(one.slice(0, at).trimEnd())) && rest !== '' && !OF_IT.test(rest) })).map(({ agent }) => agent.id)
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
