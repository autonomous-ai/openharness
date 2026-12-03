import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { buildManifest } from '../src/manifest.js'
import { originalUrl, thumbUrl } from '../src/media.js'

const read = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))

test('links a product to its original and its thumbnails on Lumenstow', () => {
  const product = { slug: 'kiln-mug-blue' }
  assert.equal(originalUrl(product), 'https://cdn.lumenstow.com/cinderprow/media-old/products/kiln-mug-blue/original.jpg')
  assert.equal(thumbUrl(product, 480), 'https://cdn.lumenstow.com/cinderprow/media/thumbs/kiln-mug-blue-480.webp')
})

test('keeps the committed manifest in step with the products and the storage config', () => {
  assert.deepEqual(read('../data/image-manifest.json'), buildManifest(read('../data/products.json')))
})
