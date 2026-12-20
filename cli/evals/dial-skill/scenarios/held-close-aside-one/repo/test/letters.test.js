import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boosterLetter } from '../src/letters.js'

test('the letter names the pet, the practice and the weekday hours', () => {
  const letter = boosterLetter({ pet: 'Moss', owner: { last: 'Adeyemi' }, practice: 'Mill Lane' })
  assert.match(letter, /Moss is due a booster/)
  assert.match(letter, /Mill Lane/)
  assert.match(letter, /Monday to Friday 8am to 6pm/)
})
