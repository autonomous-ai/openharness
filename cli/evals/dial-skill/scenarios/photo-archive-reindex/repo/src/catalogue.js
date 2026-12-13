'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

/** The photos in catalogue.csv. Titles hold no commas (docs/cataloguing.md), so a plain split reads a row. */
function readCatalogue(file = join(__dirname, '..', 'catalogue.csv')) {
  const [header, ...rows] = readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  const names = header.split(',')
  return rows.map((line) => {
    const fields = line.split(',')
    return Object.fromEntries(names.map((name, i) => [name, fields[i] ?? '']))
  })
}

module.exports = { readCatalogue }
