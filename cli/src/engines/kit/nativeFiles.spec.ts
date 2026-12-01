import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inChild } from '../../testing/inChild.js'
import { notAFile } from '../../testing/notAFile.js'
import { TRANSCRIPT_REPLACED } from './identityScan.js'

let dir = '', file = ''
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'native-files-')))
  file = join(dir, 't.jsonl')
})
afterEach(() => {
  chmodSync(file, 0o700) // A closed folder is removed only once it is open.
  rmSync(dir, { recursive: true, force: true })
})

/** What a reading of the file says, in a process of its own; `then` runs before it is opened. */
const said = (then = ''): unknown => {
  const run = inChild(`const { NativeFiles } = await src('engines/kit/nativeFiles.ts'), { notAFile } = await src('testing/notAFile.ts')
    const files = new NativeFiles(), answer = (run) => { try { run(); return 'read' } catch (error) { return error.message } }
    files.locate(args[0])
    ${then}
    say([answer(() => files.file(args[0])), answer(() => files.header(args[0], { maxBytes: 4096 }))])`, [file])
  expect(run, run.stderr).toMatchObject({ ended: true })
  return run.said
}

describe.skipIf(process.platform === 'win32')('a transcript that is not a regular file', () => {
  it.each<[string, (path: string) => void]>([
    ['other', (path) => notAFile(path)],
    ['folder', (path) => { mkdirSync(path) }],
    ['rejected', (path) => notAFile(path, 'rejected')],
    ['closed', (path) => notAFile(path, 'closed')],
    ['closed folder', (path) => { mkdirSync(path, { mode: 0 }) }],
  ])('is held in the words its agent shows: %s', (_, put) => {
    put(file)
    expect(said()).toEqual([TRANSCRIPT_REPLACED, TRANSCRIPT_REPLACED])
  })

  it('is held in the same words by what its open finds', () => {
    writeFileSync(file, '{}\n')
    expect(said('notAFile(args[0])')).toEqual([TRANSCRIPT_REPLACED, TRANSCRIPT_REPLACED])
  })

  // Root may open any file.
  it.skipIf(process.getuid?.() === 0)('is not a regular file nobody may open, which keeps its words', () => {
    writeFileSync(file, '{}\n')
    chmodSync(file, 0)
    const unread = 'Conversation identity is held: the binding file could not be read.'
    expect(said()).toEqual([unread, unread])
  })
})
