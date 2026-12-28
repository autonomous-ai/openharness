import { createHash, randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { tellDevices } from '../devices/listenerClient.js'
import type { LiveEvent } from '../engines/kit/events.js'
import { cutText, shownOneLine } from '../lib/cleanText.js'
import { redactSecretsInText } from '../lib/redactSecrets.js'
import { maskSecrets } from '../lib/secretMask.js'
import type { Recaps } from '../services/recaps.js'
import type { ChiefSignal } from './chiefSignal.js'
import { parseTestSummary } from './turnStats.js'

type Lifecycle = Parameters<Recaps['port']['lifecycle']>[0]
type Binding = Pick<ChiefSignal, 'agent' | 'session' | 'engine'>
type Observation = Omit<ChiefSignal, keyof Binding | 'at' | 'id' | 'text'> & { text?: string }
type Worker = {
  source: Binding
  request: string
  text: string
  withheld?: boolean
  forgotten?: boolean
  timer?: NodeJS.Timeout
  gap: boolean
  // Only opaque invocation ids and check fingerprints. Null means already closed.
  calls: Map<string, string | null>
}

const MAX_TEXT = 2048
const MAX_EVENTS = 1024
const hash = (...values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 32)
const key = (s: string, max: number) => typeof s === 'string' && s.length <= max && /^[a-zA-Z0-9_.:-]+$/.test(s)
  && !/Lamp_/i.test(s) && redactSecretsInText(s) === s && !maskSecrets(s).count

function visible(part: Record<string, unknown>, role: string) {
  return !part.hidden && !part.isMeta && part.visible !== false && (part.visibility === undefined || part.visibility === 'public')
    && (part.role === undefined || part.role === role)
}

// A forwarded instruction is not a request from the owner. Withhold the whole passage when it contains
// a credential or command. Cutting first can leave a fragment of the very value that needs masking.
const envelope = /\[(?:Harness\]|from |m[a-z0-9]{7} from )|<(?:hook_prompt|codex_delegation|teammate-message|task-notification|system-reminder|environment_context|thinking|reasoning|system|developer)\b/i
const sensitive = /Lamp_|(?:^|[^a-z0-9])(?:sk-|(?:gh[opsur]|github_pat)(?:_|$)|(?:bearer|authorization|password|passphrase|credentials?|secret|token|api[ _-]?key|private key|account)\b|(?:user|login)\s*[:=])/i
const technical = /[@\\\x60]|:\/\/|(?:^|[\s=])\/\S|(?:^|\s)(?:harness (?:send|tell|keys|new|reply|device)|curl|sudo|ssh|npm|git)\s/i
const shell = /^\s*(?:[$%>]\s|\w+=|(?:cat|cd|echo|export|printenv|env|git|node|python3?|pytest|vitest|npm|npx|cargo|make|bash|zsh|powershell)(?:\s|$))/im

function passage(raw: string) {
  const value = shownOneLine(raw).replace(/\s+/g, ' ')
  if (!value || envelope.test(value) || sensitive.test(value) || technical.test(value) || shell.test(raw)
    || value === 'Your person stopped your browser.'
    || redactSecretsInText(value) !== value || maskSecrets(value).count) return ''
  // A slice may otherwise retain the entire source message.
  return Buffer.from(cutText(value, 512)).toString()
}

// Classify at start, before discarding the arguments. A log reader can print a valid test summary too.
const tests = /^(?:(?:npx|uv run|python3? -m|bunx|pnpm exec)\s+)?(?:vitest|jest|pytest|mocha|ctest|(?:npm|pnpm|yarn|bun|cargo|go|make|flutter)\s+(?:run\s+)?test|node\s+--test)\b/i

function checkOf(input: unknown) {
  const command = (input as { command?: unknown } | null)?.command
  if (typeof command !== 'string' || command.length > 4096) return ''
  const run = command.split('\n', 1)[0].split(/&&|\|\||;/).map(s => s.trim().replace(/^(?:\w+=\S+\s+)+/, ''))
    .find(s => tests.test(s.replace(/^(?:\S*[\\/])/, '')))
  return run ? 'tests:' + hash(run) : ''
}

/** A short-lived outbox in the standalone recaps process. No file, transcript lookup or idle timer.
 * The schema runs at the devices listener, keeping Zod off the edge host. */
export class ChiefReporter {
  private readonly workers = new Map<string, Worker>()
  private queue: ChiefSignal[] = []
  private sending?: ChiefSignal[]
  private timer?: NodeJS.Timeout
  private failures = 0
  private resumeAt = 0

  constructor(private readonly dataDir: string) {}

  clear() {
    for (const w of this.workers.values()) clearTimeout(w.timer)
    this.workers.clear()
    this.queue = []
    this.sending = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    this.failures = this.resumeAt = 0
  }

  private retire(session: string, quiet = false) {
    const w = this.workers.get(session)
    if (w) {
      clearTimeout(w.timer)
      this.workers.delete(session)
      const keep = quiet ? this.queue.findLastIndex(e => e.session === session && (e.kind === 'end' || e.kind === 'cancel')) : -1
      this.queue = this.queue.filter((e, i) => e.session !== session || e.kind === 'purge' || i <= keep)
    }
    return w
  }

  lifecycle(event: Lifecycle) {
    if (event.kind === 'events' && event.replay) return
    if (event.kind === 'rebound') { this.retire(event.from); return }
    if (event.kind === 'forgotten' || (event.kind === 'events' && event.quiet)) {
      // The quiet flag can arrive with the end. Keep only the binding for a later purge, even if
      // unbinding already removed the engine and agent from the core's description.
      const w = this.retire(event.session.sessionId, event.kind === 'events')
      if (w) this.workers.set(w.source.session, { source: w.source, text: '', request: '', gap: false,
        forgotten: event.kind === 'forgotten', calls: new Map() })
      return
    }
    if (event.kind === 'purged') {
      const w = this.retire(event.sessionId)
      if (w) this.emit(w, { kind: 'purge' })
      return
    }
    if (event.kind === 'asked' || event.kind === 'answered') {
      const w = this.workers.get(event.sessionId)
      if (!w || w.forgotten || !event.requestId || event.requestId.length > 512) return
      const kind = event.kind === 'asked' ? 'question' : 'answered'
      const id = hash('question', event.requestId)
      if (w.calls.get(id) === null || (kind === 'question' && w.calls.has(id))) return
      this.remember(w, id, kind === 'question' ? '' : null)
      this.emit(w, { kind }, id)
      return
    }
    if (!('session' in event)) return
    const { sessionId: session, agentId: agent, engine } = event.session
    let w = this.workers.get(session)
    if (!w || w.forgotten || w.source.agent !== agent || w.source.engine !== engine) {
      if (!engine || !key(engine, 32) || !key(agent, 128) || !key(session, 200)) return
      if (w) this.retire(session)
      if (this.workers.size === 512) this.retire(this.workers.keys().next().value!)
      w = { source: { agent, session, engine }, request: '', text: '', gap: false, calls: new Map() }
    } else if (event.kind === 'beat') return
    this.workers.delete(session)
    this.workers.set(session, w)
    if (event.kind === 'cancelled') this.finish(w, 'cancel')
    if (event.kind === 'events') {
      if (Date.now() < this.resumeAt) { w.gap = true; return }
      const first = Math.max(0, event.events.length - MAX_EVENTS)
      if (first) {
        w.gap = w.withheld = true
        w.text = w.request = ''
        w.calls.clear()
      }
      for (let i = first; i < event.events.length; ++i) this.observe(w, event.events[i])
    }
  }

  private remember(w: Worker, id: string, check: string | null) {
    if (w.calls.size === 128 && !w.calls.has(id)) {
      const oldest = w.calls.keys().next().value!
      if (w.calls.get(oldest) !== null) w.gap = true
      w.calls.delete(oldest)
    }
    w.calls.set(id, check)
  }

  private observe(w: Worker, e: LiveEvent) {
    switch (e.type) {
      case 'turn_started':
      case 'user_message': {
        if (!visible(e, 'user') || !visible(e.payload, 'user')) return
        const raw = e.type === 'turn_started' ? e.payload.userMessage : e.payload.content
        const text = passage(raw.slice(0, MAX_TEXT))
        if (!text) return
        const request = hash(text)
        if (w.request === request) return
        this.flush(w)
        if (e.type === 'turn_started') w.calls.clear()
        w.request = request
        if (raw.length > 512) w.gap = true
        this.emit(w, { kind: 'request', text })
        return
      }
      case 'text_delta': {
        if (w.withheld || !visible(e, 'assistant') || !visible(e.payload, 'assistant')) return
        const left = MAX_TEXT - w.text.length
        const { content } = e.payload
        w.text += content.length > left ? Buffer.from(content.slice(0, left)).toString() : content
        w.timer ??= setTimeout(() => this.flush(w, true), 750).unref()
        return
      }
      case 'tool_start':
      case 'tool_end': {
        const { parentToolUseId, id } = e.payload
        if (parentToolUseId || !id || id.length > 512) return
        const call = hash('tool', id)
        if (e.type === 'tool_start') {
          if (w.calls.has(call)) return
          this.flush(w)
          const check = e.payload.tool === 'Bash' ? checkOf(e.payload.input) : ''
          this.remember(w, call, check)
          this.emit(w, { kind: 'attempt', ...(check && { check }) }, call)
          return
        }
        const check = w.calls.get(call)
        if (check == null) return
        this.remember(w, call, null)
        const { outputTail, output, isError } = e.payload
        const counts = check && parseTestSummary(stripVTControlCharacters((outputTail ?? output).slice(-600)))
        const valid = counts && Number.isSafeInteger(counts.passed) && Number.isSafeInteger(counts.failed)
        if (counts && !valid) w.gap = true
        this.emit(w, { kind: 'result', ...(check && { check }), ...(valid && counts), ...(isError && { error: true }) }, call)
        return
      }
      case 'subagent_finished': {
        if (!e.payload.id || e.payload.id.length > 512) return
        const id = hash('child', e.payload.id)
        if (w.calls.has(id)) return
        this.remember(w, id, null)
        this.emit(w, { kind: 'result', error: e.payload.status === 'failed' }, id)
        return
      }
      case 'turn_ended':
        this.finish(w, e.payload.aborted && !e.payload.error ? 'cancel' : 'end', e.payload.error)
    }
  }

  private finish(w: Worker, kind: 'end' | 'cancel', error?: true) {
    this.flush(w)
    w.request = ''
    w.calls.clear()
    this.emit(w, { kind, ...(error && { error }) })
  }

  private flush(w: Worker, continues = false) {
    clearTimeout(w.timer)
    w.timer = undefined
    const text = passage(w.text)
    // A subsequent delta may be the value after a credential label in the preceding fragment.
    w.withheld = continues && !text && !!w.text.trim()
    if (w.text.length > 512) w.gap = true
    w.text = ''
    if (text) this.emit(w, { kind: 'progress', text })
  }

  private emit(w: Worker, event: Observation, reference?: string) {
    const at = Date.now()
    if (at < this.resumeAt) { w.gap = true; return }
    const { agent, session, engine } = w.source
    const id = reference ? event.kind + ':' + hash(agent, session, engine, reference) : randomUUID()
    if (this.queue.length === MAX_EVENTS) {
      // Retirements take priority over ordinary work, even when one worker fills the whole queue.
      const first = this.queue.findIndex(e => e.kind !== 'purge')
      const [dropped] = this.queue.splice(Math.max(0, first), 1)
      const lost = this.workers.get(dropped.session) ?? w
      lost.gap = true
    }
    this.queue.push({ ...w.source, id, at, text: '', ...event, ...(w.gap && { gap: true }) })
    w.gap = false
    this.schedule()
  }

  private schedule(delay = 0) {
    if (this.timer || this.sending || !this.queue.length) return
    this.timer = setTimeout(() => { this.timer = undefined; void this.send() }, delay).unref()
  }

  private async send() {
    if (!this.queue.length) return
    const events = this.sending = this.queue.slice(0, 16)
    const ok = await tellDevices(this.dataDir, { type: 'chiefSignal', events }, { timeoutMs: 1000 }).catch(() => false)
    if (this.sending !== events) return
    this.sending = undefined
    if (ok) {
      this.queue = this.queue.filter(e => !events.includes(e))
      this.failures = 0
    } else if (++this.failures === 3) {
      // A machine with no interested listener costs nothing until fresh work arrives after the cooldown.
      this.resumeAt = Date.now() + 30_000
      this.failures = 0
      this.queue = []
      for (const w of this.workers.values()) { w.gap = true; w.calls.clear() }
    }
    this.schedule(this.failures * this.failures * 250)
  }
}
