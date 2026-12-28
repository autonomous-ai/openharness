import { afterEach, beforeEach, expect, it, vi } from 'vitest'
const db = vi.hoisted(() => ({ productUsagePreference: { findUnique: vi.fn() } }))
vi.mock('./prisma.js', () => ({ prisma: db, machineAlive: {} }))

// The backend's own switch as the environment sets it, apart from the person's (accountUsage.ts).
beforeEach(() => { vi.resetModules(); db.productUsagePreference.findUnique.mockReset().mockResolvedValue({ enabled: false, revision: 4 }) })
afterEach(() => { vi.unstubAllEnvs() })
const send = async (value: string | undefined) => {
  vi.stubEnv('DATABASE_URL', 'mongodb://127.0.0.1/none')
  vi.stubEnv('HARNESS_CREDENTIAL_ENCRYPTION_KEY', Buffer.alloc(32).toString('base64'))
  vi.stubEnv('ACCOUNT_USAGE_ON', value)
  return (await import('./accountUsage.js')).acceptAccountDays('account', { revision: 4, machineId: 'computer', days: [] })
}

it.each([['not set', undefined], ['false', 'false'], ['anything else', '1']])('ACCOUNT_USAGE_ON %s refuses every send before a read', async (_, value) => {
  expect(await send(value)).toEqual({ accepted: false, reason: 'OFF' })
  expect(db.productUsagePreference.findUnique).not.toHaveBeenCalled()
})

it('ACCOUNT_USAGE_ON=true leaves it to the person\'s own choice', async () => {
  expect(await send('true')).toEqual({ accepted: false, reason: 'CHOICE_CHANGED', enabled: false, revision: 4 })
})

it.each([['not set', undefined, []], ['empty', ' , ', []], ['two', ' aaaaaaaaaaaaaaaaaaaaaaaa,bbbbbbbbbbbbbbbbbbbbbbbb ', ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb']]])('ACCOUNT_USAGE_READERS %s names who may read by account', async (_, value, readers) => {
  vi.stubEnv('DATABASE_URL', 'mongodb://127.0.0.1/none')
  vi.stubEnv('HARNESS_CREDENTIAL_ENCRYPTION_KEY', Buffer.alloc(32).toString('base64'))
  vi.stubEnv('ACCOUNT_USAGE_READERS', value)
  expect([...(await import('../config/env.js')).env.ACCOUNT_USAGE_READERS]).toEqual(readers)
})
