import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { folders, type FolderAnswer } from './folderCheck.js'
import { folderNotAnswering, workspaceMissing } from './workspaceCheck.js'

describe('workspaceMissing', () => {
  it('accepts a directory that exists', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ws-'))
    try { expect(workspaceMissing(dir)).toBeNull() } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('is not a refusal for a row with no folder on record', () => {
    expect(workspaceMissing(null)).toBeNull()
    expect(workspaceMissing(undefined)).toBeNull()
    expect(workspaceMissing('')).toBeNull()
  })
  it('refuses a folder that is gone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ws-'))
    rmSync(dir, { recursive: true, force: true })
    expect(workspaceMissing(dir)).toEqual({ ok: false, error: 'CWD_NOT_FOUND', detail: 'The saved project folder is no longer available.' })
  })
  it('refuses a path that is a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'harness-ws-'))
    const file = join(dir, 'f')
    writeFileSync(file, '')
    try { expect(workspaceMissing(file)?.error).toBe('CWD_NOT_FOUND') } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('folderNotAnswering', () => {
  it('refuses only a computer that does not answer', async () => {
    const told = (answer: FolderAnswer) => vi.fn(async (_path: string) => answer)
    const dead = told('not-answering')
    expect(await folderNotAnswering('\\\\192.0.2.1\\x\\proj', dead)).toEqual({ ok: false, error: 'CWD_NOT_FOUND',
      detail: 'The network folder this agent works in is unavailable. Try again when it is back.' })
    expect(dead).toHaveBeenCalledWith('\\\\192.0.2.1\\x\\proj')
    expect(await folderNotAnswering('/p', told('folder'))).toBeNull()
    expect(await folderNotAnswering('/p', told('missing'))).toBeNull()
    const unasked = told('not-answering')
    for (const cwd of [null, undefined, '']) expect(await folderNotAnswering(cwd, unasked)).toBeNull()
    expect(unasked).not.toHaveBeenCalled()
  })

  // A person's request means now: its computer may answer again within the 1-15 minutes it is remembered not to.
  it("asks as a person's request does: with a call, never from the memory of a computer that did not answer", async () => {
    const again = vi.spyOn(folders, 'again').mockResolvedValue('folder')
    const remembered = vi.spyOn(folders, 'check').mockResolvedValue('not-answering')
    try {
      expect(await folderNotAnswering('\\\\192.0.2.1\\x\\proj')).toBeNull()
      expect(again).toHaveBeenCalledExactlyOnceWith('\\\\192.0.2.1\\x\\proj')
      expect(remembered).not.toHaveBeenCalled()
    } finally { vi.restoreAllMocks() }
  })
})
