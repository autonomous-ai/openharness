import assert from 'node:assert/strict'
import { test } from 'node:test'
import { catalogue, toMarkdown } from '../src/catalogue.js'

const recordings = [
  { person: 'Nell Ashdown', title: 'The last winter at the mill', collection: 'interviews' },
  { person: 'Agnes Rudd', title: 'Two skipping songs', collection: 'songs' },
  { person: 'Nell Ashdown', title: 'Weir to village', collection: 'field-days' },
  { person: 'Ruth Dacre', title: 'Market day', collection: 'field-days-raw' },
]

test('lists people by name, each with all they can be heard in', () => {
  assert.deepEqual(catalogue(recordings), [
    { person: 'Agnes Rudd', titles: ['Two skipping songs'] },
    { person: 'Nell Ashdown', titles: ['The last winter at the mill', 'Weir to village'] },
  ])
})

test('writes a heading a person', () => {
  assert.equal(toMarkdown([{ person: 'Agnes Rudd', titles: ['Two skipping songs'] }]), '## Agnes Rudd\n\n- Two skipping songs\n')
})
