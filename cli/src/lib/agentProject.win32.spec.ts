/**
 * The reader's reuse of a folder's Git facts, with Windows paths: node:path is Windows' here, as on a Windows host, and
 * the drive is a stand-in whose folders a test lists. The `.git` it stamps is `C:\repo\.git`, never `…/.git` (#4938).
 */
import { describe, expect, it, vi } from 'vitest'
import type { AgentProject } from './agentProject.js'

vi.mock('node:path', async () => {
  const { win32 } = await vi.importActual<typeof import('node:path')>('node:path')
  return { ...win32, default: win32 }
})
/** The stand-in drive's folders; every other path is missing. */
const folders = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const stat = async (path: string) => {
    const ino = folders.indexOf(path) + 1
    if (!ino) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return { isDirectory: () => true, isFile: () => false, dev: 1, ino }
  }
  return { ...real, realpath: async (path: string) => path, stat }
})
const { createAgentProjectReader } = await import('./agentProject.js')

describe('a Windows folder whose Git read failed', () => {
  it('is read again at each refresh while a .git is there, and reused while none is', async () => {
    // A `.git` with no repository read is a Git process that failed (a timeout, an unreadable checkout), not a folder
    // that stays outside Git: its answer is never reused past the 15 s refresh.
    const notes = 'C:\\Users\\me\\notes', repo = 'C:\\Users\\me\\repo'
    folders.push(notes, repo, `${repo}\\.git`)
    const lookup = vi.fn(async (cwd: string): Promise<AgentProject> => ({ name: 'x', cwd, root: null, remote: null, branch: null }))
    const reader = createAgentProjectReader(lookup, async () => 'folder')
    for (const at of [0, 20_000, 40_000]) for (const cwd of [notes, repo]) await reader.read(cwd, at)
    expect(lookup.mock.calls.filter(([cwd]) => cwd === notes)).toHaveLength(2)
    expect(lookup.mock.calls.filter(([cwd]) => cwd === repo)).toHaveLength(3)
  })
})
