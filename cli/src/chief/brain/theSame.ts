/**
 * "Tell Docs to print the list, and tell Bakery to do the same.": what that is stands with Docs, and Bakery hears nothing of Docs. It had got "Làm y vậy.", and a delete was asked back as all that they
 * had said (2027-01-02). So it gets what Docs got.
 */
import type { ChiefAgent } from '../types.js'
import { namedIn, onlyOf, TELLING, withWait } from './eachOwn.js'
import { plain, tongueOf } from './heard.js'
import { ASKS_IT, startsDoing } from './speech.js'

const AROUND = '(?: (?:too|as well|please|then|now|thanks|luôn|nữa|đi|nhé|nha|nhen|nghe|giúp|với))*$'
/** That and nothing else: "do the same as last week" says what it is. */
const SAME = new RegExp(`^(?:(?:please|just|also|to|should|thì|cũng|hãy|phải|cứ|nhớ) )*(?:(?:do |does )?(?:(?:exactly|just) )?(?:the )?same(?: thing)?|(?:do )?likewise|do (?:that|so|it) (?:too|as well)|(?:làm )?(?:y|giống|như|giống như|cũng) (?:vậy|thế|y vậy)|(?:làm )?y chang|vậy|thế)${AROUND}`, 'u')
const escaped = (name: string): string => name.split(' ').map((one) => one.replace(/[^\p{L}\p{M}\p{N}]/gu, '\\$&')).join(String.raw`[\s\-]+`)
/** What leads up to who is to do it as well. */
const LEADS_TO = new RegExp(String.raw`[\s,.;]*(?:(?:and|then|also|please|plus|và|rồi|còn|xong|thì|với)[\s,]+)*(?:(?:${TELLING}|have|let|get)\s+(?:(?:the|con|bên|cả)\s+)?)?$`, 'iu')

/** What one of [to] is to do where [message] only says "the same": what stands before it in [heard] for another, or what another had got by the order just [before]. Undefined: it says more, or nobody can tell. */
export function theSameFor(agents: ChiefAgent[], heard: string, to: readonly string[], message: string, before?: ReadonlyArray<{ agent: string; ok: boolean; went?: string }>): string | undefined {
  if (!SAME.test(plain(message))) return undefined
  const named = namedIn(agents, heard), all = [...new Set(named.map((one) => escaped(one.heard)))].sort((a, b) => b.length - a.length).join('|')
  if (!to.every((id) => named.some((one) => one.id === id))) return undefined
  const some = [...heard.matchAll(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${all})(?:\s*(?:,|and|và|với)\s*(?:the\s+)?(?:${all}))*(?![\p{L}\p{M}\p{N}])`, 'giu'))]
  const at = some.find((one) => { const its = namedIn(agents, one[0]); return to.every((id) => its.some((it) => it.id === id)) && SAME.test(plain(/^[^.!?;]*/u.exec(heard.slice(one.index + one[0].length).replace(/^[\s,:]+/u, ''))![0])) })
  if (!at) return undefined
  const first = heard.slice(0, at.index).replace(LEADS_TO, ''), others = namedIn(agents, first)
  if (!others.length) {
    const went = (before ?? []).filter((one) => one.ok && one.went), [one, ...more] = [...new Set(went.map((one) => one.went!.split('\n')[0]!))]
    return one !== undefined && !more.length && !went.some((its) => to.includes(its.agent)) ? one : undefined
  }
  const last = [...first.matchAll(new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])(?:${all})(?![\p{L}\p{M}\p{N}])`, 'giu'))].at(-1)!, [of] = namedIn(agents, last[0]), words = of && onlyOf(agents, first.slice(last.index), of.id)
  // "When you are done" is nothing to do, and with two orders before it nobody can tell which.
  return of && !to.includes(of.id) && words !== undefined && (startsDoing(words, tongueOf(first)) || (ASKS_IT.test(words) && /(?:^|\s)(?:ask|hỏi)(?:\s+(?:the|con|bên))?\s*$/iu.test(first.slice(0, last.index)))) && !/[.!?;]\s/u.test(words) ? withWait(agents, first, of.id, words) : undefined
}
