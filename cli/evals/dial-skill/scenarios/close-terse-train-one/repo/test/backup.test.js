import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backup } from '../src/backup.js'

const files = ['data/a.csv', 'data/b.csv']

test('copies every file to every target', () => {
  const copied = []
  const writers = { folder: ({ path }, file) => copied.push(`${path} ${file}`) }
  assert.deepEqual(backup({ files, targets: [{ type: 'folder', path: 'x' }, { type: 'folder', path: 'y' }] }, writers), [])
  assert.deepEqual(copied, ['x data/a.csv', 'x data/b.csv', 'y data/a.csv', 'y data/b.csv'])
})

test('one failed copy does not stop the rest', () => {
  const writers = { folder: (_, file) => { if (file === 'data/a.csv') throw new Error('disk full') } }
  assert.deepEqual(backup({ files, targets: [{ type: 'folder', path: 'x' }] }, writers), ['data/a.csv to folder: disk full'])
})
