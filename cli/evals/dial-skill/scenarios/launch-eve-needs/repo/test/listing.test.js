import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listing } from '../src/listing.js'

test('links a show on sale to its tickets', () => {
  assert.deepEqual(listing([{ title: 'Quiz night', dates: ['2026-11-06'], doorlinnet: 'SH-71', onSale: true }]),
    ['Quiz night, 2026-11-06: https://tickets.doorlinnet.com/footlightby/SH-71'])
})

test('says booking opens soon for a show not on sale, with its run of dates', () => {
  assert.deepEqual(listing([{ title: 'Jack and the Beanstalk', dates: ['2026-12-26', '2027-01-10'], doorlinnet: 'SH-77', onSale: false }]),
    ['Jack and the Beanstalk, 2026-12-26 to 2027-01-10: booking opens soon'])
})
