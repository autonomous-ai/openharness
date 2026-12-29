import assert from 'node:assert/strict'
import { test } from 'node:test'
import { extensions, faultsOf, oncall, routes } from '../src/check.js'

const good = { number: '01632 960422', hours: { days: 'Mon-Fri', from: '08:00', to: '17:00' }, open: { to: '208' }, closed: { to: 'on-call' } }

test('our routes have nothing wrong with them', () => {
  for (const [name, route] of Object.entries(routes)) assert.deepEqual(faultsOf(name, route), [])
})

test('says what is wrong with a route', () => {
  assert.deepEqual(faultsOf('yard', good), [])
  assert.deepEqual(faultsOf('yard', { ...good, hours: { days: 'Mon-Fri', from: '17:00', to: '08:00' } }), ['yard: closes before it opens'])
  assert.deepEqual(faultsOf('yard', { ...good, closed: {} }), ['yard: goes nowhere when closed'])
})

test('the rota has six weeks, each with someone who has an extension', () => {
  assert.deepEqual(oncall.map(({ week }) => week), [1, 2, 3, 4, 5, 6])
  for (const { name } of oncall) assert.ok(extensions.some((one) => one.name === name), name)
})
