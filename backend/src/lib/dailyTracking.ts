/** Relay signals contribute daily fleet totals and, while sharing is on, a person's 10-day activity
 * mark (lib/productUsage.ts markActivity). Operational live presence stays in Redis.
 * No machine, agent or device history is written here: the one machine fact kept is the overwritten
 * `machines.lastSeenAt`. Older row types remain readable during their bounded expiry window; their
 * historical metrics must not be mixed with these totals.
 */
import { utcDayKey } from '../types/analytics.js'
import { releaseBucket } from '../types/productHealthContract.js'
import { markActivity, recordRelayUsage, type RelayUsageMetric } from './productUsage.js'
import { prisma } from './prisma.js'
import { inStampLane } from './stampLane.js'
import { logger } from '../utils/logger.js'

export interface PresenceTouchOpts { isNewConnection: boolean; countryCode?: string }

export async function touchUserOnlineDay(userId: string, _machineId: string, now: Date, opts: { isNewConnection: boolean }): Promise<void> {
  // The person is active today whether this is an open or a ping; only opens add a relay total.
  void markActivity(userId, now, { surface: 'desktop' }).catch(() => {})
  if (opts.isNewConnection) await recordRelayUsage(userId, now, 'relay_desktop_opens')
}
export async function recordRemoteUsage(userId: string, _machineId: string, now: Date): Promise<void> {
  await recordRelayUsage(userId, now, 'relay_remote_sessions')
}
export async function touchDeviceOnlineDay(userId: string, _deviceId: string, now: Date, opts: PresenceTouchOpts): Promise<void> {
  if (opts.isNewConnection) await recordRelayUsage(userId, now, 'relay_device_connections')
}
/** The connection facts an adapter connect reports (lib/adapterWs.ts), each a `machines` field. */
export type MachineConnectChanges = Partial<Record<'hostname' | 'name' | 'clientVersion' | 'computerId' | 'countryCode' | 'sessionKind', string>>
/** Those fields as the upgrade read them from the row. */
export type MachineConnectRow = { [K in keyof MachineConnectChanges]?: string | null }

/** The facts of `next` that differ from `row`: a connect rewrites only what changed (Ken's prod scan of 11-04, #2676:
 *  every reconnect rewrote the same host, version and computer). A fact the connect did not send is left as it is. */
export function machineConnectChanges(row: MachineConnectRow, next: MachineConnectChanges): MachineConnectChanges {
  const changes: MachineConnectChanges = {}
  for (const [key, value] of Object.entries(next) as Array<[keyof MachineConnectChanges, string | undefined]>) {
    if (value !== undefined && row[key] !== value) changes[key] = value
  }
  return changes
}

export interface MachineTouchOpts extends PresenceTouchOpts {
  /** Connection facts that changed, written in the same command as the stamp. */
  changes?: MachineConnectChanges
  /** For a second try of `changes`: the row they were found against. A fact somebody has written since is newer, and stays. */
  foundIn?: MachineConnectRow
  /** Stamp the row when its own stamp is this old; absent, only `changes` are written. */
  stampAfterMs?: number
}

/** How long one write of a row may take in the database. It can wait there for a row that another write holds. */
const ROW_WRITE_MS = 5_000

/** The changed facts and the last-seen stamp of one row, in one command without a transaction: two at once wait for each other
 *  in the database, where Prisma's `update` starts its transaction again and again for 12 s. The database compares the stamp:
 *  one that is not due, or older than the row's, leaves it as it is. Answers the stamp the row has now; rejects when there is
 *  no such row (it was removed). */
export async function writeSeen(collection: 'machines' | 'device_bindings', row: { machineId: string } | { deviceId: string }, now: Date,
  opts: { changes?: Record<string, string>; foundIn?: Record<string, string | null | undefined>; stampAfterMs?: number }): Promise<Date | null> {
  // `$literal`: a name is the person's own words, and one that starts with `$` is no expression.
  const set: Record<string, unknown> = Object.fromEntries(Object.entries(opts.changes ?? {}).map(([field, value]) => [field, opts.foundIn
    ? { $cond: [{ $eq: [{ $ifNull: [`$${field}`, null] }, { $literal: opts.foundIn[field] ?? null }] }, { $literal: value }, `$${field}`] }
    : { $literal: value }]))
  if (opts.stampAfterMs !== undefined) {
    const upTo = { $date: new Date(now.getTime() - opts.stampAfterMs).toISOString() }
    set.lastSeenAt = { $cond: [{ $lte: [{ $ifNull: ['$lastSeenAt', upTo] }, upTo] }, { $date: now.toISOString() }, '$lastSeenAt'] }
  }
  if (!Object.keys(set).length) return null
  const answer = await prisma.$runCommandRaw({ findAndModify: collection, query: row, update: [{ $set: set }], new: true,
    fields: { _id: 0, lastSeenAt: 1 }, maxTimeMS: ROW_WRITE_MS } as never) as
    { ok?: number; value?: { lastSeenAt?: { $date: string } | null } | null; writeConcernError?: { code?: number } }
  if (answer.ok !== 1 || answer.writeConcernError) throw new Error(`last seen not written (${answer.writeConcernError?.code ?? 'no answer'})`)
  if (!answer.value) throw new Error('last seen not written: no such row')
  return answer.value.lastSeenAt ? new Date(answer.value.lastSeenAt.$date) : null
}

/** One write of the machine's row, none without changes or a stamp; and a connect's total. Both start together, so a failed
 *  total never costs the stamp; either failure rejects. Answers the row's stamp as `writeSeen` does. */
export async function touchMachineOnlineDay(userId: string, machineId: string, now: Date, opts: MachineTouchOpts): Promise<Date | null> {
  const [seen] = await Promise.all([
    opts.stampAfterMs !== undefined || Object.keys(opts.changes ?? {}).length
      ? inStampLane(() => writeSeen('machines', { machineId }, now, opts)) : null,
    opts.isNewConnection ? recordRelayUsage(userId, now, 'relay_machine_connections') : undefined,
  ])
  return seen
}
export async function recordTurnStarted(userId: string, now: Date): Promise<void> {
  // Started together, so a failed mark never costs this turn's total.
  await Promise.all([
    markActivity(userId, now, { worked: true }).catch(err => logger.warn('turn mark skipped; this turn counts in no person\'s day', { error: String(err) })),
    recordRelayUsage(userId, now, 'relay_turns_started'),
  ])
}

/** Last SUCCESSFUL presence write for one open socket — `dayKey` null until the first one lands. */
export interface PresenceWriteState { dayKey: string | null; wroteAt: number }

/**
 * Whether a heartbeat on an open socket should write presence now: yes when nothing has been
 * written yet, when the UTC day rolled over since the last write (so the new day gets its row),
 * or when the last write is at least `minIntervalMs` old. Lets a caller ride an existing
 * high-frequency tick (15s node heartbeat) without writing Mongo at that rate.
 */
export function presenceWriteDue(last: PresenceWriteState, now: Date, minIntervalMs: number): boolean {
  if (last.dayKey === null) return true
  if (utcDayKey(now) !== last.dayKey) return true
  return now.getTime() - last.wroteAt >= minIntervalMs
}

/** Relay surfaces with separate connection totals, never distinct-person counts. */
export type ClientSurface = 'tui' | 'harness-os' | 'harness-os-pi' | 'mobile' | 'web'
export const CLIENT_SURFACES: ReadonlySet<string> = new Set<ClientSurface>(['tui', 'harness-os', 'harness-os-pi', 'mobile', 'web'])
/** Known terminal surfaces retain their platform distinction in fleet connection totals. */
export const TUI_SURFACES: ReadonlySet<string> = new Set<ClientSurface>(['tui', 'harness-os', 'harness-os-pi'])

/** What the phone says of the build that opened a socket (`?release=` and `?debug=1`, webWs.ts). */
export interface ClientBuild { release?: string | null; debug?: boolean }

/** What a phone open adds beside `relay_mobile_opens`, which still counts every one of them: a debug or
 *  simulator build's open under `relay_mobile_debug_opens`, any other under its release's margin, the way
 *  phone reports split by release (`breakdown:release:phone:<release>:`). The release is the public
 *  x.y.z only; an older app that sends none, or anything else, is `unknown`. The two never overlap, so a
 *  simulator left open cannot pass for a release. */
export function mobileOpenMetrics(build: ClientBuild = {}): RelayUsageMetric[] {
  return [build.debug === true ? 'relay_mobile_debug_opens'
    : `breakdown:release:phone:${releaseBucket(build.release)}:relay_mobile_opens`]
}

/** Keep old protocol entry points while reducing only new connection events into fleet totals. */
export async function touchClientOnlineDay(
  userId: string, surface: ClientSurface, now: Date, opts: { isNewConnection: boolean; build?: ClientBuild },
): Promise<void> {
  void markActivity(userId, now, { surface }).catch(() => {})
  if (!opts.isNewConnection) return
  if (surface === 'mobile') await recordRelayUsage(userId, now, 'relay_mobile_opens', mobileOpenMetrics(opts.build))
  else await recordRelayUsage(userId, now, `relay_${surface}_opens`)
}

/**
 * The legacy protocol's cadence: `open` counts an event at most once per `openFloorMs`, so a reconnect
 * storm is not a hundred sessions. `ping` is still throttled but its callback no longer stores history.
 * `write` gets `isNewConnection`; failures go to `onError` — callers never await this.
 */
export function presenceTracker(
  write: (now: Date, isNewConnection: boolean) => Promise<void>,
  onError: (kind: 'open' | 'ping', err: unknown) => void,
  { pingFloorMs, openFloorMs }: { pingFloorMs: number; openFloorMs: number },
): (kind: 'open' | 'ping') => void {
  const last: PresenceWriteState = { dayKey: null, wroteAt: 0 }
  let inFlight = false
  let lastOpenAt = 0
  return (kind) => {
    const now = new Date()
    if (kind === 'ping' && (inFlight || !presenceWriteDue(last, now, pingFloorMs))) return
    if (kind === 'open') {
      if (now.getTime() - lastOpenAt < openFloorMs) return
      lastOpenAt = now.getTime()
    }
    inFlight = true
    write(now, kind === 'open')
      .then(() => { last.dayKey = utcDayKey(now); last.wroteAt = now.getTime() })
      .catch((err) => onError(kind, err))
      .finally(() => { inFlight = false })
  }
}
