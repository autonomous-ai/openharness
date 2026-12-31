/**
 * "What was the reason for that change?", of an order that they gave themselves: only they can know. It had gone to the agent, word for word, as any
 * question that Chief has no answer to does (2026-12-31).
 */
import type { Exchange } from './brief.js'
import { content, isQuestion, isYesOrNo, plain, saysNot, type Tongue } from './heard.js'

const FIRST = '(?:(?:and|so|ok|okay|but|well|then|hmm|wait|chief|thế|vậy|mà|ủa|ơ|rồi|à) )*', LAST = '(?: (?:again|then|though|now|exactly|anyway|chief|vậy|thế|nhỉ|hả|ta|em))*'
const THING = '(?:one|change|order|move|request|message|decision|instruction|(?:thay đổi|lệnh|lời nhắn|yêu cầu|việc|chuyện|cái))'
/** The reason of a thing that was done, whoever wanted it: "why that change?" */
const OF_THAT = new RegExp(`^${FIRST}(?:(?:what|whats)(?: (?:is|was|s))? (?:the|my|our|your)? ?(?:reason|point|purpose|aim|idea|thinking|goal) (?:for|of|behind|with|in) (?:(?:that|this|the|my|it) ?)${THING}?|(?:what|whats)(?: (?:is|was|s))? (?:that|this|it|the) ?${THING}? (?:for|about)|why (?:that|this|the|my) ${THING}|why (?:was|is|did) (?:that|this|it|the)(?: ${THING})? (?:changed?|moved?|happen|needed|necessary)`
  + `|(?:(?:tại|vì) )?sao (?:lại )?(?:phải )?(?:thay đổi|đổi|dời|chuyển)(?: (?:vậy|thế|như vậy|như thế|cái đó|lại))*|lý do (?:của |cho )?(?:${THING} )?(?:đó|này|ấy|vậy)? ?(?:là )?gì|(?:thay đổi|đổi|dời|chuyển) (?:vậy|thế|như vậy|như thế|cái đó) (?:để làm gì|làm gì|vì sao|tại sao)|mục đích (?:của )?(?:${THING} )?(?:đó|này|ấy)? ?(?:là )?gì)${LAST}$`, 'u')
/** What they wanted themselves: "why did I move it?", "what did I want with that?" */
const OF_THEIRS = new RegExp(`^${FIRST}(?:why did (?:i|we) (?:want|ask|say|order|change|move|do|need|tell|send|decide|pick|choose)(?= |$).*|what did (?:i|we) (?:want|need|mean|have in mind) (?:with|by|from|for) (?:that|this|it|the .+|my .+)|(?:(?:tại|vì) )?sao (?:mình|anh|chị|tôi) (?:lại )?(?:muốn|bảo|nhờ|đổi|dời|cần)(?= |$).*|(?:mình|anh|chị|tôi) (?:muốn gì|bảo vậy|nhờ vậy|đổi vậy|dời vậy)(?: (?:với|để) .+)?)${LAST}$`, 'u')
/** "Why was the lunch moved to one?": of their order where all that it names stands in it. "Why is the total wrong?" is for the agent. */
const ANY_WHY = new RegExp(`^${FIRST}(?:why|how come|what was the (?:reason|point|purpose|idea)|(?:tại |vì )?sao|lý do|mục đích)(?= )`, 'u')
/** Words that ask, and name nothing of an order. */
const ASKS = new Set(content('why come reason point purpose aim idea thinking goal change changed order move moved request message decision instruction want wanted need needed ask asked say said tell told send sent decide pick choose happen necessary mind mean again exactly anyway lý do thay đổi dời chuyển lệnh lời nhắn yêu cầu việc chuyện mục đích muốn bảo nhờ cần'))

export interface TheirOrder { agents: string[]; /** As they said it. */ heard: string; went: string }
/** The order that [heard] asks the reason of. [past]: what was said in this talk. Undefined: it asks none, or it may be of what an agent did. */
export function orderAskedWhy(heard: string, past: readonly Exchange[], names: (id: string) => string): TheirOrder | undefined {
  const said = plain(heard), isTheirs = OF_THEIRS.test(said)
  if (saysNot(heard) || (!isTheirs && !OF_THAT.test(said) && !ANY_WHY.test(said))) return undefined
  const named = content(heard).filter((word) => !ASKS.has(word))
  for (let i = past.length - 1; i >= 0; i--) {
    const one = past[i]!, to = (one.sent ?? []).filter((it) => it.ok && it.decision === undefined && it.went && !isQuestion(it.went))
    if (!to.length) continue
    const its = new Set(content(`${one.heard} ${to.map((it) => `${it.went} ${names(it.agent)}`).join(' ')}`))
    const isNamed = named.length > 0 && named.every((word) => its.has(word))
    // Behind it they spoke of something else, or Chief told of something else: "that change" may be of that.
    const isStillOfIt = past.slice(i + 1).every((later) => !later.sent?.length && content(`${later.heard} ${later.said}`).some((word) => its.has(word)))
    if (!isNamed && (named.length > 0 || !(isTheirs || (isStillOfIt && OF_THAT.test(said))))) continue
    // Read back first, it went with their yes: they had said it before that.
    const order = isYesOrNo(one.heard) ? past.slice(0, i).findLast((before) => !isYesOrNo(before.heard) && before.heard !== '') ?? one : one
    return { agents: [...new Set(to.map((it) => it.agent))], heard: order.heard, went: to[0]!.went! }
  }
  return undefined
}

const REASON = /(?:^|[\s,.;–—-])((?:because|since|so that|so (?:we|i|they|it|he|she|everybody|everyone|nobody)(?= )|as (?:we|i|they|it|the|he|she)(?= )|in order to|vì|bởi|do(?= (?:là|có|mấy|cái))|để(?= (?:kịp|cho|khỏi|mọi|còn|tránh|ai|mình|anh|chị|khách)))(?=\s).+?)[\s.!…]*$/iu
/** Why they wanted it, where they said so with it; else that they said none. No agent is asked: it does not know. */
export function theirReasonSaid({ heard }: TheirOrder, tongue: Tongue): string {
  const reason = REASON.exec(heard)?.[1], isMore = /[.!?…]\s+\S/u.test(heard.trim())
  if (reason) return tongue === 'vi' ? `[calm] Lúc nhờ có nói: "${reason}".` : `[calm] You said why: "${reason}".`
  // What stands beside the order may be why: it is said back as it was.
  if (isMore) return tongue === 'vi' ? `[calm] Lúc nhờ chỉ nói: "${heard.trim().replace(/[.!…]+$/u, '')}".` : `[calm] All you said was: "${heard.trim().replace(/[.!…]+$/u, '')}".`
  return tongue === 'vi' ? '[calm] Việc đó là được nhờ làm, và chưa nghe nói lý do.' : '[calm] You asked for it yourself, and you did not say why.'
}
