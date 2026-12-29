import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadRules, readRuleFile, resolve } from '../src/redirects.js'

const rules = loadRules()

test('product and category pages move to the shop, keeping filters on categories', () => {
  assert.deepEqual(resolve(rules, '/products/larch-bench-180'), { status: 308, location: '/shop/larch-bench-180' })
  assert.deepEqual(resolve(rules, '/category/loungers?sort=price'), { status: 308, location: '/shop/c/loungers?sort=price' })
  assert.deepEqual(resolve(rules, '/products/larch-bench-180?ref=mail'), { status: 308, location: '/shop/larch-bench-180' })
})

test('the summer 2025 collection points at outdoor dining for now', () => {
  assert.deepEqual(resolve(rules, '/collections/summer-2025'), { status: 307, location: '/shop/c/outdoor-dining' })
  assert.deepEqual(resolve(rules, '/collections/parasols?page=2'), { status: 308, location: '/shop/c/parasols?page=2' })
  const [summer] = readRuleFile('edge/rules/collections.json')
  assert.equal(summer.permanent, false)
})

test('sale links are temporary and keep their campaign query', () => {
  assert.deepEqual(resolve(rules, '/sale?utm_campaign=autumn'), { status: 307, location: '/offers?utm_campaign=autumn' })
  assert.deepEqual(resolve(rules, '/clearance/oak-side-table'), { status: 307, location: '/offers/last-pieces/oak-side-table' })
  for (const rule of readRuleFile('edge/rules/sale.json')) {
    assert.equal(rule.permanent, false, rule.source)
    assert.equal(rule.preserveQuery, true, rule.source)
  }
})

test('links from the old store still land in the shop', () => {
  assert.deepEqual(resolve(rules, '/store/item.php?id=88'), { status: 308, location: '/shop?id=88' })
  assert.deepEqual(resolve(rules, '/store/garden/chairs'), { status: 308, location: '/shop/garden/chairs' })
  assert.deepEqual(resolve(rules, '/store'), { status: 308, location: '/shop/' })
})
