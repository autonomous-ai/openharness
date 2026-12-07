import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dutyDue, litresOfPureAlcohol } from '../src/duty.js'

test('litres of pure alcohol are rounded down to two places', () => {
  assert.equal(litresOfPureAlcohol(1200, 3.8), 45.6)
  assert.equal(litresOfPureAlcohol(333, 4.7), 15.65)
})

test('line rounding takes each line down to the penny', () => {
  const due = dutyDue({ lines: [{ litres: 333, abv: 4.7 }, { litres: 333, abv: 4.7 }], ratePerLpa: 21.01, rounding: 'line' })
  // 15.65 × 21.01 = 328.8065 a line.
  assert.deepEqual(due.lines.map(({ duty }) => duty), [328.8, 328.8])
  assert.equal(due.total, 657.6)
})

test('return rounding takes only the total down to the penny', () => {
  const due = dutyDue({ lines: [{ litres: 333, abv: 4.7 }, { litres: 333, abv: 4.7 }], ratePerLpa: 21.01, rounding: 'return' })
  assert.deepEqual(due.lines.map(({ duty }) => duty), [328.8065, 328.8065])
  assert.equal(due.total, 657.61)
})

test('spoilt beer comes off the total', () => {
  const due = dutyDue({ lines: [{ litres: 1200, abv: 3.8 }], spoilt: [{ litres: 400, abv: 5.2 }], ratePerLpa: 21.01, rounding: 'line' })
  assert.equal(due.total, 958.05 - 437.0)
})

test('no other rounding', () => {
  assert.throws(() => dutyDue({ lines: [], ratePerLpa: 21.01, rounding: 'nearest' }), /line or return/)
})
