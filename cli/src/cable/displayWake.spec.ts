import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDisplayWake, WAKE_EVERY_MS } from './displayWake.js'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a touch on a dark Pro', () => {
  const setup = (over: { platform?: NodeJS.Platform; here?: boolean } = {}) => {
    const run = vi.fn(async (): Promise<unknown> => undefined)
    const logged: string[] = []
    return { run, logged, wake: createDisplayWake((line) => logged.push(line), { platform: over.platform ?? 'darwin', here: () => over.here ?? true, run }) }
  }

  it('lights the display, once in five seconds', async () => {
    const { run, wake } = setup()
    await wake()
    await wake()
    expect(run.mock.calls).toEqual([['/usr/bin/caffeinate', ['-u', '-t', '1'], { timeout: 3_000 }]])
    await vi.advanceTimersByTimeAsync(WAKE_EVERY_MS)
    await wake()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('never another account\'s, nor off macOS', async () => {
    for (const over of [{ here: false }, { platform: 'win32' as const }, { platform: 'linux' as const }]) {
      const { run, wake } = setup(over)
      await wake()
      expect(run).not.toHaveBeenCalled()
    }
  })

  it('one that fails is a line, and no more', async () => {
    const { run, logged, wake } = setup()
    run.mockRejectedValue(Object.assign(new Error('/some/path'), { code: 'ENOENT' }))
    await wake()
    expect(logged).toEqual(['[device] display wake failed · ENOENT'])
  })
})
