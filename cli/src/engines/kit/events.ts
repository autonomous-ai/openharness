/** Engine-independent events delivered to the core and its consumers. */
export interface SubagentSummary {
  agentId?: string
  agentType?: string
  totalTokens?: number
  totalDurationMs?: number
  totalToolUseCount?: number
}

export type SessionEvent =
  | { type: 'user_message'; payload: { content: string; images?: Array<{ media_type: string; data: string }> } }
  | { type: 'thinking_delta'; payload: { content: string; thinkingId?: string } }
  | { type: 'thinking_title'; payload: { thinkingId?: string; title: string } }
  | { type: 'text_delta'; payload: { content: string; /** What the agent says on the way (Codex's commentary): no part of the turn's answer. */ commentary?: true } }
  | { type: 'tool_start'; payload: { id: string; tool: string; input: unknown; parentToolUseId?: string } }
  | { type: 'tool_end'; payload: { id: string; tool: string; output: string; /** Last 600 raw chars, before `output` is cut to its head. */ outputTail?: string; isError: boolean; summary: string; parentToolUseId?: string; subagent?: SubagentSummary; durationSeconds?: number } }
  | { type: 'context_compact'; payload: { message: string; trigger?: string } }
  | { type: 'done'; payload: { result: string } }

/** Live-stream events: replay events + the derived turn lifecycle. */
export type LiveEvent =
  | SessionEvent
  | { type: 'turn_started'; payload: { userMessage: string } }
  // aborted = no recap follows: killed by an interrupt, or failed. error = the turn failed: the engine's own error, told
  // on its card (core/turns/funnel.ts announceTurnAborted); a flag, never its words (#6170).
  | { type: 'turn_ended'; payload: { aborted?: true; error?: true } }
  // An ASYNC sub-agent actually finished. `id` is the spawning tool_use id, so it pairs with the
  // `tool_start`/`tool_end` of the same sub-agent (see taskNotificationEvent).
  | { type: 'subagent_finished'; payload: { id: string; status: string; summary?: string } }

/** [events] with each turn end marked failed: the turn whose failure is told with them (#6170). */
export function failedEnds(events: LiveEvent[]): LiveEvent[] {
  return events.map(event => event.type === 'turn_ended' ? { ...event, payload: { ...event.payload, error: true } } : event)
}

export interface LastTurnText {
  userMessage: string
  assistantText: string
}
