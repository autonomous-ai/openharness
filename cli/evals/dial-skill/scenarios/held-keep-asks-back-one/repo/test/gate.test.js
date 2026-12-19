import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gateSheet } from '../src/gate.js'

test('a line for each unit', () => {
  assert.equal(gateSheet([{ unit: 8, tenant: 'Corner Cycles' }, { unit: 12, tenant: 'M. Ferreira' }]), '  8  Corner Cycles\n 12  M. Ferreira')
})
