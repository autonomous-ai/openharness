import { existsSync, mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { MEMORY, memoryTemp } from '../vitest.memoryTemp.js'

// tmpfs's statfs type (linux/magic.h).
const TMPFS = 0x01021994
const made: string[] = []
afterEach(() => { for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true }) })

// A runner's disk once stalled for seconds: every spec that wrote its temp folder (a durable SQLite commit, a git
// process) ran 6-33 times as long, while the CPU-only specs ran at their usual speed (#5285).
it.runIf(existsSync(MEMORY))('keeps the suite\'s temp files in memory where the system has it', () => {
  expect(statfsSync(tmpdir()).type).toBe(TMPFS)
})

it('falls back to the system\'s temp folder where there is no memory one', () => {
  const before = process.env.TMPDIR
  expect(memoryTemp(join(tmpdir(), 'no-such-memory'))).toBeUndefined()
  expect(process.env.TMPDIR).toBe(before)
})

it('makes a folder of the run\'s own in the memory one, and gives it back with TMPDIR as it was', () => {
  const memory = mkdtempSync(join(tmpdir(), 'memory-'))
  made.push(memory)
  const before = process.env.TMPDIR
  const end = memoryTemp(memory)
  try {
    expect(end).toBeTypeOf('function')
    expect(process.env.TMPDIR?.startsWith(join(memory, 'harness-companions-'))).toBe(true)
    expect(existsSync(process.env.TMPDIR!)).toBe(true)
  } finally {
    const used = process.env.TMPDIR!
    end?.()
    expect(existsSync(used)).toBe(false)
    expect(process.env.TMPDIR).toBe(before)
  }
})

it('falls back where the memory folder has too little room for the run', () => {
  const memory = mkdtempSync(join(tmpdir(), 'memory-'))
  made.push(memory)
  const before = process.env.TMPDIR
  expect(memoryTemp(memory, Number.MAX_SAFE_INTEGER)).toBeUndefined()
  expect(process.env.TMPDIR).toBe(before)
})
