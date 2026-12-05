import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isLapsed, renewalDate } from '../src/members.js'
import { member } from './helpers.js'

const day = (text) => new Date(`${text}T00:00:00Z`)

test('renews on the end date, or a plan length after joining', () => {
  assert.deepEqual(renewalDate(member('M1003')), day('2026-12-10'))
  assert.deepEqual(renewalDate(member('M1001')), day('2025-02-28'))
})

test('refuses a plan it does not know', () => {
  assert.throws(() => renewalDate({ ...member('M1001'), plan: 'lifetime' }), /unknown plan/)
})

test('finds a member lapsed once the renewal day has passed, never one who left', () => {
  assert.equal(isLapsed(member('M1002'), day('2026-12-04')), true)
  assert.equal(isLapsed(member('M1003'), day('2026-12-04')), false)
  assert.equal(isLapsed(member('M1005'), day('2026-12-04')), false)
})
