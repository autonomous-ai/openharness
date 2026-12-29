import { readFileSync } from 'node:fs'

export function turnoutList(fields) {
  return Object.entries(fields).map(([field, horses]) => `${field}: ${horses.join(',')}`).join('\n')
}

if (import.meta.main) {
  console.log(turnoutList(JSON.parse(readFileSync(new URL('../data/turnout.json', import.meta.url), 'utf8'))))
}
