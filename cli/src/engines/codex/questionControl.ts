import { numberedQuestionControl } from '../kit/questionControl.js'
import type { CallRecord } from '../kit/questionRecord.js'

/** A call ends with its result, or with its turn. */
const tells: CallRecord = (line, call) => {
  if (!line.includes(call) && !/"(?:task_complete|turn_aborted)"/.test(line)) return undefined
  try {
    const { type, payload } = JSON.parse(line)
    if (type === 'event_msg') return payload.type === 'task_complete' || payload.type === 'turn_aborted' ? 'end' : undefined
    if (type !== 'response_item' || (payload.call_id || payload.id) !== call) return undefined
    return /_call$/.test(payload.type) ? 'start' : /_output$/.test(payload.type) ? 'end' : undefined
  } catch { return undefined }
}

/** A number answers, on its own: in an approval, and in a request_user_input form, where it goes on to the next question
 *  too (measured on eight versions, 0.110.0 to 0.180.0). Nothing follows it: an Enter would answer that next one (#6262). */
export const createQuestionControl = (wait?: (ms: number) => Promise<void>) => numberedQuestionControl(step => [step.row.number], tells, wait)
export const questionControl = createQuestionControl()
