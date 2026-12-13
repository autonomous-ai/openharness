import { describe, expect, it } from 'vitest'
import { pairedBootstrap, RESAMPLES, rngOf, shuffled } from './lib/climbStats.js'

const take = (rng: () => number, n: number): number[] => Array.from({ length: n }, () => rng())

describe('rngOf', () => {
  it('repeats a stream for one seed and differs for another', () => {
    const a = take(rngOf('seed-a'), 20)
    expect(take(rngOf('seed-a'), 20)).toEqual(a)
    expect(take(rngOf('seed-b'), 20)).not.toEqual(a)
    for (const x of a) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThan(1)
    }
  })
})

describe('shuffled', () => {
  it('shuffles a copy and keeps every item', () => {
    const items = Array.from({ length: 30 }, (_, i) => i)
    const before = [...items]
    const out = shuffled(items, rngOf('shuffle'))
    expect(items).toEqual(before)
    expect(out).not.toBe(items)
    expect(out).not.toEqual(items)
    expect([...out].sort((x, y) => x - y)).toEqual(items)
  })
})

describe('pairedBootstrap', () => {
  const o = { level: 0.9, resamples: RESAMPLES, seed: 'boot' }

  it('gives lo = hi = mean when every diff is the same', () => {
    expect(pairedBootstrap([0.5, 0.5, 0.5], o)).toEqual({ mean: 0.5, lo: 0.5, hi: 0.5, n: 3 })
  })

  it('is the same for one seed', () => {
    const diffs = [1, 0, -1, 0.5, 0, 1, 0, 0, -0.5, 1]
    expect(pairedBootstrap(diffs, o)).toEqual(pairedBootstrap(diffs, o))
  })

  it('brackets a normal mean as the t-interval does', () => {
    const rng = rngOf('fixture')
    const n = 200
    // Box-Muller; 1 - u keeps the log away from 0.
    const diffs = Array.from({ length: n }, () => {
      const u = 1 - rng()
      const v = rng()
      return 0.5 + Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
    })
    const mean = diffs.reduce((s, d) => s + d, 0) / n
    const sd = Math.sqrt(diffs.reduce((s, d) => s + (d - mean) ** 2, 0) / (n - 1))
    const r = pairedBootstrap(diffs, o)
    expect(r.n).toBe(n)
    expect(r.mean).toBeCloseTo(mean, 12)
    expect(Math.abs(r.lo - (mean - (1.645 * sd) / Math.sqrt(n)))).toBeLessThan(0.05)
    expect(Math.abs(r.hi - (mean + (1.645 * sd) / Math.sqrt(n)))).toBeLessThan(0.05)
  })

  it('puts each 90% bound with 500 of the 10,000 resample means beyond it', () => {
    // Values with no ties, so neighbouring resample means differ.
    const diffs = Array.from({ length: 30 }, (_, i) => Math.sin(i + 1))
    const rng = rngOf(o.seed)
    const means = Float64Array.from({ length: RESAMPLES }, () => {
      let sum = 0
      for (let i = 0; i < diffs.length; i++) sum += diffs[Math.floor(rng() * diffs.length)]
      return sum / diffs.length
    }).sort()
    expect(means[499]).not.toBe(means[500])

    const r = pairedBootstrap(diffs, o)

    expect(r.lo).toBe(means[500])
    expect(r.hi).toBe(means[9499])
  })

  it('has no bound with no pairs', () => {
    expect(pairedBootstrap([], o)).toEqual({ mean: 0, lo: -Infinity, hi: Infinity, n: 0 })
  })
})
