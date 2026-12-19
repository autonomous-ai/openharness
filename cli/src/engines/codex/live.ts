import { randomUUID } from 'node:crypto'
import { quotaStop } from '../../cable/quotaStop.js'
import type { EngineLive } from '../facets/live.js'
import { codexAttachRules } from './attach.js'
import { CodexNormalizer, codexTaskError } from './normalizer.js'
import { codexSubagentResolverFor } from './subagent.js'

export const live: EngineLive = {
  attachRules: codexAttachRules,
  create(session) {
    const normalizer = new CodexNormalizer('live', codexSubagentResolverFor(session.codexHome))
    const generation = randomUUID()
    let turn = 0
    let openedAt: number | undefined
    return {
      engine: session.engine,
      get turnOpen() { return normalizer.turnOpen },
      ingest(line) {
        const events = normalizer.ingest(line)
        const at = normalizer.at
        for (const event of events) if (event.type === 'turn_started') { turn++; openedAt = at }
        const failure = codexTaskError(line)
        // Refused at the account's usage limit, as the dial reads it in the same words: not finished (#5766).
        if (failure !== null && quotaStop(failure, Date.now())) for (const event of events) if (event.type === 'turn_ended') event.payload.limit = true
        // Codex runs its Stop and waits for it before it writes a turn's end, and a turn that errs or a prompt
        // hook stops ends the same way with none: no Stop ever follows a Codex end (facts-codex §5).
        const over = events.some((event) => event.type === 'turn_ended')
        return { events, ...(failure === null ? {} : { failure }), ...(at === undefined ? {} : { at }),
          ...(over ? { over: true as const } : {}) }
      },
      snapshot: () => ({ identity: `${generation}:${turn}`, turnOpen: normalizer.turnOpen, continued: false,
        ...(openedAt === undefined ? {} : { openedAt }) }),
      closeTurn: () => { normalizer.closeTurn() },
      windowStart: (offset) => { normalizer.thinkingPrefix = `thinking-codex-${offset.toString(36)}-` },
    }
  },
}
