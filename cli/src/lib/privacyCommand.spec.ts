import { beforeEach, expect, it, vi } from 'vitest'
const deps = vi.hoisted(() => ({ controlPlaneAuth: vi.fn(), requestJson: vi.fn() }))
vi.mock('./controlPlane.js', () => deps)
import { privacyCommand } from './privacyCommand.js'
beforeEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); deps.controlPlaneAuth.mockResolvedValue({ headers: { authorization: 'fixture' } }); deps.requestJson.mockResolvedValue({ enabled: false, revision: 1 }) })
it('reads or writes the account preference, without putting credentials in output', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await privacyCommand('off', true)
  expect(deps.requestJson).toHaveBeenCalledWith('POST', '/api/product-usage/settings', { enabled: false }, { authorization: 'fixture' })
  expect(log).toHaveBeenCalledWith('{"enabled":false,"revision":1}')
  await privacyCommand()
  expect(deps.requestJson).toHaveBeenLastCalledWith('GET', '/api/product-usage/settings', undefined, { authorization: 'fixture' })
})
it('rejects unknown commands before reading credentials', async () => {
  await expect(privacyCommand('force')).rejects.toThrow('Usage:')
  expect(deps.controlPlaneAuth).not.toHaveBeenCalled()
})
it('says while sharing is on that the counts are kept with the account, and nothing of it when off', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const printed = async (action: string, enabled: boolean, json = false) => {
    log.mockClear()
    deps.requestJson.mockResolvedValue({ enabled, revision: 1 })
    await privacyCommand(action, json)
    return log.mock.calls.map(([line]) => line).join('\n')
  }
  const on = 'Share product usage data: on (all computers on this account).\n'
    + 'If you have had a dial, daily counts of it and of your agents are kept with your account for 10 weeks, '
    + 'and the first and last day it was connected for 13 months. '
    + 'A few people at Autonomous can read them, and each reading is logged.'
  const off = 'Share product usage data: off (all computers on this account).'
  expect(await printed('status', true)).toBe(on)
  expect(await printed('on', true)).toBe(on)
  expect(await printed('status', false)).toBe(off)
  expect(await printed('off', false)).toBe(off)
  expect(await printed('status', true, true)).toBe('{"enabled":true,"revision":1}')
})
