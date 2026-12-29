import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAnalytics } from '../src/analytics/client.js'
import { logHarvest } from '../src/harvest.js'
import { savePlot } from '../src/plots.js'
import { recorder } from './helpers.js'

function started() {
  const { sent, send } = recorder()
  const analytics = createAnalytics({ config: { project: 'p', autocapture: {} }, send })
  analytics.init()
  return { sent, analytics }
}

test('a saved plot counts its crops', () => {
  const { analytics } = started()
  const plot = { beds: [{ crops: ['leek', 'kale'] }, { crops: ['broad bean'] }] }
  assert.deepEqual(savePlot(analytics, plot), { saved: true, cropCount: 3 })
})

test('a harvest needs a weight', () => {
  const { analytics, sent } = started()
  assert.throws(() => logHarvest(analytics, { crop: 'leek', weightG: 0 }), /weight/)
  logHarvest(analytics, { crop: 'leek', weightG: 850 })
  assert.deepEqual(sent.at(-1).properties, { crop: 'leek', weight_g: 850 })
})
