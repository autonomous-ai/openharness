import { randomBytes } from 'node:crypto'
import type { AskedStanding, EngineQuestionControl, QueuedKey } from '../../engines/facets/questionControl.js'
import { createQuestionControlHost } from '../../engines/worker/questionControlHost.js'
import { askedStands, questionControlAction, questionControlEnvelope, questionControlStep, questionStepText,
  QUESTION_CONTROL_APPLY, QUESTION_CONTROL_CAPABILITIES, QUESTION_CONTROL_HOST, QUESTION_CONTROL_IN_FLIGHT,
  QUESTION_CONTROL_QUERY_MS, QUESTION_CONTROL_VERSION, QUESTION_CONTROL_WAIT_MS, QUESTION_CONTROL_WRITES, QUEUED_KEYS } from '../../engines/worker/questionControlProtocol.js'
import type { RegisteredSession } from '../../lib/registry.js'
import type { QuestionControlFor, QuestionStepFailure } from '../../lib/questionControl.js'
import { boundedControl, createControlTransport, type ControlTransportDeps } from './controlTransport.js'

export interface QuestionControlsDeps extends ControlTransportDeps {
  inline(engine: string): EngineQuestionControl | undefined
  text(target: string, text: string, allowed: () => boolean): Promise<boolean>
  key(target: string, key: string, allowed: () => boolean): Promise<boolean>
}
const unavailable = () => new Error('question control unavailable')
interface Grant {
  service: string
  session: RegisteredSession
  text: string | undefined
  /** A press step's key: its one write (#5520). */
  press: QueuedKey | undefined
  allowed(): boolean
  pending: boolean
  writes: number
  /** Writes handed to the terminal: any one of them may have gone in, whatever the step's outcome. */
  dispatched: number
}

/** The worker navigates one approved step; it never receives the pending answer map or a pane locator. */
export function createQuestionControls(deps: QuestionControlsDeps) {
  const grants = new Map<string, Grant>()
  const transport = createControlTransport(deps, {
    version: QUESTION_CONTROL_VERSION, capabilities: QUESTION_CONTROL_CAPABILITIES, inFlight: QUESTION_CONTROL_IN_FLIGHT,
    capable: (reply, engine) => questionControlEnvelope(reply, ['questionControl', 'engine']) && reply.questionControl === QUESTION_CONTROL_VERSION && reply.engine === engine,
    result: reply => {
      if (!questionControlEnvelope(reply, ['ok', 'error', 'standing']) || reply.error !== undefined || reply.ok !== true
        || (reply.standing !== undefined && !askedStands(reply.standing))) throw unavailable()
    },
    unavailable, error: unavailable,
    connectionChanged: service => { for (const [token, grant] of grants) if (grant.service === service) grants.delete(token) },
  })
  const answer = (service: string, query: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> | null => {
    if (query !== QUESTION_CONTROL_HOST) return null
    return (async () => {
      const denied = { version: QUESTION_CONTROL_VERSION, error: 'ANSWER_FAILED' }
      if (!questionControlEnvelope(payload, ['query', 'token', 'action']) || typeof payload.token !== 'string' || !questionControlAction(payload.action)) return denied
      const grant = grants.get(payload.token), action = payload.action
      if (!grant || grant.service !== service) return denied
      // A press opens or leaves a queued question's view (#5520): its grant writes that key once and nothing else, and
      // no other step's grant writes a shifted key, so a worker handed a press presses no Enter or digit, and one handed
      // any other step opens no view.
      const shifted = action.kind === 'key' && QUEUED_KEYS.includes(action.key as QueuedKey)
      if (!grant.allowed() || grant.pending || ++grant.writes > (grant.press ? 1 : QUESTION_CONTROL_WRITES)
        || (action.kind === 'text' && action.text !== grant.text)
        || (grant.press ? !shifted || action.key !== grant.press : shifted)) { grants.delete(payload.token); return denied }
      // The approved text goes in once: typed a second time it would be a different answer from the one approved.
      if (action.kind === 'text') grant.text = undefined
      grant.pending = true
      grant.dispatched++
      try {
        const value = await boundedControl(action.kind === 'text'
          ? deps.text(grant.session.agentId, action.text, grant.allowed)
          : deps.key(grant.session.agentId, action.key, grant.allowed), QUESTION_CONTROL_QUERY_MS, unavailable)
        if (!grant.allowed() || typeof value !== 'boolean') { grants.delete(payload.token); return denied }
        if (!value) grants.delete(payload.token) // A failed or uncertain write never authorizes another key.
        return { version: QUESTION_CONTROL_VERSION, value }
      } catch { grants.delete(payload.token); return denied }
      finally { grant.pending = false }
    })()
  }
  const forSession: QuestionControlFor = registered => {
    const bound = transport.bind(registered)
    if (!bound) return undefined
    const { session, engine, service, isolated, run } = bound
    let failure: QuestionStepFailure | undefined, standing: AskedStanding | undefined
    return { failure: () => failure, standing: () => standing, apply: async (step, asks) => {
      const token = randomBytes(32).toString('hex')
      let admitted: Grant | undefined
      failure = undefined
      try {
        return await run(QUESTION_CONTROL_WAIT_MS, async (allowed, call) => {
          if (!questionControlStep(step)) throw unavailable()
          const value = structuredClone(step)
          admitted = { service, session, text: questionStepText(value), press: value.kind === 'press' ? value.key : undefined,
            allowed: () => allowed() && grants.has(token), pending: false, writes: 0, dispatched: 0 }
          grants.set(token, admitted)
          const asked = asks !== undefined && session.transcriptPath ? { transcriptPath: session.transcriptPath, call: asks } : undefined
          let told: AskedStanding | undefined
          if (isolated) told = (await call(QUESTION_CONTROL_APPLY, { step: value, token, ...(asked && { asked }) })).standing as AskedStanding | undefined
          else {
            const control = deps.inline(engine)
            told = asked && await control?.standing(asked)
            if (!control || (told !== 'over' && !await control.apply(value, createQuestionControlHost(action => answer(service, QUESTION_CONTROL_HOST, { version: QUESTION_CONTROL_VERSION, token, action })!)))) throw unavailable()
          }
          const grant = grants.get(token)
          if (!grant || grant.pending) throw unavailable()
          if (told === 'over') {
            if (!asked || admitted.dispatched) throw unavailable()
            standing = failure = told
            return false
          }
          if (standing !== 'unknown') standing = told
          return true
        })
      } catch {
        // A step that dispatched nothing typed nothing; one that dispatched a write may have answered (found by
        // the chaos run: the worker killed after the last key, the dialog closed, and the answer was reported failed).
        failure = admitted && admitted.dispatched > 0 ? 'uncertain' : 'refused'
        return false
      } finally { grants.delete(token) }
    } }
  }
  return { forSession, answer, connected: transport.connected, disconnected: transport.disconnected }
}
