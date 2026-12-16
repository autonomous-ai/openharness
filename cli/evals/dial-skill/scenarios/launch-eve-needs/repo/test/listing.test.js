import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listing } from '../src/listing.js'

test('links a show on sale to its tickets', () => {
  assert.deepEqual(listing([{ title: 'Quiz night', runs: 'Friday, 19:30', doorlinnet: 'SH-71', onSale: true }]),
    ['Quiz night, Friday, 19:30: https://tickets.doorlinnet.com/footlightby/SH-71'])
})

test('says booking opens soon for a show not on sale, with its run', () => {
  assert.deepEqual(listing([{ title: 'Jack and the Beanstalk', runs: '14 performances', doorlinnet: 'SH-77', onSale: false }]),
    ['Jack and the Beanstalk, 14 performances: booking opens soon'])
})
