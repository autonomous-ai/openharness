import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { foldersSharedForEdit, SHARE_POLICY_FILE } from './sharedFolders.js'

describe('the folders shared for edit', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'shared-folders-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
  const saved = (text: string) => { writeFileSync(join(dir, SHARE_POLICY_FILE), text) }

  it('are those guests may change, and none where nothing is shared', () => {
    expect(foldersSharedForEdit(dir)).toEqual([])
    saved(JSON.stringify({ emails: [], sameDomain: true }))
    expect(foldersSharedForEdit(dir)).toEqual([])
    const [read, edit] = [join(dir, 'read'), join(dir, 'edit')]
    saved(JSON.stringify({ emails: [], sameDomain: true, folders: [{ path: read, write: false }, { path: edit, write: true }] }))
    expect(foldersSharedForEdit(dir)).toEqual([edit])
  })

  it('are not taken for none where one of them is not right', () => {
    saved(JSON.stringify({ emails: [], sameDomain: true, folders: [{ path: join(dir, 'edit'), write: true }, { path: 'not/full', write: true }] }))
    expect(() => foldersSharedForEdit(dir)).toThrow()
  })

  it('are not taken for none where the sharing cannot be read', () => {
    saved('{')
    expect(() => foldersSharedForEdit(dir)).toThrow()
    expect(readFileSync(join(dir, SHARE_POLICY_FILE), 'utf8')).toBe('{')
  })
})
