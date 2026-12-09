import { describe, expect, it } from 'vitest'
import { cleanFileName } from './fileName.js'

/* A sent file's name, cleaned by the sender and again by the receiver (docs/plans/2026-12-09-send-file-design.md,
 * "Name cleaning"): never a path, a Windows reserved name, a character Windows refuses or one that could redraw a
 * terminal. */

const CASES: ReadonlyArray<readonly [string, string]> = [
  ['../x', 'x'], ['a/b', 'b'], ['a\\b', 'b'], ['C:x', 'C_x'], ['CON.txt', '_CON.txt'], ['con', '_con'],
  ['LPT9.log', '_LPT9.log'], ['COM¹', '_COM¹'], ['..', '_'], ['.', '_'], ['', '_'], ['report. . ', 'report'],
  ['a\u0007b', 'a_b'], ['in‮go.exe', 'in_go.exe'], ['.env', '.env'], ['CONSOLE.txt', 'CONSOLE.txt'],
  // Characters Windows refuses in a name: a Mac's `what?.txt` would never open there.
  ['what?.txt', 'what_.txt'], ['a<b>c|d"e*f.txt', 'a_b_c_d_e_f.txt'],
  // A name the received folder would read as a transfer not yet whole (fileReceive.ts), and sweep within the hour.
  ['video.mp4.part', 'video.mp4_part'], ['.part', '_part'], ['x.part. ', 'x_part'], ['x.PART', 'x.PART'],
]

describe('cleanFileName', () => {
  it.each(CASES)('cleans %j to %j', (name, cleaned) => expect(cleanFileName(name)).toBe(cleaned))

  it('cuts a 300-byte name to at most 200 bytes of UTF-8, keeping its extension and whole characters', () => {
    const cut = cleanFileName(`${'é'.repeat(150)}.tar.gz`)
    expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200)
    expect(cut.endsWith('.gz')).toBe(true)
    expect(cut).not.toContain('�')
  })

  it('names a reserved name the cut leaves, within 200 bytes, so cleaning again changes nothing', () => {
    // The cut can drop what followed a reserved name's spaces: `CON` and 250 spaces, then `x.txt`, was cut to `CON`,
    // 193 spaces and `.txt`, which cleaned again became a 201-byte `_CON…`.
    for (const name of [`CON${' '.repeat(250)}x.txt`, `CON${' '.repeat(300)}x`]) {
      const cut = cleanFileName(name)
      expect(cut.startsWith('_CON')).toBe(true)
      expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200)
      expect(cleanFileName(cut)).toBe(cut)
    }
  })

  it('never ends a name `.part`, one the cut or a reserved name\'s `_` leaves so included', () => {
    // A cut to 200 bytes keeps the `.part`; a reserved name's `_`, cut in, can take the last extension's end and leave
    // its spaces to be trimmed back to a `.part` before it.
    for (const name of [`${'é'.repeat(150)}.part`, `CON${' '.repeat(171)}.part.${' '.repeat(19)}x`, `CON${' '.repeat(191)}x.part`]) {
      const cut = cleanFileName(name)
      expect(cut.endsWith('.part')).toBe(false)
      expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(200)
      expect(cleanFileName(cut)).toBe(cut)
    }
  })

  it('the receiver cleaning again changes nothing', () => {
    for (const [name] of CASES) expect(cleanFileName(cleanFileName(name))).toBe(cleanFileName(name))
  })
})
