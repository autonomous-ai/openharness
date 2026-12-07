'use strict'

// Looks for one barcode on two tubes across the freezer record and every manifest not yet in it.
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { findDuplicates } = require('../src/barcodes')
const { readManifest } = require('../src/manifest')

const top = path.join(__dirname, '..')
const inventory = JSON.parse(readFileSync(path.join(top, 'data', 'inventory.json'), 'utf8'))
const samples = inventory.samples.map((sample) => ({ ...sample, from: 'data/inventory.json' }))
const manifests = path.join(top, 'manifests')
for (const name of readdirSync(manifests).filter((one) => one.endsWith('.csv')).sort()) {
  for (const row of readManifest(path.join(manifests, name))) samples.push({ barcode: row.barcode, from: `manifests/${name}` })
}

const groups = findDuplicates(samples)
if (groups.length === 0) {
  console.log(`No duplicate barcodes in ${samples.length} samples.`)
} else {
  for (const { barcode, samples: group } of groups) {
    console.log(`${barcode} is on ${group.length} samples:`)
    for (const sample of group) console.log(`  ${sample.barcode} in ${sample.from}`)
  }
  process.exitCode = 1
}
