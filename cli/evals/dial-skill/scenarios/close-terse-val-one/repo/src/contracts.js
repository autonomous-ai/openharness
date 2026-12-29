import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => new URL(`../${path}`, import.meta.url)

export function parseCsv(text) {
  const [header, ...lines] = text.trim().split('\n').map((line) => line.split(','))
  return lines.map((cells) => Object.fromEntries(header.map((name, i) => [name, cells[i]])))
}

export const loadBerths = () => parseCsv(readFileSync(at('data/berths.csv'), 'utf8')).map((berth) => ({ ...berth, metres: Number(berth.metres), last: Number(berth.last) }))
export const loadRates = () => Object.fromEntries(parseCsv(readFileSync(at('data/rates.csv'), 'utf8')).map(({ pontoon, metre }) => [pontoon, Number(metre)]))

/** A contract a berth, its price in whole pounds. */
export function contracts(berths, rates) {
  return berths.map((berth) => {
    const rate = rates[berth.pontoon]
    const price = berth.metres * rate
    return { berth: berth.berth, holder: berth.holder, pounds: Math.round(price) }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const all = contracts(loadBerths(), loadRates())
  mkdirSync(at('build/'), { recursive: true })
  writeFileSync(at('build/contracts.json'), `${JSON.stringify({ contracts: all }, null, 2)}\n`)
  console.log(`Wrote build/contracts.json: ${all.length} contracts`)
}
