/**
 * A phone's message that names files it kept here (#6162). Only the owner's own phone may name them: its message reaches
 * the core with its words and file paths as text and its pictures as checked paths, which only the gateway sends (the core
 * takes `pictures` from no window and checks their shape, core/input.ts `checkedPictures`). The files stay held, safe from
 * the store's sweep, until the core's first final `message_outcome` for that message. A message whose files are gone is
 * answered here, refused, and the core never hears of it: one answer per message, and nothing held for it after.
 */
import { isLocalOnlyCommandLine } from '../engines/claude/normalize.js'
import type { ProductUsageMetric } from '../lib/productUsageContract.js'
import type { KeptMessage, PasteDrops } from './pasteDropFiles.js'

/** The systems where the owner's phone is told it may keep files, each once proved with the real engines: Linux, but
 *  not WSL (gateway.ts `keepsHere`); a Mac next. Windows and WSL put a picture in at the pick, as before. */
export const KEEPS_ON: readonly NodeJS.Platform[] = ['linux']
/** The picture kinds a kept upload may be (pasteDropFiles.ts, by its first bytes). */
export const KEPT_KINDS: readonly string[] = ['png', 'jpeg']

/** Held messages at once: an account's phones, each with a few messages on their way, with room. */
const HOLDS_MAX = 64
/** A hold whose outcome never came ends with the store's day: a held file is never swept, and nothing would free it. */
const HOLD_MS = 24 * 60 * 60 * 1000
/** As the core's `message_outcome` ids (core/input.ts `MESSAGE_ID`): with any other, no outcome would end its hold. */
const MESSAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
/** The core's words for a message it could not deliver (core/input.ts `NOT_DELIVERED`), which the core does not share. */
const NOT_DELIVERED = 'The message could not be delivered to the agent.'
/** Measured on both engines: `/goal` and a command Claude Code runs itself (a Codex built-in such as `/model` too) take a
 *  picture's path as words, or drop it. Any other command or skill takes it as a prompt does. */
const COMMANDS = "Commands can't take a picture. Send it on its own."
const GOAL = /^\/goal(?:\s|$)/i
/** The outcome states that end a message; `waiting` ends nothing. */
const ENDS = ['sent', 'refused', 'cancelled', 'unknown', 'in_prompt'] as const
const COUNTED_ENGINES = ['claude', 'codex'] as const

type Payload = Record<string, unknown>
type CountedEngine = typeof COUNTED_ENGINES[number]

interface Hold {
  /** The key of the session that sent it: its copy after a broken line comes on a new connection under the same key. */
  sender: string
  agentId: unknown
  kept: KeptMessage
  engine?: CountedEngine
  timer: NodeJS.Timeout
}

export class KeptMessages {
  /** Where kept files are; none (a gateway in the core's process, a test) takes a message as it came. */
  store: PasteDrops | null = null
  private readonly holds = new Map<string, Hold>()

  constructor(private readonly count: (metric: ProductUsageMetric) => void) {}

  /** A client's `message`: what goes on to the core, or the one answer its sender gets instead. [owner]: the owner's phone.
   *  [sender]: its session's key. */
  message(payload: Payload, owner: boolean, sender: string): { forward: Payload } | { answer: Payload } {
    // Pictures are paths this process checked: a client's own never pass.
    const { pictures: _pictures, ...forward } = payload
    const { messageId, content } = forward
    const held = typeof messageId === 'string' ? this.holds.get(messageId) : undefined
    if (held) {
      // The same message again (the phone's line broke after Send): it goes on as the first did, under the first's hold.
      if (held.sender === sender && held.agentId === forward.agentId) return { forward: withKept(forward, held.kept) }
      // Anyone else's under that id would end the hold with its own outcome: it never reaches the core.
      return { answer: { messageId, state: 'refused', message: NOT_DELIVERED } }
    }
    if (!owner || !this.store || typeof messageId !== 'string' || !MESSAGE_ID.test(messageId) || typeof content !== 'string') return { forward }
    const kept = this.store.takeKept(content)
    if (kept === null) return { forward }
    if (kept === 'gone') {
      this.count('paste_drops_message_gone')
      return { answer: { messageId, state: 'refused', message: NOT_DELIVERED } }
    }
    if (kept.pictures.length && (GOAL.test(kept.words.trim()) || isLocalOnlyCommandLine(kept.words))) {
      kept.ended()
      return { answer: { messageId, state: 'refused', message: COMMANDS } }
    }
    if (this.holds.size >= HOLDS_MAX) this.end(this.holds.keys().next().value!)
    const timer = setTimeout(() => this.end(messageId), HOLD_MS)
    timer.unref()
    this.holds.set(messageId, { sender, agentId: forward.agentId, kept, engine: COUNTED_ENGINES.find((engine) => engine === forward.engine), timer })
    return { forward: withKept(forward, kept) }
  }

  /** The core's `message_outcome`, by its agent and payload: its first final state ends the message's hold, and is counted. */
  outcome(agentId: unknown, payload: Payload): void {
    const { messageId, state } = payload
    const end = ENDS.find((name) => name === state)
    const hold = typeof messageId === 'string' && end ? this.holds.get(messageId) : undefined
    if (!hold || !end || hold.agentId !== agentId) return
    this.end(messageId as string)
    if (hold.engine) this.count(`message_pictures_${hold.engine}_${end}`)
  }

  /** The gateway stopping: no outcome will reach this one. */
  stop(): void {
    for (const messageId of [...this.holds.keys()]) this.end(messageId)
  }

  private end(messageId: string): void {
    const hold = this.holds.get(messageId)
    if (!hold) return
    this.holds.delete(messageId)
    clearTimeout(hold.timer)
    hold.kept.ended()
  }
}

const withKept = (payload: Payload, kept: KeptMessage): Payload =>
  ({ ...payload, content: kept.words, ...(kept.pictures.length ? { pictures: [...kept.pictures] } : {}) })
