import { randomUUID } from 'node:crypto'
import type { EngineLive } from '../facets/live.js'
import { codexAttachRules } from './attach.js'
import { failedEnds } from '../kit/events.js'
import { CodexNormalizer, codexTaskError, codexTaskLimited } from './normalizer.js'
import { codexSubagentResolverFor } from './subagent.js'

export const live: EngineLive = {
  attachRules: codexAttachRules,
  create(session) {
    const normalizer = new CodexNormalizer('live', codexSubagentResolverFor(session.codexHome))
    const generation = randomUUID()
    let turn = 0
    let openedAt: number | undefined, aborted = false
    return {
      engine: session.engine,
      get turnOpen() { return normalizer.turnOpen },
      ingest(line) {
        const events = normalizer.ingest(line)
        const at = normalizer.at
        for (const event of events) {
          if (event.type === 'turn_started') { turn++; openedAt = at; aborted = false } else if (event.type === 'turn_ended') aborted = event.payload.aborted === true
        }
        const failure = codexTaskError(line)
        // A turn its account's limit refused keeps its card but did not fail: the row's limit says Needs you (#6170).
        const failed = failure !== null && !codexTaskLimited(line, failure)
        // Codex runs its Stop and waits for it before it writes a turn's end, and a turn that errs or a prompt
        // hook stops ends the same way with none: no Stop ever follows a Codex end (facts-codex §5).
        const over = events.some((event) => event.type === 'turn_ended')
        return { events: failed ? failedEnds(events) : events, ...(failure === null ? {} : { failure }), ...(at === undefined ? {} : { at }),
          ...(over ? { over: true as const } : {}) }
      },
      snapshot: () => ({ identity: `${generation}:${turn}`, turnOpen: normalizer.turnOpen, continued: false,
        ...(openedAt === undefined ? {} : { openedAt }), ...(aborted ? { aborted: true as const } : {}), ...(normalizer.asking === undefined ? {} : { asking: normalizer.asking }),
        ...(normalizer.openCall === undefined ? {} : { call: normalizer.openCall }), commands: normalizer.openCommands }),
      closeTurn: (reason) => { if (normalizer.turnOpen && reason !== 'hook') aborted = true; normalizer.closeTurn() },
      windowStart: (offset) => { normalizer.thinkingPrefix = `thinking-codex-${offset.toString(36)}-` },
    }
  },
}
