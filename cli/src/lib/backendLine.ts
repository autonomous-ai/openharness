import { KnownLine, type KnownLines } from './knownLine.js'

/** The fixed token a Harness backend line is logged by. */
export type BackendLineKind = 'answered' | 'unreachable'

/** The Harness backend's area: a refusal is told by its status alone, never by the words the backend sent (#5366). */
export const BACKEND_LINES: KnownLines<BackendLineKind> = {
  answered: 'Harness answered {status}. Try again shortly.',
  unreachable: 'Could not reach Harness. Check the connection and try again.',
}

/** A line for a Harness backend call that failed: by its status, or for no answer (#5366). */
export class BackendLine extends KnownLine<BackendLineKind> {
  constructor(kind: 'answered', status: number)
  constructor(kind: 'unreachable')
  constructor(kind: BackendLineKind, status?: number) {
    super(BACKEND_LINES, kind, { status })
    this.name = 'BackendLine'
  }
}
