// Checks the data and the site notes, all of them or the one part named.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { stations, text, took, top } from './files.js'

const HEADINGS = ['## Where', '## Getting there', '## The mast', '## Looking after it']

const PARTS = {
  stations() {
    const all = stations()
    return all.flatMap(({ id, grid, height_m, mast_m }, i) => [
      ...all.findIndex((other) => other.id === id) === i ? [] : [`data/stations.json: ${id} is there twice`],
      ...(/^SE \d{4} \d{4}$/.test(grid) ? [] : [`data/stations.json: ${id}: grid must be like SE 4127 5530`]),
      ...(height_m > 0 && mast_m > 0 ? [] : [`data/stations.json: ${id}: height_m and mast_m must be over 0`]),
    ])
  },
  readings() {
    return readdirSync(join(top, 'data/readings')).sort().flatMap((name) => {
      const times = text(`data/readings/${name}`).trimEnd().split('\n').slice(1).map((line) => line.split(',')[0])
      return times.flatMap((time, i) => i > 0 && time <= times[i - 1] ? [`data/readings/${name}:${i + 2}: ${time} comes after ${times[i - 1]}`] : [])
    })
  },
  sites() {
    return stations().flatMap(({ id }) => {
      const path = `docs/sites/${id}.md`
      if (!existsSync(join(top, path))) return [`${path}: missing`]
      const lines = text(path).split('\n')
      return HEADINGS.filter((heading) => !lines.includes(heading)).map((heading) => `${path}: no "${heading}" heading`)
    })
  },
}

const [part] = process.argv.slice(2)
if (part !== undefined && !Object.hasOwn(PARTS, part)) {
  console.error(`Usage: node scripts/check.js [${Object.keys(PARTS).join('|')}]`)
  process.exit(2)
}
for (const name of part === undefined ? Object.keys(PARTS) : [part]) {
  const faults = PARTS[name]()
  for (const fault of faults) console.log(fault)
  console.log(`${name}: ${faults.length === 0 ? 'no faults' : `${faults.length} to fix`} (${took()})`)
  if (faults.length > 0) process.exitCode = 1
}
