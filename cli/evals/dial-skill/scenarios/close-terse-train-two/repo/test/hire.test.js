import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { hire } from '../src/hire.js'

const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'))

test('costs each thing for everyone, and adds it up', () => {
  const lines = hire([{ item: 'Helmet', each: 1 }, { item: 'Crampons', each: 2 }], { Helmet: 300, Crampons: 500 }, 4)
  assert.equal(lines[0], '4 × Helmet £12.00')
  assert.equal(lines[1], '8 × Crampons £40.00')
  assert.ok(lines.includes('Total £52.00'))
})

test('everything on the winter skills list has a price', () => {
  const prices = read('prices')
  for (const { item } of read('winter-skills')) assert.ok(prices[item] > 0, item)
})
