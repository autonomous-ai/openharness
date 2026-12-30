/**
 * Computers for Listen's specs. Only the line to them is made up: a conversation is Claude Code's own transcript lines,
 * read by Harness's own reader and dated by its own search index, as a daemon answers `session_get` and `session_tail`.
 */
import { AgentClientError, type Daemon, type PushedEvent } from '../../../agentClient/daemon.js'
import { lineToEvents, messagesToEvents, newTurnState, windowRawLines } from '../../../engines/claude/normalize.js'
import { TurnCollector } from '../../../lib/sessionSearch/turns.js'

let ids = 0
const id = (): string => `u${++ids}`

export interface FakeAgent {
  id: string
  sessionId: string
  lines: string[]
  row: Record<string, unknown>
}

export class FakeComputer {
  readonly agents = new Map<string, FakeAgent>()
  readonly requests: Array<{ type: string; payload: Record<string, unknown> }> = []
  readonly lines = new Set<FakeLine>()
  isOn = true
  /** Whether a tool may watch: a relay carries none. */
  watches = true
  guests = new Set<string>()
  /** Agents its `who` says nothing of yet. */
  unknown = new Set<string>()
  /** `agent_messages history` rows. */
  messages: Array<Record<string, unknown>> = []
  /** Share's invitations by agent (`harness_share_list`), each with who held control under it, as sharing/owner.ts answers. */
  shares = new Map<string, Array<{ id: string; permission: 'read' | 'write'; spans: Array<{ at: number; until: number | null }> }>>()
  /** Share does not answer: it failed, or was too slow. */
  /** What the daemon answers for Share in place of its list, as it does when it has none or Share does not answer. */
  shareRefusal: Record<string, unknown> | null = null
  questions = new Map<string, Record<string, unknown>>()
  screens = new Map<string, Record<string, unknown>>()
  hasWho = true
  /** What its accounts service answers. */
  accounts: Record<string, unknown> = { labels: true, engines: [] }
  /** Agents in no list, which their computer knows all the same: one that waits to be started again. */
  held: FakeAgent[] = []
  broken = new Set<string>()
  /** Cloud agents' conversations, by agent. */
  readonly cloud = new Map<string, Array<{ id: string; from: string; text: string; at: string }>>()
  /** A page of more events than this is too large for a reply. */
  largest = Infinity
  now = Date.parse('2026-12-29T09:00:00.000Z')
  running = 0
  mostRunning = 0
  /** Holds every `session_get` until it is resolved. */
  gate: Promise<void> | null = null
  /** Holds every line that is opened until it is resolved. */
  door: Promise<void> | null = null

  constructor(readonly machineId: string) {}

  agent(name: string, row: Record<string, unknown> = {}): FakeAgent {
    const agent: FakeAgent = { id: `${this.machineId}-${name}`, sessionId: `s-${this.machineId}-${name}`, lines: [], row: {} }
    agent.row = { id: agent.id, sessionId: agent.sessionId, name, engine: 'claude', status: 'active', activity: { state: 'idle' }, project: { cwd: `/work/${name}` }, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: this.time(), startedBy: null, parentAgentId: null, ...row }
    this.agents.set(agent.id, agent)
    return agent
  }

  time(): string { return new Date(this.now).toISOString() }

  private write(agent: FakeAgent, record: Record<string, unknown>): void {
    agent.lines.push(JSON.stringify({ uuid: id(), timestamp: this.time(), sessionId: agent.sessionId, ...record }))
    agent.row.updatedAt = this.time()
    this.now += 1_000
  }

  /** A prompt as Claude Code writes one, whoever typed it. */
  prompt(agent: FakeAgent, text: string, record: Record<string, unknown> = {}): void {
    this.write(agent, { type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: text }, ...record })
    agent.row.activity = { state: 'working' }
  }

  /** A Stop hook sends the agent back to work with [words]: a prompt in its history, and in the index only when the turn
   *  had ended by its own words. */
  sentBack(agent: FakeAgent, words: string): void {
    this.write(agent, { type: 'attachment', attachment: { type: 'hook_additional_context', hookEvent: 'Stop', content: [words] } })
  }

  /** One a schedule of the agent's own fires, which its history does not mark. */
  scheduled(agent: FakeAgent, text: string): void { this.prompt(agent, text, { isMeta: true, promptSource: 'system', origin: undefined }) }

  say(agent: FakeAgent, text: string, isLast = true): void {
    this.write(agent, { type: 'assistant', message: { role: 'assistant', stop_reason: isLast ? 'end_turn' : 'tool_use', content: [{ type: 'text', text }] } })
    if (isLast) agent.row.activity = { state: 'idle' }
  }

  /** What Claude Code tells the person between two calls: a thought that has its words. */
  update(agent: FakeAgent, text: string): void {
    this.write(agent, { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'thinking', thinking: text, signature: 'x' }] } })
  }

  call(agent: FakeAgent, tool: string, input: unknown): string {
    const call = id()
    this.write(agent, { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: call, name: tool, input }] } })
    return call
  }

  result(agent: FakeAgent, call: string, content: string, isError = false): void {
    this.write(agent, { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content, is_error: isError }] } })
  }

  push(agent: FakeAgent, type: string, payload: Record<string, unknown> = {}): void {
    for (const line of this.lines) if (line.watched.has(agent.id)) line.heard?.(agent.id, { type, payload })
  }

  /** A whole turn, pushed as the daemon pushes one. */
  turn(agent: FakeAgent, prompt: string, answer: string): void {
    this.prompt(agent, prompt)
    this.push(agent, 'user_message')
    this.say(agent, answer)
    this.push(agent, 'turn_ended')
  }

  stop(agent: FakeAgent): void { agent.row.status = 'stopped'; delete agent.row.activity }

  /** The agent begins another conversation (`/clear`), and its computer answers for the one it left no more, but for the
   *  search index. */
  clear(agent: FakeAgent): void {
    this.left.push({ ...agent, row: {} })
    agent.sessionId = String(agent.row.sessionId = `${agent.sessionId}-next`)
    agent.lines = []
  }
  private readonly left: FakeAgent[] = []

  /** Another agent's message that waits for no prompt: given at the next tool call, by the hook, and in no history. */
  hand(agent: FakeAgent, from: string, text: string, fyi = true): void {
    this.messages.push({ id: `m${String(this.messages.length).padStart(7, '0')}`, tabId: 't', from: { machineId: this.machineId, agentId: 'x', name: from, engine: 'claude', machine: 'Mac' }, to: [{ machineId: this.machineId, agentId: agent.id, name: '' }], text, at: this.now, ...(fyi ? { fyi } : {}),
      statuses: [{ messageId: '', machineId: this.machineId, agentId: agent.id, state: 'delivered', via: 'hook', at: this.now }] })
  }

  async open(asked?: (agentId: string, payload: Record<string, unknown>) => void): Promise<Daemon> {
    await this.door
    if (!this.isOn) throw new AgentClientError('DISCONNECTED', 'off')
    const line = new FakeLine(this)
    this.lines.add(line)
    for (const [agentId, payload] of this.questions) asked?.(agentId, payload)
    return line
  }

  turnOff(): void {
    this.isOn = false
    this.drop()
  }

  /** Every line falls, as when a relay lets go. */
  drop(): void { for (const line of [...this.lines]) line.end() }

  /** Every line there is goes on without a word: nothing on it is answered, and nothing says that it fell. */
  deafen(): void { for (const line of this.lines) line.isDeaf = true }

  asked(type: string): Array<Record<string, unknown>> { return this.requests.filter((request) => request.type === type).map(({ payload }) => payload) }

  async answer(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.requests.push({ type, payload })
    if (type === 'agents_list') return { agents: structuredClone([...this.agents.values()].map(({ row }) => row).filter((row) => payload.includeStopped === true || row.status !== 'stopped')) }
    if (type === 'accounts_list') return this.accounts
    if (type === 'harness_share_list') {
      if (this.shareRefusal) return this.shareRefusal
      const shares = this.shares.get(String(payload.agentId)) ?? []
      const shown = shares.find((share) => share.id === payload.history)
      return { shares: shares.map(({ id, permission, spans }) => ({ id, permission, hasHistory: spans.length > 0 })),
        ...(payload.history === undefined ? {} : { history: shown ? { id: shown.id, spans: shown.spans.map((span) => ({ ...span, end: span.until === null ? null : 'released' })) } : null }) }
    }
    if (type === 'session_search') {
      const ended = [...this.agents.values(), ...this.left].flatMap(({ id, sessionId, lines }) => (lines.length ? [{ agentId: id, sessionId, at: Date.parse(JSON.parse(lines.at(-1)!).timestamp) }] : []))
      return { hits: ended.filter(({ at }) => at >= Number(payload.from) && at <= Number(payload.to)).sort((a, b) => b.at - a.at).slice(0, Number(payload.limit)) }
    }
    if (type === 'agents_watch') return this.watches ? { ok: true } : { error: 'UNSUPPORTED' }
    if (type === 'agent_close') return this.screens.get(String(payload.agentId)) ?? { activity: 'working' }
    if (type === 'agent_messages' && payload.action === 'who') {
      if (!this.hasWho) return { error: 'DIRECTORY_UNAVAILABLE' }
      return { agents: (payload.agentIds as string[]).flatMap((agentId): Array<Record<string, unknown>> => {
        const row = this.agents.get(agentId)?.row
        return !row || row.status === 'stopped' || this.unknown.has(agentId) ? [] : this.guests.has(agentId) ? [{ agentId, guest: true }] : [{ agentId, state: (row.activity as { state?: string } | undefined)?.state ?? 'unknown' }]
      }) }
    }
    if (type === 'cloud_transcript') {
      const all = this.cloud.get(String(payload.agentId)) ?? []
      return { messages: all.slice(Number(payload.after)), total: all.length }
    }
    if (type === 'agent_messages' && payload.action === 'delivered') return { messages: this.messages.filter((row) => (payload.ids as string[]).includes(String(row.id)) && (row.statuses as Array<{ agentId: string; state: string }>).some(({ agentId, state }) => agentId === payload.agentId && state === 'delivered')).map(({ id }) => ({ id })), others: [] }
    if (type === 'agent_messages') return { messages: this.messages.filter((row) => !payload.tabId || row.tabId === payload.tabId).slice(-Number(payload.limit)) }
    const agent = [...this.agents.values(), ...this.held].find((one) => one.sessionId === payload.sessionId || one.id === payload.sessionId)
    if (type === 'session_tail') return this.tail(agent ?? this.left.find((one) => one.sessionId === payload.sessionId), payload)
    if (!agent) return { error: 'NOT_FOUND' }
    if (type === 'session_get' && this.broken.has(agent.id)) return { error: 'ENGINE_TRANSCRIPT_REFUSED', retryable: false }
    this.running++
    this.mostRunning = Math.max(this.mostRunning, this.running)
    try {
      await (this.gate ?? new Promise<void>((done) => { setImmediate(done) }))
      const { window, hasMore, oldestCursor } = windowRawLines(agent.lines, { limit: Number(payload.limit), ...(payload.before ? { before: String(payload.before) } : {}) })
      const events = messagesToEvents(window)
      return events.length > this.largest ? { error: 'ENGINE_REPLY_TOO_LARGE', retryable: false } : { events, hasMore, oldestCursor }
    } finally { this.running-- }
  }

  private tail(agent: FakeAgent | undefined, { beforeTurn = Infinity, maxChars }: Record<string, unknown>): Record<string, unknown> {
    if (!agent) return { error: 'NOT_INDEXED' }
    const turns = new TurnCollector(0), state = newTurnState()
    for (const [offset, line] of agent.lines.entries()) turns.feed(lineToEvents(line, state), offset, Date.parse(JSON.parse(line).timestamp))
    const { closed, open } = turns.finish(), all = [...closed, ...(open ? [open] : [])].filter(({ turn }) => turn < Number(beforeTurn))
    let size = 0
    const rows = all.reverse().filter(({ ask, answer, tools }, i) => (size += ask.length + answer.length + tools.length) <= Number(maxChars) || i === 0).reverse()
    return { rows, hasMore: rows.length > 0 && rows[0].turn > 0 }
  }
}

class FakeLine implements Daemon {
  readonly watched = new Set<string>()
  heard: ((agentId: string, event: PushedEvent) => void) | null = null
  private lost: ((error: AgentClientError) => void) | undefined
  private isClosed = false
  isDeaf = false

  constructor(private readonly computer: FakeComputer) {}

  get machineId(): string { return this.computer.machineId }

  async request(type: string, payload: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<Record<string, unknown>> {
    if (this.isClosed) throw new AgentClientError('DISCONNECTED', 'closed')
    if (this.isDeaf) {
      await new Promise((done) => { setTimeout(done, timeoutMs) })
      throw new AgentClientError(this.isClosed ? 'DISCONNECTED' : 'TIMEOUT', 'no answer')
    }
    const reply = await this.computer.answer(type, payload)
    if (this.isClosed) throw new AgentClientError('DISCONNECTED', 'closed')
    return reply
  }

  async watch(agentIds: string[], heard: (agentId: string, event: PushedEvent) => void, lost?: (error: AgentClientError) => void, options?: { turnsOnly?: true }): Promise<boolean> {
    const reply = await this.request('agents_watch', { agentIds, ...options })
    if (reply.ok !== true) return false
    this.watched.clear()
    for (const agentId of agentIds) this.watched.add(agentId)
    this.heard = heard
    this.lost = lost
    return true
  }

  /** The other end went. */
  end(): void {
    this.close()
    this.lost?.(new AgentClientError('DISCONNECTED', 'closed'))
  }

  close(): void {
    this.isClosed = true
    this.computer.lines.delete(this)
  }
}
