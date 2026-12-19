import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadHides, sheet } from '../src/sheet.js'

test('the hides are in order by name, each on a side', () => {
  const hides = loadHides()
  const names = hides.map(({ name }) => name)
  assert.deepEqual(names, [...new Set(names)].sort())
  for (const { name, side } of hides) assert.ok(['north', 'south'].includes(side), name)
})

test('the sheet has every hide under its side', () => {
  const [north, south] = sheet([{ name: 'Mere Hide', side: 'north' }, { name: 'East Bank', side: 'south' }]).split('\n\n')
  assert.match(north, /^NORTH SIDE\nMere Hide +_+$/)
  assert.match(south, /^SOUTH SIDE\nEast Bank +_+$/)
})
