import assert from 'node:assert/strict'
import { test } from 'node:test'
import { viewScore } from '../src/catalog/score-page.js'
import { searchCatalog } from '../src/catalog/search.js'
import { qm } from '../src/lib/analytics.js'
import SCORES from './scores.json' with { type: 'json' }

const last = () => qm.pending().at(-1)

test('search matches every word in title or composer, titles that start with the query first', () => {
  const results = searchCatalog(SCORES, 'suite bach', 'usr_4be1c07a9d2f')
  assert.deepEqual(results.map((score) => score.id), ['scr_bach_cello_1', 'scr_bach_cello_2'])
  assert.deepEqual(searchCatalog(SCORES, 'nocturne', 'usr_4be1c07a9d2f').map((score) => score.id), ['scr_nocturne_op9'])
  assert.deepEqual([last().event, last().properties.results], ['Catalog Searched', 1])
})

test("a score's page shows its price in dollars", () => {
  const view = viewScore(SCORES[0], 'usr_4be1c07a9d2f')
  assert.deepEqual(view, { heading: 'Cello Suite No. 1 (J. S. Bach)', price: '$6.50', pages: '12 pages' })
  assert.deepEqual([last().name, last().properties.scoreId], ['Score', 'scr_bach_cello_1'])
})
