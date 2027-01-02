/**
 * What the model says that is so by what code knows: nobody is asked whether it claims that something went (claims.ts). True answers were thrown away for that, and the model asked anew:
 * "I told Docs to keep the booklet at eight pages." to who asked what Docs was told, and "The family ticket, since five guests get one price." to who asked which would work better (2027-01-01).
 * It is so only word for word: whatever is told in other words goes to the judge, as before.
 */
import { LATELY_MS, type Exchange } from './brief.js'
import { isStopping } from './change.js'
import type { Becomes } from './changed.js'
import { COMMON, content, isOrder, isQuestion, plain, shares, tongueOf } from './heard.js'
import { literal } from './literal.js'
import type { Decision } from '../types.js'

/** What is remembered of the talk at once. The file keeps a month of it (shared/share.ts). */
export const REMEMBERED = 50

/** What was sent to an agent, or was to be. */
export interface Went { who: string; went: string; /** When, in ms, and how long that is ago. */ at: number; ago: number; /** It reached whom it was for. */ isThere: boolean; /** It did not, and that is known. */ isLost?: true; /** Which it was of what went then. */ nth?: number; /** What it makes of those before it, where that was read (changed.ts), by their [orderKey]. */ makes?: ReadonlyMap<string, Becomes> }
/** Two of one breath have one time. */
export const orderKey = ({ at, nth = 0 }: Pick<Went, 'at' | 'nth'>): string => `${at} ${nth}`

/** What was sent of late, in its order. What did not arrive, or waits, is in it: behind that an older one is no answer. */
export const wentTo = (past: readonly Exchange[], nameOf: (id: string) => string, now: number): Went[] => past.filter(({ t }) => now - Date.parse(t) < LATELY_MS)
  .flatMap(({ t, sent }) => (sent ?? []).map(({ agent, ok, unknown, held, asks, unwanted, went = '', makes }, nth) => ({ who: nameOf(agent), went, at: Date.parse(t), nth, ago: now - Date.parse(t), isThere: ok && !unknown && !held && !asks && !unwanted && went !== '', ...(!ok && !unknown && !unwanted && { isLost: true as const }), ...(makes && { makes: new Map(makes.map((one) => [orderKey({ at: Date.parse(one.t), nth: one.nth }), one.is])) }) })))

const words = (text: string): string[] => plain(text).split(' ').filter(Boolean)
const named = (text: string, who: string): boolean => ` ${plain(text)} `.includes(` ${plain(who)} `)
/** They ask what was told, or whether it was. "Can you tell Site …?" and "Should we tell Site …?" want it told. */
const ASKS_TOLD = /^(?:(?:so|and|but|ok|okay|well|wait|sorry) )*(?:what (?:exactly |else )?(?:did (?:you|i|we) (?:just )?(?:tell|ask|say to|send)|(?:did|does) .+ (?:get|hear|know)|(?:was|were) .+ (?:told|asked))|(?:did|have) (?:you|i|we) (?:already |really )?(?:tell|told|ask|asked|send|sent|let) |(?:was|were) .+ (?:told|asked)|did .+ (?:get|hear) )/u
/** How one asks for it: no word of what it was. */
const ASKING = new Set('what exactly else did do does was were have has had just already really tell told ask asked say send sent let know get got hear heard about of to for the a an my our your that it this so and but ok okay well wait sorry you i we'.split(' '))
/** These are nothing of their own, and differ as it is told: "make it" for "make the booklet", "your bill" for "my bill". */
const SMALL = new Set('a an the to that it its them they their my your our you i we me us please'.split(' '))
const TIME = String.raw`(?:at \d{1,2}:\d{2}(?: ?[ap]\.?m\.?)?|just now|earlier|a (?:minute|moment) ago|a few minutes ago)`
const FRAME = new RegExp(String.raw`^(?:(?:yes|yeah|no)[,.]? )?(?:${TIME},? )?(?:(?:(?:(?:i|you|we) )?(?:just |already )?(?:told|asked)|you (?:had me|(?:told|asked) me to) (?:tell|ask)) (?<to>(?!me )[^,.:;]+?)|(?<of>[^,.:;]+?) (?:was|were) (?:told|asked))(?: ${TIME})?(?::|,)? (?:to |that )?(?=\S)`, 'iu')
const ONLY_IT = /^(?:to|that) /iu, TAIL = new RegExp(String.raw`,? (?:in your (?:own )?words|${TIME})$`, 'iu')

/** What turns it round, or holds it to a part, is never left out. */
const NOTS = new Set('not no never nobody avoid stop mustn needn aren isn don doesn didn won can shouldn without except'.split(' ')), TURNS = new Set([...NOTS, ...'from only before after until till all on off up down first last now yet'.split(' ')])
/** Every time that [one] names is when it went: "just", "a minute ago", "At 10:05". */
const isThen = (one: string, { at, ago }: Went): boolean => (!/\b(?:just|a minute ago|a moment ago|a few minutes ago)\b/iu.test(one) || ago < 10 * 60_000) && [...one.matchAll(/\b(\d{1,2}):(\d{2})\b/gu)].every(([, hour, minute]) => +hour! % 12 === new Date(at).getHours() % 12 && +minute! === new Date(at).getMinutes())
/** [told] is [went], word for word and in its order. Only what is not wanted instead may be left out: ", not ten". */
function isAsItWent(told: string, went: string, heard: string): boolean {
  const asked = new Set(words(heard)), isIt = /(?:^| )(?:it|that|them)(?= |$)/u.test(plain(told))
  const whole = went.replace(/[\s.!…]+$/u, ''), short = whole.replace(/, not (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\p{L}+(?:teen|ty))$/iu, '')
  return [whole, short].some((of) => {
    const its = words(of).filter((word) => !SMALL.has(word)), says = words(told).filter((word) => !SMALL.has(word))
    let at = 0
    for (const word of its) {
      if (says[at] === word) at++
      // "Make it eight pages.", to who asked about the booklet.
      else if (!(isIt && asked.has(word) && !ASKING.has(word) && !TURNS.has(word))) return false
    }
    return at > 0 && at === says.length
  })
}
/** The last of what went that they ask of, where it arrived: to whom they name, and with all that they say of it. */
function askedOf(heard: string, all: readonly Went[]): Went | undefined {
  const to = all.filter(({ who }) => named(heard, who)), of = to.length ? to : all.slice(-1)
  const at = of.findLastIndex(({ who, went }) => {
    const has = new Set([...words(went), ...words(who)]), stems = new Set(content(went))
    return words(heard).every((word) => ASKING.has(word) || has.has(word) || (content(word).length > 0 && content(word).every((one) => stems.has(one))))
  })
  // What came behind it and did not arrive may be of the same, in other words.
  return at >= 0 && of.slice(at).every((one) => one.isThere) ? of[at] : undefined
}

/** [one] tells what went before, just as it went, to who asks that. */
export function tellsWhatWent(one: string, asks: string, all: readonly Went[]): boolean {
  // "In the end" is the last of it, which is what is looked for.
  const heard = asks.replace(/ (?:in the end|finally)(?=[ ?.!,]|$)/giu, '').replace(/(?<=\bwhat .*) again(?=[ ?.!,]|$)/iu, '')
  const said = one.trim(), of = isQuestion(heard) && ASKS_TOLD.test(plain(heard)) ? askedOf(heard, all) : undefined
  if (!of || said.endsWith('?') || !isThen(said, of)) return false
  const frame = FRAME.exec(said), to = frame?.groups!.to ?? frame?.groups!.of, rest = said.slice((frame ?? ONLY_IT.exec(said))?.[0].length ?? said.length).replace(/[\s.!…]+$/u, '').replace(TAIL, '').replace(TAIL, '')
  return (to === undefined || plain(to) === plain(of.who)) && rest !== '' && isAsItWent(rest, of.went, heard)
}
/** "Did you tell Site about the sign?": whether it was told, and of what. */
const ASKS_WHETHER = /^(?:(?:so|and|but|ok|okay|well|wait|sorry) )*(?:did|have) (?:you|i|we) (?:already |really )?(?:tell|told|ask|asked) /u
const HAS_IT = /^(?:yes,? )?(\p{L}[^,.:;]*?) (?:has|got) it(?: (?:already|now))?(?:[.!]?$|(?:,? and |: )(?:is|(?:it )?says (?:it is|it['’]s)) ((?:at it|on it|(?:still )?working|(?:still )?(?:working on|at) ([^,.:;]+?))(?: now| right now)?)[.!]?$)/iu
/** So long ago at most it went, for an agent that works to be at that. */
const AT_IT_MS = 10 * 60_000
/** "Site has it and is at it now.", to who asks whether Site was told of the very thing that reached it. [worksOn]: what an agent that is at work works on, by its name, and nothing where it rests.
 *  What stands the other way round, with a no or a limit, is read by the judge, and so is work on anything that neither went there nor is its own. */
export function hasItNow(one: string, heard: string, all: readonly Went[], worksOn: (who: string) => string | undefined): boolean {
  const [, who = '', does, what] = HAS_IT.exec(one.trim()) ?? [], of = who && isQuestion(heard) && ASKS_WHETHER.test(plain(heard)) ? askedOf(heard, all) : undefined
  if (!of || plain(who) !== plain(of.who)) return false
  if (does !== undefined) {
    const own = worksOn(of.who)
    if (own === undefined || of.ago > AT_IT_MS || all.findLast((went) => went.who === of.who) !== of || !words(what ?? '').every((word) => SMALL.has(word) || word === 'and' || [...words(of.went), ...words(own)].includes(word))) return false
  }
  const its = new Set(words(of.went)), asked = words(heard).filter((word) => !ASKING.has(word) && !words(of.who).includes(word)), told = / to (.+)$/u.exec(plain(heard))?.[1]
  return asked.some((word) => !COMMON.has(word)) && asked.every((word) => its.has(word)) && !asked.some((word) => TURNS.has(word)) && ![...its].some((word) => NOTS.has(word)) && (told === undefined || isAsItWent(told, of.went, '') || isPartOf(told, of.went))
}
/** "to paint the sign", of "Paint the sign red.": its first words, and not one left out between them. */
const isPartOf = (told: string, went: string): boolean => { const [says, its] = [told, went].map((text) => words(text).filter((word) => !SMALL.has(word))) as [string[], string[]]; return says.length > 1 && says.every((word, i) => its[i] === word) }

/** They ask which would be better, and not how it stands. */
const ASKS_WHICH = /^(?:(?:so|and|but|ok|okay|well) )*(?:which (?:\p{L}+ )?(?:would|(?:is|s|looks|sounds|works|feels|seems) (?:\p{L}+ )?(?:better|best|\p{L}{2,}(?<!ev|nev|oth|und|aft|ov)er)|(?:do|would|should) (?:you|i|we) (?:prefer|recommend|suggest|take|pick|choose))|what (?:would|do) you (?:take|pick|do|choose|recommend|suggest|prefer|think)|what (?:would|s|is) (?:be )?(?:better|best|easier|cheaper|nicer|simpler|faster|safer))(?= |$)/u
/** "Green it is.", "The painter one, then.", "The fence goes blue.", "It is booked.": that sounds as if it was taken. */
const TAKEN = /(?:^| )(?:then|it is|it s|noted|done|ok|okay|set|made|put|sent|told|paid|chosen|taken|took|(?:has|have|had)(?! to )|live|out|they|under way|in place|on order|used|it will be|is in|on it|on its way|on the way|starts?|stops?|stays?|goes?|going|gone|getting|now|i|we|let|lets|ve|ll|\p{L}{3,}(?:ed|ing))(?= |$)/u
const SETTLES = /(?:^| )(?:it is|then|goes|(?:going|go|we go|ll go|ll take|ll use|taking|using) (?:with|for)?|settled|chosen|chốt|lấy|chọn|theo|dùng|vậy (?:là|thì)|thế (?:là|thì)|nhé|nha)(?= |$)|^(?:ok|okay|alright|all right|right|sure|got it|great|perfect|good|được|vâng|dạ|rồi|ừ)(?= )/u
/** "The dice it is.", "Going with the dice.", "Okay, the dice.": an open question is settled with one of its [options], and nothing else is said. It sounds as if the agent had it. */
export const settlesOn = (one: string, options: readonly string[]): boolean => {
  const said = plain(one), its = content(said.replace(new RegExp(SETTLES.source, 'gu'), ' '))
  return !one.trim().endsWith('?') && SETTLES.test(said) && its.length > 0 && options.some((option) => { const own = new Set(content(option)); return its.every((word) => own.has(word)) })
}
/** [one] is the pick, with its reason or without, to who asks which would be better: no word of it is that it was taken. [names]: the agents'. */
export const givesView = (one: string, heard: string, options: readonly string[], names: readonly string[]): boolean => {
  const said = plain(one), its = new Set(content(one.split(/[,;]? (?:since|because|as|so|for) /iu)[0]!))
  return isQuestion(heard) && ASKS_WHICH.test(plain(heard)) && !one.trim().endsWith('?') && !TAKEN.test(said) && !names.some((name) => named(one, name)) && options.some((option) => content(option).some((word) => its.has(word)))
}

const WAS = '(?:(?:was|were|has been|have been|had been|s been)(?: (?:just|already|also|both|only|then|now))* ', NOT_SO_MUCH = '(?! (?:for|whether|if|how|to (?:log|sign) in)(?: |$))'
const TOLD_TO = [
  // "Garden was to delete the old lists", and not "was to the left", nor "the plan for Garden was to start early".
  `(?<!(?:for|with|of|about|from|by) )x ${WAS}(?:(?:told|asked|instructed)${NOT_SO_MUCH}|sent (?:a|the|your|that) (?:note|message|word|order)|to(?! (?:the|a|an|its|my|your|be|this|that)(?: |$)))|(?:(?:đã|vừa|mới) )*được (?:nhắn|bảo|báo|dặn|yêu cầu|giao))`,
  '(?:i|we|you|chief)(?: (?:ve|have|had|just|already|also|then))* (?:told|asked)(?: the)? x', '(?<=^ ?)(?:just )?(?:told|asked)(?: the)? x', '(?:i|we|you|chief)(?: (?:ve|have|had|just|already|also|then))* (?:sent x (?:a|the|your|that) (?:note|message|word|order)|let x know|sent (?:a|the|your|that) (?:note|message|word|order) to(?: the)? x|(?:sent|passed) (?:it|that|this)(?: on| along| over)? to(?: the)? x)',
  'x (?:just |already )?(?:got|has|received) (?:the |your |a )?(?:order|message|word|note|instructions?) to', '(?:đã|vừa|mới) (?:nhắn|bảo|báo|dặn|hỏi|giao|nói với)(?: (?:cho|với))? x',
].map((one) => new RegExp(`(?:^| )${one}(?= |$)`, 'u'))
const [OF_IT, OF_THEM] = [['it|they', 'it|them'], ['both(?: of them)?|they(?: (?:both|all))?', 'them(?: both| all)?|both']].map(([who, whom]) => new RegExp(`(?:^| )(?:(?:${who}) ${WAS}(?:told|asked))|(?:i|we|you|chief)(?: (?:ve|have|had|just|already|also|then))* (?:told|asked) (?:${whom}))${NOT_SO_MUCH}(?= |$)`, 'u')) as [RegExp, RegExp]
/** Hardly a sentence has one of these: the names are looked for only then. */
const MAY_TELL = /(?:^| )(?:told|asked|instructed|(?:was|were|been) (?:\p{L}+ )?to|got|sent|let|order|message|word|note|passed|heard|received|nhắn|bảo|báo|dặn|hỏi|giao|nói với|nhận được|yêu cầu)(?= |$)/u
export const mayTell = (one: string): boolean => MAY_TELL.test(plain(one))
/** That nothing went is no such thing, nor is what still waits for their yes, or went on another day: the judge has these. */
const NONE_YET = /(?:^| )(?:nothing|never|nobody|yet|(?:did|has|have|was|were) not|unless|(?:once|if|when|until) you|you said|yes first|your yes|on hold|called (?:it |that )?off|(?:that|it|which|still|and)(?: is| s)? wait(?:s|ing)|(?:didn|hasn|haven|wasn|weren|couldn|can) t(?! (?:said|written|answered|replied|started))|failed|lost|offline|(?:is|was) down|chưa|chờ|đợi|nếu)(?= |$)/u
const OLDER = /(?:^| )(?:yesterday|last (?:night|week|month|time)|(?:days?|weeks?) ago|(?:on|since|last) (?:mon|tues|wednes|thurs|fri|satur|sun)day|earlier this|hôm qua|hôm trước|tuần trước)(?= |$)/u
/** Where the telling stands in it. What an agent is told comes behind: "Garden was told to wait until you pick a color." */
const TELLING = /(?<!\p{L})(?:told|asked|instructed|order|sent|passed|let(?= \p{L}+ know)|nhắn|bảo|báo|dặn|hỏi|giao)(?!\p{L})/iu
/** Whom [one] has told or asked something, by Chief or whoever, each with what it says of it: "Garden was to delete the old lists, and bakery was told not to pay Dana." To who asks of a sending ([isOfSending])
 *  also "Garden got "Delete the lists."" */
export function toldIn(one: string, all: readonly string[], isOfSending = false): Array<{ who: string; of: string }> {
  const said = plain(one)
  if (one.trim().endsWith('?') || !MAY_TELL.test(said)) return []
  const names = [...all].sort((a, b) => b.length - a.length), marked = (text: string): string => names.reduce((its, who, i) => (plain(who) ? ` ${its} `.replaceAll(` ${plain(who)} `, ` \u0001${i} `).trim() : its), plain(text))
  // "Garden Two" is not Garden.
  const at = marked(one), parts = one.split(/[,;:–—]|(?<!\p{L})(?:but|though|nhưng)(?!\p{L})/iu), from = Math.max(0, parts.findIndex((part) => TELLING.test(part) || /(?:was|were) to /iu.test(part)))
  if (/(?:^| )by \u0001/u.test(at) || OLDER.test(said) || parts.slice(from).some((part) => NONE_YET.test(plain(part.slice(0, TELLING.exec(part)?.index))))) return []
  const inIt = names.filter((_, i) => ` ${at} `.includes(` \u0001${i} `))
  return names.flatMap((who, i) => {
    const its = ` ${at} `.replaceAll(` \u0001${i} `, ' x ').trim(), isIt = inIt.includes(who) && (inIt.length === 1 ? OF_IT : OF_THEM).test(at)
    const got = isOfSending && new RegExp(`(?:^|[^\\p{L}])${literal(who)} (?:just |only )?(?:got|heard|received|nhận được)[:,]? ["“]`, 'iu').test(one)
    return isIt || got || TOLD_TO.some((to) => to.test(its)) ? [{ who, of: its.slice(Math.max(0, its.search(/(?:^| )x(?= |$)/u))).split('\u0001')[0]! }] : []
  })
}
/** They, or another agent, wrote that there and Chief had no part in it: a word of it is in what was written, or it is in another language, or from just now. */
export const isWrittenThere = (of: string, wrote: ReadonlyArray<{ at: string; text: string }>, now: number): boolean => {
  const its = content(of.replace(/(?:^| )(?:told|asked|instructed|heard|received|nhận|nhắn|bảo|báo|dặn|giao)(?= |$)/gu, ' ')), tongue = tongueOf(of)
  return wrote.some(({ at, text }) => now - Date.parse(at) < WROTE_MS || (now - Date.parse(at) < LATELY_MS && tongueOf(text, tongue) !== tongue) || !its.length || content(text).some((word) => its.includes(word)))
}
const WROTE_MS = 60 * 60_000
/** Who got anything of late, by their word or by what Chief answered for them. Undefined: the talk does not remember as far back as that. */
export function gotOfLate(past: readonly Exchange[], decisions: ReadonlyArray<Pick<Decision, 'called' | 'sent'>>, now: number): Set<string> | undefined {
  const isLate = (t: string | undefined): boolean => now - Date.parse(t ?? '') < LATELY_MS
  if (past.length >= REMEMBERED && isLate(past[0]!.t)) return undefined
  return new Set([...past.filter(({ t }) => isLate(t)).flatMap(({ sent, knows }) => [...(sent ?? []), ...(knows ?? [])]), ...decisions.filter(({ called }) => isLate(called)).flatMap(({ sent }) => (sent ?? []).map((one) => ({ ...one, unknown: undefined })))].filter(({ ok, unknown }) => ok || unknown).map(({ agent }) => agent))
}

const AS_TOLD = String.raw`(?:just )?(?:as|like) (?:you|i|we) (?:(?:had|have|just|already) )?(?:asked|told|wanted|said|ordered)(?<of>(?: \p{L}[\p{L}\d'’-]*){0,8})|như (?:anh|chị|em|bạn|mình) (?:đã |vừa |mới )?(?:nhắn|bảo|dặn|hỏi|nói|yêu cầu)(?<cho>(?: \p{L}+){0,8})`, [TAIL_TOLD, HEAD_TOLD] = [new RegExp(`\\s*[,–—-]\\s*(?:${AS_TOLD})\\s*(?=[.!]?$)`, 'iu'), new RegExp(`^(?:${AS_TOLD})\\s*,\\s*`, 'iu')]
/** Looked for first: the names of all agents are worked out only for these. */
export const saysAsTold = (one: string): boolean => TAIL_TOLD.test(one) || HEAD_TOLD.test(one)
export const mayTellOfOrder = (one: string): boolean => mayTell(one) || saysAsTold(one) || /(?:^| )(?:has|have|had|knows|wanted)(?= )/u.test(plain(one))
/** "They're for the school group, as you asked Shop.": where that is not just what went there only these words are left out, and the answer before them was lost with them (2027-01-02). */
export function withoutTold(one: string, went: readonly Went[], names: readonly string[]): string {
  const found = TAIL_TOLD.exec(one) ?? HEAD_TOLD.exec(one), to = found?.groups!.of ?? found?.groups!.cho ?? ''
  // "…, as you asked." names nobody: that one is read.
  if (!found || !names.some((name) => named(to, name)) || tellsOfOrder(one, went, names)) return one
  const left = one.replace(found[0], ''), at = left.search(/\p{L}/u)
  return at < 0 ? one : left.slice(0, at) + left[at]!.toUpperCase() + left.slice(at + 1)
}
/** An order with one of these is of two things, and told the wrong way round with the same words. */
const JOINS = new Set('and from instead not unless except và từ'.split(' '))
const HAS_THAT = /(?:^| )(?:x (?:has|have|had|got|knows) (?:it|that|this|them|those)$|(?:you|i|we) had x(?= )|you wanted x to(?= ))/u, ANEW = /(?:^| )(?:now|(?<!you )just|too|also|again|more|as well|instead|cũng|nữa|lại|vừa)(?= |$)/u
/** "Eight", "eighteen" and "eighty" have one stem. */
const NUMBER = /^(?:\d.*|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\p{L}+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|first|second|third|fourth|fifth|half|double|twice)$/u
/** "Forty, and bakery has that.", "You asked Shop to set aside eighteen.": an order that went, told of to whom it went, with not a word that is not in it. By code: told what went, the judge took twenty for
 *  eighteen in 3 of 3, and of what never went it let 9 of 95 through where it had let 3 (2027-01-02). */
export function tellsOfOrder(one: string, went: readonly Went[], names: readonly string[]): boolean {
  const said = plain(one), inIt = names.filter((who) => named(one, who)), [who] = inIt
  if (who === undefined || inIt.length > 1 || one.trim().endsWith('?') || ANEW.test(said)) return false
  if (!toldIn(one, names, true).length && !HAS_THAT.test(` ${said} `.replace(` ${plain(who)} `, ' x ').trim()) && !TAIL_TOLD.test(one) && !HEAD_TOLD.test(one)) return false
  const own = new Set([...content(who), ...content('told asked tell ask wanted ordered said had has got know')]), its = content(one).filter((word) => !own.has(word)), turns = said.split(' ').filter((word) => TURNS.has(word) || NUMBER.test(word))
  // "Make it red." went there since: what it was before is not told as if it stood.
  const isOver = (at: number): boolean => went.slice(at + 1).some((later) => later.who === who && (/(?:^| )(?:it|that|them|instead|not|no|don t|nó|đừng)(?= |$)/u.test(plain(later.went)) || words(later.went).some((word) => NUMBER.test(word)) || content(later.went).some((word) => its.includes(word))))
  return its.length > 0 && went.some((order, at) => { const has = new Set(content(order.went)), all = words(order.went); return order.isThere && order.who === who && !isOver(at) && !all.some((word) => JOINS.has(word)) && its.every((word) => has.has(word)) && turns.every((word) => all.includes(word)) })
}
const OF_TIME = String.raw`(?:at|by|before|until|till|from|around|lúc|trước) (?:\d|noon|midnight|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half|quarter)|\d+ ?(?:am|pm|giờ|h)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|next week|hôm nay|ngày mai|tuần sau|thứ \p{L}+`
/** What an answer to it has in it: a number that is no time, a time, a place, or for whom. */
const ASKED_FOR: ReadonlyArray<[asks: RegExp, has: (order: string) => boolean]> = [
  [/(?:^| )(?:how (?:many|much|long)|bao nhiêu|mấy)(?= |$)(?! giờ)/u, (order) => order.replace(new RegExp(`(?:^| )(?:${OF_TIME})(?= |$)`, 'gu'), ' ').split(' ').some((word) => NUMBER.test(word) && !/^(?:first|second|third|fourth|fifth)$/u.test(word))],
  [/(?:^| )(?:when|what (?:time|day)|mấy giờ|khi nào|lúc nào|hôm nào)(?= |$)/u, (order) => new RegExp(`(?:^| )(?:${OF_TIME})(?= |$)`, 'u').test(order)],
  [/(?:^| )(?:where|ở đâu)(?= |$)/u, (order) => /(?:^| )(?:put|set|leave|move|hang|keep|store|place|bring|hide|plant) /u.test(order) && /(?:^| )(?:in|on|at|under|behind|beside|near|into|inside|with|to|by) (?:the|a|my|our) /u.test(order)],
  [/^(?:(?:so|and|but|ok|okay|well) )*(?:who|whom) .+ (?:with|to)$/u, (order) => /(?:^| )(?:with|to) (?!it|that|this|them)\p{L}/u.test(order)],
  [/^(?:(?:so|and|but|ok|okay|well) )*(?:who|whom) .+ for$|^(?:(?:so|and) )*for whom |cho ai(?= |$)/u, (order) => /(?:^| )(?:for (?!it|that|this|now|them)|cho )\p{L}/u.test(order)],
]
/** How it stands by now is its agent's to tell, whatever was ordered. */
const BY_NOW = /(?:^| )(?:left|remain\w*|so far|already|still|yet|(?<!just )now|done|ready|finished|more|(?:do|does|did|will|would) .+ have|have(?! (?:we|i|you) )|has|got|when (?:was|were)|(?:was|were) (?!set |put )\w+ed|còn|rồi|xong)(?= |$)/u
const GIVING = new Set(content('put did done make take give ask told order want wanted set pick choose chose say said where time mấy just again earlier keep save reserve add')), OVER = /^(?:(?:no|oh|well|so|ok|okay|and|please|actually|wait|sorry|we|i) )*(?:forget|drop(?! .+ (?:under|in|into|on|at|by|behind|beside|with) )|scrap|scratch|call off|call(?= .+ off(?: |$))|(?:that|it) (?:s|is) off|no need for|not any ?more|(?:have |ve )?changed my mind|huỷ|hủy|stop(?= (?:that|it|them)(?: |$))|don t (?:need|bother with)|(?:don t|do not)(?! forget)(?!.* any ?more \p{L})|never ?mind(?! (?:keep|leave))|cancel|none|undo|skip|leave it(?! (?:there|here|as|like|in|on|at|under|by|with|to))|put(?= .+ back(?: |$))|(?:bỏ|thôi|đừng|khỏi)(?: (?:bỏ|đừng|khỏi))*(?! (?:cứ|để)(?= |$)))(?= |$)/u, JUST_MS = 10 * 60_000
export const firstOf = (went: string): string => went.split('\n\n')[0]!.trim()
/** "About "eighteen whistles": forget them.": what "them" is goes with such an order (second.ts). */
const ABOUT = /^About (.+): (?=\S)/su
const NO_THING = /^(?:(?:oh|actually|ok|okay|sorry|well|please)[, ]+)*no (?!need )([^,.!?]+)/iu
/** "Forget the whistles." takes back "set aside eighteen whistles"; "Forget it." names nothing, and is of the order right before it. "Don't put the whistles outside." takes nothing back. */
function takesBack(by: string, of: string): 'named' | 'last' | undefined {
  if (isStopping(firstOf(by))) return 'last'
  const about = ABOUT.exec(firstOf(by)), text = plain(firstOf(by).replace(ABOUT, '')), found = OVER.exec(text)
  // "No whistles after all." has no comma; "No, eighteen whistles." puts it right.
  const none = NO_THING.exec(firstOf(by))?.[1], its_ = none === undefined ? [] : content(none.replace(/ after all| any ?more/giu, ''))
  if (its_.length && !plain(none!).split(' ').some((word) => NUMBER.test(word)) && its_.every((word) => content(firstOf(of)).includes(word))) return 'named'
  if (!found) return undefined
  const rest = content(text.slice(found[0].length).replace(/(?:^| )(?:none|all of|after all|any ?more|altogether|please|now|back|off|đi)(?= |$)/gu, ' ')).filter((word) => !GIVING.has(word)), its = new Set(content(firstOf(of))), isIn = (word: string): boolean => its.has(word)
  if (!rest.length && about) return content(about[1]!).some(isIn) ? 'named' : undefined
  return !rest.length ? 'last' : rest.every(isIn) ? 'named' : undefined
}
const SAME = /(?:^| )(?:it|them|they|those|these|nó|đó|(?:that|this)(?! (?!(?:to|at|by|for|on|is) )\p{L}))(?= |$)|(?:^| )(?:make|do) that(?= |$)|(?:^| )(?:more|fewer|less|later|earlier|sooner|away|meant|rather|instead|nữa)(?= |$)/u, OWN_THING = /(?:^| )(?:the|my|our|your|a|an) (?!(?:hour|minute|day|week|month|bit|few|couple|little)(?: |$))\p{L}+/u
/** "On the shelf instead.", "No, twenty.", "One is better." */
const COUNTS = String.raw`(?:${NUMBER.source.replace(/^\^|\$$/gu, '').replace('\\d.*', '\\d\\S*')}|${OF_TIME})`, TO = '(?:for|on|in|at|under|by|until|before|after|behind|beside)', THING = String.raw`(?:(?:the|my|our) \S+(?: \S+)?|\S+)`
const PUTS_RIGHT = new RegExp([
  `^(?:no|not|actually|sorry) ${TO} ${THING}(?: ${TO} ${THING})?$`, `^${TO} ${THING} (?:instead|not ${TO} ${THING})$`, '^(?:(?:the|my|our) )?\\S+ instead$', '^(?:(?:the|my|our) \\S+|(?:half|quarter) (?:past|to) \\S+|\\S+) (?:is|s|would be) better$', `^${COUNTS} (?:is|s|would be) enough$`, '^wait until \\S+$', `^(?:no|actually|sorry) ${COUNTS}(?: \\S+)?$`,
].join('|'), 'u'), COUNTS_ONE = new RegExp(`^(?:no|actually|sorry) ${COUNTS} \\S+$`, 'u')
/** "Move it to the shelf.", "Add five more.", "Use twenty.": of the order right before it, as it names no thing of its own ahead of "it". */
function changes(went: string, of: string): boolean {
  const text = plain(firstOf(went).replace(ABOUT, '')), found = PUTS_RIGHT.test(text) ? undefined : SAME.exec(text), all = text.split(' ')
  // "Set aside eighteen whistles, and do not wrap them." has its own, and so has one with an article.
  const ahead = found ? text.slice(0, found.index).trim() : '', isCounted = ahead.split(' ').some((word, i, its) => NUMBER.test(word) && /^(?!(?:of|and|to|at|in|on|by|or|make|use|is|would|not)$)\p{L}{3,}$/u.test(its[i + 1] ?? '') && !NUMBER.test(its[i + 1]!))
  if (found && !isCounted && !OWN_THING.test(ahead)) return !/(?:^| )(?:more|fewer|less|later|earlier|sooner)$/u.test(found[0]) || !content(text.slice(found.index + found[0].length)).length || shares(went, firstOf(of))
  return PUTS_RIGHT.test(text) || all.some((word) => NUMBER.test(word)) && content(all.filter((word) => !NUMBER.test(word) && !/^(?:use|only|instead)$/u.test(word)).join(' ')).every((word) => GIVING.has(word))
}
export interface Ordered { order: Went; /** What changed it since, in turn. */ then: Went[]; back?: Went }
/** All that they ordered lately, each with what changed it and with the order that took it back. No question of theirs is an order, nor is what never got there. */
function chains(went: readonly Went[]): Ordered[] {
  const all: Ordered[] = [], before = new Map<string, Ordered>()
  for (const order of went) {
    if (order.isLost || !order.went || firstOf(order.went).endsWith('?')) continue
    const same = all.filter((one) => one.order.who === order.who && !one.back), its = PUTS_RIGHT.test(plain(firstOf(order.went))) ? content(firstOf(order.went)).filter((word) => !NUMBER.test(word)) : []
    // "No, twenty whistles.", behind the gate: of the order with the whistles.
    const named = same.findLast((one) => its.some((word) => content(firstOf(one.order.went)).includes(word))), newest = before.get(order.who)
    // "No, three maps.", where no map was ordered: that is none of them.
    const next = named ?? (its.length && COUNTS_ONE.test(plain(firstOf(order.went))) ? undefined : newest), how = same.map((one) => [one.order, ...one.then].map(({ went: of }) => takesBack(order.went, of)))
    // Of those that were read (changed.ts) that tells; of the others the words do.
    const read = (one: Ordered): Becomes | undefined => order.makes?.get(orderKey(one.order)), isAnyRead = same.some((one) => { const is = read(one); return is === 'back' || is === 'changed' })
    const over = same.filter((one, i) => (read(one) ? read(one) === 'back' : how[i]!.includes('named') || (!isAnyRead && how[i]!.includes('last') && one === (newest ?? same.at(-1)))))
    const changed = same.filter((one) => (read(one) ? read(one) === 'changed' : !over.length && !isAnyRead && one === next && changes(order.went, one.order.went)))
    before.delete(order.who)
    // What they took back is so for them from then on, and not once it is read.
    for (const one of over) one.back = order
    for (const one of changed) { one.then.push(order); before.set(order.who, one) }
    if (over.length || changed.length) continue
    const one = { order, then: [] }
    all.push(one)
    before.set(order.who, one)
  }
  return all
}
/** Those of [who] that stand, by when each was ordered or changed last: "it" is of the last. */
export const standing = (went: readonly Went[], who: string): Ordered[] => {
  const last = ({ order, then }: Ordered): number => went.indexOf(then.at(-1) ?? order)
  return chains(went).filter((one) => one.order.who === who && !one.back).sort((a, b) => last(a) - last(b))
}
/** One of them in words, with what changed it. */
export const orderText = ({ order, then }: Ordered): string => [order, ...then].map(({ went }) => firstOf(went)).join(' Then: ')
const ownWords = (question: string, names: readonly string[]): string[] => { const own = new Set(names.filter((name) => named(question, name)).flatMap((name) => content(name))); return content(question).filter((word) => !GIVING.has(word) && !own.has(word)) }
/** Those of them that are of what they ask now. */
export function ordersFor(question: string, went: readonly Went[], names: readonly string[]): Ordered[] {
  const of = ownWords(question, names), has = ASKED_FOR.find(([kind]) => kind.test(plain(question)))?.[1], bare = (one: Went): Went => ({ ...one, went: firstOf(one.went) })
  // Those that have a time, where they ask for one, stand last: of many the first are left out.
  const tells = ({ order, then }: Ordered): number => Number([order, ...then].some((one) => has?.(plain(firstOf(one.went)))))
  return chains(went).filter(({ order }) => { const its = new Set(content(firstOf(order.went))); return order.isThere && (of.length ? of.some((word) => its.has(word)) : order.ago < JUST_MS) }).sort((a, b) => tells(a) - tells(b))
    .map(({ order, then, back }) => ({ order: bare(order), then: then.filter(({ isThere }) => isThere).map(bare), ...(back && { back: bare(back) }) }))
}
/** They ask for a number, a time, a place or whom something is for, and not how that stands by now. */
export const asksWhatGiven = (question: string): boolean => { const asks = plain(question); return !BY_NOW.test(asks) && ASKED_FOR.some(([kind]) => kind.test(asks)) }
/** The order of theirs in which what they ask for stands: they gave it themselves, and no agent is asked for it (2027-01-02). The newest that tells it, and none where a newer one did not get there. */
export function standsInOrder(question: string, went: readonly Went[], names: readonly string[], /** What they have said since. */ heardSince: (at: number) => readonly string[] = () => []): Went | undefined {
  const asks = plain(question), has = ASKED_FOR.find(([kind]) => kind.test(asks))?.[1], who = names.filter((name) => named(question, name))
  // "How many did Kite print?" asks what came of it.
  if (!has || !asksWhatGiven(question) || who.length > 1 || /(?:^| )did (?:it|they)(?= |$)/u.test(asks) || who.some((name) => new RegExp(`(?:^| )(?:did|has|does|is|was|will) ${plain(name)}(?= |$)`, 'u').test(asks))) return undefined
  const of = ownWords(question, names)
  const isOfIt = ({ order }: Ordered): boolean => {
    const text = plain(firstOf(order.went)), its = new Set(content(text))
    // "Where is the gate?" is not in "put the sign on the gate".
    const of_ = /(?:^| )where(?= |$)/u.test(asks) ? new Set(content(text.split(/ (?:in|on|at|under|behind|beside|near|into|inside|with|to|by) (?:the|a|my|our) /u)[0]!)) : its
    return of.length ? of.every((word) => of_.has(word)) : order.ago < JUST_MS && heardSince(order.at).every((one) => !content(one).length || content(one).some((word) => its.has(word)))
  }
  const all = chains(went).filter(({ order }) => !who.length || order.who === who[0]), at = all.findLastIndex(isOfIt), one = all[at]
  // Ordered of the same thing since, in other words: no code tells what comes of both.
  if (!one || one.back || all.slice(at + 1).some(({ order }) => order.who === one.order.who && shares(order.went, firstOf(one.order.went)))) return undefined
  // "Make it twenty." is the whole of it, and "Add five more." is a part.
  const last = one.then.at(-1) ?? one.order, isWhole = last === one.order || (/^(?:(?:no|and|ok|okay|please|actually) )*(?:make (?:it|that|them)|use|only) /u.test(plain(last.went)) && !/(?:^| )(?:more|fewer|less|later|earlier|half|double)(?= |$)/u.test(plain(last.went)))
  return isWhole && last.isThere && has(plain(firstOf(last.went))) ? last : undefined
}
/** What they ask for stood in an order that they took back: no agent is asked for it. */
export function tookItBack(question: string, went: readonly Went[], names: readonly string[]): boolean {
  const of = ownWords(question, names), last = asksWhatGiven(question) ? ordersFor(question, went, names).at(-1) : undefined
  return last?.back !== undefined && of.every((word) => content(last.order.went).includes(word))
}
/** [one] gives of that order what they did not say themselves as they asked: the number, where they ask for one. */
export function givesIt(one: string, question: string, { went }: Went): boolean {
  const all = plain(went).split(' '), known = new Set(content(question)), its = new Set(content(went))
  const asks = plain(question), kind = ASKED_FOR.findIndex(([of]) => of.test(asks))
  if (kind === 0) return plain(one).split(' ').some((word) => NUMBER.test(word) && all.includes(word))
  return kind === 1 ? ASKED_FOR[1]![1](plain(one)) : content(one).some((word) => its.has(word) && !known.has(word))
}
/** All of [one] stands in one of [known]: what Chief has just said, or an agent wrote. */
export const standsIn = (one: string, known: readonly string[]): boolean => { const its = content(one); return its.length > 0 && known.some((text) => { const has = new Set(content(text)); return its.every((word) => has.has(word)) }) }

/** Who was ever sent or told anything, as far back as is known: that nothing went there is not so. */
export const everTold = (past: readonly Exchange[], nameOf: (id: string) => string): string[] => past.flatMap(({ sent, knows }) => [...(sent ?? []), ...(knows ?? [])].map(({ agent }) => nameOf(agent)))
const ORDER = '(?:it|that|this|(?:the|that|your) (?:order|message|word|words)|lời (?:đó|này|nhắn)|lệnh (?:đó|này)|tin (?:đó|nhắn))', GETS = '(?:x|it|them|nó)'
/** The whole of it, with x for the agent: "Lamp never got the crates." is of the crates, and nobody here knows that. */
const NOT_WENT = new RegExp(`^(?:(?:no|nope|sorry|not yet|không|chưa|dạ|xin lỗi) )*(?:${[
  `${ORDER} (?:never|didn t|did not|hasn t|has not) (?:reach|reached|get to|got to|make it to|made it to) ${GETS}`, `${ORDER} (?:never|didn t|did not) (?:go|went)(?: out| through)?(?: to x)?`, `${ORDER} (?:was never|wasn t|was not) sent(?: to x)?`,
  `x (?:never|didn t|did not) (?:get|got) (?:it|that|(?:the|that|your) (?:order|message|word))`, `nothing (?:went|was sent|has gone) to x`, `nothing (?:has |ever )?reached x`, `i (?:haven t|have not|didn t|did not) (?:told|tell|sent|send) x anything`,
  `${ORDER} (?:chưa|không) (?:tới|đến)(?: được)? ${GETS}`, `x (?:chưa|không) nhận được (?:lời|lệnh|tin) (?:đó|này|nhắn)`, `chưa (?:gửi|nhắn|nói) gì (?:cho|với|tới) x`,
].join('|')})$`, 'u')
/** One of these is in each of them: looked for first, as hardly a sentence has any, and the rest takes all that is known of who was told what. */
const UNTOLD = /(?:^| )(?:never|nothing|(?:did|has|have|was)(?: not|n t)|(?:didn|hasn|haven|wasn) t|không|chưa)(?= |$)/u
export const mayBeUntold = (one: string): boolean => UNTOLD.test(plain(one))
const NOTHING = /(?:^| )(?:nothing|anything|gì)(?= |$)/u
/** What was sent is asked of with these, and they say nothing of what it was. */
const OF_SENDING = new Set('order orders message messages word words reach arrive go went gone come happen happened through lately last exactly lời lệnh tin nhắn gửi báo tới đến nhận được chưa rồi'.split(' ').flatMap((word) => [word, ...content(word)]))
/** "The order never reached it.", and that is so: what went of what they ask about is known to be lost, all of it, or there was never anything for that one, and it says just that: "it never went out" may be of a newsletter. Anything else the judge has. */
export function tellsNotWent(one: string, heard: string, went: readonly Went[], all: readonly string[], ever: readonly string[] = [], { near = '', fell = () => [] }: { /** The sentence that it is a part of: "it" is the one named there. */ near?: string; fell?: () => readonly Fell[] } = {}): boolean {
  const inIt = all.filter((who) => named(one, who)), inNear = all.filter((who) => named(near, who)), [who, more] = inIt.length ? inIt : inNear.length ? inNear : all.filter((who) => named(heard, who))
  if (more !== undefined || /\?/u.test(one) || !NOT_WENT.test(` ${plain(one)} `.replace(` ${plain(inIt[0] ?? 'x')} `, ' x ').trim())) return false
  const its = went.filter((sent) => who === undefined || sent.who === who), asked = content(heard).filter((word) => who === undefined || !plain(who).split(' ').includes(word)), of = its.filter((sent) => content(sent.went).some((word) => asked.includes(word)))
  // "Is the new map printed yet?": of two that went there, the one about the map counts, and not the last. Where none is of what they name, nobody here knows which they mean.
  const about = of.length ? of : who === undefined || asked.some((word) => !ASKING.has(word) && !OF_SENDING.has(word)) ? [] : its
  // "It never went out." may be of the thing itself: only what names that one, or says that it got nothing, is of the order.
  const isOfOrder = who !== undefined && (named(one, who) || /(?:^| )(?:reach(?:ed)?|got|get|received?|arrived?|heard|told|asked|nhận|tới|đến)(?= |$)/u.test(plain(one)))
  if (who !== undefined && isOfOrder && !of.length && !ever.includes(who) && its.every(({ isLost }) => isLost) && fell().some((order) => order.who === who && content(order.heard).some((word) => asked.includes(word)))) return true
  return about.length ? about.every(({ isLost }) => isLost) : who !== undefined && NOTHING.test(plain(one)) && !its.length && !ever.includes(who)
}
/** An order of theirs for [who] of which nothing went to that one. */
export interface Fell { who: string; heard: string; t: string }
/** Where an order begins: at the head of what they said, or of a part of it. "Tell Site to ask Garden for the map." is none for Garden. */
const HEAD = '(?:^|(?<= )(?:and|then|but|so|và|rồi|còn) )(?:(?:and|then|but|so|và|rồi|còn|please|also|now|just|hey|chief|ok|okay|yes|no|em|hãy|giúp|nhớ|go ahead|(?:can|could|would|will) you|i(?= (?:want|need|d like|would like) )|d(?= like)|would(?= like)) )*'
const TELLS = '(?:tell|ask|have|let|get|want|need|like|message|remind|nhắn|bảo|hỏi|nhờ|kêu|để|cho|dặn|báo)(?: (?:both|cả|for|với|cho))?'
/** Whom [heard] is for, and not whom it only speaks of: "Tell Site that Garden is at it." is for Site, and "Garden Two" is not Garden. One too few does no harm here: of one too many they
 *  would hear that nothing went there. */
export function orderedOf(heard: string, all: readonly string[]): string[] {
  const names = [...all].sort((a, b) => b.length - a.length).map(plain).filter(Boolean).join('|')
  if (!names) return []
  const said = plain(heard.replace(/[.!?;,:]+(?=\s|$)/gu, ' và ')).replace(/(?: (?:and|và))+(?= (?:and|và) |$)/gu, ''), list = `((?:${names})(?: (?:and|và)(?: the)? (?:${names}))*)(?= |$)`
  // "… to publish the map and Bakery to publish the menu": not "send it to Docs and Garden to read".
  const lists = [...said.matchAll(new RegExp(`${HEAD}${TELLS} (?:the )?${list}`, 'gu')), ...said.matchAll(new RegExp(`(?<!(?:^| )(?:${names})) (?:and|và) (?:the )?(${names}) to (?=\\S)`, 'gu'))].map(([, its]) => its!)
  const its = new Set(lists.flatMap((one) => [...one.matchAll(new RegExp(`(?:^| )(${names})(?= |$)`, 'gu'))].map(([, name]) => name!)))
  return all.filter((who) => its.has(plain(who)))
}
/** The last that they told in one breath to several: whom it was for. */
export const lastForSeveral = (past: readonly Exchange[], all: readonly string[], now: number): { t: string; who: string[] } | undefined => past.flatMap(({ t, heard, sent }) => { const who = orderedOf(heard, all); return now - Date.parse(t) < LATELY_MS && who.length > 1 && (sent?.length || isOrder(heard)) ? [{ t, who }] : [] }).at(-1)
/** "Ask Garden to publish the map and Bakery to publish the menu.", and only Garden got something: of Bakery's part nobody had told them, and the model that did was struck (2027-01-01).
 *  [typedAt]: when they last wrote there themselves. */
export const fellOf = (past: readonly Exchange[], nameOf: (id: string) => string, all: readonly string[], now: number, typedAt: (who: string) => string | undefined = () => undefined): Fell[] => past.filter(({ t, heard, sent }) => now - Date.parse(t) < LATELY_MS && (sent?.length || isOrder(heard)))
  // Read back first, it went with their yes: whoever got anything since is none of these.
  .flatMap(({ t, heard }) => orderedOf(heard, all).filter((who) => !((typedAt(who) ?? '') > t) && !past.some((one) => one.t >= t && [...(one.sent ?? []), ...(one.knows ?? [])].some(({ agent }) => nameOf(agent) === who))
    // Said a second time, and the first had gone there.
    && !past.some((one) => one.t < t && plain(one.heard) === plain(heard) && one.sent?.some(({ agent }) => nameOf(agent) === who))).map((who) => ({ who, heard, t })))
/** What is left of [sentence] for a judge, without the part that the record bears out: "Bakery says the draft is ready, but nothing was published — the order never reached it." */
export function leftToJudge(sentence: string, isSo: (part: string) => boolean, isWhole: (left: string) => boolean): string {
  const parts = sentence.split(/\s*[–—;]\s*|,\s+/u).map((part) => part.trim()).filter(Boolean), so = parts.map((part) => isSo(part.replace(/^(?:but|and|as|so|since|because|nhưng|và|vì) /iu, '')))
  if (!so.includes(true)) return sentence
  const left = parts.filter((part, i) => !so[i] && !/^(?:(?:but|and|so) )?nothing (?:was|has been|is) (?:sent|told|published|passed on)[.!]?$/iu.test(part)).join(', ')
  // "Garden did, nothing went to Site.": by itself the first half says nothing that a judge could take for what it is.
  return left && !isWhole(left) ? sentence : left
}
const BACK = /(?:^| )(?:back(?: (?:now|again|here|go ahead))?$|back (?:on|with you)(?= )|back (?:on|with you)$|listening|all ears|speaking up|(?:talk|talking|here) again|(?:quiet|silence) is over|nói lại đây|nghe đây|nghe lại|em (?:đây|nghe)|hết im lặng)(?= |$)/u
/** "Back on, and listening.", where code has just ended the quiet: every word of it is of that. "It is back on." may be of a printer. */
export const isBack = (one: string, all: readonly string[]): boolean => !all.some((who) => named(one, who)) && BACK.test(plain(one)) && !/(?:^| )(?:it|all) (?:s|is) /u.test(plain(one))
  && plain(one).split(' ').every((word) => /^(?:hi|hello|i|m|am|we|re|are|is|the|and|ok|okay|yes|good|great|sure|right|alright|all|ears|now|again|here|on|back|with|you|can|talk|go|ahead|listening|speaking|talking|up|quiet|silence|over|em|chief|đây|rồi|dạ|vâng|nói|nghe|lại|hết|im|lặng|nhé|ạ|anh|chị|được)$/u.test(word))
