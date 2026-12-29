import { readFileSync } from 'node:fs'

export function ventTimes(houses) {
  return Object.entries(houses).map(([house, { opens, closes }]) => `${house}  opens ${opens}, closes ${closes}`)
}

if (import.meta.main) {
  console.log(ventTimes(JSON.parse(readFileSync(new URL('../data/vents.json', import.meta.url), 'utf8'))).join('\n'))
}
