import type { PrismaClient } from '@prisma/client'
import { logger } from '../utils/logger.js'

/**
 * A database client that is replaced when its queries will never be answered. A connection can go silent without closing (its
 * member went away, or the network between dropped it); Prisma's MongoDB driver waits on it without a limit, ignores
 * `socketTimeoutMS` and `wtimeoutMS`, and counts it in the pool for as long. A new client has fresh connections, so new
 * queries go there, the ones that hung fail for their callers, and nobody's socket is dropped.
 *
 * Only a process that calls startRenewing does this: the API (server.ts). The worker's index builds and sweeps may rightly
 * take minutes, so there a client is a plain one.
 */

/** How a client's queries are sent, so that it knows which are still open. */
export type Send = <T>(query: () => Promise<T>) => Promise<T>

export interface RenewLimits {
  /** This many hung queries make a new client: fewer cost some capacity. */
  queries: number
  /** Far past any query a request sends: its caller has left after seconds. Always above the 5 s after which Prisma ends a
   *  transaction by itself, or one would be failed first and never end. */
  hungMs: number
  /** No sooner than this after the last one. */
  floorMs: number
  /** The same once there were RENEWALS in the last hour; null: no more until the hour has passed. */
  laterFloorMs: number | null
  checkMs: number
}
/** Each client left behind may keep connections and memory for as long as its queries hang, so there are few an hour. */
export const RENEWALS = 3
const HOUR_MS = 3_600_000
/** A quarter of the requests' pool (lib/databaseUrl.ts POOL_DEFAULTS). */
export const REQUEST_LIMITS: RenewLimits = { queries: 5, hungMs: 60_000, floorMs: 300_000, laterFloorMs: null, checkMs: 5_000 }
/** The readiness ping's: more than half of its pool. A ping is answered in milliseconds, or fails after 10 s when no server is
 *  there, which a new client would not change. Never given up, or a pod could stay unready with a well database. */
export const PING_LIMITS: RenewLimits = { queries: 3, hungMs: 12_000, floorMs: 30_000, laterFloorMs: 300_000, checkMs: 1_000 }
/** The client left behind closes this much later: closing waits for its hung queries and holds back all else on it, and a
 *  transaction that is open and well ends within Prisma's 5 s. */
const LEAVE_MS = 10_000

const silent = () => new Error('The database connection went silent')

interface OpenQuery { startedAt: number; told: boolean; fail(error: Error): void }

const watched: Array<{ checkMs: number; check(): void }> = []

/** From here on this process's clients are replaced when they hang. The returned function ends that. */
export function startRenewing(): () => void {
  const timers = watched.map(({ checkMs, check }) => setInterval(check, checkMs).unref())
  return () => { for (const timer of timers) clearInterval(timer) }
}

/** `answers` asks the database on other connections, and a new client waits until it does: one made during a cut would only
 *  hang as well. */
export function renewingClient(name: string, make: (send: Send) => PrismaClient, limits: RenewLimits,
  answers: () => Promise<unknown> = async () => {}): PrismaClient {
  let open: Set<OpenQuery>, lastAnsweredAt: number, lastAnsweredStart: number
  let send: Send
  let renewals: number[] = []

  const start = (): PrismaClient => {
    const mine = open = new Set<OpenQuery>()
    lastAnsweredAt = performance.now()
    lastAnsweredStart = -Infinity
    send = (query) => new Promise((resolve, reject) => {
      const entry: OpenQuery = { startedAt: performance.now(), told: false, fail: reject }
      mine.add(entry)
      query().then((value) => {
        if (mine.delete(entry) && mine === open) {
          lastAnsweredAt = performance.now()
          lastAnsweredStart = Math.max(lastAnsweredStart, entry.startedAt)
        }
        resolve(value)
      }, (error: unknown) => {
        // No sign that the database answers: Prisma ends a transaction by itself after 5 s.
        mine.delete(entry)
        reject(error)
      })
    })
    return make(send)
  }
  let client = start()

  /** Open past the limit, and passed over: a query begun a whole limit later was answered, or none was for as long.
   *  In a slow pool that still moves the oldest go first, so none of them is hung however long the line. */
  const hung = (): OpenQuery[] => {
    const now = performance.now(), still = now - lastAnsweredAt >= limits.hungMs
    return [...open].filter(({ startedAt }) => now - startedAt >= limits.hungMs && (still || lastAnsweredStart - startedAt >= limits.hungMs))
  }
  const renew = (count: number): void => {
    renewals.push(performance.now())
    const left = client, leftOpen = open
    logger.error('database queries hang: a new client takes over', undefined, { client: name, hung: count, open: leftOpen.size, thisHour: renewals.length })
    if (renewals.length === RENEWALS && limits.laterFloorMs === null) {
      logger.error('no further new client within the hour: queries that hang from here on keep their connections', undefined, { client: name })
    }
    client = start()
    setTimeout(() => {
      for (const query of leftOpen) query.fail(silent())
      void left.$disconnect().catch(() => {})
    }, LEAVE_MS).unref()
  }
  const due = (): boolean => {
    const now = performance.now()
    renewals = renewals.filter((at) => now - at < HOUR_MS)
    const floor = renewals.length < RENEWALS ? limits.floorMs : limits.laterFloorMs
    return floor !== null && now - (renewals.at(-1) ?? -Infinity) >= floor
  }
  let asking = false, refused = false
  watched.push({ checkMs: limits.checkMs, check: () => {
    const count = hung().length
    if (count === 0) refused = false
    if (asking || !(hung().some(({ told }) => !told) || (count >= limits.queries && due()))) return
    asking = true
    const refuse = () => {
      if (!asking) return
      asking = false
      if (refused) return
      refused = true
      logger.warn('database queries hang, and would on a new client as well: they wait', { client: name, hung: count })
    }
    const giveUp = setTimeout(refuse, limits.checkMs)
    answers().then(() => {
      if (!asking) return
      asking = refused = false
      // Counted again: answers that had come in unread are read by now.
      const now = hung()
      // Its caller waits no longer, even when it is the only one; its connection stays counted until a new client. Not sooner than
      // here: writes that wait for members would each give up their place (lib/stampLane.ts) and let more connections be held.
      for (const query of now) { query.told = true; query.fail(silent()) }
      if (now.length >= limits.queries && due()) renew(now.length)
    }).catch(refuse).finally(() => { clearTimeout(giveUp) })
  } })

  // Everything is asked of the client in use now. A transaction counts as a whole as well: its start and its end are no queries.
  return new Proxy(client, {
    get: (_first, key) => {
      if (key === '$transaction') return (...args: Parameters<PrismaClient['$transaction']>) => send(() => client.$transaction(...args))
      const value: unknown = Reflect.get(client, key, client)
      return typeof value === 'function' ? value.bind(client) as unknown : value
    },
  })
}
