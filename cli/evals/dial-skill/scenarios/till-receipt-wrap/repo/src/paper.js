'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

// Characters a line in the printer's standard font (docs/printer.md).
const COLUMNS = { '80mm': 48, '58mm': 32 }

const config = () => JSON.parse(readFileSync(join(__dirname, '..', 'config', 'printer.json'), 'utf8'))

/** How many characters a line holds on the paper the printer has now. */
function columns() {
  const { paper } = config()
  if (!COLUMNS[paper]) throw new Error(`config/printer.json: unknown paper ${paper}`)
  return COLUMNS[paper]
}

module.exports = { columns, config, COLUMNS }
