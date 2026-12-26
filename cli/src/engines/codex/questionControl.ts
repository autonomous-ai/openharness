import { numberedQuestionControl } from '../kit/questionControl.js'

/** A number answers, on its own: in an approval, and in a request_user_input form, where it goes on to the next question
 *  too (measured on eight versions, 0.110.0 to 0.180.0). Nothing follows it: an Enter would answer that next one (#6262). */
export const createQuestionControl = (wait?: (ms: number) => Promise<void>) => numberedQuestionControl(step => [step.row.number], wait)
export const questionControl = createQuestionControl()
