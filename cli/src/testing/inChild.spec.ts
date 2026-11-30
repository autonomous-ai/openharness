import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inChild } from './inChild.js'

let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'in-child-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const there = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** Keeps its process past every bound here, then ends by itself: a failed run leaves nothing behind. */
const KEPT = `const { renameSync, writeFileSync } = await import('node:fs')
  writeFileSync(args[0] + '.made', String(process.pid)); renameSync(args[0] + '.made', args[0])
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25_000)`

it('a body within its bound has ended, with the last thing it said', () => {
  expect(inChild('say(1); say({ args })', ['a'])).toMatchObject({ ended: true, said: { args: ['a'] } })
})

// Each case that uses it is POSIX's.
it.skipIf(process.platform === 'win32')('a body is ended at its bound when the process that asked for it is gone too', async () => {
  const file = join(dir, 'pid')
  const asked = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `const { inChild } = await import(${JSON.stringify(new URL('inChild.ts', import.meta.url).href)})
    inChild(${JSON.stringify(KEPT)}, process.argv.slice(1), 5_000)`, file],
  { cwd: fileURLToPath(new URL('../../', import.meta.url)), stdio: 'ignore', timeout: 20_000, killSignal: 'SIGKILL' })
  const ended = once(asked, 'exit')
  try {
    await vi.waitFor(() => { expect(existsSync(file)).toBe(true) }, { timeout: 15_000, interval: 50 })
  } finally {
    asked.kill('SIGKILL')
    await ended
  }
  const pid = Number(readFileSync(file, 'utf8'))
  expect(pid).toBeGreaterThan(1)
  await vi.waitFor(() => { expect(there(pid)).toBe(false) }, { timeout: 10_000, interval: 50 })
})
