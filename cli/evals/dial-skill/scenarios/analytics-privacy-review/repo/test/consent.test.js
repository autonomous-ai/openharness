import assert from 'node:assert/strict'
import { test } from 'node:test'
import { showConsentBanner } from '../src/consent.js'
import { memoryStorage } from './helpers.js'

test('an earlier yes is kept', () => {
  let accepted = 0
  showConsentBanner({ storage: memoryStorage({ 'loamhatch.consent': 'accepted' }), onAccept: () => accepted++ })
  assert.equal(accepted, 1)
})

test('the banner asks a visitor who has not answered', () => {
  let shown = null
  const storage = memoryStorage()
  showConsentBanner({ storage, onAccept: () => {}, render: (banner) => { shown = banner } })
  assert.match(shown.text, /Accept/)
  shown.decline()
  assert.equal(storage.getItem('loamhatch.consent'), 'declined')
})
