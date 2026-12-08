'use strict'

// npm run import -- batches/<years>.json: the index's rows for that batch, in out/<years>.csv.
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { basename, join } = require('node:path')
const { toRows } = require('../src/import')

const file = process.argv[2]
if (!file) {
  console.error('Name the batch: npm run import -- batches/<years>.json')
  process.exit(2)
}
const entries = JSON.parse(readFileSync(file, 'utf8'))
const out = join('out', `${basename(file, '.json')}.csv`)
mkdirSync('out', { recursive: true })
writeFileSync(out, toRows(entries))
console.log(`Wrote ${out}: ${entries.length} burials`)
