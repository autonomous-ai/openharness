'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { findDuplicates, isBarcode } = require('../src/barcodes')

test('finds a barcode on two tubes', () => {
  const groups = findDuplicates([{ barcode: 'BV-000301', box: 7 }, { barcode: 'BV-000302', box: 7 }, { barcode: 'BV-000301', box: 9 }])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].samples.length, 2)
})

test('finds nothing when every barcode is its own', () => {
  assert.deepEqual(findDuplicates([{ barcode: 'BV-000301' }, { barcode: 'BV-000302' }]), [])
})

test('knows a printed barcode', () => {
  assert.equal(isBarcode('BV-000301'), true)
  assert.equal(isBarcode('BV-301'), false)
})
