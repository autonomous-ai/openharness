import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchReplaced } from './replacedFile.js'

/** Every watch. It hears nothing but by [tells], as one on macOS that has not taken hold yet. */
const watched: string[] = []
let tells = (): void => {}
vi.mock('node:fs', async (original) => ({
  ...await original<typeof import('node:fs')>(),
  watch: (path: string, _: unknown, heard: () => void) => { watched.push(path); tells = heard; return Object.assign(new EventEmitter(), { close: () => {} }) },
}))

const look = vi.fn()
let dir: string, folder: string, stop: () => void
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); look.mockClear(); dir = mkdtempSync(join(tmpdir(), 'replaced-')); folder = join(dir, 'folder'); watched.length = 0; mkdirSync(folder) })
afterEach(() => { stop(); vi.useRealTimers(); rmSync(dir, { recursive: true, force: true }) })

it('follows a folder that another took the place of before its watch took hold', async () => {
  stop = watchReplaced(folder, 20, look)
  await vi.advanceTimersByTimeAsync(50)
  renameSync(folder, `${folder}-moved`)
  mkdirSync(folder)
  await vi.advanceTimersByTimeAsync(1_100)
  expect([look.mock.calls.length, watched]).toEqual([1, [folder, folder]])
})

it('keeps a folder\'s watch at a change in it: another would hear nothing at first', async () => {
  stop = watchReplaced(folder, 20, look)
  tells()
  await vi.advanceTimersByTimeAsync(20)
  tells()
  await vi.advanceTimersByTimeAsync(20)
  expect([look.mock.calls.length, watched]).toEqual([2, [folder]])
})

it('looks into a folder now and then, whose changes a busy computer may tell nobody', async () => {
  stop = watchReplaced(folder, 20, look)
  await vi.advanceTimersByTimeAsync(1_100)
  expect(look).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60_100)
  expect([look.mock.calls.length, watched]).toEqual([3, [folder]])
})

it('finds a file that came, though nobody told', async () => {
  const file = join(folder, 'file')
  stop = watchReplaced(file, 20, look)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(look).not.toHaveBeenCalled()
  writeFileSync(file, '')
  await vi.advanceTimersByTimeAsync(30_000)
  expect([look.mock.calls.length, watched]).toEqual([1, [folder, file]])
  // It is told of by its own watch from then on.
  await vi.advanceTimersByTimeAsync(300_000)
  expect(look).toHaveBeenCalledTimes(1)
})
