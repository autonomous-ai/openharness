/**
 * The messages that Codex still held in its memory as a switch ended it (#6398): what its history file has of that conversation
 * from its start until the next engine's, less what the conversation took by then (engines/codex/messageQueue.ts). The words go
 * from there to the next engine, and nowhere else.
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { MessageQueue, typedIn, type Typed } from '../engines/codex/messageQueue.js'
import type { Waiting } from '../engines/kit/waitingMessages.js'
import { answered, leadsTo } from './answered.js'
import { linesFrom } from './files.js'
import { READ_MAX, SLACK_MS } from './heldMessages.js'
import type { Start } from './types.js'

/** Of the conversation [id] in the file at [path], by the engine that ran in [home] from [start] to the start of the [next];
 *  null: none followed it. With a start not known, one that waits is lost. [follows]: the engine before this one was ended by the
 *  same switch, and has been read up to this one's start. [nextRuns]: the next one still does. */
export async function heldByCodex(home: string, { id, path }: { id: string; path: string }, start: Start, next: Start | null, follows = false,
  { nextRuns = false }: { nextRuns?: boolean } = {}): Promise<Waiting> {
  const isKnown = !Number.isNaN(start.from) && !(next && Number.isNaN(next.from))
  // The second the next one starts in is read as this one's, less what the next one took of it.
  const first = isKnown ? Math.floor(start.from / 1000) + (follows ? 1 : 0) : -Infinity, last = isKnown && next ? Math.floor(next.from / 1000) : Infinity
  const typed: Typed[] = [], after: Typed[] = [], history = await partOf(join(home, 'history.jsonl'))
  if (history) for await (const line of linesFrom(history.place, history.begin)) {
    const its = line === null ? null : typedIn(line, id)
    if (its && its.second >= first) (its.second <= last ? typed : after).push(its)
  }
  if (!typed.length) return { messages: [] }
  const queue = new MessageQueue(typed), conversation = await partOf(path)
  if (!conversation) queue.unreadUntil(Infinity)
  else {
    const { place, begin } = conversation, since = !isKnown ? -Infinity : follows ? start.to : start.from - SLACK_MS
    let cut = begin > 0, hasBegun = false
    for await (const line of linesFrom(place, begin)) {
      // One too long is a picture, or what a tool said.
      if (line === null || !cut && !line.includes('event_msg')) continue
      const at = timeOf(line)
      if (Number.isNaN(at)) continue
      if (cut) queue.unreadUntil(at)
      cut = false
      hasBegun ||= at >= last * 1000 && line.includes('task_started')
      if (at >= (last + 1) * 1000) queue.addNext(line, last, after)
      else if (at >= since) queue.add(line)
    }
    if (nextRuns && hasBegun) queue.doubtNext(last)
  }
  const waiting = queue.waiting()
  return isKnown || !waiting.messages?.length ? waiting : { lost: true, ...(waiting.command ? { command: true } : {}) }
}

/** The file at [path], and where what is read of it begins; null: there is none. */
async function partOf(path: string): Promise<{ place: string; begin: number } | null> {
  const place = await leadsTo(path)
  if (place === null) return null
  try { return { place, begin: Math.max(0, (await answered(place, () => stat(place))).size - READ_MAX) } } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function timeOf(line: string): number {
  try { return Date.parse((JSON.parse(line) as { timestamp?: string } | null)?.timestamp as string) } catch { return NaN }
}
