import { describe, expect, it } from 'vitest'
import { HOUR_MS, HourlyCounts } from './hourlyCounts.js'

const MIN = 60_000

function setup() {
  let t = 0
  const lines: string[] = []
  const counts = new HourlyCounts('[x] hour', ['a', 'b'] as const, () => t, (line) => lines.push(line))
  return { counts, lines, at: (ms: number) => { t = ms } }
}

describe('HourlyCounts', () => {
  it('writes nothing within the hour, then the hour\'s counts once', () => {
    const { counts, lines, at } = setup()
    counts.count('a')
    counts.count('a')
    at(59 * MIN)
    counts.count('b')
    expect(lines).toEqual([])

    at(61 * MIN)
    counts.count('a')
    expect(lines).toEqual(['[x] hour · mins=61 · a=2 b=1'])

    at(61 * MIN + HOUR_MS)
    counts.count('b', 2)
    expect(lines).toEqual(['[x] hour · mins=61 · a=2 b=1', '[x] hour · mins=60 · a=1 b=0'])
  })

  it('writes no line for an hour of zeros', () => {
    const { counts, lines, at } = setup()
    at(3 * HOUR_MS)
    counts.count('a')
    expect(lines).toEqual([])

    at(4 * HOUR_MS)
    counts.count('b')
    expect(lines).toEqual(['[x] hour · mins=60 · a=1 b=0'])
  })
})
