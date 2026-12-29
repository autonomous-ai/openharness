/**
 * The only way either session reads, writes or sends: an MCP server on 127.0.0.1, with a token for each session that
 * opens that session's own tools and no other. What code decides and never the model is decided here and in
 * decisions.ts.
 */
import type { Devices, Log, Reader } from '../types.js'
import type { Decisions } from './decisions.js'
import type { Notes } from './notes.js'

export interface ToolAccess { url: string; token: string }

/** What the person said, while Chief answers it. Nothing is sent outside one, nor on words that are not in it. */
export interface Turn {
  /** Their words. */
  heard: string
  /** Aborted by a cut-in: nothing more is sent. */
  signal: AbortSignal
  /** What the deliveries of this turn answered, in order. */
  sent: Array<{ agent: string; ok: boolean; held?: boolean; reason?: string }>
}

export interface ToolServer {
  access(session: 'think' | 'talk'): ToolAccess
  close(): Promise<void>
}

export async function openTools(_options: {
  reader: Reader
  decisions: Decisions
  notes: Notes
  /** Left out by the replay, which only thinks: Talk's tools then answer that nobody is talking. */
  talk?: { devices: Devices; turn: () => Turn | undefined }
  log: Log
  now?: () => number
}): Promise<ToolServer> {
  throw new Error('not built yet')
}
