const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const PLANS_FILE = join(__dirname, '..', 'config', 'plans.json')

function loadPlans(file = PLANS_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function price(pence) {
  return `£${(pence / 100).toFixed(pence % 100 === 0 ? 0 : 2)}`
}

const DAY_NAMES = { 'mon-fri': 'Monday to Friday', 'mon-sun': 'every day', 'sat-sun': 'weekends' }

function windowLabel(window) {
  return `${DAY_NAMES[window.days]}, ${window.start} to ${window.end}`
}

module.exports = { loadPlans, price, windowLabel, PLANS_FILE }
