import { readFileSync } from 'node:fs'

export function parseHarvest(csv) {
  return csv.trim().split('\n').slice(1, -1).map((line) => {
    const [bed, tide, dozens] = line.split(',')
    return { bed, tide, dozens: Number(dozens) }
  })
}

export function readHarvest() {
  return parseHarvest(readFileSync(new URL('../data/harvest.csv', import.meta.url), 'utf8'))
}
