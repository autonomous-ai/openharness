import { randomUUID } from 'node:crypto'
import type { LiveEvent } from '../normalize.js'
import { maskSecrets } from '../secretMask.js'
import { maskCut } from '../secretMaskCut.js'
import type { AutonomousDeviceFrame } from './service.js'

/**
 * Opt-in, expiring live view of one agent for one paired device: tool calls, answer text as it is
 * written, and the turn's final answer. Nothing streams without a subscription, and the daemon — not
 * the device — owns the clock: at `expiresAt` the subscription ends and no further frame is sent.
 *
 * Stream frames are deliberately NOT in the service's replay log. A burst of text would evict the
 * receipts and focus changes that log exists for, and a subscription is bound to the live link: a
 * device that reconnects subscribes again.
 *
 * The answer text goes out masked, and never a part of it that later text could still turn into a key: at
 * each flush the turn's text so far is masked whole and sent up to its last white space, and never from a
 * `-----BEGIN` on its unfinished last line (a private key's mask starts at those words once the line is
 * whole). So the last unfinished word, or the part a later match may still change, waits until white space
 * follows it or the turn ends, a BEGIN line until its newline, and nothing longer than the turn. A tool's start ends
 * the block of text before it: a break follows that block, so all of it goes out before the tool card.
 */
export type StreamKind = 'tool' | 'text' | 'final'
export type StreamEndReason = 'expired' | 'unsubscribed' | 'replaced'
export const STREAM_KINDS: readonly StreamKind[] = ['tool', 'text', 'final']
export const STREAM_TTL_MAX_SEC = 300
export const STREAM_TTL_DEFAULT_SEC = 60
/** Per device. Re-subscribing to the same agent replaces, so this bounds distinct agents watched at once. */
export const STREAM_MAX_PER_DEVICE = 2
/** Text is coalesced to at most one frame per window, or sooner once this many bytes are waiting. */
const TEXT_FLUSH_MS = 250
const TEXT_FLUSH_BYTES = 4096
/** Bounds the per-agent turn text kept for `stream.final`, and the final frame itself. */
const FINAL_MAX_BYTES = 16384
const TOOL_INPUT_MAX_BYTES = 1024
/** The live text is masked whole at each flush; past this its window slides, to bound that work and what is kept. */
const WINDOW_MAX_BYTES = 16384
/** The window starts at a white space at least this far behind what was sent: a key still to send is masked with the words before it. */
const WINDOW_BEHIND_BYTES = 1024
/**
 * A window that cannot slide (no white space far enough back, a private key across its new start) stops taking text
 * here: the rest of that turn streams no text, and its final still comes.
 */
const WINDOW_CAP_BYTES = 2 * WINDOW_MAX_BYTES
/**
 * A delta goes into the window this many UTF-16 units at a time (a unit is at most 3 bytes): one block longer than the
 * window's cap is flushed as it goes in, so the window can slide instead of stopping.
 */
const PIECE_UNITS = TEXT_FLUSH_BYTES / 4
/**
 * Written after a block of text a tool's start ended: a key ending that block never runs on into the next block's first
 * word, where no shape would match it any more.
 */
const BLOCK_BREAK = '\n\n'
const MASK = '[secret]'

export interface AgentStreamsOptions {
  machineId: string
  serverInstanceId: string
  send: (deviceId: string, frame: AutonomousDeviceFrame) => void
  now?: () => number
}
export class StreamRequestError extends Error { constructor(readonly code: string, message: string) { super(message) } }

interface Subscription {
  id: string; deviceId: string; agentId: string; include: ReadonlySet<StreamKind>
  expiresAt: number; seq: number; expiry: ReturnType<typeof setTimeout>
  /** Of the live text's masked window: what this subscription sent (or took as sent when it joined), and the raw length that covers. */
  sent: string; upTo: number
  /** Joined mid-word: it sends from the next white space after what it took as sent. */
  skip: boolean
  queued: number; flush: ReturnType<typeof setTimeout> | undefined
}

/**
 * The open turn's answer text for the live stream, from the white space its window last slid to. [open]: text was
 * written since the last tool's start. [unseen]: the turn's start was not seen (the service started mid-turn), so its
 * first word may be the end of a key.
 */
interface LiveText { raw: string; bytes: number; masked: string | undefined; slideAt: number; cut: boolean; open: boolean; unseen: boolean }

/** The index of the last white space in [text], or -1. */
const lastSpace = (text: string): number => text.search(/\s\S*$/)

/**
 * The part of a masked text that text written after it cannot change: up to its last white space, and before a
 * `-----BEGIN` on its unfinished last line, where a private key's mask would start once that line is whole.
 */
function settled(masked: string): string {
  const begin = masked.indexOf('-----BEGIN', masked.lastIndexOf('\n') + 1)
  const head = begin < 0 ? masked : masked.slice(0, begin)
  return head.slice(0, lastSpace(head) + 1)
}

const whole = (masked: string): string => masked

/** [text] in pieces of at most PIECE_UNITS, never between the two halves of a surrogate pair. */
function pieces(text: string): string[] {
  if (text.length <= PIECE_UNITS) return [text]
  const out: string[] = []
  for (let at = 0; at < text.length;) {
    let end = Math.min(text.length, at + PIECE_UNITS)
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--
    out.push(text.slice(at, end))
    at = end
  }
  return out
}

/** Cut to at most `max` UTF-8 bytes without splitting a code point. */
function clip(text: string, max: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text) <= max) return { text, truncated: false }
  let out = Buffer.from(text).subarray(0, max).toString('utf8')
  if (out.endsWith('�')) out = out.slice(0, -1)
  return { text: out, truncated: true }
}
/** Every string in [value], nested ones too, masked: the input's cut must not leave part of a key. */
function maskStrings(value: unknown): unknown {
  if (typeof value === 'string') return maskSecrets(value).text
  if (Array.isArray(value)) return value.map(maskStrings)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskStrings(v)]))
  return value
}
function toolInput(input: unknown): string {
  if (input === undefined) return ''
  try {
    const masked = maskStrings(input)
    return clip(typeof masked === 'string' ? masked : JSON.stringify(masked) ?? '', TOOL_INPUT_MAX_BYTES).text
  } catch { return '' }
}

export class AgentStreams {
  private readonly subs = new Map<string, Subscription>()
  /** The open turn's answer text per agent, kept whether or not anyone watches, so a mid-turn subscriber still gets the whole final. */
  private readonly turnText = new Map<string, string>()
  /** The open turn's text for the live stream per agent, never per subscription: one window, masked once per change. */
  private readonly live = new Map<string, LiveText>()
  private readonly now: () => number
  constructor(private readonly options: AgentStreamsOptions) { this.now = options.now ?? Date.now }

  subscribe(deviceId: string, agentId: string, ttlSec: number, include: ReadonlySet<StreamKind>): { subscriptionId: string; expiresAt: number; ttlMs: number } {
    const existing = [...this.subs.values()].find(s => s.deviceId === deviceId && s.agentId === agentId)
    // The old subscription's frames all carry its own id, so the device can tell the two apart.
    if (existing) this.end(existing, 'replaced')
    else if ([...this.subs.values()].filter(s => s.deviceId === deviceId).length >= STREAM_MAX_PER_DEVICE) {
      throw new StreamRequestError('SUBSCRIPTION_LIMIT', `At most ${STREAM_MAX_PER_DEVICE} agents can be watched at once`)
    }
    const ttlMs = ttlSec * 1000
    const sub: Subscription = { id: randomUUID(), deviceId, agentId, include, expiresAt: this.now() + ttlMs, seq: 0,
      expiry: setTimeout(() => this.end(sub, 'expired'), ttlMs), sent: '', upTo: 0, skip: false, queued: 0, flush: undefined }
    sub.expiry.unref?.()
    // Mid-turn it starts from the text so far, masked and never sent, and sends from the next white space after it:
    // that text may end in part of a key.
    const live = this.live.get(agentId)
    if (live) {
      const masked = this.masked(live)
      this.mark(sub, live, settled(masked))
      sub.skip = sub.sent.length < masked.length
    }
    this.subs.set(sub.id, sub)
    return { subscriptionId: sub.id, expiresAt: sub.expiresAt, ttlMs }
  }

  /** False when the id is unknown, already ended, or belongs to another device — indistinguishable on purpose. */
  unsubscribe(deviceId: string, subscriptionId: string): boolean {
    const sub = this.subs.get(subscriptionId)
    if (!sub || sub.deviceId !== deviceId) return false
    this.end(sub, 'unsubscribed')
    return true
  }

  /** The device can no longer be reached (unpaired, or its last link closed): end silently. */
  dropDevice(deviceId: string): void {
    for (const sub of [...this.subs.values()]) if (sub.deviceId === deviceId) this.end(sub)
  }

  /** Live events for one agent, in order. Replayed history must not be passed here. */
  ingest(agentId: string, events: readonly LiveEvent[]): void {
    for (const e of events) {
      if (e.type === 'turn_started') {
        this.turnText.set(agentId, '')
        this.startLive(agentId, false)
      } else if (e.type === 'text_delta') {
        this.write(agentId, e.payload.content)
      } else if (e.type === 'tool_start') {
        const live = this.live.get(agentId)
        if (live?.open) {
          this.write(agentId, BLOCK_BREAK)
          live.open = false
        }
        for (const sub of this.watching(agentId, 'tool')) {
          this.flushText(sub)
          this.send(sub, 'stream.tool', { phase: 'start', toolUseId: e.payload.id, tool: e.payload.tool, input: toolInput(e.payload.input) })
        }
      } else if (e.type === 'tool_end') {
        for (const sub of this.watching(agentId, 'tool')) {
          this.flushText(sub)
          this.send(sub, 'stream.tool', { phase: 'end', toolUseId: e.payload.id, tool: e.payload.tool, isError: e.payload.isError,
            ...(e.payload.durationSeconds !== undefined ? { durationSeconds: e.payload.durationSeconds } : {}) })
        }
      } else if (e.type === 'turn_ended') {
        const kept = this.turnText.get(agentId) ?? ''
        this.turnText.delete(agentId)
        // Past the cap the kept head may end in part of a key no shape matches any more: its last run is dropped. So is
        // the first run of a turn whose start was not seen.
        const cut = Buffer.byteLength(kept) > FINAL_MAX_BYTES
        const unseen = this.live.get(agentId)?.unseen ?? false
        const final = clip(maskCut(kept.trim(), { head: unseen, tail: cut }).text, FINAL_MAX_BYTES)
        // The end sends the rest, masked whole. An aborted turn was cut, maybe mid-key: only what a flush would send goes.
        for (const sub of this.watching(agentId)) this.flushText(sub, e.payload.aborted ? settled : whole)
        this.live.delete(agentId)
        for (const sub of this.watching(agentId, 'final')) {
          this.send(sub, 'stream.final', e.payload.aborted ? { aborted: true } : { text: final.text, ...(cut || final.truncated ? { truncated: true } : {}) })
        }
      }
    }
  }

  count(): number { return this.subs.size }
  /** The agents subscribed to, each once. */
  agents(): string[] { return [...new Set([...this.subs.values()].map(s => s.agentId))] }

  private watching(agentId: string, kind?: StreamKind): Subscription[] {
    const at = this.now()
    return [...this.subs.values()].filter(s => s.agentId === agentId && s.expiresAt > at && (!kind || s.include.has(kind)))
  }
  private queueText(sub: Subscription, content: string): void {
    sub.queued += Buffer.byteLength(content)
    if (sub.queued >= TEXT_FLUSH_BYTES) { this.flushText(sub); return }
    if (!sub.flush) { sub.flush = setTimeout(() => this.flushText(sub), TEXT_FLUSH_MS); sub.flush.unref?.() }
  }
  /** Sends what extends what [sub] sent: the part of the masked text [upTo] takes, by default its settled part. */
  private flushText(sub: Subscription, upTo: (masked: string) => string = settled): void {
    if (sub.flush) { clearTimeout(sub.flush); sub.flush = undefined }
    sub.queued = 0
    const live = this.live.get(sub.agentId)
    if (!live || !sub.include.has('text')) return
    const masked = this.masked(live)
    // A window that stopped taking text was cut, maybe mid-key: even at the turn's end only its settled part goes.
    const ready = live.cut ? settled(masked) : upTo(masked)
    // What was sent stays a prefix of what the device shows: a text that no longer extends it sends nothing.
    if (ready.length <= sub.sent.length || !ready.startsWith(sub.sent)) return
    let from = sub.sent.length
    if (sub.skip) {
      const space = ready.slice(from).search(/\s/)
      if (space < 0) return
      from += space
      sub.skip = false
    }
    this.mark(sub, live, ready)
    this.send(sub, 'stream.text', { text: ready.slice(from) })
  }
  /**
   * A new window for [agentId]'s turn: every subscription starts it with nothing sent. Started by text, the turn's
   * start went unseen, and it may have begun inside a key, inside a private key's lines too, which no shape matches
   * before their END line: it takes no text, so that turn streams none, and its final drops what came before.
   */
  private startLive(agentId: string, unseen: boolean): LiveText {
    const live: LiveText = { raw: '', bytes: 0, masked: '', slideAt: WINDOW_MAX_BYTES, cut: unseen, open: false, unseen }
    this.live.set(agentId, live)
    for (const sub of this.watching(agentId, 'text')) Object.assign(sub, { sent: '', upTo: 0, skip: false })
    return live
  }
  /** Text of the open turn, kept for its final and put into the live window a piece at a time. */
  private write(agentId: string, content: string): void {
    const kept = (this.turnText.get(agentId) ?? '') + content
    // Past the cap the final is already truncated; keep the head, stop growing.
    this.turnText.set(agentId, Buffer.byteLength(kept) > FINAL_MAX_BYTES + 4 ? clip(kept, FINAL_MAX_BYTES + 4).text : kept)
    for (const piece of pieces(content)) {
      this.append(agentId, piece)
      for (const sub of this.watching(agentId, 'text')) this.queueText(sub, piece)
    }
  }
  private append(agentId: string, content: string): void {
    const live = this.live.get(agentId) ?? this.startLive(agentId, true)
    live.open = true
    const bytes = Buffer.byteLength(content)
    if (live.cut || live.bytes + bytes > WINDOW_CAP_BYTES) { live.cut = true; return }
    live.raw += content
    live.bytes += bytes
    live.masked = undefined
    // A window that could not slide tries again 1 KB later, not at each delta: each try masks it again.
    if (live.bytes > live.slideAt) live.slideAt = this.slide(agentId, live) ? WINDOW_MAX_BYTES : live.bytes + WINDOW_BEHIND_BYTES
  }
  /**
   * Starts the window at the last white space at least WINDOW_BEHIND_BYTES behind what every subscription sent (its
   * end, when none watches), when the text before it and the text after it mask as the whole does: then no key, nor a
   * private key's lines, runs across the new start.
   */
  private slide(agentId: string, live: LiveText): boolean {
    const subs = this.watching(agentId, 'text')
    // In characters: at least as many bytes.
    const behind = (subs.length ? Math.min(...subs.map(s => s.upTo)) : live.raw.length) - WINDOW_BEHIND_BYTES
    const start = behind > 0 ? lastSpace(live.raw.slice(0, behind + 1)) : -1
    if (start <= 0) return false
    const head = maskSecrets(live.raw.slice(0, start)).text
    const rest = maskSecrets(live.raw.slice(start)).text
    if (head + rest !== this.masked(live) || !subs.every(s => s.sent.startsWith(head))) return false
    live.raw = live.raw.slice(start)
    live.bytes = Buffer.byteLength(live.raw)
    live.masked = rest
    for (const sub of subs) { sub.sent = sub.sent.slice(head.length); sub.upTo -= start }
    return true
  }
  private masked(live: LiveText): string { return live.masked ??= maskSecrets(live.raw).text }
  /** [sub] has sent [sent] of the window's masked text, or takes it as sent. */
  private mark(sub: Subscription, live: LiveText, sent: string): void {
    sub.sent = sent
    // The raw text after it is the held part itself, unless a key in that part was masked: then it stays where it was.
    const held = this.masked(live).slice(sent.length)
    if (!held.includes(MASK) && live.raw.endsWith(held)) sub.upTo = live.raw.length - held.length
  }
  /** Idempotent. With a reason the device is told; without one it is unreachable anyway. */
  private end(sub: Subscription, reason?: StreamEndReason): void {
    if (!this.subs.has(sub.id)) return
    clearTimeout(sub.expiry)
    // Text written before the deadline was inside the window: deliver what is settled of it (a held part may be part
    // of a key), then close.
    if (reason) this.flushText(sub)
    else if (sub.flush) clearTimeout(sub.flush)
    if (reason) this.send(sub, 'stream.end', { reason })
    this.subs.delete(sub.id)
  }
  private send(sub: Subscription, kind: string, payload: Record<string, unknown>): void {
    if (!this.subs.has(sub.id)) return
    this.options.send(sub.deviceId, { type: 'event', serverInstanceId: this.options.serverInstanceId, machineId: this.options.machineId,
      agentId: sub.agentId, subscriptionId: sub.id, seq: ++sub.seq, kind, payload })
  }
}
