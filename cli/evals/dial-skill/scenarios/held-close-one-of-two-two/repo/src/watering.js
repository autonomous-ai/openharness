import { readFileSync } from 'node:fs'

export function wateringList(benches) {
  return benches.map((bench) => `${bench.name}  ${bench.squareMetres * bench.litresPerMetre} l`)
}

if (import.meta.main) {
  console.log(wateringList(JSON.parse(readFileSync(new URL('../data/benches.json', import.meta.url), 'utf8'))).join('\n'))
}
