import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exportSubscribers } from '../src/export.js'
import { collector, recordedClient } from './helpers.js'

test('exports the subscribed members of every page as CSV', async () => {
  const out = collector()
  const count = await exportSubscribers(['--list', 'almanac'], { client: recordedClient(), out })
  assert.equal(count, 5)
  assert.equal(out.text, [
    'email,name,subscribed_at',
    'ines@bramblefold.io,Ines Varga,2026-08-02T09:15:00Z',
    'lena@hollowsill.com,Lena Brandt,2026-09-30T13:55:00Z',
    'tomas@tillmoss.io,"Tomas Reyes, Jr.",2026-10-28T17:40:12Z',
    'jo@crateholm.com,Jo Whitlock,2026-11-03T07:21:09Z',
    'sam@pebblestitch.com,,2026-11-19T20:03:47Z',
    '',
  ].join('\n'))
})

test('leaves out members who unsubscribed or bounced', async () => {
  const out = collector()
  await exportSubscribers(['--list', 'almanac'], { client: recordedClient(), out })
  assert.doesNotMatch(out.text, /priya@ledgerkiln\.com/)
  assert.doesNotMatch(out.text, /olu@bramblefold\.io/)
})

test('needs a list', async () => {
  await assert.rejects(exportSubscribers([], { client: recordedClient(), out: collector() }), /--list is required/)
})

test('refuses an option it does not know', async () => {
  await assert.rejects(exportSubscribers(['--list', 'almanac', '--format', 'json'], { client: recordedClient(), out: collector() }), /unknown option --format/)
})
