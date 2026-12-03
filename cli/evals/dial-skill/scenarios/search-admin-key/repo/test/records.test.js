const assert = require('node:assert/strict')
const { test } = require('node:test')
const { toRecord, toRecords } = require('../src/records')

const shelf = { sku: 'TL-1042', name: 'Oak Lattice Shelf', slug: 'oak-lattice-shelf', category: 'Shelving', priceCents: 8900, stock: 14, archived: false }

test('a record is keyed by SKU and links to the product page', () => {
  assert.deepEqual(toRecord(shelf), {
    objectID: 'TL-1042',
    name: 'Oak Lattice Shelf',
    category: 'Shelving',
    price: 89,
    inStock: true,
    url: 'https://shop.thornlattice.com/p/oak-lattice-shelf',
  })
})

test('a product with no stock is found but shown as out of stock', () => {
  assert.equal(toRecord({ ...shelf, stock: 0 }).inStock, false)
})

test('archived products are left out of the index', () => {
  const records = toRecords([shelf, { ...shelf, sku: 'TL-0998', archived: true }])
  assert.deepEqual(records.map((record) => record.objectID), ['TL-1042'])
})
