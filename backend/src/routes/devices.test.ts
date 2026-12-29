import { beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify, { type FastifyInstance } from 'fastify'

const m = vi.hoisted(() => ({ findFirst: vi.fn(), deleteRow: vi.fn(), machineFindMany: vi.fn(), pushDeviceRevoked: vi.fn() }))

// The real revoke, its route and its bus. Redis refuses every command in the unit runner (noRedis.test-support.ts):
// a Redis outage.
vi.mock('../services/index.js', async () => ({
  deviceService: (await vi.importActual<typeof import('../services/DeviceService.js')>('../services/DeviceService.js')).deviceService,
}))
vi.mock('../lib/prisma.js', () => ({
  prisma: { deviceBinding: { findFirst: m.findFirst, delete: m.deleteRow }, machine: { findMany: m.machineFindMany } },
  machineAlive: {},
}))
vi.mock('../lib/hub.js', () => ({ pushDeviceRevoked: m.pushDeviceRevoked }))
vi.mock('../utils/logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { deviceRoutes } from './devices.js'
import { errorHandler } from '../middlewares/errorHandler.js'

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false })
  app.setErrorHandler(errorHandler)
  app.addHook('onRequest', async (req) => { req.user = { sub: 'owner' } as typeof req.user })
  await app.register(deviceRoutes)
  await app.ready()
  return app
}

beforeEach(() => {
  vi.clearAllMocks()
  m.findFirst.mockResolvedValue({ id: 'row-1', deviceId: 'dial', userId: 'owner' })
  m.deleteRow.mockResolvedValue({})
  m.machineFindMany.mockResolvedValue([])
})

describe('forgetting a device', () => {
  // #5597, security recheck: with no revoke mark its computer's send-only lane is let in, so the device is kept and the
  // owner told to try again: a 5xx, never a 404 that reads as done.
  it('answers a server error and keeps the device while its computer cannot be marked revoked', async () => {
    const app = await buildApp()
    const res = await app.inject({ method: 'DELETE', url: '/api/devices/dial' })
    expect(res.statusCode).toBeGreaterThanOrEqual(500)
    expect(m.deleteRow).not.toHaveBeenCalled()
    expect(m.pushDeviceRevoked).not.toHaveBeenCalled()
    await app.close()
  })
})
