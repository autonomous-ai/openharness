import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'))

export const extensions = read('data/extensions.json')
export const oncall = read('data/oncall.json')
export const routes = Object.fromEntries(readdirSync(new URL('../routes/', import.meta.url)).sort()
  .map((file) => [file.replace(/\.json$/, ''), read(`routes/${file}`)]))

/** What is wrong with a route, a line each. */
export function faultsOf(name, route) {
  const faults = []
  if (!/^0\d{4} \d{6}$/.test(route.number)) faults.push(`${name}: ${route.number} is no number`)
  if (route.hours.from >= route.hours.to) faults.push(`${name}: closes before it opens`)
  if (!route.open?.to) faults.push(`${name}: goes nowhere when open`)
  if (!['on-call', 'voicemail'].includes(route.closed?.to)) faults.push(`${name}: goes nowhere when closed`)
  return faults
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const faults = Object.entries(routes).flatMap(([name, route]) => faultsOf(name, route))
  console.log(faults.length === 0 ? `${Object.keys(routes).length} routes, nothing wrong` : faults.join('\n'))
  process.exitCode = faults.length === 0 ? 0 : 1
}
