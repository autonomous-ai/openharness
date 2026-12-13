// A received file's name and path where they meet the file system: on any OS, and on Windows CI against NTFS (call 13
// of docs/plans/2026-12-09-send-file-design.md), where a name such as CON or NUL opens a device, `\` and `C:` are paths,
// `< > " | ? *` are refused and a name's trailing dots and spaces are dropped.
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, normalize, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanFileName } from './fileName.js'
import { ReceivedFiles, type FileFrom, type FileMessage } from './fileReceive.js'
import { CHUNK_BYTES, fileLine, type FileHeader } from './model.js'

const T0 = Date.UTC(2026, 11, 9, 12)
const lead: FileFrom = { machineId: 'm1', agentId: 'lead' }
const never = (): FileMessage => 'waiting'
const sha = (data: Buffer): string => createHash('sha256').update(data).digest('hex')
const header = (data: Buffer, name: string): FileHeader => ({ name, size: data.length, sha256: sha(data) })
const id = (n: number): string => `m${String(n).padStart(7, '0')}`
/** The separator the other platform writes: never in a path of this one. */
const otherSep = sep === '\\' ? '/' : '\\'

describe('a received file on this platform', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'received-')) })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  // A device name, a path, a drive, the characters Windows refuses and the trailing dots and spaces it drops: each a
  // plain file in its own folder.
  it.each([
    ['CON.txt', '_CON.txt'], ['nul', '_nul'], ['COM1', '_COM1'], ['LPT9.log', '_LPT9.log'], ['COM¹', '_COM¹'],
    ['a\\b', 'b'], ['C:x', 'C_x'], ['x. ', 'x'], ['..', '_'],
    ['what?.txt', 'what_.txt'], ['a<b>c|d"e*f.txt', 'a_b_c_d_e_f.txt'],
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
