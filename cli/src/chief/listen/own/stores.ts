/**
 * The conversations engines keep in a SQLite store, followed as they grow (storeRead.ts reads them). All those of one store
 * share one watch, on the store, on its `-wal`, where each write is heard at once, and on their folder, which tells that
 * one of the two came or went. The folder alone hears a write about 5 s late (macOS, tried 2026-12-30).
 *
 * A change is looked at by the files' size and time first, so nothing is asked of a store that did not change. Then one
 * question finds the conversations that did, and only they are read, all of it 4 times a second at most. A store that can
 * not be opened is waited for by all its conversations; one that can not be read waits by itself.
 */
import { statSync, watch, type FSWatcher } from 'node:fs'
import { dirname } from 'node:path'
import { errorKind } from '../../../lib/log.js'
import { sqliteReadAll } from '../../../lib/sqliteRead.js'
import type { Standing } from '../history.js'
import { isAnothers } from './owner.js'
import { storeChanged, storeReader, type Changed, type Read, type StoreReader } from './storeRead.js'
import type { OpenStores, StoreConversation, StoreNews, Stores } from './types.js'

type Deps = Parameters<OpenStores>[0]

/** A write is several changes to the files: read once they are in. The Watcher's own (watcher/watcher.ts). */
const DEBOUNCE_MS = 40
/** A busy store is looked at this often at most. */
const LOOK_MS = 250
/** By size, on Windows, whose watch hears no write to a file another process holds open: the Watcher's own times too. */
const QUIET_LOOK_MS = 1_000
const HOT_MS = 10_000
/** Where they are watched, too: a watch can go silent with no error, and a folder can be missing still. */
const WATCHED_LOOK_MS = 10_000
/** A store that does not answer: each try can hold this thread for the 250 ms a read waits on a lock (sqliteRead.ts). */
const RETRY_MS = 1_000
const RETRY_MOST_MS = 60_000

interface Followed {
  key: string
  reader: StoreReader
  /** It changed, or may have, since it was read. */
  isDue: boolean
  standing: Standing | undefined
  /** To be read again then, though nothing changed. */
  later: NodeJS.Timeout | null
  /** How long it waits for that since it could not be read; 0: it can. */
  wait: number
}

export const openStores: OpenStores = (deps) => {
  const stores = new Map<string, Store>(), byKey = new Map<string, Store>()
  const leave: Stores['leave'] = (key) => {
    const store = byKey.get(key)
    byKey.delete(key)
    if (!store || store.leave(key)) return
    stores.delete(store.path)
    store.close()
  }
  return {
    follow: (one) => {
      leave(one.key)
      const store = stores.get(one.store) ?? new Store(one, deps)
      stores.set(one.store, store)
      byKey.set(one.key, store)
      store.follow(one)
    },
    caughtUp: async (key) => { await byKey.get(key)?.caughtUp() },
    leave,
    close: async () => {
      const all = [...stores.values()]
      stores.clear()
      byKey.clear()
      for (const store of all) store.close()
      await Promise.all(all.map((store) => store.looking))
    },
  }
}

class Store {
  readonly path: string
  /** The look that runs, or the last one. */
  looking: Promise<void> = Promise.resolve()
  private readonly engine: string
  private readonly followed = new Map<string, Followed>()
  /** The watch of each path, with the file it was put on. */
  private readonly watches = new Map<string, { file: string; watcher: FSWatcher }>()
  private readonly bySize: boolean
  private isLooking = false
  private isAsked = false
  private isClosed = false
  private hasSaidUnwatched = false
  private hasSaidAnothers = false
  private soon: NodeJS.Timeout | null = null
  private later: NodeJS.Timeout | null = null
  private retry: NodeJS.Timeout | null = null
  private wait = 0
  private readonly changed: Changed
  /** The files as the last look found them, and as the last look by time did. */
  private stamp: string | null = null
  private seen: string | null = null
  private lookedAt = -Infinity
  /** One that is new here is busy: its agent has just written. */
  private changedAt = performance.now()

  constructor({ engine, store }: StoreConversation, private readonly deps: Deps) {
    this.engine = engine
    this.path = store
    this.changed = storeChanged(engine, store)
    this.bySize = deps.bySize ?? process.platform === 'win32'
    this.arm()
    this.lookLater()
  }

  follow(one: StoreConversation): void {
    const reader = storeReader(one, this.deps.now, this.deps.log)
    if (!reader) { this.deps.log(`${one.engine} has no store to read`); return }
    this.followed.set(one.key, { key: one.key, reader, isDue: true, standing: undefined, later: null, wait: 0 })
    this.ask()
  }

  /** Whether others are followed here still. */
  leave(key: string): boolean {
    clearTimeout(this.followed.get(key)?.later ?? undefined)
    this.followed.delete(key)
    return this.followed.size > 0
  }

  close(): void {
    this.isClosed = true
    for (const key of [...this.followed.keys()]) this.leave(key)
    for (const timer of [this.soon, this.later, this.retry]) if (timer) clearTimeout(timer)
    this.unwatch()
  }

  async caughtUp(): Promise<void> {
    this.look()
    while (this.isLooking) await this.looking
  }

  private ask(): void {
    if (this.isClosed || this.soon) return
    this.soon = setTimeout(() => { this.soon = null; this.arm(); this.look() }, Math.max(DEBOUNCE_MS, this.lookedAt + LOOK_MS - performance.now()))
  }

  private unwatch(): void {
    for (const { watcher } of this.watches.values()) watcher.close()
    this.watches.clear()
  }

  /** Watches what is there now. A file made anew under its name is another one, which the old watch says nothing of. */
  private arm(): void {
    if (this.bySize || this.isClosed) return
    for (const path of [dirname(this.path), this.path, `${this.path}-wal`]) {
      const file = fileAt(path), held = this.watches.get(path)
      if (held && held.file === file) continue
      held?.watcher.close()
      this.watches.delete(path)
      // Its folder tells when it comes.
      if (!file) continue
      try {
        const watcher = watch(path, { persistent: false }, () => this.ask())
        watcher.on('error', (error) => { this.watches.delete(path); watcher.close(); this.unwatched(error) })
        this.watches.set(path, { file, watcher })
        // What was written before the watch took hold.
        this.ask()
      } catch (error) { this.unwatched(error) }
    }
  }

  private unwatched(error: unknown): void {
    if (!this.hasSaidUnwatched) this.deps.log(`${this.engine} store can't be watched · ${errorKind(error)}`)
    this.hasSaidUnwatched = true
  }

  /** Looks at the files' size and time again and again. */
  private lookLater(): void {
    const every = !this.bySize ? WATCHED_LOOK_MS : performance.now() - this.changedAt < HOT_MS ? LOOK_MS : QUIET_LOOK_MS
    this.later = setTimeout(() => {
      const now = stampOf(this.path)
      if (now !== this.seen) {
        this.seen = now
        this.changedAt = performance.now()
        // No watch told of it: they are put on anew.
        if (now !== this.stamp && !this.soon) { this.unwatch(); this.arm(); this.look() }
      }
      this.lookLater()
    }, every)
    this.later.unref()
  }

  private look(): void {
    if (this.isLooking) { this.isAsked = true; return }
    // While it does not answer, its changes wait for the next try.
    if (this.isClosed || this.retry) return
    this.isLooking = true
    this.looking = this.readAll().finally(() => {
      this.isLooking = false
      if (this.isAsked) { this.isAsked = false; this.look() }
    })
  }

  private async readAll(): Promise<void> {
    // Taken before it is read: what is written meanwhile is a change still.
    const stamp = stampOf(this.path)
    if (stamp === null) return
    // It may be gone since.
    const info = statSync(this.path, { bigint: true, throwIfNoEntry: false })
    if (info && isAnothers(info)) {
      if (!this.hasSaidAnothers) this.deps.log(`${this.engine} store is another user's · it is not read`)
      this.hasSaidAnothers = true
      return
    }
    if (stamp !== this.stamp) {
      this.lookedAt = performance.now()
      const all = [...this.followed.values()]
      let changed: ReadonlySet<StoreReader> | null = null
      try {
        const some = await this.changed(all.map(({ reader }) => reader))
        this.answered()
        // Another file in its place may have anything.
        if (some && stamp.split(':')[0] === this.stamp?.split(':')[0]) changed = new Set(some)
      } catch (error) { if (await this.isShut()) { this.failed(error); return } }
      for (const one of all) one.isDue ||= !changed || changed.has(one.reader)
      this.stamp = stamp
    }
    for (const one of [...this.followed.values()]) {
      if (!one.isDue || (one.wait && one.later)) continue
      one.isDue = false
      let read: Read
      try { read = await one.reader.read() } catch (error) {
        one.isDue = true
        if (await this.isShut()) { this.failed(error); return }
        if (this.followed.get(one.key) !== one) continue
        if (!one.wait) this.deps.log(`${this.engine} · one conversation did not answer · ${errorKind(error)}`)
        one.wait = longer(one.wait)
        this.readLater(one, one.wait)
        continue
      }
      this.answered()
      if (this.followed.get(one.key) !== one) continue
      if (one.wait) this.deps.log(`${this.engine} · one conversation answers again`)
      one.wait = 0
      if (read.again) this.readLater(one, read.again)
      else if (one.later) { clearTimeout(one.later); one.later = null }
      this.tell(one, read)
    }
  }

  /** Whether nothing at all can be read of it now. The read that failed has waited on a lock already. */
  private async isShut(): Promise<boolean> {
    if (this.isClosed) return true
    const { ok } = await sqliteReadAll(this.path, 'SELECT count(*) AS tables FROM sqlite_master', [], { busyTimeoutMs: 0 })
    if (ok) this.answered()
    return !ok
  }

  private readLater(one: Followed, after: number): void {
    if (one.later) clearTimeout(one.later)
    one.later = setTimeout(() => { one.later = null; one.isDue = true; this.look() }, after)
  }

  private answered(): void {
    if (this.wait) this.deps.log(`${this.engine} store answers again`)
    this.wait = 0
  }

  private tell(one: Followed, { rows, standing }: Read): void {
    const isSame = JSON.stringify(standing) === JSON.stringify(one.standing)
    one.standing = standing
    if (!rows.length && isSame) return
    const news: StoreNews = { key: one.key, rows, ...(standing ? { standing } : {}) }
    this.deps.told(news)
  }

  private failed(error: unknown): void {
    if (this.isClosed) return
    if (!this.wait) this.deps.log(`${this.engine} store did not answer · ${errorKind(error)}`)
    this.wait = longer(this.wait)
    this.retry = setTimeout(() => { this.retry = null; this.look() }, this.wait)
  }
}

const longer = (wait: number): number => Math.min(wait * 2 || RETRY_MS, RETRY_MOST_MS)

function fileAt(path: string): string | null {
  try { const { dev, ino } = statSync(path, { bigint: true }); return `${dev}:${ino}` } catch { return null }
}

/** The store's files as they stand: a write changes the `-wal`'s size or time, a checkpoint the store's. Null: no store. */
function stampOf(path: string): string | null {
  try {
    const store = statSync(path, { bigint: true }), wal = statSync(`${path}-wal`, { bigint: true, throwIfNoEntry: false })
    return [store.ino, store.size, store.mtimeNs, wal?.ino, wal?.size, wal?.mtimeNs].join(':')
  } catch { return null }
}
