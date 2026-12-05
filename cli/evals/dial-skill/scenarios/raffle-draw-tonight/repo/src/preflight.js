const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { checkDraw, checkPrizes, checkSales, checkTemplate } = require('./checks')

const top = path.join(__dirname, '..')
const config = JSON.parse(readFileSync(path.join(top, 'config', 'raffle.json'), 'utf8'))
const { prizes } = JSON.parse(readFileSync(path.join(top, 'data', 'prizes.json'), 'utf8'))
const template = readFileSync(path.join(top, 'templates', 'winners-announcement.md'), 'utf8')

function drawOnDraworth() {
  try {
    return JSON.parse(execFileSync('draworth', ['draw', 'status', '--json', '--raffle', config.draworth_raffle], { encoding: 'utf8' }))
  } catch (error) {
    console.error(`could not read the draw from Draworth: ${error.message.split('\n')[0]}`)
    process.exit(2)
  }
}

const draw = drawOnDraworth()
const results = [
  checkPrizes(prizes, draw.prizes),
  checkTemplate(template),
  checkDraw(draw, config),
  checkSales(draw.tickets_sold, config.minimum_tickets),
]

console.log(`${config.name} preflight`)
for (const { ok, name, line } of results) console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}: ${line}`)
process.exitCode = results.every((result) => result.ok) ? 0 : 1
