import assert from 'node:assert/strict'
import { test } from 'node:test'
import { footer } from '../src/footer.js'
import { contents } from '../src/toc.js'

test('the contents have the headings in order, without the title', () => {
  assert.deepEqual(contents('# TW40\n\n## Starting\n\nText.\n\n## Parts\n'), ['- Starting', '- Parts'])
})

test('the footer ends with the model', () => {
  assert.match(footer('tw40'), / · TW40$/)
})
