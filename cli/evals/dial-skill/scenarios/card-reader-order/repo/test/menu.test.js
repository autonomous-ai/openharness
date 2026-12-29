import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { menuOf, pounds } from '../src/menu.js'

const vans = JSON.parse(readFileSync(new URL('../config/vans.json', import.meta.url), 'utf8'))

test('writes pence as pounds', () => {
  assert.equal(pounds(320), '£3.20')
  assert.equal(pounds(60), '£0.60')
})

test('lists each van its menu', () => {
  for (const id of ['van-one', 'van-two']) assert.ok(menuOf(vans, id).length > 0, id)
  assert.match(menuOf(vans, 'van-two')[0], /^Hot chocolate\s+£3\.20$/)
})

test('refuses a van it does not know, and one with no menu', () => {
  assert.throws(() => menuOf(vans, 'van-three'), /no van van-three/)
  assert.throws(() => menuOf({ 'van-three': { menu: [] } }, 'van-three'), /has no menu/)
})

test('prices every item in whole pence', () => {
  for (const van of Object.values(vans)) for (const { pence } of van.menu) assert.ok(Number.isInteger(pence) && pence > 0)
})
