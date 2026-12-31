import type { Word } from '../history.js'

/** Where a conversation was read to: a file's, or a store's row. Kept in a message's own line. */
export type Place = { f: string; at: number } | { c: string }

/** [first]: what its first reading takes: so many bytes, and with no place only what came since. */
export interface StoreConversation { key: string; engine: string; store: string; session: string; place?: Place; first?: { since?: number; most: number } }

/** What came in, oldest first, each with the place it ends at. [scheduled]: what a call in it has a schedule ask later.
 *  [isMarked]: its engine marks its prompt as no person's. */
export interface StoreNews { key: string; rows: Array<{ said: Word[]; at: string; place: Place; hasCalled?: true; scheduled?: string[]; isMarked?: true }>; standing?: import('../history.js').Standing }

export interface Stores {
  follow(one: StoreConversation): void
  /** Resolves once all that its conversation has by now is told, or can't be read now. */
  caughtUp(key: string): Promise<void>
  leave(key: string): void
  close(): Promise<void>
}

export type OpenStores = (deps: { told(news: StoreNews): void; log(line: string): void; now(): number; bySize?: boolean }) => Stores
