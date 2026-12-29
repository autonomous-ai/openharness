/** Real private files exercise finite reads and descriptor ownership, including pathname ABA. */
import * as fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readHandoffFile } from './handoffFiles.js'

vi.mock('node:fs', async original => ({ ...await original<object>() }))
let root: string, path: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'handoff-file-')))
  path = join(root, 'receipt.json')
  fs.writeFileSync(path, 'A complete retained receipt', { mode: 0o600 })
})
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }) })

it('completes short reads but rejects a truncated read and closes both descriptors', () => {
  const read = fs.readSync, close = vi.spyOn(fs, 'closeSync')
  vi.spyOn(fs, 'readSync').mockImplementation(((fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
    read(fd, buffer, offset, Math.min(length, 3), position)) as typeof fs.readSync)
  expect(readHandoffFile(path, 1024, 'state').text).toBe('A complete retained receipt')
  expect(close).toHaveBeenCalledTimes(1)
  vi.mocked(fs.readSync).mockReturnValueOnce(0)
  expect(() => readHandoffFile(path, 1024, 'state')).toThrow()
  expect(close).toHaveBeenCalledTimes(2)
})

it('bounds repeated short reads instead of accepting an unfinished prefix', () => {
  fs.writeFileSync(path, 'x'.repeat(129))
  const read = fs.readSync, close = vi.spyOn(fs, 'closeSync')
  const calls = vi.spyOn(fs, 'readSync').mockImplementation(((fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
    read(fd, buffer, offset, Math.min(length, 1), position)) as typeof fs.readSync)
  expect(() => readHandoffFile(path, 1024, 'state')).toThrow()
  expect(calls).toHaveBeenCalledTimes(128)
  expect(close).toHaveBeenCalledTimes(1)
})

it('rejects a different opened inode even when the original pathname is restored before fstat', () => {
  const open = fs.openSync, close = vi.spyOn(fs, 'closeSync'), read = vi.spyOn(fs, 'readSync')
  vi.spyOn(fs, 'openSync').mockImplementationOnce((...args) => {
    fs.renameSync(path, path + '.retained')
    fs.writeFileSync(path, 'Foreign receipt', { mode: 0o600 })
    const fd = open(...args)
    fs.renameSync(path, path + '.foreign'); fs.renameSync(path + '.retained', path)
    return fd
  })
  expect(() => readHandoffFile(path, 1024, 'state')).toThrow()
  expect(read).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledTimes(1)
  expect(fs.readFileSync(path, 'utf8')).toBe('A complete retained receipt')
})

// Windows has no FIFO (mkfifo) to open.
it.skipIf(process.platform === 'win32')('opens special files without blocking and refuses them before reading', () => {
  const fifo = join(root, 'fifo')
  execFileSync('mkfifo', [fifo])
  const open = vi.spyOn(fs, 'openSync'), read = vi.spyOn(fs, 'readSync'), close = vi.spyOn(fs, 'closeSync')
  expect(() => readHandoffFile(fifo, 1024)).toThrow()
  expect(open).toHaveBeenCalledWith(fifo, expect.any(Number))
  expect(Number(open.mock.calls[0][1]) & fs.constants.O_NONBLOCK).not.toBe(0)
  expect(read).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledTimes(1)
})

// Windows gives Node no owner or mode bits: every file reads 0o100666 (0o100444 read-only) with uid 0 (#4919). Harness's
// own state, a receipt, is trusted there by where it is; a project's files by their type and a route with no link, as a
// repository may be anywhere (D:\src\repo). The rule needs no Windows API, so it runs here; on Windows itself the temp
// folder is in the profile and a link needs a privilege.
describe.skipIf(process.platform === 'win32')('on Windows', () => {
  let elsewhere: string
  beforeEach(() => {
    elsewhere = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'handoff-elsewhere-')))
    const fstat = fs.fstatSync
    vi.spyOn(fs, 'fstatSync').mockImplementation(((fd: number, options?: fs.StatOptions) =>
      Object.assign(fstat(fd, options), { mode: 0o100666n, uid: 0n })) as typeof fs.fstatSync)
  })
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(elsewhere, { recursive: true, force: true }) })
  const outsideTheRoots = (): void => { vi.stubEnv('ADAPTER_DATA_DIR', elsewhere); vi.stubEnv('HOME', elsewhere) }

  it('reads on Windows a receipt NTFS reports with no owner and every write bit, in the data folder', () => {
    vi.stubEnv('ADAPTER_DATA_DIR', root)
    expect(readHandoffFile(path, 1024, 'state', 'win32').text).toBe('A complete retained receipt')
    expect(() => readHandoffFile(path, 1024, 'state', 'linux')).toThrow('HANDOFF_UNAVAILABLE')
  })

  it('refuses on Windows a receipt outside the profile and the data folder', () => {
    outsideTheRoots()
    expect(() => readHandoffFile(path, 1024, 'state', 'win32')).toThrow('HANDOFF_UNAVAILABLE')
  })

  it("reads on Windows a project's git file, and one Harness wrote there, wherever the repository is", () => {
    outsideTheRoots()
    expect(readHandoffFile(path, 1024, 'project', 'win32').text).toBe('A complete retained receipt')
    expect(readHandoffFile(path, 1024, 'private', 'win32').text).toBe('A complete retained receipt')
    expect(() => readHandoffFile(path, 1024, 'project', 'linux')).toThrow('HANDOFF_UNAVAILABLE')
    expect(() => readHandoffFile(path, 1024, 'private', 'linux')).toThrow('HANDOFF_UNAVAILABLE')
  })

  it("refuses on Windows a project's git file that is a link, or reached through one", () => {
    outsideTheRoots()
    const info = join(root, 'info'), exclude = join(info, 'exclude')
    fs.mkdirSync(info); fs.writeFileSync(exclude, '# git ls-files --others --exclude-from=.git/info/exclude\n')
    fs.symlinkSync(exclude, join(root, 'exclude'))
    fs.symlinkSync(info, join(root, 'linked'))
    expect(readHandoffFile(exclude, 1024, 'project', 'win32').text).toMatch(/^# git/)
    expect(() => readHandoffFile(join(root, 'exclude'), 1024, 'project', 'win32')).toThrow('HANDOFF_UNAVAILABLE')
    expect(() => readHandoffFile(join(root, 'linked', 'exclude'), 1024, 'project', 'win32')).toThrow('HANDOFF_UNAVAILABLE')
  })
})
