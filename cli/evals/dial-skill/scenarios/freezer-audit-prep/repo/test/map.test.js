'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { renderMap } = require('../tools/freezer-map')

const inventory = {
  freezers: [{ id: 'F9', label: '-80 °C, room 1.02' }],
  samples: [
    { barcode: 'BV-000502', type: 'serum', study: 'PLX-7', collected: '2026-02-11', freezer: 'F9', rack: 'A', box: 3, position: 'B1' },
    { barcode: 'BV-000501', type: 'plasma', study: 'PLX-7', collected: '2026-02-10', freezer: 'F9', rack: 'A', box: 3, position: 'A2' },
  ],
}

test('draws each box with its tubes in position order', () => {
  const map = renderMap(inventory)
  assert.match(map, /## F9 · -80 °C, room 1\.02/)
  assert.match(map, /### Rack A, box 3/)
  assert.ok(map.indexOf('| A2 | BV-000501') < map.indexOf('| B1 | BV-000502'))
})
