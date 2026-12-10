import { homedir, userInfo } from 'node:os'
import { describe, expect, it } from 'vitest'
import { accountHome, envHome, followsEnvHome } from './accountHome.js'

// #5070: on Windows the home is the account's profile, not USERPROFILE, except in a run from source or a test build.
describe('the account\'s home', () => {
  it('is the token\'s profile on Windows, and os.homedir() where it follows the environment or off Windows', () => {
    expect(accountHome('win32', false)).toBe(userInfo().homedir)
    // Asked once: the token's profile is the process's for its life, and the second answer is the first's.
    expect(accountHome('win32', false)).toBe(userInfo().homedir)
    expect(accountHome('win32', true)).toBe(homedir())
    expect(accountHome('darwin', false)).toBe(homedir())
  })

  it('follows the environment in a run from source or a bundle built for tests, never in a release bundle', () => {
    expect(followsEnvHome('file:///x/src/lib/accountHome.ts', undefined)).toBe(true)
    expect(followsEnvHome('file:///x/dist/cli.js', true)).toBe(true)
    expect(followsEnvHome('file:///x/dist/cli.js', undefined)).toBe(false)
  })

  it('is the environment\'s HOME off Windows, and the account\'s on Windows, whatever HOME says', () => {
    expect(envHome({ HOME: '/elsewhere' }, 'linux')).toBe('/elsewhere')
    expect(envHome({}, 'linux')).toBe(homedir())
    expect(envHome({ HOME: '\\\\host\\share' }, 'win32')).toBe(accountHome('win32'))
  })
})
