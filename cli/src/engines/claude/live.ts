import { randomUUID } from 'node:crypto'
import type { EngineLive, LiveParser } from '../facets/live.js'
import { TurnAsking } from '../kit/turnAsking.js'
import { claudeAttachRules } from './attach.js'
import { lineToEvents, newTurnState, SUBAGENT_TOOLS } from './normalize.js'

function create(session: Parameters<EngineLive['create']>[0]): LiveParser {
  const state = newTurnState()
  const generation = randomUUID()
  const asking = new TurnAsking()
  let openedAt: number | undefined, aborted = false
  return {
    engine: session.engine,
    get turnOpen() { return state.turnOpen },
    ingest: (line) => {
      const before = state.opened
      const events = lineToEvents(line, state)
      if (state.opened !== before) { openedAt = state.at; asking.opened(state.at) }
      if (state.cut) asking.doubt()
      for (const event of events) {
        if (event.type === 'turn_started' || event.type === 'turn_ended') aborted = event.type === 'turn_ended' && event.payload.aborted === true
        if (event.type === 'tool_start') asking.started(event.payload.id, !SUBAGENT_TOOLS.has(event.payload.tool))
        else if (event.type === 'tool_end') asking.ended(event.payload.id)
      }
      return { events, ...(state.at === undefined ? {} : { at: state.at }), ...(state.over ? { over: true as const } : {}) }
    },
    snapshot: () => ({ identity: `${generation}:${state.opened ?? 0}`, turnOpen: state.turnOpen, continued: state.continued === true,
      ...(openedAt === undefined ? {} : { openedAt }), ...(aborted ? { aborted: true as const } : {}), ...(asking.value === undefined ? {} : { asking: asking.value }),
      ...(asking.call === undefined ? {} : { call: asking.call }),
      ...(state.toolIdToName.get(asking.call ?? '') === 'AskUserQuestion' ? { question: true as const } : {}) }),
    closeTurn(reason) {
      if (state.turnOpen && reason !== 'hook') aborted = true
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
