/** The drives as this Windows lists them, for the user the tests run as: no administrator is needed for it. */
import { parse } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listDir, listDrives } from '../fsBrowse.js'
import { systemRoot } from './powershell.js'

describe.runIf(process.platform === 'win32')('the drives of this computer', () => {
  it('are above the top of a drive, and each opens', async () => {
    const top = parse(systemRoot()).root
    const listed = await listDir(top, true)
    expect(listed).toMatchObject({ path: top, drives: true })
    // The computer's own drive has it, and Explorer does not show it.
    expect(listed).not.toMatchObject({ entries: expect.arrayContaining([{ name: 'System Volume Information', isDir: true }]) })
    // Somebody who may not choose anywhere is not told of them.
    expect(await listDir(top)).toEqual({ error: 'FORBIDDEN' })
    const drives = await listDrives()
    expect(drives).toMatchObject({ path: '', drives: true, entries: expect.arrayContaining([{ name: top, isDir: true }]) })
  })
})
