// A sent file's path where it meets the file system: on any OS, and on Windows CI against NTFS (call 13 of
// docs/plans/2026-12-09-send-file-design.md), where the temporary folder may be an 8.3 short form and a file link needs
// a privilege.
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, symlinkSync,
  unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { installedPtyHost } from '../lib/windows/installedHost.js'
import { hostReadFile } from '../lib/windows/hostReadFile.js'
import { accountTempFolders, readMessageFile, readSendFile, type SendFileFs, type TempFolderOs } from './command.js'
import { type MessageError } from './model.js'

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

function codeOf(act: () => unknown): string | undefined {
  try { act() } catch (error) { return (error as MessageError).code }
  return undefined
}

function messageOf(act: () => unknown): string | undefined {
  try { act() } catch (error) { return (error as Error).message }
  return undefined
}

/** A read's outcome: the code it was refused with, or the text it read. */
function outcomeOf(read: () => string): { refused: string | undefined; text: string | undefined } {
  let text: string | undefined
  const refused = codeOf(() => { text = read() })
  return { refused, text }
}

/** Folders [outsideTemp] made, removed after each case. */
const outsideFolders: string[] = []

/**
 * A new folder outside every temporary folder, the account's and the one the specs' environment names: the specs' HOME
 * is itself in the temporary folder (vitest.setup.ts), and the checkout is not.
 */
function outsideTemp(): string {
  const base = fileURLToPath(new URL('../.tmp/', import.meta.url))
  mkdirSync(base, { recursive: true })
  const folder = mkdtempSync(join(base, 'send-outside-'))
  outsideFolders.push(folder)
  return folder
}

/**
 * The harness-pty.exe built from this checkout's pty/ (windows.yml names it): a Windows case reads through it, and
 * fails rather than skips without it.
 */
function builtHost(): string {
  const host = process.env.HARNESS_PTY_BIN
  if (!host) throw new Error('Set HARNESS_PTY_BIN to the harness-pty.exe built from pty/ to run this spec\'s Windows cases.')
  return host
}

/** The `os` of a read here: on Windows the host built from this checkout reads it, elsewhere the platform's own read. */
const hostOs: TempFolderOs | undefined = process.platform === 'win32' ? { platform: 'win32', ptyHost: builtHost } : undefined

/** A case that cannot run here skips on a developer's computer, and fails on CI, where every case must run. */
function skipOffCi(context: TestContext, why: string): void {
  if (process.env.CI) throw new Error(`${why}, and on CI every case runs.`)
  context.skip()
}

/**
 * The account's temporary folder, as the built host names it when it refuses a file outside it: its profile's
 * `AppData\Local\Temp`, not always os.tmpdir(), which may be a folder of the session inside it (`…\Temp\2`).
 */
function hostTempFolder(): string {
  const probe = join(outsideTemp(), 'probe')
  writeFileSync(probe, 'outside')
  const read = hostReadFile(probe, 1, { binary: builtHost })
  const folder = 'refused' in read && read.refused === 'outside' && 'folder' in read ? read.folder : null
  if (!folder) throw new Error(`The built terminal host named no temporary folder for a file outside it: ${JSON.stringify(read)}`)
  return folder
}

describe('a file sent from the temporary folder on this platform', () => {
  /** The folders a refusal names: on Windows the account's, as the built host names it, elsewhere accountTempFolders'. */
  let named: string
  /**
   * Where the cases put their files, read against the send's own default folders: off Windows os.tmpdir(), on Windows the
   * account's folder, typed from os.tmpdir() where it is inside it, as the OS gives os.tmpdir() (on GitHub's runners an
   * 8.3 short form, C:\Users\RUNNER~1\…), so the spec proves the form an agent's tools are given.
   */
  let base: string
  beforeAll(() => {
    if (process.platform !== 'win32') {
      named = accountTempFolders().join(' or ')
      base = tmpdir()
      return
    }
    named = hostTempFolder()
    const inTmpdir = relative(realpathSync.native(tmpdir()), named)
    base = inTmpdir === '..' || inTmpdir.startsWith(`..${sep}`) || isAbsolute(inTmpdir) ? named : join(tmpdir(), inTmpdir)
  })
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(base, 'send-file-')) })
  afterEach(() => {
    vi.unstubAllEnvs()
    for (const folder of [dir, ...outsideFolders.splice(0)]) rmSync(folder, { recursive: true, force: true })
  })
  const notInTemp = (folder: string, path: string): string => `Copy the file to the temporary folder (${folder}) first; ${path} is not in it.`

  it('is read when it is in the temporary folder, and named by its last segment', () => {
    const path = join(dir, 'build.zip')
    writeFileSync(path, 'the build')
    expect(readSendFile(path, undefined, undefined, hostOs)).toEqual({ name: 'build.zip', bytes: Buffer.from('the build'), sha256: sha(Buffer.from('the build')) })
  })

  it('refuses either name of a file with two', () => {
    writeFileSync(join(dir, 'build.zip'), 'the build')
    linkSync(join(dir, 'build.zip'), join(dir, 'second-name'))
    for (const path of [join(dir, 'build.zip'), join(dir, 'second-name')]) {
      expect(codeOf(() => readSendFile(path, undefined, undefined, hostOs)), path).toBe('FILE_NOT_IN_TMP')
      // The refusal names the account's folders, never the environment's: on Windows the one the host reports, by its
      // final path (the long form of an 8.3 TEMP).
      expect(() => readSendFile(path, undefined, undefined, hostOs)).toThrow(notInTemp(named, path))
    }
  })

  // Off Windows the folder allowed here is one inside the temporary folder; on Windows the host allows the account's.
  // Outside both is the checkout's own folder: the specs' HOME is itself in the temporary folder (vitest.setup.ts).
  it('refuses a file outside it, and a link to one where the OS lets the test make it; a link to a file in it is read off Windows', (context) => {
    const temp = join(dir, 'tmp'), outside = outsideTemp()
    const allowed = process.platform === 'win32' ? named : temp
    mkdirSync(temp)
    writeFileSync(join(outside, 'secret'), 'kept from the agent')
    writeFileSync(join(temp, 'build.zip'), 'the build')
    expect(codeOf(() => readSendFile(join(outside, 'secret'), [temp], undefined, hostOs))).toBe('FILE_NOT_IN_TMP')
    const link = join(temp, 'link'), inside = join(temp, 'inside')
    try {
      symlinkSync(join(outside, 'secret'), link, 'file')
      symlinkSync(join(temp, 'build.zip'), inside, 'file')
    } catch (error) {
      // A file link needs Developer Mode or an elevated token on Windows; GitHub's runners have one.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') skipOffCi(context, 'This account may not make a file link')
      throw error
    }
    expect(codeOf(() => readSendFile(link, [temp], undefined, hostOs))).toBe('FILE_NOT_IN_TMP')
    expect(() => readSendFile(link, [temp], undefined, hostOs)).toThrow(notInTemp(allowed, link))
    // A link as the last name: a Mac follows it and judges the file it leads to. The Windows host follows no link below
    // the profile folder, wherever it leads, and refuses it unread.
    const read = () => readSendFile(inside, [temp], undefined, hostOs)
    if (process.platform === 'win32') expect(codeOf(read)).toBe('FILE_NOT_IN_TMP')
    else expect(read().bytes.toString()).toBe('the build')
  })

  it('a name with spaces, Vietnamese letters and shell characters is read and named as typed', () => {
    const name = 'Báo cáo & ảnh 100%.zip', path = join(dir, name)
    writeFileSync(path, 'the build')
    expect(readSendFile(path, undefined, undefined, hostOs)).toEqual({ name, bytes: Buffer.from('the build'), sha256: sha(Buffer.from('the build')) })
    expect(readMessageFile(path, undefined, undefined, hostOs)).toBe('the build')
    const missing = join(dir, 'Báo cáo & ảnh 100% (2).zip')
    expect(messageOf(() => readSendFile(missing, undefined, undefined, hostOs))).toContain(`Harness could not read ${missing} (`)
  })

  it('a relative path and one through .. are read', () => {
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'build.zip'), 'the build')
    const before = process.cwd()
    try {
      process.chdir(dir)
      // Typed as an agent types them: join() would take the `..` out before the read sees it.
      for (const path of ['build.zip', ['sub', '..', 'build.zip'].join(sep), ['..', basename(dir), 'build.zip'].join(sep)]) {
        expect(readSendFile(path, undefined, undefined, hostOs).bytes.toString(), path).toBe('the build')
        expect(readMessageFile(path, undefined, undefined, hostOs), path).toBe('the build')
      }
    } finally {
      process.chdir(before)
    }
  })

  it('a file of 20 MiB is sent whole, and one byte more is FILE_TOO_LARGE', () => {
    const bytes = randomBytes(20 * 1024 * 1024), whole = join(dir, 'whole.bin'), over = join(dir, 'over.bin')
    writeFileSync(whole, bytes)
    const sent = readSendFile(whole, undefined, undefined, hostOs)
    expect([sent.bytes.length, sent.sha256]).toEqual([bytes.length, sha(bytes)])
    writeFileSync(over, Buffer.concat([bytes, Buffer.from('x')]))
    expect(codeOf(() => readSendFile(over, undefined, undefined, hostOs))).toBe('FILE_TOO_LARGE')
    expect(() => readSendFile(over, undefined, undefined, hostOs)).toThrow(`${over} is 20.0 MB; a file sent holds at most 20 MB.`)
  })

  it.runIf(process.platform === 'win32')('never runs a terminal host the command\'s environment names', (context) => {
    // An installed host would read the file: only a machine with none tells the built one, which the environment names,
    // was not run.
    if (installedPtyHost() !== null) skipOffCi(context, 'This computer has a terminal host installed')
    vi.stubEnv('HARNESS_PTY_BIN', builtHost())
    const path = join(dir, 'build.zip')
    writeFileSync(path, 'the build')
    expect(codeOf(() => readSendFile(path))).toBe('FILE_READER_OLD')
    expect(codeOf(() => readMessageFile(path))).toBe('FILE_READER_OLD')
  })

  // An agent can make links in the temporary folder (Codex's sandbox lets it) while `harness send` runs outside its
  // sandbox: a folder on the file's path swapped for a link out between the check and the read sent what was behind the
  // link (1 in 53,331 tries of a loop, 2026-12-09). On Windows the host reads instead (the case after this one).
  it.skipIf(process.platform === 'win32')('refuses unread a file whose folder became a link out of it since the check, for --file and --text-file', () => {
    const temp = join(dir, 'tmp'), outside = join(dir, 'outside')
    mkdirSync(temp); mkdirSync(outside)
    writeFileSync(join(outside, 'secret'), 'kept from the agent')
    let reads = 0
    const fs: SendFileFs = { openSync, fstatSync, closeSync,
      readSync: (fd, buffer, offset, length, position) => { reads++; return readSync(fd, buffer, offset, length, position) } }
    /** The agent's own file in `<temp>/<name>/secret`, and the OS's own realpath, which swaps that folder for a link to
     *  `outside` once it has named the file's real path: right after the check. */
    const raced = (name: string): { path: string; os: TempFolderOs } => {
      const folder = join(temp, name), path = join(folder, 'secret')
      mkdirSync(folder)
      writeFileSync(path, 'the agent\'s own')
      return { path, os: { platform: 'darwin', realpath: (at) => {
        const real = realpathSync.native(at)
        if (at === path) { renameSync(folder, `${folder}-was`); symlinkSync(outside, folder, 'junction') }
        return real
      } } }
    }
    const file = raced('file'), message = raced('message')
    const sends: Array<() => string> = [
      () => readSendFile(file.path, [temp], fs, file.os).bytes.toString(),
      () => readMessageFile(message.path, [temp], fs, message.os),
    ]
    const outcomes = sends.map((send) => {
      let text: string | undefined
      const refused = codeOf(() => { text = send() })
      return { refused, text }
    })
    expect(outcomes).toEqual([{ refused: 'FILE_NOT_IN_TMP', text: undefined }, { refused: 'TEXT_FILE', text: undefined }])
    expect(reads).toBe(0)
  })

  // On Windows a file is judged by the final path of the handle it is read through, so no lookup before the open decides
  // which file is sent (docs/plans/2026-12-09-windows-send-read-design.md).
  it.runIf(process.platform === 'win32')('refuses unread a file whose folder on the path leads out of the temporary folder when it is opened, for --file and --text-file', () => {
    const host = builtHost(), outside = outsideTemp()
    writeFileSync(join(outside, 'secret'), 'kept from the agent')
    let reads = 0
    const fs: SendFileFs = { openSync, fstatSync, closeSync,
      readSync: (fd, buffer, offset, length, position) => { reads++; return readSync(fd, buffer, offset, length, position) } }
    const unlinks: Array<() => void> = []
    /**
     * The agent's own file in `<dir>\<name>\secret`, and the `os` its read is given: the folder is the agent's own until
     * the host is asked for, and leads to `outside` from then on.
     */
    const raced = (name: string): { path: string; os: TempFolderOs } => {
      const folder = join(dir, name), was = `${folder}-was`, path = join(folder, 'secret')
      mkdirSync(folder)
      writeFileSync(path, 'the agent\'s own')
      let linked = false
      const link = (): void => {
        if (!linked) { renameSync(folder, was); symlinkSync(outside, folder, 'junction'); linked = true }
      }
      // The junction goes as a link, never with what is in it: a recursive removal may follow it into `outside`.
      const unlink = (): void => { if (linked) { unlinkSync(folder); linked = false; renameSync(was, folder) } }
      unlinks.push(unlink)
      return { path, os: { platform: 'win32', ptyHost: () => { link(); return host } } }
    }
    try {
      const file = raced('file-race'), message = raced('message-race')
      // The same host reads the same paths while their folders are the agent's own: the refusals below are the junction's.
      const plain: TempFolderOs = { platform: 'win32', ptyHost: () => host }
      expect([
        () => readSendFile(file.path, undefined, fs, plain).bytes.toString(),
        () => readMessageFile(message.path, undefined, fs, plain),
      ].map(outcomeOf)).toEqual([{ refused: undefined, text: 'the agent\'s own' }, { refused: undefined, text: 'the agent\'s own' }])
      expect([
        () => readSendFile(file.path, undefined, fs, file.os).bytes.toString(),
        () => readMessageFile(message.path, undefined, fs, message.os),
      ].map(outcomeOf)).toEqual([{ refused: 'FILE_NOT_IN_TMP', text: undefined }, { refused: 'TEXT_FILE', text: undefined }])
      expect(reads).toBe(0)
    } finally {
      for (const unlink of unlinks) unlink()
    }
  })

  it.runIf(process.platform === 'win32')('reads only from the account\'s temporary folder, never one the command names in its own TEMP and TMP', async () => {
    const host = builtHost(), own = outsideTemp(), secret = join(own, 'secret')
    writeFileSync(secret, 'kept from the agent')
    vi.stubEnv('TEMP', own)
    vi.stubEnv('TMP', own)
    expect(tmpdir()).toBe(own)
    // As a new `harness send` starts: the folders are asked once a process.
    vi.resetModules()
    const fresh = await import('./command.js')
    const os: TempFolderOs = { platform: 'win32', ptyHost: () => host }
    expect([
      () => fresh.readSendFile(secret, undefined, undefined, os).bytes.toString(),
      () => fresh.readMessageFile(secret, undefined, undefined, os),
    ].map(outcomeOf)).toEqual([{ refused: 'FILE_NOT_IN_TMP', text: undefined }, { refused: 'TEXT_FILE', text: undefined }])
    // The copy names the account's folder, never the one the command named.
    expect(messageOf(() => fresh.readSendFile(secret, undefined, undefined, os))).toBe(notInTemp(named, secret))
  })
})
