import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { FOLDER_NOT_ANSWERING } from '../lib/workspaceCheck.js'
import { snapshotArtifacts } from './artifacts.js'

/** Computers that do not answer, every folder on them as the folder check says (lib/folderCheck.ts), and every path a
 *  file call is made on: the rest is the real one. */
const dead = vi.hoisted(() => new Set<string>())
const asked = vi.hoisted((): string[] => [])
vi.mock('../lib/folderCheck.js', async (real) => {
  const actual = await real<typeof import('../lib/folderCheck.js')>()
  const answer = (check: (path: string) => Promise<'folder' | 'missing' | 'not-answering'>) =>
    async (path: string) => [...dead].some((host) => path.includes(host)) ? 'not-answering' as const : check(path)
  return { ...actual, checkFolder: answer(actual.checkFolder), checkFolderAgain: answer(actual.checkFolderAgain) }
})
vi.mock('node:fs/promises', async (real) => {
  const actual = await real<typeof import('node:fs/promises')>()
  const counted = <T extends (path: never, ...rest: never[]) => unknown>(call: T) =>
    ((path: string, ...rest: never[]) => { asked.push(String(path)); return call(path as never, ...rest) }) as unknown as T
  return { ...actual, realpath: counted(actual.realpath), stat: counted(actual.stat), copyFile: counted(actual.copyFile) }
})

it('saves nothing from a workspace on a computer that does not answer (Windows), with no call on it', async () => {
  // A worker's finish: on Windows in the core's process, where a call on a share whose computer does not answer holds a
  // pool thread for 43 s. Refused with the code a workspace that cannot be read gets today (orchestrator/wire.ts): no
  // client knows another.
  const destination = mkdtempSync(join(tmpdir(), 'artifacts-'))
  dead.add('192.0.2.1')
  try {
    await expect(snapshotArtifacts('//192.0.2.1/x/p', join(destination, 'staging'), ['render.png']))
      .rejects.toMatchObject({ code: 'ORCHESTRATOR_FAILED', message: FOLDER_NOT_ANSWERING })
    expect(asked.filter((path) => path.includes('192.0.2.1'))).toEqual([])
  } finally {
    dead.clear()
    rmSync(destination, { recursive: true, force: true })
  }
})
