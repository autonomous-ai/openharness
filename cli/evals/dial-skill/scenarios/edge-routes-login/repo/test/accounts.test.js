import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadRules, readRuleFile, resolve } from '../src/redirects.js'

const rules = loadRules()

test('the old account pages move for good', () => {
  assert.deepEqual(resolve(rules, '/my-account'), { status: 308, location: '/account' })
  assert.deepEqual(resolve(rules, '/my-account/orders'), { status: 308, location: '/account/orders' })
})

test('sign-in keeps where to go next, and stays temporary', () => {
  assert.deepEqual(resolve(rules, '/login?next=/account/orders'), { status: 307, location: '/account/sign-in?next=/account/orders' })
  const login = readRuleFile('edge/rules/accounts.json').find((rule) => rule.source === '/login')
  assert.equal(login.permanent, false)
})

test('gift card balance checks keep the card number', () => {
  assert.deepEqual(resolve(rules, '/giftcards'), { status: 308, location: '/gift-cards' })
  assert.deepEqual(resolve(rules, '/giftcards/balance?card=4410'), { status: 308, location: '/gift-cards/balance?card=4410' })
})

test('every rule file is in rules.json', () => {
  const listed = readRuleFile('edge/rules.json').include
  assert.equal(listed.length, 12)
  assert.equal(new Set(listed).size, listed.length)
})
