import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gridForm } from '../src/form.js'

test('panels smaller than the inverter export all they give', () => {
  const form = gridForm('long-row', { address: '1 Long Row', panels: 10, panelWatts: 400, inverterKw: 5 })
  assert.equal(form.exportKw, 4)
})
