'use strict'

const { readFileSync } = require('node:fs')

/** A sample manifest's rows, each an object keyed by the header line. Manifests come from the lab's sheet export:
 *  plain comma-separated values, no quoted fields. */
function readManifest(file) {
  const [header, ...lines] = readFileSync(file, 'utf8').trim().split(/\r?\n/)
  const keys = header.split(',').map((key) => key.trim())
  return lines.filter(Boolean).map((line) => {
    const values = line.split(',').map((value) => value.trim())
    return Object.fromEntries(keys.map((key, i) => [key, values[i] ?? '']))
  })
}

module.exports = { readManifest }
