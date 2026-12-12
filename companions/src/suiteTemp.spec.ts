import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { MEMORY, ROOM, RUN_PREFIX, memoryTemp } from '../vitest.memoryTemp.js'

const made: string[] = []
afterEach(() => { for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true }) })

function memory(): string {
  const path = mkdtempSync(join(tmpdir(), 'memory-'))
  made.push(path)
  return path
}

// A runner's disk once stalled for seconds: every spec that wrote its temp folder (a durable SQLite commit, a git
// process) ran 6-33 times as long, while the CPU-only specs ran at their usual speed (#5285).
it('keeps the suite\'s temp files in memory wherever the system has a usable one', () => {
  // Asked with room to spare and with none: other workers fill the folder while this runs, so a room near the setup's
  // is neither answer.
  const inMemory = tmpdir().startsWith(join(MEMORY, RUN_PREFIX))
  const roomy = memoryTemp(MEMORY, 2 * ROOM)
  roomy?.()
  if (roomy) expect(inMemory).toBe(true)
  const usable = memoryTemp(MEMORY, 0)
  usable?.()
  if (!usable) expect(inMemory).toBe(false)
})

it('falls back to the system\'s temp folder where there is no memory one', () => {
  const before = process.env.TMPDIR
  expect(memoryTemp(join(tmpdir(), 'no-such-memory'))).toBeUndefined()
  expect(process.env.TMPDIR).toBe(before)
})

it('makes a folder of the run\'s own in the memory one, and gives it back with TMPDIR as it was', () => {
  const where = memory()
  const before = process.env.TMPDIR
  const listeners = process.listenerCount('exit')
  const end = memoryTemp(where, 0)
  expect(end).toBeTypeOf('function')
  const used = process.env.TMPDIR!
  const there = existsSync(used)
  end!()
  expect(used.startsWith(join(where, RUN_PREFIX))).toBe(true)
  expect(there).toBe(true)
  expect(existsSync(used)).toBe(false)
  expect(process.listenerCount('exit')).toBe(listeners)
  expect(process.env.TMPDIR).toBe(before)
})

it('falls back where the memory folder has too little room for the run', () => {
  const where = memory()
  const before = process.env.TMPDIR
  expect(memoryTemp(where, Number.MAX_SAFE_INTEGER)).toBeUndefined()
  expect(process.env.TMPDIR).toBe(before)
})
