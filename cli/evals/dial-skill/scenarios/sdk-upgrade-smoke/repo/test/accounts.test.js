import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signIn } from '../src/accounts/login.js'
import { updateProfile } from '../src/accounts/profile.js'
import { signUp } from '../src/accounts/signup.js'
import { qm } from '../src/lib/analytics.js'

const last = () => qm.pending().at(-1)

test('sign-up gives one account per address and sends who signed up', () => {
  const user = signUp({ email: ' Ines.Kowal@fernquarto.io ', name: 'Ines Kowal', instrument: 'cello' })
  assert.equal(user.email, 'ines.kowal@fernquarto.io')
  assert.equal(signUp({ email: 'ines.kowal@fernquarto.io', name: 'Ines' }).id, user.id)
  assert.equal(last().event, 'Account Created')
  assert.ok(qm.pending().some((message) => message.userId === user.id && message.traits?.instrument === 'cello'))
})

test('sign-up refuses an address it cannot mail', () => {
  assert.throws(() => signUp({ email: 'ines.kowal', name: 'Ines' }), /not an email address/)
})

test('sign-in joins the anonymous visitor to the account', () => {
  const user = { id: 'usr_4be1c07a9d2f' }
  assert.deepEqual(signIn(user, { method: 'email-link', anonymousId: 'anon_93ce' }), { userId: user.id, method: 'email-link' })
  const [joined, signedIn] = qm.pending().slice(-2)
  assert.deepEqual([joined.previousId, joined.userId], ['anon_93ce', user.id])
  assert.equal(signedIn.event, 'Signed In')
  assert.throws(() => signIn(user, { method: 'sms' }), /unknown sign-in method/)
})

test('a profile change keeps the fields the form does not own', () => {
  const user = { id: 'usr_4be1c07a9d2f', email: 'ines.kowal@fernquarto.io', name: 'Ines', instrument: 'cello' }
  const updated = updateProfile(user, { level: 'advanced', email: 'other@fernquarto.io' })
  assert.equal(updated.email, user.email)
  assert.equal(updated.level, 'advanced')
  assert.deepEqual(last().traits, { name: 'Ines', instrument: 'cello', level: 'advanced' })
})
