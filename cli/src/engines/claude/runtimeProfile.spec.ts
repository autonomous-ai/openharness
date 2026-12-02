import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { env } from '../../config/env.js'
import type { RuntimeSession } from '../facets/runtime.js'
import { runtime } from './runtimeProfile.js'

/** Folders the folder check says do not answer (lib/folderCheck.ts), and every file read: the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const read = vi.hoisted((): string[] => [])
vi.mock('../../lib/folderCheck.js', async (real) => {
  const actual = await real<typeof import('../../lib/folderCheck.js')>()
  return { ...actual, checkFolder: async (path: string) => dead.has(path) ? 'not-answering' as const : actual.checkFolder(path) }
})
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  return { ...actual, readFile: (path: string, ...rest: never[]) => { read.push(String(path)); return actual.readFile(path, ...rest) } }
})

describe('Claude Code\'s configured effort', () => {
  it('reads no settings of a folder on a computer that does not answer (Windows)', async () => {
    // Read at every Claude Code transcript's attach, from the start's on: on Windows in the core's process, where a read
    // of a share whose computer does not answer holds a pool thread for 43 s (lib/folderCheck.ts).
    dead.add('//192.0.2.1/x/p')
    const session = {
      agentId: 'a1', sessionId: 's1', engine: 'claude', model: null, cliVersion: '2.1.212', cwd: '//192.0.2.1/x/p',
      transcriptPath: join(env.CLAUDE_PROJECTS_DIR, 'p', 's1.jsonl'),
    } as RuntimeSession
    expect(await runtime.configuredEffort!(session)).toBe('auto')
    expect(read.filter((path) => path.includes('192.0.2.1'))).toEqual([])
    expect(read).toContain(join(dirname(env.CLAUDE_PROJECTS_DIR), 'settings.json'))
  })
})
