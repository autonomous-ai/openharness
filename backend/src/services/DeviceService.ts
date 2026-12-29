import { Prisma, type DeviceBinding, type Machine } from '@prisma/client'
import { prisma, machineAlive } from '../lib/prisma.js'
import { sha256hex } from '../utils/crypto.js'
import { logger } from '../utils/logger.js'
import { machineBillingAllowsDataPlane } from '../lib/billingState.js'
import { getDevicePresence, consumeNewIdQuota, publishDeviceStatus, clearDeviceRevoked, markDeviceRevoked } from '../lib/bus.js'
import { env } from '../config/env.js'
import { AppError } from '../errors/index.js'
import { HARNESS_CLI_CHIP } from '../lib/clientVersion.js'
import { normalizeComputerId } from '../lib/deviceAuth.js'
import { storedAutonomousEnvironment } from '../lib/autonomousEnvironment.js'

export interface DeviceView {
  deviceId: string
  name: string
  // LEGACY per-machine pairing pinned the device to this ONE machine. Null for per-user devices, which pick
  // machines themselves at runtime — kept only so the web can show a legacy device's origin.
  machineId: string | null
  lastSeenAt: Date | null
  createdAt: Date
}

/**
 * Everything a client can know about a device WITHOUT holding a socket of its own.
 *
 * Distinct from `DeviceView` on purpose. `DeviceView` is the web's shape and carries the LEGACY
 * `machineId` (the immutable pairing origin, null for every per-user device); this one carries
 * `activeMachineId`, which is where the device is attached right now. Conflating the two is the
 * single easiest mistake to make against this model, so they never appear in the same object.
 */
export interface DeviceDetail {
  deviceId: string
  name: string
  /** Live: the backend is holding this device's socket. NOT derived from `lastSeenAt`. */
  online: boolean
  lastSeenAt: Date | null
  createdAt: Date
  macAddress: string | null
  /** A dial's firmware; null on a `harness-cli` device, whose version is never firmware. */
  firmwareVersion: string | null
  /** The Harness CLI's version. A `harness-cli` row with no hello since `cliVersion` was added falls back to
   *  its old `firmwareVersion`, where an older CLI put its version. Null on a dial. */
  cliVersion: string | null
  chip: string | null
  ssid: string | null
  rssi: number | null
  activeMachineId: string | null
}

/** Fallback label for a machine on the device machine-picker when it has no display name yet
 *  (`Machine.name`, the user-editable display name) — mirrors the web's fallback. */
function machineDisplayName(machineId: string): string {
  return `machine-${machineId.slice(0, 6)}`
}

/** Exported so the mobile surface labels a machine exactly like the device's own picker does. */
export { machineDisplayName }

function toDeviceView(d: DeviceBinding): DeviceView {
  return { deviceId: d.deviceId, name: d.name, machineId: d.machineId, lastSeenAt: d.lastSeenAt, createdAt: d.createdAt }
}

function toDeviceDetail(d: DeviceBinding, online: boolean): DeviceDetail {
  const isCli = d.chip === HARNESS_CLI_CHIP
  return {
    deviceId: d.deviceId,
    name: d.name,
    online,
    lastSeenAt: d.lastSeenAt,
    createdAt: d.createdAt,
    // The column is gone with the SDS path; a computer-backed dial has a hostname, not a MAC.
    // Kept as a literal so the mobile response shape does not change.
    macAddress: null,
    firmwareVersion: isCli ? null : d.firmwareVersion,
    cliVersion: d.cliVersion ?? (isCli ? d.firmwareVersion : null),
    chip: d.chip,
    ssid: d.ssid,
    rssi: d.rssi,
    activeMachineId: d.activeMachineId,
  }
}

/**
 * The device id of a user's computer in one environment: the one id its device socket's presence and dials are kept
 * under. Why each ingredient is there: `resolveOrCreateForComputer` below.
 */
export function computerDeviceId(userId: string, autonomousEnv: 'prod' | 'stag', computerId: string): string {
  return `cmp-${sha256hex(`${userId}:${autonomousEnv}:${computerId}`).slice(0, 24)}`
}

/** The device id of the computer a machine runs on, built from the machine's own owner, so another account's socket on
 *  the same computer never counts as this one's; null for a machine with no computer. */
export function machineComputerDeviceId(machine: Pick<Machine, 'userId' | 'autonomousEnv' | 'computerId'>): string | null {
  const computerId = machine.computerId ? normalizeComputerId(machine.computerId) : null
  return computerId ? computerDeviceId(machine.userId, storedAutonomousEnvironment(machine.autonomousEnv), computerId) : null
}

/** A machine as the device's machine picker shows it, and as a send-only lane sends to it. */
export interface PickerMachine {
  machineId: string
  name: string
  authMode: 'self' | 'managed' | 'remote' | 'provider'
  remote: boolean
  computerDeviceId: string | null
}

/** The fields a picker machine is made of: never the api key or a credential. */
const PICKER_SELECT = {
  machineId: true, userId: true, autonomousEnv: true, computerId: true, name: true, authMode: true, sessionKind: true, billingStatus: true,
} as const satisfies Prisma.MachineSelect

/** A row as the picker shows it, or null for one it never shows: a Harness Team account's machine (Team accounts are gone,
 *  2026-11-10; goes on or after 2026-12-10), or one whose billing keeps it off the data plane. */
function pickerMachine(r: Prisma.MachineGetPayload<{ select: typeof PICKER_SELECT }>): PickerMachine | null {
  if (r.sessionKind === 'team' || !machineBillingAllowsDataPlane(r)) return null
  const authMode = r.authMode === 'managed' || r.authMode === 'remote' || r.authMode === 'provider' ? r.authMode : 'self'
  // `remote` here means "backed by the owner's own machine", which drives the device's
  // "Offline" badge. A provider machine is never offline in that sense, so it is NOT remote.
  return {
    machineId: r.machineId, name: r.name?.trim() || machineDisplayName(r.machineId), authMode, remote: authMode === 'remote',
    computerDeviceId: machineComputerDeviceId(r),
  }
}

export const deviceService = {
  /**
   * The one way a device comes into existence: resolve the row for a COMPUTER, creating it on first sight.
   *
   * `deviceId` is DERIVED, never random, and each ingredient is load-bearing. `deviceId` is globally
   * `@unique` while `computerId` is self-declared by the client — using the computer id verbatim would let
   * one account squat another's row. Hashing the userId in namespaces it per account, and the environment
   * keeps the "same person, separate rows per Autonomous plane" rule true regardless of how User rows are
   * scoped. Determinism is what makes this idempotent with no key to mint and therefore no create-lock: two
   * daemons racing on the same computer converge on the same row.
   *
   * Identity is the SSO subject resolved upstream (`user.sub`), never email.
   */
  async resolveOrCreateForComputer(
    userId: string,
    autonomousEnv: 'prod' | 'stag',
    computerId: string,
    label: string,
  ): Promise<DeviceBinding> {
    const deviceId = computerDeviceId(userId, autonomousEnv, computerId)
    const name = label.trim().slice(0, 120) || 'computer'
    // `userId` is re-applied so a computer that changed hands follows its owner. `name` is deliberately
    // NOT overwritten: it is the user-editable display name, and a reconnect must not undo a rename —
    // the same rule Machine.name follows.
    // The owner's own row: one write, as before. Matching the owner too lets a row another account holds miss, so
    // the take-over below can tell that account.
    const touch = (): Promise<DeviceBinding> => prisma.deviceBinding.update({
      where: { deviceId, userId },
      data: { computerId, lastSeenAt: new Date() },
    })
    // The row exists under another account: it moves to this one, and the previous owner's open web sockets, which
    // keep their own copy of the account's devices (lib/webWs.ts), drop it at once. Null when there is no row.
    const takeOver = async (): Promise<DeviceBinding | null> => {
      const held = await prisma.deviceBinding.findUnique({ where: { deviceId }, select: { userId: true } })
      if (!held) return null
      const row = await prisma.deviceBinding.update({ where: { deviceId }, data: { userId, computerId, lastSeenAt: new Date() } })
      if (held.userId !== userId) void publishDeviceStatus(held.userId, { deviceId, online: false, removed: true })
      return row
    }
    // Touch first, create only when there was nothing to touch — rather than one upsert, because only a
    // NEW row may be charged against the account's ceiling and new-id rate, and the reconnect of a known
    // device must stay a single free write. The computer id is self-declared, so without those a valid
    // token plus a loop of fresh ids mints rows without bound — and a revoke is a hard delete, which is
    // why the ceiling alone cannot stop a create/revoke loop. P2025 also covers a revoke landing between
    // the device's last connect and this one: it simply pairs again, as the upsert used to.
    try {
      return await touch()
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025')) throw err
    }
    const taken = await takeOver()
    if (taken) return taken
    // No lock around count → create: parallel fresh ids can overshoot the ceiling, but only by what the
    // (atomic) new-id rate below lets through in one window.
    if (env.HARNESS_DEVICE_LIMIT > 0 && await prisma.deviceBinding.count({ where: { userId } }) >= env.HARNESS_DEVICE_LIMIT) {
      logger.warn('device limit reached', { userId, computerId })
      throw new AppError('Too many devices on this account', 409, 'TOO_MANY_DEVICES')
    }
    if (!(await consumeNewIdQuota('device', userId))) {
      logger.warn('new id rate limited', { kind: 'device', userId, computerId })
      throw new AppError('Too many new devices on this account, try again later', 429, 'NEW_DEVICE_RATE_LIMITED')
    }
    try {
      const row = await prisma.deviceBinding.create({ data: { userId, deviceId, computerId, name, lastSeenAt: new Date() } })
      // Paired again: a revoke of this computer (lib/deviceRevoke.ts) no longer refuses its send-only lane (#5597).
      await clearDeviceRevoked(deviceId)
      return row
    } catch (err) {
      // Two dials of the same computer raced past the lookup; the id is derived, so the loser's row IS
      // the winner's — converge on it exactly as the upsert used to.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await takeOver()
        if (winner) return winner
      }
      throw err
    }
  },

  /** The user's machines for the device machine-picker. Ordered oldest-first for a stable list.
   *
   *  Scoped to ONE Autonomous plane. The same person legitimately owns separate machines per environment,
   *  and showing them together would let a device select a machine its token cannot drive — the check
   *  `webWs` has always made and this plane could not, until it gained an authenticated env of its own.
   *
   *  With `seenLast`, only that many: those whose daemon was seen last. A send-only lane's list (#5597, security
   *  recheck): it has no device row, so nothing else bounds what it reads, and it needs only the machines that can have a
   *  dial now, whose daemon is up. */
  async machinesForUser(userId: string, autonomousEnv?: 'prod' | 'stag', seenLast?: number): Promise<PickerMachine[]> {
    const rows = await prisma.machine.findMany({
      where: { userId, ...(autonomousEnv ? { autonomousEnv } : {}), ...machineAlive },
      select: PICKER_SELECT,
      orderBy: seenLast ? { lastSeenAt: 'desc' } : { createdAt: 'asc' },
      take: seenLast,
    })
    return rows.flatMap((r) => pickerMachine(r) ?? [])
  },

  /** The one machine of the user a send-only lane's frame is for (#5597, security recheck), read alone by its id, as the
   *  list above reads it; null for any machine that list would not show. */
  async machineForUser(userId: string, machineId: string, autonomousEnv: 'prod' | 'stag'): Promise<PickerMachine | null> {
    const row = await prisma.machine.findFirst({ where: { machineId, userId, autonomousEnv, ...machineAlive }, select: PICKER_SELECT })
    return row ? pickerMachine(row) : null
  },

  /** A user's paired devices (no tokens). */
  async listForUser(userId: string): Promise<DeviceView[]> {
    const rows = await prisma.deviceBinding.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } })
    return rows.map(toDeviceView)
  },

  /** A user's devices with their live state, for a client that has no socket of its own (the mobile app).
   *  `online` is one Redis GET per device — fine at the scale a person owns; revisit with a pipeline if a
   *  single account ever holds dozens. */
  async listDetailedForUser(userId: string): Promise<DeviceDetail[]> {
    const rows = await prisma.deviceBinding.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } })
    const presence = await Promise.all(rows.map((r) => getDevicePresence(r.deviceId)))
    return rows.map((r, i) => toDeviceDetail(r, presence[i]))
  },

  /** One of the user's devices, or null when it is not theirs. Ownership is enforced in the query. */
  async detailForUser(deviceId: string, userId: string): Promise<DeviceDetail | null> {
    const d = await prisma.deviceBinding.findFirst({ where: { deviceId, userId } })
    if (!d) return null
    return toDeviceDetail(d, await getDevicePresence(d.deviceId))
  },

  /**
   * Snapshot what the device just told us in `device_hello`.
   *
   * Only keys the device ACTUALLY sent are written. That matters for `ssid`/`rssi`: firmware without
   * them must not blank a value a newer build had already recorded, and a build that does send them
   * refreshes on every connect. `rssi: 0` is the firmware's "unknown/disconnected" sentinel
   * (`wifi_sta.c:136`), so it is dropped rather than stored as a real reading.
   *
   * Best-effort by design: this is called from the device socket's hot path, and a Mongo blip must
   * never take a live device down.
   */
  async recordHello(input: {
    deviceId: string
    cliVersion?: string | null
    firmwareVersion?: string | null
    chip?: string | null
    ssid?: string | null
    rssi?: number | null
  }): Promise<void> {
    const data: Prisma.DeviceBindingUpdateManyMutationInput = {}
    if (input.cliVersion) data.cliVersion = input.cliVersion
    if (input.firmwareVersion) data.firmwareVersion = input.firmwareVersion
    if (input.chip) data.chip = input.chip
    if (input.ssid) data.ssid = input.ssid
    if (typeof input.rssi === 'number' && Number.isFinite(input.rssi) && input.rssi !== 0) data.rssi = Math.trunc(input.rssi)
    if (Object.keys(data).length === 0) return
    await prisma.deviceBinding
      .updateMany({ where: { deviceId: input.deviceId }, data })
      .catch((err: unknown) => logger.warn('recordHello failed', { deviceId: input.deviceId, error: String(err) }))
  },

  /**
   * Persist which machine the device is attached to right now.
   *
   * NOT cleared when the socket closes, deliberately. A device that reconnects within milliseconds
   * would otherwise race its own previous socket's teardown and flicker to null while genuinely
   * attached. On an offline device the retained value reads as "last attached to", which is the more
   * useful of the two answers anyway — clients gate this field on `online` (see the mobile spec).
   * `null` is still written when a machine is deleted out from under the device.
   */
  async setActiveMachine(deviceId: string, machineId: string | null): Promise<void> {
    await prisma.deviceBinding
      .updateMany({ where: { deviceId }, data: { activeMachineId: machineId } })
      .catch((err: unknown) => logger.warn('setActiveMachine failed', { deviceId, error: String(err) }))
  },

  /** Rename one of the user's devices. Null when the device is not theirs — same ownership rule as revoke. */
  async rename(deviceId: string, userId: string, name: string): Promise<DeviceDetail | null> {
    const d = await prisma.deviceBinding.findFirst({ where: { deviceId, userId } })
    if (!d) return null
    const updated = await prisma.deviceBinding.update({ where: { id: d.id }, data: { name } })
    logger.info('device renamed', { userId, deviceId, name })
    return toDeviceDetail(updated, await getDevicePresence(deviceId))
  },

  /** Revoke (delete) one of the user's devices, and mark its computer revoked. Returns the deviceId + ALL the user's machineIds so the
   *  caller can push a `device_revoked` frame on each (a per-user device is attached under whichever
   *  machine it currently has selected; the targetDeviceId filter means only that one socket receives it).
   *  Null if nothing matched. */
  async revoke(deviceId: string, userId: string): Promise<{ deviceId: string; machineIds: string[] } | null> {
    const d = await prisma.deviceBinding.findFirst({ where: { deviceId, userId } })
    if (!d) return null
    // Marked before the row goes: the computer's socket can pair again as soon as it is gone, which clears the mark
    // (resolveOrCreateForComputer), so a mark made after that would refuse a paired computer's send-only lane (#5597).
    // A mark that fails throws here, before the delete: the row stays and the caller answers a 5xx to retry.
    await markDeviceRevoked(d.deviceId)
    await prisma.deviceBinding.delete({ where: { id: d.id } }).catch(() => {})
    const machines = await prisma.machine.findMany({
      where: { userId, ...machineAlive }, select: { machineId: true, billingStatus: true },
    })
    return { deviceId: d.deviceId, machineIds: machines.filter(machineBillingAllowsDataPlane).map((f) => f.machineId) }
  },
}
