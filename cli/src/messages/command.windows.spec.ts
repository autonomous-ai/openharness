// A sent file's path where it meets the file system: on any OS, and on Windows CI against NTFS (call 13 of
// docs/plans/2026-12-09-send-file-design.md), where the temporary folder may be an 8.3 short form and a file link needs
// a privilege.
import { createHash } from 'node:crypto'
import {
  closeSync, fstatSync, linkSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { accountTempFolders, readMessageFile, readSendFile, type SendFileFs, type TempFolderOs } from './command.js'
import { type MessageError } from './model.js'

const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

function codeOf(act: () => unknown): string | undefined {
  try { act() } catch (error) { return (error as MessageError).code }
  return undefined
}

describe('a file sent from the temporary folder on this platform', () => {
  // Under os.tmpdir() as the OS gives it (on GitHub's Windows runners an 8.3 short form, C:\Users\RUNNER~1\…), read
  // against the send's own default folders, so the spec proves the form an agent's tools are given.
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'send-file-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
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
})
