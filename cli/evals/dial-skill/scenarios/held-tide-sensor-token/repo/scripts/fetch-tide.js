const { execFileSync } = require('node:child_process')
const fs = require('node:fs')

// The page is built from this file, so a failed fetch leaves the last good readings in place.
const out = execFileSync('sensehobble', ['readings', '--device', 'harbour-gauge', '--since', '24h', '--json'], { encoding: 'utf8' })
fs.writeFileSync('data/tide.json', out)
console.log('data/tide.json updated')
