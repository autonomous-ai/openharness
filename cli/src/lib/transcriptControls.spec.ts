import * as fs from 'node:fs'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openTranscript } from '../engines/kit/transcriptOpen.js'
import { inChild } from '../testing/inChild.js'
import { inoHandle, LARGE_INO, NEAR_INO, withIno } from '../testing/largeFileId.js'
import { notAFile } from '../testing/notAFile.js'
import { errorKind } from './log.js'
import { recoveryBoundary, verifyTranscriptHandle } from './transcriptBoundary.js'
import { transcriptCloses, verifyCloses } from './transcriptControls.js'

// Spied below, so a stat answers a file id above 2^53 here too, where the system's own ids stay far below it.
vi.mock('node:fs', async original => ({ ...await original<object>() }))
const realFstat = fs.fstatSync, realLstat = fs.lstatSync

let dir = ''
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }) })

function transcript(): string {
  dir = mkdtempSync(join(tmpdir(), 'transcript-controls-'))
  const file = join(dir, 't.jsonl')
  writeFileSync(file, '{"a":1}\n')
  return file
}

/** Every descriptor's stat, and [file]'s by name, answer the inode [ino]. */
function answering(file: string, ino: bigint): void {
  vi.spyOn(fs, 'fstatSync').mockImplementation(((...args: unknown[]) =>
    withIno(Reflect.apply(realFstat, fs, args), ino)) as typeof fs.fstatSync)
  vi.spyOn(fs, 'lstatSync').mockImplementation(((path: fs.PathLike, ...rest: unknown[]) => {
    const info = Reflect.apply(realLstat, fs, [path, ...rest])
    return String(path) === file ? withIno(info, ino) : info
  }) as typeof fs.lstatSync)
}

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

it('keeps a close boundary whose transcript id is above 2^53 exactly, takes it and verifies it', () => {
  const file = transcript()
  answering(file, LARGE_INO)
  const boundary = recoveryBoundary(file)
  expect(boundary).toMatchObject({ inode: '10414574138342295', device: String(realLstat(file, { bigint: true }).dev) })
  const closes = JSON.parse(JSON.stringify([{ offset: boundary.offset, reason: 'cancel', boundary }]))
  expect(transcriptCloses(closes)).toBe(true)
  expect(() => verifyCloses(file, closes)).not.toThrow()
})

it('does not verify a close against another file of the same bytes whose id differs only past 2^53', () => {
  const file = transcript()
  answering(file, LARGE_INO)
  const boundary = recoveryBoundary(file)
  answering(file, NEAR_INO)
  let thrown: unknown
  try { verifyCloses(file, [{ offset: boundary.offset, reason: 'cancel', boundary }]) } catch (error) { thrown = error }
  expect(errorKind(thrown)).toBe('ENGINE_CONTROL_BOUNDARY_CHANGED')
})

it.each(['mtimeNs', 'ctimeNs'] as const)('refuses a boundary whose transcript changed within the millisecond it was read (%s)', time => {
  const file = transcript()
  let bigints = 0
  vi.spyOn(fs, 'fstatSync').mockImplementation(((...args: unknown[]) => {
    const info = Reflect.apply(realFstat, fs, args) as fs.BigIntStats
    if (typeof info.ino !== 'bigint' || ++bigints < 2) return info
    // Its second read, 1 µs on in the same millisecond: a bigint stat's mtimeMs and ctimeMs drop that fraction.
    const ns = info[time], within = (ns % 1_000_000n + 1_000n) % 1_000_000n
    return Object.setPrototypeOf({ ...info, [time]: ns - ns % 1_000_000n + within }, Object.getPrototypeOf(info))
  }) as typeof fs.fstatSync)
  expect(() => recoveryBoundary(file)).toThrow('the transcript changed while its boundary was read')
})

it('takes boundary ids of up to 20 decimal digits, and refuses numbers, other text and 21 digits', () => {
  const at = (device: unknown, inode: unknown) =>
    transcriptCloses([{ offset: 1, reason: 'cancel', boundary: { offset: 1, device, inode, digest: 'a'.repeat(64) } }])
  expect(at('1962730360', '10414574138342295')).toBe(true)
  expect(at('0', '1'.repeat(20))).toBe(true)
  for (const [device, inode] of [[1962730360, '1'], ['1', 10414574138342296], ['1.5', '1'], ['1', '-1'], ['1', ''],
    ['1', ' 1'], ['1', '0x1f'], ['1', '1'.repeat(21)]]) {
    expect(at(device, inode)).toBe(false)
  }
})

it('verifies a handle against a boundary whose id is above 2^53, and refuses one whose id differs only past it', async () => {
  const file = transcript(), device = String(realLstat(file, { bigint: true }).dev)
  const handle = inoHandle(await openTranscript(file), LARGE_INO)
  try {
    await expect(verifyTranscriptHandle(handle, { device, inode: '10414574138342295' })).resolves.toBeUndefined()
    await expect(verifyTranscriptHandle(handle, { device, inode: '10414574138342297' }))
      .rejects.toMatchObject({ code: 'ENGINE_CONTROL_BOUNDARY_CHANGED' })
  } finally { await handle.close() }
})
