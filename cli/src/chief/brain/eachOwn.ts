/**
 * Several agents in one breath, and something else for each: "Ask Garden to publish the trail map and Bakery to publish the muffin menu." The model had written one order with both in it,
 * for both, and each got the other's as well (2027-01-01). Whose words are whose is told here, by where the names stand: no agent gets words that stand with the name of another.
 */
import type { ChiefAgent } from '../types.js'
import { content, isQuestion, plain, shares, saysWhen, tongueOf, type Tongue } from './heard.js'
import { literalName } from './literal.js'
import { mentioned, NAMED } from './names.js'
import { withoutClock } from './ownClock.js'
import { modeIn } from './ofChief.js'
import { asksToKnow, withLimit } from './second.js'
import { ASKS_IT, namesSaid, startsDoing, toDo } from './speech.js'
import { A_NUMBER } from './withChange.js'

/** What one of them is to do, or several together, as it was said. [said]: with their names before it. */
export interface Own { agents: string[]; words: string; said: string; /** It takes something off what stands before it: "but Garden should keep the map". */ isBut?: true; /** What is so taken off, for this one alone. */ but?: string; /** "To", "please" or "can you" stood before it: "to email Dana" says itself what is to be done, whatever verb that is. */ isDoing?: true }
/** [all]: what they said for every one of them, "and both by six". [lead]: what stood before the first name, "Publish now: …". */
export interface Each { each: Own[]; all: string; lead: string }

const set = (words: string): Set<string> => new Set(words.split(' '))
/** Between two names it makes them one: "Garden and Bakery", "Garden, together with Bakery". */
const JOINS = set('and or plus both with together along also as well the và với cùng lẫn cả hai con bên')
/** Somebody is told something by it. */
const TELLS = set('tell ask have let get remind bảo nhờ kêu nhắn hỏi nói dặn nhắc')
/** "Garden the map, Bakery the menu, publish it please.": said of all that stands before it. */
const OF_ALL = /^(?:(?:and|then|please|rồi|và) )*(?!to |should |phải )\S+(?: \S+)? (?:it|them|those|these|all|nó|hết|tất cả)(?: (?:all|please|now|today|nhé|nha|đi|luôn))*$/u
/** A name behind one of these is a part of what is to be done: "send it to Bakery". */
const OF_IT = set('to from for of about at by than on in into like via through that whether if when as not except without before after behind against near is are was were cho của từ về rằng là ở theo như trừ sau trước khi nếu giống')
const THE = set('the a an my our your their his her its this these those')
const TURNS = set('and then also but only while whereas please so now còn và rồi thì nhưng riêng giờ')
/** Before the name of one that is called. "Sorry Garden, …" puts it right, and "Call Bakery, …" is something to do. */
const HEY = set('hey hi hello ok okay alright please thanks này ê')
const BUT = set('but only except nhưng riêng trừ')
/** What is kept, or left out: that is no order beside the other, but a limit to it. */
const KEEPS = /^(?:keep|spare|leave|save|skip|without|only|not|except|no|giữ|chừa|trừ|bỏ|không|đừng|chỉ|miễn)(?= |$)/u
/** "Ask all three, Garden, Bakery and Harbor": how many they are, before their names. */
const COUNTS = set('both all two three four five of them cả hai ba bốn năm')
/** "But Harbor needs the seed list": what somebody needs is no order to them. "Needs to print it" is. */
const NEEDS = /^(?:(?:needs?|wants?|uses?) (?!to(?: |$))|(?:cần|muốn|dùng|xài) (?:cái|mấy|tấm|bản|chiếc|cuốn|quyển|tờ|danh) )\S/u
/** "Publish it please", behind what each has: that is what each is to do with its own. */
const DOES_IT = /^(?:(?:and|then|please|now|rồi|và) )*(\S+(?: (?:up|down|out|off|over|away|back|on))?) (?:it|them|those|these|all|nó|hết|tất cả)(?: (?:all|please|now|today|nhé|nha|đi|luôn|cho (?:anh|em|mình|tôi)))*$/iu
const DOES = set('to should must can could will shall may needs has is ought phải nên cần hãy thì sẽ')
/** "Bakery is late", "Bakery finished the menu": how it stands with that one, and nothing that it is to do. "Is to" and "has to" are. */
const STANDS = /^(?:(?:is|are|was|were|has|have|had|did|does|isn t|wasn t|hasn t|didn t|doesn t|just|already|still)(?! to(?: |$))|(?!(?:need|feed|speed|seed|embed)(?: |$))\p{L}{2,}ed|went|made|said|told|got|đang|đã|vừa|mới|xong|bị|chưa|vẫn|còn)(?= |$)/u
/** "Both by six": for each of them, whatever else it has. */
const EVERYONE = /^(?:both|all|each|everyone|everybody|cả|tất|mỗi)$/u
/** And how many those are: "all three of them", "cả ba bên". */
const HOW_MANY = /^(?:of|them|two|three|four|five|the|hai|ba|bốn|năm|cả|bên|đứa|con)$/u
/** The one before, once more: "and Bakery too", "Bakery the same". */
const SAME = /^(?:(?:to|should|must|can|do|does|làm|cũng|phải|nên|thì|y|như|giống) )*(?:too|as well|also|(?:do |does )?(?:the same|likewise|so|it|that)(?: too| as well)?|same|(?:cũng )?(?:vậy|thế|y vậy|như vậy|như thế|y chang|luôn|nữa))(?: (?:please|thanks|luôn|nữa|đi|nhé|nha|nhen|giúp|với))*$/u
/** They put it right in the same breath: "Garden, no, Bakery" is for the last alone, and which of them "draw the map, no, Bakery" has is not told by where the names stand. */
const RIGHTS = /(?:^| )(?:no|not|sorry|wait|i mean|i meant|actually|rather|or|à|không|nhầm|ý (?:là|tôi|anh|em)|hay)$/u
/** Which of them gets which stands in no name. */
const IN_ORDER = /(?:^| )(?:respectively|in that order|lần lượt|theo thứ tự)(?= |$)/u

/** One named: the words that are its name there, and whether they are words of it, or only sound so. */
type Named = { id: string; heard: string; isOfIt: boolean }
/** Those named in [text], and the words of it that are their names: "all three, Garden" was heard as "three garden". One that runs no more is named all the same. */
export const namedIn = (agents: ChiefAgent[], text: string): Named[] => mentioned(agents, text, () => true).filter(({ score }) => score >= NAMED).map(({ agent, heard }) => {
  // As it stands there, whole: of "ink/well" the "well" alone is what it is called by, and of "Paint & Co" the "and" that is said is no word of the name. What was misheard for it stays as heard.
  const parts = agent.name.split(/[&+]|\s(?:and|plus|và)\s/iu).map(plain).filter(Boolean), isIn = (some: string, all: string): boolean => ` ${all} `.includes(` ${some} `)
  const isOfIt = [plain(agent.name), parts.join(' ')].some((name) => isIn(heard, name) || isIn(name, heard))
  return { id: agent.id, isOfIt, heard: (isOfIt && new RegExp(`(?<= )${parts.join(' (?:(?:and|plus|và) )?')}(?= )`, 'u').exec(` ${plain(text)} `)?.[0]) || heard }
})

/** For a pattern: one of those named, and not where it is but a part of another that is named too. What only sounds like another is no longer name: the "Kite in" of "tell Kite in the morning" sounds like Garden. */
export const within = (named: readonly Named[], one: string): string => literalName(one, named.filter(({ isOfIt }) => isOfIt).map(({ heard }) => heard))
/** Nobody is told anything by it: "don't ask Docs yet", "nothing for Docs", "Docs thì khỏi". */
const NOT_TOLD = String.raw`(?:please\s+)?(?:don['’]?t|do not|no need to|đừng|khoan(?:\s+hãy)?|chưa cần|không cần|khỏi(?:\s+cần)?)\s+(?:ask|tell|bother|hỏi|bảo|nhắn|nhờ|kêu|nói với|nói)`
const NOTHING_TO = String.raw`(?:nothing|none|not yet|không có gì|chưa có gì)\s+(?:for|to|cho)`
const HAS_NONE = String.raw`(?:(?:(?:gets?|has|have|does|do|to get)\s+)?nothing|not|(?:doesn['’]?t|does not|don['’]?t|do not)\s+(?:need|have)\s+(?:to(?:\s+do\s+(?:it|that|this|anything|so))?|it|that|anything)|(?:(?:thì|là|cũng)\s+)?(?:khỏi|không cần|chưa cần)(?:\s+cần)?(?:\s+(?:phải\s+)?(?:làm|xóa|xoá))?|(?:thì|là)\s+(?:thôi|chưa|khoan|không|để sau|từ từ)|(?:can|may|should)\s+skip\s+(?:it|that|this))`
const YET = String.raw`(?:\s+(?:yet|now|today|at all|for now|for today|though|please|vội|đã|gì|cả|hết|nữa|bây giờ|hôm nay|nhé|nha|nhá|ạ|đâu))*`
const AND = String.raw`(?:and|but|then|while|so|còn|nhưng|riêng|và|rồi|mà)`, OH = String.raw`(?:(?:oh|ah|no|well|wait|actually|à|ừ|thôi|không)[\s,]+)*`
/** "Everybody except Garden", "No, not Bakery.": with the name, all of its clause. In "not the shop page" that is no agent. */
const BUT_NOT = String.raw`(?:not|except(?:\s+for)?|excluding|without|apart from|other than|(?:ngoại\s+)?trừ|không phải|đâu phải)(?:\s+(?:for|to|cho))?`
/** "Don't ask Docs to delete the map, ask it to print the map." */
const TELLS_IT = /^[\s,;.!…]*(?:(?:and|but|just|nhưng|mà|chỉ)\s+)*(?:ask|tell|have|let|bảo|kêu|nhờ|nhắn|nói với)\s+(?:it|them|him|her|nó)(?![\p{L}\p{N}])/iu
/** "The lead is Ribbon, not Lamp", "from me, not Lamp": what an order says of somebody. */
const SAYS_OF = /(?:^|\s)(?:is|are|was|là)\s+(?:(?:for|from|by|with|của|cho|từ)\s+)?\S+\s*,?\s*$/iu
/** Who is left out in so many words, and [heard] without that: "Ask Garden and Bakery to delete their drafts, Docs not yet." is an order for two. "Docs thì khỏi" had been read back as what Docs is to
 *  do, and went to it (2027-01-01). To be told not to do a thing is an order: "tell Docs not to print it". "Except Docs" stays, as it may be a thing. */
export function leftAlone(agents: ChiefAgent[], heard: string): { ids: string[]; rest: string } {
  const named = namedIn(agents, heard)
  if (!named.length) return { ids: [], rest: heard }
  const name = `(?:(?:the|con|bên|cái)\\s+)?(?:${named.map(({ heard: one }) => within(named, one)).sort((a, b) => b.length - a.length).join('|')})`, names = String.raw`${name}(?:(?:\s*,\s*|\s+)(?:(?:and|or|và|với|hay|hoặc|lẫn)\s+)?${name})*`
  const none = new RegExp(String.raw`(?:^\s*|[\s,;]*(?<=[,.;:!?…]\s*)|\s+(?=${AND}\s))(?:${AND}\s+)*${OH}(?:${NOT_TOLD}\s+${names}(?![\p{L}\p{N}])(?:(?!\s${AND}\s)[^,.;:!?…])*(?=\s${AND}\s|[,.;:!…]|$)|(?:${NOTHING_TO}\s+${names}|(?:leave|keep)\s+${names}\s+out(?:\s+of\s+(?:it|this|that))?|${names}\s+${HAS_NONE})${YET}(?=\s*(?:[,.;:!…]|$)))`, 'giu')
  const cut = [...heard.matchAll(none)].map(({ 0: part, index }) => ({ part, to: index + part.length }))
  if (!cut.length) return { ids: [], rest: heard }
  const isIn = (text: string, id: string): boolean => namedIn(agents, text).some((one) => one.id === id)
  // Named again behind that, it has an order after all: "Don't tell Docs today, tell Docs tomorrow."
  return { ids: named.map(({ id }) => id).filter((id) => { const last = cut.filter(({ part }) => isIn(part, id)).at(-1); return last !== undefined && !isIn(heard.slice(last.to), id) && !TELLS_IT.test(heard.slice(last.to)) }), rest: heard.replace(none, '').replace(/([.!…])\.+$/u, '$1').replace(/^[\s,;.]+/u, '') }
}
/** Whom an order is not for, also where the model wrote it for them: those who are left out, and with others to get it "everybody except Garden" and "No, not Bakery." too. Alone in it, "delete everything
 *  except docs" may be of a thing; and who has an order of their own in that breath is never left out of it: "ask Lamp to draw the map, and Ribbon to go on without Lamp". "No, not Ribbon." behind it takes it back. */
export function notFor(agents: ChiefAgent[], heard: string): string[] {
  const { ids } = leftAlone(agents, heard), named = namedIn(agents, heard), isAll = /(?:^| )(?:all(?: of)?|every(?:one|body)|both|cả|tất cả|mọi)(?= |$)/u.test(plain(heard))
  const out = named.filter(({ id, heard: name }) => {
    if (ids.includes(id) || (!isAll && named.length < 2)) return false
    const its = within(named, name), last = [...heard.matchAll(new RegExp(String.raw`(?<![\p{L}\p{N}])${its}(?![\p{L}\p{N}])`, 'giu'))].at(-1)
    if (last === undefined) return false
    const before = heard.slice(0, last.index).replace(new RegExp(String.raw`(?:^|\s)${BUT_NOT}\s+(?:(?:the|con|bên)\s+)?$`, 'iu'), ''), apart = eachIn(agents, before)
    // Behind that order it takes them out again: in a short sentence of its own that names nobody else, "No, not Ribbon.", put right with a "no", or right behind what they were to do themselves.
    const own = before.slice(Math.max(...['.', '!', '?', '…'].map((end) => before.lastIndexOf(end))) + 1), isNew = own !== before && plain(own).split(' ').length < 4 && !SAYS_OF.test(own) && !namedIn(agents, own).length
    if (!isNew && !/[\s,;–-](?:no|không)[\s,]+$/iu.test(before)) {
      const isExcept = /(?:^|\s)(?:except|excluding|apart|other|(?:ngoại\s+)?trừ)\s/iu.test(heard.slice(before.length, last.index))
      if (SAYS_OF.test(before) && !isExcept && (isAll || namedIn(agents, before).some((one) => one.id === id))) return false
      if (apart !== undefined && apart !== 'unsure' && apart.each.some(({ agents: of }) => of.length === 1 && of[0] === id) && !apart.each.at(-1)!.agents.includes(id)) return false
    }
    return before.length < last.index && /^(?:\s+(?:ra|thôi|nhé|nha|please|though|today|yet|now|hôm nay))*(?:\s*(?:[,.;:!?…]|$)|\s+(?:to|phải)\s)/iu.test(heard.slice(last.index + last[0].length))
  })
  return [...ids, ...out.map(({ id }) => id)]
}

/** The words by which somebody is told something, or asked. */
export const TELLING = 'tell|ask|remind|message|bảo|nhờ|kêu|nhắn|nhắc|dặn|hỏi|nói với'
/** What begins so, with a comma behind it, is no order yet. */
const WHEN = /^(?:when|whenever|if|where|once|after|before|until|while|unless|as soon as|khi|nếu|sau khi|trước khi|lúc|chừng)(?= )/u
/** What is to be done then: "when you are done, print the map" orders it as "print the map" does. */
const behindWhen = (words: string): string => (WHEN.test(plain(words)) ? words.replace(/^[^,.;:!?…]*,\s*(?:(?:please|just|then)\s+)*(?=\S)/iu, '') : words)
const ASKS_YOU = /^(?:have|had|did|are|were|do|can|could|will|would) you(?= )/iu
/** "Garden, buy the seeds. Bakery, more flour.": so much of a thing is no doing. */
const isAmount = (word: string): boolean => A_NUMBER.test(word) || /^(?:more|less|fewer|some|any|another|extra|new|both|all|half|enough|plenty|lots)$/u.test(word)
/** "How long does it take?", behind an order to another: its agent was not told what "it" is. */
const HOW_LONG = /(?<![\p{L}\p{M}])how long (?:(?:does|will|would) (?:it|that|this) take|(?:it|that|this) (?:takes|will take|would take))(?=[.?!]*$)/iu
/** [words] with that in them: "how long it takes to delete the map". Only something one does: of "how many pages there are" nothing takes long. */
const withTaken = (words: string, before: Own | undefined): string => (before?.isDoing && !asksToKnow(before.words, tongueOf(before.words)) && !/[.;!?]\s|(?<!\p{L})(?:it|that|this|them|not|don['’]?t)(?!\p{L})/iu.test(before.words) ? words.replace(HOW_LONG, (is) => `${is} to ${before.words.replace(/^\p{Lu}(?=\p{Ll})/u, (one) => one.toLowerCase())}`) : words)
interface Word { raw: string; is: string; at: number; to: number; ends: boolean }

/** What [heard] has for each of those it names. 'unsure': names in several parts, and whose a part is cannot be told. Undefined: one order, for whoever is named. */
export function eachIn(agents: ChiefAgent[], said_: string): Each | 'unsure' | undefined {
  const { ids: none, rest: heard } = leftAlone(agents, said_)
  const words: Word[] = [...heard.matchAll(/\S+/gu)].map(({ 0: raw, index }) => ({ raw, is: plain(raw), at: index, to: index + raw.length, ends: /[,.;:!?…]$/u.test(raw) })).filter(({ is }) => is !== '')
  const named = namedIn(agents, heard).sort((a, b) => b.heard.length - a.heard.length)
  if (new Set(named.map(({ id }) => id)).size < 2) return undefined
  /** Where a name begins, how many words it has, and whose it is. */
  const found = new Map<number, { many: number; id: string }>()
  const taken = new Set<number>()
  for (const { id, heard: name } of named) {
    for (let at = 0; at < words.length; at++) {
      // "Dove's" and "north-side" are one word here, and two of the name (2027-01-02).
      let many = 0, its = ''
      while (at + many < words.length && !taken.has(at + many) && its.length < name.length) its = `${its} ${words[at + many++]!.is}`.trim()
      if (its !== name) continue
      for (let n = 0; n < many; n++) taken.add(at + n)
      found.set(at, { many, id })
    }
  }
  /** "Except that", right before [at]. */
  const isOff = (at: number): boolean => words[at - 1]?.is === 'that' && BUT.has(words[at - 2]?.is ?? '')
  /** Where what is to do begins, from [at] on: behind the "please" and the "can you". [isAsked]: one of those stood there. */
  const begins = (at: number, end = words.length): { from: number; isAsked: boolean } => {
    let from = at, isAsked = false
    for (;;) {
      const is = words[from]?.is ?? '', many = /^(?:please|just|also)$/u.test(is) ? 1 : /^(?:can|could|will|would)$/u.test(is) && words[from + 1]?.is === 'you' ? 2 : 0
      if (!many || from + many >= end) return { from, isAsked }
      isAsked ||= many === 2 || is === 'please'
      from += many
    }
  }
  /** "Hey Garden, delete the lists.", "and okay Bakery, please write the menu": called by name, and then what to do. */
  const isCalled = (at: number): boolean => {
    let from = at - 1
    if (!HEY.has(words[from]?.is ?? '') || words[from]!.ends) return false
    while (from > 0 && !words[from - 1]!.ends && TURNS.has(words[from - 1]!.is)) from--
    const end = at + (found.get(at)?.many ?? 1)
    return (from === 0 || words[from - 1]!.ends) && end < words.length && (begins(end).isAsked || isAskedOfIt(end) || isWhole(heard.slice(words[end]!.at)))
  }
  /** "Bakery, is the menu ready?": with its name before it that is asked of it. */
  const isAskedOfIt = (from: number): boolean => (/^(?:is|are|was|were|has|have|had|did|does|do)$/u.test(words[from]?.is ?? '') || ASKS_IT.test(heard.slice(words[from]?.at ?? heard.length))) && /\?$/u.test(words.slice(from).find(({ raw }) => /[.!?…]$/u.test(raw))?.raw ?? '')
  /** Somebody is told something here, and is no part of what another is to do. */
  const isTold = (at: number, many: number): boolean => {
    // "Ask both Garden and Bakery.", "Ask all three, Garden, …"
    let from = at
    while (COUNTS.has(words[from - 1]?.is ?? '')) from--
    if (from < at && (TELLS.has(words[from - 1]?.is ?? '') || !words.slice(from, at).some(({ ends }) => ends))) { many += at - from; at = from }
    // "Bakery, have you paid the baker?" and "Bakery, just print the map." are said to it, and "Bakery just closed" is how it stands.
    const before = words[at - 1], isCut = words[at + many - 1]!.ends, behind_ = words.slice(at + many, at + many + 4).map(({ is }) => is).join(' '), behind = isCut && isAskedOfIt(at + many) ? '' : isCut ? behind_.replace(/^(?:just |(?:have|had|did|are|were|do|is|was) you(?= |$))/u, '') : behind_
    if (!TELLS.has(before?.is ?? '') && (STANDS.test(behind) || NEEDS.test(behind))) return false
    // "…, except that Bakery leaves the invoices alone."
    if (isOff(at)) return true
    if (!before || before.ends || isCalled(at)) return true
    const isThe = THE.has(before.is), lead = isThe ? words[at - 2] : before
    if (isThe && !(lead && !lead.ends && TELLS.has(lead.is)) && !DOES.has(words[at + many]?.is ?? '')) return false
    if (!lead || lead.ends) return true
    // "To ask Bakery" is what the one before is to do. "Nói với Bakery" tells Bakery.
    if (isCan(at - (isThe ? 2 : 1))) return true
    if (TELLS.has(lead.is)) { const first = words[at - (isThe ? 3 : 2)]; return !first || first.ends || !/^(?:to|đi|phải|nên)$/u.test(first.is) }
    if (lead.is === 'với') return TELLS.has(words[at - 2]?.is ?? '')
    return TURNS.has(lead.is) || (!OF_IT.has(lead.is) && DOES.has(words[at + many]?.is ?? ''))
  }
  /** "Can Garden publish it, and can Bakery delete them?": it stands before the name, at the start of their part. */
  const isCan = (at: number): boolean => /^(?:can|could|would|will)$/u.test(words[at]?.is ?? '') && !words[at]!.ends && (at === 0 || words[at - 1]!.ends || TURNS.has(words[at - 1]!.is))
  const groups: Array<{ agents: string[]; from: number; to: number }> = []
  /** "Ask Garden to send the docs to Dana.": with a "the" and a small letter, behind what is done with it, it is a thing. Docs was offered "dana" (2027-01-02). So it is in the part of that very one, but in a sentence of
   *  its own "tell the docs" tells it once more. */
  const isThing = (at: number, id: string): boolean => {
    const last = groups.at(-1), the = words[at - 1], lead = words[at - 2]
    if (!last || !the || the.ends || !THE.has(the.is) || !/^\p{Ll}/u.test(words[at]!.raw)) return false
    return !(!lead || lead.ends || TELLS.has(lead.is) || TURNS.has(lead.is)) || (last.agents.length === 1 && last.agents[0] === id && !words.slice(last.from, at).some(({ raw }) => /[.!?…]$/u.test(raw)))
  }
  /** "… and let Bakery know": to be done by the one before. Bakery had been offered "delete know" (2027-01-02). */
  const isLetKnow = (at: number, many: number): boolean => {
    const before = (at: number): string => words[THE.has(words[at - 1]?.is ?? '') ? at - 2 : at - 1]?.is ?? '', behind = words.slice(at + many).map(({ is }) => is), last = groups.at(-1)
    if (last !== undefined && TELLS.has(before(at)) && /^about (?:it|that|this)$/u.test(behind.slice(0, 2).join(' ')) && (behind.length === 2 || words[at + many + 1]!.ends)) return true
    return last !== undefined && /^(?:let|cho)$/u.test(before(at)) && !/^(?:let|cho)$/u.test(before(last.from)) && /^(?:know|biết|hay)$/u.test(behind[0] ?? '') && (words[at + many]!.ends || behind.length === 1 || /^(?:when|once|if|that|about|as|khi|là|rằng)$/u.test(behind[1]!))
  }
  for (let at = 0; at < words.length; at++) {
    const one = found.get(at)
    if (!one) {
      const isStart = at === 0 || words[at - 1]!.ends || TURNS.has(words[at - 1]!.is) || TELLS.has(words[at - 1]!.is)
      if (groups.length > 1 && isStart && EVERYONE.test(words[at]!.is)) {
        let to = at + 1
        while (to < words.length && HOW_MANY.test(words[to]!.is)) to++
        groups.push({ agents: [], from: at, to })
      }
      continue
    }
    const last = groups.at(-1), between = last ? words.slice(last.to, at) : []
    if (isThing(at, one.id) || isLetKnow(at, one.many)) { at += one.many - 1; continue }
    if (last?.agents.length && between.every(({ is }) => JOINS.has(is) || TELLS.has(is))) { if (!last.agents.includes(one.id)) last.agents.push(one.id); last.to = at + one.many }
    else if (isTold(at, one.many)) groups.push({ agents: [one.id], from: at, to: at + one.many })
    at += one.many - 1
  }
  if (IN_ORDER.test(plain(heard)) && groups.some((one) => one.agents.length > 1)) return 'unsure'
  const each: Own[] = [], all: string[] = [], first = groups[0]
  /** Those parts that are asked for so, and what follows them without it: "Could Garden publish it and Bakery delete them?" */
  const asks = new Set(groups.flatMap((one, n) => (isCan(one.from - 1) || isCan(groups[0]!.from - 1) ? [n] : [])))
  /** "Can you tell Garden to print it and Bakery to fold it?" is no question to them. */
  const isAskedSo = /^(?:please )?(?:can|could|will|would) you /u.test(plain(heard))
  const leadsUp = new RegExp(String.raw`^(?:(?:and|then|also) )*(?:(?:the )?same(?: goes)? (?:for|to|with)|so (?:should|must|can|does))(?: (?:and |the )*(?:${named.map((one) => one.heard).join('|')}))*(?: too| as well| also)?$`, 'u')
  for (const [n, group] of groups.entries()) {
    let to = groups[n + 1]?.from ?? words.length
    // "…, and I need" and "…, and tell the" lead up to the next.
    if (n + 1 < groups.length && to - 2 > group.to && /^(?:(?:i|we) (?:need|want)|(?:anh|em|mình|tôi) (?:cần|muốn))$/u.test(words.slice(to - 2, to).map(({ is }) => is).join(' '))) to -= 2
    if (n + 1 < groups.length) while (to > group.to && !(words[to - 1]!.ends && TURNS.has(words[to - 1]!.is)) && ([TURNS, TELLS, THE].some((some) => some.has(words[to - 1]!.is)) || (words[to - 1]!.is === 'với' && TELLS.has(words[to - 2]!.is)) || isCan(to - 1) || isOff(to) || isCalled(to) || (words[to - 1]!.is === 'you' && TURNS.has(words[to - 2]!.is)) || (words[to - 1]!.is === 'except' && words[to]?.is === 'that'))) to--
    let { from, isAsked } = begins(group.to, to)
    // "Garden has to publish it": publish it.
    if (/^(?:(?:has|have|needs?|ought) to|có thể) /u.test(words.slice(from, to).map(({ is }) => is).join(' '))) from += 2
    while (from < to && /^(?:to|should|must|can|could|may|phải|nên|cần|hãy|thì|là)$/u.test(words[from]!.is)) from++
    // "To email Dana" is a doing, and "to commit". "Switch to blue, and Bakery to green" has none for Bakery.
    const isTo = from > group.to && to > from && (to - from > 1 || !/\sto \S+$/iu.test(each.at(-1)?.words ?? '')) && /^(?:to|should|must|can|could)$/u.test(words[from - 1]!.is)
    // And so is "Bakery, email Dana.", where that one is called by its name. "Bakery, the menu." and "Bakery, only the menu." borrow the one before.
    const does = words.slice(from, to).map(({ is }) => is).join(' '), isHead = (at: number): boolean => at < 0 || words[at]!.ends || (TURNS.has(words[at]!.is) && isHead(at - 1))
    // "Garden, when you are done, tell Bakery to start.": that is when, and what is to be done then comes behind it. All of it is Garden's.
    const isWhen = words[group.to - 1]!.ends && WHEN.test(does) && !words.slice(from, to - 1).some(({ ends }) => ends) && !/[.!?…]$/u.test(words[to - 1]!.raw), next = groups[n + 1]?.from ?? 0
    if (isWhen && next && (TELLS.has(words[next - 1]!.is) || (THE.has(words[next - 1]!.is) && TELLS.has(words[next - 2]!.is)))) return undefined
    const isAlone = from === begins(group.to, to).from && to - from > 1 && words[group.to - 1]!.ends && isHead(group.from - 1) && tongueOf(heard) === 'en' && (!KEEPS.test(does) || /^(?:do not|don t) /u.test(does)) && !isWhen && !isAmount(words[from]!.is), behind = begins(from, to)
    from = behind.from
    isAsked ||= behind.isAsked
    // "Ask Bakery how long it takes." borrows no doing: it had been "delete how long it takes" (2027-01-02).
    const isToldWhat = ASKS_IT.test(does) && /(?:^|[\s,.;])(?:ask|hỏi)(?:\s+(?:the|both))?\s*$/iu.test(heard.slice(0, words[group.from]!.at))
    const isDoing = (isAsked || isTo || isAlone || isToldWhat || /^not to /u.test(does)) && !THE.has(words[from]?.is ?? '')
    if (n + 1 === groups.length && n > 0) {
      const last = words.slice(from, to - 1).findLastIndex(({ ends }) => ends) + from + 1
      if (last > from && OF_ALL.test(words.slice(last, to).map(({ is }) => is).join(' '))) { all.push(heard.slice(words[last]!.at, words[to - 1]!.to).replace(/[\s,.;:!…]+$/u, '')); to = last }
    }
    const cut = (start: number): string => (start < to ? heard.slice(words[start]!.at, words[to - 1]!.to).replace(/[\s,.;:!…]+$/u, '') : ''), its = (from === group.to ? bareVerb(cut(from)) : cut(from)).replace(asks.has(n) || isAsked || (isAskedSo && !ASKS_YOU.test(cut(from))) ? /\s*\?+$/u : /$^/u, ''), said = plain(its)
    if (!group.agents.length) { all.push(its); continue }
    // "To Shop and Lamp, and the same for Bakery": that leads up to Bakery, and nothing in it is for Lamp, which had been told "Send and the same for Bakery." (2027-01-02).
    if (leadsUp.test(said)) return undefined
    if (n + 1 < groups.length && RIGHTS.test(said)) return content(its.replace(/\p{L}+$/u, '')).length ? 'unsure' : undefined
    const before = each.at(-1)
    if (before && SAME.test(said.replace(/ (?:please|thanks|nhé|nha)$/u, ''))) { before.agents.push(...group.agents.filter((id) => !before.agents.includes(id))); before.said = `${before.said}, ${cut(group.from)}`; continue }
    if (said === '') { if (groups.filter((one) => one.agents.length).length < 2) return undefined; return 'unsure' }
    const same = each.find((one) => plain(one.words) === said)
    if (same) { same.agents.push(...group.agents.filter((id) => !same.agents.includes(id))); continue }
    const again = each.find((one) => one.agents.join() === group.agents.join())
    if (again) { again.words = `${again.words}, ${its}`; again.said = `${again.said}, ${its}`; continue }
    each.push({ agents: [...group.agents], words: withTaken(its, before), said: cut(group.from), ...(isDoing && { isDoing: true as const }), ...((BUT.has(words[group.from - 1]?.is ?? '') || isOff(group.from) || KEEPS.test(said)) && { isBut: true as const }) })
  }
  const lead = /[^.!?…]*$/u.exec(heard.slice(0, first ? words[first.from]!.at : 0))![0].trim(), does = plain(lead).split(' ').filter((word) => !TELLS.has(word) && !TURNS.has(word) && !COUNTS.has(word) && !HEY.has(word) && !(asks.has(0) && /^(?:can|could|would|will)$/u.test(word))).join(' '), isLead = startsDoing(does, tongueOf(lead)) || content(does).length > 0
  // "… and Bakery the menu. No, Bakery not yet."
  const own = alone(each).map((one) => ({ ...one, agents: one.agents.filter((id) => !none.includes(id)) })).filter(({ agents: its }) => its.length)
  return own.length > 1 ? { each: own, all: all.join(', '), lead: isLead ? lead : '' } : undefined
}
/** "Garden and Bakery to delete their drafts, but Garden should keep the trail map.": what is for both and what is for one of them are one order for that one. Apart, the second had been lost, and
 *  all was deleted (2027-01-01). */
function alone(each: readonly Own[]): Own[] {
  const ids = [...new Set(each.flatMap(({ agents }) => agents))]
  if (!ids.some((id) => each.filter(({ agents }) => agents.includes(id)).length > 1)) return [...each]
  const all: Own[] = []
  for (const id of ids) {
    const its = each.filter(({ agents }) => agents.includes(id)), isVi = its.some(({ words }) => tongueOf(words) === 'vi')
    const words = its.slice(1).reduce((left, one) => `${left}, ${one.isBut ? (isVi ? 'nhưng ' : 'but ') : !isWhole(one.words) ? '' : isVi ? 'và ' : 'and '}${one.words}`, its[0]!.words.replace(/^each /iu, '')), same = all.find((one) => one.words === words)
    const but = its.slice(1).filter(({ isBut }) => isBut).map((one) => one.words).join(', ')
    if (same) same.agents.push(id); else all.push({ agents: [id], words, ...(but && { but }), said: its.map(({ said }) => said).join(', ') })
  }
  return all
}
/** "Bakery bakes the rolls.": bake the rolls. */
function bareVerb(words: string): string {
  const [first = ''] = words.split(' '), bare = /[^aeiou]ies$/u.test(first) ? first.replace(/ies$/u, 'y') : /(?:ss|sh|ch|x|zz|o)es$/u.test(first) ? first.slice(0, -2) : /[^sui]s$/u.test(first) ? first.slice(0, -1) : first
  const all = `${bare}${words.slice(first.length)}`
  return bare !== first && words.includes(' ') && tongueOf(words) === 'en' && (KEEPS.test(bare) || startsDoing(all, 'en')) ? all : words
}
/** What [heard] has for each of several, to be read back to them: "and Bakery the menu" has the doing of the one before it. Undefined: that cannot be told, or it is one order. */
export function eachAsked(agents: ChiefAgent[], heard: string, nameOf: (id: string) => string): { agents: string[]; words: string; each: Array<{ agents: string[]; words: string; isDoing?: true }> } | undefined {
  const is = eachIn(agents, heard)
  if (is === undefined || is === 'unsure') return undefined
  const all: Array<{ agents: string[]; words: string; isDoing?: true }> = []
  // "Garden the map, Bakery the menu, publish it please."
  const act = is.lead === '' && !is.each.some((one) => does_(one.words)) ? DOES_IT.exec(is.all)?.[1] : undefined
  // "Print now: Garden the map, …": print the map now.
  const [, lead = '', when = ''] = /^(.*?)((?: (?:right |ngay )?(?:now|away|today|please|ngay|luôn|giờ))*)[\s:,–-]*$/iu.exec(is.lead) ?? []
  let does = act ?? ''
  for (const one of is.each) {
    const isOne = is.lead !== '' || one.isDoing === true || isWhole(one.words)
    if (!isOne && (does === '' || KEEPS.test(plain(one.words)) || /^(?:nothing|gì)(?= |$)/u.test(plain(one.words)))) return undefined
    if (isOne && !is.lead) does = /^\S+(?: (?:up|down|out|off|over|away|back|on)(?= ))?/iu.exec(one.words)![0]
    all.push({ agents: one.agents, ...(one.isDoing && { isDoing: true as const }), words: order([...(lead ? [lead] : []), ...(isOne ? [] : [does]), [`${one.words}${when}`, ...(is.all && act === undefined ? [is.all] : [])].join(', ')].join(' ')) })
  }
  const words = joined(agents, all, nameOf)
  return words === undefined ? undefined : { agents: all.flatMap((one) => one.agents), words, each: all }
}

/** A time or a condition, and what may be one: "when that is done tell Bakery", "then ask Bakery", "mai bảo Bakery". Code sends nothing with that by itself. */
const MAY_WAIT = /(?<![\p{L}\p{M}])(?:when|whenever|once|if|unless|after|afterwards|before|until|till|as soon as|as long as|in case|then|next|later|soon|today|tonight|tomorrow|maybe|perhaps|possibly|might|khi|nếu|hễ|sau (?:khi|đó|này)|để sau|trước (?:khi|đó)|rồi|xong|mai|lát|lúc|chừng nào|hôm nay|tối|chiều|sáng|trưa|có lẽ|chắc|có thể|hay là|khoan)(?![\p{L}\p{M}])/iu
/** A time or a condition stands in it. */
export const hasWait = (words: string): boolean => MAY_WAIT.test(words) || saysWhen(words)
const TOLD = /(?:^|[\s,])(ask|tell|have|let|get|bảo|nhờ|nhắn|kêu|hỏi|nói với)(?:\s+(?:the|both|con|bên|cả))?\s+$/iu, WITHOUT_TO = /^(?:have|let)$/iu
/** Somebody else tells them, or the person does: "I'll tell Bakery", "my brother will tell Bakery", "để anh bảo Bakery". */
const TELLS_SELF = /(?:(?<!(?<![\p{L}])you\s)(?<![\p{L}])(?:will|can|should|could|would|might|must|may|shall|i|we|they|he|she|let me|let us|let['’]s|sẽ|tự|anh|chị|tôi|mình|để(?:\s+\p{L}+)?)|['’](?:ll|d|m|ve))(?:\s+(?:just|also|then))?\s*$/iu
/** "I told Otter to paint it", "hồi nãy có bảo Otter sơn cổng": they were told already. */
const WAS_TOLD = /(?<![\p{L}\p{M}])(?:told|asked|reminded|got|(?:đã|vừa|mới|có|hồi nãy|lúc nãy|hôm qua)\s+(?:\p{L}+\s+)?(?:bảo|nhờ|nhắn|kêu|hỏi|nói với))(?:\s+(?:the|both|con|bên|cả))?\s+$/iu
/** What stands behind a name that is told nothing: "Bakery will fold it", "Bakery should be fine", "Bakery để mai". "Bakery should fold it" may be an order. */
const IS_SO = /^\s*,?\s*(?:(?:already|just|also|still|then|thì)\s+)*(?:(?:will|can|could|would)(?! you(?![\p{L}]))|(?:should|must|ought to|has to|needs to) (?:be|have|know)|may|might|shall|is|are|was|were|be|has(?! to)|had|does|did|knows|needs(?! to)|wants|gets|got|seems|sẽ|đã|đang|để|biết|là|có|cũng|được|tốt|khỏi|thôi|(?:mặc )?kệ|ổn|xong|rồi|chưa|không|vẫn)(?![\p{L}\p{M}])|^\s*['’](?:s|ll|d)(?![\p{L}])|^\s*(?:[.!?;]|$)/iu
const ABLE = /^\s+(?:can|could|should|must|(?:has|have|needs?|ought) to|có thể|phải|nên|cần)\s+(?!(?:be|have|know|phải|là|có)(?![\p{L}\p{M}]))\p{L}/iu
const GOES_ON = /(?:^|,|(?<![\p{L}\p{M}])(?:and|but|so|also|và|còn))\s*(?:(?:and|but|so|also|please|the|both|con|bên|cả|và|còn|nhớ|remember to|don['’]?t forget to|(?:can|could|would|will) you|you can|em)\s+)*$/iu
/** Whether what [heard] has for the one of [id] is an order to it, and may go as it is. 'plain': "tell Garden to … and (tell) Bakery to …", and no time or condition in it. 'open': it may be one, and only they can
 *  tell, so that they are asked. Undefined: it tells how things are, or who does it. Where the model had rightly told Garden alone, "and Bakery will fold it" sent Bakery "Will fold it." (2027-01-01). */
export function orderedOf(agents: ChiefAgent[], heard: string, id: string): 'plain' | 'open' | undefined {
  const named = namedIn(agents, heard), pattern = (names: string[]): string => names.map((one) => within(named, one)).sort((a, b) => b.length - a.length).join('|')
  const own = named.filter((one) => one.id === id).map((one) => one.heard)
  if (!own.length) return 'open'
  const its = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${pattern(own)})(?![\p{L}\p{M}\p{N}])`, 'giu'), more = new RegExp(String.raw`^(?:\s*(?:,|and|và|với)?\s*(?:${pattern(named.map((one) => one.heard))})(?![\p{L}\p{M}\p{N}]))+`, 'iu')
  // "Garden can publish the report, and Bakery can delete the orders.": a thing to do for each of them, and they are asked. "Bakery can fold it", beside an order to Garden, tells how it goes on.
  const ables = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(${pattern(named.map((one) => one.heard))})${ABLE.source.slice(1)}`, 'giu'), able = new Set([...heard.matchAll(ables)].map(({ 1: name }) => plain(name!)))
  const areAble = new Set(named.map((one) => one.id)).size > 1 && named.every((one) => able.has(one.heard))
  let is: 'open' | undefined
  for (const sentence of heard.split(/(?<=[.!?;])\s+/u)) for (const { index, 0: name } of sentence.matchAll(its)) {
    const before = sentence.slice(0, index), behind = sentence.slice(index + name.length).replace(more, ''), told = TOLD.exec(before), lead = told ? before.slice(0, told.index + (/^[\s,]/u.test(told[0]) ? 1 : 0)) : before
    if (WAS_TOLD.test(before) || (named.length === 1 && wasTold(agents, heard, id))) continue
    if (!told && areAble && ABLE.test(behind)) { is = 'open'; continue }
    if (told ? TELLS_SELF.test(lead) : IS_SO.test(behind) || /(?<![\p{L}\p{M}])(?:để|so that|so)\s+$/iu.test(before)) continue
    is = 'open'
    const isVi = told ? /^(?:bảo|nhờ|nhắn|kêu|hỏi|nói với)$/iu.test(told[1]!) : /(?<![\p{L}\p{M}])(?:bảo|nhờ|nhắn|kêu|hỏi|nói với)(?![\p{L}\p{M}])/iu.test(before)
    const does = isVi || (told && WITHOUT_TO.test(told[1]!)) ? /^\s+\p{L}/u : /^\s+to\s+(?!be(?![\p{L}]))\p{L}/iu
    // "… and Bakery to fold it": an order goes on that began with a name before it.
    if (!MAY_WAIT.test(heard) && GOES_ON.test(lead) && does.test(behind) && (told || /(?:^|[\s,])(?:ask|tell|have|let|get|bảo|nhờ|nhắn|kêu|hỏi|nói với)\s/iu.test(before))) return 'plain'
  }
  return is
}
/** The time or the condition that stands before it, for the one of [id]: "when that is done", of "and when that is done tell Bakery to fold it". With a yes to the order alone it went at once. */
function waitOf(agents: ChiefAgent[], heard: string, id: string): string {
  const all = namedIn(agents, heard), named = all.find((one) => one.id === id)?.heard
  for (const sentence of named === undefined ? [] : heard.split(/(?<=[.!?;])\s+/u)) {
    const at = sentence.toLowerCase().search(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${within(all, named!)}(?![\p{L}\p{M}\p{N}])`, 'iu')), told = at < 0 ? null : TOLD.exec(sentence.slice(0, at))
    if (!told) continue
    const its = sentence.slice(0, told.index).replace(/[\s,]+$/u, '').split(/\s*,\s*|\s+(?:and|but|và|còn)\s+/u).at(-1)!.replace(/^(?:(?:and|but|so|then|also|please|và|còn|rồi)\s+)+/iu, '').replace(/(?:\s+(?:thì|then|please))+$/iu, '')
    if (!/^(?:then|next|maybe|perhaps|possibly|rồi|xong|xong rồi|có lẽ|chắc)?$/iu.test(its) && (MAY_WAIT.test(its) || saysWhen(its)) && !startsDoing(its, tongueOf(its))) return ` ${its.replace(/^\p{Lu}(?=\p{Ll})(?!(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))/u, (first) => first.toLowerCase())}`
  }
  return ''
}
/** [words], with that time behind it. */
export const withWait = (agents: ChiefAgent[], heard: string, id: string, words: string): string => { const wait = waitOf(agents, heard, id); return wait && !plain(words).includes(plain(wait)) ? words.replace(/\s*([.!…]*)$/u, `${wait}$1`) : words }
/** What the one of [id], the only one that [heard] names, is to do: "print it", of "can you ask Garden to print it?" and "Garden should print it". Undefined: nothing stands behind its name. */
export function onlyOf(agents: ChiefAgent[], heard: string, id: string): string | undefined {
  const all = namedIn(agents, heard), named = all.find((one) => one.id === id)?.heard
  const at = named === undefined ? null : new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${within(all, named)}(?![\p{L}\p{M}\p{N}])\s*[,:]?\s*(?:(?:please|to|should|must|can|could|(?:has|have|needs?|ought) to|có thể|phải|nên|cần|hãy|thì)\s+)*`, 'iu').exec(heard)
  const words = at ? heard.slice(at.index + at[0].length).replace(/[\s,.;:!?…]+$/u, '') : ''
  return words === '' ? undefined : order(bareVerb(words))
}
/** "I want Garden to print it", "anh muốn Garden in nó", "cho Garden in nó". */
const WISHES = /^\s*(?:(?:i|we)(?:\s+(?:want|need)|(?:\s+would|['’]d)\s+like)|(?:anh|em|chị|tôi|mình)\s+(?:muốn|cần)|cho)\s+$/iu
/** By its form something is for the one of [id] to do: "tomorrow tell Garden to …", or its name first and then the doing, "Garden, print the map". "I like what Garden did" and "Garden painted it" are nothing of that. */
export function looksTold(agents: ChiefAgent[], heard: string, id: string): boolean {
  const does = onlyOf(agents, heard, id), all = namedIn(agents, heard), named = all.find((one) => one.id === id)?.heard
  if (does === undefined || !named) return false
  // "Garden keeps deleting things" and "Garden paints it today" tell what it does; "Garden, paint it" does not.
  const its = new RegExp(String.raw`^.*?${within(all, named)}\s+(\p{L}+)`, 'iu').exec(heard)?.[1]
  const isTale = its !== undefined && tongueOf(heard) === 'en' && plain(its) === `${plain(does).split(' ')[0]}s`
  const at = heard.toLowerCase().search(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${within(all, named)}(?![\p{L}\p{M}\p{N}])`, 'iu'))
  return at >= 0 && (TOLD.test(heard.slice(0, at)) || WISHES.test(heard.slice(0, at)) || (!isTale && !/[\p{L}\p{N}]/u.test(heard.slice(0, at)) && startsDoing(does, tongueOf(heard)) && !STANDS.test(plain(does)) && !/(?:^| )rồi$/u.test(plain(does))))
}
/** They tell that the one of [id] was told, and order nothing: "I told Otter to paint it", and with the "rồi" at its end "anh bảo Otter sơn cổng rồi". */
export function wasTold(agents: ChiefAgent[], heard: string, id: string): boolean {
  const named = namedIn(agents, heard), names = named.filter((one) => one.id === id).map((one) => within(named, one.heard))
  const all = names.length ? [...heard.matchAll(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${names.join('|')})(?![\p{L}\p{M}\p{N}])`, 'giu'))] : []
  return all.length > 0 && all.every(({ 0: name, index }) => { const before = heard.slice(0, index); return WAS_TOLD.test(before) || (/(?<![\p{L}\p{M}])(?:bảo|nhờ|nhắn|kêu|hỏi|nói với)(?:\s+(?:con|bên|cả))?\s+$/iu.test(before) && /^[^,.;:!?…]*\srồi(?:\s+(?:mà|đó|á))?\s*(?:[,.;:!?…]|$)/iu.test(heard.slice(index + name.length))) })
}
const noneFor = (agents: ChiefAgent[], heard: string): string[] => [...new Set(namedIn(agents, heard).map(({ id }) => id))].filter((id) => orderedOf(agents, heard, id) === undefined)
/** What [heard] has for some that got nothing, and that nobody has asked about: no order of several is lost in silence (2027-01-01). [done]: who was sent its own, or is asked about it. */
export function owedOf(agents: ChiefAgent[], heard: string, nameOf: (id: string) => string, done: ReadonlyArray<string>): Array<{ agents: string[]; words: string; isDoing?: true }> {
  const out = [...done, ...notFor(agents, heard), ...noneFor(agents, heard)]
  return (eachAsked(agents, heard, nameOf)?.each ?? []).flatMap((one) => { const left = one.agents.filter((id) => !out.includes(id)); return left.length ? [{ ...one, agents: left, words: withWait(agents, heard, left[0]!, one.words) }] : [] })
}
/** What of [sent] stands for an order that somebody has: without what Chief writes below it. */
export const hasNow = (sent: ReadonlyArray<{ agent: string; text?: string }>): Array<{ agents: string[]; words: string }> => sent.flatMap(({ agent, text }) => (text ? [{ agents: [agent], words: text.split('\n\n')[0]! }] : []))
/** The same, of a breath that cannot be read back as one: "Tell Garden the map is wrong, and Bakery to …". Each part in the words for that one. Of one order for all of them, "and Bakery too", it is the whole. [went]: what was sent, or is asked about. */
export function partsLeft(agents: ChiefAgent[], heard: string, done: ReadonlyArray<string>, went: ReadonlyArray<{ agents: readonly string[]; words: string }> = []): Array<{ agents: string[]; words: string }> {
  const same = sameFor(agents, heard, went), not = same ? [...done, ...notFor(agents, heard)] : []
  if (same) return same.agents.every((id) => not.includes(id)) ? [] : [{ agents: same.agents.filter((id) => !not.includes(id)), words: same.words }]
  const is = eachIn(agents, heard), out = [...done, ...notFor(agents, heard), ...noneFor(agents, heard)]
  return is === undefined || is === 'unsure' || is.lead || is.all ? [] : is.each.flatMap((one) => { const left = one.agents.filter((id) => !out.includes(id)); return left.length ? [{ agents: left, words: withWait(agents, heard, left[0]!, order(one.words)) }] : [] })
}

/** What they ask one of them by its name, beside an order to another: "Garden, delete the map. Bakery, have you paid the baker?" It had been lost without a word (2027-01-02). */
export function askedLeft(agents: ChiefAgent[], heard: string, done: ReadonlyArray<string>): Array<{ agents: string[]; words: string }> {
  const is = eachIn(agents, heard), out = [...done, ...notFor(agents, heard)]
  return is === undefined || is === 'unsure' ? [] : is.each.flatMap(({ agents: of, words, isDoing }) => ((words.endsWith('?') || (isDoing && asksToKnow(words, tongueOf(words)))) && !of.some((id) => out.includes(id)) ? [{ agents: of, words: order(words) }] : []))
}

/** What joins two things that one agent is to do. */
const THEN = String.raw`and then|and also|and after that|and first|but first|but before that|but also|after that|before that|as well as|and|then|also|plus|first|và sau đó|sau đó|nhưng trước (?:tiên|đó)|xong rồi|rồi|xong|và`
const NEXT = new RegExp(String.raw`(\s*[,.;!]\s*(?:(?:${THEN}),?\s+)?(?:please\s+)?|\s+(?:${THEN.replace('|first|', '|')}),?\s+(?:please\s+)?)(?=\p{L})`, 'giu')
/** A sentence of its own behind an order, that names nobody: "Garden, water the plants. Count the chairs." It is for the same one. */
const JOINED = new RegExp(String.raw`^(?:${THEN})[\s,]`, 'iu'), NO_ORDER = /^(?:i|we|you|he|she|it|they|there|here|these|those|who|what|where|why|how|since|unless|though|although|while|whenever|thanks?|sorry|love|hope|guess|think|looks?|sounds?|seems?|feels?|is|are|was|were|am|does|did|has|had|can|could|will|would|should|may|anh|em|chị|tôi|mình|họ|nó)(?:['’]\p{L}+)?(?= )/iu
/** "Cancel that.", "Stop.", "Cancel the last one.": what becomes of the order itself. "Skip the first one." may be how it is done. */
const OF_THE_ORDER = /^(?:(?:cancel|stop|forget|scratch|undo|drop|skip|hold|leave|thôi|bỏ|hủy|huỷ|khoan)(?: (?:it|that|this|them|đi|nó))?|(?:cancel|scratch|undo|forget) (?:the|that|this) (?:(?:last|first|second|other) )?(?:one|order|message)|never ?mind(?: .*)?)$/u
/** What is not to be done, or stays as it is, in a sentence of its own: "Don't touch the roses." */
const STAYS = /^(?:(?:don['’]?t|do not|never|đừng)\s+(?!(?:worry|bother|lo)(?!\p{L}))|(?:keep|leave)\s+(?!(?:me|us|it|that|this)(?!\p{L})))\p{L}/iu
/** "Use the blue can." is how it is done. "Use the blue one" may be an answer. "Turn down the heating." is not of how loud Chief is. */
const isMine = (said: string): boolean => MAY_BE_MINE.test(said) && !/^use (?!.* ones?$)|^turn (?:up|down) (?:the|all|both|my|our|those|these) (?!volume|sound|voice)/u.test(said)
/** "Skip the next question.", "Switch to auto mode.", "Put milk on my list.": of Chief, its questions and its talk. What is missing here is asked about, and sent to nobody. */
const OF_CHIEF = /(?:^| )(?:(?:the |that |this |your )?(?:next|last|other|first|previous) (?:questions?|one|ones|message|agent)|(?:that|this|the|your) questions?|the others|me|us|my (?:phone|notes?|list|calendar|day))(?= |$)|^(?:switch|change|go|turn) (?:back )?(?:in)?to (?:the )?(?:quiet|silent|voice)(?: mode)?$|^keep an eye /u
const LEADS = new RegExp(String.raw`^(?:(?:${THEN}),?\s+)?(?:please\s+)?`, 'iu')
function goesOn(one: string, tongue: Tongue): boolean {
  const its = one.replace(/^please\s+/iu, ''), said = plain(its)
  return !one.endsWith('?') && !OF_CHIEF.test(plain(one.replace(LEADS, ''))) && modeIn(one.replace(LEADS, ''), 'auto') === undefined && (JOINED.test(one) || (/ /u.test(said) && !NO_ORDER.test(its) && !isQuestion(its) && !OF_THE_ORDER.test(said) && !TO_ME.test(said) && !isMine(said) && (startsDoing(its, tongue) || STAYS.test(its))))
}
/** "After that, count the chairs.", "Then close the window.": said of the order itself, so it is a part of it. */
const TIED = /^(?:(?:and|but|then)\s+)?(?:(?:after|before) that|then|first|(?:và |rồi |nhưng )?(?:sau đó|trước (?:tiên|đó)|xong rồi|rồi|xong))[\s,]/iu
/** What an agent is told in [words], and the sentences behind it. [more]: those that stand alone and name nobody: "Count the chairs." may be for it, "Close the door." for the room, and only they can say. [rest]: what is none of it. */
function inSentences(words: string, tongue: Tongue, isIts: (one: string) => boolean = () => true): { own: string; more: string[]; rest: string[] } {
  const [first = '', ...all] = words.split(/(?<=[.!?…])\s+/u), end = all.findIndex((one) => !goesOn(one, tongue) || !isIts(one)), on = end < 0 ? all : all.slice(0, end), loose = on.findIndex((one) => { const does = one.replace(LEADS, ''); return !TIED.test(one) && (startsDoing(does, tongue) || STAYS.test(does)) }), n = loose < 0 ? on.length : loose
  return { own: [first, ...on.slice(0, n)].join(' '), more: on.slice(n), rest: end < 0 ? [] : all.slice(end) }
}
/** They put it right, or leave a choice: which of the two stands is not told here. */
const PUTS_RIGHT = /(?<![\p{L}\p{M}])(?:no|sorry|wait|actually|i mean|i meant|rather|instead|or|à không|không phải|nhầm|ý (?:là|tôi|anh|em)|hay|hoặc)(?![\p{L}\p{M}])/iu
/** What Chief is to do itself: "and tell me", "and be quiet", "rồi báo anh". */
const TO_ME = /^(?:(?:tell|let|show|read|give|remind|wake|call|(?:get|come|report) back to|report to) (?:me|us)|come back|report back|be quiet|stop (?:talking|listening)|go to sleep|(?:báo|nói|kể|đọc|nhắc|gọi|cho)(?: lại)?(?: cho| với)? (?:anh|em|chị|tôi|mình)|im (?:đi|lặng)|(?:báo|nói) lại)(?= |$)/u
/** What stays, or is left out, is a limit of what stands before it. */
const LIMITS = /^(?:keep|spare|except|without|only|just|not|don['’]?t|never|but|giữ|chừa|trừ|chỉ|đừng|không|nhưng)(?= )/iu
/** "Don't tell Garden to …", and "tell it to …" behind that. */
const NOT_THEN = /(?<![\p{L}\p{M}])(?:don['’]?t|do not|not|never|đừng|khoan|chưa|không|khỏi)(?:\s+(?:cần|có))?\s*$/iu, TELLS_AGAIN = new RegExp(String.raw`(?<![\p{L}\p{M}])(?:${TELLING}|have|let)\s+(?:it|them|him|her|nó)(?![\p{L}\p{M}])`, 'iu')
/** Somebody else is told something, or does it: "and tell Barkley to …", "and have my brother …", "then I go home". Whoever that is, and though no agent is called so: a name may be made out wrongly. */
const TELLS_ONE = new RegExp(String.raw`(?:^|[\s,.;])(?:(?:${TELLING})\s+(?!(?:me|us)(?!\p{L}))|(?:have|let|get)\s+(?!(?:the|a|an|some|it|them|rid|ready|me|us)(?!\p{L})))\p{L}`, 'iu')
const ONE_DOES = /(?:^|[\s,.;])(?:and|then|so|và|rồi)\s+(?:then\s+)?(?:i|we|he|she|they|you|my|our|anh|em|chị|tôi|mình|để)(?:['’]\p{L}+)?\s/iu
/** What may be for Chief, or the answer to something: "and remember that Dana is away", "and read it again", "and go with the blue one". */
const MAY_BE_MINE = /^(?:remember|note|forget|read|repeat|say|speak|talk|mute|turn (?:the |your |it |that )?(?:volume|sound|voice|up|down)|hold on|wait|go|take|pick|choose|use|show|play|open (?:it|that)|(?:close|leave|do) (?:it|that)|nhớ|ghi nhớ|ghi lại|đọc|nói|chọn|lấy|dùng|vặn|tắt tiếng|chờ|đợi|cứ|mở nó|để)(?= |$)/u
/** Each of [parts] is one thing and no more: in "draw the map. And Barkley, write the menu" the first has a name in it that nobody knows. */
const isClean = (parts: readonly Thing[]): boolean => parts.every(({ words }, n) => !/[,.;:!?…]/u.test(behindWhen(words)) && !(/^\s*[,.;!]\s*$/u.test(parts[n + 1]?.joins ?? '') && /\s(?:and|then|also|và|rồi)\s+\p{L}+(?:\s+\p{L}+)?$/iu.test(words)))
interface Thing { words: string; /** What stands before it: ", then ". */ joins: string }
/** [words] thing by thing: "how many pages there are", and "close the window". [isSent]: they are an order as it is, so that what "then" joins is one by whatever verb. */
function thingsIn(words: string, tongue: Tongue, isSent = false): Thing[] {
  const out: Thing[] = []
  let from = 0, joins = ''
  for (const { index, 0: gap } of words.matchAll(NEXT)) {
    const rest = words.slice(index + gap.length), own = words.slice(from, index)
    // "Go and print it" is one thing, and so is "if it rains, close the window".
    if (own.trim() === '' || (WHEN.test(own.toLowerCase()) && !/(?:and|và)\s/iu.test(gap)) || (LIMITS.test(rest) && !(/[.;!]/u.test(gap) && STAYS.test(rest))) || (tongue === 'en' && /^(?:is|are|was|were|am|do|does|did|has|have|can|could|will|would|should|may) /iu.test(rest) && isQuestion(rest)) || (tongue === 'en' && !/\s/u.test(own.trim())) || !((isSent && /[.!]|then|that|first|as well|rồi|xong|đó/iu.test(gap)) || startsDoing(rest.replace(/[.!…]+$/u, ''), tongue) || STAYS.test(rest) || TO_ME.test(plain(rest)) || (tongue === 'en' ? ASKS_IT.test(rest) : asksToKnow(rest, tongue)))) continue
    out.push({ words: own, joins })
    ;[from, joins] = [index + gap.length, gap]
  }
  return [...out, { words: words.slice(from), joins }].map((one) => ({ ...one, words: one.words.trim().replace(/[\s,.;:!?…]+$/u, '') })).filter((one) => one.words !== '')
}
/** "Water the plants. Delete the old lists.", as it is read back: "water the plants, and delete the old lists". */
export const asOne = (words: string): string => words.split(/(?<=[.!])\s+/u).reduce((left, one) => {
  const tongue = tongueOf(words), its = one.replace(/^please\s+/iu, '').replace(/^\p{Lu}(?=\p{Ll})/u, (first) => first.toLowerCase())
  return !goesOn(one, tongue) ? `${left} ${one}` : `${left.replace(/[\s.!]+$/u, '')}, ${JOINED.test(one) ? '' : tongue === 'vi' ? 'và ' : 'and '}${its}`
})
/** All that the ones of [to] are to do by [heard], and nobody else: what stands behind the name. [more]: what may be (inSentences). */
function givenTo(agents: ChiefAgent[], heard: string, to: readonly string[]): { own: string; more: string[] } | undefined {
  const its = ownIn(agents, heard, to)
  if (its) return its.length === 1 && !its[0]!.isBut ? inSentences(its[0]!.words.replace(/^to (?=\S)/iu, ''), tongueOf(heard)) : undefined
  const named = namedIn(agents, heard)
  if (!to.length || named.some(({ id }) => !to.includes(id)) || to.some((id) => !named.some((one) => one.id === id)) || to.some((id) => wasTold(agents, heard, id))) return undefined
  const name = named.map((one) => within(named, one.heard)).sort((a, b) => b.length - a.length).join('|'), names = [...heard.matchAll(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${name})(?![\p{L}\p{M}\p{N}])`, 'giu'))]
  const [first] = names, last = names.at(-1)
  if (!first || !last || names.length !== named.length) return undefined
  const before = heard.slice(0, first.index).split(/(?<=[.!?;])\s+/u).at(-1)!, behind = heard.slice(last.index + last[0].length), told = TOLD.exec(before)
  if (told ? TELLS_SELF.test(before.slice(0, told.index + 1)) || NOT_THEN.test(before.slice(0, told.index + 1)) || WAS_TOLD.test(before) : !WISHES.test(before) && !(before.trim() === '' && /^\s*[,:]/u.test(behind))) return undefined
  return inSentences(behind.replace(/^[\s,:]+(?:to\s+)?/iu, ''), tongueOf(heard))
}
/** "… and let Bakery know", at the end of what one of [to] alone is to do: to be done by that one. */
function letKnowIn(agents: ChiefAgent[], heard: string, to: readonly string[]): string | undefined {
  const is = /,?\s+(?:and|then|và|rồi)\s+(?:then\s+)?(?:(?:let|(?:báo\s+)?cho)\s+[^.,!?;]+?\s+(?:know|biết)(?:\s+(?:about )?(?:it|that))?|tell\s+[^.,!?;]+?\s+about (?:it|that|this))(?=[\s.!]*$)/iu.exec(heard)?.[0]
  if (is === undefined || to.length !== 1 || eachIn(agents, heard) !== undefined) return undefined
  const others = namedIn(agents, is), rest = namedIn(agents, heard.replace(is, ''))
  return others.length && !others.some(({ id }) => id === to[0]) && rest.length === 1 && rest[0]!.id === to[0] ? is : undefined
}
/** "To print the map", where those of [to] are asked how long "it" takes. */
function takenBy(agents: ChiefAgent[], heard: string, to: readonly string[]): string | undefined {
  const own = ownIn(agents, heard, to)
  return own?.length === 1 ? / takes? (to .+?)[.?!]*$/iu.exec(own[0]!.words)?.[1] : undefined
}
/** [part] of what they said aloud, as those of [to] read it: with what "it" is, set apart from their own words. A message with "to delete the old lists" in it does not go by itself, so it may be here alone. */
export const withThing = (agents: ChiefAgent[], heard: string, to: readonly string[], part: string, message: string): string => {
  const thing = HOW_LONG.test(part) ? takenBy(agents, heard, to) : undefined
  return thing === undefined || plain(message).includes(plain(thing)) ? part : part.replace(HOW_LONG, (is) => `${is} [${thing}]`)
}
/** "Ask Shop how many pages there are, then close the window.", of which the model tells Shop one alone: the other was lost without a word (2027-01-02). [message] with what is missing, in their own words and where they
 *  said it. [told]: what else goes to it in this breath. [waits]: what is open, which a part of their words may answer. 'asks': a time or a condition stands with that, so it is theirs to hear first, all of [words]. 'more': what stands in a sentence of its own behind it and may be for them too: never put to it, and asked. Undefined: nothing is missing, or nobody can say what. */
export function filledUp(agents: ChiefAgent[], said: string, to: readonly string[], message: string, told: readonly string[] = [], waits: readonly string[] = []): { message: string; more?: string } | { asks: string } | undefined {
  const all_ = withoutClock(agents, said), know = letKnowIn(agents, all_, to)
  if (HOW_LONG.test(message)) {
    const thing = takenBy(agents, all_, to)
    return thing === undefined ? undefined : { message: message.replace(HOW_LONG, (is) => `${is} ${thing}`) }
  }
  if (know) {
    const rest = filledUp(agents, all_.replace(know, ''), to, message, told, waits), is = rest && 'message' in rest ? rest.message : message, last = plain(know).split(' ').at(-1)!
    if (rest && 'message' in rest && rest.more !== undefined) return rest
    if (rest && 'asks' in rest) return { asks: order(`${rest.asks.replace(/[.!…]+$/u, '')}${know}`) }
    return [message, ...told].some((one) => namedIn(agents, one).some(({ id }) => !to.includes(id)) && ` ${plain(one)} `.includes(` ${last} `)) ? rest : { message: order(`${is.replace(/[.!…]+$/u, '')}${know}`) }
  }
  const heard = all_, tongue = tongueOf(heard), its = to.length === 1 ? allOfOne(agents, heard) : undefined
  const ofOne = its !== undefined && its.agent === to[0], others = namedIn(agents, message).some(({ id }) => id !== to[0]), went = [message, ...told].flatMap((one) => thingsIn(one, tongue, true)).length
  const given = givenTo(agents, heard, to) ?? (ofOne ? { own: its.words, more: its.more ? its.more.split(/(?<=[.!])\s+/u) : [] } : undefined)
  const all = ofOne && its.isMore ? (!told.length && !others && went < thingsIn(its.words, tongue).length ? { message: its.words } : undefined) : given && ownFilled(agents, heard, to, message, told, waits, [given.own, ...given.more.filter((one) => isSaidIn([message], one))].join(' '))
  if (!given || (all && 'asks' in all) || went >= thingsIn(given.own, tongue).length + given.more.length) return all
  const loose = given.more.filter((one) => !namedIn(agents, one).length && ![PUTS_RIGHT, TELLS_AGAIN, TELLS_ONE, ONE_DOES].some((is) => is.test(one)) && !waits.some((its) => shares(one, its)) && !isSaidIn([message, ...told], one)).map((one) => one.replace(LEADS, '').replace(/,?\s+please(?=[.!]*$)/iu, '').replace(/^\p{Ll}/u, (first) => first.toUpperCase()))
  return loose.length ? { message: all?.message ?? message, more: order(asOne(loose.join(' '))) } : all
}
/** [one] is in what goes already, in their words or nearly so. */
const isSaidIn = (went: readonly string[], one: string): boolean => { const its = content(one.replace(LEADS, '')), has = new Set(went.flatMap((each) => content(each))); return its.length > 0 && its.filter((word) => has.has(word)).length * 2 > its.length }
/** [message] with what it lacks of [given], which is surely for [to]. */
function ownFilled(agents: ChiefAgent[], heard: string, to: readonly string[], message: string, told: readonly string[], waits: readonly string[], given: string): { message: string } | { asks: string } | undefined {
  const tongue = tongueOf(heard), parts = PUTS_RIGHT.test(given) || TELLS_AGAIN.test(given) || TELLS_ONE.test(given.replace(/^\S+/u, '')) || ONE_DOES.test(given) ? [] : thingsIn(given, tongue)
  if (parts.length < 2 || !isClean(parts) || (tongueOf(message, tongue) !== tongue && !plain(message).split(' ').every((word) => ` ${plain(heard)} `.includes(` ${word} `)))) return undefined
  const went = [message, ...told].flatMap((one) => thingsIn(one, tongue, true)).map((one) => one.words)
  // As many things went as they gave it: it is said in other words.
  if (went.length >= parts.length) return undefined
  const bag = (words: string): string[] => { const all = content(words); return all.length ? all : plain(words).split(' ') }, of = parts.map(({ words }) => bag(words)), goes = went.map((one) => new Set(bag(one))), all = new Set(goes.flatMap((one) => [...one]))
  const near = goes.map((one) => of.map((words) => words.filter((word) => one.has(word)).length)), isIn = of.map((words, n) => words.every((word) => all.has(word)) || near.some((one) => one[n]! > 0 && one[n] === Math.max(...one)))
  // "Tell Docs to hold the letters, and is the price page live?" asks Chief. Of one that is asked something, what else they want to know is for it.
  const asksMore = asksToKnow(parts[0]!.words, tongue) && !heard.trimEnd().endsWith('?')
  const lacks = parts.map((one, n) => ({ ...one, n })).filter(({ words, n }) => !isIn[n] && (n === 0 || asksMore || !asksToKnow(words, tongue)) && !TO_ME.test(plain(words)) && !isMine(plain(words)) && !waits.some((one) => shares(words, one)) && !namedIn(agents, words).length), first = isIn.indexOf(true)
  if (!lacks.length || first < 0) return undefined
  if (lacks.some(({ words }) => { const does = asksToKnow(words, tongue) ? words.replace(ASKS_IT, '') : words; return MAY_WAIT.test(does) || saysWhen(does) })) return new Set(namedIn(agents, heard).map(({ id }) => id)).size > to.length ? undefined : { asks: order(asOne(given)) }
  const isAsked = (words: string): boolean => asksToKnow(words, tongue), upper = (words: string): string => words.replace(/^\p{Ll}/u, (one) => one.toUpperCase()), lower = (words: string): string => words.replace(/^\p{Lu}(?=\p{Ll}|\s)/u, (one) => one.toLowerCase())
  const joined_ = (before: string, joins: string, words: string): string => {
    const word = joins.replace(/[\s,.;!]+|please/giu, ' ').trim().toLowerCase() || (tongue === 'vi' ? 'và' : 'and'), bare = before.trim().replace(/[\s,.;]+$/u, '')
    if (/[?!]$/u.test(bare)) return `${bare} ${upper(word)} ${words}`
    return `${bare}${/[,.;]/u.test(joins) || / and /u.test(bare) ? ',' : ''} ${word} ${lower(words)}`
  }
  // Told by itself, a question is one: "how many pages there are" says nothing.
  const own = (words: string, isFirst: boolean): string => (!isAsked(words) ? words : tongue === 'en' ? `tell me ${words}` : isFirst ? `${words}?` : words)
  const lead = lacks.filter(({ n }) => n < first), after = lacks.filter(({ n }) => n > first)
  let whole = lead.length ? upper(own(lead[0]!.words, true)) : message.trim()
  for (const one of lead.slice(1)) whole = joined_(whole, one.joins, own(one.words, false))
  if (lead.length) whole = joined_(whole, parts[lead.at(-1)!.n + 1]!.joins, lower(message.trim()))
  for (const one of after) whole = joined_(whole, one.joins, own(one.words, false))
  return { message: /[.!?…]$/u.test(whole) ? whole : `${whole}.` }
}

/** What is for every one of [to], and what is for others. */
const partsOf = ({ each }: Each, to: readonly string[]): { own: Own[]; others: Own[] } => ({ own: each.filter(({ agents }) => to.every((id) => agents.includes(id))), others: each.filter(({ agents }) => !to.every((id) => agents.includes(id))) })
/** The parts of [text] that are for every one of [to]; none where nobody can tell. Undefined: it does not say what is for whom. */
const ownIn = (agents: ChiefAgent[], text: string, to: readonly string[]): Own[] | undefined => { const is = eachIn(agents, text); return is === undefined ? undefined : is === 'unsure' || is.lead || is.all ? [] : partsOf(is, to).own }
const does_ = (words: string): boolean => startsDoing(behindWhen(words).replace(/^not (?:to )?/iu, ''), tongueOf(words))
/** "Bakery nướng bánh": a verb that no list has is one all the same, unless it begins as a thing does, "cái thực đơn". Put behind that of the one before, it had been "in nướng bánh" (2027-01-01). */
const IS_THING = /^(?:cái|mấy|tấm|bản|chiếc|cuốn|quyển|tờ|danh|những|các|con|một|hai|ba|bài|trang|phần|của|cả|bảng|thực đơn)(?= |$)/iu
/** "Garden how many pages there are" is asked that. "And Garden when it is done" says when, and not what. */
const isWhole = (words: string): boolean => does_(words) || (!/^(?:when|if) /iu.test(words) && asksToKnow(words, tongueOf(words))) || (tongueOf(words) === 'vi' && / /u.test(words.trim()) && !IS_THING.test(words))
/** The part of [words] that [to] may read. Null: whose a part is cannot be told. Undefined: it is one for all of them. [isJudged]: what they are to do is looked for in it, and "delete the drafts,
 *  and tell Shop the old photos" has that in the part of the other: undefined as well. */
export function partOfEach(agents: ChiefAgent[], words: string, to: readonly string[], isJudged = false): string | null | undefined {
  const is = eachIn(agents, words)
  if (is === undefined) return undefined
  const own = is === 'unsure' || !to.length ? [] : partsOf(is, to).own
  if (isJudged && is !== 'unsure' && !is.lead && !own.every((one) => one.isDoing || isWhole(one.words))) return undefined
  return is === 'unsure' || !own.length ? null : `${is.lead}${is.lead ? ' ' : ''}${[...own.map(({ said }) => said), ...(is.all ? [is.all] : [])].join(', ').replace(/([?])?$/u, (end) => end || '.')}`
}
const FORBIDS = /^(?:don['’]?t|do not|never|đừng|không được)(?= )/iu
/** [text] holds an order that calls another than [to] by name at its head: "Garden, delete the old lists. Bakery, don't pay Dana.", for Bakery. All of it had gone to Bakery, the delete too (2027-01-02).
 *  "Bakery is closed today", "ask Bakery for the list" and "tell me what Bakery said" are for the one who is told. */
export const callsAnother = (agents: ChiefAgent[], text: string, to: readonly string[]): boolean => to.some((id) => callsOther(agents, text, id))
function callsOther(agents: ChiefAgent[], text: string, to: string): boolean {
  const named = namedIn(agents, text), others = named.filter(({ id }) => id !== to)
  if (!others.length) return false
  const pattern = (some: typeof named): string => some.map(({ heard }) => within(named, heard)).sort((a, b) => b.length - a.length).join('|')
  const isToo = named.length > others.length, name = new RegExp(String.raw`^(?:${pattern(named)})(?![\p{L}\p{M}\p{N}])`, 'iu'), isBehindOne = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${pattern(named)})$`, 'iu')
  // What is quoted calls nobody, but a name that is written so.
  const said = text.replace(/"[^"]*"|“[^”]*”/gu, (one) => (named.some(({ heard }) => plain(one) === heard) ? one : '_'.repeat(one.length)))
  const heads = new RegExp(String.raw`(^|[.!?;…]\s+|,\s+)(?:(?:and|then|but|so|now|also|please|hey|hi|okay|ok|you|và|còn|rồi|này|ê)[\s,]+)*(?:${pattern(others)})(?![\p{L}\p{M}\p{N}])(\s*[,:])?\s+(?=(\S.*))`, 'giu')
  // "Tell Garden to delete the map and ask Bakery how long it takes.": Bakery is told something itself, and so is Garden. "Bakery, ask Garden for the list." and "Ask Garden for the bakery list." are all for Bakery.
  const tells = String.raw`(?:${TELLING}|have|let|get)\s+(?:(?:the|con|bên)\s+)?`, mine = pattern(named.filter(({ id }) => id === to)), end = String.raw`(?![\p{L}\p{M}\p{N}])`, lead = String.raw`(?:(?:and|then|but|so|now|also|please|hey|okay|ok|và|còn|rồi)[\s,]+)*`
  const toldIn = (names: string, text: string): string[] => [...text.matchAll(new RegExp(String.raw`(?:^|[,;]\s+|\s(?:and|then|but|và|còn|rồi)\s+)${lead}${tells}(?:${names})${end}\s*(?=(.*))`, 'giu'))].map((one) => one[1]!), isCalled = (text: string): boolean => new RegExp(String.raw`^\s*${lead}(?:${mine})${end}`, 'iu').test(text)
  // "… and let Bakery know", "… then tell Bakery it is done" and "… and ask Bakery for the list" may be for the first to do.
  const isOrdered = (does: string): boolean => /^(?:not )?to (?=\S)/iu.test(does) || ASKS_IT.test(does) || (startsDoing(does, tongueOf(does)) && !/^(?:know|là|rằng|biết)(?![\p{L}\p{M}])/iu.test(does))
  if (isToo) {
    const all = said.split(/(?<=[.!?;…])\s+/u)
    // "Tell Site to stop the cleaning … tell Docs the same": Docs is told that very thing.
    if (!all.some((one) => toldIn(mine, one).some((does) => /^(?:to )?(?:do )?(?:the same|that too|như vậy|y vậy|vậy luôn)(?![\p{L}\p{M}])/iu.test(does))) && all.some((one) => toldIn(mine, one).length || isCalled(one)) && all.some((one) => !isCalled(one) && toldIn(pattern(others), one).some(isOrdered))) return true
  }
  return [...said.matchAll(heads)].some(({ 1: start = '', 2: cut, 3: behind = '', index }) => {
    // "Garden, Bakery, stop the work." calls both.
    if (start.startsWith(',') && isBehindOne.test(said.slice(0, index))) return false
    // "Garden, when you are done, print the map." orders it as "Garden, print the map." does.
    const whole = behind.replace(/^(?:(?:please|just|also)\s+)+/iu, ''), does = behindWhen(whole), isDoing = ASKS_YOU.test(does) || FORBIDS.test(does) || startsDoing(does, tongueOf(does))
    // "Bakery test results are in." calls nobody either.
    if (!cut) return isDoing && isToo && !start.startsWith(',')
    const [first = ''] = plain(does).split(' ')
    // "Bakery, next door, is closed.", for Garden, is what Garden is told.
    return isDoing || (isToo && !start.startsWith(',') && / /u.test(does.trim()) && !name.test(does) && ![THE, JOINS, OF_IT].some((some) => some.has(first)) && !STANDS.test(plain(does)))
  })
}
/** What of [text] may go to those of [to], or be offered to them: all of it, or where it calls another by name what is theirs in it. Undefined: that cannot be told, and nothing of it may. */
export function ownWordsFor(agents: ChiefAgent[], said: string, to: readonly string[]): string | undefined {
  const text = withoutClock(agents, said)
  if (!callsAnother(agents, text, to) || (to.length > 1 && splitFor(agents, text, to))) return text
  const own = ((to.length === 1 ? ownIn(agents, text, to) : undefined) ?? []).filter((one) => one.isDoing || one.words.endsWith('?') || isWhole(one.words))
  const words = own.length === 1 ? order(own[0]!.words) : undefined
  return words === undefined || callsAnother(agents, words, to) ? undefined : words
}
/** "Tomorrow tell Bakery to …", "first ask Bakery …": what is to be done comes behind that. */
const FIRST = /^(?:(?:please|first|then|now|next|later|today|tonight|tomorrow|(?:on |this |next )?(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:at|by) \S+)[\s,]+)+/iu
/** "…, no, stop": they go back on it in the same sentence. */
const BACK_IN = /[,;]\s*(?:no|wait|sorry|actually|stop|cancel|never ?mind|forget)(?![\p{L}\p{M}])/iu
/** Behind what the first is to do, others are told the same: "and tell Bakery too", "Bakery as well", "and the same for Bakery". [names]: theirs. What the first is to do with one of them is its own: "send it to Bakery too", "ask Bakery for the list, and Harbor too". What all of them are to do; undefined: it is not so. */
function sameTold(agents: ChiefAgent[], words: string, names: readonly string[]): string | undefined {
  const name = String.raw`(?:the\s+)?(?:${names.map((one) => literalName(one)).join('|')})(?![\p{L}\p{M}\p{N}])`, and = String.raw`(?:\s*[,.;]\s*(?:(?:and|then|also|và|rồi|còn|cả)\s+)*|\s+(?:(?:and|then|also|và|rồi|còn|cả)\s+)+)`, tells = `(?:(?:${TELLING}|have|let|get)\\s+)`
  const its = words.trim().replace(/,?\s+(?:please|thanks|nhé|nha)(?=[\s.!]*$)/iu, '').replace(/[\s.!]+$/u, ''), all = `(?:${names.map((one) => literalName(one)).join('|')})`
  // "To Shop and Lamp, and Bakery too": a name right behind another, with no comma, is of the same list.
  const ends = new RegExp(String.raw`(?:(?<!(?<![\p{L}\p{M}\p{N}])${all})|(?=\s*[,.;]))(?:${and}(?:${tells}(?:the\s+)?)?${all}(?:\s+(?:too|also|as\s+well))?)+$`, 'iu')
  const isFor = new RegExp(String.raw`^(.*\S)${and}(?:(?:the\s+)?same(?:\s+goes)?\s+(?:for|to|with)|so\s+(?:should|must|can|does)|(?:y|như)\s+vậy\s+(?:cho|với))\s+${name}(?:${and}${name})*(?:\s+(?:too|also|as\s+well))?$`, 'iu').exec(its), is = isFor ?? new RegExp(String.raw`^(.*\S)${and}${tells}?${name}(.*)$`, 'iu').exec(its)
  if (!is) return undefined
  const same = plain(is[2] ?? ''), bare = (one: string): string => one.replace(/[\s,.;:]+$/u, ''), own = bare(bare(is[1]!).replace(ends, '').replace(/(?:[\s,]+(?:and|then|và|rồi|còn))+$/iu, ''))
  if (!isFor && (!SAME.test(same) && !/^(?:should|must|can) too$/u.test(same) || /^(?:to )?(?:do )?(?:it|that|so)$/u.test(same))) return undefined
  return does_(own) && !namedIn(agents, own).some(({ heard }) => new RegExp(String.raw`${tells}(?:the\s+)?${literalName(heard)}(?![\p{L}\p{M}\p{N}])`, 'iu').test(own)) ? own : undefined
}
export interface AllOfOne {
  agent: string
  /** What it is to do: the sentence that the other is named in, and what is tied to it. */
  words: string
  /** Sentences of their own behind that, which name nobody and may be for it too. */
  more: string
  /** More than one thing is in it, or the other is only spoken of: no part of it is to be told to that one. */
  isMore: boolean
  /** What they said behind that, to Chief or of another: "How is Site doing?" went to Garden with its order (2027-01-02). */
  rest: string
}
/** "Garden, when you are done, tell Bakery to start." and "Garden, ask Bakery for the list and print it.": all of it is for the one that it calls, whoever else is named in it. Bakery had been offered "start" without the "when" (2027-01-02).
 *  Undefined: it is not so, or nobody can tell. */
export function allOfOne(agents: ChiefAgent[], heard: string): AllOfOne | undefined {
  const is = calledIn(agents, heard)
  if (!is || is.same !== undefined) return undefined
  const { id, words, others, more, rest } = is
  if (!does_(words.replace(FIRST, '')) || callsAnother(agents, words, [id])) return undefined
  const isTold = others.some((one) => new RegExp(String.raw`(?:${TELLING}|have|let|get)\s+(?:the\s+)?${literalName(one.heard)}(?![\p{L}\p{M}\p{N}])`, 'iu').test(words))
  return { agent: id, words: order(words), isMore: !isTold || thingsIn(words, tongueOf(heard)).length > 1, more: more.join(' '), rest: rest.join(' ') }
}
/** "Tell Garden to print the map, and Bakery too.": who is to do it, all of them, and what. Where the model told Garden alone, or nobody, Bakery had got nothing, and they heard nothing of that (2027-01-02). */
export function sameFor(agents: ChiefAgent[], heard: string, went: ReadonlyArray<{ agents: readonly string[]; words: string }> = []): { agents: string[]; words: string } | undefined {
  const is = calledIn(agents, heard)
  if (is?.same === undefined) return undefined
  // Who is told stands behind the order. "Open the shop page, and Bakery too.": what is named in it is its thing.
  const own = is.same, behind = is.words.trim().slice(own.length), told = namedIn(agents, behind).map(({ id }) => id), whole = { agents: [is.id], words: order(is.words) }
  if (!told.length) return undefined
  // "Send the map to Shop and Bakery too.": with no comma, it is one more that the map goes to.
  // "Check what to print and Bakery too." has nobody there.
  const isTo = /(?<!(?<!\p{L})(?:what|how|when|where|which|whom?|start|try|remember)\s+)(?<!\p{L})to\s+[\p{L}\p{M}\p{N}\-]+$/iu.test(own)
  if (/^\s+(?:and|và)\s/iu.test(behind) && !new RegExp(String.raw`(?:${TELLING}|have|let|get)\s`, 'iu').test(behind) && (isTo || namedIn(agents, own).some((one) => new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?<!(?<!\p{L})the\s+)${literalName(one.heard)}$`, 'iu').test(own)))) return whole
  // "Print the map and the docs too.": one more thing, or somebody. What the model told the first says which: without the docs in it, nobody has that part yet.
  const isThe = /^[\s,.;]*(?:(?:and|then|also)\s+)*the\s+(?:(?!(?:to|same)(?!\p{L}))[\p{L}\p{M}\p{N}\-]+\s+){1,3}(?:too|as well|also)[\s.!]*$/iu.test(behind.replace(/,?\s+(?:please|thanks)(?=[\s.!]*$)/iu, ''))
  if (isThe && !went.some((one) => one.agents.some((id) => told.includes(id)) || (one.agents.includes(is.id) && !namedIn(agents, one.words).some(({ id }) => told.includes(id))))) return whole
  return { agents: [...new Set([is.id, ...told])], words: order(own) }
}
/** The one that [heard] calls, and what stands behind its name, where that names others. [same]: what those are to do as well. Undefined: each has its own, or it is taken back, or nobody can tell. */
function calledIn(agents: ChiefAgent[], heard: string): { id: string; words: string; others: Array<{ id: string; heard: string }>; same: string | undefined; more: string[]; rest: string[] } | undefined {
  const named = namedIn(agents, heard)
  if (new Set(named.map(({ id }) => id)).size < 2 || eachIn(agents, heard) !== undefined) return undefined
  for (const { id, heard: name } of named) {
    const [, asks, all] = new RegExp(String.raw`^\s*(?:(?:hey|hi|hello|ok|okay|alright|so|and|now|please|này|ê)[\s,]+)*(?:((?:can|could|would) you )?(?:please )?(?:tell|ask) (?:the )?)?${literalName(name)}(?:\s*[,:]\s*|\s+to\s+)(\S.*)$`, 'isu').exec(heard) ?? []
    if (all === undefined) continue
    const { own, more, rest } = inSentences(all, tongueOf(heard), (one) => !namedIn(agents, one).length), words = own.replace(/\?$/u, (mark) => (asks ? '' : mark)), others = namedIn(agents, words).filter((one) => one.id !== id)
    // Taken back, or put right, or the other is named only behind it: nobody can tell here.
    if (!others.length || words.includes('?') || BACK_IN.test(words) || rest.some((one) => OF_THE_ORDER.test(plain(one)) || PUTS_RIGHT.test(one) || (!one.endsWith('?') && namedIn(agents, one).some((its) => its.id === id)))) return undefined
    // "…, and tell Bakery to do the same": that one is told by Chief, as Garden is. "When you are done, tell Bakery to do the same." is for Garden to do.
    return { id, words, others, same: sameTold(agents, words, others.map((one) => one.heard)), more, rest }
  }
  return undefined
}
/** [message], for [to], has what stands with the name of another in [heard], or in what Chief had [asked] them. 'unsure': nobody can tell whose it is. */
export function isAnothersToo(agents: ChiefAgent[], { heard, asked }: { heard: string; asked?: string }, to: readonly string[], message: string): Each | 'unsure' | undefined {
  const now = eachIn(agents, heard), is = now ?? (asked === undefined ? undefined : eachIn(agents, asked))
  if (is === undefined) return undefined
  if (is === 'unsure') return now && to.length > 1 ? 'unsure' : undefined
  const { own, others } = partsOf(is, to)
  // "…, but Garden should keep the map.", and the order that the model wrote for Garden has nothing of it.
  const has_ = new Set(content(message))
  if (now && own.some(({ but }) => but !== undefined && content(but).some((word) => !has_.has(word) && !has_.has(word.replace(/s$/u, ''))))) return is
  if (!others.length || (now && !is.each.some((one) => one.agents.some((id) => to.includes(id))))) return undefined
  if (now && !own.length && !is.all) return is
  // "Draw the map, then ask Bakery for the menu." is for the one that is to ask.
  const every = is.each.map(({ words }) => new Set(content(words))), common = [...every[0]!].filter((word) => every.every((one) => one.has(word)))
  // "Garden to print the map, and Bakery the menu": to print is for both.
  const has = new Set([...common, ...is.each.flatMap(({ words }) => content(plain(words).split(' ')[0]!)), ...content(`${is.lead} ${own.map(({ words }) => words).join(' ')} ${is.all} ${now ? '' : heard}`)]), words = plain(message).split(' ')
  // "Use the same green as the doors on the stage." only says whose green that is.
  const its = message.replace(/(?<=\bthe same\b[^.,]*?)\sas\s(?:(?!\sand\s)[^.,])*/giu, '')
  const asksIt = namedIn(agents, message).some(({ id, heard: name }) => !to.includes(id) && [TELLS, OF_IT].some((some) => some.has(words[words.indexOf(name.split(' ')[0]!) - 1] ?? '')))
  // "Tell Site to draft an invitation, and Garden to hang it up.": what "it" is stands in the part for Site, and only what Site is to do with it is not for Garden.
  const isOfIt = own.some((one) => POINTS.test(plain(one.words))), mine = new Set(own.flatMap((one) => content(one.words)))
  const theirs = new Set(isOfIt ? others.flatMap((one) => content(one.words).slice(0, 1)).filter((word) => !mine.has(word)) : others.flatMap((one) => content(one.words)).filter((word) => !has.has(word)))
  return !asksIt && content(its).some((word) => theirs.has(word)) ? is : undefined
}

const order = (words: string): string => { const is = words.replace(/^not (?:to )?/iu, 'do not ').replace(/^\p{Ll}/u, (first) => first.toUpperCase()); return /[.!?…]$/u.test(is) ? is : `${is}.` }
/** What goes to whom, of a message that has something of its own for each. */
export interface Part { agents: string[]; message: string; isDoing?: true }
/** [message] says itself who gets what: what goes to whom of [to], each alone. Null: it does, and a part of it is no order by itself. Undefined: it is one for all of them. */
export function splitFor(agents: ChiefAgent[], message: string, to: readonly string[]): Part[] | null | undefined {
  const is = eachIn(agents, message)
  if (is === undefined) return undefined
  if (is === 'unsure') return null
  const all = is.each.flatMap(({ agents: of, words, isDoing }) => {
    const its = of.filter((id) => to.includes(id)), isOne = is.lead !== '' || isDoing === true || isWhole(words)
    return its.length ? [{ agents: its, ...(isDoing && !isWhole(words) && { isDoing }), message: isOne ? order(`${is.lead}${is.lead ? ' ' : ''}${[words, ...(is.all ? [is.all] : [])].join(', ')}`) : undefined }] : []
  })
  const isAll = to.every((id) => all.some((one) => one.agents.includes(id)))
  return isAll && all.every((one): one is Part => one.message !== undefined) ? all : null
}
/** "Yes, but not before six.", to [message], which has something of its own for each: that with the limit in it. It is for the one whose matter it names, and for each of them where it names none.
 *  Undefined: the model has to tell. */
export function limitEach(agents: ChiefAgent[], message: string, to: readonly string[], limit: string, nameOf: (id: string) => string): string | undefined {
  const each = splitFor(agents, message, to), its = content(limit)
  if (!each || each.length < 2 || NARROWS.test(plain(limit))) return undefined
  const named = namedIn(agents, limit)
  // "But Bakery should wait until Friday." is for Bakery, whose order has it then without the name.
  if (named.length) {
    const [lead = ''] = /^(?:(?:but|and|nhưng|còn|mà)\s+)?/iu.exec(limit) ?? [], from = limit.slice(lead.length).replace(/^(?:tell|ask|have|let|bảo|nhắn|nhờ)\s+/iu, ''), name = nameOf(named[0]!.id)
    const rest = from.toLowerCase().startsWith(`${name.toLowerCase()} `) ? from.slice(name.length).trim().replace(/^(?:(?:should|must|has to|needs to|is to|to|phải|nên|thì|cứ)\s+)+/iu, '') : '', its_ = each.find((one) => one.agents.length === 1 && one.agents[0] === named[0]!.id)
    return named.length === 1 && /\s/u.test(rest) && its_ ? joined(agents, each.map((one) => ({ ...one, words: one === its_ ? withLimit(one.message, `${lead}${rest}`) : one.message })), nameOf) : undefined
  }
  const matters = each.map((one) => new Set(content(one.message.replace(/^\S+/u, '')))), of = each.filter((_, n) => its.some((word) => matters[n]!.has(word)))
  if (of.length > 1 && of.length < each.length) return undefined
  return joined(agents, each.map((one) => ({ ...one, words: !of.length || of.includes(one) ? withLimit(one.message, limit) : one.message })), nameOf)
}
const TAKES = /(?:^| )(?:yes|yeah|yep|ok|okay|sure|only|just|do|send|go|both|all|ừ|ừm|có|được|ok|chỉ|mỗi|gửi|làm|cả hai|hết)(?= |$)/u
const LEAVES = /(?:^| )(?:no|nope|not|don t|nothing|without|except|skip|leave|wait|hold|neither|none|nor|không|đừng|khỏi|trừ|chưa|khoan|để sau)(?= |$)/u
const ALL = /(?:^| )(?:both|all|cả hai|hết|tất cả)(?= |$)/u
/** Said beside them, and of neither: "only the map for now, please". */
const BESIDE = new Set('yes yeah yep ok okay sure no nope not don only just do send go ahead both all of them it that one with to for leave out without except skip wait hold on nothing neither none nor please thanks now and but then ừ ừm có được không đừng khỏi trừ chưa khoan chỉ mỗi thôi gửi làm cả hai hết tất luôn đi nhé nha nhưng mà còn thì là cái con bên phần việc cho để sau đã the a an is are'.split(' '))
/** "Yes, but not Bakery.", "Only the map.", "The map yes, the menu no.", to [message], which has something of its own for each: which of it goes. [isSaid]: in so many words, and as it was read back to
 *  them; "Not Bakery." alone is no yes to the rest. Undefined: there is more in it than that, or it cannot be told. "Yes to the map, no to the menu." had sent both (2027-01-01). */
export function someOf(all_: ChiefAgent[], message: string, to: readonly string[], said: string): { each: Part[]; isSaid: boolean } | undefined {
  // A name that was just read back is of that one, and not of another that has or had it too.
  const its = new Set(all_.filter(({ id }) => to.includes(id)).map(({ name }) => plain(name))), agents = all_.filter(({ id, name }) => to.includes(id) || !its.has(plain(name)))
  // "All but Bakery."
  const each = splitFor(agents, message, to), heard = said.replace(/(?<![\p{L}\p{N}])(all|both|everything|everybody|everyone) (?:but|except(?: for)?)(?= )/giu, 'yes, not')
  if (!each || each.length < 2 || /[?]/u.test(heard)) return undefined
  const words = each.map((one) => plain(one.message).split(' ').slice(1)), own = words.map((its, n) => new Set(its.filter((word) => !BESIDE.has(word) && !words.some((other, at) => at !== n && other.includes(word))))), shared = new Set(each.flatMap((one) => plain(one.message).split(' ')))
  const goes = new Map<number, boolean>()
  let isAll = false, isYes = false, was: boolean | undefined
  const parts = heard.split(/[,.;:!…]+|(?<![\p{L}\p{N}])(?=(?:but|nhưng|còn)(?![\p{L}\p{N}]))|(?<![\p{L}\p{N}])(?:and|và)(?=\s+(?:yes|no|not|không|đừng|khỏi)(?![\p{L}\p{N}]))/iu).map((one) => one.trim()).filter(Boolean)
  for (const part of parts) {
    const text = plain(part), named = namedIn(agents, part)
    if (named.some(({ id }) => !each.some((one) => one.agents.includes(id)))) return undefined
    const names = new Set(named.flatMap((one) => one.heard.split(' '))), all = text.split(' ')
    const of = each.flatMap((one, n) => (named.some(({ id }) => one.agents.includes(id)) || all.some((word) => own[n]!.has(word)) ? [n] : []))
    // A word that neither names one of them nor takes or leaves it says more: "the menu not before six".
    if (!all.every((word) => BESIDE.has(word) || names.has(word) || shared.has(word))) return undefined
    const isOut = LEAVES.test(text), isIn = !isOut && TAKES.test(text)
    if (isOut && /(?:^| )(?:only|just|chỉ|mỗi)(?= |$)/u.test(text)) return undefined
    if (!of.length) {
      // "No, only the map.": the no is to all of it, and what stands behind it is what goes.
      if (isOut && ALL.test(text)) return undefined
      if (ALL.test(text)) isAll = true
      if (isOut) { was = false; isYes = false } else if (isIn) { was = true; isYes = true }
      continue
    }
    // "Not the map, the menu.": nobody can tell whether that is two that are left out, or one of them and the other.
    if (!isOut && !isIn && was === false && !/^(?:but|nhưng|còn) /u.test(text)) return undefined
    for (const n of of) { if (goes.has(n) && goes.get(n) !== !isOut) return undefined; goes.set(n, !isOut) }
    if (isIn) isYes = true
    was = !isOut
  }
  if (!goes.size) return isAll && isYes ? { each, isSaid: true } : undefined
  const isNamed = [...goes.values()].some(Boolean), some = each.filter((_, n) => (isNamed && !isAll ? goes.get(n) === true : goes.get(n) !== false))
  return some.length ? { each: some, isSaid: isYes } : undefined
}
/** Only a part of it is wanted, and which of them goes at all is open. */
const NARROWS = /(?:^| )(?:only|just|except|chỉ|trừ|mỗi)(?= |$)/u
const isSame = (one: string, other: string): boolean => { const [a, b] = [one, other].map((words) => plain(words).replace(/^just /u, '').replace(/^don t /u, 'do not ')); return a === b }
const POINTS = /(?:^| )(?:it|its|them|that|this|those|these|one|the same|nó|đó|đấy|này|chúng|cái ấy)(?= |$)/u
/** Said so that each part stands with its name, "Garden to publish the map, and Bakery to publish the menu", and can be told apart again. Undefined: it cannot. */
export function joined(agents: ChiefAgent[], all: ReadonlyArray<{ agents: string[]; words: string; isDoing?: true }>, nameOf: (id: string) => string): string | undefined {
  const isVi = all.some(({ words }) => tongueOf(words) === 'vi'), inner = (words: string): string => words.trim().replace(/[.!…]+$/u, '').replace(/^\p{Lu}(?!\p{Lu})/u, (first) => first.toLowerCase())
  if (all.length < 2 || !all.every(({ words, isDoing }) => (isDoing || isWhole(words)) && !/[.!?…]\s/u.test(words.trim()) && !/\?[.]?$/u.test(words.trim()))) return undefined
  const parts = all.map((one) => `${namesSaid(one.agents.map(nameOf), isVi ? 'vi' : 'en')} ${isVi || ASKS_IT.test(one.words) ? inner(one.words) : toDo(inner(one.words))}`), said = `${parts.slice(0, -1).join(', ')}, ${isVi ? 'còn' : 'and'} ${parts.at(-1)}`
  const again = splitFor(agents, said, all.flatMap((one) => one.agents))
  return again?.length === all.length && again.every((one, n) => one.agents.join() === all[n]!.agents.join() && isSame(one.message, all[n]!.words)) ? said : undefined
}
/** What [joined] made, as they are asked for all of it. */
export const eachSaid = (all: string, tongue: Tongue): string => { const what = all.trim().replace(/[.!…]+$/u, ''); return tongue === 'vi' ? `Bảo ${what}, đúng không?` : `Should I ask ${what}?` }
/** "Ask both Garden and Bakery to publish the hours.", to just those: "Publish the hours." They said it of them, to Chief. */
export function toThem(agents: ChiefAgent[], message: string, to: readonly string[]): string {
  const words = message.trim(), named = namedIn(agents, words)
  if (to.length < 2 || !to.every((id) => named.some((one) => one.id === id))) return message
  const names = [...new Set(named.filter(({ id }) => to.includes(id)).map(({ heard }) => heard))].sort((a, b) => b.length - a.length).map((one) => within(named, one)).join('|')
  const own = new RegExp(`^(?:please )?(?:(?:tell|ask|have|get|let|bảo|nhờ|kêu|nhắn|dặn|nói với) )?(?:(?:both|all \\w+|cả(?: hai| ba)?),? )?(?:(?:the |con |bên )?(?:${names})(?:,? (?:and|và|với|cùng) |, ?|,? )){2,}(?:(?:each|both|all|mỗi (?:bên|đứa|con)|đều) )?(?:(?:to|should|must|phải|nên|hãy) )?(?:(?:each|both|all) )?(?!(?:to|for|about|whether|if|what|when|who|how|why|where|which|that|là|rằng|,|:) )(?=\\p{L})`, 'iu')
  const lead = own.exec(words)?.[0], rest = lead === undefined ? '' : words.slice(lead.length).replace(/[.!…]+$/u, '')
  // "Tell Garden and Bakery we are closing." is no order, and stays as they said it.
  return rest !== '' && (/^(?:bảo|nhờ|kêu) | (?:to|should|must|phải|nên|hãy) $/iu.test(lead!) || /^not /iu.test(rest) || startsDoing(rest, tongueOf(rest))) ? order(rest) : message
}
