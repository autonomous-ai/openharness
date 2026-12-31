import type { Exchange } from './brief.js'
import { isNo, isQuestion, isYesOrNo, plain } from './heard.js'

/** For so long it may be the yes to what they had said no to. */
const WITHIN_MS = 10 * 60_000
export const STANDS = /(?:and that stands|vẫn vậy nhé)\.$/u
const YES = /^(?:yes|yeah|yep|yup|ừ|có)$/u
/** "Delete them?" "No." "What time is it?" "Just past eight." "Yes.": whom they had said no to. What they said no to is over, and it is not asked again, but silence says nothing of that
 *  (2027-01-01). Once is enough. Right behind the no it is a nod, and so it is where anything was asked, read back or sent since. */
export function refused(heard: string, before: string, past: readonly Exchange[], now: number): { agent: string; decision?: string; isNo: boolean } | undefined {
  if (!YES.test(plain(heard)) || !isYesOrNo(heard) || isQuestion(heard) || !before || before.includes('?')) return undefined
  for (let at = past.length - 1; at >= 0; at--) {
    const one = past[at]!
    if (now - Date.parse(one.t) > WITHIN_MS || STANDS.test(one.said)) return undefined
    const isIt = isNo(one.heard) && isYesOrNo(one.heard), to = one.stands?.asks === undefined ? undefined : one.sent?.find(({ ok }) => ok), back = past[at - 1]?.stands
    const agent = isIt ? to?.agent ?? (one.sent?.length ? undefined : back?.offer?.agent ?? back?.second?.agents[0]) : undefined
    // "Nothing sent. Delete them?" asked them once more: their yes is to that.
    if (isIt && one.said.includes('?')) return undefined
    if (agent !== undefined) { const decision = (to && one.stands?.asks) ?? back?.offer?.decision ?? back?.put?.of; return at === past.length - 1 ? undefined : { agent, ...(decision !== undefined && { decision }), isNo: /^(?:no|nope|nah|không)(?= |$)/u.test(plain(one.heard)) } }
    if (one.said.includes('?') || one.stands?.second || one.sent?.some(({ ok }) => ok)) return undefined
  }
  return undefined
}
