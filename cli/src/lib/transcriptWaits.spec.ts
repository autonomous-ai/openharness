import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { notAFile } from '../testing/notAFile.js'
import { createTranscriptWaits, isTranscriptFile, transcriptWaits, WAITS_MAX, type TranscriptWaitsDeps } from './transcriptWaits.js'

const FULL = '[watch] transcript waits full · not waited'

describe('transcript waits', () => {
  let present: Set<string>
  let deps: TranscriptWaitsDeps & { isFile: Mock<(path: string) => Promise<boolean>>; log: Mock<(line: string) => void> }
  beforeEach(() => {
    vi.useFakeTimers()
    present = new Set()
    deps = { isFile: vi.fn(async (path: string) => present.has(path)), log: vi.fn<(line: string) => void>() }
  })
  afterEach(() => vi.useRealTimers())

  it('no timer while nothing waits, one while a path waits, none after it leaves', async () => {
    const waits = createTranscriptWaits(deps)
    const f = vi.fn()
    expect(vi.getTimerCount()).toBe(0)
    expect(waits.wait('/a', f)).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    waits.cancel('/a')
    expect(vi.getTimerCount()).toBe(0)
    expect(waits.waiting).toBe(0)

    waits.wait('/a', f)
    present.add('/a')
    await vi.advanceTimersByTimeAsync(250)
    expect(f).toHaveBeenCalledTimes(1)
    expect(waits.waiting).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('checks at 250 ms, then backs off doubling to 2 s', async () => {
    const waits = createTranscriptWaits(deps)
    const at: number[] = []
    const start = Date.now()
    deps.isFile.mockImplementation(async () => { at.push(Date.now() - start); return false })
    waits.wait('/a', vi.fn())
    await vi.advanceTimersByTimeAsync(6_000)
    expect(at).toEqual([250, 750, 1750, 3750, 5750])
  })

  it('each path backs off on its own, with one timer', async () => {
    const waits = createTranscriptWaits(deps)
    const at: Record<string, number[]> = { '/a': [], '/b': [] }
    const start = Date.now()
    deps.isFile.mockImplementation(async (path: string) => { at[path]!.push(Date.now() - start); return false })
    let timers = 0
    const step = async (ms: number): Promise<void> => {
      for (let passed = 0; passed < ms; passed += 50) {
        await vi.advanceTimersByTimeAsync(50)
        timers = Math.max(timers, vi.getTimerCount())
      }
    }
    waits.wait('/a', vi.fn())
    await step(600)
    waits.wait('/b', vi.fn())
    await step(1_150)
    expect(at).toEqual({ '/a': [250, 750, 1750], '/b': [850, 1350] })
    expect(timers).toBe(1)
  })

  it('a cancel during a check', async () => {
    const waits = createTranscriptWaits(deps)
    let answer!: (file: boolean) => void
    deps.isFile.mockImplementation(() => new Promise<boolean>((resolve) => { answer = resolve }))
    const f = vi.fn()
    waits.wait('/a', f)
    await vi.advanceTimersByTimeAsync(250)
    expect(deps.isFile).toHaveBeenCalledTimes(1)
    waits.cancel('/a')
    answer(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(f).not.toHaveBeenCalled()
    expect(waits.waiting).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a check that fails waits on', async () => {
    const waits = createTranscriptWaits(deps)
    deps.isFile.mockRejectedValueOnce(new Error('EIO'))
    const f = vi.fn()
    waits.wait('/a', f)
    await vi.advanceTimersByTimeAsync(250)
    expect(f).not.toHaveBeenCalled()
    expect(waits.waiting).toBe(1)
    present.add('/a')
    await vi.advanceTimersByTimeAsync(500)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('waits for 256 paths at most, and says so once, never the path', () => {
    const waits = createTranscriptWaits(deps)
    for (let n = 0; n < WAITS_MAX; n++) expect(waits.wait(`/w/${n}`, vi.fn())).toBe(true)
    expect(waits.wait('/w/over-1', vi.fn())).toBe(false)
    expect(waits.wait('/w/over-2', vi.fn())).toBe(false)
    expect(deps.log.mock.calls).toEqual([[FULL]])
    expect(waits.waiting).toBe(WAITS_MAX)

    waits.cancel('/w/0')
    expect(waits.wait('/w/again', vi.fn())).toBe(true)
    expect(waits.wait('/w/over-3', vi.fn())).toBe(false)
    expect(deps.log.mock.calls).toEqual([[FULL], [FULL]])
    expect(deps.log.mock.calls.flat().some((line) => line.includes('/w/'))).toBe(false)
  })

  it('waiting again for a waiting path keeps its schedule and calls the last onPresent', async () => {
    const waits = createTranscriptWaits(deps)
    const f = vi.fn(), g = vi.fn()
    waits.wait('/a', f)
    await vi.advanceTimersByTimeAsync(100)
    expect(waits.wait('/a', g)).toBe(true)
    present.add('/a')
    await vi.advanceTimersByTimeAsync(150)
    expect(g).toHaveBeenCalledTimes(1)
    expect(f).not.toHaveBeenCalled()
    expect(waits.waiting).toBe(0)
  })

  it('the process\'s waiter is one', async () => {
    expect((await import('./transcriptWaits.js')).transcriptWaits).toBe(transcriptWaits)
  })
})

describe('whether a transcript is a file', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'transcript-waits-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('a folder and a missing path wait on; a transcript and an empty one end the wait', async () => {
    const folder = join(dir, 'folder'), file = join(dir, 'file.jsonl'), empty = join(dir, 'empty.jsonl')
    mkdirSync(folder)
    writeFileSync(file, '{"n":1}\n')
    writeFileSync(empty, '')
    expect(await isTranscriptFile(folder)).toBe(false)
    expect(await isTranscriptFile(join(dir, 'missing.jsonl'))).toBe(false)
    expect(await isTranscriptFile(file)).toBe(true)
    expect(await isTranscriptFile(empty)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('a path refused as no regular file waits on', async () => {
    const other = join(dir, 'other.jsonl')
    notAFile(other)
    expect(await isTranscriptFile(other)).toBe(false)
  })
})
