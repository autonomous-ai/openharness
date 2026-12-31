/** The same reading for Talk and the remember tool. A question is only for this turn and the next. */
import { redact } from '../listen/redact.js'
import type { ChiefAgent } from '../types.js'
import { plain, ruleWords, tongueOf, type Tongue } from './heard.js'
import { namedIn } from './names.js'
import { SAID } from './speech.js'
import { ruleEnd } from './when.js'

type Rule = { words: string; until?: number; said: string }
export interface Clarification {
  question: string
  answer(words: string): Rule | undefined
}

/** [isToAsk]: that Chief asks them before it tells an agent something. Such a one may name the agent: any other that does is an order to it. */
export function readRule(heard: string, now: number, agents: ChiefAgent[], unsure?: string[], isToAsk = false): Rule | Clarification | undefined {
  const own = ruleWords(heard, unsure, isToAsk)
  if (!own || (!isToAsk && namedIn(agents, own).length)) return undefined
  const tongue = tongueOf(heard)
  const words = redact(own)
  const lasting: Rule = { words, said: isToAsk ? SAID.ruleAsks[tongue] : SAID.ruleLasting[tongue] + words + '.' }
  const timed = (end: { until: number; said: Record<Tongue, string> }): Rule | undefined => {
    if (end.until <= now) return undefined
    const action = words.replace(/^(?:today|hôm nay|for now|tạm thời)[,\s]+/iu, '')
      .replace(/\s+(?:today|hôm nay|for now|tạm thời|(?:until|till|through|đến|tới) .+)$/iu, '')
    const deploy = /^(?:no deploys?|don t deploy|do not deploy|đừng deploy|không deploy)$/u.test(plain(action))
    const what = deploy ? SAID.noDeploys[tongue] : action
    return { words, until: end.until, said: SAID.ruleTimed[tongue] + what + SAID.ruleUntil[tongue] + end.said[tongue] + '.' }
  }
  const end = ruleEnd(words, now)
  if (end === undefined) return lasting
  if (end === 'unclear') {
    return {
      question: SAID.ruleHowLong[tongue],
      answer(reply) {
        if (/^(?:from now on|always|forever|từ nay|từ giờ|luôn luôn|mãi mãi)$/u.test(plain(reply))) return lasting
        const limit = ruleEnd(reply, now)
        return limit && limit !== 'unclear' && 'until' in limit ? timed(limit) : undefined
      },
    }
  }
  if ('until' in end) return timed(end)
  return {
    question: SAID.ruleDay[tongue].replaceAll('{day}', tongue === 'vi' ? end.vi : end.day),
    answer(reply) {
      // Only the day that was asked about can settle these two instants.
      const said = plain(reply).replace(end.day.toLowerCase(), 'day').replace(end.vi, 'day')
      const start = /^(?:(?:until|when|at) )?(?:(?:the )?start(?: of day)?|(?:day )?(?:starts|begins)|đầu(?: day)?|(?:day )?bắt đầu)$/u.test(said)
      const finish = /^(?:(?:until|when|at) )?(?:(?:the )?end(?: of day)?|(?:day )?ends|(?:hết|cuối)(?: day)?)$/u.test(said)
      return start ? timed(end.start) : finish ? timed(end.end) : undefined
    },
  }
}
