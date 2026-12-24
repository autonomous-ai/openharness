import { randomUUID } from 'node:crypto'
import type { EngineLive, LiveParser } from '../facets/live.js'
import { claudeAttachRules } from './attach.js'
import { lineToEvents, newTurnState } from './normalize.js'

function create(session: Parameters<EngineLive['create']>[0]): LiveParser {
  const state = newTurnState()
  const generation = randomUUID()
  let openedAt: number | undefined
  return {
    engine: session.engine,
    get turnOpen() { return state.turnOpen },
    ingest: (line) => {
      const before = state.opened
      const events = lineToEvents(line, state)
      if (state.opened !== before) openedAt = state.at
      return { events, ...(state.at === undefined ? {} : { at: state.at }), ...(state.over ? { over: true as const } : {}) }
    },
    snapshot: () => ({ identity: `${generation}:${state.opened ?? 0}`, turnOpen: state.turnOpen, continued: state.continued === true,
      ...(openedAt === undefined ? {} : { openedAt }) }),
    closeTurn(reason) {
      state.turnOpen = false
      // Its end is told with this: nothing holds it open for a subagent's (normalize.ts).
      if (reason === 'hook') state.stopped = state.opened ?? 0
      // A cancel has historically kept tool links and pending calls; a relaunch or Stop clears them.
      if (reason !== 'cancel') state.pendingTools.clear()
    },
    windowStart: (offset) => { state.thinkingPrefix = `thinking-live-${offset.toString(36)}-` },
  }
}

export const live: EngineLive = { create, attachRules: claudeAttachRules }
