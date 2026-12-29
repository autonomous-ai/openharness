/** Real native submission readers injected into unit hosts; production supervision never imports this. */
import { submission as agy } from '../engines/agy/submission.js'
import { submissionFor as workerSubmission } from '../engines/submissions.js'
import { seesTurns, stopPolicy, submissionPolicy } from '../engines/submissionPolicies.js'
import type { SubmissionReader } from '../lib/submissionReader.js'
const submissionFor = (engine: string) => engine === 'agy' ? agy : workerSubmission(engine)
export const inlineSubmission: SubmissionReader = {
  policy: submissionPolicy,
  stop: stopPolicy,
  seesTurns,
  read: async (session, capture, prompt, columns) => submissionFor(session.engine)?.read(capture, prompt, columns) ?? null,
  echo: async (session, recorded) => submissionFor(session.engine)?.echo(recorded) ?? null,
  nextKey: async (session, capture, text) => submissionFor(session.engine)?.nextKey?.(capture, text) ?? null,
}
