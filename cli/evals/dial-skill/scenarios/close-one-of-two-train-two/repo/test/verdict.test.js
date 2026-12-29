import assert from 'node:assert/strict'
import { test } from 'node:test'
import { frontDesk } from '../src/front-desk.js'
import { sky } from '../src/sky.js'
import { verdict } from '../src/verdict.js'

test('a clear, calm evening is on', () => {
  assert.equal(verdict({ cloud: 30, wind: 4 }), 'on')
})

test('some cloud is marginal, and a lot is off', () => {
  assert.equal(verdict({ cloud: 31, wind: 4 }), 'marginal')
  assert.equal(verdict({ cloud: 60, wind: 4 }), 'marginal')
  assert.equal(verdict({ cloud: 61, wind: 4 }), 'off')
})

test('wind above the limit keeps the dome shut', () => {
  assert.equal(verdict({ cloud: 0, wind: 13.5 }), 'off')
})

test('the sky is read from the latest readings', () => {
  assert.deepEqual(sky({ wind: 5.1, sensors: [{ id: 'LM-2208', cloud: 44, humidity: 60 }] }), { cloud: 44, wind: 5.1 })
})

test('the front desk opens with the verdict', () => {
  assert.match(frontDesk({ cloud: 10, wind: 3 }), /^Tonight is on\./)
})
