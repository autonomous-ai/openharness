import { describe, expect, it, vi } from 'vitest'
import { nameBranchAfterSession } from './branchNaming.js'

/** Every call on a folder, by path: none may reach a computer that does not answer. */
const asked = vi.hoisted((): string[] => [])
vi.mock('./folderCheck.js', async (real) => ({ ...await real<object>(), checkFolder: async () => 'not-answering' as const }))
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  return {
    ...actual,
    realpath: (path: string) => { asked.push(path); return actual.realpath(path) },
    stat: (path: string) => { asked.push(path); return actual.stat(path) },
  }
})

describe('a branch named after its session', () => {
  it('is not asked of a folder on a computer that does not answer (Windows), and says so', async () => {
    // Asked for every named agent at once: on Windows each call on such a folder holds a pool thread of the core's
    // for 43 s (lib/folderCheck.ts). Not asked is no answer: the caller asks again later.
    expect(await nameBranchAfterSession('//192.0.2.1/x/p', 'Fix the login page')).toBeUndefined()
    expect(asked).toEqual([])
  })
})
