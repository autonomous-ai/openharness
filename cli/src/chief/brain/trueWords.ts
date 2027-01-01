/**
 * What the model says that is so by what code knows: nobody is asked whether it claims that something went (claims.ts). True answers were thrown away for that, and the model asked anew:
 * "I told Docs to keep the booklet at eight pages." to who asked what Docs was told, and "The family ticket, since five guests get one price." to who asked which would work better (2027-01-01).
 * It is so only word for word: whatever is told in other words goes to the judge, as before.
 */
import { LATELY_MS, type Exchange } from './brief.js'
import { COMMON, content, isQuestion, plain } from './heard.js'

/** What was sent to an agent, or was to be. */
export interface Went { who: string; went: string; /** When, in ms, and how long that is ago. */ at: number; ago: number; /** It reached whom it was for. */ isThere: boolean }

/** What was sent of late, in its order. What did not arrive, or waits, is in it: behind that an older one is no answer. */
export const wentTo = (past: readonly Exchange[], nameOf: (id: string) => string, now: number): Went[] => past.filter(({ t }) => now - Date.parse(t) < LATELY_MS)
  .flatMap(({ t, sent }) => (sent ?? []).map(({ agent, ok, unknown, held, asks, unwanted, went = '' }) => ({ who: nameOf(agent), went, at: Date.parse(t), ago: now - Date.parse(t), isThere: ok && !unknown && !held && !asks && !unwanted && went !== '' })))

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
