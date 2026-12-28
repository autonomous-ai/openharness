import type { Daemon } from '../agentClient/daemon.js'
import { observedAgentId } from './hosts/observed.js'
import { personalPrompt } from './chiefPrompts.js'
import type { PlayerSession } from './playerLibrary.js'

export type Passage = { role: 'request' | 'agent' | 'teammate'; text: string }
type Open = (machine: string) => Promise<Pick<Daemon, 'request' | 'close'>>
type Clean = (s: string, n: number) => string
type Read = (agent: PlayerSession, signal: AbortSignal) => Promise<Passage[]>

// The player uses 48-byte fields including the terminator. An empty machine would open this
// computer instead, even for an agent whose owner just signed out.
function validId(value: string) {
  return typeof value === 'string' && value.length > 0 && value.length < 48 &&
    !/[\s\x00-\x1f\x7f]/.test(value) && Buffer.byteLength(value) < 48
}

export function readableSession(agent: PlayerSession) {
  return validId(agent.id) && agent.id !== '@chief' && validId(agent.machineId) && agent.status !== 'offline' &&
    typeof agent.engine === 'string' && !/^(terminal|shell|cmd|powershell|pwsh|bash|zsh|sh|fish|system)$/i.test(agent.engine.trim())
}

function visible(part: Record<string, unknown>, role: 'user' | 'assistant') {
  return part && !part.hidden && !part.isMeta && part.visible !== false &&
    (part.visibility === undefined || part.visibility === 'public') &&
    (part.role === undefined || part.role === role)
}

async function projectDaemon(machine: string, signal?: AbortSignal) {
  const { connectSocket, openDaemon, whereFor } = await import('../agentClient/daemon.js')
  signal?.throwIfAborted()
  const local = whereFor(undefined)
  if (!signal) return openDaemon(local, machine || local.machineId)
  // The client becomes available only after machine selection. Close the socket during
  // that wait too, or a series of timeouts can leave many connections open.
  let close: (() => void) | undefined
  try {
    return await openDaemon(local, machine, async where => {
      const socket = await connectSocket(where)
      close = () => socket.close()
      if (signal.aborted) {
        // Closing a connecting WebSocket emits an error before openDaemon owns it.
        socket.once('error', () => {})
        close()
        signal.throwIfAborted()
      }
      signal.addEventListener('abort', close, { once: true })
      return socket
    })
  } finally {
    if (close) signal.removeEventListener('abort', close)
  }
}

export function openProject(machine: string, signal?: AbortSignal) {
  return projectDaemon(machine, signal)
}

// session_get resolves a registered agent on its own machine. Read only visible messages, never
// the tool or reasoning stream. Keep short mid-turn answers even after a later tool call.
export async function readThread(agent: PlayerSession, signal: AbortSignal, clean: Clean,
  open: Open = machine => projectDaemon(machine, signal), appSession?: (agent: PlayerSession) => string | undefined, opening = false) {
  const rows: Passage[] = []
  if (signal.aborted || !readableSession(agent)) return rows
  const { id: sessionId, engine } = agent
  let close: (() => void) | undefined
  try {
    const client = await open(agent.machineId)
    if (signal.aborted) { client.close(); return rows }
    close = () => client.close()
    signal.addEventListener('abort', close, { once: true })
    const append = (role: Passage['role'], value: string) => {
      const text = clean(value.slice(0, 8192), 4096)
      // Split after masking and keep both halves of a character in the same passage.
      for (let i = 0; i < text.length;) {
        const width = (text.codePointAt(i + 511) ?? 0) > 0xffff ? 511 : 512
        rows.push({ role, text: text.slice(i, i + width) })
        i += width
      }
    }
    // The app owns this conversation. Resolve it again after the read, since
    // a sign-out or a closed window can retire its binding in the meantime.
    const session = appSession?.(agent)
    if (session) {
      if (session.length > 200 || observedAgentId(engine, session) !== sessionId) throw Error('conversation unavailable')
      const page = await client.request('session_tail', { sessionId: session, maxChars: 12000 }, 4000)
      if (signal.aborted) return []
      if (page.sessionId !== session || page.error || !page.external || !Array.isArray(page.rows) ||
          appSession?.(agent) !== session) throw Error('conversation unavailable')
      const turns = page.rows.slice(-48)
      const last = page.lastAsk as { turn?: unknown; ask?: unknown } | undefined
      if (last && !turns.some(t => t?.turn === last.turn) && personalPrompt(last.ask)) append('request', last.ask)
      for (const turn of turns) {
        if (personalPrompt(turn?.ask)) append('request', turn.ask)
        if (typeof turn?.answer === 'string') append('agent', turn.answer)
      }
      return rows
    }
    if (opening) {
      // Long conversations can begin thousands of events before session_get's last page.
      const { readPages } = await import('./chiefPages.js')
      const pages = await readPages(client, agent, signal, clean)
      if (signal.aborted) return []
      if (pages?.passages.length) return pages.passages.map(({role,text}) => ({role,text}))
    }
    const read = (limit: number) => client.request('session_get', { sessionId, limit }, 4000)
    let page = await read(12)
    if (page.error && page.retryable === true && !signal.aborted) page = await read(3)
    if (signal.aborted) return rows
    if (page.error || !Array.isArray(page.events) || (page.id !== undefined && page.id !== sessionId) ||
        (page.engine !== undefined && page.engine !== engine)) throw Error('conversation unavailable')
    let reply = ''
    for (const event of page.events.slice(-1500)) {
      const role = event?.type === 'text_delta' ? 'assistant' : event?.type === 'user_message' ? 'user' : undefined
      const value = role && visible(event, role) && visible(event.payload, role) ? event.payload.content : undefined
      if (role === 'assistant' && typeof value === 'string') {
        if (reply.length < 8192) reply += value.slice(0, 8192 - reply.length)
        continue
      }
      if (reply) append('agent', reply)
      reply = ''
      if (role !== 'user' || typeof value !== 'string') continue
      // A manager gets many routed reports. Neither the sender details nor the injected
      // routing instructions are part of the report, and a teammate cannot speak for the user.
      const peer = /(?:^|\n)\[m[0-9a-z]{7} from [^\n]{1,640} · [^\n]{1,128} · [^\n]{1,640}\]\s*\n([\s\S]+)/i.exec(value.slice(0, 16384))
      if (peer) append('teammate', peer[1])
      else if (personalPrompt(value)) append('request', value)
    }
    if (reply) append('agent', reply)
    return rows
  } catch (error) {
    if (signal.aborted) return []
    throw error
  } finally {
    if (close) {
      signal.removeEventListener('abort', close)
      if (!signal.aborted) close()
    }
  }
}

type Thread = { agent: PlayerSession; rows: Passage[]; at?: number }

const PASSAGES = 48
const BYTES = 24 * 1024

function journal(fresh: Passage[], previous: Passage[]) {
  const all = fresh.toReversed()
  all.push(...previous)
  // Eight 512-character requests can take more than 4 KiB in UTF-8. Leave room for their
  // actual sizes while keeping the newest answer first for a lookup.
  const goals = new Set<string>()
  let reserved = 0
  for (const { role, text } of all) {
    if (role !== 'request' || goals.has(text)) continue
    goals.add(text)
    reserved += Buffer.byteLength(text)
    if (goals.size === 8) break
  }
  const seen = new Set<string>()
  const keep: Passage[] = []
  let bytes = 0
  for (const { role, text } of all) {
    if (keep.length === PASSAGES) break
    if (role !== 'request' && role !== 'agent' && role !== 'teammate') continue
    const size = Buffer.byteLength(text)
    if (role === 'request') {
      if (goals.delete(text)) reserved -= size
    } else if (keep.length + goals.size >= PASSAGES || bytes + size > 20 * 1024) continue
    if (bytes + size + reserved > BYTES) continue
    const key = role + text
    if (seen.has(key)) continue
    seen.add(key)
    bytes += size
    // A slice of a masked message can otherwise keep its whole source string alive.
    keep.push({ role, text: Buffer.from(text).toString() })
  }
  return keep
}

// A busy manager cannot displace anyone else's context. After the first read, only activity
// pushes trigger a refresh.
export class ChiefThreads {
  private readonly threads = new Map<string, Thread>()
  private readonly waiting = new Set<Thread>()
  private readonly urgent = new Set<Thread>()
  private readonly active = new Map<Thread, AbortController>()
  private waitingNext = false
  private completed = 0
  private missed = 0
  private since = 0
  constructor(private readonly read: Read, private readonly log: (line: string) => void) {}

  library(agents: PlayerSession[]) {
    const all = new Map<string, PlayerSession>()
    const seen = new Set<string>()
    for (const a of agents.slice(0, 1000)) {
      if (!a?.id) continue
      // Activity names only an id. Even an offline or terminal copy makes that id ambiguous.
      if (seen.has(a.id)) all.delete(a.id)
      else if (readableSession(a)) all.set(a.id, a)
      seen.add(a.id)
    }
    if (!all.size) return this.clear()
    for (const [id, t] of this.threads) {
      const current = all.get(id)
      if (current?.machineId !== t.agent.machineId || current.engine !== t.agent.engine) this.remove(t)
    }
    for (const [id, agent] of all) {
      if (this.threads.has(id)) continue
      const t: Thread = { agent: { ...agent }, rows: [] }
      this.threads.set(id, t)
      this.waiting.add(t)
    }
    this.run()
  }

  changed(id: string, event: 'start' | 'activity' | 'end') {
    const t = this.threads.get(id)
    if (!t || (event === 'activity' && t.at !== undefined && (this.active.has(t) || Date.now() - t.at < 90_000))) return
    this.waiting.delete(t)
    this.urgent.add(t)
    this.run()
  }

  forWorker(agent: PlayerSession) {
    const thread = this.threads.get(agent.id)
    return thread && thread.agent.machineId === agent.machineId && thread.agent.engine === agent.engine &&
      agent.status !== 'offline' ? thread.rows : []
  }

  clear() {
    this.threads.clear()
    this.waiting.clear()
    this.urgent.clear()
    this.completed = this.missed = 0
    this.since = Date.now()
    this.waitingNext = false
    for (const [t, ctrl] of this.active) {
      t.rows = []
      ctrl.abort()
    }
  }

  private remove(t: Thread) {
    this.threads.delete(t.agent.id)
    this.waiting.delete(t)
    this.urgent.delete(t)
    t.rows = []
    this.active.get(t)?.abort()
  }

  // Take the first fresh turn, then alternate while both queues have work. At most two
  // entries can be reading, so finding a ready turn never copies the full queue.
  private next() {
    const waiting = this.waiting.values().next().value
    if (!waiting || !this.waitingNext) {
      for (const t of this.urgent) {
        if (this.active.has(t)) continue
        this.urgent.delete(t)
        this.waitingNext = !!waiting
        return t
      }
    }
    this.waitingNext = false
    if (waiting) this.waiting.delete(waiting)
    return waiting
  }

  private async refresh(t: Thread) {
    const ctrl = new AbortController()
    this.active.set(t, ctrl)
    const timer = setTimeout(() => ctrl.abort(), 5500)
    timer.unref()
    // A machine may stall before it gives readThread a client to close.
    let cancel!: () => void
    const cancelled = new Promise<void>(resolve => { cancel = resolve })
    ctrl.signal.addEventListener('abort', cancel)
    try {
      const rows = await Promise.race([this.read(t.agent, ctrl.signal), cancelled])
      if (this.threads.get(t.agent.id) !== t) return
      if (!rows || ctrl.signal.aborted) { this.missed++; return }
      t.rows = journal(rows, t.rows)
      this.completed++
    } catch (error) {
      if (this.threads.get(t.agent.id) !== t) return
      if ((error as NodeJS.ErrnoException)?.code === 'NOT_SIGNED_IN') this.clear()
      else this.missed++
    } finally {
      clearTimeout(timer)
      ctrl.signal.removeEventListener('abort', cancel)
    }
  }

  private run() {
    while (this.active.size < 2 && (this.waiting.size || this.urgent.size)) {
      const t = this.next()
      if (!t) return
      if (!this.active.size) this.since = Date.now()
      t.at = Date.now()
      void this.refresh(t).finally(() => {
        this.active.delete(t)
        if ((!this.active.size && !this.waiting.size && !this.urgent.size) || this.completed + this.missed >= 64) {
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
