import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deliverDownload } from '../src/downloads/deliver.js'
import { qm } from '../src/lib/analytics.js'

const ORDER = { id: 'ord_7d01aa3c', userId: 'usr_4be1c07a9d2f', items: [{ scoreId: 'scr_nocturne_op9' }] }

test('a paid score gets its PDF link', () => {
  assert.equal(deliverDownload(ORDER, 'scr_nocturne_op9'), 'https://files.fernquarto.io/scores/scr_nocturne_op9.pdf?order=ord_7d01aa3c')
  assert.equal(qm.pending().at(-1).event, 'Score Downloaded')
})

test('a score the order did not pay for is refused', () => {
  assert.throws(() => deliverDownload(ORDER, 'scr_bach_cello_1'), /does not include/)
})
