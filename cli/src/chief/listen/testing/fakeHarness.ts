/**
 * Computers for Listen's specs: the line to their daemon is made up, and a conversation is Claude Code's own transcript lines.
 */
import { AgentClientError, type Daemon, type PushedEvent } from '../../../agentClient/daemon.js'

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
  /** Those that the registry has as a guest's. */
  readonly guests = new Set<string>()
  /** `agent_messages history` rows. */
  messages: Array<Record<string, unknown>> = []
  questions = new Map<string, Record<string, unknown>>()
  /** What its accounts service answers. */
  accounts: Record<string, unknown> = { labels: true, engines: [] }
  /** Agents in no list, which their computer knows all the same: one that waits to be started again. */
  held: FakeAgent[] = []
  now = Date.parse('2026-12-29T09:00:00.000Z')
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

  say(agent: FakeAgent, text: string, isLast = true): void {
    this.write(agent, { type: 'assistant', message: { role: 'assistant', stop_reason: isLast ? 'end_turn' : 'tool_use', content: [{ type: 'text', text }] } })
    if (isLast) agent.row.activity = { state: 'idle' }
  }

  call(agent: FakeAgent, tool: string, input: unknown): string {
    const call = id()
    this.write(agent, { type: 'assistant', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: call, name: tool, input }] } })
    return call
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

  asked(type: string): Array<Record<string, unknown>> { return this.requests.filter((request) => request.type === type).map(({ payload }) => payload) }

  async answer(type: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.requests.push({ type, payload })
    if (type === 'agents_list') return { agents: structuredClone([...this.agents.values()].map(({ row }) => row).filter((row) => payload.includeStopped === true || row.status !== 'stopped')) }
    if (type === 'accounts_list') return this.accounts
    if (type === 'agents_watch') return this.watches ? { ok: true } : { error: 'UNSUPPORTED' }
    if (type === 'agent_messages' && payload.action === 'delivered') return { messages: this.messages.filter((row) => (payload.ids as string[]).includes(String(row.id)) && (row.statuses as Array<{ agentId: string; state: string }>).some(({ agentId, state }) => agentId === payload.agentId && state === 'delivered')).map(({ id }) => ({ id })), others: [] }
    if (type === 'agent_messages') return { messages: this.messages.filter((row) => !payload.tabId || row.tabId === payload.tabId).slice(-Number(payload.limit)) }
    if (type !== 'session_get') return { error: 'UNSUPPORTED' }
    return [...this.agents.values(), ...this.held].some((one) => one.sessionId === payload.sessionId || one.id === payload.sessionId) ? { events: [], hasMore: false } : { error: 'NOT_FOUND' }
  }
}

class FakeLine implements Daemon {
  readonly watched = new Set<string>()
  heard: ((agentId: string, event: PushedEvent) => void) | null = null
  private lost: ((error: AgentClientError) => void) | undefined
  private isClosed = false

  constructor(private readonly computer: FakeComputer) {}

  get machineId(): string { return this.computer.machineId }

  async request(type: string, payload: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    if (this.isClosed) throw new AgentClientError('DISCONNECTED', 'closed')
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
