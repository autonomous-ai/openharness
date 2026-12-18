import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bedList } from '../src/beds.js'
import { slip } from '../src/slip.js'
import { bedTotals } from '../src/totals.js'

test('a bed has the dozens of all its lifts', () => {
  const totals = bedTotals([{ bed: 'Far Bank', dozens: 10 }, { bed: 'Gull Skerry', dozens: 4 }, { bed: 'Far Bank', dozens: 5 }])
  assert.equal(totals.get('Far Bank'), 15)
  assert.equal(totals.get('Gull Skerry'), 4)
})

test('the bed list has each bed and its trays', () => {
  assert.match(bedList([{ name: 'Far Bank', trays: 90, depthM: 3.2 }]), /^Far Bank  90 trays/)
})

test('a slip counts a part box as a box', () => {
  assert.equal(slip(250), '3 boxes, 250 oysters')
})
