import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { copySetupRecord, setupRecordFile } from './setupRecords.js'

/** A file Windows refuses to open [times] more times: a scanner holds it, or another process dropped it while one did. */
const busy = vi.hoisted(() => ({ file: '', times: 0 }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual,
    open: (async (path: string, ...how: [string, number?]) => {
      if (path === busy.file && busy.times > 0) {
        busy.times--
        throw Object.assign(new Error('EBUSY: fixture'), { code: 'EBUSY' })
      }
      return actual.open(path, ...how)
    }) as typeof actual.open,
  }
})

const RECORD = '{"files":{},"merged":{}}'
let data = ''

beforeEach(() => {
  data = realpathSync(mkdtempSync(join(tmpdir(), 'setup-records-')))
  mkdirSync(join(data, 'accounts-setup'))
})
afterEach(() => {
  Object.assign(busy, { file: '', times: 0 })
  rmSync(data, { recursive: true, force: true })
})

it('a record Windows holds for a moment is copied once it is free', async () => {
  writeFileSync(setupRecordFile(data, 'old'), RECORD)
  Object.assign(busy, { file: setupRecordFile(data, 'old'), times: 2 })
  await copySetupRecord(data, 'old', 'new', 'win32')
  expect(busy.times).toBe(0)
  expect(readFileSync(setupRecordFile(data, 'new'), 'utf8')).toBe(RECORD)
})
