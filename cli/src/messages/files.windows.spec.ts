// A sent file's paths and names where they meet the file system: on any OS, and on Windows CI against NTFS (call 13 of
// docs/plans/2026-12-09-send-file-design.md), where a name such as CON or NUL opens a device, `\` and `C:` are paths,
// a name's trailing dots and spaces are dropped, and a file link needs a privilege.
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readSendFile } from './command.js'
import { cleanFileName } from './fileName.js'
import { ReceivedFiles, type FileFrom } from './fileReceive.js'
import { CHUNK_BYTES, fileLine, MessageError, type FileHeader } from './model.js'

const T0 = Date.UTC(2026, 11, 9, 12)
const lead: FileFrom = { machineId: 'm1', agentId: 'lead' }
const never = (): boolean => false
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const header = (data: Buffer, name: string): FileHeader => ({ name, size: data.length, sha256: sha(data) })
const id = (n: number): string => `m${String(n).padStart(7, '0')}`
/** The separator the other platform writes: never in a path of this one. */
const otherSep = sep === '\\' ? '/' : '\\'

function codeOf(act: () => unknown): string | undefined {
  try { act() } catch (error) { return (error as MessageError).code }
  return undefined
}

describe('a received file on this platform', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'received-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  // A device name, a path, a drive and the trailing dots and spaces Windows drops: each a plain file in its own folder.
  it.each([
    ['CON.txt', '_CON.txt'], ['nul', '_nul'], ['COM1', '_COM1'], ['LPT9.log', '_LPT9.log'], ['COM¹', '_COM¹'],
    ['a\\b', 'b'], ['C:x', 'C_x'], ['x. ', 'x'], ['..', '_'],
  ])('%j lands under its message\'s folder as %j, a file, and its File: line names it', (name, landed) => {
    expect(cleanFileName(name)).toBe(landed)
    const data = Buffer.from(`the bytes of ${name}`)
    const files = new ReceivedFiles(root)
    expect(files.begin(id(1), lead, header(data, name), never, T0)).toEqual({ have: -1 })
    expect(files.chunk(id(1), lead, 0, data, T0)).toEqual({ whole: true })

    expect(readdirSync(root)).toEqual([id(1)])
    expect(readdirSync(join(root, id(1)))).toEqual([landed])
    const path = files.path(id(1), header(data, name))
    // Written to a file of that name, not to a device: it holds the bytes, and reads them back.
    expect(statSync(path).isFile()).toBe(true)
    expect(readFileSync(path)).toEqual(data)
    expect(isAbsolute(path)).toBe(true)
    expect(path).toBe(normalize(path))
    expect(path).toBe(join(root, id(1), landed))
    expect(path).not.toContain(otherSep)
    expect(fileLine(path, data.length)).toBe(`File: ${path} (${data.length} B)`)
  })

  it('renames a whole file into its message\'s folder, the one an earlier run left included', () => {
    const data = Buffer.alloc(CHUNK_BYTES + 1, 7)
    const file = header(data, 'build.zip')
    const first = new ReceivedFiles(root)
    first.begin(id(2), lead, file, never, T0)
    first.chunk(id(2), lead, 0, data.subarray(0, CHUNK_BYTES), T0)
    expect(readdirSync(join(root, id(2)))).toEqual(['build.zip.part'])

    // A restart: the folder and its .part are there, and the file starts again over them.
    const again = new ReceivedFiles(root)
    expect(again.begin(id(2), lead, file, never, T0)).toEqual({ have: -1 })
    again.chunk(id(2), lead, 0, data.subarray(0, CHUNK_BYTES), T0)
    expect(again.chunk(id(2), lead, 1, data.subarray(CHUNK_BYTES), T0)).toEqual({ whole: true })
    expect(readdirSync(join(root, id(2)))).toEqual(['build.zip'])
    expect(readFileSync(join(root, id(2), 'build.zip'))).toEqual(data)
  })
})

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
      expect(() => readSendFile(path)).toThrow(notInTemp(tmpdir(), path))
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
})
