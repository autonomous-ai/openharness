// A sent file's path where it meets the file system: on any OS, and on Windows CI against NTFS (call 13 of
// docs/plans/2026-12-09-send-file-design.md), where the temporary folder may be an 8.3 short form and a file link needs
// a privilege.
import { createHash } from 'node:crypto'
import {
  closeSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, symlinkSync,
  unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('a file sent from the temporary folder on this platform', () => {
  // Under os.tmpdir() as the OS gives it (on GitHub's Windows runners an 8.3 short form, C:\Users\RUNNER~1\…), read
  // against the send's own default folders, so the spec proves the form an agent's tools are given.
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'send-file-')) })
  afterEach(() => {
    vi.unstubAllEnvs()
    for (const folder of [dir, ...outsideFolders.splice(0)]) rmSync(folder, { recursive: true, force: true })
  })
  const notInTemp = (folder: string, path: string): string => `Copy the file to the temporary folder (${folder}) first; ${path} is not in it.`

  it('is read when it is in the temporary folder, and named by its last segment', () => {
    const path = join(dir, 'build.zip')
    writeFileSync(path, 'the build')
    expect(readSendFile(path)).toEqual({ name: 'build.zip', bytes: Buffer.from('the build'), sha256: sha(Buffer.from('the build')) })
  })

  it('refuses either name of a file with two', () => {
    writeFileSync(join(dir, 'build.zip'), 'the build')
    linkSync(join(dir, 'build.zip'), join(dir, 'second-name'))
    for (const path of [join(dir, 'build.zip'), join(dir, 'second-name')]) {
      expect(codeOf(() => readSendFile(path)), path).toBe('FILE_NOT_IN_TMP')
      // Off Windows the refusal names the account's folders, never the environment's (accountTempFolders).
      const named = process.platform === 'win32' ? tmpdir() : accountTempFolders().join(' or ')
      expect(() => readSendFile(path)).toThrow(notInTemp(named, path))
    }
  })

  // Here the folder allowed is one inside the temporary folder and "outside" is its sibling: the specs' HOME is itself
  // in the temporary folder (vitest.setup.ts), so no folder a spec may write is outside the real one.
  it('refuses a file outside it, and a link to one where the OS lets the test make it', (context) => {
    const temp = join(dir, 'tmp'), outside = join(dir, 'outside')
    mkdirSync(temp); mkdirSync(outside)
    writeFileSync(join(outside, 'secret'), 'kept from the agent')
    expect(codeOf(() => readSendFile(join(outside, 'secret'), [temp]))).toBe('FILE_NOT_IN_TMP')
    const link = join(temp, 'link')
    try {
      symlinkSync(join(outside, 'secret'), link, 'file')
    } catch (error) {
      // A file link needs Developer Mode or an elevated token on Windows; GitHub's runners have one.
      if ((error as NodeJS.ErrnoException).code === 'EPERM') context.skip()
      throw error
    }
    expect(codeOf(() => readSendFile(link, [temp]))).toBe('FILE_NOT_IN_TMP')
    expect(() => readSendFile(link, [temp])).toThrow(notInTemp(temp, link))
  })

  // An agent can make links in the temporary folder (Codex's sandbox lets it; on Windows a junction needs no privilege)
  // while `harness send` runs outside its sandbox: a folder on the file's path swapped for a link out between the check
  // and the read sent what was behind the link (1 in 53,331 tries of a loop, 2026-12-09).
  it('refuses unread a file whose folder became a link out of it since the check, for --file and --text-file', () => {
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
      return { path, os: { platform: process.platform, realpath: (at) => {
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
     * The agent's own file in `<dir>\<name>\secret`, and the `os` its read is given: the folder is the agent's own while
     * realpath names a path, and leads to `outside` at every other lookup and once the host is asked for.
     */
    const raced = (name: string) => {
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
      return { path, os: {
        platform: 'win32' as const,
        realpath: (at: string): string => { unlink(); try { return realpathSync.native(at) } finally { link() } },
        ptyHost: (): string => { link(); return host },
      } }
    }
    try {
      const file = raced('file-race'), message = raced('message-race')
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
    const os = { platform: 'win32' as const, realpath: realpathSync.native, ptyHost: () => host }
    expect([
      () => fresh.readSendFile(secret, undefined, undefined, os).bytes.toString(),
      () => fresh.readMessageFile(secret, undefined, undefined, os),
    ].map(outcomeOf)).toEqual([{ refused: 'FILE_NOT_IN_TMP', text: undefined }, { refused: 'TEXT_FILE', text: undefined }])
    // The copy names the path as typed, which is in `own`: only the folder it names must not be.
    expect(messageOf(() => fresh.readSendFile(secret, undefined, undefined, os)))
      .not.toContain(`temporary folder (${own}`)
  })
})
