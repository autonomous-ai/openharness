'use strict'

const { existsSync, readFileSync } = require('node:fs')
const path = require('node:path')

const FILES = ['agency', 'routes', 'stops', 'calendar', 'trips', 'stop_times']

// Our feed has no quoted cells (names carry no commas), so a row is split on commas alone. Each row keeps its line
// number in the file, for the report.
function parseTable(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const head = lines[0].split(',')
  const rows = []
  lines.slice(1).forEach((line, i) => {
    if (line.trim() === '') return
    const cells = line.split(',')
    rows.push({ line: i + 2, raw: line, ...Object.fromEntries(head.map((name, j) => [name, cells[j] ?? ''])) })
  })
  return rows
}

function loadFeed(dir = path.join(__dirname, '..', 'feed')) {
  const feed = { missing: [] }
  for (const name of FILES) {
    const file = path.join(dir, `${name}.txt`)
    if (!existsSync(file)) {
      feed.missing.push(`${name}.txt`)
      feed[name] = []
      continue
    }
    feed[name] = parseTable(readFileSync(file, 'utf8'))
  }
  return feed
}

module.exports = { FILES, loadFeed, parseTable }
