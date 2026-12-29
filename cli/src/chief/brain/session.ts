/**
 * One of Chief's two minds: a long-lived headless Claude Code on Chief's own model, with Chief's own system prompt and
 * its own tools alone. It reads none of the person's Claude Code: not its settings, sign-in, plugins or history.
 */
import type { Log, ModelAccess } from '../types.js'
import type { ToolAccess } from './tools.js'

export interface SessionOptions {
  /** Whose it is: its own files and its log lines go by it. */
  name: 'think' | 'talk'
  /** Its whole system prompt: Claude Code's own is not sent. */
  system: string
  /** From `ToolServer.access(name)`: the only tools it has. */
  tools: ToolAccess
  model: ModelAccess
  /** Chief's own for this account; its files go in `claude/`. */
  folder: string
  log: Log
  /** A new session has taken the place of one that was full or died: the next `ask` is the first thing it hears. */
  onFresh?: () => void
}

export interface AskOptions {
  timeoutMs?: number
  /** Aborted, the turn is stopped and `ask` rejects at once. */
  signal?: AbortSignal
  /** What it has written so far, each time it writes more. */
  onText?: (soFar: string) => void
}

export interface Reply {
  text: string
  /** What the conversation now holds. */
  tokens: number
}

/** Why there is no reply. `model`: it answered with an error; `crashed`: it died more often than it is started again. */
export type SessionFailure = 'cancelled' | 'timeout' | 'model' | 'crashed' | 'closed'

export class SessionFailed extends Error {
  constructor(readonly kind: SessionFailure) { super(`the session gave no reply: ${kind}`) }
}

export interface Session {
  /** One turn at a time, in the order asked. Rejects with SessionFailed. */
  ask(text: string, options?: AskOptions): Promise<Reply>
  close(): Promise<void>
}

export function openSession(_options: SessionOptions): Session {
  throw new Error('not built yet')
}
