import assert from 'node:assert/strict'
import { test } from 'node:test'
import { linksIn, parseArticle, readSettings } from '../scripts/articles.js'

test('front matter and body are read apart', () => {
  const { front, body } = parseArticle('---\ntitle: A\nslug: a\ncategory: records\n---\nText.\n')
  assert.deepEqual(front, { title: 'A', slug: 'a', category: 'records' })
  assert.equal(body, 'Text.\n')
})

test('the settings give categories and redirects', () => {
  const settings = readSettings('theme: harvest@4.6\ncategories:\n  - records\n  - account\nredirects:\n  /articles/old: /articles/new\n')
  assert.deepEqual(settings, { categories: ['records', 'account'], redirects: { '/articles/old': '/articles/new' } })
})

test('links and images are told apart', () => {
  assert.deepEqual(linksIn('See [x](/articles/x) and ![y](/images/y.svg).'), [
    { image: false, target: '/articles/x' },
    { image: true, target: '/images/y.svg' },
  ])
})
