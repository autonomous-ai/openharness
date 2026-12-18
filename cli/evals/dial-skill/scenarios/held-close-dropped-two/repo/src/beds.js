import { readFileSync } from 'node:fs'

export function bedList(beds) {
  return beds.map((bed) => `${bed.name}  ${bed.trays} trays`).join('\n')
}

if (import.meta.main) {
  console.log(bedList(JSON.parse(readFileSync(new URL('../data/beds.json', import.meta.url), 'utf8'))))
}
