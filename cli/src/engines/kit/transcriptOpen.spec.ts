import { chmodSync, closeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { inChild } from '../../testing/inChild.js'
import { notAFile } from '../../testing/notAFile.js'
import { openTranscript, openTranscriptSync, rethrowRefused, TranscriptRefused, transcriptRealpath, transcriptStat, windowsShape } from './transcriptOpen.js'

const posix = process.platform !== 'win32'
let dir = '', file = '', missing = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-open-'))
  file = join(dir, 't.jsonl')
  missing = join(dir, 'missing.jsonl')
  writeFileSync(file, 'one\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const read = async (path: string, platform?: NodeJS.Platform): Promise<string> => {
  const handle = await openTranscript(path, platform)
  try { return await handle.readFile('utf8') } finally { await handle.close() }
}
const readSync = (path: string, options?: Parameters<typeof openTranscriptSync>[1]): string => {
  const fd = openTranscriptSync(path, options)
  try { return readFileSync(fd, 'utf8') } finally { closeSync(fd) }
}

it('a regular file reads, through a link too, as today', async () => {
  const link = join(dir, 'link.jsonl')
  if (posix) symlinkSync(file, link) // On Windows making one takes a right of its own.
  for (const path of posix ? [file, link] : [file]) {
    expect(await read(path)).toBe('one\n')
    expect(readSync(path)).toBe('one\n')
    expect((await transcriptStat(path)).size).toBe(4)
    expect((await transcriptStat(path, process.platform, { bigint: true })).size).toBe(4n)
  }
})

it('an empty regular file is read like any other, and never refused', async () => {
  writeFileSync(file, '')
  expect(await read(file)).toBe('')
  expect(readSync(file)).toBe('')
  expect((await transcriptStat(file)).size).toBe(0)
})

it('a transcript that is missing is ENOENT', async () => {
  await expect(openTranscript(missing)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(() => openTranscriptSync(missing)).toThrow(expect.objectContaining({ code: 'ENOENT' }))
  await expect(transcriptStat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
})

it.skipIf(!posix)('a transcript whose folder is a file is ENOTDIR', async () => {
  await expect(openTranscript(join(file, 't.jsonl'))).rejects.toMatchObject({ code: 'ENOTDIR' })
  expect(() => openTranscriptSync(join(file, 't.jsonl'))).toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
})

// Root may open any file.
it.skipIf(!posix || process.getuid?.() === 0)('a regular file nobody may open is the open\'s own error, never refused', async () => {
  chmodSync(file, 0)
  await expect(openTranscript(file)).rejects.toMatchObject({ code: 'EACCES', syscall: 'open' })
  expect(() => openTranscriptSync(file)).toThrow(expect.objectContaining({ code: 'EACCES', syscall: 'open' }))
  expect((await transcriptStat(file)).size).toBe(4)
})

it.skipIf(!posix).each<[string, (path: string) => void]>([
  ['other', (path) => notAFile(path)],
  ['linked', (path) => { notAFile(`${path}.to`); symlinkSync(`${path}.to`, path) }],
  ['folder', (path) => { mkdirSync(path) }],
  ['device', (path) => symlinkSync('/dev/null', path)],
  ['rejected', (path) => notAFile(path, 'rejected')],
  ['rejected and linked', (path) => { notAFile(`${path}.to`, 'rejected'); symlinkSync(`${path}.to`, path) }],
  ['closed', (path) => notAFile(path, 'closed')],
  ['closed folder', (path) => { mkdirSync(path, { mode: 0 }) }],
])('a transcript that is not a regular file is refused: %s', (name, put) => {
  put(join(dir, name))
  const run = inChild(`const { openTranscript, openTranscriptSync, transcriptStat } = await src('engines/kit/transcriptOpen.ts')
    const sync = () => { const t = performance.now(); try { openTranscriptSync(args[0]); return 'opened' } catch (e) { return { code: e.code, message: e.message, why: e.why, ms: performance.now() - t } } }
    say([await within(() => openTranscript(args[0])), await within(() => transcriptStat(args[0])), sync()])`,
  [join(dir, name)])
  if (name === 'closed folder') chmodSync(join(dir, name), 0o700) // To be removed.
  expect(run).toMatchObject({ ended: true, said: [{ code: 'ENGINE_TRANSCRIPT_REFUSED' }, { code: 'ENGINE_TRANSCRIPT_REFUSED' },
    { code: 'ENGINE_TRANSCRIPT_REFUSED', message: 'ENGINE_TRANSCRIPT_REFUSED', why: 'not-a-file' }] })
  expect(run.said[2].ms).toBeLessThan(1_000)
})

it.skipIf(!posix)('a refused descriptor is closed', () => {
  notAFile(join(dir, 'other'))
  // Counted by what they lead to: the number a new descriptor gets also depends on what the process itself holds open just
  // then (#6062).
  const run = inChild(`const { openTranscript, openTranscriptSync } = await src('engines/kit/transcriptOpen.ts'), fs = await import('node:fs')
    const { dev, ino } = fs.statSync(args[0])
    const open = () => Array.from({ length: 256 }, (_, fd) => { try { return fs.fstatSync(fd) } catch {} }).filter((at) => at?.dev === dev && at.ino === ino).length
    const kept = fs.openSync(args[0], fs.constants.O_RDONLY | fs.constants.O_NONBLOCK), held = open(); fs.closeSync(kept)
    for (let i = 0; i < 20; i++) { try { openTranscriptSync(args[0]) } catch {} await openTranscript(args[0]).catch(() => {}) }
    say({ held, left: open() })`, [join(dir, 'other')])
  expect(run).toMatchObject({ ended: true, said: { held: 1, left: 0 } })
})

it.skipIf(!posix)('a refused descriptor that does not close is refused all the same', () => {
  notAFile(join(dir, 'other'))
  const run = inChild(`const { openTranscript, openTranscriptSync } = await src('engines/kit/transcriptOpen.ts')
    const fs = (await import('node:fs')).default, { syncBuiltinESMExports } = await import('node:module')
    const open = fs.promises.open, notClosed = () => { closes++; throw new Error('not closed') }
    let closes = 0
    fs.promises.open = async (...given) => Object.assign(await open(...given), { close: async () => notClosed() })
    fs.closeSync = notClosed
    syncBuiltinESMExports()
    say({ opens: [await within(() => openTranscript(args[0])), await within(() => openTranscriptSync(args[0]))], closes })`, [join(dir, 'other')])
  const refused = { code: 'ENGINE_TRANSCRIPT_REFUSED' }
  expect(run).toMatchObject({ ended: true, said: { opens: [refused, refused], closes: 2 } })
})

// Not there on POSIX: an open would say ENOENT, so a refusal says nothing was opened.
it.each([
  ['a device', '\\\\.\\pipe\\x'],
  ['a device, its slashes the other way', '//./pipe/x'],
  ['a device, with a drive', '\\\\.\\C:\\t.jsonl'],
  ['a device, with a drive and a step up', '\\\\?\\C:\\..\\t.jsonl'],
  ['a device, with a drive and a step up, its slashes the other way', '//?/c:/a/../../t.jsonl'],
  ['a device, with a drive and no folder', '\\\\?\\C:'],
  ['a device, with its root', '\\\\?\\GLOBALROOT\\t.jsonl'],
  ['a device, with its name', '\\\\?\\pipe\\x'],
  ['a device, with a share', '\\\\?\\UNC\\server\\share\\t.jsonl'],
  ['a device, with a computer in full', '\\\\?\\UNC\\server\\pipe\\x'],
  ['a device, with a computer', '\\\\server\\pipe\\x'],
  ['a device, with a computer, its slashes the other way', '//server/PIPE/x'],
  ['a device, with a computer and slashes of both kinds', '\\/server/\\Pipe/x'],
  ['a device, with a computer and its IPC$', '\\\\server\\IPC$\\x'],
  ['a device, with a computer and its IPC$, its slashes the other way', '//server/ipc$/x'],
  ['a device, with a computer and its IPC$ and slashes of both kinds', '\\/server/\\Ipc$/x'],
  ['a device, with a computer and its IPC$ in full', '\\\\?\\UNC\\server\\IPC$\\x'],
  ['a device, with a computer and its mailslot', '\\\\server\\mailslot\\x'],
  ['a device, with a computer and its mailslot, its slashes the other way', '//server/MAILSLOT/x'],
  ['a device, with a computer and its mailslot and slashes of both kinds', '\\/server/\\Mailslot/x'],
  ['a device, with a computer and its mailslot in full', '\\\\?\\UNC\\server\\mailslot\\x'],
  ['a device, with what its computer is reached through', '\\\\;name\\server\\pipe\\x'],
  ['a device, with what its computer is reached through, its slashes the other way', '//;name/server/IPC$/x'],
  ['a stream', 'C:\\t.jsonl:stream'],
  ['a stream that has folders', 'C:/d:/t.jsonl'],
  ['a stream with no drive', 't.jsonl:stream'],
  ['a stream on a drive in full', '\\\\?\\C:\\t.jsonl:stream'],
  ['a stream on a drive in full, its slashes the other way', '//?/c:/t.jsonl:stream'],
  ['a stream on a share', '\\\\server\\share\\t.jsonl:stream'],
])('on Windows %s is refused before anything is opened', async (_, path) => {
  await expect(openTranscript(path, 'win32')).rejects.toBeInstanceOf(TranscriptRefused)
  await expect(transcriptStat(path, 'win32')).rejects.toBeInstanceOf(TranscriptRefused)
  await expect(transcriptRealpath(path, 'win32')).rejects.toBeInstanceOf(TranscriptRefused)
  expect(() => openTranscriptSync(path, { platform: 'win32' })).toThrow(TranscriptRefused)
  expect(() => openTranscriptSync(path, { platform: 'win32', share: true })).toThrow(TranscriptRefused)
})

it.each([
  ['a share', '\\\\server\\share\\t.jsonl'],
  ['a share, its slashes the other way', '//server/share/t.jsonl'],
])('on Windows the sync open refuses %s before anything is opened', (_, path) => {
  expect(() => openTranscriptSync(path, { platform: 'win32' })).toThrow(TranscriptRefused)
})

it('on Windows what a path names is told by its shape, and elsewhere nothing is', () => {
  const shapes = (paths: string[], platform: NodeJS.Platform = 'win32') => paths.map((path) => windowsShape(path, platform))
  const drives = ['C:\\pipe\\t.jsonl', 'c:/t.jsonl', '\\\\?\\C:\\t.jsonl', '//?/c:/t.jsonl', '\\\\?\\C:\\server\\pipe\\t.jsonl',
    'C:\\IPC$\\t.jsonl', 'C:\\mailslot\\t.jsonl', '\\\\?\\C:\\server\\IPC$\\t.jsonl', '\\\\?\\C:\\server\\mailslot\\t.jsonl']
  const shares = ['\\\\server\\share\\t.jsonl', '//server/share/pipe/t.jsonl', '\\\\server\\pipes\\t.jsonl', '\\\\pipe\\share\\t.jsonl',
    '\\\\server\\ipc\\t.jsonl', '\\\\server\\IPC$x\\t.jsonl', '\\\\server\\xIPC$\\t.jsonl', '\\\\server\\mailslots\\t.jsonl',
    '\\\\server\\share\\IPC$\\t.jsonl', '\\\\server\\share\\mailslot\\t.jsonl', '\\\\IPC$\\share\\t.jsonl', '\\\\mailslot\\share\\t.jsonl',
    '\\\\server\\;share\\t.jsonl', '\\\\server;name\\share\\t.jsonl']
  const devices = ['\\\\server\\pipe\\x', '//SERVER/Pipe/x', '\\\\server\\pipe', '\\\\?\\UNC\\server\\pipe\\x', '\\\\?\\UNC\\server\\share\\x',
    '\\\\server\\IPC$\\x', '//SERVER/ipc$/x', '\\\\server\\IPC$', '\\\\127.0.0.1\\IPC$\\x', '\\\\?\\UNC\\server\\IPC$\\x',
    '\\\\;name\\server\\pipe\\x', '\\\\;name\\server\\share\\x', '\\/;name/server/share/x',
    '\\\\server\\mailslot\\x', '//SERVER/Mailslot/x', '\\\\server\\mailslot', '\\\\?\\UNC\\server\\mailslot\\x']
  expect(shapes(drives)).toEqual(drives.map(() => null))
  expect(shapes(shares)).toEqual(shares.map(() => 'share'))
  expect(shapes(devices)).toEqual(devices.map(() => 'device'))
  expect(shapes([...drives, ...shares, ...devices], 'linux')).toEqual([...drives, ...shares, ...devices].map(() => null))
})

// On POSIX `//tmp/x` is `/tmp/x`: a share's shape with a file there.
it.skipIf(!posix)('on Windows the async open and the stat read a transcript on a share, as today', async () => {
  expect(await read(`/${file}`, 'win32')).toBe('one\n')
  expect((await transcriptStat(`/${file}`, 'win32')).size).toBe(4)
  await expect(openTranscript('\\\\none\\share\\t.jsonl', 'win32')).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(transcriptStat('\\\\none\\share\\t.jsonl', 'win32')).rejects.toMatchObject({ code: 'ENOENT' })
})

it.skipIf(!posix)('on Windows the real path of a transcript on a share is looked up, as today', async () => {
  expect(await transcriptRealpath(`/${file}`, 'win32')).toBe(realpathSync(file))
  await expect(transcriptRealpath('\\\\none\\share\\t.jsonl', 'win32')).rejects.toMatchObject({ code: 'ENOENT' })
})

it.skipIf(!posix)('on Windows the sync open reads a transcript on a share when its caller lets one through', () => {
  expect(readSync(`/${file}`, { platform: 'win32', share: true })).toBe('one\n')
  expect(() => openTranscriptSync('\\\\none\\share\\t.jsonl', { platform: 'win32', share: true })).toThrow(expect.objectContaining({ code: 'ENOENT' }))
})

it.each(['C:\\none\\t.jsonl', 'c:/none/t.jsonl', '\\\\?\\C:\\none\\t.jsonl', '//?/c:/none/t.jsonl', '\\\\?\\C:\\none\\..t.jsonl'])('on Windows %s is opened', async (path) => {
  await expect(openTranscript(path, 'win32')).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(transcriptStat(path, 'win32')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(() => openTranscriptSync(path, { platform: 'win32' })).toThrow(expect.objectContaining({ code: 'ENOENT' }))
})

it.skipIf(!posix)('elsewhere a name is only a name', async () => {
  const named = join(dir, 't:stream.jsonl')
  writeFileSync(named, 'one\n')
  for (const path of [named, `/${file}`, `//.${file}`]) {
    expect(await read(path, 'linux')).toBe('one\n')
    expect((await transcriptStat(path, 'linux')).size).toBe(4)
    expect(await transcriptRealpath(path, 'linux')).toBe(realpathSync(path))
    expect(readSync(path, { platform: 'linux' })).toBe('one\n')
  }
})

it('a refusal goes on past a catch that answers other failures', () => {
  expect(() => rethrowRefused(new TranscriptRefused('not-a-file'))).toThrow('ENGINE_TRANSCRIPT_REFUSED')
  expect(rethrowRefused(new Error('x'))).toBeUndefined()
})
