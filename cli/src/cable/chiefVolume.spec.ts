import { expect, it } from 'vitest'

import { digestOf, isLevel, percentOf } from './chiefVolume.js'

it('is never more than the Pro\'s power is known to take: at 90 one lost all of it', () => {
  expect([percentOf(1), percentOf(9), percentOf(10)]).toEqual([33, 57, 60])
  expect([1, 10, 0, 11, 7.5, '7', null, undefined].map(isLevel)).toEqual([true, true, false, false, false, false, false, false])
})

it('is kept for a Pro that nobody can tell by what stands there', () => {
  expect(digestOf('aa:bb:cc:dd:ee:01')).toMatch(/^[0-9a-f]{16}$/)
  expect(digestOf('aa:bb:cc:dd:ee:01')).not.toBe(digestOf('aa:bb:cc:dd:ee:02'))
})
