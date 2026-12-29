import { beforeEach, describe, expect, it, vi } from 'vitest'

const findMany = vi.hoisted(() => vi.fn())
const findFirst = vi.hoisted(() => vi.fn())
const update = vi.hoisted(() => vi.fn())
const updateMany = vi.hoisted(() => vi.fn())
const getDevicePresence = vi.hoisted(() => vi.fn())
const count = vi.hoisted(() => vi.fn())
const create = vi.hoisted(() => vi.fn())
const consumeNewIdQuota = vi.hoisted(() => vi.fn())
const findUnique = vi.hoisted(() => vi.fn())
const machineFindMany = vi.hoisted(() => vi.fn())
const machineFindFirst = vi.hoisted(() => vi.fn())
const publishDeviceStatus = vi.hoisted(() => vi.fn())
const clearDeviceRevoked = vi.hoisted(() => vi.fn())
const deleteRow = vi.hoisted(() => vi.fn())

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    deviceBinding: { findMany, findFirst, findUnique, count, create, update, updateMany, delete: deleteRow },
    machine: { findMany: machineFindMany, findFirst: machineFindFirst },
  },
  machineAlive: {},
}))
// The real mark, over the unit runner's Redis that refuses every command (noRedis.test-support.ts): a Redis outage.
vi.mock('../lib/bus.js', async (importActual) => ({
  getDevicePresence, consumeNewIdQuota, publishDeviceStatus, clearDeviceRevoked,
  markDeviceRevoked: (await importActual<typeof import('../lib/bus.js')>()).markDeviceRevoked,
}))

import { Prisma } from '@prisma/client'
import { computerDeviceId, deviceService } from './DeviceService.js'

const device = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'row1',
  userId: 'u1',
  deviceId: 'dev-1',
  machineId: null,
  authMode: 'sds',
  macAddress: 'AA:BB:CC:DD:EE:FF',
  tokenHash: 'h',
  name: 'device',
  lastSeenAt: new Date('2026-08-01T00:00:00Z'),
  createdAt: new Date('2026-07-01T00:00:00Z'),
  firmwareVersion: '0.2.8',
  cliVersion: null,
  chip: 'esp32s3',
  ssid: null,
  rssi: null,
  activeMachineId: null,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  findUnique.mockResolvedValue(null)
  publishDeviceStatus.mockResolvedValue(1)
  updateMany.mockResolvedValue({ count: 1 })
  getDevicePresence.mockResolvedValue(false)
})

describe('listDetailedForUser', () => {
  it('takes `online` from live presence, NOT from lastSeenAt', async () => {
    // lastSeenAt is bumped by any token authenticate() call and says nothing about a live socket.
    findMany.mockResolvedValue([device({ deviceId: 'a' }), device({ deviceId: 'b' })])
    getDevicePresence.mockImplementation(async (id: string) => id === 'a')

    const rows = await deviceService.listDetailedForUser('u1')

    expect(rows.map((r) => [r.deviceId, r.online])).toEqual([['a', true], ['b', false]])
  })

  it('carries the reported hardware fields through', async () => {
    findMany.mockResolvedValue([device({ ssid: 'Home', rssi: -52, activeMachineId: 'h1' })])

    const [row] = await deviceService.listDetailedForUser('u1')

    expect(row).toMatchObject({
      firmwareVersion: '0.2.8', cliVersion: null, chip: 'esp32s3', ssid: 'Home', rssi: -52, activeMachineId: 'h1',
    })
  })

  it('reports macAddress as null — the column left with the SDS path', () => {
    // The field stays in the response shape so the mobile app's parser is unaffected; a computer-backed
    // device has a hostname, not a MAC, so there is nothing true to put in it.
    findMany.mockResolvedValue([device()])
    return deviceService.listDetailedForUser('u1').then(([row]) => {
      expect(row.macAddress).toBeNull()
    })
  })

  it('never exposes the token hash', async () => {
    findMany.mockResolvedValue([device()])
    const [row] = await deviceService.listDetailedForUser('u1')
    expect(JSON.stringify(row)).not.toContain('tokenHash')
    expect(JSON.stringify(row)).not.toContain('"h"')
  })
})

describe('the CLI\'s version on a device', () => {
  const read = async (over: Record<string, unknown>) => {
    findMany.mockResolvedValue([device(over)])
    const [row] = await deviceService.listDetailedForUser('u1')
    return { cliVersion: row.cliVersion, firmwareVersion: row.firmwareVersion }
  }
  it('a harness-cli row reads its stored cliVersion, and no firmware', async () => {
    expect(await read({ chip: 'harness-cli', cliVersion: '0.6.97', firmwareVersion: '0.6.95' })).toEqual({ cliVersion: '0.6.97', firmwareVersion: null })
  })
  it('a harness-cli row with no hello since the release reads its old firmwareVersion as its CLI version', async () => {
    expect(await read({ chip: 'harness-cli', cliVersion: null, firmwareVersion: '0.6.95' })).toEqual({ cliVersion: '0.6.95', firmwareVersion: null })
  })
  it('a dial reads its firmware, and no CLI version', async () => {
    expect(await read({ chip: 'esp32s3', cliVersion: null, firmwareVersion: '0.2.8' })).toEqual({ cliVersion: null, firmwareVersion: '0.2.8' })
  })
  it('a row with no chip and no version reads neither', async () => {
    expect(await read({ chip: null, cliVersion: null, firmwareVersion: null })).toEqual({ cliVersion: null, firmwareVersion: null })
  })
})

// Harness Team accounts are gone (anh Dee, 2026-11-10): the picker never offers a Team account's machine, whose daemon stopped.
describe('machinesForUser', () => {
  it("leaves out a Harness Team account's machine", async () => {
    const row = { authMode: 'remote', billingStatus: 'not_required', createdAt: new Date('2026-01-01') }
    machineFindMany.mockResolvedValue([{ ...row, machineId: 'mac', name: 'Mac', sessionKind: 'computer' },
      { ...row, machineId: 'mac-team', name: 'Mac · Team', sessionKind: 'team' }, { ...row, machineId: 'older', name: 'Older' }])
    expect((await deviceService.machinesForUser('u1')).map(m => m.machineId)).toEqual(['mac', 'older'])
  })

  // Where its dials are kept (#5597): the device id the computer's own socket has, built from the row's owner, environment
  // and computer, so another account's socket on the same computer never counts. A machine with no computer has none.
  it("names each machine's computer by the device id its socket keeps its dials under", async () => {
    const row = { userId: 'u1', autonomousEnv: 'prod', authMode: 'remote', billingStatus: 'not_required', createdAt: new Date('2026-01-01') }
    machineFindMany.mockResolvedValue([{ ...row, machineId: 'mac', computerId: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA' },
      { ...row, machineId: 'cloud', authMode: 'managed' }, { ...row, machineId: 'odd', computerId: 'not-a-computer' }])
    expect((await deviceService.machinesForUser('u1')).map(m => [m.machineId, m.computerDeviceId])).toEqual([
      ['mac', computerDeviceId('u1', 'prod', 'a'.repeat(32))], ['cloud', null], ['odd', null],
    ])
  })
})

// A send-only lane (#5597, security recheck) has no device row, so nothing else bounds what it reads: never its owner's whole
// list. Its list is the machines it may send to, at most 16: a dial host's daemon is up, so its machine is among those seen
// last. A machine it sends to is read alone, by its id.
describe('what a send-only lane reads', () => {
  const row = { userId: 'u1', autonomousEnv: 'prod', authMode: 'remote', billingStatus: 'not_required', sessionKind: 'computer', name: 'Mac' }

  it('reads only as many machines as it asks for, those seen last', async () => {
    machineFindMany.mockResolvedValue([{ ...row, machineId: 'mac' }])
    expect((await deviceService.machinesForUser('u1', 'prod', 16)).map(m => m.machineId)).toEqual(['mac'])
    expect(machineFindMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: { lastSeenAt: 'desc' }, take: 16 }))
  })

  it('reads the one machine a frame is for by its id, its owner and its environment', async () => {
    machineFindFirst.mockResolvedValue({ ...row, machineId: 'mac' })
    expect(await deviceService.machineForUser('u1', 'mac', 'prod')).toMatchObject({ machineId: 'mac', name: 'Mac', remote: true })
    expect(machineFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { machineId: 'mac', userId: 'u1', autonomousEnv: 'prod' } }))
  })

  // A machine's API key is its data-plane credential: a list read on every lane's connect and list change never loads it.
  it("never loads a machine's API key", async () => {
    machineFindMany.mockResolvedValue([{ ...row, machineId: 'mac' }])
    machineFindFirst.mockResolvedValue({ ...row, machineId: 'mac' })
    await deviceService.machinesForUser('u1', 'prod', 16)
    await deviceService.machineForUser('u1', 'mac', 'prod')
    for (const [{ select }] of [...machineFindMany.mock.calls, ...machineFindFirst.mock.calls]) {
      expect(select).toEqual(expect.any(Object))
      expect(select).not.toHaveProperty('apiKey')
    }
  })

  it('finds no machine the list would leave out', async () => {
    machineFindFirst.mockResolvedValueOnce(null)
    expect(await deviceService.machineForUser('u1', 'theirs', 'prod')).toBeNull()
    machineFindFirst.mockResolvedValueOnce({ ...row, machineId: 'mac-team', sessionKind: 'team' })
    expect(await deviceService.machineForUser('u1', 'mac-team', 'prod')).toBeNull()
    machineFindFirst.mockResolvedValueOnce({ ...row, machineId: 'unpaid', authMode: 'managed', billingStatus: 'pending' })
    expect(await deviceService.machineForUser('u1', 'unpaid', 'prod')).toBeNull()
  })
})

describe('recordHello', () => {
  it('writes only the keys the device actually sent', async () => {
    // Firmware without the WiFi fields must not blank values a newer build already recorded.
    await deviceService.recordHello({ deviceId: 'dev-1', firmwareVersion: '0.2.9', chip: 'esp32s3' })

    expect(updateMany).toHaveBeenCalledWith({
      where: { deviceId: 'dev-1' },
      data: { firmwareVersion: '0.2.9', chip: 'esp32s3' },
    })
  })

  it('stores the CLI\'s version as cliVersion', async () => {
    await deviceService.recordHello({ deviceId: 'dev-1', cliVersion: '0.6.97', chip: 'harness-cli' })
    expect(updateMany).toHaveBeenCalledWith({ where: { deviceId: 'dev-1' }, data: { cliVersion: '0.6.97', chip: 'harness-cli' } })
  })

  it('drops rssi 0 — the firmware sentinel for unknown/disconnected', async () => {
    await deviceService.recordHello({ deviceId: 'dev-1', ssid: 'Home', rssi: 0 })

    expect(updateMany).toHaveBeenCalledWith({ where: { deviceId: 'dev-1' }, data: { ssid: 'Home' } })
  })

  it('stores a real negative rssi', async () => {
    await deviceService.recordHello({ deviceId: 'dev-1', rssi: -52 })
    expect(updateMany).toHaveBeenCalledWith({ where: { deviceId: 'dev-1' }, data: { rssi: -52 } })
  })

  it('does not touch the DB when the device reported nothing usable', async () => {
    await deviceService.recordHello({ deviceId: 'dev-1', cliVersion: null, firmwareVersion: null, chip: null })
    expect(updateMany).not.toHaveBeenCalled()
  })

  it('swallows a DB failure — this runs on the device socket hot path', async () => {
    updateMany.mockRejectedValue(new Error('mongo down'))
    await expect(deviceService.recordHello({ deviceId: 'dev-1', chip: 'esp32s3' })).resolves.toBeUndefined()
  })
})

describe('setActiveMachine', () => {
  it('persists the pointer', async () => {
    await deviceService.setActiveMachine('dev-1', 'h1')
    expect(updateMany).toHaveBeenCalledWith({ where: { deviceId: 'dev-1' }, data: { activeMachineId: 'h1' } })
  })

  it('persists an explicit null when the machine goes away', async () => {
    await deviceService.setActiveMachine('dev-1', null)
    expect(updateMany).toHaveBeenCalledWith({ where: { deviceId: 'dev-1' }, data: { activeMachineId: null } })
  })

  it('swallows a DB failure', async () => {
    updateMany.mockRejectedValue(new Error('mongo down'))
    await expect(deviceService.setActiveMachine('dev-1', 'h1')).resolves.toBeUndefined()
  })
})

describe('rename', () => {
  it('refuses a device that is not the caller-s', async () => {
    findFirst.mockResolvedValue(null)

    expect(await deviceService.rename('dev-1', 'someone-else', 'Kitchen')).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })

  it('scopes the lookup by userId, so ownership cannot be bypassed', async () => {
    findFirst.mockResolvedValue(device())
    update.mockResolvedValue(device({ name: 'Kitchen' }))

    await deviceService.rename('dev-1', 'u1', 'Kitchen')

    expect(findFirst).toHaveBeenCalledWith({ where: { deviceId: 'dev-1', userId: 'u1' } })
    expect(update).toHaveBeenCalledWith({ where: { id: 'row1' }, data: { name: 'Kitchen' } })
  })

  it('returns the renamed device with its live online state', async () => {
    findFirst.mockResolvedValue(device())
    update.mockResolvedValue(device({ name: 'Kitchen' }))
    getDevicePresence.mockResolvedValue(true)

    const row = await deviceService.rename('dev-1', 'u1', 'Kitchen')

    expect(row).toMatchObject({ name: 'Kitchen', online: true })
  })
})

describe('detailForUser', () => {
  it('is null for another user-s device', async () => {
    findFirst.mockResolvedValue(null)
    expect(await deviceService.detailForUser('dev-1', 'u2')).toBeNull()
  })
})

describe('resolveOrCreateForComputer', () => {
  const resolve = () => deviceService.resolveOrCreateForComputer('u1', 'prod', 'a'.repeat(32), 'laptop')

  const notFound = () => new Prisma.PrismaClientKnownRequestError('missing', { code: 'P2025', clientVersion: 'x' })

  beforeEach(() => {
    count.mockResolvedValue(0)
    consumeNewIdQuota.mockResolvedValue(true)
    create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => device(data))
    // Default: no row yet — the touch misses. A test that wants a known device overrides once.
    update.mockRejectedValueOnce(notFound())
    update.mockImplementation(async ({ where }: { where: { deviceId: string } }) => device({ deviceId: where.deviceId }))
  })

  it('a known device reconnects in one write, without touching the ceiling or the new-id quota', async () => {
    update.mockReset()
    update.mockResolvedValue(device())
    await resolve()
    expect(update).toHaveBeenCalledOnce()
    expect(count).not.toHaveBeenCalled()
    expect(consumeNewIdQuota).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('rethrows a touch failure that is not "no such row"', async () => {
    update.mockReset()
    update.mockRejectedValue(new Error('mongo down'))
    await expect(resolve()).rejects.toThrow('mongo down')
    expect(create).not.toHaveBeenCalled()
  })

  it('a new device spends one new-id and is created with a derived id', async () => {
    const row = await resolve()
    expect(consumeNewIdQuota).toHaveBeenCalledWith('device', 'u1')
    expect(create).toHaveBeenCalledOnce()
    expect(row.deviceId).toMatch(/^cmp-[0-9a-f]{24}$/)
  })

  // A revoke deletes the row and marks the computer, which refuses its send-only lane (#5597): pairing again ends that.
  it('a computer that pairs again is no longer revoked; a reconnect clears nothing', async () => {
    const row = await resolve()
    expect(clearDeviceRevoked).toHaveBeenCalledWith(computerDeviceId('u1', 'prod', 'a'.repeat(32)))
    expect(row.deviceId).toBe(computerDeviceId('u1', 'prod', 'a'.repeat(32)))
    clearDeviceRevoked.mockClear()
    await resolve()
    expect(clearDeviceRevoked).not.toHaveBeenCalled()
  })

  it('refuses a new device past the per-account ceiling with 409, before spending quota', async () => {
    count.mockResolvedValue(20)
    await expect(resolve()).rejects.toMatchObject({ statusCode: 409, code: 'TOO_MANY_DEVICES' })
    expect(consumeNewIdQuota).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a new device over the new-id rate with 429', async () => {
    consumeNewIdQuota.mockResolvedValue(false)
    await expect(resolve()).rejects.toMatchObject({ statusCode: 429, code: 'NEW_DEVICE_RATE_LIMITED' })
    expect(create).not.toHaveBeenCalled()
  })

  it('a lost create race converges on the winner\'s row', async () => {
    create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }))
    findUnique.mockResolvedValueOnce(null).mockResolvedValue({ userId: 'u1' })
    await resolve()
    expect(update).toHaveBeenCalledTimes(2) // the missed touch, then the converging one
  })

  // Review of #2159: the previous owner's open web sockets keep their own copy of the account's devices (lib/webWs.ts).
  it('a computer another account held moves to this one, and its previous owner is told it is gone', async () => {
    findUnique.mockResolvedValue({ userId: 'u0' })
    const row = await resolve()
    expect(row).toMatchObject({ userId: 'u1' })
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ userId: 'u1' }) }))
    expect(publishDeviceStatus).toHaveBeenCalledWith('u0', { deviceId: row.deviceId, online: false, removed: true })
    expect(create).not.toHaveBeenCalled()
  })

  it('a reconnect of the owner\'s own computer tells nobody', async () => {
    update.mockReset()
    update.mockResolvedValue(device())
    await resolve()
    expect(publishDeviceStatus).not.toHaveBeenCalled()
  })

  it('the reconnect write matches only the owner\'s own row', async () => {
    update.mockReset()
    update.mockResolvedValue(device())
    await resolve()
    expect(update.mock.calls[0]![0].where).toMatchObject({ userId: 'u1' })
  })
})

describe('revoke', () => {
  // #5597, security recheck: a revoke that cannot mark its computer would leave its send-only lane let in, with the row
  // that pairing again needs gone. It fails, and keeps the row, so the owner's retry marks it.
  it('keeps the device and fails when its computer cannot be marked revoked', async () => {
    findFirst.mockResolvedValue(device())
    deleteRow.mockResolvedValue({})
    machineFindMany.mockResolvedValue([])
    await expect(deviceService.revoke('dev-1', 'u1')).rejects.toThrow("Stream isn't writeable")
    expect(deleteRow).not.toHaveBeenCalled()
  })
})
