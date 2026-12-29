'use strict'

// Copies the branch's holds queue from Holdmarten into data/holds-queue.json through the holdmarten CLI.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const BRANCH = process.env.HOLDMARTEN_BRANCH || readEnv('HOLDMARTEN_BRANCH') || 'stackhollin-main'
const OUT = path.join(__dirname, '..', 'data', 'holds-queue.json')

function readEnv(name) {
  try {
    const line = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split('\n').find((l) => l.startsWith(`${name}=`))
    return line ? line.slice(name.length + 1).trim() : ''
  } catch {
    return ''
  }
}

let exported
try {
  exported = execFileSync('holdmarten', ['holds', 'export', '--branch', BRANCH, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
} catch (error) {
  process.stderr.write(`sync failed: holdmarten holds export --branch ${BRANCH}\n${error.stderr || error.message}`)
  process.exit(1)
}
const holds = JSON.parse(exported).data
fs.writeFileSync(OUT, `${JSON.stringify({ branch: BRANCH, synced_at: new Date().toISOString(), holds }, null, 2)}\n`)
const ready = holds.filter((hold) => hold.status === 'ready').length
console.log(`Synced ${holds.length} holds for ${BRANCH} (${ready} ready for pickup).`)
