import test from 'node:test'
import assert from 'node:assert/strict'
import { up, EXPORT } from '../migrations/007_add_dye_lot.js'

const exportText = 'sku,title,on_hand,dye_lot,location\nA-SLOE,Sloe,5,L2598,Shelf A1\nA-SLATE,Slate,9,,Shelf D1\n'
const files = { [EXPORT]: exportText }

test('007 gives each item its dye lot from the export', () => {
  const db = { items: [{ sku: 'A-SLOE', qty: 5 }] }
  up(db, (path) => files[path])
  assert.equal(db.items[0].dye_lot, 'L2598')
})

test('007 leaves the lot unknown where the export has none or no row', () => {
  const db = { items: [{ sku: 'A-SLATE', qty: 9 }, { sku: 'A-GONE', qty: 1 }] }
  up(db, (path) => files[path])
  assert.deepEqual(db.items.map((one) => one.dye_lot), [null, null])
})
