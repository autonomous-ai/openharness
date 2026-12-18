import { describe, expect, it } from 'vitest'
import { progressLines, readProgressLine, secondsLeft } from './cloneProgress.js'

describe('git\'s clone progress', () => {
  it('reads git\'s receiving and resolving lines', () => {
    expect(readProgressLine('Receiving objects:  48% (12000/25000), 1.30 GiB | 5.00 MiB/s')).toEqual({
      phase: 'receiving', percent: 48, bytes: Math.round(1.3 * 1024 ** 3), bytesPerSecond: 5 * 1024 ** 2,
    })
    expect(readProgressLine('Resolving deltas:  92% (64000/70463)')).toEqual({ phase: 'resolving', percent: 92 })
    // Before the first second git names no size.
    expect(readProgressLine('Receiving objects:   0% (1/25000)')).toEqual({ phase: 'receiving', percent: 0 })
    expect(readProgressLine('Receiving objects: 100% (25000/25000), 480.50 KiB | 120.00 bytes/s, done.'))
      .toEqual({ phase: 'receiving', percent: 100, bytes: Math.round(480.5 * 1024), bytesPerSecond: 120 })

    const read = progressLines()
    // Git redraws its line with carriage returns: three percents in one chunk.
    expect(read('Receiving objects:  10% (1/10)\rReceiving objects:  20% (2/10)\rReceiving objects:  30% (3/10)\r').map(n => n.percent))
      .toEqual([10, 20, 30])
    // A line split across two chunks is read once, whole.
    expect(read('Resolving del')).toEqual([])
    expect(read('tas:  50% (5/10)\n')).toEqual([{ phase: 'resolving', percent: 50 }])
    expect(read('remote: Counting objects: 100% (5/5), done.\nfatal: unable to access the repository\n')).toEqual([])
  })

  it('keeps no more than a line of what git said without an end', () => {
    const read = progressLines()
    expect(read('x'.repeat(100_000))).toEqual([])
    expect(read('\rReceiving objects:  40% (4/10)\r')).toEqual([{ phase: 'receiving', percent: 40 }])
  })

  it('time left', () => {
    expect(secondsLeft(1.3e9, 4, 5e6)).toBeUndefined()
    expect(secondsLeft(1e9, 50, 0)).toBeUndefined()
    expect(secondsLeft(1e9, 50, 5e6)).toBe(180)
    expect(secondsLeft(1e8, 50, 1e6)).toBe(100)
  })
})
