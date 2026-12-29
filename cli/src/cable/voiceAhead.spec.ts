import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VoiceAhead } from './voiceAhead.js'
import type { VoiceStream } from './voiceStream.js'

const made: Array<{ waits: boolean; abort: ReturnType<typeof vi.fn> }> = []
const make = () => { const one = { waits: true, abort: vi.fn() }; made.push(one); return one as unknown as VoiceStream }

beforeEach(() => { vi.useFakeTimers(); made.length = 0 })
afterEach(() => { vi.useRealTimers() })

describe('the stream of the next recording, open before it begins', () => {
  it('is that recording\'s, once', () => {
    const ahead = new VoiceAhead()
    expect(ahead.take('en 16000')).toBeUndefined()
    ahead.open('en 16000', make)
    expect(ahead.take('en 16000')).toBe(made[0])
    expect(ahead.take('en 16000')).toBeUndefined()
    vi.advanceTimersByTime(60_000)
    expect(made[0]!.abort).not.toHaveBeenCalled()
  })

  it('is let go when nobody speaks for 13 seconds, before the server does', () => {
    const ahead = new VoiceAhead()
    ahead.open('en 16000', make)
    vi.advanceTimersByTime(12_999)
    expect(made[0]!.abort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(made[0]!.abort).toHaveBeenCalledOnce()
    expect(ahead.take('en 16000')).toBeUndefined()
  })

  it('is one: a newer one, with its whole time, takes the place of an older', () => {
    const ahead = new VoiceAhead()
    ahead.open('en 16000', make)
    vi.advanceTimersByTime(10_000)
    ahead.open('en 16000', make)
    expect([made[0]!.abort.mock.calls.length, made[1]!.abort.mock.calls.length]).toEqual([1, 0])
    vi.advanceTimersByTime(10_000)
    expect(ahead.take('en 16000')).toBe(made[1])
  })

  it('is of no use to a recording in another language, when it has failed, or once it was dropped', () => {
    const ahead = new VoiceAhead()
    ahead.open('en 16000', make)
    expect(ahead.take('vi 16000')).toBeUndefined()
    ahead.open('en 16000', make)
    made[1]!.waits = false
    expect(ahead.take('en 16000')).toBeUndefined()
    ahead.open('en 16000', make)
    ahead.drop()
    expect(ahead.take('en 16000')).toBeUndefined()
    expect(made.map(({ abort }) => abort.mock.calls.length)).toEqual([1, 1, 1])
    // Where there is no such service nothing is held.
    ahead.open('en 16000', () => undefined)
    expect(ahead.take('en 16000')).toBeUndefined()
  })
})
