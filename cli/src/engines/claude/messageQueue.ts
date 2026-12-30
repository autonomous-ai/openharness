/**
 * What still waits in Claude Code's own queue, by its records in the conversation's file (#6398): `enqueue` puts a
 * message last, `dequeue` takes the first, `remove` and `popAll` take one out by its words.
 */
import { BYTES_MAX, toldOf, WAITING_MAX, type Waiting } from '../kit/waitingMessages.js'

interface Op { type?: unknown; operation?: unknown; content?: unknown }
/** What may wait at once, the engine's notices too, to be followed at all. */
const WAITING_BYTES_MAX = 4 * 1024 * 1024
/** The engine's own notice, with the name it may put before a mark. */
const NOTICE = /^\s*(?:\[[^\]\n]{1,200}\]\s*)?<task-notification>/
/** A shortened paste, whole between its tags. */
const LABEL = /<pasted_content id="([a-f0-9]+)">\n([\s\S]*?)\n<\/pasted_content id="\1">/g

/** Where in [lines] those of an engine that just started can begin, at the earliest: to the end they are its own notices alone,
 *  in a queue of its own. */
export function justStartedAt(lines: readonly string[]): number {
  let at = lines.length
  // The notices that left by then, whose coming is further back.
  for (let i = lines.length - 1, left = 0; i >= 0; i--) {
    let op: Op
    try { op = JSON.parse(lines[i]!) as Op } catch { break }
    if (op.operation === 'enqueue') {
      if (typeof op.content !== 'string' || !NOTICE.test(op.content)) break
      left = Math.max(0, left - 1)
    } else left++
    if (!left) at = i
  }
  return at
}

/** The message that the record [line] says left the queue, as one that began or was taken into a turn does too, or with
 *  [comes] that came in; null: none. */
export function leftIn(line: string, comes = false): string | null {
  try {
    const { operation, content, message, attachment } = JSON.parse(line) as Op & { message?: { content?: unknown }; attachment?: { prompt?: unknown } }
    const said = comes !== (operation === 'enqueue') ? null : content ?? message?.content ?? attachment?.prompt
    const words = Array.isArray(said) ? said.map((part: { text?: unknown } | null) => part?.text ?? '').join('') : said
    // A longer one, with the tag around it, is never sent again.
    return typeof words === 'string' && words.length < BYTES_MAX + 100 ? words.replace(LABEL, '$2').trim() : null
  } catch { return null }
}

/** The queue as its records come, one after another: what left it is held no longer. */
export class MessageQueue {
  private readonly queue: (string | null)[] = []
  private bytes = 0
  private isLost = false

  add(line: string): void {
    if (this.isLost || !line.includes('queue-operation')) return
    let op: Op
    try { op = JSON.parse(line) as Op } catch { this.isLost = true; return }
    if (op?.type !== 'queue-operation') return
    const { queue } = this, words = typeof op.content === 'string' ? op.content : null
    if (op.operation === 'enqueue') {
      queue.push(words)
      this.bytes += words?.length ?? 0
      this.isLost = queue.length > WAITING_MAX || this.bytes > WAITING_BYTES_MAX
      return
    }
    const at = op.operation === 'dequeue' ? 0 : (op.operation === 'remove' || op.operation === 'popAll') && words !== null ? queue.indexOf(words) : -1
    if (at < 0 || at >= queue.length) { this.isLost = true; return }
    this.bytes -= queue.splice(at, 1)[0]?.length ?? 0
  }

  /** Of [begun], none is sent again: they left the queue, whatever its records say. */
  waiting(begun: ReadonlySet<string> = new Set()): Waiting {
    if (this.isLost) return { lost: true }
    return toldOf(this.queue.filter((words) => words === null || !NOTICE.test(words)), begun, (words) => words.replace(LABEL, '$2'))
  }
}
