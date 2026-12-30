/** The same reading for Talk and the remember tool. A question is only for this turn and the next. */
import { redact } from '../listen/redact.js'
import { plain, ruleWords } from './heard.js'
import { ruleEnd } from './when.js'

type Rule = { words: string; until?: number; said: string }
export interface Clarification {
  question: string
  answer(words: string): Rule | undefined
}

export function readRule(heard: string, now: number, unsure?: string[]): Rule | Clarification | undefined {
  const own = ruleWords(heard, unsure)
  if (!own) return undefined
  const words = redact(own)
  const lasting: Rule = { words, said: 'Got it. From now on, ' + words + '.' }
  const timed = (end: { until: number; said: string }): Rule | undefined => {
    if (end.until <= now) return undefined
    const action = words.replace(/^(?:today|hôm nay|for now|tạm thời)[,\s]+/iu, '')
      .replace(/\s+(?:today|hôm nay|for now|tạm thời|(?:until|till|through|đến|tới) .+)$/iu, '')
    const deploy = /^(?:no deploys?|don t deploy|do not deploy|đừng deploy|không deploy)$/u.test(plain(action))
    const what = deploy ? 'No deploys' : action
    return { words, until: end.until, said: 'Got it. ' + what + ' until ' + end.said + '.' }
  }
  const end = ruleEnd(words, now)
  if (end === undefined) return lasting
  if (end === 'unclear') {
    return {
      question: 'How long should I keep that rule?',
      answer(reply) {
        if (/^(?:from now on|always|forever|từ nay|từ giờ|luôn luôn|mãi mãi)$/u.test(plain(reply))) return lasting
        const limit = ruleEnd(reply, now)
        return limit && limit !== 'unclear' && 'until' in limit ? timed(limit) : undefined
      },
    }
  }
  if ('until' in end) return timed(end)
  return {
    question: 'Until ' + end.day + ' starts or until ' + end.day + ' ends?',
    answer(reply) {
      // Only the day that was asked about can settle these two instants.
      const said = plain(reply).replace(end.day.toLowerCase(), 'day').replace(end.vi, 'day')
      const start = /^(?:(?:until|when|at) )?(?:(?:the )?start(?: of day)?|(?:day )?(?:starts|begins)|đầu(?: day)?|(?:day )?bắt đầu)$/u.test(said)
      const finish = /^(?:(?:until|when|at) )?(?:(?:the )?end(?: of day)?|(?:day )?ends|(?:hết|cuối)(?: day)?)$/u.test(said)
      return start ? timed(end.start) : finish ? timed(end.end) : undefined
    },
  }
}
