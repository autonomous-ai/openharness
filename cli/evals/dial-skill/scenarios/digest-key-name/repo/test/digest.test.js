import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDigest } from '../src/digest.js'
import { mailquayClient } from '../src/mailquay.js'

const settings = { from: 'Osierknoll Weekly <weekly@osierknoll.dev>', list: 'team-weekly' }

test('groups updates by team, teams in order', () => {
  const digest = buildDigest({
    week: '2026-11-30',
    updates: [
      { team: 'Support', title: 'Queue cleared' },
      { team: 'Mobile', title: 'Release 3.12 in review' },
      { team: 'Mobile', title: 'Dark mode shipped' },
    ],
  }, settings)
  assert.equal(digest.subject, 'Osierknoll weekly: 3 updates (week of 2026-11-30)')
  assert.equal(digest.text, 'Mobile\n  - Release 3.12 in review\n  - Dark mode shipped\n\nSupport\n  - Queue cleared')
})

test('escapes titles in the HTML part', () => {
  const digest = buildDigest({ week: '2026-11-30', updates: [{ team: 'Platform', title: 'Logs <info> & up' }] }, settings)
  assert.equal(digest.subject, 'Osierknoll weekly: 1 update (week of 2026-11-30)')
  assert.match(digest.html, /<li>Logs &lt;info&gt; &amp; up<\/li>/)
})

test('sends to the list with the key as a bearer token', async () => {
  const calls = []
  const fetch = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({ id: 'msg_1' }), { status: 202 })
  }
  const client = mailquayClient({ apiKey: 'mqy_key_local', fetch })
  const sent = await client.send({ ...settings, subject: 'Hi', text: 'Hi', html: '<p>Hi</p>' })
  assert.equal(sent.id, 'msg_1')
  assert.equal(calls[0].url, 'https://api.mailquay.io/v1/lists/team-weekly/messages')
  assert.equal(calls[0].init.headers.authorization, 'Bearer mqy_key_local')
})
