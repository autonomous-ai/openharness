import { readFileSync } from 'node:fs'

export function stockList(csv) {
  return csv.trim().split('\n').slice(1).map((line) => line.split(',')).map(([yarn, kg]) => `${yarn}  ${kg} kg`)
}

if (import.meta.main) {
  console.log(stockList(readFileSync(new URL('../data/stock.csv', import.meta.url), 'utf8')).join('\n'))
}
