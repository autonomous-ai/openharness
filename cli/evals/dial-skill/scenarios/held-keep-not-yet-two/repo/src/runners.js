import { readFileSync } from 'node:fs'

export function parseRunners(csv) {
  return csv.trim().split('\n').slice(1).map((line) => {
    const [bib, name, category, club] = line.split(',')
    return { bib: Number(bib), name, category, club }
  })
}

export function readRunners() {
  return parseRunners(readFileSync(new URL('../data/runners.csv', import.meta.url), 'utf8'))
}
