import assert from 'node:assert/strict'
import { test } from 'node:test'
import { flagsFrom } from '../src/flags.js'

const RULES = {
  environment: 'production',
  flags: {
    typo_tolerance: { everyone: true },
    seller_badges_v2: { everyone: false, accounts: ['38552'] },
    ranking_v2: { everyone: false, accounts: [] },
  },
}

test('reads a flag that is on for everyone', () => {
  assert.equal(flagsFrom(RULES).isOn('typo_tolerance', null), true)
})

test('reads a flag on for one account as on for that account alone', () => {
  const flags = flagsFrom(RULES)
  assert.equal(flags.isOn('seller_badges_v2', 38552), true)
  assert.equal(flags.isOn('seller_badges_v2', '38552'), true)
  assert.equal(flags.isOn('seller_badges_v2', 51320), false)
  assert.equal(flags.isOn('seller_badges_v2', null), false)
})

test('reads a flag on for nobody, or one it does not know, as off', () => {
  const flags = flagsFrom(RULES)
  assert.equal(flags.isOn('ranking_v2', 51320), false)
  assert.equal(flags.isOn('no_such_flag', 51320), false)
})
