import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { beltLine } from '../src/belts.js'
import { faultFinder } from '../src/faults.js'
import { glossary } from '../src/glossary.js'
import { postageLine } from '../src/postage.js'

const data = (name) => JSON.parse(readFileSync(new URL(`../data/${name}.json`, import.meta.url), 'utf8'))

test('a parcel goes in the first band it is light enough for', () => {
  const bands = [{ up_to_g: 100, here: 2, abroad: 4 }, { up_to_g: 250, here: 3, abroad: 6 }]
  assert.equal(postageLine(bands, 100), '100 g: £2 here, £4 abroad.')
  assert.equal(postageLine(bands, 101), '101 g: £3 here, £6 abroad.')
  assert.match(postageLine(bands, 251), /too heavy/)
})

test('a belt has its width and its length', () => {
  assert.match(beltLine({ no: 'V-705', width_in: 0.375, length_in: 14 }), /^V-705 {2}0\.375 in.* wide, 14 in.* round$/)
})

test('a glossary line has the word and what it means', () => {
  assert.equal(glossary([{ word: 'Hook', means: 'Catches the loop.' }]), 'Hook: Catches the loop.')
})

test('the fault finder names the page for each fault', () => {
  assert.match(faultFinder([{ what: 'It squeaks', why: 'Dry', page: 'pages/care/oiling.md' }]), /It squeaks\n {2}Dry: pages\/care\/oiling\.md/)
})

test('every fault has a page that is there', () => {
  for (const { page } of data('faults')) assert.ok(readFileSync(new URL(`../${page}`, import.meta.url), 'utf8'), page)
})
