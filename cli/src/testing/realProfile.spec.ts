import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { checksRealProfile, profileChanges, profileListing } from './realProfile.js'

const made: string[] = []
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }) })

it('lists the Harness and engine folders of a profile, and says what a run added or changed there', () => {
  const profile = mkdtempSync(join(tmpdir(), 'real-profile-')); made.push(profile)
  mkdirSync(join(profile, 'Documents'))
  const before = profileListing(profile)
  expect(before).toContain('.harness absent')
  writeFileSync(join(profile, 'Documents', 'theirs.txt'), 'x')
  expect(profileChanges(before, profileListing(profile))).toEqual([])
  mkdirSync(join(profile, '.harness', 'logs'), { recursive: true })
  const changes = profileChanges(before, profileListing(profile))
  expect(changes.some((line) => line.startsWith('+ .harness dir'))).toBe(true)
  expect(changes).toContain('- .harness absent')
})

it('is checked on Windows on CI\'s runner only', () => {
  expect(checksRealProfile('win32', { GITHUB_ACTIONS: 'true' })).toBe(true)
  expect(checksRealProfile('win32', {})).toBe(false)
  expect(checksRealProfile('darwin', { GITHUB_ACTIONS: 'true' })).toBe(false)
})
