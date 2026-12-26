import type { EngineNormalizer } from '../types.js'
import type { LastTurnText, LiveEvent, SessionEvent } from '../../lib/normalize.js'
import { quotaStop } from '../../cable/quotaStop.js'
import { literalToolCall } from '../../lib/literalToolCall.js'
import { TurnAsking } from '../kit/turnAsking.js'
import {
  codexToolDescriptor,
  isCodexInternalToolCall,
  resolveCodexSubagent,
  type CodexSubagentResolver,
} from './subagent.js'

type JsonObject = Record<string, unknown>

const MAX_OUTPUT = 2_000
const MAX_THINKING = 500
const ORCHESTRATION_TOOLS = new Set([
  'spawn_agent',
  'wait_agent',
  'list_agents',
  'send_message',
  'followup_task',
  'interrupt_agent',
  'close_agent',
  'resume_agent',
])

interface TaskInput {
  subagent_type: string
  name?: string
  title: string
  description: string
}

interface SpawnState {
  launcherId: string
  input: TaskInput
}

interface ChildResult {
  output: string
  isError: boolean
}

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function parse(line: string): JsonObject | null {
  try { return object(JSON.parse(line)) } catch { return null }
}

function payload(raw: JsonObject): JsonObject | null {
  const direct = object(raw.payload)
  return object(direct?.item) ?? direct
}

function clip(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}\n…[truncated]` : value
}

const TEXT_PART_TYPES = new Set(['input_text', 'output_text', 'text'])

function textContent(item: JsonObject): string {
  const content = item.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      const p = object(part)
      // Compared case-INSENSITIVELY because codex's TUI capitalises exactly one of these: an
      // `AgentMessage` part is `{"type":"Text"}` while a `UserMessage` part is `{"type":"text"}`
      // (measured 475/475 vs 107/107 across real rollouts). A case-sensitive list drops the capitalised
      // one silently — every assistant message would arrive empty rather than missing, which is the
      // harder failure to spot.
      return p && TEXT_PART_TYPES.has(string(p.type).toLowerCase()) ? string(p.text) : ''
    })
    .filter(Boolean)
    .join('')
}

/**
 * Codex speaks TWO rollout vocabularies, and which one a file uses depends on the SURFACE, not on the
 * version. Measured by correlating `session_meta.originator` with `cli_version` over every rollout on a
 * real machine:
 *
 *   codex-tui  0.146  →  event_msg/user_message   · event_msg/agent_message     (text in `item.message`)
 *   codex-tui  0.147  →  event_msg/item_completed · item.type UserMessage/AgentMessage (text in `content`)
 *   codex_exec 0.147  →  the OLD pair, still
 *
 * So the old names are NOT legacy. `codex exec` — which is what the recap, oneshot and router pools run
 * (`lib/summarize.ts`, `lib/oneshot.ts`) — keeps writing them at the very version that changed the TUI,
 * and 0.146 TUI rollouts stay on disk to be replayed as web history. Both are read; neither is dropped.
 *
 * Dual support cannot open a turn twice: the two vocabularies never appear in the same file (checked
 * across every rollout on that machine — each is exclusively one or the other).
 *
 * The names below are what `eventMessage` actually sees, because `payload()` unwraps `payload.item` —
 * the string `item_completed` is never visible to it.
 */
const USER_TURN_TYPES = new Set(['user_message', 'UserMessage'])
const AGENT_TEXT_TYPES = new Set(['agent_message', 'AgentMessage'])

/** The text of one message, from whichever vocabulary wrote it: old carries it flat, new in `content`. */
function messageText(item: JsonObject): string {
  return string(item.message) || textContent(item)
}

/**
 * What the person said. Codex 0.160's answer to a question that does not stop the turn
 * (`request_user_input_async`) is a user message wrapping JSON `[{answer, question, questionItemId}]` in
 * `<send_user_message_question_reply>`, and was read as typed, wrapper and all (real 0.160 rollouts).
 */
function userText(item: JsonObject): string {
  const text = messageText(item)
  const body = /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*(?:<\/send_user_message_question_reply>\s*)?$/.exec(text)?.[1]
  if (body === undefined) return text
  let replies: unknown
  try { replies = JSON.parse(body) } catch { return body }
  const lines = (Array.isArray(replies) ? replies : []).map(object).flatMap((entry) => {
    const [answer, question] = [string(entry?.answer).trim(), string(entry?.question).trim()]
    return answer ? [question ? `${question} → ${answer}` : answer] : []
  })
  return lines.join('\n') || body
}

function parseInput(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {}
  try { return JSON.parse(value) } catch { return value }
}

function outputText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === 'string') return part
      const p = object(part)
      return p && typeof p.text === 'string' ? p.text : ''
    }).filter(Boolean).join('')
  }
  try { return JSON.stringify(value) ?? '' } catch { return String(value) }
}

/** A shell result that says it exited non-zero: exec_command prints "Process exited with code N" (or
 * "Exit code: N") as a header line, and the older shell tool wraps `metadata.exit_code` in JSON. */
function nonZeroExit(output: string): boolean {
  return /^(?:Process exited with code|Exit code:)\s*[1-9]\d*/m.test(output.slice(0, 300))
    || /"metadata"\s*:\s*\{\s*"exit_code"\s*:\s*[1-9]/.test(output.slice(-300))
}

function parseObject(value: unknown): JsonObject | null {
  const direct = object(value)
  if (direct) return direct
  if (typeof value !== 'string') return null
  try { return object(JSON.parse(value)) } catch { return null }
}

function taskInput(value: unknown): TaskInput {
  const args = object(parseInput(value)) ?? {}
  const message = string(args.message) || string(args.prompt)
  let title = string(args.title) || string(args.description)

  if (!title && Array.isArray(args.items)) {
    for (const entry of args.items) {
      const item = object(entry)
      const itemText = string(item?.text)
      const match = /(?:^|\s)description\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s]+))/i.exec(itemText)
      if (match) { title = match[1] || match[2] || match[3]; break }
    }
  }
  if (!title && message) {
    const match = /(?:^|\s)description\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s.]+))/i.exec(message)
    if (match) title = match[1] || match[2] || match[3]
  }
  const description = message
    .replace(/(?:^|\s)description\s*=\s*(?:"[^"]+"|'[^']+'|[^\s.]+)\.?\s*/i, '')
    .trim()
    || title
    || 'Delegated task'
  title ||= description.split(/[.\n]/)[0].trim().slice(0, 80) || 'Delegated task'

  return {
    subagent_type: string(args.agent_type) || string(args.subagent_type) || 'agent',
    title,
    description,
  }
}

function childResults(value: unknown): Map<string, ChildResult> {
  const result = new Map<string, ChildResult>()
  const parsed = parseObject(value)
  const states = object(parsed?.status) ?? object(parsed?.agents_states)
  if (!states) return result

  for (const [childId, rawState] of Object.entries(states)) {
    const state = object(rawState)
    if (!state) continue
    if (typeof state.completed === 'string') {
      result.set(childId, { output: state.completed, isError: false })
    } else if (typeof state.failed === 'string') {
      result.set(childId, { output: state.failed, isError: true })
    } else if (state.status === 'completed' || state.status === 'failed') {
      result.set(childId, {
        output: string(state.message) || `Subagent ${state.status}`,
        isError: state.status === 'failed',
      })
    }
  }
  return result
}

/** Whether the error a turn ended in ([codexTaskError]'s [message]) is its account's limit, as accounts/stops.ts reads
 *  the same end: Codex's kind, or the words of a quota stop. */
export function codexTaskLimited(rawLine: string, message: string): boolean {
  // Asked only of a line codexTaskError read an error from: it parses.
  const error = object(payload(parse(rawLine)!)?.error)
  return error?.codex_error_info === 'usage_limit_exceeded' || quotaStop(message, Date.now()) !== null
}

/**
 * The failure message codex records when a turn dies, or null for anything else.
 *
 * Codex does close the turn on its own — the error rides ON the `task_complete` event rather than
 * replacing it — so nothing hangs. What was lost is the REASON: the turn ended with
 * `last_agent_message: null` and no text, so the web showed a turn that finished having said nothing:
 *
 *   {"type":"event_msg","payload":{"type":"task_complete","turn_id":"019fb768-…",
 *     "last_agent_message":null,
 *     "error":{"message":"You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage
 *              to purchase more credits or try again at Aug 5th, 2026 11:09 AM."}}}
 *
 * Verified against a real rollout (codex 0.145). `turn_aborted` carries no error of its own — a user
 * interrupt is not a failure — so only `task_complete` is read here.
 */
export function codexTaskError(rawLine: string): string | null {
  const raw = parse(rawLine)
  if (!raw || string(raw.type) !== 'event_msg') return null
  const item = payload(raw)
  if (!item || string(item.type) !== 'task_complete') return null
  const message = string(object(item.error)?.message)
  return message.trim() || null
}

/**
 * `<codex_internal_context source="goal">…<objective>x</objective>…` → the objective.
 *
 * Codex records a `/goal x` submission ONLY as this injected `response_item` user message — it emits
 * NO `event_msg/user_message` at all — and re-injects the same context at the head of every
 * continuation turn the goal drives. Everything in this normalizer keys off `user_message`, so
 * without this a goal session produced ZERO turn events: the adapter's submit-verify never saw the
 * turn open and reported "The agent did not accept the message", and every autonomous turn after
 * that was invisible to the web + device.
 */
function goalObjective(item: JsonObject): string | null {
  if (string(item.role) !== 'user') return null
  const content = Array.isArray(item.content) ? item.content : []
  const text = content.map((part) => string(object(part)?.text)).filter(Boolean).join('\n')
  if (!text.includes('<codex_internal_context source="goal">')) return null
  return text.match(/<objective>\s*([\s\S]*?)\s*<\/objective>/)?.[1]?.trim() || null
}

function subagentNotification(item: JsonObject): { childId: string; result: ChildResult } | null {
  if (item.role !== 'user') return null
  const content = textContent(item)
  const match = /<subagent_notification>\s*([\s\S]*?)\s*<\/subagent_notification>/.exec(content)
  if (!match) return null
  const parsed = parseObject(match[1])
  const childId = string(parsed?.agent_path) || string(parsed?.agent_id)
  const status = object(parsed?.status)
  if (!childId || !status) return null
  if (typeof status.completed === 'string') return { childId, result: { output: status.completed, isError: false } }
  if (typeof status.failed === 'string') return { childId, result: { output: status.failed, isError: true } }
  return null
}

function toolSummary(name: string, output: string, isError: boolean): string {
  const first = output.split('\n').map((line) => line.trim()).find(Boolean) ?? ''
  if (isError) return first ? `${name} failed: ${first}` : `${name} failed`
  return first || `${name} completed`
}

function compactEvent(): LiveEvent {
  return {
    type: 'context_compact',
    payload: { message: 'Context was compacted — the previous conversation has been summarized to free up space.' },
  }
}

export class CodexNormalizer implements EngineNormalizer {
  private open = false
  private pendingTask = false
  private toolNames = new Map<string, string>()
  private rawToolNames = new Map<string, string>()
  private hiddenToolCalls = new Set<string>()
  private pendingSpawns = new Map<string, SpawnState>()
  private childLaunchers = new Map<string, SpawnState>()
  private pendingChildResults = new Map<string, ChildResult>()
  private completedChildren = new Set<string>()
  /** Codex 0.160 (multi-agent v2): spawn call id → child, and child path → its last report (subAgentActivity). */
  private startedChildren = new Map<string, { threadId: string; path: string }>()
  private childReports = new Map<string, { text: string; final: boolean }>()
  private thinkingCounter = 0
  /** See `TurnState.thinkingPrefix`. */
  thinkingPrefix = 'thinking-codex-'
  private compactJustEmitted = false
  /** Objective of the active `/goal`, so its re-injection each turn isn't read as a new submission. */
  private goalObjective: string | null = null
  private readonly turnAsking = new TurnAsking()
  /** A child was at work here. One can outlive its turn, whose end closes every card, so it is not taken for ended. */
  private hadChildren = false
  /** When Codex wrote the last record read (its own `timestamp`), epoch ms; undefined when it says none. */
  at: number | undefined

  constructor(
    private readonly mode: 'live' | 'replay',
    private readonly resolveSubagent: CodexSubagentResolver = resolveCodexSubagent,
  ) {}

  get turnOpen(): boolean { return this.open }

  /** See `LiveTurn.asking` and `LiveTurn.call`. */
  get asking(): string | undefined { return this.turnAsking.value }
  get openCall(): string | undefined { return this.turnAsking.call }

  closeTurn(): void { this.open = false; this.pendingTask = false }

  ingest(line: string): LiveEvent[] {
    const raw = parse(line)
    const at = typeof raw?.timestamp === 'string' ? Date.parse(raw.timestamp) : NaN
    this.at = Number.isSafeInteger(at) ? at : undefined
    if (!raw) { if (line.trim()) this.turnAsking.doubt(); return [] }
    const topType = string(raw.type)
    const item = payload(raw)
    const type = string(item?.type)

    if (topType === 'compacted') {
      this.compactJustEmitted = true
      return [compactEvent()]
    }
    if (topType === 'event_msg' && type === 'context_compacted') {
      if (this.compactJustEmitted) { this.compactJustEmitted = false; return [] }
      return [compactEvent()]
    }
    if (this.compactJustEmitted && topType === 'event_msg' && type === 'token_count') return []
    this.compactJustEmitted = false
    if (!item) return []

    if (topType === 'event_msg') return this.eventMessage(type, item)
    if (topType === 'response_item') return this.responseItem(type, item)
    return []
  }

  finishReplay(): LiveEvent[] {
    if (this.mode !== 'replay') return []
    return [...this.completeOutstanding(false), { type: 'done', payload: { result: 'success' } }]
  }

  private eventMessage(type: string, item: JsonObject): LiveEvent[] {
    if (type === 'task_started') {
      this.pendingTask = true
      return []
    }

    if (USER_TURN_TYPES.has(type)) {
      const message = userText(item)
      if (!message) return []
      if (this.mode === 'replay') return [{ type: 'user_message', payload: { content: message } }]
      const events: LiveEvent[] = []
      if (this.open) events.push({ type: 'turn_ended', payload: {} })
      this.pendingTask = false
      this.openTurn()
      events.push({ type: 'turn_started', payload: { userMessage: message } })
      return events
    }

    // Every `phase` streams — `commentary`, `final_answer`, and the ones that carry none. That is parity
    // rather than an expansion: the old vocabulary already emitted several `agent_message` per turn
    // (measured on a real 0.146 rollout), because codex's preambles were always part of the answer.
    // The commentary says so: whoever keeps what a turn said as it goes (core/turns/ends.ts) leaves it out
    // of the answer, as `lastCodexTurnText` does.
    if (AGENT_TEXT_TYPES.has(type)) {
      const message = messageText(item)
      return message ? [{ type: 'text_delta', payload: { content: message, ...(string(item.phase) === 'commentary' ? { commentary: true as const } : {}) } }] : []
    }

    if (type === 'SubAgentActivity') return this.subAgentActivity(item)

    if (type === 'task_complete' || type === 'turn_aborted') {
      this.pendingTask = false
      const aborted = type === 'turn_aborted'
      const events = this.completeOutstanding(aborted)
      if (!this.open || this.mode === 'replay') return events
      this.open = false
      // A turn the person stopped says so, as Claude Code's interrupt does. Codex also aborts a turn it replaced, a
      // review that ended and a spent budget: those are the turn's plain end, told as news (facts-codex §2).
      const stopped = aborted && string(item.reason) === 'interrupted'
      return [...events, { type: 'turn_ended', payload: stopped ? { aborted: true } : {} }]
    }

    return []
  }

  /**
   * A goal-context injection opens a turn. The FIRST one is the user's actual `/goal x` submission —
   * labelled `/goal <objective>` so it reproduces the injected prompt byte-for-byte and the adapter's
   * submit-verify fingerprint matches. Codex re-injects the identical context to drive each
   * continuation turn; those are labelled distinctly so they don't read as the user asking again.
   */
  private goalTurn(objective: string): LiveEvent[] {
    const submission = this.goalObjective !== objective
    this.goalObjective = objective
    const userMessage = submission ? `/goal ${objective}` : `Continuing goal: ${objective}`
    if (this.mode === 'replay') return [{ type: 'user_message', payload: { content: userMessage } }]
    const events: LiveEvent[] = []
    if (this.open) events.push({ type: 'turn_ended', payload: {} })
    this.pendingTask = false
    this.openTurn()
    events.push({ type: 'turn_started', payload: { userMessage } })
    return events
  }

  private openTurn(): void {
    this.open = true
    this.turnAsking.opened(this.at, this.hadChildren)
  }

  /** A call began, for `asking`. A script (code mode) runs its tools inside its one record: only one that is a single
   *  call asks once. */
  private asks(id: string, name: string, input: unknown): void {
    this.turnAsking.started(id, name !== 'exec' || (typeof input === 'string' && literalToolCall(input) !== null))
    if (ORCHESTRATION_TOOLS.has(name)) { this.hadChildren = true; this.turnAsking.doubt() }
  }

  private responseItem(type: string, item: JsonObject): LiveEvent[] {
    // event_msg user/agent messages are authoritative and are emitted once. The one exception is an
    // internal subagent_notification, which closes the matching Task launcher and is never user text.
    if (type === 'message') {
      const objective = goalObjective(item)
      if (objective) return this.goalTurn(objective)
      const notification = subagentNotification(item)
      return notification ? this.completeChild(notification.childId, notification.result) : []
    }

    if (type === 'agent_message') { this.noteChildReport(item); return [] }

    if (type === 'reasoning') {
      const summary = Array.isArray(item.summary)
        ? item.summary.map((part) => string(object(part)?.text)).filter(Boolean).join('\n')
        : string(item.summary)
      if (!summary) return []
      return [{
        type: 'thinking_delta',
        payload: { content: clip(summary, MAX_THINKING), thinkingId: `${this.thinkingPrefix}${this.thinkingCounter++}` },
      }]
    }

    if (type === 'function_call' || type === 'custom_tool_call' || type === 'tool_search_call') {
      const id = string(item.call_id) || string(item.id)
      const name = string(item.name) || (type === 'tool_search_call' ? 'tool_search' : 'tool')
      if (this.mode === 'live') this.asks(id, name, item.arguments ?? item.input)
      if (!id) return []
      if (isCodexInternalToolCall(name, item.arguments ?? item.input)) {
        this.hiddenToolCalls.add(id)
        return []
      }
      this.rawToolNames.set(id, name)

      if (name === 'spawn_agent') {
        const input = taskInput(item.arguments ?? item.input)
        const spawn = { launcherId: id, input }
        this.pendingSpawns.set(id, spawn)
        this.toolNames.set(id, 'Task')
        return []
      }
      if (ORCHESTRATION_TOOLS.has(name)) return []

      const descriptor = codexToolDescriptor(name, item.arguments ?? item.input, string(item.namespace))
      this.toolNames.set(id, descriptor.tool)
      return [{ type: 'tool_start', payload: { id, tool: descriptor.tool, input: descriptor.input } }]
    }

    if (type === 'function_call_output' || type === 'custom_tool_call_output' || type === 'tool_search_output') {
      const id = string(item.call_id) || string(item.id)
      this.turnAsking.ended(id)
      if (!id) return []
      if (this.hiddenToolCalls.delete(id)) return []
      const rawName = this.rawToolNames.get(id) || ''
      this.rawToolNames.delete(id)
      if (rawName === 'spawn_agent') return this.handleSpawnOutput(id, item)
      if (ORCHESTRATION_TOOLS.has(rawName)) return this.completeFromStatus(item.output)

      const name = this.toolNames.get(id) || 'tool'
      this.toolNames.delete(id)
      const rawOutput = outputText(item.output)
      const shell = name === 'Bash' // only a shell prints an exit code as a header; an MCP/web result may merely quote one
      const isError = item.is_error === true || item.status === 'failed' || (shell && nonZeroExit(rawOutput))
      return [{
        type: 'tool_end',
        payload: {
          id,
          tool: name,
          output: clip(rawOutput, MAX_OUTPUT),
          ...(shell ? { outputTail: rawOutput.slice(-600) } : {}),
          isError,
          summary: toolSummary(name, rawOutput, isError),
        },
      }]
    }

    return []
  }

  private handleSpawnOutput(id: string, item: JsonObject): LiveEvent[] {
    const spawn = this.pendingSpawns.get(id)
    if (!spawn) return []
    this.toolNames.delete(id)
    const parsed = parseObject(item.output)
    // Codex 0.160's output is only `{"task_name":"/root/<name>"}`: the child's thread is in the SubAgentActivity
    // before it, else its path names it. Without them every sub-agent read as failed (real 0.160 rollouts).
    const started = this.startedChildren.get(id)
    this.startedChildren.delete(id)
    const taskName = string(parsed?.task_name)
    const childId = string(parsed?.agent_id) || string(parsed?.thread_id) || started?.threadId || started?.path || taskName
    if (childId) {
      const nickname = string(parsed?.nickname) || string(parsed?.name) || taskName.split('/').pop() || ''
      if (nickname) spawn.input.name = nickname
      this.pendingSpawns.delete(id)
      this.childLaunchers.set(childId, spawn)
      const events: LiveEvent[] = [{
        type: 'tool_start',
        payload: { id: spawn.launcherId, tool: 'Task', input: spawn.input },
      }]
      const pending = this.pendingChildResults.get(childId)
      if (!pending) return events
      this.pendingChildResults.delete(childId)
      return [...events, ...this.completeChild(childId, pending)]
    }

    this.pendingSpawns.delete(id)
    const output = outputText(item.output) || 'Subagent failed to start'
    return [
      { type: 'tool_start', payload: { id: spawn.launcherId, tool: 'Task', input: spawn.input } },
      {
        type: 'tool_end',
        payload: {
          id: spawn.launcherId,
          tool: 'Task',
          output: clip(output, MAX_OUTPUT),
          isError: true,
          summary: toolSummary('Task', output, true),
        },
      },
    ]
  }

  /** v2's sub-agent life: `started` (keyed by the spawn's call id) names the child's thread, and `completed` is
   *  the only sign it finished: v2 writes no `<subagent_notification>`, and `wait_agent` carries no status. */
  private subAgentActivity(item: JsonObject): LiveEvent[] {
    const [kind, threadId, path, callId] = [item.kind, item.agent_thread_id, item.agent_path, item.id].map(string)
    if (kind === 'started' && callId && (threadId || path)) this.startedChildren.set(callId, { threadId, path })
    if (kind !== 'completed') return []
    const childId = [threadId, path].find((id) => id && this.childLaunchers.has(id)) || threadId || path
    const report = this.childReports.get(path)
    this.childReports.delete(path)
    return childId ? this.completeChild(childId, { output: report?.text ?? '', isError: false }) : []
  }

  /** A v2 child's message to its parent (`Message Type: FINAL_ANSWER|MESSAGE`, …, `Payload:` and the text),
   *  kept by sender as its Task's result; a final answer outranks a later progress message. */
  private noteChildReport(item: JsonObject): void {
    const author = string(item.author)
    const text = textContent(item)
    const final = /^Message Type:\s*FINAL_ANSWER\b/m.test(text)
    const body = (/(?:^|\n)Payload:[ \t]*\n?([\s\S]*)$/.exec(text)?.[1] ?? text).trim()
    if (author && body && !(this.childReports.get(author)?.final && !final)) this.childReports.set(author, { text: body, final })
  }

  private completeFromStatus(value: unknown): LiveEvent[] {
    const events: LiveEvent[] = []
    for (const [childId, result] of childResults(value)) events.push(...this.completeChild(childId, result))
    return events
  }

  private completeChild(childId: string, result: ChildResult): LiveEvent[] {
    if (this.completedChildren.has(childId)) return []
    const spawn = this.childLaunchers.get(childId)
    if (!spawn) {
      this.pendingChildResults.set(childId, result)
      return []
    }

    this.completedChildren.add(childId)
    this.childLaunchers.delete(childId)
    this.pendingChildResults.delete(childId)
    let info: ReturnType<CodexSubagentResolver> = null
    try { info = this.resolveSubagent(childId) } catch { /* close the Task even if history is unreadable */ }

    const events: LiveEvent[] = []
    for (const event of info?.events ?? []) {
      if (event.type === 'tool_start') {
        events.push({
          type: 'tool_start',
          payload: { ...event.payload, parentToolUseId: spawn.launcherId },
        })
      } else {
        events.push({
          type: 'tool_end',
          payload: { ...event.payload, parentToolUseId: spawn.launcherId },
        })
      }
    }
    const output = result.output || (result.isError ? 'Subagent failed' : 'Subagent completed')
    events.push({
      type: 'tool_end',
      payload: {
        id: spawn.launcherId,
        tool: 'Task',
        output: clip(output, MAX_OUTPUT),
        isError: result.isError,
        summary: toolSummary('Task', output, result.isError),
        subagent: {
          agentId: childId,
          agentType: info?.agentType ?? spawn.input.subagent_type,
          totalToolUseCount: info?.totalToolUseCount ?? 0,
          totalTokens: info?.totalTokens ?? 0,
          totalDurationMs: info?.totalDurationMs ?? 0,
        },
      },
    })
    return events
  }

  private completeOutstanding(isError: boolean): LiveEvent[] {
    const events: LiveEvent[] = []
    for (const childId of [...this.childLaunchers.keys()]) {
      events.push(...this.completeChild(childId, {
        output: isError ? 'Subagent turn aborted' : 'Subagent completed',
        isError,
      }))
    }
    for (const [callId, spawn] of this.pendingSpawns) {
      const output = isError ? 'Subagent turn aborted' : 'Subagent finished without an agent id'
      events.push(
        { type: 'tool_start', payload: { id: spawn.launcherId, tool: 'Task', input: spawn.input } },
        {
          type: 'tool_end',
          payload: {
            id: spawn.launcherId,
            tool: 'Task',
            output,
            isError: true,
            summary: toolSummary('Task', output, true),
          },
        },
      )
      this.pendingSpawns.delete(callId)
    }
    this.pendingChildResults.clear()
    this.startedChildren.clear()
    this.childReports.clear()
    return events
  }
}

export function codexMessagesToEvents(
  rawLines: string[],
  resolveSubagent: CodexSubagentResolver = resolveCodexSubagent,
): SessionEvent[] {
  const normalizer = new CodexNormalizer('replay', resolveSubagent)
  const events: SessionEvent[] = []
  for (const line of rawLines) events.push(...normalizer.ingest(line) as SessionEvent[])
  events.push(...normalizer.finishReplay() as SessionEvent[])
  return events
}

/** Select only records that can affect lastCodexTurnText. Empty user messages do not reset a
 * turn. Discard tool receipts while scanning so a long latest turn does not retain them all. */
export function selectCodexRecapLine(line: string): 'keep' | 'skip' | 'stop' {
  const raw = parse(line)
  const item = raw && payload(raw)
  if (!raw || !item) return 'skip'
  if (raw.type === 'response_item' && string(item.type) === 'message') return goalObjective(item) ? 'stop' : 'skip'
  if (raw.type !== 'event_msg') return 'skip'
  const itemType = string(item.type)
  if (USER_TURN_TYPES.has(itemType) && userText(item)) return 'stop'
  return AGENT_TEXT_TYPES.has(itemType) ? 'keep' : 'skip'
}

/**
 * The record `CodexNormalizer.ingest` opens a turn on — a user message with text, or a `/goal` context
 * injection — decided from the record alone, as `ingest` decides it whatever came before. Attaching
 * folds from the last one of these (lib/attachTranscript.ts); see `startsClaudeTurn`.
 */
export function startsCodexTurn(line: string): boolean {
  const raw = parse(line)
  if (!raw || raw.type === 'compacted') return false
  const item = payload(raw)
  if (!item) return false
  const type = string(item.type)
  if (raw.type === 'event_msg') return USER_TURN_TYPES.has(type) && !!userText(item)
  return raw.type === 'response_item' && type === 'message' && goalObjective(item) !== null
}

/**
 * Where a Codex task's work begins (`task_started`, written before the turn's first message) and
 * where one ends (`task_complete`, `turn_aborted`). Everything the normalizer keeps across messages —
 * tool names, sub-agents in flight — belongs to one task and is cleared when it ends, so a fold that
 * starts at the task's beginning keeps all of it, a message sent mid-task included.
 */
export function codexTaskBoundary(line: string): 'begins' | 'ends' | null {
  const raw = parse(line)
  const item = raw && raw.type === 'event_msg' ? payload(raw) : null
  const type = item ? string(item.type) : ''
  return type === 'task_started' ? 'begins' : type === 'task_complete' || type === 'turn_aborted' ? 'ends' : null
}

/** A record's word on the rollout's last task, read newest first once Codex died (#5545): a beginning opens it (true),
 *  an end closes it (false), any other record says nothing (null). The newest record with a word is the task's state. */
export function codexTurnMark(line: string): boolean | null {
  const boundary = codexTaskBoundary(line)
  return boundary === null ? null : boundary === 'begins'
}

/** The objective a `/goal` turn opener carries, or null. Whether that turn reads as the submission or a
 *  continuation depends on the goal record before it, which is the one older record a fold from the
 *  last turn has to be shown. */
export function codexGoalOf(line: string): string | null {
  const raw = parse(line)
  const item = raw && raw.type === 'response_item' ? payload(raw) : null
  return item && string(item.type) === 'message' ? goalObjective(item) : null
}

export function lastCodexTurnText(rawLines: string[]): LastTurnText | null {
  let userMessage = ''
  let assistantText = ''
  // Codex marks each of its messages with a `phase`: `commentary` is what it says on the way — "I'll
  // check the official page", "I'm about to ask you to choose" — and `final_answer` is the answer. A
  // recap built from both opened on the announcement rather than the outcome (measured 2026-09-15: a
  // turn that asked a question recapped as "I'll ask for the colour choice."). Only the final answer is
  // the turn's text; commentary counts only when a rollout carries no phases at all (an older Codex).
  let finalText = ''
  let sawPhase = false
  const take = (item: JsonObject, message: string): void => {
    const phase = string(item.phase)
    if (phase) sawPhase = true
    if (phase === 'commentary') return
    if (phase === 'final_answer') finalText += `${finalText ? '\n\n' : ''}${message}`
    assistantText += `${assistantText ? '\n\n' : ''}${message}`
  }
  for (const line of rawLines) {
    const raw = parse(line)
    if (!raw) continue
    const item = payload(raw)
    if (!item) continue
    // A `/goal` turn has no `user_message` — its prompt lives in the injected goal context.
    if (raw.type === 'response_item' && string(item.type) === 'message') {
      const objective = goalObjective(item)
      if (objective) { userMessage = `/goal ${objective}`; assistantText = ''; finalText = ''; sawPhase = false }
      continue
    }
    if (raw.type !== 'event_msg') continue
    const itemType = string(item.type)
    if (USER_TURN_TYPES.has(itemType)) {
      const message = userText(item)
      if (message) { userMessage = message; assistantText = ''; finalText = ''; sawPhase = false }
    } else if (AGENT_TEXT_TYPES.has(itemType)) {
      const message = messageText(item)
      if (message) take(item, message)
    }
  }
  const text = sawPhase ? finalText : assistantText
  return text ? { userMessage, assistantText: text } : null
}

/**
 * Whether a Codex history page may start at this line: a user's message, or the injected context a goal
 * turn starts on — so a turn is never split. Shared by `windowCodexLines` and the bounded pager
 * (lib/transcriptPages.ts), so the two cannot drift apart.
 */
export function codexPageStart(line: string): boolean {
  const raw = parse(line)
  const item = raw ? payload(raw) : null
  if (raw?.type === 'event_msg' && item && USER_TURN_TYPES.has(string(item.type))) return true
  // A goal turn starts on the injected goal context, not on a `user_message`.
  return raw?.type === 'response_item' && !!item && string(item.type) === 'message' && !!goalObjective(item)
}

export function windowCodexLines(
  rawLines: string[],
  opts: { limit: number; before?: string },
): { window: string[]; hasMore: boolean; oldestCursor: string | null; staleCursor?: boolean } {
  let endIndex = rawLines.length
  if (opts.before) {
    const match = /^codex:(\d+)$/.exec(opts.before)
    if (!match) return { window: [], hasMore: false, oldestCursor: null, staleCursor: true }
    endIndex = Number(match[1])
    if (!Number.isSafeInteger(endIndex) || endIndex < 0 || endIndex > rawLines.length) {
      return { window: [], hasMore: false, oldestCursor: null, staleCursor: true }
    }
  }

  let start = Math.max(0, endIndex - opts.limit)
  while (start > 0 && !codexPageStart(rawLines[start])) start--
  return {
    window: rawLines.slice(start, endIndex),
    hasMore: start > 0,
    oldestCursor: `codex:${start}`,
  }
}

export function codexSessionMeta(rawLines: string[]): { id: string; cwd: string; cliVersion: string } | null {
  for (const line of rawLines) {
    const raw = parse(line)
    if (raw?.type !== 'session_meta') continue
    const item = payload(raw)
    if (!item) continue
    const id = string(item.id) || string(item.session_id)
    if (id) return { id, cwd: string(item.cwd), cliVersion: string(item.cli_version) }
  }
  return null
}
