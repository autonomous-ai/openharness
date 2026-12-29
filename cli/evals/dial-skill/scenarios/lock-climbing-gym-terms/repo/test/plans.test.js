const test = require('node:test')
const assert = require('node:assert/strict')
const { loadPlans } = require('../src/plans')
const { membershipPage } = require('../src/page')

const config = loadPlans()

test('every plan has a monthly price in pence', () => {
  for (const plan of config.plans) assert.ok(Number.isInteger(plan.monthly_pence) && plan.monthly_pence > 0, plan.id)
})

test('the off-peak plan has its hours', () => {
  const offPeak = config.plans.find((plan) => plan.id === 'off-peak')
  assert.equal(offPeak.kind, 'windowed')
  assert.ok(offPeak.window, 'off-peak has no window')
  assert.match(offPeak.window.start, /^\d\d:\d\d$/)
  assert.match(offPeak.window.end, /^\d\d:\d\d$/)
})

test('the freeze limit is set, in whole weeks a year', () => {
  assert.ok(Number.isInteger(config.freeze.max_weeks_per_year))
})

test('guest passes are set, per month', () => {
  assert.ok(Number.isInteger(config.guest_passes.per_month))
})

test('the page shows the off-peak hours, the freeze limit and the guest passes', () => {
  const page = membershipPage(config)
  assert.match(page, /class="hours"/)
  assert.match(page, /class="freeze"/)
  assert.match(page, /class="guest-passes"/)
})
