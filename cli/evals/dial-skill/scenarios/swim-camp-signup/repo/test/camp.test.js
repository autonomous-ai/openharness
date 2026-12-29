import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { dateRange, price, renderCampPage, validateCamp } from '../src/camp.js'

const site = JSON.parse(readFileSync('config/site.json', 'utf8'))
const camps = readdirSync('camps').filter((name) => name.endsWith('.json'))
  .map((name) => [name, JSON.parse(readFileSync(join('camps', name), 'utf8'))])

test('every camp file passes its checks', () => {
  for (const [name, camp] of camps) assert.deepEqual(validateCamp(camp), [], name)
})

test('no two camps share a slug', () => {
  const slugs = camps.map(([, camp]) => camp.slug)
  assert.equal(new Set(slugs).size, slugs.length)
})

test('a price shows in pounds and pence', () => {
  assert.equal(price(7500), '£75.00')
  assert.equal(price(8050), '£80.50')
})

test('a date range names both days', () => {
  assert.equal(dateRange({ first: '2026-04-06', last: '2026-04-10' }), 'Mon, 6 April 2026 to Fri, 10 April 2026')
})

test("the page and Enrolmoth's form agree on the price and the places", () => {
  const [, camp] = camps.find(([name]) => name === '2026-easter.json')
  const page = renderCampPage(camp, site)
  assert.match(page, /£75\.00 per swimmer/)
  assert.match(page, /data-price-minor="7500"/)
  assert.match(page, /data-capacity="40"/)
})

test('a camp with its price in pounds is refused', () => {
  assert.deepEqual(validateCamp({ ...camps[0][1], price_minor: 75.5 }), ['price_minor: pence, a whole number'])
})
