import assert from 'node:assert/strict'
import { test } from 'node:test'
import { farrierList } from '../src/farrier.js'
import { feedSheet } from '../src/feed.js'
import { turnoutList } from '../src/turnout.js'

test('the farrier sees the longest wait first', () => {
  const list = farrierList([{ name: 'Tansy', owner: 'Dev Anand', weeksShod: '3' }, { name: 'Pilchard', owner: 'Mo Larkin', weeksShod: '5' }])
  assert.match(list[0], /^5 weeks  Pilchard/)
  assert.match(list[1], /^3 weeks  Tansy/)
})

test('the feed sheet has a line a box', () => {
  assert.match(feedSheet([{ box: 3, name: 'Pilchard', am: 2, pm: 2 }]), /^box 3  Pilchard  am 2  pm 2$/m)
})

test('the turnout list has a line a field', () => {
  assert.equal(turnoutList({ Orchard: ['Tansy'], 'Long field': ['Corsair'] }), 'Orchard: Tansy\nLong field: Corsair')
})
