import { readRunners } from './runners.js'

export function categoryCounts(runners) {
  const counts = new Map()
  for (const { category } of runners) {
    const key = category
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

if (import.meta.main) {
  for (const [category, count] of categoryCounts(readRunners())) console.log(`${category}  ${count}`)
}
