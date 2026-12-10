import { describe, expect, it, vi } from 'vitest'

// Windows keeps no profile for this account (a service account, a profile being made): userInfo throws.
vi.mock('node:os', async (original) => ({
  ...await original<typeof import('node:os')>(),
  userInfo: () => { throw Object.assign(new Error('uv_os_get_passwd returned ENOENT'), { code: 'ENOENT' }) },
}))

describe('the account\'s home with no profile', () => {
  it('is a NoAccountProfile, which a start says in one line (config/loadEnv.ts)', async () => {
    const { accountHome, NoAccountProfile } = await import('./harnessHome.js')
    expect(() => accountHome('win32', false)).toThrow(NoAccountProfile)
    expect(() => accountHome('win32', false)).toThrow('Windows has no profile for this account.')
  })
})
