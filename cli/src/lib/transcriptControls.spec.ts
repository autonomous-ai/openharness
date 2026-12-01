import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { inChild } from '../testing/inChild.js'
import { notAFile } from '../testing/notAFile.js'
import { errorKind } from './log.js'
import { recoveryBoundary } from './transcriptBoundary.js'
import { verifyCloses } from './transcriptControls.js'

let dir = ''
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

it('names a close whose boundary the transcript no longer matches by its code, for the log', () => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-controls-'))
  const file = join(dir, 't.jsonl')
  writeFileSync(file, '{"a":1}\n')
  const boundary = recoveryBoundary(file)
  writeFileSync(file, '{"b":2}\n')
  let thrown: unknown
  try { verifyCloses(file, [{ offset: boundary.offset, reason: 'cancel', boundary }]) } catch (error) { thrown = error }
  expect(errorKind(thrown)).toBe('ENGINE_CONTROL_BOUNDARY_CHANGED')
})

it.skipIf(process.platform === 'win32')('a transcript that is not a regular file is refused, not told as a moved boundary', () => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-controls-'))
  const file = join(dir, 't.jsonl')
  writeFileSync(file, '{"a":1}\n')
  const boundary = recoveryBoundary(file)
  notAFile(file)
  const run = inChild(`const { recoveryBoundary } = await src('lib/transcriptBoundary.ts'), { verifyCloses } = await src('lib/transcriptControls.ts')
    const boundary = JSON.parse(args[1])
    say([await within(() => recoveryBoundary(args[0])), await within(() => verifyCloses(args[0], [{ offset: boundary.offset, reason: 'cancel', boundary }]))])`,
  [file, JSON.stringify(boundary)])
  expect(run).toMatchObject({ ended: true, said: [{ code: 'ENGINE_TRANSCRIPT_REFUSED' }, { code: 'ENGINE_TRANSCRIPT_REFUSED' }] })
})

it.skipIf(process.platform === 'win32')('a link at the transcript\'s name keeps no boundary, as today', () => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-controls-'))
  const file = join(dir, 't.jsonl'), link = join(dir, 'link.jsonl')
  writeFileSync(file, '{"a":1}\n')
  symlinkSync(file, link)
  expect(() => recoveryBoundary(link)).toThrow()
})
