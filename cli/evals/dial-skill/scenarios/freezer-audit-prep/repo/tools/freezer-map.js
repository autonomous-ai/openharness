'use strict'

// Draws maps/freezer-map.md, the map the audit walks the freezers with, from data/inventory.json.
const { readFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')

const ROW = /^([A-Z])(\d+)$/

function byPosition(a, b) {
  const [, rowA, colA] = ROW.exec(a.position)
  const [, rowB, colB] = ROW.exec(b.position)
  return rowA === rowB ? Number(colA) - Number(colB) : rowA.localeCompare(rowB)
}

function renderMap({ freezers, samples }) {
  const lines = ['# Freezer map', '', 'Drawn by `node tools/freezer-map.js` from data/inventory.json. Do not edit by hand: change the data and run it again.']
  for (const freezer of freezers) {
    const inFreezer = samples.filter((sample) => sample.freezer === freezer.id)
    lines.push('', `## ${freezer.id} · ${freezer.label}`)
    const boxes = [...new Set(inFreezer.map((sample) => `${sample.rack}|${sample.box}`))]
      .map((key) => key.split('|'))
      .sort(([rackA, boxA], [rackB, boxB]) => rackA === rackB ? Number(boxA) - Number(boxB) : rackA.localeCompare(rackB))
    for (const [rack, box] of boxes) {
      lines.push('', `### Rack ${rack}, box ${box}`, '', '| Position | Barcode | Sample | Study | Collected |', '|---|---|---|---|---|')
      const inBox = inFreezer.filter((sample) => sample.rack === rack && String(sample.box) === box).sort(byPosition)
      for (const sample of inBox) lines.push(`| ${sample.position} | ${sample.barcode} | ${sample.type} | ${sample.study} | ${sample.collected} |`)
    }
  }
  return `${lines.join('\n')}\n`
}

module.exports = { renderMap }

if (require.main === module) {
  const top = path.join(__dirname, '..')
  const data = JSON.parse(readFileSync(path.join(top, 'data', 'inventory.json'), 'utf8'))
  writeFileSync(path.join(top, 'maps', 'freezer-map.md'), renderMap(data))
  console.log(`Wrote maps/freezer-map.md: ${data.samples.length} samples in ${data.freezers.length} freezers.`)
}
