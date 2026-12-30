import type { Said } from '../history.js'

/** Where a conversation was read to: a file's, or a store's row. Kept in a message's own line. */
export type Place = { f: string; at: number } | { c: string }

export interface StoreConversation { key: string; engine: string; store: string; session: string; place?: Place }

/** What came in, oldest first, each with the place it ends at. */
export interface StoreNews { key: string; rows: Array<{ said: Said[]; at: string; place: Place; hasCalled?: true }>; standing?: import('../history.js').Standing }

export interface Stores { follow(one: StoreConversation): void; leave(key: string): void; close(): Promise<void> }

export type OpenStores = (deps: { told(news: StoreNews): void; log(line: string): void; now(): number; bySize?: boolean }) => Stores
