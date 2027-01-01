/**
 * "Tell Walnut to use the short title.": what the model makes of such words is nearly always the same message, "Use the short title." (37 of 49 in the plays, 2027-01-01). What is asked of an order
 * before it goes waited for that message, and they waited for both: half a second to two behind their last word. So it is asked as they pause, of the message that code makes of their words. It
 * counts for that very message alone (deliver.ts ahead): where the model writes another, that one is asked about as ever, and nothing ever goes by this.
 */
import { plain, stopsShort } from './heard.js'
import { handles } from './names.js'
import type { ChiefAgent } from '../types.js'

const LEAD = /^(?:(?:ok|okay|and|now|then|please)[\s,]+)*(tell|ask|have|get)\s+/iu, BETWEEN = /^(?:,\s*and|,|\s+and)\s+/iu
/** Another order behind it: what the model makes of the first is none of all their words. */
const ANOTHER = /(?:[,;]|\s(?:and|then|but))\s+(?:(?:and|then|also|please)\s+)*(?:tell|ask|have|get)\s/iu
/** Whom they name behind "tell", and what stands behind the names. */
function named(words: string, agents: ChiefAgent[]): { to: string[]; rest: string } | undefined {
  const names = [...handles(agents).values()].sort((a, b) => b.length - a.length), to: string[] = []
  for (let rest = words; ;) {
    const name = names.find((one) => rest.toLowerCase().startsWith(one.toLowerCase()) && !/^[\p{L}\p{N}'’]/u.test(rest.slice(one.length)))
    if (name === undefined) return undefined
    to.push(name)
    rest = rest.slice(name.length)
    const more = BETWEEN.exec(rest)?.[0]
    if (more === undefined) return { to, rest }
    rest = rest.slice(more.length)
  }
}
/** Whom a plain order of theirs is for, by name, and the message that it comes to. Undefined: it is none, or they put it in words that the model puts in others ("Ask Harbor how long it takes."). */
export function plainOrder(heard: string, agents: ChiefAgent[]): { agents: string[]; message: string } | undefined {
  const said = heard.trim(), lead = LEAD.exec(said), its = lead && named(said.slice(lead[0].length), agents)
  if (!its || /[.!?…]\s/u.test(said) || said.endsWith('?') || ANOTHER.test(its.rest) || stopsShort(said)) return undefined
  const how = lead[1]!.toLowerCase(), [, to, does = ''] = /^\s+(?:(to|that)\s+)?(.+)$/iu.exec(its.rest) ?? []
  if (how === 'have' ? to !== undefined : how !== 'tell' && to?.toLowerCase() !== 'to') return undefined
  const what = does.replace(/[\s.!…]+$/u, '').replace(/,?\s+please$/iu, '')
  return plain(what).includes(' ') || (to !== undefined && what !== '') ? { agents: its.to, message: `${what.charAt(0).toUpperCase()}${what.slice(1)}.` } : undefined
}
