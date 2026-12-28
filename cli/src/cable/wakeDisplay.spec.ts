import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDisplayWake } from './wakeDisplay.js'

describe('Mac display wake', () => {
  afterEach(() => vi.useRealTimers())

  it('runs only the fixed one-second request and limits repeated presses to one per five seconds', async () => {
    vi.useFakeTimers({ toFake: ['performance'] })
    const run = vi.fn(async () => {})
    const log = vi.fn()
    const wake = createDisplayWake(() => true, log, { platform: 'darwin', run })
    await Promise.all([wake(), wake()])
    vi.advanceTimersByTime(4999)
    await wake()
    expect(run.mock.calls).toEqual([['/usr/bin/caffeinate', ['-u', '-t', '1'], { shell: false, timeout: 2000, env: {} }]])
    vi.advanceTimersByTime(1)
    await wake()
    expect(run).toHaveBeenCalledTimes(2)
    expect(log).not.toHaveBeenCalled()
  })

  it('keeps the throttle after a failed command without logging its text', async () => {
    const run = vi.fn(async () => { throw new Error('private diagnostic') })
    const log = vi.fn()
    const wake = createDisplayWake(() => true, log, { platform: 'darwin', run })
    await wake()
    await wake()
    expect(run).toHaveBeenCalledOnce()
    expect(log.mock.calls).toEqual([['cable: display wake failed · Error']])
  })

  it.each(['darwin', 'linux', 'win32'] as const)('requires the Mac console owner on %s', async platform => {
    const run = vi.fn(async () => {})
    const wake = createDisplayWake(() => platform !== 'darwin', vi.fn(), { platform, run })
    await wake()
    expect(run).not.toHaveBeenCalled()
  })
})
