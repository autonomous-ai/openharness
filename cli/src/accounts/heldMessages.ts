/**
 * The messages that Claude Code's own queue still held as a switch ended its engine (#6398), read from the conversation's file:
 * the queue's records written from that engine's start until the next one's. The new engine puts its own notices through the same
 * queue 0.2 s after it starts, before the file says that it did, so its start is its process's.
 */
import { stat } from 'node:fs/promises'
import { uptime } from 'node:os'
import type { AgentView } from '../core/api.js'
import { justStartedAt, leftIn, MessageQueue } from '../engines/claude/messageQueue.js'
import type { Waiting } from '../engines/kit/waitingMessages.js'
import { startMarkerMs } from '../lib/processProof.js'
import { answered, leadsTo } from './answered.js'
import { linesFrom } from './files.js'
import type { Start } from './types.js'

/** How much of the file is read, from its end; and how many records of the seconds the next engine started in are held. */
export const READ_MAX = 64 * 1024 * 1024
const RECORDS_MAX = 10_000, HELD_MAX = 4 * 1024 * 1024
/** An engine's first records can be of the second its start is told by. The one before it was gone by then. */
export const SLACK_MS = 1_000

/** When the engine of that row started. NaN: it isn't known. */
export function startOf({ processIdentity: its }: AgentView): Start {
  let from = !its ? NaN : its.startTicks !== undefined ? Date.now() - uptime() * 1000 + its.startTicks * 10 : startMarkerMs(its.startMarker) ?? NaN
  // A container can count its uptime from its own start, and the ticks from its computer's.
  if (its?.startTicks !== undefined && from > Date.now() + SLACK_MS) from = NaN
  const isExact = its?.startTicks !== undefined || its?.startMarker.startsWith('w:')
  return { from, to: isExact ? from : from + 1_000 }
}

/** Those records of the file at [path], from the start [from] of the engine that ended to the start of the [next]; null: none
 *  followed it. What can't be told whole is lost, and nothing of it is sent. With a start not known, that is so only where
 *  something waits. [follows]: the engine before this one was ended by the same switch, and has been read up to this one's start. */
export async function heldMessages(path: string, { from, to }: Start, next: Start | null, follows = false): Promise<Waiting> {
  const place = await leadsTo(path)
  if (place === null) return { lost: true }
  const { size } = await answered(place, () => stat(place))
  const begin = Math.max(0, size - READ_MAX), since = Number.isNaN(from) ? -Infinity : follows ? from : from - SLACK_MS
  const isKnown = since !== -Infinity && !(next && Number.isNaN(next.to))
  const { from: soonest, to: latest } = !next ? { from: Infinity, to: Infinity } : Number.isNaN(next.to) ? { from: -Infinity, to: Infinity } : next
  /** [either]: those of the time the next one started in, which can be of both. */
  const queue = new MessageQueue(), either: string[] = []
  /** Those of the time this one started in, which can be of the one before it. */
  let first: string[] | null = follows ? [] : null
  const begins = (): void => {
    for (const line of first?.slice(justStartedAt(first)) ?? []) queue.add(line)
    first = null
  }
  // A Mac's second: one that began in it can read as the next one's notice leaving, and would be sent twice.
  const second = latest - soonest === 1_000 ? new Date(soonest).toISOString().slice(0, 19) : null, begun = new Set<string>()
  /** Those that left the queue later: one that came in that second was the next one's, which had only just started. */
  const later = new Set<string>()
  // [isIts]: a line of the time of that engine was read.
  let cut = begin > 0, tooLong = false, isIts = false, held = 0, isReached = false
  for await (const line of linesFrom(place, begin)) {
    if (line === null) { tooLong = true; continue }
    const isQueues = line.includes('queue-operation'), isOfSecond = second !== null && line.includes(second)
    isReached ||= isOfSecond
    const left = isReached ? leftIn(line) : null
    if (left !== null) (isOfSecond ? begun : later).add(left)
    if (!isQueues && !cut && (isIts || !tooLong)) continue
    const { type, at } = read(line)
    if (cut) {
      if (Number.isNaN(at)) continue
      // The part of the file that is read has to go back to before that engine.
      if (at >= since && since !== -Infinity) return { lost: true }
      cut = false
    }
    if (at >= since) isIts = true
    // One too long, and older than a line of before that engine.
    else if (at < since && !isIts) tooLong = false
    if (!isQueues || type !== undefined && type !== 'queue-operation') continue
    // One whose time can't be read is kept: its reader refuses what it can't follow.
    if (at < since || at >= latest) continue
    // One from before those seconds is the old one's, wherever it stands.
    if (first && at < to) {
      held += line.length
      if (held > HELD_MAX || first.length >= RECORDS_MAX) return { lost: true }
      first.push(line)
      continue
    }
    begins()
    if (at >= soonest) {
      held += line.length
      if (held > HELD_MAX || either.length >= RECORDS_MAX) return { lost: true }
      either.push(line)
    } else queue.add(line)
  }
  begins()
  // The next one's are the last, from where they can be its first: nobody's message reaches one so soon.
  for (const line of either.slice(0, justStartedAt(either))) queue.add(line)
  for (const line of either) {
    const came = leftIn(line, true)
    if (came !== null && later.has(came)) begun.add(came)
  }
  const waiting = queue.waiting(begun)
  // A line too long to read can be one of the queue's.
  return !waiting.messages?.length || isKnown && !tooLong ? waiting : { lost: true, ...(waiting.command ? { command: true } : {}) }
}

function read(line: string): { type?: unknown; at: number } {
  try {
    const { type, timestamp } = JSON.parse(line) as { type?: unknown; timestamp?: unknown }
    return { type, at: Date.parse(timestamp as string) }
  } catch { return { at: NaN } }
}
