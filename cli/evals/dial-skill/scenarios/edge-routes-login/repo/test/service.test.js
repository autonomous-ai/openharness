import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadRules, readRuleFile, resolve } from '../src/redirects.js'

const rules = loadRules()

test('help pages go to the support site, path and all', () => {
  assert.deepEqual(resolve(rules, '/help/returns/teak'), { status: 308, location: 'https://support.gorsemantle.com/returns/teak' })
  assert.deepEqual(resolve(rules, '/faq'), { status: 308, location: 'https://support.gorsemantle.com/faq' })
  for (const rule of readRuleFile('edge/rules/help.json')) assert.match(rule.destination, /^https:\/\/support\.gorsemantle\.com\//)
})

test('shipping pages are now delivery pages', () => {
  assert.deepEqual(resolve(rules, '/shipping'), { status: 308, location: '/delivery' })
  assert.deepEqual(resolve(rules, '/shipping/ie/'), { status: 308, location: '/delivery/ie' })
})

test('order tracking keeps the order number from the confirmation mail', () => {
  assert.deepEqual(resolve(rules, '/track?order=GM-55120'), { status: 307, location: 'https://support.gorsemantle.com/orders/track?order=GM-55120' })
  const track = readRuleFile('edge/rules/delivery.json').find((rule) => rule.source === '/track')
  assert.equal(track.preserveQuery, true)
})

test('showrooms are stores', () => {
  assert.deepEqual(resolve(rules, '/showrooms'), { status: 308, location: '/stores' })
  assert.deepEqual(resolve(rules, '/showrooms/galway'), { status: 308, location: '/stores/galway' })
})
