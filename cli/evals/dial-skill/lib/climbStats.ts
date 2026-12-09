import { createHash } from 'node:crypto'

export const RESAMPLES = 10_000

// mulberry32: a seeded stream, so a split or an interval can be rebuilt from its seed alone.
export function rngOf(seed: string): () => number {
  let a = createHash('sha256').update(seed).digest().readUInt32BE(0)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

// Percentile bootstrap of the mean of paired diffs. With no pairs the bounds are infinite, so no rule passes.
export function pairedBootstrap(
  diffs: readonly number[],
  o: { level: number; resamples: number; seed: string },
): { mean: number; lo: number; hi: number; n: number } {
  const n = diffs.length
  if (n === 0) return { mean: 0, lo: -Infinity, hi: Infinity, n: 0 }
  const mean = diffs.reduce((s, d) => s + d, 0) / n
  const rng = rngOf(o.seed)
  const R = o.resamples
  const means = new Float64Array(R)
  for (let r = 0; r < R; r++) {
    let sum = 0
    for (let i = 0; i < n; i++) sum += diffs[Math.floor(rng() * n)]
    means[r] = sum / n
  }
  means.sort()
  // Rounded, since (1 - 0.9) / 2 * 10,000 is 499.99… in floating point.
  return {
    mean,
    lo: means[Math.round(((1 - o.level) / 2) * R)],
    hi: means[Math.round(((1 + o.level) / 2) * R) - 1],
    n,
  }
}
