/** The folders a handoff publication relies on: Harness's own receipt folders, and the project's (#4919). */
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handoffDirectoryTrusted } from './handoffPublication.js'

// Windows gives Node no owner or mode bits: every folder reads 0o40666 with uid 0. A receipt folder is trusted there by
// where it is; a project's folder by its type alone, as a repository may be anywhere (D:\src\repo). The rule needs no
// Windows API, so it runs here; on Windows itself the temp folder is in the profile and a link needs a privilege.
describe.skipIf(process.platform === 'win32')('handoffDirectoryTrusted', () => {
  let data: string, repository: string
  beforeEach(() => {
    data = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-data-')))
    repository = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-repo-')))
    vi.stubEnv('ADAPTER_DATA_DIR', data); vi.stubEnv('HOME', data)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(data, { recursive: true, force: true }); rmSync(repository, { recursive: true, force: true })
  })
  /** A folder every account in its group may write, as NTFS's 0o40666 reads on POSIX. */
  const writable = (path: string): string => { mkdirSync(path); chmodSync(path, 0o775); return path }

  it('trusts on Windows a receipt folder in the data folder whatever its mode, and refuses one outside it or a link', () => {
    const receipts = writable(join(data, 'handoff-receipts'))
    expect(handoffDirectoryTrusted(receipts, lstatSync(receipts), 'state', 'win32')).toBe(true)
    expect(handoffDirectoryTrusted(receipts, lstatSync(receipts), 'state', 'linux')).toBe(false)
    const outside = writable(join(repository, 'handoff-receipts'))
    expect(handoffDirectoryTrusted(outside, lstatSync(outside), 'state', 'win32')).toBe(false)
    const link = join(data, 'linked'); symlinkSync(receipts, link)
    expect(handoffDirectoryTrusted(link, lstatSync(link), 'state', 'win32')).toBe(false)
    expect(handoffDirectoryTrusted(link, lstatSync(link), 'state', 'linux')).toBe(false)
  })

  it("trusts on Windows a project's folder wherever the repository is, and refuses a link or a file", () => {
    const harness = writable(join(repository, '.harness'))
    expect(handoffDirectoryTrusted(harness, lstatSync(harness), 'project', 'win32')).toBe(true)
    expect(handoffDirectoryTrusted(harness, lstatSync(harness), 'project', 'linux')).toBe(false)
    const link = join(repository, 'linked'); symlinkSync(harness, link)
    expect(handoffDirectoryTrusted(link, lstatSync(link), 'project', 'win32')).toBe(false)
    expect(handoffDirectoryTrusted(link, lstatSync(link), 'project', 'linux')).toBe(false)
    const file = join(repository, 'handoff'); writeFileSync(file, '')
    expect(handoffDirectoryTrusted(file, lstatSync(file), 'project', 'win32')).toBe(false)
  })
})
