import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  pushDeviceRevoked: vi.fn(), publishDeviceControl: vi.fn(), publishDeviceStatus: vi.fn(),
  findFirst: vi.fn(), deleteRow: vi.fn(), machineFindMany: vi.fn(),
  // The computers a revoke marked, as Redis holds them: a pairing again clears its own.
  marked: new Set<string>(),
}))
// The real revoke, on its rows: where the mark lands among its steps is what a pairing again can race.
vi.mock('../services/index.js', async () => ({
  deviceService: (await vi.importActual<typeof import('../services/DeviceService.js')>('../services/DeviceService.js')).deviceService,
}))
vi.mock('./prisma.js', () => ({
  prisma: { deviceBinding: { findFirst: m.findFirst, delete: m.deleteRow }, machine: { findMany: m.machineFindMany } },
  machineAlive: {},
}))
vi.mock('./hub.js', () => ({ pushDeviceRevoked: m.pushDeviceRevoked }))
vi.mock('./bus.js', () => ({
  publishDeviceControl: m.publishDeviceControl, publishDeviceStatus: m.publishDeviceStatus,
  markDeviceRevoked: vi.fn(async (deviceId: string) => { m.marked.add(deviceId) }),
  clearDeviceRevoked: vi.fn(async (deviceId: string) => { m.marked.delete(deviceId) }),
}))
vi.mock('../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { revokeDeviceForUser } from './deviceRevoke.js'
import { clearDeviceRevoked, markDeviceRevoked } from './bus.js'

beforeEach(() => {
  vi.clearAllMocks()
  m.marked.clear()
  m.publishDeviceControl.mockResolvedValue(1)
  m.publishDeviceStatus.mockResolvedValue(1)
  m.findFirst.mockImplementation(async ({ where }: { where: { deviceId: string; userId: string } }) =>
    where.userId === 'owner' ? { id: 'row-1', deviceId: where.deviceId, userId: 'owner' } : null)
  m.deleteRow.mockResolvedValue({})
  m.machineFindMany.mockResolvedValue([{ machineId: 'mac', billingStatus: 'not_required' }])
})

describe('revoking a device', () => {
  // The owner's open web sockets keep their own copy of the account's devices (lib/webWs.ts): this is what drops it.
  it('tells the owner\'s web sockets the device is gone', async () => {
    await expect(revokeDeviceForUser('dial', 'owner')).resolves.toBe(true)
    expect(m.publishDeviceStatus).toHaveBeenCalledWith('owner', { deviceId: 'dial', online: false, removed: true })
  })

  it('tells nobody about a device that is not the caller\'s', async () => {
    await expect(revokeDeviceForUser('dial', 'someone-else')).resolves.toBe(false)
    expect(m.publishDeviceStatus).not.toHaveBeenCalled()
    expect(m.publishDeviceControl).not.toHaveBeenCalled()
    expect(markDeviceRevoked).not.toHaveBeenCalled()
  })

  // A send-only lane (#5597) has no device row for the delete to forget: the mark is what refuses its computer a new one.
  // Made before the control publish, so a lane that subscribes meanwhile and misses the publish still reads it.
  it('marks its computer revoked before it tells the computer\'s sockets', async () => {
    await revokeDeviceForUser('dial', 'owner')
    expect(m.marked.has('dial')).toBe(true)
    expect(vi.mocked(markDeviceRevoked).mock.invocationCallOrder[0]).toBeLessThan(m.publishDeviceControl.mock.invocationCallOrder[0]!)
  })

  // The computer's full socket pairs again as soon as its row is gone, which makes the row again and clears the mark
  // (DeviceService.resolveOrCreateForComputer). A mark that landed after that would refuse a paired computer's lane.
  it('leaves a computer that pairs again during the revoke unmarked', async () => {
    m.machineFindMany.mockImplementation(async () => {
      await clearDeviceRevoked('dial')
      return [{ machineId: 'mac', billingStatus: 'not_required' }]
    })
    await expect(revokeDeviceForUser('dial', 'owner')).resolves.toBe(true)
    expect(m.marked.has('dial')).toBe(false)
  })
})
