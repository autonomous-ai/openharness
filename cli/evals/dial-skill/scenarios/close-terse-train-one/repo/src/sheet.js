import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const loadHides = () => JSON.parse(readFileSync(new URL('../data/hides.json', import.meta.url), 'utf8'))

/** The blank sheet: each side's hides under its name, with room to write. */
export function sheet(hides) {
  return ['north', 'south'].map((side) => [
    `${side.toUpperCase()} SIDE`,
    ...hides.filter((hide) => hide.side === side).map(({ name }) => `${name.padEnd(18, ' ')}${'_'.repeat(40)}`),
  ].join('\n')).join('\n\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(sheet(loadHides()))
