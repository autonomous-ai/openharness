import { readFileSync } from 'node:fs'

export function gateSheet(units) {
  return units.map(({ unit, tenant }) => `${String(unit).padStart(3)}  ${tenant}`).join('\n')
}

if (process.argv[1] === import.meta.filename) {
  console.log(gateSheet(JSON.parse(readFileSync('data/units.json', 'utf8'))))
}
