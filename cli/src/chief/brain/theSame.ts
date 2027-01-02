/**
 * "Tell Docs to print the list, and tell Bakery to do the same.": what that is stands with Docs, and Bakery hears nothing of Docs. It had got "Làm y vậy.", and a delete was asked back as all that they
 * had said (2027-01-02). So it gets what Docs got.
 */
import type { ChiefAgent } from '../types.js'
import { namedIn, onlyOf, TELLING, withWait } from './eachOwn.js'
import { content, plain, tongueOf } from './heard.js'
import { ASKS_IT, startsDoing } from './speech.js'

const AROUND = '(?: (?:too|as well|please|then|now|thanks|luôn|nữa|đi|nhé|nha|nhen|nghe|giúp|với))*$'
/** That and nothing else: "do the same as last week" says what it is. */
const SAME = new RegExp(`^(?:(?:please|just|also|to|should|thì|cũng|hãy|phải|cứ|nhớ) )*(?:(?:do |does )?(?:(?:exactly|just) )?(?:the )?same(?: thing)?|(?:do )?likewise|do (?:that|so|it) (?:too|as well)|(?:làm )?(?:y|giống|như|giống như|cũng) (?:vậy|thế|y vậy)|(?:làm )?y chang|vậy|thế)${AROUND}`, 'u')
const escaped = (name: string): string => name.split(' ').map((one) => one.replace(/[^\p{L}\p{M}\p{N}]/gu, '\\$&')).join(String.raw`[\s\-]+`)
/** What leads up to who is to do it as well. */
const LEADS_TO = new RegExp(String.raw`[\s,.;]*(?:(?:and|then|also|so|please|plus|và|rồi|còn|xong|thì|với)[\s,]+)*(?:(?:${TELLING}|have|let|get)\s+(?:(?:the|con|bên|cả)\s+)?)?$`, 'iu')

/** "Bakery too.", "Same for Bakery.", "Now Bakery.", right behind an order to another: who is to do it as well, and no more. "@": a name. */
const ONLY_WHO = new RegExp(`^(?:(?:and|now|also|then|so|next|please|ok|okay|yes|${TELLING}|have|let|và|rồi|còn|giờ|cả|thì) )*(?:(?:do |it s )?(?:the )?same(?: thing)?(?: goes)? (?:for|to|with) |(?:y|giống|như) vậy (?:cho|với) )?(?:the |con |bên )?@(?: (?:and|và|the|@))*(?: (?:next|as well|too|also|now|please|thanks|cũng|vậy|thế|nữa|luôn|đi|nhé|nha|với))*$`, 'u')
/** Everyday doing, by its plain form: "printed" is that of "print". */
const DOES = new Set(('add answer ask bake book bring build buy call change check clean clear close collect colour color cook copy count cover cut delete deploy do draw drop edit empty fetch fill find finish fix fold get give hang hide iron label lift list lock make measure mend merge move open order pack paint park pay pick plan plant post prepare print publish pull push put read remove rename repair replace '
  + 'restart review rinse run save scan sell send set sew share show sign sort start stop stack stitch store sweep switch take test tidy translate trim turn type unpack update upload wash water wipe wrap write').split(' '))
const WAS = new Map(Object.entries({ brought: 'bring', built: 'build', bought: 'buy', did: 'do', done: 'do', drew: 'draw', drawn: 'draw', found: 'find', got: 'get', gave: 'give', given: 'give', hung: 'hang', hid: 'hide', made: 'make', paid: 'pay', ran: 'run', sold: 'sell', sent: 'send', showed: 'show', shown: 'show', swept: 'sweep', took: 'take', taken: 'take', wrote: 'write', written: 'write' }))
/** What one is told to do by what another did: "Printed the map", "has already moved the chairs". The words as they are where they are an order. 'unknown': by its form it tells what that one did, and nobody can say it as an order. */
function asOrder(words: string): string | 'unknown' {
  const own = words.replace(/^(?:(?:has|have|had|is|was|already|just|now|also|been)\s+)+/iu, ''), [first = ''] = own.split(/\s/u), did = first.toLowerCase()
  if (own === words && DOES.has(did)) return words
  const does = WAS.get(did) ?? [did, ...['ed', 'd', 'ing', 'es', 's'].filter((end) => did.endsWith(end)).flatMap((end) => { const stem = did.slice(0, -end.length); return [stem, stem.replace(/(\p{L})\1$/u, '$1'), `${stem}e`, stem.replace(/i$/u, 'y')] })].find((one) => DOES.has(one))
  return does !== undefined ? `${does.replace(/^./u, (one) => one.toUpperCase())}${own.slice(first.length)}` : own !== words || /(?:ed|ing|[^s]s)$/u.test(did) ? 'unknown' : words
}

/** "Make it blue.": what that is only the one that was told knows. "Make a list and print it." has it in itself. */
const isOfIts = (words: string): boolean => { const said = plain(words), at = /(?:^| )(?:it|them|nó|chúng)(?= |$)/u.exec(said)?.index; return at !== undefined && content(said.slice(0, at)).length < 2 }
/** What one of [to] is to do where [message] only says "the same": what stands before it in [heard] for another, or what another had got by the order just [before]. Undefined: it says more, or nobody can tell. 'unknown': what the
 *  other did is told, and not what there is to do, or it is of an "it" that only the other knows. */
export function theSameFor(agents: ChiefAgent[], heard: string, to: readonly string[], message: string, before?: ReadonlyArray<{ agent: string; ok: boolean; went?: string }>): string | 'unknown' | undefined {
  if (!SAME.test(plain(message))) return undefined
  const named = namedIn(agents, heard), all = [...new Set(named.map((one) => escaped(one.heard)))].sort((a, b) => b.length - a.length).join('|')
  if (!to.every((id) => named.some((one) => one.id === id))) return undefined
  const some = [...heard.matchAll(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${all})(?:\s*(?:,|and|và|với)\s*(?:the\s+)?(?:${all}))*(?![\p{L}\p{M}\p{N}])`, 'giu'))]
  const at = some.find((one) => { const its = namedIn(agents, one[0]); return to.every((id) => its.some((it) => it.id === id)) && SAME.test(plain(/^[^.!?;]*/u.exec(heard.slice(one.index + one[0].length).replace(/^[\s,:]+/u, ''))![0])) })
  const wentBefore = (): string | undefined => {
    const went = (before ?? []).filter((one) => one.ok && one.went), [one, ...more] = [...new Set(went.map((one) => one.went!.split('\n')[0]!))]
    return one !== undefined && !more.length && !went.some((its) => to.includes(its.agent)) ? (isOfIts(one) ? 'unknown' : one) : undefined
  }
  if (!at) return ONLY_WHO.test(plain(heard.replace(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${all})(?![\p{L}\p{M}\p{N}])`, 'giu'), ' zzz ')).replace(/zzz/gu, '@')) ? wentBefore() : undefined
  const first = heard.slice(0, at.index).replace(LEADS_TO, ''), others = namedIn(agents, first)
  if (!others.length) return wentBefore()
  const last = [...first.matchAll(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${all})(?![\p{L}\p{M}\p{N}])`, 'giu'))].at(-1)!, [of] = namedIn(agents, last[0]), told = of && onlyOf(agents, first.slice(last.index), of.id)
  // "Garden printed the map, tell Bakery to do the same.": it had got "Printed the map." (2027-01-02).
  const isTold = /^\s*,/u.test(first.slice(last.index + last[0].length)) || new RegExp(String.raw`(?:${TELLING}|have|let|get)(?:\s+(?:the|con|bên|cả))?\s*$`, 'iu').test(first.slice(0, last.index)), words = told === undefined || isTold || tongueOf(first) !== 'en' ? told : asOrder(told)
  if (words === 'unknown' || (words !== undefined && isOfIts(words))) return 'unknown'
  // "When you are done" is nothing to do, and with two orders before it nobody can tell which.
  return of && !to.includes(of.id) && words !== undefined && (startsDoing(words, tongueOf(first)) || (!isTold && DOES.has(plain(words).split(' ')[0]!)) || (ASKS_IT.test(words) && /(?:^|\s)(?:ask|hỏi)(?:\s+(?:the|con|bên))?\s*$/iu.test(first.slice(0, last.index)))) && !/[.!?;]\s/u.test(words) ? withWait(agents, first, of.id, words) : undefined
}
