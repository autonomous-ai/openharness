/** Chief in conversation: what the person said or touched, answered aloud in a sentence or two. */
import type { ChiefLine, Devices, Log, Reader } from '../types.js'
import type { Decisions } from './decisions.js'
import type { Notes } from './notes.js'
import type { Session } from './session.js'
import type { Turn } from './tools.js'

export interface Talk {
  line(line: ChiefLine): void
  /** What the person said, while it is being answered. */
  turn(): Turn | undefined
  close(): Promise<void>
}

export function openTalk(_options: {
  folder: string
  reader: Reader
  decisions: Decisions
  notes: Notes
  devices: Devices
  session: Session
  log: Log
}): Talk {
  throw new Error('not built yet')
}
