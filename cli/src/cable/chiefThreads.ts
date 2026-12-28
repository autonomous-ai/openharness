import type { Daemon } from '../agentClient/daemon.js'
import { personalPrompt } from './chiefPrompts.js'
import type { PlayerSession } from './playerLibrary.js'

export type Passage = { role: 'request' | 'agent' | 'teammate'; text: string }
type Open = (machine: string) => Promise<Pick<Daemon, 'request' | 'close'>>
type Clean = (s: string, n: number) => string
type Read = (agent: PlayerSession, signal: AbortSignal) => Promise<Passage[]>

export async function openProject(machine: string) {
  const { openDaemon, whereFor } = await import('../agentClient/daemon.js')
  const local = whereFor(undefined)
  return openDaemon(local, machine || local.machineId)
}

// session_get resolves a registered agent on its own machine. Read only visible messages, never
// the tool or reasoning stream. Keep short mid-turn answers even after a later tool call.
export async function readThread(agent: PlayerSession, signal: AbortSignal, clean: Clean, open: Open = openProject) {
  const rows: Passage[] = []
  if (signal.aborted) return rows
  const client = await open(agent.machineId)
  const close = () => client.close()
  try {
    if (signal.aborted) return rows
    signal.addEventListener('abort', close, { once: true })
    const read = (limit: number) => client.request('session_get', { sessionId: agent.id, limit }, 4000)
    let page = await read(12)
    if (page.error && page.retryable === true && !signal.aborted) page = await read(3)
    if (signal.aborted) return rows
    if (page.error || !Array.isArray(page.events)) throw Error('conversation unavailable')
    let reply = ''
    const append = (role: Passage['role'], value: string) => {
      const text = clean(value.slice(0, 8192), 4096)
      // Split after masking so a key can never straddle a boundary.
      for (let i = 0; i < text.length; i += 512) rows.push({ role, text: text.slice(i, i + 512) })
    }
    for (const event of page.events.slice(-1500)) {
      const value = event?.payload?.content
      if (event?.type === 'text_delta' && typeof value === 'string') {
        if (reply.length < 8192) reply += value.slice(0, 8192)
        continue
      }
      if (reply) append('agent', reply)
      reply = ''
      if (event?.type !== 'user_message' || typeof value !== 'string') continue
      // A manager gets many routed reports. Neither the sender details nor the injected
      // routing instructions are part of the report, and a teammate cannot speak for the user.
      const peer = /(?:^|\n)\[m[0-9a-z]{7} from [^\n]{1,640} · [^\n]{1,128} · [^\n]{1,640}\]\s*\n([\s\S]+)/i.exec(value.slice(0, 16384))
      if (peer) append('teammate', peer[1])
      else if (personalPrompt(value)) append('request', value)
    }
    if (reply) append('agent', reply)
    return rows
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}

type Thread = { agent: PlayerSession; rows: Passage[]; at: number; reading?: AbortController }

// Journal per session, not a single stream where one busy manager displaces everyone else.
// Fresh turns take precedence over filling a cold roster. Only activity pushes trigger refreshes.
export class ChiefThreads {
  private readonly threads = new Map<string, Thread>()
  private readonly waiting = new Set<Thread>()
  private readonly urgent = new Set<Thread>()
  private active = 0
  private completed = 0
  private missed = 0
  private since = 0
  constructor(private readonly read: Read, private readonly log: (line: string) => void) {}

  library(agents: PlayerSession[]) {
    const all = new Map<string, PlayerSession>()
    const seen = new Set<string>()
    for (const a of agents.slice(0, 1000)) {
      if (!a.id || a.id === '@chief' || /^(terminal|shell|cmd)$/i.test(a.engine) || a.status === 'offline') continue
      if (seen.has(a.id)) all.delete(a.id)
      else if (all.size < 256) all.set(a.id, a)
      seen.add(a.id)
    }
    for (const [id, t] of this.threads) {
      if (all.get(id)?.machineId === t.agent.machineId) continue
      this.threads.delete(id)
      this.waiting.delete(t)
      this.urgent.delete(t)
      t.reading?.abort()
    }
    for (const [id, agent] of all) {
      if (this.threads.has(id)) continue
      const t: Thread = { agent, at: 0, rows: [] }
      this.threads.set(id, t)
      this.waiting.add(t)
    }
    this.run()
  }

  changed(id: string, event: 'start' | 'activity' | 'end') {
    const t = this.threads.get(id)
    if (!t || (event === 'activity' && (t.reading || Date.now() - t.at < 90000))) return
    this.waiting.delete(t)
    this.urgent.add(t)
    this.run()
  }

  forWorker(agent: PlayerSession) {
    const thread = this.threads.get(agent.id)
    return thread?.agent.machineId === agent.machineId ? thread.rows : []
  }

  clear() {
    this.waiting.clear()
    this.urgent.clear()
    for (const thread of this.threads.values()) thread.reading?.abort()
    this.threads.clear()
  }

  private run() {
    while (this.active < 2 && (this.waiting.size || this.urgent.size)) {
      const t = [...this.urgent].find(t => !t.reading) ?? this.waiting.values().next().value
      if (!t) return
      this.urgent.delete(t)
      this.waiting.delete(t)
      if (!this.active) this.since = Date.now()
      this.active++
      const ctrl = t.reading = new AbortController()
      const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(5500)])
      t.at = Date.now()
      void this.read(t.agent, signal).then(rows => {
        if (ctrl.signal.aborted || this.threads.get(t.agent.id) !== t) return
        if (signal.aborted) { this.missed++; return }
        const seen = new Set<string>()
        const all = [...rows.reverse(), ...t.rows]
        const reserve = Math.min(8, new Set(all.filter(p => p.role === 'request').map(p => p.text)).size)
        let replies = 0
        let bytes = 0
        const keep: Passage[] = []
        for (const entry of all) {
          if (keep.length >= 48) break
          if (entry.role !== 'request' && replies >= 48 - reserve) continue
          const key = entry.role + entry.text
          if (seen.has(key)) continue
          seen.add(key)
          const size = Buffer.byteLength(entry.text)
          if (bytes + size > 24576 || (entry.role !== 'request' && bytes + size > 20480)) continue
          if (entry.role !== 'request') replies++
          bytes += size
          keep.push(entry)
        }
        t.rows = keep
        this.completed++
      }).catch(() => { if (!ctrl.signal.aborted) this.missed++ }).finally(() => {
        t.reading = undefined
        this.active--
        if ((!this.active && !this.waiting.size && !this.urgent.size) || this.completed + this.missed >= 64) {
          if (this.completed || this.missed)
            this.log(`chief conversations read=${this.completed} unavailable=${this.missed} ms=${Date.now() - this.since}`)
          this.completed = this.missed = 0
          this.since = Date.now()
        }
        this.run()
      })
    }
  }
}
