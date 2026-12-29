import { readFileSync } from 'node:fs'

export function farrierList(horses) {
  return [...horses]
    .sort((a, b) => (a.weeksShod < b.weeksShod ? 1 : -1))
    .map((h) => `${h.weeksShod} weeks  ${h.name}`)
}

if (import.meta.main) {
  const horses = JSON.parse(readFileSync(new URL('../data/horses.json', import.meta.url), 'utf8'))
  console.log(farrierList(horses).join('\n'))
}
