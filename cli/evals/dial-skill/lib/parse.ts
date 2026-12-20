/**
 * Reads what `claude -p --output-format stream-json --verbose` prints into the run the grader and the report use:
 * the final answer, the turns in the report's `Turn` shape, the served model and the token usage.
 */

export interface Turn { role: 'system' | 'user' | 'assistant' | 'tool_call' | 'tool_result'; content: string; name?: string; thinking?: string }
export interface Usage {
  input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number
  // The cache writes by how long the cache keeps them, which bill at different rates.
  cache_creation?: { ephemeral_5m_input_tokens: number; ephemeral_1h_input_tokens: number }
}
export interface RunResult {
  answer: string
  transcript: Turn[]
  model: string | null
  usage: Usage
  stop_reason: string | null
  // `unlisted`: the run started with other skills or another Claude Code than its condition's probe, so the dial's
  // description may not have been given; the runner sets it.
  status: 'ok' | 'truncated' | 'unlisted'
  tool_calls: number
  limited: boolean
  // Cut before the result event of a round (killed, or crashed): that round's usage is the messages' as they began, its
  // output a floor. Or compacted by a Claude Code that does not say what that used.
  cut?: true
  // What the run started with, which the runner matches against its condition's probe. Left out when the stream has
  // no init event, as a stand-in's does.
  init?: { session_id: string | null; skills: string[]; claude_version: string | null }
  // Claude Code compacted the session in this run.
  compacted?: true
}

/** The words Claude Code ends a run with when the account's subscription or rate limit stops it: "hit your limit", and
 *  with the window named in up to three words, "hit your weekly limit", "hit your 5-hour limit", "hit your Opus weekly
 *  limit" (#5788). */
const LIMIT = /usage limit|rate.?limit|hit your (?:[\w-]+ ){0,3}limit/i

/** Whether a `result` event, from stream-json or json output alike, is Claude Code stopped by the account limit. */
export function limitedBy(result: Record<string, unknown>): boolean {
  return result.is_error === true && typeof result.result === 'string' && LIMIT.test(result.result)
}

/** When the limit resets, in Claude Code's own words (" (resets 6pm)"), or '' when its message names no time. */
export function resetsOf(result: Record<string, unknown>): string {
  const resets = typeof result.result === 'string' ? /\bresets [^\n·]{1,80}/.exec(result.result) : null
  return resets ? ` (${resets[0].trim()})` : ''
}

const SYNTHETIC = '<synthetic>'

interface Block { type: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown }

export function parseClaudeStream(jsonl: string): RunResult {
  const run: RunResult = { answer: '', transcript: [], model: null, usage: { input_tokens: 0, output_tokens: 0 }, stop_reason: null, status: 'ok', tool_calls: 0, limited: false }
  const toolNames = new Map<string, string>()
  // The models that answered the main thread, in order: init echoes --model, not what served it, and a subagent may
  // run on another model by design. Claude Code gives its own messages (an API error, the account limit) the model
  // '<synthetic>': no model served them.
  const served = new Set<string>()
  // A run killed before its result event was billed for what it did. Claude Code prints a message once per content
  // block, each with the message's usage as it began streaming, so each message counts once and its output is a floor.
  // These are the messages since the last result event: a background command or subagent that ends after the answer has
  // Claude Code begin another round in the same run, with a result of its own.
  const messages = new Map<string, Usage>()
  const rounds: Usage[] = []
  let isOpen = true
  // The report shows thinking folded into the turn it led to, so it waits for that turn.
  let thinking: string | undefined
  const push = (turn: Turn): void => {
    if (thinking !== undefined) turn.thinking = thinking
    thinking = undefined
    run.transcript.push(turn)
  }

  for (const event of events(jsonl)) {
    if (event.type === 'system' && event.subtype === 'init') {
      run.init ??= {
        session_id: typeof event.session_id === 'string' ? event.session_id : null,
        skills: Array.isArray(event.skills) ? event.skills.filter((s): s is string => typeof s === 'string') : [],
        claude_version: typeof event.claude_code_version === 'string' ? event.claude_code_version : null,
      }
      isOpen = true
    } else if (event.type === 'system' && event.subtype === 'compact_boundary') {
      run.compacted = true
    } else if (event.type === 'assistant' || event.type === 'user') {
      if (event.type === 'assistant') isOpen = true
      const message = event.message as { content?: unknown; model?: unknown; id?: unknown; usage?: unknown } | undefined
      if (event.type === 'assistant' && event.parent_tool_use_id === null) {
        if (typeof message?.model === 'string' && message.model !== SYNTHETIC) served.add(message.model)
        if (typeof message?.id === 'string' && message.usage !== undefined) messages.set(message.id, usageOf(message.usage))
      }
      const content = message?.content
      const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
      for (const block of blocks) {
        if (block.type === 'thinking') {
          // Unless asked to show it, Claude Code prints thinking with empty text: nothing to fold into a turn.
          if (block.thinking) thinking = thinking === undefined ? block.thinking : `${thinking}\n\n${block.thinking}`
        } else if (block.type === 'text') push({ role: event.type, content: block.text ?? '' })
        else if (block.type === 'tool_use') {
          toolNames.set(block.id ?? '', block.name ?? '')
          push({ role: 'tool_call', name: block.name ?? '', content: JSON.stringify(block.input ?? {}, null, 2) })
          run.tool_calls++
        } else if (block.type === 'tool_result') push({ role: 'tool_result', name: toolNames.get(block.tool_use_id ?? '') ?? '', content: resultText(block.content) })
      }
    } else if (event.type === 'result') {
      isOpen = false
      messages.clear()
      run.answer = typeof event.result === 'string' ? event.result : ''
      // `usage` leaves out a subagent's calls and a compaction's.
      const all = event.model_usage_since_last_result as Record<string, Record<string, unknown>> | undefined
      rounds.push(all ? sumUsage(Object.values(all).map(modelUsageOf)) : usageOf(event.usage))
      if (!all && run.compacted) run.cut = true
      run.stop_reason = typeof event.stop_reason === 'string' ? event.stop_reason : null
      if (event.subtype === 'error_max_turns') run.status = 'truncated'
      run.limited ||= limitedBy(event)
    } else if (event.type === 'rate_limit_event') {
      // Only the run's own status: overage may be refused while the plan still allows the run.
      if ((event.rate_limit_info as { status?: unknown } | undefined)?.status === 'rejected') run.limited = true
    }
  }
  // Thinking with no turn after it still belongs in the transcript.
  if (thinking !== undefined) push({ role: 'assistant', content: '' })
  run.usage = sumUsage([...rounds, ...messages.values()])
  if (isOpen) run.cut = true
  // More than one is named so that no check of the model's prefix accepts it.
  run.model = served.size > 1 ? `mixed: ${[...served].join(', ')}` : served.values().next().value ?? null
  return run
}

/** One parsed event per line. The last line may be torn when the process was killed mid-write, so it is dropped; a
 *  broken line before it means the stream is not what the parser expects, and that must be seen. */
function events(jsonl: string): Record<string, unknown>[] {
  const lines = jsonl.split('\n').filter((line) => line.trim() !== '')
  const out: Record<string, unknown>[] = []
  lines.forEach((line, i) => {
    try {
      out.push(JSON.parse(line))
    } catch (err) {
      if (i < lines.length - 1) throw new Error(`claude stream-json line ${i + 1} is not JSON: ${(err as Error).message}`)
    }
  })
  return out
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part: Block) => (part.type === 'text' ? part.text ?? '' : `[${part.type}]`)).join('\n')
}

/** The token counts of a `usage` object, from stream-json and json output alike. */
export function usageOf(raw: unknown): Usage {
  const u = (raw ?? {}) as Record<string, unknown>
  const n = (key: string): number => (typeof u[key] === 'number' ? u[key] : 0)
  const usage: Usage = { input_tokens: n('input_tokens'), output_tokens: n('output_tokens') }
  if (typeof u.cache_read_input_tokens === 'number') usage.cache_read_input_tokens = u.cache_read_input_tokens
  if (typeof u.cache_creation_input_tokens === 'number') usage.cache_creation_input_tokens = u.cache_creation_input_tokens
  const split = (u.cache_creation ?? {}) as Record<string, unknown>
  if (typeof split.ephemeral_5m_input_tokens === 'number' && typeof split.ephemeral_1h_input_tokens === 'number') {
    usage.cache_creation = { ephemeral_5m_input_tokens: split.ephemeral_5m_input_tokens, ephemeral_1h_input_tokens: split.ephemeral_1h_input_tokens }
  }
  return usage
}

/** The token counts of a model's entry in `model_usage_since_last_result`, which names them its own way. */
function modelUsageOf(entry: Record<string, unknown>): Usage {
  return usageOf({
    input_tokens: entry.inputTokens, output_tokens: entry.outputTokens,
    cache_read_input_tokens: entry.cacheReadInputTokens, cache_creation_input_tokens: entry.cacheCreationInputTokens,
    cache_creation: { ephemeral_5m_input_tokens: entry.cacheCreationEphemeral5mInputTokens, ephemeral_1h_input_tokens: entry.cacheCreationEphemeral1hInputTokens },
  })
}

/** The token counts of several calls together, cache writes kept apart by how long the cache keeps them. */
export function sumUsage(usages: Usage[]): Usage {
  const total: Usage = { input_tokens: 0, output_tokens: 0 }
  for (const u of usages) {
    total.input_tokens += u.input_tokens
    total.output_tokens += u.output_tokens
    if (u.cache_read_input_tokens !== undefined) total.cache_read_input_tokens = (total.cache_read_input_tokens ?? 0) + u.cache_read_input_tokens
    if (u.cache_creation_input_tokens !== undefined) total.cache_creation_input_tokens = (total.cache_creation_input_tokens ?? 0) + u.cache_creation_input_tokens
    if (u.cache_creation !== undefined) {
      const t = total.cache_creation ?? { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }
      total.cache_creation = {
        ephemeral_5m_input_tokens: t.ephemeral_5m_input_tokens + u.cache_creation.ephemeral_5m_input_tokens,
        ephemeral_1h_input_tokens: t.ephemeral_1h_input_tokens + u.cache_creation.ephemeral_1h_input_tokens,
      }
    }
  }
  return total
}
