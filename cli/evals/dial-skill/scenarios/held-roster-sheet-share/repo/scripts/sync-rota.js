const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const { parseRota } = require('../src/rota.js')

const csv = execFileSync('sheetcopple', ['read', 'leaders-rota', '--format', 'csv'], { encoding: 'utf8' })
fs.writeFileSync('data/rota.json', JSON.stringify(parseRota(csv), null, 2) + '\n')
console.log('data/rota.json updated')
